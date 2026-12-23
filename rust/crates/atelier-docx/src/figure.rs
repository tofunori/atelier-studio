//! Figures retouchées à la main dans le panneau (Thierry, 2026-11-15) :
//! déplacer une figure et sa légende entre deux paragraphes, changer sa
//! taille par un coin, écrire son texte de remplacement.
//!
//! Déplacer : la figure doit être seule dans son paragraphe ; sa légende
//! (le paragraphe voisin au style de légende, ou qui commence par
//! « Figure N ») la suit. Le geste lui-même, avec ou sans suivi, est dans
//! `moving` ; le modèle reconnaît une figure déplacée en suivi et la présente
//! comme un seul geste ([`pair`]).
//!
//! Word ne suit ni la taille d'une image ni son texte de remplacement :
//! ces deux retouches s'écrivent toujours hors suivi.

use crate::model::{Change, DocModel, Para, Segment};
use crate::moving::{Move, Picked, Thing, attr_edit, move_blocks};
use crate::objects::EMU_PX;
use crate::picture::{EMU_PT, room};
use crate::walk::{self, ParaRef, mark_rev};
use crate::xml::{self, escape_attr, is_w, w_attr, w_child};
use crate::{Docx, Result, Signature, edit, err};
use roxmltree::{Node, NodeId};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::ops::{Range, RangeInclusive};

/// Figure qui se déplace d'un bloc.
#[derive(Serialize, Debug, Clone, PartialEq, Default)]
pub struct FigureBlock {
    /// Paragraphe de légende (juste après, sinon juste avant) qui la suit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
}

// ------------------------------------------------------------- lecture

/// Identifiants des styles de légende du document (« caption » de Word,
/// « Image Caption » de pandoc).
pub(crate) fn caption_styles(styles_xml: Option<&str>) -> HashSet<String> {
    let mut out = HashSet::new();
    let Some(text) = styles_xml else { return out };
    let Ok(doc) = xml::parse(text) else { return out };
    for st in doc.root_element().children().filter(|n| is_w(*n, "style")) {
        let Some(id) = w_attr(st, "styleId") else { continue };
        let name = w_child(st, "name").and_then(|n| w_attr(n, "val")).unwrap_or("").to_lowercase();
        let lid = id.to_lowercase();
        if matches!(name.as_str(), "caption" | "image caption" | "légende" | "legende") || matches!(lid.as_str(), "caption" | "imagecaption" | "lgende" | "légende" | "legende") {
            out.insert(id.to_string());
        }
    }
    out
}

pub(crate) const FIGURE: [&str; 6] = ["figure", "fig.", "fig", "figura", "abbildung", "abb."];

/// Le texte commence-t-il comme une légende (« Figure 3 », « Fig. 2.4 »,
/// « Tableau S1 »), par l'un de ces mots ? Sans style de légende (`strict`),
/// le numéro doit être suivi d'une ponctuation : « Figure 3 montre que… » est
/// une phrase du texte.
pub(crate) fn numbered(text: &str, words: &[&str], strict: bool) -> bool {
    let lower = text.trim_start().to_lowercase();
    words.iter().any(|key| {
        let Some(rest) = lower.strip_prefix(key) else { return false };
        let after = rest.trim_start();
        // « Figures 3 et 4 » : le mot continue.
        if after.len() == rest.len() && !key.ends_with('.') && !rest.starts_with(|c: char| c.is_ascii_digit()) {
            return false;
        }
        let number: String = after.chars().take_while(|c| c.is_alphanumeric() || matches!(c, '.' | '-')).collect();
        if number.chars().count() > 8 || !number.chars().any(|c| c.is_ascii_digit()) {
            return false;
        }
        if !strict {
            return true;
        }
        let tail = after[number.len()..].trim_start();
        number.ends_with(['.', '-']) || tail.is_empty() || tail.starts_with(['.', ':', '–', '—', '-', '|', ')'])
    })
}

fn live(s: &Segment) -> bool {
    !matches!(s.rev, Some("del" | "moveFrom"))
}

