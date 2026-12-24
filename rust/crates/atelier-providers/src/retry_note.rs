//! Ce qui se lit pendant qu'un agent refait une requête que son modèle n'a pas
//! servie : la raison, le rang de l'essai et l'attente.

use serde_json::{json, Value};

/// La réponse s'est coupée en route.
pub const CUT: &str = "Connexion au modèle coupée";

/// La raison que donne un statut HTTP. Sans statut, rien n'a répondu.
pub fn status_cause(status: Option<u64>) -> &'static str {
    match status {
        None => "Modèle injoignable",
        Some(429) => "Limite de débit atteinte",
        Some(502 | 503 | 529) => "Modèle surchargé",
        Some(_) => "Erreur du modèle",
    }
}

pub fn retry_note(cause: &str, attempt: Option<(u64, u64)>, wait_ms: Option<u64>) -> Value {
    let mut note = format!("{cause}, nouvel essai");
    if let Some((rank, max)) = attempt {
        note.push_str(&format!(" {rank}/{max}"));
    }
    if let Some(ms) = wait_ms.filter(|ms| *ms > 0) {
        note.push_str(&format!(" dans {}", wait(ms)));
    }
    json!({"kind": "heartbeat", "note": note})
}

/// Une limite de débit fait parfois attendre des heures.
fn wait(ms: u64) -> String {
    let secs = ((ms + 500) / 1_000).max(1);
    if secs < 120 {
        format!("{secs} s")
    } else if secs < 7_200 {
        format!("{} min", (secs + 30) / 60)
    } else {
        format!("{} h", (secs + 1_800) / 3_600)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn la_note_dit_la_raison_le_rang_et_l_attente() {
        for (attempt, wait_ms, note) in [
            (Some((2, 5)), None, "Modèle surchargé, nouvel essai 2/5"),
            (Some((1, 10)), Some(80), "Modèle surchargé, nouvel essai 1/10 dans 1 s"),
            (None, Some(4_040), "Modèle surchargé, nouvel essai dans 4 s"),
            (None, Some(119_000), "Modèle surchargé, nouvel essai dans 119 s"),
            (None, Some(150_000), "Modèle surchargé, nouvel essai dans 3 min"),
            (None, Some(5 * 3_600_000), "Modèle surchargé, nouvel essai dans 5 h"),
            (None, Some(0), "Modèle surchargé, nouvel essai"),
        ] {
            assert_eq!(retry_note(status_cause(Some(529)), attempt, wait_ms)["note"], note);
        }
    }
}
