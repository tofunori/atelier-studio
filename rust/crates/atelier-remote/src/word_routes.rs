//! Un document Word sur l'iPhone : le lire, relire ses modifications une à une,
//! répondre aux commentaires.
//!
//! Le fichier reste celui du Mac. Chaque geste passe par `atelier-docx`, comme
//! ceux du panneau et de l'agent : même verrou, même contrôle du paquet avant
//! de le remplacer, même historique, donc même « Annuler ».
use super::*;
use atelier_docx::{history, marks, model::DocModel, ops, Docx, DocxError, Signature};

/// Ce que l'iPhone sait faire dans un document. Le reste de `Op` (mise en
/// page, tableaux, objets) demande l'écran du Mac.
const PHONE_OPS: &[&str] = &[
    "accept", "reject", "accept_all", "reject_all", "replace_range",
    "comment_range", "reply", "edit_comment", "resolve", "delete_comment",
];
const MAX_TEXT: usize = 20_000;

fn refused(error: DocxError) -> ApiError {
    if error.is_conflict() {
        ApiError::new(StatusCode::CONFLICT, "document_changed", "Le document a changé sur le Mac. Il vient d’être relu : refais ton geste.")
    } else if error.is_open_in_word() {
        ApiError::new(StatusCode::LOCKED, "open_in_word", "Ce document est ouvert dans Word sur le Mac. Ferme-le d’abord.")
    } else {
        ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "word_refused", error.0)
    }
}

async fn locate(state: &GatewayState, file_id: &str) -> ApiResult<(std::path::PathBuf, std::path::PathBuf)> {
    let (project, relative) = state.inner.lock().await.projects.file_identity(file_id)?;
    let path = crate::path_policy::resolve_under_root(&project.root, &relative)?;
    if !path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("docx")) {
        return Err(ApiError::bad_request("unsupported_document", "Ce n’est pas un document Word."));
    }
    check_file_readable(&path)?;
    Ok((project.root, path))
}

async fn work<T: Send + 'static>(state: &GatewayState, job: impl FnOnce() -> ApiResult<T> + Send + 'static) -> ApiResult<T> {
    let permit = state.file_calls.clone().try_acquire_owned().map_err(|_| ApiError::rate_limited())?;
    tokio::task::spawn_blocking(move || { let _permit = permit; job() }).await
        .map_err(|_| ApiError::bad_request("word_interrupted", "Lecture du document interrompue"))?
}

pub(super) async fn read(State(state): State<GatewayState>, headers: HeaderMap, Path(file_id): Path<String>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    require_device(&state, &headers, Scope::FilesRead).await?;
    let (root, path) = locate(&state, &file_id).await?;
    work(&state, move || {
        let model = atelier_docx::open_settled(&path).and_then(|mut docx| docx.model()).map_err(refused)?;
        Ok(Json(for_phone(&path, &root, &model)))
    }).await
}

#[derive(Deserialize)]
pub(super) struct MediaQuery { para: String, rel: String }

