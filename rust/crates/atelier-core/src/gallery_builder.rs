use crate::{ARTIFACT_EXTENSIONS, CoreError, atomic_write_regenerable, is_excluded_dir_path};
use chrono::{DateTime, Local};
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    env, fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    thread,
    time::{Duration, UNIX_EPOCH},
};
use walkdir::{DirEntry, WalkDir};

const SELF_NAME: &str = "figures_index.html";
/// Plafond des vignettes générées D'AVANCE par build (issue #1 : ouvrir un
/// projet de code aux milliers d'images lançait autant de `sips`/`qlmanage`
/// et remplissait `.fig_thumbs/` de milliers de fichiers avant même que le
/// serveur réponde). Les PDF/vidéos passent d'abord (la grille n'a pas
/// d'autre source pour eux), puis les images, les plus récents en tête. Le
/// reste n'est pas perdu : les images sont servies à la demande par la route
/// `/thumb` (la grille ne demande que ce qu'elle affiche) et les PDF/vidéos
/// restants sont repris par les builds suivants.
const EAGER_THUMB_BUDGET: usize = 200;
const SCRIPT_EXTS: &[&str] = &["py", "r", "jl", "sh", "rs"];
const CODE_EXTS: &[&str] = &["py", "r", "jl", "sh", "rs", "tex", "md", "csv", "txt"];
const ARCHIVE_HINTS: &[&str] = &[
    "_archive",
    "menage_",
    "/tmp/",
    "tmp_dir",
    "/tmp",
    "raqdps_tests",
];

/// Copie de sauvegarde (`_archives/…`, `menage_…`, `tmp/…`) : la galerie du
/// Mac la masque par défaut, la passerelle iPhone la signale pour faire de même.
pub fn is_archive_rel(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    ARCHIVE_HINTS.iter().any(|hint| lower.contains(hint))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GalleryRow {
    pub thumb: Option<String>,
    pub code: bool,
    pub name: String,
    pub rel: String,
    pub folder: String,
    pub ext: String,
    pub mtime: u64,
    pub btime: u64,
    pub mdate: String,
    pub bdate: String,
    pub size: u64,
    pub archive: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provenance: Option<Value>,
}

#[derive(Debug, Clone)]
pub struct GalleryBuildOptions {
    pub root: PathBuf,
    pub template: PathBuf,
    pub title: String,
    pub extensions: Option<BTreeSet<String>>,
    pub show_frames: bool,
    pub no_thumbs: bool,
    /// Révision `?v=` des assets UI de la coquille. Le serveur passe son
    /// BUNDLE_HASH pour qu'une mise à jour d'app invalide le cache navigateur
    /// (parité Node `ver: BUNDLE_HASH`) ; None = timestamp du build.
    pub version_tag: Option<String>,
}

#[derive(Debug, Clone)]
pub struct GalleryBuildResult {
    pub count: usize,
    pub index: PathBuf,
    pub data: PathBuf,
}

fn is_frames_dir(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    matches!(n.as_str(), "frames" | "frame")
        || n.ends_with("_frames")
        || n.ends_with("_frame")
        || n.contains("html_frames")
}

fn include_entry(entry: &DirEntry, root: &Path, show_frames: bool) -> bool {
    if entry.path() == root {
        return true;
    }
    if entry.file_type().is_dir() {
        let name = entry.file_name().to_string_lossy();
        if is_excluded_dir_path(entry.path()) {
            return false;
        }
        if !show_frames && is_frames_dir(&name) {
            return false;
        }
    }
    true
}

fn epoch(meta: &fs::Metadata, created: bool) -> u64 {
    let value = if created {
        meta.created()
    } else {
        meta.modified()
    };
    value
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs())
        .unwrap_or_default()
}

/// Date locale « AAAA-MM-JJ HH:MM » (chrono : même résultat sur macOS et Linux).
pub fn local_date(epoch: u64) -> String {
    let time = UNIX_EPOCH + std::time::Duration::from_secs(epoch);
    let date: DateTime<Local> = time.into();
    date.format("%Y-%m-%d %H:%M").to_string()
}

