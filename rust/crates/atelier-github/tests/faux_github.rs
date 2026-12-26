//! Le compte, les dépôts et la copie, contre un faux GitHub local.
#![cfg(debug_assertions)]

use atelier_github::{account, address, auth, clone, repos, Failure, Hosts, RepoName};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

const TOKEN: &str = "gho_essai0123456789";

/// Le compte est commun au processus : un essai à la fois.
fn alone() -> MutexGuard<'static, ()> {
    static TURN: Mutex<()> = Mutex::new(());
    let turn = TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    std::env::set_var("ATELIER_GITHUB_ALONE", "1");
    std::env::set_var("ATELIER_GITHUB_CLIENT_ID", "Iv1.essai");
    account::unlink();
    turn
}

/// Répond à chaque requête (`méthode chemin`, en-têtes, corps) par un statut
/// et du JSON.
fn serve(answer: impl Fn(&str, &str, &str) -> (u16, String) + Send + 'static) -> Hosts {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let (mut request, mut chunk) = (Vec::new(), [0u8; 4096]);
            let (head, body) = loop {
                let read = stream.read(&mut chunk).unwrap_or(0);
                request.extend(&chunk[..read]);
                let text = String::from_utf8_lossy(&request).into_owned();
                if let Some((head, body)) = text.split_once("\r\n\r\n") {
                    let length = head
                        .lines()
                        .find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length:")?.trim().parse().ok())
                        .unwrap_or(0usize);
                    if body.len() >= length {
                        break (head.to_string(), body.to_string());
                    }
                }
                if read == 0 {
                    break (text, String::new());
                }
            };
            let line = head.lines().next().unwrap_or("").rsplit_once(' ').map_or("", |(line, _)| line);
            let (status, json) = answer(line, &head, &body);
            let _ = write!(
                stream,
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
                json.len()
            );
        }
    });
    Hosts { web: base.clone(), api: base }
}

const USER: &str = r#"{"login":"moi","id":42,"name":"Moi Même"}"#;

