//! Ce que la personne permet à Claude dans un chat, tenu à jour pendant la
//! réponse.
//!
//! Le CLI garde deux choses en mémoire, et un processus ne vit qu'une réponse :
//! son mode (le cadenas) et les règles « toujours » qu'il propose pour la
//! session. Laissés à eux-mêmes, le cadenas n'agirait qu'au message suivant et
//! un « toujours » s'oublierait avec le processus. Ici (contrat sondé sur le CLI
//! 2.1.357, 2026-12-23) :
//!
//! - les accords du chat sont donnés au CLI avant son premier message, puis à
//!   chaque ajout ou retrait (`apply_flag_settings`). Chaque envoi REMPLACE le
//!   précédent : un accord retiré l'est pour de bon ;
//! - le mode change pendant la réponse (`set_permission_mode`), et tout
//!   changement est dit au chat, qu'il vienne du cadenas, d'une carte ou de
//!   l'agent (événements internes `permission_mode` et `permission_grants`).
//!
//! Une règle « demander » ou « refuser » des réglages de la personne passe
//! toujours avant ces accords : c'est le CLI qui juge, jamais Atelier.

use crate::claude::{write_line, LiveStdin};
use crate::claude_permissions::accords_du_chat;
use crate::traits::{PermissionGrants, SendRequest};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::sync::{oneshot, watch};
use uuid::Uuid;

/// Le CLI répond aussitôt, même quand il attend un accord. Au-delà, on fait
/// sans lui : le changement vaudra au message suivant.
const REPONSE: Duration = Duration::from_secs(3);

const COMPLET: &str = "bypassPermissions";
const MODES: [&str; 5] = ["auto", COMPLET, "acceptEdits", "default", "plan"];

/// Ces outils s'adressent à la personne : aucun accès ne répond à sa place.
const POUR_LA_PERSONNE: [&str; 3] = ["AskUserQuestion", "ExitPlanMode", "EnterPlanMode"];

struct Etat {
    /// Le mode du chat, tel que le cadenas le montre.
    mode: String,
    /// Le mode choisi. Le CLI peut en prendre un autre sans le dire : « Auto »
    /// n'existe pas sur tous les modèles.
    voulu: String,
    auto_vu: bool,
    /// Le CLI a refusé « Auto » pendant cette réponse.
    auto_refuse: bool,
    /// Le mode d'avant le plan, à reprendre une fois le plan accepté.
    avant_plan: Option<String>,
    /// Seul un processus lancé en accès complet peut y revenir.
    lancee_complet: bool,
    /// Accès complet donné en route à un processus qui ne l'avait pas : tous
    /// ses outils sont permis un à un.
    tout_permis: bool,
    accords: PermissionGrants,
}

type Dire = Arc<dyn Fn(Value) + Send + Sync>;

pub(crate) struct Droits {
    stdin: LiveStdin,
    /// `None` : la réponse est finie, plus rien ne se dit.
    dire: Mutex<Option<Dire>>,
    etat: Mutex<Etat>,
    /// De quoi permettre chaque outil. Vide tant que le CLI n'a pas démarré.
    outils: watch::Sender<Vec<String>>,
    /// Qui attend une réponse du CLI, par numéro de demande. `None` : fini.
    reponses: Mutex<Option<HashMap<String, oneshot::Sender<Value>>>>,
    /// Une demande à la fois : la dernière liste envoyée doit être la dernière
    /// décidée. Jamais pris par la lecture du CLI, qui livre les réponses.
    tour_de_role: tokio::sync::Mutex<()>,
}

