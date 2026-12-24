//! Opérations sur les fils du routeur WebSocket : plan (sauver/exporter),
//! export, points de retour et retitrage en lot. Extrait de `ws_router.rs`.

use super::*;

pub(super) async fn handle_save_plan(state: &AppState, msg: &Value, export: bool) -> Vec<String> {
    let thread_id = msg.get("threadId").and_then(Value::as_str).unwrap_or("");
    let markdown = msg.get("markdown").and_then(Value::as_str).unwrap_or("");
    if markdown.trim().is_empty() || markdown.len() > 1_000_000 {
        return vec![err_thread(thread_id, "plan: contenu invalide")];
    }
    let path = if export {
        let raw = msg.get("path").and_then(Value::as_str).unwrap_or("");
        let path = std::path::PathBuf::from(raw);
        if !path.is_absolute()
            || path
                .extension()
                .and_then(|value| value.to_str())
                .map(str::to_ascii_lowercase)
                .as_deref()
                != Some("md")
        {
            return vec![err_thread(thread_id, "plan: destination invalide")];
        }
        path
    } else {
        let thread = state.threads().lock().await.get(thread_id).cloned();
        let Some(thread) = thread.filter(|thread| !thread.project_root.is_empty()) else {
            return vec![err_thread(thread_id, "plan: projet introuvable")];
        };
        let raw = msg
            .get("fileName")
            .and_then(Value::as_str)
            .unwrap_or("plan");
        let raw = raw.strip_suffix(".md").unwrap_or(raw);
        let stem = raw
            .chars()
            .map(|character| {
                if character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-') {
                    character
                } else {
                    '-'
                }
            })
            .collect::<String>()
            .trim_matches('-')
            .chars()
            .take(80)
            .collect::<String>();
        std::path::PathBuf::from(thread.project_root)
            .join(".plan")
            .join(format!(
                "{}.md",
                if stem.is_empty() { "plan" } else { &stem }
            ))
    };
    if let Some(parent) = path.parent() {
        if let Err(error) = std::fs::create_dir_all(parent) {
            return vec![err_thread(thread_id, format!("plan: {error}"))];
        }
    }
    if let Err(error) = std::fs::write(&path, markdown) {
        return vec![err_thread(thread_id, format!("plan: {error}"))];
    }
    vec![json_msg(json!({
        "type":"planSaved",
        "threadId":thread_id,
        "planId":msg.get("planId"),
        "path":path.to_string_lossy(),
        "scope":if export { "export" } else { "project" },
    }))]
}

