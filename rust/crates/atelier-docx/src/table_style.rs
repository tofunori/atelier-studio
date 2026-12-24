//! Styles de tableau (`w:style w:type="table"`) : bordures, trame, marges,
//! alignement et texte que donnent un style, ses parents et ses formats
//! conditionnels (première ligne, lignes alternées, coins), selon la place de
//! la cellule.

use crate::layout::{Partial, Theme, partial_of};
use crate::xml::{self, is_w, w_attr, w_child, w_in};
use roxmltree::Node;
use serde::Serialize;
use std::collections::HashMap;
use std::ops::Range;

/// Un trait de bordure.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Edge {
    /// Épaisseur en points, traits et vide compris pour un trait double.
    pub size: f32,
    /// dashed, dotted, double ; absent : trait plein.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub style: Option<&'static str>,
    /// `RRGGBB` ; absente : la couleur du texte.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// Rangs dans [`Edges`].
pub(crate) const TOP: usize = 0;
pub(crate) const RIGHT: usize = 1;
pub(crate) const BOTTOM: usize = 2;
pub(crate) const LEFT: usize = 3;
const INSIDE_H: usize = 4;
const INSIDE_V: usize = 5;

/// Les six bordures d'un tableau, d'une région ou d'une cellule. `None` : rien
/// n'en est dit ; `Some(None)` : pas de trait, quoi qu'en dise le reste.
pub(crate) type Edges = [Option<Option<Edge>>; 6];

/// Marges d'une cellule en points : haut, droite, bas, gauche.
pub(crate) type Pad = [Option<f32>; 4];

/// Lit `w:tblBorders` ou `w:tcBorders`.
pub(crate) fn edges(borders: Option<Node>) -> Edges {
    let side = |names: &[&str]| names.iter().find_map(|n| w_in(borders, n)).map(edge);
    [side(&["top"]), side(&["right", "end"]), side(&["bottom"]), side(&["left", "start"]), side(&["insideH"]), side(&["insideV"])]
}

fn edge(n: Node) -> Option<Edge> {
    // Un trait double compte ses deux traits et le vide entre eux.
    let (style, lines) = match w_attr(n, "val").unwrap_or("nil") {
        "nil" | "none" => return None,
        "dotted" => (Some("dotted"), 1.0),
        "dashed" | "dashSmallGap" | "dotDash" | "dotDotDash" | "dashDotStroked" => (Some("dashed"), 1.0),
        "double" | "triple" | "doubleWave" => (Some("double"), 3.0),
        _ => (None, 1.0),
    };
    // En huitièmes de point ; Word s'en tient à un quart de point au moins.
    let eighths = w_attr(n, "sz").and_then(|v| v.trim().parse::<f32>().ok()).unwrap_or(4.0);
    Some(Edge { size: (eighths / 8.0).clamp(0.25, 12.0) * lines, style, color: w_attr(n, "color").and_then(hex) })
}

fn hex(v: &str) -> Option<String> {
    (v.len() == 6 && v.bytes().all(|b| b.is_ascii_hexdigit())).then(|| v.to_ascii_uppercase())
}

/// Couleur de fond d'un `w:shd` ; `Some(None)` : aucune.
pub(crate) fn fill(shd: Option<Node>) -> Option<Option<String>> {
    let n = shd?;
    let (paper, ink) = (w_attr(n, "fill").and_then(hex), w_attr(n, "color").and_then(hex));
    Some(match w_attr(n, "val").unwrap_or("clear") {
        "nil" => None,
        "solid" => Some(ink.unwrap_or_else(|| "000000".into())),
        // `pct25` : un quart d'encre sur le fond.
        v => match v.strip_prefix("pct").and_then(|p| p.parse::<f32>().ok()) {
            Some(p) => Some(mix(ink.as_deref().unwrap_or("000000"), paper.as_deref().unwrap_or("FFFFFF"), p / 100.0)),
            None => paper,
        },
    })
}

fn mix(ink: &str, paper: &str, part: f32) -> String {
    let at = |c: &str, k: usize| f32::from(u8::from_str_radix(&c[2 * k..2 * k + 2], 16).unwrap_or(0));
    (0..3).map(|k| format!("{:02X}", (at(ink, k) * part + at(paper, k) * (1.0 - part)).round() as u8)).collect()
}

/// Lit `w:tblCellMar` ou `w:tcMar`.
pub(crate) fn pad(mar: Option<Node>) -> Pad {
    let side = |names: &[&str]| names.iter().find_map(|n| w_in(mar, n)).and_then(length);
    [side(&["top"]), side(&["right", "end"]), side(&["bottom"]), side(&["left", "start"])]
}

