mod agent;
mod bib;
mod bibadd;
mod bibcheck;
mod cited_in;
mod citing;
mod codes;
mod docx;
mod docx_versions;
mod documents;
mod feedback;
mod drafts;
mod files;
mod gallery;
mod git;
mod figure_notes;
mod figure_versions;
mod host;
mod manuscript;
mod notebook_preview;
mod openable;
mod pdf_review;
mod ranged;
mod suggest;
mod synctex;
mod tectonic;
mod text_encoding;
mod versions;
mod workspace;
mod watcher;
mod zotero;
mod zotero_reading;
mod reflow;

use agent::AgentStore;
use atelier_core::{WatcherStatus, artifact_snapshot, is_artifact, is_excluded_dir};
use axum::{
    Json, Router,
    extract::{Query, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header},
    middleware::{self, Next},
    response::IntoResponse,
    routing::{get, post},
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use clap::Parser;
use gallery::EventStore;
use notify::{EventKind, RecursiveMode, Watcher};
use serde_json::{Value, json};
use std::{
    fs,
    net::{Ipv4Addr, Ipv6Addr},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    process::Command,
    sync::{Mutex, Notify, RwLock, Semaphore},
};
use tower_http::trace::TraceLayer;
use workspace::BoardQueue;

#[derive(Parser, Debug, Clone)]
#[command(
    name = "atelier-gallery-server",
    about = "Gallery HTTP server for Atelier Studio (plan 033 Porte 2)"
)]
struct Args {
    #[arg(long, default_value = ".")]
    root: PathBuf,
    #[arg(long, default_value_t = 9360)]
    port: u16,
    #[arg(long, default_value = "127.0.0.1")]
    host: String,
    #[arg(long, default_value_t = true)]
    watch: bool,
    #[arg(long, hide = true)]
    no_watch: bool,
}

#[derive(Clone)]
pub(crate) struct AppState {
    root: PathBuf,
    port: u16,
    revision: Arc<RwLock<u64>>,
    watcher: Arc<RwLock<WatcherStatus>>,
    agent: Arc<Mutex<AgentStore>>,
    rebuild_lock: Arc<Mutex<()>>,
    agent_token: String,
    remote: bool,
    /// Toast events for GET/POST /agent-events (cap 100, like Python).
    events: Arc<Mutex<EventStore>>,
    /// Concurrency caps for thumbnail tools and headless Chrome.
    thumb_sem: Arc<Semaphore>,
    chrome_sem: Arc<Semaphore>,
    /// Whiteboard command queue (drained by GET /board/poll).
    board: Arc<Mutex<BoardQueue>>,
    /// Serialize notes/board disk writes ; garde la dernière version écrite
    /// par chaque fenêtre (`writer`), voir `workspace::stale_base`.
    workspace_lock: Arc<Mutex<workspace::WorkspaceWriters>>,
    pdf_writes: Arc<documents::PdfWrites>,
    /// Coquille live `/` (+`/figures_index.html`) rendue au boot depuis le
    /// template bundlé — parité Node serveLiveShell, immune au fichier disque.
    live_shell: Option<Arc<str>>,
    /// Studio identity fields (parity with gallery/server Node).
    started_at: String,
    app_version: String,
    bundle_hash: String,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn relevant_change(root: &PathBuf, path: &std::path::Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    if path.file_name().and_then(|name| name.to_str()) == Some("figures_index.html") {
        return None;
    }
    if relative.components().any(|component| {
        matches!(component, std::path::Component::Normal(name)
            if is_excluded_dir(&name.to_string_lossy()))
    }) {
        return None;
    }
    if !is_artifact(path) {
        return None;
    }
    Some(relative.to_string_lossy().replace('\\', "/"))
}

async fn ping(State(state): State<AppState>) -> Json<Value> {
    // Node Studio: { ok, service: "fig-annotate", project }
    Json(json!({
        "ok": true,
        "service": "fig-annotate",
        "project": state.root.to_string_lossy(),
        "backend": "rust",
        "revision": *state.revision.read().await,
        "watcher": state.watcher.read().await.clone(),
    }))
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    // Contract required by Tauri `identity::GALLERY_SERVICE` + Node core.mjs.
    let rebuild_busy = state.rebuild_lock.try_lock().is_err();
    let payload = json!({
        "ok": true,
        "service": "atelier-gallery",
        "pid": std::process::id(),
        "port": state.port,
        "startedAt": state.started_at,
        "projectRoot": state.root,
        "appVersion": state.app_version,
        "bundleHash": state.bundle_hash,
        "tokenRequired": false,
        "backend": "rust",
        "revision": *state.revision.read().await,
        "watcher": state.watcher.read().await.clone(),
        "tasks": {
            "rebuildBusy": rebuild_busy,
            "thumbPermits": state.thumb_sem.available_permits(),
            "chromePermits": state.chrome_sem.available_permits(),
            "toastEvents": state.events.lock().await.len(),
            "boardQueue": state.board.lock().await.len(),
        },
    });
    Json(payload)
}

async fn revision(State(state): State<AppState>) -> Json<Value> {
    Json(serde_json::json!({ "rev": *state.revision.read().await }))
}

async fn data(State(state): State<AppState>) -> impl IntoResponse {
    let path = state.root.join("figures_data.json");
    let mut read = tokio::fs::read(&path).await;
    if read.is_err() {
        // Index absent : le build de boot tourne peut-être encore (il ne
        // bloque plus l'écoute, issue #1). L'attendre plutôt que répondre 404
        // à la coquille qui vient de charger — sinon elle retient la révision
        // d'après-build et n'affiche rien jusqu'au changement suivant.
        drop(state.rebuild_lock.lock().await);
        read = tokio::fs::read(&path).await;
    }
    match read {
        Ok(bytes) => (
            StatusCode::OK,
            [
                ("content-type", "application/json"),
                ("cache-control", "no-cache"),
            ],
            bytes,
        )
            .into_response(),
        Err(error) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": error.to_string() })),
        )
            .into_response(),
    }
}

fn default_gallery_state() -> Value {
    json!({
        "favs": [], "ratings": {}, "hidden": [], "tags": {},
        "hideRules": [], "collections": {}, "workflow": {}
    })
    // fileTypes / pinnedTypes / filePresets restent ABSENTS par défaut : leur
    // absence veut dire « jamais choisi », donc le client garde ses défauts
    // intégrés. Les poser vides ferait apparaître un projet sans aucun type.
}

/// État du projet tel que le disque le porte, complété des clés de base
/// absentes. Fichier absent : état par défaut. Présent mais illisible : 500
/// avec l'erreur (copie `.fig_state.json.corrupt-…` mise de côté), jamais un
/// état vide en 200 que l'onglet réécrirait ensuite par-dessus.
async fn gallery_state(State(state): State<AppState>) -> impl IntoResponse {
    let root = state.root.clone();
    match tokio::task::spawn_blocking(move || atelier_core::gallery_favorites::read(&root)).await {
        Ok(Ok(value)) => (StatusCode::OK, Json(with_state_defaults(value))).into_response(),
        Ok(Err(error)) => state_unreadable(error),
        Err(error) => state_unreadable(std::io::Error::other(error.to_string())),
    }
}

/// File de l'agent, relue si elle était illisible (réparée depuis ?) :
/// un échec de lecture n'est jamais gardé jusqu'à la relance du serveur.
async fn lock_agent(state: &AppState) -> tokio::sync::MutexGuard<'_, agent::AgentStore> {
    let mut store = state.agent.lock().await;
    store.refresh();
    store
}

fn with_state_defaults(value: Value) -> Value {
    let mut out = default_gallery_state();
    if let (Some(out), Value::Object(disk)) = (out.as_object_mut(), value) {
        out.extend(disk);
    }
    out
}

fn state_unreadable(error: std::io::Error) -> axum::response::Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({"error": format!("état de la galerie illisible, rien n'est écrit : {error}")})),
    )
        .into_response()
}

/// Clés d'ensemble et de table que `stateBase` fusionne à trois voies.
const STATE_SET_KEYS: [&str; 2] = ["hidden", "hideRules"];
const STATE_MAP_KEYS: [&str; 4] = ["ratings", "tags", "collections", "workflow"];

/// Applique à `disk` les seuls changements de `requested` par rapport à
/// `base` (ce que l'onglet avait lu) : un ajout fait ailleurs depuis (autre
/// onglet, iPhone) n'est pas effacé par un onglet resté sur une vue ancienne.
fn merge_since_base(key: &str, disk: Option<&Value>, base: &Value, requested: &Value) -> Value {
    if STATE_SET_KEYS.contains(&key) {
        let set = |v: Option<&Value>| -> std::collections::BTreeSet<String> {
            v.and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        };
        let (mut out, base, requested) = (set(disk), set(Some(base)), set(Some(requested)));
        for removed in base.difference(&requested) {
            out.remove(removed);
        }
        out.extend(requested.difference(&base).cloned());
        return json!(out);
    }
    let empty = serde_json::Map::new();
    let mut out = disk.and_then(Value::as_object).cloned().unwrap_or_default();
    let base = base.as_object().unwrap_or(&empty);
    let requested = requested.as_object().unwrap_or(&empty);
    for name in base.keys().chain(requested.keys()) {
        if base.get(name) == requested.get(name) {
            continue;
        }
        match requested.get(name) {
            Some(value) => out.insert(name.clone(), value.clone()),
            None => out.remove(name),
        };
    }
    Value::Object(out)
}

async fn save_gallery_state(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(value): Json<Value>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    if !value.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"state must be an object"})),
        )
            .into_response();
    }
    if serde_json::to_vec(&value)
        .map(|bytes| bytes.len())
        .unwrap_or(usize::MAX)
        > 8 * 1024 * 1024
    {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({"error":"state is too large"})),
        )
            .into_response();
    }
    let _state_lock = match atelier_core::gallery_favorites::lock(&state.root) {
        Ok(lock) => lock,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"state lock failed"}))).into_response(),
    };
    // Le disque d'abord, sous le verrou : illisible → refus (copie mise de
    // côté), jamais un état reconstruit du seul corps reçu.
    let previous = match atelier_core::gallery_favorites::read(&state.root) {
        Ok(value) => value,
        Err(error) => return state_unreadable(error),
    };
    // Fusion par clé : une clé absente du corps garde la valeur du disque
    // (un onglet LaTeX qui ne POSTe que `texReadTheme` n'efface plus favoris,
    // notes et collections) ; `null` l'efface ; une clé présente la remplace.
    let sanitized = sanitize_gallery_state(&value);
    let mut merged = previous.as_object().cloned().unwrap_or_default();
    let base = value.get("stateBase").filter(|v| v.is_object()).map(sanitize_gallery_state);
    for (key, clean) in sanitized.as_object().into_iter().flatten() {
        match value.get(key) {
            // absente du corps : sanitize l'a mise par défaut, le disque gagne
            None => continue,
            Some(Value::Null) => {
                merged.remove(key);
                continue;
            }
            Some(_) => {}
        }
        let next = match (&base, key.as_str()) {
            (Some(base), "favs") if value.get("favsBase").is_none() => {
                atelier_core::gallery_favorites::merge(&previous, &base["favs"], clean)
            }
            (Some(base), k) if STATE_SET_KEYS.contains(&k) || STATE_MAP_KEYS.contains(&k) => {
                merge_since_base(k, previous.get(k), &base[k], clean)
            }
            _ => clean.clone(),
        };
        merged.insert(key.clone(), next);
    }
    if let Some(base) = value.get("favsBase").filter(|v| v.is_array())
        && value.get("favs").is_some()
    {
        merged.insert(
            "favs".into(),
            atelier_core::gallery_favorites::merge(&previous, base, &sanitized["favs"]),
        );
    }
    let merged = Value::Object(merged);
    let counts = json!({
        "ok": true,
        "favs": merged["favs"].as_array().map(Vec::len).unwrap_or(0),
        "ratings": merged["ratings"].as_object().map(serde_json::Map::len).unwrap_or(0),
        "hidden": merged["hidden"].as_array().map(Vec::len).unwrap_or(0),
    });
    match atelier_core::gallery_favorites::write(&state.root, &merged) {
        Ok(()) => (StatusCode::OK, Json(counts)).into_response(),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error":error.to_string()})),
        )
            .into_response(),
    }
}

