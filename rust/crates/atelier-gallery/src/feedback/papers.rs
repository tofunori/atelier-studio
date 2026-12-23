//! Les documents Word du projet et de ses voisins.
//!
//! Un manuscrit part souvent d'un dossier à part (« pour_Camille »), rangé à
//! côté du projet ; le retour y revient. Ces voisins comptent donc aussi. De
//! chaque fichier on ne lit que quelques parties de texte, une fois tant
//! qu'il ne change pas ; un fichier resté dans le nuage n'est jamais
//! téléchargé pour ça.

use atelier_core::is_excluded_dir;
use atelier_docx::Docx;
use atelier_docx::identity::{self, Hand, Identity};
use atelier_docx::model::Comment;
use std::collections::{HashMap, VecDeque};
use std::fs::Metadata;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

/// Au-delà, le dossier est trop gros ou trop lent (disque réseau) : on s'en
/// tient à ce qu'on a vu.
const PATIENCE: Duration = Duration::from_secs(3);
const MOST_PAPERS: usize = 400;

/// Un .docx trouvé sur le disque.
#[derive(Clone)]
pub struct Paper {
    pub path: PathBuf,
    /// Dans le dossier du projet, et non à côté.
    pub inside: bool,
    modified: SystemTime,
    card: Arc<Card>,
}

/// Ce qu'on a lu d'un fichier.
#[derive(Default)]
struct Card {
    identity: OnceLock<Option<Identity>>,
    hands: OnceLock<Vec<Hand>>,
    said: OnceLock<Vec<Comment>>,
    revision: OnceLock<Option<String>>,
}

/// Date et taille du fichier quand on l'a lu.
type Stamp = (SystemTime, u64);
static CARDS: LazyLock<Mutex<HashMap<PathBuf, (Stamp, Arc<Card>)>>> = LazyLock::new(Default::default);

impl Paper {
    fn new(path: PathBuf, meta: &Metadata, inside: bool) -> Option<Paper> {
        let modified = meta.modified().ok()?;
        let stamp = (modified, meta.len());
        let mut cards = CARDS.lock().unwrap_or_else(|e| e.into_inner());
        let known = cards.get(&path).filter(|c| c.0 == stamp).map(|c| c.1.clone());
        let card = known.unwrap_or_else(|| {
            let card = Arc::<Card>::default();
            cards.insert(path.clone(), (stamp, card.clone()));
            card
        });
        Some(Paper { path, inside, modified, card })
    }

    pub fn at(path: PathBuf, inside: bool) -> Option<Paper> {
        let meta = std::fs::metadata(&path).ok().filter(on_disk)?;
        Paper::new(path, &meta, inside)
    }

    /// `None` : ce n'est pas un document Word lisible.
    pub fn identity(&self) -> Option<&Identity> {
        self.card.identity.get_or_init(|| identity::identity(&self.path)).as_ref()
    }

    /// Qui y a laissé des commentaires ou des suivis.
    pub fn hands(&self) -> &[Hand] {
        self.card.hands.get_or_init(|| identity::hands(&self.path))
    }

    /// Ses commentaires, sans leur passage.
    pub fn said(&self) -> &[Comment] {
        self.card.said.get_or_init(|| identity::said(&self.path))
    }

    /// Empreinte du fichier entier, comme [`Docx::revision`].
    pub fn revision(&self) -> Option<&str> {
        self.card.revision.get_or_init(|| Some(Docx::open(&self.path).ok()?.revision())).as_deref()
    }

    /// Dernière écriture du fichier, à l'heure locale.
    pub fn touched_at(&self) -> String {
        identity::local(self.modified)
    }

    pub fn name(&self) -> String {
        self.path.file_name().unwrap_or_default().to_string_lossy().into_owned()
    }
}

/// Faux pour un fichier que le nuage n'a pas téléchargé : le lire lancerait
/// le téléchargement.
fn on_disk(meta: &Metadata) -> bool {
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        const DATALESS: u32 = 0x4000_0000;
        meta.st_flags() & DATALESS == 0
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = meta;
        true
    }
}

