//! Forme des tableaux, telle que le panneau la dessine : largeur des
//! colonnes, cellules fusionnées, bordures, trames et marges, résolues comme
//! dans Word (style du tableau et ses formats conditionnels, propriétés du
//! tableau, de la ligne, puis de la cellule). Leur texte reste dans les
//! paragraphes du modèle, qui citent le tableau, la rangée et la cellule.

use crate::table_style::{self as style, BOTTOM, Edge, Edges, LEFT, Pad, RIGHT, Spot, TOP, TableStyle, TableStyles, Uses};
use crate::erase::row_rev;
use crate::layout::Partial;
use crate::structure::holds;
use crate::table_move::caption_of;
use crate::walk;
use crate::xml::{id_of, inner_range, is_w, w_attr, w_child, w_in};
use roxmltree::{Node, NodeId};
use serde::Serialize;
use std::collections::HashSet;
use std::ops::Range;

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Table {
    /// Largeur des colonnes de la grille, en points.
    pub grid: Vec<f32>,
    /// center, right ; absent : à gauche.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<&'static str>,
    /// De la marge du texte au bord gauche du tableau, en points.
    #[serde(skip_serializing_if = "is_zero")]
    pub indent: f32,
    /// Nom du style du tableau.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub style: String,
    /// Sa légende est le paragraphe juste au-dessus (above) ou juste
    /// au-dessous (below) ; elle se déplace avec lui.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caption: Option<&'static str>,
    pub rows: Vec<Row>,
    /// Apparences des cellules, chacune une fois : [`Cell::look`] en cite le rang.
    pub looks: Vec<CellLook>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Row {
    /// Hauteur en points : au moins, ou tout juste si `exact`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<f32>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub exact: bool,
    /// Répétée en haut de chaque page.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub header: bool,
    /// Tient sur une seule page.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub whole: bool,
    /// Colonnes de la grille laissées vides avant la première cellule.
    #[serde(skip_serializing_if = "none")]
    pub before: usize,
    /// Le suivi qui la barre, sinon celui qui l'ajoute.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rev: Option<u32>,
    pub cells: Vec<Cell>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Cell {
    /// Colonnes couvertes ; absent : une.
    #[serde(skip_serializing_if = "one")]
    pub cols: usize,
    /// Rangées couvertes ; absent : une. Zéro : la cellule du dessus la couvre.
    #[serde(skip_serializing_if = "one")]
    pub rows: usize,
    #[serde(skip_serializing_if = "none")]
    pub look: usize,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct CellLook {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top: Option<Edge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right: Option<Edge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bottom: Option<Edge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<Edge>,
    /// Trame, `RRGGBB`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    /// center, bottom ; absent : en haut.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub valign: Option<&'static str>,
    /// Marges haut, droite, bas, gauche, en points.
    pub pad: [f32; 4],
}

fn is_zero(v: &f32) -> bool {
    *v == 0.0
}

fn none(v: &usize) -> bool {
    *v == 0
}

fn one(v: &usize) -> bool {
    *v == 1
}

/// Fusion verticale d'une cellule (`w:vMerge`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Merge {
    None,
    /// Première d'une fusion.
    Restart,
    /// Couverte par celle du dessus.
    Continue,
}

impl Merge {
    pub(crate) fn of(tcpr: Option<Node>) -> Merge {
        match w_in(tcpr, "vMerge") {
            None => Merge::None,
            Some(n) if w_attr(n, "val") == Some("restart") => Merge::Restart,
            Some(_) => Merge::Continue,
        }
    }
}

/// Valeur entière d'un enfant (`w:gridSpan`, `w:gridBefore`…).
pub(crate) fn count(pr: Option<Node>, name: &str) -> Option<usize> {
    w_attr(w_in(pr, name)?, "val")?.trim().parse().ok()
}

/// Word s'arrête à 63 colonnes.
pub(crate) const MAX_COLS: usize = 63;

/// Ce qui situe un tableau sur sa page.
pub(crate) struct Frame<'a> {
    pub styles: &'a TableStyles,
    /// Styles de légende.
    pub captions: &'a HashSet<String>,
    /// Largeur du texte, en points.
    pub text: f32,
    /// Le bord du tableau se pose sur la marge (Word 2013 et suivants), et
    /// non le texte de ses cellules.
    pub flush: bool,
}

/// Place d'une cellule dans sa rangée : première colonne, colonnes couvertes,
/// fusion verticale.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Slot {
    pub col: usize,
    pub span: usize,
    pub merge: Merge,
}

