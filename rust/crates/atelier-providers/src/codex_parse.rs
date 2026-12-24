//! Pure Codex notification → harness event mapping (plan 033 Porte 7).
//! Ports the tested surfaces from `sidecar/providers/codex.mjs`.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use crate::codex_approvals::{both_sides, mcp_call, ALLOW_ONCE};
use crate::retry_note::{retry_note, status_cause};
use crate::tool_output::{bounded_input, readable, ToolOutput};

/// Plafond du diff unifié embarqué sur l'event `edit` (même valeur que le
/// SNIPPET_MAX de claude_parse) : au-delà, gitDiff à la demande fait foi.
const SNIPPET_MAX: usize = 24 * 1024;

#[derive(Debug, Default)]
pub struct TurnMapState {
    pub native_turn_id: Option<String>,
    completed_items: HashSet<String>,
    /// Messages et pensées déjà rendus, par leurs mots.
    said: Vec<(String, String)>,
    /// Commandes et appels MCP en cours, tels que Codex les a décrits : les
    /// notifications de leur avancement n'en redonnent que l'identifiant.
    open_items: HashMap<String, Value>,
    command_outputs: HashMap<String, ToolOutput>,
    thought: OpenThought,
    message: OpenMessage,
    /// Sortie du fil avant ce tour : Codex ne compte que le fil entier.
    output_before: Option<u64>,
    /// Erreur dite en route. La fin du tour la redit : elle attend de savoir.
    error: Option<String>,
}

/// Ce que des morceaux ont mis à l'écran, avant que leur texte entier arrive.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
enum Shown {
    #[default]
    Nothing,
    Written,
    /// Le flux a cassé et Codex recommence : ceci ne finira pas.
    Stale,
}

impl Shown {
    fn stale(self) -> Self {
        if self == Shown::Nothing { self } else { Shown::Stale }
    }

    /// Le morceau suivant. Le premier d'une réponse recommencée remplace ce
    /// qui en restait.
    fn next(&mut self, piece: &str, whole: &str, text: &str) -> Value {
        let kind = if std::mem::replace(self, Shown::Written) == Shown::Stale { whole } else { piece };
        json!({"kind": kind, "text": text})
    }
}

/// Pensée en cours : son item, ce qui la raconte, et où elle en est. Fermée à
/// chaque fin d'item : les titres de deux pensées ne s'apparient jamais.
#[derive(Debug, Default)]
struct OpenThought {
    item: String,
    shown: Shown,
    /// Résumé ou texte brut : le premier arrivé garde la place, l'autre
    /// redirait la même pensée.
    summary: Option<bool>,
    part: Option<u64>,
    /// Flux du résumé, d'où sortent les titres `**gras**` (étapes façon Codex
    /// desktop), et nombre de titres déjà émis.
    stream: String,
    steps: usize,
}

/// Réponse en cours. En mode plan, Codex détache le plan du message qui
/// l'entoure et le finit juste avant lui, alors que la suite s'écrit déjà.
#[derive(Debug, Default)]
struct OpenMessage {
    item: String,
    shown: Shown,
    written: String,
    /// Ce qui précède le plan, déjà rendu.
    settled: String,
    plan: bool,
    /// Suite du message, reçue pendant que le plan est ouvert.
    after_plan: String,
}

impl OpenThought {
    /// Une autre pensée commence avant que celle-ci finisse.
    fn restart(&mut self, item: &str) {
        *self = OpenThought { item: item.to_string(), shown: self.shown.stale(), ..Default::default() };
    }
}

impl OpenMessage {
    fn restart(&mut self, item: &str) {
        *self = OpenMessage { item: item.to_string(), shown: self.shown.stale(), ..Default::default() };
    }

    fn write(&mut self, text: &str) -> Value {
        self.shown.next("delta", "stream_set", text)
    }

    /// Le texte entier prend la place des morceaux.
    fn settle(&mut self, event: Value) -> Value {
        self.shown = Shown::Nothing;
        event
    }
}

impl TurnMapState {
    /// L'erreur gardée, si `said` ne la dit pas déjà.
    pub fn unsaid_error(&mut self, said: &str) -> Option<Value> {
        self.error.take().filter(|error| error != said).map(|error| notice(&crate::plain(&error)))
    }

    /// Un tour relu donne d'autres identifiants à ses messages et à ses
    /// pensées : ce qui est déjà arrivé se reconnaît à ses mots.
    pub fn already_said(&mut self, item: &Value) -> bool {
        let known = words(item).and_then(|item| self.said.iter().position(|said| *said == item));
        known.map(|index| self.said.remove(index)).is_some()
    }
}

/// Type et mots d'un item qui se lit. Les outils, eux, gardent leur identifiant.
fn words(item: &Value) -> Option<(String, String)> {
    let kind = item.get("type").and_then(Value::as_str)?;
    let words = match kind {
        "agentMessage" | "plan" => item.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
        "reasoning" => format!("{}{}", item["summary"], item["content"]),
        "contextCompaction" => String::new(),
        _ => return None,
    };
    Some((kind.to_string(), words))
}

/// Les spans `**…**` COMPLETS d'un flux markdown, dans l'ordre. Appariement
/// séquentiel ouvrant/fermant — même sémantique que le gras CommonMark pour
/// les résumés de raisonnement, qui n'imbriquent pas l'emphase. Un titre vide
/// ou déraisonnablement long (>120 ch) est ignoré.
fn bold_spans(text: &str) -> Vec<String> {
    let mut spans = Vec::new();
    let mut reste = text;
    while let Some(ouvre) = reste.find("**") {
        let apres = &reste[ouvre + 2..];
        let Some(ferme) = apres.find("**") else { break };
        let titre = apres[..ferme].trim();
        if !titre.is_empty() && titre.chars().count() <= 120 {
            spans.push(titre.to_string());
        }
        reste = &apres[ferme + 2..];
    }
    spans
}

/// La commande telle que l'agent l'a écrite, sans le shell que Codex met devant
/// (`/bin/zsh -lc '…'`).
pub(crate) fn script(command: &str) -> String {
    match shell_words::split(command).unwrap_or_default().as_slice() {
        [shell, flag, script] if matches!(flag.as_str(), "-lc" | "-c")
            && matches!(shell.rsplit('/').next(), Some("zsh" | "bash" | "sh")) => script.clone(),
        _ => command.to_string(),
    }
}

/// Une commande en une ligne courte.
pub fn command_label(script: &str) -> String {
    let line = script.split_whitespace().collect::<Vec<_>>().join(" ");
    match line.char_indices().nth(64) {
        Some((end, _)) => format!("{}…", &line[..end]),
        None => line,
    }
}

/// Pourquoi Codex refait sa requête. La cause est un mot, ou un objet qui
/// porte le statut HTTP.
fn retry_cause(info: &Value) -> &'static str {
    let (name, status) = match info.as_object().and_then(|info| info.iter().next()) {
        Some((name, detail)) => (name.as_str(), detail.get("httpStatusCode").and_then(Value::as_u64)),
        None => (info.as_str().unwrap_or(""), None),
    };
    match name {
        "responseStreamDisconnected" => "Connexion au modèle coupée",
        "httpConnectionFailed" | "responseStreamConnectionFailed" => status_cause(status),
        "rateLimitExceeded" => status_cause(Some(429)),
        "serverOverloaded" => status_cause(Some(529)),
        _ => status_cause(Some(500)),
    }
}

/// Le rang de l'essai, que Codex n'écrit que dans sa phrase
/// (« Reconnecting... 2/5 »).
fn retry_rank(message: &str) -> Option<(u64, u64)> {
    let (rank, max) = message.rsplit(' ').next()?.split_once('/')?;
    Some((rank.parse().ok()?, max.parse().ok()?))
}

