//! Phase 4 — LaTeX, PDF, annotations documentaires, export PNG.
//!
//! Outils externes en argv séparé (jamais de shell) : latexmk/tectonic,
//! rsvg-convert, ruff. Chemins pinnés sous le projet. SyncTeX est lu en Rust
//! (`crate::synctex`) : plus besoin de la CLI `synctex` de MacTeX.

mod pdf_writes;
mod tex_outputs;

pub(crate) use pdf_writes::PdfWrites;

use atelier_core::{atomic_write, find_tex_root, pdf_annots, safe_project_path};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::process::Command;

use crate::{
    AppState, request_allowed,
    tex_fault::{self, Explained, Fault},
    tex_log::{self, Severity},
};

// ---------------------------------------------------------------------------
// Tool discovery
// ---------------------------------------------------------------------------

fn which(bin: &str) -> Option<PathBuf> {
    std::process::Command::new("which")
        .arg(bin)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

/// Ordre de fallback : MacTeX → PATH → TeX Live de l'installeur officiel
/// (Linux, hors PATH de l'app) → (compile) tectonic.
fn latexmk_bin() -> Option<PathBuf> {
    const FIXED: &str = "/Library/TeX/texbin/latexmk";
    if Path::new(FIXED).is_file() {
        return Some(PathBuf::from(FIXED));
    }
    which("latexmk").or_else(|| {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        atelier_integrations::tectonic::tex_bin_dirs(home.as_deref())
            .into_iter()
            .map(|dir| dir.join("latexmk"))
            .find(|path| path.is_file())
    })
}

/// PATH de la compilation : le dossier de latexmk en tête, pour qu'il
/// trouve pdflatex, biber et les autres outils de la même TeX Live même
/// quand ce dossier n'est pas dans le PATH de l'app.
fn path_with(dir: &Path) -> std::ffi::OsString {
    let rest = std::env::var_os("PATH").unwrap_or_default();
    std::env::join_paths(std::iter::once(dir.to_path_buf()).chain(std::env::split_paths(&rest)))
        .unwrap_or(rest)
}

fn tectonic_bin() -> Option<PathBuf> {
    which("tectonic")
}

fn json_error(status: StatusCode, message: impl Into<String>) -> axum::response::Response {
    (status, Json(json!({"error": message.into()}))).into_response()
}

/// Neutralise l'injection d'options argv pour latexmk/tectonic (plan 063,
/// finding SEC-07) : un nom de fichier commençant par `-` (ex. `-evil.tex`)
/// serait interprété comme une option par les deux outils plutôt qu'un nom
/// de fichier. `current_dir` est déjà posé sur `cwd` ; préfixer `./` suffit à
/// lever l'ambiguïté pour n'importe quel basename, y compris hostile.
fn prefix_argv_basename(basename: &str) -> String {
    format!("./{basename}")
}

/// Ceinture-bretelles au-dessus de `prefix_argv_basename` (qui suffirait déjà
/// seul à neutraliser l'injection) : refuse explicitement, avec un message
/// clair, tout basename commençant par `-` avant même de construire l'argv.
fn safe_argv_basename(basename: &str) -> Result<String, String> {
    if basename.starts_with('-') {
        return Err(format!(
            "nom de fichier invalide (commence par '-'): {basename}"
        ));
    }
    Ok(prefix_argv_basename(basename))
}

fn project_rel(root: &Path, full: &Path) -> String {
    full.strip_prefix(root)
        .unwrap_or(full)
        .to_string_lossy()
        .replace('\\', "/")
}

// ---------------------------------------------------------------------------
// POST /compile
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct CompileBody {
    path: String,
    #[serde(default)]
    force: bool,
}

#[derive(Default)]
struct CompileQueue {
    pending: bool,
    force: bool,
}

struct CompileFlight {
    queue: std::sync::Mutex<CompileQueue>,
    result: tokio::sync::watch::Sender<Option<Value>>,
    /// Date du PDF au départ de la compilation (`None` : pas encore de PDF),
    /// servie par `/statfile` tant qu'elle tourne (`frozen_pdf_mtime`).
    pdf_mtime_before: Option<f64>,
}

/// latexmk réécrit le PDF à chaque passe de pdflatex, et un aperçu qui suit
/// sa date (`/statfile`, toutes les 2,5 s) rechargeait alors un fichier à
/// moitié écrit : PDF tronqué, message d'erreur, ou deux rechargements de
/// suite. Tant qu'une compilation lancée ici tourne, `/statfile` répond avec
/// la date d'avant ; l'aperçu ne voit qu'un changement, une fois le PDF
/// complet. `Some(None)` : compilation en cours et pas encore de PDF.
pub(crate) fn frozen_pdf_mtime(pdf: &Path) -> Option<Option<f64>> {
    let flights = compile_flights().lock().unwrap_or_else(|e| e.into_inner());
    flights.iter().find_map(|(root, flight)| {
        let flight = flight.upgrade()?;
        (flight.result.borrow().is_none() && root.with_extension("pdf") == pdf)
            .then_some(flight.pdf_mtime_before)
    })
}

/// One live worker per canonical root, shared by every editor/PDF tab.
/// Requests arriving during a pass are folded into one incremental follow-up:
/// edits saved during latexmk are checked again before any waiter is released.
fn compile_flights()
-> &'static std::sync::Mutex<std::collections::HashMap<PathBuf, std::sync::Weak<CompileFlight>>> {
    static FLIGHTS: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<PathBuf, std::sync::Weak<CompileFlight>>>,
    > = std::sync::OnceLock::new();
    FLIGHTS.get_or_init(Default::default)
}

// ---------------------------------------------------------------------------
// Compilation vivante : passe et page en cours, lues dans le flux de latexmk
// ---------------------------------------------------------------------------

/// Où en est une compilation : l'éditeur affiche « passe 2 · page 14 » au lieu
/// d'un compteur de secondes muet.
#[derive(Clone, Debug, Default, PartialEq)]
struct CompileProgress {
    /// Passe de TeX en cours (1 = première ; 0 avant le premier passage).
    pass: u32,
    /// Dernière page expédiée par la passe en cours.
    page: u32,
    /// `tex`, `bib` (bibtex/biber) ou `index` (makeindex).
    stage: &'static str,
}

impl CompileProgress {
    /// Ligne que le compilateur n'a pas finie : TeX y ajoute ses pages une à
    /// une (`[12] [13]`), et ne passe à la suivante qu'après un millier de
    /// caractères.
    fn glimpse(&mut self, unfinished: &str) {
        if let Some(page) = last_shipped_page(unfinished) {
            self.pass = self.pass.max(1);
            self.page = self.page.max(page);
        }
    }

    /// Une ligne du terminal de latexmk ou de tectonic. Les passes viennent des
    /// annonces de règle ; les pages, des marqueurs `[N` que TeX imprime à
    /// chaque page expédiée (et vide aussitôt sur le terminal).
    fn advance(&mut self, line: &str) {
        let rule = line
            .split_once("Run number ")
            .and_then(|(_, rest)| rest.split_once(" of rule '"))
            .map(|(_, rule)| rule.trim_end_matches(['\'', '\r']).to_ascii_lowercase());
        let tectonic = line.strip_prefix("note: ").map(str::to_ascii_lowercase);
        let stage = match (rule.as_deref(), tectonic.as_deref()) {
            (Some(r), _) if r.starts_with("bibtex") || r.starts_with("biber") => Some("bib"),
            (Some(r), _) if r.starts_with("makeindex") || r.starts_with("makeglossaries") => {
                Some("index")
            }
            (Some(r), _) if r.contains("latex") || r.contains("xetex") || r.contains("luatex") => {
                Some("tex")
            }
            (_, Some(t)) if t.starts_with("running bibtex") || t.starts_with("running biber") => {
                Some("bib")
            }
            (_, Some(t)) if t.starts_with("running tex") || t.starts_with("rerunning tex") => {
                Some("tex")
            }
            _ => None,
        };
        match stage {
            Some("tex") => {
                self.pass += 1;
                self.page = 0;
                self.stage = "tex";
            }
            Some(other) => self.stage = other,
            None => {
                if self.stage.is_empty() {
                    self.stage = "tex";
                }
                self.glimpse(line);
            }
        }
    }
}

/// Dernier marqueur de page `[N` d'une ligne de terminal TeX : précédé d'un
/// début de ligne, d'une espace ou d'un `]`, suivi de `]`, d'une espace, de
/// `{`, `<` ou de la fin de ligne. `[1/2]`, `[]` ou une date restent ignorés.
fn last_shipped_page(line: &str) -> Option<u32> {
    let bytes = line.as_bytes();
    let mut found = None;
    for (i, &b) in bytes.iter().enumerate() {
        if b != b'[' || (i > 0 && !matches!(bytes[i - 1], b' ' | b']')) {
            continue;
        }
        let digits = bytes[i + 1..]
            .iter()
            .take_while(|c| c.is_ascii_digit())
            .count();
        if digits == 0 || digits > 5 {
            continue;
        }
        let after = bytes.get(i + 1 + digits).copied();
        if !matches!(after, None | Some(b']' | b' ' | b'{' | b'<' | b'\r')) {
            continue;
        }
        if let Ok(n) = line[i + 1..i + 1 + digits].parse::<u32>()
            && n > 0
        {
            found = Some(n);
        }
    }
    found
}

type ProgressMap =
    std::sync::Mutex<std::collections::HashMap<PathBuf, (CompileProgress, std::time::Instant)>>;

fn compile_progress_map() -> &'static ProgressMap {
    static MAP: std::sync::OnceLock<ProgressMap> = std::sync::OnceLock::new();
    MAP.get_or_init(Default::default)
}

/// Retire l'entrée de progression même si la compilation est abandonnée
/// (requête coupée, budget dépassé).
struct ProgressGuard(PathBuf);

impl ProgressGuard {
    fn start(root: &Path) -> Self {
        compile_progress_map()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                root.to_path_buf(),
                (CompileProgress::default(), std::time::Instant::now()),
            );
        Self(root.to_path_buf())
    }
}

impl Drop for ProgressGuard {
    fn drop(&mut self) {
        compile_progress_map()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.0);
    }
}

/// LaTeX travaille en ce moment sur ce document.
pub fn compiling(root: &Path) -> bool {
    compile_progress_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains_key(root)
}

/// Une ligne sans saut ou des avertissements en boucle ne doivent pas
/// remplir la mémoire. Drainer les deux tubes jusqu'au bout, conserver
/// l'en-tête et surtout la fin (dernière passe, erreur, chemin du journal).
const LOG_HEAD: usize = 64 * 1024;
const LOG_TAIL: usize = 960 * 1024;