/// Rangées que couvre chaque cellule ; zéro pour celle qu'une autre couvre. Une
/// fusion ne se continue qu'aux mêmes colonnes : sinon la cellule est seule,
/// comme dans Word.
pub(crate) fn heights(rows: &[Vec<Slot>]) -> Vec<Vec<usize>> {
    let mut out: Vec<Vec<usize>> = Vec::with_capacity(rows.len());
    // Les fusions de la rangée du dessus, avec la place de leur première cellule.
    let mut open: Vec<(Slot, [usize; 2])> = Vec::new();
    for (r, row) in rows.iter().enumerate() {
        out.push(vec![1; row.len()]);
        let mut next = Vec::new();
        for (k, c) in row.iter().enumerate().filter(|(_, c)| c.merge != Merge::None) {
            let above = open.iter().find(|(o, _)| c.merge == Merge::Continue && (o.col, o.span) == (c.col, c.span)).map(|(_, at)| *at);
            if let Some([r0, k0]) = above {
                out[r0][k0] += 1;
                out[r][k] = 0;
            }
            next.push((*c, above.unwrap_or([r, k])));
        }
        open = next;
    }
    out
}

/// Une rangée lue : les propriétés et la place de ses cellules.
struct Line<'a, 'i> {
    node: Node<'a, 'i>,
    props: Vec<Option<Node<'a, 'i>>>,
    end: usize,
}

fn line<'a, 'i>(tr: Node<'a, 'i>) -> (Line<'a, 'i>, Vec<Slot>) {
    let pr = w_child(tr, "trPr");
    let mut end = count(pr, "gridBefore").unwrap_or(0).min(MAX_COLS);
    let props: Vec<_> = walk::cells(tr).into_iter().map(|tc| w_child(tc, "tcPr")).collect();
    let slots = props
        .iter()
        .map(|pr| {
            let slot = Slot { col: end, span: count(*pr, "gridSpan").unwrap_or(1).clamp(1, MAX_COLS), merge: Merge::of(*pr) };
            end += slot.span;
            slot
        })
        .collect();
    (Line { node: tr, props, end: end + count(pr, "gridAfter").unwrap_or(0).min(MAX_COLS) }, slots)
}

/// Les cellules fusionnées qui commencent dans une rangée que `goes` fait
/// partir et continuent dans une autre qui reste : chacune avec celle qui
/// reprend son contenu.
pub(crate) fn heirs<'a, 'i>(tbl: Node<'a, 'i>, goes: &dyn Fn(Node) -> bool) -> Vec<(Node<'a, 'i>, Node<'a, 'i>)> {
    let rows = walk::rows(tbl);
    let slots: Vec<Vec<Slot>> = rows.iter().map(|tr| line(*tr).1).collect();
    let heights = heights(&slots);
    let mut out = Vec::new();
    for r in (0..rows.len()).filter(|r| goes(rows[*r])) {
        for (k, c) in slots[r].iter().enumerate() {
            let heir = (r + 1..r + heights[r][k]).find(|n| !goes(rows[*n]));
            if let Some((n, i)) = heir.and_then(|n| Some((n, slots[n].iter().position(|s| s.col == c.col)?))) {
                out.push((walk::cells(rows[r])[k], walk::cells(rows[n])[i]));
            }
        }
    }
    out
}

