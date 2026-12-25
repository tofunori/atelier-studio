//! Ce qu'Atelier retient à côté de Zotero : étoiles, articles lus,
//! collections suivies, page où l'on s'est arrêté, annotations du lecteur.
//! Plusieurs processus écrivent ces fichiers : verrou, écriture d'un coup, et
//! un fichier illisible n'est jamais réécrit.

use crate::annots::{self, Atelier};
use crate::copie::{empreinte, hacher};
use atelier_store::durable;
use atelier_store::pdf_annots;
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const FAVORIS: &str = "zotero-favs.json";
pub const LUS: &str = "zotero-read.json";
pub const SUIVI: &str = "zotero-suivi.json";
pub const POSITIONS: &str = "pdf-positions.json";
/// Les fichiers dont dépend ce que montre la bibliothèque.
pub const FICHIERS: [&str; 5] = [FAVORIS, LUS, SUIVI, POSITIONS, pdf_annots::STORE_NAME];

/// Où l'on s'est arrêté dans un PDF.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Position {
    /// Depuis 1.
    pub page: i64,
    pub pages: i64,
    /// Part de la page déjà passée au bord haut de la vue.
    pub y: f64,
    /// Secondes.
    pub when: i64,
}

pub type Empreintes = [Option<(u64, u128, u64)>; 5];

#[derive(Debug, Default, Clone)]
pub struct Marques {
    pub empreintes: Empreintes,
    pub favoris: Arc<BTreeSet<String>>,
    pub lus: Arc<BTreeSet<String>>,
    pub suivies: Arc<BTreeSet<String>>,
    /// Par clé de PDF.
    pub positions: Arc<HashMap<String, Position>>,
    pub annotations: Arc<HashMap<String, Vec<Atelier>>>,
}

pub fn empreintes(app: &Path) -> Empreintes {
    FICHIERS.map(|nom| empreinte(&app.join(nom)))
}

impl Marques {
    /// Relit les seuls fichiers qui ont changé. Un fichier devenu illisible
    /// garde sa dernière lecture bonne : ses étoiles ne disparaissent pas.
    pub fn relire(&self, app: &Path) -> Self {
        let mut neuves = self.clone();
        neuves.empreintes = empreintes(app);
        let change = |i: usize| self.empreintes[i] != neuves.empreintes[i];
        if change(0) {
            mettre(&mut neuves.favoris, liste(&app.join(FAVORIS)));
        }
        if change(1) {
            mettre(&mut neuves.lus, liste(&app.join(LUS)));
        }
        if change(2) {
            mettre(&mut neuves.suivies, liste(&app.join(SUIVI)));
        }
        if change(3) {
            mettre(&mut neuves.positions, positions(app));
        }
        if change(4) {
            let lues = pdf_annots::read(app).map(|store| annots::par_pdf(&store)).map_err(String::from);
            mettre(&mut neuves.annotations, lues);
        }
        neuves
    }

    /// Change avec ce que la bibliothèque montre. Une position bouge à chaque
    /// défilement : seules comptent la page, et l'heure à dix minutes près.
    pub fn marque(&self) -> u64 {
        let mut positions: Vec<_> = self.positions.iter().map(|(cle, p)| (cle, p.page, p.pages, p.when / 600)).collect();
        positions.sort_unstable();
        let [favoris, lus, suivi, _, annotations] = self.empreintes;
        hacher(&(favoris, lus, suivi, annotations, positions))
    }
}

fn mettre<T>(place: &mut Arc<T>, lu: Result<T, String>) {
    match lu {
        Ok(lu) => *place = Arc::new(lu),
        Err(e) => eprintln!("[zotero] {e}"),
    }
}

/// Clés d'un fichier-liste. Absent : aucune ; illisible : erreur.
pub fn liste(chemin: &Path) -> Result<BTreeSet<String>, String> {
    let lues = durable::load_array(chemin).map_err(String::from)?;
    Ok(lues.iter().filter_map(Value::as_str).map(str::to_owned).collect())
}

fn positions(app: &Path) -> Result<HashMap<String, Position>, String> {
    let lues = durable::load_object(&app.join(POSITIONS)).map_err(String::from)?;
    let mut rangees: HashMap<String, Position> = HashMap::new();
    for (rel, p) in lues {
        let (Some(cle), Ok(p)) = (annots::cle_de(&rel), serde_json::from_value::<Position>(p)) else { continue };
        let place = rangees.entry(cle.to_owned()).or_default();
        if p.page > 0 && p.when >= place.when {
            *place = p;
        }
    }
    Ok(rangees)
}

