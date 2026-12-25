//! Les dépôts du compte relié, et ceux que cet ordinateur a déjà.

use crate::{account, address, Failure, Hosts, RepoName};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

/// Mille dépôts, du plus récemment modifié au plus ancien.
const PAGES: usize = 10;
const PER_PAGE: usize = 100;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    pub owner: String,
    pub name: String,
    pub private: bool,
    pub archived: bool,
    pub pushed_at: Option<String>,
    /// Taille annoncée par GitHub, en octets.
    pub size: u64,
}

pub fn list(hosts: &Hosts) -> Result<Vec<Repo>, Failure> {
    let mut repos = Vec::new();
    let token = account::token(true).ok_or(Failure::Unlinked)?;
    for page in 1..=PAGES {
        let found = account::get(hosts, &token, "/user/repos", &[
            ("affiliation", "owner,collaborator,organization_member"),
            ("sort", "pushed"),
            ("per_page", &PER_PAGE.to_string()),
            ("page", &page.to_string()),
        ])?;
        let Some(found) = found.as_array() else {
            return Err(Failure::Refused("réponse de GitHub illisible".into()));
        };
        repos.extend(found.iter().filter_map(|repo| {
            Some(Repo {
                owner: repo["owner"]["login"].as_str()?.to_string(),
                name: repo["name"].as_str()?.to_string(),
                private: repo["private"].as_bool().unwrap_or(false),
                archived: repo["archived"].as_bool().unwrap_or(false),
                pushed_at: repo["pushed_at"].as_str().map(str::to_string),
                size: repo["size"].as_u64().unwrap_or(0) * 1024,
            })
        }));
        if found.len() < PER_PAGE {
            break;
        }
    }
    Ok(repos)
}

/// Le dépôt GitHub dont ce dossier est une copie, d'après `origin` ou, à
/// défaut, son premier dépôt distant.
pub fn origin_of(root: &Path) -> Option<RepoName> {
    if !root.join(".git").exists() {
        return None;
    }
    let out = crate::tool::output(
        Command::new("git").arg("-C").arg(root).args(["config", "--get-regexp", r"^remote\..*\.url$"]),
        Duration::from_secs(5),
    )?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    let remotes: Vec<(&str, &str)> = text.lines().filter_map(|line| line.split_once(' ')).collect();
    let url = remotes.iter().find(|(key, _)| *key == "remote.origin.url").or_else(|| remotes.first())?.1;
    address::of_remote(url)
}

/// `propriétaire/nom` (en minuscules) → dossier, pour les projets connus
/// d'Atelier et les dossiers déjà copiés dans `folder`.
pub fn on_this_computer(roots: &[PathBuf], folder: &Path) -> BTreeMap<String, String> {
    let copied = std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path());
    let mut found = BTreeMap::new();
    for root in roots.iter().cloned().chain(copied.filter(|path| path.is_dir()).take(200)) {
        if let Some(repo) = origin_of(&root) {
            found.entry(repo.full().to_ascii_lowercase()).or_insert_with(|| root.to_string_lossy().into_owned());
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(root: &Path, args: &[&str]) {
        assert!(Command::new("git").arg("-C").arg(root).args(args).output().unwrap().status.success());
    }

    #[test]
    fn a_copy_is_recognized_by_its_remote_not_by_its_folder_name() {
        let dir = tempfile::tempdir().unwrap();
        let (known, folder) = (dir.path().join("these"), dir.path().join("Atelier"));
        for (root, url) in [(known.clone(), "git@github.com:Moi/Chapitre1.git"), (folder.join("autre-nom"), "https://github.com/moi/glacier")] {
            std::fs::create_dir_all(&root).unwrap();
            git(&root, &["init", "-q"]);
            git(&root, &["remote", "add", "origin", url]);
        }
        std::fs::create_dir_all(folder.join("sans-git")).unwrap();
        let found = on_this_computer(&[known.clone(), dir.path().join("absent")], &folder);
        assert_eq!(found.len(), 2, "{found:?}");
        assert_eq!(found["moi/chapitre1"], known.to_string_lossy());
        assert_eq!(found["moi/glacier"], folder.join("autre-nom").to_string_lossy());
    }
}
