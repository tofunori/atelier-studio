//! ESSAI TEMPORAIRE (Mac de la CI), retiré avant la PR : reçoit des ordres
//! par un fichier et note les réponses, faute de WebDriver pour WKWebView.
use std::io::Write;
use tauri::{AppHandle, Manager};

const ORDRES: &str = "/tmp/atelier-essai.cmd";
const NOTES: &str = "/tmp/atelier-essai.log";

pub fn install(app: &AppHandle) {
    note(format!("lancement, pid {}", std::process::id()));
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(150));
        let Ok(ordres) = std::fs::read_to_string(ORDRES) else {
            continue;
        };
        let _ = std::fs::remove_file(ORDRES);
        for ordre in ordres.lines() {
            if let Some(js) = ordre.strip_prefix("js ") {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.eval(format!(
                        "(async () => ({js}))().then((v) => 'js ' + JSON.stringify(v), (e) => 'js erreur ' + e).then((texte) => window.__TAURI_INTERNALS__.invoke('essai_note', {{ texte }}))"
                    ));
                }
            } else if let Some(reste) = ordre.strip_prefix("envoie ") {
                let (cible, titre) = reste.split_once(' ').unwrap_or((reste, "Essai"));
                let reponse = tauri::async_runtime::block_on(crate::notifications::notification_send(
                    app.clone(),
                    titre.into(),
                    "Corps de l’essai".into(),
                    cible.into(),
                ));
                note(format!("envoi « {cible} » : {reponse:?}"));
            } else if ordre == "quitte" {
                note("sortie demandée".into());
                app.exit(0);
            }
        }
    });
}

#[tauri::command]
pub fn essai_note(texte: String) {
    note(texte);
}

fn note(texte: String) {
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(NOTES) {
        let _ = writeln!(file, "{texte}");
    }
}