async fn pump_compiler_stream<R>(stream: Option<R>, root: PathBuf) -> Vec<u8>
where
    R: tokio::io::AsyncRead + Unpin,
{
    use tokio::io::AsyncReadExt;
    let mut out = Vec::new();
    let Some(mut stream) = stream else { return out };
    let mut tail = std::collections::VecDeque::new();
    let mut truncated = false;
    let mut partial = Vec::new();
    let mut buffer = [0; 8192];
    while let Ok(n @ 1..) = stream.read(&mut buffer).await {
        let bytes = &buffer[..n];
        let split = n.min(LOG_HEAD - out.len());
        out.extend_from_slice(&bytes[..split]);
        let rest = &bytes[split..];
        let cut = (tail.len() + rest.len()).saturating_sub(LOG_TAIL);
        if cut > 0 {
            tail.drain(..cut);
            truncated = true;
        }
        tail.extend(rest.iter().copied());
        let mut map = compile_progress_map().lock().unwrap_or_else(|e| e.into_inner());
        let Some((progress, _)) = map.get_mut(&root) else { continue };
        for part in bytes.split_inclusive(|b| *b == b'\n') {
            if let Some(line) = part.strip_suffix(b"\n") {
                partial.extend_from_slice(line);
                progress.advance(&String::from_utf8_lossy(&partial));
                partial.clear();
            } else {
                partial.extend_from_slice(part);
                progress.glimpse(&String::from_utf8_lossy(&partial));
                // Ne pas reparcourir une ligne de plusieurs Mo à chaque lecture.
                if partial.len() > buffer.len() {
                    partial.drain(..partial.len() - 8);
                }
            }
        }
    }
    if truncated {
        out.extend_from_slice("\n[… journal abrégé par Atelier …]\n".as_bytes());
    }
    out.extend(tail);
    out
}

/// `GET /compile/progress?path=` — `{running, pass, page, stage, elapsed}`
/// pour la racine TeX de `path`. Interrogé par l'éditeur pendant qu'il attend
/// la réponse de `/compile`.
pub async fn compile_progress(
    State(state): State<AppState>,
    Query(query): Query<ProgressQuery>,
) -> impl IntoResponse {
    let Ok(p) = safe_project_path(&state.root, &query.path) else {
        return json_error(StatusCode::FORBIDDEN, "outside the project");
    };
    let root = find_tex_root(&p);
    let Ok(root) = safe_project_path(&state.root, &root.to_string_lossy()) else {
        return json_error(StatusCode::FORBIDDEN, "outside the project");
    };
    (StatusCode::OK, Json(progress_json(&root))).into_response()
}

fn progress_json(root: &Path) -> Value {
    let map = compile_progress_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    match map.get(root) {
        Some((progress, started)) => json!({
            "running": true,
            "pass": progress.pass,
            "page": progress.page,
            "stage": if progress.stage.is_empty() { "tex" } else { progress.stage },
            "elapsed": started.elapsed().as_secs_f64(),
        }),
        None => json!({"running": false}),
    }
}

#[derive(Deserialize)]
pub struct ProgressQuery {
    path: String,
}

async fn coordinated_compile(root: PathBuf, force: bool) -> Value {
    coordinated_compile_with(root, force, |root, force| async move {
        compile_document(&root, force).await
    })
    .await
}

async fn coordinated_compile_with<F, Fut>(root: PathBuf, force: bool, run: F) -> Value
where
    F: Fn(PathBuf, bool) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = Value> + Send,
{
    let (flight, start) = {
        let mut flights = compile_flights().lock().unwrap_or_else(|e| e.into_inner());
        flights.retain(|_, flight| flight.strong_count() > 0);
        // A completed flight can still have response waiters. A new request
        // must check the filesystem again, rather than reuse its old result.
        let existing = flights
            .get(&root)
            .and_then(std::sync::Weak::upgrade)
            .filter(|flight| flight.result.borrow().is_none());
        if let Some(flight) = existing {
            let mut queue = flight.queue.lock().unwrap_or_else(|e| e.into_inner());
            queue.pending = true;
            queue.force |= force;
            drop(queue);
            (flight, false)
        } else {
            let (result, _) = tokio::sync::watch::channel(None);
            let flight = std::sync::Arc::new(CompileFlight {
                queue: std::sync::Mutex::new(CompileQueue::default()),
                result,
                pdf_mtime_before: atelier_core::file_mtime_secs(&root.with_extension("pdf")).ok(),
            });
            flights.insert(root.clone(), std::sync::Arc::downgrade(&flight));
            (flight, true)
        }
    };
    let mut result = flight.result.subscribe();
    if start {
        let worker = flight.clone();
        // Own the process independently of a disconnected HTTP request.
        tokio::spawn(async move {
            let mut force = force;
            loop {
                let response = run(root.clone(), force).await;
                // Same lock order as admission: close the flight atomically
                // so a late request never joins a result already published.
                let _flights = compile_flights().lock().unwrap_or_else(|e| e.into_inner());
                let mut queue = worker.queue.lock().unwrap_or_else(|e| e.into_inner());
                if queue.pending {
                    force = queue.force;
                    *queue = CompileQueue::default();
                } else {
                    worker.result.send_replace(Some(response));
                    break;
                }
            }
        });
    }
    // Le producteur doit être seul à garder le canal ouvert. En cas de
    // panique de sa tâche, les abonnés reçoivent une interruption et une
    // nouvelle tentative crée bien une nouvelle passe.
    drop(flight);
    loop {
        if let Some(response) = result.borrow().clone() {
            return response;
        }
        if result.changed().await.is_err() {
            return json!({"ok": false, "error": "compilation interrompue"});
        }
    }
}

pub async fn compile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CompileBody>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let Ok(p) = safe_project_path(&state.root, &body.path) else {
        return json_error(StatusCode::FORBIDDEN, "outside the project");
    };
    let root = find_tex_root(&p);
    // Recheck the resolved TeX root as a magic-root directive may escape the
    // requested file's directory. This also normalizes the coordinator key.
    let Ok(root) = safe_project_path(&state.root, &root.to_string_lossy()) else {
        return json_error(StatusCode::FORBIDDEN, "outside the project");
    };
    let mut response = coordinated_compile(root.clone(), body.force).await;
    link_issues(&mut response, &root, &p, &state.root);
    (StatusCode::OK, Json(response)).into_response()
}

/// Relie chaque problème au fichier du projet à ouvrir. Fait par requête, car
/// une même compilation répond à plusieurs panneaux ouverts sur des fichiers
/// différents :
/// - `name` : ce qu'on affiche, relatif au document principal ;
/// - `source` : le fichier à ouvrir, `null` hors du projet ;
/// - `sameFile` : c'est `asked`, le fichier de ce panneau.
///
/// `root` et `asked` sortent de `safe_project_path` : ils sont canoniques.
fn link_issues(response: &mut Value, root: &Path, asked: &Path, project_root: &Path) {
    let Some(issues) = response["issues"].as_array_mut() else {
        return;
    };
    let dir = root.parent().unwrap_or_else(|| Path::new("."));
    let project = fs::canonicalize(project_root).unwrap_or_else(|_| project_root.to_path_buf());
    let mut places = std::collections::HashMap::new();
    for issue in issues {
        let Some(file) = issue["file"].as_str().map(str::to_owned) else {
            continue;
        };
        let (name, source, same) = places.entry(file).or_insert_with_key(|file| {
            let real = fs::canonicalize(dir.join(file)).unwrap_or_else(|_| dir.join(file));
            let inside = real.strip_prefix(&project).ok();
            let name = match real.strip_prefix(dir).ok().or(inside) {
                Some(name) => name.to_string_lossy().into_owned(),
                // `.sty` de la distribution TeX : son dossier n'apprend rien.
                None => real
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
            };
            // Le chemin s'écrit sous la racine telle que l'app la connaît
            // (`/var/…` et non `/private/var/…` sur Mac) : c'est lui que
            // l'éditeur compare à ses onglets.
            let source = inside
                .filter(|_| real.is_file())
                .map(|inside| project_root.join(inside).to_string_lossy().into_owned());
            (name, source, real == asked)
        });
        issue["name"] = json!(name);
        issue["source"] = json!(source);
        issue["sameFile"] = json!(same);
    }
}

fn latexmk_args(basename: &str, force: bool) -> Vec<String> {
    let mut args = vec![
        "-pdf",
        "-synctex=1",
        "-interaction=nonstopmode",
        "-halt-on-error",
        // Chaque erreur dit son fichier : `./chapitres/un.tex:5: …`.
        "-file-line-error",
    ];
    if force {
        args.push("-g");
    }
    args.push(basename);
    args.into_iter().map(str::to_owned).collect()
}

/// `--synctex` : sans lui tectonic n'écrit pas de `.synctex.gz`, et la
/// synchronisation éditeur ↔ PDF ne trouve rien.
fn tectonic_args(basename: &str) -> Vec<String> {
    ["-X", "compile", "--synctex", basename]
        .into_iter()
        .map(str::to_owned)
        .collect()
}

/// Budget d'une passe : tectonic télécharge ses paquets TeX (bundle) à la
/// première compilation, bien plus longue qu'une passe latexmk.
fn compile_budget(latexmk: bool) -> Duration {
    Duration::from_secs(if latexmk { 180 } else { 600 })
}