/// `zotero-favs.json` → `zotero-favs.lock`, le nom que prend déjà la galerie.
fn verrouiller(chemin: &Path) -> Result<fs::File, String> {
    let dossier = chemin.parent().unwrap_or(Path::new("."));
    let ouvrir = || {
        fs::create_dir_all(dossier)?;
        let verrou = fs::OpenOptions::new().create(true).truncate(false).write(true).open(chemin.with_extension("lock"))?;
        FileExt::lock_exclusive(&verrou)?;
        Ok(verrou)
    };
    ouvrir().map_err(|e: std::io::Error| format!("{} : {e}", chemin.display()))
}

/// Ajoute ou retire des clés d'un fichier-liste. Rien ne s'écrit si rien ne
/// change, ni si le fichier est illisible.
fn basculer(chemin: &Path, cles: &[String], oui: bool, indente: bool) -> Result<(), String> {
    let _verrou = verrouiller(chemin)?;
    let mut choisies = liste(chemin)?;
    let avant = choisies.len();
    for cle in cles {
        if oui {
            choisies.insert(cle.clone());
        } else {
            choisies.remove(cle);
        }
    }
    if choisies.len() == avant {
        return Ok(());
    }
    if indente { durable::save_json_pretty(chemin, &choisies) } else { durable::save_json_compact(chemin, &choisies) }.map_err(String::from)
}

pub fn etoiler(app: &Path, cles: &[String], oui: bool) -> Result<(), String> {
    basculer(&app.join(FAVORIS), cles, oui, true)
}

pub fn marquer_lus(app: &Path, cles: &[String], oui: bool) -> Result<(), String> {
    basculer(&app.join(LUS), cles, oui, false)
}

/// `collection` : `<bibliothèque>/<CLÉ>`.
pub fn suivre(app: &Path, collection: &str, oui: bool) -> Result<(), String> {
    let valide = collection.split_once('/').is_some_and(|(b, c)| b.parse::<i64>().is_ok() && cle_valide(c));
    if !valide {
        return Err("collection-invalide".into());
    }
    basculer(&app.join(SUIVI), &[collection.to_owned()], oui, false)
}

pub fn cle_valide(cle: &str) -> bool {
    cle.len() == 8 && cle.bytes().all(|c| c.is_ascii_alphanumeric())
}

/// PDF de la bibliothèque désigné par `zotero/<CLÉ>/<fichier.pdf>`.
pub fn rel_valide(rel: &str) -> Option<(&str, &str)> {
    let cle = annots::cle_de(rel)?;
    let fichier = &rel["zotero/".len() + cle.len() + 1..];
    let simple = !fichier.contains(['/', '\\', '\0']) && !matches!(fichier, "" | "." | "..");
    simple.then_some((cle, fichier))
}

pub fn lire_position(app: &Path, rel: &str) -> Result<Option<Position>, String> {
    let lues = durable::load_object(&app.join(POSITIONS)).map_err(String::from)?;
    Ok(lues.get(rel).and_then(|p| serde_json::from_value(p.clone()).ok()).filter(|p: &Position| p.page > 0))
}

pub fn noter_position(app: &Path, rel: &str, position: &Position) -> Result<(), String> {
    if rel_valide(rel).is_none() || position.page < 1 || !position.y.is_finite() {
        return Err("position-invalide".into());
    }
    let chemin: PathBuf = app.join(POSITIONS);
    let _verrou = verrouiller(&chemin)?;
    let mut lues: Map<String, Value> = durable::load_object(&chemin).map_err(String::from)?;
    let propre = Position { y: position.y.clamp(0.0, 1.0), pages: position.pages.max(0), ..position.clone() };
    lues.insert(rel.to_owned(), serde_json::to_value(propre).map_err(|e| e.to_string())?);
    let octets = serde_json::to_vec(&lues).map_err(|e| e.to_string())?;
    // Écrit à chaque arrêt du défilement : pas de sauvegarde du jour.
    durable::write_durable(&chemin, &octets).map_err(|e| e.to_string())
}
