//! Métadonnées des articles et annotations faites dans Zotero, lues par la
//! bibliothèque commune (`atelier-zotero`) : mêmes auteurs, mêmes années et
//! mêmes comptes que dans l'app.

use crate::library::{Annotation, Source};
use atelier_zotero::annots::nom_de_couleur;
use atelier_zotero::{Biblio, Piece};
use std::collections::HashMap;
use std::path::Path;

#[derive(Debug, Clone, Default)]
pub struct ArticleMeta {
    pub title: String,
    /// Noms de famille, dans l'ordre, séparés par « , ».
    pub authors: String,
    pub year: String,
    /// Nom du PDF dans `storage/<clé>/` (vide s'il n'est pas stocké par Zotero).
    pub file: String,
}

fn annotations(piece: &Piece) -> impl Iterator<Item = Annotation> + '_ {
    piece.annotations.iter().filter_map(|a| {
        let (passage, note) = a.lisible()?;
        Some(Annotation {
            source: Source::Zotero,
            article: piece.cle.clone(),
            page: a.etiquette.clone(),
            passage,
            note,
            color: nom_de_couleur(&a.couleur).to_owned(),
            by_claude: false,
            kind: "hl".into(),
            stamp: String::new(),
            codes: Vec::new(),
            suggested: Vec::new(),
        })
    })
}

/// `app_dir` : dossier d'Atelier, où vit la copie de la base.
pub fn read(zotero_dir: &Path, app_dir: &Path) -> Result<(HashMap<String, ArticleMeta>, Vec<Annotation>), String> {
    let cat = Biblio::new(zotero_dir, app_dir).catalogue().map_err(|e| e.to_string())?;
    let mut meta = HashMap::new();
    for n in &cat.notices {
        for p in n.pdfs() {
            // Même clé dans deux bibliothèques : celle qu'ouvre la clé seule.
            if cat.piece(&p.cle).is_some_and(|(_, premiere)| premiere.id != p.id) {
                continue;
            }
            let m = ArticleMeta {
                title: n.titre().to_owned(),
                authors: n.auteurs.join(", "),
                year: n.annee.clone(),
                file: p.fichier.clone(),
            };
            meta.insert(p.cle.clone(), m);
        }
    }
    let pieces = cat.notices.iter().flat_map(|n| &n.pieces).chain(&cat.isoles);
    Ok((meta, pieces.flat_map(annotations).collect()))
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use atelier_zotero::essai::Base;

    /// Un article (Warren & Wiscombe 1980), son PDF `ABCD1234`, une
    /// annotation Zotero commentée et une supprimée.
    pub fn fixture(dir: &Path) -> Base {
        let b = Base::vide(dir);
        let article = b.notice(
            "journalArticle",
            "PARENT01",
            &[("title", "A model for the spectral albedo of snow"), ("date", "1980-12-00 December 1980")],
        );
        b.auteur(article, "author", "Stephen", "Warren");
        b.auteur(article, "author", "Warren", "Wiscombe");
        let pdf = b.pdf(article, "ABCD1234", "paper.pdf", None);
        b.annotation(pdf, "ANNOT001", 1, 6, "Impurities lower visible albedo", "Comparer avec nos glaciers");
        b.jeter(b.annotation(pdf, "ANNOT002", 1, 7, "Deleted passage", ""));
        b
    }

    #[test]
    fn reads_metadata_and_zotero_annotations_from_a_copy() {
        let dir = tempfile::tempdir().unwrap();
        let base = fixture(dir.path());
        // Un PDF sans notice garde ses annotations.
        base.executer("PRAGMA journal_mode=WAL");
        let seul = base.isole("PDFSEUL1", "seul.pdf");
        base.annotation(seul, "ANNOT003", 5, 0, "alone in Zotero", "");
        let app = dir.path().join("app");
        let (meta, annots) = read(dir.path(), &app).unwrap();
        let m = &meta["ABCD1234"];
        assert_eq!(m.title, "A model for the spectral albedo of snow");
        assert_eq!(m.authors, "Warren, Wiscombe");
        assert_eq!(m.year, "1980");
        assert_eq!(m.file, "paper.pdf");
        assert_eq!(annots.len(), 2, "deleted annotations are skipped");
        assert_eq!(annots[0].note, "Comparer avec nos glaciers");
        assert_eq!(annots[0].page, "7");
        assert_eq!(annots[0].color, "jaune");
        assert_eq!((annots[1].article.as_str(), annots[1].passage.as_str()), ("PDFSEUL1", "alone in Zotero"));
        assert!(app.join("zotero-copie").is_dir());
    }

    #[test]
    fn missing_database_is_an_error_not_a_panic() {
        let dir = tempfile::tempdir().unwrap();
        assert!(read(&dir.path().join("nope"), dir.path()).is_err());
    }
}
