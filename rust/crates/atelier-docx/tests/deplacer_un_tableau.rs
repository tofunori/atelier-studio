//! Déplacer un tableau avec sa légende, comme on déplace une figure : hors
//! suivi il est coupé puis collé, en suivi il ne laisse qu'un geste, que l'on
//! accepte ou refuse d'un bloc, et qui rend le document tel qu'il était.

mod common;

use atelier_docx::check::problems;
use atelier_docx::ops::{Op, apply};
use atelier_docx::triage::triage;
use atelier_docx::{Docx, Signature};
use common::legende::field;
use common::{build, entries, reopen, sig, with_body, with_body_and};
use serde_json::{Value, json};

fn op(v: Value) -> Op {
    serde_json::from_value(v).unwrap()
}

/// La signature d'un geste fait plus tard que ceux de `sig`.
fn later(author: &str) -> Signature {
    Signature { date: "2026-10-20T09:30:00Z".into(), date_utc: "2026-10-20T13:30:00Z".into(), ..sig(author) }
}

fn text(t: &str) -> String {
    format!("<w:p><w:r><w:t xml:space=\"preserve\">{t}</w:t></w:r></w:p>")
}

fn table(rows: &[&[&str]]) -> String {
    let cols = rows[0].len();
    let grid = "<w:gridCol w:w=\"1500\"/>".repeat(cols);
    let rows: String = rows.iter().map(|r| format!("<w:tr>{}</w:tr>", r.iter().map(|c| format!("<w:tc><w:tcPr><w:tcW w:w=\"1500\" w:type=\"dxa\"/></w:tcPr>{}</w:tc>", if c.is_empty() { "<w:p/>".into() } else { text(c) })).collect::<String>())).collect();
    format!("<w:tbl><w:tblPr><w:tblW w:w=\"0\" w:type=\"auto\"/></w:tblPr><w:tblGrid>{grid}</w:tblGrid>{rows}</w:tbl>")
}

fn masses() -> String {
    table(&[&["Glacier", "Bilan"], &["Peyto", "−1,2"]])
}

/// Légende au style de Word, avec le signet d'un renvoi.
fn caption(n: u32) -> String {
    format!(
        "<w:p><w:pPr><w:pStyle w:val=\"Lgende\"/></w:pPr><w:bookmarkStart w:id=\"5{n}\" w:name=\"_Ref{n}\"/><w:r><w:t xml:space=\"preserve\">Tableau </w:t></w:r>\
         {}<w:bookmarkEnd w:id=\"5{n}\"/><w:r><w:t>. Bilans de masse.</w:t></w:r></w:p>",
        field(r"SEQ Tableau \* ARABIC", &n.to_string())
    )
}

/// Un, Deux, [légende], [tableau de deux lignes], Trois, Quatre : la légende
/// est `p2`, les cellules `p3` à `p6`.
fn sample() -> Docx {
    with_body(&[text("Un."), text("Deux."), caption(1), masses(), text("Trois."), text("Quatre.")])
}

/// Le corps, un tableau par `▦` suivi de ses cellules ; ce qui est barré ne
/// compte plus.
fn body(d: &mut Docx) -> String {
    let m = d.model().unwrap();
    let mut out: Vec<String> = Vec::new();
    let mut last = None;
    for p in &m.paragraphs {
        match p.cell {
            Some([t, ..]) if last == Some(t) => out.last_mut().unwrap().push_str(&format!(" {}", p.text)),
            Some([t, ..]) => {
                last = Some(t);
                out.push(format!("▦ {}", p.text));
            }
            None => {
                last = None;
                out.push(p.text.replace('\u{FFFC}', "▣"));
            }
        }
    }
    out.join("/")
}

/// Suivis du corps (la fixture en garde un dans une note).
fn changes(d: &mut Docx) -> Vec<atelier_docx::model::Change> {
    d.model().unwrap().changes.into_iter().filter(|c| c.paragraph.as_deref().is_some_and(|p| !p.contains('.'))).collect()
}

fn play(d: &mut Docx, v: Value, tracked: bool, s: &Signature) -> Result<Value, String> {
    let before = problems(d).unwrap();
    let r = apply(d, &op(v), tracked, s).map_err(|e| e.0)?;
    *d = reopen(d);
    assert_eq!(problems(d).unwrap(), before, "rien que Word refuserait");
    Ok(r)
}