fn normalized_rel(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

pub fn scan(options: &GalleryBuildOptions) -> Result<Vec<GalleryRow>, CoreError> {
    let root = fs::canonicalize(&options.root)?;
    let extensions = options.extensions.clone().unwrap_or_else(|| {
        ARTIFACT_EXTENSIONS
            .iter()
            .map(|ext| (*ext).to_string())
            .collect()
    });
    let mut rows = Vec::new();
    for entry in WalkDir::new(&root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| include_entry(entry, &root, options.show_frames))
        .filter_map(Result::ok)
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name == SELF_NAME || name.starts_with("~$") {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !extensions.contains(&ext) {
            continue;
        }
        let metadata = match entry.metadata() {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        let rel = normalized_rel(&root, path);
        let folder = path
            .parent()
            .map(|parent| normalized_rel(&root, parent))
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| ".".to_string());
        let mtime = epoch(&metadata, false);
        let created = epoch(&metadata, true);
        let btime = if created == 0 { mtime } else { created };
        let archive = is_archive_rel(&rel);
        rows.push(GalleryRow {
            thumb: None,
            code: CODE_EXTS.contains(&ext.as_str()),
            name,
            rel,
            folder,
            ext,
            mtime,
            btime,
            mdate: local_date(mtime),
            bdate: local_date(btime),
            size: metadata.len(),
            archive,
            provenance: None,
        });
    }
    if !options.no_thumbs {
        build_thumbnails(&root, &mut rows);
    }
    rows.sort_by(|a, b| b.mtime.cmp(&a.mtime).then_with(|| a.rel.cmp(&b.rel)));
    Ok(rows)
}

/// Lance `command` et attend au plus `timeout` ; au-delà, tue tout le groupe
/// de processus. Public : la passerelle iPhone (`atelier-remote`) génère ses
/// vignettes avec les mêmes `sips`/`qlmanage` et les mêmes garanties.
pub fn command_success_with_timeout(command: &mut Command, timeout: Duration) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Put thumbnail helpers in their own process group so a timed-out
        // QuickLook/sips subprocess cannot survive its parent.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    let Ok(mut child) = command.spawn() else {
        return false;
    };
    let deadline = std::time::Instant::now() + timeout;
    while std::time::Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(_) => break,
        }
    }
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
    false
}

/// Clé `imgthumb_{clé}.png` d'une image dans `.fig_thumbs/` (chemin
/// canonique, mtime en secondes, largeur 480) — celle de la route `/thumb`
/// de la galerie. Publique pour que la passerelle iPhone relise ce cache.
pub fn image_thumb_key(path: &Path, mtime: u64) -> String {
    let mut hash = Md5::new();
    hash.update(format!("{}:{mtime}:480", path.to_string_lossy()));
    hex::encode(hash.finalize())
}

/// Clé `imgthumb_*` telle que produite par la route HTTP `/thumb` pour un
/// svg à w=480 (`gallery.rs:436-443` : suffixe `:svg-rsvg`, jamais présent
/// dans `image_thumb_key`). Le builder ne génère pas ces vignettes — cette
/// clé sert uniquement à les marquer `live` pour le GC.
pub fn image_thumb_key_svg(path: &Path, mtime: u64) -> String {
    let mut hash = Md5::new();
    hash.update(format!("{}:{mtime}:480:svg-rsvg", path.to_string_lossy()));
    hex::encode(hash.finalize())
}

fn safe_cache_dir(root: &Path) -> Option<PathBuf> {
    let root = fs::canonicalize(root).ok()?;
    let cache = root.join(".fig_thumbs");
    if cache.exists() {
        let metadata = fs::symlink_metadata(&cache).ok()?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return None;
        }
    } else {
        fs::create_dir(&cache).ok()?;
        // Le dossier naît ici : il reçoit aussitôt son avis.
        crate::ensure_data_notice(&root);
    }
    let canonical = fs::canonicalize(&cache).ok()?;
    canonical.starts_with(&root).then_some(canonical)
}

