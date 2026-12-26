//! Le runtime a publié une copie valide. La galerie, dans un autre
//! processus, ne dispose encore d'aucun catalogue en mémoire.

use super::*;
use crate::essai::{self, Base};

fn preparer(base: &Base, app: &Path) -> (Biblio, Catalogue) {
    let b = Biblio::new(&base.dossier, app);
    let (_, complet) = b.copies.a_jour(Catalogue::lire).unwrap();
    assert!(tenir(&b.tenue.courant).is_none());
    (b, complet)
}

fn comparer(b: &Biblio, complet: &Catalogue, cle: &str) {
    let piece = complet.fichier(cle);
    let position = piece.and_then(|p| Some(Position { page: p.page?, pages: p.pages, y: 0.0, when: p.lu_le }));
    let dessins = piece.map(annots::dessins).unwrap_or_default();
    // Le fichier peut avoir changé de nom depuis la dernière lecture.
    assert_eq!(b.position(&format!("zotero/{cle}/autre.pdf")).unwrap(), position, "{cle}");
    assert_eq!(b.dessins(cle).unwrap(), dessins, "{cle}");
    assert!(tenir(&b.tenue.courant).is_none(), "catalogue entier retenu pour {cle}");
}

#[test]
fn meme_piece_et_memes_annotations_sur_copie_avec_journal() {
    let dir = tempfile::tempdir().unwrap();
    let base = essai::bibliotheque(&dir.path().join("Zotero"));
    base.executer("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA locking_mode=EXCLUSIVE;");
    let groupe = base.notice_de(2, "book", "LIVRELAB", &[]);
    // Deux fiches avec la même clé de pièce : celle de l'utilisateur prime.
    let copie = base.pdf(groupe, "PDFREGEL", "groupe.pdf", None);
    base.derniere_page("lastPageIndex_g5550001_PDFREGEL", copie, 55, 1_800_000_000);
    base.annotation(copie, "DULABO01", 1, 55, "dans le groupe", "");
    // Une pièce de groupe avec notice prime sur une pièce isolée de l'utilisateur.
    let sans = base.isole("PDFGROUP", "seul.pdf");
    base.annotation(sans, "NONLUE01", 2, 2, "", "isolée");
    base.derniere_page("lastPageIndex_u_PDFGROUP", sans, 10, 123);
    let isole = base.isole("ISOLE001", "inédit.pdf");
    base.annotation(isole, "ISOANNOT", 1, 8, "seule", "");
    base.derniere_page("lastPageIndex_u_ISOLE001", isole, 8, 456);
    let jete = base.notice("book", "PARENT01", &[]);
    let pdf = base.pdf(jete, "ORPHELIN", "parent.pdf", None);
    base.annotation(pdf, "ORPHAN01", 1, 0, "jetée", "");
    base.derniere_page("lastPageIndex_u_ORPHELIN", pdf, 0, 789);
    base.jeter(jete);
    let flux = base.notice_de(3, "book", "FLUXRSS2", &[]);
    let rss = base.pdf(flux, "FLUXPDF1", "flux.pdf", None);
    base.annotation(rss, "FLUXNOT1", 1, 0, "flux", "");
    base.executer(r#"UPDATE itemAnnotations SET position = '{"pageIndex":2,"rects":[[72,600,300,612]],"nextPageRects":[[72,700,200,712]]}'
                     WHERE itemID = (SELECT itemID FROM items WHERE key = 'ANNOT001')"#);

    let (b, complet) = preparer(&base, &dir.path().join("app"));
    for cle in ["PDFREGEL", "PDFGROUP", "ISOLE001", "ORPHELIN", "PDFJETE1", "FLUXPDF1", "INCONNUE"] {
        comparer(&b, &complet, cle);
    }
    assert_eq!(b.dessins("PDFREGEL").unwrap().len(), 4, "une marque sur deux pages, une muette, une jetée");
    assert_eq!(b.position("zotero/PDFGROUP/x.pdf").unwrap().unwrap().page, 1);
    assert_eq!(b.position("zotero/ISOLE001/x.pdf").unwrap().unwrap().page, 9);
    assert!(b.dessins("ORPHELIN").unwrap().is_empty());

    // La reprise n'a pas à charger les traits, ni les traits les pages lues.
    let db = b.copies.ouvrir(&b.copies.derniere().unwrap()).unwrap();
    Catalogue::lire_fichier(&db, "PDFREGEL", LecturePdf::Position, |p| {
        assert!(p.unwrap().annotations.is_empty());
    }).unwrap();
    Catalogue::lire_fichier(&db, "PDFREGEL", LecturePdf::Annotations, |p| {
        assert!(p.unwrap().page.is_none());
    }).unwrap();
}

#[test]
fn la_position_locale_est_propre_au_chemin_et_gagne_a_date_egale() {
    let dir = tempfile::tempdir().unwrap();
    let base = essai::bibliotheque(&dir.path().join("Zotero"));
    let (b, _) = preparer(&base, &dir.path().join("app"));
    let rel = "zotero/PDFREGEL/été #1.pdf";
    let zotero = b.position(rel).unwrap().unwrap();
    let mut ici = Position { page: 6, pages: 12, y: 0.25, when: zotero.when - 1 };
    marques::noter_position(b.app(), rel, &ici).unwrap();
    assert_eq!(b.position(rel).unwrap().as_ref(), Some(&zotero));
    ici.when += 1;
    marques::noter_position(b.app(), rel, &ici).unwrap();
    assert_eq!(b.position(rel).unwrap().as_ref(), Some(&ici));
    assert_eq!(b.position("zotero/PDFREGEL/autre.pdf").unwrap(), Some(zotero));
    assert!(tenir(&b.tenue.courant).is_none());

    let sans = Biblio::new(&dir.path().join("absent"), b.app());
    assert_eq!(sans.position(rel).unwrap(), Some(ici));
    assert_eq!(sans.dessins("PDFREGEL"), Err(Erreur::Introuvable));
}

#[test]
fn une_nouvelle_generation_du_journal_invalide_la_copie_puis_reutilise_le_catalogue() {
    let dir = tempfile::tempdir().unwrap();
    let base = essai::bibliotheque(&dir.path().join("Zotero"));
    base.executer("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
    let pdf = base.isole("JOURNAL1", "article.pdf");
    let (b, complet) = preparer(&base, &dir.path().join("app"));
    comparer(&b, &complet, "JOURNAL1");
    base.annotation(pdf, "NOUVELLE", 1, 1, "seulement dans le journal", "");
    assert_eq!(b.dessins("JOURNAL1").unwrap()[0].id, "NOUVELLE");
    let courant = tenir(&b.tenue.courant).clone().expect("validation complète de la nouvelle copie");
    assert_eq!(b.dessins("PDFREGEL").unwrap(), annots::dessins(courant.fichier("PDFREGEL").unwrap()));
    assert!(Arc::ptr_eq(&courant, &b.catalogue().unwrap()));
}

#[test]
fn une_erreur_hors_du_pdf_ne_remplace_pas_la_derniere_copie_valide() {
    let dir = tempfile::tempdir().unwrap();
    let base = essai::bibliotheque(&dir.path().join("Zotero"));
    let (b, complet) = preparer(&base, &dir.path().join("app"));
    let marque = b.copies.derniere();
    // Cette colonne n'intervient jamais dans le calcul des dessins.
    base.executer("UPDATE itemAnnotations SET text = 'invalide'; ALTER TABLE itemDataValues RENAME COLUMN value TO inconnue;");
    assert_eq!(b.dessins("PDFREGEL").unwrap(), annots::dessins(complet.fichier("PDFREGEL").unwrap()));
    assert_eq!(b.copies.derniere(), marque);
    assert!(b.etat().erreur.is_some());
}

#[test]
fn les_tables_facultatives_absentes_ne_forcent_pas_une_lecture_complete() {
    let dir = tempfile::tempdir().unwrap();
    let base = essai::bibliotheque(&dir.path().join("Zotero"));
    base.executer("DROP TABLE itemAnnotations; DROP TABLE syncedSettings; DROP TABLE fulltextItems;
                   DROP TABLE deletedItems; ALTER TABLE itemAttachments DROP COLUMN lastRead;");
    let (b, complet) = preparer(&base, &dir.path().join("app"));
    comparer(&b, &complet, "PDFREGEL");
}
