//! Cycle de vie d'un tour, du point de vue de l'utilisateur pressé : la
//! réponse est affichée, mais le fournisseur n'a pas encore rendu la main. Un
//! message suivant, une suppression ou une session perdue ne doivent rien
//! casser.

use super::*;
use crate::paths::AppPaths;
use atelier_providers::{Cut, Provider, ProviderCaps, Resume, SendResult, SteerOutcome, SteerRequest};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::AtomicUsize;
use std::time::Duration;
use tokio::sync::Notify;

type Tour = Pin<Box<dyn Future<Output = SendResult> + Send>>;
type Annonce = Arc<dyn Fn(String, Value) + Send + Sync>;
type Recus = Arc<std::sync::Mutex<Vec<SendRequest>>>;
/// Ce qu'une session garde, ce qu'elle perd, et si l'originale continue.
type Coupe = (Vec<String>, Vec<String>, bool);

/// Fournisseur piloté par le test : `scenario(n, requête)` joue le n-ième
/// tour, à partir de zéro, et `prise(n, message)` répond à la n-ième
/// proposition d'un message pendant un tour.
struct Scripte {
    id: String,
    appels: AtomicUsize,
    propositions: AtomicUsize,
    interruptions: AtomicUsize,
    /// L'agent travaille de lui-même, et personne ne le suit encore.
    seul: AtomicBool,
    /// On lui a demandé de laisser la place à un message.
    cede: AtomicBool,
    annonce: std::sync::Mutex<Option<Annonce>>,
    /// Modes et accords donnés pendant une réponse.
    modes: std::sync::Mutex<Vec<String>>,
    accords: std::sync::Mutex<Vec<atelier_providers::PermissionGrants>>,
    /// Où sa session s'arrête quand le chat s'arrête plus tôt.
    arret: std::sync::Mutex<Option<Box<dyn Fn() -> Result<Option<Resume>, String> + Send + Sync>>>,
    coupes: std::sync::Mutex<Vec<Coupe>>,
    /// Sa réponse à une commande qui n'est pas un message.
    commande: std::sync::Mutex<Option<Box<dyn Fn(&str) -> Result<Value, String> + Send + Sync>>>,
    commandes: std::sync::Mutex<Vec<(String, Value)>>,
    /// Tours ouverts en ce moment, et le plus grand nombre jamais vu.
    ouverts: Arc<(AtomicUsize, AtomicUsize)>,
    scenario: Box<dyn Fn(usize, SendRequest) -> Tour + Send + Sync>,
    prise: Box<dyn Fn(usize, &SteerRequest) -> SteerOutcome + Send + Sync>,
}

impl Scripte {
    fn nouveau(
        id: &str,
        scenario: impl Fn(usize, SendRequest) -> Tour + Send + Sync + 'static,
    ) -> Arc<Self> {
        Self::qui_prend(id, |_, _| SteerOutcome::Closed, scenario)
    }

    fn qui_prend(
        id: &str,
        prise: impl Fn(usize, &SteerRequest) -> SteerOutcome + Send + Sync + 'static,
        scenario: impl Fn(usize, SendRequest) -> Tour + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            id: id.into(),
            appels: AtomicUsize::new(0),
            propositions: AtomicUsize::new(0),
            interruptions: AtomicUsize::new(0),
            seul: AtomicBool::new(false),
            cede: AtomicBool::new(false),
            annonce: Default::default(),
            modes: Default::default(),
            accords: Default::default(),
            arret: Default::default(),
            coupes: Default::default(),
            commande: Default::default(),
            commandes: Default::default(),
            ouverts: Arc::default(),
            scenario: Box::new(scenario),
            prise: Box::new(prise),
        })
    }

    fn appels(&self) -> usize {
        self.appels.load(Ordering::SeqCst)
    }

    fn propositions(&self) -> usize {
        self.propositions.load(Ordering::SeqCst)
    }

    fn tours_en_parallele(&self) -> usize {
        self.ouverts.1.load(Ordering::SeqCst)
    }

    fn s_arrete(&self, ou: impl Fn() -> Result<Option<Resume>, String> + Send + Sync + 'static) {
        *self.arret.lock().unwrap() = Some(Box::new(ou));
    }

    fn obeit(&self, reponse: impl Fn(&str) -> Result<Value, String> + Send + Sync + 'static) {
        *self.commande.lock().unwrap() = Some(Box::new(reponse));
    }

    /// L'agent se met au travail sans qu'on lui ait rien demandé.
    fn commence_seul(&self, session: &str, objectif: Value) {
        self.seul.store(true, Ordering::SeqCst);
        let annonce = self.annonce.lock().unwrap().clone().expect("personne n'écoute l'agent");
        annonce("fil".into(), json!({"kind":"native_turn", "__nativeSessionId":session, "objective":objectif}));
    }
}

impl Provider for Scripte {
    fn id(&self) -> &str {
        &self.id
    }
    fn label(&self) -> &str {
        "Scripté"
    }
    fn caps(&self) -> ProviderCaps {
        ProviderCaps {
            resume: true,
            steering: true,
            queue: true,
            goals: false,
            tools: true,
        }
    }
    fn models(&self) -> Vec<String> {
        vec!["m".into()]
    }
    fn default_model(&self) -> String {
        "m".into()
    }
    fn efforts(&self) -> Vec<String> {
        Vec::new()
    }
    fn set_native_event_sink(&self, annonce: Annonce) {
        *self.annonce.lock().unwrap() = Some(annonce);
    }
    fn native_turn(&self, _session: &str) -> bool {
        self.seul.load(Ordering::SeqCst)
    }
    fn make_way(&self, _thread_id: &str) {
        self.cede.store(true, Ordering::SeqCst);
    }
    /// Joue le tour suivant du scénario, comme `send`.
    fn follow<'a, 'b>(&'a self, req: SendRequest) -> Pin<Box<dyn Future<Output = SendResult> + Send + 'b>>
    where
        'a: 'b,
        Self: 'b,
    {
        assert!(self.seul.swap(false, Ordering::SeqCst), "rien à suivre");
        self.send(req)
    }
    // Signatures telles qu'`async_trait` les déplie : le runtime n'a pas
    // cette dépendance, et n'en a pas besoin pour un faux fournisseur.
    fn send<'a, 'b>(
        &'a self,
        req: SendRequest,
    ) -> Pin<Box<dyn Future<Output = SendResult> + Send + 'b>>
    where
        'a: 'b,
        Self: 'b,
    {
        let rang = self.appels.fetch_add(1, Ordering::SeqCst);
        let ouverts = self.ouverts.clone();
        let tour = (self.scenario)(rang, req);
        Box::pin(async move {
            let maintenant = ouverts.0.fetch_add(1, Ordering::SeqCst) + 1;
            ouverts.1.fetch_max(maintenant, Ordering::SeqCst);
            let resultat = tour.await;
            ouverts.0.fetch_sub(1, Ordering::SeqCst);
            resultat
        })
    }
    fn steer<'a, 'c, 'b>(
        &'a self,
        req: &'c SteerRequest,
    ) -> Pin<Box<dyn Future<Output = SteerOutcome> + Send + 'b>>
    where
        'a: 'b,
        'c: 'b,
        Self: 'b,
    {
        let rang = self.propositions.fetch_add(1, Ordering::SeqCst);
        let issue = (self.prise)(rang, req);
        Box::pin(async move { issue })
    }
    fn interrupt<'a, 'c, 'b>(
        &'a self,
        _thread_id: &'c str,
    ) -> Pin<Box<dyn Future<Output = bool> + Send + 'b>>
    where
        'a: 'b,
        'c: 'b,
        Self: 'b,
    {
        self.interruptions.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { true })
    }
    fn set_permission_mode<'a, 'c, 'd, 'b>(
        &'a self,
        _thread_id: &'c str,
        mode: &'d str,
    ) -> Pin<Box<dyn Future<Output = bool> + Send + 'b>>
    where
        'a: 'b,
        'c: 'b,
        'd: 'b,
        Self: 'b,
    {
        self.modes.lock().unwrap().push(mode.into());
        Box::pin(async { true })
    }
    fn set_permission_grants<'a, 'c, 'd, 'b>(
        &'a self,
        _thread_id: &'c str,
        accords: &'d atelier_providers::PermissionGrants,
    ) -> Pin<Box<dyn Future<Output = bool> + Send + 'b>>
    where
        'a: 'b,
        'c: 'b,
        'd: 'b,
        Self: 'b,
    {
        self.accords.lock().unwrap().push(accords.clone());
        Box::pin(async { true })
    }
    fn session_until<'a, 'c, 'd, 'e, 'b>(
        &'a self,
        _session_id: &'c str,
        cut: &'d Cut<'e>,
    ) -> Pin<Box<dyn Future<Output = Result<Option<Resume>, String>> + Send + 'b>>
    where
        'a: 'b,
        'c: 'b,
        'd: 'b,
        'e: 'b,
        Self: 'b,
    {
        self.coupes.lock().unwrap().push((lignes(cut.kept), lignes(cut.removed), cut.branch));
        let ou = self.arret.lock().unwrap().as_ref().map_or(Ok(None), |ou| ou());
        Box::pin(async move { ou })
    }
    /// Il ne dit ses commandes qu'une fois en route.
    fn native_commands<'a, 'c, 'b>(
        &'a self,
        _projet: &'c str,
        en_route: bool,
    ) -> Pin<Box<dyn Future<Output = Vec<Value>> + Send + 'b>>
    where
        'a: 'b,
        'c: 'b,
        Self: 'b,
    {
        let menu = [json!({"name":"compact"}), json!({"name":"essai", "description":"Un essai"})];
        Box::pin(async move { menu.into_iter().filter(|_| en_route).collect() })
    }
    fn native_command<'a, 'c, 'b>(
        &'a self,
        nom: &'c str,
        params: Value,
    ) -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send + 'b>>
    where
        'a: 'b,
        'c: 'b,
        Self: 'b,
    {
        self.commandes.lock().unwrap().push((nom.into(), params));
        let inconnue = || Err(format!("commande inconnue : {nom}"));
        let reponse = self.commande.lock().unwrap().as_ref().map_or_else(inconnue, |repond| repond(nom));
        Box::pin(async move { reponse })
    }
}

