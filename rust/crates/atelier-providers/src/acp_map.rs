//! Mapping ACP standard `session/update` → events Atelier (plan 045).
//!
//! Miroir Rust de la logique éprouvée de `sidecar/providers/grok.mjs`
//! (mapSessionUpdate/mapPromptResult/makeTurnEmitter). Les outils ont leur
//! propre module, commun à tous les agents ACP : `acp_tools`.

use crate::acp_tools::AcpTools;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;

/// État mémoire d'un tour.
#[derive(Default)]
pub struct TurnCtx {
    pub(crate) tools: AcpTools,
    /// Dernier `usage_update` brut — absorbé, jamais ré-émis (piège journal).
    pub last_usage_update: Option<Value>,
    /// Sujet de chaque sous-agent de Grok : seul son lancement le dit.
    pub(crate) subagents: HashMap<String, String>,
}

pub(crate) fn text_of(update: &Value) -> String {
    update
        .pointer("/content/text")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

/// Le plan de l'agent → la liste de tâches du fil : une seule liste, que
/// chaque envoi remplace.
pub(crate) fn todos_event(update: &Value) -> Value {
    let items: Vec<Value> = ["entries", "plan", "items"]
        .iter()
        .find_map(|key| update.get(key)?.as_array())
        .into_iter()
        .flatten()
        .map(|entry| {
            let text = ["content", "step", "text"].iter().find_map(|key| entry.get(key)?.as_str());
            json!({
                "text": text.unwrap_or(""),
                "completed": entry["status"] == "completed",
                "active": entry["status"] == "in_progress" || entry["status"] == "inProgress",
            })
        })
        .filter(|item| item["text"] != "")
        .collect();
    json!({"kind": "todos", "items": items})
}

/// `params.update` → 0..n events Atelier. Update inconnue ⇒ vec![] (jamais
/// d'erreur — tolérance aux évolutions du CLI, même règle que grok.mjs:485).
pub fn map_session_update(update: &Value, ctx: &mut TurnCtx) -> Vec<Value> {
    match update.get("sessionUpdate").and_then(|v| v.as_str()) {
        Some("agent_thought_chunk") => {
            vec![json!({"kind": "thinking_delta", "text": text_of(update)})]
        }
        Some("agent_message_chunk") => {
            vec![json!({"kind": "delta", "text": text_of(update)})]
        }
        Some("tool_call" | "tool_call_update") => ctx.tools.update(update, "opencode"),
        Some("plan") => vec![todos_event(update)],
        Some("usage_update") => {
            // Absorbé dans le ctx, fusionné dans le `done` final — ne JAMAIS
            // ré-émettre (event fréquent ⇒ gonflement du journal).
            ctx.last_usage_update = Some(update.clone());
            vec![]
        }
        _ => vec![],
    }
}

/// Complète le `done` d'un agent ACP avec ce que dit son `stopReason` : un
/// tour annulé s'annonce comme tel, une réponse inachevée dit pourquoi. Sans
/// cela le fil n'affichait qu'un échec muet.
pub(crate) fn dire_la_fin(mut done: Value, agent: &str, stop: &str) -> Value {
    if stop == "cancelled" {
        done["status"] = json!("cancelled");
    } else if done["ok"] == false {
        done["result"] = json!(match stop {
            "refusal" => format!("{agent} a refusé de répondre à cette demande."),
            "max_tokens" => format!(
                "{agent} a atteint la longueur maximale d'une réponse. Envoyez « continue » pour la suite."
            ),
            "max_turn_requests" => format!(
                "{agent} a atteint le nombre maximal d'étapes d'un tour. Envoyez « continue » pour la suite."
            ),
            "" => format!("{agent} s'est arrêté avant la fin de sa réponse, sans dire pourquoi."),
            autre => format!("{agent} s'est arrêté avant la fin de sa réponse ({autre})."),
        });
    }
    done
}

/// Réponse de `session/prompt` → event `done`. `ok` couvre `cancelled`
/// (interruption utilisateur = succès, comme grok.mjs:518-535). Usage fusionné :
/// tokens de la réponse prompt + window/cost du dernier `usage_update`.
pub fn map_prompt_result(result: &Value, ctx: &TurnCtx) -> Value {
    let stop = result
        .get("stopReason")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let ok = stop == "end_turn" || stop == "cancelled";
    let uu = ctx.last_usage_update.as_ref();
    let context = result
        .pointer("/usage/totalTokens")
        .and_then(|v| v.as_u64())
        .or_else(|| uu.and_then(|u| u.get("used").and_then(|v| v.as_u64())))
        .unwrap_or(0);
    let output = result
        .pointer("/usage/outputTokens")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let cost = uu.and_then(|u| u.pointer("/cost/amount").and_then(|v| v.as_f64()));
    let window = uu.and_then(|u| u.get("size").and_then(|v| v.as_u64()));
    let done = json!({
        "kind": "done",
        "ok": ok,
        "result": "",
        "usage": {
            "context": context,
            "output": output,
            "cost": cost,
            "turns": null,
            "window": window,
        }
    });
    dire_la_fin(done, "OpenCode", stop)
}

/// Émetteur bufferisé d'un tour — adjacence bloc live → bloc final exigée par
/// le reducer du front (miroir makeTurnEmitter, grok.mjs:769-798) : avant
/// d'émettre autre chose que le delta du buffer actif, flusher le(s) buffer(s).
pub struct TurnEmitter {
    on_event: Arc<dyn Fn(Value) + Send + Sync>,
    message_buffer: String,
    thought_buffer: String,
}

impl TurnEmitter {
    pub fn new(on_event: Arc<dyn Fn(Value) + Send + Sync>) -> Self {
        Self {
            on_event,
            message_buffer: String::new(),
            thought_buffer: String::new(),
        }
    }

    fn flush_thinking(&mut self) {
        if self.thought_buffer.is_empty() {
            return;
        }
        let text = std::mem::take(&mut self.thought_buffer);
        (self.on_event)(json!({"kind": "thinking", "text": text}));
    }

    fn flush_text(&mut self) {
        if self.message_buffer.is_empty() {
            return;
        }
        let text = std::mem::take(&mut self.message_buffer);
        (self.on_event)(json!({"kind": "text", "text": text}));
    }

    pub fn flush(&mut self) {
        self.flush_thinking();
        self.flush_text();
    }

    pub fn emit(&mut self, ev: Value) {
        match ev.get("kind").and_then(|v| v.as_str()).unwrap_or("") {
            // Une alternance pensée↔texte ne clôt AUCUN bloc : Grok pense en
            // écrivant, et vider le tampon à chaque bascule coupait la réponse
            // en pleine phrase (« Le défaut n'est pas le » | « ton, c'est… »),
            // chaque morceau devenant un message séparé avec son horodatage.
            // Seul un vrai changement d'activité (outil, fin de tour) clôt.
            "thinking_delta" => {
                if let Some(t) = ev.get("text").and_then(|v| v.as_str()) {
                    self.thought_buffer.push_str(t);
                }
                (self.on_event)(ev);
            }
            "delta" => {
                if let Some(t) = ev.get("text").and_then(|v| v.as_str()) {
                    self.message_buffer.push_str(t);
                }
                (self.on_event)(ev);
            }
            // Signaux de vie et d'état : ils ne disent RIEN du contenu et ne
            // doivent donc rien clore. Le heartbeat tombant chaque seconde,
            // les laisser vider les tampons coupait la réponse en autant de
            // messages horodatés qu'il y avait eu de battements.
            "heartbeat" | "started" | "streaming" | "stream_set" | "usage" => {
                (self.on_event)(ev);
            }
            _ => {
                self.flush();
                (self.on_event)(ev);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn thought_chunk_to_thinking_delta() {
        let mut ctx = TurnCtx::default();
        let u = json!({"sessionUpdate":"agent_thought_chunk","messageId":"msg_1",
            "content":{"type":"text","text":"The user wants me"}});
        let evs = map_session_update(&u, &mut ctx);
        assert_eq!(
            evs,
            vec![json!({"kind":"thinking_delta","text":"The user wants me"})]
        );
    }

    #[test]
    fn message_chunk_to_delta() {
        let mut ctx = TurnCtx::default();
        let u = json!({"sessionUpdate":"agent_message_chunk","messageId":"msg_1",
            "content":{"type":"text","text":"ok"}});
        let evs = map_session_update(&u, &mut ctx);
        assert_eq!(evs, vec![json!({"kind":"delta","text":"ok"})]);
    }

    #[test]
    fn tool_call_output_toujours_string() {
        let mut ctx = TurnCtx::default();
        let u = json!({"sessionUpdate":"tool_call","toolCallId":"call_1","title":"bash","kind":"execute"});
        let evs = map_session_update(&u, &mut ctx);
        assert_eq!(evs.len(), 1);
        let ev = &evs[0];
        assert_eq!(ev["kind"], "tool_update");
        assert_eq!(ev["name"], "bash");
        assert_eq!(ev["status"], "running");
        assert_eq!(ev["source"], "opencode");
        assert!(
            ev["output"].is_string(),
            "output doit être une string, jamais absent"
        );
        assert_eq!(ev["output"], "");
    }

    #[test]
    fn tool_call_update_statuses() {
        let cases = [
            (
                json!({"sessionUpdate":"tool_call_update","toolCallId":"c","status":"failed"}),
                "failed",
            ),
            (
                json!({"sessionUpdate":"tool_call_update","toolCallId":"c","status":"completed"}),
                "completed",
            ),
            (
                json!({"sessionUpdate":"tool_call_update","toolCallId":"c","status":"in_progress"}),
                "running",
            ),
            // pas de statut mais un contenu -> completed (heuristique grok)
            (
                json!({"sessionUpdate":"tool_call_update","toolCallId":"c",
                "content":[{"type":"text","text":"fini"}]}),
                "completed",
            ),
            (
                json!({"sessionUpdate":"tool_call_update","toolCallId":"c"}),
                "running",
            ),
        ];
        for (u, want) in cases {
            let mut ctx = TurnCtx::default();
            let evs = map_session_update(&u, &mut ctx);
            assert_eq!(evs[0]["status"], *want, "update: {u}");
            assert!(evs[0]["output"].is_string());
        }
    }

    #[test]
    fn tool_call_update_reprend_meta_cachee() {
        let mut ctx = TurnCtx::default();
        let call = json!({"sessionUpdate":"tool_call","toolCallId":"call_2","title":"write",
            "kind":"edit","rawInput":{"path":"/tmp/a"}});
        map_session_update(&call, &mut ctx);
        // update de suivi SANS title ni rawInput (vu en réel avec grok)
        let follow =
            json!({"sessionUpdate":"tool_call_update","toolCallId":"call_2","status":"completed"});
        let evs = map_session_update(&follow, &mut ctx);
        assert_eq!(evs[0]["name"], "write");
        assert_eq!(evs[0]["input"]["path"], "/tmp/a");
        assert_eq!(evs[0]["status"], "completed");
    }

    #[test]
    fn diff_content_donne_edit_dedup() {
        let mut ctx = TurnCtx::default();
        let u = json!({"sessionUpdate":"tool_call_update","toolCallId":"call_3","status":"completed",
            "content":[{"type":"diff","path":"/a.txt","oldText":"","newText":"x"}]});
        let evs = map_session_update(&u, &mut ctx);
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0]["kind"], "tool_update");
        // le canal snippets porte l'avant/après du bloc ACP (diff inline, 2026-08-22)
        assert_eq!(evs[1], json!({"kind":"edit","files":["/a.txt"],
            "snippets":{"/a.txt":{"oldText":"","newText":"x"}}}));
        // même update rejouée avec le même ctx : plus d'edit
        let evs2 = map_session_update(&u, &mut ctx);
        assert_eq!(evs2.len(), 1);
        assert_eq!(evs2[0]["kind"], "tool_update");
    }

    #[test]
    fn usage_update_absorbe_pas_emis() {
        let mut ctx = TurnCtx::default();
        // forme wire exacte de la sonde du 2026-07-16
        let u = json!({"sessionUpdate":"usage_update","used":80401,"size":200000,
            "cost":{"amount":0,"currency":"USD"}});
        let evs = map_session_update(&u, &mut ctx);
        assert!(evs.is_empty());
        assert_eq!(ctx.last_usage_update.as_ref().unwrap()["size"], 200000);
    }

    #[test]
    fn updates_ignorees() {
        let mut ctx = TurnCtx::default();
        for k in [
            "user_message_chunk",
            "available_commands_update",
            "current_mode_update",
            "inconnu_futur",
        ] {
            let u = json!({"sessionUpdate": k});
            assert!(
                map_session_update(&u, &mut ctx).is_empty(),
                "{k} doit être ignoré"
            );
        }
    }

    #[test]
    fn prompt_result_done_usage_fusionne() {
        let mut ctx = TurnCtx::default();
        map_session_update(
            &json!({"sessionUpdate":"usage_update","used":80401,"size":200000,
                "cost":{"amount":0.0125,"currency":"USD"}}),
            &mut ctx,
        );
        // forme wire exacte de la sonde
        let result = json!({"stopReason":"end_turn","usage":{"inputTokens":78609,
            "outputTokens":4,"totalTokens":80437,"thoughtTokens":32,"cachedReadTokens":1792},"_meta":{}});
        let done = map_prompt_result(&result, &ctx);
        assert_eq!(done["kind"], "done");
        assert_eq!(done["ok"], true);
        assert_eq!(done["usage"]["context"], 80437);
        assert_eq!(done["usage"]["output"], 4);
        assert_eq!(done["usage"]["window"], 200000);
        assert_eq!(done["usage"]["cost"], 0.0125);
    }

    #[test]
    fn prompt_result_cancelled_ok_refusal_ko() {
        let ctx = TurnCtx::default();
        let cancelled = map_prompt_result(&json!({"stopReason":"cancelled"}), &ctx);
        assert_eq!(cancelled["ok"], true);
        let refusal = map_prompt_result(&json!({"stopReason":"refusal"}), &ctx);
        assert_eq!(refusal["ok"], false);
        assert_eq!(refusal["usage"]["context"], 0);
        assert!(refusal["usage"]["window"].is_null());
    }

    /// Une réponse inachevée ne laisse jamais le fil sans explication, et un
    /// tour annulé ne passe ni pour un succès ni pour une panne.
    #[test]
    fn chaque_fin_inachevee_dit_pourquoi() {
        let ctx = TurnCtx::default();
        let fin = |stop: &str| map_prompt_result(&json!({ "stopReason": stop }), &ctx);
        assert_eq!(fin("cancelled")["status"], "cancelled");
        assert_eq!(fin("end_turn")["result"], "");
        for (stop, attendu) in [
            ("refusal", "OpenCode a refusé de répondre"),
            ("max_tokens", "OpenCode a atteint la longueur maximale"),
            ("max_turn_requests", "OpenCode a atteint le nombre maximal d'étapes"),
            ("autre_chose", "(autre_chose)"),
            ("", "sans dire pourquoi"),
        ] {
            let texte = fin(stop)["result"].as_str().unwrap().to_string();
            assert!(texte.contains(attendu), "{stop} : {texte}");
        }
    }

    #[test]
    fn emitter_adjacence_flush() {
        let seen: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(vec![]));
        let seen2 = Arc::clone(&seen);
        let mut em = TurnEmitter::new(Arc::new(move |ev: Value| {
            seen2
                .lock()
                .unwrap()
                .push(ev["kind"].as_str().unwrap_or("").to_string());
        }));
        em.emit(json!({"kind":"thinking_delta","text":"a"}));
        em.emit(json!({"kind":"delta","text":"b"}));
        em.emit(
            json!({"kind":"tool_update","id":"t","name":"bash","status":"running",
            "output":"","input":null,"source":"opencode"}),
        );
        em.flush();
        // le tool_update est précédé des blocs finaux thinking puis text
        assert_eq!(
            *seen.lock().unwrap(),
            vec!["thinking_delta", "delta", "thinking", "text", "tool_update"]
        );
    }

    /// Grok pense EN écrivant : il alterne sans cesse. Chaque bascule vidait
    /// le tampon, produisant un message par morceau — la réponse arrivait
    /// coupée en pleine phrase, chaque bout avec son propre horodatage.
    #[test]
    fn lalternance_pensee_texte_ne_coupe_pas_la_reponse() {
        let seen: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(vec![]));
        let seen2 = Arc::clone(&seen);
        let mut em = TurnEmitter::new(Arc::new(move |ev: Value| seen2.lock().unwrap().push(ev)));
        // séquence réelle observée (grok 1.0.3) : « Le défaut n'est pas le »
        // puis une pensée, puis « ton, c'est la syntaxe… »
        em.emit(json!({"kind":"delta","text":"Le défaut n'est pas le"}));
        em.emit(json!({"kind":"thinking_delta","text":"je vérifie la phrase"}));
        em.emit(json!({"kind":"delta","text":" ton, c'est la syntaxe."}));
        em.flush();

        let events = seen.lock().unwrap();
        let blocks: Vec<&Value> = events
            .iter()
            .filter(|ev| ev["kind"] == "text")
            .collect();
        assert_eq!(blocks.len(), 1, "la réponse doit rester UN seul message");
        assert_eq!(blocks[0]["text"], "Le défaut n'est pas le ton, c'est la syntaxe.");
    }

    /// Le heartbeat tombe chaque seconde pendant tout le tour. Le laisser
    /// clore un bloc découpait la réponse en autant de messages qu'il y avait
    /// eu de battements — vécu le 2026-08-13 sur une réponse de 1 min.
    #[test]
    fn le_battement_de_coeur_ne_coupe_pas_la_reponse() {
        let seen: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(vec![]));
        let seen2 = Arc::clone(&seen);
        let mut em = TurnEmitter::new(Arc::new(move |ev: Value| seen2.lock().unwrap().push(ev)));
        em.emit(json!({"kind":"delta","text":"Une phrase"}));
        em.emit(json!({"kind":"heartbeat","tokens":12}));
        em.emit(json!({"kind":"delta","text":" qui continue"}));
        em.emit(json!({"kind":"heartbeat","tokens":24}));
        em.emit(json!({"kind":"delta","text":" jusqu'au bout."}));
        em.flush();

        let events = seen.lock().unwrap();
        let blocks: Vec<&Value> = events.iter().filter(|ev| ev["kind"] == "text").collect();
        assert_eq!(blocks.len(), 1, "un battement ne clôt pas un message");
        assert_eq!(blocks[0]["text"], "Une phrase qui continue jusqu'au bout.");
        // le signal lui-même doit continuer de passer (ticker « Working »)
        assert_eq!(events.iter().filter(|ev| ev["kind"] == "heartbeat").count(), 2);
    }
}