/// Fait passer le contenu de la cellule fusionnée `from` à celle qui la
/// continue, `to`, qui devient la première de la fusion.
pub(crate) fn hand_over(src: &str, from: Node, to: Node) -> Vec<(Range<usize>, String)> {
    let body = |tc: Node| {
        let inner = inner_range(tc).unwrap_or(tc.range().end..tc.range().end);
        w_child(tc, "tcPr").map_or(inner.start, |p| p.range().end)..inner.end
    };
    let mut text = src[body(from)].to_string();
    // Du texte que la fusion cachait dans la cellule couverte ne se perd pas.
    if to.children().any(|p| is_w(p, "p") && holds(p, None)) {
        text.push_str(&src[body(to)]);
    }
    let mark = w_in(w_child(to, "tcPr"), "vMerge").map(|m| (m.range(), "<w:vMerge w:val=\"restart\"/>".to_string()));
    mark.into_iter().chain([(body(to), text)]).collect()
}

/// La cellule d'un paragraphe ; une zone de texte n'en a pas.
pub(crate) fn cell_of<'a, 'i>(p: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    p.ancestors().take_while(|n| !is_w(*n, "txbxContent")).find(|n| is_w(*n, "tc"))
}

/// Largeur que sa cellule laisse à un paragraphe, en points.
pub(crate) fn room(p: Node, frame: &Frame) -> Option<f32> {
    let tc = cell_of(p)?;
    let tr = tc.ancestors().find(|n| is_w(*n, "tr"))?;
    let tbl = tr.ancestors().find(|n| is_w(*n, "tbl"))?;
    let table = read(tbl, frame);
    let row = table.rows.get(walk::rows(tbl).iter().position(|n| *n == tr)?)?;
    let k = walk::cells(tr).iter().position(|n| *n == tc)?;
    let cell = row.cells.get(k)?;
    let first = row.before + row.cells[..k].iter().map(|c| c.cols).sum::<usize>();
    let pad = table.looks[cell.look].pad;
    Some(table.grid.get(first..first + cell.cols)?.iter().sum::<f32>() - pad[LEFT] - pad[RIGHT])
}

/// Ce que le style de son tableau donne au texte d'un paragraphe.
pub(crate) fn around(p: Node, styles: &TableStyles) -> Option<Partial> {
    let tc = cell_of(p)?;
    let tbl = tc.ancestors().find(|n| is_w(*n, "tbl"))?;
    texts(tbl, styles).into_iter().find(|(id, _)| *id == tc.id()).map(|(_, t)| t)
}

/// Ce que le style du tableau donne au texte de chaque cellule ; rien, si le
/// style n'en dit rien.
pub(crate) fn texts(tbl: Node, styles: &TableStyles) -> Vec<(NodeId, Partial)> {
    let pr = w_child(tbl, "tblPr");
    let style = styles.get(w_in(pr, "tblStyle").and_then(|n| w_attr(n, "val")));
    if !style.writes() {
        return Vec::new();
    }
    let uses = Uses::read(pr);
    let rows = walk::rows(tbl);
    let (lines, slots): (Vec<Line>, Vec<Vec<Slot>>) = rows.iter().map(|tr| line(*tr)).unzip();
    let heights = heights(&slots);
    let width = lines.iter().map(|l| l.end).max().unwrap_or(0);
    let mut out = Vec::new();
    for (r, tr) in rows.iter().enumerate() {
        for (k, tc) in walk::cells(*tr).into_iter().enumerate() {
            let c = slots[r][k];
            out.push((tc.id(), style.text(uses, &Spot { rows: r..r + heights[r][k].max(1), cols: c.col..c.col + c.span, height: rows.len(), width })));
        }
    }
    out
}

