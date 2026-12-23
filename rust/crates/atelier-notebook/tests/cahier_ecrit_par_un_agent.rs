//! Un agent écrit le fichier d'un cahier ouvert dans Atelier. Sa version n'est
//! jamais effacée sans que l'utilisateur l'ait choisi, et l'onglet l'apprend
//! toujours.

use atelier_notebook::{CellDraft, CellProposal, NotebookDocument, NotebookManager};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime};

const AGENT: &str = "x = 2  # agent";
/// Assez de lignes de sortie pour que lire ou écrire le fichier prenne
/// plusieurs millisecondes.
const BIG: usize = 60_000;
/// Fois où l'on rejoue un enregistrement tant que l'agent n'est pas passé à
/// coup sûr avant la dernière vérification d'Atelier. Ensuite, on juge quand
/// même : tous les systèmes ne montrent pas un fichier en train de grossir.
const TRIES: usize = 20;

fn write_notebook(path: &Path, cell_type: &str, source: &str, lines: usize) {
    let mut cell = json!({"id": "c1", "cell_type": cell_type, "source": source, "metadata": {}});
    if cell_type == "code" {
        cell["execution_count"] = Value::Null;
        cell["outputs"] = json!([
            {"output_type": "stream", "name": "stdout", "text": vec!["0123456789abcdef\n"; lines]}
        ]);
    }
    let nb = json!({"nbformat": 4, "nbformat_minor": 5, "metadata": {}, "cells": [cell]});
    std::fs::write(path, nb.to_string()).unwrap();
}

fn modified(path: &Path) -> SystemTime {
    std::fs::metadata(path).unwrap().modified().unwrap()
}

/// Fichier où Atelier écrit sa version avant de la mettre à la place de `nb`.
fn temporary(nb: &Path) -> Option<std::fs::DirEntry> {
    std::fs::read_dir(nb.parent().unwrap())
        .unwrap()
        .flatten()
        .find(|e| e.path() != nb)
}

/// Cahier ouvert dans l'onglet, avec une cellule `c1` qui contient `x = 1`.
struct OpenNotebook {
    tmp: tempfile::TempDir,
    nb: PathBuf,
    mgr: NotebookManager,
    events: Arc<Mutex<Vec<Value>>>,
}

impl OpenNotebook {
    async fn new(lines: usize) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let nb = tmp.path().join("projet/cahier.ipynb");
        std::fs::create_dir(nb.parent().unwrap()).unwrap();
        write_notebook(&nb, "code", "x = 1", lines);
        let mut open = Self {
            mgr: NotebookManager::new(PathBuf::new(), PathBuf::new(), PathBuf::new()),
            events: Arc::default(),
            tmp,
            nb,
        };
        open.restart().await;
        open
    }

    /// Atelier s'arrête d'un coup, puis rouvre le cahier.
    async fn restart(&mut self) {
        let home = self.tmp.path();
        self.mgr = NotebookManager::new(home.join("rt"), home.join("ak"), home.to_path_buf());
        let events = Arc::clone(&self.events);
        self.mgr.set_listener(Arc::new(move |ev| {
            events
                .lock()
                .unwrap()
                .push(serde_json::to_value(&ev).unwrap());
        }));
        self.mgr.get_or_open(&self.nb).await.unwrap();
    }

    /// L'agent prépare sa version à côté, puis la met en place d'un coup dès
    /// que `moment` est venu. Rend vrai si Atelier était alors en train
    /// d'écrire la sienne, donc avant sa dernière vérification.
    fn agent_writes_when(&self, moment: impl Fn() -> bool + Send + 'static) -> JoinHandle<bool> {
        let (nb, ready) = (self.nb.clone(), self.tmp.path().join("agent.ipynb"));
        let whole = std::fs::metadata(&nb).unwrap().len();
        write_notebook(&ready, "code", AGENT, 0);
        std::thread::spawn(move || {
            let start = Instant::now();
            while !moment() {
                assert!(
                    start.elapsed() < Duration::from_secs(20),
                    "moment jamais venu"
                );
            }
            std::fs::rename(ready, &nb).unwrap();
            temporary(&nb).is_some_and(|tmp| tmp.metadata().is_ok_and(|m| m.len() < whole))
        })
    }

    /// Atelier est en train d'écrire (son fichier temporaire est là), ou a déjà
    /// fini si la machine est chargée.
    fn saving(&self) -> impl Fn() -> bool + Send + 'static {
        let (nb, before) = (self.nb.clone(), modified(&self.nb));
        move || temporary(&nb).is_some() || modified(&nb) != before
    }

    async fn type_in(&self, source: &str) {
        self.mgr
            .update_cell_source(&self.nb, "c1", source.into(), None)
            .await
            .unwrap();
    }

    async fn propose(&self, source: &str) -> String {
        let ws = self.mgr.get_or_open(&self.nb).await.unwrap();
        let proposal = CellProposal::build_edit(
            &*ws.doc.lock().await,
            0,
            source.into(),
            "".into(),
            "".into(),
        )
        .unwrap();
        let id = proposal.id.clone();
        self.mgr.add_proposal(&self.nb, proposal).await.unwrap();
        id
    }

    fn on_disk(&self) -> String {
        NotebookDocument::open(&self.nb).unwrap().cells[0]
            .source
            .clone()
    }

    /// Dernière version de la cellule reçue par l'onglet.
    fn in_tab(&self) -> Option<String> {
        let events = self.events.lock().unwrap();
        let last = events.iter().rfind(|e| e["event"] == "snapshotReplaced")?;
        last["snapshot"]["cells"][0]["source"]
            .as_str()
            .map(str::to_string)
    }

    /// Le bandeau « Recharger le fichier / Garder ma version » est à l'écran.
    fn asks_which_version(&self) -> bool {
        let events = self.events.lock().unwrap();
        events
            .iter()
            .rfind(|e| e["event"] == "diskChanged")
            .is_some_and(|e| e["changed"] == true)
    }
}

