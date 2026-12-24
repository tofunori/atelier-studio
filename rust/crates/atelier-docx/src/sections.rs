//! Les sections du corps : la page de chacune (format, marges, en-têtes,
//! numéros), et ce qui les change. Une page se tourne en devenant une section :
//! un saut avant elle, un autre après, comme dans Word.
//!
//! Un saut de section est écrit dans le dernier paragraphe de la section qu'il
//! finit. Quand elle finit par un tableau ou une image, ce paragraphe est à nous :
//! vide, haut d'un point. Les sauts qu'on pose portent une marque (`w:rsidSect`) :
//! ils s'en vont d'eux-mêmes quand les pages de part et d'autre redeviennent
//! pareilles, ou quand ce qu'ils couchaient n'est plus là. Ceux d'un auteur restent.

use crate::edit::{fresh_para_id, fresh_para_ids, next_ids, rev_attrs};
use crate::erase::neighbour;
use crate::format::{Child, attr, attrs, merge, raw};
use crate::header_tabs;
use crate::layout::{Page, Styles, page_of};
use crate::margins::Margins;
use crate::story::{Scope, local_index, ranked};
use crate::structure::{has_section, holds, mark_struck, marker, open_at};
use crate::table_move::caption_of;
use crate::toc::Shift;
use crate::walk::{ParaRef, paragraphs_in};
use crate::xml::{self, R, W, inner_range, is_w, open_tag, w_attr, w_child};
use crate::{DOCUMENT, Docx, DocxError, Result, Signature, err};
use roxmltree::{Document, Node};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::ops::Range;

/// Une section du corps, comme le panneau la montre.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Section {
    /// Rang de son dernier paragraphe.
    pub last: usize,
    pub page: Page,
    /// Où elle commence, si ce n'est pas sur la feuille suivante : à la suite sur
    /// la même (`continuous`), sur une paire ou une impaire (`evenPage`, `oddPage`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<&'static str>,
    /// Numéro de sa première page, s'il ne suit pas celui d'avant.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first: Option<u32>,
    /// Comment ses numéros s'écrivent, si ce n'est pas 1, 2, 3 (`lowerRoman`…).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    /// L'en-tête et le pied de ses pages (`header1`), les siens ou ceux de la
    /// section d'avant.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footer: Option<String>,
}

/// Les `w:sectPr` qui règlent du texte, dans l'ordre. L'état d'avant un suivi
/// (`w:sectPrChange`) en porte aussi un, qui ne règle rien.
pub(crate) fn all<'a, 'i>(doc: &'a Document<'i>) -> Vec<Node<'a, 'i>> {
    doc.descendants().filter(|n| is_w(*n, "sectPr") && n.parent().is_some_and(|a| is_w(a, "pPr") || is_w(a, "body"))).collect()
}

/// La section où est `n` : la première dont le saut vient après son début.
pub(crate) fn around<'a, 'i>(doc: &'a Document<'i>, n: Node) -> Option<Node<'a, 'i>> {
    all(doc).into_iter().find(|s| s.range().start >= n.range().start)
}

/// La largeur du texte sur la page où est `n`, en points.
pub(crate) fn text_width(doc: &Document, n: Node, styles: &Styles) -> f32 {
    around(doc, n).map_or(468.0, |s| page_of(s, styles).text_width())
}

