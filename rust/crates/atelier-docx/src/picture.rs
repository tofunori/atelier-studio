//! Images posées dans le texte : un fichier du projet, un fichier déposé dans
//! la page, une image collée. Chacune prend sa vraie taille, d'après sa
//! densité, sans dépasser la place qu'elle a. Elle va dans la ligne, ou seule
//! dans un paragraphe pareil à celui des autres figures du document. Une image
//! se déplace aussi entre deux mots, ou hors de sa ligne.

use crate::edit::{self, END, fresh_para_id, next_ids, target};
use crate::erase::neighbour;
use crate::format::{Child, PPR_ORDER, ParaProps, apply_para, children_of, ordered, rewrite_paragraphs, set_style};
use crate::layout::{page_of, twips};
use crate::math::View;
use crate::model::{Sheet, flush_tables};
use crate::moving::{attr_edit, own_runs};
use crate::objects::{EMU_PX, max_docpr, nth_figure, picture_run, sniff};
use crate::story::{Scope, local_index, parse_ref, ranked};
use crate::structure::{has_section, mark_struck, marker, open_at, own_mark, reads};
use crate::tables::{Frame, cell_of};
use crate::walk::{self, RevKind};
use crate::xml::{self, is_w, w_attr, w_child, w_in};
use crate::{DOCUMENT, Docx, DocxError, Result, Signature, err};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use roxmltree::Node;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;

/// Points → EMU.
pub(crate) const EMU_PT: f32 = 12_700.0;
/// Plus haute que cela, en points, une image ne tient pas dans une ligne.
const TALL: f32 = 36.0;
/// Ce que laisse sous elle l'image la plus haute, pour sa légende, en points.
const CAPTION: f32 = 48.0;

/// Une image à poser : ses octets (`data`, en base64) et le nom du fichier
/// d'où elle vient, s'il est connu. Un fichier du projet peut n'être cité que
/// par son chemin (`path`) : [`fill`] en charge les octets.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Picture {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub alt: String,
    #[serde(default, rename = "data", deserialize_with = "octets")]
    pub bytes: Option<Arc<Vec<u8>>>,
}

fn octets<'de, D: Deserializer<'de>>(from: D) -> std::result::Result<Option<Arc<Vec<u8>>>, D::Error> {
    let Some(text) = Option::<String>::deserialize(from)? else { return Ok(None) };
    BASE64.decode(text).map(|b| Some(Arc::new(b))).map_err(serde::de::Error::custom)
}

/// Charge les images qu'une retouche (JSON brut, lots compris) ne cite que par
/// leur chemin : `read` le valide (dans le projet) et rend ses octets. Le moteur
/// ne lit jamais le disque seul, et le journal de la séance rejoue la retouche
/// telle quelle, même si le fichier a changé depuis.
pub fn fill(raw: &mut Value, read: &mut dyn FnMut(&str) -> Result<Vec<u8>>) -> Result<()> {
    let list = match raw.get("op").and_then(Value::as_str) {
        Some("insert_image" | "replace_image") => std::slice::from_mut(raw),
        Some("insert_images") => raw["images"].as_array_mut().map_or(&mut [][..], |v| v),
        Some("batch") => return raw["ops"].as_array_mut().into_iter().flatten().try_for_each(|op| fill(op, read)),
        _ => return Ok(()),
    };
    for picture in list.iter_mut().filter(|p| p.get("data").is_none()) {
        let Some(path) = picture.get("path").and_then(Value::as_str) else { continue };
        picture["data"] = BASE64.encode(read(path)?).into();
    }
    Ok(())
}

/// Où va une image : dans la ligne, au curseur ; seule dans son paragraphe ;
/// ou, `Auto`, seule si elle est haute et que le curseur est au bord d'un
/// texte, dans la ligne sinon.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    #[default]
    Line,
    Own,
    Auto,
}

/// Une image en place : son paragraphe, son rang parmi les images de ce
/// paragraphe, et sa position dans son texte.
#[derive(Debug, Clone, Serialize)]
pub struct Seat {
    pub paragraph: String,
    pub index: usize,
    pub at: usize,
    pub changes: Vec<u32>,
    /// Seule dans son paragraphe, par choix de [`Place`].
    #[serde(skip)]
    own: bool,
}

