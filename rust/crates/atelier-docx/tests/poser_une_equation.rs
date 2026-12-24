//! Poser une équation dans le texte (Thierry, 2026-12-23 : « ajouter des
//! équations dans Word ») : écrite en LaTeX, dans la ligne ou centrée sur la
//! sienne, puis corrigée, déplacée, décidée d'un geste. Et celles que Word 365
//! a lui-même notées en suivi, signe par signe.

mod common;
use atelier_docx::Docx;
use atelier_docx::check::problems;
use atelier_docx::model::{Change, Segment};
use atelier_docx::triage::triage;
use common::pose::*;
use common::*;
use serde_json::{Value, json};

/// Chaque paragraphe tel qu'il se lit : `{…}` pour une équation dans la ligne,
/// `[…]` pour une équation centrée.
fn lines(d: &mut Docx) -> Vec<String> {
    read(d, false)
}

/// Les mêmes avant (`true`) ou après les suivis.
fn read(d: &mut Docx, before: bool) -> Vec<String> {
    let show = |s: &Segment| match &s.latex {
        Some(l) if s.display => format!("[{l}]"),
        Some(l) => format!("{{{l}}}"),
        None => s.text.clone(),
    };
    let gone = |s: &&Segment| if before { matches!(s.rev, Some("ins" | "moveTo")) } else { matches!(s.rev, Some("del" | "moveFrom")) };
    d.model().unwrap().paragraphs.iter().map(|p| p.segments.iter().filter(|s| !gone(s)).map(show).collect()).collect()
}

/// Pose `\frac{a}{b}` là où le dit `spot`, sans suivi puis en suivi, et rend les
/// lignes de la page.
fn posed(body: &[String], mut spot: Value) -> Vec<String> {
    spot["op"] = "insert_math".into();
    spot["latex"] = r"\frac{a}{b}".into();
    let [(mut plain, r), (d, _)] = both_ways(&doc(body), &spot);
    let m = plain.model().unwrap();
    let home = m.paragraphs.iter().find(|p| r["paragraph"] == json!(p.id)).unwrap();
    let eq = home.segments.iter().filter(|s| s.latex.is_some()).nth(r["index"].as_u64().unwrap() as usize);
    assert_eq!(eq.unwrap().latex.as_deref(), Some(r"\frac{a}{b}"), "l'équation est là où la réponse le dit");
    one_gesture(&d, "équation");
    lines(&mut plain)
}

#[test]
fn dans_la_ligne_ou_centree_ou_que_soit_le_curseur() {
    let body = [text("Un deux."), text(""), table(&["Zone", ""], 3000), text("Fin.")];
    let line = |to: &str, at: usize| posed(&body, json!({"paragraph": to, "at": at}));
    let own = |to: &str, at: usize| posed(&body, json!({"paragraph": to, "at": at, "display": true}));
    const F: &str = r"\frac{a}{b}";
    assert_eq!(line("p0", 0), [&format!("{{{F}}}Un deux."), "", "Zone", "", "Fin."]);
    assert_eq!(line("p0", 3), [&format!("Un {{{F}}}deux."), "", "Zone", "", "Fin."]);
    assert_eq!(line("p0", 8), [&format!("Un deux.{{{F}}}"), "", "Zone", "", "Fin."]);
    assert_eq!(line("p1", 0), ["Un deux.", &format!("{{{F}}}"), "Zone", "", "Fin."]);
    assert_eq!(line("p3", 0), ["Un deux.", "", "Zone", &format!("{{{F}}}"), "Fin."]);
    assert_eq!(own("p0", 0), [&format!("[{F}]"), "Un deux.", "", "Zone", "", "Fin."]);
    assert_eq!(own("p0", 3), ["Un ", &format!("[{F}]"), "deux.", "", "Zone", "", "Fin."]);
    assert_eq!(own("p0", 8), ["Un deux.", &format!("[{F}]"), "", "Zone", "", "Fin."]);
    assert_eq!(own("p1", 0), ["Un deux.", &format!("[{F}]"), "Zone", "", "Fin."], "une ligne vide la reçoit");
    assert_eq!(own("p2", 4), ["Un deux.", "", "Zone", &format!("[{F}]"), "", "Fin."]);
    assert_eq!(own("id:0000A003", 4), ["Un deux.", "", "Zone", "", "Fin.", &format!("[{F}]")], "au bout du document");
}

