//! Copie et catalogue : chaque défaut déjà rencontré a son essai.

use atelier_zotero::essai::{self, Base};
use atelier_zotero::{annots, marques, reponse, Biblio, Erreur};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use std::sync::mpsc::RecvTimeoutError;
use std::time::Duration;
use tempfile::TempDir;

struct Essai {
    _dossier: TempDir,
    base: Base,
    biblio: Biblio,
}

fn essai() -> Essai {
    let dossier = tempfile::tempdir().unwrap();
    let base = essai::bibliotheque(&dossier.path().join("Zotero"));
    let biblio = Biblio::new(&base.dossier, &dossier.path().join("app"));
    fs::create_dir_all(biblio.app()).unwrap();
    Essai { _dossier: dossier, base, biblio }
}

fn library(b: &Biblio, connue: Option<&str>) -> Value {
    reponse::bibliotheque(b, connue, |r| serde_json::to_value(r).unwrap())
}

fn item<'a>(v: &'a Value, cle: &str, bibliotheque: i64) -> &'a Value {
    let voulu = |i: &&Value| i["key"] == cle && i["library"] == bibliotheque;
    v["items"].as_array().unwrap().iter().find(voulu).unwrap_or(&Value::Null)
}

fn cles(b: &Biblio) -> Vec<String> {
    b.catalogue().unwrap().notices.iter().map(|n| n.cle.clone()).collect()
}

#[test]
fn une_notice_complete_a_la_forme_du_contrat() {
    let e = essai();
    essai::ecrire_annotations(e.biblio.app(), &essai::annotations_atelier());
    let v = library(&e.biblio, None);
    let attendu = json!({
        "id": 1, "key": "REGEL022", "library": 1, "type": "journalArticle",
        "title": "Refreezing of meltwater in a cold firn pack", "authors": ["Solberg", "Nakamura"],
        "year": "2022", "source": "Journal of Invented Glaciology", "doi": "10.5555/regel.2022",
        "added": "2026-03-01T10:00:00Z", "modified": "2026-03-01T10:00:00Z",
        "tags": ["à citer"], "autoTags": ["Firn"], "collections": [1, 2],
        "pdf": {"key": "PDFREGEL", "file": "Solberg et Nakamura - 2022 - Refreezing.pdf"}, "pdfs": 2,
        "annots": 4, "notes": 1, "at": {"page": 3, "pages": 12, "when": 1_767_000_000}
    });
    assert_eq!(item(&v, "REGEL022", 1), &attendu);
    assert_eq!(v["libraries"], json!([{"id": 1, "kind": "user", "name": "Ma bibliothèque"}, {"id": 2, "kind": "group", "name": "Labo Exemple", "group": 5550001}]));
    assert_eq!(v["collections"][1], json!({"id": 1, "key": "COLNEIGE", "name": "Neige", "library": 1}));
    assert_eq!(v["collections"][0], json!({"id": 2, "key": "COLFIRN1", "name": "Firn", "parent": 1, "library": 1}));
    assert!(v.get("stale").is_none() && v.get("error").is_none() && v.get("unchanged").is_none());
}

