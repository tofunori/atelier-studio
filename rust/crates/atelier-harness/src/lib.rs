//! Universal turn harness (Node `harness_events.mjs` parity).
//!
//! One harness per thread: monotone `sequence` allocated by the shared
//! `Journal::next_sequence` (coordinated with the other runtime writers —
//! fix 2026-08-28), exactly one terminal per turn, durable events journaled
//! before UI sees them.

mod kinds;
mod thread;

pub use kinds::{is_durable, is_ephemeral, DURABLE_KINDS};
pub use thread::{en_cours, outils_interrompus, HarnessThread, Place, TurnStatus};

use atelier_store::HarnessJournal;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as SyncMutex, Weak};
use tokio::sync::{Mutex, OwnedMutexGuard};

/// Callback for emitting decorated events to the UI (WS).
pub type EmitFn = Arc<dyn Fn(Value) + Send + Sync>;

/// Manages per-thread harnesses and active runs.
pub struct HarnessManager {
    threads: Mutex<HashMap<String, Weak<Mutex<HarnessThread>>>>,
    runs: Mutex<HashMap<String, RunState>>,
    journal: HarnessJournal,
    /// Drapeaux d'arrêt des messages confiés à chaque fil et pas encore finis :
    /// le tour en cours, et ceux qui attendent le leur. Un drapeau par
    /// message : tenu par fil, l'arrêt s'effaçait quand un nouveau message
    /// partait dans la foulée du Stop, et l'ancien tour continuait.
    arrets: SyncMutex<HashMap<String, Vec<Weak<AtomicBool>>>>,
    /// Entrée de chaque fil, une à la fois : décider qu'un message ouvre un
    /// tour et l'ouvrir ne font qu'un geste.
    entrees: SyncMutex<HashMap<String, Weak<Mutex<()>>>>,
}

#[derive(Debug, Clone)]
pub struct RunState {
    pub turn_id: String,
    pub provider: String,
    pub status: String, // "running" | "done"
}

impl HarnessManager {
    pub fn new(journal: HarnessJournal) -> Self {
        Self {
            threads: Mutex::new(HashMap::new()),
            runs: Mutex::new(HashMap::new()),
            journal,
            arrets: SyncMutex::default(),
            entrees: SyncMutex::default(),
        }
    }

    pub fn journal(&self) -> &HarnessJournal {
        &self.journal
    }

    /// Attend l'entrée du fil, dans l'ordre d'arrivée. Tenue le temps de
    /// placer un message, elle empêche deux envois simultanés (deux fenêtres,
    /// l'iPhone, une automatisation) d'ouvrir deux tours en parallèle.
    pub async fn entrer(&self, thread_id: &str) -> OwnedMutexGuard<()> {
        let entree = {
            let mut entrees = self.entrees.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            entrees.retain(|_, entree| entree.strong_count() > 0);
            match entrees.get(thread_id).and_then(Weak::upgrade) {
                Some(entree) => entree,
                None => {
                    let entree = Arc::new(Mutex::new(()));
                    entrees.insert(thread_id.to_string(), Arc::downgrade(&entree));
                    entree
                }
            }
        };
        entree.lock_owned().await
    }

    pub async fn harness_for(
        &self,
        thread_id: &str,
        provider: &str,
        emit: EmitFn,
    ) -> Arc<Mutex<HarnessThread>> {
        let mut map = self.threads.lock().await;
        map.retain(|_, harness| harness.strong_count() > 0);
        if let Some(h) = map.get(thread_id).and_then(Weak::upgrade) {
            let mut harness = h.lock().await;
            if !harness.is_closed() {
                harness.set_provider(provider);
                drop(harness);
                return h;
            }
        }
        // `initial_sequence` a disparu : `HarnessThread::decorate()` route
        // désormais l'allocation par `Journal::next_sequence`, qui fait
        // elle-même sa propre initialisation paresseuse depuis le fichier
        // (fix septième écrivain, revue finale 2026-08-28).
        let h = Arc::new(Mutex::new(HarnessThread::new(
            thread_id,
            provider,
            emit,
            self.journal.clone(),
        )));
        map.insert(thread_id.to_string(), Arc::downgrade(&h));
        h
    }

    /// Fil supprimé : un tour qui finit encore n'écrit plus rien, ni dans
    /// l'historique ni à l'écran. Sans ça, sa dernière ligne recréait le
    /// fichier d'historique qu'on venait d'effacer.
    pub async fn close_thread(&self, thread_id: &str) {
        let harness = self.threads.lock().await.remove(thread_id);
        if let Some(harness) = harness.as_ref().and_then(Weak::upgrade) {
            harness.lock().await.close();
        }
    }

    pub async fn is_running(&self, thread_id: &str) -> bool {
        self.runs
            .lock()
            .await
            .get(thread_id)
            .map(|r| r.status == "running")
            .unwrap_or(false)
    }

    /// Nombre de fils dont un tour tourne (tenir le Mac éveillé, etc.).
    pub async fn running_count(&self) -> usize {
        self.runs
            .lock()
            .await
            .values()
            .filter(|r| r.status == "running")
            .count()
    }

