use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use thiserror::Error;

pub mod gallery_builder;
pub mod gallery_favorites;
pub mod svg_edits;
/// Lecteur et écrivain durables communs (atelier-store), réexportés pour la
/// galerie : `atelier_core::durable`, `atelier_core::pdf_annots`.
pub use atelier_store::{durable, pdf_annots, tex_revisions, versions_journal};

pub const ARTIFACT_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "svg", "pdf", "html", "htm", "docx", "xlsx", "xls", "csv", "md", "py",
    "r", "jl", "tex", "sh", "rs", "mp4", "m4v", "mov", "webm", "ipynb", "txt",
];

pub const EXCLUDED_DIRECTORIES: &[&str] = &[
    ".git",
    ".fig_thumbs",
    ".venv",
    ".venv-era5",
    ".venv-codex",
    "node_modules",
    "__pycache__",
    ".ipynb_checkpoints",
    "worktrees",
    ".claude",
    "annotations",
    "_gallery_exports",
    ".prism",
    // répertoires de BUILD : jamais des artefacts de science, et target/ seul
    // pèse 12 Go / 52k fichiers sur atelier-studio — le watcher et le scan
    // doivent les ignorer (audit perf 2026-08-28)
    "target",
    "dist",
    "build",
    ".next",
    // dépendances, caches et environnements d'outils d'un projet de CODE :
    // ouvrir un tel projet faisait scanner et vignetter des milliers d'images
    // de dépendances (issue #1). Noms sans ambiguïté seulement — un dossier
    // de thèse légitime ne s'appelle pas ainsi. Les `.venv*` et les venvs
    // Python de nom quelconque (`pyvenv.cfg`) sont couverts plus bas.
    "venv",
    "site-packages",
    ".tox",
    ".nox",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".cache",
    "htmlcov",
    "bower_components",
    ".yarn",
    ".pnpm-store",
    ".turbo",
    ".parcel-cache",
    ".nuxt",
    ".svelte-kit",
    "Pods",
    "DerivedData",
    ".build",
    ".swiftpm",
    ".gradle",
    ".dart_tool",
    ".terraform",
];

/// Ce que la galerie écrit elle-même à la racine d'un projet. Ni un document de
/// l'utilisateur, ni l'ouvrage d'un calcul qui tournait au même moment.
pub const GALLERY_OWN_FILES: &[&str] = &["figures_index.html", "figures_data.json"];

