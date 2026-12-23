//! Fin d'un tour dans la fiche du fil : retour au repos, session, et ce qui
//! lui a été semé. Un tour n'écrit que ce qui est encore à lui : entre-temps
//! le fil a pu être supprimé, changer de session, ou repartir sur le message
//! suivant (la réponse s'affiche avant que le CLI soit sorti).

use super::*;

pub(super) struct Cloture<'a> {
    pub provider: &'a str,
    pub thread_id: &'a str,
    pub turn_id: &'a str,
    /// Session rendue par le fournisseur à la fin du tour.
    pub session: Option<String>,
    /// Dernière session que ce tour a lue ou inscrite dans la fiche.
    pub session_connue: Option<String>,
    pub succeeded: bool,
    /// L'agent a compacté sa conversation pendant le tour : ce qui avait été
    /// semé n'y est peut-être plus.
    pub compacte: bool,
    /// `None` : l'agent travaillait de lui-même, rien ne lui a été remis.
    pub semis: Option<&'a compose::PromptDuTour>,
}

/// Rend `false` quand le fil n'existe plus : rien d'autre ne doit partir en
/// son nom.
pub(super) async fn cloturer(state: &AppState, c: Cloture<'_>) -> bool {
    let existe = {
        let mut store = state.threads().lock().await;
        let actuelle = store.get(c.thread_id).cloned();
        // Sous le verrou de la fiche : `reaffirmer` pose « au travail » sous
        // le même, donc l'un des deux voit toujours l'autre.
        if let Some(actuelle) = &actuelle {
            if state
                .harness()
                .is_current_turn(c.thread_id, c.turn_id)
                .await
            {
                let _ = store.upsert(fiche(&c, actuelle), false);
            }
        }
        actuelle.is_some()
    };
    state
        .harness()
        .clear_running_turn(c.thread_id, c.turn_id)
        .await;
    existe
}

/// Un message envoyé pendant que le tour précédent finissait a trouvé la
/// fiche « au travail », puis cette fin l'a remise au repos : le nouveau tour
/// la reprend dès qu'il est inscrit.
pub(super) async fn reaffirmer(state: &AppState, thread_id: &str) {
    let snapshot = {
        let mut store = state.threads().lock().await;
        if store
            .get(thread_id)
            .is_none_or(|thread| thread.status == "running")
        {
            return;
        }
        let _ = store.upsert(json!({"id": thread_id, "status": "running"}), true);
        state.threads_snapshot_locked(&store)
    };
    state.publish(snapshot);
}

fn fiche(c: &Cloture<'_>, thread: &atelier_store::Thread) -> Value {
    let actuelle = thread.session_id.as_deref();
    let mut patch = json!({"id": c.thread_id, "status": "idle"});
    if let Some(semis) = c.semis.filter(|_| c.succeeded) {
        reprise::oublier_non_lus(&mut patch, thread, &semis.non_lus);
        patch["forkContext"] = Value::Null;
        patch["forkPending"] = Value::Bool(false);
        if semis.needs_agent_seed {
            patch["agentContextSeededAt"] = json!(atelier_store::iso_now());
        }
    }
    let Some(sid) = c.session.as_deref() else {
        return patch;
    };
    if actuelle != Some(sid) && actuelle != c.session_connue.as_deref() {
        // Une autre session a pris la place pendant le tour.
        return patch;
    }
    patch["sessionId"] = json!(sid);
    if let Some(semis) = c.semis {
        patch["blocksSeededFor"] = json!(sid);
        patch["kbBlockHash"] = json!(semis.kb_hash);
        patch["specialistesHash"] = json!(semis.specialists_hash);
        if semis.tools_stamp.is_some() {
            patch["mcpToolsStamp"] = json!(semis.tools_stamp);
        }
        let avant = if semis.prev_session.as_deref() == Some(sid) {
            semis.memoires_avant.clone()
        } else {
            std::collections::HashSet::new()
        };
        if !avant.is_empty() || !semis.memory_ids.is_empty() {
            patch["memoiresDonnees"] = crate::memory::donnes_apres(sid, &avant, &semis.memory_ids);
        }
        if c.succeeded {
            if let Some(on) = semis.kernel_announced.as_ref() {
                patch[crate::kernel::ANNOUNCED_KEY] = json!({"session": sid, "on": on});
            }
            if let Some(last) = semis.kernel_user_cells {
                patch[crate::kernel::USER_CELLS_KEY] = json!(last);
            }
            if c.provider == "claude" {
                patch["consigneClaude"] = json!({"session": sid, "texte": semis.consigne});
            }
        }
    }
    if c.compacte {
        // Le résumé ne garantit pas les instructions d'Atelier : elles
        // repartent au tour suivant.
        for cle in [
            "blocksSeededFor",
            "kbBlockHash",
            "specialistesHash",
            "memoiresDonnees",
            crate::kernel::ANNOUNCED_KEY,
        ] {
            patch[cle] = Value::Null;
        }
    }
    patch
}
