//! Lire l'adresse d'un dépôt GitHub, quelle que soit la façon dont on la copie.

use crate::Hosts;
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RepoName {
    pub owner: String,
    pub name: String,
}

impl RepoName {
    pub fn full(&self) -> String {
        format!("{}/{}", self.owner, self.name)
    }

    /// GitHub ne distingue pas les majuscules.
    pub fn same(&self, other: &Self) -> bool {
        self.owner.eq_ignore_ascii_case(&other.owner) && self.name.eq_ignore_ascii_case(&other.name)
    }
}

const HOST: &str = "github.com";

/// `https://github.com/o/r`, la page d'un fichier de ce dépôt,
/// `git@github.com:o/r.git`, `github.com/o/r`, ou simplement `o/r`.
pub fn parse(text: &str) -> Option<RepoName> {
    let text = text.trim().trim_matches(['<', '>', '"']);
    let path = match text.split_once("://") {
        Some((scheme, rest)) => {
            if !matches!(scheme, "https" | "http" | "ssh" | "git") {
                return None;
            }
            let (authority, path) = rest.split_once('/')?;
            on_host(authority).then_some(path)?
        }
        None => match text.split_once(':') {
            // git@github.com:o/r.git
            Some((authority, path)) if authority.contains('@') => on_host(authority).then_some(path)?,
            Some(_) => return None,
            None => {
                let bare = text.strip_prefix("www.").unwrap_or(text);
                match bare.strip_prefix(HOST).and_then(|rest| rest.strip_prefix('/')) {
                    Some(path) => path,
                    // « o/r » seul : un chemin du disque n'en est pas un
                    None if bare.matches('/').count() == 1 => bare,
                    None => return None,
                }
            }
        },
    };
    from_path(path)
}

/// Le dépôt GitHub que désigne l'adresse d'un dépôt distant.
pub fn of_remote(url: &str) -> Option<RepoName> {
    match url.strip_prefix(&format!("{}/", Hosts::current().web)) {
        Some(path) => from_path(path),
        // `o/r` serait ici un chemin du disque.
        None => (url.contains("://") || url.contains('@')).then(|| parse(url)).flatten(),
    }
}

fn from_path(path: &str) -> Option<RepoName> {
    let path = path.split(['?', '#']).next().unwrap_or("");
    let mut parts = path.split('/').filter(|part| !part.is_empty());
    let (owner, name) = (parts.next()?, parts.next()?);
    let name = name.strip_suffix(".git").unwrap_or(name);
    let owner_ok = owner.len() <= 39 && !owner.starts_with('-') && owner.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    let name_ok = (1..=100).contains(&name.len())
        && !matches!(name, "." | "..")
        && !name.starts_with('-')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    (owner_ok && name_ok).then(|| RepoName { owner: owner.into(), name: name.into() })
}

fn on_host(authority: &str) -> bool {
    let bare = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
    // ssh://git@ssh.github.com:443/o/r
    let bare = bare.split(':').next().unwrap_or("");
    let bare = bare.strip_prefix("www.").or_else(|| bare.strip_prefix("ssh.")).unwrap_or(bare);
    bare.eq_ignore_ascii_case(HOST)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_way_to_copy_an_address_names_the_same_repository() {
        for text in [
            "https://github.com/tofunori/atelier-studio",
            "https://github.com/tofunori/atelier-studio.git",
            "https://www.github.com/tofunori/atelier-studio/tree/main/docs?x=1#lisez-moi",
            "http://github.com/tofunori/atelier-studio/",
            "github.com/tofunori/atelier-studio",
            "git@github.com:tofunori/atelier-studio.git",
            "ssh://git@github.com/tofunori/atelier-studio.git",
            "ssh://git@ssh.github.com:443/tofunori/atelier-studio.git",
            "https://moi:secret@github.com/tofunori/atelier-studio",
            "  tofunori/atelier-studio\n",
        ] {
            assert_eq!(parse(text).map(|repo| repo.full()).as_deref(), Some("tofunori/atelier-studio"), "{text}");
        }
        assert!(parse("Tofunori/Atelier-Studio").unwrap().same(&parse("tofunori/atelier-studio").unwrap()));
    }

    #[test]
    fn anything_else_is_not_a_repository() {
        for text in [
            "", "atelier", "https://github.com/tofunori", "https://gitlab.com/a/b", "https://github.com.evil.org/a/b",
            "git@gitlab.com:a/b.git", "file:///tmp/a/b", "/home/a/b c", "a/..", "-o/b", "a/-b", "--upload-pack=x/y z", "C:\\a\\b",
        ] {
            assert_eq!(parse(text), None, "{text}");
        }
    }
}