/// Ces événements tels qu'ils se relisent : messages, réponses, fins de tour et
/// marque d'un message pris en route, dans l'ordre.
fn lignes(events: &[Value]) -> Vec<String> {
    let ligne = |event: &Value| match event["kind"].as_str()? {
        "user" => Some(format!("> {}", event["text"].as_str().unwrap_or(""))),
        "text" => Some(event["text"].as_str().unwrap_or("").to_string()),
        "tool" => event["name"].as_str().map(str::to_string),
        fin @ ("done" | "error") => Some(format!("[{fin}]")),
        _ => None,
    };
    events.iter().filter_map(ligne).collect()
}

/// Ce que l'agent a reçu, sans de quoi parler au chat : un essai qui le garde
/// ne retient pas la réponse ouverte.
fn sans_voix(req: &SendRequest) -> SendRequest {
    SendRequest { on_event: Arc::new(|_| {}), on_interaction: None, ..req.clone() }
}

/// Un chat dont chaque réponse est jouée par `scenario`. Les requêtes reçues par
/// l'agent se relisent dans l'ordre.
fn banc_de(agent: &str, scenario: impl Fn(usize, SendRequest) -> Tour + Send + Sync + 'static) -> (Banc, Recus) {
    let recus = Recus::default();
    let vus = recus.clone();
    let banc = Banc::nouveau(Scripte::nouveau(agent, move |rang, req| {
        vus.lock().unwrap().push(sans_voix(&req));
        scenario(rang, req)
    }));
    (banc, recus)
}

#[path = "send_commandes_tests.rs"]
mod commandes;
#[path = "send_permission_tests.rs"]
mod permissions;
#[path = "send_retour_tests.rs"]
mod retour;

struct Banc {
    state: AppState,
    fournisseur: Arc<Scripte>,
    _dir: tempfile::TempDir,
}