/// Les sections, chacune avec l'endroit de la source où elle finit. `parts` :
/// l'en-tête ou le pied que nomme chaque lien du document.
pub(crate) fn read(doc: &Document, styles: &Styles, parts: &HashMap<String, String>) -> Vec<(usize, Section)> {
    let sects = all(doc);
    // Presque tous les documents n'en ont qu'une : rien à y compter.
    let paras = if sects.len() > 1 { paragraphs_in(doc, &Scope::Body) } else { Vec::new() };
    let mut shown: [Option<String>; 2] = [None, None];
    let mut out = Vec::new();
    for s in sects {
        for r in s.children().filter(|r| w_attr(*r, "type").is_none_or(|t| t == "default")) {
            let Some(k) = ["headerReference", "footerReference"].iter().position(|n| is_w(r, n)) else { continue };
            shown[k] = r.attribute((R, "id")).and_then(|id| parts.get(id)).and_then(|t| t.strip_suffix(".xml")).map(str::to_string);
        }
        let numbers = w_child(s, "pgNumType");
        let [header, footer] = shown.clone();
        out.push((
            s.range().end,
            Section {
                last: paras.partition_point(|p| p.node.range().start < s.range().start).saturating_sub(1),
                page: page_of(s, styles),
                start: w_child(s, "type").and_then(|n| w_attr(n, "val")).and_then(|v| ["continuous", "evenPage", "oddPage"].into_iter().find(|k| *k == v)),
                first: numbers.and_then(|n| w_attr(n, "start")).and_then(|v| v.parse().ok()),
                format: numbers.and_then(|n| w_attr(n, "fmt")).filter(|f| *f != "decimal").map(str::to_string),
                header,
                footer,
            },
        ));
    }
    out
}

/// Ce que le panneau a besoin d'en savoir : rien, quand le document n'a qu'une
/// section et que ses pages comptent 1, 2, 3. `paragraphs` : combien il en a.
pub(crate) fn told(sects: Vec<(usize, Section)>, paragraphs: usize) -> Vec<Section> {
    let mut out: Vec<Section> = sects.into_iter().map(|s| s.1).collect();
    if let [only] = &out[..] && only.first.is_none() && only.format.is_none() {
        return Vec::new();
    }
    if let Some(s) = out.last_mut() {
        s.last = paragraphs.saturating_sub(1);
    }
    out
}

// ------------------------------------------------------------- une section

/// Ordre des enfants de `w:sectPr` (CT_SectPr).
const ORDER: &[&str] = &[
    "headerReference", "footerReference", "footnotePr", "endnotePr", "type", "pgSz", "pgMar", "paperSrc", "pgBorders", "lnNumType", "pgNumType", "cols", "formProt", "vAlign", "noEndnote", "titlePg",
    "textDirection", "bidi", "rtlGutter", "docGrid", "printerSettings", "sectPrChange",
];
/// La marque d'un saut qu'on a posé : un numéro de séance, que Word garde sans
/// rien en faire.
const OURS: &str = "00A7E11E";
/// Ce que Word laisse au moins au texte, en points.
const ROOM: f32 = 36.0;

fn twip(points: f32) -> String {
    ((points * 20.0).round() as i32).to_string()
}

/// Une section telle qu'écrite.
#[derive(Clone)]
pub(crate) struct Sect {
    open: Vec<(String, String)>,
    kids: Vec<Child>,
}

impl Sect {
    pub(crate) fn read(src: &str, n: Node) -> Self {
        Sect {
            open: attrs(xml::start_tag(src, n)).into_iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            kids: n.children().filter(|c| c.is_element()).map(|c| (c.tag_name().name().to_string(), src[c.range()].to_string(), c.tag_name().namespace() == Some(W))).collect(),
        }
    }

    pub(crate) fn write(&self) -> String {
        let open: String = self.open.iter().map(|(k, v)| format!(" {k}=\"{v}\"")).collect();
        format!("<w:sectPr{open}>{}</w:sectPr>", self.kids.iter().map(|k| k.1.as_str()).collect::<String>())
    }

    /// Change les attributs `gone` de l'enfant `name` pour `put`, à sa place.
    fn put(&mut self, name: &str, gone: &[&str], put: &[(&str, String)]) {
        let old = self.kids.iter().position(|k| k.2 && k.0 == name);
        let mut one: Vec<Child> = old.map(|k| self.kids.remove(k)).into_iter().collect();
        merge(&mut one, name, gone, put);
        let rank = |n: &str| ORDER.iter().position(|o| *o == n).unwrap_or(ORDER.len());
        let at = old.unwrap_or_else(|| self.kids.iter().position(|k| rank(&k.0) > rank(name)).unwrap_or(self.kids.len()));
        self.kids.splice(at..at, one);
    }

    fn drop(&mut self, names: &[&str]) {
        self.kids.retain(|k| !(k.2 && names.contains(&k.0.as_str())));
    }

