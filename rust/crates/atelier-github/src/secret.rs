//! Le jeton GitHub dans le trousseau du système : Trousseau d'accès sur Mac,
//! Secret Service (GNOME, KDE) sur Linux. Jamais dans un fichier : sans
//! trousseau, il reste en mémoire et le compte est à relier au prochain
//! lancement.

const SERVICE: &str = "Atelier Studio GitHub";
const ACCOUNT: &str = "github.com";

/// `ask` : l'utilisateur vient d'agir, le système peut lui demander d'ouvrir
/// son trousseau. Sinon un trousseau fermé vaut « pas de jeton ».
pub(crate) fn read(ask: bool) -> Option<String> {
    if crate::alone() {
        return None;
    }
    system::read(ask).filter(|token| looks_like_a_token(token))
}

/// Rend vrai si le jeton est bien rangé (relu après écriture).
pub(crate) fn write(token: &str) -> bool {
    !crate::alone() && looks_like_a_token(token) && system::write(token) && system::read(true).as_deref() == Some(token)
}

pub(crate) fn delete() {
    if !crate::alone() {
        system::delete();
    }
}

/// Lettres, chiffres et `_` : rien à échapper nulle part.
pub(crate) fn looks_like_a_token(token: &str) -> bool {
    (10..=255).contains(&token.len()) && token.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Par `/usr/bin/security`, comme `gh` : un jeton rangé par l'app elle-même
/// serait lié à sa signature, et macOS redemanderait l'accès à chaque version.
#[cfg(target_os = "macos")]
mod system {
    use super::{ACCOUNT, SERVICE};
    use std::io::Write;
    use std::process::{Command, Stdio};
    use std::time::Duration;

    const TOOL: &str = "/usr/bin/security";

    pub fn read(ask: bool) -> Option<String> {
        let wait = Duration::from_secs(if ask { 120 } else { 5 });
        let out = crate::tool::output(
            Command::new(TOOL).args(["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"]),
            wait,
        )?;
        out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
    }

    /// La commande passe par l'entrée standard : un argument se lit dans la
    /// liste des processus.
    pub fn write(token: &str) -> bool {
        let Ok(mut child) = Command::new(TOOL)
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        else {
            return false;
        };
        let line = format!("add-generic-password -U -s '{SERVICE}' -a '{ACCOUNT}' -w '{token}'\n");
        let sent = child.stdin.take().is_some_and(|mut stdin| stdin.write_all(line.as_bytes()).is_ok());
        child.wait().is_ok_and(|status| status.success()) && sent
    }

    pub fn delete() {
        let _ = crate::tool::output(
            Command::new(TOOL).args(["delete-generic-password", "-s", SERVICE, "-a", ACCOUNT]),
            Duration::from_secs(10),
        );
    }
}

#[cfg(target_os = "linux")]
mod system {
    use super::{ACCOUNT, SERVICE};
    use secret_service::{blocking::SecretService, EncryptionType, Error};
    use std::collections::HashMap;
    use std::time::Duration;

    fn attributes() -> HashMap<&'static str, &'static str> {
        HashMap::from([("service", SERVICE), ("account", ACCOUNT)])
    }

    /// Sur son propre fil : le client du bus attend sans rendre la main, ce
    /// qu'un fil de tokio refuse, et une fenêtre de mot de passe peut rester
    /// ouverte longtemps.
    fn on_bus<T: Send + 'static>(
        wait: Duration,
        work: impl FnOnce(&SecretService<'_>) -> Result<T, Error> + Send + 'static,
    ) -> Option<T> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let done = SecretService::connect(EncryptionType::Dh).and_then(|service| work(&service));
            let _ = tx.send(done);
        });
        rx.recv_timeout(wait).ok()?.ok()
    }

    pub fn read(ask: bool) -> Option<String> {
        on_bus(Duration::from_secs(if ask { 120 } else { 5 }), move |service| {
            let found = service.search_items(attributes())?;
            let item = match (found.unlocked.first(), found.locked.first()) {
                (Some(item), _) => item,
                (None, Some(item)) if ask => {
                    item.unlock()?;
                    item
                }
                _ => return Err(Error::NoResult),
            };
            Ok(String::from_utf8_lossy(&item.get_secret()?).into_owned())
        })
    }

    pub fn write(token: &str) -> bool {
        let token = token.to_string();
        on_bus(Duration::from_secs(120), move |service| {
            let collection = service.get_default_collection().or_else(|_| service.get_any_collection())?;
            collection.unlock()?;
            collection.create_item(SERVICE, attributes(), token.as_bytes(), true, "text/plain").map(|_| ())
        })
        .is_some()
    }

    pub fn delete() {
        on_bus(Duration::from_secs(120), |service| {
            let found = service.search_items(attributes())?;
            for item in found.unlocked.iter().chain(&found.locked) {
                item.unlock()?;
                item.delete()?;
            }
            Ok(())
        });
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
mod system {
    pub fn read(_ask: bool) -> Option<String> {
        None
    }
    pub fn write(_token: &str) -> bool {
        false
    }
    pub fn delete() {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_plain_token_reaches_the_keychain() {
        assert!(looks_like_a_token("gho_essaiAtelier0123456789"));
        for text in ["", "court", "gho_abc'; rm -rf ~ #", "gho_abcdef ghijkl", "gho_abcdef\nghijkl"] {
            assert!(!looks_like_a_token(text), "{text}");
        }
    }

    /// Demande un vrai trousseau : `cargo test -p atelier-github -- --ignored`.
    #[test]
    #[ignore = "écrit dans le trousseau du système"]
    fn a_token_comes_back_from_the_system_keychain() {
        let token = "gho_essaiAtelier0123456789";
        assert!(write(token));
        assert_eq!(read(false).as_deref(), Some(token));
        assert!(write("gho_essaiAtelier9876543210"), "un second jeton remplace le premier");
        assert_eq!(read(false).as_deref(), Some("gho_essaiAtelier9876543210"));
        delete();
        assert_eq!(read(false), None);
    }
}
