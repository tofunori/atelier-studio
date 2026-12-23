//! Délégation à un spécialiste (plan specialistes-2026-10-18, lot 2).
//!
//! Comme dans Claude Science, l'agent d'un fil (action `delegate`
//! d'`atelier_sessions`) ou l'utilisateur (`@Bayes …` dans le compositeur)
//! confie une sous-tâche à un spécialiste. Elle tourne dans un fil enfant lié
//! (plan 057) qui porte la fiche du spécialiste (copie `extra.consigne`, donc
//! ses instructions et ses seuls connecteurs MCP) et rend compte au parent
//! avec `report_to_parent`. Garde-fous :
//! - profondeur 1 : un fil délégué ne délègue pas à son tour ;
//! - au plus `MAX_EN_PARALLELE` spécialistes au travail pour un même parent ;
//! - un même spécialiste réutilise son fil enfant (il garde son contexte) ;
//! - Stop sur le parent arrête aussi ses spécialistes (`arreter_les_delegues`).

use crate::state::AppState;
use crate::ws_router::{broadcast_threads, json_msg};
use atelier_protocol::agent_mcp_limits as lim;
use atelier_store::{AgentLink, Thread};
use serde_json::{json, Value};
use uuid::Uuid;

pub const MAX_EN_PARALLELE: usize = 3;
const TACHE_MAX: usize = 20_000;
const TITRE_TACHE_MAX: usize = 48;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Par {
    Agent,
    Utilisateur,
}

impl Par {
    fn cle(self) -> &'static str {
        match self {
            Par::Agent => "agent",
            Par::Utilisateur => "user",
        }
    }
}

/// Identifiant de la fiche qu'un fil délégué porte (`extra.delegue`).
pub fn specialiste_delegue(thread: &Thread) -> Option<&str> {
    thread.extra.get("delegue")?.get("specialisteId")?.as_str()
}

/// Fil confié par son parent : à un spécialiste (`delegate`, `@Nom`) ou fil
/// de travail lancé par une conversation qui coordonne (`start_thread`).
/// Les deux comptent dans `MAX_EN_PARALLELE` et s'arrêtent avec le parent.
pub fn est_delegue(thread: &Thread) -> bool {
    thread.extra.get("delegue").is_some_and(Value::is_object)
}

/// Ligne de contexte qu'un coordinateur met en tête de tâche (« Projet :
/// /Users/… », un chemin seul) : elle ne dit pas ce que fait le fil, et un
/// chemin de dossier dans la rangée du fil principal fait désordre.
fn ligne_de_contexte(ligne: &str) -> bool {
    let bas = ligne.to_lowercase();
    let prefixe = bas.split(':').next().unwrap_or("").trim();
    let etiquette = bas.contains(':')
        && matches!(
            prefixe,
            "projet" | "project" | "dossier" | "folder" | "répertoire" | "repertoire" | "directory"
                | "working directory" | "cwd" | "racine" | "root" | "chemin" | "path" | "fichier" | "file"
        );
    etiquette || ligne.starts_with('/') || ligne.starts_with("~/")
}

/// Première ligne parlante de la tâche, sans balisage markdown de tête.
fn nettoyer_ligne(l: &str) -> &str {
    l.trim().trim_start_matches(['#', '>', '-', '*', ' ']).trim().trim_matches('*').trim()
}

fn ligne_de_titre(tache: &str) -> &str {
    let mut lignes = tache.lines().map(nettoyer_ligne).filter(|l| !l.is_empty());
    let premiere = lignes.clone().next().unwrap_or("");
    lignes.find(|l| !ligne_de_contexte(l)).unwrap_or(premiere)
}

fn titre(nom_court: &str, tache: &str) -> String {
    let ligne = ligne_de_titre(tache);
    let court: String = ligne.chars().take(TITRE_TACHE_MAX).collect();
    let court = if court.chars().count() < ligne.chars().count() {
        format!("{}…", court.trim_end())
    } else {
        court
    };
    if court.is_empty() {
        nom_court.to_string()
    } else {
        format!("{nom_court} · {court}")
    }
}

/// Message remis au fil du spécialiste.
pub fn message_de_tache(nom: &str, tache: &str) -> String {
    format!(
        "Task delegated to you as the specialist {nom}:\n{tache}\n\nWork on this task only. When you are done, call the MCP tool `atelier_sessions` with action \"report_to_parent\", a requestId and report.summary: a short summary of your result (files written, numbers, open questions). The parent can read your full answer with read_context."
    )
}

fn au_travail(state_mailbox: &atelier_store::AgentMailboxStore, parent_id: &str, child: &Thread) -> bool {
    child.status == "running"
        || state_mailbox
            .list_for_link(parent_id, &child.id)
            .iter()
            .any(|m| m.to_thread_id == child.id && matches!(m.status.as_str(), "queued" | "delivering"))
}

/// Modèle, effort et mode de permission du fil délégué. Ordre : le choix
/// explicite du compositeur (`@Nom` tapé par l'utilisateur), puis ceux du
/// fil parent. Un fil ordinaire garde son mode dans `lastTurn`, jamais à la
/// racine : sans ce repli, le spécialiste tournait sans mode, donc avec le
/// repli prudent du provider, et chacune de ses commandes attendait une
/// autorisation que personne ne voyait.
fn reglages_herites(parent: &Thread, explicites: Option<&Value>) -> serde_json::Map<String, Value> {
    let dernier_tour = parent
        .extra
        .get("lastTurn")
        .filter(|tour| tour.get("provider").and_then(Value::as_str) == Some(parent.provider.as_str()));
    let mut reglages = serde_json::Map::new();
    for cle in ["model", "effort", "permissionMode"] {
        let valeur = [
            explicites.and_then(|m| m.get(cle)),
            parent.extra.get(cle),
            dernier_tour.and_then(|tour| tour.get(cle)),
        ]
        .into_iter()
        .flatten()
        .find(|v| v.as_str().is_some_and(|s| !s.is_empty()));
        if let Some(v) = valeur {
            reglages.insert(cle.into(), v.clone());
        }
    }
    if reglages.contains_key("permissionMode") {
        reglages.insert(crate::permissions::CHOISI_LE.into(), json!(crate::permissions::maintenant()));
    }
    reglages
}