/// L'index de la galerie et ses données, plus son état (`.fig_state.json`, son
/// verrou et ses copies de secours).
pub fn is_gallery_own_file(name: &str) -> bool {
    GALLERY_OWN_FILES.contains(&name) || name.starts_with(".fig_")
}

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("path escapes project root")]
    OutsideProject,
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum AnnotationAnchor {
    Artifact,
    TextRange {
        start_line: u32,
        end_line: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        start_column: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        end_column: Option<u32>,
    },
    PdfPage {
        page: String,
    },
    PdfRegion {
        page: String,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    },
    ImageRegion {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    },
    SvgElement {
        selector: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum AnnotationStatus {
    Staged,
    Queued,
    Received,
    Processing,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Annotation {
    pub id: String,
    pub project: String,
    pub artifact: String,
    pub anchor: AnnotationAnchor,
    pub comment: String,
    pub destination: Option<String>,
    pub status: AnnotationStatus,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    pub ok: bool,
    pub service: &'static str,
    pub backend: &'static str,
    pub project: String,
    pub revision: u64,
    pub watcher: WatcherStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_bridge_protocol: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_inbox: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WatcherStatus {
    pub enabled: bool,
    pub running: bool,
    pub last_event_at: Option<u64>,
    pub last_build_at: Option<u64>,
    pub last_changed: Vec<String>,
    pub error: Option<String>,
}

/// Expand `~` / `~/…` like Python's `os.path.expanduser`, then pin the
/// result under `project` (realpath). Symlinks that leave the project are
/// rejected — same contract as `fig_annotate_server._safe_path`.
pub fn safe_project_path(project: &Path, requested: &str) -> Result<PathBuf, CoreError> {
    let expanded = expand_user(requested);
    let candidate = if Path::new(&expanded).is_absolute() {
        PathBuf::from(&expanded)
    } else {
        project.join(&expanded)
    };
    let root = fs::canonicalize(project)?;
    let resolved = if candidate.exists() {
        fs::canonicalize(&candidate)?
    } else {
        // Non-existent final component is allowed (codesave can create files);
        // the parent must still resolve inside the project.
        let parent = candidate
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or(project);
        let parent = fs::canonicalize(parent)?;
        parent.join(candidate.file_name().unwrap_or_default())
    };
    if resolved == root || resolved.starts_with(&root) {
        Ok(resolved)
    } else {
        Err(CoreError::OutsideProject)
    }
}

fn expand_user(requested: &str) -> String {
    if requested == "~" {
        return std::env::var("HOME").unwrap_or_else(|_| requested.to_string());
    }
    if let Some(rest) = requested.strip_prefix("~/")
        && let Ok(home) = std::env::var("HOME")
    {
        return format!("{home}/{rest}");
    }
    requested.to_string()
}

/// mtime as fractional seconds since the Unix epoch — matches Python
/// `os.path.getmtime` / JSON float encoding used by `/code` and `/codesave`.
pub fn file_mtime_secs(path: &Path) -> Result<f64, CoreError> {
    let metadata = fs::metadata(path)?;
    mtime_secs(metadata.modified()?)
}

fn mtime_secs(modified: std::time::SystemTime) -> Result<f64, CoreError> {
    let duration = modified
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| CoreError::Io(std::io::Error::other(error.to_string())))?;
    Ok(duration.as_secs_f64())
}

/// Root document of a `.tex` file: itself if it has `\documentclass`, else the
/// `% !TEX root` directive, else a sibling/parent `.tex` that `\input`/`\include`s it.
pub fn find_tex_root(path: &Path) -> PathBuf {
    let Ok(txt) = fs::read_to_string(path) else {
        return path.to_path_buf();
    };
    for line in txt.lines() {
        // % !TEX root = <path>  (case-insensitive, as in Python)
        let lower = line.to_ascii_lowercase();
        if let Some(idx) = lower.find("!tex") {
            let after = lower[idx + 4..].trim_start();
            if let Some(after_root) = after.strip_prefix("root") {
                let after_root = after_root.trim_start();
                if let Some(value) = after_root.strip_prefix('=') {
                    // Use the original line's value slice (same offsets — ASCII markers only).
                    let orig_after = line[idx + 4..].trim_start();
                    let orig_value = orig_after
                        .get(orig_after.len().saturating_sub(value.len())..)
                        .unwrap_or(value)
                        .trim();
                    // Prefer the portion after '=' on the original line.
                    let orig_value = line
                        .split_once('=')
                        .map(|(_, v)| v.trim())
                        .unwrap_or(orig_value);
                    let cand = path
                        .parent()
                        .unwrap_or_else(|| Path::new("."))
                        .join(orig_value);
                    if let Ok(resolved) = fs::canonicalize(&cand)
                        && resolved.is_file()
                    {
                        return resolved;
                    }
                }
            }
        }
    }
    if txt.lines().any(|line| !line.trim_start().starts_with('%') && line.contains("\\documentclass")) {
        return path.to_path_buf();
    }
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    if stem.is_empty() {
        return path.to_path_buf();
    }
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    let parent = dir.parent().unwrap_or(dir);
    for folder in [dir, parent] {
        let Ok(entries) = fs::read_dir(folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let cand = entry.path();
            if cand.extension().and_then(|e| e.to_str()) != Some("tex") {
                continue;
            }
            let Ok(t) = fs::read_to_string(&cand) else {
                continue;
            };
            if !t.contains("\\documentclass") {
                continue;
            }
            // Match \input{…stem…} or \include{…stem…} like Python's regex.
            if tex_includes_stem(&t, stem) {
                return cand;
            }
        }
    }
    path.to_path_buf()
}

fn tex_includes_stem(source: &str, stem: &str) -> bool {
    for cmd in ["\\input{", "\\include{"] {
        let mut rest = source;
        while let Some(idx) = rest.find(cmd) {
            let after = &rest[idx + cmd.len()..];
            if let Some(end) = after.find('}') {
                let arg = &after[..end];
                if arg.contains(stem) {
                    return true;
                }
                rest = &after[end + 1..];
            } else {
                break;
            }
        }
    }
    false
}

pub fn is_artifact(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or_default();
    if name == ".atelier-provenance.json" {
        return true;
    }
    path.extension()
        .and_then(|v| v.to_str())
        .map(|ext| {
            ARTIFACT_EXTENSIONS
                .iter()
                .any(|candidate| candidate.eq_ignore_ascii_case(ext))
        })
        .unwrap_or(false)
}

pub fn is_excluded_dir(name: &str) -> bool {
    EXCLUDED_DIRECTORIES.contains(&name) || name.starts_with(".venv")
}

/// Comme [`is_excluded_dir`], plus les environnements virtuels Python de nom
/// quelconque (`env/`, `py311/`…) reconnus à leur `pyvenv.cfg` : un stat par
/// dossier, réservé aux parcours de l'arborescence (le watcher, qui ne voit
/// que des chemins d'événements, s'en tient aux noms).
pub fn is_excluded_dir_path(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    is_excluded_dir(name) || path.join("pyvenv.cfg").is_file()
}

pub fn artifact_snapshot(project: &Path) -> Result<BTreeMap<String, (u128, u64)>, CoreError> {
    let root = fs::canonicalize(project)?;
    let mut out = BTreeMap::new();
    let mut stack = vec![root.clone()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            // `file_type` ne suit pas les liens : un lien vers un dossier
            // parent (`lien -> ..`) faisait parcourir le projet en boucle
            // jusqu'à ELOOP, avant même que le serveur n'écoute. Le scan de
            // la galerie ne suit pas les liens non plus (`follow_links(false)`).
            let file_type = entry.file_type()?;
            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                if !is_excluded_dir_path(&path) {
                    stack.push(path);
                }
                continue;
            }
            if !is_artifact(&path) || name == "figures_index.html" {
                continue;
            }
            let metadata = entry.metadata()?;
            let modified = metadata
                .modified()
                .ok()
                .and_then(|value| value.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|value| value.as_nanos())
                .unwrap_or_default();
            let rel = path
                .strip_prefix(&root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            out.insert(rel, (modified, metadata.len()));
        }
    }
    Ok(out)
}

/// Write `data` via a same-directory temp file, fsync, rename, then fsync of
/// the directory (`durable::write_durable`). Never truncates an existing
/// destination on failure mid-write, and a crash right after the call cannot
/// leave an empty or torn file.
pub fn atomic_write(path: &Path, data: &[u8]) -> Result<(), CoreError> {
    durable::write_durable(path, data)?;
    Ok(())
}

/// Same temp file + rename as `atomic_write`, without fsync: only for files
/// the gallery regenerates at every scan (`figures_index.html`,
/// `figures_data.json`), where a durable write would cost a full flush per
/// rebuild for nothing.
pub fn atomic_write_regenerable(path: &Path, data: &[u8]) -> Result<(), CoreError> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tmp = parent.join(format!(
        ".{}.{}.{}.tmp",
        path.file_name().unwrap_or_default().to_string_lossy(),
        std::process::id(),
        nonce
    ));
    fs::write(&tmp, data)?;
    fs::rename(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })?;
    Ok(())
}

