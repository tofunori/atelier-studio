//! Ce que montre une demande d'accord de Codex.

use crate::codex_parse::script;
use crate::outil_mcp::{permettre, Appel, DETAIL_MAX, UNE_FOIS};
use crate::tool_output::shortened;
use serde_json::{json, Value};

const REASON_MAX: usize = 300;
/// Au-delà, la carte ne donne que le nom des fichiers.
const PREVIEW_MAX: usize = 24 * 1024;
pub(crate) const ALLOW_ONCE: &str = "allow_once";

/// L'outil MCP dont Codex demande l'accord. Une question que pose un serveur
/// passe par la même méthode, sans cette marque.
pub(crate) fn mcp_call<'a>(method: &str, params: &'a Value) -> Option<Appel<'a>> {
    let meta = &params["_meta"];
    if method != "mcpServer/elicitation/request" || meta["codex_approval_kind"] != "mcp_tool_call" {
        return None;
    }
    Some(Appel::new(params["serverName"].as_str()?, meta["tool_name"].as_str()?, &meta["tool_params"]))
}

/// Réponses à l'accord d'un outil MCP. Codex saurait retenir un « toujours »,
/// mais pas le rendre : c'est Atelier qui le garde.
fn choices(appel: &Appel) -> Vec<Value> {
    let once = json!({"optionId": ALLOW_ONCE, "label": "Autoriser", "description": UNE_FOIS, "kind": "allow_once"});
    let mut choices = permettre(once, Some(appel.toujours().unwrap_or_else(|| appel.toujours_tout())));
    choices.extend([
        json!({"optionId": "deny", "label": "Refuser", "description": "Codex continue sans cet outil", "kind": "reject_once"}),
        json!({"optionId": "deny_stop", "label": "Refuser et arrêter", "description": "Arrête le tour en cours",
               "kind": "reject_always", "cancelTurn": true}),
    ]);
    choices
}

/// Carte d'une demande, `None` si la méthode n'en est pas une. `changes`, `cwd`
/// et `subAgent` y sont joints en chemin : Codex ne donne que l'item.
pub fn approval_spec(method: &str, params: &Value) -> Option<Value> {
    let text = |key: &str| params[key].as_str().unwrap_or_default();
    let mcp = mcp_call(method, params);
    // Ce qu'on accorde en plus se lit avant la raison : la carte la coupe.
    let mut reasons = Vec::new();
    let sub_agent = params["subAgent"] == true;
    if sub_agent {
        reasons.push("Demandé par un sous-agent".to_string());
    }
    let mut preview = Vec::new();
    let (title, detail) = match method {
        "item/commandExecution/requestApproval" | "execCommandApproval" => {
            reasons.extend(permissions(&params["additionalPermissions"]));
            let network = &params["networkApprovalContext"];
            if let Some(host) = network["host"].as_str() {
                ("Accès au réseau", format!("{host} ({})", network["protocol"].as_str().unwrap_or("?")))
            } else if text("kind") == "writeStdin" {
                ("Saisie dans un terminal", text("command").to_string())
            } else {
                ("Exécution de commande", script(text("command")))
            }
        }
        "item/fileChange/requestApproval" | "applyPatchApproval" => {
            if let Some(root) = params["grantRoot"].as_str() {
                reasons.push(format!("Écrire dans {root} jusqu’à la fin de la session"));
            }
            let files = files(params);
            preview = previews(&files);
            ("Modification de fichiers", files.iter().map(File::label).collect::<Vec<_>>().join("\n"))
        }
        "item/permissions/requestApproval" => {
            ("Permissions additionnelles", permissions(&params["permissions"]).join("\n"))
        }
        _ if mcp.is_some() => ("", String::new()),
        _ => return None,
    };
    let mut spec = json!({
        "interactionType": "approval",
        "title": title,
        "detail": shortened(&detail, DETAIL_MAX),
        "itemId": params["itemId"],
        "freeIn": ["bypassPermissions"],
    });
    reasons.push(text("reason").trim().to_string());
    reasons.retain(|reason| !reason.is_empty());
    if !reasons.is_empty() {
        spec["reason"] = json!(reasons.join(" · ").chars().take(REASON_MAX).collect::<String>());
    }
    if !preview.is_empty() {
        spec["preview"] = json!(preview);
    }
    if sub_agent {
        spec["subAgent"] = json!(true);
    }
    if let Some(appel) = mcp {
        appel.decrire(&mut spec);
        spec["choices"] = json!(choices(&appel));
        let mut free = appel.libre_en();
        if free.contains(&"acceptEdits") {
            // « Auto » vaut « Éditions auto » chez Codex.
            free.push("auto");
        }
        spec["freeIn"] = json!(free);
        spec["coveredBy"] = json!([appel.regle()]);
    }
    Some(spec)
}

