//! L'agent désigne un article comme on en parle : la bonne notice, ou les
//! candidates, jamais une autre à sa place.

use atelier_zotero::essai::{bibliotheque, Base};
use atelier_zotero::retrouver::{cle_de_citation, retrouver};
use atelier_zotero::Biblio;
use tempfile::TempDir;

fn commune() -> (TempDir, Base, Biblio) {
    let d = tempfile::tempdir().unwrap();
    let base = bibliotheque(&d.path().join("Zotero"));
    let biblio = Biblio::new(&d.path().join("Zotero"), &d.path().join("app"));
    (d, base, biblio)
}

/// Clé de citation de l'article, avec son PDF s'il est nommé ; sinon les
/// candidats, chacun précédé d'un « ? ».
fn demander(biblio: &Biblio, demande: &str) -> String {
    let cat = biblio.catalogue().unwrap();
    match retrouver(biblio, &cat, demande) {
        Ok(c) => [cle_de_citation(&cat, c.notice), c.piece.map_or(String::new(), |p| format!(" {}", p.cle))].concat(),
        Err(liste) => liste.iter().map(|n| format!("?{}", cle_de_citation(&cat, n))).collect::<Vec<_>>().join(" "),
    }
}

#[test]
fn une_cle_un_pdf_ou_une_adresse_de_zotero() {
    let (_d, _base, b) = commune();
    for (demande, attendu) in [
        ("REGEL022", "REGEL022"),
        ("5550001/REGEL022", "5550001/REGEL022"),
        ("zotero://select/library/items/REGEL022", "REGEL022"),
        ("zotero://select/groups/5550001/items/REGEL022", "5550001/REGEL022"),
        ("http://zotero.org/groups/5550001/items/REGEL022", "5550001/REGEL022"),
        ("http://zotero.org/users/5550009/items/REGEL022", "REGEL022"),
        ("zotero://open-pdf/library/items/PDFSUPPL?page=2", "REGEL022 PDFSUPPL"),
        ("PDFGROUP", "5550001/REGEL022 PDFGROUP"),
        ("CORBEIL1", ""),
        ("PDFJETE1", ""),
    ] {
        assert_eq!(demander(&b, demande), attendu, "{demande}");
    }
}

#[test]
fn un_doi_une_cle_de_citation_un_auteur_et_l_annee() {
    let (_d, _base, b) = commune();
    for demande in [
        "10.5555/regel.2022",
        "https://doi.org/10.5555/REGEL.2022",
        "doi: 10.5555/regel.2022.",
        "solberg2022regel",
        "@solberg2022regel",
        "Solberg et Nakamura 2022",
        "Solberg & Nakamura (2022)",
        "(Solberg and Nakamura, 2022a)",
        "I. Solberg, H. Nakamura 2022",
        "Refreezing of meltwater in a cold firn pack",
        "l'article de Solberg sur le firn, « meltwater »",
    ] {
        assert_eq!(demander(&b, demande), "REGEL022", "{demande}");
    }
    // Un mot étranger à la notice : elle se propose, sans plus.
    assert_eq!(demander(&b, "Solberg firn meltwater glaciers"), "?REGEL022");
    assert_eq!(demander(&b, "10.5555/inconnu"), "");
    assert_eq!(demander(&b, "Moreau 2019"), "ALBEDO19");
    assert_eq!(demander(&b, "moreau2019"), "ALBEDO19");
    assert_eq!(demander(&b, "MacLeod"), "LIVREDIR");
}

#[test]
fn le_premier_auteur_passe_devant_et_le_doute_se_dit() {
    let (_d, base, b) = commune();
    // Nakamura signe deux articles, premier d'un seul.
    assert_eq!(demander(&b, "Nakamura"), "ALBEDO19");
    assert_eq!(demander(&b, "Nakamura 2022"), "REGEL022");
    let autre = base.notice("journalArticle", "SOLBERG3", &[("title", "Three winters of snow"), ("date", "2022-00-00 2022")]);
    for nom in ["Solberg", "Okafor", "Moreau"] {
        base.auteur(autre, "author", "X.", nom);
    }
    // Deux articles de 2022, plus la copie du labo : trois candidats.
    let doute = demander(&b, "Solberg 2022");
    assert_eq!(doute.matches('?').count(), 3, "{doute}");
    assert_eq!(demander(&b, "Solberg et al. 2022"), "SOLBERG3");
    assert_eq!(demander(&b, "Solberg 2022 snow winters"), "SOLBERG3");
    // Mauvaise année : une proposition, pas un choix.
    assert_eq!(demander(&b, "Moreau 1987"), "?SOLBERG3 ?ALBEDO19");
    for rien in ["", "   ", "2022", "Personne 2022", "et al.", "/", "://", "????????", "氷河", "\"*\" OR"] {
        assert_eq!(demander(&b, rien), "", "{rien}");
    }
}

/// Le même article dans ma bibliothèque et dans un groupe : celui qui
/// s'ouvre, le mien d'abord.
#[test]
fn un_article_range_deux_fois_ne_fait_pas_de_doute() {
    let (_d, base, b) = commune();
    let sans_pdf = base.notice("journalArticle", "DOUBLEA1", &[("title", "Dust on snow"), ("date", "2021-00-00 2021"), ("DOI", "10.5555/dust")]);
    let avec_pdf = base.notice_de(2, "journalArticle", "DOUBLEB1", &[("title", "Dust on Snow."), ("date", "2021-00-00 2021"), ("DOI", "https://doi.org/10.5555/DUST")]);
    for n in [sans_pdf, avec_pdf] {
        base.auteur(n, "author", "Chidi", "Okafor");
    }
    assert_eq!(demander(&b, "Okafor 2021"), "DOUBLEA1");
    base.pdf(avec_pdf, "PDFDUST1", "dust.pdf", None);
    assert_eq!(demander(&b, "Okafor 2021"), "DOUBLEA1");
    std::fs::create_dir_all(b.zotero().join("storage/PDFDUST1")).unwrap();
    std::fs::write(b.chemin("PDFDUST1", "dust.pdf"), "%PDF").unwrap();
    assert_eq!(demander(&b, "Okafor 2021"), "5550001/DOUBLEB1");
}
