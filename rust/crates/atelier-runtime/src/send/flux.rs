//! Les événements d'un agent, de celui qui les lit à celui qui les enregistre
//! et les montre.
//!
//! Tout passe dans l'ordre, sauf ce qu'une commande écrit en chemin : seul son
//! dernier état compte. Il attend à part, remplacé par le suivant, et sort
//! quelques fois par seconde. Une installation bavarde ne ralentit ni l'agent,
//! ni le texte, ni l'écran.

use atelier_harness::en_cours;
use serde_json::Value;
use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Au-delà, l'agent attend. Le rappel d'un fournisseur est synchrone : le
/// traitement se fait hors des fils réseau de Tokio.
const MAX_EVENEMENTS: usize = 128;

/// Entre deux états d'une même commande : un dixième de seconde, davantage
/// quand sa sortie est longue à envoyer et à afficher.
fn repit(octets: usize) -> Duration {
    Duration::from_millis(100 + octets as u64 / 256)
}

/// Une commande annoncée, pas encore finie.
struct Commande {
    id: String,
    /// Son dernier état, s'il n'est pas encore sorti.
    etat: Option<(Value, usize)>,
    /// Pas avant. `None` : l'annonce est encore dans la file.
    des: Option<Instant>,
}

struct Attente {
    /// Comptés jusqu'à la fin du traitement, pas seulement jusqu'à la sortie de
    /// la file. Un événement plus gros que le budget passe seul : il existe
    /// déjà, il ne peut pas se multiplier.
    octets: usize,
    ferme: bool,
    emetteurs: usize,
    file: VecDeque<(Value, usize)>,
    commandes: Vec<Commande>,
}

impl Attente {
    /// On remplace un état provisoire sans payer les deux exemplaires. Le
    /// dernier état d'une commande reste soumis au même plafond que le texte.
    /// Attendre avant de modifier la file, jamais entre le tri et l'annonce.
    fn recevable(&self, event: &Value, octets: usize, max: usize) -> bool {
        let assez = |pris: usize| pris == 0 || pris.saturating_add(octets) <= max;
        let place = self.file.len() < MAX_EVENEMENTS;
        if place && assez(self.octets) {
            return true;
        }
        if event["kind"] != "tool_update" {
            return false;
        }
        let Some(commande) = self.commandes.iter().find(|c| event["id"] == c.id.as_str()) else {
            return false;
        };
        let ancien = commande.etat.as_ref().map_or(0, |(_, taille)| *taille);
        (place || en_cours(event)) && assez(self.octets - ancien)
    }

    /// Met de côté ce qu'une commande écrit en chemin. Rend ce qui va dans la
    /// file.
    fn trier(&mut self, event: Value, octets: usize) -> Option<Value> {
        match event["kind"].as_str() {
            // La fin du tour garde ce que ses commandes ont écrit.
            Some("done" | "error") => {
                for commande in &mut self.commandes {
                    self.file.extend(commande.etat.take());
                }
            }
            Some("tool_update") => {
                let id = event["id"].as_str().unwrap_or("");
                let place = self.commandes.iter().position(|commande| commande.id == id);
                match (place, en_cours(&event)) {
                    (Some(place), true) => {
                        let ancien = self.commandes[place].etat.replace((event, octets));
                        self.octets += octets;
                        self.octets -= ancien.map_or(0, |(_, octets)| octets);
                        return None;
                    }
                    (Some(place), false) => {
                        let finie = self.commandes.remove(place);
                        self.octets -= finie.etat.map_or(0, |(_, octets)| octets);
                    }
                    (None, true) if !id.is_empty() => {
                        self.commandes.push(Commande { id: id.to_string(), etat: None, des: None });
                    }
                    (None, _) => {}
                }
            }
            _ => {}
        }
        Some(event)
    }

