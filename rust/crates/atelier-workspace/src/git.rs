//! Git operations — Node `gitops.mjs` parity (core surface).

use atelier_github::Failure;
use serde::Serialize;
use std::collections::VecDeque;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::io::Read;
use std::time::{Duration, Instant};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum GitError {
    #[error("{0}")]
    Msg(String),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
}

type Result<T> = std::result::Result<T, GitError>;

pub(crate) fn msg(s: impl Into<String>) -> GitError {
    GitError::Msg(s.into())
}

pub(crate) fn confined_root(root: &str) -> Result<PathBuf> {
    if root.is_empty() {
        return Err(msg("root requis"));
    }
    let p = Path::new(root);
    if !p.exists() {
        return Err(msg(format!("repo absent: {root}")));
    }
    Ok(std::fs::canonicalize(p)?)
}

pub(crate) fn assert_relative(root: &Path, file_path: &str) -> Result<String> {
    if file_path.is_empty() || file_path.contains('\0') {
        return Err(msg("path relatif requis"));
    }
    let p = Path::new(file_path);
    if p.is_absolute() {
        return Err(msg("path relatif requis"));
    }
    for c in p.components() {
        if matches!(c, Component::ParentDir) {
            return Err(msg("path hors repo"));
        }
    }
    let abs = root.join(file_path);
    let canon_root = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    // Don't require file to exist for stage of new files
    if let Ok(canon) = std::fs::canonicalize(&abs) {
        if !canon.starts_with(&canon_root) {
            return Err(msg("path hors repo"));
        }
    }
    Ok(file_path.replace('\\', "/"))
}

pub(crate) fn git(root: &Path, args: &[&str], env: &[(&str, &str)]) -> Result<std::process::Output> {
    let mut cmd = Command::new("git");
    // Sans ce réglage, « été.png » ressort en `"\303\251t\303\251.png"` : la
    // carte des fichiers changés l'affichait ainsi, et revenir en arrière ne
    // le restaurait pas.
    cmd.args(["-c", "core.quotepath=off"]).args(args).current_dir(root).env("LC_ALL", "C");
    for (k, v) in env {
        cmd.env(k, v);
    }
    bounded_output(&mut cmd, Duration::from_secs(120))
}

/// Drain both pipes concurrently and bound the entire process, including
/// descendants which retain stdout after their parent exits.
pub(crate) fn bounded_output(cmd: &mut Command, timeout: Duration) -> Result<std::process::Output> {
    const MAX_OUTPUT: u64 = 32 * 1024 * 1024;
    #[cfg(unix)] { use std::os::unix::process::CommandExt; cmd.process_group(0); }
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let (out_tx, out_rx) = std::sync::mpsc::sync_channel(1);
    let (err_tx, err_rx) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || { let mut data = Vec::new(); let result = stdout.take(MAX_OUTPUT + 1).read_to_end(&mut data).map(|_| data); let _ = out_tx.send(result); });
    std::thread::spawn(move || { let mut data = Vec::new(); let result = stderr.take(MAX_OUTPUT + 1).read_to_end(&mut data).map(|_| data); let _ = err_tx.send(result); });
    let deadline = Instant::now() + timeout;
    let mut out = None;
    let mut err = None;
    let mut status = None;
    let result = loop {
        if out.is_none() { if let Ok(data) = out_rx.try_recv() { match data { Ok(data) => out = Some(data), Err(error) => break Err(error.into()) } } }
        if err.is_none() { if let Ok(data) = err_rx.try_recv() { match data { Ok(data) => err = Some(data), Err(error) => break Err(error.into()) } } }
        if out.as_ref().is_some_and(|data| data.len() as u64 > MAX_OUTPUT) || err.as_ref().is_some_and(|data| data.len() as u64 > MAX_OUTPUT) {
            break Err(msg("sortie Git trop volumineuse ; sélectionner un fichier"));
        }
        if status.is_none() { match child.try_wait() { Ok(value) => status = value, Err(error) => break Err(error.into()) } }
        if let (Some(status), Some(stdout), Some(stderr)) = (status, out.as_mut(), err.as_mut()) {
            break Ok(std::process::Output { status, stdout: std::mem::take(stdout), stderr: std::mem::take(stderr) });
        }
        if Instant::now() >= deadline { break Err(msg("délai Git dépassé")); }
        std::thread::sleep(Duration::from_millis(5));
    };
    if result.is_err() {
        #[cfg(unix)] unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL); }
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

pub(crate) fn git_ok(root: &Path, args: &[&str]) -> Result<String> {
    let out = git(root, args, &[])?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        Err(refusal(&out))
    }
}

/// Ce que Git a répondu en refusant : son erreur, ou à défaut sa sortie (une
/// fusion en conflit écrit sur la sortie standard).
pub(crate) fn refusal(out: &std::process::Output) -> GitError {
    let err = String::from_utf8_lossy(&out.stderr);
    let stdout = String::from_utf8_lossy(&out.stdout);
    msg(if err.trim().is_empty() { stdout.trim() } else { err.trim() })
}

/// Un échange avec le dépôt distant raconte ce qu'il fait sur les deux sorties.
fn exchange(root: &Path, args: &[&str]) -> Result<String> {
    let out = with_remote(root, args, true, Duration::from_secs(120))?;
    if !out.status.success() {
        return Err(refusal(&out));
    }
    let said = [out.stdout, out.stderr].concat();
    Ok(String::from_utf8_lossy(&said).trim().to_string())
}

/// Commande qui parle au dépôt distant : par le compte GitHub relié si c'est
/// là qu'il vit, puis par les réglages de l'utilisateur. `ask` : il vient
/// d'agir, le système peut lui demander d'ouvrir son trousseau.
pub(crate) fn with_remote(root: &Path, args: &[&str], ask: bool, timeout: Duration) -> Result<std::process::Output> {
    let url = remote_url(root).unwrap_or_default();
    let hosts = atelier_github::Hosts::current();
    let mut ways = VecDeque::from(atelier_github::auth::attempts(&hosts, &url, ask));
    loop {
        let auth = ways.pop_front().unwrap_or_default();
        let mut cmd = Command::new("git");
        cmd.args(["-c", "core.quotepath=off"]).args(&auth.args).args(args).current_dir(root).env("LC_ALL", "C");
        cmd.envs(auth.env.iter().map(|(key, value)| (key, value)));
        let out = bounded_output(&mut cmd, timeout)?;
        if out.status.success() || ways.is_empty() {
            return Ok(out);
        }
        // Le compte relié n'ouvre pas ce dépôt : un autre réglage le peut.
        match Failure::from_git(&String::from_utf8_lossy(&out.stderr)) {
            Failure::NoAccess => {
                if let Some(auth) = atelier_github::auth::refreshed(&hosts, &auth, ask) {
                    ways.push_front(auth);
                }
            }
            Failure::Workflow => {}
            _ => return Ok(out),
        }
    }
}

/// Dépôt distant de la branche courante : celui qu'elle suit, sinon
/// `origin`, sinon le premier.
pub(crate) fn remote_name(root: &Path) -> Option<String> {
    let known = git_ok(root, &["remote"]).ok()?;
    let known: Vec<&str> = known.lines().map(str::trim).filter(|name| !name.is_empty()).collect();
    let followed = git_ok(root, &["symbolic-ref", "--short", "-q", "HEAD"])
        .and_then(|branch| git_ok(root, &["config", "--get", &format!("branch.{}.remote", branch.trim())]))
        .unwrap_or_default();
    let name = [followed.trim(), "origin"].into_iter().find(|name| known.contains(name)).or(known.first().copied());
    name.map(str::to_string)
}

pub(crate) fn remote_url(root: &Path) -> Option<String> {
    let name = remote_name(root)?;
    Some(git_ok(root, &["remote", "get-url", &name]).ok()?.trim().to_string()).filter(|url| !url.is_empty())
}

/// Réglages d'un commit quand Git ne connaît personne sur cet ordinateur : le
/// compte GitHub relié signe. Vide si Git sait déjà qui signe.
pub(crate) fn signature(root: &Path) -> Vec<String> {
    let known = ["GIT_AUTHOR_EMAIL", "EMAIL"].iter().any(|key| std::env::var_os(key).is_some())
        || git_ok(root, &["config", "--get", "user.email"]).is_ok_and(|email| !email.trim().is_empty());
    if known {
        return Vec::new();
    }
    let Some((name, email)) = atelier_github::auth::identity() else { return Vec::new() };
    ["-c".into(), format!("user.name={name}"), "-c".into(), format!("user.email={email}")].into()
}

pub(crate) fn has_head(root: &Path) -> bool {
    git(root, &["rev-parse", "--verify", "HEAD"], &[])
        .map(|o| o.status.success())
        .unwrap_or(false)
}

pub fn is_repo(root: &str) -> bool {
    let Ok(real) = confined_root(root) else {
        return false;
    };
    let Ok(out) = git(&real, &["rev-parse", "--show-toplevel"], &[]) else {
        return false;
    };
    if !out.status.success() {
        return false;
    }
    let top = String::from_utf8_lossy(&out.stdout).trim().to_string();
    std::fs::canonicalize(&top).ok().as_ref() == Some(&real)
}