#[tokio::test]
async fn pendant_l_enregistrement() {
    let mut tries = 1..TRIES;
    let open = loop {
        let open = OpenNotebook::new(BIG).await;
        open.type_in("x = 10").await;
        let agent = open.agent_writes_when(open.saving());
        open.mgr.save(&open.nb, false).await.unwrap();
        if agent.join().unwrap() || tries.next().is_none() {
            break open;
        }
    };
    assert_eq!(open.on_disk(), AGENT);
    assert!(open.asks_which_version());
}

#[tokio::test]
async fn juste_apres_l_enregistrement() {
    let open = OpenNotebook::new(BIG).await;
    open.type_in("x = 10").await;
    let (nb, before) = (open.nb.clone(), modified(&open.nb));
    let agent = open.agent_writes_when(move || modified(&nb) != before);
    open.mgr.save(&open.nb, false).await.unwrap();
    agent.join().unwrap();
    open.mgr.tick().await;
    assert_eq!(open.in_tab().as_deref(), Some(AGENT));
}

#[tokio::test]
async fn pendant_qu_on_accepte_une_proposition() {
    let mut tries = 1..TRIES;
    let open = loop {
        let open = OpenNotebook::new(BIG).await;
        let id = open.propose("x = 10").await;
        let agent = open.agent_writes_when(open.saving());
        let accepted = open.mgr.accept_proposal_cell(&open.nb, &id).await;
        if agent.join().unwrap() || tries.next().is_none() {
            assert!(accepted.is_err());
            break open;
        }
    };
    assert_eq!(open.on_disk(), AGENT);
    open.mgr.tick().await;
    assert_eq!(open.in_tab().as_deref(), Some(AGENT));
    let ws = open.mgr.get_or_open(&open.nb).await.unwrap();
    assert_eq!(ws.proposals.lock().unwrap().len(), 1, "proposition perdue");
}

/// L'agent écrit deux fois de suite : la deuxième version arrive pendant que
/// la veille relit la première, à n'importe quel moment.
#[tokio::test]
async fn pendant_la_relecture() {
    let open = OpenNotebook::new(BIG).await;
    let mut whole = Duration::ZERO;
    for part in 0..8 {
        write_notebook(&open.nb, "code", "x = 1  # agent", BIG);
        let start = Instant::now();
        let agent = open.agent_writes_when(move || start.elapsed() >= whole * part / 8);
        open.mgr.tick().await;
        whole = whole.max(start.elapsed());
        agent.join().unwrap();
        open.mgr.tick().await;
        assert_eq!(
            open.in_tab().as_deref(),
            Some(AGENT),
            "{part}/8 de {whole:?}"
        );
    }
}

/// `notebook_read` juste après avoir écrit : l'agent relit sa version par
/// Atelier avant la veille, qui n'a plus rien à signaler.
#[tokio::test]
async fn l_agent_relit_sa_version() {
    let open = OpenNotebook::new(0).await;
    write_notebook(&open.nb, "code", AGENT, 0);
    open.mgr.get_or_open(&open.nb).await.unwrap();
    assert_eq!(open.in_tab().as_deref(), Some(AGENT));
}

