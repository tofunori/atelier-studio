//! WebSocket message routing (plan 033 — full Node case inventory, Porte 9).

use crate::codex_history::{history_revision, list_codex_sessions, load_codex_history};
use crate::evidence;
use crate::grok_history::{load_grok_history, prefer_richer_dialogue};
use crate::state::{AppState, QaLine, QaSession, QaTurn};
use atelier_protocol::{ErrorMessage, PongMessage};
use atelier_store::{get_all_ledgers, get_ledger, iso_now, read_settings, write_settings};
use atelier_workspace::{
    check_frame, clear_pasted, commit as git_commit, commit_details as git_commit_details,
    commit_file_contents as git_commit_file_contents, compute_forget_run, compute_read_log,
    compute_snapshot, create_branch as git_create_branch, create_branch_at as git_create_branch_at,
    delete_branch as git_delete_branch, diff as git_diff, diff_contents as git_diff_contents,
    diff_staged as git_diff_staged, fetch_all as git_fetch_all, ignore_pattern, list_commands,
    list_file_catalog, list_pasted, log as git_log, merge_branch as git_merge_branch,
    narval_inspect_job, narval_list_directory, narval_read_text, narval_run_files, narval_snapshot,
    narval_status, pdf_absolute_path, pull as git_pull, push as git_push,
    reset_to_commit as git_reset_to_commit, restore as git_restore,
    restore_file_from_commit as git_restore_file_from_commit, revert_commit as git_revert_commit,
    revert_file, save_image, scan_local, stage_files, status as git_status,
    switch_branch as git_switch_branch, undo_last_commit as git_undo_last_commit, unstage_files,
    zotero_add_pdfs, zotero_available, zotero_collections, zotero_load_favs, zotero_search,
    zotero_toggle_fav, ComputeConfig, ComputeHost, ComputeHostError, ComputeSnapshot, NarvalError,
    SystemExec, TermEvent,
};
use serde::Deserialize;
use serde_json::{json, Value};

mod kb;
mod threads;
mod api_providers;
mod environment;
mod integrations;
mod quick_ask;
mod retour;
use kb::*;
use threads::*;
use api_providers::*;
use environment::*;
use integrations::*;
use quick_ask::*;
use retour::*;

/// Exhaustive list of handled WS types (must cover Node `router.mjs` cases).
pub const ALL_MESSAGE_TYPES: &[&str] = &[
    "ping",
    "send",
    "interrupt",
    "providerStatus",
    "status",
    "setupStatus",
    "integrations",
    "saveIntegrations",
    "refreshProviders",
    "environmentStatus",
    "listThreads",
    "renameThread",
    "moveThread",
    "deleteThread",
    "getHistory",
    "receiptStatus",
    "getAgentHistory",
    "listHighlights",
    "listAutomations",
    "createAutomation",
    "updateAutomation",
    "deleteAutomation",
    "runAutomationNow",
    "addHighlight",
    "removeHighlight",
    "getSettings",
    "saveSettings",
    "importClaudeScience",
    "memoryList",
    "memorySave",
    "memoryDelete",
    "memoryClaudeSciencePreview",
    "memoryClaudeScienceImport",
    "listMcpServers",
    "listSkillsDuMac",
    "copySpecialistSkills",
    "getLedger",
    "upsertThread",
    "listFiles",
    "projectFolderCatalog",
    "projectCards",
    "createProject",
    "createExampleProject",
    "narvalStatus",
    "narvalSnapshot",
    "narvalListDirectory",
    "narvalInspectJob",
    "narvalRunFiles",
    "narvalReadText",
    "computeSnapshot",
    "computeReadLog",
    "computeForgetRun",
    "computeJobDecision",
    "computeHosts",
    "computeHostSave",
    "computeHostsImport",
    "notebookCommand",
    "notebookInterrupt",
    "listCommands",
    "listPlugins",
    "listCodexApps",
    "listPasted",
    "clearPasted",
    "saveImage",
    "kbAdd",
    "kbGbrainPage",
    "kbSourceText",
    "kbList",
    "getTurnContextPreview",
    "kbCollection",
    "kbTag",
    "kbArchive",
    "kbRemove",
    "kbPromote",
    "kbPromotePage",
    "articleImport",
    "articleImportDoi",
    "articleWrite",
    "articleDraft",
    "articleReview",
    "ragdocStatus",
    "ragdocZotero",
    "articleList",
    "gbrainSearch",
    "ragdocSearch", "kbRagdocPage", "kbRagdocPromote",
    "generateImage",
    "apiProviders",
    "saveApiProvider",
    "deleteApiProvider",
    "listApiModels",
    "scanLocal",
    "checkFrame",
    "gitStatus",
    "gitLog",
    "gitCommitDetails",
    "gitCommitFileDiff",
    "gitCreateBranchAt",
    "gitRestoreFileFromCommit",
    "gitRevertCommit",
    "gitUndoCommit",
    "gitResetToCommit",
    "gitFetch",
    "gitSwitchBranch",
    "gitCreateBranch",
    "gitDeleteBranch",
    "gitMergeBranch",
    "gitDiff",
    "gitStage",
    "gitUnstage",
    "gitRevertFile",
    "gitCommit",
    "gitPush",
    "gitPull",
    "gitIgnore",
    "gitUndoLastTurn",
    "generateCommitMsg",
    "reformulerConsigne",
    "zoteroSearch",
    "zoteroCollections",
    "zoteroFav",
    "zoteroDigest",
    "fileCards",
    "zoteroAddPdf",
    "termOpen",
    "termInput",
    "termResize",
    "termClose",
    "exportThread",
    "savePlan",
    "exportPlan",
    "listSessions",
    "importSession",
    "forkThread",
    "prepareMessageEdit",
    "createLinkedThread",
    "mentionAgent",
    "setLinkedThreadPaused",
    "unlinkThread",
    "revert",
    "clientLog",
    "clientHello",
    "permissionResponse",
    "interactionResponse",
    "setPermissionMode",
    "forgetPermission",
    "retitleAll",
    "requestReview",
    "getReviews",
    "getUsage",
    "quickAsk",
    "quickAskStop",
    "qaPromote",
    "codexCompact",
    "codexClear",
    "goalSet",
    "goalGet",
    "goalClear",
    "pinPassage",
    "listPins",
    "unpinPassage",
    "projectHistory",
    "projectHistoryDiff",
    "projectHistoryCompare",
    "projectHistoryRestore",
    "projectHistorySaveVersion",
    "projectHistoryDeleteVersion",
    "projectResults",
    "projectResultDetail",
    "projectResultStar",
];

fn narval_reply<T: serde::Serialize>(
    response_type: &str,
    request_id: Value,
    result: Result<Result<T, NarvalError>, tokio::task::JoinError>,
) -> Vec<String> {
    workspace_reply_with(response_type, request_id, json!({}), result)
}

fn narval_reply_with<T: serde::Serialize>(
    response_type: &str,
    request_id: Value,
    extra: Value,
    result: Result<Result<T, NarvalError>, tokio::task::JoinError>,
) -> Vec<String> {
    workspace_reply_with(response_type, request_id, extra, result)
}

/// Configuration de la surface Calculs (`ATELIER_RUNS_DIR`, profil Slurm,
/// hôtes réglés dans Réglages > Intégrations), relue à chaque demande pour
/// qu'un réglage enregistré s'applique sans redémarrer ; exécuteur partagé.
fn compute_runtime() -> (ComputeConfig, &'static SystemExec) {
    static EXEC: SystemExec = SystemExec;
    (ComputeConfig::default(), &EXEC)
}

/// Enveloppe commune des réponses « atelier » (Narval, Calculs) :
/// `{type, requestId, ...extra, data | error}`.
fn workspace_reply_with<T: serde::Serialize, E: serde::Serialize>(
    response_type: &str,
    request_id: Value,
    extra: Value,
    result: Result<Result<T, E>, tokio::task::JoinError>,
) -> Vec<String> {
    let mut base = extra.as_object().cloned().unwrap_or_default();
    base.insert("type".into(), json!(response_type));
    base.insert("requestId".into(), request_id);
    match result {
        Ok(Ok(data)) => {
            base.insert(
                "data".into(),
                serde_json::to_value(data).unwrap_or(Value::Null),
            );
        }
        Ok(Err(error)) => {
            base.insert(
                "error".into(),
                serde_json::to_value(error).unwrap_or(Value::Null),
            );
        }
        Err(error) => {
            base.insert(
                "error".into(),
                json!({"code":"internal", "message": format!("tâche atelier interrompue: {error}")}),
            );
        }
    }
    vec![json_msg(Value::Object(base))]
}