/// Longueur en points d'un élément `w:w`/`w:type`, sauf en pour cent.
pub(crate) fn length(n: Node) -> Option<f32> {
    match w_attr(n, "type").unwrap_or("dxa") {
        "dxa" => w_attr(n, "w").and_then(|v| v.trim().parse::<f32>().ok()).map(|v| v / 20.0),
        "nil" => Some(0.0),
        _ => None,
    }
}

pub(crate) fn valign(pr: Option<Node>) -> Option<&'static str> {
    Some(match w_attr(w_in(pr, "vAlign")?, "val")? {
        "center" => "center",
        "bottom" => "bottom",
        _ => "top",
    })
}

/// Alignement d'un tableau sur la page (`w:jc`).
pub(crate) fn align(tblpr: Option<Node>) -> Option<&'static str> {
    Some(match w_attr(w_in(tblpr, "jc")?, "val")? {
        "center" => "center",
        "right" | "end" => "right",
        _ => "left",
    })
}

/// Parties d'un style de tableau qu'un tableau met en œuvre (`w:tblLook`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Uses {
    first_row: bool,
    last_row: bool,
    first_col: bool,
    last_col: bool,
    row_bands: bool,
    col_bands: bool,
}

impl Uses {
    pub(crate) fn read(tblpr: Option<Node>) -> Uses {
        let look = w_in(tblpr, "tblLook");
        let bits = look.and_then(|n| w_attr(n, "val")).and_then(|v| u32::from_str_radix(v, 16).ok()).unwrap_or(0);
        // Word 2010 et suivants nomment chaque partie ; avant, un masque.
        let on = |name: &str, bit: u32| look.and_then(|n| w_attr(n, name)).map_or(bits & bit != 0, |v| matches!(v, "1" | "true" | "on"));
        Uses {
            first_row: on("firstRow", 0x20),
            last_row: on("lastRow", 0x40),
            first_col: on("firstColumn", 0x80),
            last_col: on("lastColumn", 0x100),
            row_bands: !on("noHBand", 0x200),
            col_bands: !on("noVBand", 0x400),
        }
    }
}

/// Place d'une cellule dans son tableau : rangées et colonnes de la grille
/// qu'elle couvre, taille du tableau.
pub(crate) struct Spot {
    pub rows: Range<usize>,
    pub cols: Range<usize>,
    pub height: usize,
    pub width: usize,
}

type Zone = [Range<usize>; 2];

/// Conditions d'un `w:tblStylePr`, de la plus faible à la plus forte.
const WHEN: [&str; 12] = ["band1Vert", "band2Vert", "band1Horz", "band2Horz", "firstCol", "lastCol", "firstRow", "lastRow", "neCell", "nwCell", "seCell", "swCell"];

/// La région que vise la condition `when`, si la cellule en est.
fn zone(when: &str, uses: Uses, bands: [usize; 2], at: &Spot) -> Option<Zone> {
    let (rows, cols) = (0..at.height, 0..at.width);
    let first_row = uses.first_row && at.rows.start == 0;
    let last_row = uses.last_row && at.rows.end == at.height && at.rows.start > 0;
    let first_col = uses.first_col && at.cols.start == 0;
    let last_col = uses.last_col && at.cols.end == at.width && at.cols.start > 0;
    // Les bandes se comptent après la première ligne, ou la première colonne.
    let band = |on: bool, skip: usize, size: usize, i: usize, odd: bool| {
        let k = i.checked_sub(skip)? / size;
        (on && k.is_multiple_of(2) == odd).then(|| skip + k * size..skip + (k + 1) * size)
    };
    let corner = |on: bool| on.then(|| [at.rows.clone(), at.cols.clone()]);
    match when {
        "band1Vert" | "band2Vert" => band(uses.col_bands, usize::from(uses.first_col), bands[1], at.cols.start, when == "band1Vert").map(|z| [rows, z.start..z.end.min(at.width)]),
        "band1Horz" | "band2Horz" => band(uses.row_bands, usize::from(uses.first_row), bands[0], at.rows.start, when == "band1Horz").map(|z| [z.start..z.end.min(at.height), cols]),
        "firstCol" => first_col.then(|| [rows, at.cols.clone()]),
        "lastCol" => last_col.then(|| [rows, at.cols.clone()]),
        "firstRow" => first_row.then(|| [at.rows.clone(), cols]),
        "lastRow" => last_row.then(|| [at.rows.clone(), cols]),
        "neCell" => corner(first_row && last_col),
        "nwCell" => corner(first_row && first_col),
        "seCell" => corner(last_row && last_col),
        "swCell" => corner(last_row && first_col),
        _ => None,
    }
}

