//! La place d'un objet dans le texte, image ou équation : dans la ligne, au
//! curseur, ou seul dans un paragraphe pareil à celui des autres figures, des
//! autres équations du document. Un objet se déplace aussi entre deux mots, ou
//! hors de sa ligne.

use crate::edit::{self, END, fresh_para_id, next_ids, target};
use crate::erase::neighbour;
use crate::format::{Child, PPR_ORDER, ParaProps, apply_para, children_of, ordered, rewrite_paragraphs, set_style};
use crate::math::{View, is_m};
use crate::model::Sheet;
use crate::moving::own_runs;
use crate::story::{Scope, local_index, parse_ref, ranked};
use crate::structure::{has_section, mark_struck, marker, note_sign, open_at, own_mark, reads};
use crate::tables::cell_of;
use crate::walk::{self, Piece, RevKind};
use crate::xml::{self, is_w, w_attr, w_child, w_in};
use crate::{Docx, DocxError, Result, Signature, err};
use roxmltree::Node;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// Où va un objet : dans la ligne, au curseur ; seul dans son paragraphe ; ou,
/// `Auto`, seul s'il est haut et que le curseur est au bord d'un texte, dans la
/// ligne sinon.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    #[default]
    Line,
    Own,
    Auto,
}

/// Un objet en place : son paragraphe, son rang parmi ceux de sa sorte dans ce
/// paragraphe, et sa position dans son texte.
#[derive(Debug, Clone, Serialize)]
pub struct Seat {
    pub paragraph: String,
    pub index: usize,
    pub at: usize,
    pub changes: Vec<u32>,
    /// Seul dans son paragraphe, par choix de [`Place`].
    #[serde(skip)]
    pub(crate) own: bool,
}

/// Un objet du texte qui a sa place à lui.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    Image,
    Equation,
}

impl Kind {
    fn is(self, p: &Piece) -> bool {
        match self {
            Kind::Image => p.media.is_some(),
            Kind::Equation => p.math.is_some(),
        }
    }
}

/// Un objet à poser.
#[derive(Clone, Copy)]
pub(crate) struct Load<'a> {
    pub kind: Kind,
    /// Son XML dans une ligne de texte, et celui qu'il prend seul dans son
    /// paragraphe.
    pub line: &'a str,
    pub own: &'a str,
    /// Trop haut pour une ligne de texte.
    pub tall: bool,
}

pub(crate) fn lost(paragraph: &str) -> DocxError {
    DocxError(format!("paragraphe {paragraph} introuvable"))
}

// ------------------------------------------------------------- pose

