//! De quoi laisser Git parler à GitHub au nom du compte relié.

use crate::{account, Hosts};

/// Réglages d'UNE commande : arguments à placer juste après `git`, et
/// variables d'environnement. Rien n'est écrit dans la configuration.
#[derive(Debug, Clone, Default)]
pub struct GitAuth {
    pub args: Vec<String>,
    pub env: Vec<(&'static str, String)>,
}

const TOKEN_ENV: &str = "ATELIER_GITHUB_TOKEN";

/// Les façons de s'identifier, à essayer dans l'ordre : le compte relié
/// d'abord, puis les réglages de l'utilisateur (son trousseau, sa clé SSH).
/// `ask` : l'utilisateur vient d'agir, le système peut lui parler.
pub fn attempts(hosts: &Hosts, url: &str, ask: bool) -> Vec<GitAuth> {
    // Sans terminal devant lui, Git attendrait un nom pour toujours.
    let mut own = GitAuth { args: Vec::new(), env: vec![("GIT_TERMINAL_PROMPT", "0".into())] };
    if !ask {
        // Un geste automatique n'ouvre pas de fenêtre de mot de passe.
        own.env.push(("GIT_ASKPASS", "true".into()));
        own.env.push(("SSH_ASKPASS_REQUIRE", "never".into()));
        own.env.push(("GCM_INTERACTIVE", "never".into()));
    }
    // Par SSH, c'est la clé de l'utilisateur qui compte, pas un jeton.
    let by_token = url.starts_with("http") && crate::address::of_remote(url).is_some();
    match by_token.then(|| account::token(hosts, ask)) {
        Some(Ok(token)) => vec![with_token(hosts, token.value()), own],
        _ => vec![own],
    }
}

/// Une autre façon d'essayer après un refus d'accès, si c'est le jeton que
/// GitHub ne reconnaît plus : renouvelé ailleurs avant l'heure, ou retiré. Le
/// demander à GitHub le renouvelle, ou oublie un compte qui ne vaut plus.
pub fn refreshed(hosts: &Hosts, refused: &GitAuth, ask: bool) -> Option<GitAuth> {
    let (_, tried) = refused.env.iter().find(|(key, _)| *key == TOKEN_ENV)?;
    account::get(hosts, ask, "/user", &[]).ok()?;
    let token = account::token(hosts, ask).ok()?;
    (token.value() != tried).then(|| with_token(hosts, token.value()))
}

/// La clé SSH de l'utilisateur, sans jamais ouvrir de fenêtre.
pub(crate) fn key_only() -> GitAuth {
    let mut env = vec![("GIT_TERMINAL_PROMPT", "0".into()), ("SSH_ASKPASS_REQUIRE", "never".into())];
    if std::env::var_os("GIT_SSH_COMMAND").is_none() {
        env.push(("GIT_SSH_COMMAND", "ssh -o BatchMode=yes -o ConnectTimeout=15".into()));
    }
    GitAuth { args: Vec::new(), env }
}

fn with_token(hosts: &Hosts, token: &str) -> GitAuth {
    let key = format!("credential.{}.helper", hosts.web);
    // Une valeur vide efface les aides déjà réglées : sinon Git leur
    // confierait notre jeton après coup, et `store` l'écrirait en clair.
    let helper = format!("!f() {{ test \"$1\" = get || exit 0; echo username=x-access-token; echo \"password=${TOKEN_ENV}\"; }}; f");
    GitAuth {
        args: ["credential.helper=".to_string(), format!("{key}="), format!("{key}={helper}")]
            .into_iter()
            .flat_map(|setting| ["-c".to_string(), setting])
            .collect(),
        env: vec![
            ("GIT_TERMINAL_PROMPT", "0".into()),
            ("GIT_ASKPASS", "true".into()),
            (TOKEN_ENV, token.into()),
        ],
    }
}

/// Qui signe un commit quand Git ne connaît ni nom ni adresse sur cet
/// ordinateur : le compte relié, avec l'adresse que GitHub lui réserve et qui
/// ne montre pas la sienne.
pub fn identity() -> Option<(String, String)> {
    let account = account::known().or_else(|| account::current(&Hosts::current(), false).ok())?;
    let email = format!("{}+{}@users.noreply.github.com", account.id, account.login);
    Some((account.name, email))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    /// Ce que Git répond quand on lui demande le mot de passe de `url`.
    fn password_for(url: &str, auth: &GitAuth) -> String {
        use std::io::Write;
        let mut child = Command::new("git")
            .args(&auth.args)
            .args(["credential", "fill"])
            .envs(auth.env.iter().map(|(key, value)| (key, value)))
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("HOME", "/nonexistent")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(format!("url={url}\n\n").as_bytes()).unwrap();
        String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
    }

    #[test]
    fn git_gets_the_token_for_github_and_nowhere_else() {
        let hosts = Hosts { web: "https://github.com".into(), api: String::new() };
        let auth = with_token(&hosts, "gho_secret0123456789");
        let said = password_for("https://github.com/o/r.git", &auth);
        assert!(said.contains("username=x-access-token\n") && said.contains("password=gho_secret0123456789\n"), "{said}");
        for elsewhere in ["https://gitlab.com/o/r.git", "https://github.com.evil.org/o/r.git", "http://github.com/o/r.git"] {
            assert!(!password_for(elsewhere, &auth).contains("gho_secret"), "{elsewhere}");
        }
        assert!(auth.args.iter().all(|arg| !arg.contains("gho_secret")), "jamais dans la ligne de commande");
    }
}