fn mv(d: &mut Docx, from: &str, to: &str, after: bool, tracked: bool) -> Value {
    play(d, json!({"op": "move_table", "paragraph": from, "to": to, "after": after}), tracked, &later("Thierry")).unwrap()
}

/// Le corps en XML, sans les identifiants de paragraphe (une copie en a des
/// neufs) ni deux écritures d'un paragraphe vide.
fn plain_xml(d: &Docx) -> String {
    let xml = d.document_xml();
    let mut out = String::new();
    let mut rest = &xml[xml.find("<w:body>").unwrap()..];
    while let Some(i) = rest.find(" w14:paraId=\"") {
        out.push_str(&rest[..i]);
        rest = &rest[i + 13..];
        rest = &rest[rest.find('"').unwrap() + 1..];
    }
    (out + rest).replace("<w:p></w:p>", "<w:p/>")
}

/// Après un déplacement fait par `make` : accepté par n'importe lequel de ses
/// suivis, il laisse `moved` ; refusé, le document d'avant, au caractère près.
fn settles(make: &dyn Fn() -> Docx, go: &dyn Fn(&mut Docx) -> Value, moved: &str) {
    let ids: Vec<u32> = go(&mut make())["changes"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap() as u32).collect();
    let start = body(&mut make());
    let pending = changes(&mut make()).len();
    let by_id = ids.iter().flat_map(|id| ["accept", "reject"].map(|k| (k, json!({"op": k, "id": id}))));
    let all = ["accept", "reject"].map(|k| (k, json!({"op": format!("{k}_all"), "author": "Thierry"})));
    for (kind, decision) in by_id.chain(all.into_iter().filter(|_| pending == 0)) {
        let mut d = make();
        go(&mut d);
        play(&mut d, decision.clone(), true, &later("Thierry")).unwrap();
        assert_eq!(body(&mut d), if kind == "accept" { moved } else { &start }, "{decision}");
        assert_eq!(changes(&mut d).len(), pending, "{decision}");
        if kind == "reject" {
            assert_eq!(plain_xml(&d), plain_xml(&make()), "{decision}");
        }
        assert!(!["<w:rPr></w:rPr>", "<w:pPr></w:pPr>", "<w:trPr></w:trPr>"].iter().any(|t| d.document_xml().contains(t)), "{decision}");
    }
}

// ----------------------------------------------------------------- légende

#[test]
fn la_legende_d_un_tableau_est_reperee() {
    let sides = |b: &[String]| -> Vec<Option<&'static str>> { with_body(b).model().unwrap().tables.iter().map(|t| t.caption).collect() };
    let t = masses;
    // Par son style, ou « Tableau N » suivi d'une ponctuation.
    assert_eq!(sides(&[caption(1), t(), text("Un.")]), [Some("above")]);
    assert_eq!(sides(&[text("Tableau 2 – Températures."), t(), text("Un.")]), [Some("above")]);
    assert_eq!(sides(&[text("Un."), t(), text("Table S1: temperatures")]), [Some("below")]);
    // Une phrase, un titre sans numéro, une légende de figure : non.
    assert_eq!(sides(&[text("Tableau 2 montre que la glace fond."), t(), text("Les tableaux 3 et 4.")]), [None]);
    let figure = caption(1).replace("Tableau ", "Figure ");
    assert_eq!(sides(&[figure.clone(), t(), text("Un.")]), [None]);
    // Une planche de figures rangées dans un tableau : « Figure 1 » est sa légende.
    let drawing = {
        let (_, data) = entries(&build("christophe")).into_iter().find(|(n, _)| n == "word/document.xml").unwrap();
        let d = String::from_utf8(data).unwrap();
        let i = d.find("<w:drawing").unwrap();
        d[d[..i].rfind("<w:r>").unwrap()..i + d[i..].find("</w:r>").unwrap() + 6].to_string()
    };
    let plate = table(&[&["a", "b"]]).replacen("<w:r><w:t xml:space=\"preserve\">a</w:t></w:r>", &drawing, 1);
    assert_eq!(sides(&[text("Un."), plate, figure]), [Some("below")]);
    // Quand tableaux et légendes alternent, elles sont au-dessus…
    assert_eq!(sides(&[text("Un."), caption(1), t(), caption(2), t(), text("Deux.")]), [Some("above"), Some("above")]);
    assert_eq!(sides(&[text("Un."), t(), caption(2), t(), text("Deux.")]), [None, Some("above")]);
    // … sauf si la suite commence par un tableau et finit par une légende.
    assert_eq!(sides(&[text("Un."), t(), caption(1), t(), caption(2), text("Deux.")]), [Some("below"), Some("below")]);
}

