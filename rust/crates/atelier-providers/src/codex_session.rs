//! Les messages de la personne et la session de Codex : lesquels a-t-elle lus, et
//! à quel tour s'arrête-t-elle avec le chat ?
//!
//! Contrat sondé sur Codex 0.180.0 (2026-12-23) :
//! - `turn/start` et `turn/steer` prennent l'identité d'un message
//!   (`clientUserMessageId`). Codex la redit quand il le lit (`userMessage`,
//!   `clientId`) et la garde dans sa session, copiée ou relue plus tard ;
//! - un message accepté par `turn/steer`, puis devancé par un Stop, n'y entre
//!   jamais ;
//! - une copie s'arrête à la fin d'un tour, jamais au milieu (`lastTurnId`). Ses
//!   serveurs MCP se donnent en la faisant : la reprendre n'en ajoute aucun.

use crate::cut::{addressed, identity, Cut, Fork, Resume};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

/// Les messages donnés à Codex pendant une réponse, et ceux qu'il a lus.
#[derive(Default)]
pub(crate) struct Lectures {
    donnes: Vec<String>,
    lus: Vec<String>,
    /// Il a lu un message sans dire lequel : version trop ancienne.
    anonyme: bool,
}

impl Lectures {
    /// À noter avant la demande : Codex peut finir sans y avoir répondu.
    pub(crate) fn donne(&mut self, id: &str) {
        self.donnes.push(id.into());
    }

    /// Refusé : Atelier le garde.
    pub(crate) fn reprend(&mut self, id: &str) {
        self.donnes.retain(|donne| donne != id);
    }

    /// Un élément du tour. Codex annonce ainsi chaque message qu'il lit.
    pub(crate) fn lit(&mut self, item: &Value) {
        if item["type"] == "userMessage" {
            match item["clientId"].as_str() {
                Some(id) => self.lus.push(id.into()),
                None => self.anonyme = true,
            }
        }
    }

    /// Écrit sur la fin d'une réponse les messages qu'il n'a pas lus. Dans le
    /// doute, ils sont dits non lus : les redonner est sans danger, les perdre non.
    pub(crate) fn marque(&self, fin: &mut Value) {
        let muet = self.lus.is_empty() && (self.anonyme || fin["ok"] == true);
        if !muet {
            let restent = self.donnes.iter().filter(|id| !self.lus.contains(id));
            fin["session"] = json!({"unread": restent.collect::<Vec<_>>()});
        }
    }
}

/// Où un événement du chat se trouve dans la session.
#[derive(Clone, Copy, PartialEq)]
enum Place {
    Tour(usize),
    /// Codex ne l'a jamais lu.
    Absent,
    /// Pas dans cette session : un autre agent, ou une session perdue depuis.
    Ailleurs,
}

struct Session<'a> {
    /// Rang de chaque tour natif, et s'il contient un message sans identité :
    /// envoyé avant qu'Atelier la donne, ou hors d'Atelier.
    tours: HashMap<&'a str, (usize, bool)>,
    lus: HashMap<&'a str, usize>,
    /// Premier tour natif de chaque réponse du chat. `None` : elle n'en a pas.
    reponses: HashMap<&'a str, Option<&'a str>>,
}

fn dit(event: &Value) -> bool {
    matches!(event["kind"].as_str(), Some("text" | "proposed_plan" | "tool_update" | "edit")) || event["name"] == "__compacted"
}

impl<'a> Session<'a> {
    fn new(turns: &'a [Value], events: impl Iterator<Item = &'a Value>) -> Self {
        let mut session = Session { tours: HashMap::new(), lus: HashMap::new(), reponses: HashMap::new() };
        for (rang, turn) in turns.iter().enumerate() {
            let messages = turn["items"].as_array().into_iter().flatten().filter(|item| item["type"] == "userMessage");
            let mut anonyme = false;
            for message in messages {
                match message["clientId"].as_str() {
                    Some(id) => _ = session.lus.insert(id, rang),
                    None => anonyme = true,
                }
            }
            session.tours.insert(turn["id"].as_str().unwrap_or_default(), (rang, anonyme));
        }
        for event in events {
            let meta = &event["meta"];
            let natif = meta["nativeTurnId"].as_str();
            if let Some(reponse) = meta["turnId"].as_str().filter(|_| natif.is_some() || dit(event)) {
                let premier = session.reponses.entry(reponse).or_default();
                *premier = premier.or(natif);
            }
        }
        session
    }

