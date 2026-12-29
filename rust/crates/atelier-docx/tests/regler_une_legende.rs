//! Régler une légende (Thierry, 2026-12-23 : « Oui, code tout ainsi ») : son mot,
//! « Figure 2 » ou « Tableau 1 », et sa place, au-dessus ou au-dessous. Ce qui la
//! cite suit, et le suivi sait défaire les deux.

mod common;
use atelier_docx::Docx;
use common::legende::*;
use common::pose::*;
use common::*;
use serde_json::{Value, json};

fn word(paragraph: &str, label: &str) -> Value {
    json!({"op": "caption_label", "paragraph": paragraph, "label": label})
}

fn side(paragraph: &str, side: &str) -> Value {
    json!({"op": "caption_side", "paragraph": paragraph, "side": side})
}

/// Les codes des champs `SEQ`, dans l'ordre.
fn series(d: &mut Docx) -> Vec<String> {
    shown(d).1.into_iter().map(|(code, _)| code).filter(|c| c.starts_with("SEQ")).collect()
}

/// Ce que dit chaque paragraphe, et si le suivant doit rester sur sa page.
fn tied(d: &mut Docx) -> Vec<(String, bool)> {
    d.model().unwrap().paragraphs.into_iter().map(|p| (p.text.replace('\u{FFFC}', "▣"), p.look.keep_next)).collect()
}

/// `inner`, dans un paragraphe qui reste avec le suivant.
fn kept(inner: &str) -> String {
    format!("<w:p><w:pPr><w:keepNext/></w:pPr>{inner}</w:p>")
}