impl Banc {
    fn nouveau(fournisseur: Arc<Scripte>) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        )
        .with_test_dyn(fournisseur.clone());
        Self {
            state,
            fournisseur,
            _dir: dir,
        }
    }

    async fn envoie(&self, texte: &str, id: &str) -> Vec<String> {
        handle_send(&self.state, &self.message(texte, id)).await
    }

    fn message(&self, texte: &str, id: &str) -> Value {
        json!({"type":"send", "threadId":"fil", "provider":self.fournisseur.id,
            "prompt":texte, "clientMessageId":id})
    }

    /// Une demande de l'app, comme elle arrive par la connexion.
    async fn demande(&self, message: Value) -> Vec<Value> {
        let reponses = crate::ws_router::route_ws(&self.state, &message.to_string()).await;
        reponses.iter().map(|texte| serde_json::from_str(texte).unwrap()).collect()
    }

    /// Le fil tel qu'il se relit.
    fn recit(&self) -> Vec<String> {
        lignes(&self.state.journal().materialize("fil"))
    }

    async fn statut(&self) -> Option<String> {
        self.state
            .threads()
            .lock()
            .await
            .get("fil")
            .map(|t| t.status.clone())
    }

    async fn session(&self) -> Option<String> {
        self.state
            .threads()
            .lock()
            .await
            .get("fil")
            .and_then(|t| t.session_id.clone())
    }

    fn evenements(&self, kind: &str) -> Vec<Value> {
        self.state
            .journal()
            .materialize("fil")
            .into_iter()
            .filter(|event| event["kind"] == kind)
            .collect()
    }

    fn recu(&self, id: &str) -> String {
        self.state
            .receipts()
            .get(id)
            .map(|r| {
                serde_json::to_value(&r).unwrap()["status"]
                    .as_str()
                    .unwrap_or("")
                    .to_string()
            })
            .unwrap_or_default()
    }

    /// Donne un Stop et attend que plus rien ne tourne.
    async fn arrete(&self) {
        handle_interrupt(&self.state, &json!({"type":"interrupt", "threadId":"fil"})).await;
        for _ in 0..400 {
            if !self.state.harness().is_running("fil").await {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("le Stop n'arrête rien");
    }

    async fn fiche(&self) -> atelier_store::Thread {
        self.state.threads().lock().await.get("fil").cloned().unwrap()
    }

    /// La fiche du fil est refermée, pas seulement sa réponse.
    async fn au_repos(&self) {
        for _ in 0..400 {
            if self.statut().await.as_deref() == Some("idle") && !self.state.harness().is_running("fil").await {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("le fil reste au travail");
    }

    /// Attend qu'une condition devienne vraie, sans jamais bloquer la suite.
    async fn attends(&self, quoi: &str, condition: impl Fn(&Self) -> bool) {
        for _ in 0..400 {
            if condition(self) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("jamais arrivé : {quoi}");
    }
}

fn reussi(session: &str) -> SendResult {
    SendResult {
        session_id: Some(session.into()),
        ok: true,
        error: None,
    }
}

fn rate(session: &str, pourquoi: &str) -> SendResult {
    SendResult {
        session_id: Some(session.into()),
        ok: false,
        error: Some(pourquoi.into()),
    }
}

async fn jusqu_au_stop(req: &SendRequest) {
    while !(req.is_cancelled)() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

/// Le CLI a répondu, mais il met encore un moment à sortir (hooks de fin,
/// serveurs MCP). Le message suivant part tout de suite : la fin tardive du
/// premier tour ne doit pas éteindre le second.
#[tokio::test]
async fn la_fin_tardive_d_un_tour_n_eteint_pas_le_suivant() {
    let fin_du_premier = Arc::new(Notify::new());
    let fin_du_second = Arc::new(Notify::new());
    let (un, deux) = (fin_du_premier.clone(), fin_du_second.clone());
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |rang, req| {
        let (un, deux) = (un.clone(), deux.clone());
        Box::pin(async move {
            (req.on_event)(json!({"kind":"text","text":format!("réponse {rang}")}));
            if rang == 0 {
                (req.on_event)(json!({"kind":"done","ok":true,"result":""}));
                un.notified().await;
            } else {
                deux.notified().await;
            }
            reussi("s1")
        })
    }));
    banc.envoie("premier", "m1").await;
    banc.attends("la première réponse", |b| b.evenements("done").len() == 1)
        .await;
    banc.envoie("second", "m2").await;
    banc.attends("le second tour", |b| b.fournisseur.appels() == 2)
        .await;

    fin_du_premier.notify_one();
    banc.attends("la fin du premier tour", |b| b.recu("m1") == "completed")
        .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(
        banc.state.harness().is_running("fil").await,
        "le second tour tourne encore"
    );
    assert_eq!(
        banc.statut().await.as_deref(),
        Some("running"),
        "le fil s'affiche au repos en plein tour"
    );

    fin_du_second.notify_one();
    banc.attends("la fin du second tour", |b| b.recu("m2") == "completed")
        .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(banc.statut().await.as_deref(), Some("idle"));
}

/// Supprimer un chat au travail arrête l'agent, et rien ne recrée le chat
/// ensuite : ni sa ligne dans la liste, ni son historique.
#[tokio::test]
async fn un_fil_supprime_pendant_son_tour_ne_revient_pas() {
    let fin = Arc::new(Notify::new());
    let porte = fin.clone();
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |_, req| {
        let porte = porte.clone();
        Box::pin(async move {
            (req.on_event)(json!({"kind":"text","text":"je travaille"}));
            porte.notified().await;
            (req.on_event)(json!({"kind":"text","text":"trop tard"}));
            (req.on_event)(json!({"kind":"done","ok":true,"result":""}));
            reussi("s1")
        })
    }));
    banc.envoie("travaille", "m1").await;
    banc.attends("le premier texte", |b| b.evenements("text").len() == 1)
        .await;

    crate::ws_router::route_ws(
        &banc.state,
        &json!({"type":"deleteThread","threadId":"fil"}).to_string(),
    )
    .await;
    assert_eq!(
        banc.fournisseur.interruptions.load(Ordering::SeqCst),
        1,
        "l'agent d'un chat supprimé continuait de travailler"
    );
    fin.notify_one();
    for _ in 0..400 {
        if !banc.state.harness().is_running("fil").await {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(
        banc.statut().await,
        None,
        "le chat supprimé est revenu dans la liste"
    );
    assert!(
        !banc.state.journal().has_journal("fil"),
        "l'historique supprimé a été recréé"
    );
}

/// La session a changé pendant le tour (nouvelle session demandée) : le tour
/// fini ne la remet pas, mais le fil revient bien au repos.
#[tokio::test]
async fn un_fil_dont_la_session_a_change_revient_quand_meme_au_repos() {
    let fin = Arc::new(Notify::new());
    let porte = fin.clone();
    let banc = Banc::nouveau(Scripte::nouveau("codex", move |_, req| {
        let porte = porte.clone();
        Box::pin(async move {
            let lier = req.on_session_opened.clone().unwrap();
            lier("s1".into()).await.unwrap();
            (req.on_event)(json!({"kind":"text","text":"ok"}));
            porte.notified().await;
            reussi("s1")
        })
    }));
    banc.envoie("travaille", "m1").await;
    banc.attends("le texte", |b| b.evenements("text").len() == 1)
        .await;
    banc.state
        .threads()
        .lock()
        .await
        .upsert(json!({"id":"fil","sessionId":"autre"}), true)
        .unwrap();
    fin.notify_one();
    banc.attends("la fin", |b| b.recu("m1") == "completed")
        .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(banc.session().await.as_deref(), Some("autre"));
    assert_eq!(
        banc.statut().await.as_deref(),
        Some("idle"),
        "le fil reste « au travail » pour toujours"
    );
}

/// Un premier tour lie sa session dès l'ouverture : un message envoyé avant
/// que le CLI soit sorti la retrouve, au lieu d'ouvrir une conversation vide.
#[tokio::test]
async fn un_message_juste_apres_la_premiere_reponse_garde_la_session() {
    let fin = Arc::new(Notify::new());
    let porte = fin.clone();
    let vues: Arc<std::sync::Mutex<Vec<Option<String>>>> = Arc::default();
    let trace = vues.clone();
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |rang, req| {
        let porte = porte.clone();
        trace.lock().unwrap().push(req.session_id.clone());
        Box::pin(async move {
            if rang == 0 {
                let lier = req.on_session_opened.clone().unwrap();
                lier("s1".into()).await.unwrap();
                (req.on_event)(json!({"kind":"done","ok":true,"result":""}));
                porte.notified().await;
            }
            reussi("s1")
        })
    }));
    banc.envoie("premier", "m1").await;
    banc.attends("la première réponse", |b| b.evenements("done").len() == 1)
        .await;
    banc.envoie("second", "m2").await;
    banc.attends("le second tour", |b| b.recu("m2") == "completed")
        .await;
    fin.notify_one();
    banc.attends("la fin du premier", |b| b.recu("m1") == "completed")
        .await;
    assert_eq!(*vues.lock().unwrap(), vec![None, Some("s1".to_string())]);
}

/// Le CLI a oublié la conversation (Claude Code efface ses transcripts après
/// 30 jours). Atelier a gardé l'historique : il ouvre une session neuve, le
/// lui redonne avec le message, et le dit en une ligne.
#[tokio::test]
async fn une_session_perdue_repart_avec_l_historique() {
    let requetes: Arc<std::sync::Mutex<Vec<(Option<String>, String, bool)>>> = Arc::default();
    let trace = requetes.clone();
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |rang, req| {
        trace
            .lock()
            .unwrap()
            .push((req.session_id.clone(), req.prompt.clone(), req.fork.is_some()));
        Box::pin(async move {
            match rang {
                0 => {
                    (req.on_event)(json!({"kind":"text","text":"La pente vaut -0,004 par an."}));
                    reussi("vieille")
                }
                1 => SendResult::session_gone("vieille"),
                _ => {
                    (req.on_event)(json!({"kind":"text","text":"Elle reste significative."}));
                    reussi("neuve")
                }
            }
        })
    }));
    banc.envoie("Quelle est la pente ?", "m1").await;
    banc.attends("le premier tour", |b| b.recu("m1") == "completed")
        .await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    banc.envoie("Est-elle significative ?", "m2").await;
    banc.attends("le second tour", |b| b.recu("m2") == "completed")
        .await;
    tokio::time::sleep(Duration::from_millis(100)).await;

    let vues = requetes.lock().unwrap().clone();
    assert_eq!(vues.len(), 3, "{vues:?}");
    assert_eq!(vues[1].0.as_deref(), Some("vieille"));
    let (session, prompt, fork) = &vues[2];
    assert_eq!(
        session.as_deref(),
        None,
        "la reprise ouvre une session neuve"
    );
    assert!(!fork);
    assert!(prompt.contains("Quelle est la pente ?"), "{prompt}");
    assert!(prompt.contains("La pente vaut -0,004 par an."), "{prompt}");
    assert_eq!(
        prompt.matches("Est-elle significative ?").count(),
        1,
        "le message ne part qu'une fois : {prompt}"
    );

    assert_eq!(banc.session().await.as_deref(), Some("neuve"));
    assert_eq!(banc.statut().await.as_deref(), Some("idle"));
    assert_eq!(
        banc.evenements("user").len(),
        2,
        "une seule bulle par message"
    );
    assert_eq!(banc.evenements("done").len(), 2);
    assert!(
        banc.evenements("error").is_empty(),
        "{:?}",
        banc.evenements("error")
    );
    let avis: Vec<Value> = banc
        .evenements("tool")
        .into_iter()
        .filter(|event| event["name"] == "__session-restored")
        .collect();
    assert_eq!(
        avis.len(),
        1,
        "le fil dit une fois qu'il a repris l'historique"
    );
    let fil = banc
        .state
        .threads()
        .lock()
        .await
        .get("fil")
        .cloned()
        .unwrap();
    assert!(
        fil.extra.get("forkContext").is_none_or(Value::is_null),
        "l'historique ne doit pas repartir au message suivant"
    );
}