fn verrou<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// Les règles qui permettent chaque outil annoncé par le CLI. Un connecteur
/// encore en train de se connecter n'a pas ses outils dans la liste : il est
/// permis par son nom.
fn outils_permis(init: &Value) -> Vec<String> {
    let outils = init["tools"].as_array().into_iter().flatten().filter_map(Value::as_str);
    let mut regles: Vec<String> =
        outils.filter(|outil| !POUR_LA_PERSONNE.contains(outil)).map(str::to_string).collect();
    for serveur in init["mcp_servers"].as_array().into_iter().flatten().filter_map(|s| s["name"].as_str()) {
        let nom: String =
            serveur.chars().map(|c| if c.is_ascii_alphanumeric() || "_-".contains(c) { c } else { '_' }).collect();
        regles.push(format!("mcp__{nom}__*"));
    }
    regles
}

impl Droits {
    pub(crate) fn nouveau(stdin: LiveStdin, req: &SendRequest) -> Arc<Self> {
        let mode = req.permission_mode.clone().unwrap_or_else(|| "acceptEdits".into());
        Arc::new(Self {
            stdin,
            dire: Mutex::new(Some(Arc::clone(&req.on_event))),
            etat: Mutex::new(Etat {
                lancee_complet: mode == COMPLET,
                avant_plan: req.mode_before_plan.clone().filter(|_| mode == "plan"),
                voulu: mode.clone(),
                mode,
                auto_vu: false,
                auto_refuse: false,
                tout_permis: false,
                accords: req.permission_grants.clone(),
            }),
            outils: watch::Sender::new(Vec::new()),
            reponses: Mutex::new(Some(HashMap::new())),
            tour_de_role: tokio::sync::Mutex::new(()),
        })
    }

    /// Donne au CLI les accords du chat. À écrire avant le premier message : il
    /// lit son entrée dans l'ordre.
    pub(crate) async fn au_depart(&self) {
        if !verrou(&self.etat).accords.is_empty() {
            write_line(&self.stdin, &demande_ecrite("atelier-droits-depart", self.reglages())).await;
        }
    }

    /// Lit une ligne du CLI avant le reste. `true` : elle ne parlait que des
    /// droits.
    pub(crate) fn ecoute(self: &Arc<Self>, ligne: &str) -> bool {
        if !ligne.contains("\"control_response\"") && !ligne.contains("\"permissionMode\"") {
            return false;
        }
        let Ok(message) = serde_json::from_str::<Value>(ligne) else { return false };
        match message["type"].as_str() {
            Some("control_response") => {
                let reponse = &message["response"];
                let attend = reponse["request_id"]
                    .as_str()
                    .and_then(|id| verrou(&self.reponses).as_mut().and_then(|attendues| attendues.remove(id)));
                if let Some(attend) = attend {
                    let _ = attend.send(reponse.clone());
                }
                true
            }
            Some("system") => {
                self.annonce(&message);
                false
            }
            _ => false,
        }
    }

    /// Le mode d'avant le plan en cours.
    pub(crate) fn mode_avant_plan(&self) -> Option<String> {
        verrou(&self.etat).avant_plan.clone()
    }

    /// Vrai si une carte peut proposer « Auto » : le chat n'y est pas, il n'a pas
    /// de plan en cours, et le modèle ne l'a pas refusé.
    pub(crate) fn peut_passer_en_auto(&self) -> bool {
        let etat = verrou(&self.etat);
        !etat.auto_refuse && matches!(etat.mode.as_str(), "default" | "acceptEdits")
    }

    /// « Passer en mode Auto », choisi sur une carte. Un modèle qui ne l'a pas
    /// laisse le chat dans son mode : la personne n'en a pas choisi d'autre.
    pub(crate) async fn passer_en_auto(&self) {
        let _tour = self.tour_de_role.lock().await;
        if self.essayer("auto").await != Some(true) {
            self.avise("Le mode Auto n'est pas disponible ici : le chat garde son mode.");
        }
    }

    /// Change le mode de la réponse en cours. `false` : au prochain message
    /// seulement.
    pub(crate) async fn passer(&self, mode: &str) -> bool {
        let _tour = self.tour_de_role.lock().await;
        self.changer(mode).await
    }

    /// Remplace les accords du chat : l'un d'eux vient d'être retiré.
    pub(crate) async fn remplacer(&self, accords: &PermissionGrants) -> bool {
        let _tour = self.tour_de_role.lock().await;
        verrou(&self.etat).accords = accords.clone();
        self.appliquer().await
    }