fn regular_file(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .is_ok_and(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
}

/// Compteur process-wide additionné au nonce temporel. Le pool de
/// travailleurs de `build_thumbnails` appelle `temporary_output` depuis
/// plusieurs threads : deux appels dans le même tick de `SystemTime::now()`
/// (pid constant par process) produisaient le même nom de répertoire — vécu
/// en revue — et le second `fs::create_dir` échouait silencieusement,
/// faisant no-op tout le job (pas de commande, pas de cible, pas de
/// `.fail`). Le `fetch_add` rend chaque nom unique même en cas de collision
/// de tick.
static TEMPORARY_OUTPUT_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn temporary_output(suffix: &str) -> Option<(PathBuf, PathBuf)> {
    let nonce = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let sequence = TEMPORARY_OUTPUT_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let directory = env::temp_dir().join(format!(
        "atelier-thumb-{}-{nonce}-{sequence}",
        std::process::id()
    ));
    fs::create_dir(&directory).ok()?;
    let output = directory.join(format!("output.{suffix}"));
    Some((directory, output))
}

/// Travail de génération d'une vignette manquante, collecté par la passe
/// séquentielle de registration et consommé par le pool de travailleurs.
/// Un job par CLÉ (dédupliqué avant l'enfilage) : deux rows qui partagent le
/// même fichier canonique ne doivent jamais écrire concurremment la même
/// cible.
enum ThumbJob {
    Pdf {
        source: PathBuf,
        target: PathBuf,
        failed: PathBuf,
        name: String,
    },
    Image {
        source: PathBuf,
        target: PathBuf,
    },
}

/// Exécute un job de vignette (spawn atelier-pdf/qlmanage/sips, danse du dossier
/// temporaire, marqueur `.fail`) — identique branche par branche à l'ancien
/// code séquentiel, seulement extrait pour être appelable depuis un
/// travailleur du pool.
fn run_thumb_job(job: &ThumbJob) {
    match job {
        ThumbJob::Pdf {
            source,
            target,
            failed,
            name,
        } => {
            if let Some((temporary, _)) = temporary_output("png") {
                // PDF : `atelier-pdf thumb` (PDFium), qui n'affiche rien
                // dans le Dock ; `qlmanage` y montrait son icône à chaque
                // PDF recompilé. Les vidéos restent à Quick Look.
                let is_pdf = source
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"));
                let command = if is_pdf {
                    atelier_pdf::tool::Thumbnailer::locate()
                        .map(|tool| tool.command(source, &temporary, 480))
                } else {
                    let mut command = Command::new("qlmanage");
                    command.args(["-t", "-s", "480", "-o"]).arg(&temporary).arg(source);
                    Some(command)
                };
                let ok = command.is_some_and(|mut command| {
                    command_success_with_timeout(
                        command
                            .stdin(std::process::Stdio::null())
                            .stdout(std::process::Stdio::null())
                            .stderr(std::process::Stdio::null()),
                        Duration::from_secs(15),
                    )
                });
                let produced = temporary.join(format!("{name}.png"));
                if ok && produced.is_file() {
                    let _ = fs::rename(produced, target);
                } else {
                    let marker = temporary.join("failed");
                    if fs::write(&marker, []).is_ok() {
                        let _ = fs::rename(marker, failed);
                    }
                }
                let _ = fs::remove_dir_all(temporary);
            }
        }
        ThumbJob::Image { source, target } => {
            if let Some((temporary, output)) = temporary_output("png") {
                let ok = command_success_with_timeout(
                    Command::new("sips")
                        .args(["-Z", "480", "-s", "format", "png"])
                        .arg(source)
                        .arg("--out")
                        .arg(&output)
                        .stdout(std::process::Stdio::null())
                        .stderr(std::process::Stdio::null()),
                    Duration::from_secs(20),
                );
                if ok && regular_file(&output) {
                    let _ = fs::rename(&output, target);
                }
                let _ = fs::remove_dir_all(temporary);
            }
        }
    }
}

fn build_thumbnails(root: &Path, rows: &mut [GalleryRow]) {
    build_thumbnails_with_budget(root, rows, EAGER_THUMB_BUDGET);
}

fn build_thumbnails_with_budget(root: &Path, rows: &mut [GalleryRow], budget: usize) {
    let Some(thumbs) = safe_cache_dir(root) else {
        return;
    };

    // (a) Passe séquentielle de registration : calcule les clés, marque
    // `live` pour TOUTES les extensions (svg/html compris — le GC ne
    // connaît que cet ensemble) et collecte les jobs de génération
    // manquants, dédupliqués par cible (= par clé).
    let mut live = BTreeSet::new();
    // (priorité, mtime, job) : 0 = pdf/vidéo, 1 = image — trié puis tronqué
    // au budget après la registration, qui, elle, reste complète (GC).
    let mut jobs: Vec<(u8, u64, ThumbJob)> = Vec::new();
    let mut queued_targets: BTreeSet<PathBuf> = BTreeSet::new();
    for row in rows.iter() {
        let source = root.join(&row.rel);
        if matches!(row.ext.as_str(), "pdf" | "mp4" | "m4v" | "mov" | "webm") {
            let key = stable_thumb_key(&row.rel, row.mtime);
            live.insert(key.clone());
            let target = thumbs.join(format!("{key}.png"));
            let failed = thumbs.join(format!("{key}.fail"));
            if !regular_file(&target) && !regular_file(&failed) && queued_targets.insert(target.clone()) {
                jobs.push((
                    0,
                    row.mtime,
                    ThumbJob::Pdf {
                        source,
                        target,
                        failed,
                        name: row.name.clone(),
                    },
                ));
            }
        } else if matches!(row.ext.as_str(), "png" | "jpg" | "jpeg") {
            let canonical = fs::canonicalize(&source).unwrap_or(source.clone());
            let key = image_thumb_key(&canonical, row.mtime);
            // le GC ne connaît que `live` : sans cette insertion, TOUTE
            // vignette d'image serait orpheline de naissance (652 Mo mesurés
            // le 2026-08-28 sur le projet Albedo)
            live.insert(format!("imgthumb_{key}"));
            let target = thumbs.join(format!("imgthumb_{key}.png"));
            if !regular_file(&target) && queued_targets.insert(target.clone()) {
                jobs.push((1, row.mtime, ThumbJob::Image { source, target }));
            }
        } else if row.ext == "svg" {
            // le builder ne génère pas les vignettes svg (rsvg-convert reste
            // à la demande dans la route /thumb) : on enregistre seulement la
            // clé de la route pour que le GC ne supprime pas une vignette
            // svg activement affichée par la grille (w=480, suffixe
            // `:svg-rsvg` — cf. gallery.rs:436-443)
            let canonical = fs::canonicalize(&source).unwrap_or(source.clone());
            let key = image_thumb_key_svg(&canonical, row.mtime);
            live.insert(format!("imgthumb_{key}"));
        } else if matches!(row.ext.as_str(), "html" | "htm") {
            // la route /thumb rend les HTML via Chrome headless (gallery.rs)
            // avec la clé image standard (pas de suffixe, comme png/jpg) —
            // les enregistrer vivantes, sinon le GC les churn à chaque rescan
            let canonical = fs::canonicalize(&source).unwrap_or(source.clone());
            live.insert(format!("imgthumb_{}", image_thumb_key(&canonical, row.mtime)));
        }
    }

    // (b) Passe parallèle d'exécution : pool borné à 2-4 travailleurs qui
    // consomment la file de jobs. Chaque job écrit son résultat directement
    // sur son fichier cible (dédupliqué à l'étape (a), donc jamais deux
    // travailleurs sur la même cible) — la passe (c) relit ces fichiers.
    jobs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| b.1.cmp(&a.1)));
    jobs.truncate(budget);
    if !jobs.is_empty() {
        let queue: Mutex<VecDeque<ThumbJob>> =
            Mutex::new(jobs.into_iter().map(|(_, _, job)| job).collect());
        let workers = thread::available_parallelism()
            .map(|n| n.get().clamp(2, 4))
            .unwrap_or(2);
        thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| {
                    loop {
                        let job = queue.lock().unwrap().pop_front();
                        let Some(job) = job else { break };
                        run_thumb_job(&job);
                    }
                });
            }
        });
    }

    // (c) Passe séquentielle de réapplication : relit les cibles (écrites
    // par (b), ou déjà présentes avant même la registration) pour poser
    // `row.thumb` — identique à l'ancien comportement où chaque row
    // consultait sa propre cible après tentative de génération.
    for row in rows.iter_mut() {
        if matches!(row.ext.as_str(), "pdf" | "mp4" | "m4v" | "mov" | "webm") {
            let key = stable_thumb_key(&row.rel, row.mtime);
            let target = thumbs.join(format!("{key}.png"));
            if regular_file(&target) {
                row.thumb = Some(format!(".fig_thumbs/{key}.png"));
            }
        }
    }

    // GC final : inchangé, exécuté après la jointure du pool.
    if let Ok(entries) = fs::read_dir(&thumbs) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let key = name
                .strip_suffix(".png")
                .or_else(|| name.strip_suffix(".fail"));
            if regular_file(&entry.path())
                && key.is_some_and(|key| {
                    // accepte les deux formes de stem : les vignettes pdf/vidéo
                    // (32 hex nus) et les vignettes d'image (`imgthumb_` + 32 hex)
                    let hash = key.strip_prefix("imgthumb_").unwrap_or(key);
                    hash.len() == 32
                        && hash.chars().all(|c| c.is_ascii_hexdigit())
                        && !live.contains(key)
                })
            {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

fn git_commit(root: &Path) -> Option<String> {
    let output = Command::new("git")
        .args(["-C", root.to_str()?, "rev-parse", "--short", "HEAD"])
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_string())
}