/// Une image ajoutée au document : sa relation, et sa place.
#[derive(Debug, Clone, Serialize)]
pub struct Added {
    pub id: String,
    #[serde(flatten)]
    pub seat: Seat,
}

fn lost(paragraph: &str) -> DocxError {
    DocxError(format!("paragraphe {paragraph} introuvable"))
}

// ------------------------------------------------------------ taille

/// Points par pouce que dit le fichier, en largeur et en hauteur.
fn density(b: &[u8]) -> Option<(f32, f32)> {
    let be16 = |i: usize| b.get(i..i + 2).map(|s| u16::from_be_bytes([s[0], s[1]]));
    let be32 = |i: usize| b.get(i..i + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]));
    let (x, y) = if b.starts_with(b"\x89PNG") {
        // Le bloc pHYs, avant les pixels, compte en points par mètre.
        let mut i = 8;
        loop {
            match b.get(i + 4..i + 8)? {
                b"pHYs" if b.get(i + 16) == Some(&1) => break (be32(i + 8)? as f32 * 0.0254, be32(i + 12)? as f32 * 0.0254),
                b"pHYs" | b"IDAT" | b"IEND" => return None,
                _ => i = i.checked_add(be32(i)? as usize)?.checked_add(12)?,
            }
        }
    } else if b.starts_with(&[0xFF, 0xD8]) {
        // L'en-tête JFIF compte en points par pouce, ou par centimètre.
        let mut i = 2;
        loop {
            match b.get(i..i + 2)? {
                [0xFF, 0xDA] => return None,
                [0xFF, 0xE0] if b.get(i + 4..i + 9) == Some(b"JFIF\0") => {
                    let unit = match b.get(i + 11)? {
                        1 => 1.0,
                        2 => 2.54,
                        _ => return None,
                    };
                    break (f32::from(be16(i + 12)?) * unit, f32::from(be16(i + 14)?) * unit);
                }
                [0xFF, _] => i += 2 + usize::from(be16(i + 2)?),
                _ => return None,
            }
        }
    } else {
        return None;
    };
    let told = |v: f32| (20.0..=4800.0).contains(&v);
    (told(x) && told(y)).then_some((x, y))
}

/// Vraie taille d'une image, en points : 96 par pouce si le fichier n'en dit
/// rien de croyable, comme Word.
fn natural(bytes: &[u8]) -> Result<(f32, f32)> {
    let Some((_, w, h)) = sniff(bytes) else { return err("format d'image non pris en charge : PNG, JPEG ou GIF") };
    if w == 0 || h == 0 {
        return err("image vide");
    }
    let (x, y) = density(bytes).unwrap_or((96.0, 96.0));
    Ok((w as f32 / x * 72.0, h as f32 / y * 72.0))
}

/// `size` ramenée dans `room`, proportions gardées.
fn fit(size: (f32, f32), room: (f32, f32)) -> (f32, f32) {
    let k = (room.0 / size.0).min(room.1 / size.1).min(1.0);
    (size.0 * k, size.1 * k)
}

fn emu(size: (f32, f32)) -> (u64, u64) {
    let of = |pt: f32| ((pt * EMU_PT).round() as u64).max(EMU_PX);
    (of(size.0), of(size.1))
}

/// La place qu'a une image dans ce paragraphe, en points : la colonne de texte
/// de sa section ou l'intérieur de sa cellule, et la hauteur de la page, moins
/// celle d'une légende.
pub(crate) fn room(docx: &mut Docx, paragraph: &str) -> Result<(f32, f32)> {
    let sheet = docx.sheet()?;
    let flush = flush_tables(docx)?;
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let p = local_index(&paras, &story.local).map(|k| paras[k].node).ok_or_else(|| lost(paragraph))?;
    let (width, height) = if story.part == DOCUMENT {
        column(section_of(p), &sheet)
    } else {
        // Une note ou un en-tête : la dernière section du corps.
        let doc = xml::parse(docx.document_xml())?;
        column(w_child(doc.root_element(), "body").and_then(|b| b.last_element_child()).filter(|n| is_w(*n, "sectPr")), &sheet)
    };
    let cell = crate::tables::room(p, &Frame { styles: &sheet.tables, captions: &sheet.captions, text: width, flush });
    Ok((cell.unwrap_or(width).max(TALL), (height - CAPTION).max(TALL)))
}

