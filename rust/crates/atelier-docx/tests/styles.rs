//! Changer un style, et le styler d'après un paragraphe arrangé à la main.

mod common;

use atelier_docx::Docx;
use atelier_docx::layout::Look;
use atelier_docx::ops::{self, Op};
use common::*;
use serde_json::json;

const STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Titre1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:link w:val="Titre1Car"/><w:qFormat/><w:pPr><w:keepNext/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:spacing w:before="240"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi" w:eastAsia="MS Gothic"/><w:b/><w:color w:val="2F5496" w:themeColor="accent1"/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="character" w:customStyle="1" w:styleId="Titre1Car"><w:name w:val="Titre 1 Car"/><w:link w:val="Titre1"/><w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi" w:eastAsia="MS Gothic"/><w:b/><w:color w:val="2F5496" w:themeColor="accent1"/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Titre2"><w:name w:val="heading 2"/><w:basedOn w:val="Titre1"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:sz w:val="26"/></w:rPr></w:style>
</w:styles>"#;

fn p(ppr: &str, runs: &[(&str, &str)]) -> String {
    let runs: String = runs.iter().map(|(rpr, t)| format!(r#"<w:r><w:rPr>{rpr}</w:rPr><w:t xml:space="preserve">{t}</w:t></w:r>"#)).collect();
    format!("<w:p><w:pPr>{ppr}</w:pPr>{runs}</w:p>")
}

const T1: &str = r#"<w:pStyle w:val="Titre1"/>"#;

fn doc(body: &[String]) -> Docx {
    with_body_and(body, &[("word/styles.xml", STYLES)])
}

/// Trois titres 1, dont le premier est arrangé à la main ; un titre 2 ; du texte.
fn book(first: String) -> Docx {
    doc(&[first, p("", &[("", "Du texte.")]), p(T1, &[("", "Méthodes")]), p(r#"<w:pStyle w:val="Titre2"/>"#, &[("", "Mesures")]), p(T1, &[("<w:i/>", "Résultats")])])
}

fn play(d: &mut Docx, op: serde_json::Value) -> bool {
    let op: Op = serde_json::from_value(op).unwrap();
    assert_eq!(op.label(), "style");
    ops::apply(d, &op, true, &sig("Thierry")).unwrap()["changed"].as_bool().unwrap()
}

fn look(d: &mut Docx, k: usize) -> Look {
    reopen(d).model().unwrap().paragraphs[k].look.clone()
}

/// Combien de suivis portent notre nom ?
fn mine(d: &mut Docx) -> usize {
    reopen(d).model().unwrap().changes.iter().filter(|c| c.author == "Thierry").count()
}

fn styles(d: &mut Docx) -> String {
    d.part("word/styles.xml").unwrap().unwrap()
}

/// Le style `id`, tel qu'il s'écrit.
fn style(d: &mut Docx, id: &str) -> String {
    let src = styles(d);
    let from = src.find(&format!("w:styleId=\"{id}\"")).unwrap();
    let rest = &src[from..];
    rest[..rest.find("</w:style>").unwrap()].to_string()
}

#[test]
fn tous_les_titres_suivent_leur_style() {
    let mut d = book(p(T1, &[("", "Introduction")]));
    let body = d.document_xml().to_string();
    assert!(play(&mut d, json!({"op": "style_set", "style": "Titre1", "run": {"font": "Cambria", "size": 18, "color": "1f5673"}, "para": {"before": 20, "after": 8, "line": 1.1, "keep_next": false}})));
    for k in [0, 2, 4] {
        let l = look(&mut d, k);
        assert_eq!((l.font.as_deref(), l.size, l.color.as_deref(), l.b), (Some("Cambria"), Some(18.0), Some("1F5673"), Some(true)));
        assert_eq!((l.before, l.after, l.line, l.keep_next), (Some(20.0), Some(8.0), Some(1.1), false));
    }
    // Le titre 2 s'appuie sur lui : il suit, sauf pour sa taille.
    let l = look(&mut d, 3);
    assert_eq!((l.font.as_deref(), l.size, l.before), (Some("Cambria"), Some(13.0), Some(20.0)));
    let text = look(&mut d, 1);
    assert_eq!((text.font.as_deref(), text.size, text.after), (Some("Calibri"), Some(11.0), Some(8.0)));
    // Dans l'ordre de Word ; ce que le parent donne déjà (8 points après) ne se répète pas.
    let own = style(&mut d, "Titre1");
    assert!(own.contains(r#"<w:qFormat/><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:spacing w:before="400" w:line="264" w:lineRule="auto"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:rFonts w:eastAsia="MS Gothic" w:ascii="Cambria" w:hAnsi="Cambria" w:cs="Cambria"/><w:b/><w:color w:val="1F5673"/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr>"#), "{own}");
    // Son jumeau de caractère aussi ; et pas une lettre du texte.
    assert!(style(&mut d, "Titre1Car").contains(r#"<w:color w:val="1F5673"/><w:sz w:val="36"/>"#));
    assert_eq!(d.document_xml(), body);
    assert_eq!(mine(&mut d), 0);
}

#[test]
fn un_style_ne_dit_que_ce_qui_le_distingue() {
    let mut d = book(p(T1, &[("", "Introduction")]));
    assert!(play(&mut d, json!({"op": "style_set", "style": "Titre1", "run": {"b": false, "size": 11, "color": "", "font": "Calibri"}, "para": {"before": 0, "align": "left"}})));
    let own = style(&mut d, "Titre1");
    assert!(own.ends_with(r#"<w:pPr><w:keepNext/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:rFonts w:eastAsia="MS Gothic"/></w:rPr>"#), "{own}");
    // Le titre 2 reçoit la graisse du titre 1 : la lui retirer se dit.
    assert!(play(&mut d, json!({"op": "style_set", "style": "Titre1", "run": {"b": true}})));
    assert!(play(&mut d, json!({"op": "style_set", "style": "Titre2", "run": {"b": false, "u": true}})));
    assert!(style(&mut d, "Titre2").contains(r#"<w:rPr><w:b w:val="0"/><w:bCs w:val="0"/><w:sz w:val="26"/><w:u w:val="single"/></w:rPr>"#));
    let m = d.model().unwrap();
    assert_eq!(m.paragraphs[3].look.b, Some(false));
    // Le redire ne change rien.
    let was = styles(&mut d);
    assert!(!play(&mut d, json!({"op": "style_set", "style": "Titre2", "run": {"b": false, "u": true}})));
    assert_eq!(styles(&mut d), was);
    let unknown: Op = serde_json::from_value(json!({"op": "style_set", "style": "Rien"})).unwrap();
    assert!(ops::apply(&mut d, &unknown, true, &sig("T")).is_err());
}

#[test]
fn un_titre_arrange_a_la_main_donne_son_allure_aux_autres() {
    let hand = r#"<w:rFonts w:ascii="Cambria" w:hAnsi="Cambria" w:cs="Cambria"/><w:color w:val="1F5673"/><w:sz w:val="36"/><w:szCs w:val="36"/>"#;
    let mut d = book(p(&format!(r#"{T1}<w:spacing w:before="400" w:after="120"/><w:jc w:val="center"/><w:rPr>{hand}</w:rPr>"#), &[(hand, "Intro"), (&format!("{hand}<w:highlight w:val=\"yellow\"/>"), "duction")]));
    let was = look(&mut d, 0);
    assert!(play(&mut d, json!({"op": "style_adopt", "paragraph": "p0", "at": 2})));
    assert_eq!(look(&mut d, 0), Look { font: Some("Cambria".into()), size: Some(18.0), color: Some("1F5673".into()), ..was });
    for k in [2, 4] {
        assert_eq!(look(&mut d, k), look(&mut d, 0));
    }
    // Il n'a plus rien à dire lui-même, sauf son surlignage.
    let xml = d.document_xml();
    let first = &xml[xml.find("<w:body>").unwrap()..xml.find("Du texte").unwrap()];
    assert!(!first.contains("<w:jc") && !first.contains("w:before") && !first.contains("Cambria") && !first.contains("<w:sz"), "{first}");
    assert!(first.contains(r#"<w:rPr><w:highlight w:val="yellow"/></w:rPr>"#));
    // Rien de plus à prendre.
    assert!(!play(&mut d, json!({"op": "style_adopt", "paragraph": "p0", "at": 2})));
}

#[test]
fn ce_qu_on_a_suivi_en_l_arrangeant_ne_reste_pas_a_decider() {
    let mut d = book(p(T1, &[("", "Introduction")]));
    for op in [
        json!({"op": "format_range", "paragraph": "p0", "start": 0, "end": 12, "props": {"color": "1F5673", "size": 20}}),
        json!({"op": "format_paragraph", "paragraph": "p0", "props": {"before": 30}}),
    ] {
        ops::apply(&mut d, &serde_json::from_value(op).unwrap(), true, &sig("Thierry")).unwrap();
    }
    assert!(mine(&mut d) > 0);
    assert!(play(&mut d, json!({"op": "style_adopt", "paragraph": "p0", "at": 0})));
    assert_eq!(mine(&mut d), 0);
    let l = look(&mut d, 2);
    assert_eq!((l.color.as_deref(), l.size, l.before), (Some("1F5673"), Some(20.0), Some(30.0)));
}

#[test]
fn seule_l_allure_passe_au_style() {
    let own = r#"<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:tabs><w:tab w:val="right" w:pos="9000"/></w:tabs><w:ind w:left="567" w:hanging="567"/><w:outlineLvl w:val="4"/>"#;
    let mut d = book(p(&format!("{T1}{own}"), &[(r#"<w:u w:val="double"/><w:vertAlign w:val="superscript"/><w:lang w:val="en-CA"/>"#, "Un"), (r#"<w:strike/>"#, "Deux")]));
    assert!(play(&mut d, json!({"op": "style_adopt", "paragraph": "p0", "at": 0})));
    let s = style(&mut d, "Titre1");
    assert!(s.contains(r#"<w:tabs><w:tab w:val="left" w:pos="720"/><w:tab w:val="right" w:pos="9000"/></w:tabs>"#), "{s}");
    assert!(s.contains(r#"<w:ind w:left="567" w:hanging="567"/><w:outlineLvl w:val="0"/>"#) && s.contains(r#"<w:u w:val="double"/>"#), "{s}");
    assert!(!s.contains("numPr") && !s.contains("vertAlign") && !s.contains("w:lang"), "{s}");
    let xml = d.document_xml();
    assert!(xml.contains(r#"<w:rPr><w:vertAlign w:val="superscript"/><w:lang w:val="en-CA"/></w:rPr>"#));
    // Le passage d'à côté garde ce que le style n'a pas pris.
    assert!(xml.contains(r#"<w:outlineLvl w:val="4"/></w:pPr>"#) && xml.contains("<w:rPr><w:strike/></w:rPr>"));
}

#[test]
fn le_style_ordinaire_se_change_meme_s_il_manque() {
    let bare = STYLES.replace(r#"<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>"#, "");
    let mut d = with_body_and(&[p("", &[("", "Du texte.")])], &[("word/styles.xml", &bare)]);
    assert!(play(&mut d, json!({"op": "style_set", "style": "Normal", "run": {"size": 12}, "para": {"align": "both"}})));
    let l = look(&mut d, 0);
    assert_eq!((l.size, l.align.as_deref()), (Some(12.0), Some("both")));
    // Un paragraphe sans style est du texte ordinaire : c'est lui qui prend.
    let mut d = book(p(r#"<w:jc w:val="both"/>"#, &[("", "Libre")]));
    assert!(play(&mut d, json!({"op": "style_adopt", "paragraph": "p0", "at": 0})));
    assert_eq!(look(&mut d, 1).align.as_deref(), Some("both"));
}
