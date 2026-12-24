//! Un chat dont la session se copie avant de continuer : une branche, ou un retour
//! avant un message. La copie se fait avec le message suivant et s'arrête où le
//! chat s'arrête ; d'ici là, la fiche porte la session d'ORIGINE, où rien ne doit
//! s'écrire.

use crate::state::AppState;
use atelier_providers::{Fork, Provider};
use atelier_store::Thread;
use serde_json::{json, Value};

/// La copie que ce chat attend encore.
pub(crate) fn en_attente(thread: &Thread) -> Option<Fork> {
    let attend = thread.extra.get("forkPending").and_then(Value::as_bool) == Some(true);
    let at = thread.extra.get("forkAt").and_then(Value::as_str).map(str::to_string);
    attend.then_some(Fork { at, goal: false })
}

/// La même, avec l'objectif que le chat montre.
pub(crate) async fn a_faire(state: &AppState, thread: Option<&Thread>) -> Option<Fork> {
    let thread = thread?;
    let mut copie = en_attente(thread)?;
    copie.goal = thread.provider == "codex" && !crate::goals::dernier(state, &thread.id).await.is_null();
    Some(copie)
}

/// Fait la copie sans attendre de message : une commande (objectif, compaction)
/// agit sur la session elle-même. Rend la fiche du chat, liée à sa copie.
pub(crate) async fn faire(state: &AppState, agent: &dyn Provider, thread: Thread, mcp: Option<&Value>) -> Result<Thread, String> {
    if en_attente(&thread).is_none() {
        return Ok(thread);
    }
    // Un message a pu la faire entre-temps, ou la faire en ce moment.
    let _entree = state.harness().entrer(&thread.id).await;
    let thread = state.threads().lock().await.get(&thread.id).cloned().ok_or("ce chat n'existe plus.")?;
    let Some(copie) = a_faire(state, Some(&thread)).await else {
        return Ok(thread);
    };
    if state.harness().is_running(&thread.id).await {
        return Err("une réponse est en cours. Réessaie quand elle sera finie.".into());
    }
    let params = json!({
        "sessionId": thread.session_id,
        "at": copie.at,
        "goal": copie.goal,
        "projectRoot": thread.project_root,
        "permissionMode": crate::thread_settings::permission_mode(&thread),
        "atelierMcp": mcp,
    });
    let session = agent.native_command("fork", params).await?["sessionId"].clone();
    let mut fiche = json!({"id": thread.id, "sessionId": session});
    noter(&mut fiche, None);
    let (thread, snapshot) = {
        let mut store = state.threads().lock().await;
        let thread = store.upsert_durable(fiche, true).map_err(|error| error.to_string())?;
        (thread, state.threads_snapshot_locked(&store))
    };
    state.publish(snapshot);
    Ok(thread)
}

/// Dans la fiche : la copie à faire, ou `None` quand il n'y en a plus.
pub(crate) fn noter(fiche: &mut Value, copie: Option<&Fork>) {
    fiche["forkPending"] = json!(copie.is_some());
    fiche["forkAt"] = json!(copie.and_then(|copie| copie.at.as_deref()));
}

/// Ce chat a maintenant cette session : s'il attendait sa copie, elle est faite.
pub(crate) fn faite(fiche: &mut Value, thread: &Thread, session: &str) {
    if en_attente(thread).is_some() && thread.session_id.as_deref() != Some(session) {
        noter(fiche, None);
    }
}
