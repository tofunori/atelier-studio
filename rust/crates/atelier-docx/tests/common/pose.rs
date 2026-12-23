//! De quoi essayer un objet (image, équation) posé dans le texte d'un petit
//! document inventé.

use super::{reopen, sig, with_body_and};
use atelier_docx::Docx;
use atelier_docx::check::problems;
use atelier_docx::model::Change;
use atelier_docx::ops::{Op, apply};
use base64::Engine as _;
use serde_json::{Value, json};

pub fn text(t: &str) -> String {
    styled(t, "")
}

pub fn styled(t: &str, ppr: &str) -> String {
    let run = if t.is_empty() { String::new() } else { format!("<w:r><w:t xml:space=\"preserve\">{t}</w:t></w:r>") };
    if ppr.is_empty() { format!("<w:p>{run}</w:p>") } else { format!("<w:p><w:pPr>{ppr}</w:pPr>{run}</w:p>") }
}

/// Un tableau d'une ligne, une cellule par texte, larges de `width` twips.
pub fn table(cells: &[&str], width: u32) -> String {
    let grid: String = cells.iter().map(|_| format!("<w:gridCol w:w=\"{width}\"/>")).collect();
    let cells: String = cells.iter().map(|t| format!("<w:tc><w:tcPr><w:tcW w:w=\"{width}\" w:type=\"dxa\"/></w:tcPr>{}</w:tc>", text(t))).collect();
    format!("<w:tbl><w:tblPr><w:tblW w:w=\"0\" w:type=\"auto\"/></w:tblPr><w:tblGrid>{grid}</w:tblGrid><w:tr>{cells}</w:tr></w:tbl>")
}

/// Un document qui a ce corps, et une liste à puces (`numId` 1).
pub fn doc(body: &[String]) -> Docx {
    let list = r#"<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>"#;
    with_body_and(body, &[("word/numbering.xml", list)])
}

