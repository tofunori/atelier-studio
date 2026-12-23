//! Project file / command listing (Node `catalog.mjs`).

use std::collections::{BinaryHeap, HashMap};
use std::cmp::Reverse;
use std::sync::{Arc, Mutex, OnceLock, atomic::{AtomicU64, Ordering}};
use notify::{Watcher, RecursiveMode, EventKind};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

const BUILTINS: &[&str] = &[
    "goal",
    "loop",
    "clear",
    "compact",
    "review",
    "relire",
    "context",
    "status",
    "model",
    "permissions",
    "plan",
    "diff",
    "usage",
    "resume",
    "plugins",
];

/// Plafond du catalogue envoyé au frontend. 5 000 était trop bas : un dépôt
/// de recherche ordinaire (24 414 fichiers non ignorés, mesuré le
/// 2026-09-02) perdait les deux tiers de son arborescence — et surtout, il
/// les perdait EN SILENCE, ce qui faisait passer un fichier absent pour un
/// fichier inexistant. À 50 000, la liste pèse ~4 Mo de JSON au pire sur un
/// WebSocket local, une fois par changement de projet.
pub const PLAFOND_CATALOGUE: usize = 50_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileCatalog {
    pub files: Vec<String>,
    pub recent_files: Vec<String>,
    /// Date de modification (millisecondes Unix) de chaque entrée de
    /// `recent_files`, même ordre, même longueur : l'accueil affiche « quand »
    /// sans refaire un `stat` par fichier côté interface.
    pub recent_modified_ms: Vec<u64>,
    /// Le dépôt dépasse `PLAFOND_CATALOGUE` : l'arbre affiché est incomplet.
    /// Le frontend DOIT le dire — une troncature muette est un mensonge.
    pub tronque: bool,
}

pub fn list_files(project_root: &str) -> Vec<String> {
    list_file_catalog(project_root).files
}

struct CatalogCache {
    revision: Arc<AtomicU64>,
    value: Mutex<Option<(u64, Instant, FileCatalog)>>,
    _watcher: Option<notify::RecommendedWatcher>,
}

fn catalog_cache(root: &Path) -> Arc<CatalogCache> {
    static CACHES: OnceLock<Mutex<HashMap<PathBuf, Arc<CatalogCache>>>> = OnceLock::new();
    let mut caches = CACHES.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    if let Some(cache) = caches.get(root) { return cache.clone(); }
    if caches.len() >= 16 {
        // Dropping an inactive entry also drops its filesystem subscription.
        if let Some(key) = caches.iter().find(|(_, entry)| Arc::strong_count(entry) == 1).map(|(key, _)| key.clone()) {
            caches.remove(&key);
        }
    }
    let revision = Arc::new(AtomicU64::new(0));
    let callback_revision = revision.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if event.as_ref().map_or(true, |event| event.need_rescan() || matches!(event.kind, EventKind::Any | EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_) | EventKind::Other)) {
            callback_revision.fetch_add(1, Ordering::Release);
        }
    }).ok();
    if watcher.as_mut().is_some_and(|watcher| watcher.watch(root, RecursiveMode::Recursive).is_err()) { watcher = None; }
    let cache = Arc::new(CatalogCache { revision, value: Mutex::new(None), _watcher: watcher });
    if caches.len() < 16 { caches.insert(root.to_path_buf(), cache.clone()); }
    cache
}

pub fn list_file_catalog(project_root: &str) -> FileCatalog {
    let root = std::fs::canonicalize(project_root).ok().filter(|root| root.is_dir());
    let Some(root) = root.filter(|_| !project_root.is_empty()) else { return list_file_catalog_uncached(project_root); };
    let cache = catalog_cache(&root);
    let mut value = cache.value.lock().unwrap_or_else(|e| e.into_inner());
    let revision = cache.revision.load(Ordering::Acquire);
    let ttl = if cache._watcher.is_some() { Duration::from_secs(300) } else { Duration::from_secs(2) };
    if let Some((version, loaded, catalog)) = value.as_ref() {
        if *version == revision && loaded.elapsed() < ttl { return catalog.clone(); }
    }
    let catalog = list_file_catalog_uncached(root.to_str().unwrap_or(project_root));
    *value = Some((revision, Instant::now(), catalog.clone()));
    catalog
}