/// Bascule d'un favori depuis l'APP (barre d'onglet d'un document ouvert),
/// sans passer par la page galerie. Un POST /state partiel ne conviendrait
/// pas : il reconstruit tout l'état à partir du corps reçu, donc un client
/// qui ne connaît que les favoris effacerait notes, tags et collections. Ici
/// on relit le fichier, on ne touche QUE `favs`, et on réécrit.
async fn toggle_favorite(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    let rel = body.get("rel").and_then(Value::as_str).unwrap_or("").trim();
    // Même forme que les `rel` de /data : relatif au projet, séparateurs `/`.
    if rel.is_empty() || rel.len() > 2048 || rel.starts_with('/') || rel.contains("..") {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"rel invalide"})),
        )
            .into_response();
    }
    let _state_lock = match atelier_core::gallery_favorites::lock(&state.root) {
        Ok(lock) => lock,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"state lock failed"}))).into_response(),
    };
    let mut current = match atelier_core::gallery_favorites::read(&state.root) {
        Ok(value) => value,
        Err(error) => return state_unreadable(error),
    };

    let mut favs: std::collections::BTreeSet<String> = current
        .get("favs")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    // `on` absent = bascule ; explicite = idempotent (deux clics rapides sur
    // l'étoile ne doivent pas dépendre de l'ordre d'arrivée des requêtes).
    let fav = match body.get("on").and_then(Value::as_bool) {
        Some(on) => on,
        None => !favs.contains(rel),
    };
    if fav {
        favs.insert(rel.to_string());
    } else {
        favs.remove(rel);
    }
    let count = favs.len();
    current["favs"] = Value::Array(favs.into_iter().map(Value::String).collect());

    match atelier_core::gallery_favorites::write(&state.root, &current) {
        Ok(()) => (
            StatusCode::OK,
            Json(json!({"ok": true, "rel": rel, "fav": fav, "favs": count})),
        )
            .into_response(),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error": error.to_string()})),
        )
            .into_response(),
    }
}

/// Réplique la sanitisation du POST /state Python : mêmes troncatures,
/// mêmes tris, mêmes valeurs autorisées — la validation vit côté serveur.
fn sanitize_gallery_state(request: &Value) -> Value {
    fn scalar(value: &Value) -> String {
        match value {
            Value::String(text) => text.clone(),
            other => other.to_string(),
        }
    }
    fn sorted_strings(value: Option<&Value>) -> Vec<String> {
        let Some(list) = value.and_then(Value::as_array) else {
            return Vec::new();
        };
        let set: std::collections::BTreeSet<String> = list.iter().map(scalar).collect();
        set.into_iter().collect()
    }

    let favs = sorted_strings(request.get("favs"));
    let hidden = sorted_strings(request.get("hidden"));

    let mut ratings = serde_json::Map::new();
    if let Some(map) = request.get("ratings").and_then(Value::as_object) {
        for (key, value) in map {
            if let Some(score) = value.as_i64()
                && (1..=5).contains(&score)
            {
                ratings.insert(key.clone(), json!(score));
            }
        }
    }

    let mut tags = serde_json::Map::new();
    if let Some(map) = request.get("tags").and_then(Value::as_object) {
        for (key, value) in map {
            let Some(list) = value.as_array().filter(|list| !list.is_empty()) else {
                continue;
            };
            let clean: Vec<String> = list
                .iter()
                .map(|tag| scalar(tag).trim().to_string())
                .filter(|tag| !tag.is_empty())
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .take(30)
                .collect();
            if !clean.is_empty() {
                tags.insert(key.clone(), json!(clean));
            }
        }
    }

    let hide_rules: Vec<String> = request
        .get("hideRules")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(|rule| rule.trim().to_string())
                .filter(|rule| !rule.is_empty())
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .take(200)
                .collect()
        })
        .unwrap_or_default();

    let mut collections = serde_json::Map::new();
    if let Some(map) = request.get("collections").and_then(Value::as_object) {
        for (key, value) in map {
            let name: String = key.trim().chars().take(80).collect();
            let Some(list) = value.as_array() else {
                continue;
            };
            if name.is_empty() {
                continue;
            }
            let clean: Vec<String> = list
                .iter()
                .filter_map(Value::as_str)
                .filter(|rel| !rel.trim().is_empty())
                .map(str::to_string)
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .take(1000)
                .collect();
            collections.insert(name, json!(clean));
        }
    }

    let mut workflow = serde_json::Map::new();
    if let Some(map) = request.get("workflow").and_then(Value::as_object) {
        const ALLOWED: [&str; 4] = ["draft", "candidate", "final", "rejected"];
        for (key, value) in map {
            if let Some(status) = value.as_str()
                && ALLOWED.contains(&status)
            {
                workflow.insert(key.clone(), json!(status));
            }
        }
    }

    let mut state = json!({
        "favs": favs,
        "ratings": ratings,
        "hidden": hidden,
        "tags": tags,
        "hideRules": hide_rules,
        "collections": collections,
        "workflow": workflow,
    });
    // Réglages d'éditeur persistés côté serveur (piège n°1 : le localStorage du
    // WebView ne survit pas au redémarrage de l'app). Sans cette entrée dans la
    // liste blanche, le POST du client était accepté puis la clé silencieusement
    // jetée — « Rewrap: auto » retombait à off à chaque relance. Symétrique de
    // la route /state du serveur Node (server/routes/core.mjs).
    // Filtre de types du PROJET (2026-08-24) : le panneau Filtres ne gardait
    // son état que dans le localStorage du WebView, perdu à chaque relance de
    // l'app (piège n°1). Extensions normalisées (minuscules, sans point) —
    // c'est un filtre d'affichage, pas un chemin : rien à échapper, tout à
    // borner. Absent = jamais choisi ; liste vide = choix explicite « rien ».
    fn extension_list(value: Option<&Value>, max: usize) -> Option<Vec<String>> {
        let list = value?.as_array()?;
        Some(
            list.iter()
                .filter_map(Value::as_str)
                .map(|ext| ext.trim().trim_start_matches('.').to_lowercase())
                .filter(|ext| {
                    !ext.is_empty()
                        && ext.len() <= 12
                        && ext.chars().all(|c| c.is_ascii_alphanumeric())
                })
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .take(max)
                .collect(),
        )
    }
    // null = effacement explicite (« Reset filters ») : distinct d'une clé
    // absente, qui elle veut dire « ce POST ne parle pas du filtre » et laisse
    // la valeur du disque intacte. Les nulls sont retirés avant écriture.
    if let Some(Value::Null) = request.get("fileTypes") {
        state["fileTypes"] = Value::Null;
    } else if let Some(types) = extension_list(request.get("fileTypes"), 60) {
        state["fileTypes"] = json!(types);
    }
    if let Some(pinned) = extension_list(request.get("pinnedTypes"), 24) {
        state["pinnedTypes"] = json!(pinned);
    }
    if let Some(list) = request.get("filePresets").and_then(Value::as_array) {
        let presets: Vec<Value> = list
            .iter()
            .filter_map(|preset| {
                let object = preset.as_object()?;
                let id: String = object.get("id")?.as_str()?.trim().chars().take(64).collect();
                let label: String = object
                    .get("label")?
                    .as_str()?
                    .trim()
                    .chars()
                    .take(60)
                    .collect();
                let extensions = extension_list(object.get("extensions"), 60)?;
                if id.is_empty() || label.is_empty() { return None; }
                let mut result = json!({"id": id, "label": label, "extensions": extensions});
                if let Some(view) = object.get("view").filter(|v| v.is_object()) {
                    let mut clean = json!({});
                    for key in ["favorites", "archive", "hidden"] { clean[key] = json!(view.get(key).and_then(Value::as_bool).unwrap_or(false)); }
                    for key in ["collection", "status", "folder", "query", "sort"] {
                        clean[key] = json!(view.get(key).and_then(Value::as_str).unwrap_or("").chars().take(1024).collect::<String>());
                    }
                    clean["rate"] = json!(view.get("rate").and_then(Value::as_u64).unwrap_or(0).min(5));
                    result["view"] = clean;
                }
                Some(result)
            })
            .take(40)
            .collect();
        state["filePresets"] = json!(presets);
    }
    if let Some(p) = request.get("presentation").filter(|v| v.is_object()) {
        let mut widths = json!({});
        for key in ["name", "type", "size", "mtime", "status"] {
            if let Some(width) = p.get("widths").and_then(|w| w.get(key)).and_then(Value::as_f64) {
                widths[key] = json!(width.clamp(70.0, 2400.0));
            }
        }
        state["presentation"] = json!({
            "mode": if p.get("mode").and_then(Value::as_str) == Some("list") { "list" } else { "grid" },
            "size": p.get("size").and_then(Value::as_f64).unwrap_or(185.0).clamp(150.0, 320.0),
            "rows": if p.get("rows").and_then(Value::as_str) == Some("compact") { "compact" } else { "comfortable" },
            "widths": widths,
        });
    }
    if let Some(auto_rewrap) = request.get("texAutoRewrap").and_then(Value::as_bool) {
        state["texAutoRewrap"] = json!(auto_rewrap);
    }
    if let Some(auto_compile) = request.get("texAutoCompile").and_then(Value::as_bool) {
        state["texAutoCompile"] = json!(auto_compile);
    }
    // Réglages de la Lecture et de l'éditeur visuel LaTeX (reading.ts,
    // status_bar.ts) : jetés jusqu'ici par la liste blanche, ils retombaient
    // au défaut à chaque relance.
    if let Some(size) = request.get("texReadFontSize").and_then(Value::as_f64).filter(|v| v.is_finite()) {
        state["texReadFontSize"] = json!(size.round().clamp(13.0, 24.0) as i64);
    }
    if let Some(theme) = request
        .get("texReadTheme")
        .and_then(Value::as_str)
        .filter(|t| ["chat", "dark", "sepia"].contains(t))
    {
        state["texReadTheme"] = json!(theme);
    }
    if let Some(width) = request
        .get("texReadWidth")
        .and_then(Value::as_str)
        .filter(|w| ["column", "full"].contains(w))
    {
        state["texReadWidth"] = json!(width);
    }
    if let Some(visual) = request.get("texVisualEditor").and_then(Value::as_bool) {
        state["texVisualEditor"] = json!(visual);
    }
    state
}

#[derive(serde::Deserialize, Default)]
struct AgentStatusQuery {
    limit: Option<usize>,
}

async fn agent_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<AgentStatusQuery>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let mut payload = lock_agent(&state).await.status(limit);
    if state.agent_token.is_empty() {
        payload["agentHost"] = Value::Null;
    }
    (StatusCode::OK, Json(payload)).into_response()
}

#[derive(serde::Deserialize)]
struct ProvenanceQuery {
    rel: String,
}

#[derive(serde::Deserialize)]
struct ProvQuery {
    file: String,
}

#[derive(serde::Deserialize)]
struct RegenerateRequest {
    rel: String,
}

/// Résout le sidecar `<figure>.prov.json` d'une figure du projet.
///
/// Le sidecar peut ne pas exister : on ne peut donc pas canonicaliser la cible
/// elle-même. Confinement en deux temps — refus lexical de tout composant
/// `..`/racine absolue, puis canonicalisation du DOSSIER parent (qui, lui,
/// existe dès que la figure existe) vérifié sous la racine du projet.
fn resolve_prov_sidecar(root: &Path, rel: &str) -> Result<PathBuf, (StatusCode, &'static str)> {
    let rel = rel.trim();
    if rel.is_empty() || rel.len() > 1024 {
        return Err((StatusCode::BAD_REQUEST, "invalid path"));
    }
    let candidate = Path::new(rel);
    if candidate.is_absolute()
        || candidate
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Err((StatusCode::BAD_REQUEST, "invalid path"));
    }
    // Le client passe le chemin de la FIGURE ; tolérer aussi le sidecar déjà
    // suffixé pour que « ouvrir le prov.json » reste un aller-retour idempotent.
    let sidecar = if rel.ends_with(".prov.json") {
        root.join(rel)
    } else {
        root.join(format!("{rel}.prov.json"))
    };
    let parent = sidecar
        .parent()
        .ok_or((StatusCode::BAD_REQUEST, "invalid path"))?;
    let real_parent =
        fs::canonicalize(parent).map_err(|_| (StatusCode::NOT_FOUND, "no provenance"))?;
    if !real_parent.starts_with(root) {
        return Err((StatusCode::BAD_REQUEST, "invalid path"));
    }
    Ok(real_parent.join(sidecar.file_name().unwrap_or_default()))
}

