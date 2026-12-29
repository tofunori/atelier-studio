//! « Je veux un style typique pour toutes les légendes comme dans wordcraft »
//! (Thierry, 2026-12-29) : « Figure 2.1 : texte », petit italique, pour toute
//! légende neuve, et d'un clic pour toutes les autres. Le gabarit du document
//! reste offert.

mod common;
use atelier_docx::Docx;
use atelier_docx::check::problems;
use common::legende::*;
use common::pose::*;
use common::*;
use serde_json::{Value, json};

fn with(ppr: &str, inner: &str) -> String {
    format!("<w:p><w:pPr>{ppr}</w:pPr>{inner}</w:p>")
}

fn letters(rpr: &str, t: &str) -> String {
    format!(r#"<w:r><w:rPr>{rpr}</w:rPr><w:t xml:space="preserve">{t}</w:t></w:r>"#)
}

/// La légende d'un gabarit de thèse : son mot en gras, une tabulation, un retrait
/// suspendu, un signet autour du numéro.
fn house(n: u32, said: &str) -> String {
    let b = "<w:b/>";
    let number = field(r"SEQ Figure \* ARABIC", &n.to_string()).replace("<w:r>", "<w:r><w:rPr><w:b/></w:rPr>");
    let ppr = r#"<w:pStyle w:val="Lgende"/><w:keepNext/><w:tabs><w:tab w:val="left" w:pos="1418"/></w:tabs><w:ind w:left="1418" w:hanging="1418"/><w:jc w:val="both"/>"#;
    with(ppr, &(marked(n, &(letters(b, "Figure ") + &number)) + "<w:r><w:tab/></w:r>" + said))
}

fn style(d: &mut Docx, ask: Value, tracked: bool) -> Value {
    let mut op = json!({"op": "caption_style"});
    op.as_object_mut().unwrap().extend(ask.as_object().unwrap().clone());
    let before = problems(d).unwrap();
    let r = play(d, op, tracked, "Thierry");
    assert_eq!(problems(d).unwrap(), before);
    r
}

/// Ce qu'on voit de chaque légende : son texte, son allure de bloc, puis chaque
/// passage avec son gras, son italique et sa taille.
fn seen(d: &mut Docx) -> Vec<(String, Value, Vec<String>)> {
    let m = d.model().unwrap();
    let one = |p: &atelier_docx::model::Para| {
        let l = &p.look;
        let runs = p.segments.iter().filter(|s| !s.text.trim().is_empty()).map(|s| {
            let on = |own: Option<bool>, given: Option<bool>, c: &str| if own.or(given) == Some(true) { c.to_string() } else { String::new() };
            format!("{}{}{}", on(s.b, l.b, "G"), on(s.i, l.i, "I"), s.size.or(l.size).unwrap_or(0.0))
        });
        let mut runs: Vec<String> = runs.collect();
        runs.dedup();
        let or = |v: Option<f32>| v.unwrap_or(0.0);
        (p.text.clone(), json!([l.align.as_deref().unwrap_or("left"), or(l.left), or(l.first), or(l.before), or(l.after), l.line]), runs)
    };
    m.paragraphs.iter().filter(|p| p.legend.is_some()).map(one).collect()
}

fn word(t: &str) -> (String, Value, Vec<String>) {
    (t.to_string(), json!(["left", 0.0, 0.0, 0.0, 10.0, 1.0]), vec!["I9".to_string()])
}

fn captions(d: &mut Docx) -> Value {
    json!(d.model().unwrap().captions)
}

fn refs(d: &mut Docx) -> String {
    texts(d)[0].clone()
}

fn start() -> Docx {
    let voir = para(&(run("Voir ") + &cite(1, "Figure 1") + &run(" et ") + &cite(2, "Figure 2") + &run(".")));
    let said = letters(r#"<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/>"#, "Un glacier vu du ") + &letters(r#"<w:b/><w:sz w:val="22"/>"#, "nord") + &letters(r#"<w:vertAlign w:val="superscript"/>"#, "2") + &run(".");
    with_body(&[voir, figure(), house(1, &said), text("Entre."), figure(), caption(2, "2", "Deux glaciers."), text("Fin."), figure(), text("Bout.")])
}

#[test]
fn toutes_les_legendes_prennent_l_allure_de_word() {
    for tracked in [false, true] {
        let mut d = start();
        assert_eq!(captions(&mut d), json!({"count": 2, "look": "word", "after": "colon", "chapters": false, "template": "tab"}));
        let r = style(&mut d, json!({}), tracked);
        assert_eq!(r["captions"], 2);
        let now = seen(&mut d);
        assert_eq!(now[1], word("Figure 2\u{a0}: Deux glaciers."));
        // Un mot en gras garde son gras, un exposant sa place.
        let one = word("Figure 1\u{a0}: Un glacier vu du nord2.");
        assert_eq!((&now[0].0, &now[0].1, &now[0].2), (&one.0, &one.1, &["I9", "GI9", "I9"].map(String::from).to_vec()));
        assert!(d.document_xml().contains(r#"<w:vertAlign w:val="superscript"/>"#));
        // Les renvois tiennent toujours leur numéro, et lui seul.
        assert_eq!(refs(&mut d), "Voir Figure 1 et Figure 2.");
        assert!(changes(&mut d).is_empty(), "un style ne se suit pas");
        assert!(d.model().unwrap().paragraphs[2].look.keep_next, "sa place reste la sienne");
        assert_eq!(captions(&mut d), json!({"count": 2, "look": "word", "after": "colon", "chapters": false, "template": "tab"}));
        // La refaire ne change plus rien.
        let was = d.document_xml().to_string();
        style(&mut d, json!({}), tracked);
        assert_eq!(d.document_xml(), was);
    }
}

#[test]
fn ce_qui_suit_le_numero_se_choisit() {
    let mut d = start();
    for (after, one, two) in [("dot", "Figure 1. Un glacier vu du nord2.", "Figure 2. Deux glaciers."), ("tab", "Figure 1\tUn glacier vu du nord2.", "Figure 2\tDeux glaciers."), ("colon", "Figure 1\u{a0}: Un glacier vu du nord2.", "Figure 2\u{a0}: Deux glaciers.")] {
        style(&mut d, json!({"after": after}), true);
        assert_eq!(seen(&mut d).into_iter().map(|c| c.0).collect::<Vec<_>>(), [one, two]);
        assert_eq!(captions(&mut d)["after"], after);
        // La suivante fait comme elles.
        let mut next = d.clone();
        let r = play(&mut next, json!({"op": "insert_caption", "paragraph": "p7", "text": "Trois."}), true, "Thierry");
        assert!(r.get("others").is_none(), "{r}");
        assert_eq!(seen(&mut next)[2].0, two.replace("2", "3").replace("Deux glaciers", "Trois"));
    }
}

/// Deux chapitres numérotés, une figure dans le premier et deux dans le second.
fn chapters(title: impl Fn(u32, &str) -> String, extra: &[(&str, &str)]) -> Docx {
    let voir = para(&(run("Voir ") + &cite(3, "Figure 3") + &run(".")));
    let body = [voir, title(1, "Un"), figure(), caption(1, "1", "A."), title(2, "Deux"), figure(), caption(2, "2", "B."), figure(), caption(3, "3", "C."), figure(), text("Fin.")];
    with_body_and(&body, extra)
}

#[test]
fn par_chapitre_puis_a_la_suite() {
    let list = outline();
    let mut d = chapters(|_, t| chapter(t, 0), &[("word/numbering.xml", &list)]);
    assert_eq!(captions(&mut d)["chapters"], true);
    let texts = |d: &mut Docx| seen(d).into_iter().map(|c| c.0).collect::<Vec<_>>();
    for sep in [".", "-", "–"] {
        style(&mut d, json!({"chapter": sep}), false);
        assert_eq!(texts(&mut d), [format!("Figure 1{sep}1\u{a0}: A."), format!("Figure 2{sep}1\u{a0}: B."), format!("Figure 2{sep}2\u{a0}: C.")]);
        assert_eq!(refs(&mut d), format!("Voir Figure 2{sep}2."), "le renvoi prend le chapitre aussi");
        let codes: Vec<String> = shown(&mut d).1.into_iter().map(|f| f.0).collect();
        assert_eq!(codes[1..3], [r"STYLEREF 1 \s", r"SEQ Figure \* ARABIC \s 1"], "Word les tient");
        assert_eq!(captions(&mut d)["chapter"], *sep);
    }
    // Une neuve se compte avec elles, dans le chapitre où elle est.
    let mut next = d.clone();
    play(&mut next, json!({"op": "insert_caption", "paragraph": "p9", "text": "D."}), false, "Thierry");
    assert_eq!(texts(&mut next).pop().unwrap(), "Figure 2–3\u{a0}: D.");
    style(&mut d, json!({}), false);
    assert_eq!(texts(&mut d), ["Figure 1\u{a0}: A.", "Figure 2\u{a0}: B.", "Figure 3\u{a0}: C."]);
    assert_eq!((refs(&mut d), captions(&mut d)["chapter"].clone()), ("Voir Figure 3.".to_string(), Value::Null));
    assert!(!d.document_xml().contains("STYLEREF"));
}

#[test]
fn le_numero_d_un_chapitre_tape_s_ecrit() {
    let mut d = chapters(|n, t| title(&format!("Chapitre {n} : {t}")), &[]);
    assert_eq!(captions(&mut d)["chapters"], true);
    style(&mut d, json!({"chapter": "."}), false);
    let now: Vec<String> = seen(&mut d).into_iter().map(|c| c.0).collect();
    assert_eq!(now, ["Figure 1.1\u{a0}: A.", "Figure 2.1\u{a0}: B.", "Figure 2.2\u{a0}: C."]);
    assert_eq!(refs(&mut d), "Voir Figure 2.2.");
    assert!(!d.document_xml().contains("STYLEREF"), "Word n'a pas de numéro à y lire");
    // Un troisième chapitre : la légende neuve prend son numéro, pas celui de l'exemple.
    let at = d.model().unwrap().paragraphs.len() - 2;
    play(&mut d, json!({"op": "insert_paragraph", "after": format!("p{}", at - 1), "text": "Chapitre 3 : Trois"}), false, "Thierry");
    play(&mut d, json!({"op": "format_paragraph", "paragraph": format!("p{at}"), "props": {"style": "Titre1"}}), false, "Thierry");
    play(&mut d, json!({"op": "insert_caption", "paragraph": format!("p{}", at + 1), "text": "D."}), false, "Thierry");
    assert_eq!(seen(&mut d).pop().unwrap().0, "Figure 3.1\u{a0}: D.");
}

#[test]
fn le_gabarit_du_document_revient() {
    let mut d = with_body(&[text("Voir."), figure(), house(1, &run("Un.")), figure(), house(2, &run("Deux.")), figure(), caption(3, "3", "Trois."), text("Fin.")]);
    let was = seen(&mut d);
    style(&mut d, json!({}), false);
    assert_eq!(seen(&mut d)[0], word("Figure 1\u{a0}: Un."));
    style(&mut d, json!({"look": "template", "after": "tab"}), false);
    let now = seen(&mut d);
    assert_eq!(now[..2], was[..2]);
    // Celle qui s'en écartait le prend aussi.
    assert_eq!((now[2].0.as_str(), &now[2].1, &now[2].2), ("Figure 3\tTrois.", &was[0].1, &was[0].2));
    assert_eq!(captions(&mut d)["look"], "template");
    // Une neuve le prend, et ne le contredit pas.
    let mut next = d.clone();
    play(&mut next, json!({"op": "delete_range", "paragraph": "p2", "start": 0, "to": "p3", "end": 0}), false, "Thierry");
    style(&mut d, json!({}), false);
    assert_eq!(seen(&mut d)[0], word("Figure 1\u{a0}: Un."));
}

#[test]
fn une_neuve_a_deja_le_style_et_dit_combien_ont_une_autre_allure() {
    let neuve = with("<w:keepNext/>", &image());
    let body = [figure(), house(1, &run("Un.")), text("Entre."), neuve, text("Fin.")];
    for (mut d, r) in both_ways(&with_body(&body), &json!({"op": "insert_caption", "paragraph": "p3", "text": "Deux."})) {
        assert_eq!(seen(&mut d)[1], word("Figure 2\u{a0}: Deux."));
        assert_eq!(r["others"], 1);
        style(&mut d, json!({}), true);
        assert_eq!(seen(&mut d), [word("Figure 1\u{a0}: Un."), word("Figure 2\u{a0}: Deux.")]);
        assert!(!d.document_xml().contains(r#"<w:sz w:val="18"/>"#), "le style le dit, elles n'ont plus à le dire");
        // Et la prochaine n'a plus rien à signaler.
        let k = d.model().unwrap().paragraphs.len();
        play(&mut d, json!({"op": "insert_paragraph", "after": format!("p{}", k - 1), "text": "Encore."}), false, "Thierry");
        let r = play(&mut d, json!({"op": "insert_table", "paragraph": format!("p{k}"), "at": 7, "rows": 1, "cols": 1}), false, "Thierry");
        let cell = d.model().unwrap().paragraphs.iter().rfind(|p| p.cell.is_some()).unwrap().id.clone();
        let r = (r, play(&mut d, json!({"op": "insert_caption", "paragraph": cell, "text": "Trois."}), false, "Thierry")).1;
        assert!(r.get("others").is_none(), "{r}");
        assert_eq!(seen(&mut d).pop().unwrap(), word("Tableau 1\u{a0}: Trois."));
    }
}

#[test]
fn la_premiere_du_document_met_son_style_a_l_allure_de_word() {
    let mut d = with_body(&[text("Avant."), figure(), text("Fin.")]);
    let r = play(&mut d, json!({"op": "insert_caption", "paragraph": "p1", "text": "Un."}), true, "Thierry");
    assert!(r.get("others").is_none());
    assert_eq!(seen(&mut d), [word("Figure 1\u{a0}: Un.")]);
    assert_eq!(captions(&mut d)["template"], "colon", "l'allure qu'avait son style reste offerte");
    // « Police et taille… » : le style se retouche, et les neuves le suivent.
    play(&mut d, json!({"op": "style_set", "style": "Lgende", "run": {"size": 11.0}}), false, "Thierry");
    let r = play(&mut d, json!({"op": "caption_style", "after": "dot"}), false, "Thierry");
    assert_eq!((r["captions"].clone(), seen(&mut d)[0].0.as_str(), seen(&mut d)[0].2.clone()), (json!(1), "Figure 1. Un.", vec!["I11".to_string()]));
}

#[test]
fn les_entrees_cachees_suivent_l_en_tete() {
    let code = |t: &str| format!(r#"<w:r><w:instrText xml:space="preserve">{t}</w:instrText></w:r>"#);
    let mark = |kind: &str| format!(r#"<w:r><w:fldChar w:fldCharType="{kind}"/></w:r>"#);
    let number = [mark("begin"), code(r" SEQ Figure \c "), mark("separate"), code("1"), mark("end")].concat();
    let hidden = [mark("begin"), code(r#" TC "Figure "#), number, "<w:r><w:tab/></w:r>".into(), code(r#"Un" \f F \l 5 "#), mark("end")].concat();
    let one = house(1, &(run("Un.") + &hidden));
    let mut d = with_body_and(&[chapter("Un", 0), figure(), one, text("Fin.")], &[("word/numbering.xml", &outline())]);
    style(&mut d, json!({"chapter": "."}), false);
    let codes: Vec<(String, String)> = shown(&mut d).1;
    assert!(codes.iter().any(|(c, _)| c.starts_with("TC \"Figure") && c.contains(r"\f F \l 5")), "{codes:?}");
    assert_eq!(codes.iter().filter(|(c, _)| c.starts_with("STYLEREF")).count(), 2, "{codes:?}");
    assert_eq!(seen(&mut d)[0], word("Figure 1.1\u{a0}: Un."));
}

#[test]
fn ce_qui_ne_se_peut_pas_se_dit() {
    let bare = with_body(&[text("Avant."), text("Fin.")]);
    assert_eq!(refused(&bare, json!({"op": "caption_style"}), false, "Thierry"), "ce document n'a pas de légende");
    assert_eq!(refused(&start(), json!({"op": "caption_style", "chapter": "/"}), false, "Thierry"), "ce qui sépare le numéro du chapitre est un point, un deux-points ou un tiret");
    let mut d = with_body(&[text("Avant."), figure(), text("Fin.")]);
    assert!(captions(&mut d).is_null());
    let styles = format!(r#"<w:styles {NS}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>"#);
    d = with_body_and(&[text("Avant."), figure(), text("Fin.")], &[("word/styles.xml", &styles)]);
    play(&mut d, json!({"op": "insert_caption", "paragraph": "p1", "text": "Un."}), false, "Thierry");
    assert_eq!(refused(&d, json!({"op": "caption_style", "look": "template"}), false, "Thierry"), "les légendes de ce document ont déjà l'allure de Word : il n'a pas d'autre gabarit");
}
