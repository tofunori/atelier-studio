//! Retour d'un relecteur en Word, posé dans le LaTeX (`/review/*`).
//!
//! Le relecteur (le directeur de Thierry) commente et retouche dans Word le
//! .docx tiré du .tex. Ses commentaires et ses retouches deviennent des notes
//! du .tex (`tex-comments:<chemin>`, `by: "reviewer"`), chacune sur son
//! passage (`atelier_docx::feedback`) ; le .tex ne change que si l'auteur
//! accepte.
//!
//! - `round` : un retour, comparé à la copie envoyée (`sent`), entre dans les
//!   notes ; chaque ronde est inscrite dans l'entrée `tex-review:<racine>` du
//!   store, et le .docx gardé dans `.fig_thumbs/retours/` ;
//! - `arrival` : le prochain retour, repéré dès qu'il arrive ;
//! - `send` : le Word à lui renvoyer, remis au texte du .tex.

use atelier_core::{pdf_annots, safe_project_path};
use axum::{
    Json,
    body::Bytes,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::{AppState, request_allowed};

mod arrival;
mod desk;
mod notes;
mod papers;
mod project;
mod round;
#[cfg(test)]
mod samples;
mod send;
mod sent;
mod start;

pub(crate) use desk::ROUNDS;
use desk::{Desk, NOTES, Refusal};
use round::{Against, Ask, Part, Received, part_of};

/// Valeur de `by` des notes du relecteur.
pub const REVIEWER_BY: &str = "reviewer";
pub const MAX_DOCX_BYTES: usize = 64 * 1024 * 1024;

fn json_error(status: StatusCode, message: impl Into<String>) -> axum::response::Response {
    (status, Json(json!({"error": message.into()}))).into_response()
}

/// Fait `job`, qui lit et écrit sur le disque ; `Err` : ce qu'il faut répondre.
async fn run<T: Send + 'static>(
    state: AppState,
    headers: HeaderMap,
    job: impl FnOnce(&Path) -> Result<T, Refusal> + Send + 'static,
) -> Result<T, axum::response::Response> {
    if !request_allowed(&headers, &state) {
        return Err(json_error(StatusCode::FORBIDDEN, "cross-origin blocked"));
    }
    match tokio::task::spawn_blocking(move || job(&state.root)).await {
        Ok(done) => done.map_err(|(status, message)| json_error(status, message)),
        Err(_) => Err(json_error(StatusCode::INTERNAL_SERVER_ERROR, "opération interrompue")),
    }
}

/// Répond avec ce que rend `job`.
async fn answer(
    state: AppState,
    headers: HeaderMap,
    job: impl FnOnce(&Path) -> Result<Value, Refusal> + Send + 'static,
) -> axum::response::Response {
    run(state, headers, job).await.map_or_else(|refused| refused, |value| (StatusCode::OK, Json(value)).into_response())
}

