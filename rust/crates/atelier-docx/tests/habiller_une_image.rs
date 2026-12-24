//! Une image dans le texte (Thierry, 2026-12-23 : « les images, on peut les
//! mettre pas juste entre deux du texte mais insérer dans le texte ») : les
//! mots coulent autour d'elle, sa légende la suit, et Word lit la même page.

mod common;
use atelier_docx::Docx;
use atelier_docx::check::problems;
use atelier_docx::float::Float;
use atelier_docx::session::{Session, apply_delta};
use common::pose::*;
use common::*;
use serde_json::{Value, json};

const LEGEND: &str = "Figure 1. La zone.";

/// « Un deux. », l'image seule sur sa ligne (300 × 200 px), « Trois quatre. ».
fn alone() -> Docx {
    laid(&[text("Un deux."), text("Trois quatre.")], "p0", 8)
}

/// Une image haute posée seule sur sa ligne à `at` du paragraphe `to`.
fn laid(body: &[String], to: &str, at: usize) -> Docx {
    let mut d = doc(body);
    play(&mut d, json!({"op": "insert_image", "paragraph": to, "at": at, "place": "own", "alt": "Carte", "data": data(300, 200)}), false, "Thierry");
    d
}

/// Habille l'image comme `ask` le dit. Le suivi n'y change rien : ni la page, ni
/// la réponse, ni le nombre de suivis. Rend la réponse.
fn wrap(d: &mut Docx, paragraph: &str, index: usize, ask: Value) -> Value {
    let mut op = json!({"op": "wrap_image", "paragraph": paragraph, "index": index});
    op.as_object_mut().unwrap().extend(ask.as_object().unwrap().clone());
    let (before, was) = (problems(d).unwrap(), changes(d).len());
    let mut other = d.clone();
    let (a, b) = (play(d, op.clone(), false, "Thierry"), play(&mut other, op.clone(), true, "Thierry"));
    assert_eq!((d.document_xml(), &a), (other.document_xml(), &b), "le même geste, suivi ou non : {op}");
    assert_eq!((problems(d).unwrap(), changes(d).len(), &a["changes"]), (before, was, &json!([])), "{op}");
    let p = d.model().unwrap().paragraphs.into_iter().find(|p| a["paragraph"] == json!(p.id)).unwrap();
    assert!(p.segments.iter().filter(|s| s.media.is_some()).nth(a["index"].as_u64().unwrap() as usize).is_some(), "l'image est là où la réponse le dit : {a}");
    a
}

/// L'habillage de la `index`-ième image du paragraphe.
fn float(d: &mut Docx, paragraph: &str, index: usize) -> Option<Float> {
    let p = d.model().unwrap().paragraphs.into_iter().find(|p| p.id == paragraph).unwrap();
    p.segments.into_iter().filter(|s| s.media.is_some()).nth(index).unwrap().float
}

/// Ce que dit un habillage : sa sorte, sa place dans la colonne, sa hauteur.
fn told_by(f: &Float) -> (&str, Result<&str, f32>, f32) {
    (f.wrap, f.align.ok_or(f.x), f.y)
}

/// Le cadre de chaque paragraphe.
fn frames(d: &mut Docx) -> Vec<Option<Float>> {
    d.model().unwrap().paragraphs.into_iter().map(|p| p.frame).collect()
}

#[test]
fn seule_sur_sa_ligne_elle_entre_dans_le_texte_voisin() {
    let mut d = alone();
    let start = page(&mut d);
    let r = wrap(&mut d, "p1", 0, json!({"wrap": "square"}));
    assert_eq!((texts(&mut d), r["paragraph"].clone()), (vec!["Un deux.".into(), "▣Trois quatre.".into()], json!("p1")));
    let f = float(&mut d, "p1", 0).unwrap();
    // Au milieu, comme sa ligne ; l'air que laisse Word autour.
    assert_eq!((told_by(&f), f.gap, f.side), (("square", Ok("center"), 0.0), [3.6, 9.0, 3.6, 9.0], None));
    // Et retour : sa ligne à elle, devant le même texte.
    let r = wrap(&mut d, "p1", 0, json!({"wrap": "inline"}));
    assert_eq!((page(&mut d), r["paragraph"].clone()), (start, json!("p1")));
    assert_eq!(float(&mut d, "p1", 0), None);

    // Pas de texte après elle : celui d'avant. Un titre n'est pas du texte à côté
    // d'un tableau : les lignes vides se sautent, un tableau arrête.
    let after = |body: &[String], to: &str, at: usize| {
        let mut d = laid(body, to, at);
        let k = texts(&mut d).iter().position(|t| t == "▣").unwrap();
        wrap(&mut d, &format!("p{k}"), 0, json!({"wrap": "square"}));
        texts(&mut d)
    };
    assert_eq!(after(&[text("Un deux.")], "p0", 8), ["▣Un deux."]);
    assert_eq!(after(&[text("Un."), text(" "), text("Deux.")], "p0", 3), ["Un.", " ", "▣Deux."]);
    assert_eq!(after(&[text("Un."), table(&["Zone"], 3000)], "p0", 3), ["▣Un.", "Zone"]);
    assert_eq!(after(&[table(&["Zone"], 3000), text("")], "p1", 0), ["Zone", "▣"], "rien autour : elle reste où elle est");
}

