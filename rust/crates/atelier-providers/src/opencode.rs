//! OpenCode provider — ACP d'abord (`opencode acp`, plan 045), repli sur le
//! CLI JSON stream one-shot (plan 033 Porte 8) en cas d'échec de handshake.

use crate::acp_map::{map_session_update, TurnCtx, TurnEmitter};
use crate::acp_rpc::{AcpRpcError, AcpServer, ServerRequestHandler, SessionUpdateHandler};
use crate::acp_session::{self, Ouverture};
use crate::cut::{Cut, Resume};
use crate::failure_text::{exited, not_started, silent, working_dir, LastWords};
use crate::opencode_commands;
use crate::opencode_parse::parse_opencode_jsonl;
use crate::opencode_server::{free_port, Heard, LocalServer};
use crate::opencode_session;
use crate::traits::{
    atelier_mcp_fingerprint, atelier_mcp_servers, Provider, ProviderCaps, SendRequest, SendResult,
};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::Mutex as StdMutex;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

/// État par-session du process ACP courant — invalidé quand la génération du
/// process change (respawn) : les sessions "chargées" ne le sont plus.
#[derive(Default)]
struct AcpState {
    generation: u64,
    /// sessionId → empreinte des `mcpServers` déclarés à son ouverture. Une
    /// session n'a besoin d'être rechargée que si cette déclaration a changé.
    loaded_sessions: HashMap<String, u64>,
    /// sessionId → dernier modelId aligné/connu (currentValue de session/new).
    session_model: HashMap<String, String>,
    /// sessionId → ensemble des modelId annoncés dans configOptions (quand non vide).
    session_options: HashMap<String, HashSet<String>>,
}

struct CachedModelCatalog {
    fetched_at: Instant,
    value: Value,
}

const LABEL: &str = "OpenCode";
const MODEL_CATALOG_TTL: Duration = Duration::from_secs(5 * 60);
// `opencode models` interroge le catalogue distant (models.dev) avant de
// répondre : mesuré 13,8 s à chaud et jusqu'à 30,6 s à froid sur le Mac de
// Thierry (2026-08-25). Sous 45 s, le timeout expirait à chaque appel,
// `dynamic_models` renvoyait None et le picker retombait sur la poignée de
// routes en dur ci-dessous — d'où l'impossibilité de choisir une passerelle
// (`opencode-go/…`) pourtant authentifiée.
const MODEL_CATALOG_TIMEOUT: Duration = Duration::from_secs(45);
const MAX_CATALOG_MODELS: usize = 5_000;

fn is_valid_route_line(line: &str) -> bool {
    !line.is_empty()
        && line.len() <= 512
        && line.contains('/')
        && !line.contains("://")
        && !line.chars().any(char::is_whitespace)
        && !line.starts_with(['{', '}', '"', '[', ']'])
}

/// Itère les lignes valides d'une sortie `opencode models` (simple ou `--verbose`) :
/// non vides, hors blocs JSON, avec un slash, sans espace ni `://`, pas trop
/// longues, dédoublonnées et plafonnées à `MAX_CATALOG_MODELS`. Partagé par
/// `parse_model_catalog` et `parse_routed_models` pour que les deux vues du
/// catalogue ne puissent jamais diverger.
fn filtered_catalog_lines(output: &str) -> impl Iterator<Item = &str> {
    let mut seen = HashSet::new();
    let mut json_depth: usize = 0;
    let mut in_str = false;
    let mut esc = false;
    output
        .lines()
        .filter_map(move |raw_line| {
            let trimmed = raw_line.trim();
            if json_depth > 0 || trimmed == "{" {
                for ch in raw_line.chars() {
                    if in_str {
                        if esc {
                            esc = false;
                        } else if ch == '\\' {
                            esc = true;
                        } else if ch == '"' {
                            in_str = false;
                        }
                    } else if ch == '"' {
                        in_str = true;
                    } else if ch == '{' {
                        json_depth += 1;
                    } else if ch == '}' {
                        json_depth = json_depth.saturating_sub(1);
                    }
                }
                return None;
            }
            Some(trimmed)
        })
        .filter(|line| is_valid_route_line(line))
        .filter(move |line| seen.insert(*line))
        .take(MAX_CATALOG_MODELS)
}

fn parse_model_catalog(output: &str) -> Vec<String> {
    filtered_catalog_lines(output).map(str::to_string).collect()
}

/// Extrait les métadonnées JSON par route depuis `opencode models --verbose`.
/// Chaque entrée est composée d'une ligne de route suivie d'un objet `{ ... }`.
fn parse_verbose_metadata(output: &str) -> HashMap<String, Value> {
    let lines: Vec<&str> = output.lines().collect();
    let mut meta = HashMap::new();
    let mut i = 0;
    while i < lines.len() {
        let trimmed = lines[i].trim();
        if is_valid_route_line(trimmed) && lines.get(i + 1).is_some_and(|next| next.trim() == "{") {
            let route = trimmed.to_string();
            let mut j = i + 1;
            let mut depth: usize = 0;
            let mut in_str = false;
            let mut esc = false;
            let mut buf = String::new();
            while j < lines.len() {
                let line = lines[j];
                if !buf.is_empty() {
                    buf.push('\n');
                }
                buf.push_str(line);
                for ch in line.chars() {
                    if in_str {
                        if esc {
                            esc = false;
                        } else if ch == '\\' {
                            esc = true;
                        } else if ch == '"' {
                            in_str = false;
                        }
                    } else if ch == '"' {
                        in_str = true;
                    } else if ch == '{' {
                        depth += 1;
                    } else if ch == '}' {
                        depth = depth.saturating_sub(1);
                    }
                }
                j += 1;
                if depth == 0 {
                    break;
                }
            }
            if let Ok(obj) = serde_json::from_str::<Value>(&buf) {
                meta.entry(route).or_insert(obj);
            }
            i = j;
            continue;
        }
        i += 1;
    }
    meta
}

fn pretty_gateway_suffix(gateway: &str) -> &'static str {
    match gateway {
        "opencode-go" => "Go",
        "kimi-for-coding" | "kimi-code-plan-global" | "kimi-code-plan-cn" => "For Coding",
        "openrouter" => "OpenRouter",
        "anthropic" => "Anthropic",
        "openai" => "OpenAI",
        "opencode" => "Zen",
        _ => "",
    }
}

fn is_zero_cost(meta: &Value) -> bool {
    let Some(cost) = meta.get("cost") else {
        return false;
    };
    let input = cost.get("input").and_then(Value::as_f64);
    let output = cost.get("output").and_then(Value::as_f64);
    matches!((input, output), (Some(i), Some(o)) if i == 0.0 && o == 0.0)
}

fn extract_supported_efforts(meta: &Value) -> Option<Vec<String>> {
    let variants = meta.get("variants")?.as_object()?;
    let canonical = ["minimal", "low", "medium", "high", "xhigh", "max"];
    let mut ordered: Vec<String> = canonical
        .iter()
        .filter(|&&lvl| variants.contains_key(lvl))
        .map(|&lvl| lvl.to_string())
        .collect();
    for k in variants.keys() {
        if !ordered.iter().any(|existing| existing == k) {
            ordered.push(k.clone());
        }
    }
    Some(ordered)
}

/// Choisit un `defaultModel` garanti présent dans `models` :
/// 1) modèle explicitement configuré dans `~/.config/opencode/opencode.json(c)` ;
/// 2) `fallback` historique (`opencode-go/kimi-k3`) s'il est disponible ;
/// 3) meilleur modèle authentifié non-gratuit (`opencode-go/*` d'abord, puis autres) ;
/// 4) meilleur modèle gratuit disponible (`opencode/*-free`, `big-pickle`, etc.).
fn choose_default_model(models: &[String], configured: Option<&str>, fallback: &str) -> String {
    if models.is_empty() {
        return fallback.to_string();
    }
    let has = |candidate: &str| models.iter().any(|m| m == candidate);
    if let Some(cfg) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        if has(cfg) {
            return cfg.to_string();
        }
    }
    if has(fallback) {
        return fallback.to_string();
    }
    const PREFERRED_PAID: &[&str] = &[
        "opencode-go/kimi-k3.1-pro",
        "opencode-go/glm-5.3",
        "opencode-go/gpt-6-luna",
        "opencode-go/gemini-4-argon",
        "opencode-go/grok-4.7",
        "opencode-go/deepseek-v4-pro",
        "opencode-go/minimax-m3",
    ];
    for &cand in PREFERRED_PAID {
        if has(cand) {
            return cand.to_string();
        }
    }
    let is_free_id = |id: &str| {
        id.ends_with("-free") || id.ends_with(":free") || id == "opencode/big-pickle"
    };
    if let Some(go_paid) = models
        .iter()
        .find(|id| id.starts_with("opencode-go/") && !is_free_id(id))
    {
        return go_paid.clone();
    }
    if let Some(any_paid) = models.iter().find(|id| !is_free_id(id)) {
        return any_paid.clone();
    }
    const PREFERRED_FREE: &[&str] = &[
        "opencode/deepseek-v4.1-flash-free",
        "opencode/mimo-v2.6-flash-free",
        "opencode/nemotron-3.5-super-vl-free",
        "opencode/big-pickle",
    ];
    for &cand in PREFERRED_FREE {
        if has(cand) {
            return cand.to_string();
        }
    }
    models[0].clone()
}

