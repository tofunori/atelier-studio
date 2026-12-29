//! La liste des fichiers d'un projet pour la galerie du téléphone : le dossier
//! est lu une fois, puis la même lecture se donne page par page.
use super::*;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::Write;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Ce que reçoit une app qui ne dit pas combien de fichiers elle veut.
const PAGE: usize = 500;
const LONGEST_PAGE: usize = 5_000;
/// Un téléphone peut demander la suite d'une lecture pendant ce temps.
const KEPT: Duration = Duration::from_secs(600);
/// Moins que le délai du téléphone (20 s) : il sait ainsi ce qui se passe.
const PATIENCE: Duration = Duration::from_secs(15);

/// Un fichier que la galerie montre. Gardé court : un projet peut en avoir des
/// dizaines de milliers.
#[derive(Hash)]
pub(super) struct GalleryFile { pub rel: String, pub size: u64, pub modified: Option<u64> }

impl GalleryFile {
    pub fn name(&self) -> &str { self.rel.rsplit('/').next().unwrap_or_default() }
    pub fn ext(&self) -> String { extension(std::path::Path::new(&self.rel)) }
    pub fn etag(&self) -> String { format!("{:x}-{}", self.size, self.modified.unwrap_or(0)) }
    /// Une copie de sauvegarde, que la galerie du Mac cache aussi.
    pub fn archive(&self) -> bool { atelier_core::gallery_builder::is_archive_rel(&self.rel) }
    /// Same name in several folders (copies under `_archives/`, a submission
    /// folder…): the folder tells the cards apart, and the archive flag lets
    /// the iPhone hide backups as the Mac gallery does.
    pub fn item(&self, project_id: &str) -> Value {
        let ext = self.ext();
        json!({
            "fileId": crate::path_policy::file_id_for(project_id, &self.rel),
            "name": self.name(),
            "folder": self.rel.rsplit_once('/').map_or("", |(folder, _)| folder),
            "archive": self.archive(),
            "size": self.size,
            "kind": gallery_kind(&ext),
            "ext": ext,
            "modifiedAt": self.modified,
            "etag": self.etag(),
        })
    }
}

/// Une lecture d'un projet, les fichiers les plus récents d'abord.
pub(crate) struct GalleryListing { project: String, at: Instant, took: Duration, revision: u64, files: Vec<GalleryFile> }

#[derive(Deserialize, Default)]
pub(super) struct GalleryQuery {
    snapshot: Option<String>,
    #[serde(default)]
    offset: usize,
    limit: Option<usize>,
}