pub fn atomic_write_text(path: &Path, text: &str) -> Result<(), CoreError> {
    atomic_write(path, text.as_bytes())
}

/// An editor's save: [`atomic_write_text`] unless `unchanged` says, right before
/// the text takes its place, that another program wrote the file meanwhile
/// (`None`, nothing replaced). Returns the mtime of the text written, as
/// [`file_mtime_secs`] (`durable::replace_durable`).
pub fn atomic_replace_text(
    path: &Path,
    text: &str,
    unchanged: impl FnOnce() -> bool,
) -> Result<Option<f64>, CoreError> {
    durable::replace_durable(path, text.as_bytes(), unchanged)?.map(mtime_secs).transpose()
}

/// Nom de l'avis déposé dans `.fig_thumbs/`.
pub const DATA_NOTICE_NAME: &str = "README.txt";

/// Texte de l'avis : le dossier porte un nom de vignettes mais garde aussi
/// des données qu'Atelier ne peut pas recréer.
pub const DATA_NOTICE: &str = "\
Atelier - données du projet / project data

FR  Ne supprimez pas ce dossier, et sauvegardez-le avec le projet.
    Malgré son nom, il ne contient pas que des vignettes. Atelier y garde
    aussi ce qu'il ne peut pas recréer :
      - les surlignages et les notes des PDF du projet (pdf_annots.json) ;
      - les commentaires posés sur les fichiers LaTeX et Markdown ;
      - le tableau blanc (board.tldr.json) ;
      - l'historique des versions (figure_versions.sqlite, dv_versions/) ;
      - les préférences Word du projet (docx_prefs.json).
    Seules les vignettes (*.png) se régénèrent d'elles-mêmes.