async fn compile_document(root: &Path, force: bool) -> Value {
    let pdf = root.with_extension("pdf");
    let cwd = root.parent().unwrap_or_else(|| Path::new("."));
    let basename = match safe_argv_basename(
        root.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("main.tex"),
    ) {
        Ok(b) => b,
        Err(err) => return json!({"ok": false, "error": err}),
    };
    // latexmk (MacTeX) d'abord, puis tectonic du PATH, puis le tectonic
    // d'Atelier — téléchargé ici une seule fois s'il manque (réseau, verrou :
    // hors du runtime async).
    let compiler = tokio::task::spawn_blocking(|| {
        if let Some(path) = latexmk_bin() {
            return Ok(Some((path, true)));
        }
        if let Some(path) = tectonic_bin() {
            return Ok(Some((path, false)));
        }
        crate::tectonic::ensure().map(|found| found.map(|path| (path, false)))
    })
    .await
    .unwrap_or_else(|error| Err(error.to_string()));
    let (compiler, latexmk) = match compiler {
        Ok(Some(found)) => found,
        // `reason` : l'éditeur affiche une consigne d'installation au lieu du
        // générique « échec — voir la console » (plan 060, étape 3).
        Ok(None) => {
            return json!({
                "ok": false,
                "reason": "toolchain-missing",
                "error": "LaTeX introuvable (ni latexmk ni tectonic, et pas de tectonic à télécharger pour cette machine) : installe TeX Live (MacTeX sur Mac) ou tectonic"
            });
        }
        // Rien n'a été installé : la prochaine compilation retentera.
        Err(error) => {
            return json!({
                "ok": false,
                "reason": "toolchain-download-failed",
                "error": format!(
                    "Téléchargement de tectonic impossible ({error}). Vérifie la connexion Internet puis recompile, ou installe TeX Live (Réglages › Environnement)."
                )
            });
        }
    };
    let source = root.to_path_buf();
    let backup = match tokio::task::spawn_blocking(move || tex_outputs::TexOutputs::protect(&source)).await {
        Ok(Ok(backup)) => backup,
        Ok(Err(e)) => return json!({"ok": false, "error": format!("Compilation différée. {e}")}),
        Err(e) => return json!({"ok": false, "error": e.to_string()}),
    };
    let pdf_mtime_before = atelier_core::file_mtime_secs(&pdf).ok();
    let mut cmd = Command::new(&compiler);
    if latexmk {
        cmd.args(latexmk_args(&basename, force));
        // TeX coupe ses lignes à 79 caractères, au milieu des noms de fichiers
        // et des messages.
        cmd.env("max_print_line", "1000")
            .env("error_line", "254")
            .env("half_error_line", "238");
        if let Some(dir) = compiler.parent() {
            cmd.env("PATH", path_with(dir));
        }
    } else {
        cmd.args(tectonic_args(&basename));
        #[cfg(target_os = "linux")]
        if std::env::var_os("SSL_CERT_FILE").is_none() {
            // Le binaire statique tectonic-*-linux-musl cherche /etc/ssl/cert.pem
            // (absent sur Ubuntu/Debian/Fedora), ce qui fait échouer le TLS du bundle TeX.
            for candidate in [
                "/etc/ssl/certs/ca-certificates.crt",
                "/etc/pki/tls/certs/ca-bundle.crt",
                "/etc/ssl/ca-bundle.pem",
                "/etc/ssl/cert.pem",
            ] {
                if Path::new(candidate).is_file() {
                    cmd.env("SSL_CERT_FILE", candidate);
                    break;
                }
            }
        }
    }
    cmd.current_dir(cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    // Retain the process-group id: killing just latexmk can leave TeX children
    // writing the PDF while the next coordinated pass starts.
    let _progress = ProgressGuard::start(root);
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(error) => return json!({"ok": false, "error": error.to_string()}),
    };
    let pid = child.id();
    let budget = compile_budget(latexmk);
    let stdout = pump_compiler_stream(child.stdout.take(), root.to_path_buf());
    let stderr = pump_compiler_stream(child.stderr.take(), root.to_path_buf());
    let finished = async {
        let (stdout, stderr, status) = tokio::join!(stdout, stderr, child.wait());
        status.map(|status| (stdout, stderr, status))
    };
    let mut response = match tokio::time::timeout(budget, finished).await {
        Ok(Ok((stdout, stderr, status))) => {
            let log = format!(
                "{}{}",
                String::from_utf8_lossy(&stdout),
                String::from_utf8_lossy(&stderr)
            );
            // Une sortie 0 ne garantit pas que le PDF a fini d'être écrit.
            // Ne pas publier un fragment ni jeter la dernière copie lisible.
            let ok = status.success() && {
                let output = pdf.clone();
                matches!(
                    tokio::task::spawn_blocking(move || tex_outputs::pdf_complet(&output)).await,
                    Ok(Ok(true))
                )
            };
            if ok {
                prewarm_synctex(pdf.clone());
            }
            let issues = read_issues(root, &log, latexmk, !ok).await;
            let mut result = json!({"ok": ok, "pdf": if ok {json!(pdf.to_string_lossy())} else {Value::Null},
                "root": root.to_string_lossy(), "log": log,
                "issues": issues.iter().map(issue_json).collect::<Vec<_>>(),
                "error": errors_text(&issues)});
            if status.success() && !ok {
                signaler_recuperation(&mut result, "Compilation terminée sans PDF complet et lisible.");
            }
            result
        }
        Ok(Err(error)) => json!({"ok": false, "error": error.to_string()}),
        Err(_) => {
            #[cfg(unix)]
            if let Some(pid) = pid {
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
            }
            // Attendre la fin du processus avant de restaurer le PDF.
            let _ = child.kill().await;
            json!({"ok": false, "error": format!("compilation > {} s", budget.as_secs())})
        }
    };
    if response["ok"] != true {
        let restored = tokio::task::spawn_blocking(move || backup.restore())
            .await
            .map_err(|e| e.to_string())
            .and_then(|result| result);
        match restored {
            Ok(true) => mark_stale_pdf(&mut response, &pdf, pdf_mtime_before),
            Ok(false) => {}
            Err(message) => signaler_recuperation(&mut response, &message),
        }
    }
    response
}

/// L'onglet PDF lit `error`, l'éditeur préfère les problèmes structurés.
/// Conserver le journal original et aussi la cause d'un arrêt sans diagnostic
/// TeX (délai dépassé, par exemple).
fn signaler_recuperation(response: &mut Value, message: &str) {
    let cause = response["error"].as_str().unwrap_or_default();
    let combined = if cause.is_empty() {
        message.to_owned()
    } else {
        format!("{cause}\n{message}")
    };
    if !response["issues"].is_array() {
        response["issues"] = json!([]);
    }
    if let Some(issues) = response["issues"].as_array_mut() {
        let detail = if issues.iter().any(|issue| issue["severity"] == "error") {
            message
        } else {
            &combined
        };
        issues.push(json!({"severity": "error", "message": detail, "text": [detail]}));
    }
    response["error"] = Value::String(combined);
}

/// Échec avec un PDF d'avant resté intact (`-halt-on-error` ne le réécrit
/// pas) : l'aperçu le garde et le dit, « Dernier PDF valide · il y a 3 min ».
fn mark_stale_pdf(response: &mut Value, pdf: &Path, before: Option<f64>) {
    let Ok(now) = atelier_core::file_mtime_secs(pdf) else {
        return;
    };
    if before.is_some_and(|before| (before - now).abs() < 1e-3) {
        response["stale"] = json!(true);
        response["pdfMtime"] = json!(now);
    }
}

/// Lit le SyncTeX du PDF neuf hors du chemin de la réponse : le premier clic
/// PDF ↔ source ne paie plus l'analyse du `.synctex.gz`.
fn prewarm_synctex(pdf: PathBuf) {
    tokio::task::spawn_blocking(move || {
        let _ = crate::synctex::load_for_pdf(&pdf);
    });
}

/// Problèmes lus dans les journaux de la compilation, hors du runtime async :
/// celui d'une thèse pèse plusieurs centaines de Ko.
async fn read_issues(root: &Path, log: &str, latexmk: bool, failed: bool) -> Vec<Explained> {
    let (root, log) = (root.to_path_buf(), log.to_owned());
    tokio::task::spawn_blocking(move || {
        let compile = tex_log::read_compile(&root, &log, latexmk, failed);
        tex_fault::explain(&root, compile)
    })
    .await
    .unwrap_or_default()
}

/// Un problème pour la page :
/// - `message` : ce que TeX en dit, `text` et `hint` : ce que ça veut dire et
///   quoi faire, en morceaux où texte et code alternent ;
/// - `file`, `line`, `from`, `word` : le mot en cause et sa colonne, `fix` : ce
///   qui le remplacerait ;
/// - `log` : la place que nomme le journal, quand c'en est une autre.
fn issue_json(explained: &Explained) -> Value {
    let Explained { issue, fault } = explained;
    let Fault {
        text,
        hint,
        place,
        fix,
    } = fault.clone().unwrap_or_default();
    let logged = json!({"file": issue.file, "line": issue.line});
    let mut value = json!({
        "severity": match issue.severity {
            Severity::Error => "error",
            Severity::Warning => "warning",
        },
        "message": issue.message,
        "text": if text.is_empty() { vec![issue.message.clone()] } else { text },
        "hint": hint,
        "file": issue.file,
        "line": issue.line,
    });
    if let Some(place) = place {
        value["file"] = json!(place.file);
        value["line"] = json!(place.line);
        if !place.word.is_empty() {
            value["from"] = json!(place.from);
            value["word"] = json!(place.word);
            value["fix"] = json!(fix);
        }
        if (&value["file"], &value["line"]) != (&logged["file"], &logged["line"]) {
            value["log"] = logged;
        }
    }
    value
}

/// Erreurs en clair, pour ce qui n'affiche pas la liste (onglet PDF) :
/// `chapitres/un.tex, l. 5 : Commande inconnue : \foo`.
fn errors_text(issues: &[Explained]) -> String {
    let errors: Vec<String> = issues
        .iter()
        .filter(|explained| explained.issue.severity == Severity::Error)
        .take(8)
        .map(|Explained { issue, fault }| {
            let (text, hint) = fault.as_ref().map_or_else(
                || (issue.message.clone(), String::new()),
                |fault| (fault.text.concat(), fault.hint.concat()),
            );
            let place = fault.as_ref().and_then(|fault| fault.place.as_ref());
            let place = place.map(|place| (place.file.as_str(), place.line));
            let place = place.or(issue.file.as_deref().zip(issue.line));
            let place = place.map_or_else(String::new, |(file, line)| {
                format!("{}, l. {line} : ", file.trim_start_matches("./"))
            });
            let hint = if hint.is_empty() { hint } else { format!(". {hint}") };
            format!("{place}{text}{hint}")
        })
        .collect();
    errors.join("\n")
}

// ---------------------------------------------------------------------------
// POST /synctex
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct SynctexBody {
    tex: String,
    pdf: String,
    dir: String,
    line: Option<Value>,
    col: Option<Value>,
    page: Option<Value>,
    x: Option<Value>,
    y: Option<Value>,
}

fn value_as_i64(v: Option<&Value>) -> Option<i64> {
    v.and_then(|val| {
        val.as_i64()
            .or_else(|| val.as_f64().map(|f| f as i64))
            .or_else(|| val.as_str().and_then(|s| s.parse().ok()))
    })
}

fn value_as_f64(v: Option<&Value>) -> Option<f64> {
    v.and_then(|val| {
        val.as_f64()
            .or_else(|| val.as_i64().map(|i| i as f64))
            .or_else(|| val.as_str().and_then(|s| s.parse().ok()))
    })
}