/// La cellule où l'utilisateur tape change : son texte entre dans le cahier,
/// la version de l'agent reste dans le fichier tant qu'il n'a pas choisi.
#[tokio::test]
async fn pendant_la_saisie_dans_la_meme_cellule() {
    let open = OpenNotebook::new(0).await;
    write_notebook(&open.nb, "code", AGENT, 0);
    open.mgr.tick().await;
    let typed = CellDraft {
        source: "x = 10".into(),
        base: Some("x = 1".into()),
    };
    let snap = open
        .mgr
        .update_cell_source(&open.nb, "c1", typed, None)
        .await
        .unwrap();
    assert_eq!(snap.cells[0].source, "x = 10");
    assert!(snap.disk_changed && open.asks_which_version());

    assert!(open.mgr.save(&open.nb, false).await.unwrap().unsaved);
    assert_eq!(open.on_disk(), AGENT);
    assert!(!open.mgr.save(&open.nb, true).await.unwrap().unsaved);
    assert_eq!(open.on_disk(), "x = 10");
}

/// Ouvrir une cellule et la refermer sans rien changer ne fait pas passer le
/// cahier pour modifié : la version suivante de l'agent est relue sans question.
#[tokio::test]
async fn cellule_refermee_sans_changement() {
    let open = OpenNotebook::new(0).await;
    open.type_in("x = 1").await;
    write_notebook(&open.nb, "code", AGENT, 0);
    open.mgr.tick().await;
    assert_eq!(open.in_tab().as_deref(), Some(AGENT));
}

/// Une proposition en attente n'empêche pas de voir la nouvelle version. Son
/// mini-diff est refait, et accepter l'ancienne carte n'efface rien.
#[tokio::test]
async fn avec_une_proposition_en_attente() {
    let open = OpenNotebook::new(0).await;
    let id = open.propose("x = 10").await;
    write_notebook(&open.nb, "code", AGENT, 0);
    assert!(open.mgr.accept_proposal_cell(&open.nb, &id).await.is_err());
    assert_eq!(open.in_tab().as_deref(), Some(AGENT));
    assert_eq!(open.on_disk(), AGENT);

    let ws = open.mgr.get_or_open(&open.nb).await.unwrap();
    let card = ws.proposals.lock().unwrap()[0].clone();
    assert_eq!(
        (card.original_source.as_str(), card.proposed_source.as_str()),
        (AGENT, "x = 10")
    );

    // L'agent applique lui-même sa proposition : la carte n'a plus d'objet.
    write_notebook(&open.nb, "code", "x = 10", 0);
    open.mgr.tick().await;
    assert!(ws.proposals.lock().unwrap().is_empty());
}

/// La copie de secours d'un arrêt brutal survit à la version d'un agent, et
/// la reprendre n'efface pas cette version sans demander.
#[tokio::test]
async fn avec_une_copie_de_secours() {
    let mut open = OpenNotebook::new(0).await;
    open.type_in("x = 10  # non enregistré").await;
    open.mgr.tick().await;
    open.restart().await;
    write_notebook(&open.nb, "code", AGENT, 0);
    open.mgr.tick().await;
    assert_eq!(open.in_tab().as_deref(), Some(AGENT));

    let snap = open.mgr.restore_recovery(&open.nb).await.unwrap();
    assert_eq!(snap.cells[0].source, "x = 10  # non enregistré");
    assert!(snap.disk_changed);
    assert!(open.mgr.save(&open.nb, false).await.unwrap().unsaved);
    assert_eq!(open.on_disk(), AGENT);
}

/// L'agent fait de la cellule un texte juste avant que l'utilisateur
/// l'exécute : rien ne tourne, et le cahier ne reste pas bloqué.
#[tokio::test]
async fn cellule_devenue_du_texte() {
    let open = OpenNotebook::new(0).await;
    write_notebook(&open.nb, "markdown", "Un titre", 0);
    let run = open
        .mgr
        .run_cell(&open.nb, Some(open.tmp.path()), "c1", None);
    let snap = tokio::time::timeout(Duration::from_secs(20), run)
        .await
        .expect("bloqué")
        .unwrap();
    assert_eq!(snap.cells[0].source, "Un titre");
    open.mgr.shutdown_all().await;
}

/// Dossier déplacé pendant que le cahier est ouvert : l'enregistrement échoue,
/// au lieu de recréer l'ancien dossier avec ce seul fichier.
#[tokio::test]
async fn dossier_deplace() {
    let open = OpenNotebook::new(0).await;
    open.type_in("x = 10").await;
    let folder = open.nb.parent().unwrap();
    std::fs::rename(folder, open.tmp.path().join("ailleurs")).unwrap();
    assert!(open.mgr.save(&open.nb, false).await.is_err());
    assert!(!folder.exists());
}