    /// Un « toujours » vient d'être accordé. Ce que le CLI n'aurait retenu que
    /// pour sa session vaut pour tout le chat ; les règles du projet lui
    /// restent, il les écrit lui-même.
    pub(crate) async fn retenir(&self, verdict: &mut Value) {
        let Some(Value::Array(changements)) = verdict.get_mut("updatedPermissions").map(Value::take) else { return };
        let _tour = self.tour_de_role.lock().await;
        let (mut pour_le_cli, mut pour_le_chat) = (Vec::new(), Vec::new());
        let mut accords = PermissionGrants::default();
        for mut changement in changements {
            if let Some(accord) = accords_du_chat(&changement) {
                accords.add(&accord);
                pour_le_chat.push(changement);
                continue;
            }
            if changement["type"] == "setMode" {
                if let Some(mode) = changement["mode"].as_str().map(str::to_string) {
                    let repli = if mode == COMPLET { "acceptEdits".to_string() } else { mode.clone() };
                    changement["mode"] = json!(self.preparer(&mode).await.unwrap_or(repli));
                }
            }
            pour_le_cli.push(changement);
        }
        if !accords.is_empty() {
            let avant = verrou(&self.etat).accords.clone();
            verrou(&self.etat).accords.add(&accords);
            if !self.appliquer().await {
                // Un CLI qui ne connaît pas la demande : il les garde lui-même
                // jusqu'à la fin de la réponse.
                verrou(&self.etat).accords = avant;
                pour_le_cli.append(&mut pour_le_chat);
            }
            self.dit(json!({"kind": "permission_grants", "rules": accords.rules, "directories": accords.directories}));
        }
        if pour_le_cli.is_empty() {
            verdict.as_object_mut().map(|verdict| verdict.remove("updatedPermissions"));
        } else {
            verdict["updatedPermissions"] = Value::Array(pour_le_cli);
        }
    }

    /// La réponse est finie : plus rien à attendre ni à dire.
    pub(crate) fn fini(&self) {
        verrou(&self.reponses).take();
        verrou(&self.dire).take();
    }

    fn dit(&self, evenement: Value) {
        let dire = verrou(&self.dire).clone();
        if let Some(dire) = dire {
            dire(evenement);
        }
    }

    /// Le CLI annonce son mode à chaque message et à chaque changement.
    fn annonce(self: &Arc<Self>, message: &Value) {
        if message["subtype"] == "init" {
            self.outils.send_replace(outils_permis(message));
        }
        let lu = match message["permissionMode"].as_str() {
            Some("manual") => "default",
            Some(lu) if MODES.contains(&lu) => lu,
            _ => return,
        };
        let sans_auto = {
            let mut etat = verrou(&self.etat);
            etat.auto_vu |= lu == "auto";
            etat.voulu == "auto" && lu == "default" && !etat.auto_vu
        };
        if sans_auto {
            let droits = Arc::clone(self);
            tokio::spawn(async move {
                let _tour = droits.tour_de_role.lock().await;
                // La personne a pu choisir un autre mode entre-temps.
                if verrou(&droits.etat).voulu == "auto" {
                    droits.sans_auto().await;
                }
            });
            return;
        }
        let complet = verrou(&self.etat).tout_permis && lu == "acceptEdits";
        self.adopter(if complet { COMPLET } else { lu });
    }

    /// Sans le mode Auto, le CLI passe sans un mot au mode qui demande tout.
    async fn sans_auto(&self) {
        verrou(&self.etat).auto_refuse = true;
        self.avise("Ce modèle n'a pas le mode Auto : ce chat passe en Éditions auto.");
        self.essayer("acceptEdits").await;
    }

    fn avise(&self, texte: &str) {
        self.dit(json!({"kind": "tool", "name": "__notice", "tone": "info", "status": "completed", "detail": texte}));
    }

