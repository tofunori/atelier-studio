//! OpenAI-compatible chat providers from `api_providers.json` (plan 033 Porte 8).

use crate::traits::{Provider, ProviderCaps, SendRequest, SendResult};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiProviderConfig {
    pub id: String,
    pub label: String,
    /// Node uses `baseURL` (capital URL); accept both spellings.
    #[serde(alias = "baseURL", alias = "base_url")]
    pub base_url: String,
    #[serde(default)]
    pub protocol: Option<String>, // "openai" | "anthropic"
    #[serde(default)]
    pub models: Vec<String>,
    #[serde(default)]
    pub default_model: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub api_key_env: Option<String>,
}

pub fn config_path(app_dir: &Path) -> PathBuf {
    app_dir.join("api_providers.json")
}

pub fn load_api_configs(app_dir: &Path) -> Vec<ApiProviderConfig> {
    let path = config_path(app_dir);
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let val: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let list = if let Some(arr) = val.as_array() {
        arr.clone()
    } else {
        val.get("providers")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()
    };
    list.into_iter().filter_map(normalize_config).collect()
}

/// Liste brute des fournisseurs, pour la réécrire. Absent : liste vide.
/// Présent mais illisible (vide, tronqué, ni tableau ni `{providers: […]}`) :
/// erreur et copie `.corrupt-…`, jamais une liste vide qui effacerait les
/// autres fournisseurs et leurs clés au prochain enregistrement.
pub fn load_api_provider_list(app_dir: &Path) -> Result<Vec<Value>, String> {
    let path = config_path(app_dir);
    atelier_store::durable::load_with(&path, |bytes| {
        let value: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
        match value {
            Value::Array(list) => Ok(list),
            Value::Object(mut obj) => match obj.remove("providers") {
                Some(Value::Array(list)) => Ok(list),
                _ => Err("objet sans liste « providers »".to_string()),
            },
            _ => Err("ni tableau ni objet".to_string()),
        }
    })
    .map(Option::unwrap_or_default)
    .map_err(|e| e.to_string())
}