/// Résumé de la recette d'une figure pour le message d'annotation (chantier
/// 2d) : l'agent reçoit directement le script et la commande qui l'ont
/// produite, au lieu de les chercher. `None` sans sidecar lisible.
fn recipe_brief(root: &Path, rel: &str) -> Option<String> {
    let sidecar = resolve_prov_sidecar(root, rel).ok()?;
    let doc: Value = serde_json::from_str(&fs::read_to_string(&sidecar).ok()?).ok()?;
    let entry = doc.get("history")?.as_array()?.first()?;
    let first = |key: &str| {
        entry
            .get(key)
            .and_then(Value::as_array)
            .and_then(|list| list.iter().find_map(Value::as_str))
            .map(str::to_string)
    };
    let script = first("scripts");
    let command = entry
        .get("command")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| first("commands"));
    if script.is_none() && command.is_none() {
        return None;
    }
    let mut lines = vec![format!("Recette de la figure : {}", sidecar.to_string_lossy())];
    if let Some(script) = script {
        lines.push(format!("Script qui l'a produite : {script}"));
    }
    if let Some(command) = command {
        lines.push(format!("Commande : {command}"));
    }
    if let Some(conda) = entry.pointer("/env/conda").and_then(Value::as_str) {
        lines.push(format!("Env conda : {conda}"));
    }
    Some(lines.join("\n"))
}

/// `GET /prov?file=<rel>` — sert le sidecar de provenance d'une figure
/// (spec `docs/superpowers/specs/2026-08-27-provenance-figures-design.md`, C).
/// La webview ne lit jamais le disque : le panneau Provenance du viewer passe
/// par ici. Absent = 404 propre, JSON illisible = 422 (le panneau le distingue
/// d'une figure sans provenance), hors projet = 400.
async fn prov(State(state): State<AppState>, Query(query): Query<ProvQuery>) -> impl IntoResponse {
    let sidecar = match resolve_prov_sidecar(&state.root, &query.file) {
        Ok(path) => path,
        Err((status, error)) => {
            return (status, Json(json!({"ok":false,"error":error}))).into_response();
        }
    };
    let Ok(raw) = tokio::fs::read_to_string(&sidecar).await else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"ok":false,"error":"no provenance"})),
        )
            .into_response();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({"ok":false,"error":"invalid prov.json","path":sidecar.to_string_lossy()})),
        )
            .into_response();
    };
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "file": query.file,
            "path": sidecar.to_string_lossy(),
            "prov": parsed,
        })),
    )
        .into_response()
}

async fn provenance(
    State(state): State<AppState>,
    Query(query): Query<ProvenanceQuery>,
) -> impl IntoResponse {
    let path = state.root.join("figures_data.json");
    let Ok(raw) = tokio::fs::read_to_string(path).await else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"error":"figures_data.json not found"})),
        )
            .into_response();
    };
    let Ok(data) = serde_json::from_str::<Value>(&raw) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error":"invalid figures_data.json"})),
        )
            .into_response();
    };
    let item = data
        .get("files")
        .and_then(Value::as_array)
        .and_then(|files| {
            files
                .iter()
                .find(|file| file.get("rel").and_then(Value::as_str) == Some(query.rel.as_str()))
        });
    match item {
        Some(item) => (
            StatusCode::OK,
            Json(json!({"ok":true,"rel":query.rel,"provenance":item.get("provenance")})),
        )
            .into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(json!({"error":"artifact not found"})),
        )
            .into_response(),
    }
}

async fn regenerate(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<RegenerateRequest>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    let data_path = state.root.join("figures_data.json");
    let Ok(raw) = tokio::fs::read_to_string(data_path).await else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"error":"figures_data.json not found"})),
        )
            .into_response();
    };
    let Ok(data) = serde_json::from_str::<Value>(&raw) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error":"invalid figures_data.json"})),
        )
            .into_response();
    };
    let Some(command) = data
        .get("files")
        .and_then(Value::as_array)
        .and_then(|files| {
            files
                .iter()
                .find(|file| file.get("rel").and_then(Value::as_str) == Some(request.rel.as_str()))
        })
        .and_then(|file| file.get("provenance"))
        .and_then(|provenance| provenance.get("command"))
        .and_then(Value::as_array)
    else {
        return (
            StatusCode::CONFLICT,
            Json(json!({"error":"no declared argv command for this artifact"})),
        )
            .into_response();
    };
    // Même validation que Python : 1-32 arguments, chacun une chaîne de
    // 1 à 2000 caractères, et un seul message d'erreur pour tous les cas.
    let valid = !command.is_empty()
        && command.len() <= 32
        && command.iter().all(|arg| {
            arg.as_str()
                .is_some_and(|text| !text.is_empty() && text.chars().count() <= 2000)
        });
    if !valid {
        return (
            StatusCode::CONFLICT,
            Json(json!({"error":"no declared argv command for this artifact"})),
        )
            .into_response();
    }
    let program = command[0].as_str().unwrap_or_default();
    let args: Vec<&str> = command.iter().skip(1).filter_map(Value::as_str).collect();
    let result = tokio::time::timeout(
        Duration::from_secs(900),
        Command::new(program)
            .args(args)
            .current_dir(&state.root)
            .output(),
    )
    .await;
    match result {
        Ok(Ok(output)) => {
            let ok = output.status.success();
            let mut combined = String::from_utf8_lossy(&output.stdout).into_owned();
            combined.push_str(&String::from_utf8_lossy(&output.stderr));
            if ok {
                // Python relance le rebuild en arrière-plan sans bloquer la réponse.
                let root = state.root.clone();
                let watcher = state.watcher.clone();
                let revision = state.revision.clone();
                let lock = state.rebuild_lock.clone();
                tokio::spawn(async move {
                    rebuild(&root, &watcher, &revision, &lock).await;
                });
            }
            (
                StatusCode::OK,
                Json(json!({
                    "ok": ok,
                    "returncode": output.status.code().unwrap_or(-1),
                    "output": tail_chars(&combined, 6000),
                })),
            )
                .into_response()
        }
        Ok(Err(error)) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":error.to_string()})),
        )
            .into_response(),
        Err(_) => (
            StatusCode::REQUEST_TIMEOUT,
            Json(json!({"error":"regeneration timed out"})),
        )
            .into_response(),
    }
}

/// Derniers `limit` caractères (pas octets) d'un texte — équivalent du
/// slicing négatif Python utilisé pour borner les sorties de subprocess.
fn tail_chars(text: &str, limit: usize) -> String {
    let count = text.chars().count();
    text.chars().skip(count.saturating_sub(limit)).collect()
}

/// Même garde que les routes Python à cap explicite : Content-Length requis,
/// non nul et sous la limite (sinon 400 « bad size »).
fn body_size_allowed(headers: &HeaderMap, limit: u64) -> bool {
    headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .map(|length| length > 0 && length <= limit)
        .unwrap_or(false)
}

#[derive(serde::Deserialize)]
struct IdsRequest {
    ids: Vec<String>,
    destination: Option<String>,
    consumer: Option<String>,
    status: Option<String>,
    result: Option<String>,
    error: Option<String>,
}

#[derive(serde::Deserialize)]
struct RegisterRequest {
    consumer: String,
    destination: String,
    label: Option<String>,
    #[serde(rename = "threadId", alias = "thread_id")]
    thread_id: Option<String>,
    automatic: Option<bool>,
    pid: Option<Value>,
}

#[derive(serde::Deserialize)]
struct SelectionQuery {
    consumer: String,
    destination: Option<String>,
}

fn loopback_origin(headers: &HeaderMap, own_port: u16) -> bool {
    let Some(origin) = headers.get("origin").and_then(|value| value.to_str().ok()) else {
        return true; // probes, navigation, fetch même origine : pas d'Origin
    };
    // webview de l'app (parité Node plan 005 : « origine webview autorisée »)
    if origin == "tauri://localhost" {
        return true;
    }
    let Some(rest) = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"))
    else {
        return false; // schémas inconnus et Origin « null » (iframe sandboxée)
    };
    let authority = rest.split('/').next().unwrap_or_default();
    let (host, port) = if let Some(value) = authority.strip_prefix('[') {
        let host = value.split(']').next().unwrap_or_default();
        let port = authority
            .split("]:")
            .nth(1)
            .and_then(|p| p.parse::<u16>().ok());
        (host, port)
    } else {
        let mut parts = authority.split(':');
        let host = parts.next().unwrap_or_default();
        let port = parts.next().and_then(|p| p.parse::<u16>().ok());
        (host, port)
    };
    // MÊME origine seulement, port compris : un autre serveur loopback ne peut
    // pas piloter la galerie (parité Node plan 005 — l'autre port → 403)
    let default_port = if origin.starts_with("https://") {
        443
    } else {
        80
    };
    matches!(host, "127.0.0.1" | "localhost" | "::1") && port.unwrap_or(default_port) == own_port
}

fn authorized(headers: &HeaderMap, token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    let expected = format!("Bearer {token}");
    headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value == expected)
}

/// Vrai si `authority` (la valeur d'un en-tête `Host`) désigne CE serveur par
/// un nom de boucle locale : `localhost` ou une adresse IP littérale de boucle
/// locale, suivis ou non du port du serveur. Tout autre nom est étranger, même
/// s'il se résout vers 127.0.0.1 — c'est justement le cas à refuser.
///
/// Le port est facultatif : un navigateur ne l'omet que sur le port 80, et la
/// sonde `check_frame` (atelier-workspace `scan.rs`) n'en envoie jamais. Quand
/// il est présent, c'est celui du serveur, comme pour `Origin`.
fn loopback_authority(authority: &str, own_port: u16) -> bool {
    let port = if let Some(rest) = authority.strip_prefix('[') {
        // adresse IPv6 entre crochets : `[::1]` ou `[::1]:<port>`
        let Some((host, after)) = rest.split_once(']') else {
            return false;
        };
        if !host.parse::<Ipv6Addr>().is_ok_and(|ip| ip.is_loopback()) {
            return false;
        }
        match after.strip_prefix(':') {
            Some(port) => Some(port),
            None if after.is_empty() => None,
            None => return false,
        }
    } else {
        let (host, port) = match authority.split_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (authority, None),
        };
        // `localhost.` (point final) est le même nom ; la casse ne compte pas
        let name = host.strip_suffix('.').unwrap_or(host);
        let local = name.eq_ignore_ascii_case("localhost")
            || host.parse::<Ipv4Addr>().is_ok_and(|ip| ip.is_loopback());
        if !local {
            return false;
        }
        port
    };
    match port {
        None => true,
        Some(port) => {
            !port.is_empty()
                && port.bytes().all(|b| b.is_ascii_digit())
                && port.parse::<u16>() == Ok(own_port)
        }
    }
}

/// Garde contre le DNS rebinding. Une page servie depuis `evil.example`, dont
/// le nom est ensuite re-résolu vers 127.0.0.1, interroge la galerie en MÊME
/// origine : ses GET n'ont pas d'`Origin`, donc `loopback_origin` les accepte.
/// Leur `Host` reste pourtant celui de l'attaquant — un navigateur ne laisse
/// pas une page le réécrire. On exige donc un `Host` de boucle locale.
///
/// Sans `Host` (HTTP/1.0 d'une sonde), on accepte, comme sans `Origin` : tout
/// navigateur en envoie un, et un client qui n'est pas un navigateur n'a pas
/// besoin de rebinding pour lire la boucle locale. Deux `Host` : refusé.
fn loopback_host(headers: &HeaderMap, own_port: u16) -> bool {
    let mut hosts = headers.get_all(header::HOST).iter();
    let Some(host) = hosts.next() else {
        return true;
    };
    hosts.next().is_none()
        && host
            .to_str()
            .is_ok_and(|value| loopback_authority(value, own_port))
}

pub(crate) fn request_allowed(headers: &HeaderMap, state: &AppState) -> bool {
    (!state.remote
        && loopback_origin(headers, state.port)
        && loopback_host(headers, state.port))
        || authorized(headers, &state.agent_token)
}

fn trusted_static_path(requested: &str, bytes: &[u8]) -> bool {
    if requested.is_empty() || requested == "figures_index.html" {
        return true;
    }
    let Some(rel) = requested.strip_prefix(".fig_thumbs/") else {
        return false;
    };
    let Some(assets) = std::env::var_os("ATELIER_ASSETS_DIR")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("ATELIER_TOOL_ROOT").map(|root| PathBuf::from(root).join("assets"))
        })
    else {
        return false;
    };
    let Ok(candidate) = atelier_core::safe_project_path(&assets, rel) else {
        return false;
    };
    fs::read(candidate).is_ok_and(|bundled| bundled == bytes)
}

const VIDEO_EXTS: &[&str] = &["mp4", "m4v", "mov", "webm"];