pub(super) async fn handle_export_thread(state: &AppState, msg: &Value) -> Vec<String> {
    let thread_id = msg.get("threadId").and_then(|v| v.as_str()).unwrap_or("");
    let t = match state.threads().lock().await.get(thread_id).cloned() {
        Some(t) => t,
        None => return vec![err("thread introuvable")],
    };
    let mut events = msg
        .get("events")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if events.is_empty() && state.journal().has_journal(thread_id) {
        events = state.journal().materialize(thread_id);
    }
    let title = if t.title.is_empty() {
        "conversation".into()
    } else {
        t.title.clone()
    };
    let mut md = format!(
        "# {title}\n\n- Provider : {}\n- Projet : {}\n- Session : {}\n- Exporté : {}\n\n",
        t.provider,
        if t.project_root.is_empty() {
            "(aucun)"
        } else {
            &t.project_root
        },
        t.session_id.as_deref().unwrap_or("-"),
        iso_now(),
    );
    for e in &events {
        let kind = e.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        let text = e.get("text").and_then(|v| v.as_str()).unwrap_or("");
        match kind {
            "user" => md.push_str(&format!("**Utilisateur :**\n\n{text}\n\n")),
            "text" => md.push_str(&format!("**Agent :**\n\n{text}\n\n")),
            _ => {}
        }
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".into());
    let dir = std::path::PathBuf::from(home).join("Downloads");
    let _ = std::fs::create_dir_all(&dir);
    let safe: String = title
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == ' ' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(60)
        .collect();
    let safe = safe.trim().to_string();
    let safe = if safe.is_empty() {
        "conversation".into()
    } else {
        safe
    };
    let stamp = iso_now()
        .chars()
        .take(16)
        .collect::<String>()
        .replace([':', 'T'], "-");
    let base = dir.join(format!("atelier-{safe}-{stamp}"));
    let md_path = base.with_extension("md");
    let json_path = base.with_extension("json");
    if std::fs::write(&md_path, &md).is_err() {
        return vec![err("export: écriture markdown impossible")];
    }
    let payload = json!({"thread": t, "events": events});
    let _ = std::fs::write(
        &json_path,
        serde_json::to_string_pretty(&payload).unwrap_or_default(),
    );
    vec![json_msg(json!({
        "type": "exported",
        "threadId": thread_id,
        "path": md_path.to_string_lossy(),
    }))]
}

/// La fin de tour porteuse du checkpoint `sha` (et du tour `turn_id` s'il est
/// donné) : une réponse arrêtée ou en échec en a un aussi.
pub(super) fn checkpoint_event(events: &[Value], sha: &str, turn_id: Option<&str>) -> Option<Value> {
    events
        .iter()
        .find(|event| {
            crate::send::fin::est_une_fin(event)
                && event
                    .pointer("/checkpoint/snapshotSha")
                    .and_then(Value::as_str)
                    == Some(sha)
                && turn_id.is_none_or(|turn| {
                    event.pointer("/meta/turnId").and_then(Value::as_str) == Some(turn)
                })
        })
        .cloned()
}

/// Périmètre du checkpoint : ne restaurer QUE les fichiers du tour.
pub(super) fn checkpoint_scope(event: &Value) -> Option<Vec<String>> {
    event
        .pointer("/checkpoint/filesChanged")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
}

/// Rembobiner écrase les fichiers du tour avec leur état d'avant le tour.
/// Audit du 2026-10-18 (problème 3) : un fichier retouché APRÈS la fin du
/// tour était écrasé en silence. Sans `confirmModified:true`, on s'arrête
/// donc avant toute action et on renvoie `revertNeedsConfirm` avec la liste
/// (`reason:"modified"`), ou `reason:"unknown"` quand l'état de fin de tour
/// n'est pas connu (checkpoint antérieur à `endTree`, arbre élagué).
pub(super) async fn revert_needs_confirm(
    state: &AppState,
    msg: &Value,
    thread_id: &str,
    project_root: &str,
    scope: &str,
) -> Option<Vec<String>> {
    if msg.get("confirmModified").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let sha = msg.get("snapshotSha").and_then(Value::as_str)?;
    if project_root.is_empty() {
        return None; // l'erreur « checkpoint introuvable » suit
    }
    let turn_id = msg.get("turnId").and_then(Value::as_str);
    let event = checkpoint_event(&state.journal().materialize(thread_id), sha, turn_id)?;
    let scope_paths = checkpoint_scope(&event);
    if scope_paths.as_ref().is_some_and(Vec::is_empty) {
        return None; // tour sans fichier : rien à écraser
    }
    let end_tree = event
        .pointer("/checkpoint/endTree")
        .and_then(Value::as_str)
        .map(str::to_string);
    let root = project_root.to_string();
    let sha_owned = sha.to_string();
    let scope_for_check = scope_paths.clone();
    let checked = crate::ws_dispatch::blocking(move || {
        atelier_workspace::revert_conflicts(&root, &sha_owned, end_tree.as_deref(), scope_for_check.as_deref())
    })
    .await;
    let (reason, paths) = match checked {
        Ok(Ok(Some(conflicts))) if conflicts.is_empty() => return None,
        Ok(Ok(Some(conflicts))) => ("modified", conflicts),
        Ok(Ok(None)) => ("unknown", scope_paths.unwrap_or_default()),
        Ok(Err(error)) => return Some(vec![err_thread(thread_id, error.to_string())]),
        Err(error) => return Some(vec![err_thread(thread_id, error.to_string())]),
    };
    Some(vec![json_msg(json!({
        "type":"revertNeedsConfirm",
        "threadId":thread_id,
        "scope":scope,
        "snapshotSha":sha,
        "turnId":turn_id,
        "reason":reason,
        "paths":paths,
    }))])
}

/// « Rembobiner quand même » (`confirmModified:true`) : avant d'écraser les
/// fichiers du tour, copie dans la Corbeille ceux qui diffèrent du snapshot
/// (relecture de l'audit 2026-10-18, problème 3 : un clic confirmé restait
/// irréversible). `Err` = réponse d'erreur, rien n'a été touché.
pub(super) async fn set_aside_if_confirmed(
    state: &AppState,
    msg: &Value,
    thread_id: &str,
    project_root: &str,
) -> Result<Option<String>, Vec<String>> {
    if msg.get("confirmModified").and_then(Value::as_bool) != Some(true) || project_root.is_empty() {
        return Ok(None);
    }
    let Some(sha) = msg.get("snapshotSha").and_then(Value::as_str) else {
        return Ok(None);
    };
    let turn_id = msg.get("turnId").and_then(Value::as_str);
    let Some(event) = checkpoint_event(&state.journal().materialize(thread_id), sha, turn_id) else {
        return Ok(None); // l'erreur « checkpoint introuvable » suit
    };
    let scope_paths = checkpoint_scope(&event);
    let root = project_root.to_string();
    let sha_owned = sha.to_string();
    match crate::ws_dispatch::blocking(move || {
        atelier_workspace::set_aside_before_rewind(&root, &sha_owned, scope_paths.as_deref())
    })
    .await
    {
        Ok(Ok(kept)) => Ok(kept.map(|path| path.to_string_lossy().into_owned())),
        Ok(Err(error)) => Err(vec![err_thread(thread_id, error.to_string())]),
        Err(error) => Err(vec![err_thread(thread_id, error.to_string())]),
    }
}

pub(super) async fn handle_retitle_all(state: &AppState) -> Vec<String> {
    if !state.try_begin_retitle() {
        return vec![json_msg(json!({
            "type": "retitleAllDone",
            "scanned": 0,
            "renamed": 0,
            "running": true,
        }))];
    }
    // Without Claude titleConversation: heuristic from journal first user message.
    let threads = state.threads().lock().await.list();
    let mut scanned = 0usize;
    let mut renamed = 0usize;
    for t in threads {
        let title = t.title.trim();
        let is_raw = crate::send::is_new_chat_placeholder(title)
            || title.starts_with("Session ")
            || title.chars().count() >= 40;
        if !is_raw {
            continue;
        }
        scanned += 1;
        let events = if state.journal().has_journal(&t.id) {
            state.journal().materialize(&t.id)
        } else {
            Vec::new()
        };
        let Some(first) = events.iter().find_map(|e| {
            if e.get("kind").and_then(|v| v.as_str()) == Some("user") {
                e.get("text").and_then(|v| v.as_str()).map(str::to_string)
            } else {
                None
            }
        }) else {
            continue;
        };
        let new_title: String = first.chars().take(48).collect();
        if new_title.is_empty() {
            continue;
        }
        let _ = state
            .threads()
            .lock()
            .await
            .upsert(json!({"id": t.id, "title": new_title}), true);
        renamed += 1;
    }
    state.end_retitle();
    let mut out = broadcast_threads(state).await;
    out.push(json_msg(json!({
        "type": "retitleAllDone",
        "scanned": scanned,
        "renamed": renamed,
    })));
    out
}
