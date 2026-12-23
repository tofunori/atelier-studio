//! Un tableau qu'on retouche. Lu du fichier, il devient une grille de colonnes
//! et des rangées de cellules, qu'on ajoute, retire, réunit ou coupe ; puis il
//! se réécrit d'un bloc. Le contenu des cellules et les propriétés qu'on n'a
//! pas touchées reviennent tels quels.
//!
//! Le sort des cellules fusionnées (une colonne ajoutée élargit celles qu'elle
//! traverse et garde sa largeur au tableau, une cellule se fractionne en
//! réutilisant les lignes de la grille) suit wordcraft (`crates/doc/src/table.rs`,
//! MIT, voir LICENCES-TIERCES.md), qui l'a relevé dans Word.

use crate::structure::{has_section, holds, is_range_mark};
use crate::table::At;
use crate::tables::{self, Frame, MAX_COLS, Merge, Slot};
use crate::walk::{ParaRef, mark_rpr};
use crate::xml::{is_w, open_tag, w_child};
use crate::{Result, err};
use roxmltree::Node;
use std::ops::Range;

const TBL_PR: &[&str] = &[
    "tblStyle", "tblpPr", "tblOverlap", "bidiVisual", "tblStyleRowBandSize", "tblStyleColBandSize", "tblW", "jc", "tblCellSpacing", "tblInd", "tblBorders", "shd", "tblLayout",
    "tblCellMar", "tblLook", "tblCaption", "tblDescription", "tblPrChange",
];
const TR_PR: &[&str] = &[
    "cnfStyle", "divId", "gridBefore", "gridAfter", "wBefore", "wAfter", "cantSplit", "trHeight", "tblHeader", "tblCellSpacing", "jc", "hidden", "ins", "del", "trPrChange",
];
const TC_PR: &[&str] = &[
    "cnfStyle", "tcW", "gridSpan", "hMerge", "vMerge", "tcBorders", "shd", "noWrap", "tcMar", "textDirection", "tcFitText", "vAlign", "hideMark", "headers", "cellIns", "cellDel",
    "cellMerge", "tcPrChange",
];
const BORDERS: &[&str] = &["top", "left", "bottom", "right", "insideH", "insideV", "tl2br", "tr2bl"];

/// Deux lignes de la grille à moins d'un point et demi l'une de l'autre n'en
/// font qu'une (en vingtièmes de point).
const NEAR: u32 = 30;

/// Des propriétés dans l'ordre du schéma : chaque enfant sous son nom, tel
/// qu'écrit dans le fichier.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Props(Vec<(String, String)>);

impl Props {
    fn read(src: &str, pr: Option<Node>, without: &[&str]) -> Props {
        let name = |n: Node| match n.tag_name().name() {
            _ if !is_w(n, n.tag_name().name()) => String::new(),
            "start" => "left".into(),
            "end" => "right".into(),
            v => v.to_string(),
        };
        let kids = pr.into_iter().flat_map(|p| p.children()).filter(|c| c.is_element());
        Props(kids.map(|c| (name(c), src[c.range()].to_string())).filter(|(n, _)| !without.contains(&n.as_str())).collect())
    }

    pub(crate) fn get(&self, name: &str) -> Option<&str> {
        self.0.iter().find(|(n, _)| n == name).map(|(_, raw)| raw.as_str())
    }

    pub(crate) fn has(&self, name: &str) -> bool {
        self.get(name).is_some()
    }

    pub(crate) fn drop(&mut self, names: &[&str]) {
        self.0.retain(|(n, _)| !names.contains(&n.as_str()));
    }

    fn put(&mut self, order: &[&str], name: &str, raw: String) {
        if let Some(old) = self.0.iter_mut().find(|(n, _)| n == name) {
            old.1 = raw;
            return;
        }
        let rank = |n: &str| order.iter().position(|o| *o == n);
        let at = self.0.iter().position(|(n, _)| rank(n) > rank(name)).unwrap_or(self.0.len());
        self.0.insert(at, (name.to_string(), raw));
    }

    fn write(&self, tag: &str) -> String {
        if self.0.is_empty() { String::new() } else { format!("<w:{tag}>{}</w:{tag}>", self.0.iter().map(|(_, raw)| raw.as_str()).collect::<String>()) }
    }
}

/// Un paragraphe, un tableau logé ou un contrôle de contenu d'une cellule, ou
/// une borne posée entre eux.
#[derive(Clone, Debug)]
pub(crate) struct Block {
    pub xml: String,
    /// Paragraphes de l'histoire qu'il porte.
    pub paras: usize,
    /// Paragraphe vide, sans borne ni saut de section : rien ne se perd avec lui.
    pub blank: bool,
    /// Une cellule ne peut pas finir par lui.
    open_end: bool,
    /// Paragraphe neuf, sans identité encore.
    fresh: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct Cell {
    /// Bornes entre la cellule d'avant et celle-ci.
    lead: String,
    open: String,
    close: String,
    pub props: Props,
    pub borders: Props,
    pub slot: Slot,
    pub body: Vec<Block>,
    /// Paragraphe vide à l'image du premier de la cellule.
    blank: String,
    /// Sa place dans le fichier lu ; vide pour une cellule neuve.
    pub from: Range<usize>,
}

impl Block {
    /// Ajoute `runs` à la fin du paragraphe.
    fn append(&mut self, runs: &str) {
        let text = match self.xml.strip_suffix("</w:p>") {
            Some(head) => format!("{head}{runs}</w:p>"),
            None => format!("{}>{runs}</w:p>", self.xml.trim_end_matches("/>").trim_end()),
        };
        (self.xml, self.blank) = (text, false);
    }
}

impl Cell {
    /// Une cellule vide à son image, seule.
    fn twin(&self) -> Cell {
        let mut props = self.props.clone();
        props.drop(&["cnfStyle", "headers", "cellIns", "cellDel", "cellMerge", "tcPrChange"]);
        let slot = Slot { merge: Merge::None, ..self.slot };
        Cell { lead: String::new(), open: "<w:tc>".into(), close: "</w:tc>".into(), props, borders: self.borders.clone(), slot, body: vec![self.empty()], blank: self.blank.clone(), from: 0..0 }
    }

