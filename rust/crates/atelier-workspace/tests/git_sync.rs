//! Recevoir et envoyer, contre un GitHub qui est un dossier.
#![cfg(debug_assertions)]

use atelier_workspace::git_sync::{check, look, receive, send, Blocked, SkipReason, SyncState};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

/// Le faux GitHub, commun à tous les essais : un dépôt par essai.
fn github() -> &'static Path {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        let dir = tempfile::tempdir().unwrap().keep();
        std::env::set_var("ATELIER_GITHUB_ALONE", "1");
        std::env::set_var("ATELIER_GITHUB_WEB", format!("file://{}", dir.display()));
        std::env::set_var("ATELIER_GITHUB_API", "http://127.0.0.1:9");
        // Ni la configuration ni les crochets de qui lance l'essai.
        std::env::set_var("GIT_CONFIG_GLOBAL", dir.join("gitconfig"));
        std::env::set_var("GIT_CONFIG_NOSYSTEM", "1");
        std::fs::write(dir.join("gitconfig"), "[init]\n\tdefaultBranch = main\n").unwrap();
        dir
    })
}

fn git(root: &Path, args: &[&str]) -> String {
    let out = Command::new("git").arg("-C").arg(root).args(args).output().unwrap();
    assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn write(root: &Path, name: &str, text: &str) {
    let path = root.join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn read(root: &Path, name: &str) -> String {
    std::fs::read_to_string(root.join(name)).unwrap()
}

struct Pair {
    dir: tempfile::TempDir,
    name: &'static str,
}

impl Pair {
    /// Un dépôt avec un premier commit, copié ici et chez une autre personne.
    fn new(name: &'static str) -> Self {
        let bare = github().join("moi");
        std::fs::create_dir_all(&bare).unwrap();
        git(&bare, &["init", "-q", "--bare", &format!("{name}.git")]);
        let pair = Self { dir: tempfile::tempdir().unwrap(), name };
        pair.copy("autre");
        write(&pair.other(), "texte.tex", "un\ndeux\ntrois\n");
        write(&pair.other(), "vieux.txt", "vieux");
        pair.other_sends("premier");
        pair.copy("ici");
        pair
    }

    fn copy(&self, name: &str) {
        let url = format!("file://{}/moi/{}.git", github().display(), self.name);
        git(self.dir.path(), &["clone", "-q", &url, name]);
        git(&self.dir.path().join(name), &["config", "user.name", name]);
        git(&self.dir.path().join(name), &["config", "user.email", &format!("{name}@example.org")]);
    }

    fn here(&self) -> PathBuf {
        self.dir.path().join("ici")
    }

    fn root(&self) -> String {
        self.here().to_string_lossy().into_owned()
    }

    fn other(&self) -> PathBuf {
        self.dir.path().join("autre")
    }

    fn other_sends(&self, message: &str) {
        git(&self.other(), &["add", "-A"]);
        git(&self.other(), &["commit", "-qm", message]);
        git(&self.other(), &["push", "-q", "-u", "origin", "HEAD"]);
    }

    fn other_receives(&self) {
        git(&self.other(), &["pull", "-q"]);
    }
}

fn names(state: &SyncState) -> Vec<&str> {
    state.files.iter().map(|file| file.path.as_str()).collect()
}

fn quiet(state: &SyncState) {
    assert_eq!(state.error, None);
    assert_eq!(state.blocked, None);
}

#[test]
fn a_project_from_elsewhere_is_left_alone() {
    github();
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_string_lossy().into_owned();
    assert_eq!(look(&root).github, None);
    git(dir.path(), &["init", "-q"]);
    assert_eq!(look(&root).github, None, "aucun dépôt distant");
    git(dir.path(), &["remote", "add", "origin", "https://gitlab.com/a/b.git"]);
    assert_eq!(receive(&root, false, false).github, None);
}

#[test]
fn opening_receives_and_keeps_unfinished_work() {
    let pair = Pair::new("ouvrir");
    write(&pair.other(), "neuf/figure.txt", "figure");
    pair.other_sends("figure");
    write(&pair.here(), "texte.tex", "un\ndeux\ntrois\nquatre, en cours\n");

    let seen = check(&pair.root());
    quiet(&seen);
    assert_eq!((seen.behind, seen.received), (1, None));
    assert!(!pair.here().join("neuf").exists(), "voir ne change rien");

    let state = receive(&pair.root(), false, false);
    quiet(&state);
    assert_eq!((state.github.as_deref(), state.branch.as_deref()), (Some("moi/ouvrir"), Some("main")));
    assert_eq!((state.ahead, state.behind, state.received.map(|got| got.commits)), (0, 0, Some(1)));
    assert_eq!(read(&pair.here(), "neuf/figure.txt"), "figure");
    assert_eq!(read(&pair.here(), "texte.tex"), "un\ndeux\ntrois\nquatre, en cours\n");
    assert_eq!(names(&state), ["texte.tex"]);
}

#[test]
fn opening_never_writes_over_a_file_changed_here() {
    let pair = Pair::new("ecraser");
    write(&pair.other(), "texte.tex", "un, de l'autre\ndeux\ntrois\n");
    write(&pair.other(), "été.txt", "de l'autre");
    pair.other_sends("deux fichiers");
    write(&pair.here(), "texte.tex", "un\ndeux\ntrois, d'ici\n");
    write(&pair.here(), "été.txt", "d'ici, jamais enregistré");

    for asked in [false, true] {
        let mut state = receive(&pair.root(), asked, false);
        assert_eq!((state.blocked, state.behind), (Some(Blocked::Local), 1));
        state.conflicts.sort();
        assert!(state.conflicts.contains(&"texte.tex".to_string()), "{:?}", state.conflicts);
        assert_eq!(read(&pair.here(), "texte.tex"), "un\ndeux\ntrois, d'ici\n");
        assert_eq!(read(&pair.here(), "été.txt"), "d'ici, jamais enregistré");
    }
    assert_eq!(git(&pair.here(), &["stash", "list"]), "", "rien n'est mis de côté en silence");
}

#[test]
fn autostash_in_the_settings_changes_nothing() {
    let pair = Pair::new("autostash");
    git(&pair.here(), &["config", "merge.autoStash", "true"]);
    write(&pair.other(), "texte.tex", "autre\n");
    pair.other_sends("autre");
    write(&pair.here(), "texte.tex", "ici\n");
    assert_eq!(receive(&pair.root(), false, false).blocked, Some(Blocked::Local));
    assert_eq!(read(&pair.here(), "texte.tex"), "ici\n");
}

#[test]
fn two_sides_are_joined_only_when_asked() {
    let pair = Pair::new("deux-cotes");
    write(&pair.other(), "autre.txt", "autre");
    pair.other_sends("autre");
    write(&pair.here(), "ici.txt", "ici");
    git(&pair.here(), &["add", "-A"]);
    git(&pair.here(), &["commit", "-qm", "ici"]);

    let state = receive(&pair.root(), false, false);
    assert_eq!((state.blocked, state.ahead, state.behind), (Some(Blocked::Diverged), 1, 1));
    assert!(!pair.here().join("autre.txt").exists());

    let state = receive(&pair.root(), true, true);
    assert_eq!(state.blocked, Some(Blocked::Working), "un agent écrit : on attend");

    let state = receive(&pair.root(), true, false);
    quiet(&state);
    assert_eq!((state.ahead, state.behind), (2, 0));
    assert_eq!(read(&pair.here(), "autre.txt"), "autre");
}

#[test]
fn sending_records_every_kind_of_change_and_reaches_github() {
    let pair = Pair::new("envoyer");
    write(&pair.here(), "texte.tex", "un\ndeux\ntrois\nquatre\n");
    write(&pair.here(), "dossier/été [1].txt", "nom difficile");
    write(&pair.here(), "figures_index.html", "la galerie d'Atelier");
    git(&pair.here(), &["rm", "-q", "vieux.txt"]);
    let state = look(&pair.root());
    let mut seen = names(&state);
    seen.sort();
    assert_eq!(seen, ["dossier/été [1].txt", "texte.tex", "vieux.txt"]);
    assert_eq!(state.total, 3);

    let state = send(&pair.root(), "  Discussion resserrée  ", false);
    quiet(&state);
    assert!(state.sent);
    assert_eq!((state.total, state.ahead, state.behind), (0, 0, 0));
    assert_eq!(git(&pair.here(), &["log", "-1", "--format=%s|%an"]), "Discussion resserrée|ici");
    pair.other_receives();
    assert_eq!(read(&pair.other(), "dossier/été [1].txt"), "nom difficile");
    assert!(!pair.other().join("vieux.txt").exists());
    assert!(!pair.other().join("figures_index.html").exists());

    let state = send(&pair.root(), "", false);
    quiet(&state);
    assert!(!state.sent, "rien à envoyer");
}

#[test]
fn sending_joins_what_github_has_first() {
    let pair = Pair::new("reunir");
    write(&pair.other(), "texte.tex", "un, de l'autre\ndeux\ntrois\n");
    pair.other_sends("première ligne");
    write(&pair.here(), "texte.tex", "un\ndeux\ntrois, d'ici\n");
    let state = send(&pair.root(), "dernière ligne", false);
    quiet(&state);
    assert!(state.sent);
    assert_eq!(read(&pair.here(), "texte.tex"), "un, de l'autre\ndeux\ntrois, d'ici\n");
    pair.other_receives();
    assert_eq!(read(&pair.other(), "texte.tex"), "un, de l'autre\ndeux\ntrois, d'ici\n");
}

#[test]
fn a_conflict_names_the_files_and_loses_nothing() {
    let pair = Pair::new("conflit");
    write(&pair.other(), "texte.tex", "un\nde l'autre\ntrois\n");
    write(&pair.other(), "autre.txt", "autre");
    pair.other_sends("autre");
    write(&pair.here(), "texte.tex", "un\nd'ici\ntrois\n");
    let state = send(&pair.root(), "ici", false);
    assert_eq!((state.blocked, state.sent), (Some(Blocked::Conflict), false));
    assert_eq!(state.conflicts, ["texte.tex"]);
    assert_eq!((state.ahead, state.behind), (1, 1), "le travail d'ici est enregistré, pas envoyé");
    assert_eq!(read(&pair.here(), "texte.tex"), "un\nd'ici\ntrois\n", "aucune marque de conflit");
    assert!(!pair.here().join("autre.txt").exists());
    assert_eq!(look(&pair.root()).blocked, None, "le dépôt n'est pas resté au milieu d'une fusion");
}

#[test]
fn an_agent_at_work_postpones_the_join_not_the_record() {
    let pair = Pair::new("agent");
    write(&pair.here(), "ici.txt", "ici");
    let state = send(&pair.root(), "seul", true);
    quiet(&state);
    assert!(state.sent, "sans rien à réunir, l'envoi part");
    pair.other_receives();
    write(&pair.other(), "autre.txt", "autre");
    pair.other_sends("autre");
    write(&pair.here(), "encore.txt", "encore");
    let state = send(&pair.root(), "encore", true);
    assert_eq!((state.blocked, state.sent, state.ahead), (Some(Blocked::Working), false, 1));
}

#[test]
fn what_github_refuses_stays_here_and_is_named() {
    let pair = Pair::new("lourd");
    let heavy = std::fs::File::create(pair.here().join("modele.nc")).unwrap();
    heavy.set_len(100 * 1024 * 1024 + 1).unwrap();
    git(&pair.here(), &["init", "-q", "outil"]);
    write(&pair.here(), "outil/a.txt", "a");
    write(&pair.here(), "note.md", "note");
    // Indexé avant : il ne doit pas partir non plus.
    git(&pair.here(), &["add", "modele.nc"]);
    let state = send(&pair.root(), "note", false);
    quiet(&state);
    assert!(state.sent);
    let left: Vec<_> = state.skipped.iter().map(|left| (left.path.as_str(), left.reason)).collect();
    assert_eq!(left, [("modele.nc", SkipReason::Large), ("outil/", SkipReason::Repo)]);
    assert_eq!(git(&pair.here(), &["show", "--name-only", "--format=", "HEAD"]), "note.md");
    assert!(pair.here().join("modele.nc").exists());
}

#[test]
fn a_new_branch_and_an_empty_repository_are_created_there() {
    let pair = Pair::new("branche");
    git(&pair.here(), &["switch", "-qc", "essai"]);
    let state = look(&pair.root());
    assert_eq!((state.unsent, state.ahead), (true, 0));
    write(&pair.here(), "essai.txt", "essai");
    let state = send(&pair.root(), "essai", false);
    quiet(&state);
    assert_eq!((state.sent, state.unsent), (true, false));
    assert_eq!(git(&pair.other(), &["ls-remote", "--heads", "origin", "essai"]).lines().count(), 1);

    git(&github().join("moi"), &["init", "-q", "--bare", "vide.git"]);
    let empty = Pair { dir: tempfile::tempdir().unwrap(), name: "vide" };
    empty.copy("ici");
    write(&empty.here(), "un.txt", "un");
    let state = receive(&empty.root(), false, false);
    quiet(&state);
    let state = send(&empty.root(), "un", false);
    quiet(&state);
    assert!(state.sent);
}

#[test]
fn a_branch_known_there_is_followed_instead_of_refused() {
    let pair = Pair::new("suivre");
    git(&pair.here(), &["branch", "-q", "--unset-upstream"]);
    write(&pair.other(), "autre.txt", "autre");
    pair.other_sends("autre");
    write(&pair.here(), "ici.txt", "ici");
    let state = send(&pair.root(), "ici", false);
    quiet(&state);
    assert!(state.sent);
    assert_eq!(read(&pair.here(), "autre.txt"), "autre");
}

#[test]
fn an_unfinished_merge_or_no_branch_blocks_both_ways() {
    let pair = Pair::new("fusion");
    git(&pair.here(), &["switch", "-qc", "essai"]);
    write(&pair.here(), "texte.tex", "essai\n");
    git(&pair.here(), &["commit", "-qam", "essai"]);
    git(&pair.here(), &["switch", "-q", "main"]);
    write(&pair.here(), "texte.tex", "main\n");
    git(&pair.here(), &["commit", "-qam", "main"]);
    let _ = Command::new("git").arg("-C").arg(pair.here()).args(["merge", "-q", "essai"]).output().unwrap();
    for state in [look(&pair.root()), send(&pair.root(), "x", false), receive(&pair.root(), true, false)] {
        assert_eq!((state.blocked, state.sent), (Some(Blocked::Merging), false));
    }
    git(&pair.here(), &["merge", "--abort"]);
    git(&pair.here(), &["switch", "-q", "--detach"]);
    let state = send(&pair.root(), "x", false);
    assert_eq!((state.blocked, state.branch), (Some(Blocked::Detached), None));
}

#[test]
fn a_refused_send_says_why_and_keeps_the_commit() {
    let pair = Pair::new("refus");
    let hook = github().join("moi/refus.git/hooks/pre-receive");
    write(hook.parent().unwrap(), "pre-receive", "#!/bin/sh\necho 'error: branche protegee' >&2\nexit 1\n");
    #[cfg(unix)]
    std::fs::set_permissions(&hook, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    write(&pair.here(), "ici.txt", "ici");
    let state = send(&pair.root(), "ici", false);
    let error = state.error.unwrap();
    assert_eq!((error.code, state.sent, state.ahead), ("refused", false, 1));
    assert!(error.detail.contains("branche protegee"), "{}", error.detail);

    std::fs::remove_dir_all(github().join("moi/refus.git")).unwrap();
    let state = receive(&pair.root(), false, false);
    assert!(state.error.is_some());
    assert_eq!(state.ahead, 1, "l'état local reste dit");
}
