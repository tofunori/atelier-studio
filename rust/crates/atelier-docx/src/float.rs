//! L'habillage : une image dans le texte. Les mots coulent autour d'elle, ou
//! s'arrêtent au-dessus et reprennent au-dessous ; elle passe derrière eux, ou
//! devant.
//!
//! Word a deux façons de le dire. Une image seule s'ancre à un paragraphe
//! (`wp:anchor`) : elle sort de la ligne, sa place se compte depuis la colonne
//! et depuis le haut de ce paragraphe. Une figure et sa légende tiennent
//! ensemble dans un cadre (`w:framePr`) : des paragraphes ordinaires, posés à
//! côté de celui qui les suit. C'est le cadre qui sert dès qu'il y a une
//! légende, pour qu'elle suive son image partout.
//!
//! Word ne suit pas l'habillage dans les révisions : ces gestes ne s'y voient
//! pas. Seule exception, une image tirée du fil du texte vers un paragraphe
//! éloigné : ce déplacement-là se suit, comme n'importe quel autre.

use crate::edit::{next_ids, target};
use crate::erase::{needs_stand_in, neighbour};
use crate::figure::{is_legend, move_figure, resize};
use crate::format::{rewrite_paragraphs, set};
use crate::layout::{Page, twips};
use crate::math::{View, is_m};
use crate::model::Segment;
use crate::moving::{attr_edit, own_runs};
use crate::objects::nth_figure;
use crate::picture::{self, EMU_PT, TALL};
use crate::place::{Held, Kind, Load, Place, Seat, Shift, lay, lost};
use crate::review::kept;
use crate::shapes::{Anchor, Cx, Pos};
use crate::story::{Scope, local_index, parse_ref, ranked};
use crate::structure::{has_section, head_edit, is_idle, mark_revs, mark_struck, marker, reads, strike_mark};
use crate::walk::{self, Media, ParaRef, RevKind};
use crate::xml::{self, is_w, w_attr, w_child, w_in};
use crate::{Docx, Result, Signature, err};
use roxmltree::{Document, Node};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fmt::Write as _;
use std::ops::Range;

/// Blanc entre l'image et les mots, en points : au-dessus et au-dessous, de
/// chaque côté. Ceux que Word donne à une zone de texte.
const AIR: (f32, f32) = (3.6, 9.0);
/// Premier ordre d'empilement qu'écrit Word.
const LOWEST: i64 = 251_658_240;

// ------------------------------------------------------------- lecture

/// Une image, ou un cadre, hors du fil du texte.
#[derive(Serialize, Debug, Clone, PartialEq, Default)]
pub struct Float {
    /// `square` (les mots l'entourent), `topAndBottom` (ils s'arrêtent
    /// au-dessus et reprennent au-dessous), `behind`, `front`.
    pub wrap: &'static str,
    /// Coin haut-gauche, en points : `x` depuis le bord gauche de la colonne,
    /// `y` depuis le haut du paragraphe d'ancrage, son espace d'avant compris
    /// (ou de la feuille si `page_y`). Un cadre s'ancre au paragraphe qui le suit.
    pub x: f32,
    pub y: f32,
    /// `left`, `center` ou `right` : sa place dans la colonne, quelle que soit
    /// sa largeur.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub align: Option<&'static str>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub page_y: bool,
    /// Blanc gardé autour : en haut, à droite, en bas, à gauche, en points.
    pub gap: [f32; 4],
    /// `left`, `right` ou `largest` : le seul côté où coulent les mots.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub side: Option<&'static str>,
    /// Largeur d'un cadre, en points ; une image a la sienne.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub w: Option<f32>,
    /// Ordre d'empilement (`relativeHeight`).
    #[serde(skip_serializing_if = "is_zero")]
    pub z: i64,
}

fn is_zero(z: &i64) -> bool {
    *z == 0
}

fn aligned(name: &str) -> &'static str {
    match name {
        "center" => "center",
        "right" | "outside" => "right",
        _ => "left",
    }
}

impl Float {
    /// L'habillage de l'image que porte `node` (`w:drawing`, `w:pict`) ;
    /// `None` si elle est dans la ligne.
    pub(crate) fn of(node: Node, cx: &Cx, in_cell: bool) -> Option<Float> {
        let (anchor, size) = Anchor::of(node)?;
        let spot = anchor.place(size, cx, in_cell);
        let align = match anchor.h {
            ("page" | "leftMargin" | "rightMargin" | "insideMargin" | "outsideMargin", _) => None,
            (_, Pos::Align(a)) => Some(aligned(a)),
            _ => None,
        };
        let mut out = Float { wrap: anchor.wrap, x: spot.x, y: spot.y, align: align.or(spot.align), page_y: spot.page_y, z: anchor.z, ..Float::default() };
        if let Some(host) = host_of(node) {
            let wrap = wrap_of(host);
            // L'habillage peut redire les distances de l'ancre.
            let dist = |name: &str| wrap.and_then(|w| w.attribute(name)).or(host.attribute(name)).and_then(|v| v.trim().parse::<f32>().ok()).unwrap_or(0.0) / EMU_PT;
            out.gap = [dist("distT"), dist("distR"), dist("distB"), dist("distL")];
            out.side = wrap.and_then(|w| w.attribute("wrapText")).and_then(|v| ["left", "right", "largest"].into_iter().find(|s| *s == v));
        }
        Some(out)
    }