// -------------------------------------------------------------- hors suivi

#[test]
fn hors_suivi_le_tableau_est_coupe_puis_colle() {
    let mut d = sample();
    let start = d.document_xml().to_string();
    // Pris par n'importe laquelle de ses cellules.
    let r = mv(&mut d, "p5", "p7", true, false);
    assert_eq!(r, json!({"moved": true, "paragraph": "p4", "changes": []}));
    assert_eq!(body(&mut d), "Un./Deux./Trois./Tableau 1. Bilans de masse./▦ Glacier Bilan Peyto −1,2/Quatre.");
    assert!(changes(&mut d).is_empty());
    assert_eq!(mv(&mut d, "p5", "p0", false, false)["paragraph"], "p1");
    assert_eq!(body(&mut d), "Tableau 1. Bilans de masse./▦ Glacier Bilan Peyto −1,2/Un./Deux./Trois./Quatre.");
    assert_eq!(mv(&mut d, "p1", "p6", true, false)["paragraph"], "p3");
    assert_eq!(d.document_xml(), start);

    // Sur place : devant sa légende, après lui, après le paragraphe d'avant.
    let edits = d.edits();
    for (to, after) in [("p2", false), ("p2", true), ("p7", false), ("p1", true)] {
        assert_eq!(apply(&mut d, &op(json!({"op": "move_table", "paragraph": "p3", "to": to, "after": after})), true, &later("Thierry")).unwrap()["moved"], false, "{to} {after}");
    }
    assert_eq!(d.edits(), edits);
    // Par l'identifiant stable d'un paragraphe voisin, comme le panneau.
    assert_eq!(mv(&mut d, "p3", "id:0000A000", false, false)["paragraph"], "p1");
}

#[test]
fn deux_tableaux_ne_se_touchent_jamais() {
    let other = || table(&[&["Autre", "tableau"]]);
    // Deux tableaux séparés par celui qui part, avec ou sans suivi.
    let make = || with_body(&[text("Un."), other(), masses(), other(), text("Deux.")]);
    assert_eq!(make().model().unwrap().tables.len(), 3);
    let mut d = make();
    assert_eq!(mv(&mut d, "p3", "p0", false, false)["paragraph"], "p0");
    assert_eq!(body(&mut d), "▦ Glacier Bilan Peyto −1,2/Un./▦ Autre tableau//▦ Autre tableau/Deux.");
    // Collé contre un autre : une ligne vide entre les deux, qui est du geste.
    let make = || with_body(&[text("Un."), other(), text("Deux."), masses(), text("Trois."), other()]);
    settles(&make, &|d| mv(d, "p4", "p3", false, true), "Un./▦ Autre tableau//▦ Glacier Bilan Peyto −1,2/Deux./Trois./▦ Autre tableau");
    // Un document finit par un paragraphe.
    let make = || with_body(&[masses(), text("Un."), text("Deux.")]);
    settles(&make, &|d| mv(d, "p0", "p5", true, true), "Un./Deux./▦ Glacier Bilan Peyto −1,2/");
}

// --------------------------------------------------------------- en suivi