pub(super) async fn gallery_index(
    State(state): State<GatewayState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<GalleryQuery>,
) -> ApiResult<Response> {
    guard_headers(&state, &headers).await?;
    // Une liste compte pour une demande. Ses pages suivantes ont leur propre
    // budget : un projet de 30 000 fichiers ne fait pas refuser le suivant.
    if query.snapshot.is_some() { require_bulk_reader(&state, &headers, Scope::GalleryRead, "pages").await?; }
    else { require_device(&state, &headers, Scope::GalleryRead).await?; }
    let _request_slot = state.read_calls.clone().try_acquire_owned().map_err(|_| ApiError::rate_limited())?;
    let first = query.snapshot.is_none();
    let (snapshot, listing) = if let Some(key) = query.snapshot.clone() {
        let listing = state.inner.lock().await.gallery_snapshots.get(&key).cloned()
            .filter(|listing| listing.project == project_id && listing.at.elapsed() <= KEPT)
            .ok_or_else(|| ApiError::bad_request("gallery_expired", "Actualise la galerie"))?;
        (key, listing)
    } else {
        if query.offset != 0 { return Err(ApiError::bad_request("gallery_cursor", "Instantané de galerie requis")); }
        tokio::time::timeout(PATIENCE, read_project(&state, &project_id)).await.map_err(|_| still_reading())??
    };
    let (project, started) = {
        let g = state.inner.lock().await;
        (g.projects.get(&project_id).cloned().ok_or_else(|| ApiError::not_found("projet inconnu"))?, g.started_at.clone())
    };
    let unread = |_| ApiError::bad_request("gallery_state", "Lecture des favoris impossible");
    let (etag, page) = tokio::task::spawn_blocking(move || -> std::io::Result<_> {
        let marks = Marks::read(&project.root)?;
        // Rien n'a changé depuis la liste que le téléphone a en entier. Une
        // passerelle relancée la redonne : elle ne connaît plus ses fichiers.
        let mut hash = DefaultHasher::new();
        (started, listing.revision, marks.revision).hash(&mut hash);
        let etag = format!("\"g1-{:x}\"", hash.finish());
        if first && if_none_match_fresh(&headers, &etag) { return Ok((etag, None)); }
        let total = listing.files.len();
        let offset = query.offset.min(total);
        let end = (offset + query.limit.unwrap_or(PAGE).clamp(1, LONGEST_PAGE)).min(total);
        let items: Vec<Value> = listing.files[offset..end].iter().map(|file| {
            let mut item = file.item(&project.project_id);
            item["favorite"] = json!(marks.favorites.contains(&file.rel));
            if let Some(status) = marks.statuses.get(&file.rel) { item["status"] = json!(status); }
            if let Some(count) = marks.versions.get(&file.rel) { item["figureVersion"] = json!(count); }
            item
        }).collect();
        let body = json!({"projectId": project.project_id, "count": items.len(), "total": total, "snapshot": snapshot,
            "nextOffset": (end < total).then_some(end), "views": marks.views, "items": items}).to_string().into_bytes();
        let small = zipped(&headers, &body);
        Ok((etag, Some((listing, offset..end, small.is_some(), small.unwrap_or(body)))))
    }).await.map_err(|_| ApiError::bad_request("gallery_state", "Lecture interrompue"))?.map_err(unread)?;

    let answer = Response::builder().header(header::ETAG, etag)
        .header(header::CACHE_CONTROL, "private, no-cache").header(header::VARY, "Accept-Encoding");
    let Some((listing, shown, zipped, body)) = page else {
        return Ok(answer.status(StatusCode::NOT_MODIFIED).body(axum::body::Body::empty()).unwrap());
    };
    let mut g = state.inner.lock().await;
    for file in &listing.files[shown] { g.projects.register_file(&project_id, &file.rel)?; }
    drop(g);
    let answer = answer.header(header::CONTENT_TYPE, "application/json");
    let answer = if zipped { answer.header(header::CONTENT_ENCODING, "gzip") } else { answer };
    Ok(answer.body(axum::body::Body::from(body)).unwrap())
}

/// Une longue liste se répète beaucoup : dix fois moins d'octets sur le réseau
/// d'un téléphone.
pub(super) fn zipped(headers: &HeaderMap, body: &[u8]) -> Option<Vec<u8>> {
    let accepted = headers.get(header::ACCEPT_ENCODING)?.to_str().ok()?;
    if body.len() < 4_096 || !accepted.split(',').any(|coding| coding.trim() == "gzip") { return None; }
    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    gzip.write_all(body).ok()?;
    gzip.finish().ok()
}

fn still_reading() -> ApiError {
    tracing::warn!("galerie : la lecture d'un projet dépasse {} s", PATIENCE.as_secs());
    ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "gallery_reading",
        "Atelier lit encore ce projet. Si ton ordinateur demande l’accès à tes documents, accepte.")
}

/// Ce que l'utilisateur a marqué dans la galerie du projet.
struct Marks {
    favorites: std::collections::BTreeSet<String>,
    statuses: std::collections::BTreeMap<String, String>,
    versions: std::collections::HashMap<String, i64>,
    views: Vec<Value>,
    revision: u64,
}