/// Le côté `side` de la cellule, d'après les bordures de la région `zone` :
/// celle de la région au bord, une bordure intérieure entre deux cellules.
fn side_in(edges: &Edges, side: usize, zone: &Zone, at: &Spot) -> Option<Option<Edge>> {
    let inner = match side {
        TOP => at.rows.start > zone[0].start,
        BOTTOM => at.rows.end < zone[0].end,
        LEFT => at.cols.start > zone[1].start,
        _ => at.cols.end < zone[1].end,
    };
    edges[if !inner { side } else if side == TOP || side == BOTTOM { INSIDE_H } else { INSIDE_V }].clone()
}

/// Bordure du côté `side`, d'après celles du tableau entier.
pub(crate) fn outline(edges: &Edges, side: usize, at: &Spot) -> Option<Option<Edge>> {
    side_in(edges, side, &[0..at.height, 0..at.width], at)
}

/// Ce qu'un style, ou l'un de ses formats conditionnels, dit d'une région.
#[derive(Clone, Default)]
struct Layer {
    table: Edges,
    cell: Edges,
    fill: Option<Option<String>>,
    valign: Option<&'static str>,
    pad: Pad,
    /// Paragraphes et caractères : espacement, gras, couleur.
    text: Partial,
}

impl Layer {
    fn read(n: Node, theme: &Theme) -> Layer {
        let (tbl, tc) = (w_child(n, "tblPr"), w_child(n, "tcPr"));
        let mut around = pad(w_in(tbl, "tblCellMar"));
        around.iter_mut().zip(pad(w_in(tc, "tcMar"))).for_each(|(a, b)| *a = b.or(*a));
        Layer {
            table: edges(w_in(tbl, "tblBorders")),
            cell: edges(w_in(tc, "tcBorders")),
            fill: fill(w_in(tc, "shd")).or_else(|| fill(w_in(tbl, "shd"))),
            valign: valign(tc),
            pad: around,
            text: partial_of(w_child(n, "pPr"), w_child(n, "rPr"), theme),
        }
    }

    fn over(&mut self, o: &Layer) {
        let lay = |a: &mut Edges, b: &Edges| a.iter_mut().zip(b).filter(|(_, b)| b.is_some()).for_each(|(a, b)| a.clone_from(b));
        lay(&mut self.table, &o.table);
        lay(&mut self.cell, &o.cell);
        self.fill = o.fill.clone().or(self.fill.take());
        self.valign = o.valign.or(self.valign);
        self.pad.iter_mut().zip(o.pad).for_each(|(a, b)| *a = b.or(*a));
        self.text.over(&o.text);
    }
}

struct Def {
    based_on: Option<String>,
    style: TableStyle,
}

/// Un style de tableau et ses parents, mis à plat.
#[derive(Clone, Default)]
pub(crate) struct TableStyle {
    /// Nom tel que Word le montre.
    pub name: String,
    pub align: Option<&'static str>,
    pub indent: Option<f32>,
    /// Lignes et colonnes par bande.
    bands: [Option<usize>; 2],
    whole: Layer,
    when: HashMap<&'static str, Layer>,
}

/// Ce que le style donne à une cellule.
pub(crate) struct Styled {
    /// Bordures de cellule (haut, droite, bas, gauche) : elles passent devant
    /// celles du tableau.
    pub edges: [Option<Option<Edge>>; 4],
    pub fill: Option<Option<String>>,
    pub valign: Option<&'static str>,
}

impl TableStyle {
    fn over(&mut self, o: &TableStyle) {
        self.name.clone_from(&o.name);
        self.align = o.align.or(self.align);
        self.indent = o.indent.or(self.indent);
        self.bands.iter_mut().zip(o.bands).for_each(|(a, b)| *a = b.or(*a));
        self.whole.over(&o.whole);
        for (when, layer) in &o.when {
            self.when.entry(when).or_default().over(layer);
        }
    }

    /// Bordures du tableau entier.
    pub(crate) fn borders(&self) -> &Edges {
        &self.whole.table
    }

    pub(crate) fn pad(&self) -> Pad {
        self.whole.pad
    }

    /// Ses formats conditionnels tracent-ils des bordures ? Elles passent
    /// devant celles qu'on donne au tableau entier.
    pub(crate) fn rules_cells(&self) -> bool {
        let any = |e: &Edges| e.iter().any(Option::is_some);
        any(&self.whole.cell) || self.when.values().any(|l| any(&l.cell) || any(&l.table))
    }

    /// Règle-t-il aussi le texte de ses cellules ?
    pub(crate) fn writes(&self) -> bool {
        let none = Partial::default();
        self.whole.text != none || self.when.values().any(|l| l.text != none)
    }

    /// Ce que le style donne au texte d'une cellule.
    pub(crate) fn text(&self, uses: Uses, at: &Spot) -> Partial {
        let bands = self.bands.map(|b| b.filter(|n| *n > 0).unwrap_or(1));
        let mut out = self.whole.text.clone();
        for layer in WHEN.iter().filter(|w| zone(w, uses, bands, at).is_some()).filter_map(|w| self.when.get(w)) {
            out.over(&layer.text);
        }
        out
    }

