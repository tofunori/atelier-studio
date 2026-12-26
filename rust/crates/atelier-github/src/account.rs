//! Le compte GitHub relié à Atelier.

use crate::secret::{Grant, Renewal};
use crate::{secret, tool, Failure, Hosts};
use serde::Serialize;
use serde_json::Value;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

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

/// Un jeton se remplace un peu avant sa fin : une copie commencée à la
/// dernière seconde serait refusée en route.
const EARLY: u64 = 10 * 60;
/// `gh` tient le sien à jour : on le lui redemande.
const GH_FOR: u64 = 5 * 60;

#[derive(Clone)]
pub(crate) struct Token {
    grant: Grant,
    source: Source,
    kept: bool,
    /// Quand le remplacer, en secondes depuis 1970.
    due: u64,
}

impl Token {
    fn atelier(grant: Grant, kept: bool) -> Self {
        let due = grant.renewal.as_ref().map_or(u64::MAX, |renewal| renewal.ends.saturating_sub(EARLY));
        Self { grant, source: Source::Atelier, kept, due }
    }

    fn gh(access: String) -> Self {
        Self { grant: Grant { access, renewal: None }, source: Source::Gh, kept: true, due: now() + GH_FOR }
    }

    pub fn value(&self) -> &str {
        &self.grant.access
    }

    fn is_over(&self) -> bool {
        self.grant.renewal.as_ref().is_some_and(|renewal| now() >= renewal.ends)
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs())
}

/// Le jeton et le compte, relus du trousseau une seule fois par lancement.
static HELD: Mutex<(Option<Token>, Option<Account>)> = Mutex::new((None, None));

fn held() -> std::sync::MutexGuard<'static, (Option<Token>, Option<Account>)> {
    HELD.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Un seul à la fois change le jeton : renouveler, relier et délier se
/// suivent, sinon un compte délié reviendrait avec la réponse de GitHub.
fn turn() -> std::sync::MutexGuard<'static, ()> {
    static TURN: Mutex<()> = Mutex::new(());
    TURN.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Le jeton à présenter à GitHub, renouvelé s'il arrive à sa fin.
/// `ask` : voir `secret::read`.
pub(crate) fn token(hosts: &Hosts, ask: bool) -> Result<Token, Failure> {
    let known = held().0.clone();
    let token = match known {
        Some(token) => token,
        None => {
            let found = secret::read(ask).map(|grant| Token::atelier(grant, true));
            let found = found.or_else(|| gh_token().map(Token::gh)).ok_or(Failure::Unlinked)?;
            held().0 = Some(found.clone());
            found
        }
    };
    if now() < token.due {
        return Ok(token);
    }
    let replaced = replace(hosts, &token, ask);
    // Toujours relié, et bon encore quelques minutes : une coupure ou un
    // trousseau fermé n'arrête rien.
    if replaced.is_err() && !token.is_over() && held().0.is_some() { Ok(token) } else { replaced }
}

/// Un jeton neuf à la place de `old`, à sa fin ou refusé par GitHub.
fn replace(hosts: &Hosts, old: &Token, ask: bool) -> Result<Token, Failure> {
    let _turn = turn();
    let current = held().0.clone().ok_or(Failure::Unlinked)?;
    if current.grant != old.grant || current.due != old.due {
        return Ok(current); // déjà fait pendant l'attente
    }
    let replaced = match old.source {
        Source::Atelier => renew(hosts, old, ask),
        Source::Gh => gh_token().map(Token::gh).ok_or(Failure::Expired),
    };
    match &replaced {
        Ok(token) => {
            let mut held = held();
            if old.source == Source::Gh && token.grant != old.grant {
                held.1 = None; // `gh` a pu changer de compte
            }
            if let Some(account) = &mut held.1 {
                account.kept = token.kept;
            }
            held.0 = Some(token.clone());
        }
        Err(Failure::Expired) => forget(old.source),
        Err(_) => {}
    }
    replaced
}

/// Échange le jeton contre un neuf. GitHub ne demande aucun secret pour un
/// compte relié par code, et éteint aussitôt l'ancien jeton avec ce qui
/// servait à le renouveler : ce qu'on reçoit doit pouvoir être rangé.
fn renew(hosts: &Hosts, old: &Token, ask: bool) -> Result<Token, Failure> {
    let mut grant = old.grant.clone();
    if old.kept {
        // Un trousseau fermé pendant un geste automatique : au prochain clic.
        let stored = secret::read(ask).ok_or(Failure::Unlinked)?;
        // Un autre Atelier ouvert sur cet ordinateur a pu passer avant.
        if stored != grant {
            let token = Token::atelier(stored, true);
            if now() < token.due {
                return Ok(token);
            }
            grant = token.grant;
        }
    }
    let renewal = grant.renewal.as_ref().ok_or(Failure::Expired)?;
    let said = post(hosts, "/login/oauth/access_token", &[
        ("client_id", &crate::client_id()),
        ("grant_type", "refresh_token"),
        ("refresh_token", &renewal.token),
    ])?;
    if let Some(fresh) = granted(&said) {
        let kept = secret::write(&fresh);
        return Ok(Token::atelier(fresh, kept));
    }
    match said["error"].as_str().unwrap_or("") {
        "bad_refresh_token" => {
            let stored = old.kept.then(|| secret::read(ask)).flatten().filter(|stored| *stored != grant);
            stored.map(|stored| Token::atelier(stored, true)).ok_or(Failure::Expired)
        }
        other => Err(Failure::Refused(said["error_description"].as_str().unwrap_or(other).to_string())),
    }
}

