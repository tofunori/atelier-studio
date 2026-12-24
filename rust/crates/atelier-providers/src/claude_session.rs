//! Les messages de la personne et la session de Claude Code : lesquels a-t-elle
//! lus, et jusqu'où va-t-elle ?
//!
//! Un message écrit au CLI n'est pas encore lu : il le prend entre deux outils ou
//! après sa réponse, et un Stop, un échec ou un plantage passent parfois avant.
//! Chaque texte, outil et fin du chat porte donc une marque `session` :
//! - `at`, le dernier message que le CLI a écrit dans sa session, et `read`, les
//!   messages de la personne qu'elle contient à cet endroit ;
//! - `unread`, sur une fin : ceux qu'il n'a pas lus, à redonner avec le suivant.
//!
//! Revenir en arrière ou bifurquer reprend la session à ce point, dans une copie.
//! Contrat sondé sur le CLI 2.1.357 (2026-12-23) :
//! - `--fork-session --resume-session-at <uuid>` s'arrête exactement là, outils
//!   compris, et la copie garde les identifiants des messages ;
//! - un message pris en route n'a pas le sien dans la session : seuls les
//!   messages du CLI font un point ;
//! - au Stop, le CLI répondrait encore à un message en attente
//!   (`cancel_async_message` le lui retire).

use crate::cut::{messages, Cut, Fork, Resume};
use serde_json::{json, Map, Value};

const RETRAIT: &str = "atelier-retrait-";

struct Envoye {
    uuid: String,
    /// `None` hors d'un chat : personne ne le redonnera.
    id: Option<String>,
}

#[derive(Default)]
pub(crate) struct Messages {
    /// Écrits, pas encore pris, dans l'ordre.
    attendent: Vec<Envoye>,
    /// Pris depuis le dernier point.
    pris: Vec<String>,
    /// Dans la session au dernier point.
    lus: Vec<String>,
    /// Retirés par un Stop.
    retires: Vec<String>,
    at: Option<String>,
    /// Le message qui ouvre la réponse est pris.
    commence: bool,
    /// Le CLI rejoue les messages qu'il prend (`--replay-user-messages`). Un CLI
    /// trop ancien n'en dit rien : ses messages ne retiennent pas la réponse.
    rejoue: bool,
    arrete: bool,
}

impl Messages {
    /// Le message qui ouvre la réponse, noté avant d'être écrit.
    pub(crate) fn ouvre(&mut self, uuid: &str, id: Option<String>) {
        self.attendent.push(Envoye { uuid: uuid.into(), id });
    }

    /// Un message ajouté pendant la réponse. `false` après un Stop : il ouvrira
    /// la suivante.
    pub(crate) fn ajoute(&mut self, uuid: &str, id: &str) -> bool {
        if !self.arrete {
            self.ouvre(uuid, Some(id.into()));
        }
        !self.arrete
    }

    /// Il n'a pas pu être écrit : Atelier le garde.
    pub(crate) fn reprend(&mut self, uuid: &str) {
        self.attendent.retain(|envoye| envoye.uuid != uuid);
    }

    /// La session est ouverte : elle contient le message qui ouvre la réponse.
    pub(crate) fn commence(&mut self) {
        if !self.commence && !self.attendent.is_empty() {
            self.prend(1);
        }
    }

    /// Le CLI prend les messages dans l'ordre : ceux d'avant le sont aussi.
    pub(crate) fn rejoue(&mut self, uuid: &str) {
        self.rejoue = true;
        if let Some(rang) = self.attendent.iter().position(|envoye| envoye.uuid == uuid) {
            self.prend(rang + 1);
        }
    }

    fn prend(&mut self, combien: usize) {
        self.commence = true;
        self.pris.extend(self.attendent.drain(..combien).filter_map(|envoye| envoye.id));
    }

    /// Le CLI vient d'écrire ce message dans sa session.
    pub(crate) fn avance(&mut self, at: String) {
        self.at = Some(at);
        self.lus.append(&mut self.pris);
    }