#[test]
fn chaque_habillage_se_lit_comme_il_s_ecrit() {
    let mut d = alone();
    for (way, mark) in [("square", "<wp:wrapSquare wrapText=\"bothSides\"/>"), ("topAndBottom", "<wp:wrapTopAndBottom/>"), ("behind", "behindDoc=\"1\""), ("front", "<wp:wrapNone/>")] {
        wrap(&mut d, "p1", 0, json!({"wrap": way}));
        assert_eq!(float(&mut d, "p1", 0).unwrap().wrap, way);
        assert!(d.document_xml().contains(mark), "{way}");
        assert_eq!(texts(&mut d), ["Un deux.", "▣Trois quatre."]);
    }
    // Sans dire comment, une place la sort de la ligne, les mots autour.
    let mut d = alone();
    wrap(&mut d, "p1", 0, json!({"align": "right", "y": 12.0}));
    assert_eq!(told_by(&float(&mut d, "p1", 0).unwrap()), ("square", Ok("right"), 12.0));
    // Ce qu'on ne dit pas reste.
    wrap(&mut d, "p1", 0, json!({"x": 40.5}));
    assert_eq!(told_by(&float(&mut d, "p1", 0).unwrap()), ("square", Err(40.5), 12.0));
    wrap(&mut d, "p1", 0, json!({"wrap": "front"}));
    assert_eq!(told_by(&float(&mut d, "p1", 0).unwrap()), ("front", Err(40.5), 12.0));
    wrap(&mut d, "p1", 0, json!({"align": "left", "y": -30.0}));
    assert_eq!(told_by(&float(&mut d, "p1", 0).unwrap()), ("front", Ok("left"), -30.0));
    let r = wrap(&mut d, "p1", 0, json!({"width": 150}));
    let p = &d.model().unwrap().paragraphs[1];
    assert_eq!((p.segments[0].width, p.segments[0].height, r["index"].clone()), (Some(150), Some(100), json!(0)));
}

#[test]
fn elle_s_ancre_au_paragraphe_ou_on_la_pose() {
    let body = [text("Un."), text("Deux."), text("Trois."), text("Quatre.")];
    let mut d = laid(&body, "p0", 3);
    wrap(&mut d, "p1", 0, json!({"wrap": "square"}));
    assert_eq!(texts(&mut d), ["Un.", "▣Deux.", "Trois.", "Quatre."]);
    // Une fois hors de la ligne, aucun de ses pas ne se suit.
    for (to, want) in [("p3", ["Un.", "Deux.", "Trois.", "▣Quatre."]), ("p0", ["▣Un.", "Deux.", "Trois.", "Quatre."]), ("id:0000A002", ["Un.", "Deux.", "▣Trois.", "Quatre."]), ("p2", ["Un.", "Deux.", "▣Trois.", "Quatre."])] {
        let k = texts(&mut d).iter().position(|t| t.starts_with('▣')).unwrap();
        let r = wrap(&mut d, &format!("p{k}"), 0, json!({"to": to, "x": 10.0, "y": 5.0}));
        assert_eq!(texts(&mut d), want, "{to}");
        assert_eq!(told_by(&float(&mut d, r["paragraph"].as_str().unwrap(), 0).unwrap()), ("square", Err(10.0), 5.0));
    }
    // Deux images dans le même texte gardent chacune leur place.
    play(&mut d, json!({"op": "insert_image", "paragraph": "p0", "at": 0, "data": data(20, 20)}), false, "Thierry");
    wrap(&mut d, "p0", 0, json!({"wrap": "square"}));
    let r = wrap(&mut d, "p0", 0, json!({"to": "p2", "align": "left"}));
    assert_eq!((texts(&mut d), r["index"].clone()), (vec!["Un.".into(), "Deux.".into(), "▣▣Trois.".into(), "Quatre.".into()], json!(0)));
    let [new, old] = [0, 1].map(|k| float(&mut d, "p2", k).unwrap());
    assert_eq!((told_by(&new), told_by(&old)), (("square", Ok("left"), 0.0), ("square", Err(10.0), 5.0)));
    assert!(new.z > old.z, "la dernière posée est au-dessus");
}