    /// Une mesure de l'enfant `name`, en points.
    fn get(&self, name: &str, a: &str) -> Option<f32> {
        attr(raw(&self.kids, name)?, &format!("w:{a}"))?.trim().parse::<f32>().ok().map(|v| v / 20.0)
    }

    /// Largeur et hauteur de la page, en points.
    pub(crate) fn size(&self) -> (f32, f32) {
        (self.get("pgSz", "w").unwrap_or(612.0), self.get("pgSz", "h").unwrap_or(792.0))
    }

    /// Marges telles qu'écrites, celles de Word quand rien n'est dit : en haut, à
    /// droite, en bas, à gauche ; puis la reliure.
    pub(crate) fn margins(&self) -> ([f32; 4], f32) {
        (["top", "right", "bottom", "left"].map(|a| self.get("pgMar", a).unwrap_or(72.0)), self.get("pgMar", "gutter").unwrap_or(0.0))
    }

    /// Où commencent l'en-tête et le pied, depuis leur bord de la page.
    fn edges(&self) -> [f32; 2] {
        ["header", "footer"].map(|a| self.get("pgMar", a).unwrap_or(36.0))
    }

    /// Écrit ces marges. Négative en haut ou en bas : fixe, l'en-tête ne la
    /// pousse pas ; elle le reste.
    fn lay_margins(&mut self, new: [f32; 4]) {
        let ((old, gutter), [header, footer]) = (self.margins(), self.edges());
        let side = |k: usize| twip(if old[k] < 0.0 { -new[k] } else { new[k] });
        let all = [("top", side(0)), ("right", side(1)), ("bottom", side(2)), ("left", side(3)), ("header", twip(header)), ("footer", twip(footer)), ("gutter", twip(gutter))];
        self.put("pgMar", &all.each_ref().map(|a| a.0), &all);
    }

    /// Pose ces marges ; celle qui manque ne change pas. Faux si elles y étaient.
    pub(crate) fn set_margins(&mut self, m: &Margins) -> Result<bool> {
        let ((width, height), (old, gutter)) = (self.size(), self.margins());
        let wanted = [m.top, m.right, m.bottom, m.left.map(|v| v - gutter)];
        let new: [f32; 4] = std::array::from_fn(|k| wanted[k].map_or(old[k].abs(), |v| v.max(0.0)));
        if width - gutter - new[1] - new[3] < ROOM || height - new[0] - new[2] < ROOM {
            return err("ces marges ne laissent pas de place au texte");
        }
        if (0..4).all(|k| new[k] == old[k].abs()) {
            return Ok(false);
        }
        self.lay_margins(new);
        Ok(true)
    }

    /// Couche la page ou la remet debout ; ses marges tournent avec elle. Faux si
    /// elle l'est déjà.
    fn turn(&mut self, landscape: bool) -> bool {
        let (w, h) = self.size();
        if w == h || (w > h) == landscape {
            return false;
        }
        let size = [("w", twip(h)), ("h", twip(w)), ("orient", "landscape".to_string())];
        self.put("pgSz", &["w", "h", "orient"], if landscape { &size } else { &size[..2] });
        let [t, r, b, l] = self.margins().0.map(f32::abs);
        self.lay_margins(if landscape { [l, t, r, b] } else { [r, b, l, t] });
        true
    }

    /// Pose, règle ou retire les numéros de ligne ; faux si rien ne change. Le
    /// premier numéro et l'écart au texte, que le menu ne dit pas, restent.
    fn number_lines(&mut self, ask: &Lines) -> bool {
        let read = |a: &str| raw(&self.kids, "lnNumType").and_then(|n| attr(n, a)).map(str::to_string);
        // Sans intervalle, Word n'en montre aucun : le reste ne compte pas.
        let every = read("w:countBy").and_then(|v| v.trim().parse::<u32>().ok()).filter(|n| *n > 0);
        let restart = every.map(|_| read("w:restart").unwrap_or_else(|| "newPage".into()));
        if ask.every == Some(0) {
            self.drop(&["lnNumType"]);
            return every.is_some();
        }
        let wanted = ask.every.or(every).unwrap_or(1).min(100);
        let begins = ask.per_page.map(|p| if p { "newPage" } else { "continuous" }.to_string()).or(restart.clone()).unwrap_or_else(|| "continuous".into());
        if every == Some(wanted) && restart.as_ref() == Some(&begins) {
            return false;
        }
        if every.is_none() {
            self.drop(&["lnNumType"]);
        }
        self.put("lnNumType", &["countBy", "restart"], &[("countBy", wanted.to_string()), ("restart", begins)]);
        true
    }

