//! Le serveur s'en va : relance, mise à jour de l'app, extinction du poste.
//! Coupé net, il laissait ses agents travailler sans personne pour les lire, et
//! des réponses sans fin ni raison.

use crate::state::AppState;
use futures_util::future::join_all;
use std::time::Duration;

/// Le serveur suivant attend celui-ci : assez pour conclure, pas plus. Un CLI
/// sourd au Stop est arrêté par son fournisseur au bout de deux secondes.
const CONCLURE: Duration = Duration::from_millis(2500);
const RENDRE: Duration = Duration::from_secs(1);
const ECRIRE: Duration = Duration::from_secs(1);

/// Conclut les réponses en cours, puis arrête tous les agents.
pub(crate) async fn fermer(state: &AppState) {
    conclure_les_tours(state).await;
    let agents = state.providers();
    let _ = tokio::time::timeout(RENDRE, join_all(agents.iter().map(|agent| agent.close()))).await;
    let arretes = atelier_providers::agent_groups::stop_all().await;
    if !arretes.is_empty() {
        tracing::info!(?arretes, "agents arrêtés avec le serveur");
    }
    fins_ecrites(state, ECRIRE).await;
}

/// Prévient chaque agent au travail et lui laisse le temps de finir : chaque
/// réponse écrit sa fin, et dit que c'est Atelier qui s'est arrêté.
pub(crate) async fn conclure_les_tours(state: &AppState) {
    state.annoncer_la_fermeture();
    for (fil, agent) in state.harness().running_threads().await {
        if let Some(agent) = state.provider(&agent) {
            tokio::spawn(async move { agent.interrupt(&fil).await });
        }
    }
    fins_ecrites(state, CONCLURE).await;
}

async fn fins_ecrites(state: &AppState, delai: Duration) {
    let _ = tokio::time::timeout(delai, async {
        while !state.harness().running_threads().await.is_empty() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await;
}