    /// Le cadre qui tient un paragraphe du corps à côté du texte qui le suit.
    /// Une lettrine, et un cadre posé d'après la feuille, se lisent comme du
    /// texte ordinaire.
    pub(crate) fn frame(ppr: Node, page: Option<&Page>) -> Option<Float> {
        let f = w_child(ppr, "framePr")?;
        if w_attr(f, "vAnchor") != Some("text") || w_attr(f, "dropCap").is_some_and(|v| v != "none") {
            return None;
        }
        let at = |name: &str| twips(f, name).unwrap_or(0.0);
        let w = twips(f, "w").filter(|w| *w > 0.0);
        // Sans autre avis, Word mesure depuis le bord de la feuille.
        let sheet = page.filter(|_| !matches!(w_attr(f, "hAnchor"), Some("text" | "margin")));
        let align = w_attr(f, "xAlign").map(aligned);
        let (x, align) = match (align, sheet, w) {
            (Some("center"), Some(p), Some(w)) => ((p.width - w) / 2.0 - p.left, None),
            (Some("right"), Some(p), Some(w)) => (p.width - w - p.left, None),
            (Some("left"), Some(p), _) => (-p.left, None),
            (Some(a), ..) => (0.0, Some(a)),
            (None, Some(p), _) => (at("x") - p.left, None),
            (None, None, _) => (at("x"), None),
        };
        let (h, v) = (at("hSpace"), at("vSpace"));
        let wrap = if matches!(w_attr(f, "wrap"), Some("notBeside" | "none")) { "topAndBottom" } else { "square" };
        Some(Float { wrap, x, y: at("y"), align, gap: [v, h, v, h], w, ..Float::default() })
    }
}

/// Ce qui tient une image dans un `w:drawing` : `wp:anchor` ou `wp:inline`.
fn host_of<'a, 'i>(drawing: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    drawing.children().find(|c| c.is_element() && matches!(c.tag_name().name(), "anchor" | "inline"))
}

fn wrap_of<'a, 'i>(host: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    host.children().find(|c| c.is_element() && c.tag_name().name().starts_with("wrap"))
}

// ------------------------------------------------------------- demande

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Way {
    /// Dans le fil du texte.
    Inline,
    Square,
    TopAndBottom,
    Behind,
    Front,
}

impl Way {
    fn name(self) -> &'static str {
        match self {
            Way::Inline => "inline",
            Way::Square => "square",
            Way::TopAndBottom => "topAndBottom",
            Way::Behind => "behind",
            Way::Front => "front",
        }
    }

    pub(crate) fn named(name: &str) -> Way {
        [Way::Square, Way::TopAndBottom, Way::Behind, Way::Front].into_iter().find(|w| w.name() == name).unwrap_or(Way::Inline)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Left,
    Center,
    Right,
}

impl Side {
    fn name(self) -> &'static str {
        match self {
            Side::Left => "left",
            Side::Center => "center",
            Side::Right => "right",
        }
    }

    fn named(name: &str) -> Side {
        [Side::Center, Side::Right].into_iter().find(|s| s.name() == name).unwrap_or(Side::Left)
    }
}

/// Un habillage. Ce qu'il ne dit pas reste comme c'était ; une image dans la
/// ligne à qui l'on donne une place en sort, les mots autour d'elle.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Wrap {
    pub wrap: Option<Way>,
    /// Sa place dans la colonne : contre un bord, au milieu, ou à `x` points de
    /// son bord gauche.
    pub align: Option<Side>,
    pub x: Option<f32>,
    /// Points depuis le haut de son paragraphe.
    pub y: Option<f32>,
    /// Le paragraphe où elle s'ancre désormais.
    pub to: Option<String>,
    /// Sa largeur, en pixels.
    pub width: Option<u32>,
}

impl Wrap {
    /// La même demande ; sans place dans la colonne, celle que l'image avait.
    pub(crate) fn held(&self, was: Option<&Float>) -> Wrap {
        let mut ask = self.clone();
        if let (Some(f), None, None) = (was, ask.align, ask.x) {
            (ask.align, ask.x) = (f.align.map(Side::named), f.align.is_none().then_some(f.x));
        }
        ask
    }
}

/// Habille la `index`-ième image du paragraphe, avec sa légende si elle en a
/// une. Rend où elle est désormais.
pub fn wrap(docx: &mut Docx, paragraph: &str, index: usize, ask: &Wrap, tracked: bool, sig: &Signature) -> Result<Value> {
    let (at, media) = nth_figure(docx, paragraph, index)?;
    let me = Me::read(docx, paragraph, index, &media.at)?;
    let way = ask.wrap.unwrap_or(if me.now == Way::Inline { Way::Square } else { me.now });
    if me.in_note && way != Way::Inline {
        return err("dans une note, Word garde une image dans la ligne");
    }
    if me.parted && matches!(way, Way::Square | Way::TopAndBottom) {
        // Elle retrouve sa légende : d'abord sa ligne, au-dessus, puis un cadre
        // pour les deux.
        let ask = Wrap { wrap: Some(way), ..ask.held(me.float.as_ref()) };
        let seat = settle(docx, paragraph, index, None, sig)?;
        return wrap(docx, &seat.paragraph, seat.index, &ask, tracked, sig);
    }
    let to = ask.to.as_deref().map(|to| me.away(docx, to)).transpose()?.flatten();
    let mut seat = Seat { paragraph: me.id.clone(), index, at, changes: vec![], own: false };
    if way == Way::Inline {
        if me.framed {
            reframe(docx, &me.block, None)?;
        } else if media.floats {
            seat = settle(docx, paragraph, index, None, sig)?;
        }
    } else if me.in_body && (me.framed || me.captioned) && matches!(way, Way::Square | Way::TopAndBottom) {
        // La figure et sa légende, dans un même cadre.
        seat = frame(docx, seat, &me, way, to, ask, tracked, sig)?;
    } else {
        if me.framed {
            reframe(docx, &me.block, None)?;
        }
        match to {
            // Tirée du fil du texte, un peu loin : cela se suit, sauf un ajout
            // de l'auteur, qui en reste un là où il va.
            Some(to) if tracked && me.now == Way::Inline && to.far && me.by.as_ref() != Some(&sig.author) => seat = carry(docx, seat, &media, to, sig)?,
            // Posée ailleurs dans son propre texte, elle s'y ancre en tête : au
            // milieu des mots, son ancre peut être sur une autre feuille qu'elle.
            None if ask.to.is_some() && me.inside => (seat.paragraph, seat.index) = lift(docx, paragraph, index, Some(&me.id), true)?,
            None if media.floats => {}
            to => (seat.paragraph, seat.index) = lift(docx, paragraph, index, to.as_ref().map(|t| t.id.as_str()), media.floats)?,
        }
        let ask = ask.held(me.float.as_ref().filter(|_| me.framed));
        redraw(docx, &seat.paragraph, seat.index, |host| host.anchored(way, &ask, me.align))?;
    }
    if let Some(width) = ask.width {
        resize(docx, &seat.paragraph, seat.index, width)?;
    }
    Ok(json!({"paragraph": seat.paragraph, "index": seat.index, "changes": seat.changes}))
}

