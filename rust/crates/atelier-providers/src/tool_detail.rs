//! Ce que vise un outil, en une ligne courte : la rangée du chat, l'iPhone et
//! la provenance d'une figure la montrent à côté du nom de l'outil.

use crate::tool_output::last_bytes;
use serde_json::Value;

const LINE_MAX: usize = 80;
const PATH_MAX: usize = 60;

/// Première ligne d'un texte.
pub(crate) fn first_line(text: &str) -> String {
    text.lines().next().unwrap_or("").chars().take(LINE_MAX).collect()
}

/// La fin d'un long chemin : c'est elle qui nomme le fichier.
pub(crate) fn short_path(path: &str) -> String {
    if path.len() <= PATH_MAX {
        return path.to_string();
    }
    format!("…{}", last_bytes(path, PATH_MAX - 1))
}

/// Ce que disent les arguments d'un outil, quel que soit l'agent. Une commande
/// se dit par sa description, une recherche par ce qu'elle cherche plutôt que
/// par l'endroit.
pub(crate) fn target(input: &Value) -> Option<String> {
    let said = |keys: &[&str]| {
        keys.iter().find_map(|key| input.get(key)?.as_str()).map(str::trim).filter(|text| !text.is_empty())
    };
    if let Some(command) = said(&["command"]) {
        return Some(first_line(said(&["description"]).unwrap_or(command)));
    }
    said(&["pattern", "query"])
        .map(first_line)
        .or_else(|| said(&["file_path", "filePath", "path", "target_file", "target_directory"]).map(short_path))
        .or_else(|| said(&["url", "description"]).map(first_line))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn un_long_chemin_accentue_se_raccourcit_sans_se_casser() {
        let chemin = "/Users/quelqu'un/Documents/été/données/".to_string() + &"é".repeat(40) + "/tracé.py";
        let court = short_path(&chemin);
        assert!(court.starts_with('…') && court.ends_with("/tracé.py"), "{court}");
        assert!(court.len() <= PATH_MAX + 3, "{court}");
        assert_eq!(short_path("/p/a.py"), "/p/a.py");
    }

    #[test]
    fn la_cible_d_un_outil_se_lit_dans_ses_arguments() {
        for (input, dit) in [
            (json!({"command": "python fit.py\necho fini"}), Some("python fit.py")),
            (json!({"command": "python fit.py", "description": "Ajuste le modèle"}), Some("Ajuste le modèle")),
            (json!({"pattern": "albédo", "path": "/p"}), Some("albédo")),
            (json!({"query": "albédo de la neige"}), Some("albédo de la neige")),
            (json!({"filePath": "/p/a.md", "content": "…"}), Some("/p/a.md")),
            (json!({"url": "https://exemple.ca", "format": "text"}), Some("https://exemple.ca")),
            (json!({"description": "Chercher", "prompt": "…"}), Some("Chercher")),
            // le dossier de travail n'est pas une cible
            (json!({"cwd": "/p"}), None),
            (json!({}), None),
            (json!("texte"), None),
        ] {
            assert_eq!(target(&input).as_deref(), dit, "{input}");
        }
    }
}
