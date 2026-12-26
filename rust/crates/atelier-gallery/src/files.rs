//! Phase 1 — navigation, lecture/écriture d'éditeurs, sélection live.
//!
//! Comportement aligné sur `fig_annotate_server.py` (chemins pinnés, mtime float,
//! `.orig.bak` SVG, conflit codesave, `rg` pour findscript).

use atelier_core::{
    atomic_replace_text, atomic_write, ensure_orig_backup, file_mtime_secs, find_tex_root,
    safe_project_path, svg_edits,
};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::IntoResponse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use tokio::process::Command;

use crate::{AppState, request_allowed, workspace::content_version};

// ---------------------------------------------------------------------------
// Query / body types
// ---------------------------------------------------------------------------

#[derive(Deserialize, Default)]
pub struct LsQuery {
    #[serde(default)]
    dir: Option<String>,
}

#[derive(Deserialize)]
pub struct PathQuery {
    path: String,
}

#[derive(Deserialize)]
pub struct SnippetQuery {
    path: String,
    n: Option<String>,
}

#[derive(Deserialize)]
pub struct FindScriptQuery {
    stem: Option<String>,
}

#[derive(Deserialize)]
pub struct FindFileQuery {
    name: Option<String>,
}

#[derive(Deserialize)]
pub struct CodeSaveBody {
    path: String,
    text: String,
    mtime: Option<f64>,
    revision: Option<String>,
}

#[derive(Deserialize)]
pub struct SaveSvgBody {
    rel: Option<String>,
    name: Option<String>,
    svg: String,
    edits: Option<Value>,
    /// Date de la figure que l'éditeur a ouverte (celle de `/svg-layer`).
    mtime: Option<f64>,
    revision: Option<String>,
}

/// Plafond du corps JSON de `/save-svg` et `/export-png` : les 64 Mo acceptés
/// pour la figure, plus l'échappement JSON. Sans lui, axum coupait à 2 Mio.
pub const SVG_BODY_MAX: usize = 96 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn json_error(status: StatusCode, message: impl Into<String>) -> axum::response::Response {
    (status, Json(json!({"error": message.into()}))).into_response()
}

fn project_rel(root: &Path, full: &Path) -> String {
    full.strip_prefix(root)
        .unwrap_or(full)
        .to_string_lossy()
        .replace('\\', "/")
}

