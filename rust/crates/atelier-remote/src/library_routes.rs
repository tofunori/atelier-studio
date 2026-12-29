//! La bibliothèque Zotero du Mac : la montrer, y chercher, retrouver ses
//! surlignés d'un article à l'autre, marquer et classer. Mêmes lecteurs que la bibliothèque du Mac (`atelier-zotero`).
use super::*;
use atelier_zotero::copie::hacher;
use atelier_zotero::{ancien, annots, cherche, marques, reponse, Biblio, ZoteroItem};

const RESULTS: usize = 40;
const HIGHLIGHTS: usize = 600;

fn unavailable() -> ApiError {
    ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "zotero_unavailable", "Bibliothèque Zotero indisponible sur le Mac")
}

async fn read<T: Send + 'static>(state: &GatewayState, job: impl FnOnce(Biblio) -> Option<T> + Send + 'static) -> ApiResult<T> {
    let dir = state.inner.lock().await.config.atelier_dir.clone();
    tokio::task::spawn_blocking(move || job(Biblio::reglee(&dir))).await.ok().flatten().ok_or_else(unavailable)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LibraryQuery { collection_id: Option<i64> }

/// La bibliothèque, la dernière notice touchée d'abord. Chaque article dit
/// aussi ses collections, ses étiquettes, s'il est favori ou lu, combien de
/// passages il garde, et la page où il a été laissé (dans Atelier ou dans
/// Zotero). Rien n'a changé depuis l'`ETag` reçu : 304, sans la relire.
pub(super) async fn library(State(state): State<GatewayState>, headers: HeaderMap, Query(query): Query<LibraryQuery>) -> ApiResult<Response> {
    guard_headers(&state, &headers).await?;
    require_device(&state, &headers, Scope::FilesRead).await?;
    let dir = state.inner.lock().await.config.atelier_dir.clone();
    let (etag, body) = read(&state, move |library| {
        // La révision d'abord : un changement pendant la lecture en donnera une autre.
        let revision = library.revision();
        let search = Search::of(&dir).missed;
        let etag = format!("\"2-{revision}-{:x}-{}\"", hacher(&search), query.collection_id.unwrap_or(0));
        if if_none_match_fresh(&headers, &etag) { return Some((etag, None)); }
        let catalogue = library.catalogue().ok()?;
        let marks = library.marques();
        let items: Vec<Value> = ancien::notices(&catalogue, "").into_iter()
            .filter(|item| query.collection_id.is_none_or(|id| item.collections.contains(&id)))
            .filter_map(|item| {
                let mut shown = serde_json::to_value(ZoteroItem::de(&library, item)).ok()?;
                shown["library"] = json!(item.bibliotheque);
                shown["collections"] = json!(item.collections);
                shown["annots"] = json!(annots::compter(item, &marks));
                if marks.favoris.contains(&item.cle) { shown["fav"] = json!(true); }
                if marks.lus.contains(&item.cle) { shown["read"] = json!(true); }
                if let Some(at) = reponse::lecture(&library, item, &marks) { shown["at"] = json!(at); }
                if shown["hasPdf"] == false {
                    if let Some(missing) = reponse::absent(&library, item) { shown["missing"] = json!(missing); }
                    if search.contains(&item.id) { shown["sought"] = json!(true); }
                }
                Some(shown)
            }).collect();
        let mut collections = ancien::collections(&catalogue);
        for shown in &mut collections {
            let Some(collection) = catalogue.collections.iter().find(|c| shown["id"] == c.id) else { continue };
            shown["key"] = json!(collection.cle);
            shown["library"] = json!(collection.bibliotheque);
            if marks.suivies.contains(&format!("{}/{}", collection.bibliotheque, collection.cle)) { shown["followed"] = json!(true); }
        }
        let libraries: Vec<Value> = catalogue.bibliotheques.iter()
            .map(|b| json!({"id": b.id, "name": b.nom, "group": b.groupe.is_some()})).collect();
        let body = json!({"items": items, "collections": collections, "libraries": libraries});
        Some((etag, Some(body.to_string())))
    }).await?;
    let answer = Response::builder().header(header::ETAG, etag).header(header::CACHE_CONTROL, "private, no-cache");
    Ok(match body {
        Some(body) => answer.header(header::CONTENT_TYPE, "application/json").body(axum::body::Body::from(body)),
        None => answer.status(StatusCode::NOT_MODIFIED).body(axum::body::Body::empty()),
    }.unwrap())
}

/// La dernière recherche de PDF, telle que le Mac la garde (`zotero_pdfs`) :
/// si elle court encore, et ce que Zotero a cherché sans le trouver, par
/// `itemID`.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Search { state: String, missed: std::collections::BTreeSet<i64> }
impl Search {
    fn of(dir: &std::path::Path) -> Self {
        std::fs::read(dir.join("zotero-pdfs.json")).ok().and_then(|raw| serde_json::from_slice(&raw).ok()).unwrap_or_default()
    }
}

fn key(value: &str) -> ApiResult<String> {
    if marques::cle_valide(value) { Ok(value.to_owned()) } else { Err(ApiError::bad_request("invalid_key", "Article invalide")) }
}

#[derive(Deserialize)]
pub(super) struct Marking { fav: Option<bool>, read: Option<bool> }

/// L'étoile et « lu » d'un article. Ce sont des marques d'Atelier, pas de
/// Zotero : elles s'écrivent même Atelier ou Zotero fermés, dans les fichiers
/// que lit le Mac, sous leur verrou.
pub(super) async fn mark(State(state): State<GatewayState>, headers: HeaderMap, Path(item): Path<String>, Json(body): Json<Marking>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    require_device(&state, &headers, Scope::FilesWrite).await?;
    let keys = [key(&item)?];
    if body.fav.is_none() && body.read.is_none() { return Err(ApiError::bad_request("missing_field", "Rien à changer")); }
    let dir = state.inner.lock().await.config.atelier_dir.clone();
    tokio::task::spawn_blocking(move || {
        if let Some(on) = body.fav { marques::etoiler(&dir, &keys, on)?; }
        if let Some(on) = body.read { marques::marquer_lus(&dir, &keys, on)?; }
        Ok::<_, String>(())
    }).await.map_err(|error| error.to_string()).and_then(|done| done)
        .map_err(|_| ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "mark_failed", "Le Mac n’a pas pu garder ce changement"))?;
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
pub(super) struct Filing { library: i64, item: String, collection: Option<String>, on: Option<bool>, create: Option<String>, parent: Option<String> }

/// Ranger un article dans une collection, l'en retirer, ou lui en créer une.
/// C'est Zotero qui l'écrit, par l'extension d'Atelier : le moteur du Mac le
/// lui demande, comme pour la bibliothèque du Mac.
pub(super) async fn file(State(state): State<GatewayState>, headers: HeaderMap, Json(body): Json<Filing>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    let device = require_device(&state, &headers, Scope::FilesWrite).await?;
    let mut ask = json!({"type": "zoteroFile", "library": body.library, "item": key(&body.item)?});
    match (body.collection, body.create) {
        (Some(collection), None) => {
            ask["collection"] = json!(key(&collection)?);
            ask["on"] = json!(body.on.unwrap_or(true));
        }
        (None, Some(name)) if !name.trim().is_empty() => {
            ask["create"] = json!(name.trim());
            if let Some(parent) = body.parent { ask["parent"] = json!(key(&parent)?); }
        }
        _ => return Err(ApiError::bad_request("missing_field", "Choisis une collection")),
    }
    zotero(&state, &device.device_id, ask).await.map(Json)
}

/// Demander à Zotero de chercher le PDF d'un article. Il cherche ensuite de
/// lui-même : la bibliothèque dit `hasPdf`, ou `sought`, quand il a fini.
pub(super) async fn find(State(state): State<GatewayState>, headers: HeaderMap, Path(item): Path<String>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    let device = require_device(&state, &headers, Scope::FilesWrite).await?;
    let item = key(&item)?;
    // Une recherche à la fois : celle-ci arrêterait celle que le Mac a lancée.
    if Search::of(&state.inner.lock().await.config.atelier_dir).state == "running" {
        return Err(ApiError::new(StatusCode::CONFLICT, "already_finding", "Zotero cherche déjà d’autres PDF. Réessaie quand il aura fini."));
    }
    let id = read(&state, move |library| Some(library.catalogue().ok()?.par_cle(&item).next().map(|notice| notice.id))).await?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "article_not_found", "Cet article n’est plus dans Zotero"))?;
    zotero(&state, &device.device_id, json!({"type": "zoteroPdfs", "ids": [id], "place": "all"})).await.map(Json)
}

