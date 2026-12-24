//! La forme d'un tableau telle que le panneau la dessine : colonnes, cellules
//! fusionnées, bordures, trames et marges, résolues comme dans Word.

mod common;

use atelier_docx::Docx;
use atelier_docx::table_style::Edge;
use atelier_docx::tables::{CellLook, Table};
use common::*;

const TEXT: f32 = 468.0;

fn cell(pr: &str, text: &str) -> String {
    format!("<w:tc><w:tcPr>{pr}</w:tcPr><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:tc>")
}

fn row(pr: &str, cells: &[String]) -> String {
    format!("<w:tr>{pr}{}</w:tr>", cells.concat())
}

fn tbl(pr: &str, grid: &[u32], rows: &[String]) -> String {
    let grid: String = grid.iter().map(|w| if *w == 0 { "<w:gridCol/>".into() } else { format!("<w:gridCol w:w=\"{w}\"/>") }).collect();
    format!("<w:tbl><w:tblPr>{pr}</w:tblPr><w:tblGrid>{grid}</w:tblGrid>{}</w:tbl>", rows.concat())
}

fn doc(tables: &[String], parts: &[(&str, &str)]) -> Docx {
    let mut body = vec!["<w:p><w:r><w:t>Avant.</w:t></w:r></w:p>".to_string()];
    for t in tables {
        body.push(t.clone());
        body.push("<w:p/>".into());
    }
    with_body_and(&body, parts)
}

fn table(pr: &str, grid: &[u32], rows: &[String]) -> Table {
    doc(&[tbl(pr, grid, rows)], &[]).model().unwrap().tables.remove(0)
}

/// `cols×rows` de chaque cellule, `·` pour une cellule couverte.
fn spans(t: &Table) -> Vec<String> {
    t.rows.iter().map(|r| "_".repeat(r.before) + &r.cells.iter().map(|c| if c.rows == 0 { "·".into() } else { format!("{}×{}", c.cols, c.rows) }).collect::<Vec<_>>().join(" ")).collect()
}

fn look(t: &Table, r: usize, c: usize) -> &CellLook {
    &t.looks[t.rows[r].cells[c].look]
}

/// Bordures haut, droite, bas, gauche, en points ; 0 : aucune.
fn lines(t: &Table, r: usize, c: usize) -> [f32; 4] {
    let l = look(t, r, c);
    [&l.top, &l.right, &l.bottom, &l.left].map(|e: &Option<Edge>| e.as_ref().map_or(0.0, |e| e.size))
}

fn border(side: &str, eighths: u32) -> String {
    if eighths == 0 { format!("<w:{side} w:val=\"nil\"/>") } else { format!("<w:{side} w:val=\"single\" w:sz=\"{eighths}\" w:space=\"0\" w:color=\"auto\"/>") }
}

#[test]
fn les_cellules_fusionnees_gardent_leur_place_sur_la_grille() {
    let t = table(
        "",
        &[1000, 2000, 3000],
        &[
            row("", &[cell("<w:vMerge w:val=\"restart\"/>", "a"), cell("<w:gridSpan w:val=\"2\"/>", "b")]),
            row("", &[cell("<w:vMerge/>", ""), cell("", "c"), cell("", "d")]),
            row("<w:trPr><w:gridBefore w:val=\"1\"/></w:trPr>", &[cell("", "e"), cell("", "f")]),
        ],
    );
    assert_eq!(t.grid, [50.0, 100.0, 150.0]);
    assert_eq!(spans(&t), ["1×2 2×1", "· 1×1 1×1", "_1×1 1×1"]);
}

#[test]
fn une_fusion_verticale_s_arrete_ou_la_colonne_change() {
    // La troisième rangée dit continuer une fusion, mais aucune n'a sa largeur.
    let t = table(
        "",
        &[1000, 1000, 1000],
        &[
            row("", &[cell("", "a"), cell("<w:vMerge w:val=\"restart\"/>", "b"), cell("", "c")]),
            row("", &[cell("", "d"), cell("<w:vMerge w:val=\"continue\"/>", ""), cell("", "e")]),
            row("", &[cell("<w:gridSpan w:val=\"2\"/><w:vMerge/>", ""), cell("", "f")]),
        ],
    );
    assert_eq!(spans(&t), ["1×1 1×2 1×1", "1×1 · 1×1", "2×1 1×1"]);
}

