//! « /clear » : le chat garde tout ce qu'il montre, l'agent n'en garde rien. Le
//! message suivant lui ouvre une session neuve, qui reçoit les instructions
//! d'Atelier comme la toute première.

use super::*;
use atelier_store::Thread;

pub(super) async fn handle_clear(state: &AppState, msg: &Value) -> Vec<String> {
    let thread_id = msg["threadId"].as_str().unwrap_or("");
    let refus = |raison: &str| vec![err_thread(thread_id, format!("Le contexte n'a pas été vidé : {raison}"))];
    // La fin d'une réponse inscrit sa session dans la fiche : elle remettrait celle
    // qu'on oublie ici. Aucun message ne part non plus pendant ce temps.
    let _entree = state.harness().entrer(thread_id).await;
    if state.harness().is_running(thread_id).await || state.harness().occupe(thread_id).await {
        return refus("une réponse est en cours. Réessaie quand elle sera finie.");
    }
    let Some(thread) = state.threads().lock().await.get(thread_id).cloned() else {
        return refus("ce chat n'existe plus.");
    };
    arreter_l_objectif(state, &thread).await;
    let oubli = json!({
        "id": thread_id,
        "sessionId": null,
        "forkPending": false,
        "forkAt": null,
        "forkContext": null,
        "messagesNonLus": null,
        "blocksSeededFor": null,
        "agentContextSeededAt": null,
    });
    if let Err(error) = state.threads().lock().await.upsert_durable(oubli, false) {
        return refus(&error.to_string());
    }
    // Dans un chat sans un message, la marque serait seule.
    if thread.session_id.is_some() || state.journal().has_journal(thread_id) {
        let sink = crate::send::make_emit(state.clone(), thread_id.to_string());
        let fil = state.harness().harness_for(thread_id, &thread.provider, sink).await;
        let dit = fil.lock().await.emit_global(json!({"kind":"tool", "name":"__session-cleared"}), "atelier");
        if let Err(error) = dit {
            tracing::warn!(thread_id, %error, "contexte vidé sans trace dans l'historique");
        }
    }
    crate::goals::retirer(state, thread_id).await;
    broadcast_threads(state).await
}

/// Codex poursuit seul un objectif actif, et la session oubliée garde le sien. Une
/// session pas encore copiée est celle d'un autre chat : rien n'y change.
async fn arreter_l_objectif(state: &AppState, thread: &Thread) {
    if crate::copie::en_attente(thread).is_some() || crate::goals::dernier(state, &thread.id).await.is_null() {
        return;
    }
    let Some(agent) = state.provider(&thread.provider) else { return };
    let params = json!({
        "threadId": thread.id,
        "sessionId": thread.session_id,
        "projectRoot": thread.project_root,
        "permissionMode": crate::thread_settings::permission_mode(thread),
        "atelierMcp": atelier_mcp_param(state, thread).await,
    });
    if let Err(error) = agent.native_command("goalClear", params).await {
        tracing::warn!(thread_id = %thread.id, error, "objectif de la session oubliée resté en place");
    }
}
