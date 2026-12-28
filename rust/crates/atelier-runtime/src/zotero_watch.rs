//! Guetteur de la bibliothèque : pousse `{"type":"zoteroChanged","revision"}`
//! sur le bus WS quand la base de Zotero ou un fichier d'Atelier dont dépend
//! ce qu'elle montre a changé (étoiles, « lu », annotations, page de reprise,
//! collections suivies). On relit d'abord et on prévient ensuite : la réponse
//! à la demande qui suit est déjà prête.
//!
//! Deux sources de déclenchement :
//! - `notify` (FSEvents sur macOS) : créations, suppressions, renommages ;
//! - un relevé périodique de la taille et de la date des fichiers.
//!   Indispensable sur macOS : Zotero garde `zotero.sqlite` (et, en verrou
//!   exclusif, son `-journal`) ouverts en permanence, et FSEvents ne signale
//!   une écriture qu'à la FERMETURE du descripteur. Sans ce relevé, un article
//!   ajouté dans Zotero n'apparaissait qu'au prochain rechargement manuel.
//!
//! Zotero écrit en rafale (plusieurs touches par opération de métadonnées) :
//! on attend qu'il se taise, avec une attente maximale pour qu'une longue
//! activité (indexation plein texte, synchronisation) n'empêche pas l'article
//! d'apparaître. Atelier écrit d'un coup : son délai est court. Le callback
//! `notify` tourne sur son propre thread ; on le relaie par deux signaux tokio
//! pour ne jamais bloquer le runtime.

use crate::state::AppState;
use crate::ws_router::json_msg;
use atelier_zotero::{marques, Biblio};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use tokio::sync::Notify;
use tokio::task::JoinHandle;
use tokio::time::{Instant, MissedTickBehavior};

const BASE: [&str; 3] = ["zotero.sqlite", "zotero.sqlite-wal", "zotero.sqlite-journal"];
/// Nos fichiers, et les réglages : ils disent où est Zotero.
const ATELIER: [&str; 6] = {
    let [a, b, c, d, e] = marques::FICHIERS;
    [a, b, c, d, e, atelier_integrations::FILE_NAME]
};

/// Réglages du guetteur ; [`WatchConfig::default`] en production, valeurs
/// courtes dans les tests.
#[derive(Clone, Copy, Debug)]
pub struct WatchConfig {
    /// Silence requis après la dernière écriture de Zotero avant de relire.
    pub debounce: Duration,
    /// Délai maximal entre la première écriture d'une rafale et la relecture.
    pub max_wait: Duration,
    /// Le même silence, pour les fichiers d'Atelier.
    pub debounce_atelier: Duration,
    /// Intervalle du relevé taille/date.
    pub poll_every: Duration,
    /// Brancher aussi `notify` (désactivable pour tester le relevé seul).
    pub fs_events: bool,
}

impl Default for WatchConfig {
    fn default() -> Self {
        Self {
            debounce: Duration::from_secs(2),
            max_wait: Duration::from_secs(8),
            debounce_atelier: Duration::from_millis(150),
            poll_every: Duration::from_secs(1),
            fs_events: true,
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Source {
    Zotero,
    Atelier,
}

fn source_de(event: &Event) -> Option<Source> {
    if !matches!(event.kind, EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)) {
        return None;
    }
    event.paths.iter().find_map(|path| {
        let nom = path.file_name()?.to_str()?;
        if BASE.contains(&nom) {
            Some(Source::Zotero)
        } else {
            ATELIER.contains(&nom).then_some(Source::Atelier)
        }
    })
}

// Un seul réveil en attente par source. Même pendant la copie de la base
// on ne garde ni les événements sans rapport, ni leurs chemins.
#[derive(Default)]
struct Signaux {
    zotero: Notify,
    atelier: Notify,
}

impl Signaux {
    fn noter(&self, event: &Event) {
        match source_de(event) {
            Some(Source::Zotero) => self.zotero.notify_one(),
            Some(Source::Atelier) => self.atelier.notify_one(),
            None => {}
        }
    }
}

/// Une seule opération de métadonnées par chemin, aucun fichier ouvert.
/// Un remplacement atomique peut conserver la taille et la date.
type Releve = Result<(SystemTime, u64, u64), std::io::ErrorKind>;

fn releve<const N: usize>(dir: &Path, noms: &[&str; N]) -> [Releve; N] {
    noms.map(|nom| {
        let meta = std::fs::metadata(dir.join(nom)).map_err(|e| e.kind())?;
        #[cfg(unix)]
        let numero = std::os::unix::fs::MetadataExt::ino(&meta);
        #[cfg(not(unix))]
        let numero = 0;
        Ok((meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), meta.len(), numero))
    })
}

/// Une suite d'écritures : on relit quand elle se tait, ou à bout d'attente.
struct Rafale {
    silence: Duration,
    attente: Duration,
    vue: Option<(Instant, Instant)>,
}

impl Rafale {
    fn new(silence: Duration, attente: Duration) -> Self {
        Self { silence, attente, vue: None }
    }

