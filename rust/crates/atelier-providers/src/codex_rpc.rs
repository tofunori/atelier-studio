//! Shared Codex `app-server` JSON-RPC client (one process, many threads).
//! Each process owns its pending requests and handlers. A late response or
//! cleanup from an old process can never touch its replacement.

use crate::agent_groups;
use crate::codex_parse::{automatic_approval_response, build_approval_response_with_scope};
use crate::failure_text::{exited, no_reply, not_started, LastWords};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, watch, Mutex};

/// Suit une session. Faux si la notification n'est pas à lui.
pub type NotifHandler = Arc<dyn Fn(&str, &Value) -> bool + Send + Sync>;
/// Notifications gardées pour un tour que personne ne suit encore. Au-delà, le
/// texte au fil de l'eau se perd : Codex le redit entier à la fin.
const GARDEES: usize = 4096;
pub type ServerRequestHandler =
    Arc<dyn Fn(String, Value) -> Pin<Box<dyn Future<Output = Value> + Send>> + Send + Sync>;

#[derive(Default)]
struct ConnectionState {
    opened_threads: HashSet<String>,
    pending: HashMap<u64, oneshot::Sender<Result<Value, String>>>,
    goal_requests: HashMap<u64, (String, String)>,
    handlers: HashMap<String, NotifHandler>,
    request_handlers: HashMap<String, ServerRequestHandler>,
    /// Sessions dont la réponse est en « Accès complet » : tout y est accordé.
    full_access: HashSet<String>,
    /// Sessions où Codex a commencé un tour de lui-même (un objectif, une
    /// compaction), et ce qu'il y a dit depuis, jusqu'à ce qu'on le suive.
    seuls: HashMap<String, Vec<(String, Value)>>,
    /// Dernier tour natif de chaque session.
    tours: HashMap<String, TourNatif>,
    /// Modifications en cours, par item : leur session et leurs fichiers.
    modifications: HashMap<String, (String, Value)>,
    /// Commandes en cours des réponses ouvertes, par item : leur session et
    /// leur processus. Ce qu'une réponse finie a laissé tourner n'y est plus.
    commandes: HashMap<String, (String, String)>,
}

struct TourNatif {
    id: String,
    tourne: bool,
    /// Session de la réponse qui a lancé ce tour, pour un sous-agent.
    racine: Option<String>,
}

impl ConnectionState {
    fn grant_all(&mut self, session: &str, full: bool) {
        if full {
            self.full_access.insert(session.to_string());
        } else {
            self.full_access.remove(session);
        }
    }

    /// Retient qui travaille pour qui, sur quels fichiers, et avec quelles
    /// commandes.
    fn noter(&mut self, session: &str, method: &str, params: &Value) {
        let (tour, item) = (&params["turn"], &params["item"]);
        let id = |value: &Value| value["id"].as_str().unwrap_or_default().to_string();
        match (method, item["type"].as_str()) {
            ("turn/started", _) => {
                let racine = tour["rootTurnId"].as_str().and_then(|racine| {
                    self.tours.iter().find(|(autre, tour)| autre.as_str() != session && tour.id == racine)
                });
                let racine = racine.map(|(session, _)| session.clone());
                self.tours.insert(session.to_string(), TourNatif { id: id(tour), tourne: true, racine });
            }
            ("turn/completed", _) => {
                if let Some(tour) = self.tours.get_mut(session) {
                    tour.tourne = false;
                }
                self.modifications.retain(|_, (de, _)| de != session);
            }
            ("item/started", Some("fileChange")) => {
                self.modifications.insert(id(item), (session.to_string(), item["changes"].clone()));
            }
            ("item/completed", Some("fileChange")) => {
                self.modifications.remove(&id(item));
            }
            ("item/started", Some("commandExecution")) => {
                if let Some(processus) = item["processId"].as_str() {
                    self.commandes.insert(id(item), (session.to_string(), processus.to_string()));
                }
            }
            ("item/completed", Some("commandExecution")) => {
                self.commandes.remove(&id(item));
            }
            _ => {}
        }
    }

