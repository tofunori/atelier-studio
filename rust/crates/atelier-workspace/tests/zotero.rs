//! Les anciens lecteurs (palette « @ », iPhone, Word) sur la base d'essai
//! commune. Un seul exécutable : `ATELIER_ZOTERO_DIR` vaut pour tout le
//! processus.

use atelier_workspace::{
    zotero_collections, zotero_item_for_pdf_path, zotero_load_favs, zotero_notices, zotero_search, zotero_toggle_fav,
};
use atelier_zotero::essai::{self, Base};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

static SEUL: Mutex<()> = Mutex::new(());

struct Essai {
    _seul: MutexGuard<'static, ()>,
    dossier: tempfile::TempDir,
    base: Base,
}

impl Essai {
    fn app(&self) -> PathBuf {
        self.dossier.path().join("app")
    }

    fn chercher(&self, q: &str) -> Vec<Value> {
        zotero_search(&self.app(), q, None, None, 5000).unwrap()
    }
}

fn essai() -> Essai {
    let seul = SEUL.lock().unwrap_or_else(|e| e.into_inner());
    let dossier = tempfile::tempdir().unwrap();
    let base = essai::bibliotheque(&dossier.path().join("Zotero"));
    std::fs::create_dir_all(dossier.path().join("app")).unwrap();
    std::env::set_var("ATELIER_ZOTERO_DIR", &base.dossier);
    Essai { _seul: seul, dossier, base }
}

fn notice<'a>(items: &'a [Value], titre: &str) -> &'a Value {
    items.iter().find(|i| i["title"] == titre).unwrap_or(&Value::Null)
}

/// La forme exacte que lisent la palette, l'iPhone et le Word.
#[test]
fn la_forme_du_json_ne_bouge_pas() {
    let e = essai();
    let items = e.chercher("cold firn");
    assert_eq!(items, [json!({
        "key": "REGEL022", "dateAdded": "2026-03-01 10:00:00", "title": "Refreezing of meltwater in a cold firn pack",
        "creators": "Solberg, Nakamura", "year": "2022", "publication": "Journal of Invented Glaciology", "doi": "10.5555/regel.2022",
        "abstract": "Firn retains part of the summer melt.", "tags": ["à citer", "Firn"], "hasPdf": true,
        "pdfKey": "PDFREGEL", "pdfFile": "Solberg et Nakamura - 2022 - Refreezing.pdf"
    })]);
    let vide = notice(&e.chercher(""), "Impossible melt rates").clone();
    assert_eq!(vide["pdfKey"], Value::Null);
    assert_eq!((&vide["hasPdf"], &vide["doi"], &vide["abstract"], &vide["creators"], &vide["tags"]), (&json!(false), &json!(""), &json!(""), &json!(""), &json!([])));
    assert_eq!(zotero_collections(&e.app()).unwrap()[0], json!({"id": 2, "name": "Firn", "parent": 1}));
}

#[test]
fn le_pdf_jete_ne_s_ouvre_plus() {
    let e = essai();
    assert_eq!(notice(&e.chercher("albedo"), "Albedo of bare ice under dust")["pdfKey"], "PDFALBED");
    assert_eq!(notice(&e.chercher("firn"), "Refreezing of meltwater in a cold firn pack")["pdfKey"], "PDFREGEL");
}

#[test]
fn source_directeurs_et_annee() {
    let e = essai();
    let items = e.chercher("");
    let livre = notice(&items, "Handbook of invented glaciers");
    assert_eq!((&livre["publication"], &livre["year"], &livre["creators"]), (&json!("Exemple University Press"), &json!(""), &json!("MacLeod, Fischer")));
    assert_eq!(notice(&items, "Neige et poussière")["publication"], "Université d'Exemple");
    assert_eq!(notice(&items, "Nouvelle d'un flux"), &Value::Null, "un flux RSS n'est pas la bibliothèque");
    assert_eq!(notice(&items, "Notice jetée"), &Value::Null);
}

