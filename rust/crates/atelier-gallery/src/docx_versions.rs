//! Panneau Versions d'un .docx : la liste des états du document, l'aperçu
//! de l'un d'eux, lui donner un nom, y revenir.
//!
//! Le moteur fait tout (`atelier_docx::trail`, `compare`, `history`) ; ici, les
//! routes, et les derniers états lus, gardés un moment en mémoire : feuilleter
//! les versions (↑ ↓) ne relit pas deux fois la même.
//!
//! La séance ouverte est toujours écrite d'abord : la liste et l'aperçu
//! parlent du document tel qu'il est vraiment.

use atelier_docx::compare::{self, Side, Voice};
use atelier_docx::trail::{self, Hand};
use atelier_docx::{Docx, DocxError, history, marks};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::docx::{self, docx_path, json_error, refusal};
use crate::{AppState, request_allowed};

// -------------------------------------------------------- états en mémoire

/// États gardés prêts : la version regardée, celle d'avant, le document
/// actuel, et la voisine d'où l'on vient.
const READY: usize = 4;
/// Panneau fermé : ce qui n'a pas servi depuis tout ce temps s'en va.
const COOL: Duration = Duration::from_secs(5 * 60);

/// Du plus récemment lu au plus ancien. Une révision est l'empreinte du
/// fichier : la même, quel que soit le document.
static STATES: Mutex<Vec<(String, Arc<compare::State>, Instant)>> = Mutex::new(Vec::new());
/// Le dernier état d'avant dont on a lu une image.
static OPENED: Mutex<Option<(String, Docx, Instant)>> = Mutex::new(None);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// L'état `rev`, lu une seule fois tant qu'il sert.
fn ready(rev: &str, bytes: impl FnOnce() -> atelier_docx::Result<Vec<u8>>) -> atelier_docx::Result<Arc<compare::State>> {
    let known = |all: &mut Vec<(String, Arc<compare::State>, Instant)>| {
        let i = all.iter().position(|(r, ..)| r == rev)?;
        let mut hit = all.remove(i);
        hit.2 = Instant::now();
        all.insert(0, hit);
        Some(all[0].1.clone())
    };
    if let Some(s) = known(&mut lock(&STATES)) {
        return Ok(s);
    }
    let state = Arc::new(compare::State::read(&mut Docx::from_bytes(bytes()?)?)?);
    let mut all = lock(&STATES);
    if known(&mut all).is_none() {
        all.insert(0, (rev.to_string(), state.clone(), Instant::now()));
        all.truncate(READY);
    }
    Ok(state)
}

/// Rend la mémoire de ce qui n'a pas servi depuis un moment.
pub(crate) fn cool(now: Instant) {
    let old = |at: Instant| now.saturating_duration_since(at) > COOL;
    lock(&STATES).retain(|(.., at)| !old(*at));
    let mut opened = lock(&OPENED);
    if opened.as_ref().is_some_and(|(.., at)| old(*at)) {
        *opened = None;
    }
}

/// Lit quelque chose dans un état d'avant (une image de l'aperçu).
pub(crate) fn within<T>(path: &Path, rev: &str, read: impl FnOnce(&mut Docx) -> Result<T, String>) -> Result<T, String> {
    let mut opened = lock(&OPENED);
    if !opened.as_ref().is_some_and(|(r, ..)| r == rev) {
        let docx = history::state_bytes(path, rev).and_then(Docx::from_bytes).map_err(|e| e.0)?;
        *opened = Some((rev.to_string(), docx, Instant::now()));
    }
    match opened.as_mut() {
        Some((_, docx, at)) => {
            *at = Instant::now();
            read(docx)
        }
        None => Err("version introuvable dans l'historique".into()),
    }
}

// ----------------------------------------------------------------- la liste

/// Combien de versions d'un coup ; les plus anciennes, à la demande.
const PAGE: usize = 200;

