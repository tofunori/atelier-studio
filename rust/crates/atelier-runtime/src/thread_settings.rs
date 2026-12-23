//! Réglages qu'une conversation transmet à sa copie : bifurcation, message
//! modifié, passage à un autre agent. La copie répond avec la même consigne,
//! les mêmes sources et le même noyau que l'original.

use atelier_store::Thread;
use serde_json::Value;

/// Choisis pour la conversation, quel que soit l'agent qui répond.
const DE_LA_CONVERSATION: [&str; 6] = [
    "consigne",
    "kbSourceIds",
    "kbFullContent",
    crate::kernel::ENABLED_KEY,
    crate::kernel::ENV_KEY,
    // Rangés par agent : seul celui qui les a reçus s'en sert.
    crate::permissions::ACCORDS,
];

/// N'ont de sens qu'avec le même agent : son modèle et le dernier réglage
/// d'envoi, que reprend un message parti sans réglage (iPhone).
const DE_L_AGENT: [&str; 5] = ["model", "effort", "lastTurn", "permissionModeAt", "permissionModeBeforePlan"];

/// Droits choisis au dernier envoi de la conversation.
pub(crate) fn permission_mode(thread: &Thread) -> Option<&str> {
    thread.extra.get("lastTurn")?.get("permissionMode")?.as_str()
}

/// Ajoute à `patch`, la fiche de la copie, les réglages de `source`.
pub(crate) fn transmettre(source: &Thread, patch: &mut Value) {
    let meme_agent = patch.get("provider").and_then(Value::as_str) == Some(source.provider.as_str());
    let cles = DE_LA_CONVERSATION
        .iter()
        .chain(DE_L_AGENT.iter().filter(|_| meme_agent));
    for cle in cles {
        if let Some(valeur) = source.extra.get(*cle) {
            patch[*cle] = valeur.clone();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::AppPaths;
    use crate::state::AppState;
    use serde_json::json;

    fn reglages() -> Value {
        json!({
            "consigne": {"id": "concis", "texte": "Réponds directement."},
            "kbSourceIds": ["9c81", "ragdoc"], "kbFullContent": ["9c81"],
            "kernelEnabled": true, "kernelEnv": "pymc-albedo",
            "permissionGrants": {"claude": {"rules": ["WebSearch"]}},
            "permissionModeAt": 7, "permissionModeBeforePlan": "acceptEdits",
            "lastTurn": {"provider": "codex", "model": "gpt-y", "permissionMode": "plan"},
        })
    }

    async fn etat(dir: &std::path::Path) -> AppState {
        let state = AppState::new(
            AppPaths::from_app_dir(dir.to_owned()),
            None,
            "token".into(),
            "1".into(),
            "host".into(),
            "/tmp".into(),
        );
        let mut source = json!({"id": "source", "provider": "codex", "title": "Albédo", "projectRoot": "/tmp/proj"});
        source.as_object_mut().unwrap().extend(reglages().as_object().unwrap().clone());
        state.threads().lock().await.upsert(source, false).unwrap();
        for (sequence, kind, text) in [(1, "user", "Question"), (2, "text", "Réponse"), (3, "user", "Suite")] {
            assert!(state.journal().append(&json!({"kind": kind, "text": text, "meta": {
                "threadId": "source", "eventId": format!("e{sequence}"), "sequence": sequence, "messageId": format!("m{sequence}")}})));
        }
        state
    }

    async fn copie(state: &AppState, id: &str) -> Value {
        let store = state.threads().lock().await;
        serde_json::to_value(store.get(id).expect("copie créée")).unwrap()
    }

    #[tokio::test]
    async fn une_bifurcation_garde_la_consigne_les_sources_et_le_noyau() {
        let dir = tempfile::tempdir().unwrap();
        let state = etat(dir.path()).await;
        crate::ws_router::route_ws(
            &state,
            &json!({"type": "forkThread", "fromThreadId": "source", "newThreadId": "branche", "eventId": "e2"}).to_string(),
        )
        .await;
        let branche = copie(&state, "branche").await;
        for (cle, valeur) in reglages().as_object().unwrap() {
            assert_eq!(&branche[cle], valeur, "{cle}");
        }
    }

    #[tokio::test]
    async fn un_message_modifie_garde_la_consigne_les_sources_et_le_noyau() {
        let dir = tempfile::tempdir().unwrap();
        let state = etat(dir.path()).await;
        let id = uuid::Uuid::new_v4().to_string();
        crate::message_edits::prepare(
            &state,
            &json!({"threadId": "source", "newThreadId": id, "eventId": "e3", "originalText": "Suite",
                "messageId": "m3b", "fingerprint": "f"}),
        )
        .await;
        let version = copie(&state, &id).await;
        for (cle, valeur) in reglages().as_object().unwrap() {
            assert_eq!(&version[cle], valeur, "{cle}");
        }
    }

    #[tokio::test]
    async fn un_autre_agent_garde_les_reglages_de_la_conversation_pas_ceux_de_l_agent() {
        let dir = tempfile::tempdir().unwrap();
        let state = etat(dir.path()).await;
        crate::send::prepare_provider_handoff(
            &state,
            &json!({"handoffFromThreadId": "source"}),
            "suite",
            "claude",
            "/tmp/proj",
        )
        .await
        .unwrap();
        let suite = copie(&state, "suite").await;
        for cle in DE_LA_CONVERSATION {
            assert_eq!(suite[cle], reglages()[cle], "{cle}");
        }
        assert!(suite.get("lastTurn").is_none(), "le modèle de Codex n'a aucun sens chez Claude");
    }
}
