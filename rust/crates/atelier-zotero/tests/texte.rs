//! Le texte des PDF : index, recherche, extraits.

use atelier_zotero::essai::{self, Base};
use atelier_zotero::index::{self, mettre_a_jour, Avancement, Bilan};
use atelier_zotero::{cherche, Biblio};
use serde_json::{json, Value};
use std::cell::Cell;
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant, SystemTime};

struct Banc {
    dossier: tempfile::TempDir,
    base: Base,
}

impl Banc {
    fn new() -> Self {
        let dossier = tempfile::tempdir().unwrap();
        let base = essai::bibliotheque(&dossier.path().join("Zotero"));
        essai::ecrire_annotations(&dossier.path().join("app"), &essai::annotations_atelier());
        Self { dossier, base }
    }

    fn app(&self) -> std::path::PathBuf {
        self.dossier.path().join("app")
    }

    fn biblio(&self) -> Biblio {
        Biblio::new(&self.base.dossier, &self.app())
    }

    fn cache(&self, cle: &str) -> std::path::PathBuf {
        self.base.dossier.join("storage").join(cle).join(".zotero-ft-cache")
    }

    fn chercher(&self, q: &str) -> Value {
        json!(cherche::trouver(&self.biblio(), q, 50).unwrap())
    }

    /// Articles trouvés dans le texte, par clé de PDF.
    fn pdfs(&self, q: &str) -> Vec<String> {
        self.chercher(q)["text"].as_array().unwrap().iter().map(|t| t["pdf"].as_str().unwrap().to_owned()).collect()
    }
}

fn dater(chemin: &Path, dans: u64) {
    let quand = SystemTime::now() + Duration::from_secs(dans);
    fs::File::options().write(true).open(chemin).unwrap().set_modified(quand).unwrap();
}

/// Mots en évidence d'un extrait, et le texte entier.
fn lire(parts: &Value) -> (Vec<&str>, String) {
    let parts = parts.as_array().unwrap();
    let vus = parts.iter().filter(|p| p[1] == true).map(|p| p[0].as_str().unwrap()).collect();
    (vus, parts.iter().map(|p| p[0].as_str().unwrap()).collect())
}

#[test]
fn trouve_la_phrase_d_abord_puis_les_mots_proches() {
    let b = Banc::new();
    assert_eq!(b.chercher("firn")["index"], json!({"done": 0, "total": 6}), "rien d'indexé, et c'est dit");
    let bilan = mettre_a_jour(&b.biblio(), || true).unwrap();
    assert_eq!((bilan.retires, bilan.occupe), (0, false));
    let r = b.chercher("surface albedo");
    assert_eq!(r["index"], json!({"done": 6, "total": 6}));
    // Césures recollées, ligatures défaites, accents et casse ignorés.
    assert_eq!(b.pdfs("refreezing retained"), ["PDFREGEL"]);
    assert_eq!(b.pdfs("FÎRN, during the warmést week"), ["PDFREGEL"]);
    assert_eq!(b.pdfs("ete suivant"), ["PDFREGEL"]);
    assert_eq!(b.pdfs("snow-covered"), ["PDFREGEL"]);

    let r = b.chercher("refreezing meltwater");
    let texte = &r["text"][0];
    let (vus, extrait) = lire(&texte["parts"]);
    assert_eq!(vus, ["Refreezing", "meltwater"], "la fenêtre la plus serrée");
    assert!(extrait.contains("Refreezing of meltwater in a cold firn pack"), "{extrait}");
    assert!(extrait.chars().count() < 200, "{extrait}");
    assert_eq!(texte["count"], 2);
    let mots = texte["quote"].as_str().unwrap().split_whitespace().count();
    assert!((8..=14).contains(&mots), "{}", texte["quote"]);

    // Entre guillemets : la phrase, rien d'autre.
    assert!(b.pdfs("\"refreezing meltwater\"").is_empty());
    assert_eq!(b.pdfs("\"cold firn pack\""), ["PDFREGEL"]);
    // Le mot en cours de frappe est un début, un mot fini ne l'est pas.
    assert_eq!(b.pdfs("melted out surf"), ["PDFALBED"]);
    assert!(b.pdfs("surf ").is_empty());
}