fn read_configured_opencode_model() -> Option<String> {
    let config_root = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))?;
    let dir = config_root.join("opencode");
    for name in ["opencode.json", "opencode.jsonc"] {
        let path = dir.join(name);
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let cleaned: String = raw
            .lines()
            .map(|l| {
                let t = l.trim_start();
                if t.starts_with("//") { "" } else { l }
            })
            .collect::<Vec<_>>()
            .join("\n");
        if let Ok(val) = serde_json::from_str::<Value>(&cleaned) {
            if let Some(m) = val.get("model").and_then(Value::as_str).filter(|s| s.contains('/')) {
                return Some(m.to_string());
            }
        }
    }
    None
}

/// Un identifiant de modèle renvoyé par opencode n'est pas un nom de modèle
/// plat : c'est une route. Le premier segment est la passerelle
/// (`opencode`, `openrouter`, `kimi-for-coding`…), un éventuel segment
/// intermédiaire est l'éditeur (`z-ai`, `deepseek`…), et le reste est le nom
/// du modèle. `id` reste la chaîne d'origine exacte — c'est elle qu'on
/// renvoie au CLI — alors que `leaf` sert seulement à l'affichage.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutedModel {
    pub id: String,
    pub gateway: String,
    pub vendor: Option<String>,
    pub leaf: String,
    pub free: bool,
}

/// Découpe un identifiant routé unique. `id` est toujours la ligne complète
/// et inchangée ; seul `leaf` perd le suffixe `:free`/`-free`. Au-delà de
/// trois segments, tout le reste (avec ses slashes) atterrit dans `leaf` —
/// on ne perd jamais d'information, quitte à afficher un nom long.
fn split_routed_model(id: &str) -> RoutedModel {
    let (sans_suffixe, free) = if let Some(s) = id.strip_suffix(":free") {
        (s, true)
    } else if let Some(s) = id.strip_suffix("-free") {
        (s, true)
    } else {
        (id, false)
    };
    let mut segments = sans_suffixe.splitn(3, '/');
    let gateway = segments.next().unwrap_or_default().to_string();
    let second = segments.next();
    let third = segments.next();
    let (vendor, leaf) = match (second, third) {
        (Some(v), Some(l)) => (Some(v.to_string()), l.to_string()),
        (Some(v), None) => (None, v.to_string()),
        // Inatteignable : `filtered_catalog_lines` ne laisse passer que des
        // lignes contenant au moins un `/` (garantie `line.contains('/')`),
        // donc `segments.next()` après le premier renvoie toujours `Some`.
        // Ce bras existe seulement pour l'exhaustivité du match.
        (None, _) => (None, String::new()),
    };
    RoutedModel {
        id: id.to_string(),
        gateway,
        vendor,
        leaf,
        free,
    }
}

pub fn parse_routed_models(output: &str) -> Vec<RoutedModel> {
    let verbose = parse_verbose_metadata(output);
    filtered_catalog_lines(output)
        .map(|line| {
            let mut r = split_routed_model(line);
            if !r.free {
                if let Some(meta) = verbose.get(&r.id) {
                    if is_zero_cost(meta) {
                        r.free = true;
                    }
                }
            }
            r
        })
        .collect()
}

/// Construit la charge utile de `dynamic_models` à partir de la sortie brute
/// d'`opencode models` (simple ou `--verbose`). Factorisé hors de `dynamic_models`
/// pour que le test exerce exactement le même chemin de construction.
///
/// Additif, jamais substitutif : `models` reste le tableau plat de chaînes
/// déjà consommé par le picker et `Chat.tsx` — **inchangé**. `routes`,
/// `modelLabels` et `modelReasoning` enrichissent l'affichage et les paliers
/// d'effort modèle par modèle quand `--verbose` est disponible.
fn build_dynamic_models_payload(output: &str, default_model: &str) -> Option<Value> {
    let models = parse_model_catalog(output);
    if models.is_empty() {
        return None;
    }
    let routes = parse_routed_models(output);
    let verbose = parse_verbose_metadata(output);

    let mut base_name_counts: HashMap<String, usize> = HashMap::new();
    let mut clean_names: HashMap<String, String> = HashMap::new();
    for route in &routes {
        if let Some(name) = verbose
            .get(&route.id)
            .and_then(|m| m.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let stripped = name.strip_prefix("OpenCode/").unwrap_or(name).trim().to_string();
            *base_name_counts.entry(stripped.to_lowercase()).or_insert(0) += 1;
            clean_names.insert(route.id.clone(), stripped);
        }
    }

    let mut model_labels = serde_json::Map::new();
    let mut model_reasoning = serde_json::Map::new();

    for route in &routes {
        if let Some(base_name) = clean_names.get(&route.id) {
            let duplicate = base_name_counts
                .get(&base_name.to_lowercase())
                .copied()
                .unwrap_or(0)
                > 1;
            let suffix = pretty_gateway_suffix(&route.gateway);
            let always_tag = matches!(
                route.gateway.as_str(),
                "opencode-go" | "kimi-for-coding" | "kimi-code-plan-global" | "kimi-code-plan-cn"
            );
            let mut label = if (always_tag || duplicate) && !suffix.is_empty() {
                format!("{base_name} · {suffix}")
            } else if duplicate {
                format!("{base_name} · {}", route.gateway)
            } else {
                base_name.clone()
            };
            if route.free && !label.to_lowercase().contains("free") && !always_tag {
                label.push_str(" · Free");
            }
            model_labels.insert(route.id.clone(), Value::String(label));
        }

        if let Some(meta) = verbose.get(&route.id) {
            if let Some(efforts) = extract_supported_efforts(meta) {
                let default_effort = if efforts.iter().any(|e| e == "medium") {
                    "medium"
                } else {
                    efforts.first().map(String::as_str).unwrap_or("")
                };
                model_reasoning.insert(
                    route.id.clone(),
                    json!({
                        "supported_efforts": efforts,
                        "default_effort": default_effort,
                    }),
                );
            }
        }
    }

    let mut payload = json!({
        "models": models,
        "routes": routes,
        "defaultModel": default_model,
        "modelReasoning": Value::Object(model_reasoning),
    });
    if !model_labels.is_empty() {
        payload["modelLabels"] = Value::Object(model_labels);
    }
    Some(payload)
}

pub struct OpenCodeProvider {
    bin: PathBuf,
    runs: Mutex<HashMap<String, Child>>,
    acp: AcpServer,
    acp_state: Mutex<AcpState>,
    /// thread_id → sessionId ACP du tour en cours (pour interrupt).
    active_turns: Mutex<HashMap<String, String>>,
    model_catalog: Mutex<Option<CachedModelCatalog>>,
    /// Arguments du serveur ACP (`acp` ; un fixture en test).
    acp_args: Vec<String>,
    /// Fenêtre de SILENCE tolérée pendant un `session/prompt` (`turn_idle`,
    /// même filet que claude/codex/kimi). Avant l'audit du 2026-10-18
    /// (problème 31), un OpenCode vivant mais muet laissait le tour « en
    /// cours » pour toujours : la requête n'avait aucune borne.
    idle: Duration,
}

impl OpenCodeProvider {
    pub fn new() -> Option<Self> {
        resolve_bin().map(|bin| Self::with_command(bin, vec!["acp".into()]))
    }

    pub(crate) fn with_command(bin: PathBuf, acp_args: Vec<String>) -> Self {
        let acp = AcpServer::new(LABEL);
        // Politique du plan 045 conservée PAR OpenCode (plan 046 §2.4) :
        // le client générique n'auto-approuve plus rien, c'est ce handler
        // par défaut qui porte la parité `--auto` du chemin legacy
        // (le catalogue déclare toujours `permissions:false`).
        acp.set_default_server_handler(opencode_server_policy());
        Self {
            bin,
            runs: Mutex::new(HashMap::new()),
            acp,
            acp_state: Mutex::new(AcpState::default()),
            active_turns: Mutex::new(HashMap::new()),
            model_catalog: Mutex::new(None),
            acp_args,
            idle: crate::turn_idle::idle_from_env(),
        }
    }

    /// Fenêtre d'inactivité injectée sur l'instance (tests du filet).
    #[cfg(test)]
    fn with_idle(mut self, idle: Duration) -> Self {
        self.idle = idle;
        self
    }
}

