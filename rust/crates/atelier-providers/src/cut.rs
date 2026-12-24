//! Un chat s'arrête plus tôt : on revient avant un message, ou l'on en tire une
//! branche. La session de l'agent s'arrête au même endroit, sinon il se souvient
//! de ce que le chat ne montre plus.

use serde_json::Value;

/// Reprendre une session sans l'écraser : la suite va dans une copie.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Fork {
    /// Où elle s'arrête : le dernier message (Claude) ou le dernier tour (Codex)
    /// qu'elle garde. `None` : tout.
    pub at: Option<String>,
    /// Codex : elle garde l'objectif du chat.
    pub goal: bool,
}

/// Un chat coupé en deux : les événements bruts de son journal, dans l'ordre.
pub struct Cut<'a> {
    pub kept: &'a [Value],
    pub removed: &'a [Value],
    /// Le chat d'origine continue de son côté : sa session doit rester intacte.
    pub branch: bool,
}

/// La session d'un agent, arrêtée au même endroit que le chat.
#[derive(Debug, PartialEq, Eq)]
pub struct Resume {
    pub session_id: String,
    pub fork: Option<Fork>,
    /// Messages que le chat garde et que cette session n'a pas.
    pub missing: Vec<String>,
}

/// Identité d'un message, la même partout où le journal l'inscrit : un message
/// qui attend y passe deux fois, une demande d'un autre agent à chaque étape de
/// sa remise.
pub fn identity(event: &Value) -> Option<String> {
    if let Some(id) = event["messageId"].as_str().filter(|_| event["kind"] == "agent_message") {
        return Some(format!("agent:{id}"));
    }
    let meta = &event["meta"];
    meta["messageId"].as_str().or(meta["eventId"].as_str()).map(str::to_string)
}

/// Un message adressé à l'agent, de la personne ou d'un autre agent. Sans réponse
/// à lui, il n'est pas encore remis.
pub(crate) fn addressed(event: &Value) -> bool {
    let received = event["kind"] == "agent_message" && event["direction"] == "received";
    (received || event["kind"] == "user") && event["meta"]["turnId"].is_string()
}

/// Une réponse, ou ce qu'elle fait.
pub(crate) fn spoken(event: &Value) -> bool {
    matches!(event["kind"].as_str(), Some("text" | "proposed_plan" | "tool_update" | "edit")) || event["name"] == "__compacted"
}

/// Les messages adressés à l'agent dans ces événements, une fois chacun.
pub(crate) fn messages<'a>(events: impl IntoIterator<Item = &'a Value>) -> Vec<String> {
    let mut ids = Vec::new();
    for event in events.into_iter().filter(|event| addressed(event)) {
        if let Some(id) = identity(event).filter(|id| !ids.contains(id)) {
            ids.push(id);
        }
    }
    ids
}
