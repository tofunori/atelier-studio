//! Shared application state for the HTTP/WS runtime.

use crate::agent_mcp::CapabilityRegistry;
use crate::paths::AppPaths;
use atelier_harness::HarnessManager;
use atelier_protocol::Health;
use atelier_providers::{build_registry, build_registry_except, Provider};
use atelier_store::{
    AgentMailboxStore, AutomationStore, CommandReceiptStore, HarnessJournal, HighlightStore,
    MemoryStore, ReviewStore, ThreadStore,
};
use atelier_workspace::{TermEvent, TerminalHub};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::{broadcast, oneshot, Mutex, RwLock};

#[derive(Clone)]
pub struct AppState {
    inner: Arc<Inner>,
}

#[derive(Debug, Clone)]
pub struct QaSession {
    pub provider: String,
    pub session_id: String,
}

/// Une réplique de la conversation éphémère Quick Ask. La fenêtre garde ses
/// messages en mémoire côté React ; le runtime en garde le texte utile pour
/// pouvoir le recopier dans le journal du fil au moment d'une promotion —
/// sans quoi le chat promu naît vide (le provider se souvient, pas l'app).
#[derive(Debug, Clone)]
pub struct QaLine {
    pub role: String,
    pub text: String,
}

/// Un tour de question rapide en cours.
pub struct QaTurn {
    /// La réponse en train de s'écrire ; `None` une fois le tour arrêté, et
    /// plus rien n'en sort.
    pub written: std::sync::Mutex<Option<String>>,
    /// Se ferme quand l'agent a rendu la main.
    pub over: tokio::sync::watch::Receiver<()>,
}

impl QaTurn {
    /// La fin s'affiche avant que l'agent rende la main ; sa session n'est à
    /// prendre qu'après, sinon deux agents la reprendraient en même temps.
    pub async fn released(&self) {
        let mut over = self.over.clone();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(8), over.changed()).await;
    }
}

/// Demande d'accord en attente. Elle appartient au fil, pas à un client :
/// le bureau comme un appareil associé (passerelle iPhone) peut y répondre,
/// et la première réponse l'emporte.
pub struct InteractionWaiter {
    pub thread_id: String,
    pub tx: oneshot::Sender<Value>,
    /// Ce qu'y répondre permettrait. `None` : elle attend toujours un clic.
    pub(crate) accord: Option<crate::permissions::Accord>,
}

pub struct AgentDelivery {
    pub payload: Value,
    pub accepted: oneshot::Sender<Result<(), String>>,
}

pub(crate) struct ModelCacheEntry {
    pub value: Option<Value>,
    pub checked: std::time::Instant,
    pub refreshing: bool,
}

