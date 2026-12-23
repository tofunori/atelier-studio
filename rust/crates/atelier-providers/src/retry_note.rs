//! Ce qui se lit pendant qu'un agent refait une requête que son modèle n'a pas
//! servie : la raison, le rang de l'essai et l'attente.

use serde_json::{json, Value};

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
    if let Some(ms) = wait_ms {
        note.push_str(&format!(" dans {} s", ms.div_ceil(1000)));
    }
    json!({"kind": "heartbeat", "note": note})
}