    pub(crate) fn empty(&self) -> Block {
        Block { xml: self.blank.clone(), paras: 1, blank: true, open_end: false, fresh: true }
    }

    pub(crate) fn cols(&self) -> Range<usize> {
        self.slot.col..self.slot.col + self.slot.span
    }

    fn inside(&self, cols: &Range<usize>) -> bool {
        cols.start <= self.slot.col && self.cols().end <= cols.end
    }

    pub(crate) fn put(&mut self, name: &str, raw: String) {
        self.props.put(TC_PR, name, raw);
    }

    /// Pose le trait `raw` au bord `side`, ou n'en dit plus rien.
    pub(crate) fn edge(&mut self, side: &str, raw: Option<String>) {
        set_edge(&mut self.borders, side, raw);
    }

    fn write(&self, ids: &mut dyn Iterator<Item = String>) -> String {
        let mut pr = self.props.clone();
        if self.slot.span > 1 {
            pr.put(TC_PR, "gridSpan", format!("<w:gridSpan w:val=\"{}\"/>", self.slot.span));
        }
        match self.slot.merge {
            Merge::None => {}
            Merge::Restart => pr.put(TC_PR, "vMerge", "<w:vMerge w:val=\"restart\"/>".into()),
            Merge::Continue => pr.put(TC_PR, "vMerge", "<w:vMerge/>".into()),
        }
        if !self.borders.0.is_empty() {
            pr.put(TC_PR, "tcBorders", self.borders.write("tcBorders"));
        }
        let mut out = format!("{}{}{}", self.lead, self.open, pr.write("tcPr"));
        for b in &self.body {
            match if b.fresh { ids.next() } else { None } {
                Some(id) => out.push_str(&b.xml.replacen("<w:p", &format!("<w:p w14:paraId=\"{id}\""), 1)),
                None => out.push_str(&b.xml),
            }
        }
        out + &self.close
    }
}

fn set_edge(borders: &mut Props, side: &str, raw: Option<String>) {
    match raw {
        Some(raw) => borders.put(BORDERS, side, raw),
        None => borders.drop(&[side]),
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Row {
    lead: String,
    open: String,
    /// Exceptions aux propriétés du tableau (`w:tblPrEx`).
    but: String,
    pub props: Props,
    pub cells: Vec<Cell>,
    tail: String,
}

impl Row {
    /// Une rangée vide à son image : ni en-tête, ni suivi.
    fn twin(&self) -> Row {
        let mut props = self.props.clone();
        props.drop(&["cnfStyle", "tblHeader", "ins", "del", "trPrChange"]);
        Row { lead: String::new(), open: "<w:tr>".into(), but: self.but.clone(), props, cells: self.cells.iter().map(Cell::twin).collect(), tail: "</w:tr>".into() }
    }

    fn end(&self) -> usize {
        self.cells.last().map_or(0, |c| c.cols().end)
    }

    /// La cellule qui couvre la colonne `g`.
    pub(crate) fn over(&self, g: usize) -> Option<usize> {
        self.cells.iter().position(|c| c.cols().contains(&g))
    }

    pub(crate) fn struck(&self) -> bool {
        self.props.has("del")
    }

    /// Pose le suivi `raw` sur la rangée.
    pub(crate) fn mark(&mut self, kind: &str, raw: String) {
        self.props.put(TR_PR, kind, raw);
    }

    pub(crate) fn header(&self) -> bool {
        self.props.has("tblHeader")
    }

    pub(crate) fn set_header(&mut self, on: bool) {
        self.props.drop(&["tblHeader"]);
        if on {
            self.props.put(TR_PR, "tblHeader", "<w:tblHeader/>".into());
        }
    }

    /// Les exceptions de la rangée ont-elles leurs propres bordures ?
    pub(crate) fn own_borders(&self) -> bool {
        self.but.contains("<w:tblBorders")
    }

    /// Rend à la rangée les propriétés du tableau, sans exception.
    pub(crate) fn conform(&mut self) {
        self.but.clear();
    }

    fn same_columns(&self, other: &Row) -> bool {
        self.cells.len() == other.cells.len() && self.cells.iter().zip(&other.cells).all(|(a, b)| a.cols() == b.cols())
    }

    fn write(&self, grid: &[u32], ids: &mut dyn Iterator<Item = String>) -> String {
        let mut pr = self.props.clone();
        let holes = [("gridBefore", "wBefore", 0..self.cells.first().map_or(0, |c| c.slot.col)), ("gridAfter", "wAfter", self.end()..grid.len())];
        for (count, width, cols) in holes.into_iter().filter(|(_, _, c)| !c.is_empty()) {
            pr.put(TR_PR, count, format!("<w:{count} w:val=\"{}\"/>", cols.len()));
            pr.put(TR_PR, width, format!("<w:{width} w:w=\"{}\" w:type=\"dxa\"/>", grid[cols].iter().sum::<u32>()));
        }
        let cells: String = self.cells.iter().map(|c| c.write(ids)).collect();
        format!("{}{}{}{}{cells}{}", self.lead, self.open, self.but, pr.write("trPr"), self.tail)
    }
}

/// Un rectangle de cellules : ses rangées et ses colonnes de la grille.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Rect {
    pub rows: Range<usize>,
    pub cols: Range<usize>,
}

#[derive(Clone, Debug)]
pub(crate) struct Draft {
    open: String,
    head: String,
    pub props: Props,
    pub borders: Props,
    /// Largeur des colonnes, en vingtièmes de point.
    pub grid: Vec<u32>,
    pub rows: Vec<Row>,
    tail: String,
    /// Paragraphes de l'histoire avant lui.
    base: usize,
}

const WRAPPED: &str = "ce tableau a un contrôle de contenu autour de ses cellules : à changer dans Word";

/// La rangée ou la cellule que porte `n`, seule dans son contrôle de contenu.
fn borne<'a, 'i>(n: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    if is_w(n, name) {
        return Some(n);
    }
    let inner = if is_w(n, "sdt") { w_child(n, "sdtContent")? } else { Some(n).filter(|n| is_w(*n, "customXml"))? };
    let mut kids = inner.children().filter(|c| c.is_element() && !is_w(*c, "customXmlPr"));
    match (kids.next(), kids.next()) {
        (Some(k), None) => borne(k, name),
        _ => None,
    }
}

/// Un paragraphe vide à l'image du premier de la cellule : son style, sa mise
/// en page, et la mise en forme de sa marque, sinon celle de son texte.
fn blank_like(src: &str, tc: Node) -> String {
    let Some(p) = tc.descendants().find(|n| is_w(*n, "p")) else { return "<w:p/>".into() };
    let ppr = w_child(p, "pPr").into_iter().flat_map(|n| n.children()).filter(|c| c.is_element());
    let mut keep: String = ppr.filter(|c| !["rPr", "sectPr", "pPrChange"].iter().any(|k| is_w(*c, k))).map(|c| &src[c.range()]).collect();
    let mark = mark_rpr(src, p);
    if mark.is_empty() {
        let text = p.children().find(|r| is_w(*r, "r") && r.children().any(|t| is_w(t, "t")));
        let rpr = text.and_then(|r| w_child(r, "rPr")).into_iter().flat_map(|n| n.children());
        let props: String = rpr.filter(|c| c.is_element() && !is_w(*c, "rPrChange") && !is_w(*c, "rStyle") && !is_w(*c, "vertAlign")).map(|c| &src[c.range()]).collect();
        if !props.is_empty() {
            keep.push_str(&format!("<w:rPr>{props}</w:rPr>"));
        }
    }
    keep.push_str(&mark);
    if keep.is_empty() { "<w:p/>".into() } else { format!("<w:p><w:pPr>{keep}</w:pPr></w:p>") }
}

impl Draft {
    /// Lit le tableau `tbl`, un de ceux de l'histoire dont `paras` sont les
    /// paragraphes.
    pub(crate) fn read(src: &str, tbl: Node, paras: &[ParaRef], frame: &Frame) -> Result<Draft> {
        let rank = |at: usize| paras.partition_point(|p| p.node.range().start < at);
        let block = |n: Node| {
            let bare = is_w(n, "p") && !holds(n, None) && !has_section(n) && !n.descendants().any(|d| is_range_mark(d) && !is_w(d, "proofErr") || is_w(d, "commentReference"));
            Block { xml: src[n.range()].to_string(), paras: rank(n.range().end) - rank(n.range().start), blank: bare, open_end: is_w(n, "tbl"), fresh: false }
        };
        // Ce qui ouvre et ferme une rangée ou une cellule, contrôle de contenu compris.
        let shell = |outer: Node, n: Node| {
            let close = format!("</w:{}>{}", n.tag_name().name(), &src[n.range().end..outer.range().end]);
            (format!("{}{}", &src[outer.range().start..n.range().start], open_tag(src, n)), close)
        };
        let pr = w_child(tbl, "tblPr");
        let mut out = Draft {
            open: open_tag(src, tbl),
            head: String::new(),
            props: Props::read(src, pr, &["tblBorders"]),
            borders: Props::read(src, pr.and_then(|p| w_child(p, "tblBorders")), &[]),
            grid: tables::read(tbl, frame).grid.iter().map(|w| (w * 20.0).round().max(1.0) as u32).collect(),
            rows: Vec::new(),
            tail: String::new(),
            base: rank(tbl.range().start),
        };
        let mut lead = String::new();
        for child in tbl.children().filter(|n| n.is_element()) {
            if is_w(child, "tblPr") {
                out.head = std::mem::take(&mut lead);
            } else if is_range_mark(child) {
                lead.push_str(&src[child.range()]);
            } else if let Some(tr) = borne(child, "tr") {
                let (open, close) = shell(child, tr);
                let pr = w_child(tr, "trPr");
                let mut row = Row {
                    lead: std::mem::take(&mut lead),
                    open,
                    but: w_child(tr, "tblPrEx").map_or(String::new(), |n| src[n.range()].to_string()),
                    props: Props::read(src, pr, &["gridBefore", "gridAfter", "wBefore", "wAfter"]),
                    cells: Vec::new(),
                    tail: String::new(),
                };
                let mut col = tables::count(pr, "gridBefore").unwrap_or(0).min(MAX_COLS);
                for child in tr.children().filter(|n| n.is_element() && !is_w(*n, "trPr") && !is_w(*n, "tblPrEx")) {
                    if is_range_mark(child) {
                        lead.push_str(&src[child.range()]);
                        continue;
                    }
                    let Some(tc) = borne(child, "tc") else { return err(WRAPPED) };
                    let pr = w_child(tc, "tcPr");
                    let span = tables::count(pr, "gridSpan").unwrap_or(1).clamp(1, MAX_COLS);
                    let body: Vec<Block> = tc.children().filter(|n| n.is_element() && !is_w(*n, "tcPr")).map(block).collect();
                    // Ancienne fusion en largeur : la cellule continue celle de gauche.
                    let joined = pr.and_then(|p| w_child(p, "hMerge")).is_some_and(|n| crate::xml::w_attr(n, "val") != Some("restart"));
                    if let Some(left) = row.cells.last_mut().filter(|_| joined) {
                        left.slot.span += span;
                        left.from.end = child.range().end;
                        left.body = gather([std::mem::take(&mut left.body), body], left.empty());
                    } else {
                        let (open, close) = shell(child, tc);
                        row.cells.push(Cell {
                            lead: std::mem::take(&mut lead),
                            open,
                            close,
                            props: Props::read(src, pr, &["gridSpan", "hMerge", "vMerge", "tcBorders"]),
                            borders: Props::read(src, pr.and_then(|p| w_child(p, "tcBorders")), &[]),
                            slot: Slot { col, span, merge: Merge::of(pr) },
                            body,
                            blank: blank_like(src, tc),
                            from: child.range(),
                        });
                    }
                    col += span;
                }
                if row.cells.is_empty() {
                    return err("ce tableau a une ligne sans cellule : à réparer dans Word");
                }
                row.tail = std::mem::take(&mut lead) + &close;
                out.rows.push(row);
            } else if !is_w(child, "tblGrid") {
                return err(WRAPPED);
            }
        }
        out.tail = lead + "</w:tbl>";
        // Des colonnes que nulle cellule ne touche n'en sont pas.
        out.grid.truncate(out.rows.iter().map(Row::end).max().unwrap_or(0));
        Ok(out)
    }

    /// Un tableau neuf dont les cellules sont `blank`, un paragraphe vide.
    pub(crate) fn new(rows: usize, grid: Vec<u32>, blank: &str) -> Draft {
        let cell = |col: usize| Cell {
            lead: String::new(),
            open: "<w:tc>".into(),
            close: "</w:tc>".into(),
            props: Props::default(),
            borders: Props::default(),
            slot: Slot { col, span: 1, merge: Merge::None },
            body: vec![Block { xml: blank.to_string(), paras: 1, blank: true, open_end: false, fresh: true }],
            blank: blank.to_string(),
            from: 0..0,
        };
        let row = Row { lead: String::new(), open: "<w:tr>".into(), but: String::new(), props: Props::default(), cells: (0..grid.len()).map(cell).collect(), tail: "</w:tr>".into() };
        Draft { open: "<w:tbl>".into(), head: String::new(), props: Props::default(), borders: Props::default(), grid, rows: vec![row; rows], tail: "</w:tbl>".into(), base: 0 }
    }

    /// Le tableau réécrit ; `ids` : l'identité des paragraphes neufs.
    pub(crate) fn write(&self, ids: Vec<String>) -> String {
        let mut ids = ids.into_iter();
        let mut pr = self.props.clone();
        if !self.borders.0.is_empty() {
            pr.put(TBL_PR, "tblBorders", self.borders.write("tblBorders"));
        }
        let pr = if pr.0.is_empty() { "<w:tblPr/>".to_string() } else { pr.write("tblPr") };
        let grid: String = self.grid.iter().map(|w| format!("<w:gridCol w:w=\"{w}\"/>")).collect();
        let rows: String = self.rows.iter().map(|r| r.write(&self.grid, &mut ids)).collect();
        format!("{}{}{pr}<w:tblGrid>{grid}</w:tblGrid>{rows}{}", self.open, self.head, self.tail)
    }

    /// Combien de paragraphes neufs attendent une identité.
    pub(crate) fn fresh(&self) -> usize {
        self.rows.iter().flat_map(|r| &r.cells).flat_map(|c| &c.body).filter(|b| b.fresh).count()
    }

    pub(crate) fn put(&mut self, name: &str, raw: String) {
        self.props.put(TBL_PR, name, raw);
    }

    /// Pose le trait `raw` au bord `side` du tableau, ou n'en dit plus rien.
    pub(crate) fn edge(&mut self, side: &str, raw: Option<String>) {
        set_edge(&mut self.borders, side, raw);
    }

    /// Rang, dans l'histoire, du premier paragraphe de la cellule.
    pub(crate) fn rank(&self, [r, k]: At) -> usize {
        let before = self.rows[..r].iter().flat_map(|r| &r.cells).chain(&self.rows[r].cells[..k]);
        self.base + before.flat_map(|c| &c.body).map(|b| b.paras).sum::<usize>()
    }

    /// La cellule lue à la position `at` du fichier.
    pub(crate) fn find(&self, at: usize) -> Option<At> {
        self.rows.iter().enumerate().find_map(|(r, row)| Some([r, row.cells.iter().position(|c| c.from.contains(&at))?]))
    }

    /// Dans la rangée `r`, la cellule de la colonne `g`, sinon la première
    /// qu'une autre ne couvre pas.
    pub(crate) fn open_cell(&self, r: usize, g: usize) -> At {
        let open = |k: &usize| self.rows[r].cells[*k].slot.merge != Merge::Continue;
        let k = self.rows[r].over(g).filter(open).or_else(|| (0..self.rows[r].cells.len()).find(open));
        [r, k.unwrap_or(0)]
    }

    fn heights(&self) -> Vec<Vec<usize>> {
        tables::heights(&self.rows.iter().map(|r| r.cells.iter().map(|c| c.slot).collect()).collect::<Vec<_>>())
    }

    /// La cellule qu'on voit à la place de `at` : elle, ou celle du dessus qui
    /// la couvre ; et les rangées qu'elle prend.
    pub(crate) fn seen(&self, at: At) -> (At, Range<usize>) {
        let h = self.heights();
        let [mut r, mut k] = at;
        while h[r][k] == 0 {
            r -= 1;
            k = self.rows[r].over(self.rows[at[0]].cells[at[1]].slot.col).unwrap_or(0);
        }
        ([r, k], r..r + h[r][k])
    }

    /// Le plus petit rectangle de cellules entières qui contient `a` et `b`.
    pub(crate) fn rect(&self, a: At, b: At) -> Rect {
        let h = self.heights();
        let cols = |[r, k]: At| self.rows[r].cells[k].cols();
        let mut out = Rect { rows: a[0].min(b[0])..a[0].max(b[0]) + 1, cols: cols(a).start.min(cols(b).start)..cols(a).end.max(cols(b).end) };
        loop {
            let was = out.clone();
            for (r, row) in self.rows.iter().enumerate() {
                for (k, c) in row.cells.iter().enumerate().filter(|(k, _)| h[r][*k] > 0) {
                    let (rows, cols) = (r..r + h[r][k], c.cols());
                    if meet(&rows, &was.rows) && meet(&cols, &was.cols) {
                        out = Rect { rows: rows.start.min(out.rows.start)..rows.end.max(out.rows.end), cols: cols.start.min(out.cols.start)..cols.end.max(out.cols.end) };
                    }
                }
            }
            if out == was {
                return out;
            }
        }
    }

    /// Les cellules du rectangle, celles qu'une autre couvre comprises.
    pub(crate) fn within(&self, rect: &Rect) -> Vec<At> {
        let row = |r: usize| self.rows[r].cells.iter().enumerate().filter(|(_, c)| meet(&c.cols(), &rect.cols)).map(move |(k, _)| [r, k]);
        rect.rows.clone().flat_map(row).collect()
    }

    /// Celles qu'on y voit : une par cellule fusionnée.
    pub(crate) fn visible(&self, rect: &Rect) -> Vec<At> {
        let h = self.heights();
        self.within(rect).into_iter().filter(|[r, k]| h[*r][*k] > 0).collect()
    }

    /// Réunit les cellules du rectangle dans la première : leur contenu à la
    /// suite, sans les paragraphes vides.
    pub(crate) fn merge(&mut self, rect: &Rect) {
        let bodies: Vec<Vec<Block>> = self.within(rect).into_iter().map(|[r, k]| self.rows[r].cells[k].body.clone()).collect();
        let mut bodies = Some(bodies);
        let tall = rect.rows.len() > 1;
        for r in rect.rows.clone() {
            let row = &mut self.rows[r];
            let hit: Vec<usize> = (0..row.cells.len()).filter(|k| meet(&row.cells[*k].cols(), &rect.cols)).collect();
            let (Some(first), Some(last)) = (hit.first().copied(), hit.last().copied()) else { continue };
            let gone: Vec<Cell> = row.cells.drain(first + 1..=last).collect();
            let cell = &mut row.cells[first];
            let right = gone.last().and_then(|c| c.borders.get("right")).map(str::to_string);
            if !gone.is_empty() {
                cell.edge("right", right);
            }
            let marks: String = gone.into_iter().map(|c| c.lead).collect();
            cell.lead.push_str(&marks);
            cell.slot = Slot { col: rect.cols.start, span: rect.cols.len(), merge: if !tall { Merge::None } else if bodies.is_some() { Merge::Restart } else { Merge::Continue } };
            let bare = cell.body.first().filter(|b| b.blank).cloned().unwrap_or_else(|| cell.empty());
            cell.body = bodies.take().map_or_else(|| vec![bare.clone()], |b| gather(b, bare.clone()));
        }
        // Une rangée dont plus rien ne se voit n'a plus lieu d'être.
        let h = self.heights();
        for r in rect.rows.clone().rev() {
            if h[r].iter().all(|n| *n == 0) {
                self.drop_rows(r..r + 1);
            }
        }
        self.tidy();
    }

    /// Fractionne la cellule vue en `at`, de haut en bas en `rows` et de
    /// gauche à droite en `cols` ; `None` : selon la grille, ce qui défait une
    /// fusion. Son contenu reste dans la première.
    pub(crate) fn split(&mut self, at: At, parts: Option<[usize; 2]>) -> Result<()> {
        let ([r, k], reach) = self.seen(at);
        let slot = self.rows[r].cells[k].slot;
        let high = reach.len();
        let [rows, cols] = parts.unwrap_or([high, slot.span]);
        if high > 1 && high % rows != 0 {
            return err(format!("cette cellule couvre {high} lignes : elle se fractionne en {}", divisors(high)));
        }
        if self.grid.len() + cols > MAX_COLS + 1 {
            return err(format!("un tableau s'arrête à {MAX_COLS} colonnes"));
        }
        // Les traits verticaux des parts, sur la grille.
        let mut lines: Vec<usize> = (slot.col..=slot.col + slot.span).collect();
        if parts.is_some() {
            let start: u32 = self.grid[..slot.col].iter().sum();
            let wide: u32 = self.grid[slot.col..slot.col + slot.span].iter().sum();
            lines = vec![slot.col];
            for i in 1..cols {
                lines.push(self.line_at(start + (wide as usize * i / cols) as u32, *lines.last().unwrap()));
            }
            // Une ligne ajoutée à la grille a élargi la cellule.
            lines.push(self.rows[r].cells[k].cols().end);
        }
        let part = |row: usize, lines: &[usize], j: usize, first: usize, last: usize| Slot {
            col: lines[j],
            span: lines[j + 1] - lines[j],
            merge: if first == last { Merge::None } else if row == first { Merge::Restart } else { Merge::Continue },
        };
        if high == 1 && rows > 1 {
            self.stretch(r, rows, slot.col);
        }
        let (deep, tall) = (high.max(rows), high.max(rows) / rows);
        for row in r..r + deep {
            let Some(k) = self.rows[row].over(slot.col) else { continue };
            let old = self.rows[row].cells[k].clone();
            let first = r + (row - r) / tall * tall;
            let cells = (0..cols).map(|j| {
                let mut c = if j == 0 { old.clone() } else { old.twin() };
                c.slot = part(row, &lines, j, first, first + tall - 1);
                inner_edges(&mut c.borders, &old.borders, ["left", "right"], j == 0, j + 1 == cols);
                inner_edges(&mut c.borders, &old.borders, ["top", "bottom"], row == r, row + 1 == r + deep);
                c
            });
            let cells: Vec<Cell> = cells.collect();
            self.rows[row].cells.splice(k..k + 1, cells);
        }
        self.tidy();
        Ok(())
    }

    /// Le trait vertical de la grille à `x` vingtièmes de point du bord : celui
    /// qui s'y trouve déjà après `after`, sinon un nouveau.
    fn line_at(&mut self, x: u32, after: usize) -> usize {
        let mut left = 0;
        for g in 0..self.grid.len() {
            let right = left + self.grid[g];
            if g > after && left.abs_diff(x) <= NEAR {
                return g;
            }
            if x < right && (right - x > NEAR || g + 1 == self.grid.len()) {
                let w = (x - left).clamp(1, self.grid[g].max(2) - 1);
                self.grid.splice(g..g + 1, [w, (self.grid[g] - w).max(1)]);
                for c in self.rows.iter_mut().flat_map(|r| &mut r.cells) {
                    if c.slot.col > g { c.slot.col += 1 } else if c.cols().contains(&g) { c.slot.span += 1 }
                }
                return g + 1;
            }
            left = right;
        }
        self.grid.len()
    }

    /// Ajoute sous la rangée `r` de quoi en faire `n` : ses autres cellules
    /// s'étendent sur les nouvelles, celle de la colonne `col` s'y répète.
    fn stretch(&mut self, r: usize, n: usize, col: usize) {
        let mut fresh = self.rows[r].twin();
        let header = self.rows[r].props.get("tblHeader").map(str::to_string);
        for (raw, name) in [(header, "tblHeader"), (self.rows[r].props.get("ins").map(str::to_string), "ins")] {
            raw.into_iter().for_each(|raw| fresh.props.put(TR_PR, name, raw));
        }
        for (c, old) in fresh.cells.iter_mut().zip(&mut self.rows[r].cells).filter(|(c, _)| c.slot.col != col) {
            c.slot.merge = Merge::Continue;
            if old.slot.merge == Merge::None {
                old.slot.merge = Merge::Restart;
            }
        }
        for row in std::iter::once(&mut fresh).chain(self.rows.get_mut(r)) {
            if let Some(h) = row.props.get("trHeight").and_then(|raw| divide(raw, n)) {
                row.props.put(TR_PR, "trHeight", h);
            }
        }
        self.rows.splice(r + 1..r + 1, vec![fresh; n - 1]);
    }

    /// Ajoute `n` rangées vides devant la rangée `at`, à l'image de `like`,
    /// une de ses voisines, et de l'apparence de `look`.
    pub(crate) fn insert_rows(&mut self, at: usize, like: usize, look: usize, n: usize) {
        let h = self.heights();
        let mut fresh = self.rows[look].twin();
        fresh.cells = self.rows[like].cells.clone();
        for (k, c) in fresh.cells.iter_mut().enumerate() {
            let ([top, _], rows) = self.seen([like, k]);
            let model = self.rows[look].cells.iter().find(|m| m.cols() == c.cols()).unwrap_or(c);
            let mut twin = model.twin();
            twin.slot = Slot { merge: if top < at && at < rows.end { Merge::Continue } else { Merge::None }, ..c.slot };
            *c = twin;
        }
        // Au bout du tableau, le trait du bas suit la dernière rangée, et celui
        // du haut la première.
        let ends = [(at == self.rows.len(), "bottom", "top"), (at == 0, "top", "bottom")];
        for (_, outer, inner) in ends.into_iter().filter(|(end, ..)| *end) {
            let next = if at == 0 { like + 1 } else { like.wrapping_sub(1) };
            for k in 0..self.rows[like].cells.len() {
                let c = &self.rows[like].cells[k];
                let own = c.borders.get(inner).map(str::to_string);
                let beyond = self.rows.get(next).filter(|r| !r.header() && next != 0).and_then(|r| r.cells.iter().find(|m| m.cols() == c.cols())).and_then(|m| m.borders.get(outer).map(str::to_string));
                if h[like][k] <= 1 {
                    self.rows[like].cells[k].edge(outer, own.or(beyond));
                }
            }
            if at == 0 {
                fresh.cells.iter_mut().for_each(|c| c.edge(inner, c.borders.get(outer).filter(|_| c.borders.has("left") && c.borders.has("right")).map(str::to_string)));
            }
        }
        self.rows.splice(at..at, vec![fresh; n]);
        self.tidy();
    }

    /// Ajoute `n` colonnes au trait `g` de la grille, à l'image de celle qui
    /// y commence (`left`) ou y finit. Le tableau s'élargit jusqu'à `room`,
    /// puis ses colonnes se resserrent.
    pub(crate) fn insert_cols(&mut self, g: usize, left: bool, n: usize, room: u32) -> Result<()> {
        if self.grid.len() + n > MAX_COLS {
            return err(format!("un tableau s'arrête à {MAX_COLS} colonnes"));
        }
        let was: u32 = self.grid.iter().sum();
        let wide = self.grid[if left { g } else { g - 1 }];
        self.grid.splice(g..g, vec![wide; n]);
        let edge = g == 0 || g + n == self.grid.len();
        for row in &mut self.rows {
            let model = row.cells.iter().position(|c| if left { c.slot.col == g } else { c.cols().end == g });
            for c in &mut row.cells {
                if c.slot.col >= g { c.slot.col += n } else if c.cols().end > g { c.slot.span += n }
            }
            let Some(k) = model else { continue };
            let mut fresh = row.cells[k].twin();
            fresh.slot = Slot { col: g, span: 1, merge: Merge::None };
            if edge {
                // Le trait du bord suit la nouvelle colonne.
                let (outer, inner) = if left { ("left", "right") } else { ("right", "left") };
                let own = row.cells[k].borders.get(inner).map(str::to_string);
                row.cells[k].edge(outer, own);
            }
            let at = if left { k } else { k + 1 };
            let lead = if left { std::mem::take(&mut row.cells[k].lead) } else { String::new() };
            row.cells.splice(at..at, (0..n).map(|i| {
                let mut c = fresh.clone();
                c.slot.col += i;
                if i == 0 { c.lead = lead.clone() }
                c
            }));
        }
        let now: u32 = self.grid.iter().sum();
        self.scale(now.min(room).max(was));
        Ok(())
    }

    /// Les cellules que ces colonnes emportent ; les plus larges se resserrent.
    pub(crate) fn lost_with(&self, cols: &Range<usize>) -> Vec<At> {
        let all = self.within(&Rect { rows: 0..self.rows.len(), cols: cols.clone() });
        all.into_iter().filter(|[r, k]| self.rows[*r].cells[*k].inside(cols)).collect()
    }

    /// Sauve ce que la cellule `at`, qui part avec les colonnes `cols`, porte
    /// sans qu'on le lise : ses bornes à sa place, ses appels de commentaire
    /// dans une cellule qui reste.
    pub(crate) fn salvage(&mut self, at: At, cols: &Range<usize>, marks: &str, runs: &str) {
        self.rows[at[0]].cells[at[1]].lead.push_str(marks);
        if runs.is_empty() {
            return;
        }
        let stay = |[r, k]: &At| !self.rows[*r].cells[*k].inside(cols);
        let all: Vec<At> = self.rows.iter().enumerate().flat_map(|(r, row)| (0..row.cells.len()).map(move |k| [r, k])).filter(stay).collect();
        let heir = all.iter().find(|c| **c > at).or(all.last()).copied();
        if let Some(p) = heir.and_then(|[r, k]| self.rows[r].cells[k].body.iter_mut().rfind(|b| b.paras == 1 && !b.open_end)) {
            p.append(runs);
        }
    }

    /// Retire les colonnes `cols` de la grille ; les autres prennent leur
    /// place. Une cellule qui en couvre d'autres se resserre.
    pub(crate) fn drop_cols(&mut self, cols: Range<usize>) {
        let was: u32 = self.grid.iter().sum();
        self.grid.drain(cols.clone());
        for row in &mut self.rows {
            let mut lead = String::new();
            for c in &mut row.cells {
                let lost = c.cols().end.min(cols.end).saturating_sub(c.slot.col.max(cols.start));
                c.slot.col -= c.slot.col.min(cols.end).saturating_sub(cols.start);
                c.slot.span -= lost;
                if c.slot.span == 0 {
                    lead.push_str(&c.lead);
                } else if !lead.is_empty() {
                    c.lead.insert_str(0, &std::mem::take(&mut lead));
                }
            }
            row.cells.retain(|c| c.slot.span > 0);
            row.tail.insert_str(0, &lead);
        }
        for r in (0..self.rows.len()).rev().filter(|r| self.rows[*r].cells.is_empty()).collect::<Vec<_>>() {
            self.drop_rows(r..r + 1);
        }
        self.tidy();
        self.scale(was);
    }

    /// Retire des rangées. Une cellule fusionnée qui continue plus bas y garde
    /// son contenu.
    pub(crate) fn drop_rows(&mut self, rows: Range<usize>) {
        let h = self.heights();
        for r in rows.clone() {
            for k in 0..self.rows[r].cells.len() {
                if h[r][k] > 0 && r + h[r][k] > rows.end {
                    let col = self.rows[r].cells[k].slot.col;
                    let Some(heir) = self.rows[rows.end].over(col) else { continue };
                    let old = self.rows[r].cells[k].clone();
                    let heir = &mut self.rows[rows.end].cells[heir];
                    let last = heir.borders.get("bottom").map(str::to_string);
                    (heir.slot.merge, heir.body, heir.props, heir.borders) = (Merge::Restart, old.body, old.props, old.borders);
                    heir.edge("bottom", last);
                }
            }
        }
        // Les bornes des rangées parties restent à leur place.
        let marks: String = self.rows.drain(rows.clone()).flat_map(|r| [r.lead, r.cells.into_iter().map(|c| c.lead).collect::<String>()]).collect();
        match self.rows.get_mut(rows.start) {
            Some(next) => next.lead.insert_str(0, &marks),
            None => self.tail.insert_str(0, &marks),
        }
        self.tidy();
    }

    /// Donne au tableau la largeur `total`, ses colonnes à proportion, et à
    /// chaque cellule la largeur de ses colonnes.
    pub(crate) fn scale(&mut self, total: u32) {
        let was: u64 = self.grid.iter().map(|w| u64::from(*w)).sum();
        let (mut seen, mut line) = (0, 0);
        for w in &mut self.grid {
            seen += u64::from(*w);
            let next = ((seen * u64::from(total) + was / 2) / was.max(1)) as u32;
            *w = next.saturating_sub(line).max(1);
            line = next.max(line + 1);
        }
        self.sync();
    }

    /// Accorde les largeurs des cellules et du tableau à celles des colonnes.
    pub(crate) fn sync(&mut self) {
        for row in &mut self.rows {
            for c in &mut row.cells {
                let w: u32 = self.grid[c.cols()].iter().sum();
                c.put("tcW", format!("<w:tcW w:w=\"{w}\" w:type=\"dxa\"/>"));
            }
        }
        if self.props.get("tblW").is_some_and(|raw| raw.contains("\"dxa\"")) {
            self.put("tblW", format!("<w:tblW w:w=\"{}\" w:type=\"dxa\"/>", self.grid.iter().sum::<u32>()));
        }
    }

    /// Remet les fusions d'accord avec les rangées qui restent, et retire de
    /// la grille les traits que nulle cellule ne touche.
    fn tidy(&mut self) {
        let h = self.heights();
        for (row, h) in self.rows.iter_mut().zip(h) {
            for (c, h) in row.cells.iter_mut().zip(h) {
                c.slot.merge = match h {
                    0 => Merge::Continue,
                    1 => Merge::None,
                    _ => Merge::Restart,
                };
            }
        }
        let mut used = vec![false; self.grid.len() + 1];
        for c in self.rows.iter().flat_map(|r| &r.cells) {
            (used[c.cols().start], used[c.cols().end]) = (true, true);
        }
        if used[1..].iter().all(|u| *u) {
            return;
        }
        let (mut grid, mut wide, mut new) = (Vec::new(), 0, vec![0]);
        for (w, used) in self.grid.iter().zip(&used[1..]) {
            wide += w;
            if *used {
                grid.push(std::mem::take(&mut wide));
            }
            new.push(grid.len());
        }
        for c in self.rows.iter_mut().flat_map(|r| &mut r.cells) {
            (c.slot.col, c.slot.span) = (new[c.slot.col], new[c.cols().end] - new[c.slot.col]);
        }
        self.grid = grid;
    }

    /// Où finit l'en-tête parmi ces rangées : après celles qui se répètent sur
    /// chaque page, sinon après la première et ce que ses cellules couvrent.
    pub(crate) fn head(&self, rows: &Range<usize>) -> usize {
        let repeated = self.rows[rows.clone()].iter().take_while(|r| r.header()).count();
        let first = self.heights()[rows.start].iter().copied().max().unwrap_or(1).max(1);
        rows.start + if repeated > 0 { repeated } else { first.min(rows.len()) }
    }

    /// La rangée dont une rangée neuve ajoutée sous `r` prend l'apparence :
    /// sous l'en-tête, celle qui le suit.
    pub(crate) fn look_below(&self, r: usize) -> usize {
        let head = r == 0 || self.rows[r].header();
        let next = self.rows.get(r + 1).filter(|n| head && !n.header() && n.same_columns(&self.rows[r]));
        if next.is_some() { r + 1 } else { r }
    }
}

fn meet(a: &Range<usize>, b: &Range<usize>) -> bool {
    a.start < b.end && b.start < a.end
}

/// Les contenus à la suite, sans les paragraphes vides, sauf celui qui ferme
/// une cellule après un tableau ; `bare` s'il ne reste rien.
fn gather(bodies: impl IntoIterator<Item = Vec<Block>>, bare: Block) -> Vec<Block> {
    let mut out: Vec<Block> = Vec::new();
    for b in bodies.into_iter().flatten() {
        if !b.blank || out.last().is_some_and(|l| l.open_end) {
            out.push(b);
        }
    }
    if out.iter().all(|b| b.paras == 0) {
        out.push(bare);
    }
    out
}

/// Les bords d'une part de cellule : dehors, ceux de la cellule ; entre deux
/// parts, un trait seulement si elle en avait un de chaque côté.
fn inner_edges(part: &mut Props, whole: &Props, [before, after]: [&str; 2], first: bool, last: bool) {
    let between = whole.get(after).filter(|_| whole.has(before)).map(str::to_string);
    if !first {
        set_edge(part, before, between.clone());
    }
    if !last {
        set_edge(part, after, between);
    }
}

/// L'attribut `w:name` d'une propriété écrite.
pub(crate) fn attr<'a>(raw: &'a str, name: &str) -> Option<&'a str> {
    let at = raw.find(&format!(" w:{name}=\""))? + name.len() + 5;
    raw[at..].split('"').next()
}

/// `w:trHeight` divisée par `n`.
fn divide(raw: &str, n: usize) -> Option<String> {
    let h = attr(raw, "val")?;
    let part = (h.parse::<usize>().ok()? / n).max(1);
    Some(raw.replacen(&format!("w:val=\"{h}\""), &format!("w:val=\"{part}\""), 1))
}

/// « 1 ou 3 », « 1, 2 ou 4 ».
fn divisors(n: usize) -> String {
    let all: Vec<String> = (1..=n).filter(|d| n.is_multiple_of(*d)).map(|d| d.to_string()).collect();
    let (last, rest) = all.split_last().unwrap();
    if rest.is_empty() { last.clone() } else { format!("{} ou {last}", rest.join(", ")) }
}