EN  Do not delete this folder, and back it up with the project.
    Despite its name, it holds more than thumbnails. Atelier also keeps
    here what it cannot rebuild:
      - highlights and notes on the project's PDFs (pdf_annots.json);
      - comments on LaTeX and Markdown files;
      - the whiteboard (board.tldr.json);
      - version history (figure_versions.sqlite, dv_versions/);
      - the project's Word preferences (docx_prefs.json).
    Only the thumbnails (*.png) are regenerated automatically.
";

/// Dépose l'avis dans le `.fig_thumbs/` du projet s'il n'y est pas déjà. Ne
/// crée jamais le dossier, ne suit pas un lien symbolique et n'écrase rien :
/// un avis que l'utilisateur a modifié reste le sien.
pub fn ensure_data_notice(root: &Path) {
    let dir = root.join(".fig_thumbs");
    let real_dir = fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink());
    if !real_dir {
        return;
    }
    if let Ok(mut file) = fs::OpenOptions::new().write(true).create_new(true).open(dir.join(DATA_NOTICE_NAME)) {
        use std::io::Write as _;
        let _ = file.write_all(DATA_NOTICE.as_bytes());
    }
}

/// Balaye les résidus d'`atomic_write` interrompus (`.<nom>.<pid>.<nonce>.tmp`) :
/// un process tué entre write et rename les abandonne définitivement (9 × 160 Ko
/// constatés le 2026-08-28). `max_age` protège une écriture en cours.
///
/// Ne touche que les enfants directs de `dir` (pas de récursion), et seulement
/// des fichiers réguliers dont le nom commence par "." et finit par ".tmp" —
/// un répertoire qui porterait ce nom par coïncidence n'est jamais suivi ni
/// supprimé. Si le mtime est illisible, on choisit de CONSERVER le fichier
/// (doute → on ne supprime pas) plutôt que de le supprimer par défaut.
pub fn clean_stale_tmp(dir: &Path, max_age: std::time::Duration) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !(name.starts_with('.') && name.ends_with(".tmp")) {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let stale = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age >= max_age);
        if stale {
            let _ = fs::remove_file(entry.path());
        }
    }
}

pub fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), CoreError> {
    let payload = serde_json::to_vec_pretty(value)?;
    atomic_write(path, &payload)
}