#[test]
fn un_seul_resultat_par_article_et_jamais_un_pdf_jete() {
    let b = Banc::new();
    mettre_a_jour(&b.biblio(), || true).unwrap();
    // « density » est dans l'article et dans son supplément.
    let r = b.chercher("density");
    assert_eq!((r["textTotal"].as_u64(), r["text"].as_array().unwrap().len()), (Some(1), 1));
    assert!(b.pdfs("old proof").is_empty(), "PDFJETE1 est à la corbeille");
    let ids: Vec<_> = b.chercher("firn")["text"].as_array().unwrap().iter().map(|t| t["pdf"].clone()).collect();
    assert_eq!(ids.len(), 2, "la notice et sa copie du groupe : {ids:?}");
}

#[test]
fn cherche_aussi_dans_les_annotations() {
    let b = Banc::new();
    let r = b.chercher("warmed");
    assert_eq!(r["annotationsTotal"], 1);
    let touche = &r["annotations"][0]["hits"][0];
    assert_eq!((&touche["from"], &touche["pdf"], &touche["page"]), (&json!("atelier"), &json!("PDFREGEL"), &json!(3)));
    assert!(touche.get("note").is_none());
    let note = &b.chercher("carottes")["annotations"][0]["hits"][0];
    assert_eq!((&note["from"], &note["note"], &note["color"]), (&json!("zotero"), &json!(true), &json!("#ffd400")));
    assert_eq!(lire(&note["parts"]).0, ["carottes"]);
    // Celles d'un PDF jeté ne comptent plus.
    assert_eq!(b.chercher("pdf jeté")["annotationsTotal"], 0);
}

#[test]
fn aucune_saisie_ne_casse_la_recherche() {
    let b = Banc::new();
    mettre_a_jour(&b.biblio(), || true).unwrap();
    for q in [
        "", " ", "\"", "\"\"", "*", "firn*", "-firn", "firn -pack", "OR", "firn OR", "AND NOT", "NEAR(firn", "NEAR(a b, 3)", "corps:firn",
        "(firn", "firn)", "^firn", "{corps}", "'; DROP TABLE mots; --", "\\", "%", "_", "firn\0pack", "\u{301}", "🧊", "雪", "«firn", "a", "é",
    ] {
        let r = b.chercher(q);
        assert!(r["text"].is_array(), "{q:?}");
    }
    assert_eq!(b.pdfs("firn* -pack"), ["PDFREGEL"], "les signes ne valent que des séparations");
    assert_eq!(b.pdfs("\"cold firn"), ["PDFREGEL"], "un guillemet encore ouvert");
    assert!(b.chercher(&"glacier ".repeat(4000))["text"].as_array().unwrap().is_empty());
}

#[test]
fn n_indexe_que_ce_qui_a_change() {
    let b = Banc::new();
    assert_eq!(mettre_a_jour(&b.biblio(), || true).unwrap().lus, 6);
    assert_eq!(mettre_a_jour(&b.biblio(), || true).unwrap(), Bilan::default(), "rien n'a bougé");

    fs::write(b.cache("PDFALBED"), "Cryoconite holes deepened.").unwrap();
    dater(&b.cache("PDFALBED"), 5);
    assert_eq!(mettre_a_jour(&b.biblio(), || true).unwrap().lus, 1);
    assert_eq!(b.pdfs("cryoconite"), ["PDFALBED"]);
    assert!(b.pdfs("melted out").is_empty(), "l'ancien texte est parti de l'index");

    b.base.executer("INSERT INTO deletedItems (itemID) SELECT itemID FROM items WHERE key = 'PDFALBED'");
    assert_eq!(mettre_a_jour(&b.biblio(), || true).unwrap().retires, 1);
    assert!(b.pdfs("cryoconite").is_empty());
}

#[test]
fn reprend_ou_il_s_est_arrete() {
    let b = Banc::new();
    b.base.executer("BEGIN");
    for i in 0..40 {
        let n = b.base.notice("journalArticle", &format!("SERIE{i:03}"), &[("title", "Série")]);
        b.base.pdf(n, &format!("PDFSE{i:03}"), "a.pdf", Some("Serial text about crevasses."));
    }
    b.base.executer("COMMIT");
    // Interrompu après un lot : le lot reste.
    let lots = Cell::new(0);
    let bilan = mettre_a_jour(&b.biblio(), || {
        lots.set(lots.get() + 1);
        lots.get() <= 1
    });
    let premier = bilan.unwrap().lus;
    assert!(premier > 0 && premier < 46, "{premier}");
    assert_eq!(b.chercher("crevasses")["index"], json!({"done": premier, "total": 46}));
    assert_eq!(b.chercher("crevasses")["textTotal"], json!(premier));
    assert_eq!(mettre_a_jour(&b.biblio(), || true).unwrap().lus, 46 - premier);
    assert_eq!(b.chercher("crevasses")["textTotal"], json!(40));
}

