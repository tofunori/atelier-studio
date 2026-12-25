//! Zotero pour l'app : les anciens lecteurs au-dessus d'`atelier_zotero`, et
//! l'ajout de PDF par le connecteur de Zotero.

use atelier_zotero::{ancien, marques, Biblio};
use md5::{Digest, Md5};
use rusqlite::Connection;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;
use uuid::Uuid;

pub use atelier_zotero::ZoteroItem;

/// Dossier de données Zotero : `ATELIER_ZOTERO_DIR`, réglage Atelier, dossier
/// personnalisé choisi dans Zotero (prefs.js), sinon `~/Zotero`.
pub fn zotero_dir() -> PathBuf {
    atelier_integrations::Integrations::load().zotero_dir()
}

pub fn available() -> bool {
    zotero_dir().join("zotero.sqlite").is_file()
}

fn biblio(app_dir: &Path) -> Biblio {
    Biblio::reglee(app_dir)
}

/// Notices CSL des clés à citer dans un .docx (`G/KEY` pour un groupe) :
/// `clé → (itemID, URI, itemData)`, pour `atelier_docx::cite::fill`.
pub fn notices(app_dir: &Path, keys: &[String]) -> Result<HashMap<String, (i64, String, serde_json::Value)>, String> {
    if keys.is_empty() {
        return Ok(HashMap::new());
    }
    let conn = biblio(app_dir).connexion().map_err(|e| e.to_string())?;
    Ok(atelier_cite::by_key(&conn, keys)?.into_iter().map(|(k, c)| (k, (c.id, c.uri, c.data))).collect())
}

/// Styles CSL installés dans Zotero (`<dossier Zotero>/styles`).
pub fn cite_styles() -> Vec<atelier_cite::Style> {
    atelier_cite::styles(&zotero_dir())
}

/// Notices qui portent tous les mots de `query`, la dernière modifiée d'abord.
pub fn search(app_dir: &Path, query: &str, collection_id: Option<i64>, tag: Option<&str>, limit: usize) -> Result<Vec<serde_json::Value>, String> {
    let items = ancien::chercher(&biblio(app_dir), query, collection_id, tag, limit).map_err(|e| e.to_string())?;
    items.iter().map(|i| serde_json::to_value(i).map_err(|e| e.to_string())).collect()
}

/// Notice Zotero d'un PDF de `storage/` (`storage/<clé>/<fichier>.pdf`) :
/// la carte « article » d'une pièce jointe du chat montre son titre, sa revue
/// et son année au lieu du nom brut du fichier. `None` hors de `storage/`,
/// sans Zotero, ou si la pièce jointe n'a pas de parent vivant.
pub fn item_for_pdf_path(app_dir: &Path, pdf: &Path) -> Option<ZoteroItem> {
    let biblio = biblio(app_dir);
    let (key, file) = storage_parts(biblio.zotero(), pdf)?;
    let cat = biblio.catalogue().ok()?;
    let (notice, _) = cat.pieces(&key).find(|(_, p)| p.fichier == file)?;
    Some(ZoteroItem::de(&biblio, notice))
}

/// `(<clé>, <fichier>)` d'un chemin `<zotero>/storage/<clé>/<fichier>`.
fn storage_parts(zotero: &Path, pdf: &Path) -> Option<(String, String)> {
    let rel = pdf.strip_prefix(zotero.join("storage")).ok()?;
    let mut parts = rel.components();
    let key = parts.next()?.as_os_str().to_str()?.to_string();
    let file = parts.next()?.as_os_str().to_str()?.to_string();
    (parts.next().is_none() && marques::cle_valide(&key)).then_some((key, file))
}

pub fn collections(app_dir: &Path) -> Result<Vec<serde_json::Value>, String> {
    Ok(ancien::collections(&*biblio(app_dir).catalogue().map_err(|e| e.to_string())?))
}