pub(crate) fn ensure_repo(root: &Path) -> Result<()> {
    let s = root.to_string_lossy();
    if !is_repo(&s) {
        return Err(msg(format!("repo git introuvable: {s}")));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFile {
    pub path: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub add: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub del: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct GitStatus {
    pub branch: Option<String>,
    pub branches: Vec<String>,
    pub ahead: i64,
    pub behind: i64,
    /// La branche n'existe pas encore sur le dépôt distant, qui, lui, existe.
    pub unsent: bool,
    pub files: Vec<GitFile>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitSummary {
    pub sha: String,
    pub short_sha: String,
    pub parents: Vec<String>,
    pub author: String,
    pub author_email: String,
    pub authored_at: String,
    pub subject: String,
    pub decorations: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitFile {
    pub status: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitLogPage { pub commits: Vec<GitCommitSummary>, pub has_more: bool, pub skip: usize }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitDetails {
    #[serde(flatten)] pub commit: GitCommitSummary,
    pub body: String, pub files: Vec<GitCommitFile>, pub diff: String,
    pub head: String, pub upstream: Option<String>, pub is_head: bool, pub is_published: bool,
}

pub(crate) fn valid_sha(sha: &str) -> bool { (4..=64).contains(&sha.len()) && sha.chars().all(|c| c.is_ascii_hexdigit()) }

fn parse_commit_records(output: &str) -> Vec<GitCommitSummary> {
    output.split('\x1e').filter_map(|record| {
        let fields: Vec<_> = record.trim_start_matches('\n').split('\x1f').collect();
        if fields.len() < 8 || !valid_sha(fields[0]) { return None; }
        Some(GitCommitSummary {
            sha: fields[0].into(), short_sha: fields[1].into(),
            parents: fields[2].split_whitespace().map(str::to_string).collect(),
            author: fields[3].into(), author_email: fields[4].into(), authored_at: fields[5].into(),
            subject: fields[6].into(),
            // `git log` finit chaque enregistrement par un saut de ligne : sans
            // trim, un commit sans référence en portait une, vide.
            decorations: fields[7].trim().split(", ").filter(|s| !s.is_empty()).map(str::to_string).collect(),
        })
    }).collect()
}

fn head_sha(root: &Path) -> Result<String> { Ok(git_ok(root, &["rev-parse", "HEAD"])?.trim().into()) }
fn upstream_sha(root: &Path) -> Option<String> { git_ok(root, &["rev-parse", "--verify", "@{upstream}"]).ok().map(|s| s.trim().into()) }
fn is_ancestor(root: &Path, a: &str, b: &str) -> bool { git(root, &["merge-base", "--is-ancestor", a, b], &[]).map(|o| o.status.success()).unwrap_or(false) }
/// La surface Git reconnaît cette phrase et la suivante (gitText.ts).
const PENDING_CHANGES: &str = "Des changements sont en cours : enregistre-les d’abord dans un commit.";
fn assert_clean(root: &Path) -> Result<()> { if !status(&root.to_string_lossy())?.files.is_empty() { Err(msg(PENDING_CHANGES)) } else { Ok(()) } }
fn assert_expected_head(root: &Path, expected: Option<&str>) -> Result<String> {
    let head = head_sha(root)?;
    if expected.is_some_and(|value| value != head) { return Err(msg("L’historique a changé entre-temps : actualise-le, puis recommence.")); }
    Ok(head)
}

/// L'index, les vignettes et les notes que la galerie tient à la racine du
/// projet : ni un changement de l'utilisateur, ni l'ouvrage d'un tour.
fn is_gallery_own(path: &str) -> bool {
    atelier_core::is_gallery_own_file(path.split('/').next().unwrap_or(path))
}

fn parse_status(output: &str) -> GitStatus {
    let mut result = GitStatus::default();
    let records: Vec<&str> = output.split('\0').filter(|s| !s.is_empty()).collect();
    let mut i = 0;
    while i < records.len() {
        let record = records[i];
        if let Some(rest) = record.strip_prefix("# branch.head ") {
            result.branch = Some(rest.to_string());
        } else if let Some(rest) = record.strip_prefix("# branch.ab ") {
            // +N -M
            let parts: Vec<_> = rest.split_whitespace().collect();
            if parts.len() >= 2 {
                result.ahead = parts[0].trim_start_matches('+').parse().unwrap_or(0);
                result.behind = parts[1].trim_start_matches('-').parse().unwrap_or(0);
            }
        } else if record.starts_with("? ") || record.starts_with("! ") {
            result.files.push(GitFile {
                path: record[2..].to_string(),
                status: record[..1].to_string(),
                original_path: None,
                add: None,
                del: None,
            });
        } else if record.starts_with("1 ") {
            let parts: Vec<_> = record.splitn(9, ' ').collect();
            if parts.len() >= 9 {
                result.files.push(GitFile {
                    path: parts[8].to_string(),
                    status: parts[1].to_string(),
                    original_path: None,
                    add: None,
                    del: None,
                });
            }
        } else if record.starts_with("u ") {
            let parts: Vec<_> = record.splitn(11, ' ').collect();
            if parts.len() >= 11 {
                result.files.push(GitFile {
                    path: parts[10].to_string(),
                    status: parts[1].to_string(),
                    original_path: None,
                    add: None,
                    del: None,
                });
            }
        } else if record.starts_with("2 ") {
            let parts: Vec<_> = record.splitn(10, ' ').collect();
            let path = if parts.len() >= 10 {
                parts[9].to_string()
            } else {
                String::new()
            };
            let original = records.get(i + 1).map(|s| s.to_string());
            if original.is_some() {
                i += 1;
            }
            result.files.push(GitFile {
                path,
                status: parts.get(1).unwrap_or(&"").to_string(),
                original_path: original,
                add: None,
                del: None,
            });
        }
        i += 1;
    }
    result
}

pub fn status(root: &str) -> Result<GitStatus> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    status_of(&real, "--untracked-files=normal")
}

/// `untracked` : un dossier neuf d'un bloc (`normal`), ou chacun de ses
/// fichiers (`all`).
pub(crate) fn status_of(real: &Path, untracked: &str) -> Result<GitStatus> {
    let out = git(real, &["status", "--porcelain=v2", "--branch", "-z", untracked], &[])?;
    if !out.status.success() {
        return Err(refusal(&out));
    }
    // porcelain -z mixes nulls; include stderr empty path
    let text = String::from_utf8_lossy(&out.stdout);
    let mut parsed = parse_status(&text);
    // Sans règle d'exclusion, les fichiers de la galerie passeraient pour un
    // travail en cours et bloqueraient toute branche. Suivis, ils se montrent.
    parsed.files.retain(|file| file.status != "?" || !is_gallery_own(&file.path));
    parsed.unsent = has_head(real)
        && parsed.branch.as_deref().is_some_and(|branch| branch != "(detached)")
        && !text.contains("\0# branch.upstream ")
        && git_ok(real, &["remote"]).is_ok_and(|remotes| !remotes.trim().is_empty());
    if let Ok(branches) = git_ok(
        real,
        &[
            "for-each-ref",
            "--format=%(refname:short)",
            "--sort=refname",
            "refs/heads/",
        ],
    ) {
        parsed.branches = branches
            .lines()
            .map(str::trim)
            .filter(|branch| !branch.is_empty())
            .map(str::to_string)
            .collect();
    }
    if has_head(real) {
        if let Ok(ns) = git_ok(real, &["diff", "--numstat", "HEAD", "--"]) {
            let mut stats = std::collections::HashMap::new();
            for line in ns.lines() {
                let mut parts = line.splitn(3, '\t');
                let a = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
                let d = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
                if let Some(p) = parts.next() {
                    stats.insert(p.to_string(), (a, d));
                }
            }
            for f in &mut parsed.files {
                if let Some(&(a, d)) = stats.get(&f.path) {
                    f.add = Some(a);
                    f.del = Some(d);
                }
            }
        }
    }
    Ok(parsed)
}

pub fn log(root: &str, all: bool, skip: usize, limit: usize, query: &str) -> Result<GitLogPage> {
    let real = confined_root(root)?; ensure_repo(&real)?;
    let page = limit.clamp(1, 100); let count = format!("--max-count={}", page + 1); let offset = format!("--skip={skip}");
    let mut args = vec!["log", "--topo-order", count.as_str(), offset.as_str(), "--format=%x1e%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%D"];
    let search = query.trim().chars().take(200).collect::<String>(); let grep = format!("--grep={search}");
    if !search.is_empty() { args.extend(["--regexp-ignore-case", grep.as_str()]); }
    if all { args.push("--all"); }
    let mut commits = parse_commit_records(&git_ok(&real, &args)?); let has_more = commits.len() > page; commits.truncate(page);
    Ok(GitLogPage { commits, has_more, skip })
}

/// `--name-status -z` : l'état puis le chemin, et l'ancien chemin d'abord pour
/// un fichier renommé ou copié.
fn parse_name_status(output: &str) -> Vec<GitCommitFile> {
    let mut fields = output.split_terminator('\0').map(str::to_string);
    let mut files = Vec::new();
    while let (Some(status), Some(first)) = (fields.next(), fields.next()) {
        let renamed = if status.starts_with(['R', 'C']) { fields.next() } else { None };
        files.push(match renamed {
            Some(path) => GitCommitFile { status, path, previous_path: Some(first) },
            None => GitCommitFile { status, path: first, previous_path: None },
        });
    }
    files
}

pub fn commit_details(root: &str, sha: &str) -> Result<GitCommitDetails> {
    commit_details_with_patch(root, sha, true)
}

/// Initial UI payload; text/file contents are requested only after selection.
pub fn commit_summary(root: &str, sha: &str) -> Result<GitCommitDetails> {
    commit_details_with_patch(root, sha, false)
}

fn commit_details_with_patch(root: &str, sha: &str, include_patch: bool) -> Result<GitCommitDetails> {
    let real = confined_root(root)?; ensure_repo(&real)?; if !valid_sha(sha) { return Err(msg("sha invalide")); }
    let cref = format!("{sha}^{{commit}}"); git_ok(&real, &["cat-file", "-e", &cref])?;
    let commit = parse_commit_records(&git_ok(&real, &["show", "-s", "--format=%x1e%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%D", sha])?).into_iter().next().ok_or_else(|| msg("commit invalide"))?;
    let body = git_ok(&real, &["show", "-s", "--format=%B", sha])?.trim().into();
    let files = parse_name_status(&git_ok(&real, &["diff-tree", "--root", "--no-commit-id", "--name-status", "-z", "-r", "-M", sha])?);
    let diff = if include_patch {
        // Binary bodies are never useful in a text preview. Exact contents
        // remain available through commit_file_contents.
        let mut patch = git_ok(&real, &["show", "--no-ext-diff", "--no-color", "--format=", sha])?;
        if patch.len() > 1024 * 1024 {
            let mut end = 1024 * 1024;
            while !patch.is_char_boundary(end) { end -= 1; }
            patch.truncate(end);
            patch.push_str("\n… patch tronqué ; sélectionner un fichier pour le diff complet.\n");
        }
        patch
    } else { String::new() };
    let head = head_sha(&real)?; let upstream = upstream_sha(&real); let is_published = upstream.as_deref().is_some_and(|up| is_ancestor(&real, sha, up));
    Ok(GitCommitDetails { is_head: head == commit.sha, commit, body, files, diff, head, upstream, is_published })
}

/// Exact before/after documents for one file in a historical commit.
pub fn commit_file_contents(root: &str, sha: &str, path: &str, previous_path: Option<&str>) -> Result<DiffContents> {
    let real = confined_root(root)?; ensure_repo(&real)?;
    if !valid_sha(sha) { return Err(msg("sha invalide")); }
    let rel = assert_relative(&real, path)?;
    let previous = assert_relative(&real, previous_path.unwrap_or(path))?;
    let cref = format!("{sha}^{{commit}}"); git_ok(&real, &["cat-file", "-e", &cref])?;
    let parents = git_ok(&real, &["show", "-s", "--format=%P", sha])?;
    let before_bytes = parents.split_whitespace().next()
        .map(|parent| git_object(&real, &format!("{parent}:{previous}")))
        .transpose()?.unwrap_or_default();
    let after_bytes = git_object(&real, &format!("{sha}:{rel}"))?;
    let (before, before_binary) = decode_diff_content(before_bytes);
    let (after, after_binary) = decode_diff_content(after_bytes);
    Ok(DiffContents { before, after, binary: before_binary || after_binary })
}

pub fn create_branch_at(root: &str, branch: &str, sha: &str) -> Result<String> {
    let real = confined_root(root)?; ensure_repo(&real)?; assert_clean(&real)?; if !valid_sha(sha) { return Err(msg("sha invalide")); }
    git_ok(&real, &["check-ref-format", "--branch", branch])?; let cref = format!("{sha}^{{commit}}"); git_ok(&real, &["cat-file", "-e", &cref])?;
    git_ok(&real, &["switch", "-c", branch, sha])?; Ok(branch.into())
}

pub fn restore_file_from_commit(root: &str, sha: &str, path: &str, expected: Option<&str>) -> Result<String> {
    let real = confined_root(root)?; ensure_repo(&real)?; assert_clean(&real)?; assert_expected_head(&real, expected)?;
    if !valid_sha(sha) { return Err(msg("sha invalide")); } let rel = assert_relative(&real, path)?; let source = format!("--source={sha}");
    git_ok(&real, &["restore", &source, "--worktree", "--", &rel])?; Ok(rel)
}

pub fn revert_commit(root: &str, sha: &str, expected: Option<&str>) -> Result<String> {
    let real = confined_root(root)?; ensure_repo(&real)?; assert_clean(&real)?; assert_expected_head(&real, expected)?; if !valid_sha(sha) { return Err(msg("sha invalide")); }
    if git_ok(&real, &["show", "-s", "--format=%P", sha])?.split_whitespace().count() > 1 { return Err(msg("Un commit de fusion n’a pas de commit inverse simple.")); }
    if let Err(error) = git_ok(&real, &["revert", "--no-edit", sha]) { let _ = git_ok(&real, &["revert", "--abort"]); return Err(error); }
    head_sha(&real)
}

pub fn undo_last_commit(root: &str, expected: Option<&str>) -> Result<String> {
    let real = confined_root(root)?; ensure_repo(&real)?; assert_clean(&real)?; let head = assert_expected_head(&real, expected)?;
    if upstream_sha(&real).as_deref().is_some_and(|up| is_ancestor(&real, &head, up)) { return Err(msg("Ce commit est déjà envoyé : crée plutôt un commit inverse.")); }
    git_ok(&real, &["rev-parse", "--verify", "HEAD^"])?; git_ok(&real, &["reset", "--mixed", "HEAD^"])?; head_sha(&real)
}

pub fn reset_to_commit(root: &str, sha: &str, mode: &str, expected: Option<&str>) -> Result<(String, String)> {
    let real = confined_root(root)?; ensure_repo(&real)?; assert_clean(&real)?; let head = assert_expected_head(&real, expected)?;
    if !valid_sha(sha) { return Err(msg("sha invalide")); } if !matches!(mode, "soft" | "mixed" | "hard") { return Err(msg("mode reset invalide")); }
    if upstream_sha(&real).as_deref().is_some_and(|up| !is_ancestor(&real, up, sha)) { return Err(msg("Des commits plus récents sont déjà envoyés : la branche ne peut pas revenir ici.")); }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis(); let safety = format!("refs/atelier/safety/reset-{stamp}");
    git_ok(&real, &["update-ref", &safety, &head])?; let flag = format!("--{mode}"); git_ok(&real, &["reset", &flag, sha])?; Ok((head_sha(&real)?, safety))
}

pub fn fetch_all(root: &str) -> Result<String> { let real = confined_root(root)?; ensure_repo(&real)?; exchange(&real, &["fetch", "--all", "--prune"]) }

pub fn switch_branch(root: &str, branch: &str) -> Result<String> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    if branch.is_empty() || branch.contains('\0') {
        return Err(msg("branche requise"));
    }
    let current = status(root)?;
    if !current.files.is_empty() {
        return Err(msg(PENDING_CHANGES));
    }
    git_ok(&real, &["check-ref-format", "--branch", branch])?;
    let reference = format!("refs/heads/{branch}");
    let exists = git(&real, &["show-ref", "--verify", "--quiet", &reference], &[])?;
    if !exists.status.success() {
        return Err(msg(format!("La branche {branch} n’existe plus.")));
    }
    if current.branch.as_deref() == Some(branch) {
        return Ok(branch.to_string());
    }
    git_ok(&real, &["switch", "--", branch])?;
    Ok(branch.to_string())
}

pub fn create_branch(root: &str, branch: &str) -> Result<String> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    if branch.is_empty() || branch.contains('\0') {
        return Err(msg("branche requise"));
    }
    git_ok(&real, &["check-ref-format", "--branch", branch])?;
    let reference = format!("refs/heads/{branch}");
    let exists = git(&real, &["show-ref", "--verify", "--quiet", &reference], &[])?;
    if exists.status.success() {
        return Err(msg(format!("La branche {branch} existe déjà.")));
    }
    git_ok(&real, &["switch", "-c", branch])?;
    Ok(branch.to_string())
}

pub fn delete_branch(root: &str, branch: &str) -> Result<String> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    if branch.is_empty() || branch.contains('\0') {
        return Err(msg("branche requise"));
    }
    let current = status(root)?;
    git_ok(&real, &["check-ref-format", "--branch", branch])?;
    if current.branch.as_deref() == Some(branch) {
        return Err(msg("La branche active ne peut pas être supprimée."));
    }
    let reference = format!("refs/heads/{branch}");
    let exists = git(&real, &["show-ref", "--verify", "--quiet", &reference], &[])?;
    if !exists.status.success() {
        return Err(msg(format!("La branche {branch} n’existe plus.")));
    }
    git_ok(&real, &["branch", "-d", "--", branch])?;
    Ok(branch.to_string())
}

pub fn merge_branch(root: &str, branch: &str) -> Result<String> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    if branch.is_empty() || branch.contains('\0') {
        return Err(msg("branche requise"));
    }
    let current = status(root)?;
    if !current.files.is_empty() {
        return Err(msg(PENDING_CHANGES));
    }
    git_ok(&real, &["check-ref-format", "--branch", branch])?;
    if current.branch.as_deref() == Some(branch) {
        return Err(msg("Une branche ne se fusionne pas avec elle-même."));
    }
    let reference = format!("refs/heads/{branch}");
    let exists = git(&real, &["show-ref", "--verify", "--quiet", &reference], &[])?;
    if !exists.status.success() {
        return Err(msg(format!("La branche {branch} n’existe plus.")));
    }
    git_ok(&real, &["merge", "--no-edit", branch])?;
    Ok(branch.to_string())
}

pub fn diff(root: &str, file_path: Option<&str>) -> Result<String> {
    let project = confined_root(root)?;
    // Un projet Atelier peut légitimement être un sous-dossier d'un dépôt
    // (p. ex. manuscript_ch1). Résoudre la vraie racine Git, puis préfixer le
    // chemin demandé relativement à celle-ci sans relâcher le confinement.
    let top = git_ok(&project, &["rev-parse", "--show-toplevel"])
        .map_err(|_| msg(format!("repo git introuvable: {}", project.display())))?;
    let real = std::fs::canonicalize(top.trim())?;
    if !project.starts_with(&real) {
        return Err(msg("projet hors repo git"));
    }
    let project_prefix = project
        .strip_prefix(&real)
        .unwrap_or(Path::new(""))
        .to_string_lossy()
        .replace('\\', "/");
    let rel = match file_path {
        Some(p) => {
            let within_project = assert_relative(&project, p)?;
            Some(if project_prefix.is_empty() {
                within_project
            } else {
                format!("{project_prefix}/{within_project}")
            })
        }
        None if !project_prefix.is_empty() => Some(project_prefix),
        None => None,
    };
    let mut args = vec![
        "diff".to_string(),
        "--no-ext-diff".into(),
        "--no-color".into(),
        "--binary".into(),
    ];
    if has_head(&real) {
        args.push("HEAD".into());
    }
    args.push("--".into());
    if let Some(r) = &rel {
        args.push(r.clone());
    }
    let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    let out = git(&real, &arg_refs, &[])?;
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    // `git status` résume parfois un dossier non suivi en `dir/` au lieu de
    // lister ses fichiers. Pour une demande ciblée, détecter directement si
    // le fichier existe mais n'est pas suivi afin de produire son vrai diff.
    if let Some(r) = &rel {
        let abs = real.join(r);
        let tracked = git(&real, &["ls-files", "--error-unmatch", "--", r], &[])?
            .status
            .success();
        if !tracked && abs.is_file() {
            let out = git(
                &real,
                &[
                    "diff",
                    "--no-index",
                    "--no-color",
                    "--binary",
                    "--",
                    "/dev/null",
                    abs.to_str().unwrap_or(""),
                ],
                &[],
            )?;
            let chunk = String::from_utf8_lossy(&out.stdout);
            if !chunk.is_empty() {
                text.push_str(&chunk);
                return Ok(text);
            }
        }
    }
    // untracked
    let st = status(real.to_string_lossy().as_ref())?;
    for f in st.files.iter().filter(|f| f.status == "?") {
        if let Some(r) = &rel {
            if &f.path != r && !f.path.starts_with(&format!("{r}/")) {
                continue;
            }
        }
        let abs = real.join(&f.path);
        let out = git(
            &real,
            &[
                "diff",
                "--no-index",
                "--no-color",
                "--binary",
                "--",
                "/dev/null",
                abs.to_str().unwrap_or(""),
            ],
            &[],
        )?;
        // git diff --no-index exits 1 on differences
        let chunk = String::from_utf8_lossy(&out.stdout);
        if !chunk.is_empty() {
            if !text.is_empty() && !text.ends_with('\n') {
                text.push('\n');
            }
            text.push_str(&chunk);
        }
    }
    Ok(text)
}

pub fn diff_staged(root: &str, file_path: Option<&str>) -> Result<String> {
    let project = confined_root(root)?;
    let top = git_ok(&project, &["rev-parse", "--show-toplevel"])
        .map_err(|_| msg(format!("repo git introuvable: {}", project.display())))?;
    let real = std::fs::canonicalize(top.trim())?;
    if !project.starts_with(&real) {
        return Err(msg("projet hors repo git"));
    }
    let project_prefix = project
        .strip_prefix(&real)
        .unwrap_or(Path::new(""))
        .to_string_lossy()
        .replace('\\', "/");
    let rel = match file_path {
        Some(path) => {
            let within_project = assert_relative(&project, path)?;
            Some(if project_prefix.is_empty() {
                within_project
            } else {
                format!("{project_prefix}/{within_project}")
            })
        }
        None if !project_prefix.is_empty() => Some(project_prefix),
        None => None,
    };
    let mut args = vec![
        "diff".to_string(),
        "--cached".into(),
        "--no-ext-diff".into(),
        "--no-color".into(),
        "--binary".into(),
        "--".into(),
    ];
    if let Some(rel) = rel {
        args.push(rel);
    }
    let refs = args.iter().map(String::as_str).collect::<Vec<_>>();
    git_ok(&real, &refs)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffContents {
    pub before: String,
    pub after: String,
    pub binary: bool,
}

pub(crate) fn git_object(root: &Path, spec: &str) -> Result<Vec<u8>> {
    let output = git(root, &["show", spec], &[])?;
    if output.status.success() { return Ok(output.stdout); }
    let error = String::from_utf8_lossy(&output.stderr);
    // Added/deleted paths legitimately have one missing side. Execution
    // errors (including output limits/timeouts) must never become empty files.
    if ["does not exist", "exists on disk, but not in", "not in the index"].iter().any(|missing| error.contains(missing)) {
        Ok(Vec::new())
    } else { Err(msg(error.trim())) }
}

fn worktree_file(path: &Path) -> Result<Vec<u8>> {
    match std::fs::File::open(path) {
        Ok(file) => {
            let mut bytes = Vec::new();
            file.take(32 * 1024 * 1024 + 1).read_to_end(&mut bytes)?;
            if bytes.len() > 32 * 1024 * 1024 { return Err(msg("fichier trop volumineux pour le diff (32 Mio)")); }
            Ok(bytes)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.into()),
    }
}

fn decode_diff_content(bytes: Vec<u8>) -> (String, bool) {
    if bytes.contains(&0) {
        (String::new(), true)
    } else {
        (String::from_utf8_lossy(&bytes).into_owned(), false)
    }
}

/// Exact before/after documents used by the shared CodeMirror merge view.
pub fn diff_contents(
    root: &str,
    file_path: &str,
    scope: &str,
    base: Option<&str>,
) -> Result<DiffContents> {
    let project = confined_root(root)?;
    let top = git_ok(&project, &["rev-parse", "--show-toplevel"])
        .map_err(|_| msg(format!("repo git introuvable: {}", project.display())))?;
    let real = std::fs::canonicalize(top.trim())?;
    if !project.starts_with(&real) {
        return Err(msg("projet hors repo git"));
    }
    let within_project = assert_relative(&project, file_path)?;
    let prefix = project
        .strip_prefix(&real)
        .unwrap_or(Path::new(""))
        .to_string_lossy()
        .replace('\\', "/");
    let rel = if prefix.is_empty() {
        within_project
    } else {
        format!("{prefix}/{within_project}")
    };
    if let Some(sha) = base {
        if sha.len() < 4 || sha.len() > 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(msg("sha invalide"));
        }
        let commit = format!("{sha}^{{commit}}");
        if !git(&real, &["cat-file", "-e", &commit], &[])?
            .status
            .success()
        {
            return Err(msg("sha introuvable"));
        }
    }
    let before_bytes = if let Some(sha) = base {
        git_object(&real, &format!("{sha}:{rel}"))?
    } else if has_head(&real) {
        git_object(&real, &format!("HEAD:{rel}"))?
    } else {
        Vec::new()
    };
    let after_bytes = if scope == "staged" {
        git_object(&real, &format!(":{rel}"))?
    } else {
        worktree_file(&real.join(&rel))?
    };
    let (before, before_binary) = decode_diff_content(before_bytes);
    let (after, after_binary) = decode_diff_content(after_bytes);
    Ok(DiffContents {
        before,
        after,
        binary: before_binary || after_binary,
    })
}

fn scoped_paths(root: &str, file_paths: &[String]) -> Result<(PathBuf, Vec<String>)> {
    let project = confined_root(root)?;
    let top = git_ok(&project, &["rev-parse", "--show-toplevel"])
        .map_err(|_| msg(format!("repo git introuvable: {}", project.display())))?;
    let real = std::fs::canonicalize(top.trim())?;
    if !project.starts_with(&real) {
        return Err(msg("projet hors repo git"));
    }
    let prefix = project
        .strip_prefix(&real)
        .unwrap_or(Path::new(""))
        .to_string_lossy()
        .replace('\\', "/");
    let paths = file_paths
        .iter()
        .map(|path| {
            let rel = assert_relative(&project, path)?;
            Ok(if prefix.is_empty() {
                rel
            } else {
                format!("{prefix}/{rel}")
            })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok((real, paths))
}

pub fn stage_files(root: &str, file_paths: &[String]) -> Result<()> {
    if file_paths.is_empty() {
        return Ok(());
    }
    let (real, paths) = scoped_paths(root, file_paths)?;
    let mut args = vec!["add".to_string(), "--".into()];
    args.extend(paths);
    let refs = args.iter().map(String::as_str).collect::<Vec<_>>();
    git_ok(&real, &refs)?;
    Ok(())
}

pub fn unstage_files(root: &str, file_paths: &[String]) -> Result<()> {
    if file_paths.is_empty() {
        return Ok(());
    }
    let (real, paths) = scoped_paths(root, file_paths)?;
    let mut args = if has_head(&real) {
        vec!["restore".to_string(), "--staged".into(), "--".into()]
    } else {
        vec![
            "rm".to_string(),
            "--cached".into(),
            "--ignore-unmatch".into(),
            "--".into(),
        ]
    };
    args.extend(paths);
    let refs = args.iter().map(String::as_str).collect::<Vec<_>>();
    git_ok(&real, &refs)?;
    Ok(())
}

pub fn stage_file(root: &str, file_path: &str) -> Result<()> {
    stage_files(root, &[file_path.to_string()])
}

pub fn unstage_file(root: &str, file_path: &str) -> Result<()> {
    unstage_files(root, &[file_path.to_string()])
}

/// « Restaurer » un fichier du panneau Git (audit du 2026-10-18, problème 3).
///
/// Avant : si `git restore` échouait (fichier non suivi, chemin absent de
/// HEAD, dépôt sans commit, verrou d'index…), on tombait sur un
/// `remove_file`/`remove_dir_all` DÉFINITIF — un fichier de données non
/// suivi disparaissait sans retour, et un échec de git valait suppression.
///
/// Maintenant rien n'est jamais supprimé :
/// - ce qui serait écarté (fichier non suivi, ou version modifiée d'un fichier
///   suivi avant sa restauration) part à la Corbeille (`~/.Trash`, le même
///   mécanisme que la suppression de la galerie), sinon dans
///   `.git/atelier-trash/` (même volume que le dépôt, jamais suivi ni listé) ;
/// - si git échoue, la version mise de côté revient à sa place et l'erreur
///   remonte : aucun repli destructeur ;
/// - la racine du dépôt (`.`, chaîne vide) est refusée.
///
/// Renvoie l'emplacement de la copie mise de côté, s'il y en a une.
pub fn revert_file(root: &str, file_path: &str) -> Result<Option<PathBuf>> {
    let home_trash = std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".Trash"));
    revert_file_with_trash(root, file_path, home_trash.as_deref())
}

fn revert_file_with_trash(root: &str, file_path: &str, home_trash: Option<&Path>) -> Result<Option<PathBuf>> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    let rel = assert_relative(&real, file_path)?;
    let rel = rel.trim_end_matches('/').to_string();
    if Path::new(&rel)
        .components()
        .all(|c| matches!(c, Component::CurDir))
    {
        return Err(msg("restauration refusée : choisis un fichier, pas la racine du dépôt"));
    }
    let abs = real.join(&rel);
    if std::fs::canonicalize(&abs).is_ok_and(|c| c == real) {
        return Err(msg("restauration refusée : choisis un fichier, pas la racine du dépôt"));
    }
    let trash = trash_dirs(&real, home_trash);
    let present = std::fs::symlink_metadata(&abs).is_ok();
    let head_spec = format!("HEAD:{rel}");
    let in_head = has_head(&real)
        && git(&real, &["cat-file", "-e", &head_spec], &[])
            .map(|o| o.status.success())
            .unwrap_or(false);

    if in_head {
        if abs.is_dir() && !abs.is_symlink() {
            return Err(msg(
                "restauration refusée : dossier suivi — restaure ses fichiers un par un",
            ));
        }
        // La version du worktree diffère-t-elle de HEAD ? (exit 1 = oui)
        let differs = present
            && git(&real, &["diff", "--quiet", "HEAD", "--", &rel], &[])
                .map(|o| o.status.code() == Some(1))
                .unwrap_or(true);
        let kept = if differs { Some(move_to_trash(&abs, &trash)?) } else { None };
        let restored = git_ok(
            &real,
            &["restore", "--source=HEAD", "--staged", "--worktree", "--", &rel],
        );
        if let Err(error) = restored {
            if let Some(kept) = &kept {
                // Remettre la version de l'utilisateur à sa place.
                if std::fs::symlink_metadata(&abs).is_err() {
                    let _ = std::fs::rename(kept, &abs);
                }
            }
            return Err(msg(format!("restauration impossible, rien n'a été supprimé : {error}")));
        }
        return Ok(kept);
    }

    // Absent de HEAD : fichier non suivi, ou ajouté à l'index sans commit.
    // On le retire d'abord de l'index ; si git refuse, on s'arrête là.
    git_ok(&real, &["rm", "--cached", "-r", "--quiet", "--ignore-unmatch", "--", &rel]).map_err(|error| {
        msg(format!("restauration impossible, rien n'a été supprimé : {error}"))
    })?;
    if !present {
        return Ok(None);
    }
    Ok(Some(move_to_trash(&abs, &trash)?))
}