    /// Le prochain à traiter. L'état d'une commande passe devant la file dès
    /// que son heure est venue : sa ligne est déjà à sa place.
    fn sortir(&mut self, maintenant: Instant) -> Option<(Value, usize)> {
        let due = self
            .commandes
            .iter_mut()
            .filter(|commande| commande.etat.is_some() && commande.des.is_some_and(|des| des <= maintenant))
            .min_by_key(|commande| commande.des);
        if let Some(commande) = due {
            let (etat, octets) = commande.etat.take()?;
            commande.des = Some(maintenant + repit(octets));
            return Some((etat, octets));
        }
        let Some((event, octets)) = self.file.pop_front() else {
            let fini = self.ferme || self.emetteurs == 0;
            return fini.then(|| self.commandes.iter_mut().find_map(|commande| commande.etat.take())).flatten();
        };
        if en_cours(&event) {
            if let Some(commande) = self.commandes.iter_mut().find(|commande| event["id"] == commande.id.as_str()) {
                commande.des.get_or_insert(maintenant);
            }
        }
        Some((event, octets))
    }

    /// Quand l'état d'une commande pourra sortir.
    fn prochaine_sortie(&self) -> Option<Instant> {
        self.commandes.iter().filter(|commande| commande.etat.is_some()).filter_map(|commande| commande.des).min()
    }
}

struct Partage {
    attente: Mutex<Attente>,
    change: Condvar,
    max: usize,
}

impl Partage {
    fn verrou(&self) -> MutexGuard<'_, Attente> {
        self.attente.lock().unwrap_or_else(|e| e.into_inner())
    }
}

pub(super) fn provider_event_queue(max: usize) -> (EventSender, EventReceiver) {
    let attente = Attente { octets: 0, ferme: false, emetteurs: 1, file: VecDeque::new(), commandes: Vec::new() };
    let partage = Arc::new(Partage { attente: Mutex::new(attente), change: Condvar::new(), max });
    (EventSender { partage: partage.clone() }, EventReceiver { partage })
}

pub(super) struct EventSender {
    partage: Arc<Partage>,
}

impl Clone for EventSender {
    fn clone(&self) -> Self {
        self.partage.verrou().emetteurs += 1;
        Self { partage: self.partage.clone() }
    }
}

impl Drop for EventSender {
    fn drop(&mut self) {
        self.partage.verrou().emetteurs -= 1;
        self.partage.change.notify_all();
    }
}

impl EventSender {
    pub(super) fn close(&self) {
        self.partage.verrou().ferme = true;
        self.partage.change.notify_all();
    }

