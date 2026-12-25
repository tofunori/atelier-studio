//! Port des parties de `sidecar/zotero_passages.mjs` propres au binaire
//! `atelier-zotero-passages` (module frère de `kb_cli.mjs`, hors périmètre
//! strict du store KB — voir `plans/065-inventaire-kb.md` §0) : garde
//! anti-traversée du stockage Zotero, recherche dans un PDF et lien profond
//! de citation. Le choix des PDF vit dans `library.rs`, l'extraction dans
//! `pdf.rs`, celle des passages dans `citable.rs` et `search.rs`.

use crate::citable;
use crate::pdf::extract_pdf_pages;
use crate::search::Passage;
use std::path::{Path, PathBuf};

/// Textes extraits des PDF de Zotero, à part de ceux de la base de
/// connaissances.
pub fn default_cache_dir() -> PathBuf {
    atelier_integrations::app_dir().join("zotero-passages")
}

pub fn default_storage_root() -> PathBuf {
    atelier_integrations::Integrations::load().zotero_dir().join("storage")
}

/// Miroir de `resolveZoteroPdf` : le PDF doit exister et vivre SOUS
/// `storage_root` (garde anti-traversée), extension `.pdf`.
pub fn resolve_zotero_pdf(pdf_path: &str, storage_root: &Path) -> Result<PathBuf, String> {
    if pdf_path.is_empty() || !Path::new(pdf_path).exists() {
        return Err("PDF Zotero introuvable".to_string());
    }
    let root = std::fs::canonicalize(storage_root).map_err(|_| "PDF hors du stockage Zotero".to_string())?;
    let actual = std::fs::canonicalize(pdf_path).map_err(|_| "PDF Zotero introuvable".to_string())?;
    let rel = actual.strip_prefix(&root).map_err(|_| "PDF hors du stockage Zotero".to_string())?;
    if rel.as_os_str().is_empty() {
        return Err("PDF hors du stockage Zotero".to_string());
    }
    if !actual.to_string_lossy().to_lowercase().ends_with(".pdf") {
        return Err("Le fichier Zotero doit être un PDF".to_string());
    }
    Ok(actual)
}

/// Miroir de `passageLink` — encodage `application/x-www-form-urlencoded`
/// (même famille que `URLSearchParams.toString()` côté Node).
pub fn passage_link(zotero_key: &str, pdf_key: &str, pdf_file: &str, page: u32, quote: &str) -> String {
    let quote_capped: String = quote.chars().take(900).collect();
    let mut ser = url::form_urlencoded::Serializer::new(String::new());
    ser.append_pair("key", zotero_key);
    ser.append_pair("pdfKey", pdf_key);
    ser.append_pair("file", pdf_file);
    // 0 : page inconnue ; le lecteur retrouve le passage par ses mots.
    if page > 0 {
        ser.append_pair("page", &page.to_string());
    }
    ser.append_pair("quote", &quote_capped);
    format!("#atelier-zotero-passage?{}", ser.finish())
}

pub struct PdfSearchResult {
    pub pdf: PathBuf,
    pub cached: bool,
    pub passages: Vec<Passage>,
}

/// Recherche mono-PDF (`search --pdf …`) : le PDF doit être rangé par Zotero.
pub fn search_pdf(pdf_path: &str, query: &str, limit: usize, cache_dir: &Path, storage_root: &Path) -> Result<PdfSearchResult, String> {
    let resolved = resolve_zotero_pdf(pdf_path, storage_root)?;
    let extracted = extract_pdf_pages(&resolved, cache_dir)?;
    let passages = citable::passages(&extracted.pages, query, limit);
    Ok(PdfSearchResult { pdf: resolved, cached: extracted.cached, passages })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn resolve_zotero_pdf_rejette_hors_stockage_et_extension() {
        let root = tempdir().unwrap();
        let storage = root.path().join("storage");
        std::fs::create_dir_all(&storage).unwrap();
        let inside = storage.join("ABCD1234").join("doc.pdf");
        std::fs::create_dir_all(inside.parent().unwrap()).unwrap();
        std::fs::write(&inside, b"%PDF-1.4").unwrap();
        let outside = root.path().join("outside.pdf");
        std::fs::write(&outside, b"%PDF-1.4").unwrap();
        let not_pdf = storage.join("ABCD1234").join("notes.txt");
        std::fs::write(&not_pdf, b"x").unwrap();

        assert!(resolve_zotero_pdf(&inside.to_string_lossy(), &storage).is_ok());
        assert!(resolve_zotero_pdf(&outside.to_string_lossy(), &storage).is_err());
        assert!(resolve_zotero_pdf(&not_pdf.to_string_lossy(), &storage).is_err());
        assert!(resolve_zotero_pdf("/chemin/inexistant.pdf", &storage).is_err());
    }

    #[test]
    fn passage_link_encode_comme_urlsearchparams() {
        let link = passage_link("ITEM1", "PDFKEY2", "article & notes.pdf", 3, "une citation avec espaces & « guillemets »");
        assert!(link.starts_with("#atelier-zotero-passage?"));
        assert!(link.contains("key=ITEM1"));
        assert!(link.contains("pdfKey=PDFKEY2"));
        // espace -> '+' (form-urlencoded, comme URLSearchParams), '&' encodé.
        assert!(link.contains("file=article+%26+notes.pdf"));
        assert!(link.contains("page=3"));
    }
}
