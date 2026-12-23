//! Poser une image dans le texte (Thierry, 2026-12-23 : « ajouter des images
//! dans Word » et « les draguer ») : un fichier, une image collée ou déposée,
//! seule sur sa ligne ou entre deux mots, puis déplacée dans le texte.

mod common;
use atelier_docx::check::problems;
use atelier_docx::history;
use atelier_docx::model::{Change, Para};
use atelier_docx::ops::{Op, apply};
use atelier_docx::session::{Session, apply_delta};
use atelier_docx::{Docx, picture};
use base64::Engine as _;
use common::*;
use serde_json::{Value, json};

/// PNG minimal (en-tête seulement) de `w` × `h` px : 96 par pouce.
fn png(w: u32, h: u32) -> Vec<u8> {
    [&b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"[..], &w.to_be_bytes(), &h.to_be_bytes(), &[8, 6, 0, 0, 0]].concat()
}

/// La même, telle que le panneau l'envoie.
fn data(w: u32, h: u32) -> String {
    base64::engine::general_purpose::STANDARD.encode(png(w, h))
}

fn text(t: &str) -> String {
    styled(t, "")
}

fn styled(t: &str, ppr: &str) -> String {
    let run = if t.is_empty() { String::new() } else { format!("<w:r><w:t xml:space=\"preserve\">{t}</w:t></w:r>") };
    if ppr.is_empty() { format!("<w:p>{run}</w:p>") } else { format!("<w:p><w:pPr>{ppr}</w:pPr>{run}</w:p>") }
}

/// Un tableau d'une ligne, une cellule par texte, larges de `width` twips.
fn table(cells: &[&str], width: u32) -> String {
    let grid: String = cells.iter().map(|_| format!("<w:gridCol w:w=\"{width}\"/>")).collect();
    let cells: String = cells.iter().map(|t| format!("<w:tc><w:tcPr><w:tcW w:w=\"{width}\" w:type=\"dxa\"/></w:tcPr>{}</w:tc>", text(t))).collect();
    format!("<w:tbl><w:tblPr><w:tblW w:w=\"0\" w:type=\"auto\"/></w:tblPr><w:tblGrid>{grid}</w:tblGrid><w:tr>{cells}</w:tr></w:tbl>")
}

/// Un document qui a ce corps, et une liste à puces (`numId` 1).
fn doc(body: &[String]) -> Docx {
    let list = r#"<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>"#;
    with_body_and(body, &[("word/numbering.xml", list)])
}

fn play(d: &mut Docx, op: Value, tracked: bool, who: &str) -> Value {
    let op: Op = serde_json::from_value(op).unwrap();
    let out = apply(d, &op, tracked, &sig(who)).unwrap();
    *d = reopen(d);
    out
}

/// Texte de chaque paragraphe (« ▣ » pour une image).
fn texts(d: &mut Docx) -> Vec<String> {
    d.model().unwrap().paragraphs.iter().map(|p| p.text.replace('\u{FFFC}', "▣")).collect()
}

/// Suivis du corps (la fixture en garde un dans une note).
fn changes(d: &mut Docx) -> Vec<Change> {
    d.model().unwrap().changes.into_iter().filter(|c| c.paragraph.as_deref().is_none_or(|p| !p.contains('.'))).collect()
}

/// Taille, en pixels, de la première image du paragraphe.
fn size(p: &Para) -> (u32, u32) {
    let s = p.segments.iter().find(|s| s.media.is_some()).unwrap();
    (s.width.unwrap(), s.height.unwrap())
}

/// Texte, style et allure de chaque paragraphe : ce qu'on voit de la page.
fn page(d: &mut Docx) -> Vec<Value> {
    d.model().unwrap().paragraphs.iter().map(|p| json!([p.text, p.style, p.look, p.cell, p.num.as_ref().map(|n| &n.label)])).collect()
}

/// Pose une image haute à `at` du paragraphe `to` et rend le texte de la page.
fn pose(body: &[String], to: &str, at: usize, place: &str) -> Vec<String> {
    posed(body, json!({"paragraph": to, "at": at, "place": place}))
}

/// Pose une image haute là où le dit `spot`, et rend le texte de la page. En
/// suivi, accepter donne la même page que sans lui, et refuser celle de départ,
/// d'un coup ou un suivi à la fois ; rien que Word refuserait.
fn posed(body: &[String], mut spot: Value) -> Vec<String> {
    spot["op"] = "insert_images".into();
    spot["images"] = json!([{"path": "Carte.png", "data": data(300, 200)}]);
    let start = doc(body);
    let mut plain = start.clone();
    let before = problems(&mut plain).unwrap();
    let r = play(&mut plain, spot.clone(), false, "Thierry");
    assert_eq!(problems(&mut plain).unwrap(), before);
    let r = &r["images"][0];
    assert_eq!(r["changes"], json!([]));
    let m = plain.model().unwrap();
    let home = m.paragraphs.iter().find(|p| r["paragraph"] == json!(p.id)).unwrap();
    let k = home.segments.iter().filter(|s| s.media.is_some()).position(|s| r["id"] == json!(s.media));
    assert_eq!(Some(json!(k)), Some(r["index"].clone()), "l'image est là où la réponse le dit");

    let mut d = start.clone();
    let r = play(&mut d, spot, true, "Thierry");
    assert_eq!(problems(&mut d).unwrap(), before);
    let mut mine: Vec<u32> = changes(&mut d).iter().map(|c| c.id).collect();
    mine.sort_unstable();
    let mut told: Vec<u32> = [&r["changes"], &r["images"][0]["changes"]].iter().flat_map(|l| l.as_array().unwrap()).map(|v| v.as_u64().unwrap() as u32).collect();
    told.sort_unstable();
    assert_eq!(told, mine, "la réponse dit tous les suivis posés");
    // Seule sur sa ligne, elle ne fait qu'un geste avec sa ligne.
    let m = d.model().unwrap();
    let home = m.paragraphs.iter().find(|p| r["images"][0]["paragraph"] == json!(p.id)).unwrap();
    if let [image] = &home.segments[..] {
        let new: Vec<&Change> = m.changes.iter().filter(|c| mine.contains(&c.id) && !c.kind.ends_with("del")).collect();
        assert!(new.iter().all(|c| c.group == image.change), "{new:?}");
        assert_eq!(new.iter().find(|c| Some(c.id) == image.change).unwrap().text, "image");
        for (c, decision) in new.iter().flat_map(|c| [(c, "accept"), (c, "reject")]) {
            let mut d = d.clone();
            play(&mut d, json!({"op": decision, "id": c.id}), true, "Thierry");
            assert_eq!(changes(&mut d).len(), mine.len() - new.len(), "un seul clic la décide, par n'importe lequel de ses suivis");
        }
    }
    let mut accepted = d.clone();
    play(&mut accepted, json!({"op": "accept_all"}), true, "Thierry");
    assert_eq!(page(&mut accepted), page(&mut plain), "accepter donne la même page que sans suivi");
    let mut one_by_one = d.clone();
    for id in told {
        if changes(&mut one_by_one).iter().any(|c| c.id == id) {
            play(&mut one_by_one, json!({"op": "reject", "id": id}), true, "Thierry");
        }
    }
    play(&mut d, json!({"op": "reject_all"}), true, "Thierry");
    for d in [&mut d, &mut one_by_one] {
        assert_eq!(page(d), page(&mut start.clone()), "refuser rend la page de départ");
        assert_eq!(problems(d).unwrap(), before);
    }
    texts(&mut plain)
}

#[test]
fn a_la_place_de_la_selection() {
    let body = [text("Un deux trois."), text("Quatre."), text("Cinq."), table(&["Zone", "Fonte"], 3000), text("Fin.")];
    let over = |from: &str, at: usize, to: &str, end: usize, place: &str| posed(&body, json!({"paragraph": from, "at": at, "place": place, "over": {"to": to, "end": end}}));
    assert_eq!(over("p0", 3, "p0", 7, "line"), ["Un ▣ trois.", "Quatre.", "Cinq.", "Zone", "Fonte", "Fin."], "un mot");
    assert_eq!(over("p1", 0, "p1", 7, "auto"), ["Un deux trois.", "▣", "Cinq.", "Zone", "Fonte", "Fin."], "un paragraphe");
    assert_eq!(over("p0", 3, "p2", 0, "line"), ["Un ▣Cinq.", "Zone", "Fonte", "Fin."], "d'un paragraphe à l'autre");
    assert_eq!(over("p3", 0, "p3", 4, "line"), ["Un deux trois.", "Quatre.", "Cinq.", "▣", "Fonte", "Fin."], "le texte d'une cellule");
}

#[test]
fn seule_sur_sa_ligne_ou_que_soit_le_curseur() {
    let body = [text("Un deux."), text(""), text("Trois.")];
    assert_eq!(pose(&body, "p0", 0, "own"), ["▣", "Un deux.", "", "Trois."]);
    assert_eq!(pose(&body, "p0", 3, "own"), ["Un ", "▣", "deux.", "", "Trois."]);
    assert_eq!(pose(&body, "p0", 8, "own"), ["Un deux.", "▣", "", "Trois."]);
    assert_eq!(pose(&body, "p1", 0, "own"), ["Un deux.", "▣", "Trois."], "une ligne vide la reçoit");
    assert_eq!(pose(&body, "p2", 6, "own"), ["Un deux.", "", "Trois.", "▣"], "au bout du document");
    assert_eq!(pose(&body, "id:0000A000", 3, "own"), ["Un ", "▣", "deux.", "", "Trois."], "par l'identifiant du paragraphe");

    // Autour d'un tableau, dans une cellule, dans un titre, dans une liste.
    let body = [text("Avant."), table(&["Zone", ""], 3000), text("Après.")];
    assert_eq!(pose(&body, "p0", 6, "own"), ["Avant.", "▣", "Zone", "", "Après."]);
    assert_eq!(pose(&body, "p1", 4, "own"), ["Avant.", "Zone", "▣", "", "Après."]);
    assert_eq!(pose(&body, "p1", 0, "own"), ["Avant.", "▣", "Zone", "", "Après."]);
    assert_eq!(pose(&body, "p2", 0, "own"), ["Avant.", "Zone", "▣", "Après."]);
    let body = [styled("Résultats", "<w:pStyle w:val=\"Titre1\"/>"), styled("Un point", "<w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/></w:numPr>"), text("Fin.")];
    assert_eq!(pose(&body, "p0", 9, "own"), ["Résultats", "▣", "Un point", "Fin."]);
    assert_eq!(pose(&body, "p1", 8, "own"), ["Résultats", "Un point", "▣", "Fin."]);

    // Devant un saut de section, qui reste derrière elle.
    let section = "<w:sectPr><w:pgSz w:w=\"15840\" w:h=\"12240\"/></w:sectPr>";
    let body = [text("Un."), styled("Deux.", section), text("Trois.")];
    assert_eq!(pose(&body, "p1", 5, "own"), ["Un.", "Deux.", "▣", "Trois."]);
    let mut d = doc(&body);
    play(&mut d, json!({"op": "insert_image", "paragraph": "p1", "at": 5, "place": "own", "data": data(300, 200)}), false, "Thierry");
    let last = d.document_xml().split("</w:p>").find(|p| p.contains("w:w=\"15840\"")).unwrap();
    assert!(last.contains("<w:drawing") && !last.contains("Deux."), "la section finit après l'image");
}

#[test]
fn au_curseur_elle_suit_la_ligne_ou_se_pose_seule_selon_sa_taille() {
    let body = [text("Un deux."), text(""), text("Trois.")];
    // Haute : seule au bord d'un texte, dans la ligne au milieu, comme Word.
    assert_eq!(pose(&body, "p0", 8, "auto"), ["Un deux.", "▣", "", "Trois."]);
    assert_eq!(pose(&body, "p0", 0, "auto"), ["▣", "Un deux.", "", "Trois."]);
    assert_eq!(pose(&body, "p0", 3, "auto"), ["Un ▣deux.", "", "Trois."]);
    assert_eq!(pose(&body, "p1", 0, "auto"), ["Un deux.", "▣", "Trois."]);
    assert_eq!(pose(&body, "p0", 8, "line"), ["Un deux.▣", "", "Trois."]);
    // Pas plus haute qu'une ligne : un symbole, dans le texte.
    let mut d = doc(&body);
    let r = play(&mut d, json!({"op": "insert_image", "paragraph": "p0", "at": 8, "place": "auto", "data": data(24, 24)}), false, "Thierry");
    assert_eq!(texts(&mut d), ["Un deux.▣", "", "Trois."]);
    assert_eq!((r["paragraph"].clone(), r["index"].clone(), r["at"].clone()), (json!("p0"), json!(0), json!(8)));
    let r = play(&mut d, json!({"op": "insert_image", "paragraph": "p0", "at": 9, "data": data(24, 24)}), false, "Thierry");
    assert_eq!((r["index"].clone(), r["at"].clone()), (json!(1), json!(9)));
}

#[test]
fn sa_ligne_ressemble_a_celle_des_autres_figures() {
    let seat = |body: &[String], to: &str, at: usize| -> Para {
        let mut d = doc(body);
        let r = play(&mut d, json!({"op": "insert_image", "paragraph": to, "at": at, "place": "own", "data": data(300, 200)}), false, "Thierry");
        d.model().unwrap().paragraphs.into_iter().find(|p| r["paragraph"] == json!(p.id)).unwrap()
    };
    // Rien à imiter : centrée, sans retrait ; un interligne exact la couperait.
    let prose = "<w:spacing w:line=\"240\" w:lineRule=\"exact\"/><w:ind w:firstLine=\"720\"/><w:jc w:val=\"both\"/>";
    let p = seat(&[styled("Un.", prose), styled("Deux.", prose)], "p0", 3);
    assert_eq!(p.look.align.as_deref(), Some("center"));
    assert_eq!((p.look.left.unwrap_or(0.0), p.look.first.unwrap_or(0.0), p.look.line_exact), (0.0, 0.0, None));
    // Une ligne vide où elle se pose prend la même allure, et son saut de page reste.
    let p = seat(&[text("Un."), styled("", &format!("<w:pageBreakBefore/>{prose}")), text("Deux.")], "p1", 0);
    assert_eq!((p.look.align.as_deref(), p.look.first.unwrap_or(0.0), p.look.page_break_before), (Some("center"), 0.0, true));
    // Une figure du document : son style et son espacement, pas son saut de page.
    let like = "<w:pageBreakBefore/><w:spacing w:before=\"240\" w:after=\"120\"/><w:jc w:val=\"right\"/>";
    let mut d = doc(&[text("Un."), text("Deux."), styled("", like), text("Trois.")]);
    play(&mut d, json!({"op": "insert_image", "paragraph": "p2", "at": 0, "data": data(300, 200)}), false, "Thierry");
    let r = play(&mut d, json!({"op": "insert_image", "paragraph": "p0", "at": 3, "place": "own", "data": data(300, 200)}), true, "Thierry");
    let p = d.model().unwrap().paragraphs.into_iter().find(|p| r["paragraph"] == json!(p.id)).unwrap();
    assert_eq!((p.look.align.as_deref(), p.look.before, p.look.after, p.look.page_break_before), (Some("right"), Some(12.0), Some(6.0), false));
    // Derrière un paragraphe qui commence une page, elle n'en commence pas une autre.
    let mut d = doc(&[styled("Un.", "<w:pageBreakBefore/>"), text("Fin.")]);
    play(&mut d, json!({"op": "insert_image", "paragraph": "p0", "at": 3, "place": "own", "data": data(300, 200)}), true, "Thierry");
    assert_eq!(d.model().unwrap().paragraphs.iter().map(|p| p.look.page_break_before).collect::<Vec<_>>(), [true, false, false]);
    // Une puce reste une puce ; après un titre, la suite n'en est pas un.
    let bullet = "<w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/></w:numPr>";
    assert!(seat(&[text("Un."), styled("", bullet)], "p1", 0).num.is_some());
    assert!(seat(&[text("Un."), styled("Point", bullet), text("Fin.")], "p1", 5).num.is_none());
    assert_eq!(seat(&[styled("Résultats", "<w:pStyle w:val=\"Titre1\"/>"), text("Fin.")], "p0", 9).heading, None);
}

#[test]
fn elle_tient_dans_la_place_qu_elle_a() {
    let place = |body: &[String], to: &str, w: u32, h: u32| -> (u32, u32) {
        let mut d = doc(body);
        let r = play(&mut d, json!({"op": "insert_image", "paragraph": to, "at": 0, "data": data(w, h)}), false, "Thierry");
        size(d.model().unwrap().paragraphs.iter().find(|p| r["paragraph"] == json!(p.id)).unwrap())
    };
    let body = [text("Un."), table(&["Zone", ""], 3000), text("Fin.")];
    assert_eq!(place(&body, "p0", 300, 200), (300, 200), "sa vraie taille");
    assert_eq!(place(&body, "p0", 1248, 624), (624, 312), "la largeur du texte");
    assert_eq!(place(&body, "p0", 400, 1600), (200, 800), "la hauteur de la page, moins une légende");
    // 3 000 twips = 200 px, moins les marges de la cellule (5,4 pt de chaque côté).
    assert_eq!(place(&body, "p2", 1000, 500), (186, 93), "sa cellule");
    // Deux colonnes de texte, dans la première section seulement.
    let two = styled("Colonnes.", "<w:sectPr><w:pgSz w:w=\"12240\" w:h=\"15840\"/><w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\"/><w:cols w:num=\"2\" w:space=\"720\"/></w:sectPr>");
    let body = [text("Un."), two, text("Deux.")];
    assert_eq!(place(&body, "p0", 1000, 500), (288, 144), "sa colonne");
    assert_eq!(place(&body, "p2", 1000, 500), (624, 312));

    // Changer sa taille : même place, sans rétrécir celle qui dépasse déjà.
    let mut d = doc(&[text("Un."), table(&["Zone", ""], 3000)]);
    play(&mut d, json!({"op": "insert_image", "paragraph": "p2", "at": 0, "data": data(100, 50)}), false, "Thierry");
    let r = play(&mut d, json!({"op": "resize_image", "paragraph": "p2", "index": 0, "width": 900}), false, "Thierry");
    assert_eq!((r["width"].clone(), r["height"].clone()), (json!(186), json!(93)));
}

#[test]
fn plusieurs_images_d_un_geste_restent_dans_l_ordre() {
    let images = json!([{"path": "a.png", "data": data(300, 200)}, {"path": "b.png", "data": data(30, 20)}, {"path": "c.png", "alt": "La carte", "data": data(320, 200)}]);
    for tracked in [false, true] {
        for (to, at, place, want) in [
            ("p0", 8, "auto", vec!["Un deux.", "▣", "▣", "▣", "", "Trois."]),
            ("p0", 3, "own", vec!["Un ", "▣", "▣", "▣", "deux.", "", "Trois."]),
            ("p1", 0, "auto", vec!["Un deux.", "▣", "▣", "▣", "Trois."]),
            ("p2", 6, "own", vec!["Un deux.", "", "Trois.", "▣", "▣", "▣"]),
            ("id:0000A002", 6, "own", vec!["Un deux.", "", "Trois.", "▣", "▣", "▣"]),
            ("p0", 3, "line", vec!["Un ▣▣▣deux.", "", "Trois."]),
        ] {
            let mut d = doc(&[text("Un deux."), text(""), text("Trois.")]);
            let before = problems(&mut d).unwrap();
            let start = page(&mut d);
            let r = play(&mut d, json!({"op": "insert_images", "paragraph": to, "at": at, "place": place, "images": images}), tracked, "Thierry");
            assert_eq!(texts(&mut d), want, "{to} {at} {place} {tracked}");
            assert_eq!(problems(&mut d).unwrap(), before);
            // La réponse désigne chacune, dans l'ordre.
            let m = d.model().unwrap();
            let alts: Vec<String> = r["images"].as_array().unwrap().iter().map(|a| {
                let p = m.paragraphs.iter().find(|p| a["paragraph"] == json!(p.id)).unwrap();
                p.segments.iter().filter(|s| s.media.is_some()).nth(a["index"].as_u64().unwrap() as usize).unwrap().alt.clone().unwrap()
            }).collect();
            assert_eq!(alts, ["a.png", "b.png", "La carte"], "{to} {at} {place} {tracked}");
            if tracked && place != "line" {
                // Chacune se décide avec sa ligne, sans toucher aux autres.
                let leads: Vec<u32> = m.changes.iter().filter(|c| c.group == Some(c.id)).map(|c| c.id).collect();
                assert_eq!(leads.len(), 3);
                for (k, id) in leads.into_iter().enumerate() {
                    let mut d = d.clone();
                    play(&mut d, json!({"op": "reject", "id": id}), true, "Thierry");
                    let left = changes(&mut d);
                    assert_eq!((texts(&mut d).len(), left.iter().filter(|c| c.group == Some(c.id)).count()), (want.len() - usize::from((to, k) != ("p1", 2)), 2), "{to} {at} {place}");
                    // La ligne vide de départ reste à la dernière ; la coupure d'un
                    // texte n'est à aucune des trois.
                    assert_eq!(left.iter().filter(|c| c.group.is_none()).count(), usize::from(at == 3), "{left:?}");
                }
            }
            play(&mut d, json!({"op": "reject_all"}), true, "Thierry");
            if tracked {
                assert_eq!(page(&mut d), start, "{to} {at} {place}");
            }
        }
    }
}

#[test]
fn le_journal_rejoue_une_image_collee_apres_un_arret() {
    history::set_root(std::env::temp_dir().join(format!("atelier-docx-images-{}", std::process::id())));
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("article.docx");
    std::fs::write(&path, doc(&[text("Un."), text("Deux.")]).to_bytes().unwrap()).unwrap();
    let path = path.canonicalize().unwrap();
    // Une figure du projet, chargée par le serveur, dans un lot ; une image collée.
    let mut lot = json!({"op": "batch", "ops": [
        {"op": "insert", "paragraph": "p0", "at": 0, "with": "Voir "},
        {"op": "insert_image", "paragraph": "p1", "at": 5, "place": "own", "path": "figures/a.png"},
    ]});
    let mut read = Vec::new();
    picture::fill(&mut lot, &mut |p| {
        read.push(p.to_string());
        Ok(png(300, 200))
    })
    .unwrap();
    let mut paste = json!({"op": "insert_images", "paragraph": "p0", "at": 0, "images": [{"data": data(20, 20)}]});
    picture::fill(&mut paste, &mut |_| panic!("ses octets sont déjà là")).unwrap();
    assert_eq!(read, ["figures/a.png"]);
    {
        let mut s = Session::open(&path).unwrap();
        for op in [&lot, &paste] {
            let model = serde_json::to_value(s.model()).unwrap();
            let a = s.apply(None, op, true, &sig("Thierry")).unwrap();
            let model = apply_delta(&model, &a.delta).unwrap();
            assert_eq!(model["paragraphs"], serde_json::to_value(s.model()).unwrap()["paragraphs"], "l'écart suffit au panneau");
        }
        assert_eq!(s.pending(), 2);
        // Arrêt brutal : rien n'a été écrit dans le fichier.
        std::mem::forget(s);
    }
    let s = Session::open(&path).unwrap();
    let m = s.model();
    assert_eq!(m.paragraphs.iter().map(|p| p.text.replace('\u{FFFC}', "▣")).collect::<Vec<_>>(), ["▣Voir Un.", "Deux.", "▣"]);
    assert_eq!((size(&m.paragraphs[0]), size(&m.paragraphs[2])), ((20, 20), (300, 200)));
    std::fs::remove_dir_all(history::dir_for(&path)).ok();
}

/// « Un ▣deux. », « Trois. » : l'image tient dans la ligne.
fn inline(tracked: bool, who: &str) -> Docx {
    let mut d = doc(&[text("Un deux."), text("Trois.")]);
    play(&mut d, json!({"op": "insert_image", "paragraph": "p0", "at": 3, "alt": "Symbole", "data": data(20, 20)}), tracked, who);
    d
}

#[test]
fn une_image_se_deplace_entre_deux_mots() {
    for (to, at, want) in [
        ("p1", 0, ["Un deux.", "▣Trois."]),
        ("p1", 6, ["Un deux.", "Trois.▣"]),
        ("p0", 0, ["▣Un deux.", "Trois."]),
        ("p0", 9, ["Un deux.▣", "Trois."]),
        ("p0", 6, ["Un de▣ux.", "Trois."]),
        ("id:0000A001", 2, ["Un deux.", "Tr▣ois."]),
    ] {
        let op = json!({"op": "move_image", "paragraph": "p0", "index": 0, "to": to, "at": at});
        let mut plain = inline(false, "Thierry");
        let before = problems(&mut plain).unwrap();
        let start = page(&mut plain);
        let rel = |d: &mut Docx| d.model().unwrap().paragraphs.iter().flat_map(|p| p.segments.iter()).find_map(|s| s.media.clone());
        let was = rel(&mut plain);
        let mut d = plain.clone();
        let r = play(&mut plain, op.clone(), false, "Thierry");
        assert_eq!(texts(&mut plain), want, "{to} {at}");
        assert_eq!((r["moved"].clone(), r["changes"].clone()), (json!(true), json!([])));
        assert_eq!(rel(&mut plain), was, "la même image, pas une copie de ses octets");

        // En suivi : barrée ici, ajoutée là, et réglée d'un seul geste.
        let r = play(&mut d, op, true, "Thierry");
        assert_eq!(texts(&mut d), want, "{to} {at}");
        assert_eq!(problems(&mut d).unwrap(), before);
        let c = changes(&mut d);
        assert_eq!(c.len(), 2);
        let new = c.iter().find(|c| c.kind == "ins").unwrap().id;
        assert!(c.iter().all(|c| c.group == Some(new)), "un seul geste : {c:?}");
        assert_eq!(r["changes"].as_array().unwrap().len(), 2);
        for c in c {
            let mut yes = d.clone();
            play(&mut yes, json!({"op": "accept", "id": c.id}), true, "Marie Roy");
            assert_eq!((texts(&mut yes), changes(&mut yes).len()), (want.map(String::from).to_vec(), 0));
            let mut no = d.clone();
            play(&mut no, json!({"op": "reject", "id": c.id}), true, "Marie Roy");
            assert_eq!((page(&mut no), changes(&mut no).len()), (start.clone(), 0));
        }
    }
}

#[test]
fn deplacer_sur_place_copier_ou_sortir_de_la_ligne() {
    // Devant ou derrière elle-même : rien ne bouge, rien n'est écrit.
    let mut d = inline(false, "Thierry");
    let xml = d.document_xml().to_string();
    for at in [3, 4] {
        let r = play(&mut d, json!({"op": "move_image", "paragraph": "p0", "index": 0, "to": "p0", "at": at}), true, "Thierry");
        assert_eq!((r["moved"].clone(), d.document_xml()), (json!(false), xml.as_str()));
    }
    // Une copie : l'original reste, et chaque dessin a son numéro.
    let before = problems(&mut d).unwrap();
    play(&mut d, json!({"op": "move_image", "paragraph": "p0", "index": 0, "to": "p1", "at": 6, "copy": true}), true, "Thierry");
    assert_eq!(texts(&mut d), ["Un ▣deux.", "Trois.▣"]);
    assert_eq!(problems(&mut d).unwrap(), before);
    let c = changes(&mut d);
    assert_eq!((c.len(), c[0].kind.as_str(), c[0].group), (1, "ins", None), "un ajout, pas un déplacement");
    // Sa propre image encore en suivi part sans trace de l'ancienne place.
    let mut d = inline(true, "Thierry");
    play(&mut d, json!({"op": "move_image", "paragraph": "p0", "index": 0, "to": "p1", "at": 0}), true, "Thierry");
    assert_eq!(texts(&mut d), ["Un deux.", "▣Trois."]);
    assert_eq!(changes(&mut d).iter().map(|c| c.kind.as_str()).collect::<Vec<_>>(), ["ins"]);
    // Celle d'un autre, encore en suivi, attend sa décision.
    let mut d = inline(true, "Marie Roy");
    let e = apply(&mut d, &serde_json::from_value(json!({"op": "move_image", "paragraph": "p0", "index": 0, "to": "p1", "at": 0})).unwrap(), true, &sig("Thierry")).unwrap_err();
    assert!(e.0.contains("en suivi par Marie Roy"), "{e}");
    // Hors de sa ligne, seule entre deux paragraphes ; et retour dans une ligne.
    let mut d = inline(false, "Thierry");
    let start = page(&mut d);
    let r = play(&mut d, json!({"op": "move_image", "paragraph": "p0", "index": 0, "to": "p1", "at": 0, "place": "own"}), true, "Thierry");
    assert_eq!(texts(&mut d), ["Un deux.", "▣", "Trois."]);
    assert_eq!((r["paragraph"].clone(), r["at"].clone()), (json!("p1"), json!(0)));
    let mut no = d.clone();
    play(&mut no, json!({"op": "reject_all"}), true, "Thierry");
    assert_eq!(page(&mut no), start);
    let mut d = inline(false, "Thierry");
    play(&mut d, json!({"op": "move_image", "paragraph": "p0", "index": 0, "to": "p0", "at": 9, "place": "own"}), false, "Thierry");
    assert_eq!(texts(&mut d), ["Un deux.", "▣", "Trois."]);
    play(&mut d, json!({"op": "move_image", "paragraph": "p1", "index": 0, "to": "p2", "at": 0}), false, "Thierry");
    assert_eq!(texts(&mut d), ["Un deux.", "", "▣Trois."]);
    // Pas d'une histoire à l'autre.
    let e = apply(&mut d, &serde_json::from_value(json!({"op": "move_image", "paragraph": "p2", "index": 0, "to": "n1.p0", "at": 0})).unwrap(), true, &sig("Thierry")).unwrap_err();
    assert!(e.0.contains("même texte"), "{e}");
}

#[test]
fn dans_une_note_l_image_a_sa_propre_relation() {
    let mut d = doc(&[text("Un.")]);
    let before = problems(&mut d).unwrap();
    let r = play(&mut d, json!({"op": "insert_image", "paragraph": "n1.p0", "at": 1, "place": "own", "path": "a.png", "data": data(300, 200)}), true, "Thierry");
    assert_eq!(problems(&mut d).unwrap(), before);
    let (at, id) = (r["paragraph"].as_str().unwrap().to_string(), r["id"].as_str().unwrap().to_string());
    assert!(at.starts_with("n1.p"), "{at}");
    let m = d.model().unwrap();
    let p = m.all_paragraphs().find(|p| p.id == at).unwrap();
    assert_eq!(size(p), (300, 200));
    assert_eq!(atelier_docx::objects::media(&mut d, &at, &id).unwrap().unwrap(), (png(300, 200), "image/png"));
}
