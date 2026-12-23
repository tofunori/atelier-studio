//! Notifications sous Linux (`org.freedesktop.Notifications`), sur la
//! connexion D-Bus que GTK tient déjà.
//!
//! Tout se passe sur le fil principal, celui de GTK : l'envoi, la réponse qui
//! donne son numéro à la notification, et le clic. La connexion reste ouverte
//! tant qu'Atelier tourne : GNOME retire les notifications d'une app qui
//! raccroche, et le clic n'aurait plus personne à prévenir.

use gtk::gio::{self, prelude::*};
use gtk::glib::{self, Variant};
use gtk::prelude::{GtkWindowExt, WidgetExt};
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use tauri::{AppHandle, Manager};

const NAME: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";
/// Action du clic sur la notification elle-même (nom fixé par la norme).
const DEFAULT_ACTION: &str = "default";
/// Icône posée par le paquet, du nom de l'exécutable.
const ICON: &str = env!("CARGO_PKG_NAME");
/// Le centre de notifications ne garde pas davantage d'envois cliquables.
const REMEMBERED: usize = 100;

thread_local! {
    static SENT: RefCell<Sent> = RefCell::default();
    static LISTENING: Cell<bool> = const { Cell::new(false) };
}

/// Ce que le système nous a dit des notifications envoyées.
#[derive(Default)]
struct Sent {
    /// Numéro donné par le système et cible, de la plus ancienne à la plus
    /// récente. Un centre de notifications relancé recommence à 1.
    targets: VecDeque<(u32, String)>,
    /// Jeton d'activation, annoncé juste avant le clic qu'il accompagne.
    token: Option<(u32, String)>,
}

impl Sent {
    fn remember(&mut self, id: u32, target: String) {
        self.targets.retain(|(known, _)| *known != id);
        self.targets.push_back((id, target));
        if self.targets.len() > REMEMBERED {
            self.targets.pop_front();
        }
    }

    /// Cible et jeton de la notification cliquée ; `None` pour celles des
    /// autres apps, que le bus annonce à tout le monde.
    fn clicked(&mut self, id: u32) -> Option<(String, Option<String>)> {
        let (_, target) = self.targets.iter().find(|(known, _)| *known == id)?;
        let token = self.token.take_if(|(known, _)| *known == id);
        Some((target.clone(), token.map(|(_, token)| token)))
    }
}

/// Envoie depuis le fil principal. `done` reçoit la réponse du système.
pub fn send(
    app: &AppHandle,
    title: String,
    body: String,
    target: String,
    done: impl FnOnce(Result<(), String>) + 'static,
) {
    let bus = match session_bus(app) {
        Ok(bus) => bus,
        Err(error) => return done(Err(error.to_string())),
    };
    let app_name = app.package_info().name.clone();
    let notify = bus.clone();
    call(&bus, "GetCapabilities", None, move |reply| {
        let capabilities = reply.ok().and_then(|reply| reply.get::<(Vec<String>,)>());
        let markup =
            capabilities.is_some_and(|(list,)| list.iter().any(|one| one == "body-markup"));
        let body = if markup { escape_markup(&body) } else { body };
        let request = (
            app_name.as_str(),
            0u32, // ne remplace aucune notification
            ICON,
            title.as_str(),
            body.as_str(),
            vec![DEFAULT_ACTION, "Ouvrir"],
            // Nom du lanceur (Atelier.desktop) : icône et réglages de l'app.
            HashMap::from([("desktop-entry", app_name.to_variant())]),
            -1i32, // durée d'affichage au choix du système
        )
            .to_variant();
        call(&notify, "Notify", Some(&request), move |reply| {
            done(reply.map_err(|error| error.to_string()).map(|reply| {
                if let Some((id,)) = reply.get::<(u32,)>() {
                    SENT.with_borrow_mut(|sent| sent.remember(id, target));
                }
            }));
        });
    });
}