/// Map one notification method to harness events (core surface).
pub fn map_turn_notification(method: &str, params: &Value, state: &mut TurnMapState) -> Vec<Value> {
    let mut events = Vec::new();
    let item = params.get("item").cloned().unwrap_or(json!({}));

    match method {
        "turn/started" => {
            state.completed_items.clear();
            state.said.clear();
            state.thought = OpenThought::default();
            state.message = OpenMessage::default();
            state.error = None;
            state.open_items.clear();
            state.command_outputs.clear();
            state.native_turn_id = params
                .pointer("/turn/id")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let mut ev = json!({"kind": "started"});
            if let Some(ref t) = state.native_turn_id {
                ev.as_object_mut()
                    .unwrap()
                    .insert("nativeTurnId".into(), json!(t));
            }
            events.push(ev);
        }
        "item/started" => {
            // Le plan garde son identifiant quand sa réponse recommence.
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                state.completed_items.remove(id);
            }
            let ty = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
            match ty {
                "reasoning" => events.push(json!({"kind":"tool","name":"__thinking"})),
                "plan" => {
                    if state.message.plan {
                        state.message.restart("");
                    }
                    events.extend(open_plan(state));
                }
                "webSearch" => {
                    events.push(web_search_update(&item, "inProgress"));
                }
                "commandExecution" => events.push(command_event(state, &item, "inProgress")),
                "fileChange" => events.push(file_change_update(&item, "inProgress")),
                "mcpToolCall" => {
                    remember(state, &item);
                    events.push(mcp_update(&item));
                }
                "dynamicToolCall" => {
                    events.push(dynamic_tool_update(&item, "inProgress"));
                }
                "imageGeneration" => {
                    events.push(image_generation_update(&item, "inProgress"));
                }
                "sleep" => {
                    events.push(simple_codex_activity(&item, "sleep", "inProgress"));
                }
                "contextCompaction" => {
                    events.push(simple_codex_activity(&item, "__compacted", "inProgress"));
                }
                "imageView" => {
                    let path = item.get("path").and_then(Value::as_str).unwrap_or("");
                    let id = item.get("id").cloned().unwrap_or_else(|| {
                        json!(format!(
                            "image:{}",
                            if path.is_empty() { "unknown" } else { path }
                        ))
                    });
                    events.push(json!({
                        "kind": "tool_update",
                        "id": id,
                        "name": "view_image",
                        "output": "",
                        "status": "completed",
                        "input": { "paths": if path.is_empty() { Vec::<String>::new() } else { vec![path.to_string()] } },
                        "source": "codex",
                    }));
                }
                "collabAgentToolCall" => {
                    events.push(collab_agent_update(&item));
                }
                "subAgentActivity" => {
                    events.push(subagent_activity_update(&item));
                }
                _ => {}
            }
        }
        "item/updated" => {
            let ty = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
            match ty {
                "commandExecution" => events.push(command_event(state, &item, "inProgress")),
                "fileChange" => events.push(file_change_update(
                    &item,
                    item.get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("inProgress"),
                )),
                "mcpToolCall" => {
                    remember(state, &item);
                    events.push(mcp_update(&item));
                }
                "dynamicToolCall" => events.push(dynamic_tool_update(
                    &item,
                    item.get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("inProgress"),
                )),
                "imageGeneration" => events.push(image_generation_update(
                    &item,
                    item.get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("inProgress"),
                )),
                "collabAgentToolCall" => events.push(collab_agent_update(&item)),
                "subAgentActivity" => events.push(subagent_activity_update(&item)),
                _ => {}
            }
        }
        "item/agentMessage/delta" => {
            // Le frontend accumule les fragments. Renvoyer tout le préfixe
            // à chaque token rendait le volume sérialisé quadratique.
            if let Some(delta) = params
                .get("delta")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                let id = params.get("itemId").and_then(Value::as_str).unwrap_or("");
                let message = &mut state.message;
                if message.item.is_empty() {
                    message.item = id.to_string();
                } else if !id.is_empty() && message.item != id {
                    message.restart(id);
                }
                if message.plan {
                    message.after_plan.push_str(delta);
                } else {
                    message.written.push_str(delta);
                    events.push(message.write(delta));
                }
            }
        }
        "item/plan/delta" => {
            events.extend(open_plan(state));
            if let Some(delta) = params.get("delta").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                events.push(state.message.write(delta));
            }
        }
        // Résumé de raisonnement STREAMÉ (2026-08-26). Sans ce bras, la pensée
        // n'arrivait qu'à `item/completed` : le bloc « Réflexion » apparaissait
        // d'un coup, à la fin, alors que Codex la diffuse mot à mot (138 deltas
        // relevés sur un tour GLM 5.3 non-Flash). Le contrat frontend attend un
        // INCRÉMENT — harnessEvents fait `lv.text + ev.text`.
        //
        // Nota : les modèles « Flash » d'OpenCodex déclarent
        // `supports_reasoning_summaries: false` et n'envoient JAMAIS ces
        // notifications, seulement un item `reasoning` vide. Rien à afficher
        // pour eux : ce n'est pas un défaut d'Atelier.
        "item/reasoning/summaryTextDelta" => events.extend(thought_delta(state, params, true)),
        // Texte brut de la pensée : les modèles qui n'ont pas de résumé.
        "item/reasoning/textDelta" => events.extend(thought_delta(state, params, false)),
        "item/commandExecution/outputDelta" => {
            let id = params.get("itemId").and_then(Value::as_str).unwrap_or("");
            // Un morceau en retard rouvrirait une commande déjà finie.
            if state.completed_items.contains(id) {
                return events;
            }
            let output = state.command_outputs.entry(id.to_string()).or_default();
            output.push(params.get("delta").and_then(Value::as_str).unwrap_or(""));
            let unknown = json!({"id": id});
            let command = state.open_items.get(id).unwrap_or(&unknown);
            events.push(command_update(command, "inProgress", output));
        }
        "item/mcpToolCall/progress" => {
            let id = params.get("itemId").and_then(Value::as_str).unwrap_or("");
            if let Some(call) = state.open_items.get(id) {
                let mut event = mcp_update(call);
                event["output"] = json!(params.get("message").and_then(Value::as_str).unwrap_or(""));
                events.push(event);
            }
        }
        "item/completed" => {
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                if !state.completed_items.insert(id.to_string()) {
                    return events;
                }
            }
            state.said.extend(words(&item));
            let ty = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
            match ty {
                "agentMessage" => {
                    let text = item.get("text").and_then(Value::as_str).unwrap_or("");
                    let settled = std::mem::take(&mut state.message).settled;
                    let before = settled.trim();
                    let rest = match before {
                        "" => text,
                        _ => text.trim_start().strip_prefix(before).map_or(text, str::trim_start),
                    };
                    if before.is_empty() || !rest.is_empty() {
                        events.push(json!({"kind": "text", "text": rest}));
                    }
                }
                "plan" => {
                    events.extend(open_plan(state));
                    let text = item.get("text").and_then(Value::as_str).unwrap_or("");
                    events.push(state.message.settle(json!({"kind": "text", "text": text, "plan": true})));
                    events.extend(resume_message(state));
                }
                "reasoning" => {
                    let shown = std::mem::take(&mut state.thought).summary;
                    let parts = |key: &str| {
                        item.get(key).and_then(Value::as_array).into_iter().flatten()
                            .filter_map(Value::as_str).collect::<Vec<_>>().join("\n\n")
                    };
                    let (summary, content) = (parts("summary"), parts("content"));
                    // Ce qui s'est lu en direct est ce qui reste.
                    let text = if summary.is_empty() || (shown == Some(false) && !content.is_empty()) { content } else { summary };
                    if !text.is_empty() {
                        events.push(json!({"kind":"thinking","text": text}));
                    }
                }
                "commandExecution" => events.push(command_event(state, &item, "completed")),
                "fileChange" => {
                    let status = item.get("status").and_then(Value::as_str).unwrap_or("completed");
                    events.push(file_change_update(&item, status));
                    // Refusée ou ratée, elle n'a rien changé sur le disque.
                    if status != "completed" {
                        return events;
                    }
                    // Le canal `snippets` transporte le diff de Codex : le
                    // frontend le rend inline sans git, comme ceux de
                    // Claude et de Kimi. Même plafond.
                    let mut paths: Vec<String> = Vec::new();
                    let mut snippets = serde_json::Map::new();
                    for ch in item
                        .get("changes")
                        .and_then(|v| v.as_array())
                        .into_iter()
                        .flatten()
                    {
                        let moved_to = ch["kind"]["move_path"].as_str();
                        let Some(path) = moved_to.or(ch["path"].as_str()) else {
                            continue;
                        };
                        paths.push(path.to_string());
                        let diff = ch["diff"].as_str().unwrap_or_default();
                        // Codex redit le nouveau nom au bout du diff.
                        let diff = diff.strip_suffix(&format!("\n\nMoved to: {path}")).unwrap_or(diff);
                        let light = diff.len() <= SNIPPET_MAX;
                        let mut snippet = match (both_sides(ch), light) {
                            (Some((before, after)), true) => {
                                json!({"change": ch["kind"]["type"], "oldText": before, "newText": after})
                            }
                            (Some(_), false) => json!({"change": ch["kind"]["type"]}),
                            (None, true) => json!({"unified": diff}),
                            (None, false) => json!({}),
                        };
                        if moved_to.is_some() {
                            snippet["from"] = ch["path"].clone();
                        }
                        snippets.insert(path.to_string(), snippet);
                    }
                    if !paths.is_empty() {
                        let mut edit = json!({"kind":"edit","files": paths});
                        if !snippets.is_empty() {
                            edit["snippets"] = Value::Object(snippets);
                        }
                        events.push(edit);
                    }
                }
                "mcpToolCall" => events.push(mcp_update(&item)),
                "webSearch" => {
                    events.push(web_search_update(&item, "completed"));
                }
                "dynamicToolCall" => {
                    let status = if item.get("success").and_then(Value::as_bool) == Some(false) {
                        "failed"
                    } else {
                        item.get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("completed")
                    };
                    events.push(dynamic_tool_update(&item, status));
                }
                "imageGeneration" => {
                    events.push(image_generation_update(
                        &item,
                        item.get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("completed"),
                    ));
                }
                "sleep" => {
                    events.push(simple_codex_activity(&item, "sleep", "completed"));
                }
                "contextCompaction" => {
                    events.push(simple_codex_activity(&item, "__compacted", "completed"));
                }
                "collabAgentToolCall" => {
                    events.push(collab_agent_update(&item));
                }
                "subAgentActivity" => {
                    events.push(subagent_activity_update(&item));
                }
                _ => {}
            }
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                state.open_items.remove(id);
                state.command_outputs.remove(id);
            }
        }
        "turn/completed" => {
            // Coupé avant la fin du plan : la suite déjà reçue n'est pas perdue.
            events.extend(resume_message(state));
            let status = params
                .pointer("/turn/status")
                .and_then(|v| v.as_str())
                .unwrap_or("completed");
            let ok = status == "completed";
            let result = if ok {
                String::new()
            } else if matches!(status, "interrupted" | "cancelled" | "canceled") {
                "tour interrompu".to_string()
            } else {
                let reason = params.pointer("/turn/error/message").and_then(Value::as_str);
                reason.or(state.error.as_deref()).unwrap_or("échec").to_string()
            };
            events.extend(state.unsaid_error(&result));
            events.push(json!({"kind":"done","ok": ok, "result": result}));
        }
        "error" => {
            let error = params.get("error").unwrap_or(params);
            let message = error.get("message").and_then(Value::as_str).unwrap_or("erreur Codex");
            if params.get("willRetry") == Some(&Value::Bool(true)) {
                state.thought.restart("");
                state.message.restart("");
                events.push(retry_note(retry_cause(&error["codexErrorInfo"]), retry_rank(message), None));
            } else {
                events.extend(state.unsaid_error(message));
                state.error = Some(message.to_string());
            }
        }
        "thread/tokenUsage/updated" => {
            if let Some(usage) = params.get("info").or_else(|| params.get("tokenUsage")).and_then(|info| usage(state, info)) {
                events.push(json!({"kind": "usage", "usage": usage}));
            }
        }
        "turn/plan/updated" => events.push(crate::acp_map::todos_event(params)),
        "model/rerouted" => {
            let model = |key: &str| params.get(key).and_then(Value::as_str).unwrap_or("?").to_string();
            events.push(notice(&format!("Codex répond avec {} au lieu de {}.", model("toModel"), model("fromModel"))));
        }
        "warning" | "guardianWarning" => {
            let message = params.get("message").and_then(Value::as_str).unwrap_or("");
            if params.get("threadId").is_some_and(Value::is_string) && !message.is_empty() {
                events.push(notice(message));
            }
        }
        _ => {}
    }
    events
}

fn notice(text: &str) -> Value {
    json!({"kind": "tool", "name": "__notice", "detail": text, "tone": "warning"})
}

/// Résumé (ou texte brut) d'une pensée, mot à mot : le front attend un
/// incrément. Changer de partie ouvre un paragraphe. Chaque titre `**gras**`
/// qui vient de se fermer devient une étape, jamais un fragment : coupé entre
/// deux morceaux, il attend son étoile fermante.
///
/// Les modèles « Flash » d'OpenCodex n'envoient jamais de résumé, seulement un
/// item `reasoning` vide : rien à montrer pour eux.
fn thought_delta(state: &mut TurnMapState, params: &Value, summary: bool) -> Vec<Value> {
    let delta = params.get("delta").and_then(Value::as_str).unwrap_or("");
    let item = params.get("itemId").and_then(Value::as_str).unwrap_or("");
    let thought = &mut state.thought;
    if thought.item != item {
        thought.restart(item);
    }
    if delta.is_empty() || *thought.summary.get_or_insert(summary) != summary {
        return Vec::new();
    }
    let part = params.get(if summary { "summaryIndex" } else { "contentIndex" }).and_then(Value::as_u64);
    let paragraph = matches!((thought.part, part), (Some(before), Some(now)) if before != now);
    thought.part = part.or(thought.part);
    let text = if paragraph { format!("\n\n{delta}") } else { delta.to_string() };
    let mut events = vec![thought.shown.next("thinking_delta", "thinking_set", &text)];
    if summary {
        thought.stream.push_str(delta);
        let titles = bold_spans(&thought.stream);
        events.extend(titles.iter().skip(thought.steps).map(|title| json!({"kind": "tool", "name": "__thinking-step", "detail": title})));
        thought.steps = titles.len();
    }
    events
}

/// Le plan commence : ce que le message disait avant lui est fini.
fn open_plan(state: &mut TurnMapState) -> Option<Value> {
    let message = &mut state.message;
    message.plan = true;
    let before = std::mem::take(&mut message.written);
    message.settled.push_str(&before);
    (!before.trim().is_empty()).then(|| message.settle(json!({"kind": "text", "text": before})))
}

/// Le plan est rendu : la suite du message reprend.
fn resume_message(state: &mut TurnMapState) -> Option<Value> {
    let message = &mut state.message;
    message.plan = false;
    let after = std::mem::take(&mut message.after_plan);
    message.written = after.clone();
    (!after.is_empty()).then(|| message.write(&after))
}