/// L'image telle qu'elle est avant le geste.
struct Me {
    id: String,
    now: Way,
    /// Son habillage, ou celui de son cadre.
    float: Option<Float>,
    /// Dans un cadre, seule ou avec sa légende.
    framed: bool,
    /// Sa légende est juste à côté, ou sous elle dans le même paragraphe.
    captioned: bool,
    /// Devant ou derrière le texte, elle s'ancre à sa légende sans y tenir.
    parted: bool,
    /// Son paragraphe et celui de sa légende, ou tous ceux de son cadre.
    block: Range<usize>,
    /// Dans le corps du document, hors d'un tableau : un cadre y a sa place.
    in_body: bool,
    /// Dans une note de bas de page ou de fin.
    in_note: bool,
    /// Seule dans son paragraphe, ou avec sa légende.
    alone: bool,
    /// Des mots de son paragraphe la précèdent.
    inside: bool,
    /// Qui l'a ajoutée, si cela se suit encore.
    by: Option<String>,
    /// Alignement de son paragraphe.
    align: Side,
}

/// Un paragraphe d'arrivée ; `far` : c'est un déplacement, pas un habillage
/// sur place.
struct To {
    id: String,
    far: bool,
}

impl Me {
    fn read(docx: &mut Docx, paragraph: &str, index: usize, media: &Range<usize>) -> Result<Me> {
        let model = docx.model()?;
        let sheet = docx.sheet()?;
        let (story, src) = docx.story_src(paragraph)?;
        let doc = xml::parse(&src)?;
        xml::require_w_prefix(&doc)?;
        let node = doc.descendants().find(|n| n.is_element() && n.range() == *media).ok_or_else(|| lost(paragraph))?;
        let Some(host) = host_of(node) else { return err("cette image vient d'un ancien Word (dessin VML) : l'habiller dans Word") };
        let paras = walk::paragraphs_in(&doc, &story.scope);
        let k = local_index(&paras, &story.local).ok_or_else(|| lost(paragraph))?;
        let id = ranked(paragraph, k);
        let p = model.all_paragraphs().find(|p| p.id == id).ok_or_else(|| lost(paragraph))?;
        let mut block = framed(&paras, k);
        let caption = p.figure.as_ref().and_then(|f| f.caption.as_deref()).and_then(|c| c.strip_prefix('p')?.parse::<usize>().ok());
        if let Some(c) = caption {
            block = block.start.min(c)..block.end.max(c + 1);
        }
        let frame = frame_of(paras[k].node);
        let now = match (host.tag_name().name(), frame) {
            ("anchor", _) => Way::named(Anchor::of(node).map_or("", |(a, _)| a.wrap)),
            (_, Some(f)) => Way::named(frame_wrap(f)),
            _ => Way::Inline,
        };
        let align = Side::named(p.look.align.as_deref().unwrap_or_default());
        let alone = p.text.trim() == "\u{FFFC}";
        let legend = is_legend(&p.text.replace('\u{FFFC}', ""), p.style.as_ref().is_some_and(|s| sheet.captions.contains(s)));
        let live = |s: &&Segment| s.media.is_some() && !matches!(s.rev, Some("del" | "moveFrom"));
        let me = p.segments.iter().filter(live).nth(index);
        let inside = p.segments.iter().take_while(|s| me.is_some_and(|me| !std::ptr::eq(*s, me))).any(|s| s.media.is_none() && !s.text.trim().is_empty());
        let float = p.frame.clone().or_else(|| me?.float.clone());
        let by = node.ancestors().find(|a| RevKind::of(*a).is_some_and(|k| !k.removes())).and_then(|a| w_attr(a, "author")).map(str::to_string);
        Ok(Me {
            id,
            by,
            now,
            float,
            framed: frame.is_some(),
            captioned: caption.is_some() || p.figure.is_some() && !alone,
            parted: legend && matches!(now, Way::Behind | Way::Front),
            block,
            in_body: story.scope == Scope::Body && p.cell.is_none(),
            in_note: matches!(story.scope, Scope::Note(..)),
            alone: alone || p.figure.is_some(),
            inside,
            align,
        })
    }

    /// Le paragraphe `to`, s'il n'est pas de ceux de l'image.
    fn away(&self, docx: &mut Docx, to: &str) -> Result<Option<To>> {
        let (story, src) = docx.story_src(to)?;
        let doc = xml::parse(&src)?;
        let k = local_index(&walk::paragraphs_in(&doc, &story.scope), &story.local).ok_or_else(|| lost(to))?;
        let id = ranked(to, k);
        if id.rsplit_once('.').map(|x| x.0) != self.id.rsplit_once('.').map(|x| x.0) {
            return err("une image s'ancre dans son texte : pas du corps à une note, un en-tête ou un pied de page");
        }
        // D'un paragraphe qu'elle a pour elle seule, celui d'avant et celui
        // d'après sont encore sa place.
        let next = self.alone && (k + 1 == self.block.start || k == self.block.end);
        Ok((!self.block.contains(&k)).then_some(To { id, far: !next }))
    }
}