pub async fn synctex(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<SynctexBody>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let Ok(tex) = safe_project_path(&state.root, &body.tex) else {
        return json_error(StatusCode::FORBIDDEN, "outside the project");
    };
    let Ok(pdf) = safe_project_path(&state.root, &body.pdf) else {
        return json_error(StatusCode::FORBIDDEN, "outside the project");
    };
    let view = body.dir == "view";
    let line = value_as_i64(body.line.as_ref()).unwrap_or(1);
    let col = value_as_i64(body.col.as_ref()).unwrap_or(1);
    let page = value_as_i64(body.page.as_ref()).unwrap_or(1);
    let x = value_as_f64(body.x.as_ref()).unwrap_or(0.0);
    let y = value_as_f64(body.y.as_ref()).unwrap_or(0.0);
    // Lecture du `.synctex.gz` et requête hors du runtime async ; même budget
    // de 10 s que l'ancienne CLI. Réponses au format de la CLI : premier
    // résultat (« le plus précis »), coordonnées PDF en points, origine en
    // haut à gauche.
    let root = state.root.clone();
    let lookup = tokio::task::spawn_blocking(move || {
        let synctex = crate::synctex::load_for_pdf(&pdf).ok()?;
        if view {
            let clamp = |v: i64| v.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32;
            synctex.view(&tex, clamp(line), clamp(col)).map(
                |hit| json!({"page": hit.page, "x": round_coord(hit.x), "y": round_coord(hit.y)}),
            )
        } else {
            let page = page.clamp(1, i64::from(i32::MAX)) as i32;
            synctex.edit(page, x, y).map(|hit| {
                // `input` reste le nom brut du `.synctex.gz` (parité CLI) ;
                // `source` est le fichier du projet à ouvrir (null s'il n'y en
                // a pas : copie ailleurs, `.sty` de la distribution) ;
                // `sameFile` dit si c'est le .tex déjà à l'écran.
                let source = synctex.edit_source(&hit.input, &root);
                let same = synctex.tags_for(&tex).contains(&hit.tag);
                json!({
                    "line": hit.line,
                    "input": hit.input,
                    "source": source.map(|path| path.to_string_lossy().into_owned()),
                    "sameFile": same,
                })
            })
        }
    });
    match tokio::time::timeout(Duration::from_secs(10), lookup).await {
        Ok(Ok(Some(found))) => (StatusCode::OK, Json(found)).into_response(),
        // Pas de `.synctex(.gz)` (PDF non compilé ici) ou aucun nœud : comme
        // la CLI, qui n'imprimait alors rien.
        Ok(Ok(None)) => (StatusCode::OK, Json(json!({"error": "no match"}))).into_response(),
        Ok(Err(error)) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        Err(_) => json_error(StatusCode::INTERNAL_SERVER_ERROR, "synctex timed out"),
    }
}

/// La CLI imprime ses coordonnées avec 6 décimales (`%f`).
fn round_coord(value: f64) -> f64 {
    (value * 1e6).round() / 1e6
}

// ---------------------------------------------------------------------------
// GET/POST /pdfannot
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct PdfAnnotQuery {
    rel: Option<String>,
}

/// Store commun aux serveurs de projets. Seules les cles Zotero y sont
/// ecrites : les chemins relatifs ordinaires ne sont pas globalement uniques.
pub(crate) fn shared_pdf_annots_path(root: &Path) -> PathBuf {
    if let Some(dir) = std::env::var_os("ATELIER_APP_DIR") {
        let dir = PathBuf::from(dir);
        if !dir.as_os_str().is_empty() {
            return dir.join("pdf_annots.json");
        }
    }
    root.join(".fig_thumbs").join("pdf_annots.json")
}

/// Store du projet (`.fig_thumbs/pdf_annots.json`) : il porte toujours les
/// annotations des PDF hors Zotero (PDF du projet, thèse compilée), les
/// commentaires LaTeX (`tex-comments:`), les couleurs de section
/// (`tex-marks:`) et les commentaires Markdown (`md-comments:`). Seules ses
/// entrées Zotero d'avant le store partagé sont recopiées, une fois, dans
/// celui-ci (`merge_legacy_zotero_entries`).
pub(crate) fn legacy_pdf_annots_path(root: &Path) -> PathBuf {
    root.join(".fig_thumbs").join("pdf_annots.json")
}

pub(crate) fn is_zotero_pdf_rel(rel: &str) -> bool {
    let Some(rest) = rel.strip_prefix("zotero/") else {
        return false;
    };
    let Some((key, file)) = rest.split_once('/') else {
        return false;
    };
    key.len() == 8
        && key.chars().all(|c| c.is_ascii_alphanumeric())
        && !file.contains('/')
        && !file.contains('\\')
        && file.to_ascii_lowercase().ends_with(".pdf")
}

#[derive(Clone, PartialEq, Eq)]
struct PdfStoreStamp {
    modified: Option<std::time::SystemTime>,
    size: u64,
    #[cfg(unix)]
    identity: (u64, i64, i64),
}
impl PdfStoreStamp {
    fn of(meta: &fs::Metadata) -> Self {
        Self { modified:meta.modified().ok(), size:meta.len(),
            #[cfg(unix)]
            identity:{ use std::os::unix::fs::MetadataExt; (meta.ino(), meta.ctime(), meta.ctime_nsec()) },
        }
    }
    fn read(path: &Path) -> Option<Self> {
        fs::metadata(path).ok().map(|meta| Self::of(&meta))
    }
}
struct CachedPdfStore { stamp:PdfStoreStamp, value:std::sync::Arc<Value>, bytes:u64 }
fn pdf_store_cache() -> &'static std::sync::Mutex<std::collections::HashMap<PathBuf, CachedPdfStore>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<PathBuf, CachedPdfStore>>> = std::sync::OnceLock::new();
    CACHE.get_or_init(std::sync::Mutex::default)
}

/// Shared immutable values make a one-document GET clone only its annotations.
/// Atomic replacements and in-place edits invalidate via inode/ctime/mtime/size;
/// all metadata and JSON work runs on a blocking worker at the route boundary.
///
/// Absent = store vide. Présent mais illisible (vide, tronqué, JSON invalide,
/// pas un objet) = erreur, copie mise de côté par `atelier_core::durable`, et
/// rien n'est mis en cache : la lecture suivante relit le disque. Le GET
/// répond alors une erreur, jamais `[]` en 200, et aucun POST ne réécrit le
/// fichier par-dessus (c'était tout perdre).
pub(crate) fn read_pdf_store(path: &Path) -> Result<std::sync::Arc<Value>, String> {
    let stamp = match fs::metadata(path) {
        Ok(meta) => PdfStoreStamp::of(&meta),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(std::sync::Arc::new(json!({}))),
        Err(error) => return Err(format!("{} : {error}", path.display())),
    };
    {
        let cache = pdf_store_cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cached) = cache.get(path).filter(|entry| entry.stamp == stamp) { return Ok(cached.value.clone()); }
    }
    let store = atelier_core::durable::load_object(path).map_err(|error| error.to_string())?;
    let value = std::sync::Arc::new(Value::Object(store));
    // Do not cache a read that raced an external writer. The next GET will
    // retry; shared-store reads additionally retain their interprocess lock.
    if stamp.size <= 16 * 1024 * 1024 && PdfStoreStamp::read(path).as_ref() == Some(&stamp) {
        let mut cache = pdf_store_cache().lock().unwrap_or_else(|e| e.into_inner());
        if cache.len() >= 16 || cache.values().map(|entry| entry.bytes).sum::<u64>() + stamp.size > 32 * 1024 * 1024 { cache.clear(); }
        cache.insert(path.to_path_buf(), CachedPdfStore {bytes:stamp.size, stamp, value:value.clone()});
    }
    Ok(value)
}

/// Sauvegarde du jour puis écriture durable (`atelier_core::durable::save`),
/// au format de tous les écrivains du store : JSON indenté, saut de ligne final.
fn write_pdf_store(path: &Path, store: &Value) -> Result<(), String> {
    let result = atelier_core::durable::save_json_pretty(path, store).map_err(|error| error.to_string());
    pdf_store_cache().lock().unwrap_or_else(|e| e.into_inner()).remove(path);
    result
}

#[cfg(test)]
mod pdf_store_cache_tests {
    use super::*;

