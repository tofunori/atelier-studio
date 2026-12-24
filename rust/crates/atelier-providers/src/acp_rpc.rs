//! Shared ACP client — JSON-RPC 2.0 over stdio, newline-delimited (plans 045/046).
//!
//! One process per provider, sessions multiplexed. Structure mirrors
//! `codex_rpc.rs` (reader + dispatcher tasks, pending map, reset-on-exit).
//! ACP specifics (plan 046) :
//! - erreurs JSON-RPC structurées (`AcpRpcError` conserve code/message/data
//!   et distingue transport mort vs erreur applicative) ;
//! - résultat `initialize` mémorisé par génération (`AcpInitializeResult`) ;
//! - requêtes serveur→client (`session/request_permission`, `fs/*`…)
//!   dispatchées vers un handler ASYNC par session (ou un handler par défaut
//!   du provider) SANS tenir le mutex du process pendant l'attente : une
//!   permission qui attend l'utilisateur ne bloque ni les `session/update`,
//!   ni `session/cancel`, ni les autres sessions ;
//! - AUCUNE auto-approbation générique : sans handler, une permission reçoit
//!   `{"outcome":{"outcome":"cancelled"}}` et toute autre méthode l'erreur
//!   JSON-RPC standard -32601 — jamais de silence (un serveur qui attend une
//!   réponse bloquerait le tour).

use crate::agent_groups;
use crate::failure_text::{exited, no_reply, not_started, LastWords};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};

/// Handler des notifications `session/update` d'un tour (reçoit `params.update`).
pub type SessionUpdateHandler = Arc<dyn Fn(&Value) + Send + Sync>;

/// Handler asynchrone d'une requête serveur→client `(method, params)`.
///
/// Contrat de la valeur retournée :
/// - `Value::Null` ⇒ méthode non prise en charge par ce handler, le client
///   répond l'erreur standard -32601 ;
/// - toute autre valeur ⇒ payload `result` de la réponse JSON-RPC.
pub type ServerRequestHandler =
    Arc<dyn Fn(String, Value) -> Pin<Box<dyn Future<Output = Value> + Send>> + Send + Sync>;

/// Erreur structurée du client ACP (plan 046 §2.1).
///
/// `transport == true` ⇒ le process est mort, absent ou muet (spawn, EOF,
/// timeout, write) — jamais une décision de l'agent. `transport == false`
/// ⇒ erreur applicative JSON-RPC de l'agent, `code`/`data` conservés :
/// `-32000` authRequired, `-32602` invalidParams / session inconnue,
/// `-32601` méthode absente.
#[derive(Debug, Clone)]
pub struct AcpRpcError {
    pub code: Option<i64>,
    pub message: String,
    pub data: Option<Value>,
    pub transport: bool,
}

impl AcpRpcError {
    pub fn transport(message: impl Into<String>) -> Self {
        Self {
            code: None,
            message: message.into(),
            data: None,
            transport: true,
        }
    }

    fn from_error_value(err: &Value) -> Self {
        Self {
            code: err.get("code").and_then(Value::as_i64),
            message: err
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("erreur ACP")
                .to_string(),
            data: err.get("data").filter(|d| !d.is_null()).cloned(),
            transport: false,
        }
    }

    /// Ce que la réponse en dit. Un agent absent, mort ou muet se dit déjà
    /// avec son nom ; une erreur qu'il renvoie est dans ses mots, sans ce que le
    /// protocole met autour (« Internal error: … », le code).
    pub fn told_by(&self, agent: &str) -> String {
        if self.transport {
            return self.message.clone();
        }
        let label = ["Internal error", "Invalid params"].iter().find_map(|label| self.message.strip_prefix(label));
        let detail = || {
            ["/details", "/message", "/error"].iter().find_map(|path| self.data.as_ref()?.pointer(path)?.as_str())
        };
        let reason = label.and_then(|rest| match rest.trim_start_matches(':').trim() {
            "" => detail().map(str::trim),
            reason => Some(reason),
        });
        match reason.filter(|reason| !reason.is_empty()) {
            Some(reason) => format!("{agent} : {reason}"),
            None => format!("{agent} : {self}"),
        }
    }

    pub fn is_auth_required(&self) -> bool {
        self.code == Some(-32000)
    }

    pub fn is_invalid_params(&self) -> bool {
        self.code == Some(-32602)
    }

    /// Session inconnue de l'agent : `-32602` (Kimi) ou `-32002` « resource
    /// not found » (code ACP standard, Antigravity). Le tour suivant repart
    /// sur une session neuve.
    pub fn is_session_gone(&self) -> bool {
        matches!(self.code, Some(-32602) | Some(-32002))
    }
}

impl std::fmt::Display for AcpRpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.code {
            Some(code) => write!(f, "{} (code {code})", self.message),
            None => write!(f, "{}", self.message),
        }
    }
}

impl From<AcpRpcError> for String {
    fn from(e: AcpRpcError) -> Self {
        e.to_string()
    }
}

/// Résultat `initialize` conservé par génération (plan 046 §2.2).
#[derive(Debug, Clone, Default)]
pub struct AcpInitializeResult {
    pub protocol_version: u64,
    pub agent_capabilities: Value,
    pub auth_methods: Vec<Value>,
    pub agent_info: Option<Value>,
}

impl AcpInitializeResult {
    fn from_value(v: &Value) -> Self {
        Self {
            protocol_version: v
                .get("protocolVersion")
                .and_then(Value::as_u64)
                .unwrap_or(0),
            agent_capabilities: v.get("agentCapabilities").cloned().unwrap_or(json!({})),
            auth_methods: v
                .get("authMethods")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            agent_info: v.get("agentInfo").filter(|i| !i.is_null()).cloned(),
        }
    }
}

struct Pending {
    tx: oneshot::Sender<Result<Value, AcpRpcError>>,
}

/// Pourquoi l'agent ne sert plus.
enum Cut {
    /// Il est sorti.
    Exited,
    /// Il vit, mais ne lit plus ce qu'on lui envoie.
    Deaf,
    /// Un envoi s'est arrêté en chemin : il ne comprendrait plus la suite.
    Torn,
    /// Atelier l'arrête.
    Stopped,
}