    /// Fait ce que demande `ask` ; faux si c'était déjà le cas.
    fn change(&mut self, ask: &Setup) -> Result<bool> {
        let turned = ask.landscape.is_some_and(|on| self.turn(on));
        let numbered = ask.lines.as_ref().is_some_and(|l| self.number_lines(l));
        Ok(ask.margins.as_ref().map_or(Ok(false), |m| self.set_margins(m))? || turned || numbered)
    }

    /// La même, pour un texte qui ne la commence plus : elle ouvre une feuille, n'a
    /// pas de première page à part et ne repart pas d'un numéro.
    fn later(mut self) -> Self {
        self.drop(&["type", "titlePg", "sectPrChange"]);
        self.put("pgNumType", &["start"], &[]);
        self
    }

    fn is_ours(&self) -> bool {
        self.open.iter().any(|(k, v)| k == "w:rsidSect" && v == OURS)
    }

    fn mark(mut self, on: bool) -> Self {
        if on != self.is_ours() {
            self.open.retain(|(k, _)| k != "w:rsidSect");
            if on {
                self.open.push(("w:rsidSect".into(), OURS.into()));
            }
        }
        self
    }

    /// `next`, qui la suit, a-t-elle les mêmes pages, à leur début près ?
    fn matches(&self, next: &Sect) -> bool {
        let is_ref = |k: &Child| k.2 && k.0.ends_with("Reference");
        // Sans renvoi à un en-tête, une section montre ceux de celle d'avant.
        let own = next.kids.iter().any(is_ref);
        let face = |s: &Sect| {
            let sizes = (s.size(), s.margins(), s.edges());
            let mut s = s.clone().later();
            s.drop(&["pgMar"]);
            s.put("pgSz", &["w", "h", "orient"], &[]);
            let mut kids: Vec<String> = s.kids.into_iter().filter(|k| own || !is_ref(k)).map(|k| k.1).collect();
            kids.sort_unstable();
            (sizes, kids)
        };
        face(self) == face(next)
    }
}

// ------------------------------------------------------------- mise en page

/// Ce qu'on demande aux pages ; ce qui manque ne change pas.
#[derive(Clone, Debug, Default)]
pub struct Setup {
    pub landscape: Option<bool>,
    pub margins: Option<Margins>,
    pub lines: Option<Lines>,
}

/// Les numéros de ligne qu'on demande. Seuls, ils commencent « en continu » et à
/// toutes les lignes, comme dans Word.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
pub struct Lines {
    /// Un numéro toutes les `every` lignes ; 0 : aucun.
    #[serde(default)]
    pub every: Option<u32>,
    /// Repartent-ils à chaque page ?
    #[serde(default)]
    pub per_page: Option<bool>,
}

/// Ce qu'elle a changé : combien de sections, et les paragraphes que ses sauts ont
/// ajoutés ou retirés.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Done {
    pub changed: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub moved: Vec<Shift>,
}

