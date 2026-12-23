//! Redonner à l'agent ce que le fil affiche et que sa session n'a pas. Claude
//! Code efface ses conversations au bout de 30 jours, un ménage ou un
//! changement de machine suffit aux autres, et un premier tour coupé n'en a
//! parfois ouvert aucune. Atelier garde l'historique : il part avec le message
//! suivant, au lieu d'un fil bloqué sur une erreur ou d'un agent amnésique.

use super::*;

const MAX_CARACTERES: usize = 400_000;

/// Échanges d'un fil en texte, du plus ancien au plus récent. Au-delà de la
/// borne, la fin l'emporte : c'est elle que le message suivant prolonge.
pub(super) fn transcrire<'a>(
    events: impl IntoIterator<Item = &'a Value>,
    agent: &str,
) -> Option<String> {
    let mut lignes = Vec::new();
    for event in events {
        let qui = match event.get("kind").and_then(Value::as_str) {
            Some("user") => "Utilisateur",
            Some("text") => agent,
            // Fil lié : les demandes y arrivent d'un autre agent. Chacune est
            // journalisée à chaque étape de sa remise, seule la dernière compte.
            Some("agent_message")
                if event["direction"] == "received" && event["status"] == "delivered" =>
            {
                "Autre agent"
            }
            _ => continue,
        };
        let texte = event
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if !texte.is_empty() {
            lignes.push(format!("{qui} : {texte}"));
        }
    }
    let texte = lignes.join("\n\n");
    match texte.char_indices().rev().nth(MAX_CARACTERES - 1) {
        _ if texte.is_empty() => None,
        Some((debut, _)) if debut > 0 => Some(format!("[…début tronqué…]\n{}", &texte[debut..])),
        _ => Some(texte),
    }
}

/// Ce qui s'est dit avant ce message, prêt à le précéder. `tour` : celui du
/// message, quand le journal le porte déjà.
pub(super) async fn historique(
    state: &AppState,
    thread_id: &str,
    tour: Option<&str>,
) -> Option<String> {
    let journal = state.journal().clone();
    let (fil, tour) = (thread_id.to_string(), tour.map(str::to_string));
    tokio::task::spawn_blocking(move || {
        journal
            .has_journal(&fil)
            .then(|| contexte(&journal.materialize(&fil), tour.as_deref()))
            .flatten()
    })
    .await
    .ok()
    .flatten()
}

/// Détache le fil d'une session que le fournisseur n'a plus. `None` s'il a été
/// supprimé ou a changé de session entre-temps : il n'y a plus rien à reprendre.
pub(super) async fn oublier_la_session(
    state: &AppState,
    thread_id: &str,
    perdue: Option<&str>,
) -> Option<atelier_store::Thread> {
    let (thread, snapshot) = {
        let mut store = state.threads().lock().await;
        if store.get(thread_id)?.session_id.as_deref() != perdue {
            return None;
        }
        let patch = json!({
            "id": thread_id,
            "sessionId": null,
            "forkPending": false,
            "blocksSeededFor": null,
            "agentContextSeededAt": null,
        });
        (
            store.upsert_durable(patch, true).ok()?,
            state.threads_snapshot_locked(&store),
        )
    };
    state.publish(snapshot);
    Some(thread)
}

/// Messages que la conversation affiche et que la session n'a jamais reçus :
/// un arrêt est tombé pendant qu'ils attendaient. Leurs identités, dans la
/// fiche du fil, jusqu'à ce qu'un tour les ait donnés à l'agent.
const NON_LUS: &str = "messagesNonLus";

pub(super) fn non_lus(thread: Option<&atelier_store::Thread>) -> Vec<String> {
    thread
        .and_then(|thread| thread.extra.get(NON_LUS))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect()
}

/// La fiche une fois ces messages ajoutés à ceux qui manquent à l'agent.
pub(super) fn noter_non_lus(thread: &atelier_store::Thread, ids: impl IntoIterator<Item = String>) -> Value {
    let mut tous = non_lus(Some(thread));
    tous.extend(ids);
    json!({"id": thread.id, (NON_LUS): tous})
}

