//! Des rangées de tableau ajoutées ou barrées d'un geste se lisent et se
//! décident d'un coup : une fiche dans la marge, une dans le tri, une ligne
//! pour l'agent, et non une par cellule.

mod common;

use atelier_docx::model::{Change, DocModel};
use atelier_docx::ops::{Op, apply, outline};
use atelier_docx::review::{Decision, decide, decide_group};
use atelier_docx::triage::triage;
use atelier_docx::{Docx, Signature};
use common::*;
use serde_json::{Value, json};

const MARIE: &str = "w:author=\"Marie Roy\" w:date=\"2026-10-01T09:00:00Z\"";

fn para(text: &str) -> String {
    format!("<w:p><w:r><w:t>{text}</w:t></w:r></w:p>")
}

/// Un tableau de trois rangées et deux colonnes entre deux paragraphes ;
/// `odd` remplace le contenu de la cellule du milieu à gauche.
fn doc(odd: Option<&str>) -> Docx {
    let rows: String = (1..=3)
        .map(|r| {
            let cells: String = ["a", "b"]
                .iter()
                .map(|c| match odd {
                    Some(inner) if (r, *c) == (2, "a") => format!("<w:tc><w:tcPr/><w:p>{inner}</w:p></w:tc>"),
                    _ => format!("<w:tc><w:tcPr/>{}</w:tc>", para(&format!("{c}{r}"))),
                })
                .collect();
            format!("<w:tr>{cells}</w:tr>")
        })
        .collect();
    with_body(&[para("Avant."), format!("<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w=\"2000\"/><w:gridCol w:w=\"2000\"/></w:tblGrid>{rows}</w:tbl>"), para("Après.")])
}

/// Le modèle, sans le suivi que la fixture porte déjà dans une note.
fn model(d: &mut Docx) -> DocModel {
    let mut m = d.model().unwrap();
    m.changes.retain(|c| !c.paragraph.as_deref().is_some_and(|p| p.starts_with('n')));
    m
}

/// Joue `op` en suivi, signé de Thierry à la minute `at`.
fn go(d: &mut Docx, at: u32, op: Value) -> Value {
    let op: Op = serde_json::from_value(op).unwrap();
    let who = Signature { date: format!("2026-12-22T10:{at:02}:00Z"), ..sig("Thierry") };
    let done = apply(d, &op, true, &who).unwrap();
    *d = reopen(d);
    done
}

fn text(d: &mut Docx) -> String {
    d.model().unwrap().paragraphs.iter().map(|p| p.text.clone()).collect::<Vec<_>>().join(" / ")
}

/// Les fiches : chaque geste une fois, chaque suivi hors d'un geste aussi.
fn cards(m: &DocModel) -> Vec<String> {
    let head = |c: &&Change| c.group.is_none_or(|g| g == c.id);
    m.changes.iter().filter(head).map(|c| format!("{} {} « {} » {}", c.paragraph.as_deref().unwrap_or("?"), c.kind, c.text, m.changes.iter().filter(|x| x.group == Some(c.id)).count())).collect()
}

#[test]
fn un_tableau_supprime_est_un_seul_geste() {
    let mut d = doc(None);
    go(&mut d, 1, json!({"op": "delete_table", "paragraph": "p3"}));
    let m = model(&mut d);
    // Trois rangées et six cellules : une fiche, posée sur la première.
    assert_eq!(cards(&m), ["p1 row-del « tableau » 9"]);
    let sorted = triage(&m);
    let items: Vec<_> = sorted.groups.iter().flat_map(|g| &g.items).filter(|i| i.author == "Thierry").collect();
    assert_eq!(items.len(), 1);
    assert_eq!((items[0].kind, items[0].before.as_str(), items[0].after.as_str(), items[0].ids.len()), ("tableau", "a1 · b1 · a2 · b2 · a3 · b3", "", 9));
    // L'agent lit une ligne, qui nomme les autres suivis du geste.
    let read = outline(&m, 0, None, 10_000);
    let line: Vec<&str> = read.lines().filter(|l| l.starts_with('#') && l.contains("Thierry")).collect();
    assert_eq!(line.len(), 1, "{read}");
    assert!(line[0].contains("row-del") && line[0].matches('#').count() == 9, "{}", line[0]);

    // Un ✓ ou un ✕ sur n'importe laquelle de ses cellules le décide en entier.
    for c in &m.changes {
        let mut yes = reopen(&d);
        assert_eq!(decide_group(&mut yes, c.id, Decision::Accept).unwrap().len(), 9);
        assert_eq!(text(&mut yes), "Avant. / Après.");
        let mut no = reopen(&d);
        decide(&mut no, c.id, Decision::Reject).unwrap();
        assert_eq!(text(&mut no), text(&mut doc(None)));
        for left in [&mut yes, &mut no] {
            assert!(model(left).changes.is_empty());
        }
    }
}