/// Règle les pages du texte qui va du paragraphe `from` au paragraphe `to`, sans
/// toucher à celles d'à côté : tout le corps sans `from`, jusqu'à la fin sans
/// `to`. Un tableau ne se coupe pas, et une légende reste avec son tableau ou son
/// image.
pub fn setup(docx: &mut Docx, from: Option<&str>, to: Option<&str>, ask: &Setup) -> Result<Done> {
    let sheet = docx.sheet()?;
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let body = w_child(doc.root_element(), "body").ok_or_else(|| DocxError("document sans corps".into()))?;
    let sects = all(&doc);
    if sects.last().is_none_or(|n| n.parent() != Some(body)) {
        return err("document sans section");
    }
    let paras = paragraphs_in(&doc, &Scope::Body);
    if paras.is_empty() {
        return err("document vide");
    }
    let rank = |p: Option<&str>, else_: usize| p.map_or(Ok(else_), |p| in_body(&paras, p));
    let (a, z) = (rank(from, 0)?, rank(to, paras.len() - 1)?);
    let (mut a, mut z) = (a.min(z), a.max(z));
    // Un saut dans la légende l'empêcherait de suivre son image ailleurs.
    let mut held = HashSet::new();
    if from.is_some() || to.is_some() {
        for (first, last) in figures(docx)? {
            held.extend([first, last].map(|k| paras[k].node.id()));
            a = if first < a && a <= last { first } else { a };
            z = if first <= z && z < last { last } else { z };
        }
    }
    let block = |k: usize| paras[k].node.ancestors().find(|n| n.parent() == Some(body)).ok_or_else(|| DocxError("document illisible".into()));
    let (mut a, mut z) = (block(a)?, block(z)?);
    let table = |n: &Node| is_w(*n, "tbl");
    if table(&a) {
        a = caption(a, "above", &sheet.captions).unwrap_or(a);
    } else {
        a = beside(a, false).filter(|t| table(t) && caption(*t, "below", &sheet.captions) == Some(a)).unwrap_or(a);
    }
    if !table(&z) {
        z = beside(z, true).filter(|t| table(t) && caption(*t, "above", &sheet.captions) == Some(z)).unwrap_or(z);
    }
    if table(&z) {
        z = caption(z, "below", &sheet.captions).unwrap_or(z);
    }
    // Un document et une section finissent par un paragraphe : vide, il ne demande
    // pas sa page.
    let spare = |n: &Node| is_w(*n, "p") && !holds(*n, None) && !mark_struck(*n);
    if !has_section(z) {
        z = beside(z, true).filter(|n| spare(n) && has_section(*n)).unwrap_or(z);
    }

    let of = |n: Node| sects.iter().position(|s| s.range().start >= n.range().start).unwrap_or(sects.len() - 1);
    let (b, e) = (of(a), of(z));
    let now: Vec<Sect> = sects.iter().map(|s| Sect::read(&src, *s)).collect();
    let mut new = now.clone();
    let mut changed = 0;
    for s in &mut new[b..=e] {
        changed += usize::from(s.change(ask)?);
    }
    if changed == 0 {
        return Ok(Done::default());
    }
    let widths: Vec<f32> = sects.iter().map(|s| page_of(*s, &sheet.styles).text_width()).collect();

    let closed = |n: &Node| sects.iter().any(|s| n.range().start <= s.range().start && s.range().end <= n.range().end);
    let last = |n: &Node| beside(*n, true).is_none_or(|x| is_w(x, "sectPr"));
    let before = beside(a, false).filter(|n| !closed(n));
    let rest = beside(z, true).filter(|n| !closed(&z) && !is_w(*n, "sectPr"));
    let after = rest.filter(|n| !(table(&z) && spare(n) && last(n)));

    let mut edits: Vec<(Range<usize>, String)> = Vec::new();
    let known = if src.contains(" w14:paraId=\"") { 2 } else { 0 };
    let mut ids = fresh_para_ids(docx, &format!("section{}", src.len()), known)?.into_iter();
    let mut moved: Vec<Shift> = Vec::new();
    let mut close = |on: Node, sect: String| {
        // Barrée, la marque du paragraphe partirait avec le saut.
        if is_w(on, "p") && !mark_struck(on) && !held.contains(&on.id()) {
            return closing(&src, on, &sect);
        }
        let end = on.range().end;
        moved.push(Shift { from: paras.partition_point(|p| p.node.range().start < end) + moved.len(), by: 1 });
        (end..end, carrier(&sect, ids.next()))
    };
    if let Some(n) = before {
        edits.push(close(n, now[b].clone().mark(true).write()));
        new[b] = new[b].clone().later();
    }
    if let Some(n) = after {
        let on = if table(&z) && spare(&n) && !has_section(n) { n } else { z };
        edits.push(close(on, new[e].clone().mark(true).write()));
        new[e] = now[e].clone().later();
    }
    for k in b..=e {
        edits.push((sects[k].range(), new[k].write()));
    }
    drop(doc);
    docx.set_part(DOCUMENT, xml::splice(&src, edits)?);
    rejoin(docx, &mut moved)?;
    if ask.landscape == Some(true) {
        header_tabs::hold(docx, &widths)?;
    }
    Ok(Done { changed, moved })
}

