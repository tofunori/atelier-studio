//! Les messages d'outil d'OpenCode, remis dans les mots du protocole ACP
//! (vérifié avec la CLI 1.19.6).
//!
//! OpenCode dit « completed » d'une commande arrêtée ou trop longue, et écrit
//! pourquoi au bout de la sortie, pour le modèle. Il ne nomme pas les fichiers
//! d'un correctif, et range un outil inconnu sous le nom « invalid ». Il annonce
//! un outil dès que le modèle commence à en écrire l'appel.

use crate::acp_tools::DRAFT;
use crate::file_change::{created, SNIPPET_MAX};
use serde_json::{json, Value};

/// Le même message, tel qu'un autre agent ACP l'aurait dit.
pub(crate) fn plain(update: &Value) -> Value {
    let mut update = update.clone();
    unfinished_call(&mut update);
    unknown_tool(&mut update);
    if let Some(outcome) = clean_output(&mut update) {
        update["status"] = json!(outcome);
    }
    patched_files(&mut update);
    update
}

/// « pending » : le modèle écrit encore l'appel. Interrompu, avant ou après
/// avoir commencé, l'outil revient en échec avec une phrase pour le modèle.
fn unfinished_call(update: &mut Value) {
    if update["status"] == "pending" {
        update["status"] = json!(DRAFT);
    }
    if update.pointer("/rawOutput/metadata/interrupted") == Some(&json!(true)) {
        update["status"] = json!("cancelled");
        update["content"] = Value::Null;
        update["rawOutput"] = Value::Null;
    }
}

/// Le modèle a demandé un outil qui n'existe pas : la rangée garde le nom
/// demandé, et l'appel a échoué.
fn unknown_tool(update: &mut Value) {
    match update["title"].as_str() {
        Some("invalid") if update["rawInput"]["tool"].is_string() => {
            update["title"] = update["rawInput"]["tool"].clone();
        }
        Some("Invalid Tool") => {
            update["title"] = Value::Null;
            update["status"] = json!("failed");
        }
        _ => {}
    }
}

/// Retire de la sortie ce qui s'adresse au modèle. Rend l'état de l'outil quand
/// OpenCode l'y avait écrit.
fn clean_output(update: &mut Value) -> Option<&'static str> {
    let mut outcome = None;
    let mut clean = |text: &mut Value| {
        let Some(said) = text.as_str() else {
            return;
        };
        let (output, told) = readable(said);
        outcome = outcome.or(told);
        *text = json!(output);
    };
    for item in update["content"].as_array_mut().into_iter().flatten() {
        if let Some(text) = item.pointer_mut("/content/text") {
            clean(text);
        }
    }
    if let Some(output) = update.pointer_mut("/rawOutput/output") {
        clean(output);
    }
    outcome
}

/// Ce qu'une personne lit d'une sortie, et l'état qu'elle annonçait.
fn readable(said: &str) -> (String, Option<&'static str>) {
    if said == "(no output)" {
        return (String::new(), None);
    }
    if let Some((_, report)) = said.split_once("<task_result>") {
        let report = report.rsplit_once("</task_result>").map_or(report, |(report, _)| report);
        return (report.trim().to_string(), None);
    }
    let Some((output, note)) = model_note(said) else {
        return (said.to_string(), None);
    };
    let output = if output == "(no output)" { "" } else { output };
    if note.contains("aborted") {
        return (output.to_string(), Some("cancelled"));
    }
    let Some((_, delay)) = note.split_once("exceeding timeout ") else {
        return (output.to_string(), None);
    };
    let delay = delay.split(" ms").next().and_then(|ms| ms.parse().ok()).map(in_words);
    let own_line = if output.is_empty() || output.ends_with('\n') { "" } else { "\n" };
    let delay = delay.map(|delay| format!(" ({delay})")).unwrap_or_default();
    (format!("{output}{own_line}Commande arrêtée : délai dépassé{delay}."), Some("failed"))
}

/// La sortie d'une commande et ce qu'OpenCode ajoute au bout.
fn model_note(said: &str) -> Option<(&str, &str)> {
    ["shell_metadata", "bash_metadata"].iter().find_map(|tag| {
        let body = said.trim_end().strip_suffix(&format!("</{tag}>"))?;
        let (output, note) = body.rsplit_once(&format!("<{tag}>"))?;
        Some((output.strip_suffix("\n\n").unwrap_or(output), note))
    })
}

