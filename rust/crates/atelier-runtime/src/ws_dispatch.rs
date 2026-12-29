//! Admission and execution policy shared by desktop WebSocket connections.
use crate::state::AppState;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    future::Future,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, Weak,
    },
    time::Duration,
};
use tokio::sync::{watch, OwnedSemaphorePermit, Semaphore};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Class {
    Control,
    Terminal,
    Read,
    FastRead,
    History,
    Ordered,
    Corpus,
}

pub(crate) fn classify(kind: &str) -> Class {
    match kind {
        "interrupt" | "notebookInterrupt" | "quickAskStop" | "permissionResponse"
        | "interactionResponse" => Class::Control,
        "termOpen" | "termInput" | "termResize" | "termClose" => Class::Terminal,
        "providerStatus" | "status" | "receiptStatus" | "setupStatus" | "listThreads"
        | "getSettings" | "listHighlights" | "listAutomations"
        // Un bonjour ne change rien. L'iPhone en dit un à chaque lecture : en
        // barrière globale, chacun retenait tous les envois derrière l'action
        // la plus lente du moment.
        | "clientHello" => Class::FastRead,
        "getHistory" | "getAgentHistory" => Class::History,
        "articleImport" | "articleImportDoi" | "articleWrite" | "kbRagdocPromote" => Class::Corpus,
        // Lit la base de Claude Science (plusieurs Go) : ne doit pas tenir
        // la barrière globale devant les envois du chat.
        "memoryClaudeScienceImport" => Class::Corpus,
        // Copie de dossiers de skills sur le Mac : pas devant les envois.
        "copySpecialistSkills" => Class::Corpus,
        "clientLog"
        | "getLedger"
        | "listFiles"
        | "projectFolderCatalog"
        | "projectCards"
        | "narvalStatus"
        | "narvalSnapshot"
        | "narvalListDirectory"
        | "narvalInspectJob"
        | "narvalRunFiles"
        | "narvalReadText"
        | "computeSnapshot"
        | "computeReadLog"
        // Calculs lancés par l'agent : sérialisés par le verrou de
        // compute_jobs, et une annulation (ssh) ne doit pas geler tout le
        // reste derrière une barrière globale.
        | "computeJobDecision"
        | "computeHosts"
        | "computeHostSave"
        | "computeHostsImport"
        | "listCommands"
        | "listPlugins"
        | "listCodexApps"
        | "listPasted"
        | "kbList"
        | "kbGbrainPage"
        | "kbSourceText"
        | "getTurnContextPreview"
        | "articleReview" | "ragdocStatus" | "ragdocZotero"
        | "articleDraft"
        | "articleList"
        | "gbrainSearch"
        | "ragdocSearch"
        | "kbRagdocPage"
        | "apiProviders"
        | "listApiModels"
        | "scanLocal"
        | "checkFrame"
        | "gitStatus"
        | "gitLog"
        | "gitCommitDetails"
        | "gitCommitFileDiff"
        | "gitDiff"
        | "zoteroSearch"
        | "zoteroDigest"
        | "zoteroLibrary"
        | "zoteroArticle"
        | "zoteroFind"
        | "zoteroCites"
        | "zoteroPhrase"
        | "fileCards"
        | "generateCommitMsg"
        | "reformulerConsigne"
        | "importClaudeScience"
        | "memoryList"
        | "memoryClaudeSciencePreview"
        | "listMcpServers"
        | "listSkillsDuMac"
        | "zoteroCollections"
        | "listSessions"
        | "getUsage"
        | "listPins"
        | "getReviews"
        | "integrations"
        | "environmentStatus"
        | "kernelCells"
        // Cahiers .ipynb : chaque NotebookWorkspace sérialise ses exécutions
        // via son propre verrou (`exec_gate`), afin qu'une cellule MCMC longue
        // ne bloque jamais la barrière globale du chat ni `notebookInterrupt`.
        | "notebookCommand"
        // Historique du projet : lectures seules (journal, Git, versions).
        | "projectHistory"
        | "projectHistoryDiff"
        | "projectHistoryCompare"
        // Résultats du projet : lecture des recettes ; l'étoile n'écrit que
        // son petit store, sérialisé par son propre verrou (results.rs).
        | "projectResults"
        | "projectResultDetail"
        | "projectResultStar"
        // Attend que l'agent rende la main, puis crée un fil neuf : rien ne
        // peut encore le viser, donc pas de barrière globale.
        | "qaPromote"
        // N'ajoute que les CLI absents du registre (RwLock) : aucune session
        // vivante n'est touchée, donc pas de barrière globale.
        | "refreshProviders"
        // Rend la main tout de suite ; la réponse vient par le bus. Un envoi
        // vers GitHub ne retarde jamais un message du chat, et git_sync.rs
        // tient son propre verrou par projet.
        | "gitSync" => Class::Read,
        _ => Class::Ordered,
    }
}