// --------------------------------------------------- le XML d'une image

/// L'élément qui tient une image, tel qu'il est écrit.
struct Host<'a, 'd> {
    src: &'a str,
    /// Préfixe de ses balises (`wp:`).
    prefix: &'a str,
    node: Node<'a, 'd>,
    /// Ordre d'empilement au-dessus de tout ce qui est déjà posé.
    top: i64,
}

/// Les attributs d'une balise ouvrante, valeurs entre guillemets.
fn attributes(tag: &str) -> Vec<(&str, &str)> {
    let mut rest = tag.find(char::is_whitespace).map_or("", |i| &tag[i..]);
    let mut out = Vec::new();
    while let Some((name, tail)) = rest.split_once('=') {
        let tail = tail.trim_start();
        let Some(end) = tail.chars().next().and_then(|quote| tail[1..].find(quote)) else { break };
        out.push((name.trim(), &tail[..end + 2]));
        rest = &tail[end + 2..];
    }
    out
}

impl<'a, 'd> Host<'a, 'd> {
    fn new(src: &'a str, node: Node<'a, 'd>, top: i64) -> Self {
        let name = &src[node.range()][1..];
        let end = name.find(|c: char| c.is_whitespace() || matches!(c, '>' | '/')).unwrap_or(name.len());
        Host { src, prefix: name[..end].find(':').map_or("", |i| &name[..=i]), node, top }
    }

    fn floats(&self) -> bool {
        self.node.tag_name().name() == "anchor"
    }

    fn raw(&self, pick: impl Fn(&str) -> bool) -> String {
        self.node.children().filter(|c| c.is_element() && pick(c.tag_name().name())).map(|c| &self.src[c.range()]).collect()
    }

    /// Un morceau écrit avec `wp:`, au préfixe de ce document.
    fn own(&self, xml: String) -> String {
        if self.prefix == "wp:" { xml } else { xml.replace("<wp:", &format!("<{}", self.prefix)).replace("</wp:", &format!("</{}", self.prefix)) }
    }

    /// Les attributs que ni une ancre ni une ligne ne fixent : espaces de noms,
    /// identifiants de Word.
    fn others(&self) -> String {
        const SET: [&str; 11] = ["distT", "distB", "distL", "distR", "simplePos", "relativeHeight", "behindDoc", "locked", "layoutInCell", "allowOverlap", "hidden"];
        attributes(xml::start_tag(self.src, self.node)).iter().filter(|(n, _)| !SET.contains(n)).map(|(n, v)| format!(" {n}={v}")).collect()
    }

    /// Dans la ligne.
    fn inline(&self) -> String {
        if !self.floats() {
            return self.src[self.node.range()].to_string();
        }
        let inner = self.raw(|n| !is_seat(n));
        self.own(format!("<wp:inline distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\"{}>", self.others())) + &inner + &self.own("</wp:inline>".into())
    }

    /// Ancrée à son paragraphe, comme `ask` le demande ; `align` : sa place dans
    /// la colonne quand elle sort de la ligne sans qu'on lui en donne une.
    fn anchored(&self, way: Way, ask: &Wrap, align: Side) -> String {
        let floats = self.floats();
        let old = |name: &str| self.node.attribute(name).filter(|_| floats);
        let kept = |name: &str| Some(self.raw(|n| n == name)).filter(|x| floats && !x.is_empty());
        let offset = |pt: f32| format!("<wp:posOffset>{}</wp:posOffset>", (pt * EMU_PT).round() as i64);
        let side = |a: Side| format!("<wp:align>{}</wp:align>", a.name());
        let h = |inner: String| self.own(format!("<wp:positionH relativeFrom=\"column\">{inner}</wp:positionH>"));
        let v = |y: f32| self.own(format!("<wp:positionV relativeFrom=\"paragraph\">{}</wp:positionV>", offset(y)));
        let h = ask.align.map(side).or(ask.x.map(offset)).map(h).or_else(|| kept("positionH")).unwrap_or_else(|| h(side(align)));
        let v = ask.y.map(v).or_else(|| kept("positionV")).unwrap_or_else(|| v(0.0));
        let words = match way {
            // Le même habillage garde sa façon de l'être : serré, d'un seul côté.
            _ if floats && self.node.parent().and_then(Anchor::of).is_some_and(|(a, _)| a.wrap == way.name()) => self.raw(|n| n.starts_with("wrap")),
            Way::TopAndBottom => self.own("<wp:wrapTopAndBottom/>".into()),
            Way::Behind | Way::Front => self.own("<wp:wrapNone/>".into()),
            _ => self.own("<wp:wrapSquare wrapText=\"bothSides\"/>".into()),
        };
        let or = |name: &str, new: i64| old(name).map_or(new.to_string(), str::to_string);
        let (air, side) = ((AIR.0 * EMU_PT) as i64, (AIR.1 * EMU_PT) as i64);
        let open = format!(
            "<wp:anchor distT=\"{}\" distB=\"{}\" distL=\"{}\" distR=\"{}\" simplePos=\"0\" relativeHeight=\"{}\" behindDoc=\"{}\" locked=\"{}\" layoutInCell=\"{}\" allowOverlap=\"{}\"{}><wp:simplePos x=\"0\" y=\"0\"/>",
            or("distT", air),
            or("distB", air),
            or("distL", side),
            or("distR", side),
            or("relativeHeight", self.top),
            u8::from(way == Way::Behind),
            or("locked", 0),
            or("layoutInCell", 1),
            or("allowOverlap", 1),
            self.others(),
        );
        let size = self.raw(|n| matches!(n, "extent" | "effectExtent"));
        let rest = self.raw(|n| !matches!(n, "extent" | "effectExtent" | "sizeRelH" | "sizeRelV") && !is_seat(n)) + &self.raw(|n| n.starts_with("sizeRel"));
        self.own(open) + &h + &v + &size + &words + &rest + &self.own("</wp:anchor>".into())
    }
}

