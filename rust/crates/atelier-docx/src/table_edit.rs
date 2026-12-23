//! Créer un tableau, réunir ou couper ses cellules, poser ses traits, régler
//! ses colonnes. Word ne suit aucune de ces retouches, sauf le tableau neuf,
//! dont chaque ligne est ajoutée en suivi.

use crate::edit::{END, fresh_para_ids, next_ids, target};
use crate::erase::neighbour;
use crate::layout::{Look, Page, Styles, page_in};
use crate::story::ranked;
use crate::structure::{has_section, marker};
use crate::table::{At, Landed, rework};
use crate::table_draft::{Draft, Rect, Row, attr};
use crate::table_style::TableStyles;
use crate::tables::MAX_COLS;
use crate::walk;
use crate::xml::{self, is_w};
use crate::{Docx, Result, Signature, err};
use roxmltree::Node;
use serde::Serialize;
use std::ops::Range;

/// Rangées d'un tableau qu'on crée, au plus.
const MAX_ROWS: usize = 200;

/// Ce que serait un tableau neuf : l'éditeur le dessine avant de le poser.
#[derive(Serialize, Debug, Clone, PartialEq, Default)]
pub struct NewTable {
    /// Sa largeur, et son retrait depuis la marge du texte, en points.
    pub width: f32,
    pub indent: f32,
    /// L'allure de ses cellules vides, puis d'une ligne vide à côté de lui.
    pub cell: Look,
    pub line: Look,
}

impl NewTable {
    pub(crate) fn read(styles: &Styles, page: Option<&Page>, flush: bool) -> Self {
        let line = styles.text();
        let cell = Look { align: None, before: Some(0.0), after: Some(0.0), line: Some(1.0), line_exact: None, line_min: None, left: None, right: None, first: None, ..line.clone() };
        NewTable { width: width(page, flush) as f32 / 20.0, indent: if flush { 0.0 } else { -PAD }, cell, line }
    }
}

/// Marge gauche et droite des cellules, en points : celle que Word donne.
const PAD: f32 = 5.4;

/// Largeur d'un tableau neuf, en vingtièmes de point : celle du texte. Avant
/// Word 2013, son bord déborde dans les marges (`flush` : non), pour que ses
/// mots s'alignent sur ceux de la page.
fn width(page: Option<&Page>, flush: bool) -> u32 {
    let text = page.map_or(468.0, |p| p.width - p.left - p.right);
    let out = if flush { 0.0 } else { 2.0 * PAD };
    ((text + out) * 20.0).round() as u32
}