/// Fil dont le noyau Python sert à `thread` : celui du parent pour un fil
/// lié. Le spécialiste reprend ainsi les données déjà chargées au lieu de
/// repartir d'un noyau vide (ou coupé, son propre interrupteur l'étant).
pub async fn fil_du_noyau(state: &AppState, thread: &Thread) -> Thread {
    let Some(link) = &thread.agent_link else { return thread.clone() };
    let parent = state.threads().lock().await.get(&link.parent_thread_id).cloned();
    parent.unwrap_or_else(|| thread.clone())
}

/// Confie `tache` au spécialiste `fiche` depuis le fil `parent_id`.
pub async fn deleguer(
    state: &AppState,
    parent_id: &str,
    fiche: &Value,
    tache: &str,
    par: Par,
    request_id: &str,
    explicites: Option<&Value>,
) -> Result<Value, String> {
    let tache = tache.trim();
    if tache.is_empty() {
        return Err("missing_task".into());
    }
    if tache.len() > TACHE_MAX {
        return Err(atelier_protocol::agent_mcp_errors::PAYLOAD_TOO_LARGE.into());
    }
    let fiche_id = fiche.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    let consigne = crate::specialists::consigne_du_specialiste(fiche);
    let nom = consigne["specialiste"]["nom"].as_str().unwrap_or("").to_string();
    let nom_court = consigne["specialiste"]["nomCourt"].as_str().unwrap_or("").to_string();

    // Fil et enfants lus d'abord, boîte aux lettres ensuite, écriture en
    // dernier : jamais deux verrous tenus à la fois.
    let (parent, enfants) = {
        let store = state.threads().lock().await;
        let parent = store
            .get(parent_id)
            .cloned()
            .ok_or_else(|| atelier_protocol::agent_mcp_errors::CALLER_UNKNOWN.to_string())?;
        (parent, store.children_of(parent_id))
    };
    let mut reglages = reglages_herites(&parent, explicites);
    // L'interrupteur du noyau suit le parent : l'agent du spécialiste
    // apprend ainsi qu'il peut utiliser `atelier_python` (noyau partagé).
    reglages.insert(
        crate::kernel::ENABLED_KEY.into(),
        json!(crate::kernel::enabled(Some(&parent))),
    );
    if parent.agent_link.is_some() {
        return Err("delegation_depth_exceeded: a delegated specialist cannot delegate in turn".into());
    }
    if !matches!(parent.provider.as_str(), "claude" | "codex") || state.provider(&parent.provider).is_none() {
        return Err("specialist_provider_unsupported: delegation needs a Claude or Codex conversation".into());
    }
    if !parent.project_root.starts_with('/') {
        return Err("delegation_project_missing".into());
    }
    let existant = enfants
        .iter()
        .find(|t| specialiste_delegue(t) == Some(fiche_id.as_str()))
        .cloned();
    let (occupes, en_attente) = {
        let mailbox = state.mailbox().lock().await;
        let occupes = enfants
            .iter()
            .filter(|t| est_delegue(t))
            .filter(|t| Some(&t.id) != existant.as_ref().map(|e| &e.id))
            .filter(|t| au_travail(&mailbox, parent_id, t))
            .count();
        let en_attente = existant.as_ref().map_or(0, |e| {
            mailbox
                .list_for_link(parent_id, &e.id)
                .iter()
                .filter(|m| matches!(m.status.as_str(), "queued" | "delivering" | "paused"))
                .count() as u32
        });
        (occupes, en_attente)
    };
    if occupes >= MAX_EN_PARALLELE {
        return Err(format!(
            "specialists_busy: {MAX_EN_PARALLELE} specialists are already working for this conversation; wait for one to finish"
        ));
    }
    let (enfant_id, reutilise) = {
        let mut store = state.threads().lock().await;
        match existant {
            Some(enfant) => {
                let mut link = enfant.agent_link.clone().ok_or("relation_required")?;
                if par == Par::Utilisateur {
                    // `@Nom` : l'utilisateur reprend la main, le budget repart.
                    link.auto_delivery_used = 0;
                    link.auto_delivery_limit = crate::agent_mailbox::ECHANGES_PAR_TACHE
                        .max(en_attente.saturating_add(2))
                        .min(lim::MAX_AUTO_DELIVERY);
                } else {
                    // La tâche et son rapport : au moins deux remises de plus.
                    link.auto_delivery_limit = link
                        .auto_delivery_limit
                        .max(
                            link.auto_delivery_used
                                .saturating_add(en_attente)
                                .saturating_add(2),
                        )
                        .min(lim::MAX_AUTO_DELIVERY);
                }
                link.paused = false;
                // Nouvelle tâche : le rapport de la précédente ne vaut plus.
                let mut patch = json!({"id": enfant.id, "agentLink": link, "consigne": consigne, RAPPORT_CLE: null});
                patch.as_object_mut().unwrap().extend(reglages);
                store.upsert(patch, true)?;
                (enfant.id, true)
            }
            None => {
                if enfants.len() >= lim::MAX_CHILDREN {
                    return Err(format!("delegation_children_limit: at most {} linked threads", lim::MAX_CHILDREN));
                }
                let id = Uuid::new_v4().to_string();
                let now = atelier_store::iso_now();
                let link = AgentLink {
                    parent_thread_id: parent_id.to_string(),
                    role: "specialist".into(),
                    access: "read_write".into(),
                    created_at: now.clone(),
                    created_by: par.cle().into(),
                    auto_delivery_limit: crate::agent_mailbox::ECHANGES_PAR_TACHE,
                    auto_delivery_used: 0,
                    paused: false,
                };
                let mut patch = json!({
                    "id": id,
                    "projectRoot": parent.project_root,
                    "provider": parent.provider,
                    "title": titre(&nom_court, tache),
                    "sessionId": null,
                    "status": "idle",
                    "agentLink": link,
                    "createdAt": now,
                    "consigne": consigne,
                    "delegue": {"specialisteId": fiche_id, "par": par.cle()},
                });
                patch.as_object_mut().unwrap().extend(reglages);
                store.upsert(patch, false)?;
                (id, false)
            }
        }
    };

    if reutilise {
        // Ce que le budget retenait part avant la nouvelle tâche.
        crate::agent_mailbox::relancer_retenus(state, parent_id, &enfant_id).await;
    }

    let mut texte = message_de_tache(&nom, tache);
    if crate::kernel::enabled(Some(&parent)) {
        texte.push_str("\n\nThe persistent Python kernel of the parent conversation is shared with you: run Python with the MCP tool `atelier_python`, where its variables and loaded data are already in memory.");
    }
    match crate::agent_mailbox::enqueue_user_mention(state, parent_id, &enfant_id, &texte, request_id).await {
        Ok(delivery) => {
            for m in broadcast_threads(state).await {
                state.publish(m);
            }
            Ok(json!({
                "targetThreadId": enfant_id,
                "specialist": nom,
                "reused": reutilise,
                "delivery": delivery,
                "note": "The specialist works in a linked conversation beside this one and reports back with report_to_parent. Follow it with wait/read_context (targetThreadId) if you need its result in this turn.",
            }))
        }
        Err(error) => {
            if !reutilise {
                let _ = state.threads().lock().await.delete(&enfant_id);
            }
            Err(error)
        }
    }
}

