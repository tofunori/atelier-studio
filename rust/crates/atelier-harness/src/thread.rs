//! Per-thread harness serializer.

use crate::kinds::{is_durable, is_ephemeral};
use crate::EmitFn;
use atelier_store::{HarnessJournal, JournalError};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TurnStatus {
    Active,
    Done,
}

/// Après combien de temps ce qu'une commande a montré s'écrit dans
/// l'historique. Le délai double à chaque fois : une commande de deux heures y
/// laisse une dizaine d'états, pas un par ligne.
const PREMIERE_TRACE: Duration = Duration::from_secs(5);

/// Un appel d'outil annoncé et pas encore conclu.
struct Outil {
    id: String,
    /// L'heure de son premier état : son chrono en part.
    debut: Value,
    /// Ce qu'on en a montré en dernier.
    etat: Value,
    /// L'historique a déjà cet état.
    ecrit: bool,
    trace: Instant,
    pas: Duration,
}

/// Un texte ou une pensée qui s'écrit, sa version finie pas encore reçue.
struct EnDirect {
    texte: String,
    debut: Value,
    item: Option<String>,
}

struct Turn {
    status: TurnStatus,
    terminal: bool,
    native_turn_id: Option<String>,
    outils: Vec<Outil>,
    texte: Option<EnDirect>,
    pensee: Option<EnDirect>,
    /// Le dernier compte de jetons.
    usage: Option<Value>,
    /// Ce que l'agent dit attendre, tant que rien d'autre ne s'est montré.
    attente: Option<Value>,
}

impl Turn {
    fn nouveau() -> Self {
        Turn {
            status: TurnStatus::Active,
            terminal: false,
            native_turn_id: None,
            outils: Vec::new(),
            texte: None,
            pensee: None,
            usage: None,
            attente: None,
        }
    }

    /// Ce qui s'écrit, dans l'ordre où ça a commencé.
    fn directs(&self) -> Vec<(&'static str, &EnDirect)> {
        let pensee = self.pensee.iter().map(|pensee| ("thinking", pensee));
        let mut directs: Vec<_> = pensee.chain(self.texte.iter().map(|texte| ("text", texte))).collect();
        directs.sort_by_key(|(_, direct)| direct.debut.as_u64());
        directs
    }

    /// Retient ce que l'écran montre et que l'historique n'a pas encore.
    fn retenir(&mut self, event: &Value) {
        let texte = event["text"].as_str().unwrap_or("");
        let kind = event["kind"].as_str().unwrap_or("");
        match kind {
            "usage" | "started" => {}
            "heartbeat" if !event["note"].is_string() => {}
            "heartbeat" | "drafting" => self.attente = Some(event.clone()).filter(|event| event["note"] != ""),
            _ => self.attente = None,
        }
        match kind {
            "delta" => EnDirect::ajouter(&mut self.texte, texte, &event["meta"]),
            "thinking_delta" => EnDirect::ajouter(&mut self.pensee, texte, &event["meta"]),
            // L'agent recommence sa réponse : le début qu'on en gardait est faux.
            // Un texte vide le retire : rien n'est encore venu à sa place.
            "stream_set" => self.texte = EnDirect::recommence(texte, &event["meta"]),
            "thinking_set" => self.pensee = EnDirect::recommence(texte, &event["meta"]),
            "text" | "proposed_plan" => self.texte = None,
            "thinking" => self.pensee = None,
            "usage" => self.usage = Some(event["usage"].clone()),
            "tool_update" => {
                let Some(id) = event.pointer("/meta/itemId").and_then(Value::as_str) else { return };
                let place = self.outils.iter().position(|outil| outil.id == id);
                let ecrit = event["meta"]["durable"] == true;
                match place {
                    Some(place) if !en_cours(event) => {
                        self.outils.remove(place);
                    }
                    Some(place) => {
                        let outil = &mut self.outils[place];
                        outil.etat = a_reecrire(event);
                        outil.ecrit = ecrit;
                        if ecrit {
                            outil.pas *= 2;
                            outil.trace = Instant::now() + outil.pas;
                        }
                    }
                    None if en_cours(event) => self.outils.push(Outil {
                        id: id.to_string(),
                        debut: event["meta"]["ts"].clone(),
                        etat: a_reecrire(event),
                        ecrit,
                        trace: Instant::now() + PREMIERE_TRACE,
                        pas: PREMIERE_TRACE,
                    }),
                    None => {}
                }
            }
            _ => {}
        }
    }
}

impl EnDirect {
    fn nouveau(texte: &str, meta: &Value) -> Self {
        EnDirect {
            texte: texte.to_string(),
            debut: meta["ts"].clone(),
            item: meta["itemId"].as_str().map(str::to_string),
        }
    }

    fn recommence(texte: &str, meta: &Value) -> Option<Self> {
        (!texte.is_empty()).then(|| EnDirect::nouveau(texte, meta))
    }

    fn ajouter(direct: &mut Option<Self>, morceau: &str, meta: &Value) {
        direct.get_or_insert_with(|| EnDirect::nouveau("", meta)).texte.push_str(morceau);
    }
}

/// Un statut sans issue connue. Chaque agent a son orthographe.
fn en_marche(statut: &Value) -> bool {
    let statut: String = statut
        .as_str()
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    matches!(
        statut.as_str(),
        "running" | "pending" | "queued" | "started" | "executing" | "inprogress"
    )
}

/// Un appel d'outil annoncé, pas encore conclu.
pub fn en_cours(event: &Value) -> bool {
    event["kind"] == "tool_update" && en_marche(&event["status"])
}

/// L'état d'un outil, à réécrire plus tard. Sa marque `session` disait où en était
/// la session de l'agent : elle a pu avancer depuis.
fn a_reecrire(outil: &Value) -> Value {
    let mut outil = outil.clone();
    if let Some(champs) = outil.as_object_mut() {
        champs.remove("session");
    }
    outil
}

/// Un appel d'outil que son tour abandonne, avec ce qu'il avait déjà rendu.
fn interrompu(mut outil: Value) -> Value {
    outil["status"] = json!("interrupted");
    // Les sous-agents de Claude vivent dans son processus et s'arrêtent avec
    // lui. Ceux de Codex ont leur propre fil, qui dit où il en est.
    if outil["source"] == "claude" {
        let agents = outil.pointer_mut("/agentActivity/agentsStates").and_then(Value::as_object_mut);
        for agent in agents.into_iter().flat_map(|a| a.values_mut()).filter(|a| en_marche(&a["status"])) {
            agent["status"] = json!("interrupted");
        }
    }
    outil
}

/// Les appels d'outils d'un tour coupé, « interrompus ». `events` :
/// l'historique relu, un état par appel.
pub fn outils_interrompus(events: &[Value], turn_id: &str) -> Vec<Value> {
    events
        .iter()
        .filter(|e| en_cours(e) && e.pointer("/meta/turnId").and_then(Value::as_str) == Some(turn_id))
        .map(|e| interrompu(a_reecrire(e)))
        .collect()
}

/// Message visible dans le fil, que le tour en cours n'a pas encore pris.
struct EnAttente {
    message_id: String,
    event: Value,
    place: Weak<()>,
}

impl EnAttente {
    fn attend_encore(&self) -> bool {
        self.place.strong_count() > 0
    }
}