#[test]
fn a_la_place_de_la_selection() {
    let body = [text("Un a/b trois."), text("Quatre."), text("Cinq.")];
    let over = |from: &str, at: usize, to: &str, end: usize, display: bool| posed(&body, json!({"paragraph": from, "at": at, "display": display, "over": {"to": to, "end": end}}));
    assert_eq!(over("p0", 3, "p0", 6, false), [r"Un {\frac{a}{b}} trois.", "Quatre.", "Cinq."]);
    assert_eq!(over("p1", 0, "p1", 7, true), ["Un a/b trois.", r"[\frac{a}{b}]", "Cinq."]);
    assert_eq!(over("p0", 3, "p2", 0, false), [r"Un {\frac{a}{b}}Cinq."]);
}

#[test]
fn plusieurs_lignes_restent_centrees_ensemble() {
    let start = doc(&[text("Un.")]);
    let op = |latex: &str| json!({"op": "insert_math", "paragraph": "p0", "at": 3, "latex": latex, "display": true});
    let [(mut d, _), _] = both_ways(&start, &op(r"x=1 \\ y=\frac{1}{2} \\"));
    // Comme Word : une équation par ligne dans le même cadre, un saut entre deux.
    let xml = d.document_xml().to_string();
    assert_eq!((xml.matches("<m:oMathPara ").count(), xml.matches("<m:oMath ").count() + xml.matches("<m:oMath>").count(), xml.matches("<w:br/>").count()), (1, 2, 1), "{xml}");
    assert_eq!(lines(&mut d), ["Un.", r"[x=1 \\ y=\frac{1}{2}]"]);
    // Corriger la seconde ne touche pas à la première.
    let [_, (mut d, _)] = both_ways(&d, &json!({"op": "replace_math", "paragraph": "p1", "index": 0, "latex": r"x=1\\ y=\frac{1}{3}"}));
    let c = changes(&mut d);
    assert_eq!(c.iter().map(|c| c.kind.as_str()).collect::<Vec<_>>(), ["del", "ins"]);
    one_gesture(&d, "équation modifiée");
    let (first, rest) = d.document_xml().split_once("<w:br/>").unwrap();
    assert!(!first[first.find("<m:oMathPara").unwrap()..].contains("w:author") && rest.contains("w:author"));
    assert_eq!(problems(&mut d).unwrap(), problems(&mut start.clone()).unwrap());
    // Une ligne de moins : les deux versions se suivent, chacune entière.
    let [(mut plain, _), _] = both_ways(&doc_with(r"x=1\\ y=2"), &json!({"op": "replace_math", "paragraph": "p1", "index": 0, "latex": "x=1"}));
    assert_eq!(lines(&mut plain), ["Un.", "[x=1]"]);
    // Dans une ligne de texte, il n'y a pas la place.
    for op in [
        json!({"op": "insert_math", "paragraph": "p0", "at": 3, "latex": r"x=1\\ y=2"}),
        json!({"op": "replace_math", "paragraph": "p1", "index": 0, "latex": r"x=1\\ y=2", "display": false}),
    ] {
        let e = refused(&doc_with("x=1"), op, true, "Thierry");
        assert!(e.contains("plusieurs lignes"), "{e}");
    }
}

/// « Un. » et, dessous, cette équation centrée.
fn doc_with(latex: &str) -> Docx {
    let mut d = doc(&[text("Un.")]);
    play(&mut d, json!({"op": "insert_math", "paragraph": "p0", "at": 3, "latex": latex, "display": true}), false, "Thierry");
    d
}

/// « Un {latex}deux. », « Trois. »
fn inline(latex: &str, tracked: bool, who: &str) -> Docx {
    let mut d = doc(&[text("Un deux."), text("Trois.")]);
    play(&mut d, json!({"op": "insert_math", "paragraph": "p0", "at": 3, "latex": latex}), tracked, who);
    d
}