fn call(
    bus: &gio::DBusConnection,
    method: &str,
    parameters: Option<&Variant>,
    done: impl FnOnce(Result<Variant, glib::Error>) + 'static,
) {
    bus.call(
        Some(NAME),
        PATH,
        NAME,
        method,
        parameters,
        None,
        gio::DBusCallFlags::NONE,
        -1,
        gio::Cancellable::NONE,
        done,
    );
}

/// Connexion partagée de GTK ; au premier envoi, on s'abonne aussi aux clics.
fn session_bus(app: &AppHandle) -> Result<gio::DBusConnection, glib::Error> {
    let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)?;
    if !LISTENING.replace(true) {
        let app = app.clone();
        bus.signal_subscribe(
            Some(NAME),
            Some(NAME),
            None,
            Some(PATH),
            None,
            gio::DBusSignalFlags::NONE,
            move |_, _, _, _, signal, values| on_signal(&app, signal, values),
        );
    }
    Ok(bus)
}

fn on_signal(app: &AppHandle, signal: &str, values: &Variant) {
    let Some((id, text)) = values.get::<(u32, String)>() else {
        return;
    };
    match signal {
        "ActivationToken" => SENT.with_borrow_mut(|sent| sent.token = Some((id, text))),
        "ActionInvoked" if text == DEFAULT_ACTION => {
            if let Some((target, token)) = SENT.with_borrow_mut(|sent| sent.clicked(id)) {
                allow_focus(app, token);
                crate::notifications::clicked(app, target);
            }
        }
        _ => {}
    }
}

/// Un gestionnaire de fenêtres ne donne le premier plan qu'à une fenêtre qui
/// prouve qu'on vient de cliquer pour elle ; sinon il la fait seulement
/// clignoter. La preuve est le jeton reçu avec le clic et, sous X11, l'heure
/// du serveur : un jeton absent ou sans heure n'y compte pas.
fn allow_focus(app: &AppHandle, token: Option<String>) {
    let window = app
        .get_webview_window("main")
        .and_then(|window| window.gtk_window().ok());
    let Some(window) = window else { return };
    if let Some(token) = token {
        window.set_startup_id(&token);
    }
    let surface = window
        .window()
        .and_then(|surface| surface.downcast::<gdkx11::X11Window>().ok());
    if let Some(surface) = surface {
        let now = gdkx11::functions::x11_get_server_time(&surface);
        window.set_startup_id(&format!("_TIME{now}"));
    }
}

/// Le corps est lu comme du balisage par les centres qui l'annoncent : « p <
/// 0,05 » y ferait disparaître la fin du texte.
fn escape_markup(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_click_finds_its_target_and_token() {
        let mut sent = Sent::default();
        sent.remember(7, "thread:a".into());
        sent.remember(8, "thread:b".into());
        assert_eq!(sent.clicked(7), Some(("thread:a".into(), None)));
        sent.token = Some((8, "jeton".into()));
        assert_eq!(
            sent.clicked(7),
            Some(("thread:a".into(), None)),
            "le jeton d'une autre notification ne sert pas ici"
        );
        assert_eq!(
            sent.clicked(8),
            Some(("thread:b".into(), Some("jeton".into())))
        );
        assert_eq!(
            sent.clicked(8),
            Some(("thread:b".into(), None)),
            "un jeton ne vaut qu'une fois"
        );
        assert_eq!(sent.clicked(9), None, "notification d'une autre app");
    }

    #[test]
    fn a_reused_number_forgets_the_old_target() {
        let mut sent = Sent::default();
        sent.remember(1, "thread:ancien".into());
        sent.remember(1, "thread:nouveau".into());
        assert_eq!(sent.clicked(1), Some(("thread:nouveau".into(), None)));
        for id in 2..500 {
            sent.remember(id, String::new());
        }
        assert_eq!(sent.targets.len(), REMEMBERED);
        assert_eq!(sent.clicked(1), None);
    }

    #[test]
    fn markup_is_escaped() {
        assert_eq!(
            escape_markup("p < 0,05 & r > 0,3 ; l'albédo"),
            "p &lt; 0,05 &amp; r &gt; 0,3 ; l'albédo"
        );
    }
}
