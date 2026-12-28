//! Un lot vaut les mêmes retouches faites une par une, à l'octet près : il se
//! joue sur des extraits du document (`batch`), jamais autrement que seul.

mod common;

use atelier_docx::Docx;
use atelier_docx::model::Para;
use atelier_docx::ops::{Op, apply};
use common::*;
use serde_json::{Value, json};

/// Générateur pseudo-aléatoire minimal (xorshift), reproductible.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        if n == 0 { 0 } else { (self.0 % n as u64) as usize }
    }
}

fn op(v: &Value) -> Op {
    serde_json::from_value(v.clone()).unwrap()
}

/// Une retouche au hasard : presque toujours d'un seul paragraphe, parfois
/// une qui a besoin de tout le document (note, commentaire, décision).
fn gesture(rng: &mut Rng, d: &mut Docx, decided: &mut Vec<u32>) -> Option<Value> {
    let m = d.model().unwrap();
    // Voisins : une sélection se retouche d'un bout à l'autre.
    let k = rng.below(m.paragraphs.len());
    let p = &m.paragraphs[k];
    let n = p.text.chars().count();
    let (x, y) = (rng.below(n + 1), rng.below(n + 1));
    let (a, b) = (x.min(y), x.max(y));
    let text = ["", "glace ", "é", "Albédo\t0,04", "x"][rng.below(5)];
    let styles = ["Normal", "Heading1", "Titre1"];
    // Désigné par son rang ou, comme le fait le panneau, par l'identifiant
    // que Word donne à chaque paragraphe.
    let named = |rng: &mut Rng, p: &Para| match &p.para_id {
        Some(id) if rng.below(2) == 0 => format!("id:{id}"),
        _ => p.id.clone(),
    };
    let to = named(rng, p);
    Some(match rng.below(24) {
        0..=2 => json!({"op": "insert", "paragraph": to, "at": a, "with": "neige"}),
        3..=6 => json!({"op": "replace_range", "paragraph": to, "start": a, "end": b, "with": text}),
        7..=8 => json!({"op": "split", "paragraph": to, "at": a}),
        9..=11 => json!({"op": "join", "paragraph": to}),
        12 => json!({"op": "format_range", "paragraph": to, "start": a, "end": b, "props": {"i": true, "font": "Arial"}}),
        13 => json!({"op": "format_paragraph", "paragraph": to, "props": {"align": "both", "style": styles[rng.below(3)]}}),
        14 => json!({"op": "insert_runs", "paragraph": to, "at": a, "paragraphs": [[{"text": "Un "}, {"text": "gras", "b": true}], [], [{"text": "x", "sup": true}], [{"text": "fin"}]]}),
        15 => json!({"op": "replace", "paragraph": to, "find": p.text.chars().skip(a).take(4).collect::<String>(), "with": text}),
        16 => json!({"op": "comment_range", "paragraph": to, "start": a, "end": b.max(a + 1).min(n), "text": "Note."}),
        18..=21 => {
            let q = &m.paragraphs[(k + rng.below(6)).min(m.paragraphs.len() - 1)];
            let end = if p.id == q.id { b } else { rng.below(q.text.chars().count() + 1) };
            let with = [text, "\n", "Neuf\nDeux", ""][rng.below(4)];
            json!({"op": "delete_range", "paragraph": to, "start": if rng.below(2) == 0 { 0 } else { a }, "to": named(rng, q), "end": end, "with": with})
        }
        17 => json!({"op": "insert_note", "paragraph": to, "at": a, "text": "Une note.", "endnote": rng.below(2) == 0}),
        _ => {
            let id = m.changes.get(rng.below(m.changes.len()))?.id;
            if decided.contains(&id) {
                return None;
            }
            decided.push(id);
            json!({"op": if rng.below(2) == 0 { "accept" } else { "reject" }, "id": id})
        }
    })
}

