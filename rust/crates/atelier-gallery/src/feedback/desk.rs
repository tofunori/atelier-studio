//! Le document LaTeX ouvert dans l'éditeur, et où le store range ce qui le
//! concerne.

use atelier_core::{find_tex_root, safe_project_path};
use axum::http::StatusCode;
use std::path::{Path, PathBuf};

/// Entrées du store : les notes d'un fichier, les retours d'un document, ses
/// envois.
pub const NOTES: &str = "tex-comments:";
pub const ROUNDS: &str = "tex-review:";
const SENDS: &str = "tex-envoi:";

/// Pourquoi une demande n'aboutit pas : le code HTTP et ce qu'on en dit.
pub type Refusal = (StatusCode, String);

pub struct Desk {
    pub project: PathBuf,
    /// Le même dossier, liens résolus.
    real_project: PathBuf,
    /// Le fichier ouvert, tel que l'éditeur le nomme et tel qu'il est.
    shown: PathBuf,
    pub current: PathBuf,
    /// Le fichier principal du document.
    pub root: PathBuf,
}

impl Desk {
    pub fn open(project: &Path, editor_path: &str) -> Result<Desk, Refusal> {
        let safe = |p: &str| safe_project_path(project, p).map_err(|_| (StatusCode::FORBIDDEN, "outside the project".to_string()));
        let current = safe(editor_path)?;
        let root = safe(&find_tex_root(&current).to_string_lossy())?;
        let real_project = std::fs::canonicalize(project).unwrap_or_else(|_| project.to_path_buf());
        Ok(Desk { project: project.to_path_buf(), real_project, shown: editor_path.into(), current, root })
    }

    /// Chemin d'un fichier tel que l'éditeur le nomme : celui qu'il a donné
    /// pour le fichier ouvert, le dossier du projet tel qu'Atelier le nomme
    /// pour les autres (les clés du store en dépendent).
    pub fn shown(&self, p: &Path) -> String {
        let path = match p.strip_prefix(&self.real_project) {
            _ if p == self.current => self.shown.clone(),
            Ok(rel) => self.project.join(rel),
            Err(_) => p.to_path_buf(),
        };
        path.to_string_lossy().into_owned()
    }

    /// Le même chemin, à partir du dossier du projet s'il y est.
    pub fn relative(&self, p: &Path) -> String {
        [&self.real_project, &self.project].into_iter().find_map(|d| p.strip_prefix(d).ok()).unwrap_or(p).to_string_lossy().into_owned()
    }

    /// `file`, inscrit dans le store, est-il ce fichier ?
    pub fn is_at(&self, file: &str, p: &Path) -> bool {
        let real = |p: &Path| std::fs::canonicalize(p).ok();
        !file.is_empty() && real(&self.project.join(file)).is_some_and(|f| Some(f) == real(p))
    }

    /// Entrée du store où vivent les notes d'un fichier.
    pub fn notes_key(&self, p: &Path) -> String {
        format!("{NOTES}{}", self.shown(p))
    }

    /// Entrée du store où sont inscrits les retours du document.
    pub fn rounds_key(&self) -> String {
        format!("{ROUNDS}{}", self.shown(&self.root))
    }

    /// Entrée du store où sont inscrits les Word envoyés au relecteur.
    pub fn sends_key(&self) -> String {
        format!("{SENDS}{}", self.shown(&self.root))
    }

    /// Dossier du store et des copies gardées.
    pub fn store(&self) -> PathBuf {
        self.project.join(".fig_thumbs")
    }
}