fn beside<'a, 'i>(n: Node<'a, 'i>, after: bool) -> Option<Node<'a, 'i>> {
    neighbour(n, after, &|_| false)
}

/// La légende du tableau `t`, si elle est de ce côté.
fn caption<'a, 'i>(t: Node<'a, 'i>, side: &str, styles: &HashSet<String>) -> Option<Node<'a, 'i>> {
    caption_of(t, styles).filter(|c| c.0 == side).map(|c| c.1)
}

/// Les images seules sur leur ligne, avec leur légende : le rang du premier
/// paragraphe, et celui du dernier.
fn figures(docx: &mut Docx) -> Result<Vec<(usize, usize)>> {
    let place = |id: &str| id.strip_prefix('p')?.parse::<usize>().ok();
    let pair = |(i, p): (usize, &crate::model::Para)| {
        let j = p.figure.as_ref()?.caption.as_deref().and_then(place).unwrap_or(i);
        Some((i.min(j), i.max(j)))
    };
    Ok(docx.model()?.paragraphs.iter().enumerate().filter_map(pair).collect())
}

/// Le rang du paragraphe du corps que nomme `paragraph`.
fn in_body(paras: &[ParaRef], paragraph: &str) -> Result<usize> {
    if crate::story::parse_ref(paragraph)?.part != DOCUMENT {
        return err("la mise en page se règle depuis le texte, pas depuis une note ou un en-tête");
    }
    local_index(paras, paragraph).ok_or_else(|| DocxError(format!("paragraphe {paragraph} introuvable")))
}

/// Le rang, dans `sects`, de la section du paragraphe `paragraph`.
pub(crate) fn rank_of(doc: &Document, sects: &[Node], paragraph: &str) -> Result<usize> {
    let paras = paragraphs_in(doc, &Scope::Body);
    let at = paras[in_body(&paras, paragraph)?].node.range().start;
    Ok(sects.iter().position(|s| s.range().start >= at).unwrap_or(sects.len().saturating_sub(1)))
}

/// La retouche qui finit une section avec le paragraphe `p`.
fn closing(src: &str, p: Node, sect: &str) -> (Range<usize>, String) {
    let Some(ppr) = w_child(p, "pPr") else {
        let own = format!("<w:pPr>{sect}</w:pPr>");
        return match p.first_child() {
            Some(c) => (c.range().start..c.range().start, own),
            None => (p.range(), format!("{}{own}</w:p>", open_tag(src, p))),
        };
    };
    match inner_range(ppr) {
        Some(r) => {
            let at = w_child(ppr, "pPrChange").map_or(r.end, |n| n.range().start);
            (at..at, sect.to_string())
        }
        None => (ppr.range(), format!("<w:pPr>{sect}</w:pPr>")),
    }
}

/// Les propriétés du paragraphe qu'on ajoute pour finir une section : il ne se
/// voit pas et ne compte pas dans les numéros de ligne.
const THIN: &str = r#"<w:suppressLineNumbers/><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr>"#;

fn carrier(sect: &str, id: Option<String>) -> String {
    let id = id.map(|id| format!(" w14:paraId=\"{id}\"")).unwrap_or_default();
    format!("<w:p{id}><w:pPr>{THIN}{sect}</w:pPr></w:p>")
}

