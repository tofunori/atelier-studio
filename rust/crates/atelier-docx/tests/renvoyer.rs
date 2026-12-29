//! Renvoyer à une figure, un tableau ou une équation (Thierry, 2026-12-23 :
//! « Oui, code tout ainsi »). « Figure 1 », « Fig. 1 » ou « 1 », et toujours le
//! bon numéro.

mod common;
use atelier_docx::Docx;
use atelier_docx::check::problems;
use atelier_docx::history;
use atelier_docx::session::{Session, apply_delta};
use common::legende::*;
use common::pose::*;
use common::*;
use serde_json::{Value, json};

/// Un renvoi à la légende `to`, au bout de « Voir  » (p0).
fn to(to: &str, form: &str) -> Value {
    json!({"op": "insert_ref", "paragraph": "p0", "at": 5, "to": to, "form": form})
}

/// Le document après `op`, rien que Word refuserait.
fn done(start: &Docx, op: &Value) -> (Docx, Value) {
    let mut d = start.clone();
    let before = problems(&mut d).unwrap();
    let r = play(&mut d, op.clone(), false, "Thierry");
    assert_eq!(problems(&mut d).unwrap(), before, "{op}");
    (d, r)
}

/// Le premier paragraphe après `op`, et ses renvois : leur code sans le nom du
/// signet, et ce qu'ils montrent.
fn line(start: &Docx, op: &Value) -> (String, Vec<(String, String)>) {
    let (mut d, r) = done(start, op);
    let (said, fields) = shown(&mut d);
    assert_eq!(r["at"], json!(said[0].trim_end_matches('.').chars().count()));
    let fields = fields.into_iter().filter(|(c, _)| c.starts_with("REF _Ref"));
    (said[0].clone(), fields.map(|(c, t)| (c.splitn(3, ' ').nth(2).unwrap().to_string(), t)).collect())
}

const SAME: &str = r"\h \* MERGEFORMAT";

/// « Voir . », deux figures, puis deux tableaux et une équation numérotée.
fn article() -> Docx {
    let math = r#"<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath>"#;
    with_body(&[
        text("Voir ."),
        figure(),
        caption(1, "1", "Un."),
        figure(),
        caption(2, "2", "Deux."),
        typed("Tableau 1. Trois."),
        table(&["a"], 2000),
        para(&(run("\t") + math + &run("\t(1)"))),
        text("Fin."),
    ])
}

#[test]
fn trois_ecritures_et_trois_sortes() {
    let start = article();
    let refs = |text: &str| vec![(SAME.to_string(), text.to_string())];
    for (at, form, said, field) in [
        ("p4", "full", "Voir Figure 2.", "Figure 2"),
        ("p4", "short", "Voir Fig.\u{a0}2.", "2"),
        ("p4", "number", "Voir 2.", "2"),
        // Un tableau ne s'abrège pas.
        ("p5", "full", "Voir Tableau 1.", "Tableau 1"),
        ("p5", "short", "Voir Tableau 1.", "Tableau 1"),
        ("p5", "number", "Voir 1.", "1"),
        ("p8", "full", "Voir Équation\u{a0}(1).", "1"),
        ("p8", "short", "Voir Éq.\u{a0}(1).", "1"),
        ("p8", "number", "Voir (1).", "1"),
    ] {
        // Le tableau n'a qu'une cellule : son paragraphe est p6, l'équation p7.
        let at = if at == "p8" { "p7" } else { at };
        assert_eq!(line(&start, &to(at, form)), (said.to_string(), refs(field)), "{at} {form}");
        // Le panneau montre d'avance ce qu'il écrira.
        let cite = known(&start).into_iter().find(|(id, _)| id == at).unwrap().1;
        let said = said["Voir ".len()..].strip_suffix('.').unwrap();
        match (form, &cite.short) {
            ("short", None) => assert_eq!(said, cite.full, "{at}"),
            ("short", Some(short)) => assert_eq!(said, short, "{at}"),
            _ => assert_eq!(said, if form == "full" { &cite.full } else { &cite.number }, "{at} {form}"),
        }
    }
}

