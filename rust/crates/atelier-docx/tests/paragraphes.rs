//! Réglages de paragraphe comme dans Word : retraits, interligne, espaces,
//! enchaînements, cran de retrait, et ce qu'un style reprend au texte.

mod common;

use atelier_docx::format::{ParaProps, format_paragraph};
use atelier_docx::ops::{self, Op};
use atelier_docx::review::{Decision, decide_all};
use atelier_docx::layout::{Compat, Look, Ptab, Tab};
use atelier_docx::{Docx, spaces};
use common::*;
use serde_json::{Value, json};

/// « Normal » justifié à 8 points après et 1,15 d'interligne ; un titre
/// numéroté, un corps en retrait, une bibliographie suspendue, un style à
/// l'espace automatique.
const STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Titre1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:numPr><w:numId w:val="2"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Titre2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/></w:pPr><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Corps"><w:name w:val="Body Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="120" w:line="480" w:lineRule="auto"/><w:ind w:left="567" w:firstLine="284"/><w:jc w:val="both"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Bibliographie"><w:name w:val="Bibliography"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720" w:hanging="720"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Web"><w:name w:val="Normal (Web)"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="100" w:beforeAutospacing="1" w:after="100" w:afterAutospacing="1"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Paragraphedeliste"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720"/></w:pPr></w:style>
</w:styles>"#;

const NUMBERING: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="multilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Titre1"/><w:lvlText w:val="%1"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="432" w:hanging="432"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>"#;

fn doc(body: &[&str]) -> Docx {
    with_body_and(&body.iter().map(|p| p.to_string()).collect::<Vec<_>>(), &[("word/styles.xml", STYLES), ("word/numbering.xml", NUMBERING)])
}

fn para(ppr: &str, text: &str) -> String {
    let ppr = if ppr.is_empty() { String::new() } else { format!("<w:pPr>{ppr}</w:pPr>") };
    format!("<w:p>{ppr}<w:r><w:t>{text}</w:t></w:r></w:p>")
}

fn style(id: &str) -> String {
    format!("<w:pStyle w:val=\"{id}\"/>")
}

/// Pose `props` (en JSON, comme le panneau) sur le paragraphe `p`.
fn set(d: &mut Docx, p: &str, props: Value, tracked: bool) {
    let op: Op = serde_json::from_value(json!({"op": "format_paragraph", "paragraph": p, "props": props})).unwrap();
    ops::apply(d, &op, tracked, &sig("Thierry")).unwrap();
}

fn look(d: &mut Docx, i: usize) -> Look {
    d.model().unwrap().paragraphs[i].look.clone()
}

/// Le `w:pPr` du `i`-ième paragraphe, sans son suivi.
fn ppr(d: &Docx, i: usize) -> String {
    let p = d.document_xml().split("<w:p ").nth(i + 1).unwrap().split("</w:p>").next().unwrap();
    let Some(inner) = p.split_once("><w:pPr>").and_then(|(_, r)| r.split("</w:pPr><w:r>").next()) else { return String::new() };
    inner.split("<w:pPrChange").next().unwrap().to_string()
}