    #[test]
    fn cached_reads_share_a_value_and_external_atomic_updates_invalidate_it() {
        let root = tempfile::tempdir().unwrap(); let path = root.path().join("pdf_annots.json");
        write_pdf_store(&path, &json!({"a.pdf":[{"id":"old"}]})).unwrap();
        let first = read_pdf_store(&path).unwrap(); let warm = read_pdf_store(&path).unwrap();
        assert!(std::sync::Arc::ptr_eq(&first, &warm));
        atomic_write(&path, br#"{"a.pdf":[{"id":"new"}]}"#).unwrap();
        let external = read_pdf_store(&path).unwrap();
        assert_eq!(external["a.pdf"][0]["id"], "new");
        assert!(!std::sync::Arc::ptr_eq(&first, &external));
        write_pdf_store(&path, &json!({"a.pdf":[]})).unwrap();
        assert_eq!(read_pdf_store(&path).unwrap()["a.pdf"], json!([]));
        // Readers holding the old snapshot remain immutable across writes.
        assert_eq!(first["a.pdf"][0]["id"], "old");
    }

    #[test]
    fn cached_project_stores_never_mix_same_relative_pdf_names() {
        let a = tempfile::tempdir().unwrap(); let b = tempfile::tempdir().unwrap();
        let a = a.path().join("pdf_annots.json"); let b = b.path().join("pdf_annots.json");
        write_pdf_store(&a, &json!({"same.pdf":[{"id":"a"}]})).unwrap();
        write_pdf_store(&b, &json!({"same.pdf":[{"id":"b"}]})).unwrap();
        assert_eq!(read_pdf_store(&a).unwrap()["same.pdf"][0]["id"], "a");
        assert_eq!(read_pdf_store(&b).unwrap()["same.pdf"][0]["id"], "b");
    }

    #[test]
    fn an_unreadable_store_is_an_error_that_is_never_cached() {
        for (case, raw) in atelier_core::durable::UNREADABLE_SAMPLES {
            let root = tempfile::tempdir().unwrap(); let path = root.path().join("pdf_annots.json");
            fs::write(&path, raw).unwrap();
            let error = read_pdf_store(&path).unwrap_err();
            assert!(error.contains("illisible") && error.contains(".corrupt-"), "{case}: {error}");
            // l'échec n'est pas en cache : une fois réparé, le fichier est relu
            assert!(pdf_store_cache().lock().unwrap().get(&path).is_none(), "{case}");
            fs::write(&path, r#"{"a":[]}"#).unwrap();
            assert_eq!(read_pdf_store(&path).unwrap()["a"], json!([]), "{case}");
        }
    }
}

fn annotation_id(value: &Value) -> Option<String> {
    value.get("id").and_then(|id| match id {
        Value::String(id) => Some(id.clone()),
        Value::Number(id) => Some(id.to_string()),
        _ => None,
    })
}

/// Fusion additive d'un ancien store de projet vers le store Zotero commun.
/// Le commun gagne en cas de meme id : il contient l'etat le plus recent
/// (par exemple une note modifiee apres migration).
fn merge_legacy_zotero_entries(shared: &mut Value, legacy: &Value) -> bool {
    if !shared.is_object() {
        *shared = json!({});
    }
    let Some(shared) = shared.as_object_mut() else {
        return false;
    };
    let Some(legacy) = legacy.as_object() else {
        return false;
    };
    let mut changed = false;
    for (rel, old_value) in legacy {
        if !is_zotero_pdf_rel(rel) {
            continue;
        }
        let Some(old_annots) = old_value.as_array() else {
            continue;
        };
        let current = shared.entry(rel.clone()).or_insert_with(|| json!([]));
        let Some(current_annots) = current.as_array_mut() else {
            *current = json!([]);
            let Some(current_annots) = current.as_array_mut() else {
                continue;
            };
            for annot in old_annots {
                current_annots.push(annot.clone());
            }
            changed |= !old_annots.is_empty();
            continue;
        };
        for annot in old_annots {
            let duplicate = annotation_id(annot)
                .map(|id| {
                    current_annots
                        .iter()
                        .any(|item| annotation_id(item).as_deref() == Some(&id))
                })
                .unwrap_or_else(|| current_annots.contains(annot));
            if !duplicate {
                current_annots.push(annot.clone());
                changed = true;
            }
        }
    }
    changed
}

fn migration_key(root: &Path) -> String {
    fs::canonicalize(root)
        .unwrap_or_else(|_| root.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

/// Ouvre le store Zotero sous verrou inter-processus, puis importe une seule
/// fois l'ancien store du projet courant. Plusieurs serveurs Galerie peuvent
/// ainsi partager le fichier sans perdre la derniere ecriture.
///
/// Un store partagé illisible est une erreur : `operation` ne le voit jamais
/// et rien n'est réécrit. Un journal de migration ou un store de projet
/// illisible fait seulement remettre la migration à plus tard.
fn with_shared_pdf_store<T>(
    root: &Path,
    operation: impl FnOnce(&mut std::sync::Arc<Value>) -> Result<(T, bool), String>,
) -> Result<T, String> {
    let shared_path = shared_pdf_annots_path(root);
    let legacy_path = legacy_pdf_annots_path(root);
    let _lock = pdf_annots::lock(atelier_core::durable::parent_dir(&shared_path))?;

    let mut store = read_pdf_store(&shared_path)?;
    let ledger_path = shared_path.with_file_name("pdf_annots_migrations.json");
    let key = migration_key(root);
    let mut ledger = None;
    let mut legacy = None;
    if shared_path != legacy_path {
        match read_pdf_store(&ledger_path) {
            Ok(entries) if entries.get(&key).and_then(Value::as_bool) != Some(true) => {
                match read_pdf_store(&legacy_path) {
                    Ok(old) => {
                        ledger = Some(entries);
                        legacy = Some(old);
                    }
                    Err(error) => eprintln!("[atelier-gallery] migration remise : {error}"),
                }
            }
            Ok(_) => {}
            Err(error) => eprintln!("[atelier-gallery] migration remise : {error}"),
        }
    }
    let migrated = legacy
        .as_ref()
        .is_some_and(|old| merge_legacy_zotero_entries(std::sync::Arc::make_mut(&mut store), old));
    let (value, changed) = operation(&mut store)?;
    if migrated || changed {
        write_pdf_store(&shared_path, &store)?;
    }
    if let Some(mut ledger) = ledger {
        if let Some(entries) = std::sync::Arc::make_mut(&mut ledger).as_object_mut() {
            entries.insert(key, Value::Bool(true));
        }
        write_pdf_store(&ledger_path, &ledger)?;
    }
    Ok(value)
}

/// Fil de réponses d'une note (`thread`, messages à `id`) : l'agent y ajoute
/// ses réponses dans le store pendant que l'éditeur ou le lecteur garde sa
/// copie. Un message du store absent de la copie envoyée est donc arrivé
/// entre-temps : il est gardé, jamais effacé par une sauvegarde de l'écran.
fn keep_stored_thread_messages(stored: Option<&Value>, mut annots: Value) -> Value {
    let Some(stored) = stored.and_then(Value::as_array) else {
        return annots;
    };
    let Some(list) = annots.as_array_mut() else {
        return annots;
    };
    let message_id = |m: &Value| m.get("id").and_then(Value::as_str).map(str::to_string);
    for annot in list.iter_mut() {
        let Some(id) = annotation_id(annot) else { continue };
        let Some(old) = stored
            .iter()
            .find(|a| annotation_id(a).as_deref() == Some(id.as_str()))
            .and_then(|a| a.get("thread"))
            .and_then(Value::as_array)
        else {
            continue;
        };
        let Some(object) = annot.as_object_mut() else { continue };
        let thread = object.entry("thread").or_insert_with(|| json!([]));
        let Some(thread) = thread.as_array_mut() else { continue };
        let mut added = false;
        for message in old {
            let Some(mid) = message_id(message) else { continue };
            if !thread.iter().any(|m| message_id(m).as_deref() == Some(mid.as_str())) {
                thread.push(message.clone());
                added = true;
            }
        }
        if added {
            thread.sort_by_key(|m| m.get("at").and_then(Value::as_u64).unwrap_or(0));
        }
    }
    annots
}

fn updated_annotations(store: &Value, rel: &str, body: &Value) -> Result<Value, String> {
    if let Some(ids) = body.get("removeIds") {
        let Some(ids) = ids
            .as_array()
            .filter(|ids| ids.iter().all(Value::is_string))
        else {
            return Err("removeIds must be an array of strings".into());
        };
        let existing = store.get(rel).cloned().unwrap_or_else(|| json!([]));
        return Ok(json!(
            existing
                .as_array()
                .into_iter()
                .flatten()
                .filter(|annot| {
                    let Some(id) = annotation_id(annot) else {
                        return true;
                    };
                    !ids.iter()
                        .any(|remove| remove.as_str() == Some(id.as_str()))
                })
                .collect::<Vec<_>>()
        ));
    }
    let mut annots = keep_stored_thread_messages(store.get(rel), body.get("annots").cloned().unwrap_or_else(|| json!([])));
    if let Some(list) = annots.as_array_mut() {
        crate::feedback::keep_reviewer_notes(store, rel, list);
    }
    let Some(known) = body.get("known") else {
        return Ok(annots);
    };
    let Some(known) = known
        .as_array()
        .filter(|ids| ids.iter().all(Value::is_string))
    else {
        return Err("known must be an array of strings".into());
    };
    let Some(list) = annots.as_array() else {
        return Ok(annots);
    };
    // `known` = ids que l'écrivain a vus dans le store. Une annotation du
    // store qu'il n'a jamais vue a été posée ailleurs (MCP, autre fenêtre)
    // pendant qu'il travaillait : on la garde au lieu de l'écraser. Une
    // annotation vue puis absente de `annots` a été retirée exprès.
    let mut merged = list.clone();
    for annot in store
        .get(rel)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(id) = annotation_id(annot) else {
            continue;
        };
        let seen = known.iter().any(|k| k.as_str() == Some(id.as_str()));
        let sent = list
            .iter()
            .any(|item| annotation_id(item).as_deref() == Some(id.as_str()));
        if !seen && !sent {
            merged.push(annot.clone());
        }
    }
    Ok(Value::Array(merged))
}

fn apply_pdf_store_update(
    path: &Path,
    store: &mut Value,
    rel: &str,
    body: &Value,
) -> Result<(), String> {
    let new_annots = updated_annotations(store, rel, body)?;
    if !new_annots.is_array() {
        return Err("annots must be an array".into());
    }
    let clearing = new_annots
        .as_array()
        .is_some_and(|annots| annots.is_empty())
        && store
            .get(rel)
            .and_then(Value::as_array)
            .is_some_and(|annots| !annots.is_empty());
    if clearing {
        let backup = PathBuf::from(format!("{}.bak", path.display()));
        atomic_write(
            &backup,
            serde_json::to_vec(store).unwrap_or_default().as_slice(),
        )
        .map_err(|error| error.to_string())?;
    }
    // `read_pdf_store` ne rend qu'un objet : un autre store n'est jamais remis à {}.
    store
        .as_object_mut()
        .ok_or_else(|| "invalid annotation store".to_string())?
        .insert(rel.to_string(), new_annots);
    Ok(())
}

pub async fn get_pdfannot(
    State(state): State<AppState>,
    Query(query): Query<PdfAnnotQuery>,
) -> impl IntoResponse {
    let result = tokio::task::spawn_blocking(move || {
        let rel = query.rel.unwrap_or_default();
        if is_zotero_pdf_rel(&rel) {
            with_shared_pdf_store(&state.root, |store| Ok((store.get(&rel).cloned().unwrap_or_else(|| json!([])), false)))
        } else {
            Ok(read_pdf_store(&legacy_pdf_annots_path(&state.root))?.get(&rel).cloned().unwrap_or_else(|| json!([])))
        }
    }).await;
    match result {
        Ok(Ok(annots)) => (StatusCode::OK, Json(json!({"annots": annots}))).into_response(),
        Ok(Err(error)) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

/// GET /pdfannot-stamp — date de dernière écriture du store qui porte `rel`
/// (ms, 0 s'il n'existe pas). Le lecteur la veille pour recharger ses
/// annotations quand un autre écrivain (MCP, autre fenêtre) les change,
/// sans relire tout le store à chaque tick.
pub async fn get_pdfannot_stamp(
    State(state): State<AppState>,
    Query(query): Query<PdfAnnotQuery>,
) -> impl IntoResponse {
    let rel = query.rel.unwrap_or_default();
    let path = if is_zotero_pdf_rel(&rel) {
        shared_pdf_annots_path(&state.root)
    } else {
        legacy_pdf_annots_path(&state.root)
    };
    let stamp = tokio::fs::metadata(&path).await
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0);
    // livre de codes : un code renommé ailleurs se voit dans le lecteur ouvert
    let codebook = crate::codes::codebook_stamp(&state.root);
    (StatusCode::OK, Json(json!({"stamp": stamp, "codebook": codebook}))).into_response()
}

#[derive(Deserialize)]
pub struct TexRevisionsQuery {
    path: Option<String>,
}

/// GET /texrevisions?path=… — réponses de l'agent à la ronde d'annotations
/// du fichier (`tex_revisions.json`, écrit par le runtime). L'éditeur LaTeX
/// l'interroge pendant une ronde ; rien n'est écrit ici.
pub async fn get_texrevisions(Query(query): Query<TexRevisionsQuery>) -> impl IntoResponse {
    let path = query.path.unwrap_or_default();
    if path.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "path manquant");
    }
    let result = tokio::task::spawn_blocking(move || {
        atelier_core::tex_revisions::entry(&atelier_core::tex_revisions::default_dir(), &path)
    })
    .await;
    match result {
        Ok(Ok(entry)) => (StatusCode::OK, Json(json!({"revisions": entry}))).into_response(),
        Ok(Err(error)) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

/// GET /pdfannot-all — les annotations Zotero communes, superposees aux
/// annotations des PDF du projet courant pour la portee « Bibliotheque ».
pub async fn get_pdfannot_all(State(state): State<AppState>) -> impl IntoResponse {
    let result = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let shared = with_shared_pdf_store(&state.root, |store| Ok((store.clone(), false)))?;
        let mut combined = (*read_pdf_store(&legacy_pdf_annots_path(&state.root))?).clone();
        if let (Some(combined), Some(shared)) = (combined.as_object_mut(), shared.as_object()) {
            for (rel, annots) in shared {
                if is_zotero_pdf_rel(rel) { combined.insert(rel.clone(), annots.clone()); }
            }
        }
        Ok(combined)
    }).await;
    match result {
        Ok(Ok(annots)) => (StatusCode::OK, Json(json!({"annots":annots}))).into_response(),
        Ok(Err(error)) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

pub async fn post_pdfannot(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    // Amélioration de sécurité vs Python (pas de garde) : loopback + cap 64 Mo.
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "loopback origin required");
    }
    if let Some(len) = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        && len > 64 * 1024 * 1024
    {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({"error": "payload too large"})),
        )
            .into_response();
    }
    let rel_key = body
        .get("rel")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if rel_key.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "rel required");
    }
    let result = tokio::task::spawn_blocking(move || {
        let library = is_zotero_pdf_rel(&rel_key);
        state.pdf_writes.apply(library, &rel_key, &body, || {
            if library {
                let shared_path = shared_pdf_annots_path(&state.root);
                with_shared_pdf_store(&state.root, |store| {
                    apply_pdf_store_update(&shared_path, std::sync::Arc::make_mut(store), &rel_key, &body)?;
                    Ok(((), true))
                })
            } else {
                let store_path = legacy_pdf_annots_path(&state.root);
                let _lock = pdf_annots::lock(atelier_core::durable::parent_dir(&store_path))?;
                let mut store = read_pdf_store(&store_path)?;
                apply_pdf_store_update(&store_path, std::sync::Arc::make_mut(&mut store), &rel_key, &body)?;
                write_pdf_store(&store_path, &store)
            }
        })
    }).await.unwrap_or_else(|error| Err(error.to_string()));
    match result {
        Ok(()) => (StatusCode::OK, Json(json!({"ok": true}))).into_response(),
        Err(error) if error == pdf_writes::STALE => json_error(StatusCode::CONFLICT, error),
        Err(error)
            if error == pdf_writes::INVALID
                || error == "removeIds must be an array of strings"
                || error == "known must be an array of strings"
                || error == "annots must be an array" =>
        {
            json_error(StatusCode::BAD_REQUEST, error)
        }
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error),
    }
}

