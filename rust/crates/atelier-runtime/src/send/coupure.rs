//! Atelier s'est arrêté pendant une réponse : plantage, extinction du poste,
//! processus tué. Personne n'a écrit la fin de ce tour, le démarrage suivant
//! la pose. Sans elle, l'outil tournait pour toujours, la carte attendait une
//! réponse que plus personne ne lirait, et un message que l'agent n'a jamais vu
//! passait pour lu.

use super::fin::est_une_fin;
use super::reprise;
use crate::interactions;
use atelier_store::{CommandReceipt, CommandReceiptStore, HarnessJournal, ThreadStore};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashSet};

/// Le texte affiché au fil de l'eau prend des numéros que le journal n'a pas,
/// et une app restée ouverte le montre encore : la fin se place bien après.
const SAUT: u64 = 1_000_000;

const COUPE: &str = "Atelier s'est arrêté pendant cette réponse. Envoyez un message pour reprendre où elle en était.";
pub(super) const JAMAIS_PRIS: &str = "Atelier s'est arrêté avant que l'agent prenne ce message.";

/// Une réponse que l'arrêt d'Atelier a coupée le dit, quoi que son agent ait
/// rendu en partant.
pub(super) fn signer(fin: &mut Value) {
    fin["message"] = json!(COUPE);
    fin["cause"] = json!("app_closed");
}

pub(crate) fn refermer_les_coupures(
    threads: &mut ThreadStore,
    journal: &HarnessJournal,
    receipts: &CommandReceiptStore,
) {
    let mut fils: BTreeMap<String, Vec<&CommandReceipt>> = BTreeMap::new();
    for thread in threads.list() {
        if thread.status == "running" {
            let _ = threads.upsert(json!({"id": thread.id, "status": "idle"}), true);
            fils.entry(thread.id).or_default();
        }
    }
    // Une autre instance vivante partage ces fichiers : ces réponses sont
    // peut-être les siennes.
    let Some(coupes) = receipts.interrupted() else { return };
    for recu in coupes {
        fils.entry(recu.thread_id.clone()).or_default().push(recu);
    }
    // Un spécialiste montre aussi ses cartes chez son parent.
    let parents: BTreeSet<String> = fils
        .keys()
        .filter_map(|fil| Some(threads.get(fil)?.agent_link.as_ref()?.parent_thread_id.clone()))
        .filter(|parent| !fils.contains_key(parent))
        .collect();
    for parent in parents {
        let events = journal.materialize(&parent);
        Plume::ouvrir(journal, &parent).expirer_les_cartes(&events);
    }
    for (fil, recus) in &fils {
        let events = journal.materialize(fil);
        let mut plume = Plume::ouvrir(journal, fil);
        plume.expirer_les_cartes(&events);
        let tour = tour_coupe(&events, recus);
        let fin = tour.map(|tour| plume.clore(&events, tour));
        let non_lus = tour.map_or_else(Vec::new, |tour| jamais_lus(&events, tour));
        if let Some(thread) = threads.get(fil).filter(|_| !non_lus.is_empty()) {
            let fiche = reprise::noter_non_lus(thread, non_lus.iter().cloned());
            if let Err(error) = threads.upsert(fiche, true) {
                tracing::warn!(thread_id = %fil, %error, "messages non lus perdus pour l'agent");
            }
        }
        for recu in recus {
            solder(receipts, recu, &events, tour.zip(fin.as_deref()), &non_lus);
        }
    }
}

/// Ce que l'envoi est devenu, d'après la conversation.
fn solder(
    receipts: &CommandReceiptStore,
    recu: &CommandReceipt,
    events: &[Value],
    coupe: Option<(&str, &str)>,
    non_lus: &[String],
) {
    let id = recu.client_message_id.as_str();
    let tour = recu.turn_id.as_deref().or_else(|| tour_du_message(events, id));
    let (statut, fin, issue) = match (tour, coupe) {
        (None, _) => ("cancelled", None, Some(JAMAIS_PRIS)),
        (Some(_), _) if non_lus.iter().any(|manque| manque == id) => ("cancelled", None, Some(JAMAIS_PRIS)),
        (Some(tour), Some((coupe, fin))) if tour == coupe => ("failed", Some(fin), Some(COUPE)),
        (Some(tour), _) => match events.iter().find(|e| est_une_fin(e) && tour_de(e) == Some(tour)) {
            Some(fin) => {
                let reussi = fin["kind"] == "done" && fin["ok"] != false;
                (if reussi { "completed" } else { "failed" }, fin["meta"]["eventId"].as_str(), None)
            }
            // Coupé avant que les coupures se referment, et la conversation a
            // continué : son tour n'aura jamais de fin.
            None => ("failed", None, Some(COUPE)),
        },
    };
    if let Err(error) = receipts.settle(id, statut, tour, fin, issue) {
        tracing::warn!(client_message_id = id, %error, "reçu coupé non soldé");
    }
}