/// Accepte le code à la troisième demande.
fn linked() -> Hosts {
    let asked = AtomicUsize::new(0);
    let code = Mutex::new(String::new());
    let hosts = serve(move |line, head, body| match line {
        "POST /login/device/code" => {
            assert!(body.contains("client_id=Iv1.essai") && body.contains("scope=repo"), "{body}");
            let host = head.lines().find_map(|line| line.strip_prefix("Host: ")).unwrap();
            *code.lock().unwrap() = "device-1".into();
            (200, format!(r#"{{"device_code":"device-1","user_code":"WDJB-MJHT","verification_uri":"http://{host}/login/device","expires_in":900,"interval":0}}"#))
        }
        "POST /login/oauth/access_token" => {
            assert!(body.contains("device_code=device-1"), "{body}");
            match asked.fetch_add(1, Ordering::SeqCst) {
                0 => (200, r#"{"error":"authorization_pending"}"#.into()),
                1 => (200, r#"{"error":"slow_down","interval":0}"#.into()),
                _ => (200, format!(r#"{{"access_token":"{TOKEN}","token_type":"bearer","scope":"repo"}}"#)),
            }
        }
        "GET /user" => {
            assert!(head.contains(&format!("Bearer {TOKEN}")), "{head}");
            (200, USER.into())
        }
        line if line.starts_with("GET /user/repos?") => {
            assert!(line.contains("sort=pushed") && line.contains("per_page=100"), "{line}");
            let page = if line.ends_with("&page=1") { 100 } else { 2 };
            let repos: Vec<String> = (0..page)
                .map(|n| format!(r#"{{"name":"depot{n}","owner":{{"login":"moi"}},"private":true,"archived":false,"pushed_at":"2026-12-24T10:00:00Z","size":2048}}"#))
                .collect();
            (200, format!("[{}]", repos.join(",")))
        }
        _ => (404, r#"{"message":"Not Found"}"#.into()),
    });
    let (code, pending) = account::ask_code(&hosts).unwrap();
    assert_eq!(code.user_code, "WDJB-MJHT");
    let linked = account::wait(&hosts, pending, &AtomicBool::new(false)).unwrap();
    assert_eq!((linked.login.as_str(), linked.id, linked.name.as_str()), ("moi", 42, "Moi Même"));
    assert!(!linked.kept, "sans trousseau, le jeton ne reste qu'en mémoire");
    hosts
}

#[test]
fn a_code_typed_on_github_links_the_account_and_lists_its_repositories() {
    let _turn = alone();
    let hosts = linked();
    assert_eq!(account::current(&hosts, false).unwrap().login, "moi");
    let repos = repos::list(&hosts).unwrap();
    assert_eq!(repos.len(), 102, "la deuxième page est lue");
    assert_eq!((repos[0].size, repos[0].private), (2_097_152, true));
    account::unlink();
    assert_eq!(repos::list(&hosts).unwrap_err(), Failure::Unlinked);
}

#[test]
fn a_refused_an_expired_and_a_cancelled_code_are_told_apart() {
    let _turn = alone();
    for (error, expected) in [("access_denied", Failure::Denied), ("expired_token", Failure::TimedOut)] {
        let hosts = serve(move |line, head, _| match line {
            "POST /login/device/code" => {
                let host = head.lines().find_map(|line| line.strip_prefix("Host: ")).unwrap();
                (200, format!(r#"{{"device_code":"d","user_code":"A-B","verification_uri":"http://{host}/login/device","interval":0}}"#))
            }
            _ => (200, format!(r#"{{"error":"{error}"}}"#)),
        });
        let (_, pending) = account::ask_code(&hosts).unwrap();
        assert_eq!(account::wait(&hosts, pending, &AtomicBool::new(false)).unwrap_err(), expected);
        let (_, pending) = account::ask_code(&hosts).unwrap();
        assert_eq!(account::wait(&hosts, pending, &AtomicBool::new(true)).unwrap_err(), Failure::Cancelled);
    }
}

#[test]
fn a_page_outside_github_is_never_opened() {
    let _turn = alone();
    let hosts = serve(|_, _, _| {
        (200, r#"{"device_code":"d","user_code":"A-B","verification_uri":"https://github.com.evil.org/login/device"}"#.into())
    });
    assert_eq!(account::ask_code(&hosts).err().map(|failure| failure.code()), Some("refused"));
}

#[test]
fn a_token_removed_on_github_unlinks_the_account() {
    let _turn = alone();
    linked();
    let gone = serve(|_, _, _| (401, r#"{"message":"Bad credentials"}"#.into()));
    assert_eq!(repos::list(&gone).unwrap_err(), Failure::Expired);
    assert_eq!(repos::list(&gone).unwrap_err(), Failure::Unlinked);
}

/// Un GitHub dont les jetons expirent : `gho_essai-0`, puis `-1` après le
/// premier renouvellement. Un jeton ou un renouvellement déjà échangé ne vaut
/// plus rien.
struct Expiring {
    hosts: Hosts,
    /// Combien de renouvellements ont réussi.
    renewed: Arc<AtomicUsize>,
    /// Ce que GitHub répond à la place d'un renouvellement.
    refuses: Arc<Mutex<Option<(u16, &'static str)>>>,
}

/// `first` : durée du premier jeton, en secondes ; les suivants tiennent huit
/// heures.
fn expiring(first: u64) -> Expiring {
    let renewed = Arc::new(AtomicUsize::new(0));
    let refuses = Arc::new(Mutex::new(None::<(u16, &str)>));
    let (count, refusal) = (renewed.clone(), refuses.clone());
    let grant = |n: usize, lasts: u64| {
        format!(r#"{{"access_token":"gho_essai-{n}","expires_in":{lasts},"refresh_token":"ghr_essai-{n}","refresh_token_expires_in":15897600,"token_type":"bearer","scope":"repo"}}"#)
    };
    let hosts = serve(move |line, head, body| {
        let now = count.load(Ordering::SeqCst);
        match line {
            "POST /login/device/code" => {
                let host = head.lines().find_map(|line| line.strip_prefix("Host: ")).unwrap();
                (200, format!(r#"{{"device_code":"d","user_code":"A-B","verification_uri":"http://{host}/login/device","interval":0}}"#))
            }
            "POST /login/oauth/access_token" if body.contains("device_code=d") => (200, grant(0, first)),
            "POST /login/oauth/access_token" => {
                assert!(body.contains("client_id=Iv1.essai") && body.contains("grant_type=refresh_token"), "{body}");
                assert!(!body.contains("secret") && !body.contains("scope"), "{body}");
                if let Some((status, json)) = *refusal.lock().unwrap() {
                    return (status, json.into());
                }
                if !body.ends_with(&format!("refresh_token=ghr_essai-{now}")) {
                    return (200, r#"{"error":"bad_refresh_token"}"#.into());
                }
                count.store(now + 1, Ordering::SeqCst);
                (200, grant(now + 1, 28800))
            }
            _ if !head.contains(&format!("Bearer gho_essai-{now}\r\n")) => (401, r#"{"message":"Bad credentials"}"#.into()),
            "GET /user" => (200, USER.into()),
            _ => (200, "[]".into()),
        }
    });
    let (_, pending) = account::ask_code(&hosts).unwrap();
    account::wait(&hosts, pending, &AtomicBool::new(false)).unwrap();
    Expiring { hosts, renewed, refuses }
}

/// Le jeton que Git recevrait pour un dépôt de GitHub.
fn for_git(hosts: &Hosts) -> Option<String> {
    let auth = auth::attempts(hosts, "https://github.com/moi/glacier.git", false).swap_remove(0);
    auth.env.into_iter().find(|(key, _)| *key == "ATELIER_GITHUB_TOKEN").map(|(_, token)| token)
}

#[test]
fn a_token_near_its_end_is_renewed_once_for_everyone() {
    let _turn = alone();
    let github = expiring(300);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| assert_eq!(repos::list(&github.hosts).unwrap().len(), 0));
            scope.spawn(|| assert_eq!(for_git(&github.hosts).as_deref(), Some("gho_essai-1")));
        }
    });
    assert_eq!(github.renewed.load(Ordering::SeqCst), 1);
    assert_eq!(account::current(&github.hosts, false).unwrap().login, "moi");
}

#[test]
fn a_token_that_still_lasts_is_left_alone() {
    let _turn = alone();
    let github = expiring(28800);
    repos::list(&github.hosts).unwrap();
    assert_eq!(for_git(&github.hosts).as_deref(), Some("gho_essai-0"));
    assert_eq!(github.renewed.load(Ordering::SeqCst), 0);
}

#[test]
fn an_unreachable_github_never_unlinks_the_account() {
    let _turn = alone();
    for (lasts, listed) in [(300, Ok(0)), (0, Err(Failure::Offline))] {
        let github = expiring(lasts);
        *github.refuses.lock().unwrap() = Some((503, "{}"));
        assert_eq!(repos::list(&github.hosts).map(|repos| repos.len()), listed, "{lasts} s");
        *github.refuses.lock().unwrap() = None;
        assert_eq!(repos::list(&github.hosts).map(|repos| repos.len()), Ok(0));
        assert_eq!(for_git(&github.hosts).as_deref(), Some("gho_essai-1"));
    }
}

#[test]
fn an_account_that_cannot_be_renewed_is_to_link_again() {
    let _turn = alone();
    let github = expiring(300);
    *github.refuses.lock().unwrap() = Some((200, r#"{"error":"bad_refresh_token"}"#));
    assert_eq!(repos::list(&github.hosts).unwrap_err(), Failure::Expired);
    assert_eq!(account::known(), None);
    assert_eq!(for_git(&github.hosts), None);
}

#[test]
fn a_token_refused_before_its_end_is_renewed_and_git_tries_again() {
    let _turn = alone();
    let github = expiring(28800);
    let gone = |tokens: usize| github.renewed.store(tokens, Ordering::SeqCst);
    // GitHub a éteint `-0` sans nous le dire ; `ghr_essai-0` ne vaut plus.
    let refused = auth::attempts(&github.hosts, "https://github.com/moi/glacier.git", false).swap_remove(0);
    assert!(auth::refreshed(&github.hosts, &refused, false).is_none(), "le jeton vaut toujours : c'est le dépôt qui est fermé");
    *github.refuses.lock().unwrap() =
        Some((200, r#"{"access_token":"gho_essai-7","expires_in":28800,"refresh_token":"ghr_essai-7"}"#));
    gone(7);
    let again = auth::refreshed(&github.hosts, &refused, false).unwrap();
    assert!(again.env.iter().any(|(_, value)| value == "gho_essai-7"));
    // Retiré sur GitHub pour de bon : le compte ne se dit plus relié.
    *github.refuses.lock().unwrap() = Some((200, r#"{"error":"bad_refresh_token"}"#));
    gone(8);
    assert!(auth::refreshed(&github.hosts, &again, false).is_none());
    assert_eq!(account::known(), None);
    assert!(auth::refreshed(&github.hosts, &auth::GitAuth::default(), false).is_none(), "sans jeton, rien à renouveler");
}

fn git(root: &Path, args: &[&str]) {
    let out = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["-c", "user.name=Essai", "-c", "user.email=essai@example.org", "-c", "init.defaultBranch=main"])
        .args(args)
        .output()
        .unwrap();
    assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// `moi/glacier` sur un faux GitHub qui est un dossier.
fn remote(dir: &Path) -> Hosts {
    let seed = dir.join("seed");
    std::fs::create_dir_all(&seed).unwrap();
    git(&seed, &["init", "-q"]);
    std::fs::write(seed.join("été.txt"), "neige").unwrap();
    git(&seed, &["add", "-A"]);
    git(&seed, &["commit", "-qm", "un"]);
    let bare = dir.join("github/moi");
    std::fs::create_dir_all(&bare).unwrap();
    git(&bare, &["clone", "-q", "--bare", seed.to_str().unwrap(), "glacier.git"]);
    Hosts { web: format!("file://{}", dir.join("github").display()), api: String::new() }
}

fn names(folder: &Path) -> Vec<String> {
    let mut names: Vec<String> =
        std::fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

#[test]
fn a_repository_is_copied_once_and_never_over_another_project() {
    let _turn = alone();
    let dir = tempfile::tempdir().unwrap();
    let hosts = remote(dir.path());
    std::env::set_var("ATELIER_GITHUB_WEB", &hosts.web);
    std::env::set_var("ATELIER_GITHUB_API", "");
    let folder = dir.path().join("Documents/Atelier");
    let repo = RepoName { owner: "moi".into(), name: "glacier".into() };
    std::fs::create_dir_all(folder.join("glacier")).unwrap();
    std::fs::write(folder.join("glacier/a-moi.txt"), "autre projet").unwrap();

    let mut seen = Vec::new();
    let copied = clone::clone(&hosts, &repo, &folder, &AtomicBool::new(false), &mut |progress| seen.push(progress.percent)).unwrap();
    assert_eq!(copied, clone::Cloned { root: folder.join("glacier-2"), existing: false });
    assert_eq!(std::fs::read_to_string(copied.root.join("été.txt")).unwrap(), "neige");
    assert!(seen.windows(2).all(|pair| pair[0] <= pair[1]), "{seen:?}");

    let again = clone::clone(&hosts, &repo, &folder, &AtomicBool::new(false), &mut |_| {}).unwrap();
    assert_eq!(again, clone::Cloned { root: folder.join("glacier-2"), existing: true });
    assert_eq!(names(&folder), ["glacier", "glacier-2"], "rien d'autre ne reste");
    assert!(address::of_remote(&format!("{}/moi/glacier.git", hosts.web)).unwrap().same(&repo));
    std::env::remove_var("ATELIER_GITHUB_WEB");
}

#[test]
fn a_cancelled_or_impossible_copy_leaves_nothing_behind() {
    let _turn = alone();
    let dir = tempfile::tempdir().unwrap();
    let hosts = remote(dir.path());
    let folder = dir.path().join("Atelier");
    let glacier = RepoName { owner: "moi".into(), name: "glacier".into() };
    let cancelled = Arc::new(AtomicBool::new(true));
    assert_eq!(clone::clone(&hosts, &glacier, &folder, &cancelled, &mut |_| {}).unwrap_err(), Failure::Cancelled);
    let absent = RepoName { owner: "moi".into(), name: "absent".into() };
    assert!(clone::clone(&hosts, &absent, &folder, &AtomicBool::new(false), &mut |_| {}).is_err());
    assert_eq!(names(&folder), Vec::<String>::new());
    let relative = clone::clone(&hosts, &glacier, Path::new("ici"), &AtomicBool::new(false), &mut |_| {});
    assert_eq!(relative.unwrap_err().code(), "folder");
}