struct Inner {
    ws_budget: Arc<crate::ws_dispatch::Budget>,
    threads_revision: AtomicU64,
    threads_epoch: String,
    paths: AppPaths,
    token: Option<String>,
    started_at: String,
    app_version: String,
    bundle_hash: String,
    server_dir: String,
    port: RwLock<Option<u16>>,
    threads: Mutex<ThreadStore>,
    highlights: Mutex<HighlightStore>,
    /// Mémoire de projet (chantier 3, `memories.json`).
    memories: Mutex<MemoryStore>,
    automations: Mutex<AutomationStore>,
    automation_runs: Mutex<HashMap<String, (String, String)>>,
    journal: HarnessJournal,
    /// Durable admission receipts shared by every WebSocket connection.
    receipts: CommandReceiptStore,
    reviews: ReviewStore,
    review_limiter: crate::review::ReviewLimiter,
    /// Fan-out for multi-client WS (threads/highlights broadcasts).
    bus: broadcast::Sender<String>,
    terminal_bus: broadcast::Sender<String>,
    pub(crate) model_cache: std::sync::Mutex<HashMap<String, ModelCacheEntry>>,
    model_workers: Arc<tokio::sync::Semaphore>,
    provider_workers: Arc<tokio::sync::Semaphore>,
    terminals: Arc<TerminalHub>,
    harness: Arc<HarnessManager>,
    /// Providers détectés. Verrou std (lectures synchrones, jamais tenu à
    /// travers un `.await`) : « Revérifier » y AJOUTE les CLI installés après
    /// le lancement, sans toucher aux providers vivants.
    providers: std::sync::RwLock<HashMap<String, Arc<dyn Provider>>>,
    interaction_waiters: Mutex<HashMap<String, InteractionWaiter>>,
    approval_sessions: Mutex<HashSet<String>>,
    qa_sessions: Mutex<HashMap<String, QaSession>>,
    qa_recents: std::sync::Mutex<std::collections::VecDeque<String>>,
    /// Transcript éphémère par qaId. Mutex std : il est alimenté depuis le
    /// callback synchrone `on_event` du provider, qui ne peut pas `.await`.
    qa_transcripts: std::sync::Mutex<HashMap<String, Vec<QaLine>>>,
    /// Tour en cours, par question rapide.
    qa_turns: std::sync::Mutex<HashMap<String, Arc<QaTurn>>>,
    retitle_running: AtomicBool,
    goal_events_started: AtomicBool,
    fermeture: AtomicBool,
    /// Capability grants for atelier-agent-mcp (plan 057) — ephemeral, hashed.
    capabilities: Mutex<CapabilityRegistry>,
    /// Durable inter-agent mailbox (plan 057).
    mailbox: Mutex<AgentMailboxStore>,
    /// Pending agent-link deliveries. The worker must acknowledge handle_send
    /// acceptance before the durable mailbox can mark a message delivered.
    delivery_tx: tokio::sync::mpsc::UnboundedSender<AgentDelivery>,
    delivery_rx: Mutex<Option<tokio::sync::mpsc::UnboundedReceiver<AgentDelivery>>>,
    mailbox_drain_lock: Mutex<()>,
    /// Noyau Python persistant par fil (chantier 5).
    kernels: Arc<atelier_kernel::KernelManager>,
    /// Cahiers Jupyter `.ipynb` et sessions ZeroMQ.
    notebooks: Arc<atelier_notebook::NotebookManager>,
    /// Recherche des PDF qui manquent, faite par Zotero.
    pdfs: crate::zotero_pdfs::Pdfs,
    /// Notre extension dans Zotero, qui y écrit pour nous.
    zotero: crate::zotero_extension::Extension,
}