#[test]
fn centrer_une_equation_ou_la_rendre_a_sa_ligne() {
    let show = |p: &str, latex: &str, display: bool| json!({"op": "replace_math", "paragraph": p, "index": 0, "latex": latex, "display": display});
    // Du texte l'entoure : elle prend sa propre ligne, d'un geste.
    let [(mut plain, r), (d, _)] = both_ways(&inline("x+1", false, "Thierry"), &show("p0", "x+1", true));
    assert_eq!((lines(&mut plain), r["paragraph"].clone()), (vec!["Un ".into(), "[x+1]".into(), "deux.".into(), "Trois.".into()], json!("p1")));
    one_gesture(&d, "équation déplacée");
    // Seule, elle change de cadre sur place : comme Word, sans suivi.
    let mut d = doc_with("x+1");
    let r = play(&mut d, show("p1", "x+1", false), true, "Thierry");
    assert_eq!((lines(&mut d), changes(&mut d).len(), r["changes"].clone()), (vec!["Un.".into(), "{x+1}".into()], 0, json!([])));
    let r = play(&mut d, show("p1", "x+2", true), true, "Thierry");
    assert_eq!((lines(&mut d), told(&r).len()), (vec!["Un.".into(), "[x+2]".into()], 2));
    assert_eq!(read(&mut d, true), ["Un.", "[x+1]"]);
    one_gesture(&d, "équation modifiée");
    // Le même LaTeX ne réécrit rien.
    let mut d = doc_with("x+1");
    let xml = d.document_xml().to_string();
    let r = play(&mut d, show("p1", "x + 1", true), true, "Thierry");
    assert_eq!((d.document_xml(), r["changes"].clone()), (xml.as_str(), json!([])));
}

#[test]
fn ses_propres_retouches_ne_s_empilent_pas() {
    let to = |p: &str, latex: &str| json!({"op": "replace_math", "paragraph": p, "index": 0, "latex": latex});
    // Une équation qu'on vient d'ajouter en suivi reste un seul ajout.
    let mut d = inline("x+1", true, "Thierry");
    let was = changes(&mut d)[0].id;
    play(&mut d, to("p0", r"\sqrt{x}+1"), true, "Thierry");
    let c = changes(&mut d);
    assert_eq!((lines(&mut d)[0].as_str(), c.len(), c[0].id, c[0].text.as_str()), (r"Un {\sqrt{x}+1}deux.", 1, was, "équation"));
    // Une correction se reprend de l'équation d'origine.
    let mut d = inline("x+1", false, "Thierry");
    for (latex, marks) in [("x+2", 2), ("y+2", 4), ("x+3", 2)] {
        play(&mut d, to("p0", latex), true, "Thierry");
        assert_eq!((read(&mut d, true)[0].as_str(), lines(&mut d)[0].clone()), ("Un {x+1}deux.", format!("Un {{{latex}}}deux.")));
        assert_eq!(changes(&mut d).len(), marks, "{latex}");
        one_gesture(&d, "équation modifiée");
    }
    // Rendue à ce qu'elle était, plus rien n'est en suivi.
    play(&mut d, to("p0", "x+1"), true, "Thierry");
    assert_eq!((changes(&mut d).len(), page(&mut d)), (0, page(&mut inline("x+1", false, "Thierry"))));
    // Corrigée, puis centrée, déplacée ou effacée : c'est celle d'origine qui se
    // barre, sans les signes qu'il venait d'y mettre.
    for (op, want) in [
        (json!({"op": "replace_math", "paragraph": "p0", "index": 0, "latex": "x+2", "display": true}), vec!["Un ", "[x+2]", "deux.", "Trois."]),
        (json!({"op": "move_math", "paragraph": "p0", "index": 0, "to": "p1", "at": 0}), vec!["Un deux.", "{x+2}Trois."]),
        (json!({"op": "delete_range", "paragraph": "p0", "start": 3, "to": "p0", "end": 6}), vec!["Un deux.", "Trois."]),
    ] {
        let mut d = corrected("Thierry");
        play(&mut d, op.clone(), true, "Thierry");
        assert_eq!(lines(&mut d), want, "{op}");
        let old: Vec<_> = d.model().unwrap().paragraphs.iter().flat_map(|p| p.segments.clone()).filter(|s| s.rev == Some("del")).filter_map(|s| s.latex).collect();
        assert_eq!(old, ["x+1"], "{op}");
        for (decision, page_of) in [("reject_all", inline("x+1", false, "Thierry")), ("accept_all", d.clone())] {
            let mut d = d.clone();
            play(&mut d, json!({"op": decision}), true, "Thierry");
            assert_eq!((changes(&mut d).len(), lines(&mut d)), (0, lines(&mut page_of.clone())), "{decision} {op}");
        }
    }
    // Celle d'un autre attend sa décision, avec ou sans suivi pour une retouche.
    for (d, tracked) in [(inline("x+1", true, "Marie Roy"), true), (corrected("Marie Roy"), true), (corrected("Marie Roy"), false)] {
        let e = refused(&d, to("p0", "z"), tracked, "Thierry");
        assert!(e.contains("Marie Roy"), "{e}");
    }
}