/// Ce qui, dans une ancre, dit la place et l'habillage.
fn is_seat(name: &str) -> bool {
    matches!(name, "simplePos" | "positionH" | "positionV" | "sizeRelH" | "sizeRelV") || name.starts_with("wrap")
}

/// Le run de la `index`-ième image vivante du paragraphe, et les éléments qui
/// la tiennent : un graphique récent a aussi sa copie en image.
fn run_of<'a, 'i>(src: &str, doc: &'a Document<'i>, paragraph: &str, index: usize) -> Result<(Node<'a, 'i>, Vec<Node<'a, 'i>>)> {
    let t = target(src, doc, paragraph)?;
    let media = t.inline.pieces.iter().zip(&t.spans).filter(|(_, s)| s.is_some()).filter_map(|(p, _)| p.media.as_ref()).nth(index).ok_or_else(|| lost(paragraph))?;
    let node = doc.descendants().find(|n| n.is_element() && n.range() == media.at).ok_or_else(|| lost(paragraph))?;
    let run = node.ancestors().find(|a| is_w(*a, "r")).ok_or_else(|| lost(paragraph))?;
    Ok((run, run.descendants().filter(|n| is_w(*n, "drawing")).filter_map(host_of).collect()))
}

/// Récrit ce qui tient l'image, à la place où elle est dans le document.
fn redraw(docx: &mut Docx, paragraph: &str, index: usize, write: impl Fn(&Host) -> String) -> Result<()> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let (_, hosts) = run_of(&src, &doc, paragraph, index)?;
    let top = doc.descendants().filter(|n| n.tag_name().name() == "anchor").filter_map(|n| n.attribute("relativeHeight")?.parse::<i64>().ok()).max().map_or(LOWEST, |z| z + 1024);
    let edits = hosts.iter().map(|h| (h.range(), write(&Host::new(&src, *h, top)))).collect();
    let out = xml::splice(&src, edits)?;
    drop(doc);
    docx.set_part(&story.part, out);
    Ok(())
}

/// Le run d'une image, remis dans la ligne : `run` et ce qu'il porte.
pub(crate) fn flat(src: &str, run: Node) -> Result<String> {
    let start = run.range().start;
    let hosts = run.descendants().filter(|n| is_w(*n, "drawing")).filter_map(host_of);
    let edits = hosts.map(|h| (h.range().start - start..h.range().end - start, Host::new(src, h, 0).inline())).collect();
    xml::splice(&src[run.range()], edits)
}

/// Le run `run` d'une image neuve, habillé comme `old`, celle qu'elle remplace.
pub(crate) fn like(src: &str, old: Node, run: &str) -> Result<String> {
    let Some(old) = host_of(old).filter(|h| h.tag_name().name() == "anchor") else { return Ok(run.to_string()) };
    let root = xml::open_tag(src, old.document().root_element());
    let wrapped = xml::under_root(&root, run);
    let doc = xml::parse(&wrapped)?;
    let Some(new) = doc.descendants().find(|n| is_w(*n, "drawing")).and_then(host_of) else { return Ok(run.to_string()) };
    let (was, now) = (Host::new(src, old, 0), Host::new(&wrapped, new, 0));
    let tag = xml::open_tag(src, old);
    let known = attributes(&tag);
    let more: String = attributes(xml::start_tag(&wrapped, new)).iter().filter(|(n, _)| n.starts_with("xmlns") && !known.iter().any(|(k, _)| k == n)).map(|(n, v)| format!(" {n}={v}")).collect();
    let body = [
        was.raw(|n| matches!(n, "simplePos" | "positionH" | "positionV")),
        now.raw(|n| n == "extent"),
        was.raw(|n| n.starts_with("wrap")),
        now.raw(|n| n != "extent" && !is_seat(n)),
    ]
    .concat();
    let anchor = format!("{}{more}>{body}{}", &tag[..tag.len() - 1], was.own("</wp:anchor>".into()));
    xml::splice(run, vec![(new.range().start - root.len()..new.range().end - root.len(), anchor)])
}

// ----------------------------------------------- d'un paragraphe à l'autre

fn frame_of<'a, 'i>(p: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    w_in(w_child(p, "pPr"), "framePr")
}

fn frame_wrap(f: Node) -> &'static str {
    if matches!(w_attr(f, "wrap"), Some("notBeside" | "none")) { "topAndBottom" } else { "square" }
}

/// Les paragraphes du cadre où est le `k`-ième, ou lui seul. Word réunit dans
/// un même cadre ceux qui se suivent et le disent de la même façon.
fn framed(paras: &[ParaRef], k: usize) -> Range<usize> {
    let key = |n: Node| {
        let mut all: Vec<(String, String)> = frame_of(n)?.attributes().map(|a| (a.name().to_string(), a.value().to_string())).collect();
        all.sort();
        Some(all)
    };
    let mine = key(paras[k].node);
    let same = |i: &usize| mine.is_some() && paras[*i].node.parent() == paras[k].node.parent() && key(paras[*i].node) == mine;
    k - (0..k).rev().take_while(same).count()..k + 1 + (k + 1..paras.len()).take_while(same).count()
}

/// Le paragraphe a-t-il des mots à lui, que le texte garde ?
fn has_words(p: Node) -> bool {
    own_runs(p).flat_map(|r| r.children()).any(|t| is_w(t, "t") && !is_space(t))
}

