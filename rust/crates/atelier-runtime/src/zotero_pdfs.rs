//! Les PDF qui manquent : la Bibliothèque les demande, Zotero les cherche.
//!
//! Zotero n'offre à aucune autre app sa commande « Trouver le texte
//! intégral ». Une petite extension (`zotero-extension/`) l'ouvre sur son
//! serveur local ; ce module la donne à installer, lui passe les références
//! sans PDF, suit la recherche et la pousse à l'interface (`zoteroPdfsState`).
//! La liste finale survit à une relance, jusqu'à ce qu'on l'écarte.

use crate::state::AppState;
use crate::ws_dispatch::blocking;
use crate::ws_router::json_msg;
use atelier_store::durable;
use atelier_zotero::Biblio;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

const ADRESSE: &str = "http://127.0.0.1:23119/atelier/pdfs";
const FICHIER: &str = "zotero-pdfs.json";
/// Le nom qu'on voit dans le Finder ou le gestionnaire de fichiers.
const PAQUET: &str = "Atelier pour Zotero.xpi";
const MANIFESTE: &str = include_str!("../../../../zotero-extension/manifest.json");
const EXTENSION: [(&str, &str); 3] = [
    ("manifest.json", MANIFESTE),
    ("bootstrap.js", include_str!("../../../../zotero-extension/bootstrap.js")),
    ("icon.svg", include_str!("../../../../zotero-extension/icon.svg")),
];
const RELEVE: Duration = Duration::from_millis(800);
/// Relevés manqués de suite : Zotero est fermé.
const SILENCES: u32 = 10;
/// Le temps d'installer l'extension.
const INSTALLATION: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Etat {
    Running,
    Done,
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Recherche {
    run: String,
    /// Les références cherchées (`itemID` de Zotero), et le lieu d'où elles viennent.
    ids: Vec<i64>,
    place: String,
    state: Etat,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    current: Option<i64>,
    found: Vec<i64>,
    missed: Vec<i64>,
}

/// Ce que dit l'extension. Sans recherche : `state` vaut « idle ».
#[derive(Debug, Deserialize)]
struct Rapport {
    version: String,
    #[serde(default)]
    run: Option<String>,
    state: String,
    #[serde(default)]
    current: Option<i64>,
    #[serde(default)]
    found: Vec<i64>,
    #[serde(default)]
    missed: Vec<i64>,
}

#[derive(Debug, Clone, Serialize)]
struct Reference {
    id: i64,
    library: i64,
    key: String,
}

#[derive(Debug, PartialEq)]
enum Panne {
    /// Rien ne répond : Zotero est fermé.
    Ferme,
    /// Zotero répond, mais pas l'extension, ou une trop ancienne.
    Absente,
}

impl Panne {
    fn code(&self) -> &'static str {
        match self {
            Self::Ferme => "zotero-off",
            Self::Absente => "extension",
        }
    }
}

/// La recherche en cours ou finie. Une seule à la fois.
#[derive(Default)]
pub(crate) struct Pdfs {
    recherche: Mutex<Option<Recherche>>,
    /// Change à chaque geste : une attente ou un suivi d'avant s'arrête.
    tour: AtomicU64,
    adresse: OnceLock<String>,
}

impl Pdfs {
    fn adresse(&self) -> &str {
        self.adresse.get_or_init(|| ADRESSE.to_owned())
    }