#[test]
fn collections_effacees_et_filtres() {
    let e = essai();
    let noms: Vec<String> = zotero_collections(&e.app()).unwrap().iter().map(|c| c["name"].as_str().unwrap().to_owned()).collect();
    assert_eq!(noms, ["Firn", "Lectures du labo", "Neige"]);
    let cles = |collection, tag| -> Vec<String> {
        let v = zotero_search(&e.app(), "", collection, tag, 50).unwrap();
        v.iter().map(|i| i["key"].as_str().unwrap().to_owned()).collect()
    };
    assert_eq!(cles(Some(1), None), ["REGEL022"]);
    assert_eq!(cles(None, Some("Firn")), ["REGEL022"]);
    assert!(cles(Some(99), None).is_empty());
    assert_eq!(zotero_search(&e.app(), "", None, None, 2).unwrap().len(), 2);
}

/// Une vieille base n'a pas `deletedCollections` : elle s'ouvrait quand même
/// dans Zotero.
#[test]
fn table_absente() {
    let e = essai();
    e.base.executer("DROP TABLE deletedCollections; DROP TABLE retractedItems;");
    assert_eq!(zotero_collections(&e.app()).unwrap().len(), 5);
}

/// Au-delà de 5 000 références, les plus anciennes n'étaient jamais lues.
#[test]
fn la_recherche_voit_toute_la_bibliotheque() {
    let e = essai();
    e.base.executer("BEGIN");
    for i in 0..5010 {
        e.base.notice("book", &format!("GROS{i:04}"), &[]);
    }
    e.base.executer("UPDATE items SET dateModified = '1990-01-01 00:00:00' WHERE key = 'REGEL022'; COMMIT");
    assert_eq!(notice(&e.chercher("cold firn"), "Refreezing of meltwater in a cold firn pack")["key"], "REGEL022");
}

#[test]
fn etoiles() {
    let e = essai();
    let app = e.app();
    assert!(zotero_toggle_fav(&app, "REGEL022", true).unwrap());
    assert!(zotero_load_favs(&app).contains("REGEL022"));
    assert_eq!(zotero_toggle_fav(&app, "INCONNUE", true).unwrap_err(), "item-introuvable");
    assert_eq!(zotero_toggle_fav(&app, "PDFREGEL", true).unwrap_err(), "item-introuvable");
    assert_eq!(zotero_toggle_fav(&app, "CORBEIL1", true).unwrap_err(), "item-introuvable");
    assert_eq!(zotero_toggle_fav(&app, " ", true).unwrap_err(), "clé manquante");
    assert!(!zotero_toggle_fav(&app, "REGEL022", false).unwrap());
    // Retirer une étoile n'a pas besoin de Zotero.
    std::env::set_var("ATELIER_ZOTERO_DIR", e.dossier.path().join("absent"));
    std::fs::write(app.join("zotero-favs.json"), "[\"PARTIE01\"]").unwrap();
    assert!(!zotero_toggle_fav(&app, "PARTIE01", false).unwrap());
    assert!(zotero_load_favs(&app).is_empty());
}

#[test]
fn notice_d_un_pdf_et_notices_a_citer() {
    let e = essai();
    let storage = e.base.dossier.join("storage");
    let item = zotero_item_for_pdf_path(&e.app(), &storage.join("PDFALBED/Nakamura et al. - 2019 - Albedo.pdf")).unwrap();
    assert_eq!((item.title.as_str(), item.year.as_str(), item.creators.as_str()), ("Albedo of bare ice under dust", "2019", "Nakamura, Okafor, Moreau"));
    assert_eq!(item.publication, "Invented Cryosphere Letters");
    for ailleurs in ["PDFALBED/autre.pdf", "INCONNUE/x.pdf", "PDFJETE1/vieux.pdf"] {
        assert!(zotero_item_for_pdf_path(&e.app(), &storage.join(ailleurs)).is_none(), "{ailleurs}");
    }
    assert!(zotero_item_for_pdf_path(&e.app(), Path::new("/ailleurs/x.pdf")).is_none());
    let lues = zotero_notices(&e.app(), &["REGEL022".into(), "5550001/REGEL022".into()]).unwrap();
    assert_eq!(lues["REGEL022"].2["title"], "Refreezing of meltwater in a cold firn pack");
    assert_eq!(lues["5550001/REGEL022"].2["title"], "Refreezing, copie du labo");
    assert!(zotero_notices(&e.app(), &["INCONNUE".into()]).is_err(), "on ne cite pas une notice absente");
}
