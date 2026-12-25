//! Le compte GitHub relié à Atelier.

use crate::{secret, tool, Failure, Hosts};
use serde::Serialize;
use serde_json::Value;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// D'où vient le jeton.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    /// Relié dans Atelier : c'est aussi là qu'on le délie.
    Atelier,
    /// Emprunté à `gh`, déjà connecté sur cet ordinateur.
    Gh,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub login: String,
    pub id: u64,
    pub name: String,
    pub source: Source,
    /// Faux sans trousseau : le compte sera à relier au prochain lancement.
    pub kept: bool,
}

#[derive(Clone)]
pub(crate) struct Token {
    pub value: String,
    pub source: Source,
    pub kept: bool,
}

/// Le jeton et le compte, relus du trousseau une seule fois par lancement.
static HELD: Mutex<(Option<Token>, Option<Account>)> = Mutex::new((None, None));

fn held() -> std::sync::MutexGuard<'static, (Option<Token>, Option<Account>)> {
    HELD.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// `ask` : voir `secret::read`.
pub(crate) fn token(ask: bool) -> Option<Token> {
    if let Some(token) = held().0.clone() {
        return Some(token);
    }
    let token = secret::read(ask)
        .map(|value| Token { value, source: Source::Atelier, kept: true })
        .or_else(|| gh_token().map(|value| Token { value, source: Source::Gh, kept: true }))?;
    held().0 = Some(token.clone());
    Some(token)
}

fn gh_token() -> Option<String> {
    let gh = (!crate::alone()).then(|| tool::find("gh")).flatten()?;
    let out = tool::output(
        Command::new(gh)
            .args(["auth", "token", "--hostname", "github.com"])
            .env("GH_PROMPT_DISABLED", "1")
            .env("GH_NO_UPDATE_NOTIFIER", "1"),
        Duration::from_secs(5),
    )?;
    let token = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.status.success() && secret::looks_like_a_token(&token)).then_some(token)
}

/// Un jeton refusé ne sert plus ; celui d'Atelier quitte aussi le trousseau.
fn forget(source: Source) {
    *held() = (None, None);
    if source == Source::Atelier {
        secret::delete();
    }
}

/// Le compte relié, demandé à GitHub une fois par lancement.
pub fn current(hosts: &Hosts, ask: bool) -> Result<Account, Failure> {
    if let (Some(_), Some(account)) = &*held() {
        return Ok(account.clone());
    }
    let token = token(ask).ok_or(Failure::Unlinked)?;
    let account = describe(hosts, &token)?;
    held().1 = Some(account.clone());
    Ok(account)
}

/// Le compte déjà connu, sans rien demander à personne.
pub fn known() -> Option<Account> {
    held().1.clone()
}

fn describe(hosts: &Hosts, token: &Token) -> Result<Account, Failure> {
    let user = get(hosts, token, "/user", &[])?;
    let login = user["login"].as_str().filter(|login| !login.is_empty());
    let login = login.ok_or_else(|| Failure::Refused("réponse de GitHub illisible".into()))?.to_string();
    Ok(Account {
        id: user["id"].as_u64().unwrap_or(0),
        name: user["name"].as_str().filter(|name| !name.trim().is_empty()).unwrap_or(&login).to_string(),
        login,
        source: token.source,
        kept: token.kept,
    })
}

/// Lecture d'une page de l'API avec le jeton du compte.
pub(crate) fn get(hosts: &Hosts, token: &Token, path: &str, query: &[(&str, &str)]) -> Result<Value, Failure> {
    let url = format!("{}{path}", hosts.api);
    let mut request = atelier_integrations::fetch::agent_for(&url)
        .get(&url)
        .timeout(Duration::from_secs(30))
        .set("Authorization", &format!("Bearer {}", token.value))
        .set("Accept", "application/vnd.github+json")
        .set("X-GitHub-Api-Version", "2022-11-28");
    for (key, value) in query {
        request = request.query(key, value);
    }
    match request.call() {
        Ok(response) => response.into_json().map_err(|error| Failure::Refused(error.to_string())),
        Err(ureq::Error::Status(401, _)) => {
            forget(token.source);
            Err(Failure::Expired)
        }
        Err(ureq::Error::Status(code, response)) => {
            let said = response.into_json::<Value>().ok();
            let said = said.as_ref().and_then(|body| body["message"].as_str()).unwrap_or("");
            Err(Failure::Refused(format!("{code} {said}").trim().to_string()))
        }
        Err(ureq::Error::Transport(_)) => Err(Failure::Offline),
    }
}