/// Défaut 1 : le PDF jeté s'ouvrait à la place du bon, et le supplément
/// avant l'article.
#[test]
fn le_bon_pdf_quel_que_soit_l_ordre_de_la_base() {
    let e = essai();
    let v = library(&e.biblio, None);
    assert_eq!(item(&v, "ALBEDO19", 1)["pdf"]["key"], "PDFALBED");
    assert!(item(&v, "ALBEDO19", 1).get("pdfs").is_none(), "le PDF jeté ne compte pas");
    assert_eq!(item(&v, "REGEL022", 1)["pdf"]["key"], "PDFREGEL", "le supplément a l'itemID le plus petit");
    // Sans adresse commune, le plus ancien d'abord.
    e.base.executer("DELETE FROM itemData WHERE itemID IN (SELECT itemID FROM itemAttachments);
                     UPDATE items SET dateAdded = '2020-01-01 00:00:00' WHERE key = 'PDFSUPPL'");
    assert_eq!(item(&library(&e.biblio, None), "REGEL022", 1)["pdf"]["key"], "PDFSUPPL");
}

/// Reprendre à la page 9 du supplément n'a pas de sens si c'est l'article qui
/// s'ouvre.
#[test]
fn la_page_de_reprise_est_celle_du_pdf_que_la_rangee_ouvre() {
    let e = essai();
    let supplement = marques::Position { page: 9, pages: 20, y: 0.0, when: 1_800_000_000 };
    marques::noter_position(e.biblio.app(), "zotero/PDFSUPPL/supplement.pdf", &supplement).unwrap();
    let regel = |v: &Value| (item(v, "REGEL022", 1)["pdf"]["key"].clone(), item(v, "REGEL022", 1)["at"].clone());
    assert_eq!(regel(&library(&e.biblio, None)), (json!("PDFREGEL"), json!({"page": 3, "pages": 12, "when": 1_767_000_000})));
    // L'article parti du disque, c'est le supplément qui s'ouvre.
    fs::remove_file(e.biblio.chemin("PDFREGEL", "Solberg et Nakamura - 2022 - Refreezing.pdf")).unwrap();
    assert_eq!(regel(&library(&e.biblio, None)), (json!("PDFSUPPL"), json!({"page": 9, "pages": 20, "when": 1_800_000_000})));
    fs::remove_file(e.biblio.chemin("PDFSUPPL", "supplement.pdf")).unwrap();
    assert_eq!(regel(&library(&e.biblio, None)), (Value::Null, Value::Null), "rien ne s'ouvre, rien à reprendre");
}

/// Défaut 3 : source vide, directeurs pris pour auteurs, année « 0000 ».
#[test]
fn chaque_type_a_sa_source_et_ses_auteurs() {
    let dossier = tempfile::tempdir().unwrap();
    let base = Base::vide(&dossier.path().join("Zotero"));
    let cas = [
        ("journalArticle", "publicationTitle", "author"), ("magazineArticle", "publicationTitle", "author"),
        ("newspaperArticle", "publicationTitle", "author"), ("bookSection", "bookTitle", "author"),
        ("conferencePaper", "proceedingsTitle", "author"), ("webpage", "websiteTitle", "author"),
        ("blogPost", "blogTitle", "author"), ("forumPost", "forumTitle", "author"),
        ("encyclopediaArticle", "encyclopediaTitle", "author"), ("dictionaryEntry", "dictionaryTitle", "author"),
        ("thesis", "university", "author"), ("report", "institution", "author"), ("book", "publisher", "author"),
        ("preprint", "repository", "author"), ("dataset", "repository", "author"), ("presentation", "meetingName", "presenter"),
        ("computerProgram", "company", "programmer"), ("map", "publisher", "cartographer"), ("patent", "", "inventor"),
        ("film", "distributor", "director"), ("videoRecording", "studio", "director"), ("podcast", "", "podcaster"),
        ("interview", "", "interviewee"), ("artwork", "", "artist"), ("audioRecording", "label", "performer"),
        ("tvBroadcast", "network", "director"), ("radioBroadcast", "network", "director"), ("hearing", "committee", "contributor"),
        ("bill", "legislativeBody", "sponsor"), ("case", "court", "author"), ("statute", "", "author"),
        ("standard", "publisher", "author"), ("document", "publisher", "author"), ("letter", "", "author"),
        ("email", "", "author"), ("instantMessage", "", "author"), ("manuscript", "institution", "author"),
    ];
    for (i, (type_, source, role)) in cas.iter().enumerate() {
        let n = base.notice(type_, &format!("TYPE{i:04}"), &[("date", "0000-00-00 s. d.")]);
        if !source.is_empty() {
            base.champ(n, source, &format!("Source {type_}"));
        }
        base.auteur(n, "editor", "Anke", "Fischer");
        base.auteur(n, role, "Ingrid", "Solberg");
        let seul = base.notice(type_, &format!("DIRE{i:04}"), &[]);
        base.auteur(seul, "editor", "Anke", "Fischer");
        base.auteur(seul, "translator", "Marco", "Rossi");
    }
    let v = library(&Biblio::new(&base.dossier, &dossier.path().join("app")), None);
    for (i, (type_, source, _)) in cas.iter().enumerate() {
        let n = item(&v, &format!("TYPE{i:04}"), 1);
        let attendue = if source.is_empty() { Value::Null } else { json!(format!("Source {type_}")) };
        assert_eq!(n["source"], attendue, "{type_}");
        assert_eq!(n["authors"], json!(["Solberg"]), "{type_}");
        assert!(n.get("editors").is_none() && n.get("year").is_none(), "{type_} : {n}");
        let seul = item(&v, &format!("DIRE{i:04}"), 1);
        assert_eq!((&seul["authors"], &seul["editors"]), (&json!(["Fischer"]), &json!(true)), "{type_}");
    }
}

/// Détails de l'audit : corbeille, flux, collections effacées, même clé dans
/// deux bibliothèques, article retiré.
#[test]
fn hors_du_catalogue_et_cas_limites() {
    let e = essai();
    let v = library(&e.biblio, None);
    for absente in ["CORBEIL1", "FLUXRSS1"] {
        assert!(v["items"].as_array().unwrap().iter().all(|i| i["key"] != absente), "{absente}");
    }
    let noms: Vec<&str> = v["collections"].as_array().unwrap().iter().map(|c| c["name"].as_str().unwrap()).collect();
    assert_eq!(noms, ["Firn", "Neige", "Lectures du labo"]);
    assert_eq!(item(&v, "REGEL022", 2)["title"], "Refreezing, copie du labo");
    assert_eq!(item(&v, "REGEL022", 2)["at"], json!({"page": 1, "when": 1_767_100_000}));
    assert_eq!(item(&v, "RETIREE1", 1)["retracted"], true);
    assert!(item(&v, "RETIREE2", 1).get("retracted").is_none(), "avertissement masqué dans Zotero");
    assert_eq!(item(&v, "RAPPORT1", 1)["missing"], "stored");
    assert_eq!(item(&v, "THESELIE", 1)["missing"], "linked");
    assert_eq!(item(&v, "RAPPORT1", 1)["authors"], json!(["Service glaciologique d'Exemple"]));
    let livre = item(&v, "LIVREDIR", 1);
    assert!(livre.get("year").is_none() && livre["editors"] == true, "{livre}");
}

/// Un fichier effacé à la main se voit à la réponse suivante, sans que la
/// base ait bougé.
#[test]
fn la_presence_des_pdf_se_relit_a_chaque_reponse() {
    let e = essai();
    assert!(item(&library(&e.biblio, None), "ALBEDO19", 1).get("pdf").is_some());
    fs::remove_dir_all(e.base.dossier.join("storage/PDFALBED")).unwrap();
    let v = library(&e.biblio, None);
    assert_eq!(item(&v, "ALBEDO19", 1)["missing"], "stored");
    assert!(item(&v, "ALBEDO19", 1).get("pdf").is_none());
}

#[test]
fn article_annotations_notes_et_fichiers() {
    let e = essai();
    essai::ecrire_annotations(e.biblio.app(), &essai::annotations_atelier());
    let a = serde_json::to_value(reponse::article(&e.biblio, "REGEL022", 1).unwrap()).unwrap();
    assert_eq!(a["abstract"], "Firn retains part of the summer melt.");
    assert_eq!(a["creators"][2], json!({"role": "editor", "first": "Paul", "last": "Whitfield"}));
    assert_eq!((&a["volume"], &a["issue"], &a["pages"], &a["language"]), (&json!("68"), &json!("4"), &json!("101–118"), &json!("en")));
    assert_eq!(a["citeKey"], "solberg2022regel");
    assert!(a.get("publisher").is_none() && a.get("place").is_none());
    let ordre: Vec<(&str, i64)> = a["annotations"].as_array().unwrap().iter().map(|x| (x["id"].as_str().unwrap(), x["page"].as_i64().unwrap())).collect();
    // Page, puis hauteur : a2 (0,20) passe avant ANNOT002 (180 / 792 = 0,23).
    assert_eq!(ordre, [("a2", 1), ("ANNOT002", 1), ("ANNOT001", 3), ("a1", 3)]);
    let compte = item(&library(&e.biblio, None), "REGEL022", 1)["annots"].clone();
    assert_eq!(compte, json!(ordre.len()), "le compte de la liste est celui de la fiche");
    let fichier = "Solberg et Nakamura - 2022 - Refreezing.pdf";
    assert_eq!(a["annotations"][0], json!({"id": "a2", "from": "atelier", "pdf": "PDFREGEL", "file": fichier, "page": 1, "text": "summer melt", "color": "rgba(120,220,140,.4)", "kind": "hl", "claude": true}));
    assert_eq!(a["annotations"][1]["kind"], "ul");
    assert_eq!(a["notes"], json!([{"key": "NOTE0001", "title": "Lecture", "text": "Lecture\nBon exemple & clair.\nÀ citer"}]));
    assert_eq!(a["files"][0], json!({"key": "PDFREGEL", "file": fichier, "state": "ok"}));
    let lie = serde_json::to_value(reponse::article(&e.biblio, "THESELIE", 1).unwrap()).unwrap();
    assert_eq!(lie["files"], json!([{"key": "PDFLIE01", "file": "these.pdf", "state": "linked"}]));
    assert_eq!(lie["publisher"], "Université d'Exemple");
    assert_eq!(reponse::article(&e.biblio, "CORBEIL1", 1).unwrap_err(), "article-introuvable");
}

#[test]
fn les_dessins_gardent_ce_qui_est_muet_et_les_deux_pages() {
    let e = essai();
    e.base.executer(
        r#"UPDATE itemAnnotations SET position = '{"pageIndex":2,"rects":[[300,612,72,600]],"nextPageRects":[[72,700,200,712]]}'
             WHERE itemID = (SELECT itemID FROM items WHERE key = 'ANNOT001');
           UPDATE itemAnnotations SET position = '{"pageIndex":1,"width":2,"paths":[[10,20,30,40],[5,60]]}'
             WHERE itemID = (SELECT itemID FROM items WHERE key = 'ANNOTVID')"#,
    );
    let cat = e.biblio.catalogue().unwrap();
    let dessins = annots::dessins(cat.piece("PDFREGEL").unwrap().1);
    let court: Vec<_> = dessins.iter().map(|d| (d.id.as_str(), d.page, d.type_, d.rects.clone())).collect();
    assert_eq!(court, [
        ("ANNOT002", 1, "underline", vec![[72.0, 600.0, 300.0, 612.0]]),
        ("ANNOTVID", 2, "ink", vec![[4.0, 19.0, 31.0, 61.0]]),
        ("ANNOT001", 3, "highlight", vec![[72.0, 600.0, 300.0, 612.0]]),
        ("ANNOT001", 4, "highlight", vec![[72.0, 700.0, 200.0, 712.0]]),
    ]);
}

/// Défaut 2 : ce que Zotero a encore dans son journal, puis replie.
#[test]
fn lit_le_journal_wal_avant_et_apres_son_repli() {
    let e = essai();
    let mode: String = e.base.db.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0)).unwrap();
    assert_eq!(mode, "wal");
    e.base.executer("PRAGMA wal_autocheckpoint=0; PRAGMA locking_mode=EXCLUSIVE;");
    for i in 0..4 {
        let cle = format!("WALNO{i:03}");
        e.base.notice("journalArticle", &cle, &[("title", "Écrite dans le journal")]);
        assert!(e.base.dossier.join("zotero.sqlite-wal").metadata().unwrap().len() > 0);
        assert!(cles(&e.biblio).contains(&cle), "{cle} n'est que dans le journal");
        if i == 2 {
            e.base.executer("PRAGMA wal_checkpoint(TRUNCATE)");
        }
    }
    let dossier = e.base.dossier.clone();
    drop(e.base);
    assert!(!dossier.join("zotero.sqlite-wal").exists(), "Zotero fermé");
    assert_eq!(cles(&e.biblio).len(), 12);
}