struct Inner {
    label: &'static str,
    args: Vec<String>,
    child: Child,
    words: LastWords,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: HashMap<u64, Pending>,
    /// sessionId ACP → handler du tour en cours (absent = tour fini, silence).
    handlers: HashMap<String, SessionUpdateHandler>,
    /// sessionId ACP → handler des requêtes serveur→client de cette session.
    server_handlers: HashMap<String, ServerRequestHandler>,
    next_id: AtomicU64,
    /// Génération du spawn propriétaire — le reader d'un ANCIEN process ne
    /// doit ni dispatcher dans, ni nettoyer, l'Inner d'un remplaçant.
    generation: u64,
}

#[derive(Clone)]
pub struct AcpServer {
    /// Nom montré quand il casse.
    label: &'static str,
    inner: Arc<Mutex<Option<Inner>>>,
    /// Incrémenté à chaque spawn — permet aux appelants d'invalider leur état
    /// par-session (sessions chargées, sélection modèle) après un respawn.
    generation: Arc<AtomicU64>,
    /// Sérialise spawn+initialize : deux `ensure()` concurrents ne doivent ni
    /// spawner deux process, ni retourner avant la fin du handshake du premier.
    ensure_lock: Arc<Mutex<()>>,
    /// Résultat `initialize` du process courant, invalidé par génération.
    init_cache: Arc<std::sync::Mutex<Option<(u64, AcpInitializeResult)>>>,
    /// Politique du provider quand une session n'a pas de handler dédié
    /// (OpenCode y met son auto-approbation du plan 045 ; Kimi n'en a pas).
    default_server_handler: Arc<std::sync::Mutex<Option<ServerRequestHandler>>>,
    /// Délai du handshake `initialize` (10 s par défaut ; un agent qui charge
    /// ses modèles au démarrage peut demander plus).
    init_timeout_ms: u64,
    /// Variables d'environnement retirées du process enfant (ex. une clé API
    /// qui ferait facturer l'API au lieu de l'abonnement).
    env_removed: Vec<&'static str>,
    /// sessionId → les commandes « / » que l'agent y comprend. Il les annonce
    /// souvent avant que la session ait un tour, donc un handler.
    commands: Arc<std::sync::Mutex<HashMap<String, HashSet<String>>>>,
    /// Tours qui comptent sur ce process, dès leur préparation.
    tours: Arc<AtomicUsize>,
    /// Délai laissé à l'agent pour obéir au Stop.
    stop_patience: Duration,
}

/// Un tour sur ce process, de sa préparation à sa fin.
pub(crate) struct Tour(Arc<AtomicUsize>);

impl Drop for Tour {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Réponse sûre quand AUCUN handler ne prend la requête serveur→client :
/// permission ⇒ refus sûr `cancelled` (jamais d'approbation implicite),
/// autre méthode (fs/*, terminal/*…) ⇒ -32601.
fn fallback_reply_body(method: &str) -> Value {
    if method == "session/request_permission" {
        json!({"result": {"outcome": {"outcome": "cancelled"}}})
    } else {
        json!({"error": {"code": -32601, "message": format!("Method not found: {method}")}})
    }
}

fn announced_commands(update: &Value) -> Option<HashSet<String>> {
    let commands = update["availableCommands"].as_array()?;
    Some(commands.iter().filter_map(|command| command["name"].as_str()).map(str::to_string).collect())
}

// Dropping a caller while a frame is partially written invalidates the stream too.
struct WriteGuard {
    inner: Arc<Mutex<Option<Inner>>>,
    generation: u64,
    armed: bool,
}
impl Drop for WriteGuard {
    fn drop(&mut self) {
        if self.armed {
            let inner = self.inner.clone();
            let generation = self.generation;
            tokio::spawn(async move { retire_generation(&inner, generation, Cut::Torn).await; });
        }
    }
}
/// Un envoi raté laisse un message coupé : l'agent est retiré.
async fn write_frame(inner: &Arc<Mutex<Option<Inner>>>, generation: u64, writer: &Arc<Mutex<ChildStdin>>, frame: &Value, timeout: Duration) {
    let frame = format!("{frame}\n");
    let mut guard = WriteGuard { inner:inner.clone(), generation, armed:true };
    let written = tokio::time::timeout(timeout, async {
        writer.lock().await.write_all(frame.as_bytes()).await
    }).await;
    guard.armed = false;
    match written {
        Ok(Ok(())) => {}
        Ok(Err(_)) => retire_generation(inner, generation, Cut::Exited).await,
        Err(_) => retire_generation(inner, generation, Cut::Deaf).await,
    }
}

async fn take_generation(inner: &Arc<Mutex<Option<Inner>>>, generation: u64) -> Option<Inner> {
    let mut g = inner.lock().await;
    if g.as_ref().is_some_and(|inn| inn.generation == generation) { g.take() } else { None }
}

async fn retire_generation(inner: &Arc<Mutex<Option<Inner>>>, generation: u64, cut: Cut) {
    if let Some(inn) = take_generation(inner, generation).await {
        inn.retire(cut).await;
    }
}

impl Inner {
    /// Déjà retiré du serveur partagé : ses requêtes échouent tout de suite,
    /// puis le process a le temps de fermer ses commandes.
    async fn retire(mut self, cut: Cut) {
        let label = self.label;
        let reason = match cut {
            Cut::Exited => {
                let status = tokio::time::timeout(Duration::from_millis(500), self.child.wait()).await;
                exited(label, status.ok().and_then(Result::ok), &self.words.read().await)
            }
            Cut::Deaf => format!("{label} ne lit plus ce qu'Atelier lui envoie."),
            Cut::Torn => format!("La connexion à {label} s'est coupée."),
            Cut::Stopped => format!("Atelier a arrêté {label}."),
        };
        for (_, pending) in self.pending.drain() {
            let _ = pending.tx.send(Err(AcpRpcError::transport(reason.as_str())));
        }
        agent_groups::terminate(&mut self.child).await;
    }
}

impl AcpServer {
    pub fn new(label: &'static str) -> Self {
        Self {
            label,
            inner: Arc::new(Mutex::new(None)),
            generation: Arc::new(AtomicU64::new(0)),
            ensure_lock: Arc::new(Mutex::new(())),
            init_cache: Arc::new(std::sync::Mutex::new(None)),
            default_server_handler: Arc::new(std::sync::Mutex::new(None)),
            init_timeout_ms: 10_000,
            env_removed: Vec::new(),
            commands: Arc::default(),
            tours: Arc::new(AtomicUsize::new(0)),
            stop_patience: Duration::from_secs(10),
        }
    }

