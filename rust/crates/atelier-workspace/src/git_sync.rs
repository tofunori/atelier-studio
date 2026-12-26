//! Un projet qui vit sur GitHub : recevoir à l'ouverture, envoyer par un
//! bouton.
//!
//! Recevoir seul ne fait qu'avancer : rien de local n'est fusionné, écrasé ni
//! mis de côté. Envoyer enregistre ce que le panneau montre, réunit les deux
//! côtés s'il le faut, puis pousse. Un conflit défait la réunion et nomme les
//! fichiers : le travail d'ici reste tel quel.

use crate::git::{self, GitFile};
use atelier_github::{address, Failure};
use serde::Serialize;
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Fichiers montrés ; le total est toujours dit.
const SHOWN: usize = 300;
/// GitHub refuse un fichier plus lourd, et tout l'envoi avec lui.
const HEAVIEST: u64 = 100 * 1024 * 1024;
/// Un gros dépôt prend du temps ; une ligne morte s'arrête bien avant.
const TRANSFER: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncState {
    /// `propriétaire/nom` ; absent si ce dossier ne vient pas de GitHub.
    pub github: Option<String>,
    pub branch: Option<String>,
    /// Commits d'ici que GitHub n'a pas.
    pub ahead: i64,
    /// Commits de GitHub qui ne sont pas ici, au dernier passage.
    pub behind: i64,
    /// La branche n'existe pas encore sur GitHub.
    pub unsent: bool,
    pub files: Vec<GitFile>,
    pub total: usize,
    pub skipped: Vec<Skipped>,
    pub received: Option<Received>,
    /// Dernier passage sur GitHub, en millisecondes.
    pub checked_at: Option<u64>,
    pub blocked: Option<Blocked>,
    /// Fichiers en cause quand `blocked` vaut `local` ou `conflict`.
    pub conflicts: Vec<String>,
    /// Cet appel a envoyé quelque chose.
    pub sent: bool,
    pub error: Option<SyncError>,
}

