//! Une réponse d'Atelier, côté Codex. Un objectif actif fait repartir Codex de
//! lui-même dès qu'il finit : ces tours natifs qui s'enchaînent ne font qu'une
//! réponse, avec un seul Stop.

use crate::codex_parse::{map_turn_notification, TurnMapState};
use crate::codex_rpc::ThreadConnection;
use crate::codex_session::Lectures;
use crate::failure_text::no_reply;
use crate::codex_supervision::{
    legacy_completion_turn, notification_turn_id, reconcile_native_turn, recover_legacy_completion, CompletionHint,
};
use crate::traits::SendRequest;
use crate::turn_idle::TurnActivity;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tokio::sync::watch;
use tokio::time::Instant;

/// Codex enchaîne en vingt millisecondes. Passé ce délai, l'objectif a beau
/// être actif, rien ne repart.
pub const SUITE: Duration = Duration::from_millis(1500);
/// Le temps qu'une suite déjà décidée se montre, quand l'objectif vient d'être
/// mis en pause.
const DEJA_DECIDEE: Duration = Duration::from_millis(150);
/// Attente de `turn/completed` quand seule l'ancienne annonce de fin est venue.
const ANCIENNE_FIN: Duration = Duration::from_millis(750);
const ANNULE: &str = "annulation demandée";
/// Codex refuse un objectif plus long.
const OBJECTIF_MAX: usize = 4000;
const RENVOI: &str = "…\n\nL'objectif entier est dans ce que l'utilisateur a écrit : relis son message.";

pub fn verrou<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Où viser un message en route ou un Stop, par conversation d'Atelier.
#[derive(Clone)]
pub struct ActiveTurn {
    pub codex_id: String,
    pub turn_id: Option<String>,
    /// Un message attend la fin de cette réponse.
    pub makes_way: bool,
    /// Mode où Codex l'a commencée : il n'en change pas en route.
    pub mode: Option<String>,
    pub lectures: Arc<Mutex<Lectures>>,
    pub on_event: Arc<dyn Fn(Value) + Send + Sync>,
}
pub type ActiveTurns = Arc<Mutex<HashMap<String, ActiveTurn>>>;

/// L'objectif de chaque session, tel que Codex l'a dit en dernier.
#[derive(Clone, Default)]
pub struct Goals(Arc<Mutex<HashMap<String, Value>>>);

impl Goals {
    /// Rend celui qu'il remplace.
    pub fn note(&self, session: &str, goal: &Value) -> Value {
        let mut goals = verrou(&self.0);
        let avant = if goal.is_null() { goals.remove(session) } else { goals.insert(session.to_string(), goal.clone()) };
        avant.unwrap_or_default()
    }

    /// L'utilisateur fixe un objectif. Il compte avant que Codex le confirme : ni
    /// la fin du tour en cours ni un Stop ne doivent le devancer.
    pub fn announce(&self, session: &str, objectif: &str) -> NewGoal {
        let mut objectif = objectif.to_string();
        if objectif.chars().count() > OBJECTIF_MAX {
            objectif = objectif.chars().take(OBJECTIF_MAX - RENVOI.chars().count()).chain(RENVOI.chars()).collect();
        }
        let params = json!({"threadId": session, "objective": objectif, "status": "active", "origin": "user"});
        NewGoal { avant: self.note(session, &params), session: session.to_string(), params }
    }

    /// Codex n'en veut pas : l'ancien objectif reprend sa place, et la réponse
    /// en cours dit pourquoi.
    pub fn refused(&self, goal: NewGoal, refus: &str) -> Value {
        self.note(&goal.session, &goal.avant);
        json!({"kind":"tool", "name":"__notice", "tone":"warning", "status":"completed",
            "detail": format!("Codex n'a pas gardé l'objectif : {refus}")})
    }

    fn status(&self, session: &str) -> String {
        verrou(&self.0).get(session).and_then(|goal| goal["status"].as_str()).unwrap_or("").to_string()
    }

    /// Ce que Codex poursuit de lui-même.
    pub fn objective(&self, session: &str) -> Value {
        let objectif = verrou(&self.0).get(session).filter(|goal| goal["status"] == "active").map(|goal| goal["objective"].clone());
        objectif.unwrap_or_default()
    }