    /// La réponse pour laquelle un sous-agent travaille.
    fn racine(&self, session: &str) -> Option<&str> {
        self.tours.get(session)?.racine.as_deref()
    }

    /// Oublie les commandes d'une réponse et de ses sous-agents, et les rend.
    fn prendre_commandes(&mut self, reponse: &str) -> Vec<(String, String)> {
        let (siennes, autres) = std::mem::take(&mut self.commandes)
            .into_iter()
            .partition(|(_, (session, _))| session == reponse || self.racine(session) == Some(reponse));
        self.commandes = autres;
        siennes.into_values().collect()
    }

    /// De quoi arrêter ce qu'une réponse a lancé.
    fn arrets(&mut self, reponse: &str) -> Vec<(&'static str, Value)> {
        let mut arrets = Vec::new();
        for (session, tour) in &mut self.tours {
            if tour.racine.as_deref() == Some(reponse) && std::mem::take(&mut tour.tourne) {
                arrets.push(("turn/interrupt", json!({"threadId": session, "turnId": tour.id})));
            }
        }
        arrets.extend(self.prendre_commandes(reponse).into_iter().map(|(session, processus)| {
            ("thread/backgroundTerminals/terminate", json!({"threadId": session, "processId": processus}))
        }));
        arrets
    }

    /// Une demande ne dit ni quels fichiers elle modifie, ni qu'elle vient d'un
    /// sous-agent.
    fn completer(&self, session: &str, params: &mut Value) {
        let Some(params) = params.as_object_mut() else { return };
        let item = params.get("itemId").and_then(Value::as_str);
        if let Some((_, changes)) = item.and_then(|item| self.modifications.get(item)) {
            params.insert("changes".into(), changes.clone());
        }
        if self.racine(session).is_some() {
            params.insert("subAgent".into(), json!(true));
        }
    }

    /// Garde ce que personne ne suit. Vrai si un tour vient de commencer.
    fn garder(&mut self, session: &str, method: &str, params: &Value) -> bool {
        let commence = method == "turn/started" && !self.seuls.contains_key(session);
        if commence {
            self.seuls.insert(session.to_string(), Vec::new());
        }
        if let Some(recu) = self.seuls.get_mut(session) {
            if recu.len() < GARDEES || !method.to_ascii_lowercase().ends_with("delta") {
                recu.push((method.to_string(), params.clone()));
            }
        }
        commence
    }
}

struct Connection {
    child: Mutex<Child>,
    /// Fermée, elle dit à l'app-server de finir.
    stdin: Mutex<Option<ChildStdin>>,
    state: StdMutex<ConnectionState>,
    observer: Arc<StdMutex<Option<NotifHandler>>>,
    ready: AtomicBool,
    /// Fermée, elle dit pourquoi à qui s'en sert encore.
    closed: watch::Sender<Option<String>>,
    next_id: AtomicU64,
}

/// Fermée par Atelier, et non par Codex.
const COUPEE: &str = "La connexion à Codex s'est coupée.";

impl Connection {
    fn is_closed(&self) -> bool {
        self.closed.borrow().is_some()
    }

    fn why_closed(&self) -> String {
        self.closed.borrow().clone().unwrap_or_else(|| COUPEE.into())
    }

    fn fail(&self, message: &str) {
        let closes = self.closed.send_if_modified(|closed| {
            let closes = closed.is_none();
            closed.get_or_insert_with(|| message.to_string());
            closes
        });
        if !closes {
            return;
        }
        self.ready.store(false, Ordering::SeqCst);
        let state = std::mem::take(&mut *self.state.lock().unwrap());
        for (_, pending) in state.pending {
            let _ = pending.send(Err(message.to_string()));
        }
        // User callbacks run outside protocol locks.
        for (_, handler) in state.handlers {
            handler(
                "turn/completed",
                &json!({"__transportFailure":true,"turn":{"status":"failed","error":{"message":message}}}),
            );
        }
    }

