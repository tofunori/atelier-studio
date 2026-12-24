//! La session d'OpenCode, arrêtée au même endroit que le chat.
//!
//! Contrat vérifié avec la CLI 1.19.6 :
//! - ACP ne laisse pas donner d'identité à un message, mais chacun garde l'heure
//!   de sa création, dans une copie aussi. Le chat la note avec la même horloge :
//!   tout ce qu'un tour ajoute à la session naît entre son début et celui du
//!   suivant ;
//! - OpenCode ne lit rien pendant qu'il répond : un message qui attend et n'a
//!   jamais eu son tour n'est pas dans la session ;
//! - une copie s'arrête avant un message. L'identifiant d'un message inconnu la
//!   donne entière, sans erreur.

use crate::cut::{addressed, identity, spoken, Cut, Resume};
use crate::opencode_server::LocalServer;
use serde::Deserialize;
use std::collections::HashMap;

/// Un message de la session, sans son contenu : un par demande, un par requête au
/// modèle.
#[derive(Deserialize)]
pub(crate) struct Message {
    info: Info,
}

#[derive(Deserialize)]
struct Info {
    id: String,
    role: String,
    time: Time,
}

#[derive(Deserialize)]
struct Time {
    created: u64,
}

/// La session `id`, ou sa copie, arrêtée avec le chat. `None` : elle ne sait pas
/// s'arrêter là, le chat lui redonnera son historique.
pub(crate) async fn until(server: &LocalServer, id: &str, cut: &Cut<'_>) -> reqwest::Result<Option<Resume>> {
    let messages = server.messages(id).await?;
    let Some(Stop { before, missing }) = stop(&messages, cut) else { return Ok(None) };
    let entire = before.is_none() && !cut.branch;
    let session_id = if entire { id.to_string() } else { server.copy(id, before).await? };
    Ok(Some(Resume { session_id, fork: None, missing }))
}

struct Stop<'a> {
    /// Le premier message de la session que le chat n'a plus. `None` : il a tout.
    before: Option<&'a str>,
    /// Messages que le chat garde et que la session n'a pas.
    missing: Vec<String>,
}

fn stop<'a>(messages: &'a [Message], cut: &Cut<'_>) -> Option<Stop<'a>> {
    let turns = turns(cut);
    let (kept, removed) = turns.split_at(turns.iter().position(|turn| turn.removed).unwrap_or(turns.len()));
    let end = removed.first().map_or(u64::MAX, |turn| turn.opened);
    let limit = messages.iter().position(|message| message.info.time.created >= end).unwrap_or(messages.len());
    // Une réponse ne se coupe pas en deux, et celle qui court n'est pas entière.
    if limit == 0 || kept.iter().any(|turn| turn.split) || kept.last().is_some_and(|turn| !turn.ended) {
        return None;
    }
    let mut missing = Vec::new();
    for turn in kept.iter().rev() {
        let since = |message: &Message| message.info.role == "user" && message.info.time.created >= turn.opened;
        let read = messages[..limit].iter().any(since);
        missing.splice(0..0, turn.messages.iter().skip(read.into()).cloned());
        if read {
            break;
        }
        // Un autre agent a répondu, ou une session perdue depuis.
        if turn.spoke {
            return None;
        }
    }
    Some(Stop { before: messages.get(limit).map(|message| message.info.id.as_str()), missing })
}

/// Un tour du chat.
#[derive(Default)]
struct Turn {
    opened: u64,
    removed: bool,
    /// Le premier message l'a ouvert ; les autres attendaient le leur.
    messages: Vec<String>,
    spoke: bool,
    /// Le chat perd sa réponse, ou la fin de sa réponse.
    split: bool,
    ended: bool,
}