fn in_words(ms: u64) -> String {
    match ms {
        0..=999 => format!("{ms} ms"),
        _ if ms % 60_000 == 0 => format!("{} min", ms / 60_000),
        _ => format!("{} s", ms / 1000),
    }
}

/// Un correctif dit ses fichiers dans son texte, puis ce qu'il en a fait dans
/// ses métadonnées : le titre les nomme, et chacun devient un diff du protocole.
fn patched_files(update: &mut Value) {
    if let Some(patch) = update.pointer("/rawInput/patchText").and_then(Value::as_str) {
        update["title"] = json!(names(patch));
    }
    let Some(files) = update.pointer("/rawOutput/metadata/files").and_then(Value::as_array) else {
        return;
    };
    let diffs: Vec<Value> = files.iter().filter_map(diff).collect();
    if diffs.is_empty() {
        return;
    }
    update["title"] = Value::Null;
    match update["content"].as_array_mut() {
        Some(content) => content.extend(diffs),
        None => update["content"] = json!(diffs),
    }
}

/// Les trois premiers fichiers d'un correctif, sans leur chemin.
fn names(patch: &str) -> String {
    let named = |line: &str| {
        let path = ["Add", "Update", "Delete"]
            .iter()
            .find_map(|verb| line.strip_prefix(&format!("*** {verb} File: ")))?;
        Some(path.trim().rsplit('/').next()?.to_string())
    };
    patch.lines().filter_map(named).take(3).collect::<Vec<_>>().join(", ")
}

/// Un fichier changé par un correctif.
fn diff(file: &Value) -> Option<Value> {
    let from = file["filePath"].as_str()?;
    let path = file["movePath"].as_str().unwrap_or(from);
    let patch = file["patch"].as_str().unwrap_or("");
    let mut snippet = match file["type"].as_str() {
        Some("add") => created(&lines_of(patch, '+')),
        Some("delete") if patch.len() <= SNIPPET_MAX => {
            json!({"change": "delete", "oldText": lines_of(patch, '-'), "newText": ""})
        }
        Some("delete") => json!({"change": "delete"}),
        _ if patch.len() <= SNIPPET_MAX => json!({"unified": patch}),
        _ => json!({}),
    };
    if path != from {
        snippet["from"] = json!(from);
    }
    Some(json!({"type": "diff", "path": path, "snippet": snippet}))
}