fn tour_de(event: &Value) -> Option<&str> {
    event
        .pointer("/meta/turnId")
        .and_then(Value::as_str)
        .filter(|tour| !tour.is_empty() && !tour.starts_with("thread:"))
}

fn tour_du_message<'a>(events: &'a [Value], id: &str) -> Option<&'a str> {
    events
        .iter()
        .find(|e| e["kind"] == "user" && reprise::identite(e) == Some(id))
        .and_then(tour_de)
}

/// Dernier tour ouvert, s'il n'a pas de fin. Un historique importé n'en a
/// pas non plus : quand des envois sont connus, l'un d'eux doit en être.
fn tour_coupe<'a>(events: &'a [Value], recus: &[&CommandReceipt]) -> Option<&'a str> {
    let mut vus = HashSet::new();
    let dernier = events.iter().filter_map(tour_de).filter(|tour| vus.insert(*tour)).last()?;
    let en_est = |recu: &&CommandReceipt| {
        recu.turn_id.as_deref().or_else(|| tour_du_message(events, &recu.client_message_id)) == Some(dernier)
    };
    let fini = events.iter().any(|e| est_une_fin(e) && tour_de(e) == Some(dernier));
    (!fini && (recus.is_empty() || recus.iter().any(en_est))).then_some(dernier)
}

/// Messages de ce tour que l'agent n'a jamais lus : ceux qui attendaient encore
/// et, s'il n'a donné aucun signe, celui qui l'a ouvert.
fn jamais_lus(events: &[Value], tour: &str) -> Vec<String> {
    let mut du_tour = events.iter().filter(|e| tour_de(e) == Some(tour)).peekable();
    let muet = du_tour.clone().all(|e| {
        matches!(e["kind"].as_str(), Some("user" | "agent_message"))
            || e["name"].as_str().is_some_and(|nom| nom.starts_with("__") && nom != "__steered")
    });
    if !muet {
        du_tour.next();
    }
    // Pris dans l'ordre : les premiers à attendre sont les premiers lus.
    let pris = du_tour.clone().filter(|e| e["name"] == "__steered").count();
    du_tour
        .filter(|e| e["kind"] == "user")
        .filter_map(reprise::identite)
        .skip(pris)
        .map(str::to_string)
        .collect()
}

/// Écrit à la suite d'un journal, après tout ce qu'une app a pu afficher.
struct Plume<'a> {
    journal: &'a HarnessJournal,
    fil: &'a str,
    sequence: u64,
}

impl<'a> Plume<'a> {
    fn ouvrir(journal: &'a HarnessJournal, fil: &'a str) -> Self {
        Self { journal, fil, sequence: journal.last_sequence(fil) + SAUT }
    }

    /// Rend l'identité de l'événement écrit.
    fn ecrire(&mut self, mut event: Value) -> String {
        interactions::reinscrire(&mut event, self.sequence);
        self.sequence += 1;
        if let Err(error) = self.journal.try_append(&event) {
            tracing::warn!(thread_id = self.fil, %error, "fin d'un tour coupé non journalisée");
        }
        event["meta"]["eventId"].as_str().unwrap_or_default().to_string()
    }

    fn expirer_les_cartes(&mut self, events: &[Value]) {
        for carte in events.iter().filter(|e| interactions::en_attente(e)) {
            let mut carte = carte.clone();
            carte["state"] = json!("expired");
            self.ecrire(carte);
        }
    }