/// « Un {x+1}deux. », où `who` a changé le 1 en 2.
fn corrected(who: &str) -> Docx {
    let mut d = inline("x+1", false, "Thierry");
    play(&mut d, json!({"op": "replace_math", "paragraph": "p0", "index": 0, "latex": "x+2"}), true, who);
    d
}

#[test]
fn une_equation_se_deplace_dans_le_texte() {
    for (to, at, place, want) in [
        ("p1", 0, "line", vec!["Un deux.", "{x+1}Trois."]),
        ("p1", 6, "auto", vec!["Un deux.", "Trois.{x+1}"]),
        ("p0", 0, "line", vec!["{x+1}Un deux.", "Trois."]),
        ("id:0000A001", 2, "line", vec!["Un deux.", "Tr{x+1}ois."]),
        ("p1", 6, "own", vec!["Un deux.", "Trois.", "[x+1]"]),
        ("p1", 2, "own", vec!["Un deux.", "Tr", "[x+1]", "ois."]),
    ] {
        let op = json!({"op": "move_math", "paragraph": "p0", "index": 0, "to": to, "at": at, "place": place});
        let [(mut plain, r), (d, _)] = both_ways(&inline("x+1", false, "Thierry"), &op);
        assert_eq!((lines(&mut plain), r["moved"].clone()), (want.into_iter().map(String::from).collect(), json!(true)), "{to} {at} {place}");
        one_gesture(&d, "équation déplacée");
        // L'agent n'en lit qu'une fiche, avec tous ses suivis.
        let t = triage(&d.clone().model().unwrap());
        let items: Vec<_> = t.groups.iter().flat_map(|g| &g.items).filter(|i| i.author == "Thierry").collect();
        assert_eq!((items.len(), items[0].kind, items[0].ids.len()), (1, "déplacement", changes(&mut d.clone()).len()), "{items:?}");
    }
    // Centrée, elle le reste au bord d'un texte.
    let [(mut plain, _), (d, _)] = both_ways(&doc_with("x+1"), &json!({"op": "move_math", "paragraph": "p1", "index": 0, "to": "p0", "at": 0, "place": "auto"}));
    assert_eq!(lines(&mut plain), ["[x+1]", "Un.", ""]);
    one_gesture(&d, "équation déplacée");
    // La sienne, encore en suivi, part sans laisser de trace ; une copie s'ajoute.
    let mut d = inline("x+1", true, "Thierry");
    play(&mut d, json!({"op": "move_math", "paragraph": "p0", "index": 0, "to": "p1", "at": 0}), true, "Thierry");
    assert_eq!((lines(&mut d), changes(&mut d).len()), (vec!["Un deux.".into(), "{x+1}Trois.".into()], 1));
    let [(mut plain, _), (d, _)] = both_ways(&inline("x+1", false, "Thierry"), &json!({"op": "move_math", "paragraph": "p0", "index": 0, "to": "p1", "at": 0, "copy": true}));
    assert_eq!(lines(&mut plain), ["Un {x+1}deux.", "{x+1}Trois."]);
    one_gesture(&d, "équation");
    // Deux mêmes équations changées de place d'un même lot restent chacune la leur.
    let mut d = doc(&[text("Un."), text("Deux.")]);
    for p in ["p0", "p1"] {
        play(&mut d, json!({"op": "insert_math", "paragraph": p, "at": 0, "latex": "x"}), false, "Thierry");
    }
    let e = refused(&d, json!({"op": "move_math", "paragraph": "p0", "index": 1, "to": "p1", "at": 0}), true, "Thierry");
    assert!(e.contains("équation 2 introuvable"), "{e}");
    let lot = json!({"op": "batch", "ops": [
        {"op": "move_math", "paragraph": "p0", "index": 0, "to": "p0", "at": 4},
        {"op": "move_math", "paragraph": "p1", "index": 0, "to": "p1", "at": 6},
    ]});
    let [(mut plain, _), _] = both_ways(&d, &lot);
    assert_eq!(lines(&mut plain), ["Un.{x}", "Deux.{x}"]);
}

