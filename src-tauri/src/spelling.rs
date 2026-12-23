//! Orthographe : le correcteur du Mac, pour le menu du clic droit de l'éditeur
//! Word. Ce menu remplace celui du système, qui propose des corrections ; il
//! les demande donc ici. Sous Linux la vue web ne corrige pas : rien à offrir.

use std::sync::mpsc;
use tauri::AppHandle;

/// Un mot mal écrit : sa place dans le texte reçu (unités UTF-16, celles de
/// JavaScript comme de NSString) et ce que le système mettrait à la place.
#[derive(serde::Serialize)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub struct Misspelling {
    start: usize,
    end: usize,
    guesses: Vec<String>,
}

#[cfg(target_os = "macos")]
mod native {
    use super::Misspelling;
    use objc2_app_kit::NSSpellChecker;
    use objc2_foundation::NSString;

    /// Au-delà, le menu devient une liste.
    const GUESSES: usize = 5;

    pub fn check(text: &str, start: usize, end: usize) -> Option<Misspelling> {
        let text = NSString::from_str(text);
        // Hors du texte, AppKit lève une exception, et l'app tombe.
        if start >= end || end > text.length() {
            return None;
        }
        let checker = NSSpellChecker::sharedSpellChecker();
        // La recherche va au bout du texte puis reprend au début : seul compte
        // ce qu'elle trouve dans le mot.
        let found = checker.checkSpellingOfString_startingAt(&text, start as isize);
        if found.length == 0 || !(start..end).contains(&found.location) {
            return None;
        }
        let language = checker.languageForWordRange_inString_orthography(found, &text, None);
        let guesses = checker
            .guessesForWordRange_inString_language_inSpellDocumentWithTag(found, &text, language.as_deref(), 0)
            .map(|list| list.iter().take(GUESSES).map(|word| word.to_string()).collect())
            .unwrap_or_default();
        Some(Misspelling { start: found.location, end: found.location + found.length, guesses })
    }

    pub fn learn(word: &str) {
        NSSpellChecker::sharedSpellChecker().learnWord(&NSString::from_str(word));
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    use super::Misspelling;

    pub fn check(_text: &str, _start: usize, _end: usize) -> Option<Misspelling> {
        None
    }

    pub fn learn(_word: &str) {}
}

/// Le mot entre `start` et `end` est-il mal écrit ? `text` est ce qui l'entoure :
/// le système y reconnaît la langue.
#[tauri::command]
pub async fn spelling_check(
    app: AppHandle,
    text: String,
    start: usize,
    end: usize,
) -> Result<Option<Misspelling>, String> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(native::check(&text, start, end));
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())
}

/// « Ajouter au dictionnaire » : celui du système, commun à toutes les apps.
#[tauri::command]
pub async fn spelling_learn(app: AppHandle, word: String) -> Result<(), String> {
    app.run_on_main_thread(move || native::learn(&word)).map_err(|e| e.to_string())
}
