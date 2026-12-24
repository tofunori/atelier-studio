//! Une page couchée au milieu des autres, et le saut de page.

mod common;

use atelier_docx::Docx;
use atelier_docx::margins::Margins;
use atelier_docx::ops::{self, Op};
use atelier_docx::review::{Decision, decide_all};
use common::legende::{caption, figure, para, run, typed};
use common::*;
use serde_json::Value;

const EMPTY: &str = "<w:p/>";

fn text(t: &str) -> String {
    para(&run(t))
}

fn table(t: &str) -> String {
    let cell = |t: &str| format!(r#"<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr>{}</w:tc>"#, text(t));
    format!(r#"<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid><w:tr>{}{}</w:tr></w:tbl>"#, cell(t), cell("2"))
}

fn play(d: &mut Docx, op: &Op) -> Value {
    ops::apply(d, op, true, &sig("Thierry")).unwrap()
}

fn turn(d: &mut Docx, from: Option<&str>, to: Option<&str>, landscape: bool) -> i64 {
    let op = Op::PageSetup { from: from.map(Into::into), to: to.map(Into::into), landscape: Some(landscape), margins: None, lines: None };
    play(d, &op)["changed"].as_i64().unwrap()
}

/// Chaque section : ses textes, et `|` si elle est debout, `—` si elle est couchée.
fn pages(d: &mut Docx) -> Vec<String> {
    let m = reopen(d).model().unwrap();
    let mut from = 0;
    let mut out = Vec::new();
    for s in &m.sections {
        let said: Vec<&str> = m.paragraphs[from..=s.last].iter().map(|p| p.text.as_str()).collect();
        out.push(format!("{} {}", if s.page.width > s.page.height { "—" } else { "|" }, said.join("/")));
        from = s.last + 1;
    }
    out
}

fn body(d: &Docx) -> String {
    let src = d.document_xml();
    src[src.find("<w:body>").unwrap()..].to_string()
}

#[test]
fn un_tableau_se_couche_avec_sa_legende_et_se_redresse() {
    let mut d = with_body(&[text("Avant."), typed("Tableau 1. Bilan."), table("a"), text("Après.")]);
    let was = body(&d);
    assert!(d.model().unwrap().sections.is_empty());
    assert_eq!(turn(&mut d, Some("p2"), Some("p2"), true), 1);
    // Le saut d'avant tient dans le paragraphe d'avant ; après un tableau, il lui en faut un.
    assert_eq!(pages(&mut d), ["| Avant.", "— Tableau 1. Bilan./a/2/", "| Après."]);
    let m = d.model().unwrap();
    let page = &m.sections[1].page;
    assert_eq!((page.width, page.height, page.top, page.left), (792.0, 612.0, 72.0, 72.0));
    assert_eq!(m.page.as_ref().unwrap().width, 612.0);
    // Le tableau en pourcentage prend la largeur de sa page.
    assert_eq!(m.tables[0].grid.iter().sum::<f32>().round(), 648.0);
    // Chaque section garde l'en-tête et le pied, et leurs renvois.
    assert!(m.sections.iter().all(|s| s.header.as_deref() == Some("header1") && s.footer.as_deref() == Some("footer1")));
    assert_eq!(d.document_xml().matches("<w:headerReference").count(), 3);
    // Deux fois la même demande ne coupe rien de plus.
    assert_eq!(turn(&mut d, Some("p2"), Some("p2"), true), 0);
    assert_eq!(turn(&mut d, Some("p3"), Some("p3"), false), 1);
    assert_eq!(body(&d), was);
}

#[test]
fn un_en_tete_a_trois_places_tient_aux_marges_de_chaque_page() {
    let tabs = |stops: &str| format!("<w:pPr><w:tabs>{stops}</w:tabs></w:pPr>");
    let word = |t: &str| format!("<w:r><w:t>{t}</w:t></w:r>");
    let tab = "<w:r><w:tab/></w:r>";
    let three = r#"<w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:leader="dot" w:pos="9350"/>"#;
    let header = format!(
        r#"<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p>{}{}{tab}{}{tab}{}</w:p><w:p>{}{tab}{}</w:p></w:hdr>"#,
        tabs(three), word("Auteur"), word("Titre"), word("Date"), tabs(r#"<w:tab w:val="left" w:pos="2000"/>"#), word("ailleurs"),
    );
    let mut d = with_body_and(&[text("Un."), text("Deux.")], &[("word/header1.xml", &header)]);
    turn(&mut d, Some("p1"), Some("p1"), true);
    let now = d.part("word/header1.xml").unwrap().unwrap();
    let place = |align: &str, leader: &str| format!(r#"<w:r><w:ptab w:relativeTo="margin" w:alignment="{align}" w:leader="{leader}"/></w:r>"#);
    // Le reste de l'en-tête, et une tabulation qui va ailleurs, ne changent pas.
    let want = header.replacen(tab, &place("center", "none"), 1).replacen(tab, &place("right", "dot"), 1);
    assert_eq!(now, want);
    // Rien à y refaire ensuite.
    turn(&mut d, Some("p1"), Some("p1"), false);
    assert_eq!(d.part("word/header1.xml").unwrap().unwrap(), want);
}

#[test]
fn ecrire_apres_un_tableau_couche_donne_un_paragraphe_ordinaire() {
    for tracked in [false, true] {
        let mut d = with_body(&[text("Avant."), table("a"), text("Après.")]);
        turn(&mut d, Some("p1"), Some("p1"), true);
        assert!(d.document_xml().contains(r#"w:line="20""#));
        // Entrée, puis du texte : un paragraphe vide, et le sien.
        for op in [Op::Split { paragraph: "p3".into(), at: 0 }, serde_json::from_value(serde_json::json!({"op": "insert", "paragraph": "p4", "at": 0, "with": "Note du tableau."})).unwrap()] {
            ops::apply(&mut d, &op, tracked, &sig("Thierry")).unwrap();
        }
        assert_eq!(pages(&mut d), ["| Avant.", "— a/2//Note du tableau.", "| Après."]);
        let src = body(&d);
        assert!(!src.contains(r#"w:line="20""#) && !src.contains(r#"w:val="2"/>"#) && !src.contains("suppressLineNumbers"), "{src}");
    }
}

#[test]
fn la_page_couchee_tourne_ses_marges() {
    let mut d = with_body(&[text("Un."), text("Deux.")]);
    let m = Margins { top: Some(10.0), right: Some(20.0), bottom: Some(30.0), left: Some(40.0) };
    play(&mut d, &Op::PageMargins { paragraph: None, margins: m });
    let was = body(&d);
    assert_eq!(turn(&mut d, None, None, true), 1);
    let page = d.model().unwrap().page.unwrap();
    assert_eq!((page.width, page.height), (792.0, 612.0));
    assert_eq!((page.top, page.right, page.bottom, page.left), (40.0, 10.0, 20.0, 30.0));
    assert!(d.document_xml().contains(r#"<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>"#));
    turn(&mut d, None, None, false);
    assert_eq!(body(&d), was);
}

#[test]
fn le_vide_qui_finit_le_document_ne_demande_pas_sa_page() {
    let mut d = with_body(&[text("Avant."), table("a"), EMPTY.into()]);
    turn(&mut d, Some("p1"), Some("p2"), true);
    assert_eq!(pages(&mut d), ["| Avant.", "— a/2/"]);
    // Suivi de texte, il finit la section.
    let mut d = with_body(&[text("Avant."), table("a"), EMPTY.into(), text("Après.")]);
    let was = body(&d);
    turn(&mut d, Some("p1"), Some("p1"), true);
    assert_eq!(pages(&mut d), ["| Avant.", "— a/2/", "| Après."]);
    assert!(!d.document_xml().contains("suppressLineNumbers"));
    // Se redresser ne laisse aucun saut, ni de trace d'un geste.
    turn(&mut d, Some("p1"), Some("p1"), false);
    assert_eq!(body(&d).replace("<w:p></w:p>", "<w:p/>"), was);
}

#[test]
fn deux_tableaux_qui_se_suivent_ne_se_touchent_jamais() {
    let mut d = with_body(&[table("a"), text(""), table("b"), text("Fin.")]);
    turn(&mut d, Some("p3"), Some("p3"), true);
    assert_eq!(pages(&mut d), ["| a/2/", "— b/2/", "| Fin."]);
    turn(&mut d, Some("p3"), Some("p3"), false);
    assert_eq!(d.model().unwrap().paragraphs.len(), 6);
    assert!(d.model().unwrap().sections.is_empty());
}

#[test]
fn une_figure_se_couche_avec_sa_legende() {
    let mut d = with_body(&[text("Avant."), figure(), caption(1, "1", "Carte."), text("Après.")]);
    for at in ["p1", "p2"] {
        assert_eq!(turn(&mut d, Some(at), Some(at), true), 1);
        assert_eq!(pages(&mut d), ["| Avant.", "— \u{fffc}/Figure 1. Carte./", "| Après."]);
        turn(&mut d, Some(at), Some(at), false);
        assert!(d.model().unwrap().sections.is_empty());
    }
}

#[test]
fn la_page_s_en_va_avec_ce_qu_elle_couchait() {
    let start = || {
        let mut d = with_body(&[text("Avant."), figure(), caption(1, "1", "Carte."), text("Après."), text("Fin.")]);
        let op = Op::PageSetup { from: Some("p1".into()), to: Some("p1".into()), landscape: Some(true), margins: None, lines: None };
        // Le petit paragraphe qui finit la page décale la suite.
        assert_eq!(play(&mut d, &op)["moved"], serde_json::json!([{"from": 3, "by": 1}]));
        d
    };
    let texts = |d: &mut Docx| d.model().unwrap().paragraphs.iter().map(|p| p.text.clone()).collect::<Vec<_>>();
    // La figure et sa légende s'en vont ailleurs.
    let mut d = start();
    ops::apply(&mut d, &Op::MoveFigure { paragraph: "p1".into(), to: "p5".into(), after: true }, false, &sig("Thierry")).unwrap();
    assert!(d.model().unwrap().sections.is_empty());
    assert_eq!(texts(&mut d), ["Avant.", "Après.", "Fin.", "\u{fffc}", "Figure 1. Carte."]);
    // Barrées, elles se voient encore ; acceptées, la page part avec elles.
    let mut d = start();
    play(&mut d, &Op::DeleteRange { paragraph: "p1".into(), start: 0, to: "p2".into(), end: 16, with: String::new(), paragraphs: Vec::new() });
    assert_eq!(d.model().unwrap().sections.len(), 3);
    play(&mut d, &Op::AcceptAll { author: Some("Thierry".into()) });
    assert!(d.model().unwrap().sections.is_empty(), "{:?}", pages(&mut d));
    // Le tableau aussi, et le résultat dit ce qui a bougé.
    let mut d = with_body(&[text("Avant."), table("a"), text("Après.")]);
    turn(&mut d, Some("p1"), Some("p1"), true);
    let r = ops::apply(&mut d, &Op::DeleteTable { paragraph: "p1".into() }, false, &sig("Thierry")).unwrap();
    assert_eq!((texts(&mut d), r["moved"].clone()), (vec!["Avant.".to_string(), "Après.".into()], serde_json::json!([{"from": 2, "by": -1}])));
    assert!(d.model().unwrap().sections.is_empty());
}

#[test]
fn on_ne_joint_pas_deux_mises_en_page() {
    let mut d = with_body(&[text("Avant."), text("Large."), text("Après.")]);
    turn(&mut d, Some("p1"), Some("p1"), true);
    let e = ops::apply(&mut d, &Op::Join { paragraph: "p2".into() }, false, &sig("Thierry")).unwrap_err();
    assert_eq!(e.0, "la mise en page change ici : elle se règle dans le menu « Page »");
    // Une Entrée garde le saut à la fin, une sélection effacée par-dessus aussi.
    ops::apply(&mut d, &Op::Split { paragraph: "p1".into(), at: 3 }, false, &sig("Thierry")).unwrap();
    assert_eq!(pages(&mut d), ["| Avant.", "— Lar/ge.", "| Après."]);
}

#[test]
fn d_ici_a_la_fin_puis_tout() {
    let mut d = with_body(&[text("Un."), text("Deux."), text("Trois.")]);
    let was = body(&d);
    assert_eq!(turn(&mut d, Some("p1"), None, true), 1);
    assert_eq!(pages(&mut d), ["| Un.", "— Deux./Trois."]);
    // Une page debout au milieu des couchées, puis de nouveau pareille à elles.
    turn(&mut d, Some("p2"), Some("p2"), false);
    assert_eq!(pages(&mut d), ["| Un.", "— Deux.", "| Trois."]);
    turn(&mut d, Some("p2"), None, true);
    assert_eq!(pages(&mut d), ["| Un.", "— Deux./Trois."]);
    assert_eq!(turn(&mut d, None, None, false), 1);
    assert_eq!(body(&d), was);
}

#[test]
fn le_saut_d_un_auteur_reste() {
    let own = r#"<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId7"/><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/><w:pgNumType w:fmt="lowerRoman" w:start="4"/></w:sectPr></w:pPr><w:r><w:t>Un.</w:t></w:r></w:p>"#;
    let mut d = with_body(&[own.into(), text("Deux.")]);
    let m = d.model().unwrap();
    assert_eq!((m.sections[0].first, m.sections[0].format.as_deref()), (Some(4), Some("lowerRoman")));
    // Sans pied à elle, une première section n'en a pas ; la suivante a le sien.
    assert_eq!((m.sections[0].footer.as_deref(), m.sections[1].footer.as_deref()), (None, Some("footer1")));
    assert_eq!(turn(&mut d, None, None, false), 1);
    assert_eq!(pages(&mut d), ["| Un.", "| Deux."]);
}

#[test]
fn la_premiere_page_a_part_et_le_numero_ne_se_repetent_pas() {
    let d = with_body(&[text("Un."), text("Deux."), text("Trois.")]);
    let first = d.document_xml().replace("<w:cols", r#"<w:pgNumType w:fmt="upperRoman" w:start="7"/><w:cols"#).replace("</w:sectPr>", "<w:titlePg/></w:sectPr>");
    let mut d = Docx::from_bytes(package_with("christophe", &[("word/document.xml", &first)])).unwrap();
    turn(&mut d, Some("p1"), Some("p1"), true);
    let m = d.model().unwrap();
    assert_eq!(m.sections.iter().map(|s| s.first).collect::<Vec<_>>(), [Some(7), None, None]);
    assert!(m.sections.iter().all(|s| s.format.as_deref() == Some("upperRoman")));
    assert_eq!(d.document_xml().matches("<w:titlePg/>").count(), 1);
    turn(&mut d, Some("p1"), Some("p1"), false);
    assert!(d.document_xml() == first);
}

#[test]
fn une_marque_barree_ne_porte_pas_le_saut() {
    let struck = r#"<w:p><w:pPr><w:rPr><w:del w:id="70" w:author="Christophe" w:date="2026-10-01T00:00:00Z"/></w:rPr></w:pPr><w:r><w:t>Avant.</w:t></w:r></w:p>"#;
    let mut d = with_body(&[struck.into(), text("Large."), text("Après.")]);
    turn(&mut d, Some("p1"), Some("p1"), true);
    decide_all(&mut d, Decision::Accept, None).unwrap();
    assert_eq!(pages(&mut d), ["| Avant.", "— Large.", "| Après."]);
}

#[test]
fn les_marges_suivent_la_section_du_curseur() {
    let mut d = with_body(&[text("Un."), text("Deux."), text("Trois.")]);
    turn(&mut d, Some("p1"), Some("p1"), true);
    let left = |v: f32| Margins { left: Some(v), ..Default::default() };
    play(&mut d, &Op::PageMargins { paragraph: Some("p1".into()), margins: left(100.0) });
    let lefts = |d: &mut Docx| d.model().unwrap().sections.iter().map(|s| s.page.left).collect::<Vec<_>>();
    assert_eq!(lefts(&mut d), [72.0, 100.0, 72.0]);
    // Celles de la page debout valent pour toutes les pages debout.
    play(&mut d, &Op::PageMargins { paragraph: Some("p0".into()), margins: left(90.0) });
    assert_eq!(lefts(&mut d), [90.0, 100.0, 90.0]);
    // Une portée à soi : la dernière page seulement.
    play(&mut d, &Op::PageSetup { from: Some("p2".into()), to: None, landscape: None, margins: Some(left(36.0)), lines: None });
    assert_eq!(lefts(&mut d), [90.0, 100.0, 36.0]);
    let e = ops::apply(&mut d, &Op::PageSetup { from: Some("p2".into()), to: None, landscape: None, margins: Some(left(570.0)), lines: None }, false, &sig("Thierry")).unwrap_err();
    assert_eq!(e.0, "ces marges ne laissent pas de place au texte");
}

#[test]
fn une_image_et_un_tableau_prennent_la_largeur_de_leur_page() {
    let mut d = with_body(&[text("Un."), text("Deux."), text("Trois.")]);
    turn(&mut d, Some("p1"), Some("p1"), true);
    play(&mut d, &Op::InsertTable { paragraph: "p1".into(), at: 0, rows: 1, cols: 2 });
    let m = d.model().unwrap();
    assert!(m.tables[0].grid.iter().sum::<f32>() >= 648.0, "{:?}", m.tables[0].grid);
    assert_eq!(pages(&mut d), ["| Un.", "— //Deux.", "| Trois."]);
}

#[test]
fn un_saut_de_page_finit_le_paragraphe() {
    let mut d = with_body(&[text("Un deux."), text("Fin.")]);
    let at = play(&mut d, &Op::PageBreak { paragraph: "p0".into(), at: 3 });
    assert_eq!((at["paragraph"].as_str(), at["at"].as_u64()), (Some("p1"), Some(0)));
    let texts = |d: &mut Docx| reopen(d).model().unwrap().paragraphs.iter().map(|p| p.text.clone()).collect::<Vec<_>>();
    assert_eq!(texts(&mut d), ["Un \n", "deux.", "Fin."]);
    let m = d.model().unwrap();
    assert_eq!(m.paragraphs[0].segments.last().unwrap().label.as_deref(), Some("page"));
    decide_all(&mut d, Decision::Reject, None).unwrap();
    assert_eq!(texts(&mut d), ["Un deux.", "Fin."]);
    // Devant un paragraphe entier, le saut a le sien ; le paragraphe garde son nom.
    let mut d = with_body(&[text("Un deux."), text("Fin.")]);
    let before = d.model().unwrap().changes.len();
    let at = ops::apply(&mut d, &Op::PageBreak { paragraph: "p1".into(), at: 0 }, false, &sig("Thierry")).unwrap();
    assert_eq!(at["paragraph"], "p2");
    assert_eq!(texts(&mut d), ["Un deux.", "\n", "Fin."]);
    assert_eq!(d.model().unwrap().changes.len(), before);
    let mut d = with_body(&[table("a"), text("Fin.")]);
    assert!(ops::apply(&mut d, &Op::PageBreak { paragraph: "p0".into(), at: 1 }, false, &sig("Thierry")).unwrap_err().0.contains("pas dans un tableau"));
}

#[test]
fn libreoffice_ouvre_un_document_a_pages_couchees() {
    let mut d = with_body(&[text("Avant."), typed("Tableau 1. Bilan."), table("a"), text("Après.")]);
    turn(&mut d, Some("p2"), Some("p2"), true);
    play(&mut d, &Op::PageBreak { paragraph: "p5".into(), at: 3 });
    if let Some(t) = libreoffice_text(&d.to_bytes().unwrap()) {
        assert!(t.contains("Bilan") && t.contains("Apr"), "{t}");
    }
}

/// Les numéros de ligne de chaque section, tels qu'écrits.
fn line_numbers(d: &Docx) -> Vec<String> {
    let src = d.document_xml();
    src.match_indices("<w:lnNumType").map(|(at, _)| src[at + 13..at + src[at..].find("/>").unwrap()].to_string()).collect()
}

#[test]
fn les_numeros_de_ligne_valent_pour_toutes_les_pages() {
    let mut d = with_body(&[text("Avant."), table("a"), text("Après.")]);
    let lines = |d: &mut Docx, ask: serde_json::Value| {
        let op: Op = serde_json::from_value(serde_json::json!({"op": "page_setup", "lines": ask})).unwrap();
        ops::apply(d, &op, true, &sig("Thierry")).unwrap()["changed"].as_u64().unwrap()
    };
    // Une page couchée au milieu : aucune section neuve pour les numéros, aucune oubliée.
    turn(&mut d, Some("p1"), Some("p1"), true);
    let laid = pages(&mut d);
    assert_eq!(lines(&mut d, serde_json::json!({"per_page": false})), 3);
    assert_eq!(line_numbers(&d), [r#"w:countBy="1" w:restart="continuous""#; 3]);
    assert_eq!(pages(&mut d), laid);
    assert_eq!(d.model().unwrap().page.clone().unwrap().line_numbers.unwrap().restart, "continuous");
    // L'un ne défait pas l'autre, et rien ne s'écrit quand rien ne change.
    assert_eq!(lines(&mut d, serde_json::json!({"every": 5})), 3);
    assert_eq!(lines(&mut d, serde_json::json!({"per_page": true})), 3);
    assert_eq!(line_numbers(&d), [r#"w:countBy="5" w:restart="newPage""#; 3]);
    assert_eq!(lines(&mut d, serde_json::json!({"every": 5, "per_page": true})), 0);
    // La page se redresse encore : ses numéros sont ceux de ses voisines.
    turn(&mut d, Some("p1"), Some("p1"), false);
    assert_eq!(line_numbers(&d).len(), 1);
    assert_eq!(lines(&mut d, serde_json::json!({"every": 0})), 1);
    assert!(line_numbers(&d).is_empty());
}

#[test]
fn les_reglages_d_un_auteur_restent_et_sans_intervalle_word_n_en_montre_aucun() {
    let numbered = |attrs: &str| {
        let src = with_body(&[text("Un.")]).document_xml().replace(r#"<w:lnNumType w:countBy="1" w:restart="newPage"/>"#, &format!("<w:lnNumType {attrs}/>"));
        Docx::from_bytes(package_with("christophe", &[("word/document.xml", &src)])).unwrap()
    };
    let every = |n: u32| serde_json::from_value::<Op>(serde_json::json!({"op": "page_setup", "lines": {"every": n}})).unwrap();
    let mut d = numbered(r#"w:countBy="1" w:start="9" w:distance="360""#);
    ops::apply(&mut d, &every(5), false, &sig("Thierry")).unwrap();
    assert_eq!(line_numbers(&d), [r#"w:start="9" w:distance="360" w:countBy="5" w:restart="newPage""#]);
    for none in [r#"w:distance="0""#, r#"w:countBy="0" w:start="9""#] {
        let mut d = numbered(none);
        assert!(d.model().unwrap().page.clone().unwrap().line_numbers.is_none(), "{none}");
        ops::apply(&mut d, &every(1), false, &sig("Thierry")).unwrap();
        assert_eq!(line_numbers(&d), [r#"w:countBy="1" w:restart="continuous""#]);
    }
}