fn is_space(t: Node) -> bool {
    is_idle(t) || is_w(t, "t") && t.text().is_none_or(|x| x.trim().is_empty())
}

/// Une ligne vide : rien, ou des espaces.
fn is_blank(p: Node) -> bool {
    is_w(p, "p") && !has_section(p) && !p.descendants().any(|n| is_m(n, "oMath")) && own_runs(p).flat_map(|r| r.children()).filter(|c| c.is_element()).all(is_space)
}

/// Le texte à côté duquel poser ce qui occupe les paragraphes `block` : celui
/// d'après, par-dessus les lignes vides, sinon celui d'avant.
fn beside(paras: &[ParaRef], block: &Range<usize>) -> Option<usize> {
    let near = |k: usize, after: bool| neighbour(paras[k].node, after, &is_blank).filter(|n| is_w(*n, "p") && frame_of(*n).is_none() && has_words(*n));
    let node = near(block.end - 1, true).or_else(|| near(block.start, false))?;
    paras.iter().position(|q| q.node == node)
}

/// Le paragraphe `p` ne tient-il que le run `run`, si bien qu'il peut partir
/// avec lui sans que rien ne manque ?
fn may_go(p: Node, run: Node) -> bool {
    let breaks = w_in(w_child(p, "pPr"), "pageBreakBefore").is_some_and(|n| !matches!(w_attr(n, "val"), Some("0" | "false" | "off")));
    let idle = |r: Node| r.children().filter(|c| c.is_element()).all(is_idle);
    !breaks && !has_section(p) && !mark_struck(p) && !p.descendants().any(|n| is_m(n, "oMath")) && own_runs(p).all(|r| r == run || idle(r)) && !needs_stand_in(p, &[p])
}

/// Retire le paragraphe `p`, que son image quitte. Une Entrée encore en suivi à
/// la fin du texte d'avant l'avait ouvert : elle part avec lui, sinon la refuser
/// mêlerait ce texte au suivant.
fn vacate(p: Node) -> Vec<(Range<usize>, String)> {
    let born = |n: Node| mark_revs(n).find(|(k, _)| !k.removes()).map(|(_, m)| m.range());
    let enter = neighbour(p, false, &|_| false).filter(|q| is_w(*q, "p") && born(p).is_none() && reads(*q, Some(View::Before))).and_then(born);
    enter.into_iter().chain([p.range()]).map(|r| (r, String::new())).collect()
}

/// Le run `run`, avec ce qui n'entoure que lui (son suivi, un lien) : ce qu'il
/// faut couper, et ce qu'il devient ailleurs. D'un ajout qu'il partage avec du
/// texte, il emporte une copie, numérotée `id`.
fn unit(src: &str, run: Node, id: u32) -> (Range<usize>, String) {
    let only = |u: &Node| !is_w(*u, "p") && u.children().filter(|c| c.is_element()).count() == 1;
    let whole = std::iter::successors(Some(run), |n| n.parent().filter(only)).last().unwrap_or(run);
    let text = &src[whole.range()];
    match whole.parent().filter(|u| RevKind::of(*u).is_some()) {
        Some(rev) => {
            let tag = xml::open_tag(src, rev);
            let tag = attributes(&tag).iter().find(|(n, _)| *n == "w:id").map_or(tag.clone(), |(_, v)| tag.replacen(&format!("w:id={v}"), &format!("w:id=\"{id}\""), 1));
            (whole.range(), format!("{tag}{text}</w:{}>", rev.tag_name().name()))
        }
        None => (whole.range(), text.to_string()),
    }
}

/// Ancre l'image au paragraphe `to`, en tête de son texte : hors de la ligne,
/// sa place parmi les mots ne compte plus. Sans `to`, une image qui a un
/// paragraphe pour elle seule va au texte voisin. La ligne qu'elle y prenait
/// s'en va ; celle où une image `floats` ne faisait que s'ancrer reste. `to`
/// peut être son propre paragraphe. Jamais suivi.
fn lift(docx: &mut Docx, paragraph: &str, index: usize, to: Option<&str>, floats: bool) -> Result<(String, usize)> {
    let id = next_ids(docx, 1)?[0];
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let from = local_index(&paras, &story.local).ok_or_else(|| lost(paragraph))?;
    let (run, _) = run_of(&src, &doc, paragraph, index)?;
    let p = paras[from].node;
    let goes = !floats && may_go(p, run);
    let dest = match to {
        Some(to) => Some(local_index(&paras, &parse_ref(to)?.local).ok_or_else(|| lost(to))?),
        None => beside(&paras, &(from..from + 1)).filter(|_| goes),
    };
    let Some(dest) = dest.filter(|d| *d != from || to.is_some()) else { return Ok((ranked(paragraph, from), index)) };
    // Ses signets et ses commentaires partent avec elle.
    let (mut edits, text) = if goes {
        (vacate(p), kept(&src, p, &|n| n == run).all)
    } else {
        let (cut, text) = unit(&src, run, id);
        (vec![(cut, String::new())], text)
    };
    edits.push(head_edit(&src, paras[dest].node, text));
    let out = xml::splice(&src, edits)?;
    drop(paras);
    drop(doc);
    docx.set_part(&story.part, out);
    Ok((ranked(paragraph, dest - usize::from(goes && from < dest)), 0))
}

