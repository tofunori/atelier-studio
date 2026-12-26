//! Copier un dépôt sur l'ordinateur.
//!
//! La copie se fait à côté, dans un dossier caché, puis prend sa place d'un
//! coup : un arrêt en route ne laisse jamais un projet à moitié là.

use crate::{auth, auth::GitAuth, repos, Failure, Hosts, RepoName};
use std::collections::VecDeque;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::time::Duration;

const ASIDE: &str = ".atelier-clone-";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Progress {
    /// Sur toute la copie ; ne recule jamais.
    pub percent: u8,
    /// Octets déjà reçus.
    pub received: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cloned {
    pub root: PathBuf,
    /// Ce dépôt était déjà là : rien n'a été copié.
    pub existing: bool,
}

/// `~/Documents/Atelier`, le même sur les deux systèmes.
pub fn default_folder() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").filter(|home| !home.is_empty())?;
    Some(PathBuf::from(home).join("Documents").join("Atelier"))
}

/// Copie `repo` dans `folder`. Bloquant ; `cancelled` l'arrête et ne laisse
/// rien derrière.
pub fn clone(
    hosts: &Hosts,
    repo: &RepoName,
    folder: &Path,
    cancelled: &AtomicBool,
    on_progress: &mut dyn FnMut(Progress),
) -> Result<Cloned, Failure> {
    if !folder.is_absolute() {
        return Err(Failure::Folder(folder.to_string_lossy().into_owned()));
    }
    std::fs::create_dir_all(folder).map_err(|error| Failure::Folder(error.to_string()))?;
    let root = match place_for(repo, folder) {
        Place::Copied(root) => return Ok(Cloned { root, existing: true }),
        Place::Free(root) => root,
    };
    sweep(folder);
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let aside = Aside(folder.join(format!(
        "{ASIDE}{}-{}-{}",
        repo.name,
        std::process::id(),
        COUNT.fetch_add(1, Ordering::Relaxed)
    )));

    let https = format!("{}/{}.git", hosts.web, repo.full());
    let mut ways: VecDeque<(String, GitAuth)> =
        auth::attempts(hosts, &https, true).into_iter().map(|auth| (https.clone(), auth)).collect();
    if hosts.web == "https://github.com" {
        // Une clé SSH suffit à qui n'a relié aucun compte.
        ways.push_back((format!("git@github.com:{}.git", repo.full()), auth::key_only()));
    }

    let mut refusal = None;
    while let Some((url, auth)) = ways.pop_front() {
        let _ = std::fs::remove_dir_all(&aside.0);
        match run(&url, &auth, &aside.0, cancelled, on_progress) {
            Ok(()) => {
                std::fs::rename(&aside.0, &root).map_err(|error| Failure::Folder(error.to_string()))?;
                return Ok(Cloned { root, existing: false });
            }
            Err(Failure::NoAccess) => {
                refusal.get_or_insert(Failure::NoAccess);
                if let Some(auth) = auth::refreshed(hosts, &auth, true) {
                    ways.push_front((url, auth));
                }
            }
            // Après un refus d'accès, l'échec d'un autre chemin n'apprend rien.
            Err(other) => return Err(if other == Failure::Cancelled { other } else { refusal.unwrap_or(other) }),
        }
    }
    Err(refusal.unwrap_or(Failure::NoAccess))
}

enum Place {
    Free(PathBuf),
    Copied(PathBuf),
}

/// `nom`, ou `nom-2` si un autre projet porte déjà ce nom.
fn place_for(repo: &RepoName, folder: &Path) -> Place {
    let mut number = 1;
    loop {
        let name = if number == 1 { repo.name.clone() } else { format!("{}-{number}", repo.name) };
        let root = folder.join(name);
        let empty = || std::fs::read_dir(&root).is_ok_and(|mut entries| entries.next().is_none());
        // `symlink_metadata` : un lien cassé occupe aussi la place.
        if std::fs::symlink_metadata(&root).is_err() || empty() {
            return Place::Free(root);
        }
        if repos::origin_of(&root).is_some_and(|there| there.same(repo)) {
            return Place::Copied(root);
        }
        number += 1;
    }
}