#[test]
fn en_suivi_le_deplacement_est_un_seul_geste() {
    let mut d = sample();
    let r = mv(&mut d, "p3", "p0", false, true);
    assert_eq!((r["moved"].clone(), r["paragraph"].clone()), (json!(true), json!("p1")));
    let ids: Vec<u32> = r["changes"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap() as u32).collect();
    // La légende puis le tableau : barrés à l'ancienne place, ajoutés à la nouvelle.
    assert_eq!(body(&mut d), "Tableau 1. Bilans de masse./▦ Glacier Bilan Peyto −1,2/Un./Deux.//▦    /Trois./Quatre.");
    let all = changes(&mut d);
    let mut kinds: Vec<&str> = all.iter().map(|c| c.kind.as_str()).collect();
    kinds.sort_unstable();
    assert_eq!(kinds, ["del", "del", "ins", "ins", "paragraph-del", "paragraph-del", "paragraph-ins", "paragraph-ins", "row-del", "row-ins"]);
    assert_eq!(all.len(), ids.len());
    // Un seul geste, porté par le texte du tableau à sa nouvelle place.
    let lead = all[0].group.unwrap();
    assert!(all.iter().all(|c| c.group == Some(lead) && ids.contains(&c.id)), "{all:?}");
    let head = all.iter().find(|c| c.id == lead).unwrap();
    assert_eq!((head.kind.as_str(), head.text.as_str(), head.paragraph.as_deref()), ("ins", "tableau déplacé", Some("p1")));
    // Un suivi pour toutes les lignes d'une place : chacune le cite.
    let of = |kind: &str| all.iter().find(|c| c.kind == kind).map(|c| c.id);
    let rows: Vec<_> = d.model().unwrap().tables.iter().map(|t| t.rows.iter().map(|r| r.rev).collect::<Vec<_>>()).collect();
    assert_eq!(rows, [vec![of("row-ins"); 2], vec![of("row-del"); 2]]);
    // Le signet du renvoi suit la copie neuve.
    let xml = d.document_xml();
    assert_eq!(xml.matches("w:name=\"_Ref1\"").count(), 1);
    assert!(xml.find("w:name=\"_Ref1\"").unwrap() < xml.find("<w:del ").unwrap());

    // Une seule fiche au tri, et une seule ligne pour l'agent.
    let t = triage(&d.model().unwrap());
    let items: Vec<_> = t.groups.iter().flat_map(|g| g.items.iter().map(move |i| (g.key, i))).filter(|(_, i)| i.author == "Thierry").collect();
    assert_eq!(items.len(), 1);
    assert_eq!((items[0].0, items[0].1.kind, items[0].1.before.as_str(), items[0].1.after.as_str()), ("fond", "déplacement", "", "Tableau 1. Bilans de masse. · Glacier · Bilan · Peyto · −1,2"));
    assert_eq!(items[0].1.ids.len(), 10);
    let read = atelier_docx::ops::outline(&d.model().unwrap(), 0, None, 100_000);
    assert_eq!(read.lines().filter(|l| l.contains("tableau déplacé")).count(), 1, "{read}");
}

#[test]
fn accepter_ou_refuser_regle_tout_le_geste() {
    let moved = "Tableau 1. Bilans de masse./▦ Glacier Bilan Peyto −1,2/Un./Deux./Trois./Quatre.";
    settles(&sample, &|d| mv(d, "p3", "p0", false, true), moved);
    settles(&sample, &|d| mv(d, "p4", "p7", true, true), "Un./Deux./Trois./Tableau 1. Bilans de masse./▦ Glacier Bilan Peyto −1,2/Quatre.");
    // Légende au-dessous.
    let make = || with_body(&[text("Un."), masses(), caption(1), text("Deux.")]);
    settles(&make, &|d| mv(d, "p1", "p6", true, true), "Un./Deux./▦ Glacier Bilan Peyto −1,2/Tableau 1. Bilans de masse.");
    // Sans légende, et sans texte du tout.
    let make = || with_body(&[text("Un."), table(&[&["", ""], &["", ""]]), text("Deux."), text("Trois.")]);
    settles(&make, &|d| mv(d, "p1", "p6", false, true), "Un./Deux./▦    /Trois.");
}