pub(crate) fn read(tbl: Node, frame: &Frame) -> Table {
    let pr = w_child(tbl, "tblPr");
    let named = w_in(pr, "tblStyle").and_then(|n| w_attr(n, "val"));
    let style = frame.styles.get(named);
    let uses = Uses::read(pr);
    let (lines, slots): (Vec<Line>, Vec<Vec<Slot>>) = walk::rows(tbl).into_iter().map(line).unzip();
    let heights = heights(&slots);
    let width = lines.iter().map(|l| l.end).max().unwrap_or(0);
    // Le tableau : son style, puis ses propriétés.
    let mut borders = style.borders().clone();
    lay(&mut borders, style::edges(w_in(pr, "tblBorders")));
    let mut pad = [Some(0.0), Some(5.4), Some(0.0), Some(5.4)];
    wrap(&mut pad, style.pad());
    wrap(&mut pad, style::pad(w_in(pr, "tblCellMar")));
    let align = style::align(pr).or(style.align);
    let indent = w_in(pr, "tblInd").and_then(style::length).or(style.indent).unwrap_or(0.0);
    let mut out = Table {
        grid: grid(tbl, &lines, &slots, width, frame.text),
        align: align.filter(|a| *a != "left"),
        indent: if align.is_some_and(|a| a != "left") { 0.0 } else { indent - if frame.flush { 0.0 } else { pad[LEFT].unwrap_or(0.0) } },
        style: named.map(|_| style.name.clone()).unwrap_or_default(),
        caption: caption_of(tbl, frame.captions).map(|(side, _)| side),
        rows: Vec::with_capacity(lines.len()),
        looks: Vec::new(),
    };
    for (r, l) in lines.iter().enumerate() {
        let pr = w_child(l.node, "trPr");
        // Exceptions de la rangée aux propriétés du tableau.
        let but = w_child(l.node, "tblPrEx");
        let (mut around, mut pad) = (borders.clone(), pad);
        lay(&mut around, style::edges(w_in(but, "tblBorders")));
        wrap(&mut pad, style::pad(w_in(but, "tblCellMar")));
        let mut cells = Vec::with_capacity(slots[r].len());
        for (k, c) in slots[r].iter().enumerate() {
            let rows = heights[r][k];
            let at = Spot { rows: r..r + rows.max(1), cols: c.col..c.col + c.span, height: lines.len(), width };
            // Le bas d'une cellule fusionnée est celui de sa dernière rangée.
            let last = at.rows.end - 1;
            let foot = slots[last].iter().position(|f| f.col == c.col).map_or(l.props[k], |f| lines[last].props[f]);
            let look = look(l.props[k], foot, &style, uses, &at, &around, pad);
            let look = out.looks.iter().position(|l| *l == look).unwrap_or_else(|| {
                out.looks.push(look);
                out.looks.len() - 1
            });
            cells.push(Cell { cols: c.span, rows, look });
        }
        let height = w_in(pr, "trHeight");
        out.rows.push(Row {
            height: height.and_then(|h| w_attr(h, "val")).and_then(|v| v.trim().parse::<f32>().ok()).map(|v| v / 20.0).filter(|v| *v > 0.0),
            exact: height.and_then(|h| w_attr(h, "hRule")) == Some("exact"),
            header: on(pr, "tblHeader"),
            whole: on(pr, "cantSplit"),
            before: slots[r].first().map_or(0, |c| c.col),
            rev: ["del", "ins"].iter().find_map(|kind| id_of(row_rev(l.node, kind)?)),
            cells,
        });
    }
    out
}

pub(crate) fn on(pr: Option<Node>, name: &str) -> bool {
    w_in(pr, name).is_some_and(|n| !matches!(w_attr(n, "val"), Some("0" | "false" | "off")))
}

fn lay(under: &mut Edges, over: Edges) {
    under.iter_mut().zip(over).filter(|(_, o)| o.is_some()).for_each(|(u, o)| *u = o);
}

fn wrap(under: &mut Pad, over: Pad) {
    under.iter_mut().zip(over).for_each(|(u, o)| *u = o.or(*u));
}