/// Porte l'image à la tête du paragraphe `to`, en suivi : barrée ici, ajoutée
/// là. La ligne qu'elle avait pour elle seule est barrée avec elle.
fn carry(docx: &mut Docx, seat: Seat, media: &Media, to: To, sig: &Signature) -> Result<Seat> {
    let line = {
        let (_, src) = docx.story_src(&seat.paragraph)?;
        let doc = xml::parse(&src)?;
        let (run, _) = run_of(&src, &doc, &seat.paragraph, seat.index)?;
        run.ancestors().find(|n| is_w(*n, "p")).is_some_and(|p| may_go(p, run))
    };
    let held = Held { paragraph: &seat.paragraph, index: seat.index, at: seat.at, len: 1 };
    let to = Shift { to: to.id, at: 0, place: Place::Line, copy: false };
    let Some(mut new) = picture::pull(docx, &held, media, &to, true, sig)? else { return Ok(seat) };
    if line {
        let id = next_ids(docx, 1)?[0];
        let (story, src) = docx.story_src(&seat.paragraph)?;
        let doc = xml::parse(&src)?;
        let paras = walk::paragraphs_in(&doc, &story.scope);
        let p = local_index(&paras, &story.local).map(|k| paras[k].node).ok_or_else(|| lost(&seat.paragraph))?;
        let out = xml::splice(&src, vec![strike_mark(&src, p, &marker("del", id, sig))])?;
        drop(paras);
        drop(doc);
        docx.set_part(&story.part, out);
        new.changes.push(id);
    }
    Ok(new)
}

/// Remet dans le fil du texte une image qui en était sortie : là où `to` le dit,
/// sinon où elle s'ancre. Haute, elle y a son paragraphe ; petite, elle se
/// tient entre deux mots. Jamais suivi, mais un ajout qui attend encore reste
/// un ajout.
pub(crate) fn settle(docx: &mut Docx, paragraph: &str, index: usize, to: Option<&Shift>, sig: &Signature) -> Result<Seat> {
    let (at, media) = nth_figure(docx, paragraph, index)?;
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let from = local_index(&paras, &story.local).ok_or_else(|| lost(paragraph))?;
    let (run, _) = run_of(&src, &doc, paragraph, index)?;
    let p = paras[from].node;
    let tall = media.cy as f32 / EMU_PT > TALL;
    let (dest, mut spot, place) = match to {
        Some(to) => {
            let there = parse_ref(&to.to)?;
            if there.part != story.part || there.scope != story.scope {
                return err("une image se déplace dans le même texte : pas du corps à une note, un en-tête ou un pied de page");
            }
            (local_index(&paras, &there.local).ok_or_else(|| lost(&to.to))?, to.at, to.place)
        }
        None if target(&src, &doc, paragraph)?.text.trim() == "\u{FFFC}" => {
            let here = ranked(paragraph, from);
            drop(paras);
            drop(doc);
            redraw(docx, paragraph, index, |host| host.inline())?;
            return Ok(Seat { paragraph: here, index, at, changes: vec![], own: true });
        }
        None if tall => (from, 0, Place::Own),
        None => (from, at, Place::Line),
    };
    let line = flat(&src, run)?;
    let added = run.ancestors().take_while(|n| *n != p).find(|n| RevKind::of(*n).is_some_and(|k| !k.removes()));
    let who = added.map(|n| Signature { date: w_attr(n, "date").unwrap_or_default().to_string(), ..Signature::now(w_attr(n, "author").unwrap_or_default()) });
    let out = xml::splice(&src, vec![(unit(&src, run, 0).0, String::new())])?;
    spot -= usize::from(dest == from && spot > at);
    drop(paras);
    drop(doc);
    docx.set_part(&story.part, out);
    let load = Load { kind: Kind::Image, line: &line, own: &line, tall };
    lay(docx, &ranked(paragraph, dest), spot, place, &load, who.is_some(), who.as_ref().unwrap_or(sig))
}

// ------------------------------------------------- la figure et sa légende

/// Pose la figure et sa légende dans un cadre, juste devant le texte qui coule
/// autour.
#[allow(clippy::too_many_arguments)]
fn frame(docx: &mut Docx, mut seat: Seat, me: &Me, way: Way, to: Option<To>, ask: &Wrap, tracked: bool, sig: &Signature) -> Result<Seat> {
    let (old, to) = {
        let (_, src) = docx.story_src(&me.id)?;
        let doc = xml::parse(&src)?;
        let paras = walk::paragraphs_in(&doc, &Scope::Body);
        if me.block.clone().any(|k| paras.get(k).is_none_or(|p| has_section(p.node))) {
            return err("ce paragraphe porte un saut de section : habiller la figure dans Word");
        }
        let old = Frame::read(frame_of(paras[me.block.start].node));
        let to = to.or_else(|| beside(&paras, &me.block).filter(|k| !me.framed && *k != me.block.end).map(|k| To { id: ranked(&me.id, k), far: false }));
        (old, to)
    };
    if let Some(to) = to {
        let told = move_figure(docx, &me.id, &to.id, false, tracked && !me.framed && to.far, sig)?;
        seat.paragraph = told["paragraph"].as_str().unwrap_or(&me.id).to_string();
        seat.changes = told["changes"].as_array().into_iter().flatten().filter_map(|c| Some(c.as_u64()? as u32)).collect();
    }
    let mut media = nth_figure(docx, &seat.paragraph, seat.index)?.1;
    if media.floats {
        redraw(docx, &seat.paragraph, seat.index, |host| host.inline())?;
        media = nth_figure(docx, &seat.paragraph, seat.index)?.1;
    }
    let block = Me::read(docx, &seat.paragraph, seat.index, &media.at)?.block;
    let new = old.asked(way, ask, me.align, media.cx as f32 / EMU_PT);
    reframe(docx, &block, Some(new))?;
    Ok(seat)
}

/// Points → vingtièmes de point.
fn tw(pt: f32) -> i32 {
    (pt * 20.0).round() as i32
}