/// Une copie coupée par l'arrêt de l'app n'a pas pu s'effacer elle-même.
fn sweep(folder: &Path) {
    let old = |path: &Path| {
        let changed = std::fs::metadata(path).and_then(|meta| meta.modified()).ok();
        changed.and_then(|changed| changed.elapsed().ok()).is_some_and(|age| age > Duration::from_secs(24 * 3600))
    };
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with(ASIDE) && old(&entry.path()) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Le dossier d'à côté, effacé quoi qu'il arrive.
struct Aside(PathBuf);
impl Drop for Aside {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn run(
    url: &str,
    auth: &GitAuth,
    target: &Path,
    cancelled: &AtomicBool,
    on_progress: &mut dyn FnMut(Progress),
) -> Result<(), Failure> {
    let mut cmd = Command::new("git");
    cmd.args(&auth.args)
        // Un gros dépôt prend le temps qu'il faut ; une ligne muette, non.
        .args(["-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=120"])
        .args(["clone", "--progress", "--", url])
        .arg(target)
        .envs(auth.env.iter().map(|(key, value)| (key, value)))
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    let mut child = cmd.spawn().map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => Failure::NoGit,
        _ => Failure::Refused(error.to_string()),
    })?;

    let (tx, rx) = channel();
    if let Some(mut stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let mut chunk = [0u8; 4096];
            while let Ok(read @ 1..) = stderr.read(&mut chunk) {
                if tx.send(chunk[..read].to_vec()).is_err() {
                    break;
                }
            }
        });
    }
    let (mut said, mut shown) = (Vec::new(), Progress::default());
    loop {
        if cancelled.load(Ordering::SeqCst) {
            stop(&mut child);
            return Err(Failure::Cancelled);
        }
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(chunk) => {
                said.extend(chunk);
                let next = said
                    .rsplit(|byte| matches!(byte, b'\r' | b'\n'))
                    .skip(1)
                    .take(4)
                    .find_map(|line| read_progress(&String::from_utf8_lossy(line)));
                if let Some(next) = next {
                    let next = Progress { percent: next.percent.max(shown.percent), received: next.received.max(shown.received) };
                    if next != shown {
                        shown = next;
                        on_progress(shown);
                    }
                }
                // Le fil du transfert peut être long : sa fin suffit.
                if said.len() > 256 * 1024 {
                    said.drain(..128 * 1024);
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    match child.wait() {
        Ok(status) if status.success() => Ok(()),
        Ok(_) => Err(Failure::from_git(&String::from_utf8_lossy(&said))),
        Err(error) => Err(Failure::Refused(error.to_string())),
    }
}

/// Git se fait aider d'autres processus : tout le groupe s'arrête.
fn stop(child: &mut Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGTERM);
    }
    std::thread::sleep(Duration::from_millis(200));
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// « Receiving objects:  45% (450/1000), 12.34 MiB | 3.20 MiB/s »
fn read_progress(line: &str) -> Option<Progress> {
    let (phase, rest) = line.trim().split_once(':')?;
    // Part de chaque étape dans l'ensemble : recevoir est de loin la plus longue.
    let (start, span) = match phase {
        "Receiving objects" => (0, 85),
        "Resolving deltas" => (85, 5),
        "Updating files" | "Filtering content" => (90, 10),
        _ => return None,
    };
    let percent: u32 = rest.split_once('%')?.0.trim().parse().ok().filter(|percent| *percent <= 100)?;
    let received = rest.split_once("), ").and_then(|(_, sizes)| bytes(sizes)).unwrap_or(0);
    Some(Progress { percent: (start + percent * span / 100) as u8, received })
}

fn bytes(text: &str) -> Option<u64> {
    let mut words = text.split_whitespace();
    let number: f64 = words.next()?.parse().ok()?;
    let unit = match words.next()?.trim_end_matches(',') {
        "bytes" => 1.0,
        "KiB" => 1024.0,
        "MiB" => 1024.0 * 1024.0,
        "GiB" => 1024.0 * 1024.0 * 1024.0,
        _ => return None,
    };
    Some((number * unit) as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_follows_git() {
        let at = |line| read_progress(line).unwrap();
        assert_eq!(at("Receiving objects:  40% (400/1000), 12.50 MiB | 3.20 MiB/s"), Progress { percent: 34, received: 13_107_200 });
        assert_eq!(at("Receiving objects: 100% (3/3), 512 bytes | 512.00 KiB/s, done."), Progress { percent: 85, received: 512 });
        assert_eq!(at("Resolving deltas:  50% (1/2)").percent, 87);
        assert_eq!(at("Updating files: 100% (900/900), done.").percent, 100);
        for line in ["remote: Counting objects: 100% (3/3), done.", "Cloning into 'x'...", "Receiving objects: beaucoup", ""] {
            assert_eq!(read_progress(line), None, "{line}");
        }
    }
}
