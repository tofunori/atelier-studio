//! Ce qu'une version a changé, montré dans son propre texte : mots, phrases,
//! paragraphes, rangées, figures, notes, mise en forme ; et de qui. Le résultat
//! se relit des deux côtés : sans ce qui est venu, c'est le texte d'avant ;
//! sans ce qui est parti, celui d'après.

mod common;

use atelier_docx::compare::{self, Side, State, Voice};
use atelier_docx::model::{DocModel, Para, Segment};
use atelier_docx::ops::{Op, apply};
use atelier_docx::Docx;
use common::*;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

// ------------------------------------------------------------------- outils

fn p(text: &str) -> String {
    format!(r#"<w:p><w:r><w:t xml:space="preserve">{text}</w:t></w:r></w:p>"#)
}

/// Une cellule par morceau, une rangée par chaîne : `"Zone|Albédo"`.
fn table(rows: &[&str]) -> String {
    let row = |r: &&str| format!("<w:tr>{}</w:tr>", r.split('|').map(|c| format!("<w:tc><w:p><w:r><w:t>{c}</w:t></w:r></w:p></w:tc>")).collect::<String>());
    format!("<w:tbl><w:tblPr/><w:tblGrid/>{}</w:tbl>", rows.iter().map(row).collect::<String>())
}

fn doc(body: &[String]) -> Docx {
    with_body(body)
}

fn compared_by(old: &mut Docx, new: &mut Docx, voice: Voice) -> DocModel {
    let (a, b) = (State::read(old).unwrap(), State::read(new).unwrap());
    let old = Side { state: &a, rev: "avant", live: Some(&b) };
    let new = Side { state: &b, rev: "après", live: Some(&b) };
    compare::between(&old, &new, voice)
}

fn compared(old: &mut Docx, new: &mut Docx) -> DocModel {
    compared_by(old, new, Voice { who: "Thierry", alone: true, agents: &BTreeMap::new() })
}

fn between(old: &[String], new: &[String]) -> DocModel {
    compared(&mut doc(old), &mut doc(new))
}

fn gone(s: &Segment) -> bool {
    matches!(s.rev, Some("del" | "moveFrom"))
}

/// Un paragraphe par ligne : `[-parti-]`, `{+venu+}` ; en tête, `-` ou `+`
/// pour un paragraphe entier, et sa cellule.
fn show(m: &DocModel) -> String {
    let line = |p: &Para| {
        let mut out = String::new();
        if let Some([t, r, c]) = p.cell {
            out += &format!("{t}.{r}.{c} ");
        }
        out += if p.no_read { "- " } else if p.no_original { "+ " } else { "" };
        for s in &p.segments {
            let text = match (&s.media, s.kind) {
                (Some(rel), _) => format!("<{rel}>"),
                (_, "object") => format!("<{} {}>", s.label.as_deref().unwrap_or(""), s.text),
                (_, "break") => "/".into(),
                _ => s.text.clone(),
            };
            out += &match s.rev {
                _ if p.no_read || p.no_original => text,
                Some("del") => format!("[-{text}-]"),
                Some(_) => format!("{{+{text}+}}"),
                None => text,
            };
        }
        out
    };
    m.paragraphs.iter().chain(m.notes.iter().flat_map(|n| &n.paragraphs)).map(line).collect::<Vec<_>>().join("\n")
}

fn kinds(m: &DocModel) -> Vec<&str> {
    m.changes.iter().map(|c| c.kind.as_str()).collect()
}

/// Le même texte, sans regarder les autres parties du document d'essai.
fn body(m: &DocModel) -> String {
    show(&DocModel { notes: Vec::new(), ..m.clone() })
}

// --------------------------------------------------------- mots et paragraphes

#[test]
fn un_mot_remplace_se_lit_a_sa_place() {
    let m = between(&[p("Le glacier a perdu 3,5 m cette année.")], &[p("Le glacier a perdu 4,1 m cette année.")]);
    assert_eq!(body(&m), "Le glacier a perdu [-3,5-]{+4,1+} m cette année.");
    assert_eq!(kinds(&m), ["edit"]);
    assert_eq!((m.changes[0].text.as_str(), m.changes[0].author.as_str(), m.changes[0].paragraph.as_deref()), ("4,1", "Thierry", Some("p0")));
    let ids: Vec<_> = m.paragraphs[0].segments.iter().filter_map(|s| s.change).collect();
    assert_eq!(ids, [1, 1], "l'ancien et le nouveau vont ensemble");
}

#[test]
fn rien_n_a_change_rien_n_est_marque() {
    let same = [p("Un paragraphe."), table(&["Zone|Albédo", "Z1|0,41"]), p("Un autre.")];
    let m = between(&same, &same);
    assert!(m.changes.is_empty(), "{:?}", m.changes);
    assert_eq!(body(&m), "Un paragraphe.\n0.0.0 Zone\n0.0.1 Albédo\n0.1.0 Z1\n0.1.1 0,41\nUn autre.");
}

#[test]
fn une_phrase_reecrite_ne_se_lit_pas_en_miettes() {
    let m = between(&[p("L'albédo baisse. Les feux sont un facteur possible de cette baisse. La suite vient.")], &[p("L'albédo baisse. Nous ne savons pas encore pourquoi. La suite vient.")]);
    assert_eq!(body(&m), "L'albédo baisse. [-Les feux sont un facteur possible de cette baisse-]{+Nous ne savons pas encore pourquoi+}. La suite vient.");
    assert_eq!(kinds(&m), ["edit"]);
    // Deux retouches éloignées restent deux retouches.
    let m = between(&[p("La baisse de 3 à 5 % est nette.")], &[p("La baisse de 4 à 6 % est nette.")]);
    assert_eq!(body(&m), "La baisse de [-3-]{+4+} à [-5-]{+6+} % est nette.");
    assert_eq!(kinds(&m), ["edit", "edit"]);
}

#[test]
fn des_paragraphes_colles_ou_retires_d_un_coup_sont_un_seul_changement() {
    let (a, b, c, d) = (p("Le premier paragraphe."), p("Une idée neuve."), p("Et une autre encore."), p("Le dernier paragraphe."));
    let m = between(&[a.clone(), d.clone()], &[a.clone(), b.clone(), c.clone(), d.clone()]);
    assert_eq!(body(&m), "Le premier paragraphe.\n+ Une idée neuve.\n+ Et une autre encore.\nLe dernier paragraphe.");
    assert_eq!(kinds(&m), ["ins"]);
    let m = between(&[a.clone(), b.clone(), c.clone(), d.clone()], &[a.clone(), d.clone()]);
    assert_eq!(body(&m), "Le premier paragraphe.\n- Une idée neuve.\n- Et une autre encore.\nLe dernier paragraphe.");
    assert_eq!(kinds(&m), ["del"]);
    assert!(m.paragraphs[1].mark_change.is_some() && m.paragraphs[1].text.is_empty(), "parti : rien à lire");
    // Un paragraphe entre les deux : deux endroits, deux changements.
    let m = between(&[a.clone(), d.clone()], &[b.clone(), a, c.clone(), d]);
    assert_eq!(kinds(&m), ["ins", "ins"]);
}

#[test]
fn couper_ou_joindre_un_paragraphe_ne_change_qu_un_endroit() {
    let (whole, a, b) = (p("Les pixels retenus sont purs. Leur nombre reste faible en juin."), p("Les pixels retenus sont purs."), p("Leur nombre reste faible en juin."));
    let m = between(&[whole.clone()], &[a.clone(), b.clone()]);
    assert_eq!(body(&m), "Les pixels retenus sont purs.[- Leur nombre reste faible en juin.-]\n+ Leur nombre reste faible en juin.");
    assert_eq!(m.changes.len(), 1);
    let m = between(&[a, b], &[whole]);
    assert_eq!(m.changes.len(), 1, "{}", body(&m));
}

#[test]
fn un_titre_reecrit_reste_un_titre_une_figure_ne_devient_pas_un_texte() {
    let m = between(&[p("Résultats"), p("Le corps du texte ne bouge pas.")], &[p("Discussion"), p("Le corps du texte ne bouge pas.")]);
    assert_eq!(body(&m), "[-Résultats-]{+Discussion+}\nLe corps du texte ne bouge pas.");
}

#[test]
fn un_mot_mis_en_gras_au_milieu_d_un_autre_se_compare_quand_meme() {
    let bold = r#"<w:p><w:r><w:t>La gla</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">ce fond </w:t></w:r><w:r><w:t>vite.</w:t></w:r></w:p>"#.to_string();
    let m = between(&[p("La glace fond vite.")], std::slice::from_ref(&bold));
    assert_eq!(body(&m), "La glace fond vite.");
    assert_eq!((kinds(&m), m.changes[0].text.as_str()), (vec!["format"], "glace fond "), "seuls les mots touchés");
    let m = between(&[bold], &[p("La neige fond vite.")]);
    assert_eq!(body(&m), "La [-gla-][-ce-]{+neige+} fond vite.", "le mot parti garde son gras");
    assert_eq!(kinds(&m), ["edit", "format"]);
}

// ------------------------------------------------------------------ tableaux

#[test]
fn les_rangees_et_les_cellules_se_retrouvent() {
    let old = table(&["Zone|Albédo", "Z1|0,41", "Z2|0,52", "Z3|0,38"]);
    let m = between(std::slice::from_ref(&old), &[table(&["Zone|Albédo", "Z1|0,41", "Z1b|0,47", "Z2|0,55", "Z3|0,38"])]);
    assert_eq!(body(&m), "0.0.0 Zone\n0.0.1 Albédo\n0.1.0 Z1\n0.1.1 0,41\n0.2.0 + Z1b\n0.2.1 + 0,47\n0.3.0 Z2\n0.3.1 [-0,52-]{+0,55+}\n0.4.0 Z3\n0.4.1 0,38");
    assert_eq!(kinds(&m), ["ins", "edit"], "la rangée, puis la cellule");
    let m = between(std::slice::from_ref(&old), &[table(&["Zone|Albédo", "Z3|0,38"])]);
    assert_eq!(body(&m), "0.0.0 Zone\n0.0.1 Albédo\n0.1.0 - Z1\n0.1.1 - 0,41\n0.2.0 - Z2\n0.2.1 - 0,52\n0.3.0 Z3\n0.3.1 0,38");
    assert_eq!(kinds(&m), ["del"], "deux rangées retirées d'un coup");
}

#[test]
fn une_colonne_partie_se_lit_barree_dans_sa_voisine() {
    let m = between(&[table(&["Zone|Année|Albédo", "Z1|2019|0,41"])], &[table(&["Zone|Albédo", "Z1|0,41"])]);
    assert_eq!(body(&m), "0.0.0 Zone\n0.0.0 - Année\n0.0.1 Albédo\n0.1.0 Z1\n0.1.0 - 2019\n0.1.1 0,41");
    let m = between(&[table(&["Zone|Albédo", "Z1|0,41"])], &[table(&["Zone|Année|Albédo", "Z1|2019|0,41"])]);
    assert_eq!(body(&m), "0.0.0 Zone\n0.0.1 + Année\n0.0.2 Albédo\n0.1.0 Z1\n0.1.1 + 2019\n0.1.2 0,41");
}

#[test]
fn un_tableau_entier_vient_ou_part() {
    let (a, b, t) = (p("Avant le tableau."), p("Après le tableau."), table(&["Zone|Albédo", "Z1|0,41"]));
    let m = between(&[a.clone(), b.clone()], &[a.clone(), t.clone(), b.clone()]);
    assert_eq!(kinds(&m), ["ins"]);
    assert!(m.paragraphs[1..5].iter().all(|p| p.no_original && p.cell.is_some()));
    let other = table(&["Mois|Fonte", "Juin|1,2"]);
    let m = between(&[a.clone(), t.clone(), b.clone()], &[a.clone(), other.clone(), t, b]);
    assert_eq!(kinds(&m), ["ins"], "le tableau d'avant est resté : {}", body(&m));
}

/// Les cellules d'une rangée, en colonnes et en rangées : `"2 1/3 1/0"`.
fn grid(m: &DocModel, t: usize) -> Vec<String> {
    let cell = |c: &atelier_docx::tables::Cell| if c.rows == 1 { c.cols.to_string() } else { format!("{}/{}", c.cols, c.rows) };
    m.tables[t].rows.iter().map(|r| r.cells.iter().map(cell).collect::<Vec<_>>().join(" ")).collect()
}

/// Chaque paragraphe a sa cellule, chaque rangée tient dans la grille, et une
/// cellule qui en couvre d'autres les trouve dessous.
fn sound(m: &DocModel) {
    for p in &m.paragraphs {
        let Some([t, r, c]) = p.cell.map(|c| c.map(|v| v as usize)) else { continue };
        assert!(m.tables.get(t).and_then(|t| t.rows.get(r)).is_some_and(|r| c < r.cells.len()), "{} dans {t}.{r}.{c}", p.id);
    }
    for t in &m.tables {
        let places = |r: usize| {
            let row = &t.rows[r];
            row.cells.iter().scan(row.before, |at, c| { *at += c.cols; Some((*at - c.cols, c.cols, c.rows)) }).collect::<Vec<_>>()
        };
        for r in 0..t.rows.len() {
            assert!(places(r).last().is_none_or(|(at, cols, _)| at + cols <= t.grid.len()), "{t:?}");
            for (at, cols, rows) in places(r).into_iter().filter(|c| c.2 > 1) {
                assert!((r + 1..r + rows).all(|k| places(k).contains(&(at, cols, 0))), "{t:?}");
            }
        }
    }
}

#[test]
fn un_tableau_compare_garde_sa_forme_et_ses_rangees_parties_la_leur() {
    let old = table(&["Zone|Année|Albédo", "Z1|2019|0,41", "Z2|2020|0,52"]);
    let run = |d: &mut Docx, op: Value| apply(d, &serde_json::from_value::<Op>(op).unwrap(), false, &sig("Thierry")).map(|_| ()).unwrap();
    let mut now = doc(std::slice::from_ref(&old));
    run(&mut now, json!({"op": "merge_cells", "paragraph": "p0", "to": "p3"}));
    let m = compared(&mut doc(std::slice::from_ref(&old)), &mut reopen(&now));
    sound(&m);
    assert_eq!(grid(&m, 0), ["1/2 1 1", "1/0 1 1", "1 1 1"], "{}", show(&m));
    // Une rangée partie revient à sa place : la fusion qui passait par là s'ouvre.
    let m = compared(&mut reopen(&now), &mut doc(&[table(&["Zone|Année|Albédo", "Z2|2020|0,52"])]));
    sound(&m);
    assert_eq!(grid(&m, 0), ["1 1 1"; 3], "{}", show(&m));
    assert_eq!(m.tables[0].rows.iter().map(|r| r.rev.is_some()).collect::<Vec<_>>(), [false, true, false]);
    // Moins de colonnes, et une rangée d'avant qui en avait trois.
    let m = compared(&mut doc(std::slice::from_ref(&old)), &mut doc(&[table(&["Zone|Albédo", "Z1|0,41"])]));
    sound(&m);
    assert_eq!(m.tables[0].rows[2].cells.len(), 3, "{}", show(&m));
    assert_eq!(m.tables[0].rows[0].cells.len(), 2);
}

#[test]
fn des_bordures_ou_des_largeurs_changees_se_signalent() {
    let old = table(&["Zone|Albédo", "Z1|0,41"]);
    for op in [
        json!({"op": "table_borders", "paragraph": "p0", "preset": "all"}),
        json!({"op": "column_widths", "paragraph": "p0", "widths": [90.0, 200.0]}),
    ] {
        let mut now = doc(std::slice::from_ref(&old));
        apply(&mut now, &serde_json::from_value::<Op>(op.clone()).unwrap(), false, &sig("Thierry")).unwrap();
        let m = compared(&mut doc(std::slice::from_ref(&old)), &mut reopen(&now));
        assert_eq!(kinds(&m), ["format"], "{op}");
        assert_eq!(m.changes[0].paragraph.as_deref(), Some("p0"));
    }
}

#[test]
fn des_gestes_au_hasard_sur_un_tableau_se_comparent_toujours() {
    for seed in 1..=80u64 {
        let mut rng = Rng(seed * 0x9E37_79B9);
        let old = doc(&[p("Avant."), table(&["Zone|Année|Albédo", "Z1|2019|0,41", "Z2|2020|0,52", "Z3|2021|0,38"]), p("Après.")]);
        let mut new = old.clone();
        for _ in 0..rng.below(8) + 1 {
            let m = new.model().unwrap();
            let cells: Vec<&Para> = m.paragraphs.iter().filter(|p| p.cell.is_some()).collect();
            if cells.is_empty() {
                break;
            }
            let (a, b) = (cells[rng.below(cells.len())].id.clone(), cells[rng.below(cells.len())].id.clone());
            let v = match rng.below(6) {
                0 => json!({"op": "delete_row", "paragraph": a}),
                1 => json!({"op": "insert_row", "paragraph": a, "above": rng.below(2) == 0}),
                2 => json!({"op": "delete_column", "paragraph": a}),
                3 => json!({"op": "insert_column", "paragraph": a, "left": rng.below(2) == 0}),
                4 => json!({"op": "merge_cells", "paragraph": a, "to": b}),
                _ => json!({"op": "insert", "paragraph": a, "at": 0, "with": "glace "}),
            };
            let mut tried = new.clone();
            if apply(&mut tried, &serde_json::from_value::<Op>(v).unwrap(), rng.below(2) == 0, &sig("Thierry")).is_ok() {
                new = reopen(&tried);
            }
        }
        sound(&compared(&mut old.clone(), &mut new));
        sound(&compared(&mut new, &mut old.clone()));
    }
}

// ---------------------------------------------------- suivis, auteurs, textes finis

#[test]
fn accepter_ne_change_rien_au_texte_refuser_si() {
    let mut old = open("christophe");
    let run = |op: Value| {
        let mut d = open("christophe");
        apply(&mut d, &serde_json::from_value::<Op>(op).unwrap(), true, &sig("Thierry")).unwrap();
        reopen(&d)
    };
    let m = compared(&mut old, &mut run(json!({"op": "accept", "id": 102})));
    assert!(m.changes.is_empty(), "{}", show(&m));
    let m = compared(&mut old, &mut run(json!({"op": "reject", "id": 102})));
    assert!(show(&m).contains("[-On-]"), "{}", show(&m));
}

#[test]
fn chacun_garde_ses_retouches() {
    let mut old = doc(&[p("La fonte a débuté tôt."), p("Le vent a soufflé fort."), p("Un passage de trop."), p("La neige a tenu.")]);
    let mut new = old.clone();
    let mut edit = |who: &str, date: &str, tracked: bool, op: Value| {
        let s = atelier_docx::Signature { date: date.into(), ..sig(who) };
        apply(&mut new, &serde_json::from_value::<Op>(op).unwrap(), tracked, &s).unwrap();
    };
    edit("Thierry", "2026-10-19T10:00:00Z", true, json!({"op": "replace", "paragraph": "p0", "find": "tôt", "with": "tard"}));
    edit("Christophe", "2026-10-19T11:00:00Z", true, json!({"op": "replace", "paragraph": "p1", "find": "fort", "with": "peu"}));
    edit("Christophe", "2026-10-19T11:00:00Z", true, json!({"op": "delete_range", "paragraph": "p2", "start": 0, "to": "p2", "end": 19}));
    edit("Thierry", "2026-10-19T12:00:00Z", false, json!({"op": "replace", "paragraph": "p3", "find": "tenu", "with": "fondu"}));
    let mut new = reopen(&new);
    let made = new.model().unwrap().changes.iter().filter(|c| c.author == "Thierry").map(|c| (c.id, "Claude".to_string())).collect();
    let m = compared_by(&mut old, &mut new, Voice { who: "Sébastien", alone: false, agents: &made });
    let by: Vec<(&str, &str)> = m.changes.iter().map(|c| (c.author.as_str(), c.text.as_str())).collect();
    assert_eq!(by, [("Claude", "tard"), ("Christophe", "peu"), ("Christophe", "Un passage de trop."), ("Sébastien", "fondu")], "{}", show(&m));
    // Une seule main : tout est d'elle, suivi ou non.
    let m = compared_by(&mut old, &mut new, Voice { who: "Claude", alone: true, agents: &made });
    assert!(m.changes.iter().all(|c| c.author == "Claude"));
    assert_eq!(m.authors.len(), 1);
}

// ----------------------------------------- figures, équations, notes, commentaires

/// Le paquet de « christophe », ces parties binaires ou XML remplacées.
fn repacked(change: impl Fn(&str, Vec<u8>) -> (String, Vec<u8>)) -> Docx {
    use std::io::Write;
    let mut out = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (n, bytes) in entries(&build("christophe")) {
        let (n, bytes) = change(&n, bytes);
        out.start_file(n, zip::write::SimpleFileOptions::default()).unwrap();
        out.write_all(&bytes).unwrap();
    }
    Docx::from_bytes(out.finish().unwrap().into_inner()).unwrap()
}

fn text_of(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).unwrap()
}