#[derive(Deserialize)]
pub struct ListQuery {
    path: String,
    limit: Option<usize>,
}

/// `GET /docx/versions?path=[&limit=]` — les versions, de la plus récente à la
/// plus ancienne. `revision` : celle que le panneau affiche une fois tout
/// enregistré ; la liste vaut tant qu'elle ne change pas.
pub async fn list(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<ListQuery>) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let path = match docx_path(&state, &q.path) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let job = move || -> Result<Value, (StatusCode, String)> {
        let (disk, shown) = docx::settled(&path).map_err(|e| (refusal(&e), e.0))?;
        let mut v = json!(trail::list(&path, &disk, q.limit.unwrap_or(PAGE)));
        v["revision"] = json!(shown);
        Ok(v)
    };
    answer(tokio::task::spawn_blocking(job).await)
}

fn answer(done: Result<Result<Value, (StatusCode, String)>, tokio::task::JoinError>) -> axum::response::Response {
    match done {
        Ok(Ok(v)) => (StatusCode::OK, Json(v)).into_response(),
        Ok(Err((status, e))) => json_error(status, e),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

/// Un état de l'historique : sa révision, et la fois où il a été atteint.
#[derive(Deserialize)]
pub struct StateQuery {
    path: String,
    rev: String,
    #[serde(default)]
    at: String,
    #[serde(default)]
    show: Show,
    /// Cette seule retouche, pas toute sa version.
    #[serde(default)]
    step: bool,
}

/// `GET /docx/versions/steps?path=&rev=&at=` — les retouches d'une version, une
/// à une, avec l'état que chacune a laissé.
pub async fn steps(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<StateQuery>) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let path = match docx_path(&state, &q.path) {
        Ok(p) => p,
        Err(r) => return r,
    };
    answer(tokio::task::spawn_blocking(move || Ok(json!({"steps": trail::steps(&path, &q.rev, &q.at)}))).await)
}

// ----------------------------------------------------------------- l'aperçu

/// Ce que l'aperçu montre.
#[derive(Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Show {
    /// Ce que cette version a changé.
    #[default]
    Changes,
    /// Ce qui a changé depuis elle.
    Since,
    /// Le document tel qu'il était, avec ses suivis et ses commentaires.
    Whole,
}

/// `GET /docx/versions/model?path=&rev=&at=&show=changes|since|whole[&step=true]` —
/// un modèle comme celui du document, à dessiner en lecture seule. `show` dit
/// ce qu'il montre vraiment : une première version n'a rien changé, elle se
/// montre telle qu'elle est.
pub async fn model(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<StateQuery>) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let path = match docx_path(&state, &q.path) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let root = state.root.clone();
    let job = move || preview(&path, &root, &q).map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.0));
    answer(tokio::task::spawn_blocking(job).await)
}

