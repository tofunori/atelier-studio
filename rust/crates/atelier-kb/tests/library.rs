//! Ce que l'agent du chat lit dans la bibliothèque : le bon article, des
//! passages exacts avec leur vraie page, et la raison quand il n'y a rien.

use atelier_kb::library::{Library, Voulues};
use atelier_zotero::essai::{annotations_atelier, bibliotheque, ecrire_annotations, Base, TEXTE_REGEL};
use atelier_zotero::Biblio;
use serde_json::{json, Value};
use std::sync::Once;
use tempfile::TempDir;

/// À la place de PDFium : `x.pdf` rend le contenu de `x.pdf.pages`, et échoue
/// s'il n'y en a pas.
fn faux_outil() {
    static UNE_FOIS: Once = Once::new();
    UNE_FOIS.call_once(|| {
        use std::os::unix::fs::PermissionsExt;
        let outil = std::env::temp_dir().join(format!("faux-pdftotext-{}", std::process::id()));
        std::fs::write(&outil, "#!/bin/sh\nfor a in \"$@\"; do case \"$a\" in *.pdf) exec cat \"$a.pages\";; esac; done\nexit 1\n").unwrap();
        std::fs::set_permissions(&outil, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("ATELIER_PDFTOTEXT", outil);
    });
}

const PAGE_1: &str = "Refreezing of meltwater in a cold firn pack\n\nWe measured how much of the summer melt stays in the firn at three sites of an invented glacier during two seasons.\n";
const PAGE_2: &str = "Results show that refreezing retained 44 % of the meltwater produced above the equilibrium line during the warmest week of the summer.\n\nDensity was recorded every day with a probe lowered in the same borehole, without any correction for the tube.\n";
const PAGE_3: &str = "Later, refreezing slowed as the pack warmed, and most of the meltwater left the pack before the end of the season.\n";

fn commune() -> (TempDir, Base, Library) {
    faux_outil();
    let d = tempfile::tempdir().unwrap();
    let base = bibliotheque(&d.path().join("Zotero"));
    ecrire_annotations(&d.path().join("app"), &annotations_atelier());
    let library = Library::new(Biblio::new(&d.path().join("Zotero"), &d.path().join("app")));
    let pdf = library.biblio().chemin("PDFREGEL", "Solberg et Nakamura - 2022 - Refreezing.pdf");
    std::fs::write(format!("{}.pages", pdf.display()), [PAGE_1, PAGE_2, PAGE_3].join("\u{c}")).unwrap();
    (d, base, library)
}

fn cles(r: &Value) -> Vec<&str> {
    r["results"].as_array().unwrap().iter().map(|x| x["key"].as_str().unwrap()).collect()
}

#[test]
fn chercher_dit_quel_article_et_ou_il_repond() {
    let (_d, _base, l) = commune();
    let r = l.search("refreezing meltwater", 10).unwrap();
    assert_eq!(r["ok"], true);
    let premier = &r["results"][0];
    assert_eq!(premier["key"], "REGEL022");
    assert_eq!(premier["article"], "Solberg et Nakamura 2022");
    assert_eq!(premier["title"], "Refreezing of meltwater in a cold firn pack");
    assert_eq!(premier["source"], "Journal of Invented Glaciology");
    assert_eq!(premier["pdf"], true);
    assert_eq!(premier["in"], json!(["notice", "annotations", "text"]));
    assert!(premier["extract"].as_str().unwrap().contains("Refreezing of meltwater"), "{premier}");
    assert!(premier["annotation"].as_str().unwrap().starts_with("p. 3 : refreezing retained"), "{premier}");
    assert!(r.get("indexing").is_none(), "tout est lu : {r}");

    // Nommé comme dans un texte : il passe devant.
    assert_eq!(cles(&l.search("Solberg et al. 2022", 10).unwrap())[0], "REGEL022");
    // Une question entière n'est la phrase de personne : les mots suffisent.
    let r = l.search("how does surface albedo respond when dust layers appear on ice", 5).unwrap();
    assert_eq!(r["results"][0]["key"], "ALBEDO19");
    assert_eq!(r["results"][0]["in"], json!(["words"]));
    // La clé d'un groupe est celle qu'attend la citation de Word.
    assert!(cles(&l.search("copie du labo", 10).unwrap()).contains(&"5550001/REGEL022"));
    let r = l.search("impossible melt rates", 10).unwrap();
    assert_eq!((&r["results"][0]["retracted"], &r["results"][0]["pdf"]), (&json!(true), &json!(false)));
    assert_eq!(l.search("introuvablissime", 10).unwrap()["results"], json!([]));
    assert_eq!(l.search("glacier OR firn NEAR( \"*", 2).unwrap()["ok"], true);
    assert!(l.search("  ", 10).unwrap_err().contains("query manquant"));
}

#[test]
fn les_passages_d_un_article_portent_leur_vraie_page() {
    let (_d, _base, l) = commune();
    for article in ["Solberg et Nakamura 2022", "REGEL022", "10.5555/regel.2022", "PDFREGEL"] {
        let r = l.passages(Some(article), "how much meltwater is retained by refreezing", 3).unwrap();
        assert_eq!(r["article"]["key"], "REGEL022", "{article}");
        let p = &r["passages"][0];
        assert_eq!(p["page"], 2);
        assert_eq!(p["quote"], "Results show that refreezing retained 44 % of the meltwater produced above the equilibrium line during the warmest week of the summer.");
        let lien = p["markdownLink"].as_str().unwrap();
        assert!(lien.starts_with("[Ouvrir le passage — p. 2](#atelier-zotero-passage?key=REGEL022&pdfKey=PDFREGEL&file="), "{lien}");
        assert!(lien.contains("&page=2&quote=Results+show"), "{lien}");
    }
    // Celui du groupe garde sa clé nue dans le lien : le lecteur l'exige.
    let r = l.passages(Some("5550001/REGEL022"), "firn", 3).unwrap();
    assert_eq!(r["article"]["key"], "5550001/REGEL022");
}

/// Le titre, les auteurs et « Abstract » n'ont pas de point : sans cela ils
/// entreraient dans la citation, puis dans le surlignage.
#[test]
fn la_citation_est_une_phrase_sans_les_titres_d_au_dessus() {
    let (_d, _base, l) = commune();
    let pdf = l.biblio().chemin("PDFSUPPL", "supplement.pdf");
    let pages = [
        "Frontiers of Invented Snow, 2013\n\nAn intercomparison of surface albedo products over the\nInvented Icefield from repeat surveys\nIngrid Solberg and Haruka Nakamura\nAbstract\nMean summer albedo over bare ice was 0.23, with the lowest\nvalues close to the terminus of the glacier. Discharge peaked\nin the afternoon and lagged surface melt by nine hours.",
        "1. Introduction\nCryoconite controls the energy balance of an ablation zone over the\nInvented Ice Sheet and its long decrease drives the loss of mass.\n4 Conclusions\nPenitentes appear only above the firn line, where the air stays dry\nduring the whole season.",
    ];
    std::fs::write(format!("{}.pages", pdf.display()), pages.join("\u{c}")).unwrap();
    let cite = |q: &str| l.passages(Some("PDFSUPPL"), q, 1).unwrap()["passages"][0]["quote"].as_str().unwrap().to_owned();
    assert_eq!(cite("bare ice albedo"), "Mean summer albedo over bare ice was 0.23, with the lowest values close to the terminus of the glacier.");
    // Une majuscule en début de ligne ne coupe pas une phrase.
    assert_eq!(cite("cryoconite"), "Cryoconite controls the energy balance of an ablation zone over the Invented Ice Sheet and its long decrease drives the loss of mass.");
    assert_eq!(cite("penitentes"), "Penitentes appear only above the firn line, where the air stays dry during the whole season.");
    // Quand c'est le titre qui répond, c'est lui, sans ses auteurs.
    assert_eq!(cite("intercomparison of products"), "An intercomparison of surface albedo products over the Invented Icefield from repeat surveys");
}

/// « et al. 1987 » et « Fig. 3 » ne finissent pas une phrase.
#[test]
fn une_abreviation_ne_coupe_pas_la_citation() {
    let (_d, _base, l) = commune();
    let pdf = l.biblio().chemin("PDFSUPPL", "supplement.pdf");
    let phrase = "Grain growth follows the law of Okafor et al. 1987 and its extension by Moreau et al. 2014, as shown in Fig. 3 for every site.";
    std::fs::write(format!("{}.pages", pdf.display()), format!("{phrase} Later work by Fischer et al. The probe was lowered every day in the same borehole.")).unwrap();
    let r = l.passages(Some("PDFSUPPL"), "grain growth law extension", 3).unwrap();
    assert_eq!(r["passages"][0]["quote"], phrase);
}

/// Les titres d'une bibliographie portent les mots de la question, mais
/// l'article n'y affirme rien : elle ne répond que si rien d'autre ne répond.
#[test]
fn la_bibliographie_ne_passe_pas_pour_l_article() {
    let (_d, _base, l) = commune();
    let pdf = l.biblio().chemin("PDFSUPPL", "supplement.pdf");
    let pages = [
        "Penitentes grew faster on clean ice during the driest summers of the record (Okafor 1988; Moreau and Fischer 1999; Tremblay 2004).",
        "We thank the invented station for its hospitality during two seasons on the glacier.\n7. References\nOkafor C (1988). Penitentes on clean ice in the driest summers. Invented Journal of Glaciology, 38(4), 1228-1240.\nMoreau T, Fischer A (1999). Penitentes, clean ice and dry summers: a review. Invented Cryosphere, 61(2), 331-344.",
        "Tremblay R (2004). Penitentes and clean ice in the driest summers of the record. Invented Letters, 12, 45-61.\n\nAppendix A\nPenitentes were measured with a ruler at each stake of the clean ice transect, twice a month.",
    ];
    std::fs::write(format!("{}.pages", pdf.display()), pages.join("\u{c}")).unwrap();
    let r = l.passages(Some("PDFSUPPL"), "penitentes clean ice driest summers", 5).unwrap();
    let citations: Vec<&str> = r["passages"].as_array().unwrap().iter().map(|p| p["quote"].as_str().unwrap()).collect();
    assert_eq!(citations.len(), 2, "{citations:?}");
    assert!(citations[0].starts_with("Penitentes grew faster") && citations[1].starts_with("Penitentes were measured"), "{citations:?}");
    let r = l.passages(Some("PDFSUPPL"), "letters", 5).unwrap();
    assert_eq!(r["passages"][0]["page"], 3, "{r}");
}

/// Deux morceaux voisins se recouvrent : la phrase commune ne sort qu'une fois.
#[test]
fn une_phrase_n_est_rendue_qu_une_fois() {
    let (_d, _base, l) = commune();
    let pdf = l.biblio().chemin("PDFSUPPL", "supplement.pdf");
    let phrase = "Nothing in this sentence answers the question, it only fills the page. ";
    let page = format!("{}Supraglacial lakes drained within two days at every site. {}Lakes were mapped once.", phrase.repeat(9), phrase.repeat(9));
    std::fs::write(format!("{}.pages", pdf.display()), page).unwrap();
    let r = l.passages(Some("PDFSUPPL"), "supraglacial lakes drained", 5).unwrap();
    let citations: Vec<&str> = r["passages"].as_array().unwrap().iter().map(|p| p["quote"].as_str().unwrap()).collect();
    assert_eq!(citations.iter().filter(|q| q.starts_with("Supraglacial")).count(), 1, "{citations:?}");
}

/// Un article à moi, aussi partagé dans un groupe, reste un seul article : il
/// ne prend pas deux fois la place, et c'est ma copie qui se cite.
#[test]
fn l_article_d_un_groupe_ne_double_pas_le_mien() {
    let (_d, base, l) = commune();
    let copie = base.notice_de(2, "journalArticle", "COPIELAB", &[("title", "Refreezing of meltwater in a cold firn pack"), ("date", "2022-03-00 03/2022")]);
    base.auteur(copie, "author", "Ingrid", "Solberg");
    base.auteur(copie, "author", "Haruka", "Nakamura");
    base.pdf(copie, "PDFCOPIE", "copie.pdf", Some(TEXTE_REGEL));
    let pdf = l.biblio().chemin("PDFCOPIE", "copie.pdf");
    std::fs::write(format!("{}.pages", pdf.display()), [PAGE_1, PAGE_2, PAGE_3].join("\u{c}")).unwrap();
    let r = l.passages(None, "meltwater retained by refreezing", 5).unwrap();
    let rendus: Vec<_> = r["passages"].as_array().unwrap().iter().map(|p| (p["key"].as_str().unwrap(), p["quote"].as_str().unwrap())).collect();
    assert_eq!(rendus.iter().filter(|(_, q)| q.contains("44 %")).count(), 1, "{rendus:?}");
    assert!(rendus.iter().all(|(cle, _)| *cle != "5550001/COPIELAB"), "{rendus:?}");
}

/// La recherche part de l'index : aucun PDF n'a été ouvert avant, et seuls
/// ceux qui répondent le sont.
#[test]
fn toute_la_bibliotheque_repond_sans_rien_avoir_ouvert() {
    let (d, base, l) = commune();
    for i in 0..20 {
        let cle = format!("AUTRE{i:03}");
        let n = base.notice("journalArticle", &cle, &[("title", "Something else")]);
        base.pdf(n, &format!("PDFAU{i:03}"), "autre.pdf", Some("Nothing about the subject here."));
    }
    let r = l.passages(None, "meltwater retained by refreezing", 5).unwrap();
    let p = &r["passages"][0];
    assert_eq!((&p["key"], &p["page"], &p["article"]), (&json!("REGEL022"), &json!(2), &json!("Solberg et Nakamura 2022")));
    assert!(p["context"].as_str().unwrap().contains("44 %"));
    assert!(r["passages"].as_array().unwrap().iter().filter(|p| p["key"] == "REGEL022").count() <= 2);
    assert_eq!(std::fs::read_dir(d.path().join("app/zotero-passages")).unwrap().count(), 1);

    let rien = l.passages(None, "xylophone", 5).unwrap();
    assert_eq!(rien["passages"], json!([]));
    assert!(rien["hint"].as_str().unwrap().contains("aucun passage"));
}

/// Sans PDFium, le texte de Zotero sert, mais il ne dit pas les pages : aucune
/// n'est inventée.
#[test]
fn sans_les_pages_aucune_page_n_est_inventee() {
    let (_d, _base, l) = commune();
    let r = l.passages(Some("Nakamura 2019"), "bare ice albedo and dust layers", 3).unwrap();
    let p = &r["passages"][0];
    assert!(p.get("page").is_none(), "{p}");
    assert!(p["quote"].as_str().unwrap().starts_with("Bare ice albedo dropped to 0.23"));
    let lien = p["markdownLink"].as_str().unwrap();
    assert!(lien.starts_with("[Ouvrir le passage](#") && !lien.contains("page="), "{lien}");
    let r = l.read("Nakamura 2019", None).unwrap();
    assert_eq!((&r["pages"][0]["part"], &r["lastPart"]), (&json!(1), &json!(1)));
    assert!(r["pages"][0].get("page").is_none());
}

#[test]
fn lire_page_par_page_et_annoncer_la_suite() {
    let (_d, _base, l) = commune();
    let pages = |r: &Value| r["pages"].as_array().unwrap().iter().map(|p| p["page"].as_u64().unwrap()).collect::<Vec<_>>();
    let r = l.read("Solberg et Nakamura 2022", None).unwrap();
    assert_eq!((pages(&r), &r["lastPage"], r.get("next")), (vec![1, 2, 3], &json!(3), None));
    assert_eq!(r["pages"][1]["text"], PAGE_2.trim());
    assert_eq!(r["otherPdfs"], json!([{"article": "PDFSUPPL", "pdfFile": "supplement.pdf"}]));
    for (demande, attendu) in [("2", vec![2]), ("2-3", vec![2, 3]), ("2-", vec![2, 3]), ("-2", vec![1, 2]), (" 3 – 9 ", vec![3])] {
        assert_eq!(pages(&l.read("REGEL022", Some(demande)).unwrap()), attendu, "{demande}");
    }
    assert!(l.read("REGEL022", Some("9")).unwrap_err().contains("finit à la page 3"));
    assert!(l.read("REGEL022", Some("deux")).unwrap_err().contains("« 3-7 »"));
    assert!(l.read("REGEL022", Some("0")).is_err());

    // Un long rapport : la réponse passe le pont, et dit où reprendre.
    let pdf = l.biblio().chemin("PDFSUPPL", "supplement.pdf");
    let page = "é\"glacier\n".repeat(900);
    std::fs::write(format!("{}.pages", pdf.display()), vec![page.as_str(); 30].join("\u{c}")).unwrap();
    let r = l.read("PDFSUPPL", None).unwrap();
    assert!(r.to_string().len() < 110_000, "{}", r.to_string().len());
    let suite = r["next"].as_str().unwrap().to_owned();
    assert_eq!(suite, format!("{}-", pages(&r).len() + 1));
    assert_eq!(pages(&l.read("PDFSUPPL", Some(&suite)).unwrap())[0], pages(&r).len() as u64 + 1);
    // Une seule page démesurée se coupe, et le dit. Le PDF a changé : son
    // texte gardé ne sert plus.
    std::fs::write(&pdf, b"%PDF-1.4 seconde version").unwrap();
    std::fs::write(format!("{}.pages", pdf.display()), "氷\"".repeat(200_000)).unwrap();
    let r = l.read("PDFSUPPL", None).unwrap();
    assert_eq!(r["pages"][0]["cut"], true);
    assert!(r.to_string().len() < 120_000, "{}", r.to_string().len());
}

#[test]
fn ce_qui_ne_se_lit_pas_dit_pourquoi() {
    let (_d, base, l) = commune();
    for (article, raison) in [("RAPPORT1", "absent de l'ordinateur"), ("Bergeron 2020", "fichier lié"), ("MacLeod", "pas de PDF")] {
        let r = l.read(article, None).unwrap();
        assert!(r["ok"] == false && r["error"].as_str().unwrap().contains(raison), "{r}");
        assert!(l.passages(Some(article), "melt", 3).unwrap_err().contains(raison));
    }
    let resume = base.notice("journalArticle", "RESUME01", &[("title", "Only an abstract"), ("abstractNote", "Snow melts.")]);
    base.auteur(resume, "author", "Chidi", "Okafor");
    assert_eq!(l.read("RESUME01", None).unwrap()["abstract"], "Snow melts.");

    // Deux numérisations sans texte : c'est cela, pas « aucun passage ».
    let scans = base.notice("report", "NUMERISE", &[("title", "Scanned field books")]);
    for cle in ["PDFSCAN1", "PDFSCAN2"] {
        base.pdf(scans, cle, "scan.pdf", Some(""));
        std::fs::write(l.biblio().chemin(cle, "scan.pdf.pages"), "\u{c}\u{c}").unwrap();
    }
    let raison = l.passages(Some("NUMERISE"), "melt", 3).unwrap_err();
    assert!(raison.contains("Aucun texte extractible"), "{raison}");
    assert!(l.read("NUMERISE", None).unwrap()["error"].as_str().unwrap().contains("Aucun texte extractible"));
    // Qu'un seul des deux se lise, et c'est lui qu'on lit.
    std::fs::write(l.biblio().chemin("PDFSCAN2", "scan.pdf.pages"), PAGE_3).unwrap();
    let r = l.read("NUMERISE", None).unwrap();
    assert!(r["pages"][0]["text"].as_str().unwrap().contains("refreezing slowed"), "{r}");
    assert_eq!(r["otherPdfs"], json!([{"article": "PDFSCAN1", "pdfFile": "scan.pdf"}]));
    assert_eq!(l.passages(Some("NUMERISE"), "refreezing", 3).unwrap()["passages"][0]["page"], 1);

    let r = l.read("Personne 1999", None).unwrap();
    assert!(r["ok"] == false && r["error"].as_str().unwrap().contains("aucun article"), "{r}");
    let r = l.passages(Some("melt rates"), "melt", 3).unwrap();
    assert!(r["error"].as_str().unwrap().contains("ne désigne pas un seul article"), "{r}");
    let cles: Vec<&str> = r["candidates"].as_array().unwrap().iter().map(|c| c["key"].as_str().unwrap()).collect();
    assert_eq!(cles, ["RETIREE2", "RETIREE1"]);

    let vide = tempfile::tempdir().unwrap();
    let absente = Library::new(Biblio::new(&vide.path().join("Zotero"), vide.path()));
    assert!(absente.search("firn", 5).unwrap_err().contains("bibliothèque Zotero introuvable"));
}

#[test]
fn les_annotations_des_deux_origines_s_ouvrent_a_leur_page() {
    let (_d, _base, l) = commune();
    let r = l.annotations("REGEL022", &Voulues::default()).unwrap();
    let a = r["annotations"].as_array().unwrap();
    assert_eq!(a.len(), 4, "{r}");
    assert_eq!(a.iter().filter(|x| x["from"] == "atelier").count(), 2);
    let zotero = a.iter().find(|x| x["id"] == "ANNOT001").unwrap();
    assert_eq!((&zotero["page"], &zotero["note"]), (&json!(3), &json!("Comparer avec nos carottes")));
    assert!(zotero["markdownLink"].as_str().unwrap().contains("&page=3&quote=refreezing"));
    assert_eq!(r["notes"][0]["text"], "Lecture\nBon exemple & clair.\nÀ citer");
    // Un PDF nommé ne rend que les siennes.
    let r = l.annotations("PDFSUPPL", &Voulues::default()).unwrap();
    assert_eq!((&r["annotations"], &r["notes"][0]["title"]), (&json!([]), &json!("Lecture")));
    assert_eq!(l.annotations("LIVREDIR", &Voulues::default()).unwrap()["hint"], "aucune annotation");
    // Avec des mots, l'article ne rend que ce qui les porte.
    let r = l.annotations("REGEL022", &Voulues::lire("carottes", false)).unwrap();
    assert_eq!((r["annotations"].as_array().unwrap().len(), &r["notes"]), (1, &json!([])), "{r}");
    assert_eq!(r["annotations"][0]["color"], "jaune");
}

fn toutes(l: &Library, query: &str, notes_seules: bool, limite: usize) -> Value {
    l.toutes_les_annotations(&Voulues::lire(query, notes_seules), limite).unwrap()
}

/// Chaque annotation rendue : article, puis note ou passage.
fn rendues(r: &Value) -> Vec<(&str, &str)> {
    let mut liste = Vec::new();
    for article in r["articles"].as_array().unwrap() {
        for a in ["annotations", "notes"].iter().filter_map(|cle| article[cle].as_array()).flatten() {
            liste.push((article["article"].as_str().unwrap(), a["note"].as_str().or(a["text"].as_str()).unwrap()));
        }
    }
    liste
}

/// « Qu'ai-je noté pour la discussion ? » : un appel, tous les articles.
#[test]
fn toutes_mes_annotations_repondent_d_un_coup() {
    let (_d, base, l) = commune();
    let pdf: i64 = base.db.query_row("SELECT itemID FROM items WHERE key = 'PDFALBED'", [], |r| r.get(0)).unwrap();
    base.annotation(pdf, "ANNOTDIS", 1, 0, "Bare ice albedo dropped to 0.23", "Pour la discussion : la poussière");
    base.annotation(pdf, "ANNOTSUR", 1, 0, "Surface albedo controls the melt", "");

    let r = toutes(&l, "", false, 40);
    // Quatre annotations et une note de Solberg, deux de Nakamura, et celle
    // d'un PDF jeté, qui n'a plus de notice : rien ne manque.
    assert_eq!((&r["found"], &r["inArticles"], r.get("omitted")), (&json!(8), &json!(3), None), "{r}");
    let solberg = &r["articles"][0];
    assert_eq!((&solberg["key"], &solberg["title"]), (&json!("REGEL022"), &json!("Refreezing of meltwater in a cold firn pack")));
    assert_eq!(solberg["notes"][0]["title"], "Lecture");
    let a = &solberg["annotations"][0];
    assert_eq!((&a["page"], &a["color"], a.get("file"), a.get("kind")), (&json!(1), &json!("vert"), None, None), "{a}");
    assert_eq!(a["claude"], true, "ce que Claude a posé se dit");
    let perdu = r["articles"].as_array().unwrap().iter().find(|x| x["article"] == "PDFJETE1").unwrap();
    assert!(perdu["missing"].as_str().unwrap().contains("sans notice") && perdu["annotations"][0].get("markdownLink").is_none(), "{perdu}");

    // Seulement ce qui est écrit, et chaque passage s'ouvre à sa page.
    let r = toutes(&l, "", true, 40);
    assert_eq!(rendues(&r).len(), 5, "{r}");
    let r = toutes(&l, "discussion", true, 40);
    assert_eq!(rendues(&r), [("Nakamura et al. 2019", "Pour la discussion : la poussière")]);
    let lien = r["articles"][0]["annotations"][0]["markdownLink"].as_str().unwrap();
    assert!(lien.starts_with("[Ouvrir le passage — p. 1](#atelier-zotero-passage?key=ALBEDO19&pdfKey=PDFALBED&"), "{lien}");

    // Un mot suffit, dans la note ou le passage, sans accent ni pluriel ; celle
    // qui en porte le plus vient d'abord, avec son article.
    let r = toutes(&l, "albédos poussières meltwater", false, 40);
    assert_eq!(r["articles"][0]["key"], "ALBEDO19");
    assert_eq!(r["found"], 3, "{r}");
    assert_eq!(toutes(&l, "\"albedo controls\"", false, 40)["found"], 1);
    assert_eq!(toutes(&l, "ice", false, 40)["found"], 1);
    let rien = toutes(&l, "xylophone", false, 40);
    assert!(rien["articles"] == json!([]) && rien["hint"].as_str().unwrap().contains("sans query"), "{rien}");
}

/// Un article très annoté ne chasse pas les autres, et ce qui manque se dit.
#[test]
fn quand_tout_ne_passe_pas_chaque_article_garde_une_place() {
    let (_d, base, l) = commune();
    for i in 0..3 {
        let n = base.notice("journalArticle", &format!("ARTICL{i:02}"), &[("title", "Dust on glaciers"), ("date", "2020-00-00 2020")]);
        base.auteur(n, "author", "", &format!("Auteur {i}"));
        let pdf = base.pdf(n, &format!("PDFART{i:02}"), "a.pdf", Some(""));
        for j in 0..(1 + 40 * i64::from(i == 0)) {
            base.annotation(pdf, &format!("AN{i}{j:05}"), 1, j, &format!("Dust passage {j}"), "");
        }
    }
    let r = toutes(&l, "dust", false, 5);
    assert_eq!((&r["found"], &r["inArticles"], &r["omitted"]), (&json!(43), &json!(3), &json!(38)), "{r}");
    let par_article: Vec<_> = r["articles"].as_array().unwrap().iter().map(|a| (a["annotations"].as_array().unwrap().len(), a["more"].as_u64())).collect();
    assert_eq!(par_article, [(3, Some(38)), (1, None), (1, None)]);
    // Dans l'ordre des pages.
    assert_eq!(rendues(&r)[..3], [("Auteur 0 2020", "Dust passage 0"), ("Auteur 0 2020", "Dust passage 1"), ("Auteur 0 2020", "Dust passage 2")]);

    // Des centaines de longs passages : la réponse passe le pont.
    let n = base.notice("report", "LONGLONG", &[("title", "Long")]);
    let pdf = base.pdf(n, "PDFLONG1", "long.pdf", Some(""));
    for j in 0..300 {
        base.annotation(pdf, &format!("LO{j:06}"), 1, j, &"é\"glacier ".repeat(100), "");
    }
    let r = toutes(&l, "glacier", false, 1_000);
    assert!(r.to_string().len() < 110_000, "{}", r.to_string().len());
    assert!(r["omitted"].as_u64().unwrap() > 200 && !rendues(&r).is_empty());
    assert!(r["hint"].as_str().unwrap().contains("précise query"));

    // Une longue note de Zotero ne rend que ses lignes qui répondent.
    base.note(n, "NOTELONG", "Résumé", &format!("<p>Résumé</p>{}<p>Le névé perd ses penitentes.</p>", "<p>Autre chose ici.</p>".repeat(200)));
    let r = toutes(&l, "pénitentes", false, 40);
    assert_eq!(r["articles"][0]["notes"], json!([{"title": "Résumé", "text": "Le névé perd ses penitentes.", "cut": true}]), "{r}");
}