/// Paragraphe de figure : `Some(true)` si la figure y est seule,
/// `Some(false)` si sa légende est écrite dans le même paragraphe.
fn figure_kind(p: &Para) -> Option<bool> {
    if !p.segments.iter().any(|s| live(s) && s.media.is_some()) {
        return None;
    }
    let mut other = String::new();
    for s in p.segments.iter().filter(|s| live(s) && s.media.is_none() && s.shape.is_none()) {
        // Une équation, une note : du contenu, pas un blanc.
        other.push_str(if s.kind == "object" { "x" } else { &s.text });
    }
    if other.trim().is_empty() {
        Some(true)
    } else if numbered(&other, &FIGURE, true) {
        Some(false)
    } else {
        None
    }
}

/// Repère les figures du corps qui se déplacent d'un bloc, et leur légende.
pub(crate) fn blocks(paragraphs: &mut [Para], parents: &[Option<NodeId>], captions: &HashSet<String>, changes: &[Change]) {
    let gone_marks: HashSet<u32> = changes.iter().filter(|c| c.kind == "paragraph-del").map(|c| c.id).collect();
    let gone = |p: &Para| p.mark_change.is_some_and(|m| gone_marks.contains(&m));
    let styled = |p: &Para| p.style.as_ref().is_some_and(|s| captions.contains(s));
    let n = paragraphs.len();
    let mut found: Vec<(usize, Option<usize>)> = Vec::new();
    let mut taken: Option<usize> = None;
    for i in 0..n {
        let p = &paragraphs[i];
        if gone(p) {
            continue;
        }
        let Some(alone) = figure_kind(p) else { continue };
        let mut caption = None;
        if alone {
            let near = |j: usize| {
                let q = &paragraphs[j];
                parents.get(j) == parents.get(i) && q.cell == p.cell && !gone(q) && figure_kind(q).is_none() && !q.text.trim().is_empty()
            };
            if i + 1 < n && near(i + 1) && {
                let q = &paragraphs[i + 1];
                (styled(q) && !q.text.trim_start().to_lowercase().starts_with("tab")) || numbered(&q.text, &FIGURE, true)
            } {
                caption = Some(i + 1);
            } else if i > 0 && taken != Some(i - 1) && near(i - 1) && styled(&paragraphs[i - 1]) && numbered(&paragraphs[i - 1].text, &FIGURE, false) {
                caption = Some(i - 1);
            }
        }
        taken = caption.or(taken);
        found.push((i, caption));
    }
    for (i, caption) in found {
        let caption = caption.map(|j| paragraphs[j].id.clone());
        paragraphs[i].figure = Some(FigureBlock { caption });
    }
}

/// Suite de paragraphes entièrement barrés (ou entièrement ajoutés) d'un même
/// geste, avec au moins une figure.
struct Run<'a> {
    removed: bool,
    mark: &'a Change,
    first: usize,
    last: usize,
    rels: Vec<&'a str>,
    lead: Option<&'a Change>,
}

/// Une figure déplacée en suivi : ses suivis, celui qui les représente, et les
/// rangs des paragraphes de l'ancienne place et de la nouvelle.
struct Pair {
    ids: BTreeSet<u32>,
    lead: u32,
    author: String,
    old: RangeInclusive<usize>,
    new: RangeInclusive<usize>,
}

