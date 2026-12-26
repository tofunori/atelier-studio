//! Reprise durable et import des historiques natifs pour getHistory.
use super::{json_msg, AppState};
use crate::codex_history::load_codex_history;
use crate::grok_history::{load_grok_history, prefer_richer_dialogue};
use atelier_protocol::remote::{history_bounds, HistoryCursor};
use serde_json::{json, Value};

pub(super) async fn get(state: &AppState, msg: &Value) -> Vec<String> {
    let id = msg.get("threadId").and_then(|v| v.as_str()).unwrap_or("");
    const REPLAY_LIMIT: usize = 4096;
    let requested_cursor = msg
        .get("historyCursor")
        .or_else(|| msg.get("cursor"));
    let cursor = requested_cursor.and_then(|value| serde_json::from_value::<HistoryCursor>(value.clone()).ok());
    let history = match state.journal().try_read_history(id) {
        Ok(history) => history,
        Err(error) => return vec![json_msg(json!({
            "type": "error", "code": "HISTORY_UNAVAILABLE", "requestType": "getHistory",
            "threadId": id, "requestId": msg.get("requestId"),
            "message": format!("Lecture de l’historique impossible : {error}"),
        }))],
    };
    let journal_epoch = history.epoch().map(str::to_owned);
    let replay = cursor.as_ref()
        .filter(|cursor| Some(cursor.epoch.as_str()) == history.epoch())
        .and_then(|cursor| history.replay_after(cursor.sequence, Some(&cursor.event_id), REPLAY_LIMIT));
    let (journal, history_mode, history_fallback, history_head, history_cursor_event_id) =
        match replay {
            Some((events, head)) => {
                let event_id = match events.last() {
                    Some(event) => event.pointer("/meta/eventId").and_then(Value::as_str).map(str::to_owned),
                    None => cursor.as_ref().map(|cursor| cursor.event_id.clone()),
                };
                (events, "replay", None, head, event_id)
            }
            None => {
                let (snapshot_events, snapshot_head, _, snapshot_event_id) = history.into_snapshot();
                let fallback = requested_cursor.map(|_| "cursor_invalid");
                (
                    snapshot_events,
                    "snapshot",
                    fallback,
                    snapshot_head,
                    snapshot_event_id,
                )
            }
        };
    // Earlier clients synthesized an empty epoch from the first live
    // event after a native snapshot. Such a read still needs native history.
    let can_use_native = history_mode == "snapshot" && cursor.is_none();
    let thread = state.threads().lock().await.get(id).cloned();
    let mut native_history_used = false;
    let events = match thread {
        Some(t) if t.provider == "codex" => {
            // Une copie à faire : la session est encore celle d'origine.
            if can_use_native && crate::copie::en_attente(&t).is_none() {
                if let Some(session_id) = t.session_id {
                    native_history_used = true;
                    let native =
                        crate::ws_dispatch::blocking(move || load_codex_history(&session_id))
                            .await
                            .unwrap_or_default();
                    prefer_richer_dialogue(journal, native)
                } else {
                    journal
                }
            } else {
                journal
            }
        }
        Some(t) if t.provider == "grok" => {
            if let Some(session_id) = t.session_id.as_deref() {
                if can_use_native {
                    native_history_used = true;
                    prefer_richer_dialogue(journal, load_grok_history(session_id))
                } else {
                    journal
                }
            } else {
                journal
            }
        }
        Some(t) if t.provider == "kimi" || t.provider == "antigravity" => {
            // Import une seule fois : native_history rend None quand la
            // session est déjà ouverte/importée — le journal Atelier
            // reste alors la source (pas de doublon après reprise).
            // Même contrat chez agy (`session/load` rejoue tout).
            if can_use_native {
                native_history_used =
                    t.session_id.is_some() && state.provider(&t.provider).is_some();
                let native = match (t.session_id.as_deref(), state.provider(&t.provider)) {
                    (Some(session_id), Some(p)) => {
                        p.native_history(session_id, &t.project_root).await
                    }
                    _ => None,
                };
                match native {
                    Some(native) if !native.is_empty() => {
                        prefer_richer_dialogue(journal, native)
                    }
                    _ => journal,
                }
            } else {
                journal
            }
        }
        _ => journal,
    };
    // Les reloads natifs (jsonl des CLIs) portent le prompt réellement
    // envoyé, bloc <atelier-kb> inclus — jamais dans l'affichage.
    let history_cursor = if native_history_used {
        None
    } else {
        journal_epoch.as_deref().zip(history_cursor_event_id.as_deref())
            .and_then(|(epoch, id)| HistoryCursor::new(epoch, history_head, id))
    };
    let events: Vec<Value> = events
        .into_iter()
        .map(|mut event| {
            if event.get("kind").and_then(Value::as_str) == Some("user") {
                if let Some(text) = event.get("text").and_then(Value::as_str) {
                    let stripped = crate::send::strip_file_scope_instruction(text);
                    let stripped = crate::kb_block::strip_kb_block(&stripped);
                    event["text"] = json!(stripped);
                }
            }
            event
        })
        .collect();
    let (from, to) = history_bounds(&events);
    vec![json_msg(json!({
        "type": "history",
        "requestId": msg.get("requestId").cloned().unwrap_or(Value::Null),
        "threadId": id,
        "events": events,
        "historyMode": history_mode,
        "historyHeadSequence": history_head,
        "historyCursor": history_cursor,
        "fromSequence": from,
        "toSequence": to,
        "complete": true,
        "snapshotRequired": false,
        "historyFallback": history_fallback,
    }))]
}