#[test]
fn posee_ailleurs_dans_son_texte_elle_s_y_ancre_en_tete() {
    // Entre deux mots, puis habillée sur place : son ancre reste où elle était.
    let mut d = doc(&[text("Un deux trois."), text("Quatre.")]);
    play(&mut d, json!({"op": "insert_image", "paragraph": "p0", "at": 8, "place": "line", "data": data(20, 20)}), false, "Thierry");
    let line = d.clone();
    wrap(&mut d, "p0", 0, json!({"wrap": "square"}));
    assert_eq!(texts(&mut d), ["Un deux ▣trois.", "Quatre."]);
    // Un long paragraphe continue sur la feuille suivante : lâchée plus haut,
    // elle ne doit pas y rester avec le mot qui la portait.
    for mut d in [d, line] {
        let r = wrap(&mut d, "p0", 0, json!({"wrap": "square", "to": "p0", "x": 12.0, "y": 30.0}));
        assert_eq!((texts(&mut d), r["index"].clone()), (vec!["▣Un deux trois.".into(), "Quatre.".into()], json!(0)));
        assert_eq!(told_by(&float(&mut d, "p0", 0).unwrap()), ("square", Err(12.0), 30.0));
        // Déjà en tête, elle n'en bouge plus ; sans le dire, sa place seule change.
        let was = d.document_xml().len();
        wrap(&mut d, "p0", 0, json!({"to": "p0", "x": 13.0}));
        assert_eq!((texts(&mut d)[0].as_str(), d.document_xml().len()), ("▣Un deux trois.", was));
    }
}

#[test]
fn tiree_du_fil_du_texte_jusqu_a_un_autre_paragraphe_elle_se_suit() {
    let body = [text("Un."), text("Deux."), text("Trois."), text("Quatre.")];
    let mut d = laid(&body, "p0", 3);
    let start = page(&mut d);
    // À côté : c'est encore sa place.
    for to in ["p0", "p2"] {
        wrap(&mut d.clone(), "p1", 0, json!({"to": to}));
    }
    let op = json!({"op": "wrap_image", "paragraph": "p1", "index": 0, "to": "p4", "align": "right"});
    let [mut plain, tracked] = both_ways(&d, &op);
    assert_eq!(texts(&mut plain.0), ["Un.", "Deux.", "Trois.", "▣Quatre."]);
    let mut t = tracked.0;
    assert_eq!(texts(&mut t), ["Un.", "", "Deux.", "Trois.", "▣Quatre."]);
    assert_eq!(told_by(&float(&mut t, "p4", 0).unwrap()), ("square", Ok("right"), 0.0));
    let c = changes(&mut t);
    // Barrée ici avec sa ligne, ajoutée là : un seul geste.
    assert_eq!(c.iter().map(|x| x.kind.as_str()).collect::<Vec<_>>(), ["paragraph-del", "del", "ins"]);
    assert!(c.iter().all(|x| x.group == Some(c[2].id)), "{c:?}");
    play(&mut t, json!({"op": "reject", "id": c[0].id}), true, "Marie Roy");
    assert_eq!(page(&mut t), start);
}

/// L'image seule sur sa ligne, sa légende dessous.
fn captioned(rest: &[String]) -> Docx {
    laid(&[&[text("Un deux."), text(LEGEND)], rest].concat(), "p0", 8)
}

