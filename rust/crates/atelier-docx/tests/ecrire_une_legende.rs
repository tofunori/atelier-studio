//! Écrire une légende sous une image ou au-dessus d'un tableau (Thierry,
//! 2026-12-23 : « Oui, code tout ainsi ») : au bon numéro, dans les mots et
//! l'allure des autres, d'un seul geste que le suivi sait défaire.

mod common;
use atelier_docx::Docx;
use common::legende::*;
use common::pose::*;
use common::*;
use serde_json::{Value, json};

/// Un paragraphe qui a ces propriétés.
fn with(ppr: &str, inner: &str) -> String {
    format!("<w:p><w:pPr>{ppr}</w:pPr>{inner}</w:p>")
}

/// L'image seule, déjà tenue à ce qui la suit : le lien à sa légende ne se suit
/// pas, et le refus d'une légende le laisse.
fn held() -> String {
    with("<w:keepNext/>", &image())
}

/// Un run qui a cette mise en forme.
fn bold(rpr: &str, t: &str) -> String {
    format!(r#"<w:r><w:rPr>{rpr}</w:rPr><w:t xml:space="preserve">{t}</w:t></w:r>"#)
}

fn ask(paragraph: &str) -> Value {
    json!({"op": "insert_caption", "paragraph": paragraph})
}

/// La légende neuve que dit la réponse : son texte, et son XML.
fn written(d: &mut Docx, r: &Value) -> (String, String) {
    let p = d.model().unwrap().paragraphs.into_iter().find(|p| r["paragraph"] == json!(p.id)).unwrap();
    assert_eq!(r["at"], json!(p.text.chars().count()), "le curseur attend à la fin");
    let xml = d.document_xml();
    let at = xml.find(&format!("w14:paraId=\"{}\"", p.para_id.unwrap())).unwrap();
    let end = at + xml[at..].find("</w:p>").unwrap();
    (p.text, xml[at..end].to_string())
}

#[test]
fn sous_une_image_le_numero_suivant_et_les_autres_se_decalent() {
    let start = with_body(&[para(&(run("Voir ") + &cite(1, "Figure 1") + &run("."))), held(), text("Entre."), figure(), caption(1, "1", "Un."), text("Fin.")]);
    for (mut d, r) in both_ways(&start, &ask("p1")) {
        assert_eq!(said(&mut d)[..5], ["Voir Figure 2.", "Figure 1. ", "Entre.", "Figure 2. Un.", "Fin."]);
        assert_eq!(r["paragraph"], "p2");
        let (_, xml) = written(&mut d, &r);
        assert!(xml.contains(r#"<w:pStyle w:val="Lgende"/>"#) && xml.contains(r"SEQ Figure \* ARABIC") && !xml.contains("bookmark"), "{xml}");
        // La page la range sous son image, comme les autres.
        let m = d.model().unwrap();
        assert_eq!(m.paragraphs[1].figure.as_ref().unwrap().caption.as_deref(), Some("p2"));
        assert_eq!(serde_json::to_value(&m.paragraphs[2].legend).unwrap()["number"], "1");
    }
    // Après la dernière, elle prend la suite ; ce qu'on lui dit s'écrit d'un trait.
    let start = with_body(&[figure(), caption(1, "1", "Un."), text("Entre."), held(), text("Fin.")]);
    for (mut d, r) in both_ways(&start, &json!({"op": "insert_caption", "paragraph": "p3", "text": "La zone."})) {
        assert_eq!(written(&mut d, &r).0, "Figure 2. La zone.");
    }
}

#[test]
fn au_dessus_d_un_tableau_dans_l_allure_des_figures() {
    let start = with_body(&[text("Avant."), table(&["a", "b"], 2000), text("Entre."), figure(), caption(1, "1", "Un.")]);
    for (mut d, r) in both_ways(&start, &ask("p2")) {
        let (now, xml) = written(&mut d, &r);
        assert_eq!((now.as_str(), &r["paragraph"]), ("Tableau 1. ", &json!("p1")));
        assert!(xml.contains(r#"<w:pStyle w:val="Lgende"/><w:keepNext/>"#) && xml.contains(r"SEQ Tableau \* ARABIC"), "{xml}");
        assert_eq!(d.model().unwrap().tables[0].caption, Some("above"));
        // Le tableau suivant : au même endroit, au numéro suivant.
        assert_eq!(texts(&mut d)[5..], ["▣", "Figure 1. Un."]);
    }
    // L'usage du document l'emporte : ses tableaux sont légendés dessous.
    let below = with(r#"<w:pStyle w:val="Lgende"/>"#, &(run("Tableau ") + &field("SEQ Tableau", "1") + &run(" : Un.")));
    let start = with_body(&[table(&["a"], 2000), below, text("Entre."), table(&["b"], 2000), text("Fin.")]);
    for (mut d, r) in both_ways(&start, &ask("p3")) {
        assert_eq!((written(&mut d, &r).0.as_str(), &r["paragraph"]), ("Tableau 2 : ", &json!("p4")));
    }
    // Et ce qu'on demande l'emporte sur l'usage.
    for (mut d, r) in both_ways(&start, &json!({"op": "insert_caption", "paragraph": "p3", "side": "above"})) {
        assert_eq!((written(&mut d, &r).0.as_str(), &r["paragraph"]), ("Tableau 2 : ", &json!("p3")));
    }
}

#[test]
fn une_image_dans_une_phrase_s_en_separe() {
    let start = with_body(&[para(&(run("Un deux ") + &image() + &run(" trois quatre."))), text("Fin.")]);
    for (mut d, r) in both_ways(&start, &ask("p0")) {
        assert_eq!(texts(&mut d), ["Un deux ", "▣ ", "Figure 1. ", "trois quatre.", "Fin."]);
        assert_eq!(r["paragraph"], "p2");
    }
    // Au début, à la fin, ou à côté d'une autre image, qui reste avec elle.
    for (inner, now) in [
        (image() + &run("Un deux."), vec!["▣", "Figure 1. ", "Un deux.", "Fin."]),
        (run("Un deux.") + &image(), vec!["Un deux.", "▣", "Figure 1. ", "Fin."]),
        (run("Un.") + &image() + &run(" ") + &image() + &run("Deux."), vec!["Un.", "▣ ▣", "Figure 1. ", "Deux.", "Fin."]),
        // Un appel de note est un mot, un saut de page aussi.
        (run("Un.") + r#"<w:r><w:footnoteReference w:id="1"/></w:r>"# + &image(), vec!["Un.1", "▣", "Figure 1. ", "Fin."]),
    ] {
        for (mut d, _) in both_ways(&with_body(&[para(&inner), text("Fin.")]), &ask("p0")) {
            assert_eq!(texts(&mut d), now);
        }
    }
}

#[test]
fn derriere_la_derniere_image_d_une_cellule_d_un_document_ou_d_une_section() {
    for (mut d, r) in both_ways(&with_body(&[text("Avant."), held()]), &ask("p1")) {
        assert_eq!((texts(&mut d), &r["paragraph"]), (["Avant.", "▣", "Figure 1. "].map(String::from).to_vec(), &json!("p2")));
    }
    let cell = |inner: &str| format!(r#"<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>{inner}</w:tc></w:tr></w:tbl>"#);
    for (mut d, r) in both_ways(&with_body(&[cell(&figure()), text("Fin.")]), &json!({"op": "insert_caption", "paragraph": "p0", "index": 0})) {
        assert_eq!((texts(&mut d), &r["paragraph"]), (["▣", "Figure 1. ", "Fin."].map(String::from).to_vec(), &json!("p1")));
        assert!(!d.document_xml().contains("keepNext"), "une cellule ne se coupe pas");
    }
    let section = r#"<w:keepNext/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>"#;
    for (mut d, _) in both_ways(&with_body(&[with(section, &image()), text("Fin.")]), &ask("p0")) {
        assert_eq!(texts(&mut d), ["▣", "Figure 1. ", "Fin."]);
        let xml = d.document_xml();
        assert!(xml.find("SEQ Figure").unwrap() > xml.find("<w:sectPr>").unwrap() && xml.matches("<w:sectPr").count() == 2, "la légende finit la section : {xml}");
    }
}

/// L'image de `d` qui n'est pas dans la ligne : le rang de son paragraphe, et
/// comment elle y tient (seule dans un cadre, ou ancrée).
fn floating(d: &mut Docx) -> (usize, atelier_docx::float::Float) {
    let all = d.model().unwrap().paragraphs;
    let at = |p: &atelier_docx::model::Para| p.segments.iter().find(|s| s.media.is_some()).and_then(|s| s.float.clone().or(p.frame.clone()));
    all.iter().enumerate().find_map(|(k, p)| Some((k, at(p)?))).unwrap()
}

#[test]
fn une_image_habillee_garde_sa_place_avec_sa_legende() {
    for (wrap, side) in [
        (json!({"wrap": "square", "align": "right"}), "below"),
        (json!({"wrap": "square", "x": 30, "y": 12}), "above"),
        (json!({"wrap": "topAndBottom"}), "below"),
        (json!({"wrap": "behind", "x": 40, "y": 20}), "below"),
        (json!({"wrap": "front", "x": 40, "y": 20}), "above"),
    ] {
        let mut start = with_body(&[text("Un deux trois."), figure(), text("Quatre cinq."), text("Fin.")]);
        let mut op = json!({"op": "wrap_image", "paragraph": "p1", "index": 0});
        op.as_object_mut().unwrap().extend(wrap.as_object().unwrap().clone());
        play(&mut start, op, false, "Thierry");
        let (k, was) = floating(&mut start);
        // Un cadre dit « à droite » sans le compter, et sa hauteur au twip près.
        let place = |f: atelier_docx::float::Float| (f.wrap, f.align, if f.align.is_some() { 0.0 } else { f.x.round() }, f.y.round());
        let was = place(was);
        let words = |d: &mut Docx| texts(d).iter().map(|t| t.replace('▣', "")).filter(|t| !t.is_empty()).collect::<Vec<_>>();
        let ask = json!({"op": "insert_caption", "paragraph": format!("p{k}"), "side": side});
        let [plain, tracked] = [false, true].map(|tracked| {
            let mut d = start.clone();
            let r = play(&mut d, ask.clone(), tracked, "Thierry");
            // Devant ou derrière le texte, elle est ancrée dans sa légende.
            assert_eq!((written(&mut d, &r).0.replace('\u{FFFC}', "").as_str(), place(floating(&mut d).1)), ("Figure 1. ", was), "à la même place : {wrap}");
            let all = d.model().unwrap().paragraphs;
            let (k, i) = (all.iter().position(|p| r["paragraph"] == json!(p.id)).unwrap(), floating(&mut d).0);
            assert_eq!(all[k].legend.as_ref().unwrap().number, "1", "{wrap}");
            if ["square", "topAndBottom"].contains(&was.0) {
                assert_eq!((all[k].frame.as_ref(), k.abs_diff(i)), (all[i].frame.as_ref(), 1), "le même cadre les tient : {wrap}");
            }
            assert_eq!(told(&r).len(), changes(&mut d).len(), "{wrap}");
            d
        });
        // Word ne suit pas la place d'une image : refusée, sa légende part, et
        // l'image reste où elle est.
        let mut d = tracked.clone();
        play(&mut d, json!({"op": "accept_all"}), true, "Marie Roy");
        assert_eq!(page(&mut d), page(&mut plain.clone()), "{wrap}");
        let mut d = tracked;
        play(&mut d, json!({"op": "reject_all"}), true, "Marie Roy");
        assert_eq!((words(&mut d), place(floating(&mut d).1)), (words(&mut start), was), "{wrap}");
    }
}

/// Une légende qui a cette tête, au-dessus d'une image seule.
fn like(head: &str) -> Docx {
    with_body(&[figure(), with(r#"<w:pStyle w:val="Lgende"/>"#, head), text("Entre."), held(), text("Fin.")])
}

#[test]
fn elle_s_ecrit_comme_ses_voisines() {
    let seq = |code: &str| field(code, "1");
    let numbered = r"SEQ Figure \* ARABIC";
    for (head, now, code) in [
        (run("Figure ") + &seq(numbered) + &run(" – Un."), "Figure 2 – ", numbered),
        (run("FIG. ") + &seq("SEQ Fig") + &run(". Un."), "FIG. 2. ", "SEQ Fig "),
        (run("Figure S") + &seq("SEQ Figure_S") + &run(". Un."), "Figure S2. ", "SEQ Figure_S "),
        (run("Figure ") + &seq(numbered) + &run("a. Un."), "Figure 2. ", numbered),
        (run("Carte ") + &seq("SEQ Carte") + &run(". Un."), "Carte 2. ", "SEQ Carte "),
        (run("Figure ") + &field(r"SEQ Figure \r 1 \* ROMAN", "I") + &run(". Un."), "Figure II. ", r"SEQ Figure \* ROMAN "),
        // Un numéro tapé donne l'exemple de ses mots, et devient automatique.
        (run("Fig. 4 : Un."), "Fig. 5 : ", numbered),
        (run("Figure S4. Un."), "Figure S5. ", r"SEQ Figure_S \* ARABIC"),
    ] {
        for (mut d, r) in both_ways(&like(&head), &ask("p3")) {
            let (text, xml) = written(&mut d, &r);
            assert_eq!(text, now, "{head}");
            assert!(xml.contains(&format!("> {} <", code.trim())), "{code} : {xml}");
        }
    }
}

#[test]
fn l_allure_de_la_tete_puis_celle_du_texte() {
    let numbered = |rpr: &str| field("SEQ Figure", "1").replace("<w:r>", &format!("<w:r><w:rPr>{rpr}</w:rPr>"));
    let head = bold("<w:b/>", "Figure ") + &numbered("<w:b/>") + &bold("<w:b/>", ".") + &bold("<w:i/>", " Un.");
    for (mut d, r) in both_ways(&like(&head), &json!({"op": "insert_caption", "paragraph": "p3", "text": "Deux."})) {
        let p = d.model().unwrap().paragraphs.into_iter().find(|p| r["paragraph"] == json!(p.id)).unwrap();
        let look: Vec<_> = p.segments.iter().map(|s| (s.text.as_str(), s.b == Some(true))).collect();
        assert_eq!(look, [("Figure ", true), ("2", true), (".", true), (" Deux.", false)]);
    }
    // Le titre sous le numéro, comme dans certaines revues.
    let head = run("Tableau ") + &field("SEQ Tableau", "1") + "<w:r><w:br/></w:r>" + &run("Un.");
    let start = with_body(&[with(r#"<w:pStyle w:val="Lgende"/>"#, &head), table(&["a"], 2000), text("Entre."), table(&["b"], 2000), text("Fin.")]);
    for (mut d, r) in both_ways(&start, &json!({"op": "insert_caption", "paragraph": "p3", "text": "Deux."})) {
        assert_eq!(written(&mut d, &r).0, "Tableau 2\nDeux.");
    }
}

#[test]
fn sans_exemple_la_langue_du_texte_et_le_style_de_word() {
    let styles = format!(
        r#"<w:styles {NS}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/><w:lang w:val="fr-CA"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:ind w:firstLine="400"/></w:pPr></w:style></w:styles>"#
    );
    let english = "The albedo of the glacier is lower in the dark band, and that is the reason for the melt.";
    for (body, now) in [("Le glacier.", "Tableau 1. "), (english, "Table 1. ")] {
        let start = with_body_and(&[text(body), table(&["a"], 2000), text("Fin.")], &[("word/styles.xml", &styles)]);
        for (mut d, r) in both_ways(&start, &ask("p1")) {
            let (text, xml) = written(&mut d, &r);
            assert_eq!(text, now);
            // Celui que Word crée la première fois ; le retrait du texte n'y passe pas.
            assert!(xml.contains(r#"<w:pStyle w:val="Caption"/>"#) && xml.contains(r#"w:firstLine="0""#), "{xml}");
            assert_eq!(d.model().unwrap().paragraphs[1].legend.as_ref().unwrap().number, "1");
        }
    }
    // Sous une image centrée, elle se centre.
    let start = with_body_and(&[text("Le glacier."), with(r#"<w:keepNext/><w:jc w:val="center"/>"#, &image()), text("Fin.")], &[("word/styles.xml", &styles)]);
    for (mut d, r) in both_ways(&start, &ask("p1")) {
        let (text, xml) = written(&mut d, &r);
        assert!(text == "Figure 1. " && xml.contains(r#"<w:jc w:val="center"/>"#), "{xml}");
    }
}

#[test]
fn une_planche_de_figures_se_legende_dessous() {
    let cell = |inner: String| format!(r#"<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>{inner}</w:tc>"#);
    let plate = format!(
        r#"<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid><w:tr>{}{}</w:tr></w:tbl>"#,
        cell(para(&(run("(a)") + &image()))),
        cell(para(&(run("(b)") + &image())))
    );
    for (mut d, r) in both_ways(&with_body(&[text("Avant."), plate, text("Fin.")]), &ask("p2")) {
        assert_eq!((written(&mut d, &r).0.as_str(), &r["paragraph"]), ("Figure 1. ", &json!("p3")));
    }
}

#[test]
fn l_image_reste_sur_la_page_de_sa_legende() {
    let start = with_body(&[text("Avant."), figure(), text("Fin.")]);
    let mut d = start.clone();
    play(&mut d, ask("p1"), true, "Thierry");
    let next = |d: &mut Docx| d.model().unwrap().paragraphs[1].look.keep_next;
    assert!(next(&mut d));
    // Ce lien ne se voit pas : il n'est le suivi de personne, et reste.
    assert!(changes(&mut d).iter().all(|c| c.kind != "format"), "{:?}", changes(&mut d));
    play(&mut d, json!({"op": "reject_all"}), true, "Marie Roy");
    assert!(next(&mut d));
}

#[test]
fn ce_qui_ne_se_legende_pas_le_dit() {
    let start = three();
    for (paragraph, why) in [("p1", "cette image a déjà une légende"), ("p0", "choisis l'image ou le tableau à légender"), ("n1.p0", "une légende se pose dans le corps du texte, pas dans une note, un en-tête ou un pied de page")] {
        assert_eq!(refused(&start, ask(paragraph), true, "Thierry"), why);
    }
    let start = with_body(&[with(r#"<w:pStyle w:val="Lgende"/>"#, &(run("Tableau ") + &field("SEQ Tableau", "1") + &run(". Un."))), table(&["a"], 2000), text("Fin.")]);
    assert_eq!(refused(&start, ask("p1"), true, "Thierry"), "ce tableau a déjà une légende");
}

#[test]
fn un_numero_tape_dans_son_texte_cede_au_vrai() {
    let start = with_body(&[text("Avant."), held(), text("Entre."), table(&["a", "b"], 2000), text("Fin.")]);
    let told = |paragraph: &str, label: Option<&str>, said: &str| json!({"op": "insert_caption", "paragraph": paragraph, "label": label, "text": said});
    for (label, said, want) in [
        (None, "Figure 7. Albédo", "Figure 1. Albédo"),
        (None, " Fig. 12 : Albédo ", "Figure 1. Albédo "),
        (None, "Tableau 2. Albédo", "Figure 1. Albédo"),
        (None, "Station 3 en juin", "Figure 1. Station 3 en juin"),
        (Some("Station"), "Station 3. Albédo", "Station 1. Albédo"),
        (None, "2014 et 2015", "Figure 1. 2014 et 2015"),
    ] {
        let mut d = start.clone();
        let r = play(&mut d, told("p1", label, said), true, "Thierry");
        assert_eq!(written(&mut d, &r).0, want, "{said}");
        assert_eq!((&r["of"], &r["paragraph"]), (&json!("p1"), &json!("p2")));
    }
    // Au-dessus, elle décale le tableau : la réponse dit où il est.
    let mut d = start.clone();
    let r = play(&mut d, told("p4", None, "Tableau 9. Aires"), true, "Thierry");
    assert_eq!((written(&mut d, &r).0.as_str(), &r["of"]), ("Tableau 1. Aires", &json!("p4")));
    let m = d.model().unwrap();
    let naming = |p: &str| atelier_docx::caption_edit::naming(&m, p).map(|p| p.text.as_str());
    assert_eq!([naming("p5"), naming("p1"), naming("p0")], [Some("Tableau 1. Aires"), None, None]);
    assert_eq!(atelier_docx::caption_edit::naming(&three().model().unwrap(), "p3").unwrap().text, "Figure 2. Deux.");
}

#[test]
fn le_chapitre_que_word_tient_reste_un_champ() {
    let head = |at: &str, n: &str| run("Figure ") + &field(r"STYLEREF 1 \s", at) + &run(".") + &field(r"SEQ Figure \* ARABIC \s 1", n) + &run(". Une.");
    let said = |inner: String| format!(r#"<w:p><w:pPr><w:pStyle w:val="Lgende"/></w:pPr>{inner}</w:p>"#);
    let start = with_body_and(&[chapter("Un", 0), figure(), said(head("1", "1")), chapter("Deux", 0), held(), text("Fin.")], &[("word/numbering.xml", &outline())]);
    for (mut d, _) in both_ways(&start, &json!({"op": "insert_caption", "paragraph": "p4", "text": "Deux."})) {
        let (texts, fields) = shown(&mut d);
        assert_eq!(texts[3], "Figure 2.1. Deux.");
        assert_eq!(fields[2..], [(r"STYLEREF 1 \s".to_string(), "2".to_string()), (r"SEQ Figure \* ARABIC \s 1".to_string(), "1".to_string())]);
    }
}