/// Laissé sur l'ordinateur par un envoi.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Skipped {
    pub path: String,
    pub reason: SkipReason,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SkipReason {
    /// Plus lourd que ce que GitHub accepte.
    Large,
    /// Un autre dépôt Git, posé dans celui-ci.
    Repo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Received {
    pub commits: i64,
    pub at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Blocked {
    /// GitHub a changé un fichier modifié ici.
    Local,
    /// Des commits des deux côtés : à réunir, sur demande seulement.
    Diverged,
    /// Un agent écrit dans ce projet.
    Working,
    /// Une fusion attend déjà d'être finie.
    Merging,
    /// Sur aucune branche.
    Detached,
    /// Les deux côtés ont changé les mêmes lignes ; rien n'a été réuni.
    Conflict,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SyncError {
    pub code: &'static str,
    pub detail: String,
}

impl From<Failure> for SyncError {
    fn from(failure: Failure) -> Self {
        Self { code: failure.code(), detail: failure.detail().to_string() }
    }
}

fn failure(error: git::GitError) -> Failure {
    match error {
        git::GitError::Io(error) if error.kind() == std::io::ErrorKind::NotFound => Failure::NoGit,
        other => Failure::from_git(&other.to_string()),
    }
}

type Done<T> = std::result::Result<T, Failure>;

/// Un seul échange à la fois par projet.
fn turn(root: &Path) -> Arc<Mutex<()>> {
    static TURNS: Mutex<Option<HashMap<PathBuf, Arc<Mutex<()>>>>> = Mutex::new(None);
    let mut turns = TURNS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    turns.get_or_insert_default().entry(root.to_path_buf()).or_default().clone()
}

static RECEIVED: Mutex<Option<HashMap<PathBuf, Received>>> = Mutex::new(None);

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64)
}

/// Le dépôt sous la main, et ce qu'il faut pour lui parler.
struct Repo {
    root: PathBuf,
    remote: String,
    state: SyncState,
    /// La branche suit déjà une branche de GitHub.
    upstream: bool,
    /// Fichiers à ajouter au commit, tous.
    wanted: Vec<GitFile>,
}

impl Repo {
    /// `None` : ce dossier ne vient pas de GitHub.
    fn open(root: &str) -> Done<Option<Self>> {
        let Ok(root) = git::confined_root(root) else { return Ok(None) };
        if git::ensure_repo(&root).is_err() {
            return Ok(None);
        }
        let Some(remote) = git::remote_name(&root) else { return Ok(None) };
        let url = git::git_ok(&root, &["remote", "get-url", &remote]).map_err(failure)?;
        let Some(name) = address::of_remote(url.trim()) else { return Ok(None) };
        let state = SyncState { github: Some(name.full()), ..Default::default() };
        let mut repo = Self { root, remote, state, upstream: false, wanted: Vec::new() };
        repo.read()?;
        Ok(Some(repo))
    }

    /// L'état local, sans réseau.
    fn read(&mut self) -> Done<()> {
        let status = git::status_of(&self.root, "--untracked-files=all").map_err(failure)?;
        self.upstream = git::git_ok(&self.root, &["rev-parse", "--verify", "-q", "@{upstream}"]).is_ok();
        let detached = status.branch.as_deref() == Some("(detached)");
        let unsent = !self.upstream && !detached && git::has_head(&self.root);
        let ahead = if unsent {
            // Une branche que GitHub n'a pas : ce qui n'y est sur aucune autre.
            let elsewhere = format!("--remotes={}", self.remote);
            let count = git::git_ok(&self.root, &["rev-list", "--count", "HEAD", "--not", &elsewhere]);
            count.ok().and_then(|count| count.trim().parse().ok()).unwrap_or(0)
        } else {
            status.ahead
        };
        let unmerged = |file: &GitFile| file.status.contains('U') || matches!(file.status.as_str(), "AA" | "DD");
        let blocked = if status.files.iter().any(unmerged) || self.merging() {
            Some(Blocked::Merging)
        } else {
            detached.then_some(Blocked::Detached)
        };
        let skipped = self.too_heavy(&status.files);
        let checked_at = self.git_path("FETCH_HEAD").and_then(|path| {
            let at = std::fs::metadata(path).ok()?.modified().ok()?;
            Some(at.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64)
        });
        let received = RECEIVED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let received = received.as_ref().and_then(|all| all.get(&self.root).copied());
        self.wanted = status.files.into_iter().filter(|file| !skipped.iter().any(|left| left.path == file.path)).collect();
        self.state = SyncState {
            github: self.state.github.take(),
            branch: status.branch.filter(|_| !detached),
            ahead,
            behind: status.behind,
            unsent,
            files: self.wanted.iter().take(SHOWN).cloned().collect(),
            total: self.wanted.len(),
            skipped,
            received,
            checked_at,
            blocked,
            ..Default::default()
        };
        Ok(())
    }

    fn git_path(&self, name: &str) -> Option<PathBuf> {
        let path = git::git_ok(&self.root, &["rev-parse", "--git-path", name]).ok()?;
        Some(self.root.join(path.trim_end_matches('\n')))
    }

    fn merging(&self) -> bool {
        ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"]
            .iter()
            .any(|name| self.git_path(name).is_some_and(|path| path.exists()))
    }

    fn too_heavy(&self, files: &[GitFile]) -> Vec<Skipped> {
        let mut left = Vec::new();
        for file in files {
            if file.status == "?" && file.path.ends_with('/') {
                left.push(Skipped { path: file.path.clone(), reason: SkipReason::Repo });
                continue;
            }
            let heavy = std::fs::symlink_metadata(self.root.join(&file.path)).is_ok_and(|meta| meta.is_file() && meta.len() > HEAVIEST);
            // Git LFS le remplace par un renvoi de quelques octets.
            let by_lfs = || {
                git::git_ok(&self.root, &["check-attr", "-z", "filter", "--", &file.path])
                    .is_ok_and(|said| said.split('\0').nth(2) == Some("lfs"))
            };
            if heavy && !by_lfs() {
                left.push(Skipped { path: file.path.clone(), reason: SkipReason::Large });
            }
        }
        left
    }

    /// Passe sur GitHub ; ne touche à aucun fichier du projet.
    fn fetch(&mut self, ask: bool) -> Done<()> {
        // Une ligne muette une minute est morte.
        let args = ["-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=60", "fetch", &self.remote];
        let out = git::with_remote(&self.root, &args, ask, TRANSFER).map_err(failure)?;
        if !out.status.success() {
            return Err(failure(git::refusal(&out)));
        }
        self.read()
    }

    /// Une branche du même nom est déjà sur GitHub : la suivre.
    fn follow(&mut self) -> Done<()> {
        let there = format!("{}/{}", self.remote, self.state.branch.as_deref().unwrap_or_default());
        let known = !self.upstream
            && self.state.branch.is_some()
            && git::git_ok(&self.root, &["show-ref", "--verify", "-q", &format!("refs/remotes/{there}")]).is_ok();
        if known {
            git::git_ok(&self.root, &["branch", "-q", &format!("--set-upstream-to={there}")]).map_err(failure)?;
            self.read()?;
        }
        Ok(())
    }

    /// Avance jusqu'à GitHub, ou réunit les deux côtés (`merge`).
    fn advance(&mut self, merge: bool) -> Done<()> {
        let commits = self.state.behind;
        let signature = if merge { git::signature(&self.root) } else { Vec::new() };
        let mut args: Vec<&str> = signature.iter().map(String::as_str).collect();
        // `autoStash` mettrait le travail en cours de côté sans le dire.
        args.extend(["-c", "merge.autoStash=false", "merge"]);
        args.extend(if merge { ["--no-edit", "@{upstream}"] } else { ["--ff-only", "@{upstream}"] });
        let out = git::git(&self.root, &args, &[]).map_err(failure)?;
        if out.status.success() {
            let received = Received { commits, at: now() };
            let mut all = RECEIVED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            all.get_or_insert_default().insert(self.root.clone(), received);
            drop(all);
            return self.read();
        }
        let conflicts: Vec<String> = git::git_ok(&self.root, &["diff", "--name-only", "--diff-filter=U", "-z"])
            .map(|names| names.split('\0').filter(|name| !name.is_empty()).map(str::to_string).collect())
            .unwrap_or_default();
        if self.merging() {
            git::git_ok(&self.root, &["merge", "--abort"]).map_err(failure)?;
        }
        self.read()?;
        if !conflicts.is_empty() {
            (self.state.blocked, self.state.conflicts) = (Some(Blocked::Conflict), conflicts);
            return Ok(());
        }
        // Git a refusé avant de toucher à quoi que ce soit : il nomme les
        // fichiers, un par ligne, après une tabulation.
        let said = String::from_utf8_lossy(&out.stderr).into_owned();
        if said.contains("would be overwritten by merge") || said.contains("would be removed by merge") {
            let files = said.lines().filter_map(|line| line.strip_prefix('\t')).map(|name| name.trim().to_string());
            (self.state.conflicts, self.state.blocked) = (files.collect(), Some(Blocked::Local));
            return Ok(());
        }
        Err(failure(git::refusal(&out)))
    }

    /// Enregistre dans un commit les fichiers montrés, et eux seuls.
    fn record(&mut self, message: &str) -> Done<()> {
        // Un fichier laissé ici peut avoir été indexé avant.
        for left in &self.state.skipped {
            let _ = git::git(&self.root, &["--literal-pathspecs", "reset", "-q", "--", &left.path], &[]);
        }
        // Ce qui est déjà tout entier dans l'index n'est plus à ajouter, et un
        // fichier retiré de l'index n'y répond plus.
        let changed_here = |file: &&GitFile| file.status == "?" || !file.status.ends_with('.');
        let mut list = tempfile::NamedTempFile::new().map_err(|error| Failure::Refused(error.to_string()))?;
        let mut paths = Vec::new();
        for file in self.wanted.iter().filter(changed_here) {
            paths.extend(file.path.as_bytes());
            paths.push(0);
        }
        if !paths.is_empty() {
            list.write_all(&paths).and_then(|()| list.flush()).map_err(|error| Failure::Refused(error.to_string()))?;
            let from = format!("--pathspec-from-file={}", list.path().display());
            git::git_ok(&self.root, &["--literal-pathspecs", "add", "-A", &from, "--pathspec-file-nul"]).map_err(failure)?;
        }
        let same = git::git(&self.root, &["diff", "--cached", "--quiet"], &[]).map_err(failure)?;
        if !same.status.success() {
            let signature = git::signature(&self.root);
            let mut args: Vec<&str> = signature.iter().map(String::as_str).collect();
            args.extend(["commit", "-m", message]);
            git::git_ok(&self.root, &args).map_err(failure)?;
        }
        self.read()
    }

    fn push(&mut self) -> Done<std::process::Output> {
        let branch = self.state.branch.clone().unwrap_or_default();
        // La branche suivie peut porter un autre nom là-bas.
        let there = git::git_ok(&self.root, &["config", "--get", &format!("branch.{branch}.merge")])
            .ok()
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| format!("refs/heads/{branch}"));
        let refspec = format!("HEAD:{there}");
        git::with_remote(&self.root, &["push", "-u", &self.remote, &refspec], true, TRANSFER).map_err(failure)
    }
}