fn is_video_path(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| VIDEO_EXTS.iter().any(|v| v.eq_ignore_ascii_case(e)))
}

/// Origine à échoyer dans `Access-Control-Allow-Origin` : seulement celles que
/// la frontière d'origine accepte déjà. Nécessaire car la webview de l'app
/// (`tauri://localhost`) applique CORS sur ses fetch vers 127.0.0.1 — sans cet
/// écho, WKWebView bloque des réponses que le serveur a pourtant servies.
fn cors_allowed_origin(headers: &HeaderMap, own_port: u16, agent_token: &str) -> Option<HeaderValue> {
    let origin = headers.get("origin")?.to_str().ok()?;
    if !(loopback_origin(headers, own_port) || authorized(headers, agent_token)) {
        return None;
    }
    HeaderValue::from_str(origin).ok()
}

/// Préflight CORS global (parité Python `do_OPTIONS` → 200 `{}`) + écho ACAO
/// sur toutes les réponses aux origines de confiance.
async fn cors_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> axum::response::Response {
    let allow = cors_allowed_origin(req.headers(), state.port, &state.agent_token);
    if req.method() == Method::OPTIONS {
        let mut resp = (StatusCode::OK, Json(json!({}))).into_response();
        if let Some(origin) = allow {
            let h = resp.headers_mut();
            h.insert("access-control-allow-origin", origin);
            h.insert(
                "access-control-allow-methods",
                HeaderValue::from_static("GET, POST, OPTIONS"),
            );
            h.insert(
                "access-control-allow-headers",
                HeaderValue::from_static("content-type, authorization"),
            );
            h.insert("access-control-max-age", HeaderValue::from_static("600"));
            h.insert(header::VARY, HeaderValue::from_static("origin"));
        }
        return resp;
    }
    let mut resp = next.run(req).await;
    if let Some(origin) = allow {
        let h = resp.headers_mut();
        h.insert("access-control-allow-origin", origin);
        h.insert(header::VARY, HeaderValue::from_static("origin"));
    }
    resp
}

/// Frontière d'origine (plan 005) appliquée AVANT tout routage — parité avec
/// le serveur Node qui refuse l'inter-origines en amont. Les vérifications
/// locales des handlers restent (défense en profondeur), mais plus aucune
/// route ne peut être oubliée (vu : /data servi à une origine externe).
async fn origin_guard_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> axum::response::Response {
    if !request_allowed(req.headers(), &state) {
        // le motif distingue un Host étranger (DNS rebinding, redirection de
        // port vers un autre port local) d'une origine étrangère
        let error = if !state.remote && !loopback_host(req.headers(), state.port) {
            "loopback host required"
        } else {
            "loopback origin required"
        };
        return (StatusCode::FORBIDDEN, Json(json!({"error": error}))).into_response();
    }
    next.run(req).await
}

async fn remote_auth_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> axum::response::Response {
    if state.remote && !authorized(req.headers(), &state.agent_token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error": "bearer token required"})),
        )
            .into_response();
    }
    next.run(req).await
}

/// `/` et `/figures_index.html` — coquille LIVE depuis le template bundlé
/// (parité Node serveLiveShell) ; fallback disque si les assets manquent.
async fn live_shell_route(State(state): State<AppState>) -> axum::response::Response {
    let headers = [
        ("content-type", "text/html; charset=utf-8"),
        ("cache-control", "no-cache"),
    ];
    if let Some(html) = &state.live_shell {
        return (StatusCode::OK, headers, html.to_string()).into_response();
    }
    match tokio::fs::read(state.root.join("figures_index.html")).await {
        Ok(bytes) => (StatusCode::OK, headers, bytes).into_response(),
        Err(_) => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}

async fn static_asset(
    State(state): State<AppState>,
    method: Method,
    headers: HeaderMap,
    uri: Uri,
) -> impl IntoResponse {
    if method != Method::GET && method != Method::HEAD {
        return (StatusCode::METHOD_NOT_ALLOWED, "method not allowed").into_response();
    }
    // Le chemin d'URI arrive encodé : `tp6 [1] (06 nov).pdf` devient
    // `tp6%20[1]%20(06%20nov).pdf`. Sans décodage, aucun fichier dont le nom
    // porte une espace ou un caractère réservé n'était trouvé (404). Le
    // décodage précède la garde `safe_project_path`, qui confine donc aussi
    // un `%2e%2e` décodé.
    let Some(decoded) = decode_uri_path(uri.path()) else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    let requested = decoded.trim_start_matches('/');
    let requested = if requested.is_empty() {
        "figures_index.html"
    } else {
        requested
    };
    let bundled = requested.strip_prefix(".fig_thumbs/").and_then(|rel| {
        std::env::var_os("ATELIER_ASSETS_DIR")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("ATELIER_TOOL_ROOT").map(|root| PathBuf::from(root).join("assets"))
            })
            .and_then(|assets| atelier_core::safe_project_path(&assets, rel).ok())
            .filter(|path| path.is_file())
    });
    let path = match bundled {
        Some(path) => path,
        None => match atelier_core::safe_project_path(&state.root, requested) {
            Ok(path) => path,
            Err(_) => return (StatusCode::NOT_FOUND, "not found").into_response(),
        },
    };
    let Ok(metadata) = tokio::fs::metadata(&path).await else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    if !metadata.is_file() {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }

    // PDF.js and video both need seekable, progressively streamed bodies.
    if is_video_path(&path) || path.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf")) {
        return serve_video(&path, &metadata, method, &headers).await;
    }

    // Injection de sel_overlay.js requiert de réécrire les octets HTML à
    // chaque requête (le contenu servi n'est jamais celui du disque) — pas
    // d'ETag pour cette branche (documenté dans le rapport de la tâche 3).
    // Le HTML mis à part, le fichier est servi tel quel : un ETag faible
    // (mtime+taille) permet un aller-retour 304 sans relire le disque —
    // notable pour le bundle pdf.js (~1,4 Mo) rechargé à chaque iframe.
    let is_html = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"));
    if !is_html {
        let etag = ranged::etag_for_metadata(&metadata);
        if ranged::matches_if_none_match(&headers, &etag) {
            let mut resp = (StatusCode::NOT_MODIFIED, ()).into_response();
            let hdrs = resp.headers_mut();
            hdrs.insert(
                header::ETAG,
                HeaderValue::from_str(&etag)
                    .unwrap_or_else(|_| HeaderValue::from_static("W/\"0-0\"")),
            );
            hdrs.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
            return resp;
        }
    }

    let Ok(mut bytes) = tokio::fs::read(&path).await else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "read failed").into_response();
    };
    let mut content_type = mime_guess::from_path(&path)
        .first_or_octet_stream()
        .to_string();

    let trusted = trusted_static_path(requested, &bytes);
    if is_html && !trusted {
        let tag = br#"<script defer src="/.fig_thumbs/sel_overlay.js?v=3"></script>"#;
        let lower = bytes.to_ascii_lowercase();
        if let Some(i) = find_subslice(&lower, b"</body>") {
            let mut out = Vec::with_capacity(bytes.len() + tag.len());
            out.extend_from_slice(&bytes[..i]);
            out.extend_from_slice(tag);
            out.extend_from_slice(&bytes[i..]);
            bytes = out;
        } else {
            bytes.extend_from_slice(tag);
        }
        content_type = "text/html; charset=utf-8".into();
    }

    let mut response = (
        StatusCode::OK,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_str(&content_type)
                    .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
        ],
        if method == Method::HEAD {
            Vec::new()
        } else {
            bytes
        },
    )
        .into_response();
    if !is_html {
        let etag = ranged::etag_for_metadata(&metadata);
        response.headers_mut().insert(
            header::ETAG,
            HeaderValue::from_str(&etag).unwrap_or_else(|_| HeaderValue::from_static("W/\"0-0\"")),
        );
    }
    let executable = content_type.starts_with("text/html")
        || content_type == "application/xhtml+xml"
        || content_type == "image/svg+xml";
    if !trusted && executable {
        response.headers_mut().insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("sandbox allow-scripts allow-forms allow-modals allow-popups"),
        );
    }
    response
}

/// Décode le chemin d'une URI (`%20` → espace, `%5B` → `[`…). `None` si le
/// résultat n'est pas de l'UTF-8 ou contient un octet nul : aucun fichier du
/// projet ne peut correspondre.
fn decode_uri_path(raw: &str) -> Option<String> {
    let decoded = percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .ok()?
        .into_owned();
    (!decoded.contains('\0')).then_some(decoded)
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).rposition(|w| w == needle)
}

async fn serve_video(
    path: &std::path::Path,
    _metadata: &std::fs::Metadata,
    method: Method,
    headers: &HeaderMap,
) -> axum::response::Response {
    let ctype = mime_guess::from_path(path)
        .first_or_octet_stream()
        .to_string();
    ranged::serve_file_ranged(path, &ctype, &method, headers).await
}

async fn quote(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    // Mêmes règles que le /quote Python : corps borné à 1 Mo, rel + text
    // obligatoires (chaînes), text tronqué à 100 000, comment à 10 000,
    // message « chemin (p.X) : « … » ».
    if !body_size_allowed(&headers, 1024 * 1024) {
        return (StatusCode::BAD_REQUEST, Json(json!({"error":"bad size"}))).into_response();
    }
    let (Some(raw_rel), Some(raw_text)) = (
        request.get("rel").and_then(Value::as_str),
        request.get("text").and_then(Value::as_str),
    ) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"rel and text must be strings"})),
        )
            .into_response();
    };
    // Un PDF Zotero est servi sous `zotero/<clé>/<fichier>` : ce chemin
    // n'existe PAS dans le projet, et le résoudre comme tel faisait échouer
    // tout envoi au chat depuis un article de la bibliothèque (vécu
    // 2026-08-16 : « file not found », silencieux côté lecteur).
    let trimmed = raw_rel.trim();
    let zotero_full = zotero::zotero_pdf_path(trimmed);
    let Some(full) = zotero_full
        .or_else(|| atelier_core::safe_project_path(&state.root, trimmed).ok())
    else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"error":"file not found"})),
        )
            .into_response();
    };
    if !full.is_file() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"error":"file not found"})),
        )
            .into_response();
    }
    let rel = full
        .strip_prefix(&state.root)
        .unwrap_or(&full)
        .to_string_lossy()
        .replace('\\', "/");
    let text: String = raw_text.trim().chars().take(100_000).collect();
    if text.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"text is required"})),
        )
            .into_response();
    }
    let page = request.get("page").cloned().unwrap_or(Value::Null);
    let page_text = match &page {
        Value::String(value) => value.clone(),
        Value::Number(value) => value.to_string(),
        _ => String::new(),
    };
    let loc = if !page_text.is_empty() && page_text != "html" {
        format!(" (p.{page_text})")
    } else {
        String::new()
    };
    let mut message = format!("{}{loc} : \u{ab} {text} \u{bb} ", full.to_string_lossy());
    let comment: String = request
        .get("comment")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .chars()
        .take(10_000)
        .collect();
    if !comment.is_empty() {
        message = format!("{}\nCommentaire : {comment}", message.trim_end());
    }
    let direct = request
        .get("direct")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let held = request
        .get("held")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if state.agent_token.is_empty() {
        return (
            StatusCode::OK,
            Json(json!({
                "ok": true, "message": message, "queuedForAgent": false,
                "agentHost": Value::Null,
            })),
        )
            .into_response();
    }
    let mut agent = lock_agent(&state).await;
    let mut payload = serde_json::Map::new();
    payload.insert("type".to_string(), json!("text_annotation"));
    payload.insert("path".to_string(), json!(rel));
    payload.insert("page".to_string(), page);
    payload.insert("selection".to_string(), json!(text));
    payload.insert("comment".to_string(), json!(comment));
    payload.insert(
        "anchor".to_string(),
        agent::normalize_anchor(&request, &rel),
    );
    payload.insert("message".to_string(), json!(message));
    payload.insert("requestedDirect".to_string(), json!(direct));
    payload.extend(agent.delivery(
        request.get("action").and_then(Value::as_str),
        direct,
        request.get("destination").and_then(Value::as_str),
        request.get("batchId").and_then(Value::as_str),
        held,
    ));
    match agent.enqueue_event(payload) {
        Ok(event) => (
            StatusCode::OK,
            Json(json!({
                "embedded": true,
                "message": message,
                "agentHost": "codex",
                "queuedForAgent": true,
                "agentSelectionId": event["id"],
                "agentSelectionStatus": event["status"],
            })),
        )
            .into_response(),
        Err(error) => (StatusCode::CONFLICT, Json(json!({"error": error}))).into_response(),
    }
}

