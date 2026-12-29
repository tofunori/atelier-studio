//! La référence qu'un article cite, rapprochée de la bibliothèque : la bonne
//! notice ou rien, jamais une voisine.

use atelier_zotero::essai::{bibliotheque, Base};
use atelier_zotero::reference::citee;
use atelier_zotero::retrouver::cle_de_citation;
use atelier_zotero::Biblio;
use std::time::Instant;
use tempfile::TempDir;

fn commune() -> (TempDir, Base, Biblio) {
    let d = tempfile::tempdir().unwrap();
    let base = bibliotheque(&d.path().join("Zotero"));
    let biblio = Biblio::new(&d.path().join("Zotero"), &d.path().join("app"));
    (d, base, biblio)
}

fn trouver(biblio: &Biblio, texte: &str, doi: &str) -> String {
    let cat = biblio.catalogue().unwrap();
    citee(&cat, texte, doi).map_or(String::new(), |n| cle_de_citation(&cat, n))
}

#[test]
fn le_doi_suffit_et_la_mienne_passe_avant_un_groupe() {
    let (_d, _base, b) = commune();
    assert_eq!(trouver(&b, "Un texte illisible", "https://doi.org/10.5555/REGEL.2022"), "REGEL022");
    assert_eq!(trouver(&b, "Solberg I. J. Glaciol. doi:10.5555/regel.2022.", ""), "REGEL022");
    assert_eq!(trouver(&b, "Solberg I. J. Glaciol.", "10.5555/inconnu"), "");
}

#[test]
fn sans_doi_le_titre_entier_le_premier_auteur_et_l_annee() {
    let (_d, _base, b) = commune();
    for texte in [
        "Solberg, I. and Nakamura, H. (2022): Refreezing of meltwater in a cold firn pack, J. Glaciol., 68, 1–12.",
        "12. Solberg, I. & Nakamura, H. Refreezing of meltwater in a cold firn pack. J. Glaciol. 68, 1–12 (2022).",
        "[12] I. Solberg, H. Nakamura, “Refreezing of melt-water in a cold firn pack”, J. Glaciol. 68 (2022) 1–12.",
        "SOLBERG I, NAKAMURA H. 2022a. Refreezing of meltwater in a cold firn pack. J Glaciol 68: 1–12.",
    ] {
        assert_eq!(trouver(&b, texte, ""), "REGEL022", "{texte}");
    }
}

#[test]
fn dans_le_doute_rien() {
    let (_d, base, b) = commune();
    let court = base.notice("journalArticle", "COURT001", &[("title", "Firn"), ("date", "2022")]);
    base.auteur(court, "author", "Ingrid", "Solberg");
    for texte in [
        // autre année, autre auteur, auteur en fin de liste
        "Solberg, I. (2021): Refreezing of meltwater in a cold firn pack, J. Glaciol.",
        "Marin, C. (2022): Refreezing of meltwater in a cold firn pack, J. Glaciol.",
        "Marin, C., Lopez, A., Nadeau, E., Dupont, F., and Solberg, I. (2022): Refreezing of meltwater in a cold firn pack, J. Glaciol.",
        // le titre d'un autre article, plus long
        "Solberg, I. (2022): Refreezing of meltwater in a cold firn pack: a review, J. Glaciol.",
        "Solberg, I. (2022): Refreezing of meltwater in a cold firn pack of Svalbard, J. Glaciol.",
        "Solberg, I. (2022): On the refreezing of meltwater in a cold firn pack, J. Glaciol.",
        "Solberg, I. (2022): Refreezing of meltwater in a cold firn pack. Part 2, J. Glaciol.",
        // un DOI imprimé qui n'est pas le sien
        "Solberg, I. (2022): Refreezing of meltwater in a cold firn pack, J. Glaciol. doi:10.5555/autre",
        // l'année n'est que dans un numéro
        "Solberg, I.: Refreezing of meltwater in a cold firn pack, J. Glaciol., 20221.",
        // un titre d'un mot
        "Solberg, I. (2022): Firn. J. Glaciol.",
        "",
    ] {
        assert_eq!(trouver(&b, texte, ""), "", "{texte}");
    }
}

#[test]
fn une_prepublication_est_le_meme_ouvrage() {
    let (_d, base, b) = commune();
    let avant = base.notice("preprint", "PREPUB01", &[("title", "A hybrid model of an invented glacier"), ("date", "2024-02-26"), ("DOI", "10.5555/preprint.1")]);
    base.auteur(avant, "author", "Astrid", "Solberg");
    let parue = |annee: &str| trouver(&b, &format!("Solberg, Astrid. {annee}. « A hybrid model of an invented glacier ». Annales inventées 3: 1‑9. https://doi.org/10.5555/paru."), "");
    assert_eq!([parue("2024"), parue("2026"), parue("2023"), parue("2029")], ["PREPUB01", "PREPUB01", "", ""]);
    // L'article paru, s'il est là, passe devant.
    let article = base.notice("journalArticle", "PARUE001", &[("title", "A hybrid model of an invented glacier"), ("date", "2024-11-02")]);
    base.auteur(article, "author", "Astrid", "Solberg");
    assert_eq!(parue("2024"), "PARUE001");
}

#[test]
fn un_titre_peut_finir_par_une_parenthese() {
    let (_d, base, b) = commune();
    let site = base.notice("webpage", "SITEWEB1", &[("title", "Invented Snow Information System (ISIS)"), ("date", "2024")]);
    base.auteur(site, "author", "", "Neige Exemple");
    assert_eq!(trouver(&b, "Neige Exemple. 2024. « Invented Snow Information System (ISIS)\u{a0}». Ottawa : Presses d’exemple.", ""), "SITEWEB1");
}

#[test]
fn un_titre_en_italique_dans_zotero_est_le_meme() {
    let (_d, base, b) = commune();
    let algue = base.notice("journalArticle", "ITALIQUE", &[("title", "Blooms of <i>Glacialis ficta</i> on invented ice"), ("date", "2021")]);
    base.auteur(algue, "author", "Ada", "Whitfield");
    assert_eq!(trouver(&b, "Whitfield, Ada. 2021. « Blooms of Glacialis ficta on invented ice ». Annales inventées 2.", ""), "ITALIQUE");
}

/// 479 notices, comme la vraie bibliothèque : le budget est de 5 ms ; la
/// limite laisse dix fois plus à une machine chargée.
#[test]
fn une_grande_bibliotheque_repond_tout_de_suite() {
    let (_d, base, b) = commune();
    for i in 0..470 {
        let titre = format!("Energy balance of glacier number {i} under a changing sky and its many consequences downstream");
        let n = base.notice("journalArticle", &format!("GRAND{i:03}"), &[("title", &titre), ("date", "2022")]);
        base.auteur(n, "author", "Ingrid", "Solberg");
    }
    let cat = b.catalogue().unwrap();
    let texte = "Solberg, I. (2022): Energy balance of glacier number 321 under a changing sky and its many consequences downstream, J. Glaciol.";
    let debut = Instant::now();
    assert_eq!(citee(&cat, texte, "").unwrap().cle, "GRAND321");
    let duree = debut.elapsed();
    println!("{} notices : {duree:?}", cat.notices.len());
    assert!(duree.as_millis() < 50, "{duree:?}");
}
