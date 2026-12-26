//! OpenAI-compatible chat providers from `api_providers.json` (plan 033 Porte 8).

use crate::acp_map::TurnEmitter;
mod history;
use crate::sse::JsonEvents;
use crate::traits::{Provider, ProviderCaps, SendRequest, SendResult};
use crate::turn_idle;
use async_trait::async_trait;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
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

/// Message d'un refus d'API : `{"error":{"message":…}}` ou `{"error":"…"}`.
fn motif_du_refus(corps: &Value) -> Option<String> {
    match &corps["error"] {
        Value::Null => None,
        Value::String(texte) => Some(texte.clone()),
        erreur => Some(erreur["message"].as_str().unwrap_or("erreur sans détail").to_string()),
    }
}

/// Réponse reconstruite au fil du flux SSE, au format OpenAI (Chat
/// Completions) ou Anthropic (Messages).
#[derive(Default)]
struct Reponse {
    flux: JsonEvents,
    texte: String,
    contexte: u64,
    sortie: u64,
    cout: Value,
    /// Motif d'arrêt du modèle. Absent à la fin du flux : la réponse est coupée.
    arret: Option<String>,
    erreur: Option<String>,
}

impl Reponse {
    /// Un paquet du réseau ; rend ce qui s'affiche.
    fn recevoir(&mut self, paquet: &[u8]) -> Vec<Value> {
        let mut events = Vec::new();
        for packet in self.flux.receive(paquet) {
            match packet {
                Ok(Some(ev)) => events.extend(self.lire(ev)),
                Ok(None) => { self.arret.get_or_insert_with(|| "stop".into()); }
                Err(()) => { self.erreur.get_or_insert_with(|| "données SSE illisibles".into()); }
            }
        }
        events
    }

    fn lire(&mut self, ev: Value) -> Vec<Value> {
        for usage in [&ev["usage"], &ev["message"]["usage"]] {
            let lu = |cle: &str| usage[cle].as_u64();
            let contexte = lu("prompt_tokens").unwrap_or_else(|| {
                ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]
                    .iter()
                    .filter_map(|cle| lu(cle))
                    .sum()
            });
            let sortie = lu("completion_tokens").or_else(|| lu("output_tokens")).unwrap_or(0);
            self.contexte = self.contexte.max(contexte);
            self.sortie = self.sortie.max(sortie);
            if !usage["cost"].is_null() {
                self.cout = usage["cost"].clone();
            }
        }
        let arret = ev["choices"][0]["finish_reason"].as_str().or_else(|| ev["delta"]["stop_reason"].as_str());
        if let Some(arret) = arret {
            self.arret = Some(arret.to_string());
        }
        if let Some(motif) = motif_du_refus(&ev) {
            self.erreur.get_or_insert(motif);
        }
        let premier = |chemins: &[&str]| {
            chemins
                .iter()
                .filter_map(|chemin| ev.pointer(chemin)?.as_str())
                .find(|texte| !texte.is_empty())
                .map(str::to_string)
        };
        let mut affiche = Vec::new();
        if let Some(pensee) = premier(&[
            "/choices/0/delta/reasoning",
            "/choices/0/delta/reasoning_content",
            "/delta/thinking",
        ]) {
            affiche.push(json!({"kind":"thinking_delta","text": pensee}));
        }
        if let Some(texte) = premier(&["/choices/0/delta/content", "/delta/text"]) {
            self.texte.push_str(&texte);
            affiche.push(json!({"kind":"delta","text": texte}));
        }
        affiche
    }

    /// Fin que le lecteur doit connaître : sans elle, une réponse tronquée
    /// passe pour complète.
    fn avis(&self) -> Option<&'static str> {
        match self.arret.as_deref()? {
            "length" | "max_tokens" | "model_context_window_exceeded" => {
                Some("Réponse coupée : le modèle a atteint sa longueur maximale. Demande-lui de continuer.")
            }
            "content_filter" | "refusal" => Some("Le fournisseur a arrêté cette réponse (filtre de contenu)."),
            _ => None,
        }
    }
}