    /// Le CLI y répondra de lui-même après son `result`.
    pub(crate) fn attend(&self) -> bool {
        self.rejoue && !self.attendent.is_empty()
    }

    /// Stop : plus rien n'entre, et chaque message ajouté qui attend est retiré au
    /// CLI. Celui qui ouvre la réponse reste, sans quoi il ne conclurait rien.
    pub(crate) fn arrete(&mut self) -> Vec<Value> {
        self.arrete = true;
        let ajoutes = self.attendent.iter().skip(usize::from(!self.commence));
        ajoutes
            .map(|envoye| {
                json!({
                    "type": "control_request",
                    "request_id": format!("{RETRAIT}{}", envoye.uuid),
                    "request": {"subtype": "cancel_async_message", "message_uuid": envoye.uuid},
                })
            })
            .collect()
    }

    /// Lit une ligne du CLI avant le reste. `true` : elle répond à un retrait. Un
    /// retrait refusé ne dit rien de plus : le message est pris (le CLI le
    /// rejoue), ou il attend encore.
    pub(crate) fn repond(&mut self, ligne: &str) -> bool {
        if !ligne.contains(RETRAIT) {
            return false;
        }
        let Ok(message) = serde_json::from_str::<Value>(ligne) else { return false };
        let reponse = &message["response"];
        let Some(uuid) = reponse["request_id"].as_str().and_then(|id| id.strip_prefix(RETRAIT)) else {
            return false;
        };
        if reponse["response"]["cancelled"] == true {
            if let Some(rang) = self.attendent.iter().position(|envoye| envoye.uuid == uuid) {
                self.retires.extend(self.attendent.remove(rang).id);
            }
        }
        true
    }

    /// Écrit sur un événement du chat où en est la session. Dans le doute, un
    /// message est dit non lu : le redonner est sans danger, le perdre non.
    pub(crate) fn marque(&self, event: &mut Value) {
        let fin = matches!(event["kind"].as_str(), Some("done" | "error"));
        if !fin && !matches!(event["kind"].as_str(), Some("text" | "tool_update")) {
            return;
        }
        let mut session = Map::new();
        if let Some(at) = &self.at {
            session.insert("at".into(), json!(at));
            session.insert("read".into(), json!(self.lus));
        }
        if fin {
            let attendent = self.attendent.iter().filter_map(|envoye| envoye.id.as_ref());
            session.insert("unread".into(), self.retires.iter().chain(attendent).cloned().collect());
        }
        if !session.is_empty() {
            event["session"] = session.into();
        }
    }
}

