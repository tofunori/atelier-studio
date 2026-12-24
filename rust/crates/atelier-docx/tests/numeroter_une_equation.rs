//! Numéroter une équation contre la marge (Thierry, 2026-12-23 : « Oui, code tout
//! ainsi »). Son numéro s'écrit comme Word l'écrit, suit les autres et se cite ;
//! la formule, elle, se corrige sans lui.

mod common;
use atelier_docx::Docx;
use atelier_docx::check::problems;
use atelier_docx::model::Segment;
use atelier_docx::session::{Session, apply_delta};
use common::legende::*;
use common::pose::*;
use common::*;
use serde_json::{Value, json};

const M: &str = r#"xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math""#;

/// Un run d'équation, comme Word l'écrit.
fn sign(t: &str) -> String {
    format!(r#"<m:r><w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr><m:t xml:space="preserve">{t}</m:t></m:r>"#)
}

/// Un champ dans une équation : son code y est un signe comme les autres.
fn held(code: &str, shown: &str) -> String {
    let mark = |kind: &str| format!(r#"<m:r><w:fldChar w:fldCharType="{kind}"/></m:r>"#);
    [mark("begin"), sign(&format!(" {code} ")), mark("separate"), sign(shown), mark("end")].concat()
}

const SEQ: &str = r"SEQ Equation \* ARABIC";

fn between(open: &str, close: &str, inner: &str) -> String {
    format!(r#"<m:d><m:dPr><m:begChr m:val="{open}"/><m:endChr m:val="{close}"/></m:dPr><m:e>{inner}</m:e></m:d>"#)
}

/// Une équation centrée sur sa ligne.
fn framed(inner: &str) -> String {
    format!("<w:p><m:oMathPara {M}><m:oMath>{inner}</m:oMath></m:oMathPara></w:p>")
}

/// Ce que Word fait de « body#number ».
fn array(rows: &[String]) -> String {
    let rows: String = rows.iter().map(|r| format!("<m:e>{r}</m:e>")).collect();
    framed(&format!(r#"<m:eqArr><m:eqArrPr><m:maxDist m:val="1"/></m:eqArrPr>{rows}</m:eqArr>"#))
}

/// `body (n)`, comptée par Word.
fn native(body: &str, n: &str) -> String {
    array(&[sign(body) + &sign("#") + &between("(", ")", &held(SEQ, n))])
}

/// Chaque paragraphe tel qu'il se lit : `{…}` pour une équation dans la ligne,
/// `[…]` pour une équation centrée, son numéro après un `|`.
fn lines(d: &mut Docx) -> Vec<String> {
    let show = |s: &Segment| match (&s.latex, &s.tag) {
        (Some(l), None) if s.display => format!("[{l}]"),
        (Some(l), Some(tag)) if s.display => format!("[{l} | {tag}]"),
        (Some(l), None) => format!("{{{l}}}"),
        (Some(l), Some(tag)) => format!("{{{l} | {tag}}}"),
        _ => s.text.clone(),
    };
    let gone = |s: &&Segment| matches!(s.rev, Some("del" | "moveFrom"));
    d.model().unwrap().paragraphs.iter().map(|p| p.segments.iter().filter(|s| !gone(s)).map(show).collect()).collect()
}

/// La page après `op`, qui se décide dans les deux sens.
fn after(start: &Docx, op: Value) -> Vec<String> {
    let [(mut plain, _), _] = both_ways(start, &op);
    lines(&mut plain)
}

/// Les numéros que Word tient dans le corps, et ce qu'ils montrent.
fn counted(d: &mut Docx) -> Vec<(String, String)> {
    shown(d).1
}

/// Pose `latex` numérotée.
fn pose(paragraph: &str, at: usize, latex: &str) -> Value {
    json!({"op": "insert_math", "paragraph": paragraph, "at": at, "latex": latex, "numbered": true})
}

fn stand(paragraph: &str, latex: &str, how: Value) -> Value {
    let mut op = json!({"op": "replace_math", "paragraph": paragraph, "index": 0, "latex": latex});
    op.as_object_mut().unwrap().extend(how.as_object().unwrap().clone());
    op
}

#[test]
fn elle_s_ecrit_comme_dans_word() {
    let start = doc(&[text("Un deux."), text(""), text("Fin.")]);
    let [(mut d, r), (tracked, _)] = both_ways(&start, &pose("p0", 8, "E=mc^2"));
    assert_eq!(lines(&mut d), ["Un deux.", "[E=mc^{2} | (1)]", "", "Fin."]);
    assert_eq!((&r["paragraph"], &r["index"], &r["own"]), (&json!("p1"), &json!(0), &Value::Null));
    one_gesture(&tracked, "équation");
    // Le tableau d'une rangée que Word fait de `E=mc^2#(1)`, et son champ.
    let xml = d.document_xml().to_string();
    let number = concat!(
        r##"<m:r><m:t xml:space="preserve">#</m:t></m:r><m:d><m:e>"##,
        r#"<m:r><m:rPr><m:sty m:val="p"/></m:rPr><w:fldChar w:fldCharType="begin"/></m:r>"#,
        r#"<m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t xml:space="preserve"> SEQ Equation \* ARABIC </m:t></m:r>"#,
        r#"<m:r><m:rPr><m:sty m:val="p"/></m:rPr><w:fldChar w:fldCharType="separate"/></m:r>"#,
        r#"<m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t xml:space="preserve">1</m:t></m:r>"#,
        r#"<m:r><m:rPr><m:sty m:val="p"/></m:rPr><w:fldChar w:fldCharType="end"/></m:r></m:e></m:d></m:e></m:eqArr></m:oMath></m:oMathPara>"#
    );
    assert!(xml.contains(number), "{xml}");
    assert!(xml.contains(r#"<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:eqArr><m:eqArrPr><m:maxDist m:val="1"/></m:eqArrPr><m:e>"#), "{xml}");
    let p = &d.model().unwrap().paragraphs[1];
    assert_eq!(p.text, "E=mc2 (1)", "le numéro se lit et se cherche");
    let l = p.legend.as_ref().unwrap();
    let cite = json!({"full": "Équation\u{a0}(1)", "short": "Éq.\u{a0}(1)", "number": "(1)"});
    assert_eq!(json!(l), json!({"kind": "equation", "label": "", "number": "1", "at": 7, "text": 9, "auto": true, "cite": cite}));
}

#[test]
fn ou_que_soit_le_curseur() {
    let start = doc(&[text("Un deux."), text(""), table(&["Zone", ""], 3000), text("Fin.")]);
    let on = |paragraph: &str, at: usize| after(&start, pose(paragraph, at, "x"));
    assert_eq!(on("p0", 0), ["[x | (1)]", "Un deux.", "", "Zone", "", "Fin."]);
    assert_eq!(on("p0", 3), ["Un ", "[x | (1)]", "deux.", "", "Zone", "", "Fin."]);
    assert_eq!(on("p1", 0), ["Un deux.", "[x | (1)]", "Zone", "", "Fin."]);
    assert_eq!(on("p3", 0), ["Un deux.", "", "Zone", "[x | (1)]", "Fin."]);
    let over = json!({"op": "insert_math", "paragraph": "p0", "at": 3, "latex": "x", "numbered": true, "over": {"to": "p0", "end": 8}});
    assert_eq!(after(&start, over), ["Un ", "[x | (1)]", "", "Zone", "", "Fin."]);
}

#[test]
fn les_numeros_suivent() {
    let start = doc(&[text("Un."), native("a", "1"), text("Deux."), native("b", "2"), text("Trois.")]);
    let numbers = |v: Vec<String>| v.into_iter().filter(|l| l.starts_with('[')).collect::<Vec<_>>();
    assert_eq!(numbers(after(&start, pose("p0", 3, "x"))), ["[x | (1)]", "[a | (2)]", "[b | (3)]"]);
    assert_eq!(numbers(after(&start, pose("p2", 5, "x"))), ["[a | (1)]", "[x | (2)]", "[b | (3)]"]);
    let gone = json!({"op": "delete_range", "paragraph": "p1", "start": 0, "to": "p2", "end": 0});
    assert_eq!(after(&start, gone), ["Un.", "Deux.", "[b | (1)]", "Trois."]);
    // Déplacée au bout d'un texte, elle prend sa propre ligne.
    let moved = json!({"op": "move_math", "paragraph": "p1", "index": 0, "to": "p4", "at": 6});
    assert_eq!(after(&start, moved), ["Un.", "", "Deux.", "[b | (1)]", "Trois.", "[a | (2)]"]);
}

#[test]
fn une_equation_en_place_recoit_un_numero_et_le_perd() {
    let start = doc(&[text("Un."), framed(&sign("a=b")), text("Fin.")]);
    for tracked in [false, true] {
        let mut d = start.clone();
        let r = play(&mut d, stand("p1", "a=b", json!({"numbered": true})), tracked, "Thierry");
        assert_eq!((lines(&mut d), &r["changes"]), (vec!["Un.".into(), "[a=b | (1)]".into(), "Fin.".into()], &json!([])), "un numéro n'est jamais suivi");
        // La formule reste celle que Word a écrite.
        assert!(d.document_xml().contains(&(sign("a=b") + r#"<m:r><m:t xml:space="preserve">#"#)), "{}", d.document_xml());
        let numbered = d.clone();
        play(&mut d, stand("p1", "a=b", json!({"numbered": false})), tracked, "Thierry");
        assert_eq!(lines(&mut d), ["Un.", "[a=b]", "Fin."]);
        assert!(d.document_xml().contains(&format!("{}</m:oMath></m:oMathPara>", sign("a=b"))));
        assert_eq!(problems(&mut d).unwrap(), problems(&mut start.clone()).unwrap());
        // Rendue au texte, elle n'en garde pas.
        let mut d = numbered;
        play(&mut d, stand("p1", "a=b", json!({"display": false})), tracked, "Thierry");
        assert_eq!(lines(&mut d), ["Un.", "{a=b}", "Fin."]);
        play(&mut d, stand("p1", "a=b", json!({"numbered": true})), tracked, "Thierry");
        assert_eq!(lines(&mut d), ["Un.", "[a=b | (1)]", "Fin."]);
    }
    // Entourée de texte, elle passe sur sa ligne.
    let inline = doc(&[para(&[run("Soit "), format!("<m:oMath {M}>{}</m:oMath>", sign("a=b")), run(" ici.")].concat()), text("Fin.")]);
    assert_eq!(after(&inline, stand("p0", "a=b", json!({"numbered": true}))), ["Soit ", "[a=b | (1)]", " ici.", "Fin."]);
}

#[test]
fn la_formule_se_corrige_sans_le_numero() {
    let start = doc(&[text("Un."), array(&[sign("a=b") + &sign("#") + &between("(", ")", &marked(7, &held(SEQ, "1")))]), text("Fin.")]);
    let number = |d: &Docx| d.document_xml().split_once("#</m:t>").unwrap().1.split_once("</m:oMath>").unwrap().0.to_string();
    let was = number(&start);
    for latex in ["a=b+c", "a", r"\frac{a}{b}=x_1", r"a=b \\ c=d"] {
        let [(mut plain, _), (mut tracked, _)] = both_ways(&start, &stand("p1", latex, json!({})));
        let read = lines(&mut plain)[1].clone();
        assert_eq!(read.replace(['{', '}'], ""), format!("[{latex} | (1)]").replace(['{', '}'], ""), "{latex}");
        assert_eq!(lines(&mut tracked)[1], read);
        assert_eq!((number(&plain), number(&tracked)), (was.clone(), was.clone()), "le numéro, son champ et son signet restent tels quels : {latex}");
    }
    // Rien à y changer : rien n'est retouché.
    let mut d = start.clone();
    play(&mut d, stand("p1", "a=b", json!({})), true, "Thierry");
    assert_eq!(d.document_xml(), start.document_xml());
}

#[test]
fn ce_que_word_ecrit_se_lit() {
    let of = |p: String| {
        let mut d = doc(&[p]);
        let line = lines(&mut d).remove(0);
        let l = d.model().unwrap().paragraphs[0].legend.as_ref().map(|l| (l.number.clone(), l.auto));
        (line, l)
    };
    let known = |n: &str, auto: bool| Some((n.to_string(), auto));
    let read = |line: &str, l| (line.to_string(), l);
    assert_eq!(of(native("a", "4")), read("[a | (4)]", known("4", true)));
    // Le « # » collé au dernier signe, et un numéro tapé.
    assert_eq!(of(array(&[sign("a=") + &sign("mc#") + &between("(", ")", &sign("3"))])), read("[a=mc | (3)]", known("3", false)));
    assert_eq!(of(array(&[sign("a#[2.3]")])), read("[a | [2.3]]", known("2.3", false)));
    assert_eq!(of(array(&[sign("a#") + &between("[", "]", &(held(r"STYLEREF 1 \s", "2") + &sign(".") + &held(r"SEQ Equation \* ARABIC \s 1", "3")))])), read("[a | [2.3]]", known("2.3", true)));
    assert_eq!(of(array(&[sign("a#1")])), read("[a | 1]", known("1", false)));
    assert_eq!(of(array(&[sign("a#(A.1a)")])), read("[a | (A.1a)]", known("A.1a", false)));
    // Un code écrit comme dans le texte.
    let odd = held(SEQ, "5").replace(r#"<m:t xml:space="preserve"> SEQ Equation \* ARABIC </m:t>"#, r#"<w:instrText xml:space="preserve"> SEQ Equation \* ARABIC </w:instrText>"#);
    assert_eq!(of(array(&[sign("a#") + &between("(", ")", &odd)])), read("[a | (5)]", known("5", true)));
    // Ce qui n'est pas un numéro n'en devient pas un.
    assert_eq!(of(array(&[sign("a#") + &between("(", ")", &sign("fin"))])), read("[a | (fin)]", None));
    // Plusieurs lignes, un numéro chacune : elles se lisent, et ne se corrigent pas.
    let two = doc(&[array(&[sign("a#(1)"), sign("b#(2)")])]);
    let latex = lines(&mut two.clone()).remove(0);
    assert_eq!(latex, r"[\begin{align}a\tag{1} \\ b\tag{2}\end{align}]");
    assert!(refused(&two, stand("p0", "a", json!({})), false, "Thierry").contains("un numéro à chaque ligne"));
}

#[test]
fn elle_s_ecrit_comme_ses_voisines() {
    let of = |body: &[String], paragraph: &str| {
        let [(mut d, _), _] = both_ways(&doc(body), &pose(paragraph, usize::MAX >> 32, "x"));
        let line = lines(&mut d).into_iter().find(|l| l.starts_with("[x")).unwrap();
        (line, counted(&mut d))
    };
    // Entre crochets.
    let square = array(&[sign("a#") + &between("[", "]", &held(SEQ, "1"))]);
    assert_eq!(of(&[text("Un."), square, text("Fin.")], "p2").0, "[x | [2]]");
    // Tapés dans la même suite : ils deviennent automatiques du même geste.
    let (line, fields) = of(&[text("Un."), array(&[sign("a#(1)")]), array(&[sign("b#(2)")]), text("Fin.")], "p0");
    assert_eq!((line.as_str(), fields), ("[x | (1)]", vec![(SEQ.into(), "1".into()), (SEQ.into(), "2".into()), (SEQ.into(), "3".into())]));
    // Au bout de la ligne, après une tabulation : le sien se pose quand même contre la marge.
    let tab = para(&[run("\t"), format!("<m:oMath {M}>{}</m:oMath>", sign("a")), run("\t("), field(r"SEQ Eq \* ARABIC", "1"), run(")")].concat());
    let (line, fields) = of(&[tab, text("Fin.")], "p1");
    assert_eq!((line.as_str(), fields), ("[x | (2)]", vec![(r"SEQ Eq \* ARABIC".into(), "1".into()), (r"SEQ Eq \* ARABIC".into(), "2".into())]));
}

#[test]
fn par_chapitre() {
    let (part, count) = (r"STYLEREF 1 \s", r"SEQ Equation \* ARABIC \s 1");
    let by = |body: &str, at: &str, n: &str| array(&[sign(&format!("{body}#")) + &between("(", ")", &(held(part, at) + &sign(".") + &held(count, n)))]);
    let start = with_body_and(&[text("Voir ."), chapter("Un", 0), by("a", "1", "1"), chapter("Deux", 0), by("b", "2", "1"), text("Fin.")], &[("word/numbering.xml", &outline())]);
    let [(mut d, _), _] = both_ways(&start, &pose("p5", 4, "x"));
    assert_eq!(lines(&mut d)[4..], ["[b | (2.1)]", "Fin.", "[x | (2.2)]"]);
    assert_eq!(counted(&mut d)[4..], [(part.into(), "2".into()), (count.into(), "2".into())]);
    // Un renvoi répète le numéro entier, et suit le chapitre.
    let [(mut d, _), _] = both_ways(&start, &cite("p4", "full"));
    assert_eq!(texts(&mut d)[0], "Voir Équation\u{a0}(2.1).");
    let [(mut d, _), _] = both_ways(&d, &json!({"op": "delete_range", "paragraph": "p3", "start": 0, "to": "p4", "end": 0}));
    assert_eq!((texts(&mut d)[0].as_str(), lines(&mut d)[3].as_str()), ("Voir Équation\u{a0}(1.2).", "[b | (1.2)]"));
}

/// « Voir . », deux équations numérotées, puis « Fin. ».
fn article() -> Docx {
    doc(&[text("Voir ."), native("a", "1"), text("Entre."), native("b", "2"), text("Fin.")])
}

fn cite(to: &str, form: &str) -> Value {
    json!({"op": "insert_ref", "paragraph": "p0", "at": 5, "to": to, "form": form})
}

#[test]
fn elle_se_cite_et_le_renvoi_suit() {
    let start = article();
    for (form, said) in [("full", "Voir Équation\u{a0}(2)."), ("short", "Voir Éq.\u{a0}(2)."), ("number", "Voir (2).")] {
        let [(mut d, _), _] = both_ways(&start, &cite("p3", form));
        assert_eq!(texts(&mut d)[0], said);
        // Le signet tient les chiffres seuls, champ compris, dans la parenthèse.
        let xml = d.document_xml();
        let from = xml.find("<w:bookmarkStart ").unwrap();
        assert!(xml[..from].ends_with("<m:e>") && xml[from..].contains("<w:bookmarkEnd") && xml[from..].split("<w:bookmarkEnd").nth(1).unwrap().split_once("/>").unwrap().1.starts_with("</m:e></m:d>"), "{xml}");
        // Un second renvoi prend le même signet.
        play(&mut d, json!({"op": "insert_ref", "paragraph": "p4", "at": 3, "to": "p3", "form": "number"}), false, "Thierry");
        assert_eq!((texts(&mut d)[4].as_str(), d.document_xml().matches("w:name=\"_Ref").count()), ("Fin(2).", 1));
        // Tout suit quand une équation s'ajoute devant, puis s'en va.
        play(&mut d, pose("p0", 0, "x"), true, "Thierry");
        assert_eq!((texts(&mut d)[1].clone(), texts(&mut d)[5].as_str()), (said.replace('2', "3"), "Fin(3)."));
        play(&mut d, json!({"op": "reject_all"}), true, "Thierry");
        assert_eq!((texts(&mut d)[0].as_str(), texts(&mut d)[4].as_str()), (said, "Fin(2)."));
        // Corriger la formule ne touche pas au signet.
        play(&mut d, stand("p3", "b+c", json!({})), true, "Thierry");
        play(&mut d, pose("p0", 0, "x"), false, "Thierry");
        assert_eq!((texts(&mut d)[1].clone(), lines(&mut d)[4].as_str()), (said.replace('2', "3"), "[b+c | (3)]"));
        assert_eq!(problems(&mut d).unwrap(), problems(&mut start.clone()).unwrap());
    }
}

#[test]
fn un_signet_autour_de_la_parenthese_ne_sert_pas() {
    // Word y répéterait « (1) » en équation : le renvoi en pose un plus serré.
    let start = doc(&[text("Voir ."), array(&[sign("a#") + &marked(7, &between("(", ")", &held(SEQ, "1")))])]);
    let [(d, _), _] = both_ways(&start, &cite("p1", "number"));
    assert_eq!(d.document_xml().matches("<w:bookmarkStart ").count(), 2);
    let tight = doc(&[text("Voir ."), array(&[sign("a#") + &between("(", ")", &marked(7, &held(SEQ, "1")))])]);
    let [(d, _), _] = both_ways(&tight, &cite("p1", "number"));
    assert_eq!(d.document_xml().matches("<w:bookmarkStart ").count(), 1);
}

#[test]
fn citee_elle_se_deplace_avec_son_signet() {
    let mut start = article();
    play(&mut start, cite("p1", "full"), false, "Thierry");
    let op = json!({"op": "move_math", "paragraph": "p1", "index": 0, "to": "p4", "at": 4});
    let mut d = start.clone();
    play(&mut d, op.clone(), false, "Thierry");
    assert_eq!(texts(&mut d), ["Voir Équation\u{a0}(2).", "", "Entre.", "b (1)", "Fin.", "a (2)"]);
    assert!(refused(&start, op, true, "Thierry").contains("hors suivi"));
    // Avec le tableau qui la porte, le signet suit la nouvelle place.
    let cell = native("a", "1");
    let grid = format!(r#"<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>{cell}</w:tc></w:tr></w:tbl>"#);
    let mut start = doc(&[text("Voir ."), grid, text("Entre."), native("b", "2"), text("Fin.")]);
    play(&mut start, cite("p1", "full"), false, "Thierry");
    let [(mut d, _), (mut t, _)] = both_ways(&start, &json!({"op": "move_table", "paragraph": "p1", "to": "p4", "after": false}));
    assert_eq!(texts(&mut d), ["Voir Équation\u{a0}(2).", "Entre.", "b (1)", "a (2)", "Fin."]);
    assert_eq!(texts(&mut t)[0], "Voir Équation\u{a0}(2).");
}

#[test]
fn effacee_en_suivi_elle_ne_compte_plus() {
    let mut start = article();
    play(&mut start, cite("p3", "full"), false, "Thierry");
    let gone = json!({"op": "delete_range", "paragraph": "p1", "start": 0, "to": "p2", "end": 0});
    let [(mut plain, _), (mut d, _)] = both_ways(&start, &gone);
    assert_eq!((texts(&mut plain)[0].as_str(), texts(&mut d)[0].as_str()), ("Voir Équation\u{a0}(1).", "Voir Équation\u{a0}(1)."));
    assert_eq!(lines(&mut d).iter().filter(|l| l.contains('|')).collect::<Vec<_>>(), ["[b | (1)]"]);
    play(&mut d, json!({"op": "reject_all"}), true, "Marie Roy");
    assert_eq!((texts(&mut d)[0].as_str(), lines(&mut d)[1].as_str(), lines(&mut d)[3].as_str()), ("Voir Équation\u{a0}(2).", "[a | (1)]", "[b | (2)]"));
}

#[test]
fn les_numeros_tapes_deviennent_automatiques() {
    let typed = |body: &str, n: &str| array(&[sign(&format!("{body}#({n})"))]);
    let start = doc(&[text("Un."), typed("a", "1"), text("L’équation 2 et l’éq. (1)."), typed("b", "2"), text("Fin (2).")]);
    let [(mut d, r), _] = both_ways(&start, &pose("p0", 0, "x"));
    assert_eq!(r["numbered"], json!({"captions": 2, "mentions": 2}), "{r}");
    // Un « (2) » que rien ne dit d'une équation reste tapé.
    assert_eq!(lines(&mut d), ["[x | (1)]", "Un.", "[a | (2)]", "L’équation 3 et l’éq. (2).", "[b | (3)]", "Fin (2)."]);
    // Une seule qui perd son numéro : les suivantes reculent.
    let mut d = start.clone();
    let r = play(&mut d, stand("p1", "a", json!({"numbered": false})), true, "Thierry");
    assert_eq!(r["numbered"], json!({"captions": 2, "mentions": 2}), "{r}");
    assert_eq!(lines(&mut d)[1..], ["[a]", "L’équation 1 et l’éq. (1).", "[b | (1)]", "Fin (2)."]);
}

#[test]
fn un_seul_numero_par_equation() {
    let math = format!("<m:oMath {M}>{}</m:oMath>", sign("a"));
    let line = doc(&[para(&[run("\t"), math.clone(), run("\t(1)")].concat())]);
    assert!(refused(&line, stand("p0", "a", json!({"numbered": true})), false, "Thierry").contains("déjà son numéro"));
    let row = |cells: &[String]| {
        let cells: String = cells.iter().map(|p| format!(r#"<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>{p}</w:tc>"#)).collect();
        format!("<w:tr>{cells}</w:tr>")
    };
    let grid = |rows: &[String]| format!(r#"<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>{}</w:tbl>"#, rows.concat());
    let laid = |a: &str, n: &str| row(&[text(""), framed(&sign(a)), text(n)]);
    // Un tableau sans bordures, l'équation au milieu, son numéro à droite.
    let start = doc(&[text("Selon l’équation 2."), grid(&[laid("a", "(1)"), laid("b", "(2)")]), text("Fin.")]);
    let mut d = start.clone();
    let legends: Vec<_> = d.model().unwrap().paragraphs.iter().filter_map(|p| p.legend.as_ref().map(|l| (p.id.clone(), l.number.clone()))).collect();
    assert_eq!(legends, [("p3".to_string(), "1".to_string()), ("p6".to_string(), "2".to_string())]);
    assert!(refused(&start, stand("p2", "a", json!({"numbered": true})), false, "Thierry").contains("déjà son numéro"));
    let [(mut d, _), _] = both_ways(&start, &json!({"op": "delete_row", "paragraph": "p1"}));
    assert_eq!((texts(&mut d)[0].as_str(), texts(&mut d)[3].as_str()), ("Selon l’équation 1.", "(1)"));
    let [(mut d, _), _] = both_ways(&start, &json!({"op": "insert_ref", "paragraph": "p7", "at": 3, "to": "p6", "form": "full"}));
    assert_eq!(texts(&mut d)[7], "FinÉquation\u{a0}(2).");
    // Une cellule de chiffres ordinaire n'est pas un numéro.
    let other = doc(&[grid(&[row(&[text("(1)"), text("(2)"), text("(3)")]), row(&[framed(&sign("a")), text("(4)"), text("(5)")])])]);
    assert!(other.clone().model().unwrap().paragraphs.iter().all(|p| p.legend.is_none()));
}

#[test]
fn ce_qui_est_refuse() {
    let (call, notes) = note("Une note.");
    let start = with_body_and(&[para(&(run("Un.") + &call))], &[("word/footnotes.xml", &notes)]);
    assert!(refused(&start, pose("n1.p0", 0, "x"), false, "Thierry").contains("corps du texte"));
    // Son numéro ajouté en suivi par quelqu'un d'autre se décide d'abord.
    let mut theirs = doc(&[text("Un."), text("Deux.")]);
    play(&mut theirs, pose("p0", 3, "x"), true, "Marie Roy");
    let e = refused(&theirs, stand("p1", "y", json!({})), true, "Thierry");
    assert!(e.contains("Marie Roy") || e.contains("suivi"), "{e}");
    // La sienne se corrige, et reste un seul ajout.
    play(&mut theirs, stand("p1", "y", json!({})), true, "Marie Roy");
    assert_eq!(lines(&mut theirs), ["Un.", "[y | (1)]", "Deux."]);
    one_gesture(&theirs, "équation");
}

/// Une équation de plus en tête : le panneau reçoit celles qui la suivent, et
/// pas les pages entre elles ; tout s'annule d'un coup.
#[test]
fn le_panneau_ne_recoit_que_les_numeros_qui_changent() {
    atelier_docx::history::set_root(std::env::temp_dir().join(format!("atelier-docx-equations-{}", std::process::id())));
    let long = "La neige ancienne fond avant la neige fraîche, et la glace qui paraît dessous fond plus vite encore. ".repeat(12);
    let mut start = doc(&[vec![text("Un.")], (1..=40).flat_map(|n| [native("a", &n.to_string()), text(&long)]).collect::<Vec<_>>()].concat());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("these.docx");
    std::fs::write(&path, start.to_bytes().unwrap()).unwrap();
    let mut s = Session::open(&path).unwrap();
    let whole = |s: &Session| {
        let mut v = serde_json::to_value(s.model()).unwrap();
        v["revision"] = json!(s.revision());
        v
    };
    let first = whole(&s);
    let mut shown = first.clone();
    let size = |v: &Value| serde_json::to_vec(v).unwrap().len();
    for g in [pose("p0", 3, "x"), stand("p2", "b", json!({})), stand("p1", "x", json!({"numbered": false}))] {
        let rev = s.revision().to_string();
        let a = s.apply(Some(&rev), &g, true, &sig("Thierry")).unwrap_or_else(|e| panic!("{g} : {e}"));
        shown = apply_delta(&shown, &a.delta).unwrap_or_else(|| panic!("{g} : delta inapplicable"));
        assert_eq!(shown, whole(&s), "{g} : delta ≠ modèle complet");
        assert!(size(&a.delta) * 3 < size(&shown), "{g} : {} octets renvoyés sur {}", size(&a.delta), size(&shown));
    }
    for _ in 0..3 {
        let rev = s.revision().to_string();
        s.undo(&rev, false).unwrap();
    }
    assert_eq!(whole(&s)["paragraphs"], first["paragraphs"]);
}