/// Ce qu'écrirait un renvoi à chaque légende.
fn known(d: &Docx) -> Vec<(String, atelier_docx::caption::Cite)> {
    d.clone().model().unwrap().paragraphs.into_iter().filter_map(|p| Some((p.id, p.legend?.cite))).collect()
}

/// Les mots d'un document sont dans sa langue : celle de son texte, ou celle que
/// Word lui donne quand il n'y en a pas assez.
#[test]
fn les_mots_du_document() {
    let math = r#"<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath>"#;
    let equation = para(&(math.to_string() + &run("\t(1)")));
    let said = |lines: &[&str]| {
        let d = with_body(&lines.iter().map(|t| text(t)).chain([equation.clone()]).collect::<Vec<_>>());
        let words = d.clone().model().unwrap().words;
        ([words.figure, words.table, words.equation], known(&d)[0].1.full.clone())
    };
    let french = (["Figure", "Tableau", "Équation"], "Équation\u{a0}(1)".to_string());
    let english = (["Figure", "Table", "Equation"], "Equation\u{a0}(1)".to_string());
    assert_eq!(said(&["Vide."]), french);
    assert_eq!(said(&["La fonte du glacier est la plus forte dans le bas."]), french);
    assert_eq!(said(&["The melt of the glacier is highest in the ablation zone."]), english);
}

#[test]
fn accepter_ou_refuser_un_renvoi() {
    for form in ["full", "short", "number"] {
        let [(mut plain, _), (mut tracked, _)] = both_ways(&article(), &to("p4", form));
        assert_eq!(texts(&mut plain), texts(&mut tracked), "{form}");
        // Un ajout ordinaire, d'un seul tenant.
        assert_eq!(changes(&mut tracked).len(), 1, "{form}");
    }
}

#[test]
fn le_renvoi_suit_sa_figure() {
    let (d, _) = done(&article(), &to("p4", "full"));
    let (mut d, _) = done(&d, &json!({"op": "move_figure", "paragraph": "p3", "to": "p1"}));
    assert_eq!(said(&mut d)[..3], ["Voir Figure 1.", "Figure 1. Deux.", "Figure 2. Un."]);
    // Partie, sa légende laisse au renvoi ce qu'il disait.
    let (mut d, _) = done(&d, &json!({"op": "delete_range", "paragraph": "p1", "start": 0, "to": "p3", "end": 0}));
    assert_eq!(said(&mut d)[..2], ["Voir Figure 1.", "Figure 1. Un."]);
}

#[test]
fn un_signet_sert_plusieurs_fois() {
    let names = |d: &Docx| d.document_xml().matches("<w:bookmarkStart").count();
    let start = article();
    let (one, _) = done(&start, &to("p4", "full"));
    // « Figure 2 » avait déjà le sien ; le numéro seul en veut un autre.
    assert_eq!(names(&one), names(&start));
    let (two, _) = done(&one, &to("p4", "number"));
    let (mut three, _) = done(&two, &to("p4", "short"));
    assert_eq!((names(&two), names(&three)), (names(&start) + 1, names(&start) + 1));
    assert_eq!(said(&mut three)[0], "Voir Fig.\u{a0}22Figure 2.");
    // Celui d'une table des figures est refait par Word : on n'y compte pas.
    let toc = |s: &str| s.replace("_Ref2\"", "_Toc2\"");
    let marked = with_body(&[text("Voir ."), figure(), toc(&caption(2, "1", ""))]);
    let (d, _) = done(&marked, &to("p2", "full"));
    assert!(!d.document_xml().contains("REF _Toc2"));
    assert_eq!(names(&d), names(&marked) + 1);
}