    fn message(&self, id: &str, reponse: &str, natif: Option<&str>) -> Place {
        if let Some(rang) = self.lus.get(id) {
            return Place::Tour(*rang);
        }
        let premier = self.reponses.get(reponse);
        match natif.or(premier.copied().flatten()).map(|natif| self.tours.get(natif)) {
            Some(Some((rang, true))) => Place::Tour(*rang),
            Some(Some((_, false))) => Place::Absent,
            Some(None) => Place::Ailleurs,
            None if premier.is_some() => Place::Ailleurs,
            None => Place::Absent,
        }
    }

    /// Un message qui a attendu est inscrit deux fois : la dernière compte.
    fn places(&self, events: &[Value]) -> Vec<(Place, Option<String>)> {
        let mut vus = HashSet::new();
        let place = |event: &Value| {
            let reponse = event["meta"]["turnId"].as_str()?;
            let natif = event["meta"]["nativeTurnId"].as_str();
            if addressed(event) {
                let id = identity(event).filter(|id| vus.insert(id.clone()))?;
                return Some((self.message(&id, reponse, natif), Some(id)));
            }
            let tour = natif.and_then(|natif| self.tours.get(natif));
            dit(event).then(|| (tour.map_or(Place::Ailleurs, |(rang, _)| Place::Tour(*rang)), None))
        };
        let mut places: Vec<_> = events.iter().rev().filter_map(place).collect();
        places.reverse();
        places
    }
}