/// Un tableau de `rows` lignes et `cols` colonnes égales, sur la largeur du
/// texte, à la position `at` du paragraphe : devant lui, après lui, ou entre
/// ses deux moitiés. Le curseur va dans sa première cellule.
pub fn insert_table(docx: &mut Docx, paragraph: &str, at: usize, rows: usize, cols: usize, tracked: bool, sig: &Signature) -> Result<Landed> {
    let (rows, cols) = (rows.clamp(1, MAX_ROWS), cols.clamp(1, MAX_COLS));
    let (_, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let t = target(&src, &doc, paragraph)?;
    let Some(p) = doc.descendants().find(|n| is_w(*n, "p") && n.range() == t.p_range) else { return err(format!("paragraphe {paragraph} introuvable")) };
    if p.ancestors().any(|a| is_w(a, "tc")) {
        return err("un tableau dans une cellule : à insérer dans Word");
    }
    let len = t.text.chars().count();
    // Une ligne vide entre deux tableaux les sépare : le nouveau vient après.
    let table = |n: Option<Node>| n.is_some_and(|n| is_w(n, "tbl"));
    let before = if len == 0 { !table(neighbour(p, false, &|_| false)) || has_section(p) } else { at == 0 };
    let cut = !before && (at < len || has_section(p));
    drop(doc);
    if cut {
        // Le paragraphe s'ouvre : le tableau vient devant sa seconde moitié.
        crate::structure::split(docx, paragraph, if at < len { at } else { END }, tracked, sig)?;
    }
    let (story, src) = docx.story_src(paragraph)?;
    let sheet = docx.sheet()?;
    let doc = xml::parse(&src)?;
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let Some(k) = crate::story::local_index(&paras, &story.local) else { return err(format!("paragraphe {paragraph} introuvable")) };
    // `split` laisse son rang à la première moitié et son identité à la seconde.
    let k = if cut && story.local.starts_with('p') { k + 1 } else { k };
    let p = paras[k].node;
    let before = before || cut;
    let next = neighbour(p, true, &|_| false);
    let gap = if before { table(neighbour(p, false, &|_| false)) } else { !next.is_some_and(|n| is_w(n, "p")) };

    let wide = width(page_in(&doc, &sheet.styles).as_ref(), crate::model::flush_tables(docx)?);
    let grid: Vec<u32> = (0..cols as u32).map(|c| wide * (c + 1) / cols as u32 - wide * c / cols as u32).collect();
    let mut draft = Draft::new(rows, grid, &cell_paragraph(&sheet.styles.text()));
    match sheet.tables.named("Table Grid") {
        Some(id) => draft.put("tblStyle", format!("<w:tblStyle w:val=\"{}\"/>", xml::escape_attr(id))),
        None => Side::ALL.iter().for_each(|s| draft.edge(s.name(), Some(Pen::default().write(s.name())))),
    }
    draft.put("tblW", format!("<w:tblW w:w=\"{wide}\" w:type=\"dxa\"/>"));
    draft.put("tblLayout", "<w:tblLayout w:type=\"fixed\"/>".into());
    draft.put("tblLook", LOOK.into());
    draft.sync();
    if tracked {
        for (row, id) in draft.rows.iter_mut().zip(next_ids(docx, rows as u32)?) {
            row.mark("ins", marker("ins", id, sig));
        }
    }
    let known = src.contains(" w14:paraId=\"");
    let mut ids = fresh_para_ids(docx, &format!("{paragraph}{}{}", src.len(), sig.date), if known { draft.fresh() + 1 } else { 0 })?;
    let blank = ids.pop().map_or("<w:p/>".to_string(), |id| format!("<w:p w14:paraId=\"{id}\"/>"));
    let table = draft.write(ids);
    let (place, raw) = match (before, gap) {
        (true, false) => (p.range().start, table),
        (true, true) => (p.range().start, format!("{blank}{table}")),
        (false, false) => (p.range().end, table),
        (false, true) => (p.range().end, format!("{table}{blank}")),
    };
    let home = k + usize::from(!before) + usize::from(before && gap);
    let out = xml::splice(&src, vec![(place..place, raw)])?;
    drop(doc);
    docx.set_part(&story.part, out);
    Ok(Landed { paragraph: ranked(paragraph, home), at: 0, tracked })
}

const LOOK: &str = r#"<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>"#;

/// Le paragraphe d'une cellule neuve : serré et à gauche, même si le texte
/// courant (`look`) est espacé, en retrait ou justifié.
fn cell_paragraph(look: &crate::layout::Look) -> String {
    let set = |v: Option<f32>| v.is_some_and(|v| v != 0.0);
    let loose = set(look.before) || set(look.after) || look.line.is_some_and(|l| l != 1.0) || look.line_exact.is_some() || look.line_min.is_some();
    let mut ppr = String::new();
    if loose {
        ppr.push_str(r#"<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>"#);
    }
    if set(look.left) || set(look.right) || set(look.first) {
        ppr.push_str(r#"<w:ind w:left="0" w:right="0" w:firstLine="0"/>"#);
    }
    if look.align.as_deref().is_some_and(|a| a != "left") {
        ppr.push_str(r#"<w:jc w:val="left"/>"#);
    }
    if ppr.is_empty() { "<w:p/>".into() } else { format!("<w:p><w:pPr>{ppr}</w:pPr></w:p>") }
}

/// Réunit les cellules de celle du paragraphe à celle de `to`.
pub fn merge_cells(docx: &mut Docx, paragraph: &str, to: &str) -> Result<Landed> {
    rework(docx, paragraph, Some(to), |t, [a, b], _| {
        let rect = t.rect(a, b);
        if t.visible(&rect).len() < 2 {
            return err("choisir au moins deux cellules à fusionner");
        }
        if t.rows[rect.rows.clone()].iter().any(|r| r.struck()) {
            return err("une de ces lignes est supprimée en suivi : accepter ou refuser la suppression d'abord");
        }
        let home = [rect.rows.start, t.rows[rect.rows.start].over(rect.cols.start).unwrap_or(0)];
        t.merge(&rect);
        Ok(home)
    })
}

/// Fractionne la cellule du paragraphe en `rows` lignes et `cols` colonnes ;
/// sans l'un ni l'autre, défait sa fusion. Son contenu reste dans la première.
pub fn split_cell(docx: &mut Docx, paragraph: &str, rows: Option<usize>, cols: Option<usize>) -> Result<Landed> {
    rework(docx, paragraph, None, |t, [at, _], _| {
        let ([r, k], reach) = t.seen(at);
        let parts = match (rows, cols) {
            (None, None) if reach.len() == 1 && t.rows[r].cells[k].slot.span == 1 => return err("cette cellule n'est pas fusionnée"),
            (None, None) => None,
            (rows, cols) => Some([rows.unwrap_or(1).clamp(1, MAX_ROWS), cols.unwrap_or(1).clamp(1, MAX_COLS)]),
        };
        if parts == Some([1, 1]) {
            return err("dire en combien de lignes ou de colonnes fractionner la cellule");
        }
        t.split([r, k], parts)?;
        Ok([r, k])
    })
}

/// Répète les `rows` premières lignes en haut de chaque page (0 : aucune).
pub fn table_header(docx: &mut Docx, paragraph: &str, rows: usize) -> Result<Landed> {
    rework(docx, paragraph, None, |t, [at, _], _| {
        for (r, row) in t.rows.iter_mut().enumerate() {
            if row.header() != (r < rows) {
                row.set_header(r < rows);
            }
        }
        Ok(at)
    })
}

/// Donne aux colonnes de la grille les largeurs `widths`, en points, et pousse
/// le tableau de `shift` vers la droite : son bord gauche, quand on le tire.
pub fn column_widths(docx: &mut Docx, paragraph: &str, widths: &[f32], shift: f32) -> Result<Landed> {
    rework(docx, paragraph, None, |t, [at, _], around| {
        if widths.len() != t.grid.len() || widths.iter().any(|w| !w.is_finite() || *w <= 0.0) {
            return err(format!("ce tableau a {} colonnes : donner autant de largeurs, en points", t.grid.len()));
        }
        t.grid = widths.iter().map(|w| (w * 20.0).round().clamp(20.0, 31_680.0) as u32).collect();
        if t.props.get("tblW").is_some_and(|raw| raw.contains("\"pct\"")) {
            t.put("tblW", "<w:tblW w:w=\"0\" w:type=\"dxa\"/>".into());
        }
        if shift.is_finite() && shift != 0.0 {
            let own = t.props.get("tblInd").filter(|raw| !raw.contains("\"pct\"")).and_then(|raw| attr(raw, "w")?.parse::<f32>().ok());
            let style = || around.styles.get(t.props.get("tblStyle").and_then(|raw| attr(raw, "val"))).indent.unwrap_or(0.0) * 20.0;
            let to = (own.unwrap_or_else(style) + shift * 20.0).round().clamp(-31_680.0, 31_680.0) as i32;
            t.put("tblInd", format!("<w:tblInd w:w=\"{to}\" w:type=\"dxa\"/>"));
        }
        t.sync();
        Ok(at)
    })
}

/// Donne au tableau le style `style` (son identifiant ou son nom) : les
/// bordures et les trames posées à la main s'effacent devant lui.
pub fn table_style(docx: &mut Docx, paragraph: &str, style: &str) -> Result<Landed> {
    rework(docx, paragraph, None, |t, [at, _], around| {
        let Some(id) = around.styles.find(style) else { return err(format!("style de tableau « {style} » introuvable dans ce document")) };
        t.put("tblStyle", format!("<w:tblStyle w:val=\"{}\"/>", xml::escape_attr(id)));
        t.props.drop(&["shd"]);
        if !t.props.has("tblLook") {
            t.put("tblLook", LOOK.into());
        }
        Side::ALL.iter().for_each(|s| t.edge(s.name(), None));
        for c in t.rows.iter_mut().flat_map(|r| &mut r.cells) {
            c.props.drop(&["shd"]);
            Side::ALL.iter().for_each(|s| c.edge(s.name(), None));
        }
        t.rows.iter_mut().for_each(Row::conform);
        Ok(at)
    })
}

/// Un bord d'un groupe de cellules, ou les traits entre elles.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Side {
    Top,
    Bottom,
    Left,
    Right,
    InsideH,
    InsideV,
}

impl Side {
    const ALL: [Side; 6] = [Side::Top, Side::Left, Side::Bottom, Side::Right, Side::InsideH, Side::InsideV];

    fn name(self) -> &'static str {
        match self {
            Side::Top => "top",
            Side::Bottom => "bottom",
            Side::Left => "left",
            Side::Right => "right",
            Side::InsideH => "insideH",
            Side::InsideV => "insideV",
        }
    }
}

/// Bordures toutes prêtes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Preset {
    /// Partout.
    All,
    /// Le tour seul.
    Outline,
    /// Le tableau scientifique : un trait en haut, un sous l'en-tête, un en bas.
    Rules,
    /// Nulle part.
    None,
}

/// Le trait à poser.
#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
#[serde(default)]
pub struct Pen {
    /// En points.
    pub size: f32,
    /// `RRGGBB`, ou `auto` : la couleur du texte.
    pub color: String,
    /// single, double, dashed, dotted.
    pub style: String,
}

impl Default for Pen {
    fn default() -> Pen {
        Pen { size: 0.5, color: "auto".into(), style: "single".into() }
    }
}

impl Pen {
    fn write(&self, side: &str) -> String {
        let style = ["single", "double", "dashed", "dotted"].into_iter().find(|s| *s == self.style).unwrap_or("single");
        let color = Some(self.color.trim_start_matches('#')).filter(|c| c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit())).map_or("auto".into(), str::to_ascii_uppercase);
        let eighths = (self.size * 8.0).round().clamp(2.0, 96.0) as u32;
        format!("<w:{side} w:val=\"{style}\" w:sz=\"{eighths}\" w:space=\"0\" w:color=\"{color}\"/>")
    }

    fn heavier(&self, size: f32) -> Pen {
        Pen { size: self.size.max(size), ..self.clone() }
    }
}

