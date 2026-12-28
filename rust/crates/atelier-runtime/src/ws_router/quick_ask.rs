//! Quick ask du routeur WebSocket : question éclair hors fil, transcript
//! en mémoire, arrêt et promotion en vrai fil. Extrait de `ws_router.rs`.

use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

fn qa_event(qa_id: &str, event: Value) -> String {
    json_msg(json!({"type": "qaEvent", "qaId": qa_id, "event": event}))
}

/// L'échange que la fenêtre montre déjà, pour un agent qui ne l'a pas vécu.
pub(super) fn with_history(history: &[Value], prompt: &str) -> String {
    let mut out = String::from("Échange précédent de cette conversation :\n");
    for line in history {
        let field = |name: &str| line.get(name).and_then(|v| v.as_str()).unwrap_or("");
        let who = if field("role") == "user" { "Question" } else { "Réponse" };
        out.push_str(&format!("\n{who} : {}\n", field("text")));
    }
    out.push_str("\nNouvelle question :\n");
    out.push_str(prompt);
    out
}

/// Fin d'un tour arrêté : chaque agent en annonce une autre (une erreur, un
/// résultat vide, ou rien), la fenêtre n'en reçoit qu'une.
fn qa_stopped(qa_id: &str) -> String {
    qa_event(qa_id, json!({"kind": "done", "ok": true, "stopped": true}))
}

/// Arrête un tour tout de suite, sans attendre que l'agent rende la main : ce
/// qu'il avait écrit reste, ce qu'il dira encore ne passe plus.
fn stop_turn(state: &AppState, qa_id: &str, turn: &QaTurn) {
    let Ok(mut written) = turn.written.lock() else {
        return;
    };
    if let Some(partial) = written.take() {
        push_qa_line(state, qa_id, "assistant", &partial);
        state.publish(qa_stopped(qa_id));
    }
}

async fn finish_turn(state: &AppState, qa_id: &str, turn: &Arc<QaTurn>) {
    if let Ok(mut turns) = state.qa_turns().lock() {
        if turns.get(qa_id).is_some_and(|current| Arc::ptr_eq(current, turn)) {
            turns.remove(qa_id);
        }
    }
    remember_completed(state, qa_id).await;
}