/// La session d'un chat, arrêtée au même endroit que lui. `None` : elle ne sait
/// pas s'arrêter là, le chat lui redonnera son historique.
pub(crate) fn jusqu_ici(session_id: &str, turns: &[Value], cut: &Cut<'_>) -> Option<Resume> {
    let session = Session::new(turns, cut.kept.iter().chain(cut.removed));
    let (gardes, retires) = (session.places(cut.kept), session.places(cut.removed));
    if retires.iter().any(|(place, _)| *place == Place::Ailleurs) {
        return None;
    }
    let tour = |(place, _): &(Place, Option<String>)| match place {
        Place::Tour(rang) => Some(*rang),
        _ => None,
    };
    let en_cours = turns.iter().position(|turn| turn["status"] == "inProgress");
    let limite = retires.iter().filter_map(tour).chain(en_cours).min().unwrap_or(turns.len());
    // Un tour ne se coupe pas en deux.
    if gardes.iter().filter_map(tour).any(|rang| rang >= limite) {
        return None;
    }
    let dernier = turns[..limite].last()?["id"].as_str()?;
    let lus = gardes.iter().rposition(|(place, _)| *place != Place::Absent).map_or(0, |rang| rang + 1);
    // Une branche s'arrête toujours quelque part : le chat d'origine continue.
    let entiere = limite == turns.len() && !cut.branch;
    Some(Resume {
        session_id: session_id.into(),
        fork: (!entiere).then(|| Fork { at: Some(dernier.into()), goal: false }),
        missing: gardes.into_iter().skip(lus).filter_map(|(_, id)| id).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fin(lectures: &Lectures, ok: bool) -> Value {
        let mut fin = json!({"kind": "done", "ok": ok});
        lectures.marque(&mut fin);
        fin["session"].take()
    }

    fn lu(id: Option<&str>) -> Value {
        json!({"type": "userMessage", "clientId": id})
    }

    #[test]
    fn une_fin_dit_les_messages_que_codex_n_a_pas_lus() {
        let mut lectures = Lectures::default();
        lectures.donne("m1");
        assert_eq!(fin(&lectures, false), json!({"unread": ["m1"]}), "refusé avant le début");
        lectures.lit(&lu(Some("m1")));
        lectures.lit(&json!({"type": "agentMessage", "clientId": "m2"}));
        lectures.donne("m2");
        lectures.donne("m3");
        lectures.reprend("m3");
        assert_eq!(fin(&lectures, false), json!({"unread": ["m2"]}), "un Stop l'a devancé");
        lectures.lit(&lu(Some("m2")));
        assert_eq!(fin(&lectures, true), json!({"unread": []}));
    }

    #[test]
    fn un_codex_trop_ancien_ne_fait_rien_redonner() {
        let mut lectures = Lectures::default();
        lectures.donne("m1");
        assert_eq!(fin(&lectures, true), Value::Null, "il a répondu sans rien annoncer");
        lectures.lit(&lu(None));
        assert_eq!(fin(&lectures, true), Value::Null);
        assert_eq!(fin(&lectures, false), Value::Null);
    }

    fn turn(id: &str, messages: &[Option<&str>]) -> Value {
        let items: Vec<_> = messages.iter().map(|id| lu(*id)).chain([json!({"type": "agentMessage"})]).collect();
        json!({"id": id, "status": "completed", "items": items})
    }

    fn event(kind: &str, reponse: &str, id: &str, natif: &str) -> Value {
        let mut event = json!({"kind": kind, "meta": {"turnId": reponse, "eventId": id}});
        if !natif.is_empty() {
            event["meta"]["nativeTurnId"] = json!(natif);
        }
        event
    }

    fn coupe(turns: &[Value], events: &[Value], rang: usize, branch: bool) -> Option<Resume> {
        let (kept, removed) = events.split_at(rang);
        jusqu_ici("s", turns, &Cut { kept, removed, branch })
    }

    fn jusqu_a(at: Option<&str>, missing: &[&str]) -> Option<Resume> {
        let fork = at.map(|at| Fork { at: Some(at.into()), goal: false });
        Some(Resume { session_id: "s".into(), fork, missing: missing.iter().map(|id| id.to_string()).collect() })
    }

    #[test]
    fn la_session_s_arrete_au_tour_d_avant() {
        // `m2` a été ajouté pendant la première réponse, et lu.
        let turns = [turn("n1", &[Some("m1"), Some("m2")]), turn("compaction", &[]), turn("n2", &[Some("m3")])];
        let events = [
            event("user", "t1", "m1", ""),
            event("tool_update", "t1", "e2", "n1"),
            event("user", "t1", "m2", "n1"),
            event("text", "t1", "e4", "n1"),
            event("done", "t1", "e5", "n1"),
            event("user", "t2", "m3", ""),
            event("text", "t2", "e7", "n2"),
        ];
        assert_eq!(coupe(&turns, &events, 5, false), jusqu_a(Some("compaction"), &[]));
        assert_eq!(coupe(&turns, &events, 5, true), jusqu_a(Some("compaction"), &[]));
        assert_eq!(coupe(&turns, &events, 7, false), jusqu_a(None, &[]), "rien à retirer");
        assert_eq!(coupe(&turns, &events, 7, true), jusqu_a(Some("n2"), &[]), "la source continue de son côté");
        assert_eq!(coupe(&turns, &events, 2, false), None, "un tour ne se coupe pas en deux");
        assert_eq!(coupe(&turns, &events, 0, false), None, "il ne reste rien");
    }

    #[test]
    fn une_compaction_retiree_du_chat_l_est_de_la_session() {
        let turns = [turn("n1", &[Some("m1")]), turn("compaction", &[]), turn("n2", &[Some("m2")])];
        let mut compacte = event("tool", "t2", "e3", "compaction");
        compacte["name"] = json!("__compacted");
        let events =
            [event("user", "t1", "m1", ""), event("text", "t1", "e2", "n1"), compacte, event("user", "t3", "m2", ""), event("text", "t3", "e5", "n2")];
        assert_eq!(coupe(&turns, &events, 2, true), jusqu_a(Some("n1"), &[]));
        assert_eq!(coupe(&turns, &events, 3, true), jusqu_a(Some("compaction"), &[]));
    }

    #[test]
    fn un_message_jamais_lu_manque_et_ne_coupe_rien() {
        let turns = [turn("n1", &[Some("m1")]), turn("n2", &[Some("m4")])];
        let events = [
            event("user", "t1", "m1", ""),
            event("text", "t1", "e2", "n1"),
            // Ajouté puis devancé par un Stop.
            event("user", "t1", "m2", "n1"),
            event("done", "t1", "e4", "n1"),
            // Refusé avant le début.
            event("user", "t2", "m3", ""),
            event("error", "t2", "e6", ""),
            event("user", "t3", "m4", ""),
            event("text", "t3", "e8", "n2"),
        ];
        assert_eq!(coupe(&turns, &events, 6, false), jusqu_a(Some("n1"), &["m2", "m3"]));
        assert_eq!(coupe(&turns, &events, 8, false), jusqu_a(None, &[]), "ils ont été redonnés avec m4");
        assert_eq!(coupe(&turns[..1], &events[..6], 4, false), jusqu_a(None, &["m2"]), "m3 n'est pas dans la session");
        assert_eq!(coupe(&turns[..1], &events[..6], 2, false), jusqu_a(None, &[]));
    }

    #[test]
    fn un_message_qui_a_attendu_compte_a_sa_derniere_place() {
        let turns = [turn("n1", &[None]), turn("n2", &[None])];
        let deux_fois = |reponse, id, natif| {
            let mut event = event("user", reponse, id, natif);
            event["meta"]["messageId"] = json!("m2");
            event
        };
        let events = [
            event("user", "t1", "m1", ""),
            deux_fois("t1", "e2", "n1"),
            event("text", "t1", "e3", "n1"),
            deux_fois("t2", "e4", ""),
            event("text", "t2", "e5", "n2"),
        ];
        // Le journal coupe toutes ses inscriptions du même côté.
        let (gardes, retires) = ([events[0].clone(), events[2].clone()], [events[1].clone(), events[3].clone(), events[4].clone()]);
        let cut = Cut { kept: &gardes, removed: &retires, branch: false };
        assert_eq!(jusqu_ici("s", &turns, &cut), jusqu_a(Some("n1"), &[]));
    }

    #[test]
    fn un_ancien_chat_se_repere_par_ses_tours() {
        let turns = [turn("n1", &[None, None]), turn("n2", &[None])];
        let events = [
            event("user", "t1", "m1", ""),
            event("text", "t1", "e2", "n1"),
            event("user", "t2", "m2", ""),
            event("thinking", "t2", "e4", "n2"),
        ];
        assert_eq!(coupe(&turns, &events, 2, false), jusqu_a(Some("n1"), &[]));
        assert_eq!(coupe(&turns, &events, 4, true), jusqu_a(Some("n2"), &[]));
    }

    #[test]
    fn ce_qui_n_est_pas_dans_la_session_ne_s_y_coupe_pas() {
        let turns = [turn("n1", &[Some("m2")]), turn("n2", &[Some("m3")])];
        let events = [
            // Commencé avec un autre agent, puis repris par Codex.
            event("user", "t1", "m1", ""),
            event("text", "t1", "e2", ""),
            event("user", "t2", "m2", ""),
            event("text", "t2", "e4", "n1"),
            event("user", "t3", "m3", ""),
            event("text", "t3", "e6", "n2"),
        ];
        assert_eq!(coupe(&turns, &events, 4, false), jusqu_a(Some("n1"), &[]), "la session a reçu le début en texte");
        assert_eq!(coupe(&turns, &events, 2, false), None);
        assert_eq!(coupe(&turns, &events, 1, false), None);
        // Codex a perdu sa session depuis : l'ancienne réponse n'est pas dans la nouvelle.
        assert_eq!(coupe(&turns[1..], &events, 2, false), None);
    }

    #[test]
    fn une_branche_n_emporte_pas_la_reponse_en_cours() {
        let mut turns = [turn("n1", &[Some("m1")]), turn("n2", &[Some("m2")])];
        turns[1]["status"] = json!("inProgress");
        let events = [
            event("user", "t1", "m1", ""),
            event("text", "t1", "e2", "n1"),
            event("user", "t2", "m2", ""),
            event("text", "t2", "e4", "n2"),
        ];
        assert_eq!(coupe(&turns, &events, 2, true), jusqu_a(Some("n1"), &[]));
        assert_eq!(coupe(&turns, &events[..2], 2, true), jusqu_a(Some("n1"), &[]));
        assert_eq!(coupe(&turns, &events, 4, true), None);
    }
}