fn list_file_catalog_uncached(project_root: &str) -> FileCatalog {
    if project_root.is_empty() {
        return FileCatalog {
            files: Vec::new(),
            recent_files: Vec::new(),
            recent_modified_ms: Vec::new(),
            tronque: false,
        };
    }
    let root = Path::new(project_root);
    if !root.is_dir() {
        return FileCatalog {
            files: Vec::new(),
            recent_files: Vec::new(),
            recent_modified_ms: Vec::new(),
            tronque: false,
        };
    }
    // `git` can block indefinitely in a bundled macOS app while TCC asks for
    // access to the project directory. Keep stdout drained on a helper thread
    // so a large repository cannot deadlock the child before the timeout.
    if let Some(all) = git_files_bounded(root) {
        let (recent_files, recent_modified_ms) = recent_project_files(root, &all, 12);
        let tronque = all.len() > PLAFOND_CATALOGUE;
        return FileCatalog {
            files: all.into_iter().take(PLAFOND_CATALOGUE).collect(),
            recent_files,
            recent_modified_ms,
            tronque,
        };
    }
    // The fallback can hit the same macOS TCC suspension as `git`, so keep
    // the directory read off the WebSocket worker and return an empty catalog
    // rather than making the whole sidecar unresponsive.
    let (all, incomplete) = read_dir_bounded(root);
    let (recent_files, recent_modified_ms) = recent_project_files(root, &all, 12);
    let tronque = incomplete || all.len() > PLAFOND_CATALOGUE;
    FileCatalog {
        files: all.into_iter().take(PLAFOND_CATALOGUE).collect(),
        recent_files,
        recent_modified_ms,
        tronque,
    }
}