/// Pose un objet à la position `at` du paragraphe.
pub(crate) fn lay(docx: &mut Docx, paragraph: &str, at: usize, place: Place, load: &Load, tracked: bool, sig: &Signature) -> Result<Seat> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let t = target(&src, &doc, paragraph)?;
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let k = local_index(&paras, &story.local).ok_or_else(|| lost(paragraph))?;
    let (p, here) = (paras[k].node, ranked(paragraph, k));
    let len = t.text.chars().count();
    let own = match place {
        Place::Line => false,
        Place::Own => true,
        Place::Auto => load.tall && (at == 0 || at >= len),
    };
    if !own {
        let index = t.inline.pieces.iter().zip(&t.spans).filter(|(p, span)| load.kind.is(p) && span.is_some_and(|(s, _)| s < at)).count();
        drop(doc);
        let changes = edit::insert_raw(docx, &here, at, load.line, tracked, sig)?.changes;
        return Ok(Seat { paragraph: here, index, at, changes, own });
    }
    // Une ligne vide le reçoit, ou une ligne dont tout le texte est barré.
    if len == 0 && (t.inline.pieces.is_empty() || !mark_struck(p)) {
        drop(doc);
        return into_empty(docx, &here, load, false, tracked, sig);
    }
    // Le paragraphe s'ouvre au milieu de son texte, et à sa fin devant un saut de
    // section, qui reste derrière l'objet. En suivi, une Entrée sépare l'objet de
    // ce qu'il suit : refusée, elle rend la ligne d'avant telle quelle.
    let before = at == 0 && len > 0 && note_sign(p).is_none();
    if if before { tracked && !reads(p, Some(View::Before)) } else { at < len || tracked || has_section(p) } {
        drop(doc);
        let (second, mark) = open_at(docx, &here, if at < len { at } else { END }, tracked, sig)?;
        let mut seat = match (before, at < len) {
            (true, _) => into_empty(docx, &here, load, true, tracked, sig)?,
            (_, true) => lay(docx, &second, 0, Place::Own, load, tracked, sig)?,
            _ => into_empty(docx, &second, load, true, tracked, sig)?,
        };
        seat.changes.splice(0..0, mark);
        return Ok(seat);
    }
    // Un paragraphe neuf, devant ou derrière celui-ci.
    let sheet = docx.sheet()?;
    let mut props = apart(load.kind, &sheet, &src, p, story.scope == Scope::Body)?;
    let mut body = load.own.to_string();
    let mut changes = Vec::new();
    if tracked {
        changes = next_ids(docx, 2)?;
        props.push(("rPr".into(), format!("<w:rPr>{}</w:rPr>", marker("ins", changes[0], sig)), true));
        body = format!("<w:ins {}>{body}</w:ins>", edit::rev_attrs(changes[1], sig));
    }
    let id = if src.contains(" w14:paraId=\"") { format!(" w14:paraId=\"{}\"", fresh_para_id(docx, &format!("{here}{}{}", src.len(), sig.date))?) } else { String::new() };
    let props = ordered(props, PPR_ORDER);
    let props = if props.is_empty() { props } else { format!("<w:pPr>{props}</w:pPr>") };
    let (place, k) = if before { (p.range().start, k) } else { (p.range().end, k + 1) };
    let out = xml::splice(&src, vec![(place..place, format!("<w:p{id}>{props}{body}</w:p>"))])?;
    drop(doc);
    docx.set_part(&story.part, out);
    Ok(Seat { paragraph: ranked(paragraph, k), index: 0, at: 0, changes, own })
}

/// Pose un objet dans un paragraphe vide, qui prend l'allure de ceux où un
/// pareil est seul. S'il n'a pas été ouvert pour lui (`opened`), un titre, une
/// puce ou, sous une image, un alignement choisi reste ce qu'il est.
fn into_empty(docx: &mut Docx, paragraph: &str, load: &Load, opened: bool, tracked: bool, sig: &Signature) -> Result<Seat> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let p = target(&src, &doc, paragraph)?.node_in(&doc)?;
    let sheet = docx.sheet()?;
    let aligned = load.kind == Kind::Image && matches!(sheet.paragraph(p).align.as_deref(), Some("center" | "right"));
    let chosen = aligned || sheet.styles.numbering(p).is_some() || is_titled(p, &sheet);
    let body = story.scope == Scope::Body;
    let props = if opened || !chosen && body && cell_of(p).is_none() { Some(apart(load.kind, &sheet, &src, p, body)?) } else { None };
    // Né d'une Entrée de l'auteur, il se fond, si elle est refusée, dans celui
    // d'avant ou d'après, qui garde son allure : rien à noter de la sienne.
    let side = |after| neighbour(p, after, &|_| false).filter(|n| is_w(*n, "p"));
    let born = side(false).is_some_and(|q| own_mark(q, sig)) || own_mark(p, sig) && side(true).is_some_and(|q| reads(q, Some(View::Before)));
    drop(doc);
    let mut changes = next_ids(docx, 1)?;
    if let Some(props) = props {
        rewrite_paragraphs(docx, &[paragraph.to_string()], tracked && !born, sig, |_, kids| {
            kids.retain(|k| k.2 && (["rPr", "sectPr"].contains(&k.0.as_str()) || !opened && k.0 == "pageBreakBefore"));
            kids.extend(props.iter().cloned());
        })?;
    }
    if next_ids(docx, 1)? == changes {
        // Rien à suivre dans sa mise en forme.
        changes.clear();
    }
    changes.extend(edit::insert_raw(docx, paragraph, 0, load.own, tracked, sig)?.changes);
    Ok(Seat { paragraph: paragraph.to_string(), index: 0, at: 0, changes, own: true })
}