/// Auto-approbation `allow_once` (sinon la première option, sinon refus sûr) ;
/// toute autre méthode serveur→client ⇒ `Null` ⇒ -32601 côté client générique.
fn opencode_server_policy() -> ServerRequestHandler {
    Arc::new(|method: String, params: Value| {
        Box::pin(async move {
            if method != "session/request_permission" {
                return Value::Null;
            }
            let options = params.get("options").and_then(Value::as_array);
            let picked = options.and_then(|opts| {
                opts.iter()
                    .find(|o| o.get("kind").and_then(Value::as_str) == Some("allow_once"))
                    .or_else(|| opts.first())
            });
            match picked.and_then(|o| o.get("optionId")).cloned() {
                Some(option_id) => {
                    json!({"outcome": {"outcome": "selected", "optionId": option_id}})
                }
                None => json!({"outcome": {"outcome": "cancelled"}}),
            }
        })
    })
}

/// `currentValue` de l'option `category=="model"` d'une réponse
/// session/new|load (forme vérifiée par sonde, plan 045).
fn current_model_of(result: &Value) -> Option<String> {
    result
        .get("configOptions")
        .and_then(|v| v.as_array())?
        .iter()
        .find(|o| o.get("category").and_then(|c| c.as_str()) == Some("model"))
        .and_then(|o| o.get("currentValue"))
        .and_then(|v| v.as_str())
        .map(str::to_string)
}

