//! Cartes d'un agent (autorisation, question) une fois que plus personne ne
//! les attend : tour fini, délai passé, Atelier redémarré. L'historique dit
//! toujours ce qu'elles sont devenues, et une réponse trop tardive l'apprend.

use crate::delegation::{parent_a_prevenir, relayer_carte_au_parent};
use crate::state::AppState;
use crate::ws_router::json_msg;
use atelier_store::HarnessJournal;
use serde_json::{json, Value};

/// Dernier état d'une carte dans l'historique d'un fil.
fn derniere(journal: &HarnessJournal, thread_id: &str, request_id: &str) -> Option<Value> {
    journal
        .materialize(thread_id)
        .into_iter()
        .find(|e| e["kind"] == "interaction" && e["requestId"] == request_id)
}

pub(crate) fn en_attente(carte: &Value) -> bool {
    carte["kind"] == "interaction" && carte["state"] == "pending"
}

/// Nouvel état d'un événement déjà inscrit. Il garde son tour : sans lui,
/// l'interface en ouvrirait un nouveau pour lui seul.
pub(crate) fn reinscrire(event: &mut Value, sequence: u64) {
    event["meta"]["eventId"] = json!(uuid::Uuid::new_v4().to_string());
    event["meta"]["sequence"] = json!(sequence);
    event["meta"]["ts"] = json!(chrono::Utc::now().timestamp_millis());
}

fn evenement(thread_id: &str, event: &Value) -> String {
    json_msg(json!({"type": "event", "threadId": thread_id, "event": event}))
}

/// Ferme une carte que plus personne n'attend, ici et chez le parent, et rend
/// ce qui manquerait à un client resté en arrière. Une carte dont le tour
/// tourne encore n'est pas touchée : son issue est en route.
async fn fermer(state: &AppState, thread_id: &str, request_id: &str) -> Vec<String> {
    let journal = state.journal();
    let Some(mut carte) = derniere(journal, thread_id, request_id) else {
        return vec![];
    };
    let mut retard = Vec::new();
    if en_attente(&carte) {
        let tour = carte.pointer("/meta/turnId").and_then(Value::as_str);
        if tour.is_some() && state.harness().tour_ouvert(thread_id).await.as_deref() == tour {
            return vec![];
        }
        carte["state"] = json!("expired");
        reinscrire(&mut carte, journal.next_sequence(thread_id));
        if let Err(error) = journal.try_append(&carte) {
            tracing::warn!(thread_id, request_id, %error, "carte expirée non journalisée");
            carte["meta"]["durable"] = json!(false);
        }
        state.publish(evenement(thread_id, &carte));
    } else {
        retard.push(evenement(thread_id, &carte));
    }
    if let Some(cible) = parent_a_prevenir(state, thread_id).await {
        match derniere(journal, &cible.parent_id, request_id) {
            Some(copie) if en_attente(&copie) => relayer_carte_au_parent(state, &cible, &carte),
            Some(copie) => retard.push(evenement(&cible.parent_id, &copie)),
            None => {}
        }
    }
    retard
}

/// Une réponse arrive pour une carte que plus personne n'attend : elle n'est
/// remise à personne, et le client voit ce que la carte est devenue. Sans ça,
/// il affichait « autorisé » alors que l'outil n'a jamais tourné.
pub(crate) async fn reponse_tardive(
    state: &AppState,
    thread_id: &str,
    request_id: &str,
) -> Vec<String> {
    if thread_id.is_empty() || request_id.is_empty() {
        return vec![];
    }
    fermer(state, thread_id, request_id).await
}