/// Le texte d'un fichier créé (`+`) ou supprimé (`-`), lu dans son diff.
fn lines_of(patch: &str, side: char) -> String {
    let body = patch.lines().skip_while(|line| !line.starts_with("@@"));
    let mut text: String = body.filter_map(|line| line.strip_prefix(side)).flat_map(|line| [line, "\n"]).collect();
    if patch.contains("\n\\ No newline at end of file") {
        text.pop();
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acp_map::{map_session_update, TurnCtx};

    /// Rejoue les messages d'un outil tels que la CLI les envoie.
    fn play(updates: &[Value]) -> Vec<Vec<Value>> {
        let mut ctx = TurnCtx::default();
        updates
            .iter()
            .enumerate()
            .map(|(rang, update)| {
                let mut update = update.clone();
                update["toolCallId"] = json!("call_1");
                update["sessionUpdate"] = json!(if rang == 0 { "tool_call" } else { "tool_call_update" });
                map_session_update(&update, &mut ctx)
            })
            .collect()
    }

    fn text(text: &str) -> Value {
        json!([{"type": "content", "content": {"type": "text", "text": text}}])
    }

    fn last_row(steps: &[Vec<Value>]) -> Value {
        let row = steps.iter().flatten().rev().find(|event| event["kind"] == "tool_update");
        row.expect("une rangée d'outil").clone()
    }

    fn edits(steps: &[Vec<Value>]) -> Vec<Value> {
        steps.iter().flatten().filter(|event| event["kind"] == "edit").cloned().collect()
    }

    fn bash(command: &str, output: &str, exit: Value) -> Vec<Vec<Value>> {
        play(&[
            json!({"title":"bash","kind":"execute","status":"pending","rawInput":{"cwd":"/p"}}),
            json!({"title":command,"kind":"execute","status":"in_progress",
                "rawInput":{"command":command,"description":"Attendre","cwd":"/p"}}),
            json!({"title":command,"status":"completed","content":text(output),
                "rawOutput":{"output":output,"metadata":{"output":"debut\n","exit":exit,"truncated":false}}}),
        ])
    }

    #[test]
    fn une_commande_arretee_ne_se_dit_pas_reussie() {
        let said = "debut\n\n\n<shell_metadata>\nUser aborted the command\n</shell_metadata>";
        let row = last_row(&bash("echo debut; sleep 78", said, Value::Null));
        assert_eq!(row["status"], "cancelled");
        assert_eq!(row["output"], "debut\n");
        // ancien nom du bloc, et commande qui n'avait rien écrit
        let said = "(no output)\n\n<bash_metadata>\nUser aborted the command\n</bash_metadata>";
        let row = last_row(&bash("sleep 78", said, Value::Null));
        assert_eq!((&row["status"], &row["output"]), (&json!("cancelled"), &json!("")));
    }

    #[test]
    fn une_commande_trop_longue_dit_son_delai() {
        let said = |ms: &str| {
            format!(
                "debut\n\n\n<shell_metadata>\nshell tool terminated command after exceeding timeout {ms} ms. If this \
                 command is expected to take longer and is not waiting for interactive input, retry with a larger \
                 timeout value in milliseconds.\n</shell_metadata>"
            )
        };
        for (ms, words) in [("800", "800 ms"), ("90000", "90 s"), ("120000", "2 min")] {
            let row = last_row(&bash("echo debut; sleep 900", &said(ms), Value::Null));
            assert_eq!(row["status"], "failed", "{ms}");
            assert_eq!(row["output"], format!("debut\nCommande arrêtée : délai dépassé ({words})."), "{ms}");
        }
    }

    #[test]
    fn une_commande_muette_n_a_pas_de_sortie() {
        let row = last_row(&bash("grep absent a.txt", "(no output)", json!(1)));
        assert_eq!((&row["output"], &row["exitCode"]), (&json!(""), &json!(1)));
        // le texte d'une commande qui parle de ces balises reste le sien
        let said = "echo '<shell_metadata>'\nfin\n";
        assert_eq!(last_row(&bash("cat a.sh", said, json!(0)))["output"], said);
    }

    #[test]
    fn un_fichier_ecrit_devient_une_modification() {
        let dossier = tempfile::tempdir().unwrap();
        let chemin = dossier.path().join("note.md");
        let chemin = chemin.to_str().unwrap();
        let ecrit = |existait: bool| {
            play(&[
                json!({"title":"write","kind":"edit","status":"pending","rawInput":{}}),
                json!({"title":"write","kind":"edit","status":"in_progress",
                    "rawInput":{"filePath":chemin,"content":"un\ndeux\n"}}),
                json!({"title":"note.md","status":"completed","content":text("Wrote file successfully."),
                    "rawOutput":{"output":"Wrote file successfully.",
                        "metadata":{"diagnostics":{},"filepath":chemin,"exists":existait,"truncated":false}}}),
            ])
        };
        let steps = ecrit(false);
        assert_eq!(edits(&steps), vec![json!({"kind":"edit","files":[chemin],
            "snippets":{chemin:{"change":"add","newText":"un\ndeux\n"}}})]);
        assert_eq!(last_row(&steps)["output"], "Wrote file successfully.");

        std::fs::write(chemin, "vieux\n").unwrap();
        assert_eq!(edits(&ecrit(true)), vec![json!({"kind":"edit","files":[chemin],
            "snippets":{chemin:{"oldText":"vieux\n","newText":"un\ndeux\n"}}})]);

        // OpenCode avait déjà écrit quand son message est arrivé : le fichier
        // était neuf, il le dit ; sinon l'avant est inconnu, et git le sait.
        std::fs::write(chemin, "un\ndeux\n").unwrap();
        assert_eq!(edits(&ecrit(false))[0]["snippets"][chemin], json!({"change":"add","newText":"un\ndeux\n"}));
        assert_eq!(edits(&ecrit(true)), vec![json!({"kind":"edit","files":[chemin]})]);
    }

    /// Un chemin relatif ne se lit pas depuis le dossier du serveur.
    #[test]
    fn un_fichier_ecrit_a_un_chemin_relatif_garde_son_vrai_chemin() {
        let steps = play(&[
            json!({"title":"write","kind":"edit","status":"in_progress",
                "rawInput":{"filePath":"Cargo.toml","content":"un\n"}}),
            json!({"status":"completed","rawOutput":{"output":"Wrote file successfully.",
                "metadata":{"filepath":"/p/Cargo.toml","exists":true}}}),
        ]);
        assert_eq!(edits(&steps), vec![json!({"kind":"edit","files":["/p/Cargo.toml"]})]);
    }

    #[test]
    fn un_correctif_nomme_et_montre_ses_fichiers() {
        let head = |path: &str| format!("Index: {path}\n=====\n--- {path}\n+++ {path}\n");
        let patch = "*** Begin Patch\n*** Add File: neuf.txt\n+bonjour\n*** Update File: src/a.txt\n@@\n un\n-deux\n\
                     +DEUX\n*** Delete File: vieux.txt\n*** Update File: b.txt\n*** Move to: sous/b.txt\n*** End Patch";
        let changed = head("/p/src/a.txt") + "@@ -1,2 +1,2 @@\n un\n-deux\n+DEUX\n";
        let moved = head("/p/b.txt") + "@@ -1,1 +1,1 @@\n-x\n+y\n";
        let said = "Success. Updated the following files:\nA neuf.txt\nM src/a.txt\nD vieux.txt\nM sous/b.txt";
        let steps = play(&[
            json!({"title":"apply_patch","kind":"edit","status":"pending","rawInput":{}}),
            json!({"title":"apply_patch","kind":"edit","status":"in_progress","rawInput":{"patchText":patch}}),
            json!({"title":said,"status":"completed","content":text(said),"rawOutput":{"output":said,"metadata":{"files":[
                {"filePath":"/p/neuf.txt","type":"add","patch":head("/p/neuf.txt") + "@@ -0,0 +1,1 @@\n+bonjour\n"},
                {"filePath":"/p/src/a.txt","type":"update","patch":changed},
                {"filePath":"/p/vieux.txt","type":"delete","patch":head("/p/vieux.txt") + "@@ -1,2 +0,0 @@\n-adieu\n-toi\n"},
                {"filePath":"/p/b.txt","type":"move","movePath":"/p/sous/b.txt","patch":moved},
            ]}}}),
        ]);
        for step in &steps[1..] {
            let row = last_row(std::slice::from_ref(step));
            assert_eq!((&row["name"], &row["detail"]), (&json!("apply_patch"), &json!("neuf.txt, a.txt, vieux.txt")));
        }
        assert_eq!(last_row(&steps)["output"], said, "aucun diff recopié dans la sortie");
        assert_eq!(edits(&steps), vec![json!({
            "kind":"edit",
            "files":["/p/neuf.txt","/p/src/a.txt","/p/vieux.txt","/p/sous/b.txt"],
            "snippets":{
                "/p/neuf.txt":{"change":"add","newText":"bonjour\n"},
                "/p/src/a.txt":{"unified":changed},
                "/p/vieux.txt":{"change":"delete","oldText":"adieu\ntoi\n","newText":""},
                "/p/sous/b.txt":{"unified":moved,"from":"/p/b.txt"},
            },
        })]);
    }

    #[test]
    fn un_long_correctif_se_demande_a_git() {
        let long = "+ligne\n".repeat(SNIPPET_MAX);
        for (kind, left) in [
            ("add", json!({"change":"add"})), ("delete", json!({"change":"delete"})), ("update", json!({})),
        ] {
            let file = diff(&json!({"filePath":"/p/a","type":kind,"patch":format!("@@ -1 +1 @@\n{long}")})).unwrap();
            assert_eq!(file["snippet"], left, "{kind}");
        }
    }

    #[test]
    fn un_fichier_sans_retour_final_le_reste() {
        assert_eq!(lines_of("@@ -0,0 +1,2 @@\n+a\n+b\n\\ No newline at end of file\n", '+'), "a\nb");
    }

    fn interrompu(sortie: &str) -> Value {
        json!({"title":"bash","kind":"execute","status":"failed","content":text("Tool execution aborted"),
            "rawOutput":{"error":"Tool execution aborted","metadata":{"output":sortie,"interrupted":true}}})
    }

    /// Le flux du modèle s'est coupé, ou la personne a dit Stop, pendant qu'il
    /// écrivait la commande : rien n'a tourné, rien n'a échoué.
    #[test]
    fn un_appel_jamais_fini_d_ecrire_ne_laisse_pas_de_rangee() {
        let steps = play(&[
            json!({"title":"bash","kind":"execute","status":"pending","rawInput":{"cwd":"/p"}}),
            interrompu(""),
        ]);
        assert_eq!(steps, [vec![json!({"kind":"drafting","tool":"bash"})], vec![]]);
    }

    /// Il tournait : la rangée le dit arrêté, avec ce qu'il avait écrit.
    #[test]
    fn un_outil_interrompu_garde_sa_sortie_sans_la_phrase_du_modele() {
        let steps = play(&[
            json!({"title":"bash","kind":"execute","status":"pending","rawInput":{"cwd":"/p"}}),
            json!({"title":"bash","status":"in_progress","rawInput":{"command":"python fit.py"},"content":text("époque 1\n")}),
            interrompu("époque 1\n"),
        ]);
        let row = last_row(&steps);
        assert_eq!((&row["status"], &row["output"]), (&json!("cancelled"), &json!("époque 1\n")));
    }

    #[test]
    fn un_outil_inconnu_a_echoue_sous_le_nom_demande() {
        let refus = "Model tried to call unavailable tool 'list'. Available tools: bash, edit.";
        let steps = play(&[
            json!({"title":"list","kind":"other","status":"pending","rawInput":{}}),
            json!({"title":"invalid","kind":"other","status":"in_progress","rawInput":{"tool":"list","error":refus}}),
            json!({"title":"Invalid Tool","status":"completed","content":text(refus),"rawOutput":{"output":refus}}),
        ]);
        let row = last_row(&steps);
        assert_eq!((&row["name"], &row["status"]), (&json!("list"), &json!("failed")));
        assert_eq!((&row["output"], row.get("detail")), (&json!(refus), None));
    }

    #[test]
    fn la_liste_de_taches_n_est_pas_une_rangee() {
        let steps = play(&[
            json!({"title":"todowrite","kind":"other","status":"pending","rawInput":{}}),
            json!({"title":"todowrite","kind":"other","status":"in_progress","rawInput":{"todos":[
                {"content":"Lire","status":"completed","priority":"high","id":"1"},
                {"content":"Écrire","status":"in_progress","priority":"low","id":"2"},
                {"content":"Vérifier","status":"pending"}]}}),
            json!({"title":"2 todos","status":"completed","content":text("[…]"),"rawOutput":{"output":"[…]"}}),
        ]);
        let list = json!({"kind":"todos","items":[
            {"text":"Lire","completed":true,"active":false},
            {"text":"Écrire","completed":false,"active":true},
            {"text":"Vérifier","completed":false,"active":false},
        ]});
        assert_eq!(steps, [vec![json!({"kind":"drafting","tool":"todowrite"})], vec![], vec![list]]);
    }

    #[test]
    fn le_rapport_d_un_sous_agent_se_lit_sans_ses_balises() {
        let said = "<task id=\"ses_1\" state=\"completed\">\n<task_result>\nBonjour du **sous-agent**.\n</task_result>\n</task>";
        let steps = play(&[
            json!({"title":"task","kind":"think","status":"pending","rawInput":{}}),
            json!({"title":"Chercher","kind":"think","status":"in_progress",
                "rawInput":{"description":"Chercher","prompt":"Dis bonjour","subagent_type":"general"}}),
            json!({"title":"Chercher","status":"completed","content":text(said),"rawOutput":{"output":said}}),
        ]);
        let row = last_row(&steps);
        assert_eq!((&row["name"], &row["detail"]), (&json!("task"), &json!("Chercher")));
        assert_eq!(row["output"], "Bonjour du **sous-agent**.");
    }
}