#[test]
fn un_retrait_s_ecrit_s_il_n_est_pas_celui_du_style() {
    let mut d = doc(&[&para("", "Libre."), &para(&style("Corps"), "Corps.")]);
    set(&mut d, "p0", json!({"left": 36.0, "right": 18, "first": 14.2}), false);
    assert_eq!(ppr(&d, 0), r#"<w:ind w:left="720" w:right="360" w:firstLine="284"/>"#);
    let l = look(&mut d, 0);
    assert_eq!((l.left, l.right, l.first), (Some(36.0), Some(18.0), Some(14.2)));
    // Suspendu : l'attribut change de nom, les autres restent.
    set(&mut d, "p0", json!({"first": -18.0}), false);
    assert_eq!(ppr(&d, 0), r#"<w:ind w:left="720" w:right="360" w:hanging="360"/>"#);
    set(&mut d, "p0", json!({"left": 0, "right": 0, "first": 0}), false);
    assert_eq!(ppr(&d, 0), "", "les valeurs du style ne s'écrivent pas");

    // Sous un style en retrait : zéro s'écrit, la valeur du style non.
    set(&mut d, "p1", json!({"left": 0, "first": 0}), false);
    assert!(ppr(&d, 1).ends_with(r#"<w:ind w:left="0" w:firstLine="0"/>"#), "{}", ppr(&d, 1));
    assert_eq!((look(&mut d, 1).left, look(&mut d, 1).first), (Some(0.0), Some(0.0)));
    set(&mut d, "p1", json!({"left": 28.35, "first": 14.2}), false);
    assert_eq!(ppr(&d, 1), style("Corps"));
    // Une mesure folle est ramenée à ce que Word accepte.
    set(&mut d, "p0", json!({"left": 1e9}), false);
    assert_eq!(look(&mut d, 0).left, Some(1584.0));
}

#[test]
fn interligne_et_espaces_se_comparent_au_style() {
    let mut d = doc(&[&para("", "Libre."), &para(&style("Corps"), "Corps."), &para(&style("Web"), "Page.")]);
    set(&mut d, "p0", json!({"line": 1.5}), false);
    assert_eq!(ppr(&d, 0), r#"<w:spacing w:line="360" w:lineRule="auto"/>"#);
    set(&mut d, "p0", json!({"line_exact": 14, "before": 6}), false);
    assert_eq!(ppr(&d, 0), r#"<w:spacing w:before="120" w:line="280" w:lineRule="exact"/>"#);
    let l = look(&mut d, 0);
    assert_eq!((l.line, l.line_exact, l.before, l.after), (None, Some(14.0), Some(6.0), Some(8.0)));
    set(&mut d, "p0", json!({"line_min": 12, "after": 0}), false);
    assert_eq!(ppr(&d, 0), r#"<w:spacing w:before="120" w:after="0" w:line="240" w:lineRule="atLeast"/>"#);
    set(&mut d, "p0", json!({"line": 1.15, "before": 0, "after": 8}), false);
    assert_eq!(ppr(&d, 0), "");
    // Interligne simple sous un style à 1,15 ou double : il s'écrit.
    set(&mut d, "p0", json!({"line": 1}), false);
    assert_eq!(ppr(&d, 0), r#"<w:spacing w:line="240" w:lineRule="auto"/>"#);
    set(&mut d, "p1", json!({"line": 2, "align": "both"}), false);
    assert_eq!(ppr(&d, 1), style("Corps"));
    set(&mut d, "p1", json!({"align": "left"}), false);
    assert_eq!(ppr(&d, 1), format!("{}<w:jc w:val=\"left\"/>", style("Corps")));
    // L'espace automatique d'une page Web cède à une vraie mesure.
    assert_eq!(look(&mut d, 2).before, Some(14.0));
    set(&mut d, "p2", json!({"before": 6}), false);
    assert!(ppr(&d, 2).ends_with(r#"<w:spacing w:before="120" w:beforeAutospacing="0"/>"#), "{}", ppr(&d, 2));
    assert_eq!((look(&mut d, 2).before, look(&mut d, 2).after), (Some(6.0), Some(14.0)));
}

#[test]
fn les_enchainements_se_posent_et_se_retirent() {
    let mut d = doc(&[&para("", "Texte."), &para(&style("Titre2"), "Titre")]);
    set(&mut d, "p0", json!({"keep_next": true, "keep_lines": true, "page_break_before": true, "widow": false}), false);
    assert_eq!(ppr(&d, 0), r#"<w:keepNext/><w:keepLines/><w:pageBreakBefore/><w:widowControl w:val="0"/>"#);
    let l = look(&mut d, 0);
    assert!(l.keep_next && l.keep_lines && l.page_break_before && l.widow_off);
    set(&mut d, "p0", json!({"keep_next": false, "keep_lines": false, "page_break_before": false, "widow": true}), false);
    assert_eq!(ppr(&d, 0), "");
    set(&mut d, "p1", json!({"keep_next": false}), false);
    assert!(ppr(&d, 1).ends_with(r#"<w:keepNext w:val="0"/>"#) && !look(&mut d, 1).keep_next);
}

/// L'espace que la page ne montre pas entre deux voisins se lit quand même,
/// tel qu'il est écrit, et le réglage qui le retient se lève.
#[test]
fn l_espace_ecrit_ne_depend_pas_des_voisins() {
    let own = r#"<w:spacing w:before="120"/><w:contextualSpacing/>"#;
    let mut d = doc(&[&para(own, "Un."), &para(own, "Deux."), &para("", "Trois."), &para(&style("Corps"), "Quatre.")]);
    let shown = |d: &mut Docx| {
        let m = d.model().unwrap();
        spaces::shown(&m.paragraphs, m.compat.sums)
    };
    for i in 0..2 {
        let l = look(&mut d, i);
        assert_eq!((l.contextual, l.before, l.after), (true, Some(6.0), Some(8.0)));
    }
    assert_eq!(shown(&mut d), [[6.0, 0.0], [0.0, 0.0], [0.0, 8.0], [0.0, 8.0]]);
    set(&mut d, "p1", json!({"contextual": false}), false);
    assert_eq!(ppr(&d, 1), r#"<w:spacing w:before="120"/>"#);
    let l = look(&mut d, 1);
    assert_eq!((l.contextual, l.before, l.after), (false, Some(6.0), Some(8.0)));
    assert_eq!(shown(&mut d), [[6.0, 0.0], [0.0, 8.0], [0.0, 8.0], [0.0, 8.0]]);
    set(&mut d, "p3", json!({"contextual": true}), false);
    assert!(ppr(&d, 3).ends_with("<w:contextualSpacing/>") && look(&mut d, 3).after == Some(8.0));
}

/// L'espace automatique vient d'un style et y reste tant qu'on ne le retire
/// pas : la mesure écrite à côté ne compte pas. Quatorze points écrits par un
/// style ne sont pas de l'espace automatique.
#[test]
fn l_espace_automatique_se_lit_a_part_de_la_mesure() {
    let styles = STYLES.replace(
        "</w:styles>",
        r#"<w:style w:type="paragraph" w:styleId="Large"><w:name w:val="Large"/><w:pPr><w:spacing w:before="280"/></w:pPr></w:style></w:styles>"#,
    );
    let web = style("Web");
    let body = [
        para(&format!(r#"{web}<w:spacing w:before="240"/>"#), "Encore automatique."),
        para(&format!(r#"{web}<w:spacing w:before="240" w:beforeAutospacing="0"/>"#), "Mesuré."),
        para(&style("Large"), "Quatorze points."),
    ];
    let mut d = with_body_and(&body, &[("word/styles.xml", &styles)]);
    let l = look(&mut d, 0);
    assert_eq!((l.before, l.before_auto, l.after, l.after_auto), (Some(14.0), true, Some(14.0), true));
    let l = look(&mut d, 1);
    assert_eq!((l.before, l.before_auto, l.after_auto), (Some(12.0), false, true));
    set(&mut d, "p2", json!({"before": 6}), false);
    assert_eq!(ppr(&d, 2), format!(r#"{}<w:spacing w:before="120"/>"#, style("Large")));
}

#[test]
fn les_reglages_du_document_disent_sa_mise_en_page() {
    let read = |compat: &str| {
        let xml = format!(r#"<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:zoom w:percent="100"/>{compat}</w:settings>"#);
        with_body_and(&[para("", "Texte.")], &[("word/settings.xml", &xml)]).model().unwrap().compat
    };
    let mode = |n: u32| format!(r#"<w:compatSetting w:name="overrideTableStyleFontSizeAndJustification" w:uri="u" w:val="1"/><w:compatSetting w:name="compatibilityMode" w:uri="u" w:val="{n}"/>"#);
    assert_eq!(read(""), Compat { mode: 12, sums: false, tab: None });
    assert_eq!(read(&format!("<w:compat>{}</w:compat>", mode(15))), Compat { mode: 15, sums: false, tab: None });
    assert_eq!(read(&format!("<w:compat><w:doNotUseHTMLParagraphAutoSpacing/>{}</w:compat>", mode(14))), Compat { mode: 14, sums: true, tab: None });
    assert!(!read(r#"<w:compat><w:doNotUseHTMLParagraphAutoSpacing w:val="0"/></w:compat>"#).sums);
    // Le pas des taquets par défaut : 36 points sans rien, ou quand il n'a pas de sens.
    let tab = |v: &str| read(&format!(r#"<w:defaultTabStop w:val="{v}"/>"#)).tab;
    assert_eq!((tab("709"), tab("720"), tab("0"), tab("x")), (Some(35.45), None, None, None));
}

/// Un en-tête à trois places, le même sans celle du milieu et la dernière
/// tirée par des points, et un paragraphe qui se règle encore.
const TAQUETS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults/>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Entete"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="right" w:pos="9360"/><w:tab w:val="center" w:pos="4680"/></w:tabs></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Points"><w:name w:val="Points"/><w:basedOn w:val="Entete"/><w:pPr><w:tabs><w:tab w:val="clear" w:pos="4680"/><w:tab w:val="right" w:leader="dot" w:pos="9355"/></w:tabs></w:pPr></w:style>
</w:styles>"#;

#[test]
fn les_taquets_s_ajoutent_d_un_style_a_l_autre() {
    let own = |tabs: &str| format!("{}<w:tabs>{tabs}</w:tabs>", style("Points"));
    let body = [
        para("", "Rien."),
        para(&style("Entete"), "Trois places."),
        para(&style("Points"), "Deux."),
        para(&own(r#"<w:tab w:val="decimal" w:pos="2835"/><w:tab w:val="left" w:pos="-360"/>"#), "Trois."),
        para(&own(r#"<w:tab w:val="clear" w:pos="9360"/><w:tab w:val="bar" w:pos="1440"/><w:tab w:val="end" w:leader="underscore" w:pos="7200"/>"#), "Deux."),
        para(&style("Inconnu"), "Comme le texte."),
    ];
    let m = with_body_and(&body, &[("word/styles.xml", TAQUETS)]).model().unwrap();
    let tab = |pos: f32, align: Option<&'static str>, leader: Option<&'static str>| Tab { pos, align, leader };
    let had: Vec<&[Tab]> = m.paragraphs.iter().map(|p| p.look.tabs.as_slice()).collect();
    assert_eq!(had[0], []);
    assert_eq!(had[1], [tab(234.0, Some("center"), None), tab(468.0, Some("right"), None)]);
    // À un quart de point près, c'est la même place : le nouveau remplace l'ancien.
    assert_eq!(had[2], [tab(467.75, Some("right"), Some("dot"))]);
    assert_eq!(had[3], [tab(-18.0, None, None), tab(141.75, Some("decimal"), None), tab(467.75, Some("right"), Some("dot"))]);
    assert_eq!(had[4], [tab(72.0, Some("bar"), None), tab(360.0, Some("right"), Some("underscore"))]);
    assert_eq!(m.paragraphs[5].look, m.paragraphs[0].look);
}

/// Les en-têtes de la galerie de Word : « à droite » et « au milieu » sans taquet.
#[test]
fn une_tabulation_de_position_dit_ou_elle_va() {
    let run = r#"<w:r><w:t>a</w:t><w:ptab w:relativeTo="margin" w:alignment="center" w:leader="none"/><w:t>b</w:t><w:tab/><w:ptab w:relativeTo="indent" w:alignment="right" w:leader="dot"/><w:t>c</w:t></w:r>"#;
    let m = with_body(&[format!("<w:p>{run}</w:p>")]).model().unwrap();
    let p = &m.paragraphs[0];
    assert_eq!(p.text, "a\tb\t\tc");
    let had: Vec<Option<Ptab>> = p.segments.iter().filter(|s| s.kind == "tab").map(|s| s.ptab.clone()).collect();
    assert_eq!(had, [Some(Ptab { align: Some("center"), indent: false, leader: None }), None, Some(Ptab { align: Some("right"), indent: true, leader: Some("dot") })]);
}

/// Comme un Word récent : crénage et ligatures demandés partout, un titre qui
/// resserre ses lettres et ne crène qu'à partir de 14 points, un style qui
/// retire tout, un style de caractère qui écarte.
const LETTRES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="2"/><w:sz w:val="24"/><w14:ligatures w14:val="standardContextual"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Titre"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:spacing w:val="-10"/><w:kern w:val="28"/><w:sz w:val="56"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Sans"><w:name w:val="Sans"/><w:basedOn w:val="Normal"/><w:rPr><w:kern w:val="0"/><w14:ligatures w14:val="none"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Large"><w:name w:val="Large"/><w:rPr><w:spacing w:val="20"/></w:rPr></w:style>
</w:styles>"#;

#[test]
fn les_lettres_se_serrent_ou_s_ecartent_comme_le_document_le_demande() {
    let run = |rpr: &str, text: &str| format!("<w:r><w:rPr>{rpr}</w:rPr><w:t>{text}</w:t></w:r>");
    let mixed = [
        run("", "a"),
        run("<w:kern w:val=\"0\"/>", "b"),
        run("<w14:ligatures w14:val=\"none\"/>", "c"),
        run("<w:spacing w:val=\"-6\"/>", "d"),
        run("<w:rStyle w:val=\"Large\"/>", "e"),
        run("<w:rStyle w:val=\"Large\"/><w:spacing w:val=\"0\"/><w:kern w:val=\"2\"/>", "f"),
    ]
    .concat();
    let body = [para("", "Texte."), para(&style("Titre"), "Titre."), para(&style("Sans"), "Sans."), format!("<w:p>{mixed}</w:p>")];
    let mut d = with_body_and(&body, &[("word/styles.xml", LETTRES)]);
    let letters = |l: &Look| (l.kern, l.liga, l.spacing);
    // Du document, puis du style.
    assert_eq!(letters(&look(&mut d, 0)), (Some(1.0), true, None));
    assert_eq!(letters(&look(&mut d, 1)), (Some(14.0), true, Some(-0.5)));
    assert_eq!(letters(&look(&mut d, 2)), (None, false, None));
    // Un passage ne dit que ce qui le distingue de son paragraphe.
    let model = d.model().unwrap();
    for p in &model.paragraphs[..3] {
        assert!(p.segments.iter().all(|s| (s.kern, s.liga, s.spacing) == (None, None, None)), "{:?}", p.segments);
    }
    let said: Vec<_> = model.paragraphs[3].segments.iter().map(|s| (s.text.as_str(), s.kern, s.liga, s.spacing)).collect();
    assert_eq!(
        said,
        [("a", None, None, None), ("b", Some(0.0), None, None), ("c", None, Some(false), None), ("d", None, None, Some(-0.3)), ("e", None, None, Some(1.0)), ("f", None, None, None)]
    );

    // Un document qui ne demande rien, comme ceux d'avant 2023 : rien.
    let mut plain = doc(&[&para("", "Texte.")]);
    assert_eq!(letters(&look(&mut plain, 0)), (None, false, None));
    let said = serde_json::to_string(&plain.model().unwrap().paragraphs[0]).unwrap();
    assert!(!said.contains("kern") && !said.contains("liga") && !said.contains("spacing"), "{said}");
}

#[test]
fn en_suivi_un_reglage_se_refuse() {
    let own = r#"<w:spacing w:after="0"/><w:ind w:left="284"/>"#;
    let mut d = doc(&[&para(own, "Texte.")]);
    set(&mut d, "p0", json!({"left": 36, "line": 2}), true);
    set(&mut d, "p0", json!({"after": 12}), true);
    assert!(d.document_xml().contains(&format!("<w:pPr>{own}</w:pPr></w:pPrChange>")), "le premier état reste la référence");
    assert_eq!(d.document_xml().matches("<w:pPrChange").count(), 1);
    decide_all(&mut d, Decision::Reject, None).unwrap();
    assert_eq!(ppr(&d, 0), own);
}

/// Un style reprend ce qui couvre au moins la moitié du texte, marque ¶
/// comprise ; un mot en gras garde son gras, un surlignage aussi.
#[test]
fn un_style_reprend_la_mise_en_forme_de_tout_le_texte() {
    let big = r#"<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:b/><w:sz w:val="40"/><w:highlight w:val="yellow"/><w:lang w:val="fr-CA"/></w:rPr>"#;
    let title = format!(r#"<w:p><w:pPr><w:rPr><w:sz w:val="40"/></w:rPr></w:pPr><w:r>{big}<w:t xml:space="preserve">Zone d'étude </w:t></w:r><w:r><w:rPr><w:i/><w:sz w:val="40"/></w:rPr><w:t>et sites</w:t></w:r></w:p>"#);
    for tracked in [false, true] {
        let mut d = doc(&[&title]);
        set(&mut d, "p0", json!({"style": "Titre2"}), tracked);
        let m = d.model().unwrap();
        let p = &m.paragraphs[0];
        assert_eq!(p.heading, Some(2));
        // Taille, police et gras (la moitié du texte ou plus) sont ceux du
        // style ; l'italique du reste, le surlignage et la langue restent.
        let of = |i: usize| (p.segments[i].size, p.segments[i].font.as_deref(), p.segments[i].b, p.segments[i].i, p.segments[i].highlight.as_deref());
        assert_eq!(of(0), (None, None, None, None, Some("yellow")));
        assert_eq!(of(1), (None, None, None, Some(true), None));
        assert!(p.mark.is_none() || p.mark.as_ref().unwrap().size.is_none());
        assert_eq!(d.document_xml().matches("<w:lang ").count(), if tracked { 2 } else { 1 });
        if tracked {
            // Un seul geste dans la marge, qui se refuse d'un clic.
            let here = m.changes.iter().filter(|c| c.paragraph.as_deref() == Some("p0"));
            assert_eq!(here.map(|c| (c.kind.as_str(), c.text.as_str())).collect::<Vec<_>>(), [("format", "Zone d'étude et sites")]);
            decide_all(&mut d, Decision::Reject, None).unwrap();
            assert_eq!(d.document_xml().matches(r#"<w:sz w:val="40"/>"#).count(), 3);
            assert!(!d.document_xml().contains("Change ") && d.document_xml().contains(big), "tout revient");
        }
    }
    // Un seul mot en gras : le style ne le touche pas.
    let word = r#"<w:p><w:r><w:t xml:space="preserve">Le bilan de masse est </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>négatif</w:t></w:r><w:r><w:t>.</w:t></w:r></w:p>"#;
    let mut d = doc(&[word]);
    set(&mut d, "p0", json!({"style": "Corps"}), false);
    assert_eq!(d.model().unwrap().paragraphs[0].segments[1].b, Some(true));
    assert_eq!(ppr(&d, 0), style("Corps"));
    // Redonner le même style suffit à reprendre la main.
    let mut d = doc(&[&format!(r#"<w:p><w:pPr>{}<w:rPr><w:sz w:val="40"/></w:rPr></w:pPr><w:r><w:rPr><w:sz w:val="40"/></w:rPr><w:t>Titre</w:t></w:r></w:p>"#, style("Titre2"))]);
    set(&mut d, "p0", json!({"style": "Titre2"}), false);
    assert!(!d.document_xml().contains("w:sz"));
}

/// Un titre ou le style ordinaire sortent le paragraphe de sa liste ; un
/// titre numéroté reprend son numéro, même éteint à la main.
#[test]
fn un_style_regle_aussi_le_numero() {
    let item = format!(r#"{}<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>"#, style("Paragraphedeliste"));
    let quiet = format!(r#"{}<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>"#, style("Titre1"));
    let mut d = doc(&[&para(&item, "Un."), &para(&item, "Deux."), &para(&item, "Trois."), &para(&quiet, "Titre")]);
    set(&mut d, "p0", json!({"style": "Normal"}), false);
    set(&mut d, "p1", json!({"style": "Titre2"}), false);
    set(&mut d, "p2", json!({"style": "Corps"}), false);
    set(&mut d, "p3", json!({"style": "Titre1"}), false);
    let m = d.model().unwrap();
    let labels: Vec<Option<&str>> = m.paragraphs.iter().map(|p| p.num.as_ref().map(|n| n.label.as_str())).collect();
    assert_eq!(labels, [None, None, Some("1."), Some("1")]);
    assert_eq!((ppr(&d, 0), ppr(&d, 1), ppr(&d, 3)), (String::new(), style("Titre2"), style("Titre1")));
}

fn indent(d: &mut Docx, refs: &[&str], by: i8, tracked: bool) -> i64 {
    let op: Op = serde_json::from_value(json!({"op": "indent", "paragraphs": refs, "by": by})).unwrap();
    ops::apply(d, &op, tracked, &sig("Thierry")).unwrap()["changed"].as_i64().unwrap()
}

#[test]
fn les_boutons_de_retrait_vont_au_taquet_suivant() {
    let item = format!(r#"{}<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>"#, style("Paragraphedeliste"));
    let mut d = doc(&[&para("", "Libre."), &para(&style("Corps"), "Corps."), &para(&item, "Un."), &para(&style("Bibliographie"), "Cuffey, 2010.")]);
    let all = ["p0", "p1", "p2", "p3"];
    let lefts = |d: &mut Docx| (0..4).map(|i| look(d, i).left.unwrap_or(0.0)).collect::<Vec<_>>();
    assert_eq!(indent(&mut d, &all, 1, false), 4);
    // 28,35 points vont à 36 ; l'élément de liste passe au niveau suivant.
    assert_eq!(lefts(&mut d), [36.0, 36.0, 72.0, 72.0]);
    assert_eq!(d.model().unwrap().paragraphs[2].num.as_ref().map(|n| (n.level, n.label.clone())), Some((1, "a.".into())));
    assert_eq!(look(&mut d, 3).first, Some(-36.0));
    assert_eq!(indent(&mut d, &all, -1, false), 4);
    assert_eq!(lefts(&mut d), [0.0, 0.0, 36.0, 36.0]);
    assert_eq!(ppr(&d, 0), "");
    assert_eq!(ppr(&d, 3), style("Bibliographie"), "au retrait du style, plus rien à écrire");
    // Au bout : ni au-delà de la marge, ni première ligne dehors.
    assert_eq!(indent(&mut d, &all, -1, false), 0);
    assert_eq!(indent(&mut d, &["p0"], 1, true), 1);
    decide_all(&mut d, Decision::Reject, None).unwrap();
    assert_eq!(look(&mut d, 0).left, None);
}

#[test]
fn les_boutons_de_retrait_suivent_les_taquets_du_document() {
    let settings = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="708"/></w:settings>"#;
    let mut d = with_body_and(&[para("", "Libre.")], &[("word/styles.xml", STYLES), ("word/settings.xml", settings)]);
    for left in ["708", "1416", "2124"] {
        indent(&mut d, &["p0"], 1, false);
        assert_eq!(ppr(&d, 0), format!(r#"<w:ind w:left="{left}"/>"#));
    }
    indent(&mut d, &["p0"], -1, false);
    assert_eq!(ppr(&d, 0), r#"<w:ind w:left="1416"/>"#);
}

#[test]
fn un_style_inconnu_ou_un_alignement_inconnu_se_refusent() {
    let mut d = doc(&[&para("", "Texte.")]);
    let before = d.document_xml().to_string();
    for props in [ParaProps { style: Some("Absent".into()), ..Default::default() }, ParaProps { align: Some("milieu".into()), left: Some(10.0), ..Default::default() }] {
        assert!(format_paragraph(&mut d, "p0", &props, false, &sig("Thierry")).is_err());
    }
    assert!(ops::apply(&mut d, &Op::Indent { paragraphs: vec![], by: 1 }, false, &sig("Thierry")).is_err());
    assert_eq!(d.document_xml(), before);
}