#[test]
fn cellules_fusionnees_largeurs_et_bordures_suivent() {
    let merged = concat!(
        "<w:tbl><w:tblPr><w:tblStyle w:val=\"Grilledutableau\"/><w:tblW w:w=\"0\" w:type=\"auto\"/></w:tblPr><w:tblGrid><w:gridCol w:w=\"1000\"/><w:gridCol w:w=\"2000\"/><w:gridCol w:w=\"3000\"/></w:tblGrid>",
        "<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:tcW w:w=\"1000\" w:type=\"dxa\"/><w:vMerge w:val=\"restart\"/></w:tcPr><w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc>",
        "<w:tc><w:tcPr><w:tcW w:w=\"5000\" w:type=\"dxa\"/><w:gridSpan w:val=\"2\"/><w:tcBorders><w:bottom w:val=\"single\" w:sz=\"12\" w:space=\"0\" w:color=\"auto\"/></w:tcBorders></w:tcPr><w:p><w:r><w:t>b</w:t></w:r></w:p></w:tc></w:tr>",
        "<w:tr><w:tc><w:tcPr><w:tcW w:w=\"1000\" w:type=\"dxa\"/><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:tcPr><w:tcW w:w=\"2000\" w:type=\"dxa\"/></w:tcPr><w:p><w:r><w:t>c</w:t></w:r></w:p></w:tc>",
        "<w:tc><w:tcPr><w:tcW w:w=\"3000\" w:type=\"dxa\"/></w:tcPr><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>d</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
    );
    let make = || with_body(&[text("Un."), caption(1), merged.to_string(), text("Deux.")]);
    let before = make().model().unwrap().tables[0].clone();
    settles(&make, &|d| mv(d, "p3", "p0", false, true), "Tableau 1. Bilans de masse./▦ a b  c d/Un./Deux.");
    let mut d = make();
    mv(&mut d, "p3", "p0", false, true);
    // La même forme aux deux places ; seul le suivi de leurs lignes diffère.
    let mut both = d.model().unwrap().tables;
    both.iter_mut().flat_map(|t| &mut t.rows).for_each(|r| r.rev = None);
    assert_eq!(both, [before.clone(), atelier_docx::tables::Table { caption: None, ..before }]);
}

// --------------------------------------------------- d'autres suivis avec

#[test]
fn ce_qui_attendait_deja_suit_la_copie_neuve() {
    // Une frappe, un mot barré et un gras de Thierry, la veille.
    let make = || {
        let mut d = sample();
        play(&mut d, json!({"op": "insert", "paragraph": "p5", "at": 5, "with": " (Alberta)"}), true, &sig("Thierry")).unwrap();
        play(&mut d, json!({"op": "replace_range", "paragraph": "p4", "start": 0, "end": 2, "with": ""}), true, &sig("Thierry")).unwrap();
        play(&mut d, json!({"op": "format_range", "paragraph": "p3", "start": 0, "end": 4, "props": {"bold": true}}), true, &sig("Thierry")).unwrap();
        play(&mut d, json!({"op": "replace", "paragraph": "p2", "find": "Bilans", "with": "Pertes"}), true, &sig("Thierry")).unwrap();
        d
    };
    let pending = changes(&mut make());
    assert!(pending.len() >= 3, "{pending:?}");
    let mut d = make();
    let r = mv(&mut d, "p3", "p0", false, true);
    let ids: Vec<u32> = r["changes"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap() as u32).collect();
    // Ils attendent toujours, hors du geste, une seule fois.
    let all = changes(&mut d);
    let still: Vec<_> = all.iter().filter(|c| !ids.contains(&c.id)).collect();
    assert_eq!(still.len(), pending.len());
    assert!(still.iter().all(|c| c.group.is_none()), "{still:?}");
    assert!(all.iter().filter(|c| ids.contains(&c.id)).all(|c| c.group.is_some()), "{all:?}");
    let start = body(&mut make());
    let at = start.find("Tableau 1").unwrap();
    let end = start.find("/Trois").unwrap();
    let moved = format!("{}/{}{}", &start[at..end], &start[..at - 1], &start[end..]);
    settles(&make, &|d| mv(d, "p3", "p0", false, true), &moved);
}

