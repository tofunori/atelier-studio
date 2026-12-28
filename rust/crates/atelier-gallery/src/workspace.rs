//! Phase 5 — notes.md + whiteboard tldraw + file de commandes + open-surface.

use atelier_core::{atomic_write, durable, safe_project_path};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
};
use serde::Deserialize;
use serde_json::{Value, json, value::RawValue};
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::{HashMap, VecDeque},
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::process::Command;

use crate::{AppState, request_allowed, text_encoding::{self, TextEncoding}};

pub const BOARD_QUEUE_MAX: usize = 500;
pub const NOTES_MAX: u64 = 16 * 1024 * 1024;
pub const BOARD_MAX: u64 = 64 * 1024 * 1024;
const COMMAND_MAX: u64 = 8 * 1024 * 1024;

#[derive(Default)]
pub(crate) struct BoardQueue {
    cmds: VecDeque<Value>,
}

impl BoardQueue {
    pub fn push(&mut self, cmd: Value) -> Result<(), ()> {
        if self.cmds.len() >= BOARD_QUEUE_MAX {
            return Err(());
        }
        self.cmds.push_back(cmd);
        Ok(())
    }

    pub fn drain(&mut self) -> Vec<Value> {
        self.cmds.drain(..).collect()
    }

    pub fn len(&self) -> usize {
        self.cmds.len()
    }
}

fn json_error(status: StatusCode, message: impl Into<String>) -> axum::response::Response {
    (status, Json(json!({"error": message.into()}))).into_response()
}

fn body_len_ok(headers: &HeaderMap, limit: u64) -> bool {
    headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .map(|n| n > 0 && n <= limit)
        .unwrap_or(false)
}

fn agent_or_no_push(state: &AppState) -> bool {
    !state.agent_token.is_empty()
        || std::env::var("ATELIER_AGENT_HOST")
            .map(|v| !v.is_empty())
            .unwrap_or(false)
        || std::env::var("ATELIER_STUDIO").as_deref() == Ok("1")
        || std::env::var("CLAUDE_PREVIEW").as_deref() == Ok("1")
}

/// Version d'un fichier de l'atelier (notes.md, tableau blanc) : empreinte
/// du contenu, absent valant vide. L'éditeur la renvoie en `base` à chaque
/// sauvegarde ; un écart veut dire qu'un autre écrivain (agent, autre
/// fenêtre) a changé le fichier depuis le chargement (audit du 2026-10-18,
/// problème 6).
pub(crate) fn content_version(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().take(12).map(|b| format!("{b:02x}")).collect()
}

/// Contenu actuel du fichier, `None` si absent ; erreur d'E/S remontée.
fn read_current(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Dernière version écrite par chaque fenêtre d'éditeur (`writer`, tiré au
/// hasard à l'ouverture), par fichier. Une sauvegarde envoyée par
/// `sendBeacon` (onglet caché ou fermé) écrit le fichier sans que l'éditeur
/// lise jamais la réponse : sa `base` reste l'ancienne version. Sans cette
/// mémoire, la sauvegarde suivante de la même fenêtre recevait un 409 alors
/// que personne d'autre n'avait écrit, et la frappe suivante restait non
/// enregistrée (relecture du 2026-10-19). Perdue au redémarrage du serveur :
/// on retombe alors sur le 409, jamais sur un écrasement.
#[derive(Default)]
pub(crate) struct WorkspaceWriters {
    last: HashMap<(&'static str, String), Receipt>,
}

#[derive(Clone)]
struct Receipt {
    version: String,
    sequence: Option<u64>,
}

/// Plafond de fenêtres mémorisées ; au-delà on repart de zéro (409 au pire).
const WRITERS_MAX: usize = 256;

impl WorkspaceWriters {
    fn wrote(&mut self, file: &'static str, writer: Option<String>, receipt: Receipt) {
        let Some(writer) = writer.filter(|w| !w.is_empty() && w.len() <= 128) else {
            return;
        };
        if self.last.len() >= WRITERS_MAX {
            self.last.clear();
        }
        self.last.insert((file, writer), receipt);
    }

    fn last_write(&self, file: &'static str, writer: Option<&str>) -> Option<Receipt> {
        let writer = writer.filter(|w| !w.is_empty() && w.len() <= 128)?;
        self.last.get(&(file, writer.to_string())).cloned()
    }
}

/// Les copies de deux conflits ne se remplacent jamais. Une seconde tentative
/// avec les mêmes octets réutilise la première copie.
fn keep_rejected(path: &Path, bytes: &[u8]) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    for suffix in [String::new(), format!(".{}", content_version(bytes))] {
        let file = format!("{name}.conflit{suffix}");
        let rescue = path.with_file_name(&file);
        match fs::symlink_metadata(&rescue) {
            Ok(meta) if meta.is_file() && meta.len() == bytes.len() as u64
                && fs::read(&rescue).is_ok_and(|saved| saved == bytes) => return Some(file),
            Ok(_) => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let absent = || fs::symlink_metadata(&rescue)
                    .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound);
                if durable::replace_durable(&rescue, bytes, absent).ok()?.is_some() {
                    return Some(file);
                }
            }
            Err(_) => return None,
        }
    }
    None
}

