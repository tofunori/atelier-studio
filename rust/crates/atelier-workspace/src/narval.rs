//! Read-only Narval/Slurm bridge used by the desktop workspace.
//!
//! The bridge never persists SSH material and never exposes mutating commands.

use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::io::Read;
use std::path::{Component, Path};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_STDOUT: usize = 2 * 1024 * 1024;
const MAX_STDERR: usize = 64 * 1024;
const SSH_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_DIRECTORY_ENTRIES: usize = 500;
const MAX_RUN_FILES: usize = 300;
const MAX_TAIL_LINES: u32 = 2_000;

#[derive(Debug, Clone, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct NarvalError {
    pub code: String,
    pub message: String,
}

impl NarvalError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct NarvalProfile {
    pub id: String,
    pub host: String,
    pub gateway: Option<String>,
    pub roots: Vec<String>,
}

/// Grappes Alliance surveillées par la surface. Même protocole SSH, mêmes
/// commandes Slurm : seuls l'alias distant et les racines changent. L'alias
/// et la passerelle éventuelle (`ssh <passerelle> -t ssh <alias>`) viennent
/// du réglage des intégrations : aucune grappe n'est contactée sans lui.
const PROFILES: &[(&str, &str)] = &[("narval", "NARVAL"), ("rorqual", "RORQUAL")];

pub fn known_profiles() -> impl Iterator<Item = (&'static str, &'static str)> {
    PROFILES.iter().copied()
}

impl NarvalProfile {
    pub fn from_env(id: &str) -> Result<Self, NarvalError> {
        Self::resolve(id, &atelier_integrations::Integrations::load())
    }

    /// `ATELIER_<ID>_HOST` / `_GATEWAY` restent honorées (via
    /// `atelier_integrations`), `_ROOTS` aussi.
    pub fn resolve(
        id: &str,
        integrations: &atelier_integrations::Integrations,
    ) -> Result<Self, NarvalError> {
        if !PROFILES.iter().any(|(known, _)| *known == id) {
            return Err(NarvalError::new("invalid_profile", "profil de grappe inconnu"));
        }
        let Some(target) = integrations.cluster(id) else {
            return Err(NarvalError::new(
                "not_configured",
                "grappe non configurée (Réglages > Intégrations)",
            ));
        };
        let (host, gateway) = (target.host, target.gateway);
        if !valid_ssh_alias(&host)
            || gateway.as_deref().is_some_and(|value| !valid_ssh_alias(value))
        {
            return Err(NarvalError::new(
                "invalid_profile",
                "alias SSH de grappe invalide",
            ));
        }
        let prefix = format!("ATELIER_{}", id.to_uppercase());
        let roots = std::env::var(format!("{prefix}_ROOTS"))
            .unwrap_or_else(|_| "/home,/project,/scratch,/lustre06,/lustre07".into())
            .split(',')
            .map(str::trim)
            .filter(|root| root.starts_with('/'))
            .map(str::to_string)
            .collect::<Vec<_>>();
        Ok(Self {
            id: id.into(),
            host,
            gateway,
            roots,
        })
    }

    /// Cible et commande ssh : directe, ou rebond par la passerelle
    /// (`ssh <passerelle> ssh <alias> <commande>`). Partagé avec la
    /// soumission de tâches (`compute::submit`).
    pub(crate) fn ssh_invocation(&self, remote_command: &str) -> (String, String) {
        match &self.gateway {
            Some(gateway) => (
                gateway.clone(),
                format!(
                    "ssh -o BatchMode=yes -o ConnectTimeout=8 -o ServerAliveInterval=5 -o ServerAliveCountMax=1 -- {} {}",
                    shell_quote(&self.host),
                    shell_quote(remote_command),
                ),
            ),
            None => (self.host.clone(), remote_command.to_string()),
        }
    }