/// La légende `n`, elle aussi avec ce qui la suit.
fn kept_caption(n: u32, said: &str) -> String {
    caption(n, &n.to_string(), said).replace(r#"<w:pStyle w:val="Lgende"/>"#, r#"<w:pStyle w:val="Lgende"/><w:keepNext/>"#)
}

#[test]
fn le_mot_change_et_compte_avec_les_siens() {
    let mut start = three();
    for (mut d, r) in both_ways(&start, &word("p4", "Tableau")) {
        assert_eq!(said(&mut d), ["Voir Figure 1, Tableau 1 et Figure 2.", "Figure 1. Un.", "Tableau 1. Deux.", "Figure 2. Trois.", "Fin.1", "Comme la Figure 2."]);
        assert_eq!(r["paragraph"], "p4");
        let legend = d.model().unwrap().paragraphs[4].legend.clone().unwrap();
        let cite = json!({"full": "Tableau 1", "number": "1"});
        assert_eq!(serde_json::to_value(&legend).unwrap(), json!({"kind": "table", "label": "Tableau", "number": "1", "at": 8, "text": 11, "auto": true, "cite": cite}));
    }
    // Le même mot : rien ne bouge. Une abréviation compte avec le mot entier.
    assert_eq!(play(&mut start, word("p4", " Figure "), true, "Thierry"), json!({"paragraph": "p4", "changes": []}));
    for (mut d, _) in both_ways(&start, &word("p4", "Fig.")) {
        assert_eq!(said(&mut d)[2..4], ["Fig. 2. Deux.", "Figure 3. Trois."]);
        assert_eq!(series(&mut d), vec![r"SEQ Figure \* ARABIC"; 3]);
    }
    // Un mot à soi a sa propre suite.
    for (mut d, _) in both_ways(&start, &word("p2", "Carte supplémentaire")) {
        assert_eq!(said(&mut d)[0], "Voir Carte supplémentaire 1, Figure 1 et Figure 2.");
        assert_eq!(series(&mut d)[0], r"SEQ Carte_supplémentaire \* ARABIC");
    }
}

#[test]
fn un_renvoi_au_seul_numero_ne_prend_pas_le_mot() {
    let cap = |n: u32, shown: &str| {
        let number = marked(n, &field(r"SEQ Figure \* ARABIC", shown));
        format!(r#"<w:p><w:pPr><w:pStyle w:val="Lgende"/></w:pPr>{}{number}{}</w:p>"#, run("Figure "), run(". Dit."))
    };
    let start = with_body(&[para(&(run("Voir fig. ") + &cite(1, "1") + &run(" et ") + &cite(2, "2") + &run("."))), figure(), cap(1, "1"), figure(), cap(2, "2")]);
    for (mut d, _) in both_ways(&start, &word("p2", "Tableau")) {
        assert_eq!(said(&mut d)[..3], ["Voir fig. 1 et 1.", "Tableau 1. Dit.", "Figure 1. Dit."]);
    }
}

#[test]
fn le_mot_d_une_legende_qu_on_vient_d_ecrire_change_sans_trace() {
    let mut d = with_body(&[text("Avant."), figure(), text("Fin.")]);
    play(&mut d, json!({"op": "insert_caption", "paragraph": "p1", "text": "La zone."}), true, "Thierry");
    let before = changes(&mut d).len();
    // Un renvoi posé avant tient encore.
    play(&mut d, json!({"op": "insert_ref", "paragraph": "p0", "at": 0, "to": "p2"}), true, "Thierry");
    let r = play(&mut d, word("p2", "Carte"), true, "Thierry");
    assert_eq!((said(&mut d)[..2].to_vec(), &r["changes"]), (vec!["Carte 1Avant.".to_string(), "Carte 1\u{a0}: La zone.".to_string()], &json!([])));
    assert_eq!(changes(&mut d).len(), before + 1, "le renvoi seulement");
    play(&mut d, json!({"op": "reject_all"}), true, "Thierry");
    assert_eq!(texts(&mut d), ["Avant.", "▣", "Fin."]);
}

#[test]
fn elle_se_joint_a_la_suite_qui_a_deja_ce_mot() {
    // Un document né dans un Word anglais : « Tableau » y compte dans « Table ».
    let own = run("Tableau ") + &field(r"SEQ Table \* ARABIC", "1") + &run(". Les sites.");
    let own = format!(r#"<w:p><w:pPr><w:pStyle w:val="Lgende"/></w:pPr>{own}</w:p>"#);
    let start = with_body(&[own, table(&["a", "b"], 2000), text("Entre."), figure(), caption(1, "1", "Un.")]);
    for (mut d, _) in both_ways(&start, &word("p5", "tableau")) {
        assert_eq!(texts(&mut d).last().unwrap(), "tableau 2. Un.");
        assert_eq!(series(&mut d), [r"SEQ Table \* ARABIC", r"SEQ Table \* ARABIC"]);
    }
}

#[test]
fn un_numero_tape_devient_automatique_en_changeant_de_mot() {
    let start = with_body(&[text("Voir Figure 1 et Figure 2."), figure(), typed("Figure 1. Un."), figure(), typed("Figure 2. Deux.")]);
    for (mut d, r) in both_ways(&start, &word("p2", "Carte")) {
        assert_eq!(said(&mut d)[..3], ["Voir Figure 1 et Figure 1.", "Carte 1. Un.", "Figure 1. Deux."]);
        assert_eq!(r["numbered"], json!({"captions": 2, "mentions": 2}));
    }
}

#[test]
fn ce_qui_n_est_pas_une_legende_ne_se_regle_pas() {
    let d = with_body(&[text("Avant."), figure(), caption(1, "1", "Un."), text("Entre."), caption(2, "2", "Seule."), text("Fin.")]);
    for tracked in [false, true] {
        assert_eq!(refused(&d, word("p0", "Tableau"), tracked, "Thierry"), "ce paragraphe n'est pas une légende");
        assert_eq!(refused(&d, word("p2", " 2 "), tracked, "Thierry"), "une légende commence par un mot : Figure, Tableau, Carte…");
        assert_eq!(refused(&d, side("p4", "above"), tracked, "Thierry"), "cette légende ne touche ni image ni tableau");
    }
}

#[test]
fn au_dessus_de_son_image_et_retour() {
    let mut start = with_body(&[para(&(run("Voir ") + &cite(1, "Figure 1") + &run("."))), kept(&image()), caption(1, "1", "Un."), text("Fin.")]);
    let mut d = start.clone();
    let r = play(&mut d, side("p2", "above"), false, "Thierry");
    assert_eq!(r, json!({"paragraph": "p1", "changes": []}));
    assert_eq!(tied(&mut d), [("Voir Figure 1.", false), ("Figure 1. Un.", true), ("▣", false), ("Fin.", false)].map(|(t, k)| (t.to_string(), k)));
    assert_eq!(d.model().unwrap().paragraphs[2].figure.as_ref().unwrap().caption.as_deref(), Some("p1"), "la page la reconnaît");
    assert_eq!(play(&mut d, side("p1", "above"), false, "Thierry"), json!({"paragraph": "p1", "changes": []}), "elle y est déjà");
    // Le signet a suivi : une figure devant, et le renvoi se décale.
    play(&mut d, json!({"op": "insert_images", "paragraph": "p0", "at": 14, "place": "own", "images": [{"data": data(80, 60)}]}), false, "Thierry");
    play(&mut d, json!({"op": "insert_caption", "paragraph": "p1", "index": 0}), false, "Thierry");
    assert_eq!(said(&mut d)[..3], ["Voir Figure 2.", "Figure 1\u{a0}: ", "Figure 2. Un."]);
    // Et au-dessous de nouveau, comme avant.
    let mut back = start.clone();
    play(&mut back, side("p2", "above"), false, "Thierry");
    play(&mut back, side("p1", "below"), false, "Thierry");
    assert_eq!(page(&mut back), page(&mut start));
}

#[test]
fn en_suivi_c_est_l_image_qui_passe() {
    let mut start = with_body(&[para(&(run("Voir ") + &cite(1, "Figure 1") + &run("."))), kept(&image()), kept_caption(1, "Un."), text("Fin.")]);
    let mut d = start.clone();
    let r = play(&mut d, side("p2", "above"), true, "Thierry");
    assert_eq!(r["paragraph"], "p2");
    let all = changes(&mut d);
    assert!(all.iter().all(|c| c.group == all[0].group), "un seul geste : {all:?}");
    assert_eq!(told(&r).len(), all.len());
    assert_eq!(d.model().unwrap().paragraphs[3].figure.as_ref().unwrap().caption.as_deref(), Some("p2"), "à celle du dessous");
    for (decision, now) in [("accept", vec!["Voir Figure 1.", "Figure 1. Un.", "▣", "Fin."]), ("reject", vec!["Voir Figure 1.", "▣", "Figure 1. Un.", "Fin."])] {
        for id in all.iter().map(|c| c.id) {
            let mut d = d.clone();
            play(&mut d, json!({"op": decision, "id": id}), true, "Marie Roy");
            assert_eq!((texts(&mut d), changes(&mut d).len()), (now.iter().map(|t| t.to_string()).collect(), 0));
        }
    }
    play(&mut d, json!({"op": "reject_all"}), true, "Thierry");
    assert_eq!(page(&mut d), page(&mut start));
}

#[test]
fn une_legende_neuve_passe_sans_trace() {
    let mut d = with_body(&[text("Avant."), figure(), text("Fin.")]);
    play(&mut d, json!({"op": "insert_caption", "paragraph": "p1", "text": "La zone."}), true, "Thierry");
    let before = changes(&mut d).len();
    let r = play(&mut d, side("p2", "above"), true, "Thierry");
    assert_eq!((r, changes(&mut d).len()), (json!({"paragraph": "p1", "changes": []}), before));
    assert_eq!(texts(&mut d), ["Avant.", "Figure 1\u{a0}: La zone.", "▣", "Fin."]);
    play(&mut d, json!({"op": "reject_all"}), true, "Thierry");
    assert_eq!(texts(&mut d), ["Avant.", "▣", "Fin."]);
}

#[test]
fn au_dessous_d_un_tableau() {
    let cap = |n: u32| caption(n, &n.to_string(), "Un.").replace("Figure", "Tableau");
    // Au milieu du texte, au bout du document, et entre deux tableaux.
    let (a, b) = (table(&["a", "b"], 2000), table(&["c"], 2000));
    for (body, k, now) in [
        (vec![text("Avant."), cap(1), a.clone(), text("Fin.")], "p1", vec!["Avant.", "a", "b", "Tableau 1. Un.", "Fin."]),
        (vec![cap(1), a.clone(), text("")], "p0", vec!["a", "b", "Tableau 1. Un.", ""]),
        (vec![b.clone(), cap(1), a.clone(), text("Fin.")], "p1", vec!["c", "", "a", "b", "Tableau 1. Un.", "Fin."]),
    ] {
        let start = with_body(&body);
        for tracked in [false, true] {
            let mut d = start.clone();
            let r = play(&mut d, side(k, "below"), tracked, "Thierry");
            let own = d.model().unwrap().paragraphs.into_iter().find(|p| r["paragraph"] == json!(p.id)).unwrap();
            assert_eq!(own.text, "Tableau 1. Un.", "{r}");
            let mut no = d.clone();
            play(&mut d, json!({"op": "accept_all"}), true, "Thierry");
            assert_eq!(texts(&mut d), now, "{tracked}");
            let m = d.model().unwrap();
            assert_eq!(m.tables.iter().rfind(|t| t.caption.is_some()).unwrap().caption, Some("below"));
            // Refusé, tout revient ; et de l'autre côté de nouveau.
            if tracked {
                play(&mut no, json!({"op": "reject_all"}), true, "Thierry");
                assert_eq!(texts(&mut no), texts(&mut start.clone()));
            }
        }
    }
    let mut d = with_body(&[text("Avant."), cap(1), a, text("Fin.")]);
    play(&mut d, side("p1", "below"), false, "Thierry");
    assert_eq!(play(&mut d, side("p3", "above"), false, "Thierry"), json!({"paragraph": "p1", "changes": []}));
    assert_eq!(tied(&mut d)[1], ("Tableau 1. Un.".to_string(), true));
}

#[test]
fn des_figures_a_la_suite_gardent_chacune_la_leur() {
    // Au bout d'un manuscrit, rien ne sépare une figure de la suivante.
    let start = with_body(&[text("Fin."), figure(), caption(1, "1", "Un."), figure(), caption(2, "2", "Deux."), figure(), caption(3, "3", "Trois.")]);
    let owned = |d: &mut Docx| d.model().unwrap().paragraphs.iter().filter_map(|p| p.figure.as_ref()?.caption.clone()).collect::<Vec<_>>();
    let mut d = start.clone();
    for k in ["p2", "p4", "p6"] {
        play(&mut d, side(k, "above"), false, "Thierry");
    }
    assert_eq!(texts(&mut d), ["Fin.", "Figure 1. Un.", "▣", "Figure 2. Deux.", "▣", "Figure 3. Trois.", "▣"]);
    assert_eq!(owned(&mut d), ["p1", "p3", "p5"]);
    // Une seule passée au-dessus ne prend rien aux autres.
    for (k, now) in [("p2", ["p1", "p4", "p6"]), ("p4", ["p2", "p3", "p6"]), ("p6", ["p2", "p4", "p5"])] {
        let mut d = start.clone();
        play(&mut d, side(k, "above"), false, "Thierry");
        assert_eq!(owned(&mut d), now, "{k}");
    }
}

#[test]
fn dans_le_cadre_d_une_image_habillee() {
    let mut d = with_body(&[text("Un deux trois."), figure(), caption(1, "1", "Un."), text("Fin.")]);
    play(&mut d, json!({"op": "wrap_image", "paragraph": "p1", "index": 0, "wrap": "square", "align": "right"}), false, "Thierry");
    let own = d.model().unwrap().paragraphs.into_iter().find(|p| p.legend.is_some()).unwrap();
    let frames = |d: &mut Docx| d.model().unwrap().paragraphs.iter().filter(|p| p.frame.is_some()).map(|p| p.text.replace('\u{FFFC}', "▣")).collect::<Vec<_>>();
    assert_eq!(frames(&mut d), ["▣", "Figure 1. Un."]);
    let mut tracked = d.clone();
    play(&mut d, side(&own.id, "above"), false, "Thierry");
    assert_eq!(frames(&mut d), ["Figure 1. Un.", "▣"]);
    play(&mut tracked, side(&own.id, "above"), true, "Thierry");
    play(&mut tracked, json!({"op": "accept_all"}), true, "Thierry");
    assert_eq!(frames(&mut tracked), ["Figure 1. Un.", "▣"]);
}