/// La section où est `p` : la première dont le saut vient après lui.
fn section_of<'a, 'i>(p: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let block = p.ancestors().find(|n| n.parent().is_some_and(|b| is_w(b, "body")))?;
    block.next_siblings().find_map(|n| if is_w(n, "sectPr") { Some(n) } else { w_in(w_child(n, "pPr"), "sectPr") })
}

/// Largeur d'une colonne de texte de cette section, et hauteur de son texte.
fn column(sect: Option<Node>, sheet: &Sheet) -> (f32, f32) {
    let Some(sect) = sect else { return (468.0, 648.0) };
    let page = page_of(sect, &sheet.styles);
    let cols = w_child(sect, "cols");
    let n = cols.and_then(|c| w_attr(c, "num")).and_then(|v| v.parse::<f32>().ok()).unwrap_or(1.0).max(1.0);
    let gap = cols.and_then(|c| twips(c, "space")).unwrap_or(36.0);
    ((page.width - page.left - page.right - gap * (n - 1.0)) / n, page.height - page.top - page.bottom)
}

// ------------------------------------------------------------- pose

/// Pose l'image à la position `at` du paragraphe.
#[allow(clippy::too_many_arguments)]
pub fn insert(docx: &mut Docx, paragraph: &str, at: usize, place: Place, picture: &Picture, tracked: bool, sig: &Signature) -> Result<Added> {
    let (run, id, tall) = write(docx, paragraph, picture, None)?;
    Ok(Added { id, seat: lay(docx, paragraph, at, place, tall, &run, tracked, sig)? })
}

/// Pose plusieurs images d'un geste, l'une après l'autre : dans la ligne, ou
/// chacune dans son paragraphe, comme la première.
pub fn insert_all(docx: &mut Docx, paragraph: &str, at: usize, place: Place, pictures: &[Picture], tracked: bool, sig: &Signature) -> Result<Vec<Added>> {
    let mut out: Vec<Added> = Vec::with_capacity(pictures.len());
    for picture in pictures {
        let added = match out.last().map(|a| &a.seat) {
            None => insert(docx, paragraph, at, place, picture, tracked, sig)?,
            Some(last) => insert(docx, &last.paragraph, last.at + 1, if last.own { Place::Own } else { Place::Line }, picture, tracked, sig)?,
        };
        out.push(added);
    }
    Ok(out)
}

/// Remplace la `index`-ième figure du paragraphe par l'image, à la même place
/// et à la même largeur (hauteur d'après ses proportions). En suivi, l'ancienne
/// est barrée et la nouvelle ajoutée juste après, comme Word quand on colle une
/// figure par-dessus une autre. Sans texte de remplacement, elle reprend celui
/// de l'ancienne.
pub fn replace(docx: &mut Docx, paragraph: &str, index: usize, picture: &Picture, tracked: bool, sig: &Signature) -> Result<Added> {
    let (at, old) = nth_figure(docx, paragraph, index)?;
    let picture = Picture { alt: if picture.alt.is_empty() { old.descr.clone() } else { picture.alt.clone() }, ..picture.clone() };
    let (run, id, _) = write(docx, paragraph, &picture, (old.cx > 0).then_some((old.cx as f32 / EMU_PT, old.cy as f32 / EMU_PT)))?;
    let changes = edit::replace_raw(docx, paragraph, at, at + 1, &run, tracked, sig)?.changes;
    Ok(Added { id, seat: Seat { paragraph: paragraph.to_string(), index, at, changes, own: false } })
}

