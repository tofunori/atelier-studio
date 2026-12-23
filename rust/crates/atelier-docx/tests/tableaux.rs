//! Créer un tableau, y ajouter ou retirer des lignes et des colonnes, réunir
//! ou couper ses cellules, poser ses bordures : le résultat est relu tel que
//! le panneau le dessine.

mod common;

use atelier_docx::Docx;
use atelier_docx::layout::Look;
use atelier_docx::ops::{Op, apply};
use atelier_docx::review::{Decision, decide_group};
use atelier_docx::table_style::Edge;
use common::*;
use serde_json::{Value, json};

fn para(text: &str) -> String {
    if text.is_empty() { "<w:p/>".into() } else { format!("<w:p><w:r><w:t>{text}</w:t></w:r></w:p>") }
}

/// Une cellule : `2x3 texte` en couvre deux colonnes et trois lignes, `| texte`
/// continue celle du dessus (`2x|` : sur deux colonnes).
fn cell(at: &str) -> String {
    let (shape, text) = at.split_once(' ').filter(|(s, _)| s.contains('x') || *s == "|").unwrap_or(("1x1", at));
    let (cols, rows) = shape.split_once('x').unwrap_or(("1", shape));
    let mut pr = String::from("<w:tcW w:w=\"0\" w:type=\"auto\"/>");
    if cols != "1" {
        pr.push_str(&format!("<w:gridSpan w:val=\"{cols}\"/>"));
    }
    match rows {
        "1" => {}
        "|" => pr.push_str("<w:vMerge/>"),
        _ => pr.push_str("<w:vMerge w:val=\"restart\"/>"),
    }
    format!("<w:tc><w:tcPr>{pr}</w:tcPr>{}</w:tc>", para(text))
}

fn tbl(pr: &str, grid: &[u32], rows: &[&[&str]]) -> String {
    let grid: String = grid.iter().map(|w| format!("<w:gridCol w:w=\"{w}\"/>")).collect();
    let rows: String = rows.iter().map(|r| format!("<w:tr>{}</w:tr>", r.iter().map(|c| cell(c)).collect::<String>())).collect();
    format!("<w:tbl><w:tblPr>{pr}</w:tblPr><w:tblGrid>{grid}</w:tblGrid>{rows}</w:tbl>")
}

/// Un paragraphe, le tableau, un paragraphe : la première cellule est `p1`.
fn doc(table: String) -> Docx {
    with_body(&[para("Avant."), table, para("Après.")])
}

fn play(d: &mut Docx, op: Value, tracked: bool, who: &str) -> Result<Value, String> {
    let op: Op = serde_json::from_value(op).unwrap();
    let out = apply(d, &op, tracked, &sig(who)).map_err(|e| e.0)?;
    *d = reopen(d);
    Ok(out)
}

fn go(d: &mut Docx, op: Value) -> String {
    play(d, op, false, "Thierry").unwrap()["paragraph"].as_str().unwrap().to_string()
}

/// Le tableau `t`, une ligne par rangée : le texte de chaque cellule vue, et
/// `[2×3]` si elle en couvre d'autres ; `·` pour une cellule couverte. Les
/// paragraphes d'une cellule sont séparés par `¶`.
fn drawn(d: &mut Docx, t: usize) -> Vec<String> {
    let m = d.model().unwrap();
    m.tables[t]
        .rows
        .iter()
        .enumerate()
        .map(|(r, row)| {
            let cells = row.cells.iter().enumerate().map(|(k, c)| {
                let text: Vec<&str> = m.paragraphs.iter().filter(|p| p.cell == Some([t as u32, r as u32, k as u32])).map(|p| p.text.as_str()).collect();
                assert!(!text.is_empty(), "cellule sans paragraphe : {r}, {k}");
                match (c.cols, c.rows) {
                    (_, 0) => format!("·{}", text.concat()),
                    (1, 1) => text.join("¶"),
                    (w, h) => format!("{}[{w}×{h}]", text.join("¶")),
                }
            });
            "_".repeat(row.before) + &cells.collect::<Vec<_>>().join(" | ")
        })
        .collect()
}

fn grid(d: &mut Docx, t: usize) -> Vec<f32> {
    d.model().unwrap().tables[t].grid.clone()
}

/// Bordures haut, droite, bas, gauche de chaque cellule vue, en points.
fn lines(d: &mut Docx, t: usize) -> Vec<Vec<[f32; 4]>> {
    let m = d.model().unwrap();
    let t = &m.tables[t];
    let edge = |e: &Option<Edge>| e.as_ref().map_or(0.0, |e| e.size);
    t.rows.iter().map(|r| r.cells.iter().filter(|c| c.rows > 0).map(|c| &t.looks[c.look]).map(|l| [edge(&l.top), edge(&l.right), edge(&l.bottom), edge(&l.left)]).collect()).collect()
}

