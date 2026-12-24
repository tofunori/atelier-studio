//! Mapping ACP standard `session/update` → events Atelier (plan 045).
//!
//! Les outils ont leur propre module, commun à tous les agents ACP :
//! `acp_tools`.

use crate::acp_tools::AcpTools;
use crate::failure_text::exited;
use serde_json::{json, Value};
use std::sync::Arc;

/// État mémoire d'un tour.
#[derive(Default)]
pub struct TurnCtx {
    pub(crate) tools: AcpTools,
    /// Dernier `usage_update` brut — absorbé, jamais ré-émis (piège journal).
    pub last_usage_update: Option<Value>,
    /// Message dont l'agent écrit le texte, s'il les nomme.
    pub(crate) message: Option<String>,
    /// Pourquoi le modèle n'a pas servi la dernière requête, tant que rien
    /// n'est venu depuis.
    pub(crate) trouble: Option<String>,
    /// Le message où l'agent résume la conversation pour lui-même. OpenCode
    /// l'envoie comme une réponse.
    pub(crate) summary: Option<String>,
    /// Il est en train de l'écrire.
    pub(crate) compacting: bool,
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
    let items: Vec<Value> = ["entries", "plan", "items", "todos"]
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
/// d'erreur : le CLI évolue sans prévenir).
pub fn map_session_update(update: &Value, ctx: &mut TurnCtx) -> Vec<Value> {
    match update.get("sessionUpdate").and_then(|v| v.as_str()) {
        Some("agent_thought_chunk") if ctx.compacting => vec![],
        Some("agent_message_chunk") if ctx.summary.is_some() && update["messageId"].as_str() == ctx.summary.as_deref() => {
            vec![]
        }
        Some("agent_thought_chunk") => {
            vec![json!({"kind": "thinking_delta", "text": text_of(update)})]
        }
        Some("agent_message_chunk") => {
            // OpenCode écrit un message par requête au modèle. Le résumé d'une
            // compaction n'est suivi d'aucun outil : la suite s'y collait.
            let same = update["messageId"].as_str() == ctx.message.as_deref();
            let next = (!same).then(|| json!({"kind": NEXT_MESSAGE}));
            ctx.message = update["messageId"].as_str().map(str::to_string);
            next.into_iter().chain([json!({"kind": "delta", "text": text_of(update)})]).collect()
        }
        Some("tool_call" | "tool_call_update") => {
            ctx.tools.update(&crate::opencode_tools::plain(update), "opencode")
        }
        Some("plan") => vec![todos_event(update)],
        Some("usage_update") => {
            // Absorbé dans le ctx, fusionné dans le `done` final — ne JAMAIS
            // ré-émettre (event fréquent ⇒ gonflement du journal). Un Stop
            // remet le compte à zéro sans vider la conversation.
            if update["used"].as_u64() != Some(0) {
                ctx.last_usage_update = Some(update.clone());
            }
            vec![]
        }
        _ => vec![],
    }
}

/// La place prise dans le contexte, d'après la réponse, sinon d'après le dernier
/// `usage_update`. Inconnue, elle ne se dit pas : un zéro viderait la jauge du
/// chat, dont la conversation est toujours là.
fn usage(result: &Value, ctx: &TurnCtx) -> Option<Value> {
    let last = ctx.last_usage_update.as_ref();
    let context = result
        .pointer("/usage/totalTokens")
        .and_then(Value::as_u64)
        .filter(|tokens| *tokens > 0)
        .or_else(|| last?.get("used")?.as_u64())?;
    Some(json!({
        "context": context,
        "output": result.pointer("/usage/outputTokens").and_then(Value::as_u64).unwrap_or(0),
        "cost": last.and_then(|update| update.pointer("/cost/amount")?.as_f64()),
        "turns": null,
        "window": last.and_then(|update| update.get("size")?.as_u64()),
    }))
}

/// Réponse de `session/prompt` → event `done`, le même pour tous les agents. Un
/// tour arrêté par l'utilisateur s'annonce comme tel ; une réponse inachevée dit
/// pourquoi, sans quoi le fil n'affichait qu'un échec muet.
pub(crate) fn map_prompt_result(result: &Value, ctx: &TurnCtx, agent: &str) -> Value {
    let mut done = json!({"kind": "done", "ok": true, "result": ""});
    if let Some(usage) = usage(result, ctx) {
        done["usage"] = usage;
    }
    let why = match result["stopReason"].as_str().unwrap_or("") {
        "end_turn" => return done,
        "cancelled" => {
            done["status"] = json!("cancelled");
            return done;
        }
        "refusal" => format!("{agent} a refusé de répondre à cette demande."),
        "max_tokens" => {
            format!("{agent} a atteint la longueur maximale d'une réponse. Envoie « continue » pour la suite.")
        }
        "max_turn_requests" => {
            format!("{agent} a atteint le nombre maximal d'étapes d'un tour. Envoie « continue » pour la suite.")
        }
        "" => exited(agent, None, ""),
        other => format!("{agent} s'est arrêté avant d'avoir fini ({other})."),
    };
    done["ok"] = json!(false);
    done["result"] = json!(why);
    done
}

/// Signal des traducteurs à l'émetteur, jamais montré : l'agent a perdu le
/// flux de sa réponse et la reprend du début. `keepText` : le texte à l'écran
/// vient d'une requête précédente, seule la pensée se reprend.
pub(crate) const RESTART: &str = "__restart";

/// Autre signal : un nouveau message commence, le précédent est entier.
pub(crate) const NEXT_MESSAGE: &str = "__next_message";

/// Ce que l'agent écrit, sa réponse ou sa pensée, jusqu'au prochain outil.
#[derive(Default)]
struct Block {
    text: String,
    /// L'écran montre encore un début que l'agent a abandonné.
    stale: bool,
}

impl Block {
    /// Le morceau suivant. Le premier d'une réponse reprise remplace, sous le
    /// nom `whole`, ce qui en restait.
    fn write(&mut self, mut piece: Value, whole: &str) -> Value {
        self.text.push_str(piece["text"].as_str().unwrap_or(""));
        if std::mem::take(&mut self.stale) {
            piece["kind"] = json!(whole);
        }
        piece
    }