#[test]
fn dans_une_note_derriere_son_numero() {
    let call = "<w:p><w:r><w:t>Un.</w:t></w:r><w:r><w:footnoteReference w:id=\"1\"/></w:r></w:p>".to_string();
    let start = doc(&[call]);
    let note = |d: &mut Docx| {
        let part = d.part("word/footnotes.xml").unwrap().unwrap();
        let shown = |s: &Segment| s.latex.as_ref().map_or(s.text.clone(), |l| format!("{{{l}}}"));
        let lines: Vec<String> = d.model().unwrap().notes[0].paragraphs.iter().map(|p| p.segments.iter().map(shown).collect()).collect();
        (lines, part.split("<w:p>").position(|p| p.contains("<w:footnoteRef/>")))
    };
    let (was, sign) = note(&mut start.clone());
    let before = problems(&mut start.clone()).unwrap();
    for (at, display, want) in [
        (0, false, vec![format!("{{x}}{}", was[0])]),
        (0, true, vec![String::new(), "{x}".into(), was[0].clone()]),
        (6, true, vec![" Seuil".into(), "{x}".into(), was[0].chars().skip(6).collect()]),
    ] {
        for tracked in [false, true] {
            let mut d = start.clone();
            let r = play(&mut d, json!({"op": "insert_math", "paragraph": "n1.p0", "at": at, "latex": "x", "display": display}), tracked, "Thierry");
            assert_eq!((note(&mut d), problems(&mut d).unwrap()), ((want.clone(), sign), before.clone()), "{at} {display}");
            for id in told(&r).into_iter().take(1) {
                play(&mut d, json!({"op": "reject", "id": id}), true, "Thierry");
                assert_eq!((note(&mut d), told(&r).len()), ((was.clone(), sign), if display { 3 } else { 1 }), "{at} {display}");
            }
        }
    }
}

// ------------------------------------------- comme Word 365 les écrit

const CAMBRIA: &str = r#"<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr>"#;

/// Une marque de suivi ; Word date chacune de son heure.
fn mark(kind: &str, id: u32, who: &str, inside: &str) -> String {
    format!("<w:{kind} w:id=\"{id}\" w:author=\"{who}\" w:date=\"2026-12-20T10:{:02}:00Z\">{inside}</w:{kind}>", id % 60)
}

/// Un signe qui n'a pas changé, ou dont la marque est posée dans son run.
fn sign(t: &str) -> String {
    format!("<m:r>{CAMBRIA}<m:t>{t}</m:t></m:r>")
}

fn marked(kind: &str, id: u32, who: &str, t: &str) -> String {
    format!("<m:r>{}</m:r>", mark(kind, id, who, &format!("{CAMBRIA}<m:t>{t}</m:t>")))
}

/// « Un (équation) deux. », l'équation faite de ces signes.
fn word(signs: &str) -> Docx {
    let run = |t: &str| format!("<w:r><w:t xml:space=\"preserve\">{t}</w:t></w:r>");
    doc(&[format!("<w:p>{}<m:oMath xmlns:m=\"http://schemas.openxmlformats.org/officeDocument/2006/math\">{signs}</m:oMath>{}</w:p>", run("Un "), run(" deux."))])
}

