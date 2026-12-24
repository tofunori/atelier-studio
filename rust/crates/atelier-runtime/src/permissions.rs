//! Droits d'un chat : son mode, et ce que la personne y a permis « toujours ».
//! Sa fiche les garde, qu'ils changent au cadenas, sur une carte ou par l'agent
//! lui-même. La fenêtre et le message suivant les y lisent.

use crate::state::AppState;
use crate::thread_settings::permission_mode;
use crate::ws_router::{err_thread, json_msg};
use atelier_protocol::outils_atelier::{LECTEURS, LIRE, SERVEUR, TOUJOURS_ICI};
use atelier_providers::PermissionGrants;
use atelier_store::Thread;
use serde_json::{json, Value};

/// Moment du dernier mode choisi, au cadenas ou sur une carte : une fenêtre y
/// reconnaît un choix fait ailleurs. Un message parti d'un autre appareil avec
/// son propre mode n'en est pas un.
pub(crate) const CHOISI_LE: &str = "permissionModeAt";
/// Mode que reprend un plan accepté.
const AVANT_LE_PLAN: &str = "permissionModeBeforePlan";
/// Accords « toujours », par agent : chacun écrit ses règles à sa façon.
pub(crate) const ACCORDS: &str = "permissionGrants";
/// Ceux qui portent sur les outils d'Atelier : ils valent pour tout agent du chat.
const D_ATELIER: &str = "atelier";
/// Au-delà, les plus anciens accords s'effacent.
const ACCORDS_MAX: usize = 200;

pub(crate) fn maintenant() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Moment où un message a été écrit : il a pu attendre avant d'arriver ici.
pub(crate) fn ecrit_le(msg: &Value) -> i64 {
    let maintenant = maintenant();
    msg["writtenAt"].as_i64().map_or(maintenant, |ecrit| ecrit.min(maintenant))
}

fn choisi_le(fiche: &Thread) -> i64 {
    fiche.extra.get(CHOISI_LE).and_then(Value::as_i64).unwrap_or(0)
}

pub(crate) fn avant_le_plan(fiche: &Thread) -> Option<String> {
    fiche.extra.get(AVANT_LE_PLAN)?.as_str().map(str::to_string)
}

fn accords(fiche: &Thread, provider: &str) -> PermissionGrants {
    fiche
        .extra
        .get(ACCORDS)
        .and_then(|accords| serde_json::from_value(accords[provider].clone()).ok())
        .unwrap_or_default()
}

/// Ce que l'agent doit savoir des accords du chat : les siens, et les outils
/// que le chat laisse lire. Claude ne les fait plus passer par son contrôle.
pub(crate) fn accords_de_l_agent(fiche: &Thread, provider: &str) -> PermissionGrants {
    let mut siens = accords(fiche, provider);
    if provider == "claude" && accords(fiche, D_ATELIER).rules.iter().any(|regle| regle == LIRE) {
        siens.rules.extend(LECTEURS.map(|outil| format!("mcp__{SERVEUR}__{outil}")));
    }
    siens
}

/// Mode d'un message au moment où il part : le sien, sauf si un autre a été
/// choisi pendant qu'il attendait (au même instant compris). Un message sans mode
/// suit celui du chat.
pub(crate) fn mode_du_message(fiche: Option<&Thread>, msg: &Value, ecrit_le: i64) -> Option<String> {
    let du_chat = fiche.and_then(permission_mode);
    let du_message = msg["permissionMode"].as_str();
    let choisi_depuis = fiche.is_some_and(|fiche| choisi_le(fiche) >= ecrit_le);
    let mode = if choisi_depuis { du_chat.or(du_message) } else { du_message.or(du_chat) };
    mode.map(str::to_string)
}

/// Ajoute à `patch` le mode que reprendra le plan qui commence : celui que la
/// fenêtre montrait (`montre`), sinon celui du chat. Hors d'un plan, rien.
pub(crate) fn retenir_l_avant_plan(patch: &mut Value, fiche: Option<&Thread>, mode: &str, montre: Option<&str>) {
    let quitte = fiche.and_then(permission_mode);
    if mode == "plan" {
        if let Some(avant) = montre.or(quitte).filter(|avant| *avant != "plan") {
            patch[AVANT_LE_PLAN] = json!(avant);
        }
    } else if fiche.is_some_and(|fiche| fiche.extra.contains_key(AVANT_LE_PLAN)) {
        patch[AVANT_LE_PLAN] = Value::Null;
    }
}

