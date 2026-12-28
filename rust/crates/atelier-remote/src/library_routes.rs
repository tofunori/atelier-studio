//! Chercher dans la bibliothèque, et retrouver ses surlignés d'un article à
//! l'autre. Mêmes lecteurs que la bibliothèque du Mac (`atelier-zotero`).
use super::*;
use atelier_zotero::{annots, cherche, Biblio};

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