#[test]
fn une_figure_vaut_par_son_contenu() {
    let mut old = open("christophe");
    // Word renumérote ses relations : la même image n'est pas un changement.
    let mut renamed = repacked(|n, b| match n {
        "word/document.xml" | "word/_rels/document.xml.rels" => (n.into(), text_of(b).replace("\"rId5\"", "\"rId55\"").into_bytes()),
        _ => (n.into(), b),
    });
    let m = compared(&mut old, &mut renamed);
    assert!(m.changes.is_empty(), "{}", show(&m));
    assert!(show(&m).contains("<rId55>"));
    // La même relation, une autre image : l'ancienne se lit dans l'état d'avant.
    let mut swapped = repacked(|n, b| if n.starts_with("word/media/") { (n.into(), [b, vec![0; 7]].concat()) } else { (n.into(), b) });
    let m = compared(&mut old, &mut swapped);
    assert!(show(&m).contains("[-<rId5@avant>-]{+<rId5>+}"), "{}", show(&m));
    assert_eq!(kinds(&m), ["edit"]);
    // Seule, une version prend dans son propre état ce que le document n'a plus.
    let (a, b) = (State::read(&mut old).unwrap(), State::read(&mut swapped).unwrap());
    let was = compare::alone(&Side { state: &a, rev: "avant", live: Some(&b) });
    assert!(show(&was).contains("<rId5@avant>"));
    assert_eq!(was.changes, a.model.changes, "ses suivis restent les siens");
}