#[test]
fn une_figure_garde_sa_legende_avec_elle() {
    let mut d = captioned(&[text("Trois quatre."), text("Cinq.")]);
    let start = page(&mut d);
    let r = wrap(&mut d, "p1", 0, json!({"wrap": "square", "align": "left"}));
    // Un cadre : des paragraphes ordinaires, à côté du texte qui les suit.
    assert_eq!((page(&mut d), r["paragraph"].clone()), (start.clone(), json!("p1")));
    let f = frames(&mut d);
    let one = f[1].clone().unwrap();
    assert_eq!((told_by(&one), one.w, one.gap), (("square", Ok("left"), 0.05), Some(225.0), [3.6, 9.0, 3.6, 9.0]));
    assert_eq!(f, [None, Some(one.clone()), Some(one), None, None]);
    assert_eq!(float(&mut d, "p1", 0), None);

    // Ailleurs, à une autre taille, haut et bas : les deux suivent, sans suivi.
    let r = wrap(&mut d, "p1", 0, json!({"wrap": "topAndBottom", "to": "p4", "x": 0.0, "y": 24.0, "width": 200}));
    assert_eq!((texts(&mut d), r["paragraph"].clone()), (["Un deux.", "Trois quatre.", "▣", LEGEND, "Cinq."].map(String::from).to_vec(), json!("p2")));
    let f = frames(&mut d);
    let one = f[2].clone().unwrap();
    // Zéro est un code pour Word : un vingtième de point le dit.
    assert_eq!((told_by(&one), one.w), (("topAndBottom", Err(0.05), 24.0), Some(150.0)));
    assert_eq!((f[3].as_ref(), f[4].as_ref()), (Some(&one), None));

    // Derrière le texte : l'image seule ; sa légende se lit comme avant.
    let mut back = d.clone();
    wrap(&mut back, "p2", 0, json!({"wrap": "behind"}));
    assert_eq!((texts(&mut back), frames(&mut back).iter().flatten().count()), (["Un deux.", "Trois quatre.", &format!("▣{LEGEND}"), "Cinq."].map(String::from).to_vec(), 0));

    // Dans la ligne, puis entre deux paragraphes : le cadre s'en va.
    for op in [json!({"op": "wrap_image", "paragraph": "p2", "index": 0, "wrap": "inline"}), json!({"op": "move_figure", "paragraph": "p2", "to": "p1"})] {
        let mut d = d.clone();
        play(&mut d, op, true, "Thierry");
        assert_eq!((frames(&mut d).iter().flatten().count(), changes(&mut d).len()), (0, 0));
        assert_eq!(texts(&mut d).iter().filter(|t| *t == LEGEND).count(), 1);
    }
}

#[test]
fn separee_de_sa_legende_une_figure_la_retrouve() {
    // Derrière ou devant le texte, l'image va seule ; de nouveau dans le texte,
    // les deux se rejoignent. Chaque fois, elle garde sa place dans la colonne.
    for way in ["behind", "front"] {
        let mut d = captioned(&[text("Trois quatre.")]);
        wrap(&mut d, "p1", 0, json!({"wrap": "square", "align": "right"}));
        wrap(&mut d, "p1", 0, json!({"wrap": way}));
        assert_eq!(texts(&mut d), ["Un deux.", &format!("▣{LEGEND}"), "Trois quatre."]);
        assert_eq!(told_by(&float(&mut d, "p1", 0).unwrap()), (way, Ok("right"), 0.0));
        assert!(d.model().unwrap().paragraphs[1].figure.is_none(), "ancrée à sa légende, elle ne tient plus à elle");
        let r = wrap(&mut d, "p1", 0, json!({"wrap": "square"}));
        assert_eq!((texts(&mut d), &r["paragraph"]), (["Un deux.", "▣", LEGEND, "Trois quatre."].map(String::from).to_vec(), &json!("p1")));
        let f = frames(&mut d);
        assert_eq!((told_by(f[1].as_ref().unwrap()), &f[1] == &f[2], f[3].is_none()), (("square", Ok("right"), 0.05), true, true));
    }
    // Une légende tapée dans le paragraphe de l'image : un seul paragraphe, un
    // seul cadre.
    let mut d = doc(&[text("Un deux."), text(LEGEND), text("Trois quatre.")]);
    play(&mut d, json!({"op": "insert_image", "paragraph": "p1", "at": 0, "place": "line", "data": data(300, 200)}), false, "Thierry");
    let start = page(&mut d);
    wrap(&mut d, "p1", 0, json!({"wrap": "square", "align": "left"}));
    let f = frames(&mut d);
    assert_eq!((page(&mut d), told_by(f[1].as_ref().unwrap()), f.iter().flatten().count()), (start.clone(), ("square", Ok("left"), 0.05), 1));
    wrap(&mut d, "p1", 0, json!({"wrap": "inline"}));
    assert_eq!((page(&mut d), frames(&mut d).iter().flatten().count()), (start, 0));
}

