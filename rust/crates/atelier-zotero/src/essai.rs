//! Base d'essai au schéma de Zotero 10, commune aux essais de toutes les
//! crates (fonction `essai`). Tout y est inventé ; DOI en 10.5555.

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

const SCHEMA: &str = include_str!("essai_schema.sql");
pub const TYPES: [&str; 40] = [
    "annotation", "artwork", "attachment", "audioRecording", "bill", "blogPost", "book", "bookSection", "case",
    "computerProgram", "conferencePaper", "dataset", "dictionaryEntry", "document", "email", "encyclopediaArticle",
    "film", "forumPost", "hearing", "instantMessage", "interview", "journalArticle", "letter", "magazineArticle",
    "manuscript", "map", "newspaperArticle", "note", "patent", "podcast", "preprint", "presentation",
    "radioBroadcast", "report", "standard", "statute", "thesis", "tvBroadcast", "videoRecording", "webpage",
];

/// Une base Zotero en cours d'écriture.
pub struct Base {
    pub dossier: PathBuf,
    pub db: Connection,
}

impl Base {
    pub fn vide(dossier: &Path) -> Self {
        fs::create_dir_all(dossier.join("storage")).unwrap();
        let db = Connection::open(dossier.join("zotero.sqlite")).unwrap();
        db.execute_batch(&format!("PRAGMA synchronous=OFF; BEGIN; {SCHEMA} COMMIT;")).unwrap();
        for (i, nom) in TYPES.iter().enumerate() {
            db.execute("INSERT INTO itemTypes (itemTypeID, typeName) VALUES (?, ?)", params![i as i64 + 1, nom]).unwrap();
        }
        Self { dossier: dossier.to_path_buf(), db }
    }

    /// Une base déjà créée, pour y ajouter.
    pub fn ouvrir(dossier: &Path) -> Self {
        Self { dossier: dossier.to_path_buf(), db: Connection::open(dossier.join("zotero.sqlite")).unwrap() }
    }

    /// Identifiant d'un nom dans une petite table, créé au besoin.
    fn nomme(&self, table: &str, id: &str, colonne: &str, valeur: &str) -> i64 {
        let lire = format!("SELECT {id} FROM {table} WHERE {colonne} = ?");
        if let Some(trouve) = self.db.query_row(&lire, [valeur], |r| r.get(0)).optional().unwrap() {
            return trouve;
        }
        self.db.execute(&format!("INSERT INTO {table} ({colonne}) VALUES (?)"), [valeur]).unwrap();
        self.db.last_insert_rowid()
    }

    pub fn item(&self, bibliotheque: i64, type_: &str, cle: &str, date: &str) -> i64 {
        let sql = "INSERT INTO items (itemTypeID, dateAdded, dateModified, clientDateModified, libraryID, key)
                   SELECT itemTypeID, ?2, ?2, ?2, ?3, ?4 FROM itemTypes WHERE typeName = ?1";
        assert_eq!(self.db.execute(sql, params![type_, date, bibliotheque, cle]).unwrap(), 1, "type {type_}");
        self.db.last_insert_rowid()
    }

    pub fn champ(&self, item: i64, nom: &str, valeur: &str) {
        let champ = self.nomme("fields", "fieldID", "fieldName", nom);
        let valeur = self.nomme("itemDataValues", "valueID", "value", valeur);
        self.db.execute("INSERT OR REPLACE INTO itemData VALUES (?, ?, ?)", params![item, champ, valeur]).unwrap();
    }

    /// Une notice de Ma bibliothèque, avec ses champs.
    pub fn notice(&self, type_: &str, cle: &str, champs: &[(&str, &str)]) -> i64 {
        self.notice_de(1, type_, cle, champs)
    }

    pub fn notice_de(&self, bibliotheque: i64, type_: &str, cle: &str, champs: &[(&str, &str)]) -> i64 {
        let item = self.item(bibliotheque, type_, cle, "2026-03-01 10:00:00");
        for (nom, valeur) in champs {
            self.champ(item, nom, valeur);
        }
        item
    }

    /// Nom à la suite des autres. Prénom vide : une institution.
    pub fn auteur(&self, item: i64, role: &str, prenom: &str, nom: &str) {
        let ordre: i64 = self.db.query_row("SELECT count(*) FROM itemCreators WHERE itemID = ?", [item], |r| r.get(0)).unwrap();
        let mode = i64::from(prenom.is_empty());
        self.db.execute("INSERT OR IGNORE INTO creators (firstName, lastName, fieldMode) VALUES (?, ?, ?)", params![prenom, nom, mode]).unwrap();
        let qui: i64 = self.db.query_row("SELECT creatorID FROM creators WHERE firstName = ? AND lastName = ?", [prenom, nom], |r| r.get(0)).unwrap();
        let role = self.nomme("creatorTypes", "creatorTypeID", "creatorType", role);
        self.db.execute("INSERT INTO itemCreators VALUES (?, ?, ?, ?)", params![item, qui, role, ordre]).unwrap();
    }

