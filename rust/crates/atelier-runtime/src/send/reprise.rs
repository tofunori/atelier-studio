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

/// Ce qui s'est dit avant ce message, prêt à le précéder. Le journal le porte
/// parfois déjà : dans son `tour`, ou dans celui dont il attendait la fin.
pub(super) async fn historique(
    state: &AppState,
    thread_id: &str,
    tour: Option<&str>,
    message: Option<&str>,
) -> Option<String> {
    let journal = state.journal().clone();
    let (fil, tour, message) = (thread_id.to_string(), tour.map(str::to_string), message.map(str::to_string));
    tokio::task::spawn_blocking(move || {
        journal
            .has_journal(&fil)
            .then(|| contexte(&journal.materialize(&fil), tour.as_deref(), message.as_deref()))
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
            "forkAt": null,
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

/// La liste dans la fiche : `null` plutôt que vide.
pub(crate) fn liste(ids: &[String]) -> Value {
    if ids.is_empty() { Value::Null } else { json!(ids) }
}

fn ajouter(tous: &mut Vec<String>, ids: impl IntoIterator<Item = String>) {
    for id in ids {
        if !tous.contains(&id) {
            tous.push(id);
        }
    }
}

/// La fiche une fois ces messages ajoutés à ceux qui manquent à l'agent.
pub(super) fn noter_non_lus(thread: &atelier_store::Thread, ids: impl IntoIterator<Item = String>) -> Value {
    let mut tous = non_lus(Some(thread));
    ajouter(&mut tous, ids);
    json!({"id": thread.id, (NON_LUS): liste(&tous)})
}

/// Dans la fiche d'un chat coupé : des messages qui manquaient déjà à l'agent, ceux
/// qu'il garde, puis ceux que la coupe lui retire.
pub(crate) fn noter_ce_qui_manque(
    fiche: &mut Value,
    thread: &atelier_store::Thread,
    garde: impl Fn(&str) -> bool,
    retires: &[String],
) {
    let mut tous = non_lus(Some(thread));
    tous.retain(|id| garde(id));
    ajouter(&mut tous, retires.iter().cloned());
    fiche[NON_LUS] = liste(&tous);
}

/// Ce message reste dans la conversation, et l'agent ne l'a pas lu.
pub(super) async fn jamais_lu(state: &AppState, thread_id: &str, id: String) {
    let mut store = state.threads().lock().await;
    let fiche = store.get(thread_id).map(|thread| noter_non_lus(thread, [id]));
    if let Some(Err(error)) = fiche.map(|fiche| store.upsert(fiche, true)) {
        tracing::warn!(thread_id, %error, "message non lu perdu pour l'agent");
    }
}

/// Ce qu'un message remet à l'agent avec lui.
#[derive(Clone, Default)]
pub(super) struct Remise {
    /// Les messages qui manquaient à sa session, puis celui-ci.
    pub messages: Vec<String>,
    /// Le début du chat, que sa fiche garde (`forkContext`).
    pub contexte: bool,
    /// Le rôle d'un chat délégué.
    pub role: bool,
}

impl Remise {
    /// La fin d'une réponse dit si l'agent a eu tout cela, et les messages qui lui
    /// manquent encore. À noter avant qu'elle libère le chat : le message suivant
    /// lit la fiche dès qu'il s'ouvre. Rend `false` quand il ne l'a jamais lu.
    pub fn noter(&self, state: &AppState, thread_id: &str, fin: &Value, reussie: bool) -> bool {
        let mut store = state.threads().blocking_lock();
        let fiche = store.get(thread_id).and_then(|thread| self.fiche(thread, fin, reussie));
        if let Some(Err(error)) = fiche.map(|fiche| store.upsert(fiche, true)) {
            tracing::warn!(thread_id, %error, "messages non lus perdus pour l'agent");
        }
        self.lu(fin, reussie) != Some(false)
    }

    /// L'agent a-t-il lu ce message ? `None` : il ne le dit pas.
    fn lu(&self, fin: &Value, reussie: bool) -> Option<bool> {
        if reussie {
            return Some(true);
        }
        let manquent = fin.pointer("/session/unread")?.as_array()?;
        Some(self.messages.last().is_some_and(|id| !manquent.contains(&json!(id))))
    }

    fn fiche(&self, thread: &atelier_store::Thread, fin: &Value, reussie: bool) -> Option<Value> {
        let recu = self.lu(fin, reussie) == Some(true);
        let manquent = fin.pointer("/session/unread").and_then(Value::as_array).into_iter().flatten();
        let avant = non_lus(Some(thread));
        let mut apres = avant.clone();
        if recu {
            apres.retain(|id| !self.messages.contains(id));
        }
        ajouter(&mut apres, manquent.filter_map(Value::as_str).map(str::to_string));
        let mut fiche = json!({"id": thread.id});
        if apres != avant {
            fiche[NON_LUS] = liste(&apres);
        }
        if recu && self.contexte {
            fiche["forkContext"] = Value::Null;
        }
        if recu && self.role {
            fiche["agentContextSeededAt"] = json!(atelier_store::iso_now());
        }
        (fiche.as_object()?.len() > 1).then_some(fiche)
    }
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
            matches!(event["kind"].as_str(), Some("user" | "agent_message"))
                && atelier_providers::identity(event).is_some_and(|id| ids.contains(&id))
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

/// Ces événements en texte, sans ce `tour` ni ce `message`, prêts à précéder le
/// message suivant.
pub(crate) fn contexte(events: &[Value], tour: Option<&str>, message: Option<&str>) -> Option<String> {
    // Une remise à zéro demandée par l'utilisateur reste une frontière.
    let debut = events
        .iter()
        .rposition(|event| event["name"] == "__session-cleared")
        .map_or(0, |rang| rang + 1);
    let avant = events[debut..].iter().filter(|event| {
        (tour.is_none() || event.pointer("/meta/turnId").and_then(Value::as_str) != tour)
            && (message.is_none() || atelier_providers::identity(event).as_deref() != message)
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
            json!({"kind":"user","text":"en cours","meta":{"turnId":"t2","messageId":"m2"}}),
        ];
        let texte = contexte(&events, Some("t2"), None).unwrap();
        assert!(texte.contains("---\nUtilisateur : question\n\nToi : réponse\n\nAutre agent : consigne du parent\n==="), "{texte}");
        assert!(
            !texte.contains("avant la remise") && !texte.contains("en cours"),
            "{texte}"
        );
        assert_eq!(contexte(&events[7..], Some("t2"), None), None);
        assert_eq!(contexte(&events[7..], None, Some("m2")), None, "il attendait la fin du tour d'avant");
        assert!(contexte(&events[7..], None, None).unwrap().contains("en cours"));
    }

    #[test]
    fn la_fin_d_une_reponse_dit_ce_que_l_agent_a_eu() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = atelier_store::ThreadStore::open(dir.path().join("threads.json"));
        store
            .upsert(json!({"id":"fil","provider":"claude","forkContext":"avant","messagesNonLus":["m1","m0"]}), false)
            .unwrap();
        let fil = store.get("fil").unwrap();
        let remise = Remise { messages: vec!["m1".into(), "m2".into()], contexte: true, role: false };
        let fin = |unread: Value| json!({"kind":"done","session":{"unread":unread}});
        let donne = json!({"id":"fil","messagesNonLus":["m0"],"forkContext":null});
        assert_eq!(remise.fiche(fil, &json!({"kind":"done"}), true), Some(donne.clone()), "réussie : tout est arrivé");
        assert_eq!(remise.fiche(fil, &fin(json!([])), false), Some(donne), "ratée ou arrêtée, mais lue");
        assert_eq!(
            remise.fiche(fil, &fin(json!(["m3"])), true).unwrap()["messagesNonLus"],
            json!(["m0", "m3"]),
            "un message ajouté que la réponse n'a pas pris"
        );
        assert_eq!(
            remise.fiche(fil, &fin(json!(["m2"])), false),
            Some(json!({"id":"fil","messagesNonLus":["m1","m0","m2"]})),
            "jamais lue : tout repartira avec le message suivant"
        );
        assert_eq!(remise.fiche(fil, &json!({"kind":"error"}), false), None, "l'agent ne dit rien : rien ne change");
        assert_eq!(Remise::default().fiche(fil, &fin(json!(["m1"])), true), None, "un travail natif ne remet rien");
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