#[test]
fn un_index_abime_ou_d_une_autre_forme_se_refait() {
    let b = Banc::new();
    mettre_a_jour(&b.biblio(), || true).unwrap();
    let chemin = b.app().join(index::BASE);
    for abime in [&b"pas une base du tout, mais assez long pour en avoir l'air"[..], &[0u8; 8192][..]] {
        fs::write(&chemin, abime).unwrap();
        assert_eq!(b.chercher("firn")["index"], json!({"done": 0, "total": 6}));
        assert_eq!(mettre_a_jour(&b.biblio(), || true).unwrap().lus, 6);
        assert_eq!(b.pdfs("cold firn"), ["PDFREGEL"]);
    }
    let entier = fs::read(&chemin).unwrap();
    fs::write(&chemin, &entier[..entier.len() / 2]).unwrap();
    mettre_a_jour(&b.biblio(), || true).unwrap();
    rusqlite::Connection::open(&chemin).unwrap().execute_batch("PRAGMA user_version = 99").unwrap();
    assert_eq!(b.chercher("firn")["index"]["done"], 0);
    assert_eq!(mettre_a_jour(&b.biblio(), || true).unwrap().lus, 6);
}

#[test]
fn une_ecriture_refusee_ne_detruit_pas_le_dernier_index() {
    let b = Banc::new();
    mettre_a_jour(&b.biblio(), || true).unwrap();
    let db = rusqlite::Connection::open(b.app().join(index::BASE)).unwrap();
    db.execute_batch("CREATE TRIGGER refus BEFORE INSERT ON pieces BEGIN SELECT RAISE(ABORT, 'refus'); END;").unwrap();
    fs::write(b.cache("PDFALBED"), "Cryoconite.").unwrap();
    assert!(mettre_a_jour(&b.biblio(), || true).is_err());
    assert_eq!(b.pdfs("cold firn"), ["PDFREGEL"]);
    db.execute_batch("DROP TRIGGER refus").unwrap();
    assert_eq!(mettre_a_jour(&b.biblio(), || true).unwrap().lus, 1);
    assert_eq!(b.pdfs("cryoconite"), ["PDFALBED"]);
}

#[test]
fn deux_processus_ne_remplissent_pas_l_index_ensemble() {
    let b = Banc::new();
    fs::create_dir_all(b.app()).unwrap();
    let verrou = fs::File::create(b.app().join("zotero-texte.lock")).unwrap();
    fs2::FileExt::lock_exclusive(&verrou).unwrap();
    assert!(mettre_a_jour(&b.biblio(), || true).unwrap().occupe);
    drop(verrou);
    assert_eq!(mettre_a_jour(&b.biblio(), || true).unwrap().lus, 6);
}

/// L'outil de l'agent peut tenir l'index quand le fil de fond se réveille, et
/// le lâcher avant la fin.
#[test]
fn le_fil_de_fond_repasse_apres_celui_qui_tenait_l_index() {
    let b = Banc::new();
    fs::create_dir_all(b.app()).unwrap();
    let verrou = fs::File::create(b.app().join("zotero-texte.lock")).unwrap();
    fs2::FileExt::lock_exclusive(&verrou).unwrap();
    let fond = index::Fond::lancer();
    fond.reveiller(&b.biblio());
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(b.chercher("firn")["index"]["done"], 0);
    drop(verrou);
    let limite = Instant::now() + Duration::from_secs(20);
    while b.chercher("firn")["index"]["done"] != 6 {
        assert!(Instant::now() < limite, "l'index est resté vide");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Un PDF que Zotero n'a pas lu : PDFium s'en charge, s'il est là.
#[test]
fn sans_le_texte_de_zotero_un_pdf_est_compte_mais_pas_invente() {
    let b = Banc::new();
    fs::remove_file(b.cache("PDFALBED")).unwrap();
    mettre_a_jour(&b.biblio(), || true).unwrap();
    assert!(b.pdfs("albedo").iter().all(|p| p != "PDFALBED"));
    let r = cherche::trouver(&b.biblio(), "albedo", 50).unwrap();
    assert_eq!(r.index, Avancement { done: 6, total: 6 });
}
