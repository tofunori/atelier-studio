//! Droits d'un chat : son mode, et ce que la personne y a permis « toujours ».
//! Sa fiche les garde, qu'ils changent au cadenas, sur une carte ou par l'agent
//! lui-même. La fenêtre et le message suivant les y lisent.

use crate::state::AppState;
use crate::thread_settings::permission_mode;
use crate::ws_router::{err_thread, json_msg};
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

pub(crate) fn accords(fiche: &Thread, provider: &str) -> PermissionGrants {
    fiche
        .extra
        .get(ACCORDS)
        .and_then(|accords| serde_json::from_value(accords[provider].clone()).ok())
        .unwrap_or_default()
}

/// Mode d'un message au moment où il part : le sien, sauf si un autre a été
/// choisi pendant qu'il attendait. Un message sans mode suit celui du chat.
pub(crate) fn mode_du_message(fiche: Option<&Thread>, msg: &Value, ecrit_le: i64) -> Option<String> {
    let du_chat = fiche.and_then(permission_mode);
    let du_message = msg["permissionMode"].as_str();
    let choisi_depuis = fiche.is_some_and(|fiche| choisi_le(fiche) > ecrit_le);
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

/// La fiche une fois ces accords gardés pour cet agent.
fn avec_les_accords(fiche: &Thread, provider: &str, mut accords: PermissionGrants) -> Value {
    for liste in [&mut accords.rules, &mut accords.directories] {
        liste.drain(..liste.len().saturating_sub(ACCORDS_MAX));
    }
    let mut tous = fiche.extra.get(ACCORDS).filter(|tous| tous.is_object()).cloned().unwrap_or_else(|| json!({}));
    tous[provider] = json!(accords);
    json!({"id": fiche.id, ACCORDS: tous})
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
        let mut accords = accords(fiche, provider);
        let nouveaux: PermissionGrants = serde_json::from_value(event.clone()).unwrap_or_default();
        if !accords.add(&nouveaux) {
            return;
        }
        avec_les_accords(fiche, provider, accords)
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
    let refus = |raison: &str| vec![err_thread(thread_id, format!("Le mode n'a pas changé : {raison}"))];
    let provider = {
        let mut store = state.threads().lock().await;
        let Some(fiche) = store.get(thread_id) else {
            return refus("ce chat n'existe plus.");
        };
        let provider = fiche.provider.clone();
        if !propose(&provider, mode) {
            return refus("cet agent ne le propose pas.");
        }
        let patch = avec_le_mode(fiche, mode, msg["permissionModeBeforePlan"].as_str());
        if let Err(error) = store.upsert(patch, true) {
            // La fenêtre garde son choix et l'enverra avec le message suivant.
            return vec![err_thread(thread_id, format!(
                "Le mode n'a pas pu être enregistré ({error}). Il vaudra dès ton prochain message."
            ))];
        }
        state.publish(state.threads_snapshot_locked(&store));
        provider
    };
    let now = state.harness().tour_ouvert(thread_id).await.is_none()
        || match state.provider(&provider) {
            Some(agent) => agent.set_permission_mode(thread_id, mode).await,
            None => false,
        };
    if now {
        permettre_les_cartes(state, thread_id, |accord| accord.libre_en.iter().any(|libre| libre == mode)).await;
    }
    vec![json_msg(json!({
        "type": "permissionModeSet", "threadId": thread_id, "permissionMode": mode, "now": now,
    }))]
}

fn propose(provider: &str, mode: &str) -> bool {
    atelier_protocol::builtin_providers()
        .iter()
        .any(|p| p.id == provider && p.capabilities.permission_modes.iter().any(|m| m == mode))
}

/// `forgetPermission` : retire un accord du chat, de la réponse en cours aussi.
pub(crate) async fn retirer_un_accord(state: &AppState, msg: &Value) -> Vec<String> {
    let thread_id = msg["threadId"].as_str().unwrap_or("");
    let (provider, accords) = {
        let mut store = state.threads().lock().await;
        let Some(fiche) = store.get(thread_id) else { return vec![] };
        let provider = fiche.provider.clone();
        let mut accords = accords(fiche, &provider);
        accords.rules.retain(|regle| msg["rule"] != json!(regle));
        accords.directories.retain(|dossier| msg["directory"] != json!(dossier));
        let patch = avec_les_accords(fiche, &provider, accords.clone());
        if let Err(error) = store.upsert(patch, true) {
            return vec![err_thread(thread_id, format!("L'accord n'a pas été retiré : {error}"))];
        }
        state.publish(state.threads_snapshot_locked(&store));
        (provider, accords)
    };
    if let Some(agent) = state.provider(&provider) {
        agent.set_permission_grants(thread_id, &accords).await;
    }
    vec![]
}

/// Ce que la personne permettrait en répondant à une carte ouverte.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Accord {
    une_fois: String,
    toujours: Option<Toujours>,
    /// Modes du cadenas où l'agent n'aurait pas demandé.
    libre_en: Vec<String>,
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
        let libre_en = carte.as_object_mut()?.remove("freeIn");
        let choix = carte.get_mut("choices")?.as_array_mut()?;
        let toujours = choix.iter_mut().find_map(|choix| {
            let accords = choix.as_object_mut()?.remove("grants")?;
            Some(Toujours {
                choix: choix["optionId"].as_str()?.to_string(),
                mode: accords["mode"].as_str().map(str::to_string),
                accords: serde_json::from_value(accords).ok()?,
            })
        });
        let une_fois = choix.iter().find(|choix| choix["kind"] == "allow_once")?["optionId"].as_str()?.to_string();
        let libre_en = libre_en.and_then(|modes| serde_json::from_value(modes).ok()).unwrap_or_default();
        Some(Self { une_fois, toujours, libre_en })
    }
}

impl Toujours {
    /// Vrai si permettre ceci permet aussi tout ce que demande `autre`.
    fn couvre(&self, autre: &Self) -> bool {
        let dedans = |ici: &[String], la: &[String]| la.iter().all(|accord| ici.contains(accord));
        self.mode == autre.mode
            && dedans(&self.accords.rules, &autre.accords.rules)
            && dedans(&self.accords.directories, &autre.accords.directories)
    }
}

/// Un « toujours » vient d'être choisi : les autres cartes ouvertes qui
/// demandent la même chose n'attendent pas un clic de plus.
pub(crate) async fn repondre_aux_memes(state: &AppState, thread_id: &str, accord: &Accord, reponse: &Value) {
    let Some(choisi) = accord.toujours.as_ref().filter(|toujours| reponse["optionId"] == toujours.choix.as_str()) else {
        return;
    };
    permettre_les_cartes(state, thread_id, |autre| {
        autre.toujours.as_ref().is_some_and(|demande| choisi.couvre(demande))
    })
    .await;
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
        let une_fois = carte.accord.map(|accord| accord.une_fois);
        let _ = carte.tx.send(json!({"optionId": une_fois}));
    }
}