/// Début de `text`, `max` octets au plus, coupé entre deux caractères : un
/// accent à cheval sur la limite faisait paniquer la route.
pub(crate) fn text_head(text: &str, max: usize) -> &str {
    let mut end = max.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// Validate that `svg` is a well-formed document whose root element is `<svg>`.
/// Mirrors Python `xml.etree.ElementTree` + tag check (no external entities).
fn validate_svg_payload(svg: &str) -> Result<(), String> {
    if !text_head(svg, 4000).contains("<svg") {
        return Err("not an svg payload".into());
    }
    // Minimal well-formedness: balanced angle brackets on the opening root, and
    // a root tag of `svg` (optionally namespaced). Full DTD/entity expansion is
    // out of scope — the 64 MB cap bounds resource abuse.
    let trimmed = svg.trim_start();
    let body = strip_xml_preamble(trimmed);
    let tag = first_element_name(body).ok_or_else(|| "not well-formed svg: no root".to_string())?;
    let local = tag.rsplit(':').next().unwrap_or(tag);
    // ElementTree returns Clark notation `{ns}svg` — we accept bare or prefix.
    let local = local
        .rsplit('}')
        .next()
        .unwrap_or(local)
        .to_ascii_lowercase();
    if local != "svg" {
        return Err("not well-formed svg: root element is not <svg>".into());
    }
    if !svg.contains('>') {
        return Err("not well-formed svg: unclosed tag".into());
    }
    Ok(())
}

fn strip_xml_preamble(mut s: &str) -> &str {
    loop {
        let t = s.trim_start();
        if t.starts_with("<?") {
            if let Some(end) = t.find("?>") {
                s = &t[end + 2..];
                continue;
            }
            return t;
        }
        if t.starts_with("<!--") {
            if let Some(end) = t.find("-->") {
                s = &t[end + 3..];
                continue;
            }
            return t;
        }
        if t.starts_with("<!") {
            // DOCTYPE or similar — skip to next `>`
            if let Some(end) = t.find('>') {
                s = &t[end + 1..];
                continue;
            }
            return t;
        }
        return t;
    }
}

fn first_element_name(s: &str) -> Option<&str> {
    let s = s.trim_start();
    if !s.starts_with('<') || s.starts_with("</") {
        return None;
    }
    let rest = &s[1..];
    let end = rest
        .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
        .unwrap_or(rest.len());
    let name = &rest[..end];
    if name.is_empty() { None } else { Some(name) }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/// `GET /ls?dir=` — listing non-dot entries, case-insensitive sort.
pub async fn ls(State(state): State<AppState>, Query(query): Query<LsQuery>) -> impl IntoResponse {
    let requested = query.dir.as_deref().unwrap_or("");
    let dir = match safe_project_path(&state.root, requested) {
        Ok(path) => path,
        Err(_) => {
            // Python falls back to PROJECT when _safe_path returns None only for
            // outside paths via `or PROJECT` — outside absolute paths become PROJECT.
            // `_safe_path(...) or PROJECT` : None → PROJECT.
            state.root.clone()
        }
    };
    let dir = if dir.is_dir() {
        dir
    } else if requested.is_empty() {
        state.root.clone()
    } else {
        return json_error(StatusCode::NOT_FOUND, "not a directory");
    };
    if !dir.is_dir() {
        return json_error(StatusCode::NOT_FOUND, "not a directory");
    }

    let mut names: Vec<String> = match tokio::fs::read_dir(&dir).await {
        Ok(mut entries) => {
            let mut out = Vec::new();
            while let Ok(Some(entry)) = entries.next_entry().await {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') {
                    continue;
                }
                out.push(name);
            }
            out
        }
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    names.sort_by_key(|a| a.to_ascii_lowercase());

    let mut items = Vec::with_capacity(names.len());
    for name in names {
        let p = dir.join(&name);
        let is_dir = tokio::fs::metadata(&p)
            .await
            .map(|m| m.is_dir())
            .unwrap_or(false);
        items.push(json!({"name": name, "dir": is_dir}));
    }

    let parent = if dir == state.root {
        Value::Null
    } else {
        dir.parent()
            .map(|p| json!(p.to_string_lossy()))
            .unwrap_or(Value::Null)
    };

    (
        StatusCode::OK,
        Json(json!({
            "path": dir.to_string_lossy(),
            "parent": parent,
            "items": items,
        })),
    )
        .into_response()
}

/// `GET /snippet?path=&n=` — first lines as text/plain (max 600 chars).
pub async fn snippet(
    State(state): State<AppState>,
    Query(query): Query<SnippetQuery>,
) -> impl IntoResponse {
    let Ok(src) = safe_project_path(&state.root, &query.path) else {
        return json_error(StatusCode::NOT_FOUND, "not found");
    };
    if !src.is_file() {
        return json_error(StatusCode::NOT_FOUND, "not found");
    }
    let n = query
        .n
        .as_deref()
        .and_then(|v| v.parse::<usize>().ok())
        .map(|v| v.clamp(1, 40))
        .unwrap_or(10);

    // Cahier Jupyter : le texte de ses cellules, pas son JSON (lu en entier).
    if src
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("ipynb"))
    {
        let Ok(bytes) = tokio::fs::read(&src).await else {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, "read failed");
        };
        let raw = String::from_utf8_lossy(&bytes);
        return snippet_response(&crate::notebook_preview::preview_text(&raw), n);
    }
    // 40 lignes et 600 caractères au plus : le début du fichier suffit. Un
    // journal .txt de plusieurs Go ne doit pas être chargé pour une vignette.
    let mut head = Vec::new();
    let read = match tokio::fs::File::open(&src).await {
        Ok(file) => {
            use tokio::io::AsyncReadExt;
            file.take(SNIPPET_READ_BYTES).read_to_end(&mut head).await
        }
        Err(error) => Err(error),
    };
    if read.is_err() {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "read failed");
    }
    // Python uses errors=replace; lossy too.
    snippet_response(&String::from_utf8_lossy(&head), n)
}