/// Destinations de la mise de côté, par ordre de préférence : la Corbeille de
/// l'utilisateur si elle existe (macOS), puis `.git/atelier-trash/`.
fn trash_dirs(real: &Path, home_trash: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(trash) = home_trash.filter(|t| t.is_dir()) {
        dirs.push(trash.to_path_buf());
    }
    if let Ok(git_dir) = git_ok(real, &["rev-parse", "--absolute-git-dir"]) {
        dirs.push(PathBuf::from(git_dir.trim()).join("atelier-trash"));
    }
    dirs
}

/// Premier nom libre de `dir` : `name`, puis « stem 2.ext », « stem 3.ext »…
/// Un nom n'est libre que si le système dit qu'il n'existe PAS : une autre
/// erreur (droits, E/S, composant qui n'est pas un dossier) remonte, au lieu
/// d'être prise pour « libre » et de laisser rename() écraser un fichier déjà
/// dans la Corbeille.
fn free_name(dir: &Path, name: &str, stem: &str, ext: &str) -> std::io::Result<PathBuf> {
    let mut dest = dir.join(name);
    let mut n = 2u32;
    loop {
        match std::fs::symlink_metadata(&dest) {
            Ok(_) => {
                dest = dir.join(format!("{stem} {n}{ext}"));
                n += 1;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(dest),
            Err(error) => return Err(error),
        }
    }
}

/// Déplace `abs` (fichier, lien ou dossier) dans la première destination qui
/// l'accepte, sous un nom libre. Un simple `rename` : rien n'est recopié ni
/// supprimé. Aucune destination possible = erreur, le fichier reste en place.
fn move_to_trash(abs: &Path, dirs: &[PathBuf]) -> Result<PathBuf> {
    let name = abs
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "fichier".into());
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (name[..i].to_string(), name[i..].to_string()),
        _ => (name.clone(), String::new()),
    };
    let mut last_error = None;
    for dir in dirs {
        if let Err(error) = std::fs::create_dir_all(dir) {
            last_error = Some(error);
            continue;
        }
        let dest = match free_name(dir, &name, &stem, &ext) {
            Ok(dest) => dest,
            Err(error) => {
                last_error = Some(error);
                continue;
            }
        };
        match std::fs::rename(abs, &dest) {
            Ok(()) => return Ok(dest),
            Err(error) => last_error = Some(error),
        }
    }
    Err(msg(format!(
        "impossible de mettre {} à la Corbeille, rien n'a été supprimé{}",
        abs.display(),
        last_error.map(|e| format!(" : {e}")).unwrap_or_default()
    )))
}