pub(super) async fn handle_quick_ask(state: &AppState, msg: &Value) -> Vec<String> {
    let field = |name: &str| msg.get(name).and_then(|v| v.as_str());
    let qa_id = field("qaId").unwrap_or("").to_string();
    if qa_id.is_empty() {
        return vec![err("qaId requis")];
    }
    let provider = field("provider").unwrap_or("claude").to_string();
    let prompt = field("prompt").unwrap_or("").to_string();
    let Some(p) = state.provider(&provider) else {
        return vec![qa_event(
            &qa_id,
            json!({"kind": "error", "message": crate::agent_mcp::provider_absent(&provider)}),
        )];
    };
    // Le Quick Ask tournait dans $HOME : le CLI démarrait sans CLAUDE.md, sans
    // git, sans l'arborescence du projet — il ne pouvait rien vérifier de ce
    // dont la conversation parlait. Il suit maintenant le projet ouvert, et ne
    // retombe sur $HOME que si la fenêtre n'en connaît aucun.
    let project_root = field("projectRoot")
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| std::env::var("HOME").unwrap_or_else(|_| "/tmp".into()));
    let model = field("model").map(str::to_string);
    let effort = field("effort").map(str::to_string);
    let history = msg
        .get("history")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let (running, over) = tokio::sync::watch::channel(());
    let turn = Arc::new(QaTurn {
        written: std::sync::Mutex::new(Some(String::new())),
        over,
    });
    // Admission et promotion partagent la même section critique. Une
    // promotion ne doit pas consommer la session du tour qui démarre.
    let sessions = state.qa_sessions().lock().await;
    let previous = state
        .qa_turns()
        .lock()
        .ok()
        .and_then(|mut turns| turns.insert(qa_id.clone(), turn.clone()));
    if let Some(previous) = &previous {
        stop_turn(state, &qa_id, previous);
    }

    let known = state.qa_transcripts().lock().is_ok_and(|all| all.contains_key(&qa_id));
    if !known {
        for line in &history {
            let field = |name: &str| line.get(name).and_then(|v| v.as_str()).unwrap_or("");
            push_qa_line(state, &qa_id, field("role"), field("text"));
        }
    }
    // Le fil promu montre la question comme elle a été écrite, pas la consigne
    // qui l'entoure pour l'agent.
    let question = field("question").filter(|q| !q.trim().is_empty()).unwrap_or(&prompt);
    push_qa_line(state, &qa_id, "user", question);
    drop(sessions);

    let state = state.clone();
    tokio::spawn(async move {
        let _running = running;
        if let Some(previous) = previous {
            previous.released().await;
            let mut over = previous.over.clone();
            if over.has_changed().is_ok() {
                // Le délai d'attente est celui de la fenêtre. Il ne donne
                // jamais le droit de reprendre une session encore utilisée.
                if let Ok(mut written) = turn.written.lock() {
                    if written.take().is_some() {
                        let message = "L’agent termine encore la question précédente. Réessayez dans un instant.";
                        push_qa_line(&state, &qa_id, "error", message);
                        state.publish(qa_event(&qa_id, json!({"kind":"error","message":message})));
                    }
                }
                drop((prompt, history));
                let _ = over.changed().await;
                finish_turn(&state, &qa_id, &turn).await;
                return;
            }
            if turn.written.lock().is_ok_and(|written| written.is_none()) {
                finish_turn(&state, &qa_id, &turn).await;
                return;
            }
        }
        // La suite de la conversation vit dans la session de l'agent. Sans elle
        // (autre agent choisi en route, serveur relancé depuis), l'échange
        // repart dans la consigne : la fenêtre le montre, l'agent doit le
        // connaître.
        let session_id = state
            .qa_sessions()
            .lock()
            .await
            .get(&qa_id)
            .filter(|session| session.provider == provider)
            .map(|session| session.session_id.clone());
        let prompt = if session_id.is_none() && !history.is_empty() {
            with_history(&history, &prompt)
        } else {
            prompt
        };

        let ended = Arc::new(AtomicBool::new(false));
        let on_event: Arc<dyn Fn(Value) + Send + Sync> = {
            let (state, qa_id, turn, ended) = (state.clone(), qa_id.clone(), turn.clone(), ended.clone());
            Arc::new(move |event: Value| {
                if crate::permissions::concerne(&event) {
                    return;
                }
                let field = |name: &str| event.get(name).and_then(|v| v.as_str()).unwrap_or("");
                let Ok(mut written) = turn.written.lock() else {
                    return;
                };
                let Some(written) = written.as_mut() else {
                    return;
                };
                // Mêmes règles que le réducteur de la fenêtre (quickAskTurn.ts) :
                // seul le texte final compte, les deltas sont éphémères.
                match field("kind") {
                    "delta" => written.push_str(field("text")),
                    "stream_set" => *written = field("text").to_string(),
                    "text" => {
                        written.clear();
                        push_qa_line(&state, &qa_id, "assistant", field("text"));
                    }
                    "error" => {
                        push_qa_line(&state, &qa_id, "error", field("message"));
                        ended.store(true, Ordering::SeqCst);
                    }
                    "done" => ended.store(true, Ordering::SeqCst),
                    _ => {}
                }
                state.publish(qa_event(&qa_id, event.clone()));
            })
        };
        let cancelled = turn.clone();
        let result = p
            .send(atelier_providers::SendRequest {
                additional_directories: Vec::new(),
                thread_id: format!("qa:{qa_id}"),
                turn_id: uuid_v4(),
                prompt,
                inputs: None,
                project_root,
                session_id,
                model,
                effort,
                fast_mode: false,
                permission_mode: Some("bypassPermissions".into()),
                on_event,
                on_session_opened: None,
                on_interaction: None,
                is_cancelled: Arc::new(move || {
                    cancelled.written.lock().is_ok_and(|written| written.is_none())
                }),
                consigne: None,
                goal: None,
                atelier_mcp: None,
                ..Default::default()
            })
            .await;
        if let Some(session_id) = result.session_id {
            state
                .qa_sessions()
                .lock()
                .await
                .insert(qa_id.clone(), QaSession { provider, session_id });
        }
        finish_turn(&state, &qa_id, &turn).await;
        // La fenêtre attend une fin : elle en reçoit toujours une.
        let stopped = turn.written.lock().is_ok_and(|written| written.is_none());
        if !stopped && !ended.load(Ordering::SeqCst) {
            state.publish(qa_event(
                &qa_id,
                json!({"kind": "done", "ok": result.ok, "result": result.error}),
            ));
        }
    });
    vec![]
}

/// « Arrêter ». Sans tour connu (serveur relancé entre-temps), la fin part
/// quand même : la fenêtre l'attend.
pub(super) fn handle_quick_ask_stop(state: &AppState, msg: &Value) -> Vec<String> {
    let qa_id = msg.get("qaId").and_then(|v| v.as_str()).unwrap_or("");
    let running = state
        .qa_turns()
        .lock()
        .ok()
        .and_then(|turns| turns.get(qa_id).cloned());
    match running {
        Some(turn) => {
            stop_turn(state, qa_id, &turn);
            vec![]
        }
        None => vec![qa_stopped(qa_id)],
    }
}