const SNIPPET_READ_BYTES: u64 = 64 * 1024;

fn snippet_response(text: &str, n: usize) -> axum::response::Response {
    let mut lines = Vec::new();
    for (i, line) in text.lines().enumerate() {
        if i >= n {
            break;
        }
        lines.push(line);
    }
    let body: String = lines.join("\n").chars().take(600).collect();
    (
        StatusCode::OK,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/plain; charset=utf-8"),
            ),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("max-age=300"),
            ),
        ],
        body,
    )
        .into_response()
}

/// `GET /raw?path=` — binary blob (PDF → application/pdf).
pub async fn raw(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
    method: Method,
    headers: HeaderMap,
) -> impl IntoResponse {
    let Ok(path) = safe_project_path(&state.root, &query.path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let ctype = if path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("pdf")) {
        "application/pdf"
    } else { "application/octet-stream" };
    crate::ranged::serve_file_ranged(&path, ctype, &method, &headers).await
}

/// `GET /code?path=` — full text + mtime + absolute path.
pub async fn code(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> impl IntoResponse {
    let Ok(path) = safe_project_path(&state.root, &query.path) else {
        return json_error(
            StatusCode::NOT_FOUND,
            "file not found or outside the project",
        );
    };
    if !path.is_file() {
        return json_error(
            StatusCode::NOT_FOUND,
            "file not found or outside the project",
        );
    }
    // La date d'abord : un fichier réécrit entre les deux rend un texte plus
    // neuf que sa date, que l'éditeur relira. L'inverse le laisserait pour de
    // bon sur l'ancien texte.
    let mtime = file_mtime_secs(&path).unwrap_or(0.0);
    let text = match tokio::fs::read(&path).await {
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(text) => text,
            Err(_) => return encoding_error(),
        },
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    let revision = content_version(text.as_bytes());
    (
        StatusCode::OK,
        Json(json!({
            "text": text,
            "revision": revision,
            "mtime": mtime,
            "path": path.to_string_lossy(),
        })),
    )
        .into_response()
}

/// `GET /statfile?path=` — mtime seul, sans lire le fichier. Les panes PDF
/// s'en servent pour détecter une recompilation EXTERNE (agent au terminal)
/// et recharger — sinon on clique sur une image périmée et synctex répond
/// pour le PDF neuf, d'où des sauts « à côté ». Symétrique du serveur Node.
pub async fn statfile(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> impl IntoResponse {
    let Ok(path) = safe_project_path(&state.root, &query.path) else {
        return json_error(StatusCode::FORBIDDEN, "outside the project");
    };
    // Compilation en cours ici : la date d'avant, jamais celle d'un PDF à
    // moitié écrit (voir `frozen_pdf_mtime`).
    let mtime = match crate::documents::frozen_pdf_mtime(&path) {
        Some(frozen) => frozen.ok_or(()),
        None => file_mtime_secs(&path).map_err(|_| ()),
    };
    match mtime {
        Ok(mtime) => (StatusCode::OK, Json(json!({"mtime": mtime}))).into_response(),
        Err(_) => json_error(StatusCode::NOT_FOUND, "not found"),
    }
}

/// `GET /texroot?path=` — root document + sibling PDF path.
pub async fn texroot(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> impl IntoResponse {
    let Ok(path) = safe_project_path(&state.root, &query.path) else {
        return json_error(StatusCode::FORBIDDEN, "outside the project");
    };
    let root = find_tex_root(&path);
    let pdf = {
        let mut p = root.clone();
        p.set_extension("pdf");
        p
    };
    (
        StatusCode::OK,
        Json(json!({
            "root": root.to_string_lossy(),
            "pdf": pdf.to_string_lossy(),
        })),
    )
        .into_response()
}

/// `GET /findfile?name=` — bare filename walk (Studio Node editors.mjs parity).
/// Returns up to 5 relative paths; skips dot dirs, node_modules, __pycache__, test-results.
pub async fn findfile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<FindFileQuery>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let name = query.name.unwrap_or_default();
    if name.is_empty() || name.contains('/') || name.starts_with('.') {
        return json_error(StatusCode::BAD_REQUEST, "bad name");
    }
    let root = state.root.clone();
    let hits = tokio::task::spawn_blocking(move || walk_findfile(&root, &name))
        .await
        .unwrap_or_default();
    (StatusCode::OK, Json(json!({ "hits": hits }))).into_response()
}

fn walk_findfile(project: &Path, name: &str) -> Vec<String> {
    let skip: std::collections::HashSet<&str> = ["node_modules", "__pycache__", "test-results"]
        .into_iter()
        .collect();
    let mut hits = Vec::new();
    fn walk(
        dir: &Path,
        project: &Path,
        name: &str,
        skip: &std::collections::HashSet<&str>,
        depth: u32,
        hits: &mut Vec<String>,
    ) {
        if hits.len() >= 5 || depth > 8 {
            return;
        }
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            if hits.len() >= 5 {
                return;
            }
            let fname = entry.file_name();
            let Some(s) = fname.to_str() else {
                continue;
            };
            if s.starts_with('.') || skip.contains(s) {
                continue;
            }
            let path = entry.path();
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_dir() {
                walk(&path, project, name, skip, depth + 1, hits);
            } else if s == name {
                let rel = path
                    .strip_prefix(project)
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| path.to_string_lossy().into());
                hits.push(rel);
            }
        }
    }
    walk(project, project, name, &skip, 0, &mut hits);
    hits
}