/// Messages tels que le fournisseur les accepte : rôle et texte seulement,
/// aucun vide, et deux messages de suite du même côté n'en font qu'un (un
/// tour échoué laisse une question sans réponse).
fn a_envoyer(historique: &[Value]) -> Vec<Value> {
    let mut messages: Vec<Value> = Vec::new();
    for message in historique {
        let (Some(role), Some(texte)) = (message["role"].as_str(), message["content"].as_str()) else {
            continue;
        };
        if texte.trim().is_empty() {
            continue;
        }
        match messages.last_mut() {
            Some(dernier) if dernier["role"] == role => {
                if let Value::String(current) = &mut dernier["content"] {
                    current.push_str("\n\n");
                    current.push_str(texte);
                }
            }
            _ => messages.push(json!({"role": role, "content": texte})),
        }
    }
    messages
}

/// Refus passager, à retenter : quota à la minute, serveur saturé ou en panne.
fn passager(status: reqwest::StatusCode) -> bool {
    matches!(status.as_u16(), 429 | 500 | 502 | 503 | 504 | 529)
}

/// Le fournisseur refuse ce message-là, pas le compte ni le moment.
fn message_refuse(status: reqwest::StatusCode) -> bool {
    matches!(status.as_u16(), 400 | 413 | 422)
}

pub struct ApiChatProvider {
    cfg: ApiProviderConfig,
    sessions_dir: PathBuf,
    aborts: Mutex<HashMap<String, Arc<AtomicBoolFlag>>>,
    /// Silence toléré avant de conclure à un serveur figé. Une longue réponse
    /// n'est jamais coupée : seul le silence compte.
    idle: Duration,
    /// Attente avant de retenter un refus passager.
    relance: Duration,
}

struct AtomicBoolFlag(tokio::sync::watch::Sender<bool>);