fn look(pr: Option<Node>, foot: Option<Node>, style: &TableStyle, uses: Uses, at: &Spot, around: &Edges, mut pad: Pad) -> CellLook {
    let styled = style.cell(uses, at);
    let own = style::edges(w_in(pr, "tcBorders"));
    let below = style::edges(w_in(foot, "tcBorders"));
    // La cellule, puis les formats conditionnels du style, puis le tableau.
    let side = |s: usize| if s == BOTTOM { &below } else { &own }[s].clone().or_else(|| styled.edges[s].clone()).or_else(|| style::outline(around, s, at)).flatten();
    wrap(&mut pad, style::pad(w_in(pr, "tcMar")));
    CellLook {
        top: side(TOP),
        right: side(RIGHT),
        bottom: side(BOTTOM),
        left: side(LEFT),
        fill: style::fill(w_in(pr, "shd")).or(styled.fill).flatten(),
        valign: style::valign(pr).or(styled.valign).filter(|v| *v != "top"),
        pad: pad.map(|v| v.unwrap_or(0.0)),
    }
}

/// Largeur des colonnes, en points. Word les enregistre dans la grille ; un
/// fichier écrit autrement peut n'en rien dire : on prend alors celle que
/// demandent les cellules, sinon un partage égal de la largeur du texte.
fn grid(tbl: Node, lines: &[Line], slots: &[Vec<Slot>], width: usize, text: f32) -> Vec<f32> {
    let mut grid: Vec<f32> = w_child(tbl, "tblGrid")
        .map(|g| g.children().filter(|n| is_w(*n, "gridCol")).map(|n| w_attr(n, "w").and_then(|v| v.trim().parse::<f32>().ok()).unwrap_or(0.0).max(0.0) / 20.0).collect())
        .unwrap_or_default();
    grid.resize(grid.len().max(width), 0.0);
    let cells = lines.iter().zip(slots).flat_map(|(l, row)| l.props.iter().zip(row));
    fill_in(&mut grid, cells.filter(|(_, c)| c.span == 1).map(|(pr, c)| (c.col, w_in(*pr, "tcW").and_then(style::length).unwrap_or(0.0))), text);
    // Une largeur en pour cent se compte sur la page, pas dans la grille.
    if let Some(share) = w_in(w_child(tbl, "tblPr"), "tblW").and_then(percent) {
        let (sum, want) = (grid.iter().sum::<f32>(), text * share);
        if sum > 0.0 && want > 0.0 && (sum / want - 1.0).abs() > 0.02 {
            grid.iter_mut().for_each(|w| *w = (*w * want / sum * 20.0).round() / 20.0);
        }
    }
    grid
}

/// Complète les colonnes sans largeur : `asked` (colonne, largeur), puis un
/// partage égal de ce qui reste du texte.
pub(crate) fn fill_in(grid: &mut [f32], asked: impl Iterator<Item = (usize, f32)>, text: f32) {
    if grid.iter().all(|w| *w > 0.0) {
        return;
    }
    let blank: Vec<bool> = grid.iter().map(|w| *w <= 0.0).collect();
    for (col, w) in asked.filter(|(col, _)| blank.get(*col) == Some(&true)) {
        grid[col] = grid[col].max(w);
    }
    let left = grid.iter().filter(|w| **w <= 0.0).count();
    if left > 0 {
        let share = ((text - grid.iter().sum::<f32>()) / left as f32).max(text / grid.len() as f32 / 4.0);
        grid.iter_mut().filter(|w| **w <= 0.0).for_each(|w| *w = (share * 20.0).round() / 20.0);
    }
}

/// Part de la largeur du texte (`w:type="pct"`, en cinquantièmes de pour cent
/// ou « 100% »).
fn percent(n: Node) -> Option<f32> {
    let v = w_attr(n, "w")?.trim();
    match v.strip_suffix('%') {
        Some(p) => p.parse::<f32>().ok().map(|p| p / 100.0),
        None => v.parse::<f32>().ok().filter(|_| w_attr(n, "type") == Some("pct")).map(|p| p / 5000.0),
    }
    .filter(|p| *p > 0.0)
}