    fn noter(&mut self) {
        let now = Instant::now();
        self.vue = Some((self.vue.map_or(now, |(debut, _)| debut), now));
    }

    fn echeance(&self) -> Option<Instant> {
        self.vue.map(|(debut, fin)| (fin + self.silence).min(debut + self.attente))
    }
}

/// Démarre le guetteur sur le Zotero des réglages, et l'indexation du texte
/// des PDF, qui le suit.
pub fn spawn_zotero_watcher(state: AppState) -> JoinHandle<()> {
    let fond = atelier_zotero::index::Fond::lancer();
    guetter(state, None, WatchConfig::default(), move |biblio| fond.reveiller(biblio))
}

pub fn spawn_zotero_watcher_with(state: AppState, dir: PathBuf, config: WatchConfig) -> JoinHandle<()> {
    guetter(state, Some(dir), config, |_| {})
}

/// Un dossier absent ou un échec de `notify` ne sont pas fatals : le relevé
/// périodique suffit, et voit le dossier apparaître. `relue` est appelée au
/// départ, puis après chaque changement.
fn guetter(state: AppState, fixe: Option<PathBuf>, config: WatchConfig, relue: impl Fn(&Biblio) + Send + 'static) -> JoinHandle<()> {
    let app = state.app_dir().to_path_buf();
    let signaux = Arc::new(Signaux::default());
    let ou_est_zotero = {
        let app = app.clone();
        move || fixe.clone().unwrap_or_else(|| atelier_integrations::Integrations::load_from(&app).zotero_dir())
    };
    let brancher = {
        let app = app.clone();
        let signaux = signaux.clone();
        move |dir: &Path| config.fs_events.then(|| evenements([dir, &app], signaux.clone())).flatten()
    };
    let relever = {
        let app = app.clone();
        move |dir: &Path| (releve(dir, &BASE), releve(&app, &ATELIER))
    };
    let mut dir = ou_est_zotero();
    let mut releves = relever(&dir);
    // Garde les événements ouverts pour la durée de la tâche.
    let mut watcher = brancher(&dir);
    eprintln!("Zotero: guetteur actif sur {}", dir.display());

    tokio::spawn(async move {
        let mut biblio = Biblio::new(&dir, &app);
        // Lue dès le lancement : la première ouverture ne l'attend pas.
        let (mut revision, _) = relire(&biblio).await;
        relue(&biblio);
        let mut poll = tokio::time::interval(config.poll_every);
        poll.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut zotero = Rafale::new(config.debounce, config.max_wait);
        let mut atelier = Rafale::new(config.debounce_atelier, config.max_wait);
        loop {
            let echeance = [zotero.echeance(), atelier.echeance()].into_iter().flatten().min();
            tokio::select! {
                _ = signaux.zotero.notified() => zotero.noter(),
                _ = signaux.atelier.notified() => atelier.noter(),
                _ = poll.tick() => {
                    let vus = relever(&dir);
                    if vus.0 != releves.0 {
                        zotero.noter();
                    }
                    if vus.1 != releves.1 {
                        atelier.noter();
                    }
                    releves = vus;
                }
                _ = sleep_until_opt(echeance) => {
                    let choisi = ou_est_zotero();
                    if choisi != dir {
                        dir = choisi;
                        biblio = Biblio::new(&dir, &app);
                        watcher = brancher(&dir);
                    }
                    let base_ecrite = zotero.vue.take().is_some();
                    atelier.vue = None;
                    // Tout ce qui est écrit jusqu'ici va être relu, et n'en
                    // demande pas une seconde fois.
                    releves = relever(&dir);
                    let (neuve, sure) = relire(&biblio).await;
                    // Illisible : on ne sait pas ce qui a changé, on prévient.
                    if neuve != revision || (base_ecrite && !sure) {
                        state.publish(json_msg(json!({"type": "zoteroChanged", "revision": neuve})));
                        relue(&biblio);
                    }
                    revision = neuve;
                }
            }
            let _ = &watcher;
        }
    })
}

/// La révision d'aujourd'hui, et si la base s'est bien lue.
async fn relire(biblio: &Biblio) -> (String, bool) {
    let biblio = biblio.clone();
    let lue = tokio::task::spawn_blocking(move || {
        let etat = biblio.etat();
        (atelier_zotero::biblio::revision(&etat, &biblio.marques()), etat.erreur.is_none())
    });
    lue.await.unwrap_or_default()
}

async fn sleep_until_opt(deadline: Option<Instant>) {
    match deadline {
        Some(deadline) => tokio::time::sleep_until(deadline).await,
        None => std::future::pending().await,
    }
}

fn evenements(dossiers: [&Path; 2], signaux: Arc<Signaux>) -> Option<RecommendedWatcher> {
    let cree = notify::recommended_watcher(move |event: notify::Result<Event>| {
        if let Ok(event) = event {
            signaux.noter(&event);
        }
    });
    let mut watcher = cree.map_err(|e| eprintln!("Zotero: guetteur sans événements ({e}), relevé seul")).ok()?;
    for dossier in dossiers {
        if let Err(e) = watcher.watch(dossier, RecursiveMode::NonRecursive) {
            eprintln!("Zotero: {} sans événements ({e}), relevé seul", dossier.display());
        }
    }
    Some(watcher)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::AppPaths;
    use serde_json::Value;
    use std::fs;
    use std::time::Duration as StdDuration;
    use tempfile::tempdir;
    use tokio::time::timeout;

    fn test_state(app_dir: PathBuf) -> AppState {
        AppState::new(
            AppPaths::from_app_dir(app_dir),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        )
    }

    fn fast(fs_events: bool) -> WatchConfig {
        WatchConfig {
            debounce: StdDuration::from_millis(200),
            debounce_atelier: StdDuration::from_millis(50),
            max_wait: StdDuration::from_millis(1500),
            poll_every: StdDuration::from_millis(50),
            fs_events,
        }
    }

    #[tokio::test(start_paused = true)]
    async fn une_rafale_ne_retient_qu_un_signal_par_source() {
        let signaux = Signaux::default();
        let creation = |nom: &str| Event::new(EventKind::Create(notify::event::CreateKind::File))
            .add_path(PathBuf::from(nom));
        let base = creation("zotero.sqlite-wal");
        let marque = creation(marques::FAVORIS);
        for _ in 0..10_000 {
            signaux.noter(&base);
            signaux.noter(&marque);
        }
        for signal in [&signaux.zotero, &signaux.atelier] {
            timeout(StdDuration::from_millis(1), signal.notified()).await.unwrap();
            assert!(timeout(StdDuration::from_millis(1), signal.notified()).await.is_err());
        }
    }

    #[test]
    fn une_base_vide_se_distingue_d_un_chemin_inaccessible() {
        let dossier = tempdir().unwrap();
        let base = dossier.path().join(BASE[0]);
        let absent = releve(dossier.path(), &BASE);
        fs::write(&base, []).unwrap();
        let vide = releve(dossier.path(), &BASE);
        assert_ne!(absent, vide);
        assert_eq!(vide[0].unwrap().1, 0);
        let inaccessible = releve(&base, &BASE);
        assert!(inaccessible[0].is_err());
        assert_eq!(inaccessible, releve(&base, &BASE));
    }

    #[cfg(unix)]
    #[test]
    fn detecte_un_remplacement_de_meme_taille_et_meme_date() {
        let dossier = tempdir().unwrap();
        let base = dossier.path().join(BASE[0]);
        let remplacement = dossier.path().join("autre");
        fs::write(&base, b"123").unwrap();
        let avant = releve(dossier.path(), &BASE);
        fs::write(&remplacement, b"456").unwrap();
        fs::File::options().write(true).open(&remplacement).unwrap().set_modified(avant[0].unwrap().0).unwrap();
        fs::rename(remplacement, base).unwrap();
        assert_ne!(avant, releve(dossier.path(), &BASE));
    }

    async fn recv_zotero_changed(
        bus: &mut tokio::sync::broadcast::Receiver<String>,
        wait: StdDuration,
    ) -> bool {
        match timeout(wait, bus.recv()).await {
            Ok(Ok(raw)) => {
                let value: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
                value.get("type").and_then(|v| v.as_str()) == Some("zoteroChanged")
            }
            _ => false,
        }
    }

    /// Horloge virtuelle : une machine qui s'arrête un instant entre deux
    /// écritures couperait la rafale en deux, avec deux publications justes.
    #[tokio::test(start_paused = true)]
    async fn burst_of_wal_writes_publishes_one_zotero_changed() {
        let app_dir = tempdir().unwrap();
        let zotero_dir = tempdir().unwrap();
        let state = test_state(app_dir.path().to_path_buf());
        let mut bus = state.subscribe_bus();

        let _handle =
            spawn_zotero_watcher_with(state.clone(), zotero_dir.path().to_path_buf(), fast(false));

        let wal_path = zotero_dir.path().join("zotero.sqlite-wal");
        for size in 1..=3 {
            tokio::time::sleep(StdDuration::from_millis(30)).await;
            fs::write(&wal_path, "x".repeat(size)).unwrap();
        }

        assert!(
            recv_zotero_changed(&mut bus, StdDuration::from_millis(3000)).await,
            "expected exactly one zoteroChanged after the burst"
        );
        assert!(
            !recv_zotero_changed(&mut bus, StdDuration::from_millis(400)).await,
            "no second zoteroChanged should follow within 400ms"
        );
    }

    /// Le relevé et l'échéance tombent au même instant, dans un ordre tiré au
    /// sort : une écriture arrivée juste avant ne doit pas publier deux fois.
    #[tokio::test(start_paused = true)]
    async fn a_write_just_before_the_publication_needs_no_second_one() {
        let app_dir = tempdir().unwrap();
        let state = test_state(app_dir.path().to_path_buf());
        for _ in 0..20 {
            let zotero_dir = tempdir().unwrap();
            let mut bus = state.subscribe_bus();
            let handle = spawn_zotero_watcher_with(
                state.clone(),
                zotero_dir.path().to_path_buf(),
                fast(false),
            );

            let wal_path = zotero_dir.path().join("zotero.sqlite-wal");
            tokio::time::sleep(StdDuration::from_millis(25)).await;
            fs::write(&wal_path, "x").unwrap(); // vue à 50 ms, échéance à 250
            tokio::time::sleep(StdDuration::from_millis(200)).await;
            fs::write(&wal_path, "xx").unwrap(); // à 225, après le relevé de 200

            assert!(
                recv_zotero_changed(&mut bus, StdDuration::from_millis(3000)).await,
                "both writes must be published"
            );
            assert!(
                !recv_zotero_changed(&mut bus, StdDuration::from_millis(1000)).await,
                "the publication already covers the last write"
            );
            handle.abort();
        }
    }

    /// `notify` seul, sans l'aide du relevé périodique.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_created_file_is_seen_by_fs_events_alone() {
        let app_dir = tempdir().unwrap();
        let zotero_dir = tempdir().unwrap();
        let state = test_state(app_dir.path().to_path_buf());
        let mut bus = state.subscribe_bus();
        let config = WatchConfig {
            poll_every: StdDuration::from_secs(3600),
            ..fast(true)
        };

        let _handle =
            spawn_zotero_watcher_with(state.clone(), zotero_dir.path().to_path_buf(), config);
        fs::write(zotero_dir.path().join("zotero.sqlite-wal"), "wal").unwrap();

        assert!(
            recv_zotero_changed(&mut bus, StdDuration::from_secs(10)).await,
            "a created file must trigger zoteroChanged"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn unrelated_files_are_ignored() {
        let app_dir = tempdir().unwrap();
        let zotero_dir = tempdir().unwrap();
        let state = test_state(app_dir.path().to_path_buf());
        let mut bus = state.subscribe_bus();

        let _handle =
            spawn_zotero_watcher_with(state.clone(), zotero_dir.path().to_path_buf(), fast(true));

        fs::write(zotero_dir.path().join("notes.txt"), "hello").unwrap();
        fs::write(zotero_dir.path().join("zotero.sqlite.bak"), "hello").unwrap();

        assert!(
            !recv_zotero_changed(&mut bus, StdDuration::from_millis(600)).await,
            "unrelated files must not trigger zoteroChanged"
        );
    }

    /// Le cas macOS : Zotero garde `zotero.sqlite` ouvert et FSEvents ne dit
    /// rien avant la fermeture. Le relevé taille/date doit suffire seul.
    #[tokio::test(flavor = "multi_thread")]
    async fn writes_through_a_held_open_file_are_seen_without_fs_events() {
        use std::io::Write;
        let app_dir = tempdir().unwrap();
        let zotero_dir = tempdir().unwrap();
        let db_path = zotero_dir.path().join("zotero.sqlite");
        let mut db = fs::File::create(&db_path).unwrap();
        db.write_all(b"initial").unwrap();
        db.sync_all().unwrap();
        let state = test_state(app_dir.path().to_path_buf());
        let mut bus = state.subscribe_bus();

        let _handle =
            spawn_zotero_watcher_with(state.clone(), zotero_dir.path().to_path_buf(), fast(false));
        tokio::time::sleep(StdDuration::from_millis(150)).await;
        assert!(
            !recv_zotero_changed(&mut bus, StdDuration::from_millis(400)).await,
            "an untouched database must not trigger zoteroChanged"
        );

        db.write_all(b" + new item").unwrap();
        db.sync_all().unwrap();

        assert!(
            recv_zotero_changed(&mut bus, StdDuration::from_millis(3000)).await,
            "a write through the open handle must trigger zoteroChanged"
        );
        drop(db);
    }

    /// Une activité continue (indexation plein texte, synchro) repousse le
    /// débounce indéfiniment : l'attente maximale force quand même la
    /// publication.
    #[tokio::test(flavor = "multi_thread")]
    async fn continuous_writes_still_publish_after_max_wait() {
        let app_dir = tempdir().unwrap();
        let zotero_dir = tempdir().unwrap();
        let state = test_state(app_dir.path().to_path_buf());
        let mut bus = state.subscribe_bus();

        let _handle =
            spawn_zotero_watcher_with(state.clone(), zotero_dir.path().to_path_buf(), fast(false));

        let db_path = zotero_dir.path().join("zotero.sqlite");
        let writer = tokio::spawn(async move {
            for i in 0..60 {
                fs::write(&db_path, format!("write-{i}")).unwrap();
                tokio::time::sleep(StdDuration::from_millis(100)).await;
            }
        });

        assert!(
            recv_zotero_changed(&mut bus, StdDuration::from_millis(3000)).await,
            "max_wait must publish while writes keep coming"
        );
        writer.abort();
    }

    /// Zotero installé après le lancement : la bibliothèque apparaît seule.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_missing_dir_is_seen_when_it_appears() {
        let dir = tempdir().unwrap();
        let state = test_state(dir.path().join("app"));
        let mut bus = state.subscribe_bus();
        let _handle = spawn_zotero_watcher_with(state, dir.path().join("Zotero"), fast(true));
        tokio::time::sleep(StdDuration::from_millis(200)).await;
        let _base = atelier_zotero::essai::bibliotheque(&dir.path().join("Zotero"));
        assert!(recv_zotero_changed(&mut bus, StdDuration::from_secs(5)).await);
    }

    /// Le dossier choisi dans les réglages se suit sans relancer l'app.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_new_zotero_folder_in_the_settings_is_followed() {
        let dir = tempdir().unwrap();
        let app = dir.path().join("app");
        let base = atelier_zotero::essai::bibliotheque(&dir.path().join("Ailleurs"));
        let regler = |zotero: &Path| fs::write(app.join("integrations.json"), json!({"version": 1, "zoteroDir": zotero}).to_string()).unwrap();
        let state = test_state(app.clone());
        fs::create_dir_all(&app).unwrap();
        regler(&dir.path().join("rien"));
        let mut bus = state.subscribe_bus();
        let _handle = guetter(state, None, fast(true), |_| {});
        tokio::time::sleep(StdDuration::from_millis(200)).await;
        regler(&base.dossier);
        assert!(recv_zotero_changed(&mut bus, StdDuration::from_secs(5)).await);
        base.notice("journalArticle", "NOUVELLE", &[("title", "Ajoutée")]);
        assert!(recv_zotero_changed(&mut bus, StdDuration::from_secs(5)).await);
    }