impl AtomicBoolFlag {
    fn new() -> Self { Self(tokio::sync::watch::channel(false).0) }
    fn set(&self) { self.0.send_replace(true); }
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
            idle: turn_idle::idle_from_env(),
            relance: Duration::from_secs(1),
        }
    }

    fn history_path(&self, session_id: &str) -> PathBuf {
        self.sessions_dir.join(format!("{session_id}.jsonl"))
    }

    fn requete(
        &self,
        client: &reqwest::Client,
        cle: Option<&str>,
        modele: &str,
        messages: &[Value],
    ) -> reqwest::RequestBuilder {
        let base = self.cfg.base_url.trim_end_matches('/');
        if self.cfg.protocol.as_deref() == Some("anthropic") {
            // Plafond obligatoire ici, réflexion comprise. Les services
            // compatibles qui ne servent pas Claude plafonnent parfois à 8192.
            let plafond = if modele.contains("claude") { 32_000 } else { 8_192 };
            let requete = client.post(format!("{base}/v1/messages")).header("anthropic-version", "2023-06-01");
            return match cle {
                Some(cle) => requete.header("x-api-key", cle),
                None => requete,
            }
            .json(&json!({"model": modele, "max_tokens": plafond, "messages": messages, "stream": true}));
        }
        let url = if base.ends_with("/v1") {
            format!("{base}/chat/completions")
        } else {
            format!("{base}/v1/chat/completions")
        };
        let requete = client.post(url);
        match cle {
            Some(cle) => requete.bearer_auth(cle),
            None => requete,
        }
        .json(&json!({
            "model": modele,
            "messages": messages,
            "stream": true,
            "stream_options": { "include_usage": true },
        }))
    }

    /// Envoie la demande ; un refus passager est retenté deux fois.
    async fn appeler(&self, requete: reqwest::RequestBuilder) -> Result<reqwest::Response, Refus> {
        let mut attente = self.relance;
        let mut essais = 0;
        loop {
            essais += 1;
            let Some(copie) = requete.try_clone() else { return Err(Refus::default()) };
            let refus = match copie.send().await {
                Ok(reponse) if reponse.status().is_success() => return Ok(reponse),
                Ok(reponse) => {
                    let status = reponse.status();
                    if let Some(secondes) = reponse
                        .headers()
                        .get(reqwest::header::RETRY_AFTER)
                        .and_then(|valeur| valeur.to_str().ok()?.trim().parse::<u64>().ok())
                    {
                        attente = Duration::from_secs(secondes.min(20));
                    }
                    let detail = reponse.text().await.unwrap_or_default();
                    let motif = serde_json::from_str::<Value>(&detail)
                        .ok()
                        .and_then(|corps| motif_du_refus(&corps))
                        .unwrap_or(detail);
                    Refus {
                        message: format!(
                            "{} HTTP {status}: {}",
                            self.cfg.label,
                            motif.chars().take(300).collect::<String>()
                        ),
                        passager: passager(status),
                        message_refuse: message_refuse(status),
                    }
                }
                Err(erreur) => Refus {
                    message: format!("{} : {}", self.cfg.label, reseau(&erreur)),
                    passager: erreur.is_connect(),
                    message_refuse: false,
                },
            };
            if !refus.passager || essais == 3 {
                return Err(refus);
            }
            tokio::time::sleep(attente).await;
            attente *= 4;
        }
    }

    async fn repondre(&self, req: &SendRequest, abort: &AtomicBoolFlag) -> SendResult {
        let echec = |session_id: Option<String>, message: String| {
            (req.on_event)(json!({"kind":"error","message": message}));
            SendResult { session_id, ok: false, error: Some(message) }
        };
        let cle = resolve_api_key(&self.cfg);
        if cle.is_none() && needs_api_key(&self.cfg.base_url) {
            let message = format!(
                "clé API manquante pour {} ({})",
                self.cfg.label,
                self.cfg.api_key_env.as_deref().unwrap_or("apiKey")
            );
            return echec(req.session_id.clone(), message);
        }
        // Pas de délai total : une réponse peut durer. Le délai de lecture
        // repart à chaque paquet.
        let mut client = reqwest::Client::builder().connect_timeout(Duration::from_secs(30));
        if !self.idle.is_zero() {
            client = client.read_timeout(self.idle);
        }
        let client = match client.build() {
            Ok(client) => client,
            Err(erreur) => return echec(req.session_id.clone(), erreur.to_string()),
        };

        let reprise = req.session_id.clone().filter(|sid| !sid.is_empty());
        let sid = reprise.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        // A transport budget is measured in serialized bytes, independently
        // of the tokenizer or the provider's own context window. Never silently
        // discard earlier messages to make a request fit.
        let budget = std::env::var("ATELIER_API_CONTEXT_BYTES").ok()
            .and_then(|value| value.parse().ok()).filter(|n| *n > 0).unwrap_or(1024 * 1024);
        let message = json!({"role":"user","content": req.prompt});
        let mut prepared = match self.prepare_history(&sid, reprise.is_some(), message, budget) {
            Ok(Some(prepared)) => prepared,
            Ok(None) => return SendResult::session_gone(sid),
            Err(e) => return echec(reprise, format!("Historique API indisponible : {e}")),
        };
        if prepared.recovered {
            (req.on_event)(json!({"kind":"tool","name":"__notice","tone":"warning",
                "detail":"Dernière ligne incomplète de l’historique API écartée. Une copie de l’original a été conservée."}));
        }
        if let Err(erreur) = req.lier_session(&sid).await {
            return echec(Some(sid), erreur);
        }

        let modele = req
            .model
            .clone()
            .filter(|modele| !modele.is_empty())
            .unwrap_or_else(|| self.default_model());
        let requete = self.requete(&client, cle.as_deref(), &modele, &prepared.messages);
        prepared.messages.clear();
        let mut emetteur = TurnEmitter::new(req.on_event.clone());
        let mut reponse = Reponse::default();
        let coupure = {
            let echange = async {
                let http = self.appeler(requete).await?;
                let mut flux = http.bytes_stream();
                while let Some(paquet) = flux.next().await {
                    let paquet = paquet.map_err(|erreur| Refus {
                        message: format!("Réponse coupée : {}.", reseau(&erreur)),
                        ..Refus::default()
                    })?;
                    for ev in reponse.recevoir(&paquet) {
                        emetteur.emit(ev);
                    }
                }
                // Complete the final physical line, without inventing a blank
                // event separator. An unfinished object at EOF is a disconnect.
                for ev in reponse.recevoir(b"\n") {
                    emetteur.emit(ev);
                }
                if reponse.flux.unfinished() {
                    reponse.arret = None;
                }
                Ok::<(), Refus>(())
            };
            tokio::select! {
                biased;
                _ = abort.cancelled(&req.is_cancelled) => None,
                fin = echange => Some(fin),
            }
        };

        if coupure.as_ref().is_some_and(|fin| matches!(fin, Err(refus) if refus.message_refuse)) {
            // Gardé, il ferait échouer tous les messages suivants.
            if let Err(e) = self.finish_history(&sid, &prepared, None) {
                return echec(Some(sid), format!("Impossible de retirer le message refusé : {e}"));
            }
        } else if !reponse.texte.is_empty() {
            let reply = json!({"role":"assistant","content": reponse.texte});
            if let Err(e) = self.finish_history(&sid, &prepared, Some(reply)) {
                // Materialize the text in the Atelier journal even when
                // the provider's independent JSONL could not be committed.
                emetteur.flush_unfinished();
                return echec(Some(sid), format!("Réponse non enregistrée dans l’historique API : {e}"));
            }
        }
        let usage = json!({
            "context": reponse.contexte,
            "output": reponse.sortie,
            "cost": reponse.cout,
            "turns": null,
        });
        let Some(fin) = coupure else {
            emetteur.emit(json!({"kind":"done","ok":false,"result": reponse.texte,"usage": usage}));
            return SendResult { session_id: Some(sid), ok: false, error: Some("interrupted".into()) };
        };
        // Un serveur qui raccroche mal après la fin du message n'est pas un échec.
        let motif = match (reponse.erreur.take(), reponse.arret.is_some(), fin) {
            (Some(motif), _, _) => Some(format!("{} : {motif}", self.cfg.label)),
            (None, true, _) if reponse.texte.trim().is_empty() => {
                Some(format!("{} a terminé sans fournir de réponse.", self.cfg.label))
            }
            (None, true, _) => None,
            (None, false, Err(refus)) => Some(refus.message),
            (None, false, Ok(())) => {
                Some(format!("{} a fermé la connexion avant la fin de la réponse.", self.cfg.label))
            }
        };
        if let Some(motif) = motif {
            emetteur.emit(json!({"kind":"error","message": motif}));
            return SendResult { session_id: Some(sid), ok: false, error: Some(motif) };
        }
        if let Some(avis) = reponse.avis() {
            emetteur.emit(json!({"kind":"tool","name":"__notice","detail": avis,"tone":"warning"}));
        }
        emetteur.emit(json!({"kind":"done","ok":true,"result": reponse.texte,"usage": usage}));
        SendResult { session_id: Some(sid), ok: true, error: None }
    }
}

