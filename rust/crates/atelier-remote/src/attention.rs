//! Ce que l'accueil de l'iPhone doit savoir d'un chat sans l'ouvrir : la
//! demande qui attend une réponse, l'étape en cours, la dernière réponse.
//!
//! Même lecture que la colonne du Mac (`src/lib/railSignals.ts`) : on remonte
//! le journal depuis la fin, jusqu'au message qui a lancé le dernier tour. Une
//! demande laissée sans réponse avant la fin d'un tour est périmée.

use atelier_store::{HarnessJournal, JournalRevision};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

/// Au-delà, une demande restée en suspens a forcément été suivie d'un tour.
const SCAN_LIMIT: usize = 400;
const MAX_REQUESTS: usize = 6;
/// Un avant/après plus long se lit dans le chat, pas dans l'accueil.
const MAX_PREVIEW: usize = 24 * 1024;
const MAX_TEXT: usize = 4_000;
const MAX_EXCERPT: usize = 160;

/// Champs d'une demande utiles à qui doit y répondre. `meta` et l'appel brut
/// de l'outil restent sur le Mac.
const REQUEST_FIELDS: &[&str] = &[
    "requestId", "interactionType", "title", "urlDomain", "choices", "fields",
    "feedback", "subAgent", "forThreadId", "forTitle",
];

#[derive(Debug, Default, Clone, PartialEq)]
pub(crate) struct Attention {
    /// Demandes sans réponse, de la plus ancienne à la plus récente.
    pub requests: Vec<Value>,
    /// Spécialiste arrêté faute d'échanges : il attend un message.
    pub paused: Option<String>,
    /// Pourquoi le dernier tour a échoué.
    pub failure: Option<String>,
    /// Heure de la dernière réponse finie (ms), arrêt demandé compris.
    pub replied_at: Option<i64>,
    /// Début de la dernière réponse, en une ligne sans mise en forme.
    pub excerpt: Option<String>,
    /// Dernier geste de l'agent dans le tour qui tourne.
    pub step: Option<Value>,
    /// Début du tour qui tourne (ms).
    pub since: Option<i64>,
}

impl Attention {
    /// L'agent ne tourne plus (Atelier fermé, tour coupé) : ses demandes
    /// n'attendent plus personne.
    pub(crate) fn at_rest(mut self) -> Self {
        self.requests.clear();
        self.step = None;
        self.since = None;
        self
    }

    pub(crate) fn to_json(&self) -> Value {
        json!({
            "requests": self.requests,
            "paused": self.paused,
            "failure": self.failure,
            "repliedAt": self.replied_at,
            "excerpt": self.excerpt,
            "step": self.step,
            "since": self.since,
        })
    }
}

/// Le téléphone relit la liste souvent, et presque aucun chat n'a changé entre
/// deux lectures : chaque réponse reste valable tant que le journal ne bouge pas.
#[derive(Default)]
pub(crate) struct AttentionCache(Mutex<HashMap<String, (JournalRevision, Attention)>>);

impl AttentionCache {
    pub(crate) fn read(&self, journal: &HarnessJournal, thread_id: &str) -> Attention {
        let Some(revision) = journal.revision(thread_id) else { return Attention::default() };
        let known = || self.0.lock().unwrap_or_else(|error| error.into_inner());
        if let Some((seen, attention)) = known().get(thread_id) {
            if *seen == revision { return attention.clone(); }
        }
        let attention = scan(journal.newest_first(thread_id));
        known().insert(thread_id.to_string(), (revision, attention.clone()));
        attention
    }

    /// Oublie les chats supprimés.
    pub(crate) fn keep(&self, ids: &HashSet<String>) {
        self.0.lock().unwrap_or_else(|error| error.into_inner()).retain(|id, _| ids.contains(id));
    }
}

/// `events` : du plus récent au plus ancien.
fn scan(events: impl Iterator<Item = Value>) -> Attention {
    let mut found = Attention::default();
    let mut ended = false;
    let mut turn: Option<String> = None;
    let mut settled = HashSet::new();
    for event in events.take(SCAN_LIMIT) {
        let kind = event["kind"].as_str().unwrap_or_default();
        let of = event.pointer("/meta/turnId").and_then(Value::as_str);
        if turn.is_none() { turn = of.map(str::to_string); }
        match kind {
            // Le message qui a lancé le tour. Un message ajouté en cours de
            // route porte le même tour : ce qui attendait avant lui attend encore.
            "user" => {
                let same = of.is_some() && of == turn.as_deref();
                if same || found.since.is_none() { found.since = stamp(&event).or(found.since); }
                if ended || !same { break; }
            }
            "done" | "error" if !ended => {
                ended = true;
                found.replied_at = stamp(&event);
                found.failure = failure(&event);
            }
            "text" if found.excerpt.is_none() => found.excerpt = excerpt(event["text"].as_str().unwrap_or("")),
            "interaction" if !ended => {
                let id = event["requestId"].as_str().unwrap_or_default().to_string();
                if settled.insert(id) && event["state"] == "pending" && found.requests.len() < MAX_REQUESTS {
                    found.requests.push(request(&event));
                }
            }
            "agent_message" if event["direction"] == "sent" && event["status"] == "paused" => {
                let name = event["peerTitle"].as_str().map(|title| title.split(" · ").next().unwrap_or(title))
                    .or(event["peerProvider"].as_str()).unwrap_or("Spécialiste");
                found.paused = Some(name.to_string());
            }
            "tool" | "tool_update" if !ended && found.step.is_none() => found.step = step(&event),
            _ => {}
        }
    }
    found.requests.reverse();
    if ended { found.since = None; found.step = None; }
    found
}

