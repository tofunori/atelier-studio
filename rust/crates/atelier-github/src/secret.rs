//! Le jeton GitHub, et de quoi le renouveler, dans le trousseau du système :
//! Trousseau d'accès sur Mac, Secret Service (GNOME, KDE) sur Linux. Jamais
//! dans un fichier : sans trousseau, ils restent en mémoire et le compte est à
//! relier au prochain lancement.

const SERVICE: &str = "Atelier Studio GitHub";
const ACCOUNT: &str = "github.com";

/// Ce que GitHub accorde : un jeton et, s'il expire, de quoi en avoir un autre.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Grant {
    pub access: String,
    pub renewal: Option<Renewal>,
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Renewal {
    pub token: String,
    /// Fin du jeton d'accès, en secondes depuis 1970.
    pub ends: u64,
}

impl Grant {
    /// Une seule entrée du trousseau : l'un sans l'autre ne vaudrait rien.
    fn line(&self) -> String {
        match &self.renewal {
            Some(renewal) => format!("{}:{}:{}", self.access, renewal.token, renewal.ends),
            None => self.access.clone(),
        }
    }

    fn read(line: &str) -> Option<Self> {
        let parts: Vec<&str> = line.split(':').collect();
        let (access, renewal) = match parts[..] {
            [access] => (access, None),
            [access, token, ends] => (access, Some(Renewal { token: token.into(), ends: ends.parse().ok()? })),
            _ => return None,
        };
        let sound = |token: &str| looks_like_a_token(token);
        (sound(access) && renewal.as_ref().is_none_or(|renewal| sound(&renewal.token)))
            .then(|| Self { access: access.into(), renewal })
    }
}

/// `ask` : l'utilisateur vient d'agir, le système peut lui demander d'ouvrir
/// son trousseau. Sinon un trousseau fermé vaut « pas de jeton ».
pub(crate) fn read(ask: bool) -> Option<Grant> {
    if crate::alone() {
        return None;
    }
    Grant::read(&system::read(ask)?)
}

/// Rend vrai si tout est bien rangé (relu après écriture).
pub(crate) fn write(grant: &Grant) -> bool {
    !crate::alone() && system::write(&grant.line()) && read(true).as_ref() == Some(grant)
}

pub(crate) fn delete() {
    if !crate::alone() {
        system::delete();
    }
}

/// Lettres, chiffres, `_`, `-` et `.` : rien à échapper nulle part. GitHub a
/// déjà allongé une partie de ses jetons à 520 signes ; deux de 1024 tiennent
/// encore dans une commande de `security` (4096).
pub(crate) fn looks_like_a_token(token: &str) -> bool {
    (10..=1024).contains(&token.len()) && token.chars().all(|c| c.is_ascii_alphanumeric() || "_-.".contains(c))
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
    pub fn write(secret: &str) -> bool {
        let Ok(mut child) = Command::new(TOOL)
            .arg("-i")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        else {
            return false;
        };
        let line = format!("add-generic-password -U -s '{SERVICE}' -a '{ACCOUNT}' -w '{secret}'\n");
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

    pub fn write(secret: &str) -> bool {
        let secret = secret.to_string();
        on_bus(Duration::from_secs(120), move |service| {
            let collection = service.get_default_collection().or_else(|_| service.get_any_collection())?;
            collection.unlock()?;
            collection.create_item(SERVICE, attributes(), secret.as_bytes(), true, "text/plain").map(|_| ())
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
    pub fn write(_secret: &str) -> bool {
        false
    }
    pub fn delete() {}
}

/// Le trousseau est commun aux essais : un à la fois.
#[cfg(test)]
pub(crate) static ONE_TEST: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;

    fn grant(access: &str, renewal: Option<(&str, u64)>) -> Grant {
        Grant { access: access.into(), renewal: renewal.map(|(token, ends)| Renewal { token: token.into(), ends }) }
    }

    #[test]
    fn only_plain_tokens_reach_the_keychain() {
        assert!(looks_like_a_token("gho_essaiAtelier0123456789"));
        assert!(looks_like_a_token(&format!("gho_{}.a-b_c.d", "x".repeat(520))));
        for text in ["", "court", "gho_abc'; rm -rf ~ #", "gho_abcdef ghijkl", "gho_abcdef\nghijkl", "gho_abcdef:ghijkl"] {
            assert!(!looks_like_a_token(text), "{text}");
        }
    }

    #[test]
    fn a_grant_is_kept_in_one_line() {
        for (kept, line) in [
            (grant("gho_essai0123456789", None), "gho_essai0123456789"),
            (grant("gho_essai0123456789", Some(("ghr_essai0123456789", 1_798_300_000))), "gho_essai0123456789:ghr_essai0123456789:1798300000"),
        ] {
            assert_eq!(kept.line(), line);
            assert!(Grant::read(line) == Some(kept), "{line}");
        }
        for broken in ["", "gho_essai0123456789:ghr_essai0123456789", "gho_essai0123456789:court:12", "gho_essai0123456789:ghr_essai0123456789:demain"] {
            assert!(Grant::read(broken).is_none(), "{broken}");
        }
    }

    /// Demande un vrai trousseau : `cargo test -p atelier-github -- --ignored`.
    #[test]
    #[ignore = "écrit dans le trousseau du système"]
    fn a_grant_comes_back_from_the_system_keychain() {
        let _turn = ONE_TEST.lock().unwrap();
        let first = grant("gho_essaiAtelier0123456789", Some(("ghr_essaiAtelier0123456789", 1_798_300_000)));
        assert!(write(&first));
        assert!(read(false) == Some(first));
        let second = grant("gho_essaiAtelier9876543210", None);
        assert!(write(&second), "le suivant remplace le premier");
        assert!(read(false) == Some(second));
        delete();
        assert!(read(false).is_none());
    }
}
