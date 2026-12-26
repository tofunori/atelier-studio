//! Reprise durable et import des historiques natifs pour getHistory.
use super::{json_msg, AppState};
use crate::codex_history::load_codex_history;
use crate::grok_history::{load_grok_history, prefer_richer_dialogue};
use serde_json::{json, Value};

pub(super) async fn get(state: &AppState, msg: &Value) -> Vec<String> {
    let id = msg.get("threadId").and_then(|v| v.as_str()).unwrap_or("");
    const REPLAY_LIMIT: usize = 4096;
    let requested_cursor = msg
        .get("historyCursor")
        .or_else(|| msg.get("cursor"));
    let cursor_sequence = requested_cursor
        .and_then(|cursor| cursor.get("sequence"))
        .and_then(Value::as_u64);
    let cursor_event_id = requested_cursor
        .and_then(|cursor| cursor.get("eventId"))
        .and_then(Value::as_str);
    let history = state.journal().read_history(id);
    let journal_epoch = history.epoch()
        .map(str::to_string)
        .unwrap_or_else(|| state.threads_epoch().to_string());
    let replay = match cursor_sequence {
        Some(sequence)
            if requested_cursor
                .and_then(|cursor| cursor.get("epoch"))
                .and_then(Value::as_str)
                == Some(journal_epoch.as_str()) => history
            .replay_after(sequence, cursor_event_id, REPLAY_LIMIT),
        _ => None,
    };
    let (journal, history_mode, history_fallback, history_head, history_cursor_event_id) =
        match replay {
            Some((events, head)) => {
                let event_id = events
                    .last()
                    .and_then(|event| event.pointer("/meta/eventId"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| cursor_event_id.map(str::to_string));
                (events, "replay", None, head, event_id)
            }
            None => {
                let (snapshot_events, snapshot_head, _, snapshot_event_id) = history.into_snapshot();
                let fallback = cursor_sequence.map(|_| "cursor_invalid");
                (
                    snapshot_events,
                    "snapshot",
                    fallback,
                    snapshot_head,
                    snapshot_event_id,
                )
            }
        };
    let can_use_native = history_mode == "snapshot" && cursor_sequence.is_none();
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
    let history_event_id = history_cursor_event_id
        .map(Value::String)
        .unwrap_or(Value::Null);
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
    vec![json_msg(json!({
        "type": "history",
        "requestId": msg.get("requestId").cloned().unwrap_or(Value::Null),
        "threadId": id,
        "events": events,
        "historyMode": history_mode,
        "historyHeadSequence": history_head,
        "historyCursor": if native_history_used {
            Value::Null
        } else {
            json!({
                "epoch": journal_epoch,
                "sequence": history_head,
                "eventId": history_event_id,
            })
        },
        "historyFallback": history_fallback,
    }))]
}
