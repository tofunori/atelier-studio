//! The history of a project's figures, served to the viewer. The store itself
//! is `atelier_core::figure_history`, shared with the phone's gateway.
use crate::{AppState, request_allowed};
pub(crate) use atelier_core::figure_history::database;
use atelier_core::{
    figure_history::{Result, capture_catalog, history},
    safe_project_path,
};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;
use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

#[derive(Deserialize)]
pub struct FigureQuery {
    path: Option<String>,
    version: Option<i64>,
    hash: Option<String>,
}

#[derive(Deserialize)]
pub struct HistoryBody {
    paths: Vec<String>,
}

static CATALOG_RUNNING: AtomicBool = AtomicBool::new(false);

/// Runs [`capture_catalog`] off the request path; overlapping runs collapse.
pub(crate) fn capture_catalog_in_background(root: PathBuf) {
    if CATALOG_RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    tokio::task::spawn_blocking(move || {
        if let Err(error) = capture_catalog(&root) {
            eprintln!("[figure-history] {error}");
        }
        CATALOG_RUNNING.store(false, Ordering::Release);
    });
}

pub async fn figure_history(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<HistoryBody>,
) -> Response {
    if !request_allowed(&headers, &state) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match tokio::task::spawn_blocking(move || history(&state.root, &body.paths)).await {
        Ok(Ok(value)) => ([("Cache-Control", "no-store")], Json(value)).into_response(),
        _ => (StatusCode::CONFLICT, Json(json!({"error":"Historique indisponible : image en cours d’écriture, non prise en charge ou stockage inaccessible."}))).into_response(),
    }
}

pub async fn image(State(state): State<AppState>, Query(query): Query<FigureQuery>) -> Response {
    let result = tokio::task::spawn_blocking(move || -> Result<(String, Vec<u8>)> {
        let db = database(&state.root)?;
        if let Some(hash) = query
            .hash
            .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Ok(db.query_row(
                "SELECT mime, image FROM figure_versions WHERE hash=?1 LIMIT 1",
                [hash],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?);
        }
        let path = safe_project_path(&state.root, query.path.as_deref().unwrap_or(""))?;
        Ok(db.query_row(
            "SELECT mime, image FROM figure_versions WHERE path=?1 AND version=?2",
            params![path.to_string_lossy(), query.version.unwrap_or(0)],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    })
    .await;
    match result {
        Ok(Ok((mime, bytes))) => (
            [
                ("Content-Type", mime),
                (
                    "Cache-Control",
                    "private, max-age=31536000, immutable".into(),
                ),
                ("X-Content-Type-Options", "nosniff".into()),
            ],
            bytes,
        )
            .into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}