/// Propriétés du paragraphe d'un objet seul à côté de `p`. Dans le corps :
/// celles du plus proche où un pareil est seul. Sinon, une image prend le style
/// du texte, centré et sans retrait ; une équation, qui se centre elle-même, le
/// paragraphe du texte, sans le retrait de première ligne qui la décalerait.
/// Ailleurs (une cellule, une note, un en-tête) : celles de `p`.
fn apart(kind: Kind, sheet: &Sheet, src: &str, p: Node, body: bool) -> Result<Vec<Child>> {
    // Ce qui ne vaut que pour l'autre paragraphe.
    const HIS: [&str; 6] = ["rPr", "sectPr", "numPr", "framePr", "pageBreakBefore", "outlineLvl"];
    let root = xml::open_tag(src, p.document().root_element());
    let like = |n: Node| -> Result<Vec<Child>> {
        let (mut kids, _) = children_of(&root, w_child(n, "pPr").map_or("", |x| &src[x.range()]))?;
        kids.retain(|k| !(k.2 && HIS.contains(&k.0.as_str())));
        Ok(kids)
    };
    if !body || cell_of(p).is_some() {
        return like(p);
    }
    let near = |n: Option<(usize, Node)>| n.map_or(usize::MAX, |(d, _)| d);
    let seen = |(_, n): &(usize, Node)| has_alone(kind, *n, sheet);
    let before = p.prev_siblings().skip(1).filter(|n| n.is_element()).enumerate().find(seen);
    let after = p.next_siblings().skip(1).filter(|n| n.is_element()).enumerate().find(seen);
    if let Some((_, n)) = if near(after) < near(before) { after } else { before } {
        return like(n);
    }
    // Un interligne exact couperait l'objet à la hauteur d'une ligne.
    let style = style_of(p).filter(|_| !is_titled(p, sheet));
    let received = |exact: Option<f32>| exact.map(|_| 1.0);
    let (mut kids, props) = match kind {
        Kind::Image => {
            let mut kids = Vec::new();
            if let Some(s) = style {
                set_style(&mut kids, Some(s));
            }
            let line = received(sheet.styles.received(style, Default::default(), None).line_exact);
            (kids, ParaProps { align: Some("center".into()), left: Some(0.0), right: Some(0.0), first: Some(0.0), line, ..Default::default() })
        }
        Kind::Equation => {
            let titled = is_titled(p, sheet);
            let line = received(sheet.paragraph(p).line_exact.filter(|_| !titled));
            (if titled { Vec::new() } else { like(p)? }, ParaProps { first: Some(0.0), line, ..Default::default() })
        }
    };
    apply_para(&mut kids, &props, &sheet.styles, None);
    Ok(kids)
}

fn style_of<'a>(p: Node<'a, '_>) -> Option<&'a str> {
    w_in(w_child(p, "pPr"), "pStyle").and_then(|n| w_attr(n, "val"))
}

/// Un titre, ou une légende.
fn is_titled(p: Node, sheet: &Sheet) -> bool {
    style_of(p).is_some_and(|s| sheet.captions.contains(s) || sheet.offered().iter().any(|o| o.id == s && o.heading.is_some()))
}

