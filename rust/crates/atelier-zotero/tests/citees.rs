//! Un lien posé sans que personne ne l'ait choisi : le bon article, ou rien.

use atelier_zotero::citees::Citees;
use atelier_zotero::essai::{bibliotheque, Base};
use atelier_zotero::Biblio;
use tempfile::TempDir;

/// La bibliothèque commune, et ce qui s'y confond facilement.
fn commune() -> (TempDir, Base, Biblio) {
    let d = tempfile::tempdir().unwrap();
    let base = bibliotheque(&d.path().join("Zotero"));
    let article = |cle: &str, annee: &str, auteurs: &[(&str, &str)]| {
        let n = base.notice("journalArticle", cle, &[("title", cle), ("date", &format!("{annee}-00-00 {annee}"))]);
        for (prenom, nom) in auteurs {
            base.auteur(n, "author", prenom, nom);
        }
    };
    article("KNAPBROC", "1999", &[("W. H.", "Knap"), ("B. W.", "Brock"), ("J.", "Oerlemans"), ("I. C.", "Willis")]);
    article("BROEKE08", "2008", &[("Michiel", "van den Broeke"), ("Paul", "Smeets"), ("Jan", "Ettema")]);
    article("OKAFSEUL", "2021", &[("Chidi", "Okafor")]);
    article("OKAFDEUX", "2021", &[("Chidi", "Okafor"), ("Anke", "Fischer")]);
    article("FISCHERA", "2012", &[("Anke", "Fischer"), ("Paul", "Smeets"), ("Jan", "Ettema")]);
    article("FISCHERB", "2012", &[("Anke", "Fischer"), ("Jan", "Ettema"), ("Paul", "Smeets")]);
    article("DUETAL13", "2013", &[("Wentao", "Du"), ("Shichang", "Kang"), ("Xiang", "Qin")]);
    let biblio = Biblio::new(&d.path().join("Zotero"), &d.path().join("app"));
    (d, base, biblio)
}

#[test]
fn des_noms_et_une_annee_menent_au_bon_article() {
    let (_d, _base, b) = commune();
    let cat = b.catalogue().unwrap();
    let citees = Citees::new(&b, &cat);
    for (dite, attendue) in [
        ("Knap, Brock et al. (1999)", "KNAPBROC"),
        ("Knap et al., 1999", "KNAPBROC"),
        ("Knap et coll. (1999)", "KNAPBROC"),
        ("Knap, Brock, Oerlemans & Willis [1999]", "KNAPBROC"),
        ("Knap, W. H., Brock, B. W., Oerlemans, J., and Willis, I. C. (1999)", "KNAPBROC"),
        ("KNAP ET AL. 1999", ""),
        ("Knap 1999", "KNAPBROC"),
        ("Solberg et Nakamura (2022", "REGEL022"),
        ("REGEL022", "REGEL022"),
        ("van den Broeke et al. (2008)", "BROEKE08"),
        ("Broeke et al. (2008)", "BROEKE08"),
        ("Du et al. (2013)", "DUETAL13"),
        ("Okafor (2021)", "OKAFSEUL"),
        ("Okafor et Fischer (2021)", "OKAFDEUX"),
        ("Fischer, Smeets et al. (2012)", "FISCHERA"),
    ] {
        assert_eq!(citees.trouver(dite).map_or("", |c| c.key), attendue, "{dite}");
    }
}

#[test]
fn au_moindre_doute_rien() {
    let (_d, _base, b) = commune();
    let cat = b.catalogue().unwrap();
    let citees = Citees::new(&b, &cat);
    for dite in [
        // Deux articles possibles, ou une lettre que Zotero n'a pas.
        "Fischer et al. (2012)", "Fischer 2012", "Knap et al. (1999a)",
        // Le bon premier auteur, mais pas cet article.
        "Knap (1998)", "Knap et Brock (1999)", "Knap, Oerlemans et al. (1999)", "Solberg et al. (2022)",
        "Okafor et al. (2021)", "Brock et al. (1999)", "Knap, Brock, Oerlemans, Willis et al. (1999)",
        // Des mots du titre ne nomment personne.
        "Refreezing 2022", "Personne (2022)", "2022", "(2022)", "et al. 1999", "", "é", "Knap", "CORBEIL1", "????????",
    ] {
        assert!(citees.trouver(dite).is_none(), "{dite}");
    }
}