/// La fiche une fois ce mode choisi.
fn avec_le_mode(fiche: &Thread, mode: &str, montre: Option<&str>) -> Value {
    let mut tour = fiche.extra.get("lastTurn").filter(|tour| tour.is_object()).cloned().unwrap_or_else(|| {
        json!({"provider": fiche.provider})
    });
    tour["permissionMode"] = json!(mode);
    let mut patch = json!({"id": fiche.id, "lastTurn": tour});
    // Un chat lié garde aussi son mode ici : les messages des autres agents
    // partent avec lui.
    if fiche.extra.contains_key("permissionMode") {
        patch["permissionMode"] = json!(mode);
    }
    if permission_mode(fiche) != Some(mode) {
        patch[CHOISI_LE] = json!(maintenant().max(choisi_le(fiche) + 1));
    }
    retenir_l_avant_plan(&mut patch, Some(fiche), mode, montre);
    patch
}

/// La fiche une fois `changer` passé sur ces accords. `None` : rien ne change.
fn avec_les_accords(fiche: &Thread, de: &[&str], changer: impl Fn(&mut PermissionGrants)) -> Option<Value> {
    let mut tous = fiche.extra.get(ACCORDS).filter(|tous| tous.is_object()).cloned().unwrap_or_else(|| json!({}));
    let mut change = false;
    for de in de {
        let avant = accords(fiche, de);
        let mut apres = avant.clone();
        changer(&mut apres);
        if apres == avant {
            continue;
        }
        for liste in [&mut apres.rules, &mut apres.directories] {
            liste.drain(..liste.len().saturating_sub(ACCORDS_MAX));
        }
        tous[*de] = json!(apres);
        change = true;
    }
    change.then(|| json!({"id": fiche.id, ACCORDS: tous}))
}

/// Vrai si cet événement d'un agent ne parle que des droits du chat : il va à
/// sa fiche, jamais dans la conversation.
pub(crate) fn concerne(event: &Value) -> bool {
    matches!(event["kind"].as_str(), Some("permission_mode" | "permission_grants"))
}

/// Garde un changement annoncé par l'agent pendant sa réponse.
pub(crate) fn noter(state: &AppState, thread_id: &str, provider: &str, event: &Value) {
    let mut store = state.threads().blocking_lock();
    let Some(fiche) = store.get(thread_id).filter(|fiche| fiche.provider == provider) else { return };
    let patch = if let Some(mode) = event["mode"].as_str() {
        avec_le_mode(fiche, mode, None)
    } else {
        let nouveaux: PermissionGrants = serde_json::from_value(event.clone()).unwrap_or_default();
        let Some(patch) = avec_les_accords(fiche, &[provider], |accords| {
            accords.add(&nouveaux);
        }) else {
            return;
        };
        patch
    };
    match store.upsert(patch, true) {
        Ok(_) => state.publish(state.threads_snapshot_locked(&store)),
        Err(error) => tracing::warn!(thread_id, %error, "droits du chat non enregistrés"),
    }
}

/// `setPermissionMode` : le mode choisi au cadenas vaut tout de suite, même au
/// milieu d'une réponse si l'agent sait en changer (`now`).
pub(crate) async fn choisir_le_mode(state: &AppState, msg: &Value) -> Vec<String> {
    let thread_id = msg["threadId"].as_str().unwrap_or("");
    let mode = msg["permissionMode"].as_str().unwrap_or("");
    match changer_le_mode(state, thread_id, mode, msg["permissionModeBeforePlan"].as_str()).await {
        Ok(now) => vec![json_msg(json!({
            "type": "permissionModeSet", "threadId": thread_id, "permissionMode": mode, "now": now,
        }))],
        Err(raison) => vec![err_thread(thread_id, raison)],
    }
}

/// Rend si la réponse en cours suit déjà ce mode, ou pourquoi il n'a pas changé.
async fn changer_le_mode(state: &AppState, thread_id: &str, mode: &str, montre: Option<&str>) -> Result<bool, String> {
    let refus = |raison: &str| Err(format!("Le mode n'a pas changé : {raison}"));
    let provider = {
        let mut store = state.threads().lock().await;
        let Some(fiche) = store.get(thread_id) else {
            return refus("ce chat n'existe plus.");
        };
        let provider = fiche.provider.clone();
        if !propose(&provider, mode) {
            return refus("cet agent ne le propose pas.");
        }
        let patch = avec_le_mode(fiche, mode, montre);
        if let Err(error) = store.upsert(patch, true) {
            // La fenêtre garde son choix et l'enverra avec le message suivant.
            return Err(format!("Le mode n'a pas pu être enregistré ({error}). Il vaudra dès ton prochain message."));
        }
        state.publish(state.threads_snapshot_locked(&store));
        provider
    };
    let now = state.harness().tour_ouvert(thread_id).await.is_none()
        || match state.provider(&provider) {
            Some(agent) => agent.set_permission_mode(thread_id, mode).await,
            None => false,
        };
    permettre_les_cartes(state, thread_id, |accord| accord.permis_en(mode, now)).await;
    Ok(now)
}