    /// Fils dont un tour tourne, avec leur fournisseur, triés par fil (le
    /// protocole de relance refuse d'arrêter l'app tant que la liste n'est
    /// pas vide).
    pub async fn running_threads(&self) -> Vec<(String, String)> {
        let mut running: Vec<(String, String)> = self
            .runs
            .lock()
            .await
            .iter()
            .filter(|(_, run)| run.status == "running")
            .map(|(thread, run)| (thread.clone(), run.provider.clone()))
            .collect();
        running.sort();
        running
    }

    pub async fn run_provider(&self, thread_id: &str) -> Option<String> {
        self.runs
            .lock()
            .await
            .get(thread_id)
            .map(|r| r.provider.clone())
    }

    /// `turn_id` est-il le tour en cours de ce fil ? Faux pour un tour qui
    /// finit après le départ du suivant.
    pub async fn is_current_turn(&self, thread_id: &str, turn_id: &str) -> bool {
        self.runs.lock().await.get(thread_id).is_some_and(|run| run.turn_id == turn_id)
    }

    /// Le tour ouvert de ce fil, de son premier événement à son terminal.
    pub async fn tour_ouvert(&self, thread_id: &str) -> Option<String> {
        let harness = self.threads.lock().await.get(thread_id).and_then(Weak::upgrade)?;
        let harness = harness.lock().await;
        harness.active_turn_id().map(str::to_string)
    }

    /// Un tour tient ce fil, ou des messages y attendent le leur.
    pub async fn occupe(&self, thread_id: &str) -> bool {
        let harness = self.threads.lock().await.get(thread_id).and_then(Weak::upgrade);
        match harness {
            Some(harness) => harness.lock().await.occupe(),
            None => false,
        }
    }

    /// Redit à l'écran ce qui s'écrit en ce moment dans ce fil.
    pub async fn redire(&self, thread_id: &str) {
        let harness = self.threads.lock().await.get(thread_id).and_then(Weak::upgrade);
        if let Some(harness) = harness {
            harness.lock().await.redire();
        }
    }

    pub async fn set_running(&self, thread_id: &str, turn_id: &str, provider: &str) {
        self.runs.lock().await.insert(
            thread_id.to_string(),
            RunState {
                turn_id: turn_id.to_string(),
                provider: provider.to_string(),
                status: "running".into(),
            },
        );
    }

    pub async fn clear_running(&self, thread_id: &str) {
        self.runs.lock().await.remove(thread_id);
    }

    /// Comme `clear_running`, mais seulement si le run en cours est encore
    /// `turn_id` : la fin tardive d'un ancien tour ne doit pas effacer l'état
    /// d'un tour plus récent du même fil.
    pub async fn clear_running_turn(&self, thread_id: &str, turn_id: &str) {
        let mut runs = self.runs.lock().await;
        if runs.get(thread_id).is_some_and(|r| r.turn_id == turn_id) {
            runs.remove(thread_id);
        }
    }

    /// Le prochain Stop de ce fil lèvera `drapeau`, tant que quelqu'un le tient.
    pub fn suivre_l_arret(&self, thread_id: &str, drapeau: &Arc<AtomicBool>) {
        let mut arrets = self.arrets.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        arrets.retain(|_, drapeaux| {
            drapeaux.retain(|drapeau| drapeau.strong_count() > 0);
            !drapeaux.is_empty()
        });
        arrets.entry(thread_id.to_string()).or_default().push(Arc::downgrade(drapeau));
    }