#[test]
fn trois_filets_poses_sur_le_tableau_et_sur_l_en_tete() {
    let borders = ["top", "bottom"].map(|s| border(s, 8)).concat() + &["left", "right", "insideH", "insideV"].map(|s| border(s, 0)).concat();
    let under = |t: &str| cell(&format!("<w:tcBorders>{}</w:tcBorders>", border("bottom", 4)), t);
    let t = table(&format!("<w:tblBorders>{borders}</w:tblBorders>"), &[2000, 2000], &[row("", &[under("a"), under("b")]), row("", &[cell("", "c"), cell("", "d")]), row("", &[cell("", "e"), cell("", "f")])]);
    assert_eq!([lines(&t, 0, 0), lines(&t, 1, 1), lines(&t, 2, 0)], [[1.0, 0.0, 0.5, 0.0], [0.0; 4], [0.0, 0.0, 1.0, 0.0]]);
    // Chaque apparence n'est dite qu'une fois.
    assert_eq!(t.looks.len(), 3);
}

#[test]
fn le_bas_d_une_cellule_fusionnee_est_celui_de_sa_derniere_rangee() {
    let foot = format!("<w:vMerge/><w:tcBorders>{}</w:tcBorders>", border("bottom", 12));
    let t = table("", &[2000, 2000], &[row("", &[cell("<w:vMerge w:val=\"restart\"/>", "a"), cell("", "b")]), row("", &[cell(&foot, ""), cell("", "c")])]);
    assert_eq!((lines(&t, 0, 0), lines(&t, 0, 1)), ([0.0, 0.0, 1.5, 0.0], [0.0; 4]));
}

const STYLES: &str = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
<w:style w:type="table" w:styleId="Bandes"><w:name w:val="Bandes"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:tblStyleRowBandSize w:val="1"/><w:tblBorders><w:top w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="2" w:color="BFBFBF"/></w:tblBorders></w:tblPr>
<w:tblStylePr w:type="firstRow"><w:tcPr><w:tcBorders><w:bottom w:val="double" w:sz="4"/><w:insideV w:val="nil"/></w:tcBorders><w:shd w:val="clear" w:color="auto" w:fill="4472C4"/><w:vAlign w:val="center"/></w:tcPr></w:tblStylePr>
<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="d9e2f3"/></w:tcPr></w:tblStylePr>
<w:tblStylePr w:type="nwCell"><w:tcPr><w:shd w:val="pct50" w:color="000000" w:fill="FFFFFF"/></w:tcPr></w:tblStylePr></w:style>
</w:styles>"#;

fn styled(look: &str) -> Table {
    let rows: Vec<String> = (0..4).map(|r| row("", &[cell("", &format!("a{r}")), cell("", &format!("b{r}"))])).collect();
    doc(&[tbl(&format!("<w:tblStyle w:val=\"Bandes\"/><w:tblLook {look}/>"), &[2000, 2000], &rows)], &[("word/styles.xml", STYLES)]).model().unwrap().tables.remove(0)
}