/// Plafond du transcript gardé par conversation éphémère : au-delà, la
/// promotion garde les répliques les plus récentes (la mémoire du provider,
/// elle, reste complète via `sessionId`).
pub(super) const QA_TRANSCRIPT_MAX: usize = 200;
pub(super) const QA_TRANSCRIPT_BYTES: usize = 512 * 1024;
// Même fenêtre que quickAskRecents.ts. Un tour actif reste toujours reprenable.
pub(super) const QA_RECENT_MAX: usize = 20;

pub(super) async fn remember_completed(state: &AppState, qa_id: &str) {
    let mut sessions = state.qa_sessions().lock().await;
    let turns = state.qa_turns().lock().unwrap_or_else(|e| e.into_inner());
    let mut recent = state.qa_recents().lock().unwrap_or_else(|e| e.into_inner());
    let mut transcripts = state.qa_transcripts().lock().unwrap_or_else(|e| e.into_inner());
    recent.retain(|key| key != qa_id && !turns.contains_key(key));
    if !turns.contains_key(qa_id) && (sessions.contains_key(qa_id) || transcripts.contains_key(qa_id)) {
        recent.push_back(qa_id.to_owned());
    }
    while recent.len() > QA_RECENT_MAX {
        let Some(oldest) = recent.pop_front() else { break };
        transcripts.remove(&oldest);
        sessions.remove(&oldest);
    }
}

/// Ajoute une réplique au transcript éphémère d'un Quick Ask.
pub(super) fn push_qa_line(state: &AppState, qa_id: &str, role: &str, text: &str) {
    if qa_id.is_empty() || text.trim().is_empty() {
        return;
    }
    let role = match role {
        "user" | "assistant" | "error" => role,
        _ => return,
    };
    let Ok(mut map) = state.qa_transcripts().lock() else {
        return;
    };
    let lines = map.entry(qa_id.to_string()).or_default();
    // Ne jamais faire commencer le fil promu par une réponse orpheline.
    // Si le dernier échange dépasse à lui seul le budget, partager sa
    // place entre la question et la dernière réponse et le signaler.
    const MARKER: &str = "\n[… texte abrégé dans la copie de la question rapide …]";
    let shorten = |text: &mut String, max: usize| {
        if text.len() > max {
            let end = text.floor_char_boundary(max - MARKER.len());
            *text = format!("{}{MARKER}", &text[..end]);
        }
    };
    let mut text = if text.len() > QA_TRANSCRIPT_BYTES {
        let end = text.floor_char_boundary(QA_TRANSCRIPT_BYTES - MARKER.len());
        format!("{}{MARKER}", &text[..end])
    } else {
        text.to_owned()
    };
    if role != "user" {
        if let Some(index) = lines.iter().rposition(|line| line.role == "user") {
            let question = &mut lines[index].text;
            if question.len() + text.len() > QA_TRANSCRIPT_BYTES {
                let reserved = text.len().min(QA_TRANSCRIPT_BYTES / 2);
                shorten(question, QA_TRANSCRIPT_BYTES - reserved);
                shorten(&mut text, QA_TRANSCRIPT_BYTES - question.len());
            }
        }
    }
    lines.push(QaLine { role: role.to_string(), text });
    let mut remaining = QA_TRANSCRIPT_BYTES;
    let keep = lines.iter().rev().take(QA_TRANSCRIPT_MAX)
        .take_while(|line| {
            let Some(left) = remaining.checked_sub(line.text.len()) else { return false };
            remaining = left;
            true
        }).count();
    let cut = lines.len() - keep;
    if cut > 0 {
        let start = lines[cut..].iter().position(|line| line.role == "user").map(|i| i + cut);
        if let Some(start) = start {
            lines.drain(..start);
        } else if let Some(last_user) = lines[..cut].iter().rposition(|line| line.role == "user") {
            // Plusieurs blocs de texte pendant le même tour : garder la
            // question et les derniers blocs qui tiennent encore à ses côtés.
            let mut free = QA_TRANSCRIPT_BYTES - lines[last_user].text.len();
            let count = lines[cut..].iter().rev().take(QA_TRANSCRIPT_MAX - 1)
                .take_while(|line| {
                    let Some(left) = free.checked_sub(line.text.len()) else { return false };
                    free = left;
                    true
                }).count();
            lines.drain(last_user + 1..lines.len() - count);
            lines.drain(..last_user);
        } else {
            lines.drain(..cut);
        }
    }
}