#[test]
fn une_equation_corrigee_se_lit_avant_et_apres() {
    let mut old = open("christophe");
    let mut new = repacked(|n, b| (n.into(), if n == "word/document.xml" { text_of(b).replace("α=0,356", "α=0,412").into_bytes() } else { b }));
    let m = compared(&mut old, &mut new);
    assert_eq!(kinds(&m), ["edit"], "{}", show(&m));
    let latex: Vec<_> = m.paragraphs.iter().flat_map(|p| &p.segments).filter(|s| s.change.is_some()).filter_map(|s| s.latex.as_deref().map(|l| (s.rev.unwrap(), l.contains("0,412") || l.contains("412")))).collect();
    assert_eq!(latex, [("del", false), ("ins", true)]);
}

#[test]
fn une_note_renumerotee_est_la_meme_une_note_partie_reste_lisible() {
    let note = |d: &mut Docx, at: usize, text: &str| {
        apply(d, &serde_json::from_value::<Op>(json!({"op": "insert_note", "paragraph": "p0", "at": at, "text": text})).unwrap(), false, &sig("Thierry")).unwrap();
    };
    let base = || doc(&[p("Le premier appel, puis le second appel, enfin.")]);
    let (mut one, mut two, mut none) = (base(), base(), base());
    note(&mut one, 16, "La note gardée.");
    note(&mut two, 38, "La note gardée.");
    note(&mut two, 16, "Une note de trop.");
    let (mut one, mut two) = (reopen(&one), reopen(&two));
    // La note gardée n'est pas au même endroit : un appel part, un autre vient.
    let m = compared(&mut two, &mut one);
    let gone: Vec<_> = m.notes.iter().filter(|n| n.id.contains('-')).collect();
    assert_eq!(gone.len(), 1, "{}", show(&m));
    assert_eq!(gone[0].paragraphs[0].id, format!("{}.p0", gone[0].id));
    assert!(gone[0].paragraphs[0].no_read);
    // L'appel barré mène à la note barrée.
    let calls: Vec<String> = m.paragraphs[0].segments.iter().filter(|s| s.rev == Some("del")).filter(|s| s.kind == "object").map(|s| format!("n{}", s.text)).collect();
    assert!(calls.contains(&gone[0].id), "{calls:?}");
    // Aucune note avant, une après : la note vient avec son appel.
    let m = compared(&mut none, &mut one);
    let note = m.notes.iter().find(|n| n.paragraphs[0].text.contains("gardée")).unwrap();
    assert!(note.paragraphs[0].no_original, "{}", show(&m));
    assert_eq!(kinds(&m), ["ins", "ins"], "l'appel dans le texte, la note dans son pied");
}