pub fn commit(root: &str, message: &str, files: Option<&[String]>) -> Result<String> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    let msg_s = message.trim();
    if msg_s.is_empty() {
        return Err(msg("message de commit vide"));
    }
    let Some(files) = files else {
        return Err(msg(
            "sélection explicite requise : indexe les fichiers à committer",
        ));
    };
    if !files.is_empty() {
        let mut args = vec!["add".to_string(), "--".into()];
        for f in files {
            args.push(assert_relative(&real, f)?);
        }
        let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        git_ok(&real, &refs)?;
    }
    let signature = signature(&real);
    let mut args: Vec<&str> = signature.iter().map(String::as_str).collect();
    args.extend(["commit", "-m", msg_s]);
    git_ok(&real, &args)?;
    Ok(git_ok(&real, &["rev-parse", "HEAD"])?.trim().to_string())
}

pub fn push(root: &str) -> Result<String> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    // Une branche créée ici n'a pas encore de branche distante : le premier
    // envoi la crée et l'y relie.
    exchange(&real, &["-c", "push.autoSetupRemote=true", "push"])
}

pub fn pull(root: &str) -> Result<String> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    exchange(&real, &["pull", "--ff-only"])
}

pub fn ignore_pattern(root: &str, pattern: &str) -> Result<String> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    let p = real.join(".gitignore");
    let cur = std::fs::read_to_string(&p).unwrap_or_default();
    if cur.lines().any(|l| l == pattern) {
        return Ok("déjà présent".into());
    }
    let mut next = cur;
    if !next.is_empty() && !next.ends_with('\n') {
        next.push('\n');
    }
    next.push_str(pattern);
    next.push('\n');
    std::fs::write(p, next)?;
    Ok("ajouté".into())
}

/// Arbre git du worktree COMPLET (untracked inclus) via un index temporaire —
/// même séquence que le snapshot de début de tour (read-tree HEAD puis add -A),
/// pour que deux arbres pris avant/après un tour soient comparables.
pub(crate) fn worktree_tree(real: &std::path::Path) -> Result<String> {
    // Index PERSISTANT par dépôt. Un index neuf oblige git à re-hacher tout le
    // worktree ; réutilisé, il s'appuie sur les dates de modification et ne
    // touche que ce qui a bougé. Mesuré sur un dépôt de 55 Go / 21 221
    // fichiers (thèse, 2026-08-13) : 43,5 s à froid, 0,10 s ensuite. Ce coût
    // était payé DEUX fois par tour (snapshot d'ouverture + diff de clôture),
    // soit ~90 s de latence par message.
    let cached = snapshot_index_path(real);
    // Separate inter-process lock: concurrent turns can share the warm index,
    // but may never delete it while another snapshot is using it.
    let _guard = cached.as_ref().and_then(|index| {
        let guard = std::fs::OpenOptions::new().create(true).truncate(false)
            .read(true).write(true).open(index.with_extension("guard")).ok()?;
        let deadline = Instant::now() + Duration::from_millis(250);
        loop {
            match fs2::FileExt::try_lock_exclusive(&guard) {
                Ok(()) => break,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < deadline =>
                    std::thread::sleep(Duration::from_millis(5)),
                Err(_) => return None,
            }
        }
        Some(guard)
    });
    if let Some(index) = cached.as_deref().filter(|_| _guard.is_some()) {
        if let Ok(tree) = worktree_tree_with_index(real, index) { return Ok(tree); }
        // An occupied index or an unrelated Git failure is not corruption.
        let env = [("GIT_INDEX_FILE", index.to_str().unwrap_or(""))];
        if let Ok(check) = git(real, &["ls-files", "--stage"], &env) {
            let error = String::from_utf8_lossy(&check.stderr);
            if !check.status.success() && ["index file smaller than expected", "index file corrupt",
                "index checksum mismatch", "bad signature", "unknown index entry format",
                "unsupported index version"].iter().any(|message| error.contains(message)) {
                let _ = std::fs::remove_file(index);
            }
        }
    }
    let dir = tempfile::tempdir().map_err(|e| msg(e.to_string()))?;
    worktree_tree_with_index(real, &dir.path().join("index"))
}

/// Emplacement de l'index de snapshot, dans le `.git` du dépôt : il suit le
/// dépôt, reste hors des fichiers suivis, et disparaît avec lui.
fn snapshot_index_path(real: &std::path::Path) -> Option<std::path::PathBuf> {
    let out = git(real, &["rev-parse", "--absolute-git-dir"], &[]).ok()?;
    if !out.status.success() {
        return None;
    }
    let git_dir = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!git_dir.is_empty()).then(|| std::path::PathBuf::from(git_dir).join("atelier-snapshot.index"))
}

fn worktree_tree_with_index(real: &std::path::Path, index: &std::path::Path) -> Result<String> {
    let env = [
        ("GIT_INDEX_FILE", index.to_str().unwrap_or("")),
        ("GIT_AUTHOR_NAME", "Atelier"),
        ("GIT_AUTHOR_EMAIL", "atelier@example.invalid"),
        ("GIT_COMMITTER_NAME", "Atelier"),
        ("GIT_COMMITTER_EMAIL", "atelier@example.invalid"),
    ];
    // `read-tree HEAD` réécrit les entrées sans information de stat : le faire
    // sur un index déjà chaud annulerait tout le bénéfice. Sur un index chaud,
    // `add -A` seul converge vers le même arbre — il parcourt tout le worktree
    // et retire ce qui a disparu.
    if !index.exists() && has_head(real) {
        let out = git(real, &["read-tree", "HEAD"], &env)?;
        if !out.status.success() {
            return Err(msg("read-tree HEAD failed"));
        }
    }
    let out = git(real, &["add", "-A"], &env)?;
    if !out.status.success() {
        return Err(msg("snapshot add failed"));
    }
    let tree_out = git(real, &["write-tree"], &env)?;
    if !tree_out.status.success() {
        return Err(msg("write-tree failed"));
    }
    Ok(String::from_utf8_lossy(&tree_out.stdout).trim().to_string())
}

pub fn snapshot(root: &str) -> Result<String> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    let env = [
        ("GIT_AUTHOR_NAME", "Atelier"),
        ("GIT_AUTHOR_EMAIL", "atelier@example.invalid"),
        ("GIT_COMMITTER_NAME", "Atelier"),
        ("GIT_COMMITTER_EMAIL", "atelier@example.invalid"),
    ];
    let tree = worktree_tree(&real)?;
    let mut args = vec![
        "commit-tree".to_string(),
        tree,
        "-m".into(),
        "atelier snapshot".into(),
    ];
    if has_head(&real) {
        let head = git(&real, &["rev-parse", "HEAD"], &env)?;
        let h = String::from_utf8_lossy(&head.stdout).trim().to_string();
        args.push("-p".into());
        args.push(h);
    }
    let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    let out = git(&real, &refs, &env)?;
    if !out.status.success() {
        return Err(msg("commit-tree failed"));
    }
    let sha = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let refname = format!("refs/atelier/snapshots/{sha}");
    let out = git(&real, &["update-ref", &refname, &sha], &env)?;
    if !out.status.success() {
        return Err(msg("update-ref snapshot failed"));
    }
    Ok(sha)
}

/// Un fichier changé pendant le tour, avec ses ± quand git sait les compter
/// (`None`/`None` pour les binaires — `-\t-` en sortie numstat).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChangedStat {
    pub path: String,
    pub add: Option<i64>,
    pub del: Option<i64>,
}

pub fn changed_since(root: &str, sha: &str) -> Result<Vec<String>> {
    // Dérivée des stats : mêmes arbres, même spawn git — seule la projection
    // diffère. Garde son contrat historique (chemins seuls, triés).
    Ok(changed_since_stats(root, sha)?
        .into_iter()
        .map(|entry| entry.path)
        .collect())
}

/// Fichiers changés pendant le tour AVEC leurs ± (`git diff-tree --numstat`
/// sur le couple d'arbres snapshot↔worktree). Remplace l'enrichissement
/// numstat du sidecar Node legacy (router.mjs enrichEditEvent, perdu au port
/// Rust) — et le remplace en mieux : contre le snapshot du TOUR, pas contre
/// HEAD qui gonflait les compteurs avec les modifs préexistantes.
pub fn changed_since_stats(root: &str, sha: &str) -> Result<Vec<ChangedStat>> {
    Ok(changed_since_stats_and_tree(root, sha)?.0)
}