/// Trace ou efface des bordures : d'un tableau entier, ou (`to`) des cellules
/// de celle du paragraphe à celle de `to`. `preset` règle tous les bords d'un
/// coup ; sinon ceux de `sides` se tracent (`on`) ou s'effacent.
pub fn table_borders(docx: &mut Docx, paragraph: &str, to: Option<&str>, preset: Option<Preset>, sides: &[Side], on: bool, pen: &Pen) -> Result<Landed> {
    rework(docx, paragraph, to, |t, [a, b], around| {
        let whole = Rect { rows: 0..t.rows.len(), cols: 0..t.grid.len() };
        let rect = if to.is_some() { t.rect(a, b) } else { whole.clone() };
        let mut plan: Vec<(Rect, Side, Option<Pen>)> = Vec::new();
        let mut set = |rect: &Rect, sides: &[Side], pen: Option<Pen>| plan.extend(sides.iter().map(|s| (rect.clone(), *s, pen.clone())));
        match preset {
            Some(Preset::All) => set(&rect, &Side::ALL, Some(pen.clone())),
            Some(Preset::None) => set(&rect, &Side::ALL, None),
            Some(Preset::Outline) => {
                set(&rect, &[Side::InsideH, Side::InsideV], None);
                set(&rect, &[Side::Top, Side::Left, Side::Bottom, Side::Right], Some(pen.clone()));
            }
            Some(Preset::Rules) => {
                set(&rect, &[Side::InsideH, Side::InsideV, Side::Left, Side::Right], None);
                set(&rect, &[Side::Top, Side::Bottom], Some(pen.heavier(1.0)));
                let head = t.head(&rect.rows);
                if head < rect.rows.end {
                    set(&Rect { rows: rect.rows.start..head, cols: rect.cols.clone() }, &[Side::Bottom], Some(pen.clone()));
                }
            }
            None if sides.is_empty() => return err("dire quelles bordures tracer : preset ou sides"),
            None => set(&rect, sides, on.then(|| pen.clone())),
        }
        // Un style qui trace lui-même des cellules passe devant les bordures
        // du tableau : il faut alors les poser cellule par cellule.
        let style = t.props.get("tblStyle").and_then(|raw| attr(raw, "val"));
        let ruled = around.styles.get(style).rules_cells() || t.rows.iter().any(|r| r.own_borders());
        for (rect, side, pen) in plan {
            let raw = |name: &str| Some(pen.as_ref().map_or_else(|| format!("<w:{name} w:val=\"nil\"/>"), |p| p.write(name)));
            if rect == whole && !ruled {
                t.edge(side.name(), raw(side.name()));
                clear(t, &rect, side);
            } else {
                draw(t, &rect, side, &raw);
            }
        }
        Ok(t.seen(a).0)
    })
}