/// Persist API provider configs (chmod 600 when possible). Never logs keys.
/// Écriture durable avec sauvegarde du jour ; la réécriture, la sauvegarde et
/// une copie `.corrupt-…` gardent les droits 0600 du fichier.
pub fn write_api_configs(app_dir: &Path, providers: &[Value]) -> Result<(), String> {
    let path = config_path(app_dir);
    let raw = serde_json::to_string_pretty(providers).map_err(|e| e.to_string())?;
    atelier_store::durable::save(&path, raw.as_bytes()).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Identifiant d'un modèle : le texte lui-même, ou le champ `id` (`name`) d'un
/// objet. Vide : aucun.
pub fn model_id(model: &Value) -> Option<&str> {
    model
        .as_str()
        .or_else(|| model.get("id").and_then(Value::as_str))
        .or_else(|| model.get("name").and_then(Value::as_str))
        .map(str::trim)
        .filter(|id| !id.is_empty())
}

/// Modèles d'un fournisseur enregistré, toujours en liste. Le formulaire des
/// réglages envoie « a, b » avec, à côté, ce que la détection a appris de
/// chacun (`modelMetadata`) ; ce texte a longtemps été écrit tel quel dans le
/// fichier, et le fournisseur n'apparaissait nulle part. Ces entrées-là se
/// relisent aussi.
pub fn provider_models(provider: &Value) -> Vec<Value> {
    match provider.get("models") {
        Some(Value::Array(models)) => models.clone(),
        Some(Value::String(text)) => text
            .split(',')
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(|id| {
                let reasoning = provider
                    .get("modelMetadata")
                    .and_then(|metadata| metadata.get(id))
                    .and_then(|model| model.get("reasoning"))
                    .filter(|reasoning| !reasoning.is_null());
                match reasoning {
                    Some(reasoning) => json!({"id": id, "reasoning": reasoning}),
                    None => json!(id),
                }
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn normalize_config(p: Value) -> Option<ApiProviderConfig> {
    let id = p.get("id").and_then(|v| v.as_str())?.trim().to_string();
    if id.is_empty() {
        return None;
    }
    let base = p
        .get("baseURL")
        .or_else(|| p.get("baseUrl"))
        .or_else(|| p.get("base_url"))
        .and_then(|v| v.as_str())?
        .trim_end_matches('/')
        .to_string();
    if base.is_empty() {
        return None;
    }
    let models: Vec<String> = provider_models(&p)
        .iter()
        .filter_map(model_id)
        .map(str::to_string)
        .collect();
    if models.is_empty() {
        return None;
    }
    let default_model = p
        .get("defaultModel")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .filter(|s| !s.is_empty())
        .or_else(|| models.first().cloned());
    Some(ApiProviderConfig {
        id: id.clone(),
        label: p
            .get("label")
            .and_then(|v| v.as_str())
            .unwrap_or(&id)
            .to_string(),
        base_url: base,
        protocol: p
            .get("protocol")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        models,
        default_model,
        api_key: p.get("apiKey").and_then(|v| v.as_str()).map(str::to_string),
        api_key_env: p
            .get("apiKeyEnv")
            .and_then(|v| v.as_str())
            .map(str::to_string),
    })
}

fn resolve_api_key(cfg: &ApiProviderConfig) -> Option<String> {
    if let Some(env) = &cfg.api_key_env {
        if let Ok(v) = std::env::var(env) {
            if !v.is_empty() {
                return Some(v);
            }
        }
    }
    cfg.api_key.clone().filter(|s| !s.is_empty())
}

/// Une adresse sur cette machine (Ollama, LM Studio) répond sans clé ; toute
/// autre en demande une.
pub fn needs_api_key(base_url: &str) -> bool {
    let host = reqwest::Url::parse(base_url)
        .ok()
        .and_then(|url| url.host_str().map(|host| host.trim_matches(['[', ']']).to_string()));
    !host.is_some_and(|host| {
        host == "localhost" || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
    })
}

/// Parse OpenAI SSE chunk.
pub fn parse_sse_chunk(chunk: &str, carry: &str) -> (Vec<Value>, String) {
    let text = format!("{carry}{chunk}");
    let mut lines: Vec<&str> = text.split('\n').collect();
    let rest = lines.pop().unwrap_or("").to_string();
    let mut events = Vec::new();
    for line in lines {
        let line = line.trim_end_matches('\r');
        if !line.starts_with("data:") {
            continue;
        }
        let data = line[5..].trim();
        if data.is_empty() || data == "[DONE]" {
            continue;
        }
        let Ok(obj) = serde_json::from_str::<Value>(data) else {
            continue;
        };
        let delta = obj
            .pointer("/choices/0/delta")
            .cloned()
            .unwrap_or(json!({}));
        if let Some(r) = delta
            .get("reasoning")
            .or_else(|| delta.get("reasoning_content"))
            .and_then(|v| v.as_str())
        {
            if !r.is_empty() {
                events.push(json!({"kind":"thinking_delta","text": r}));
            }
        }
        if let Some(c) = delta.get("content").and_then(|v| v.as_str()) {
            if !c.is_empty() {
                events.push(json!({"kind":"delta","text": c}));
            }
        }
        if let Some(u) = obj.get("usage") {
            events.push(json!({
                "kind": "usage",
                "usage": {
                    "context": u.get("prompt_tokens").and_then(|v| v.as_u64()).unwrap_or(0),
                    "output": u.get("completion_tokens").and_then(|v| v.as_u64()).unwrap_or(0),
                    "cost": u.get("cost"),
                    "turns": null,
                }
            }));
        }
        if let Some(err) = obj.get("error") {
            events.push(json!({
                "kind": "error",
                "message": err.get("message").and_then(|v| v.as_str()).unwrap_or("API error"),
            }));
        }
    }
    (events, rest)
}

pub struct ApiChatProvider {
    cfg: ApiProviderConfig,
    sessions_dir: PathBuf,
    aborts: Mutex<HashMap<String, Arc<AtomicBoolFlag>>>,
}

struct AtomicBoolFlag(tokio::sync::watch::Sender<bool>);

impl AtomicBoolFlag {
    fn new() -> Self { Self(tokio::sync::watch::channel(false).0) }
    fn set(&self) { self.0.send_replace(true); }
    fn get(&self) -> bool { *self.0.borrow() }
    async fn cancelled(&self, probe: &Arc<dyn Fn() -> bool + Send + Sync>) {
        let mut receiver = self.0.subscribe();
        loop {
            if *receiver.borrow_and_update() || probe() { return; }
            tokio::select! {
                _ = receiver.changed() => {},
                // The runtime's legacy callback has no wake signal.
                _ = tokio::time::sleep(std::time::Duration::from_millis(50)) => {},
            }
        }
    }
}

impl ApiChatProvider {
    pub fn new(cfg: ApiProviderConfig, app_dir: &Path) -> Self {
        Self {
            sessions_dir: app_dir.join("api_sessions"),
            cfg,
            aborts: Mutex::new(HashMap::new()),
        }
    }

    fn history_path(&self, session_id: &str) -> PathBuf {
        self.sessions_dir.join(format!("{session_id}.jsonl"))
    }

    fn load_history(&self, session_id: &str) -> Vec<Value> {
        let Ok(text) = std::fs::read_to_string(self.history_path(session_id)) else {
            return Vec::new();
        };
        text.lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect()
    }

    fn append_history(&self, session_id: &str, messages: &[Value]) {
        let _ = std::fs::create_dir_all(&self.sessions_dir);
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.history_path(session_id))
        {
            for m in messages {
                if let Ok(s) = serde_json::to_string(m) {
                    let _ = writeln!(f, "{s}");
                }
            }
        }
    }
}

#[async_trait]
impl Provider for ApiChatProvider {
    fn id(&self) -> &str {
        &self.cfg.id
    }
    fn label(&self) -> &str {
        &self.cfg.label
    }
    fn caps(&self) -> ProviderCaps {
        ProviderCaps {
            resume: true,
            steering: false,
            queue: true,
            goals: false,
            tools: false,
        }
    }
    fn models(&self) -> Vec<String> {
        self.cfg.models.clone()
    }
    fn default_model(&self) -> String {
        self.cfg
            .default_model
            .clone()
            .or_else(|| self.cfg.models.first().cloned())
            .unwrap_or_else(|| "default".into())
    }
    fn efforts(&self) -> Vec<String> {
        vec!["low".into(), "medium".into(), "high".into()]
    }

    async fn send(&self, req: SendRequest) -> SendResult {
        let api_key = resolve_api_key(&self.cfg);
        if api_key.is_none() && needs_api_key(&self.cfg.base_url) {
            let message = format!(
                "clé API manquante pour {} ({})",
                self.cfg.label,
                self.cfg.api_key_env.as_deref().unwrap_or("apiKey")
            );
            (req.on_event)(json!({"kind":"error","message": message}));
            return SendResult {
                session_id: req.session_id,
                ok: false,
                error: Some(message),
            };
        }

        let sid = req
            .session_id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let history = self.load_history(&sid);
        let user_message = json!({"role":"user","content": req.prompt});
        let mut messages = history;
        messages.push(user_message.clone());

        let model = req
            .model
            .clone()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| self.default_model());

        let base = self.cfg.base_url.trim_end_matches('/');
        let anthropic = self.cfg.protocol.as_deref() == Some("anthropic");
        let url = if anthropic {
            format!("{base}/v1/messages")
        } else if base.ends_with("/v1") {
            format!("{base}/chat/completions")
        } else {
            format!("{base}/v1/chat/completions")
        };

        let body = if anthropic {
            json!({
                "model": model,
                "max_tokens": 8192,
                "messages": messages,
                "stream": true,
            })
        } else {
            json!({
                "model": model,
                "messages": messages,
                "stream": true,
                "stream_options": { "include_usage": true },
            })
        };

        let abort = Arc::new(AtomicBoolFlag::new());
        self.aborts
            .lock()
            .await
            .insert(req.thread_id.clone(), Arc::clone(&abort));

        let client = match reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(300))
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                (req.on_event)(json!({"kind":"error","message": e.to_string()}));
                return SendResult {
                    session_id: Some(sid),
                    ok: false,
                    error: Some(e.to_string()),
                };
            }
        };

        let mut request = client.post(&url).json(&body);
        if anthropic {
            request = request.header("anthropic-version", "2023-06-01");
        }
        if let Some(key) = &api_key {
            request = if anthropic { request.header("x-api-key", key) } else { request.bearer_auth(key) };
        }

        let response = tokio::select! {
            biased;
            _ = abort.cancelled(&req.is_cancelled) => {
                self.aborts.lock().await.remove(&req.thread_id);
                (req.on_event)(json!({"kind":"done","ok":false,"result":""}));
                return SendResult { session_id: Some(sid), ok:false, error:Some("interrupted".into()) };
            },
            response = request.send() => response,
        };
        let res = match response {
            Ok(r) => r,
            Err(e) => {
                self.aborts.lock().await.remove(&req.thread_id);
                let message = e.to_string();
                (req.on_event)(json!({"kind":"error","message": message}));
                return SendResult {
                    session_id: Some(sid),
                    ok: false,
                    error: Some(message),
                };
            }
        };

        if !res.status().is_success() {
            let status = res.status();
            let detail = tokio::select! {
                _ = abort.cancelled(&req.is_cancelled) => {
                    self.aborts.lock().await.remove(&req.thread_id);
                    (req.on_event)(json!({"kind":"done","ok":false,"result":""}));
                    return SendResult { session_id:Some(sid), ok:false, error:Some("interrupted".into()) };
                },
                detail = res.text() => detail.unwrap_or_default(),
            };
            let message = format!(
                "{} HTTP {}: {}",
                self.cfg.label,
                status,
                detail.chars().take(300).collect::<String>()
            );
            self.aborts.lock().await.remove(&req.thread_id);
            (req.on_event)(json!({"kind":"error","message": message}));
            return SendResult {
                session_id: Some(sid),
                ok: false,
                error: Some(message),
            };
        }

        let mut full_text = String::new();
        let mut full_thinking = String::new();
        let mut usage = json!({"context":0,"output":0,"cost":null,"turns":null});
        let mut carry = String::new();

        use futures_util::StreamExt;
        let mut stream = res.bytes_stream();
        loop {
            let chunk = tokio::select! {
                biased;
                _ = abort.cancelled(&req.is_cancelled) => break,
                chunk = stream.next() => match chunk { Some(chunk) => chunk, None => break },
            };
            let Ok(bytes) = chunk else { break };
            let text = String::from_utf8_lossy(&bytes);
            let (events, rest) = parse_sse_chunk(&text, &carry);
            carry = rest;
            for ev in events {
                let kind = ev.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                if kind == "delta" {
                    if let Some(t) = ev.get("text").and_then(|v| v.as_str()) {
                        full_text.push_str(t);
                    }
                }
                if kind == "thinking_delta" {
                    if let Some(t) = ev.get("text").and_then(|v| v.as_str()) {
                        full_thinking.push_str(t);
                    }
                }
                if kind == "usage" {
                    if let Some(u) = ev.get("usage") {
                        usage = u.clone();
                    }
                    continue;
                }
                if kind == "error" {
                    (req.on_event)(ev);
                    self.aborts.lock().await.remove(&req.thread_id);
                    return SendResult {
                        session_id: Some(sid),
                        ok: false,
                        error: Some("API error".into()),
                    };
                }
                (req.on_event)(ev);
            }
        }

        let assistant = json!({
            "role": "assistant",
            "content": full_text,
            "reasoning": if full_thinking.is_empty() { Value::Null } else { json!(full_thinking) },
        });
        self.append_history(&sid, &[user_message, assistant]);
        if !full_text.is_empty() {
            (req.on_event)(json!({"kind":"text","text": full_text}));
        }
        let ok = !abort.get() && !(req.is_cancelled)();
        (req.on_event)(json!({
            "kind": "done",
            "ok": ok,
            "result": full_text,
            "usage": usage,
        }));
        self.aborts.lock().await.remove(&req.thread_id);
        SendResult {
            session_id: Some(sid),
            ok,
            error: if ok { None } else { Some("interrupted".into()) },
        }
    }

    async fn interrupt(&self, thread_id: &str) -> bool {
        if let Some(flag) = self.aborts.lock().await.get(thread_id) {
            flag.set();
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn assert_interrupt_silent_http(send_headers: bool) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (ready, waiting) = tokio::sync::oneshot::channel();
        let http = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = [0;8192];
            let _ = stream.read(&mut buf).await.unwrap();
            if send_headers { stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n").await.unwrap(); }
            let _ = ready.send(());
            std::future::pending::<()>().await;
        });
        let dir = tempfile::tempdir().unwrap();
        let provider = Arc::new(ApiChatProvider::new(ApiProviderConfig { id:"test".into(), label:"test".into(), base_url:format!("http://{addr}"), protocol:None, models:vec!["m".into()], default_model:None, api_key:Some("test".into()), api_key_env:None },dir.path()));
        let worker = provider.clone();
        let task = tokio::spawn(async move { worker.send(SendRequest {
            thread_id:"thread".into(), turn_id:"turn".into(), prompt:"test".into(), inputs:None,
            project_root:String::new(), additional_directories:vec![], session_id:None, model:None, effort:None, fast_mode:false,
            permission_mode:None, fork_pending:false, mode:crate::SendMode::Normal, on_event:Arc::new(|_| {}),
            on_session_opened:None, on_interaction:None, is_cancelled:Arc::new(|| false), atelier_mcp:None, consigne:None,
        }).await });
        waiting.await.unwrap();
        assert!(provider.interrupt("thread").await);
        let result = tokio::time::timeout(std::time::Duration::from_millis(500), task).await.expect("Stop must wake a silent HTTP read").unwrap();
        assert!(!result.ok);
        assert_eq!(result.error.as_deref(), Some("interrupted"));
        http.abort();
    }

    #[tokio::test]
    async fn interrupt_wakes_waiting_http_headers() { assert_interrupt_silent_http(false).await; }
    #[tokio::test]
    async fn interrupt_wakes_waiting_http_body() { assert_interrupt_silent_http(true).await; }

    #[test]
    fn only_an_address_on_this_machine_goes_without_a_key() {
        for local in ["http://localhost:11434/v1", "http://127.0.0.1:1234", "http://[::1]:8080/v1"] {
            assert!(!needs_api_key(local), "{local}");
        }
        for remote in ["https://openrouter.ai/api/v1", "http://localhost.exemple.test", "http://192.168.1.4:11434", "pas une adresse"] {
            assert!(needs_api_key(remote), "{remote}");
        }
    }

    #[test]
    fn parse_sse_delta() {
        let (ev, _) = parse_sse_chunk(
            "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n",
            "",
        );
        assert_eq!(ev[0]["kind"], "delta");
        assert_eq!(ev[0]["text"], "hi");
    }

    #[test]
    fn a_comma_separated_model_list_is_a_list() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            config_path(dir.path()),
            r#"[{"id":"or","label":"OR","baseURL":"https://openrouter.ai/api/v1","models":"m1, m2 ,","modelMetadata":{"m2":{"reasoning":{"default_effort":"low"}},"m1":{"reasoning":null}}}]"#,
        )
        .unwrap();
        let cfgs = load_api_configs(dir.path());
        assert_eq!(cfgs[0].models, ["m1", "m2"]);
        assert_eq!(cfgs[0].default_model.as_deref(), Some("m1"));
        let raw = load_api_provider_list(dir.path()).unwrap();
        assert_eq!(
            provider_models(&raw[0]),
            [json!("m1"), json!({"id":"m2","reasoning":{"default_effort":"low"}})]
        );
    }

    #[test]
    fn load_base_url_capital() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("api_providers.json");
        std::fs::write(
            &path,
            r#"[{"id":"or","label":"OR","baseURL":"https://openrouter.ai/api/v1","models":["m1"],"defaultModel":"m1"}]"#,
        )
        .unwrap();
        let cfgs = load_api_configs(dir.path());
        assert_eq!(cfgs.len(), 1);
        assert_eq!(cfgs[0].base_url, "https://openrouter.ai/api/v1");
        assert_eq!(cfgs[0].models, vec!["m1".to_string()]);
    }
}
