//! Listes : les numéros et les puces que Word afficherait, et les gestes qui
//! les mettent, les retirent et les changent de niveau.

mod common;

use atelier_docx::list_edit::ListSet;
use atelier_docx::lists::Num;
use atelier_docx::model::Para;
use atelier_docx::ops::{self, Op};
use atelier_docx::review::{Decision, decide_all};
use atelier_docx::session::Session;
use atelier_docx::{Docx, structure};
use common::*;
use serde_json::json;

const NS: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml""#;

/// Un niveau, à 36 points de plus que le précédent.
fn lvl(k: usize, format: &str, text: &str, extra: &str) -> String {
    let left = 720 * (k + 1);
    format!(r#"<w:lvl w:ilvl="{k}"><w:start w:val="1"/><w:numFmt w:val="{format}"/>{extra}<w:lvlText w:val="{text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{left}" w:hanging="360"/></w:pPr></w:lvl>"#)
}

/// `word/numbering.xml` : ces définitions, et une liste par définition nommée
/// (`(numId, abstractNumId, réglages propres)`).
fn numbering(definitions: &[&str], lists: &[(u32, u32, &str)]) -> String {
    let abstracts: String = definitions.iter().enumerate().map(|(k, l)| format!(r#"<w:abstractNum w:abstractNumId="{k}">{l}</w:abstractNum>"#)).collect();
    let nums: String = lists.iter().map(|(id, a, own)| format!(r#"<w:num w:numId="{id}"><w:abstractNumId w:val="{a}"/>{own}</w:num>"#)).collect();
    format!("<w:numbering {NS}>{abstracts}{nums}</w:numbering>")
}

fn styles(extra: &str) -> String {
    format!(r#"<w:styles {NS}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>{extra}</w:styles>"#)
}

/// Paragraphe de la liste `id` au niveau `level`, son texte étant `text`.
fn item(id: u32, level: u8, text: &str) -> String {
    format!(r#"<w:p><w:pPr><w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{id}"/></w:numPr></w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>"#)
}

fn plain(text: &str) -> String {
    format!("<w:p><w:r><w:t>{text}</w:t></w:r></w:p>")
}

/// La liste ordinaire de Word : 1. a. i.
fn ordinary() -> String {
    lvl(0, "decimal", "%1.", "") + &lvl(1, "lowerLetter", "%2.", "") + &lvl(2, "lowerRoman", "%3.", "")
}

fn doc(body: &[String], numbering: &str) -> Docx {
    with_body_and(body, &[("word/numbering.xml", numbering), ("word/styles.xml", &styles(""))])
}

fn paras(d: &mut Docx) -> Vec<Para> {
    d.model().unwrap().paragraphs
}

fn nums(d: &mut Docx) -> Vec<Option<Num>> {
    paras(d).into_iter().map(|p| p.num).collect()
}

/// Ce qui s'affiche devant chaque paragraphe (`-` : rien).
fn labels(d: &mut Docx) -> Vec<String> {
    nums(d).into_iter().map(|n| n.map_or("-".into(), |n| n.label)).collect()
}

fn list(d: &mut Docx, refs: &[&str], set: ListSet, tracked: bool) -> i64 {
    let op = Op::List { paragraphs: refs.iter().map(|r| r.to_string()).collect(), set };
    ops::apply(d, &op, tracked, &sig("Thierry")).unwrap()["changed"].as_i64().unwrap()
}

#[test]
fn une_liste_compte_par_niveau_et_reprend_sous_chaque_element() {
    let n = numbering(&[&ordinary()], &[(1, 0, "")]);
    let body: Vec<String> = [0, 1, 1, 2, 2, 1, 0, 1, 2].iter().map(|l| item(1, *l, "x")).collect();
    assert_eq!(labels(&mut doc(&body, &n)), ["1.", "a.", "b.", "i.", "ii.", "c.", "2.", "a.", "i."]);
}

#[test]
fn les_niveaux_du_dessus_comptent_meme_sans_leur_paragraphe() {
    let levels = lvl(0, "upperRoman", "%1", "") + &lvl(1, "decimal", "%1.%2", "") + &lvl(2, "decimal", "%1.%2.%3", "<w:isLgl/>");
    let n = numbering(&[&levels], &[(1, 0, "")]);
    // Un élément plus profond d'abord : le niveau du dessus a servi son
    // premier numéro, et l'élément suivant de ce niveau est le deuxième.
    let body: Vec<String> = [1, 1, 0, 2, 1].iter().map(|l| item(1, *l, "x")).collect();
    assert_eq!(labels(&mut doc(&body, &n)), ["I.1", "I.2", "II", "2.1.1", "II.2"], "numérotation juridique : tout en chiffres arabes");
}

#[test]
fn deux_listes_d_une_meme_definition_comptent_ensemble_sauf_depart_force() {
    let restart = r#"<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>"#;
    let n = numbering(&[&ordinary()], &[(1, 0, ""), (2, 0, ""), (3, 0, restart)]);
    let body = [item(1, 0, "x"), item(1, 0, "x"), item(2, 0, "x"), plain("Entre deux."), item(3, 0, "x"), item(3, 0, "x"), item(1, 0, "x")];
    // Le départ forcé ne sert qu'à la première rencontre.
    assert_eq!(labels(&mut doc(&body, &n)), ["1.", "2.", "3.", "-", "1.", "2.", "3."]);

    // Départ forcé d'un sous-niveau : le niveau du dessus continue.
    let sub = r#"<w:lvlOverride w:ilvl="1"><w:startOverride w:val="4"/></w:lvlOverride>"#;
    let n = numbering(&[&ordinary()], &[(1, 0, ""), (2, 0, sub)]);
    let body = [item(1, 0, "x"), item(1, 1, "x"), item(2, 1, "x"), item(2, 0, "x"), item(2, 1, "x")];
    assert_eq!(labels(&mut doc(&body, &n)), ["1.", "a.", "d.", "2.", "d."]);
}

#[test]
fn un_niveau_peut_ne_jamais_reprendre_ou_seulement_apres_un_titre_plus_haut() {
    let never = lvl(0, "decimal", "%1.", "") + &lvl(1, "decimal", "%2)", r#"<w:lvlRestart w:val="0"/>"#);
    let body: Vec<String> = [0, 1, 1, 0, 1].iter().map(|l| item(1, *l, "x")).collect();
    assert_eq!(labels(&mut doc(&body, &numbering(&[&never], &[(1, 0, "")]))), ["1.", "1)", "2)", "2.", "3)"]);

    let chapter = lvl(0, "decimal", "%1.", "") + &lvl(1, "decimal", "%2.", "") + &lvl(2, "decimal", "%3)", r#"<w:lvlRestart w:val="1"/>"#);
    let body: Vec<String> = [0, 1, 2, 1, 2, 0, 1, 2].iter().map(|l| item(1, *l, "x")).collect();
    assert_eq!(labels(&mut doc(&body, &numbering(&[&chapter], &[(1, 0, "")]))), ["1.", "1.", "1)", "2.", "2)", "2.", "1.", "1)"]);
}

#[test]
fn les_formats_de_numero_sont_ceux_de_word() {
    let start = |v: u32, format: &str, text: &str| lvl(0, format, text, "").replace(r#"<w:start w:val="1"/>"#, &format!(r#"<w:start w:val="{v}"/>"#));
    let custom = r#"<w:lvl w:ilvl="0"><w:start w:val="7"/><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="w14"><w:numFmt w:val="custom" w:format="001, 002, 003, ..."/></mc:Choice><mc:Fallback><w:numFmt w:val="decimal"/></mc:Fallback></mc:AlternateContent><w:lvlText w:val="E%1"/></w:lvl>"#;
    let cases = [
        (start(27, "upperLetter", "%1)"), ["AA)", "BB)"]),
        (start(3, "lowerRoman", "(%1)"), ["(iii)", "(iv)"]),
        (start(9, "decimalZero", "%1"), ["09", "10"]),
        (start(0, "decimal", "§ %1"), ["§ 0", "§ 1"]),
        (start(1, "none", "Remarque."), ["Remarque.", "Remarque."]),
        (start(1, "none", "%1"), ["", ""]),
        (custom.to_string(), ["E007", "E008"]),
        // Un format d'une autre langue : des chiffres plutôt que rien.
        (start(1, "aiueo", "%1."), ["1.", "2."]),
    ];
    for (level, expected) in cases {
        let mut d = doc(&[item(1, 0, "x"), item(1, 0, "x")], &numbering(&[&level], &[(1, 0, "")]));
        assert_eq!(labels(&mut d), expected, "{level}");
    }
}

#[test]
fn une_puce_ecrite_avec_une_police_de_symboles_se_lit_sans_elle() {
    let bullet = |k: usize, text: &str, font: &str| lvl(k, "bullet", text, "").replace("</w:lvl>", &format!(r#"<w:rPr><w:rFonts w:ascii="{font}" w:hAnsi="{font}"/></w:rPr></w:lvl>"#));
    let levels = bullet(0, "\u{F0B7}", "Symbol") + &bullet(1, "o", "Courier New") + &bullet(2, "\u{F0A7}", "Wingdings") + &bullet(3, "–", "Times New Roman") + &bullet(4, "Ø", "Wingdings");
    let body: Vec<String> = (0..5).map(|l| item(1, l, "x")).collect();
    let got = nums(&mut doc(&body, &numbering(&[&levels], &[(1, 0, "")])));
    let seen: Vec<(&str, Option<&str>)> = got.iter().flatten().map(|n| (n.label.as_str(), n.font.as_deref())).collect();
    assert_eq!(seen, [("•", None), ("o", Some("Courier New")), ("▪", None), ("–", Some("Times New Roman")), ("➢", None)]);
    assert!(got.iter().flatten().all(|n| n.bullet));
}

#[test]
fn les_titres_numerotes_par_leur_style_ont_leur_numero() {
    let level = |k: usize, text: &str| lvl(k, "decimal", text, &format!(r#"<w:pStyle w:val="Titre{}"/><w:suff w:val="space"/>"#, k + 1));
    let n = numbering(&[&(level(0, "%1") + &level(1, "%1.%2") + &level(2, "%1.%2.%3"))], &[(4, 0, "")]);
    let title = |k: u8, num: &str| format!(r#"<w:style w:type="paragraph" w:styleId="Titre{k}"><w:name w:val="heading {k}"/><w:basedOn w:val="Normal"/><w:pPr>{num}</w:pPr></w:style>"#);
    // Le style « Titre 2 » ne dit pas son niveau : c'est la liste qui le nomme.
    let num = r#"<w:numPr><w:numId w:val="4"/></w:numPr>"#;
    let s = styles(&(title(1, num) + &title(2, num) + &title(3, r#"<w:numPr><w:ilvl w:val="2"/><w:numId w:val="4"/></w:numPr>"#)));
    let h = |k: u8| format!(r#"<w:p><w:pPr><w:pStyle w:val="Titre{k}"/></w:pPr><w:r><w:t>Titre</w:t></w:r></w:p>"#);
    let off = r#"<w:p><w:pPr><w:pStyle w:val="Titre1"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr></w:pPr><w:r><w:t>Remerciements</w:t></w:r></w:p>"#;
    let body = [h(1), h(2), h(2), h(3), off.to_string(), h(1), h(2)];
    let mut d = with_body_and(&body, &[("word/numbering.xml", &n), ("word/styles.xml", &s)]);
    assert_eq!(labels(&mut d), ["1", "1.1", "1.2", "1.2.1", "-", "2", "2.1"]);
    let p = paras(&mut d);
    let first = p[0].num.as_ref().unwrap();
    assert!(first.styled && first.suffix == Some("space"));
    assert_eq!((p[0].look.left, p[1].look.left, p[1].look.first), (Some(36.0), Some(72.0), Some(-18.0)), "retraits du niveau");
    assert_eq!((p[4].look.left, p[4].look.first), (None, None), "la liste retirée à la main emporte ses retraits");
}

#[test]
fn les_retraits_du_paragraphe_l_emportent_sur_ceux_de_sa_liste() {
    let n = numbering(&[&ordinary()], &[(1, 0, "")]);
    let own = r#"<w:p><w:pPr><w:pStyle w:val="Large"/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr><w:ind w:right="200"/></w:pPr><w:r><w:t>x</w:t></w:r></w:p>"#;
    let direct = r#"<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:ind w:left="1000" w:firstLine="0"/></w:pPr><w:r><w:t>x</w:t></w:r></w:p>"#;
    let s = styles(r#"<w:style w:type="paragraph" w:styleId="Large"><w:name w:val="Large"/><w:pPr><w:ind w:left="3000"/></w:pPr></w:style>"#);
    let p = paras(&mut with_body_and(&[own.into(), direct.into()], &[("word/numbering.xml", &n), ("word/styles.xml", &s)]));
    // La liste du paragraphe passe par-dessus les retraits de son style.
    assert_eq!((p[0].look.left, p[0].look.first, p[0].look.right), (Some(72.0), Some(-18.0), Some(10.0)));
    assert_eq!((p[1].look.left, p[1].look.first), (Some(50.0), Some(0.0)));
}

#[test]
fn lecture_et_original_recomptent_sans_les_paragraphes_absents() {
    let n = numbering(&[&ordinary()], &[(1, 0, "")]);
    let marked = |rev: &str, text: &str| {
        let run = if rev == "del" { format!(r#"<w:del w:id="91" w:author="Marie Roy"><w:r><w:delText>{text}</w:delText></w:r></w:del>"#) } else { format!(r#"<w:ins w:id="92" w:author="Marie Roy"><w:r><w:t>{text}</w:t></w:r></w:ins>"#) };
        format!(r#"<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:rPr><w:{rev} w:id="{}" w:author="Marie Roy"/></w:rPr></w:pPr>{run}</w:p>"#, if rev == "del" { 81 } else { 82 })
    };
    let mut d = doc(&[item(1, 0, "un"), marked("del", "barré"), marked("ins", "ajouté"), item(1, 0, "dernier")], &n);
    let got = nums(&mut d);
    let seen: Vec<_> = got.iter().flatten().map(|n| (n.label.as_str(), n.read.as_deref(), n.original.as_deref())).collect();
    // Avec les suivis, Word numérote aussi ce qui est barré.
    assert_eq!(seen, [("1.", None, None), ("2.", Some(""), None), ("3.", Some("2."), Some("")), ("4.", Some("3."), Some("3."))]);
}

#[test]
fn les_notes_et_les_sections_comptent_pour_elles() {
    // Les listes d'une définition repartent après un saut de section si elle le demande.
    let n = format!(
        r#"<w:numbering {NS}><w:abstractNum w:abstractNumId="0" w15:restartNumberingAfterBreak="1">{0}</w:abstractNum><w:abstractNum w:abstractNumId="1" w15:restartNumberingAfterBreak="0">{0}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>"#,
        ordinary()
    );
    let section = r#"<w:p><w:pPr><w:sectPr/></w:pPr></w:p>"#.to_string();
    let mut d = doc(&[item(1, 0, "x"), item(2, 0, "x"), section, item(1, 0, "x"), item(2, 0, "x")], &n);
    assert_eq!(labels(&mut d), ["1.", "1.", "-", "1.", "2."]);
}

#[test]
fn un_fichier_abime_ne_casse_rien() {
    // Liste sans définition, niveau absent, renvois en rond, texte sans fin.
    let long = lvl(0, "decimal", &"%1".repeat(400), "").replace(r#"<w:start w:val="1"/>"#, r#"<w:start w:val="4294967295"/>"#);
    let n = numbering(&[&long, r#"<w:numStyleLink w:val="Rond"/>"#, r#"<w:styleLink w:val="Rond"/>"#], &[(1, 0, ""), (2, 1, ""), (3, 77, "")]);
    let mut d = doc(&[item(1, 0, "x"), item(1, 0, "x"), item(1, 5, "x"), item(2, 0, "x"), item(3, 0, "x"), item(9, 0, "x")], &n);
    let l = labels(&mut d);
    assert!(l[0].len() < 300 && l[1].starts_with("4294967295"));
    assert_eq!(&l[2..], ["-", "-", "-", "-"]);
}

#[test]
fn mettre_des_numeros_puis_continuer_la_liste() {
    // Un document qui n'a encore aucune liste, ni style de liste.
    let mut d = with_body_and(&[plain("Un."), plain("Deux."), plain(""), plain("Trois."), plain("Suite.")], &[("word/styles.xml", &styles(""))]);
    assert_eq!(list(&mut d, &["p0", "p1", "p2", "p3"], ListSet::Number, false), 3, "une ligne vide de la sélection reste sans numéro");
    assert_eq!(labels(&mut d), ["1.", "2.", "-", "3.", "-"]);
    let mut d = reopen(&d);
    let p = paras(&mut d);
    assert_eq!((p[0].style.as_deref(), p[0].look.left, p[0].look.first), (Some("ListParagraph"), Some(36.0), Some(-18.0)));
    // Le paragraphe suivant continue la liste au-dessus de lui.
    list(&mut d, &["p4"], ListSet::Number, false);
    assert_eq!(labels(&mut d), ["1.", "2.", "-", "3.", "4."]);
    // Des puces, elles, commencent une liste d'un autre genre.
    list(&mut d, &["p4"], ListSet::Bullet, false);
    assert_eq!(labels(&mut d), ["1.", "2.", "-", "3.", "•"]);
    if let Some(txt) = libreoffice_text(&d.to_bytes().unwrap()) {
        assert!(txt.contains("1. Un.") && txt.contains("3. Trois.") && txt.contains("• Suite."), "{txt}");
    }
}

#[test]
fn les_puces_du_document_resservent() {
    let n = numbering(&[&ordinary(), &lvl(0, "bullet", "•", "")], &[(1, 0, ""), (2, 1, "")]);
    let mut d = doc(&[item(1, 0, "Un."), plain("Point.")], &n);
    list(&mut d, &["p1"], ListSet::Bullet, false);
    let got = nums(&mut d)[1].clone().unwrap();
    assert_eq!((got.id, got.label.as_str()), (2, "•"));
}

#[test]
fn changer_de_niveau_s_arrete_aux_bouts_de_la_liste() {
    let n = numbering(&[&ordinary()], &[(1, 0, "")]);
    let mut d = doc(&[item(1, 0, "Un."), item(1, 0, "Deux."), plain("Hors liste.")], &n);
    assert_eq!(list(&mut d, &["p1"], ListSet::In, false), 1);
    assert_eq!(labels(&mut d), ["1.", "a.", "-"]);
    assert_eq!(list(&mut d, &["p1"], ListSet::In, false), 1);
    assert_eq!(list(&mut d, &["p1"], ListSet::In, false), 0, "la liste n'a que trois niveaux");
    assert_eq!(labels(&mut d), ["1.", "i.", "-"]);
    for changed in [1, 1, 0] {
        assert_eq!(list(&mut d, &["p1"], ListSet::Out, false), changed);
    }
    assert_eq!(list(&mut d, &["p2"], ListSet::In, false), 0, "hors d'une liste, rien");
    assert_eq!(labels(&mut d), ["1.", "2.", "-"]);
}

#[test]
fn retirer_le_numero_laisse_le_texte_en_place_puis_le_ramene_a_la_marge() {
    let n = numbering(&[&ordinary()], &[(1, 0, "")]);
    let s = styles(r#"<w:style w:type="paragraph" w:styleId="Paragraphedeliste"><w:name w:val="List Paragraph"/><w:pPr><w:ind w:left="720"/></w:pPr></w:style>"#);
    let li = |level: u8| format!(r#"<w:p><w:pPr><w:pStyle w:val="Paragraphedeliste"/><w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>x</w:t></w:r></w:p>"#);
    let mut d = with_body_and(&[li(0), li(1), li(0)], &[("word/numbering.xml", &n), ("word/styles.xml", &s)]);
    list(&mut d, &["p0", "p1"], ListSet::Unmark, false);
    let p = paras(&mut d);
    assert_eq!(p.iter().map(|p| p.num.is_some()).collect::<Vec<_>>(), [false, false, true]);
    assert_eq!((p[0].look.left, p[1].look.left), (Some(36.0), Some(72.0)), "le texte n'a pas bougé");
    assert_eq!((p[0].look.first.unwrap_or(0.0), p[1].look.first.unwrap_or(0.0)), (0.0, 0.0));
    assert!(!d.document_xml().contains(r#"w:ind w:left="720""#), "le retrait du style suffit au premier niveau");
    // Encore un Retour arrière : le paragraphe redevient ordinaire.
    list(&mut d, &["p0", "p1"], ListSet::Off, false);
    let p = paras(&mut d);
    assert_eq!((p[1].style.as_deref(), p[1].look.left), (None, None));
    assert_eq!(list(&mut d, &["p0"], ListSet::Off, false), 0);
    // En une fois, depuis le bouton de la barre.
    list(&mut d, &["p2"], ListSet::Off, false);
    let p = paras(&mut d);
    assert_eq!((p[2].num.is_none(), p[2].style.as_deref(), p[2].look.left), (true, None, None));
}

#[test]
fn un_titre_numerote_change_de_style_avec_son_niveau() {
    let level = |k: usize, text: &str| lvl(k, "decimal", text, &format!(r#"<w:pStyle w:val="Titre{}"/>"#, k + 1));
    let n = numbering(&[&(level(0, "%1") + &level(1, "%1.%2"))], &[(4, 0, "")]);
    let title = |k: u8| format!(r#"<w:style w:type="paragraph" w:styleId="Titre{k}"><w:name w:val="heading {k}"/><w:pPr><w:numPr><w:ilvl w:val="{}"/><w:numId w:val="4"/></w:numPr></w:pPr></w:style>"#, k - 1);
    let h = |k: u8| format!(r#"<w:p><w:pPr><w:pStyle w:val="Titre{k}"/></w:pPr><w:r><w:t>Titre</w:t></w:r></w:p>"#);
    let mut d = with_body_and(&[h(1), h(1), h(1)], &[("word/numbering.xml", &n), ("word/styles.xml", &styles(&(title(1) + &title(2))))]);
    list(&mut d, &["p1"], ListSet::In, false);
    let p = paras(&mut d);
    assert_eq!((p[1].style.as_deref(), p[1].heading), (Some("Titre2"), Some(2)));
    assert_eq!(labels(&mut d), ["1", "1.1", "2"]);
    assert_eq!(list(&mut d, &["p1"], ListSet::In, false), 0);
    // Sans numéro, il reste un titre.
    list(&mut d, &["p1"], ListSet::Off, false);
    let p = paras(&mut d);
    assert_eq!((p[1].num.is_none(), p[1].heading), (true, Some(2)));
    list(&mut d, &["p1"], ListSet::Number, false);
    assert_eq!(paras(&mut d)[1].heading, Some(2), "un numéro ne change pas le style d'un titre");
}

#[test]
fn les_styles_de_liste_de_word_vont_par_famille() {
    let n = numbering(&[&lvl(0, "bullet", "•", ""), &lvl(0, "bullet", "–", "")], &[(1, 0, ""), (2, 1, "")]);
    let family = |id: &str, name: &str, num: u32| format!(r#"<w:style w:type="paragraph" w:styleId="{id}"><w:name w:val="{name}"/><w:pPr><w:numPr><w:numId w:val="{num}"/></w:numPr></w:pPr></w:style>"#);
    let s = styles(&(family("Listepuces", "List Bullet", 1) + &family("Listepuces2", "List Bullet 2", 2)));
    let p = r#"<w:p><w:pPr><w:pStyle w:val="Listepuces"/></w:pPr><w:r><w:t>x</w:t></w:r></w:p>"#.to_string();
    let mut d = with_body_and(&[p.clone(), p], &[("word/numbering.xml", &n), ("word/styles.xml", &s)]);
    list(&mut d, &["p1"], ListSet::In, false);
    assert_eq!(labels(&mut d), ["•", "–"]);
    assert_eq!(paras(&mut d)[1].style.as_deref(), Some("Listepuces2"));
    assert_eq!(list(&mut d, &["p1"], ListSet::In, false), 0);
    list(&mut d, &["p1"], ListSet::Out, false);
    assert_eq!(labels(&mut d), ["•", "•"]);
    list(&mut d, &["p1"], ListSet::Off, false);
    let p = paras(&mut d);
    assert_eq!((p[1].num.is_none(), p[1].style.as_deref()), (true, None));
}

#[test]
fn en_suivi_la_liste_se_refuse_ou_s_accepte() {
    for (how, expected) in [(Decision::Reject, vec!["-", "-"]), (Decision::Accept, vec!["1.", "a."])] {
        let mut d = with_body_and(&[plain("Un."), plain("Deux.")], &[("word/styles.xml", &styles(""))]);
        list(&mut d, &["p0", "p1"], ListSet::Number, true);
        list(&mut d, &["p1"], ListSet::In, true);
        let mine = |d: &mut Docx| d.model().unwrap().changes.into_iter().filter(|c| c.author == "Thierry").map(|c| c.kind).collect::<Vec<_>>();
        assert_eq!(mine(&mut d), ["format", "format"], "un seul suivi par paragraphe");
        assert_eq!(labels(&mut d), ["1.", "a."]);
        decide_all(&mut d, how, None).unwrap();
        assert_eq!(labels(&mut d), expected);
        assert!(mine(&mut d).is_empty());
        assert_eq!(paras(&mut d)[1].style.as_deref(), if expected[0] == "-" { None } else { Some("ListParagraph") });
    }
}

#[test]
fn entree_dans_une_liste_donne_l_element_suivant() {
    let n = numbering(&[&ordinary()], &[(1, 0, "")]);
    let mut d = doc(&[item(1, 0, "Un deux"), item(1, 0, "Trois")], &n);
    structure::split(&mut d, "p0", 3, true, &sig("Thierry")).unwrap();
    let got = nums(&mut d);
    let seen: Vec<_> = got.iter().flatten().map(|n| (n.label.as_str(), n.original.as_deref())).collect();
    // C'est la marque du premier paragraphe qui est neuve : refusée, tout se rejoint.
    assert_eq!(seen, [("1.", Some("")), ("2.", Some("1.")), ("3.", Some("2."))]);
}

#[test]
fn la_seance_annule_une_liste_et_rend_les_numeros_qui_changent() {
    atelier_docx::history::set_root(std::env::temp_dir().join(format!("atelier-docx-listes-{}", std::process::id())));
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("listes.docx");
    let before = with_body_and(&[plain("Un."), plain("Deux."), plain("Trois.")], &[("word/styles.xml", &styles(""))]).to_bytes().unwrap();
    std::fs::write(&path, &before).unwrap();
    let mut s = Session::open(&path).unwrap();
    let me = sig("Thierry");
    s.apply(None, &json!({"op": "list", "paragraphs": ["p0", "p1", "p2"], "set": "number"}), false, &me).unwrap();
    // Un élément retiré au milieu : le suivant change aussi de numéro.
    let a = s.apply(None, &json!({"op": "list", "paragraphs": ["p1"], "set": "off"}), false, &me).unwrap();
    let sent = a.delta["paragraphs"]["insert"].as_array().unwrap();
    assert_eq!(sent.last().unwrap()["num"]["label"], "2.");
    assert!(sent[sent.len() - 2].get("num").is_none_or(|n| n.is_null()));
    s.flush().unwrap();
    let mut d = Docx::from_bytes(std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(labels(&mut d), ["1.", "-", "2."]);
}