/// Les tours du chat, dans l'ordre. Un message qui a attendu est inscrit plusieurs
/// fois : la dernière compte.
fn turns(cut: &Cut<'_>) -> Vec<Turn> {
    let events = || cut.kept.iter().map(|event| (event, false)).chain(cut.removed.iter().map(|event| (event, true)));
    let last: HashMap<String, usize> = events()
        .enumerate()
        .filter(|(_, (event, _))| addressed(event))
        .filter_map(|(rank, (event, _))| Some((identity(event)?, rank)))
        .collect();
    let mut turns: Vec<Turn> = Vec::new();
    let mut ranks: HashMap<&str, usize> = HashMap::new();
    for (rank, (event, removed)) in events().enumerate() {
        let message = identity(event).filter(|_| addressed(event));
        if message.as_ref().is_some_and(|id| last.get(id) != Some(&rank)) {
            continue;
        }
        let ended = matches!(event["kind"].as_str(), Some("done" | "error"));
        let meta = &event["meta"];
        let Some(id) = meta["turnId"].as_str().filter(|_| message.is_some() || ended || spoken(event)) else { continue };
        let rank = *ranks.entry(id).or_insert_with(|| {
            turns.push(Turn { opened: meta["ts"].as_u64().unwrap_or(0), removed, ..Turn::default() });
            turns.len() - 1
        });
        let turn = &mut turns[rank];
        turn.ended |= ended;
        turn.messages.extend(message.filter(|_| !removed));
        if spoken(event) {
            turn.split |= removed && !turn.removed;
            turn.spoke = true;
        }
    }
    turns
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::opencode_server::tests::Station;
    use serde_json::{json, Value};

    fn event(kind: &str, turn: &str, id: &str, ts: u64) -> Value {
        let message = (kind == "user").then_some(id);
        json!({"kind": kind, "text": id, "meta": {"turnId": turn, "eventId": format!("{id}@{ts}"), "messageId": message, "ts": ts}})
    }

    /// Un message envoyé à `ts`, sa réponse et sa fin.
    fn answered(turn: &str, id: &str, ts: u64) -> Vec<Value> {
        vec![event("user", turn, id, ts), event("text", turn, "r", ts + 50), event("done", turn, "f", ts + 60)]
    }

    fn message(role: &str, created: u64) -> Message {
        Message { info: Info { id: format!("msg_{created}"), role: role.into(), time: Time { created } } }
    }

    /// Ce que la session en garde : la demande, au plus tôt dans la même
    /// milliseconde, puis une requête au modèle.
    fn exchange(ts: u64) -> [Message; 2] {
        [message("user", ts), message("assistant", ts + 30)]
    }

    fn cut(messages: &[Message], kept: &[Value], removed: &[Value], branch: bool) -> Option<(Option<String>, Vec<String>)> {
        stop(messages, &Cut { kept, removed, branch }).map(|stop| (stop.before.map(str::to_string), stop.missing))
    }

    fn at(before: Option<&str>, missing: &[&str]) -> Option<(Option<String>, Vec<String>)> {
        Some((before.map(str::to_string), missing.iter().map(|id| id.to_string()).collect()))
    }

    #[test]
    fn la_session_s_arrete_avant_le_message_ou_l_on_revient() {
        let events = [answered("t1", "m1", 1_000), answered("t2", "m2", 2_000), answered("t3", "m3", 3_000)].concat();
        let messages: Vec<_> = [1_000, 2_000, 3_000].into_iter().flat_map(exchange).collect();
        assert_eq!(cut(&messages, &events[..6], &events[6..], false), at(Some("msg_3000"), &[]));
        assert_eq!(cut(&messages, &events[..3], &events[3..], true), at(Some("msg_2000"), &[]));
        assert_eq!(cut(&messages, &events, &[], true), at(None, &[]), "la branche a tout");
        assert_eq!(cut(&messages, &[], &events, false), None, "rien avant : la session s'oublie");
        // La demande n'est jamais arrivée : la session est déjà au bon endroit.
        assert_eq!(cut(&messages[..4], &events[..6], &events[6..], false), at(None, &[]));
        // Une session commencée ailleurs garde son début.
        assert_eq!(cut(&messages, &[], &events[6..], false), at(Some("msg_3000"), &[]));
    }

    #[test]
    fn une_reponse_ne_se_coupe_pas_en_deux() {
        let messages: Vec<_> = [1_000, 2_000].into_iter().flat_map(exchange).collect();
        let mut events = [answered("t1", "m1", 1_000), answered("t2", "m2", 2_000)].concat();
        assert_eq!(cut(&messages, &events[..4], &events[4..], false), None, "le chat garde `m2`, pas sa réponse");
        events.insert(5, event("tool_update", "t2", "o", 2_055));
        assert_eq!(cut(&messages, &events[..5], &events[5..], true), None);
        // Sa fin seule est de l'autre côté : elle est entière.
        assert_eq!(cut(&messages, &events[..6], &events[6..], true), at(None, &[]));
        // Avec elle part un message qui n'a jamais eu son tour.
        events.insert(6, event("user", "t2", "m3", 2_058));
        assert_eq!(cut(&messages, &events[..6], &events[6..], false), at(None, &[]));
        // Elle court encore.
        assert_eq!(cut(&messages, &events[..6], &[], true), None);
    }

    #[test]
    fn un_message_jamais_lu_manque_a_la_session() {
        // `m2` et `m3` attendent, avant même que la CLI ait reçu `m1`. Un Stop
        // arrive pendant la réponse à `m2`.
        let events = [
            event("user", "t1", "m1", 1_000),
            event("user", "t1", "m2", 1_005),
            event("user", "t1", "m3", 1_006),
            event("text", "t1", "r1", 1_050),
            event("done", "t1", "f1", 1_060),
            event("user", "t2", "m2", 2_000),
            event("user", "t2", "m3", 2_001),
            event("text", "t2", "r2", 2_050),
            event("done", "t2", "f2", 2_060),
            // Refusés avant d'arriver à la session. `m5` a d'abord attendu.
            event("user", "t3", "m4", 3_000),
            event("user", "t3", "m5", 3_001),
            event("error", "t3", "f3", 3_010),
            event("user", "t4", "m5", 3_500),
            event("error", "t4", "f4", 3_510),
            event("user", "t5", "m6", 4_000),
            event("text", "t5", "r5", 4_050),
            event("done", "t5", "f5", 4_060),
        ];
        let mut messages: Vec<_> = [1_000, 2_000, 4_000].into_iter().flat_map(exchange).collect();
        assert_eq!(cut(&messages, &events, &[], true), at(None, &[]), "`m6` les a donnés avec lui");
        assert_eq!(cut(&messages, &events[..9], &events[9..], false), at(Some("msg_4000"), &["m3"]));
        // Une réponse arrêtée qui écrit encore n'a rien lu pour autant.
        messages.insert(4, message("assistant", 3_005));
        assert_eq!(cut(&messages, &events[..14], &events[14..], false), at(Some("msg_4000"), &["m3", "m4", "m5"]));
        // Coupés à leur dernière place, `m2` et `m3` partent en entier.
        let (kept, removed): (Vec<_>, Vec<_>) = (0..events.len()).partition(|rank| [0, 3, 4].contains(rank));
        let [kept, removed] = [kept, removed].map(|ranks| ranks.iter().map(|rank| events[*rank].clone()).collect::<Vec<_>>());
        assert_eq!(cut(&messages, &kept, &removed, false), at(Some("msg_2000"), &[]));
    }

    #[test]
    fn une_autre_session_a_vecu_avant_celle_ci() {
        let events = [answered("t1", "m1", 1_000), answered("t2", "m2", 2_000), answered("t3", "m3", 3_000)].concat();
        // Perdue après `m1` : l'historique est reparti avec `m2`.
        let messages: Vec<_> = [2_000, 3_000].into_iter().flat_map(exchange).collect();
        assert_eq!(cut(&messages, &events[..6], &events[6..], false), at(Some("msg_3000"), &[]));
        assert_eq!(cut(&messages, &events[..3], &events[3..], false), None);
        // `m2` a eu sa réponse d'un autre agent.
        let messages: Vec<_> = [1_000, 3_000].into_iter().flat_map(exchange).collect();
        assert_eq!(cut(&messages, &events[..6], &events[6..], false), None);
    }

    /// Rien à retirer : le chat garde sa session, une branche a la sienne.
    #[tokio::test]
    async fn une_branche_ne_partage_pas_la_session_de_sa_source() {
        let kept = answered("t1", "m1", 1_000);
        let messages = json!([{"info": {"id": "msg_1", "role": "user", "time": {"created": 1_000}}, "parts": []}]);
        for (branch, expected) in [(false, "ses_a"), (true, "ses_b")] {
            let (station, port) = Station::open().await;
            let messages = messages.clone();
            tokio::spawn(async move {
                station.answers(&messages).await;
                for id in ["ses_a", "ses_b"] {
                    station.answers(&json!({"id": id, "directory": "/p"})).await;
                }
            });
            let server = LocalServer::at(&port).unwrap();
            let resume = until(&server, "ses_a", &Cut { kept: &kept, removed: &[], branch }).await;
            assert_eq!(resume.unwrap().unwrap().session_id, expected);
        }
    }
}