pub fn enrich_provenance(rows: &mut [GalleryRow], root: &Path) {
    let manifest: Map<String, Value> = fs::read(root.join(".atelier-provenance.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|raw| raw.get("artifacts").cloned().or(Some(raw)))
        .and_then(|raw| raw.as_object().cloned())
        .unwrap_or_default();
    let mut scripts = BTreeMap::<String, Vec<String>>::new();
    for row in rows
        .iter()
        .filter(|row| SCRIPT_EXTS.contains(&row.ext.as_str()))
    {
        let stem = Path::new(&row.rel)
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_string();
        scripts.entry(stem).or_default().push(row.rel.clone());
    }
    let commit = git_commit(root);
    for row in rows {
        let mut provenance = manifest.get(&row.rel).and_then(Value::as_object).cloned();
        if let Some(map) = provenance.as_mut() {
            let valid = map
                .get("command")
                .and_then(Value::as_array)
                .is_some_and(|args| {
                    !args.is_empty()
                        && args.len() <= 32
                        && args.iter().all(|arg| {
                            arg.as_str()
                                .is_some_and(|text| !text.is_empty() && text.len() <= 2000)
                        })
                });
            if map.contains_key("command") && !valid {
                map.remove("command");
            }
            map.insert("confidence".into(), json!("declared"));
        } else if !SCRIPT_EXTS.contains(&row.ext.as_str()) {
            let stem = Path::new(&row.rel)
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or_default();
            if let Some(candidates) = scripts.get(stem).filter(|items| items.len() == 1) {
                provenance = Some(Map::from_iter([
                    ("generator".into(), json!(candidates[0])),
                    ("confidence".into(), json!("same-stem")),
                ]));
            }
        }
        if let Some(mut map) = provenance {
            if let Some(commit) = commit.as_ref() {
                map.entry("gitCommit").or_insert_with(|| json!(commit));
            }
            row.provenance = Some(Value::Object(map));
        }
    }
}

fn favorites(root: &Path) -> Vec<String> {
    let Some(home) = env::var_os("HOME") else {
        return Vec::new();
    };
    let directory = PathBuf::from(home).join(".cmux-favorites");
    let mut result = BTreeSet::new();
    if let Ok(entries) = fs::read_dir(directory) {
        for entry in entries.flatten() {
            if let Ok(target) = fs::canonicalize(entry.path())
                && target.starts_with(root)
            {
                result.insert(normalized_rel(root, &target));
            }
        }
    }
    result.into_iter().collect()
}

fn html_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn js_escape(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('\'', "\\'")
        .replace('\n', "\\n")
        .replace('\r', "")
        .replace("</", "<\\/")
}

pub fn build(options: &GalleryBuildOptions) -> Result<GalleryBuildResult, CoreError> {
    let root = fs::canonicalize(&options.root)?;
    let mut rows = scan(options)?;
    enrich_provenance(&mut rows, &root);
    let folders: Vec<String> = rows
        .iter()
        .map(|row| row.folder.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let favs = favorites(&root);
    let now = Local::now();
    let generated = now.format("%Y-%m-%d %H:%M").to_string();
    let version = options
        .version_tag
        .clone()
        .filter(|tag| !tag.is_empty())
        .unwrap_or_else(|| now.timestamp().to_string());
    let wordmark = html_escape(if options.title.is_empty() {
        "Atelier"
    } else {
        &options.title
    });
    let project = html_escape(
        root.file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("project"),
    );
    let template = fs::read_to_string(&options.template)?;
    let json_rows = serde_json::to_string(&rows)?.replace("</", "<\\/");
    let json_folders = serde_json::to_string(&folders)?.replace("</", "<\\/");
    let json_favs = serde_json::to_string(&favs)?.replace("</", "<\\/");
    let html = template
        .replace("__TITLE__", &format!("{wordmark} · {project}"))
        .replace("__WORDMARK__", &wordmark)
        .replace("__PROJECT__", &project)
        .replace("__COUNT__", &rows.len().to_string())
        .replace("__GEN__", &generated)
        .replace("__VER__", &version)
        .replace("__DATA__", &json_rows)
        .replace("__FOLDERS__", &json_folders)
        .replace("__FAVS__", &json_favs)
        .replace("__ROOT__", &js_escape(&root.to_string_lossy()));
    if html.matches("</script>").count() != template.matches("</script>").count() {
        return Err(CoreError::Io(std::io::Error::other(
            "generated script boundary mismatch",
        )));
    }
    let index = root.join(SELF_NAME);
    atomic_write_regenerable(&index, html.as_bytes())?;
    let payload = json!({
        "files": rows, "folders": folders, "favs": favs,
        "root": root, "title": format!("{wordmark} · {project}"),
        "wordmark": wordmark, "project": project, "count": rows.len(),
        "countLabel": rows.len().to_string(), "gen": generated, "ver": version,
    });
    let data = root.join("figures_data.json");
    let mut encoded = serde_json::to_vec(&payload)?;
    encoded.push(b'\n');
    atomic_write_regenerable(&data, &encoded)?;
    Ok(GalleryBuildResult {
        count: rows.len(),
        index,
        data,
    })
}

/// Coquille « live » (parité Node `serveLiveShell`) : le template rempli SANS
/// données inline (`__DATA__` = null → le client fetch /data). Sert `/` et
/// `/figures_index.html` depuis la mémoire du serveur — jamais le fichier
/// disque, qu'un autre outil (cmux sur le même projet) peut écraser avec SON
/// template aux assets incompatibles.
pub fn render_live_shell(options: &GalleryBuildOptions) -> Result<String, CoreError> {
    let root = fs::canonicalize(&options.root)?;
    let version = options
        .version_tag
        .clone()
        .filter(|tag| !tag.is_empty())
        .unwrap_or_else(|| Local::now().timestamp().to_string());
    let wordmark = html_escape(if options.title.is_empty() {
        "Atelier"
    } else {
        &options.title
    });
    let project = html_escape(
        root.file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("project"),
    );
    let template = fs::read_to_string(&options.template)?;
    let html = template
        .replace("__TITLE__", &format!("{wordmark} · {project}"))
        .replace("__WORDMARK__", &wordmark)
        .replace("__PROJECT__", &project)
        .replace("__COUNT__", "0")
        .replace("__GEN__", "")
        .replace("__VER__", &version)
        .replace("__DATA__", "null")
        .replace("__FOLDERS__", "[]")
        .replace("__FAVS__", "[]")
        .replace("__ROOT__", &js_escape(&root.to_string_lossy()));
    if html.matches("</script>").count() != template.matches("</script>").count() {
        return Err(CoreError::Io(std::io::Error::other(
            "generated script boundary mismatch",
        )));
    }
    Ok(html)
}

pub fn parse_extensions(value: Option<&str>) -> Option<BTreeSet<String>> {
    value
        .map(|raw| {
            raw.split(|c: char| c == ',' || c.is_whitespace())
                .filter(|item| !item.is_empty())
                .map(|item| item.trim_start_matches('.').to_ascii_lowercase())
                .collect()
        })
        .filter(|set: &BTreeSet<String>| !set.is_empty())
}

/// Clé `{clé}.png` d'un PDF ou d'une vidéo dans `.fig_thumbs/` (chemin
/// relatif à la racine canonique, mtime en secondes).
pub fn stable_thumb_key(rel: &str, mtime: u64) -> String {
    let mut hash = Md5::new();
    hash.update(format!("{rel}:{mtime}"));
    hex::encode(hash.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static FIXTURE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    fn fixture() -> PathBuf {
        let root = env::temp_dir().join(format!(
            "atelier-rust-builder-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            FIXTURE_SEQUENCE.fetch_add(1, Ordering::Relaxed),
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn temporary_output_is_unique_across_rapid_successive_calls() {
        // Régression : deux appels dans le même tick de `SystemTime::now()`
        // (même pid) produisaient jadis le même nom de répertoire — un
        // scénario réaliste dans le pool de travailleurs de
        // `build_thumbnails`. Le compteur `TEMPORARY_OUTPUT_SEQ` garantit
        // l'unicité même sans écart temporel mesurable entre les appels.
        let mut directories = std::collections::BTreeSet::new();
        for _ in 0..64 {
            let (directory, _) = temporary_output("png").expect("création du dossier temporaire");
            assert!(
                directories.insert(directory.clone()),
                "deux appels rapprochés ont produit le même dossier temporaire : {directory:?}"
            );
            let _ = fs::remove_dir_all(directory);
        }
    }

    #[test]
    fn native_builder_scans_and_escapes_project_data() {
        let root = fixture();
        fs::write(root.join("plot.png"), b"png").unwrap();
        fs::write(root.join("plot.py"), b"print('ok')").unwrap();
        fs::write(root.join("main.rs"), b"fn main() {}").unwrap();
        fs::create_dir_all(root.join("node_modules")).unwrap();
        fs::write(root.join("node_modules/ignored.png"), b"ignored").unwrap();
        let template = root.join("template.shell");
        fs::write(
            &template,
            "<script>const rows=__DATA__;const root='__ROOT__'</script>__COUNT__",
        )
        .unwrap();
        let result = build(&GalleryBuildOptions {
            version_tag: None,
            root: root.clone(),
            template,
            title: "Atelier".into(),
            extensions: None,
            show_frames: false,
            no_thumbs: true,
        })
        .unwrap();
        assert_eq!(result.count, 3);
        let payload: Value = serde_json::from_slice(&fs::read(&result.data).unwrap()).unwrap();
        let files = payload["files"].as_array().unwrap();
        assert!(files.iter().any(|row| row["rel"] == "plot.png"));
        let rust = files.iter().find(|row| row["rel"] == "main.rs").unwrap();
        assert_eq!(rust["code"], true);
        assert!(!files.iter().any(|row| row["rel"] == "ignored.png"));
        let png = files.iter().find(|row| row["rel"] == "plot.png").unwrap();
        assert_eq!(png["provenance"]["generator"], "plot.py");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn scan_lists_plain_text_with_a_preview() {
        // Thierry 2026-11-24 : les .txt apparaissent dans la galerie (type
        // « Texte ») avec l'aperçu de leurs premières lignes, comme le code.
        let root = fixture();
        fs::write(root.join("notes_terrain.txt"), b"Glacier Saskatchewan, 12 juillet").unwrap();
        let rows = scan(&GalleryBuildOptions {
            version_tag: None,
            root: root.clone(),
            template: root.join("unused"),
            title: "Atelier".into(),
            extensions: None,
            show_frames: false,
            no_thumbs: true,
        })
        .unwrap();
        let note = rows.iter().find(|row| row.rel == "notes_terrain.txt").expect(".txt indexé");
        assert_eq!(note.ext, "txt");
        assert!(note.code, "aperçu texte sur la carte");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn scan_skips_code_project_dependencies() {
        // issue #1 : ouvrir un projet de code scannait (et vignettait) les
        // images de ses dépendances et environnements virtuels
        let root = fixture();
        for (dir, file) in [
            ("figures", "fig.png"),
            ("environment", "map.png"),
            ("env/lib/python3.12/site-packages/matplotlib", "icon.png"),
            (".venv-py311/lib", "logo.png"),
            ("venv/lib", "logo.png"),
            ("ios/Pods/Charts", "chart.png"),
            (".cache/pip", "wheel.png"),
        ] {
            fs::create_dir_all(root.join(dir)).unwrap();
            fs::write(root.join(dir).join(file), b"png").unwrap();
        }
        fs::write(root.join("env/pyvenv.cfg"), "home = /usr/bin\n").unwrap();
        let rows = scan(&GalleryBuildOptions {
            version_tag: None,
            root: root.clone(),
            template: root.join("unused"),
            title: "Atelier".into(),
            extensions: None,
            show_frames: false,
            no_thumbs: true,
        })
        .unwrap();
        let mut rels: Vec<&str> = rows.iter().map(|row| row.rel.as_str()).collect();
        rels.sort();
        assert_eq!(rels, vec!["environment/map.png", "figures/fig.png"]);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn declared_commands_are_argv_only() {
        let root = fixture();
        fs::write(root.join("figure.svg"), b"<svg/>").unwrap();
        fs::write(
            root.join(".atelier-provenance.json"),
            r#"{"figure.svg":{"command":"rm -rf /","generator":"safe.py"}}"#,
        )
        .unwrap();
        let mut rows = vec![GalleryRow {
            thumb: None,
            code: false,
            name: "figure.svg".into(),
            rel: "figure.svg".into(),
            folder: ".".into(),
            ext: "svg".into(),
            mtime: 0,
            btime: 0,
            mdate: String::new(),
            bdate: String::new(),
            size: 0,
            archive: false,
            provenance: None,
        }];
        enrich_provenance(&mut rows, &root);
        assert!(
            rows[0]
                .provenance
                .as_ref()
                .unwrap()
                .get("command")
                .is_none()
        );
        let _ = fs::remove_dir_all(root);
    }
}

#[cfg(test)]
mod thumbs_gc_tests {
    use super::*;

    fn hex32(c: char) -> String {
        std::iter::repeat(c).take(32).collect()
    }

    /// Construit une `GalleryRow` minimale pour les tests de GC — seuls
    /// `rel`/`name`/`ext`/`mtime` importent pour `build_thumbnails`.
    fn gallery_row_for_test(name: &str, ext: &str, mtime: u64) -> GalleryRow {
        GalleryRow {
            thumb: None,
            code: false,
            name: name.into(),
            rel: name.into(),
            folder: ".".into(),
            ext: ext.into(),
            mtime,
            btime: mtime,
            mdate: String::new(),
            bdate: String::new(),
            size: 0,
            archive: false,
            provenance: None,
        }
    }

    #[test]
    fn gc_reclaims_orphan_image_thumbs() {
        let dir = tempfile::tempdir().unwrap();
        let thumbs = dir.path().join(".fig_thumbs");
        std::fs::create_dir(&thumbs).unwrap();
        let orphan = thumbs.join(format!("imgthumb_{}.png", hex32('a')));
        std::fs::write(&orphan, b"png").unwrap();
        let mut rows: Vec<GalleryRow> = Vec::new();
        build_thumbnails(dir.path(), &mut rows);
        assert!(
            !orphan.exists(),
            "une vignette d'image sans figure vivante doit être collectée"
        );
    }

    #[test]
    fn gc_keeps_live_image_thumbs() {
        let dir = tempfile::tempdir().unwrap();
        let thumbs = dir.path().join(".fig_thumbs");
        std::fs::create_dir(&thumbs).unwrap();
        let source = dir.path().join("fig.png");
        std::fs::write(&source, b"png").unwrap();
        let mtime = std::fs::metadata(&source)
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let canonical = std::fs::canonicalize(&source).unwrap();
        let key = image_thumb_key(&canonical, mtime);
        let live = thumbs.join(format!("imgthumb_{key}.png"));
        std::fs::write(&live, b"png").unwrap();
        // construire la row comme le scan le ferait
        let mut rows = vec![gallery_row_for_test("fig.png", "png", mtime)];
        build_thumbnails(dir.path(), &mut rows);
        assert!(
            live.exists(),
            "la vignette de la figure vivante doit survivre au GC"
        );
    }

    #[test]
    fn gc_keeps_live_svg_thumbs_from_the_route() {
        // Le builder ne génère jamais de vignette svg (rsvg-convert reste
        // dans la route /thumb à la demande) mais doit quand même marquer
        // `live` la clé que la route produit (w=480, suffixe `:svg-rsvg`)
        // sinon le GC supprime, à chaque rescan, la vignette d'un svg
        // activement affiché par la grille.
        let dir = tempfile::tempdir().unwrap();
        let thumbs = dir.path().join(".fig_thumbs");
        std::fs::create_dir(&thumbs).unwrap();
        let source = dir.path().join("fig.svg");
        std::fs::write(&source, b"<svg/>").unwrap();
        let mtime = std::fs::metadata(&source)
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let canonical = std::fs::canonicalize(&source).unwrap();
        let key = image_thumb_key_svg(&canonical, mtime);
        let live = thumbs.join(format!("imgthumb_{key}.png"));
        std::fs::write(&live, b"png").unwrap();
        // construire la row comme le scan le ferait
        let mut rows = vec![gallery_row_for_test("fig.svg", "svg", mtime)];
        build_thumbnails(dir.path(), &mut rows);
        assert!(
            live.exists(),
            "la vignette svg produite par la route /thumb doit survivre au GC"
        );
    }

    #[test]
    fn gc_keeps_live_html_thumbs_from_the_route() {
        // La route /thumb rend les HTML via Chrome headless avec la clé
        // image standard (pas de suffixe — gallery.rs, branche "html" | "htm"
        // partage le même format que png/jpg). Le builder ne génère pas ces
        // vignettes lui-même mais doit marquer `live` la clé de la route,
        // sinon chaque rescan supprime la vignette et force un respawn Chrome.
        let dir = tempfile::tempdir().unwrap();
        let thumbs = dir.path().join(".fig_thumbs");
        std::fs::create_dir(&thumbs).unwrap();
        let source = dir.path().join("fig.html");
        std::fs::write(&source, b"<html></html>").unwrap();
        let mtime = std::fs::metadata(&source)
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let canonical = std::fs::canonicalize(&source).unwrap();
        let key = image_thumb_key(&canonical, mtime);
        let live = thumbs.join(format!("imgthumb_{key}.png"));
        std::fs::write(&live, b"png").unwrap();
        // construire la row comme le scan le ferait
        let mut rows = vec![gallery_row_for_test("fig.html", "html", mtime)];
        build_thumbnails(dir.path(), &mut rows);
        assert!(
            live.exists(),
            "la vignette html produite par la route /thumb doit survivre au GC"
        );
    }

    #[test]
    fn eager_thumbnails_are_capped_pdf_first_most_recent_first() {
        // issue #1 : un build ne lance plus qu'un nombre borné de
        // générations. Les sources n'existent pas : chaque tentative laisse
        // un marqueur `.fail` (qlmanage absent ou en échec), ce qui rend les
        // jobs réellement lancés observables sans vrai PDF.
        let dir = tempfile::tempdir().unwrap();
        let thumbs = dir.path().join(".fig_thumbs");
        std::fs::create_dir(&thumbs).unwrap();
        let mut rows = vec![
            gallery_row_for_test("recent.png", "png", 9_000),
            gallery_row_for_test("old.pdf", "pdf", 1_000),
            gallery_row_for_test("new.pdf", "pdf", 3_000),
            gallery_row_for_test("mid.pdf", "pdf", 2_000),
        ];
        build_thumbnails_with_budget(dir.path(), &mut rows, 2);
        let attempted = |name: &str, mtime: u64| {
            let key = stable_thumb_key(name, mtime);
            thumbs.join(format!("{key}.fail")).exists()
                || thumbs.join(format!("{key}.png")).exists()
        };
        assert!(attempted("new.pdf", 3_000));
        assert!(attempted("mid.pdf", 2_000));
        assert!(
            !attempted("old.pdf", 1_000),
            "au-delà du budget, repris au build suivant"
        );
        let images = std::fs::read_dir(&thumbs)
            .unwrap()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().starts_with("imgthumb_"))
            .count();
        assert_eq!(
            images, 0,
            "les PDF passent avant les images, servies à la demande par /thumb"
        );
    }

    #[test]
    fn gc_respects_existing_fail_markers_and_skips_generation() {
        // Trois rows pdf avec un marqueur `.fail` déjà présent : le
        // découpage en passes (registration séquentielle / exécution
        // parallèle / réapplication séquentielle) ne doit ni tenter de
        // génération (aucune commande qlmanage lancée — le test n'a même
        // pas besoin d'un vrai pdf), ni casser le GC : les marqueurs `.fail`
        // doivent survivre (leur clé est vivante) et un orphelin sans row
        // correspondante doit toujours être collecté — exactement comme
        // avant le découpage.
        let dir = tempfile::tempdir().unwrap();
        let thumbs = dir.path().join(".fig_thumbs");
        std::fs::create_dir(&thumbs).unwrap();

        let mut rows = Vec::new();
        let mut fail_markers = Vec::new();
        for (index, name) in ["a.pdf", "b.pdf", "c.pdf"].iter().enumerate() {
            let mtime = 1_000 + index as u64;
            let row = gallery_row_for_test(name, "pdf", mtime);
            let key = stable_thumb_key(&row.rel, row.mtime);
            let failed = thumbs.join(format!("{key}.fail"));
            std::fs::write(&failed, []).unwrap();
            fail_markers.push(failed);
            rows.push(row);
        }

        let orphan = thumbs.join(format!("{}.png", hex32('f')));
        std::fs::write(&orphan, b"png").unwrap();

        build_thumbnails(dir.path(), &mut rows);

        for marker in &fail_markers {
            assert!(
                marker.exists(),
                "un marqueur .fail existant ne doit pas être touché par le GC"
            );
        }
        for row in &rows {
            assert!(
                row.thumb.is_none(),
                "aucune génération ne doit être tentée quand un .fail existe déjà"
            );
        }
        assert!(
            !orphan.exists(),
            "l'orphelin sans row vivante doit toujours être collecté par le GC"
        );
    }
}