/// La fiche une fois ces messages donnés à l'agent.
pub(super) fn oublier_non_lus(patch: &mut Value, thread: &atelier_store::Thread, donnes: &[String]) {
    if !donnes.is_empty() {
        let restent: Vec<_> = non_lus(Some(thread)).into_iter().filter(|id| !donnes.contains(id)).collect();
        patch[NON_LUS] = if restent.is_empty() { Value::Null } else { json!(restent) };
    }
}

/// Identité d'un message dans le journal.
pub(super) fn identite(event: &Value) -> Option<&str> {
    ["/meta/messageId", "/meta/eventId"]
        .into_iter()
        .find_map(|cle| event.pointer(cle).and_then(Value::as_str))
}

/// Ces messages en texte, prêts à précéder celui qui part.
pub(super) async fn manques(state: &AppState, thread_id: &str, ids: &[String]) -> Option<String> {
    if ids.is_empty() {
        return None;
    }
    let journal = state.journal().clone();
    let (fil, ids) = (thread_id.to_string(), ids.to_vec());
    let texte = tokio::task::spawn_blocking(move || {
        let events = journal.materialize(&fil);
        let manques = events.iter().filter(|event| {
            event["kind"] == "user" && identite(event).is_some_and(|id| ids.iter().any(|manque| manque == id))
        });
        transcrire(manques, "Toi")
    })
    .await
    .ok()
    .flatten()?;
    Some(format!(
        "Ces messages sont dans la conversation, mais ta session ne les a pas : la réponse s'est arrêtée avant que tu les lises. Tiens-en compte :\n\n---\n{texte}\n=== fin des messages manqués — message réel ci-dessous ===\n\n"
    ))
}

fn contexte(events: &[Value], tour: Option<&str>) -> Option<String> {
    // Une remise à zéro demandée par l'utilisateur reste une frontière.
    let debut = events
        .iter()
        .rposition(|event| event["name"] == "__session-cleared")
        .map_or(0, |rang| rang + 1);
    let avant = events[debut..].iter().filter(|event| {
        tour.is_none() || event.pointer("/meta/turnId").and_then(Value::as_str) != tour
    });
    transcrire(avant, "Toi").map(|texte| {
        format!(
            "Voici ce qui s'est déjà dit dans cette conversation et que ta session n'a pas. Prends-le comme contexte acquis, ne le résume pas, ne le répète pas :\n\n---\n{texte}\n=== fin du fil transmis — message réel ci-dessous ===\n\n"
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn l_historique_redonne_s_arrete_avant_le_message_en_cours() {
        let events = [
            json!({"kind":"user","text":"avant la remise à zéro","meta":{"turnId":"t0"}}),
            json!({"kind":"tool","name":"__session-cleared"}),
            json!({"kind":"user","text":"question","meta":{"turnId":"t1"}}),
            json!({"kind":"tool","name":"Bash","meta":{"turnId":"t1"}}),
            json!({"kind":"text","text":"réponse","meta":{"turnId":"t1"}}),
            json!({"kind":"agent_message","direction":"received","status":"delivering","text":"consigne du parent"}),
            json!({"kind":"agent_message","direction":"received","status":"delivered","text":"consigne du parent"}),
            json!({"kind":"user","text":"en cours","meta":{"turnId":"t2"}}),
        ];
        let texte = contexte(&events, Some("t2")).unwrap();
        assert!(texte.contains("---\nUtilisateur : question\n\nToi : réponse\n\nAutre agent : consigne du parent\n==="), "{texte}");
        assert!(
            !texte.contains("avant la remise") && !texte.contains("en cours"),
            "{texte}"
        );
        assert_eq!(contexte(&events[7..], Some("t2")), None);
        assert!(contexte(&events[7..], None).unwrap().contains("en cours"));
    }

    #[test]
    fn un_tres_long_fil_garde_sa_fin() {
        let long = "é".repeat(MAX_CARACTERES);
        let events = [
            json!({"kind":"user","text":"début"}),
            json!({"kind":"text","text":long}),
        ];
        let texte = transcrire(&events, "Agent").unwrap();
        assert!(texte.starts_with("[…début tronqué…]\n") && !texte.contains("début\n\n"));
        assert_eq!(
            texte.chars().filter(|c| *c == 'é').count(),
            MAX_CARACTERES + 2
        );
        assert_eq!(
            transcrire(&events[..1], "Agent").unwrap(),
            "Utilisateur : début"
        );
    }
}