fn same_as_one_by_one(name: &str, bytes: Vec<u8>, seed: u64, turns: usize) {
    let mut rng = Rng(seed);
    let mut d = Docx::from_bytes(bytes).unwrap();
    let mut played = 0;
    for turn in 0..turns {
        let (author, tracked) = (["Thierry", "Christophe"][rng.below(2)], rng.below(3) != 0);
        let mut alone = d.clone();
        let (mut ops, mut results, mut decided) = (Vec::new(), Vec::new(), Vec::new());
        for _ in 0..6 + rng.below(24) {
            let Some(v) = gesture(&mut rng, &mut alone, &mut decided) else { continue };
            let before = alone.clone();
            match apply(&mut alone, &op(&v), tracked, &sig(author)) {
                Ok(r) => {
                    ops.push(v);
                    results.push(r);
                }
                Err(_) => alone = before,
            }
        }
        played += ops.len();
        let mut lot = d.clone();
        let said = apply(&mut lot, &op(&json!({"op": "batch", "ops": ops})), tracked, &sig(author)).unwrap_or_else(|e| panic!("{name} lot {turn} : {e}\n{ops:#?}"));
        assert_eq!(said["results"], json!(results), "{name} lot {turn} : résultats");
        let (got, want) = (entries(&lot.to_bytes().unwrap()), entries(&alone.to_bytes().unwrap()));
        assert_eq!(got.iter().map(|e| &e.0).collect::<Vec<_>>(), want.iter().map(|e| &e.0).collect::<Vec<_>>(), "{name} lot {turn} : parties");
        for ((part, a), (_, b)) in got.iter().zip(&want) {
            if a != b {
                let at = a.iter().zip(b).position(|(x, y)| x != y).unwrap_or(a.len().min(b.len()));
                let near = |v: &[u8]| String::from_utf8_lossy(&v[at.saturating_sub(150)..(at + 150).min(v.len())]).to_string();
                panic!("{name} lot {turn}, {part} :\nen lot : {}\nun par un : {}\n{}", near(a), near(b), json!(ops));
            }
        }
        // La suite part tantôt du document retouché, tantôt de l'ancien.
        if turn % 3 == 0 {
            d = reopen(&lot);
        }
    }
    assert!(played > turns * 5, "{name} : trop peu de retouches jouées ({played})");
}

#[test]
fn en_lot_ou_une_par_une_sur_le_document_de_christophe() {
    same_as_one_by_one("christophe", build("christophe"), 0x9E37_79B9_7F4A_7C15, 16);
}

#[test]
fn en_lot_ou_une_par_une_sur_le_dialecte_libreoffice() {
    same_as_one_by_one("libreoffice", std::fs::read(fixture_dir("christophe-libreoffice.docx")).unwrap(), 0xD1B5_4A32_D192_ED03, 16);
}

#[test]
fn en_lot_ou_une_par_une_sur_un_article_neuf() {
    same_as_one_by_one("article", atelier_docx::new::create(atelier_docx::new::Template::Article).unwrap(), 0x2545_F491_4F6C_DD1D, 30);
}

/// Exploration plus longue, à la main :
/// `LOTS=2000 cargo test -p atelier-docx --test lots -- --ignored`
#[test]
#[ignore = "exploration longue, lancée à la main"]
fn exploration_longue() {
    let n: usize = std::env::var("LOTS").ok().and_then(|v| v.parse().ok()).unwrap_or(400);
    for seed in 1..=4u64 {
        let seed = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        same_as_one_by_one("christophe", build("christophe"), seed, n / 8);
        same_as_one_by_one("libreoffice", std::fs::read(fixture_dir("christophe-libreoffice.docx")).unwrap(), seed ^ 1, n / 8);
    }
}