/// Clé posée sur un fil enfant quand il a rendu compte (`report_to_parent`) :
/// la colonne l'affiche « Terminé » sous son parent. Effacée à la tâche
/// suivante que le parent lui confie.
pub const RAPPORT_CLE: &str = "rapportA";

/// Message remis à un fil de travail lancé par le coordinateur. Plusieurs fils
/// tournent dans le même dossier : aucun ne réécrit un manuscrit, chacun pose
/// ses réécritures en propositions que l'utilisateur accepte dans l'éditeur.
pub fn message_de_fil(tache: &str) -> String {
    format!(
        "Task from the conversation that coordinates this work (you are one of its threads):\n{tache}\n\nWork on this task only. Other threads may work in the same project at the same time, so do not rewrite a manuscript or text document (.tex, .md, .docx) yourself: anchor each proposed change on its passage with the MCP tool `atelier_annotate` (action \"note\": quote = the passage copied verbatim, comment = why, text = the rewritten passage); the user accepts or rejects it in the editor. Other files: touch only the ones this task names. If you need the user's answer to go on, ask it in one short question and stop. When you are done, call the MCP tool `atelier_sessions` with action \"report_to_parent\", a requestId and report.summary: a short summary of your result (proposals left, files written, open questions)."
    )
}

/// Action `start_thread` d'`atelier_sessions` : la conversation qui coordonne
/// lance un fil de travail pour une tâche quelconque (`task`, `title`,
/// `provider` facultatifs). Contrairement à `delegate`, chaque appel ouvre un
/// NOUVEAU fil (deux passages à réviser = deux fils) ; pour relancer un fil
/// existant, `send_message`. Mêmes garde-fous que la délégation.
pub async fn action_start_thread(state: &AppState, caller_id: &str, req: &Value) -> Result<Value, String> {
    let tache = req.get("task").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if tache.is_empty() {
        return Err("missing_task".into());
    }
    if tache.len() > TACHE_MAX {
        return Err(atelier_protocol::agent_mcp_errors::PAYLOAD_TOO_LARGE.into());
    }
    let request_id = req
        .get("requestId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let (parent, enfants) = {
        let store = state.threads().lock().await;
        let parent = store
            .get(caller_id)
            .cloned()
            .ok_or_else(|| atelier_protocol::agent_mcp_errors::CALLER_UNKNOWN.to_string())?;
        (parent, store.children_of(caller_id))
    };
    if parent.agent_link.is_some() {
        return Err("delegation_depth_exceeded: a thread cannot start threads in turn; report to the coordinating conversation instead".into());
    }
    if !parent.project_root.starts_with('/') {
        return Err("delegation_project_missing".into());
    }
    let provider = req
        .get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .unwrap_or(parent.provider.as_str())
        .to_ascii_lowercase();
    if !matches!(provider.as_str(), "claude" | "codex") || state.provider(&provider).is_none() {
        return Err("specialist_provider_unsupported: threads run with Claude or Codex".into());
    }
    if enfants.len() >= lim::MAX_CHILDREN {
        return Err(format!("delegation_children_limit: at most {} linked threads", lim::MAX_CHILDREN));
    }
    let occupes = {
        let mailbox = state.mailbox().lock().await;
        enfants.iter().filter(|t| est_delegue(t)).filter(|t| au_travail(&mailbox, caller_id, t)).count()
    };
    if occupes >= MAX_EN_PARALLELE {
        return Err(format!(
            "specialists_busy: {MAX_EN_PARALLELE} threads are already working for this conversation; wait for one to finish"
        ));
    }
    // Modèle et effort ne valent que pour le même fournisseur ; le noyau
    // Python et le mode de permission suivent toujours le parent.
    let mut reglages = reglages_herites(&parent, None);
    if provider != parent.provider {
        reglages.retain(|cle, _| cle == "permissionMode" || cle == crate::permissions::CHOISI_LE);
    }
    reglages.insert(crate::kernel::ENABLED_KEY.into(), json!(crate::kernel::enabled(Some(&parent))));
    let titre_demande = req.get("title").and_then(Value::as_str).map(str::trim).unwrap_or("");
    let titre_fil = if titre_demande.is_empty() {
        titre("Fil", &tache)
    } else {
        titre_demande.chars().take(TITRE_TACHE_MAX + 16).collect()
    };
    let enfant_id = Uuid::new_v4().to_string();
    {
        let now = atelier_store::iso_now();
        let link = AgentLink {
            parent_thread_id: caller_id.to_string(),
            role: "thread".into(),
            access: "read_write".into(),
            created_at: now.clone(),
            created_by: Par::Agent.cle().into(),
            auto_delivery_limit: crate::agent_mailbox::ECHANGES_PAR_TACHE,
            auto_delivery_used: 0,
            paused: false,
        };
        let mut patch = json!({
            "id": enfant_id,
            "projectRoot": parent.project_root,
            "provider": provider,
            "title": titre_fil,
            "sessionId": null,
            "status": "idle",
            "agentLink": link,
            "createdAt": now,
            "delegue": {"fil": true, "par": Par::Agent.cle()},
        });
        patch.as_object_mut().unwrap().extend(reglages);
        state.threads().lock().await.upsert(patch, false)?;
    }
    let mut texte = message_de_fil(&tache);
    if crate::kernel::enabled(Some(&parent)) {
        texte.push_str("\n\nThe persistent Python kernel of the coordinating conversation is shared with you: run Python with the MCP tool `atelier_python`, where its variables and loaded data are already in memory.");
    }
    match crate::agent_mailbox::enqueue_user_mention(state, caller_id, &enfant_id, &texte, &request_id).await {
        Ok(delivery) => {
            for m in broadcast_threads(state).await {
                state.publish(m);
            }
            Ok(json!({
                "targetThreadId": enfant_id,
                "title": titre_fil,
                "provider": provider,
                "delivery": delivery,
                "note": "The thread works beside this conversation; the user sees it under this conversation and can open it. It reports back with report_to_parent, which wakes you. Send it a follow-up with send_message (targetThreadId).",
            }))
        }
        Err(error) => {
            let _ = state.threads().lock().await.delete(&enfant_id);
            Err(error)
        }
    }
}

