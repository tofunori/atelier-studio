//! GitHub vu d'Atelier (2026-12-25, « Envoyer par un bouton ») : ouvrir un
//! dépôt sans le cloner soi-même, sur Mac comme sur Linux.
//!
//! - `account` : le compte relié. Le jeton vient d'Atelier (code collé sur
//!   GitHub, rangé dans le trousseau du système, renouvelé avant sa fin) ou, à
//!   défaut, de `gh`.
//! - `repos` : les dépôts de ce compte, et ceux déjà sur l'ordinateur.
//! - `clone` : la copie d'un dépôt, avec son avancement.
//! - `auth` : ce que Git reçoit pour parler à GitHub. Le jeton passe par
//!   l'environnement du processus : jamais dans une ligne de commande, jamais
//!   dans `.git/config`, jamais dans un fichier.
//!
//! Recevoir et envoyer vivent avec le reste de Git, dans
//! `atelier-workspace/src/git_sync.rs`.

pub mod account;
pub mod address;
pub mod auth;
pub mod clone;
mod failure;
pub mod repos;
mod secret;
mod tool;

pub use address::RepoName;
pub use failure::Failure;

/// Identifiant public de l'app OAuth « Atelier Studio ». Ce n'est pas un
/// secret : la connexion par code n'en demande aucun.
pub(crate) const CLIENT_ID: &str = "Ov23li7wXFj6TxVMSOYN";

/// Les deux adresses de GitHub. Un essai (build de développement seulement)
/// peut viser un faux GitHub local.
#[derive(Debug, Clone)]
pub struct Hosts {
    pub web: String,
    pub api: String,
}

impl Hosts {
    pub fn current() -> Self {
        #[cfg(debug_assertions)]
        if let (Ok(web), Ok(api)) = (std::env::var("ATELIER_GITHUB_WEB"), std::env::var("ATELIER_GITHUB_API")) {
            return Self { web, api };
        }
        Self { web: "https://github.com".into(), api: "https://api.github.com".into() }
    }
}

pub(crate) fn client_id() -> String {
    #[cfg(debug_assertions)]
    if let Ok(id) = std::env::var("ATELIER_GITHUB_CLIENT_ID") {
        return id;
    }
    CLIENT_ID.into()
}

/// Un essai ne lit ni n'écrit le trousseau de la personne qui le lance, et
/// n'emprunte pas son `gh`.
pub(crate) fn alone() -> bool {
    cfg!(debug_assertions) && std::env::var_os("ATELIER_GITHUB_ALONE").is_some()
}