/// Un premier message coupé avant l'ouverture d'une session (réseau, CLI
/// absent) reste dans le fil : « réessaie » doit dire quoi à l'agent.
#[tokio::test]
async fn un_fil_sans_session_redonne_ce_qu_il_affiche() {
    let prompts: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
    let trace = prompts.clone();
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |rang, req| {
        trace.lock().unwrap().push(req.prompt.clone());
        Box::pin(async move {
            if rang == 0 {
                (req.on_event)(json!({"kind":"error","message":"réseau coupé"}));
                return SendResult {
                    session_id: None,
                    ok: false,
                    error: Some("réseau coupé".into()),
                };
            }
            reussi("s1")
        })
    }));
    banc.envoie("Trace l'albédo de 2023", "m1").await;
    banc.attends("l'échec", |b| b.recu("m1") == "failed").await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    banc.envoie("réessaie", "m2").await;
    banc.attends("le second tour", |b| b.recu("m2") == "completed")
        .await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    banc.envoie("merci", "m3").await;
    banc.attends("le troisième tour", |b| b.recu("m3") == "completed")
        .await;
    let vus = prompts.lock().unwrap().clone();
    assert!(
        vus[0].starts_with("Trace l'albédo de 2023"),
        "un fil neuf part sans préambule : {}",
        vus[0]
    );
    assert!(
        vus[1].contains("Utilisateur : Trace l'albédo de 2023"),
        "{}",
        vus[1]
    );
    assert_eq!(vus[1].matches("réessaie").count(), 1, "{}", vus[1]);
    assert!(
        vus[2].starts_with("merci"),
        "la session tient, rien à redonner : {}",
        vus[2]
    );
}

/// Une session perdue deux fois de suite ne tourne pas en rond : le second
/// échec est montré.
#[tokio::test]
async fn une_session_perdue_deux_fois_s_arrete_sur_une_erreur() {
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |_, _| {
        Box::pin(async move { SendResult::session_gone("x") })
    }));
    banc.state
        .threads()
        .lock()
        .await
        .upsert(
            json!({"id":"fil","provider":"claude","sessionId":"x"}),
            false,
        )
        .unwrap();
    banc.envoie("allô", "m1").await;
    banc.attends("l'échec", |b| b.recu("m1") == "failed").await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(banc.fournisseur.appels(), 2);
    assert_eq!(banc.evenements("error").len(), 1);
    assert_eq!(banc.statut().await.as_deref(), Some("idle"));
}

/// Un message envoyé alors que l'agent démarre à peine : son tour ne peut pas
/// encore le prendre. On le lui repropose, sans jamais ouvrir de second tour.
#[tokio::test]
async fn un_message_envoye_trop_tot_est_pris_des_que_l_agent_ecoute() {
    let fin = Arc::new(Notify::new());
    let porte = fin.clone();
    let banc = Banc::nouveau(Scripte::qui_prend(
        "codex",
        |rang, _| {
            if rang < 2 {
                SteerOutcome::NoTurn
            } else {
                SteerOutcome::Taken
            }
        },
        move |_, req| {
            let porte = porte.clone();
            Box::pin(async move {
                porte.notified().await;
                (req.on_event)(json!({"kind":"text","text":"les deux réponses"}));
                reussi("s1")
            })
        },
    ));
    banc.envoie("premier", "m1").await;
    banc.envoie("précision", "m2").await;
    assert_eq!(
        banc.recit(),
        ["> premier", "> précision"],
        "le message se voit dès l'envoi"
    );
    banc.attends("la prise", |b| b.recu("m2") == "completed")
        .await;
    assert_eq!(banc.recu("m1"), "started");
    fin.notify_one();
    banc.attends("la fin", |b| b.recu("m1") == "completed")
        .await;
    assert_eq!(banc.fournisseur.propositions(), 3);
    assert!(!banc.fournisseur.cede.load(Ordering::SeqCst), "un message pris n'attend plus la fin");
    assert_eq!(
        banc.fournisseur.appels(),
        1,
        "un message pris n'ouvre pas de tour"
    );
    assert_eq!(
        banc.recit(),
        [
            "> premier",
            "> précision",
            "__steered",
            "les deux réponses",
            "[done]"
        ]
    );
}

/// Un adaptateur qui plante fait échouer son tour, pas le fil : le message
/// suivant part au lieu d'attendre un terminal qui ne viendra jamais.
#[tokio::test]
async fn un_adaptateur_qui_plante_n_immobilise_pas_le_fil() {
    let banc = Banc::nouveau(Scripte::nouveau("claude", |rang, req| {
        Box::pin(async move {
            assert!(rang > 0, "plantage voulu par l'essai");
            (req.on_event)(json!({"kind":"text","text":"de retour"}));
            reussi("s1")
        })
    }));
    banc.envoie("un", "m1").await;
    banc.attends("l'échec du premier tour", |b| b.recu("m1") == "failed")
        .await;
    banc.envoie("deux", "m2").await;
    banc.attends("la suite", |b| b.recu("m2") == "completed")
        .await;
}

/// L'agent ne prend rien en route (relecture, compaction, CLI sans cette
/// capacité) : les messages deviennent les tours suivants, dans l'ordre, un
/// seul à la fois, et leur bulle suit leur tour.
#[tokio::test]
async fn les_messages_refuses_en_route_deviennent_les_tours_suivants() {
    let fins: Arc<Vec<Notify>> = Arc::new((0..3).map(|_| Notify::new()).collect());
    let portes = fins.clone();
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |rang, req| {
        let portes = portes.clone();
        Box::pin(async move {
            portes[rang].notified().await;
            (req.on_event)(json!({"kind":"text","text":format!("réponse {}", rang + 1)}));
            reussi("s1")
        })
    }));
    banc.envoie("un", "m1").await;
    banc.envoie("deux", "m2").await;
    banc.envoie("trois", "m3").await;
    assert_eq!(banc.recit(), ["> un", "> deux", "> trois"]);
    banc.attends("le refus", |b| b.fournisseur.propositions() >= 1)
        .await;
    assert_eq!(banc.fournisseur.appels(), 1);

    fins[0].notify_one();
    banc.attends("le deuxième tour", |b| b.fournisseur.appels() == 2)
        .await;
    assert_eq!(banc.recu("m2"), "started");
    assert_eq!(
        banc.recit(),
        ["> un", "réponse 1", "[done]", "> deux", "> trois"]
    );
    fins[1].notify_one();
    banc.attends("le troisième tour", |b| b.fournisseur.appels() == 3)
        .await;
    fins[2].notify_one();
    banc.attends("la fin", |b| b.recu("m3") == "completed")
        .await;
    assert_eq!(
        banc.recit(),
        [
            "> un",
            "réponse 1",
            "[done]",
            "> deux",
            "réponse 2",
            "[done]",
            "> trois",
            "réponse 3",
            "[done]"
        ]
    );
    assert_eq!(banc.fournisseur.tours_en_parallele(), 1);
}