    /// Codex n'écrit plus : il est sorti, ou sur le point de l'être.
    async fn ended(&self, words: &LastWords) -> String {
        let status = tokio::time::timeout(Duration::from_millis(500), async {
            self.child.lock().await.wait().await.ok()
        })
        .await;
        exited("Codex", status.ok().flatten(), &words.read().await)
    }

    async fn stop(&self, reason: &str) {
        self.fail(reason);
        let mut child = self.child.lock().await;
        // Son entrée fermée, l'app-server arrête ses commandes puis sort. Un
        // signal, lui, le tue net et les laisse tourner seules.
        let _ = tokio::time::timeout(agent_groups::DELAI, async {
            self.stdin.lock().await.take();
            child.wait().await
        })
        .await;
        agent_groups::terminate(&mut child).await;
    }

    fn stop_in_background(self: &Arc<Self>, reason: &str) {
        self.fail(reason);
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            let connection = Arc::clone(self);
            runtime.spawn(async move {
                connection.stop(COUPEE).await;
            });
        }
    }

    async fn write(self: &Arc<Self>, message: &Value) -> Result<(), String> {
        let mut bytes = serde_json::to_vec(message).map_err(|e| e.to_string())?;
        bytes.push(b'\n');
        let mut stdin = self.stdin.lock().await;
        let Some(stdin) = stdin.as_mut().filter(|_| !self.is_closed()) else {
            return Err(self.why_closed());
        };
        // Cancelling a partial JSONL write makes the pipe unusable. A request
        // cancelled while merely waiting for the writer does not close it.
        let mut write = IncompleteWrite {
            connection: Arc::clone(self),
            complete: false,
        };
        if stdin.write_all(&bytes).await.is_err() {
            // Il est mort. Qui lit sa sortie le voit aussi, et dira comment.
            let mut closed = self.closed.subscribe();
            let _ = tokio::time::timeout(Duration::from_secs(1), closed.wait_for(Option::is_some)).await;
            return Err(self.why_closed());
        }
        write.complete = true;
        Ok(())
    }

    async fn request(self: &Arc<Self>, method: &str, params: Value) -> Result<Value, String> {
        // Un ancien Codex ne connaît pas les accords détaillés. Tout refuser est
        // ce qu'il a de plus proche.
        let sans_detail = params["approvalPolicy"].is_object().then(|| {
            let mut params = params.clone();
            params["approvalPolicy"] = json!("never");
            params
        });
        match (self.request_once(method, params).await, sans_detail) {
            (Err(error), Some(params)) if error.contains("granular") => self.request_once(method, params).await,
            (result, _) => result,
        }
    }

    async fn request_once(self: &Arc<Self>, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        {
            let mut state = self.state.lock().unwrap();
            if self.is_closed() {
                return Err(self.why_closed());
            }
            state.pending.insert(id, tx);
            if matches!(method, "thread/goal/get" | "thread/goal/set" | "thread/goal/clear") {
                if let Some(tid) = params.get("threadId").and_then(Value::as_str) {
                    state.goal_requests.insert(id, (method.to_string(), tid.to_string()));
                }
            }
        }
        let _pending = PendingRequest {
            connection: Arc::clone(self),
            id,
        };
        self.write(&json!({"id":id,"method":method,"params":params}))
            .await?;
        let result = rx.await.map_err(|_| self.why_closed())??;
        if matches!(method, "thread/start" | "thread/resume" | "thread/fork") {
            if let Some(id) = result.pointer("/thread/id").and_then(Value::as_str) {
                self.state.lock().unwrap().opened_threads.insert(id.to_string());
            }
        }
        Ok(result)
    }

    fn dispatch(self: &Arc<Self>, msg: Value) {
        if self.is_closed() {
            return;
        }
        if msg.get("id").is_some() && msg.get("method").is_some() {
            let id = msg.get("id").cloned().unwrap_or(Value::Null);
            let method = msg
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let mut params = msg.get("params").cloned().unwrap_or(json!({}));
            let tid = params
                .get("threadId")
                .or_else(|| params.get("conversationId"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let session = tid.to_string();
            self.state.lock().unwrap().completer(&session, &mut params);
            let connection = Arc::clone(self);
            tokio::spawn(async move {
                let mut closed = connection.closed.subscribe();
                let response = async {
                    let (full, relay) = connection.repondant(&session).await;
                    if let Some(result) = automatic_approval_response(&method, full, &params) {
                        result
                    } else if let Some(handler) = relay {
                        handler(method.clone(), params.clone()).await
                    } else {
                        build_approval_response_with_scope(&method, full, &params, "once")
                    }
                };
                let result = tokio::select! {
                    _ = closed.wait_for(Option::is_some) => return,
                    result = response => result,
                };
                // This reply belongs exclusively to the connection that asked.
                let _ = tokio::time::timeout(
                    Duration::from_secs(10),
                    connection.write(&json!({"id":id,"result":result})),
                )
                .await;
            });
        } else if let Some(id) = msg.get("id").and_then(Value::as_u64) {
            let (pending, goal_request) = {
                let mut state = self.state.lock().unwrap();
                (state.pending.remove(&id), state.goal_requests.remove(&id))
            };
            if let Some(pending) = pending {
                let result = if let Some(error) = msg.get("error").filter(|v| !v.is_null()) {
                    Err(error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("erreur app-server")
                        .to_string())
                } else {
                    Ok(msg.get("result").cloned().unwrap_or(Value::Null))
                };
                if let (Ok(value), Some((method, tid))) = (&result, goal_request) {
                    let goal = if method == "thread/goal/clear" { Value::Null }
                        else { value.get("goal").cloned().unwrap_or_else(|| value.clone()) };
                    // Une relecture ne dit rien de neuf la plupart du temps :
                    // qui l'écoute doit pouvoir la reconnaître.
                    self.observe(if goal.is_null() { "thread/goal/cleared" } else { "thread/goal/updated" },
                        &json!({"threadId":tid, "goal":goal, "relu":method == "thread/goal/get"}));
                }
                let _ = pending.send(result);
            }
        } else if let Some(method) = msg.get("method").and_then(Value::as_str) {
            let params = msg.get("params").cloned().unwrap_or(json!({}));
            let tid = params
                .get("threadId")
                .or_else(|| params.get("conversationId"))
                .or_else(|| params.pointer("/msg/conversation_id"))
                .or_else(|| params.pointer("/thread/id"))
                .and_then(Value::as_str)
                .unwrap_or("");
            self.state.lock().unwrap().noter(tid, method, &params);
            // Thread-level goals outlive the per-turn handler and its cleanup.
            if matches!(method, "thread/goal/updated" | "thread/goal/cleared") {
                self.observe(method, &params);
            }
            if tid.is_empty() && method == "codex/event/task_complete" {
                // Legacy task_complete may carry only a native turn id. Each
                // scoped handler checks that identity before accepting the hint.
                let handlers: Vec<_> = self.state.lock().unwrap().handlers.values().cloned().collect();
                for handler in handlers {
                    handler(method, &params);
                }
            } else {
                self.livrer(tid, method, &params);
            }
        }
    }

    fn observe(&self, method: &str, params: &Value) -> bool {
        let observer = self.observer.lock().unwrap().clone();
        observer.is_some_and(|observer| observer(method, params))
    }

    /// Donne une notification à qui suit la session, ou la garde. Regarder et
    /// garder sous le même verrou : une suite qui s'installe n'en manque aucune.
    fn livrer(&self, session: &str, method: &str, params: &Value) {
        let mut refus: Option<NotifHandler> = None;
        loop {
            let suivi = {
                let mut state = self.state.lock().unwrap();
                let suivi = state.handlers.get(session).cloned().filter(|handler| {
                    !refus.as_ref().is_some_and(|refus| std::ptr::addr_eq(Arc::as_ptr(refus), Arc::as_ptr(handler)))
                });
                if suivi.is_none() && !state.garder(session, method, params) {
                    return;
                }
                suivi
            };
            match suivi {
                Some(handler) if handler(method, params) => return,
                Some(handler) => refus = Some(handler),
                None => return self.annoncer(session, params),
            }
        }
    }

    /// Codex travaille seul. Oublié si personne ne le suivra : les sous-agents
    /// ont leurs propres sessions.
    fn annoncer(&self, session: &str, params: &Value) {
        if !self.observe("turn/started", params) {
            self.state.lock().unwrap().seuls.remove(session);
        }
    }

    /// Les droits de la session, et qui répond à ses demandes : pour un
    /// sous-agent, la réponse qui l'a lancé. Celles d'un tour que Codex a
    /// commencé seul attendent qu'une réponse le suive.
    async fn repondant(&self, session: &str) -> (bool, Option<ServerRequestHandler>) {
        let limite = tokio::time::Instant::now() + Duration::from_secs(60);
        loop {
            {
                let state = self.state.lock().unwrap();
                let session = state.racine(session).unwrap_or(session);
                let relay = state.request_handlers.get(session).cloned();
                if relay.is_some() || !state.seuls.contains_key(session) || tokio::time::Instant::now() >= limite {
                    return (state.full_access.contains(session), relay);
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}

/// Cleanup is synchronous, including when the caller drops/cancels its future.
struct PendingRequest {
    connection: Arc<Connection>,
    id: u64,
}
impl Drop for PendingRequest {
    fn drop(&mut self) {
        let mut state = self.connection.state.lock().unwrap();
        state.pending.remove(&self.id);
        state.goal_requests.remove(&self.id);
    }
}
struct IncompleteWrite {
    connection: Arc<Connection>,
    complete: bool,
}
impl Drop for IncompleteWrite {
    fn drop(&mut self) {
        if !self.complete {
            self.connection.stop_in_background(COUPEE);
        }
    }
}
struct Startup {
    connection: Arc<Connection>,
    complete: bool,
}
impl Drop for Startup {
    fn drop(&mut self) {
        if !self.complete {
            self.connection.stop_in_background(COUPEE);
        }
    }
}

pub struct CodexAppServer {
    inner: StdMutex<Option<Arc<Connection>>>,
    initialization: Mutex<()>,
    observer: Arc<StdMutex<Option<NotifHandler>>>,
    binary: Option<PathBuf>,
    timeout_override: Option<Duration>,
}

/// A turn cannot migrate to a replacement process without resuming its thread.
/// Its requests and cleanup therefore keep the original connection alive.
pub(crate) struct ThreadConnection {
    connection: Arc<Connection>,
    thread_id: String,
    timeout_override: Option<Duration>,
}
impl ThreadConnection {
    /// Suit la session, en commençant par ce que Codex y a déjà fait seul.
    pub fn set_handler(&self, handler: NotifHandler) {
        loop {
            let mut recu = {
                let mut state = self.connection.state.lock().unwrap();
                let recu = state.seuls.get_mut(&self.thread_id).map(std::mem::take).unwrap_or_default();
                if recu.is_empty() {
                    state.seuls.remove(&self.thread_id);
                    state.handlers.insert(self.thread_id.clone(), handler);
                    return;
                }
                recu
            };
            let pris = recu.iter().take_while(|(method, params)| handler(method, params)).count();
            let suite = recu.split_off(pris);
            if let Some((_, params)) = suite.first().cloned() {
                // La réponse a fini avant ce tour-là, qui en ouvrira une autre.
                self.connection.state.lock().unwrap().seuls
                    .entry(self.thread_id.clone()).or_default().splice(..0, suite);
                return self.connection.annoncer(&self.thread_id, &params);
            }
        }
    }
    pub fn set_request_handler(&self, handler: ServerRequestHandler) {
        self.connection
            .state
            .lock()
            .unwrap()
            .request_handlers
            .insert(self.thread_id.clone(), handler);
    }
    /// Accorde, ou non, tout ce que la réponse demande.
    pub fn grant_all(&self, full: bool) {
        self.connection.state.lock().unwrap().grant_all(&self.thread_id, full);
    }
    /// `None` : pas de réponse à temps.
    pub async fn ask(&self, method: &str, params: Value) -> Option<Result<Value, String>> {
        let deadline =
            self.timeout_override
                .unwrap_or(Duration::from_secs(if method == "turn/interrupt" {
                    10
                } else {
                    60
                }));
        tokio::time::timeout(deadline, self.connection.request(method, params)).await.ok()
    }
    pub async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        self.ask(method, params).await.unwrap_or_else(|| Err(no_reply("Codex", method)))
    }
    pub fn is_closed(&self) -> bool {
        self.connection.is_closed()
    }
    pub fn why_closed(&self) -> String {
        self.connection.why_closed()
    }
    pub async fn interrupt_turn(&self, turn_id: Option<String>) -> Result<Value, String> {
        interrupt_on_connection(&self.connection, &self.thread_id, turn_id).await
    }
    pub fn interrupt_on_drop(&self, turn_id: Option<String>) {
        let (connection, thread_id) = (Arc::clone(&self.connection), self.thread_id.clone());
        let reste = self.stop_work();
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move {
                let interruption = interrupt_on_connection(&connection, &thread_id, turn_id);
                let _ = tokio::time::timeout(Duration::from_secs(10), interruption).await;
                reste.await;
            });
        }
    }
    /// Arrête ce que la réponse a lancé. Interrompue, elle laisserait ses
    /// sous-agents et ses commandes continuer sans personne pour les voir ;
    /// Codex ne les arrête que si on le lui demande.
    pub fn stop_work(&self) -> impl Future<Output = ()> + Send + 'static {
        let connection = Arc::clone(&self.connection);
        let arrets = connection.state.lock().unwrap().arrets(&self.thread_id);
        async move {
            for (method, params) in arrets {
                let _ = tokio::time::timeout(Duration::from_secs(10), connection.request(method, params)).await;
            }
        }
    }
}
/// A cancelled turn/start may have reached Codex before either its reply or
/// turn/started. Resolve the running turn on the same connection, under the
/// caller's stop deadline, instead of abandoning that accepted request.
async fn interrupt_on_connection(
    connection: &Arc<Connection>,
    thread_id: &str,
    mut turn_id: Option<String>,
) -> Result<Value, String> {
    loop {
        if let Some(turn_id) = turn_id {
            return connection
                .request(
                    "turn/interrupt",
                    json!({"threadId":thread_id,"turnId":turn_id}),
                )
                .await;
        }
        let snapshot = connection
            .request(
                "thread/read",
                json!({"threadId":thread_id,"includeTurns":true}),
            )
            .await?;
        turn_id = snapshot
            .pointer("/thread/turns")
            .and_then(Value::as_array)
            .and_then(|turns| {
                turns
                    .iter()
                    .rev()
                    .find(|turn| turn["status"] == "inProgress")
            })
            .and_then(|turn| turn["id"].as_str())
            .map(str::to_string);
        if turn_id.is_none() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}

impl Drop for ThreadConnection {
    fn drop(&mut self) {
        let mut state = self.connection.state.lock().unwrap();
        state.handlers.remove(&self.thread_id);
        state.request_handlers.remove(&self.thread_id);
        state.grant_all(&self.thread_id, false);
        state.prendre_commandes(&self.thread_id);
    }
}

impl CodexAppServer {
    /// Session readiness belongs to this process, not to a running turn. The
    /// set is cleared with the connection, so a replacement must resume again.
    pub(crate) fn has_open_thread(&self, id: &str) -> bool {
        self.current().is_some_and(|connection| !connection.is_closed()
            && connection.state.lock().unwrap().opened_threads.contains(id))
    }

    /// Comme `ThreadConnection::grant_all`, pour une réponse déjà en cours.
    pub(crate) fn grant_all(&self, id: &str, full: bool) {
        let Some(connection) = self.current() else { return };
        let mut state = connection.state.lock().unwrap();
        // Finie, elle ne laisse aucun droit à la suivante.
        if state.handlers.contains_key(id) {
            state.grant_all(id, full);
        }
    }

    /// Codex a commencé seul un tour de cette session, que personne ne suit.
    pub(crate) fn attend(&self, id: &str) -> bool {
        self.current().is_some_and(|connection| connection.state.lock().unwrap().seuls.contains_key(id))
    }

    /// Rejoint une session ouverte, pour suivre un tour qu'on n'a pas demandé.
    pub(crate) fn rejoindre(&self, id: &str) -> Option<ThreadConnection> {
        let connection = self.current().filter(|_| self.attend(id))?;
        Some(ThreadConnection { connection, thread_id: id.to_string(), timeout_override: self.timeout_override })
    }
    pub fn new() -> Self {
        Self {
            inner: StdMutex::new(None),
            initialization: Mutex::new(()),
            observer: Arc::default(),
            binary: None,
            timeout_override: None,
        }
    }

    /// Suit les sessions hors de tout tour : leur objectif, et les tours que
    /// Codex commence seul. Pour ceux-là, faux si personne ne les suivra.
    pub fn set_observer(&self, observer: NotifHandler) {
        *self.observer.lock().unwrap() = Some(observer);
    }

    #[cfg(test)]
    pub(crate) fn for_test(binary: PathBuf, timeout: Duration) -> Self {
        let mut server = Self::new();
        server.binary = Some(binary);
        server.timeout_override = Some(timeout);
        server
    }

    #[cfg(test)]
    pub(crate) fn fail_for_test(&self) {
        self.current().unwrap().fail("simulated transport failure");
    }

    pub(crate) fn find_bin() -> Option<PathBuf> {
        if let Ok(p) = std::env::var("ATELIER_CODEX_BIN") {
            let pb = PathBuf::from(&p);
            if pb.is_file() {
                return Some(pb);
            }
        }
        if let Ok(out) = std::process::Command::new("which").arg("codex").output() {
            if out.status.success() {
                let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !p.is_empty() {
                    return Some(PathBuf::from(p));
                }
            }
        }
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            for rel in [".local/bin/codex", ".npm-global/bin/codex"] {
                let p = home.join(rel);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        None
    }

    pub(crate) fn resolve_bin() -> PathBuf {
        Self::find_bin().unwrap_or_else(|| PathBuf::from("codex"))
    }

    fn current(&self) -> Option<Arc<Connection>> {
        self.inner.lock().unwrap().clone()
    }

    pub(crate) async fn open_thread(
        &self,
        method: &str,
        params: Value,
    ) -> Result<(Value, ThreadConnection), String> {
        tokio::time::timeout(self.deadline(method), async {
            let connection = self.initialize().await?;
            let response = connection.request(method, params).await?;
            let thread_id = response
                .pointer("/thread/id")
                .and_then(Value::as_str)
                .ok_or_else(|| format!("{method} sans id"))?
                .to_string();
            Ok((
                response,
                ThreadConnection {
                    connection,
                    thread_id,
                    timeout_override: self.timeout_override,
                },
            ))
        })
        .await
        .map_err(|_| no_reply("Codex", method))?
    }

    fn deadline(&self, method: &str) -> Duration {
        self.timeout_override.unwrap_or_else(|| {
            Duration::from_secs(match method {
                "thread/start" | "thread/resume" | "thread/fork" | "turn/start" => 60,
                "turn/interrupt" => 10,
                _ => 30,
            })
        })
    }

    async fn initialize(&self) -> Result<Arc<Connection>, String> {
        let _initialization = self.initialization.lock().await;
        if let Some(connection) = self.current() {
            if connection.ready.load(Ordering::SeqCst) && !connection.is_closed() {
                return Ok(connection);
            }
            connection.stop(COUPEE).await;
        }
        let bin = self.binary.clone().unwrap_or_else(Self::resolve_bin);
        let mut cmd = Command::new(bin);
        cmd.arg("app-server")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        {
            cmd.process_group(0);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| not_started("Codex", &e))?;
        agent_groups::register(child.id());
        let stdin = child.stdin.take().ok_or("pas de stdin")?;
        let stdout = child.stdout.take().ok_or("pas de stdout")?;
        let stderr = child.stderr.take().ok_or("pas de stderr")?;
        let words = LastWords::of(stderr, |line| eprintln!("[codex] {line}"));
        let connection = Arc::new(Connection {
            child: Mutex::new(child),
            stdin: Mutex::new(Some(stdin)),
            state: StdMutex::default(),
            observer: self.observer.clone(),
            ready: AtomicBool::new(false),
            closed: watch::channel(None).0,
            next_id: AtomicU64::new(1),
        });
        *self.inner.lock().unwrap() = Some(Arc::clone(&connection));
        let mut startup = Startup {
            connection: Arc::clone(&connection),
            complete: false,
        };
        let weak = Arc::downgrade(&connection);
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            // One ordered reader: EOF cannot overtake already-read terminals,
            // and there is no unbounded queue between stdout and dispatch.
            while let Ok(Some(line)) = lines.next_line().await {
                let Some(connection) = weak.upgrade() else {
                    return;
                };
                if let Ok(msg) = serde_json::from_str(&line) {
                    connection.dispatch(msg);
                }
            }
            if let Some(connection) = weak.upgrade() {
                let reason = connection.ended(&words).await;
                connection.stop(&reason).await;
            }
        });
        connection.request("initialize", json!({
            "clientInfo":{"name":"atelier-studio","title":"Atelier Studio","version":"0.1.0"},
            "capabilities":{"experimentalApi":true}
        })).await?;
        connection.write(&json!({"method":"initialized"})).await?;
        if connection.is_closed() {
            return Err(connection.why_closed());
        }
        connection.ready.store(true, Ordering::SeqCst);
        startup.complete = true;
        Ok(connection)
    }

    /// Avant la fin d'Atelier : laisse l'app-server arrêter ses commandes.
    pub async fn close(&self) {
        let connection = self.inner.lock().unwrap().take();
        if let Some(connection) = connection {
            connection.stop("Atelier se ferme").await;
        }
    }

    pub async fn ensure(&self) -> Result<(), String> {
        tokio::time::timeout(self.deadline("initialize"), self.initialize())
            .await
            .map_err(|_| no_reply("Codex", "initialize"))??;
        Ok(())
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        // The deadline includes readiness, writer contention and the response.
        tokio::time::timeout(self.deadline(method), async {
            let connection = self.initialize().await?;
            connection.request(method, params).await
        })
        .await
        .map_err(|_| no_reply("Codex", method))?
    }

    pub async fn set_handler(&self, id: &str, handler: NotifHandler) {
        if let Some(connection) = self.current() {
            connection
                .state
                .lock()
                .unwrap()
                .handlers
                .insert(id.into(), handler);
        }
    }
    pub async fn clear_handler(&self, id: &str) {
        if let Some(connection) = self.current() {
            connection.state.lock().unwrap().handlers.remove(id);
        }
    }
}

impl Drop for CodexAppServer {
    fn drop(&mut self) {
        if let Some(connection) = self.inner.lock().unwrap().take() {
            connection.stop_in_background(COUPEE);
        }
    }
}
impl Default for CodexAppServer {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(all(test, unix))]
#[path = "codex_rpc_tests.rs"]
pub(crate) mod tests;
