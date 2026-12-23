//! Message envoyé pendant qu'une réponse est en cours. Une seule voie, la même
//! pour tous les agents : il s'inscrit tout de suite dans le fil, on le propose
//! au tour en cours, et si ce tour ne le prend pas il devient le suivant. Deux
//! messages gardent leur ordre, un message n'est jamais perdu, et un fil n'a
//! jamais deux tours en parallèle.

use super::*;
use atelier_harness::{HarnessThread, Place};
use atelier_providers::{SteerOutcome, SteerRequest};
use std::time::Duration;

type Fil = Arc<tokio::sync::Mutex<HarnessThread>>;

/// Entre deux regards sur le tour en cours. Court tant que l'agent peut encore
/// prendre le message ; ensuite on ne guette plus que la fin du tour.
const PROPOSER: Duration = Duration::from_millis(100);
const GUETTER: Duration = Duration::from_millis(250);

/// Le message ouvre son tour si le fil est libre, sinon il prend place derrière
/// ce qui l'occupe. Rend la main tout de suite dans les deux cas.
pub(super) async fn placer(state: &AppState, mut envoi: Envoi) -> Vec<String> {
    let entree = state.harness().entrer(&envoi.thread_id).await;
    let emit = make_emit(state.clone(), envoi.thread_id.clone());
    let fil = state
        .harness()
        .harness_for(&envoi.thread_id, &envoi.provider, emit)
        .await;
    if !fil.lock().await.occupe() {
        return ouvrir_un_tour(state, envoi, entree).await;
    }

    let en_cours = state.harness().run_provider(&envoi.thread_id).await;
    if let Some(autre) = en_cours.filter(|autre| *autre != envoi.provider) {
        envoi
            .recu(
                state,
                "failed",
                None,
                Some("changement de provider pendant un run"),
            )
            .await;
        return vec![err_json(format!(
            "changement de provider ({autre} → {}) impossible pendant un run",
            envoi.provider
        ))];
    }
    let previous = state.threads().lock().await.get(&envoi.thread_id).cloned();
    let semis = compose::composer(state, &envoi.demande(None), previous.as_ref(), true).await;
    let requete = SteerRequest {
        thread_id: envoi.thread_id.clone(),
        inputs: enrich_structured_inputs(
            envoi.msg.get("inputs").and_then(Value::as_array).cloned(),
            &envoi.prompt,
            &semis.texte,
        ),
        prompt: semis.texte.clone(),
        consigne: semis.consigne.clone(),
        goal: envoi.objectif(),
    };
    let message_id = envoi
        .message_id
        .get_or_insert_with(|| uuid::Uuid::new_v4().to_string())
        .clone();
    let evenement = envoi.evenement(state, &semis).await;
    let place = match fil.lock().await.attendre(&message_id, evenement) {
        Ok(place) => place,
        Err(error) => {
            envoi
                .recu(state, "failed", None, Some(&error.to_string()))
                .await;
            let message = format!("Impossible de sauvegarder le message avant son envoi: {error}");
            return vec![crate::ws_dispatch::failure(
                &envoi.msg,
                "JOURNAL_STORAGE_UNAVAILABLE",
                &message,
            )];
        }
    };
    let Some(place) = place else {
        // Le tour s'est fini pendant qu'on préparait le message.
        return ouvrir_un_tour(state, envoi, entree).await;
    };
    drop(entree);
    let client_mid = envoi.client_mid.clone();
    tokio::spawn(accompagner(
        state.clone(),
        envoi,
        fil,
        message_id,
        requete,
        place,
    ));
    Envoi::reponses(state, client_mid.as_deref()).await
}

/// Suit un message en attente jusqu'à ce qu'il soit pris, qu'il ouvre le tour
/// suivant, ou que l'utilisateur arrête tout.
async fn accompagner(
    state: AppState,
    envoi: Envoi,
    fil: Fil,
    message_id: String,
    requete: SteerRequest,
    _place: Place,
) {
    // Le client peut vouloir un tour à lui, et ce qui ne vient pas de
    // l'utilisateur n'entre jamais dans la réponse qu'il attend.
    let proposable =
        envoi.msg.get("mode").and_then(Value::as_str) != Some("queue") && !envoi.vient_d_un_agent();
    // Tour qui a répondu qu'il ne prendrait rien.
    let mut ferme: Option<String> = None;
    loop {
        // La fermeture d'Atelier passe d'abord : elle seule arrête le tour en
        // cours, et rien ne doit s'ouvrir derrière lui.
        let raison = if state.en_fermeture() {
            Some(coupure::JAMAIS_PRIS)
        } else if envoi.arrete.load(Ordering::SeqCst) {
            Some("Arrêt demandé avant que l'agent prenne ce message.")
        } else {
            None
        };
        if let Some(raison) = raison {
            if !envoi.vient_d_un_agent() {
                let mut store = state.threads().lock().await;
                let fiche = store
                    .get(&envoi.thread_id)
                    .map(|thread| reprise::noter_non_lus(thread, [message_id]));
                if let Some(Err(error)) = fiche.map(|fiche| store.upsert(fiche, true)) {
                    tracing::warn!(thread_id = %envoi.thread_id, %error, "message non lu perdu pour l'agent");
                }
            }
            envoi.recu(&state, "cancelled", None, Some(raison)).await;
            return;
        }
        let (premier, tour) = {
            let fil = fil.lock().await;
            (
                fil.est_le_premier(&message_id),
                fil.active_turn_id().map(str::to_string),
            )
        };
        let mut pause = GUETTER;
        match tour {
            _ if !premier => pause = PROPOSER,
            Some(tour) if proposable && ferme.as_ref() != Some(&tour) => {
                match envoi.provider_impl.steer(&requete).await {
                    SteerOutcome::Taken => {
                        let marque = json!({"kind":"tool","name":"__steered"});
                        if let Err(error) = fil.lock().await.emit(&tour, marque, None) {
                            tracing::warn!(thread_id = %envoi.thread_id, %error, "steer marker not journaled");
                        }
                        envoi.recu(&state, "completed", Some(&tour), None).await;
                        return;
                    }
                    SteerOutcome::NoTurn => pause = PROPOSER,
                    SteerOutcome::Closed => ferme = Some(tour),
                }
            }
            Some(_) => envoi.provider_impl.make_way(&envoi.thread_id),
            None => {
                let entree = state.harness().entrer(&envoi.thread_id).await;
                if fil.lock().await.active_turn_id().is_none() {
                    for reply in ouvrir_un_tour(&state, envoi, entree).await {
                        state.publish(reply);
                    }
                    return;
                }
                continue;
            }
        }
        tokio::time::sleep(pause).await;
    }
}