/// Un message garde son objectif jusqu'à l'agent : glissé dans la réponse en
/// cours, en tête de la suivante, ou repris après une session perdue.
#[tokio::test]
async fn un_message_porte_son_objectif_jusqu_a_l_agent() {
    let vus: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
    let (glisse, ouvert) = (vus.clone(), vus.clone());
    let fin = Arc::new(Notify::new());
    let porte = fin.clone();
    let banc = Banc::nouveau(Scripte::qui_prend(
        "codex",
        move |_, message| {
            glisse.lock().unwrap().push(format!("glissé {:?}", message.goal));
            SteerOutcome::Closed
        },
        move |rang, req| {
            ouvert.lock().unwrap().push(format!("tour {rang} {:?}", req.goal));
            let porte = porte.clone();
            Box::pin(async move {
                match rang {
                    0 => {
                        porte.notified().await;
                        reussi("vieille")
                    }
                    1 => SendResult::session_gone("vieille"),
                    _ => reussi("neuve"),
                }
            })
        },
    ));
    banc.envoie("bonjour", "m1").await;
    let mut message = banc.message("finir la figure", "m2");
    message["goal"] = json!("  finir la figure ");
    handle_send(&banc.state, &message).await;
    banc.attends("la proposition", |b| b.fournisseur.propositions() == 1).await;
    fin.notify_one();
    banc.attends("la réponse", |b| b.recu("m2") == "completed").await;
    let objectif = r#"Some("finir la figure")"#;
    assert_eq!(
        *vus.lock().unwrap(),
        ["tour 0 None".to_string(), format!("glissé {objectif}"), format!("tour 1 {objectif}"), format!("tour 2 {objectif}")]
    );
}

/// « En file » veut dire un tour à soi, et le message d'un autre agent n'entre
/// pas dans la réponse que l'utilisateur attend : aucun n'est proposé en route.
#[tokio::test]
async fn un_message_en_file_n_est_jamais_glisse_dans_la_reponse_en_cours() {
    let fin = Arc::new(Notify::new());
    let porte = fin.clone();
    let banc = Banc::nouveau(Scripte::qui_prend(
        "claude",
        |_, _| SteerOutcome::Taken,
        move |rang, _| {
            let porte = porte.clone();
            Box::pin(async move {
                if rang == 0 {
                    porte.notified().await;
                }
                reussi("s1")
            })
        },
    ));
    banc.envoie("premier", "m1").await;
    let mut suivant = banc.message("ensuite", "m2");
    suivant["mode"] = json!("queue");
    handle_send(&banc.state, &suivant).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(banc.fournisseur.propositions(), 0);
    assert!(banc.fournisseur.cede.load(Ordering::SeqCst), "un objectif irait à son terme avant ce message");
    assert_eq!(
        banc.fournisseur.appels(),
        1,
        "deux tours tournaient en parallèle"
    );
    fin.notify_one();
    banc.attends("le second tour", |b| b.recu("m2") == "completed")
        .await;
    assert_eq!(banc.recit(), ["> premier", "[done]", "> ensuite", "[done]"]);
}

/// Stop arrête aussi ce qui attendait : le message reste visible, il ne part
/// pas dans le dos de l'utilisateur, et le suivant marche normalement.
#[tokio::test]
async fn stop_retire_les_messages_en_attente() {
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |rang, req| {
        Box::pin(async move {
            if rang == 0 {
                while !(req.is_cancelled)() {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                return SendResult {
                    session_id: Some("s1".into()),
                    ok: false,
                    error: Some("interrupted".into()),
                };
            }
            reussi("s1")
        })
    }));
    banc.envoie("premier", "m1").await;
    banc.envoie("en attente", "m2").await;
    handle_interrupt(&banc.state, &json!({"type":"interrupt","threadId":"fil"})).await;
    for _ in 0..400 {
        if !banc.state.harness().is_running("fil").await {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(
        (banc.recu("m1"), banc.recu("m2")),
        ("cancelled".into(), "cancelled".into())
    );
    assert_eq!(
        banc.fournisseur.appels(),
        1,
        "un message arrêté est parti quand même"
    );
    assert_eq!(banc.statut().await.as_deref(), Some("idle"));

    banc.envoie("on repart", "m3").await;
    banc.attends("le tour suivant", |b| b.recu("m3") == "completed")
        .await;
    assert_eq!(
        banc.recit(),
        [
            "> premier",
            "> en attente",
            "[error]",
            "> on repart",
            "[done]"
        ]
    );
}

/// Deux envois au même instant sur un fil au repos (deux fenêtres, l'iPhone,
/// une automatisation) : un seul ouvre un tour, l'autre attend le sien.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn deux_envois_simultanes_n_ouvrent_jamais_deux_tours() {
    let banc = Arc::new(Banc::nouveau(Scripte::nouveau("claude", move |_, _| {
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(60)).await;
            reussi("s1")
        })
    })));
    let envois: Vec<_> = (0..4)
        .map(|i| {
            let banc = banc.clone();
            tokio::spawn(
                async move { banc.envoie(&format!("message {i}"), &format!("m{i}")).await },
            )
        })
        .collect();
    for envoi in envois {
        envoi.await.unwrap();
    }
    banc.attends("les quatre tours", |b| {
        (0..4).all(|i| b.recu(&format!("m{i}")) == "completed")
    })
    .await;
    assert_eq!(banc.fournisseur.appels(), 4);
    assert_eq!(banc.fournisseur.tours_en_parallele(), 1);
    assert_eq!(banc.evenements("user").len(), 4);
}