/// Ce paragraphe, dès qu'on y écrit ou qu'Entrée en fait deux, redevient un
/// paragraphe comme les autres : personne n'écrit en lettres d'un point.
pub(crate) fn wake(docx: &mut Docx) -> Result<()> {
    const LINE: &str = r#"<w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>"#;
    let src = docx.document_xml().to_string();
    // Presque toujours, il n'y en a pas, ou il est vide et finit sa section : rien n'est lu.
    let used = |(at, _): (usize, &str)| {
        let rest = &src[at..src[at..].find("</w:p>").map_or(src.len(), |n| at + n)];
        !rest.contains("<w:sectPr") || rest.contains("<w:r>") || rest.contains("<w:r ")
    };
    if !src.match_indices(LINE).any(used) {
        return Ok(());
    }
    let doc = xml::parse(&src)?;
    let mut edits = Vec::new();
    for p in paragraphs_in(&doc, &Scope::Body).iter().map(|p| p.node).filter(|p| !has_section(*p) || holds(*p, None)) {
        let Some(ppr) = w_child(p, "pPr") else { continue };
        let (Some(quiet), Some(line)) = (w_child(ppr, "suppressLineNumbers"), w_child(ppr, "spacing").filter(|n| src[n.range()] == *LINE)) else { continue };
        let tiny = p.descendants().filter(|n| (is_w(*n, "sz") || is_w(*n, "szCs")) && w_attr(*n, "val") == Some("2"));
        edits.extend([quiet, line].into_iter().chain(tiny).map(|n| (n.range(), String::new())));
    }
    drop(doc);
    if !edits.is_empty() {
        docx.set_part(DOCUMENT, xml::splice(&src, edits)?);
    }
    Ok(())
}

/// Retire les sauts qu'on avait posés entre deux pages redevenues pareilles.
fn rejoin(docx: &mut Docx, moved: &mut Vec<Shift>) -> Result<()> {
    loop {
        let src = docx.document_xml().to_string();
        if !src.contains(OURS) {
            return Ok(());
        }
        let doc = xml::parse(&src)?;
        let sects = all(&doc);
        let read: Vec<Sect> = sects.iter().map(|s| Sect::read(&src, *s)).collect();
        let Some(k) = (1..read.len()).find(|k| read[k - 1].is_ours() && read[k - 1].matches(&read[*k])) else { return Ok(()) };
        // Le texte réuni commence comme la première, et finit où finissait la seconde.
        let whole = read[k - 1].clone().mark(read[k].is_ours()).write();
        let (gone, shift) = opening(&src, &doc, sects[k - 1]);
        moved.extend(shift);
        let edits = vec![(sects[k].range(), whole), (gone, String::new())];
        drop(doc);
        docx.set_part(DOCUMENT, xml::splice(&src, edits)?);
    }
}

/// Ce qui part avec le saut `sect` : le paragraphe qu'on lui avait fait, ou lui seul.
fn opening(src: &str, doc: &Document, sect: Node) -> (Range<usize>, Option<Shift>) {
    let (Some(ppr), Some(p)) = (sect.parent(), sect.ancestors().nth(2)) else { return (sect.range(), None) };
    let ours = inner_range(ppr).is_some_and(|r| src[r.start..sect.range().start] == *THIN) && !holds(p, None);
    // Entre deux tableaux, il les tient séparés.
    let needed = [false, true].iter().all(|side| beside(p, *side).is_some_and(|n| is_w(n, "tbl")));
    if ours && !needed {
        let k = paragraphs_in(doc, &Scope::Body).partition_point(|x| x.node.range().start < p.range().start);
        return (p.range(), Some(Shift { from: k + 1, by: -1 }));
    }
    (if inner_range(ppr) == Some(sect.range()) { ppr.range() } else { sect.range() }, None)
}

/// Les sections qu'on a faites et qui n'ont plus rien à montrer. Sans l'une des
/// nôtres, rien n'est lu.
pub(crate) fn hollow(docx: &Docx) -> usize {
    let src = docx.document_xml();
    if !src.contains(OURS) {
        return 0;
    }
    xml::parse(src).map_or(0, |doc| empties(src, &doc).len())
}