/// L'agent a lâché sa demande après la fin de son tour : la file du tour est
/// fermée, la carte passe « expirée » par l'historique.
pub(crate) async fn abandonnee(state: &AppState, thread_id: &str, request_id: &str) {
    fermer(state, thread_id, request_id).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::AppPaths;
    use crate::ws_router::route_ws;

    fn etat(dir: &std::path::Path) -> AppState {
        AppState::new(
            AppPaths::from_app_dir(dir.to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        )
    }

    fn inscrire(state: &AppState, thread_id: &str, tour: Option<&str>, mut event: Value) {
        event["meta"] = json!({
            "threadId": thread_id,
            "eventId": uuid::Uuid::new_v4().to_string(),
            "sequence": state.journal().next_sequence(thread_id),
            "ts": 1,
            "durable": true,
        });
        if let Some(tour) = tour {
            event["meta"]["turnId"] = json!(tour);
        }
        state.journal().try_append(&event).unwrap();
    }

    fn carte(etat: &str) -> Value {
        json!({"kind":"interaction", "requestId":"int-1", "interactionType":"approval",
            "title":"Bash", "state":etat})
    }

    async fn autorise(state: &AppState, thread_id: &str) -> Vec<Value> {
        route_ws(
            state,
            &json!({"type":"interactionResponse", "threadId":thread_id, "requestId":"int-1",
                "response":{"allow":true, "scope":"session"}})
            .to_string(),
        )
        .await
        .iter()
        .map(|reponse| serde_json::from_str(reponse).unwrap())
        .collect()
    }

    fn publies(bus: &mut tokio::sync::broadcast::Receiver<String>) -> Vec<Value> {
        std::iter::from_fn(|| bus.try_recv().ok())
            .map(|message| serde_json::from_str(&message).unwrap())
            .collect()
    }

    #[tokio::test]
    async fn une_autorisation_trop_tardive_ferme_la_carte_et_n_autorise_rien() {
        let dir = tempfile::tempdir().unwrap();
        let state = etat(dir.path());
        inscrire(&state, "fil", Some("tour"), carte("pending"));
        inscrire(&state, "fil", Some("tour"), json!({"kind":"done", "ok":true}));
        let mut bus = state.subscribe_bus();

        assert!(autorise(&state, "fil").await.is_empty());
        let fermee = derniere(state.journal(), "fil", "int-1").unwrap();
        assert_eq!(fermee["state"], "expired");
        assert_eq!(fermee["title"], "Bash");
        assert_eq!(fermee["meta"]["turnId"], "tour", "sans son tour, elle en ouvrirait un");
        assert_eq!(fermee["meta"]["sequence"], 3);
        let vus = publies(&mut bus);
        assert_eq!(vus.len(), 1, "{vus:?}");
        assert_eq!((&vus[0]["type"], &vus[0]["event"]), (&json!("event"), &fermee));
        assert!(!state.approval_sessions().lock().await.contains("fil"));

        // une seconde fenêtre en retard reçoit l'état, sans rien réécrire
        let reponses = autorise(&state, "fil").await;
        assert_eq!((reponses.len(), &reponses[0]["event"]), (1, &fermee));
        assert_eq!(state.journal().last_sequence("fil"), 3);
        assert!(publies(&mut bus).is_empty());
    }

    #[tokio::test]
    async fn la_reponse_deja_donnee_ailleurs_l_emporte() {
        let dir = tempfile::tempdir().unwrap();
        let state = etat(dir.path());
        inscrire(&state, "fil", Some("tour"), carte("pending"));
        let mut refusee = carte("answered");
        refusee["answerSummary"] = json!("Refusé");
        inscrire(&state, "fil", Some("tour"), refusee);
        let reponses = autorise(&state, "fil").await;
        assert_eq!(reponses.len(), 1);
        assert_eq!(reponses[0]["event"]["answerSummary"], "Refusé");
        assert!(!state.approval_sessions().lock().await.contains("fil"));
    }

    /// Entre la réponse d'un client et son inscription, la carte est encore en
    /// attente : la seconde réponse ne doit pas l'annoncer expirée.
    #[tokio::test]
    async fn une_carte_dont_le_tour_tourne_n_est_pas_fermee() {
        let dir = tempfile::tempdir().unwrap();
        let state = etat(dir.path());
        let harness = state.harness().harness_for("fil", "claude", std::sync::Arc::new(|_| {})).await;
        harness.lock().await.start_turn(Some("tour"), None, None).unwrap();
        inscrire(&state, "fil", Some("tour"), carte("pending"));
        assert!(autorise(&state, "fil").await.is_empty());
        assert_eq!(derniere(state.journal(), "fil", "int-1").unwrap()["state"], "pending");
    }

    #[tokio::test]
    async fn la_copie_chez_le_parent_se_ferme_avec_la_carte() {
        let dir = tempfile::tempdir().unwrap();
        let state = etat(dir.path());
        {
            let mut fils = state.threads().lock().await;
            fils.upsert(json!({"id":"parent", "provider":"claude", "title":"Chapitre"}), false).unwrap();
            fils.upsert(
                json!({"id":"enfant", "provider":"claude", "title":"@Code", "agentLink":{
                    "parentThreadId":"parent", "createdAt":"2026-12-22T00:00:00Z", "autoDeliveryLimit":2}}),
                false,
            )
            .unwrap();
        }
        inscrire(&state, "enfant", Some("tour"), carte("pending"));
        let mut copie = carte("pending");
        copie["forThreadId"] = json!("enfant");
        inscrire(&state, "parent", None, copie);

        autorise(&state, "enfant").await;
        for fil in ["enfant", "parent"] {
            assert_eq!(derniere(state.journal(), fil, "int-1").unwrap()["state"], "expired", "{fil}");
        }
        let copie = derniere(state.journal(), "parent", "int-1").unwrap();
        assert_eq!((&copie["forThreadId"], &copie["forTitle"]), (&json!("enfant"), &json!("@Code")));
        let en_retard = autorise(&state, "enfant").await;
        let fils: Vec<_> = en_retard.iter().map(|r| r["threadId"].as_str().unwrap()).collect();
        assert_eq!(fils, ["enfant", "parent"]);
    }

    #[tokio::test]
    async fn une_reponse_sans_carte_connue_ne_dit_rien() {
        let dir = tempfile::tempdir().unwrap();
        let state = etat(dir.path());
        assert!(autorise(&state, "fil").await.is_empty());
        assert!(!state.journal().has_journal("fil"));
    }
}