/// Un Stop donné hors ligne arrive au retour de la connexion. Le tour qu'il
/// visait a pu finir entre-temps : le suivant, et ce qui l'attend, restent.
#[tokio::test]
async fn un_stop_en_retard_n_arrete_que_le_tour_qu_il_visait() {
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |rang, req| {
        Box::pin(async move {
            if rang == 1 {
                while !(req.is_cancelled)() {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                return SendResult {
                    session_id: Some("s1".into()),
                    ok: false,
                    error: Some("interrupted".into()),
                };
            }
            reussi("s1")
        })
    }));
    let stop = |tour: &str| json!({"type":"interrupt", "threadId":"fil", "turnId":tour});
    let tour = |banc: &Banc, texte: &str| {
        banc.evenements("user")
            .iter()
            .find(|e| e["text"] == texte)
            .and_then(|e| e["meta"]["turnId"].as_str().map(str::to_string))
            .unwrap()
    };
    banc.envoie("premier", "m1").await;
    banc.attends("la fin du premier tour", |b| b.recu("m1") == "completed").await;
    banc.envoie("deuxième", "m2").await;
    banc.envoie("en attente", "m3").await;
    let (fini, en_cours) = (tour(&banc, "premier"), tour(&banc, "deuxième"));
    assert_ne!(fini, en_cours);

    assert!(handle_interrupt(&banc.state, &stop(&fini)).await.is_empty());
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(banc.state.harness().is_running("fil").await, "le tour suivant a été arrêté");
    assert_eq!(banc.fournisseur.interruptions.load(Ordering::SeqCst), 0);
    assert_eq!((banc.recu("m2"), banc.recu("m3")), ("started".into(), "received".into()));

    // le même Stop, sur le tour encore ouvert : comme un Stop ordinaire
    assert!(handle_interrupt(&banc.state, &stop(&en_cours)).await.is_empty());
    banc.attends("l'arrêt", |b| {
        b.recu("m2") == "cancelled" && b.recu("m3") == "cancelled"
    })
    .await;
    for _ in 0..400 {
        if !banc.state.harness().is_running("fil").await {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // plus rien ne tourne : l'app doit éteindre son indicateur
    let reponse = handle_interrupt(&banc.state, &stop(&en_cours)).await;
    assert_eq!(serde_json::from_str::<Value>(&reponse[0]).unwrap()["type"], "threadIdle");
}

/// Un message que Stop a retiré de l'attente se lit dans le fil, mais l'agent
/// ne l'a jamais eu : le suivant le lui rapporte, une seule fois.
#[tokio::test]
async fn un_message_arrete_dans_l_attente_est_rapporte_au_suivant() {
    let prompts: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
    let trace = prompts.clone();
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |rang, req| {
        trace.lock().unwrap().push(req.prompt.clone());
        Box::pin(async move {
            if rang == 0 {
                jusqu_au_stop(&req).await;
                return rate("s1", "interrupted");
            }
            reussi("s1")
        })
    }));
    banc.envoie("premier", "m1").await;
    banc.envoie("utilise plutôt ERA5-Land", "m2").await;
    banc.arrete().await;
    banc.attends("les deux arrêts", |b| {
        b.recu("m1") == "cancelled" && b.recu("m2") == "cancelled"
    })
    .await;
    banc.envoie("on repart", "m3").await;
    banc.attends("le tour suivant", |b| b.recu("m3") == "completed").await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    banc.envoie("merci", "m4").await;
    banc.attends("le dernier tour", |b| b.recu("m4") == "completed").await;

    let vus = prompts.lock().unwrap().clone();
    assert_eq!(vus.len(), 3, "{vus:?}");
    assert!(vus[1].contains("Utilisateur : utilise plutôt ERA5-Land"), "{}", vus[1]);
    assert!(!vus[1].contains("premier"), "celui-là, l'agent l'a lu : {}", vus[1]);
    assert!(vus[1].contains("on repart"));
    assert!(vus[2].starts_with("merci"), "déjà rapporté : {}", vus[2]);
}

/// Le même, quand le Stop tombe plus tard : la réponse qu'il attendait est finie,
/// il allait partir, mais trop d'agents travaillent déjà.
#[tokio::test]
async fn un_message_arrete_juste_avant_son_depart_est_rapporte_au_suivant() {
    let fin = Arc::new(Notify::new());
    let porte = fin.clone();
    let (banc, recus) = banc_de("claude", move |rang, _| {
        let porte = porte.clone();
        Box::pin(async move {
            if rang == 0 {
                porte.notified().await;
            }
            reussi("s1")
        })
    });
    let places = banc.state.provider_workers();
    banc.envoie("premier", "m1").await;
    banc.attends("la réponse", |b| b.fournisseur.appels() == 1).await;
    banc.envoie("utilise plutôt ERA5-Land", "m2").await;
    let reste = places.available_permits() as u32;
    let ailleurs = places.clone().acquire_many_owned(reste).await.unwrap();
    // D'autres chats passent devant : la place que m1 rend est pour eux.
    let file = tokio::spawn(places.clone().acquire_many_owned(2));
    tokio::task::yield_now().await;
    fin.notify_one();
    banc.attends("la fin de m1", |b| b.recu("m1") == "completed").await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(banc.recu("m2"), "received", "il attend une place");
    banc.arrete().await;
    banc.attends("l'arrêt de m2", |b| b.recu("m2") == "cancelled").await;
    drop(ailleurs);
    drop(file.await.unwrap());

    banc.envoie("on repart", "m3").await;
    banc.attends("le tour suivant", |b| b.recu("m3") == "completed").await;
    let vus = recus.lock().unwrap().iter().map(|req| req.prompt.clone()).collect::<Vec<_>>();
    assert_eq!(vus.len(), 2, "{vus:?}");
    assert!(vus[1].contains("---\nUtilisateur : utilise plutôt ERA5-Land\n==="), "celui-là seulement : {}", vus[1]);
}

/// L'historique transmis à une bifurcation part avec le tour ouvert. Le
/// message glissé pendant ce tour ne le raconte pas une seconde fois.
#[tokio::test]
async fn un_message_glisse_en_route_ne_repete_pas_l_historique_transmis() {
    let recus: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
    let (ouvre, glisse) = (recus.clone(), recus.clone());
    let pris = Arc::new(Notify::new());
    let prise = pris.clone();
    let banc = Banc::nouveau(Scripte::qui_prend(
        "claude",
        move |_, req| {
            glisse.lock().unwrap().push(req.prompt.clone());
            prise.notify_one();
            SteerOutcome::Taken
        },
        move |_, req| {
            ouvre.lock().unwrap().push(req.prompt.clone());
            let pris = pris.clone();
            Box::pin(async move {
                pris.notified().await;
                reussi("s1")
            })
        },
    ));
    banc.state
        .threads()
        .lock()
        .await
        .upsert(json!({"id":"fil", "provider":"claude", "forkContext":"Conversation d'origine.\n\n"}), false)
        .unwrap();
    banc.envoie("premier", "m1").await;
    banc.envoie("et en bleu", "m2").await;
    banc.attends("les deux messages lus", |b| {
        b.recu("m1") == "completed" && b.recu("m2") == "completed"
    })
    .await;
    let recus = recus.lock().unwrap().clone();
    assert_eq!(recus.len(), 2, "{recus:?}");
    assert!(recus[0].starts_with("Conversation d'origine."), "{}", recus[0]);
    assert!(recus[1].starts_with("et en bleu"), "{}", recus[1]);
}

/// Même mot, deux histoires : « tour interrompu » après un Stop, et une
/// connexion « interrompue » que personne n'a demandée.
#[tokio::test]
async fn un_stop_et_une_panne_ne_se_confondent_pas() {
    const PANNE: &str = "Connexion interrompue par le serveur";
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |rang, req| {
        Box::pin(async move {
            match rang {
                // Codex, après un Stop
                0 => {
                    jusqu_au_stop(&req).await;
                    (req.on_event)(json!({"kind":"done", "ok":false, "result":"tour interrompu"}));
                    rate("s1", "tour interrompu")
                }
                1 => {
                    (req.on_event)(json!({"kind":"error", "message":PANNE}));
                    rate("s1", PANNE)
                }
                // un agent ACP, après un Stop : pour lui, le tour a réussi
                2 => {
                    jusqu_au_stop(&req).await;
                    (req.on_event)(json!({"kind":"done", "ok":true, "status":"cancelled", "result":""}));
                    reussi("s1")
                }
                // quota atteint : l'agent le dit dans son `done`
                _ => {
                    (req.on_event)(json!({"kind":"done", "ok":false, "result":"Limite d'usage atteinte"}));
                    rate("s1", "Limite d'usage atteinte")
                }
            }
        })
    }));
    for (rang, issue) in ["cancelled", "failed", "cancelled", "failed"].into_iter().enumerate() {
        let id = format!("m{rang}");
        banc.envoie(&format!("message {rang}"), &id).await;
        if issue == "cancelled" {
            banc.arrete().await;
        }
        banc.attends(&id, |b| b.recu(&id) == issue).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let fins: Vec<Value> = banc
        .state
        .journal()
        .materialize("fil")
        .into_iter()
        .filter(fin::est_une_fin)
        .map(|e| json!([e["kind"], e["ok"], e["stopped"], e["message"]]))
        .collect();
    assert_eq!(
        json!(fins),
        json!([
            ["done", false, true, null],
            ["error", null, false, PANNE],
            ["done", false, true, null],
            ["error", null, false, "Limite d'usage atteinte"],
        ])
    );
}