    fn restart(&mut self) {
        self.stale |= !self.text.is_empty();
        self.text.clear();
    }

    /// Le texte entier ; à défaut, le retrait d'un début resté sans suite.
    fn close(&mut self, kind: &str, whole: &str) -> Option<Value> {
        let stale = std::mem::take(&mut self.stale);
        let text = std::mem::take(&mut self.text);
        match text.is_empty() {
            false => Some(json!({"kind": kind, "text": text})),
            true => stale.then(|| json!({"kind": whole, "text": ""})),
        }
    }
}

/// Émetteur d'un tour : l'interface remplace les morceaux d'un bloc par son
/// texte entier, qui doit donc sortir avant tout autre événement.
pub struct TurnEmitter {
    on_event: Arc<dyn Fn(Value) + Send + Sync>,
    message: Block,
    thought: Block,
    answered: bool,
    over: bool,
}

impl TurnEmitter {
    pub fn new(on_event: Arc<dyn Fn(Value) + Send + Sync>) -> Self {
        Self { on_event, message: Block::default(), thought: Block::default(), answered: false, over: false }
    }

    /// Le tour a montré autre chose que des pensées ou un début abandonné.
    pub(crate) fn answered(&self) -> bool {
        self.answered || !self.message.text.trim().is_empty()
    }

    /// La fin du tour : ce qui arriverait encore n'est plus de ce tour.
    pub(crate) fn finish(&mut self, end: Value) {
        self.emit(end);
        self.over = true;
    }

    pub fn flush(&mut self) {
        let thought = self.thought.close("thinking", "thinking_set");
        let text = self.message.close("text", "stream_set");
        thought.into_iter().chain(text).for_each(|event| (self.on_event)(event));
    }

    /// Avant un échec ou un arrêt : un début abandonné que rien n'a remplacé
    /// est tout ce qu'on a lu de la réponse, il reste à l'écran.
    pub(crate) fn flush_unfinished(&mut self) {
        (self.thought.stale, self.message.stale) = (false, false);
        self.flush();
    }