#[test]
fn le_style_du_tableau_et_ses_formats_conditionnels() {
    let t = styled(r#"w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1""#);
    assert_eq!(t.style, "Bandes");
    // Le coin passe devant la première ligne ; une rangée sur deux est teintée, l'en-tête à part.
    let fills = |c: usize| (0..4).map(|r| look(&t, r, c).fill.clone().unwrap_or_default()).collect::<Vec<_>>();
    assert_eq!(fills(0), ["808080", "D9E2F3", "", "D9E2F3"]);
    assert_eq!(fills(1), ["4472C4", "D9E2F3", "", "D9E2F3"]);
    assert_eq!(look(&t, 0, 1).valign, Some("center"));
    // Double sous l'en-tête (trois fois un demi-point), un quart de point entre les rangées.
    assert_eq!((lines(&t, 0, 1), lines(&t, 1, 1), lines(&t, 3, 1)), ([0.5, 0.0, 1.5, 0.0], [0.25, 0.0, 0.25, 0.0], [0.25, 0.0, 0.0, 0.0]));
    assert_eq!(look(&t, 0, 1).bottom.as_ref().unwrap().style, Some("double"));
    assert_eq!(look(&t, 1, 1).top.as_ref().unwrap().color.as_deref(), Some("BFBFBF"));
    assert_eq!(look(&t, 1, 1).pad, [0.0, 5.0, 0.0, 5.0]);
    // Sans en-tête ni bandes, il ne reste que le tableau entier.
    let bare = styled(r#"w:val="0600""#);
    assert_eq!((look(&bare, 0, 0).fill.clone(), lines(&bare, 0, 0)), (None, [0.5, 0.0, 0.25, 0.0]));
}

#[test]
fn la_place_du_tableau_sur_la_page() {
    let one = |pr: &str| tbl(pr, &[2000], &[row("", &[cell("", "a")])]);
    let settings = |mode: u32| format!("<w:settings xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:compat><w:compatSetting w:name=\"compatibilityMode\" w:uri=\"http://schemas.microsoft.com/office/word\" w:val=\"{mode}\"/></w:compat></w:settings>");
    let place = |mode: u32, pr: &str| {
        let t = doc(&[one(pr)], &[("word/settings.xml", &settings(mode))]).model().unwrap().tables.remove(0);
        (t.align, t.indent)
    };
    // Le bord sur la marge depuis Word 2013 ; avant, le texte des cellules.
    assert_eq!((place(15, ""), place(14, "")), ((None, 0.0), (None, -5.4)));
    assert_eq!(place(15, "<w:tblInd w:w=\"200\" w:type=\"dxa\"/>"), (None, 10.0));
    assert_eq!(place(14, "<w:jc w:val=\"center\"/><w:tblInd w:w=\"200\" w:type=\"dxa\"/>"), (Some("center"), 0.0));
}

#[test]
fn des_largeurs_que_le_fichier_ne_dit_pas() {
    let cells = |pr: [&str; 2]| [row("", &pr.map(|p| cell(p, "x")))];
    // Pas de grille : la largeur que demande une cellule, le reste du texte à l'autre.
    let t = table("", &[0, 0], &cells(["<w:tcW w:w=\"1360\" w:type=\"dxa\"/>", ""]));
    assert_eq!(t.grid, [68.0, TEXT - 68.0]);
    // En pour cent (Pandoc) : la grille ne dit que les proportions.
    let t = table("<w:tblW w:w=\"2500\" w:type=\"pct\"/>", &[100, 300], &cells(["", ""]));
    assert_eq!(t.grid, [TEXT / 8.0, TEXT * 3.0 / 8.0]);
    let t = table("<w:tblW w:w=\"100%\"/>", &[4680, 4680], &cells(["", ""]));
    assert_eq!(t.grid, [TEXT / 2.0; 2]);
}

#[test]
fn hauteur_en_tete_et_tableau_imbrique() {
    let inner = tbl("", &[500], &[row("", &[cell("", "dedans")])]);
    let nest = format!("<w:tc><w:tcPr/>{inner}<w:p/></w:tc>");
    let mut d = doc(
        &[
            tbl("", &[2000], &[row("<w:trPr><w:cantSplit/><w:trHeight w:val=\"400\" w:hRule=\"exact\"/><w:tblHeader/></w:trPr>", &[nest]), row("<w:trPr><w:trHeight w:val=\"300\"/><w:tblHeader w:val=\"0\"/></w:trPr>", &[cell("", "a")])]),
            tbl("", &[3000], &[row("", &[cell("", "b")])]),
        ],
        &[],
    );
    let m = d.model().unwrap();
    let t = &m.tables[0];
    assert_eq!((t.rows[0].height, t.rows[0].exact, t.rows[0].header, t.rows[0].whole), (Some(20.0), true, true, true));
    assert_eq!((t.rows[1].height, t.rows[1].exact, t.rows[1].header, t.rows[1].whole), (Some(15.0), false, false, false));
    // Le tableau d'une cellule compte : chaque paragraphe cite bien le sien.
    let last = m.paragraphs.iter().find(|p| p.text == "b").unwrap();
    assert_eq!((m.tables.len(), last.cell), (3, Some([2, 0, 0])));
    assert_eq!(m.tables[2].grid, [150.0]);
}

/// Un document dont le texte respire (8 points après, interligne 1,08) et
/// deux styles de tableau qui règlent aussi le leur.
const TEXTS: &str = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Aptos"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Corps"><w:name w:val="Corps"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:color w:val="1F3864"/></w:rPr></w:style>
<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/></w:style>
<w:style w:type="table" w:styleId="Grille"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:style>
<w:style w:type="table" w:styleId="Accent"><w:name w:val="Accent"/><w:basedOn w:val="Grille"/><w:rPr><w:sz w:val="20"/></w:rPr>
<w:tblStylePr w:type="firstRow"><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr></w:tblStylePr>
<w:tblStylePr w:type="firstCol"><w:rPr><w:b/></w:rPr></w:tblStylePr></w:style>
</w:styles>"#;

#[test]
fn le_style_du_tableau_regle_le_texte_de_ses_cellules() {
    let styled = |id: &str, corps: &str| {
        let para = |t: &str| format!("<w:tc><w:p>{corps}<w:r><w:t>{t}</w:t></w:r></w:p></w:tc>");
        let rows: Vec<String> = (0..2).map(|r| row("", &[para(&format!("a{r}")), para(&format!("b{r}"))])).collect();
        let look = r#"<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>"#;
        let m = doc(&[tbl(&format!("<w:tblStyle w:val=\"{id}\"/>{look}"), &[2000, 2000], &rows)], &[("word/styles.xml", TEXTS)]).model().unwrap();
        m.paragraphs.into_iter().map(|p| p.look).collect::<Vec<_>>()
    };
    // Avant, a0, b0, a1, b1, puis le vide qui ferme.
    let grid = styled("Grille", "");
    assert_eq!([&grid[0], &grid[1], &grid[5]].map(|l| (l.after, l.line.map(|v| (v * 100.0).round()))), [(Some(8.0), Some(108.0)), (Some(0.0), Some(100.0)), (Some(8.0), Some(108.0))]);
    let accent = styled("Accent", "");
    let said = |l: &atelier_docx::layout::Look| (l.b, l.color.clone(), l.align.clone(), l.size, l.after);
    let head = |b| (Some(b), Some("FFFFFF".to_string()), Some("center".to_string()), Some(10.0), Some(0.0));
    assert_eq!([said(&accent[1]), said(&accent[2])], [head(true), head(true)]);
    assert_eq!([said(&accent[3]), said(&accent[4])], [(Some(true), None, None, Some(10.0), Some(0.0)), (None, None, None, Some(10.0), Some(0.0))]);
    // Le style du paragraphe passe devant celui du tableau.
    let corps = styled("Accent", "<w:pPr><w:pStyle w:val=\"Corps\"/></w:pPr>");
    assert_eq!(said(&corps[2]), (Some(true), Some("1F3864".into()), Some("center".into()), Some(10.0), Some(6.0)));
}

#[test]
fn un_reglage_dans_une_cellule_se_compare_a_ce_que_son_style_de_tableau_lui_donne() {
    let para = |t: &str| format!("<w:tc><w:p><w:r><w:t>{t}</w:t></w:r></w:p></w:tc>");
    let rows: Vec<String> = (0..2).map(|r| row("", &[para(&format!("a{r}")), para(&format!("b{r}"))])).collect();
    let style = r#"<w:tblStyle w:val="Accent"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>"#;
    let mut d = doc(&[tbl(style, &[2000, 2000], &rows)], &[("word/styles.xml", TEXTS)]);
    let mut set = |v: serde_json::Value| {
        atelier_docx::ops::apply(&mut d, &serde_json::from_value(v).unwrap(), false, &sig("Thierry")).unwrap();
        d.model().unwrap().paragraphs.into_iter().map(|p| (p.look, p.segments)).collect::<Vec<_>>()
    };
    let props = |p: &str, props: serde_json::Value| serde_json::json!({"op": "format_paragraph", "paragraph": p, "props": props});
    // Huit points après : ceux du document, que le style du tableau ramène à zéro. Il faut les écrire.
    let m = set(props("p4", serde_json::json!({"after": 8.0, "line": 1.08})));
    assert_eq!((m[4].0.after, m[4].0.line.map(|v| (v * 100.0).round())), (Some(8.0), Some(108.0)));
    // L'en-tête est centré par le style : le mettre à gauche s'écrit aussi.
    let m = set(props("p2", serde_json::json!({"align": "left"})));
    assert_eq!((m[1].0.align.as_deref(), m[2].0.align.as_deref()), (Some("center"), Some("left")));
    // De même pour le gras de la première colonne, qu'on retire.
    let m = set(serde_json::json!({"op": "format_range", "paragraph": "p3", "start": 0, "end": 2, "props": {"b": false}}));
    assert_eq!(m[3].1.iter().map(|s| s.b).collect::<Vec<_>>(), [Some(false)]);
}