fn safe_annotation_stem(value: &str) -> String {
    let stem = std::path::Path::new(value)
        .file_stem()
        .and_then(|part| part.to_str())
        .unwrap_or("figure");
    let clean: String = stem
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    if clean.is_empty() {
        "figure".to_string()
    } else {
        clean.chars().take(120).collect()
    }
}

async fn save_annotation(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    let Some(name) = request.get("name").and_then(Value::as_str) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"name and dataURL are required"})),
        )
            .into_response();
    };
    let Some(data_url) = request.get("dataURL").and_then(Value::as_str) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"name and dataURL are required"})),
        )
            .into_response();
    };
    let Some((prefix, encoded)) = data_url.split_once(',') else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"PNG dataURL required"})),
        )
            .into_response();
    };
    if !prefix.starts_with("data:image/png;base64") {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"PNG dataURL required"})),
        )
            .into_response();
    }
    let Ok(raw) = BASE64.decode(encoded) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"invalid PNG dataURL"})),
        )
            .into_response();
    };
    if raw.is_empty() || raw.len() > 64 * 1024 * 1024 {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({"error":"bad image size"})),
        )
            .into_response();
    }
    let out_dir = state.root.join(".fig_thumbs").join("annotation-previews");
    if let Err(error) = fs::create_dir_all(&out_dir) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error":error.to_string()})),
        )
            .into_response();
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let rel = format!(
        ".fig_thumbs/annotation-previews/{}_annot_{}.png",
        safe_annotation_stem(name),
        stamp
    );
    let Ok(path) = atelier_core::safe_project_path(&state.root, &rel) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"invalid annotation path"})),
        )
            .into_response();
    };
    if let Err(error) = tokio::fs::write(&path, raw).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"error":error.to_string()})),
        )
            .into_response();
    }
    let direct = request
        .get("direct")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let notes = request.get("notes").cloned().unwrap_or_else(|| json!([]));
    // Lot 2 (2026-11-16) : chaque note part avec sa position en pourcentages
    // et, quand le client le donne, un recadrage de sa zone écrit à côté de
    // l'image annotée. Un recadrage qui ne s'écrit pas ne bloque pas l'envoi.
    let sent_notes = figure_notes::parse(request.get("notes"));
    let mut crops: Vec<Option<String>> = Vec::with_capacity(sent_notes.len());
    for note in &sent_notes {
        let mut written = None;
        if let (Some(bytes), Some(number)) = (note.crop.as_ref(), note.number()) {
            let crop_rel = format!(
                ".fig_thumbs/annotation-previews/{}_annot_{}_note{}.png",
                safe_annotation_stem(name),
                stamp,
                number
            );
            if let Ok(crop_path) = atelier_core::safe_project_path(&state.root, &crop_rel)
                && tokio::fs::write(&crop_path, bytes).await.is_ok()
            {
                written = Some(crop_rel);
            }
        }
        crops.push(written);
    }
    let mut message = rel.clone();
    if let Some(items) = notes.as_array() {
        let lines: Vec<String> = items
            .iter()
            .filter_map(|item| {
                let number = item.get("n").map(Value::to_string)?;
                let text = item.get("text").and_then(Value::as_str)?;
                Some(format!("{}. {}", number.trim_matches('"'), text))
            })
            .collect();
        if !lines.is_empty() {
            message.push_str("\nAnnotations (badges numerotes sur l'image) :\n");
            message.push_str(&lines.join("\n"));
        }
    }
    // Après la liste : la carte du fil s'arrête à cette ligne (voir
    // `src/lib/figureAnnotation.ts`), l'agent lit la suite.
    let positions = figure_notes::position_lines(&sent_notes, &crops);
    if !positions.is_empty() {
        message.push_str(
            "\nPositions des notes : en % de la largeur (x) et de la hauteur (y) de l'image, origine en haut à gauche.\n",
        );
        message.push_str(&positions.join("\n"));
    }
    if let Some(context) = request.get("sourceContext").and_then(Value::as_str).filter(|s| s.len() <= 4096 && !s.is_empty()) {
        message.push('\n');
        message.push_str(context);
    }
    let recipe = request
        .get("rel")
        .and_then(Value::as_str)
        .and_then(|rel| recipe_brief(&state.root, rel));
    if let Some(brief) = recipe.as_deref() {
        message.push('\n');
        message.push_str(brief);
    }
    if direct {
        message.push_str(if recipe.is_some() {
            "\nApplique directement ces annotations : modifie ce script, fais les corrections demandees et relance cette commande pour regenerer la figure."
        } else {
            "\nApplique directement ces annotations : retrouve le script qui genere cette figure, fais les corrections demandees et regenere la figure."
        });
    }
    if state.agent_token.is_empty() || request.get("previewOnly").and_then(Value::as_bool) == Some(true) {
        return (
            StatusCode::OK,
            Json(json!({
                "embedded": request.get("embed").and_then(Value::as_bool).unwrap_or(false),
                "message": message,
                "agentHost": Value::Null,
                "queuedForAgent": false,
                "path": rel,
            })),
        )
            .into_response();
    }
    let held = request
        .get("held")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut agent = lock_agent(&state).await;
    let mut payload = serde_json::Map::new();
    payload.insert("type".to_string(), json!("image_annotation"));
    payload.insert("path".to_string(), json!(rel));
    payload.insert(
        "original".to_string(),
        request.get("name").cloned().unwrap_or(Value::Null),
    );
    payload.insert(
        "notes".to_string(),
        figure_notes::agent_notes(&sent_notes, &crops),
    );
    payload.insert(
        "anchor".to_string(),
        json!({"kind": "image-region", "x": 0, "y": 0, "width": 1, "height": 1}),
    );
    payload.insert("message".to_string(), json!(message));
    payload.insert("requestedDirect".to_string(), json!(direct));
    payload.extend(agent.delivery(
        request.get("action").and_then(Value::as_str),
        direct,
        request.get("destination").and_then(Value::as_str),
        request.get("batchId").and_then(Value::as_str),
        held,
    ));
    let queued = match agent.enqueue_event(payload) {
        Ok(event) => event,
        Err(error) => return (StatusCode::CONFLICT, Json(json!({"error":error}))).into_response(),
    };
    (
        StatusCode::OK,
        Json(json!({
            "embedded": request.get("embed").and_then(Value::as_bool).unwrap_or(false),
            "message": message,
            "agentHost": "codex",
            "queuedForAgent": true,
            "agentSelectionId": queued["id"],
            "agentSelectionStatus": queued["status"],
            "path": rel,
        })),
    )
        .into_response()
}

async fn get_agent_selection(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) || !authorized(&headers, &state.agent_token) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"agent authorization required"})),
        )
            .into_response();
    }
    let agent = lock_agent(&state).await;
    let (pending, latest) = agent.peek();
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "usage": "POST an annotation here; Codex reads it through the Atelier MCP tool",
            "pending": pending,
            "latest": latest,
        })),
    )
        .into_response()
}

#[derive(serde::Deserialize)]
struct PreferencesRequest {
    destination: String,
    automatic: Option<bool>,
    label: Option<String>,
}

async fn agent_preferences(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<PreferencesRequest>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    let mut agent = lock_agent(&state).await;
    match agent.set_preferences(&request.destination, request.automatic, request.label) {
        Ok(destination) => (
            StatusCode::OK,
            Json(json!({"ok": true, "destination": destination})),
        )
            .into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"error": error}))).into_response(),
    }
}

#[derive(serde::Deserialize)]
struct BatchRequest {
    #[serde(rename = "batchId", alias = "batch_id")]
    batch_id: Option<String>,
}

async fn batch_release(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<BatchRequest>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    let batch_id = request.batch_id.unwrap_or_default();
    let mut agent = lock_agent(&state).await;
    match agent.release_batch(&batch_id) {
        Ok(released) => {
            let ids: Vec<_> = released
                .iter()
                .filter_map(|item| item.get("id").cloned())
                .collect();
            (
                StatusCode::OK,
                Json(json!({"ok": true, "released": released.len(), "ids": ids})),
            )
                .into_response()
        }
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"error": error}))).into_response(),
    }
}

async fn batch_cancel(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<BatchRequest>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    let batch_id = request.batch_id.unwrap_or_default();
    let mut agent = lock_agent(&state).await;
    match agent.cancel_batch(&batch_id) {
        Ok(cancelled) => {
            let ids: Vec<_> = cancelled
                .iter()
                .filter_map(|item| item.get("id").cloned())
                .collect();
            (
                StatusCode::OK,
                Json(json!({"ok": true, "cancelled": cancelled.len(), "ids": ids})),
            )
                .into_response()
        }
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"error": error}))).into_response(),
    }
}

async fn selection(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> impl IntoResponse {
    if !authorized(&headers, &state.agent_token) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"agent authorization required"})),
        )
            .into_response();
    }
    // Même contrat que le /agent-selection Python : corps borné à 1 Mo,
    // path|rel obligatoire, type par défaut "annotation", aucun champ texte
    // requis (les annotations d'artefact n'en ont pas) — la sélection texte
    // passe par /quote. source/region/anchor/notes suivent les mêmes
    // normalisations.
    if !body_size_allowed(&headers, 1024 * 1024) {
        return (StatusCode::BAD_REQUEST, Json(json!({"error":"bad size"}))).into_response();
    }
    let raw_rel = request
        .get("path")
        .or_else(|| request.get("rel"))
        .cloned()
        .unwrap_or(json!(""));
    let Some(requested_path) = raw_rel.as_str().map(str::trim) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"path must be a string"})),
        )
            .into_response();
    };
    let mut agent = lock_agent(&state).await;
    let rel = match agent.resolve_rel(requested_path) {
        Ok(rel) if !requested_path.is_empty() => rel,
        _ => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({"error": format!("file not found: {requested_path}")})),
            )
                .into_response();
        }
    };
    let source = request
        .get("source")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .and_then(|value| agent.resolve_rel(value).ok());
    let event_type: String = request
        .get("type")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or("annotation")
        .chars()
        .take(80)
        .collect();
    let comment: String = request
        .get("comment")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .chars()
        .take(10_000)
        .collect();
    let direct = request
        .get("direct")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let held = request
        .get("held")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let region = request
        .get("region")
        .filter(|value| value.is_object())
        .cloned()
        .unwrap_or(Value::Null);
    let mut payload = serde_json::Map::new();
    payload.insert("type".to_string(), json!(event_type));
    payload.insert("path".to_string(), json!(rel));
    payload.insert(
        "source".to_string(),
        source.map(|s| json!(s)).unwrap_or(Value::Null),
    );
    payload.insert("comment".to_string(), json!(comment));
    payload.insert("region".to_string(), region);
    payload.insert(
        "anchor".to_string(),
        agent::normalize_anchor(&request, &rel),
    );
    payload.insert(
        "notes".to_string(),
        agent::normalize_notes(request.get("notes")),
    );
    payload.insert("requestedDirect".to_string(), json!(direct));
    payload.extend(agent.delivery(
        request.get("action").and_then(Value::as_str),
        direct,
        request.get("destination").and_then(Value::as_str),
        request.get("batchId").and_then(Value::as_str),
        held,
    ));
    match agent.enqueue_event(payload) {
        Ok(event) => (
            StatusCode::OK,
            Json(json!({"ok":true,"queuedForAgent":true,"id":event["id"]})),
        )
            .into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"error":error}))).into_response(),
    }
}

async fn register_consumer(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<RegisterRequest>,
) -> impl IntoResponse {
    if !authorized(&headers, &state.agent_token) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"agent authorization required"})),
        )
            .into_response();
    }
    let mut agent = lock_agent(&state).await;
    match agent.register(
        request.destination,
        request.consumer,
        request.label,
        request.thread_id,
        request.automatic,
        request.pid,
    ) {
        Ok(destination) => (
            StatusCode::OK,
            Json(json!({"ok":true,"destination":destination})),
        )
            .into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"error":error}))).into_response(),
    }
}

async fn selections(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<SelectionQuery>,
) -> impl IntoResponse {
    if !authorized(&headers, &state.agent_token) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"agent authorization required"})),
        )
            .into_response();
    }
    let destination = query.destination.unwrap_or_else(|| query.consumer.clone());
    let mut agent = lock_agent(&state).await;
    match agent.claim(&query.consumer, &destination) {
        Ok(items) => {
            let count = items.len();
            (StatusCode::OK, Json(json!({"items":items,"count":count}))).into_response()
        }
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"error":error}))).into_response(),
    }
}