/// Comme [`changed_since_stats`], et rend aussi l'arbre du worktree à cet
/// instant (déjà calculé pour le diff, donc gratuit). Posé en fin de tour
/// dans le checkpoint (`endTree`), il permet au rembobinage de voir ce qui a
/// changé APRÈS le tour au lieu de l'écraser en silence.
pub fn changed_since_stats_and_tree(root: &str, sha: &str) -> Result<(Vec<ChangedStat>, String)> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    if sha.len() < 4 || sha.len() > 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(msg("sha invalide"));
    }
    let commit_ref = format!("{sha}^{{commit}}");
    let exists = git(&real, &["cat-file", "-e", &commit_ref], &[])?;
    if !exists.status.success() {
        return Err(msg("snapshot inconnu"));
    }
    // Comparer l'ARBRE du snapshot à l'arbre ACTUEL du worktree (untracked
    // inclus des deux côtés) : seuls les fichiers réellement changés PENDANT
    // le tour ressortent. L'ancien `git diff <sha>` + ajout de tous les
    // untracked comptait les untracked PRÉEXISTANTS à chaque tour (carte
    // « N files modified » mensongère sur un repo sale, vue le 2026-07-16).
    let now_tree = worktree_tree(&real)?;
    let snap_tree = format!("{sha}^{{tree}}");
    let out = git(
        &real,
        &["diff-tree", "-r", "--numstat", &snap_tree, &now_tree],
        &[],
    )?;
    if !out.status.success() {
        return Err(msg("diff snapshot impossible"));
    }
    // Format numstat : `add\tdel\tpath` — `-` de part et d'autre pour un
    // binaire. Les renommages ne sont pas détectés (pas de -M) : un chemin
    // par ligne, jamais la forme `a => b`.
    let mut changed: Vec<ChangedStat> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            let mut cols = line.splitn(3, '\t');
            let add = cols.next()?.trim();
            let del = cols.next()?.trim();
            let path = cols.next()?.trim();
            if path.is_empty() || is_gallery_own(path) {
                return None;
            }
            Some(ChangedStat {
                path: path.to_string(),
                add: add.parse::<i64>().ok(),
                del: del.parse::<i64>().ok(),
            })
        })
        .collect();
    changed.sort_by(|a, b| a.path.cmp(&b.path));
    changed.dedup_by(|a, b| a.path == b.path);
    Ok((changed, now_tree))
}

fn is_hex_id(value: &str) -> bool {
    (4..=64).contains(&value.len()) && value.chars().all(|c| c.is_ascii_hexdigit())
}

/// Les chemins d'un snapshot, sans ceux de la galerie : un rembobinage ne
/// ramène jamais ses notes ni son historique en arrière.
fn snapshot_paths(real: &Path, tree: &str) -> Result<std::collections::HashSet<String>> {
    let out = git(real, &["ls-tree", "-r", "--name-only", "-z", tree], &[])?;
    if !out.status.success() {
        return Err(msg("snapshot inconnu"));
    }
    Ok(String::from_utf8_lossy(&out.stdout)
        .split('\0')
        .filter(|path| !path.is_empty() && !is_gallery_own(path))
        .map(str::to_string)
        .collect())
}

/// Les chemins qui diffèrent entre un arbre et le projet tel qu'il est.
fn changed_from(real: &Path, tree: &str) -> Result<Vec<String>> {
    let now = worktree_tree(real)?;
    let out = git(real, &["diff-tree", "-r", "--name-only", "-z", tree, &now], &[])?;
    if !out.status.success() {
        return Err(msg("comparaison avec le snapshot impossible"));
    }
    let mut paths: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .split('\0')
        .filter(|path| !path.is_empty())
        .map(str::to_string)
        .collect();
    paths.sort();
    paths.dedup();
    Ok(paths)
}

/// Fichiers qu'un rembobinage vers le snapshot `sha` écraserait alors qu'ils
/// ont changé depuis la FIN du tour (`end_tree`, posé dans le checkpoint).
/// Même périmètre que [`restore`] : `paths` ∩ fichiers du snapshot (ou tout
/// le snapshot quand `paths` est `None`) ; les créations du tour ne sont pas
/// touchées par le rembobinage, donc jamais signalées.
///
/// `Ok(None)` = état de fin de tour inconnu (tour antérieur à ce suivi, ou
/// arbre élagué par `git gc`) : l'appelant doit alors demander confirmation.
pub fn revert_conflicts(
    root: &str,
    sha: &str,
    end_tree: Option<&str>,
    paths: Option<&[String]>,
) -> Result<Option<Vec<String>>> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    if !is_hex_id(sha) {
        return Err(msg("sha invalide"));
    }
    let Some(end_tree) = end_tree.filter(|t| is_hex_id(t)) else {
        return Ok(None);
    };
    let end_ref = format!("{end_tree}^{{tree}}");
    if !git(&real, &["cat-file", "-e", &end_ref], &[])?.status.success() {
        return Ok(None);
    }
    let tree_ref = format!("{sha}^{{tree}}");
    let snap_paths = snapshot_paths(&real, &tree_ref)?;
    let targets: Option<std::collections::HashSet<String>> = match paths {
        Some(list) => Some(
            list.iter()
                .map(|p| assert_relative(&real, p))
                .collect::<Result<_>>()?,
        ),
        None => None,
    };
    let conflicts = changed_from(&real, &end_ref)?
        .into_iter()
        .filter(|p| snap_paths.contains(p))
        .filter(|p| targets.as_ref().is_none_or(|t| t.contains(p)))
        .collect();
    Ok(Some(conflicts))
}

/// Avant un rembobinage CONFIRMÉ par-dessus des retouches (audit 2026-10-18,
/// problème 3) : copie dans la Corbeille, sous un dossier
/// « Atelier rembobinage <sha> », chaque fichier que `restore` va écraser —
/// présent dans le snapshot, dans le périmètre, et différent du snapshot sur
/// disque. Une copie, pas un déplacement : si la restauration échoue ensuite,
/// le projet n'a rien perdu. Rien à écraser = `Ok(None)`. Aucune destination
/// possible = erreur, et l'appelant ne rembobine pas.
pub fn set_aside_before_rewind(root: &str, sha: &str, paths: Option<&[String]>) -> Result<Option<PathBuf>> {
    let home_trash = std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".Trash"));
    set_aside_before_rewind_with_trash(root, sha, paths, home_trash.as_deref())
}

fn set_aside_before_rewind_with_trash(
    root: &str,
    sha: &str,
    paths: Option<&[String]>,
    home_trash: Option<&Path>,
) -> Result<Option<PathBuf>> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    if !is_hex_id(sha) {
        return Err(msg("sha invalide"));
    }
    let tree_ref = format!("{sha}^{{tree}}");
    let snap_paths = snapshot_paths(&real, &tree_ref)?;
    let targets: Option<std::collections::HashSet<String>> = match paths {
        Some(list) => Some(
            list.iter()
                .map(|p| assert_relative(&real, p))
                .collect::<Result<_>>()?,
        ),
        None => {
            // `restore` refusera : ne rien copier pour rien.
            refuse_new_files(&real, &snap_paths)?;
            None
        }
    };
    let overwritten: Vec<String> = changed_from(&real, &tree_ref)?
        .into_iter()
        .filter(|p| snap_paths.contains(p))
        .filter(|p| targets.as_ref().is_none_or(|t| t.contains(p)))
        .filter(|p| std::fs::symlink_metadata(real.join(p)).is_ok())
        .collect();
    if overwritten.is_empty() {
        return Ok(None);
    }
    let short = &sha[..sha.len().min(8)];
    let mut last_error: Option<String> = None;
    for dir in trash_dirs(&real, home_trash) {
        let base = format!("Atelier rembobinage {short}");
        let dest = match std::fs::create_dir_all(&dir).and_then(|()| free_name(&dir, &base, &base, "")) {
            Ok(dest) => dest,
            Err(error) => {
                last_error = Some(error.to_string());
                continue;
            }
        };
        match copy_rel_files(&real, &overwritten, &dest) {
            Ok(()) => return Ok(Some(dest)),
            Err(error) => {
                // Copie partielle : on la laisse (elle ne coûte rien) et on
                // essaie la destination suivante.
                last_error = Some(error.to_string());
            }
        }
    }
    Err(msg(format!(
        "rembobinage annulé : impossible de mettre de côté les fichiers retouchés{}",
        last_error.map(|e| format!(" ({e})")).unwrap_or_default()
    )))
}

