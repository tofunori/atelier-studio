//! Une seule recherche pour le téléphone : ce qui s'est dit dans les chats et
//! les fichiers de tous les projets. Les articles ont la leur
//! (`library_routes`), qui lit l'index de la bibliothèque.
//!
//! Mêmes règles de mots que la bibliothèque (`atelier_zotero::mots`) : accents
//! et casse sans effet, début de mot accepté, extrait autour du mot trouvé.
use super::*;
use crate::path_policy::ProjectEntry;
use atelier_zotero::mots::{chercher, extrait, plier, Morceaux, Requete};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// La réponse part avant : ce qui n'a pas été lu est annoncé par `partial`.
const PATIENCE: Duration = Duration::from_millis(2_500);
const CHATS: usize = 20;
const FILES: usize = 30;
/// Événements relus dans un chat, du plus récent au plus ancien.
const EVENTS: usize = 2_000;
/// La liste des fichiers resservie aux lettres suivantes de la même saisie.
const FRESH: Duration = Duration::from_secs(60);
const MAX_DOCUMENT: u64 = 8 * 1024 * 1024;

/// Un fichier de la galerie, tel que `scan_gallery` le décrit.
pub(crate) struct ProjectFile { project: Arc<ProjectEntry>, rel: String, item: Value }

/// Fichiers de tous les projets, et le texte de ceux qui se lisent.
#[derive(Default)]
pub(crate) struct SearchCache {
    files: Option<(Instant, Arc<Vec<ProjectFile>>)>,
    texts: HashMap<std::path::PathBuf, (String, Arc<str>)>,
}

#[derive(Deserialize)]
pub(super) struct SearchQuery { q: String }

fn found_in(text: &str, query: &Requete) -> Option<Morceaux> {
    chercher(text, query, None).meilleur.map(|place| extrait(text, &place))
}

/// Le dernier message d'un chat qui porte les mots.
fn in_chat(journal: &atelier_store::HarnessJournal, id: &str, query: &Requete, deadline: Instant) -> Option<(Morceaux, Option<i64>)> {
    journal.newest_first(id).take(EVENTS).take_while(|_| Instant::now() < deadline)
        .filter(|event| matches!(event["kind"].as_str(), Some("user" | "text")))
        .find_map(|event| {
            let parts = found_in(event["text"].as_str()?, query)?;
            Some((parts, event["ts"].as_i64().or_else(|| event.pointer("/meta/ts").and_then(Value::as_i64))))
        })
}

fn text_of(path: &std::path::Path, ext: &str) -> Option<String> {
    match ext {
        "docx" => {
            let model = atelier_docx::Docx::open(path).and_then(|mut docx| docx.model()).ok()?;
            Some(model.paragraphs.iter().map(|p| p.text.as_str()).collect::<Vec<_>>().join("\n"))
        }
        _ => std::fs::read_to_string(path).ok(),
    }
}

fn read_text(cache: &Mutex<SearchCache>, file: &ProjectFile) -> Option<Arc<str>> {
    let ext = file.item["ext"].as_str()?;
    if !["docx", "tex", "md", "txt"].contains(&ext) || file.item["size"].as_u64()? > MAX_DOCUMENT { return None; }
    let path = crate::path_policy::resolve_under_root(&file.project.root, &file.rel).ok()?;
    let tag = file.item["etag"].as_str()?.to_string();
    let known = || cache.lock().unwrap_or_else(|error| error.into_inner());
    if let Some((seen, text)) = known().texts.get(&path) {
        if *seen == tag { return Some(text.clone()); }
    }
    let text: Arc<str> = text_of(&path, ext)?.into();
    known().texts.insert(path, (tag, text.clone()));
    Some(text)
}

/// Les fichiers de tous les projets, sans les copies de sauvegarde, les plus
/// récents d'abord.
fn listing(cache: &Mutex<SearchCache>, projects: &[ProjectEntry]) -> Arc<Vec<ProjectFile>> {
    let known = || cache.lock().unwrap_or_else(|error| error.into_inner());
    if let Some((read, files)) = &known().files {
        if read.elapsed() < FRESH { return files.clone(); }
    }
    let mut files: Vec<ProjectFile> = projects.iter().flat_map(|project| {
        let shared = Arc::new(project.clone());
        scan_gallery(project.clone()).into_iter().filter(|item| item["archive"] != true)
            .map(move |mut item| ProjectFile {
                project: shared.clone(),
                rel: item.as_object_mut().and_then(|item| item.remove("_relative")).and_then(|rel| rel.as_str().map(str::to_string)).unwrap_or_default(),
                item,
            })
    }).collect();
    files.sort_by_key(|file| std::cmp::Reverse(file.item["modifiedAt"].as_u64()));
    let files = Arc::new(files);
    let mut cache = known();
    // Ce qui n'existe plus ne reste pas en mémoire.
    cache.texts.retain(|path, _| path.is_file());
    cache.files = Some((Instant::now(), files.clone()));
    files
}

