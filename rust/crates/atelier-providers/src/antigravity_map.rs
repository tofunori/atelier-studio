//! Mapping `session/update` d'Antigravity (`agy acp`) → events Atelier.
//!
//! Formes relevées par la sonde du 2026-11-17 sur `agy` 1.5.10
//! (plans/antigravity-2026-11-17/sonde-resultats.md) :
//! - les outils portent un nom natif (`run_command`, `write_file`,
//!   `edit_file`, `read_file`, `ask_question`, `mcp_<serveur>_<outil>`) à
//!   côté du titre affiché, et leurs arguments dans `args` quand `rawInput`
//!   manque ;
//! - `run_command` rend `rawOutput {output, exit_code}` sans bloc texte ;
//! - `edit_file` ne porte que le fragment modifié (`oldText` optionnel) ;
//! - sans élicitation annoncée, `ask_question` pose la question en texte,
//!   finit le tour et reste `pending` : le provider le ferme à la fin du tour
//!   (`close_orphan_questions`) ;
//! - `session_info_update`, `config_option_update`,
//!   `available_commands_update` et `current_mode_update` sont des états, pas
//!   du transcript : le provider les lit à part.
//!
//! Invariants partagés avec Kimi : `tool_update.output` toujours string,
//! `toolCallId` tel quel, aucun usage synthétique.

use crate::acp_map::{text_of, todos_event, TurnCtx};
use serde_json::{json, Value};

/// Source des events `tool_update` (icône et libellé côté interface).
pub(crate) const SOURCE: &str = "antigravity";

/// Nom natif de l'outil qui pose une question à l'utilisateur.
pub(crate) const ASK_QUESTION: &str = "ask_question";

const KNOWN_SILENT: &[&str] = &[
    "user_message_chunk",
    "session_info_update",
    "config_option_update",
    "available_commands_update",
    "current_mode_update",
];

/// `params.update` agy → 0..n events Atelier destinés au transcript.
pub fn map_agy_session_update(update: &Value, ctx: &mut TurnCtx) -> Vec<Value> {
    match update.get("sessionUpdate").and_then(Value::as_str) {
        Some("agent_thought_chunk") => {
            vec![json!({"kind": "thinking_delta", "text": text_of(update)})]
        }
        Some("agent_message_chunk") => {
            vec![json!({"kind": "delta", "text": text_of(update)})]
        }
        Some("tool_call" | "tool_call_update") => ctx.tools.update(update, SOURCE),
        Some("plan") => vec![todos_event(update)],
        Some("usage_update") => {
            ctx.last_usage_update = Some(update.clone());
            vec![]
        }
        Some(kind) if KNOWN_SILENT.contains(&kind) => vec![],
        Some(kind) => {
            let bounded: String = kind.chars().take(64).collect();
            eprintln!("[antigravity] session/update inconnue ignorée: {bounded}");
            vec![]
        }
        None => vec![],
    }
}

