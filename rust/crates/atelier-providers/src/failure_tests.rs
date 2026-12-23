//! Un agent qui casse, vu par la personne : la même cause se dit avec les mêmes
//! mots chez les six agents, une seule fois, et jamais comme une réussite.
use crate::traits::{Provider, SendRequest, SendResult};
use crate::*;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const ABSENT: &str = "est introuvable sur cette machine. Installe-le, puis choisis « Revérifier » dans Réglages, Environnement.";

fn agents(bin: &Path) -> Vec<Box<dyn Provider>> {
    let bin = || PathBuf::from(bin);
    vec![
        Box::new(ClaudeProvider::with_bin(bin())),
        Box::new(CodexProvider::with_bin(bin())),
        Box::new(GrokProvider::with_command(bin(), vec![])),
        Box::new(KimiProvider::with_bin(bin(), vec![])),
        Box::new(AntigravityProvider::with_bin(bin(), vec![], vec![])),
        Box::new(OpenCodeProvider::with_command(bin(), vec![])),
    ]
}

fn programme(dossier: &Path, script: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let bin = dossier.join("agent");
    std::fs::write(&bin, script).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    bin
}

/// Ce que la réponse dit de son échec.
async fn echec(agent: &dyn Provider, projet: &str) -> String {
    let events: Arc<Mutex<Vec<Value>>> = Arc::default();
    let recus = events.clone();
    let resultat: SendResult = tokio::time::timeout(Duration::from_secs(20), agent.send(SendRequest {
        thread_id: "fil".into(),
        turn_id: "tour".into(),
        prompt: "bonjour".into(),
        project_root: projet.into(),
        on_event: Arc::new(move |event| recus.lock().unwrap().push(event)),
        ..Default::default()
    }))
    .await
    .unwrap_or_else(|_| panic!("{} ne finit pas", agent.label()));
    let events = events.lock().unwrap();
    let fins: Vec<&Value> = events.iter().filter(|e| e["kind"] == "error" || e["kind"] == "done").collect();
    assert!(!resultat.ok, "{} : {resultat:?}", agent.label());
    assert_eq!(fins.len(), 1, "{} : {fins:?}", agent.label());
    assert_eq!(fins[0]["kind"], "error", "{}", agent.label());
    fins[0]["message"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn un_agent_absent_se_dit_pareil_chez_tous() {
    for agent in agents(Path::new("/nulle/part/agent")) {
        assert_eq!(echec(&*agent, "/tmp").await, format!("{} {ABSENT}", agent.label()));
    }
}

/// Lancé dans un dossier disparu, un programme passe pour introuvable.
#[tokio::test]
async fn un_projet_disparu_n_accuse_pas_l_agent() {
    let dossier = tempfile::tempdir().unwrap();
    let bin = programme(dossier.path(), "#!/bin/sh\nexit 0\n");
    for agent in agents(&bin) {
        assert_eq!(
            echec(&*agent, "/nulle/part/projet").await,
            "Le dossier du projet est introuvable : /nulle/part/projet",
            "{}", agent.label()
        );
    }
}

/// Le programme explique sa sortie sur sa sortie d'erreur, et là seulement.
#[tokio::test]
async fn un_agent_qui_sort_en_route_dit_comment() {
    let dossier = tempfile::tempdir().unwrap();
    let bin = programme(dossier.path(), "#!/bin/sh\necho \"error: unknown option '--verbose'\" >&2\nexit 3\n");
    for agent in agents(&bin) {
        assert_eq!(
            echec(&*agent, "/tmp").await,
            format!("{} s'est arrêté avant d'avoir fini (code 3).\nerror: unknown option '--verbose'", agent.label())
        );
    }
}

#[tokio::test]
async fn un_agent_tue_dit_par_quel_signal() {
    let dossier = tempfile::tempdir().unwrap();
    let bin = programme(dossier.path(), "#!/bin/sh\nkill -9 $$\n");
    for agent in agents(&bin) {
        assert_eq!(
            echec(&*agent, "/tmp").await,
            format!("{} s'est arrêté avant d'avoir fini (signal 9).", agent.label())
        );
    }
}