fn disk_error(error: impl std::fmt::Display) -> axum::response::Response {
    json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
}

fn conflict(path: &Path, kind: &str, current: &[u8], payload: &[u8]) -> axum::response::Response {
    let mut response = json!({
        "error": "conflict",
        "version": content_version(current),
        "rescue": keep_rejected(path, payload),
    });
    if kind == "notes" {
        response["markdown"] = match text_encoding::decode(current) {
            Some((text, _)) => json!(text),
            None => json!(String::from_utf8_lossy(current)),
        };
    }
    (StatusCode::CONFLICT, Json(response)).into_response()
}

/// Le verrou entre serveurs protège aussi la copie de secours. Une écriture
/// externe, qui ne prend pas ce verrou, reste possible pendant les deux fsync.
/// Revérifier le contenu juste avant le remplacement, sans allouer à nouveau
/// un tableau blanc entier.
pub(crate) fn unchanged(path: &Path, expected: Option<&[u8]>) -> bool {
    use std::io::Read;
    let mut file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) => return expected.is_none() && e.kind() == std::io::ErrorKind::NotFound,
    };
    let Some(bytes) = expected else { return false };
    let mut block = [0; 32 * 1024];
    for chunk in bytes.chunks(block.len()) {
        let buffer = &mut block[..chunk.len()];
        if file.read_exact(buffer).is_err() || buffer != chunk {
            return false;
        }
    }
    matches!(file.read(&mut block[..1]), Ok(0))
}