    pub(crate) fn cell(&self, uses: Uses, at: &Spot) -> Styled {
        let bands = self.bands.map(|b| b.filter(|n| *n > 0).unwrap_or(1));
        let all = [0..at.height, 0..at.width];
        let mut out = Styled { edges: [TOP, RIGHT, BOTTOM, LEFT].map(|s| side_in(&self.whole.cell, s, &all, at)), fill: self.whole.fill.clone(), valign: self.whole.valign };
        for (layer, zone) in WHEN.iter().filter_map(|w| Some((self.when.get(w)?, zone(w, uses, bands, at)?))) {
            for (side, edge) in out.edges.iter_mut().enumerate() {
                *edge = side_in(&layer.cell, side, &zone, at).or_else(|| side_in(&layer.table, side, &zone, at)).or(edge.take());
            }
            out.fill = layer.fill.clone().or(out.fill);
            out.valign = layer.valign.or(out.valign);
        }
        out
    }
}

/// Les styles de tableau d'un document.
#[derive(Default)]
pub(crate) struct TableStyles {
    by_id: HashMap<String, Def>,
    /// Style d'un tableau qui n'en nomme pas (« Table Normal »).
    default: Option<String>,
    /// Dans l'ordre du fichier.
    order: Vec<String>,
}

impl TableStyles {
    pub(crate) fn read(styles_xml: Option<&str>, theme: &Theme) -> TableStyles {
        let mut out = TableStyles::default();
        let Some(doc) = styles_xml.and_then(|s| xml::parse(s).ok()) else { return out };
        for st in doc.root_element().children().filter(|n| is_w(*n, "style") && w_attr(*n, "type") == Some("table")) {
            let Some(id) = w_attr(st, "styleId") else { continue };
            if matches!(w_attr(st, "default"), Some("1" | "true")) {
                out.default = Some(id.to_string());
            }
            let tblpr = w_child(st, "tblPr");
            let band = |name| w_in(tblpr, name).and_then(|n| w_attr(n, "val")).and_then(|v| v.parse().ok());
            let when = st.children().filter(|n| is_w(*n, "tblStylePr")).filter_map(|n| Some((*WHEN.iter().find(|w| Some(**w) == w_attr(n, "type"))?, Layer::read(n, theme)))).collect();
            out.order.push(id.to_string());
            out.by_id.insert(
                id.to_string(),
                Def {
                    based_on: w_child(st, "basedOn").and_then(|n| w_attr(n, "val")).map(str::to_string),
                    style: TableStyle {
                        name: w_child(st, "name").and_then(|n| w_attr(n, "val")).unwrap_or(id).to_string(),
                        align: align(tblpr),
                        indent: w_in(tblpr, "tblInd").and_then(length),
                        bands: [band("tblStyleRowBandSize"), band("tblStyleColBandSize")],
                        whole: Layer::read(st, theme),
                        when,
                    },
                },
            );
        }
        out
    }

    /// Le style `id`, ou celui d'un tableau qui n'en nomme pas, avec ce qu'il
    /// tient de ses parents.
    pub(crate) fn get(&self, id: Option<&str>) -> TableStyle {
        let mut line: Vec<&Def> = Vec::new();
        let mut cur = id.filter(|id| self.by_id.contains_key(*id)).or(self.default.as_deref());
        while let Some(def) = cur.and_then(|id| self.by_id.get(id)) {
            // Un style qui se fonde sur lui-même ne tourne pas en rond.
            if line.len() > 20 {
                break;
            }
            line.push(def);
            cur = def.based_on.as_deref();
        }
        let mut out = TableStyle::default();
        line.iter().rev().for_each(|d| out.over(&d.style));
        out
    }

    /// Identifiant du style qui porte ce nom interne.
    pub(crate) fn named(&self, name: &str) -> Option<&str> {
        self.all().find(|(_, n)| n.eq_ignore_ascii_case(name)).map(|(id, _)| id)
    }

    /// Identifiant du style désigné par le sien ou par son nom.
    pub(crate) fn find(&self, style: &str) -> Option<&str> {
        self.all().find(|(id, _)| *id == style).map(|(id, _)| id).or_else(|| self.named(style))
    }

    /// Identifiant et nom des styles, dans l'ordre du fichier.
    pub(crate) fn all(&self) -> impl Iterator<Item = (&str, &str)> {
        self.order.iter().map(|id| (id.as_str(), self.by_id[id].style.name.as_str()))
    }

    /// Identifiant du style des tableaux qui n'en nomment pas.
    pub(crate) fn plain(&self) -> Option<&str> {
        self.default.as_deref()
    }
}