#[test]
fn ce_qu_un_autre_a_en_attente_se_regle_d_abord() {
    let mut d = sample();
    play(&mut d, json!({"op": "insert", "paragraph": "p5", "at": 5, "with": " (Alberta)"}), true, &sig("Christophe")).unwrap();
    let e = play(&mut d, json!({"op": "move_table", "paragraph": "p3", "to": "p0"}), true, &later("Thierry")).unwrap_err();
    assert!(e.contains("ce tableau ou sa légende porte des modifications en attente"), "{e}");
    // Hors suivi, il part avec elles.
    let n = changes(&mut d).len();
    mv(&mut d, "p3", "p0", false, false);
    assert_eq!(changes(&mut d).len(), n);
    assert!(body(&mut d).starts_with("Tableau 1. Bilans de masse./▦ Glacier Bilan Peyto (Alberta) −1,2/Un."));

    // Une ligne qu'il a lui-même ajoutée ne se recopie pas non plus.
    let mut d = sample();
    play(&mut d, json!({"op": "insert_row", "paragraph": "p5"}), true, &sig("Thierry")).unwrap();
    let e = play(&mut d, json!({"op": "move_table", "paragraph": "p3", "to": "p0"}), true, &later("Thierry")).unwrap_err();
    assert!(e.contains("en attente"), "{e}");
    // Une note appelée dans une cellule.
    let noted = masses().replacen("<w:r><w:t xml:space=\"preserve\">Peyto</w:t></w:r>", "<w:r><w:footnoteReference w:id=\"1\"/></w:r>", 1);
    let mut d = with_body(&[text("Un."), noted, text("Deux.")]);
    let e = play(&mut d, json!({"op": "move_table", "paragraph": "p1", "to": "p0"}), true, &later("Thierry")).unwrap_err();
    assert!(e.contains("note"), "{e}");
}

#[test]
fn deplace_deux_fois_il_ne_laisse_qu_un_geste() {
    let mut d = sample();
    let first = mv(&mut d, "p3", "p0", false, true);
    // Son propre ajout se déplace tel quel : pas de nouveau suivi.
    let second = mv(&mut d, "p1", "p12", true, true);
    assert_eq!(second["changes"], json!([]));
    assert_eq!(body(&mut d), "Un./Deux.//▦    /Trois./Tableau 1. Bilans de masse./▦ Glacier Bilan Peyto −1,2/Quatre.");
    let all = changes(&mut d);
    assert_eq!(all.len(), first["changes"].as_array().unwrap().len());
    let lead = all[0].group.unwrap();
    assert!(all.iter().all(|c| c.group == Some(lead)));
    play(&mut d, json!({"op": "reject", "id": lead}), true, &later("Thierry")).unwrap();
    assert_eq!(plain_xml(&d), plain_xml(&sample()));
}

#[test]
fn une_retouche_du_tableau_deplace_garde_le_traitement_general() {
    let mut d = sample();
    let lead = {
        mv(&mut d, "p3", "p0", false, true);
        changes(&mut d)[0].group.unwrap()
    };
    // Claude corrige une cellule à sa nouvelle place : sa retouche reste à lui.
    play(&mut d, json!({"op": "replace", "paragraph": "p3", "find": "Peyto", "with": "Athabasca"}), true, &later("Claude")).unwrap();
    let all = changes(&mut d);
    assert!(all.iter().all(|c| (c.author == "Claude") == c.group.is_none()), "{all:?}");
    play(&mut d, json!({"op": "accept", "id": lead}), true, &later("Thierry")).unwrap();
    assert!(changes(&mut d).iter().all(|c| c.author == "Claude"));
    assert_eq!(body(&mut d), "Tableau 1. Bilans de masse./▦ Glacier Bilan Athabasca −1,2/Un./Deux./Trois./Quatre.");
}

#[test]
fn le_geste_se_reconnait_apres_un_passage_par_word() {
    let mut d = sample();
    mv(&mut d, "p3", "p7", true, true);
    // Word renumérote les suivis à l'enregistrement, un identifiant par
    // élément, et arrondit leur date à la minute.
    let mut xml = String::new();
    for (k, piece) in d.document_xml().split("w:id=\"").enumerate() {
        let tracked = xml.ends_with("<w:ins ") || xml.ends_with("<w:del ");
        let rest = if tracked { &piece[piece.find('"').unwrap()..] } else { piece };
        xml.push_str(&if k == 0 { piece.to_string() } else if tracked { format!("w:id=\"{}{rest}", 900 + k) } else { format!("w:id=\"{rest}") });
    }
    let mut d = with_xml(&d, &xml);
    let all = changes(&mut d);
    assert!(all.len() > 10, "{}", all.len());
    let lead = all[0].group.expect("geste reconnu");
    assert!(all.iter().all(|c| c.group == Some(lead)), "{all:?}");
    play(&mut d, json!({"op": "reject", "id": lead}), true, &later("Thierry")).unwrap();
    assert_eq!(plain_xml(&d), plain_xml(&sample()));
}

