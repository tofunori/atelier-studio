//! Mises à jour d'Atelier (2026-11-24) : vérifie la dernière release GitHub,
//! télécharge le paquet signé, l'installe et redémarre.
//!
//! Tout passe par `tauri-plugin-updater` piloté depuis Rust (règle
//! Rust-first) : l'interface n'appelle que les commandes de ce module.
//! - macOS : remplace `Atelier.app` par `Atelier.app.tar.gz` de la release ;
//! - Linux AppImage : réécrit l'AppImage en place ;
//! - Linux .deb : `pkexec dpkg -i` (le système demande le mot de passe).
//!
//! Le manifeste `latest.json` est assemblé par `.github/workflows/release.yml`
//! (`scripts/updater-manifest.sh`) ; la signature de chaque paquet est
//! vérifiée contre la clé publique de `tauri.conf.json` avant installation.

use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Page des versions : repli « Télécharger » quand l'installation échoue.
pub const RELEASES_URL: &str = "https://github.com/tofunori/atelier-studio/releases/latest";
pub const PROGRESS_EVENT: &str = "atelier-update-progress";
pub const INSTALLING_EVENT: &str = "atelier-update-installing";
const READY_EVENT: &str = "atelier-update-ready";
const MAIN_WINDOW: &str = "main";

/// Vérification automatique : seulement dans les builds de release (variable
/// posée par release.yml à la compilation). Les builds locaux (relance
/// depuis main) ne proposent pas d'écraser l'app par la release ; le bouton
/// « Rechercher » des réglages marche partout. `ATELIER_UPDATE_CHECK=1` force
/// la vérification automatique pour un essai.
fn auto_check_enabled(release_build: bool, forced: Option<&str>) -> bool {
    match forced.map(str::trim) {
        Some("1") | Some("true") => true,
        Some("0") | Some("false") => false,
        _ => release_build,
    }
}

#[derive(Default)]
pub struct PendingUpdate {
    available: Mutex<Option<Update>>,
    gate: InstallGate,
}

// Une seule opération peut installer une version. L'autorisation doit viser
// cette tentative et arriver après la vérification du paquet signé. Le paquet
// reste dans la tâche de téléchargement et disparaît à tout retour en erreur.
#[derive(Default)]
struct InstallGate(Mutex<Option<Attempt>>);

struct Attempt {
    id: String,
    reply: Option<mpsc::Sender<bool>>,
}

struct Installation<'a> {
    gate: &'a InstallGate,
}

impl InstallGate {
    fn begin(&self, id: &str) -> Result<Installation<'_>, String> {
        let mut current = self.0.lock().map_err(|e| e.to_string())?;
        if current.is_some() || id.is_empty() {
            return Err("installation déjà en cours ou demande invalide".into());
        }
        *current = Some(Attempt {
            id: id.to_owned(),
            reply: None,
        });
        Ok(Installation { gate: self })
    }

    fn answer(&self, id: &str, confirmed: bool) -> Result<(), String> {
        let mut current = self.0.lock().map_err(|e| e.to_string())?;
        let reply = current
            .as_mut()
            .filter(|attempt| attempt.id == id)
            .and_then(|attempt| attempt.reply.take())
            .ok_or("demande d’installation expirée")?;
        reply.send(confirmed).map_err(|e| e.to_string())
    }
}

impl Installation<'_> {
    fn wait_for_reply(&self) -> Result<mpsc::Receiver<bool>, String> {
        let mut current = self.gate.0.lock().map_err(|e| e.to_string())?;
        let (tx, rx) = mpsc::channel();
        current.as_mut().ok_or("installation annulée")?.reply = Some(tx);
        Ok(rx)
    }
}

impl Drop for Installation<'_> {
    fn drop(&mut self) {
        if let Ok(mut current) = self.gate.0.lock() {
            *current = None;
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    current_version: String,
    auto_check: bool,
    releases_url: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    current_version: String,
    notes: Option<String>,
    date: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

#[tauri::command]
pub fn update_status(app: AppHandle) -> UpdateStatus {
    UpdateStatus {
        current_version: app.package_info().version.to_string(),
        auto_check: auto_check_enabled(
            option_env!("ATELIER_RELEASE_BUILD").is_some_and(|v| v == "1"),
            std::env::var("ATELIER_UPDATE_CHECK").ok().as_deref(),
        ),
        releases_url: RELEASES_URL,
    }
}

/// `None` : Atelier est à jour. L'adresse du manifeste peut être remplacée
/// par `ATELIER_UPDATE_ENDPOINT` (essais) : la signature reste vérifiée
/// contre la clé compilée, un faux manifeste ne fait rien installer.
#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
) -> Result<Option<UpdateInfo>, String> {
    let mut builder = app.updater_builder().timeout(Duration::from_secs(30));
    if let Ok(endpoint) = std::env::var("ATELIER_UPDATE_ENDPOINT") {
        let url = endpoint
            .parse()
            .map_err(|e| format!("ATELIER_UPDATE_ENDPOINT : {e}"))?;
        builder = builder.endpoints(vec![url]).map_err(|e| e.to_string())?;
    }
    let update = builder
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let info = update.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        notes: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    });
    *pending.available.lock().map_err(|e| e.to_string())? = update;
    Ok(info)
}