/// Place prise par le dernier appel dans la fenêtre du modèle, et sortie de la
/// réponse, dont un objectif fait parfois plusieurs tours. Les anciens Codex
/// écrivaient les mêmes comptes en `snake_case`.
fn usage(state: &mut TurnMapState, info: &Value) -> Option<Value> {
    let read = |paths: &[&str]| paths.iter().find_map(|path| info.pointer(path)?.as_u64());
    let context = read(&["/last/totalTokens", "/last_token_usage/total_tokens", "/totalTokens"])?;
    let last = read(&["/last/outputTokens", "/last_token_usage/output_tokens"]);
    let output = match read(&["/total/outputTokens", "/total_token_usage/output_tokens"]) {
        Some(total) => {
            // Avant le premier tour, Codex redit le compte des réponses passées.
            if state.native_turn_id.is_none() {
                state.output_before = Some(total);
            }
            let before = *state.output_before.get_or_insert(total.saturating_sub(last.unwrap_or(total)));
            Some(total.saturating_sub(before))
        }
        None => last,
    };
    Some(json!({
        "context": context,
        "output": output,
        "cost": null,
        "turns": null,
        "window": read(&["/modelContextWindow", "/model_context_window"]),
    }))
}

fn item_id(item: &Value, fallback: &str) -> Value {
    item.get("id").cloned().unwrap_or_else(|| json!(fallback))
}

/// Retient ce qu'on sait d'un outil en cours. Une mise à jour ne redonne pas
/// forcément tous ses champs.
fn remember<'a>(state: &'a mut TurnMapState, item: &'a Value) -> &'a Value {
    let (Some(id), Some(update)) = (item.get("id").and_then(Value::as_str), item.as_object()) else {
        return item;
    };
    let known = state.open_items.entry(id.to_string()).or_insert_with(|| json!({}));
    for (key, value) in update {
        // La sortie a son propre tampon, borné.
        if key != "aggregatedOutput" {
            known[key] = value.clone();
        }
    }
    known
}

/// État d'une commande annoncée, mise à jour ou finie. Codex redonne sa sortie
/// entière à la fin, ou rien : ce qui s'est écrit entre-temps reste alors.
fn command_event(state: &mut TurnMapState, item: &Value, default_status: &str) -> Value {
    let id = item.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    let whole = item.get("aggregatedOutput").and_then(Value::as_str).filter(|text| !text.is_empty());
    if let Some(text) = whole {
        state.command_outputs.insert(id.clone(), ToolOutput::from(text));
    }
    let output = state.command_outputs.get(&id).cloned().unwrap_or_default();
    let status = item.get("status").and_then(Value::as_str).unwrap_or(default_status);
    command_update(remember(state, item), status, &output)
}

fn command_update(item: &Value, status: &str, output: &ToolOutput) -> Value {
    let command = script(item.get("command").and_then(Value::as_str).unwrap_or(""));
    let mut event = json!({
        "kind": "tool_update",
        "id": item_id(item, "command"),
        "name": "Bash",
        "status": status,
        "detail": if command.is_empty() { "commande".to_string() } else { command_label(&command) },
        "input": bounded_input(&json!({
            "command": command,
            "cwd": item.get("cwd").cloned().unwrap_or(Value::Null),
            "source": item.get("source").cloned().unwrap_or(Value::Null),
            "commandActions": item.get("commandActions").cloned().unwrap_or_else(|| json!([])),
        })),
        "source": "codex",
    });
    if let Some(code) = item.get("exitCode") {
        event["exitCode"] = code.clone();
    }
    put_duration(&mut event, item);
    output.put(&mut event);
    event
}

fn put_duration(event: &mut Value, item: &Value) {
    if let Some(duration) = item.get("durationMs").and_then(Value::as_u64) {
        event["durationMs"] = json!(duration);
    }
}