    /// Le mode du chat vient de changer.
    fn adopter(&self, mode: &str) {
        {
            let mut etat = verrou(&self.etat);
            if etat.mode == mode {
                return;
            }
            let avant = std::mem::replace(&mut etat.mode, mode.to_string());
            etat.avant_plan = (mode == "plan").then_some(avant);
        }
        self.dit(json!({"kind": "permission_mode", "mode": mode}));
    }

    async fn changer(&self, mode: &str) -> bool {
        match self.essayer(mode).await {
            Some(false) if mode == "auto" => {
                self.sans_auto().await;
                true
            }
            passe => passe == Some(true),
        }
    }

    /// `Some(false)` : le CLI refuse ce mode. `None` : il n'a rien dit. Le chat
    /// garde alors le sien.
    async fn essayer(&self, mode: &str) -> Option<bool> {
        let voulu = verrou(&self.etat).voulu.clone();
        let dit = self.preparer(mode).await?;
        let passe = self.demander(json!({"subtype": "set_permission_mode", "mode": dit})).await;
        if passe == Some(true) {
            self.adopter(mode);
        } else {
            let mut etat = verrou(&self.etat);
            etat.voulu = voulu;
            etat.auto_refuse |= mode == "auto" && passe == Some(false);
        }
        passe
    }

    /// Le nom sous lequel demander ce mode au CLI. Un processus qui n'a pas été
    /// lancé en accès complet refuse d'y passer : ses outils lui sont permis un
    /// à un, et ne le sont plus dès qu'on en sort.
    async fn preparer(&self, mode: &str) -> Option<String> {
        let (avant, tout_permis) = {
            let etat = verrou(&self.etat);
            (etat.tout_permis, mode == COMPLET && !etat.lancee_complet)
        };
        if tout_permis && !self.outils_connus().await {
            return None;
        }
        if tout_permis != avant {
            verrou(&self.etat).tout_permis = tout_permis;
            if !self.appliquer().await {
                verrou(&self.etat).tout_permis = avant;
                return None;
            }
        }
        verrou(&self.etat).voulu = mode.to_string();
        Some(if tout_permis { "acceptEdits" } else { mode }.to_string())
    }

    async fn outils_connus(&self) -> bool {
        let mut outils = self.outils.subscribe();
        let connus = outils.wait_for(|outils| !outils.is_empty());
        tokio::time::timeout(REPONSE, connus).await.is_ok_and(|connus| connus.is_ok())
    }

    fn reglages(&self) -> Value {
        let etat = verrou(&self.etat);
        let mut regles = etat.accords.rules.clone();
        if etat.tout_permis {
            regles.extend(self.outils.borrow().iter().cloned());
        }
        json!({
            "subtype": "apply_flag_settings",
            "settings": {"permissions": {"allow": regles, "additionalDirectories": etat.accords.directories}},
        })
    }

    async fn appliquer(&self) -> bool {
        self.demander(self.reglages()).await == Some(true)
    }

    /// Demande au CLI et attend sa réponse. `None` : il n'a rien dit, ou la
    /// réponse est finie.
    async fn demander(&self, corps: Value) -> Option<bool> {
        let id = format!("atelier-droits-{}", Uuid::new_v4());
        let (repond, attend) = oneshot::channel();
        verrou(&self.reponses).as_mut()?.insert(id.clone(), repond);
        let reponse = if write_line(&self.stdin, &demande_ecrite(&id, corps)).await {
            tokio::time::timeout(REPONSE, attend).await.ok().and_then(Result::ok)
        } else {
            None
        };
        if let Some(attendues) = verrou(&self.reponses).as_mut() {
            attendues.remove(&id);
        }
        reponse.map(|reponse| reponse["subtype"] == "success")
    }
}

fn demande_ecrite(id: &str, corps: Value) -> Value {
    json!({"type": "control_request", "request_id": id, "request": corps})
}

#[cfg(test)]
#[path = "claude_droits_tests.rs"]
mod tests;