impl AppState {
    pub fn new(
        paths: AppPaths,
        token: Option<String>,
        started_at: String,
        app_version: String,
        bundle_hash: String,
        server_dir: String,
    ) -> Self {
        let threads = ThreadStore::open(paths.app_dir.join("threads.json"));
        let highlights = HighlightStore::open(paths.app_dir.join("highlights.json"));
        let memories = MemoryStore::open(paths.app_dir.join("memories.json"));
        let automations = AutomationStore::open(paths.app_dir.join("automations.json"));
        let journal = HarnessJournal::new(&paths.app_dir);
        let receipts = CommandReceiptStore::open(paths.app_dir.join("chat-receipts.json"));
        let reviews = ReviewStore::open(paths.app_dir.join("reviews"));
        let mailbox = AgentMailboxStore::open(paths.app_dir.join("agent-mailbox.json"));
        let (delivery_tx, delivery_rx) = tokio::sync::mpsc::unbounded_channel();
        let (bus, _) = broadcast::channel(128);
        let kernels = Arc::new(atelier_kernel::KernelManager::new(
            &paths.app_dir,
            &std::env::var_os("HOME")
                .map(std::path::PathBuf::from)
                .unwrap_or_default(),
        ));
        let kernel_bus = bus.clone();
        kernels.set_listener(Arc::new(move |event| {
            let _ = kernel_bus.send(crate::kernel::cell_message(&event));
        }));
        let home_dir = std::env::var_os("HOME")
            .map(std::path::PathBuf::from)
            .unwrap_or_default();
        let notebooks = Arc::new(atelier_notebook::NotebookManager::new(
            paths.app_dir.join("notebooks-zmq"),
            paths.app_dir.clone(),
            home_dir,
        ));
        notebooks.set_python_envs(Arc::clone(&kernels));
        let notebook_bus = bus.clone();
        notebooks.set_listener(Arc::new(move |event| {
            let _ = notebook_bus.send(crate::notebook_tool::push_event_message(&event));
        }));
        let (terminal_bus, _) = broadcast::channel(512);
        let terminal_sink = terminal_bus.clone();
        let terminals = Arc::new(TerminalHub::with_event_sink(move |event| {
            let message = match event {
                TermEvent::Data { term_id, data } => serde_json::json!({
                    "type": "termData",
                    "termId": term_id,
                    "data": data,
                }),
                TermEvent::Exit { term_id, exit_code } => serde_json::json!({
                    "type": "termExit",
                    "termId": term_id,
                    "exitCode": exit_code,
                }),
            };
            let _ = terminal_sink.send(message.to_string());
        }));
        let harness = Arc::new(HarnessManager::new(journal.clone()));
        // Intégrations facultatives : le premier démarrage après la mise à
        // jour crée integrations.json (anciennes valeurs reprises seulement
        // si l'app porte la trace de leur usage).
        match atelier_integrations::migrate_legacy(&paths.app_dir) {
            Ok(atelier_integrations::Migration::AlreadyPresent) => {}
            Ok(outcome) => tracing::info!(?outcome, "integrations.json créé"),
            Err(error) => tracing::warn!(%error, "integrations.json non créé"),
        }
        let providers = std::sync::RwLock::new(build_registry(&paths.app_dir));
        let mut threads = threads;
        crate::send::refermer_les_coupures(&mut threads, &journal, &receipts);
        let state = Self {
            inner: Arc::new(Inner {
                ws_budget: Arc::new(crate::ws_dispatch::Budget::default()),
                threads_revision: AtomicU64::new(0),
                threads_epoch: uuid::Uuid::new_v4().to_string(),
                paths,
                token,
                started_at,
                app_version,
                bundle_hash,
                server_dir,
                port: RwLock::new(None),
                threads: Mutex::new(threads),
                highlights: Mutex::new(highlights),
                memories: Mutex::new(memories),
                automations: Mutex::new(automations),
                automation_runs: Mutex::new(HashMap::new()),
                journal,
                receipts,
                reviews,
                review_limiter: crate::review::ReviewLimiter::new(),
                bus,
                terminal_bus,
                model_cache:std::sync::Mutex::new(HashMap::new()),
                model_workers:Arc::new(tokio::sync::Semaphore::new(2)),
                provider_workers:Arc::new(tokio::sync::Semaphore::new(16)),
                terminals,
                harness,
                providers,
                interaction_waiters: Mutex::new(HashMap::new()),
                approval_sessions: Mutex::new(HashSet::new()),
                qa_sessions: Mutex::new(HashMap::new()),
                qa_recents: Default::default(),
                qa_transcripts: std::sync::Mutex::new(HashMap::new()),
                qa_turns: std::sync::Mutex::new(HashMap::new()),
                retitle_running: AtomicBool::new(false),
                goal_events_started: AtomicBool::new(false),
                fermeture: AtomicBool::new(false),
                capabilities: Mutex::new(CapabilityRegistry::new()),
                mailbox: Mutex::new(mailbox),
                delivery_tx,
                delivery_rx: Mutex::new(Some(delivery_rx)),
                mailbox_drain_lock: Mutex::new(()),
                kernels,
                notebooks,
                pdfs: Default::default(),
                zotero: Default::default(),
            }),
        };

        state
    }