/// Fin de tour : un `ask_question` resté ouvert a posé sa question dans le
/// texte de la réponse. Il passe `completed` au lieu de tourner à vide.
pub fn close_orphan_questions(ctx: &mut TurnCtx) -> Vec<Value> {
    ctx.tools.finish_named(ASK_QUESTION, "Question posée dans la réponse.", SOURCE)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acp_map::map_prompt_result;

    fn map(ctx: &mut TurnCtx, u: Value) -> Vec<Value> {
        map_agy_session_update(&u, ctx)
    }

    #[test]
    fn texte_et_reflexion() {
        let mut ctx = TurnCtx::default();
        assert_eq!(
            map(
                &mut ctx,
                json!({"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"Planning"}})
            ),
            vec![json!({"kind":"thinking_delta","text":"Planning"})]
        );
        assert_eq!(
            map(
                &mut ctx,
                json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ok"}})
            ),
            vec![json!({"kind":"delta","text":"ok"})]
        );
    }

    #[test]
    fn commande_nom_natif_args_et_sortie_brute() {
        let mut ctx = TurnCtx::default();
        let evs = map(
            &mut ctx,
            json!({"sessionUpdate":"tool_call","toolCallId":"tc1",
            "title":"ls -la","kind":"execute","status":"in_progress",
            "name":"run_command","args":{"CommandLine":"ls -la"}}),
        );
        assert_eq!(evs.len(), 1);
        assert_eq!(evs[0]["name"], "run_command");
        assert_eq!(evs[0]["detail"], "ls -la");
        assert_eq!(evs[0]["input"]["CommandLine"], "ls -la");
        assert_eq!(evs[0]["source"], "antigravity");
        assert_eq!(ctx.tools.open(), vec!["tc1"]);

        let evs = map(
            &mut ctx,
            json!({"sessionUpdate":"tool_call_update","toolCallId":"tc1",
            "status":"completed","rawOutput":{"output":"a\nb\n","exit_code":0}}),
        );
        assert_eq!(evs[0]["name"], "run_command", "nom natif gardé sans titre");
        assert_eq!(evs[0]["status"], "completed");
        assert_eq!(evs[0]["output"], "a\nb\n");
        assert_eq!(evs[0]["input"]["CommandLine"], "ls -la");
        assert!(ctx.tools.open().is_empty());
    }

    #[test]
    fn code_de_sortie_non_nul_affiche() {
        let mut ctx = TurnCtx::default();
        let evs = map(
            &mut ctx,
            json!({"sessionUpdate":"tool_call_update","toolCallId":"tc2",
            "status":"failed","name":"run_command","rawOutput":{"output":"boom","exit_code":2}}),
        );
        assert_eq!(evs[0]["status"], "failed");
        assert_eq!(evs[0]["output"], "boom");
        assert_eq!(evs[0]["exitCode"], 2, "l'interface dit elle-même le code de sortie");
    }

    #[test]
    fn diff_de_fragment_sans_old_text() {
        let mut ctx = TurnCtx::default();
        map(
            &mut ctx,
            json!({"sessionUpdate":"tool_call","toolCallId":"e1","title":"a.txt",
            "kind":"edit","name":"edit_file","status":"in_progress"}),
        );
        let evs = map(
            &mut ctx,
            json!({"sessionUpdate":"tool_call_update","toolCallId":"e1",
            "status":"completed","content":[{"type":"diff","path":"/p/a.txt","newText":"ligne neuve"}]}),
        );
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0]["name"], "edit_file");
        assert_eq!(
            evs[1],
            json!({"kind":"edit","files":["/p/a.txt"],
            "snippets":{"/p/a.txt":{"oldText":"","newText":"ligne neuve"}}})
        );
    }

    #[test]
    fn rejeu_outil_deja_termine_en_un_seul_tool_call() {
        let mut ctx = TurnCtx::default();
        let evs = map(
            &mut ctx,
            json!({"sessionUpdate":"tool_call","toolCallId":"w1",
            "title":"note.md","kind":"edit","name":"write_file","status":"completed",
            "content":[{"type":"diff","path":"/p/note.md","newText":"x"}]}),
        );
        assert_eq!(evs[0]["status"], "completed");
        assert_eq!(evs[1]["kind"], "edit");
        assert!(ctx.tools.open().is_empty());
    }

    #[test]
    fn question_orpheline_fermee_en_fin_de_tour() {
        let mut ctx = TurnCtx::default();
        map(
            &mut ctx,
            json!({"sessionUpdate":"tool_call","toolCallId":"q1",
            "title":"Ask user","kind":"other","name":"ask_question","status":"in_progress"}),
        );
        map(
            &mut ctx,
            json!({"sessionUpdate":"tool_call","toolCallId":"r1",
            "title":"ls","kind":"execute","name":"run_command","status":"in_progress"}),
        );
        let evs = close_orphan_questions(&mut ctx);
        assert_eq!(evs.len(), 1);
        assert_eq!(evs[0]["id"], "q1");
        assert_eq!(evs[0]["status"], "completed");
        assert_eq!(evs[0]["detail"], "Ask user");
        assert_eq!(ctx.tools.open(), vec!["r1"], "les autres outils restent ouverts");
    }

    #[test]
    fn etats_de_session_hors_transcript() {
        let mut ctx = TurnCtx::default();
        for u in [
            json!({"sessionUpdate":"session_info_update","title":"Titre"}),
            json!({"sessionUpdate":"config_option_update","configOptions":[]}),
            json!({"sessionUpdate":"available_commands_update","availableCommands":[]}),
            json!({"sessionUpdate":"current_mode_update","currentModeId":"plan"}),
            json!({"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"x"}}),
        ] {
            assert!(map(&mut ctx, u).is_empty());
        }
    }

    #[test]
    fn done_avec_et_sans_usage() {
        let mut ctx = TurnCtx::default();
        map(&mut ctx, json!({"sessionUpdate":"usage_update","used":1200,"size":1048576}));
        let compte = |result: Value| map_prompt_result(&result, &ctx, "Antigravity")["usage"].clone();
        let entier = compte(json!({"stopReason":"end_turn","usage":{
            "inputTokens":1000,"outputTokens":40,"cachedReadTokens":0,"cachedWriteTokens":0,
            "thoughtTokens":12,"totalTokens":1052}}));
        assert_eq!(entier, json!({"context": 1052, "output": 40, "cost": null, "turns": null, "window": 1048576}));
        assert_eq!(compte(json!({"stopReason":"cancelled"}))["context"], 1200, "le dernier compte annoncé");
    }
}