fn propose(provider: &str, mode: &str) -> bool {
    atelier_protocol::builtin_providers()
        .iter()
        .any(|p| p.id == provider && p.capabilities.permission_modes.iter().any(|m| m == mode))
}

/// `forgetPermission` : retire un accord du chat, de la réponse en cours aussi.
pub(crate) async fn retirer_un_accord(state: &AppState, msg: &Value) -> Vec<String> {
    let thread_id = msg["threadId"].as_str().unwrap_or("");
    let fiche = {
        let mut store = state.threads().lock().await;
        let Some(fiche) = store.get(thread_id) else { return vec![] };
        let patch = avec_les_accords(fiche, &[D_ATELIER, &fiche.provider], |accords| {
            accords.rules.retain(|regle| msg["rule"] != json!(regle));
            accords.directories.retain(|dossier| msg["directory"] != json!(dossier));
        });
        let Some(patch) = patch else { return vec![] };
        match store.upsert(patch, true) {
            Ok(fiche) => {
                state.publish(state.threads_snapshot_locked(&store));
                fiche
            }
            Err(error) => return vec![err_thread(thread_id, format!("L'accord n'a pas été retiré : {error}"))],
        }
    };
    if let Some(agent) = state.provider(&fiche.provider) {
        agent.set_permission_grants(thread_id, &accords_de_l_agent(&fiche, &fiche.provider)).await;
    }
    vec![]
}

/// Ce que la personne permettrait en répondant à une carte ouverte.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Accord {
    /// La réponse qui permet, une fois, ce que la carte demande.
    une_fois: Value,
    toujours: Option<Toujours>,
    /// Modes du cadenas où l'agent n'aurait pas demandé.
    libre_en: Vec<String>,
    /// Règles du chat, en plus de celles du « toujours », qui le permettent déjà.
    couvert_par: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Toujours {
    choix: String,
    accords: PermissionGrants,
    mode: Option<String>,
}

impl Accord {
    /// Retire de la carte ce qu'elle porte pour le serveur seul.
    pub(crate) fn detacher(carte: &mut Value) -> Option<Self> {
        let carte = carte.as_object_mut()?;
        let mut liste = |cle: &str| carte.remove(cle).and_then(|liste| serde_json::from_value::<Vec<String>>(liste).ok());
        let (libre_en, couvert_par) = (liste("freeIn"), liste("coveredBy").unwrap_or_default());
        let Some(choix) = carte.get_mut("choices").and_then(Value::as_array_mut) else {
            // Codex n'attend qu'un oui ou un non.
            let une_fois = json!({"allow": true, "scope": "once"});
            return Some(Self { une_fois, toujours: None, libre_en: libre_en?, couvert_par });
        };
        let toujours = choix.iter_mut().find_map(|choix| {
            let accords = choix.as_object_mut()?.remove("grants")?;
            Some(Toujours {
                choix: choix["optionId"].as_str()?.to_string(),
                mode: accords["mode"].as_str().map(str::to_string),
                accords: serde_json::from_value(accords).ok()?,
            })
        });
        let une_fois = choix.iter().find(|choix| choix["kind"] == "allow_once")?["optionId"].as_str()?;
        Some(Self { une_fois: json!({"optionId": une_fois}), toujours, libre_en: libre_en.unwrap_or_default(), couvert_par })
    }

    /// Le « toujours » que le chat garde et applique lui-même.
    fn garde_ici(&self) -> Option<&Toujours> {
        self.toujours.as_ref().filter(|toujours| toujours.choix == TOUJOURS_ICI)
    }

    /// Vrai si ce mode du cadenas répond à la carte. `en_vigueur` : l'agent y est
    /// passé. « Accès complet » n'appartient qu'à lui ; Atelier applique le reste
    /// à ses propres outils.
    fn permis_en(&self, mode: &str, en_vigueur: bool) -> bool {
        let ici = self.garde_ici().is_some() && mode != "bypassPermissions";
        (en_vigueur || ici) && self.libre_en.iter().any(|libre| libre == mode)
    }

    /// Vrai si le chat permet déjà ce que la carte demanderait.
    fn deja_permis(&self, fiche: &Thread) -> bool {
        let Some(toujours) = self.garde_ici() else { return false };
        let mut regles = accords(fiche, D_ATELIER).rules;
        regles.extend(accords(fiche, &fiche.provider).rules);
        let demandees = &toujours.accords.rules;
        permission_mode(fiche).is_some_and(|mode| self.permis_en(mode, false))
            || self.couvert_par.iter().any(|regle| regles.contains(regle))
            || (toujours.mode.is_none() && !demandees.is_empty() && demandees.iter().all(|regle| regles.contains(regle)))
    }