/// Échange qui n'a pas abouti.
#[derive(Default)]
struct Refus {
    message: String,
    passager: bool,
    message_refuse: bool,
}

/// Cause d'un échec réseau, en mots : l'erreur de reqwest ne dit que « error
/// decoding response body ».
fn reseau(erreur: &reqwest::Error) -> &'static str {
    if erreur.is_timeout() {
        "le serveur ne répond plus"
    } else if erreur.is_connect() {
        "connexion impossible"
    } else {
        "la connexion a été interrompue"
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
        let abort = Arc::new(AtomicBoolFlag::new());
        self.aborts.lock().await.insert(req.thread_id.clone(), Arc::clone(&abort));
        let resultat = self.repondre(&req, &abort).await;
        self.aborts.lock().await.remove(&req.thread_id);
        resultat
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
            permission_mode:None, on_event:Arc::new(|_| {}),
            on_session_opened:None, on_interaction:None, is_cancelled:Arc::new(|| false), atelier_mcp:None, consigne:None, goal:None,
            ..Default::default()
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

    const OPENAI: &str = concat!(
        "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"Étape 1\"},\"finish_reason\":null}]}\n\n",
        "data: {\"choices\":[{\"delta\":{\"content\":\"L’été, \"},\"finish_reason\":null}],\"error\":null}\n\n",
        "data: {\"choices\":[{\"delta\":{\"content\":\"la névé fond.\"},\"finish_reason\":\"stop\"}]}\n\n",
        "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":25,\"completion_tokens\":9,\"cost\":0.01}}\n\n",
        "data: [DONE]\n\n",
    );
    const ANTHROPIC: &str = concat!(
        "event: message_start\n",
        "data: {\"type\":\"message_start\",\"message\":{\"content\":[],\"stop_reason\":null,\"usage\":{\"input_tokens\":5,\"cache_read_input_tokens\":20,\"output_tokens\":1}}}\n\n",
        "event: ping\ndata: {\"type\": \"ping\"}\n\n",
        "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
        "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"Étape 1\"}}\n\n",
        "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"L’été, \"}}\n\n",
        "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"la névé fond.\"}}\n\n",
        "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":9}}\n\n",
        "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
    );

    /// Le réseau coupe où il veut : une lettre accentuée à cheval sur deux
    /// paquets s'affichait « Ã‰ » ou « �� », et le format Anthropic, rien.
    #[test]
    fn un_flux_coupe_n_importe_ou_se_lit_entier_dans_les_deux_formats() {
        for flux in [OPENAI, ANTHROPIC] {
            for taille in [1, 2, 7, flux.len()] {
                let mut reponse = Reponse::default();
                let affiche = flux.as_bytes().chunks(taille).flat_map(|p| reponse.recevoir(p)).collect::<Vec<_>>();
                assert_eq!(affiche[0], json!({"kind":"thinking_delta","text":"Étape 1"}));
                assert_eq!(affiche.len(), 3, "{affiche:?}");
                assert_eq!(reponse.texte, "L’été, la névé fond.");
                assert_eq!((reponse.contexte, reponse.sortie), (25, 9));
                assert!(reponse.arret.is_some() && reponse.erreur.is_none() && reponse.avis().is_none());
            }
        }
    }

    #[test]
    fn les_messages_partent_sans_champ_en_trop_ni_vide_ni_doublon_de_role() {
        let envoyes = a_envoyer(&[
            json!({"role":"user","content":"un"}),
            json!({"role":"assistant","content":"","reasoning":null}),
            json!({"role":"user","content":"deux"}),
            json!({"role":"assistant","content":"réponse","reasoning":"pensée"}),
            json!({"role":"user","content":"trois"}),
        ]);
        assert_eq!(envoyes, [
            json!({"role":"user","content":"un\n\ndeux"}),
            json!({"role":"assistant","content":"réponse"}),
            json!({"role":"user","content":"trois"}),
        ]);
    }

    fn ok(corps: &str) -> String {
        format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{corps}")
    }

    fn refus(status: &str) -> String {
        let corps = r#"{"error":{"message":"motif lisible"}}"#;
        format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{corps}", corps.len())
    }

    /// Faux fournisseur : une réponse par demande, dans l'ordre ; garde les
    /// corps reçus.
    struct Banc {
        provider: ApiChatProvider,
        demandes: Arc<std::sync::Mutex<Vec<Value>>>,
        _dossier: tempfile::TempDir,
    }

    impl Banc {
        async fn new(reponses: Vec<String>) -> Self {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base_url = format!("http://{}", listener.local_addr().unwrap());
            let demandes = Arc::new(std::sync::Mutex::new(Vec::new()));
            let recues = demandes.clone();
            tokio::spawn(async move {
                for reponse in reponses {
                    let (mut stream, _) = listener.accept().await.unwrap();
                    let mut lu = Vec::new();
                    let corps = loop {
                        let mut morceau = [0; 4096];
                        let n = stream.read(&mut morceau).await.unwrap();
                        lu.extend_from_slice(&morceau[..n]);
                        let texte = String::from_utf8_lossy(&lu).into_owned();
                        if let Some((_, corps)) = texte.split_once("\r\n\r\n") {
                            if let Ok(corps) = serde_json::from_str::<Value>(corps) { break corps; }
                        }
                    };
                    recues.lock().unwrap().push(corps);
                    stream.write_all(reponse.as_bytes()).await.unwrap();
                }
            });
            let dossier = tempfile::tempdir().unwrap();
            let mut provider = ApiChatProvider::new(ApiProviderConfig {
                id: "test".into(), label: "Test".into(), base_url, protocol: None, models: vec!["m".into()],
                default_model: None, api_key: Some("cle".into()), api_key_env: None,
            }, dossier.path());
            provider.relance = Duration::from_millis(1);
            Self { provider, demandes, _dossier: dossier }
        }

        async fn envoyer(&self, prompt: &str, session_id: Option<String>) -> (SendResult, Vec<Value>) {
            let evenements = Arc::new(std::sync::Mutex::new(Vec::new()));
            let recus = evenements.clone();
            let resultat = self.provider.send(SendRequest {
                thread_id: "fil".into(), turn_id: "tour".into(), prompt: prompt.into(), inputs: None,
                project_root: String::new(), additional_directories: vec![], session_id, model: None, effort: None,
                fast_mode: false, permission_mode: None,
                on_event: Arc::new(move |ev| recus.lock().unwrap().push(ev)), on_session_opened: None,
                on_interaction: None, is_cancelled: Arc::new(|| false), atelier_mcp: None, consigne: None, goal: None,
                ..Default::default()
            }).await;
            let evenements = evenements.lock().unwrap().iter()
                .filter(|ev| !ev["kind"].as_str().unwrap().ends_with("delta")).cloned().collect();
            (resultat, evenements)
        }

        fn demande(&self, n: usize) -> Value { self.demandes.lock().unwrap()[n]["messages"].clone() }
    }

    #[test]
    fn multiline_json_survives_crlf_utf8_and_missing_event_separators() {
        for flux in [
            "data: {\"choices\":[\r\ndata: {\"delta\":{\"content\":\"été\"}}]}\r\n\r\ndata: [DONE]\r\n\r\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"été\"}}]}\ndata: [DONE]\n",
        ] {
            for split in 0..=flux.len() {
                let mut result = Reponse::default();
                result.recevoir(&flux.as_bytes()[..split]);
                result.recevoir(&flux.as_bytes()[split..]);
                assert_eq!(result.texte, "été");
                assert_eq!(result.arret.as_deref(), Some("stop"));
                assert_eq!(result.erreur, None);
            }
        }
    }

    #[tokio::test]
    async fn invalid_sse_is_not_a_success_even_if_done_is_present() {
        let banc = Banc::new(vec![ok("data: {\"choices\":\n\ndata: [DONE]\n\n")]).await;
        let (result, events) = banc.envoyer("Question", None).await;
        assert!(!result.ok);
        assert_eq!(events.last().unwrap()["kind"], "error");
    }

    #[tokio::test]
    async fn done_alone_does_not_confirm_an_empty_answer() {
        let banc = Banc::new(vec![ok("data: [DONE]\n\n")]).await;
        let (result, _) = banc.envoyer("Question", None).await;
        assert!(!result.ok);
        assert!(result.error.unwrap().contains("sans fournir de réponse"));
    }

    #[tokio::test]
    async fn every_truncated_suffix_keeps_the_next_turn_and_the_original_bytes() {
        let banc = Banc::new(vec![]).await;
        let api = &banc.provider;
        std::fs::create_dir_all(&api.sessions_dir).unwrap();
        let first = json!({"role":"user","content":"avant"});
        let last = json!({"role":"assistant","content":"réponse été"});
        let next = json!({"role":"user","content":"ensuite"});
        let reply = json!({"role":"assistant","content":"après"});
        let tail = serde_json::to_vec(&last).unwrap();
        let path = api.history_path("test");
        for cut in 0..=tail.len() {
            let original = [format!("{first}\n").as_bytes(), &tail[..cut]].concat();
            std::fs::write(&path, &original).unwrap();
            let prepared = api.prepare_history("test", true, next.clone(), 1000).unwrap().unwrap();
            assert_eq!(prepared.recovered, cut > 0 && cut < tail.len(), "cut={cut}");
            if prepared.recovered {
                assert!(std::fs::read_dir(&api.sessions_dir).unwrap().flatten()
                    .any(|file| file.path() != path && std::fs::read(file.path()).unwrap() == original));
            }
            api.finish_history("test", &prepared, Some(reply.clone())).unwrap();
            let got: Vec<Value> = std::fs::read_to_string(&path).unwrap().lines()
                .map(|line| serde_json::from_str(line).unwrap()).collect();
            let mut expected = vec![first.clone()];
            if cut == tail.len() { expected.push(last.clone()); }
            expected.extend([next.clone(), reply.clone()]);
            assert_eq!(got, expected, "cut={cut}");
        }
    }

    #[tokio::test]
    async fn api_history_failure_blocks_network_and_never_repairs_interior_corruption() {
        let banc = Banc::new(vec![]).await;
        let api = &banc.provider;
        std::fs::create_dir_all(&api.sessions_dir).unwrap();
        let path = api.history_path("test");
        let corrupt = b"{broken\n{\"role\":\"user\",\"content\":\"next\"}\n";
        std::fs::write(&path, corrupt).unwrap();
        let (result, _) = banc.envoyer("question", Some("test".into())).await;
        assert!(!result.ok);
        assert!(result.error.unwrap().contains("historique API illisible"));
        assert_eq!(std::fs::read(&path).unwrap(), corrupt);
        assert!(banc.demandes.lock().unwrap().is_empty());
        let question = json!({"role":"user","content":"abcdef"});
        assert!(api.prepare_history("new", false, question.clone(), 4).is_err());
        assert!(std::fs::read(api.history_path("new")).unwrap().is_empty());
        let prepared = api.prepare_history("new", true, question.clone(), 200).unwrap().unwrap();
        let _ = api.prepare_history("new", true, question, 200).unwrap().unwrap();
        assert!(api.finish_history("new", &prepared, None).is_err());
        assert_eq!(std::fs::read_to_string(api.history_path("new")).unwrap().lines().count(), 2);
    }

    #[tokio::test]
    async fn refus_ou_reponse_ne_touche_pas_un_autre_tour_de_meme_taille() {
        let banc = Banc::new(vec![]).await;
        let api = &banc.provider;
        let question = json!({"role":"user","content":"hier"});
        let prepared = api.prepare_history("same", false, question, 200).unwrap().unwrap();
        let path = api.history_path("same");
        let external = std::fs::read_to_string(&path).unwrap().replace("hier", "soir");
        std::fs::write(&path, &external).unwrap();
        for reply in [None, Some(json!({"role":"assistant","content":"ok"}))] {
            assert!(api.finish_history("same", &prepared, reply).is_err());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), external);
        }
        let incomplete = format!("{external}{{\"role\":");
        std::fs::write(&path, &incomplete).unwrap();
        assert!(api.prepare_history("same", true, json!({"role":"user","content":"x"}), 2).is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), incomplete);
    }

    #[tokio::test]
    async fn la_reponse_reste_dans_le_fil_si_le_fichier_api_change() {
        let banc = Banc::new(vec![ok(OPENAI)]).await;
        let path = banc.provider.history_path("concurrent");
        std::fs::create_dir_all(&banc.provider.sessions_dir).unwrap();
        std::fs::write(&path, "").unwrap();
        let events = Arc::new(std::sync::Mutex::new(Vec::new()));
        let output = events.clone();
        let result = banc.provider.send(SendRequest {
            thread_id: "fil".into(), turn_id: "tour".into(), prompt: "question".into(),
            session_id: Some("concurrent".into()),
            on_event: Arc::new(move |event| {
                if event["kind"] == "delta" {
                    std::fs::write(&path, b"changed").unwrap();
                }
                output.lock().unwrap().push(event);
            }),
            ..Default::default()
        }).await;
        assert!(!result.ok);
        let events = events.lock().unwrap();
        assert!(events.iter().any(|event| event["kind"] == "text" && event["text"].as_str().is_some_and(|s| !s.is_empty())));
        assert_eq!(events.last().unwrap()["kind"], "error");
    }

    #[tokio::test]
    async fn une_reponse_coupee_est_un_echec_et_la_suite_s_en_souvient() {
        let coupee = OPENAI.split("la névé").next().unwrap();
        let banc = Banc::new(vec![ok(coupee), ok(OPENAI)]).await;
        let (premier, vus) = banc.envoyer("Pourquoi ?", None).await;
        assert!(!premier.ok);
        assert_eq!(vus.iter().map(|ev| ev["kind"].as_str().unwrap()).collect::<Vec<_>>(), ["thinking", "text", "error"]);
        assert_eq!(vus[1]["text"], "L’été, ");
        assert_eq!(vus[2]["message"], "Test a fermé la connexion avant la fin de la réponse.");
        let (second, vus) = banc.envoyer("Continue", premier.session_id).await;
        assert!(second.ok);
        assert_eq!(vus.last().unwrap()["usage"]["context"], 25);
        assert_eq!(banc.demande(1), json!([
            {"role":"user","content":"Pourquoi ?"},
            {"role":"assistant","content":"L’été, "},
            {"role":"user","content":"Continue"},
        ]));
    }

    #[tokio::test]
    async fn un_refus_passager_est_retente_sans_rien_afficher() {
        let banc = Banc::new(vec![refus("529 Overloaded"), refus("503 Unavailable"), ok(OPENAI)]).await;
        let (resultat, vus) = banc.envoyer("Bonjour", None).await;
        assert!(resultat.ok, "{resultat:?}");
        assert!(!vus.iter().any(|ev| ev["kind"] == "error"));
        assert_eq!(banc.demande(2), json!([{"role":"user","content":"Bonjour"}]));
    }

    /// Une clé refusée garde la question ; un message refusé la retire, sinon
    /// tous les suivants échoueraient avec lui.
    #[tokio::test]
    async fn un_message_refuse_ne_bloque_pas_la_conversation() {
        let banc = Banc::new(vec![refus("401 Unauthorized"), refus("400 Bad Request"), ok(OPENAI)]).await;
        let (premier, vus) = banc.envoyer("gardé", None).await;
        assert_eq!(vus[0]["message"], "Test HTTP 401 Unauthorized: motif lisible");
        let (second, _) = banc.envoyer("trop long", premier.session_id).await;
        assert!(!second.ok);
        banc.envoyer("suite", second.session_id).await;
        assert_eq!(banc.demande(2), json!([{"role":"user","content":"gardé\n\nsuite"}]));
    }

    #[tokio::test]
    async fn une_conversation_effacee_est_signalee_sans_appeler_le_fournisseur() {
        let banc = Banc::new(vec![]).await;
        let (resultat, vus) = banc.envoyer("Bonjour", Some("effacee".into())).await;
        assert!(resultat.is_session_gone() && vus.is_empty(), "{vus:?}");
    }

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
    fn une_reponse_a_bout_de_longueur_le_dit() {
        let mut reponse = Reponse::default();
        reponse.recevoir(b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}]}\n");
        assert!(reponse.avis().unwrap().contains("longueur maximale"));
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
