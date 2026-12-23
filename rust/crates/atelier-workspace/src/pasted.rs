//! Pasted images — Node index.mjs paste dir.

use base64::Engine;
use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};

fn paste_dir(app_dir: &Path) -> PathBuf {
    app_dir.join("pasted")
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastedFile {
    pub name: String,
    pub size: u64,
    pub mtime: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
}

pub fn save_image(app_dir: &Path, ext: &str, base64: &str) -> Result<PathBuf, String> {
    // Le type annoncé devient l'extension du fichier : un mot, jamais un chemin.
    let ext = match ext {
        "jpeg" => "jpg",
        "svg+xml" => "svg",
        ext if !ext.is_empty() && ext.chars().all(|c| c.is_ascii_alphanumeric()) => ext,
        _ => return Err("type d'image inconnu".into()),
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64.trim())
        .map_err(|e| format!("base64: {e}"))?;
    let dir = paste_dir(app_dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Deux images collées ensemble arrivent dans la même milliseconde : la
    // seconde prend un numéro au lieu d'écraser la première.
    let stamp = now_ms();
    let mut n = 1;
    loop {
        let name = if n == 1 { format!("coller-{stamp}.{ext}") } else { format!("coller-{stamp}-{n}.{ext}") };
        let path = dir.join(name);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                file.write_all(&bytes).map_err(|e| e.to_string())?;
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => n += 1,
            Err(e) => return Err(e.to_string()),
        }
    }
}

pub fn list_pasted(app_dir: &Path) -> Vec<PastedFile> {
    let dir = paste_dir(app_dir);
    let Ok(rd) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut entries: Vec<_> = rd
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            Some((e.file_name().to_string_lossy().into_owned(), meta))
        })
        .collect();
    entries.sort_by(|a, b| b.1.modified().ok().cmp(&a.1.modified().ok()));
    entries.truncate(48);
    let mut out = Vec::new();
    for (name, meta) in entries {
        let ext = name.rsplit('.').next().unwrap_or("").to_lowercase();
        let size = meta.len();
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or(0.0);
        let mut data_url = None;
        if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp") && size <= 4_000_000 {
            if let Ok(bytes) = std::fs::read(dir.join(&name)) {
                let mime = if ext == "jpg" { "jpeg" } else { &ext };
                let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
                data_url = Some(format!("data:image/{mime};base64,{b64}"));
            }
        }
        out.push(PastedFile {
            name,
            size,
            mtime,
            data_url,
        });
    }
    out
}

pub fn clear_pasted(app_dir: &Path) -> usize {
    let dir = paste_dir(app_dir);
    let Ok(rd) = std::fs::read_dir(&dir) else {
        return 0;
    };
    let mut n = 0;
    for e in rd.flatten() {
        if std::fs::remove_file(e.path()).is_ok() {
            n += 1;
        }
    }
    n
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn images_pasted_together_keep_one_file_each() {
        let app = tempfile::tempdir().unwrap();
        let saved: Vec<PathBuf> = (0..5)
            .map(|_| save_image(app.path(), "jpeg", "YXRlbGllcg==").unwrap())
            .collect();
        let mut names: Vec<_> = saved.iter().map(|p| p.file_name().unwrap().to_owned()).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), 5);
        assert!(saved.iter().all(|p| p.extension().unwrap() == "jpg" && std::fs::read(p).unwrap() == b"atelier"));
    }

    #[test]
    fn the_announced_type_never_leaves_the_pasted_folder() {
        let app = tempfile::tempdir().unwrap();
        for ext in ["../../evil", "png/../x", "", "x-y"] {
            assert!(save_image(app.path(), ext, "YXRlbGllcg==").is_err(), "{ext}");
        }
        assert!(!paste_dir(app.path()).exists());
        assert_eq!(save_image(app.path(), "svg+xml", "YXRlbGllcg==").unwrap().extension().unwrap(), "svg");
    }
}