/// La cellule où une retouche pose le curseur.
fn place(d: &mut Docx, id: &str) -> [u32; 3] {
    let m = d.model().unwrap();
    let k: usize = id.strip_prefix('p').unwrap().parse().unwrap();
    m.paragraphs[k].cell.unwrap()
}

fn body(d: &mut Docx) -> String {
    d.model().unwrap().paragraphs.iter().map(|p| if p.cell.is_some() { "▦".to_string() } else { p.text.clone() }).collect::<Vec<_>>().join("/")
}

const GRID3: [u32; 3] = [2000, 3000, 4000];

fn plain() -> Docx {
    doc(tbl("", &GRID3, &[&["a", "b", "c"], &["d", "e", "f"], &["g", "h", "i"]]))
}

// ------------------------------------------------------------------ créer

#[test]
fn un_tableau_neuf_prend_la_largeur_du_texte_et_le_curseur_y_entre() {
    let mut d = with_body(&[para("Avant."), para(""), para("Après.")]);
    let at = go(&mut d, json!({"op": "insert_table", "paragraph": "p1", "at": 0, "rows": 2, "cols": 3}));
    assert_eq!(at, "p1");
    // La ligne vide où était le curseur reste après le tableau.
    assert_eq!(body(&mut d), "Avant./▦/▦/▦/▦/▦/▦//Après.");
    assert_eq!(drawn(&mut d, 0), [" |  | ", " |  | "]);
    assert_eq!(lines(&mut d, 0)[0][0], [0.5; 4]);
    // Chaque cellule a son identité, comme les autres paragraphes du fichier.
    let x = d.part("word/document.xml").unwrap().unwrap();
    let cells = &x[x.find("<w:tbl>").unwrap()..x.find("</w:tbl>").unwrap()];
    assert_eq!(cells.matches("<w:p w14:paraId=\"").count(), 6, "{cells}");
    let mut ids: Vec<&str> = cells.split("w14:paraId=\"").skip(1).map(|s| &s[..8]).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), 6);
}

#[test]
fn le_bord_d_un_tableau_neuf_tombe_ou_word_le_pose() {
    let settings = |mode: u32| format!(r#"<?xml version="1.0"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="{mode}"/></w:compat></w:settings>"#);
    // Depuis Word 2013, sur les marges ; avant, le texte des cellules s'aligne
    // sur celui de la page, et le tableau déborde de 5,4 pt de chaque côté.
    for (mode, wide, indent) in [(15, 468.0, 0.0), (14, 478.8, -5.4)] {
        let mut d = with_body_and(&[para("Avant."), para("")], &[("word/settings.xml", &settings(mode))]);
        // Le panneau le montre avant de le poser : il en sait la largeur et le retrait.
        let told = d.model().unwrap().new_table;
        assert!((told.width - wide).abs() < 0.01 && (told.indent - indent).abs() < 0.01, "mode {mode} : {told:?}");
        go(&mut d, json!({"op": "insert_table", "paragraph": "p1", "at": 0, "rows": 1, "cols": 4}));
        let t = &d.model().unwrap().tables[0];
        assert!((t.grid.iter().sum::<f32>() - wide).abs() < 0.01 && (t.indent - indent).abs() < 0.01, "mode {mode} : {t:?}");
        assert!(t.grid.iter().all(|w| (w - wide / 4.0).abs() < 0.06), "{:?}", t.grid);
    }
}

#[test]
fn un_tableau_se_pose_devant_apres_ou_au_milieu_du_paragraphe() {
    let three = || with_body(&[para("Avant."), para("Le texte coupé."), para("Après.")]);
    let new = |at: usize| json!({"op": "insert_table", "paragraph": "p1", "at": at, "rows": 1, "cols": 1});
    for (at, want, home) in [(0, "Avant./▦/Le texte coupé./Après.", "p1"), (8, "Avant./Le texte/▦/ coupé./Après.", "p2"), (15, "Avant./Le texte coupé./▦/Après.", "p2")] {
        let mut d = three();
        assert_eq!(go(&mut d, new(at)), home, "en {at}");
        assert_eq!(body(&mut d), want, "en {at}");
    }
    // Au bout du document, un paragraphe reste après le tableau.
    let mut d = three();
    go(&mut d, json!({"op": "insert_table", "paragraph": "p2", "at": 6, "rows": 1, "cols": 1}));
    assert_eq!(body(&mut d), "Avant./Le texte coupé./Après./▦/");
}

#[test]
fn deux_tableaux_ne_se_touchent_jamais() {
    // Une ligne vide entre un tableau et du texte : le neuf vient après elle.
    let mut d = with_body(&[tbl("", &[4000], &[&["a"]]), para(""), para("Suite.")]);
    go(&mut d, json!({"op": "insert_table", "paragraph": "p1", "at": 0, "rows": 1, "cols": 1}));
    assert_eq!(body(&mut d), "▦//▦/Suite.");
    // Entre deux tableaux : une ligne vide de chaque côté.
    let mut d = with_body(&[tbl("", &[4000], &[&["a"]]), para(""), tbl("", &[4000], &[&["b"]]), para("Suite.")]);
    go(&mut d, json!({"op": "insert_table", "paragraph": "p1", "at": 0, "rows": 1, "cols": 1}));
    assert_eq!(body(&mut d), "▦//▦//▦/Suite.");
    // En tête d'un paragraphe qui suit un tableau.
    let mut d = with_body(&[tbl("", &[4000], &[&["a"]]), para("Suite.")]);
    let at = go(&mut d, json!({"op": "insert_table", "paragraph": "p1", "at": 0, "rows": 1, "cols": 1}));
    assert_eq!((body(&mut d).as_str(), at.as_str()), ("▦//▦/Suite.", "p2"));
    // Un tableau dans une cellule : non.
    assert!(play(&mut d, json!({"op": "insert_table", "paragraph": "p0", "at": 0, "rows": 1, "cols": 1}), false, "Thierry").unwrap_err().contains("dans une cellule"));
}

#[test]
fn en_suivi_un_tableau_neuf_est_un_seul_geste() {
    let mut d = with_body(&[para("Avant."), para("Après.")]);
    let r = play(&mut d, json!({"op": "insert_table", "paragraph": "p0", "at": 6, "rows": 3, "cols": 2}), true, "Thierry").unwrap();
    assert_eq!(r["tracked"], true);
    let m = d.model().unwrap();
    let rows: Vec<_> = m.changes.iter().filter(|c| c.author == "Thierry").collect();
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().all(|c| c.kind == "row-ins" && c.group == rows[0].group && c.group.is_some()), "{rows:?}");
    let id = rows[0].id;
    let mut no = reopen(&d);
    decide_group(&mut no, id, Decision::Reject).unwrap();
    assert_eq!(body(&mut no), "Avant./Après.");
    decide_group(&mut d, id, Decision::Accept).unwrap();
    assert_eq!(drawn(&mut d, 0), [" | ", " | ", " | "]);
}