/// Un fil enfant a rendu compte : la colonne le montre « Terminé ».
pub async fn noter_rapport(state: &AppState, enfant_id: &str) {
    let fait = state
        .threads()
        .lock()
        .await
        .upsert(json!({"id": enfant_id, RAPPORT_CLE: atelier_store::iso_now()}), true)
        .is_ok();
    if fait {
        for m in broadcast_threads(state).await {
            state.publish(m);
        }
    }
}

/// Le parent confie une suite à un fil qui avait rendu compte : il repasse
/// « au travail » dans la colonne.
pub async fn effacer_rapport(state: &AppState, enfant_id: &str) {
    let efface = {
        let mut store = state.threads().lock().await;
        let marque = store.get(enfant_id).is_some_and(|t| t.extra.get(RAPPORT_CLE).is_some_and(|v| !v.is_null()));
        marque && store.upsert(json!({"id": enfant_id, RAPPORT_CLE: null}), true).is_ok()
    };
    if efface {
        for m in broadcast_threads(state).await {
            state.publish(m);
        }
    }
}

/// Fil à prévenir quand un fil lié (spécialiste délégué ou agent `@codex`)
/// attend une autorisation : son parent, avec le titre de l'enfant.
/// L'utilisateur regarde le parent, pas l'enfant : sans copie, la carte
/// restait invisible et le tour de l'enfant figé jusqu'à son délai.
#[derive(Debug, Clone)]
pub struct ParentAPrevenir {
    pub parent_id: String,
    pub enfant_id: String,
    pub titre: String,
}

pub async fn parent_a_prevenir(state: &AppState, thread_id: &str) -> Option<ParentAPrevenir> {
    let store = state.threads().lock().await;
    let enfant = store.get(thread_id)?;
    let parent_id = enfant.agent_link.as_ref()?.parent_thread_id.clone();
    store.get(&parent_id)?;
    Some(ParentAPrevenir { parent_id, enfant_id: enfant.id.clone(), titre: enfant.title.clone() })
}

/// Recopie une carte d'interaction de l'enfant (même `requestId`, donc
/// mise à jour en place quand elle passe répondue ou expirée) dans le fil
/// parent. `forThreadId` dit au client d'y répondre au nom de l'enfant.
pub fn relayer_carte_au_parent(state: &AppState, cible: &ParentAPrevenir, carte: &Value) {
    let mut ev = carte.clone();
    let Some(obj) = ev.as_object_mut() else { return };
    obj.insert("forThreadId".into(), json!(cible.enfant_id));
    obj.insert("forTitle".into(), json!(cible.titre));
    obj.insert(
        "meta".into(),
        json!({
            "threadId": cible.parent_id,
            "sequence": state.journal().next_sequence(&cible.parent_id),
            "eventId": Uuid::new_v4().to_string(),
            "ts": std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0),
        }),
    );
    let _ = state.journal().append(&ev);
    state.publish(json_msg(json!({"type": "event", "threadId": cible.parent_id, "event": ev})));
}