impl Marks {
    fn read(root: &std::path::Path) -> std::io::Result<Self> {
        use atelier_core::{figure_history, gallery_favorites as kept};
        let state = kept::read(root)?;
        let mut marks = Self { favorites: kept::favorites(&state), statuses: kept::statuses(&state),
            versions: figure_history::counts(root), views: gallery_views(&state), revision: 0 };
        let mut versions: Vec<_> = marks.versions.iter().collect();
        versions.sort_unstable();
        let mut hash = DefaultHasher::new();
        (&marks.favorites, &marks.statuses, versions, json!(marks.views).to_string()).hash(&mut hash);
        marks.revision = hash.finish();
        Ok(marks)
    }
}

/// Lit le projet, ou rejoint la lecture en cours. Elle continue si le téléphone
/// s'en va : celui qui redemande la retrouve, au lieu d'en lancer une autre.
async fn read_project(state: &GatewayState, project_id: &str) -> ApiResult<(String, Arc<GalleryListing>)> {
    let requested = Instant::now();
    let flight = {
        let mut flights = state.gallery_flights.lock().await;
        flights.retain(|_, flight| flight.strong_count() > 0);
        flights.get(project_id).and_then(std::sync::Weak::upgrade).unwrap_or_else(|| {
            let flight = Arc::default();
            flights.insert(project_id.to_string(), Arc::downgrade(&flight));
            flight
        })
    };
    let turn = flight.lock_owned().await;
    let project = {
        let g = state.inner.lock().await;
        // Une longue lecture sert encore un moment à qui l'attendait.
        let recent = g.gallery_snapshots.iter()
            .filter(|(_, listing)| listing.project == project_id
                && (listing.at >= requested || listing.at.elapsed() + Duration::from_secs(1) < listing.took))
            .max_by_key(|(_, listing)| listing.at);
        if let Some((key, listing)) = recent { return Ok((key.clone(), listing.clone())); }
        g.projects.get(project_id).cloned().ok_or_else(|| ApiError::not_found("projet inconnu"))?
    };
    let state = state.clone();
    tokio::spawn(async move {
        let _turn = turn;
        let permit = state.scans.clone().acquire_owned().await.ok()?;
        let listing = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let started = Instant::now();
            let files = scan_gallery(&project);
            let mut hash = DefaultHasher::new();
            files.hash(&mut hash);
            Arc::new(GalleryListing { project: project.project_id, at: Instant::now(), took: started.elapsed(), revision: hash.finish(), files })
        }).await.ok()?;
        let key = uuid::Uuid::new_v4().to_string();
        let kept = &mut state.inner.lock().await.gallery_snapshots;
        kept.retain(|_, listing| listing.at.elapsed() <= KEPT);
        if kept.len() >= 8 {
            if let Some(oldest) = kept.iter().min_by_key(|(_, listing)| listing.at).map(|(key, _)| key.clone()) { kept.remove(&oldest); }
        }
        kept.insert(key.clone(), listing.clone());
        Some((key, listing))
    }).await.ok().flatten().ok_or_else(|| ApiError::bad_request("gallery_scan", "Lecture du projet interrompue"))
}

fn extension(path: &std::path::Path) -> String {
    path.extension().and_then(|ext| ext.to_str()).unwrap_or_default().to_ascii_lowercase()
}