    /// Pièce jointe PDF stockée par Zotero. `texte` : ce que Zotero en a
    /// extrait ; `None` : le fichier manque sur le disque.
    pub fn pdf(&self, parent: i64, cle: &str, fichier: &str, texte: Option<&str>) -> i64 {
        let piece = self.jointe(parent, cle, 0, &format!("storage:{fichier}"));
        if let Some(texte) = texte {
            let dossier = self.dossier.join("storage").join(cle);
            fs::create_dir_all(&dossier).unwrap();
            fs::write(dossier.join(fichier), b"%PDF-1.4 essai").unwrap();
            if !texte.is_empty() {
                fs::write(dossier.join(".zotero-ft-cache"), texte).unwrap();
            }
        }
        piece
    }

    /// PDF glissé dans Zotero sans notice.
    pub fn isole(&self, cle: &str, fichier: &str) -> i64 {
        let piece = self.item(1, "attachment", cle, "2026-03-01 10:05:00");
        let sql = "INSERT INTO itemAttachments (itemID, linkMode, contentType, path) VALUES (?, 0, 'application/pdf', ?)";
        self.db.execute(sql, params![piece, format!("storage:{fichier}")]).unwrap();
        piece
    }

    pub fn jointe(&self, parent: i64, cle: &str, mode: i64, chemin: &str) -> i64 {
        let bibliotheque: i64 = self.db.query_row("SELECT libraryID FROM items WHERE itemID = ?", [parent], |r| r.get(0)).unwrap();
        let piece = self.item(bibliotheque, "attachment", cle, "2026-03-01 10:05:00");
        let sql = "INSERT INTO itemAttachments (itemID, parentItemID, linkMode, contentType, path) VALUES (?, ?, ?, 'application/pdf', ?)";
        self.db.execute(sql, params![piece, parent, mode, chemin]).unwrap();
        piece
    }

    /// Annotation Zotero : `type_` 1 surligné, 2 note, 3 image, 4 encre,
    /// 5 souligné, 6 texte ; `page` compte depuis 0.
    pub fn annotation(&self, pdf: i64, cle: &str, type_: i64, page: i64, texte: &str, note: &str) -> i64 {
        let item = self.item(1, "annotation", cle, "2026-03-02 09:00:00");
        let position = json!({"pageIndex": page, "rects": [[72.0, 600.0, 300.0, 612.0]]}).to_string();
        let sql = "INSERT INTO itemAnnotations (itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, isExternal)
                   VALUES (?, ?, ?, ?, ?, '#ffd400', ?, ?, ?, 0)";
        let ordre = format!("{page:05}|000100|00180");
        self.db.execute(sql, params![item, pdf, type_, texte, note, (page + 1).to_string(), ordre, position]).unwrap();
        item
    }

    pub fn note(&self, parent: i64, cle: &str, titre: &str, html: &str) -> i64 {
        let item = self.item(1, "note", cle, "2026-03-02 09:30:00");
        self.db.execute("INSERT INTO itemNotes VALUES (?, ?, ?, ?)", params![item, parent, html, titre]).unwrap();
        item
    }

    pub fn tag(&self, item: i64, nom: &str, automatique: bool) {
        let tag = self.nomme("tags", "tagID", "name", nom);
        self.db.execute("INSERT INTO itemTags VALUES (?, ?, ?)", params![item, tag, automatique]).unwrap();
    }

    pub fn collection(&self, bibliotheque: i64, cle: &str, nom: &str, parent: Option<i64>, items: &[i64]) -> i64 {
        let sql = "INSERT INTO collections (collectionName, parentCollectionID, libraryID, key) VALUES (?, ?, ?, ?)";
        self.db.execute(sql, params![nom, parent, bibliotheque, cle]).unwrap();
        let id = self.db.last_insert_rowid();
        for item in items {
            self.db.execute("INSERT INTO collectionItems (collectionID, itemID) VALUES (?, ?)", [id, *item]).unwrap();
        }
        id
    }

    pub fn jeter(&self, item: i64) {
        self.db.execute("INSERT INTO deletedItems (itemID) VALUES (?)", [item]).unwrap();
    }