fn with_xml(d: &Docx, xml: &str) -> Docx {
    use std::io::Write;
    let mut out = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, data) in entries(&d.to_bytes().unwrap()) {
        out.start_file(name.as_str(), zip::write::SimpleFileOptions::default()).unwrap();
        out.write_all(if name == "word/document.xml" { xml.as_bytes() } else { &data }).unwrap();
    }
    Docx::from_bytes(out.finish().unwrap().into_inner()).unwrap()
}

#[test]
fn plusieurs_deplacements_se_reglent_ensemble() {
    // Trois tableaux semblables, chacun sa légende ; les deux premiers partent
    // à la fin, au même instant (un lot de l'agent), l'un contre l'autre.
    let make = || with_body(&[text("Un."), caption(1), masses(), caption(2), table(&[&["Glacier", "Bilan"], &["Athabasca", "−0,8"]]), text("Deux."), text("Trois.")]);
    let go = |d: &mut Docx| {
        mv(d, "p2", "p12", true, true);
        let second = d.model().unwrap().paragraphs.iter().position(|p| p.text == "Athabasca").unwrap();
        let last = d.model().unwrap().paragraphs.len() - 1;
        mv(d, &format!("p{second}"), &format!("p{last}"), true, true);
    };
    let mut d = make();
    go(&mut d);
    let all = changes(&mut d);
    let mut groups: Vec<u32> = all.iter().map(|c| c.group.unwrap()).collect();
    groups.sort_unstable();
    groups.dedup();
    assert_eq!(groups.len(), 2, "{all:?}");
    let start = body(&mut make());
    for (decision, end) in [
        ("reject_all", start.as_str()),
        ("accept_all", "Un./Deux./Trois./Tableau 1. Bilans de masse./▦ Glacier Bilan Peyto −1,2//Tableau 2. Bilans de masse./▦ Glacier Bilan Athabasca −0,8/"),
    ] {
        let mut d = make();
        go(&mut d);
        play(&mut d, json!({"op": decision, "author": "Thierry"}), true, &later("Thierry")).unwrap();
        assert_eq!(body(&mut d).trim_end_matches('/'), end.trim_end_matches('/'), "{decision}");
        assert!(changes(&mut d).is_empty());
    }
    // Un seul des deux refusé : l'autre reste déplacé, avec sa légende.
    let mut d = make();
    go(&mut d);
    play(&mut d, json!({"op": "reject", "id": groups[0]}), true, &later("Thierry")).unwrap();
    let left = changes(&mut d);
    assert!(left.iter().all(|c| c.group == Some(groups[1])), "{left:?}");
    play(&mut d, json!({"op": "reject", "id": groups[1]}), true, &later("Thierry")).unwrap();
    assert_eq!(plain_xml(&d), plain_xml(&make()));
}

// ---------------------------------------------------- commentaires, limites

#[test]
fn les_commentaires_suivent_ou_restent() {
    // Le commentaire 1 va de « Un. » à la légende ; le 2 tient dans une cellule.
    let first = "<w:p><w:commentRangeStart w:id=\"1\"/><w:r><w:t>Un.</w:t></w:r></w:p>".to_string();
    let cap = caption(1).replace("</w:p>", "<w:commentRangeEnd w:id=\"1\"/><w:r><w:commentReference w:id=\"1\"/></w:r></w:p>");
    let noted = masses().replacen(
        "<w:r><w:t xml:space=\"preserve\">Peyto</w:t></w:r>",
        "<w:commentRangeStart w:id=\"2\"/><w:r><w:t>Peyto</w:t></w:r><w:commentRangeEnd w:id=\"2\"/><w:r><w:commentReference w:id=\"2\"/></w:r>",
        1,
    );
    let make = || with_body(&[first.clone(), cap.clone(), noted.clone(), text("Deux."), text("Trois.")]);
    let at = |d: &mut Docx, id: u32| d.model().unwrap().comments.iter().find(|c| c.id == id).unwrap().paragraph.clone().unwrap();
    let mut d = make();
    assert_eq!((at(&mut d, 1).as_str(), at(&mut d, 2).as_str()), ("p0", "p4"));
    mv(&mut d, "p2", "p6", true, true);
    assert_eq!((at(&mut d, 1).as_str(), at(&mut d, 2).as_str()), ("p0", "p10"));
    let lead = changes(&mut d)[0].group.unwrap();
    play(&mut d, json!({"op": "reject", "id": lead}), true, &later("Thierry")).unwrap();
    assert_eq!(plain_xml(&d), plain_xml(&make()));
    let e = play(&mut make(), json!({"op": "move_table", "paragraph": "p2", "to": "p6", "after": true}), false, &later("Thierry")).unwrap_err();
    assert!(e.contains("commentaire") && e.contains("ce tableau"), "{e}");
}