/// Le parcours se fait hors du moteur asynchrone et sans verrou.
pub(super) fn scan_gallery(proj: &crate::path_policy::ProjectEntry) -> Vec<GalleryFile> {
    let mut files = Vec::new();
    let mut pending = vec![proj.root.clone()];
    while let Some(dir) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_symlink() { continue; }
            let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default();
            if kind.is_dir() {
                // Les dossiers cachés, dont `.git` et la corbeille d'Atelier, aussi.
                if !name.starts_with('.') && !matches!(name, "node_modules" | "target" | "venv" | "__pycache__") { pending.push(path); }
                continue;
            }
            if !kind.is_file() || name == ".fig_state.json" || !crate::path_policy::is_allowed_ext(&extension(&path)) { continue; }
            let rel = path.strip_prefix(&proj.root).map(|rel| rel.to_string_lossy().replace('\\', "/")).unwrap_or_default();
            if normalize_relative(&rel).is_err() { continue; }
            let meta = entry.metadata().ok();
            files.push(GalleryFile {
                rel,
                size: meta.as_ref().map_or(0, |meta| meta.len()),
                modified: meta.and_then(|meta| meta.modified().ok())
                    .and_then(|date| date.duration_since(std::time::UNIX_EPOCH).ok()).map(|age| age.as_secs()),
            });
        }
    }
    files.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.name().cmp(b.name())).then_with(|| a.rel.cmp(&b.rel)));
    files
}

/// The views saved in the Mac's gallery: a name and the formats it shows.
/// One that also filters by something the phone does not know is left out,
/// rather than shown with the wrong files.
fn gallery_views(state: &Value) -> Vec<Value> {
    state["filePresets"].as_array().into_iter().flatten().filter_map(|preset| {
        let view = &preset["view"];
        let says = |key: &str| view[key].as_str().unwrap_or_default();
        if !says("collection").is_empty() || !says("query").is_empty() || view["rate"].as_u64().unwrap_or(0) > 0
            || view["archive"] == true || view["hidden"] == true { return None; }
        let status = says("status");
        if !status.is_empty() && !atelier_core::gallery_favorites::STATUSES.contains(&status) { return None; }
        Some(json!({"id": preset["id"].as_str()?, "label": preset["label"].as_str()?, "extensions": preset["extensions"].as_array()?,
            "favorites": view["favorites"] == true, "status": status, "folder": says("folder")}))
    }).take(40).collect()
}

fn gallery_kind(ext: &str) -> &'static str {
    match ext {
        "pdf" => "pdf",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" => "figure",
        "tex" | "bib" | "sty" | "cls" => "latex",
        "docx" => "word",
        "ipynb" => "notebook",
        "md" | "txt" | "csv" | "tsv" | "xlsx" | "xls" | "json" | "yaml" | "yml" | "toml" => "data",
        "rs" | "py" | "r" | "jl" | "ts" | "tsx" | "js" | "jsx" | "css" | "html" | "sh" => "code",
        "mp4" | "m4v" | "mov" => "video",
        _ => "other",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Une lecture qui traîne (dossier lointain, accès à autoriser sur
    /// l'ordinateur) : le téléphone abandonne puis redemande. Il retrouve la
    /// même lecture, et les autres projets ne sont pas refusés.
    #[tokio::test]
    async fn a_reading_left_by_the_phone_serves_the_next_request() {
        let (data, root) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        std::fs::write(root.path().join("these.tex"), b"these").unwrap();
        let state = GatewayState::open(crate::state::GatewayConfig { data_dir: data.path().join("remote"), atelier_dir: data.path().into(), ..Default::default() }).unwrap();
        let id = state.inner.lock().await.projects.register_project(root.path(), None).project_id;
        let busy = state.scans.clone().acquire_many_owned(2).await.unwrap();
        for _ in 0..3 {
            assert!(tokio::time::timeout(Duration::from_millis(30), read_project(&state, &id)).await.is_err(), "elle attend son tour, sans refus");
        }
        let again = tokio::spawn({ let (state, id) = (state.clone(), id.clone()); async move { read_project(&state, &id).await } });
        tokio::time::sleep(Duration::from_millis(30)).await;
        drop(busy);
        let (_, listing) = again.await.unwrap().unwrap();
        assert_eq!(listing.files.iter().map(GalleryFile::name).collect::<Vec<_>>(), ["these.tex"]);
        assert_eq!(state.inner.lock().await.gallery_snapshots.len(), 1, "une seule lecture pour quatre demandes");
    }
}