/// Route one client JSON text frame.
///
/// Returns messages for the **requesting** client only.
/// When all connected clients must see an update, the message is also
/// `state.publish`ed (subscribers receive it; the requester gets it via the
/// returned list only — handle_socket must not also echo bus to self for the
/// same payload). Currently handle_socket sends returns only and uses bus for
/// *other* sockets: we publish for multi-client and also return so the
/// requester always gets a reply even without bus subscription.
pub async fn route_ws(state: &AppState, text: &str) -> Vec<String> {
    let msg: Value = match serde_json::from_str(text) {
        Ok(m) => m,
        Err(_) => return vec![err("JSON invalide")],
    };
    let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let mut out = match msg_type {
        "ping" => vec![ok(PongMessage::new())],
        "send" => crate::send::handle_send(state, &msg).await,
        "interrupt" => crate::send::handle_interrupt(state, &msg).await,
        "providerStatus" => {
            let force_refresh = msg.get("refresh").and_then(Value::as_bool).unwrap_or(false);
            let target = msg.get("provider").and_then(Value::as_str);
            crate::send::handle_provider_status_opts(state, force_refresh, target).await
        }
        "status" => crate::send::handle_status(state).await,
        "receiptStatus" => {
            let id = msg
                .get("clientMessageId")
                .and_then(Value::as_str)
                .unwrap_or("");
            match state.receipts().get(id) {
                Some(receipt) => vec![json_msg(json!({
                    "type": "sendReceipt",
                    "requestId": msg.get("requestId").cloned().unwrap_or(Value::Null),
                    "clientMessageId": receipt.client_message_id,
                    "threadId": receipt.thread_id,
                    "provider": receipt.provider,
                    "status": receipt.status,
                    "accepted": true,
                    "turnId": receipt.turn_id,
                    "terminalEventId": receipt.terminal_event_id,
                    "issue": receipt.issue,
                    "updatedAt": receipt.updated_at,
                }))],
                None => vec![json_msg(json!({
                    "type": "sendReceipt",
                    "requestId": msg.get("requestId").cloned().unwrap_or(Value::Null),
                    "clientMessageId": id,
                    "status": "unknown",
                    "accepted": false,
                }))],
            }
        }
        "listThreads" => {
            vec![state.threads_snapshot().await]
        }
        "renameThread" => {
            let id = msg.get("threadId").and_then(|v| v.as_str()).unwrap_or("");
            let title = msg.get("title").cloned().unwrap_or(Value::Null);
            {
                let mut store = state.threads().lock().await;
                if store.get(id).is_some() {
                    let _ = store.upsert(json!({"id": id, "title": title}), false);
                }
            }
            broadcast_threads(state).await
        }
        "moveThread" => {
            let id = msg.get("threadId").and_then(|v| v.as_str()).unwrap_or("");
            let target = msg.get("projectRoot").and_then(|v| v.as_str());
            {
                let mut store = state.threads().lock().await;
                let Some(t) = store.get(id).cloned() else {
                    return vec![err_thread(id, "thread introuvable")];
                };
                if t.status == "running" {
                    return vec![err_thread(
                        id,
                        "Ce chat répond encore : attends la fin de sa réponse, puis déplace-le.",
                    )];
                }
                if let Some(reason) = crate::agent_links::move_blocked_reason(&store, id) {
                    return vec![err_thread(id, &reason)];
                }
                let Some(target) = target.filter(|s| s.starts_with('/')) else {
                    return vec![err_thread(id, "projet cible invalide")];
                };
                if target == t.project_root {
                    return vec![];
                }
                let _ = store.upsert(json!({"id": id, "projectRoot": target}), false);
            }
            broadcast_threads(state).await
        }
        "deleteThread" => {
            let id = msg.get("threadId").and_then(|v| v.as_str()).unwrap_or("");
            // Un chat supprimé ne travaille plus : sans arrêt, l'agent
            // continuait de modifier le projet sans que rien ne le montre. Le
            // fournisseur a une seconde pour l'entendre, la suppression
            // n'attend pas plus.
            if state.harness().is_running(id).await {
                let _ = tokio::time::timeout(
                    std::time::Duration::from_secs(1),
                    crate::send::arreter(state, id, None),
                )
                .await;
            }
            state.harness().close_thread(id).await;
            crate::agent_links::on_delete_thread(state, id).await;
            let _ = state.threads().lock().await.delete(id);
            let _ = state.journal().delete_thread(id);
            crate::widgets::purge_thread_widgets(state.app_dir(), id);
            crate::kernel::on_delete_thread(state, id).await;
            broadcast_threads(state).await
        }
        "getHistory" => {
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
        // Chaque sous-agent Codex a son propre rollout ; un sous-agent Claude,
        // son transcript sous la session du parent. La vue du sous-agent
        // demande ce transcript directement, sans dupliquer le prompt parent.
        "getAgentHistory" => {
            let agent_thread_id = msg
                .get("agentThreadId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let parent_thread_id = msg
                .get("parentThreadId")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let parent = state.threads().lock().await.get(parent_thread_id).cloned();
            // Fil Claude : le transcript du sous-agent est sur le disque du CLI,
            // retrouvé même si la session du fil n'est pas celle du tour.
            let claude_session = parent
                .filter(|t| t.provider == "claude")
                .map(|t| t.session_id);
            let events = crate::ws_dispatch::blocking(move || match claude_session {
                Some(session_id) => atelier_providers::load_claude_subagent_history(
                    session_id.as_deref(),
                    &agent_thread_id,
                ),
                None => load_codex_history(&agent_thread_id),
            })
                .await
                .unwrap_or_default()
                .into_iter()
                .filter(|event| event.get("kind").and_then(|v| v.as_str()) != Some("user"))
                .collect::<Vec<_>>();
            vec![json_msg(json!({
                "type": "agentHistory",
                "revision": history_revision(&events),
                "parentThreadId": parent_thread_id,
                "agentThreadId": msg.get("agentThreadId").and_then(|v| v.as_str()).unwrap_or(""),
                "events": events,
            }))]
        }
        "listHighlights" => broadcast_highlights(state).await,
        "listAutomations" => crate::automations::list(state).await,
        "createAutomation" => crate::automations::create(state, &msg).await,
        "updateAutomation" => crate::automations::update(state, &msg).await,
        "deleteAutomation" => crate::automations::delete(state, &msg).await,
        "runAutomationNow" => crate::automations::run_now(state, &msg).await,
        "addHighlight" => {
            let entry = msg.get("highlight").cloned().unwrap_or(json!({}));
            // Drop the mutex before broadcast_highlights (tokio Mutex is not reentrant).
            let result = {
                let mut store = state.highlights().lock().await;
                store.add(entry)
            };
            match result {
                Ok(_) => broadcast_highlights(state).await,
                Err(e) => vec![err(format!("surlignage: {e}"))],
            }
        }
        "removeHighlight" => {
            let id = msg.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let removed = state.highlights().lock().await.remove(id);
            match removed {
                Ok(_) => broadcast_highlights(state).await,
                Err(e) => vec![err(format!("surlignage: {e}"))],
            }
        }
        "getSettings" => match atelier_store::load_settings(&state.settings_path()) {
            Ok(settings) => vec![json_msg(
                json!({"type":"settingsFile","settings": settings}),
            )],
            // Illisible n'est pas « premier lancement » : sans settingsFile, le
            // front ne pousse pas son état local par-dessus, et le bandeau
            // d'erreur (requestType getSettings) dit quel fichier réparer.
            Err(error) => vec![err(format!("Réglages illisibles : {error}"))],
        },
        "importClaudeScience" => {
            // Réglages › Spécialistes : lecture seule de la base de Claude
            // Science (plusieurs Go, l'app peut tourner) hors du runtime async.
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            let home = std::env::var("HOME").map(std::path::PathBuf::from);
            let result = tokio::task::spawn_blocking(move || {
                let home = home.map_err(|_| "HOME introuvable".to_string())?;
                atelier_workspace::import_claude_science(&home)
            })
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
            vec![json_msg(match result {
                Ok(import) => json!({"type":"claudeScienceImport","requestId":request_id,
                    "ok":true,"base":import.base,"specialistes":import.specialistes}),
                Err(error) => json!({"type":"claudeScienceImport","requestId":request_id,
                    "ok":false,"error":error,"specialistes":[]}),
            })]
        }
        // Réglages › Mémoire et cartes de proposition (chantier 3).
        "memoryList" => vec![json_msg(crate::memory::handle_list(state, &msg).await)],
        "memorySave" => vec![json_msg(crate::memory::handle_save(state, &msg).await)],
        "memoryDelete" => vec![json_msg(crate::memory::handle_delete(state, &msg).await)],
        "memoryClaudeSciencePreview" => {
            vec![json_msg(crate::memory::handle_claude_science_preview(state, &msg).await)]
        }
        "memoryClaudeScienceImport" => {
            vec![json_msg(crate::memory::handle_claude_science_import(state, &msg).await)]
        }
        "listMcpServers" => {
            // Fiche d'un spécialiste : quels connecteurs existent sur le Mac
            // (Claude Code, Claude Desktop, Codex), pour signaler les absents.
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            let serveurs = tokio::task::spawn_blocking(|| {
                let Some(home) = std::env::var_os("HOME").map(std::path::PathBuf::from) else {
                    return Vec::new();
                };
                let codex_home = std::env::var_os("CODEX_HOME")
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(|| home.join(".codex"));
                atelier_workspace::mcp_du_mac(&home, &codex_home)
            })
            .await
            .unwrap_or_default();
            vec![json_msg(json!({"type":"mcpServers","requestId":request_id,"serveurs":serveurs}))]
        }
        "listSkillsDuMac" => {
            // Fiche d'un spécialiste : quels skills Claude Code et Codex voient.
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            let skills = tokio::task::spawn_blocking(|| {
                dossiers_des_cli().map(|(home, codex_home)| atelier_workspace::skills_du_mac(&home, &codex_home)).unwrap_or_default()
            })
            .await
            .unwrap_or_default();
            vec![json_msg(json!({"type":"skillsDuMac","requestId":request_id,"skills":skills}))]
        }
        "copySpecialistSkills" => {
            // Bouton « Copier les skills manquants » de la fiche : copie depuis
            // les skills du compte (Claude Code) ou Claude Science, sans rien
            // écraser.
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            let voulus: Vec<String> = msg
                .get("skills")
                .and_then(Value::as_array)
                .map(|v| v.iter().filter_map(Value::as_str).map(str::to_string).take(200).collect())
                .unwrap_or_default();
            let resultat = tokio::task::spawn_blocking(move || {
                dossiers_des_cli().map(|(home, codex_home)| {
                    let bilan = atelier_workspace::copier_skills_manquants(&home, &codex_home, &voulus);
                    (bilan, atelier_workspace::skills_du_mac(&home, &codex_home))
                })
            })
            .await
            .ok()
            .flatten();
            match resultat {
                Some((bilan, skills)) => vec![json_msg(json!({
                    "type":"specialistSkillsCopied","requestId":request_id,"ok":true,"bilan":bilan,"skills":skills
                }))],
                None => vec![json_msg(json!({"type":"specialistSkillsCopied","requestId":request_id,"ok":false}))],
            }
        }
        "saveSettings" => {
            let mut settings = msg.get("settings").cloned().unwrap_or(Value::Null);
            if !settings.is_object() {
                return vec![json_msg(json!({"type":"settingsSaved","ok":false}))];
            }
            let previous = read_settings(&state.settings_path()).unwrap_or_else(|| json!({}));
            let threads = state.threads().lock().await.list();
            let mut rejected = false;
            for thread in threads {
                let root = &thread.project_root;
                if crate::project_folders::scope_changed(root, &previous, &settings)
                    && state.harness().is_running(&thread.id).await
                {
                    if let Some(old) = previous.get("projectFolders").and_then(|v| v.get(root)) {
                        if !settings["projectFolders"].is_object() {
                            settings["projectFolders"] = json!({});
                        }
                        settings["projectFolders"][root] = old.clone();
                    } else {
                        if let Some(map) = settings
                            .get_mut("projectFolders")
                            .and_then(Value::as_object_mut)
                        {
                            map.remove(root);
                        }
                        settings["additionalDirectories"] =
                            json!(previous["additionalDirectories"].as_str().unwrap_or(""));
                    }
                    rejected = true;
                }
            }
            if let Err(error) = atelier_store::load_settings(&state.settings_path()) {
                return vec![json_msg(json!({"type":"settingsSaved","ok":false,
                    "reason":"settings_unreadable","error":error.to_string()}))];
            }
            let ok_flag = write_settings(&state.settings_path(), &settings);
            if rejected {
                vec![
                    json_msg(json!({"type":"settingsSaved","ok":false,"reason":"project_running"})),
                    json_msg(json!({"type":"settingsFile","settings":settings})),
                ]
            } else {
                vec![json_msg(json!({"type":"settingsSaved","ok": ok_flag}))]
            }
        }
        "projectHistory"
        | "projectHistoryDiff"
        | "projectHistoryCompare"
        | "projectHistoryRestore"
        | "projectHistorySaveVersion"
        | "projectHistoryDeleteVersion" => crate::project_history::handle(state, msg_type, &msg).await,
        "projectResults" | "projectResultDetail" | "projectResultStar" => {
            crate::results::handle(state, msg_type, &msg).await
        }
        "getLedger" => {
            let root = msg
                .get("projectRoot")
                .or_else(|| msg.get("root"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let limit = msg.get("limit").and_then(|v| v.as_u64()).unwrap_or(200) as usize;
            let entries = get_ledger(&state.ledger_dir(), root, limit);
            vec![json_msg(json!({
                "type": "ledger",
                "projectRoot": root,
                "entries": entries,
            }))]
        }
        "kernelCells" => crate::kernel::handle_cells(state, &msg).await,
        "kernelStop" => crate::kernel::handle_stop(state, &msg).await,
        "kernelCommand" => crate::kernel::handle_command(state, &msg).await,
        "notebookCommand" => crate::notebook_tool::handle_ws_command(state, &msg).await,
        "notebookInterrupt" => crate::notebook_tool::handle_ws_interrupt(state, &msg).await,
        "upsertThread" => {
            let patch = msg.get("thread").cloned().unwrap_or(msg.clone());
            let result = {
                let mut store = state.threads().lock().await;
                store.upsert(patch, false)
            };
            match result {
                Ok(_) => broadcast_threads(state).await,
                Err(e) => vec![err(e)],
            }
        }

        // --- Porte 4: files / pasted / scan / git / zotero / terminal ---
        "projectFolderCatalog" => {
            let root = msg["projectRoot"].as_str().unwrap_or("").to_string();
            let config = msg["config"].clone();
            let request_id = msg["requestId"].clone();
            let response_root = root.clone();
            let result = crate::ws_dispatch::blocking(move || crate::project_folders::catalog(&root, &config)).await.ok();
            vec![json_msg(json!({"type":"projectFolderCatalog","projectRoot":response_root,"requestId":request_id,"sources":result.clone().unwrap_or_else(|| json!([])),"error":if result.is_none() { Some("catalog_unavailable") } else { None }}))]
        }
        "projectCards" => {
            let roots: Vec<String> = msg["roots"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect();
            let app_dir = state.app_dir().to_path_buf();
            let request_id = msg["requestId"].clone();
            let cards = crate::ws_dispatch::blocking(move || crate::project_home::cards(&roots, &app_dir))
                .await
                .unwrap_or_default();
            vec![json_msg(json!({"type":"projectCards","requestId":request_id,"cards":cards}))]
        }
        "createProject" => {
            // le dossier choisi devient le projet : aucun sous-dossier n'est créé
            let folder = msg["folder"].as_str().unwrap_or("").to_string();
            let template = msg["template"].as_str().map(str::to_string);
            let request_id = msg["requestId"].clone();
            let result = crate::ws_dispatch::blocking(move || {
                crate::project_home::create(&folder, template.as_deref())
            })
            .await
            .unwrap_or_else(|_| Err("Création impossible".into()));
            vec![json_msg(match result {
                Ok(root) => json!({"type":"projectCreated","requestId":request_id,"root":root}),
                Err(error) => json!({"type":"projectCreated","requestId":request_id,"error":error}),
            })]
        }
        "createExampleProject" => {
            // visite guidée : crée ou retrouve ~/Documents/Atelier/Glacier-Exemple
            let request_id = msg["requestId"].clone();
            let result = crate::ws_dispatch::blocking(crate::example_project::create)
                .await
                .unwrap_or_else(|_| Err("Création impossible".into()));
            vec![json_msg(match result {
                Ok(root) => json!({"type":"projectCreated","requestId":request_id,"root":root}),
                Err(error) => json!({"type":"projectCreated","requestId":request_id,"error":error}),
            })]
        }
        "listFiles" => {
            let root = msg
                .get("projectRoot")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            warm_snapshot_index(root);
            let catalog = list_file_catalog(root);
            let mut response = json!({
                "type":"files",
                "projectRoot": root,
                "files": catalog.files,
                "recentFiles": catalog.recent_files,
                // parallèle à recentFiles (ms Unix) : l'accueil dit « quand »
                "recentFilesModified": catalog.recent_modified_ms,
                // Le frontend doit pouvoir DIRE que l'arbre est incomplet :
                // un fichier absent sans avertissement passe pour un fichier
                // inexistant (vécu 2026-09-02, dépôt de 24 414 fichiers).
                "truncated": catalog.tronque,
            });
            if let Some(request_id) = msg.get("requestId") {
                response["requestId"] = request_id.clone();
            }
            vec![json_msg(response)]
        }
        "narvalStatus" => {
            let profile = msg
                .get("profile")
                .and_then(Value::as_str)
                .unwrap_or("narval")
                .to_string();
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            narval_reply(
                "narvalStatus",
                request_id,
                crate::ws_dispatch::blocking(move || narval_status(&profile)).await,
            )
        }
        "narvalSnapshot" => {
            let profile = msg
                .get("profile")
                .and_then(Value::as_str)
                .unwrap_or("narval")
                .to_string();
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            let days = msg
                .get("days")
                .and_then(Value::as_u64)
                .unwrap_or(7)
                .clamp(1, 90) as u32;
            narval_reply(
                "narvalSnapshot",
                request_id,
                crate::ws_dispatch::blocking(move || narval_snapshot(&profile, days)).await,
            )
        }
        "narvalListDirectory" => {
            let profile = msg
                .get("profile")
                .and_then(Value::as_str)
                .unwrap_or("narval")
                .to_string();
            let path = msg
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            let path_out = path.clone();
            narval_reply_with(
                "narvalDirectory",
                request_id,
                json!({"path": path_out}),
                crate::ws_dispatch::blocking(move || narval_list_directory(&profile, &path)).await,
            )
        }
        "narvalInspectJob" => {
            let profile = msg
                .get("profile")
                .and_then(Value::as_str)
                .unwrap_or("narval")
                .to_string();
            let job_id = msg
                .get("jobId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            narval_reply(
                "narvalJobDetail",
                request_id,
                crate::ws_dispatch::blocking(move || narval_inspect_job(&profile, &job_id)).await,
            )
        }
        "narvalRunFiles" => {
            let profile = msg
                .get("profile")
                .and_then(Value::as_str)
                .unwrap_or("narval")
                .to_string();
            let job_id = msg
                .get("jobId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            narval_reply(
                "narvalRunFiles",
                request_id,
                crate::ws_dispatch::blocking(move || narval_run_files(&profile, &job_id)).await,
            )
        }
        "narvalReadText" => {
            let profile = msg
                .get("profile")
                .and_then(Value::as_str)
                .unwrap_or("narval")
                .to_string();
            let path = msg
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let tail_lines = msg.get("tailLines").and_then(Value::as_u64).unwrap_or(400) as u32;
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            narval_reply(
                "narvalText",
                request_id,
                crate::ws_dispatch::blocking(move || narval_read_text(&profile, &path, tail_lines))
                    .await,
            )
        }
        "computeSnapshot" => {
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            // `hosts` absent ou vide → hôtes configurés (le Mac, plus ceux de
            // Réglages > Intégrations) ; fourni mais aucun nom connu →
            // instantané vide + erreur `invalid_hosts` (jamais de repli sur
            // tous les hôtes, qui déclencherait des ssh non demandés).
            let requested: Option<Vec<&str>> = msg
                .get("hosts")
                .and_then(Value::as_array)
                .map(|list| list.iter().filter_map(Value::as_str).collect())
                .filter(|list: &Vec<&str>| !list.is_empty());
            let hosts: Option<Vec<ComputeHost>> = requested.as_ref().map(|list| {
                list.iter()
                    .copied()
                    .filter_map(ComputeHost::parse)
                    .collect()
            });
            let days = msg
                .get("days")
                .and_then(Value::as_u64)
                .unwrap_or(7)
                .clamp(1, 30) as u32;
            if hosts.as_ref().is_some_and(Vec::is_empty) {
                let unknown = requested.unwrap_or_default().join(", ");
                let snapshot = ComputeSnapshot {
                    observed_at: chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
                    runs: Vec::new(),
                    errors: vec![ComputeHostError::new(
                        "?",
                        "invalid_hosts",
                        format!("aucun hôte connu parmi : {unknown}"),
                    )],
                };
                return workspace_reply_with::<_, ComputeHostError>(
                    "computeSnapshot",
                    request_id,
                    json!({}),
                    Ok(Ok(snapshot)),
                );
            }
            workspace_reply_with::<_, ComputeHostError>(
                "computeSnapshot",
                request_id,
                json!({}),
                crate::ws_dispatch::blocking(move || {
                    let (cfg, exec) = compute_runtime();
                    let hosts = hosts.unwrap_or_else(|| cfg.configured_hosts());
                    Ok(compute_snapshot(&cfg, &hosts, days, exec))
                })
                .await,
            )
        }
        "computeReadLog" => {
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            let run_id = msg
                .get("runId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let tail_lines = msg
                .get("tailLines")
                .and_then(Value::as_u64)
                .unwrap_or(200)
                .clamp(1, 400) as u32;
            let run_id_out = run_id.clone();
            workspace_reply_with(
                "computeLog",
                request_id,
                json!({"runId": run_id_out}),
                crate::ws_dispatch::blocking(move || {
                    let (cfg, exec) = compute_runtime();
                    compute_read_log(&cfg, &run_id, tail_lines, exec)
                })
                .await,
            )
        }
        "computeForgetRun" => {
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            let run_id = msg
                .get("runId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let run_id_out = run_id.clone();
            workspace_reply_with(
                "computeForgotRun",
                request_id,
                json!({"runId": run_id_out}),
                crate::ws_dispatch::blocking(move || {
                    let (cfg, exec) = compute_runtime();
                    compute_forget_run(&cfg, &run_id, exec)
                })
                .await,
            )
        }
        // Carte « Lancer / Refuser / Annuler » d'une tâche proposée par
        // l'agent (chantier 4). Le front n'envoie que l'identifiant : le
        // script lancé est celui que le serveur a enregistré et montré.
        "computeJobDecision" => {
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            let job_id = msg.get("jobId").and_then(Value::as_str).unwrap_or("").to_string();
            let decision = msg.get("decision").and_then(Value::as_str).unwrap_or("");
            let always = msg.get("always").and_then(Value::as_bool).unwrap_or(false);
            let backend = crate::compute_jobs::Backend::production();
            let mut reply = json!({"type": "computeJobDecision", "requestId": request_id, "jobId": job_id});
            match crate::compute_jobs::decide(state, &backend, &job_id, decision, always).await {
                Ok(status) => reply["status"] = json!(status),
                Err(error) => reply["error"] = json!(error),
            }
            vec![json_msg(reply)]
        }
        // Fiches d'hôte de Calculs › Hôtes : lecture, édition, import depuis
        // Claude Science. Toutes répondent `computeHosts` (liste à jour).
        "computeHosts" | "computeHostSave" | "computeHostsImport" => {
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            let mut extra = json!({});
            let outcome = match msg_type {
                "computeHostSave" => crate::compute_jobs::save_host(state, &msg).await,
                "computeHostsImport" => {
                    let home = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/tmp".into()));
                    crate::compute_jobs::import_hosts(state, home).await.map(|hosts| {
                        extra = json!({"imported": hosts});
                    })
                }
                _ => Ok(()),
            };
            let backend = crate::compute_jobs::Backend::production();
            let mut reply = crate::compute_jobs::hosts_payload(state, &backend);
            reply["type"] = json!("computeHosts");
            reply["requestId"] = request_id;
            if let Some(imported) = extra.get("imported") {
                reply["imported"] = imported.clone();
            }
            if let Err(error) = outcome {
                reply["error"] = json!(error);
            }
            vec![json_msg(reply)]
        }
        "listCommands" => {
            let root = msg.get("projectRoot").and_then(|v| v.as_str());
            let mut commands = serde_json::to_value(list_commands(root))
                .ok()
                .and_then(|value| value.as_array().cloned())
                .unwrap_or_default();
            // Commande native de l'APP (pas d'un provider) : /ref — gâchette
            // de la recherche de référence (expansion dans send.rs), donc
            // proposée dans tous les chats quel que soit le provider.
            commands.insert(0, json!({"name": "ref", "source": "atelier"}));
            // Commandes internes du CLI actif (compact, context…). Elles ne
            // vivent sur aucun disque, et restent portées par le provider du
            // fil courant — jamais mélangées à celles d'un autre.
            if let Some(provider) = msg
                .get("provider")
                .and_then(Value::as_str)
                .and_then(|id| state.provider(id).map(|p| (id.to_string(), p)))
            {
                let (id, implementation) = provider;
                let known: std::collections::HashSet<String> = commands
                    .iter()
                    .filter_map(|c| c.get("name").and_then(Value::as_str).map(str::to_string))
                    .collect();
                for command in implementation.native_commands() {
                    let Some(name) = command.get("name").and_then(Value::as_str) else {
                        continue;
                    };
                    if known.contains(name) {
                        continue;
                    }
                    commands.push(json!({
                        "name": name,
                        "source": id,
                        "description": command.get("description").and_then(Value::as_str),
                    }));
                }
            }
            let mut response = json!({"type":"commands","commands": commands,"projectRoot":root});
            if let Some(request_id) = msg.get("requestId") {
                response["requestId"] = request_id.clone();
            }
            vec![json_msg(response)]
        }
        "listCodexApps" => {
            let result = match state.provider("codex") {
                Some(provider) => provider.native_command("appsCatalog", msg.clone()).await,
                None => Err("provider Codex absent".into()),
            };
            let mut response = json!({"type": "codexApps", "requestId": msg.get("requestId"),
                "projectRoot": msg.get("projectRoot"), "data": [], "nextCursor": null});
            match result {
                Ok(value) => { response["data"] = value["data"].clone(); response["nextCursor"] = value["nextCursor"].clone(); }
                Err(error) => response["error"] = json!(error),
            }
            vec![json_msg(response)]
        }
        "listPlugins" => {
            let root = msg.get("projectRoot").and_then(Value::as_str).unwrap_or("");
            let response = |plugins: Value, error: Option<String>| {
                json_msg(json!({
                    "type": "plugins", "plugins": plugins, "error": error,
                    "projectRoot": root, "requestId": msg.get("requestId"),
                }))
            };
            let Some(provider) = state.provider("codex") else {
                return vec![response(json!([]), Some("provider Codex absent".into()))];
            };
            match provider
                .native_command("pluginsInstalled", json!({"projectRoot": root}))
                .await
            {
                Ok(value) => vec![response(
                    value.get("plugins").cloned().unwrap_or_else(|| json!([])),
                    value.get("error").and_then(Value::as_str).map(str::to_owned),
                )],
                Err(error) => vec![response(json!([]), Some(error))],
            }
        }
        "listPasted" => {
            let files = list_pasted(state.app_dir());
            vec![json_msg(json!({"type":"pastedList","files": files}))]
        }
        "clearPasted" => {
            let removed = clear_pasted(state.app_dir());
            vec![json_msg(json!({"type":"pastedCleared","removed": removed}))]
        }
        "saveImage" => {
            // La réponse porte le numéro de la demande, refus compris : l'app
            // retrouve l'aperçu, même quand deux images partent ensemble.
            let data_url = msg.get("dataURL").and_then(|v| v.as_str()).unwrap_or("");
            let parts = data_url
                .strip_prefix("data:image/")
                .and_then(|rest| rest.split_once(";base64,"));
            let saved = match parts {
                Some((ext, b64)) => save_image(state.app_dir(), ext, b64),
                None => Err("dataURL d'image invalide".into()),
            };
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            vec![json_msg(match saved {
                Ok(path) => json!({"type":"imageSaved","requestId":request_id,"path":path}),
                Err(error) => json!({"type":"imageSaved","requestId":request_id,"error":error}),
            })]
        }
        "kbAdd" => handle_kb_add(state, &msg).await,
        "kbGbrainPage" | "kbRagdocPage" => handle_kb_gbrain_page(state, &msg).await,
        "kbSourceText" => handle_kb_source_text(state, &msg).await,
        "kbList" => handle_kb_list(state),
        "getTurnContextPreview" => {
            let extra = std::collections::HashMap::from([
                (
                    "kbSourceIds".into(),
                    msg.get("kbSourceIds").cloned().unwrap_or(json!([])),
                ),
                (
                    "kbFullContent".into(),
                    msg.get("kbFullContent").cloned().unwrap_or(json!([])),
                ),
            ]);
            let prepared = crate::kb_block::prepare_knowledge(
                state.app_dir(),
                state.server_dir(),
                Some(&extra),
            );
            vec![
                json!({"type":"turnContextPreview", "requestId":msg.get("requestId"),
                "sources":prepared.sources, "knowledgeText":prepared.block.trim_start()})
                .to_string(),
            ]
        }
        "kbCollection" | "kbTag" | "kbArchive" => handle_kb_organize(state, msg_type, &msg).await,
        "kbRemove" => handle_kb_remove(state, &msg).await,
        "kbPromote" => handle_kb_promote(state, &msg).await,
        "gbrainSearch" | "ragdocSearch" => handle_gbrain_search(state, &msg).await,
        "kbPromotePage" | "kbRagdocPromote" => handle_kb_promote_page(state, &msg).await,
        "articleImport" => handle_article_import(state, &msg).await,
        "articleImportDoi" => handle_article_doi(state, &msg).await,
        "articleWrite" => handle_article_write(state, &msg).await,
        "articleDraft" => handle_article_draft(state, &msg).await,
        "articleReview" | "ragdocStatus" | "ragdocZotero" => handle_ragdoc_workspace(state, &msg).await,
        "articleList" => handle_article_list(state, &msg).await,
        "generateImage" => handle_generate_image(state, &msg).await,
        "apiProviders" => {
            let list = list_api_providers_public(state.app_dir());
            vec![json_msg(json!({"type":"apiProviders","providers": list}))]
        }
        "saveApiProvider" => {
            let provider = msg.get("provider").cloned().unwrap_or(json!({}));
            match save_api_provider(state.app_dir(), provider) {
                Ok(id) => api_providers_changed(state, &id).await,
                Err(e) => vec![err(e)],
            }
        }
        "deleteApiProvider" => {
            let id = msg.get("id").and_then(|v| v.as_str()).unwrap_or("");
            match delete_api_provider(state.app_dir(), id) {
                Ok(()) => api_providers_changed(state, id).await,
                Err(e) => vec![err(e)],
            }
        }
        "scanLocal" => {
            let servers = crate::ws_dispatch::blocking(scan_local)
                .await
                .unwrap_or_default();
            vec![json_msg(json!({"type":"localServers","servers": servers}))]
        }
        "checkFrame" => {
            let url = msg
                .get("url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let blocked = crate::ws_dispatch::blocking(move || check_frame(&url))
                .await
                .unwrap_or(false);
            let url = msg.get("url").and_then(|v| v.as_str()).unwrap_or("");
            vec![json_msg(
                json!({"type":"frameChecked","url": url, "blocked": blocked}),
            )]
        }
        "gitLog" => {
            let root = git_root(state, &msg).await;
            let all = msg.get("all").and_then(Value::as_bool).unwrap_or(false);
            let skip = msg.get("skip").and_then(Value::as_u64).unwrap_or(0) as usize;
            let limit = msg.get("limit").and_then(Value::as_u64).unwrap_or(50) as usize;
            let query = msg.get("query").and_then(Value::as_str).unwrap_or("");
            match git_log(&root, all, skip, limit, query) {
                Ok(page) => vec![json_msg(
                    json!({"type":"gitLog","projectRoot":root,"commits":page.commits,"hasMore":page.has_more,"skip":page.skip}),
                )],
                Err(e) => vec![json_msg(
                    json!({"type":"gitLog","projectRoot":root,"commits":[],"hasMore":false,"error":e.to_string()}),
                )],
            }
        }
        "gitCommitDetails" => {
            let root = git_root(state, &msg).await;
            let sha = msg.get("sha").and_then(Value::as_str).unwrap_or("");
            let patch_only = msg.get("includeDiff").and_then(Value::as_bool) == Some(true);
            let details = if patch_only { git_commit_details(&root, sha) }
                else { atelier_workspace::commit_summary(&root, sha) };
            match details {
                Ok(details) => vec![json_msg(
                    json!({"type":"gitCommitDetails","projectRoot":root,"details":details,"patchOnly":patch_only}),
                )],
                Err(e) => vec![json_msg(
                    json!({"type":"gitCommitDetails","projectRoot":root,"patchOnly":patch_only,"error":e.to_string()}),
                )],
            }
        }
        "gitCommitFileDiff" => {
            let root = git_root(state, &msg).await;
            let sha = msg.get("sha").and_then(Value::as_str).unwrap_or("");
            let path = msg.get("path").and_then(Value::as_str).unwrap_or("");
            let previous = msg.get("previousPath").and_then(Value::as_str);
            match git_commit_file_contents(&root, sha, path, previous) {
                Ok(contents) => vec![json_msg(
                    json!({"type":"gitCommitFileDiff","projectRoot":root,"sha":sha,"path":path,"before":contents.before,"after":contents.after,"binary":contents.binary}),
                )],
                Err(e) => vec![json_msg(
                    json!({"type":"gitCommitFileDiff","projectRoot":root,"sha":sha,"path":path,"error":e.to_string()}),
                )],
            }
        }
        "gitCreateBranchAt"
        | "gitRestoreFileFromCommit"
        | "gitRevertCommit"
        | "gitUndoCommit"
        | "gitResetToCommit"
        | "gitFetch" => {
            let root = git_root(state, &msg).await;
            let sha = msg.get("sha").and_then(Value::as_str).unwrap_or("");
            let expected = msg.get("expectedHead").and_then(Value::as_str);
            let (op, result): (&str, Result<Value, String>) = match msg_type {
                "gitCreateBranchAt" => (
                    "create-branch",
                    git_create_branch_at(
                        &root,
                        msg.get("branch").and_then(Value::as_str).unwrap_or(""),
                        sha,
                    )
                    .map(Value::String)
                    .map_err(|e| e.to_string()),
                ),
                "gitRestoreFileFromCommit" => (
                    "restore-file",
                    git_restore_file_from_commit(
                        &root,
                        sha,
                        msg.get("path").and_then(Value::as_str).unwrap_or(""),
                        expected,
                    )
                    .map(Value::String)
                    .map_err(|e| e.to_string()),
                ),
                "gitRevertCommit" => (
                    "revert",
                    git_revert_commit(&root, sha, expected)
                        .map(Value::String)
                        .map_err(|e| e.to_string()),
                ),
                "gitUndoCommit" => (
                    "undo-commit",
                    git_undo_last_commit(&root, expected)
                        .map(Value::String)
                        .map_err(|e| e.to_string()),
                ),
                "gitResetToCommit" => (
                    "reset",
                    git_reset_to_commit(
                        &root,
                        sha,
                        msg.get("mode").and_then(Value::as_str).unwrap_or("mixed"),
                        expected,
                    )
                    .map(|(head, safety_ref)| json!({"head":head,"safetyRef":safety_ref}))
                    .map_err(|e| e.to_string()),
                ),
                _ => (
                    "fetch",
                    git_fetch_all(&root)
                        .map(Value::String)
                        .map_err(|e| e.to_string()),
                ),
            };
            let mut out = match result {
                Ok(value) => vec![json_msg(
                    json!({"type":"gitHistoryActionDone","op":op,"projectRoot":root,"out":value}),
                )],
                Err(error) => vec![json_msg(
                    json!({"type":"gitHistoryActionDone","op":op,"projectRoot":root,"error":error}),
                )],
            };
            if out
                .first()
                .is_some_and(|message| !message.contains("\"error\""))
            {
                out.extend(git_changed(state, &msg, &root).await);
            }
            out
        }
        "gitStatus" => {
            let root = git_root(state, &msg).await;
            match git_status(&root) {
                Ok(status) => {
                    vec![json_msg(
                        json!({"type":"gitStatus","projectRoot": root, "status": status}),
                    )]
                }
                // Un dossier sans dépôt est un état normal, pas une panne : la
                // surface Git le dit elle-même au lieu d'afficher un arbre propre.
                Err(_) if std::path::Path::new(&root).is_dir() && !atelier_workspace::is_repo(&root) => {
                    vec![json_msg(
                        json!({"type":"gitStatus","projectRoot": root, "status": null, "repo": false}),
                    )]
                }
                Err(e) => vec![err(e.to_string())],
            }
        }
        "gitSwitchBranch" => {
            let root = git_root(state, &msg).await;
            let branch = msg.get("branch").and_then(|v| v.as_str()).unwrap_or("");
            match git_switch_branch(&root, branch) {
                Ok(branch) => {
                    let mut out = vec![json_msg(json!({
                        "type": "gitSyncDone",
                        "op": "switch",
                        "projectRoot": root,
                        "out": branch,
                    }))];
                    out.extend(git_changed(state, &msg, &root).await);
                    out
                }
                Err(error) => vec![json_msg(json!({
                    "type": "gitSyncDone",
                    "op": "switch",
                    "projectRoot": root,
                    "error": error.to_string(),
                }))],
            }
        }
        "gitCreateBranch" => {
            let root = git_root(state, &msg).await;
            let branch = msg.get("branch").and_then(|v| v.as_str()).unwrap_or("");
            match git_create_branch(&root, branch) {
                Ok(branch) => {
                    let mut out = vec![json_msg(json!({
                        "type": "gitSyncDone",
                        "op": "create-branch",
                        "projectRoot": root,
                        "out": branch,
                    }))];
                    out.extend(git_changed(state, &msg, &root).await);
                    out
                }
                Err(error) => vec![json_msg(json!({
                    "type": "gitSyncDone",
                    "op": "create-branch",
                    "projectRoot": root,
                    "error": error.to_string(),
                }))],
            }
        }
        "gitDeleteBranch" => {
            let root = git_root(state, &msg).await;
            let branch = msg.get("branch").and_then(|v| v.as_str()).unwrap_or("");
            match git_delete_branch(&root, branch) {
                Ok(branch) => {
                    let mut out = vec![json_msg(json!({
                        "type": "gitSyncDone",
                        "op": "delete-branch",
                        "projectRoot": root,
                        "out": branch,
                    }))];
                    out.extend(git_changed(state, &msg, &root).await);
                    out
                }
                Err(error) => vec![json_msg(json!({
                    "type": "gitSyncDone",
                    "op": "delete-branch",
                    "projectRoot": root,
                    "error": error.to_string(),
                }))],
            }
        }
        "gitMergeBranch" => {
            let root = git_root(state, &msg).await;
            let branch = msg.get("branch").and_then(|v| v.as_str()).unwrap_or("");
            let mut out = match git_merge_branch(&root, branch) {
                Ok(branch) => vec![json_msg(json!({
                    "type": "gitSyncDone",
                    "op": "merge-branch",
                    "projectRoot": root,
                    "out": branch,
                }))],
                Err(error) => vec![json_msg(json!({
                    "type": "gitSyncDone",
                    "op": "merge-branch",
                    "projectRoot": root,
                    "error": error.to_string(),
                }))],
            };
            out.extend(git_changed(state, &msg, &root).await);
            out
        }
        "gitDiff" => {
            let root = git_root(state, &msg).await;
            let path = msg.get("path").and_then(|v| v.as_str());
            let scope = msg
                .get("scope")
                .and_then(|v| v.as_str())
                .unwrap_or("changes");
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            let base_sha = msg.get("baseSha").and_then(|v| v.as_str());
            let result = if scope == "staged" {
                git_diff_staged(&root, path)
            } else {
                git_diff(&root, path)
            };
            match result {
                Ok(diff) => {
                    let contents =
                        path.and_then(|file| git_diff_contents(&root, file, scope, base_sha).ok());
                    vec![json_msg(json!({
                        "type": "gitDiff",
                        "requestId": request_id,
                        "projectRoot": root,
                        "path": path,
                        "scope": scope,
                        "diff": diff,
                        "before": contents.as_ref().map(|item| item.before.as_str()),
                        "after": contents.as_ref().map(|item| item.after.as_str()),
                        "binary": contents.as_ref().map(|item| item.binary).unwrap_or(false),
                    }))]
                }
                Err(e) => vec![json_msg(json!({
                    "type": "gitDiff",
                    "requestId": request_id,
                    "projectRoot": root,
                    "path": path,
                    "scope": scope,
                    "diff": "",
                    "error": e.to_string(),
                }))],
            }
        }
        "gitStage" => {
            let root = git_root(state, &msg).await;
            let paths = git_paths(&msg);
            match stage_files(&root, &paths) {
                Ok(()) => {
                    let mut out = vec![json_msg(
                        json!({"type":"gitStageDone","projectRoot": root, "paths": paths}),
                    )];
                    out.extend(git_changed(state, &msg, &root).await);
                    out
                }
                Err(e) => vec![err(e.to_string())],
            }
        }
        "gitUnstage" => {
            let root = git_root(state, &msg).await;
            let paths = git_paths(&msg);
            match unstage_files(&root, &paths) {
                Ok(()) => {
                    let mut out = vec![json_msg(
                        json!({"type":"gitUnstageDone","projectRoot": root, "paths": paths}),
                    )];
                    out.extend(git_changed(state, &msg, &root).await);
                    out
                }
                Err(e) => vec![err(e.to_string())],
            }
        }
        "gitRevertFile" => {
            let root = git_root(state, &msg).await;
            let path = msg.get("path").and_then(|v| v.as_str()).unwrap_or("");
            match revert_file(&root, path) {
                Ok(kept) => {
                    // `trashedTo` : où est partie la version écartée (Corbeille
                    // ou .git/atelier-trash) — rien n'est plus supprimé.
                    let mut out = vec![json_msg(json!({
                        "type":"gitRevertFileDone","projectRoot": root, "path": path,
                        "trashedTo": kept.map(|p| p.to_string_lossy().to_string()),
                    }))];
                    out.extend(git_changed(state, &msg, &root).await);
                    out
                }
                Err(e) => vec![err(e.to_string())],
            }
        }
        "gitCommit" => {
            let root = git_root(state, &msg).await;
            let message = msg.get("message").and_then(|v| v.as_str()).unwrap_or("");
            let files: Option<Vec<String>> = msg.get("files").and_then(|v| {
                v.as_array().map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(str::to_string))
                        .collect()
                })
            });
            match git_commit(&root, message, files.as_deref()) {
                Ok(hash) => {
                    let mut out = vec![json_msg(
                        json!({"type":"gitCommitDone","projectRoot": root, "hash": hash}),
                    )];
                    out.extend(git_changed(state, &msg, &root).await);
                    out
                }
                Err(e) => vec![json_msg(json!({
                    "type": "gitCommitError",
                    "projectRoot": root,
                    "message": e.to_string(),
                }))],
            }
        }
        "gitPush" | "gitPull" => {
            let root = git_root(state, &msg).await;
            let op = if msg_type == "gitPush" {
                "push"
            } else {
                "pull"
            };
            let result = if msg_type == "gitPush" {
                git_push(&root)
            } else {
                git_pull(&root)
            };
            let mut out = match result {
                Ok(out) => vec![json_msg(json!({
                    "type": "gitSyncDone",
                    "op": op,
                    "projectRoot": root,
                    "out": out,
                }))],
                Err(e) => vec![json_msg(json!({
                    "type": "gitSyncDone",
                    "op": op,
                    "projectRoot": root,
                    "error": e.to_string(),
                }))],
            };
            out.extend(git_changed(state, &msg, &root).await);
            out
        }
        "gitIgnore" => {
            let root = git_root(state, &msg).await;
            let pattern = msg.get("pattern").and_then(|v| v.as_str()).unwrap_or("");
            match ignore_pattern(&root, pattern) {
                Ok(_) => {
                    let mut out = Vec::new();
                    out.extend(git_changed(state, &msg, &root).await);
                    out
                }
                Err(e) => vec![err(e.to_string())],
            }
        }
        "gitUndoLastTurn" => {
            let thread_id = msg.get("threadId").and_then(|v| v.as_str()).unwrap_or("");
            let store = state.threads().lock().await;
            let Some(t) = store.get(thread_id).cloned() else {
                return vec![err_thread(thread_id, "snapshot introuvable")];
            };
            drop(store);
            let sha = t
                .extra
                .get("lastSnapshot")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if t.project_root.is_empty() || sha.is_empty() {
                return vec![err_thread(thread_id, "snapshot introuvable")];
            }
            // Comme « revenir avant ce message » : ce qui va être écrasé part
            // d'abord à la Corbeille, retouches faites depuis le tour comprises.
            let undone = atelier_workspace::set_aside_before_rewind(&t.project_root, sha, None)
                .and_then(|kept| git_restore(&t.project_root, sha, None).map(|()| kept));
            match undone {
                Ok(kept) => {
                    let mut out = vec![json_msg(json!({
                        "type": "gitUndoLastTurnDone",
                        "threadId": thread_id,
                        "projectRoot": t.project_root,
                        "sha": sha,
                        "setAsideTo": kept.map(|path| path.to_string_lossy().into_owned()),
                    }))];
                    out.push(json_msg(json!({
                        "type": "gitChanged",
                        "threadId": thread_id,
                        "projectRoot": t.project_root,
                    })));
                    out
                }
                Err(e) => vec![json_msg(json!({
                    "type": "gitUndoLastTurnError",
                    "threadId": thread_id,
                    "projectRoot": t.project_root,
                    "sha": sha,
                    "message": e.to_string(),
                }))],
            }
        }
        "zoteroSearch" => {
            // requestId: contract requires an exact echo, success or error
            // branch alike, so every returned message goes through
            // `with_request_id` below rather than being built ad hoc.
            let request_id = msg.get("requestId").filter(|value| value.is_string() || value.is_number()).cloned();
            let with_request_id = |mut v: Value| {
                if let (Some(rid), Some(obj)) = (request_id.as_ref(), v.as_object_mut()) {
                    obj.insert("requestId".into(), json!(rid));
                }
                v
            };
            if !zotero_available() {
                return vec![json_msg(with_request_id(json!({
                    "type": "zoteroItems",
                    "items": [],
                    "error": "zotero-introuvable",
                })))];
            }
            // "q" is the current contract field; "query" is kept for the
            // in-flight front transition.
            let query = msg
                .get("q")
                .or_else(|| msg.get("query"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let tag = msg.get("tag").and_then(|v| v.as_str()).map(str::to_string);
            // "collection" (contract) accepts a numeric or numeric-string
            // collection id; "collectionId" is the legacy field name.
            let collection_id = msg
                .get("collection")
                .and_then(|v| {
                    v.as_i64()
                        .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
                })
                .or_else(|| msg.get("collectionId").and_then(|v| v.as_i64()));
            let fav_only = msg.get("fav").and_then(|v| v.as_bool()).unwrap_or(false);
            // Cap raised 400/2000 -> 5000 so the front can load an entire
            // collection/tag/favorites scope in one request and filter text
            // client-side.
            let limit = msg
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(400)
                .min(5000) as usize;
            let app_dir = state.app_dir().to_path_buf();
            let items = crate::ws_dispatch::blocking(move || {
                zotero_search(&app_dir, &query, collection_id, tag.as_deref(), limit)
            })
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
            match items {
                Ok(mut items) => {
                    let favs = zotero_load_favs(state.app_dir());
                    for it in &mut items {
                        if let Some(obj) = it.as_object_mut() {
                            if let Some(k) = obj.get("key").and_then(|v| v.as_str()) {
                                obj.insert("fav".into(), json!(favs.contains(k)));
                            }
                        }
                    }
                    if fav_only {
                        items.retain(|it| it.get("fav").and_then(|v| v.as_bool()).unwrap_or(false));
                    }
                    vec![json_msg(with_request_id(
                        json!({"type":"zoteroItems","items": items}),
                    ))]
                }
                Err(e) => vec![json_msg(with_request_id(
                    json!({"type":"zoteroItems","items": [], "error": e}),
                ))],
            }
        }
        "zoteroCollections" => {
            if !zotero_available() {
                return vec![json_msg(json!({
                    "type": "zoteroCollections",
                    "collections": [],
                    "error": "zotero-introuvable",
                }))];
            }
            let app_dir = state.app_dir().to_path_buf();
            match crate::ws_dispatch::blocking(move || zotero_collections(&app_dir))
                .await
                .unwrap_or_else(|e| Err(e.to_string()))
            {
                Ok(c) => vec![json_msg(
                    json!({"type":"zoteroCollections","collections": c}),
                )],
                Err(e) => {
                    vec![json_msg(
                        json!({"type":"zoteroCollections","collections": [], "error": e}),
                    )]
                }
            }
        }
        "zoteroFav" => {
            let key = msg.get("key").and_then(|v| v.as_str()).unwrap_or("");
            // "fav" is the current contract field; "on" is kept for the
            // in-flight front transition.
            let on = msg
                .get("fav")
                .and_then(|v| v.as_bool())
                .or_else(|| msg.get("on").and_then(|v| v.as_bool()))
                .unwrap_or(true);
            // Response now always carries "ok" (plus "error" on failure) so
            // the front can roll back an optimistic toggle when the write
            // fails (Zotero closed, base locked, unknown item) instead of
            // the previous silent-failure/generic-error behavior.
            match zotero_toggle_fav(state.app_dir(), key, on) {
                Ok(fav) => vec![json_msg(
                    json!({"type":"zoteroFav","key": key, "fav": fav, "ok": true}),
                )],
                Err(e) => vec![json_msg(
                    json!({"type":"zoteroFav","key": key, "fav": on, "ok": false, "error": e}),
                )],
            }
        }
        "fileCards" => {
            // Cartes « article » des pièces jointes du chat : taille, pages,
            // titre/revue/année (Zotero puis métadonnées du PDF). Lecture
            // seule ; 24 chemins absolus au plus par demande.
            let paths: Vec<String> = msg
                .get("paths")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .filter_map(Value::as_str)
                        .filter(|p| p.starts_with('/'))
                        .take(24)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let app_dir = state.app_dir().to_path_buf();
            let cards = crate::ws_dispatch::blocking(move || {
                paths
                    .iter()
                    .map(|path| {
                        crate::file_cards::file_card(std::path::Path::new(path), |pdf| {
                            atelier_workspace::zotero_item_for_pdf_path(&app_dir, pdf).map(|item| {
                                crate::file_cards::KnownReference {
                                    title: item.title,
                                    journal: item.publication,
                                    year: item.year,
                                }
                            })
                        })
                    })
                    .collect::<Vec<_>>()
            })
            .await
            .unwrap_or_default();
            vec![json_msg(json!({"type": "fileCards", "cards": cards}))]
        }
        "zoteroDigest" => {
            let key = msg
                .get("key")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let cite_key = msg
                .get("citeKey")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let slug: String = if !cite_key.is_empty() {
                cite_key.clone()
            } else {
                key.clone()
            }
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '_' || *c == '-')
            .collect();
            let path = if slug.is_empty() {
                None
            } else {
                Some(
                    state
                        .app_dir()
                        .join("paper-digests")
                        .join(format!("{slug}.md")),
                )
            };
            let digest = path.as_ref().and_then(|p| std::fs::read_to_string(p).ok());
            let pdf_key = msg.get("pdfKey").and_then(|v| v.as_str()).unwrap_or("");
            let pdf_file = msg.get("pdfFile").and_then(|v| v.as_str()).unwrap_or("");
            let pdf_path = pdf_absolute_path(pdf_key, pdf_file);
            vec![json_msg(json!({
                "type": "zoteroDigest",
                "key": key,
                "citeKey": cite_key,
                "digest": digest,
                "path": path,
                "pdfPath": pdf_path,
            }))]
        }
        "termOpen" => {
            let term_id = msg.get("termId").and_then(|v| v.as_str()).unwrap_or("");
            let cwd = msg.get("cwd").and_then(|v| v.as_str());
            let cols = msg.get("cols").and_then(|v| v.as_u64()).unwrap_or(80) as u16;
            let rows = msg.get("rows").and_then(|v| v.as_u64()).unwrap_or(24) as u16;
            state.terminals().open(term_id, cwd, cols, rows);
            // Flush any immediate data
            term_events(state)
        }
        "termInput" => {
            let term_id = msg.get("termId").and_then(|v| v.as_str()).unwrap_or("");
            let data = msg.get("data").and_then(|v| v.as_str()).unwrap_or("");
            state.terminals().input(term_id, data);
            term_events(state)
        }
        "termResize" => {
            let term_id = msg.get("termId").and_then(|v| v.as_str()).unwrap_or("");
            let cols = msg.get("cols").and_then(|v| v.as_u64()).unwrap_or(80) as u16;
            let rows = msg.get("rows").and_then(|v| v.as_u64()).unwrap_or(24) as u16;
            state.terminals().resize(term_id, cols, rows);
            vec![]
        }
        "termClose" => {
            let term_id = msg.get("termId").and_then(|v| v.as_str()).unwrap_or("");
            state.terminals().close(term_id);
            term_events(state)
        }

        // --- Porte 9: remaining Node router cases ---
        "setupStatus" => {
            // `probe` : ne sonder que ces fournisseurs (poignée de main de
            // connexion : Claude et Codex) ; les autres gardent la ligne
            // historique sans lancer leur CLI.
            let only: Option<Vec<String>> = msg.get("probe").and_then(Value::as_array).map(|ids| {
                ids.iter().filter_map(Value::as_str).map(str::to_string).collect()
            });
            handle_setup_status(state, only.as_deref()).await
        }
        "integrations" => handle_integrations(state).await,
        "saveIntegrations" => handle_save_integrations(state, &msg).await,
        "refreshProviders" => handle_refresh_providers(state).await,
        "environmentStatus" => handle_environment_status(state).await,
        "listApiModels" => handle_list_api_models(state, &msg).await,
        "exportThread" => handle_export_thread(state, &msg).await,
        "savePlan" => handle_save_plan(state, &msg, false).await,
        "exportPlan" => handle_save_plan(state, &msg, true).await,
        "listSessions" => {
            let provider = msg.get("provider").and_then(Value::as_str).unwrap_or("");
            let sessions = if provider == "codex" {
                crate::ws_dispatch::blocking(list_codex_sessions)
                    .await
                    .unwrap_or_default()
            } else if let Some(p) = state.provider(provider) {
                // Listing natif (kimi : session/list ACP) — jamais le parser
                // de fichiers Codex pour un provider qui a le sien (plan 046).
                let project_root = msg
                    .get("projectRoot")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                p.list_sessions(&project_root).await.unwrap_or_default()
            } else {
                Vec::new()
            };
            vec![json_msg(json!({
                "type": "sessions",
                "provider": provider,
                "sessions": sessions,
            }))]
        }
        "importSession" => {
            let short = msg
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .or_else(|| {
                    msg.get("sessionId")
                        .and_then(|v| v.as_str())
                        .map(|s| s.chars().take(8).collect::<String>())
                })
                .unwrap_or_else(|| "session".into());
            let title = format!("⤓ {short}");
            let patch = json!({
                "id": msg.get("newThreadId"),
                "projectRoot": msg.get("projectRoot").cloned().unwrap_or(json!("")),
                "provider": msg.get("provider"),
                "title": title,
                "sessionId": msg.get("sessionId"),
                "status": "idle",
            });
            let result = {
                let mut store = state.threads().lock().await;
                store.upsert(patch, false)
            };
            match result {
                Ok(_) => broadcast_threads(state).await,
                Err(e) => vec![err(e)],
            }
        }
        "forkThread" => handle_fork_thread(state, &msg).await,
        "prepareMessageEdit" => crate::message_edits::prepare(state, &msg).await,
        "createLinkedThread" => crate::agent_links::handle_create_linked_thread(state, &msg).await,
        "mentionAgent" => crate::agent_links::handle_mention_agent(state, &msg).await,
        "setLinkedThreadPaused" => crate::agent_links::handle_set_link_paused(state, &msg).await,
        "unlinkThread" => crate::agent_links::handle_unlink_thread(state, &msg).await,
        "revert" => handle_revert(state, &msg).await,
        "clientLog" => {
            let note = msg
                .get("note")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .chars()
                .take(300)
                .collect::<String>();
            let out = json_msg(json!({"type":"clientLog","note": note}));
            state.publish(out.clone());
            vec![out]
        }
        // Un client ouvre ce fil, ou retrouve sa connexion : si une réponse s'y
        // écrit, il lui manque ce qui est déjà écrit. Le harnais le redit sur
        // le bus, seul canal où rien ne double les morceaux suivants.
        //
        // Une demande d'accord, elle, ne se rattache pas au « dernier client
        // qui a dit bonjour » (un seul emplacement pour tout Atelier : l'iPhone
        // qui lisait un fil volait les accords du bureau, et inversement).
        "clientHello" => {
            if let Some(thread_id) = msg.get("threadId").and_then(Value::as_str) {
                state.harness().redire(thread_id).await;
            }
            vec![]
        }
        "permissionResponse" => vec![],
        "interactionResponse" => {
            let request_id = msg.get("requestId").and_then(Value::as_str).unwrap_or("");
            let thread_id = msg.get("threadId").and_then(Value::as_str).unwrap_or("");
            let response = msg.get("response").cloned().unwrap_or(Value::Null);
            let waiter = {
                let mut waiters = state.interaction_waiters().lock().await;
                // Tout client authentifié (bureau, appareil associé) peut
                // répondre ; la première réponse retire la demande.
                let valid = waiters
                    .get(request_id)
                    .is_some_and(|waiter| waiter.thread_id == thread_id);
                if valid {
                    waiters.remove(request_id)
                } else {
                    None
                }
            };
            let Some(waiter) = waiter else {
                return crate::interactions::reponse_tardive(state, thread_id, request_id).await;
            };
            if response.get("allow").and_then(Value::as_bool) == Some(true)
                && response.get("scope").and_then(Value::as_str) == Some("session")
            {
                state
                    .approval_sessions()
                    .lock()
                    .await
                    .insert(thread_id.to_string());
            }
            let echecs = match &waiter.accord {
                Some(accord) => crate::permissions::apres_la_reponse(state, thread_id, accord, &response).await,
                None => vec![],
            };
            let _ = waiter.tx.send(response);
            echecs
        }
        "setPermissionMode" => crate::permissions::choisir_le_mode(state, &msg).await,
        "forgetPermission" => crate::permissions::retirer_un_accord(state, &msg).await,
        "retitleAll" => handle_retitle_all(state).await,
        "requestReview" => crate::review::handle_request_review(state, &msg).await,
        "getReviews" => crate::review::handle_get_reviews(state, &msg).await,
        "getUsage" => handle_get_usage(state).await,
        "quickAsk" => handle_quick_ask(state, &msg).await,
        "quickAskStop" => handle_quick_ask_stop(state, &msg),
        "qaPromote" => handle_qa_promote(state, &msg).await,
        "codexCompact" => {
            let thread_id = msg.get("threadId").and_then(|v| v.as_str()).unwrap_or("");
            let thread = state.threads().lock().await.get(thread_id).cloned();
            let refus = |raison: &str| vec![err_thread(thread_id, format!("La compaction n'a pas commencé : {raison}"))];
            let Some(thread) = thread else {
                return refus("cette conversation n'existe plus.");
            };
            let Some(provider) = state.provider(&thread.provider) else {
                return refus(&crate::agent_mcp::provider_absent(&thread.provider));
            };
            let mcp = atelier_mcp_param(state, &thread).await;
            let thread = match crate::copie::faire(state, provider.as_ref(), thread, mcp.as_ref()).await {
                Ok(thread) => thread,
                Err(raison) => return refus(&raison),
            };
            match provider
                .native_command(
                    "compact",
                    json!({
                        "threadId": thread_id,
                        "sessionId": thread.session_id,
                        "projectRoot": thread.project_root,
                        "permissionMode": crate::thread_settings::permission_mode(&thread),
                        "atelierMcp": mcp,
                    }),
                )
                .await
            {
                // `thread/compact/start` DÉMARRE une compaction, il ne la
                // termine pas — c'est un tour à part entière (d'où le refus
                // « cannot steer a compact turn » côté serveur). Émettre
                // `__compacted` sur l'accusé annonçait la fin au démarrage, et
                // faisait DOUBLON : Codex signale lui-même sa compaction par
                // l'item `contextCompaction` (inProgress puis completed,
                // codex_parse.rs). On laisse donc le flux faire foi, exactement
                // comme pour une compaction automatique.
                Ok(_) => vec![],
                Err(error) => refus(&error),
            }
        }
        "codexClear" => handle_codex_clear(state, &msg).await,
        "goalSet" | "goalGet" | "goalClear" => {
            let thread_id = msg.get("threadId").and_then(|v| v.as_str()).unwrap_or("");
            let thread = state.threads().lock().await.get(thread_id).cloned();
            let command = match msg.get("type").and_then(Value::as_str) {
                Some("goalSet") => "goalSet",
                Some("goalClear") => "goalClear",
                _ => "goalGet",
            };
            // `goalGet` part tout seul à l'ouverture d'une conversation : s'il
            // échoue (Codex absent ou trop ancien), personne n'a rien demandé.
            let refus = |raison: &str| {
                let geste = match command {
                    "goalSet" => "changé",
                    "goalClear" => "été retiré",
                    _ => {
                        tracing::warn!(thread_id, raison, "objectif de Codex illisible");
                        return vec![];
                    }
                };
                vec![err_thread(thread_id, format!("L'objectif n'a pas {geste} : {raison}"))]
            };
            let Some(thread) = thread else {
                return refus("cette conversation n'existe plus.");
            };
            if thread.provider != "codex" {
                return refus("seul Codex sait poursuivre un objectif.");
            }
            let Some(provider) = state.provider("codex") else {
                return refus(&crate::agent_mcp::provider_absent("codex"));
            };
            let mcp = atelier_mcp_param(state, &thread).await;
            // Tant que la copie n'est pas faite, l'objectif de la session est celui
            // d'un autre chat : ce que montre celui-ci fait foi.
            let thread = match (command, crate::copie::en_attente(&thread)) {
                (_, None) => thread,
                ("goalSet", _) => match crate::copie::faire(state, provider.as_ref(), thread, mcp.as_ref()).await {
                    Ok(thread) => thread,
                    Err(raison) => return refus(&raison),
                },
                ("goalClear", _) => {
                    crate::goals::retirer(state, thread_id).await;
                    return vec![];
                }
                _ => return vec![],
            };
            let mut params = json!({
                "threadId": thread_id,
                "sessionId": thread.session_id,
                "projectRoot": thread.project_root,
                "permissionMode": crate::thread_settings::permission_mode(&thread),
                "atelierMcp": mcp,
            });
            if command == "goalSet" {
                params["objective"] = msg.get("objective").cloned().unwrap_or(Value::Null);
                params["status"] = msg.get("status").cloned().unwrap_or(json!("active"));
                params["tokenBudget"] = msg.get("tokenBudget").cloned().unwrap_or(Value::Null);
            }
            match provider.native_command(command, params).await {
                // Native responses and notifications share the ordered RPC event pump.
                Ok(_) => vec![],
                Err(error) => refus(&error),
            }
        }
        "generateCommitMsg" => {
            let root = git_root(state, &msg).await;
            let scope = msg
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or("changes");
            if scope != "staged" && scope != "changes" {
                return vec![json_msg(json!({
                    "type": "commitMsg",
                    "projectRoot": root,
                    "error": "Portée de génération Git invalide.",
                }))];
            }
            let diff = match if scope == "staged" {
                git_diff_staged(&root, None)
            } else {
                git_diff(&root, None)
            } {
                Ok(diff) => diff,
                Err(error) => {
                    return vec![json_msg(json!({
                        "type": "commitMsg",
                        "projectRoot": root,
                        "error": error.to_string(),
                    }))]
                }
            };
            if diff.trim().is_empty() {
                return vec![json_msg(json!({
                    "type": "commitMsg",
                    "projectRoot": root,
                    "error": "Aucun changement à résumer.",
                }))];
            }
            {
                let Some(provider) = state.provider("claude") else {
                    return vec![json_msg(json!({
                        "type": "commitMsg",
                        "projectRoot": root,
                        "error": "Claude Code est indisponible pour générer le message.",
                    }))];
                };
                match provider.commit_message(&diff, &root).await {
                    Ok(Some(details)) => vec![json_msg(json!({
                        "type": "commitMsg",
                        "projectRoot": root,
                        "message": details.title,
                        "description": details.description,
                        "provider": provider.id(),
                    }))],
                    Ok(None) => vec![json_msg(json!({
                        "type": "commitMsg",
                        "projectRoot": root,
                        "error": "L’IA n’a retourné aucun message de commit.",
                    }))],
                    Err(error) => vec![json_msg(json!({
                        "type": "commitMsg",
                        "projectRoot": root,
                        "error": error,
                    }))],
                }
            }
        }
        "reformulerConsigne" => {
            let request_id = msg.get("requestId").cloned().unwrap_or(Value::Null);
            let provider_id = msg.get("provider").and_then(Value::as_str).unwrap_or("");
            let Some(provider) = state.provider(provider_id) else {
                return vec![json_msg(json!({
                    "type": "consigneReformulee",
                    "requestId": request_id,
                    "texte": Value::Null,
                }))];
            };
            let nom = msg.get("nom").and_then(Value::as_str).unwrap_or("");
            let description = msg.get("description").and_then(Value::as_str).unwrap_or("");
            let texte = msg.get("texte").and_then(Value::as_str).unwrap_or("");
            let model = msg.get("model").and_then(Value::as_str).unwrap_or("");
            let project_root = msg.get("projectRoot").and_then(Value::as_str).unwrap_or("");
            let rewrite = msg
                .get("rewrite")
                .cloned()
                .and_then(|value| serde_json::from_value::<atelier_providers::RewriteOptions>(value).ok());
            let resultat = provider
                .reformuler_consigne_with_options(
                    nom,
                    description,
                    texte,
                    model,
                    project_root,
                    rewrite.as_ref(),
                )
                .await;
            vec![json_msg(json!({
                "type": "consigneReformulee",
                "requestId": request_id,
                "texte": resultat,
            }))]
        }
        "pinPassage" => handle_pin_passage(state, &msg),
        "listPins" => handle_list_pins(state, &msg),
        "unpinPassage" => handle_unpin_passage(state, &msg),
        "zoteroAddPdf" => {
            let paths = msg
                .get("paths")
                .and_then(|value| value.as_array())
                .map(|values| {
                    values
                        .iter()
                        .filter_map(|value| value.as_str().map(str::to_string))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let results = zotero_add_pdfs(state.app_dir(), paths).await;
            vec![json_msg(json!({
                "type": "zoteroAddResult",
                "results": results,
            }))]
        }

        other => vec![err(format!("type inconnu: {other}"))],
    };
    // Always flush PTY output that arrived since last message.
    if msg_type != "termOpen" && msg_type != "termInput" && msg_type != "termClose" {
        out.extend(term_events(state));
    }
    out
}

async fn git_root(state: &AppState, msg: &Value) -> String {
    if let Some(r) = msg
        .get("root")
        .or_else(|| msg.get("projectRoot"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        return r.to_string();
    }
    if let Some(tid) = msg.get("threadId").and_then(|v| v.as_str()) {
        if let Some(t) = state.threads().lock().await.get(tid) {
            return t.project_root.clone();
        }
    }
    String::new()
}

fn git_paths(msg: &Value) -> Vec<String> {
    if let Some(paths) = msg.get("paths").and_then(Value::as_array) {
        return paths
            .iter()
            .filter_map(Value::as_str)
            .filter(|path| !path.is_empty())
            .map(str::to_string)
            .collect();
    }
    msg.get("path")
        .and_then(Value::as_str)
        .filter(|path| !path.is_empty())
        .map(|path| vec![path.to_string()])
        .unwrap_or_default()
}

async fn git_changed(state: &AppState, msg: &Value, root: &str) -> Vec<String> {
    let thread_id = msg.get("threadId").cloned().unwrap_or(Value::Null);
    let out = json_msg(json!({
        "type": "gitChanged",
        "threadId": thread_id,
        "projectRoot": root,
    }));
    state.publish(out.clone());
    vec![out]
}

fn term_events(state: &AppState) -> Vec<String> {
    state
        .terminals()
        .drain_events()
        .into_iter()
        .map(|ev| match ev {
            TermEvent::Data { term_id, data } => {
                json_msg(json!({"type":"termData","termId": term_id, "data": data}))
            }
            TermEvent::Exit { term_id, exit_code } => {
                json_msg(json!({"type":"termExit","termId": term_id, "exitCode": exit_code}))
            }
        })
        .collect()
}

/// Capacité MCP pour une COMMANDE NATIVE codex (compact, goal).
/// L'app-server n'applique `config.mcp_servers` qu'à la PREMIÈRE ouverture
/// d'une session (sondes 2026-08-31) — or ces commandes partent dès
/// l'ouverture d'un fil, AVANT le premier tour : sans capacité ici, la
/// session naît sans serveurs MCP et les tours suivants ne peuvent plus les
/// lui donner. turn_id=None : hors tour, le grant garde son tour courant.
async fn atelier_mcp_param(state: &AppState, thread: &atelier_store::Thread) -> Option<Value> {
    if !crate::agent_mcp::should_launch_mcp(&thread.provider) {
        return None;
    }
    match crate::agent_mcp::issue_mcp_launch(
        state,
        &thread.id,
        &thread.project_root,
        &thread.provider,
        thread.session_id.clone(),
        crate::agent_mcp::provider_label(&thread.provider),
        None,
        false,
    )
    .await
    {
        Ok(launch) => Some(json!({
            "command": launch.command,
            "serverName": launch.server_name,
            "env": launch.env,
        })),
        Err(_) => None,
    }
}

/// Dossier personnel et `CODEX_HOME` (défaut `~/.codex`).
fn dossiers_des_cli() -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    let codex_home = std::env::var_os("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    Some((home, codex_home))
}

pub(crate) async fn broadcast_threads(state: &AppState) -> Vec<String> {
    vec![state.threads_snapshot().await]
}

/// Liste des surlignages. `highlights.json` illisible : une erreur
/// (`requestType` listHighlights, donc le bandeau de l'app et ses nouveaux
/// essais) plutôt qu'une liste vide qui ferait croire qu'il n'y en a plus.
async fn broadcast_highlights(state: &AppState) -> Vec<String> {
    let mut store = state.highlights().lock().await;
    store.refresh();
    if let Some(error) = store.load_error() {
        return vec![json_msg(json!({
            "type": "error",
            "requestType": "listHighlights",
            "message": format!("Surlignages illisibles : {error}"),
        }))];
    }
    let list = store.list();
    vec![json_msg(json!({"type":"highlights","highlights": list}))]
}

fn ok<T: serde::Serialize>(v: T) -> String {
    serde_json::to_string(&v).unwrap_or_else(|_| r#"{"type":"error","message":"serialize"}"#.into())
}

pub(crate) fn json_msg(v: Value) -> String {
    serde_json::to_string(&v).unwrap_or_else(|_| r#"{"type":"error","message":"serialize"}"#.into())
}

/// Chauffe l'index de snapshot du projet, en tâche de fond, dès son ouverture.
/// Le premier `git add -A` d'un dépôt doit hacher tout le worktree (~45 s sur
/// 55 Go) ; le payer ici plutôt qu'au premier message le sort du chemin
/// critique. Une seule fois par dépôt et par processus : ensuite l'index est
/// chaud et le snapshot coûte ~0,1 s.
fn warm_snapshot_index(project_root: &str) {
    use std::collections::HashSet;
    use std::sync::{Mutex, OnceLock};

    if project_root.is_empty() {
        return;
    }
    static WORKERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let Ok(permit) = WORKERS.try_acquire() else { return; };
    static WARMED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let already = {
        let mut guard = WARMED
            .get_or_init(|| Mutex::new(HashSet::new()))
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        !guard.insert(project_root.to_string())
    };
    if already {
        return;
    }
    let root = project_root.to_string();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        // Échec sans conséquence : ce n'est qu'un préchauffage. Le tour
        // reconstruira l'index lui-même si besoin.
        let _ = atelier_workspace::snapshot(&root);
    });
}

pub(crate) fn err(message: impl Into<String>) -> String {
    ok(ErrorMessage::new(message))
}

async fn handle_setup_status(state: &AppState, only: Option<&[String]>) -> Vec<String> {
    let mut providers: Vec<Value> = Vec::new();
    let without_key: std::collections::HashSet<String> = list_api_providers_public(state.app_dir())
        .into_iter()
        .filter(|p| p["keyMissing"] == json!(true))
        .filter_map(|p| p["id"].as_str().map(str::to_string))
        .collect();
    for p in atelier_providers::provider_status_list(Some(state.app_dir())) {
        let live = state.provider(&p.id);
        let probed = only.is_none_or(|ids| ids.iter().any(|id| id == &p.id));
        // Sonde dédiée (kimi, plan 046 étape 10) : états
        // not_installed/version_unsupported/login_needed/model_config_needed/
        // ready/protocol_error, chemin réel du binaire et masquage signalé.
        if let Some(probe) = match &live {
            Some(provider) if probed => provider.setup_probe().await,
            _ => None,
        } {
            let shadowed = probe.get("shadowed").and_then(Value::as_str);
            providers.push(json!({
                "id": p.id,
                "label": p.label,
                "kind": p.kind,
                "installed": probe.get("state").and_then(Value::as_str) != Some("not_installed"),
                "version": probe.get("version").cloned().unwrap_or(Value::Null),
                "binPath": probe.get("binPath").cloned().unwrap_or(Value::Null),
                "auth": probe.get("state").cloned().unwrap_or(json!("unknown")),
                // Sonde sans découverte de modèles (Claude, Codex) : catalogue.
                "models": probe.get("models").cloned().unwrap_or(json!(p.models.len())),
                "defaultModel": p.default_model,
                "loginCommand": probe.get("loginCommand").cloned().unwrap_or(Value::Null),
                "installCommand": agent_install_command(&p.id),
                "modelError": match shadowed {
                    Some(official) => json!(format!(
                        "installation officielle masquée : {official} (binaire utilisé : {})",
                        probe.get("binPath").and_then(Value::as_str).unwrap_or("?")
                    )),
                    None => probe.get("error").cloned().unwrap_or(Value::Null),
                },
            }));
            continue;
        }
        let installed = live.is_some() || p.kind == "api";
        providers.push(json!({
            "id": p.id,
            "label": p.label,
            "kind": p.kind,
            "installed": installed,
            "version": Value::Null,
            "binPath": Value::Null,
            "auth": if without_key.contains(&p.id) {
                "missing_key"
            } else if installed {
                "ready"
            } else {
                "not_installed"
            },
            "installCommand": agent_install_command(&p.id),
            "models": p.models.len(),
            "defaultModel": p.default_model,
            "modelError": Value::Null,
        }));
    }
    vec![json_msg(json!({
        "type": "setupStatus",
        "status": {
            "runtime": {
                "node": "rust",
                "version": env!("CARGO_PKG_VERSION"),
                "bundled": false,
            },
            "sidecar": {
                "pid": std::process::id(),
                "startedAt": state.started_at(),
                "appVersion": state.app_version(),
                "bundleHash": state.bundle_hash(),
                "dir": state.server_dir(),
            },
            "providers": providers,
        }
    }))]
}

async fn handle_get_usage(state: &AppState) -> Vec<String> {
    let entries = get_all_ledgers(&state.ledger_dir(), 500);
    let now = chrono::Local::now();
    let mut models = serde_json::Map::new();
    for e in entries {
        let ts = e.get("ts").and_then(|v| v.as_str()).unwrap_or("");
        if !crate::usage::same_day(ts, &now) {
            continue;
        }
        let key = e
            .get("model")
            .or_else(|| e.get("provider"))
            .and_then(|v| v.as_str())
            .unwrap_or("?")
            .to_string();
        let entry = models.entry(key).or_insert(json!({"turns":0,"output":0}));
        if let Some(obj) = entry.as_object_mut() {
            let turns = obj.get("turns").and_then(|v| v.as_u64()).unwrap_or(0) + 1;
            let out = obj.get("output").and_then(|v| v.as_u64()).unwrap_or(0)
                + e.pointer("/usage/output")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
            obj.insert("turns".into(), json!(turns));
            obj.insert("output".into(), json!(out));
        }
    }
    let providers = crate::usage::collect_providers().await;
    if let Some(oc_models) = providers
        .pointer("/opencode/data/models")
        .and_then(Value::as_object)
    {
        for (model_id, stats) in oc_models {
            models.entry(model_id.clone()).or_insert_with(|| stats.clone());
        }
    }
    // Clés legacy claude/codex = miroir de providers.* (anciens clients).
    let legacy = |k: &str| providers.get(k).cloned().unwrap_or(Value::Null);
    vec![json_msg(json!({
        "type": "usage",
        "providers": providers,
        "claude": legacy("claude"),
        "codex": legacy("codex"),
        "models": models,
    }))]
}

async fn handle_codex_clear(state: &AppState, msg: &Value) -> Vec<String> {
    let thread_id = msg.get("threadId").and_then(|v| v.as_str()).unwrap_or("");
    if thread_id.is_empty() {
        return vec![err("threadId requis")];
    }
    {
        let mut store = state.threads().lock().await;
        if store.get(thread_id).is_some() {
            // Rien d'avant ne doit revenir avec le message suivant.
            let _ = store.upsert(
                json!({
                    "id": thread_id, "sessionId": null, "forkPending": false, "forkAt": null,
                    "forkContext": null, "messagesNonLus": null,
                }),
                false,
            );
        }
    }
    // Journal frontier marker (best-effort).
    // Allocateur atomique : ce site collisionnait aussi avec les autres
    // écrivains de séquences pour le même fil (inventaire complété suite au
    // ruling contrôleur du 2026-08-28 — le brief initial n'en listait que
    // trois, incomplet).
    let _ = state.journal().append(&json!({
        "kind": "tool",
        "name": "__session-cleared",
        "meta": {
            "threadId": thread_id,
            "provider": "codex",
            "eventId": uuid_v4(),
            "sequence": state.journal().next_sequence(thread_id),
            "durable": true,
            "origin": "atelier",
        }
    }));
    broadcast_threads(state).await
}

fn uuid_v4() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Seedream image gen (broadcast-friendly). Codex engine deferred → clear error.
async fn handle_generate_image(state: &AppState, msg: &Value) -> Vec<String> {
    let prompt = msg
        .get("prompt")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let size = msg
        .get("size")
        .and_then(|v| v.as_str())
        .unwrap_or("2K")
        .to_string();
    let engine = msg
        .get("engine")
        .and_then(|v| v.as_str())
        .unwrap_or("seedream");
    let edit_from = msg
        .get("editFrom")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let root = {
        let r = msg
            .get("projectDir")
            .or_else(|| msg.get("projectRoot"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        match r {
            Some(r) => r,
            None => git_root(state, msg).await,
        }
    };

    if engine == "codex" {
        let out = json_msg(json!({
            "type": "imageGenerated",
            "projectRoot": root,
            "path": null,
            "error": "engine=codex (gpt-image) non disponible (chemin Node retiré, plan 065 phase A) : utilise engine=seedream",
        }));
        state.publish(out.clone());
        return vec![out];
    }
    if prompt.is_empty() {
        let out = json_msg(json!({
            "type": "imageGenerated",
            "projectRoot": root,
            "path": null,
            "error": "prompt requis",
        }));
        state.publish(out.clone());
        return vec![out];
    }

    // Long request (~minutes): run in background, deliver via bus so a socket
    // reconnect still receives the result (Node uses broadcast for the same reason).
    let state_bg = state.clone();
    let app_dir = state.app_dir().to_path_buf();
    let root_bg = root.clone();
    tokio::spawn(async move {
        let edit_uri = edit_from.as_ref().and_then(|path| {
            let bytes = std::fs::read(path).ok()?;
            use base64::Engine;
            let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
            Some(format!("data:image/png;base64,{b64}"))
        });
        let result =
            atelier_providers::generate_image(&app_dir, &prompt, &size, edit_uri.as_deref()).await;
        let payload = match result {
            Ok(r) => {
                let dir = std::path::Path::new(&root_bg).join("generated");
                let write = (|| -> Result<(String, String, Value), String> {
                    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                    let ts = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_millis())
                        .unwrap_or(0);
                    let base = format!("fig_{ts}");
                    let image_path = dir.join(format!("{base}.png"));
                    let meta_path = dir.join(format!("{base}.json"));
                    let b64 = r
                        .get("b64")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| "b64 manquant".to_string())?;
                    use base64::Engine;
                    let bytes = base64::engine::general_purpose::STANDARD
                        .decode(b64)
                        .map_err(|e| e.to_string())?;
                    std::fs::write(&image_path, bytes).map_err(|e| e.to_string())?;
                    let meta = json!({
                        "prompt": prompt,
                        "engine": "seedream",
                        "model": r.get("model"),
                        "size": r.get("size").cloned().unwrap_or(json!(size)),
                        "editFrom": edit_from,
                        "createdAt": chrono_like_iso(ts),
                        "usage": r.get("usage"),
                    });
                    std::fs::write(
                        &meta_path,
                        serde_json::to_string_pretty(&meta).unwrap_or_default(),
                    )
                    .map_err(|e| e.to_string())?;
                    Ok((
                        image_path.to_string_lossy().into_owned(),
                        meta_path.to_string_lossy().into_owned(),
                        meta,
                    ))
                })();
                match write {
                    Ok((path, meta_path, meta)) => {
                        let mut o = json!({
                            "type": "imageGenerated",
                            "projectRoot": root_bg,
                            "path": path,
                            "metaPath": meta_path,
                        });
                        if let Some(map) = o.as_object_mut() {
                            if let Some(m) = meta.as_object() {
                                for (k, v) in m {
                                    map.insert(k.clone(), v.clone());
                                }
                            }
                        }
                        o
                    }
                    Err(e) => json!({
                        "type": "imageGenerated",
                        "projectRoot": root_bg,
                        "path": null,
                        "error": e,
                    }),
                }
            }
            Err(e) => json!({
                "type": "imageGenerated",
                "projectRoot": root_bg,
                "path": null,
                "error": e,
            }),
        };
        if let Ok(s) = serde_json::to_string(&payload) {
            state_bg.publish(s);
        }
    });
    // No immediate reply — result arrives on bus as imageGenerated.
    vec![]
}

fn chrono_like_iso(ms: u128) -> String {
    // RFC3339-ish without chrono dep: enough for meta JSON.
    let secs = (ms / 1000) as i64;
    let days = secs.div_euclid(86_400);
    let tod = secs.rem_euclid(86_400) as u32;
    let h = tod / 3600;
    let m = (tod % 3600) / 60;
    let s = tod % 60;
    // 1970-01-01 + days — approximate Y-M-D via civil algorithm
    let (y, mo, d) = civil_from_days(days);
    format!(
        "{y:04}-{mo:02}-{d:02}T{h:02}:{m:02}:{s:02}.{:03}Z",
        ms % 1000
    )
}

/// Howard Hinnant civil_from_days (proleptic Gregorian).
fn civil_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y as i32, m as u32, d as u32)
}

pub(crate) fn err_thread(thread_id: &str, message: impl Into<String>) -> String {
    json_msg(json!({
        "type": "error",
        "threadId": thread_id,
        "message": message.into(),
    }))
}

#[cfg(test)]
mod compaction_contrat_tests {
    /// Contrat de source : `codexCompact` ne doit RIEN annoncer sur l'accusé
    /// de `thread/compact/start`. La méthode démarre une compaction (c'est un
    /// tour, cf. « cannot steer a compact turn ») ; annoncer `__compacted` là
    /// revenait à dire « fini » au démarrage, et doublonnait le signal que
    /// Codex émet déjà lui-même (item `contextCompaction`).
    #[test]
    fn la_compaction_manuelle_nannonce_pas_la_fin_au_demarrage() {
        let source = include_str!("ws_router.rs");
        let bloc = source
            .split("\"codexCompact\" => {")
            .nth(1)
            .expect("le handler codexCompact doit exister");
        let bloc = &bloc[..bloc.find("\"codexClear\"").unwrap_or(bloc.len())];
        // On vise l'ÉMISSION, pas le mot : le commentaire du handler cite
        // évidemment le nom de l'event pour expliquer pourquoi il ne l'émet pas.
        let sans_commentaires: String = bloc
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            !sans_commentaires.contains("__compacted"),
            "codexCompact ne doit pas émettre __compacted : la compaction ne \
             fait que DÉMARRER, et les providers signalent sa vraie fin"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::AppPaths;
    use crate::state::InteractionWaiter;
    use tempfile::tempdir;

    fn state(dir: &std::path::Path) -> AppState {
        AppState::new(
            AppPaths::from_app_dir(dir.to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        )
    }

    fn state_with_server_dir(dir: &std::path::Path, server_dir: String) -> AppState {
        AppState::new(
            AppPaths::from_app_dir(dir.to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            server_dir,
        )
    }

    #[tokio::test]
    async fn list_commands_propose_la_gachette_ref_native() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let out = route_ws(&s, &json!({"type":"listCommands", "projectRoot":dir.path()}).to_string()).await;
        let response: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(response["projectRoot"], dir.path().to_str().unwrap());
        let commands = response["commands"].as_array().expect("liste de commandes");
        assert!(commands
            .iter()
            .any(|c| c["name"] == "ref" && c["source"] == "atelier"));
    }

    #[tokio::test]
    async fn git_status_dit_qu_un_dossier_n_est_pas_un_depot() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let project = dir.path().join("projet");
        std::fs::create_dir(&project).unwrap();
        let out = route_ws(&s, &json!({"type":"gitStatus", "projectRoot": project}).to_string()).await;
        let response: Value = serde_json::from_str(&out[0]).unwrap();
        // Ni une erreur d'application, ni un arbre propre : un état à part.
        assert_eq!(response["type"], "gitStatus");
        assert_eq!(response["repo"], json!(false));
        assert!(response["status"].is_null());

        let missing = route_ws(&s, &json!({"type":"gitStatus", "projectRoot": dir.path().join("absent")}).to_string()).await;
        let missing: Value = serde_json::from_str(&missing[0]).unwrap();
        assert_eq!(missing["type"], "error");
    }

    #[tokio::test]
    async fn zotero_add_pdf_returns_the_ui_result_contract() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let missing = dir.path().join("missing.pdf");
        let message = json!({
            "type": "zoteroAddPdf",
            "paths": [missing.display().to_string()],
        });
        let out = route_ws(&s, &message.to_string()).await;
        let response: Value = serde_json::from_str(&out[0]).unwrap();

        assert_eq!(response["type"], "zoteroAddResult");
        assert_eq!(response["results"][0]["name"], "missing.pdf");
        assert_eq!(response["results"][0]["ok"], false);
        assert_eq!(response["results"][0]["error"], "invalid-path");
    }

    /// requestId doit être répété tel quel dans la réponse zoteroItems,
    /// succès ou erreur — le sandbox de test n'a pas de ~/Zotero réel, donc
    /// cet essai passe forcément par la branche erreur ("zotero-introuvable"),
    /// ce qui suffit à vérifier l'écho sur les deux chemins puisque l'écho
    /// est fait par le même helper `with_request_id` avant la bifurcation.
    #[tokio::test]
    async fn zotero_search_echoes_request_id_on_error_branch() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let message = json!({
            "type": "zoteroSearch",
            "q": "glacier",
            "requestId": "req-42",
        });
        let out = route_ws(&s, &message.to_string()).await;
        let response: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(response["type"], "zoteroItems");
        assert_eq!(response["requestId"], "req-42");
    }

    #[tokio::test]
    async fn reformuler_consigne_echoes_request_id_when_provider_is_unavailable() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let message = json!({
            "type": "reformulerConsigne",
            "requestId": "rewrite-missing",
            "provider": "provider-that-is-not-installed",
            "model": "missing-model",
            "nom": "Test",
            "description": "Description",
            "texte": "Texte",
            "rewrite": {"mode": "correct", "language": "fr"},
        });
        let out = route_ws(&s, &message.to_string()).await;
        let response: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(response["type"], "consigneReformulee");
        assert_eq!(response["requestId"], "rewrite-missing");
        assert!(response["texte"].is_null());
    }

    /// Sans requestId fourni, la réponse ne doit pas en inventer un.
    #[tokio::test]
    async fn zotero_search_preserves_numeric_request_id() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let out = route_ws(&s, r#"{"type":"zoteroSearch","q":"atelier-no-match-fixture","requestId":42}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["requestId"], json!(42));
    }

    #[tokio::test]
    async fn zotero_search_omits_request_id_when_not_supplied() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let out = route_ws(&s, r#"{"type":"zoteroSearch","q":"x"}"#).await;
        let response: Value = serde_json::from_str(&out[0]).unwrap();
        assert!(response.get("requestId").is_none());
    }

    /// `limit` au-delà de 5000 ne doit ni planter ni être rejeté — il est
    /// simplement plafonné avant d'atteindre la couche Zotero.
    #[tokio::test]
    async fn zotero_search_accepts_a_limit_above_5000_without_erroring() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let message = json!({
            "type": "zoteroSearch",
            "q": "",
            "limit": 999_999,
            "requestId": "req-limit",
        });
        let out = route_ws(&s, &message.to_string()).await;
        let response: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(response["type"], "zoteroItems");
        assert_eq!(response["requestId"], "req-limit");
    }

    /// zoteroFav répond désormais toujours avec "ok" — false + "error" quand
    /// l'écriture échoue (ici : pas de ~/Zotero dans le sandbox de test, donc
    /// équivalent au cas "base verrouillée / Zotero fermé" du contrat).
    #[tokio::test]
    async fn zotero_fav_reports_ok_false_and_error_when_the_write_fails() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let message = json!({"type": "zoteroFav", "key": "ABCD1234", "fav": true});
        let out = route_ws(&s, &message.to_string()).await;
        let response: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(response["type"], "zoteroFav");
        assert_eq!(response["key"], "ABCD1234");
        assert_eq!(response["ok"], false);
        assert!(response["error"].as_str().is_some());
    }

    /// Le champ legacy "on" reste accepté en plus du nouveau champ "fav".
    #[tokio::test]
    async fn zotero_fav_still_accepts_the_legacy_on_field() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let message = json!({"type": "zoteroFav", "key": "ABCD1234", "on": false});
        let out = route_ws(&s, &message.to_string()).await;
        let response: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(response["type"], "zoteroFav");
        assert_eq!(response["fav"], false);
    }

    #[tokio::test]
    async fn kb_add_erreurs_propres_kind_manquant_et_origine_invalide() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        // kind manquant → kbError local
        let out = route_ws(&s, r#"{"type":"kbAdd"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "kbError");
        assert!(v["message"].as_str().unwrap().contains("kind requis"));
        // origine invalide → kbError du moteur Rust (le CLI Node n'est plus
        // consulté : l'absence de kb_cli.mjs n'est plus une erreur possible)
        let out = route_ws(
            &s,
            r#"{"type":"kbAdd","kind":"zotero","origin":"pas-une-uri"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "kbError");
        let message = v["message"].as_str().unwrap();
        assert!(message.contains("zotero://"), "message={message}");
        assert!(!message.contains("kb_cli.mjs"), "message={message}");
    }

    /// Import d'article (plan 053) : les gardes locales répondent SANS spawn,
    /// et l'erreur voyage sur `articleError` avec le requestId du client —
    /// sinon un dialogue resté ouvert ne saurait jamais que c'est fini.
    #[tokio::test]
    async fn article_import_et_write_erreurs_portent_le_request_id() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let out = route_ws(&s, r#"{"type":"articleImport","requestId":"r1"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "articleError");
        assert_eq!(v["requestId"], "r1");
        assert!(v["message"].as_str().unwrap().contains("path requis"));

        let out = route_ws(
            &s,
            r#"{"type":"articleWrite","requestId":"r2","slug":"articles/x"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "articleError");
        assert!(v["message"].as_str().unwrap().contains("draftId requis"));

        let out = route_ws(
            &s,
            r#"{"type":"articleWrite","requestId":"r3","draftId":"abc"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert!(v["message"].as_str().unwrap().contains("slug requis"));

        // PDF inexistant → échec explicite du moteur Rust, pas de silence
        let out = route_ws(
            &s,
            r#"{"type":"articleImport","requestId":"r4","path":"/tmp/atelier-absent-fixture.pdf"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "articleError");
        assert_eq!(v["requestId"], "r4");
        let message = v["message"].as_str().unwrap();
        assert!(!message.is_empty(), "message vide");
        assert!(!message.contains("kb_cli.mjs"), "message={message}");
    }

    /// L'année arrive en nombre depuis l'UI : elle doit survivre au passage
    /// en argument CLI (un `as_str()` naïf la perdrait en silence).
    #[test]
    fn meta_arg_accepte_nombres_et_ignore_le_vide() {
        let meta = json!({"year": 2011, "title": "T", "journal": "  ", "doi": null});
        assert_eq!(meta_arg(&meta, "year").as_deref(), Some("2011"));
        assert_eq!(meta_arg(&meta, "title").as_deref(), Some("T"));
        assert_eq!(meta_arg(&meta, "journal"), None);
        assert_eq!(meta_arg(&meta, "doi"), None);
        assert_eq!(meta_arg(&meta, "absent"), None);
    }

    #[tokio::test]
    async fn gbrain_search_echec_en_place_jamais_kb_error() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        // requête vide → réponse en place
        let out = route_ws(&s, r#"{"type":"gbrainSearch","query":"  "}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "gbrainResults");
        assert_eq!(v["results"].as_array().unwrap().len(), 0);
        // Une vraie requête répond TOUJOURS sur gbrainResults, jamais sur
        // kbError — qu'elle aboutisse ou qu'elle échoue (dépôt gbrain absent
        // de la machine de test). Un échec voyage dans `error`, en place.
        let out = route_ws(&s, r#"{"type":"gbrainSearch","query":"albédo"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "gbrainResults", "réponse: {v}");
        if let Some(error) = v["error"].as_str() {
            assert!(!error.contains("kb_cli.mjs"), "error={error}");
        }
    }

    #[tokio::test]
    async fn kb_promote_page_erreurs_propres() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let out = route_ws(&s, r#"{"type":"kbPromotePage"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "kbError");
        assert!(v["message"].as_str().unwrap().contains("id requis"));
        // page inconnue → kbError explicite du moteur Rust, jamais d'écriture
        let out = route_ws(&s, r#"{"type":"kbPromotePage","id":"x","write":true}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "kbError");
        let message = v["message"].as_str().unwrap();
        assert!(!message.is_empty(), "message vide");
        assert!(!message.contains("kb_cli.mjs"), "message={message}");
    }

    #[tokio::test]
    async fn kb_promote_erreurs_propres() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        // id manquant
        let out = route_ws(&s, r#"{"type":"kbPromote"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "kbError");
        assert!(v["message"].as_str().unwrap().contains("id requis"));
        // source inconnue (registre vide) — testé AVANT la résolution gbrain
        let out = route_ws(&s, r#"{"type":"kbPromote","id":"absent"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "kbError");
        assert!(v["message"].as_str().unwrap().contains("Source inconnue"));
    }

    /// Ajout réel par le routeur ws (moteur Rust in-process, `--text -`
    /// substitué), puis list / purge des threads référents à la suppression.
    /// `server_dir` est volontairement inexistant : plus rien n'y est cherché.
    #[tokio::test]
    async fn kb_add_reel_via_moteur_rust_stdin() {
        let dir = tempdir().unwrap();
        let s = state_with_server_dir(dir.path(), "/dev/null/server-dir-inexistant".into());
        let msg = json!({
            "type": "kbAdd",
            "kind": "web",
            "origin": "https://exemple.org/parite",
            "title": "Parité Rust",
            "text": "Texte capturé transmis par stdin au CLI, assez long pour être indexé sans problème.",
        });
        let out = route_ws(&s, &msg.to_string()).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "kbAdded", "réponse: {v}");
        assert_eq!(v["source"]["kind"], "web");
        assert_eq!(v["source"]["title"], "Parité Rust");
        assert_eq!(v["refreshed"], false);
        // le moteur a bien écrit dans l'APP_DIR du serveur
        assert!(dir.path().join("knowledge/knowledge.json").is_file());

        // list → la source épinglée est visible
        let source_id = v["source"]["id"].as_str().unwrap().to_string();
        let out = route_ws(&s, r#"{"type":"kbList"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "kbSources", "réponse: {v}");
        assert_eq!(v["sources"].as_array().unwrap().len(), 1);
        assert_eq!(v["sources"][0]["id"], source_id.as_str());

        // un thread référence la source → remove doit purger ses champs kb
        let attach = json!({"type": "upsertThread", "thread": {
            "id": "t-purge", "provider": "codex",
            "kbSourceIds": [source_id, "autre"], "kbFullContent": [source_id],
        }});
        route_ws(&s, &attach.to_string()).await;

        // remove → liste à jour vide + threads purgés broadcastés
        let remove = json!({"type": "kbRemove", "id": source_id});
        let out = route_ws(&s, &remove.to_string()).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "kbSources", "réponse: {v}");
        assert_eq!(v["sources"].as_array().unwrap().len(), 0);
        let threads: Value = serde_json::from_str(&out[1]).unwrap();
        assert_eq!(threads["type"], "threads", "réponse: {threads}");
        let thread = threads["threads"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == "t-purge")
            .expect("thread présent");
        assert_eq!(thread["kbSourceIds"], json!(["autre"]));
        assert_eq!(thread["kbFullContent"], json!([]));
    }

    /// 2026-08-22 : `youtube` et `zotero` sont portés en Rust, donc plus
    /// AUCUN ajout ne route vers le CLI Node. Preuve observable : un
    /// `server_dir` vide (pas de `kb_cli.mjs`) ne change plus rien — le
    /// chemin Node aurait échoué sur « kb_cli.mjs introuvable » avant même de
    /// regarder les arguments, le chemin Rust va jusqu'à valider l'origine.
    #[test]
    fn aucun_ajout_ne_route_plus_vers_le_cli_node() {
        let dir = tempdir().unwrap();
        for (kind, origin, attendu) in [
            ("zotero", "pas-une-uri-zotero", "zotero://"),
            (
                "youtube",
                "https://example.org/x",
                "URL YouTube non reconnue",
            ),
        ] {
            let err = kb_cli_run(
                "/dev/null/server-dir-inexistant",
                dir.path(),
                &["add", "--kind", kind, "--origin", origin],
                "",
            )
            .unwrap_err();
            assert!(err.contains(attendu), "{kind}: err={err}");
            assert!(
                !err.contains("kb_cli.mjs"),
                "{kind} passe encore par Node: {err}"
            );
        }
    }

    #[tokio::test]
    async fn upsert_thread_persiste_les_champs_kb() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let msg = json!({"type": "upsertThread", "thread": {
            "id": "t-kb", "provider": "codex",
            "kbSourceIds": ["9c81", "gbrain"], "kbFullContent": ["9c81"],
        }});
        let out = route_ws(&s, &msg.to_string()).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "threads", "réponse: {v}");
        let thread = v["threads"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == "t-kb")
            .expect("thread présent");
        assert_eq!(thread["kbSourceIds"], json!(["9c81", "gbrain"]));
        assert_eq!(thread["kbFullContent"], json!(["9c81"]));
        // patch partiel ultérieur : les champs kb survivent au merge
        let rename = json!({"type": "upsertThread", "thread": {"id": "t-kb", "title": "Renommé"}});
        let out = route_ws(&s, &rename.to_string()).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        let thread = v["threads"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == "t-kb")
            .expect("thread présent");
        assert_eq!(thread["title"], "Renommé");
        assert_eq!(thread["kbSourceIds"], json!(["9c81", "gbrain"]));
    }

    #[tokio::test]
    async fn upsert_thread_persiste_la_consigne_et_survit_a_un_patch_partiel() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let msg = json!({"type": "upsertThread", "thread": {
            "id": "t-consigne", "provider": "claude",
            "consigne": { "id": "concis", "texte": "Réponds directement." },
        }});
        route_ws(&s, &msg.to_string()).await;

        // Patch sans rapport : la consigne doit survivre au merge.
        let rename = json!({"type": "upsertThread", "thread": {
            "id": "t-consigne", "title": "Renommé",
        }});
        let out = route_ws(&s, &rename.to_string()).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        let thread = v["threads"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == "t-consigne")
            .expect("thread présent");
        assert_eq!(thread["title"], "Renommé");
        assert_eq!(thread["consigne"]["texte"], "Réponds directement.");

        // Retrait explicite : null efface.
        let retrait = json!({"type": "upsertThread", "thread": {
            "id": "t-consigne", "consigne": null,
        }});
        let out = route_ws(&s, &retrait.to_string()).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        let thread = v["threads"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == "t-consigne")
            .unwrap();
        assert!(
            thread["consigne"].is_null(),
            "le retrait doit effacer la consigne — {thread}",
        );
    }

    #[test]
    fn unreadable_api_providers_are_never_overwritten() {
        use atelier_store::durable::{corrupt_copies_of, UNREADABLE_LIST_SAMPLES};
        // liste ou `{providers: […]}` : un objet sans `providers` est illisible
        let samples = UNREADABLE_LIST_SAMPLES
            .iter()
            .map(|(label, raw)| (*label, *raw))
            .chain([("nombre", "42"), ("providers non-tableau", r#"{"providers": 1}"#)]);
        for (label, raw) in samples {
            let dir = tempdir().unwrap();
            let path = dir.path().join("api_providers.json");
            std::fs::write(&path, raw).unwrap();
            let saved = save_api_provider(dir.path(), json!({"id": "x", "baseURL": "https://x"}));
            assert!(saved.unwrap_err().contains("illisibles"), "{label}");
            assert!(delete_api_provider(dir.path(), "x").is_err(), "{label}");
            assert_eq!(std::fs::read(&path).unwrap(), raw.as_bytes(), "{label} : intact");
            assert_eq!(corrupt_copies_of(&path, raw.as_bytes()), 1, "{label} : copie");
        }
        // forme `{providers: […]}` : relue, l'entrée existante est gardée
        let dir = tempdir().unwrap();
        let path = dir.path().join("api_providers.json");
        std::fs::write(&path, r#"{"providers":[{"id":"a","apiKey":"k"}]}"#).unwrap();
        save_api_provider(dir.path(), json!({"id": "b"})).unwrap();
        let back: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(back.as_array().unwrap().len(), 2);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[test]
    fn api_provider_public_list_excludes_auxiliary_image_credentials() {
        let dir = tempdir().unwrap();
        std::fs::write(
            dir.path().join("api_providers.json"),
            serde_json::to_vec(&json!([
                {
                    "id": "openrouter",
                    "label": "OpenRouter",
                    "baseURL": "https://openrouter.ai/api/v1",
                    "models": [{
                        "id": "openrouter/auto",
                        "reasoning": {"supported_efforts": ["low", "high"]}
                    }],
                    "apiKey": "secret"
                },
                {
                    "id": "byteplus-images",
                    "apiKey": "image-secret",
                    "apiKeyEnv": "ARK_API_KEY"
                }
            ]))
            .unwrap(),
        )
        .unwrap();

        let list = list_api_providers_public(dir.path());
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["id"], "openrouter");
        assert_eq!(list[0]["keySet"], true);
        assert_eq!(list[0]["models"], json!(["openrouter/auto"]));
        assert_eq!(
            list[0]["modelReasoning"]["openrouter/auto"]["supported_efforts"],
            json!(["low", "high"])
        );
        assert!(list[0].get("apiKey").is_none());
    }

    /// Le formulaire des réglages envoie ses modèles en texte : le fournisseur
    /// doit pourtant apparaître, répondre sans relance, et suivre ses
    /// corrections jusqu'à son retrait.
    #[tokio::test]
    async fn an_api_provider_saved_from_the_form_is_usable_at_once() {
        async fn send(s: &AppState, msg: Value) -> Vec<Value> {
            route_ws(s, &msg.to_string())
                .await
                .iter()
                .map(|line| serde_json::from_str(line).unwrap())
                .collect()
        }
        fn of<'a>(out: &'a [Value], kind: &str) -> &'a Value {
            out.iter().find(|v| v["type"] == kind).unwrap()
        }
        let live = |status: &Value| {
            status["providers"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == "exemple")
                .cloned()
        };
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let form = |models: &str, key: &str| {
            json!({"type":"saveApiProvider","provider":{
                "id":"exemple","label":"Exemple","baseURL":"https://exemple.test/v1",
                "protocol":"openai","models":models,"apiKey":key,
                "modelMetadata":{"m2":{"id":"m2","reasoning":{"supported_efforts":["low"]}}},
            }})
        };

        let out = send(&s, form("m1, m2", "secret")).await;
        let listed = &of(&out, "apiProviders")["providers"];
        assert_eq!(listed.as_array().unwrap().len(), 1);
        assert_eq!(listed[0]["models"], json!(["m1", "m2"]));
        assert_eq!(listed[0]["modelReasoning"]["m2"]["supported_efforts"], json!(["low"]));
        assert_eq!(listed[0]["keySet"], true);
        assert!(listed[0].get("apiKey").is_none() && listed[0].get("modelMetadata").is_none());
        let status = live(of(&out, "providerStatus")).expect("au catalogue");
        assert_eq!(status["ok"], true, "prêt sans relance");
        assert_eq!(status["models"], json!(["m1", "m2"]));
        assert_eq!(s.provider("exemple").unwrap().models(), ["m1", "m2"]);
        let saved: Value =
            serde_json::from_slice(&std::fs::read(dir.path().join("api_providers.json")).unwrap())
                .unwrap();
        assert_eq!(
            saved[0]["models"],
            json!(["m1", {"id":"m2","reasoning":{"supported_efforts":["low"]}}])
        );

        // Corrigé sans retaper la clé : elle reste, et l'instance suit.
        let out = send(&s, form("m3", "")).await;
        assert_eq!(of(&out, "apiProviders")["providers"][0]["keySet"], true);
        assert_eq!(s.provider("exemple").unwrap().models(), ["m3"]);

        // Ce que le formulaire ne montre pas survit à une correction ; un
        // modèle par défaut retiré de la liste, non.
        let path = dir.path().join("api_providers.json");
        let mut list: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        list[0]["apiKeyEnv"] = json!("EXEMPLE_KEY");
        list[0]["defaultModel"] = json!("m3");
        std::fs::write(&path, list.to_string()).unwrap();
        send(&s, form("m3, m4", "")).await;
        let kept: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(kept[0]["apiKeyEnv"], "EXEMPLE_KEY");
        assert_eq!(kept[0]["apiKey"], "secret");
        assert_eq!(kept[0]["defaultModel"], "m3");
        send(&s, form("m4", "")).await;
        let kept: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(kept[0].get("defaultModel").is_none());

        let out = send(&s, json!({"type":"deleteApiProvider","id":"exemple"})).await;
        assert_eq!(of(&out, "apiProviders")["providers"], json!([]));
        assert!(live(of(&out, "providerStatus")).is_none());
        assert!(s.provider("exemple").is_none());

        // Ni identifiant ni nom : rien n'est écrit.
        let out = send(&s, json!({"type":"saveApiProvider","provider":{"id":" ","models":"m"}})).await;
        assert_eq!(out[0]["type"], "error");
    }

    /// Un nouveau fournisseur n'a pas d'id : le serveur le tire du nom, sans
    /// jamais prendre celui d'une autre entrée ni celui d'un agent d'Atelier.
    #[tokio::test]
    async fn a_new_api_provider_gets_a_free_id_from_its_name() {
        let dir = tempdir().unwrap();
        std::fs::write(
            dir.path().join("api_providers.json"),
            r#"[{"id":"byteplus-images","apiKey":"image-secret"}]"#,
        )
        .unwrap();
        let new = |label: &str, key: &str| {
            save_api_provider(
                dir.path(),
                json!({"id":"","label":label,"baseURL":"https://exemple.test","models":"m","apiKey":key}),
            )
        };
        assert_eq!(new("Modèle maison", "k1").unwrap(), "modele-maison");
        assert_eq!(new("Modèle maison", "k2").unwrap(), "modele-maison-2");
        assert_eq!(new("Gemini", "k3").unwrap(), "gemini-2");
        assert_eq!(new("BytePlus images", "k4").unwrap(), "byteplus-images-2");
        assert!(new("…", "k5").is_err());
        let list = atelier_providers::load_api_provider_list(dir.path()).unwrap();
        assert_eq!(list[0]["apiKey"], "image-secret", "la clé des images reste");
        assert_eq!(list.len(), 5);
        assert_eq!(list[1]["apiKey"], "k1");
    }

    #[tokio::test]
    async fn an_api_provider_without_a_key_is_not_ready() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        for (label, address, key) in [
            ("Avec", "https://exemple.test", "k"),
            ("Sans", "https://exemple.test", ""),
            ("Local", "http://localhost:11434/v1", ""),
        ] {
            save_api_provider(
                dir.path(),
                json!({"label":label,"baseURL":address,"models":"m","apiKey":key}),
            )
            .unwrap();
        }
        let only = Vec::new();
        let out = handle_setup_status(&s, Some(&only)).await;
        let status: Value = serde_json::from_str(&out[0]).unwrap();
        let auth = |id: &str| {
            status["status"]["providers"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == id)
                .unwrap()["auth"]
                .clone()
        };
        assert_eq!(auth("avec"), "ready");
        assert_eq!(auth("sans"), "missing_key");
        assert_eq!(auth("local"), "ready", "un serveur sur cette machine n'en demande pas");
    }

    /// « Détecter » sur un fournisseur déjà enregistré : l'interface n'a pas la
    /// clé, le serveur prend la sienne, et ne l'envoie qu'à l'adresse
    /// enregistrée avec elle.
    #[tokio::test]
    async fn detecting_models_uses_the_stored_key_only_at_its_own_address() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/v1", server.local_addr().unwrap());
        let seen = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            let mut request = Vec::new();
            let mut buffer = [0u8; 2048];
            while !request.windows(4).any(|end| end == b"\r\n\r\n") {
                let n = socket.read(&mut buffer).await.unwrap();
                if n == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..n]);
            }
            let body = r#"{"data":[{"id":"m1"}]}"#;
            let reply = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(reply.as_bytes()).await.unwrap();
            String::from_utf8_lossy(&request).to_lowercase()
        });
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        save_api_provider(
            dir.path(),
            json!({"id":"exemple","baseURL":base,"models":"m1","apiKey":"secret-1"}),
        )
        .unwrap();
        let detect = |url: &str| json!({"provider":{"id":"exemple","baseURL":url,"apiKey":""}});

        let elsewhere = handle_list_api_models(&s, &detect("https://ailleurs.test/v1")).await;
        let elsewhere: Value = serde_json::from_str(&elsewhere[0]).unwrap();
        assert_eq!(elsewhere["reason"], "no-key", "{elsewhere}");
        let closed = handle_list_api_models(&s, &detect("http://127.0.0.1:9/v1")).await;
        let closed: Value = serde_json::from_str(&closed[0]).unwrap();
        assert_eq!(closed["reason"], "unreachable", "{closed}");

        let found = handle_list_api_models(&s, &detect(&format!("{base}/"))).await;
        let found: Value = serde_json::from_str(&found[0]).unwrap();
        assert_eq!(found["models"][0]["id"], "m1", "{found}");
        assert!(seen.await.unwrap().contains("authorization: bearer secret-1"));
    }

    #[tokio::test]
    async fn list_threads_empty() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let out = route_ws(&s, r#"{"type":"listThreads"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "threads");
        assert!(v["threads"].as_array().unwrap().is_empty());
    }

    #[tokio::test]
    async fn narval_status_preserves_request_id_and_rejects_unknown_profiles() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let out = route_ws(
            &s,
            r#"{"type":"narvalStatus","profile":"other","requestId":"narval-1"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "narvalStatus");
        assert_eq!(v["requestId"], "narval-1");
        assert_eq!(v["error"]["code"], "invalid_profile");
        assert!(v.get("data").is_none());
    }

    #[tokio::test]
    async fn compute_snapshot_preserves_request_id() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        // hôte inconnu ignoré, `mac` seul → aucun ssh, réponse locale immédiate
        let out = route_ws(
            &s,
            r#"{"type":"computeSnapshot","hosts":["mac","pluton"],"days":1,"requestId":"c-1"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "computeSnapshot");
        assert_eq!(v["requestId"], "c-1");
        assert!(v["data"]["observedAt"].as_str().unwrap().ends_with('Z'));
        assert!(v["data"]["runs"].is_array());
        assert_eq!(v["data"]["errors"], json!([]));
        assert!(v.get("error").is_none());

        // `hosts` fourni mais aucun nom connu → vide + invalid_hosts, jamais
        // de repli sur tous les hôtes (aucun ssh vers le NAS ici)
        let out = route_ws(
            &s,
            r#"{"type":"computeSnapshot","hosts":["pluton","mars"],"requestId":"c-1b"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["requestId"], "c-1b");
        assert_eq!(v["data"]["runs"], json!([]));
        assert_eq!(v["data"]["errors"][0]["host"], "?");
        assert_eq!(v["data"]["errors"][0]["code"], "invalid_hosts");
        assert!(v["data"]["errors"][0]["message"]
            .as_str()
            .unwrap()
            .contains("pluton"));
        assert!(v["data"]["observedAt"].as_str().unwrap().ends_with('Z'));
        assert!(v.get("error").is_none());
    }

    #[tokio::test]
    async fn compute_read_log_routes_errors_with_run_id() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let out = route_ws(
            &s,
            r#"{"type":"computeReadLog","runId":"slurm:1","tailLines":9000,"requestId":"c-2"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "computeLog");
        assert_eq!(v["requestId"], "c-2");
        assert_eq!(v["runId"], "slurm:1");
        assert_eq!(v["error"]["code"], "unsupported");
        assert!(v.get("data").is_none());

        let out = route_ws(
            &s,
            r#"{"type":"computeReadLog","runId":"nas:docker:a;rm -rf /","requestId":"c-3"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["error"]["code"], "invalid_run");
        assert_eq!(v["runId"], "nas:docker:a;rm -rf /");
    }

    #[tokio::test]
    async fn compute_forget_run_preserves_request_and_run_id() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        // slurm → unsupported, sans aucun accès disque ni ssh
        let out = route_ws(
            &s,
            r#"{"type":"computeForgetRun","runId":"slurm:1","requestId":"c-4"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "computeForgotRun");
        assert_eq!(v["requestId"], "c-4");
        assert_eq!(v["runId"], "slurm:1");
        assert_eq!(v["error"]["code"], "unsupported");
        assert_eq!(v["error"]["host"], "narval");
        assert!(v.get("data").is_none());

        let out = route_ws(
            &s,
            r#"{"type":"computeForgetRun","runId":"local:..","requestId":"c-5"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["requestId"], "c-5");
        assert_eq!(v["runId"], "local:..");
        assert_eq!(v["error"]["code"], "invalid_run");
    }

    #[tokio::test]
    async fn qa_promote_seede_le_journal_et_garde_le_projet() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        s.qa_sessions().lock().await.insert(
            "qa-1".into(),
            QaSession {
                provider: "codex".into(),
                session_id: "sess-1".into(),
            },
        );
        push_qa_line(&s, "qa-1", "user", "va veut dire quoi");
        push_qa_line(&s, "qa-1", "assistant", "« va » = aller, 3e personne.");
        push_qa_line(&s, "qa-1", "user", "et « vas » ?");
        push_qa_line(&s, "qa-1", "assistant", "2e personne de l'impératif.");

        let out = route_ws(
            &s,
            r#"{"type":"qaPromote","qaId":"qa-1","newThreadId":"t-qa","title":"va veut dire quoi","projectRoot":"/proj/a"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "threads");
        assert_eq!(v["threads"][0]["id"], "t-qa");
        // le fil promu reste rattaché au projet ouvert, sinon il sort de la
        // liste latérale dès qu'on change de chat
        assert_eq!(v["threads"][0]["projectRoot"], "/proj/a");
        assert_eq!(v["threads"][0]["sessionId"], "sess-1");
        assert_eq!(v["threads"][0]["title"], "va veut dire quoi");
        // la fenêtre attend ce signal pour ouvrir le fil et se fermer
        let v: Value = serde_json::from_str(&out[1]).unwrap();
        assert_eq!(v["type"], "qaPromoted");
        assert_eq!(v["qaId"], "qa-1");
        assert_eq!(v["threadId"], "t-qa");

        let events = s.journal().materialize("t-qa");
        assert_eq!(events.len(), 4, "la conversation Quick Ask est recopiée");
        assert_eq!(events[0]["kind"], "user");
        assert_eq!(events[0]["text"], "va veut dire quoi");
        assert_eq!(events[1]["kind"], "text");
        assert_eq!(events[1]["text"], "« va » = aller, 3e personne.");
        assert_eq!(events[3]["text"], "2e personne de l'impératif.");
        // un turnId par question, partagé avec sa réponse
        assert_eq!(events[0]["meta"]["turnId"], events[1]["meta"]["turnId"]);
        assert_ne!(events[0]["meta"]["turnId"], events[2]["meta"]["turnId"]);
        // séquences strictement croissantes (materialize s'appuie dessus)
        let seqs: Vec<i64> = events
            .iter()
            .map(|e| e["meta"]["sequence"].as_i64().unwrap())
            .collect();
        assert_eq!(seqs, vec![1, 2, 3, 4]);
        // transcript purgé : une promotion ne se rejoue pas
        assert!(s.qa_transcripts().lock().unwrap().get("qa-1").is_none());
    }

    #[tokio::test]
    async fn qa_promote_sans_session_ne_journalise_rien() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        push_qa_line(&s, "qa-2", "user", "question orpheline");
        let out = route_ws(
            &s,
            r#"{"type":"qaPromote","qaId":"qa-2","newThreadId":"t-orphelin","title":"x"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "qaPromoteError");
        assert_eq!(v["code"], "expired");
        assert!(!s.journal().has_journal("t-orphelin"));
    }

    /// La fin s'affiche avant que l'agent rende la main : un clic immédiat sur
    /// « Ouvrir en chat » l'attend, il n'est pas refusé.
    #[tokio::test]
    async fn qa_promote_juste_apres_la_fin_attend_l_agent() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let (running, over) = tokio::sync::watch::channel(());
        s.qa_turns().lock().unwrap().insert(
            "qa-6".into(),
            std::sync::Arc::new(QaTurn {
                written: std::sync::Mutex::new(Some(String::new())),
                over,
            }),
        );
        push_qa_line(&s, "qa-6", "user", "et la fin ?");
        let agent = s.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
            agent.qa_sessions().lock().await.insert(
                "qa-6".into(),
                QaSession { provider: "claude".into(), session_id: "sess-6".into() },
            );
            drop(running);
        });
        let out = route_ws(
            &s,
            r#"{"type":"qaPromote","qaId":"qa-6","newThreadId":"t-6","title":"et la fin ?"}"#,
        )
        .await;
        let v: Value = serde_json::from_str(out.last().unwrap()).unwrap();
        assert_eq!(v["type"], "qaPromoted");
        assert_eq!(s.journal().materialize("t-6").len(), 1);
    }

    /// Événements d'une question rapide, jusqu'à sa fin.
    async fn qa_events(rx: &mut tokio::sync::broadcast::Receiver<String>) -> Vec<Value> {
        let mut events = Vec::new();
        loop {
            let msg = tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv())
                .await
                .expect("la fenêtre attend une fin")
                .unwrap();
            let v: Value = serde_json::from_str(&msg).unwrap();
            if v["type"] != "qaEvent" {
                continue;
            }
            let end = matches!(v["event"]["kind"].as_str(), Some("done" | "error"));
            events.push(v["event"].clone());
            if end {
                return events;
            }
        }
    }

    #[tokio::test]
    async fn quick_ask_arrete_finit_en_silence_et_garde_la_question_telle_quelle() {
        let dir = tempdir().unwrap();
        let s = state(dir.path()).with_slow_test_provider("fake", 80);
        let mut rx = s.subscribe_bus();
        route_ws(
            &s,
            r#"{"type":"quickAsk","qaId":"qa-3","provider":"fake","prompt":"Extrait… et la question","question":"et la question"}"#,
        )
        .await;
        // la réponse avait commencé
        while !s.qa_turns().lock().unwrap()["qa-3"].written.lock().unwrap().as_ref().is_some_and(|text| !text.is_empty()) {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        let mut over = s.qa_turns().lock().unwrap()["qa-3"].over.clone();
        assert!(route_ws(&s, r#"{"type":"quickAskStop","qaId":"qa-3"}"#).await.is_empty());

        // la fin est dite sans attendre l'agent, qui rend « interrupted » en
        // erreur un peu plus tard : elle ne passe pas
        assert!(over.has_changed().is_ok(), "l’agent tourne encore");
        let events = qa_events(&mut rx).await;
        let end = events.last().unwrap();
        assert_eq!(end["kind"], "done");
        assert_eq!(end["stopped"], true);
        assert!(over.changed().await.is_err());
        while let Ok(msg) = rx.try_recv() {
            assert!(!msg.contains("qaEvent"), "rien ne sort d'un tour arrêté : {msg}");
        }
        let lines = s.qa_transcripts().lock().unwrap()["qa-3"].clone();
        assert_eq!(lines.len(), 2, "pas de ligne d'erreur pour un arrêt voulu");
        assert_eq!(lines[0].text, "et la question");
        assert_eq!(lines[1].role, "assistant");
        assert!("Hello from fake provider.".starts_with(&lines[1].text));
        assert!(s.qa_turns().lock().unwrap().is_empty());

        // plus rien ne tourne : la fin est dite tout de suite
        let out = route_ws(&s, r#"{"type":"quickAskStop","qaId":"qa-3"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["event"]["stopped"], true);
    }

    #[tokio::test]
    async fn quick_ask_reprend_une_conversation_que_l_agent_n_a_pas_vecue() {
        let dir = tempdir().unwrap();
        let s = state(dir.path()).with_slow_test_provider("fake", 0);
        let mut rx = s.subscribe_bus();
        let ask = r#"{"type":"quickAsk","qaId":"qa-5","provider":"fake","prompt":"et la fin ?","history":[
            {"role":"user","text":"quand commence la fonte ?"},{"role":"assistant","text":"en mai"}]}"#;
        route_ws(&s, ask).await;
        qa_events(&mut rx).await;
        let texts = || -> Vec<String> {
            s.qa_transcripts().lock().unwrap()["qa-5"].iter().map(|line| line.text.clone()).collect()
        };
        assert_eq!(
            texts(),
            ["quand commence la fonte ?", "en mai", "et la fin ?", "Hello from fake provider."],
        );
        // le serveur connaît maintenant la conversation : il ne la recopie plus
        route_ws(&s, ask).await;
        qa_events(&mut rx).await;
        assert_eq!(texts().len(), 6);

        let prompt = with_history(&[json!({"role": "assistant", "text": "en mai"})], "et la fin ?");
        assert!(prompt.contains("Réponse : en mai"));
        assert!(prompt.ends_with("et la fin ?"));
    }

    #[tokio::test]
    async fn quick_ask_annonce_toujours_une_fin() {
        let dir = tempdir().unwrap();
        let s = state(dir.path()).with_slow_test_provider("fake", 0);
        let mut rx = s.subscribe_bus();
        // ce faux agent rend son texte et se tait
        route_ws(&s, r#"{"type":"quickAsk","qaId":"qa-4","provider":"fake","prompt":"bonjour"}"#).await;
        let events = qa_events(&mut rx).await;
        assert!(events.iter().any(|event| event["kind"] == "text"));
        assert_eq!(events.last().unwrap()["ok"], true);
        assert!(events.last().unwrap()["stopped"].is_null());
    }

    #[tokio::test]
    async fn upsert_rename_delete() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let out = route_ws(
            &s,
            r#"{"type":"upsertThread","thread":{"id":"t1","title":"A","provider":"codex"}}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["threads"][0]["title"], "A");

        let out = route_ws(&s, r#"{"type":"renameThread","threadId":"t1","title":"B"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["threads"][0]["title"], "B");

        let out = route_ws(&s, r#"{"type":"deleteThread","threadId":"t1"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert!(v["threads"].as_array().unwrap().is_empty());
    }

    /// Le branchement, pas seulement la fonction pure : supprimer un fil
    /// doit emporter ses widgets sur disque (relecture finale 2026-08-28).
    #[tokio::test]
    async fn delete_thread_takes_its_widgets_off_disk() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        route_ws(
            &s,
            r#"{"type":"upsertThread","thread":{"id":"t1","title":"A","provider":"codex"}}"#,
        )
        .await;
        route_ws(
            &s,
            r#"{"type":"upsertThread","thread":{"id":"t2","title":"B","provider":"codex"}}"#,
        )
        .await;

        let id1 = crate::widgets::new_widget_id();
        let id2 = crate::widgets::new_widget_id();
        crate::widgets::write_widget(s.app_dir(), "t1", &id1, "<html>un</html>").unwrap();
        crate::widgets::write_widget(s.app_dir(), "t2", &id2, "<html>deux</html>").unwrap();
        assert!(crate::widgets::read_widget(s.app_dir(), "t1", &id1).is_some());

        route_ws(&s, r#"{"type":"deleteThread","threadId":"t1"}"#).await;

        assert_eq!(
            crate::widgets::read_widget(s.app_dir(), "t1", &id1),
            None,
            "les widgets du fil supprimé sont restés sur disque"
        );
        assert!(!crate::widgets::widget_dir(s.app_dir(), "t1").exists());
        // le fil voisin n'est pas touché
        assert!(crate::widgets::read_widget(s.app_dir(), "t2", &id2).is_some());
    }

    #[tokio::test]
    async fn evidence_pin_roundtrip_over_ws() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let pin = r#"{"type":"pinPassage","projectRoot":"/proj/a","pin":{"quote":"q","zoteroKey":"Z","pdfKey":"P","pdfFile":"a.pdf","page":3,"citeLabel":"Williamson 2021"}}"#;
        let out = route_ws(&s, pin).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "evidencePins");
        assert_eq!(v["pins"][0]["citeLabel"], "Williamson 2021");
        // pas de "source" envoyé : défaut "zotero" côté store (épingles v1)
        assert_eq!(v["pins"][0]["source"], "zotero");
        let id = v["pins"][0]["id"].as_str().unwrap().to_string();
        let list = route_ws(&s, r#"{"type":"listPins","projectRoot":"/proj/a"}"#).await;
        let lv: Value = serde_json::from_str(&list[0]).unwrap();
        assert_eq!(lv["pins"].as_array().unwrap().len(), 1);
        let unpin = format!(r#"{{"type":"unpinPassage","projectRoot":"/proj/a","pinId":"{id}"}}"#);
        let uv: Value = serde_json::from_str(&route_ws(&s, &unpin).await[0]).unwrap();
        assert!(uv["pins"].as_array().unwrap().is_empty());
    }

    #[tokio::test]
    async fn evidence_pin_passage_rejects_missing_citation_metadata() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        // quote seul : zoteroKey/pdfKey/pdfFile/citeLabel manquants, page absente (0).
        let incomplete = r#"{"type":"pinPassage","projectRoot":"/proj/a","pin":{"quote":"q"}}"#;
        let out = route_ws(&s, incomplete).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "evidencePins");
        assert!(v["error"].as_str().is_some(), "attendu une erreur: {v}");
        assert!(v["pins"].as_array().unwrap().is_empty());

        let list = route_ws(&s, r#"{"type":"listPins","projectRoot":"/proj/a"}"#).await;
        let lv: Value = serde_json::from_str(&list[0]).unwrap();
        assert!(
            lv["pins"].as_array().unwrap().is_empty(),
            "le store ne doit pas persister l'épingle incomplète: {lv}"
        );
    }

    #[tokio::test]
    async fn evidence_pin_passage_gbrain_source_roundtrip_and_dedup() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let pin = r#"{"type":"pinPassage","projectRoot":"/proj/a","pin":{"source":"gbrain","gbrainSlug":"williamson-2021-fire-aerosol","quote":"q","citeLabel":"Williamson 2021 Fire Aerosol"}}"#;
        let out = route_ws(&s, pin).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "evidencePins");
        assert!(v["error"].is_null(), "attendu pas d'erreur: {v}");
        assert_eq!(v["pins"].as_array().unwrap().len(), 1);
        assert_eq!(v["pins"][0]["source"], "gbrain");
        assert_eq!(v["pins"][0]["gbrainSlug"], "williamson-2021-fire-aerosol");
        // ré-épingler le même (gbrainSlug, quote) : dédup, toujours 1
        let out2 = route_ws(&s, pin).await;
        let v2: Value = serde_json::from_str(&out2[0]).unwrap();
        assert_eq!(v2["pins"].as_array().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn evidence_pin_passage_gbrain_rejects_missing_slug_or_quote_or_label() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        // gbrainSlug manquant
        let no_slug = r#"{"type":"pinPassage","projectRoot":"/proj/a","pin":{"source":"gbrain","quote":"q","citeLabel":"C"}}"#;
        let out = route_ws(&s, no_slug).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert!(
            v["error"].as_str().is_some(),
            "attendu une erreur (slug manquant): {v}"
        );
        assert!(v["pins"].as_array().unwrap().is_empty());

        // les champs zotero (absents ici) ne doivent PAS être exigés côté gbrain
        let ok = r#"{"type":"pinPassage","projectRoot":"/proj/a","pin":{"source":"gbrain","gbrainSlug":"s","quote":"q","citeLabel":"C"}}"#;
        let out_ok = route_ws(&s, ok).await;
        let v_ok: Value = serde_json::from_str(&out_ok[0]).unwrap();
        assert!(
            v_ok["error"].is_null(),
            "gbrain ne doit pas exiger les champs zotero: {v_ok}"
        );
    }

    #[tokio::test]
    async fn ragdoc_pins_keep_their_corpus_and_do_not_deduplicate_gbrain() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        for source in ["gbrain", "ragdoc", "ragdoc"] {
            let request = json!({"type":"pinPassage","projectRoot":"/proj","pin":{"source":source,"gbrainSlug":"paper.md","quote":"exact","citeLabel":"Paper","page":12}}).to_string();
            let out = route_ws(&s, &request).await;
            let response: Value = serde_json::from_str(&out[0]).unwrap();
            assert!(response["error"].is_null(), "{response}");
        }
        let out = route_ws(&s, r#"{"type":"listPins","projectRoot":"/proj"}"#).await;
        let response: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(response["pins"].as_array().unwrap().len(), 2);
        assert!(response["pins"].as_array().unwrap().iter().any(|p|p["source"] == "ragdoc" && p["page"] == 12));
    }

    // Arbitrage contrôleur (post-revue tâche 6) : le backend ne doit pas
    // accepter un gbrainSlug que le frontend refuse (parseGbrainPassageRef,
    // md.tsx) — même validation : segments [A-Za-z0-9._-]+ séparés par "/",
    // sans slash de tête/queue, aucun segment vide ou "."/".." (anti-traversée).
    #[tokio::test]
    async fn evidence_pin_passage_gbrain_rejects_path_traversal_in_slug() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let traversal = r#"{"type":"pinPassage","projectRoot":"/proj/a","pin":{"source":"gbrain","gbrainSlug":"a/../b","quote":"q","citeLabel":"C"}}"#;
        let out = route_ws(&s, traversal).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert!(
            v["error"].as_str().is_some(),
            "attendu une erreur (slug ..): {v}"
        );
        assert!(v["pins"].as_array().unwrap().is_empty());

        // un slug hiérarchique légitime, lui, doit passer
        let hierarchical = r#"{"type":"pinPassage","projectRoot":"/proj/a","pin":{"source":"gbrain","gbrainSlug":"papers/acp-19-1393-2019","quote":"q","citeLabel":"C"}}"#;
        let out2 = route_ws(&s, hierarchical).await;
        let v2: Value = serde_json::from_str(&out2[0]).unwrap();
        assert!(
            v2["error"].is_null(),
            "slug hiérarchique légitime rejeté à tort: {v2}"
        );
        assert_eq!(v2["pins"][0]["gbrainSlug"], "papers/acp-19-1393-2019");
    }

    /// Un agent retiré : ses chats gardent son nom et se relisent, aucun
    /// message ne lui part, et le refus dit quoi faire.
    #[tokio::test]
    async fn an_old_chat_of_a_retired_agent_stays_readable() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        s.threads().lock().await.upsert(json!({"id":"ancien","title":"Ancien","provider":"grok"}), false).unwrap();
        for (sequence, kind, text) in [(1, "user", "question"), (2, "text", "réponse")] {
            assert!(s.journal().append(&json!({"kind":kind,"text":text,"meta":{
                "eventId":format!("e{sequence}"),"threadId":"ancien","turnId":"t1","sequence":sequence,"durable":true}})));
        }
        let ask = |msg: Value| {
            let s = s.clone();
            async move { serde_json::from_str::<Value>(&route_ws(&s, &msg.to_string()).await[0]).unwrap() }
        };
        for refused in [
            json!({"type":"send","threadId":"ancien","provider":"grok","prompt":"encore","clientMessageId":"m1"}),
            json!({"type":"createLinkedThread","sourceThreadId":"x","targetThreadId":"y","targetProvider":"grok"}),
        ] {
            let reply = ask(refused).await;
            assert_eq!(reply["type"], "error", "{reply}");
            assert_eq!(reply["message"], "Grok n'est plus dans Atelier. Choisis un autre agent.");
        }
        let history = ask(json!({"type":"getHistory","threadId":"ancien"})).await;
        assert_eq!(history["events"].as_array().unwrap().len(), 2, "{history}");
        let chat = s.threads().lock().await.get("ancien").cloned().unwrap();
        assert_eq!((chat.provider.as_str(), chat.status.as_str()), ("grok", "idle"));
    }

    #[tokio::test]
    async fn a_branch_without_native_copy_carries_the_history_as_text() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        s.threads()
            .lock()
            .await
            .upsert(
                json!({
                    "id":"source",
                    "title":"Source",
                    "provider":"opencode",
                    "sessionId":"native-source"
                }),
                false,
            )
            .unwrap();

        let out = route_ws(
            &s,
            &json!({
                "type":"forkThread",
                "fromThreadId":"source",
                "newThreadId":"branche",
                "contextEvents":[
                    {"kind":"user","text":"question source"},
                    {"kind":"text","text":"réponse source"}
                ]
            })
            .to_string(),
        )
        .await;

        assert!(out[0].contains("branche"), "{out:?}");
        let fork = s.threads().lock().await.get("branche").cloned().unwrap();
        assert_eq!(fork.provider, "opencode");
        assert!(fork.session_id.is_none());
        assert!(fork.extra["forkContext"]
            .as_str()
            .unwrap()
            .contains("réponse source"));
        // le titre de la branche n'est plus préfixé : la bifurcation vit dans `fork`
        assert_eq!(fork.title, "Source");
        assert_eq!(fork.extra["fork"]["parentThreadId"], "source");
        assert_eq!(fork.extra["fork"]["depth"], 1);
    }

    #[tokio::test]
    async fn forking_a_fork_deepens_instead_of_stacking_title_prefixes() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        s.threads()
            .lock()
            .await
            .upsert(
                json!({"id":"src","title":"Rendu des vignettes","provider":"opencode"}),
                false,
            )
            .unwrap();

        for (from, to) in [("src", "f1"), ("f1", "f2"), ("f2", "f3")] {
            route_ws(
                &s,
                &json!({"type":"forkThread","fromThreadId":from,"newThreadId":to}).to_string(),
            )
            .await;
        }

        let store = s.threads().lock().await;
        for (id, depth) in [("f1", 1), ("f2", 2), ("f3", 3)] {
            let thread = store.get(id).cloned().unwrap();
            assert_eq!(
                thread.title, "Rendu des vignettes",
                "titre préfixé pour {id}"
            );
            assert_eq!(thread.extra["fork"]["depth"], depth, "profondeur pour {id}");
        }
        assert_eq!(
            store.get("f3").unwrap().extra["fork"]["parentThreadId"],
            "f2"
        );
    }

    #[tokio::test]
    async fn highlights_and_settings() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let out = route_ws(
            &s,
            r#"{"type":"addHighlight","highlight":{"text":"hi","kind":"hl"}}"#,
        )
        .await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "highlights");
        assert_eq!(v["highlights"].as_array().unwrap().len(), 1);

        let out = route_ws(&s, r#"{"type":"saveSettings","settings":{"theme":"dark"}}"#).await;
        assert!(out[0].contains(r#""ok":true"#) || out[0].contains(r#""ok": true"#));
        let out = route_ws(&s, r#"{"type":"getSettings"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["settings"]["theme"], "dark");
    }

    /// settings.json illisible : ni settingsFile à `null` (le front y verrait
    /// un premier lancement et pousserait son état local), ni écriture.
    #[tokio::test]
    async fn unreadable_settings_are_reported_and_never_overwritten() {
        for (case, raw) in atelier_store::durable::UNREADABLE_SAMPLES {
            let dir = tempdir().unwrap();
            let s = state(dir.path());
            std::fs::write(s.settings_path(), raw).unwrap();
            let out = route_ws(&s, r#"{"type":"getSettings"}"#).await;
            let v: Value = serde_json::from_str(&out[0]).unwrap();
            assert_eq!(v["type"], "error", "{case}: {v}");
            assert!(v["message"].as_str().unwrap().contains("illisible"), "{case}: {v}");
            let out = route_ws(&s, r#"{"type":"saveSettings","settings":{"theme":"dark"}}"#).await;
            let v: Value = serde_json::from_str(&out[0]).unwrap();
            assert_eq!(v["ok"], false, "{case}: {v}");
            assert_eq!(std::fs::read_to_string(s.settings_path()).unwrap(), raw, "{case}");
            assert_eq!(
                atelier_store::durable::corrupt_copies_of(&s.settings_path(), raw.as_bytes()),
                1,
                "{case}"
            );
        }
    }

    /// memories.json illisible : Réglages › Mémoire reçoit l'erreur, pas une
    /// liste vide, et le premier souvenir ajouté ne remplace pas le fichier.
    #[tokio::test]
    async fn unreadable_highlights_are_reported_and_never_overwritten() {
        for (case, raw) in atelier_store::durable::UNREADABLE_LIST_SAMPLES {
            let dir = tempdir().unwrap();
            let path = dir.path().join("highlights.json");
            std::fs::write(&path, raw).unwrap();
            let s = state(dir.path());
            for request in [
                r#"{"type":"listHighlights"}"#,
                r#"{"type":"addHighlight","highlight":{"text":"Albédo","kind":"hl"}}"#,
                r#"{"type":"removeHighlight","id":"h1"}"#,
            ] {
                let out = route_ws(&s, request).await;
                let v: Value = serde_json::from_str(&out[0]).unwrap();
                assert_eq!(v["type"], "error", "{case} {request}: {v}");
                assert!(v["message"].as_str().unwrap().contains("illisible"), "{case}: {v}");
            }
            let out = route_ws(&s, r#"{"type":"listHighlights"}"#).await;
            let v: Value = serde_json::from_str(&out[0]).unwrap();
            assert_eq!(v["requestType"], "listHighlights", "{case}: {v}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), raw, "{case}");
            assert_eq!(atelier_store::durable::corrupt_copies_of(&path, raw.as_bytes()), 1, "{case}");
            // réparé sans relancer : la liste revient et l'ajout est accepté
            std::fs::write(&path, r#"[{"id":"h0","text":"Gardé","kind":"hl"}]"#).unwrap();
            let out = route_ws(&s, r#"{"type":"addHighlight","highlight":{"text":"Albédo","kind":"hl"}}"#).await;
            let v: Value = serde_json::from_str(&out[0]).unwrap();
            assert_eq!(v["type"], "highlights", "{case}: {v}");
            assert_eq!(v["highlights"].as_array().unwrap().len(), 2, "{case}: {v}");
        }
    }

    #[tokio::test]
    async fn unreadable_automations_are_reported_and_never_overwritten() {
        let create = r#"{"type":"createAutomation","automation":{"name":"Veille","prompt":"Résume","rrule":"FREQ=DAILY","kind":"cron","status":"PAUSED"}}"#;
        for (case, raw) in atelier_store::durable::UNREADABLE_LIST_SAMPLES {
            let dir = tempdir().unwrap();
            let path = dir.path().join("automations.json");
            std::fs::write(&path, raw).unwrap();
            let s = state(dir.path());
            let out = route_ws(&s, r#"{"type":"listAutomations"}"#).await;
            let v: Value = serde_json::from_str(&out[0]).unwrap();
            assert_eq!(v["type"], "error", "{case}: {v}");
            assert_eq!(v["requestType"], "listAutomations", "{case}: {v}");
            assert!(v["message"].as_str().unwrap().contains("illisible"), "{case}: {v}");
            let out = route_ws(&s, create).await;
            let v: Value = serde_json::from_str(&out[0]).unwrap();
            assert_eq!(v["type"], "error", "{case}: {v}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), raw, "{case}");
            assert_eq!(atelier_store::durable::corrupt_copies_of(&path, raw.as_bytes()), 1, "{case}");
            // réparé sans relancer : la création est acceptée
            std::fs::write(&path, "[]").unwrap();
            let out = route_ws(&s, create).await;
            let v: Value = serde_json::from_str(&out[0]).unwrap();
            assert_eq!(v["type"], "automations", "{case}: {v}");
            assert_eq!(v["automations"].as_array().unwrap().len(), 1, "{case}: {v}");
        }
    }

    #[tokio::test]
    async fn a_repaired_memories_file_is_accepted_without_restart() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("memories.json");
        std::fs::write(&path, "[pas du json]").unwrap();
        let s = state(dir.path());
        let save = r#"{"type":"memorySave","requestId":"r1","memory":{"text":"Un souvenir","projectRoot":""}}"#;
        let v: Value = serde_json::from_str(&route_ws(&s, save).await[0]).unwrap();
        assert_eq!(v["ok"], false, "{v}");
        std::fs::write(&path, "[]").unwrap();
        let v: Value = serde_json::from_str(&route_ws(&s, save).await[0]).unwrap();
        assert_eq!(v["ok"], true, "{v}");
        let v: Value = serde_json::from_str(&route_ws(&s, r#"{"type":"memoryList","requestId":"r2"}"#).await[0]).unwrap();
        assert!(v.get("error").is_none(), "{v}");
        assert_eq!(v["total"], 1, "{v}");
    }

    #[tokio::test]
    async fn unreadable_memories_are_reported_and_never_overwritten() {
        for (case, raw) in atelier_store::durable::UNREADABLE_LIST_SAMPLES {
            let dir = tempdir().unwrap();
            let path = dir.path().join("memories.json");
            std::fs::write(&path, raw).unwrap();
            let s = state(dir.path());
            let out = route_ws(&s, r#"{"type":"memoryList","requestId":"r1"}"#).await;
            let v: Value = serde_json::from_str(&out[0]).unwrap();
            assert_eq!(v["ok"], false, "{case}: {v}");
            assert!(v["error"].as_str().unwrap().contains("illisible"), "{case}: {v}");
            let out = route_ws(
                &s,
                r#"{"type":"memorySave","requestId":"r2","memory":{"text":"Un souvenir","projectRoot":""}}"#,
            )
            .await;
            let v: Value = serde_json::from_str(&out[0]).unwrap();
            assert_eq!(v["ok"], false, "{case}: {v}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), raw, "{case}");
            assert_eq!(atelier_store::durable::corrupt_copies_of(&path, raw.as_bytes()), 1, "{case}");
        }
    }

    #[tokio::test]
    async fn history_from_journal() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        s.journal().append(&json!({
            "kind": "user",
            "text": "hello\n\n<atelier-file-scope>old</atelier-file-scope>\n\n<atelier-file-scope>new</atelier-file-scope>",
            "meta": {
                "eventId": "e1",
                "sequence": 1,
                "threadId": "t1",
                "turnId": "u1",
                "durable": true,
                "provider": "codex"
            }
        }));
        let out = route_ws(&s, r#"{"type":"getHistory","threadId":"t1"}"#).await;
        let v: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(v["type"], "history");
        assert_eq!(v["events"].as_array().unwrap().len(), 1);
        assert_eq!(v["events"][0]["text"], "hello");
    }

    #[tokio::test]
    async fn history_replay_uses_durable_cursor_with_ephemeral_sequence_gaps() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        s.journal().append(&json!({
            "kind": "user", "text": "one",
            "meta": {"eventId":"e1","sequence":1,"threadId":"replay-gap","turnId":"u1","durable":true}
        }));
        // Sequence 2 was allocated to an ephemeral delta and is intentionally
        // absent from the journal.
        s.journal().append(&json!({
            "kind": "text", "text": "two",
            "meta": {"eventId":"e3","sequence":3,"threadId":"replay-gap","turnId":"u1","durable":true}
        }));
        let first = route_ws(&s, r#"{"type":"getHistory","threadId":"replay-gap"}"#).await;
        let first: Value = serde_json::from_str(&first[0]).unwrap();
        assert_eq!(first["historyMode"], "snapshot");
        assert_eq!(first["historyHeadSequence"], 3);
        let cursor = first["historyCursor"].clone();
        s.journal().append(&json!({
            "kind": "done", "ok": true,
            "meta": {"eventId":"e5","sequence":5,"threadId":"replay-gap","turnId":"u1","durable":true}
        }));
        let replay = route_ws(
            &s,
            &json!({"type":"getHistory","threadId":"replay-gap","historyCursor":cursor})
                .to_string(),
        )
        .await;
        let replay: Value = serde_json::from_str(&replay[0]).unwrap();
        assert_eq!(replay["historyMode"], "replay");
        assert_eq!(replay["events"].as_array().unwrap().len(), 1);
        assert_eq!(replay["events"][0]["kind"], "done");

        let fallback = route_ws(
            &s,
            &json!({
                "type":"getHistory",
                "threadId":"replay-gap",
                "historyCursor":{"epoch":first["historyCursor"]["epoch"],"sequence":2}
            })
            .to_string(),
        )
        .await;
        let fallback: Value = serde_json::from_str(&fallback[0]).unwrap();
        assert_eq!(fallback["historyMode"], "snapshot");
        assert_eq!(fallback["historyFallback"], "cursor_invalid");
    }

    /// Verrou anti-régression : quand l'historique natif Codex gagne le score
    /// de `prefer_richer_dialogue`, l'activité des sous-agents (chips) doit
    /// survivre au reload — elle disparaissait avant le mapping des outils.
    #[test]
    fn codex_history_preserves_subagent_activity() {
        use std::io::Write;
        let dir = tempdir().unwrap();
        let id = "019f5e20-34f6-76c2-bad0-442af9683acd";
        let sessions = dir.path().join("2026/08/27");
        std::fs::create_dir_all(&sessions).unwrap();
        let path = sessions.join(format!("rollout-2026-08-27T10-00-00-{id}.jsonl"));
        let mut file = std::fs::File::create(&path).unwrap();
        writeln!(
            file,
            "{}",
            json!({"type":"session_meta","payload":{"cwd":"/tmp"}})
        )
        .unwrap();
        writeln!(
            file,
            "{}",
            json!({"type":"event_msg","payload":{"type":"agent_message","message":"Je délègue."}})
        )
        .unwrap();
        writeln!(file, "{}", json!({"type":"event_msg","payload":{"type":"function_call","name":"spawn_agent","call_id":"s1","arguments":"{\"prompt\":\"cherche X\"}"}})).unwrap();
        writeln!(file, "{}", json!({"type":"event_msg","payload":{"type":"function_call_output","call_id":"s1","output":"{\"agent_thread_id\":\"child-42\"}"}})).unwrap();
        writeln!(file, "{}", json!({"type":"event_msg","payload":{"type":"agent_message","message":"L'enfant a fini."}})).unwrap();

        let native = crate::codex_history::load_codex_history_from_base(dir.path(), id);
        let journal = vec![json!({"kind":"text","text":"Je délègue."})];
        let events = prefer_richer_dialogue(journal, native);
        let spawn = events
            .iter()
            .find(|event| event["name"] == "agent:spawn_agent")
            .expect("l'appel collab doit survivre au choix du natif");
        assert_eq!(spawn["kind"], "tool_update");
        assert_eq!(spawn["agentActivity"]["receiverThreadIds"][0], "child-42");
    }

    #[tokio::test]
    async fn interaction_response_requires_the_matching_thread() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        let (tx, rx) = tokio::sync::oneshot::channel();
        s.interaction_waiters().lock().await.insert(
            "request-1".into(),
            InteractionWaiter {
                thread_id: "thread-1".into(),
                tx,
                accord: None,
            },
        );

        route_ws(&s, r#"{"type":"interactionResponse","threadId":"other","clientInstanceId":"11111111-1111-4111-8111-111111111111","requestId":"request-1","response":{"allow":false}}"#).await;
        assert!(s
            .interaction_waiters()
            .lock()
            .await
            .contains_key("request-1"));

        route_ws(&s, r#"{"type":"interactionResponse","threadId":"thread-1","clientInstanceId":"11111111-1111-4111-8111-111111111111","requestId":"request-1","response":{"allow":true,"scope":"session"}}"#).await;
        assert_eq!(rx.await.unwrap(), json!({"allow":true,"scope":"session"}));
        assert!(s.approval_sessions().lock().await.contains("thread-1"));
    }

    /// Régression : l'iPhone (via la passerelle) dit bonjour à chaque lecture.
    /// Un accord demandé ensuite doit rester accessible au bureau, et
    /// inversement : la réponse n'est plus filtrée par client.
    #[tokio::test]
    async fn interaction_response_is_accepted_from_any_client_after_another_hello() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        route_ws(&s, r#"{"type":"clientHello","clientInstanceId":"22222222-2222-4222-8222-222222222222-live"}"#).await;
        let (tx, rx) = tokio::sync::oneshot::channel();
        s.interaction_waiters().lock().await.insert(
            "request-2".into(),
            InteractionWaiter {
                thread_id: "thread-2".into(),
                tx,
                accord: None,
            },
        );
        route_ws(&s, r#"{"type":"clientHello","clientInstanceId":"33333333-3333-4333-8333-333333333333"}"#).await;
        route_ws(&s, r#"{"type":"interactionResponse","threadId":"thread-2","clientInstanceId":"11111111-1111-4111-8111-111111111111","requestId":"request-2","response":{"allow":true,"scope":"once"}}"#).await;
        assert_eq!(rx.await.unwrap(), json!({"allow":true,"scope":"once"}));
        assert!(!s.interaction_waiters().lock().await.contains_key("request-2"));
        assert!(!s.approval_sessions().lock().await.contains("thread-2"));
    }

    #[tokio::test]
    async fn save_plan_writes_a_project_plan_artifact() {
        let dir = tempdir().unwrap();
        let project = dir.path().join("project");
        std::fs::create_dir_all(&project).unwrap();
        let s = state(dir.path());
        s.threads()
            .lock()
            .await
            .upsert(
                json!({
                    "id":"plan-thread",
                    "provider":"claude",
                    "projectRoot":project.to_string_lossy(),
                }),
                false,
            )
            .unwrap();

        let out = route_ws(
            &s,
            &json!({
                "type":"savePlan",
                "threadId":"plan-thread",
                "planId":"plan-1",
                "fileName":"audit complet",
                "markdown":"# Plan\n\n1. Auditer",
            })
            .to_string(),
        )
        .await;
        let value: Value = serde_json::from_str(&out[0]).unwrap();
        let path = std::path::PathBuf::from(value["path"].as_str().unwrap());
        assert_eq!(value["type"], "planSaved");
        assert_eq!(path, project.join(".plan/audit-complet.md"));
        assert_eq!(
            std::fs::read_to_string(path).unwrap(),
            "# Plan\n\n1. Auditer"
        );
    }

    /// Éditer un message d'un tour qui n'a touché AUCUN fichier (relecture,
    /// question) : périmètre vide mais connu → aucune restauration globale,
    /// donc pas de « restauration refusée » à cause d'un fichier créé
    /// ailleurs dans le dépôt entre-temps.
    #[tokio::test]
    async fn an_unknown_message_changes_nothing_and_an_unsent_one_can_go() {
        let dir = tempdir().unwrap();
        let s = state(dir.path());
        s.threads().lock().await.upsert(json!({"id":"edit", "provider":"codex"}), false).unwrap();
        s.journal().append(&json!({"kind":"user", "text":"original",
            "meta":{"eventId":"user", "threadId":"edit", "turnId":"turn", "sequence":1, "durable":true}}));
        let before = s.journal().materialize("edit");
        let revert = |event_id: &str| json!({"threadId":"edit", "eventId":event_id, "text":"original"});
        let replies = handle_revert(&s, &revert("missing")).await;
        assert_eq!(serde_json::from_str::<Value>(&replies[0]).unwrap()["type"], "error");
        assert_eq!(s.journal().materialize("edit"), before);
        // No session yet: the agent has nothing to forget.
        let replies = handle_revert(&s, &revert("user")).await;
        assert_eq!(serde_json::from_str::<Value>(&replies[0]).unwrap()["type"], "reverted");
        assert!(s.journal().materialize("edit").is_empty());
    }

    #[tokio::test]
    async fn revert_dun_tour_sans_fichier_ne_refuse_pas_sur_creation_etrangere() {
        let dir = tempdir().unwrap();
        let project = dir.path().join("repo");
        std::fs::create_dir_all(&project).unwrap();
        std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(&project)
            .status()
            .unwrap();
        std::fs::write(project.join("note.txt"), "avant\n").unwrap();
        let sha = atelier_workspace::snapshot(project.to_str().unwrap()).unwrap();
        // une autre session crée un fichier ailleurs pendant le tour
        std::fs::write(project.join("cree-ailleurs.txt"), "autre\n").unwrap();

        let s = state(dir.path());
        s.threads()
            .lock()
            .await
            .upsert(
                json!({
                    "id":"revert-vide",
                    "provider":"codex",
                    "projectRoot":project.to_string_lossy(),
                }),
                false,
            )
            .unwrap();
        s.journal().append(&json!({
            "kind":"done",
            "ok":true,
            "result":"fait",
            "checkpoint":{"snapshotSha":sha,"filesChanged":[]},
            "meta":{
                "eventId":"done-1","sequence":1,"threadId":"revert-vide",
                "turnId":"turn-1","durable":true,"provider":"codex"
            }
        }));

        let out = route_ws(
            &s,
            &json!({
                "type":"revert","scope":"files","threadId":"revert-vide",
                "turnId":"turn-1","snapshotSha":sha,
            })
            .to_string(),
        )
        .await;
        let value: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(value["type"], "reverted", "sortie: {out:?}");
        assert_eq!(
            std::fs::read_to_string(project.join("cree-ailleurs.txt")).unwrap(),
            "autre\n"
        );
    }

    #[tokio::test]
    async fn files_only_revert_restores_checkpoint_and_keeps_journal() {
        let dir = tempdir().unwrap();
        let project = dir.path().join("repo");
        std::fs::create_dir_all(&project).unwrap();
        std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(&project)
            .status()
            .unwrap();
        let file = project.join("note.txt");
        std::fs::write(&file, "avant\n").unwrap();
        let sha = atelier_workspace::snapshot(project.to_str().unwrap()).unwrap();
        std::fs::write(&file, "après\n").unwrap();
        // Fin du tour : le `done` porte désormais l'arbre de fin (endTree).
        let (_, end_tree) =
            atelier_workspace::changed_since_stats_and_tree(project.to_str().unwrap(), &sha).unwrap();

        let s = state(dir.path());
        s.threads()
            .lock()
            .await
            .upsert(
                json!({
                    "id":"revert-thread",
                    "provider":"codex",
                    "projectRoot":project.to_string_lossy(),
                }),
                false,
            )
            .unwrap();
        s.journal().append(&json!({
            "kind":"done",
            "ok":true,
            "result":"fait",
            "checkpoint":{"snapshotSha":sha,"filesChanged":["note.txt"],"endTree":end_tree},
            "meta":{
                "eventId":"done-1","sequence":1,"threadId":"revert-thread",
                "turnId":"turn-1","durable":true,"provider":"codex"
            }
        }));

        let before = s.journal().materialize("revert-thread");
        let out = route_ws(
            &s,
            &json!({
                "type":"revert","scope":"files","threadId":"revert-thread",
                "turnId":"turn-1","snapshotSha":sha,
            })
            .to_string(),
        )
        .await;
        let value: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(value["type"], "reverted");
        assert_eq!(value["scope"], "files");
        assert_eq!(std::fs::read_to_string(file).unwrap(), "avant\n");
        assert_eq!(s.journal().materialize("revert-thread"), before);
    }

    /// Monte un dépôt et un fil dont le tour a écrit `note.txt` ; rend
    /// (état, projet, sha, endTree).
    async fn tour_qui_ecrit_note(dir: &std::path::Path, thread: &str, avec_end_tree: bool) -> (AppState, std::path::PathBuf, String) {
        let project = dir.join("repo");
        std::fs::create_dir_all(&project).unwrap();
        std::process::Command::new("git").args(["init", "-q"]).current_dir(&project).status().unwrap();
        std::fs::write(project.join("note.txt"), "avant\n").unwrap();
        let root = project.to_str().unwrap().to_string();
        let sha = atelier_workspace::snapshot(&root).unwrap();
        std::fs::write(project.join("note.txt"), "agent\n").unwrap();
        let (_, end_tree) = atelier_workspace::changed_since_stats_and_tree(&root, &sha).unwrap();
        let s = state(dir);
        s.threads()
            .lock()
            .await
            .upsert(json!({"id":thread, "provider":"claude", "projectRoot":root}), false)
            .unwrap();
        let mut checkpoint = json!({"snapshotSha":sha,"filesChanged":["note.txt"]});
        if avec_end_tree {
            checkpoint["endTree"] = json!(end_tree);
        }
        s.journal().append(&json!({"kind":"user","text":"écris la note",
            "meta":{"eventId":"user-1","sequence":1,"threadId":thread,"turnId":"turn-1","durable":true}}));
        s.journal().append(&json!({
            "kind":"done","ok":true,"result":"fait","checkpoint":checkpoint,
            "meta":{"eventId":"done-1","sequence":2,"threadId":thread,"turnId":"turn-1","durable":true,"provider":"claude"}
        }));
        (s, project, sha)
    }

    /// Audit 2026-10-18, problème 3 : « Revert : rembobiner » écrasait en
    /// silence un fichier retouché après la fin du tour. Il s'arrête
    /// maintenant AVANT toute action et demande confirmation, liste à l'appui.
    #[tokio::test]
    async fn rembobiner_demande_confirmation_si_un_fichier_a_change_apres_le_tour() {
        let dir = tempdir().unwrap();
        let (s, project, sha) = tour_qui_ecrit_note(dir.path(), "rew", true).await;
        std::fs::write(project.join("note.txt"), "Thierry a corrigé\n").unwrap();
        let before = s.journal().materialize("rew");
        let demande = json!({"type":"revert","scope":"thread","threadId":"rew","eventId":"user-1",
            "turnId":"turn-1","snapshotSha":sha});
        let out = route_ws(&s, &demande.to_string()).await;
        let value: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(value["type"], "revertNeedsConfirm", "{out:?}");
        assert_eq!(value["reason"], "modified");
        assert_eq!(value["paths"], json!(["note.txt"]));
        assert_eq!(std::fs::read_to_string(project.join("note.txt")).unwrap(), "Thierry a corrigé\n");
        assert_eq!(s.journal().materialize("rew"), before, "le fil ne doit pas être tronqué");

        // Confirmé : le rembobinage a lieu.
        let mut confirme = demande.clone();
        confirme["confirmModified"] = json!(true);
        let out = route_ws(&s, &confirme.to_string()).await;
        let reverted = out
            .iter()
            .map(|m| serde_json::from_str::<Value>(m).unwrap())
            .find(|v| v["type"] == "reverted")
            .unwrap_or_else(|| panic!("{out:?}"));
        assert_eq!(std::fs::read_to_string(project.join("note.txt")).unwrap(), "avant\n");
        // La retouche écrasée a été copiée dans la Corbeille (ou, sans
        // Corbeille, dans .git/atelier-trash/), et la réponse dit où.
        let kept = std::path::PathBuf::from(reverted["setAsideTo"].as_str().expect("setAsideTo"));
        assert_eq!(std::fs::read_to_string(kept.join("note.txt")).unwrap(), "Thierry a corrigé\n");
        // Ne pas laisser de trace dans la vraie Corbeille de la machine de test.
        if !kept.canonicalize().unwrap_or(kept.clone()).starts_with(project.canonicalize().unwrap_or(project.clone())) {
            let _ = std::fs::remove_dir_all(&kept);
        }
    }

    /// « Annuler le dernier tour » (surface Git) remettait tout le projet à son
    /// état d'avant le tour sans rien garder de ce que l'on avait retouché.
    #[tokio::test]
    async fn annuler_le_dernier_tour_met_les_retouches_de_cote() {
        let dir = tempdir().unwrap();
        let (s, project, sha) = tour_qui_ecrit_note(dir.path(), "undo", true).await;
        let root = project.to_str().unwrap();
        s.threads()
            .lock()
            .await
            .upsert(json!({"id":"undo", "provider":"claude", "projectRoot":root, "lastSnapshot":sha}), false)
            .unwrap();
        std::fs::write(project.join("note.txt"), "Thierry a corrigé\n").unwrap();
        let demande = json!({"type":"gitUndoLastTurn","threadId":"undo"}).to_string();
        let premier = |out: &[String]| serde_json::from_str::<Value>(&out[0]).unwrap();

        // Un fichier neuf : refus, et rien n'a bougé.
        std::fs::write(project.join("neuf.txt"), "neuf").unwrap();
        let refus = premier(&route_ws(&s, &demande).await);
        assert_eq!(refus["type"], "gitUndoLastTurnError", "{refus}");
        assert_eq!(std::fs::read_to_string(project.join("note.txt")).unwrap(), "Thierry a corrigé\n");

        std::fs::remove_file(project.join("neuf.txt")).unwrap();
        let fait = premier(&route_ws(&s, &demande).await);
        assert_eq!(fait["type"], "gitUndoLastTurnDone", "{fait}");
        assert_eq!(std::fs::read_to_string(project.join("note.txt")).unwrap(), "avant\n");
        let kept = std::path::PathBuf::from(fait["setAsideTo"].as_str().expect("setAsideTo"));
        assert_eq!(std::fs::read_to_string(kept.join("note.txt")).unwrap(), "Thierry a corrigé\n");
        // Ne pas laisser de trace dans la vraie Corbeille de la machine de test.
        if !kept.canonicalize().unwrap().starts_with(project.canonicalize().unwrap()) {
            let _ = std::fs::remove_dir_all(&kept);
        }
    }

    /// Fichiers intacts depuis la fin du tour : pas de question, rembobinage direct.
    #[tokio::test]
    async fn rembobiner_sans_modification_ulterieure_ne_demande_rien() {
        let dir = tempdir().unwrap();
        let (s, project, sha) = tour_qui_ecrit_note(dir.path(), "rew-ok", true).await;
        let out = route_ws(&s, &json!({"type":"revert","scope":"files","threadId":"rew-ok",
            "turnId":"turn-1","snapshotSha":sha}).to_string()).await;
        let value: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(value["type"], "reverted", "{out:?}");
        assert_eq!(std::fs::read_to_string(project.join("note.txt")).unwrap(), "avant\n");
    }

    /// Checkpoint antérieur à `endTree` : impossible de savoir ce qui a changé
    /// depuis, donc confirmation (`reason:"unknown"`), jamais d'écrasement muet.
    #[tokio::test]
    async fn rembobiner_un_ancien_tour_sans_etat_de_fin_demande_confirmation() {
        let dir = tempdir().unwrap();
        let (s, project, sha) = tour_qui_ecrit_note(dir.path(), "rew-old", false).await;
        let out = route_ws(&s, &json!({"type":"revert","scope":"files","threadId":"rew-old",
            "turnId":"turn-1","snapshotSha":sha}).to_string()).await;
        let value: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(value["type"], "revertNeedsConfirm", "{out:?}");
        assert_eq!(value["reason"], "unknown");
        assert_eq!(std::fs::read_to_string(project.join("note.txt")).unwrap(), "agent\n");
    }
}