#[test]
fn un_cadre_se_pose_devant_du_texte_et_ne_se_mele_pas_a_un_autre() {
    // Une ligne vide, un titre : la figure se pose devant le texte à côté.
    let mut d = captioned(&[text(""), text("Trois.")]);
    wrap(&mut d, "p1", 0, json!({"wrap": "square"}));
    assert_eq!(texts(&mut d), ["Un deux.", "", "▣", LEGEND, "Trois."]);
    // Rien après elle : le texte d'avant.
    let mut d = captioned(&[]);
    let r = wrap(&mut d, "p1", 0, json!({"wrap": "square"}));
    assert_eq!((texts(&mut d), r["paragraph"].clone()), (vec!["▣".into(), LEGEND.into(), "Un deux.".into()], json!("p0")));

    // Deux figures voisines, dites pareil, ne font pas un seul cadre.
    let mut d = captioned(&[text("Trois.")]);
    play(&mut d, json!({"op": "insert_image", "paragraph": "p2", "at": 18, "place": "own", "data": data(300, 200)}), false, "Thierry");
    play(&mut d, json!({"op": "insert_paragraph", "after": "p3", "text": "Figure 2. L'autre."}), false, "Thierry");
    wrap(&mut d, "p3", 0, json!({"wrap": "square", "align": "left"}));
    play(&mut d, json!({"op": "wrap_image", "paragraph": "p1", "index": 0, "to": "p3", "align": "left"}), false, "Thierry");
    let f = frames(&mut d);
    assert_eq!((f[1] == f[2], f[3] == f[4], f[1] == f[3]), (true, true, false), "{f:?}");
    // Celle du dessus part seule, sans prendre l'autre.
    wrap(&mut d, "p1", 0, json!({"wrap": "inline"}));
    let f = frames(&mut d);
    assert_eq!((f[1].is_some(), f[2].is_some(), f[3].is_some(), f[4].is_some()), (false, false, true, true));

    let mut d = captioned(&[text("Trois quatre."), text("Cinq."), text("Six.")]);
    let start = page(&mut d);
    let op = json!({"op": "wrap_image", "paragraph": "p1", "index": 0, "to": "p5", "align": "right"});
    let [mut plain, mut tracked] = both_ways(&d, &op);
    assert_eq!(texts(&mut plain.0), ["Un deux.", "Trois quatre.", "Cinq.", "▣", LEGEND, "Six."]);
    assert_eq!(frames(&mut tracked.0).iter().flatten().count(), 2, "la neuve seulement");
    let c = changes(&mut tracked.0);
    play(&mut tracked.0, json!({"op": "reject", "id": c[0].id}), true, "Marie Roy");
    assert_eq!(page(&mut tracked.0), start);
}

#[test]
fn elle_revient_dans_le_fil_du_texte_la_ou_on_la_porte() {
    let body = [text("Un deux."), text("Trois quatre."), text("Cinq.")];
    let go = |op: Value, size: (u32, u32)| {
        let mut d = doc(&body);
        play(&mut d, json!({"op": "insert_image", "paragraph": "p1", "at": 0, "data": data(size.0, size.1)}), false, "Thierry");
        wrap(&mut d, "p1", 0, json!({"wrap": "square"}));
        let mut op = op;
        op["paragraph"] = "p1".into();
        op["index"] = 0.into();
        let before = problems(&mut d).unwrap();
        let r = play(&mut d, op, true, "Thierry");
        assert_eq!((problems(&mut d).unwrap(), changes(&mut d).len()), (before, 0));
        assert!(!d.document_xml().contains("<wp:anchor"), "elle est dans la ligne");
        (texts(&mut d), r["paragraph"].as_str().unwrap().to_string(), r["at"].clone())
    };
    let (small, tall) = ((20, 20), (300, 200));
    // Haute, elle a sa ligne ; petite, elle se tient entre deux mots.
    assert_eq!(go(json!({"op": "wrap_image", "wrap": "inline"}), tall).0, ["Un deux.", "▣", "Trois quatre.", "Cinq."]);
    assert_eq!(go(json!({"op": "wrap_image", "wrap": "inline"}), small).0, ["Un deux.", "▣Trois quatre.", "Cinq."]);
    // Portée ailleurs : entre deux mots, entre deux paragraphes, dans son propre texte.
    assert_eq!(go(json!({"op": "move_image", "to": "p0", "at": 3}), small), (vec!["Un ▣deux.".into(), "Trois quatre.".into(), "Cinq.".into()], "p0".into(), json!(3)));
    assert_eq!(go(json!({"op": "move_image", "to": "p1", "at": 7}), small), (vec!["Un deux.".into(), "Trois ▣quatre.".into(), "Cinq.".into()], "p1".into(), json!(6)));
    assert_eq!(go(json!({"op": "move_image", "to": "p2", "at": 0, "place": "own"}), tall), (vec!["Un deux.".into(), "Trois quatre.".into(), "▣".into(), "Cinq.".into()], "p2".into(), json!(0)));
    assert_eq!(go(json!({"op": "move_image", "to": "p1", "at": 1}), small).0, ["Un deux.", "▣Trois quatre.", "Cinq."], "à son ancre");
}