    pub(crate) fn start_goal_events(&self) {
        if let (Some(provider), Ok(runtime)) = (self.provider("codex"), tokio::runtime::Handle::try_current()) {
            if self.inner.goal_events_started.swap(true, Ordering::SeqCst) { return; }
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(String, Value)>();
            provider.set_native_event_sink(Arc::new(move |id, event| { let _ = tx.send((id, event)); }));
            let weak = Arc::downgrade(&self.inner);
            runtime.spawn(async move {
                // One ordered pump: clear cannot be overtaken by an earlier update.
                while let Some((id, event)) = rx.recv().await {
                    let Some(inner) = weak.upgrade() else { break; };
                    let state = AppState { inner };
                    if event["kind"] == "native_turn" {
                        let texte = |cle: &str| event[cle].as_str().unwrap_or_default().to_string();
                        let (session, objectif) = (texte("__nativeSessionId"), texte("objective"));
                        tokio::spawn(crate::send::natif::suivre(state, id, session, objectif));
                        continue;
                    }
                    let exists = state.threads().lock().await.get(&id).map(|t| t.provider == "codex").unwrap_or(false);
                    if exists { crate::goals::emit_native(&state, &id, event).await; }
                }
            });
        }
    }

    pub(crate) fn threads_epoch(&self) -> &str { &self.inner.threads_epoch }

    pub(crate) async fn threads_snapshot(&self) -> String {
        let mut store = self.threads().lock().await;
        store.retry_failed_load();
        self.threads_snapshot_locked(&store)
    }
    /// Capture and revision allocation occur under the same store lock.
    pub(crate) fn threads_snapshot_locked(&self, store: &ThreadStore) -> String {
        if let Some(error) = store.load_error() {
            return serde_json::json!({
                "type": "error",
                "requestType": "listThreads",
                "message": format!("Catalogue des conversations illisible : {error}"),
            }).to_string();
        }
        serde_json::json!({"type":"threads", "threads":store.list(),
            "threadsEpoch":self.inner.threads_epoch,
            "threadsRevision":self.inner.threads_revision.fetch_add(1, Ordering::SeqCst) + 1}).to_string()
    }

    pub(crate) fn ws_budget(&self) -> &Arc<crate::ws_dispatch::Budget> { &self.inner.ws_budget }

    pub fn paths(&self) -> &AppPaths {
        &self.inner.paths
    }

    pub fn token(&self) -> Option<&str> {
        self.inner.token.as_deref()
    }

    pub fn token_required(&self) -> bool {
        self.inner.token.is_some()
    }

    pub fn authorized(&self, header: Option<&str>) -> bool {
        match &self.inner.token {
            None => true,
            Some(t) => header == Some(t.as_str()),
        }
    }

    pub fn authorized_ws_token(&self, query_token: Option<&str>) -> bool {
        match &self.inner.token {
            None => true,
            Some(t) => query_token == Some(t.as_str()),
        }
    }

    pub async fn set_port(&self, port: u16) {
        *self.inner.port.write().await = Some(port);
    }

    pub async fn port(&self) -> Option<u16> {
        *self.inner.port.read().await
    }

    pub async fn health(&self) -> Health {
        Health::new(
            std::process::id(),
            self.port().await,
            self.inner.started_at.clone(),
            self.inner.app_version.clone(),
            self.inner.bundle_hash.clone(),
            self.token_required(),
        )
    }

    pub fn started_at(&self) -> &str {
        &self.inner.started_at
    }

    pub fn app_version(&self) -> &str {
        &self.inner.app_version
    }

    pub fn bundle_hash(&self) -> &str {
        &self.inner.bundle_hash
    }

    pub fn server_dir(&self) -> &str {
        &self.inner.server_dir
    }

    pub fn threads(&self) -> &Mutex<ThreadStore> {
        &self.inner.threads
    }

    pub fn highlights(&self) -> &Mutex<HighlightStore> {
        &self.inner.highlights
    }

    pub fn memories(&self) -> &Mutex<MemoryStore> {
        &self.inner.memories
    }

    pub fn automations(&self) -> &Mutex<AutomationStore> {
        &self.inner.automations
    }

