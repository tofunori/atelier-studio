//! Filet anti-CLI-figé : une échéance d'INACTIVITÉ, pas une durée maximale.
//!
//! Les trois providers ACP/app-server (codex, grok, kimi) posaient un
//! `tokio::time::timeout` sec sur le tour entier. Le commentaire d'origine
//! disait pourtant l'intention exacte — « un tour long reste légitime, seul le
//! CLI FIGÉ est visé » — mais une échéance sèche ne sait pas distinguer les
//! deux : elle tue aussi bien un process mort qu'un agent en plein travail.
//!
//! Vécu le 2026-08-28 : une reconstruction de provenance (fouille des
//! transcripts pour retrouver le script générateur d'une figure) a été coupée
//! à 600 s alors qu'elle venait d'exécuter 39 commandes et lisait son
//! quinzième fichier — le tour PARLAIT en continu. Message affiché : « timeout
//! Codex (600s) », qui laissait croire à une limite de durée voulue.
//!
//! Le compteur d'activité est incrémenté par le handler d'événements du
//! provider ; tant qu'il bouge, l'attente se prolonge. Le tour n'est
//! interrompu que sur un silence complet de `idle`. Une question posée à la
//! personne et une commande en cours ne sont pas des silences de l'agent.

use serde_json::Value;
use std::collections::HashSet;
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

/// Granularité du réveil. Assez fin pour que le silence mesuré colle à la
/// fenêtre demandée, assez large pour ne pas réveiller la tâche en boucle sur
/// un tour d'une heure.
const TICK: Duration = Duration::from_secs(5);

/// Fenêtre de SILENCE tolérée avant d'interrompre un tour (le filet ne vise
/// que le CLI figé — vivant mais muet ; un tour long reste légitime, quelle
/// que soit sa durée). Commune à tous les providers app-server/CLI (codex,
/// claude, grok, kimi, opencode : tous lisent cette fenêtre).
const TURN_IDLE_SECS_DEFAULT: u64 = 600;

/// Lit la fenêtre d'inactivité depuis `ATELIER_TURN_TIMEOUT_SECS` (défaut
/// 600 s). Déplacé depuis `codex.rs` (2026-09-04) pour être partagé avec
/// `claude.rs`. **Ne jamais appeler dans la boucle chaude d'un `send()`** :
/// lire l'env une fois à la construction du provider et l'injecter sur la
/// struct — lire l'env par tour ouvrirait une course avec les tests qui
/// mutent `ATELIER_TURN_TIMEOUT_SECS`.
pub fn idle_from_env() -> Duration {
    idle_from_env_or(TURN_IDLE_SECS_DEFAULT)
}

