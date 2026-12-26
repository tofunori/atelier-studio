//! Bibliothèque Zotero pour les pages de la galerie : citations du Word, liens
//! « Ouvrir dans Zotero », PDF. La lecture elle-même est dans `atelier_zotero`.

use atelier_zotero::{Biblio, Erreur, Notice, ancien};
use axum::{
    Json,
    extract::Query,
    http::{HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

/// Dossiers de Zotero et d'Atelier, tels que réglés.
pub(crate) fn biblio() -> Biblio {
    Biblio::reglee(&atelier_integrations::app_dir())
}

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".into()))
}

/// `ATELIER_ZOTERO_DIR` (fixtures de test), puis réglage Atelier, puis
/// dossier personnalisé choisi dans Zotero, sinon `~/Zotero`.
fn zotero_dir() -> PathBuf {
    atelier_integrations::Integrations::load().zotero_dir()
}

/// Cache du mode Lecture des PDF de Zotero (`reflow.rs`).
pub(crate) fn zotero_cache_dir() -> PathBuf {
    if cfg!(target_os = "macos") {
        home()
            .join("Library")
            .join("Application Support")
            .join("cmux-gallery")
    } else {
        home().join(".local").join("share").join("cmux-gallery")
    }
}

fn json_error(status: StatusCode, message: impl Into<String>) -> axum::response::Response {
    (status, Json(json!({"error": message.into()}))).into_response()
}

/// Notices CSL des clés citées (`G/KEY` pour une bibliothèque de groupe) :
/// `clé → (itemID, URI, itemData)`, pour `atelier_docx::cite::fill`.
pub(crate) fn notices(keys: &[String]) -> Result<HashMap<String, (i64, String, Value)>, String> {
    if keys.is_empty() {
        return Ok(Default::default());
    }
    let connection = biblio().connexion().map_err(|e| e.to_string())?;
    Ok(atelier_cite::by_key(&connection, keys)?.into_iter().map(|(k, c)| (k, (c.id, c.uri, c.data))).collect())
}

/// Styles CSL installés dans Zotero.
pub(crate) fn cite_styles() -> Vec<atelier_cite::Style> {
    atelier_cite::styles(&zotero_dir())
}

/// Lien `zotero://select/…` de la fiche qui porte ce DOI (sinon ce titre),
/// pour « Ouvrir dans Zotero » depuis la vérification des références.
pub(crate) fn item_link(biblio: &Biblio, doi: Option<&str>, title: Option<&str>) -> Result<Option<String>, String> {
    let cat = biblio.catalogue().map_err(|e| e.to_string())?;
    // Rangé aussi dans un groupe, l'article s'ouvre d'abord dans la mienne.
    let premiere = |va: &dyn Fn(&&Notice) -> bool| cat.notices.iter().filter(va).min_by_key(|n| n.bibliotheque != cat.mienne());
    let par_doi = doi.map(crate::bib::clean_doi).filter(|doi| !doi.is_empty());
    let par_titre = title.map(crate::bib::norm).filter(|title| !title.is_empty());
    let trouvee = par_doi
        .and_then(|doi| premiere(&|n| crate::bib::clean_doi(&n.doi).eq_ignore_ascii_case(&doi)))
        .or_else(|| par_titre.and_then(|titre| premiere(&|n| crate::bib::norm(n.titre()) == titre)));
    Ok(trouvee.map(|n| ancien::lien(&cat, n)))
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/// Rend `{<champ>: [...]}` ; sans Zotero, une liste vide qui dit pourquoi.
async fn repondre(champ: &'static str, lire: impl FnOnce(&Biblio) -> Result<Vec<Value>, Erreur> + Send + 'static) -> Response {
    let seul = |v: Value| serde_json::Map::from_iter([(champ.to_owned(), v)]);
    match tokio::task::spawn_blocking(move || lire(&biblio())).await {
        Ok(Ok(liste)) => Json(seul(json!(liste))).into_response(),
        Ok(Err(e @ Erreur::Introuvable)) => {
            let mut v = seul(json!([]));
            v.insert("error".into(), json!(e.to_string()));
            Json(v).into_response()
        }
        Ok(Err(e)) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

#[derive(Deserialize, Default)]
pub struct ItemsQuery {
    q: Option<String>,
    collection: Option<String>,
    compact: Option<String>,
    exclude: Option<String>,
}

/// Les huit propositions du sélecteur : filtrer avant de limiter et ne
/// charger ni PDF, ni résumés, ni favoris pour des champs jamais affichés.
fn suggestions(biblio: &Biblio, question: &str, collection: Option<i64>, exclude: &str) -> Result<Vec<Value>, Erreur> {
    let excluded: std::collections::HashSet<_> = exclude.split(',').map(str::trim).collect();
    let catalogue = biblio.catalogue()?;
    Ok(ancien::notices(&catalogue, question).into_iter()
        .filter(|n| collection.is_none_or(|c| n.collections.contains(&c)))
        .filter(|n| !excluded.contains(n.cle.as_str()))
        .take(8)
        .map(|n| json!({
            "key": n.cle,
            "creators": n.auteurs.join(", "),
            "year": n.annee,
            "title": if n.titre().is_empty() { "(sans titre)" } else { n.titre() },
            "publication": n.source(),
        }))
        .collect())
}

/// Sélecteur de citations du Word : l'ancienne forme, plus `citeKey` et `fav`.
pub async fn zotero_items(Query(query): Query<ItemsQuery>) -> Response {
    repondre("items", move |biblio| {
        // Une collection qui n'est pas un nombre n'existe pas.
        let collection = query.collection.as_deref().filter(|c| !c.is_empty()).map(|c| c.parse().unwrap_or(-1));
        let question = query.q.as_deref().unwrap_or("");
        if query.compact.as_deref() == Some("1") {
            return suggestions(biblio, question, collection, query.exclude.as_deref().unwrap_or(""));
        }
        let items = ancien::chercher(biblio, question, collection, None, 400)?;
        let favoris = biblio.marques().favoris.clone();
        Ok(items
            .iter()
            .map(|i| {
                let mut v = json!(i);
                v["citeKey"] = json!(i.cite_key());
                v["fav"] = json!(favoris.contains(&i.key));
                v
            })
            .collect())
    })
    .await
}

pub async fn zotero_collections() -> Response {
    repondre("collections", |biblio| Ok(ancien::collections(&*biblio.catalogue()?))).await
}

/// GET /zotero/<KEY>/<file>.pdf — only meaningful in studio; always registered.
/// PDF de la base de connaissances (plan 052) : sert le fichier pointé par
/// le REGISTRE (`knowledge.json`) — jamais un chemin de la requête, aucune
/// traversée possible. Miroir de la route Node (boards.mjs).
pub async fn kb_pdf(
    method: Method,
    headers: HeaderMap,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> impl IntoResponse {
    if id.len() != 8 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return json_error(StatusCode::NOT_FOUND, "not found");
    }
    let app_dir = std::env::var("ATELIER_APP_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| {
            let sub = if cfg!(target_os = "macos") {
                "Library/Application Support/atelier-studio"
            } else {
                ".local/share/atelier-studio"
            };
            home().join(sub)
        });
    let Ok(raw) = fs::read_to_string(app_dir.join("knowledge/knowledge.json")) else {
        return json_error(StatusCode::NOT_FOUND, "not found");
    };
    let Ok(registry) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return json_error(StatusCode::NOT_FOUND, "not found");
    };
    let Some(source) = registry
        .get("sources")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .find(|s| s.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
        })
    else {
        return json_error(StatusCode::NOT_FOUND, "not found");
    };
    let kind = source.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let Some(origin) = source.get("origin").and_then(|v| v.as_str()) else {
        return json_error(StatusCode::NOT_FOUND, "not found");
    };
    if !(kind == "pdf" || kind == "zotero") || !origin.to_ascii_lowercase().ends_with(".pdf") {
        return json_error(StatusCode::NOT_FOUND, "not found");
    }
    crate::ranged::serve_file_ranged(Path::new(origin), "application/pdf", &method, &headers).await
}

/// Chemin réel d'un PDF servi sous `zotero/<clé>/<fichier>` — mêmes gardes
/// que `zotero_pdf` (clé de 8 alphanumériques, .pdf, pas de séparateur, chemin
/// canonique confiné au stockage Zotero). `None` si ce n'est pas une réf
/// Zotero valide : l'appelant retombe alors sur la résolution projet.
pub fn zotero_pdf_path(rel: &str) -> Option<std::path::PathBuf> {
    let rest = rel.strip_prefix("zotero/")?;
    let (key, fname) = rest.split_once('/')?;
    if key.len() != 8 || !key.chars().all(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    if !fname.to_ascii_lowercase().ends_with(".pdf") || fname.contains('/') || fname.contains('\\')
    {
        return None;
    }
    let zroot = fs::canonicalize(zotero_dir().join("storage")).ok()?;
    let rp = fs::canonicalize(zroot.join(key).join(fname)).ok()?;
    if !rp.starts_with(&zroot) || !rp.is_file() {
        return None;
    }
    Some(rp)
}

pub async fn zotero_pdf(
    method: Method,
    headers: HeaderMap,
    axum::extract::Path((key, fname)): axum::extract::Path<(String, String)>,
) -> impl IntoResponse {
    if key.len() != 8 || !key.chars().all(|c| c.is_ascii_alphanumeric()) {
        return json_error(StatusCode::NOT_FOUND, "not found");
    }
    if !fname.to_ascii_lowercase().ends_with(".pdf") || fname.contains('/') || fname.contains('\\')
    {
        return json_error(StatusCode::NOT_FOUND, "not found");
    }
    let zroot = match fs::canonicalize(zotero_dir().join("storage")) {
        Ok(p) => p,
        Err(_) => return json_error(StatusCode::NOT_FOUND, "not found"),
    };
    let candidate = zroot.join(&key).join(&fname);
    let Ok(rp) = fs::canonicalize(&candidate) else {
        return json_error(StatusCode::NOT_FOUND, "not found");
    };
    if !rp.starts_with(&zroot) || !rp.is_file() {
        return json_error(StatusCode::NOT_FOUND, "not found");
    }
    crate::ranged::serve_file_ranged(&rp, "application/pdf", &method, &headers).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn huit_suggestions_compactes_apres_exclusions() {
        let dir = tempfile::tempdir().unwrap();
        let base = atelier_zotero::essai::bibliotheque(&dir.path().join("Zotero"));
        for i in 0..10 {
            base.notice_de(1, "journalArticle", &format!("CITE{i:04}"), &[("title", "Sérac")]);
        }
        let b = Biblio::new(&base.dossier, &dir.path().join("app"));
        let full = ancien::chercher(&b, "Sérac", None, None, 400).unwrap();
        let exclude = format!("{}, {}", full[0].key, full[1].key);
        let short = suggestions(&b, "Sérac", None, &exclude).unwrap();
        assert_eq!(short.len(), 8);
        for (s, i) in short.iter().zip(&full[2..]) {
            assert_eq!(*s, json!({"key":i.key, "title":i.title, "creators":i.creators,
                "year":i.year, "publication":i.publication}));
        }
        assert!(suggestions(&b, "Sérac", Some(-1), "").unwrap().is_empty());
    }

    #[test]
    fn lien_par_doi_puis_par_titre_dans_la_bonne_bibliotheque() {
        let dir = tempfile::tempdir().unwrap();
        let base = atelier_zotero::essai::bibliotheque(&dir.path().join("Zotero"));
        let b = Biblio::new(&base.dossier, &dir.path().join("app"));
        let lien = |doi, titre| item_link(&b, doi, titre).unwrap();
        assert_eq!(lien(Some("https://doi.org/10.5555/REGEL.2022"), None).unwrap(), "zotero://select/library/items/REGEL022");
        assert_eq!(lien(Some("10.5555/inconnu"), Some("Refreezing, copie du labo")).unwrap(), "zotero://select/groups/5550001/items/REGEL022");
        assert_eq!(lien(None, Some("Notice jetée")), None);
        assert_eq!(lien(Some(""), Some("")), None);
        // Copié dans un groupe plus tard, l'article s'ouvre toujours chez moi.
        base.notice_de(2, "journalArticle", "COPIE001", &[("title", "Copie tardive"), ("DOI", "10.5555/regel.2022")]);
        assert_eq!(lien(Some("10.5555/regel.2022"), None).unwrap(), "zotero://select/library/items/REGEL022");
    }

    #[test]
    fn zotero_pdf_path_rejette_ce_qui_nest_pas_une_ref_zotero_valide() {
        // pas le préfixe : la résolution projet doit reprendre la main
        assert!(zotero_pdf_path("era5_pipeline/toposcale.py").is_none());
        assert!(zotero_pdf_path("").is_none());
        // clé mal formée (longueur, caractères)
        assert!(zotero_pdf_path("zotero/ABC/x.pdf").is_none());
        assert!(zotero_pdf_path("zotero/ABCD12-4/x.pdf").is_none());
        // pas un PDF, ou séparateur dans le nom (tentative d'évasion)
        assert!(zotero_pdf_path("zotero/ABCD1234/notes.txt").is_none());
        assert!(zotero_pdf_path("zotero/ABCD1234/../../secret.pdf").is_none());
    }
}

/// Files selected for a durable review, resolved by opaque draft ID only.
pub async fn ragdoc_draft_asset(
    method: Method, headers: HeaderMap,
    axum::extract::Path((id, asset)): axum::extract::Path<(String, String)>,
) -> impl IntoResponse {
    let app_dir = std::env::var("ATELIER_APP_DIR").map(PathBuf::from)
        .unwrap_or_else(|_| {
            let sub = if cfg!(target_os = "macos") {
                "Library/Application Support/atelier-studio"
            } else {
                ".local/share/atelier-studio"
            };
            home().join(sub)
        });
    let Some((path, mime)) = ragdoc_asset_path(&app_dir.join("knowledge/article-drafts"), &id, &asset) else {
        return json_error(StatusCode::NOT_FOUND, "not found");
    };
    crate::ranged::serve_file_ranged(&path, mime, &method, &headers).await
}

fn ragdoc_asset_path(folder: &Path, id: &str, asset: &str) -> Option<(PathBuf, &'static str)> {
    if id.len()!=12 || !id.bytes().all(|c|c.is_ascii_hexdigit()) {return None;}
    if asset=="original.pdf" {
        let path = folder.join(format!("{id}.pdf")).canonicalize().ok()?;
        if path.parent()? != folder.canonicalize().ok()? || !path.is_file() {return None;}
        return Some((path, "application/pdf"));
    }
    if Path::new(asset).is_absolute() || asset.split('/').any(|s|s==".." || s.is_empty()) || asset.contains('\\') {return None;}
    let root = folder.join(format!("{id}.artifacts")).canonicalize().ok()?;
    let path = root.join(asset).canonicalize().ok()?;
    if !path.starts_with(&root) || !path.is_file() {return None;}
    let mime = match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png"=>"image/png", "jpg"|"jpeg"=>"image/jpeg", "webp"=>"image/webp", _=>return None,
    };
    Some((path,mime))
}

#[cfg(test)]
mod ragdoc_preview_tests {
    use super::*;
    #[test]
    fn preview_paths_are_confined_and_types_are_allowlisted() {
        let dir=tempfile::tempdir().unwrap();let id="aabbccddeeff";
        let bundle=dir.path().join(format!("{id}.artifacts"));fs::create_dir_all(&bundle).unwrap();
        fs::write(bundle.join("figure.png"),b"png").unwrap();fs::write(bundle.join("evil.svg"),b"svg").unwrap();
        assert!(ragdoc_asset_path(dir.path(),id,"figure.png").is_some());
        for asset in ["../outside.png","/tmp/a.png","evil.svg"] {assert!(ragdoc_asset_path(dir.path(),id,asset).is_none());}
        assert!(ragdoc_asset_path(dir.path(),"../bad","figure.png").is_none());
        #[cfg(unix)] {
            let outside=tempfile::NamedTempFile::new().unwrap();std::os::unix::fs::symlink(outside.path(),bundle.join("escape.png")).unwrap();
            assert!(ragdoc_asset_path(dir.path(),id,"escape.png").is_none());
        }
    }
}