#[test]
fn un_tableau_reste_dans_son_conteneur() {
    let inner = table(&[&["x", "y"]]);
    let outer = masses().replacen(&text("−1,2"), &format!("{}{inner}{}", text("Avant."), text("Après.")), 1);
    let make = || with_body(&[text("Un."), outer.clone(), text("Deux.")]);
    let texts = |d: &mut Docx| d.model().unwrap().paragraphs.iter().map(|p| p.text.clone()).collect::<Vec<_>>().join("/");
    assert_eq!(texts(&mut make()), "Un./Glacier/Bilan/Peyto/Avant./x/y/Après./Deux.");
    // Emboîté, il se déplace dans sa cellule ; vers le corps, c'est le grand qui part.
    let mut d = make();
    mv(&mut d, "p5", "p7", true, false);
    assert_eq!(texts(&mut d), "Un./Glacier/Bilan/Peyto/Avant./Après./x/y//Deux.");
    let mut d = make();
    mv(&mut d, "p5", "p0", false, true);
    assert!(texts(&mut d).starts_with("Glacier/Bilan/Peyto/Avant./x/y/Après./Un./"));
    let lead = changes(&mut d)[0].group.unwrap();
    assert!(changes(&mut d).iter().all(|c| c.group == Some(lead)));
    play(&mut d, json!({"op": "reject", "id": lead}), true, &later("Thierry")).unwrap();
    assert_eq!(plain_xml(&d), plain_xml(&make()));

    // Ailleurs que dans un tableau, ou vers la cellule d'un autre : refusé.
    let mut d = with_body(&[text("Un."), masses(), text("Deux."), masses(), text("Trois.")]);
    let e = play(&mut d, json!({"op": "move_table", "paragraph": "p0", "to": "p5"}), true, &later("Thierry")).unwrap_err();
    assert!(e.contains("n'est pas dans un tableau"), "{e}");
    let e = play(&mut d, json!({"op": "move_table", "paragraph": "p1", "to": "p6"}), true, &later("Thierry")).unwrap_err();
    assert!(e.contains("reste dans son conteneur"), "{e}");
}

#[test]
fn une_ligne_barree_ailleurs_n_est_pas_un_deplacement() {
    // Un tableau supprimé et un autre, neuf et vide, au même instant : deux gestes.
    let mut d = with_body(&[text("Un."), masses(), text("Deux."), text("Trois.")]);
    play(&mut d, json!({"op": "delete_table", "paragraph": "p1"}), true, &later("Thierry")).unwrap();
    play(&mut d, json!({"op": "insert_table", "paragraph": "p6", "at": 0, "rows": 2, "cols": 2}), true, &later("Thierry")).unwrap();
    let all = changes(&mut d);
    assert!(all.iter().all(|c| c.text != "tableau déplacé"), "{all:?}");
    let mut groups: Vec<_> = all.iter().filter_map(|c| c.group).collect();
    groups.sort_unstable();
    groups.dedup();
    assert_eq!(groups.len(), 2);
    // Le style de légende compte aussi quand il se nomme en anglais.
    let styles = "<?xml version=\"1.0\"?><w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:style w:type=\"paragraph\" w:styleId=\"Leg\"><w:name w:val=\"caption\"/></w:style></w:styles>";
    let cap = "<w:p><w:pPr><w:pStyle w:val=\"Leg\"/></w:pPr><w:r><w:t>Bilans de masse</w:t></w:r></w:p>".to_string();
    let mut d = with_body_and(&[cap, masses(), text("Un.")], &[("word/styles.xml", styles)]);
    assert_eq!(d.model().unwrap().tables[0].caption, Some("above"));
}