/// Zotero 7 à 9 : une transaction ouverte laisse un `-journal` à défaire.
#[test]
fn defait_une_transaction_restee_ouverte() {
    let e = essai();
    let avant = cles(&e.biblio).len();
    // Peu de cache : la base est réécrite avant la fin de la transaction.
    e.base.executer("PRAGMA cache_size=1; PRAGMA cache_spill=1; BEGIN;");
    for i in 0..300 {
        e.base.notice("book", &format!("OUVER{i:03}"), &[("title", &"x".repeat(400))]);
    }
    assert!(e.base.dossier.join("zotero.sqlite-journal").metadata().unwrap().len() > 0);
    assert_eq!(cles(&e.biblio).len(), avant);
    e.base.executer("COMMIT");
    assert_eq!(cles(&e.biblio).len(), avant + 300);
}

/// Défaut 6 : une lecture ratée effaçait la liste.
#[test]
fn une_base_abimee_laisse_la_precedente_et_le_dit() {
    let e = essai();
    let bonne = library(&e.biblio, None);
    let base = e.base.dossier.join("zotero.sqlite");
    let entiere = fs::read(&base).unwrap();
    fs::write(&base, &entiere[..entiere.len() / 3]).unwrap();
    let v = library(&e.biblio, None);
    assert_eq!((&v["stale"], &v["error"]), (&json!(true), &json!("zotero-illisible")));
    assert_eq!(v["items"], bonne["items"]);
    assert_ne!(v["revision"], bonne["revision"], "la surface doit apprendre que la lecture a raté");
    // Même chose pour un processus qui vient de démarrer : la copie du disque sert.
    let autre = Biblio::new(&e.base.dossier.join("."), e.biblio.app());
    let v = library(&autre, None);
    assert_eq!(v["error"], "zotero-illisible");
    fs::write(&base, &entiere).unwrap();
    let v = library(&e.biblio, None);
    assert!(v.get("stale").is_none() && v.get("error").is_none());
}