fn web_search_update(item: &Value, status: &str) -> Value {
    let query = item.get("query").and_then(Value::as_str).unwrap_or("");
    // Les items réels portent `action.queries` (liste) et souvent aucun `query`
    // racine : sans ce repli, le détail restait vide en multi-requêtes.
    let mut queries: Vec<String> = item
        .get("action")
        .and_then(|a| a.get("queries"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .filter(|q| !q.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if queries.is_empty() && !query.is_empty() {
        queries.push(query.to_string());
    }
    let detail = queries.join(" · ");
    json!({
        "kind": "tool_update",
        "id": item_id(item, "web-search"),
        "name": "web_search",
        "output": "",
        "status": status,
        "detail": detail,
        "input": {
            "query": query,
            "queries": queries,
            "action": item.get("action").cloned().unwrap_or(Value::Null),
        },
        "source": "codex",
    })
}

fn dynamic_tool_name(item: &Value) -> String {
    [item.get("namespace"), item.get("tool")]
        .into_iter()
        .filter_map(|part| part.and_then(Value::as_str))
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("/")
}

fn dynamic_tool_update(item: &Value, status: &str) -> Value {
    let name = dynamic_tool_name(item);
    let name = if name.is_empty() {
        "dynamicTool".to_string()
    } else {
        name
    };
    let mut event = json!({
        "kind": "tool_update",
        "id": item_id(item, "dynamic-tool"),
        "name": name,
        "status": status,
        "detail": name,
        "input": bounded_input(item.get("arguments").unwrap_or(&Value::Null)),
        "source": "dynamic",
    });
    put_duration(&mut event, item);
    let output = readable(item.get("contentItems").unwrap_or(&Value::Null));
    ToolOutput::from(output.as_str()).put(&mut event);
    event
}

fn image_generation_update(item: &Value, status: &str) -> Value {
    // `savedPath` is the native app-server contract. Some older bridges used
    // `path`, while `result` is accepted only when it is an absolute local
    // image path; otherwise an explanatory result string (or a `blob:`/URL
    // that cannot survive a reload) would become a broken thumbnail path in
    // the WebView.
    let artifact = ["savedPath", "path"]
        .into_iter()
        .find_map(|key| item.get(key).and_then(Value::as_str).and_then(local_image_path))
        .or_else(|| {
            item.get("result")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| image_reference(value))
                .map(str::to_string)
        });
    let running = matches!(
        status
            .trim()
            .to_ascii_lowercase()
            .replace(['_', '-'], "")
            .as_str(),
        "inprogress" | "running" | "pending" | "queued" | "started"
    );
    let missing_message = "Image générée introuvable : Codex n’a renvoyé aucun fichier.";
    let missing = artifact.is_none() && !running;
    // A native failed item can carry a useful account/limit error. Keep it in
    // the durable event; the missing-file message is only the fallback when
    // Codex completed without returning an artifact or a failure detail.
    let has_native_failure = item
        .get("failure")
        .is_some_and(|value| !value.is_null())
        || image_status_is_failed(status);
    let failure = if missing && has_native_failure {
        native_image_failure(item).unwrap_or_else(|| missing_message.to_string())
    } else {
        missing_message.to_string()
    };
    let mut input = json!({
        "revisedPrompt": item.get("revisedPrompt").cloned().unwrap_or(Value::Null),
    });
    if let Some(path) = artifact.as_deref() {
        input["path"] = json!(path);
        input["paths"] = json!([path]);
    }
    if missing {
        input["error"] = json!(failure);
    }
    json!({
        "kind": "tool_update",
        "id": item_id(item, "image-generation"),
        "name": "image_generation",
        "output": artifact.unwrap_or_else(|| if missing { failure.clone() } else { String::new() }),
        "status": if missing { "failed" } else { status },
        "detail": if missing {
            let prompt = item.get("revisedPrompt").and_then(Value::as_str).unwrap_or("").trim();
            if prompt.is_empty() { json!(failure) } else { json!(format!("{prompt}\n{failure}")) }
        } else {
            item.get("revisedPrompt").cloned().unwrap_or(Value::Null)
        },
        "input": input,
        "source": "codex",
    })
}

/// The app-server schema guarantees `savedPath` as an absolute path. Keep
/// only that durable representation at the provider boundary; WebKit's local
/// image reader intentionally does not resolve `file:`, `blob:`, or remote
/// URLs.
fn local_image_path(value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty()
        || value.chars().any(char::is_control)
        || !std::path::Path::new(value).is_absolute()
    {
        return None;
    }
    Some(value.to_string())
}

fn image_status_is_failed(status: &str) -> bool {
    matches!(
        status
            .trim()
            .to_ascii_lowercase()
            .replace(['_', '-'], "")
            .as_str(),
        "failed" | "error" | "errored" | "cancelled" | "canceled" | "interrupted"
    )
}

fn image_reference(value: &str) -> bool {
    let Some(path) = local_image_path(value) else {
        return false;
    };
    let lower = path.to_ascii_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]
            .iter()
            .any(|extension| lower.ends_with(extension) || lower.contains(&format!("{extension}?")))
}

fn native_image_failure(item: &Value) -> Option<String> {
    let failure = item.get("failure").filter(|value| !value.is_null());
    let message = failure
        .and_then(|value| value.get("message"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if let Some(message) = message {
        return Some(message.to_string());
    }
    if let Some(failure) = failure {
        let kind = failure
            .get("type")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .unwrap_or("Codex");
        let limit = failure
            .get("limitId")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(|value| format!(" ({value})"))
            .unwrap_or_default();
        return Some(format!("Échec de génération d’image : {kind}{limit}"));
    }
    item.get("result")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn simple_codex_activity(item: &Value, name: &str, status: &str) -> Value {
    json!({
        "kind": "tool_update",
        "id": item_id(item, name),
        "name": name,
        "output": "",
        "status": status,
        "source": "codex",
    })
}

fn collab_agent_update(item: &Value) -> Value {
    let tool = item.get("tool").and_then(Value::as_str).unwrap_or("collab");
    let receiver_thread_ids = item
        .get("receiverThreadIds")
        .cloned()
        .unwrap_or_else(|| json!([]));
    let agents_states = item
        .get("agentsStates")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let model = item.get("model").and_then(Value::as_str);
    let effort = item.get("reasoningEffort").and_then(Value::as_str);
    let detail = match (model, effort) {
        (Some(model), Some(effort)) => Some(format!("{model} · {effort}")),
        (Some(model), None) => Some(model.to_string()),
        _ => None,
    };
    let mut event = json!({
        "kind": "tool_update",
        "id": item.get("id").cloned().unwrap_or_else(|| json!(format!("agent:{tool}"))),
        "name": format!("agent:{tool}"),
        "output": serde_json::to_string(&json!({
            "receiverThreadIds": receiver_thread_ids,
            "agentsStates": agents_states,
        })).unwrap_or_default(),
        "status": item.get("status").cloned().unwrap_or_else(|| json!("inProgress")),
        "input": {
            "prompt": item.get("prompt").cloned().unwrap_or(Value::Null),
            "model": item.get("model").cloned().unwrap_or(Value::Null),
            "reasoningEffort": item.get("reasoningEffort").cloned().unwrap_or(Value::Null),
        },
        "source": "codex",
        "agentActivity": {
            "tool": tool,
            "senderThreadId": item.get("senderThreadId").cloned().unwrap_or(Value::Null),
            "receiverThreadIds": receiver_thread_ids,
            "agentsStates": agents_states,
            "prompt": item.get("prompt").cloned().unwrap_or(Value::Null),
            "model": item.get("model").cloned().unwrap_or(Value::Null),
            "reasoningEffort": item.get("reasoningEffort").cloned().unwrap_or(Value::Null),
        },
    });
    if let Some(detail) = detail {
        event
            .as_object_mut()
            .expect("tool_update object")
            .insert("detail".into(), json!(detail));
    }
    event
}

fn subagent_activity_update(item: &Value) -> Value {
    let thread_id = item
        .get("agentThreadId")
        .or_else(|| item.get("agent_thread_id"))
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let activity_kind = item
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("started");
    let normalized_kind: String = activity_kind
        .chars()
        .filter(|ch| !ch.is_whitespace() && *ch != '_' && *ch != '-')
        .flat_map(char::to_lowercase)
        .collect();
    let (tool_status, agent_status) = match normalized_kind.as_str() {
        "completed" | "complete" | "done" | "finished" | "succeeded" | "success" => {
            ("completed", "completed")
        }
        "failed" | "failure" | "errored" | "error" | "aborted" => ("failed", "failed"),
        // An interruption is terminal for the tool event, while retaining its
        // more precise agent state for the activity renderer.
        "interrupted" | "cancelled" | "canceled" => ("completed", "interrupted"),
        _ => ("inProgress", "running"),
    };
    json!({
        "kind": "tool_update",
        "id": item.get("id").cloned().unwrap_or_else(|| json!(format!("subagent:{thread_id}:{activity_kind}"))),
        "name": "agent:activity",
        "output": "",
        "status": tool_status,
        "source": "codex",
        "agentActivity": {
            "tool": "activity",
            "receiverThreadIds": [thread_id],
            "agentsStates": {
                (thread_id): { "status": agent_status, "message": Value::Null }
            },
            "agentThreadId": thread_id,
            "agentPath": item.get("agentPath").or_else(|| item.get("agent_path")).cloned().unwrap_or(Value::Null),
            "activityKind": activity_kind,
        },
    })
}

fn file_change_update(item: &Value, status: &str) -> Value {
    let changes = item.get("changes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let path = |change: &Value| change.get("path").and_then(Value::as_str).map(str::to_string);
    let names: Vec<String> = changes
        .iter()
        .filter_map(path)
        .map(|path| path.rsplit('/').next().unwrap_or_default().to_string())
        .take(3)
        .collect();
    let mut diff = ToolOutput::default();
    for (rank, change) in changes.iter().enumerate() {
        let title = path(change).unwrap_or_else(|| "file".into());
        diff.push(&format!("{}# {title}\n", if rank == 0 { "" } else { "\n\n" }));
        diff.push(change.get("diff").and_then(Value::as_str).unwrap_or(""));
    }
    // La sortie est le diff : l'entrée dit seulement quoi et où.
    let summary: Vec<Value> = changes
        .iter()
        .map(|change| json!({"path": change.get("path"), "kind": change.get("kind")}))
        .collect();
    let mut event = json!({
        "kind": "tool_update",
        "id": item.get("id"),
        "name": "apply_patch",
        "status": status,
        "detail": if names.is_empty() { "Files changed".to_string() } else { names.join(", ") },
        "input": bounded_input(&json!({ "changes": summary })),
        "source": "codex",
    });
    diff.put(&mut event);
    event
}

fn mcp_update(item: &Value) -> Value {
    let part = |key: &str| item.get(key).and_then(Value::as_str);
    let name = match (part("server"), part("tool")) {
        (Some(server), Some(tool)) => format!("{server}/{tool}"),
        (server, tool) => tool.or(server).unwrap_or("mcp").to_string(),
    };
    // Le protocole envoie `error` et `result` à `null` tant qu'ils ne disent
    // rien.
    let told = |key: &str| item.get(key).filter(|value| !value.is_null());
    let output = if let Some(error) = told("error") {
        readable(error.get("message").unwrap_or(error))
    } else if let Some(result) = told("result") {
        let text = readable(result.get("content").unwrap_or(result));
        match result.get("structuredContent") {
            Some(data) if text.is_empty() && !data.is_null() => data.to_string(),
            _ => text,
        }
    } else {
        String::new()
    };
    let mut event = json!({
        "kind": "tool_update",
        "id": item.get("id"),
        "name": name,
        "status": item.get("status").cloned().unwrap_or(json!("completed")),
        "detail": name,
        "input": bounded_input(item.get("arguments").unwrap_or(&Value::Null)),
        "source": "mcp",
    });
    put_duration(&mut event, item);
    ToolOutput::from(output.as_str()).put(&mut event);
    event
}

/// Full access grants authorization only; user data and external authentication
/// still require the interactive relay. An empty form is MCP consent.
pub fn automatic_approval_response(
    method: &str,
    full_access: bool,
    params: &Value,
) -> Option<Value> {
    if !full_access {
        return None;
    }
    match method {
        "execCommandApproval"
        | "applyPatchApproval"
        | "item/commandExecution/requestApproval"
        | "item/fileChange/requestApproval"
        | "item/permissions/requestApproval" => Some(build_approval_response_with_scope(
            method, true, params, "once",
        )),
        "mcpServer/elicitation/request" => {
            if params.get("url").is_some_and(|v| !v.is_null())
                || params
                    .get("mode")
                    .and_then(Value::as_str)
                    .is_some_and(|m| m != "form" && m != "openai/form" && m != "openaiForm")
            {
                return None;
            }
            let schema = params.get("requestedSchema");
            let consent = schema.is_none()
                || schema.is_some_and(|s| {
                    s.get("type").and_then(Value::as_str) == Some("object")
                        && s.get("properties")
                            .and_then(Value::as_object)
                            .is_some_and(|p| p.is_empty())
                        && s.get("required")
                            .is_none_or(|v| v.as_array().is_some_and(|a| a.is_empty()))
                        && s.as_object().is_some_and(|o| {
                            o.keys().all(|k| {
                                matches!(
                                    k.as_str(),
                                    "$schema"
                                        | "type"
                                        | "properties"
                                        | "required"
                                        | "title"
                                        | "description"
                                        | "additionalProperties"
                                )
                            })
                        })
                });
            consent.then(|| json!({"action":"accept","content":{},"_meta":null}))
        }
        _ => None,
    }
}

pub fn build_approval_response_with_scope(
    method: &str,
    full_access: bool,
    params: &Value,
    scope: &str,
) -> Value {
    let accept = full_access;
    match method {
        "execCommandApproval" | "applyPatchApproval" => json!({
            "decision": if accept {
                if scope == "session" { "approved_for_session" } else { "approved" }
            } else { "denied" }
        }),
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => json!({
            "decision": if accept {
                if scope == "session" { "acceptForSession" } else { "accept" }
            } else { "decline" }
        }),
        "item/permissions/requestApproval" => {
            if accept {
                json!({
                    "permissions": params.get("permissions").cloned().unwrap_or_else(|| json!({})),
                    "scope": if scope == "session" { "session" } else { "turn" },
                    "strictAutoReview": false,
                })
            } else {
                json!({"permissions": {}, "scope": "turn", "strictAutoReview": true})
            }
        }
        "item/tool/requestUserInput" => json!({"answers": {}}),
        "mcpServer/elicitation/request" => json!({"action":"decline","content":null,"_meta":null}),
        _ => json!({"success": false, "error": "unsupported"}),
    }
}

pub fn build_approval_response(method: &str, full_access: bool) -> Value {
    build_approval_response_with_scope(method, full_access, &json!({}), "once")
}

/// Réponse native Codex construite depuis le contrat public Atelier.
pub fn answer_from_interaction(method: &str, params: &Value, response: Option<&Value>) -> Value {
    let response = response.unwrap_or(&Value::Null);
    match method {
        "execCommandApproval"
        | "applyPatchApproval"
        | "item/commandExecution/requestApproval"
        | "item/fileChange/requestApproval"
        | "item/permissions/requestApproval" => build_approval_response_with_scope(
            method,
            response.get("allow").and_then(Value::as_bool) == Some(true),
            params,
            response
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or("once"),
        ),
        "item/tool/requestUserInput" => json!({
            "answers": response.get("answers").cloned().unwrap_or_else(|| json!({}))
        }),
        "mcpServer/elicitation/request" => {
            let allowed = response["optionId"] == ALLOW_ONCE || response["allow"] == true;
            if response["action"] == "accept" || (allowed && mcp_call(method, params).is_some()) {
                json!({"action":"accept","content":response.get("content").cloned().unwrap_or_else(|| json!({})),"_meta":null})
            } else {
                json!({"action":"decline","content":null,"_meta":null})
            }
        }
        _ => json!({"success": false, "error": "unsupported"}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tool_output::OUTPUT_MAX;

    #[test]
    fn automatic_authorization_preserves_interactive_data_requests() {
        for method in [
            "execCommandApproval",
            "applyPatchApproval",
            "item/commandExecution/requestApproval",
            "item/fileChange/requestApproval",
            "item/permissions/requestApproval",
        ] {
            assert!(automatic_approval_response(method, true, &json!({})).is_some());
            assert!(automatic_approval_response(method, false, &json!({})).is_none());
        }
        let permissions =
            json!({"permissions":{"network":{"enabled":true},"fileSystem":{"write":["/tmp"]}}});
        assert_eq!(
            automatic_approval_response("item/permissions/requestApproval", true, &permissions)
                .unwrap()["permissions"],
            permissions["permissions"]
        );
        let m = "mcpServer/elicitation/request";
        for params in [
            json!({}),
            json!({"mode":"form","requestedSchema":{"type":"object","properties":{}}}),
            json!({"mode":"openai/form","requestedSchema":{"type":"object","properties":{}}}),
            json!({"mode":"openaiForm","requestedSchema":{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{}}}),
        ] {
            assert_eq!(
                automatic_approval_response(m, true, &params).unwrap()["action"],
                "accept"
            );
            assert!(automatic_approval_response(m, false, &params).is_none());
        }
        for params in [
            json!({"mode":"url","url":"https://example.com"}),
            json!({"mode":"openai/form","requestedSchema":{"type":"object","properties":{"key":{"type":"string"}}}}),
            json!({"mode":"form","requestedSchema":{"type":"object","properties":{"key":{"type":"string"}}}}),
            json!({"requestedSchema":{"type":"object","properties":{},"required":["key"]}}),
        ] {
            assert!(automatic_approval_response(m, true, &params).is_none());
        }
        assert!(
            automatic_approval_response("item/tool/requestUserInput", true, &json!({})).is_none()
        );
    }

    #[test]
    fn turn_started_and_text() {
        let mut st = TurnMapState::default();
        let e = map_turn_notification("turn/started", &json!({"turn":{"id":"t1"}}), &mut st);
        assert_eq!(e[0]["kind"], "started");
        assert_eq!(e[0]["nativeTurnId"], "t1");

        let e1 = map_turn_notification("item/agentMessage/delta", &json!({"delta":"Hel"}), &mut st);
        let e2 = map_turn_notification("item/agentMessage/delta", &json!({"delta":"lo"}), &mut st);
        assert_eq!(e1[0], json!({"kind":"delta","text":"Hel"}));
        assert_eq!(e2[0], json!({"kind":"delta","text":"lo"}));
        assert!(map_turn_notification("item/agentMessage/delta", &json!({"delta":""}), &mut st).is_empty());

        let e3 = map_turn_notification(
            "item/completed",
            &json!({"item":{"type":"agentMessage","text":"Hello"}}),
            &mut st,
        );
        assert_eq!(e3[0]["kind"], "text");

        let e4 = map_turn_notification(
            "turn/completed",
            &json!({"turn":{"status":"completed"}}),
            &mut st,
        );
        assert_eq!(e4[0]["kind"], "done");
        assert_eq!(e4[0]["ok"], true);
    }

    #[test]
    fn agent_message_stream_payload_is_linear() {
        let mut state = TurnMapState::default();
        let mut text = String::new();
        let mut bytes = 0;
        for _ in 0..10_000 {
            let events = map_turn_notification(
                "item/agentMessage/delta", &json!({"delta":"abcdefghij"}), &mut state,
            );
            assert_eq!(events[0]["kind"], "delta");
            text.push_str(events[0]["text"].as_str().unwrap());
            bytes += serde_json::to_vec(&events[0]).unwrap().len();
        }
        assert_eq!(text, "abcdefghij".repeat(10_000));
        assert!(bytes < 500_000, "serialized {bytes} bytes for 100 kB of text");
    }

    /// Codex dit son erreur, puis finit le tour avec la même.
    #[test]
    fn une_erreur_ne_se_dit_qu_une_fois() {
        let ligne = |texte: &str| json!({"kind": "tool", "name": "__notice", "detail": texte, "tone": "warning"});
        let echec = |raison: &str| json!({"kind": "done", "ok": false, "result": raison});
        for (fin, dit) in [
            (json!({"status": "failed", "error": {"message": "Quota atteint."}}), vec![echec("Quota atteint.")]),
            (json!({"status": "failed"}), vec![echec("Quota atteint.")]),
            (json!({"status": "failed", "error": {"message": "Codex s'est arrêté."}}), vec![ligne("Quota atteint."), echec("Codex s'est arrêté.")]),
            (json!({"status": "interrupted"}), vec![ligne("Quota atteint."), echec("tour interrompu")]),
            (json!({"status": "completed"}), vec![ligne("Quota atteint."), json!({"kind": "done", "ok": true, "result": ""})]),
        ] {
            let mut st = TurnMapState::default();
            let erreur = json!({"error": {"message": "Quota atteint.", "codexErrorInfo": "usageLimitExceeded"}, "willRetry": false});
            assert_eq!(map_turn_notification("error", &erreur, &mut st), Vec::<Value>::new());
            assert_eq!(map_turn_notification("turn/completed", &json!({"turn": fin}), &mut st), dit);
        }
        // Deux erreurs différentes : aucune ne se perd, et le tour suivant n'en hérite pas.
        let mut st = TurnMapState::default();
        let erreur = |texte: &str| json!({"error": {"message": texte}, "willRetry": false});
        map_turn_notification("error", &erreur("Compaction ratée."), &mut st);
        assert_eq!(map_turn_notification("error", &erreur("Quota atteint."), &mut st), vec![ligne("Compaction ratée.")]);
        map_turn_notification("turn/started", &json!({"turn": {"id": "u"}}), &mut st);
        assert_eq!(map_turn_notification("turn/completed", &json!({"turn": {"status": "completed"}}), &mut st).len(), 1);
    }

    fn reconnexion(cause: Value, message: &str) -> Value {
        json!({"error": {"message": message, "codexErrorInfo": cause, "additionalDetails": null}, "willRetry": true, "threadId": "t", "turnId": "u"})
    }

    #[test]
    fn un_nouvel_essai_dit_sa_cause_et_son_rang() {
        for (cause, message, note) in [
            (json!({"responseStreamDisconnected": {"httpStatusCode": null}}), "Reconnecting... 2/5", "Connexion au modèle coupée, nouvel essai 2/5"),
            (json!({"responseStreamConnectionFailed": {"httpStatusCode": null}}), "Reconnecting... 1/5", "Modèle injoignable, nouvel essai 1/5"),
            (json!({"httpConnectionFailed": {"httpStatusCode": 503}}), "Reconnecting... 1/5", "Modèle surchargé, nouvel essai 1/5"),
            (json!("serverOverloaded"), "Reconnecting... 3/5", "Modèle surchargé, nouvel essai 3/5"),
            (json!("rateLimitExceeded"), "Reconnecting... 1/5", "Limite de débit atteinte, nouvel essai 1/5"),
            (json!("internalServerError"), "Nouvelle tentative", "Erreur du modèle, nouvel essai"),
            (Value::Null, "", "Erreur du modèle, nouvel essai"),
        ] {
            let events = map_turn_notification("error", &reconnexion(cause, message), &mut TurnMapState::default());
            assert_eq!(events, vec![json!({"kind": "heartbeat", "note": note})]);
        }
    }

    /// Le flux casse au milieu d'une phrase : Codex la récrit depuis le début
    /// dans un autre message. Sans rien annoncer, la première fois.
    #[test]
    fn une_reponse_recommencee_remplace_ce_qui_en_restait() {
        for annonce in [true, false] {
            let mut st = TurnMapState::default();
            let mut dire = |method: &str, params: Value| map_turn_notification(method, &params, &mut st);
            dire("item/reasoning/summaryTextDelta", json!({"itemId": "r1", "delta": "Je lis", "summaryIndex": 0}));
            if annonce {
                assert_eq!(dire("error", reconnexion(Value::Null, "")).len(), 1);
            }
            assert_eq!(dire("item/reasoning/summaryTextDelta", json!({"itemId": "r2", "delta": "Je", "summaryIndex": 0}))[0], json!({"kind": "thinking_set", "text": "Je"}));
            assert_eq!(dire("item/reasoning/summaryTextDelta", json!({"itemId": "r2", "delta": " relis", "summaryIndex": 0}))[0], json!({"kind": "thinking_delta", "text": " relis"}));
            dire("item/completed", json!({"item": {"type": "reasoning", "id": "r2", "summary": ["Je relis"], "content": []}}));
            assert_eq!(dire("item/agentMessage/delta", json!({"itemId": "m1", "delta": "Le gla"})), vec![json!({"kind": "delta", "text": "Le gla"})]);
            if annonce {
                dire("error", reconnexion(Value::Null, ""));
            }
            // Une pensée finie ne se remplace pas.
            assert_eq!(dire("item/reasoning/summaryTextDelta", json!({"itemId": "r3", "delta": "Encore", "summaryIndex": 0}))[0]["kind"], "thinking_delta");
            assert_eq!(dire("item/agentMessage/delta", json!({"itemId": "m2", "delta": "Le"})), vec![json!({"kind": "stream_set", "text": "Le"})]);
            assert_eq!(dire("item/agentMessage/delta", json!({"itemId": "m2", "delta": " glacier"})), vec![json!({"kind": "delta", "text": " glacier"})]);
            assert_eq!(dire("item/completed", json!({"item": {"type": "agentMessage", "id": "m2", "text": "Le glacier"}})), vec![json!({"kind": "text", "text": "Le glacier"})]);
            // Le message suivant, lui, s'ajoute.
            assert_eq!(dire("item/agentMessage/delta", json!({"itemId": "m3", "delta": "Fin"})), vec![json!({"kind": "delta", "text": "Fin"})]);
        }
    }

    /// Le plan garde le même identifiant d'un essai à l'autre.
    #[test]
    fn un_plan_recommence_remplace_ce_qui_en_restait() {
        for annonce in [true, false] {
            let mut st = TurnMapState::default();
            let mut dire = |method: &str, params: Value| map_turn_notification(method, &params, &mut st);
            let plan = |texte: &str| json!({"item": {"type": "plan", "id": "u-plan", "text": texte}});
            dire("item/started", plan(""));
            assert_eq!(dire("item/plan/delta", json!({"itemId": "u-plan", "delta": "# Bi"})), vec![json!({"kind": "delta", "text": "# Bi"})]);
            if annonce {
                dire("error", reconnexion(Value::Null, ""));
            }
            dire("item/started", plan(""));
            assert_eq!(dire("item/plan/delta", json!({"itemId": "u-plan", "delta": "# B"})), vec![json!({"kind": "stream_set", "text": "# B"})]);
            assert_eq!(dire("item/completed", plan("# Bilan")), vec![json!({"kind": "text", "text": "# Bilan", "plan": true})]);
            // Fini, puis recommencé avec la réponse qui le portait : le dernier compte.
            dire("item/started", plan(""));
            assert_eq!(dire("item/completed", plan("# Bilan revu")), vec![json!({"kind": "text", "text": "# Bilan revu", "plan": true})]);
        }
    }

    #[test]
    fn image_view_is_a_structured_completed_activity() {
        let mut st = TurnMapState::default();
        let events = map_turn_notification(
            "item/started",
            &json!({"item":{"id":"img-1","type":"imageView","path":"/tmp/figure.png"}}),
            &mut st,
        );
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["kind"], "tool_update");
        assert_eq!(events[0]["name"], "view_image");
        assert_eq!(events[0]["status"], "completed");
        assert_eq!(events[0]["input"]["paths"][0], "/tmp/figure.png");
    }

    #[test]
    fn collab_agent_call_keeps_codex_agent_state() {
        let mut st = TurnMapState::default();
        let events = map_turn_notification(
            "item/updated",
            &json!({"item":{
                "id":"agent-call-1",
                "type":"collabAgentToolCall",
                "tool":"spawnAgent",
                "status":"inProgress",
                "senderThreadId":"parent-1",
                "receiverThreadIds":["child-1"],
                "prompt":"Audit the UI",
                "model":"gpt-5.6-codex",
                "reasoningEffort":"high",
                "agentsStates":{"child-1":{"status":"running","message":null}}
            }}),
            &mut st,
        );
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["kind"], "tool_update");
        assert_eq!(events[0]["name"], "agent:spawnAgent");
        assert_eq!(
            events[0]["agentActivity"]["receiverThreadIds"][0],
            "child-1"
        );
        assert_eq!(
            events[0]["agentActivity"]["agentsStates"]["child-1"]["status"],
            "running"
        );
        assert_eq!(events[0]["agentActivity"]["reasoningEffort"], "high");
    }

    #[test]
    fn subagent_activity_keeps_display_path() {
        let mut st = TurnMapState::default();
        let events = map_turn_notification(
            "item/started",
            &json!({"item":{
                "id":"activity-1",
                "type":"subAgentActivity",
                "kind":"started",
                "agentThreadId":"child-1",
                "agentPath":"/root/remote_sensing"
            }}),
            &mut st,
        );
        assert_eq!(events[0]["name"], "agent:activity");
        assert_eq!(
            events[0]["agentActivity"]["agentPath"],
            "/root/remote_sensing"
        );
        assert_eq!(
            events[0]["agentActivity"]["agentsStates"]["child-1"]["status"],
            "running"
        );
    }

    #[test]
    fn subagent_activity_maps_terminal_kinds_and_snake_case_ids() {
        for (kind, tool_status, agent_status) in [
            ("completed", "completed", "completed"),
            ("done", "completed", "completed"),
            ("finished", "completed", "completed"),
            ("failed", "failed", "failed"),
        ] {
            let mut st = TurnMapState::default();
            let events = map_turn_notification(
                "item/completed",
                &json!({"item": {
                    "id": format!("activity-{kind}"),
                    "type": "subAgentActivity",
                    "kind": kind,
                    "agent_thread_id": "child-terminal",
                    "agent_path": "/root/test_alpha"
                }}),
                &mut st,
            );
            assert_eq!(events.len(), 1, "kind={kind}");
            assert_eq!(events[0]["status"], tool_status, "kind={kind}");
            assert_eq!(
                events[0]["agentActivity"]["agentsStates"]["child-terminal"]["status"],
                agent_status,
                "kind={kind}"
            );
            assert_eq!(events[0]["agentActivity"]["agentPath"], "/root/test_alpha");
        }
    }

    #[test]
    fn web_search_has_a_stable_running_and_completed_lifecycle() {
        let mut st = TurnMapState::default();
        let item = json!({"item":{
            "id":"web-1", "type":"webSearch", "query":"Nature figure guidelines",
            "action":{"type":"search","query":"Nature figure guidelines"}
        }});
        let started = map_turn_notification("item/started", &item, &mut st);
        let completed = map_turn_notification("item/completed", &item, &mut st);
        assert_eq!(started[0]["id"], "web-1");
        assert_eq!(started[0]["name"], "web_search");
        assert_eq!(started[0]["status"], "inProgress");
        assert_eq!(completed[0]["id"], "web-1");
        assert_eq!(completed[0]["status"], "completed");
    }

    #[test]
    fn command_output_delta_keeps_native_command_actions() {
        let mut st = TurnMapState::default();
        map_turn_notification(
            "item/started",
            &json!({"item":{
                "id":"cmd-1", "type":"commandExecution", "command":"pwd && sed -n '1,20p' src/App.tsx",
                "cwd":"/repo", "status":"inProgress", "commandActions":[
                    {"type":"unknown","command":"pwd"},
                    {"type":"read","command":"sed -n '1,20p' src/App.tsx","name":"App.tsx","path":"/repo/src/App.tsx"}
                ]
            }}),
            &mut st,
        );
        let delta = map_turn_notification(
            "item/commandExecution/outputDelta",
            &json!({"itemId":"cmd-1","delta":"first line\n"}),
            &mut st,
        );
        assert_eq!(delta[0]["detail"], "pwd && sed -n '1,20p' src/App.tsx");
        assert_eq!(delta[0]["input"]["commandActions"][1]["type"], "read");
        assert_eq!(delta[0]["output"], "first line\n");
    }

    #[test]
    fn command_output_delta_keeps_the_latest_output_past_the_cap() {
        let mut st = TurnMapState::default();
        map_turn_notification(
            "item/started",
            &json!({"item":{"id":"cmd-2","type":"commandExecution","command":"cargo test","status":"inProgress"}}),
            &mut st,
        );
        let filler = "é".repeat(OUTPUT_MAX / 2 + 10);
        map_turn_notification(
            "item/commandExecution/outputDelta",
            &json!({"itemId":"cmd-2","delta":filler}),
            &mut st,
        );
        let last = map_turn_notification(
            "item/commandExecution/outputDelta",
            &json!({"itemId":"cmd-2","delta":"\ntest noyau::redemarre ... ok\n"}),
            &mut st,
        );
        let output = last[0]["output"].as_str().unwrap();
        assert!(output.len() <= OUTPUT_MAX);
        assert!(output.ends_with("test noyau::redemarre ... ok\n"));
    }

    fn commande(st: &mut TurnMapState, id: &str) {
        map_turn_notification(
            "item/started",
            &json!({"item":{"id":id,"type":"commandExecution","command":"cargo test","cwd":"/p","status":"inProgress",
                "aggregatedOutput":null,"exitCode":null,"durationMs":null}}),
            st,
        );
    }

    fn morceau(st: &mut TurnMapState, id: &str, delta: &str) -> Vec<Value> {
        map_turn_notification(
            "item/commandExecution/outputDelta",
            &json!({"itemId":id,"delta":delta}),
            st,
        )
    }

    /// `aggregatedOutput` peut être nul à la fin : ce que la commande a écrit
    /// sous les yeux du lecteur ne disparaît pas pour autant.
    #[test]
    fn la_fin_d_une_commande_n_efface_pas_ce_qu_elle_a_ecrit() {
        for agregat in [json!(null), json!(""), json!("tout\nau propre\n")] {
            let mut st = TurnMapState::default();
            commande(&mut st, "c1");
            morceau(&mut st, "c1", "ligne 1\n");
            morceau(&mut st, "c1", "ligne 2\n");
            let fin = map_turn_notification(
                "item/completed",
                &json!({"item":{"id":"c1","type":"commandExecution","command":"cargo test","cwd":"/p","status":"failed",
                    "aggregatedOutput":agregat,"exitCode":101,"durationMs":4200}}),
                &mut st,
            );
            let attendu = agregat.as_str().filter(|s| !s.is_empty()).unwrap_or("ligne 1\nligne 2\n");
            assert_eq!(fin[0]["output"], attendu);
            assert_eq!((&fin[0]["exitCode"], &fin[0]["durationMs"]), (&json!(101), &json!(4200)));

            // Un morceau en retard ne rouvre pas une commande finie.
            assert!(morceau(&mut st, "c1", "trop tard\n").is_empty());
        }
    }

    #[test]
    fn une_commande_bavarde_garde_son_debut_et_sa_fin() {
        let sortie: String = (1..=20_000).map(|n| format!("essai {n} ... ok\n")).collect();
        let verifie = |ev: &Value| {
            let output = ev["output"].as_str().unwrap();
            assert!(output.len() <= OUTPUT_MAX, "{}", output.len());
            assert!(output.starts_with("essai 1 ... ok\n"));
            assert!(output.ends_with("essai 20000 ... ok\n"));
            assert_eq!(ev["truncated"], true);
            assert_eq!(ev["outputLength"], sortie.len());
            assert_eq!(ev["outputLines"], 20_000);
        };
        let mut st = TurnMapState::default();
        commande(&mut st, "c1");
        let mut dernier = Vec::new();
        for paquet in sortie.as_bytes().chunks(9_000) {
            dernier = morceau(&mut st, "c1", std::str::from_utf8(paquet).unwrap());
        }
        verifie(&dernier[0]);
        let fin = map_turn_notification(
            "item/completed",
            &json!({"item":{"id":"c1","type":"commandExecution","command":"cargo test","status":"completed",
                "aggregatedOutput":sortie,"exitCode":0}}),
            &mut st,
        );
        verifie(&fin[0]);
    }

    /// Le diff d'un fichier de données se compte en mégaoctets : la ligne
    /// d'outil le résume, et ne le porte pas deux fois.
    #[test]
    fn un_changement_enorme_reste_leger_et_nomme_ses_fichiers() {
        let diff: String = (0..40_000).map(|n| format!("+{n},0.5,0.25\n")).collect();
        let mut st = TurnMapState::default();
        let evs = map_turn_notification(
            "item/completed",
            &json!({"item":{"id":"p1","type":"fileChange","status":"completed","changes":[
                {"path":"/p/donnees.csv","kind":{"type":"add"},"diff":diff},
                {"path":"/p/lisez.md","kind":{"type":"update","move_path":null},"diff":"@@ -1 +1 @@\n-a\n+b\n"},
                {"path":"/p/idee.md","kind":{"type":"update","move_path":"/p/plan.md"},"diff":"@@ -1 +1 @@\n-a\n+b\n\n\nMoved to: /p/plan.md"},
            ]}}),
            &mut st,
        );
        let outil = &evs[0];
        assert!(outil.to_string().len() < 80_000, "{}", outil.to_string().len());
        assert_eq!(outil["detail"], "donnees.csv, lisez.md, idee.md");
        assert_eq!(outil["truncated"], true);
        let output = outil["output"].as_str().unwrap();
        assert!(output.starts_with("# /p/donnees.csv\n+0,0.5,0.25\n"));
        assert!(output.contains("# /p/lisez.md\n@@ -1 +1 @@\n-a\n+b\n"));
        assert_eq!(outil["input"]["changes"][0]["path"], "/p/donnees.csv");
        assert_eq!(outil["input"]["changes"][1]["kind"]["type"], "update");
        assert!(outil["input"]["changes"][1].get("diff").is_none(), "le diff est déjà la sortie");
        assert_eq!(evs[1]["files"], json!(["/p/donnees.csv", "/p/lisez.md", "/p/plan.md"]));
        assert_eq!(evs[1]["snippets"], json!({
            "/p/donnees.csv": {"change": "add"},
            "/p/lisez.md": {"unified": "@@ -1 +1 @@\n-a\n+b\n"},
            "/p/plan.md": {"unified": "@@ -1 +1 @@\n-a\n+b\n", "from": "/p/idee.md"},
        }));
    }

    /// Le protocole envoie toujours `error` et `result`, à `null` tant qu'ils
    /// ne disent rien : un appel réussi affichait « null ».
    #[test]
    fn un_outil_mcp_montre_son_texte_et_jamais_null() {
        let appel = |status: &str, result: Value, error: Value| {
            let mut st = TurnMapState::default();
            let methode = if status == "inProgress" { "item/started" } else { "item/completed" };
            let mut evs = map_turn_notification(
                methode,
                &json!({"item":{"id":"m1","type":"mcpToolCall","server":"scholar","tool":"search_papers","status":status,
                    "arguments":{"query":"albedo"},"result":result,"error":error,"durationMs":if status == "inProgress" { json!(null) } else { json!(830) }}}),
                &mut st,
            );
            evs.remove(0)
        };
        let debut = appel("inProgress", json!(null), json!(null));
        assert_eq!((&debut["output"], &debut["durationMs"]), (&json!(""), &Value::Null));

        let fin = appel(
            "completed",
            json!({"content":[{"type":"text","text":"3 articles"},{"type":"text","text":"1. Albédo"}],"structuredContent":null,"_meta":null}),
            json!(null),
        );
        assert_eq!(fin["output"], "3 articles\n1. Albédo");
        assert_eq!(fin["durationMs"], 830);

        let structure = appel("completed", json!({"content":[],"structuredContent":{"n":3},"_meta":null}), json!(null));
        assert_eq!(structure["output"], "{\"n\":3}");

        let rate = appel("failed", json!(null), json!({"message":"serveur injoignable"}));
        assert_eq!((&rate["status"], &rate["output"]), (&json!("failed"), &json!("serveur injoignable")));
    }

    #[test]
    fn un_outil_mcp_dit_ou_il_en_est() {
        let mut st = TurnMapState::default();
        let item = |status: &str| json!({"id":"m1","type":"mcpToolCall","server":"atelier","tool":"ajuste","status":status,
            "arguments":{"modele":"A"},"result":null,"error":null,"durationMs":null});
        map_turn_notification("item/started", &json!({"item": item("inProgress")}), &mut st);
        let avance = |st: &mut TurnMapState, message: &str| {
            map_turn_notification("item/mcpToolCall/progress", &json!({"itemId":"m1","message":message}), st)
        };
        let evs = avance(&mut st, "chaîne 2 sur 4");
        assert_eq!(evs.len(), 1);
        assert_eq!((&evs[0]["name"], &evs[0]["status"]), (&json!("atelier/ajuste"), &json!("inProgress")));
        assert_eq!((&evs[0]["input"]["modele"], &evs[0]["output"]), (&json!("A"), &json!("chaîne 2 sur 4")));

        // Le résultat remplace l'avancement ; un avancement en retard se tait.
        let mut fini = item("completed");
        fini["result"] = json!({"content":[{"type":"text","text":"ajusté"}]});
        let evs = map_turn_notification("item/completed", &json!({"item": fini}), &mut st);
        assert_eq!(evs[0]["output"], "ajusté");
        assert!(avance(&mut st, "chaîne 4 sur 4").is_empty());
    }

    #[test]
    fn un_outil_dynamique_montre_son_texte_sans_le_base64_de_ses_images() {
        let mut st = TurnMapState::default();
        let evs = map_turn_notification(
            "item/completed",
            &json!({"item":{"id":"d1","type":"dynamicToolCall","namespace":"visualize","tool":"chart","arguments":{"titre":"Tendance"},
                "status":"completed","success":true,"durationMs":1200,"contentItems":[
                    {"type":"inputText","text":"tracé"},
                    {"type":"inputImage","imageUrl":format!("data:image/png;base64,{}", "iVBORw0KGgo".repeat(20_000))},
                ]}}),
            &mut st,
        );
        assert_eq!(evs[0]["output"], "tracé\n[image jointe : image/png]");
        assert_eq!(evs[0]["durationMs"], 1200);
        assert!(evs[0].get("truncated").is_none());
    }

    #[test]
    fn dynamic_tools_and_image_generation_are_visible_activities() {
        let mut st = TurnMapState::default();
        let dynamic = map_turn_notification(
            "item/started",
            &json!({"item":{
                "id":"dynamic-1", "type":"dynamicToolCall", "namespace":"visualize",
                "tool":"create_chart", "arguments":{"title":"Trend"}, "status":"inProgress"
            }}),
            &mut st,
        );
        assert_eq!(dynamic[0]["name"], "visualize/create_chart");
        assert_eq!(dynamic[0]["status"], "inProgress");

        let image = map_turn_notification(
            "item/completed",
            &json!({"item":{
                "id":"image-1", "type":"imageGeneration", "status":"completed",
                "revisedPrompt":"Scientific map", "savedPath":"/tmp/map.png", "result":""
            }}),
            &mut st,
        );
        assert_eq!(image[0]["name"], "image_generation");
        assert_eq!(image[0]["status"], "completed");
        assert_eq!(image[0]["output"], "/tmp/map.png");
        assert_eq!(image[0]["input"]["path"], "/tmp/map.png");
        assert_eq!(image[0]["input"]["paths"], json!(["/tmp/map.png"]));
    }

    #[test]
    fn image_generation_without_artifact_is_an_explicit_durable_failure() {
        let mut st = TurnMapState::default();
        let events = map_turn_notification(
            "item/completed",
            &json!({"item":{
                "id":"image-missing", "type":"imageGeneration", "status":"completed",
                "revisedPrompt":"Scientific map"
            }}),
            &mut st,
        );
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["status"], "failed");
        assert_eq!(events[0]["input"]["paths"], Value::Null);
        assert_eq!(events[0]["input"]["error"], events[0]["output"]);
        assert!(events[0]["output"].as_str().unwrap().contains("introuvable"));
        assert!(events[0]["detail"].as_str().unwrap().contains("Scientific map"));
    }

    #[test]
    fn image_generation_accepts_only_absolute_paths_and_preserves_native_failure() {
        let mut st = TurnMapState::default();
        let non_local = map_turn_notification(
            "item/completed",
            &json!({"item":{
                "id":"image-url", "type":"imageGeneration", "status":"completed",
                "savedPath":"file:///tmp/map.png", "result":"blob:image-1"
            }}),
            &mut st,
        );
        assert_eq!(non_local[0]["status"], "failed");
        assert!(non_local[0]["output"].as_str().unwrap().contains("introuvable"));
        assert_eq!(non_local[0]["input"]["paths"], Value::Null);

        let native_failure = map_turn_notification(
            "item/completed",
            &json!({"item":{
                "id":"image-limit", "type":"imageGeneration", "status":"failed",
                "failure":{"type":"usageLimitExceeded","limitId":"codex-image"}
            }}),
            &mut st,
        );
        assert_eq!(native_failure[0]["status"], "failed");
        assert!(native_failure[0]["output"].as_str().unwrap().contains("usageLimitExceeded"));
        assert!(native_failure[0]["output"].as_str().unwrap().contains("codex-image"));
        assert!(!native_failure[0]["output"].as_str().unwrap().contains("introuvable"));
        assert_eq!(native_failure[0]["input"]["error"], native_failure[0]["output"]);
    }

    #[test]
    fn approval_full_access() {
        assert_eq!(
            build_approval_response("item/commandExecution/requestApproval", true)["decision"],
            "accept"
        );
        assert_eq!(
            build_approval_response("item/commandExecution/requestApproval", false)["decision"],
            "decline"
        );
        assert_eq!(
            answer_from_interaction(
                "item/commandExecution/requestApproval",
                &json!({}),
                Some(&json!({"allow":true,"scope":"session"})),
            )["decision"],
            "acceptForSession",
        );
        assert_eq!(
            answer_from_interaction(
                "item/tool/requestUserInput",
                &json!({}),
                Some(&json!({"answers":{"q1":"Thierry"}})),
            )["answers"]["q1"],
            "Thierry",
        );
    }

    #[test]
    fn un_outil_mcp_s_accorde_par_la_carte_ou_par_l_iphone() {
        let outil = json!({"serverName": "atelier-sessions", "_meta": {
            "codex_approval_kind": "mcp_tool_call", "tool_name": "atelier_docx", "tool_params": {}}});
        let question = json!({"serverName": "zotero", "requestedSchema": {}});
        let dit = |params: &Value, reponse: Value| {
            answer_from_interaction("mcpServer/elicitation/request", params, Some(&reponse))
        };
        for oui in [json!({"optionId": "allow_once"}), json!({"allow": true, "scope": "once"})] {
            // Sans `persist` : Codex n'en retient rien.
            assert_eq!(dit(&outil, oui.clone()), json!({"action": "accept", "content": {}, "_meta": null}));
            assert_eq!(dit(&question, oui)["action"], "decline", "une question attend son formulaire");
        }
        for non in [json!({"optionId": "deny"}), json!({"optionId": "deny_stop", "cancelTurn": true}), json!({"allow": false})] {
            assert_eq!(dit(&outil, non)["action"], "decline");
        }
        assert_eq!(dit(&question, json!({"action": "accept", "content": {"nom": "a"}}))["content"]["nom"], "a");
    }

    /// Résumé de raisonnement STREAMÉ (plan « pensée en direct », 2026-08-26).
    /// Forme réelle relevée sur codex app-server 0.149.0 :
    /// `{threadId, turnId, itemId, delta, summaryIndex}`. Le contrat frontend
    /// veut un INCRÉMENT (harnessEvents accumule `lv.text + ev.text`), jamais
    /// le cumul — sinon la pensée se répète en escalier.
    #[test]
    fn resume_de_raisonnement_streame_en_thinking_delta() {
        let mut st = TurnMapState::default();
        let e = map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_1","summaryIndex":0,"delta":"Je pèse "}),
            &mut st,
        );
        assert_eq!(e[0]["kind"], "thinking_delta");
        assert_eq!(e[0]["text"], "Je pèse ");

        let e2 = map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_1","summaryIndex":0,"delta":"le pour."}),
            &mut st,
        );
        assert_eq!(e2[0]["text"], "le pour.", "incrément, jamais le cumul");
    }

    /// Plusieurs parties de résumé (`summaryIndex` qui avance) : sans séparateur
    /// les paragraphes se collent en un pavé illisible.
    #[test]
    fn changement_de_partie_insere_un_saut_de_paragraphe() {
        let mut st = TurnMapState::default();
        map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_1","summaryIndex":0,"delta":"Premier point."}),
            &mut st,
        );
        let e = map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_1","summaryIndex":1,"delta":"Second point."}),
            &mut st,
        );
        assert_eq!(e[0]["text"], "\n\nSecond point.");
    }

    /// Titres d'étapes (façon Codex desktop, décision Thierry 2026-08-27) :
    /// les résumés de raisonnement GPT structurent leurs étapes en titres
    /// `**gras**`. Chaque titre COMPLET devient une action `__thinking-step`,
    /// que le ticker empile comme une ligne d'étape. Un titre coupé entre deux
    /// deltas n'est émis qu'une fois fermé — jamais de fragment.
    #[test]
    fn titre_gras_coupe_entre_deux_deltas_emis_une_seule_fois() {
        let mut st = TurnMapState::default();
        let e1 = map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_1","summaryIndex":0,"delta":"**Identifie le fourni"}),
            &mut st,
        );
        assert!(
            !e1.iter().any(|e| e["name"] == "__thinking-step"),
            "titre incomplet émis : {e1:?}",
        );
        let e2 = map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_1","summaryIndex":0,"delta":"sseur le plus rapide** Je compare"}),
            &mut st,
        );
        let steps: Vec<_> = e2
            .iter()
            .filter(|e| e["name"] == "__thinking-step")
            .collect();
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0]["kind"], "tool");
        assert_eq!(
            steps[0]["detail"],
            "Identifie le fournisseur le plus rapide"
        );
        // le texte continue d'arriver : pas de ré-émission
        let e3 = map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_1","summaryIndex":0,"delta":" les latences."}),
            &mut st,
        );
        assert!(!e3.iter().any(|e| e["name"] == "__thinking-step"));
    }

    #[test]
    fn chaque_nouveau_titre_devient_une_etape_de_plus() {
        let mut st = TurnMapState::default();
        map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_1","summaryIndex":0,"delta":"**Premier pas** corps "}),
            &mut st,
        );
        let e = map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_1","summaryIndex":1,"delta":"**Second pas** suite"}),
            &mut st,
        );
        let steps: Vec<_> = e
            .iter()
            .filter(|e| e["name"] == "__thinking-step")
            .collect();
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0]["detail"], "Second pas");
    }

    /// Un item de raisonnement TERMINÉ ferme son flux : une étoile `**`
    /// laissée ouverte ne doit jamais s'apparier avec celle de l'item suivant.
    #[test]
    fn item_termine_ferme_le_flux_de_titres() {
        let mut st = TurnMapState::default();
        map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_1","summaryIndex":0,"delta":"corps avec ** orphelin"}),
            &mut st,
        );
        map_turn_notification(
            "item/completed",
            &json!({"item":{"type":"reasoning","summary":["corps"]}}),
            &mut st,
        );
        let e = map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_2","summaryIndex":0,"delta":"** pas un titre"}),
            &mut st,
        );
        assert!(
            !e.iter().any(|e| e["name"] == "__thinking-step"),
            "appariement à travers deux items : {e:?}",
        );
    }

    /// `summaryPartAdded` seul n'écrit rien : c'est le delta qui porte le texte.
    /// Émettre un événement vide ferait clignoter un bloc « Réflexion » sans
    /// contenu (cas GLM Flash, qui envoie l'item sans jamais de résumé).
    #[test]
    fn part_added_seul_n_emet_rien() {
        let mut st = TurnMapState::default();
        let e = map_turn_notification(
            "item/reasoning/summaryPartAdded",
            &json!({"itemId":"rs_1","summaryIndex":0}),
            &mut st,
        );
        assert!(e.is_empty(), "aucun événement attendu, reçu {e:?}");
    }

    /// Un nouveau tour repart d'une ardoise vide : sinon le premier delta du
    /// tour suivant hérite du dernier index et gagne un saut de paragraphe.
    #[test]
    fn turn_started_remet_a_zero_l_index_de_resume() {
        let mut st = TurnMapState::default();
        map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_1","summaryIndex":3,"delta":"vieux"}),
            &mut st,
        );
        map_turn_notification("turn/started", &json!({"turn":{"id":"t2"}}), &mut st);
        let e = map_turn_notification(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"rs_9","summaryIndex":0,"delta":"neuf"}),
            &mut st,
        );
        assert_eq!(e[0]["text"], "neuf");
    }

    /// L'item webSearch réel porte `action.queries` (liste) et souvent AUCUN
    /// `query` racine : le détail restait vide en multi-requêtes.
    #[test]
    fn web_search_multi_requetes_remplit_le_detail() {
        let item = json!({"id":"ws1","action":{"type":"search",
            "queries":["grammalecte CLI","antidote alternative"]}});
        let e = web_search_update(&item, "completed");
        assert_eq!(e["detail"], "grammalecte CLI · antidote alternative");
        assert_eq!(e["input"]["queries"][1], "antidote alternative");

        let seul = json!({"id":"ws2","query":"albedo MODIS","action":{"type":"search"}});
        let e2 = web_search_update(&seul, "inProgress");
        assert_eq!(e2["detail"], "albedo MODIS");
        assert_eq!(e2["input"]["queries"][0], "albedo MODIS");
    }

    fn usage_apres(st: &mut TurnMapState, params: Value) -> Value {
        let events = map_turn_notification("thread/tokenUsage/updated", &params, st);
        events.into_iter().next().map_or(Value::Null, |event| event["usage"].clone())
    }

    /// La jauge lit ce que le dernier appel occupe, jamais le total du fil, qui
    /// ne redescend pas. La sortie est celle du tour, appel après appel.
    #[test]
    fn la_jauge_lit_le_dernier_appel_et_la_sortie_du_tour() {
        let mut st = TurnMapState::default();
        let compte = |total: u64, sorti: u64, last: u64, dernier: u64| json!({"threadId": "t", "turnId": "u", "tokenUsage": {
            "total": {"totalTokens": total, "inputTokens": total - sorti, "cachedInputTokens": 0,
                "cacheWriteInputTokens": 0, "outputTokens": sorti, "reasoningOutputTokens": 0},
            "last": {"totalTokens": last, "inputTokens": last - dernier, "cachedInputTokens": 0,
                "cacheWriteInputTokens": 0, "outputTokens": dernier, "reasoningOutputTokens": 0},
            "modelContextWindow": 272000}});
        map_turn_notification("turn/started", &json!({"turn": {"id": "u"}}), &mut st);
        assert_eq!(usage_apres(&mut st, compte(912_000, 9_000, 61_000, 400)),
            json!({"context": 61_000, "output": 400, "cost": null, "turns": null, "window": 272_000}));
        assert_eq!(usage_apres(&mut st, compte(975_000, 9_700, 63_000, 700))["output"], 1_100);
        // Un objectif enchaîne les tours : c'est toujours la même réponse.
        map_turn_notification("turn/started", &json!({"turn": {"id": "v"}}), &mut st);
        assert_eq!(usage_apres(&mut st, compte(975_500, 9_750, 63_000, 50))["output"], 1_150);
        // Une fenêtre inconnue ne s'invente pas ; un compte absent ne vide pas la jauge.
        let mut sans = compte(976_000, 9_800, 64_000, 100);
        sans["tokenUsage"]["modelContextWindow"] = Value::Null;
        assert_eq!(usage_apres(&mut st, sans)["window"], Value::Null);
        assert_eq!(usage_apres(&mut st, json!({"tokenUsage": {"total": {}, "last": {}}})), Value::Null);
    }

    /// À la reprise d'une session, Codex redit le compte de sa dernière réponse :
    /// la jauge s'en sert, la sortie de la réponse qui commence n'en compte rien.
    #[test]
    fn le_compte_redit_a_la_reprise_ne_gonfle_pas_la_sortie() {
        let mut st = TurnMapState::default();
        let compte = |sorti: u64, dernier: u64| json!({"tokenUsage": {
            "total": {"totalTokens": 900_000, "outputTokens": sorti},
            "last": {"totalTokens": 61_000, "outputTokens": dernier}}});
        let redit = usage_apres(&mut st, compte(9_000, 400));
        assert_eq!((redit["context"].as_u64(), redit["output"].as_u64()), (Some(61_000), Some(0)));
        map_turn_notification("turn/started", &json!({"turn": {"id": "u"}}), &mut st);
        assert_eq!(usage_apres(&mut st, compte(9_250, 250))["output"], 250);
    }

    #[test]
    fn la_jauge_d_un_ancien_codex() {
        let mut st = TurnMapState::default();
        map_turn_notification("turn/started", &json!({"turn": {"id": "u"}}), &mut st);
        assert_eq!(
            usage_apres(&mut st, json!({"info": {
                "last_token_usage": {"total_tokens": 12345, "output_tokens": 78},
                "total_token_usage": {"output_tokens": 678},
                "model_context_window": 200000,
            }})),
            json!({"context": 12345, "output": 78, "cost": null, "turns": null, "window": 200000}),
        );
    }

    #[test]
    fn la_liste_de_taches_de_codex_devient_celle_du_fil() {
        let mut st = TurnMapState::default();
        let events = map_turn_notification("turn/plan/updated", &json!({"threadId": "t", "turnId": "u", "explanation": null, "plan": [
            {"step": "Lire les bilans", "status": "completed"},
            {"step": "Ajuster le modèle", "status": "inProgress"},
            {"step": "Écrire", "status": "pending"},
        ]}), &mut st);
        assert_eq!(events, vec![json!({"kind": "todos", "items": [
            {"text": "Lire les bilans", "completed": true, "active": false},
            {"text": "Ajuster le modèle", "completed": false, "active": true},
            {"text": "Écrire", "completed": false, "active": false},
        ]})]);
    }

    /// Codex détache le plan du message qui le contient et le finit en premier.
    #[test]
    fn le_plan_de_codex_s_ecrit_en_direct_et_reste_a_sa_place() {
        let mut st = TurnMapState::default();
        let mut vus = Vec::new();
        let mut dire = |method: &str, params: Value| vus.extend(map_turn_notification(method, &params, &mut st));
        dire("item/started", json!({"item": {"type": "agentMessage", "id": "m", "text": ""}}));
        dire("item/agentMessage/delta", json!({"itemId": "m", "delta": "Voici le plan.\n\n"}));
        dire("item/started", json!({"item": {"type": "plan", "id": "p", "text": ""}}));
        dire("item/plan/delta", json!({"itemId": "p", "delta": "# Bilan\n"}));
        dire("item/plan/delta", json!({"itemId": "p", "delta": "1. Lire"}));
        dire("item/agentMessage/delta", json!({"itemId": "m", "delta": "On y va ?"}));
        dire("item/completed", json!({"item": {"type": "plan", "id": "p", "text": "# Bilan\n1. Lire\n"}}));
        dire("item/completed", json!({"item": {"type": "agentMessage", "id": "m", "text": "Voici le plan.\n\nOn y va ?"}}));
        assert_eq!(vus, vec![
            json!({"kind": "delta", "text": "Voici le plan.\n\n"}),
            json!({"kind": "text", "text": "Voici le plan.\n\n"}),
            json!({"kind": "delta", "text": "# Bilan\n"}),
            json!({"kind": "delta", "text": "1. Lire"}),
            json!({"kind": "text", "text": "# Bilan\n1. Lire\n", "plan": true}),
            json!({"kind": "delta", "text": "On y va ?"}),
            json!({"kind": "text", "text": "On y va ?"}),
        ]);
    }

    #[test]
    fn un_plan_coupe_ne_perd_rien_de_ce_qui_est_arrive() {
        let mut st = TurnMapState::default();
        map_turn_notification("item/plan/delta", &json!({"itemId": "p", "delta": "# Bilan"}), &mut st);
        assert!(map_turn_notification("item/agentMessage/delta", &json!({"itemId": "m", "delta": "\n\nOn y va ?"}), &mut st).is_empty());
        let fin = map_turn_notification("turn/completed", &json!({"turn": {"id": "u", "status": "interrupted"}}), &mut st);
        assert_eq!(fin[0], json!({"kind": "delta", "text": "\n\nOn y va ?"}));
        assert_eq!(fin[1]["kind"], "done");
    }

    /// Un plan seul : Codex n'envoie alors aucun message.
    #[test]
    fn un_plan_seul_est_une_reponse() {
        let mut st = TurnMapState::default();
        let plan = json!({"item": {"type": "plan", "id": "p", "text": "# Bilan"}});
        map_turn_notification("item/started", &json!({"item": {"type": "plan", "id": "p", "text": ""}}), &mut st);
        assert_eq!(map_turn_notification("item/completed", &plan, &mut st), vec![json!({"kind": "text", "text": "# Bilan", "plan": true})]);
        assert!(map_turn_notification("item/completed", &plan, &mut st).is_empty());
    }

    /// Certains modèles n'ont pas de résumé et montrent leur pensée brute.
    #[test]
    fn la_pensee_brute_s_ecrit_en_direct_sauf_si_un_resume_la_remplace() {
        let mut st = TurnMapState::default();
        let brut = |texte: &str, index: u64| json!({"itemId": "r", "delta": texte, "contentIndex": index});
        let resume = |texte: &str| json!({"itemId": "r", "delta": texte, "summaryIndex": 0});
        let finie = |contenu: Value, resume: Value| json!({"item": {"type": "reasoning", "id": "r", "content": contenu, "summary": resume}});
        assert_eq!(map_turn_notification("item/reasoning/textDelta", &brut("Je lis", 0), &mut st), vec![json!({"kind": "thinking_delta", "text": "Je lis"})]);
        assert_eq!(map_turn_notification("item/reasoning/textDelta", &brut("puis", 1), &mut st), vec![json!({"kind": "thinking_delta", "text": "\n\npuis"})]);
        // Ce qui s'est lu en direct est ce qui reste.
        assert!(map_turn_notification("item/reasoning/summaryTextDelta", &resume("**Lecture**"), &mut st).is_empty());
        assert_eq!(map_turn_notification("item/completed", &finie(json!(["Je lis", "puis"]), json!(["**Lecture**"])), &mut st),
            vec![json!({"kind": "thinking", "text": "Je lis\n\npuis"})]);

        let mut st = TurnMapState::default();
        assert_eq!(map_turn_notification("item/reasoning/summaryTextDelta", &resume("Lecture"), &mut st).len(), 1);
        assert!(map_turn_notification("item/reasoning/textDelta", &brut("Je lis", 0), &mut st).is_empty());
        assert_eq!(map_turn_notification("item/completed", &finie(json!(["Je lis"]), json!(["Lecture"])), &mut st),
            vec![json!({"kind": "thinking", "text": "Lecture"})]);
    }

    #[test]
    fn une_modification_refusee_ou_ratee_par_codex_ne_compte_pas() {
        for status in ["declined", "failed"] {
            let mut st = TurnMapState::default();
            let events = map_turn_notification("item/completed", &json!({"item": {"type": "fileChange", "id": "f", "status": status,
                "changes": [{"path": "/p/a.py", "kind": {"type": "update"}, "diff": "@@ -1 +1 @@\n-a\n+b"}]}}), &mut st);
            assert_eq!(events.len(), 1, "{status} : {events:?}");
            assert_eq!(events[0]["status"], status);
        }
    }

    #[test]
    fn une_commande_se_lit_sans_le_shell_qui_la_lance() {
        for (lancee, lue) in [
            ("/bin/zsh -lc 'git status --short'", "git status --short"),
            (r#"bash -lc "rg -n \"albedo\" src""#, r#"rg -n "albedo" src"#),
            (r#"/usr/bin/bash -c 'echo '"'"'été'"'"''"#, "echo 'été'"),
            (r"/bin/sh -c 'echo '\''été'\'''", "echo 'été'"),
            ("/bin/zsh -lc ls", "ls"),
            ("git commit -m 'bash -lc'", "git commit -m 'bash -lc'"),
            ("bash analyse.sh", "bash analyse.sh"),
            ("/bin/zsh -lc 'cd a' && ls 'b'", "/bin/zsh -lc 'cd a' && ls 'b'"),
        ] {
            let mut st = TurnMapState::default();
            let event = &map_turn_notification("item/started", &json!({"item": {"type": "commandExecution", "id": "c", "command": lancee}}), &mut st)[0];
            assert_eq!(event["input"]["command"], lue, "{lancee}");
            assert_eq!(event["detail"], lue, "{lancee}");
        }
    }

    /// Un autre modèle a répondu, ou Codex avertit : ça se dit dans le fil.
    #[test]
    fn un_changement_de_modele_et_un_avertissement_se_disent() {
        let mut st = TurnMapState::default();
        let dit = |method: &str, params: Value, st: &mut TurnMapState| map_turn_notification(method, &params, st)
            .into_iter().map(|e| (e["name"].as_str().unwrap().to_string(), e["detail"].as_str().unwrap().to_string(), e["tone"].as_str().unwrap().to_string()))
            .collect::<Vec<_>>();
        assert_eq!(dit("model/rerouted", json!({"threadId": "t", "turnId": "u", "fromModel": "gpt-a", "toModel": "gpt-b", "reason": "x"}), &mut st),
            vec![("__notice".into(), "Codex répond avec gpt-b au lieu de gpt-a.".into(), "warning".into())]);
        assert_eq!(dit("warning", json!({"threadId": "t", "message": "Fil très long."}), &mut st),
            vec![("__notice".into(), "Fil très long.".into(), "warning".into())]);
        assert!(dit("warning", json!({"threadId": null, "message": "Global."}), &mut st).is_empty());
    }

    #[test]
    fn une_image_rendue_par_un_outil_mcp_ne_met_pas_son_base64_dans_la_ligne() {
        let data = "iVBORw0KGgo".repeat(20_000);
        let item = json!({
            "id": "m1", "type": "mcpToolCall", "server": "atelier", "tool": "atelier_python",
            "status": "completed", "arguments": {"action": "run"},
            "result": {"content": [
                {"type": "text", "text": "{\"cell\": 3}"},
                {"type": "image", "mimeType": "image/png", "data": data},
            ]},
        });
        let ev = mcp_update(&item);
        assert_eq!(ev["output"], "{\"cell\": 3}\n[image jointe : image/png]");
        assert!(ev.get("truncated").is_none(), "{ev}");
    }
}