pub fn pdf_absolute_path(pdf_key: &str, pdf_file: &str) -> Option<PathBuf> {
    if !marques::cle_valide(pdf_key) {
        return None;
    }
    let clean = pdf_file.replace(['/', '\\'], "");
    if !clean.to_lowercase().ends_with(".pdf") {
        return None;
    }
    let p = zotero_dir().join("storage").join(pdf_key).join(&clean);
    p.is_file().then_some(p)
}

/// Toggles a favorite. Favoriting (`on: true`) requires `key` to resolve to
/// a real, non-deleted Zotero item — this is what lets the front cancel an
/// optimistic toggle when the write fails (Zotero closed, base locked,
/// unknown item). Un-favoriting always succeeds locally: removing a stale
/// reference (e.g. to an item since deleted in Zotero) must not fail.
pub fn toggle_fav(app_dir: &Path, key: &str, on: bool) -> Result<bool, String> {
    if key.trim().is_empty() {
        return Err("clé manquante".into());
    }
    if on && biblio(app_dir).catalogue().map_err(|e| e.to_string())?.par_cle(key).next().is_none() {
        return Err("item-introuvable".into());
    }
    marques::etoiler(app_dir, &[key.to_string()], on)?;
    Ok(on)
}

pub fn load_favs(app_dir: &Path) -> HashSet<String> {
    marques::liste(&app_dir.join(marques::FAVORIS)).unwrap_or_default().into_iter().collect()
}

const MAX_PDF_BYTES: u64 = 200 * 1024 * 1024;
const ZOTERO_CONNECTOR_URL: &str = "http://127.0.0.1:23119/connector/saveStandaloneAttachment";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroAddResult {
    pub name: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(rename = "match", skip_serializing_if = "Option::is_none")]
    pub match_title: Option<String>,
}

impl ZoteroAddResult {
    fn failed(name: String, error: impl Into<String>) -> Self {
        Self {
            name,
            ok: false,
            status: None,
            error: Some(error.into()),
            match_title: None,
        }
    }
}

fn md5_hex(bytes: &[u8]) -> String {
    let mut hash = Md5::new();
    hash.update(bytes);
    hex::encode(hash.finalize())
}

fn find_duplicate_in_connection(
    conn: &Connection,
    storage_root: &Path,
    md5: &str,
    filename: &str,
) -> Result<Option<String>, String> {
    let mut stmt = conn
        .prepare(
            r#"
            SELECT ia.path, ia.storageHash, ai.key AS attKey,
              COALESCE((SELECT v.value FROM itemData d
                 JOIN fields f ON f.fieldID = d.fieldID AND f.fieldName = 'title'
                 JOIN itemDataValues v ON v.valueID = d.valueID
               WHERE d.itemID = ia.parentItemID), ia.path) AS parentTitle
            FROM itemAttachments ia
            JOIN items ai ON ai.itemID = ia.itemID
            WHERE ia.contentType = 'application/pdf' AND ia.path LIKE 'storage:%'
              AND ai.itemID NOT IN (SELECT itemID FROM deletedItems)
              AND COALESCE(ia.parentItemID, 0) NOT IN (SELECT itemID FROM deletedItems)
            "#,
        )
        .map_err(|e| e.to_string())?;
    let base = filename.to_ascii_lowercase();
    let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let path: String = row.get(0).map_err(|e| e.to_string())?;
        let storage_hash: Option<String> = row.get(1).map_err(|e| e.to_string())?;
        let attachment_key: String = row.get(2).map_err(|e| e.to_string())?;
        let parent_title: String = row.get(3).map_err(|e| e.to_string())?;
        let stored_filename = path.strip_prefix("storage:").unwrap_or(&path);

        if storage_hash
            .as_deref()
            .is_some_and(|hash| hash.eq_ignore_ascii_case(md5))
        {
            return Ok(Some(parent_title));
        }
        if stored_filename.to_ascii_lowercase() == base {
            return Ok(Some(parent_title));
        }
        if storage_hash.is_none() {
            let stored = storage_root.join(&attachment_key).join(stored_filename);
            if let Ok(bytes) = std::fs::read(stored) {
                if md5_hex(&bytes) == md5 {
                    return Ok(Some(parent_title));
                }
            }
        }
    }
    Ok(None)
}