pub(super) async fn media(State(state): State<GatewayState>, headers: HeaderMap, Path(file_id): Path<String>, Query(query): Query<MediaQuery>) -> ApiResult<Response> {
    guard_headers(&state, &headers).await?;
    require_device(&state, &headers, Scope::FilesRead).await?;
    let (_, path) = locate(&state, &file_id).await?;
    let (bytes, mime) = work(&state, move || {
        let mut docx = Docx::open(&path).map_err(refused)?;
        atelier_docx::objects::media(&mut docx, &query.para, &query.rel).map_err(refused)?.ok_or_else(|| ApiError::not_found("image introuvable"))
    }).await?;
    Response::builder().header(header::CONTENT_TYPE, mime).header(header::CACHE_CONTROL, "private, max-age=60")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff").body(axum::body::Body::from(bytes))
        .map_err(|_| ApiError::not_found("image introuvable"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EditBody {
    /// Révision affichée : si le fichier a changé depuis, rien n'est écrit.
    revision: String,
    op: Value,
}

pub(super) async fn edit(State(state): State<GatewayState>, headers: HeaderMap, Path(file_id): Path<String>, Json(body): Json<EditBody>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    let device = require_device(&state, &headers, Scope::FilesWrite).await?;
    require_send_budget(&state, &device.device_id).await?;
    let kind = body.op["op"].as_str().unwrap_or_default().to_string();
    let invalid = || ApiError::bad_request("invalid_op", "Ce geste n’est pas possible depuis l’iPhone.");
    if !PHONE_OPS.contains(&kind.as_str()) || body.op.to_string().len() > MAX_TEXT { return Err(invalid()); }
    let op: ops::Op = serde_json::from_value(body.op).map_err(|_| invalid())?;
    let (root, path) = locate(&state, &file_id).await?;
    work(&state, move || {
        let shown = atelier_docx::open_settled(&path).and_then(|mut docx| docx.model()).map_err(refused)?;
        let author = marks::signer(&path, &root, &shown);
        let origin = history::Origin { source: "iphone", author: &author, label: label(&kind) };
        let signature = Signature::now(&author);
        let (_, _, _, model) = atelier_docx::edit_file_model(&path, Some(&body.revision), &origin,
            |docx| ops::apply(docx, &op, true, &signature)).map_err(refused)?;
        Ok(Json(for_phone(&path, &root, &model)))
    }).await
}

#[derive(Deserialize)]
pub(super) struct UndoBody { revision: String, #[serde(default)] redo: bool }

pub(super) async fn undo(State(state): State<GatewayState>, headers: HeaderMap, Path(file_id): Path<String>, Json(body): Json<UndoBody>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    require_device(&state, &headers, Scope::FilesWrite).await?;
    let (root, path) = locate(&state, &file_id).await?;
    work(&state, move || {
        let done = history::undo(&path, &body.revision, body.redo).map_err(refused)?;
        let model = Docx::open(&path).and_then(|mut docx| docx.model()).map_err(refused)?;
        let mut out = for_phone(&path, &root, &model);
        out["undone"] = json!(done.label);
        Ok(Json(out))
    }).await
}

fn label(kind: &str) -> &'static str {
    match kind {
        "accept" | "accept_all" => "modification acceptée",
        "reject" | "reject_all" => "modification refusée",
        "replace_range" => "texte corrigé",
        "comment_range" => "commentaire",
        "reply" => "réponse",
        "resolve" => "commentaire résolu",
        "delete_comment" => "commentaire supprimé",
        _ => "commentaire corrigé",
    }
}

/// Le document tel que l'iPhone le lit : le texte, ses suivis et ses
/// commentaires. La mise en page de Word ne sert pas sur un petit écran.
fn for_phone(path: &std::path::Path, root: &std::path::Path, model: &DocModel) -> Value {
    let agents = marks::list(path, model).unwrap_or_default();
    let voices = marks::comments(path, model).unwrap_or_default();
    let changes: Vec<Value> = model.changes.iter().map(|change| {
        let mut row = json!(change);
        if let Some(agent) = agents.get(&change.id) { row["agent"] = json!(agent); }
        row
    }).collect();
    let comments: Vec<Value> = model.comments.iter().map(|comment| {
        let mut row = json!(comment);
        if let Some(agent) = voices.get(&comment.id) { row["agent"] = json!(agent); }
        row
    }).collect();
    json!({
        "revision": model.revision,
        // Le nom qui signe ici : l'iPhone écrit « Toi » à sa place.
        "me": marks::signer(path, root, model),
        "paragraphs": model.paragraphs.iter().map(paragraph).collect::<Vec<_>>(),
        "tables": model.tables.iter().map(|table| json!({
            "caption": table.caption,
            "rows": table.rows.iter().map(|row| json!({"header": row.header, "rev": row.rev, "cells": row.cells})).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "notes": model.notes.iter().map(|note| json!({"id": note.id, "kind": note.kind, "number": note.number,
            "paragraphs": note.paragraphs.iter().map(paragraph).collect::<Vec<_>>()})).collect::<Vec<_>>(),
        "changes": changes, "comments": comments,
        "canUndo": history::status(path, &model.revision).can_undo,
    })
}

fn paragraph(para: &atelier_docx::model::Para) -> Value {
    json!({
        "id": para.id, "heading": para.heading, "align": para.align, "cell": para.cell,
        "label": para.num.as_ref().map(|num| num.label.as_str()), "level": para.num.as_ref().map(|num| num.level),
        "legend": para.legend.is_some(), "markChange": para.mark_change, "deleted": para.no_read, "toc": para.toc.is_some(),
        "segments": para.segments.iter().map(segment).collect::<Vec<_>>(),
    })
}

/// Seulement ce qui change la lecture : police, taille et crénage restent au Mac.
fn segment(segment: &atelier_docx::model::Segment) -> Value {
    let mut full = json!(segment);
    if let Some(row) = full.as_object_mut() {
        for key in ["font", "size", "kern", "liga", "spacing", "editable", "whole", "ptab", "float", "shape", "refers", "no_original"] { row.remove(key); }
        if row.get("kind") == Some(&json!("text")) { row.remove("kind"); }
    }
    full
}

/// Documents où des modifications proposées par un agent attendent qu'on les
/// relise. Celles d'un relecteur humain n'y sont pas : elles se comptent par
/// centaines et se traitent au Mac.
pub(super) async fn reviews(State(state): State<GatewayState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    require_device(&state, &headers, Scope::FilesRead).await?;
    state.refresh_catalog().await?;
    let roots: Vec<(String, std::path::PathBuf)> = state.inner.lock().await.projects.list().into_iter()
        .filter_map(|project| Some((project.project_id.clone(), project.root.canonicalize().ok()?))).collect();
    let cache = state.reviews.clone();
    let found = work(&state, move || {
        let mut seen = std::collections::HashMap::new();
        let mut found = Vec::new();
        for path in marks::documents() {
            let Some((project, relative)) = roots.iter().filter_map(|(id, root)| Some((id, path.strip_prefix(root).ok()?)))
                .min_by_key(|(_, relative)| relative.components().count()) else { continue };
            let Some(state) = marks::revision(&path) else { continue };
            let known = cache.lock().unwrap_or_else(|error| error.into_inner()).get(&path).filter(|(revision, _)| *revision == state).map(|(_, waiting)| waiting.clone());
            let waiting = known.unwrap_or_else(|| waiting(&path));
            if let Some(waiting) = &waiting {
                found.push((project.clone(), relative.to_string_lossy().into_owned(), waiting.clone()));
            }
            seen.insert(path, (state, waiting));
        }
        *cache.lock().unwrap_or_else(|error| error.into_inner()) = seen;
        Ok(found)
    }).await?;
    let mut projects = state.inner.lock().await;
    let reviews: Vec<Value> = found.into_iter().filter_map(|(project, relative, waiting)| {
        let file = projects.projects.register_file(&project, &relative).ok()?;
        Some(json!({"fileId": file, "projectId": project, "name": std::path::Path::new(&relative).file_name()?.to_string_lossy(),
            "count": waiting.count, "agent": waiting.agent, "at": waiting.at}))
    }).collect();
    Ok(Json(json!({"reviews": reviews})))
}

#[derive(Clone)]
pub(crate) struct Waiting { count: usize, agent: String, at: String }

fn waiting(path: &std::path::Path) -> Option<Waiting> {
    let model = Docx::open(path).and_then(|mut docx| docx.model()).ok()?;
    let agents = marks::list(path, &model).ok()?;
    // Un geste se décide d'un coup, même en plusieurs suivis.
    let mine: Vec<_> = model.changes.iter().filter(|change| agents.contains_key(&change.id)).collect();
    let gestures: std::collections::BTreeSet<u32> = mine.iter().map(|change| change.group.unwrap_or(change.id)).collect();
    let last = mine.iter().max_by(|a, b| a.date.cmp(&b.date))?;
    Some(Waiting { count: gestures.len(), agent: agents[&last.id].clone(), at: last.date.clone() })
}