/// La session d'un chat, arrêtée au même endroit que lui. `None` : aucun point
/// connu, le chat lui redonnera son historique.
pub(crate) fn jusqu_ici(session_id: &str, cut: &Cut<'_>) -> Option<Resume> {
    let reprise = |at, missing| Resume { session_id: session_id.into(), fork: Some(Fork { at, goal: false }), missing };
    // Une autre session s'est ouverte depuis : celle du chat ne contient pas ce
    // qui la précède.
    let change = |event: &Value| matches!(event["name"].as_str(), Some("__session-restored" | "__session-cleared"));
    if cut.removed.iter().any(change) {
        return None;
    }
    let limite = cut.kept.iter().rposition(|event| {
        // Un texte sans marque : écrit avant qu'elles existent, ou par un autre agent.
        event["session"]["at"].is_string() || matches!(event["kind"].as_str(), Some("text" | "proposed_plan")) || change(event)
    });
    let marque = limite.and_then(|rang| Some((rang, &cut.kept[rang], cut.kept[rang]["session"]["at"].as_str()?)));
    let Some((rang, event, at)) = marque else {
        // Rien ne s'est dit après la branche : la session entière est à elle.
        let dit = |event: &Value| matches!(event["kind"].as_str(), Some("text" | "proposed_plan" | "tool_update" | "user" | "agent_message"));
        return (cut.branch && !cut.removed.iter().any(dit)).then(|| reprise(None, Vec::new()));
    };
    // Du même tour, un message ajouté peut attendre encore à cet endroit.
    let tour = &event["meta"]["turnId"];
    let concernes = cut.kept.iter().enumerate().filter(|(i, autre)| *i > rang || autre["meta"]["turnId"] == *tour);
    let lus = event["session"]["read"].as_array();
    let missing = messages(concernes.map(|(_, event)| event))
        .into_iter()
        .filter(|id| !lus.is_some_and(|lus| lus.iter().any(|lu| lu == id)))
        .collect();
    Some(reprise(Some(at.into()), missing))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn marque(messages: &Messages, kind: &str) -> Value {
        let mut event = json!({"kind": kind});
        messages.marque(&mut event);
        event["session"].take()
    }

    /// Une réponse ouverte par `m1`, déjà au travail (`a1`).
    fn au_travail() -> Messages {
        let mut messages = Messages::default();
        messages.ouvre("u1", Some("m1".into()));
        messages.commence();
        messages.rejoue("u1");
        messages.avance("a1".into());
        messages
    }

    #[test]
    fn un_message_n_est_lu_qu_une_fois_dans_la_session() {
        let mut messages = Messages::default();
        messages.ouvre("u1", Some("m1".into()));
        assert_eq!(marque(&messages, "text"), Value::Null, "rien à en dire");
        assert_eq!(marque(&messages, "error"), json!({"unread": ["m1"]}));

        // Le CLI rejoue le premier message bien après l'avoir pris.
        messages.commence();
        assert_eq!(marque(&messages, "error"), json!({"unread": []}));
        messages.avance("a1".into());
        messages.rejoue("u1");
        assert_eq!(marque(&messages, "text"), json!({"at": "a1", "read": ["m1"]}));
        assert_eq!(marque(&messages, "thinking"), Value::Null);

        assert!(messages.ajoute("u2", "m2"));
        assert!(messages.attend());
        assert_eq!(marque(&messages, "tool_update"), json!({"at": "a1", "read": ["m1"]}));
        assert_eq!(marque(&messages, "done"), json!({"at": "a1", "read": ["m1"], "unread": ["m2"]}));

        // Pris, mais la session s'arrête encore avant lui.
        messages.rejoue("u2");
        assert!(!messages.attend());
        assert_eq!(marque(&messages, "done"), json!({"at": "a1", "read": ["m1"], "unread": []}));
        messages.avance("a2".into());
        assert_eq!(marque(&messages, "text"), json!({"at": "a2", "read": ["m1", "m2"]}));
    }

    #[test]
    fn un_stop_retire_les_messages_ajoutes_et_n_en_prend_plus() {
        let mut messages = au_travail();
        messages.ajoute("u2", "m2");
        messages.ajoute("u3", "m3");
        let retraits = messages.arrete();
        assert_eq!(retraits[0]["request"], json!({"subtype": "cancel_async_message", "message_uuid": "u2"}));
        assert_eq!(retraits.len(), 2);
        assert!(!messages.ajoute("u4", "m4"), "il ouvrira la réponse suivante");

        let reponse = |rang: usize, retire: bool| {
            json!({"type": "control_response", "response": {"subtype": "success",
                "request_id": retraits[rang]["request_id"], "response": {"cancelled": retire}}})
            .to_string()
        };
        assert!(messages.repond(&reponse(0, true)));
        assert!(messages.repond(&reponse(1, false)), "elle ne regarde personne d'autre");
        assert!(messages.attend(), "m3 n'est ni retiré ni pris");
        assert_eq!(marque(&messages, "error")["unread"], json!(["m2", "m3"]));

        assert!(!messages.repond(r#"{"type":"control_response","response":{"request_id":"autre"}}"#));
        assert!(!messages.repond(r#"{"type":"user","message":{"content":"atelier-retrait-u3"}}"#));
    }

    #[test]
    fn un_stop_avant_le_debut_garde_le_message_qui_ouvre() {
        let mut messages = Messages::default();
        messages.ouvre("u1", Some("m1".into()));
        assert!(messages.arrete().is_empty());
        assert_eq!(marque(&messages, "error"), json!({"unread": ["m1"]}));
    }

    #[test]
    fn un_message_non_ecrit_n_attend_pas() {
        let mut messages = au_travail();
        messages.ajoute("u2", "m2");
        messages.reprend("u2");
        assert!(!messages.attend());
        assert_eq!(marque(&messages, "done")["unread"], json!([]));
    }

    fn event(kind: &str, tour: &str, id: &str) -> Value {
        json!({"kind": kind, "meta": {"turnId": tour, "eventId": id}})
    }

    fn a(mut event: Value, at: &str, lus: &[&str]) -> Value {
        event["session"] = json!({"at": at, "read": lus});
        event
    }

    fn coupe(events: &[Value], rang: usize, branch: bool) -> Option<Resume> {
        let (kept, removed) = events.split_at(rang);
        jusqu_ici("s", &Cut { kept, removed, branch })
    }

    fn point(at: &str, missing: &[&str]) -> Option<Resume> {
        let missing = missing.iter().map(|id| id.to_string()).collect();
        Some(Resume { session_id: "s".into(), fork: Some(Fork { at: Some(at.into()), goal: false }), missing })
    }

    #[test]
    fn la_session_s_arrete_avec_le_chat() {
        let events = [
            event("user", "t1", "m1"),
            a(event("tool_update", "t1", "e2"), "a1", &["m1"]),
            event("user", "t1", "m2"),
            a(event("text", "t1", "e4"), "a2", &["m1"]),
            event("edit", "t1", "e5"),
            a(event("done", "t1", "e6"), "a3", &["m1", "m2"]),
            event("user", "t2", "m3"),
            // Refusé avant le début : rien n'est allé à la session.
            json!({"kind": "error", "session": {"unread": ["m3"]}, "meta": {"turnId": "t2", "eventId": "e8"}}),
            event("user", "t3", "m4"),
            a(event("text", "t3", "e10"), "a4", &["m4"]),
        ];
        assert_eq!(coupe(&events, 9, false), point("a3", &["m3", "m4"]), "ce qui n'a pas été lu manque");
        assert_eq!(coupe(&events, 8, false), point("a3", &["m3"]));
        assert_eq!(coupe(&events, 6, false), point("a3", &[]));
        assert_eq!(coupe(&events, 5, true), point("a2", &["m2"]), "ajouté avant ce texte, lu après");
        assert_eq!(coupe(&events, 2, true), point("a1", &[]));
        assert_eq!(coupe(&events, 1, false), None, "la session ne contient encore rien");
    }

    #[test]
    fn sans_point_connu_la_session_entiere_ou_rien() {
        let ancien = [event("user", "t1", "m1"), event("text", "t1", "e2"), event("done", "t1", "e3"), event("user", "t2", "m2")];
        let entiere = Resume { session_id: "s".into(), fork: Some(Fork::default()), missing: vec![] };
        assert_eq!(coupe(&ancien[..3], 3, true), Some(entiere));
        assert_eq!(coupe(&ancien, 3, true), None, "la suite est dans la session");
        assert_eq!(coupe(&ancien, 3, false), None);

        // Un texte sans marque après un texte marqué : la session ne s'arrête
        // plus où la marque le dit.
        let melange = [a(event("text", "t1", "e1"), "a1", &[]), event("text", "t2", "e2"), event("user", "t3", "m3")];
        assert_eq!(coupe(&melange, 2, false), None);
        assert_eq!(coupe(&melange, 1, false), point("a1", &[]));
    }

    #[test]
    fn une_autre_session_ouverte_depuis_ne_sert_pas() {
        let restauree = json!({"kind": "tool", "name": "__session-restored", "meta": {"turnId": "t2"}});
        let events = [
            a(event("text", "t1", "e1"), "a1", &[]),
            event("user", "t2", "m2"),
            restauree,
            a(event("text", "t2", "e4"), "b1", &["m2"]),
            event("user", "t3", "m3"),
        ];
        assert_eq!(coupe(&events, 1, false), None);
        assert_eq!(coupe(&events, 3, false), None);
        assert_eq!(coupe(&events, 4, false), point("b1", &[]));
    }
}

#[cfg(all(test, unix))]
#[path = "claude_messages_tests.rs"]
mod messages_tests;
