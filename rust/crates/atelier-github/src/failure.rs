//! Pourquoi GitHub ou Git a refusé. L'interface a une phrase pour chaque code.

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// Aucun compte relié.
    Unlinked,
    /// Le jeton ne vaut plus : retiré sur GitHub, ou périmé.
    Expired,
    Offline,
    /// La connexion par code n'est pas possible dans cette version.
    NoClient,
    /// Refusé par la personne, sur la page de GitHub.
    Denied,
    /// Le code a expiré avant d'être saisi.
    TimedOut,
    Cancelled,
    /// Dépôt absent, ou fermé à ce compte : GitHub ne dit pas lequel.
    NoAccess,
    /// GitHub refuse un fichier de `.github/workflows` sans droit exprès.
    Workflow,
    /// Ni nom ni adresse pour signer un commit.
    Identity,
    NoGit,
    DiskFull,
    /// Le dossier choisi ne convient pas.
    Folder(String),
    Refused(String),
}

impl Failure {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Unlinked => "unlinked",
            Self::Expired => "expired",
            Self::Offline => "offline",
            Self::NoClient => "no-client",
            Self::Denied => "denied",
            Self::TimedOut => "timed-out",
            Self::Cancelled => "cancelled",
            Self::NoAccess => "no-access",
            Self::Workflow => "workflow",
            Self::Identity => "identity",
            Self::NoGit => "no-git",
            Self::DiskFull => "disk-full",
            Self::Folder(_) => "folder",
            Self::Refused(_) => "refused",
        }
    }

    /// Les mots reçus, quand le code ne suffit pas.
    pub fn detail(&self) -> &str {
        match self {
            Self::Folder(said) | Self::Refused(said) => said,
            _ => "",
        }
    }

    /// Ce que Git a écrit en échouant (`LC_ALL=C`).
    pub fn from_git(stderr: &str) -> Self {
        let said = stderr.to_ascii_lowercase();
        let any = |signs: &[&str]| signs.iter().any(|sign| said.contains(sign));
        if any(&["no space left on device", "disk quota exceeded"]) {
            Self::DiskFull
        } else if any(&["xcrun: error", "no developer tools were found", "xcode-select:"]) {
            Self::NoGit
        } else if any(&["please tell me who you are", "unable to auto-detect email address", "empty ident name"]) {
            Self::Identity
        } else if any(&["without `workflow` scope", "without `workflows` permission"]) {
            Self::Workflow
        } else if any(&[
            "could not resolve host",
            "could not resolve proxy",
            "failed to connect to",
            "couldn't connect to server",
            "connection timed out",
            "connection refused",
            "network is unreachable",
            "operation too slow",
            "operation timed out",
        ]) {
            Self::Offline
        } else if any(&[
            "authentication failed",
            "could not read username",
            "could not read password",
            "terminal prompts disabled",
            "repository not found",
            "requested url returned error: 401",
            "requested url returned error: 403",
            "write access to repository not granted",
            "permission denied (publickey",
            "host key verification failed",
        ]) || (said.contains("permission to ") && said.contains(" denied to "))
        {
            Self::NoAccess
        } else {
            Self::Refused(last_word(stderr))
        }
    }
}

/// La raison, sans le fil du transfert : les lignes d'erreur, ou la dernière.
fn last_word(stderr: &str) -> String {
    let lines: Vec<&str> = stderr.split(['\r', '\n']).map(str::trim).filter(|line| !line.is_empty()).collect();
    let marked = ["fatal:", "error:", "remote: error:", "! ["];
    let errors: Vec<&str> =
        lines.iter().copied().filter(|line| marked.iter().any(|mark| line.starts_with(mark))).take(6).collect();
    if errors.is_empty() { lines.last().copied().unwrap_or("").to_string() } else { errors.join("\n") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_refusals_are_told_apart() {
        for (stderr, code) in [
            ("remote: Repository not found.\nfatal: repository 'https://github.com/o/r/' not found", "no-access"),
            ("fatal: could not read Username for 'https://github.com': terminal prompts disabled", "no-access"),
            ("remote: Permission to o/r.git denied to x.\nfatal: unable to access: The requested URL returned error: 403", "no-access"),
            ("git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.", "no-access"),
            ("fatal: unable to access 'https://github.com/o/r/': Could not resolve host: github.com", "offline"),
            ("fatal: write error: No space left on device", "disk-full"),
            ("xcrun: error: invalid active developer path", "no-git"),
            ("! [remote rejected] main -> main (refusing to allow an OAuth App to create or update workflow `.github/workflows/ci.yml` without `workflow` scope)", "workflow"),
            (" ! [rejected] main -> main (fetch first)\nerror: failed to push some refs", "refused"),
            ("remote: error: GH001: Large files detected.", "refused"),
        ] {
            assert_eq!(Failure::from_git(stderr).code(), code, "{stderr}");
        }
    }

    #[test]
    fn a_refusal_keeps_its_reason_not_the_transfer() {
        let said = "Counting objects: 10%\rCounting objects: 100%\nremote: error: File a.nc is 120 MB\n ! [remote rejected] main -> main (pre-receive hook declined)\nerror: failed to push some refs";
        assert_eq!(
            Failure::from_git(said).detail(),
            "remote: error: File a.nc is 120 MB\n! [remote rejected] main -> main (pre-receive hook declined)\nerror: failed to push some refs"
        );
    }
}