struct File<'a> {
    path: &'a str,
    moved_to: Option<&'a str>,
    change: &'a Value,
}

impl File<'_> {
    fn label(&self) -> String {
        match self.moved_to {
            Some(target) => format!("{} → {target}", self.path),
            None => self.path.to_string(),
        }
    }
}

/// Les fichiers touchés, nommés depuis le dossier du projet.
fn files(params: &Value) -> Vec<File<'_>> {
    let cwd = params["cwd"].as_str().unwrap_or_default().trim_end_matches('/');
    let local = |path| local_path(path, cwd);
    let changes = params["changes"].as_array().into_iter().flatten();
    changes
        .filter_map(|change| {
            Some(File {
                path: change["path"].as_str().map(local)?,
                moved_to: change["kind"]["move_path"].as_str().map(local),
                change,
            })
        })
        .collect()
}

fn local_path<'a>(path: &'a str, cwd: &str) -> &'a str {
    let inside = path.strip_prefix(cwd).filter(|_| !cwd.is_empty());
    inside.and_then(|rest| rest.strip_prefix('/')).unwrap_or(path)
}

fn previews(files: &[File]) -> Vec<Value> {
    let mut room = PREVIEW_MAX;
    files
        .iter()
        .filter_map(|file| {
            let (before, after) = both_sides(file.change)
                .unwrap_or_else(|| touched_passages(file.change["diff"].as_str().unwrap_or_default()));
            room = room.checked_sub(before.len() + after.len())?;
            Some(json!({"path": file.moved_to.unwrap_or(file.path), "oldText": before, "newText": after}))
        })
        .collect()
}

/// Avant et après d'un fichier créé ou supprimé : Codex en donne le contenu à
/// la place d'un diff.
pub fn both_sides(change: &Value) -> Option<(String, String)> {
    let content = change["diff"].as_str()?.to_string();
    match change["kind"]["type"].as_str()? {
        "add" => Some((String::new(), content)),
        "delete" => Some((content, String::new())),
        _ => None,
    }
}

/// Avant et après des seuls passages que touche un diff unifié.
fn touched_passages(diff: &str) -> (String, String) {
    let (mut before, mut after) = (String::new(), String::new());
    for line in diff.lines() {
        let first = before.is_empty() && after.is_empty();
        let (text, removed, added) = match line.chars().next() {
            Some('@') if !first => ("⋯", true, true),
            Some(' ') => (&line[1..], true, true),
            Some('-') => (&line[1..], true, false),
            Some('+') => (&line[1..], false, true),
            _ => continue,
        };
        for (side, _) in [(&mut before, removed), (&mut after, added)].into_iter().filter(|side| side.1) {
            side.push_str(text);
            side.push('\n');
        }
    }
    (before, after)
}