fn find_duplicate(app_dir: &Path, md5: &str, filename: &str) -> Result<Option<String>, String> {
    let conn = biblio(app_dir).connexion().map_err(|e| e.to_string())?;
    find_duplicate_in_connection(&conn, &zotero_dir().join("storage"), md5, filename)
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("document.pdf")
        .to_string()
}

fn ascii_json_header(value: &serde_json::Value) -> String {
    let json = value.to_string();
    let mut escaped = String::with_capacity(json.len());
    for ch in json.chars() {
        if ch.is_ascii() {
            escaped.push(ch);
            continue;
        }
        let codepoint = ch as u32;
        if codepoint <= 0xffff {
            escaped.push_str(&format!("\\u{codepoint:04x}"));
        } else {
            let scalar = codepoint - 0x1_0000;
            let high = 0xd800 + (scalar >> 10);
            let low = 0xdc00 + (scalar & 0x3ff);
            escaped.push_str(&format!("\\u{high:04x}\\u{low:04x}"));
        }
    }
    escaped
}

async fn add_pdfs_with_connector(
    app_dir: &Path,
    paths: Vec<String>,
    connector_url: &str,
    check_duplicates: bool,
) -> Vec<ZoteroAddResult> {
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            return paths
                .into_iter()
                .map(|path| {
                    ZoteroAddResult::failed(display_name(Path::new(&path)), error.to_string())
                })
                .collect();
        }
    };
    let mut results = Vec::with_capacity(paths.len());

    for raw_path in paths {
        let selected_path = PathBuf::from(&raw_path);
        let name = display_name(&selected_path);
        if selected_path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_none_or(|ext| !ext.eq_ignore_ascii_case("pdf"))
        {
            results.push(ZoteroAddResult::failed(name, "invalid-pdf"));
            continue;
        }
        let path = match tokio::fs::canonicalize(&selected_path).await {
            Ok(path) => path,
            Err(_) => {
                results.push(ZoteroAddResult::failed(name, "invalid-path"));
                continue;
            }
        };
        let metadata = match tokio::fs::metadata(&path).await {
            Ok(metadata) if metadata.is_file() && metadata.len() <= MAX_PDF_BYTES => metadata,
            Ok(metadata) if metadata.len() > MAX_PDF_BYTES => {
                results.push(ZoteroAddResult::failed(name, "pdf-too-large"));
                continue;
            }
            _ => {
                results.push(ZoteroAddResult::failed(name, "invalid-path"));
                continue;
            }
        };
        let _ = metadata;
        let bytes = match tokio::fs::read(&path).await {
            Ok(bytes) => bytes,
            Err(_) => {
                results.push(ZoteroAddResult::failed(name, "invalid-path"));
                continue;
            }
        };
        let header_len = bytes.len().min(1024);
        if bytes.is_empty() || !bytes[..header_len].windows(5).any(|part| part == b"%PDF-") {
            results.push(ZoteroAddResult::failed(name, "invalid-pdf"));
            continue;
        }

        if check_duplicates {
            let app_dir = app_dir.to_path_buf();
            let hash = md5_hex(&bytes);
            let duplicate_name = name.clone();
            let duplicate = tokio::task::spawn_blocking(move || {
                find_duplicate(&app_dir, &hash, &duplicate_name)
            })
            .await
            .unwrap_or_else(|error| Err(error.to_string()));
            match duplicate {
                Ok(Some(match_title)) => {
                    results.push(ZoteroAddResult {
                        name,
                        ok: false,
                        status: None,
                        error: Some("duplicate".into()),
                        match_title: Some(match_title),
                    });
                    continue;
                }
                Ok(None) => {}
                Err(error) => {
                    results.push(ZoteroAddResult::failed(name, error));
                    continue;
                }
            }
        }

        let file_url = reqwest::Url::from_file_path(&path)
            .map(|url| url.to_string())
            .unwrap_or_else(|_| format!("file://{}", path.display()));
        let metadata = serde_json::json!({
            "url": file_url,
            "title": name,
            "sessionID": Uuid::new_v4().simple().to_string()[..8].to_string(),
        });
        match client
            .post(connector_url)
            .header("Content-Type", "application/pdf")
            .header("X-Metadata", ascii_json_header(&metadata))
            .body(bytes)
            .send()
            .await
        {
            Ok(response) => {
                let status = response.status().as_u16();
                results.push(ZoteroAddResult {
                    name,
                    ok: status == 201,
                    status: Some(status),
                    error: (status != 201).then(|| "connector-error".into()),
                    match_title: None,
                });
            }
            Err(error) => {
                let kind = if error.is_connect() {
                    "zotero-off".to_string()
                } else if error.is_timeout() {
                    "zotero-timeout".to_string()
                } else {
                    error.to_string()
                };
                results.push(ZoteroAddResult::failed(name, kind));
            }
        }
    }
    results
}