pub fn idle_from_env_or(default_secs: u64) -> Duration {
    let secs = std::env::var("ATELIER_TURN_TIMEOUT_SECS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default_secs);
    Duration::from_secs(secs)
}

/// « 10 min », « 45 s » : la fenêtre telle que le message d'erreur la cite.
pub fn describe(idle: Duration) -> String {
    let secs = idle.as_secs();
    if secs >= 60 && secs.is_multiple_of(60) {
        format!("{} min", secs / 60)
    } else {
        format!("{secs} s")
    }
}

/// Compteur d'événements d'un tour : le handler du provider l'incrémente à
/// chaque notification reçue, l'attente le lit pour savoir si le CLI parle.
#[derive(Clone, Default)]
pub struct TurnActivity(Arc<Signs>);

#[derive(Default)]
struct Signs {
    events: AtomicU64,
    questions: AtomicU64,
    tools: Mutex<HashSet<String>>,
}

pub struct HumanWait(TurnActivity);

impl Drop for HumanWait {
    fn drop(&mut self) {
        self.0.bump();
        self.0 .0.questions.fetch_sub(1, Ordering::SeqCst);
    }
}

impl TurnActivity {
    pub fn new() -> Self {
        Self::default()
    }

    /// À appeler pour CHAQUE événement venu du provider (y compris les deltas
    /// de sortie et de raisonnement : un modèle qui réfléchit longuement est
    /// vivant).
    pub fn bump(&self) {
        self.0.events.fetch_add(1, Ordering::Relaxed);
    }

    pub fn ticks(&self) -> u64 {
        self.0.events.load(Ordering::Relaxed)
    }

    pub fn awaiting_human(&self) -> bool {
        self.0.questions.load(Ordering::SeqCst) > 0
    }

    /// Un outil s'ouvre ou se ferme. Un calcul travaille parfois des heures
    /// sans un mot : tant qu'il est ouvert, le silence ne dit rien de l'agent,
    /// et la personne garde le Stop.
    pub fn tool(&self, id: &str, running: bool) {
        let mut tools = self.tools();
        if running {
            tools.insert(id.to_string());
        } else {
            tools.remove(id);
        }
    }

    /// Les outils tels que le fil les montre : ce qui s'y dit en cours l'est
    /// aussi pour le filet.
    pub fn follow_tools(&self, events: &[Value]) {
        for event in events.iter().filter(|event| event["kind"] == "tool_update") {
            if let Some(id) = event["id"].as_str() {
                self.tool(id, event["status"] == "running");
            }
        }
    }

    fn tools(&self) -> MutexGuard<'_, HashSet<String>> {
        self.0.tools.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn silence_expected(&self) -> bool {
        self.awaiting_human() || !self.tools().is_empty()
    }

    /// Scoped so cancellation, a dropped request or a normal reply all resume
    /// the clock. A counter handles simultaneous questions on one turn.
    pub fn wait_for_human(&self) -> HumanWait {
        self.0.questions.fetch_add(1, Ordering::SeqCst);
        self.bump();
        HumanWait(self.clone())
    }
}

/// Attend `fut` tant que le provider donne signe de vie.
///
/// Retourne `Ok(sortie)` dès que le future se résout, `Err(())` après `idle`
/// de silence TOTAL (aucun `bump`). Une `idle` nulle désactive le filet — un
/// tour sans garde-fou vaut mieux qu'un tour tué à zéro seconde.
pub async fn with_idle_timeout<F>(fut: F, idle: Duration, activity: &TurnActivity) -> Result<F::Output, ()>
where
    F: Future,
{
    if idle.is_zero() {
        return Ok(fut.await);
    }
    tokio::pin!(fut);
    let mut silence = Duration::ZERO;
    let mut last = activity.ticks();
    loop {
        let tick = TICK.min(idle - silence.min(idle));
        // `tick` nul (silence == idle) ne doit jamais produire un sleep(0) en
        // boucle : la borne ci-dessous coupe avant d'y arriver.
        let tick = if tick.is_zero() { TICK } else { tick };
        tokio::select! {
            out = &mut fut => return Ok(out),
            _ = tokio::time::sleep(tick) => {
                let now = activity.ticks();
                if now != last || activity.silence_expected() {
                    // Le CLI a parlé : le compte à rebours repart de zéro.
                    last = now;
                    silence = Duration::ZERO;
                } else {
                    silence += tick;
                    if silence >= idle {
                        return Err(());
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::oneshot;

    /// Le cas vécu : un tour qui parle sans arrêt pendant plus longtemps que
    /// la fenêtre d'inactivité ne doit JAMAIS être coupé.
    #[tokio::test(start_paused = true)]
    async fn un_tour_bavard_survit_bien_au_dela_de_la_fenetre() {
        let (tx, rx) = oneshot::channel::<u8>();
        let activity = TurnActivity::new();
        let parleur = activity.clone();
        tokio::spawn(async move {
            // 40 « événements » espacés de 3 s = 120 s d'activité continue,
            // très au-delà de la fenêtre de 10 s.
            for _ in 0..40 {
                tokio::time::sleep(Duration::from_secs(3)).await;
                parleur.bump();
            }
            let _ = tx.send(7);
        });
        let out = with_idle_timeout(rx, Duration::from_secs(10), &activity).await;
        assert_eq!(out.expect("pas de coupure").expect("reçu"), 7);
    }

    /// Le cas visé par le filet : le CLI est vivant mais muet.
    #[tokio::test(start_paused = true)]
    async fn un_cli_muet_est_coupe_apres_la_fenetre() {
        let (_tx, rx) = oneshot::channel::<u8>();
        let activity = TurnActivity::new();
        assert!(with_idle_timeout(rx, Duration::from_secs(10), &activity)
            .await
            .is_err());
    }

    /// Un tour qui parle PUIS se tait est coupé — mais seulement après une
    /// fenêtre complète de silence, comptée depuis le dernier signe de vie.
    #[tokio::test(start_paused = true)]
    async fn le_silence_se_compte_depuis_le_dernier_evenement() {
        let (_tx, rx) = oneshot::channel::<u8>();
        let activity = TurnActivity::new();
        let parleur = activity.clone();
        tokio::spawn(async move {
            for _ in 0..4 {
                tokio::time::sleep(Duration::from_secs(6)).await;
                parleur.bump();
            }
        });
        let debut = tokio::time::Instant::now();
        assert!(with_idle_timeout(rx, Duration::from_secs(10), &activity)
            .await
            .is_err());
        // 24 s d'activité, puis 10 s de silence : la coupure ne peut pas
        // tomber avant. Sans le redémarrage du compte, elle serait à 10 s.
        assert!(debut.elapsed() >= Duration::from_secs(30));
    }

    /// Une commande silencieuse n'est pas un agent muet ; une fois finie, si.
    #[tokio::test(start_paused = true)]
    async fn le_silence_d_un_outil_ouvert_ne_compte_pas() {
        let (_tx, rx) = oneshot::channel::<u8>();
        let activity = TurnActivity::new();
        for id in ["calcul", "rapport"] {
            activity.tool(id, true);
        }
        activity.tool("rapport", false);
        let calcul = activity.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(3_600)).await;
            calcul.tool("calcul", false);
            calcul.bump();
        });
        let debut = tokio::time::Instant::now();
        assert!(with_idle_timeout(rx, Duration::from_secs(10), &activity).await.is_err());
        let duree = debut.elapsed().as_secs();
        assert!((3_610..3_625).contains(&duree), "{duree} s");
    }

    /// Le future qui se résout tout de suite n'attend pas un tick.
    #[tokio::test(start_paused = true)]
    async fn une_fin_immediate_ne_coute_rien() {
        let (tx, rx) = oneshot::channel::<u8>();
        tx.send(3).unwrap();
        let activity = TurnActivity::new();
        assert_eq!(
            with_idle_timeout(rx, Duration::from_secs(600), &activity)
                .await
                .expect("pas de coupure")
                .expect("reçu"),
            3
        );
    }

    #[test]
    fn la_fenetre_se_cite_en_minutes_ou_en_secondes() {
        assert_eq!(describe(Duration::from_secs(600)), "10 min");
        assert_eq!(describe(Duration::from_secs(90)), "90 s");
        assert_eq!(describe(Duration::from_secs(1)), "1 s");
    }

    /// Fenêtre nulle = filet désactivé, jamais un tour tué instantanément.
    #[tokio::test(start_paused = true)]
    async fn une_fenetre_nulle_desactive_le_filet() {
        let (tx, rx) = oneshot::channel::<u8>();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(120)).await;
            let _ = tx.send(1);
        });
        let activity = TurnActivity::new();
        assert_eq!(
            with_idle_timeout(rx, Duration::ZERO, &activity)
                .await
                .expect("pas de coupure")
                .expect("reçu"),
            1
        );
    }
}