async fn acknowledge(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<IdsRequest>,
) -> impl IntoResponse {
    if !authorized(&headers, &state.agent_token) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"agent authorization required"})),
        )
            .into_response();
    }
    let mut agent = lock_agent(&state).await;
    match agent.acknowledge(
        &request.ids,
        request.consumer.as_deref().unwrap_or_default(),
    ) {
        Ok(count) => (
            StatusCode::OK,
            Json(json!({"ok":true,"acknowledged":count})),
        )
            .into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"error":error}))).into_response(),
    }
}

async fn release(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<IdsRequest>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    let Some(destination) = request.destination else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"destination is required"})),
        )
            .into_response();
    };
    let mut agent = lock_agent(&state).await;
    match agent.release(&request.ids, destination) {
        Ok(count) => (StatusCode::OK, Json(json!({"ok":true,"released":count}))).into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"error":error}))).into_response(),
    }
}

async fn delete_annotations(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<IdsRequest>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    let mut agent = lock_agent(&state).await;
    match agent.delete(&request.ids) {
        Ok(count) => (StatusCode::OK, Json(json!({"ok":true,"deleted":count}))).into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"error":error}))).into_response(),
    }
}

async fn restore_annotations(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<IdsRequest>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    let mut agent = lock_agent(&state).await;
    match agent.restore(&request.ids) {
        Ok(count) => (StatusCode::OK, Json(json!({"ok":true,"restored":count}))).into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"error":error}))).into_response(),
    }
}

async fn annotation_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<IdsRequest>,
) -> impl IntoResponse {
    if !authorized(&headers, &state.agent_token) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"agent authorization required"})),
        )
            .into_response();
    }
    let mut agent = lock_agent(&state).await;
    match agent.update_status(
        &request.ids,
        request.status.as_deref().unwrap_or_default(),
        request.result.as_deref().unwrap_or_default(),
        request.error.as_deref().unwrap_or_default(),
    ) {
        Ok(count) => (StatusCode::OK, Json(json!({"ok":true,"updated":count}))).into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"error":error}))).into_response(),
    }
}

async fn rescan(State(state): State<AppState>, headers: HeaderMap) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error":"loopback origin required"})),
        )
            .into_response();
    }
    let outcome = rebuild(
        &state.root,
        &state.watcher,
        &state.revision,
        &state.rebuild_lock,
    )
    .await;
    (
        StatusCode::OK,
        Json(json!({"ok": outcome.ok, "out": outcome.out})),
    )
        .into_response()
}

/// Résultat d'un rebuild — ce que /rescan renvoie au client, aligné sur le
/// contrat Python `{"ok": rc == 0, "out": derniers 200 caractères}`.
pub(crate) struct RebuildOutcome {
    ok: bool,
    out: String,
}

impl RebuildOutcome {
    fn failure(message: impl Into<String>) -> Self {
        Self {
            ok: false,
            out: message.into(),
        }
    }
}

pub(crate) async fn rebuild(
    root: &std::path::Path,
    status: &Arc<RwLock<WatcherStatus>>,
    revision: &Arc<RwLock<u64>>,
    rebuild_lock: &Arc<Mutex<()>>,
) -> RebuildOutcome {
    let _guard = rebuild_lock.lock().await;
    rebuild_locked(root, status, revision).await
}

/// Corps de [`rebuild`], l'appelant détenant déjà `rebuild_lock` (build de
/// boot : le verrou est pris AVANT d'écouter pour que `/data` l'attende).
async fn rebuild_locked(
    root: &std::path::Path,
    status: &Arc<RwLock<WatcherStatus>>,
    revision: &Arc<RwLock<u64>>,
) -> RebuildOutcome {
    let assets = std::env::var_os("ATELIER_ASSETS_DIR")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("ATELIER_TOOL_ROOT").map(|path| PathBuf::from(path).join("assets"))
        });
    let Some(assets) = assets.filter(|path| path.join("gallery_template.html").is_file()) else {
        let message = "Atelier assets directory is not configured";
        status.write().await.error = Some(message.to_string());
        return RebuildOutcome::failure(message);
    };
    let options = atelier_core::gallery_builder::GalleryBuildOptions {
        root: root.to_path_buf(),
        template: assets.join("gallery_template.html"),
        title: std::env::var("GALLERY_TITLE").unwrap_or_else(|_| "Atelier".into()),
        extensions: atelier_core::gallery_builder::parse_extensions(
            std::env::var("GALLERY_EXTS").ok().as_deref(),
        ),
        show_frames: std::env::var_os("GALLERY_SHOW_FRAMES").is_some(),
        no_thumbs: std::env::var_os("GALLERY_NO_THUMBS").is_some(),
        // cache-bust des assets UI par version d'app (parité Node ver:BUNDLE_HASH)
        version_tag: std::env::var("ATELIER_BUNDLE_HASH")
            .ok()
            .filter(|hash| !hash.is_empty() && hash != "dev"),
    };
    let result =
        tokio::task::spawn_blocking(move || atelier_core::gallery_builder::build(&options)).await;
    let mut current = status.write().await;
    match result {
        Ok(Ok(built)) => {
            *revision.write().await += 1;
            // Une figure réécrite garde sa version d'avant dans l'historique.
            figure_versions::capture_catalog_in_background(root.to_path_buf());
            current.last_build_at = Some(now());
            current.error = None;
            RebuildOutcome {
                ok: true,
                out: format!("{} files indexed -> {}", built.count, built.index.display()),
            }
        }
        Ok(Err(error)) => {
            let message = error.to_string();
            current.error = Some(message.clone());
            RebuildOutcome::failure(message)
        }
        Err(error) => RebuildOutcome::failure(error.to_string()),
    }
}

async fn start_watcher(state: AppState) -> Result<(), String> {
    let root = state.root.clone();
    let dirty = Arc::new(std::sync::Mutex::new(watcher::DirtyBatch::default()));
    let wake = Arc::new(Notify::new());
    let (watch_dirty, watch_wake, watch_root) = (dirty.clone(), wake.clone(), root.clone());
    let mut watcher = notify::recommended_watcher(move |event: Result<notify::Event, notify::Error>| {
        match event {
            Ok(event) if event.need_rescan() || matches!(event.kind, EventKind::Any) => {
                watch_dirty.lock().unwrap_or_else(|e| e.into_inner()).rescan(tokio::time::Instant::now());
                watch_wake.notify_one();
            }
            Ok(event) if matches!(event.kind, EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)) => {
                // Filter before the shared queue. Ignored build events never
                // acquire the async watcher lock or reset the deadline.
                let paths: Vec<_> = event.paths.iter().filter_map(|p| relevant_change(&watch_root, p)).collect();
                if paths.is_empty() { return; }
                if watch_dirty.lock().unwrap_or_else(|e| e.into_inner()).add(paths, tokio::time::Instant::now()) {
                    watch_wake.notify_one();
                }
            }
            Err(error) => {
                let mut batch = watch_dirty.lock().unwrap_or_else(|e| e.into_inner());
                batch.error = Some(error.to_string()); batch.rescan(tokio::time::Instant::now());
                watch_wake.notify_one();
            }
            _ => {}
        }
    }).map_err(|error| error.to_string())?;
    watcher.watch(&root, RecursiveMode::Recursive).map_err(|error| error.to_string())?;
    state.watcher.write().await.running = true;
    let _keep_watcher_alive = watcher;
    loop {
        let deadline = dirty.lock().unwrap_or_else(|e| e.into_inner()).deadline();
        tokio::select! {
            biased;
            _ = async {
                if let Some(at) = deadline { tokio::time::sleep_until(at).await; }
                else { std::future::pending::<()>().await; }
            } => {
                let changed = dirty.lock().unwrap_or_else(|e| e.into_inner()).take();
                rebuild(&root, &state.watcher, &state.revision, &state.rebuild_lock).await;
                state.watcher.write().await.last_changed = changed;
            }
            _ = wake.notified() => {
                let (sample, error) = {
                    let mut batch = dirty.lock().unwrap_or_else(|e| e.into_inner());
                    (batch.sample(), batch.error.take())
                };
                let mut status = state.watcher.write().await;
                if !sample.is_empty() { status.last_event_at = Some(now()); status.last_changed = sample; }
                if let Some(error) = error { status.error = Some(error); }
            }
        }
    }
}

/// Studio local editor token — mirrors `gallery/server/shared.mjs` galleryToken().
///
/// SEC-08 : la génération doit échouer bruyamment plutôt que dégénérer en
/// jeton constant. Un `File::open("/dev/urandom")` raté était auparavant
/// ignoré silencieusement (`if let Ok` + `bytes` restait `[0u8; 32]`), ce qui
/// autorisait la sortie du sandbox projet (`editorPath`, `gallery/server/
/// shared.mjs`) avec un jeton connu de tous.
fn ensure_gallery_token() {
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
        return;
    };
    let dir = home.join(".atelier-studio");
    let file = dir.join("gallery_token");
    if file.is_file() {
        // Un jeton existant entièrement à zéro trahit l'ancien échec
        // silencieux d'entropie : on le régénère au lieu de lui faire
        // confiance, et on journalise l'événement (jamais la valeur).
        let is_zeroed = fs::read_to_string(&file)
            .map(|s| is_zeroed_token(&s))
            .unwrap_or(false);
        if !is_zeroed {
            return;
        }
        eprintln!(
            "atelier-gallery: gallery_token existant était constant (0×32, échec d'entropie pré-correctif) — régénération (SEC-08)"
        );
    }
    let _ = fs::create_dir_all(&dir);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    use std::io::Write;
    let tok = generate_gallery_token();
    // wx pour une première création (le premier process gagne) ; sinon on
    // écrase explicitement le jeton nul détecté ci-dessus.
    let opened = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&file)
        .or_else(|_| fs::OpenOptions::new().write(true).truncate(true).open(&file));
    if let Ok(mut out) = opened {
        let _ = out.write_all(tok.as_bytes());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&file, fs::Permissions::from_mode(0o600));
        }
    }
}

/// Vrai si `text` (une fois trim) n'est composé que de `'0'` — signature d'un
/// jeton hex constant issu de l'ancien échec silencieux d'entropie.
fn is_zeroed_token(text: &str) -> bool {
    let s = text.trim();
    !s.is_empty() && s.bytes().all(|b| b == b'0')
}

/// 32 octets d'entropie système encodés en hex. Jamais de repli silencieux :
/// sans RNG système fiable, on panique plutôt que produire un jeton faible ou
/// constant (SEC-08).
fn generate_gallery_token() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng
        .try_fill_bytes(&mut bytes)
        .expect("entropie système indisponible — refus de générer un jeton galerie");
    hex::encode(bytes)
}

#[cfg(test)]
mod gallery_token_tests {
    use super::{generate_gallery_token, is_zeroed_token};

    #[test]
    fn detects_all_zero_token_as_leftover_entropy_failure() {
        assert!(is_zeroed_token(&"0".repeat(64)));
        assert!(is_zeroed_token("0000\n"));
        assert!(!is_zeroed_token(""));
        assert!(!is_zeroed_token("   "));
        assert!(!is_zeroed_token(
            "0a1b2c3d4e5f00000000000000000000000000000000000000000000000000"
        ));
    }

    #[test]
    fn generated_token_is_64_hex_chars_and_not_constant() {
        let a = generate_gallery_token();
        let b = generate_gallery_token();
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert!(!is_zeroed_token(&a));
        assert_ne!(a, b, "deux tirages ne doivent pas coïncider");
    }
}

#[cfg(test)]
mod cors_tests {
    use super::cors_allowed_origin;
    use axum::http::HeaderMap;

    fn headers(origin: Option<&str>, bearer: Option<&str>) -> HeaderMap {
        let mut h = HeaderMap::new();
        if let Some(o) = origin {
            h.insert("origin", o.parse().unwrap());
        }
        if let Some(t) = bearer {
            h.insert("authorization", format!("Bearer {t}").parse().unwrap());
        }
        h
    }