/// Un paragraphe où un objet de cette sorte est seul, sans être un titre ni une
/// légende.
fn has_alone(kind: Kind, p: Node, sheet: &Sheet) -> bool {
    if !is_w(p, "p") || is_titled(p, sheet) {
        return false;
    }
    let struck = |n: Node| n.ancestors().skip(1).take_while(|a| *a != p).any(|a| RevKind::of(a).is_some_and(RevKind::removes));
    let inline = |c: Node| c.descendants().any(|n| n.tag_name().name() == "inline") && c.descendants().any(|n| n.tag_name().name() == "blip");
    let mut drawn = false;
    for r in own_runs(p).filter(|r| !struck(*r)) {
        for c in r.children().filter(|c| c.is_element()) {
            if is_w(c, "t") && !c.text().unwrap_or_default().trim().is_empty() {
                return false;
            }
            drawn |= is_w(c, "drawing") && inline(c);
        }
    }
    match kind {
        Kind::Image => drawn,
        Kind::Equation => !drawn && p.descendants().any(|n| is_m(n, "oMath") && !struck(n)),
    }
}

// ------------------------------------------------------ déplacement

/// Un objet à un autre endroit du texte.
#[derive(Clone, Debug, Deserialize)]
pub struct Shift {
    /// Le paragraphe d'arrivée et la position dans son texte, l'objet encore à
    /// sa place.
    pub to: String,
    pub at: usize,
    #[serde(default)]
    pub place: Place,
    /// L'original reste où il est.
    #[serde(default)]
    pub copy: bool,
}

/// Le `index`-ième objet de sa sorte dans le paragraphe `paragraph` : sa
/// position dans son texte et sa longueur.
pub(crate) struct Held<'a> {
    pub paragraph: &'a str,
    pub index: usize,
    pub at: usize,
    pub len: usize,
}

impl Held<'_> {
    /// Est-il seul dans son paragraphe ?
    pub(crate) fn is_alone(&self, docx: &mut Docx) -> Result<bool> {
        let (_, src) = docx.story_src(self.paragraph)?;
        let doc = xml::parse(&src)?;
        Ok(target(&src, &doc, self.paragraph)?.text.chars().count() == self.len)
    }

    /// Le porte à un autre endroit du même texte, où il s'écrit `load`. En
    /// suivi, l'ancienne place est barrée et la nouvelle ajoutée, comme un
    /// couper-coller dans Word : le modèle y reconnaît un seul geste. `None` :
    /// il y est déjà.
    pub(crate) fn shift(&self, docx: &mut Docx, to: &Shift, load: &Load, tracked: bool, sig: &Signature) -> Result<Option<Seat>> {
        let (story, src) = docx.story_src(self.paragraph)?;
        let there = parse_ref(&to.to)?;
        if there.part != story.part {
            let what = if load.kind == Kind::Image { "une image" } else { "une équation" };
            return err(format!("{what} se déplace dans le même texte : pas du corps à une note, un en-tête ou un pied de page"));
        }
        let doc = xml::parse(&src)?;
        let same = there.scope == story.scope && {
            let paras = walk::paragraphs_in(&doc, &story.scope);
            local_index(&paras, &there.local) == local_index(&paras, &story.local)
        };
        drop(doc);
        let end = self.at + self.len;
        if same && !to.copy && (to.at == self.at || to.at == end) && (to.place == Place::Line || self.is_alone(docx)?) {
            return Ok(None);
        }
        let mut changes = Vec::new();
        let mut at = to.at;
        if !to.copy {
            changes = edit::replace_range(docx, self.paragraph, self.at, end, "", tracked, sig)?.changes;
            at -= if same && at >= end { self.len } else { 0 };
        }
        let mut seat = lay(docx, &to.to, at, to.place, load, tracked, sig)?;
        changes.append(&mut seat.changes);
        Ok(Some(Seat { changes, ..seat }))
    }

    /// Ce qu'a fait [`Self::shift`], pour qui l'a demandé.
    pub(crate) fn tell(&self, seat: Option<Seat>) -> Value {
        match seat {
            Some(s) => json!({"moved": true, "paragraph": s.paragraph, "index": s.index, "at": s.at, "changes": s.changes}),
            None => json!({"moved": false, "paragraph": self.paragraph, "index": self.index, "at": self.at, "changes": []}),
        }
    }
}