/// Place d'un message dans la file de son fil. La lâcher l'en retire, quelle
/// que soit la raison : un message abandonné ne bloque jamais les suivants.
pub struct Place(#[allow(dead_code)] Arc<()>);

pub struct HarnessThread {
    thread_id: String,
    provider: String,
    emit: EmitFn,
    // Non optionnel : le journal est le septième écrivain de séquences
    // (avec send.rs, agent_mailbox.rs×2, agent_links.rs, ws_router.rs×2) —
    // `decorate()` route désormais TOUJOURS l'allocation par
    // `Journal::next_sequence`, il n'y a donc plus de mode « sans journal »
    // à fallback (inventaire + fix, revue finale 2026-08-28). Le seul
    // constructeur (HarnessManager::harness_for) fournissait déjà `Some(_)`
    // dans 100 % des cas.
    journal: HarnessJournal,
    active: Option<String>,
    en_attente: Vec<EnAttente>,
    turns: HashMap<String, Turn>,
    // Event ids are freshly allocated by decorate(), never replayed into dispatch.
    // Retaining them cannot deduplicate provider messages and grows on every delta.
    completed_turns: std::collections::VecDeque<String>,
    /// Fil supprimé : plus rien ne s'écrit ni ne s'affiche.
    closed: bool,
}

impl HarnessThread {
    pub fn new(
        thread_id: impl Into<String>,
        provider: impl Into<String>,
        emit: EmitFn,
        journal: HarnessJournal,
    ) -> Self {
        Self {
            thread_id: thread_id.into(),
            provider: provider.into(),
            emit,
            journal,
            active: None,
            en_attente: Vec::new(),
            turns: HashMap::new(),
            completed_turns: std::collections::VecDeque::new(),
            closed: false,
        }
    }

    pub(crate) fn close(&mut self) {
        self.closed = true;
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.closed
    }

    pub fn thread_id(&self) -> &str {
        &self.thread_id
    }

    pub fn provider(&self) -> &str {
        &self.provider
    }

    pub fn set_provider(&mut self, p: &str) {
        if !p.is_empty() {
            self.provider = p.to_string();
        }
    }

    pub fn active_turn_id(&self) -> Option<&str> {
        self.active.as_deref()
    }

    pub fn turn_status(&self, turn_id: &str) -> Option<TurnStatus> {
        self.turns.get(turn_id).map(|t| t.status.clone())
    }

    fn decorate(
        &mut self,
        mut event: Value,
        turn_id: &str,
        message_id: Option<&str>,
        item_id: Option<&str>,
        origin: &str,
        durable_override: Option<bool>,
    ) -> Value {
        let kind = event
            .get("kind")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        // Allocateur atomique partagé : ce compteur était local
        // (`self.sequence += 1`) et pouvait obtenir la même valeur qu'un des
        // six autres écrivains (send.rs, agent_mailbox.rs×2, agent_links.rs,
        // ws_router.rs×2) sur le même thread_id — septième écrivain
        // découvert par la revue finale 2026-08-28 (chemin vivant :
        // handle_send → decorate() → journal.append). `next_sequence`
        // coordonne désormais les sept.
        let sequence = self.journal.next_sequence(&self.thread_id);
        let event_id = Uuid::new_v4().to_string();
        let native = self
            .turns
            .get(turn_id)
            .and_then(|t| t.native_turn_id.clone());
        let durable = durable_override.unwrap_or_else(|| is_durable(&kind));
        let mut meta = json!({
            "schemaVersion": 1,
            "eventId": event_id,
            "provider": self.provider,
            "threadId": self.thread_id,
            "turnId": turn_id,
            "sequence": sequence,
            "ts": now_ms(),
            "durable": durable,
            "origin": origin,
        });
        if let Some(mid) = message_id {
            meta.as_object_mut()
                .unwrap()
                .insert("messageId".into(), json!(mid));
        }
        if let Some(iid) = item_id {
            meta.as_object_mut()
                .unwrap()
                .insert("itemId".into(), json!(iid));
        }
        if let Some(nt) = native {
            meta.as_object_mut()
                .unwrap()
                .insert("nativeTurnId".into(), json!(nt));
        }
        if let Some(obj) = event.as_object_mut() {
            obj.insert("meta".into(), meta);
        }
        event
    }

    fn dispatch(&mut self, out: Value) -> Result<(), JournalError> {
        if self.closed { return Ok(()); }
        let durable = out
            .pointer("/meta/durable")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        // Journal BEFORE UI acknowledgement (plan 033 Porte 5).
        if durable {
            if let Err(error) = self.journal.try_append(&out) {
                let mut degraded = out.clone();
                if let Some(meta) = degraded.get_mut("meta").and_then(Value::as_object_mut) {
                    meta.insert("durable".into(), Value::Bool(false));
                    meta.insert("persistence".into(), json!({"status":"failed","error":error.to_string()}));
                }
                if serde_json::to_vec(&degraded).map(|bytes| bytes.len() <= 1024 * 1024).unwrap_or(false) {
                    (self.emit)(degraded);
                }
                let sequence = self.journal.next_sequence(&self.thread_id);
                let storage_fault_id = out
                    .pointer("/meta/eventId")
                    .and_then(Value::as_str)
                    .map(|event_id| format!("journal-storage-{event_id}"))
                    .unwrap_or_else(|| "journal-storage-fault".to_string());
                (self.emit)(json!({
                    "kind":"activity",
                    "id":storage_fault_id,
                    "name":"journal",
                    "status":"failed",
                    "title":format!("Sauvegarde de l'historique impossible: {error}"),
                    "storageFault":{"code":"journal_append_failed","detail":error.to_string()},
                    "meta":{
                        "schemaVersion":1,
                        "eventId":Uuid::new_v4().to_string(),
                        "provider":self.provider,
                        "threadId":self.thread_id,
                        "turnId":out.pointer("/meta/turnId").cloned().unwrap_or(Value::Null),
                        "sequence":sequence,
                        "ts":now_ms(),
                        "durable":false,
                        "origin":"harness",
                        "persistence":{"status":"failed"},
                    }
                }));
                return Err(error);
            }
        }
        (self.emit)(out);
        Ok(())
    }

    pub fn start_turn(
        &mut self,
        turn_id: Option<&str>,
        message_id: Option<&str>,
        user_event: Option<Value>,
    ) -> Result<String, JournalError> {
        let id = turn_id
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        self.turns.insert(id.clone(), Turn::nouveau());
        self.active = Some(id.clone());
        if let Some(user) = user_event {
            let decorated = self.decorate(user, &id, message_id, None, "atelier", Some(true));
            if let Err(error) = self.dispatch(decorated) {
                self.turns.remove(&id);
                if self.active.as_deref() == Some(&id) { self.active = None; }
                return Err(error);
            }
        }
        self.reinscrire_l_attente(&id, message_id);
        Ok(id)
    }

    /// Un tour tourne, ou des messages attendent le leur.
    pub fn occupe(&self) -> bool {
        self.active.is_some() || self.en_attente.iter().any(EnAttente::attend_encore)
    }

    /// Met un message derrière le tour en cours et ceux qui attendent déjà. Il
    /// s'inscrit tout de suite dans le tour en cours : on le voit à sa place,
    /// et il survit à une fermeture. `None` quand rien n'occupe le fil : le
    /// message n'a personne à attendre, il ouvre son tour.
    pub fn attendre(&mut self, message_id: &str, user_event: Value) -> Result<Option<Place>, JournalError> {
        if !self.occupe() {
            return Ok(None);
        }
        if let Some(turn) = self.active.clone() {
            let decorated = self.decorate(user_event.clone(), &turn, Some(message_id), None, "atelier", Some(true));
            self.dispatch(decorated)?;
        }
        let place = Arc::new(());
        self.en_attente.push(EnAttente {
            message_id: message_id.to_string(),
            event: user_event,
            place: Arc::downgrade(&place),
        });
        Ok(Some(Place(place)))
    }

    /// Plus personne devant : à ce message d'être pris, ou d'ouvrir le tour
    /// suivant.
    pub fn est_le_premier(&self, message_id: &str) -> bool {
        self.en_attente
            .iter()
            .find(|message| message.attend_encore())
            .is_some_and(|message| message.message_id == message_id)
    }

    /// Les messages que le tour fini n'a pas pris suivent dans celui qui
    /// s'ouvre, dans l'ordre. Même identité de message : l'affichage déplace
    /// la bulle au lieu d'en ajouter une.
    fn reinscrire_l_attente(&mut self, turn_id: &str, ouvert_par: Option<&str>) {
        self.en_attente
            .retain(|message| message.attend_encore() && Some(message.message_id.as_str()) != ouvert_par);
        let suivants: Vec<(String, Value)> = self
            .en_attente
            .iter()
            .map(|message| (message.message_id.clone(), message.event.clone()))
            .collect();
        for (message_id, event) in suivants {
            let decorated = self.decorate(event, turn_id, Some(&message_id), None, "atelier", Some(true));
            // Un échec d'écriture s'affiche déjà ; la bulle garde sa place.
            if self.dispatch(decorated).is_err() {
                break;
            }
        }
    }

    /// Montre un événement du tour. Le début et la fin d'un outil s'écrivent
    /// dans l'historique ; ce qu'il rend entre les deux se voit seulement, et
    /// `tracer` en garde l'essentiel.
    pub fn emit(&mut self, turn_id: &str, mut event: Value, item_id: Option<&str>) -> Result<(), JournalError> {
        // An evicted completed turn cannot become live again from a late callback.
        let Some(tour) = self.turns.get(turn_id) else { return Ok(()) };
        let en_chemin = en_cours(&event);
        // Un événement éphémère dit qu'un tour est EN COURS : après le
        // terminal de ce tour, il ne décrit plus rien. Le laisser passer
        // rallumait l'indicateur de travail et le bouton Stop d'un tour fini
        // (réponse d'un hook asynchrone après le `result` de Claude, qui sort
        // en note de vie, Thierry 2026-09-25). Un outil en marche, pareil.
        if tour.terminal && (en_chemin || is_ephemeral(event["kind"].as_str().unwrap_or(""))) {
            return Ok(());
        }
        let annonce = tour.outils.iter().find(|outil| Some(outil.id.as_str()) == item_id);
        let deja_annonce = annonce.is_some();
        // Qui n'a pas vu l'outil commencer lit quand même son vrai chrono.
        if let Some(outil) = annonce.filter(|_| event["kind"] == "tool_update" && event["startedAt"].is_null()) {
            event["startedAt"] = outil.debut.clone();
        }
        // Une pensée finie dit de même depuis quand elle s'écrivait : sa ligne
        // montre combien de temps l'agent a réfléchi, aussi à la réouverture.
        if let Some(pensee) = tour.pensee.as_ref().filter(|_| event["kind"] == "thinking" && event["startedAt"].is_null()) {
            event["startedAt"] = pensee.debut.clone();
        }
        // The provider announces its native turn in the first `started` event.
        // Capture it before decorating that event so every following durable
        // item (especially image artifacts) carries the exact native turn
        // alongside the Atelier turn and item identities.
        if event.get("kind").and_then(Value::as_str) == Some("started") {
            if let Some(native) = event
                .get("nativeTurnId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|native| !native.is_empty())
            {
                self.set_native_turn_id(turn_id, native);
            }
        }
        let durable = (en_chemin && deja_annonce).then_some(false);
        self.montrer(event, turn_id, item_id, "provider", durable)
    }

    fn montrer(
        &mut self,
        event: Value,
        turn_id: &str,
        item_id: Option<&str>,
        origin: &str,
        durable: Option<bool>,
    ) -> Result<(), JournalError> {
        let decorated = self.decorate(event, turn_id, None, item_id, origin, durable);
        if let Some(tour) = self.turns.get_mut(turn_id) {
            tour.retenir(&decorated);
        }
        self.dispatch(decorated)
    }

    /// Écrit dans l'historique ce que les outils en cours ont montré depuis
    /// assez longtemps : un plantage n'emporte que la fin de leur sortie. Rend
    /// l'heure de la prochaine écriture, s'il en reste une à faire.
    pub fn tracer(&mut self, turn_id: &str, maintenant: Instant) -> Result<Option<Instant>, JournalError> {
        loop {
            let outils = self.turns.get(turn_id).map(|tour| tour.outils.iter()).into_iter().flatten();
            let Some(outil) = outils.filter(|outil| !outil.ecrit).min_by_key(|outil| outil.trace) else {
                return Ok(None);
            };
            if outil.trace > maintenant {
                return Ok(Some(outil.trace));
            }
            let (id, etat) = (outil.id.clone(), outil.etat.clone());
            self.montrer(etat, turn_id, Some(&id), "provider", Some(true))?;
        }
    }

    /// Redit ce qui s'écrit en ce moment et que l'historique n'a pas encore,
    /// pour qui vient d'ouvrir le fil ou de retrouver la connexion : la pensée
    /// et le texte en entier, le dernier état des outils, le compte de jetons,
    /// ce que l'agent dit attendre. Qui a déjà tout ne voit rien changer.
    pub fn redire(&mut self) {
        let Some(turn_id) = self.active.clone().filter(|_| !self.closed) else { return };
        let Some(tour) = self.turns.get(&turn_id) else { return };
        let mut dits: Vec<(Value, Option<String>)> = tour
            .directs()
            .into_iter()
            .map(|(kind, direct)| {
                let kind = if kind == "text" { "stream_set" } else { "thinking_set" };
                (json!({"kind":kind, "text":direct.texte, "ts":direct.debut}), direct.item.clone())
            })
            .collect();
        dits.extend(tour.usage.iter().map(|usage| (json!({"kind":"usage", "usage":usage}), None)));
        // Un état d'outil est complet : il garde son identité, on ne le relit pas.
        // L'attente vient en dernier : tout ce qui la suit l'efface à l'écran.
        let outils = tour.outils.iter().filter(|outil| !outil.ecrit).map(|outil| &outil.etat);
        let entiers: Vec<Value> = outils.chain(&tour.attente).cloned().collect();
        for (dit, item) in dits {
            let decorated = self.decorate(dit, &turn_id, None, item.as_deref(), "atelier", Some(false));
            (self.emit)(decorated);
        }
        for event in entiers {
            (self.emit)(event);
        }
    }

    pub fn emit_global(&mut self, event: Value, origin: &str) -> Result<(), JournalError> {
        let turn_id = self
            .active
            .clone()
            .unwrap_or_else(|| format!("thread:{}", self.thread_id));
        let decorated = self.decorate(event, &turn_id, None, None, origin, Some(true));
        self.dispatch(decorated)
    }

    /// Terminal done/error — exactly one per turn. Tout ce que l'écran montrait
    /// passe dans l'historique : le texte et la pensée restés en chemin, ce que
    /// les outils avaient rendu, et le dernier compte de jetons, que la fin
    /// porte. Un tour arrêté ou en échec emporte ses outils : aucun ne reste
    /// « en cours » derrière lui, quel que soit l'agent.
    pub fn terminal(&mut self, turn_id: &str, mut event: Value) -> Result<bool, JournalError> {
        let Some(t) = self.turns.get_mut(turn_id) else {
            return Ok(false);
        };
        if t.terminal {
            return Ok(false);
        }
        t.terminal = true;
        t.status = TurnStatus::Done;
        if self.active.as_deref() == Some(turn_id) {
            self.active = None;
        }
        if let Some(usage) = t.usage.take().filter(|_| !event["usage"].is_object()) {
            event["usage"] = usage;
        }
        let rate = event["kind"] == "error" || event["ok"] == false;
        let ecrits = t.directs().into_iter().filter(|(_, direct)| !direct.texte.trim().is_empty());
        let mut restes: Vec<(Value, Option<String>, &str)> = ecrits
            .map(|(kind, direct)| {
                let mut reste = json!({"kind":kind, "text":direct.texte});
                if kind == "thinking" {
                    reste["startedAt"] = direct.debut.clone();
                }
                (reste, direct.item.clone(), "provider")
            })
            .collect();
        (t.texte, t.pensee) = (None, None);
        for outil in std::mem::take(&mut t.outils) {
            if rate {
                restes.push((interrompu(outil.etat), Some(outil.id), "atelier"));
            } else if !outil.ecrit {
                restes.push((outil.etat, Some(outil.id), "provider"));
            }
        }
        for (reste, id, origin) in restes {
            let decorated = self.decorate(reste, turn_id, None, id.as_deref(), origin, Some(true));
            // Un échec d'écriture s'affiche déjà ; la fin du tour, elle, doit passer.
            if self.dispatch(decorated).is_err() {
                break;
            }
        }
        let decorated = self.decorate(event, turn_id, None, None, "provider", Some(true));
        self.dispatch(decorated)?;
        self.completed_turns.push_back(turn_id.to_owned());
        while self.completed_turns.len() > 128 {
            if let Some(id) = self.completed_turns.pop_front() { self.turns.remove(&id); }
        }
        Ok(true)
    }

    pub fn set_native_turn_id(&mut self, turn_id: &str, native: &str) {
        if let Some(t) = self.turns.get_mut(turn_id) {
            t.native_turn_id = Some(native.to_string());
        }
    }
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use atelier_store::HarnessJournal;
    use serde_json::json;
    use std::sync::{Arc, Mutex as StdMutex};
    use tempfile::tempdir;

    #[test]
    fn completed_turn_history_is_bounded_and_late_callbacks_stay_closed() {
        let dir = tempdir().unwrap();
        let captured = Arc::new(StdMutex::new(Vec::new()));
        let cap = captured.clone();
        let mut h = HarnessThread::new("t", "fake", Arc::new(move |ev| cap.lock().unwrap().push(ev)), HarnessJournal::new(dir.path()));
        for index in 0..160 {
            let id = h.start_turn(Some(&format!("turn-{index}")), None, None).unwrap();
            h.terminal(&id, json!({"kind":"done"})).unwrap();
        }
        assert_eq!(h.turns.len(), 128);
        let count = captured.lock().unwrap().len();
        h.emit("turn-0", json!({"kind":"delta","text":"late"}), None).unwrap();
        h.emit("turn-0", json!({"kind":"text","text":"late"}), None).unwrap();
        assert!(!h.terminal("turn-0", json!({"kind":"done"})).unwrap());
        assert_eq!(captured.lock().unwrap().len(), count);
    }

    #[test]
    fn sequence_and_journal() {
        let dir = tempdir().unwrap();
        let journal = HarnessJournal::new(dir.path());
        let captured = Arc::new(StdMutex::new(Vec::new()));
        let cap = Arc::clone(&captured);
        let emit: EmitFn = Arc::new(move |e| {
            cap.lock().unwrap().push(e);
        });
        let mut h = HarnessThread::new("t1", "fake", emit, journal.clone());
        let turn = h.start_turn(None, Some("m1"), Some(json!({"kind":"user","text":"hi"}))).unwrap();
        h.emit(&turn, json!({"kind":"text","text":"hello"}), None).unwrap();
        assert!(h.terminal(&turn, json!({"kind":"done"})).unwrap());
        assert!(!h.terminal(&turn, json!({"kind":"done"})).unwrap()); // duplicate rejected
        let events = captured.lock().unwrap();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0]["meta"]["sequence"], 1);
        assert_eq!(events[2]["meta"]["sequence"], 3);
        let mat = journal.materialize("t1");
        assert_eq!(mat.len(), 3);
    }

    #[test]
    fn image_artifact_keeps_turn_native_and_item_identity_after_replay() {
        let dir = tempdir().unwrap();
        let journal = HarnessJournal::new(dir.path());
        let captured = Arc::new(StdMutex::new(Vec::new()));
        let cap = Arc::clone(&captured);
        let emit: EmitFn = Arc::new(move |event| {
            cap.lock().unwrap().push(event);
        });
        let mut h = HarnessThread::new("chat-images", "codex", emit, journal.clone());
        let turn = h.start_turn(Some("atelier-turn"), None, Some(json!({
            "kind": "user",
            "text": "génère une carte",
        }))).unwrap();
        h.emit(
            &turn,
            json!({"kind": "started", "nativeTurnId": "codex-turn"}),
            None,
        ).unwrap();
        h.emit(
            &turn,
            json!({
                "kind": "tool_update",
                "id": "image-item",
                "name": "image_generation",
                "status": "completed",
                "input": {"paths": ["/tmp/map.png"]},
                "output": "/tmp/map.png",
            }),
            Some("image-item"),
        ).unwrap();

        let live = captured.lock().unwrap();
        let event = live.iter().find(|event| event["kind"] == "tool_update").unwrap();
        assert_eq!(event["meta"]["threadId"], "chat-images");
        assert_eq!(event["meta"]["turnId"], "atelier-turn");
        assert_eq!(event["meta"]["nativeTurnId"], "codex-turn");
        assert_eq!(event["meta"]["itemId"], "image-item");
        drop(live);

        let replay = journal.materialize("chat-images");
        let event = replay.iter().find(|event| event["kind"] == "tool_update").unwrap();
        assert_eq!(event["input"]["paths"][0], "/tmp/map.png");
        assert_eq!(event["meta"]["turnId"], "atelier-turn");
        assert_eq!(event["meta"]["nativeTurnId"], "codex-turn");
        assert_eq!(event["meta"]["itemId"], "image-item");
    }

    #[test]
    fn un_outil_reecrit_plus_tard_ne_dit_plus_ou_en_etait_la_session() {
        let dir = tempdir().unwrap();
        let vus = Arc::new(StdMutex::new(Vec::new()));
        let cap = Arc::clone(&vus);
        let emit: EmitFn = Arc::new(move |e: Value| {
            if e["meta"]["durable"] == true {
                cap.lock().unwrap().push(e);
            }
        });
        let mut h = HarnessThread::new("t1", "claude", emit, HarnessJournal::new(dir.path()));
        let outil = |sortie: &str, at: &str| {
            json!({"kind":"tool_update","id":"b","name":"Bash","status":"running","output":sortie,"session":{"at":at,"read":[]}})
        };
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        h.emit(&tour, outil("", "a1"), Some("b")).unwrap();
        h.emit(&tour, outil("12 %", "a2"), Some("b")).unwrap();
        h.tracer(&tour, Instant::now() + PREMIERE_TRACE * 2).unwrap();
        h.terminal(&tour, json!({"kind":"error","session":{"at":"a3","read":[]}})).unwrap();
        let marques: Vec<_> = vus.lock().unwrap().iter().map(|e| (e["kind"].clone(), e["session"]["at"].clone())).collect();
        assert_eq!(
            json!(marques),
            json!([["tool_update", "a1"], ["tool_update", null], ["tool_update", null], ["error", "a3"]])
        );
    }

    /// Stop pendant deux commandes : Codex ne dit pas toujours ce qu'elles sont
    /// devenues, et la rangée tournait pour toujours sous un tour fini.
    #[test]
    fn un_tour_arrete_ne_laisse_aucun_outil_en_cours() {
        let dir = tempdir().unwrap();
        let journal = HarnessJournal::new(dir.path());
        let vus = Arc::new(StdMutex::new(Vec::new()));
        let cap = Arc::clone(&vus);
        let emit: EmitFn = Arc::new(move |e| cap.lock().unwrap().push(e));
        let mut h = HarnessThread::new("t1", "codex", emit, journal.clone());
        let outil = |id: &str, statut: &str, sortie: &str| {
            json!({"kind":"tool_update","id":id,"name":"Bash","status":statut,"output":sortie})
        };
        let statuts = || -> Vec<(String, String)> {
            journal
                .materialize("t1")
                .iter()
                .filter(|e| e["kind"] == "tool_update")
                .map(|e| (e["id"].as_str().unwrap().into(), e["status"].as_str().unwrap().into()))
                .collect()
        };
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        h.emit(&tour, outil("finie", "inProgress", ""), Some("finie")).unwrap();
        h.emit(&tour, outil("longue", "inProgress", "12 %"), Some("longue")).unwrap();
        h.emit(&tour, outil("finie", "completed", "ok"), Some("finie")).unwrap();
        h.emit(&tour, outil("autre", "running", ""), Some("autre")).unwrap();
        h.terminal(&tour, json!({"kind":"error","message":"interrupted"})).unwrap();
        let attendus = |paires: &[(&str, &str)]| -> Vec<(String, String)> {
            paires.iter().map(|(id, statut)| (id.to_string(), statut.to_string())).collect()
        };
        assert_eq!(
            statuts(),
            attendus(&[("finie", "completed"), ("longue", "interrupted"), ("autre", "interrupted")])
        );
        let vus = vus.lock().unwrap().clone();
        let longue = vus.iter().rfind(|e| e["id"] == "longue").unwrap();
        assert_eq!(longue["output"], "12 %", "ce qu'elle avait déjà écrit reste lisible");
        assert_eq!(longue["meta"]["itemId"], "longue");
        assert_eq!(vus.last().unwrap()["kind"], "error", "la fin du tour vient en dernier");

        // Une réponse réussie peut laisser une commande en arrière-plan.
        let tour = h.start_turn(Some("b"), None, None).unwrap();
        h.emit(&tour, outil("fond", "running", ""), Some("fond")).unwrap();
        h.terminal(&tour, json!({"kind":"done","ok":true})).unwrap();
        assert_eq!(statuts().last().unwrap().1, "running");
    }

    /// Un fil d'essai : ce qui s'est montré, et ce que son journal a gardé.
    fn banc(agent: &str) -> (tempfile::TempDir, HarnessThread, HarnessJournal, Arc<StdMutex<Vec<Value>>>) {
        let dir = tempdir().unwrap();
        let journal = HarnessJournal::new(dir.path());
        let vus = Arc::new(StdMutex::new(Vec::new()));
        let cap = Arc::clone(&vus);
        let h = HarnessThread::new("t1", agent, Arc::new(move |e| cap.lock().unwrap().push(e)), journal.clone());
        (dir, h, journal, vus)
    }

    fn commande(statut: &str, sortie: &str) -> Value {
        json!({"kind":"tool_update","id":"c","name":"Bash","status":statut,"output":sortie})
    }

    fn sorties(events: &[Value]) -> Vec<(String, String)> {
        events
            .iter()
            .filter(|e| e["kind"] == "tool_update")
            .map(|e| (e["status"].as_str().unwrap().into(), e["output"].as_str().unwrap().into()))
            .collect()
    }

    fn lignes(journal: &HarnessJournal) -> Vec<Value> {
        journal.read_history("t1").replay_after(0, None, usize::MAX).map(|(events, _)| events).unwrap_or_default()
    }

    /// Chaque ligne d'une installation s'écrivait dans l'historique avec toute
    /// la sortie d'avant : des centaines de mégaoctets, et autant d'attentes du
    /// disque, pour une commande.
    #[test]
    fn ce_qu_une_commande_ecrit_en_chemin_se_voit_sans_remplir_l_historique() {
        let (_dir, mut h, journal, vus) = banc("codex");
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        h.emit(&tour, commande("inProgress", ""), Some("c")).unwrap();
        for ligne in 1..=50 {
            h.emit(&tour, commande("inProgress", &format!("ligne {ligne}")), Some("c")).unwrap();
        }
        h.emit(&tour, commande("completed", "ligne 51"), Some("c")).unwrap();
        assert_eq!(vus.lock().unwrap().len(), 52, "tout se voit en direct");
        let attendu = [("inProgress", ""), ("completed", "ligne 51")];
        assert_eq!(sorties(&lignes(&journal)), attendu.map(|(a, b)| (a.to_string(), b.to_string())));
        let vus = vus.lock().unwrap();
        assert_eq!(vus[0]["meta"]["durable"], true);
        assert_eq!(vus[1]["meta"]["durable"], false, "un état en chemin ne se dit pas enregistré");
        assert_eq!(vus[51]["meta"]["durable"], true);
    }

    /// Stop au milieu d'un entraînement : ce qu'il avait écrit est la seule
    /// trace de ses heures de calcul.
    #[test]
    fn la_sortie_d_une_commande_arretee_reste_dans_l_historique() {
        let (_dir, mut h, journal, _) = banc("codex");
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        for sortie in ["", "époque 1", "époque 2"] {
            h.emit(&tour, commande("inProgress", sortie), Some("c")).unwrap();
        }
        h.terminal(&tour, json!({"kind":"done","ok":false,"stopped":true})).unwrap();
        assert_eq!(sorties(&journal.materialize("t1")), [("interrupted".to_string(), "époque 2".to_string())]);
    }

    /// Une réponse peut finir en laissant une commande en arrière-plan : on
    /// relit ce qu'elle avait écrit.
    #[test]
    fn la_sortie_d_une_commande_laissee_en_arriere_plan_reste_dans_l_historique() {
        let (_dir, mut h, journal, vus) = banc("codex");
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        for sortie in ["", "écoute sur le port 8080"] {
            h.emit(&tour, commande("inProgress", sortie), Some("c")).unwrap();
        }
        h.terminal(&tour, json!({"kind":"done","ok":true})).unwrap();
        let attendu = [("inProgress".to_string(), "écoute sur le port 8080".to_string())];
        assert_eq!(sorties(&journal.materialize("t1")), attendu);
        // Rien ne dit plus qu'elle travaille : le tour est fini.
        let avant = vus.lock().unwrap().len();
        h.emit(&tour, commande("inProgress", "GET /"), Some("c")).unwrap();
        assert_eq!(vus.lock().unwrap().len(), avant, "un tour fini ne montre plus rien en chemin");
        h.emit(&tour, commande("completed", "GET /"), Some("c")).unwrap();
        assert_eq!(sorties(&journal.materialize("t1")), [("completed".to_string(), "GET /".to_string())]);
    }

    /// Une coupure de courant pendant un long calcul : l'historique a presque
    /// tout ce qu'il avait écrit, même s'il s'était tu depuis.
    #[test]
    fn ce_qu_une_commande_a_ecrit_passe_dans_l_historique_de_loin_en_loin() {
        let (_dir, mut h, journal, vus) = banc("codex");
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        let depart = Instant::now();
        let apres = |secondes| depart + Duration::from_secs(secondes);
        let gardee = || sorties(&journal.materialize("t1"))[0].1.clone();
        h.emit(&tour, commande("inProgress", ""), Some("c")).unwrap();
        assert_eq!(h.tracer(&tour, apres(60)).unwrap(), None, "rien de neuf, rien à écrire");
        h.emit(&tour, commande("inProgress", "époque 1"), Some("c")).unwrap();
        let heure = h.tracer(&tour, apres(1)).unwrap().expect("à écrire dans quelques secondes");
        assert!(heure > apres(4) && gardee().is_empty());
        assert_eq!(h.tracer(&tour, heure).unwrap(), None);
        assert_eq!(gardee(), "époque 1");
        assert_eq!(vus.lock().unwrap().last().unwrap()["meta"]["durable"], true);
        h.emit(&tour, commande("inProgress", "époque 2"), Some("c")).unwrap();
        let heure = h.tracer(&tour, apres(8)).unwrap().expect("le délai a doublé");
        assert!(heure > apres(9) && gardee() == "époque 1");
        h.tracer(&tour, heure).unwrap();
        assert_eq!(gardee(), "époque 2");
        h.emit(&tour, commande("completed", "époque 3"), Some("c")).unwrap();
        assert_eq!(h.tracer(&tour, apres(600)).unwrap(), None, "une commande finie n'a plus rien à écrire");
    }

    /// On rouvre l'app au milieu d'une réponse : le texte et la pensée qui
    /// s'écrivent, la sortie de la commande en cours et la jauge sont là tout
    /// de suite.
    #[test]
    fn ce_qui_s_ecrit_se_redit_a_qui_ouvre_le_fil() {
        let (_dir, mut h, journal, vus) = banc("codex");
        let redit = |h: &mut HarnessThread| -> Vec<Value> {
            let avant = vus.lock().unwrap().len();
            h.redire();
            vus.lock().unwrap()[avant..].to_vec()
        };
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        assert!(redit(&mut h).is_empty());
        for (kind, text) in [("thinking_delta", "Je "), ("thinking_delta", "cherche"), ("delta", "Voi"), ("delta", "ci")] {
            h.emit(&tour, json!({"kind":kind,"text":text}), Some("m")).unwrap();
        }
        h.emit(&tour, commande("inProgress", ""), Some("c")).unwrap();
        h.emit(&tour, commande("inProgress", "12 %"), Some("c")).unwrap();
        h.emit(&tour, json!({"kind":"usage","usage":{"context":7}}), None).unwrap();
        let vu = vus.lock().unwrap().clone();
        let ecrit = lignes(&journal).len();
        let dits = redit(&mut h);
        let resume: Vec<(&str, &str)> = dits
            .iter()
            .map(|e| (e["kind"].as_str().unwrap(), e["text"].as_str().or(e["output"].as_str()).unwrap_or("")))
            .collect();
        let attendu = [("thinking_set", "Je cherche"), ("stream_set", "Voici"), ("usage", ""), ("tool_update", "12 %")];
        assert_eq!(resume, attendu);
        assert_eq!(dits[0]["ts"], vu[0]["meta"]["ts"], "l'heure du premier morceau");
        assert_eq!(dits[1]["ts"], vu[2]["meta"]["ts"]);
        // Qui a manqué le début tient déjà le dernier morceau : le texte entier
        // doit lui arriver sous une autre identité, sinon il l'écarte.
        for (dit, dernier) in [(&dits[0], &vu[1]), (&dits[1], &vu[3])] {
            assert_ne!(dit["meta"]["eventId"], dernier["meta"]["eventId"]);
            assert!(dit["meta"]["sequence"].as_u64() > dernier["meta"]["sequence"].as_u64());
            assert_eq!(dit["meta"]["itemId"], "m");
            assert_eq!(dit["meta"]["durable"], false);
        }
        assert_eq!(dits[3], vu[5], "un état d'outil est complet : il garde son identité");
        assert_eq!(lignes(&journal).len(), ecrit, "redire n'écrit rien");

        h.emit(&tour, json!({"kind":"thinking","text":"Je cherche."}), Some("m")).unwrap();
        h.emit(&tour, json!({"kind":"text","text":"Voici."}), Some("m")).unwrap();
        h.emit(&tour, commande("completed", "100 %"), Some("c")).unwrap();
        let kinds = |dits: &[Value]| -> Vec<String> { dits.iter().map(|e| e["kind"].as_str().unwrap().into()).collect() };
        assert_eq!(kinds(&redit(&mut h)), ["usage"], "l'historique a le reste");
        h.emit(&tour, json!({"kind":"delta","text":"Et"}), Some("n")).unwrap();
        assert_eq!(redit(&mut h)[0]["text"], "Et", "un nouveau texte repart de rien");
        h.terminal(&tour, json!({"kind":"done","ok":true})).unwrap();
        assert!(redit(&mut h).is_empty(), "un tour fini ne redit rien");
    }

    /// Ce que l'agent dit attendre se redit aussi, tant que rien d'autre n'est
    /// venu : le modèle reste surchargé même si la fenêtre a été rouverte.
    #[test]
    fn l_attente_annoncee_se_redit_jusqu_a_la_suite() {
        let (_dir, mut h, _journal, vus) = banc("claude");
        let redit = |h: &mut HarnessThread| -> Vec<Value> {
            let avant = vus.lock().unwrap().len();
            h.redire();
            vus.lock().unwrap()[avant..].to_vec()
        };
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        let essai = json!({"kind":"heartbeat","note":"Modèle surchargé, nouvel essai 2/10 dans 5 s"});
        h.emit(&tour, essai.clone(), None).unwrap();
        // un compte de jetons ne dit rien de l'attente
        h.emit(&tour, json!({"kind":"heartbeat","tokens":12}), None).unwrap();
        h.emit(&tour, json!({"kind":"usage","usage":{"context":7}}), None).unwrap();
        let dits = redit(&mut h);
        assert_eq!(dits.last().unwrap()["note"], essai["note"], "{dits:?}");
        // La réponse reprend, ou l'agent dit que c'est fini : plus rien à redire.
        for suite in [json!({"kind":"heartbeat","note":""}), json!({"kind":"delta","text":"Voici"}), commande("inProgress", "")] {
            h.emit(&tour, essai.clone(), None).unwrap();
            h.emit(&tour, suite.clone(), Some("c")).unwrap();
            assert!(redit(&mut h).iter().all(|e| e["note"].is_null()), "{suite}");
        }
        // Le fichier en cours d'écriture attend de la même façon.
        h.emit(&tour, json!({"kind":"drafting","tool":"Write","path":"/p/a.py"}), None).unwrap();
        assert_eq!(redit(&mut h).last().unwrap()["path"], "/p/a.py");
    }

    /// Le flux casse au milieu d'une phrase et l'agent la récrit : le début
    /// abandonné ne revient ni à qui ouvre le fil, ni dans l'historique.
    #[test]
    fn une_reponse_recommencee_oublie_son_premier_debut() {
        let (_dir, mut h, journal, vus) = banc("codex");
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        for (kind, text) in [
            ("thinking_delta", "Je lis"), ("thinking_set", "Je"), ("thinking_delta", " relis"),
            ("delta", "Le gla"), ("stream_set", "Le"), ("delta", " glacier"),
        ] {
            h.emit(&tour, json!({"kind":kind,"text":text}), None).unwrap();
        }
        let avant = vus.lock().unwrap().len();
        h.redire();
        let textes = |events: &[Value]| events.iter().filter_map(|e| e["text"].as_str().map(str::to_string)).collect::<Vec<_>>();
        assert_eq!(textes(&vus.lock().unwrap()[avant..]), ["Je relis", "Le glacier"]);
        h.terminal(&tour, json!({"kind":"done","ok":false,"stopped":true})).unwrap();
        assert_eq!(textes(&journal.materialize("t1")), ["Je relis", "Le glacier"]);
        // Un morceau en retard ne rallume pas le tour fini.
        let fini = vus.lock().unwrap().len();
        for kind in ["stream_set", "thinking_set"] {
            h.emit(&tour, json!({"kind":kind,"text":"tard"}), None).unwrap();
        }
        assert_eq!(vus.lock().unwrap().len(), fini);

        // Repris par une commande : le début se retire sans suite.
        let tour = h.start_turn(Some("b"), None, None).unwrap();
        for (kind, text) in [("thinking_delta", "Je lis"), ("delta", "Le gla"), ("thinking_set", ""), ("stream_set", "")] {
            h.emit(&tour, json!({"kind":kind,"text":text}), None).unwrap();
        }
        let avant = vus.lock().unwrap().len();
        h.redire();
        assert_eq!(vus.lock().unwrap().len(), avant);
        h.terminal(&tour, json!({"kind":"error","message":"coupé"})).unwrap();
        assert_eq!(textes(&journal.materialize("t1")), ["Je relis", "Le glacier"]);
    }

    /// Le chrono d'une commande part de son début, même pour qui ouvre le fil
    /// en cours de route et ne reçoit que ses derniers états.
    #[test]
    fn chaque_etat_d_un_outil_dit_quand_il_a_commence() {
        let (_dir, mut h, journal, vus) = banc("codex");
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        for (statut, sortie) in [("inProgress", ""), ("inProgress", "12 %"), ("completed", "100 %")] {
            h.emit(&tour, commande(statut, sortie), Some("c")).unwrap();
        }
        h.emit(&tour, json!({"kind":"tool_update","id":"d","name":"Read","status":"completed"}), Some("d")).unwrap();
        let vus = vus.lock().unwrap();
        let debut = &vus[0]["meta"]["ts"];
        assert!(vus[0]["startedAt"].is_null(), "le premier état porte déjà son heure");
        assert_eq!((&vus[1]["startedAt"], &vus[2]["startedAt"]), (debut, debut));
        assert!(vus[3]["startedAt"].is_null(), "un outil annoncé fini n'a pas de début connu");
        assert_eq!(&journal.materialize("t1")[0]["startedAt"], debut);
    }

    /// « Réflexion · 5 s » se lit encore à la réouverture : la pensée finie
    /// garde l'heure de son premier mot, même coupée par la fin du tour.
    #[test]
    fn une_pensee_finie_dit_quand_elle_a_commence() {
        let (_dir, mut h, journal, vus) = banc("claude");
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        h.emit(&tour, json!({"kind":"thinking","text":"D'un seul bloc"}), None).unwrap();
        for (kind, text) in [("thinking_delta", "Je "), ("thinking_delta", "relis"), ("thinking", "Je relis"), ("thinking_delta", "Puis")] {
            h.emit(&tour, json!({"kind":kind,"text":text}), None).unwrap();
        }
        h.terminal(&tour, json!({"kind":"done"})).unwrap();
        let vus = vus.lock().unwrap();
        let ecrits = journal.materialize("t1");
        assert!(ecrits[0]["startedAt"].is_null(), "une pensée reçue d'un bloc n'a pas de durée connue");
        assert!(vus[1]["meta"]["ts"].is_number());
        assert_eq!(ecrits[1]["startedAt"], vus[1]["meta"]["ts"]);
        assert_eq!(ecrits[2]["startedAt"], vus[4]["meta"]["ts"]);
    }

    /// Stop au milieu d'une phrase : l'écran la gardait, et elle disparaissait
    /// à la réouverture.
    #[test]
    fn le_texte_d_une_reponse_arretee_reste_dans_l_historique() {
        let (_dir, mut h, journal, vus) = banc("claude");
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        for (kind, text) in [("thinking_delta", "Je cherche"), ("delta", "Le bilan "), ("delta", "de masse")] {
            h.emit(&tour, json!({"kind":kind,"text":text}), Some("m")).unwrap();
        }
        h.terminal(&tour, json!({"kind":"done","ok":false,"stopped":true})).unwrap();
        let lu = |events: &[Value]| -> Vec<(String, String)> {
            let texte = |e: &Value| (e["kind"].as_str().unwrap().to_string(), e["text"].as_str().unwrap_or("").to_string());
            events.iter().map(texte).collect()
        };
        let attendu = [("thinking", "Je cherche"), ("text", "Le bilan de masse"), ("done", "")]
            .map(|(a, b)| (a.to_string(), b.to_string()));
        assert_eq!(lu(&journal.materialize("t1")), attendu);
        assert_eq!(lu(&vus.lock().unwrap()[3..]), attendu, "l'écran le reçoit pareil");

        // Une réponse finie par son agent ne se répète pas.
        let tour = h.start_turn(Some("b"), None, None).unwrap();
        h.emit(&tour, json!({"kind":"delta","text":"Voi"}), None).unwrap();
        h.emit(&tour, json!({"kind":"text","text":"Voici."}), None).unwrap();
        h.terminal(&tour, json!({"kind":"done","ok":true})).unwrap();
        assert_eq!(lu(&journal.materialize("t1")[3..]), [("text".into(), "Voici.".into()), ("done".into(), String::new())]);
    }

    /// Le compte de jetons change à chaque pas : l'historique n'en garde que le
    /// dernier, porté par la fin du tour.
    #[test]
    fn la_fin_porte_le_dernier_compte_de_jetons() {
        let (_dir, mut h, journal, vus) = banc("codex");
        let tour = h.start_turn(Some("a"), None, None).unwrap();
        for contexte in [1_000, 2_000] {
            h.emit(&tour, json!({"kind":"usage","usage":{"context":contexte,"window":200_000}}), None).unwrap();
        }
        h.terminal(&tour, json!({"kind":"done","ok":true})).unwrap();
        assert_eq!(vus.lock().unwrap().len(), 3);
        let gardes = journal.materialize("t1");
        assert_eq!(gardes.len(), 1, "{gardes:?}");
        assert_eq!(gardes[0]["usage"], json!({"context":2_000,"window":200_000}));

        let tour = h.start_turn(Some("b"), None, None).unwrap();
        h.emit(&tour, json!({"kind":"usage","usage":{"context":1}}), None).unwrap();
        h.terminal(&tour, json!({"kind":"done","ok":true,"usage":{"context":3}})).unwrap();
        assert_eq!(journal.materialize("t1")[1]["usage"], json!({"context":3}), "le compte de l'agent gagne");
    }

    /// Un sous-agent de Claude s'arrête avec le processus qui le porte ; celui
    /// de Codex a son propre fil, et peut continuer.
    #[test]
    fn un_tour_arrete_arrete_les_sous_agents_de_claude_seulement() {
        let etats = |source: &str| {
            json!({"kind":"tool_update","id":"s","name":"agent:activity","status":"inProgress","source":source,
                "agentActivity":{"agentsStates":{"a":{"status":"running","message":"Lit"},"b":{"status":"completed"}}}})
        };
        for (source, attendu) in [("claude", "interrupted"), ("codex", "running")] {
            let dir = tempdir().unwrap();
            let journal = HarnessJournal::new(dir.path());
            let mut h = HarnessThread::new("t1", source, Arc::new(|_| {}), journal.clone());
            let tour = h.start_turn(Some("a"), None, None).unwrap();
            h.emit(&tour, etats(source), Some("s")).unwrap();
            h.terminal(&tour, json!({"kind":"done","ok":false,"stopped":true})).unwrap();
            let rangee = journal.materialize("t1").into_iter().find(|e| e["id"] == "s").unwrap();
            assert_eq!(rangee["status"], "interrupted");
            assert_eq!(
                rangee["agentActivity"]["agentsStates"],
                json!({"a":{"status":attendu,"message":"Lit"},"b":{"status":"completed"}}),
                "{source}"
            );
        }
    }

    #[test]
    fn ephemeral_not_journaled() {
        let dir = tempdir().unwrap();
        let journal = HarnessJournal::new(dir.path());
        let captured = Arc::new(StdMutex::new(Vec::new()));
        let cap = Arc::clone(&captured);
        let emit: EmitFn = Arc::new(move |e| {
            cap.lock().unwrap().push(e);
        });
        let mut h = HarnessThread::new("t1", "fake", emit, journal.clone());
        let turn = h.start_turn(None, None, None).unwrap();
        h.emit(&turn, json!({"kind":"delta","text":"x"}), None).unwrap();
        h.terminal(&turn, json!({"kind":"done"})).unwrap();
        let ui = captured.lock().unwrap();
        assert!(ui.iter().any(|e| e["kind"] == "delta"));
        let mat = journal.materialize("t1");
        assert!(!mat.iter().any(|e| e["kind"] == "delta"));
        assert!(mat.iter().any(|e| e["kind"] == "done"));
    }

    /// thinking_progress (compteur de thinking_delta caviardés par le CLI
    /// ≥2.1.8) doit suivre exactement le même chemin que delta : diffusé à
    /// l'UI, jamais journalisé.
    #[test]
    fn thinking_progress_not_journaled() {
        let dir = tempdir().unwrap();
        let journal = HarnessJournal::new(dir.path());
        let captured = Arc::new(StdMutex::new(Vec::new()));
        let cap = Arc::clone(&captured);
        let emit: EmitFn = Arc::new(move |e| {
            cap.lock().unwrap().push(e);
        });
        let mut h = HarnessThread::new("t1", "fake", emit, journal.clone());
        let turn = h.start_turn(None, None, None).unwrap();
        h.emit(&turn, json!({"kind":"thinking_progress","count":1}), None).unwrap();
        h.terminal(&turn, json!({"kind":"done"})).unwrap();
        let ui = captured.lock().unwrap();
        assert!(ui.iter().any(|e| e["kind"] == "thinking_progress"));
        let mat = journal.materialize("t1");
        assert!(!mat.iter().any(|e| e["kind"] == "thinking_progress"));
        assert!(mat.iter().any(|e| e["kind"] == "done"));
    }

    /// Régression (Thierry 2026-09-25) : un hook asynchrone répond APRÈS le
    /// `result` de Claude, et sa note de vie rallumait le spinner et le
    /// bouton Stop d'un tour déjà fini. Après le terminal, plus aucun
    /// éphémère du tour ne sort ; le durable (avis tardif) passe toujours.
    #[test]
    fn un_ephemere_apres_le_terminal_ne_rallume_pas_le_tour() {
        let dir = tempdir().unwrap();
        let journal = HarnessJournal::new(dir.path());
        let captured = Arc::new(StdMutex::new(Vec::new()));
        let cap = Arc::clone(&captured);
        let emit: EmitFn = Arc::new(move |e| {
            cap.lock().unwrap().push(e);
        });
        let mut h = HarnessThread::new("t1", "fake", emit, journal.clone());
        let turn = h.start_turn(None, None, None).unwrap();
        h.emit(&turn, json!({"kind":"heartbeat","note":"hook Stop"}), None).unwrap();
        h.terminal(&turn, json!({"kind":"done"})).unwrap();
        for kind in ["heartbeat", "thinking_progress", "drafting", "started", "delta"] {
            h.emit(&turn, json!({"kind": kind, "note": ""}), None).unwrap();
        }
        h.emit(&turn, json!({"kind":"tool","name":"__notice","detail":"tardif"}), None).unwrap();
        let ui = captured.lock().unwrap();
        let apres: Vec<&str> = ui
            .iter()
            .skip_while(|e| e["kind"] != "done")
            .skip(1)
            .filter_map(|e| e["kind"].as_str())
            .collect();
        assert_eq!(apres, ["tool"], "{ui:?}");
        assert!(ui.iter().any(|e| e["kind"] == "heartbeat"), "la note d'avant le terminal passe");
    }

    fn textes(journal: &HarnessJournal, fil: &str) -> Vec<(String, String)> {
        journal
            .materialize(fil)
            .into_iter()
            .map(|e| (e["text"].as_str().unwrap_or("").into(), e["meta"]["turnId"].as_str().unwrap_or("").into()))
            .collect()
    }

    /// Deux messages envoyés pendant une réponse qui ne les prend pas : le
    /// premier ouvre le tour suivant, le second suit, chacun une seule fois et
    /// dans l'ordre d'envoi.
    #[test]
    fn les_messages_en_attente_suivent_dans_le_tour_suivant_sans_doublon() {
        let dir = tempdir().unwrap();
        let journal = HarnessJournal::new(dir.path());
        let mut h = HarnessThread::new("t", "claude", Arc::new(|_| {}), journal.clone());
        let user = |texte: &str| json!({"kind":"user","text":texte});
        assert!(!h.occupe());
        assert!(h.attendre("m0", user("a")).unwrap().is_none(), "rien à attendre : le message ouvre son tour");
        h.start_turn(Some("t1"), Some("m1"), Some(user("a"))).unwrap();
        let deuxieme = h.attendre("m2", user("b")).unwrap().expect("un tour tourne");
        let troisieme = h.attendre("m3", user("c")).unwrap().expect("un tour tourne");
        assert_eq!(
            textes(&journal, "t"),
            ["a", "b", "c"].map(|texte| (texte.to_string(), "t1".to_string())),
            "chaque message se voit dès l'envoi"
        );
        assert!(h.est_le_premier("m2") && !h.est_le_premier("m3"));

        h.terminal("t1", json!({"kind":"done"})).unwrap();
        assert!(h.active_turn_id().is_none());
        assert!(h.occupe(), "un message arrivé maintenant passe après les deux autres");
        h.start_turn(Some("t2"), Some("m2"), Some(user("b"))).unwrap();
        drop(deuxieme);
        assert!(h.est_le_premier("m3"));
        let attendu = [("a", "t1"), ("", "t1"), ("b", "t2"), ("c", "t2")];
        assert_eq!(textes(&journal, "t"), attendu.map(|(a, b)| (a.to_string(), b.to_string())));

        drop(troisieme);
        h.terminal("t2", json!({"kind":"done"})).unwrap();
        assert!(!h.occupe(), "un message pris ou abandonné libère le fil");
        h.start_turn(Some("t3"), Some("m4"), Some(user("d"))).unwrap();
        assert_eq!(textes(&journal, "t").len(), 6, "rien ne se réinscrit une fois la place lâchée");
    }

    #[test]
    fn append_failure_is_visible_and_never_claimed_durable() {
        let dir = tempdir().unwrap();
        let blocked = dir.path().join("not-a-directory");
        std::fs::write(&blocked, b"blocked").unwrap();
        let journal = HarnessJournal::new(&blocked);
        let captured = Arc::new(StdMutex::new(Vec::new()));
        let sink = captured.clone();
        let mut harness = HarnessThread::new(
            "t1",
            "fake",
            Arc::new(move |event| sink.lock().unwrap().push(event)),
            journal,
        );
        assert!(harness
            .start_turn(None, None, Some(json!({"kind":"user","text":"must persist"})))
            .is_err());
        let events = captured.lock().unwrap();
        assert!(events.iter().any(|event| event["storageFault"]["code"] == "journal_append_failed"));
        assert!(events.iter().all(|event| event["meta"]["durable"] == false));
        assert!(harness.active_turn_id().is_none());
    }
}