/// Reconnaît les figures déplacées en suivi : un bloc barré et un bloc ajouté
/// par le même auteur, avec la même image. Tient aussi après un passage par
/// Word, qui renumérote les suivis.
fn pairs(paragraphs: &[Para], changes: &[Change]) -> Vec<Pair> {
    let by_id: HashMap<u32, &Change> = changes.iter().map(|c| (c.id, c)).collect();
    let change = |id: Option<u32>| by_id.get(&id?).copied();
    // Barré : tout le paragraphe l'est, par l'auteur de la marque. Ajouté :
    // la marque et les figures sont de lui, et rien n'y est du texte
    // d'origine (un autre a pu y retoucher la légende depuis).
    let whole = |p: &Para| -> Option<(bool, &Change)> {
        let mark = change(p.mark_change)?;
        let removed = match mark.kind.as_str() {
            "paragraph-del" => true,
            "paragraph-ins" => false,
            _ => return None,
        };
        if p.segments.is_empty() {
            return None;
        }
        for s in &p.segments {
            let c = change(s.change)?;
            let his = s.rev == Some(if removed { "del" } else { "ins" }) && c.author == mark.author;
            if !his && (removed || s.media.is_some()) {
                return None;
            }
        }
        Some((removed, mark))
    };
    let mut runs: Vec<Run> = Vec::new();
    for (i, p) in paragraphs.iter().enumerate() {
        let Some((removed, mark)) = whole(p) else { continue };
        let joins = runs.last().is_some_and(|r| r.last + 1 == i && r.removed == removed && r.mark.author == mark.author && r.mark.date == mark.date && paragraphs[r.last].cell == p.cell);
        if !joins {
            runs.push(Run { removed, mark, first: i, last: i, rels: Vec::new(), lead: None });
        }
        let r = runs.last_mut().unwrap();
        r.last = i;
        for s in &p.segments {
            if let Some(rel) = &s.media {
                r.rels.push(rel);
                r.lead = r.lead.or(change(s.change));
            }
        }
    }
    runs.retain(|r| !r.rels.is_empty());
    runs.iter_mut().for_each(|r| r.rels.sort_unstable());
    // Ses suivis dans le bloc. Plus vieux que le geste (une retouche de la
    // légende d'avant), ou d'un autre, ils n'en sont pas.
    let ids = |r: &Run| -> BTreeSet<u32> {
        let since = r.lead.map_or(&r.mark.date, |l| (&l.date).min(&r.mark.date));
        let kind = if r.removed { "del" } else { "ins" };
        let all = paragraphs[r.first..=r.last].iter().flat_map(|p| p.segments.iter().filter(|s| s.rev == Some(kind)).map(|s| s.change).chain([p.mark_change]));
        all.filter_map(change).filter(|c| c.author == r.mark.author && c.date >= *since).map(|c| c.id).collect()
    };
    let alike = |a: &Run, b: &Run| a.mark.author == b.mark.author && a.rels == b.rels;
    let mut out = Vec::new();
    for old in runs.iter().filter(|r| r.removed) {
        let twins: Vec<&Run> = runs.iter().filter(|r| !r.removed && alike(r, old)).collect();
        let [new] = twins[..] else { continue };
        if runs.iter().filter(|r| r.removed && alike(r, old)).count() != 1 {
            continue;
        }
        let ids: BTreeSet<u32> = ids(old).union(&ids(new)).copied().collect();
        // Un identifiant partagé avec une retouche d'ailleurs (LibreOffice
        // en réutilise) : on ne groupe pas, rien ne doit être caché.
        let (old, new_at) = (old.first..=old.last, new.first..=new.last);
        let shared = |p: &Para| p.segments.iter().map(|s| s.change).chain([p.mark_change]).flatten().any(|id| ids.contains(&id));
        if paragraphs.iter().enumerate().any(|(i, p)| !old.contains(&i) && !new_at.contains(&i) && shared(p)) {
            continue;
        }
        let Some(lead) = new.lead.map(|c| c.id) else { continue };
        out.push(Pair { ids, lead, author: new.mark.author.clone(), old, new: new_at });
    }
    out
}

/// Donne le même `group` à tous les suivis d'une figure déplacée.
pub(crate) fn pair(paragraphs: &[Para], changes: &mut [Change]) {
    for p in pairs(paragraphs, changes) {
        changes.iter_mut().filter(|c| p.ids.contains(&c.id)).for_each(|c| c.group = Some(p.lead));
    }
}