/// Dernière réponse de la fenêtre principale, après la mise à l'abri des
/// documents modifiés pendant le téléchargement.
#[tauri::command]
pub fn update_confirm_install(
    window: tauri::WebviewWindow,
    pending: State<'_, PendingUpdate>,
    request_id: String,
    confirmed: bool,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW {
        return Err("fenêtre non autorisée".into());
    }
    pending.gate.answer(&request_id, confirmed)
}

/// L'interface reste éditable pendant le téléchargement. Ne jamais installer
/// ni lever la garde de sortie sans nouvelle confirmation de cette tentative.
#[tauri::command]
pub async fn update_install(
    app: AppHandle,
    window: tauri::WebviewWindow,
    pending: State<'_, PendingUpdate>,
    request_id: String,
    version: String,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW {
        return Err("fenêtre non autorisée".into());
    }
    let installation = pending.gate.begin(&request_id)?;
    let update = pending
        .available
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .filter(|update| update.version == version)
        .ok_or_else(|| "aucune mise à jour en attente pour cette version".to_string())?;
    let mut downloaded: u64 = 0;
    let mut last_emit: Option<Instant> = None;
    let progress_app = app.clone();
    let bytes = update
        .download(
            move |chunk, total| {
                downloaded += chunk as u64;
                let due = last_emit.is_none_or(|t| t.elapsed() >= Duration::from_millis(100));
                if due || total == Some(downloaded) {
                    last_emit = Some(Instant::now());
                    let _ = progress_app.emit(PROGRESS_EVENT, Progress { downloaded, total });
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    let reply = installation.wait_for_reply()?;
    app.emit_to(MAIN_WINDOW, READY_EVENT, &request_id)
        .map_err(|e| e.to_string())?;
    let confirmed =
        tauri::async_runtime::spawn_blocking(move || reply.recv_timeout(Duration::from_secs(20)))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|_| "délai de confirmation de l’installation dépassé".to_string())?;
    if !confirmed {
        return Err("installation annulée".into());
    }
    let _ = app.emit_to(MAIN_WINDOW, INSTALLING_EVENT, ());
    update.install(bytes).map_err(|e| e.to_string())?;
    if let Some(guard) = app.try_state::<atelier_workspace::QuitGuard>() {
        guard.confirm();
    }
    app.restart();
}

#[tauri::command]
pub fn update_open_releases(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(RELEASES_URL, None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::{auto_check_enabled, InstallGate};
    use std::time::Duration;

    #[test]
    fn final_confirmation_is_single_use_and_bound_to_a_verified_download() {
        let gate = InstallGate::default();
        let install = gate.begin("a").unwrap();
        assert!(gate.begin("b").is_err());
        assert!(gate.answer("a", true).is_err());
        let reply = install.wait_for_reply().unwrap();
        assert!(gate.answer("b", true).is_err());
        gate.answer("a", false).unwrap();
        assert!(!reply.try_recv().unwrap());
        assert!(gate.answer("a", true).is_err());
        drop(install);

        let next = gate.begin("b").unwrap();
        let reply = next.wait_for_reply().unwrap();
        assert!(gate.answer("a", true).is_err());
        gate.answer("b", true).unwrap();
        assert!(reply.try_recv().unwrap());
    }

    #[test]
    fn missing_or_cancelled_reply_releases_the_gate() {
        let gate = InstallGate::default();
        let attempt = gate.begin("slow").unwrap();
        let reply = attempt.wait_for_reply().unwrap();
        assert!(reply.recv_timeout(Duration::ZERO).is_err());
        drop(reply);
        assert!(gate.answer("slow", true).is_err());
        drop(attempt);
        drop(gate.begin("interrupted").unwrap());
        assert!(gate.begin("retry").is_ok());
    }

    #[test]
    fn release_builds_check_by_default() {
        assert!(auto_check_enabled(true, None));
        assert!(!auto_check_enabled(false, None));
    }

    #[test]
    fn environment_forces_either_way() {
        assert!(auto_check_enabled(false, Some("1")));
        assert!(auto_check_enabled(false, Some(" true ")));
        assert!(!auto_check_enabled(true, Some("0")));
        assert!(auto_check_enabled(true, Some("autre")));
    }
}