#[test]
fn sans_zotero_ni_copie_aucune_liste() {
    let dossier = tempfile::tempdir().unwrap();
    let b = Biblio::new(&dossier.path().join("Zotero"), &dossier.path().join("app"));
    let v = library(&b, None);
    assert_eq!(v["error"], "zotero-introuvable");
    assert!(v.get("items").is_none() && v.get("stale").is_none(), "{v}");
    fs::create_dir_all(b.zotero()).unwrap();
    fs::write(b.zotero().join("zotero.sqlite"), b"pas une base, seulement du texte assez long").unwrap();
    let v = library(&b, None);
    assert_eq!(v["error"], "zotero-illisible");
    assert!(v.get("items").is_none());
    assert_eq!(b.catalogue().unwrap_err().code(), "zotero-illisible");
}

/// Une base d'avant : ni collections effacées, ni annotations, ni rôles.
#[test]
fn vieille_base_sans_les_tables_recentes() {
    let dossier = tempfile::tempdir().unwrap();
    let zotero = dossier.path().join("Zotero");
    fs::create_dir_all(&zotero).unwrap();
    let db = Connection::open(zotero.join("zotero.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE items (itemID INTEGER PRIMARY KEY, itemTypeID INT, dateAdded TEXT, dateModified TEXT, key TEXT);
         CREATE TABLE itemTypes (itemTypeID INTEGER PRIMARY KEY, typeName TEXT);
         CREATE TABLE fields (fieldID INTEGER PRIMARY KEY, fieldName TEXT);
         CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value);
         CREATE TABLE itemData (itemID INT, fieldID INT, valueID INT);
         CREATE TABLE creators (creatorID INTEGER PRIMARY KEY, firstName TEXT, lastName TEXT);
         CREATE TABLE itemCreators (itemID INT, creatorID INT, orderIndex INT);
         CREATE TABLE itemAttachments (itemID INTEGER PRIMARY KEY, parentItemID INT, contentType TEXT, path TEXT);
         CREATE TABLE collections (collectionID INTEGER PRIMARY KEY, collectionName TEXT, parentCollectionID INT, key TEXT);
         INSERT INTO itemTypes VALUES (1, 'journalArticle'), (2, 'attachment');
         INSERT INTO fields VALUES (1, 'title'), (2, 'date');
         INSERT INTO items VALUES (1, 1, '2010-01-01 00:00:00', '2010-01-01 00:00:00', 'VIEILLE1'), (2, 2, '', '', 'VIEUXPDF');
         INSERT INTO itemDataValues VALUES (1, 'Old ice'), (2, 1998);
         INSERT INTO itemData VALUES (1, 1, 1), (1, 2, 2);
         INSERT INTO creators VALUES (1, 'A', 'Second'), (2, 'B', 'Premier');
         INSERT INTO itemCreators VALUES (1, 1, 1), (1, 2, 0);
         INSERT INTO itemAttachments VALUES (2, 1, 'application/pdf', 'storage:vieux.pdf');
         INSERT INTO collections VALUES (1, 'Boucle', 2, 'AAAAAAAA'), (2, 'Boucle', 1, 'BBBBBBBB'), (3, 'Seule', NULL, 'CCCCCCCC');",
    )
    .unwrap();
    let v = library(&Biblio::new(&zotero, &dossier.path().join("app")), None);
    let n = item(&v, "VIEILLE1", 1);
    assert_eq!((&n["authors"], &n["year"], &n["missing"]), (&json!(["Premier", "Second"]), &json!("1998"), &json!("stored")));
    assert_eq!(v["collections"].as_array().unwrap().len(), 1, "une boucle de parents ne bloque pas");
}