/// Ce que Zotero refuse, dit avec ce qu'il faut faire. `code` reste celui du
/// Mac : le téléphone sait si réessayer sert à quelque chose.
async fn zotero(state: &GatewayState, device: &str, mut ask: Value) -> ApiResult<Value> {
    let kind = ask["type"].clone();
    let request_id = uuid::Uuid::new_v4().to_string();
    ask["requestId"] = json!(request_id);
    let offline = || ApiError::new(StatusCode::BAD_GATEWAY, "offline", "Atelier n’est pas ouvert sur le Mac");
    let _slot = state.read_calls.clone().try_acquire_owned().map_err(|_| ApiError::rate_limited())?;
    // Le moteur attend Zotero douze secondes au plus, et dit alors pourquoi.
    let answer = tokio::time::timeout(std::time::Duration::from_secs(20), async {
        let mut socket = read_socket(state, &format!("{device}-zotero-{request_id}"), None).await.map_err(|_| offline())?;
        socket.send(Message::Text(ask.to_string().into())).await.map_err(|_| offline())?;
        while let Some(Ok(frame)) = socket.next().await {
            let Message::Text(text) = frame else { continue };
            let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
            if value["type"] == kind && value["requestId"] == request_id { return Ok(value); }
        }
        Err(offline())
    }).await.map_err(|_| offline())??;
    if answer["ok"] == true {
        return Ok(json!({"ok": true, "collection": answer["collection"]}));
    }
    let (code, words) = match answer["error"].as_str().unwrap_or("failed") {
        "zotero-off" => ("zotero_off", "Ouvre Zotero sur le Mac, puis réessaie."),
        "extension" => ("zotero_extension", "Sur le Mac, installe l’extension d’Atelier dans Zotero : la bibliothèque la propose quand tu classes un article."),
        "timeout" => ("zotero_timeout", "Zotero met trop de temps à répondre. Réessaie."),
        "read-only" => ("zotero_read_only", "Ce groupe est en lecture seule."),
        "missing" => ("zotero_missing", "Cet article ou cette collection n’est plus dans Zotero."),
        "rien-a-chercher" => ("nothing_to_find", "Cet article a déjà son PDF."),
        _ => ("zotero_failed", "Zotero a refusé ce changement."),
    };
    Err(ApiError::new(StatusCode::CONFLICT, code, words))
}