/// Met les octets de l'image dans le paquet et rend son run, sa relation, et si
/// elle est trop haute pour une ligne de texte. `old` : la taille, en points, de
/// celle qu'elle remplace.
fn write(docx: &mut Docx, paragraph: &str, picture: &Picture, old: Option<(f32, f32)>) -> Result<(String, String, bool)> {
    let Some(bytes) = &picture.bytes else { return err("figure non chargée") };
    let own = natural(bytes)?;
    let (wide, high) = room(docx, paragraph)?;
    let size = match old {
        Some((w, h)) => fit((w, own.1 * w / own.0), (wide, high.max(h))),
        None => fit(own, (wide, high)),
    };
    let name = std::path::Path::new(&picture.path).file_name().and_then(|n| n.to_str()).unwrap_or_default();
    let descr = if picture.alt.trim().is_empty() { name } else { picture.alt.trim() };
    let (run, id) = picture_run(docx, &parse_ref(paragraph)?.part, bytes.clone(), descr, emu(size))?;
    Ok((run, id, size.1 > TALL))
}

/// Pose le run d'une image à la position `at` du paragraphe ; `tall` : elle est
/// trop haute pour une ligne de texte.
#[allow(clippy::too_many_arguments)]
fn lay(docx: &mut Docx, paragraph: &str, at: usize, place: Place, tall: bool, run: &str, tracked: bool, sig: &Signature) -> Result<Seat> {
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
        Place::Auto => tall && (at == 0 || at >= len),
    };
    if !own {
        let index = t.inline.pieces.iter().zip(&t.spans).filter(|(p, span)| p.media.is_some() && span.is_some_and(|(s, _)| s < at)).count();
        drop(doc);
        let changes = edit::insert_raw(docx, &here, at, run, tracked, sig)?.changes;
        return Ok(Seat { paragraph: here, index, at, changes, own });
    }
    // Une ligne vide la reçoit, ou une ligne dont tout le texte est barré.
    if len == 0 && (t.inline.pieces.is_empty() || !mark_struck(p)) {
        drop(doc);
        return into_empty(docx, &here, run, false, tracked, sig);
    }
    // Le paragraphe s'ouvre au milieu de son texte, et à sa fin devant un saut de
    // section, qui reste derrière l'image. En suivi, une Entrée sépare l'image de
    // ce qu'elle suit : refusée, elle rend la ligne d'avant telle quelle.
    let before = at == 0 && len > 0;
    if if before { tracked && !reads(p, Some(View::Before)) } else { at < len || tracked || has_section(p) } {
        drop(doc);
        let (second, mark) = open_at(docx, &here, if at < len { at } else { END }, tracked, sig)?;
        let mut seat = match (before, at < len) {
            (true, _) => into_empty(docx, &here, run, true, tracked, sig)?,
            (_, true) => lay(docx, &second, 0, Place::Own, tall, run, tracked, sig)?,
            _ => into_empty(docx, &second, run, true, tracked, sig)?,
        };
        seat.changes.splice(0..0, mark);
        return Ok(seat);
    }
    // Un paragraphe neuf, devant ou derrière celui-ci.
    let sheet = docx.sheet()?;
    let mut props = apart(&sheet, &src, p, story.scope == Scope::Body)?;
    let mut body = run.to_string();
    let mut changes = Vec::new();
    if tracked {
        changes = next_ids(docx, 2)?;
        props.push(("rPr".into(), format!("<w:rPr>{}</w:rPr>", marker("ins", changes[0], sig)), true));
        body = format!("<w:ins {}>{run}</w:ins>", edit::rev_attrs(changes[1], sig));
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

/// Pose le run d'une image dans un paragraphe vide, qui prend l'allure de ceux
/// des autres figures. S'il n'a pas été ouvert pour elle (`opened`), un titre,
/// une puce ou un alignement choisi reste ce qu'il est.
fn into_empty(docx: &mut Docx, paragraph: &str, run: &str, opened: bool, tracked: bool, sig: &Signature) -> Result<Seat> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let p = target(&src, &doc, paragraph)?.node_in(&doc)?;
    let sheet = docx.sheet()?;
    let chosen = matches!(sheet.paragraph(p).align.as_deref(), Some("center" | "right")) || sheet.styles.numbering(p).is_some() || is_titled(p, &sheet);
    let body = story.scope == Scope::Body;
    let props = if opened || !chosen && body && cell_of(p).is_none() { Some(apart(&sheet, &src, p, body)?) } else { None };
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
    changes.extend(edit::insert_raw(docx, paragraph, 0, run, tracked, sig)?.changes);
    Ok(Seat { paragraph: paragraph.to_string(), index: 0, at: 0, changes, own: true })
}