/// `A=πr²`, ajoutée signe par signe par Marie.
fn word_added() -> Docx {
    word(&format!(
        "{}<m:sSup><m:sSupPr><m:ctrlPr>{}</m:ctrlPr></m:sSupPr><m:e>{}</m:e><m:sup>{}</m:sup></m:sSup>",
        marked("ins", 901, "Marie Roy", "A=π"),
        mark("ins", 902, "Marie Roy", CAMBRIA),
        marked("ins", 903, "Marie Roy", "r"),
        marked("ins", 904, "Marie Roy", "2")
    ))
}

#[test]
fn une_equation_ajoutee_dans_word_ne_fait_qu_un_geste() {
    let mut d = word_added();
    let before = problems(&mut d).unwrap();
    let m = d.model().unwrap();
    let eqs: Vec<_> = m.paragraphs[0].segments.iter().filter(|s| s.latex.is_some()).map(|s| (s.rev, s.latex.as_deref().unwrap())).collect();
    assert_eq!(eqs, [(Some("ins"), r"A=\pi r^{2}")], "rien de barré avant elle");
    assert_eq!(changes(&mut d).len(), 4);
    one_gesture(&d, "équation");
    for id in 901..905 {
        for (decision, want) in [("accept", r"Un {A=\pi r^{2}} deux."), ("reject", "Un  deux.")] {
            let mut d = d.clone();
            play(&mut d, json!({"op": decision, "id": id}), true, "Thierry");
            assert_eq!((lines(&mut d)[0].as_str(), problems(&mut d).unwrap()), (want, before.clone()));
            assert!(!d.document_xml().contains("Marie") && (decision == "accept") == d.document_xml().contains("<m:oMath"), "ni marque ni case vide");
        }
    }
    // Une seule fiche pour l'agent.
    let t = triage(&d.model().unwrap());
    let items: Vec<_> = t.groups.iter().flat_map(|g| &g.items).filter(|i| i.author == "Marie Roy").collect();
    assert_eq!((items.len(), items[0].kind, items[0].ids.len()), (1, "insertion", 4), "{items:?}");
    // Marie la reprend : un seul ajout, à son nom et à la même date.
    let since = changes(&mut d)[0].date.clone();
    play(&mut d, json!({"op": "replace_math", "paragraph": "p0", "index": 0, "latex": r"A=2\pi r"}), true, "Marie Roy");
    let c = changes(&mut d);
    assert_eq!((lines(&mut d)[0].as_str(), c.len(), c[0].date.as_str()), (r"Un {A=2\pi r} deux.", 1, since.as_str()));
}