/// `GET /findscript?stem=` — first project hit via `rg -F` (local origin).
pub async fn findscript(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<FindScriptQuery>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let stem = query
        .stem
        .as_deref()
        .unwrap_or("")
        .trim()
        .chars()
        .take(200)
        .collect::<String>();
    if stem.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "no stem");
    }

    let hit = run_rg_find(&state.root, &stem).await;
    (StatusCode::OK, Json(json!({"script": hit}))).into_response()
}

async fn run_rg_find(project: &Path, stem: &str) -> Option<String> {
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        Command::new("rg")
            .args([
                "-l",
                "--no-messages",
                "--no-config",
                "-F",
                "-g",
                "*.{py,r,R,jl,sh,ipynb}",
                "--",
                stem,
            ])
            .arg(project)
            .output(),
    )
    .await;
    let Ok(Ok(output)) = output else {
        return None;
    };
    let root = std::fs::canonicalize(project).unwrap_or_else(|_| project.to_path_buf());
    let stdout = String::from_utf8_lossy(&output.stdout);
    for line in stdout.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(abs) = std::fs::canonicalize(line) else {
            continue;
        };
        if abs == root || abs.starts_with(&root) {
            return Some(project_rel(&root, &abs));
        }
    }
    None
}

/// Verrou coopératif entre serveurs. Le fichier de verrou reste en place :
/// le supprimer ou verrouiller la cible elle-même casserait la sérialisation
/// au prochain renommage atomique. Fermer le descripteur libère le verrou.
pub(crate) async fn write_guard(
    project: &Path,
    path: &Path,
) -> Result<std::fs::File, axum::response::Response> {
    let dir = project.join(".fig_thumbs/locks");
    let key = content_version(path.as_os_str().as_encoded_bytes());
    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&dir)?;
        let file = std::fs::OpenOptions::new().create(true).write(true).truncate(false)
            .open(dir.join(format!("{key}.lock")))?;
        file.lock()?;
        Ok::<_, std::io::Error>(file)
    }).await.map_err(|e| json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|e| json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

fn encoding_error() -> axum::response::Response {
    json_error(StatusCode::UNPROCESSABLE_ENTITY, "Texte non UTF-8. Convertissez une copie avant de le modifier.")
}

/// La même date peut couvrir deux contenus. Vérifier aussi juste avant le
/// renommage, pour les programmes externes qui ne prennent pas notre verrou.
fn text_revision(path: &Path) -> Result<String, axum::response::Response> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(content_version(text.as_bytes())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => Err(encoding_error()),
        Err(e) => Err(json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
    }
}

/// `POST /codesave` — write text with optional mtime conflict detection.
pub async fn codesave(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<CodeSaveBody>, axum::extract::rejection::JsonRejection>,
) -> impl IntoResponse {
    let Json(body) = match body {
        Ok(body) => body,
        Err(e) => return json_error(e.status(), e.body_text()),
    };
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let Ok(path) = safe_project_path(&state.root, &body.path) else {
        return json_error(StatusCode::FORBIDDEN, "outside the project");
    };
    let _guard = match write_guard(&state.root, &path).await {
        Ok(guard) => guard,
        Err(e) => return e,
    };
    let current = match text_revision(&path) {
        Ok(revision) => revision,
        Err(e) => return e,
    };
    let unchanged = || text_revision(&path).is_ok_and(|rev| rev == current);
    if !is_known_version(&path, body.mtime, body.revision.as_deref(), &current) {
        return changed_elsewhere(&path);
    }
    match atomic_replace_text(&path, &body.text, unchanged) {
        Ok(Some(mtime)) => Json(json!({
            "mtime": mtime,
            "revision": content_version(body.text.as_bytes()),
        })).into_response(),
        Ok(None) => changed_elsewhere(&path),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

/// Le fichier est-il encore celui que l'éditeur avait lu (`known`, sa date) ?
fn is_known_version(path: &Path, known: Option<f64>, revision: Option<&str>, current: &str) -> bool {
    if let Some(revision) = revision {
        return revision == current;
    }
    // Anciennes fenêtres : tolérer uniquement l’arrondi du nombre JSON.
    known.is_none_or(|known| (file_mtime_secs(path).unwrap_or(0.0) - known).abs() <= 0.000001)
}

/// 409 : un autre programme a écrit le fichier, l'éditeur va le relire.
fn changed_elsewhere(path: &Path) -> axum::response::Response {
    let mtime = file_mtime_secs(path).unwrap_or(0.0);
    (StatusCode::CONFLICT, Json(json!({"error": "conflit", "mtime": mtime}))).into_response()
}

/// Ce que `/save-svg` fait de `<figure>.edits.json` pour un `edits` reçu.
#[derive(Debug, PartialEq)]
enum EditsSidecar {
    /// Plus aucune retouche : le fichier est supprimé.
    Remove,
    /// Contenu JSON à écrire.
    Write(Value),
}

/// Calque de retouches durable à poser à côté de la figure. L'éditeur SVG le
/// relit à l'ouverture (`GET /svg-layer`) et remet les retouches sur une figure
/// que son script a refaite.
///
/// - Objet v2 de l'éditeur SVG (`{version: 2, transforms, added, removed,
///   styles, texts}`) : écrit à la RACINE du fichier, toutes les listes
///   présentes (absente ou `null` = vide). Toutes vides : suppression.
/// - Tableau (ancien format, deltas seuls) : enveloppe `{"svg", "edits"}`
///   d'origine ; tableau vide : suppression.
/// - Tout le reste, dont un objet v2 dont une liste n'est pas un tableau :
///   `None`, le calque déjà enregistré n'est pas touché.
fn edits_sidecar(svg_name: &str, edits: &Value) -> Option<EditsSidecar> {
    if let Some(list) = edits.as_array() {
        return Some(if list.is_empty() {
            EditsSidecar::Remove
        } else {
            EditsSidecar::Write(json!({"svg": svg_name, "edits": list}))
        });
    }
    if !svg_edits::is_v2(edits) {
        return None;
    }
    let mut layer = serde_json::Map::new();
    layer.insert("version".into(), json!(2));
    let mut empty = true;
    for key in svg_edits::V2_SECTIONS {
        let list = match edits.get(key) {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(list)) => list.clone(),
            Some(_) => return None,
        };
        empty &= list.is_empty();
        layer.insert(key.into(), Value::Array(list));
    }
    Some(if empty {
        EditsSidecar::Remove
    } else {
        EditsSidecar::Write(Value::Object(layer))
    })
}

/// `plot.svg` → `plot.edits.json`, à côté de la figure.
fn edits_path(svg: &Path) -> PathBuf {
    let stem = svg.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    svg.with_file_name(format!("{stem}.edits.json"))
}

/// `GET /svg-layer?path=` — ce que l'éditeur SVG doit savoir avant d'ouvrir une
/// figure : sa date et son calque de retouches (`null` s'il n'y en a pas, ou
/// s'il est illisible : la figure s'ouvre quand même).
pub async fn svg_layer(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> impl IntoResponse {
    let Ok(path) = safe_project_path(&state.root, &query.path) else {
        return json_error(StatusCode::FORBIDDEN, "outside the project");
    };
    let Ok(mtime) = file_mtime_secs(&path) else {
        return json_error(StatusCode::NOT_FOUND, "not found");
    };
    let revision = match text_revision(&path) {
        Ok(revision) => revision,
        Err(e) => return e,
    };
    let layer = std::fs::read(edits_path(&path))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    (StatusCode::OK, Json(json!({"mtime": mtime, "revision": revision, "layer": layer}))).into_response()
}

/// `POST /save-svg` — overwrite in-project SVG + one-time `.orig.bak` + edits sidecar.
///
/// `mtime` : la figure que l'éditeur avait ouverte. Refaite depuis (script,
/// agent, autre fenêtre), elle n'est pas écrasée par l'ancien dessin : 409,
/// et l'éditeur remet ses retouches sur la nouvelle.
pub async fn save_svg(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<SaveSvgBody>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    // La route plafonne le corps (`SVG_BODY_MAX`) ; la figure, elle, à 64 Mo.
    if body.svg.is_empty() || body.svg.len() > 64 * 1024 * 1024 {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({"error": "empty or oversized svg"})),
        )
            .into_response();
    }
    if let Err(error) = validate_svg_payload(&body.svg) {
        return json_error(StatusCode::BAD_REQUEST, error);
    }
    let rel = body
        .rel
        .as_deref()
        .or(body.name.as_deref())
        .unwrap_or("")
        .to_string();
    let Ok(dst) = safe_project_path(&state.root, &rel) else {
        return json_error(StatusCode::BAD_REQUEST, "bad/non-svg/symlink path");
    };
    let is_svg = dst
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("svg"));
    if !is_svg || !dst.is_file() || dst.is_symlink() {
        return json_error(StatusCode::BAD_REQUEST, "bad/non-svg/symlink path");
    }
    let _guard = match write_guard(&state.root, &dst).await {
        Ok(guard) => guard,
        Err(e) => return e,
    };
    let current = match text_revision(&dst) {
        Ok(revision) if !revision.is_empty() => revision,
        Ok(_) => return changed_elsewhere(&dst),
        Err(e) => return e,
    };
    let unchanged = || text_revision(&dst).is_ok_and(|rev| rev == current);
    if !is_known_version(&dst, body.mtime, body.revision.as_deref(), &current) {
        return changed_elsewhere(&dst);
    }
    let svg_name = dst.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    let layer = body.edits.as_ref().and_then(|edits| edits_sidecar(svg_name, edits));
    let ep = edits_path(&dst);
    if layer.is_some() && (ep.is_symlink() || (ep.exists() && !ep.is_file())) {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Chemin du calque inutilisable");
    }
    if let Err(error) = ensure_orig_backup(&dst) {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    let mtime = match atomic_replace_text(&dst, &body.svg, unchanged) {
        Ok(Some(mtime)) => mtime,
        Ok(None) => return changed_elsewhere(&dst),
        Err(error) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    };
    // Durable edit layer sidecar (same path logic as Python).
    if let Some(layer) = layer {
        match layer {
            EditsSidecar::Remove => {
                if let Err(e) = std::fs::remove_file(&ep)
                    && e.kind() != std::io::ErrorKind::NotFound {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
                }
            }
            EditsSidecar::Write(payload) => {
                if let Ok(bytes) = serde_json::to_vec_pretty(&payload)
                    && let Err(error) = atomic_write(&ep, &bytes)
                {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
                }
            }
        }
    }
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "path": project_rel(&state.root, &dst),
            "revision": content_version(body.svg.as_bytes()),
            "mtime": mtime,
        })),
    )
        .into_response()
}

