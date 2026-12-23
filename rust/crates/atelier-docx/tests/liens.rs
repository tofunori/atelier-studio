//! Liens comme dans Word : posés sur un passage ou écrits au curseur, changés,
//! retirés, et une frappe à leurs bords qui reste à côté.

mod common;

use atelier_docx::ops::{self, Op};
use atelier_docx::review::{Decision, decide_all};
use atelier_docx::{Docx, check};
use common::*;
use serde_json::{Value, json};

/// Un Word français : le style des liens s'appelle « Hyperlink », sous
/// l'identifiant `Lienhypertexte`.
const STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="character" w:default="1" w:styleId="Policepardfaut"><w:name w:val="Default Paragraph Font"/></w:style><w:style w:type="character" w:styleId="Lienhypertexte"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style></w:styles>"#;
/// Le même, avant qu'on y ait jamais mis de lien.
const BARE: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="character" w:default="1" w:styleId="Policepardfaut"><w:name w:val="Default Paragraph Font"/></w:style></w:styles>"#;
const RELS: &str = "word/_rels/document.xml.rels";
const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

fn doc(body: &[&str]) -> Docx {
    with(body, STYLES)
}

/// Ces paragraphes, et deux adresses déjà dans le paquet (`rIdA`, `rIdB`).
fn with(body: &[&str], styles: &str) -> Docx {
    let (_, rels) = entries(&build("christophe")).into_iter().find(|(n, _)| n == RELS).unwrap();
    let hl = |id: &str, to: &str| format!(r#"<Relationship Id="{id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="{to}" TargetMode="External"/>"#);
    let rels = String::from_utf8(rels).unwrap().replace("</Relationships>", &format!("{}{}</Relationships>", hl("rIdA", "https://exemple.ca/a"), hl("rIdB", "https://exemple.ca/b?x=1&amp;y=2")));
    with_body_and(&body.iter().map(|p| format!("<w:p>{p}</w:p>")).collect::<Vec<_>>(), &[("word/styles.xml", styles), (RELS, &rels)])
}

fn run(text: &str) -> String {
    format!("<w:r><w:t xml:space=\"preserve\">{text}</w:t></w:r>")
}

fn link(rel: &str, text: &str) -> String {
    format!("<w:hyperlink r:id=\"{rel}\"><w:r><w:rPr><w:rStyle w:val=\"Lienhypertexte\"/></w:rPr><w:t xml:space=\"preserve\">{text}</w:t></w:r></w:hyperlink>")
}

fn play(d: &mut Docx, op: Value, tracked: bool) -> Result<Value, String> {
    let r = ops::apply(d, &serde_json::from_value::<Op>(op).unwrap(), tracked, &sig("Thierry")).map_err(|e| e.0)?;
    // Relu par l'éditeur, sans défaut que Word réparerait.
    let mut again = reopen(d);
    assert!(check::problems(&mut again).unwrap().is_empty(), "{:?}", check::problems(&mut again).unwrap());
    again.model().unwrap();
    Ok(r)
}

fn put(d: &mut Docx, start: usize, end: usize, url: &str, text: Option<&str>) -> Result<Value, String> {
    play(d, json!({"op": "link", "paragraph": "p0", "start": start, "end": end, "url": url, "text": text}), false)
}

fn typed(d: &mut Docx, start: usize, end: usize, with: &str, tracked: bool) {
    play(d, json!({"op": "replace_range", "paragraph": "p0", "start": start, "end": end, "with": with}), tracked).unwrap();
}

/// Le premier paragraphe, les liens entre crochets : `[texte](adresse)`, ce
/// qui en a l'allure entre `_`, ce qui est ajouté entre `+`, barré entre `-`.
fn read(d: &mut Docx) -> String {
    at(d, 0)
}

fn at(d: &mut Docx, i: usize) -> String {
    let p = d.model().unwrap().paragraphs[i].clone();
    let mut out = String::new();
    let mut open: Option<String> = None;
    for s in &p.segments {
        if s.link != open {
            if let Some(url) = open.take() {
                out += &format!("]({url})");
            }
            if s.link.is_some() {
                out.push('[');
            }
            open = s.link.clone();
        }
        let look = s.u && s.color.as_deref() == Some("0563C1");
        let mut t = if look { format!("_{}_", s.text) } else { s.text.clone() };
        match s.rev {
            Some("ins") => t = format!("+{t}+"),
            Some("del") => t = format!("-{t}-"),
            _ => {}
        }
        out += &t;
    }
    if let Some(url) = open {
        out += &format!("]({url})");
    }
    out
}

/// Les `w:hyperlink` du paragraphe `i` : combien, et bien formés (jamais l'un
/// dans l'autre, jamais vides).
fn links(d: &Docx, i: usize) -> usize {
    let src = d.document_xml();
    let doc = roxmltree::Document::parse(src).unwrap();
    let is = |n: roxmltree::Node, name: &str| n.tag_name().name() == name && n.tag_name().namespace() == Some(W);
    let p = doc.descendants().filter(|n| is(*n, "p")).nth(i).unwrap();
    let all: Vec<_> = p.descendants().filter(|n| is(*n, "hyperlink")).collect();
    for l in &all {
        assert!(!l.ancestors().skip(1).any(|a| is(a, "hyperlink") || is(a, "ins")), "{src}");
        assert!(l.descendants().any(|n| is(n, "r")), "lien vide : {src}");
    }
    all.len()
}

#[test]
fn un_lien_se_pose_se_change_et_se_retire() {
    let mut d = doc(&[&run("Voir le dépôt du projet.")]);
    let r = put(&mut d, 8, 13, "exemple.ca/dépôt", None).unwrap();
    assert_eq!(r, json!({"start": 8, "end": 13, "url": "https://exemple.ca/d%C3%A9p%C3%B4t", "changes": []}));
    assert_eq!(read(&mut d), "Voir le [_dépôt_](https://exemple.ca/d%C3%A9p%C3%B4t) du projet.");
    assert!(d.document_xml().contains("<w:rStyle w:val=\"Lienhypertexte\"/>"), "le style du document, sous son identifiant");
    // Le curseur au milieu, ou une partie du mot : tout le lien.
    let r = put(&mut d, 10, 10, "https://exemple.ca/b?x=1&y=2", None).unwrap();
    assert_eq!((&r["start"], &r["end"]), (&json!(8), &json!(13)));
    assert_eq!(read(&mut d), "Voir le [_dépôt_](https://exemple.ca/b?x=1&y=2) du projet.");
    // L'adresse était déjà dans le paquet : sa relation resert.
    assert!(d.document_xml().contains("r:id=\"rIdB\""));
    put(&mut d, 9, 11, "", None).unwrap();
    assert_eq!(read(&mut d), "Voir le dépôt du projet.");
    assert_eq!(links(&d, 0), 0);
    assert!(!d.document_xml().contains("rStyle w:val=\"Lien"), "{}", d.document_xml());
    assert_eq!(put(&mut d, 9, 11, "", None).unwrap_err(), "pas de lien à cet endroit");
}

#[test]
fn sans_selection_le_lien_s_ecrit() {
    let mut d = doc(&[&run("Voir , merci.")]);
    let r = put(&mut d, 5, 5, "doi:10.5194/tc-14-1", Some("notre article")).unwrap();
    assert_eq!((&r["start"], &r["end"]), (&json!(5), &json!(18)));
    assert_eq!(read(&mut d), "Voir [_notre article_](https://doi.org/10.5194/tc-14-1), merci.");
    // Sans texte, l'adresse telle qu'on l'a tapée.
    put(&mut d, 0, 0, "exemple.ca", None).unwrap();
    assert_eq!(read(&mut d), "[_exemple.ca_](https://exemple.ca)Voir [_notre article_](https://doi.org/10.5194/tc-14-1), merci.");
    // Un paragraphe vide.
    let mut d = doc(&["", &run("suite")]);
    put(&mut d, 0, 0, "marie.roy@exemple.ca", Some("Marie")).unwrap();
    assert_eq!(read(&mut d), "[_Marie_](mailto:marie.roy@exemple.ca)");
}

#[test]
fn le_texte_d_un_lien_se_recrit_en_suivi_et_le_lien_non() {
    let body = format!("{}{}{}", run("Voir "), link("rIdA", "ici"), run(" pour la suite."));
    let mut d = doc(&[&body]);
    let op = json!({"op": "link", "paragraph": "p0", "start": 5, "end": 8, "url": "https://exemple.ca/a", "text": "le dépôt"});
    let r = play(&mut d, op, true).unwrap();
    assert_eq!(r["changes"].as_array().unwrap().len(), 2);
    assert_eq!(read(&mut d), "Voir [-_ici_-+_le dépôt_+](https://exemple.ca/a) pour la suite.");
    let mut kept = d.clone();
    decide_all(&mut kept, Decision::Accept, None).unwrap();
    assert_eq!(read(&mut kept), "Voir [_le dépôt_](https://exemple.ca/a) pour la suite.");
    decide_all(&mut d, Decision::Reject, None).unwrap();
    assert_eq!(read(&mut d), "Voir [_ici_](https://exemple.ca/a) pour la suite.");

    // Un lien neuf, écrit en suivi puis refusé : rien n'en reste.
    let mut d = doc(&[&run("Voir .")]);
    play(&mut d, json!({"op": "link", "paragraph": "p0", "start": 5, "end": 5, "url": "exemple.ca", "text": "ici"}), true).unwrap();
    assert_eq!(read(&mut d), "Voir [+_ici_+](https://exemple.ca).");
    decide_all(&mut d, Decision::Reject, None).unwrap();
    assert_eq!((read(&mut d).as_str(), links(&d, 0)), ("Voir .", 0));
}

#[test]
fn ecrire_au_bord_d_un_lien_reste_a_cote() {
    for tracked in [false, true] {
        let new = |t: &str| if tracked { format!("+{t}+") } else { t.to_string() };
        let sentence = format!("{}{}{}", run("Voir "), link("rIdA", "ici"), run(" la suite."));
        // Après, avant, dedans.
        for (pos, want) in [
            (8, format!("Voir [_ici_](https://exemple.ca/a){} la suite.", new("X"))),
            (5, format!("Voir {}[_ici_](https://exemple.ca/a) la suite.", new("X"))),
        ] {
            let mut d = doc(&[&sentence]);
            typed(&mut d, pos, pos, "X", tracked);
            assert_eq!(read(&mut d), want);
        }
        let mut d = doc(&[&sentence]);
        typed(&mut d, 6, 6, "X", tracked);
        assert_eq!(read(&mut d), if tracked { "Voir [_i_+_X_+_ci_](https://exemple.ca/a) la suite." } else { "Voir [_iXci_](https://exemple.ca/a) la suite." });
        // Seul dans son paragraphe : la police du lien, pas son allure.
        let alone = link("rIdA", "ici").replace("<w:rStyle w:val=\"Lienhypertexte\"/>", "<w:rStyle w:val=\"Lienhypertexte\"/><w:sz w:val=\"30\"/>");
        for (pos, want) in [(0, format!("{}[_ici_](https://exemple.ca/a)", new("X"))), (3, format!("[_ici_](https://exemple.ca/a){}", new("X")))] {
            let mut d = doc(&[&alone]);
            typed(&mut d, pos, pos, "X", tracked);
            assert_eq!(read(&mut d), want);
            assert!(d.model().unwrap().paragraphs[0].segments.iter().all(|s| s.size == Some(15.0)));
        }
        // Deux liens qui se touchent : entre les deux.
        let mut d = doc(&[&(link("rIdA", "ici") + &link("rIdB", "là"))]);
        typed(&mut d, 3, 3, " et ", tracked);
        assert_eq!(read(&mut d), format!("[_ici_](https://exemple.ca/a){}[_là_](https://exemple.ca/b?x=1&y=2)", new(" et ")));
    }
}

#[test]
fn ce_qui_remplace_un_bout_de_lien_et_du_texte_sort_du_lien() {
    let sentence = format!("{}{}{}", run("Voir "), link("rIdA", "ici"), run(" la suite."));
    for (s, e, want) in [
        // Tout le texte du lien, ou une partie : le lien reste.
        (5, 8, "Voir [_X_](https://exemple.ca/a) la suite."),
        (6, 8, "Voir [_iX_](https://exemple.ca/a) la suite."),
        // Du lien au texte d'après, et du texte d'avant au lien.
        (6, 12, "Voir [_i_](https://exemple.ca/a)Xsuite."),
        (2, 6, "VoX[_ci_](https://exemple.ca/a) la suite."),
        // Par-dessus le lien : il part.
        (2, 11, "VoX suite."),
    ] {
        let mut d = doc(&[&sentence]);
        typed(&mut d, s, e, "X", false);
        assert_eq!(read(&mut d), want, "{s}..{e}");
    }
    // Deux liens pris ensemble : ce qui les remplace n'est à aucun.
    let mut d = doc(&[&(link("rIdA", "ici") + &link("rIdB", "là"))]);
    typed(&mut d, 1, 4, "X", false);
    assert_eq!(read(&mut d), "[_i_](https://exemple.ca/a)X[_à_](https://exemple.ca/b?x=1&y=2)");
    // Effacé d'un coup : pas de lien vide derrière.
    let mut d = doc(&[&sentence]);
    typed(&mut d, 5, 8, "", false);
    assert_eq!((read(&mut d).as_str(), links(&d, 0)), ("Voir  la suite.", 0));
}

#[test]
fn un_lien_par_dessus_d_autres() {
    let body = format!("{}{}{}{}{}", run("Un "), link("rIdA", "premier"), run(" puis "), link("rIdB", "second"), run(" lien."));
    // De l'intérieur du premier à l'intérieur du second.
    let mut d = doc(&[&body]);
    put(&mut d, 6, 19, "exemple.ca/c", None).unwrap();
    assert_eq!(read(&mut d), "Un [_pre_](https://exemple.ca/a)[_mier puis sec_](https://exemple.ca/c)[_ond_](https://exemple.ca/b?x=1&y=2) lien.");
    assert_eq!(links(&d, 0), 3);
    // Tout, d'un bout à l'autre.
    let mut d = doc(&[&body]);
    put(&mut d, 0, 28, "exemple.ca/c", None).unwrap();
    assert_eq!(read(&mut d), "[_Un premier puis second lien._](https://exemple.ca/c)");
    assert_eq!(links(&d, 0), 1);
}

#[test]
fn un_lien_dans_l_ajout_d_un_autre() {
    let ins = |t: &str| format!("<w:ins w:id=\"900\" w:author=\"Marie Roy\" w:date=\"2026-01-02T03:04:05Z\">{}</w:ins>", run(t));
    let mut d = doc(&[&format!("{}{}{}", run("Avant "), ins("le dépôt du projet"), run(" après."))]);
    play(&mut d, json!({"op": "link", "paragraph": "p0", "start": 9, "end": 14, "url": "exemple.ca", "text": null}), true).unwrap();
    assert_eq!(read(&mut d), "Avant +le +[+_dépôt_+](https://exemple.ca)+ du projet+ après.");
    let m = d.model().unwrap();
    assert!(m.changes.iter().filter(|c| c.paragraph.as_deref() == Some("p0")).all(|c| c.author == "Marie Roy"), "{:?}", m.changes);
    // À cheval sur le texte et l'ajout.
    let mut d = doc(&[&format!("{}{}{}", run("Avant "), ins("le dépôt"), run(" après."))]);
    put(&mut d, 2, 8, "exemple.ca", None).unwrap();
    assert_eq!(read(&mut d), "Av[_ant _+_le_+](https://exemple.ca)+ dépôt+ après.");
    decide_all(&mut d, Decision::Reject, None).unwrap();
    assert_eq!(read(&mut d), "Av[_ant _](https://exemple.ca) après.");
}

#[test]
fn un_champ_hyperlink_se_lit_mais_ne_se_change_pas_ici() {
    let field = r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> HYPERLINK "https://exemple.ca/a" \l "titre" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:rStyle w:val="Lienhypertexte"/></w:rPr><w:t>ici</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>"#;
    let mut d = doc(&[&format!("{}{field}{}", run("Voir "), run(" la suite."))]);
    assert_eq!(read(&mut d), "Voir [_ici_](https://exemple.ca/a#titre) la suite.");
    for (s, e) in [(5, 8), (2, 10)] {
        assert_eq!(put(&mut d, s, e, "exemple.ca", None).unwrap_err(), "ce lien est un champ de Word : il se change dans Word");
    }
    // Un renvoi du document et une ancre sans adresse.
    let mut d = doc(&[&format!("<w:hyperlink w:anchor=\"_Ref7\">{}</w:hyperlink><w:hyperlink r:id=\"rIdA\" w:anchor=\"fin\">{}</w:hyperlink>", run("la figure"), run(" et la fin"))]);
    assert_eq!(read(&mut d), "[la figure](#_Ref7)[ et la fin](https://exemple.ca/a#fin)");
}

#[test]
fn un_signet_du_document() {
    let mark = "<w:bookmarkStart w:id=\"41\" w:name=\"Methodes\"/><w:bookmarkEnd w:id=\"41\"/>";
    let mut d = doc(&[&run("Voir les méthodes."), &format!("{mark}{}", run("Méthodes"))]);
    put(&mut d, 9, 17, "#methodes", None).unwrap();
    assert_eq!(read(&mut d), "Voir les [_méthodes_](#Methodes).");
    assert!(d.document_xml().contains("<w:hyperlink w:anchor=\"Methodes\" w:history=\"1\">"));
    // L'adresse inchangée d'un renvoi se garde, même si son signet est parti.
    let mut d = doc(&[&format!("<w:hyperlink w:anchor=\"_Ref7\">{}</w:hyperlink>", run("la figure"))]);
    put(&mut d, 0, 9, "#_Ref7", Some("la figure 2")).unwrap();
    assert_eq!(read(&mut d), "[la figure 2](#_Ref7)");
    assert_eq!(put(&mut d, 0, 9, "#_Ref8", None).unwrap_err(), "aucun signet « _Ref8 » dans le document");
}

/// Word donne aux lignes d'une table des matières le style des liens, et ne
/// le montre pas : bleues et soulignées, elles jureraient dans la page.
#[test]
fn une_table_des_matieres_n_a_pas_l_allure_des_liens() {
    let mark = |kind: &str| format!("<w:r><w:fldChar w:fldCharType=\"{kind}\"/></w:r>");
    let code = |text: &str| format!("<w:r><w:instrText xml:space=\"preserve\">{text}</w:instrText></w:r>");
    let line = |text: &str, page: &str| {
        let r = |t: &str| format!("<w:r><w:rPr><w:rStyle w:val=\"Lienhypertexte\"/><w:noProof/></w:rPr>{t}</w:r>");
        let field = |kind: &str| r(&format!("<w:fldChar w:fldCharType=\"{kind}\"/>"));
        let pageref = format!("{}{}{}{}{}", field("begin"), r("<w:instrText> PAGEREF _Toc1 \\h </w:instrText>"), field("separate"), r(&format!("<w:t>{page}</w:t>")), field("end"));
        format!("<w:hyperlink w:anchor=\"_Toc1\">{}{}{pageref}</w:hyperlink>", r(&format!("<w:t>{text}</w:t>")), r("<w:tab/>"))
    };
    let mut d = doc(&[
        &format!("{}{}{}{}", mark("begin"), code(" TOC \\o \"1-3\" \\h "), mark("separate"), line("Introduction", "3")),
        &line("Méthodes", "7"),
        &mark("end"),
        &format!("{}{}{}<w:r><w:rPr><w:rStyle w:val=\"Lienhypertexte\"/></w:rPr><w:t>un vrai lien</w:t></w:r>{}", mark("begin"), code(" HYPERLINK \"https://exemple.ca\" "), mark("separate"), mark("end")),
    ]);
    let m = d.model().unwrap();
    let looks = |i: usize| m.paragraphs[i].segments.iter().filter(|s| !s.text.is_empty()).map(|s| (s.label.clone(), s.u, s.color.clone())).collect::<Vec<_>>();
    for (i, text) in [(0, "Introduction"), (1, "Méthodes")] {
        assert!(m.paragraphs[i].text.starts_with(text));
        assert!(looks(i).iter().all(|(kind, u, color)| kind.as_deref() == Some("toc") && !u && color.is_none()), "{:?}", looks(i));
    }
    assert_eq!(looks(3), [(Some("hyperlink".to_string()), true, Some("0563C1".to_string()))]);
}

#[test]
fn l_agent_lit_et_pose_un_lien() {
    let mut d = doc(&[&format!("{}{}{}", run("Voir "), link("rIdA", "ici"), run(" et exemple.ca, puis ici.")), &format!("<w:hyperlink w:anchor=\"_Ref7\">{}</w:hyperlink>", run("figure 2"))]);
    let line = |d: &mut Docx, i: usize| ops::outline(&d.model().unwrap(), i, Some(i + 1), 10_000).lines().find(|l| l.starts_with(&format!("p{i} "))).unwrap().to_string();
    assert_eq!(line(&mut d, 0), "p0 : Voir ici{lien : https://exemple.ca/a} et exemple.ca, puis ici.");
    // Un renvoi que Word a posé lui-même n'apprend rien.
    assert_eq!(line(&mut d, 1), "p1 : figure 2");
    assert!(ops::outline(&d.model().unwrap(), 0, None, 10_000).contains("action link"));
    let ask = |d: &mut Docx, op: Value| play(d, op, true);
    assert!(ask(&mut d, json!({"op": "link_text", "find": "ici", "url": "exemple.ca/c"})).unwrap_err().contains("apparaît 2 fois"));
    ask(&mut d, json!({"op": "link_text", "find": "ici", "occurrence": 2, "url": "exemple.ca/c"})).unwrap();
    ask(&mut d, json!({"op": "link_text", "paragraph": "p0", "find": "exemple.ca", "url": "exemple.ca"})).unwrap();
    // L'adresse qui se lit déjà ne se répète pas.
    assert_eq!(line(&mut d, 0), "p0 : Voir ici{lien : https://exemple.ca/a} et exemple.ca, puis ici{lien : https://exemple.ca/c}.");
    ask(&mut d, json!({"op": "link_text", "find": "Voir ici", "url": ""})).unwrap_err();
    ask(&mut d, json!({"op": "link_text", "find": "ici", "occurrence": 1, "url": "", "text": null})).unwrap();
    assert_eq!(line(&mut d, 0), "p0 : Voir ici et exemple.ca, puis ici{lien : https://exemple.ca/c}.");
}

#[test]
fn dans_une_note_et_sans_le_style() {
    let mut d = with(&[&run("Texte")], BARE);
    play(&mut d, json!({"op": "insert_note", "paragraph": "p0", "at": 5, "text": "Voir le dépôt."}), false).unwrap();
    let note = d.model().unwrap().notes.iter().find(|n| n.paragraphs.iter().any(|p| p.text.contains("dépôt"))).unwrap().paragraphs[0].clone();
    let from = note.text.chars().position(|c| c == 'd').unwrap();
    play(&mut d, json!({"op": "link", "paragraph": note.id, "start": from, "end": from + 5, "url": "exemple.ca"}), false).unwrap();
    let m = d.model().unwrap();
    let s = m.notes.iter().flat_map(|n| &n.paragraphs).flat_map(|p| &p.segments).find(|s| s.link.is_some()).unwrap().clone();
    // Le style est né comme Word l'écrit.
    assert_eq!((s.text.as_str(), s.link.as_deref(), s.u, s.color.as_deref()), ("dépôt", Some("https://exemple.ca"), true, Some("0563C1")));
    let styles = String::from_utf8(entries(&d.to_bytes().unwrap()).into_iter().find(|(n, _)| n == "word/styles.xml").unwrap().1).unwrap();
    assert!(styles.contains(r#"<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="Policepardfaut"/>"#), "{styles}");
}

#[test]
fn un_lien_de_google_docs_perd_son_bleu_avec_son_adresse() {
    let gdoc = "<w:hyperlink r:id=\"rIdA\"><w:r><w:rPr><w:color w:val=\"1155CC\"/><w:u w:val=\"single\"/><w:rtl w:val=\"0\"/></w:rPr><w:t>ici</w:t></w:r></w:hyperlink>";
    let plain = |d: &mut Docx| d.model().unwrap().paragraphs[0].segments.iter().filter(|s| !s.u && s.color.is_none()).map(|s| s.text.clone()).collect::<String>();
    let mut d = doc(&[gdoc]);
    typed(&mut d, 3, 3, " et là", false);
    assert_eq!((read(&mut d).as_str(), plain(&mut d).as_str()), ("[ici](https://exemple.ca/a) et là", " et là"));
    put(&mut d, 0, 3, "", None).unwrap();
    assert_eq!((read(&mut d).as_str(), plain(&mut d).as_str()), ("ici et là", "ici et là"));
}

#[test]
fn entree_et_collage_au_bord_d_un_lien() {
    let sentence = format!("{}{}", run("Voir "), link("rIdA", "ici"));
    let mut d = doc(&[&sentence, &run("Suite.")]);
    play(&mut d, json!({"op": "split", "paragraph": "p0", "at": 8}), false).unwrap();
    assert_eq!((at(&mut d, 0).as_str(), links(&d, 0), links(&d, 1)), ("Voir [_ici_](https://exemple.ca/a)", 1, 0));
    // Ce qu'on colle au bord n'est pas du lien ; dans une sélection qui en
    // sort, non plus.
    for tracked in [false, true] {
        let mut d = doc(&[&sentence, &run("Suite.")]);
        play(&mut d, json!({"op": "insert_runs", "paragraph": "p0", "at": 8, "paragraphs": [[{"text": " gras", "b": true}, {"text": " puis"}], [{"text": "deux"}]]}), tracked).unwrap();
        let clean = |s: String| s.replace('+', "");
        assert_eq!((clean(at(&mut d, 0)), clean(at(&mut d, 1))), ("Voir [_ici_](https://exemple.ca/a) gras puis".into(), "deux".into()));
        let mut d = doc(&[&sentence, &run("Suite.")]);
        play(&mut d, json!({"op": "delete_range", "paragraph": "p0", "start": 6, "to": "p1", "end": 3, "with": "X"}), tracked).unwrap();
        let read: String = d.model().unwrap().paragraphs.iter().take(2).flat_map(|p| p.segments.clone()).filter(|s| s.rev != Some("del")).map(|s| format!("{}{}", s.text, if s.link.is_some() { "°" } else { "" })).collect();
        assert_eq!(read, if tracked { "Voir i°Xte." } else { "Voir i°Xte." });
    }
}

/// Des centaines de gestes : chaque caractère garde le lien que dit la règle,
/// celui qu'on lui a mis ou celui au milieu duquel on l'a écrit.
#[test]
fn au_hasard_chaque_caractere_garde_son_lien() {
    const TEXT: &str = "Voir le dépôt du projet et la note.";
    // Le bout d'un lien coupé au milieu en devient un autre.
    let cut = |want: &mut Vec<(char, Option<usize>)>, urls: &mut Vec<String>, s: usize, e: usize| {
        let Some(old) = want[e..].first().and_then(|x| x.1).filter(|id| want[..s].iter().any(|x| x.1 == Some(*id))) else { return };
        urls.push(urls[old].clone());
        want[e..].iter_mut().filter(|x| x.1 == Some(old)).for_each(|x| x.1 = Some(urls.len() - 1));
    };
    for (seed, tracked) in (1..=40u64).map(|s| (s, s % 2 == 0)) {
        let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let mut below = |n: usize| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state % n as u64) as usize
        };
        let mut d = doc(&[&run(TEXT)]);
        // Un numéro par lien ; un lien coupé en deux en fait deux.
        let mut want: Vec<(char, Option<usize>)> = TEXT.chars().map(|c| (c, None)).collect();
        let mut urls: Vec<String> = Vec::new();
        for step in 0..25 {
            let (what, text) = (below(7), ["a", "é ", "note", ""][below(4)]);
            // Écrire au curseur ; ou, sur un passage, remplacer, effacer, lier.
            let s = below(want.len() + 1);
            let e = if what == 0 && !text.is_empty() { s } else { (s + below(9)).min(want.len()) };
            // Le lien qui tient ce passage, et ses bornes.
            let held = (0..want.len()).filter_map(|k| want[k].1).find_map(|id| {
                let (a, b) = (want.iter().position(|x| x.1 == Some(id))?, want.iter().rposition(|x| x.1 == Some(id))? + 1);
                (a <= s && e <= b && (s < e || a < s && s < b)).then_some((a, b, id))
            });
            let who = sig(if below(3) == 0 { "Marie Roy" } else { "Thierry" });
            let act = |d: &mut Docx, op: Value| ops::apply(d, &serde_json::from_value::<Op>(op).unwrap(), tracked, &who).map_err(|e| e.0);
            let done = match what {
                0..=2 => {
                    want.splice(s..e, text.chars().map(|c| (c, held.map(|h| h.2))));
                    act(&mut d, json!({"op": "replace_range", "paragraph": "p0", "start": s, "end": e, "with": text}))
                }
                // Mettre ou changer un lien.
                3 | 4 if s < e || held.is_some() => {
                    let url = format!("https://exemple.ca/{step}");
                    urls.push(url.clone());
                    let new = urls.len() - 1;
                    if let Some((a, b, id)) = held {
                        want[a..b].iter_mut().filter(|x| x.1 == Some(id)).for_each(|x| x.1 = Some(new));
                    } else {
                        want[s..e].iter_mut().for_each(|x| x.1 = Some(new));
                        cut(&mut want, &mut urls, s, e);
                    }
                    act(&mut d, json!({"op": "link", "paragraph": "p0", "start": s, "end": e, "url": url}))
                }
                // Entrée, puis retour arrière.
                6 => {
                    cut(&mut want, &mut urls, s, s);
                    act(&mut d, json!({"op": "split", "paragraph": "p0", "at": s})).and_then(|_| act(&mut d, json!({"op": "join", "paragraph": "p1"})))
                }
                _ => {
                    let Some((a, b, _)) = held else { continue };
                    want[a..b].iter_mut().for_each(|x| x.1 = None);
                    act(&mut d, json!({"op": "link", "paragraph": "p0", "start": s, "end": e, "url": ""}))
                }
            };
            let at = format!("graine {seed}, pas {step}, geste {what} de {s} à {e} « {text} », suivi {tracked}\n{}", d.document_xml());
            done.unwrap_or_else(|e| panic!("{e} : {at}"));
            let expected: Vec<(char, Option<&str>)> = want.iter().map(|(c, l)| (*c, l.map(|k| urls[k].as_str()))).collect();
            let p = d.model().unwrap().paragraphs[0].clone();
            let got: Vec<(char, Option<&str>)> = p.segments.iter().filter(|s| s.rev != Some("del")).flat_map(|s| s.text.chars().map(|c| (c, s.link.as_deref()))).collect();
            assert_eq!(got, expected, "{at}");
            // L'allure suit le lien.
            assert!(p.segments.iter().filter(|s| s.rev != Some("del")).all(|s| s.u == s.link.is_some()), "{at}");
            links(&d, 0);
        }
        assert!(check::problems(&mut reopen(&d)).unwrap().is_empty());
        decide_all(&mut d, Decision::Reject, None).unwrap();
        links(&d, 0);
        if tracked {
            assert_eq!(d.model().unwrap().paragraphs[0].text, TEXT);
        }
    }
}