fn empties(src: &str, doc: &Document) -> Vec<usize> {
    let (sects, paras) = (all(doc), paragraphs_in(doc, &Scope::Body));
    let bare = |k: usize| {
        let held = sects[k - 1].range().end..sects[k].range().start;
        Sect::read(src, sects[k]).is_ours() && paras.iter().filter(|p| held.contains(&p.node.range().start)).all(|p| p.cell.is_none() && !holds(p.node, None))
    };
    (1..sects.len().saturating_sub(1)).filter(|k| bare(*k)).collect()
}

/// Retire ces sections : le texte d'avant et celui d'après se retrouvent sur les
/// mêmes pages. Rend les paragraphes partis.
pub(crate) fn tidy(docx: &mut Docx) -> Result<Vec<Shift>> {
    let mut moved = Vec::new();
    loop {
        let src = docx.document_xml().to_string();
        let doc = xml::parse(&src)?;
        let Some(k) = empties(&src, &doc).into_iter().next_back() else { break };
        let (gone, shift) = opening(&src, &doc, all(&doc)[k]);
        moved.extend(shift);
        drop(doc);
        docx.set_part(DOCUMENT, xml::splice(&src, vec![(gone, String::new())])?);
    }
    rejoin(docx, &mut moved)?;
    Ok(moved)
}

/// Le saut de la marque de `p` est-il un des nôtres ?
pub(crate) fn is_ours(p: Node) -> bool {
    w_child(p, "pPr").and_then(|n| w_child(n, "sectPr")).is_some_and(|s| w_attr(s, "rsidSect") == Some(OURS))
}

// ------------------------------------------------------------- saut de page

/// Où va le curseur après un saut de page.
#[derive(Clone, Debug, Serialize)]
pub struct Landed {
    pub paragraph: String,
    pub at: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change: Option<u32>,
}

/// Envoie à la feuille suivante ce qui vient après la position `at`. Comme dans
/// Word, le saut finit un paragraphe, et la suite en commence un autre.
pub fn page_break(docx: &mut Docx, paragraph: &str, at: usize, tracked: bool, sig: &Signature) -> Result<Landed> {
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let paras = paragraphs_in(&doc, &Scope::Body);
    let k = in_body(&paras, paragraph)?;
    if paras[k].cell.is_some() {
        return err("un saut de page se met dans le texte, pas dans un tableau");
    }
    let run = |id: Option<&u32>| {
        let run = "<w:r><w:br w:type=\"page\"/></w:r>".to_string();
        id.map_or(run.clone(), |id| format!("<w:ins {}>{run}</w:ins>", rev_attrs(*id, sig)))
    };
    if at == 0 {
        // Devant tout un paragraphe : le saut a le sien, qui n'est pas un titre.
        let ids = if tracked { next_ids(docx, 2)? } else { Vec::new() };
        let own = if src.contains(" w14:paraId=\"") { format!(" w14:paraId=\"{}\"", fresh_para_id(docx, &format!("saut{}{k}", src.len()))?) } else { String::new() };
        let mark = ids.get(1).map(|id| format!("<w:pPr><w:rPr>{}</w:rPr></w:pPr>", marker("ins", *id, sig))).unwrap_or_default();
        let p = paras[k].node.range().start;
        drop(doc);
        docx.set_part(DOCUMENT, xml::splice(&src, vec![(p..p, format!("<w:p{own}>{mark}{}</w:p>", run(ids.first())))])?);
        return Ok(Landed { paragraph: ranked("p", k + 1), at: 0, change: ids.first().copied() });
    }
    drop(doc);
    let (second, _) = open_at(docx, &ranked("p", k), at, tracked, sig)?;
    let ids = if tracked { next_ids(docx, 1)? } else { Vec::new() };
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    let p = paragraphs_in(&doc, &Scope::Body)[k].node;
    let edit = match inner_range(p) {
        Some(r) => (r.end..r.end, run(ids.first())),
        None => (p.range(), format!("{}{}</w:p>", open_tag(&src, p), run(ids.first()))),
    };
    drop(doc);
    docx.set_part(DOCUMENT, xml::splice(&src, vec![edit])?);
    Ok(Landed { paragraph: second, at: 0, change: ids.first().copied() })
}