// ---------------------------------------------------------------------------
// POST /export-png
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ExportPngBody {
    rel: Option<String>,
    name: Option<String>,
    svg: String,
    dpi: Option<Value>,
}

pub async fn export_png(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ExportPngBody>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    if body.svg.is_empty() || body.svg.len() > 64 * 1024 * 1024 {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({"error": "empty or oversized svg"})),
        )
            .into_response();
    }
    if !crate::files::text_head(&body.svg, 4000).contains("<svg") {
        return json_error(StatusCode::BAD_REQUEST, "not an svg payload");
    }
    let dpi = body
        .dpi
        .as_ref()
        .and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_f64().map(|f| f as i64))
                .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        })
        .map(|d| d.clamp(72, 1200))
        .unwrap_or(300);

    let rel = body
        .rel
        .as_deref()
        .or(body.name.as_deref())
        .unwrap_or("")
        .to_string();
    let Ok(dst) = safe_project_path(&state.root, &rel) else {
        return json_error(StatusCode::BAD_REQUEST, "svg not found / non-svg / symlink");
    };
    let is_svg = dst
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("svg"));
    if !is_svg || !dst.is_file() || dst.is_symlink() {
        return json_error(StatusCode::BAD_REQUEST, "svg not found / non-svg / symlink");
    }
    // Sibling .png (Python: dst[:-4] + ".png" for paths ending in .svg).
    let mut png = dst.clone();
    png.set_extension("png");
    if png.is_symlink() || safe_project_path(&state.root, &png.to_string_lossy()).is_err() {
        return json_error(StatusCode::BAD_REQUEST, "bad png output path");
    }

    let Some(rsvg) = which("rsvg-convert") else {
        return (
            StatusCode::NOT_IMPLEMENTED,
            Json(json!({
                "error": "rsvg-convert not installed (brew install librsvg / apt install librsvg2-bin)"
            })),
        )
            .into_response();
    };

    let parent = dst.parent().unwrap_or_else(|| Path::new("."));
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_svg = parent.join(format!(".exp.{nonce}.svg"));
    let tmp_png = parent.join(format!(".exp.{nonce}.png"));
    if let Err(error) = fs::write(&tmp_svg, body.svg.as_bytes()) {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    // Create empty tmp_png so path exists for -o (like mkstemp + close).
    let _ = fs::File::create(&tmp_png);

    let mut cmd = Command::new(&rsvg);
    cmd.args([
        "--dpi-x",
        &dpi.to_string(),
        "--dpi-y",
        &dpi.to_string(),
        "-o",
    ])
    .arg(&tmp_png)
    .arg(&tmp_svg)
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .kill_on_drop(true);

    let result = tokio::time::timeout(Duration::from_secs(120), cmd.output()).await;
    let cleanup = || {
        let _ = fs::remove_file(&tmp_svg);
        let _ = fs::remove_file(&tmp_png);
    };

    match result {
        Ok(Ok(output)) => {
            let size = fs::metadata(&tmp_png).map(|m| m.len()).unwrap_or(0);
            if !output.status.success() || size == 0 {
                let err = String::from_utf8_lossy(&output.stderr);
                let count = err.chars().count();
                let tail: String = err.chars().skip(count.saturating_sub(300)).collect();
                cleanup();
                return json_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("rsvg-convert failed: {tail}"),
                );
            }
            if let Err(error) = fs::rename(&tmp_png, &png) {
                cleanup();
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
            }
            let _ = fs::remove_file(&tmp_svg);
            (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "path": project_rel(&state.root, &png),
                    "dpi": dpi,
                })),
            )
                .into_response()
        }
        Ok(Err(error)) => {
            cleanup();
            json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
        }
        Err(_) => {
            cleanup();
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "rsvg-convert timed out")
        }
    }
}

// ---------------------------------------------------------------------------
// GET /lint (STUDIO side-car ; always registered, available:false otherwise)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct LintQuery {
    path: Option<String>,
}

