//! Un chat contre un CLI Claude d'essai, qui juge, demande et prend les messages
//! comme le vrai (`tests/fixtures/fake_claude.py`).

use crate::claude::ClaudeProvider;
use crate::claude_droits::verrou;
use crate::claude_permissions::interaction_spec;
use crate::traits::{Provider, SendRequest, SendResult, SteerOutcome, SteerRequest};
use serde_json::{json, Value};
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tempfile::TempDir;

pub(crate) type Reponse = Pin<Box<dyn Future<Output = Option<Value>> + Send>>;

/// Ce qui se dit et se demande pendant une réponse, dans l'ordre.
type Recit = Arc<Mutex<Vec<Value>>>;

pub(crate) struct Chat {
    dossier: TempDir,
    pub(crate) provider: Arc<ClaudeProvider>,
    recit: Recit,
}

impl Chat {
    pub(crate) fn nouveau(variante: &str) -> Self {
        let dossier = tempfile::tempdir().unwrap();
        std::fs::create_dir(dossier.path().join("projet")).unwrap();
        std::fs::write(dossier.path().join("mode"), variante).unwrap();
        // Un lien, pas une copie : voir `FakeCodex`.
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake_claude.py");
        std::os::unix::fs::symlink(script, dossier.path().join("claude")).unwrap();
        let provider = ClaudeProvider::with_bin(dossier.path().join("claude")).with_idle(Duration::from_secs(30));
        Self { dossier, provider: Arc::new(provider), recit: Recit::default() }
    }

    pub(crate) fn projet(&self) -> PathBuf {
        self.dossier.path().join("projet").canonicalize().unwrap()
    }

    /// Un fichier du projet.
    pub(crate) fn dedans(&self, nom: &str) -> String {
        self.projet().join(nom).display().to_string()
    }

    /// Une réponse entière. `regle` prépare le message, `repond` répond aux
    /// cartes : le nom de l'outil, puis ce qu'il vise.
    pub(crate) async fn joue(
        &self,
        etapes: Value,
        regle: impl FnOnce(&mut SendRequest),
        repond: impl Fn(String, Arc<ClaudeProvider>) -> Reponse + Send + Sync + 'static,
    ) -> SendResult {
        let (dit, demande) = (Arc::clone(&self.recit), Arc::clone(&self.recit));
        let provider = Arc::clone(&self.provider);
        let mut req = SendRequest {
            thread_id: "chat".into(),
            message_id: Some("m1".into()),
            prompt: etapes.to_string(),
            project_root: self.projet().display().to_string(),
            on_event: Arc::new(move |evenement| verrou(&dit).push(evenement)),
            on_interaction: Some(Arc::new(move |_, params| {
                let carte = interaction_spec(&params);
                let vise = carte["detail"].as_str().unwrap_or("plan").to_string();
                verrou(&demande).push(json!({"kind": "carte", "vise": vise, "carte": carte}));
                repond(vise, Arc::clone(&provider))
            })),
            ..Default::default()
        };
        regle(&mut req);
        tokio::time::timeout(Duration::from_secs(20), self.provider.send(req)).await.expect("la réponse se termine")
    }

    /// Ce que visaient les cartes montrées.
    pub(crate) fn cartes(&self) -> Vec<String> {
        self.du_genre("carte").iter().map(|carte| carte["vise"].as_str().unwrap().to_string()).collect()
    }

    pub(crate) fn modes(&self) -> Vec<String> {
        self.du_genre("permission_mode").iter().map(|ev| ev["mode"].as_str().unwrap().to_string()).collect()
    }

    pub(crate) fn du_genre(&self, kind: &str) -> Vec<Value> {
        verrou(&self.recit).iter().filter(|ev| ev["kind"] == kind).cloned().collect()
    }

    /// Ce que le CLI a reçu.
    pub(crate) fn recu(&self) -> Vec<Value> {
        let lignes = std::fs::read_to_string(self.dossier.path().join("requests")).unwrap_or_default();
        lignes.lines().map(|ligne| serde_json::from_str(ligne).unwrap()).collect()
    }

    /// Les messages que le CLI a pris, dans l'ordre.
    pub(crate) fn pris(&self) -> Vec<String> {
        let lignes = std::fs::read_to_string(self.dossier.path().join("pris")).unwrap_or_default();
        lignes.lines().map(|ligne| serde_json::from_str(ligne).unwrap()).collect()
    }

    /// Ajoute `m2` pendant la réponse, puis laisse passer son étape `attend`.
    pub(crate) async fn ajoute(&self, etapes: Value, attendu: &str) {
        let message = SteerRequest { message_id: "m2".into(), ..message(etapes) };
        while self.provider.steer(&message).await != SteerOutcome::Taken {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        while self.recu().iter().filter(|ligne| ligne["type"] == "user").count() < 2 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        std::fs::write(self.dossier.path().join(attendu), "").unwrap();
    }

    /// La fin de la réponse : il y en a toujours une, et une seule.
    pub(crate) fn fin(&self) -> Value {
        let recit = verrou(&self.recit);
        let fins: Vec<&Value> = recit.iter().filter(|ev| ev["kind"] == "done" || ev["kind"] == "error").collect();
        assert_eq!(fins.len(), 1, "{recit:?}");
        assert_eq!(recit.last(), Some(fins[0]), "rien ne suit la fin");
        fins[0].clone()
    }

    /// Ce que le CLI a reçu en réponse à ses demandes.
    pub(crate) fn verdicts(&self) -> Vec<Value> {
        self.recu().iter().filter(|l| l["type"] == "control_response").map(|l| l["response"]["response"].clone()).collect()
    }
}

pub(crate) fn choix(option: &'static str) -> Reponse {
    Box::pin(async move { Some(json!({"optionId": option})) })
}

pub(crate) fn message(etapes: Value) -> SteerRequest {
    SteerRequest { thread_id: "chat".into(), message_id: String::new(), prompt: etapes.to_string(), inputs: None, consigne: None, goal: None }
}