/// Copie `rels` (chemins relatifs à `real`) sous `dest`, en gardant
/// l'arborescence. Un lien symbolique est recopié comme lien.
fn copy_rel_files(real: &Path, rels: &[String], dest: &Path) -> std::io::Result<()> {
    for rel in rels {
        let from = real.join(rel);
        let to = dest.join(rel);
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let meta = std::fs::symlink_metadata(&from)?;
        if meta.file_type().is_symlink() {
            #[cfg(unix)]
            std::os::unix::fs::symlink(std::fs::read_link(&from)?, &to)?;
        } else {
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

/// Revenir au projet entier d'un snapshot exige qu'aucun fichier n'ait été créé
/// depuis : Atelier ne supprime jamais un fichier neuf.
fn refuse_new_files(real: &Path, snap_paths: &std::collections::HashSet<String>) -> Result<()> {
    let now = git(real, &["ls-files", "-z", "--cached", "--others", "--exclude-standard"], &[])?;
    let now = String::from_utf8_lossy(&now.stdout);
    let created: Vec<&str> = now
        .split('\0')
        .filter(|path| !path.is_empty() && !is_gallery_own(path) && !snap_paths.contains(*path))
        .collect();
    if created.is_empty() {
        return Ok(());
    }
    let more = if created.len() > 3 { ", …" } else { "" };
    let names = created[..created.len().min(3)].join(", ");
    Err(msg(format!("Des fichiers ont été créés depuis ce tour ({names}{more}) : range-les d’abord. Rien n’a été modifié.")))
}

pub fn restore(root: &str, sha: &str, paths: Option<&[String]>) -> Result<()> {
    let real = confined_root(root)?;
    ensure_repo(&real)?;
    if !sha.chars().all(|c| c.is_ascii_hexdigit()) || sha.len() < 4 {
        return Err(msg("sha invalide"));
    }
    let dir = tempfile::tempdir().map_err(|e| msg(e.to_string()))?;
    let index = dir.path().join("index");
    let env = [
        ("GIT_INDEX_FILE", index.to_str().unwrap_or("")),
        ("GIT_AUTHOR_NAME", "Atelier"),
        ("GIT_AUTHOR_EMAIL", "atelier@example.invalid"),
        ("GIT_COMMITTER_NAME", "Atelier"),
        ("GIT_COMMITTER_EMAIL", "atelier@example.invalid"),
    ];
    let commit_ref = format!("{sha}^{{commit}}");
    let out = git(&real, &["cat-file", "-e", &commit_ref], &env)?;
    if !out.status.success() {
        return Err(msg("snapshot inconnu"));
    }
    let tree_ref = format!("{sha}^{{tree}}");
    let snap_paths = snapshot_paths(&real, &tree_ref)?;
    let mut keep = match paths {
        // Périmètre CONNU, même vide (annulation d'un tour : fichiers du
        // checkpoint) : les créations d'autres sessions ailleurs dans le dépôt
        // ne bloquent pas l'annulation. Fichiers créés PAR le tour (absents du
        // snapshot) : laissés en place, jamais supprimés.
        Some(list) => list
            .iter()
            .map(|p| assert_relative(&real, p))
            .collect::<Result<Vec<_>>>()?,
        // Périmètre inconnu (annulation globale, événements legacy) : tout le
        // projet, mais seulement ce qui a bougé. Réécrire chaque fichier d'un
        // gros dépôt dépasserait le délai de Git et s'arrêterait au milieu.
        None => {
            refuse_new_files(&real, &snap_paths)?;
            changed_from(&real, &tree_ref)?
        }
    };
    keep.retain(|p| snap_paths.contains(p));
    keep.sort();
    keep.dedup();
    let out = git(&real, &["read-tree", &tree_ref], &env)?;
    if !out.status.success() {
        return Err(msg("read-tree failed"));
    }
    for chunk in keep.chunks(50) {
        let mut args: Vec<&str> = vec!["checkout-index", "-f", "--"];
        args.extend(chunk.iter().map(String::as_str));
        let out = git(&real, &args, &env)?;
        if !out.status.success() {
            return Err(msg("checkout-index failed"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use tempfile::tempdir;

    /// L'index de snapshot est réutilisé d'un tour à l'autre — c'est ce qui
    /// évite de re-hacher tout le worktree (55 Go chez Thierry : 43,5 s à
    /// froid, 0,10 s ensuite, payé deux fois par tour). Le résultat doit
    /// rester identique à celui d'un index jetable.
    #[test]
    fn timeout_covers_descendants_holding_pipes() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "sleep 3 & wait"]);
        let start = Instant::now();
        assert!(bounded_output(&mut command, Duration::from_millis(50)).is_err());
        assert!(start.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn lindex_de_snapshot_est_reutilise_et_donne_le_meme_arbre() {
        let dir = init_repo();
        let root = dir.path().to_string_lossy().to_string();
        let real = confined_root(&root).unwrap();
        let index = snapshot_index_path(&real).expect("chemin d'index");

        assert!(!index.exists(), "aucun index avant le premier snapshot");
        let premier = worktree_tree(&real).unwrap();
        assert!(index.exists(), "l'index doit persister pour le tour suivant");

        // Deuxième passage sur un worktree inchangé : même arbre.
        assert_eq!(worktree_tree(&real).unwrap(), premier);

        // Un fichier ajouté doit bien ressortir malgré l'index chaud : sans
        // ça, l'optimisation rendrait les snapshots aveugles aux changements.
        std::fs::write(dir.path().join("b.txt"), b"nouveau").unwrap();
        let apres = worktree_tree(&real).unwrap();
        assert_ne!(apres, premier, "un nouveau fichier change l'arbre");

        // Et une suppression aussi.
        std::fs::remove_file(dir.path().join("b.txt")).unwrap();
        assert_eq!(worktree_tree(&real).unwrap(), premier);
    }

    /// Index illisible (verrou d'un tour concurrent, fichier corrompu) : le
    /// snapshot doit retomber sur un index jetable, jamais échouer.
    #[test]
    fn un_index_corrompu_ne_casse_pas_le_snapshot() {
        let dir = init_repo();
        let root = dir.path().to_string_lossy().to_string();
        let real = confined_root(&root).unwrap();
        let attendu = worktree_tree(&real).unwrap();

        let index = snapshot_index_path(&real).unwrap();
        std::fs::write(&index, b"ceci n'est pas un index git").unwrap();

        assert_eq!(worktree_tree(&real).unwrap(), attendu);
    }

    #[test]
    fn concurrent_snapshots_preserve_staging_and_busy_cache() {
        let dir = init_repo();
        let root = dir.path().to_path_buf();
        let staging = std::fs::read(root.join(".git/index")).unwrap();
        let expected = worktree_tree(&root).unwrap();
        let index = snapshot_index_path(&root).unwrap();
        let guard = std::fs::OpenOptions::new().read(true).write(true).open(index.with_extension("guard")).unwrap();
        fs2::FileExt::lock_exclusive(&guard).unwrap();
        let start = Instant::now();
        assert_eq!(worktree_tree(&root).unwrap(), expected);
        assert!(start.elapsed() < Duration::from_secs(2));
        assert!(index.exists());
        drop(guard);
        std::thread::scope(|scope| {
            let handles: Vec<_> = (0..4).map(|_| scope.spawn(|| worktree_tree(&root).unwrap())).collect();
            for handle in handles { assert_eq!(handle.join().unwrap(), expected); }
        });
        assert_eq!(std::fs::read(root.join(".git/index")).unwrap(), staging);
    }

    #[test]
    fn oversized_git_blob_is_an_error_not_a_deleted_file() {
        let dir = init_repo();
        let path = dir.path().join("large");
        let file = std::fs::File::create(&path).unwrap();
        file.set_len(33 * 1024 * 1024).unwrap();
        let blob = git_ok(dir.path(), &["hash-object", "-w", "large"]).unwrap();
        assert!(git_object(dir.path(), blob.trim()).is_err());
        assert!(worktree_file(&path).is_err());
        assert!(git_object(dir.path(), "HEAD:absent").unwrap().is_empty());
    }

    fn init_repo() -> tempfile::TempDir {
        let dir = tempdir().unwrap();
        Command::new("git")
            .args(["init", "-b", "main"])
            .current_dir(dir.path())
            .output()
            .unwrap();
        Command::new("git")
            .args(["config", "user.email", "t@test"])
            .current_dir(dir.path())
            .output()
            .unwrap();
        Command::new("git")
            .args(["config", "user.name", "t"])
            .current_dir(dir.path())
            .output()
            .unwrap();
        std::fs::write(dir.path().join("a.txt"), b"hello").unwrap();
        Command::new("git")
            .args(["add", "a.txt"])
            .current_dir(dir.path())
            .output()
            .unwrap();
        Command::new("git")
            .args(["commit", "-m", "init"])
            .current_dir(dir.path())
            .output()
            .unwrap();
        dir
    }

    fn sh(dir: &Path, args: &[&str]) {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    /// Audit 2026-10-18, problème 3 : « Restaurer » sur un fichier non suivi
    /// le SUPPRIMAIT définitivement. Il part maintenant à la Corbeille.
    #[test]
    fn restaurer_un_non_suivi_le_met_a_la_corbeille() {
        let dir = init_repo();
        let corbeille = tempdir().unwrap();
        std::fs::write(dir.path().join("donnees.csv"), b"mesures irremplacables").unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let gardé = revert_file_with_trash(&root, "donnees.csv", Some(corbeille.path()))
            .unwrap()
            .expect("une copie mise de côté");
        assert!(!dir.path().join("donnees.csv").exists());
        assert!(gardé.starts_with(corbeille.path()), "{gardé:?}");
        assert_eq!(std::fs::read(&gardé).unwrap(), b"mesures irremplacables");
        // Un second fichier du même nom ne l'écrase pas dans la Corbeille.
        std::fs::write(dir.path().join("donnees.csv"), b"v2").unwrap();
        let second = revert_file_with_trash(&root, "donnees.csv", Some(corbeille.path())).unwrap().unwrap();
        assert_ne!(second, gardé);
        assert_eq!(std::fs::read(&gardé).unwrap(), b"mesures irremplacables");
        assert_eq!(std::fs::read(&second).unwrap(), b"v2");
    }

    /// Sans Corbeille utilisateur (Linux, ~/.Trash absent) : repli dans
    /// `.git/atelier-trash/`, jamais une suppression, et le dossier n'apparaît
    /// pas dans `git status`.
    #[test]
    fn sans_corbeille_le_repli_est_dans_le_dossier_git() {
        let dir = init_repo();
        std::fs::create_dir_all(dir.path().join("sorties")).unwrap();
        std::fs::write(dir.path().join("sorties/run.nc"), b"netcdf").unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let gardé = revert_file_with_trash(&root, "sorties/", Some(&dir.path().join("pas-de-corbeille")))
            .unwrap()
            .unwrap();
        // macOS : le tempdir /var/… est un lien vers /private/var/…, et le
        // chemin rendu est canonique.
        let racine = dir.path().canonicalize().unwrap();
        assert!(gardé.canonicalize().unwrap().starts_with(racine.join(".git/atelier-trash")), "{gardé:?}");
        assert_eq!(std::fs::read(gardé.join("run.nc")).unwrap(), b"netcdf");
        let st = status(&root).unwrap();
        assert!(st.files.is_empty(), "{:?}", st.files);
    }

    /// Fichier suivi modifié : la version modifiée est mise de côté avant que
    /// HEAD ne revienne, au lieu d'être écrasée sans retour.
    #[test]
    fn restaurer_un_suivi_modifie_garde_la_version_modifiee() {
        let dir = init_repo();
        let corbeille = tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"travail du jour").unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let gardé = revert_file_with_trash(&root, "a.txt", Some(corbeille.path())).unwrap().unwrap();
        assert_eq!(std::fs::read(dir.path().join("a.txt")).unwrap(), b"hello");
        assert_eq!(std::fs::read(&gardé).unwrap(), b"travail du jour");
        // Inchangé : rien à mettre de côté.
        assert!(revert_file_with_trash(&root, "a.txt", Some(corbeille.path())).unwrap().is_none());
    }

    /// Un échec de git ne se transforme plus en suppression : la version mise
    /// de côté revient à sa place et l'erreur remonte.
    #[test]
    fn un_echec_de_git_ne_supprime_rien() {
        let dir = init_repo();
        let corbeille = tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"modifie").unwrap();
        // Verrou d'index : `git restore --staged` échoue.
        std::fs::write(dir.path().join(".git/index.lock"), b"").unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let erreur = revert_file_with_trash(&root, "a.txt", Some(corbeille.path())).unwrap_err();
        assert!(erreur.to_string().contains("rien n'a été supprimé"), "{erreur}");
        assert_eq!(std::fs::read(dir.path().join("a.txt")).unwrap(), b"modifie");
        // Non suivi + index verrouillé : `git rm --cached` échoue, le fichier reste.
        std::fs::write(dir.path().join("neuf.txt"), b"neuf").unwrap();
        assert!(revert_file_with_trash(&root, "neuf.txt", Some(corbeille.path())).is_err());
        assert_eq!(std::fs::read(dir.path().join("neuf.txt")).unwrap(), b"neuf");
        assert_eq!(std::fs::read_dir(corbeille.path()).unwrap().count(), 0);
    }

    #[test]
    fn la_racine_du_depot_ne_se_restaure_pas() {
        let dir = init_repo();
        std::fs::write(dir.path().join("neuf.txt"), b"neuf").unwrap();
        let root = dir.path().to_string_lossy().to_string();
        for chemin in [".", "./", "", "sub/.."] {
            assert!(revert_file_with_trash(&root, chemin, None).is_err(), "{chemin:?}");
        }
        assert!(dir.path().join("neuf.txt").exists());
        assert!(dir.path().join("a.txt").exists());
    }

    /// Dépôt sans commit : le fichier ajouté sort de l'index et part à la
    /// Corbeille (avant : `git rm --cached` puis suppression définitive).
    #[test]
    fn depot_sans_commit_rien_n_est_supprime() {
        let dir = tempdir().unwrap();
        sh(dir.path(), &["init", "-b", "main"]);
        std::fs::write(dir.path().join("notes.md"), b"brouillon").unwrap();
        sh(dir.path(), &["add", "notes.md"]);
        let corbeille = tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let gardé = revert_file_with_trash(&root, "notes.md", Some(corbeille.path())).unwrap().unwrap();
        assert_eq!(std::fs::read(gardé).unwrap(), b"brouillon");
    }

    /// Rembobinage d'un tour : un fichier du tour modifié APRÈS la fin du tour
    /// est signalé ; un fichier intact, une création du tour ou un fichier
    /// hors périmètre ne le sont pas ; un état de fin inconnu rend `None`.
    #[test]
    fn revert_conflicts_signale_les_modifications_d_apres_le_tour() {
        let dir = init_repo();
        let root = dir.path().to_string_lossy().to_string();
        std::fs::write(dir.path().join("b.txt"), b"b0").unwrap();
        sh(dir.path(), &["add", "b.txt"]);
        sh(dir.path(), &["commit", "-m", "b"]);
        let sha = snapshot(&root).unwrap();
        // Le tour modifie a.txt et b.txt, crée c.txt.
        std::fs::write(dir.path().join("a.txt"), b"agent").unwrap();
        std::fs::write(dir.path().join("b.txt"), b"agent").unwrap();
        std::fs::write(dir.path().join("c.txt"), b"cree").unwrap();
        let (stats, end_tree) = changed_since_stats_and_tree(&root, &sha).unwrap();
        let scope: Vec<String> = stats.into_iter().map(|s| s.path).collect();
        assert_eq!(scope, ["a.txt", "b.txt", "c.txt"]);
        assert_eq!(revert_conflicts(&root, &sha, Some(&end_tree), Some(&scope)).unwrap(), Some(vec![]));
        // Thierry retouche b.txt et c.txt après le tour.
        std::fs::write(dir.path().join("b.txt"), b"thierry").unwrap();
        std::fs::write(dir.path().join("c.txt"), b"thierry").unwrap();
        std::fs::write(dir.path().join("hors.txt"), b"ailleurs").unwrap();
        assert_eq!(
            revert_conflicts(&root, &sha, Some(&end_tree), Some(&scope)).unwrap(),
            Some(vec!["b.txt".to_string()])
        );
        assert_eq!(revert_conflicts(&root, &sha, None, Some(&scope)).unwrap(), None);
        assert_eq!(revert_conflicts(&root, &sha, Some("0000000000000000000000000000000000000000"), Some(&scope)).unwrap(), None);
    }

    /// Un nom accentué reste le même partout : dans les fichiers du tour, dans
    /// l'état du dépôt, et au moment de revenir en arrière.
    #[test]
    fn un_fichier_au_nom_accentue_se_suit_et_se_restaure() {
        let dir = init_repo();
        let root = dir.path().to_string_lossy().to_string();
        let figure = "figures/été à Peyto.txt";
        std::fs::create_dir_all(dir.path().join("figures")).unwrap();
        std::fs::write(dir.path().join(figure), b"avant\n").unwrap();
        sh(dir.path(), &["add", "."]);
        sh(dir.path(), &["commit", "-m", "figure"]);
        let sha = snapshot(&root).unwrap();
        std::fs::write(dir.path().join(figure), b"agent\n").unwrap();
        let (stats, end_tree) = changed_since_stats_and_tree(&root, &sha).unwrap();
        let chemins: Vec<String> = stats.iter().map(|s| s.path.clone()).collect();
        assert_eq!(chemins, [figure]);
        assert_eq!((stats[0].add, stats[0].del), (Some(1), Some(1)));
        let etat = status(&root).unwrap();
        assert_eq!((etat.files[0].path.as_str(), etat.files[0].add), (figure, Some(1)));
        assert_eq!(revert_conflicts(&root, &sha, Some(&end_tree), Some(&chemins)).unwrap(), Some(vec![]));
        restore(&root, &sha, Some(&chemins)).unwrap();
        assert_eq!(std::fs::read(dir.path().join(figure)).unwrap(), b"avant\n");
    }

    /// « Rembobiner quand même » : les retouches d'après le tour sont copiées
    /// dans la Corbeille avant d'être écrasées ; une création du tour et un
    /// fichier hors périmètre ne le sont pas ; rien à écraser = `None`.
    #[test]
    fn set_aside_before_rewind_copie_ce_que_restore_va_ecraser() {
        let dir = init_repo();
        let root = dir.path().to_string_lossy().to_string();
        let sha = snapshot(&root).unwrap();
        let corbeille = tempdir().unwrap();
        let scope = vec!["a.txt".to_string(), "c.txt".to_string()];
        assert_eq!(
            set_aside_before_rewind_with_trash(&root, &sha, Some(&scope), Some(corbeille.path())).unwrap(),
            None
        );
        std::fs::create_dir_all(dir.path().join("sous")).unwrap();
        std::fs::write(dir.path().join("a.txt"), b"retouche").unwrap();
        std::fs::write(dir.path().join("c.txt"), b"cree par le tour").unwrap();
        std::fs::write(dir.path().join("hors.txt"), b"ailleurs").unwrap();
        let gardé = set_aside_before_rewind_with_trash(&root, &sha, Some(&scope), Some(corbeille.path()))
            .unwrap()
            .expect("a.txt va être écrasé");
        assert!(gardé.starts_with(corbeille.path()), "{gardé:?}");
        assert_eq!(std::fs::read(gardé.join("a.txt")).unwrap(), b"retouche");
        assert!(!gardé.join("c.txt").exists(), "une création du tour n'est pas écrasée");
        assert!(!gardé.join("hors.txt").exists());
        // Copie, pas déplacement : le projet garde la retouche jusqu'au restore.
        assert_eq!(std::fs::read(dir.path().join("a.txt")).unwrap(), b"retouche");
        // Deuxième mise de côté : nouveau dossier, la première n'est pas écrasée.
        std::fs::write(dir.path().join("a.txt"), b"retouche 2").unwrap();
        let second = set_aside_before_rewind_with_trash(&root, &sha, Some(&scope), Some(corbeille.path()))
            .unwrap()
            .unwrap();
        assert_ne!(second, gardé);
        assert_eq!(std::fs::read(gardé.join("a.txt")).unwrap(), b"retouche");
        restore(&root, &sha, Some(&scope)).unwrap();
        assert_eq!(std::fs::read(second.join("a.txt")).unwrap(), b"retouche 2");
    }

    /// Une erreur autre que « introuvable » sur un nom de la Corbeille ne le
    /// rend pas libre (avant : `symlink_metadata(..).is_ok()` faux = libre).
    #[test]
    fn free_name_ne_tient_pas_une_erreur_pour_un_nom_libre() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("notes.md"), b"deja la").unwrap();
        assert_eq!(
            free_name(dir.path(), "notes.md", "notes", ".md").unwrap(),
            dir.path().join("notes 2.md")
        );
        // Un composant qui est un fichier : ENOTDIR, pas NotFound.
        let plat = dir.path().join("notes.md");
        let error = free_name(&plat, "x.md", "x", ".md").unwrap_err();
        assert_ne!(error.kind(), std::io::ErrorKind::NotFound);
    }

    #[test]
    fn changed_since_includes_tracked_and_new_untracked_paths() {
        let dir = init_repo();
        let sha = snapshot(dir.path().to_str().unwrap()).unwrap();
        std::fs::write(dir.path().join("a.txt"), b"changed").unwrap();
        std::fs::write(dir.path().join("new.txt"), b"new").unwrap();
        assert_eq!(
            changed_since(dir.path().to_str().unwrap(), &sha).unwrap(),
            vec!["a.txt".to_string(), "new.txt".to_string()],
        );
    }

    /// Un untracked présent AVANT le snapshot ne doit plus compter comme
    /// « modifié par le tour » (carte gitops mensongère, 2026-07-16) — mais
    /// une modification réelle de ce même fichier pendant le tour, si.
    #[test]
    fn changed_since_ignores_preexisting_untracked() {
        let dir = init_repo();
        std::fs::write(dir.path().join("deja_la.txt"), b"untracked avant tour").unwrap();
        let sha = snapshot(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(
            changed_since(dir.path().to_str().unwrap(), &sha).unwrap(),
            Vec::<String>::new(),
        );
        std::fs::write(dir.path().join("deja_la.txt"), b"modifie pendant le tour").unwrap();
        assert_eq!(
            changed_since(dir.path().to_str().unwrap(), &sha).unwrap(),
            vec!["deja_la.txt".to_string()],
        );
    }

    /// Les ± du tour : contre le snapshot (pas HEAD), lignes comptées par
    /// fichier, binaire → None/None. Même couple d'arbres que changed_since.
    #[test]
    fn changed_since_stats_counts_lines_against_snapshot() {
        let dir = init_repo();
        // a.txt vaut "hello" (1 ligne) au commit ; on le réécrit AVANT le
        // snapshot — ces lignes-là ne doivent PAS compter dans le tour.
        std::fs::write(dir.path().join("a.txt"), b"ligne un\nligne deux\n").unwrap();
        let sha = snapshot(dir.path().to_str().unwrap()).unwrap();
        // pendant le tour : +1 ligne sur a.txt, un nouveau fichier de 3 lignes,
        // et un binaire (octet nul → git le classe binaire).
        std::fs::write(dir.path().join("a.txt"), b"ligne un\nligne deux\nligne trois\n").unwrap();
        std::fs::write(dir.path().join("nouveau.txt"), b"a\nb\nc\n").unwrap();
        std::fs::write(dir.path().join("image.bin"), b"\x00\x01\x02").unwrap();
        let stats = changed_since_stats(dir.path().to_str().unwrap(), &sha).unwrap();
        assert_eq!(
            stats,
            vec![
                ChangedStat { path: "a.txt".into(), add: Some(1), del: Some(0) },
                ChangedStat { path: "image.bin".into(), add: None, del: None },
                ChangedStat { path: "nouveau.txt".into(), add: Some(3), del: Some(0) },
            ],
        );
        // le contrat historique reste dérivé des mêmes arbres
        assert_eq!(
            changed_since(dir.path().to_str().unwrap(), &sha).unwrap(),
            vec!["a.txt".to_string(), "image.bin".to_string(), "nouveau.txt".to_string()],
        );
    }

    /// Tour sans fichier touché (relecture, question) : le périmètre est
    /// VIDE mais CONNU. La restauration doit être un no-op silencieux — pas
    /// le mode complet, qui refuserait dès qu'une autre session a créé un
    /// fichier ailleurs dans le dépôt (édition d'un message impossible).
    #[test]
    fn restore_scope_vide_est_un_noop_meme_avec_creations_etrangeres() {
        let dir = init_repo();
        let root = dir.path().to_str().unwrap();
        let sha = snapshot(root).unwrap();
        std::fs::write(dir.path().join("cree-ailleurs.txt"), b"autre session").unwrap();
        std::fs::write(dir.path().join("a.txt"), b"modifie ailleurs").unwrap();
        restore(root, &sha, Some(&[])).unwrap();
        assert_eq!(
            std::fs::read(dir.path().join("cree-ailleurs.txt")).unwrap(),
            b"autre session"
        );
        assert_eq!(
            std::fs::read(dir.path().join("a.txt")).unwrap(),
            b"modifie ailleurs"
        );
    }

    #[test]
    fn restore_scoped_ignores_foreign_creations_and_keeps_turn_files() {
        let dir = init_repo();
        let root = dir.path().to_str().unwrap();
        std::fs::write(dir.path().join("other.txt"), b"other snapshot").unwrap();
        let sha = snapshot(root).unwrap();
        std::fs::write(dir.path().join("a.txt"), b"turn change").unwrap();
        std::fs::write(dir.path().join("created-by-turn.txt"), b"created").unwrap();
        std::fs::write(dir.path().join("appeared.txt"), b"keep me").unwrap();
        std::fs::write(dir.path().join("other.txt"), b"other change").unwrap();
        let scope = vec!["a.txt".to_string(), "created-by-turn.txt".to_string()];
        restore(root, &sha, Some(&scope)).unwrap();
        assert_eq!(std::fs::read(dir.path().join("a.txt")).unwrap(), b"hello");
        assert_eq!(
            std::fs::read(dir.path().join("created-by-turn.txt")).unwrap(),
            b"created"
        );
        assert_eq!(
            std::fs::read(dir.path().join("appeared.txt")).unwrap(),
            b"keep me"
        );
        assert_eq!(
            std::fs::read(dir.path().join("other.txt")).unwrap(),
            b"other change"
        );
    }

    #[test]
    fn restore_full_still_refuses_on_new_paths() {
        let dir = init_repo();
        let root = dir.path().to_str().unwrap();
        let sha = snapshot(root).unwrap();
        std::fs::write(dir.path().join("appeared.txt"), b"keep me").unwrap();
        let err = restore(root, &sha, None).unwrap_err().to_string();
        assert!(err.contains("créés depuis ce tour (appeared.txt)"), "{err}");
        assert_eq!(
            std::fs::read(dir.path().join("appeared.txt")).unwrap(),
            b"keep me"
        );
    }

    #[test]
    fn status_and_diff() {
        let dir = init_repo();
        let root = dir.path().to_str().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"hello world").unwrap();
        let st = status(root).unwrap();
        assert!(!st.files.is_empty());
        let d = diff(root, Some("a.txt")).unwrap();
        assert!(d.contains("hello") || d.contains("diff"));
    }

    #[test]
    fn lists_and_switches_local_branches_only_when_clean() {
        let dir = init_repo();
        let root = dir.path().to_str().unwrap();
        git_ok(dir.path(), &["branch", "topic"]).unwrap();
        let initial = status(root).unwrap();
        let original = initial.branch.clone().unwrap();
        assert!(initial.branches.contains(&"topic".to_string()));

        assert_eq!(switch_branch(root, "topic").unwrap(), "topic");
        assert_eq!(status(root).unwrap().branch.as_deref(), Some("topic"));

        std::fs::write(dir.path().join("a.txt"), b"dirty").unwrap();
        let error = switch_branch(root, &original).unwrap_err().to_string();
        assert!(
            error.contains("changements sont en cours"),
            "{error}"
        );
        assert_eq!(status(root).unwrap().branch.as_deref(), Some("topic"));
    }

    #[test]
    fn creates_and_deletes_only_merged_inactive_branches() {
        let dir = init_repo();
        let root = dir.path().to_str().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"dirty but preserved").unwrap();

        assert_eq!(create_branch(root, "figures-2026").unwrap(), "figures-2026");
        assert_eq!(
            status(root).unwrap().branch.as_deref(),
            Some("figures-2026")
        );
        assert_eq!(
            std::fs::read(dir.path().join("a.txt")).unwrap(),
            b"dirty but preserved"
        );
        assert!(delete_branch(root, "figures-2026")
            .unwrap_err()
            .to_string()
            .contains("branche active"));

        git_ok(dir.path(), &["restore", "--", "a.txt"]).unwrap();
        switch_branch(root, "main").unwrap();
        assert_eq!(delete_branch(root, "figures-2026").unwrap(), "figures-2026");
        assert_eq!(status(root).unwrap().branches, vec!["main"]);
    }

    #[test]
    fn merges_selected_branch_into_current_branch_only_when_clean() {
        let dir = init_repo();
        let root = dir.path().to_str().unwrap();
        git_ok(dir.path(), &["switch", "-c", "topic"]).unwrap();
        std::fs::write(dir.path().join("merged.txt"), b"from topic").unwrap();
        git_ok(dir.path(), &["add", "merged.txt"]).unwrap();
        git_ok(dir.path(), &["commit", "-m", "topic change"]).unwrap();
        git_ok(dir.path(), &["switch", "main"]).unwrap();

        assert_eq!(merge_branch(root, "topic").unwrap(), "topic");
        assert_eq!(status(root).unwrap().branch.as_deref(), Some("main"));
        assert_eq!(
            std::fs::read(dir.path().join("merged.txt")).unwrap(),
            b"from topic"
        );

        std::fs::write(dir.path().join("a.txt"), b"dirty").unwrap();
        assert!(merge_branch(root, "topic")
            .unwrap_err()
            .to_string()
            .contains("changements sont en cours"));
    }

    #[test]
    fn diff_accepts_project_nested_inside_repo() {
        let dir = init_repo();
        let nested = dir.path().join("manuscript_ch1");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(nested.join("figure.html"), b"<h1>figure</h1>").unwrap();
        let d = diff(nested.to_str().unwrap(), Some("figure.html")).unwrap();
        assert!(d.contains("figure.html"));
        assert!(d.contains("<h1>figure</h1>"));
    }

    #[test]
    fn path_escape_rejected() {
        let dir = init_repo();
        let root = dir.path().to_str().unwrap();
        assert!(stage_file(root, "../outside").is_err());
    }

    #[test]
    fn staged_diff_excludes_unstaged_changes() {
        let dir = init_repo();
        let root = dir.path().to_str().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"staged version").unwrap();
        stage_file(root, "a.txt").unwrap();
        std::fs::write(dir.path().join("a.txt"), b"unstaged version").unwrap();
        let staged = diff_staged(root, Some("a.txt")).unwrap();
        assert!(staged.contains("staged version"));
        assert!(!staged.contains("unstaged version"));
    }

    #[test]
    fn diff_contents_distinguishes_head_index_and_worktree() {
        let dir = init_repo();
        let root = dir.path().to_str().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"staged version").unwrap();
        stage_file(root, "a.txt").unwrap();
        std::fs::write(dir.path().join("a.txt"), b"working version").unwrap();
        let staged = diff_contents(root, "a.txt", "staged", None).unwrap();
        assert_eq!(staged.before, "hello");
        assert_eq!(staged.after, "staged version");
        let working = diff_contents(root, "a.txt", "changes", None).unwrap();
        assert_eq!(working.before, "hello");
        assert_eq!(working.after, "working version");
        assert!(!working.binary);
    }

    #[test]
    fn empty_file_list_commits_only_the_existing_index() {
        let dir = init_repo();
        let root = dir.path().to_str().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"staged version").unwrap();
        stage_file(root, "a.txt").unwrap();
        std::fs::write(dir.path().join("b.txt"), b"leave me untracked").unwrap();
        commit(root, "test staged only", Some(&[])).unwrap();
        let st = status(root).unwrap();
        assert!(st
            .files
            .iter()
            .any(|file| file.path == "b.txt" && file.status == "?"));
        assert!(!st.files.iter().any(|file| file.path == "a.txt"));
    }

    #[test]
    fn missing_file_list_refuses_without_staging_everything() {
        let dir = init_repo();
        let root = dir.path().to_str().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"changed").unwrap();
        std::fs::write(dir.path().join("b.txt"), b"untracked").unwrap();
        let error = commit(root, "must fail", None).unwrap_err().to_string();
        assert!(error.contains("sélection explicite"), "{error}");
        assert!(git_ok(dir.path(), &["diff", "--cached", "--name-only"])
            .unwrap()
            .trim()
            .is_empty());
    }

    #[test]
    fn log_and_details_expose_commit_diff() {
        let dir = init_repo(); let root = dir.path().to_str().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"second").unwrap();
        git_ok(dir.path(), &["add", "."]).unwrap(); git_ok(dir.path(), &["commit", "-m", "second commit"]).unwrap();
        let page = log(root, false, 0, 1, "").unwrap();
        assert_eq!(page.commits.len(), 1); assert!(page.has_more);
        // `git log` finit chaque fiche par un saut de ligne : un commit sans
        // branche ni étiquette n'en porte aucune, pas une étiquette vide.
        let both = log(root, false, 0, 10, "").unwrap();
        assert!(both.commits[0].decorations[0].starts_with("HEAD -> "));
        assert!(both.commits[1].decorations.is_empty(), "{:?}", both.commits[1].decorations);
        let details = commit_details(root, &page.commits[0].sha).unwrap();
        assert_eq!(details.commit.subject, "second commit"); assert!(details.diff.contains("+second"));
        let summary = commit_summary(root, &page.commits[0].sha).unwrap();
        assert!(summary.diff.is_empty());
        assert_eq!(summary.files.len(), details.files.len());
        let contents = commit_file_contents(root, &page.commits[0].sha, "a.txt", None).unwrap();
        assert_eq!(contents.before, "hello"); assert_eq!(contents.after, "second"); assert!(!contents.binary);
    }

    #[test]
    fn accented_and_renamed_files_keep_their_real_names() {
        let dir = init_repo(); let root = dir.path().to_str().unwrap();
        std::fs::write(dir.path().join("résumé.md"), "albédo\nneige\nglace\n").unwrap();
        git_ok(dir.path(), &["add", "."]).unwrap(); git_ok(dir.path(), &["commit", "-m", "résumé"]).unwrap();
        let added = commit_summary(root, &head_sha(dir.path()).unwrap()).unwrap().files;
        assert_eq!((added[0].status.as_str(), added[0].path.as_str()), ("A", "résumé.md"));

        std::fs::create_dir(dir.path().join("été 2026")).unwrap();
        git_ok(dir.path(), &["mv", "résumé.md", "été 2026/synthèse.md"]).unwrap();
        git_ok(dir.path(), &["commit", "-m", "déplacé"]).unwrap();
        let sha = head_sha(dir.path()).unwrap();
        let moved = commit_summary(root, &sha).unwrap().files.remove(0);
        assert_eq!(moved.path, "été 2026/synthèse.md");
        assert_eq!(moved.previous_path.as_deref(), Some("résumé.md"));
        assert!(moved.status.starts_with('R'));
        let contents = commit_file_contents(root, &sha, &moved.path, moved.previous_path.as_deref()).unwrap();
        assert_eq!(contents.before, contents.after);

        // Les comptes de lignes se rattachent au fichier par son nom.
        std::fs::write(dir.path().join(&moved.path), "albédo\nneige\nglace\nfonte\n").unwrap();
        let file = status(root).unwrap().files.remove(0);
        assert_eq!((file.path.as_str(), file.add), ("été 2026/synthèse.md", Some(1)));
    }

    /// Un envoi refusé n'est pas un envoi : il était rendu comme une réussite.
    #[test]
    fn push_links_a_new_branch_then_reports_a_refusal() {
        let remote = tempdir().unwrap();
        sh(remote.path(), &["init", "--bare", "-b", "main"]);
        let dir = init_repo(); let root = dir.path().to_str().unwrap();
        assert!(!status(root).unwrap().unsent, "sans dépôt distant, il n'y a nulle part où envoyer");
        assert!(push(root).is_err());

        git_ok(dir.path(), &["remote", "add", "origin", remote.path().to_str().unwrap()]).unwrap();
        assert!(status(root).unwrap().unsent);
        push(root).unwrap();
        assert!(!status(root).unwrap().unsent);
        assert_eq!(git_ok(dir.path(), &["rev-parse", "@{upstream}"]).unwrap(), git_ok(dir.path(), &["rev-parse", "HEAD"]).unwrap());

        // Un commit arrive d'ailleurs : notre envoi suivant est refusé.
        let other = tempdir().unwrap();
        sh(other.path(), &["clone", "-q", remote.path().to_str().unwrap(), "."]);
        for (at, name) in [(other.path(), "ailleurs"), (dir.path(), "ici")] {
            std::fs::write(at.join(name), name).unwrap();
            sh(at, &["add", "."]);
            sh(at, &["-c", "user.name=t", "-c", "user.email=t@test", "commit", "-qm", name]);
        }
        sh(other.path(), &["push", "-q"]);
        let refused = push(root).unwrap_err().to_string();
        assert!(refused.contains("[rejected]"), "{refused}");
        // Les deux ont avancé : recevoir échoue aussi, et le dit.
        assert!(pull(root).unwrap_err().to_string().contains("Not possible to fast-forward"));
    }

    #[test]
    fn a_full_rewind_refused_for_new_files_leaves_nothing_behind() {
        let dir = init_repo(); let root = dir.path().to_str().unwrap();
        let corbeille = tempdir().unwrap();
        let sha = snapshot(root).unwrap();
        std::fs::write(dir.path().join("a.txt"), b"retouche").unwrap();
        std::fs::write(dir.path().join("neuf.txt"), b"neuf").unwrap();
        let refused = set_aside_before_rewind_with_trash(root, &sha, None, Some(corbeille.path())).unwrap_err().to_string();
        assert!(refused.contains("créés depuis ce tour (neuf.txt)"), "{refused}");
        assert_eq!(restore(root, &sha, None).unwrap_err().to_string(), refused);
        assert_eq!(std::fs::read_dir(corbeille.path()).unwrap().count(), 0);
        assert_eq!(std::fs::read(dir.path().join("a.txt")).unwrap(), b"retouche");
    }

    #[test]
    fn the_gallery_never_makes_a_project_look_dirty() {
        let dir = init_repo(); let root = dir.path().to_str().unwrap();
        git_ok(dir.path(), &["branch", "essai"]).unwrap();
        std::fs::create_dir_all(dir.path().join(".fig_thumbs")).unwrap();
        for own in [".fig_thumbs/pdf_annots.json", ".fig_state.json", "figures_index.html", "figures_data.json"] {
            std::fs::write(dir.path().join(own), b"{}").unwrap();
        }
        assert!(status(root).unwrap().files.is_empty());
        assert_eq!(switch_branch(root, "essai").unwrap(), "essai");
        // ailleurs qu'à la racine, le même nom est un fichier comme un autre
        std::fs::create_dir_all(dir.path().join("annexes")).unwrap();
        std::fs::write(dir.path().join("annexes/figures_index.html"), b"page").unwrap();
        assert_eq!(status(root).unwrap().files.len(), 1);
        std::fs::remove_dir_all(dir.path().join("annexes")).unwrap();
        // suivi par Git, il se montre quand il change
        git_ok(dir.path(), &["add", "figures_data.json"]).unwrap();
        git_ok(dir.path(), &["commit", "-m", "index de la galerie"]).unwrap();
        std::fs::write(dir.path().join("figures_data.json"), b"[]").unwrap();
        assert_eq!(status(root).unwrap().files[0].path, "figures_data.json");
    }

    #[test]
    fn a_full_rewind_leaves_the_gallery_and_unchanged_files_alone() {
        let dir = init_repo(); let root = dir.path().to_str().unwrap();
        let write = |rel: &str, text: &str| std::fs::write(dir.path().join(rel), text).unwrap();
        let read = |rel: &str| std::fs::read_to_string(dir.path().join(rel)).unwrap();
        std::fs::create_dir_all(dir.path().join(".fig_thumbs")).unwrap();
        write(".fig_thumbs/pdf_annots.json", "avant");
        write("intact.txt", "intact");
        write("efface.txt", "à ramener");
        let sha = snapshot(root).unwrap();
        let untouched = std::fs::metadata(dir.path().join("intact.txt")).unwrap().modified().unwrap();

        write("a.txt", "écrit par le tour");
        std::fs::remove_file(dir.path().join("efface.txt")).unwrap();
        write(".fig_thumbs/pdf_annots.json", "note prise depuis");
        write(".fig_thumbs/vignette.png", "vignette");
        write("figures_data.json", "[]");
        assert_eq!(changed_since(root, &sha).unwrap(), ["a.txt", "efface.txt"]);

        std::thread::sleep(Duration::from_millis(20));
        restore(root, &sha, None).unwrap();
        assert_eq!(read("a.txt"), "hello");
        assert_eq!(read("efface.txt"), "à ramener");
        assert_eq!(read(".fig_thumbs/pdf_annots.json"), "note prise depuis");
        assert_eq!(read(".fig_thumbs/vignette.png"), "vignette");
        assert_eq!(std::fs::metadata(dir.path().join("intact.txt")).unwrap().modified().unwrap(), untouched);
    }

    #[test]
    fn branch_from_commit_preserves_the_original_branch_tip() {
        let dir = init_repo(); let root = dir.path().to_str().unwrap(); let old = head_sha(dir.path()).unwrap(); let original = status(root).unwrap().branch.unwrap();
        std::fs::write(dir.path().join("a.txt"), b"new").unwrap(); git_ok(dir.path(), &["add", "."]).unwrap(); git_ok(dir.path(), &["commit", "-m", "new"]).unwrap();
        let main_tip = head_sha(dir.path()).unwrap(); create_branch_at(root, "inspect-old", &old).unwrap();
        assert_eq!(status(root).unwrap().branch.as_deref(), Some("inspect-old"));
        assert_eq!(std::fs::read(dir.path().join("a.txt")).unwrap(), b"hello");
        assert_eq!(git_ok(dir.path(), &["rev-parse", &original]).unwrap().trim(), main_tip);
    }

    #[test]
    fn published_commit_requires_revert_instead_of_undo() {
        let dir = init_repo(); let root = dir.path().to_str().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"published").unwrap(); git_ok(dir.path(), &["add", "."]).unwrap(); git_ok(dir.path(), &["commit", "-m", "published"]).unwrap();
        let published = head_sha(dir.path()).unwrap(); let original = status(root).unwrap().branch.unwrap(); git_ok(dir.path(), &["branch", "published-tip", &published]).unwrap(); git_ok(dir.path(), &["branch", "--set-upstream-to=published-tip", &original]).unwrap();
        assert!(undo_last_commit(root, Some(&published)).unwrap_err().to_string().contains("déjà envoyé"));
        let reverted = revert_commit(root, &published, Some(&published)).unwrap();
        assert_ne!(reverted, published); assert_eq!(std::fs::read(dir.path().join("a.txt")).unwrap(), b"hello");
    }

    #[test]
    fn reset_creates_safety_ref() {
        let dir = init_repo(); let root = dir.path().to_str().unwrap(); let target = head_sha(dir.path()).unwrap();
        std::fs::write(dir.path().join("a.txt"), b"later").unwrap(); git_ok(dir.path(), &["add", "."]).unwrap(); git_ok(dir.path(), &["commit", "-m", "later"]).unwrap();
        let head = head_sha(dir.path()).unwrap(); let (_, safety) = reset_to_commit(root, &target, "hard", Some(&head)).unwrap();
        assert_eq!(git_ok(dir.path(), &["rev-parse", &safety]).unwrap().trim(), head);
    }

    #[test]
    fn reset_refuses_to_cross_upstream_or_a_stale_head() {
        let dir = init_repo(); let root = dir.path().to_str().unwrap(); let initial = head_sha(dir.path()).unwrap();
        std::fs::write(dir.path().join("a.txt"), b"published").unwrap(); git_ok(dir.path(), &["add", "."]).unwrap(); git_ok(dir.path(), &["commit", "-m", "published"]).unwrap();
        let published = head_sha(dir.path()).unwrap(); let original = status(root).unwrap().branch.unwrap(); git_ok(dir.path(), &["branch", "published-tip", &published]).unwrap(); git_ok(dir.path(), &["branch", "--set-upstream-to=published-tip", &original]).unwrap();
        std::fs::write(dir.path().join("a.txt"), b"local").unwrap(); git_ok(dir.path(), &["add", "."]).unwrap(); git_ok(dir.path(), &["commit", "-m", "local"]).unwrap(); let head = head_sha(dir.path()).unwrap();
        assert!(reset_to_commit(root, &initial, "hard", Some(&head)).unwrap_err().to_string().contains("déjà envoyés"));
        assert!(reset_to_commit(root, &published, "mixed", Some(&"f".repeat(40))).unwrap_err().to_string().contains("historique a changé"));
        assert_eq!(head_sha(dir.path()).unwrap(), head);
    }
}