#[test]
fn un_lot_refuse_dit_pourquoi_et_ne_change_rien() {
    let mut d = open("christophe");
    let m = d.model().unwrap();
    // Un paragraphe loin dans le texte : le message le nomme par son rang.
    let p = m.paragraphs.iter().rev().find(|p| p.text.chars().count() > 20).unwrap();
    let mut ops: Vec<Value> = (0..5).map(|k| json!({"op": "insert", "paragraph": p.id, "at": k, "with": "a"})).collect();
    ops.push(json!({"op": "replace", "paragraph": p.id, "find": "introuvable ici", "with": ""}));
    let before = d.to_bytes().unwrap();
    let e = apply(&mut d, &op(&json!({"op": "batch", "ops": ops})), true, &sig("Thierry")).unwrap_err();
    assert_eq!(e.0, format!("étape 6 (retouche) : passage introuvable dans {} : « introuvable ici »", p.id));
    assert!(before == d.to_bytes().unwrap(), "le document a changé");
}

#[test]
fn une_coupe_de_legende_garde_le_meme_identifiant_quand_le_lot_recompte_a_la_fin() {
    use common::legende::caption;
    let mut alone = with_body(&[caption(1, "1", "Glace."), caption(2, "2", "Neige.")]);
    let mut lot = alone.clone();
    let erase = json!({"op": "delete_range", "paragraph": "p0", "start": 0, "to": "p1", "end": 0});
    let split = json!({"op": "split", "paragraph": "id:0000A001", "at": 11});
    let sign = sig("Thierry");
    apply(&mut alone, &op(&erase), false, &sign).unwrap();
    assert_eq!(para_text(&mut alone, "p0"), "Figure 1. Neige.");
    apply(&mut alone, &op(&split), false, &sign).unwrap();
    apply(&mut lot, &op(&json!({"op":"batch","ops":[erase, split]})), false, &sign).unwrap();
    assert_eq!(lot.document_xml(), alone.document_xml());
}