    fn courante(&self) -> Option<Recherche> {
        self.recherche.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn nouveau_tour(&self) -> u64 {
        self.tour.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn est_au_tour(&self, tour: u64) -> bool {
        self.tour.load(Ordering::SeqCst) == tour
    }
}

/// `{ids, place, setup?}` commence ; `{stop}` arrête ; `{forget}` écarte la
/// liste ; sans rien, redit où l'on en est.
pub(crate) async fn demander(state: &AppState, msg: &Value) -> Value {
    let oui = |champ: &str| msg.get(champ).and_then(Value::as_bool).unwrap_or(false);
    if oui("stop") {
        arreter(state).await;
    } else if oui("forget") {
        state.pdfs().nouveau_tour();
        poser(state, None);
    } else if let Some(ids) = msg.get("ids").and_then(Value::as_array) {
        let ids = ids.iter().filter_map(Value::as_i64).collect();
        let place = msg.get("place").and_then(Value::as_str).unwrap_or("all").to_owned();
        return match commencer(state, ids, place, oui("setup")).await {
            Ok(None) => json!({"ok": true}),
            Ok(Some(fichier)) => json!({"ok": true, "file": fichier}),
            Err(error) => json!({"ok": false, "error": error}),
        };
    } else {
        pousser(state, state.pdfs().courante().as_ref());
    }
    json!({"ok": true})
}

/// Au lancement : la liste d'avant, et le suivi d'une recherche qui court
/// encore dans Zotero.
pub(crate) fn reprendre(state: &AppState) {
    let lue = durable::load_typed::<Recherche>(&state.app_dir().join(FICHIER));
    let Some(recherche) = lue.unwrap_or_else(|e| {
        tracing::warn!(%e, "recherche de PDF illisible");
        None
    }) else {
        return;
    };
    let court = recherche.state == Etat::Running;
    *state.pdfs().recherche.lock().unwrap_or_else(|e| e.into_inner()) = Some(recherche);
    if court {
        suivre(state.clone(), state.pdfs().nouveau_tour());
    }
}

/// Rend le fichier de l'extension quand il faut d'abord l'installer.
async fn commencer(state: &AppState, ids: HashSet<i64>, place: String, installer: bool) -> Result<Option<PathBuf>, String> {
    let app = state.app_dir().to_path_buf();
    let references = blocking(move || sans_pdf(&Biblio::reglee(&app), &ids)).await.map_err(|e| e.to_string())??;
    if references.is_empty() {
        return Err("rien-a-chercher".into());
    }
    let tour = state.pdfs().nouveau_tour();
    match lire(state.pdfs().adresse()).await {
        Ok(_) => lancer(state, tour, references, place).await.map(|()| None).map_err(|e| e.code().into()),
        Err(_) if installer => {
            let fichier = empaqueter(state.app_dir()).map_err(|e| e.to_string())?;
            let state = state.clone();
            tokio::spawn(async move {
                let fin = tokio::time::Instant::now() + INSTALLATION;
                while state.pdfs().est_au_tour(tour) && tokio::time::Instant::now() < fin {
                    if lire(state.pdfs().adresse()).await.is_ok() {
                        let _ = lancer(&state, tour, references, place).await;
                        return;
                    }
                    tokio::time::sleep(RELEVE).await;
                }
            });
            Ok(Some(fichier))
        }
        Err(panne) => Err(panne.code().into()),
    }
}

/// Celles de ces références qui n'ont pas de PDF qui s'ouvre, dans l'ordre de
/// la bibliothèque : les derniers ajouts d'abord.
fn sans_pdf(biblio: &Biblio, ids: &HashSet<i64>) -> Result<Vec<Reference>, String> {
    let catalogue = biblio.catalogue().map_err(|e| e.code().to_owned())?;
    let voulues = catalogue.notices.iter().filter(|n| ids.contains(&n.id) && !n.pdfs().any(|p| biblio.ouvrable(p)));
    Ok(voulues.map(|n| Reference { id: n.id, library: n.bibliotheque, key: n.cle.clone() }).collect())
}

async fn lancer(state: &AppState, tour: u64, references: Vec<Reference>, place: String) -> Result<(), Panne> {
    let run = uuid::Uuid::new_v4().to_string();
    let rapport = envoyer(state.pdfs().adresse(), &json!({"run": run, "items": references})).await?;
    // Arrêtée ou relancée pendant l'envoi : Zotero ne doit pas chercher seul.
    if !state.pdfs().est_au_tour(tour) {
        let _ = envoyer(state.pdfs().adresse(), &json!({"stop": true})).await;
        return Ok(());
    }
    let ids = references.iter().map(|r| r.id).collect();
    let mut recherche = Recherche { run, ids, place, state: Etat::Running, current: None, found: vec![], missed: vec![] };
    recherche.noter(rapport);
    poser(state, Some(recherche));
    suivre(state.clone(), tour);
    Ok(())
}

async fn arreter(state: &AppState) {
    state.pdfs().nouveau_tour();
    let Some(mut recherche) = state.pdfs().courante().filter(|r| r.state == Etat::Running) else { return };
    if let Ok(rapport) = envoyer(state.pdfs().adresse(), &json!({"stop": true})).await {
        recherche.noter(rapport);
    }
    recherche.finir(Etat::Stopped);
    poser(state, Some(recherche));
}

impl Recherche {
    /// `false` : Zotero ne connaît plus cette recherche (il a été relancé).
    fn noter(&mut self, rapport: Rapport) -> bool {
        if rapport.run.as_deref() != Some(&self.run) {
            return false;
        }
        self.state = match rapport.state.as_str() {
            "running" => Etat::Running,
            "done" => Etat::Done,
            _ => Etat::Stopped,
        };
        self.current = rapport.current;
        self.found = rapport.found;
        self.missed = rapport.missed;
        true
    }

    fn finir(&mut self, etat: Etat) {
        if self.state == Etat::Running {
            self.state = etat;
        }
        self.current = None;
    }
}

fn suivre(state: AppState, tour: u64) {
    tokio::spawn(async move {
        let mut silences = 0;
        loop {
            tokio::time::sleep(RELEVE).await;
            let rapport = lire(state.pdfs().adresse()).await;
            let Some(avant) = state.pdfs().courante().filter(|_| state.pdfs().est_au_tour(tour)) else { return };
            let mut recherche = avant.clone();
            match rapport {
                Ok(rapport) => {
                    silences = 0;
                    if !recherche.noter(rapport) {
                        recherche.finir(Etat::Stopped);
                    }
                }
                Err(_) if silences + 1 < SILENCES => silences += 1,
                Err(_) => recherche.finir(Etat::Stopped),
            }
            if recherche == avant {
                continue;
            }
            let finie = recherche.state != Etat::Running;
            if finie {
                poser(&state, Some(recherche));
                return;
            }
            pousser(&state, Some(&recherche));
            *state.pdfs().recherche.lock().unwrap_or_else(|e| e.into_inner()) = Some(recherche);
        }
    });
}

/// Retient la recherche, l'écrit, et la dit à l'interface. En chemin, seul le
/// début et la fin s'écrivent : l'extension garde le reste.
fn poser(state: &AppState, recherche: Option<Recherche>) {
    let fichier = state.app_dir().join(FICHIER);
    let ecrit = match &recherche {
        Some(recherche) => durable::save_json_compact(&fichier, recherche).map_err(|e| e.to_string()),
        None => match std::fs::remove_file(&fichier) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        },
    };
    if let Err(error) = ecrit {
        tracing::warn!(%error, "recherche de PDF non enregistrée");
    }
    pousser(state, recherche.as_ref());
    *state.pdfs().recherche.lock().unwrap_or_else(|e| e.into_inner()) = recherche;
}

fn pousser(state: &AppState, recherche: Option<&Recherche>) {
    state.publish(json_msg(json!({"type": "zoteroPdfsState", "search": recherche})));
}

// ---- l'extension ------------------------------------------------------------

fn version(texte: &str) -> Vec<u32> {
    texte.split('.').map(|n| n.parse().unwrap_or(0)).collect()
}

fn version_livree() -> &'static str {
    static LIVREE: OnceLock<String> = OnceLock::new();
    LIVREE.get_or_init(|| {
        let manifeste: Value = serde_json::from_str(MANIFESTE).unwrap_or_default();
        manifeste["version"].as_str().unwrap_or_default().to_owned()
    })
}