/// Ce qu'une demande ajoute aux droits, en clair. Ce qu'on ne reconnaît pas se
/// montre tel quel : rien ne doit s'accorder sans se lire.
fn permissions(profile: &Value) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    let mut say = |line: String| {
        if !lines.contains(&line) {
            lines.push(line);
        }
    };
    match &profile["network"] {
        Value::Null => {}
        network if *network == json!({"enabled": true}) => say("Accès au réseau".into()),
        network if network["enabled"].is_null() || network["enabled"] == false => {}
        network => say(network.to_string()),
    }
    let access = |mode: &str, path: &str| match mode {
        "read" => Some(format!("Lire {path}")),
        "write" => Some(format!("Écrire dans {path}")),
        _ => None,
    };
    let files = &profile["fileSystem"];
    for mode in ["read", "write"] {
        for path in files[mode].as_array().into_iter().flatten() {
            say(path.as_str().and_then(|path| access(mode, path)).unwrap_or_else(|| path.to_string()));
        }
    }
    for entry in files["entries"].as_array().into_iter().flatten() {
        let path = entry["path"]["path"].as_str().or(entry["path"]["pattern"].as_str());
        let mode = entry["access"].as_str().unwrap_or_default();
        say(path.and_then(|path| access(mode, path)).unwrap_or_else(|| entry.to_string()));
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    use atelier_protocol::outils_atelier::{LIRE, TOUJOURS_ICI};

    const FILES: &str = "item/fileChange/requestApproval";
    const COMMAND: &str = "item/commandExecution/requestApproval";

    /// Forme exacte de la CLI 0.180.0, avec ce que le tour y joint.
    #[test]
    fn une_modification_nomme_ses_fichiers_et_montre_ce_qui_change() {
        let spec = approval_spec(FILES, &json!({
            "threadId": "s", "turnId": "t", "itemId": "p1", "reason": null, "grantRoot": null,
            "cwd": "/Users/moi/projet",
            "changes": [
                {"path": "/Users/moi/projet/a.py", "kind": {"type": "update", "move_path": null},
                 "diff": "@@ -2,3 +2,3 @@\n deux\n-trois\n+TROIS\n quatre\n@@ -24,2 +24,3 @@\n vingt-quatre\n+et demi\n"},
                {"path": "/Users/moi/projet/b.md", "kind": {"type": "update", "move_path": "/Users/moi/projet/notes/b.md"},
                 "diff": "@@ -1 +1 @@\n-un\n+UN\n\n\nMoved to: /Users/moi/projet/notes/b.md"},
                {"path": "/Users/moi/projet/neuf.md", "kind": {"type": "add"}, "diff": "bonjour\n"},
                {"path": "/Users/moi/projet-voisin/vieux.txt", "kind": {"type": "delete"}, "diff": "adieu\n"},
            ],
        })).unwrap();
        assert_eq!(spec["title"], "Modification de fichiers");
        assert_eq!(spec["detail"], "a.py\nb.md → notes/b.md\nneuf.md\n/Users/moi/projet-voisin/vieux.txt");
        assert_eq!(spec["itemId"], "p1");
        assert!(spec["reason"].is_null());
        assert_eq!(spec["preview"], json!([
            {"path": "a.py", "oldText": "deux\ntrois\nquatre\n⋯\nvingt-quatre\n",
             "newText": "deux\nTROIS\nquatre\n⋯\nvingt-quatre\net demi\n"},
            {"path": "notes/b.md", "oldText": "un\n", "newText": "UN\n"},
            {"path": "neuf.md", "oldText": "", "newText": "bonjour\n"},
            {"path": "/Users/moi/projet-voisin/vieux.txt", "oldText": "adieu\n", "newText": ""},
        ]));
    }

    #[test]
    fn un_fichier_trop_long_garde_son_nom_sur_la_carte() {
        let spec = approval_spec(FILES, &json!({"changes": [
            {"path": "gros.csv", "kind": {"type": "add"}, "diff": "x".repeat(PREVIEW_MAX + 1)},
            {"path": "petit.md", "kind": {"type": "add"}, "diff": "x"},
        ]})).unwrap();
        assert_eq!(spec["detail"], "gros.csv\npetit.md");
        assert_eq!(spec["preview"], json!([{"path": "petit.md", "oldText": "", "newText": "x"}]));
    }

    #[test]
    fn une_commande_se_lit_sans_son_shell_et_dit_pourquoi() {
        let spec = approval_spec(COMMAND, &json!({
            "kind": "command", "itemId": "c", "cwd": "/p", "command": "/bin/bash -lc 'touch /etc/x'",
            "reason": "Créer ce fichier hors du projet ?",
            "additionalPermissions": {"network": {"enabled": true}, "fileSystem": null},
        })).unwrap();
        assert_eq!(spec["title"], "Exécution de commande");
        assert_eq!(spec["detail"], "touch /etc/x");
        assert_eq!(spec["reason"], "Accès au réseau · Créer ce fichier hors du projet ?");
    }

    /// « clients should render a network-specific prompt and not rely on
    /// command being a user-meaningful shell command preview ».
    #[test]
    fn un_acces_au_reseau_et_une_saisie_ne_se_disent_pas_commande() {
        let carte = |params: Value| {
            let spec = approval_spec(COMMAND, &params).unwrap();
            (spec["title"].as_str().unwrap().to_string(), spec["detail"].as_str().unwrap().to_string())
        };
        assert_eq!(
            carte(json!({"networkApprovalContext": {"host": "pypi.org", "protocol": "https"}, "command": "curl"})),
            ("Accès au réseau".into(), "pypi.org (https)".into())
        );
        assert_eq!(
            carte(json!({"kind": "writeStdin", "command": "oui\n"})),
            ("Saisie dans un terminal".into(), "oui\n".into())
        );
    }

    #[test]
    fn des_droits_en_plus_se_lisent_en_clair() {
        let spec = approval_spec("item/permissions/requestApproval", &json!({
            "itemId": "d", "reason": "Télécharger les données",
            "permissions": {"network": {"enabled": true}, "fileSystem": {
                "read": ["/a"], "write": ["/b"],
                "entries": [
                    {"path": {"type": "path", "path": "/b"}, "access": "write"},
                    {"path": {"type": "glob_pattern", "pattern": "/c/*.nc"}, "access": "read"},
                    {"path": {"type": "special", "value": {"kind": "root"}}, "access": "write"},
                ],
            }},
        })).unwrap();
        assert_eq!(spec["title"], "Permissions additionnelles");
        let lines: Vec<&str> = spec["detail"].as_str().unwrap().lines().collect();
        assert_eq!(lines[..4], ["Accès au réseau", "Lire /a", "Écrire dans /b", "Lire /c/*.nc"]);
        assert!(lines[4].contains("root") && lines[4].contains("write"), "l'inconnu ne se cache pas : {}", lines[4]);
        assert_eq!(spec["reason"], "Télécharger les données");
        assert!(approval_spec("item/tool/requestUserInput", &json!({})).is_none());
    }

    /// Trame de la CLI 0.180.0.
    fn elicitation(tool: &str, tool_params: Value) -> Value {
        json!({
            "threadId": "s", "turnId": "t", "serverName": "atelier-sessions", "environmentId": null, "mode": "form",
            "_meta": {"codex_approval_kind": "mcp_tool_call", "persist": ["session", "always"], "tool_name": tool,
                      "tool_params": tool_params, "tool_params_display": []},
            "message": format!("Allow the atelier-sessions MCP server to run tool \"{tool}\"?"),
            "requestedSchema": {"type": "object", "properties": {}},
        })
    }

    #[test]
    fn un_outil_mcp_dit_ce_qu_il_va_faire() {
        let method = "mcpServer/elicitation/request";
        let read = approval_spec(method, &elicitation("atelier_docx", json!({"action": "read", "path": "a.docx"}))).unwrap();
        assert_eq!(read["interactionType"], "approval");
        assert_eq!((&read["title"], &read["detail"]), (&json!("Outil d'Atelier"), &json!("Documents Word · a.docx")));
        assert_eq!((&read["choices"][0]["grants"], &read["choices"][1]["optionId"]), (&json!({"rules": [LIRE]}), &json!(ALLOW_ONCE)));

        let mut params = elicitation("atelier_python", json!({"action": "run", "code": "print(1)", "purpose": "Essai"}));
        params["subAgent"] = json!(true);
        let run = approval_spec(method, &params).unwrap();
        assert_eq!((&run["title"], &run["detail"]), (&json!("Exécution de Python"), &json!("print(1)")));
        assert_eq!(run["reason"], "Demandé par un sous-agent · Essai");
        let choices = run["choices"].as_array().unwrap();
        assert_eq!(choices.iter().map(|c| c["label"].as_str().unwrap()).collect::<Vec<_>>(),
            ["Autoriser", "Oui, et ne plus demander pour Python", "Refuser", "Refuser et arrêter"]);
        assert_eq!(choices[1]["optionId"], TOUJOURS_ICI);
        assert_eq!(choices[1]["grants"], json!({"rules": ["mcp__atelier-sessions__atelier_python"]}));
    }

    #[test]
    fn une_question_d_un_serveur_mcp_n_est_pas_un_accord() {
        let params = json!({"serverName": "zotero", "mode": "form", "message": "Quelle collection ?",
            "requestedSchema": {"type": "object", "properties": {"nom": {"type": "string"}}}});
        assert!(approval_spec("mcpServer/elicitation/request", &params).is_none());
    }
}