fn with_repo(root: &str, work: impl FnOnce(&mut Repo) -> Done<()>) -> SyncState {
    match Repo::open(root) {
        Ok(None) => SyncState::default(),
        Err(why) => SyncState { error: Some(why.into()), ..Default::default() },
        Ok(Some(mut repo)) => {
            if let Err(why) = work(&mut repo) {
                // L'échec se dit sur l'état tel qu'il est maintenant.
                let _ = repo.read();
                repo.state.error = Some(why.into());
            }
            repo.state
        }
    }
}

fn locked(root: &str, work: impl FnOnce(&mut Repo) -> Done<()>) -> SyncState {
    let turn = turn(&git::confined_root(root).unwrap_or_else(|_| root.into()));
    let _turn = turn.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    with_repo(root, work)
}

/// L'état local, sans réseau.
pub fn look(root: &str) -> SyncState {
    with_repo(root, |_| Ok(()))
}

/// Passe voir ce que GitHub a de neuf, sans rien changer ici.
pub fn check(root: &str) -> SyncState {
    locked(root, |repo| repo.fetch(false))
}

/// Reçoit ce que GitHub a de neuf. Sans geste de l'utilisateur (`asked`),
/// avance seulement ; avec, réunit aussi deux côtés qui ont changé. `busy` :
/// un agent écrit dans ce projet.
pub fn receive(root: &str, asked: bool, busy: bool) -> SyncState {
    locked(root, |repo| {
        repo.fetch(asked)?;
        if repo.state.behind == 0 || repo.state.blocked.is_some() {
            return Ok(());
        }
        let apart = repo.state.ahead > 0;
        if busy {
            repo.state.blocked = Some(Blocked::Working);
        } else if apart && !asked {
            repo.state.blocked = Some(Blocked::Diverged);
        } else {
            return repo.advance(apart);
        }
        Ok(())
    })
}