/// None is a global barrier. Only audited single-thread actions get a lane.
pub(crate) fn lane(request: &Value) -> Option<String> {
    let kind = request["type"].as_str().unwrap_or("");
    if kind == "send" && request.get("handoffFromThreadId").is_some() {
        return None;
    }
    // Une image collée n'écrit qu'un fichier à elle : elle ne suit que les
    // autres images, jamais une conversation.
    if kind == "saveImage" {
        return Some("saveImage".into());
    }
    // Étoiles, « lu », collections suivies : de petits fichiers à eux, sous
    // leur verrou. Entre elles l'ordre compte ; une conversation n'attend pas.
    if matches!(kind, "zoteroFav" | "zoteroMark" | "zoteroFollow") {
        return Some("zotero".into());
    }
    // Relier, annuler, relier : l'ordre compte, et chacun rend la main tout de
    // suite (la réponse vient par le bus).
    if kind == "github" {
        return Some("github".into());
    }
    // Attendent parfois que Zotero réponde : rien d'autre ne les attend.
    if matches!(kind, "zoteroPdfs" | "zoteroFile") {
        return Some(kind.into());
    }
    let id = match kind {
        "upsertThread" => request.pointer("/thread/id").or_else(|| request.get("id")),
        "send" | "renameThread" | "moveThread" | "deleteThread" | "prepareMessageEdit" | "revert"
        | "setPermissionMode" | "forgetPermission"
        | "codexCompact" | "codexClear" | "goalSet" | "goalGet" | "goalClear" | "requestReview"
        | "kernelStop" | "kernelCommand" => {
            request.get("threadId")
        }
        _ => None,
    };
    id.and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

/// Ce qu'une image collée peut peser, codée dans son message : une capture
/// plein écran d'image satellite dépasse vite dix mégaoctets.
const IMAGE_MAX: usize = 64 << 20;
/// Ce que tout autre message peut peser.
const REQUEST_MAX: usize = 8 << 20;
/// La plus lourde trame lue : assez pour refuser en mots une image trop lourde.
/// WebKit envoie un message entier en une seule trame.
pub(crate) const FRAME_MAX: usize = 96 << 20;

/// La raison d'un refus, si ce message pèse plus que permis.
pub(crate) fn too_large(kind: &str, bytes: usize) -> Option<String> {
    let max = if kind == "saveImage" { IMAGE_MAX } else { REQUEST_MAX };
    let mega = |bytes: usize| bytes.div_ceil(1 << 20);
    (bytes > max).then(|| match kind {
        // Le codage en texte ajoute un tiers au poids de l'image.
        "saveImage" => format!("Cette image pèse {} Mo, la limite est de {} Mo.", mega(bytes / 4 * 3), mega(max / 4 * 3)),
        _ => format!("Ce message pèse {} Mo, la limite est de {} Mo. Joins plutôt un fichier.", mega(bytes), mega(max)),
    })
}

pub(crate) struct Budget {
    pub reads: Arc<Semaphore>,
    pub controls: Arc<Semaphore>,
    pub ordered: Arc<Semaphore>,
    pub bytes: Arc<Semaphore>,
    fast_reads: Arc<Semaphore>,
    histories: Arc<Semaphore>,
    read_workers: Arc<Semaphore>,
    history_workers: Arc<Semaphore>,
    history_bytes: Arc<Semaphore>,
    terminals: Arc<Semaphore>,
    control_bytes: Arc<Semaphore>,
    read_bytes: Arc<Semaphore>,
    fast_bytes: Arc<Semaphore>,
    terminal_bytes: Arc<Semaphore>,
    corpus: Arc<Semaphore>,
    corpus_bytes: Arc<Semaphore>,
    corpus_order: Mutex<Order>,
    order: Mutex<Order>,
    admission: Mutex<()>,
    history_revision: AtomicU64,
    control_order: Mutex<Order>,
    sends: Mutex<HashMap<String, Vec<Weak<AtomicBool>>>>,
}
impl Default for Budget {
    fn default() -> Self {
        Self {
            reads: Arc::new(Semaphore::new(64)),
            controls: Arc::new(Semaphore::new(16)),
            ordered: Arc::new(Semaphore::new(64)),
            // Deux images de la taille permise, ou une image et les messages.
            bytes: Arc::new(Semaphore::new(2 * IMAGE_MAX / 1024)),
            fast_reads: Arc::new(Semaphore::new(16)),
            histories: Arc::new(Semaphore::new(16)),
            read_workers: Arc::new(Semaphore::new(8)),
            history_workers: Arc::new(Semaphore::new(8)),
            history_bytes: Arc::new(Semaphore::new(1024)),
            terminals: Arc::new(Semaphore::new(16)),
            control_bytes: Arc::new(Semaphore::new(1024)),
            read_bytes: Arc::new(Semaphore::new(16 * 1024)),
            fast_bytes: Arc::new(Semaphore::new(1024)),
            terminal_bytes: Arc::new(Semaphore::new(1024)),
            corpus: Arc::new(Semaphore::new(16)),
            corpus_bytes: Arc::new(Semaphore::new(16 * 1024)),
            corpus_order: Mutex::new(Order::default()),
            order: Mutex::new(Order::default()),
            admission: Mutex::new(()),
            history_revision: AtomicU64::new(0),
            control_order: Mutex::new(Order::default()),
            sends: Mutex::new(HashMap::new()),
        }
    }
}
impl Budget {
    pub fn admit(
        &self,
        class: Class,
        bytes: usize,
    ) -> Option<(OwnedSemaphorePermit, OwnedSemaphorePermit)> {
        let semaphore = match class {
            Class::Read => &self.reads,
            Class::FastRead => &self.fast_reads,
            Class::History => &self.histories,
            Class::Control => &self.controls,
            Class::Terminal => &self.terminals,
            Class::Ordered => &self.ordered,
            Class::Corpus => &self.corpus,
        };
        let slot = semaphore.clone().try_acquire_owned().ok()?;
        let memory_budget = match class {
            Class::Control => &self.control_bytes,
            Class::Terminal => &self.terminal_bytes,
            Class::Read => &self.read_bytes,
            Class::FastRead => &self.fast_bytes,
            Class::History => &self.history_bytes,
            Class::Ordered => &self.bytes,
            Class::Corpus => &self.corpus_bytes,
        };
        let units = u32::try_from(bytes.div_ceil(1024).max(1)).ok()?;
        let memory = memory_budget.clone().try_acquire_many_owned(units).ok()?;
        Some((slot, memory))
    }
    pub fn prepare(
        self: &Arc<Self>,
        request: &Value,
        class: Class,
    ) -> (Option<Reservation>, Option<PendingSend>) {
        // One linearization point across sockets: no Stop can slip between
        // reserving a send's order and registering its cancellation token.
        let _admission = self.admission.lock().unwrap();
        let kind = request["type"].as_str().unwrap_or("");
        let order = if kind == "interrupt" {
            let id = request["threadId"].as_str().unwrap_or("");
            // Un Stop qui vise un tour ne touche pas aux messages reçus
            // depuis : ils attendent seulement qu'il soit traité.
            if crate::send::tour_vise(request).is_none() {
                self.cancel_sends(id);
            }
            Some(self.reserve_interrupt(id))
        } else if class == Class::Corpus {
            // Independent of chat barriers; accepted imports remain durable.
            Some(Self::reserve(&self.corpus_order, None))
        } else if class == Class::Terminal {
            Some(self.reserve_control(request["termId"].as_str().unwrap_or("")))
        } else {
            (class == Class::Ordered).then(|| self.reserve_order(lane(request).as_deref()))
        };
        (order, self.register_send(request))
    }
    pub fn reserve_order(&self, lane: Option<&str>) -> Reservation {
        Self::reserve(&self.order, lane)
    }
    pub fn reserve_control(&self, key: &str) -> Reservation {
        Self::reserve(&self.control_order, Some(key))
    }
    fn reserve(order: &Mutex<Order>, lane: Option<&str>) -> Reservation {
        let mut order = order.lock().unwrap();
        order.prune();
        let mut dependencies = order.global.iter().cloned().collect::<Vec<_>>();
        let (complete, tail) = watch::channel(false);
        if let Some(id) = lane {
            if let Some(previous) = order.lanes.insert(id.into(), vec![tail]) {
                dependencies.extend(previous);
            }
        } else {
            dependencies.extend(order.lanes.drain().flat_map(|(_, tails)| tails));
            order.global = Some(tail);
        }
        Reservation {
            dependencies,
            _complete: complete,
        }
    }
    pub fn reserve_interrupt(&self, id: &str) -> Reservation {
        let (complete, tail) = watch::channel(false);
        // Stop runs immediately; later sends await both the prior send and Stop.
        let mut order = self.order.lock().unwrap();
        order.prune();
        order.lanes.entry(id.into()).or_default().push(tail);
        Reservation {
            dependencies: Vec::new(),
            _complete: complete,
        }
    }
    pub fn register_send(self: &Arc<Self>, request: &Value) -> Option<PendingSend> {
        if request["type"] != "send" {
            return None;
        }
        let id = request["threadId"].as_str()?.to_string();
        let cancelled = Arc::new(AtomicBool::new(false));
        self.sends
            .lock()
            .unwrap()
            .entry(id.clone())
            .or_default()
            .push(Arc::downgrade(&cancelled));
        Some(PendingSend {
            id,
            cancelled,
            budget: self.clone(),
        })
    }
    pub fn cancel_sends(&self, id: &str) {
        if let Some(sends) = self.sends.lock().unwrap().get(id) {
            for flag in sends.iter().filter_map(Weak::upgrade) {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }
}

#[derive(Default)]
struct Order {
    global: Option<watch::Receiver<bool>>,
    lanes: HashMap<String, Vec<watch::Receiver<bool>>>,
}
impl Order {
    fn prune(&mut self) {
        self.lanes.retain(|_, tails| {
            tails.retain(|tail| tail.has_changed().is_ok());
            !tails.is_empty()
        });
    }
}
pub(crate) struct Reservation {
    dependencies: Vec<watch::Receiver<bool>>,
    _complete: watch::Sender<bool>,
}
impl Reservation {
    async fn wait(&mut self) {
        for previous in &mut self.dependencies {
            let _ = previous.changed().await;
        }
    }
}

pub(crate) struct PendingSend {
    id: String,
    pub cancelled: Arc<AtomicBool>,
    budget: Arc<Budget>,
}
impl Drop for PendingSend {
    fn drop(&mut self) {
        let mut sends = self.budget.sends.lock().unwrap();
        if let Some(flags) = sends.get_mut(&self.id) {
            flags.retain(|weak| {
                weak.upgrade()
                    .is_some_and(|flag| !Arc::ptr_eq(&flag, &self.cancelled))
            });
            if flags.is_empty() {
                sends.remove(&self.id);
            }
        }
    }
}

tokio::task_local! { static SEND_CANCELLED: Arc<AtomicBool>; static WORK_CLASS: Class; static INTERRUPT_ADMITTED: bool; }
pub(crate) fn interruption_admitted() -> bool {
    INTERRUPT_ADMITTED.try_with(|v| *v).unwrap_or(false)
}
pub(crate) fn send_cancel_flag() -> Arc<AtomicBool> {
    SEND_CANCELLED
        .try_with(Arc::clone)
        .unwrap_or_else(|_| Arc::new(AtomicBool::new(false)))
}

pub(crate) fn failure(request: &Value, code: &str, message: &str) -> String {
    let mut error = json!({"type":"error", "code":code, "message":message,
        "requestType":request["type"], "requestId":request["requestId"],
        "threadId":request.get("threadId").or_else(|| request.pointer("/thread/id")),
        "clientMessageId":request["clientMessageId"], "projectRoot":request["projectRoot"],
        "retryable": code == "REQUEST_BUSY"});
    if request["type"] == "getAgentHistory" {
        error["threadId"] = request["parentThreadId"].clone();
        error["agentThreadId"] = request["agentThreadId"].clone();
    }
    if request["type"] == "listCodexApps" {
        error["type"] = json!("codexApps");
        error["data"] = json!([]);
        error["error"] = json!(message);
    }
    if request["type"] == "listPlugins" {
        error["type"] = json!("plugins");
        error["plugins"] = json!([]);
        error["error"] = json!(message);
    }
    if request["type"] == "projectCards" {
        error["type"] = json!("projectCards");
        error["cards"] = json!([]);
        error["error"] = json!(message);
    }
    if request["type"] == "projectFolderCatalog" {
        error["type"] = json!("projectFolderCatalog");
        error["sources"] = json!([]);
        error["error"] = json!(message);
    }
    // Un refus libère le bouton qui attend.
    if request["type"] == "gitSync" {
        error["type"] = json!("gitSyncState");
        error["action"] = request["action"].clone();
    }
    if request["type"] == "github" {
        error["type"] = json!("github");
        error["event"] = json!(match request["action"].as_str().unwrap_or("") {
            "link" => "linkFailed",
            "clone" => "cloned",
            "repos" => "repos",
            _ => "status",
        });
        error["error"] = json!({"code":"server","detail":message});
    }
    // Keep the response envelopes expected by component-level loading states.
    let response_type = match request["type"].as_str().unwrap_or("") {
        "gitDiff" | "gitStatus" | "gitLog" | "gitCommitDetails" | "gitCommitFileDiff" => {
            request["type"].as_str()
        }
        "kbGbrainPage" => Some("gbrainPage"),
        "kbRagdocPage" => Some("ragdocPage"),
        "ragdocSearch" => Some("ragdocResults"),
        "articleReview" | "ragdocStatus" | "ragdocZotero" => request["type"].as_str(),
        "gbrainSearch" => Some("gbrainResults"),
        "generateCommitMsg" => Some("commitMsg"),
        "reformulerConsigne" => Some("consigneReformulee"),
        "memoryList" => Some("memories"),
        "memorySave" => Some("memorySaved"),
        "memoryDelete" => Some("memoryDeleted"),
        "memoryClaudeSciencePreview" => Some("memoryClaudeScience"),
        "memoryClaudeScienceImport" => Some("memoryImported"),
        "narvalListDirectory" => Some("narvalDirectory"),
        "narvalInspectJob" => Some("narvalJobDetail"),
        "narvalReadText" => Some("narvalText"),
        "narvalStatus" | "narvalSnapshot" | "narvalRunFiles" | "computeSnapshot" => {
            request["type"].as_str()
        }
        "computeReadLog" => Some("computeLog"),
        "kernelCells" => Some("kernelCells"),
        "kernelCommand" => Some("kernelCommand"),
        "notebookCommand" | "notebookInterrupt" => Some("notebookCommand"),
        "projectHistory" | "projectHistoryDiff" | "projectHistoryCompare" => request["type"].as_str(),
        "projectHistoryRestore" => Some("projectHistoryRestored"),
        "projectHistorySaveVersion" => Some("projectHistoryVersionSaved"),
        "projectHistoryDeleteVersion" => Some("projectHistoryVersionDeleted"),
        "projectResults" | "projectResultDetail" => request["type"].as_str(),
        "projectResultStar" => Some("projectResultStarred"),
        _ => None,
    };
    if let Some(kind) = response_type {
        error["type"] = json!(kind);
        error["error"] = if kind.starts_with("narval") || kind.starts_with("compute") {
            json!({"code":code,"message":message})
        } else {
            json!(message)
        };
        for key in ["path", "scope", "baseSha", "slug", "query", "sha"] {
            error[key] = request[key].clone();
        }
        if kind == "gitDiff" {
            error["diff"] = json!("");
        }
        if kind == "gitLog" {
            error["commits"] = json!([]);
            error["hasMore"] = json!(false);
        }
        if kind == "gbrainPage" || kind == "ragdocPage" {
            error["markdown"] = json!("");
        }
        if kind == "gbrainResults" || kind == "ragdocResults" {
            error["results"] = json!([]);
        }
    }
    error.to_string()
}

pub(crate) struct Work {
    pub request: Value,
    pub text: String,
    pub class: Class,
    pub order: Option<Reservation>,
    pub permits: (OwnedSemaphorePermit, OwnedSemaphorePermit),
    pub send: Option<PendingSend>,
    pub execution_slots: Option<Arc<Semaphore>>,
}

/// Synchronous route work runs off Tokio's network workers. On cancellation a
/// stuck OS call retains the global permit, so reconnects cannot spawn replacements.
pub(crate) async fn execute<F, Fut>(
    work: Work,
    state: AppState,
    route: F,
    mut disconnected: watch::Receiver<bool>,
    deadline: Duration,
) -> Vec<String>
where
    F: Fn(AppState, String) -> Fut + Send + 'static,
    Fut: Future<Output = Vec<String>> + Send + 'static,
{
    let request = work.request.clone();
    let class = work.class;
    // Admission bounds pending memory; execution bounds actual work. A normal
    // startup burst waits here without occupying a network or blocking worker.
    let queued_at = tokio::time::Instant::now();
    let execution = if let Some(local) = &work.execution_slots {
        let global = if class == Class::History {
            state.ws_budget().history_workers.clone()
        } else {
            state.ws_budget().read_workers.clone()
        };
        let acquire = async {
            let local = local.clone().acquire_owned().await.unwrap();
            let global = global.acquire_owned().await.unwrap();
            (local, global)
        };
        tokio::select! {
            permits = acquire => Some(permits),
            _ = tokio::time::sleep(deadline) => return vec![failure(&request, "REQUEST_TIMEOUT", "La lecture n'a pas pu démarrer dans le délai prévu. Réessaie.")],
            _ = disconnected.wait_for(|value| *value) => return Vec::new(),
        }
    } else {
        None
    };
    let deadline = deadline.saturating_sub(queued_at.elapsed());
    let context = request.clone();
    let history_budget = state.ws_budget().clone();
    let history_epoch = state.threads_epoch().to_string();
    let history_revision = history_budget.history_revision.load(Ordering::SeqCst);
    let runtime = tokio::runtime::Handle::current();
    let (cancel, mut cancelled) = watch::channel(false);
    let mut job = tokio::task::spawn_blocking(move || {
        let _permits = work.permits;
        let _execution = execution;
        runtime.block_on(async move {
            let run = async move {
                // Reservations are taken synchronously on receipt, before task scheduling.
                let mut _order = work.order;
                if let Some(order) = &mut _order {
                    order.wait().await;
                }
                let _pending_send = work.send;
                let replies = if let Some(send) = &_pending_send {
                    if send.cancelled.load(Ordering::SeqCst) {
                        vec![failure(&work.request, "REQUEST_CANCELLED", "Envoi annulé avant son démarrage.")]
                    } else {
                        SEND_CANCELLED.scope(send.cancelled.clone(), route(state, work.text)).await
                    }
                } else { route(state, work.text).await };
                // Allocate the version before releasing the action's reservation.
                let revision = if class == Class::Ordered {
                    history_budget.history_revision.fetch_add(1, Ordering::SeqCst) + 1
                } else { history_revision };
                (replies, revision)
            };
            tokio::select! {
                (result, revision) = INTERRUPT_ADMITTED.scope(context["type"] == "interrupt", WORK_CLASS.scope(class, run)) => {
                    result.into_iter().map(|text| {
                    let Ok(mut reply) = serde_json::from_str::<Value>(&text) else { return text; };
                    if reply["type"] == "history" || reply["type"] == "reverted" {
                        reply["historyRevision"] = json!(revision);
                        reply["historyEpoch"] = json!(history_epoch);
                    }
                    if reply["type"] == "error" {
                        if let Some(object) = reply.as_object_mut() {
                            for key in ["requestType", "requestId", "threadId", "clientMessageId"] {
                                if !object.contains_key(key) { object.insert(key.into(), if key == "requestType" { context["type"].clone() } else { context[key].clone() }); }
                            }
                        }
                    }
                    reply.to_string()
                }).collect()
                },
                _ = cancelled.wait_for(|value| *value) => Vec::new(),
            }
        })
    });
    if matches!(
        class,
        Class::Ordered | Class::Control | Class::Terminal | Class::Corpus
    ) {
        let _keep_cancel_sender = cancel;
        // Accepted mutations keep their ownership across disconnects. Never
        // drop half of an edit or silently replay an accepted send.
        return job.await.unwrap_or_else(|_| {
            vec![failure(
                &request,
                "REQUEST_FAILED",
                "La requête a échoué pendant son exécution.",
            )]
        });
    }
    tokio::select! {
        result = &mut job => result.unwrap_or_else(|_| vec![failure(&request, "REQUEST_FAILED", "La requête a échoué pendant son exécution.")]),
        _ = tokio::time::sleep(deadline) => {
            let _ = cancel.send(true);
            vec![failure(&request, "REQUEST_TIMEOUT", "La requête a dépassé son délai. Réessaie dans quelques secondes.")]
        }
        _ = disconnected.wait_for(|value| *value), if matches!(class, Class::Read | Class::FastRead | Class::History) => {
            let _ = cancel.send(true);
            Vec::new()
        }
    }
}

/// Nested disk/SSH workers keep their permits even if their awaiting RPC expires.
pub(crate) async fn blocking<F, T>(work: F) -> Result<T, tokio::task::JoinError>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    static READS: Semaphore = Semaphore::const_new(8);
    static HISTORIES: Semaphore = Semaphore::const_new(8);
    static ACTIONS: Semaphore = Semaphore::const_new(8);
    let workers = if WORK_CLASS
        .try_with(|class| *class == Class::History)
        .unwrap_or(false)
    {
        &HISTORIES
    } else if WORK_CLASS
        .try_with(|class| matches!(class, Class::Read | Class::FastRead | Class::History))
        .unwrap_or(false)
    {
        &READS
    } else {
        &ACTIONS
    };
    let permit = workers.acquire().await.expect("static semaphore");
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        work()
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn agent_history_failure_identifies_both_threads() {
        let request = json!({"type":"getAgentHistory", "requestId":"agent-2",
            "parentThreadId":"parent", "agentThreadId":"child"});
        let response: Value =
            serde_json::from_str(&failure(&request, "REQUEST_BUSY", "busy")).unwrap();
        assert_eq!(response["requestId"], "agent-2");
        assert_eq!(response["threadId"], "parent");
        assert_eq!(response["agentThreadId"], "child");
    }

    #[test]
    fn audited_route_inventory_cannot_gain_an_implicit_global_barrier() {
        let ordered = [
            "send",
            "renameThread",
            "moveThread",
            "deleteThread",
            "createAutomation",
            "updateAutomation",
            "deleteAutomation",
            "runAutomationNow",
            "addHighlight",
            "removeHighlight",
            "saveSettings",
            "saveIntegrations",
            "upsertThread",
            "computeForgetRun",
            "clearPasted",
            "saveImage",
            "github",
            "kbAdd",
            "kbCollection",
            "kbTag",
            "kbArchive",
            "kbRemove",
            "kbPromote",
            "kbPromotePage",
            "generateImage",
            "saveApiProvider",
            "deleteApiProvider",
            "gitCreateBranchAt",
            "gitRestoreFileFromCommit",
            "gitRevertCommit",
            "gitUndoCommit",
            "gitResetToCommit",
            "gitFetch",
            "gitSwitchBranch",
            "gitCreateBranch",
            "gitDeleteBranch",
            "gitMergeBranch",
            "gitStage",
            "gitUnstage",
            "gitRevertFile",
            "gitCommit",
            "gitPush",
            "gitPull",
            "gitIgnore",
            "gitUndoLastTurn",
            "zoteroFav",
            "zoteroMark",
            "zoteroFollow",
            "zoteroPdfs",
            "zoteroFile",
            "zoteroAddPdf",
            "exportThread",
            "savePlan",
            "exportPlan",
            "importSession",
            "forkThread",
            "prepareMessageEdit",
            "createLinkedThread",
            "mentionAgent",
            "setLinkedThreadPaused",
            "unlinkThread",
            "revert",
            "retitleAll",
            "requestReview",
            "quickAsk",
            "codexCompact",
            "codexClear",
            "goalSet",
            "goalGet",
            "goalClear",
            "setPermissionMode",
            "forgetPermission",
            "kernelStop",
            "kernelCommand",
            "pinPassage",
            "unpinPassage",
            "memorySave",
            "memoryDelete",
            "createProject",
            "createExampleProject",
            "projectHistoryRestore",
            "projectHistorySaveVersion",
            "projectHistoryDeleteVersion",
        ];
        for kind in crate::ws_router::ALL_MESSAGE_TYPES {
            if *kind == "ping" {
                continue;
            }
            assert_eq!(
                classify(kind) == Class::Ordered,
                ordered.contains(kind),
                "classify new route explicitly: {kind}"
            );
        }
        assert_eq!(classify("futureUnknownMutation"), Class::Ordered);
    }
    #[test]
    fn route_inventory_matches_every_top_level_match_arm() {
        use std::collections::BTreeSet;
        let source = include_str!("ws_router.rs");
        let arms = source.split_once("let mut out = match msg_type {").unwrap().1
            .split_once("other =>").unwrap().0;
        let routed: BTreeSet<_> = arms.lines()
            .filter_map(|line| line.strip_prefix("        "))
            .map(|line| line.strip_prefix("| ").unwrap_or(line))
            .filter(|line| line.starts_with('"'))
            .flat_map(|line| line.split("=>").next().unwrap().split('|'))
            .map(|name| name.trim().trim_matches('"'))
            .collect();
        let declared: BTreeSet<_> = crate::ws_router::ALL_MESSAGE_TYPES.iter().copied().collect();
        assert_eq!(declared.len(), crate::ws_router::ALL_MESSAGE_TYPES.len());
        assert_eq!(routed, declared);
    }

    #[tokio::test]
    async fn ragdoc_ingestion_does_not_block_chat_through_global_barriers() {
        let budget = Arc::new(Budget::default());
        for kind in [
            "articleImport",
            "articleImportDoi",
            "articleWrite",
            "kbRagdocPromote",
        ] {
            assert_eq!(classify(kind), Class::Corpus);
        }
        assert_eq!(classify("articleDraft"), Class::Read);
        let (import, _) = budget.prepare(&json!({"type":"articleImport"}), Class::Corpus);
        let (mut next_import, _) = budget.prepare(&json!({"type":"articleWrite"}), Class::Corpus);
        let (mut pin, _) = budget.prepare(&json!({"type":"pinPassage"}), Class::Ordered);
        let (mut send, _) =
            budget.prepare(&json!({"type":"send","threadId":"chat"}), Class::Ordered);
        tokio::time::timeout(Duration::from_millis(100), pin.as_mut().unwrap().wait())
            .await
            .unwrap();
        drop(pin);
        tokio::time::timeout(Duration::from_millis(100), send.as_mut().unwrap().wait())
            .await
            .unwrap();
        assert!(tokio::time::timeout(
            Duration::from_millis(10),
            next_import.as_mut().unwrap().wait()
        )
        .await
        .is_err());
        drop(import);
        tokio::time::timeout(
            Duration::from_millis(100),
            next_import.as_mut().unwrap().wait(),
        )
        .await
        .unwrap();
        let _full = budget.admit(Class::Corpus, 16 * 1024 * 1024).unwrap();
        assert!(budget.admit(Class::Corpus, 1).is_none());
        assert!(budget.admit(Class::Ordered, 1024).is_some());
    }

    #[test]
    fn read_memory_saturation_cannot_consume_control_or_send_capacity() {
        let budget = Budget::default();
        let _a = budget.admit(Class::Read, 8 * 1024 * 1024).unwrap();
        let _b = budget.admit(Class::Read, 8 * 1024 * 1024).unwrap();
        assert!(budget.admit(Class::Read, 1).is_none());
        assert!(budget.admit(Class::Control, 1024).is_some());
        assert!(budget.admit(Class::Terminal, 1024).is_some());
        assert!(budget.admit(Class::FastRead, 1024).is_some());
        assert!(budget.admit(Class::Ordered, 1024).is_some());
    }
    #[test]
    fn a_stop_aimed_at_a_turn_spares_the_messages_received_since() {
        let budget = Arc::new(Budget::default());
        let send = json!({"type":"send", "threadId":"fil"});
        let (_order, pending) = budget.prepare(&send, Class::Ordered);
        let pending = pending.unwrap();
        let aimed = json!({"type":"interrupt", "threadId":"fil", "turnId":"tour"});
        budget.prepare(&aimed, Class::Control);
        assert!(!pending.cancelled.load(Ordering::SeqCst));
        budget.prepare(&json!({"type":"interrupt", "threadId":"fil"}), Class::Control);
        assert!(pending.cancelled.load(Ordering::SeqCst));
    }
    #[test]
    fn completed_interrupts_do_not_accumulate_without_intervening_sends() {
        let budget = Arc::new(Budget::default());
        for index in 0..1000 {
            let request = json!({"type":"interrupt", "threadId":format!("thread-{index}")});
            let reservation = budget.prepare(&request, Class::Control);
            drop(reservation);
            assert!(budget.order.lock().unwrap().lanes.len() <= 1);
        }
    }
}
