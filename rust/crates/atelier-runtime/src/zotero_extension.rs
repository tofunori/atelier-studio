//! Notre extension dans Zotero (`zotero-extension/`) : la donner à installer,
//! et parler aux adresses qu'elle ouvre sur le serveur local de Zotero.
//! L'API de Zotero, elle, ne laisse rien écrire à une autre app.

use atelier_store::durable;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

const ADRESSE: &str = "http://127.0.0.1:23119/atelier";
/// Le nom qu'on voit dans le Finder ou le gestionnaire de fichiers.
pub(crate) const PAQUET: &str = "Atelier pour Zotero.xpi";
const MANIFESTE: &str = include_str!("../../../../zotero-extension/manifest.json");
const FICHIERS: [(&str, &str); 3] = [
    ("manifest.json", MANIFESTE),
    ("bootstrap.js", include_str!("../../../../zotero-extension/bootstrap.js")),
    ("icon.svg", include_str!("../../../../zotero-extension/icon.svg")),
];

#[derive(Debug, PartialEq)]
pub(crate) enum Panne {
    /// Rien ne répond : Zotero est fermé.
    Ferme,
    /// Zotero répond, mais pas l'extension, ou une trop ancienne.
    Absente,
    /// Zotero est là, trop occupé pour répondre à temps.
    Lente,
}

impl Panne {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::Ferme => "zotero-off",
            Self::Absente => "extension",
            Self::Lente => "timeout",
        }
    }
}

#[derive(Default)]
pub(crate) struct Extension {
    adresse: OnceLock<String>,
}

impl Extension {
    fn adresse(&self, chemin: &str) -> String {
        format!("{}/{chemin}", self.adresse.get_or_init(|| ADRESSE.to_owned()))
    }

    pub(crate) async fn lire<T: DeserializeOwned>(&self, chemin: &str, patience: Duration) -> Result<T, Panne> {
        reponse(client().get(self.adresse(chemin)), patience).await
    }

    pub(crate) async fn envoyer<T: DeserializeOwned>(&self, chemin: &str, corps: &Value, patience: Duration) -> Result<T, Panne> {
        reponse(client().post(self.adresse(chemin)).json(corps), patience).await
    }

    #[cfg(test)]
    pub(crate) fn essayer_sur(&self, adresse: std::net::SocketAddr) {
        self.adresse.set(format!("http://{adresse}/atelier")).unwrap();
    }
}

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        // Zotero est ici : ni mandataire, ni connexion gardée (il n'en garde pas).
        reqwest::Client::builder().no_proxy().pool_max_idle_per_host(0).build().unwrap_or_default()
    })
}

async fn reponse<T: DeserializeOwned>(demande: reqwest::RequestBuilder, patience: Duration) -> Result<T, Panne> {
    let panne = |e: reqwest::Error, sinon| if e.is_timeout() { Panne::Lente } else { sinon };
    let reponse = demande.timeout(patience).send().await.map_err(|e| panne(e, Panne::Ferme))?;
    let corps: Value = reponse.error_for_status().map_err(|_| Panne::Absente)?.json().await.map_err(|e| panne(e, Panne::Absente))?;
    if version(corps["version"].as_str().unwrap_or_default()) < version(version_livree()) {
        return Err(Panne::Absente);
    }
    serde_json::from_value(corps).map_err(|_| Panne::Absente)
}

fn version(texte: &str) -> Vec<u32> {
    texte.split('.').map(|n| n.parse().unwrap_or(0)).collect()
}

pub(crate) fn version_livree() -> &'static str {
    static LIVREE: OnceLock<String> = OnceLock::new();
    LIVREE.get_or_init(|| {
        let manifeste: Value = serde_json::from_str(MANIFESTE).unwrap_or_default();
        manifeste["version"].as_str().unwrap_or_default().to_owned()
    })
}

/// Écrit l'extension à installer, et rend son chemin.
pub(crate) fn empaqueter(app: &Path) -> Result<PathBuf, String> {
    let mut paquet = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (nom, contenu) in FICHIERS {
        paquet.start_file(nom, zip::write::SimpleFileOptions::default()).map_err(|e| e.to_string())?;
        paquet.write_all(contenu.as_bytes()).map_err(|e| e.to_string())?;
    }
    let fichier = app.join(PAQUET);
    let paquet = paquet.finish().map_err(|e| e.to_string())?.into_inner();
    durable::save(&fichier, &paquet).map_err(|e| e.to_string())?;
    Ok(fichier)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_as_numbers() {
        assert!(version("1.10.0") > version("1.9.3"));
        assert!(!version_livree().is_empty());
    }

    #[test]
    fn the_package_holds_the_extension() {
        let dossier = tempfile::tempdir().unwrap();
        let fichier = empaqueter(dossier.path()).unwrap();
        assert_eq!(fichier, dossier.path().join(PAQUET));
        let mut paquet = zip::ZipArchive::new(std::fs::File::open(fichier).unwrap()).unwrap();
        let mut manifeste = String::new();
        std::io::Read::read_to_string(&mut paquet.by_name("manifest.json").unwrap(), &mut manifeste).unwrap();
        assert_eq!((paquet.len(), manifeste.as_str()), (3, MANIFESTE));
    }

    #[tokio::test]
    async fn a_zotero_that_never_answers_is_slow_not_closed() {
        let ecoute = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let extension = Extension::default();
        extension.essayer_sur(ecoute.local_addr().unwrap());
        assert_eq!(extension.lire::<Value>("pdfs", Duration::from_millis(200)).await, Err(Panne::Lente));
        drop(ecoute);
        assert_eq!(extension.lire::<Value>("pdfs", Duration::from_secs(5)).await, Err(Panne::Ferme));
    }
}