    /// Dernière page lue dans Zotero (`page` compte depuis 0).
    pub fn derniere_page(&self, reglage: &str, piece: i64, page: i64, quand: i64) {
        self.db.execute("INSERT INTO syncedSettings (setting, libraryID, value) VALUES (?, 1, ?)", params![reglage, page.to_string()]).unwrap();
        self.db.execute("UPDATE itemAttachments SET lastRead = ? WHERE itemID = ?", [quand, piece]).unwrap();
    }

    pub fn executer(&self, sql: &str) {
        self.db.execute_batch(sql).unwrap();
    }
}

/// La bibliothèque d'essai commune : une notice de chaque cas qui a déjà
/// trompé Atelier. Les clés disent ce qu'elles valent.
pub fn bibliotheque(dossier: &Path) -> Base {
    let b = Base::vide(dossier);
    b.executer("BEGIN");
    let regel = b.notice("journalArticle", "REGEL022", &[
        ("title", "Refreezing of meltwater in a cold firn pack"), ("date", "2022-03-00 03/2022"), ("publicationTitle", "Journal of Invented Glaciology"),
        ("DOI", "https://doi.org/10.5555/regel.2022"), ("volume", "68"), ("issue", "4"), ("pages", "101–118"), ("language", "en"),
        ("url", "https://example.org/regel"), ("abstractNote", "Firn retains part of the summer melt."), ("extra", "Citation Key: solberg2022regel"),
    ]);
    b.auteur(regel, "author", "Ingrid", "Solberg");
    b.auteur(regel, "author", "Haruka", "Nakamura");
    b.auteur(regel, "editor", "Paul", "Whitfield");
    b.tag(regel, "à citer", false);
    b.tag(regel, "Firn", true);
    // Le supplément a l'itemID le plus petit, l'article l'adresse de la notice.
    let supplement = b.pdf(regel, "PDFSUPPL", "supplement.pdf", Some("Supplementary tables of density."));
    let pdf = b.pdf(regel, "PDFREGEL", "Solberg et Nakamura - 2022 - Refreezing.pdf", Some(TEXTE_REGEL));
    b.champ(pdf, "url", "https://example.org/regel");
    b.champ(supplement, "url", "https://example.org/regel/supplement");
    b.executer(&format!("INSERT INTO fulltextItems (itemID, indexedPages, totalPages) VALUES ({pdf}, 12, 12)"));
    b.annotation(pdf, "ANNOT001", 1, 2, "refreezing retained 44 % of the meltwater", "Comparer avec nos carottes");
    b.annotation(pdf, "ANNOT002", 5, 0, "a cold firn pack", "");
    b.jeter(b.annotation(pdf, "ANNOTJET", 1, 1, "Passage jeté", ""));
    b.annotation(pdf, "ANNOTVID", 4, 1, "", "");
    b.note(regel, "NOTE0001", "Lecture", "<p>Lecture</p><p>Bon exemple &amp; clair.<br>À citer</p>");
    b.derniere_page("lastPageIndex_u_PDFREGEL", pdf, 2, 1_767_000_000);

    // Le premier PDF est jeté : le bon est le second.
    let jete = b.notice("journalArticle", "ALBEDO19", &[
        ("title", "Albedo of bare ice under dust"), ("date", "2019-03-00 2019"), ("publicationTitle", "Invented Cryosphere Letters"), ("DOI", "10.5555/albedo.2019"),
    ]);
    b.auteur(jete, "author", "Kenji", "Nakamura");
    b.auteur(jete, "author", "Chidi", "Okafor");
    b.auteur(jete, "author", "Élise", "Moreau");
    b.jeter(b.pdf(jete, "PDFJETE1", "vieux.pdf", Some("Old proof.")));
    b.pdf(jete, "PDFALBED", "Nakamura et al. - 2019 - Albedo.pdf", Some("Bare ice albedo dropped to 0.23 where dust layers\nmelted out. Surface albedo controls the melt."));

    // Un livre collectif n'a pas d'auteur, mais des directeurs.
    let livre = b.notice("book", "LIVREDIR", &[("title", "Handbook of invented glaciers"), ("date", "0000-00-00 s. d."), ("publisher", "Exemple University Press")]);
    b.auteur(livre, "editor", "Fiona", "MacLeod");
    b.auteur(livre, "editor", "Anke", "Fischer");

    // PDF annoncé, absent du disque ; et PDF lié, que Zotero ne range pas.
    let absent = b.notice("report", "RAPPORT1", &[("title", "Annual stake report"), ("date", "2015-00-00 2015"), ("institution", "Service glaciologique d'Exemple")]);
    b.auteur(absent, "author", "", "Service glaciologique d'Exemple");
    b.pdf(absent, "PDFABSNT", "rapport.pdf", None);
    let lie = b.notice("thesis", "THESELIE", &[("title", "Neige et poussière"), ("date", "2020-00-00 2020"), ("university", "Université d'Exemple")]);
    b.auteur(lie, "author", "Geneviève", "Bergeron");
    b.jointe(lie, "PDFLIE01", 2, "/Volumes/Archive/these.pdf");

    // Retirée, avec l'avertissement affiché ; et une autre dont on l'a masqué.
    let retiree = b.notice("journalArticle", "RETIREE1", &[("title", "Impossible melt rates"), ("date", "2018-00-00 2018"), ("publicationTitle", "Journal of Invented Glaciology")]);
    let masquee = b.notice("journalArticle", "RETIREE2", &[("title", "Corrected melt rates"), ("date", "2018-00-00 2018"), ("publicationTitle", "Journal of Invented Glaciology")]);
    b.executer(&format!("INSERT INTO retractedItems VALUES ({retiree}, '{{}}', 0), ({masquee}, '{{}}', 1)"));

    b.jeter(b.notice("journalArticle", "CORBEIL1", &[("title", "Notice jetée")]));
    b.notice_de(3, "journalArticle", "FLUXRSS1", &[("title", "Nouvelle d'un flux")]);
    // La même clé vit aussi dans un groupe : ce sont deux notices.
    let groupe = b.notice_de(2, "journalArticle", "REGEL022", &[("title", "Refreezing, copie du labo"), ("date", "2022-00-00 2022"), ("publicationTitle", "Journal of Invented Glaciology")]);
    b.auteur(groupe, "author", "Ingrid", "Solberg");
    let pdf_groupe = b.pdf(groupe, "PDFGROUP", "copie.pdf", Some("Group copy about firn."));
    b.derniere_page("lastPageIndex_g5550001_PDFGROUP", pdf_groupe, 0, 1_767_100_000);

    let neige = b.collection(1, "COLNEIGE", "Neige", None, &[regel]);
    b.collection(1, "COLFIRN1", "Firn", Some(neige), &[regel, jete]);
    let effacee = b.collection(1, "COLJETEE", "Effacée", None, &[regel]);
    b.collection(1, "COLJETE2", "Sous l'effacée", Some(effacee), &[]);
    b.collection(2, "COLLABO1", "Lectures du labo", None, &[groupe]);
    b.executer(&format!("INSERT INTO deletedCollections (collectionID) VALUES ({effacee}); COMMIT;"));
    b
}