/// Zotero 10 garde son propre index du texte. Une table dont notre SQLite n'a
/// pas le module ne doit rien empêcher de lire.
#[test]
fn une_table_d_un_module_inconnu_ne_gene_pas() {
    let e = essai();
    e.base.executer(
        "PRAGMA writable_schema=ON;
         INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql)
         VALUES ('table', 'texteNeuf', 'texteNeuf', 0, 'CREATE VIRTUAL TABLE texteNeuf USING module_inconnu(texte)');
         PRAGMA writable_schema=OFF;",
    );
    let v = library(&e.biblio, None);
    assert!(v.get("error").is_none(), "{:?}", v["error"]);
    assert_eq!(item(&v, "REGEL022", 1)["authors"].as_array().unwrap().len(), 2);
}

/// La base s'écrit sans arrêt, réglée comme celle de Zotero 10, puis se ferme.
/// Chaque lecture voit un état entier : une notice y est avec son titre, ou n'y
/// est pas. On écrit tant qu'on lit : la vitesse de la machine n'y change rien.
#[test]
fn lire_pendant_que_zotero_ecrit() {
    let e = essai();
    e.base.executer("PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;");
    let base = e.base;
    let (arret, arrete) = std::sync::mpsc::channel::<()>();
    let ecrivain = std::thread::spawn(move || {
        let mut ecrites = 0;
        while arrete.recv_timeout(Duration::from_millis(3)) == Err(RecvTimeoutError::Timeout) {
            base.executer("BEGIN");
            base.notice("journalArticle", &format!("ECRIT{ecrites:03}"), &[("title", &format!("Titre {ecrites}")), ("date", "2024-00-00 2024")]);
            base.executer("COMMIT");
            ecrites += 1;
        }
        ecrites
    });
    let mut vues = 0;
    for _ in 0..12 {
        let etat = e.biblio.etat();
        assert!(etat.erreur.is_none(), "{:?}", etat.erreur);
        let cat = etat.catalogue.unwrap();
        let ecrites: Vec<_> = cat.notices.iter().filter(|n| n.cle.starts_with("ECRIT")).collect();
        assert!(ecrites.iter().all(|n| n.titre().starts_with("Titre ") && n.annee == "2024"));
        assert!(ecrites.len() >= vues, "on ne revient jamais en arrière");
        vues = ecrites.len();
    }
    drop(arret);
    let ecrites = ecrivain.join().unwrap();
    let etat = e.biblio.etat();
    assert!(etat.erreur.is_none(), "{:?}", etat.erreur);
    assert_eq!(etat.catalogue.unwrap().notices.iter().filter(|n| n.cle.starts_with("ECRIT")).count(), ecrites);
}