fn stamp(event: &Value) -> Option<i64> {
    event["ts"].as_i64().or_else(|| event.pointer("/meta/ts").and_then(Value::as_i64))
}

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max { return text.to_string(); }
    let mut short: String = text.chars().take(max).collect();
    short.push('…');
    short
}

fn request(event: &Value) -> Value {
    let mut out = Map::new();
    for key in REQUEST_FIELDS {
        if let Some(value) = event.get(*key).filter(|value| !value.is_null()) { out.insert((*key).into(), value.clone()); }
    }
    for key in ["detail", "reason", "markdown"] {
        if let Some(text) = event[key].as_str().filter(|text| !text.trim().is_empty()) { out.insert(key.into(), json!(cut(text, MAX_TEXT))); }
    }
    if let Some(preview) = event.get("preview").filter(|value| !value.is_null() && value.to_string().len() <= MAX_PREVIEW) {
        out.insert("preview".into(), preview.clone());
    }
    out.insert("at".into(), json!(stamp(event)));
    Value::Object(out)
}

/// Les noms qui commencent par `__` sont des avis d'Atelier, pas des gestes.
fn step(event: &Value) -> Option<Value> {
    let name = event["name"].as_str().filter(|name| !name.starts_with("__"))?;
    Some(json!({"name": name, "title": event["title"].as_str().map(|text| cut(text, 200)),
        "detail": event["detail"].as_str().map(|text| cut(text, 200)), "at": stamp(event)}))
}

/// `None` : la réponse est allée au bout, ou tu l'as arrêtée (`turnEnd.ts`).
fn failure(event: &Value) -> Option<String> {
    let error = event["kind"] == "error";
    let message = event[if error { "message" } else { "result" }].as_str().unwrap_or("").trim();
    let asked = event["stopped"].as_bool().unwrap_or_else(|| {
        let lower = message.to_lowercase();
        ["interrupted", "interrupted by user", "tour interrompu"].contains(&lower.as_str())
            || lower.starts_with("[request interrupted by user") || lower.starts_with("annulation demandée")
    });
    if asked || (!error && event["ok"] != false) { return None; }
    if event["cause"] == "app_closed" { return Some("Atelier s’est fermé pendant la réponse.".into()); }
    let first = message.lines().next().unwrap_or("").trim();
    Some(if first.is_empty() { "La réponse s’est interrompue.".into() } else { cut(first, 200) })
}

/// Première phrase lisible d'une réponse : ni titre, ni tableau, ni code.
fn excerpt(text: &str) -> Option<String> {
    let mut fenced = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with("```") || line.starts_with("~~~") { fenced = !fenced; continue; }
        if fenced || line.is_empty() || line.starts_with(['#', '|', '<', '$']) || line.starts_with("![") { continue; }
        if line.chars().all(|c| "-*_= ".contains(c)) { continue; }
        let line = line.trim_start_matches(['>', ' ']);
        let line = line.strip_prefix("- ").or(line.strip_prefix("* ")).unwrap_or(line);
        let plain = plain(line);
        if !plain.is_empty() { return Some(cut(&plain, MAX_EXCERPT)); }
    }
    None
}