/// Texte tel que Zotero le garde : ligatures, césures, lignes courtes.
pub const TEXTE_REGEL: &str = "Refreezing of meltwater in a cold firn pack\nI. Solberg and H. Nakamura\n\n\
We measured how much of the summer melt stays in the ﬁrn. During the warmest week, refreez-\ning retained 44 % of the meltwater produced\nabove the equilibrium line, and the snow-covered area shrank.\n\
Surface albedo and density were recorded every day.\nThe snow-\ncovered area recovered in September.\n\
Later, refreezing slowed as the pack warmed. L’été suivant fut différent.\n";

/// Magasin des annotations d'Atelier pour la bibliothèque commune.
pub fn annotations_atelier() -> Value {
    json!({
        "zotero/PDFREGEL/Solberg et Nakamura - 2022 - Refreezing.pdf": [
            {"id": "a1", "kind": "hl", "page": 3, "rects": [[0.1, 0.5, 0.4, 0.02]], "text": "the pack warmed", "memo": "voir aussi le puits", "color": "rgba(255,213,74,.4)"},
            {"id": "a2", "kind": "hl", "page": 1, "rects": [[0.1, 0.2, 0.4, 0.02]], "text": "summer melt", "by": "claude", "color": "rgba(120,220,140,.4)"},
            {"id": "a3", "kind": "area", "page": 2, "rects": [[0.1, 0.2, 0.4, 0.3]]}
        ],
        "zotero/PDFJETE1/vieux.pdf": [{"id": "a4", "kind": "note", "page": 1, "note": "sur le PDF jeté"}],
        "chapitre.pdf": [{"id": "a5", "page": 1, "text": "ailleurs"}]
    })
}

pub fn ecrire_annotations(app: &Path, annotations: &Value) {
    fs::create_dir_all(app).unwrap();
    fs::write(app.join("pdf_annots.json"), serde_json::to_vec(annotations).unwrap()).unwrap();
}