/// Les cellules du rectangle qui touchent son bord `side`, ou toutes celles
/// qui ont une voisine de ce côté, et le nom du trait qu'elles y portent.
fn edges_of(t: &Draft, rect: &Rect, side: Side) -> Vec<(At, &'static str)> {
    let mut out = Vec::new();
    for at @ [r, k] in t.within(rect) {
        let cols = t.rows[r].cells[k].cols();
        // Une cellule fusionnée n'a de haut et de bas qu'à ses bouts.
        let (_, rows) = t.seen(at);
        let ends = [
            ("top", rows.start == r, rows.start <= rect.rows.start, matches!(side, Side::Top), matches!(side, Side::InsideH)),
            ("bottom", rows.end == r + 1, rows.end >= rect.rows.end, matches!(side, Side::Bottom), matches!(side, Side::InsideH)),
            ("left", true, cols.start <= rect.cols.start, matches!(side, Side::Left), matches!(side, Side::InsideV)),
            ("right", true, cols.end >= rect.cols.end, matches!(side, Side::Right), matches!(side, Side::InsideV)),
        ];
        out.extend(ends.into_iter().filter(|(_, real, edge, outer, inner)| *real && if *edge { *outer } else { *inner }).map(|(name, ..)| (at, name)));
    }
    out
}