async fn lire(adresse: &str) -> Result<Rapport, Panne> {
    reponse(client().get(adresse)).await
}

async fn envoyer(adresse: &str, corps: &Value) -> Result<Rapport, Panne> {
    reponse(client().post(adresse).json(corps)).await
}

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        // Zotero est ici : ni mandataire, ni connexion gardée (il n'en garde pas).
        let bati = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(5)).pool_max_idle_per_host(0).build();
        bati.unwrap_or_default()
    })
}

async fn reponse(demande: reqwest::RequestBuilder) -> Result<Rapport, Panne> {
    let reponse = demande.send().await.map_err(|_| Panne::Ferme)?;
    let rapport: Rapport = reponse.error_for_status().map_err(|_| Panne::Absente)?.json().await.map_err(|_| Panne::Absente)?;
    if version(&rapport.version) < version(version_livree()) {
        return Err(Panne::Absente);
    }
    Ok(rapport)
}

/// Écrit l'extension à installer, et rend son chemin.
fn empaqueter(app: &Path) -> Result<PathBuf, Box<dyn std::error::Error>> {
    let mut paquet = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (nom, contenu) in EXTENSION {
        paquet.start_file(nom, zip::write::SimpleFileOptions::default())?;
        paquet.write_all(contenu.as_bytes())?;
    }
    let fichier = app.join(PAQUET);
    durable::save(&fichier, &paquet.finish()?.into_inner())?;
    Ok(fichier)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::AppPaths;
    use axum::http::StatusCode;
    use axum::{extract::State, routing::get, Json, Router};
    use std::sync::Arc;
    use tempfile::{tempdir, TempDir};
    use tokio::sync::broadcast::Receiver;

    /// Un faux Zotero : `None` tant que l'extension n'y est pas.
    type Extension = Arc<Mutex<Option<Value>>>;

    struct Essai {
        state: AppState,
        zotero: Extension,
        /// Ce que l'extension a reçu.
        recu: Arc<Mutex<Vec<Value>>>,
        bus: Receiver<String>,
        /// Sans PDF ; la dernière en a un.
        ids: Vec<i64>,
        _dossier: TempDir,
    }

    async fn essai(extension: Option<Value>) -> Essai {
        let dossier = tempdir().unwrap();
        let base = atelier_zotero::essai::bibliotheque(&dossier.path().join("Zotero"));
        let id = |cle: &str| -> i64 { base.db.query_row("SELECT itemID FROM items WHERE key = ? AND libraryID = 1", [cle], |r| r.get(0)).unwrap() };
        let ids = ["LIVREDIR", "RAPPORT1", "RETIREE1", "REGEL022"].map(id).to_vec();
        let app = dossier.path().join("app");
        std::fs::create_dir_all(&app).unwrap();
        std::fs::write(app.join("integrations.json"), json!({"version": 1, "zoteroDir": base.dossier}).to_string()).unwrap();
        let state = AppState::new(AppPaths::from_app_dir(app), None, "t".into(), "0.1.0".into(), "h".into(), "/tmp".into());

        let zotero: Extension = Arc::new(Mutex::new(extension));
        let recu = Arc::new(Mutex::new(Vec::new()));
        type Zotero = (Extension, Arc<Mutex<Vec<Value>>>);
        let dire = |(zotero, _): &Zotero| zotero.lock().unwrap().clone().map(Json).ok_or(StatusCode::NOT_FOUND);
        let router = Router::new()
            .route(
                "/atelier/pdfs",
                get(move |State(z): State<Zotero>| async move { dire(&z) }).post(move |State(z): State<Zotero>, Json(corps): Json<Value>| async move {
                    if let Some(rapport) = z.0.lock().unwrap().as_mut() {
                        if corps["stop"] == true {
                            rapport["state"] = json!("stopped");
                        } else {
                            *rapport = rapport_de(&corps["run"], "running", &[], &[]);
                        }
                    }
                    z.1.lock().unwrap().push(corps);
                    dire(&z)
                }),
            )
            .with_state((zotero.clone(), recu.clone()));
        let ecoute = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        state.pdfs().adresse.set(format!("http://{}/atelier/pdfs", ecoute.local_addr().unwrap())).unwrap();
        tokio::spawn(async move { axum::serve(ecoute, router).await });
        let bus = state.subscribe_bus();
        Essai { state, zotero, recu, bus, ids, _dossier: dossier }
    }

    fn rapport_de(run: &Value, etat: &str, found: &[i64], missed: &[i64]) -> Value {
        json!({"version": version_livree(), "run": run, "state": etat, "current": null, "found": found, "missed": missed})
    }

    fn repos() -> Option<Value> {
        Some(json!({"version": version_livree(), "state": "idle"}))
    }

    impl Essai {
        async fn demander(&self, msg: Value) -> Value {
            demander(&self.state, &msg).await
        }

        async fn chercher(&self) -> Value {
            self.demander(json!({"ids": self.ids, "place": "collection:3"})).await
        }

        /// L'état poussé ensuite, quand il est comme voulu.
        async fn attendre(&mut self, voulu: impl Fn(&Value) -> bool) -> Value {
            let attente = tokio::time::timeout(Duration::from_secs(20), async {
                loop {
                    let message: Value = serde_json::from_str(&self.bus.recv().await.unwrap()).unwrap();
                    if message["type"] == "zoteroPdfsState" && voulu(&message["search"]) {
                        return message["search"].clone();
                    }
                }
            });
            attente.await.expect("état attendu")
        }

        /// Zotero avance dans la recherche qu'il a reçue.
        fn avancer(&self, etat: &str, found: &[i64], missed: &[i64]) {
            let run = self.recu.lock().unwrap().iter().rev().find(|r| !r["run"].is_null()).unwrap()["run"].clone();
            *self.zotero.lock().unwrap() = Some(rapport_de(&run, etat, found, missed));
        }
    }

    #[tokio::test]
    async fn only_references_without_a_pdf_are_sent_and_the_list_survives_a_restart() {
        let mut e = essai(repos()).await;
        assert_eq!(e.chercher().await, json!({"ok": true}));
        let envoi = e.recu.lock().unwrap()[0].clone();
        let mut cles: Vec<&str> = envoi["items"].as_array().unwrap().iter().map(|r| r["key"].as_str().unwrap()).collect();
        cles.sort_unstable();
        assert_eq!(cles, ["LIVREDIR", "RAPPORT1", "RETIREE1"], "REGEL022 a déjà le sien");
        assert_eq!(envoi["items"][0]["library"], 1);
        let debut = e.attendre(|s| s["state"] == "running").await;
        assert_eq!((&debut["place"], debut["ids"].as_array().unwrap().len()), (&json!("collection:3"), 3));

        let (a, b, c) = (e.ids[0], e.ids[1], e.ids[2]);
        e.avancer("running", &[a], &[]);
        e.attendre(|s| s["found"] == json!([a])).await;
        e.avancer("done", &[a], &[b, c]);
        let fin = e.attendre(|s| s["state"] == "done").await;
        assert_eq!(fin["missed"], json!([b, c]));

        // Relancé : la liste est là, sans rien redemander à Zotero.
        let neuf = AppState::new(AppPaths::from_app_dir(e.state.app_dir().to_path_buf()), None, "t".into(), "0.1.0".into(), "h".into(), "/tmp".into());
        reprendre(&neuf);
        assert_eq!(json!(neuf.pdfs().courante()), fin);
        demander(&neuf, &json!({"forget": true})).await;
        assert!(!neuf.app_dir().join(FICHIER).exists());
    }

    #[tokio::test]
    async fn stopping_tells_zotero_and_keeps_what_was_found() {
        let mut e = essai(repos()).await;
        e.chercher().await;
        e.avancer("running", &[e.ids[0]], &[]);
        assert_eq!(e.demander(json!({"stop": true})).await, json!({"ok": true}));
        assert_eq!(e.recu.lock().unwrap().last().unwrap(), &json!({"stop": true}));
        let fin = e.attendre(|s| s["state"] == "stopped").await;
        assert_eq!(fin["found"], json!([e.ids[0]]));
    }

    #[tokio::test]
    async fn a_zotero_restarted_midway_stops_the_search() {
        let mut e = essai(repos()).await;
        e.chercher().await;
        e.avancer("running", &[e.ids[0]], &[]);
        let trouvee = json!([e.ids[0]]);
        e.attendre(|s| s["found"] == trouvee).await;
        *e.zotero.lock().unwrap() = repos();
        let fin = e.attendre(|s| s["state"] == "stopped").await;
        assert_eq!(fin["found"], trouvee);
    }

    #[tokio::test]
    async fn without_the_extension_it_is_handed_over_then_the_search_starts_by_itself() {
        let mut e = essai(None).await;
        assert_eq!(e.chercher().await, json!({"ok": false, "error": "extension"}));
        let reponse = e.demander(json!({"ids": e.ids, "place": "all", "setup": true})).await;
        let fichier = PathBuf::from(reponse["file"].as_str().unwrap());
        assert_eq!(fichier, e.state.app_dir().join(PAQUET));
        let mut paquet = zip::ZipArchive::new(std::fs::File::open(fichier).unwrap()).unwrap();
        let mut manifeste = String::new();
        std::io::Read::read_to_string(&mut paquet.by_name("manifest.json").unwrap(), &mut manifeste).unwrap();
        assert_eq!((paquet.len(), manifeste.as_str()), (3, MANIFESTE));

        // Une version d'avant ne suffit pas.
        *e.zotero.lock().unwrap() = Some(json!({"version": "0.9.12", "state": "idle"}));
        tokio::time::sleep(RELEVE * 2).await;
        assert!(e.recu.lock().unwrap().is_empty());
        *e.zotero.lock().unwrap() = repos();
        e.attendre(|s| s["state"] == "running").await;
    }

    #[tokio::test]
    async fn closing_the_setup_window_gives_up_waiting() {
        let e = essai(None).await;
        e.demander(json!({"ids": e.ids, "place": "all", "setup": true})).await;
        e.demander(json!({"stop": true})).await;
        *e.zotero.lock().unwrap() = repos();
        tokio::time::sleep(RELEVE * 3).await;
        assert!(e.recu.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_closed_zotero_and_an_empty_request_are_told() {
        let e = essai(repos()).await;
        assert_eq!(e.demander(json!({"ids": [e.ids[3]], "place": "all"})).await["error"], "rien-a-chercher");
        let ferme = AppState::new(AppPaths::from_app_dir(e.state.app_dir().to_path_buf()), None, "t".into(), "0.1.0".into(), "h".into(), "/tmp".into());
        // Un port pris puis rendu : personne n'y répond.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        ferme.pdfs().adresse.set(format!("http://127.0.0.1:{port}/atelier/pdfs")).unwrap();
        assert_eq!(demander(&ferme, &json!({"ids": e.ids, "place": "all"})).await["error"], "zotero-off");
    }

    #[test]
    fn versions_compare_as_numbers() {
        assert!(version("1.10.0") > version("1.9.3"));
        assert!(!version_livree().is_empty());
    }
}