async fn save_document(
    state: AppState,
    path: PathBuf,
    kind: &'static str,
    payload: Vec<u8>,
    base: Option<String>,
    writer: Option<String>,
    sequence: Option<u64>,
) -> axum::response::Response {
    let writers = state.workspace_lock;
    crate::files::with_file_lock(&state.root, path, move |path| {
        let current = match read_current(path) {
            Ok(current) => current,
            Err(e) => return disk_error(e),
        };
        let bytes = current.as_deref().unwrap_or_default();
        let encoding = match text_encoding::decode(bytes) {
            Some((_, encoding)) if encoding == TextEncoding::Utf8 || kind == "notes" => encoding,
            _ => return json_error(StatusCode::UNPROCESSABLE_ENTITY, "Texte non UTF-8"),
        };
        // Les notes gardent l'encodage de leur fichier. Un signe qui n'y existe
        // pas les fait passer en UTF-8 : aucun préambule n'annonce l'ancien, et
        // la version d'avant reste dans le .bak.
        let encoded = std::str::from_utf8(&payload).ok()
            .and_then(|text| encoding.encode(text).ok())
            .and_then(|bytes| match bytes { Cow::Owned(bytes) => Some(bytes), Cow::Borrowed(_) => None });
        let payload = encoded.unwrap_or(payload);
        // Les scripts historiques sans identifiant gardent leur contrat.
        // Une fenêtre d'éditeur doit toujours fournir la base qu'elle a lue.
        if writer.is_some() && base.is_none() {
            return conflict(path, kind, bytes, &payload);
        }
        if let Some(base) = base {
            let version = content_version(bytes);
            let previous = writers.blocking_lock().last_write(kind, writer.as_deref());
            // La fenêtre peut être en retard sur son propre beacon, mais un
            // ancien envoi revenu en dernier ne doit pas annuler le plus récent.
            let own = previous.as_ref().is_some_and(|last| last.version == version);
            let sequence_pair = previous.and_then(|last| last.sequence).zip(sequence);
            if own && sequence_pair.is_some_and(|(last, sent)| sent == last) && bytes == payload {
                return Json(json!({"ok": true, "version": version})).into_response();
            }
            let late = sequence_pair.is_some_and(|(last, sent)| sent <= last);
            if late || (version != base && !own) {
                return conflict(path, kind, bytes, &payload);
            }
        }
        if current.is_some() && bytes != payload {
            let backup = path.with_added_extension("bak");
            if let Err(e) = atomic_write(&backup, bytes) {
                return disk_error(e);
            }
        }
        let version = content_version(&payload);
        if current.as_deref() != Some(payload.as_slice()) {
            match durable::replace_durable(path, &payload, || unchanged(path, current.as_deref())) {
                Ok(Some(_)) => {}
                Ok(None) => return match read_current(path) {
                    Ok(now) => conflict(path, kind, now.as_deref().unwrap_or_default(), &payload),
                    Err(e) => disk_error(e),
                },
                Err(e) => return disk_error(e),
            }
        }
        writers.blocking_lock().wrote(kind, writer, Receipt { version: version.clone(), sequence });
        Json(json!({"ok": true, "version": version})).into_response()
    }).await
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

pub async fn notes_load(State(state): State<AppState>) -> impl IntoResponse {
    let path = state.root.join("notes.md");
    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            let version = content_version(&bytes);
            let Some((markdown, _)) = text_encoding::decode(&bytes) else {
                return json_error(StatusCode::UNPROCESSABLE_ENTITY, "Texte non UTF-8");
            };
            let mut reply = json!({"version": version});
            reply["markdown"] = Value::String(markdown.into_owned());
            Json(reply).into_response()
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let version = content_version(b"");
            (
                StatusCode::OK,
                Json(json!({"markdown": "", "version": version})),
            )
                .into_response()
        }
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

#[derive(Deserialize)]
pub struct NotesSaveBody {
    markdown: Value,
    /// Version chargée par l'éditeur (`content_version`) ; absente = pas de
    /// contrôle de conflit.
    #[serde(default)]
    base: Option<String>,
    /// Identifiant de la fenêtre (voir `WorkspaceWriters`).
    #[serde(default)]
    writer: Option<String>,
    /// Ordre des requêtes émises par cette fenêtre, y compris les beacons.
    #[serde(default)]
    sequence: Option<u64>,
}

pub async fn notes_save(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<NotesSaveBody>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    if !body_len_ok(&headers, NOTES_MAX) {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({"error": "empty or oversized notes"})),
        )
            .into_response();
    }
    let Value::String(md) = body.markdown else {
        return json_error(StatusCode::BAD_REQUEST, "markdown must be a string");
    };
    let path = state.root.join("notes.md");
    save_document(state, path, "notes", md.into_bytes(), body.base, body.writer, body.sequence).await
}

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------

// Le tableau est une valeur opaque. RawValue valide le JSON sans construire
// un arbre Rust de toutes les formes puis une deuxième copie pour la réponse.
#[derive(serde::Serialize)]
struct BoardReply<'a> {
    snapshot: Option<&'a RawValue>,
    version: String,
}