    pub fn automation_runs(&self) -> &Mutex<HashMap<String, (String, String)>> {
        &self.inner.automation_runs
    }

    pub fn journal(&self) -> &HarnessJournal {
        &self.inner.journal
    }

    pub fn receipts(&self) -> &CommandReceiptStore {
        &self.inner.receipts
    }

    pub fn reviews(&self) -> &ReviewStore {
        &self.inner.reviews
    }

    pub fn review_limiter(&self) -> &crate::review::ReviewLimiter {
        &self.inner.review_limiter
    }

    pub fn subscribe_bus(&self) -> broadcast::Receiver<String> {
        self.inner.bus.subscribe()
    }

    pub(crate) fn subscribe_terminals(&self) -> broadcast::Receiver<String> { self.inner.terminal_bus.subscribe() }
    pub(crate) fn provider_workers(&self) -> Arc<tokio::sync::Semaphore> { self.inner.provider_workers.clone() }
    pub(crate) fn model_cache(&self) -> &std::sync::Mutex<HashMap<String, ModelCacheEntry>> { &self.inner.model_cache }
    pub(crate) fn model_workers(&self) -> Arc<tokio::sync::Semaphore> { self.inner.model_workers.clone() }

    pub fn publish(&self, msg: String) {
        let _ = self.inner.bus.send(msg);
    }

    pub fn settings_path(&self) -> std::path::PathBuf {
        self.inner.paths.app_dir.join("settings.json")
    }

    pub fn ledger_dir(&self) -> std::path::PathBuf {
        self.inner.paths.app_dir.join("ledger")
    }

    pub fn terminals(&self) -> &TerminalHub {
        &self.inner.terminals
    }

    pub fn kernels(&self) -> &atelier_kernel::KernelManager {
        &self.inner.kernels
    }

    pub fn notebooks(&self) -> &atelier_notebook::NotebookManager {
        &self.inner.notebooks
    }

    pub(crate) fn pdfs(&self) -> &crate::zotero_pdfs::Pdfs {
        &self.inner.pdfs
    }

    pub(crate) fn zotero(&self) -> &crate::zotero_extension::Extension {
        &self.inner.zotero
    }

    pub fn app_dir(&self) -> &std::path::Path {
        &self.inner.paths.app_dir
    }

    /// Le serveur se ferme : plus aucun tour ne s'ouvre.
    pub(crate) fn annoncer_la_fermeture(&self) {
        self.inner.fermeture.store(true, Ordering::SeqCst);
    }

    pub(crate) fn en_fermeture(&self) -> bool {
        self.inner.fermeture.load(Ordering::SeqCst)
    }

    pub fn harness(&self) -> &HarnessManager {
        &self.inner.harness
    }

    pub fn provider(&self, id: &str) -> Option<Arc<dyn Provider>> {
        self.inner
            .providers
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(id)
            .cloned()
    }

    pub(crate) fn providers(&self) -> Vec<Arc<dyn Provider>> {
        self.inner
            .providers
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .values()
            .cloned()
            .collect()
    }

    /// Détecte les CLI d'agents apparus depuis le lancement et les ajoute ;
    /// renvoie les ids ajoutés. Bloquant (`which`, lectures de config) :
    /// appeler hors du runtime async.
    pub fn refresh_providers(&self) -> Vec<String> {
        let present: HashSet<String> = self
            .inner
            .providers
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .keys()
            .cloned()
            .collect();
        let fresh = build_registry_except(&self.inner.paths.app_dir, &present);
        let mut providers = self
            .inner
            .providers
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut added = Vec::new();
        for (id, provider) in fresh {
            if !providers.contains_key(&id) {
                providers.insert(id.clone(), provider);
                added.push(id);
            }
        }
        added.sort();
        added
    }