    #[cfg(test)]
    pub(crate) fn set_stop_patience(&mut self, patience: Duration) {
        self.stop_patience = patience;
    }

    pub(crate) fn stop_patience(&self) -> Duration {
        self.stop_patience
    }

    /// À prendre avant `ensure` : tant qu'un autre tour compte sur le process,
    /// `shutdown_if_alone` ne l'arrête pas.
    pub(crate) fn tour(&self) -> Tour {
        self.tours.fetch_add(1, Ordering::SeqCst);
        Tour(Arc::clone(&self.tours))
    }

    /// Délai du handshake `initialize` propre au provider (G5).
    #[allow(dead_code)] // aucun provider ne l'allonge aujourd'hui (agy : 0,1 s)
    pub fn with_init_timeout(mut self, ms: u64) -> Self {
        self.init_timeout_ms = ms;
        self
    }

    /// Variables retirées de l'environnement du process ACP.
    pub fn with_env_removed(mut self, vars: &[&'static str]) -> Self {
        self.env_removed = vars.to_vec();
        self
    }

    pub(crate) fn init_timeout(&self) -> Duration {
        Duration::from_millis(self.init_timeout_ms)
    }

    /// La valeur donnée à l'option `name` au lancement du process en vie.
    pub(crate) async fn argument(&self, name: &str) -> Option<String> {
        let inner = self.inner.lock().await;
        let args = &inner.as_ref()?.args;
        let place = args.iter().position(|arg| arg == name)?;
        args.get(place + 1).cloned()
    }

    /// Génération du process courant (change à chaque spawn).
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    pub async fn is_alive(&self) -> bool {
        self.inner.lock().await.is_some()
    }

    /// Politique par défaut du provider pour les requêtes serveur→client des
    /// sessions sans handler dédié. Survit aux respawns.
    pub fn set_default_server_handler(&self, h: ServerRequestHandler) {
        *self.default_server_handler.lock().unwrap() = Some(h);
    }

    /// Résultat `initialize` du process courant, si la génération correspond.
    pub fn init_result(&self) -> Option<AcpInitializeResult> {
        let cache = self.init_cache.lock().unwrap();
        match cache.as_ref() {
            Some((generation, init)) if *generation == self.generation() => Some(init.clone()),
            _ => None,
        }
    }

    /// Spawn + `initialize` si le process est absent (ou mort — le reader
    /// remet `inner` à `None` à l'EOF). Retourne le résultat `initialize`
    /// (mémorisé par génération). Err = échec de spawn/handshake.
    pub async fn ensure(
        &self,
        bin: &Path,
        args: &[String],
        init_params: Value,
    ) -> Result<AcpInitializeResult, AcpRpcError> {
        self.ensure_in(bin, args, init_params, None).await
    }

    /// Variante de `ensure` qui fixe le cwd du process ACP, sans mutation
    /// globale du process Atelier.
    pub async fn ensure_in(
        &self,
        bin: &Path,
        args: &[String],
        init_params: Value,
        cwd: Option<&Path>,
    ) -> Result<AcpInitializeResult, AcpRpcError> {
        // Single-flight : le second appelant attend la fin du handshake du
        // premier au lieu de retourner avec un initialize encore en vol.
        let _flight = self.ensure_lock.lock().await;
        {
            let guard = self.inner.lock().await;
            if guard.is_some() {
                if let Some(init) = self.init_result() {
                    return Ok(init);
                }
            }
        }

        let mut cmd = Command::new(bin);
        cmd.args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        if let Some(cwd) = cwd {
            cmd.current_dir(cwd);
        }
        for var in &self.env_removed {
            cmd.env_remove(var);
        }
        #[cfg(unix)]
        {
            cmd.process_group(0);
        }
        let label = self.label;
        let mut child = cmd
            .spawn()
            .map_err(|e| AcpRpcError::transport(not_started(label, &e)))?;
        agent_groups::register(child.id());
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| AcpRpcError::transport("pas de stdin"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AcpRpcError::transport("pas de stdout"))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| AcpRpcError::transport("pas de stderr"))?;
        let words = LastWords::of(stderr, |_| {});
        let my_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;

        let inner_for_disp = Arc::clone(&self.inner);
        let default_handler = Arc::clone(&self.default_server_handler);
        let init_cache_for_disp = Arc::clone(&self.init_cache);
        let commands = Arc::clone(&self.commands);
        commands.lock().unwrap().clear();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let msg: Value = match serde_json::from_str(&line) {
                    Ok(v) => v,
                    Err(_) => continue, // ligne vide/corrompue : jamais fatal
                };
                let mut g = inner_for_disp.lock().await;
                let Some(inn) = g.as_mut() else { continue };
                if inn.generation != my_gen {
                    continue; // ligne tardive d'un ANCIEN process : jamais dispatchée au remplaçant
                }

                // Requête serveur → client (id + method) : résolue dans une
                // tâche séparée — le verrou est relâché AVANT toute attente
                // (plan 046 §2.3 : une permission de 120 s ne bloque rien).
                if msg.get("id").is_some() && msg.get("method").is_some() {
                    let id = msg.get("id").cloned().unwrap_or(Value::Null);
                    let method = msg
                        .get("method")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let params = msg.get("params").cloned().unwrap_or(json!({}));
                    let session_id = params
                        .get("sessionId")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let handler = inn
                        .server_handlers
                        .get(session_id)
                        .cloned()
                        .or_else(|| default_handler.lock().unwrap().clone());
                    drop(g);

                    let inner_for_reply = Arc::clone(&inner_for_disp);
                    tokio::spawn(async move {
                        let body = match handler {
                            Some(h) => {
                                let result = h(method.clone(), params).await;
                                if result.is_null() {
                                    fallback_reply_body(&method)
                                } else {
                                    json!({"result": result})
                                }
                            }
                            None => fallback_reply_body(&method),
                        };
                        let mut reply = json!({"jsonrpc": "2.0", "id": id});
                        if let (Some(obj), Some(body_obj)) =
                            (reply.as_object_mut(), body.as_object())
                        {
                            for (k, v) in body_obj {
                                obj.insert(k.clone(), v.clone());
                            }
                        }
                        let writer = {
                            let g = inner_for_reply.lock().await;
                            let Some(inn) = g.as_ref().filter(|inn| inn.generation == my_gen) else { return };
                            inn.stdin.clone()
                        };
                        write_frame(&inner_for_reply, my_gen, &writer, &reply, Duration::from_secs(5)).await;
                    });
                    continue;
                }

                // Réponse à une de nos requêtes.
                if let Some(id) = msg.get("id").and_then(Value::as_u64) {
                    if let Some(p) = inn.pending.remove(&id) {
                        if let Some(err) = msg.get("error") {
                            let _ = p.tx.send(Err(AcpRpcError::from_error_value(err)));
                        } else {
                            let _ =
                                p.tx.send(Ok(msg.get("result").cloned().unwrap_or(Value::Null)));
                        }
                    }
                    continue;
                }

                if msg.get("method").and_then(Value::as_str) == Some("session/update") {
                    let params = msg.get("params").cloned().unwrap_or(json!({}));
                    let sid = params
                        .get("sessionId")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if !sid.is_empty() {
                        if let Some(names) = announced_commands(&params["update"]) {
                            commands.lock().unwrap().insert(sid.to_string(), names);
                        }
                        let handler = inn.handlers.get(sid).cloned();
                        drop(g);
                        if let Some(h) = handler {
                            let update = params.get("update").cloned().unwrap_or(json!({}));
                            h(&update);
                        }
                    }
                }
                // Autres notifications : ignorées, jamais journalisées. On y
                // trouve commandes, arguments et URLs internes.
            }
            // Process terminé : drainer les requêtes en attente, tout nettoyer
            // — seulement si l'Inner courant appartient encore à CE process
            // (un exit tardif d'un ancien process ne doit pas tuer le nouveau).
            let retired = take_generation(&inner_for_disp, my_gen).await;
            // Le cache initialize vit exactement aussi longtemps que SON
            // process — un cache de process mort ne doit jamais être servi.
            {
                let mut cache = init_cache_for_disp.lock().unwrap();
                if cache.as_ref().map(|(g, _)| *g) == Some(my_gen) {
                    *cache = None;
                }
            }
            if let Some(inn) = retired {
                inn.retire(Cut::Exited).await;
            }
        });

        {
            let mut guard = self.inner.lock().await;
            *guard = Some(Inner {
                label,
                args: args.to_vec(),
                child,
                words,
                stdin: Arc::new(Mutex::new(stdin)),
                pending: HashMap::new(),
                handlers: HashMap::new(),
                server_handlers: HashMap::new(),
                next_id: AtomicU64::new(1),
                generation: my_gen,
            });
        }

        match self.request("initialize", init_params, Some(self.init_timeout_ms)).await {
            Ok(v) => {
                let init = AcpInitializeResult::from_value(&v);
                *self.init_cache.lock().unwrap() = Some((my_gen, init.clone()));
                Ok(init)
            }
            Err(e) => {
                self.shutdown().await;
                Err(e)
            }
        }
    }

    /// Requête JSON-RPC sortante. `timeout_ms: None` = attente illimitée
    /// (session/prompt — le tour est borné par l'appelant via interrupt).
    pub async fn request(
        &self,
        method: &str,
        params: Value,
        timeout_ms: Option<u64>,
    ) -> Result<Value, AcpRpcError> {
        let deadline = timeout_ms.map(|ms| tokio::time::Instant::now() + Duration::from_millis(ms));
        let (tx, rx) = oneshot::channel();
        let (id, generation, writer) = {
            let mut g = self.inner.lock().await;
            let inn = g.as_mut().ok_or_else(|| self.gone())?;
            let id = inn.next_id.fetch_add(1, Ordering::SeqCst);
            // A cancelled caller must not grow the pending map forever.
            inn.pending.retain(|_, pending| !pending.tx.is_closed());
            inn.pending.insert(id, Pending { tx });
            (id, inn.generation, inn.stdin.clone())
        };
        let msg = json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params});
        let write_budget = deadline.map(|d| d.saturating_duration_since(tokio::time::Instant::now()))
            .unwrap_or(Duration::from_secs(5)).min(Duration::from_secs(5));
        write_frame(&self.inner, generation, &writer, &msg, write_budget).await;
        let result = match deadline {
            None => rx.await.map_err(|_| self.gone())?,
            Some(deadline) => match tokio::time::timeout_at(deadline, rx).await {
                Ok(result) => result.map_err(|_| self.gone())?,
                Err(_) => Err(AcpRpcError::transport(no_reply(self.label, method))),
            },
        };
        if let Some(inn) = self.inner.lock().await.as_mut().filter(|inn| inn.generation == generation) {
            inn.pending.remove(&id);
        }
        result
    }

    fn gone(&self) -> AcpRpcError {
        AcpRpcError::transport(exited(self.label, None, ""))
    }

    /// Bounded independently from the protocol state lock, including Stop.
    pub async fn notify(&self, method: &str, params: Value) {
        let Some((generation, writer)) = ({
            let g = self.inner.lock().await;
            g.as_ref().map(|inn| (inn.generation, inn.stdin.clone()))
        }) else { return };
        let msg = json!({"jsonrpc":"2.0", "method":method, "params":params});
        write_frame(&self.inner, generation, &writer, &msg, Duration::from_secs(2)).await;
    }

    /// Cette session comprend-elle `/name` ? `None` : l'agent ne l'a pas dit.
    pub(crate) fn understands(&self, session_id: &str, name: &str) -> Option<bool> {
        self.commands.lock().unwrap().get(session_id).map(|names| names.contains(name))
    }

    pub async fn set_session_handler(&self, session_id: &str, h: SessionUpdateHandler) {
        if let Some(inn) = self.inner.lock().await.as_mut() {
            inn.handlers.insert(session_id.to_string(), h);
        }
    }

    pub async fn clear_session_handler(&self, session_id: &str) {
        if let Some(inn) = self.inner.lock().await.as_mut() {
            inn.handlers.remove(session_id);
        }
    }

    /// Handler des requêtes serveur→client pour UNE session (permissions,
    /// questions, plan review…). À retirer en fin de tour.
    pub async fn set_session_server_handler(&self, session_id: &str, h: ServerRequestHandler) {
        if let Some(inn) = self.inner.lock().await.as_mut() {
            inn.server_handlers.insert(session_id.to_string(), h);
        }
    }

    pub async fn clear_session_server_handler(&self, session_id: &str) {
        if let Some(inn) = self.inner.lock().await.as_mut() {
            inn.server_handlers.remove(session_id);
        }
    }

    pub async fn shutdown(&self) {
        let retired = self.inner.lock().await.take();
        let Some(inn) = retired else { return };
        {
            let mut cache = self.init_cache.lock().unwrap();
            if cache.as_ref().map(|(g, _)| *g) == Some(inn.generation) {
                *cache = None;
            }
        }
        inn.retire(Cut::Stopped).await;
    }

    /// Arrête le process s'il ne sert que le tour de l'appelant. Un tour qui
    /// arrive entre-temps attend, puis lance le sien.
    pub(crate) async fn shutdown_if_alone(&self) -> bool {
        let _flight = self.ensure_lock.lock().await;
        let alone = self.tours.load(Ordering::SeqCst) <= 1;
        if alone {
            self.shutdown().await;
        }
        alone
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::Mutex as StdMutex;

    #[tokio::test]
    async fn blocked_acp_write_does_not_hold_state_and_timeout_retires_transport() {
        let Some(node) = node_bin() else { return };
        let server = AcpServer::new("blocked-fixture");
        let script = r#"process.stdin.once('data', b => {const q=JSON.parse(b.toString().trim()); process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result:{protocolVersion:1}})+'\n'); process.stdin.pause();}); setInterval(()=>{},1000);"#;
        server.ensure(&node, &["-e".into(),script.into()], json!({})).await.unwrap();
        let clone = server.clone();
        let started = std::time::Instant::now();
        let call = tokio::spawn(async move { clone.request("jam", json!({"payload":"x".repeat(2 * 1024 * 1024)}), Some(150)).await });
        tokio::time::sleep(Duration::from_millis(20)).await;
        tokio::time::timeout(Duration::from_millis(100), server.clear_session_handler("session")).await.expect("state must be available while stdin is blocked");
        let error = tokio::time::timeout(Duration::from_secs(2), call).await.unwrap().unwrap().unwrap_err();
        assert!(error.transport);
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(!server.is_alive().await, "a partial frame must retire the transport");
    }

    #[test]
    fn fallback_permission_cancelled_jamais_approuvee() {
        let body = fallback_reply_body("session/request_permission");
        assert_eq!(body["result"]["outcome"]["outcome"], "cancelled");
        assert!(body["result"]["outcome"].get("optionId").is_none());
    }

    #[test]
    fn fallback_unknown_method_not_found() {
        let body = fallback_reply_body("fs/read_text_file");
        assert_eq!(body["error"]["code"], -32601);
        assert!(body["error"]["message"]
            .as_str()
            .unwrap()
            .contains("fs/read_text_file"));
    }

    #[test]
    fn erreur_structuree_conserve_code_message_data() {
        let e = AcpRpcError::from_error_value(&json!({
            "code": -32000, "message": "Authentication required", "data": {"hint": "login"}
        }));
        assert_eq!(e.code, Some(-32000));
        assert!(e.is_auth_required());
        assert!(!e.transport);
        assert_eq!(e.message, "Authentication required");
        assert_eq!(e.data.as_ref().unwrap()["hint"], "login");
        let s: String = e.into();
        assert!(s.contains("Authentication required"));
        assert!(s.contains("-32000"));
    }

    // ---------------------------------------------------------------------
    // Tests d'intégration contre le fixture partagé fake_kimi_acp.mts.

    fn node_bin() -> Option<PathBuf> {
        if let Ok(p) = std::env::var("ATELIER_TEST_NODE") {
            let pb = PathBuf::from(p);
            if pb.is_file() {
                return Some(pb);
            }
        }
        let out = std::process::Command::new("which")
            .arg("node")
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if p.is_empty() {
            None
        } else {
            Some(PathBuf::from(p))
        }
    }

    fn fixture_path() -> String {
        format!(
            "{}/tests/fixtures/fake_kimi_acp.mts",
            env!("CARGO_MANIFEST_DIR")
        )
    }

    fn init_params() -> Value {
        json!({
            "protocolVersion": 1,
            "clientCapabilities": {
                "fs": {"readTextFile": false, "writeTextFile": false},
                "terminal": false
            }
        })
    }

    /// Spawn le fixture ; None (skip bruyant) si node est introuvable.
    /// Le mode passe en argv — jamais par env (tests parallèles).
    async fn fixture_server(mode: &str) -> Option<AcpServer> {
        let Some(node) = node_bin() else {
            eprintln!("SKIP: node introuvable pour le fixture ACP");
            return None;
        };
        let server = AcpServer::new("fake-kimi");
        server
            .ensure(&node, &[fixture_path(), mode.to_string()], init_params())
            .await
            .expect("handshake fixture");
        Some(server)
    }

    async fn new_session(server: &AcpServer) -> String {
        let r = server
            .request(
                "session/new",
                json!({"cwd": "/tmp/fake", "mcpServers": []}),
                Some(5_000),
            )
            .await
            .expect("session/new");
        r["sessionId"].as_str().unwrap().to_string()
    }

    fn collect_text() -> (SessionUpdateHandler, Arc<StdMutex<Vec<String>>>) {
        let seen: Arc<StdMutex<Vec<String>>> = Arc::new(StdMutex::new(vec![]));
        let seen2 = Arc::clone(&seen);
        let handler: SessionUpdateHandler = Arc::new(move |u: &Value| {
            if u["sessionUpdate"] == "agent_message_chunk" {
                if let Some(t) = u.pointer("/content/text").and_then(Value::as_str) {
                    seen2.lock().unwrap().push(t.to_string());
                }
            }
        });
        (handler, seen)
    }

    #[tokio::test]
    async fn initialize_memorise_par_generation() {
        let Some(server) = fixture_server("nominal").await else {
            return;
        };
        let g1 = server.generation();
        let init = server.init_result().expect("init en cache");
        assert_eq!(init.protocol_version, 1);
        assert_eq!(init.agent_info.as_ref().unwrap()["name"], "Kimi Code CLI");
        assert_eq!(init.auth_methods.len(), 1);
        assert_eq!(init.auth_methods[0]["id"], "login");
        assert_eq!(init.agent_capabilities["promptCapabilities"]["image"], true);

        // ensure() sur process vivant : même génération, même cache.
        let node = node_bin().unwrap();
        let again = server
            .ensure(&node, &[fixture_path(), "nominal".into()], init_params())
            .await
            .unwrap();
        assert_eq!(server.generation(), g1);
        assert_eq!(again.protocol_version, 1);

        // Respawn (EOF brutal) : le cache de l'ancienne génération n'est plus servi.
        let sid = new_session(&server).await;
        let _ = server
            .request(
                "session/prompt",
                json!({"sessionId": sid, "prompt": [{"type": "text", "text": "[eof]"}]}),
                Some(5_000),
            )
            .await;
        // le reader nettoie l'Inner de façon asynchrone après l'EOF
        for _ in 0..50 {
            if !server.is_alive().await {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(!server.is_alive().await, "process mort attendu");
        assert!(
            server.init_result().is_none(),
            "cache invalidé par génération"
        );
        let re = server
            .ensure(&node, &[fixture_path(), "nominal".into()], init_params())
            .await
            .unwrap();
        assert!(server.generation() > g1);
        assert_eq!(re.protocol_version, 1);
        assert!(server.init_result().is_some());
    }

    /// Mini-agent ACP en ligne : répond à `initialize` en annonçant si une
    /// variable d'environnement lui est parvenue, ou se tait (`muet`).
    fn inline_agent(mode: &str) -> Option<(PathBuf, Vec<String>)> {
        let node = node_bin()?;
        let script = r#"
const muet = process.argv[1] === "muet";
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (muet) return;
  const vu = Object.prototype.hasOwnProperty.call(process.env, "ATELIER_ACP_TEST_SECRET");
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id,
    result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: vu ? "vu" : "absent" } } }) + "\n");
});"#;
        Some((node, vec!["-e".into(), script.into(), mode.into()]))
    }

    /// Les commandes d'une session s'annoncent dès son ouverture, avant qu'un
    /// tour l'écoute : elles se retiennent, jusqu'au départ de l'agent.
    #[tokio::test]
    async fn les_commandes_annoncees_avant_un_tour_se_retiennent() {
        let Some(node) = node_bin() else { return };
        let script = r#"
const write = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "session/new") {
    const update = { sessionUpdate: "available_commands_update", availableCommands: [{ name: "compact" }] };
    write({ method: "session/update", params: { sessionId: "s1", update } });
  }
  write({ id: m.id, result: { protocolVersion: 1 } });
});"#;
        let args = ["-e".into(), script.into()];
        let server = AcpServer::new("test-annonce");
        server.ensure(&node, &args, init_params()).await.unwrap();
        assert_eq!(server.understands("s1", "compact"), None, "rien d'annoncé encore");
        server.request("session/new", json!({}), Some(5_000)).await.unwrap();
        assert_eq!(server.understands("s1", "compact"), Some(true));
        assert_eq!(server.understands("s1", "Users"), Some(false));
        assert_eq!(server.understands("s2", "compact"), None);
        server.shutdown().await;
        server.ensure(&node, &args, init_params()).await.unwrap();
        assert_eq!(server.understands("s1", "compact"), None, "l'agent d'avant est parti");
        server.shutdown().await;
    }

    /// Un agent prévenu ferme ses commandes, qui vivent hors de son groupe.
    #[cfg(unix)]
    #[tokio::test]
    async fn un_agent_arrete_ferme_ses_commandes() {
        let Some(node) = node_bin() else { return };
        let dossier = tempfile::tempdir().unwrap();
        let numero = dossier.path().join("commande");
        let script = r#"
const commande = require("child_process").spawn("sleep", ["300"], { detached: true });
require("fs").writeFileSync(process.argv[1], String(commande.pid));
process.on("SIGTERM", () => { process.kill(commande.pid); process.exit(143); });
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(l).id, result: { protocolVersion: 1 } }) + "\n");
});"#;
        let args = ["-e".into(), script.into(), numero.to_string_lossy().into_owned()];
        let server = AcpServer::new("test-commande");
        server.ensure(&node, &args, init_params()).await.unwrap();
        server.shutdown().await;
        assert!(crate::agent_groups::commande_finie(&numero).await);
    }

    #[tokio::test]
    async fn variable_retiree_n_atteint_pas_l_agent() {
        let Some((node, args)) = inline_agent("normal") else {
            eprintln!("SKIP: node introuvable");
            return;
        };
        // Nom propre à ce test : aucun autre test ne lit cette variable.
        std::env::set_var("ATELIER_ACP_TEST_SECRET", "1");
        let garde = AcpServer::new("test-env");
        let init = garde.ensure(&node, &args, init_params()).await.unwrap();
        assert_eq!(init.agent_info.as_ref().unwrap()["name"], "vu");
        garde.shutdown().await;
        let propre =
            AcpServer::new("test-env").with_env_removed(&["ATELIER_ACP_TEST_SECRET"]);
        let init = propre.ensure(&node, &args, init_params()).await.unwrap();
        assert_eq!(init.agent_info.as_ref().unwrap()["name"], "absent");
        propre.shutdown().await;
        std::env::remove_var("ATELIER_ACP_TEST_SECRET");
    }

    #[tokio::test]
    async fn delai_initialize_reglable_par_provider() {
        let Some((node, args)) = inline_agent("muet") else {
            eprintln!("SKIP: node introuvable");
            return;
        };
        let server = AcpServer::new("test-muet").with_init_timeout(300);
        let debut = std::time::Instant::now();
        let err = server
            .ensure(&node, &args, init_params())
            .await
            .expect_err("agent muet");
        assert!(err.message.contains("initialize"), "{err}");
        assert!(debut.elapsed() < Duration::from_secs(5), "{:?}", debut.elapsed());
        assert!(!server.is_alive().await, "process arrêté après l'échec");
    }

    #[test]
    fn session_disparue_couvre_les_deux_codes() {
        let e = |code| AcpRpcError { code: Some(code), message: String::new(), data: None, transport: false };
        assert!(e(-32602).is_session_gone());
        assert!(e(-32002).is_session_gone());
        assert!(!e(-32000).is_session_gone());
        assert!(!e(-32002).is_invalid_params());
    }

    #[test]
    fn une_erreur_se_dit_dans_les_mots_de_l_agent() {
        let dit = |message: &str, data: Value| {
            AcpRpcError::from_error_value(&json!({"code": -32603, "message": message, "data": data})).told_by("OpenCode")
        };
        let session = json!({"service": "session", "errorName": "APIError"});
        assert_eq!(dit("Internal error: clé refusée", session.clone()), "OpenCode : clé refusée");
        assert_eq!(dit("Internal error", json!({"details": "clé refusée"})), "OpenCode : clé refusée");
        assert_eq!(dit("Internal error", session), "OpenCode : Internal error (code -32603)");
        assert_eq!(dit("quota épuisé", Value::Null), "OpenCode : quota épuisé (code -32603)");
        assert_eq!(AcpRpcError::transport("OpenCode s'est arrêté.").told_by("OpenCode"), "OpenCode s'est arrêté.");
    }

    #[tokio::test]
    async fn erreur_auth_structuree_via_fixture() {
        let Some(server) = fixture_server("auth_required").await else {
            return;
        };
        let err = server
            .request(
                "session/new",
                json!({"cwd": "/tmp/fake", "mcpServers": []}),
                Some(5_000),
            )
            .await
            .expect_err("auth requise");
        assert_eq!(err.code, Some(-32000));
        assert!(err.is_auth_required());
        assert!(!err.transport);
        assert_eq!(err.message, "Authentication required");
    }

    #[tokio::test]
    async fn sans_handler_permission_cancelled_pas_d_auto_approbation() {
        let Some(server) = fixture_server("nominal").await else {
            return;
        };
        let sid = new_session(&server).await;
        let (handler, seen) = collect_text();
        server.set_session_handler(&sid, handler).await;
        let r = server
            .request(
                "session/prompt",
                json!({"sessionId": sid, "prompt": [{"type": "text", "text": "[permission]"}]}),
                Some(5_000),
            )
            .await
            .unwrap();
        assert_eq!(r["stopReason"], "end_turn");
        let texts = seen.lock().unwrap().join("");
        assert!(
            texts.contains("perm:cancelled"),
            "sans handler la permission doit être cancelled, vu: {texts}"
        );
    }

    #[tokio::test]
    async fn permission_lente_ne_bloque_ni_updates_ni_autre_session() {
        let Some(server) = fixture_server("nominal").await else {
            return;
        };
        let sid_a = new_session(&server).await;
        let sid_b = new_session(&server).await;

        let order: Arc<StdMutex<Vec<String>>> = Arc::new(StdMutex::new(vec![]));
        let order_updates = Arc::clone(&order);
        let handler: SessionUpdateHandler = Arc::new(move |u: &Value| {
            if u["sessionUpdate"] == "agent_message_chunk" {
                if let Some(t) = u.pointer("/content/text").and_then(Value::as_str) {
                    order_updates.lock().unwrap().push(format!("chunk:{t}"));
                }
            }
        });
        server.set_session_handler(&sid_a, handler).await;

        // Handler de permission LENT (300 ms) qui journalise sa réponse.
        let order_perm = Arc::clone(&order);
        let server_handler: ServerRequestHandler =
            Arc::new(move |method: String, _params: Value| {
                let order_perm = Arc::clone(&order_perm);
                Box::pin(async move {
                    if method != "session/request_permission" {
                        return Value::Null;
                    }
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    order_perm.lock().unwrap().push("perm-answered".into());
                    json!({"outcome": {"outcome": "selected", "optionId": "approve_once"}})
                })
            });
        server
            .set_session_server_handler(&sid_a, server_handler)
            .await;

        let server_b = server.clone();
        let sid_b2 = sid_b.clone();
        let b_task = tokio::spawn(async move {
            server_b
                .request(
                    "session/prompt",
                    json!({"sessionId": sid_b2, "prompt": [{"type": "text", "text": "vite"}]}),
                    Some(5_000),
                )
                .await
        });

        let r = server
            .request(
                "session/prompt",
                json!({"sessionId": sid_a, "prompt": [{"type": "text", "text": "[slow-permission]"}]}),
                Some(10_000),
            )
            .await
            .unwrap();
        assert_eq!(r["stopReason"], "end_turn");
        let rb = b_task.await.unwrap().unwrap();
        assert_eq!(rb["stopReason"], "end_turn");

        let order = order.lock().unwrap().clone();
        let perm_pos = order.iter().position(|s| s == "perm-answered").unwrap();
        for chunk in ["chunk:pendant1 ", "chunk:pendant2 ", "chunk:pendant3 "] {
            let pos = order
                .iter()
                .position(|s| s == chunk)
                .unwrap_or_else(|| panic!("chunk manquant: {chunk} dans {order:?}"));
            assert!(
                pos < perm_pos,
                "les updates concurrentes doivent arriver PENDANT l'attente: {order:?}"
            );
        }
        assert!(order
            .iter()
            .any(|s| s.starts_with("chunk:perm:selected:approve_once")));
    }

    #[tokio::test]
    async fn cancel_pendant_permission_termine_le_tour() {
        let Some(server) = fixture_server("nominal").await else {
            return;
        };
        let sid = new_session(&server).await;
        // Handler qui n'answera JAMAIS (simule une UI absente/bloquée).
        let server_handler: ServerRequestHandler = Arc::new(move |_m: String, _p: Value| {
            Box::pin(async move {
                tokio::time::sleep(Duration::from_secs(3600)).await;
                Value::Null
            })
        });
        server
            .set_session_server_handler(&sid, server_handler)
            .await;

        let server2 = server.clone();
        let sid2 = sid.clone();
        let prompt_task = tokio::spawn(async move {
            server2
                .request(
                    "session/prompt",
                    json!({"sessionId": sid2, "prompt": [{"type": "text", "text": "[permission]"}]}),
                    Some(10_000),
                )
                .await
        });
        // Laisser la requête de permission partir, puis annuler.
        tokio::time::sleep(Duration::from_millis(150)).await;
        server
            .notify("session/cancel", json!({"sessionId": sid}))
            .await;
        let r = prompt_task.await.unwrap().unwrap();
        assert_eq!(r["stopReason"], "cancelled");
    }

    #[tokio::test]
    async fn deux_sessions_multiplexees_updates_routees() {
        let Some(server) = fixture_server("nominal").await else {
            return;
        };
        let sid_a = new_session(&server).await;
        let sid_b = new_session(&server).await;
        let (ha, seen_a) = collect_text();
        let (hb, seen_b) = collect_text();
        server.set_session_handler(&sid_a, ha).await;
        server.set_session_handler(&sid_b, hb).await;

        let sa = server.clone();
        let sida = sid_a.clone();
        let ta = tokio::spawn(async move {
            sa.request(
                "session/prompt",
                json!({"sessionId": sida, "prompt": [{"type": "text", "text": "A"}]}),
                Some(5_000),
            )
            .await
        });
        let sb = server.clone();
        let sidb = sid_b.clone();
        let tb = tokio::spawn(async move {
            sb.request(
                "session/prompt",
                json!({"sessionId": sidb, "prompt": [{"type": "text", "text": "B"}]}),
                Some(5_000),
            )
            .await
        });
        ta.await.unwrap().unwrap();
        tb.await.unwrap().unwrap();
        let a = seen_a.lock().unwrap().join("");
        let b = seen_b.lock().unwrap().join("");
        assert!(a.contains("réponse"), "session A doit recevoir SES updates");
        assert!(b.contains("réponse"), "session B doit recevoir SES updates");
    }

    #[tokio::test]
    async fn process_mort_draine_tous_les_pending() {
        let Some(server) = fixture_server("nominal").await else {
            return;
        };
        let sid = new_session(&server).await;
        // [cancel] stream sans fin : la requête reste pending jusqu'à l'EOF.
        let s1 = server.clone();
        let sid1 = sid.clone();
        let hanging = tokio::spawn(async move {
            s1.request(
                "session/prompt",
                json!({"sessionId": sid1, "prompt": [{"type": "text", "text": "[cancel]"}]}),
                None,
            )
            .await
        });
        tokio::time::sleep(Duration::from_millis(100)).await;
        // seconde session : [eof] tue le process avec les deux pending.
        let sid_b = new_session(&server).await;
        let s2 = server.clone();
        let eof = tokio::spawn(async move {
            s2.request(
                "session/prompt",
                json!({"sessionId": sid_b, "prompt": [{"type": "text", "text": "[eof]"}]}),
                None,
            )
            .await
        });
        let e1 = hanging.await.unwrap().expect_err("drainé à l'EOF");
        let e2 = eof.await.unwrap().expect_err("drainé à l'EOF");
        assert!(e1.transport && e2.transport);
        assert!(e1.message.contains("s'est arrêté avant d'avoir fini"), "{e1}");
        assert!(!server.is_alive().await);
    }

    #[tokio::test]
    async fn reponse_tardive_apres_timeout_ignoree() {
        let Some(server) = fixture_server("nominal").await else {
            return;
        };
        let sid = new_session(&server).await;
        let err = server
            .request(
                "session/prompt",
                json!({"sessionId": sid, "prompt": [{"type": "text", "text": "[late]"}]}),
                Some(50),
            )
            .await
            .expect_err("timeout attendu");
        assert!(err.transport);
        assert!(err.message.contains("n'a pas répondu à temps (session/prompt)"), "{err}");
        // La réponse tardive arrive ensuite : elle ne doit ni paniquer ni
        // polluer une requête suivante.
        tokio::time::sleep(Duration::from_millis(400)).await;
        let r = server
            .request(
                "session/prompt",
                json!({"sessionId": sid, "prompt": [{"type": "text", "text": "ok"}]}),
                Some(5_000),
            )
            .await
            .unwrap();
        assert_eq!(r["stopReason"], "end_turn");
        assert!(server.is_alive().await);
    }

    #[tokio::test]
    async fn fs_non_annonce_recoit_method_not_found() {
        let Some(server) = fixture_server("nominal").await else {
            return;
        };
        let sid = new_session(&server).await;
        let (handler, seen) = collect_text();
        server.set_session_handler(&sid, handler).await;
        // Handler serveur qui ne connaît QUE les permissions : fs/* retourne
        // Null ⇒ le client répond -32601 (capacité non annoncée, sans deadlock).
        let server_handler: ServerRequestHandler = Arc::new(move |method: String, _p: Value| {
            Box::pin(async move {
                if method == "session/request_permission" {
                    json!({"outcome": {"outcome": "cancelled"}})
                } else {
                    Value::Null
                }
            })
        });
        server
            .set_session_server_handler(&sid, server_handler)
            .await;
        let r = server
            .request(
                "session/prompt",
                json!({"sessionId": sid, "prompt": [{"type": "text", "text": "[fs-request]"}]}),
                Some(5_000),
            )
            .await
            .unwrap();
        assert_eq!(r["stopReason"], "end_turn");
        let texts = seen.lock().unwrap().join("");
        assert!(texts.contains("fs:-32601"), "vu: {texts}");
    }
}