    /// Une étoile posée par la galerie, une annotation du lecteur : la
    /// révision poussée est celle que rendra la bibliothèque.
    #[tokio::test(flavor = "multi_thread")]
    async fn atelier_files_publish_the_revision_only_when_they_change_it() {
        let dir = tempdir().unwrap();
        let app = dir.path().join("app");
        let base = atelier_zotero::essai::bibliotheque(&dir.path().join("Zotero"));
        let state = test_state(app.clone());
        fs::create_dir_all(&app).unwrap();
        let mut bus = state.subscribe_bus();
        let _handle = spawn_zotero_watcher_with(state, base.dossier.clone(), fast(true));
        tokio::time::sleep(StdDuration::from_millis(400)).await;
        fs::write(app.join("threads.json"), "[]").unwrap();
        assert!(!recv_zotero_changed(&mut bus, StdDuration::from_millis(400)).await, "ce fichier ne la regarde pas");

        marques::etoiler(&app, &["REGEL022".into()], true).unwrap();
        let recu = timeout(StdDuration::from_secs(3), bus.recv()).await.unwrap().unwrap();
        let recu: Value = serde_json::from_str(&recu).unwrap();
        assert_eq!(recu, json!({"type": "zoteroChanged", "revision": Biblio::new(&base.dossier, &app).revision()}));
        // Réécrit à l'identique : rien n'a changé pour qui regarde.
        let position = marques::Position { page: 4, pages: 9, y: 0.1, when: 1_800_000_000 };
        marques::noter_position(&app, "zotero/PDFREGEL/a.pdf", &position).unwrap();
        assert!(recv_zotero_changed(&mut bus, StdDuration::from_secs(3)).await);
        marques::noter_position(&app, "zotero/PDFREGEL/a.pdf", &marques::Position { y: 0.6, ..position }).unwrap();
        assert!(!recv_zotero_changed(&mut bus, StdDuration::from_millis(600)).await, "même page : un défilement ne recharge rien");
    }
}