#[test]
fn les_cellules_neuves_sont_serrees_meme_dans_un_texte_double_interligne() {
    let styles = r#"<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="160" w:line="480" w:lineRule="auto"/><w:ind w:firstLine="360"/><w:jc w:val="both"/></w:pPr></w:style><w:style w:type="table" w:default="1" w:styleId="TableauNormal"><w:name w:val="Normal Table"/></w:style><w:style w:type="table" w:styleId="Grilledutableau"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr></w:style></w:styles>"#;
    let mut d = with_body_and(&[para("Avant."), para("")], &[("word/styles.xml", styles)]);
    let told = d.model().unwrap().new_table;
    go(&mut d, json!({"op": "insert_table", "paragraph": "p1", "at": 0, "rows": 1, "cols": 2}));
    let m = d.model().unwrap();
    let look = &m.paragraphs[1].look;
    assert_eq!((look.after, look.line, look.first, look.align.as_deref()), (Some(0.0), Some(1.0), Some(0.0), Some("left")));
    // Le panneau la dessine d'avance à la même allure, et la ligne vide d'à côté comme le texte.
    let drawn = |l: &Look| ([l.before, l.after, l.left, l.right, l.first].map(|v| v.unwrap_or(0.0)), l.line.unwrap_or(1.0), l.line_exact, l.size, l.font.clone(), l.align.clone().unwrap_or("left".into()));
    assert_eq!(drawn(&told.cell), drawn(look));
    assert_eq!(told.line, m.paragraphs[0].look);
    // La grille vient du style de Word, pas de traits posés à la main.
    let x = d.part("word/document.xml").unwrap().unwrap();
    assert!(x.contains(r#"<w:tblStyle w:val="Grilledutableau"/>"#) && !x.contains("<w:tblBorders>"), "{x}");
    assert_eq!(lines(&mut d, 0)[0], [[0.5; 4]; 2]);
}

// ------------------------------------------------------- lignes et colonnes

#[test]
fn une_ligne_ajoutee_traverse_les_cellules_fusionnees() {
    let new = || doc(tbl("", &GRID3, &[&["1x2 a", "b", "c"], &["| ", "e", "f"], &["2x1 g", "i"]]));
    // Sous la première : la cellule fusionnée s'étend sur la nouvelle.
    let mut d = new();
    let at = go(&mut d, json!({"op": "insert_row", "paragraph": "p2"}));
    assert_eq!(drawn(&mut d, 0), ["a[1×3] | b | c", "· |  | ", "· | e | f", "g[2×1] | i"]);
    assert_eq!(place(&mut d, &at), [0, 1, 1]);
    // Depuis la cellule fusionnée, « au-dessous » veut dire sous elle.
    let mut d = new();
    let at = go(&mut d, json!({"op": "insert_row", "paragraph": "p1"}));
    assert_eq!(drawn(&mut d, 0), ["a[1×2] | b | c", "· | e | f", " |  | ", "g[2×1] | i"]);
    assert_eq!(place(&mut d, &at), [0, 2, 0]);
    // Deux lignes au-dessus de la dernière : la cellule large se répète.
    let mut d = new();
    go(&mut d, json!({"op": "insert_row", "paragraph": "p8", "above": true, "count": 2}));
    assert_eq!(drawn(&mut d, 0), ["a[1×2] | b | c", "· | e | f", "[2×1] | ", "[2×1] | ", "g[2×1] | i"]);
}

#[test]
fn une_ligne_supprimee_laisse_a_la_suivante_la_cellule_fusionnee_et_son_texte() {
    let new = || doc(tbl("", &GRID3, &[&["1x3 a", "b", "c"], &["| ", "e", "f"], &["| ", "h", "i"]]));
    let mut d = new();
    go(&mut d, json!({"op": "delete_row", "paragraph": "p2"}));
    assert_eq!(drawn(&mut d, 0), ["a[1×2] | e | f", "· | h | i"]);
    // Du milieu, elle ne fait que raccourcir la cellule fusionnée.
    let mut d = new();
    go(&mut d, json!({"op": "delete_row", "paragraph": "p5"}));
    assert_eq!(drawn(&mut d, 0), ["a[1×2] | b | c", "· | h | i"]);
    // Plusieurs d'un coup, puis toutes.
    let mut d = new();
    go(&mut d, json!({"op": "delete_row", "paragraph": "p2", "to": "p5"}));
    assert_eq!(drawn(&mut d, 0), ["a | h | i"]);
    let mut d = new();
    go(&mut d, json!({"op": "delete_row", "paragraph": "p2", "to": "p8"}));
    assert_eq!(body(&mut d), "Avant./Après.");
}

#[test]
fn en_suivi_la_ligne_barree_ne_barre_pas_la_cellule_qui_continue() {
    let mut d = doc(tbl("", &GRID3, &[&["1x2 a", "b", "c"], &["| ", "e", "f"]]));
    play(&mut d, json!({"op": "delete_row", "paragraph": "p2"}), true, "Thierry").unwrap();
    let m = d.model().unwrap();
    let struck: Vec<&str> = m.changes.iter().filter(|c| c.author == "Thierry" && c.kind == "del").map(|c| c.text.as_str()).collect();
    assert_eq!(struck, ["b", "c"]);
    // La Lecture montre déjà la cellule là où l'acceptation la mettra.
    let away: Vec<&str> = m.paragraphs.iter().filter(|p| p.no_read).map(|p| p.text.as_str()).collect();
    assert_eq!(away.len(), 2, "{away:?}");
    assert!(m.paragraphs.iter().any(|p| p.text == "a" && !p.no_read));
    let row = m.changes.iter().find(|c| c.kind == "row-del").unwrap().id;
    // La ligne cite son suivi, pour que le panneau la teinte.
    assert_eq!(m.tables[0].rows.iter().map(|r| r.rev).collect::<Vec<_>>(), [Some(row), None]);
    // Refusée, rien n'a bougé ; acceptée, le texte passe à la ligne qui reste.
    let mut no = reopen(&d);
    decide_group(&mut no, row, Decision::Reject).unwrap();
    assert_eq!(drawn(&mut no, 0), ["a[1×2] | b | c", "· | e | f"]);
    decide_group(&mut d, row, Decision::Accept).unwrap();
    assert_eq!(drawn(&mut d, 0), ["a | e | f"]);
}

#[test]
fn une_colonne_ajoutee_elargit_les_cellules_qu_elle_traverse() {
    let new = || doc(tbl("<w:tblW w:w=\"9000\" w:type=\"dxa\"/>", &GRID3, &[&["2x1 a", "c"], &["d", "e", "f"]]));
    let mut d = new();
    let at = go(&mut d, json!({"op": "insert_column", "paragraph": "p3"}));
    assert_eq!(drawn(&mut d, 0), ["a[3×1] | c", "d |  | e | f"]);
    assert_eq!(place(&mut d, &at), [0, 1, 1]);
    // Le tableau grandit jusqu'à la largeur du texte (468 pt), puis tout se
    // resserre à proportion.
    let g = grid(&mut d, 0);
    assert_eq!(g.iter().sum::<f32>(), 468.0);
    assert!((g[0] - g[1]).abs() < 0.2 && (g[2] / g[0] - 1.5).abs() < 0.01, "{g:?}");
    let x = d.part("word/document.xml").unwrap().unwrap();
    assert!(x.contains(r#"<w:tblW w:w="9360" w:type="dxa"/>"#), "{x}");
    // À gauche de la première ; deux à la fois au bout.
    let mut d = new();
    go(&mut d, json!({"op": "insert_column", "paragraph": "p3", "left": true}));
    assert_eq!(drawn(&mut d, 0), [" | a[2×1] | c", " | d | e | f"]);
    let mut d = new();
    go(&mut d, json!({"op": "insert_column", "paragraph": "p5", "count": 2}));
    assert_eq!(drawn(&mut d, 0), ["a[2×1] | c |  | ", "d | e | f |  | "]);
}

#[test]
fn une_colonne_supprimee_resserre_les_cellules_qui_la_couvrent() {
    let new = || doc(tbl("", &GRID3, &[&["2x1 a", "c"], &["d", "e", "f"], &["3x1 g"]]));
    let mut d = new();
    let at = go(&mut d, json!({"op": "delete_column", "paragraph": "p4"}));
    assert_eq!(drawn(&mut d, 0), ["a | c", "d | f", "g[2×1]"]);
    assert_eq!(place(&mut d, &at), [0, 1, 1]);
    assert_eq!(grid(&mut d, 0).iter().sum::<f32>(), 450.0);
    // Les deux premières : la cellule large part avec elles, la troisième reste.
    let mut d = new();
    go(&mut d, json!({"op": "delete_column", "paragraph": "p3", "to": "p4"}));
    assert_eq!(drawn(&mut d, 0), ["c", "f", "g"]);
    // Toutes : le tableau.
    let mut d = new();
    go(&mut d, json!({"op": "delete_column", "paragraph": "p6"}));
    assert_eq!(body(&mut d), "Avant./Après.");
}

#[test]
fn les_commentaires_d_une_colonne_supprimee_restent_entiers() {
    let noted = r#"<w:tc><w:tcPr/><w:p><w:commentRangeStart w:id="1"/><w:r><w:t>b</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p></w:tc>"#;
    let t = tbl("", &GRID3, &[&["a", "B", "c"], &["d", "e", "f"]]).replace(&cell("B"), noted);
    let mut d = doc(t);
    go(&mut d, json!({"op": "delete_column", "paragraph": "p2"}));
    assert_eq!(drawn(&mut d, 0), ["a | c", "d | f"]);
    let x = d.part("word/document.xml").unwrap().unwrap();
    for part in ["commentRangeStart", "commentRangeEnd", "commentReference"] {
        assert_eq!(x.matches(&format!("<w:{part} w:id=\"1\"")).count(), 1, "{part} : {x}");
    }
    assert!(d.model().unwrap().comments.iter().any(|c| c.id == 1));
}

// -------------------------------------------------- fusionner, fractionner

#[test]
fn fusionner_reunit_le_texte_et_defaire_rend_la_grille() {
    let mut d = plain();
    let at = go(&mut d, json!({"op": "merge_cells", "paragraph": "p1", "to": "p5"}));
    assert_eq!(drawn(&mut d, 0), ["a¶b¶d¶e[2×2] | c", "· | f", "g | h | i"]);
    assert_eq!(place(&mut d, &at), [0, 0, 0]);
    go(&mut d, json!({"op": "split_cell", "paragraph": at}));
    assert_eq!(drawn(&mut d, 0), ["a¶b¶d¶e |  | c", " |  | f", "g | h | i"]);
    // La sélection s'élargit aux cellules entières qu'elle touche.
    let mut d = doc(tbl("", &GRID3, &[&["2x1 a", "c"], &["d", "e", "f"], &["g", "h", "i"]]));
    go(&mut d, json!({"op": "merge_cells", "paragraph": "p1", "to": "p3"}));
    assert_eq!(drawn(&mut d, 0), ["a¶d¶e[2×2] | c", "· | f", "g | h | i"]);
    let e = play(&mut d, json!({"op": "merge_cells", "paragraph": "p2", "to": "p2"}), false, "Thierry").unwrap_err();
    assert!(e.contains("au moins deux cellules"), "{e}");
}

#[test]
fn des_lignes_fusionnees_en_entier_n_en_font_plus_qu_une() {
    let mut d = plain();
    go(&mut d, json!({"op": "merge_cells", "paragraph": "p1", "to": "p6"}));
    assert_eq!(drawn(&mut d, 0), ["a¶b¶c¶d¶e¶f[3×1]", "g | h | i"]);
    // Tout le tableau : une cellule, une colonne.
    let mut d = plain();
    go(&mut d, json!({"op": "merge_cells", "paragraph": "p1", "to": "p9"}));
    assert_eq!(drawn(&mut d, 0), ["a¶b¶c¶d¶e¶f¶g¶h¶i"]);
    assert_eq!(grid(&mut d, 0), [450.0]);
}

#[test]
fn fractionner_ajoute_des_lignes_et_des_colonnes_sans_deranger_les_autres() {
    let mut d = plain();
    go(&mut d, json!({"op": "split_cell", "paragraph": "p5", "cols": 2}));
    assert_eq!(drawn(&mut d, 0), ["a | b[2×1] | c", "d | e |  | f", "g | h[2×1] | i"]);
    assert_eq!(grid(&mut d, 0), [100.0, 75.0, 75.0, 200.0]);
    let mut d = plain();
    go(&mut d, json!({"op": "split_cell", "paragraph": "p5", "rows": 3}));
    assert_eq!(drawn(&mut d, 0), ["a | b | c", "d[1×3] | e | f[1×3]", "· |  | ·", "· |  | ·", "g | h | i"]);
    let mut d = plain();
    go(&mut d, json!({"op": "split_cell", "paragraph": "p1", "rows": 2, "cols": 2}));
    assert_eq!(drawn(&mut d, 0), ["a |  | b[1×2] | c[1×2]", " |  | · | ·", "d[2×1] | e | f", "g[2×1] | h | i"]);
    // Une cellule de trois lignes ne se coupe pas en deux.
    let mut d = doc(tbl("", &GRID3, &[&["1x3 a", "b", "c"], &["| ", "e", "f"], &["| ", "h", "i"]]));
    let e = play(&mut d, json!({"op": "split_cell", "paragraph": "p1", "rows": 2}), false, "Thierry").unwrap_err();
    assert!(e.contains("1 ou 3"), "{e}");
    go(&mut d, json!({"op": "split_cell", "paragraph": "p1", "rows": 3}));
    assert_eq!(drawn(&mut d, 0), ["a | b | c", " | e | f", " | h | i"]);
    let e = play(&mut d, json!({"op": "split_cell", "paragraph": "p1"}), false, "Thierry").unwrap_err();
    assert!(e.contains("n'est pas fusionnée"), "{e}");
}

#[test]
fn fractionner_reutilise_les_traits_de_la_grille() {
    // Une cellule large sur deux colonnes égales : la coupe tombe entre elles.
    let mut d = doc(tbl("", &[2000, 2000, 4000], &[&["2x1 a", "c"], &["d", "e", "f"]]));
    go(&mut d, json!({"op": "split_cell", "paragraph": "p1", "cols": 2}));
    assert_eq!(drawn(&mut d, 0), ["a |  | c", "d | e | f"]);
    assert_eq!(grid(&mut d, 0), [100.0, 100.0, 200.0]);
}

// --------------------------------------------------------------- bordures

#[test]
fn les_bordures_d_un_tableau_entier() {
    let mut d = plain();
    let set = |d: &mut Docx, v: Value| {
        let mut op = json!({"op": "table_borders", "paragraph": "p5"});
        op.as_object_mut().unwrap().extend(v.as_object().unwrap().clone());
        go(d, op);
        lines(d, 0)
    };
    assert_eq!(set(&mut d, json!({"preset": "all"})), vec![vec![[0.5; 4]; 3]; 3]);
    let l = set(&mut d, json!({"preset": "outline", "line": {"size": 1.5}}));
    assert_eq!((l[0][0], l[1][1], l[2][2]), ([1.5, 0.0, 0.0, 1.5], [0.0; 4], [0.0, 1.5, 1.5, 0.0]));
    // Trois filets : 1 pt en haut et en bas, 0,5 pt sous l'en-tête.
    let l = set(&mut d, json!({"preset": "rules"}));
    assert_eq!(l, [vec![[1.0, 0.0, 0.5, 0.0]; 3], vec![[0.5, 0.0, 0.0, 0.0]; 3], vec![[0.0, 0.0, 1.0, 0.0]; 3]]);
    // Un seul bord, puis plus rien.
    let l = set(&mut d, json!({"sides": ["inside_v"], "on": true}));
    assert_eq!(l[1], [[0.5, 0.5, 0.0, 0.0], [0.5, 0.5, 0.0, 0.5], [0.5, 0.0, 0.0, 0.5]]);
    assert_eq!(set(&mut d, json!({"preset": "none"})), vec![vec![[0.0; 4]; 3]; 3]);
}

#[test]
fn les_trois_filets_suivent_un_en_tete_de_deux_lignes() {
    let mut d = doc(tbl("", &GRID3, &[&["1x2 a", "2x1 b"], &["| ", "e", "f"], &["g", "h", "i"], &["j", "k", "l"]]));
    go(&mut d, json!({"op": "table_borders", "paragraph": "p1", "preset": "rules"}));
    let l = lines(&mut d, 0);
    assert_eq!(l[0], [[1.0, 0.0, 0.5, 0.0], [1.0, 0.0, 0.0, 0.0]]);
    assert_eq!(l[1], [[0.0, 0.0, 0.5, 0.0]; 2]);
    assert_eq!((l[2][0], l[3][0]), ([0.5, 0.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]));
    // L'en-tête répété dit où il finit.
    let mut d = plain();
    go(&mut d, json!({"op": "table_header", "paragraph": "p1", "rows": 2}));
    assert_eq!(d.model().unwrap().tables[0].rows.iter().map(|r| r.header).collect::<Vec<_>>(), [true, true, false]);
    go(&mut d, json!({"op": "table_borders", "paragraph": "p1", "preset": "rules"}));
    assert_eq!(lines(&mut d, 0)[1][0], [0.0, 0.0, 0.5, 0.0]);
    go(&mut d, json!({"op": "table_header", "paragraph": "p1", "rows": 0}));
    assert!(d.model().unwrap().tables[0].rows.iter().all(|r| !r.header));
}

#[test]
fn les_bordures_de_quelques_cellules_gagnent_sur_leurs_voisines() {
    let mut d = plain();
    go(&mut d, json!({"op": "table_borders", "paragraph": "p1", "preset": "all", "line": {"size": 1.5}}));
    // Effacer le tour d'une cellule retire aussi le trait d'en face.
    go(&mut d, json!({"op": "table_borders", "paragraph": "p5", "to": "p5", "preset": "none"}));
    let l = lines(&mut d, 0);
    assert_eq!(l[1][1], [0.0; 4]);
    assert_eq!((l[0][1][2], l[2][1][0], l[1][0][1], l[1][2][3]), (0.0, 0.0, 0.0, 0.0));
    assert_eq!(l[0][0], [1.5; 4]);
    // Un trait plus fin passe aussi des deux côtés.
    go(&mut d, json!({"op": "table_borders", "paragraph": "p1", "to": "p3", "sides": ["bottom"], "line": {"size": 0.5, "color": "#cc3300"}}));
    let m = d.model().unwrap();
    let t = &m.tables[0];
    let look = |r: usize, k: usize| &t.looks[t.rows[r].cells[k].look];
    let edge = look(0, 0).bottom.as_ref().unwrap();
    assert_eq!((edge.size, edge.color.as_deref()), (0.5, Some("CC3300")));
    assert_eq!(look(1, 0).top, look(0, 0).bottom);
}

// ------------------------------------------------- largeurs, style, en-tête

#[test]
fn les_largeurs_des_colonnes_se_donnent_en_points() {
    let mut d = doc(tbl("<w:tblW w:w=\"5000\" w:type=\"pct\"/>", &GRID3, &[&["a", "b", "c"], &["2x1 d", "f"]]));
    go(&mut d, json!({"op": "column_widths", "paragraph": "p1", "widths": [120.0, 80.5, 200.0]}));
    assert_eq!(grid(&mut d, 0), [120.0, 80.5, 200.0]);
    let x = d.part("word/document.xml").unwrap().unwrap();
    assert!(x.contains(r#"<w:tblW w:w="8010" w:type="dxa"/>"#) && x.contains(r#"<w:tcW w:w="4010" w:type="dxa"/>"#), "{x}");
    assert!(play(&mut d, json!({"op": "column_widths", "paragraph": "p1", "widths": [120.0]}), false, "Thierry").unwrap_err().contains("3 colonnes"));
    // Le bord gauche tiré de 20 points vers la droite, puis de 5 vers la gauche.
    let from = d.model().unwrap().tables[0].indent;
    go(&mut d, json!({"op": "column_widths", "paragraph": "p1", "widths": [100.0, 80.5, 200.0], "shift": 20.0}));
    go(&mut d, json!({"op": "column_widths", "paragraph": "p1", "widths": [105.0, 80.5, 200.0], "shift": -5.0}));
    assert_eq!((grid(&mut d, 0), d.model().unwrap().tables[0].indent - from), (vec![105.0, 80.5, 200.0], 15.0));
}

#[test]
fn un_style_de_tableau_remplace_les_traits_poses_a_la_main() {
    let mut d = plain();
    go(&mut d, json!({"op": "table_borders", "paragraph": "p1", "preset": "all"}));
    go(&mut d, json!({"op": "table_borders", "paragraph": "p1", "to": "p2", "preset": "none"}));
    let e = play(&mut d, json!({"op": "table_style", "paragraph": "p1", "style": "Inconnu"}), false, "Thierry").unwrap_err();
    assert!(e.contains("Inconnu"), "{e}");
    go(&mut d, json!({"op": "table_style", "paragraph": "p1", "style": "TableauNormal"}));
    assert_eq!(lines(&mut d, 0), vec![vec![[0.0; 4]; 3]; 3]);
    assert!(!d.part("word/document.xml").unwrap().unwrap().contains("Borders>"));
}

// ------------------------------------------------------------------ ensemble

#[test]
fn des_gestes_au_hasard_gardent_un_tableau_sain_et_libreoffice_le_lit() {
    let mut last = Vec::new();
    for seed in 1..=40u64 {
        let mut x = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let mut dice = |n: usize| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x % n as u64) as usize
        };
        let mut d = plain();
        let mut script = Vec::new();
        for _ in 0..12 {
            let m = d.model().unwrap();
            let cells: Vec<String> = m.paragraphs.iter().filter(|p| p.cell.is_some()).map(|p| p.id.clone()).collect();
            if cells.is_empty() {
                break;
            }
            let (a, b) = (dice(cells.len()), dice(cells.len()));
            let (a, b) = (&cells[a.min(b)], &cells[a.max(b)]);
            let op = match dice(11) {
                0 => json!({"op": "insert_row", "paragraph": a, "above": dice(2) == 0, "count": 1 + dice(2)}),
                1 => json!({"op": "insert_column", "paragraph": a, "left": dice(2) == 0}),
                2 => json!({"op": "delete_row", "paragraph": a}),
                3 => json!({"op": "delete_column", "paragraph": a}),
                4 | 5 => json!({"op": "merge_cells", "paragraph": a, "to": b}),
                6 => json!({"op": "split_cell", "paragraph": a, "rows": 1 + dice(3), "cols": 1 + dice(3)}),
                7 => json!({"op": "split_cell", "paragraph": a}),
                8 => {
                    let preset = ["all", "outline", "rules", "none"][dice(4)];
                    json!({"op": "table_borders", "paragraph": a, "to": b, "preset": preset})
                }
                9 => json!({"op": "insert", "paragraph": a, "at": 0, "with": "x"}),
                _ => json!({"op": "table_header", "paragraph": a, "rows": dice(3)}),
            };
            script.push(op.to_string());
            let tracked = dice(3) == 0;
            let before = d.model().unwrap();
            let read = |m: &atelier_docx::model::DocModel| -> usize { m.paragraphs.iter().map(|p| p.text.chars().filter(|c| !c.is_whitespace()).count()).sum() };
            match play(&mut d, op.clone(), tracked, "Thierry") {
                Ok(_) => {
                    // Une fusion, une coupe, un trait ou un ajout ne perd aucun texte.
                    let kind = op["op"].as_str().unwrap();
                    if !kind.starts_with("delete") && kind != "insert" {
                        assert_eq!(read(&before), read(&d.model().unwrap()), "graine {seed} : {script:#?}");
                    }
                }
                Err(e) => assert!(!e.contains("illisible") && !e.contains("superpos"), "graine {seed} : {e}\n{script:#?}"),
            }
            let m = d.model().unwrap();
            for (t, table) in m.tables.iter().enumerate() {
                check(table, &format!("graine {seed}, tableau {t} : {script:#?}"));
            }
        }
        last.push(d.to_bytes().unwrap());
    }
    if let Some(text) = libreoffice_text(&last[7]) {
        assert!(text.contains("Avant.") && text.contains("Après."), "{text}");
    }
}

/// Chaque case de la grille est couverte par une cellule, une seule.
fn check(t: &atelier_docx::tables::Table, what: &str) {
    let mut seen = vec![vec![0; t.grid.len()]; t.rows.len()];
    for (r, row) in t.rows.iter().enumerate() {
        let mut col = row.before;
        for c in &row.cells {
            for line in seen.iter_mut().skip(r).take(c.rows) {
                line[col..col + c.cols].iter_mut().for_each(|n| *n += 1);
            }
            col += c.cols;
        }
        assert!(col <= t.grid.len(), "{what}");
    }
    assert!(seen.iter().flatten().all(|n| *n == 1), "{seen:?}\n{what}");
    assert!(t.grid.iter().all(|w| *w > 0.0), "{what}");
}