/// One-time pristine backup `path.orig.bak` (hard-link publish, race-safe).
/// No-op if the backup already exists or is a symlink.
/// Python path: `dst + ".orig.bak"` (e.g. `plot.svg.orig.bak`).
pub fn ensure_orig_backup(path: &Path) -> Result<(), CoreError> {
    let bak = PathBuf::from(format!("{}.orig.bak", path.display()));
    if bak.is_symlink() || bak.exists() {
        return Ok(());
    }
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tmp = parent.join(format!(
        ".bak.{}.{}.{}.tmp",
        path.file_name().unwrap_or_default().to_string_lossy(),
        std::process::id(),
        nonce
    ));
    fs::copy(path, &tmp)?;
    match fs::hard_link(&tmp, &bak) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => {
            let _ = fs::remove_file(&tmp);
            return Err(error.into());
        }
    }
    let _ = fs::remove_file(&tmp);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn data_notice_is_written_once_and_never_overwritten() {
        let root = std::env::temp_dir().join(format!("atelier-core-notice-{}-{}", std::process::id(), SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir_all(&root).unwrap();
        // Sans dossier, rien n'est créé : l'avis ne fait pas naître .fig_thumbs.
        ensure_data_notice(&root);
        assert!(!root.join(".fig_thumbs").exists());
        fs::create_dir(root.join(".fig_thumbs")).unwrap();
        ensure_data_notice(&root);
        let notice = root.join(".fig_thumbs").join(DATA_NOTICE_NAME);
        let text = fs::read_to_string(&notice).unwrap();
        assert!(text.contains("Ne supprimez pas ce dossier") && text.contains("Do not delete this folder"));
        assert!(text.contains("pdf_annots.json"));
        // Un avis modifié par l'utilisateur reste le sien.
        fs::write(&notice, "le mien").unwrap();
        ensure_data_notice(&root);
        assert_eq!(fs::read_to_string(&notice).unwrap(), "le mien");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_paths_outside_project() {
        let root = std::env::temp_dir().join(format!("atelier-core-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        assert!(safe_project_path(&root, "../outside.tex").is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn snapshot_includes_provenance_but_not_generated_tree() {
        let root = std::env::temp_dir().join(format!(
            "atelier-core-snapshot-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(root.join(".fig_thumbs")).unwrap();
        fs::create_dir_all(root.join("annotations")).unwrap();
        fs::write(root.join("figure.png"), b"x").unwrap();
        fs::write(root.join(".atelier-provenance.json"), b"{}").unwrap();
        fs::write(root.join(".fig_thumbs/copy.png"), b"x").unwrap();
        fs::write(root.join("annotations/legacy-annotation.png"), b"x").unwrap();
        let snapshot = artifact_snapshot(&root).unwrap();
        assert!(snapshot.contains_key("figure.png"));
        assert!(snapshot.contains_key(".atelier-provenance.json"));
        assert!(!snapshot.contains_key(".fig_thumbs/copy.png"));
        assert!(!snapshot.contains_key("annotations/legacy-annotation.png"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn health_uses_the_gallery_camel_case_contract() {
        let health = Health {
            ok: true,
            service: "atelier",
            backend: "rust",
            project: "/tmp/project".to_string(),
            revision: 3,
            watcher: WatcherStatus::default(),
            agent_host: Some("codex".to_string()),
            agent_bridge_protocol: Some(2),
            agent_inbox: Some(1),
        };
        let value = serde_json::to_value(health).unwrap();
        assert_eq!(value["agentBridgeProtocol"], 2);
        assert!(value.get("agent_bridge_protocol").is_none());
        assert!(value["watcher"].get("lastChanged").is_some());
    }

    #[test]
    fn atomic_write_replaces_without_leaving_tmp() {
        let root = std::env::temp_dir().join(format!(
            "atelier-core-atomic-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("note.md");
        fs::write(&path, b"old").unwrap();
        atomic_write_text(&path, "new content").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new content");
        let leftovers: Vec<_> = fs::read_dir(&root)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn orig_backup_created_once() {
        let root = std::env::temp_dir().join(format!(
            "atelier-core-bak-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("plot.svg");
        fs::write(&path, b"<svg/>").unwrap();
        ensure_orig_backup(&path).unwrap();
        ensure_orig_backup(&path).unwrap();
        let bak = PathBuf::from(format!("{}.orig.bak", path.display()));
        assert!(bak.is_file());
        assert_eq!(fs::read(&bak).unwrap(), b"<svg/>");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn find_tex_root_detects_documentclass() {
        let root = std::env::temp_dir().join(format!(
            "atelier-core-tex-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("doc.tex");
        fs::write(
            &path,
            "\\documentclass{article}\n\\begin{document}\\end{document}\n",
        )
        .unwrap();
        assert_eq!(find_tex_root(&path), path);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn tex_root_directive_wins_over_documentclass_in_comment() {
        let dir = std::env::temp_dir().join(format!("atelier-root-directive-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let main = dir.join("main.tex");
        let section = dir.join("methods.tex");
        fs::write(&main, "\\documentclass{article}").unwrap();
        fs::write(&section, "% !TEX root = main.tex\n% keep \\documentclass here\nMethods.").unwrap();
        assert_eq!(find_tex_root(&section), fs::canonicalize(&main).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn empty_relative_path_resolves_to_project_root() {
        let root = std::env::temp_dir().join(format!(
            "atelier-core-empty-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let resolved = safe_project_path(&root, "").unwrap();
        assert_eq!(resolved, fs::canonicalize(&root).unwrap());
        let _ = fs::remove_dir_all(root);
    }
}

#[cfg(test)]
mod stale_tmp_tests {
    use super::clean_stale_tmp;
    use std::time::Duration;

    #[test]
    fn stale_tmp_files_are_removed_and_content_kept() {
        let dir = tempfile::tempdir().unwrap();
        let stale = dir.path().join(".figures_index.html.1234.9999.tmp");
        let keep = dir.path().join("figures_index.html");
        std::fs::write(&stale, b"x").unwrap();
        std::fs::write(&keep, b"x").unwrap();
        clean_stale_tmp(dir.path(), Duration::ZERO);
        assert!(!stale.exists());
        assert!(keep.exists());
    }

    #[test]
    fn fresh_tmp_file_survives_under_max_age() {
        let dir = tempfile::tempdir().unwrap();
        let fresh = dir.path().join(".figures_index.html.4321.1111.tmp");
        std::fs::write(&fresh, b"x").unwrap();
        clean_stale_tmp(dir.path(), Duration::from_secs(3600));
        assert!(fresh.exists());
    }

    #[test]
    fn directory_named_like_a_tmp_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let tmp_dir = dir.path().join(".looks-like.1234.9999.tmp");
        std::fs::create_dir(&tmp_dir).unwrap();
        clean_stale_tmp(dir.path(), Duration::ZERO);
        assert!(tmp_dir.exists());
    }
}

#[cfg(test)]
mod exclusions_tests {
    use super::{EXCLUDED_DIRECTORIES, artifact_snapshot, is_excluded_dir, is_excluded_dir_path};

    #[test]
    fn code_project_tooling_directories_are_excluded() {
        // issue #1 : dépendances et environnements d'un projet de code
        for dir in [
            "venv",
            ".venv",
            ".venv-py311",
            "site-packages",
            "Pods",
            ".cache",
            ".tox",
        ] {
            assert!(
                is_excluded_dir(dir),
                "{dir} doit être exclu du scan galerie"
            );
        }
        // un dossier de thèse au nom proche reste visible
        for dir in ["figures", "environment", "venvironment", "cache_maps"] {
            assert!(!is_excluded_dir(dir), "{dir} ne doit pas être exclu");
        }
    }

    #[test]
    fn python_virtualenv_of_any_name_is_excluded() {
        let dir = tempfile::tempdir().unwrap();
        let env = dir.path().join("env");
        std::fs::create_dir(&env).unwrap();
        assert!(
            !is_excluded_dir_path(&env),
            "sans pyvenv.cfg, env/ est un dossier ordinaire"
        );
        std::fs::write(env.join("pyvenv.cfg"), "home = /usr/bin\n").unwrap();
        assert!(is_excluded_dir_path(&env));
    }

    #[cfg(unix)]
    #[test]
    fn artifact_snapshot_does_not_follow_directory_symlinks() {
        // un lien vers le dossier parent faisait parcourir le projet en
        // boucle (jusqu'à ELOOP) avant que le serveur galerie n'écoute
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("figures")).unwrap();
        std::fs::write(dir.path().join("figures/fig.png"), b"png").unwrap();
        std::os::unix::fs::symlink(dir.path(), dir.path().join("figures/boucle")).unwrap();
        let snapshot = artifact_snapshot(dir.path()).unwrap();
        assert_eq!(snapshot.keys().collect::<Vec<_>>(), vec!["figures/fig.png"]);
    }

    #[test]
    fn build_directories_are_excluded() {
        for dir in ["target", "dist", "build", ".next"] {
            assert!(
                EXCLUDED_DIRECTORIES.contains(&dir),
                "{dir} doit être exclu du scan galerie (12 Go / 52k fichiers de target sur ce dépôt)"
            );
        }
    }
}