    fn clore(&mut self, events: &[Value], tour: &str) -> String {
        for outil in atelier_harness::outils_interrompus(events, tour) {
            self.ecrire(outil);
        }
        let agent = events
            .iter()
            .filter(|e| tour_de(e) == Some(tour))
            .find_map(|e| e.pointer("/meta/provider"));
        let mut fin = json!({
            "kind": "error",
            "stopped": false,
            "meta": {
                "schemaVersion": 1,
                "provider": agent,
                "threadId": self.fil,
                "turnId": tour,
                "durable": true,
                "origin": "atelier",
            },
        });
        signer(&mut fin);
        poser_les_fichiers(&mut fin, events, tour);
        self.ecrire(fin)
    }
}

/// Les fichiers que l'agent a dit avoir modifiés. Personne n'a relevé l'état
/// du projet à la coupure (`endTree`) : revenir en arrière demandera donc une
/// confirmation.
fn poser_les_fichiers(fin: &mut Value, events: &[Value], tour: &str) {
    let mut touches = BTreeSet::new();
    let mut origine = None;
    for event in events.iter().filter(|e| e["kind"] == "edit" && tour_de(e) == Some(tour)) {
        let fichiers = event["files"].as_array().into_iter().flatten();
        touches.extend(fichiers.filter_map(|fichier| fichier["path"].as_str()));
        origine = origine.or(event["baseSha"].as_str().zip(event["projectRoot"].as_str()));
    }
    let Some((sha, projet)) = origine.filter(|_| !touches.is_empty()) else { return };
    fin["projectRoot"] = json!(projet);
    fin["filesChanged"] = json!(touches);
    fin["checkpoint"] = json!({"snapshotSha": sha, "filesChanged": touches});
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    struct Banc {
        dir: tempfile::TempDir,
        journal: HarnessJournal,
    }

    impl Banc {
        fn nouveau() -> Self {
            let dir = tempdir().unwrap();
            let journal = HarnessJournal::new(dir.path());
            Self { dir, journal }
        }

        fn fils(&self) -> ThreadStore {
            ThreadStore::open(self.dir.path().join("threads.json"))
        }

        fn recus(&self) -> CommandReceiptStore {
            CommandReceiptStore::open(self.dir.path().join("recus.json"))
        }

        fn inscrit(&self, fil: &str, tour: Option<&str>, message: Option<&str>, mut event: Value) {
            event["meta"] = json!({
                "schemaVersion": 1, "provider": "codex", "threadId": fil, "durable": true, "ts": 1,
                "eventId": uuid::Uuid::new_v4().to_string(),
                "sequence": self.journal.last_sequence(fil) + 1,
            });
            if let Some(tour) = tour {
                event["meta"]["turnId"] = json!(tour);
            }
            if let Some(message) = message {
                event["meta"]["messageId"] = json!(message);
            }
            if let Some(outil) = event["id"].as_str().map(str::to_string) {
                event["meta"]["itemId"] = json!(outil);
            }
            self.journal.try_append(&event).unwrap();
        }

        fn message(&self, fil: &str, tour: &str, id: &str) {
            self.inscrit(fil, Some(tour), Some(id), json!({"kind":"user", "text":format!("texte {id}")}));
        }

        /// Redémarrage d'Atelier : les reçus de l'instance morte sont relus.
        fn redemarre(&self) -> (ThreadStore, CommandReceiptStore) {
            let (mut fils, recus) = (self.fils(), self.recus());
            refermer_les_coupures(&mut fils, &self.journal, &recus);
            (fils, recus)
        }

        fn recit(&self, fil: &str) -> Vec<String> {
            self.journal
                .materialize(fil)
                .iter()
                .map(|e| {
                    let etat = ["status", "state", "text", "cause", "name"]
                        .into_iter()
                        .find_map(|cle| e[cle].as_str())
                        .unwrap_or("");
                    format!("{} {etat}", e["kind"].as_str().unwrap()).trim_end().to_string()
                })
                .collect()
        }
    }

    fn au_travail(fils: &mut ThreadStore, id: &str) {
        fils.upsert(json!({"id":id, "provider":"codex", "status":"running", "sessionId":"s1"}), false)
            .unwrap();
    }

    fn statut(recus: &CommandReceiptStore, id: &str) -> (String, Option<String>) {
        let recu = recus.get(id).unwrap();
        (recu.status, recu.turn_id)
    }

    #[test]
    fn une_reponse_coupee_se_referme_au_demarrage_suivant() {
        let banc = Banc::nouveau();
        au_travail(&mut banc.fils(), "fil");
        {
            let recus = banc.recus();
            for id in ["m1", "m2", "m3", "m4"] {
                recus.reserve(id, id, "fil", "codex").unwrap();
            }
            recus.update("m1", "started", Some("t1"), None, None).unwrap();
        }
        banc.message("fil", "t1", "m1");
        let outil = |id: &str, statut: &str| json!({"kind":"tool_update", "id":id, "status":statut, "output":"12 %"});
        banc.inscrit("fil", Some("t1"), None, outil("a", "completed"));
        banc.inscrit("fil", Some("t1"), None, outil("b", "inProgress"));
        banc.message("fil", "t1", "m2");
        banc.message("fil", "t1", "m3");
        banc.inscrit("fil", Some("t1"), None, json!({"kind":"tool", "name":"__steered"}));
        banc.inscrit("fil", Some("t1"), None, json!({"kind":"interaction", "requestId":"q", "state":"pending"}));
        let dernier = banc.journal.last_sequence("fil");

        let (fils, recus) = banc.redemarre();
        assert_eq!(
            banc.recit("fil"),
            [
                "user texte m1",
                "tool_update completed",
                "tool_update interrupted",
                "user texte m2",
                "user texte m3",
                "tool __steered",
                "interaction expired",
                "error app_closed",
            ]
        );
        let events = banc.journal.materialize("fil");
        let fin = events.last().unwrap();
        assert_eq!((&fin["meta"]["turnId"], &fin["meta"]["provider"]), (&json!("t1"), &json!("codex")));
        let coupee = events.iter().find(|e| e["id"] == "b").unwrap();
        assert_eq!((&coupee["output"], &coupee["meta"]["itemId"]), (&json!("12 %"), &json!("b")));
        // une app restée ouverte montre du texte numéroté après le journal
        assert!(events.iter().all(|e| {
            let sequence = e["meta"]["sequence"].as_u64().unwrap();
            sequence <= dernier || sequence >= dernier + SAUT
        }));
        assert_eq!(banc.journal.next_sequence("fil"), fin["meta"]["sequence"].as_u64().unwrap() + 1);

        let fil = fils.get("fil").unwrap();
        assert_eq!((fil.status.as_str(), fil.session_id.as_deref()), ("idle", Some("s1")));
        assert_eq!(fil.extra["messagesNonLus"], json!(["m3"]), "m1 a eu une suite, m2 a été pris");
        let t1 = Some("t1".to_string());
        assert_eq!(statut(&recus, "m1"), ("failed".into(), t1.clone()));
        assert_eq!(recus.get("m1").unwrap().terminal_event_id.as_deref(), fin["meta"]["eventId"].as_str());
        assert_eq!(statut(&recus, "m3"), ("cancelled".into(), t1), "sa bulle est dans le fil");
        assert_eq!(statut(&recus, "m4"), ("cancelled".into(), None), "jamais inscrit : il revient au champ");

        // un deuxième démarrage n'a plus rien à dire
        drop((fils, recus));
        let avant = banc.journal.last_sequence("fil");
        banc.redemarre();
        assert_eq!(banc.journal.last_sequence("fil"), avant);
    }

    #[test]
    fn un_message_coupe_avant_tout_signe_de_l_agent_lui_sera_redonne() {
        let banc = Banc::nouveau();
        au_travail(&mut banc.fils(), "fil");
        banc.message("fil", "t1", "m1");
        banc.inscrit("fil", Some("t1"), None, json!({"kind":"done", "ok":true}));
        banc.message("fil", "t2", "m2");
        banc.inscrit("fil", Some("t2"), None, json!({"kind":"tool", "name":"__session-restored"}));
        banc.message("fil", "t2", "m3");
        let (fils, _) = banc.redemarre();
        assert_eq!(fils.get("fil").unwrap().extra["messagesNonLus"], json!(["m2", "m3"]));
    }

    #[test]
    fn un_tour_fini_ou_un_historique_importe_ne_sont_pas_touches() {
        let banc = Banc::nouveau();
        {
            let (mut fils, recus) = (banc.fils(), banc.recus());
            for fil in ["fini", "importe"] {
                au_travail(&mut fils, fil);
                recus.reserve(fil, fil, fil, "codex").unwrap();
            }
        }
        // Arrêt entre la fin de la réponse et son reçu.
        banc.message("fini", "t1", "fini");
        banc.inscrit("fini", Some("t1"), None, json!({"kind":"done", "ok":true}));
        // Arrêt pendant que l'envoi se préparait : le dernier tour est importé.
        banc.message("importe", "vieux", "autre");
        banc.inscrit("importe", Some("vieux"), None, json!({"kind":"text", "text":"réponse"}));

        let (fils, recus) = banc.redemarre();
        assert_eq!(banc.recit("fini"), ["user texte fini", "done"]);
        assert_eq!(banc.recit("importe"), ["user texte autre", "text réponse"]);
        assert_eq!(statut(&recus, "fini"), ("completed".into(), Some("t1".into())));
        assert_eq!(statut(&recus, "importe"), ("cancelled".into(), None));
        assert!(fils.list().iter().all(|fil| fil.status == "idle" && !fil.extra.contains_key("messagesNonLus")));
    }

    /// Les versions d'avant marquaient l'envoi « incertain » et en restaient là.
    #[test]
    fn une_coupure_ancienne_se_referme_aussi() {
        let banc = Banc::nouveau();
        for (fil, id) in [("resté là", "m1"), ("repris", "m2")] {
            banc.fils().upsert(json!({"id":fil, "provider":"codex"}), false).unwrap();
            banc.recus().reserve(id, id, fil, "codex").unwrap();
            banc.message(fil, "t1", id);
            banc.inscrit(fil, Some("t1"), None, json!({"kind":"tool_update", "id":"a", "status":"running"}));
        }
        banc.message("repris", "t2", "m3");
        banc.inscrit("repris", Some("t2"), None, json!({"kind":"done", "ok":true}));
        assert_eq!(statut(&banc.recus(), "m1").0, "uncertain");

        let (_, recus) = banc.redemarre();
        assert_eq!(banc.recit("resté là"), ["user texte m1", "tool_update interrupted", "error app_closed"]);
        assert_eq!(
            banc.recit("repris"),
            ["user texte m2", "tool_update running", "user texte m3", "done"],
            "rien ne s'ajoute à une conversation qui a continué"
        );
        for id in ["m1", "m2"] {
            assert_eq!(statut(&recus, id), ("failed".into(), Some("t1".into())));
        }
    }

    #[test]
    fn la_carte_d_un_specialiste_se_ferme_aussi_chez_son_parent() {
        let banc = Banc::nouveau();
        {
            let mut fils = banc.fils();
            fils.upsert(json!({"id":"parent", "provider":"codex"}), false).unwrap();
            fils.upsert(
                json!({"id":"enfant", "provider":"codex", "status":"running", "agentLink":{
                    "parentThreadId":"parent", "createdAt":"2026-12-22T00:00:00Z", "autoDeliveryLimit":2}}),
                false,
            )
            .unwrap();
        }
        let carte = json!({"kind":"interaction", "requestId":"q", "state":"pending"});
        banc.message("enfant", "t1", "m1");
        banc.inscrit("enfant", Some("t1"), None, carte.clone());
        banc.message("parent", "p1", "m0");
        banc.inscrit("parent", None, None, carte);
        banc.redemarre();
        assert_eq!(banc.recit("enfant"), ["user texte m1", "interaction expired", "error app_closed"]);
        assert_eq!(banc.recit("parent"), ["user texte m0", "interaction expired"]);
    }

    /// Une seconde instance partage les fichiers : la réponse en cours chez
    /// l'autre ne doit pas être déclarée coupée.
    #[test]
    fn une_autre_instance_vivante_garde_ses_reponses() {
        let banc = Banc::nouveau();
        au_travail(&mut banc.fils(), "fil");
        let vivante = banc.recus();
        vivante.reserve("m1", "m1", "fil", "codex").unwrap();
        banc.message("fil", "t1", "m1");
        let (_, recus) = banc.redemarre();
        assert_eq!(banc.recit("fil"), ["user texte m1"]);
        assert_eq!(statut(&recus, "m1").0, "received");
    }
}