fn git_files_bounded(root: &Path) -> Option<Vec<String>> {
    let canonical_root = std::fs::canonicalize(root).ok()?;
    let root = canonical_root.as_path();
    let mut command = Command::new("git");
    // `-z` : sans lui, Git rend un nom accentué entre guillemets, en octal, et
    // le fichier devient introuvable dans la palette et derrière « @ ».
    command.args(["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
        .current_dir(root)
        .env("GIT_CEILING_DIRECTORIES", root.parent().unwrap_or(root));
    let output = crate::git::bounded_output(&mut command, Duration::from_secs(5)).ok()?;
    if !output.status.success() { return None; }
    let bytes = output.stdout;
    Some(
        String::from_utf8_lossy(&bytes)
            .split('\0')
            .filter(|path| !path.is_empty())
            .map(str::to_string)
            .collect(),
    )
}

/// Les `limit` fichiers les plus récemment modifiés, du plus récent au plus
/// ancien, avec leur date (ms Unix) dans un vecteur parallèle.
fn recent_project_files(root: &Path, files: &[String], limit: usize) -> (Vec<String>, Vec<u64>) {
    const GENERATED_PREFIXES: &[&str] = &[
        "dist/",
        "mobile/dist/",
        "src-tauri/mobile-dist/",
        "src-tauri/rust-server-dist/",
        "src-tauri/sidecar-dist/",
        "src-tauri/appsnap-dist/",
        "src-tauri/gallery-dist/",
        "gallery/assets/shadcn-ui/",
    ];
    const JUNK_SUFFIXES: &[&str] = &[
        ".aux",
        ".log",
        ".synctex",
        ".synctex.gz",
        ".fls",
        ".fdb_latexmk",
        ".out",
        ".toc",
        ".bbl",
        ".blg",
        ".bak",
    ];
    if limit == 0 { return (Vec::new(), Vec::new()); }
    let mut ranked: BinaryHeap<Reverse<(u128, Reverse<&String>)>> = BinaryHeap::new();
    for (modified, rel) in files.iter()
        .filter(|rel| {
            let lower = rel.to_ascii_lowercase();
            !rel.is_empty()
                && !atelier_core::GALLERY_OWN_FILES.contains(&rel.as_str())
                && !rel.split('/').any(|part| part.starts_with('.'))
                && !rel.split('/').any(|part| part == "target")
                && !GENERATED_PREFIXES
                    .iter()
                    .any(|prefix| rel.starts_with(prefix))
                && !(rel.starts_with("gallery/assets/cm6/") && rel.ends_with(".bundle.js"))
                && !JUNK_SUFFIXES.iter().any(|suffix| lower.ends_with(suffix))
        })
        .filter_map(|rel| {
            let metadata = std::fs::metadata(root.join(rel)).ok()?;
            if !metadata.is_file() {
                return None;
            }
            let modified = metadata
                .modified()
                .ok()?
                .duration_since(std::time::UNIX_EPOCH)
                .ok()?
                .as_nanos();
            Some((modified, rel))
        }) {
        ranked.push(Reverse((modified, Reverse(rel))));
        if ranked.len() > limit { ranked.pop(); }
    }
    let mut best: Vec<_> = ranked.into_iter().map(|Reverse((mtime, Reverse(rel)))| (mtime, rel)).collect();
    best.sort_by(|(ma, ra), (mb, rb)| mb.cmp(ma).then_with(|| ra.cmp(rb)));
    best.into_iter()
        .map(|(mtime, rel)| (rel.clone(), u64::try_from(mtime / 1_000_000).unwrap_or(u64::MAX)))
        .unzip()
}

fn read_dir_bounded(root: &Path) -> (Vec<String>, bool) {
    let root = root.to_path_buf();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut pending = vec![root.clone()];
        let mut files = Vec::new();
        let mut incomplete = false;
        let deadline = Instant::now() + Duration::from_secs(1);
        let mut visited = 0usize;
        'walk: while let Some(dir) = pending.pop() {
            let Ok(entries) = std::fs::read_dir(dir) else {
                incomplete = true;
                continue;
            };
            for entry in entries {
                visited += 1;
                if visited > 100_000
                    || files.len() > PLAFOND_CATALOGUE
                    || Instant::now() >= deadline
                {
                    incomplete = true;
                    break 'walk;
                }
                let Ok(entry) = entry else {
                    incomplete = true;
                    continue;
                };
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.starts_with('.')
                    || matches!(
                        name.as_ref(),
                        "node_modules" | "target" | "__pycache__" | "dist" | "build" | "venv"
                    )
                {
                    continue;
                }
                let Ok(kind) = entry.file_type() else {
                    incomplete = true;
                    continue;
                };
                if kind.is_dir() {
                    pending.push(entry.path());
                } else if kind.is_file() {
                    // Never follow symlinks outside the selected project.
                    if let Ok(rel) = entry.path().strip_prefix(&root) {
                        files.push(rel.to_string_lossy().into_owned());
                    }
                }
            }
        }
        files.sort();
        let _ = tx.send((files, incomplete));
    });
    rx.recv_timeout(Duration::from_secs(2))
        .unwrap_or((Vec::new(), true))
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct CommandEntry {
    pub name: String,
    pub source: String,
    /// SKILL.md (skill) ou fichier .md (commande) — absent pour les builtins.
    /// Consommé par les providers skillsAttach (kimi) qui joignent le fichier.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

pub fn list_commands(project_root: Option<&str>) -> Vec<CommandEntry> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    list_commands_from_roots(home.as_deref(), project_root.filter(|s| !s.is_empty()).map(Path::new))
}