pub async fn lint(Query(query): Query<LintQuery>) -> impl IntoResponse {
    // Python only exposes this under STUDIO; when registered we still apply the
    // same path policy: ~/Documents or ~/Desktop, *.py only.
    let requested = query.path.as_deref().unwrap_or("");
    let expanded = if requested.starts_with('~') {
        let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
        if requested == "~" {
            home
        } else if let Some(rest) = requested.strip_prefix("~/") {
            format!("{home}/{rest}")
        } else {
            requested.to_string()
        }
    } else {
        requested.to_string()
    };
    let Ok(p) = fs::canonicalize(&expanded) else {
        return (StatusCode::OK, Json(json!({"available": false}))).into_response();
    };
    let home = std::env::var("HOME").unwrap_or_default();
    let allowed = ["Documents", "Desktop"].iter().any(|d| {
        let base = PathBuf::from(&home).join(d);
        p.starts_with(&base)
    });
    if !allowed || p.extension().and_then(|e| e.to_str()) != Some("py") || !p.is_file() {
        return (StatusCode::OK, Json(json!({"available": false}))).into_response();
    }
    let Some(ruff) = which("ruff") else {
        return (StatusCode::OK, Json(json!({"available": false}))).into_response();
    };
    let mut cmd = Command::new(ruff);
    cmd.args(["check", "--output-format", "json", "--quiet"])
        .arg(&p)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let output = match tokio::time::timeout(Duration::from_secs(5), cmd.output()).await {
        Ok(Ok(o)) => o,
        _ => return (StatusCode::OK, Json(json!({"available": false}))).into_response(),
    };
    let diags: Vec<Value> = serde_json::from_slice(&output.stdout).unwrap_or_default();
    let out: Vec<Value> = diags
        .into_iter()
        .take(200)
        .map(|d| {
            let loc = d.get("location").cloned().unwrap_or(Value::Null);
            json!({
                "row": loc.get("row").and_then(Value::as_i64).unwrap_or(1),
                "col": loc.get("column").and_then(Value::as_i64).unwrap_or(1),
                "code": d.get("code").and_then(Value::as_str).unwrap_or(""),
                "message": d.get("message").and_then(Value::as_str).unwrap_or(""),
            })
        })
        .collect();
    (
        StatusCode::OK,
        Json(json!({"available": true, "diagnostics": out})),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compilation_is_incremental_unless_force_is_explicit() {
        assert!(!latexmk_args("./main.tex", false).contains(&"-g".into()));
        assert!(latexmk_args("./main.tex", true).contains(&"-g".into()));
        assert!(latexmk_args("./main.tex", false).contains(&"-synctex=1".into()));
        let request: CompileBody = serde_json::from_value(json!({"path": "main.tex"})).unwrap();
        assert!(!request.force);
    }

    #[tokio::test]
    async fn compile_requests_share_one_worker_and_one_latest_followup() {
        use std::sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        };
        let root = PathBuf::from("/test/compile_requests_share_one_worker.tex");
        let calls = Arc::new(AtomicUsize::new(0));
        let entered = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new(tokio::sync::Notify::new());
        let runner = {
            let calls = calls.clone();
            let entered = entered.clone();
            let release = release.clone();
            move |_: PathBuf, force| {
                let calls = calls.clone();
                let entered = entered.clone();
                let release = release.clone();
                async move {
                    let call = calls.fetch_add(1, Ordering::SeqCst) + 1;
                    if call == 1 {
                        entered.notify_one();
                        release.notified().await;
                    }
                    json!({"ok": true, "call": call, "force": force})
                }
            }
        };
        let first = tokio::spawn(coordinated_compile_with(
            root.clone(),
            false,
            runner.clone(),
        ));
        entered.notified().await;
        let mut queued = Vec::new();
        for n in 0..8 {
            queued.push(tokio::spawn(coordinated_compile_with(
                root.clone(),
                n == 7,
                runner.clone(),
            )));
        }
        // Give every request a turn to join the running job before release.
        for _ in 0..16 {
            tokio::task::yield_now().await;
        }
        release.notify_one();
        let response = first.await.unwrap();
        assert_eq!(response["call"], 2);
        assert_eq!(response["force"], true);
        for request in queued {
            assert_eq!(request.await.unwrap(), response);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        // A later request must check changed dependencies, not reuse a result.
        assert_eq!(
            coordinated_compile_with(root, false, runner).await["call"],
            3
        );
    }

    #[tokio::test]
    async fn statfile_keeps_the_previous_pdf_date_while_compiling() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("main.tex");
        let pdf = dir.path().join("main.pdf");
        fs::write(&pdf, b"%PDF old").unwrap();
        let before = atelier_core::file_mtime_secs(&pdf).unwrap();
        assert_eq!(frozen_pdf_mtime(&pdf), None);
        let entered = std::sync::Arc::new(tokio::sync::Notify::new());
        let release = std::sync::Arc::new(tokio::sync::Notify::new());
        let runner = {
            let (entered, release, pdf) = (entered.clone(), release.clone(), pdf.clone());
            move |_: PathBuf, _| {
                let (entered, release, pdf) = (entered.clone(), release.clone(), pdf.clone());
                async move {
                    // pdflatex en pleine passe : PDF réécrit, encore incomplet.
                    std::thread::sleep(Duration::from_millis(20));
                    fs::write(&pdf, b"%PDF half").unwrap();
                    entered.notify_one();
                    release.notified().await;
                    json!({"ok": true})
                }
            }
        };
        let compile = tokio::spawn(coordinated_compile_with(root, false, runner));
        entered.notified().await;
        assert_ne!(atelier_core::file_mtime_secs(&pdf).unwrap(), before);
        assert_eq!(frozen_pdf_mtime(&pdf), Some(Some(before)));
        // Un autre PDF du projet n'est pas concerné.
        assert_eq!(frozen_pdf_mtime(&dir.path().join("other.pdf")), None);
        release.notify_one();
        compile.await.unwrap();
        assert_eq!(frozen_pdf_mtime(&pdf), None);
    }

    #[test]
    fn progress_counts_latexmk_passes_and_shipped_pages() {
        let mut p = CompileProgress::default();
        p.advance("Rc files read:");
        p.advance("Run number 1 of rule 'pdflatex'");
        assert_eq!((p.pass, p.page, p.stage), (1, 0, "tex"));
        p.advance("(./main.aux) [1{/usr/local/texlive/2025/texmf-var/fonts/map/pdftex/updmap/pdftex.map}] [2 <./fig/a.png>]");
        p.advance(" [3] [4]");
        assert_eq!(p.page, 4);
        p.advance("Run number 1 of rule 'bibtex main'");
        assert_eq!((p.pass, p.stage), (1, "bib"));
        p.advance("Run number 2 of rule 'pdflatex'");
        assert_eq!((p.pass, p.page, p.stage), (2, 0, "tex"));
        p.advance("[1]");
        assert_eq!(p.page, 1);
    }

    #[test]
    fn progress_follows_tectonic_notes() {
        let mut p = CompileProgress::default();
        p.advance("note: Running TeX ...");
        p.advance("note: Running BibTeX ...");
        assert_eq!((p.pass, p.stage), (1, "bib"));
        p.advance("note: Rerunning TeX because \"main.aux\" changed ...");
        assert_eq!((p.pass, p.stage), (2, "tex"));
    }

    #[test]
    fn page_markers_ignore_brackets_that_are_not_pages() {
        assert_eq!(last_shipped_page("[1/2]"), None);
        assert_eq!(
            last_shipped_page("Overfull \\hbox (1.2pt too wide) []\\OT1/cmr/m/n/10 x"),
            None
        );
        assert_eq!(last_shipped_page("see Table[3]"), None);
        assert_eq!(last_shipped_page("[0]"), None);
        assert_eq!(last_shipped_page("[12]"), Some(12));
        assert_eq!(last_shipped_page("] [7"), Some(7));
        assert_eq!(last_shipped_page("[8{/a.enc}]"), Some(8));
    }

    #[tokio::test]
    async fn progress_is_published_while_compiling_and_cleared_after() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("main.tex");
        assert_eq!(progress_json(&root)["running"], json!(false));
        assert!(!compiling(&root));
        let guard = ProgressGuard::start(&root);
        assert!(compiling(&root));
        let stream: &[u8] = b"Run number 1 of rule 'pdflatex'\n[1] [2]\n";
        let log = pump_compiler_stream(Some(stream), root.clone()).await;
        assert_eq!(log, stream);
        let live = progress_json(&root);
        assert_eq!(live["running"], json!(true));
        assert_eq!(
            (live["pass"].clone(), live["page"].clone()),
            (json!(1), json!(2))
        );
        // TeX aligne ses pages sur une même ligne, longue d'un millier de
        // caractères : le compte avance sans attendre qu'elle finisse.
        let stream: &[u8] = b"[3] [4] [5";
        assert_eq!(pump_compiler_stream(Some(stream), root.clone()).await, stream);
        assert_eq!(progress_json(&root)["page"], json!(5));
        drop(guard);
        assert_eq!(progress_json(&root)["running"], json!(false));
    }

    #[tokio::test]
    async fn un_journal_sans_retours_reste_borne_et_conserve_la_derniere_erreur() {
        let root = PathBuf::from("/test/log_limit.tex");
        let _progress = ProgressGuard::start(&root);
        let mut stream = b"Run number 1 of rule 'pdflatex'\n".to_vec();
        stream.resize(5 * LOG_TAIL, b'x');
        let end = b"\n[51]\n! erreur finale\n";
        stream.extend_from_slice(end);
        let log = pump_compiler_stream(Some(stream.as_slice()), root.clone()).await;
        assert!(log.starts_with(b"Run number 1"));
        assert!(log.ends_with(end));
        assert!(log.len() <= LOG_HEAD + LOG_TAIL + 64);
        assert_eq!(progress_json(&root)["page"], 51);
    }

    #[tokio::test]
    async fn une_tache_de_compilation_interrompue_ne_bloque_pas_la_suivante() {
        let root = PathBuf::from("/test/panic_worker.tex");
        let first = coordinated_compile_with(root.clone(), false, |_, _| async {
            panic!("arrêt simulé")
        });
        let stopped = tokio::time::timeout(Duration::from_secs(2), first).await.unwrap();
        assert_eq!(stopped["ok"], false);
        let next = coordinated_compile_with(root, false, |_, _| async { json!({"ok":true}) }).await;
        assert_eq!(next["ok"], true);
    }

    #[test]
    fn la_recuperation_est_visible() {
        let message = "Copie précédente conservée dans /projet/.fig_thumbs/tex-recuperation";
        let mut response = json!({
            "ok": false, "error": "Erreur TeX", "log": "journal intégral\n",
            "issues": [{"severity": "error", "message": "Erreur TeX", "line": 2}]
        });
        signaler_recuperation(&mut response, message);
        assert_eq!(response["log"], "journal intégral\n");
        assert_eq!(response["error"], format!("Erreur TeX\n{message}"));
        assert_eq!(response["issues"][0]["line"], 2);
        assert_eq!(response["issues"][1]["severity"], "error");
        assert_eq!(response["issues"][1]["message"], message);
        assert_eq!(response["issues"][1]["text"][0], message);

        let mut timeout = json!({"ok": false, "error": "compilation > 180 s"});
        signaler_recuperation(&mut timeout, message);
        assert_eq!(timeout["issues"][0]["message"], format!("compilation > 180 s\n{message}"));
        assert_eq!(timeout["error"], timeout["issues"][0]["message"]);
    }

    #[test]
    fn a_failed_compile_that_left_the_pdf_untouched_flags_it_stale() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("main.pdf");
        let mut missing = json!({"ok": false});
        mark_stale_pdf(&mut missing, &pdf, None);
        assert!(missing.get("stale").is_none());
        std::fs::write(&pdf, b"%PDF").unwrap();
        let before = atelier_core::file_mtime_secs(&pdf).ok();
        let mut kept = json!({"ok": false});
        mark_stale_pdf(&mut kept, &pdf, before);
        assert_eq!(kept["stale"], json!(true));
        let mut fresh = json!({"ok": false});
        mark_stale_pdf(&mut fresh, &pdf, None);
        assert!(fresh.get("stale").is_none());
    }

    /// Deux panneaux partagent une compilation : chacun reçoit les liens de
    /// son point de vue, écrits sous la racine que l'app connaît.
    #[cfg(unix)]
    #[test]
    fn issues_link_to_the_project_file_for_the_pane_that_asked() {
        let dir = tempfile::tempdir().unwrap();
        let real = fs::canonicalize(dir.path()).unwrap();
        let these = real.join("projet/these");
        fs::create_dir_all(these.join("chapitres")).unwrap();
        fs::create_dir_all(real.join("texlive")).unwrap();
        for file in ["projet/these/main.tex", "projet/these/chapitres/un.tex", "projet/refs.bib", "texlive/babel.sty"] {
            fs::write(real.join(file), "x").unwrap();
        }
        // L'app a ouvert le projet par un lien symbolique.
        let known = real.join("lien");
        std::os::unix::fs::symlink(real.join("projet"), &known).unwrap();
        let sty = real.join("texlive/babel.sty");
        let shared = json!({"ok": false, "issues": [
            {"message": "a", "file": "./chapitres/un.tex", "line": 5},
            {"message": "b", "file": "../refs.bib", "line": 3},
            {"message": "c", "file": sty.to_string_lossy(), "line": 9},
            {"message": "d", "file": null, "line": null},
            {"message": "e", "file": "./main.out", "line": 1},
        ]});
        let main = these.join("main.tex");
        let from_main = {
            let mut response = shared.clone();
            link_issues(&mut response, &main, &main, &known);
            response
        };
        let place = |response: &Value, index: usize| {
            let issue = &response["issues"][index];
            (issue["name"].clone(), issue["source"].clone(), issue["sameFile"].clone())
        };
        let under = |file: &str| json!(known.join(file).to_string_lossy());
        assert_eq!(
            place(&from_main, 0),
            (json!("chapitres/un.tex"), under("these/chapitres/un.tex"), json!(false))
        );
        assert_eq!(place(&from_main, 1), (json!("refs.bib"), under("refs.bib"), json!(false)));
        assert_eq!(place(&from_main, 2), (json!("babel.sty"), json!(null), json!(false)));
        assert_eq!(place(&from_main, 3), (json!(null), json!(null), json!(null)));
        // Fichier disparu : rien à ouvrir.
        assert_eq!(place(&from_main, 4), (json!("main.out"), json!(null), json!(false)));

        let mut from_chapter = shared.clone();
        link_issues(&mut from_chapter, &main, &these.join("chapitres/un.tex"), &known);
        assert_eq!(from_chapter["issues"][0]["sameFile"], json!(true));
    }

    #[test]
    fn errors_without_a_list_still_say_where() {
        let issue = |severity, message: &str, file: Option<&str>, fault| Explained {
            issue: tex_log::Issue {
                severity,
                message: message.into(),
                file: file.map(str::to_owned),
                line: file.map(|_| 5),
                context: tex_log::Context::default(),
            },
            fault,
        };
        let fault = Fault {
            text: vec!["Commande inconnue : ".into(), "\\Si".into()],
            hint: vec!["Vouliez-vous dire ".into(), "\\SI".into(), " ?".into()],
            place: Some(tex_fault::Place {
                file: "./chapitres/deux.tex".into(),
                line: 12,
                from: 3,
                word: "\\Si".into(),
            }),
            fix: Some("\\SI".into()),
        };
        assert_eq!(
            errors_text(&[
                issue(Severity::Error, "Missing number.", Some("./chapitres/un.tex"), None),
                issue(Severity::Error, "Undefined control sequence", Some("./main.tex"), Some(fault)),
                issue(Severity::Error, "pdfTeX error", None, None),
                issue(Severity::Warning, "Overfull", Some("./main.tex"), None),
            ]),
            "chapitres/un.tex, l. 5 : Missing number.\n\
             chapitres/deux.tex, l. 12 : Commande inconnue : \\Si. Vouliez-vous dire \\SI ?\n\
             pdfTeX error"
        );
    }

    #[test]
    fn latexmk_or_tectonic_discovery_does_not_panic() {
        let _ = latexmk_bin();
        let _ = tectonic_bin();
    }

    #[test]
    fn prefix_argv_basename_neutralizes_dash_prefixed_names() {
        // plan 063, SEC-07 : ./ seul suffit déjà à lever l'ambiguïté argv,
        // même pour un nom hostile qui commencerait par '-'.
        assert_eq!(prefix_argv_basename("-evil.tex"), "./-evil.tex");
    }

    #[test]
    fn safe_argv_basename_prefixes_dot_slash() {
        assert_eq!(safe_argv_basename("main.tex").unwrap(), "./main.tex");
    }

    #[test]
    fn safe_argv_basename_refuses_dash_prefixed_name_upfront() {
        // Ceinture-bretelles : refus explicite en amont, avec message clair,
        // même si `./` seul lèverait déjà l'ambiguïté.
        let err = safe_argv_basename("-evil.tex").unwrap_err();
        assert!(err.contains("-evil.tex"));
    }

    #[test]
    fn a_reviewer_state_set_from_the_chat_survives_an_older_editor_save() {
        let store = json!({"tex-comments:/p/main.tex": [{"id": "rv1-1", "by": "reviewer", "review": {
            "state": "done", "stateAt": 20, "chatAt": 15, "likely": {"settled": true, "reason": "r", "at": 12}}}]});
        // copie de l'éditeur prise avant : état et avis plus anciens
        let body = json!({"annots": [{"id": "rv1-1", "by": "reviewer", "review": {"state": "todo", "stateAt": 10, "refused": 30}}],
            "known": ["rv1-1"]});
        let merged = updated_annotations(&store, "tex-comments:/p/main.tex", &body).unwrap();
        let review = &merged[0]["review"];
        assert_eq!(review["state"], "done");
        assert_eq!(review["chatAt"], 15);
        assert_eq!(review["likely"]["settled"], true);
        assert_eq!(review["refused"], 30);
        // un geste plus récent de l'éditeur gagne
        let body = json!({"annots": [{"id": "rv1-1", "by": "reviewer", "review": {"state": "agenda", "stateAt": 25}}], "known": ["rv1-1"]});
        let merged = updated_annotations(&store, "tex-comments:/p/main.tex", &body).unwrap();
        assert_eq!(merged[0]["review"]["state"], "agenda");
    }

    #[test]
    fn a_reviewer_note_read_again_is_not_undone_by_an_older_screen() {
        let rel = "tex-comments:/p/main.tex";
        let note = |text: &str, line: u64, read: u64, state_at: u64| {
            json!({"id": "rv1-ea", "by": "reviewer", "text": text, "comment": format!("{text}!"), "from": {"line": line, "ch": 0}, "to": {"line": line, "ch": 4},
                "review": {"rev": "r1", "readAt": read, "stateAt": state_at, "state": "done", "edit": {"base": text}}})
        };
        let store = json!({rel: [note("neuf", 9, 200, 0)], "tex-review:/p/main.tex": [{"rev": "r1"}]});
        let saved = |sent: Value, known: Value| updated_annotations(&store, rel, &json!({"annots": sent, "known": known})).unwrap();
        // L'écran montre encore la lecture d'avant, et vient de la classer.
        let mut older = note("vieux", 3, 100, 150);
        older["number"] = json!(4);
        let merged = saved(json!([older]), json!(["rv1-ea"]));
        assert_eq!((&merged[0]["text"], &merged[0]["from"]["line"], &merged[0]["review"]["edit"]["base"]), (&json!("neuf"), &json!(9), &json!("neuf")));
        assert_eq!((&merged[0]["review"]["stateAt"], &merged[0]["number"]), (&json!(150), &json!(4)));
        // Sa version est dans le texte depuis : rien n'a été décidé à l'écran,
        // qui ne la rouvre pas.
        let mut older = note("vieux", 3, 100, 0);
        older["review"]["state"] = json!("todo");
        assert_eq!(saved(json!([older]), json!(["rv1-ea"]))[0]["review"]["state"], "done");
        // Même lecture : l'écran suit le texte qu'on tape.
        let merged = saved(json!([note("neuf et tapé", 10, 200, 0)]), json!(["rv1-ea"]));
        assert_eq!((&merged[0]["text"], &merged[0]["review"]["edit"]["base"]), (&json!("neuf et tapé"), &json!("neuf et tapé")));
    }

    #[test]
    fn reviewer_notes_come_and_go_with_his_returns_only() {
        let rel = "tex-comments:/p/main.tex";
        let note = |id: &str| json!({"id": id, "by": "reviewer", "review": {"rev": "r1"}});
        let store = json!({rel: [note("ici")], "tex-review:/p/main.tex": [{"rev": "r1"}]});
        let ids = |store: &Value, body: Value| -> Vec<String> {
            updated_annotations(store, rel, &body).unwrap().as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap().to_string()).collect()
        };
        // Partie dans un autre fichier ou retirée : l'écran ne la ramène pas.
        // Revenue sans qu'il l'ait vu : il ne l'efface pas.
        let mine = json!({"id": "a", "by": "user"});
        assert_eq!(ids(&store, json!({"annots": [mine, note("partie")], "known": ["a", "ici", "partie"]})), ["a", "ici"]);
        // Le store a été refait : l'écran a la seule copie.
        assert_eq!(ids(&json!({}), json!({"annots": [note("ici")], "known": ["ici"]})), ["ici"]);
    }

    #[test]
    fn zotero_identity_is_global_but_project_paths_are_not() {
        assert!(is_zotero_pdf_rel("zotero/ABCD1234/article.pdf"));
        // une réponse de l'agent arrivée dans le store après la copie de
        // l'éditeur survit à sa sauvegarde
        let store = json!({"tex-comments:/p/main.tex": [{"id": "a1", "by": "agent", "thread": [
            {"id": "m1", "by": "user", "text": "pourquoi ?", "at": 1},
            {"id": "m2", "by": "agent", "text": "parce que", "at": 2}
        ]}]});
        let body = json!({"annots": [{"id": "a1", "by": "agent", "seen": 5, "thread": [
            {"id": "m1", "by": "user", "text": "pourquoi ?", "at": 1}
        ]}], "known": ["a1"]});
        let merged = updated_annotations(&store, "tex-comments:/p/main.tex", &body).unwrap();
        assert_eq!(merged[0]["seen"], 5);
        let texts: Vec<&str> = merged[0]["thread"].as_array().unwrap().iter().map(|m| m["text"].as_str().unwrap()).collect();
        assert_eq!(texts, ["pourquoi ?", "parce que"]);
        assert!(!is_zotero_pdf_rel("article.pdf"));
        assert!(!is_zotero_pdf_rel("zotero/SHORT/article.pdf"));
        assert!(!is_zotero_pdf_rel("zotero/ABCD1234/folder/article.pdf"));
    }

    #[test]
    fn legacy_zotero_merge_is_additive_and_idempotent() {
        let mut shared = json!({
            "zotero/ABCD1234/article.pdf": [
                {"id": "a1", "note": "version commune"}
            ]
        });
        let legacy = json!({
            "zotero/ABCD1234/article.pdf": [
                {"id": "a1", "note": "ancienne version"},
                {"id": "a2", "note": "annotation d'un autre projet"}
            ],
            "article.pdf": [
                {"id": "local", "note": "reste dans le projet"}
            ]
        });

        assert!(merge_legacy_zotero_entries(&mut shared, &legacy));
        let annots = shared["zotero/ABCD1234/article.pdf"].as_array().unwrap();
        assert_eq!(annots.len(), 2);
        assert_eq!(annots[0]["note"], "version commune");
        assert!(shared.get("article.pdf").is_none());
        assert!(!merge_legacy_zotero_entries(&mut shared, &legacy));
    }

    #[test]
    fn a_save_keeps_annotations_its_writer_never_saw() {
        let rel = "zotero/ABCD1234/article.pdf";
        let store = json!({rel: [
            {"id": "a", "note": "vue par le lecteur"},
            {"id": "b", "note": "vue puis supprimée"},
            {"id": "c", "note": "posée par le MCP pendant ce temps"},
            {"note": "sans id"}
        ]});
        let body = json!({"rel": rel, "known": ["a", "b"], "annots": [
            {"id": "a", "note": "modifiée"},
            {"id": "d", "note": "nouvelle"}
        ]});
        let merged = updated_annotations(&store, rel, &body).unwrap();
        let ids: Vec<_> = merged
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a["id"].as_str().unwrap_or("?"))
            .collect();
        assert_eq!(ids, ["a", "d", "c"]);
        assert_eq!(merged[0]["note"], "modifiée");
    }

    #[test]
    fn a_save_without_known_still_replaces_the_list() {
        let rel = "zotero/ABCD1234/article.pdf";
        let store = json!({rel: [{"id": "c"}]});
        let merged =
            updated_annotations(&store, rel, &json!({"rel": rel, "annots": [{"id": "a"}]}))
                .unwrap();
        assert_eq!(merged, json!([{"id": "a"}]));
        assert!(
            updated_annotations(
                &store,
                rel,
                &json!({"rel": rel, "known": [1], "annots": []})
            )
            .is_err()
        );
    }
}