    /// Le registre vivant suit `api_providers.json` pour cet id : un
    /// fournisseur enregistré répond tout de suite, avec son adresse et sa clé
    /// du moment ; un fournisseur supprimé s'en va. Un tour commencé garde
    /// l'instance qui l'a lancé. Les agents livrés avec Atelier n'y passent pas.
    pub fn reload_api_provider(&self, id: &str) {
        if atelier_providers::is_builtin_id(id) {
            return;
        }
        let provider = atelier_providers::api_provider(&self.inner.paths.app_dir, id);
        let mut providers = self
            .inner
            .providers
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match provider {
            Some(provider) => {
                providers.insert(id.to_string(), provider);
            }
            None => {
                providers.remove(id);
            }
        }
    }

    /// Inject a deterministic provider into an otherwise production-shaped
    /// state. Tests that exercise provider-gated flows must not depend on
    /// whichever CLIs happen to be installed on the host running them.
    #[cfg(test)]
    pub(crate) fn with_catalogue_provider(mut self, id: &str, calls: Arc<std::sync::atomic::AtomicUsize>) -> Self {
        let inner = Arc::get_mut(&mut self.inner).unwrap();
        // Catalogue tests must not invoke installed CLIs or contend for model
        // workers with real discovery processes on the host.
        let providers = inner.providers.get_mut().unwrap();
        providers.clear();
        providers.insert(id.into(), Arc::new(atelier_providers::FakeProvider::new(id).with_catalogue(150,calls)));
        self
    }

    #[cfg(test)]
    pub(crate) fn with_test_provider(mut self, id: &str) -> Self {
        let inner = Arc::get_mut(&mut self.inner)
            .expect("test providers must be installed before AppState is cloned");
        inner.providers.get_mut().unwrap().insert(
            id.to_string(),
            Arc::new(atelier_providers::FakeProvider::new(id)),
        );
        self
    }

    #[cfg(test)]
    pub(crate) fn with_test_review_provider(mut self, id: &str, body: &str) -> Self {
        let inner = Arc::get_mut(&mut self.inner)
            .expect("test providers must be installed before AppState is cloned");
        inner.providers.get_mut().unwrap().insert(
            id.to_string(),
            Arc::new(atelier_providers::FakeProvider::new(id).with_review_json(body)),
        );
        self
    }

    /// Installe un faux fournisseur déjà réglé (relecture lente, événements
    /// de tour, journal des demandes de relecture).
    #[cfg(test)]
    pub(crate) fn with_test_fake(mut self, provider: atelier_providers::FakeProvider) -> Self {
        use atelier_providers::Provider as _;
        let inner = Arc::get_mut(&mut self.inner)
            .expect("test providers must be installed before AppState is cloned");
        inner
            .providers
            .get_mut()
            .unwrap()
            .insert(provider.id().to_string(), Arc::new(provider));
        self
    }

    /// Le même, seul : aucun CLI installé ici ne répondra à sa place.
    #[cfg(test)]
    pub(crate) fn with_only_fake(mut self, provider: atelier_providers::FakeProvider) -> Self {
        Arc::get_mut(&mut self.inner).unwrap().providers.get_mut().unwrap().clear();
        self.with_test_fake(provider)
    }

    /// Installe un fournisseur écrit par le test lui-même.
    #[cfg(test)]
    pub(crate) fn with_test_dyn(mut self, provider: Arc<dyn atelier_providers::Provider>) -> Self {
        let inner = Arc::get_mut(&mut self.inner)
            .expect("test providers must be installed before AppState is cloned");
        inner.providers.get_mut().unwrap().insert(provider.id().to_string(), provider);
        self
    }

    /// Variante lente du provider de test : le tour dure assez longtemps pour
    /// qu'un `interrupt` arrive PENDANT le stream (le fake par défaut finit en
    /// ~20 ms, avant même le premier tour du watcher d'annulation à 50 ms).
    #[cfg(test)]
    pub(crate) fn with_slow_test_provider(mut self, id: &str, delay_ms: u64) -> Self {
        let inner = Arc::get_mut(&mut self.inner)
            .expect("test providers must be installed before AppState is cloned");
        inner.providers.get_mut().unwrap().insert(
            id.to_string(),
            Arc::new(atelier_providers::FakeProvider::new(id).with_delay(delay_ms)),
        );
        self
    }