/// Peut-on relier un compte par code dans cette version ?
pub fn can_link() -> bool {
    !crate::client_id().is_empty()
}

/// Ce que l'utilisateur tape sur GitHub.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Code {
    pub user_code: String,
    pub verification_uri: String,
}

/// Une demande en attente. Le code de l'appareil ne quitte pas le serveur.
pub struct Pending {
    device_code: String,
    interval: Duration,
    deadline: Instant,
}

fn post(hosts: &Hosts, path: &str, form: &[(&str, &str)]) -> Result<Value, Failure> {
    let url = format!("{}{path}", hosts.web);
    let sent = atelier_integrations::fetch::agent_for(&url)
        .post(&url)
        .timeout(Duration::from_secs(30))
        .set("Accept", "application/json")
        .send_form(form);
    match sent {
        Ok(response) | Err(ureq::Error::Status(400..=499, response)) => {
            response.into_json().map_err(|error| Failure::Refused(error.to_string()))
        }
        Err(_) => Err(Failure::Offline),
    }
}

/// Demande un code à GitHub. `repo` est le seul droit qui ouvre les dépôts
/// privés, en lecture comme en envoi.
pub fn ask_code(hosts: &Hosts) -> Result<(Code, Pending), Failure> {
    let client = crate::client_id();
    if client.is_empty() {
        return Err(Failure::NoClient);
    }
    let said = post(hosts, "/login/device/code", &[("client_id", &client), ("scope", "repo")])?;
    let text = |key: &str| said[key].as_str().unwrap_or("").to_string();
    let (user_code, device_code, verification_uri) = (text("user_code"), text("device_code"), text("verification_uri"));
    // L'app ouvre cette adresse : elle ne peut mener que chez GitHub.
    if user_code.is_empty() || device_code.is_empty() || !verification_uri.starts_with(&format!("{}/", hosts.web)) {
        let why = said["error_description"].as_str().or_else(|| said["error"].as_str());
        return Err(Failure::Refused(why.unwrap_or("réponse de GitHub illisible").to_string()));
    }
    let seconds = |key: &str, default: u64| said[key].as_u64().unwrap_or(default);
    let pending = Pending {
        device_code,
        interval: Duration::from_secs(seconds("interval", 5)),
        deadline: Instant::now() + Duration::from_secs(seconds("expires_in", 900)),
    };
    Ok((Code { user_code, verification_uri }, pending))
}

/// Attend que le code soit accepté, puis garde le jeton. Bloquant.
pub fn wait(hosts: &Hosts, mut pending: Pending, cancelled: &AtomicBool) -> Result<Account, Failure> {
    let client = crate::client_id();
    let value = loop {
        let next = Instant::now() + pending.interval;
        loop {
            if cancelled.load(Ordering::SeqCst) {
                return Err(Failure::Cancelled);
            }
            if Instant::now() >= next {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        if Instant::now() >= pending.deadline {
            return Err(Failure::TimedOut);
        }
        let asked = post(hosts, "/login/oauth/access_token", &[
            ("client_id", &client),
            ("device_code", &pending.device_code),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ]);
        let said = match asked {
            Ok(said) => said,
            // Une coupure ne fait pas perdre le code : on redemandera.
            Err(Failure::Offline) => continue,
            Err(other) => return Err(other),
        };
        if let Some(token) = said["access_token"].as_str().filter(|token| secret::looks_like_a_token(token)) {
            break token.to_string();
        }
        match said["error"].as_str().unwrap_or("") {
            "authorization_pending" => {}
            "slow_down" => {
                let asked = said["interval"].as_u64().map(Duration::from_secs);
                pending.interval = asked.unwrap_or(pending.interval + Duration::from_secs(5));
            }
            "expired_token" => return Err(Failure::TimedOut),
            "access_denied" => return Err(Failure::Denied),
            other => {
                let why = said["error_description"].as_str().unwrap_or(other);
                return Err(Failure::Refused(why.to_string()));
            }
        }
    };
    if cancelled.load(Ordering::SeqCst) {
        return Err(Failure::Cancelled);
    }
    let mut token = Token { value, source: Source::Atelier, kept: false };
    let mut account = describe(hosts, &token)?;
    token.kept = secret::write(&token.value);
    account.kept = token.kept;
    *held() = (Some(token), Some(account.clone()));
    Ok(account)
}

/// Délie le compte : le jeton quitte cet ordinateur.
pub fn unlink() {
    forget(Source::Atelier);
}