fn list_commands_from_roots(home: Option<&Path>, project_root: Option<&Path>) -> Vec<CommandEntry> {
    use std::collections::BTreeMap;
    let mut out: BTreeMap<String, CommandEntry> = BTreeMap::new();
    let scan = |dir: &Path, kind: &str, source: &str, map: &mut BTreeMap<String, CommandEntry>| {
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let p = e.path();
            if kind == "skills" && p.is_dir() {
                let skill_md = p.join("SKILL.md");
                if !skill_md.is_file() {
                    continue;
                }
                let path = Some(skill_md.to_string_lossy().into_owned());
                map.entry(name.clone()).or_insert(CommandEntry {
                    name,
                    source: source.into(),
                    path,
                });
            } else if kind == "commands" && name.ends_with(".md") {
                let n = name.trim_end_matches(".md").to_string();
                map.entry(n.clone()).or_insert(CommandEntry {
                    name: n,
                    source: source.into(),
                    path: Some(p.to_string_lossy().into_owned()),
                });
            }
        }
    };
    // La portée est explicite : un projet sous HOME reste un projet.
    // Projet avant utilisateur ; .agents (partagé) avant les catalogues historiques.
    for (root, source) in [(project_root, "project"), (home, "user")] {
        if let Some(root) = root {
            for folder in [".agents/skills", ".codex/skills", ".claude/skills"] {
                scan(&root.join(folder), "skills", source, &mut out);
            }
            scan(&root.join(".claude/commands"), "commands", source, &mut out);
        }
    }
    for name in BUILTINS {
        out.insert((*name).into(), CommandEntry {
            name: (*name).into(),
            source: "builtin".into(),
            path: None,
        });
    }
    out.into_values().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{File, FileTimes};
    use std::time::{Duration, UNIX_EPOCH};
    use tempfile::tempdir;

    #[test]
    fn cache_reuses_snapshot_and_invalidates_after_external_changes() {
        let dir = tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap();
        std::fs::write(root.join("first.tex"), "first").unwrap();
        let first = list_file_catalog(root.to_str().unwrap());
        let cache = catalog_cache(&root);
        let loaded = cache.value.lock().unwrap().as_ref().unwrap().1;
        assert_eq!(list_file_catalog(root.to_str().unwrap()), first);
        assert_eq!(cache.value.lock().unwrap().as_ref().unwrap().1, loaded);
        std::fs::write(root.join("added.tex"), "added").unwrap();
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            if list_file_catalog(root.to_str().unwrap()).files.contains(&"added.tex".to_string()) { break; }
            assert!(Instant::now() < deadline, "watcher did not invalidate catalogue");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn list_files_fallback() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("a.py"), b"x").unwrap();
        let files = list_files(dir.path().to_str().unwrap());
        assert!(files.iter().any(|f| f == "a.py"));
    }

    #[test]
    fn standalone_project_ignores_ancestor_git_and_finds_nested_files() {
        let parent = tempdir().unwrap();
        assert!(Command::new("git")
            .arg("init")
            .arg(parent.path())
            .output()
            .unwrap()
            .status
            .success());
        std::fs::write(parent.path().join(".gitignore"), "project/\n").unwrap();
        let root = parent.path().join("project");
        std::fs::create_dir_all(root.join("manuscrit/sections")).unwrap();
        std::fs::write(root.join("manuscrit/sections/methods_en.tex"), "Methods").unwrap();
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        std::fs::write(root.join("node_modules/pkg/noise.js"), "noise").unwrap();
        std::fs::create_dir_all(root.join("build/cache")).unwrap();
        std::fs::write(root.join("build/cache/_methods.py"), "noise").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(parent.path(), root.join("outside")).unwrap();
        let catalog = list_file_catalog(root.to_str().unwrap());
        assert_eq!(catalog.files, vec!["manuscrit/sections/methods_en.tex"]);
        assert_eq!(catalog.recent_files, catalog.files);
        assert!(!catalog.tronque);
        #[cfg(unix)]
        {
            let links = tempdir().unwrap();
            let linked_root = links.path().join("linked-project");
            std::os::unix::fs::symlink(&root, &linked_root).unwrap();
            assert_eq!(list_file_catalog(linked_root.to_str().unwrap()), catalog);
        }
    }

    #[test]
    fn project_repository_still_respects_its_own_ignore_rules() {
        let root = tempdir().unwrap();
        assert!(Command::new("git")
            .arg("init")
            .arg(root.path())
            .output()
            .unwrap()
            .status
            .success());
        std::fs::write(root.path().join(".gitignore"), "ignored.tex\n").unwrap();
        std::fs::write(root.path().join("ignored.tex"), "hidden").unwrap();
        std::fs::write(root.path().join("methods.tex"), "Methods").unwrap();
        std::fs::write(root.path().join("résumé d’été.md"), "accents").unwrap();
        let catalog = list_file_catalog(root.path().to_str().unwrap());
        assert!(catalog.files.contains(&"methods.tex".into()));
        assert!(catalog.files.contains(&"résumé d’été.md".into()));
        assert!(catalog.recent_files.contains(&"résumé d’été.md".into()));
        assert!(!catalog.files.contains(&"ignored.tex".into()));
    }

    #[test]
    fn recent_files_use_mtime_and_exclude_generated_noise() {
        let dir = tempdir().unwrap();
        for (name, seconds) in [
            ("ancien.md", 10),
            ("frais.ts", 20),
            ("compile.log", 30),
            ("figures_data.json", 40),
        ] {
            let path = dir.path().join(name);
            std::fs::write(&path, name.as_bytes()).unwrap();
            File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_times(FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(seconds)))
                .unwrap();
        }
        std::fs::create_dir_all(dir.path().join("dist")).unwrap();
        let generated = dir.path().join("dist/index.html");
        std::fs::write(&generated, b"generated").unwrap();
        File::options()
            .write(true)
            .open(generated)
            .unwrap()
            .set_times(FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(50)))
            .unwrap();

        let catalog = list_file_catalog(dir.path().to_str().unwrap());
        assert_eq!(catalog.recent_files, vec!["frais.ts", "ancien.md"]);
        // même ordre, même longueur : la date suit son fichier
        assert_eq!(catalog.recent_modified_ms, vec![20_000, 10_000]);
        assert!(catalog.files.iter().any(|file| file == "frais.ts"));
    }

    #[test]
    fn list_commands_expose_le_path_skill_et_commande() {
        let dir = tempdir().unwrap();
        let skills = dir.path().join(".claude/skills/mon-skill");
        std::fs::create_dir_all(&skills).unwrap();
        std::fs::write(skills.join("SKILL.md"), b"instructions").unwrap();
        let vide = dir.path().join(".claude/skills/skill-vide");
        std::fs::create_dir_all(&vide).unwrap();
        let commands = dir.path().join(".claude/commands");
        std::fs::create_dir_all(&commands).unwrap();
        std::fs::write(commands.join("ma-commande.md"), b"prompt").unwrap();

        let out = list_commands(Some(dir.path().to_str().unwrap()));
        let skill = out.iter().find(|c| c.name == "mon-skill").unwrap();
        assert_eq!(
            skill.path.as_deref(),
            Some(skills.join("SKILL.md").to_str().unwrap())
        );
        assert!(!out.iter().any(|c| c.name == "skill-vide"), "pas de SKILL.md ⇒ non invocable");
        let cmd = out.iter().find(|c| c.name == "ma-commande").unwrap();
        assert_eq!(
            cmd.path.as_deref(),
            Some(commands.join("ma-commande.md").to_str().unwrap())
        );
        let builtin = out.iter().find(|c| c.source == "builtin").unwrap();
        assert!(builtin.path.is_none());
    }

    #[test]
    fn project_skills_override_user_skills_with_explicit_scope() {
        let home = tempdir().unwrap();
        let project = home.path().join("Documents/project");
        for root in [home.path(), project.as_path()] {
            for (folder, name) in [(".agents/skills", "shared"), (".codex/skills", "codex-only"), (".claude/skills", "claude-only")] {
                let path = root.join(folder).join(name);
                std::fs::create_dir_all(&path).unwrap();
                std::fs::write(path.join("SKILL.md"), "instructions").unwrap();
            }
        }
        let user = home.path().join(".agents/skills/user-only");
        std::fs::create_dir_all(&user).unwrap();
        std::fs::write(user.join("SKILL.md"), "user").unwrap();
        let out = list_commands_from_roots(Some(home.path()), Some(&project));
        for name in ["shared", "codex-only", "claude-only"] {
            let matches = out.iter().filter(|entry| entry.name == name).collect::<Vec<_>>();
            assert_eq!(matches.len(), 1);
            assert_eq!(matches[0].source, "project");
            assert!(Path::new(matches[0].path.as_ref().unwrap()).starts_with(&project));
        }
        assert_eq!(out.iter().find(|entry| entry.name == "user-only").unwrap().source, "user");
    }
}