    /// Codex repartira de lui-même à la fin de son tour.
    pub fn is_active(&self, session: &str) -> bool {
        self.status(session) == "active"
    }

    /// Actif, ou mis en pause : une suite a pu être décidée juste avant.
    fn is_alive(&self, session: &str) -> bool {
        matches!(self.status(session).as_str(), "active" | "paused")
    }
}

/// Objectif en route vers Codex, et celui qu'il remplace.
pub struct NewGoal {
    session: String,
    avant: Value,
    pub params: Value,
}

/// Demande à Codex de ne plus poursuivre l'objectif, sans le perdre.
pub fn pause_goal(session: &str) -> Value {
    json!({"threadId": session, "status": "paused"})
}

type Fin = (bool, Option<String>);

#[derive(Default)]
struct Etat {
    map: TurnMapState,
    /// Codex a pris le message. Avant, une fin est celle d'un tour plus ancien,
    /// qu'un Stop n'avait pas pu confirmer.
    pris: bool,
    /// Un tour natif travaille, ou vient d'être demandé.
    tourne: bool,
    /// Fin d'un tour natif, gardée le temps de savoir si Codex enchaîne.
    retenue: Option<Value>,
    echeance: Option<Instant>,
    /// Plus rien ne s'écrit : la fin est là, ou un Stop a repris la réponse.
    clos: bool,
    /// Un Stop suit encore Codex, sans rien montrer.
    arret: bool,
    /// La connexion est morte.
    perdu: bool,
    /// Fin dite à l'interface.
    fin: Option<Fin>,
}

impl Etat {
    /// Le tour natif à arrêter. Une fin gardée est celle d'un autre.
    fn en_cours(&self) -> Option<String> {
        self.map.native_turn_id.clone().filter(|_| self.retenue.is_none())
    }
}

pub struct Turn {
    pub codex_id: String,
    pub on_event: Arc<dyn Fn(Value) + Send + Sync>,
    pub activity: TurnActivity,
    thread_id: String,
    /// Un tour de plan ne fait pas avancer l'objectif.
    plan: bool,
    /// Celui que porte le message.
    objectif: Option<String>,
    is_cancelled: Arc<dyn Fn() -> bool + Send + Sync>,
    active: ActiveTurns,
    goals: Goals,
    suite: Duration,
    lectures: Arc<Mutex<Lectures>>,
    etat: Mutex<Etat>,
    /// Un seul écrit à la fois : rien ne suit la fin.
    parole: Mutex<()>,
    /// Le tour natif, ou la réponse, a commencé ou fini.
    signal: watch::Sender<()>,
    indice: watch::Sender<CompletionHint>,
}

impl Turn {
    pub fn new(req: &SendRequest, codex_id: &str, plan: bool, active: ActiveTurns, goals: Goals, suite: Duration) -> Self {
        let mut lectures = Lectures::default();
        req.message_id.iter().for_each(|id| lectures.donne(id));
        let lectures = Arc::new(Mutex::new(lectures));
        verrou(&active).insert(req.thread_id.clone(), ActiveTurn {
            codex_id: codex_id.to_string(),
            turn_id: None,
            makes_way: false,
            mode: req.permission_mode.clone(),
            lectures: Arc::clone(&lectures),
            on_event: Arc::clone(&req.on_event),
        });
        Self {
            codex_id: codex_id.to_string(),
            on_event: Arc::clone(&req.on_event),
            activity: TurnActivity::new(),
            thread_id: req.thread_id.clone(),
            plan,
            objectif: req.goal.clone(),
            is_cancelled: Arc::clone(&req.is_cancelled),
            active, goals, suite, lectures,
            etat: Mutex::default(),
            parole: Mutex::default(),
            signal: watch::channel(()).0,
            indice: watch::channel(None).0,
        }
    }