/// Add local PDFs through Zotero's connector API while keeping direct database
/// access read-only. Results preserve input order and report failures per file.
pub async fn add_pdfs(app_dir: &Path, paths: Vec<String>) -> Vec<ZoteroAddResult> {
    add_pdfs_with_connector(app_dir, paths, ZOTERO_CONNECTOR_URL, true).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpSocket};

    fn write_pdf(path: &Path, label: &str) {
        std::fs::write(
            path,
            format!("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Label ({label}) >>\nendobj\n%%EOF\n"),
        )
        .unwrap();
    }

    async fn connector(expected_requests: usize) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            for _ in 0..expected_requests {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                let mut chunk = [0u8; 4096];
                loop {
                    let read = stream.read(&mut chunk).await.unwrap();
                    if read == 0 {
                        break;
                    }
                    request.extend_from_slice(&chunk[..read]);
                    let Some(header_end) = request.windows(4).position(|w| w == b"\r\n\r\n") else {
                        continue;
                    };
                    let headers = String::from_utf8_lossy(&request[..header_end]);
                    let content_length = headers
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .and_then(|value| value.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if request.len() >= header_end + 4 + content_length {
                        break;
                    }
                }
                assert!(String::from_utf8_lossy(&request)
                    .to_ascii_lowercase()
                    .contains("x-metadata:"));
                stream
                    .write_all(
                        b"HTTP/1.1 201 Created\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    )
                    .await
                    .unwrap();
            }
        });
        format!("http://{addr}/connector/saveStandaloneAttachment")
    }

    #[tokio::test]
    async fn add_pdfs_rejects_invalid_paths_and_content() {
        let dir = tempfile::tempdir().unwrap();
        let fake = dir.path().join("fake.pdf");
        std::fs::write(&fake, b"not a pdf").unwrap();
        let results = add_pdfs_with_connector(
            dir.path(),
            vec![
                dir.path().join("missing.pdf").display().to_string(),
                fake.display().to_string(),
                dir.path().join("notes.txt").display().to_string(),
            ],
            "http://127.0.0.1:9/connector/saveStandaloneAttachment",
            false,
        )
        .await;
        assert_eq!(results.len(), 3);
        assert_eq!(results[0].error.as_deref(), Some("invalid-path"));
        assert_eq!(results[1].error.as_deref(), Some("invalid-pdf"));
        assert_eq!(results[2].error.as_deref(), Some("invalid-pdf"));
    }

    #[tokio::test]
    async fn add_pdfs_uploads_multiple_files_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first.pdf");
        let second = dir.path().join("second.pdf");
        write_pdf(&first, "first");
        write_pdf(&second, "second");
        let url = connector(2).await;
        let results = add_pdfs_with_connector(
            dir.path(),
            vec![first.display().to_string(), second.display().to_string()],
            &url,
            false,
        )
        .await;
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].name, "first.pdf");
        assert_eq!(results[1].name, "second.pdf");
        assert!(results
            .iter()
            .all(|result| result.ok && result.status == Some(201)));
    }

    #[tokio::test]
    async fn add_pdfs_reports_zotero_off() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("offline.pdf");
        write_pdf(&pdf, "offline");
        // Un port tenu sans jamais écouter : la connexion est refusée, et aucun
        // essai voisin ne peut le prendre entre-temps (docs/TESTS_INSTABLES.md).
        let closed = TcpSocket::new_v4().unwrap();
        closed.bind("127.0.0.1:0".parse().unwrap()).unwrap();
        let url = format!(
            "http://{}/connector/saveStandaloneAttachment",
            closed.local_addr().unwrap()
        );
        let results =
            add_pdfs_with_connector(dir.path(), vec![pdf.display().to_string()], &url, false).await;
        assert_eq!(results[0].error.as_deref(), Some("zotero-off"));
    }

    #[test]
    fn duplicate_detection_uses_zotero_storage_hash() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE itemAttachments (
              parentItemID INTEGER, contentType TEXT, path TEXT,
              storageHash TEXT, itemID INTEGER
            );
            CREATE TABLE items (itemID INTEGER, key TEXT);
            CREATE TABLE itemData (itemID INTEGER, fieldID INTEGER, valueID INTEGER);
            CREATE TABLE fields (fieldID INTEGER, fieldName TEXT);
            CREATE TABLE itemDataValues (valueID INTEGER, value TEXT);
            CREATE TABLE deletedItems (itemID INTEGER);
            INSERT INTO items VALUES (2, 'ABCDEFGH');
            INSERT INTO itemAttachments VALUES (
              1, 'application/pdf', 'storage:existing.pdf',
              '0123456789abcdef0123456789abcdef', 2
            );
            "#,
        )
        .unwrap();
        let duplicate = find_duplicate_in_connection(
            &conn,
            Path::new("/unused"),
            "0123456789abcdef0123456789abcdef",
            "incoming.pdf",
        )
        .unwrap();
        assert_eq!(duplicate.as_deref(), Some("storage:existing.pdf"));
        // Sa notice est à la corbeille : on peut le remettre.
        conn.execute("INSERT INTO deletedItems VALUES (1)", []).unwrap();
        let duplicate = find_duplicate_in_connection(&conn, Path::new("/unused"), "0123456789abcdef0123456789abcdef", "existing.pdf");
        assert_eq!(duplicate.unwrap(), None);
    }

    #[test]
    fn connector_metadata_header_preserves_unicode_as_ascii_json_escapes() {
        let metadata = serde_json::json!({
            "title": "Étude 🧊.pdf",
            "url": "file:///tmp/%C3%89tude.pdf",
            "sessionID": "12345678",
        });
        let header = ascii_json_header(&metadata);

        assert!(header.is_ascii());
        assert!(header.contains("\\u00c9tude"));
        assert!(header.contains("\\ud83e\\uddca"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&header).unwrap(),
            metadata
        );
    }

    #[test]
    fn storage_parts_only_accepts_storage_key_file() {
        let z = Path::new("/u/Zotero");
        assert_eq!(
            storage_parts(z, Path::new("/u/Zotero/storage/ABCD1234/a b.pdf")),
            Some(("ABCD1234".into(), "a b.pdf".into()))
        );
        assert_eq!(storage_parts(z, Path::new("/u/Downloads/x.pdf")), None);
        assert_eq!(storage_parts(z, Path::new("/u/Zotero/storage/ABCD1234/sub/x.pdf")), None);
        assert_eq!(storage_parts(z, Path::new("/u/Zotero/storage/short/x.pdf")), None);
    }
}