/// `POST /selinfo` — live selection for agents (`~/.claude/fig-selection.json`).
pub async fn selinfo(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
    let path = PathBuf::from(home)
        .join(".claude")
        .join("fig-selection.json");
    let has_lines = body
        .get("lines")
        .map(|v| match v {
            Value::String(s) => !s.is_empty(),
            Value::Number(_) => true,
            Value::Bool(b) => *b,
            Value::Array(a) => !a.is_empty(),
            Value::Object(o) => !o.is_empty(),
            Value::Null => false,
        })
        .unwrap_or(false);
    if has_lines {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let mut payload = body.clone();
        if let Some(obj) = payload.as_object_mut() {
            obj.insert(
                "ts".into(),
                json!(
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs_f64())
                        .unwrap_or(0.0)
                ),
            );
        }
        match serde_json::to_vec(&payload) {
            Ok(bytes) => {
                if let Err(error) = std::fs::write(&path, bytes) {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
                }
            }
            Err(error) => return json_error(StatusCode::BAD_REQUEST, error.to_string()),
        }
    } else if path.exists() {
        let _ = std::fs::remove_file(&path);
    }
    (StatusCode::OK, Json(json!({"ok": true}))).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn svg_root_accepted() {
        assert!(
            validate_svg_payload(r#"<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>"#)
                .is_ok()
        );
        assert!(validate_svg_payload(r#"<?xml version="1.0"?><svg width="1"/>"#).is_ok());
    }

    #[test]
    fn svg_root_rejected() {
        assert!(validate_svg_payload("<div/>").is_err());
        assert!(validate_svg_payload("not xml").is_err());
    }

    #[test]
    fn un_accent_a_cheval_sur_la_limite_ne_fait_pas_paniquer() {
        // Octet 4000 au milieu du « é » : `&svg[..4000]` paniquait.
        let pad = " ".repeat(4000 - "<svg><!--".len() - 1);
        let svg = format!("<svg><!--{pad}é--></svg>");
        assert!(!svg.is_char_boundary(4000));
        assert!(validate_svg_payload(&svg).is_ok());
        assert_eq!(text_head("été", 1), "");
        assert_eq!(text_head("été", 3), "ét");
        assert_eq!(text_head("été", 40), "été");
    }

    #[test]
    fn le_calque_v2_s_ecrit_a_la_racine_et_le_tableau_sous_son_enveloppe() {
        let delta = json!({"id": "t", "delta": "translate(1,1)"});
        assert_eq!(
            edits_sidecar("fig.svg", &json!({"version": 2, "transforms": [delta.clone()], "added": null})),
            Some(EditsSidecar::Write(json!({
                "version": 2, "transforms": [delta.clone()], "added": [], "removed": [], "styles": [],
                "texts": [],
            })))
        );
        assert_eq!(
            edits_sidecar("fig.svg", &json!([delta.clone()])),
            Some(EditsSidecar::Write(json!({"svg": "fig.svg", "edits": [delta]})))
        );
    }

    #[test]
    fn un_calque_vide_supprime_et_un_calque_mal_forme_ne_touche_a_rien() {
        assert_eq!(edits_sidecar("fig.svg", &json!([])), Some(EditsSidecar::Remove));
        assert_eq!(
            edits_sidecar("fig.svg", &json!({"version": 2})),
            Some(EditsSidecar::Remove)
        );
        assert_eq!(
            edits_sidecar(
                "fig.svg",
                &json!({"version": 2, "transforms": [], "added": [], "removed": [], "styles": []})
            ),
            Some(EditsSidecar::Remove)
        );
        for malformed in [
            json!({"version": 2, "styles": {"fill": "#c00"}}),
            json!({"svg": "fig.svg", "edits": []}),
            json!("oups"),
            json!(2),
            Value::Null,
        ] {
            assert_eq!(edits_sidecar("fig.svg", &malformed), None, "{malformed}");
        }
    }
}