    /// La réponse telle que l'agent l'attend : il ne connaît pas le « toujours »
    /// que le chat garde.
    pub(crate) fn pour_l_agent(&self, reponse: Value) -> Value {
        if reponse["optionId"] == TOUJOURS_ICI {
            return self.une_fois.clone();
        }
        reponse
    }
}

/// Rend la réponse à une demande que le chat permet déjà : sa carte ne s'ouvre
/// pas. Sinon, retire de la carte un « Éditions auto » qui ferait sortir le chat
/// de son plan ou de « Auto ».
pub(crate) async fn repondre_d_avance(state: &AppState, thread_id: &str, accord: &Accord, carte: &mut Value) -> Option<Value> {
    let store = state.threads().lock().await;
    let fiche = store.get(thread_id)?;
    if accord.deja_permis(fiche) {
        return Some(accord.une_fois.clone());
    }
    let change_le_mode = accord.garde_ici().is_some_and(|toujours| toujours.mode.is_some());
    if change_le_mode && matches!(permission_mode(fiche), Some("plan" | "auto")) {
        if let Some(choix) = carte["choices"].as_array_mut() {
            choix.retain(|choix| choix["optionId"] != TOUJOURS_ICI);
        }
    }
    None
}

impl Toujours {
    /// Vrai si permettre ceci permet aussi tout ce que demande `autre`. Un accord
    /// qui ne dit rien de ce qu'il permet n'est couvert par aucun autre.
    fn couvre(&self, autre: &Self) -> bool {
        let dedans = |ici: &[String], la: &[String]| la.iter().all(|accord| ici.contains(accord));
        let se_dit = autre.mode.is_some() || !autre.accords.is_empty();
        se_dit
            && self.mode == autre.mode
            && dedans(&self.accords.rules, &autre.accords.rules)
            && dedans(&self.accords.directories, &autre.accords.directories)
    }
}

/// La personne a répondu à une carte. Si c'est « toujours », le chat garde ce que
/// l'agent ne retiendrait pas, et les autres cartes ouvertes que cela couvre
/// n'attendent pas un clic de plus. Rend ce qui n'a pas pu se garder.
pub(crate) async fn apres_la_reponse(state: &AppState, thread_id: &str, accord: &Accord, reponse: &Value) -> Vec<String> {
    let Some(choisi) = accord.toujours.as_ref().filter(|toujours| reponse["optionId"] == toujours.choix.as_str()) else {
        return vec![];
    };
    let garde = match accord.garde_ici() {
        Some(toujours) => garder(state, thread_id, toujours).await,
        None => Ok(()),
    };
    let fiche = state.threads().lock().await.get(thread_id).cloned();
    permettre_les_cartes(state, thread_id, |autre| {
        autre.toujours.as_ref().is_some_and(|demande| choisi.couvre(demande))
            || fiche.as_ref().is_some_and(|fiche| autre.deja_permis(fiche))
    })
    .await;
    garde.err().map(|raison| err_thread(thread_id, raison)).into_iter().collect()
}

async fn garder(state: &AppState, thread_id: &str, toujours: &Toujours) -> Result<(), String> {
    if let Some(mode) = &toujours.mode {
        return changer_le_mode(state, thread_id, mode, None).await.map(|_| ());
    }
    let mut store = state.threads().lock().await;
    let Some(fiche) = store.get(thread_id) else { return Ok(()) };
    let commun = toujours.accords.rules.iter().any(|regle| regle == LIRE);
    let de = if commun { D_ATELIER } else { fiche.provider.as_str() };
    let patch = avec_les_accords(fiche, &[de], |accords| {
        accords.add(&toujours.accords);
    });
    if let Some(patch) = patch {
        store.upsert(patch, true).map_err(|error| format!("L'accord ne vaut que cette fois : {error}"))?;
        state.publish(state.threads_snapshot_locked(&store));
    }
    Ok(())
}

/// Permet, une fois, ce que demandent les cartes ouvertes que `couverte` choisit.
async fn permettre_les_cartes(state: &AppState, thread_id: &str, couverte: impl Fn(&Accord) -> bool) {
    let mut cartes = state.interaction_waiters().lock().await;
    let couvertes: Vec<String> = cartes
        .iter()
        .filter(|(_, carte)| carte.thread_id == thread_id && carte.accord.as_ref().is_some_and(&couverte))
        .map(|(id, _)| id.clone())
        .collect();
    for carte in couvertes.iter().filter_map(|id| cartes.remove(id)) {
        if let Some(accord) = carte.accord {
            let _ = carte.tx.send(accord.une_fois);
        }
    }
}