/// Les noms d'abord, puis ce qui est écrit dans les documents.
fn files(cache: &Mutex<SearchCache>, projects: &[ProjectEntry], typed: &str, query: &Requete, deadline: Instant) -> Vec<Value> {
    let typed = plier(typed.trim());
    let all = listing(cache, projects);
    let named = |file: &ProjectFile| {
        let name = file.item["name"].as_str().unwrap_or_default();
        plier(name).contains(&typed) || chercher(name, query, None).nombre > 0
    };
    let shown = |file: &ProjectFile, parts: Option<Morceaux>| {
        let mut item = file.item.clone();
        item["projectId"] = json!(file.project.project_id);
        item["_relative"] = json!(file.rel);
        if let Some(parts) = parts { item["parts"] = json!(parts); }
        item
    };
    let mut found: Vec<Value> = all.iter().filter(|file| named(file)).map(|file| shown(file, None)).collect();
    found.extend(all.iter().take_while(|_| Instant::now() < deadline).filter(|file| !named(file)).filter_map(|file| {
        let text = read_text(cache, file)?;
        Some(shown(file, Some(found_in(&text, query)?)))
    }));
    found
}

pub(super) async fn search(State(state): State<GatewayState>, headers: HeaderMap, Query(query): Query<SearchQuery>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    require_device(&state, &headers, Scope::ChatRead).await?;
    require_device(&state, &headers, Scope::FilesRead).await?;
    if query.q.chars().count() > 200 { return Err(ApiError::bad_request("query_too_long", "Recherche trop longue.")); }
    let words = Requete::lire(&query.q);
    if words.vide() { return Ok(Json(json!({"chats": [], "chatsTotal": 0, "files": [], "filesTotal": 0, "partial": false}))); }
    state.refresh_catalog().await?;
    let permit = state.scans.clone().try_acquire_owned().map_err(|_| ApiError::rate_limited())?;
    let (threads, journal, projects) = {
        let g = state.inner.lock().await;
        (g.threads.snapshot(), g.journal.clone(), g.projects.list())
    };
    let cache = state.search.clone();
    let (mut chats, mut files, partial) = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let deadline = Instant::now() + PATIENCE;
        // Les deux lectures ne s'attendent pas : un gros projet ne prive pas des chats.
        let (chats, files) = std::thread::scope(|scope| {
            let chats = scope.spawn(|| chats(&threads, &journal, &words, deadline));
            let files = files(&cache, &projects, &query.q, &words, deadline);
            (chats.join().unwrap_or_default(), files)
        });
        (chats, files, Instant::now() >= deadline)
    }).await.map_err(|_| ApiError::bad_request("search_interrupted", "Recherche interrompue"))?;
    let (chats_total, files_total) = (chats.len(), files.len());
    chats.truncate(CHATS);
    files.truncate(FILES);
    let mut g = state.inner.lock().await;
    for item in &mut files {
        let rel = item.as_object_mut().and_then(|item| item.remove("_relative"));
        let project = item["projectId"].as_str().unwrap_or_default().to_string();
        g.projects.register_file(&project, rel.as_ref().and_then(Value::as_str).unwrap_or_default())?;
    }
    Ok(Json(json!({"chats": chats, "chatsTotal": chats_total, "files": files, "filesTotal": files_total, "partial": partial})))
}

/// `threads` : le plus récemment touché d'abord.
fn chats(threads: &[atelier_store::Thread], journal: &atelier_store::HarnessJournal, query: &Requete, deadline: Instant) -> Vec<Value> {
    threads.iter().take_while(|_| Instant::now() < deadline)
        .filter_map(|thread| {
            let (parts, at) = in_chat(journal, &thread.id, query, deadline)?;
            Some(json!({"id": thread.id, "parts": parts, "at": at}))
        }).collect()
}