/// Action `delegate` d'`atelier_sessions` (`specialist`, `task`).
pub async fn action_delegate(state: &AppState, caller_id: &str, req: &Value) -> Result<Value, String> {
    let designation = req.get("specialist").and_then(Value::as_str).unwrap_or("").trim();
    if designation.is_empty() {
        return Err("missing_specialist".into());
    }
    let settings = atelier_store::read_settings(&state.settings_path()).unwrap_or(Value::Null);
    let fiche = crate::specialists::fiche_designee(&settings, designation)
        .ok_or_else(|| format!("specialist_unknown: {designation} (see action specialists)"))?;
    let tache = req.get("task").and_then(Value::as_str).unwrap_or("");
    let request_id = req
        .get("requestId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    deleguer(state, caller_id, &fiche, tache, Par::Agent, &request_id, None).await
}

fn echec_mention(thread_id: &str, request_id: &str, message: impl Into<String>) -> String {
    json_msg(json!({
        "type": "agentMentionFailed",
        "threadId": thread_id,
        "requestId": request_id,
        "message": message.into(),
    }))
}

/// `@NomCourt tâche` tapé dans le compositeur (`mentionAgent` avec
/// `specialistId`).
pub async fn handle_mention_specialiste(state: &AppState, msg: &Value) -> Vec<String> {
    let source_id = msg.get("sourceThreadId").and_then(Value::as_str).unwrap_or("");
    let specialiste_id = msg.get("specialistId").and_then(Value::as_str).unwrap_or("");
    let text = msg.get("text").and_then(Value::as_str).unwrap_or("").trim();
    let request_id = msg.get("requestId").and_then(Value::as_str).unwrap_or("");
    if source_id.is_empty() || specialiste_id.is_empty() || text.is_empty() || request_id.is_empty() {
        return vec![echec_mention(source_id, request_id, "mentionAgent: champs requis manquants")];
    }
    let settings = atelier_store::read_settings(&state.settings_path()).unwrap_or(Value::Null);
    let Some(fiche) = crate::specialists::fiche_designee(&settings, specialiste_id) else {
        return vec![echec_mention(source_id, request_id, "Ce spécialiste n'existe plus dans Réglages › Spécialistes.")];
    };

    let display_text = msg.get("displayText").and_then(Value::as_str).unwrap_or(text);
    let user_event = json!({
        "kind": "user",
        "text": display_text,
        "meta": {
            "threadId": source_id,
            "sequence": state.journal().next_sequence(source_id),
            "eventId": Uuid::new_v4().to_string(),
            "messageId": request_id,
            "ts": std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0),
        }
    });
    let _ = state.journal().append(&user_event);
    state.publish(json_msg(json!({"type":"event", "threadId":source_id, "event":user_event})));

    match deleguer(state, source_id, &fiche, text, Par::Utilisateur, request_id, Some(msg)).await {
        Ok(reponse) => {
            let mut out = vec![json_msg(json!({
                "type": "agentMentionAccepted",
                "sourceThreadId": source_id,
                "targetThreadId": reponse["targetThreadId"],
                "specialistId": specialiste_id,
                "requestId": request_id,
                "reused": reponse["reused"],
                "delivery": reponse["delivery"],
            }))];
            out.extend(broadcast_threads(state).await);
            out
        }
        Err(error) => vec![echec_mention(source_id, request_id, message_lisible(&error))],
    }
}

/// Message d'échec montré dans le fil quand l'utilisateur a tapé @Nom.
fn message_lisible(code: &str) -> String {
    let cle = code.split(':').next().unwrap_or(code);
    match cle {
        "specialists_busy" => format!("{MAX_EN_PARALLELE} spécialistes travaillent déjà pour ce fil : attends qu'un d'eux ait fini."),
        "delegation_depth_exceeded" => "Un spécialiste délégué ne peut pas déléguer à son tour.".into(),
        "specialist_provider_unsupported" => "La délégation demande un fil Claude ou Codex.".into(),
        "delegation_children_limit" => format!("Ce fil a déjà {} fils liés.", lim::MAX_CHILDREN),
        _ => format!("Délégation impossible ({code})."),
    }
}