#[test]
fn une_equation_corrigee_dans_word_se_lit_avant_et_apres() {
    // A=3π devenu A=2π, comme Word 365 le note.
    let mut d = word(&[sign("A="), marked("del", 901, "Marie Roy", "3"), marked("ins", 902, "Marie Roy", "2"), sign("π")].concat());
    assert_eq!((read(&mut d, true), lines(&mut d)), (vec![r"Un {A=3\pi} deux.".to_string()], vec![r"Un {A=2\pi} deux.".to_string()]));
    one_gesture(&d, "équation modifiée");
    for (decision, want) in [("accept", r"Un {A=2\pi} deux."), ("reject", r"Un {A=3\pi} deux.")] {
        let mut d = d.clone();
        play(&mut d, json!({"op": decision, "id": 901}), true, "Thierry");
        assert_eq!((lines(&mut d)[0].as_str(), changes(&mut d).len()), (want, 0));
    }
    let t = triage(&d.model().unwrap());
    let items: Vec<_> = t.groups.iter().flat_map(|g| g.items.iter().map(move |i| (g.key, i))).filter(|(_, i)| i.author == "Marie Roy").collect();
    assert_eq!(items.len(), 1, "{items:?}");
    let (class, i) = items[0];
    assert_eq!((class, i.kind, i.ids.clone(), i.before.as_str(), i.after.as_str()), ("nombres", "remplacement", vec![901, 902], "A=3π", "A=2π"));
    // Effacée signe par signe.
    let mut d = word(&[marked("del", 901, "Marie Roy", "A="), marked("del", 902, "Marie Roy", "3π")].concat());
    assert_eq!((read(&mut d, true), lines(&mut d)), (vec![r"Un {A=3\pi} deux.".to_string()], vec!["Un  deux.".to_string()]));
    one_gesture_of(&d, "équation supprimée");
    // Marie ajoute, Christophe retouche : chacun son geste.
    let nested = format!("<m:r>{}</m:r>", mark("ins", 903, "Marie Roy", &mark("del", 904, "Christophe", &format!("{CAMBRIA}<m:t>3</m:t>"))));
    let mut d = word(&[marked("ins", 901, "Marie Roy", "A="), nested, marked("ins", 905, "Christophe", "2"), marked("ins", 902, "Marie Roy", "π")].concat());
    let told: Vec<(String, String)> = changes(&mut d).into_iter().filter(|c| c.group == Some(c.id)).map(|c| (c.author, c.text)).collect();
    assert_eq!(told, [("Marie Roy".to_string(), "équation".to_string()), ("Christophe".to_string(), "équation modifiée".to_string())]);
    assert_eq!(lines(&mut d), [r"Un {A=2\pi} deux."]);
    let decide = |d: &Docx, decision: &str, id: u32| {
        let mut d = d.clone();
        play(&mut d, json!({"op": decision, "id": id}), true, "Thierry");
        d
    };
    assert_eq!(lines(&mut decide(&d, "reject", 904)), [r"Un {A=3\pi} deux."]);
    assert_eq!(lines(&mut decide(&d, "reject", 901))[0].matches('π').count(), 0);
    let mut both = decide(&decide(&d, "accept", 904), "accept", 901);
    assert_eq!((lines(&mut both), changes(&mut both).len()), (vec![r"Un {A=2\pi} deux.".to_string()], 0));
}

/// Comme [`one_gesture`], pour ce qui a été barré.
fn one_gesture_of(d: &Docx, name: &str) {
    let all: Vec<Change> = changes(&mut d.clone());
    let lead = all.iter().find(|c| c.text == name).unwrap_or_else(|| panic!("{name} : {all:?}"));
    assert!(all.iter().all(|c| c.group == Some(lead.id)), "{all:?}");
}

#[test]
fn effacer_ou_deplacer_une_equation_notee_dans_word() {
    let cut = json!({"op": "delete_range", "paragraph": "p0", "start": 0, "to": "p0", "end": 8, "with": ""});
    let len = para_text(&mut word_added(), "p0").chars().count();
    assert_eq!(len, "Un A=πr2 deux.".chars().count());
    // La sienne : plus rien. Celle d'un autre : barrée, elle attend encore sa décision.
    let mut d = word_added();
    play(&mut d, cut.clone(), true, "Marie Roy");
    assert!(!d.document_xml().contains("<m:oMath"), "{}", lines(&mut d)[0]);
    let mut d = word_added();
    play(&mut d, cut, true, "Thierry");
    assert_eq!(lines(&mut d), [" deux."]);
    let theirs = |d: &mut Docx, decision: &str, who: &str| {
        let id = changes(d).iter().rfind(|c| c.author == who).unwrap().id;
        play(d, json!({"op": decision, "id": id}), true, "Marie Roy");
    };
    let mut no = d.clone();
    theirs(&mut no, "reject", "Thierry");
    assert_eq!(lines(&mut no), [r"Un {A=\pi r^{2}} deux."]);
    one_gesture(&no, "équation");
    let mut yes = d.clone();
    theirs(&mut yes, "accept", "Thierry");
    assert_eq!((lines(&mut yes), changes(&mut yes).len()), (vec![" deux.".to_string()], 0));
    // Marie déplace la sienne : l'ancienne place ne garde rien.
    let mut d = word_added();
    play(&mut d, json!({"op": "move_math", "paragraph": "p0", "index": 0, "to": "p0", "at": 14}), true, "Marie Roy");
    assert_eq!(lines(&mut d), [r"Un  deux.{A=\pi r^{2}}"]);
    one_gesture(&d, "équation");
}