    fn etat(&self) -> MutexGuard<'_, Etat> {
        verrou(&self.etat)
    }

    /// Le tour natif suivi.
    pub fn native_id(&self) -> Option<String> {
        self.etat().map.native_turn_id.clone()
    }

    pub fn already_said(&self, item: &Value) -> bool {
        self.etat().map.already_said(item)
    }

    pub fn hints(&self) -> watch::Receiver<CompletionHint> {
        self.indice.subscribe()
    }

    /// Le tour natif qu'un message en route peut viser. Entre deux, aucun.
    fn viser(&self, natif: Option<&str>) {
        if let Some(tour) = verrou(&self.active).get_mut(&self.thread_id) {
            tour.turn_id = natif.map(str::to_string);
        }
    }

    /// Une notification de Codex. Faux si elle n'est pas à cette réponse : un
    /// tour natif né après sa fin en est une autre.
    pub fn receive(&self, method: &str, params: &Value) -> bool {
        let perdu = params["__transportFailure"] == true;
        if method == "codex/event/task_complete" && !perdu {
            self.noter_ancienne_fin(params);
            return true;
        }
        if matches!(method, "item/started" | "item/completed") {
            verrou(&self.lectures).lit(&params["item"]);
        }
        let natif = notification_turn_id(params);
        let _parole = verrou(&self.parole);
        let mut etat = self.etat();
        let suivi = etat.map.native_turn_id.clone();
        let debut = method == "turn/started";
        let autre = natif.is_some() && suivi.is_some() && natif != suivi.as_deref();
        if etat.clos && !etat.arret && !perdu && (debut || autre) {
            return false;
        }
        if autre && !debut {
            return true;
        }
        let mut events = map_turn_notification(method, params, &mut etat.map);
        let mut fin = None;
        if debut {
            etat.tourne = true;
            etat.retenue = None;
            etat.echeance = None;
            self.viser(natif);
        } else if method == "turn/completed" {
            let dite = events.pop();
            if perdu {
                etat.perdu = true;
                etat.pris = true;
            }
            if etat.arret {
                // Un tour qu'on n'a pas vu commencer n'est pas celui qu'on arrête.
                etat.tourne &= !perdu && suivi.is_none();
            } else if !etat.clos {
                if suivi.is_none() {
                    etat.map.native_turn_id = natif.map(str::to_string);
                }
                fin = dite.and_then(|dite| self.juger(&mut etat, dite));
            }
        }
        let muet = etat.clos && fin.is_none();
        drop(etat);
        if !muet {
            self.activity.bump();
            for event in events {
                (self.on_event)(event);
            }
        }
        if let Some(fin) = fin {
            self.finir(fin);
        }
        if debut || method == "turn/completed" {
            self.indice.send_replace(None);
            self.signal.send_replace(());
        }
        true
    }

    /// Un message attend la suite.
    fn laisse_la_place(&self) -> bool {
        verrou(&self.active).get(&self.thread_id).is_some_and(|tour| tour.makes_way)
    }

    /// La fin d'un tour natif est celle de la réponse, sauf si Codex enchaîne.
    fn juger(&self, etat: &mut Etat, fin: Value) -> Option<Value> {
        if !etat.pris {
            etat.retenue = Some(fin);
            return None;
        }
        etat.tourne = false;
        // Le Stop finit la réponse lui-même, une fois arrêté ce qu'elle a lancé.
        if (self.is_cancelled)() {
            self.viser(None);
            return None;
        }
        if fin["ok"] == true && !self.plan && self.goals.is_active(&self.codex_id) && !self.laisse_la_place() {
            etat.retenue = Some(fin);
            etat.echeance = Some(Instant::now() + self.suite);
            self.viser(None);
            return None;
        }
        etat.clos = true;
        Some(fin)
    }

    /// Dit la fin, puis laisse partir `send` : jamais l'inverse.
    fn finir(&self, mut event: Value) {
        verrou(&self.lectures).marque(&mut event);
        let ok = event["ok"] == true;
        let raison = (!ok).then(|| event["result"].as_str().unwrap_or("échec").to_string());
        (self.on_event)(event);
        self.etat().fin = Some((ok, raison));
        self.signal.send_replace(());
    }

    /// L'ancienne annonce de fin ne porte pas toujours ses derniers messages :
    /// elle ne vaut que si `turn/completed` ne vient pas. Une redite ne
    /// repousse pas l'échéance.
    fn noter_ancienne_fin(&self, params: &Value) {
        let natif = self.native_id();
        let Some(id) = legacy_completion_turn(params, &self.codex_id, natif.as_deref()) else { return };
        if self.indice.borrow().is_none() && self.etat().tourne {
            let texte = params.pointer("/msg/last_agent_message").and_then(Value::as_str).map(str::to_string);
            self.indice.send_replace(Some((id.to_string(), Instant::now() + ANCIENNE_FIN, texte)));
        }
    }

    /// Codex a répondu à `turn/start`. S'il travaillait déjà, il a joint le
    /// message à son tour en cours : c'est celui-là qu'on suit.
    fn prendre(&self, natif: Option<&str>) {
        let _parole = verrou(&self.parole);
        let fin = {
            let mut etat = self.etat();
            etat.pris = true;
            if let Some(natif) = natif.filter(|natif| etat.map.native_turn_id.as_deref() != Some(natif)) {
                etat.map.native_turn_id = Some(natif.to_string());
                etat.retenue = None;
                self.viser(Some(natif));
            }
            etat.retenue.take().and_then(|fin| self.juger(&mut etat, fin))
        };
        if let Some(fin) = fin {
            self.finir(fin);
        }
    }

    /// Codex n'a pas enchaîné : la fin gardée était la bonne.
    fn conclure(&self) {
        let _parole = verrou(&self.parole);
        let fin = {
            let mut etat = self.etat();
            etat.echeance = None;
            let fin = etat.retenue.take();
            etat.clos |= fin.is_some();
            fin
        };
        if let Some(fin) = fin {
            self.finir(fin);
        }
    }

    async fn attendre(&self, pret: impl Fn(&Etat) -> bool) {
        let mut signal = self.signal.subscribe();
        while !pret(&self.etat()) {
            if signal.changed().await.is_err() {
                return;
            }
        }
    }

    async fn annulation(&self) {
        while !(self.is_cancelled)() {
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
    }

    /// Mène la réponse jusqu'à sa fin. `depart` ouvre le tour natif ; sans lui,
    /// Codex travaille déjà.
    pub async fn run(
        self: &Arc<Self>,
        connection: &ThreadConnection,
        depart: Option<Value>,
        silence: Duration,
        delai: Duration,
    ) -> Fin {
        {
            let mut etat = self.etat();
            etat.pris = depart.is_none();
            etat.tourne = true;
        }
        let tour = Arc::clone(self);
        connection.set_handler(Arc::new(move |method, params| tour.receive(method, params)));
        let suivi = match depart {
            Some(depart) => self.ouvrir(connection, depart).await,
            // Morte avant qu'on la suive, elle n'a plus rien à dire.
            None if connection.is_closed() => Err(connection.why_closed()),
            None => Ok(()),
        };
        let raison = match suivi {
            Ok(()) => match self.suivre(connection, silence).await {
                Ok(fin) => return fin,
                Err(raison) => raison,
            },
            Err(raison) => raison,
        };
        if !self.reprendre() {
            self.attendre(|etat| etat.fin.is_some()).await;
            return self.etat().fin.clone().unwrap_or((false, Some(raison)));
        }
        let travaille = (self.is_cancelled)() || (self.etat().tourne && !connection.is_closed());
        if travaille && !self.arreter(connection, delai).await {
            (self.on_event)(crate::acp_session::arret_non_confirme("Codex"));
        }
        let avis = self.etat().map.unsaid_error(&raison);
        avis.into_iter().for_each(|avis| (self.on_event)(avis));
        let mut fin = json!({"kind":"error","message":raison});
        verrou(&self.lectures).marque(&mut fin);
        (self.on_event)(fin);
        (false, Some(raison))
    }

    async fn ouvrir(&self, connection: &ThreadConnection, depart: Value) -> Result<(), String> {
        let reponse = tokio::select! {
            biased;
            reponse = connection.ask("turn/start", depart) => reponse,
            _ = self.annulation() => return Err(ANNULE.into()),
        };
        match reponse {
            Some(Ok(reponse)) => {
                // Plus tôt, la poursuite partirait avec les droits de la réponse
                // d'avant.
                let objectif = self.objectif.as_deref().map(|objectif| self.goals.announce(&self.codex_id, objectif));
                self.prendre(reponse.pointer("/turn/id").and_then(Value::as_str));
                match objectif {
                    Some(objectif) => self.fixer(connection, objectif).await,
                    None => Ok(()),
                }
            }
            // Refusé, rien n'a commencé : il n'y a rien à arrêter.
            Some(Err(refus)) => {
                let mut etat = self.etat();
                etat.tourne = etat.map.native_turn_id.is_some() && etat.retenue.is_none();
                Err(refus)
            }
            None => Err(no_reply("Codex", "turn/start")),
        }
    }

    async fn fixer(&self, connection: &ThreadConnection, objectif: NewGoal) -> Result<(), String> {
        let reponse = tokio::select! {
            biased;
            reponse = connection.request("thread/goal/set", objectif.params.clone()) => reponse,
            _ = self.annulation() => return Err(ANNULE.into()),
        };
        if let Err(refus) = reponse {
            (self.on_event)(self.goals.refused(objectif, &refus));
            if !self.goals.is_active(&self.codex_id) {
                self.conclure();
            }
        }
        Ok(())
    }

    /// Suit Codex d'un tour natif au suivant, jusqu'à la fin de la réponse.
    async fn suivre(&self, connection: &ThreadConnection, silence: Duration) -> Result<Fin, String> {
        loop {
            let (echeance, tourne) = {
                let etat = self.etat();
                if let Some(fin) = &etat.fin {
                    return Ok(fin.clone());
                }
                (etat.echeance, etat.tourne)
            };
            let sans_suite = async {
                match echeance {
                    Some(echeance) => tokio::time::sleep_until(echeance).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                biased;
                _ = self.attendre(|etat| etat.fin.is_some() || (etat.echeance, etat.tourne) != (echeance, tourne)) => {}
                _ = self.annulation() => return Err(ANNULE.into()),
                _ = recover_legacy_completion(self, connection) => {}
                _ = reconcile_native_turn(self, connection, silence), if echeance.is_none() => {}
                _ = sans_suite => self.conclure(),
            }
        }
    }

    /// Un Stop ou un départ manqué reprend la réponse : Codex n'y écrit plus.
    /// Faux si elle finissait déjà.
    fn reprendre(&self) -> bool {
        let _parole = verrou(&self.parole);
        let mut etat = self.etat();
        let a_temps = !etat.clos;
        etat.arret |= a_temps;
        etat.clos = true;
        a_temps
    }

    /// Arrête Codex pour de bon : un objectif en cours se met en pause, sinon il
    /// repartirait au tour suivant. Vrai si plus rien ne travaille.
    async fn arreter(&self, connection: &ThreadConnection, delai: Duration) -> bool {
        if connection.is_closed() {
            return false;
        }
        let arret = async {
            let objectif = self.goals.is_alive(&self.codex_id);
            let pause = async {
                if self.goals.is_active(&self.codex_id)
                    && connection.request("thread/goal/set", pause_goal(&self.codex_id)).await.is_err()
                {
                    self.goals.note(&self.codex_id, &Value::Null);
                }
            };
            tokio::join!(pause, self.interrompre(connection));
            while objectif && tokio::time::timeout(DEJA_DECIDEE, self.attendre(|etat| etat.tourne)).await.is_ok() {
                self.interrompre(connection).await;
            }
        };
        let _ = tokio::time::timeout(delai, arret).await;
        let _ = tokio::time::timeout(delai, connection.stop_work()).await;
        let etat = self.etat();
        !etat.tourne && !etat.perdu
    }

    /// Interrompt ce que Codex fait. L'accusé de réception ne prouve rien : seule
    /// la fin du tour natif le fait.
    async fn interrompre(&self, connection: &ThreadConnection) {
        loop {
            let (tourne, natif) = {
                let etat = self.etat();
                (etat.tourne, etat.en_cours())
            };
            if !tourne {
                return;
            }
            let demande = async {
                let _ = connection.interrupt_turn(natif.clone()).await;
                std::future::pending::<()>().await
            };
            tokio::select! {
                biased;
                _ = self.attendre(|etat| !etat.tourne || etat.en_cours() != natif) => {}
                _ = demande => {}
            }
        }
    }

    /// Plus rien ne s'écrit dans cette réponse. Rend le tour natif qu'elle suivait.
    pub fn close(&self) -> Option<String> {
        {
            let _parole = verrou(&self.parole);
            let mut etat = self.etat();
            etat.clos = true;
            etat.arret = false;
        }
        verrou(&self.active).remove(&self.thread_id).and_then(|tour| tour.turn_id)
    }
}