/// Recopie la conversation éphémère dans le journal du fil promu. Sans ça le
/// chat naît vide : le provider reprend bien la session, mais l'app n'a
/// jamais rien écrit pour les tours joués dans la fenêtre Quick Ask.
fn seed_journal_from_qa(state: &AppState, thread_id: &str, provider: &str, lines: &[QaLine]) -> Result<(), atelier_store::JournalError> {
    let mut turn_id = uuid_v4();
    for line in lines {
        let user = line.role == "user";
        if user {
            turn_id = uuid_v4();
        }
        // Allocateur atomique : la lecture unique + incrément local
        // collisionnait avec les autres écrivains de séquences pour le même
        // fil (inventaire complété suite au ruling contrôleur du
        // 2026-08-28 — le brief initial n'en listait que trois, incomplet).
        let sequence = state.journal().next_sequence(thread_id);
        let mut meta = json!({
            "threadId": thread_id,
            "sequence": sequence,
            "eventId": uuid_v4(),
            "turnId": turn_id,
            "provider": provider,
            "origin": if user { "atelier" } else { "provider" },
            "durable": true,
            "schemaVersion": 1,
            "ts": now_ms(),
        });
        if user {
            if let Some(obj) = meta.as_object_mut() {
                obj.insert("messageId".into(), json!(uuid_v4()));
            }
        }
        state.journal().try_append(&match line.role.as_str() {
            "user" => json!({"kind": "user", "text": line.text, "meta": meta}),
            "error" => json!({"kind": "error", "message": line.text, "meta": meta}),
            _ => json!({"kind": "text", "text": line.text, "meta": meta}),
        })?;
    }
    Ok(())
}

pub(super) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(super) async fn handle_qa_promote(state: &AppState, msg: &Value) -> Vec<String> {
    let qa_id = msg.get("qaId").and_then(|v| v.as_str()).unwrap_or("");
    let new_id = msg
        .get("newThreadId")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let ending = state
        .qa_turns()
        .lock()
        .ok()
        .and_then(|turns| turns.get(qa_id).cloned());
    if let Some(turn) = ending {
        turn.released().await;
    }
    // La fenêtre attend une réponse avant de se fermer : le fil créé, ou
    // pourquoi il ne l'est pas.
    let refused = |code: &str, message: String| {
        vec![json_msg(json!({
            "type": "qaPromoteError",
            "qaId": qa_id,
            "code": code,
            "message": message,
        }))]
    };
    // Cette route est exécutée en parallèle par le répartiteur. Réserver
    // la session jusqu’à sa consommation, y compris si deux fenêtres ont
    // envoyé des identifiants de destination différents.
    let mut store = state.threads().lock().await;
    let mut sessions = state.qa_sessions().lock().await;
    if state.qa_turns().lock().unwrap_or_else(|e| e.into_inner()).get(qa_id)
        .is_some_and(|turn| turn.over.has_changed().is_ok())
    {
        return refused("busy", "Une réponse est encore en cours. Réessayez une fois terminée.".into());
    }
    let Some(s) = sessions.get(qa_id) else {
        return refused(
            "expired",
            "Cette conversation a expiré : pose une nouvelle question, puis ouvre-la en chat.".into(),
        );
    };
    let title = msg
        .get("title")
        .and_then(|v| v.as_str())
        .filter(|title| !title.trim().is_empty())
        .unwrap_or("Question rapide");
    let patch = json!({
        "id": new_id,
        "projectRoot": msg.get("projectRoot").cloned().unwrap_or(json!("")),
        "provider": s.provider,
        "title": title,
        "sessionId": s.session_id,
        "status": "idle",
    });
    // Keep the recoverable transcript until the new journal and thread are
    // both committed. Never overwrite an unrelated thread on a retried id.
    let lines = state.qa_transcripts().lock().unwrap_or_else(|e| e.into_inner())
        .get(qa_id).cloned().unwrap_or_default();
    if lines.is_empty() {
        return refused("expired", "La copie de cet échange n’est plus disponible.".into());
    }
    if new_id.trim().is_empty() || store.get(new_id).is_some() || state.journal().has_journal(new_id) {
        return refused("store", "Identifiant du nouveau fil absent ou déjà utilisé.".into());
    }
    if let Err(e) = seed_journal_from_qa(state, new_id, &s.provider, &lines) {
        state.journal().delete_thread(new_id);
        return refused("journal", e.to_string());
    }
    if let Err(e) = store.upsert(patch, false) {
        state.journal().delete_thread(new_id);
        return refused("store", e.to_string());
    }
    state.qa_transcripts().lock().unwrap_or_else(|e| e.into_inner()).remove(qa_id);
    sessions.remove(qa_id);
    state.qa_recents().lock().unwrap_or_else(|e| e.into_inner()).retain(|key| key != qa_id);
    drop(sessions);
    drop(store);
    let mut out = broadcast_threads(state).await;
    out.push(json_msg(json!({
        "type": "qaPromoted",
        "qaId": qa_id,
        "threadId": new_id,
    })));
    out
}