#[test]
fn un_ajout_en_attente_reste_un_ajout() {
    let mut d = doc(&[text("Un deux."), text("Trois quatre.")]);
    let start = page(&mut d);
    play(&mut d, json!({"op": "insert_image", "paragraph": "p0", "at": 8, "place": "own", "data": data(300, 200)}), true, "Marie Roy");
    let who = |d: &mut Docx| changes(d).iter().map(|c| (c.kind.clone(), c.author.clone())).collect::<Vec<_>>();
    for ask in [json!({"wrap": "square"}), json!({"to": "p0"}), json!({"wrap": "inline"}), json!({"wrap": "behind"})] {
        let k = texts(&mut d).iter().position(|t| t.starts_with('▣')).unwrap();
        let mut op = json!({"op": "wrap_image", "paragraph": format!("p{k}"), "index": 0});
        op.as_object_mut().unwrap().extend(ask.as_object().unwrap().clone());
        play(&mut d, op, true, "Thierry");
        assert!(who(&mut d).contains(&("ins".into(), "Marie Roy".into())), "{ask} : {:?}", who(&mut d));
    }
    play(&mut d, json!({"op": "reject_all"}), true, "Thierry");
    assert_eq!(page(&mut d), start);
    // Son propre ajout porté ailleurs : un ajout, sans rien de barré.
    let mut d = doc(&[text("Un deux."), text("Trois."), text("Quatre.")]);
    let start = page(&mut d);
    play(&mut d, json!({"op": "insert_image", "paragraph": "p0", "at": 8, "place": "own", "data": data(300, 200)}), true, "Thierry");
    play(&mut d, json!({"op": "wrap_image", "paragraph": "p1", "index": 0, "to": "p3"}), true, "Thierry");
    assert_eq!((texts(&mut d), who(&mut d)), (vec!["Un deux.".into(), "Trois.".into(), "▣Quatre.".into()], vec![("ins".into(), "Thierry".into())]));
    play(&mut d, json!({"op": "reject_all"}), true, "Thierry");
    assert_eq!(page(&mut d), start);
    // Un ajout partagé avec du texte : l'image emporte la sienne.
    let mut d = doc(&[text("Un."), text("Deux.")]);
    play(&mut d, json!({"op": "insert", "paragraph": "p0", "at": 3, "with": " Encore."}), true, "Marie Roy");
    play(&mut d, json!({"op": "insert_image", "paragraph": "p0", "at": 7, "data": data(20, 20)}), true, "Marie Roy");
    let mut op = json!({"op": "wrap_image", "paragraph": "p0", "index": 0, "wrap": "square"});
    play(&mut d, op.clone(), true, "Thierry");
    op["to"] = "p1".into();
    play(&mut d, op, true, "Thierry");
    assert_eq!(texts(&mut d), ["Un. Encore.", "▣Deux."]);
    assert!(changes(&mut d).iter().all(|c| c.author == "Marie Roy"));
    play(&mut d, json!({"op": "reject_all"}), true, "Thierry");
    assert_eq!(texts(&mut d), ["Un.", "Deux."]);
}

#[test]
fn une_autre_image_a_sa_place_garde_son_habillage() {
    let mut d = alone();
    wrap(&mut d, "p1", 0, json!({"wrap": "topAndBottom", "x": 30.0, "y": 8.0}));
    let was = float(&mut d, "p1", 0);
    for tracked in [false, true] {
        let mut d = d.clone();
        let before = problems(&mut d).unwrap();
        play(&mut d, json!({"op": "replace_image", "paragraph": "p1", "index": 0, "alt": "Coupe", "data": data(300, 100)}), tracked, "Thierry");
        assert_eq!((float(&mut d, "p1", 0), problems(&mut d).unwrap()), (was.clone(), before));
        let s = d.model().unwrap().paragraphs[1].segments.iter().find(|s| s.media.is_some() && s.rev != Some("del")).unwrap().clone();
        assert_eq!((s.alt.as_deref(), s.width, s.height), (Some("Coupe"), Some(300), Some(100)));
    }
}

#[test]
fn lachee_dans_un_paragraphe_elle_y_entre_d_un_seul_geste() {
    for tracked in [false, true] {
        let mut d = doc(&[text("Un deux."), text("Trois quatre cinq.")]);
        let (was, before) = (changes(&mut d).len(), problems(&mut d).unwrap());
        let r = play(
            &mut d,
            json!({"op": "batch", "ops": [
                {"op": "insert_images", "paragraph": "p1", "at": 0, "place": "line", "images": [{"alt": "Carte", "data": data(300, 200), "max_width": 240}]},
                {"op": "wrap_image", "paragraph": "p1", "index": 0, "wrap": "square", "align": "right", "y": 14.0},
            ]}),
            tracked,
            "Thierry",
        );
        assert_eq!((&r["results"][1]["paragraph"], &r["results"][1]["index"]), (&json!("p1"), &json!(0)));
        assert_eq!(texts(&mut d), ["Un deux.", "▣Trois quatre cinq."]);
        assert_eq!(told_by(&float(&mut d, "p1", 0).unwrap()), ("square", Ok("right"), 14.0));
        let image = d.model().unwrap().paragraphs[1].segments.iter().find_map(|s| s.width.zip(s.height));
        assert_eq!((image, problems(&mut d).unwrap()), (Some((240, 160)), before.clone()));
        // Un ajout, pas deux ; le refuser rend la page d'avant.
        let added: Vec<_> = changes(&mut d).split_off(was);
        assert_eq!(added.iter().map(|c| c.kind.as_str()).collect::<Vec<_>>(), if tracked { vec!["ins"] } else { vec![] });
        for c in added {
            play(&mut d, json!({"op": "reject", "id": c.id}), false, "Thierry");
            assert_eq!((texts(&mut d), problems(&mut d).unwrap()), (vec!["Un deux.".into(), "Trois quatre cinq.".into()], before.clone()));
        }
    }
}