#[test]
fn les_numeros_tapes_deviennent_automatiques_au_premier_renvoi() {
    let body = [text("Voir . Et la figure 1."), figure(), typed("Figure 1. Un."), figure(), typed("FIG. 2 | Deux.")];
    let start = with_body(&body);
    let [(mut plain, r), _] = both_ways(&start, &to("p4", "full"));
    assert_eq!(r["numbered"], json!({"captions": 2, "mentions": 1}));
    assert_eq!(shown(&mut plain).0, ["Voir FIG. 2. Et la figure 1.", "Figure 1. Un.", "FIG. 2 | Deux."]);
    let (mut d, _) = done(&plain, &json!({"op": "move_figure", "paragraph": "p3", "to": "p1"}));
    assert_eq!(shown(&mut d).0, ["Voir FIG. 1. Et la figure 2.", "FIG. 1 | Deux.", "Figure 2. Un."]);
}

#[test]
fn un_numero_entier_se_cite_entier() {
    let auto = |head: &str, code: &str, n: &str, rest: &str| styled("", r#"<w:pStyle w:val="Lgende"/>"#).replace("</w:p>", &(run(head) + &field(code, n) + &run(rest) + "</w:p>"));
    let start = with_body(&[
        text("Voir ."),
        figure(),
        auto("Figure S", r"SEQ Figure_S \* ARABIC", "1", ". Un."),
        figure(),
        auto("Figure ", r"SEQ Figure \* ARABIC", "1", "a. Deux."),
        figure(),
        auto("Extended Data Figure ", r"SEQ ED \* ARABIC", "1", " | Trois."),
        figure(),
        auto("Carte ", r"SEQ Carte \* ARABIC", "1", " : Quatre."),
    ]);
    for (at, form, want, field) in [
        ("p2", "full", "Voir Figure S1.", "Figure S1"),
        ("p2", "short", "Voir Fig.\u{a0}S1.", "S1"),
        ("p4", "full", "Voir Figure 1a.", "Figure 1a"),
        ("p4", "number", "Voir 1a.", "1a"),
        ("p6", "short", "Voir Extended Data Fig.\u{a0}1.", "1"),
        ("p8", "short", "Voir Carte 1.", "Carte 1"),
    ] {
        assert_eq!(line(&start, &to(at, form)), (want.to_string(), vec![(SAME.to_string(), field.to_string())]), "{at} {form}");
    }
}

#[test]
fn le_renvoi_prend_l_allure_du_texte() {
    let look = r#"<w:rPr><w:i/><w:sz w:val="18"/></w:rPr>"#;
    let body = [para(&format!(r#"<w:r>{look}<w:t xml:space="preserve">Voir la suite.</w:t></w:r>"#)), figure(), caption(1, "1", "Un.")];
    let (d, _) = done(&with_body(&body), &json!({"op": "insert_ref", "paragraph": "p0", "at": 5, "to": "p2", "form": "short"}));
    let xml = d.document_xml();
    let first = &xml[xml.find("<w:p").unwrap()..xml.find("</w:p>").unwrap()];
    // Le texte coupé en deux, « Fig. », et les cinq runs du champ.
    assert_eq!((first.matches("<w:r>").count(), first.matches(look).count()), (first.matches(look).count(), first.matches("<w:r>").count()));
    assert!(first.contains(&format!(r#"<w:r>{look}<w:t xml:space="preserve">1</w:t></w:r><w:r>{look}<w:fldChar w:fldCharType="end"/></w:r>"#)), "{first}");
}

#[test]
fn a_la_place_d_un_passage() {
    // « (Fig. 1) » tapé, choisi, remplacé par un vrai renvoi.
    let start = with_body(&[text("Voir la figure 1 et le reste."), text("Au milieu."), figure(), caption(1, "1", "Un.")]);
    let over = |to: &str, end: usize| json!({"op": "insert_ref", "paragraph": "p0", "at": 8, "to": "p3", "form": "full", "over": {"to": to, "end": end}});
    let [(mut plain, r), _] = both_ways(&start, &over("p0", 16));
    assert_eq!((said(&mut plain)[0].as_str(), &r["at"]), ("Voir la Figure 1 et le reste.", &json!(16)));
    // Jusque dans le paragraphe d'après : la légende citée change de rang.
    let (mut d, r) = done(&start, &over("p1", 3));
    assert_eq!((shown(&mut d).0, &r["paragraph"]), (vec!["Voir la Figure 1milieu.".to_string(), "Figure 1. Un.".into()], &json!("p0")));
    // La légende elle-même est dans le passage.
    assert_eq!(refused(&start, over("p3", 12), false, "Thierry"), "la légende citée est dans le texte que ce renvoi remplace");
    assert_eq!(refused(&start, over("p3", 12), true, "Thierry"), "la légende citée est dans le texte que ce renvoi remplace");
}

#[test]
fn ailleurs_que_dans_le_texte() {
    // Dans une note, une cellule, une autre légende, et après la légende citée.
    let (call, notes) = note("Voir .");
    let start = with_body_and(&[para(&(run("Fin.") + &call)), figure(), caption(1, "1", "Un."), table(&["Voir ."], 3000), figure(), caption(2, "2", "Voir .")], &[("word/footnotes.xml", &notes)]);
    for (paragraph, at, want) in [("n1.p0", 5, "Voir Figure 1."), ("p3", 5, "Voir Figure 1."), ("p5", 15, "Figure 2. Voir Figure 1.")] {
        let op = json!({"op": "insert_ref", "paragraph": paragraph, "at": at, "to": "p2"});
        let (mut plain, _) = done(&start, &op);
        let mut tracked = start.clone();
        play(&mut tracked, op, true, "Thierry");
        play(&mut tracked, json!({"op": "accept_all"}), true, "Marie Roy");
        assert_eq!(said(&mut tracked), said(&mut plain));
        assert!(said(&mut plain).iter().any(|t| t == want), "{paragraph} : {:?}", said(&mut plain));
        let (mut d, _) = done(&plain, &json!({"op": "move_figure", "paragraph": "p1", "to": "p5", "after": true}));
        assert!(said(&mut d).iter().any(|t| t.ends_with("Voir Figure 2.")), "{paragraph} : {:?}", said(&mut d));
    }
}

#[test]
fn ce_qui_ne_se_cite_pas() {
    let start = article();
    assert_eq!(refused(&start, to("p1", "full"), true, "Thierry"), "ce paragraphe n'a pas de numéro à citer");
    assert_eq!(refused(&start, to("p99", "full"), true, "Thierry"), "paragraphe p99 introuvable");
    let own = |at: usize| json!({"op": "insert_ref", "paragraph": "p2", "at": at, "to": "p2"});
    for at in [0, 3] {
        assert_eq!(refused(&start, own(at), false, "Thierry"), "une légende ne peut pas se citer dans son propre numéro", "{at}");
    }
    // Dans ce qu'elle dit, elle peut.
    let (mut d, _) = done(&start, &own(13));
    assert_eq!(said(&mut d)[1], "Figure 1. Un.Figure 1");
}

#[test]
fn une_legende_effacee_ne_se_cite_plus() {
    // Le texte s'en va, et le signet, vide, reste dans son paragraphe.
    let erase = json!({"op": "delete_range", "paragraph": "p2", "start": 0, "to": "p2", "end": 13});
    let known = |d: &Docx| d.clone().model().unwrap().paragraphs[2].anchors.clone();
    let start = three();
    assert_eq!(known(&start), ["_Ref1"]);
    let mut now = done(&start, &erase).0;
    assert!(now.document_xml().contains(r#"w:name="_Ref1""#));
    assert_eq!(known(&now), [""; 0]);
    play(&mut now, json!({"op": "insert", "paragraph": "p2", "at": 0, "with": "Neuf."}), false, "Thierry");
    assert_eq!(known(&now), [""; 0]);
    // Barrée, elle est encore là.
    let mut now = start.clone();
    play(&mut now, erase, true, "Thierry");
    assert_eq!(known(&now), ["_Ref1"]);
    play(&mut now, json!({"op": "accept_all"}), false, "Thierry");
    assert_eq!(known(&now), [""; 0]);
}

#[test]
fn l_agent_lit_qui_chaque_renvoi_cite() {
    let read = |d: &mut Docx| atelier_docx::ops::outline(&d.model().unwrap(), 0, None, 100_000);
    let mut d = three();
    let out = read(&mut d);
    for line in ["Voir {renvoi p2 : Figure 1}, {renvoi p4 : Figure 2} et {renvoi p6 : Figure 3}.", "Figure {numéro 2}. Deux.", "Comme la {renvoi p6 : Figure 3}.", "Légender une figure ou un tableau : action caption."] {
        assert!(out.contains(line), "{line}\n{out}");
    }
    // Sa légende effacée, un renvoi ne cite plus rien.
    play(&mut d, json!({"op": "delete_range", "paragraph": "p2", "start": 0, "to": "p2", "end": 13}), false, "Thierry");
    let out = read(&mut d);
    assert!(out.contains("Voir {renvoi perdu : Figure 1}, {renvoi p4 : Figure 1}"), "{out}");
    // Sans légende, il n'en est pas question.
    assert!(!read(&mut with_body(&[text("Fin.")])).contains("Légendes :"));
}

#[test]
fn le_journal_rejoue_le_meme_renvoi() {
    history::set_root(std::env::temp_dir().join(format!("atelier-docx-renvoyer-{}", std::process::id())));
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("article.docx");
    std::fs::write(&path, article().to_bytes().unwrap()).unwrap();
    let mut s = Session::open(&path).unwrap();
    let full = |s: &Session| {
        let mut v = serde_json::to_value(s.model()).unwrap();
        v["styles"] = s.styles().clone();
        v
    };
    let was = full(&s);
    let out = s.apply(None, &to("p4", "number"), true, &sig("Thierry")).unwrap();
    // La page reçoit le renvoi, et la légende qu'il cite.
    assert_eq!(apply_delta(&was, &out.delta).unwrap()["paragraphs"], full(&s)["paragraphs"]);
    let p = &full(&s)["paragraphs"];
    let cited = p[0]["segments"].as_array().unwrap().iter().find_map(|x| x["refers"].as_str()).unwrap().to_string();
    assert!(p[4]["anchors"].as_array().unwrap().contains(&json!(cited)), "{:?}", p[4]);
    let now = s.revision().to_string();
    s.undo(&now, false).unwrap();
    assert_eq!(full(&s)["paragraphs"], was["paragraphs"]);
    let now = s.revision().to_string();
    s.undo(&now, true).unwrap();
    let again = full(&s);
    drop(s);
    assert_eq!(full(&Session::open(&path).unwrap()), again);
}

/// « page 3 » et « ci-dessus » : où est ce qu'on cite, dans la langue du document.
#[test]
fn ou_est_ce_qu_on_cite() {
    let field = |d: &mut Docx| shown(d).1.into_iter().find(|(c, _)| c.contains("MERGEFORMAT")).unwrap();
    // Plus bas que « Voir . », plus haut que « Fin. ».
    let start = article();
    for (paragraph, at, want) in [("p0", 5, "Voir ci-dessous."), ("p8", 3, "Finci-dessus.")] {
        let op = json!({"op": "insert_ref", "paragraph": paragraph, "at": at, "to": "p4", "form": "above"});
        let (mut d, r) = done(&start, &op);
        assert!(said(&mut d).iter().any(|t| t == want), "{:?}", said(&mut d));
        assert_eq!(r["at"], json!(want.chars().count() - 1));
        assert!(field(&mut d).0.contains(r" \p \h "), "{:?}", field(&mut d));
    }
    // La page, c'est l'éditeur qui la connaît.
    let page = |page: Value| json!({"op": "insert_ref", "paragraph": "p0", "at": 5, "to": "p4", "form": "page", "page": page});
    let (mut d, _) = done(&start, &page(json!("12")));
    assert_eq!(said(&mut d)[0], "Voir page\u{a0}12.");
    let (code, number) = field(&mut d);
    assert!(code.starts_with("PAGEREF _Ref") && number == "12", "{code} {number}");
    for bad in [json!(null), json!(""), json!("p. 3")] {
        assert_eq!(refused(&start, page(bad), false, "Thierry"), "la page de cette légende n'est pas connue");
    }
    // En anglais.
    let english = with_body(&[text("The melt of the glacier is highest in the ablation zone."), figure(), caption(1, "1", "One.")]);
    let (mut d, _) = done(&english, &json!({"op": "insert_ref", "paragraph": "p0", "at": 0, "to": "p2", "form": "above"}));
    assert!(said(&mut d)[0].starts_with("belowThe"), "{:?}", said(&mut d));
    // Une note n'est ni plus haut ni plus bas.
    let (call, notes) = note("Voir .");
    let noted = with_body_and(&[para(&(run("Fin.") + &call)), figure(), caption(1, "1", "Un.")], &[("word/footnotes.xml", &notes)]);
    assert_eq!(refused(&noted, json!({"op": "insert_ref", "paragraph": "n1.p0", "at": 5, "to": "p2", "form": "above"}), false, "Thierry"), "« ci-dessus » ne se dit que dans le corps du texte");
}

/// « ci-dessous » devient « ci-dessus » quand le texte passe sous la figure, même si
/// aucun numéro ne change ; accepté ou refusé, il reste juste.
#[test]
fn ci_dessus_suit_ce_qui_bouge() {
    let below = json!({"op": "insert_ref", "paragraph": "p0", "at": 5, "to": "p2", "form": "above"});
    let (d, _) = done(&article(), &below);
    let (mut d, _) = done(&d, &json!({"op": "move_figure", "paragraph": "p1", "to": "p0"}));
    assert_eq!(said(&mut d)[..2], ["Figure 1. Un.", "Voir ci-dessus."]);
    // Un renvoi de Word aussi, avec sa majuscule ; un mot qu'on ne connaît pas reste.
    let word = |code: &str, was: &str| with_body(&[para(&(field(code, was) + &run(", voir."))), figure(), caption(1, "1", "Un.")]);
    for (code, was, want) in [
        (r"REF _Ref1 \p \h", "Ci-dessous", "Ci-dessus, voir."),
        (r"REF _Ref1 \h \p", "below", "above, voir."),
        (r"REF _Ref1 \p \h", "plus bas", "plus bas, voir."),
        (r"REF _Ref1 \r \p \h", "1.2 ci-dessous", "1.2 ci-dessous, voir."),
    ] {
        let (mut d, _) = done(&word(code, was), &json!({"op": "move_figure", "paragraph": "p1", "to": "p0"}));
        assert_eq!(said(&mut d)[1], want, "{code}");
    }
}

/// La page d'un renvoi suit comme celles d'une table des matières ; ceux que Word a
/// posés attendent Word.
#[test]
fn la_page_d_un_renvoi_se_tourne() {
    let (call, notes) = note("Voir .");
    let start = with_body_and(&[para(&(run("Voir ") + &field(r"PAGEREF _Ref1 \h", "3") + &call)), figure(), caption(1, "1", "Un.")], &[("word/footnotes.xml", &notes)]);
    let page = |paragraph: &str, at: usize| json!({"op": "insert_ref", "paragraph": paragraph, "at": at, "to": "p2", "form": "page", "page": "3"});
    let (d, _) = done(&start, &page("p0", 0));
    let (mut d, _) = done(&d, &page("n1.p0", 5));
    // La page sait lesquels sont à tourner.
    let turns = |d: &mut Docx| d.model().unwrap().all_paragraphs().flat_map(|p| &p.segments).filter(|s| s.refers.is_some()).map(|s| s.turns).collect::<Vec<_>>();
    assert_eq!(turns(&mut d), [true, false, true]);
    let told = play(&mut d, json!({"op": "toc_pages", "pages": {"_Ref1": "4"}}), true, "Thierry");
    assert_eq!((&told["changed"], changes(&mut d).len()), (&json!(2), 0));
    assert_eq!(said(&mut d), ["page\u{a0}4Voir 31", "Figure 1. Un.", "Voir page\u{a0}4."]);
    assert_eq!(play(&mut d, json!({"op": "toc_pages", "pages": {"_Ref1": "4"}}), true, "Thierry")["changed"], json!(0));
}