    pub(super) fn send(&self, mut event: Value) -> Result<(), ()> {
        let octets = poids_en_file(&mut event);
        let mut attente = self.partage.verrou();
        if !attente.ferme && !attente.recevable(&event, octets, self.partage.max) {
            // Seule la saturation nécessite un fil de remplacement Tokio.
            let patienter = || {
                while !attente.ferme && !attente.recevable(&event, octets, self.partage.max) {
                    attente = self.partage.change.wait(attente).unwrap_or_else(|e| e.into_inner());
                }
                attente
            };
            attente = if tokio::runtime::Handle::try_current()
                .is_ok_and(|handle| handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
            {
                tokio::task::block_in_place(patienter)
            } else {
                patienter()
            };
        }
        if attente.ferme {
            return Err(());
        }
        if let Some(event) = attente.trier(event, octets) {
            attente.octets += octets;
            let suite = attente.file.back_mut().is_some_and(|(precedent, poids)| {
                let suite = coalesce_provider_delta(precedent, &event);
                if suite {
                    *poids += octets;
                }
                suite
            });
            if !suite {
                attente.file.push_back((event, octets));
            }
            tracing::trace!(queued_bytes = attente.octets, queued_events = attente.file.len(), event_bytes = octets, "provider event queue");
        }
        drop(attente);
        self.partage.change.notify_all();
        Ok(())
    }
}

/// Les sorties provisoires souvent remplacées ne sont pas encore du JSON
/// sur le fil. Facturer leur allocation réelle et les guillemets déjà
/// comptés par poids, sans scanner plusieurs Mo à chaque ligne de terminal.
/// Les états définitifs et les autres événements conservent leur poids exact.
fn poids_en_file(event: &mut Value) -> usize {
    if !en_cours(event) {
        return poids(event);
    }
    let Some(Value::String(texte)) = event.get_mut("output") else {
        return poids(event);
    };
    let sortie = std::mem::take(texte);
    let n = poids(event).saturating_add(sortie.capacity());
    event["output"] = Value::String(sortie);
    n
}

/// Taille d'un événement sur le fil, sans l'écrire.
fn poids(event: &Value) -> usize {
    struct Compteur(usize);
    impl std::io::Write for Compteur {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0 += bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut compteur = Compteur(0);
    let _ = serde_json::to_writer(&mut compteur, event);
    compteur.0.max(1)
}

/// Colle un morceau de texte au précédent quand ils ne diffèrent que par lui.
fn coalesce_provider_delta(previous: &mut Value, next: &Value) -> bool {
    let (Some(left), Some(right)) = (previous.as_object_mut(), next.as_object()) else { return false };
    if !matches!(left.get("kind").and_then(Value::as_str), Some("delta" | "thinking_delta"))
        || left.len() != right.len()
        || left.iter().any(|(key, value)| key != "text" && right.get(key) != Some(value))
    {
        return false;
    }
    let Some(tail) = right.get("text").and_then(Value::as_str) else { return false };
    let Some(Value::String(text)) = left.get_mut("text") else { return false };
    if text.len().saturating_add(tail.len()) > 64 * 1024 {
        return false;
    }
    text.push_str(tail);
    true
}

pub(super) enum Recu {
    Evenement(QueuedEvent),
    /// Rien avant l'heure demandée.
    Silence,
    /// L'agent a fini, et tout est sorti.
    Fin,
}

/// Un événement en traitement : il compte dans le budget jusqu'à être lâché.
pub(super) struct QueuedEvent {
    pub(super) value: Option<Value>,
    octets: usize,
    partage: Arc<Partage>,
}

impl Drop for QueuedEvent {
    fn drop(&mut self) {
        self.partage.verrou().octets -= self.octets;
        self.partage.change.notify_all();
    }
}

pub(super) struct EventReceiver {
    partage: Arc<Partage>,
}

impl EventReceiver {
    pub(super) fn recv(&self, jusqu_a: Option<Instant>) -> Recu {
        let mut attente = self.partage.verrou();
        loop {
            let maintenant = Instant::now();
            if let Some((event, octets)) = attente.sortir(maintenant) {
                self.partage.change.notify_all();
                return Recu::Evenement(QueuedEvent { value: Some(event), octets, partage: self.partage.clone() });
            }
            if attente.ferme || attente.emetteurs == 0 {
                return Recu::Fin;
            }
            if jusqu_a.is_some_and(|heure| heure <= maintenant) {
                return Recu::Silence;
            }
            attente = match attente.prochaine_sortie().into_iter().chain(jusqu_a).min() {
                Some(heure) => {
                    let attendu = self.partage.change.wait_timeout(attente, heure - maintenant);
                    attendu.unwrap_or_else(|e| e.into_inner()).0
                }
                None => self.partage.change.wait(attente).unwrap_or_else(|e| e.into_inner()),
            };
        }
    }
}

impl Drop for EventReceiver {
    fn drop(&mut self) {
        let mut attente = self.partage.verrou();
        attente.ferme = true;
        attente.file.clear();
        attente.commandes.clear();
        self.partage.change.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn pris(rx: &EventReceiver) -> Option<QueuedEvent> {
        match rx.recv(None) {
            Recu::Evenement(pris) => Some(pris),
            Recu::Silence | Recu::Fin => None,
        }
    }

    fn suivant(rx: &EventReceiver) -> Option<Value> {
        pris(rx).map(|mut pris| pris.value.take().unwrap())
    }

    #[test]
    fn event_queue_only_merges_adjacent_compatible_deltas() {
        let (sender,receiver) = provider_event_queue(4096);
        for ev in [json!({"kind":"delta","id":"a","text":"one"}),json!({"kind":"delta","id":"a","text":"two"}),json!({"kind":"delta","id":"b","text":"other"}),json!({"kind":"tool","name":"barrier"}),json!({"kind":"delta","id":"b","text":"last"}),json!({"kind":"done"})] { sender.send(ev).unwrap(); }
        sender.close();
        let events: Vec<Value> = std::iter::from_fn(|| suivant(&receiver)).collect();
        assert_eq!(events.len(),5);
        assert_eq!(events[0]["text"],"onetwo");
        assert_eq!(events[1]["text"],"other");
        assert_eq!(events[2]["kind"],"tool");
        assert_eq!(events[3]["text"],"last");
        assert_eq!(events[4]["kind"],"done");
    }

    #[test]
    fn event_queue_backpressures_bytes_until_processing_finishes() {
        let (sender, receiver) = provider_event_queue(64);
        let event = json!({"kind":"delta","text":"a".repeat(30)});
        sender.send(event.clone()).unwrap();
        let first = pris(&receiver).unwrap();
        let (signal, received) = std::sync::mpsc::channel();
        let second = sender.clone();
        let producer = std::thread::spawn(move || { second.send(event).unwrap(); signal.send(()).unwrap(); });
        assert!(received.recv_timeout(std::time::Duration::from_millis(30)).is_err(), "dequeue alone must not release the byte budget");
        drop(first);
        received.recv_timeout(std::time::Duration::from_secs(1)).unwrap();
        drop(pris(&receiver));
        producer.join().unwrap();
        sender.send(json!({"kind":"done"})).unwrap();
        sender.close();
        assert_eq!(suivant(&receiver).unwrap()["kind"], "done");
        assert!(pris(&receiver).is_none());
        assert!(sender.send(json!({"kind":"delta","text":"late"})).is_err());
    }

    #[test]
    fn event_queue_consumer_failure_releases_blocked_producer() {
        let (sender, receiver) = provider_event_queue(1);
        sender.send(json!({"text":"oversized event admitted alone"})).unwrap();
        let producer = std::thread::spawn(move || sender.send(json!({"kind":"done"})));
        drop(receiver);
        assert!(producer.join().unwrap().is_err());
    }

    fn etat(statut: &str, sortie: &str) -> Value {
        json!({"kind":"tool_update","id":"c1","name":"Bash","status":statut,"output":sortie})
    }

    #[test]
    fn une_sortie_provisoire_compte_son_allocation_sans_alterer_les_donnees() {
        let mut sortie = String::with_capacity(65536);
        sortie.push_str("éè\n\t\u{0}🙂");
        let reserve = sortie.capacity();
        let mut event = etat("inProgress", "");
        event["output"] = Value::String(sortie);
        let attendu = event.clone();
        assert_eq!(poids_en_file(&mut event), poids(&etat("inProgress", "")) + reserve);
        assert_eq!(event, attendu);
        event["status"] = json!("completed");
        assert_eq!(poids_en_file(&mut event), serde_json::to_vec(&event).unwrap().len());
    }

    #[test]
    fn les_sorties_provisoires_partagent_aussi_le_budget_sans_double_comptage() {
        let (tx, rx) = provider_event_queue(512);
        tx.send(etat("inProgress", "")).unwrap();
        tx.send(etat("inProgress", &"A".repeat(300))).unwrap();
        tx.send(etat("inProgress", &"B".repeat(300))).unwrap();
        let producer = tx.clone();
        let (signal, received) = std::sync::mpsc::channel();
        let team = std::thread::spawn(move || {
            producer.send(etat("inProgress", &"C".repeat(1024))).unwrap();
            signal.send(()).unwrap();
        });
        assert!(received.recv_timeout(Duration::from_millis(30)).is_err());
        assert_eq!(suivant(&rx).unwrap()["output"], "");
        received.recv_timeout(Duration::from_secs(1)).unwrap();
        team.join().unwrap();
        tx.close();
        assert_eq!(suivant(&rx).unwrap()["output"], "C".repeat(1024));
        assert!(suivant(&rx).is_none());
    }

    /// Lance `agent` sur son propre fil : un agent bloqué fait échouer l'essai
    /// au lieu de le geler.
    fn sans_attendre(agent: impl FnOnce() + Send + 'static) {
        let (fini, attendu) = std::sync::mpsc::channel();
        std::thread::spawn(move || { agent(); let _ = fini.send(()); });
        attendu.recv_timeout(Duration::from_secs(5)).expect("l'agent ne doit pas attendre l'écran");
    }

    /// Un `pip install` ou un entraînement écrit des milliers de fois : seul
    /// son dernier état compte, et l'agent ne l'attend pas.
    #[test]
    fn une_commande_bavarde_ne_bloque_pas_l_agent_et_ne_garde_que_son_dernier_etat() {
        let (tx, rx) = provider_event_queue(4 * 1024 * 1024);
        let agent = tx.clone();
        sans_attendre(move || {
            agent.send(etat("inProgress", "")).unwrap();
            for ligne in 1..=2_000 {
                agent.send(etat("inProgress", &format!("{ligne} {}", "x".repeat(16 * 1024)))).unwrap();
            }
        });
        assert_eq!(suivant(&rx).unwrap()["output"], "");
        assert!(suivant(&rx).unwrap()["output"].as_str().unwrap().starts_with("2000 "));
        tx.close();
        assert!(suivant(&rx).is_none());
    }

    /// Un état écrit avant la fin, montré après elle, remettrait la commande en
    /// marche.
    #[test]
    fn la_fin_d_une_commande_efface_ce_qui_restait_a_montrer() {
        let (tx, rx) = provider_event_queue(1 << 20);
        for (statut, sortie) in [("inProgress", ""), ("inProgress", "12 %"), ("inProgress", "80 %"), ("completed", "100 %")] {
            tx.send(etat(statut, sortie)).unwrap();
        }
        tx.send(json!({"kind":"done","ok":true})).unwrap();
        tx.close();
        let vus: Vec<Value> = std::iter::from_fn(|| suivant(&rx)).collect();
        let resume: Vec<(&str, &str)> = vus
            .iter()
            .map(|e| (e["status"].as_str().unwrap_or(""), e["output"].as_str().unwrap_or("fin")))
            .collect();
        assert_eq!(resume, [("inProgress", ""), ("completed", "100 %"), ("", "fin")]);
    }

    /// Le tour s'arrête au milieu d'une commande : ce qu'elle a écrit passe
    /// avant la fin, qui le garde.
    #[test]
    fn la_fin_du_tour_emporte_ce_que_la_commande_avait_ecrit() {
        let (tx, rx) = provider_event_queue(1 << 20);
        for sortie in ["", "12 %", "80 %"] {
            tx.send(etat("inProgress", sortie)).unwrap();
        }
        tx.send(json!({"kind":"error","message":"interrompu"})).unwrap();
        tx.close();
        let vus: Vec<Value> = std::iter::from_fn(|| suivant(&rx)).collect();
        assert_eq!(vus.len(), 3, "{vus:?}");
        assert_eq!(vus[1]["output"], "80 %");
        assert_eq!(vus[2]["kind"], "error");
    }

    /// Une sortie de 64 Ko, réécrite sans arrêt, ne prend pas la place du
    /// texte : quelques états par seconde, et le texte passe entre eux.
    #[test]
    fn une_grosse_sortie_laisse_passer_le_reste() {
        let (tx, rx) = provider_event_queue(4 * 1024 * 1024);
        tx.send(etat("inProgress", "")).unwrap();
        let agent = tx.clone();
        let fini = std::thread::spawn(move || {
            let debut = Instant::now();
            let mut mots = 0;
            while debut.elapsed() < Duration::from_millis(900) {
                agent.send(etat("inProgress", &"x".repeat(64 * 1024))).unwrap();
                agent.send(json!({"kind":"delta","text":"mot "})).unwrap();
                mots += 1;
                std::thread::sleep(Duration::from_millis(1));
            }
            agent.close();
            mots
        });
        let vus: Vec<Value> = std::iter::from_fn(|| suivant(&rx)).collect();
        let mots = fini.join().unwrap();
        let etats = vus.iter().filter(|e| e["kind"] == "tool_update").count();
        assert!((3..=6).contains(&etats), "{etats} états en 0,9 s");
        let texte: String = vus.iter().filter(|e| e["kind"] == "delta").map(|e| e["text"].as_str().unwrap()).collect();
        assert_eq!(texte, "mot ".repeat(mots), "le texte arrive entier");
    }

    /// Une commande qui a écrit puis s'est tue : celui qui enregistre se
    /// réveille à l'heure dite, sans attendre l'événement suivant.
    #[test]
    fn un_silence_rend_la_main_a_l_heure_demandee() {
        let (tx, rx) = provider_event_queue(1 << 20);
        let debut = Instant::now();
        assert!(matches!(rx.recv(Some(debut + Duration::from_millis(30))), Recu::Silence));
        assert!(debut.elapsed() >= Duration::from_millis(30));
        tx.send(json!({"kind":"delta","text":"a"})).unwrap();
        assert!(matches!(rx.recv(Some(debut)), Recu::Evenement(_)), "ce qui attend passe avant l'heure");
        tx.close();
        assert!(matches!(rx.recv(None), Recu::Fin));
    }
}