    #[test]
    fn echoes_only_trusted_origins() {
        // webview de l'app : la raison d'être de l'écho (WKWebView applique CORS)
        let v = cors_allowed_origin(&headers(Some("tauri://localhost"), None), 19175, "tok");
        assert_eq!(v.unwrap().to_str().unwrap(), "tauri://localhost");
        // même port loopback (pages servies par la galerie elle-même)
        assert!(cors_allowed_origin(&headers(Some("http://127.0.0.1:19175"), None), 19175, "tok").is_some());
        // autre port loopback : refusé sans Bearer, accepté avec le bon Bearer
        assert!(cors_allowed_origin(&headers(Some("http://127.0.0.1:9999"), None), 19175, "tok").is_none());
        assert!(cors_allowed_origin(&headers(Some("http://127.0.0.1:9999"), Some("tok")), 19175, "tok").is_some());
        // origine externe ou « null » : jamais d'écho
        assert!(cors_allowed_origin(&headers(Some("https://evil.example"), None), 19175, "tok").is_none());
        assert!(cors_allowed_origin(&headers(Some("null"), None), 19175, "tok").is_none());
        // pas d'Origin (curl, navigation) : rien à échoyer, rien à faire
        assert!(cors_allowed_origin(&headers(None, None), 19175, "tok").is_none());
    }
}

#[cfg(test)]
mod host_tests {
    use super::{loopback_authority, loopback_host};
    use axum::http::{HeaderMap, HeaderValue, header};

    const PORT: u16 = 19175;

    fn with_hosts(values: &[&str]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for value in values {
            h.append(header::HOST, HeaderValue::from_str(value).unwrap());
        }
        h
    }

    #[test]
    fn les_noms_de_boucle_locale_designent_ce_serveur() {
        for host in [
            // sonde de l'app, webview, pages de la galerie, curl de la doc
            "127.0.0.1:19175",
            // suite diff (Node) et onglet navigateur
            "localhost:19175",
            "LOCALHOST:19175",
            "localhost.:19175",
            "[::1]:19175",
            // toute la plage 127/8 est la boucle locale
            "127.0.0.2:19175",
            // sonde `check_frame` : jamais de port
            "127.0.0.1",
            "localhost",
            "[::1]",
        ] {
            assert!(loopback_authority(host, PORT), "{host}");
        }
    }

    #[test]
    fn un_nom_etranger_n_est_jamais_ce_serveur() {
        for host in [
            // le cas du rebinding : un nom public re-résolu vers 127.0.0.1
            "evil.example:19175",
            "evil.example",
            // noms qui imitent la boucle locale
            "127.0.0.1.evil.example:19175",
            "localhost.evil.example:19175",
            "evil.localhost:19175",
            "localhost..:19175",
            "localhostx:19175",
            // adresses qui ne sont pas la boucle locale
            "0.0.0.0:19175",
            "192.168.1.10:19175",
            "[::]:19175",
            "[::ffff:127.0.0.1]:19175",
            "[fe80::1]:19175",
            // formes IPv4 non canoniques : refusées plutôt qu'interprétées
            "127.1:19175",
            "2130706433:19175",
            "0x7f.0.0.1:19175",
            // un autre port n'est pas ce serveur
            "127.0.0.1:19176",
            "localhost:80",
            "[::1]:19176",
            // ports mal formés
            "127.0.0.1:",
            "127.0.0.1:+19175",
            "127.0.0.1:19175:19175",
            "127.0.0.1:19175 ",
            "127.0.0.1:99999",
            // crochets mal formés, identifiants, valeur vide
            "[::1",
            "[::1]19175",
            "::1",
            "user@127.0.0.1:19175",
            "",
            " 127.0.0.1:19175",
        ] {
            assert!(!loopback_authority(host, PORT), "{host:?}");
        }
    }

    #[test]
    fn sans_host_on_sert_avec_deux_host_on_refuse() {
        // HTTP/1.0 d'une sonde : jamais un navigateur
        assert!(loopback_host(&HeaderMap::new(), PORT));
        assert!(loopback_host(&with_hosts(&["127.0.0.1:19175"]), PORT));
        assert!(!loopback_host(&with_hosts(&["evil.example:19175"]), PORT));
        // deux Host, même tous deux locaux : requête ambiguë, refusée
        assert!(!loopback_host(&with_hosts(&["127.0.0.1:19175", "evil.example:19175"]), PORT));
        assert!(!loopback_host(&with_hosts(&["127.0.0.1:19175", "127.0.0.1:19175"]), PORT));
        // octets non ASCII : pas un nom de boucle locale
        let mut h = HeaderMap::new();
        h.insert(header::HOST, HeaderValue::from_bytes(b"localhost\xff:19175").unwrap());
        assert!(!loopback_host(&h, PORT));
    }
}

fn expand_home(path: &str) -> PathBuf {
    if path == "~" {
        return std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."));
    }
    if let Some(rest) = path.strip_prefix("~/")
        && let Ok(home) = std::env::var("HOME")
    {
        return PathBuf::from(home).join(rest);
    }
    PathBuf::from(path)
}

fn resolve_root(args: &Args) -> Result<PathBuf, Box<dyn std::error::Error>> {
    let raw = std::env::var("GALLERY_ROOT")
        .map(|s| expand_home(&s))
        .unwrap_or_else(|_| args.root.clone());
    Ok(fs::canonicalize(&raw).unwrap_or(raw))
}