/// Retire aux cellules le trait qu'elles ont à la main : celui du tableau
/// se voit alors.
fn clear(t: &mut Draft, rect: &Rect, side: Side) {
    for ([r, k], name) in edges_of(t, rect, side) {
        t.rows[r].cells[k].edge(name, None);
    }
}

/// Pose un trait cellule par cellule, et le même sur le bord d'en face des
/// voisines : de deux traits qui se touchent, Word garde le plus épais.
fn draw(t: &mut Draft, rect: &Rect, side: Side, raw: &dyn Fn(&str) -> Option<String>) {
    for ([r, k], name) in edges_of(t, rect, side) {
        t.rows[r].cells[k].edge(name, raw(name));
        let cols = t.rows[r].cells[k].cols();
        let (row, facing, over): (Option<usize>, &str, Range<usize>) = match name {
            "top" => (r.checked_sub(1), "bottom", cols),
            "bottom" => (Some(r + 1), "top", cols),
            "left" => (Some(r), "right", cols.start.wrapping_sub(1)..cols.start),
            _ => (Some(r), "left", cols.end..cols.end + 1),
        };
        let Some(row) = row.and_then(|r| t.rows.get_mut(r)) else { continue };
        // Une voisine plus large garde son trait : il en longe d'autres.
        for c in row.cells.iter_mut().filter(|c| if name == "top" || name == "bottom" { over.start <= c.slot.col && c.cols().end <= over.end } else { c.cols().contains(&over.start) }) {
            c.edge(facing, raw(facing));
        }
    }
}

/// Un style de tableau du document.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct TableLook {
    pub id: String,
    pub name: String,
}

/// Les styles de tableau à proposer : tous ceux du document, sauf celui des
/// tableaux qui n'en ont pas.
pub(crate) fn offered(styles: &TableStyles) -> Vec<TableLook> {
    styles.all().filter(|(id, _)| Some(*id) != styles.plain()).map(|(id, name)| TableLook { id: id.to_string(), name: name.to_string() }).collect()
}