/// Stop sur un fil : ses spécialistes délégués s'arrêtent aussi, et les
/// tâches qu'il leur avait confiées et qui attendent ne partent plus.
pub async fn arreter_les_delegues(state: &AppState, parent_id: &str) -> Vec<String> {
    let delegues: Vec<Thread> = {
        let store = state.threads().lock().await;
        store
            .children_of(parent_id)
            .into_iter()
            .filter(est_delegue)
            .collect()
    };
    let now = atelier_store::iso_now();
    for enfant in &delegues {
        {
            let mut mailbox = state.mailbox().lock().await;
            let en_attente: Vec<String> = mailbox
                .list_for_link(parent_id, &enfant.id)
                .into_iter()
                .filter(|m| m.to_thread_id == enfant.id && matches!(m.status.as_str(), "queued" | "paused"))
                .map(|m| m.id)
                .collect();
            for id in en_attente {
                let _ = mailbox.update_status(&id, "failed", Some("cancelled_by_parent".into()), &now);
            }
        }
        if state.harness().is_running(&enfant.id).await {
            state.harness().request_cancel(&enfant.id);
            if let Some(p) = state.provider(&enfant.provider) {
                let _ = p.interrupt(&enfant.id).await;
            }
        }
    }
    delegues.into_iter().map(|t| t.id).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::AppPaths;

    fn etat() -> AppState {
        let dir = tempfile::tempdir().unwrap().keep();
        let s = AppState::new(AppPaths::from_app_dir(dir), None, "t".into(), "0.1.0".into(), "hash".into(), "/tmp".into())
            .with_test_provider("codex");
        atelier_store::write_settings(
            &s.settings_path(),
            &json!({"specialistes": [
                {"id": "s1", "nom": "Analyste stats", "nomCourt": "Stats", "role": "Modèles", "instructions": "Vérifie R-hat.", "skills": [], "tousSkills": true, "connecteurs": ["ragdoc"], "visible": true},
                {"id": "s2", "nom": "Réviseur", "nomCourt": "Revue", "role": "", "instructions": "", "skills": [], "tousSkills": true, "connecteurs": [], "visible": true},
                {"id": "s3", "nom": "Code", "nomCourt": "Code", "role": "", "instructions": "", "skills": [], "tousSkills": true, "connecteurs": [], "visible": true},
                {"id": "s4", "nom": "Figures", "nomCourt": "Figures", "role": "", "instructions": "", "skills": [], "tousSkills": true, "connecteurs": [], "visible": true}
            ]}),
        );
        s
    }

    async fn parent(s: &AppState) {
        s.threads()
            .lock()
            .await
            .upsert(json!({"id": "p", "projectRoot": "/tmp/proj", "provider": "codex", "title": "P", "status": "idle", "model": "gpt-x"}), false)
            .unwrap();
    }

    #[tokio::test]
    async fn deleguer_cree_un_fil_lie_qui_porte_la_fiche_puis_le_reutilise() {
        let s = etat();
        parent(&s).await;
        let r = action_delegate(&s, "p", &json!({"specialist": "@stats", "task": "Vérifie la convergence de M3"})).await.unwrap();
        let id = r["targetThreadId"].as_str().unwrap().to_string();
        assert_eq!(r["reused"], false);
        {
            let store = s.threads().lock().await;
            let enfant = store.get(&id).unwrap();
            assert_eq!(enfant.provider, "codex");
            assert_eq!(enfant.title, "Stats · Vérifie la convergence de M3");
            assert_eq!(enfant.agent_link.as_ref().unwrap().parent_thread_id, "p");
            assert_eq!(specialiste_delegue(enfant), Some("s1"));
            assert_eq!(enfant.extra["model"], "gpt-x");
            let consigne = &enfant.extra["consigne"];
            assert!(consigne["texte"].as_str().unwrap().contains("Vérifie R-hat."));
            assert_eq!(consigne["specialiste"]["connecteurs"], json!(["ragdoc"]));
        }
        let messages = s.mailbox().lock().await.list_for_link("p", &id);
        assert!(messages.iter().any(|m| m.text.contains("Vérifie la convergence de M3") && m.text.contains("report_to_parent")));

        let encore = action_delegate(&s, "p", &json!({"specialist": "Analyste stats", "task": "Et M4"})).await.unwrap();
        assert_eq!(encore["targetThreadId"], id.as_str());
        assert_eq!(encore["reused"], true);
        assert_eq!(s.threads().lock().await.children_of("p").len(), 1);
    }

    #[tokio::test]
    async fn le_specialiste_herite_du_mode_de_permission_du_dernier_tour() {
        let s = etat();
        s.threads()
            .lock()
            .await
            .upsert(
                json!({"id": "p", "projectRoot": "/tmp/proj", "provider": "codex", "title": "P", "status": "idle",
                       "lastTurn": {"provider": "codex", "model": "gpt-y", "effort": "high", "permissionMode": "bypassPermissions"}}),
                false,
            )
            .unwrap();
        let r = action_delegate(&s, "p", &json!({"specialist": "Stats", "task": "t"})).await.unwrap();
        let id = r["targetThreadId"].as_str().unwrap().to_string();
        {
            let store = s.threads().lock().await;
            let enfant = store.get(&id).unwrap();
            assert_eq!(enfant.extra["permissionMode"], "bypassPermissions");
            assert_eq!(enfant.extra["model"], "gpt-y");
            assert_eq!(enfant.extra["effort"], "high");
        }
        // Le choix du compositeur l'emporte, aussi sur un fil réutilisé.
        let mention = json!({"sourceThreadId": "p", "specialistId": "s1", "text": "suite", "requestId": "r2", "permissionMode": "acceptEdits", "model": ""});
        handle_mention_specialiste(&s, &mention).await;
        let store = s.threads().lock().await;
        let enfant = store.get(&id).unwrap();
        assert_eq!(enfant.extra["permissionMode"], "acceptEdits");
        assert_eq!(enfant.extra["model"], "gpt-y");
    }

    #[tokio::test]
    async fn le_specialiste_travaille_dans_le_noyau_du_parent() {
        let s = etat();
        s.threads()
            .lock()
            .await
            .upsert(json!({"id": "p", "projectRoot": "/tmp/proj", "provider": "codex", "title": "P", "status": "idle", "kernelEnabled": true}), false)
            .unwrap();
        let r = action_delegate(&s, "p", &json!({"specialist": "Stats", "task": "t"})).await.unwrap();
        let id = r["targetThreadId"].as_str().unwrap().to_string();
        let enfant = s.threads().lock().await.get(&id).cloned().unwrap();
        assert_eq!(enfant.extra["kernelEnabled"], true);
        assert_eq!(fil_du_noyau(&s, &enfant).await.id, "p");
        let messages = s.mailbox().lock().await.list_for_link("p", &id);
        assert!(messages.iter().any(|m| m.text.contains("atelier_python")));
        // Le noyau consulté est celui du parent, interrupteur compris.
        let statut = crate::kernel::action(&s, &id, "kernel_status", &json!({})).await.unwrap();
        assert_eq!(statut["enabled"], true);
        s.threads().lock().await.upsert(json!({"id": "p", "kernelEnabled": false}), true).unwrap();
        let coupe = crate::kernel::action(&s, &id, "kernel_run", &json!({"code": "1"})).await.unwrap_err();
        assert!(coupe.starts_with("kernel_disabled"), "{coupe}");
    }

    #[tokio::test]
    async fn garde_fous_profondeur_inconnu_et_trois_au_plus() {
        let s = etat();
        parent(&s).await;
        assert!(action_delegate(&s, "p", &json!({"specialist": "nope", "task": "x"})).await.unwrap_err().starts_with("specialist_unknown"));
        assert_eq!(action_delegate(&s, "p", &json!({"specialist": "Stats", "task": " "})).await.unwrap_err(), "missing_task");

        let mut enfants = Vec::new();
        for nom in ["Stats", "Revue", "Code"] {
            let r = action_delegate(&s, "p", &json!({"specialist": nom, "task": "t"})).await.unwrap();
            enfants.push(r["targetThreadId"].as_str().unwrap().to_string());
        }
        let trop = action_delegate(&s, "p", &json!({"specialist": "Figures", "task": "t"})).await.unwrap_err();
        assert!(trop.starts_with("specialists_busy"), "{trop}");
        // Un spécialiste déjà au travail reçoit quand même sa tâche suivante.
        assert!(action_delegate(&s, "p", &json!({"specialist": "Stats", "task": "suite"})).await.is_ok());

        let profond = action_delegate(&s, &enfants[0], &json!({"specialist": "Figures", "task": "t"})).await.unwrap_err();
        assert!(profond.starts_with("delegation_depth_exceeded"), "{profond}");
    }

    #[tokio::test]
    async fn stop_sur_le_parent_annule_les_taches_en_attente() {
        let s = etat();
        parent(&s).await;
        let r = action_delegate(&s, "p", &json!({"specialist": "Stats", "task": "t"})).await.unwrap();
        let id = r["targetThreadId"].as_str().unwrap().to_string();
        let arretes = arreter_les_delegues(&s, "p").await;
        assert_eq!(arretes, [id.clone()]);
        let statuts: Vec<String> = s.mailbox().lock().await.list_for_link("p", &id).into_iter().map(|m| m.status).collect();
        assert!(statuts.iter().all(|st| st != "queued"), "{statuts:?}");
    }

    #[tokio::test]
    async fn une_mention_de_l_utilisateur_delegue_et_s_affiche_dans_le_parent() {
        let s = etat();
        parent(&s).await;
        let out = handle_mention_specialiste(
            &s,
            &json!({"sourceThreadId": "p", "specialistId": "s2", "text": "Relis la section 3", "displayText": "@Revue Relis la section 3", "requestId": "r1"}),
        )
        .await;
        let ack = out
            .iter()
            .filter_map(|raw| serde_json::from_str::<Value>(raw).ok())
            .find(|v| v["type"] == "agentMentionAccepted")
            .expect("ack");
        assert_eq!(ack["specialistId"], "s2");
        let events = s.journal().materialize("p");
        assert!(events.iter().any(|e| e["kind"] == "user" && e["text"] == "@Revue Relis la section 3"));
        let raté = handle_mention_specialiste(&s, &json!({"sourceThreadId": "p", "specialistId": "zz", "text": "x", "requestId": "r2"})).await;
        assert!(raté[0].contains("agentMentionFailed"));
    }

    async fn epuiser(s: &AppState, id: &str) {
        let mut store = s.threads().lock().await;
        let mut link = store.get(id).unwrap().agent_link.clone().unwrap();
        link.auto_delivery_used = link.auto_delivery_limit;
        store.upsert(json!({"id": id, "agentLink": link}), true).unwrap();
    }

    async fn lien(s: &AppState, id: &str) -> AgentLink {
        s.threads().lock().await.get(id).unwrap().agent_link.clone().unwrap()
    }

    async fn remis_en_file(s: &AppState, message_id: &str) -> bool {
        s.mailbox().lock().await.queued().iter().any(|m| m.id == message_id)
    }

    #[tokio::test]
    async fn une_delegation_laisse_de_la_marge_pour_une_suite_du_parent() {
        let s = etat();
        parent(&s).await;
        let r = action_delegate(&s, "p", &json!({"specialist": "Figures", "task": "Refais le panneau b"})).await.unwrap();
        let id = r["targetThreadId"].as_str().unwrap().to_string();
        assert_eq!(lien(&s, &id).await.auto_delivery_limit, crate::agent_mailbox::ECHANGES_PAR_TACHE);
        // La tâche et le rapport sont passés : la consigne corrigée doit
        // encore partir (c'est elle que le budget de 2 retenait).
        {
            let mut store = s.threads().lock().await;
            let mut link = store.get(&id).unwrap().agent_link.clone().unwrap();
            link.auto_delivery_used = 2;
            store.upsert(json!({"id": id, "agentLink": link}), true).unwrap();
        }
        let suite = crate::agent_mailbox::action_send_message(&s, "p", &json!({"targetThreadId": id, "text": "Panneau b en barres", "requestId": "suite"}))
            .await
            .unwrap();
        assert_eq!(suite["status"], "queued", "{suite}");
    }

    #[tokio::test]
    async fn un_message_retenu_repart_quand_l_utilisateur_reprend_la_main() {
        let s = etat();
        parent(&s).await;
        let r = action_delegate(&s, "p", &json!({"specialist": "Figures", "task": "t"})).await.unwrap();
        let id = r["targetThreadId"].as_str().unwrap().to_string();
        epuiser(&s, &id).await;
        let retenu = crate::agent_mailbox::action_send_message(&s, "p", &json!({"targetThreadId": id, "text": "suite", "requestId": "retenu"}))
            .await
            .unwrap();
        assert_eq!(retenu["status"], "paused");
        assert_eq!(retenu["errorCode"], "budget_exhausted");
        assert!(retenu["note"].as_str().unwrap().contains("Do not resend"));
        let message_id = retenu["messageId"].as_str().unwrap().to_string();

        // Un message de l'utilisateur dans le fil parent recharge et relance.
        crate::agent_mailbox::recharger_apres_message_humain(&s, "p").await;
        assert!(remis_en_file(&s, &message_id).await);
        let link = lien(&s, &id).await;
        assert_eq!(link.auto_delivery_used, 0);
        assert!(link.auto_delivery_limit >= crate::agent_mailbox::ECHANGES_PAR_TACHE);
    }

    #[tokio::test]
    async fn arobase_nom_recharge_un_specialiste_epuise() {
        let s = etat();
        parent(&s).await;
        let r = action_delegate(&s, "p", &json!({"specialist": "Figures", "task": "t"})).await.unwrap();
        let id = r["targetThreadId"].as_str().unwrap().to_string();
        epuiser(&s, &id).await;
        let retenu = crate::agent_mailbox::action_send_message(&s, "p", &json!({"targetThreadId": id, "text": "suite", "requestId": "retenu"}))
            .await
            .unwrap();
        let message_id = retenu["messageId"].as_str().unwrap().to_string();
        handle_mention_specialiste(&s, &json!({"sourceThreadId": "p", "specialistId": "s4", "text": "vas-y", "requestId": "r9"})).await;
        assert_eq!(lien(&s, &id).await.auto_delivery_used, 0);
        assert!(remis_en_file(&s, &message_id).await);
    }

    #[tokio::test]
    async fn reprendre_un_lien_relance_aussi_ce_que_le_budget_retenait() {
        let s = etat();
        parent(&s).await;
        let r = action_delegate(&s, "p", &json!({"specialist": "Figures", "task": "t"})).await.unwrap();
        let id = r["targetThreadId"].as_str().unwrap().to_string();
        epuiser(&s, &id).await;
        let retenu = crate::agent_mailbox::action_send_message(&s, "p", &json!({"targetThreadId": id, "text": "suite", "requestId": "retenu"}))
            .await
            .unwrap();
        let message_id = retenu["messageId"].as_str().unwrap().to_string();
        // Continuer depuis le fil parent : le chat donne son fil et celui d'en face.
        crate::agent_links::handle_set_link_paused(&s, &json!({"threadId": "p", "peerThreadId": id, "paused": false})).await;
        assert!(remis_en_file(&s, &message_id).await);
        assert_eq!(lien(&s, &id).await.auto_delivery_used, 0);
    }

    #[tokio::test]
    async fn lancer_un_fil_ouvre_un_nouveau_fil_a_chaque_tache() {
        let s = etat();
        parent(&s).await;
        let a = action_start_thread(&s, "p", &json!({"task": "Resserre le résumé", "title": "Résumé · resserrer"})).await.unwrap();
        let b = action_start_thread(&s, "p", &json!({"task": "Ajoute Box 2017 au §2.3"})).await.unwrap();
        assert_ne!(a["targetThreadId"], b["targetThreadId"]);
        let ida = a["targetThreadId"].as_str().unwrap().to_string();
        {
            let store = s.threads().lock().await;
            let fil = store.get(&ida).unwrap();
            assert_eq!(fil.title, "Résumé · resserrer");
            assert_eq!(fil.provider, "codex");
            assert_eq!(fil.extra["model"], "gpt-x");
            assert!(est_delegue(fil) && specialiste_delegue(fil).is_none());
            assert_eq!(fil.agent_link.as_ref().unwrap().parent_thread_id, "p");
            let idb = b["targetThreadId"].as_str().unwrap();
            assert_eq!(store.get(idb).unwrap().title, "Fil · Ajoute Box 2017 au §2.3");
        }
        let messages = s.mailbox().lock().await.list_for_link("p", &ida);
        assert!(messages.iter().any(|m| m.text.contains("Resserre le résumé") && m.text.contains("atelier_annotate") && m.text.contains("report_to_parent")));
    }

    #[tokio::test]
    async fn les_fils_comptent_avec_les_specialistes_et_ne_lancent_pas_de_fils() {
        let s = etat();
        parent(&s).await;
        let fil = action_start_thread(&s, "p", &json!({"task": "a"})).await.unwrap();
        action_start_thread(&s, "p", &json!({"task": "b"})).await.unwrap();
        action_delegate(&s, "p", &json!({"specialist": "Stats", "task": "c"})).await.unwrap();
        let trop = action_start_thread(&s, "p", &json!({"task": "d"})).await.unwrap_err();
        assert!(trop.starts_with("specialists_busy"), "{trop}");
        let trop = action_delegate(&s, "p", &json!({"specialist": "Revue", "task": "d"})).await.unwrap_err();
        assert!(trop.starts_with("specialists_busy"), "{trop}");
        let id = fil["targetThreadId"].as_str().unwrap();
        let profond = action_start_thread(&s, id, &json!({"task": "x"})).await.unwrap_err();
        assert!(profond.starts_with("delegation_depth_exceeded"), "{profond}");
        assert_eq!(action_start_thread(&s, "p", &json!({"task": "  "})).await.unwrap_err(), "missing_task");
        assert!(action_start_thread(&s, "p", &json!({"task": "x", "provider": "opencode"})).await.unwrap_err().starts_with("specialist_provider_unsupported"));
        // Stop sur le coordinateur arrête aussi ses fils.
        assert_eq!(arreter_les_delegues(&s, "p").await.len(), 3);
    }

    #[tokio::test]
    async fn le_rapport_marque_le_fil_puis_une_suite_l_efface() {
        let s = etat();
        parent(&s).await;
        let r = action_start_thread(&s, "p", &json!({"task": "a"})).await.unwrap();
        let id = r["targetThreadId"].as_str().unwrap().to_string();
        let marque = |s: &AppState, id: &str| {
            let s = s.clone();
            let id = id.to_string();
            async move { s.threads().lock().await.get(&id).unwrap().extra.get(RAPPORT_CLE).is_some_and(|v| !v.is_null()) }
        };
        assert!(!marque(&s, &id).await);
        crate::agent_mailbox::action_report_to_parent(&s, &id, &json!({"requestId": "r1", "report": {"summary": "fait"}}))
            .await
            .unwrap();
        assert!(marque(&s, &id).await);
        crate::agent_mailbox::action_send_message(&s, "p", &json!({"targetThreadId": id, "text": "encore", "requestId": "s1"}))
            .await
            .unwrap();
        assert!(!marque(&s, &id).await);
    }

    #[test]
    fn le_message_du_fil_demande_des_propositions_et_un_rapport() {
        let m = message_de_fil("Resserre le résumé");
        assert!(m.contains("Resserre le résumé") && m.contains("atelier_annotate") && m.contains("report_to_parent"));
    }

    #[test]
    fn le_titre_reprend_le_nom_court_et_la_premiere_ligne() {
        assert_eq!(titre("Bayes", "\n  vérifie la convergence de M3\nensuite…"), "Bayes · vérifie la convergence de M3");
        let long = "x".repeat(80);
        assert!(titre("Bayes", &long).ends_with('…'));
        assert_eq!(titre("Bayes", "   "), "Bayes");
    }

    #[test]
    fn le_titre_saute_le_chemin_du_projet() {
        let tache = "Projet : /Users/t/Documents/Doctorat/Chapitre1\n\n**Relis le chapitre 1 au style de Nature**\nensuite…";
        assert_eq!(titre("Nature", tache), "Nature · Relis le chapitre 1 au style de Nature");
        assert_eq!(titre("Code", "/Users/t/proj\n## Version B′ : Phelps seule"), "Code · Version B′ : Phelps seule");
        // Rien d'autre que du contexte : on garde la première ligne.
        assert_eq!(titre("Code", "Projet : /a/b"), "Code · Projet : /a/b");
        // Un deux-points ordinaire n'est pas du contexte.
        assert_eq!(titre("Code", "Version B′ : Phelps seule"), "Code · Version B′ : Phelps seule");
    }

    #[test]
    fn la_tache_demande_un_rapport_au_parent() {
        let m = message_de_tache("Analyste stats", "vérifie M3");
        assert!(m.contains("Analyste stats") && m.contains("vérifie M3") && m.contains("report_to_parent"));
    }

    #[test]
    fn les_codes_d_echec_deviennent_lisibles() {
        assert!(message_lisible("specialists_busy: 3 …").contains("3 spécialistes"));
        assert!(message_lisible("delegation_depth_exceeded: x").contains("déléguer"));
        assert!(message_lisible("autre").contains("autre"));
    }
}