fn preview(path: &Path, root: &Path, q: &StateQuery) -> atelier_docx::Result<Value> {
    let (now, _) = docx::settled(path)?;
    let at = |rev: &str| {
        ready(rev, || match std::fs::read(path) {
            // Un document jamais retouché ici n'est gardé nulle part ailleurs.
            Ok(bytes) if rev == now && atelier_docx::revision_of(&bytes) == rev => Ok(bytes),
            _ => history::state_bytes(path, rev),
        })
    };
    let (live, past) = (at(&now)?, at(&q.rev)?);
    let Some(lead) = trail::lead(path, &q.rev, &q.at, q.step) else { return Err(DocxError("version introuvable dans l'historique".into())) };
    let side = |state, rev| Side { state, rev, live: Some(&live) };
    let shown = side(&past, &q.rev);
    let compared = |old: &Side, new: &Side, hands: &[Hand]| {
        let agents = marks::list(path, &new.state.model).unwrap_or_default();
        let user = || marks::signer(path, root, &live.model);
        // D'une seule main, tout est d'elle ; sinon, chaque suivi garde son
        // auteur et le reste revient à l'utilisateur. Un fichier venu de Word
        // réunit souvent plusieurs auteurs : les siens le disent.
        let (who, alone) = match hands {
            [h] if h.source == "agent" => (h.author.clone(), true),
            [h] if h.source == "dehors" && !h.author.is_empty() => (h.author.clone(), false),
            [h] => (user(), h.source == "panneau"),
            _ => (user(), false),
        };
        let m = compare::between(old, new, Voice { who: &who, alone, agents: &agents });
        let by_agent = m.changes.iter().filter(|c| marks::is_agent(&c.author)).map(|c| (c.id, c.author.clone())).collect();
        (m, by_agent)
    };
    let (show, (m, agents)): (&str, (_, BTreeMap<u32, String>)) = match q.show {
        Show::Changes if !lead.from.is_empty() => ("changes", compared(&side(&*at(&lead.from)?, &lead.from), &shown, &lead.hands)),
        Show::Since if q.rev != now => ("since", compared(&shown, &side(&live, &now), &trail::since(path, &q.rev, &q.at))),
        _ => ("whole", (compare::alone(&shown), marks::list(path, &past.model).unwrap_or_default())),
    };
    let mut v = serde_json::to_value(m).map_err(|e| DocxError(e.to_string()))?;
    v["show"] = json!(show);
    v["agentChanges"] = json!(agents);
    // Ce que le panneau attend de tout modèle, et qui n'a pas de sens ici.
    v["unreadComments"] = json!([]);
    v["styles"] = json!([]);
    Ok(v)
}

// ------------------------------------------------------- nommer et revenir

#[derive(Deserialize)]
pub struct NameBody {
    path: String,
    /// Vide : le document tel qu'il est.
    #[serde(default)]
    rev: String,
    #[serde(default)]
    at: String,
    /// Vide : retirer le nom.
    name: String,
}

/// `POST /docx/versions/name` — `{path, rev?, at?, name}` : nomme une version
/// (elle reste alors pour toujours) ou lui retire son nom.
pub async fn name(State(state): State<AppState>, headers: HeaderMap, Json(body): Json<NameBody>) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let path = match docx_path(&state, &body.path) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let job = move || -> Result<Value, (StatusCode, String)> {
        let (disk, _) = docx::settled(&path).map_err(|e| (refusal(&e), e.0))?;
        let rev = if body.rev.is_empty() { disk } else { body.rev };
        let at = trail::name(&path, &rev, &body.at, &body.name).map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e.0))?;
        Ok(json!({"ok": true, "rev": rev, "at": at}))
    };
    answer(tokio::task::spawn_blocking(job).await)
}

#[derive(Deserialize)]
pub struct RestoreBody {
    path: String,
    /// Révision affichée par le panneau.
    revision: String,
    rev: String,
    #[serde(default)]
    at: String,
    #[serde(default)]
    author: String,
}

/// `POST /docx/versions/restore` — `{path, revision, rev, at, author}` : remet le
/// document dans l'état de cette version. C'est une retouche de plus, que
/// `/docx/undo` annule ; rien de ce qui est venu après ne part.
pub async fn restore(State(state): State<AppState>, headers: HeaderMap, Json(body): Json<RestoreBody>) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let path = match docx_path(&state, &body.path) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let author = body.author.trim().chars().take(80).collect::<String>();
    let job = move || -> Result<Value, (StatusCode, String)> {
        let refused = |e: DocxError| (refusal(&e), e.0);
        let s = docx::session_or_one(&path).map_err(refused)?;
        let mut g = docx::lock_session(&s);
        let (label, mut delta) = g.restore(&body.revision, (&body.rev, &body.at), &author).map_err(refused)?;
        docx::dress_delta(&mut delta, &path);
        Ok(json!({"ok": true, "revision": g.revision(), "label": label, "delta": delta}))
    };
    answer(tokio::task::spawn_blocking(job).await)
}