pub async fn board_load(State(state): State<AppState>) -> impl IntoResponse {
    let path = state.root.join(".fig_thumbs").join("board.tldr.json");
    crate::files::disk_task(move || match fs::read(&path) {
        Ok(raw) => match serde_json::from_slice::<&RawValue>(&raw) {
            Ok(snapshot) if snapshot.get().starts_with('{') => Json(BoardReply {
                snapshot: Some(snapshot), version: content_version(&raw),
            }).into_response(),
            _ => json_error(StatusCode::UNPROCESSABLE_ENTITY, "Tableau illisible"),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Json(BoardReply {
            snapshot: None, version: content_version(b""),
        }).into_response(),
        Err(error) => disk_error(error),
    }).await
}

#[derive(Deserialize)]
pub struct BoardSaveBody {
    snapshot: Box<RawValue>,
    /// Version chargée (`content_version`) ; absente = pas de contrôle.
    #[serde(default)]
    base: Option<String>,
    /// Identifiant de la fenêtre (voir `WorkspaceWriters`).
    #[serde(default)]
    writer: Option<String>,
    /// Ordre des requêtes émises par cette fenêtre, y compris les beacons.
    #[serde(default)]
    sequence: Option<u64>,
}

pub async fn board_save(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<BoardSaveBody>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    if !body_len_ok(&headers, BOARD_MAX) {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({"error": "empty or oversized snapshot"})),
        )
            .into_response();
    }
    if !body.snapshot.get().starts_with('{') {
        return json_error(StatusCode::BAD_REQUEST, "snapshot must be an object");
    }
    let dir = state.root.join(".fig_thumbs");
    let path = dir.join("board.tldr.json");
    let snapshot: Box<str> = body.snapshot.into();
    let payload = String::from(snapshot).into_bytes();
    save_document(state, path, "board", payload, body.base, body.writer, body.sequence).await
}

pub async fn board_poll(State(state): State<AppState>) -> impl IntoResponse {
    let cmds = state.board.lock().await.drain();
    (StatusCode::OK, Json(json!({"commands": cmds}))).into_response()
}