#[test]
fn dans_une_cellule_ou_une_note() {
    let mut d = doc(&[text("Un."), table(&["Zone", ""], 3000), text("Fin.")]);
    play(&mut d, json!({"op": "insert_image", "paragraph": "p1", "at": 0, "data": data(60, 60)}), false, "Thierry");
    wrap(&mut d, "p1", 0, json!({"wrap": "square", "align": "right"}));
    assert_eq!((texts(&mut d)[1].as_str(), float(&mut d, "p1", 0).unwrap().align), ("▣Zone", Some("right")));
    let e = refused(&d, json!({"op": "wrap_image", "paragraph": "p1", "index": 1, "wrap": "square"}), false, "Thierry");
    assert!(e.contains("p1 n'a que 1 figure"), "{e}");
    let note = d.model().unwrap().notes[0].paragraphs[0].id.clone();
    let e = refused(&d, json!({"op": "wrap_image", "paragraph": "p1", "index": 0, "to": &note}), false, "Thierry");
    assert!(e.contains("pas du corps à une note"), "{e}");
    // Une image y reste dans la ligne, comme dans Word.
    play(&mut d, json!({"op": "insert_image", "paragraph": &note, "at": 0, "data": data(20, 20)}), false, "Thierry");
    for wrap in ["square", "topAndBottom", "behind", "front"] {
        let e = refused(&d, json!({"op": "wrap_image", "paragraph": &note, "index": 0, "wrap": wrap}), false, "Thierry");
        assert!(e.contains("dans une note"), "{e}");
    }
    let e = refused(&d, json!({"op": "wrap_image", "paragraph": "p1", "index": 0, "to": "p9999"}), false, "Thierry");
    assert!(e.contains("introuvable"), "{e}");
}

/// Une image ancrée comme Word l'écrit : `h` et `v` sont ses `positionH` et
/// `positionV`, `wrap` son habillage.
fn by_word(h: &str, v: &str, wrap: &str) -> String {
    format!(
        r#"<w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:wp14="http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing" distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="251659264" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1" wp14:anchorId="1A2B3C4D"><wp:simplePos x="0" y="0"/><wp:positionH {h}</wp:positionH><wp:positionV {v}</wp:positionV><wp:extent cx="1270000" cy="635000"/><wp:effectExtent l="0" t="0" r="0" b="0"/>{wrap}<wp:docPr id="7" name="Image 7" descr="Carte"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId900"/></pic:blipFill></pic:pic></a:graphicData></a:graphic><wp14:sizeRelH relativeFrom="margin"><wp14:pctWidth>0</wp14:pctWidth></wp14:sizeRelH></wp:anchor></w:drawing></w:r>"#
    )
}

fn holding(run: &str, words: &str) -> String {
    format!("<w:p>{run}<w:r><w:t>{words}</w:t></w:r></w:p>")
}