    pub fn interaction_waiters(&self) -> &Mutex<HashMap<String, InteractionWaiter>> {
        &self.inner.interaction_waiters
    }

    pub fn approval_sessions(&self) -> &Mutex<HashSet<String>> {
        &self.inner.approval_sessions
    }

    pub fn qa_sessions(&self) -> &Mutex<HashMap<String, QaSession>> {
        &self.inner.qa_sessions
    }

    pub fn qa_recents(&self) -> &std::sync::Mutex<std::collections::VecDeque<String>> {
        &self.inner.qa_recents
    }

    pub fn qa_transcripts(&self) -> &std::sync::Mutex<HashMap<String, Vec<QaLine>>> {
        &self.inner.qa_transcripts
    }

    pub fn qa_turns(&self) -> &std::sync::Mutex<HashMap<String, Arc<QaTurn>>> {
        &self.inner.qa_turns
    }

    pub fn try_begin_retitle(&self) -> bool {
        self.inner
            .retitle_running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }

    pub fn end_retitle(&self) {
        self.inner.retitle_running.store(false, Ordering::SeqCst);
    }

    pub fn capabilities(&self) -> &Mutex<CapabilityRegistry> {
        &self.inner.capabilities
    }

    pub fn mailbox(&self) -> &Mutex<AgentMailboxStore> {
        &self.inner.mailbox
    }

    pub fn enqueue_agent_delivery(
        &self,
        payload: Value,
    ) -> Result<oneshot::Receiver<Result<(), String>>, String> {
        let (tx, rx) = oneshot::channel();
        self.inner
            .delivery_tx
            .send(AgentDelivery {
                payload,
                accepted: tx,
            })
            .map_err(|_| "agent_delivery_worker_unavailable".to_string())?;
        Ok(rx)
    }

    /// Take the delivery receiver once (server boot).
    pub async fn take_delivery_rx(
        &self,
    ) -> Option<tokio::sync::mpsc::UnboundedReceiver<AgentDelivery>> {
        self.inner.delivery_rx.lock().await.take()
    }

    pub fn mailbox_drain_lock(&self) -> &Mutex<()> {
        &self.inner.mailbox_drain_lock
    }
}

#[cfg(test)]
mod writer_tests {
    use super::*;
    use crate::paths::AppPaths;
    use tempfile::tempdir;

    fn test_state() -> AppState {
        let dir = tempdir().unwrap().keep();
        AppState::new(
            AppPaths::from_app_dir(dir),
            None,
            "t".into(),
            "0.1.0".into(),
            "hash".into(),
            "/tmp".into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    use tokio::time::{timeout, Duration, Instant};

    #[tokio::test]
    async fn terminal_output_is_published_without_a_followup_ws_message() {
        let dir = tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "test".into(),
            "/tmp".into(),
        );
        let mut bus = state.subscribe_terminals();
        state
            .terminals()
            .open("term-live", Some(dir.path().to_str().unwrap()), 80, 24);
        state
            .terminals()
            .input("term-live", "printf '__ATELIER_TERM_LIVE__\\n'\r");

        let deadline = Instant::now() + Duration::from_secs(5);
        let mut output = String::new();
        while Instant::now() < deadline && !output.contains("__ATELIER_TERM_LIVE__") {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let Ok(Ok(message)) = timeout(remaining, bus.recv()).await else {
                break;
            };
            let value: serde_json::Value = serde_json::from_str(&message).unwrap();
            if value.get("type").and_then(|v| v.as_str()) == Some("termData") {
                output.push_str(value.get("data").and_then(|v| v.as_str()).unwrap_or(""));
            }
        }

        state.terminals().close("term-live");
        assert!(output.contains("__ATELIER_TERM_LIVE__"), "{output:?}");
    }
}