/// Une réponse arrêtée ou en échec a changé des fichiers comme une autre : le
/// fil les montre, et revenir au message d'avant les remet.
#[tokio::test]
async fn une_reponse_inachevee_garde_ses_fichiers_et_se_defait() {
    let projet = tempfile::tempdir().unwrap();
    let note = projet.path().join("note.txt");
    std::process::Command::new("git").args(["init", "-q"]).current_dir(projet.path()).status().unwrap();
    std::fs::write(&note, "avant\n").unwrap();
    let ecrite = note.clone();
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |rang, req| {
        std::fs::write(&ecrite, format!("agent {rang}\n")).unwrap();
        Box::pin(async move {
            if rang == 0 {
                jusqu_au_stop(&req).await;
                (req.on_event)(json!({"kind":"error", "message":"interrupted"}));
                return rate("s1", "interrupted");
            }
            rate("s1", "réseau coupé")
        })
    }));
    for (rang, issue) in ["cancelled", "failed"].into_iter().enumerate() {
        std::fs::write(&note, "avant\n").unwrap();
        let id = format!("m{rang}");
        let mut message = banc.message("écris la note", &id);
        message["projectRoot"] = json!(projet.path());
        handle_send(&banc.state, &message).await;
        banc.attends("le tour", |b| b.fournisseur.appels() == rang + 1).await;
        if issue == "cancelled" {
            banc.arrete().await;
        }
        banc.attends("sa fin", |b| b.recu(&id) == issue).await;
        assert_eq!(std::fs::read_to_string(&note).unwrap(), format!("agent {rang}\n"));

        let fin = banc.evenements("error").pop().unwrap();
        assert_eq!(fin["filesChanged"], json!(["note.txt"]), "{fin}");
        assert_eq!(fin["fileStats"], json!([{"path":"note.txt", "add":1, "del":1}]));
        let retour = json!({"type":"revert", "scope":"files", "threadId":"fil",
            "turnId":fin["meta"]["turnId"], "snapshotSha":fin["checkpoint"]["snapshotSha"]});
        let reponse = crate::ws_router::route_ws(&banc.state, &retour.to_string()).await;
        assert!(reponse[0].contains("\"reverted\""), "{reponse:?}");
        assert_eq!(std::fs::read_to_string(&note).unwrap(), "avant\n");
    }
}

/// Atelier se ferme pendant une réponse : l'agent est prévenu, la réponse dit
/// pourquoi elle s'arrête là, et ce qui attendait n'ouvre pas un tour que
/// personne ne lirait.
#[tokio::test]
async fn la_fermeture_d_atelier_conclut_les_reponses_et_n_en_ouvre_plus() {
    let fin = Arc::new(Notify::new());
    let porte = fin.clone();
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |_, req| {
        let porte = porte.clone();
        Box::pin(async move {
            (req.on_event)(json!({"kind":"tool_update", "id":"a", "status":"running"}));
            porte.notified().await;
            rate("s1", "interrupted")
        })
    }));
    banc.envoie("premier", "m1").await;
    banc.envoie("en attente", "m2").await;
    let state = banc.state.clone();
    let fermeture = tokio::spawn(async move { crate::fermeture::conclure_les_tours(&state).await });
    banc.attends("l'agent prévenu", |b| b.fournisseur.interruptions.load(Ordering::SeqCst) == 1)
        .await;
    fin.notify_one();
    fermeture.await.unwrap();

    let erreur = banc.evenements("error").remove(0);
    assert_eq!((&erreur["cause"], &erreur["stopped"]), (&json!("app_closed"), &json!(false)));
    assert!(erreur["message"].as_str().unwrap().starts_with("Atelier s'est arrêté pendant"), "{erreur}");
    assert_eq!(banc.evenements("tool_update")[0]["status"], "interrupted");
    banc.attends("le message en attente rendu", |b| b.recu("m2") == "cancelled").await;
    assert_eq!((banc.recu("m1").as_str(), banc.statut().await.as_deref()), ("failed", Some("idle")));
    let non_lus = banc.state.threads().lock().await.get("fil").unwrap().extra["messagesNonLus"].clone();
    assert_eq!(non_lus, json!(["m2"]));

    // Le même message pourra repartir vers le serveur suivant.
    let refus: Value = serde_json::from_str(&banc.envoie("trop tard", "m3").await[0]).unwrap();
    assert_eq!((&refus["type"], &refus["clientMessageId"]), (&json!("error"), &json!("m3")));
    assert_eq!((banc.recu("m3"), banc.fournisseur.appels()), (String::new(), 1));
}

/// Une commande qui écrit sans arrêt (26 Mo ici) : l'agent n'attend pas,
/// l'écran reçoit quelques états au lieu d'être noyé, et l'historique garde le
/// dernier.
#[tokio::test(flavor = "multi_thread")]
async fn une_commande_bavarde_ne_noie_ni_l_ecran_ni_l_historique() {
    let etat = |n: usize, status: &str| {
        json!({"kind":"tool_update", "id":"a", "name":"Bash", "status":status,
            "output":format!("{}\nligne {n}", "x".repeat(64 * 1024))})
    };
    let banc = Banc::nouveau(Scripte::nouveau("codex", move |_, req| {
        Box::pin(async move {
            (req.on_event)(json!({"kind":"tool_update", "id":"a", "name":"Bash", "status":"running", "detail":"make"}));
            for n in 0..400 {
                (req.on_event)(etat(n, "running"));
            }
            (req.on_event)(etat(400, "completed"));
            (req.on_event)(json!({"kind":"text", "text":"C'est compilé."}));
            reussi("s1")
        })
    }));
    let mut bus = banc.state.subscribe_bus();
    banc.envoie("compile", "m1").await;
    banc.attends("la fin", |b| b.recu("m1") == "completed").await;

    let mut etats = Vec::new();
    // `try_recv` échoue aussi si le bus a débordé : c'est ce qui coupait la connexion.
    loop {
        match bus.try_recv() {
            Ok(trame) => {
                let trame: Value = serde_json::from_str(&trame).unwrap();
                if trame["event"]["kind"] == "tool_update" {
                    etats.push(trame["event"].clone());
                }
            }
            Err(tokio::sync::broadcast::error::TryRecvError::Empty) => break,
            Err(erreur) => panic!("le bus a débordé : {erreur}"),
        }
    }
    assert!(etats.len() < 40, "{} états envoyés à l'écran", etats.len());
    let dernier = etats.last().unwrap();
    assert_eq!(dernier["status"], "completed");
    assert!(dernier["output"].as_str().unwrap().ends_with("ligne 400"));

    let ecrits: Vec<Value> = banc.evenements("tool_update");
    assert_eq!((ecrits.len(), &ecrits[0]["status"], &ecrits[0]["output"]), (1, &json!("completed"), &dernier["output"]));
    let poids: u64 = std::fs::read_dir(banc._dir.path().join("harness-history")).unwrap()
        .map(|fichier| fichier.unwrap().metadata().unwrap().len()).sum();
    assert!(poids < 1024 * 1024, "{poids} octets d'historique");
}

/// Banc dont l'agent peut se mettre au travail seul, après un premier échange.
async fn banc_autonome(
    scenario: impl Fn(usize, SendRequest) -> Tour + Send + Sync + 'static,
) -> Banc {
    let banc = Banc::nouveau(Scripte::nouveau("codex", scenario));
    banc.state.start_goal_events();
    let mut message = banc.message("bonjour", "m1");
    message["permissionMode"] = json!("default");
    handle_send(&banc.state, &message).await;
    banc.attends("la première réponse", |b| b.recu("m1") == "completed").await;
    banc.au_repos().await;
    banc
}