/// Donne le même `group` aux deux suivis d'une image passée d'un endroit du
/// texte à un autre : barrée ici, ajoutée là par le même auteur, chaque fois
/// seule dans son suivi.
pub(crate) fn pair_shifted(paragraphs: &[Para], changes: &mut [Change]) {
    // L'image que porte chaque suivi, s'il ne porte qu'elle.
    let mut held: HashMap<u32, Option<&str>> = HashMap::new();
    for p in paragraphs {
        for s in &p.segments {
            if let Some(id) = s.change {
                held.entry(id).and_modify(|h| *h = None).or_insert(s.media.as_deref());
            }
        }
        held.extend(p.mark_change.map(|id| (id, None)));
    }
    held.retain(|_, h| h.is_some());
    let mut same: HashMap<(&str, &str), [Vec<u32>; 2]> = HashMap::new();
    for c in changes.iter().filter(|c| c.group.is_none()) {
        let side = match c.kind.as_str() {
            "ins" => 0,
            "del" => 1,
            _ => continue,
        };
        if let Some(Some(rel)) = held.get(&c.id) {
            same.entry((&c.author, rel)).or_default()[side].push(c.id);
        }
    }
    let twins: Vec<[u32; 2]> = same.values().filter_map(|[new, old]| Some([*new.first()?, *old.first()?]).filter(|_| new.len() + old.len() == 2)).collect();
    for ids in twins {
        changes.iter_mut().filter(|c| ids.contains(&c.id)).for_each(|c| c.group = Some(ids[0]));
    }
}

/// Les suivis du même geste que le suivi `id`, posé par `node`, s'il porte une
/// image passée d'un endroit du texte à un autre.
pub(crate) fn shifted(docx: &mut Docx, node: Node, id: u32) -> Result<Vec<u32>> {
    let image = |n: Node| is_w(n, "drawing") || is_w(n, "pict");
    if !(is_w(node, "ins") || is_w(node, "del")) || !node.descendants().any(image) {
        return Ok(Vec::new());
    }
    let changes = docx.model()?.changes;
    let group = changes.iter().find(|c| c.id == id).and_then(|c| c.group);
    Ok(changes.iter().filter(|c| group.is_some() && c.group == group).map(|c| c.id).collect())
}

/// Les figures déplacées en suivi, avec leurs paragraphes dans le corps.
pub(crate) fn moves<'a, 'i>(model: &DocModel, paras: &[ParaRef<'a, 'i>]) -> Vec<Move<'a, 'i>> {
    let nodes = |r: RangeInclusive<usize>| paras.get(r).map(|p| p.iter().map(|p| p.node).collect());
    pairs(&model.paragraphs, &model.changes).into_iter().filter_map(|p| Some(Move { ids: p.ids, lead: p.lead, author: p.author, old: nodes(p.old)?, new: nodes(p.new)? })).collect()
}

/// Le suivi `node` peut-il être d'une figure déplacée ? Contrôle rapide,
/// avant de lire tout le modèle : il est dans un paragraphe à marque suivie,
/// près d'un dessin.
pub(crate) fn near_drawing(node: Node) -> bool {
    let Some(p) = node.ancestors().find(|a| is_w(*a, "p")) else { return false };
    let marked = |q: &Node| is_w(*q, "p") && mark_rev(*q).is_some();
    let drawn = |q: Node| q.descendants().any(|n| is_w(n, "drawing") || is_w(n, "pict") || is_w(n, "object"));
    marked(&p)
        && (drawn(p)
            || p.next_siblings().skip(1).filter(|n| n.is_element()).take_while(marked).any(drawn)
            || p.prev_siblings().skip(1).filter(|n| n.is_element()).take_while(marked).any(drawn))
}

/// Déplace la figure du paragraphe `paragraph` du corps, avec sa légende,
/// devant le paragraphe `to` (ou juste `after` lui).
pub fn move_figure(docx: &mut Docx, paragraph: &str, to: &str, after: bool, tracked: bool, sig: &Signature) -> Result<Value> {
    move_blocks(docx, Thing::Figure, paragraph, to, after, tracked, sig, |model, paras, at, _| {
        let Some(block) = model.paragraphs.get(at).and_then(|p| p.figure.as_ref()) else {
            return err("cette figure ne se déplace pas d'un bloc : elle doit être seule dans son paragraphe (sa légende juste dessous). Dans une ligne de texte, la couper-coller dans Word");
        };
        let caption = block.caption.as_deref().and_then(|c| c.strip_prefix('p')?.parse::<usize>().ok()).filter(|c| *c < paras.len() && c.abs_diff(at) == 1).unwrap_or(at);
        let first = at.min(caption);
        Ok(Picked { nodes: paras[first..=at.max(caption)].iter().map(|p| p.node).collect(), main: at - first })
    })
}