/// Propriétés du paragraphe d'une image seule à côté de `p`. Dans le corps :
/// celles de l'image seule la plus proche, sinon le style du texte, centré et
/// sans retrait. Ailleurs (une cellule, une note, un en-tête) : celles de `p`.
fn apart(sheet: &Sheet, src: &str, p: Node, body: bool) -> Result<Vec<Child>> {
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
    let seen = |(_, n): &(usize, Node)| is_figure(*n, sheet);
    let before = p.prev_siblings().skip(1).filter(|n| n.is_element()).enumerate().find(seen);
    let after = p.next_siblings().skip(1).filter(|n| n.is_element()).enumerate().find(seen);
    if let Some((_, n)) = if near(after) < near(before) { after } else { before } {
        return like(n);
    }
    let style = style_of(p).filter(|_| !is_titled(p, sheet));
    let mut kids = Vec::new();
    if let Some(s) = style {
        set_style(&mut kids, Some(s));
    }
    // Un interligne exact couperait l'image à la hauteur d'une ligne.
    let exact = sheet.styles.received(style, Default::default(), None).line_exact.is_some();
    let props = ParaProps { align: Some("center".into()), left: Some(0.0), right: Some(0.0), first: Some(0.0), line: exact.then_some(1.0), ..Default::default() };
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

/// Un paragraphe où une image en ligne est seule, sans être un titre ni une
/// légende.
fn is_figure(p: Node, sheet: &Sheet) -> bool {
    if !is_w(p, "p") || is_titled(p, sheet) {
        return false;
    }
    let mut seen = false;
    for r in own_runs(p) {
        if r.ancestors().skip(1).take_while(|a| *a != p).any(|a| RevKind::of(a).is_some_and(RevKind::removes)) {
            continue;
        }
        for c in r.children().filter(|c| c.is_element()) {
            if is_w(c, "t") && !c.text().unwrap_or_default().trim().is_empty() {
                return false;
            }
            seen |= is_w(c, "drawing") && c.descendants().any(|n| n.tag_name().name() == "inline") && c.descendants().any(|n| n.tag_name().name() == "blip");
        }
    }
    seen
}

/// L'image de ce paragraphe y est-elle seule ?
fn alone(docx: &mut Docx, paragraph: &str) -> Result<bool> {
    let (_, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    Ok(target(&src, &doc, paragraph)?.text.chars().count() == 1)
}

// ------------------------------------------------------ déplacement

/// Une image à un autre endroit du texte.
#[derive(Clone, Debug, Deserialize)]
pub struct Shift {
    /// Le paragraphe d'arrivée et la position dans son texte, l'image encore à
    /// sa place.
    pub to: String,
    pub at: usize,
    #[serde(default)]
    pub place: Place,
    /// L'original reste où il est.
    #[serde(default)]
    pub copy: bool,
}

/// Porte la `index`-ième image du paragraphe à un autre endroit du même texte.
/// En suivi, l'ancienne place est barrée et la nouvelle ajoutée, comme un
/// couper-coller dans Word : le modèle y reconnaît un seul geste.
pub fn shift(docx: &mut Docx, paragraph: &str, index: usize, to: &Shift, tracked: bool, sig: &Signature) -> Result<Value> {
    let (from, media) = nth_figure(docx, paragraph, index)?;
    let (story, src) = docx.story_src(paragraph)?;
    let there = parse_ref(&to.to)?;
    if there.part != story.part {
        return err("une image se déplace dans le même texte : pas du corps à une note, un en-tête ou un pied de page");
    }
    let doc = xml::parse(&src)?;
    let same = there.scope == story.scope && {
        let paras = walk::paragraphs_in(&doc, &story.scope);
        local_index(&paras, &there.local) == local_index(&paras, &story.local)
    };
    let still = same && !to.copy && (to.at == from || to.at == from + 1);
    if still && (to.place == Place::Line || alone(docx, paragraph)?) {
        return Ok(json!({"moved": false, "paragraph": paragraph, "index": index, "at": from, "changes": []}));
    }
    let run = doc.descendants().find(|n| n.range() == media.at).and_then(|n| n.ancestors().find(|a| is_w(*a, "r"))).ok_or_else(|| DocxError("figure introuvable dans le document".into()))?;
    // Chaque dessin a son numéro.
    let mut next = max_docpr(docx)?;
    let mut edits = Vec::new();
    for n in run.descendants().filter(|n| n.tag_name().name() == "docPr") {
        next += 1;
        edits.extend(attr_edit(&src, n, "id", &next.to_string()).map(|(r, v)| (r.start - run.range().start..r.end - run.range().start, v)));
    }
    let moved = xml::splice(&src[run.range()], edits)?;
    drop(doc);
    let mut changes = Vec::new();
    let mut at = to.at;
    if !to.copy {
        changes = edit::replace_range(docx, paragraph, from, from + 1, "", tracked, sig)?.changes;
        at -= usize::from(same && at > from);
    }
    let tall = media.cy as f32 / EMU_PT > TALL;
    let seat = lay(docx, &to.to, at, to.place, tall, &moved, tracked, sig)?;
    changes.extend(&seat.changes);
    Ok(json!({"moved": true, "paragraph": seat.paragraph, "index": seat.index, "at": seat.at, "changes": changes}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(w: u32, h: u32, phys: Option<(u32, u8)>) -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n".to_vec();
        let mut chunk = |kind: &[u8], data: &[u8]| {
            b.extend((data.len() as u32).to_be_bytes());
            b.extend(kind);
            b.extend(data);
            b.extend([0; 4]);
        };
        chunk(b"IHDR", &[&w.to_be_bytes()[..], &h.to_be_bytes(), &[8, 6, 0, 0, 0]].concat());
        chunk(b"sRGB", &[0]);
        if let Some((per, unit)) = phys {
            chunk(b"pHYs", &[&per.to_be_bytes()[..], &per.to_be_bytes(), &[unit]].concat());
        }
        chunk(b"IDAT", &[]);
        b
    }

    fn jpeg(unit: u8, dots: u16) -> Vec<u8> {
        let [a, b] = dots.to_be_bytes();
        let mut out = vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 16, b'J', b'F', b'I', b'F', 0, 1, 1, unit, a, b, a, b, 0, 0];
        // 600 × 300 pixels.
        out.extend([0xFF, 0xC0, 0, 11, 8, 1, 0x2C, 2, 0x58, 3, 0, 0, 0]);
        out
    }

    fn whole((w, h): (f32, f32)) -> (i32, i32) {
        (w.round() as i32, h.round() as i32)
    }

    fn size(bytes: &[u8]) -> (i32, i32) {
        whole(natural(bytes).unwrap())
    }

    #[test]
    fn une_image_a_la_taille_que_dit_sa_densite() {
        assert_eq!(size(&png(960, 480, None)), (720, 360), "96 par pouce, faute de mieux");
        // Capture d'un écran Retina (144 par pouce), figure de matplotlib (300).
        assert_eq!(size(&png(960, 480, Some((5669, 1)))), (480, 240));
        assert_eq!(size(&png(1500, 900, Some((11811, 1)))), (360, 216));
        assert_eq!(size(&png(960, 480, Some((5669, 0)))), (720, 360), "un rapport d'aspect n'est pas une densité");
        assert_eq!(size(&png(960, 480, Some((1, 1)))), (720, 360), "une densité absurde ne compte pas");
        assert_eq!(size(&jpeg(1, 300)), (144, 72));
        assert_eq!(size(&jpeg(2, 118)), (144, 72), "par centimètre");
        assert_eq!(size(&jpeg(0, 1)), (450, 225));
        assert!(natural(b"%PDF-1.7").is_err());
    }

    #[test]
    fn une_image_tient_dans_sa_place() {
        let page = (468.0, 600.0);
        assert_eq!(whole(fit((720.0, 360.0), page)), (468, 234));
        assert_eq!(whole(fit((300.0, 1200.0), page)), (150, 600));
        assert_eq!(whole(fit((100.0, 50.0), page)), (100, 50), "jamais agrandie");
    }
}