/// PNG minimal (en-tête seulement) de `w` × `h` px : 96 par pouce.
pub fn png(w: u32, h: u32) -> Vec<u8> {
    [&b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"[..], &w.to_be_bytes(), &h.to_be_bytes(), &[8, 6, 0, 0, 0]].concat()
}

/// La même, telle que le panneau l'envoie.
pub fn data(w: u32, h: u32) -> String {
    base64::engine::general_purpose::STANDARD.encode(png(w, h))
}

/// Texte de chaque paragraphe (« ▣ » pour une image).
pub fn texts(d: &mut Docx) -> Vec<String> {
    d.model().unwrap().paragraphs.iter().map(|p| p.text.replace('\u{FFFC}', "▣")).collect()
}

pub fn play(d: &mut Docx, op: Value, tracked: bool, who: &str) -> Value {
    let op: Op = serde_json::from_value(op).unwrap();
    let out = apply(d, &op, tracked, &sig(who)).unwrap();
    *d = reopen(d);
    out
}

/// Pourquoi ce geste est refusé ; le document, lui, n'a pas bougé.
pub fn refused(d: &Docx, op: Value, tracked: bool, who: &str) -> String {
    let op: Op = serde_json::from_value(op).unwrap();
    let mut after = d.clone();
    let e = apply(&mut after, &op, tracked, &sig(who)).unwrap_err();
    assert_eq!(after.document_xml(), d.document_xml(), "un refus ne laisse rien derrière lui : {e}");
    e.0
}

/// Suivis du corps (la fixture en garde un dans une note).
pub fn changes(d: &mut Docx) -> Vec<Change> {
    d.model().unwrap().changes.into_iter().filter(|c| c.paragraph.as_deref().is_none_or(|p| !p.contains('.'))).collect()
}

/// Texte, équations, style et allure de chaque paragraphe : ce qu'on voit de
/// la page.
pub fn page(d: &mut Docx) -> Vec<Value> {
    let maths = |p: &atelier_docx::model::Para| p.segments.iter().filter(|s| s.latex.is_some()).map(|s| json!([s.latex, s.display])).collect::<Vec<_>>();
    d.model().unwrap().paragraphs.iter().map(|p| json!([p.text, maths(p), p.style, p.look, p.cell, p.num.as_ref().map(|n| &n.label)])).collect()
}

/// Tous les suivis que dit une réponse.
pub fn told(r: &Value) -> Vec<u32> {
    let ids = |v: &Value| v.as_array().unwrap().iter().map(|id| id.as_u64().unwrap() as u32).collect::<Vec<_>>();
    match r {
        Value::Object(o) => o.iter().flat_map(|(k, v)| if k == "changes" { ids(v) } else { told(v) }).collect(),
        Value::Array(a) => a.iter().flat_map(told).collect(),
        _ => Vec::new(),
    }
}

/// Le document après `op`, sans suivi puis en suivi, avec chaque réponse. En
/// suivi, accepter donne la même page que sans lui, et refuser celle de départ,
/// d'un coup ou un suivi à la fois ; rien que Word refuserait.
pub fn both_ways(start: &Docx, op: &Value) -> [(Docx, Value); 2] {
    let start = &mut start.clone();
    let before = problems(start).unwrap();
    let was: Vec<u32> = changes(start).iter().map(|c| c.id).collect();
    let [mut plain, mut tracked] = [false, true].map(|tracked| {
        let mut d = start.clone();
        let r = play(&mut d, op.clone(), tracked, "Thierry");
        assert_eq!(problems(&mut d).unwrap(), before, "{op}");
        (d, r)
    });
    assert_eq!((told(&plain.1), changes(&mut plain.0).len()), (vec![], was.len()), "{op}");
    let mut mine: Vec<u32> = changes(&mut tracked.0).iter().map(|c| c.id).filter(|id| !was.contains(id)).collect();
    mine.sort_unstable();
    let mut said = told(&tracked.1);
    said.sort_unstable();
    assert_eq!(said, mine, "la réponse dit tous les suivis posés : {op}");
    let settle = |ops: Vec<Value>| {
        let mut d = tracked.0.clone();
        for op in ops {
            if op["id"].is_null() || changes(&mut d).iter().any(|c| op["id"] == json!(c.id)) {
                play(&mut d, op, true, "Marie Roy");
            }
        }
        assert_eq!((changes(&mut d).len(), problems(&mut d).unwrap()), (was.len(), before.clone()));
        d
    };
    let each = |decision: &str| mine.iter().map(|id| json!({"op": decision, "id": id})).collect::<Vec<_>>();
    let mut yes = vec![settle(each("accept"))];
    let mut no = vec![settle(each("reject"))];
    if was.is_empty() {
        yes.push(settle(vec![json!({"op": "accept_all"})]));
        no.push(settle(vec![json!({"op": "reject_all"})]));
    }
    for mut d in yes {
        assert_eq!(page(&mut d), page(&mut plain.0), "accepter donne la même page que sans suivi : {op}");
    }
    for mut d in no {
        assert_eq!(page(&mut d), page(start), "refuser rend la page de départ : {op}");
    }
    [plain, tracked]
}

/// Tout ce que l'objet a ajouté ne fait qu'un geste, qui s'appelle `name` : un
/// clic le décide, par n'importe lequel de ses suivis.
pub fn one_gesture(d: &Docx, name: &str) {
    let all = changes(&mut d.clone());
    let lead = all.iter().find(|c| c.text == name).unwrap_or_else(|| panic!("{name} : {all:?}"));
    let (mine, rest): (Vec<&Change>, Vec<&Change>) = all.iter().partition(|c| c.group == lead.group);
    assert_eq!(lead.group, Some(lead.id));
    assert!(rest.iter().all(|c| c.kind.ends_with("del")), "{rest:?}");
    for (c, decision) in mine.iter().flat_map(|c| [(c, "accept"), (c, "reject")]) {
        let mut d = d.clone();
        play(&mut d, json!({"op": decision, "id": c.id}), true, "Thierry");
        assert_eq!(changes(&mut d).len(), rest.len(), "{decision} {c:?}");
    }
}