/// Codex poursuit un objectif, ou compacte, sans qu'aucun message parte. Ce
/// travail est une réponse comme une autre : elle se montre, se garde et finit.
#[tokio::test]
async fn un_travail_commence_seul_devient_une_reponse() {
    let banc = banc_autonome(|rang, req| {
        Box::pin(async move {
            if rang == 1 {
                // Rien à lui remettre : il travaille déjà.
                assert_eq!((req.prompt.as_str(), req.session_id.as_deref()), ("", Some("s1")));
                assert_eq!(req.permission_mode.as_deref(), Some("default"));
            }
            (req.on_event)(json!({"kind":"text","text":format!("réponse {rang}")}));
            (req.on_event)(json!({"kind":"done","ok":true,"result":""}));
            reussi("s1")
        })
    })
    .await;
    let titre = banc.fiche().await.title;
    banc.fournisseur.commence_seul("s1", json!("finir"));
    banc.attends("la suite", |b| b.evenements("done").len() == 2).await;
    banc.au_repos().await;
    // Une ligne dit d'abord pourquoi une réponse vient sans question.
    assert_eq!(banc.recit(), ["> bonjour", "réponse 0", "[done]", "__notice", "réponse 1", "[done]"]);
    let tours: std::collections::HashSet<_> =
        banc.evenements("text").iter().map(|e| e["meta"]["turnId"].to_string()).collect();
    assert_eq!(tours.len(), 2);
    let fiche = banc.fiche().await;
    assert_eq!((fiche.title, fiche.session_id.as_deref(), fiche.status.as_str()), (titre, Some("s1"), "idle"));
    assert!(!fiche.extra["blocksSeededFor"].is_null(), "les instructions d'Atelier repartiraient pour rien");
}

/// Un geste refusé se dit en mots, avec la raison de Codex. La relecture que
/// fait chaque ouverture de la conversation, elle, n'est pas un geste.
#[tokio::test]
async fn un_refus_sur_l_objectif_se_lit_en_mots() {
    let banc = banc_autonome(|_, _| Box::pin(async { reussi("s1") })).await;
    for (geste, attendu) in [
        ("goalGet", None),
        ("goalSet", Some("L'objectif n'a pas changé : ")),
        ("goalClear", Some("L'objectif n'a pas été retiré : ")),
        ("codexCompact", Some("La compaction n'a pas commencé : ")),
    ] {
        let reponses = crate::ws_router::route_ws(&banc.state, &json!({"type":geste, "threadId":"fil"}).to_string()).await;
        let dit = reponses.first().map(|texte| serde_json::from_str::<Value>(texte).unwrap());
        assert_eq!(dit.is_some(), attendu.is_some(), "{geste} : {reponses:?}");
        if let (Some(dit), Some(attendu)) = (dit, attendu) {
            assert_eq!(dit["type"], "error");
            assert!(dit["message"].as_str().unwrap().starts_with(attendu), "{dit}");
        }
    }
}

/// Une réponse qui tourne passe d'abord. Si elle a repris ce travail à son
/// compte, il n'en ouvre pas une autre.
#[tokio::test]
async fn un_travail_commence_seul_attend_la_reponse_en_cours() {
    for repris in [false, true] {
        let fin = Arc::new(Notify::new());
        let attente = fin.clone();
        let banc = banc_autonome(move |rang, req| {
            let attente = attente.clone();
            Box::pin(async move {
                if rang == 1 {
                    attente.notified().await;
                }
                (req.on_event)(json!({"kind":"text","text":format!("réponse {rang}")}));
                (req.on_event)(json!({"kind":"done","ok":true,"result":""}));
                reussi("s1")
            })
        })
        .await;
        banc.envoie("encore", "m2").await;
        banc.attends("le deuxième tour", |b| b.fournisseur.appels() == 2).await;
        banc.fournisseur.commence_seul("s1", json!("finir"));
        tokio::time::sleep(Duration::from_millis(250)).await;
        assert_eq!(banc.fournisseur.appels(), 2, "deux tours en parallèle");
        if repris {
            banc.fournisseur.seul.store(false, Ordering::SeqCst);
        }
        fin.notify_one();
        banc.attends("la fin", |b| b.evenements("done").len() == if repris { 2 } else { 3 }).await;
        tokio::time::sleep(Duration::from_millis(250)).await;
        assert_eq!(banc.fournisseur.appels(), if repris { 2 } else { 3 });
        assert_eq!(banc.fournisseur.tours_en_parallele(), 1);
    }
}

/// Stop vaut aussi pour un travail que personne n'a demandé.
#[tokio::test]
async fn stop_arrete_un_travail_commence_seul() {
    let banc = banc_autonome(|rang, req| {
        Box::pin(async move {
            (req.on_event)(json!({"kind":"text","text":format!("réponse {rang}")}));
            if rang == 1 {
                jusqu_au_stop(&req).await;
                return rate("s1", "interrupted");
            }
            reussi("s1")
        })
    })
    .await;
    banc.fournisseur.commence_seul("s1", json!("finir"));
    banc.attends("la suite", |b| b.recit().contains(&"réponse 1".to_string())).await;
    assert!(banc.state.harness().is_running("fil").await);
    banc.arrete().await;
    banc.au_repos().await;
    let fins = banc.state.journal().materialize("fil");
    assert_eq!(fins.last().unwrap()["stopped"], true, "{fins:?}");
}

/// Une compaction résume la conversation : les instructions d'Atelier n'y sont
/// peut-être plus, elles repartent avec le message suivant.
#[tokio::test]
async fn une_compaction_fait_repartir_les_instructions() {
    let banc = banc_autonome(|rang, req| {
        Box::pin(async move {
            if rang == 1 {
                (req.on_event)(json!({"kind":"tool","name":"__compacted"}));
                (req.on_event)(json!({"kind":"done","ok":true,"result":""}));
            }
            reussi("s1")
        })
    })
    .await;
    assert!(!banc.fiche().await.extra["blocksSeededFor"].is_null());
    banc.fournisseur.commence_seul("s1", Value::Null);
    banc.attends("la compaction", |b| b.recit().contains(&"__compacted".to_string())).await;
    banc.attends("sa fin", |b| b.evenements("done").len() == 2).await;
    banc.au_repos().await;
    let fiche = banc.fiche().await;
    assert!(fiche.extra["blocksSeededFor"].is_null(), "{:?}", fiche.extra);
    assert_eq!(fiche.session_id.as_deref(), Some("s1"));
    assert_eq!(banc.recit(), ["> bonjour", "[done]", "__compacted", "[done]"]);
}

/// La conversation a changé de session, ou n'existe plus : personne ne verrait
/// ce travail, il s'arrête.
#[tokio::test]
async fn un_travail_que_personne_ne_peut_montrer_s_arrete() {
    let arretes = Arc::new(AtomicUsize::new(0));
    let vus = arretes.clone();
    let banc = banc_autonome(move |rang, req| {
        let vus = vus.clone();
        Box::pin(async move {
            if rang == 1 {
                jusqu_au_stop(&req).await;
                (req.on_event)(json!({"kind":"text","text":"perdu"}));
                vus.fetch_add(1, Ordering::SeqCst);
            }
            reussi("s1")
        })
    })
    .await;
    let avant = banc.recit();
    banc.fournisseur.commence_seul("une-autre", json!("finir"));
    banc.attends("l'arrêt", |_| arretes.load(Ordering::SeqCst) == 1).await;
    assert_eq!(banc.recit(), avant);
    assert!(!banc.state.harness().is_running("fil").await);
}