pub async fn board_command(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(mut cmd): Json<Value>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    if !body_len_ok(&headers, COMMAND_MAX) {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({"error": "empty or oversized command"})),
        )
            .into_response();
    }
    let Some(obj) = cmd.as_object_mut() else {
        return json_error(StatusCode::BAD_REQUEST, "command needs a string 'type'");
    };
    let Some(cmd_type) = obj.get("type").and_then(Value::as_str).map(str::to_string) else {
        return json_error(StatusCode::BAD_REQUEST, "command needs a string 'type'");
    };
    if cmd_type == "add_image" {
        let rel = obj
            .get("url")
            .or_else(|| obj.get("rel"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim_start_matches('/')
            .to_string();
        let Ok(full) = safe_project_path(&state.root, &rel) else {
            return json_error(StatusCode::NOT_FOUND, "image not found in project");
        };
        if !full.is_file() {
            return json_error(StatusCode::NOT_FOUND, "image not found in project");
        }
        let rel = full
            .strip_prefix(&state.root)
            .unwrap_or(&full)
            .to_string_lossy()
            .replace('\\', "/");
        obj.insert("url".into(), json!(format!("/{rel}")));
    }
    match state.board.lock().await.push(cmd) {
        Ok(()) => (StatusCode::OK, Json(json!({"ok": true, "queued": true}))).into_response(),
        Err(()) => (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error": "board queue full (canvas not open?)"})),
        )
            .into_response(),
    }
}

// ---------------------------------------------------------------------------
// Open surface (cmux / muxy / orca) — no-push en mode agent
// ---------------------------------------------------------------------------

#[derive(Deserialize, Default)]
pub struct OpenSurfaceBody {
    host: Option<String>,
}

pub async fn open_surface(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: axum::http::Uri,
    body: Option<Json<OpenSurfaceBody>>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    if agent_or_no_push(&state) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"ok": false, "error": "no-push mode"})),
        )
            .into_response();
    }
    let page = if uri.path().starts_with("/board") {
        "whiteboard"
    } else {
        "notes"
    };
    let url = format!(
        "http://127.0.0.1:{}/.fig_thumbs/{page}/index.html",
        state.port
    );
    let host = body
        .and_then(|Json(b)| b.host)
        .unwrap_or_default()
        .chars()
        .take(64)
        .collect::<String>();

    // Order: prefer host hint, then cmux, muxy, orca.
    let mut candidates: Vec<(Option<PathBuf>, Vec<String>, &str)> = vec![
        (
            which("cmux").or_else(|| {
                let p = PathBuf::from("/usr/local/bin/cmux");
                p.is_file().then_some(p)
            }),
            vec!["browser".into(), "open".into(), url.clone()],
            "cmux",
        ),
        (
            which("muxy"),
            vec!["browser".into(), "open".into(), url.clone()],
            "muxy",
        ),
        (
            which("orca").or_else(|| {
                let p = PathBuf::from("/usr/local/bin/orca");
                p.is_file().then_some(p)
            }),
            vec![
                "tab".into(),
                "create".into(),
                "--url".into(),
                url,
                "--json".into(),
            ],
            "orca",
        ),
    ];
    candidates.sort_by_key(|c| c.2 != host.as_str());

    for (exe, args, name) in candidates {
        let Some(exe) = exe else {
            continue;
        };
        let mut cmd = Command::new(&exe);
        cmd.args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let output = match tokio::time::timeout(Duration::from_secs(10), cmd.output()).await {
            Ok(Ok(o)) => o,
            _ => continue,
        };
        if !output.status.success() {
            continue;
        }
        if name == "orca" {
            let ok = serde_json::from_slice::<Value>(&output.stdout)
                .ok()
                .and_then(|v| v.get("ok").and_then(Value::as_bool))
                .unwrap_or(false);
            if !ok {
                continue;
            }
        }
        return (StatusCode::OK, Json(json!({"ok": true, "via": name}))).into_response();
    }
    (
        StatusCode::BAD_GATEWAY,
        Json(json!({
            "error": "no embedded browser available (muxy/orca/cmux)"
        })),
    )
        .into_response()
}

fn which(bin: &str) -> Option<PathBuf> {
    std::process::Command::new("which")
        .arg(bin)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn board_queue_caps_at_max() {
        let mut q = BoardQueue::default();
        for i in 0..BOARD_QUEUE_MAX {
            assert!(q.push(json!({"type": format!("t{i}")})).is_ok());
        }
        assert!(q.push(json!({"type": "overflow"})).is_err());
        assert_eq!(q.len(), BOARD_QUEUE_MAX);
        let drained = q.drain();
        assert_eq!(drained.len(), BOARD_QUEUE_MAX);
        assert_eq!(q.len(), 0);
    }
}

#[cfg(test)]
mod durable_tests {
    use super::*;

    #[test]
    fn l_agent_qui_ecrit_pendant_le_fsync_garde_son_fichier() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes.md");
        let before = vec![b'a'; 70_000];
        assert!(unchanged(&path, None));
        fs::write(&path, &before).unwrap();
        assert!(!unchanged(&path, None));
        assert!(unchanged(&path, Some(&before)));
        let mut other = before.clone();
        other[65_536] = b'b';
        let changed = durable::replace_durable(&path, b"atelier", || {
            fs::write(&path, &other).unwrap();
            unchanged(&path, Some(&before))
        }).unwrap();
        assert!(changed.is_none());
        assert_eq!(fs::read(&path).unwrap(), other);
        fs::write(&path, [&before[..], b"x"].concat()).unwrap();
        assert!(!unchanged(&path, Some(&before)));
        fs::write(&path, &before[..65_536]).unwrap();
        assert!(!unchanged(&path, Some(&before)));
    }
}