/// Ce que dit un cadre, en vingtièmes de point.
#[derive(Clone, Default)]
struct Frame {
    wrap: Option<String>,
    space: (Option<i32>, Option<i32>),
    /// D'où part la mesure (`hAnchor`), et la place : un alignement, ou un nombre.
    h: Option<(String, std::result::Result<String, i32>)>,
    /// Depuis le haut du texte qu'il côtoie.
    y: Option<i32>,
    w: i32,
}

impl Frame {
    fn read(f: Option<Node>) -> Frame {
        let Some(f) = f else { return Frame::default() };
        let num = |name: &str| w_attr(f, name).and_then(|v| v.trim().parse::<i32>().ok());
        let from = w_attr(f, "hAnchor").unwrap_or("page").to_string();
        let at = w_attr(f, "xAlign").map_or(Err(num("x").unwrap_or(0)), |a| Ok(a.to_string()));
        let y = num("y").filter(|_| w_attr(f, "vAnchor") == Some("text"));
        Frame { wrap: w_attr(f, "wrap").map(str::to_string), space: (num("hSpace"), num("vSpace")), h: Some((from, at)), y, w: num("w").unwrap_or(0) }
    }

    fn asked(self, way: Way, ask: &Wrap, align: Side, width: f32) -> Frame {
        let beside = |w: &str| !matches!(w, "notBeside" | "none");
        let wrap = self.wrap.filter(|w| beside(w) == (way == Way::Square)).unwrap_or_else(|| if way == Way::Square { "around" } else { "notBeside" }.to_string());
        let h = ask.align.map(|a| Ok(a.name().to_string())).or(ask.x.map(|x| Err(tw(x)))).map(|at| ("text".to_string(), at));
        Frame {
            wrap: Some(wrap),
            space: (self.space.0.or(Some(tw(AIR.1))), self.space.1.or(Some(tw(AIR.0)))),
            h: h.or(self.h).or_else(|| Some(("text".into(), Ok(align.name().into())))),
            y: ask.y.map(tw).or(self.y),
            w: tw(width),
        }
    }

    fn xml(&self) -> String {
        // Zéro et quelques nombres négatifs sont des codes pour Word.
        let told = |v: i32| if matches!(v, 0 | -4 | -8 | -12 | -16 | -20) { v + 1 } else { v };
        let mut out = format!("<w:framePr w:w=\"{}\"", self.w);
        for (name, v) in [("hSpace", self.space.0), ("vSpace", self.space.1)] {
            if let Some(v) = v {
                let _ = write!(out, " w:{name}=\"{v}\"");
            }
        }
        let (from, at) = self.h.clone().unwrap_or(("text".into(), Ok("left".into())));
        let _ = write!(out, " w:wrap=\"{}\" w:vAnchor=\"text\" w:hAnchor=\"{from}\"", self.wrap.as_deref().unwrap_or("around"));
        let _ = match at {
            Ok(a) => write!(out, " w:xAlign=\"{a}\""),
            Err(x) => write!(out, " w:x=\"{}\"", told(x)),
        };
        let _ = write!(out, " w:y=\"{}\"/>", told(self.y.unwrap_or(1)));
        out
    }
}

/// Donne le cadre `new` aux paragraphes `block` du corps, ou les rend au fil du
/// texte. Jamais suivi.
fn reframe(docx: &mut Docx, block: &Range<usize>, new: Option<Frame>) -> Result<()> {
    let ids: Vec<String> = block.clone().map(|k| format!("p{k}")).collect();
    let mut new = new;
    if let Some(f) = &mut new {
        // Le cadre d'à côté, dit de la même façon, n'en ferait plus qu'un avec lui.
        let (_, src) = docx.story_src(&ids[0])?;
        let doc = xml::parse(&src)?;
        let paras = walk::paragraphs_in(&doc, &Scope::Body);
        let near: Vec<String> = [block.start.checked_sub(1), Some(block.end)].into_iter().flatten().filter_map(|k| Some(Frame::read(Some(frame_of(paras.get(k)?.node)?)).xml())).collect();
        while near.contains(&f.xml()) {
            f.y = Some(f.y.unwrap_or(1) + 1);
        }
    }
    let xml = new.map(|f| f.xml());
    rewrite_paragraphs(docx, &ids, false, &Signature::now(""), |_, kids| set(kids, "framePr", xml.clone()))?;
    Ok(())
}

/// Les paragraphes du cadre où est `paragraph`, s'il est dans un cadre du corps.
fn block_of(docx: &mut Docx, paragraph: &str) -> Result<Option<Range<usize>>> {
    let (story, src) = docx.story_src(paragraph)?;
    if story.scope != Scope::Body || !src.contains("<w:framePr ") {
        return Ok(None);
    }
    let doc = xml::parse(&src)?;
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let k = local_index(&paras, &story.local).ok_or_else(|| lost(paragraph))?;
    Ok(frame_of(paras[k].node).map(|_| framed(&paras, k)))
}

/// Rend au fil du texte ce que tient le cadre où est `paragraph`. Faux : il
/// n'est dans aucun cadre.
pub(crate) fn unframe(docx: &mut Docx, paragraph: &str) -> Result<bool> {
    let Some(block) = block_of(docx, paragraph)? else { return Ok(false) };
    reframe(docx, &block, None)?;
    Ok(true)
}

/// Le cadre où est `paragraph` prend la largeur `width` de son image, en points.
pub(crate) fn fit_frame(docx: &mut Docx, paragraph: &str, width: f32) -> Result<()> {
    let Some(block) = block_of(docx, paragraph)? else { return Ok(()) };
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let edits = block.filter_map(|k| attr_edit(&src, frame_of(paras[k].node)?, "w:w", &tw(width).to_string())).collect();
    let out = xml::splice(&src, edits)?;
    drop(paras);
    drop(doc);
    docx.set_part(&story.part, out);
    Ok(())
}
