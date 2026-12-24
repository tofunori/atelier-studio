//! Les trois boutons de la fenêtre (rouge, jaune, vert) sur l'axe des onglets.
//!
//! `trafficLightPosition.y` n'est pas la place des boutons : tao et wry donnent
//! à la barre de titre la hauteur « un bouton + y », et les boutons y gardent
//! leur distance au bas. Cette distance et la hauteur d'un bouton changent avec
//! le SDK de macOS qui a lié l'app : une valeur écrite dans `tauri.conf.json`
//! n'est juste que pour l'un d'eux. On la calcule donc au lancement, d'après ce
//! que macOS annonce ; celle du fichier ne sert que s'il ne répond pas.

use objc2::MainThreadMarker;
use objc2_app_kit::{NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::{NSPoint, NSRect, NSSize};

/// L'axe de la barre du haut, en points depuis le haut de la fenêtre : la ligne
/// de texte des onglets (`--tb-line` dans src/styles/local-headers.css).
const AXIS: f64 = 23.0;

/// Le `y` qui met le centre des boutons sur l'axe. macOS les centre dans sa
/// barre de titre : ils sont à `(title_bar - button) / 2` de son bas.
fn inset(title_bar: f64, button: f64) -> f64 {
    AXIS + title_bar / 2.0 - button
}

/// Hauteurs de la barre de titre et d'un bouton, telles que macOS les donnera à
/// la fenêtre.
fn metrics(mtm: MainThreadMarker) -> Option<(f64, f64)> {
    let mask = NSWindowStyleMask::Titled
        | NSWindowStyleMask::Closable
        | NSWindowStyleMask::Miniaturizable
        | NSWindowStyleMask::Resizable;
    let content = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(800.0, 600.0));
    let frame = NSWindow::frameRectForContentRect_styleMask(content, mask, mtm);
    let button =
        NSWindow::standardWindowButton_forStyleMask(NSWindowButton::CloseButton, mask, mtm)?;
    Some((
        frame.size.height - content.size.height,
        button.frame().size.height,
    ))
}

fn position_y() -> Option<f64> {
    let (title_bar, button) = metrics(MainThreadMarker::new()?)?;
    Some(inset(title_bar, button))
}

/// À appeler avant de créer la fenêtre, sur le fil principal.
pub fn align<R: tauri::Runtime>(mut context: tauri::Context<R>) -> tauri::Context<R> {
    let Some(y) = position_y() else {
        return context;
    };
    for window in &mut context.config_mut().app.windows {
        if let Some(position) = &mut window.traffic_light_position {
            position.y = y;
        }
    }
    context
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Relevé sur macOS 15, 26 et 27 : avec ces valeurs, le centre des trois
    /// boutons est à 23 points du haut. Avec 21 partout, il est à 19 dans une
    /// app liée au SDK 26 ou 27.
    #[test]
    fn les_boutons_tombent_sur_l_axe_des_onglets() {
        assert_eq!(inset(28.0, 16.0), 21.0, "SDK 15");
        assert_eq!(inset(32.0, 14.0), 25.0, "SDK 26 et 27");
    }
}
