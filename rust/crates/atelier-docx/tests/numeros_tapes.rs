//! Les numéros tapés à la main (Thierry, 2026-12-23 : « Oui, code tout ainsi »).
//! Le geste qui change l'ordre des figures les rend automatiques, dans les
//! légendes et partout où le texte les cite, sans changer un mot.

mod common;
use atelier_docx::Docx;
use atelier_docx::check::problems;
use atelier_docx::history;
use atelier_docx::session::{Session, apply_delta};
use common::legende::*;
use common::pose::*;
use common::*;
use serde_json::{Value, json};

/// Une légende tapée d'un bout à l'autre.
fn typed(t: &str) -> String {
    styled(t, r#"<w:pStyle w:val="Lgende"/>"#)
}

fn title(t: &str) -> String {
    styled(t, r#"<w:pStyle w:val="Titre1"/>"#)
}

/// La note 1, qui dit `t`, et son appel.
fn note(t: &str) -> (String, String) {
    let call = r#"<w:r><w:footnoteReference w:id="1"/></w:r>"#.to_string();
    (call, format!(r#"<w:footnotes {NS}><w:footnote w:id="1">{}</w:footnote></w:footnotes>"#, para(&run(t))))
}

/// Le texte du corps sans les images, et ses champs : leur code et ce qu'ils
/// montrent.
fn told(d: &mut Docx) -> (Vec<String>, Vec<(String, String)>) {
    let xml = d.document_xml().to_string();
    let doc = roxmltree::Document::parse(&xml).unwrap();
    let name = |n: &roxmltree::Node, k: &str| n.is_element() && n.tag_name().name() == k;
    let (mut all, mut open, mut shown): (Vec<(String, String)>, Vec<usize>, Vec<bool>) = (vec![], vec![], vec![]);
    for n in doc.descendants() {
        if name(&n, "fldChar") {
            match n.attributes().find(|a| a.name() == "fldCharType").unwrap().value() {
                "begin" => (open.push(all.len()), shown.push(false), all.push(Default::default())).0,
                "separate" => *shown.last_mut().unwrap() = true,
                _ => (open.pop(), shown.pop()).0.map(|_| ()).unwrap(),
            }
        } else if (name(&n, "instrText") || name(&n, "t")) && let Some(k) = open.last() {
            let to = if *shown.last().unwrap() { &mut all[*k].1 } else { &mut all[*k].0 };
            to.push_str(n.text().unwrap_or_default().trim());
        }
    }
    (texts(d).into_iter().filter(|t| t != "▣").collect(), all)
}

/// Le document après `op`, et ce qu'elle a rendu automatique : des légendes, des
/// numéros qui les citent.
fn after(start: &Docx, op: Value) -> (Docx, Value) {
    let mut d = start.clone();
    let before = problems(&mut d).unwrap();
    let r = play(&mut d, op, false, "Thierry");
    assert_eq!(problems(&mut d).unwrap(), before);
    (d, r["numbered"].clone())
}

/// Retire le premier paragraphe et celui qui le suit.
fn first_two() -> Value {
    json!({"op": "delete_range", "paragraph": "p0", "start": 0, "to": "p2", "end": 0})
}

#[test]
fn une_figure_deplacee_emporte_ses_numeros_tapes() {
    let (call, notes) = note("Comme sur la Fig. 3a, et non la figure 1.");
    let body = [
        text("Voir la Figure 1, les Figs. 2 et 3, et la figure 3b (Figures 1–3)."),
        figure(),
        typed("Figure 1. Un."),
        figure(),
        typed("Figure 2. Deux, à comparer à la figure 1."),
        figure(),
        typed("Figure 3. Trois."),
        para(&(run("Fin.") + &call)),
    ];
    let start = with_body_and(&body, &[("word/footnotes.xml", &notes)]);
    let now = [
        "Voir la Figure 2, les Figs. 3 et 1, et la figure 1b (Figures 2–1).",
        "Figure 1. Trois.",
        "Figure 2. Un.",
        "Figure 3. Deux, à comparer à la figure 2.",
    ];
    let [(mut plain, r), (mut tracked, _)] = both_ways(&start, &json!({"op": "move_figure", "paragraph": "p5", "to": "p1"}));
    assert_eq!(said(&mut plain), [&now[..], &["Fin.1", "Comme sur la Fig. 1a, et non la figure 2."]].concat());
    assert_eq!(said(&mut tracked)[..4], now);
    // Trois légendes ; six numéros du corps, un dans une légende, deux dans la note.
    assert_eq!(r["numbered"], json!({"captions": 3, "mentions": 9}));
    // Les numéros ne sont le suivi de personne.
    assert_eq!(changes(&mut tracked).len(), 4);
}

#[test]
fn les_codes_disent_ce_que_word_doit_compter() {
    // Une légende neuve range toutes les autres dans des champs, et ne dit que ce
    // qu'elle a dit.
    let codes = |said: &[&str]| {
        let mut body = vec![figure(), text("Entre.")];
        for t in said {
            if let Some(t) = t.strip_prefix('#') {
                body.push(title(t));
            } else {
                body.extend([figure(), typed(t)]);
            }
        }
        body.push(text("Fin."));
        let start = with_body(&body);
        let (mut d, _) = after(&start, json!({"op": "insert_caption", "paragraph": "p0", "label": "Carte"}));
        let (said, fields) = told(&mut d);
        let caps: Vec<String> = said.into_iter().filter(|t| t.contains("igure ") || t.contains("Table")).collect();
        (caps, fields.into_iter().filter(|(c, _)| c.contains("SEQ") && !c.contains("Carte")).map(|(c, t)| format!("{c} = {t}")).collect::<Vec<_>>())
    };
    let plain = r"SEQ Figure \* ARABIC";
    // Une suite ordinaire.
    let all = ["Figure 1. Un.", "Figure 2. Deux.", "Figure 3. Trois."];
    assert_eq!(codes(&all), (all.map(String::from).to_vec(), [1, 2, 3].map(|n| format!("{plain} = {n}")).to_vec()));
    // Deux moitiés d'une même figure ont le même numéro.
    let all = ["Figure 1a. Un.", "Figure 1b. Un encore.", "Figure 2. Deux."];
    assert_eq!(codes(&all), (all.map(String::from).to_vec(), vec![format!("{plain} = 1"), format!(r"{plain} \c = 1"), format!("{plain} = 2")]));
    // Un numéro qui manque : la suite saute.
    let all = ["Figure 1. Un.", "Figure 4. Quatre.", "Figure 5. Cinq."];
    assert_eq!(codes(&all).1, vec![format!("{plain} = 1"), format!(r"{plain} \r 4 = 4"), format!("{plain} = 5")]);
    // Elle repart à chaque chapitre.
    let all = ["#Un", "Figure 1. A.", "Figure 2. B.", "#Deux", "Figure 1. C.", "Figure 2. D."];
    assert_eq!(codes(&all).1, [1, 2, 1, 2].map(|n| format!(r"{plain} \s 1 = {n}")).to_vec());
    // Tout le document est le chapitre 3 d'une thèse.
    let all = ["Figure 5. A.", "Figure 6. B."];
    assert_eq!(codes(&all).1, vec![r"SEQ Figure \h \r 4 = ".to_string(), format!("{plain} = 5"), format!("{plain} = 6")]);
    // Le suffixe « S » fait une autre suite.
    let all = ["Figure 1. A.", "Figure S1. B.", "Figure 2. C.", "Figure S2. D."];
    assert_eq!(codes(&all).1, vec![format!("{plain} = 1"), r"SEQ Figure_S \* ARABIC = 1".into(), format!("{plain} = 2"), r"SEQ Figure_S \* ARABIC = 2".into()]);
}

/// Ce que devient `body` quand sa première figure s'en va.
fn shifted(body: &[String], parts: &[(&str, &str)]) -> (Vec<String>, Vec<(String, String)>, Value) {
    let mut all = vec![figure(), typed("Figure 1. Partante.")];
    all.extend_from_slice(body);
    let (mut d, r) = after(&with_body_and(&all, parts), first_two());
    let (said, fields) = told(&mut d);
    (said, fields, r)
}

#[test]
fn chaque_ecriture_d_un_numero_suit() {
    let figures = |last: u32| (2..=last).flat_map(|n| [figure(), typed(&format!("Figure {n}. Dit {n}."))]).collect::<Vec<_>>();
    let line = |t: &str| {
        let body = [vec![text(t)], figures(5)].concat();
        shifted(&body, &[]).0[0].clone()
    };
    for (was, now) in [
        ("La figure 2 montre 3 glaciers et 4 lacs.", "La figure 1 montre 3 glaciers et 4 lacs."),
        ("(fig. 3a, b et 4c)", "(fig. 2a, b et 3c)"),
        ("(Figs. 2–4, 5)", "(Figs. 1–3, 4)"),
        ("Figures 2, 3 and 5 show", "Figures 1, 2 and 4 show"),
        ("Fig.\u{a0}4 (panneau 2)", "Fig.\u{a0}3 (panneau 2)"),
        ("FIGURE 5", "FIGURE 4"),
        // Un an, une quantité, une autre figure que les siennes : on n'y touche pas.
        ("en 2002, 2 figures", "en 2002, 2 figures"),
        ("(Smith et al., 2020, Fig. 3)", "(Smith et al., 2020, Fig. 3)"),
        ("Figure 12 de leur article", "Figure 12 de leur article"),
        ("Table 2 et tableau 3", "Table 2 et tableau 3"),
    ] {
        assert_eq!(line(was), now, "{was}");
    }
}

#[test]
fn une_mention_se_coupe_ou_elle_est_ecrite() {
    let bold = |t: &str| format!(r#"<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">{t}</w:t></w:r>"#);
    let link = |inner: &str| format!(r#"<w:hyperlink w:anchor="_Ref9">{inner}</w:hyperlink>"#);
    let ins = |inner: &str| format!(r#"<w:ins w:id="900" w:author="Marie Roy" w:date="2026-01-01T00:00:00Z">{inner}</w:ins>"#);
    let del = |t: &str| format!(r#"<w:del w:id="901" w:author="Marie Roy" w:date="2026-01-01T00:00:00Z"><w:r><w:delText xml:space="preserve">{t}</w:delText></w:r></w:del>"#);
    let tail = [figure(), typed("Figure 2. Deux."), figure(), typed("Figure 3. Trois.")];
    let line = |p: String| {
        let (said, fields, r) = shifted(&[vec![para(&p)], tail.to_vec()].concat(), &[]);
        (said[0].clone(), fields.iter().filter(|(c, _)| c.starts_with("REF")).map(|(_, t)| t.clone()).collect::<Vec<_>>(), r["mentions"].clone())
    };
    // Deux dans le même run ; en gras ; dans un lien ; ajoutée, ou à côté d'un mot barré.
    assert_eq!(line(run("Figs. 2 et 3.")), ("Figs. 1 et 2.".into(), vec!["1".into(), "2".into()], json!(2)));
    assert_eq!(line(run("Voir ") + &bold("Fig. 2") + &run(".")), ("Voir Fig. 1.".into(), vec!["1".into()], json!(1)));
    assert_eq!(line(link(&run("Fig. 2"))), ("Fig. 1".into(), vec!["1".into()], json!(1)));
    assert_eq!(line(run("Voir ") + &ins(&run("la fig. 3")) + &run(".")), ("Voir la fig. 2.".into(), vec!["2".into()], json!(1)));
    assert_eq!(line(run("Voir ") + &del("la fig. 3") + &run("la fig. 2.")), ("Voir la fig. 1.".into(), vec!["1".into()], json!(1)));
    // Un numéro coupé entre deux runs garde ses deux allures ; coupé par un lien,
    // il reste comme il est.
    let ten: Vec<String> = (2..=11).flat_map(|n| [figure(), typed(&format!("Figure {n}. Dit {n}."))]).collect();
    let (said, fields, _) = shifted(&[vec![para(&(run("Fig. 1") + &bold("1") + &run(".")))], ten.clone()].concat(), &[]);
    assert_eq!((said[0].as_str(), fields[0].1.as_str()), ("Fig. 10.", "10"));
    let (said, _, _) = shifted(&[vec![para(&(run("Fig. 1") + &link(&run("1")) + &run(".")))], ten].concat(), &[]);
    assert_eq!(said[0], "Fig. 11.");
}

#[test]
fn deux_lignes_au_meme_numero_ne_font_qu_une_figure() {
    // Une liste des figures tapée : ses lignes suivent celles qu'elles nomment.
    let list = [text("Liste des figures"), text("Figure 2. Le bassin."), text("Figure 3. Le lac.")];
    let real = [title("Résultats"), figure(), typed("Figure 2. Le bassin."), figure(), typed("Figure 3. Le lac.")];
    let (said, fields, r) = shifted(&[&list[..], &real[..]].concat(), &[]);
    assert_eq!(said, ["Liste des figures", "Figure 1. Le bassin.", "Figure 2. Le lac.", "Résultats", "Figure 1. Le bassin.", "Figure 2. Le lac."]);
    assert_eq!((r, fields.iter().filter(|(c, _)| c.starts_with("REF")).count()), (json!({"captions": 3, "mentions": 2}), 2));
    // La même légende dans une autre langue.
    let body = [figure(), typed("Figure 2. Le bassin."), typed("Figure 2. The basin."), figure(), typed("Figure 3. Le lac."), typed("Figure 3. The lake.")];
    let (said, fields, _) = shifted(&body, &[]);
    assert_eq!(said, ["Figure 1. Le bassin.", "Figure 1. The basin.", "Figure 2. Le lac.", "Figure 2. The lake."]);
    assert_eq!(fields.iter().filter(|(c, _)| c.starts_with("SEQ")).count(), 2);
}

#[test]
fn les_numeros_d_un_chapitre() {
    // « 2.3 » : le chapitre reste tapé, la suite repart au suivant.
    let body = [
        title("Un"),
        text("Voir les figures 1.2, 1.3 et 2.1."),
        figure(),
        typed("Figure 1.1. A."),
        figure(),
        typed("Figure 1.2. B."),
        figure(),
        typed("Figure 1.3. C."),
        title("Deux"),
        figure(),
        typed("Figure 2.1. D."),
    ];
    let start = with_body(&body);
    let gone = json!({"op": "delete_range", "paragraph": "p2", "start": 0, "to": "p4", "end": 0});
    let (mut d, r) = after(&start, gone);
    assert_eq!(told(&mut d).0, ["Un", "Voir les figures 1.1, 1.2 et 2.1.", "Figure 1.1. B.", "Figure 1.2. C.", "Deux", "Figure 2.1. D."]);
    assert_eq!(r, json!({"captions": 4, "mentions": 3}));
    // Le même numéro dans deux chapitres : chacun parle de la sienne.
    let part = |t: &str, a: &str, b: &str| [title(t), text("Comme à la figure 2."), figure(), typed(&format!("Figure 1. {a}.")), figure(), typed(&format!("Figure 2. {b}."))];
    let start = with_body(&[part("Un", "A", "B"), part("Deux", "C", "D")].concat());
    let (mut d, _) = after(&start, json!({"op": "delete_range", "paragraph": "p8", "start": 0, "to": "p10", "end": 0}));
    assert_eq!(told(&mut d).0, ["Un", "Comme à la figure 2.", "Figure 1. A.", "Figure 2. B.", "Deux", "Comme à la figure 1.", "Figure 1. D."]);
}

#[test]
fn les_numeros_que_word_tient_deja_gardent_leurs_champs() {
    // Un document moitié Word, moitié tapé : les renvois tapés à une légende
    // automatique la suivent, et la légende tapée compte avec elle.
    let auto = |n: u32, said: &str| styled("", r#"<w:pStyle w:val="Lgende"/>"#).replace("</w:p>", &(run("Figure ") + &field(r"SEQ Figure \* ARABIC", &n.to_string()) + &run(&format!(". {said}")) + "</w:p>"));
    let body = [text("Voir la figure 2, la figure 3 et la figure 4."), figure(), auto(2, "Deux."), figure(), typed("Figure 3. Trois."), figure(), auto(4, "Quatre.")];
    let mut all = vec![figure(), auto(1, "Partante.")];
    all.extend_from_slice(&body);
    let (mut d, r) = after(&with_body(&all), first_two());
    let (said, fields) = told(&mut d);
    // La troisième, tapée, ne comptait pas pour Word : la dernière disait déjà 4
    // parce que quelqu'un l'avait écrit.
    assert_eq!(said, ["Voir la figure 1, la figure 2 et la figure 3.", "Figure 1. Deux.", "Figure 2. Trois.", "Figure 3. Quatre."]);
    assert_eq!(r, json!({"captions": 1, "mentions": 3}));
    assert_eq!(fields.iter().filter(|(c, _)| c.starts_with("SEQ")).count(), 3);
}

#[test]
fn un_geste_qui_ne_change_aucun_numero_laisse_tout_tel_quel() {
    let body = [text("Voir la figure 1."), figure(), typed("Figure 1. Un."), text("Au milieu."), figure(), typed("Figure 2. Deux."), text("Une ligne de trop.")];
    let start = with_body(&body);
    let quiet = |op: Value| {
        let mut d = start.clone();
        let r = play(&mut d, op.clone(), false, "Thierry");
        assert!(r["numbered"].is_null() && !d.document_xml().contains("instrText"), "{op}");
        told(&mut d).0
    };
    // Une ligne retirée, la dernière figure qui part, un numéro retapé à la main.
    quiet(json!({"op": "delete_range", "paragraph": "p6", "start": 0, "to": "p6", "end": 18}));
    quiet(json!({"op": "delete_range", "paragraph": "p4", "start": 0, "to": "p6", "end": 0}));
    assert_eq!(quiet(json!({"op": "replace_range", "paragraph": "p5", "start": 7, "end": 8, "with": "7"}))[3], "Figure 7. Deux.");
    assert_eq!(quiet(json!({"op": "delete_range", "paragraph": "p5", "start": 0, "to": "p5", "end": 10, "with": "Fig. 9."}))[3], "Fig. 9.Deux.");
    quiet(json!({"op": "move_figure", "paragraph": "p1", "to": "p3"}));
    // Toute la légende, sans son paragraphe : sa place reste, son numéro non.
    let (mut d, r) = after(&start, json!({"op": "delete_range", "paragraph": "p2", "start": 0, "to": "p2", "end": 13}));
    assert_eq!((told(&mut d).0, r), (["Voir la figure 1.", "", "Au milieu.", "Figure 1. Deux.", "Une ligne de trop."].map(String::from).to_vec(), json!({"captions": 2, "mentions": 1})));
    // Mais une légende neuve entre les deux, oui.
    let (mut d, r) = after(&with_body(&[&body[..4], &[figure()], &body[4..]].concat()), json!({"op": "insert_caption", "paragraph": "p4"}));
    assert_eq!(told(&mut d).0[1..5], ["Figure 1. Un.", "Au milieu.", "Figure 2. ", "Figure 3. Deux."]);
    assert_eq!(r, json!({"captions": 2, "mentions": 1}));
}

#[test]
fn les_equations_et_les_tableaux_comptent_a_part() {
    // Le numéro d'une équation est au bout de sa ligne.
    let math = r#"<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath>"#;
    let eq = |n: u32| para(&(run("\t") + math + &run(&format!("\t({n})"))));
    let body = [
        table(&["a"], 2000),
        text("Entre."),
        text("Voir l'éq. (2), les Eqs. (1)–(3), le tableau 1 et la figure 1."),
        eq(1),
        eq(2),
        eq(3),
        typed("Tableau 1. Deux."),
        table(&["b"], 2000),
        figure(),
        typed("Figure 1. Un."),
    ];
    let (mut d, r) = after(&with_body(&body), json!({"op": "insert_caption", "paragraph": "p0"}));
    let (said, fields) = told(&mut d);
    assert_eq!(said[3], "Voir l'éq. (2), les Eqs. (1)–(3), le tableau 2 et la figure 1.");
    assert_eq!(r, json!({"captions": 5, "mentions": 5}));
    for name in ["Equation", "Tableau", "Figure"] {
        assert!(fields.iter().any(|(c, _)| c.starts_with(&format!("SEQ {name} "))), "{name} : {fields:?}");
    }
    // Une équation qui part : le geste ne touche que les siennes.
    let (mut d, _) = after(&with_body(&body), json!({"op": "delete_range", "paragraph": "p3", "start": 0, "to": "p4", "end": 0}));
    assert_eq!(told(&mut d).0[2], "Voir l'éq. (1), les Eqs. (1)–(2), le tableau 1 et la figure 1.");
}

#[test]
fn le_journal_rejoue_le_meme_document() {
    let (call, notes) = note("Voir la Fig. 2.");
    let body = [text("Voir les figures 1 et 2."), figure(), typed("Figure 1. Un."), figure(), typed("Figure 2. Deux."), para(&(run("Fin.") + &call))];
    let start = with_body_and(&body, &[("word/footnotes.xml", &notes)]);
    let op = json!({"op": "move_figure", "paragraph": "p3", "to": "p1"});
    history::set_root(std::env::temp_dir().join(format!("atelier-docx-numeros-tapes-{}", std::process::id())));
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("article.docx");
    std::fs::write(&path, start.to_bytes().unwrap()).unwrap();
    let mut s = Session::open(&path).unwrap();
    let full = |s: &Session| {
        let mut v = serde_json::to_value(s.model()).unwrap();
        v["styles"] = s.styles().clone();
        v
    };
    let was = full(&s);
    let out = s.apply(None, &op, true, &sig("Thierry")).unwrap();
    assert_eq!(out.result["numbered"], json!({"captions": 2, "mentions": 3}));
    // La page reçoit tout ce qui a changé.
    assert_eq!(apply_delta(&was, &out.delta).unwrap()["paragraphs"], full(&s)["paragraphs"]);
    // Un seul ⌘Z rend le document de départ, numéros tapés compris.
    s.undo(&out.revision, false).unwrap();
    assert_eq!(full(&s)["paragraphs"], was["paragraphs"]);
    // Rejoué, le geste écrit les mêmes signets.
    let [a, b] = [(); 2].map(|()| {
        let mut d = start.clone();
        play(&mut d, op.clone(), true, "Thierry");
        d.document_xml().to_string()
    });
    assert!(a == b && a.contains("_Ref"));
}

/// Des documents au hasard : chaque numéro continue de nommer la même figure.
#[test]
fn au_hasard_chaque_numero_nomme_toujours_sa_figure() {
    let mut seed = 20261224u64;
    let mut dice = |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % n as u64) as usize
    };
    // Une phrase, et les figures qu'elle nomme : `{0}`, `{1}`.
    let phrases = ["La figure {0} montre tout.", "(Fig. {0}a, b)", "Les Figs. {0} et {1}, en 2003.", "Voir Figure {0} (tableau 1, Figure {1}c).", "Rien ici, sauf 3 lacs.", "FIG. {0}, puis fig.\u{a0}{1}"];
    for round in 0..10 {
        let n = 2 + dice(9);
        // Les blocs : une figure et sa légende (`Some(k)`), ou une phrase.
        let mut blocks: Vec<(Option<usize>, String)> = Vec::new();
        for k in 0..n {
            for _ in 0..dice(3) {
                let said = phrases[dice(phrases.len())];
                let named = [dice(n), dice(n)];
                blocks.push((None, said.replace("{0}", &format!("<{}>", named[0])).replace("{1}", &format!("<{}>", named[1]))));
            }
            let about = if dice(3) == 0 { format!("Comme la figure <{}>.", dice(n)) } else { "Une vue.".into() };
            blocks.push((Some(k), about));
        }
        blocks.push((None, "Fin.".into()));
        // Ce que dit la page quand la figure `k` a le numéro `at(k)`.
        let page = |blocks: &[(Option<usize>, String)], gone: &dyn Fn(usize) -> Option<usize>| -> Vec<String> {
            let order: Vec<usize> = blocks.iter().filter_map(|b| b.0).collect();
            let number = |k: usize| gone(k).unwrap_or_else(|| order.iter().position(|x| *x == k).unwrap() + 1).to_string();
            let said = |t: &str| (0..n).fold(t.to_string(), |t, k| t.replace(&format!("<{k}>"), &number(k)));
            blocks.iter().map(|(k, t)| k.map_or_else(|| said(t), |k| format!("Figure {}. {}", number(k), said(t)))).collect()
        };
        let none = |_: usize| None;
        let body: Vec<String> = blocks.iter().zip(page(&blocks, &none)).flat_map(|((k, _), t)| if k.is_some() { vec![figure(), typed(&t)] } else { vec![text(&t)] }).collect();
        // Le rang du premier paragraphe de chaque bloc.
        let rank = |b: usize| blocks[..b].iter().map(|(k, _)| 1 + usize::from(k.is_some())).sum::<usize>();
        let figures: Vec<usize> = (0..blocks.len()).filter(|b| blocks[*b].0.is_some()).collect();
        let from = figures[dice(figures.len())];
        let mut now = blocks.clone();
        let block = now.remove(from);
        let k = block.0.unwrap();
        let was = k + 1;
        let (op, now) = if round % 2 == 0 {
            // Avant un autre bloc.
            let to = dice(blocks.len());
            if to == from || to == from + 1 {
                continue;
            }
            now.insert(if to > from { to - 1 } else { to }, block);
            (json!({"op": "move_figure", "paragraph": format!("p{}", rank(from)), "to": format!("p{}", rank(to))}), page(&now, &none))
        } else {
            let gone = move |x: usize| (x == k).then_some(was);
            (json!({"op": "delete_range", "paragraph": format!("p{}", rank(from)), "start": 0, "to": format!("p{}", rank(from) + 2), "end": 0}), page(&now, &gone))
        };
        for (mut d, _) in both_ways(&with_body(&body), &op) {
            let shown: Vec<String> = told(&mut d).0.into_iter().filter(|t| !t.is_empty()).collect();
            assert_eq!(shown, now, "{op}\n{body:#?}");
        }
    }
}

#[test]
fn une_legende_en_suivi_ou_dans_un_tableau() {
    let by = |kind: &str, id: u32, inner: &str| format!(r#"<w:{kind} w:id="{id}" w:author="Marie Roy" w:date="2026-01-01T00:00:00Z">{inner}</w:{kind}>"#);
    let struck = |t: &str| by("del", 900, &format!(r#"<w:r><w:delText xml:space="preserve">{t}</w:delText></w:r>"#));
    let line = |inner: String| format!(r#"<w:p><w:pPr><w:pStyle w:val="Lgende"/></w:pPr>{inner}</w:p>"#);
    // Barrée, une légende ne compte plus ; ajoutée, elle compte ; un chiffre
    // corrigé en suivi vaut ce qu'il dit maintenant.
    let body = [
        text("Voir la figure 1 et la figure 2."),
        figure(),
        line(struck("Figure 1. Retirée.")),
        figure(),
        line(by("ins", 902, &run("Figure 1. Ajoutée."))),
        figure(),
        line(run("Figure ") + &struck("3") + &by("ins", 903, &run("2")) + &run(". Corrigée.")),
    ];
    let (mut d, r) = after(&with_body(&body), json!({"op": "insert_caption", "paragraph": "p1"}));
    let (said, _) = told(&mut d);
    assert_eq!(said, ["Voir la figure 2 et la figure 3.", "Figure 1. ", "", "Figure 2. Ajoutée.", "Figure 3. Corrigée."]);
    assert_eq!(r, json!({"captions": 2, "mentions": 2}));
    // Deux figures rangées dans un tableau, qui s'en vont avec lui.
    let cell = |k: u32| format!("<w:tc><w:tcPr><w:tcW w:w=\"2000\" w:type=\"dxa\"/></w:tcPr>{}{}</w:tc>", figure(), typed(&format!("Figure {k}. Case {k}.")));
    let grid = r#"<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>"#;
    let plate = format!(r#"<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>{grid}<w:tr>{}{}</w:tr></w:tbl>"#, cell(1), cell(2));
    let start = with_body(&[text("Voir la figure 3."), plate, text("Entre."), figure(), typed("Figure 3. Après.")]);
    let [(mut plain, r), _] = both_ways(&start, &json!({"op": "delete_table", "paragraph": "p1"}));
    assert_eq!((told(&mut plain).0, &r["numbered"]), (["Voir la figure 1.", "Entre.", "Figure 1. Après."].map(String::from).to_vec(), &json!({"captions": 3, "mentions": 1})));
}