#[test]
fn plusieurs_coupes_au_meme_point_gardent_des_identifiants_distincts() {
    let d = with_body(&[common::pose::text("Neige")]);
    let alternate = d.document_xml().replace("xmlns:w14=", "xmlns:p14=")
        .replace(r#"w14:paraId="0000A000""#, "p14:paraId = '0000A000'");
    let other = Docx::from_bytes(package_with("christophe", &[("word/document.xml", &alternate)])).unwrap();
    for mut d in [d, other] {
        let cut = json!({"op": "split", "paragraph": "id:0000A000", "at": 0});
        apply(&mut d, &op(&json!({"op": "batch", "ops": [cut, cut, cut, cut]})), false, &sig("Thierry")).unwrap();
        let model = d.model().unwrap();
        let ids: std::collections::BTreeSet<_> = model.paragraphs.iter().filter_map(|p| p.para_id.as_deref()).collect();
        assert_eq!(ids.len(), 5);
        assert_eq!(model.paragraphs[4].para_id.as_deref(), Some("0000A000"));
        assert_eq!(model.paragraphs[4].text, "Neige");
    }
}

#[test]
fn le_lot_reconnait_une_legende_tapee_decalee_par_les_retouches_precedentes() {
    use common::legende::{figure, typed};
    use common::pose::text;
    let mut alone = with_body(&[
        text("Avant"), text("A"), text("B"), text("Voir la figure 2."), figure(),
        typed("Figure 1. Un."), figure(), typed("Figure 2. Deux."),
    ]);
    let mut lot = alone.clone();
    let ops = [
        json!({"op": "delete_range", "paragraph": "p0", "start": 0, "to": "p3", "end": 0}),
        json!({"op": "insert", "paragraph": "p0", "at": 0, "with": "Ici. "}),
        json!({"op": "insert", "paragraph": "p0", "at": 0, "with": "Note. "}),
        json!({"op": "delete_range", "paragraph": "p1", "start": 0, "to": "p3", "end": 0}),
    ];
    let sign = sig("Thierry");
    let expected: Vec<_> = ops.iter().map(|v| apply(&mut alone, &op(v), false, &sign).unwrap()).collect();
    assert_eq!(expected[3]["numbered"], json!({"captions": 2, "mentions": 1}));
    let result = apply(&mut lot, &op(&json!({"op": "batch", "ops": ops})), false, &sign).unwrap();
    assert_eq!(result["results"], json!(expected));
    assert_eq!(para_text(&mut lot, "p0"), "Note. Ici. Voir la figure 1.");
    assert_eq!(lot.document_xml(), alone.document_xml());
}

#[test]
fn la_seconde_legende_tapee_est_barree_avec_son_numero_apres_la_premiere_suppression() {
    use common::legende::{figure, typed};
    use common::pose::text;
    let mut alone = with_body(&[
        figure(), typed("Figure 1. Un."), figure(), typed("Figure 2. Deux."), text("Fin."),
    ]);
    let start = alone.clone();
    let erase = |from, to| json!({"op": "delete_range", "paragraph": from, "start": 0, "to": to, "end": 0});
    let first = erase("id:0000A000", "id:0000A002");
    let second = erase("id:0000A002", "id:0000A004");
    let sign = sig("Thierry");
    let a = apply(&mut alone, &op(&first), true, &sign).unwrap();
    assert!(alone.model().unwrap().paragraphs.iter().any(|p| p.text == "Figure 1. Deux."));
    let b = apply(&mut alone, &op(&second), true, &sign).unwrap();
    for (step, expected) in [(second.clone(), b.clone()), (json!({"op": "batch", "ops": [second]}), json!({"results": [b]}))] {
        let mut lot = start.clone();
        let result = apply(&mut lot, &op(&json!({"op": "batch", "ops": [first, step]})), true, &sign).unwrap();
        assert_eq!(result["results"], json!([a, expected]));
        // Le texte final seul ne distingue pas « Figure 1 » de « Figure 2 » dans le suivi.
        let doc = roxmltree::Document::parse(lot.document_xml()).unwrap();
        let struck: String = doc.descendants().filter(|n| n.is_element() && n.tag_name().name() == "delText")
            .filter_map(|n| n.text()).collect();
        assert!(struck.contains("Figure 1. Deux."), "{struck}");
        assert_eq!(lot.document_xml(), alone.document_xml());
    }
}

#[test]
fn les_numeros_tapes_attendent_si_les_positions_du_lot_changeraient() {
    use common::legende::{figure, typed};
    let mut body = Vec::new();
    for n in 1..=10 {
        body.extend([figure(), typed(&format!("Figure {n}. Vue."))]);
    }
    let erase = json!({"op": "delete_range", "paragraph": "p0", "start": 0, "to": "p2", "end": 0});
    for first in [erase.clone(), json!({"op": "batch", "ops": [erase]})] {
        let mut d = with_body(&body);
        let ops = [
            first,
            json!({"op": "insert", "paragraph": "id:0000A013", "at": 14, "with": " du nord"}),
        ];
        apply(&mut d, &op(&json!({"op": "batch", "ops": ops})), false, &sig("Thierry")).unwrap();
        assert_eq!(para_text(&mut d, "p17"), "Figure 9. Vue du nord.");
    }
}

#[test]
fn une_recherche_dans_le_lot_voit_encore_le_numero_tape() {
    use common::legende::{figure, typed};
    let base = with_body(&[figure(), typed("Figure 1. Un."), figure(), typed("Figure 2. Deux.")]);
    let erase = json!({"op": "delete_range", "paragraph": "p0", "start": 0, "to": "p2", "end": 0});
    let search = json!({"op": "comment", "paragraph": "id:0000A003", "find": "Figure 2. Deux.", "text": "À vérifier"});
    for step in [search.clone(), json!({"op": "batch", "ops": [search]})] {
        let mut d = base.clone();
        let batch = op(&json!({"op": "batch", "ops": [erase, step]}));
        apply(&mut d, &batch, false, &sig("Thierry")).unwrap();
        assert_eq!(para_text(&mut d, "p1"), "Figure 1. Deux.");
    }
}
