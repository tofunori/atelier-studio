//! Les marges de la page, et le suivi d'une section.

mod common;

use atelier_docx::Docx;
use atelier_docx::margins::Margins;
use atelier_docx::ops::{self, Op};
use atelier_docx::review::{Decision, decide_all};
use common::*;

fn section(size: &str, margins: &str, more: &str) -> String {
    format!(r#"<w:sectPr>{size}{margins}{more}</w:sectPr>"#)
}

fn ending(section: &str) -> String {
    format!(r#"<w:p><w:pPr>{section}</w:pPr><w:r><w:t>fin</w:t></w:r></w:p>"#)
}

const LETTER: &str = r#"<w:pgSz w:w="12240" w:h="15840"/>"#;
const WIDE: &str = r#"<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>"#;

fn mar(top: i32, side: i32) -> String {
    format!(r#"<w:pgMar w:top="{top}" w:right="{side}" w:bottom="1440" w:left="{side}" w:header="708" w:footer="600" w:gutter="0"/>"#)
}

fn set(d: &mut Docx, m: Margins) -> i64 {
    ops::apply(d, &Op::PageMargins { paragraph: None, margins: m }, true, &sig("Thierry")).unwrap()["changed"].as_i64().unwrap()
}

/// Un corps dont la dernière section est `last`.
fn doc(body: &[String], last: &str) -> Docx {
    let src = with_body(body).document_xml().to_string();
    let xml = format!("{}{last}{}", &src[..src.rfind("<w:sectPr").unwrap()], &src[src.rfind("</w:body>").unwrap()..]);
    Docx::from_bytes(package_with("christophe", &[("word/document.xml", &xml)])).unwrap()
}

#[test]
fn la_marge_change_pour_toutes_les_sections_pareilles() {
    let same = section(LETTER, &mar(1440, 1440), "");
    let body = [ending(&same), ending(&section(WIDE, &mar(1440, 1440), "")), ending(&section(LETTER, &mar(1440, 720), "")), ending("").replace("<w:pPr></w:pPr>", "")];
    let mut d = doc(&body, &section(LETTER, &mar(1440, 1440), r#"<w:cols w:space="708"/>"#));
    assert_eq!(set(&mut d, Margins { left: Some(90.0), ..Default::default() }), 2);
    let p = reopen(&d).model().unwrap().page.unwrap();
    assert_eq!((p.left, p.right, p.top, p.header, p.footer), (90.0, 72.0, 72.0, 35.4, 30.0));
    // La page à l'italienne et la section aux marges étroites gardent les leurs.
    assert_eq!(d.document_xml().matches(r#"w:left="1800""#).count(), 2);
    assert_eq!((d.document_xml().matches(r#"w:left="1440""#).count(), d.document_xml().matches(r#"w:left="720""#).count()), (1, 1));
    assert_eq!(set(&mut d, Margins { left: Some(90.0), ..Default::default() }), 0);
    // Pas de suivi : la révision n'a rien de plus à décider.
    assert!(!d.document_xml().contains("sectPrChange"));
}

#[test]
fn une_section_sans_marges_les_recoit_a_leur_place() {
    let mut d = doc(&[ending("")], &section(LETTER, "", r#"<w:cols w:space="708"/><w:docGrid w:linePitch="360"/>"#));
    set(&mut d, Margins { top: Some(50.0), right: Some(60.0), ..Default::default() });
    assert!(d.document_xml().contains(r#"<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1000" w:right="1200" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/><w:cols"#), "{}", d.document_xml());
    let mut d = doc(&[ending("")], "<w:sectPr/>");
    set(&mut d, Margins { left: Some(100.0), ..Default::default() });
    assert_eq!(d.model().unwrap().page.unwrap().left, 100.0);
    // La reliure compte dans la marge gauche que montre la page.
    let mut d = doc(&[ending("")], &section(LETTER, &mar(1440, 1440).replace(r#"w:gutter="0""#, r#"w:gutter="360""#), ""));
    assert_eq!(d.model().unwrap().page.unwrap().left, 90.0);
    set(&mut d, Margins { left: Some(100.0), ..Default::default() });
    assert_eq!(d.model().unwrap().page.unwrap().left, 100.0);
    assert!(d.document_xml().contains(r#"w:left="1640" w:header="708" w:footer="600" w:gutter="360""#));
    // Une marge du haut fixe (négative) le reste.
    let mut d = doc(&[ending("")], &section(LETTER, &mar(-1440, 1440), ""));
    set(&mut d, Margins { top: Some(90.0), ..Default::default() });
    assert!(d.document_xml().contains(r#"w:top="-1800""#));
}

#[test]
fn des_marges_qui_ne_laissent_rien_au_texte_se_refusent() {
    let mut d = doc(&[ending("")], &section(LETTER, &mar(1440, 1440), ""));
    let e = ops::apply(&mut d, &Op::PageMargins { paragraph: None, margins: Margins { left: Some(530.0), ..Default::default() } }, false, &sig("Thierry")).unwrap_err();
    assert_eq!(e.0, "ces marges ne laissent pas de place au texte");
}

#[test]
fn une_section_suivie_dans_word_se_refuse_ici_aussi() {
    let change = format!(r#"<w:sectPrChange w:id="71" w:author="Marie Roy"><w:sectPr>{LETTER}{}</w:sectPr></w:sectPrChange>"#, mar(1440, 1440));
    let head = r#"<w:headerReference w:type="default" r:id="rId99" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>"#;
    let now = section(&format!("{head}{LETTER}"), &mar(1440, 720), &change);
    for (how, left) in [(Decision::Reject, 72.0), (Decision::Accept, 36.0)] {
        let mut d = doc(&[ending("")], &now);
        // La section d'avant, gardée par le suivi, n'est pas une section du texte.
        assert_eq!(d.model().unwrap().page.unwrap().left, 36.0);
        decide_all(&mut d, how, None).unwrap();
        assert_eq!(d.model().unwrap().page.unwrap().left, left);
        assert!(!d.document_xml().contains("sectPrChange") && d.document_xml().contains("headerReference"));
    }
}