#[test]
fn seuls_les_commentaires_nouveaux_se_montrent() {
    let mut old = open("christophe");
    let mut new = open("christophe");
    let before = old.model().unwrap();
    assert!(before.comments.len() >= 2);
    apply(&mut new, &serde_json::from_value::<Op>(json!({"op": "comment_range", "paragraph": "p0", "start": 0, "end": 12, "text": "À revoir."})).unwrap(), true, &sig("Thierry")).unwrap();
    let m = compared(&mut old, &mut reopen(&new));
    assert!(m.changes.is_empty(), "un commentaire n'est pas un changement du texte");
    assert_eq!(m.comments.iter().map(|c| (c.text.as_str(), c.paragraph.as_deref())).collect::<Vec<_>>(), [("À revoir.", Some("p0"))]);
    let lit: BTreeSet<u32> = m.paragraphs.iter().flat_map(|p| &p.segments).flat_map(|s| s.comments.iter().copied()).collect();
    assert_eq!(lit, BTreeSet::from([m.comments[0].id]));
}

// ------------------------------------------------------------- mise en forme

#[test]
fn une_mise_en_forme_se_signale_sans_toucher_au_texte() {
    let (a, b, c) = (p("Un sous-titre"), p("Le texte qui suit."), p("La fin."));
    let title = |t: &str| p(t).replace("<w:p>", r#"<w:p><w:pPr><w:pStyle w:val="Titre1"/></w:pPr>"#);
    let m = between(&[a.clone(), b.clone(), c.clone()], &[title("Un sous-titre"), b.clone(), c.clone()]);
    assert_eq!(body(&m), "Un sous-titre\nLe texte qui suit.\nLa fin.");
    assert_eq!((kinds(&m), m.changes[0].paragraph.as_deref()), (vec!["format"], Some("p0")));
    // Deux paragraphes de suite : un seul geste.
    let m = between(&[a, b.clone(), c.clone()], &[title("Un sous-titre"), title("Le texte qui suit."), c]);
    assert_eq!(kinds(&m), ["format", "format"]);
    assert_eq!(m.changes.iter().map(|c| c.group).collect::<Vec<_>>(), [Some(1), Some(1)]);
}

/// Tout ce que la barre sait faire se voit : une couleur, un gras posé ou
/// retiré, un lien, un format de liste. Redire l'ordinaire ne se voit pas.
#[test]
fn une_couleur_un_gras_un_lien_et_un_format_de_liste_se_signalent() {
    let text = "Le texte qui suit.";
    let look = |old: &str, new: &str| {
        let run = |rpr: &str| format!(r#"<w:p><w:r><w:t xml:space="preserve">Le texte </w:t></w:r><w:r><w:rPr>{rpr}</w:rPr><w:t>qui suit.</w:t></w:r></w:p>"#);
        let m = between(&[run(old)], &[run(new)]);
        assert_eq!(body(&m), text, "{old} → {new}");
        kinds(&m).iter().map(ToString::to_string).collect::<Vec<_>>()
    };
    for (old, new) in [("", r#"<w:color w:val="B3261E"/>"#), (r#"<w:color w:val="B3261E"/>"#, r#"<w:color w:val="1F6F43"/>"#), ("", "<w:b/>"), ("<w:i/>", "")] {
        assert_eq!(look(old, new), ["format"], "{old} → {new}");
    }
    for (old, new) in [("", r#"<w:color w:val="auto"/>"#), (r#"<w:b w:val="0"/>"#, "")] {
        assert!(look(old, new).is_empty(), "{old} → {new}");
    }

    let edit = |old: &Docx, ops: Value| {
        let mut new = reopen(old);
        for o in ops.as_array().unwrap() {
            apply(&mut new, &serde_json::from_value::<Op>(o.clone()).unwrap(), false, &sig("Thierry")).unwrap();
        }
        reopen(&new)
    };
    let seen = |old: &Docx, new: &Docx| compared(&mut reopen(old), &mut reopen(new));
    // Un lien n'écrit rien dans le texte ; le poser, le changer et le retirer se voient.
    let plain = doc(&[p(text)]);
    let link = |url: &str| json!([{"op": "link", "paragraph": "p0", "start": 9, "end": 17, "url": url}]);
    let one = edit(&plain, link("https://example.org/un"));
    let two = edit(&one, link("https://example.org/deux"));
    for (old, new) in [(&plain, &one), (&one, &two), (&two, &plain)] {
        let m = seen(old, new);
        assert_eq!((body(&m).as_str(), kinds(&m)), (text, vec!["format"]));
    }
    // Des numéros aux lettres : chaque élément de la liste, d'un seul geste.
    let items = doc(&["Un.", "Deux.", "Trois."].map(p));
    let numbers = edit(&items, json!([{"op": "list", "paragraphs": ["p0", "p1", "p2"], "set": "number"}]));
    let letters = edit(&numbers, json!([{"op": "list_format", "paragraphs": ["p0"], "format": "letter", "all": true}]));
    let m = seen(&numbers, &letters);
    assert_eq!(body(&m), "Un.\nDeux.\nTrois.");
    assert_eq!(kinds(&m), ["format"; 3]);
    assert!(m.changes[0].group.is_some() && m.changes.iter().all(|c| c.group == m.changes[0].group));
    // Un élément de moins : les autres changent de numéro, pas d'allure.
    let m = seen(&numbers, &edit(&numbers, json!([{"op": "delete_range", "paragraph": "p0", "start": 0, "to": "p1", "end": 0}])));
    assert_eq!(kinds(&m), ["del"], "{}", show(&m));
}

// ------------------------------------------------------------------ au hasard

struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n.max(1) as u64) as usize
    }
}

fn gesture(rng: &mut Rng, m: &DocModel) -> Option<Value> {
    let k = rng.below(m.paragraphs.len());
    let p = &m.paragraphs[k];
    let n = p.text.chars().count();
    let (x, y) = (rng.below(n + 1), rng.below(n + 1));
    let (a, b) = (x.min(y), x.max(y));
    let with = ["glace ", "0,41", ", puis la neige", "é", " ", "Albédo moyen"][rng.below(6)];
    let change = (!m.changes.is_empty()).then(|| m.changes[rng.below(m.changes.len())].id);
    Some(match rng.below(14) {
        0..=2 => json!({"op": "insert", "paragraph": p.id, "at": a, "with": with}),
        3..=4 => json!({"op": "replace_range", "paragraph": p.id, "start": a, "end": b, "with": with}),
        5 => json!({"op": "split", "paragraph": p.id, "at": a}),
        6 => json!({"op": "join", "paragraph": p.id}),
        7 => json!({"op": "format_range", "paragraph": p.id, "start": a, "end": b, "props": {"b": true}}),
        8 => json!({"op": "accept", "id": change?}),
        9 => json!({"op": "reject", "id": change?}),
        10 => json!({"op": "delete_row", "paragraph": p.cell.map(|_| p.id.clone())?}),
        11 => json!({"op": "insert_row", "paragraph": p.cell.map(|_| p.id.clone())?, "above": rng.below(2) == 0}),
        12 => json!({"op": "insert_note", "paragraph": p.id, "at": a, "text": "Une note."}),
        _ => {
            let q = &m.paragraphs[(k + 1 + rng.below(4)).min(m.paragraphs.len() - 1)];
            json!({"op": "delete_range", "paragraph": p.id, "start": a, "to": q.id, "end": rng.below(q.text.chars().count() + 1)})
        }
    })
}

/// Un texte fini, une ligne par paragraphe, cellules et rangées comptées dans
/// l'ordre ; `keep` : ce qui s'y lit.
fn read(ps: &[Para], hidden: impl Fn(&Para) -> bool, keep: impl Fn(&Segment) -> bool) -> Vec<String> {
    let (mut tables, mut rows): (Vec<u32>, Vec<[u32; 2]>) = (Vec::new(), Vec::new());
    ps.iter()
        .filter(|p| !hidden(p))
        .map(|p| {
            let place = p.cell.map(|[t, r, c]| {
                if tables.last() != Some(&t) {
                    tables.push(t);
                    rows.clear();
                }
                if rows.last() != Some(&[t, r]) {
                    rows.push([t, r]);
                }
                format!("{}.{}.{c} ", tables.len(), rows.len())
            });
            let text = p.segments.iter().filter(|s| keep(s)).map(|s| if s.kind == "object" { format!("<{}>", s.label.as_deref().unwrap_or("")) } else { s.text.clone() }).collect::<String>();
            place.unwrap_or_default() + &text
        })
        .collect()
}

#[test]
fn le_resultat_se_relit_des_deux_cotes() {
    for seed in 1..=60u64 {
        let mut rng = Rng(seed * 0x9E37_79B9);
        let mut old = if seed % 2 == 0 {
            open("christophe")
        } else {
            doc(&[p("Le premier paragraphe parle de glace."), p("Le deuxième parle de neige et de vent."), table(&["Zone|Albédo", "Z1|0,41", "Z2|0,52"]), p("Le troisième conclut."), p(""), p("Une dernière ligne, pour la route.")])
        };
        let mut new = old.clone();
        for _ in 0..rng.below(12) + 1 {
            let Some(v) = gesture(&mut rng, &new.model().unwrap()) else { continue };
            let (mut tried, tracked) = (new.clone(), rng.below(2) == 0);
            if apply(&mut tried, &serde_json::from_value::<Op>(v).unwrap(), tracked, &sig("Thierry")).is_ok() {
                new = reopen(&tried);
            }
        }
        for (a, b) in [(&mut old.clone(), &mut new.clone()), (&mut new, &mut old)] {
            let m = compared(a, b);
            let (before, after) = (a.model().unwrap(), b.model().unwrap());
            let finished = |m: &DocModel| read(&m.paragraphs, |p| p.no_read, |s| !gone(s));
            assert_eq!(finished(&m), finished(&after), "graine {seed}, après\n{}", show(&m));
            assert_eq!(read(&m.paragraphs, |p| p.no_original, |s| s.rev != Some("ins")), finished(&before), "graine {seed}, avant\n{}", show(&m));
            // Chaque marque a son changement, chaque changement sa marque.
            let known: BTreeSet<u32> = m.changes.iter().map(|c| c.id).collect();
            let paras = || m.paragraphs.iter().chain(m.notes.iter().flat_map(|n| &n.paragraphs)).chain(m.headers.iter().flat_map(|h| &h.paragraphs));
            let mut used: BTreeSet<u32> = paras().flat_map(|p| p.segments.iter().filter_map(|s| s.change).chain(p.mark_change)).collect();
            used.extend(m.changes.iter().filter(|c| c.kind == "format").map(|c| c.id));
            assert_eq!(known, used, "graine {seed}");
            let ids: Vec<&str> = m.paragraphs.iter().map(|p| p.id.as_str()).collect();
            assert!(ids.iter().enumerate().all(|(k, id)| *id == format!("p{k}")));
            assert!(m.changes.iter().filter_map(|c| c.paragraph.as_deref()).all(|id| paras().any(|p| p.id == id)));
            assert!(finished(&before) == finished(&after) || !m.changes.is_empty());
        }
    }
}