#[test]
fn chaque_geste_garde_sa_fiche() {
    // Deux rangées barrées d'un trait, la première dix minutes plus tard.
    let mut d = doc(None);
    go(&mut d, 1, json!({"op": "delete_row", "paragraph": "p3"}));
    go(&mut d, 1, json!({"op": "delete_row", "paragraph": "p5"}));
    go(&mut d, 11, json!({"op": "delete_row", "paragraph": "p1"}));
    let m = model(&mut d);
    assert_eq!(cards(&m), ["p1 row-del « ligne de tableau » 3", "p3 row-del « 2 lignes de tableau » 6"], "{:?}", m.changes);
    let second = m.changes.iter().find(|c| c.paragraph.as_deref() == Some("p3")).unwrap().id;
    decide(&mut d, second, Decision::Reject).unwrap();
    assert_eq!(cards(&model(&mut d)), ["p1 row-del « ligne de tableau » 3"]);
}

#[test]
fn une_retouche_d_avant_garde_son_sort_dans_une_rangee_barree() {
    // Marie avait barré un mot et ajouté un autre dans la cellule.
    let odd = format!("<w:r><w:t xml:space=\"preserve\">a2 </w:t></w:r><w:del w:id=\"70\" {MARIE}><w:r><w:delText>vieux</w:delText></w:r></w:del><w:ins w:id=\"71\" {MARIE}><w:r><w:t>neuf</w:t></w:r></w:ins>");
    let mut d = doc(Some(&odd));
    let before = text(&mut d);
    go(&mut d, 1, json!({"op": "delete_row", "paragraph": "p3"}));
    let m = model(&mut d);
    let of = |id: u32| m.changes.iter().find(|c| c.id == id).unwrap().group;
    assert_eq!((of(70), of(71)), (None, None));
    let lead = m.changes.iter().find(|c| c.kind == "row-del").unwrap();
    assert_eq!((lead.group, lead.text.as_str(), lead.paragraph.as_deref()), (Some(lead.id), "ligne de tableau", Some("p3")));
    decide(&mut d, lead.id, Decision::Reject).unwrap();
    assert_eq!(text(&mut d), before);
    let left: Vec<u32> = model(&mut d).changes.iter().map(|c| c.id).collect();
    assert_eq!(left, [70, 71]);
}

#[test]
fn une_rangee_ajoutee_emporte_ce_qu_on_y_a_tape_ensuite() {
    let mut d = doc(None);
    go(&mut d, 1, json!({"op": "insert_row", "paragraph": "p5"}));
    go(&mut d, 2, json!({"op": "insert", "paragraph": "p7", "at": 0, "with": "a4"}));
    go(&mut d, 5, json!({"op": "insert", "paragraph": "p8", "at": 0, "with": "b4"}));
    let m = model(&mut d);
    assert_eq!(cards(&m), ["p7 row-ins « ligne de tableau » 3"], "{:?}", m.changes);
    let id = m.changes[0].id;
    let mut no = reopen(&d);
    decide(&mut no, id, Decision::Reject).unwrap();
    assert_eq!(text(&mut no), text(&mut doc(None)));
    decide(&mut d, id, Decision::Accept).unwrap();
    assert_eq!(text(&mut d), "Avant. / a1 / b1 / a2 / b2 / a3 / b3 / a4 / b4 / Après.");
    assert!(model(&mut d).changes.is_empty());
}

#[test]
fn un_identifiant_qui_sert_ailleurs_garde_sa_fiche() {
    // LibreOffice en réutilise : le mot ajouté hors du tableau porte celui
    // d'une cellule barrée. Il ne doit ni se cacher ni partir avec elle.
    let row = |id: u32, text: &str| format!("<w:tr><w:trPr><w:del w:id=\"{id}\" {MARIE}/></w:trPr><w:tc><w:tcPr/><w:p><w:del w:id=\"{}\" {MARIE}><w:r><w:delText>{text}</w:delText></w:r></w:del></w:p></w:tc></w:tr>", id + 1);
    let mut d = with_body(&[
        format!("<w:p><w:ins w:id=\"33\" {MARIE}><w:r><w:t>Avant.</w:t></w:r></w:ins></w:p>"),
        format!("<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w=\"2000\"/></w:tblGrid>{}{}</w:tbl>", row(30, "un"), row(32, "deux")),
        para("Après."),
    ]);
    let m = model(&mut d);
    assert_eq!(m.changes.iter().map(|c| (c.id, c.group)).collect::<Vec<_>>(), [(33, None), (30, Some(30)), (31, Some(30)), (32, Some(30))]);
}