pub fn is_docx(name: &str) -> bool {
    // « ~$… » : le verrou que Word pose à côté d'un document ouvert.
    !name.starts_with("~$") && Path::new(name).extension().is_some_and(|x| x.eq_ignore_ascii_case("docx"))
}

/// Les .docx sous `folder`, dossier par dossier en s'éloignant ; `apart` :
/// dossier où ne pas entrer.
fn under(folder: &Path, depth: usize, most: usize, apart: Option<&Path>, inside: bool) -> Vec<Paper> {
    let start = Instant::now();
    let mut out = Vec::new();
    let mut folders = VecDeque::from([(folder.to_path_buf(), 0)]);
    let mut seen = 0;
    while let Some((folder, level)) = folders.pop_front() {
        for entry in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
            seen += 1;
            if seen > most || start.elapsed() > PATIENCE {
                return out;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            // `file_type` ne suit pas les liens : pas de boucle.
            let Ok(kind) = entry.file_type() else { continue };
            let wanted = if kind.is_dir() { level < depth && !is_excluded_dir(&name) } else { kind.is_file() && is_docx(&name) };
            if !wanted || name.starts_with('.') || apart.is_some_and(|a| a == entry.path()) {
                continue;
            }
            let Some(meta) = entry.metadata().ok().filter(on_disk) else { continue };
            if kind.is_dir() {
                folders.push_back((entry.path(), level + 1));
            } else {
                out.extend(Paper::new(entry.path(), &meta, inside));
            }
        }
    }
    out
}

/// Les .docx du projet et de ses voisins, du plus récent au plus ancien.
pub fn around(project: &Path) -> Vec<Paper> {
    let project = std::fs::canonicalize(project).unwrap_or_else(|_| project.to_path_buf());
    let mut out = under(&project, 8, 50_000, None, true);
    // Le dossier personnel n'est pas un dossier de travail.
    let home = std::env::var_os("HOME").and_then(|h| std::fs::canonicalize(h).ok());
    if let Some(parent) = project.parent().filter(|p| p.parent().is_some() && Some(*p) != home.as_deref()) {
        out.extend(under(parent, 2, 5_000, Some(&project), false));
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.path.cmp(&b.path)));
    out.truncate(MOST_PAPERS);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neighbours_count_but_not_what_is_hidden_or_far() {
        let dir = tempfile::tempdir().unwrap();
        let file = |rel: &str| {
            let path = dir.path().join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"x").unwrap();
        };
        for rel in [
            "these/article/main.docx",
            "these/article/versions/juin/v1.DOCX",
            "these/article/~$main.docx",
            "these/article/.fig_thumbs/copie.docx",
            "these/article/node_modules/x/y.docx",
            "these/article/notes.txt",
            "these/pour_Camille/main.docx",
            "these/a/b/c/loin.docx",
        ] {
            file(rel);
        }
        let project = dir.path().join("these/article");
        let mut seen: Vec<(String, bool)> = around(&project)
            .into_iter()
            .map(|p| (p.path.strip_prefix(dir.path().canonicalize().unwrap()).unwrap().to_string_lossy().into_owned(), p.inside))
            .collect();
        seen.sort();
        let pair = |rel: &str, inside: bool| (rel.to_string(), inside);
        assert_eq!(
            seen,
            [pair("these/article/main.docx", true), pair("these/article/versions/juin/v1.DOCX", true), pair("these/pour_Camille/main.docx", false)]
        );
    }

    #[test]
    fn a_file_is_read_again_only_when_it_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.docx");
        std::fs::write(&path, b"x").unwrap();
        let first = Paper::at(path.clone(), true).unwrap();
        assert!(first.identity().is_none());
        assert!(Arc::ptr_eq(&first.card, &Paper::at(path.clone(), true).unwrap().card));
        std::fs::write(&path, b"xy").unwrap();
        assert!(!Arc::ptr_eq(&first.card, &Paper::at(path, true).unwrap().card));
    }
}