    pub(crate) fn validate_path(&self, raw: &str) -> Result<String, NarvalError> {
        if raw.contains('\0') || !raw.starts_with('/') {
            return Err(NarvalError::new(
                "invalid_path",
                "chemin distant absolu requis",
            ));
        }
        let path = Path::new(raw);
        if path
            .components()
            .any(|component| matches!(component, Component::ParentDir))
        {
            return Err(NarvalError::new(
                "invalid_path",
                "le chemin distant ne peut pas contenir ..",
            ));
        }
        let normalized = path.to_string_lossy().trim_end_matches('/').to_string();
        let normalized = if normalized.is_empty() {
            "/".into()
        } else {
            normalized
        };
        if !self.roots.iter().any(|root| {
            normalized == *root
                || normalized.starts_with(&format!("{}/", root.trim_end_matches('/')))
        }) {
            return Err(NarvalError::new(
                "invalid_path",
                "chemin hors des racines Narval autorisées",
            ));
        }
        Ok(normalized)
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NarvalStatus {
    pub profile: String,
    pub host: String,
    pub gateway: Option<String>,
    pub home: String,
    pub roots: Vec<String>,
    pub connected: bool,
    pub slurm_available: bool,
    pub observed_at_ms: u128,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteEntry {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub size: u64,
    pub modified_at: f64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunFileEntry {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub modified_at: f64,
    pub attribution: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunFileRoot {
    pub path: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NarvalRunFiles {
    pub job_id: String,
    pub work_dir: String,
    pub roots: Vec<RunFileRoot>,
    pub entries: Vec<RunFileEntry>,
    pub truncated: bool,
    pub observed_at_ms: u128,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SlurmJob {
    pub id: String,
    pub name: String,
    pub state: String,
    pub elapsed: String,
    pub cpus: u32,
    pub partition: String,
    pub reason: String,
    pub work_dir: String,
    pub started_at: String,
    pub ended_at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NarvalSnapshot {
    pub profile: String,
    pub active: Vec<SlurmJob>,
    pub recent: Vec<SlurmJob>,
    pub observed_at_ms: u128,
    /// Décalage de l'horloge de la grappe (`-0500`) : Slurm écrit ses dates
    /// en heure locale, sans le dire.
    #[serde(skip)]
    pub zone: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SlurmJobDetail {
    pub job: SlurmJob,
    pub requested_memory: String,
    pub submitted_at: String,
    pub stdout_path: String,
    pub stderr_path: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteTextPreview {
    pub path: String,
    pub content: String,
    pub truncated: bool,
    pub observed_at_ms: u128,
}

fn observed_at_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn valid_ssh_alias(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b'@'))
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn read_bounded(mut reader: impl Read, limit: usize) -> Vec<u8> {
    let mut bytes = Vec::new();
    let _ = reader
        .by_ref()
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes);
    bytes.truncate(limit);
    bytes
}

fn classify_ssh_error(stderr: &str) -> NarvalError {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("permission denied") || lower.contains("publickey") {
        NarvalError::new("auth", "authentification SSH Narval requise")
    } else if lower.contains("could not resolve")
        || lower.contains("no route")
        || lower.contains("connection refused")
    {
        NarvalError::new(
            "unavailable",
            "Narval est inaccessible depuis cette machine",
        )
    } else {
        NarvalError::new("command_failed", stderr.trim().to_string())
    }
}

fn run_ssh(profile: &NarvalProfile, remote_command: &str) -> Result<String, NarvalError> {
    let (target, command) = profile.ssh_invocation(remote_command);
    let target = target.as_str();
    let mut child = Command::new("ssh")
        .args([
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=8",
            "-o",
            "ServerAliveInterval=5",
            "-o",
            "ServerAliveCountMax=1",
            "--",
        ])
        .arg(target)
        .arg(command)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| {
            NarvalError::new("unavailable", format!("impossible de lancer ssh: {error}"))
        })?;
    let stdout = child.stdout.take().expect("stdout piped");
    let stderr = child.stderr.take().expect("stderr piped");
    let out_reader = thread::spawn(move || read_bounded(stdout, MAX_STDOUT));
    let err_reader = thread::spawn(move || read_bounded(stderr, MAX_STDERR));
    let deadline = Instant::now() + SSH_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = out_reader.join();
                let _ = err_reader.join();
                return Err(NarvalError::new(
                    "timeout",
                    "Narval n'a pas répondu dans le délai imparti",
                ));
            }
            Err(error) => return Err(NarvalError::new("command_failed", error.to_string())),
        }
    };
    let stdout = String::from_utf8_lossy(&out_reader.join().unwrap_or_default()).into_owned();
    let stderr = String::from_utf8_lossy(&err_reader.join().unwrap_or_default()).into_owned();
    if status.success() {
        Ok(stdout)
    } else {
        Err(classify_ssh_error(&stderr))
    }
}

pub fn status(profile_id: &str) -> Result<NarvalStatus, NarvalError> {
    let profile = NarvalProfile::from_env(profile_id)?;
    let output = run_ssh(
        &profile,
        "printf '%s\\n' \"$HOME\"; if command -v squeue >/dev/null 2>&1; then printf 'slurm=1\\n'; else printf 'slurm=0\\n'; fi",
    )?;
    let mut lines = output.lines();
    let home = lines.next().unwrap_or("").trim().to_string();
    let slurm_available = lines.any(|line| line.trim() == "slurm=1");
    let mut roots = profile.roots.clone();
    if home.starts_with('/') && !roots.iter().any(|root| home.starts_with(root)) {
        roots.insert(0, home.clone());
    }
    Ok(NarvalStatus {
        profile: profile.id,
        host: profile.host,
        gateway: profile.gateway,
        home,
        roots,
        connected: true,
        slurm_available,
        observed_at_ms: observed_at_ms(),
    })
}

fn parse_job(fields: &[&str], recent: bool) -> Option<SlurmJob> {
    let id = fields.first()?.trim();
    if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    if recent {
        Some(SlurmJob {
            id: id.into(),
            name: fields.get(1).unwrap_or(&"").trim().into(),
            state: normalize_state(fields.get(2).unwrap_or(&"")),
            elapsed: fields.get(3).unwrap_or(&"").trim().into(),
            cpus: fields.get(4).unwrap_or(&"0").trim().parse().unwrap_or(0),
            partition: fields.get(5).unwrap_or(&"").trim().into(),
            reason: String::new(),
            work_dir: fields.get(8).unwrap_or(&"").trim().into(),
            started_at: fields.get(6).unwrap_or(&"").trim().into(),
            ended_at: fields.get(7).unwrap_or(&"").trim().into(),
        })
    } else {
        Some(SlurmJob {
            id: id.into(),
            name: fields.get(1).unwrap_or(&"").trim().into(),
            state: normalize_state(fields.get(2).unwrap_or(&"")),
            elapsed: fields.get(3).unwrap_or(&"").trim().into(),
            cpus: fields.get(4).unwrap_or(&"0").trim().parse().unwrap_or(0),
            partition: fields.get(5).unwrap_or(&"").trim().into(),
            reason: fields.get(6).unwrap_or(&"").trim().into(),
            work_dir: fields.get(7).unwrap_or(&"").trim().into(),
            started_at: String::new(),
            ended_at: String::new(),
        })
    }
}

fn normalize_state(raw: &str) -> String {
    raw.trim()
        .split(['+', ' '])
        .next()
        .unwrap_or("")
        .to_ascii_uppercase()
}

const ZONE_MARK: &str = "__ATELIER_ZONE__";

pub fn parse_snapshot(profile: &str, output: &str) -> NarvalSnapshot {
    let (active_raw, recent_raw) = output
        .split_once("__ATELIER_RECENT__\n")
        .unwrap_or((output, ""));
    let active = active_raw
        .lines()
        .filter_map(|line| parse_job(&line.split('|').collect::<Vec<_>>(), false))
        .collect::<Vec<_>>();
    let active_ids = active
        .iter()
        .map(|job| job.id.as_str())
        .collect::<std::collections::HashSet<_>>();
    let mut seen = std::collections::HashSet::new();
    let mut recent = recent_raw
        .lines()
        .filter_map(|line| parse_job(&line.split('|').collect::<Vec<_>>(), true))
        .filter(|job| !active_ids.contains(job.id.as_str()) && seen.insert(job.id.clone()))
        .collect::<Vec<_>>();
    recent.sort_by(|a, b| {
        let a_date = if a.ended_at.is_empty() || a.ended_at == "Unknown" {
            &a.started_at
        } else {
            &a.ended_at
        };
        let b_date = if b.ended_at.is_empty() || b.ended_at == "Unknown" {
            &b.started_at
        } else {
            &b.ended_at
        };
        b_date.cmp(a_date).then_with(|| b.id.cmp(&a.id))
    });
    recent.truncate(300);
    NarvalSnapshot {
        profile: profile.into(),
        active,
        recent,
        observed_at_ms: observed_at_ms(),
        zone: recent_raw
            .lines()
            .find_map(|line| line.strip_prefix(ZONE_MARK))
            .map(|zone| zone.trim().to_string())
            .filter(|zone| !zone.is_empty()),
    }
}

pub fn snapshot(profile_id: &str, days: u32) -> Result<NarvalSnapshot, NarvalError> {
    let profile = NarvalProfile::from_env(profile_id)?;
    let days = days.clamp(1, 90);
    let command = format!(
        "squeue --noheader --me --format='%i|%j|%T|%M|%C|%P|%R|%Z'; printf '__ATELIER_RECENT__\\n'; date '+{ZONE_MARK}%z'; sacct -X --allocations --starttime now-{days}days --user=\"$USER\" --noheader --parsable2 --format=JobIDRaw,JobName,State,Elapsed,AllocCPUS,Partition,Start,End,WorkDir 2>/dev/null || true"
    );
    let output = run_ssh(
        &profile,
        &command,
    )?;
    Ok(parse_snapshot(profile_id, &output))
}

pub fn parse_directory(path: &str, output: &str) -> Vec<RemoteEntry> {
    let mut entries = output
        .lines()
        .filter_map(|line| {
            let fields = line.split('\x1f').collect::<Vec<_>>();
            let name = fields.first()?.trim();
            if name.is_empty() {
                return None;
            }
            let kind = match fields.get(1).copied().unwrap_or("") {
                "d" => "directory",
                "l" => "symlink",
                _ => "file",
            };
            Some(RemoteEntry {
                name: name.into(),
                path: format!("{}/{}", path.trim_end_matches('/'), name),
                kind: kind.into(),
                size: fields.get(2).unwrap_or(&"0").parse().unwrap_or(0),
                modified_at: fields.get(3).unwrap_or(&"0").parse().unwrap_or(0.0),
            })
        })
        .take(MAX_DIRECTORY_ENTRIES)
        .collect::<Vec<_>>();
    entries.sort_by(|a, b| {
        let a_dir = a.kind == "directory";
        let b_dir = b.kind == "directory";
        b_dir
            .cmp(&a_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    entries
}

pub fn list_directory(profile_id: &str, path: &str) -> Result<Vec<RemoteEntry>, NarvalError> {
    let profile = NarvalProfile::from_env(profile_id)?;
    let path = profile.validate_path(path)?;
    let command = format!(
        "find {} -mindepth 1 -maxdepth 1 -printf '%f\\037%y\\037%s\\037%T@\\n' 2>/dev/null | head -n {}",
        shell_quote(&path), MAX_DIRECTORY_ENTRIES
    );
    let output = run_ssh(&profile, &command)?;
    Ok(parse_directory(&path, &output))
}

pub fn parse_job_detail(output: &str) -> Option<SlurmJobDetail> {
    let fields = output
        .lines()
        .find(|line| !line.trim().is_empty())?
        .split('|')
        .collect::<Vec<_>>();
    let job = SlurmJob {
        id: fields.first()?.trim().into(),
        name: fields.get(1).unwrap_or(&"").trim().into(),
        state: normalize_state(fields.get(2).unwrap_or(&"")),
        elapsed: fields.get(3).unwrap_or(&"").trim().into(),
        cpus: fields.get(4).unwrap_or(&"0").trim().parse().unwrap_or(0),
        partition: fields.get(6).unwrap_or(&"").trim().into(),
        reason: String::new(),
        work_dir: fields.get(10).unwrap_or(&"").trim().into(),
        started_at: fields.get(8).unwrap_or(&"").trim().into(),
        ended_at: fields.get(9).unwrap_or(&"").trim().into(),
    };
    let stdout_path = fields
        .get(11)
        .unwrap_or(&"")
        .trim()
        .replace("%j", &job.id)
        .replace("%A", &job.id);
    let stderr_path = fields
        .get(12)
        .unwrap_or(&"")
        .trim()
        .replace("%j", &job.id)
        .replace("%A", &job.id);
    Some(SlurmJobDetail {
        job,
        requested_memory: fields.get(5).unwrap_or(&"").trim().into(),
        submitted_at: fields.get(7).unwrap_or(&"").trim().into(),
        stdout_path,
        stderr_path,
    })
}

pub fn inspect_job(profile_id: &str, job_id: &str) -> Result<SlurmJobDetail, NarvalError> {
    if job_id.is_empty() || !job_id.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(NarvalError::new(
            "invalid_job",
            "identifiant Slurm invalide",
        ));
    }
    let profile = NarvalProfile::from_env(profile_id)?;
    let command = format!(
        "sacct -X -j {} --allocations --noheader --parsable2 --format=JobIDRaw,JobName,State,Elapsed,AllocCPUS,ReqMem,Partition,Submit,Start,End,WorkDir,StdOut,StdErr | head -n 1",
        job_id
    );
    let output = run_ssh(&profile, &command)?;
    parse_job_detail(&output).ok_or_else(|| NarvalError::new("not_found", "job Slurm introuvable"))
}

/// Fichiers où un job écrit : sa sortie, puis ses erreurs quand elles vont
/// ailleurs. Une grappe qui ne dit pas le chemin suit le nom par défaut.
fn log_paths(detail: &SlurmJobDetail) -> Vec<String> {
    let work_dir = &detail.job.work_dir;
    let named = |path: &str| resolve_remote_path(work_dir, &path.replace("%x", &detail.job.name));
    let out = if detail.stdout_path.is_empty() {
        named(&format!("slurm-{}.out", detail.job.id))
    } else {
        named(&detail.stdout_path)
    };
    let mut paths = vec![out];
    if !detail.stderr_path.is_empty() && named(&detail.stderr_path) != paths[0] {
        paths.push(named(&detail.stderr_path));
    }
    paths
}

/// Fin de la sortie d'un job. Vide tant qu'il n'a rien écrit.
pub fn job_log(
    profile_id: &str,
    job_id: &str,
    tail_lines: u32,
) -> Result<RemoteTextPreview, NarvalError> {
    let detail = inspect_job(profile_id, job_id)?;
    let profile = NarvalProfile::from_env(profile_id)?;
    let lines = tail_lines.clamp(1, MAX_TAIL_LINES);
    let paths = log_paths(&detail)
        .iter()
        .map(|path| profile.validate_path(path))
        .collect::<Result<Vec<_>, _>>()?;
    let command = paths
        .iter()
        .map(|path| format!("tail -n {lines} -- {} 2>/dev/null; ", shell_quote(path)))
        .collect::<String>()
        + "true";
    let content = run_ssh(&profile, &command)?;
    Ok(RemoteTextPreview {
        path: paths[0].clone(),
        truncated: content.len() >= MAX_STDOUT || content.lines().count() >= lines as usize,
        content,
        observed_at_ms: observed_at_ms(),
    })
}

fn resolve_remote_path(work_dir: &str, path: &str) -> String {
    if path.starts_with('/') {
        path.to_string()
    } else {
        format!("{}/{}", work_dir.trim_end_matches('/'), path)
    }
}

fn clean_logged_path(raw: &str) -> Option<String> {
    let path = raw
        .trim()
        .trim_matches(['\'', '"'])
        .trim_end_matches([',', ';']);
    path.starts_with('/').then(|| path.to_string())
}

pub fn extract_run_roots(log: &str) -> Vec<RunFileRoot> {
    let mut declared = Vec::new();
    let mut run_roots = Vec::new();
    let mut seen = HashSet::new();
    for token in log.lines().flat_map(str::split_whitespace) {
        let token = token.trim_matches(['[', ']']);
        let (source, raw) = ["output_root=", "output_dir=", "out_dir=", "out="]
            .iter()
            .find_map(|prefix| token.strip_prefix(prefix).map(|value| ("declared", value)))
            .or_else(|| token.strip_prefix("run_root=").map(|value| ("run-root", value)))
            .unwrap_or(("", ""));
        let Some(path) = clean_logged_path(raw) else {
            continue;
        };
        if !seen.insert(path.clone()) {
            continue;
        }
        let candidate = RunFileRoot {
            path,
            source: source.into(),
        };
        if source == "declared" {
            declared.push(candidate);
        } else {
            run_roots.push(candidate);
        }
    }
    if declared.is_empty() {
        run_roots
    } else {
        declared
    }
}

pub fn parse_run_manifest(raw: &str, work_dir: &str) -> Vec<String> {
    let Ok(value) = serde_json::from_str::<Value>(raw.trim()) else {
        return Vec::new();
    };
    let values = match &value {
        Value::Array(values) => values.as_slice(),
        Value::Object(object) => object
            .get("outputs")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]),
        _ => &[],
    };
    let mut seen = HashSet::new();
    values
        .iter()
        .filter_map(|value| {
            value.as_str().or_else(|| {
                value
                    .as_object()
                    .and_then(|object| object.get("path"))
                    .and_then(Value::as_str)
            })
        })
        .map(|path| resolve_remote_path(work_dir, path))
        .filter(|path| seen.insert(path.clone()))
        .take(MAX_RUN_FILES)
        .collect()
}

pub fn parse_run_file_records(raw: &str, attribution: &str) -> Vec<RunFileEntry> {
    raw.lines()
        .filter_map(|line| {
            let fields = line.split('\x1f').collect::<Vec<_>>();
            let path = fields.first()?.trim();
            if !path.starts_with('/') {
                return None;
            }
            Some(RunFileEntry {
                name: Path::new(path)
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or(path)
                    .to_string(),
                path: path.to_string(),
                size: fields.get(1).unwrap_or(&"0").parse().unwrap_or(0),
                modified_at: fields.get(2).unwrap_or(&"0").parse().unwrap_or(0.0),
                attribution: attribution.into(),
            })
        })
        .collect()
}

fn split_run_probe(output: &str) -> (&str, &str) {
    let content = output
        .strip_prefix("__ATELIER_LOG__\n")
        .unwrap_or(output);
    content
        .rsplit_once("\n__ATELIER_MANIFEST__\n")
        .unwrap_or((content, ""))
}

pub fn run_files(profile_id: &str, job_id: &str) -> Result<NarvalRunFiles, NarvalError> {
    if job_id.is_empty() || !job_id.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(NarvalError::new(
            "invalid_job",
            "identifiant Slurm invalide",
        ));
    }
    let profile = NarvalProfile::from_env(profile_id)?;
    let detail = inspect_job(profile_id, job_id)?;
    let work_dir = profile.validate_path(&detail.job.work_dir)?;
    let stdout_path = profile.validate_path(&resolve_remote_path(&work_dir, &detail.stdout_path))?;
    let stderr_path = profile.validate_path(&resolve_remote_path(&work_dir, &detail.stderr_path))?;
    let manifest_paths = [
        format!("{work_dir}/.atelier-run-{job_id}.json"),
        format!("{work_dir}/atelier-run-{job_id}.json"),
    ];
    let probe_command = format!(
        "printf '__ATELIER_LOG__\\n'; head -n 800 -- {} 2>/dev/null || true; printf '\\n__ATELIER_MANIFEST__\\n'; for f in {} {}; do if [ -f \"$f\" ]; then head -c {} -- \"$f\"; break; fi; done",
        shell_quote(&stdout_path),
        shell_quote(&manifest_paths[0]),
        shell_quote(&manifest_paths[1]),
        MAX_STDOUT,
    );
    let probe = run_ssh(&profile, &probe_command)?;
    let (log, manifest_raw) = split_run_probe(&probe);

    let mut roots = extract_run_roots(log)
        .into_iter()
        .filter_map(|root| {
            profile
                .validate_path(&root.path)
                .ok()
                .map(|path| RunFileRoot { path, ..root })
        })
        .collect::<Vec<_>>();
    if roots.is_empty() {
        roots.push(RunFileRoot {
            path: work_dir.clone(),
            source: "work-dir".into(),
        });
    }

    let confirmed_paths = parse_run_manifest(manifest_raw, &work_dir)
        .into_iter()
        .filter_map(|path| profile.validate_path(&path).ok())
        .collect::<Vec<_>>();
    let start_known = !detail.job.started_at.is_empty()
        && !detail.job.started_at.eq_ignore_ascii_case("unknown");
    let end_known = !detail.job.ended_at.is_empty()
        && !detail.job.ended_at.eq_ignore_ascii_case("unknown");

    let mut scan_command = String::from("printf '__ATELIER_CONFIRMED__\\n'; ");
    for path in &confirmed_paths {
        scan_command.push_str(&format!(
            "if [ -f {0} ]; then stat -c '%n\\037%s\\037%Y' -- {0}; fi; ",
            shell_quote(path)
        ));
    }
    scan_command.push_str("printf '__ATELIER_PROBABLE__\\n'; ");
    if start_known {
        scan_command.push_str("{ ");
        for root in &roots {
            let depth = if root.source == "work-dir" { 3 } else { 6 };
            let end_filter = if end_known {
                format!(
                    " ! -newermt {}",
                    shell_quote(&format!("{} + 2 minutes", detail.job.ended_at))
                )
            } else {
                String::new()
            };
            scan_command.push_str(&format!(
                "find {} -mindepth 1 -maxdepth {} -type f -newermt {}{} -printf '%p\\037%s\\037%T@\\n' 2>/dev/null; ",
                shell_quote(&root.path),
                depth,
                shell_quote(&format!("{} - 2 minutes", detail.job.started_at)),
                end_filter,
            ));
        }
        scan_command.push_str(&format!("}} | head -n {};", MAX_RUN_FILES + 1));
    }
    let scan = run_ssh(&profile, &scan_command)?;
    let (confirmed_raw, probable_raw) = scan
        .strip_prefix("__ATELIER_CONFIRMED__\n")
        .unwrap_or(&scan)
        .split_once("__ATELIER_PROBABLE__\n")
        .unwrap_or(("", ""));
    let confirmed = parse_run_file_records(confirmed_raw, "confirmed");
    let probable = parse_run_file_records(probable_raw, "probable");
    let truncated = probable.len() > MAX_RUN_FILES;
    let excluded = [stdout_path, stderr_path]
        .into_iter()
        .chain(manifest_paths)
        .collect::<HashSet<_>>();
    let mut seen = HashSet::new();
    let mut entries = confirmed
        .into_iter()
        .chain(probable)
        .filter(|entry| !excluded.contains(&entry.path) && seen.insert(entry.path.clone()))
        .collect::<Vec<_>>();
    entries.sort_by(|a, b| {
        (b.attribution == "confirmed")
            .cmp(&(a.attribution == "confirmed"))
            .then_with(|| b.modified_at.total_cmp(&a.modified_at))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    entries.truncate(MAX_RUN_FILES);

    Ok(NarvalRunFiles {
        job_id: job_id.into(),
        work_dir,
        roots,
        entries,
        truncated,
        observed_at_ms: observed_at_ms(),
    })
}

fn text_extension_allowed(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    [
        ".out", ".err", ".log", ".txt", ".md", ".json", ".csv", ".tsv", ".yaml", ".yml", ".toml",
        ".sh", ".py", ".r", ".jl",
    ]
    .iter()
    .any(|extension| lower.ends_with(extension))
}

pub fn read_text(
    profile_id: &str,
    path: &str,
    tail_lines: u32,
) -> Result<RemoteTextPreview, NarvalError> {
    let profile = NarvalProfile::from_env(profile_id)?;
    let path = profile.validate_path(path)?;
    if !text_extension_allowed(&path) {
        return Err(NarvalError::new(
            "unsupported_file",
            "aperçu limité aux fichiers texte",
        ));
    }
    let lines = tail_lines.clamp(1, MAX_TAIL_LINES);
    let command = format!("tail -n {} -- {}", lines, shell_quote(&path));
    let content = run_ssh(&profile, &command)?;
    Ok(RemoteTextPreview {
        path,
        truncated: content.len() >= MAX_STDOUT,
        content,
        observed_at_ms: observed_at_ms(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_job_log_is_found_wherever_slurm_was_told_to_write() {
        let detail = |out: &str, err: &str| {
            parse_job_detail(&format!(
                "65658211|masque|OUT_OF_MEMORY|01:52:00|16|32G|cpubase|2026-07-15T07:00|2026-07-15T07:17|2026-07-15T09:09|/home/u/m41|{out}|{err}\n"
            ))
            .unwrap()
        };
        assert_eq!(log_paths(&detail("/scratch/u/%x-%j.out", "/scratch/u/%x-%j.out")), ["/scratch/u/masque-65658211.out"]);
        assert_eq!(log_paths(&detail("logs/%A.out", "logs/%A.err")), ["/home/u/m41/logs/65658211.out", "/home/u/m41/logs/65658211.err"]);
        assert_eq!(log_paths(&detail("", "")), ["/home/u/m41/slurm-65658211.out"]);
    }

    #[test]
    fn snapshot_parses_active_and_recent_jobs() {
        let snapshot = parse_snapshot(
            "narval",
            "65659188|M42a-full|PENDING|0:00|16|cpubase|Priority|/home/u/m42a\n\
             65659021|M42l-fit|RUNNING|1:43:18|32|cpubase|None|/home/u/m42l\n\
             __ATELIER_RECENT__\n\
             65659021|M42l-fit|RUNNING|01:43:18|32|cpubase|2026-07-15T09:58|Unknown|/home/u/m42l\n\
             65648210|M40-final|COMPLETED|04:18:02|16|cpubase|2026-07-14T22:17|2026-07-15T02:35|/home/u/m40\n\
             65658211|M41-newer|FAILED|00:18:02|16|cpubase|2026-07-15T07:17|2026-07-15T07:35|/home/u/m41\n",
        );
        assert_eq!(snapshot.active.len(), 2);
        assert_eq!(snapshot.active[0].reason, "Priority");
        assert_eq!(snapshot.recent.len(), 2);
        assert_eq!(snapshot.recent[0].id, "65658211");
        assert_eq!(snapshot.recent[1].id, "65648210");
    }

    #[test]
    fn directory_parser_sorts_folders_before_files() {
        let entries = parse_directory(
            "/home/u",
            "notes.txt\x1ff\x1f12\x1f1.0\nprojects\x1fd\x1f0\x1f2.0\n",
        );
        assert_eq!(entries[0].name, "projects");
        assert_eq!(entries[0].kind, "directory");
        assert_eq!(entries[1].path, "/home/u/notes.txt");
    }

    #[test]
    fn profile_rejects_traversal_and_unknown_profiles() {
        let profile = NarvalProfile {
            id: "narval".into(),
            host: "narval-vpn".into(),
            gateway: Some("nas".into()),
            roots: vec!["/home".into(), "/scratch".into()],
        };
        assert!(profile.validate_path("/home/u/project").is_ok());
        assert!(profile.validate_path("/home/u/../secret").is_err());
        assert!(profile.validate_path("/etc/passwd").is_err());
        let configured = configured(&[("narval", "narval-vpn"), ("rorqual", "rorqual-vpn")]);
        assert!(NarvalProfile::resolve("other", &configured).is_err());
        assert!(NarvalProfile::resolve("rorqual", &configured).is_ok());
        assert_eq!(
            known_profiles().map(|(id, _)| id).collect::<Vec<_>>(),
            vec!["narval", "rorqual"],
        );
    }

    /// Réglage explicite, sans lecture d'environnement ni de fichier : aucun
    /// test ne MUTE l'env ici (course avec les autres tests du binaire, vécu
    /// 2026, flake kimi).
    fn configured(clusters: &[(&str, &str)]) -> atelier_integrations::Integrations {
        let clusters: serde_json::Map<String, serde_json::Value> = clusters
            .iter()
            .map(|(id, host)| (id.to_string(), serde_json::json!(host)))
            .collect();
        atelier_integrations::Integrations::from_parts(
            serde_json::json!({"compute": {"clusterGateway": "nas", "clusters": clusters}}),
            Default::default(),
            std::path::PathBuf::from("/nonexistent"),
        )
    }

    #[test]
    fn each_profile_targets_its_own_remote_alias() {
        let integrations = configured(&[("narval", "narval-vpn"), ("rorqual", "rorqual-vpn")]);
        let narval = NarvalProfile::resolve("narval", &integrations).unwrap();
        let rorqual = NarvalProfile::resolve("rorqual", &integrations).unwrap();
        assert_ne!(narval.host, rorqual.host);
        assert_eq!(narval.id, "narval");
        assert_eq!(rorqual.gateway.as_deref(), Some("nas"));
    }

    #[test]
    fn an_unconfigured_cluster_is_never_contacted() {
        let integrations = configured(&[("narval", "narval")]);
        assert_eq!(
            NarvalProfile::resolve("rorqual", &integrations).unwrap_err().code,
            "not_configured"
        );
    }

    #[test]
    fn job_detail_is_bounded_to_numeric_job_ids_at_the_public_boundary() {
        assert!(inspect_job("narval", "1;touch /tmp/nope").is_err());
        let detail = parse_job_detail("65659188|M42a|PENDING|00:00|16|64G|cpubase|2026-07-15T11:41|Unknown|Unknown|/home/u/m42a|slurm-%j.out|slurm-%A.err\n").unwrap();
        assert_eq!(detail.job.id, "65659188");
        assert_eq!(detail.requested_memory, "64G");
        assert_eq!(detail.stdout_path, "slurm-65659188.out");
    }

    #[test]
    fn run_roots_prefer_declared_output_directories() {
        let roots = extract_run_roots(
            "[env] run_root=/home/u/scratch/run\n[run] response=a out=/home/u/scratch/run/model_outputs/a\n",
        );
        assert_eq!(roots.len(), 1);
        assert_eq!(roots[0].path, "/home/u/scratch/run/model_outputs/a");
        assert_eq!(roots[0].source, "declared");
    }

    #[test]
    fn run_manifest_resolves_relative_outputs_and_records_keep_attribution() {
        let paths = parse_run_manifest(
            r#"{"outputs":["fit.csv",{"path":"/home/u/run/figure.png"}]}"#,
            "/home/u/run",
        );
        assert_eq!(paths, vec!["/home/u/run/fit.csv", "/home/u/run/figure.png"]);
        let records = parse_run_file_records(
            "/home/u/run/fit.csv\x1f42\x1f123.5\n",
            "confirmed",
        );
        assert_eq!(records[0].name, "fit.csv");
        assert_eq!(records[0].attribution, "confirmed");
    }
}
