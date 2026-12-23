//! Notifications du système dont le clic mène quelque part.
//!
//! Le plugin de notification de Tauri envoie, mais sur un ordinateur il ne dit
//! rien du clic : « Réponse terminée » ne ramenait à aucun fil. Atelier parle
//! donc lui-même au système, par le centre de notifications du Mac
//! (`macos_notifications`) ou par D-Bus sous Linux (`linux_notifications`).
//!
//! Chaque envoi porte une **cible**, un texte que seule l'interface comprend
//! (`src/lib/notificationClicks.ts` : un fil, une fiche d'article ; vide quand
//! il suffit de ramener Atelier devant). Au clic, la fenêtre revient au premier
//! plan, la cible est gardée ici et l'interface est prévenue ; elle vient
//! alors la prendre. Un clic qui relance Atelier arrive bien avant que React
//! écoute : la cible l'attend, comme les envois de la file d'`inbox`.

use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

/// Signal « une notification a été cliquée » ; la cible se prend par commande.
pub const EVENT_CLICK: &str = "notification:click";

/// Cible du dernier clic que l'interface n'a pas encore prise. Une seule : de
/// deux clics rapprochés, seul le dernier dit ce qu'on veut voir.
#[derive(Default)]
pub struct ClickState(Mutex<Option<String>>);

impl ClickState {
    fn slot(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn put(&self, target: String) {
        *self.slot() = (!target.is_empty()).then_some(target);
    }

    fn take(&self) -> Option<String> {
        self.slot().take()
    }
}

/// À appeler dans le `setup`, donc avant la fin du lancement : macOS ne remet
/// le clic qui a relancé l'app qu'à un délégué déjà en place.
pub fn install(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let app = app.clone();
        crate::macos_notifications::install(Box::new(move |target| {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || clicked(&handle, target));
        }));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Sur le fil principal, celui des fenêtres.
pub(crate) fn clicked(app: &AppHandle, target: String) {
    app.state::<ClickState>().put(target);
    crate::appsnap::focus_atelier(app);
    let _ = app.emit(EVENT_CLICK, ());
}

/// Envoie une notification. L'erreur est celle du système : refus de
/// l'utilisateur (Réglages Système › Notifications), aucun service de
/// notification sous Linux.
#[tauri::command]
pub async fn notification_send(
    app: AppHandle,
    title: String,
    body: String,
    target: String,
) -> Result<(), String> {
    let (sent, mut result) = tauri::async_runtime::channel::<Result<(), String>>(1);
    let done = move |outcome| {
        let _ = sent.try_send(outcome);
    };
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        crate::macos_notifications::send(&title, &body, &target, done);
    }
    #[cfg(target_os = "linux")]
    {
        let handle = app.clone();
        app.run_on_main_thread(move || {
            crate::linux_notifications::send(&handle, title, body, target, done)
        })
        .map_err(|error| error.to_string())?;
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (app, title, body, target);
        done(Err(
            "notifications non prises en charge sur ce système".into()
        ));
    }
    result
        .recv()
        .await
        .unwrap_or_else(|| Err("notification abandonnée".into()))
}

/// Cible du dernier clic, une seule fois.
#[tauri::command]
pub fn notification_take_click(state: State<'_, ClickState>) -> Option<String> {
    state.take()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_click_waits_until_the_interface_takes_it() {
        let state = ClickState::default();
        assert_eq!(state.take(), None);
        state.put("thread:a".into());
        assert_eq!(state.take().as_deref(), Some("thread:a"));
        assert_eq!(state.take(), None, "une cible ne se prend qu'une fois");
    }

    #[test]
    fn the_last_click_decides() {
        let state = ClickState::default();
        state.put("thread:a".into());
        state.put("thread:b".into());
        assert_eq!(state.take().as_deref(), Some("thread:b"));
        // Cliquer une notification sans cible (mise à jour) ne doit pas
        // rouvrir le fil d'un clic précédent resté en attente.
        state.put("thread:c".into());
        state.put(String::new());
        assert_eq!(state.take(), None);
    }
}