/// Zotero 7 à 9 récrivent la base même : on ne peut la copier que lorsqu'ils
/// soufflent. Sans copie plus ancienne à montrer, on attend ce moment.
#[test]
fn la_premiere_lecture_attend_que_zotero_souffle() {
    let e = essai();
    let base = e.base;
    let ecrivain = std::thread::spawn(move || {
        let debut = std::time::Instant::now();
        while debut.elapsed() < Duration::from_millis(900) {
            base.notice("book", "ENCOURS1", &[("title", "En cours")]);
            base.executer("DELETE FROM items WHERE key = 'ENCOURS1'");
        }
    });
    let etat = e.biblio.etat();
    assert!(etat.erreur.is_none(), "{:?}", etat.erreur);
    ecrivain.join().unwrap();
}

/// Deux processus partagent le dossier des copies. Le second est cet
/// exécutable d'essai, relancé sur le seul essai `second_processus`.
#[test]
fn deux_processus_partagent_les_copies() {
    let e = essai();
    let moi = std::env::current_exe().unwrap();
    let mut autres: Vec<_> = (0..2)
        .map(|_| {
            std::process::Command::new(&moi)
                .args(["--exact", "second_processus", "--nocapture"])
                .env("ESSAI_ZOTERO", &e.base.dossier)
                .env("ESSAI_APP", e.biblio.app())
                .stdout(std::process::Stdio::null())
                .spawn()
                .unwrap()
        })
        .collect();
    let mut i = 0;
    while autres.iter_mut().any(|a| a.try_wait().unwrap().is_none()) {
        e.base.notice("book", &format!("PARTA{i:03}"), &[("title", "Partagé")]);
        i += 1;
        lire_entier(&e.biblio);
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    for mut a in autres {
        assert!(a.wait().unwrap().success(), "l'autre processus a vu une base abîmée");
    }
    lire_entier(&e.biblio);
    let copies = fs::read_dir(e.biblio.app().join("zotero-copie")).unwrap().flatten().filter(|f| f.file_name() != "verrou").count();
    assert_eq!(copies, 1, "une seule génération reste, et aucun fichier provisoire");
}

fn lire_entier(b: &Biblio) {
    let etat = b.etat();
    let cat = etat.catalogue.expect("un catalogue");
    assert!(cat.notice(1, "REGEL022").is_some_and(|n| n.auteurs.len() == 2));
}

#[test]
fn second_processus() {
    let (Some(zotero), Some(app)) = (std::env::var_os("ESSAI_ZOTERO"), std::env::var_os("ESSAI_APP")) else { return };
    let b = Biblio::new(Path::new(&zotero), Path::new(&app));
    for _ in 0..60 {
        lire_entier(&b);
        std::thread::sleep(std::time::Duration::from_millis(4));
    }
}

/// Défaut 6, seconde moitié : la copie se réécrivait sous un lecteur.
#[test]
fn un_lecteur_garde_sa_generation() {
    let e = essai();
    let ancien = e.biblio.connexion().unwrap();
    let compter = |db: &Connection| db.query_row("SELECT count(*) FROM items", [], |r| r.get::<_, i64>(0)).unwrap();
    let avant = compter(&ancien);
    for i in 0..5 {
        e.base.notice("book", &format!("GENER{i:03}"), &[("title", &"y".repeat(5000))]);
        e.biblio.catalogue().unwrap();
        assert_eq!(compter(&ancien), avant);
    }
    assert_eq!(compter(&e.biblio.connexion().unwrap()), avant + 5);
}

#[test]
fn la_revision_suit_la_base_et_chaque_marque() {
    let e = essai();
    let app = e.biblio.app().to_path_buf();
    let rel = "zotero/PDFREGEL/Solberg et Nakamura - 2022 - Refreezing.pdf";
    let premiere = library(&e.biblio, None);
    let connue = premiere["revision"].as_str().unwrap();
    assert_eq!(library(&e.biblio, Some(connue)), json!({"revision": connue, "unchanged": true}));

    let mut vues = vec![connue.to_owned()];
    let mut change = |quoi: &str, faire: &dyn Fn()| {
        faire();
        let v = library(&e.biblio, vues.last().map(String::as_str));
        assert!(v.get("unchanged").is_none(), "{quoi}");
        let r = v["revision"].as_str().unwrap().to_owned();
        assert!(!vues.contains(&r), "{quoi}");
        vues.push(r);
        v
    };
    let v = change("étoile", &|| marques::etoiler(&app, &["REGEL022".into()], true).unwrap());
    assert_eq!(item(&v, "REGEL022", 1)["fav"], true);
    let v = change("lu", &|| marques::marquer_lus(&app, &["REGEL022".into(), "ALBEDO19".into()], true).unwrap());
    assert_eq!((&item(&v, "REGEL022", 1)["read"], &item(&v, "ALBEDO19", 1)["read"]), (&json!(true), &json!(true)));
    let v = change("collection suivie", &|| marques::suivre(&app, "1/COLNEIGE", true).unwrap());
    assert_eq!(v["collections"][1]["followed"], true);
    let v = change("annotation", &|| essai::ecrire_annotations(&app, &essai::annotations_atelier()));
    assert_eq!(item(&v, "REGEL022", 1)["annots"], 4);
    let ici = marques::Position { page: 7, pages: 12, y: 0.25, when: 1_768_000_000 };
    let v = change("position", &|| marques::noter_position(&app, rel, &ici).unwrap());
    assert_eq!(item(&v, "REGEL022", 1)["at"], json!({"page": 7, "pages": 12, "when": 1_768_000_000}));
    let v = change("base", &|| e.base.executer("UPDATE items SET dateModified = '2027-01-01 00:00:00' WHERE key = 'REGEL022'"));
    assert_eq!(item(&v, "REGEL022", 1)["modified"], "2027-01-01T00:00:00Z");
    change("étoile retirée", &|| marques::etoiler(&app, &["REGEL022".into()], false).unwrap());

    // Défiler dans la même page n'est pas un changement de la bibliothèque.
    let avant = e.biblio.revision();
    marques::noter_position(&app, rel, &marques::Position { y: 0.6, when: ici.when + 30, ..ici }).unwrap();
    assert_eq!(e.biblio.revision(), avant);
    // Zotero a lu plus récemment : c'est sa page.
    e.base.executer("UPDATE itemAttachments SET lastRead = 1769000000 WHERE itemID = (SELECT itemID FROM items WHERE key = 'PDFREGEL')");
    assert_eq!(item(&library(&e.biblio, None), "REGEL022", 1)["at"]["page"], 3);
}

#[test]
fn les_marques_illisibles_ne_sont_jamais_reecrites() {
    let e = essai();
    let app = e.biblio.app();
    marques::etoiler(app, &["REGEL022".into()], true).unwrap();
    assert!(e.biblio.marques().favoris.contains("REGEL022"));
    for (nom, brut) in [(marques::FAVORIS, "[\"REG"), (marques::LUS, "{}"), (marques::SUIVI, ""), (marques::POSITIONS, "[]")] {
        fs::write(app.join(nom), brut).unwrap();
        let refus = match nom {
            marques::FAVORIS => marques::etoiler(app, &["ALBEDO19".into()], true),
            marques::LUS => marques::marquer_lus(app, &["ALBEDO19".into()], true),
            marques::SUIVI => marques::suivre(app, "1/COLNEIGE", true),
            _ => marques::noter_position(app, "zotero/PDFREGEL/a.pdf", &marques::Position { page: 1, ..Default::default() }),
        };
        assert!(refus.is_err(), "{nom}");
        assert_eq!(fs::read_to_string(app.join(nom)).unwrap(), brut, "{nom}");
    }
    assert!(e.biblio.marques().favoris.contains("REGEL022"), "l'étoile ne s'éteint pas pour autant");
}

#[test]
fn les_ecritures_simultanees_ne_se_perdent_pas() {
    let e = essai();
    std::thread::scope(|s| {
        for t in 0..4 {
            let app = e.biblio.app();
            s.spawn(move || {
                for i in 0..12 {
                    marques::etoiler(app, &[format!("CLE{t}{i:04}")], true).unwrap();
                }
            });
        }
    });
    assert_eq!(e.biblio.marques().favoris.len(), 48);
}

#[test]
fn positions_et_collections_refusent_ce_qui_n_en_est_pas() {
    let e = essai();
    let app = e.biblio.app();
    let ici = marques::Position { page: 2, pages: 3, y: 4.0, when: 5 };
    for rel in ["zotero/PDFREGEL/../x.pdf", "zotero/PDFREGEL/", "zotero/COURT/x.pdf", "../x.pdf", "zotero/PDFREGEL/a/b.pdf", "chapitre.pdf"] {
        assert!(marques::noter_position(app, rel, &ici).is_err(), "{rel}");
    }
    marques::noter_position(app, "zotero/PDFREGEL/x #1.pdf", &ici).unwrap();
    assert_eq!(marques::lire_position(app, "zotero/PDFREGEL/x #1.pdf").unwrap().unwrap(), marques::Position { y: 1.0, ..ici });
    assert_eq!(marques::lire_position(app, "zotero/PDFREGEL/autre.pdf").unwrap(), None);
    for c in ["COLNEIGE", "x/COLNEIGE", "1/court", "1/COLNEIGE/1"] {
        assert!(marques::suivre(app, c, true).is_err(), "{c}");
    }
}

#[test]
fn erreurs_du_contrat() {
    assert_eq!(Erreur::Introuvable.code(), "zotero-introuvable");
    assert_eq!(Erreur::Illisible("x".into()).code(), "zotero-illisible");
}