#[derive(Deserialize)]
pub(super) struct SearchQuery { q: String }

/// Mots trouvés dans le texte des PDF et dans les annotations. Les titres se
/// cherchent sur le téléphone, qui a déjà la bibliothèque.
pub(super) async fn search(State(state): State<GatewayState>, headers: HeaderMap, Query(query): Query<SearchQuery>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    require_device(&state, &headers, Scope::FilesRead).await?;
    if query.q.chars().count() > 200 { return Err(ApiError::bad_request("query_too_long", "Recherche trop longue.")); }
    read(&state, move |library| {
        let found = cherche::trouver(&library, &query.q, RESULTS).ok()?;
        let catalogue = library.catalogue().ok()?;
        let key = |id: i64| catalogue.notices.iter().find(|item| item.id == id).map(|item| item.cle.clone());
        Some(json!({
            "text": found.text.iter().filter_map(|hit| Some(json!({"key": key(hit.id)?, "count": hit.count, "parts": hit.parts, "quote": hit.quote}))).collect::<Vec<_>>(),
            "textTotal": found.text_total,
            "annotations": found.annotations.iter().filter_map(|hit| Some(json!({"key": key(hit.id)?, "count": hit.count,
                "hits": hit.hits.iter().map(|touch| json!({"page": touch.page, "color": touch.color, "note": touch.note, "parts": touch.parts})).collect::<Vec<_>>()}))).collect::<Vec<_>>(),
            "annotationsTotal": found.annotations_total,
        }))
    }).await.map(Json)
}

/// Tous les surlignés, article par article, le dernier touché d'abord.
pub(super) async fn highlights(State(state): State<GatewayState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    require_device(&state, &headers, Scope::FilesRead).await?;
    read(&state, |library| {
        let catalogue = library.catalogue().ok()?;
        let marks = library.marques();
        let mut items: Vec<_> = catalogue.notices.iter()
            .map(|item| (item, item.pdfs().flat_map(|pdf| annots::d_un_pdf(pdf, &marks)).collect::<Vec<_>>()))
            .filter(|(_, found)| !found.is_empty()).collect();
        items.sort_by(|(a, _), (b, _)| b.modif.cmp(&a.modif).then(b.id.cmp(&a.id)));
        let total: usize = items.iter().map(|(_, found)| found.len()).sum();
        let mut room = HIGHLIGHTS;
        let mut shown = Vec::new();
        for (item, mut found) in items {
            if room == 0 { break; }
            found.truncate(room);
            room -= found.len();
            shown.push(json!({"key": item.cle, "annotations": found}));
        }
        Some(json!({"items": shown, "total": total}))
    }).await.map(Json)
}