#[test]
fn l_habillage_ecrit_par_word_se_lit_et_se_garde() {
    let at = |from: &str, pt: i32| format!("relativeFrom=\"{from}\"><wp:posOffset>{}</wp:posOffset>", pt * 12_700);
    let tight = r#"<wp:wrapTight wrapText="right"><wp:wrapPolygon edited="0"><wp:start x="0" y="0"/><wp:lineTo x="0" y="21600"/></wp:wrapPolygon></wp:wrapTight>"#;
    let mut d = doc(&[holding(&by_word(&at("column", 12), &at("paragraph", 6), tight), "Un deux."), text("Trois.")]);
    let f = float(&mut d, "p0", 0).unwrap();
    assert_eq!((told_by(&f), f.gap, f.side, f.z), (("square", Err(12.0), 6.0), [0.0, 9.0, 0.0, 9.0], Some("right"), 251_659_264));
    // Une nouvelle place : serrée elle était, serrée elle reste ; ce que Word
    // sait d'elle aussi.
    wrap(&mut d, "p0", 0, json!({"to": "p1", "x": 20.0}));
    let xml = d.document_xml().to_string();
    assert!(xml.contains(tight) && xml.contains("wp14:anchorId=\"1A2B3C4D\"") && xml.contains("<wp14:pctWidth>0</wp14:pctWidth>"), "{xml}");
    assert_eq!((texts(&mut d), told_by(&float(&mut d, "p1", 0).unwrap())), (vec!["Un deux.".into(), "▣Trois.".into()], ("square", Err(20.0), 6.0)));
    wrap(&mut d, "p1", 0, json!({"wrap": "topAndBottom"}));
    assert!(!d.document_xml().contains("wrapTight") && d.document_xml().contains("<wp:wrapTopAndBottom/>"));
    wrap(&mut d, "p1", 0, json!({"wrap": "inline"}));
    let xml = d.document_xml();
    assert!(xml.contains("wp14:anchorId=\"1A2B3C4D\"") && !["<wp:anchor", "simplePos", "sizeRelH", "relativeHeight"].iter().any(|x| xml.contains(x)), "{xml}");

    // Depuis la marge ou la feuille : la même place, dite depuis la colonne.
    let left = |h: &str| told_by(&float(&mut doc(&[holding(&by_word(h, &at("paragraph", 0), "<wp:wrapNone/>"), "Un.")]), "p0", 0).unwrap()).1.map(str::to_string);
    assert_eq!(left(&at("margin", 30)), Err(30.0));
    assert_eq!(left(&at("page", 100)), Err(28.0), "la marge fait 72 points");
    assert_eq!(left("relativeFrom=\"margin\"><wp:align>center</wp:align>"), Ok("center".into()));
    assert_eq!(left("relativeFrom=\"page\"><wp:align>right</wp:align>"), Err(612.0 - 100.0 - 72.0));
}

#[test]
fn la_ligne_vide_ou_elle_s_ancrait_reste() {
    // Hors du fil du texte, elle n'y prenait pas de place : le texte ne remonte
    // pas quand elle s'en va, comme dans Word.
    let at = |from: &str| format!("relativeFrom=\"{from}\"><wp:posOffset>0</wp:posOffset>");
    let square = r#"<wp:wrapSquare wrapText="bothSides"/>"#;
    let start = doc(&[text("Un."), format!("<w:p>{}</w:p>", by_word(&at("column"), &at("paragraph"), square)), text("Deux."), text("Trois.")]);
    let mut d = start.clone();
    assert_eq!(texts(&mut d), ["Un.", "▣", "Deux.", "Trois."]);
    wrap(&mut d, "p1", 0, json!({"to": "p2", "x": 20.0}));
    assert_eq!(texts(&mut d), ["Un.", "", "▣Deux.", "Trois."]);
    let mut d = start;
    play(&mut d, json!({"op": "move_image", "paragraph": "p1", "index": 0, "to": "p3", "at": 0, "place": "own"}), true, "Thierry");
    assert_eq!(texts(&mut d), ["Un.", "", "Deux.", "▣", "Trois."]);
}

#[test]
fn le_panneau_recoit_tout_dans_l_ecart() {
    atelier_docx::history::set_root(std::env::temp_dir().join(format!("atelier-docx-habillage-{}", std::process::id())));
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("article.docx");
    std::fs::write(&path, captioned(&[text("Trois quatre."), text("Cinq.")]).to_bytes().unwrap()).unwrap();
    let path = path.canonicalize().unwrap();
    let mut s = Session::open(&path).unwrap();
    for op in [
        json!({"op": "wrap_image", "paragraph": "p1", "index": 0, "wrap": "square", "align": "left"}),
        json!({"op": "wrap_image", "paragraph": "p1", "index": 0, "align": "right"}),
        json!({"op": "wrap_image", "paragraph": "p1", "index": 0, "wrap": "behind"}),
        json!({"op": "wrap_image", "paragraph": "p1", "index": 0, "y": 40.0}),
        json!({"op": "undo"}),
    ] {
        let model = serde_json::to_value(s.model()).unwrap();
        let Ok(a) = s.apply(None, &op, true, &sig("Thierry")) else {
            assert_eq!(op["op"], json!("undo"));
            continue;
        };
        assert_eq!(apply_delta(&model, &a.delta).unwrap()["paragraphs"], serde_json::to_value(s.model()).unwrap()["paragraphs"], "{op}");
    }
    std::fs::remove_dir_all(atelier_docx::history::dir_for(&path)).ok();
}
