//! Un travail que l'agent commence de lui-même : Codex poursuit un objectif, ou
//! compacte sa conversation. Aucun message ne l'a demandé ; il se montre, se
//! garde et s'arrête pourtant comme une réponse.

use super::*;
use std::time::Duration;

/// Entre deux regards sur la réponse qui occupe le fil.
const LIBRE: Duration = Duration::from_millis(100);

/// Ouvre la réponse qui suit ce travail dès que le fil est libre. Celle qui
/// l'occupe peut aussi le reprendre à son compte : il n'y a alors rien à faire.
pub(crate) async fn suivre(state: AppState, thread_id: String, session: String, objectif: String) {
    let Some(agent) = state.provider("codex") else { return };
    loop {
        let entree = state.harness().entrer(&thread_id).await;
        if state.en_fermeture() || !agent.native_turn(&session) {
            return;
        }
        let fiche = state.threads().lock().await.get(&thread_id).cloned();
        let Some(fiche) = fiche.filter(|fiche| fiche.provider == "codex") else {
            return abandonner(&*agent, session).await;
        };
        let emit = make_emit(state.clone(), thread_id.clone());
        let fil = state.harness().harness_for(&thread_id, "codex", emit).await;
        // Avant de comparer les sessions : cette réponse en ouvre peut-être une.
        if fil.lock().await.occupe() {
            drop(entree);
            tokio::time::sleep(LIBRE).await;
            continue;
        }
        if fiche.session_id.as_deref() != Some(&session) || crate::copie::en_attente(&fiche).is_some() {
            return abandonner(&*agent, session).await;
        }
        let arrete = Arc::new(AtomicBool::new(false));
        state.harness().suivre_l_arret(&thread_id, &arrete);
        let envoi = Envoi {
            msg: json!({}),
            thread_id,
            message_id: None,
            provider: "codex".into(),
            provider_impl: Arc::clone(&agent),
            prompt: objectif,
            project_root: fiche.project_root,
            client_mid: None,
            folder_settings: atelier_store::read_settings(&state.settings_path()).unwrap_or(Value::Null),
            additional_directories: Vec::new(),
            title: None,
            first_message: String::new(),
            arrete: Arc::clone(&arrete),
            natif: true,
            ecrit_le: crate::permissions::maintenant(),
        };
        ouvrir_un_tour(&state, envoi, entree).await;
        state.publish(state.threads_snapshot().await);
        // Un Stop avant l'ouverture : la réponse n'est pas venue, mais l'agent
        // travaille encore.
        if arrete.load(Ordering::SeqCst) {
            abandonner(&*agent, session).await;
        }
        return;
    }
}

/// Plus aucune conversation ne peut montrer ce travail : le suivre en ayant déjà
/// demandé l'arrêt, c'est l'arrêter.
async fn abandonner(agent: &dyn Provider, session: String) {
    let requete = SendRequest {
        thread_id: session.clone(),
        session_id: Some(session),
        is_cancelled: Arc::new(|| true),
        ..Default::default()
    };
    agent.follow(requete).await;
}