fn session_model_options_of(result: &Value) -> HashSet<String> {
    result
        .get("configOptions")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .find(|o| o.get("category").and_then(Value::as_str) == Some("model"))
        })
        .and_then(|o| o.get("options"))
        .and_then(Value::as_array)
        .map(|opts| {
            opts.iter()
                .filter_map(|opt| opt.get("value").and_then(Value::as_str).map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

impl OpenCodeProvider {
    /// Lance la CLI si elle ne vit pas, sur un port choisi : sans lui, Atelier
    /// ne saurait pas où écouter son serveur local. Une CLI qui refuse le port
    /// s'arrête aussitôt, et repart sans lui.
    async fn start(&self) -> Result<(), AcpRpcError> {
        let params = json!({
            "protocolVersion": 1,
            "clientCapabilities": {
                "fs": {"readTextFile": false, "writeTextFile": false},
                "terminal": false
            }
        });
        if let Some(port) = free_port().filter(|_| self.acp_args == ["acp"]) {
            let args = ["acp", "--port", &port.to_string()].map(str::to_string);
            let begun = Instant::now();
            match self.acp.ensure(&self.bin, &args, params.clone()).await {
                Err(_) if begun.elapsed() < self.acp.init_timeout() => {}
                started => return started.map(drop),
            }
        }
        self.acp.ensure(&self.bin, &self.acp_args, params).await.map(drop)
    }

    /// Le serveur local, si la CLI en vie a accepté le port.
    async fn local_server(&self) -> Option<LocalServer> {
        LocalServer::at(&self.acp.argument("--port").await?)
    }

    /// Chemin ACP complet. `Err` = échec de HANDSHAKE (spawn/initialize/
    /// ouverture de session) ⇒ repli legacy chez l'appelant. Une erreur en
    /// cours de tour ne déclenche PAS de repli (décision 7 du plan 045) :
    /// elle devient `{kind:"error"}` + `SendResult{ok:false}` dans le Ok.
    async fn send_acp(&self, req: &SendRequest, cwd: &str) -> Result<SendResult, String> {
        let _tour = self.acp.tour();
        self.start().await?;

        {
            let mut st = self.acp_state.lock().await;
            let generation = self.acp.generation();
            if st.generation != generation {
                *st = AcpState {
                    generation,
                    ..Default::default()
                };
            }
        }

        let sid = match self.open_session(req, cwd).await? {
            Ouverture::Prete(sid) => sid,
            Ouverture::Perdue(sid) => return Ok(SendResult::session_gone(sid)),
        };
        req.lier_session(&sid).await?;
        self.align_model(&sid, req.model.as_deref()).await;
        // req.effort : pas d'équivalent ACP (décision 3 du plan 045) — ignoré.
        let server = self.local_server().await;
        let text = opencode_commands::text(server.as_ref(), &sid, cwd, req).await;

        let state = Arc::new(StdMutex::new((
            TurnCtx::default(),
            TurnEmitter::new(req.on_event.clone()),
        )));
        let handler_state = Arc::clone(&state);
        let activity = crate::turn_idle::TurnActivity::new();
        let handler_activity = activity.clone();
        let handler: SessionUpdateHandler = Arc::new(move |update: &Value| {
            handler_activity.bump();
            let mut guard = handler_state.lock().unwrap();
            let (ctx, emitter) = &mut *guard;
            ctx.trouble = None;
            let events = map_session_update(update, ctx);
            handler_activity.follow_tools(ctx.tools.open());
            for ev in events {
                emitter.emit(ev);
            }
        });
        self.acp.set_session_handler(&sid, handler).await;
        self.active_turns
            .lock()
            .await
            .insert(req.thread_id.clone(), sid.clone());
        let listening = match &server {
            Some(server) => {
                let state = Arc::clone(&state);
                let heard = move |heard: Heard| {
                    let (ctx, emitter) = &mut *state.lock().unwrap();
                    emitter.emit(heard.tell(ctx));
                };
                Some(server.listen(cwd, &sid, heard).await)
            }
            None => None,
        };

        // Seul un SILENCE complet de `idle` (aucune notification de session)
        // interrompt le tour ; un tour long qui parle continue. Les essais
        // ratés d'OpenCode ne comptent pas : il les refait sans fin. Il approuve
        // seul ses permissions (politique ci-dessus) : aucune attente humaine à
        // exclure du décompte.
        let fin = acp_session::prompt(
            &self.acp,
            &sid,
            json!([{"type": "text", "text": text}]),
            self.idle,
            &activity,
            &*req.is_cancelled,
        )
        .await;
        drop(listening);
        if fin.fermee {
            self.acp_state.lock().await.loaded_sessions.remove(&sid);
        }
        self.acp.clear_session_handler(&sid).await;
        self.active_turns.lock().await.remove(&req.thread_id);

        Ok(acp_session::conclure(sid, fin, &state, LABEL, |echec| echec.dit_par(LABEL)))
    }

    /// session/load si un sessionId existe, sinon session/new. Refusé avec le
    /// process vivant (fil déplacé, session effacée), la session est perdue :
    /// en rouvrir une ici rendait l'agent amnésique sans le dire.
    async fn open_session(&self, req: &SendRequest, cwd: &str) -> Result<Ouverture, String> {
        let servers = atelier_mcp_servers(req.atelier_mcp.as_ref());
        let empreinte = atelier_mcp_fingerprint(&servers);
        if let Some(sid) = req.session_id.as_ref().filter(|s| !s.is_empty()) {
            // Voie rapide : session déjà chargée AVEC la même déclaration MCP.
            // La condition portait sur `req.atelier_mcp.is_none()`, morte
            // depuis que le serveur atelier part sur tout fil — un
            // `session/load` par envoi, avec échec dur au moindre problème de
            // transport.
            let already = self
                .acp_state
                .lock()
                .await
                .loaded_sessions
                .get(sid.as_str())
                == Some(&empreinte);
            if already {
                return Ok(Ouverture::Prete(sid.clone()));
            }
            match self
                .acp
                .request(
                    "session/load",
                    json!({"sessionId": sid, "cwd": cwd, "mcpServers": servers}),
                    Some(30_000),
                )
                .await
            {
                Ok(result) => {
                    let mut st = self.acp_state.lock().await;
                    st.loaded_sessions.insert(sid.clone(), empreinte);
                    if let Some(m) = current_model_of(&result) {
                        st.session_model.insert(sid.clone(), m);
                    }
                    let opts = session_model_options_of(&result);
                    if !opts.is_empty() {
                        st.session_options.insert(sid.clone(), opts);
                    }
                    return Ok(Ouverture::Prete(sid.clone()));
                }
                Err(e) => {
                    // Auth, réseau ou process mort ne disent rien de la
                    // session (plan 046 §2.1) : elle se reprendra.
                    if e.transport || e.is_auth_required() || !self.acp.is_alive().await {
                        return Err(format!("session/load: {e}"));
                    }
                    eprintln!("[opencode] session/load refusé ({sid}) : {e}");
                    return Ok(Ouverture::Perdue(sid.clone()));
                }
            }
        }
        let result = self
            .acp
            .request(
                "session/new",
                json!({"cwd": cwd, "mcpServers": servers}),
                Some(30_000),
            )
            .await?;
        let sid = result
            .get("sessionId")
            .and_then(|v| v.as_str())
            .ok_or("session/new sans sessionId")?
            .to_string();
        let mut st = self.acp_state.lock().await;
        st.loaded_sessions.insert(sid.clone(), empreinte);
        if let Some(m) = current_model_of(&result) {
            st.session_model.insert(sid.clone(), m);
        }
        let opts = session_model_options_of(&result);
        if !opts.is_empty() {
            st.session_options.insert(sid.clone(), opts);
        }
        Ok(Ouverture::Prete(sid))
    }

    /// Alignement modèle best-effort — `modelId` = chaîne catalogue telle
    /// quelle (vérifié par sonde) ; un refus n'interrompt jamais le tour.
    async fn align_model(&self, sid: &str, model: Option<&str>) {
        let Some(model) = model.filter(|m| !m.is_empty()) else {
            return;
        };
        let (known, allowed) = {
            let st = self.acp_state.lock().await;
            let known = st.session_model.get(sid).cloned();
            let allowed = st
                .session_options
                .get(sid)
                .map(|opts| opts.is_empty() || opts.contains(model))
                .unwrap_or(true);
            (known, allowed)
        };
        if known.as_deref() == Some(model) {
            return;
        }
        if !allowed {
            // Ex. repli statique `opencode-go/kimi-k3` avant que `dynamic_models`
            // n'ait répondu ou après déconnexion d'une passerelle : conserver le
            // `currentValue` valide déjà posé par `session/new`.
            return;
        }
        match request_model_alignment(&self.acp, sid, model).await {
            Ok(()) => {
                self.acp_state
                    .lock()
                    .await
                    .session_model
                    .insert(sid.to_string(), model.to_string());
            }
            Err(e) => {
                eprintln!("[opencode] alignement modèle ({model}) refusé, ignoré (best-effort): {e}");
            }
        }
    }
}

/// Pose le modèle d'une session ACP. OpenCode 1.x expose `session/set_model` ;
/// OpenCode 2 (sonde beta-17793, 2026-08-21) l'a retiré au profit de
/// `session/set_config_option {configId:"model", value}` — le repli ne se
/// déclenche QUE sur -32601 (méthode inconnue), jamais sur un refus applicatif.
async fn request_model_alignment(acp: &AcpServer, sid: &str, model: &str) -> Result<(), String> {
    let err = match acp
        .request(
            "session/set_model",
            json!({"sessionId": sid, "modelId": model}),
            Some(10_000),
        )
        .await
    {
        Ok(_) => return Ok(()),
        Err(e) => e,
    };
    if err.code != Some(-32601) {
        return Err(format!("session/set_model: {}", String::from(err)));
    }
    acp.request(
        "session/set_config_option",
        json!({"sessionId": sid, "configId": "model", "value": model}),
        Some(10_000),
    )
    .await
    .map(|_| ())
    .map_err(|e| format!("session/set_config_option: {}", String::from(e)))
}

fn resolve_bin() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("ATELIER_OPENCODE_BIN") {
        let pb = PathBuf::from(p);
        if pb.is_file() {
            return Some(pb);
        }
    }
    for name in ["opencode", "oc"] {
        if let Ok(out) = std::process::Command::new("which").arg(name).output() {
            if out.status.success() {
                let p = PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
                if !p.as_os_str().is_empty() {
                    return Some(p);
                }
            }
        }
    }
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    for rel in [".opencode/bin/opencode", ".local/bin/opencode"] {
        let p = home.join(rel);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn map_effort(effort: Option<&str>) -> Option<&'static str> {
    match effort? {
        "minimal" | "low" => Some("low"),
        "medium" => Some("medium"),
        "high" | "xhigh" | "max" => Some("high"),
        _ => None,
    }
}

#[async_trait]
impl Provider for OpenCodeProvider {
    fn id(&self) -> &str {
        "opencode"
    }
    async fn setup_probe(&self) -> Option<Value> {
        Some(crate::cli_login::opencode_probe(&self.bin).await)
    }
    fn label(&self) -> &str {
        LABEL
    }
    fn caps(&self) -> ProviderCaps {
        ProviderCaps {
            resume: true,
            steering: false,
            queue: true,
            goals: false,
            tools: true,
        }
    }
    fn models(&self) -> Vec<String> {
        vec![
            "openrouter/z-ai/glm-5.2".into(),
            "openrouter/minimax/minimax-m3".into(),
            "opencode-go/kimi-k3".into(),
            "kimi-for-coding/k3".into(),
            "openrouter/openrouter/auto".into(),
        ]
    }
    /// Repli quand le catalogue vivant n'a pas (encore) répondu : la
    /// passerelle `opencode-go` est celle qui a du crédit, alors que
    /// `kimi-for-coding` renvoie 500 sur toutes ses routes (2026-08-25).
    fn default_model(&self) -> String {
        "opencode-go/kimi-k3".into()
    }
    fn efforts(&self) -> Vec<String> {
        vec![
            "minimal".into(),
            "low".into(),
            "medium".into(),
            "high".into(),
            "xhigh".into(),
            "max".into(),
        ]
    }

    async fn dynamic_models(&self) -> Option<Value> {
        {
            let cache = self.model_catalog.lock().await;
            if let Some(cached) = cache.as_ref() {
                if cached.fetched_at.elapsed() < MODEL_CATALOG_TTL {
                    return Some(cached.value.clone());
                }
            }
        }

        // Tente d'abord `--refresh --verbose` pour tirer automatiquement les
        // nouveaux modèles depuis models.dev + lire les passerelles authentifiées,
        // avec repli immédiat hors-ligne sur le cache local (`--verbose` puis `models`).
        let candidates: &[&[&str]] = &[
            &["models", "--refresh", "--verbose"],
            &["models", "--verbose"],
            &["models"],
        ];
        let mut raw_catalog: Option<String> = None;
        for args in candidates {
            let mut command = Command::new(&self.bin);
            command
                .args(*args)
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .kill_on_drop(true);
            let Ok(Ok(output)) = tokio::time::timeout(MODEL_CATALOG_TIMEOUT, command.output()).await else {
                continue;
            };
            if !output.status.success() {
                continue;
            }
            let raw = String::from_utf8_lossy(&output.stdout).into_owned();
            if !parse_model_catalog(&raw).is_empty() {
                raw_catalog = Some(raw);
                break;
            }
        }
        let raw = raw_catalog?;
        let available = parse_model_catalog(&raw);
        let chosen_default = choose_default_model(
            &available,
            read_configured_opencode_model().as_deref(),
            &self.default_model(),
        );
        let value = build_dynamic_models_payload(&raw, &chosen_default)?;
        *self.model_catalog.lock().await = Some(CachedModelCatalog {
            fetched_at: Instant::now(),
            value: value.clone(),
        });
        Some(value)
    }

    async fn native_commands(&self, project_root: &str, start: bool) -> Vec<Value> {
        if start {
            if let Err(error) = self.start().await {
                eprintln!("[opencode] commandes : {error}");
            }
        }
        let Some(server) = self.local_server().await else { return Vec::new() };
        opencode_commands::list(&server, project_root).await.unwrap_or_else(|error| {
            eprintln!("[opencode] commandes : {error}");
            Vec::new()
        })
    }

    async fn invalidate_models(&self) {
        *self.model_catalog.lock().await = None;
        // Si aucun tour n'est actif, redémarrer `opencode acp` au prochain envoi
        // pour qu'il recharge `auth.json` (ex. nouvelle clé OpenCode Go) et
        // `models.json` rafraîchi.
        if self.active_turns.lock().await.is_empty() {
            self.acp.shutdown().await;
        }
    }

    async fn send(&self, req: SendRequest) -> SendResult {
        let cwd = match working_dir(&req.project_root).await {
            Ok(cwd) => cwd,
            Err(message) => return req.refuse(message),
        };
        match self.send_acp(&req, &cwd).await {
            Ok(r) => r,
            Err(handshake_msg) => {
                eprintln!("[opencode] handshake ACP échoué, repli run one-shot: {handshake_msg}");
                self.send_legacy(req, cwd).await
            }
        }
    }

    async fn interrupt(&self, thread_id: &str) -> bool {
        // Liaison AVANT le `if let` : en édition 2021, la garde temporaire du
        // scrutin vivrait jusqu'à la fin du bloc et tiendrait `active_turns`
        // pendant tout l'envoi de session/cancel (même motif que
        // deleteAutomation, audit 2026-10-18).
        let active = self.active_turns.lock().await.get(thread_id).cloned();
        if let Some(sid) = active {
            self.acp
                .notify("session/cancel", json!({"sessionId": sid}))
                .await;
            return true;
        }
        let run = self.runs.lock().await.remove(thread_id);
        let Some(mut child) = run else { return false };
        crate::agent_groups::terminate(&mut child).await;
        true
    }

    /// Sans son serveur local, ou s'il refuse, l'historique repart en texte.
    async fn session_until(&self, session_id: &str, cut: &Cut<'_>) -> Result<Option<Resume>, String> {
        let _tour = self.acp.tour();
        if let Err(error) = self.start().await {
            eprintln!("[opencode] session à couper hors d'atteinte : {error}");
            return Ok(None);
        }
        let Some(server) = self.local_server().await else { return Ok(None) };
        Ok(opencode_session::until(&server, session_id, cut).await.unwrap_or_else(|error| {
            eprintln!("[opencode] session non copiée ({session_id}) : {}", error.without_url());
            None
        }))
    }
}

impl OpenCodeProvider {
    /// Chemin legacy one-shot (`--pure run --format json`) — inchangé (plan
    /// 033 Porte 8), utilisé en repli quand le handshake ACP échoue.
    async fn send_legacy(&self, req: SendRequest, cwd: String) -> SendResult {
        {
            let mut runs = self.runs.lock().await;
            if let Some(mut prev) = runs.remove(&req.thread_id) {
                let _ = prev.kill().await;
            }
        }
        let mut args = vec![
            "--pure".into(),
            "run".into(),
            "--format".into(),
            "json".into(),
            "--dir".into(),
            cwd.clone(),
            "--auto".into(),
        ];
        if let Some(m) = req.model.as_ref().filter(|s| !s.is_empty()) {
            args.push("--model".into());
            args.push(m.clone());
        }
        if let Some(e) = map_effort(req.effort.as_deref()) {
            args.push("--variant".into());
            args.push(e.into());
        }
        if let Some(sid) = req.session_id.as_ref().filter(|s| !s.is_empty()) {
            args.push("--session".into());
            args.push(sid.clone());
        }
        args.push(req.prompt.clone());

        let mut cmd = Command::new(&self.bin);
        cmd.args(&args)
            .current_dir(&cwd)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .stdin(Stdio::null())
            .kill_on_drop(true);
        #[cfg(unix)]
        {
            cmd.process_group(0);
        }

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return req.refuse(not_started(LABEL, &e)),
        };
        crate::agent_groups::register(child.id());
        let stdout = child.stdout.take().expect("stdout");
        let words = LastWords::of(child.stderr.take().expect("stderr"), |_| {});
        self.runs.lock().await.insert(req.thread_id.clone(), child);

        let mut rest = String::new();
        let mut reader = BufReader::new(stdout).lines();
        let mut sid = req.session_id.clone();
        let mut err_msg = None;
        let mut last_usage = json!({"context":0,"output":0,"cost":null,"turns":null});
        let mut full_text = String::new();
        // Filet d'inactivité du repli (audit 2026-10-18, problème 31) : la
        // lecture de ligne n'avait aucune borne, et `is_cancelled` n'était lu
        // qu'entre deux lignes. Un `opencode run` muet laissait le tour « en
        // cours » pour toujours. On réveille la boucle au plus toutes les
        // secondes (`next_line` est annulable sans perte), et seul un silence
        // complet de `self.idle` coupe le tour.
        let poll = self.idle.min(Duration::from_secs(1));
        let mut last_activity = Instant::now();
        let mut idle_expired = false;

        loop {
            if !idle_expired && last_activity.elapsed() >= self.idle {
                idle_expired = true;
            }
            if idle_expired || (req.is_cancelled)() {
                // Liaison avant le `if let` : la garde de `runs` ne doit pas
                // rester tenue pendant l'arrêt du process (audit 2026-10-18).
                let run = self.runs.lock().await.remove(&req.thread_id);
                if let Some(mut child) = run {
                    crate::agent_groups::terminate(&mut child).await;
                }
                if !full_text.is_empty() {
                    (req.on_event)(json!({"kind":"text","text": full_text}));
                }
                if idle_expired {
                    let message = silent(LABEL, self.idle);
                    (req.on_event)(json!({"kind": "error", "message": message}));
                    return SendResult {
                        session_id: sid,
                        ok: false,
                        error: Some(message),
                    };
                }
                (req.on_event)(
                    json!({"kind":"done","ok": false, "result": full_text, "usage": last_usage}),
                );
                return SendResult {
                    session_id: sid,
                    ok: false,
                    error: Some("interrupted".into()),
                };
            }
            let next = match tokio::time::timeout(poll, reader.next_line()).await {
                Ok(next) => next,
                // Rien lu pendant `poll` : revérifier l'annulation et le silence.
                Err(_) => continue,
            };
            last_activity = Instant::now();
            match next {
                Ok(Some(line)) => {
                    let (events, r) = parse_opencode_jsonl(&format!("{line}\n"), &rest);
                    rest = r;
                    for ev in events {
                        if let Some(s) = ev.get("sessionId").and_then(|v| v.as_str()) {
                            sid = Some(s.to_string());
                        }
                        let kind = ev.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                        if kind == "delta" {
                            if let Some(t) = ev.get("text").and_then(|v| v.as_str()) {
                                full_text.push_str(t);
                            }
                        }
                        if kind == "usage" {
                            if let Some(u) = ev.get("usage") {
                                last_usage = u.clone();
                            }
                        }
                        // Se dit à la fin, après ce qui a été écrit.
                        if kind == "error" {
                            err_msg = ev["message"].as_str().map(str::to_string);
                            continue;
                        }
                        (req.on_event)(ev);
                    }
                }
                Ok(None) => break,
                Err(e) => {
                    err_msg = Some(format!("La sortie de {LABEL} est illisible : {e}"));
                    break;
                }
            }
        }

        // Même motif : ne pas tenir `runs` pendant l'attente de fin du process.
        let run = self.runs.lock().await.remove(&req.thread_id);
        match run {
            // Stop a déjà pris le programme.
            None => err_msg = Some("interrupted".into()),
            Some(mut child) => match tokio::time::timeout(Duration::from_secs(2), child.wait()).await {
                Ok(Ok(status)) if !status.success() && err_msg.is_none() => {
                    err_msg = Some(exited(LABEL, Some(status), &words.read().await));
                }
                Ok(_) => {}
                Err(_) => crate::agent_groups::terminate(&mut child).await,
            },
        }

        if !full_text.is_empty() {
            (req.on_event)(json!({"kind":"text","text": full_text}));
        }
        (req.on_event)(match &err_msg {
            None => json!({"kind":"done","ok":true,"result": full_text, "usage": last_usage}),
            Some(message) => json!({"kind":"error","message": message, "usage": last_usage}),
        });
        SendResult { session_id: sid, ok: err_msg.is_none(), error: err_msg }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn parses_and_deduplicates_opencode_model_catalog() {
        let models = parse_model_catalog(
            "opencode/glm-5.2\nopenrouter/z-ai/glm-5.2\n\nwarning ignored\nopencode/glm-5.2\n",
        );
        assert_eq!(models, vec!["opencode/glm-5.2", "openrouter/z-ai/glm-5.2"]);
    }

    #[test]
    fn decoupe_une_route_a_deux_segments() {
        let r = parse_routed_models("opencode/glm-5.2\n");
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].id, "opencode/glm-5.2");
        assert_eq!(r[0].gateway, "opencode");
        assert_eq!(r[0].vendor, None);
        assert_eq!(r[0].leaf, "glm-5.2");
        assert!(!r[0].free);
    }

    #[test]
    fn decoupe_une_route_a_trois_segments() {
        let r = parse_routed_models("openrouter/z-ai/glm-5.2\n");
        assert_eq!(r[0].gateway, "openrouter");
        assert_eq!(r[0].vendor, Some("z-ai".to_string()));
        assert_eq!(r[0].leaf, "glm-5.2");
    }

    #[test]
    fn detecte_le_suffixe_gratuit() {
        let r = parse_routed_models("openrouter/deepseek/deepseek-v4:free\n");
        assert!(r[0].free);
        assert_eq!(r[0].leaf, "deepseek-v4", "le suffixe ne fait pas partie du nom");
        assert_eq!(
            r[0].id, "openrouter/deepseek/deepseek-v4:free",
            "l'id reste EXACT"
        );
    }

    #[test]
    fn plus_de_trois_segments_le_reste_va_dans_la_feuille() {
        // Rien n'interdit à une passerelle d'ajouter des niveaux. On ne perd rien.
        let r = parse_routed_models("openrouter/a/b/c-1.0\n");
        assert_eq!(r[0].gateway, "openrouter");
        assert_eq!(r[0].vendor, Some("a".to_string()));
        assert_eq!(r[0].leaf, "b/c-1.0");
    }

    #[test]
    fn applique_les_memes_filtres_que_le_catalogue_existant() {
        // Mêmes rejets que parse_model_catalog : vide, sans slash, avec espace,
        // avec ://, trop long, et dédoublonnage.
        let entree = "\n\
            sans-slash\n\
            avec espace/modele\n\
            https://exemple.dev/modele\n\
            opencode/glm-5.2\n\
            opencode/glm-5.2\n";
        let r = parse_routed_models(entree);
        assert_eq!(r.len(), 1, "un seul survivant, dédoublonné");
        assert_eq!(r[0].id, "opencode/glm-5.2");
    }

    #[test]
    fn respecte_le_plafond_du_catalogue() {
        let entree: String = (0..6_000).map(|i| format!("openrouter/v/m{i}\n")).collect();
        assert_eq!(parse_routed_models(&entree).len(), MAX_CATALOG_MODELS);
    }

    #[test]
    fn accord_avec_parse_model_catalog() {
        // Les deux fonctions doivent voir exactement les mêmes lignes : si elles
        // divergent, le tableau `models` et les routes décrivent deux mondes.
        let entree = "opencode/glm-5.2\nopenrouter/z-ai/glm-5.2\nsans-slash\n";
        let plats = parse_model_catalog(entree);
        let routes = parse_routed_models(entree);
        assert_eq!(plats.len(), routes.len());
        for (plat, route) in plats.iter().zip(routes.iter()) {
            assert_eq!(plat, &route.id);
        }
    }

    #[test]
    fn suffixe_freedom_n_est_pas_un_faux_positif_gratuit() {
        // "model-freedom" ne se termine PAS par "-free" : ses 5 derniers
        // caractères sont "eedom". `strip_suffix("-free")` compare la chaîne
        // exacte, donc aucun déclenchement — ce test verrouille ce
        // comportement plutôt que de le laisser reposer sur la lecture du
        // code.
        let r = parse_routed_models("openrouter/x/model-freedom\n");
        assert!(
            !r[0].free,
            "«-freedom» ne doit pas être confondu avec le suffixe «-free»"
        );
        assert_eq!(r[0].leaf, "model-freedom");
        assert_eq!(r[0].id, "openrouter/x/model-freedom");
    }

    #[test]
    fn route_a_deux_segments_avec_suffixe_gratuit() {
        // Combine les deux axes qu'aucun test existant ne croisait : une
        // route à DEUX segments (donc `vendor: None`) ET un suffixe gratuit.
        let r = parse_routed_models("kimi-for-coding/k3:free\n");
        assert_eq!(r[0].gateway, "kimi-for-coding");
        assert_eq!(r[0].vendor, None);
        assert_eq!(r[0].leaf, "k3");
        assert!(r[0].free);
    }

    #[test]
    fn vendor_absent_se_serialise_en_null_jamais_omis() {
        // Vérifié plutôt que déduit : `vendor: Option<String>` n'a pas de
        // `skip_serializing_if` sur `RoutedModel`, donc `None` se sérialise
        // en `null` — le champ reste présent dans le JSON, il n'est jamais
        // absent. Ça détermine comment TypeScript doit le déclarer
        // (`vendor: string | null`, pas un champ optionnel).
        let r = parse_routed_models("opencode/glm-5.2\n");
        let value = serde_json::to_value(&r[0]).expect("sérialisation");
        let obj = value.as_object().expect("objet JSON");
        assert!(
            obj.contains_key("vendor"),
            "le champ vendor doit être présent, pas omis"
        );
        assert_eq!(obj.get("vendor"), Some(&Value::Null));
    }

    #[test]
    fn dynamic_models_expose_models_et_routes_alignes() {
        // La vérification la plus importante de ce lot : `models` (tableau
        // plat, inchangé) et `routes` (tableau d'objets, nouveau) doivent
        // décrire EXACTEMENT les mêmes identifiants, dans le même ordre. Si
        // models[i] != routes[i].id pour un seul indice, les deux vues
        // divergent silencieusement.
        let sortie = "opencode/glm-5.2\nopenrouter/z-ai/glm-5.2\nkimi-for-coding/k3:free\n";
        let value = build_dynamic_models_payload(sortie, "kimi-for-coding/k3")
            .expect("catalogue non vide ⇒ Some");
        let models = value["models"].as_array().expect("models est un tableau");
        let routes = value["routes"].as_array().expect("routes est un tableau");
        assert_eq!(models.len(), 3);
        assert_eq!(models.len(), routes.len());
        for (i, (m, r)) in models.iter().zip(routes.iter()).enumerate() {
            assert_eq!(
                m.as_str(),
                r["id"].as_str(),
                "models[{i}] doit correspondre à routes[{i}].id"
            );
        }
        assert_eq!(value["defaultModel"], json!("kimi-for-coding/k3"));
        // `models` reste un tableau de CHAÎNES — pas d'objets — pour ne pas
        // casser le picker existant.
        assert!(models.iter().all(Value::is_string));
    }

    #[test]
    fn dynamic_models_payload_absent_si_catalogue_vide() {
        let value = build_dynamic_models_payload("sans-slash\navec espace/x\n", "peu-importe");
        assert!(value.is_none());
    }

    /// Sonde réelle (spawn `opencode models`, ~15-30 s) : le catalogue vivant
    /// doit remonter, sinon le picker retombe sur le repli en dur.
    #[tokio::test]
    #[ignore = "spawn le vrai CLI opencode, lent et dépendant du réseau"]
    async fn sonde_catalogue_vivant_remonte_les_passerelles() {
        let Some(provider) = OpenCodeProvider::new() else {
            return;
        };
        let value = provider
            .dynamic_models()
            .await
            .expect("le catalogue vivant doit répondre sous MODEL_CATALOG_TIMEOUT");
        let models: Vec<&str> = value["models"]
            .as_array()
            .expect("models")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert!(models.len() > 100, "catalogue tronqué: {}", models.len());
        assert!(models.iter().any(|id| id.starts_with("opencode-go/")));
    }

    #[test]
    fn fallback_models_include_authenticated_kimi_k3_route() {
        let Some(provider) = OpenCodeProvider::new() else {
            return;
        };
        let models = provider.models();
        assert!(models.iter().any(|id| id == "opencode-go/kimi-k3"));
        assert!(models.iter().any(|id| id == "kimi-for-coding/k3"));
        // Le défaut vise la passerelle qui répond, pas celle qui est HS.
        assert_eq!(provider.default_model(), "opencode-go/kimi-k3");
    }

    /// Politique plan 045 portée par OpenCode (déplacée du client générique,
    /// plan 046 §2.4) — mêmes cas que les anciens tests d'acp_rpc.
    #[tokio::test]
    async fn policy_auto_allow_once() {
        let policy = opencode_server_policy();
        let r = policy(
            "session/request_permission".into(),
            json!({"options":[
                {"optionId":"reject","kind":"reject_once","name":"Reject"},
                {"optionId":"once","kind":"allow_once","name":"Allow once"}
            ]}),
        )
        .await;
        assert_eq!(r["outcome"]["outcome"], "selected");
        assert_eq!(r["outcome"]["optionId"], "once");
    }

    #[tokio::test]
    async fn policy_sans_allow_once_prend_la_premiere() {
        let policy = opencode_server_policy();
        let r = policy(
            "session/request_permission".into(),
            json!({"options":[{"optionId":"always","kind":"allow_always"}]}),
        )
        .await;
        assert_eq!(r["outcome"]["optionId"], "always");
    }

    #[tokio::test]
    async fn policy_sans_options_cancelled() {
        let policy = opencode_server_policy();
        let r = policy("session/request_permission".into(), json!({})).await;
        assert_eq!(r["outcome"]["outcome"], "cancelled");
    }

    #[tokio::test]
    async fn policy_methode_inconnue_null_donc_32601() {
        let policy = opencode_server_policy();
        let r = policy("fs/read_text_file".into(), json!({"path":"/x"})).await;
        assert!(r.is_null(), "Null ⇒ -32601 émis par le client générique");
    }

    /// E2E réel (réseau + auth opencode requis) — plan 045 Step 7.4 :
    /// `cargo test -p atelier-providers --manifest-path rust/Cargo.toml \
    ///  --locked -- --ignored opencode_acp_e2e`
    #[tokio::test]
    #[ignore = "réseau + auth opencode requis"]
    async fn opencode_acp_e2e() {
        let Some(p) = OpenCodeProvider::new() else {
            panic!("binaire opencode introuvable");
        };
        let events: Arc<StdMutex<Vec<Value>>> = Arc::new(StdMutex::new(vec![]));
        let sink = Arc::clone(&events);
        let req = SendRequest {
            additional_directories: Vec::new(),
            thread_id: "t-e2e-045".into(),
            turn_id: "turn-1".into(),
            prompt: "Réponds exactement: ok".into(),
            inputs: None,
            project_root: std::env::temp_dir().to_string_lossy().into_owned(),
            session_id: None,
            model: None,
            effort: None,
            fast_mode: false,
            permission_mode: None,
            on_event: Arc::new(move |ev| sink.lock().unwrap().push(ev)),
            on_session_opened: None,
            on_interaction: None,
            is_cancelled: Arc::new(|| false),
            consigne: None,
            goal: None,
            atelier_mcp: None,
            ..Default::default()
        };
        let res = p.send(req).await;
        assert!(res.ok, "tour en échec: {:?}", res.error);
        assert!(
            res.session_id.as_deref().unwrap_or("").starts_with("ses_"),
            "session_id ACP attendu (ses_…), reçu {:?} — le repli legacy a probablement pris le relais",
            res.session_id
        );
        let evs = events.lock().unwrap();
        assert!(evs.iter().any(|e| e["kind"] == "delta"), "aucun delta reçu");
        let done = evs
            .iter()
            .find(|e| e["kind"] == "done")
            .expect("pas de done");
        assert!(
            done["usage"]["window"].as_u64().unwrap_or(0) > 0,
            "usage.window absent (usage_update non absorbé ?)"
        );
    }

    // ------------------------------------------------------------------
    // Alignement modèle contre le fixture ACP partagé (fake_kimi_acp.mts).
    // Mode nominal = contrat OpenCode 2 : session/set_model → -32601,
    // sélection via session/set_config_option {configId:"model", value}.
    // Mode set_model = contrat v1 : session/set_model accepté.

    fn node_bin() -> Option<PathBuf> {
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

    const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake_kimi_acp.mts");

    /// Spawn le fixture ; None (skip bruyant) si node est introuvable.
    /// Le mode passe en argv — jamais par env (tests parallèles).
    async fn fixture_server(mode: &str) -> Option<AcpServer> {
        let node = node_bin().or_else(|| {
            eprintln!("SKIP: node introuvable pour le fixture ACP");
            None
        })?;
        let server = AcpServer::new("fake-opencode");
        server
            .ensure(
                &node,
                &[FIXTURE.to_string(), mode.to_string()],
                json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {
                        "fs": {"readTextFile": false, "writeTextFile": false},
                        "terminal": false
                    }
                }),
            )
            .await
            .expect("handshake fixture");
        Some(server)
    }

    async fn fixture_session(server: &AcpServer) -> String {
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

    fn fixture_provider(idle: Duration) -> Option<OpenCodeProvider> {
        Some(OpenCodeProvider::with_command(node_bin()?, vec![FIXTURE.into(), "nominal".into()]).with_idle(idle))
    }

    async fn tour_fixture(p: &OpenCodeProvider, thread: &str, prompt: &str) -> (SendResult, Vec<Value>) {
        let events: Arc<StdMutex<Vec<Value>>> = Arc::new(StdMutex::new(vec![]));
        let sink = Arc::clone(&events);
        let req = SendRequest {
            additional_directories: Vec::new(),
            thread_id: thread.into(),
            turn_id: "turn-1".into(),
            prompt: prompt.into(),
            inputs: None,
            project_root: "/tmp".into(),
            session_id: None,
            model: None,
            effort: None,
            fast_mode: false,
            permission_mode: None,
            on_event: Arc::new(move |ev| sink.lock().unwrap().push(ev)),
            on_session_opened: None,
            on_interaction: None,
            is_cancelled: Arc::new(|| false),
            consigne: None,
            goal: None,
            atelier_mcp: None,
            ..Default::default()
        };
        let res = p.send(req).await;
        let evs = events.lock().unwrap().clone();
        (res, evs)
    }

    /// Audit 2026-10-18, problème 31 : un OpenCode vivant mais muet laissait
    /// le tour « en cours » pour toujours. Il est maintenant coupé après la
    /// fenêtre d'inactivité, avec une erreur qui le dit.
    #[tokio::test]
    async fn un_cli_muet_est_coupe_par_le_filet_d_inactivite() {
        let Some(p) = fixture_provider(Duration::from_secs(1)) else {
            return;
        };
        let (res, evs) = tokio::time::timeout(Duration::from_secs(20), tour_fixture(&p, "t-oc-hang", "[hang]"))
            .await
            .expect("le tour muet doit se terminer de lui-même");
        assert!(!res.ok, "{res:?}");
        assert!(
            evs.iter().any(|e| e["kind"] == "error"
                && e["message"].as_str().is_some_and(|m| m.starts_with("OpenCode n'a donné aucun signe de vie pendant 1 s"))),
            "{evs:?}"
        );
    }

    /// OpenCode rappelle sans fin un modèle qui le refuse, et ACP n'en dit
    /// rien : l'arrêt nomme la cause.
    #[tokio::test]
    async fn un_modele_qui_refuse_sans_fin_est_nomme_a_l_arret() {
        let Some(mut p) = fixture_provider(Duration::from_secs(1)) else {
            return;
        };
        let local = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        p.acp_args.extend(["--port".to_string(), local.local_addr().unwrap().port().to_string()]);
        tokio::spawn(async move {
            let (mut visitor, _) = local.accept().await.unwrap();
            visitor.read_exact(&mut [0; 16]).await.unwrap();
            let refused = json!({"type":"session.status","properties":{"sessionID":"session_fake_1",
                "status":{"type":"retry","attempt":1,"message":"Too Many Requests","next":0}}});
            let reply = format!("HTTP/1.1 200 OK\r\n\r\ndata: {refused}\n\n");
            visitor.write_all(reply.as_bytes()).await.unwrap();
            std::future::pending::<()>().await
        });
        let (res, evs) = tour_fixture(&p, "t-oc-refus", "[hang]").await;
        let said = "OpenCode n'a rien obtenu de son modèle en 1 s, Atelier a arrêté sa réponse. Limite de débit atteinte.";
        assert_eq!(res.error.as_deref(), Some(said), "{evs:?}");
        assert!(evs.contains(&json!({"kind":"heartbeat","note":"Limite de débit atteinte, nouvel essai"})), "{evs:?}");
    }

    /// Une CLI plus ancienne s'arrête devant l'option, ou un autre programme
    /// vient de prendre le port.
    #[cfg(unix)]
    #[tokio::test]
    async fn une_cli_qui_refuse_le_port_repart_sans_lui() {
        let Some(node) = node_bin() else { return };
        let dir = tempfile::tempdir().unwrap();
        for (nom, garde) in [("refuse", "case \"$*\" in *--port*) exit 1;; esac"), ("accepte", "")] {
            let bin = dir.path().join(nom);
            let script = format!("#!/bin/sh\n{garde}\nexec '{}' '{FIXTURE}' nominal \"$@\"\n", node.display());
            crate::faux_programme::ecrire(&bin, &script);
            let p = OpenCodeProvider::with_command(bin, vec!["acp".into()]).with_idle(Duration::from_secs(10));
            let (res, evs) = tour_fixture(&p, "t-oc-port", "Bonjour").await;
            assert!(res.ok, "{nom} : {res:?} {evs:?}");
            assert_eq!(res.session_id.as_deref(), Some("session_fake_1"), "{nom}");
            assert_eq!(p.acp.argument("--port").await.is_some(), nom == "accepte");
            // Personne n'écoute au port non plus : l'historique repartira en texte.
            let copie = p.session_until("session_fake_1", &Cut { kept: &[], removed: &[], branch: true }).await;
            assert!(matches!(copie, Ok(None)), "{nom} : {copie:?}");
        }
    }

    /// Un tour plus long que la fenêtre mais qui parle sans arrêt survit. Une
    /// commande muette aussi.
    #[tokio::test]
    async fn un_tour_long_qui_parle_ou_qui_calcule_n_est_pas_coupe() {
        let Some(p) = fixture_provider(Duration::from_secs(1)) else {
            return;
        };
        for (demande, fin) in [("[chatty]", "fin bavarde"), ("[calcul]", "fin calculée")] {
            let debut = std::time::Instant::now();
            let (res, evs) = tour_fixture(&p, "t-oc-long", demande).await;
            assert!(res.ok, "{demande} {res:?} {evs:?}");
            let texte: String = evs.iter().filter(|e| e["kind"] == "delta").filter_map(|e| e["text"].as_str()).collect();
            assert!(texte.contains(fin), "{texte}");
            assert!(debut.elapsed() >= Duration::from_secs(2));
        }
    }

    /// Repli `opencode run` (handshake ACP échoué) : faux binaire shell qui
    /// ignore ses arguments et exécute `corps`.
    #[cfg(unix)]
    fn legacy_provider(dir: &tempfile::TempDir, corps: &str, idle: Duration) -> OpenCodeProvider {
        let bin = dir.path().join("fake-opencode");
        crate::faux_programme::ecrire(&bin, &format!("#!/bin/sh\n{corps}\n"));
        OpenCodeProvider::with_command(bin, vec![]).with_idle(idle)
    }

    /// Une réponse du repli finit une seule fois, garde ce qui était écrit et
    /// n'est une réussite que si le programme le dit.
    #[cfg(unix)]
    #[tokio::test]
    async fn repli_run_la_fin_dit_vrai() {
        const TEXTE: &str = r#"echo '{"type":"text","part":{"text":"début"}}'"#;
        const ERREUR: &str = r#"echo '{"type":"error","error":{"message":"quota dépassé"}}'"#;
        for (corps, fin, message) in [
            (format!("echo 'plugin chargé'; {TEXTE}"), "done", None),
            (format!("{TEXTE}; {ERREUR}"), "error", Some("quota dépassé")),
            (format!("{TEXTE}; {ERREUR}; exit 1"), "error", Some("quota dépassé")),
            (format!("{TEXTE}; echo 'boum' >&2; exit 1"), "error", Some("OpenCode s'est arrêté avant d'avoir fini (code 1).\nboum")),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let p = legacy_provider(&dir, &corps, Duration::from_secs(5));
            let (res, evs) = tour_legacy(&p, "t-oc-legacy-fin").await;
            let kinds: Vec<_> = evs.iter().map(|e| e["kind"].as_str().unwrap()).collect();
            assert_eq!(kinds, ["delta", "text", fin], "{corps}");
            assert_eq!((res.ok, res.error.as_deref()), (message.is_none(), message), "{corps}");
            assert_eq!(evs[2]["message"].as_str(), message, "{corps}");
        }
    }

    /// Le programme arrêté par un Stop ferme sa sortie comme s'il avait fini.
    #[cfg(unix)]
    #[tokio::test]
    async fn repli_run_un_stop_n_est_pas_une_reussite() {
        let dir = tempfile::tempdir().unwrap();
        let p = legacy_provider(&dir, r#"echo '{"type":"text","part":{"text":"début"}}'; sleep 30"#, Duration::from_secs(20));
        let (stop, (res, evs)) = tokio::join!(
            async {
                while !p.runs.lock().await.contains_key("t-oc-legacy-stop") {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
                p.interrupt("t-oc-legacy-stop").await
            },
            tour_legacy(&p, "t-oc-legacy-stop"),
        );
        assert!(stop);
        assert_eq!((res.ok, res.error.as_deref()), (false, Some("interrupted")), "{evs:?}");
        assert!(!evs.iter().any(|e| e["kind"] == "done" && e["ok"] == true), "{evs:?}");
    }

    #[cfg(unix)]
    async fn tour_legacy(p: &OpenCodeProvider, thread: &str) -> (SendResult, Vec<Value>) {
        let events: Arc<StdMutex<Vec<Value>>> = Arc::new(StdMutex::new(vec![]));
        let sink = Arc::clone(&events);
        let req = SendRequest {
            additional_directories: Vec::new(),
            thread_id: thread.into(),
            turn_id: "turn-1".into(),
            prompt: "bonjour".into(),
            inputs: None,
            project_root: std::env::temp_dir().to_string_lossy().into_owned(),
            session_id: None,
            model: None,
            effort: None,
            fast_mode: false,
            permission_mode: None,
            on_event: Arc::new(move |ev| sink.lock().unwrap().push(ev)),
            on_session_opened: None,
            on_interaction: None,
            is_cancelled: Arc::new(|| false),
            consigne: None,
            goal: None,
            atelier_mcp: None,
            ..Default::default()
        };
        let cwd = req.project_root.clone();
        let res = p.send_legacy(req, cwd).await;
        let evs = events.lock().unwrap().clone();
        (res, evs)
    }

    /// Relecture de l'audit 2026-10-18 (problème 31) : le repli `opencode run`
    /// lisait stdout sans borne. Un CLI muet y est maintenant coupé, et son
    /// groupe de process tué (sinon `sleep` tiendrait le pipe ouvert).
    #[cfg(unix)]
    #[tokio::test]
    async fn repli_run_un_cli_muet_est_coupe_par_le_filet_d_inactivite() {
        let dir = tempfile::tempdir().unwrap();
        let p = legacy_provider(&dir, "sleep 30", Duration::from_secs(1));
        let (res, evs) = tokio::time::timeout(Duration::from_secs(10), tour_legacy(&p, "t-oc-legacy-hang"))
            .await
            .expect("le tour muet du repli doit se terminer de lui-même");
        assert!(!res.ok, "{res:?}");
        assert!(
            res.error.as_deref().is_some_and(|m| m.starts_with("OpenCode n'a donné aucun signe de vie pendant 1 s")),
            "{res:?}"
        );
        assert!(evs.iter().any(|e| e["kind"] == "error"), "{evs:?}");
        assert!(p.runs.lock().await.is_empty(), "le process du tour ne doit plus être suivi");
    }

    /// Un tour du repli plus long que la fenêtre mais qui écrit sans arrêt
    /// n'est pas coupé.
    #[cfg(unix)]
    #[tokio::test]
    async fn repli_run_un_tour_long_qui_parle_n_est_pas_coupe() {
        let dir = tempfile::tempdir().unwrap();
        let p = legacy_provider(
            &dir,
            "for i in 1 2 3 4 5 6; do echo '{\"type\":\"text\",\"part\":{\"text\":\"ligne\"}}'; sleep 0.4; done",
            Duration::from_secs(1),
        );
        let debut = std::time::Instant::now();
        let (res, evs) = tour_legacy(&p, "t-oc-legacy-chatty").await;
        assert!(res.ok, "{res:?} {evs:?}");
        assert!(debut.elapsed() >= Duration::from_secs(2), "le tour a duré plus que la fenêtre");
        assert!(evs.iter().any(|e| e["kind"] == "done" && e["ok"] == true), "{evs:?}");
    }

    #[tokio::test]
    async fn alignement_v2_replie_sur_set_config_option() {
        let Some(server) = fixture_server("nominal").await else {
            return;
        };
        let sid = fixture_session(&server).await;
        request_model_alignment(&server, &sid, "fake-k3")
            .await
            .expect("repli set_config_option (contrat OpenCode 2)");
        // La session doit refléter le modèle posé (currentValue).
        let r = server
            .request("session/load", json!({"sessionId": sid}), Some(5_000))
            .await
            .expect("session/load");
        assert_eq!(current_model_of(&r).as_deref(), Some("fake-k3"));
    }

    #[tokio::test]
    async fn alignement_v2_modele_inconnu_refuse_sans_paniquer() {
        let Some(server) = fixture_server("nominal").await else {
            return;
        };
        let sid = fixture_session(&server).await;
        let err = request_model_alignment(&server, &sid, "modele-inexistant")
            .await
            .expect_err("un modèle hors catalogue doit être refusé");
        assert!(
            err.contains("session/set_config_option"),
            "l'erreur doit venir du repli v2, reçu: {err}"
        );
    }

    #[tokio::test]
    async fn alignement_v1_set_model_reste_le_chemin_prioritaire() {
        let Some(server) = fixture_server("set_model").await else {
            return;
        };
        let sid = fixture_session(&server).await;
        // Dans ce mode le fixture accepte session/set_model("modele-v1") :
        // le chemin v1 doit suffire, sans repli.
        request_model_alignment(&server, &sid, "modele-v1")
            .await
            .expect("session/set_model v1 accepté");
    }

    #[test]
    fn verbose_catalog_extrait_labels_efforts_et_cout_gratuit() {
        let sortie = "\
Models cache refreshed\n\
opencode/big-pickle\n\
{\n\
  \"id\": \"big-pickle\",\n\
  \"providerID\": \"opencode\",\n\
  \"name\": \"Big Pickle\",\n\
  \"cost\": { \"input\": 0, \"output\": 0 },\n\
  \"variants\": { \"low\": {}, \"medium\": {}, \"high\": {} }\n\
}\n\
opencode-go/gpt-6-luna\n\
{\n\
  \"id\": \"gpt-6-luna\",\n\
  \"providerID\": \"opencode-go\",\n\
  \"name\": \"GPT-6 Luna\",\n\
  \"cost\": { \"input\": 2.0, \"output\": 8.0 },\n\
  \"variants\": { \"high\": {}, \"max\": {} }\n\
}\n";
        let chosen = choose_default_model(
            &parse_model_catalog(sortie),
            None,
            "opencode-go/kimi-k3",
        );
        assert_eq!(chosen, "opencode-go/gpt-6-luna");
        let payload = build_dynamic_models_payload(sortie, &chosen).expect("payload");
        assert_eq!(
            payload["models"],
            json!(["opencode/big-pickle", "opencode-go/gpt-6-luna"])
        );
        assert_eq!(payload["routes"][0]["free"], json!(true));
        assert_eq!(payload["routes"][1]["free"], json!(false));
        assert_eq!(
            payload["modelLabels"]["opencode/big-pickle"],
            json!("Big Pickle · Free")
        );
        assert_eq!(
            payload["modelLabels"]["opencode-go/gpt-6-luna"],
            json!("GPT-6 Luna · Go")
        );
        assert_eq!(
            payload["modelReasoning"]["opencode-go/gpt-6-luna"]["supported_efforts"],
            json!(["high", "max"])
        );
    }

    #[test]
    fn choose_default_model_evite_une_route_absente_du_catalogue() {
        let free_only = vec![
            "opencode/beam-free".to_string(),
            "opencode/mimo-v2.6-flash-free".to_string(),
        ];
        assert_eq!(
            choose_default_model(&free_only, None, "opencode-go/kimi-k3"),
            "opencode/mimo-v2.6-flash-free"
        );
        assert_eq!(
            choose_default_model(&free_only, Some("opencode/beam-free"), "opencode-go/kimi-k3"),
            "opencode/beam-free"
        );
    }
}