fn resolve_port(args: &Args) -> u16 {
    std::env::var("FIG_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .filter(|p| *p > 0)
        .unwrap_or(args.port)
}

fn iso_now() -> String {
    let d = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secs = d.as_secs() as i64;
    let millis = d.subsec_millis();
    // Minimal UTC formatter (same approach as atelier-runtime).
    let z = secs.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    let tod = secs.rem_euclid(86_400) as u32;
    let h = tod / 3600;
    let mi = (tod % 3600) / 60;
    let s = tod % 60;
    format!("{y:04}-{m:02}-{day:02}T{h:02}:{mi:02}:{s:02}.{millis:03}Z")
}

/// Lancé par l'app (`ATELIER_PARENT_PID` = son pid), le serveur s'arrête
/// quand elle disparaît. `process_registry::kill_all` ne couvre que la
/// fermeture normale : après un arrêt forcé ou un plantage, le serveur
/// orphelin continuait son build (des milliers de vignettes) et survivait à
/// une réinstallation, jusqu'au redémarrage du Mac (issue #1).
fn exit_with_parent() {
    let Some(parent) = std::env::var("ATELIER_PARENT_PID")
        .ok()
        .and_then(|value| value.trim().parse::<i32>().ok())
        .filter(|pid| *pid > 1)
    else {
        return;
    };
    #[cfg(unix)]
    {
        // Le parent déclaré n'est plus le nôtre : l'app est déjà partie.
        // Ensuite, il suffit de surveiller le rattachement à launchd.
        let orphaned = move || unsafe { libc::getppid() } != parent;
        if orphaned() {
            eprintln!("[gallery] app parente (pid {parent}) absente au démarrage — arrêt");
            std::process::exit(0);
        }
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_secs(2));
                if orphaned() {
                    eprintln!("[gallery] app parente (pid {parent}) disparue — arrêt");
                    std::process::exit(0);
                }
            }
        });
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    atelier_fdlimit::raise_nofile_limit();
    // Lancé par l'app, le serveur reçoit son journal durable
    // (`~/Library/Logs/Atelier/gallery-<port>.log`, ATELIER_LOG_FILE) :
    // stderr et stdout y vont, il tourne à taille bornée, et une panique y
    // laisse sa pile. Sans la variable (tests, terminal), rien ne change.
    let _server_log = atelier_logs::ServerLog::from_env().inspect(|log| {
        log.install_panic_hook("atelier-gallery-server");
        let _ = log.adopt_stdout();
        log.line(&format!(
            "atelier-gallery-server démarre (pid {})",
            std::process::id()
        ));
    });
    exit_with_parent();
    let args = Args::parse();
    let root = resolve_root(&args)?;
    // Balaie au boot les .tmp d'atomic_write abandonnés par un process tué
    // entre write et rename (9 × 160 Ko constatés à la racine le 2026-08-28).
    // 1h de marge pour ne jamais toucher une écriture en cours.
    atelier_core::clean_stale_tmp(&root, std::time::Duration::from_secs(3600));
    // Un projet déjà ouvert avant cet avis le reçoit au prochain lancement.
    atelier_core::ensure_data_notice(&root);
    let port = resolve_port(&args);
    let remote = !matches!(
        args.host.as_str(),
        "127.0.0.1" | "localhost" | "::1" | "[::1]"
    );
    if remote && std::env::var("ATELIER_ALLOW_REMOTE").as_deref() != Ok("1") {
        return Err("refusing non-loopback bind; set ATELIER_ALLOW_REMOTE=1 explicitly".into());
    }
    let agent_token = std::env::var("ATELIER_AGENT_TOKEN").unwrap_or_default();
    if remote && agent_token.is_empty() {
        return Err("remote bind requires ATELIER_AGENT_TOKEN".into());
    }

    // Studio mode: always mint/read gallery_token for out-of-project editor URLs.
    if std::env::var("ATELIER_STUDIO").as_deref() == Ok("1") {
        ensure_gallery_token();
    }

    let started_at = iso_now();
    let app_version = std::env::var("ATELIER_APP_VERSION").unwrap_or_else(|_| "dev".into());
    let bundle_hash = std::env::var("ATELIER_BUNDLE_HASH").unwrap_or_else(|_| "dev".into());

    // Boot rebuild if index/data missing (parity with gallery/server/main.mjs)
    // — lancé APRÈS le bind, plus bas (issue #1).
    let boot_build =
        !root.join("figures_data.json").is_file() || !root.join("figures_index.html").is_file();

    let initial_revision = artifact_snapshot(&root)
        .map(|snapshot| snapshot.len() as u64)
        .unwrap_or_default();
    let cpu = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let thumb_permits = cpu.clamp(2, 8);
    // Coquille live (parité Node serveLiveShell) : `/` et `/figures_index.html`
    // rendus depuis le TEMPLATE BUNDLÉ, jamais le fichier disque du projet —
    // un autre outil (cmux sur le même dossier) peut écraser celui-ci avec un
    // template dont les assets n'existent pas côté Atelier (page cassée).
    let live_shell: Option<Arc<str>> = std::env::var_os("ATELIER_ASSETS_DIR")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("ATELIER_TOOL_ROOT").map(|r| PathBuf::from(r).join("assets")))
        .map(|assets| assets.join("gallery_template.html"))
        .filter(|template| template.is_file())
        .and_then(|template| {
            atelier_core::gallery_builder::render_live_shell(
                &atelier_core::gallery_builder::GalleryBuildOptions {
                    root: root.clone(),
                    template,
                    title: std::env::var("GALLERY_TITLE").unwrap_or_else(|_| "Atelier".into()),
                    extensions: None,
                    show_frames: false,
                    no_thumbs: true,
                    version_tag: Some(bundle_hash.clone())
                        .filter(|hash| !hash.is_empty() && hash != "dev"),
                },
            )
            .ok()
        })
        .map(Arc::from);
    let state = AppState {
        root: root.clone(),
        port,
        revision: Arc::new(RwLock::new(initial_revision)),
        watcher: Arc::new(RwLock::new(WatcherStatus {
            enabled: args.watch && !args.no_watch,
            ..Default::default()
        })),
        agent: Arc::new(Mutex::new(AgentStore::load(&root))),
        rebuild_lock: Arc::new(Mutex::new(())),
        agent_token,
        remote,
        events: Arc::new(Mutex::new(EventStore::new())),
        thumb_sem: Arc::new(Semaphore::new(thumb_permits)),
        chrome_sem: Arc::new(Semaphore::new(2)),
        board: Arc::new(Mutex::new(BoardQueue::default())),
        workspace_lock: Arc::new(Mutex::new(workspace::WorkspaceWriters::default())),
        pdf_writes: Arc::default(),
        started_at,
        app_version,
        bundle_hash,
        live_shell,
    };
    let boot_state = state.clone();
    if args.watch && !args.no_watch {
        let watcher_state = state.clone();
        tokio::spawn(async move {
            if let Err(error) = start_watcher(watcher_state.clone()).await {
                let mut status = watcher_state.watcher.write().await;
                status.error = Some(error);
                status.running = false;
            }
        });
    }
    let app = Router::new()
        .route("/", get(live_shell_route))
        .route("/figures_index.html", get(live_shell_route))
        .route("/ping", get(ping))
        .route("/health", get(health))
        .route("/rev", get(revision))
        .route("/data", get(data))
        .route("/state", get(gallery_state).post(save_gallery_state))
        .route("/favorite", post(toggle_favorite))
        // Phase 1 — fichiers, état, éditeurs
        .route("/ls", get(files::ls))
        .route("/snippet", get(files::snippet))
        .route("/raw", get(files::raw))
        .route("/code", get(files::code))
        .route("/statfile", get(files::statfile))
        .route("/texroot", get(files::texroot))
        .route("/findscript", get(files::findscript))
        .route("/findfile", get(files::findfile))
        .route(
            "/codesave",
            post(files::codesave).layer(axum::extract::DefaultBodyLimit::max(files::CODE_BODY_MAX)),
        )
        // Éditeur SVG : figure et calque de retouches. Une figure de plus de
        // 2 Mio ne s'enregistrait pas, faute de plafond propre à ces routes.
        .route("/svg-layer", get(files::svg_layer))
        .route(
            "/save-svg",
            post(files::save_svg)
                .layer(axum::extract::DefaultBodyLimit::max(files::SVG_BODY_MAX)),
        )
        .route("/selinfo", post(files::selinfo))
        // Brouillons de secours des éditeurs : un tampon non enregistré
        // survit au démontage de l'iframe (onglet fermé, projet changé, app
        // quittée). Même plafond que le journal des versions.
        .route(
            "/draft",
            get(drafts::get_draft)
                .post(drafts::post_draft)
                .layer(axum::extract::DefaultBodyLimit::max(drafts::DRAFT_MAX_BYTES + 64 * 1024)),
        )
        // Phase 2 — galerie, miniatures, actions, toast events
        .route("/thumb", get(gallery::thumb))
        .route("/rasterize", get(gallery::rasterize))
        .route("/delete", post(gallery::delete))
        .route("/export", post(gallery::export))
        .route("/open", post(gallery::open_path))
        .route("/clear-quote", post(gallery::clear_quote))
        .route("/claude-targets", get(gallery::claude_targets))
        .route("/quote", get(gallery::get_quote).post(quote))
        .route("/agent-events", get(gallery::agent_events))
        .route("/claude-events", get(gallery::agent_events))
        .route("/agent-event", post(gallery::post_agent_event))
        .route("/claude-event", post(gallery::post_agent_event))
        // Phase 3 — Git + historique de versions
        .route("/githead", get(git::githead))
        .route("/figure-history", post(figure_versions::figure_history))
        .route("/figure-version", get(figure_versions::image))
        .route("/figure-notes", post(figure_notes::save))
        .route("/figure-note-status", post(figure_notes::status))
        .route("/gitlog", get(git::gitlog))
        .route("/gitshow", get(git::gitshow))
        .route("/commitmsg", get(git::commitmsg))
        .route("/gitcommit", post(git::gitcommit))
        .route("/gittrack", post(git::gittrack))
        // Journal des versions : l'extracteur `Json` coupe à 2 Mio par défaut
        // — « Tout accepter » sur 189 interventions (3,2 Mo) mourait en 413
        // (Thierry 2026-09-11).
        .route(
            "/versions",
            get(versions::get_versions)
                .post(versions::post_versions)
                .layer(axum::extract::DefaultBodyLimit::max(versions::BODY_LIMIT)),
        )
        // Phase 4 — LaTeX / PDF / export PNG
        .route("/latex-suggest", post(suggest::latex_suggest))
        .route("/compile", post(documents::compile))
        .route("/compile/progress", get(documents::compile_progress))
        .route("/synctex", post(documents::synctex))
        .route(
            "/pdfannot",
            get(documents::get_pdfannot).post(documents::post_pdfannot),
        )
        .route(
            "/pdfannot-all",
            get(documents::get_pdfannot_all),
        )
        .route("/pdfannot-stamp", get(documents::get_pdfannot_stamp))
        // Correction d'un PDF : signature et copie corrigée (marge imprimée)
        .route("/pdf/review", get(pdf_review::review))
        .route("/pdf/corrected", post(pdf_review::corrected))
        .route("/texrevisions", get(documents::get_texrevisions))
        .route("/pdfannot-codes", post(codes::post_pdfannot_codes))
        .route("/codebook", get(codes::get_codebook).post(codes::post_codebook))
        .route(
            "/export-png",
            post(documents::export_png)
                .layer(axum::extract::DefaultBodyLimit::max(files::SVG_BODY_MAX)),
        )
        // Panneau .docx (copie corrigée du directeur, aller-retour avec Word)
        .route("/docx/model", get(docx::model))
        .route("/docx/stat", get(docx::stat))
        .route("/docx/peek", get(docx::peek))
        .route("/docx/draft/clear", post(docx::clear_draft))
        .route("/docx/op", post(docx::op).layer(axum::extract::DefaultBodyLimit::max(docx::OP_MAX_BYTES)))
        .route("/docx/cite", get(docx::cite))
        .route("/docx/references", post(docx::references::lire))
        .route("/docx/triage", get(docx::triage))
        .route("/docx/decide-set", post(docx::decide_set))
        .route("/docx/flush", post(docx::flush))
        .route("/docx/seen", post(docx::seen))
        .route("/docx/bookmark", post(docx::bookmark))
        .route("/docx/open-word", post(docx::open_word))
        .route("/docx/undo", post(docx::undo))
        .route("/docx/history", get(docx::history_status))
        .route("/docx/version", post(docx::version))
        .route("/docx/versions", get(docx_versions::list))
        .route("/docx/versions/steps", get(docx_versions::steps))
        .route("/docx/versions/model", get(docx_versions::model))
        .route("/docx/versions/name", post(docx_versions::name))
        .route("/docx/versions/restore", post(docx_versions::restore))
        .route("/docx/prefs", get(docx::get_prefs).post(docx::post_prefs))
        .route("/docx/media", get(docx::media))
        .route("/docx/figures", get(docx::figures))
        .route("/docx/new", post(docx::create))
        .route("/docx/list", get(docx::list))
        // Retour d'un relecteur en Word posé dans le LaTeX (le .docx en corps).
        .route(
            "/review/import",
            post(feedback::import).layer(axum::extract::DefaultBodyLimit::max(feedback::MAX_DOCX_BYTES)),
        )
        .route(
            "/review/compare",
            post(feedback::compare).layer(axum::extract::DefaultBodyLimit::max(feedback::MAX_DOCX_BYTES)),
        )
        .route(
            "/review/send",
            post(feedback::send).layer(axum::extract::DefaultBodyLimit::max(feedback::MAX_DOCX_BYTES)),
        )
        .route("/review/show", post(feedback::show))
        .route("/review/refresh", post(feedback::refresh))
        .route("/review/arrival", get(feedback::arrival))
        .route("/review/dismiss", post(feedback::dismiss))
        .route("/review/status", get(feedback::status))
        .route("/review/next", get(feedback::next))
        .route("/review/state", post(feedback::set_review_state))
        .route("/review/apply", post(feedback::apply))
        .route("/lint", get(documents::lint))
        .route("/tex/manuscript", post(manuscript::manuscript))
        .route("/tex/manuscript/prefs", post(manuscript::prefs))
        .route("/tex/wordcount", post(manuscript::wordcount))
        // Vérification des références (.bib contre Crossref) : le serveur
        // propose, le navigateur applique au clic de l'utilisateur.
        .route(
            "/bibcheck/plan",
            post(bibcheck::plan).layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/bibcheck/entry",
            post(bibcheck::entry).layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route("/bibcheck/ignore", post(bibcheck::ignore))
        .route("/bibcheck/zotero", post(bibcheck::zotero))
        // Citer depuis la Bibliothèque : l'édition du .tex revient à l'éditeur,
        // l'entrée du .bib s'écrit ici.
        .route(
            "/cite/tex",
            post(citing::tex).layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route("/cite/copy", post(citing::copy))
        .route("/cite/in", get(cited_in::get))
        // Phase 5 — notes + whiteboard
        .route("/notes/load", get(workspace::notes_load))
        .route(
            "/notes/save",
            post(workspace::notes_save).layer(axum::extract::DefaultBodyLimit::max(workspace::NOTES_MAX as usize)),
        )
        .route("/board/load", get(workspace::board_load))
        .route(
            "/board/save",
            post(workspace::board_save).layer(axum::extract::DefaultBodyLimit::max(workspace::BOARD_MAX as usize)),
        )
        .route("/board/poll", get(workspace::board_poll))
        .route("/board/command", post(workspace::board_command))
        .route("/notes/open-surface", post(workspace::open_surface))
        .route("/board/open-surface", post(workspace::open_surface))
        // Phase 6 — Zotero
        .route("/zotero-items", get(zotero::zotero_items))
        .route("/zotero-collections", get(zotero::zotero_collections))
        .route("/zotero-reading", get(zotero_reading::get).post(zotero_reading::post))
        .route("/pdf-position", get(zotero_reading::position).post(zotero_reading::noter_position))
        .route("/zotero-annots", get(zotero_reading::annotations))
        .route("/zotero-reference", post(zotero_reading::citee))
        .route("/zotero/{key}/{fname}", get(zotero::zotero_pdf))
        .route("/kb-pdf/{id}", get(zotero::kb_pdf))
        .route("/ragdoc-draft/{id}/{*asset}", get(zotero::ragdoc_draft_asset))
        .route("/reflow", get(reflow::reflow).head(reflow::reflow))
        // Phase 7 — hôte macOS
        .route("/orca-fullscreen-exit", post(host::orca_fullscreen_exit))
        .route(
            "/orca-native-fullscreen",
            post(host::orca_native_fullscreen),
        )
        // Phase 8 — agent bridge remaining endpoints
        .route("/agent-status", get(agent_status))
        .route("/provenance", get(provenance))
        // Provenance sidecar `<figure>.prov.json` (panneau Provenance du viewer).
        // Enregistrée DANS la même chaîne : elle hérite du garde d'origine et
        // du middleware CORS (l'écho ACAO), sans quoi la webview la bloquerait.
        .route("/prov", get(prov))
        .route("/regenerate", post(regenerate))
        .route("/rescan", post(rescan))
        // La figure annotée voyage en PNG base64 dans le JSON : une carte
        // dense rendue à 2 200 px pèse 3 Mo, au-delà des 2 MiB par défaut de
        // l'extracteur `Json` — 413 avant même d'entrer dans le handler, dont
        // la garde de 64 Mio ne servait à rien (fig1, 2026-09-04). La limite
        // suit la garde (base64 ≈ ×1,37) sur CETTE route seulement.
        .route(
            "/save",
            post(save_annotation).layer(axum::extract::DefaultBodyLimit::max(96 * 1024 * 1024)),
        )
        .route("/agent-selection", get(get_agent_selection).post(selection))
        .route("/agent-consumers/register", post(register_consumer))
        .route("/agent-selections", get(selections))
        .route("/agent-selections/ack", post(acknowledge))
        .route("/agent-annotations/release", post(release))
        .route("/agent-annotations/delete", post(delete_annotations))
        .route("/agent-annotations/restore", post(restore_annotations))
        .route("/agent-annotations/status", post(annotation_status))
        .route("/agent-preferences", post(agent_preferences))
        .route("/agent-batches/release", post(batch_release))
        .route("/agent-batches/cancel", post(batch_cancel))
        .fallback(static_asset)
        // couche la plus INTERNE : s'exécute après options/remote-auth, avant les routes
        .layer(middleware::from_fn_with_state(
            state.clone(),
            origin_guard_middleware,
        ))
        .layer(middleware::from_fn_with_state(state.clone(), cors_middleware))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            remote_auth_middleware,
        ))
        .layer(TraceLayer::new_for_http())
        .with_state(state);
    let address = format!("{}:{port}", args.host);
    let listener = tokio::net::TcpListener::bind(&address).await?;
    // Séances .docx interrompues (arrêt brutal) : rejouées en fond.
    docx::start();
    eprintln!(
        "atelier-gallery-server listening on http://{address} root={} backend=rust",
        root.display()
    );
    // Build initial APRÈS le bind (issue #1). Avant, le serveur n'écoutait
    // qu'une fois tout le projet scanné et vignetté : sur un gros projet de
    // code, l'app abandonnait au bout de 30 s, et chaque nouvel essai lançait
    // un serveur de plus sur le même projet, tous occupés à générer les mêmes
    // vignettes. Le port pris d'emblée fait échouer tout doublon au bind. Le
    // verrou est pris avant de servir : `/data`, les rescans et le watcher
    // attendent ce build, et la révision bumpée à la fin recharge la grille.
    if boot_build {
        eprintln!("[gallery] initial build for {}", root.display());
        let guard = boot_state.rebuild_lock.clone().lock_owned().await;
        tokio::spawn(async move {
            let _guard = guard;
            let _ = rebuild_locked(
                &boot_state.root,
                &boot_state.watcher,
                &boot_state.revision,
            )
            .await;
        });
    }
    axum::serve(listener, app).await?;
    Ok(())
}