/// Retire le gras, le code et l'adresse des liens ; garde les mots.
fn plain(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(start) = rest.find('[') {
        let link = rest[start..].find("](").and_then(|middle| {
            let label = &rest[start + 1..start + middle];
            let end = rest[start + middle..].find(')')?;
            (!label.contains('[')).then_some((label, start + middle + end + 1))
        });
        let Some((label, end)) = link else {
            out.push_str(&rest[..=start]);
            rest = &rest[start + 1..];
            continue;
        };
        out.push_str(&rest[..start]);
        out.push_str(label);
        rest = &rest[end..];
    }
    out.push_str(rest);
    out.replace("**", "").replace("__", "").replace('`', "").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(mut event: Value, turn: &str, ts: i64) -> Value {
        event["meta"] = json!({"turnId": turn, "ts": ts});
        event
    }
    /// Écrits dans l'ordre, lus à rebours comme dans le journal.
    fn read(events: Vec<Value>) -> Attention { scan(events.into_iter().rev()) }

    #[test]
    fn a_pending_request_carries_what_is_needed_to_answer() {
        let seen = read(vec![
            at(json!({"kind":"user","text":"Trace"}), "t1", 10),
            at(json!({"kind":"interaction","requestId":"int-1","interactionType":"approval","state":"pending",
                "title":"Exécution de commande","detail":"python trace.py","choices":[{"optionId":"allow","label":"Oui"}],
                "itemId":"toolu_1"}), "t1", 20),
        ]);
        assert_eq!(seen.requests.len(), 1);
        assert_eq!(seen.requests[0]["detail"], "python trace.py");
        assert_eq!(seen.requests[0]["choices"][0]["optionId"], "allow");
        assert_eq!(seen.requests[0]["at"], 20);
        assert!(seen.requests[0].get("itemId").is_none());
        assert_eq!(seen.since, Some(10));
    }

    #[test]
    fn an_answered_or_outlived_request_no_longer_waits() {
        let ask = |id: &str, state: &str| json!({"kind":"interaction","requestId":id,"interactionType":"approval","state":state,"title":"Lire"});
        let answered = read(vec![
            at(json!({"kind":"user","text":"a"}), "t1", 1), at(ask("int-1", "pending"), "t1", 2),
            at(ask("int-2", "pending"), "t1", 3), at(ask("int-1", "answered"), "t1", 4),
        ]);
        assert_eq!(answered.requests.iter().map(|r| r["requestId"].as_str().unwrap()).collect::<Vec<_>>(), ["int-2"]);
        let over = read(vec![
            at(json!({"kind":"user","text":"a"}), "t1", 1), at(ask("int-1", "pending"), "t1", 2),
            at(json!({"kind":"done","ok":true}), "t1", 5),
        ]);
        assert!(over.requests.is_empty());
        assert_eq!((over.replied_at, over.since), (Some(5), None));
    }

    #[test]
    fn a_message_added_on_the_way_does_not_hide_the_request() {
        let seen = read(vec![
            at(json!({"kind":"user","text":"a"}), "t1", 1),
            at(json!({"kind":"interaction","requestId":"int-1","interactionType":"user_input","state":"pending","title":"Claude a une question"}), "t1", 2),
            at(json!({"kind":"user","text":"et aussi"}), "t1", 3),
        ]);
        assert_eq!(seen.requests.len(), 1);
        assert_eq!(seen.since, Some(1));
    }

    #[test]
    fn requests_come_oldest_first_and_long_previews_stay_on_the_mac() {
        let ask = |id: &str, size: usize| json!({"kind":"interaction","requestId":id,"interactionType":"approval","state":"pending",
            "title":"Modification de fichiers","preview":{"path":"a.py","oldText":"","newText":"x".repeat(size)}});
        let seen = read(vec![at(ask("int-1", 10), "t1", 1), at(ask("int-2", 100_000), "t1", 2)]);
        assert_eq!(seen.requests[0]["requestId"], "int-1");
        assert!(seen.requests[0].get("preview").is_some());
        assert!(seen.requests[1].get("preview").is_none());
    }

    #[test]
    fn the_last_reply_is_summed_up_in_one_plain_line() {
        let seen = read(vec![
            at(json!({"kind":"user","text":"Résume"}), "t1", 1),
            at(json!({"kind":"text","text":"## Résumé\n\n| a | b |\n\nLe **résumé** tient en [248 mots](x.md), dans `resume.md`.\nSuite."}), "t1", 2),
            at(json!({"kind":"done","ok":true}), "t1", 3),
        ]);
        assert_eq!(seen.excerpt.as_deref(), Some("Le résumé tient en 248 mots, dans resume.md."));
        assert_eq!(excerpt("- [ ] à faire").as_deref(), Some("[ ] à faire"));
        assert_eq!(excerpt("```\ncode\n```"), None);
        assert_eq!(excerpt(&"é".repeat(400)).unwrap().chars().count(), MAX_EXCERPT + 1);
    }

    #[test]
    fn a_failure_is_told_and_an_asked_stop_is_not() {
        let end = |event: Value| read(vec![at(json!({"kind":"user","text":"a"}), "t1", 1), at(event, "t1", 2)]).failure;
        assert_eq!(end(json!({"kind":"error","message":"réseau coupé\ndétail"})).as_deref(), Some("réseau coupé"));
        assert_eq!(end(json!({"kind":"error","message":"tour interrompu"})), None);
        assert_eq!(end(json!({"kind":"error","message":"x","stopped":true})), None);
        assert_eq!(end(json!({"kind":"done","ok":true,"result":"fini"})), None);
        assert!(end(json!({"kind":"done","ok":false})).is_some());
    }

    #[test]
    fn the_running_step_skips_notices() {
        let seen = read(vec![
            at(json!({"kind":"user","text":"a"}), "t1", 1),
            at(json!({"kind":"tool","name":"Read","detail":"a.py"}), "t1", 2),
            at(json!({"kind":"tool","name":"__notice","detail":"avis"}), "t1", 3),
        ]);
        assert_eq!(seen.step.unwrap()["name"], "Read");
    }

    #[test]
    fn a_specialist_out_of_exchanges_waits_after_the_turn() {
        let seen = read(vec![
            at(json!({"kind":"user","text":"a"}), "t1", 1),
            at(json!({"kind":"agent_message","direction":"sent","status":"paused","peerTitle":"Relecteur · Claude"}), "t1", 2),
            at(json!({"kind":"done","ok":true}), "t1", 3),
        ]);
        assert_eq!(seen.paused.as_deref(), Some("Relecteur"));
    }
}
