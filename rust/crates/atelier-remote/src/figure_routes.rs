//! Une figure sur l'iPhone : ses versions, ce qui avait été demandé sur
//! chacune, le script qui l'a faite, et le retour à une version précédente.
//! L'historique est celui de la visionneuse du Mac (`atelier_core::figure_history`).
use super::*;
use atelier_core::figure_history as store;

/// Fichier de la galerie du Mac : au-delà, on ne cherche pas le script.
const MAX_CATALOG: u64 = 32 * 1024 * 1024;

async fn locate(state: &GatewayState, file_id: &str) -> ApiResult<(crate::path_policy::ProjectEntry, String)> {
    let (project, relative) = state.inner.lock().await.projects.file_identity(file_id)?;
    crate::path_policy::resolve_under_root(&project.root, &relative)?;
    Ok((project, relative))
}

async fn work<T: Send + 'static>(state: &GatewayState, job: impl FnOnce() -> ApiResult<T> + Send + 'static) -> ApiResult<T> {
    let permit = state.file_calls.clone().try_acquire_owned().map_err(|_| ApiError::rate_limited())?;
    tokio::task::spawn_blocking(move || { let _permit = permit; job() }).await
        .map_err(|_| ApiError::bad_request("figure_interrupted", "Lecture de la figure interrompue"))?
}

/// Le script d'une figure, tel que la galerie du Mac le connaît : déclaré par
/// celui qui a fait la figure, sinon seul script du même nom.
fn script(root: &std::path::Path, relative: &str) -> Option<String> {
    let path = root.join("figures_data.json");
    if std::fs::metadata(&path).ok()?.len() > MAX_CATALOG { return None; }
    let catalog: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let row = catalog["files"].as_array()?.iter().find(|row| row["rel"] == relative)?;
    let script = normalize_relative(row.pointer("/provenance/generator")?.as_str()?).ok()?;
    crate::path_policy::resolve_under_root(root, &script).ok()?.is_file().then_some(script)
}

fn describe(project: &crate::path_policy::ProjectEntry, relative: &str) -> Value {
    // Un format sans historique (PDF, SVG) n'a que sa version actuelle.
    let history = store::history(&project.root, &[relative.to_string()]).unwrap_or_default();
    let versions: Vec<Value> = history["versions"].as_array().into_iter().flatten().map(|version| json!({
        "version": version["version"], "hash": version["hash"], "created": version["created"],
        "notes": version["notes"].as_array().into_iter().flatten()
            .filter(|note| note["status"] != "draft")
            .filter_map(|note| note["text"].as_str().filter(|text| !text.trim().is_empty())).collect::<Vec<_>>(),
    })).collect();
    json!({"versions": versions, "current": history["copies"][0]["version"], "script": script(&project.root, relative)})
}

/// Le script devient un fichier que le téléphone peut ouvrir.
async fn answer(state: &GatewayState, project: &crate::path_policy::ProjectEntry, mut found: Value) -> ApiResult<Json<Value>> {
    if let Some(relative) = found["script"].as_str().map(str::to_string) {
        let id = state.inner.lock().await.projects.register_file(&project.project_id, &relative)?;
        found["script"] = json!({"fileId": id, "name": relative.rsplit('/').next()});
    }
    Ok(Json(found))
}

pub(super) async fn read(State(state): State<GatewayState>, headers: HeaderMap, Path(file_id): Path<String>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    require_device(&state, &headers, Scope::FilesRead).await?;
    let (project, relative) = locate(&state, &file_id).await?;
    let entry = project.clone();
    let found = work(&state, move || Ok(describe(&entry, &relative))).await?;
    answer(&state, &project, found).await
}

pub(super) async fn version(State(state): State<GatewayState>, headers: HeaderMap, Path((file_id, hash)): Path<(String, String)>) -> ApiResult<Response> {
    guard_headers(&state, &headers).await?;
    require_device(&state, &headers, Scope::FilesRead).await?;
    let (project, _) = locate(&state, &file_id).await?;
    let (mime, bytes) = work(&state, move || store::version_bytes(&project.root, &hash)
        .map_err(|_| ApiError::not_found("version introuvable"))).await?;
    Response::builder().header(header::CONTENT_TYPE, mime).header(header::CACHE_CONTROL, "private, max-age=31536000, immutable")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff").body(axum::body::Body::from(bytes))
        .map_err(|_| ApiError::not_found("version introuvable"))
}

#[derive(Deserialize)]
pub(super) struct RestoreBody { hash: String }

/// Revenir à une version : une étape de plus, rien n'est perdu.
pub(super) async fn restore(State(state): State<GatewayState>, headers: HeaderMap, Path(file_id): Path<String>, Json(body): Json<RestoreBody>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    let device = require_device(&state, &headers, Scope::FilesWrite).await?;
    require_send_budget(&state, &device.device_id).await?;
    let (project, relative) = locate(&state, &file_id).await?;
    let entry = project.clone();
    let found = work(&state, move || {
        store::restore(&entry.root, &relative, &body.hash).map_err(|_| ApiError::new(StatusCode::CONFLICT, "figure_changed",
            "La figure est en train de changer sur le Mac, ou cette version n’existe plus. Réessaie dans un instant."))?;
        Ok(describe(&entry, &relative))
    }).await?;
    answer(&state, &project, found).await
}

#[derive(Deserialize)]
struct Remark {
    text: String,
    x: f64,
    y: f64,
    #[serde(default)]
    w: f64,
    #[serde(default)]
    h: f64,
}

#[derive(Deserialize)]
pub(super) struct NotesBody { hash: String, notes: Vec<Remark> }

/// Ce qui vient d'être demandé depuis l'iPhone reste avec la version, comme
/// les notes de la visionneuse du Mac.
pub(super) async fn notes(State(state): State<GatewayState>, headers: HeaderMap, Path(file_id): Path<String>, Json(body): Json<NotesBody>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    let device = require_device(&state, &headers, Scope::FilesWrite).await?;
    require_send_budget(&state, &device.device_id).await?;
    if body.notes.len() > 100 { return Err(ApiError::bad_request("too_many_notes", "Trop de remarques à la fois.")); }
    let (project, relative) = locate(&state, &file_id).await?;
    let entry = project.clone();
    let found = work(&state, move || {
        let marks: Vec<_> = body.notes.into_iter().map(|note| store::SentMark { text: note.text, x: note.x, y: note.y, w: note.w, h: note.h }).collect();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
        store::add_sent_notes(&entry.root, &body.hash, &marks, now).map_err(|_| ApiError::not_found("version introuvable"))?;
        Ok(describe(&entry, &relative))
    }).await?;
    answer(&state, &project, found).await
}