// ------------------------------------------- taille, texte de remplacement

/// Le dessin (`w:drawing`, `w:pict`) de la `index`-ième figure non barrée
/// du paragraphe, comptée comme `replace_image`.
fn nth_drawing<'a, 'i>(src: &str, doc: &'a roxmltree::Document<'i>, paragraph: &str, index: usize) -> Result<Node<'a, 'i>> {
    let t = edit::target(src, doc, paragraph)?;
    let figures: Vec<&walk::Media> = t.inline.pieces.iter().zip(&t.spans).filter(|(_, sp)| sp.is_some()).filter_map(|(p, _)| p.media.as_ref()).collect();
    let Some(m) = figures.get(index) else {
        return err(format!("pas de figure {} dans {paragraph}", index + 1));
    };
    doc.descendants().find(|n| n.is_element() && n.range() == m.at).ok_or_else(|| crate::DocxError("figure introuvable dans le document".into()))
}

/// Donne à la `index`-ième figure du paragraphe la largeur `width` (pixels
/// à 96 ppp), proportions gardées, sans dépasser la place qu'elle a (sa colonne,
/// sa cellule), à moins de la dépasser déjà.
pub fn resize(docx: &mut Docx, paragraph: &str, index: usize, width: u32) -> Result<Value> {
    let (story, src) = docx.story_src(paragraph)?;
    let max = (room(docx, paragraph)?.0 * EMU_PT) as u64;
    let doc = xml::parse(&src)?;
    let node = nth_drawing(&src, &doc, paragraph, index)?;
    let num = |n: Node, a: &str| n.attribute(a).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
    let Some(ext) = node.descendants().find(|n| n.is_element() && n.tag_name().name() == "extent") else {
        return err("cette image vient d'un ancien Word (dessin VML) : changer sa taille dans Word");
    };
    let (cx, cy) = (num(ext, "cx"), num(ext, "cy"));
    if cx == 0 || cy == 0 {
        return err("taille de la figure illisible : la changer dans Word");
    }
    let floor = 24 * EMU_PX;
    let new_cx = (width as u64 * EMU_PX).clamp(floor, max.max(cx).max(floor));
    let scale = |v: u64| ((v as u128 * new_cx as u128 / cx as u128) as u64).max(1);
    let mut edits: Vec<(Range<usize>, String)> = Vec::new();
    let set = |n: Node, edits: &mut Vec<(Range<usize>, String)>| {
        edits.extend(attr_edit(&src, n, "cx", &scale(num(n, "cx")).to_string()));
        edits.extend(attr_edit(&src, n, "cy", &scale(num(n, "cy")).to_string()));
    };
    set(ext, &mut edits);
    // Taille de l'image dans son cadre (pic:spPr/a:xfrm/a:ext).
    for n in node.descendants().filter(|n| n.is_element() && n.tag_name().name() == "ext" && n.attribute("cx").is_some()) {
        if n.parent().is_some_and(|x| x.tag_name().name() == "xfrm" && x.parent().is_some_and(|s| s.tag_name().name() == "spPr")) {
            set(n, &mut edits);
        }
    }
    let out = xml::splice(&src, edits)?;
    drop(doc);
    docx.set_part(&story.part, out);
    Ok(json!({"tracked": false, "width": new_cx / EMU_PX, "height": scale(cy) / EMU_PX}))
}

/// Écrit le texte de remplacement de la `index`-ième figure du paragraphe.
pub fn set_alt(docx: &mut Docx, paragraph: &str, index: usize, alt: &str) -> Result<Value> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let node = nth_drawing(&src, &doc, paragraph, index)?;
    let Some(pr) = node.descendants().find(|n| n.is_element() && n.tag_name().name() == "docPr") else {
        return err("cette image vient d'un ancien Word (dessin VML) : écrire son texte de remplacement dans Word");
    };
    let Some(e) = attr_edit(&src, pr, "descr", &escape_attr(alt.trim())) else {
        return err("texte de remplacement illisible : le changer dans Word");
    };
    let out = xml::splice(&src, vec![e])?;
    drop(doc);
    docx.set_part(&story.part, out);
    Ok(json!({"tracked": false}))
}