fn read_store(desk: &Desk) -> Result<Map<String, Value>, Refusal> {
    pdf_annots::read(&desk.store()).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Nom de fichier sûr pour la copie gardée du .docx.
fn safe_name(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("retour.docx");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.to_ascii_lowercase().ends_with(".docx") {
        cleaned
    } else {
        format!("{cleaned}.docx")
    }
}

/// Les retours du document et l'état de chacune de leurs notes, tous fichiers
/// confondus, dans l'ordre de lecture : avancement et ordre du jour du
/// panneau. Les comptes sont ceux de la ronde en cours.
pub fn status_of(store: &Map<String, Value>, root_key: &str) -> Value {
    let rounds = round::rounds(store, root_key);
    let row = |(path, note): (String, Value)| {
        let review = &note["review"];
        json!({
            "path": path,
            "id": note["id"],
            "number": note["number"],
            "line": note.pointer("/from/line").and_then(Value::as_u64).map(|l| l + 1),
            "comment": note["comment"],
            "author": note["author"],
            "text": note["text"],
            "state": state_of(&note),
            // Les dates disent lequel des gestes a tranché (`editOutcome`,
            // reviewer_notes.ts).
            "stateAt": review["stateAt"],
            "refused": review["refused"],
            "accepted": review["accepted"],
            "part": part_of(&note, &rounds),
            "kind": review["kind"],
            "edit": review["edit"]["status"],
            "why": review["edit"]["why"],
            "fit": review["fit"],
            "rev": review["rev"],
            "thread": note["thread"].as_array().map_or(0, Vec::len),
            "quote": review["quote"],
            "likely": likely_settled(&note),
            "assessed": !review["likely"].is_null(),
            "chat": !review["chatAt"].is_null(),
        })
    };
    let notes: Vec<Value> = ordered(store, root_key).into_iter().map(row).collect();
    // Ses retouches de texte se comptent à part (« Ses modifications »).
    let (edits, comments): (Vec<&Value>, Vec<&Value>) = notes.iter().filter(|n| n["part"] != "past").partition(|n| n["kind"] == "edit");
    let of = |list: &[&Value], wanted: &dyn Fn(&Value) -> bool| list.iter().filter(|n| wanted(n)).count();
    let todo = |n: &Value| n["state"] == "todo";
    let counts = json!({
        "edits": {
            "total": edits.len(),
            "apply": of(&edits, &|n| todo(n) && n["edit"] == "apply"),
            "changed": of(&edits, &|n| todo(n) && n["edit"] == "changed"),
            "done": of(&edits, &|n| n["state"] == "done"),
            "todo": of(&edits, &todo),
        },
        "total": comments.len(),
        "todo": of(&comments, &todo),
        "agenda": of(&comments, &|n| n["state"] == "agenda"),
        "done": of(&comments, &|n| n["state"] == "done"),
        "discussing": of(&comments, &|n| todo(n) && n["thread"].as_u64().unwrap_or(0) > 0),
        "likely": of(&comments, &|n| todo(n) && n["likely"] == true),
        // Passages retouchés depuis son retour que Claude n'a pas encore jugés.
        "unassessed": of(&comments, &|n| todo(n) && n["fit"] == "changed" && n["assessed"] == false),
    });
    json!({"ok": true, "rounds": rounds, "notes": notes, "counts": counts})
}

/// Le document ouvert dans l'éditeur, par le fichier qu'il montre.
#[derive(Deserialize)]
pub struct DeskQuery {
    path: String,
}

/// `GET /review/status?path=` — retours importés pour le document du fichier
/// ouvert, avec l'état de chaque note, et le dernier Word renvoyé.
pub async fn status(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<DeskQuery>) -> impl IntoResponse {
    answer(state, headers, move |project| {
        let desk = Desk::open(project, &q.path)?;
        let store = read_store(&desk)?;
        let mut out = status_of(&store, &desk.rounds_key());
        out["sent"] = send::last(&store, &desk);
        Ok(out)
    })
    .await
}

#[derive(Deserialize)]
pub struct ImportQuery {
    path: String,
    /// Nom du .docx choisi.
    #[serde(default)]
    name: String,
    /// Le retour que `/review/arrival` a repéré : le serveur le lit lui-même.
    #[serde(default)]
    arrival: String,
    /// Prendre aussi ce qui est signé de l'auteur du manuscrit.
    #[serde(default)]
    everyone: bool,
}

/// `POST /review/import?path=&name=` — corps : le .docx du relecteur, ou rien
/// si `arrival` le désigne.
pub async fn import(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<ImportQuery>,
    body: Bytes,
) -> impl IntoResponse {
    answer(state, headers, move |project| {
        let desk = Desk::open(project, &q.path)?;
        let (name, bytes) = if q.arrival.is_empty() {
            (q.name, body.to_vec())
        } else {
            let paper = arrival::find(&desk, &q.arrival)?;
            (paper.name(), std::fs::read(&paper.path).map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?)
        };
        if bytes.is_empty() {
            return Err((StatusCode::BAD_REQUEST, "aucun fichier reçu".into()));
        }
        let ask = Ask { name: &name, bytes, rev: None, against: Against::Find, everyone: q.everyone, text: None };
        Ok(report(&round::receive(&desk, ask)?))
    })
    .await
}

/// Ce que l'import a trouvé, pour l'éditeur.
fn report(done: &Received) -> Value {
    let fb = &done.feedback;
    let mut per_file: BTreeMap<&str, usize> = BTreeMap::new();
    for path in fb.comments.iter().filter_map(|c| done.round["files"][c.place.file].as_str()) {
        *per_file.entry(path).or_default() += 1;
    }
    let on = |on: &str| fb.comments.iter().filter(|c| c.on == on).count();
    let edits = |status: &str| fb.edits.iter().filter(|e| e.status == status).count();
    json!({
        "ok": true,
        "review": done.round["id"],
        "reviewer": fb.reviewer,
        "date": fb.last_date,
        "counts": fb.counts,
        "added": done.woven.added,
        "known": done.woven.known,
        "settled": done.woven.settled,
        "gone": done.woven.gone,
        "yours": done.yours,
        "changes": fb.changes,
        "moves": fb.moves,
        "formats": fb.formats,
        "edits": {"apply": edits("apply"), "changed": edits("changed"), "done": edits("done"), "notes": edits("note")},
        "on": {"equation": on("equation"), "figure": on("figure"), "inserted": on("inserted"), "point": on("point")},
        "files": per_file.into_iter().map(|(path, notes)| json!({"path": path, "notes": notes})).collect::<Vec<_>>(),
        "round": done.round,
    })
}

#[derive(Deserialize)]
pub struct CompareQuery {
    path: String,
    /// Révision du retour à relire.
    rev: String,
    /// Nom de l'autre copie.
    #[serde(default)]
    name: String,
}

/// `POST /review/compare?path=&rev=&name=` — relit un retour contre une autre
/// copie envoyée (le corps) ; corps vide : celle à laquelle il est comparé est
/// bien la bonne.
pub async fn compare(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<CompareQuery>,
    body: Bytes,
) -> impl IntoResponse {
    answer(state, headers, move |project| {
        let desk = Desk::open(project, &q.path)?;
        let rounds = round::rounds(&read_store(&desk)?, &desk.rounds_key());
        let known = rounds.iter().find(|r| r["rev"] == q.rev).ok_or((StatusCode::NOT_FOUND, "Ce retour n'est pas inscrit.".to_string()))?;
        let against = if body.is_empty() { Against::Confirmed } else { Against::Chosen { name: q.name, bytes: body.to_vec() } };
        Ok(report(&round::reread(&desk, known, against, None)?))
    })
    .await
}

#[derive(Deserialize)]
pub struct RefreshBody {
    path: String,
    /// Texte du fichier ouvert, s'il n'est peut-être pas enregistré.
    text: Option<String>,
}

/// `POST /review/refresh` — recalcule, sur le texte d'aujourd'hui, la place
/// et la proposition des notes encore ouvertes.
pub async fn refresh(State(state): State<AppState>, headers: HeaderMap, Json(body): Json<RefreshBody>) -> impl IntoResponse {
    answer(state, headers, move |project| {
        let read = round::refresh(&Desk::open(project, &body.path)?, body.text.as_deref())?;
        Ok(json!({"ok": true, "notes": read}))
    })
    .await
}

/// `GET /review/arrival?path=` — le retour d'un relecteur qu'on n'a pas encore
/// lu, s'il y en a un dans le projet ou à côté.
pub async fn arrival(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<DeskQuery>) -> impl IntoResponse {
    answer(state, headers, move |project| {
        let desk = Desk::open(project, &q.path)?;
        let store = read_store(&desk)?;
        let found = arrival::waiting(&desk, &round::rounds(&store, &desk.rounds_key()), &send::sends(&store, &desk), &round::my_names(&desk));
        Ok(json!({"ok": true, "arrival": found.map(|a| json!({"id": a.id, "name": a.name, "author": a.author, "date": a.date}))}))
    })
    .await
}

#[derive(Deserialize)]
pub struct DismissBody {
    path: String,
    arrival: String,
}

/// `POST /review/dismiss` — ce fichier n'est pas un retour : ne plus
/// l'annoncer.
pub async fn dismiss(State(state): State<AppState>, headers: HeaderMap, Json(body): Json<DismissBody>) -> impl IntoResponse {
    answer(state, headers, move |project| {
        let desk = Desk::open(project, &body.path)?;
        if let Some(rev) = arrival::find(&desk, &body.arrival)?.revision() {
            round::pass(&desk, rev)?;
        }
        Ok(json!({"ok": true}))
    })
    .await
}

#[derive(Deserialize)]
pub struct SendQuery {
    path: String,
    /// Montrer en suivi ce qui a changé depuis ce que le relecteur a lu.
    #[serde(default)]
    tracked: bool,
    /// Le Word d'où partir, quand la réponse a demandé de choisir (`between`).
    #[serde(default)]
    from: String,
    /// Son nom, s'il est dans le corps.
    #[serde(default)]
    name: String,
    /// Partir du texte enregistré, quand la réponse dit qu'il en reste à
    /// enregistrer (`unsaved`).
    #[serde(default)]
    as_saved: bool,
    /// Ce que la compilation a donné, quand la réponse l'a demandée
    /// (`compile`).
    #[serde(default)]
    numbers: send::Numbers,
}

/// `POST /review/send?path=&tracked=` — écrit le Word à renvoyer au relecteur,
/// à côté du fichier principal. Corps : le .docx d'où partir, ou rien : on le
/// trouve.
pub async fn send(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<SendQuery>,
    body: Bytes,
) -> impl IntoResponse {
    answer(state, headers, move |project| {
        let from = match () {
            _ if !body.is_empty() => send::From::File(q.name, body.to_vec()),
            _ if !q.from.is_empty() => send::From::Known(q.from),
            _ => send::From::Find,
        };
        send::send(&Desk::open(project, &q.path)?, send::Order { from, tracked: q.tracked, as_saved: q.as_saved, numbers: q.numbers })
    })
    .await
}

/// `POST /review/show?path=` — montre dans son dossier le dernier Word
/// renvoyé.
pub async fn show(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<DeskQuery>) -> impl IntoResponse {
    let found = run(state, headers, move |project| {
        let desk = Desk::open(project, &q.path)?;
        send::last(&read_store(&desk)?, &desk)["path"].as_str().map(PathBuf::from).ok_or((StatusCode::NOT_FOUND, "Ce fichier n’est plus là.".into()))
    });
    match found.await {
        Ok(path) => {
            crate::gallery::reveal(&path).await;
            Json(json!({"ok": true})).into_response()
        }
        Err(refused) => refused,
    }
}

/// L'agent a jugé que la retouche de Thierry règle déjà ce commentaire
/// (`atelier_annotate`, action `assess`). Thierry confirme d'un clic.
fn likely_settled(note: &Value) -> bool {
    note.pointer("/review/likely/settled")
        .and_then(Value::as_bool)
        == Some(true)
}

/// Les notes du relecteur dans l'ordre du document : fichiers dans l'ordre de
/// lecture du dernier import, puis ligne et colonne.
fn ordered(store: &Map<String, Value>, root_key: &str) -> Vec<(String, Value)> {
    let rounds = round::rounds(store, root_key);
    let files = rounds.iter().rev().find_map(|r| r["files"].as_array()).map(Vec::as_slice).unwrap_or_default();
    let mut out = Vec::new();
    for (key, list) in store {
        let Some(path) = key.strip_prefix(NOTES) else { continue };
        let rank = files.iter().position(|f| f == path).unwrap_or(usize::MAX);
        for note in list.as_array().into_iter().flatten() {
            if is_reviewer(note) && rounds.iter().any(|r| r["rev"] == note["review"]["rev"]) {
                let at = |field: &str| note["from"][field].as_u64().unwrap_or(0);
                out.push(((rank, path, at("line"), at("ch")), note));
            }
        }
    }
    out.sort_by_key(|(at, _)| *at);
    out.into_iter().map(|((_, path, ..), note)| (path.to_string(), note.clone())).collect()
}

pub(crate) fn is_reviewer(note: &Value) -> bool {
    note["by"] == REVIEWER_BY
}

/// L'éditeur enregistre les notes d'un fichier. Celles d'un relecteur ne vont
/// et viennent que par ses retours, lus ici : l'écran ne ramène pas celle que
/// le serveur vient de retirer ou de déplacer, n'efface pas celle qu'il n'a
/// pas encore montrée, et ne défait rien de plus récent que lui.
pub fn keep_reviewer_notes(store: &Value, rel: &str, saved: &mut Vec<Value>) {
    let stored: Vec<&Value> = store[rel].as_array().into_iter().flatten().filter(|n| is_reviewer(n)).collect();
    let rounds = || store.as_object().into_iter().flatten().filter(|(key, _)| key.starts_with(ROUNDS)).flat_map(|(_, list)| list.as_array().into_iter().flatten());
    saved.retain_mut(|note| {
        if !is_reviewer(note) {
            return true;
        }
        match stored.iter().find(|n| n["id"] == note["id"]) {
            Some(known) => notes::reconcile(note, known),
            // Un store refait à neuf ne connaît plus ce retour : l'écran a
            // la dernière copie de ses notes.
            None => return !rounds().any(|r| r["rev"] == note["review"]["rev"]),
        }
        true
    });
    let missing: Vec<Value> = stored.into_iter().filter(|n| !saved.iter().any(|s| s["id"] == n["id"])).cloned().collect();
    saved.extend(missing);
}

fn state_of(note: &Value) -> &str {
    note.pointer("/review/state")
        .and_then(Value::as_str)
        .unwrap_or("todo")
}

/// Ce que le chat montre d'un commentaire : sa carte et ce que l'agent lit.
fn comment_payload(path: &str, note: &Value, n: usize, total: usize) -> Value {
    json!({
        "path": path,
        "id": note.get("id"),
        "n": n,
        "total": total,
        "author": note.get("author"),
        "comment": note.get("comment"),
        "quote": note.pointer("/review/quote"),
        "now": note.get("text"),
        "line": note.pointer("/from/line").and_then(Value::as_u64).map(|l| l + 1),
        "fit": note.pointer("/review/fit"),
        "kind": note.pointer("/review/kind"),
        "on": note.pointer("/review/on"),
        "state": state_of(note),
        "likely": note.pointer("/review/likely").cloned().unwrap_or(Value::Null),
        "edit": note.pointer("/review/edit").map(|e| json!({
            "status": e.get("status"),
            "before": e.get("before"),
            "after": e.get("after"),
            "ready": his_version(note).is_some(),
        })),
    })
}

fn is_edit(note: &Value) -> bool {
    note.pointer("/review/kind").and_then(Value::as_str) == Some("edit")
}

/// Commentaire demandé (`at`), sinon le prochain à faire après `after`
/// (en reprenant au début) : `likely` ne parcourt que ceux que l'agent juge
/// déjà réglés, `open` saute ceux-là.
pub fn next_of(
    store: &Map<String, Value>,
    root_key: &str,
    after: &str,
    at: &str,
    mode: &str,
) -> Value {
    let rounds = round::rounds(store, root_key);
    let all = ordered(store, root_key);
    let id_of = |note: &Value| {
        note.get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let asked = all.iter().find(|(_, n)| !at.is_empty() && id_of(n) == at);
    // Ses retouches (`edit`) et ses commentaires se parcourent séparément.
    let edits = asked.map_or(mode == "edit", |(_, n)| is_edit(n));
    // Le compte est celui de la ronde en cours, sauf pour une note d'avant.
    let walked = |n: &Value| part_of(n, &rounds) == Part::Walk;
    let past = asked.is_some_and(|(_, n)| !walked(n));
    let list: Vec<&(String, Value)> = all.iter().filter(|(_, n)| is_edit(n) == edits && (past || walked(n))).collect();
    let total = list.len();
    if !at.is_empty() {
        return match list.iter().position(|(_, note)| id_of(note) == at) {
            Some(i) => {
                json!({"ok": true, "note": comment_payload(&list[i].0, &list[i].1, i + 1, total)})
            }
            None => json!({"ok": false, "error": "commentaire introuvable"}),
        };
    }
    let wanted = |note: &Value| {
        state_of(note) == "todo"
            && match mode {
                "likely" => likely_settled(note),
                "open" => !likely_settled(note),
                _ => true,
            }
    };
    let start = list
        .iter()
        .position(|(_, note)| id_of(note) == after)
        .map_or(0, |i| i + 1);
    let remaining = list
        .iter()
        .filter(|(_, note)| wanted(note) && id_of(note) != after)
        .count();
    let found = (0..total)
        .map(|k| (start + k) % total.max(1))
        .find(|&i| wanted(&list[i].1) && id_of(&list[i].1) != after);
    match found {
        Some(i) => {
            json!({"ok": true, "note": comment_payload(&list[i].0, &list[i].1, i + 1, total), "remaining": remaining})
        }
        None => json!({"ok": true, "note": Value::Null, "remaining": 0, "total": total}),
    }
}

#[derive(Deserialize)]
pub struct NextQuery {
    path: String,
    #[serde(default)]
    after: String,
    #[serde(default)]
    at: String,
    #[serde(default)]
    mode: String,
}

/// `GET /review/next?path=&after=&at=&mode=` — le commentaire à discuter
/// ensuite (ou celui demandé), pour le chat.
pub async fn next(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<NextQuery>) -> impl IntoResponse {
    answer(state, headers, move |project| {
        let desk = Desk::open(project, &q.path)?;
        Ok(next_of(&read_store(&desk)?, &desk.rounds_key(), &q.after, &q.at, &q.mode))
    })
    .await
}

#[derive(Deserialize)]
pub struct StateBody {
    /// Fichier ouvert dans l'éditeur (pour retrouver le document).
    path: String,
    /// Fichier du commentaire (clé `tex-comments:` sans le préfixe).
    file: String,
    id: String,
    #[serde(default)]
    state: Option<String>,
    /// Le commentaire part dans le chat : « Dans le chat » sur le texte.
    #[serde(default)]
    chat: bool,
    /// « Garder mon texte » sur une de ses retouches : sa version tombe.
    #[serde(default)]
    refused: bool,
}

/// Change l'état d'un commentaire du relecteur (ou le marque « dans le
/// chat ») ; refuse toute autre note. `stateAt`/`chatAt` datent le geste :
/// une sauvegarde plus ancienne de l'éditeur ne le défait pas.
pub fn set_state(
    store: &mut Map<String, Value>,
    root_key: &str,
    file: &str,
    id: &str,
    wanted: Option<&str>,
    chat: bool,
) -> Result<bool, String> {
    if let Some(wanted) = wanted
        && !matches!(wanted, "todo" | "agenda" | "done")
    {
        return Err(format!("état inconnu : {wanted}"));
    }
    if !ordered(store, root_key)
        .iter()
        .any(|(p, n)| p == file && n.get("id").and_then(Value::as_str) == Some(id))
    {
        return Err("commentaire introuvable dans ce retour".into());
    }
    let list = store
        .get_mut(&format!("tex-comments:{file}"))
        .and_then(Value::as_array_mut)
        .ok_or("fichier introuvable")?;
    let note = list
        .iter_mut()
        .find(|n| n.get("id").and_then(Value::as_str) == Some(id))
        .ok_or("commentaire introuvable")?;
    let review = note
        .get_mut("review")
        .and_then(Value::as_object_mut)
        .ok_or("commentaire illisible")?;
    let at = now_ms();
    let mut changed = false;
    if let Some(wanted) = wanted {
        changed = review
            .get("state")
            .and_then(Value::as_str)
            .unwrap_or("todo")
            != wanted;
        review.insert("state".into(), json!(wanted));
        review.insert("stateAt".into(), json!(at));
    }
    if chat {
        review.insert("chatAt".into(), json!(at));
        changed = true;
    }
    Ok(changed)
}

/// `POST /review/state` — Réglé / À voir avec lui / à faire, depuis le chat
/// ou le panneau, pour un commentaire de n'importe quel fichier du document.
pub async fn set_review_state(State(state): State<AppState>, headers: HeaderMap, Json(body): Json<StateBody>) -> impl IntoResponse {
    answer(state, headers, move |project| {
        let desk = Desk::open(project, &body.path)?;
        pdf_annots::with_store(&desk.store(), |store| -> Result<(Value, bool), String> {
            let changed = set_state(store, &desk.rounds_key(), &body.file, &body.id, body.state.as_deref(), body.chat)?;
            if body.refused {
                stamp(store, &body.file, &body.id, "refused");
            }
            Ok((json!({"ok": true}), changed || body.refused))
        })
        .map_err(|e| (StatusCode::BAD_REQUEST, e))
    })
    .await
}

/// Octet de (ligne, colonne UTF-16) dans `text`.
fn offset_of(text: &str, line: usize, ch: usize) -> Option<usize> {
    let start = if line == 0 {
        0
    } else {
        text.match_indices('\n').nth(line - 1)?.0 + 1
    };
    let rest = &text[start..];
    let mut units = 0;
    for (i, c) in rest.char_indices() {
        if units >= ch || c == '\n' {
            return (units == ch).then_some(start + i);
        }
        units += c.len_utf16();
    }
    (units == ch).then_some(start + rest.len())
}

fn position_of(text: &str, byte: usize) -> (usize, usize) {
    let before = &text[..byte];
    let line = before.matches('\n').count();
    let start = before.rfind('\n').map_or(0, |i| i + 1);
    (line, text[start..byte].chars().map(char::len_utf16).sum())
}

/// Date un geste (`refused`, `accepted`) dans le `review` d'une note.
fn stamp(store: &mut Map<String, Value>, file: &str, id: &str, field: &str) {
    if let Some(review) = store
        .get_mut(&format!("tex-comments:{file}"))
        .and_then(Value::as_array_mut)
        .and_then(|l| l.iter_mut().find(|n| n.get("id").and_then(Value::as_str) == Some(id)))
        .and_then(|n| n.get_mut("review"))
        .and_then(Value::as_object_mut)
    {
        review.insert(field.into(), json!(now_ms()));
    }
}

/// Sa version, prête à écrire : elle s'applique telle quelle, et l'auteur n'a
/// pas changé le passage depuis qu'on l'a calculée (elle effacerait ses mots).
fn his_version(note: &Value) -> Option<&str> {
    let edit = &note["review"]["edit"];
    let moved = edit["base"].is_string() && edit["base"] != note["text"];
    edit["latex"].as_str().filter(|_| edit["status"] == "apply" && !moved)
}

/// Ce qu'« Accepter » écrit, comme l'éditeur (`reviewerSuggestion`) : la
/// dernière variante de Claude, sinon sa version quand il n'y en a pas ou
/// qu'elle est refusée. Une retouche réglée n'a plus rien à écrire.
fn edit_text(note: &Value) -> Option<String> {
    if state_of(note) == "done" {
        return None;
    }
    let refused = note["review"]["refused"].as_u64().unwrap_or(0);
    let variant = |message: &Value| message["suggest"]["text"].as_str().filter(|t| !t.is_empty()).map(str::to_string);
    let last = note["thread"].as_array().and_then(|thread| thread.iter().rev().find(|m| variant(m).is_some()));
    last.filter(|m| m["at"].as_u64().unwrap_or(0) > refused).and_then(variant).or_else(|| his_version(note).map(str::to_string))
}

/// Accepte une de ses retouches dans un fichier que l'éditeur n'a pas
/// ouvert : son passage, s'il n'a pas changé, devient sa version ; la note
/// reste, réglée, sur le passage réécrit. Renvoie le nouveau texte du fichier.
pub fn apply_edit(
    store: &mut Map<String, Value>,
    root_key: &str,
    file: &str,
    id: &str,
    text: &str,
) -> Result<String, String> {
    if !ordered(store, root_key)
        .iter()
        .any(|(p, n)| p == file && n.get("id").and_then(Value::as_str) == Some(id) && is_edit(n))
    {
        return Err("retouche introuvable dans ce retour".into());
    }
    let note = store
        .get_mut(&format!("tex-comments:{file}"))
        .and_then(Value::as_array_mut)
        .and_then(|l| {
            l.iter_mut()
                .find(|n| n.get("id").and_then(Value::as_str) == Some(id))
        })
        .ok_or("retouche introuvable")?;
    let latex = edit_text(note).ok_or("rien à appliquer tel quel : le passage a changé, ou cette retouche demande une fusion")?;
    let quoted = note
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let at = |field: &str| {
        note.pointer(field)
            .and_then(Value::as_u64)
            .map(|v| v as usize)
    };
    let start = match (at("/from/line"), at("/from/ch")) {
        (Some(l), Some(c)) => offset_of(text, l, c),
        _ => None,
    };
    let start = match start {
        Some(s) if text[s..].starts_with(&quoted) => s,
        // le passage a glissé (lignes ajoutées plus haut) : le retrouver seul
        _ if !quoted.trim().is_empty() && text.matches(&quoted).count() == 1 => {
            text.find(&quoted).unwrap_or(0)
        }
        _ => return Err("le passage a changé depuis son retour".into()),
    };
    let mut out = String::with_capacity(text.len() + latex.len());
    out.push_str(&text[..start]);
    out.push_str(&latex);
    out.push_str(&text[start + quoted.len()..]);
    let from = position_of(&out, start);
    let to = position_of(&out, start + latex.len());
    note["from"] = json!({"line": from.0, "ch": from.1});
    note["to"] = json!({"line": to.0, "ch": to.1});
    note["text"] = json!(latex);
    if let Some(review) = note.get_mut("review").and_then(Value::as_object_mut) {
        review.insert("state".into(), json!("done"));
        review.insert("stateAt".into(), json!(now_ms()));
        review.insert("accepted".into(), json!(now_ms()));
    }
    Ok(out)
}

#[derive(Deserialize)]
pub struct ApplyBody {
    path: String,
    file: String,
    id: String,
}

/// `POST /review/apply` — « Accepter » une retouche du relecteur depuis le
/// chat, quand son fichier n'est pas celui de l'éditeur qui la porte.
pub async fn apply(State(state): State<AppState>, headers: HeaderMap, Json(body): Json<ApplyBody>) -> impl IntoResponse {
    answer(state, headers, move |project| {
        let desk = Desk::open(project, &body.path)?;
        let target = safe_project_path(project, &body.file).map_err(|_| (StatusCode::FORBIDDEN, "outside the project".to_string()))?;
        let text = std::fs::read_to_string(&target).map_err(|e| (StatusCode::NOT_FOUND, e.to_string()))?;
        let written = pdf_annots::with_store(&desk.store(), |store| -> Result<(String, bool), String> {
            Ok((apply_edit(store, &desk.rounds_key(), &body.file, &body.id, &text)?, true))
        })
        .map_err(|e| (StatusCode::CONFLICT, e))?;
        std::fs::write(&target, &written).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        Ok(json!({"ok": true}))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::notes::{round_id, text};
    use super::*;
    use std::io::Write;
    use std::path::PathBuf;

    /// Importe un retour, comme l'éditeur ; rend aussi l'entrée des rondes.
    fn run(root: &Path, main: &str, name: &str, bytes: Vec<u8>) -> Result<(Received, String), Refusal> {
        let desk = Desk::open(root, main)?;
        let ask = Ask { name, bytes, rev: None, against: Against::Find, everyone: false, text: None };
        Ok((round::receive(&desk, ask)?, desk.rounds_key()))
    }

    /// Le .docx de test d'atelier-docx (`tests/fixtures/retour`), zippé.
    fn fixture_docx() -> Vec<u8> {
        let dir =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../atelier-docx/tests/fixtures/retour");
        let mut files = Vec::new();
        fn walk(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(root, &p, out);
                } else {
                    out.push((
                        p.strip_prefix(root)
                            .unwrap()
                            .to_string_lossy()
                            .replace('\\', "/"),
                        p,
                    ));
                }
            }
        }
        walk(&dir, &dir, &mut files);
        files.sort_by_key(|(rel, _)| (rel != "[Content_Types].xml", rel.clone()));
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (rel, path) in files {
            zip.start_file(rel, zip::write::SimpleFileOptions::default().last_modified_time(zip::DateTime::default()))
                .unwrap();
            zip.write_all(&std::fs::read(path).unwrap()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn project() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("sections")).unwrap();
        std::fs::create_dir_all(root.join(".fig_thumbs")).unwrap();
        std::fs::write(root.join(".fig_thumbs/docx_prefs.json"), "{\"author\": \"Thierry\"}").unwrap();
        std::fs::write(
            root.join("main.tex"),
            "\\documentclass{article}\n\\begin{document}\n\\section{Methods}\n\\input{sections/methods}\n\\begin{figure}\n\\caption{Observed and modelled albedo.}\n\\end{figure}\n\\end{document}\n",
        )
        .unwrap();
        std::fs::write(
            root.join("sections/methods.tex"),
            "Values below 0.05 or above 0.99 are removed.\nFollowing \\citet{stroeve2006}, we remove images with a solar zenith angle greater than $70^\\circ$.\n\nSummer albedo is the mean over June to August.\n\nThe model is $x = a + b$ fitted to all zones.\n",
        )
        .unwrap();
        dir
    }

    #[test]
    fn import_writes_reviewer_notes_once_and_keeps_a_copy() {
        let dir = project();
        let root = dir.path();
        let main = root.join("main.tex").to_string_lossy().to_string();
        let (done, key) = run(root, &main, "revCK.docx", fixture_docx()).unwrap();
        // 5 commentaires + 2 de ses retouches
        assert_eq!((done.woven.added, done.woven.known), (7, 0));
        let store = pdf_annots::read(&root.join(".fig_thumbs")).unwrap();
        let section = format!(
            "tex-comments:{}",
            root.join("sections/methods.tex").to_string_lossy()
        );
        let notes = store[&section].as_array().unwrap();
        assert_eq!(notes.len(), 6);
        let edits: Vec<&Value> = notes
            .iter()
            .filter(|n| n["review"]["kind"] == "edit")
            .collect();
        assert_eq!(edits.len(), 2);
        // Ses mots autour d'une citation, d'un degré, d'une équation Word :
        // prêts à accepter, les commandes du .tex gardées telles quelles.
        let proposed: Vec<&Value> = edits.iter().map(|n| &n["review"]["edit"]["latex"]).collect();
        assert_eq!(
            proposed,
            [
                "Following \\citet{stroeve2006}, we remove images with a solar zenith angle above $70^\\circ$.",
                "The model is $x = a + b$ with care fitted to all zones.",
            ]
        );
        for edit in &edits {
            assert_eq!(edit["review"]["edit"]["status"], "apply");
            assert_eq!(edit["review"]["edit"]["base"], edit["text"]);
            let id = format!("{}-e{}", round_id(text(edit, "/review/rev")), text(edit, "/review/key"));
            assert_eq!(edit["id"], id);
        }
        let first = notes.iter().find(|n| n["review"]["cid"] == 1).unwrap();
        assert_eq!(first["by"], REVIEWER_BY);
        assert_eq!(first["author"], "Christophe Kinnard");
        assert_eq!(first["text"], "solar zenith angle");
        assert_eq!(first["review"]["fit"], "exact");
        assert_eq!(first["review"]["replies"][0]["author"], "Thierry");
        // la note de la figure va dans le fichier ouvert, sous la clé de l'éditeur
        assert_eq!(
            store[&format!("tex-comments:{main}")]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let rounds = store[&key].as_array().unwrap();
        assert_eq!(rounds.len(), 1);
        assert_eq!(rounds[0]["reviewer"], "Christophe Kinnard");
        let copy = root.join(rounds[0]["copy"].as_str().unwrap());
        assert!(copy.is_file());
        // celui auquel Thierry a déjà répondu dans Word est réglé
        let status = status_of(&store, &key);
        assert_eq!(status["counts"]["total"], 5);
        assert_eq!(status["counts"]["todo"], 4);
        assert_eq!(status["counts"]["done"], 1);
        assert_eq!(first["review"]["state"], "done");
        assert_eq!(status["counts"]["edits"], json!({"total": 2, "apply": 2, "changed": 0, "done": 0, "todo": 2}));
        let still: Vec<&Value> = status["notes"].as_array().unwrap().iter().filter(|n| n["part"] == "still").map(|n| &n["id"]).collect();
        assert_eq!(still, [&first["id"]]);
        // réimporter n'ajoute rien
        let (again, _) = run(root, &main, "revCK.docx", fixture_docx()).unwrap();
        assert_eq!((again.woven.added, again.woven.known), (0, 7));
        let store = pdf_annots::read(&root.join(".fig_thumbs")).unwrap();
        assert_eq!(store[&section].as_array().unwrap().len(), 6);
        assert_eq!(store[&key].as_array().unwrap().len(), 1);
    }

    #[test]
    fn his_edits_walk_apart_and_accept_writes_the_file() {
        let dir = project();
        let root = dir.path();
        let main = root.join("main.tex").to_string_lossy().to_string();
        let methods = root
            .join("sections/methods.tex")
            .to_string_lossy()
            .to_string();
        // Thierry a déjà repris les mots que Christophe change : à fusionner
        let mine = std::fs::read_to_string(&methods).unwrap().replace("greater than", "over");
        std::fs::write(&methods, mine).unwrap();
        let (_, key) = run(root, &main, "revCK.docx", fixture_docx()).unwrap();
        let mut store = pdf_annots::read(&root.join(".fig_thumbs")).unwrap();
        // le parcours des retouches ne montre qu'elles, numérotées entre elles
        let first = next_of(&store, &key, "", "", "edit");
        assert_eq!(first["note"]["total"], 2);
        assert_eq!(first["note"]["edit"]["status"], "changed");
        let second = next_of(
            &store,
            &key,
            first["note"]["id"].as_str().unwrap(),
            "",
            "edit",
        );
        assert_eq!(second["note"]["n"], 2);
        assert_eq!(second["note"]["edit"]["ready"], true);
        let id = second["note"]["id"].as_str().unwrap().to_string();
        // une retouche à fusionner ne s'applique pas telle quelle
        let text = std::fs::read_to_string(&methods).unwrap();
        assert!(
            apply_edit(
                &mut store,
                &key,
                &methods,
                first["note"]["id"].as_str().unwrap(),
                &text
            )
            .is_err()
        );
        // le passage a glissé de deux lignes : retrouvé quand même
        let shifted = format!("% a\n% b\n{text}");
        let out = apply_edit(&mut store, &key, &methods, &id, &shifted).unwrap();
        assert!(
            out.contains("The model is $x = a + b$ with care fitted to all zones.\n"),
            "{out}"
        );
        assert!(out.starts_with("% a\n% b\nValues below"));
        let note = store[&format!("tex-comments:{methods}")]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == id.as_str())
            .unwrap()
            .clone();
        assert_eq!(note["review"]["state"], "done");
        assert_eq!(note["from"]["line"], 7);
        // une seconde fois : le passage n'est plus le sien
        assert!(apply_edit(&mut store, &key, &methods, &id, &shifted).is_err());
        // le panneau lit ce qu'elle est devenue, et pourquoi l'autre attend
        let rows = status_of(&store, &key)["notes"].clone();
        let row = |id: &Value| rows.as_array().unwrap().iter().find(|n| n["id"] == *id).unwrap().clone();
        assert_eq!(row(&json!(id))["accepted"], note["review"]["accepted"]);
        assert_eq!(row(&first["note"]["id"])["why"]["kind"], "mine");
        // à fusionner : la correction de Claude s'applique, pas sa version
        let merge = first["note"]["id"].as_str().unwrap().to_string();
        if let Some(n) = store
            .get_mut(&format!("tex-comments:{methods}"))
            .and_then(Value::as_array_mut)
            .and_then(|l| l.iter_mut().find(|n| n["id"] == merge.as_str()))
        {
            n["thread"] = json!([{"text": "Fusion.", "at": 5, "suggest": {"text": "Following \\citet{stroeve2006}, we remove images with a solar zenith angle above $70^\\circ$."}}]);
        }
        let merged = apply_edit(&mut store, &key, &methods, &merge, &out).unwrap();
        assert!(merged.contains("angle above $70^\\circ$."), "{merged}");
        // un commentaire n'est pas une retouche
        let comment = next_of(&store, &key, "", "", "")["note"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(apply_edit(&mut store, &key, &methods, &comment, &text).is_err());
    }

    #[test]
    fn a_refused_variant_gives_his_version_back_and_a_settled_edit_writes_nothing() {
        let his = "The snow line rose at the end of summer.";
        let note = json!({"text": "The snow line rose.", "review": {"kind": "edit", "state": "todo",
            "edit": {"status": "apply", "latex": his, "base": "The snow line rose."}}});
        assert_eq!(edit_text(&note).as_deref(), Some(his));
        // l'auteur a changé le passage depuis : sa version effacerait ses mots
        let mut moved = note.clone();
        moved["text"] = json!("The snow line rose by 4 m.");
        assert_eq!(edit_text(&moved), None);
        let mut discussed = note;
        discussed["thread"] = json!([{"at": 100, "suggest": {"text": "It rose in late summer."}}, {"at": 110, "text": "Merci."}]);
        assert_eq!(edit_text(&discussed).as_deref(), Some("It rose in late summer."));
        discussed["review"]["refused"] = json!(200);
        assert_eq!(edit_text(&discussed).as_deref(), Some(his));
        discussed["review"]["state"] = json!("done");
        assert_eq!(edit_text(&discussed), None);
    }

    #[test]
    fn utf16_positions_round_trip() {
        let text = "ab\nçé😀x\n";
        let at = offset_of(text, 1, 4).unwrap();
        assert_eq!(&text[at..], "x\n");
        assert_eq!(position_of(text, at), (1, 4));
        assert_eq!(offset_of(text, 1, 3), None);
        assert_eq!(offset_of(text, 2, 0), Some(text.len()));
    }

    #[test]
    fn import_refuses_files_outside_the_project_and_bad_docx() {
        let dir = project();
        let root = dir.path();
        let main = root.join("main.tex").to_string_lossy().to_string();
        assert_eq!(
            run(root, "/etc/passwd", "x.docx", fixture_docx())
                .err()
                .unwrap()
                .0,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            run(root, &main, "x.docx", b"pas un zip".to_vec())
                .err()
                .unwrap()
                .0,
            StatusCode::BAD_REQUEST
        );
    }
    #[test]
    fn next_walks_the_document_and_state_only_touches_reviewer_notes() {
        let dir = project();
        let root = dir.path();
        let main = root.join("main.tex").to_string_lossy().to_string();
        let methods = root
            .join("sections/methods.tex")
            .to_string_lossy()
            .to_string();
        let (_, key) = run(root, &main, "revCK.docx", fixture_docx()).unwrap();
        let mut store = pdf_annots::read(&root.join(".fig_thumbs")).unwrap();
        // ordre du document : fichiers dans l'ordre de lecture, puis lignes
        let order: Vec<(String, u64)> = ordered(&store, &key)
            .iter()
            .map(|(p, n)| {
                (
                    p.clone(),
                    n.pointer("/from/line").and_then(Value::as_u64).unwrap_or(0),
                )
            })
            .collect();
        assert_eq!(order.len(), 7);
        let files = store[&key][0]["files"].as_array().unwrap().clone();
        let rank = |p: &str| files.iter().position(|f| f == p).unwrap();
        assert!(
            order
                .windows(2)
                .all(|w| (rank(&w[0].0), w[0].1) <= (rank(&w[1].0), w[1].1))
        );

        let first = next_of(&store, &key, "", "", "");
        assert_eq!(first["note"]["n"], 1);
        // Thierry a déjà répondu au cinquième dans Word.
        assert_eq!(first["note"]["total"], 4);
        assert_eq!(first["remaining"], 4);
        let first_id = first["note"]["id"].as_str().unwrap().to_string();
        let first_file = first["note"]["path"].as_str().unwrap().to_string();
        let second = next_of(&store, &key, &first_id, "", "");
        assert_eq!(second["note"]["n"], 2);
        assert_eq!(second["remaining"], 3);
        // `at` rend le commentaire demandé, quel que soit son état
        assert_eq!(
            next_of(&store, &key, "", &first_id, "")["note"]["id"],
            first_id.as_str()
        );

        // Réglé : il sort du parcours ; une note de Thierry est refusée
        assert!(
            set_state(
                &mut store,
                &key,
                &first_file,
                &first_id,
                Some("done"),
                false
            )
            .unwrap()
        );
        assert!(
            !set_state(
                &mut store,
                &key,
                &first_file,
                &first_id,
                Some("done"),
                false
            )
            .unwrap()
        );
        assert!(
            set_state(
                &mut store,
                &key,
                &first_file,
                &first_id,
                Some("fini"),
                false
            )
            .is_err()
        );
        assert!(set_state(&mut store, &key, &first_file, &first_id, None, true).unwrap());
        store
            .get_mut(&format!("tex-comments:{methods}"))
            .unwrap()
            .as_array_mut()
            .unwrap()
            .push(json!({"id": "c1", "by": "user", "text": "x", "comment": "à moi"}));
        assert!(set_state(&mut store, &key, &methods, "c1", Some("done"), false).is_err());
        assert_eq!(next_of(&store, &key, "", "", "")["note"]["n"], 2);
        assert_eq!(next_of(&store, &key, "", "", "")["remaining"], 3);

        // L'agent en juge un déjà réglé : « open » le saute, « likely » ne voit que lui
        let likely_id = second["note"]["id"].as_str().unwrap().to_string();
        let likely_file = second["note"]["path"].as_str().unwrap().to_string();
        let note = store
            .get_mut(&format!("tex-comments:{likely_file}"))
            .unwrap()
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|n| n["id"] == likely_id.as_str())
            .unwrap();
        note["review"]["likely"] =
            json!({"settled": true, "reason": "la phrase dit maintenant 70°"});
        assert_eq!(next_of(&store, &key, "", "", "open")["note"]["n"], 3);
        let only = next_of(&store, &key, "", "", "likely");
        assert_eq!(only["note"]["id"], likely_id.as_str());
        assert_eq!(only["remaining"], 1);
        assert_eq!(status_of(&store, &key)["counts"]["likely"], 1);
        let status = status_of(&store, &key);
        let first_status = status["notes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == first_id.as_str())
            .unwrap();
        assert_eq!(first_status["chat"], true);
        assert_eq!(first_status["state"], "done");
        assert!(next_of(&store, &key, &likely_id, "", "likely")["note"].is_null());
    }
}