    /// Arrête ce fil : son tour, et les messages qui attendaient le leur. Un
    /// message envoyé ensuite n'en hérite pas.
    pub fn request_cancel(&self, thread_id: &str) {
        let arrets = self.arrets.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for drapeau in arrets.get(thread_id).into_iter().flatten().filter_map(Weak::upgrade) {
            drapeau.store(true, Ordering::SeqCst);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn idle_harness_is_released_but_live_callbacks_share_the_same_instance() {
        let dir = tempfile::tempdir().unwrap();
        let manager = HarnessManager::new(HarnessJournal::new(dir.path()));
        let emit: EmitFn = Arc::new(|_| {});
        let h = manager.harness_for("fil", "fake", emit.clone()).await;
        let late = h.clone();
        drop(h);
        let resumed = manager.harness_for("fil", "fake", emit.clone()).await;
        assert!(Arc::ptr_eq(&late, &resumed));
        let weak = Arc::downgrade(&late);
        drop(late);
        drop(resumed);
        assert!(weak.upgrade().is_none());
        let _new = manager.harness_for("new", "fake", emit).await;
        assert_eq!(manager.threads.lock().await.len(), 1);
    }

    #[tokio::test]
    async fn la_fin_d_un_ancien_tour_n_efface_pas_le_tour_suivant() {
        let dir = tempfile::tempdir().unwrap();
        let manager = HarnessManager::new(HarnessJournal::new(dir.path()));
        manager.set_running("fil", "tour-2", "claude").await;
        manager.clear_running_turn("fil", "tour-1").await;
        assert!(manager.is_running("fil").await);
        manager.clear_running_turn("fil", "tour-2").await;
        assert!(!manager.is_running("fil").await);
    }

    /// Stop, puis un nouveau message aussitôt : l'arrêt vise ce qui était déjà
    /// parti et le reste, le nouveau n'en hérite pas.
    #[test]
    fn un_arret_vise_ce_qui_est_parti_avant_lui() {
        let dir = tempfile::tempdir().unwrap();
        let manager = HarnessManager::new(HarnessJournal::new(dir.path()));
        let drapeau = || Arc::new(AtomicBool::new(false));
        let (tour, en_attente, ailleurs) = (drapeau(), drapeau(), drapeau());
        manager.suivre_l_arret("fil", &tour);
        manager.suivre_l_arret("fil", &en_attente);
        manager.suivre_l_arret("autre", &ailleurs);
        manager.request_cancel("fil");
        let suivant = drapeau();
        manager.suivre_l_arret("fil", &suivant);
        let leve = |drapeau: &Arc<AtomicBool>| drapeau.load(Ordering::SeqCst);
        assert!(leve(&tour) && leve(&en_attente));
        assert!(!leve(&suivant) && !leve(&ailleurs));
        drop((tour, en_attente, ailleurs));
        manager.suivre_l_arret("fil", &suivant);
        let arrets = manager.arrets.lock().unwrap();
        assert_eq!(arrets.len(), 1, "un fil sans message ne laisse rien derrière lui");
        assert_eq!(arrets["fil"].len(), 2);
    }

    #[tokio::test]
    async fn on_entre_dans_un_fil_un_par_un_et_dans_les_autres_librement() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(HarnessManager::new(HarnessJournal::new(dir.path())));
        let premiere = manager.entrer("fil").await;
        let _ailleurs = manager.entrer("autre").await;
        let ensuite = tokio::spawn({
            let manager = manager.clone();
            async move { drop(manager.entrer("fil").await) }
        });
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(!ensuite.is_finished());
        drop(premiere);
        ensuite.await.unwrap();
        let _neuve = manager.entrer("neuf").await;
        assert_eq!(manager.entrees.lock().unwrap().len(), 2, "les entrées libres ne s'accumulent pas");
    }

    #[tokio::test]
    async fn un_fil_supprime_n_ecrit_plus_rien() {
        let dir = tempfile::tempdir().unwrap();
        let journal = HarnessJournal::new(dir.path());
        let manager = HarnessManager::new(journal.clone());
        let vus = Arc::new(std::sync::Mutex::new(0));
        let compteur = vus.clone();
        let emit: EmitFn = Arc::new(move |_| *compteur.lock().unwrap() += 1);
        let ancien = manager.harness_for("fil", "fake", emit.clone()).await;
        let tour = ancien.lock().await.start_turn(None, None, None).unwrap();
        manager.close_thread("fil").await;
        journal.delete_thread("fil");
        {
            let mut h = ancien.lock().await;
            h.emit(&tour, serde_json::json!({"kind":"text","text":"tard"}), None).unwrap();
            h.terminal(&tour, serde_json::json!({"kind":"done"})).unwrap();
            h.emit_global(serde_json::json!({"kind":"activity"}), "atelier").unwrap();
        }
        assert_eq!(*vus.lock().unwrap(), 0);
        assert!(!journal.has_journal("fil"));
        // Le même identifiant peut resservir (annulation d'une suppression) :
        // il repart d'un harnais neuf.
        let neuf = manager.harness_for("fil", "fake", emit).await;
        assert!(!Arc::ptr_eq(&ancien, &neuf));
        neuf.lock().await.start_turn(None, None, Some(serde_json::json!({"kind":"user","text":"b"}))).unwrap();
        assert_eq!(*vus.lock().unwrap(), 1);
    }

    #[tokio::test]
    async fn running_count_suit_les_tours_en_cours() {
        let dir = tempfile::tempdir().unwrap();
        let manager = HarnessManager::new(HarnessJournal::new(dir.path()));
        assert_eq!(manager.running_count().await, 0);
        manager.set_running("a", "t1", "claude").await;
        manager.set_running("b", "t2", "codex").await;
        manager.set_running("a", "t3", "claude").await;
        assert_eq!(manager.running_count().await, 2);
        manager.clear_running("a").await;
        assert_eq!(manager.running_count().await, 1);
        manager.clear_running_turn("b", "t2").await;
        assert_eq!(manager.running_count().await, 0);
    }

    #[tokio::test]
    async fn running_threads_liste_les_fils_en_cours_tries() {
        let dir = tempfile::tempdir().unwrap();
        let manager = HarnessManager::new(HarnessJournal::new(dir.path()));
        assert!(manager.running_threads().await.is_empty());
        manager.set_running("b", "t1", "codex").await;
        manager.set_running("a", "t2", "claude").await;
        assert_eq!(
            manager.running_threads().await,
            vec![
                ("a".to_string(), "claude".to_string()),
                ("b".to_string(), "codex".to_string())
            ]
        );
        manager.clear_running("b").await;
        assert_eq!(
            manager.running_threads().await,
            vec![("a".to_string(), "claude".to_string())]
        );
    }
}