/// Envoie ce que `look` montre : un commit s'il y a des fichiers changés, puis
/// ce qui attendait déjà.
pub fn send(root: &str, message: &str, busy: bool) -> SyncState {
    locked(root, |repo| {
        if repo.state.blocked.is_some() {
            return Ok(());
        }
        if !repo.wanted.is_empty() {
            let message = message.trim();
            repo.record(if message.is_empty() { "Mise à jour" } else { message })?;
        }
        // Quelqu'un peut envoyer entre notre passage et notre envoi.
        for last in [false, true] {
            repo.fetch(true)?;
            repo.follow()?;
            if repo.state.behind > 0 {
                if busy {
                    repo.state.blocked = Some(Blocked::Working);
                    return Ok(());
                }
                repo.advance(repo.state.ahead > 0)?;
                if repo.state.blocked.is_some() {
                    return Ok(());
                }
            }
            if repo.state.ahead == 0 && !repo.state.unsent {
                return Ok(());
            }
            let out = repo.push()?;
            if out.status.success() {
                repo.read()?;
                repo.state.sent = true;
                return Ok(());
            }
            let said = String::from_utf8_lossy(&out.stderr);
            let overtaken = said.contains("(fetch first)") || said.contains("(non-fast-forward)");
            if last || !overtaken {
                return Err(failure(git::refusal(&out)));
            }
        }
        Ok(())
    })
}