/// Le jeton d'une réponse de GitHub et, s'il expire, de quoi le renouveler.
fn granted(said: &Value) -> Option<Grant> {
    let token = |key: &str| said[key].as_str().filter(|token| secret::looks_like_a_token(token)).map(str::to_string);
    let renewal = token("refresh_token")
        .map(|token| Renewal { token, ends: now().saturating_add(said["expires_in"].as_u64().unwrap_or(8 * 3600)) });
    Some(Grant { access: token("access_token")?, renewal })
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
    let user = get(hosts, ask, "/user", &[])?;
    let mut held = held();
    let account = describe(&user, held.0.as_ref().ok_or(Failure::Unlinked)?)?;
    held.1 = Some(account.clone());
    Ok(account)
}

/// Le compte déjà connu, sans rien demander à personne.
pub fn known() -> Option<Account> {
    held().1.clone()
}

fn describe(user: &Value, token: &Token) -> Result<Account, Failure> {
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

/// Lecture d'une page de l'API avec le compte relié. Un jeton refusé avant
/// l'heure est renouvelé une fois ; refusé encore, le compte est à relier.
pub(crate) fn get(hosts: &Hosts, ask: bool, path: &str, query: &[(&str, &str)]) -> Result<Value, Failure> {
    let token = token(hosts, ask)?;
    let said = call(hosts, &token, path, query);
    if said != Err(Failure::Expired) {
        return said;
    }
    let fresh = replace(hosts, &token, ask)?;
    let said = if fresh.grant == token.grant { said } else { call(hosts, &fresh, path, query) };
    if said == Err(Failure::Expired) {
        let _turn = turn();
        forget(fresh.source);
    }
    said
}

fn call(hosts: &Hosts, token: &Token, path: &str, query: &[(&str, &str)]) -> Result<Value, Failure> {
    let url = format!("{}{path}", hosts.api);
    let mut request = atelier_integrations::fetch::agent_for(&url)
        .get(&url)
        .timeout(Duration::from_secs(30))
        .set("Authorization", &format!("Bearer {}", token.value()))
        .set("Accept", "application/vnd.github+json")
        .set("X-GitHub-Api-Version", "2022-11-28");
    for (key, value) in query {
        request = request.query(key, value);
    }
    match request.call() {
        Ok(response) => response.into_json().map_err(|error| Failure::Refused(error.to_string())),
        Err(ureq::Error::Status(401, _)) => Err(Failure::Expired),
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
    let grant = loop {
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
        if let Some(grant) = granted(&said) {
            break grant;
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
    let mut token = Token::atelier(grant, false);
    let mut account = describe(&call(hosts, &token, "/user", &[])?, &token)?;
    let _turn = turn();
    token.kept = secret::write(&token.grant);
    account.kept = token.kept;
    *held() = (Some(token), Some(account.clone()));
    Ok(account)
}

/// Délie le compte : le jeton quitte cet ordinateur.
pub fn unlink() {
    let _turn = turn();
    forget(Source::Atelier);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grant(name: &str, ends: u64) -> Grant {
        Grant { access: format!("gho_essai{name}"), renewal: Some(Renewal { token: format!("ghr_essai{name}"), ends }) }
    }

    /// Demande un vrai trousseau : `cargo test -p atelier-github -- --ignored`.
    #[test]
    #[ignore = "écrit dans le trousseau du système"]
    fn the_keychain_decides_before_a_token_is_exchanged() {
        let _turn = secret::ONE_TEST.lock().unwrap();
        // Personne ne répond à cette adresse : rien ne doit partir vers elle.
        let nowhere = Hosts { web: "http://127.0.0.1:9".into(), api: "http://127.0.0.1:9".into() };
        let (old, new) = (grant("Ancien01", now()), grant("Nouveau1", now() + 28_800));
        assert!(secret::write(&old));
        *held() = (Some(Token::atelier(old, true)), None);
        assert!(secret::write(&new), "un autre Atelier l'a renouvelé");
        assert_eq!(token(&nowhere, false).ok().map(|token| token.value().to_string()).as_deref(), Some("gho_essaiNouveau1"));

        // Trousseau fermé : on n'échange pas ce qu'on ne pourrait pas ranger.
        secret::delete();
        for (left, expected) in [(0, Err(Failure::Unlinked)), (300, Ok("gho_essaiAncien01".to_string()))] {
            *held() = (Some(Token::atelier(grant("Ancien01", now() + left), true)), None);
            assert_eq!(token(&nowhere, false).map(|token| token.value().to_string()), expected);
            assert!(held().0.is_some(), "le compte reste relié");
        }
        *held() = (None, None);
    }
}
