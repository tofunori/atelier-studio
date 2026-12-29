//! Les longues réponses que le téléphone redemande : compressées, et pas
//! renvoyées quand rien n'a changé.
use super::*;
use sha2::{Digest, Sha256};

/// Une réponse JSON, compressée si le téléphone sait la lire.
pub(super) async fn long(headers: &HeaderMap, value: Value) -> ApiResult<Response> { send(headers, value, false).await }

/// La même, marquée par son contenu : 304 quand le téléphone l'a déjà. Pour ce
/// qui est redemandé toutes les quelques secondes.
pub(super) async fn marked(headers: &HeaderMap, value: Value) -> ApiResult<Response> { send(headers, value, true).await }

/// Écrire et compresser un long chat prend des millisecondes : à l'écart de ce
/// qui répond aux autres demandes.
async fn send(headers: &HeaderMap, value: Value, marked: bool) -> ApiResult<Response> {
    let headers = headers.clone();
    tokio::task::spawn_blocking(move || {
        let body = value.to_string();
        let etag = marked.then(|| format!("\"{:x}\"", Sha256::digest(&body)));
        if etag.as_deref().is_some_and(|etag| if_none_match_fresh(&headers, etag)) { return json(&headers, etag, None); }
        json(&headers, etag, Some(body))
    }).await.map_err(|_| ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "reply_failed", "Le Mac n’a pas pu préparer sa réponse"))
}

/// Sans corps, rien n'a changé depuis `etag`.
pub(super) fn json(headers: &HeaderMap, etag: Option<String>, body: Option<String>) -> Response {
    let mut answer = Response::builder().header(header::CACHE_CONTROL, "private, no-cache").header(header::VARY, "Accept-Encoding");
    if let Some(etag) = etag { answer = answer.header(header::ETAG, etag); }
    let Some(body) = body else {
        return answer.status(StatusCode::NOT_MODIFIED).body(axum::body::Body::empty()).unwrap();
    };
    answer = answer.header(header::CONTENT_TYPE, "application/json");
    match gallery_routes::zipped(headers, body.as_bytes()) {
        Some(small) => answer.header(header::CONTENT_ENCODING, "gzip").body(axum::body::Body::from(small)),
        None => answer.body(axum::body::Body::from(body)),
    }.unwrap()
}