    pub fn emit(&mut self, ev: Value) {
        if self.over {
            return;
        }
        match ev["kind"].as_str().unwrap_or("") {
            "delta" | "thinking_delta" if ev["text"] == "" => {}
            // Une alternance pensée↔texte ne clôt AUCUN bloc : un agent pense
            // en écrivant, et vider le tampon à chaque bascule coupait la réponse
            // en pleine phrase (« Le défaut n'est pas le » | « ton, c'est… »),
            // chaque morceau devenant un message séparé avec son horodatage.
            // Seul un vrai changement d'activité (outil, fin de tour) clôt.
            "thinking_delta" => (self.on_event)(self.thought.write(ev, "thinking_set")),
            "delta" => (self.on_event)(self.message.write(ev, "stream_set")),
            NEXT_MESSAGE => {
                self.answered = self.answered();
                self.message.close("text", "stream_set").into_iter().for_each(|event| (self.on_event)(event));
            }
            RESTART => {
                self.thought.restart();
                if ev["keepText"] != true {
                    self.message.restart();
                }
            }
            // Signaux de vie et d'état : ils ne disent RIEN du contenu et ne
            // doivent donc rien clore. Le heartbeat tombant chaque seconde,
            // les laisser vider les tampons coupait la réponse en autant de
            // messages horodatés qu'il y avait eu de battements.
            "heartbeat" | "drafting" | "started" | "streaming" | "stream_set" | "thinking_set" | "usage" => {
                (self.on_event)(ev);
            }
            _ => {
                self.flush();
                self.answered = true;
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
        let delta = json!({"kind":"delta","text":"ok"});
        assert_eq!(map_session_update(&u, &mut ctx), [json!({"kind":NEXT_MESSAGE}), delta.clone()]);
        assert_eq!(map_session_update(&u, &mut ctx), [delta]);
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
            // pas de statut mais un contenu -> completed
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
        // update de suivi SANS title ni rawInput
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
        // même update rejouée avec le même ctx : rien de neuf à dire
        assert_eq!(map_session_update(&u, &mut ctx), Vec::<Value>::new());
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
        // un Stop annonce un compte à zéro : la conversation, elle, est restée
        map_session_update(&json!({"sessionUpdate":"usage_update","used":0,"size":200000}), &mut ctx);
        assert_eq!(ctx.last_usage_update.as_ref().unwrap()["used"], 80401);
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
        let done = map_prompt_result(&result, &ctx, "OpenCode");
        assert_eq!(done["kind"], "done");
        assert_eq!(done["ok"], true);
        assert_eq!(done["usage"]["context"], 80437);
        assert_eq!(done["usage"]["output"], 4);
        assert_eq!(done["usage"]["window"], 200000);
        assert_eq!(done["usage"]["cost"], 0.0125);
    }

    /// Après un Stop, OpenCode renvoie des comptes à zéro : la jauge du chat garde
    /// le dernier chiffre connu, et ne tombe jamais à zéro.
    #[test]
    fn un_compte_inconnu_ne_vide_pas_la_jauge() {
        let mut ctx = TurnCtx::default();
        let arret = json!({"stopReason": "cancelled", "usage": {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0}});
        assert_eq!(map_prompt_result(&arret, &ctx, "OpenCode").get("usage"), None);
        assert_eq!(map_prompt_result(&json!({"stopReason": "end_turn"}), &ctx, "Kimi").get("usage"), None);
        for used in [13_400, 0] {
            map_session_update(&json!({"sessionUpdate": "usage_update", "used": used, "size": 200_000}), &mut ctx);
        }
        let done = map_prompt_result(&arret, &ctx, "OpenCode");
        assert_eq!((&done["usage"]["context"], &done["usage"]["window"]), (&json!(13_400), &json!(200_000)));
    }

    /// Une réponse inachevée ne laisse jamais le fil sans explication, et un
    /// tour annulé ne passe ni pour un succès ni pour une panne.
    #[test]
    fn chaque_fin_inachevee_dit_pourquoi() {
        let ctx = TurnCtx::default();
        let fin = |stop: &str| map_prompt_result(&json!({ "stopReason": stop }), &ctx, "OpenCode");
        assert_eq!((&fin("cancelled")["status"], &fin("cancelled")["ok"]), (&json!("cancelled"), &json!(true)));
        assert_eq!((&fin("end_turn")["result"], &fin("end_turn")["ok"]), (&json!(""), &json!(true)));
        for (stop, attendu) in [
            ("refusal", "OpenCode a refusé de répondre"),
            ("max_tokens", "OpenCode a atteint la longueur maximale"),
            ("max_turn_requests", "OpenCode a atteint le nombre maximal d'étapes"),
            ("autre_chose", "(autre_chose)"),
            ("", "OpenCode s'est arrêté avant d'avoir fini."),
        ] {
            let done = fin(stop);
            assert!(done["result"].as_str().unwrap().contains(attendu), "{stop} : {done}");
            assert_eq!(done["ok"], false);
        }
    }

    /// Un émetteur, et ce qu'il a dit : « genre texte ».
    fn emetteur() -> (TurnEmitter, impl Fn() -> Vec<String>) {
        let seen: Arc<Mutex<Vec<String>>> = Arc::default();
        let write = Arc::clone(&seen);
        let em = TurnEmitter::new(Arc::new(move |ev: Value| {
            let said = format!("{} {}", ev["kind"].as_str().unwrap(), ev["text"].as_str().unwrap_or(""));
            write.lock().unwrap().push(said.trim_end().to_string());
        }));
        (em, move || std::mem::take(&mut *seen.lock().unwrap()))
    }

    fn morceau(kind: &str, text: &str) -> Value {
        json!({"kind": kind, "text": text})
    }

    #[test]
    fn emitter_adjacence_flush() {
        let (mut em, dit) = emetteur();
        em.emit(morceau("thinking_delta", "a"));
        em.emit(morceau("delta", "b"));
        em.emit(json!({"kind":"tool_update","id":"t","name":"bash","status":"running"}));
        em.flush();
        // le tool_update est précédé des blocs finaux thinking puis text
        assert_eq!(dit(), ["thinking_delta a", "delta b", "thinking a", "text b", "tool_update"]);
    }

    /// Le flux du modèle casse au milieu d'une phrase, l'agent la récrit :
    /// le nouveau texte prend la place de l'ancien au lieu de s'y coller.
    #[test]
    fn une_reponse_reprise_du_debut_remplace_ce_qui_en_restait() {
        let (mut em, dit) = emetteur();
        for ev in [
            morceau("thinking_delta", "Je lis"), morceau("delta", "Le glacier perd de la"),
            morceau(RESTART, ""), json!({"kind":"heartbeat","note":"nouvel essai"}),
            morceau("thinking_delta", ""), morceau("thinking_delta", "Je relis"), morceau("thinking_delta", " tout"),
            morceau("delta", "Le"), morceau("delta", " glacier fond."),
        ] {
            em.emit(ev);
        }
        em.flush();
        assert_eq!(dit(), [
            "thinking_delta Je lis", "delta Le glacier perd de la", "heartbeat",
            "thinking_set Je relis", "thinking_delta  tout", "stream_set Le", "delta  glacier fond.",
            "thinking Je relis tout", "text Le glacier fond.",
        ]);
    }

    /// Repris par une commande ou fini sans un mot de plus, le début abandonné
    /// se retire. Après un échec, c'est tout ce qu'on a lu : il reste.
    #[test]
    fn un_debut_abandonne_sans_suite_se_retire_sauf_apres_un_echec() {
        let coupe = || {
            let (mut em, dit) = emetteur();
            for ev in [morceau("thinking_delta", "Je lis"), morceau("delta", "Le glacier"), morceau(RESTART, ""), morceau(RESTART, "")] {
                em.emit(ev);
            }
            dit();
            (em, dit)
        };
        let (mut em, dit) = coupe();
        em.emit(json!({"kind":"tool_update"}));
        em.flush();
        assert_eq!(dit(), ["thinking_set", "stream_set", "tool_update"], "une seule fois, et avant la commande");

        let (mut em, dit) = coupe();
        em.flush();
        assert_eq!(dit(), ["thinking_set", "stream_set"]);

        let (mut em, dit) = coupe();
        em.emit(morceau("delta", "Le bilan"));
        dit();
        em.flush_unfinished();
        assert_eq!(dit(), ["text Le bilan"], "la pensée abandonnée reste lisible");
    }

    /// Une compaction au milieu d'un tour : son résumé, puis la réponse, sans
    /// outil entre les deux.
    #[test]
    fn deux_messages_ne_se_collent_pas() {
        let (mut em, dit) = emetteur();
        for ev in [
            morceau(NEXT_MESSAGE, ""), morceau("delta", "Résumé."), morceau(NEXT_MESSAGE, ""),
            morceau("delta", "La suite"), morceau("delta", " arrive."),
        ] {
            em.emit(ev);
        }
        em.flush();
        assert_eq!(dit(), ["delta Résumé.", "text Résumé.", "delta La suite", "delta  arrive.", "text La suite arrive."]);
    }

    /// Une requête refusée avant d'avoir rien écrit ne retire pas le texte de
    /// la requête précédente.
    #[test]
    fn un_texte_deja_entier_survit_a_la_reprise_du_suivant() {
        let (mut em, dit) = emetteur();
        for ev in [morceau("delta", "Un texte entier."), json!({"kind":RESTART,"keepText":true}), json!({"kind":"tool_update"})] {
            em.emit(ev);
        }
        assert_eq!(dit(), ["delta Un texte entier.", "text Un texte entier.", "tool_update"]);
    }

    #[test]
    fn rien_ne_sort_apres_la_fin() {
        let (mut em, dit) = emetteur();
        em.finish(json!({"kind":"done","ok":true}));
        em.emit(json!({"kind":"heartbeat","note":""}));
        assert_eq!(dit(), ["done"]);
    }

    #[test]
    fn une_pensee_ou_un_blanc_ne_sont_pas_une_reponse() {
        let (mut em, _) = emetteur();
        for ev in [
            morceau("thinking_delta", "Je lis"), morceau("delta", "Un début abandonné"), morceau(RESTART, ""),
            morceau("delta", " \n"), morceau(NEXT_MESSAGE, ""),
            json!({"kind":"heartbeat"}), json!({"kind":"drafting","tool":"write"}), json!({"kind":"usage"}),
        ] {
            em.emit(ev);
        }
        assert!(!em.answered());
        for ev in [morceau("delta", "Oui"), json!({"kind":"tool_update"}), json!({"kind":"todos"}), json!({"kind":"tool","name":"__compacted"})] {
            let (mut em, _) = emetteur();
            em.emit(ev);
            assert!(em.answered());
        }
    }

    /// Un agent qui pense EN écrivant alterne sans cesse. Chaque bascule vidait
    /// le tampon, produisant un message par morceau — la réponse arrivait
    /// coupée en pleine phrase, chaque bout avec son propre horodatage.
    #[test]
    fn lalternance_pensee_texte_ne_coupe_pas_la_reponse() {
        let (mut em, dit) = emetteur();
        // séquence réelle observée : « Le défaut n'est pas le »
        // puis une pensée, puis « ton, c'est la syntaxe… »
        em.emit(morceau("delta", "Le défaut n'est pas le"));
        em.emit(morceau("thinking_delta", "je vérifie la phrase"));
        em.emit(morceau("delta", " ton, c'est la syntaxe."));
        dit();
        em.flush();
        assert_eq!(dit(), ["thinking je vérifie la phrase", "text Le défaut n'est pas le ton, c'est la syntaxe."]);
    }

    /// Le heartbeat tombe chaque seconde pendant tout le tour. Le laisser
    /// clore un bloc découpait la réponse en autant de messages qu'il y avait
    /// eu de battements — vécu le 2026-08-13 sur une réponse de 1 min.
    #[test]
    fn le_battement_de_coeur_ne_coupe_pas_la_reponse() {
        let (mut em, dit) = emetteur();
        em.emit(morceau("delta", "Une phrase"));
        em.emit(json!({"kind":"heartbeat","tokens":12}));
        em.emit(morceau("delta", " qui continue"));
        em.emit(json!({"kind":"heartbeat","tokens":24}));
        em.emit(morceau("delta", " jusqu'au bout."));
        em.flush();
        // le signal lui-même doit continuer de passer (ticker « Working »)
        assert_eq!(dit(), [
            "delta Une phrase", "heartbeat", "delta  qui continue", "heartbeat", "delta  jusqu'au bout.",
            "text Une phrase qui continue jusqu'au bout.",
        ]);
    }
}
