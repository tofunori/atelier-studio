//! L'avant et l'après d'un fichier changé, portés par l'événement `edit` : le
//! diff se lit tout de suite, même hors d'un dépôt git.

use serde_json::{json, Value};
use std::path::Path;

/// Plus long texte porté. Au-delà, l'interface demande le diff à git.
pub(crate) const SNIPPET_MAX: usize = 24 * 1024;

/// Un passage remplacé par un autre.
pub(crate) fn replaced(old: &str, new: &str) -> Option<Value> {
    let light = old.len() <= SNIPPET_MAX && new.len() <= SNIPPET_MAX;
    light.then(|| json!({"oldText": old, "newText": new}))
}

/// Un fichier créé.
pub(crate) fn created(text: &str) -> Value {
    if text.len() > SNIPPET_MAX {
        return json!({"change": "add"});
    }
    json!({"change": "add", "newText": text})
}

/// Un fichier écrit en entier. À demander avant l'écriture : l'ancien texte se
/// lit sur le disque.
pub(crate) fn written(path: &str, text: &str) -> Option<Value> {
    let path = Path::new(path);
    if !path.exists() {
        return Some(created(text));
    }
    let short = std::fs::metadata(path).is_ok_and(|file| file.is_file() && file.len() <= SNIPPET_MAX as u64);
    let old = short.then(|| std::fs::read_to_string(path).ok()).flatten()?;
    replaced(&old, text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn un_fichier_ecrit_porte_son_avant_et_son_apres() {
        let dossier = tempfile::tempdir().unwrap();
        let chemin = dossier.path().join("é.md");
        let chemin = chemin.to_str().unwrap();
        assert_eq!(written(chemin, "neuf\n"), Some(json!({"change": "add", "newText": "neuf\n"})));
        std::fs::write(chemin, "vieux\n").unwrap();
        assert_eq!(written(chemin, "neuf\n"), Some(json!({"oldText": "vieux\n", "newText": "neuf\n"})));
        // un dossier n'a pas d'avant
        assert_eq!(written(dossier.path().to_str().unwrap(), "neuf\n"), None);
    }

    #[test]
    fn un_texte_trop_long_ne_se_porte_pas() {
        let long = "a".repeat(SNIPPET_MAX + 1);
        assert_eq!(created(&long), json!({"change": "add"}), "créé se dit quand même");
        assert_eq!(replaced("a", &long), None);
        assert_eq!(replaced(&long, "a"), None);
        let dossier = tempfile::tempdir().unwrap();
        let chemin = dossier.path().join("long.csv");
        std::fs::write(&chemin, &long).unwrap();
        assert_eq!(written(chemin.to_str().unwrap(), "court"), None, "l'ancien texte est trop long");
    }
}
