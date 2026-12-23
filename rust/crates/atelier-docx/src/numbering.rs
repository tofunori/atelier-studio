//! Écrire dans `word/numbering.xml` : une liste neuve, une liste copiée dans
//! un autre format, une liste qui repart de 1. Les formats et les retraits
//! sont ceux que Word propose dans ses menus.

use crate::format::{Child, PPR_ORDER, RPR_ORDER, attr, attrs, children_of, merge, ordered, raw, set, val};
use crate::lists::{LEVELS, ListFormat};
use crate::xml::{self, is_w, w_attr, w_child};
use crate::{Docx, DocxError, NUMBERING, Result};
use roxmltree::Node;
use std::collections::{BTreeMap, BTreeSet};

/// Ordre des enfants de `w:lvl` (CT_Lvl).
const LVL_ORDER: &[&str] = &["start", "numFmt", "lvlRestart", "pStyle", "isLgl", "suff", "lvlText", "lvlPicBulletId", "legacy", "lvlJc", "pPr", "rPr"];

/// Les niveaux d'une liste à changer.
pub(crate) type Levels = BTreeSet<u8>;

/// Une liste neuve au format `f`. Ses niveaux du dessous suivent l'ordre de
/// Word : • ○ ▪, ou 1. a. i. Des puces n'ont rien à compter : une liste du
/// document au même format ressert.
pub(crate) fn create(docx: &mut Docx, f: ListFormat) -> Result<u32> {
    if f.bullet() && let Some(id) = docx.sheet()?.styles().lists.shared(f) {
        return Ok(id);
    }
    let below = |k: usize| match k {
        k if f.whole() || k == 0 => f,
        _ if f.bullet() => [ListFormat::Disc, ListFormat::Circle, ListFormat::Square][k % 3],
        _ => ListFormat::Outline,
    };
    add(docx, |src, _, definition| {
        let levels: String = (0..LEVELS).map(|k| level_xml(k, below(k), 1)).collect();
        Ok(definition_xml(src, definition, "", if f.whole() { "multilevel" } else { "hybridMultilevel" }, &levels))
    })
}

/// Une copie de la liste `id`, ses niveaux `levels` au format `f` (tous, pour
/// un format de toute la liste). Elle part du même numéro qu'elle.
pub(crate) fn copy(docx: &mut Docx, id: u32, levels: &Levels, f: ListFormat) -> Result<u32> {
    add(docx, |src, root, definition| {
        let from = Written::read(root, id).ok_or_else(|| missing(id))?;
        let open = xml::open_tag(src, root);
        let mut out = String::new();
        for k in 0..LEVELS {
            let own = from.levels[k].map(|n| children_of(&open, &src[n.range()])).transpose()?.map(|(kids, _)| kids);
            let start = from.starts[k].or_else(|| val(own.as_ref()?, "start")?.trim().parse().ok()).unwrap_or(1);
            let change = f.whole() || levels.contains(&(k as u8));
            out.push_str(&match own {
                Some(kids) if change && !f.whole() => recast(&open, kids, k, f, Some(start))?,
                // Tel quel, dans son ordre : un format libre s'écrit hors de `w:`.
                Some(kids) if !change => {
                    let kept: String = kids.into_iter().filter(|(name, _, w)| !(*w && matches!(name.as_str(), "start" | "pStyle"))).map(|k| k.1).collect();
                    level_of(k, format!("<w:start w:val=\"{start}\"/>{kept}"))
                }
                _ if change => level_xml(k, f, start),
                _ => continue,
            });
        }
        // Ses autres réglages (reprise à chaque section) la suivent.
        let kept: String = attrs(xml::start_tag(src, from.definition)).into_iter().filter(|(n, _)| *n != "w:abstractNumId").map(|(n, v)| format!(" {n}=\"{}\"", v.replace('"', "&quot;"))).collect();
        let kind = w_child(from.definition, "multiLevelType").and_then(|n| w_attr(n, "val")).unwrap_or("hybridMultilevel");
        Ok(definition_xml(src, definition, &kept, if f.whole() { "multilevel" } else { kind }, &out))
    })
}

/// Change la liste `id` sur place : tout ce qu'elle numérote suit, comme les
/// titres d'un même style.
pub(crate) fn change(docx: &mut Docx, id: u32, levels: &Levels, f: ListFormat) -> Result<()> {
    let src = docx.part(NUMBERING)?.ok_or_else(|| missing(id))?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let root = doc.root_element();
    let open = xml::open_tag(&src, root);
    let list = Written::read(root, id).ok_or_else(|| missing(id))?;
    let mut edits = Vec::new();
    for (k, n) in list.levels.iter().enumerate().filter(|(k, _)| f.whole() || levels.contains(&(*k as u8))) {
        let Some(n) = n else { continue };
        let (kids, _) = children_of(&open, &src[n.range()])?;
        edits.push((n.range(), recast(&open, kids, k, f, None)?));
    }
    drop(doc);
    let out = xml::splice(&src, edits)?;
    docx.set_part(NUMBERING, out);
    Ok(())
}

/// La même liste que `id`, dont le niveau `level` repart de 1. Elle compte
/// avec elle : les niveaux du dessus continuent.
pub(crate) fn restarted(docx: &mut Docx, id: u32, level: u8) -> Result<u32> {
    let src = docx.part(NUMBERING)?.ok_or_else(|| missing(id))?;
    let doc = xml::parse(&src)?;
    let num = Written::read(doc.root_element(), id).ok_or_else(|| missing(id))?.num;
    let definition: u32 = w_child(num, "abstractNumId").and_then(|n| w_attr(n, "val")?.trim().parse().ok()).ok_or_else(|| missing(id))?;
    let level = usize::from(level);
    let mut own = BTreeMap::new();
    for o in num.children().filter(|n| is_w(*n, "lvlOverride")) {
        let Some(k) = rank_of(o) else { continue };
        let kept = |tag: &str| w_child(o, tag).map_or("", |n| &src[n.range()]);
        // Un niveau du dessus ne repart pas une deuxième fois.
        own.insert(k, format!("{}{}", if k > level { kept("startOverride") } else { "" }, kept("lvl")));
    }
    own.entry(level).or_default().insert_str(0, "<w:startOverride w:val=\"1\"/>");
    drop(doc);
    let own: String = own.into_iter().filter(|(_, x)| !x.is_empty()).map(|(k, x)| format!("<w:lvlOverride w:ilvl=\"{k}\">{x}</w:lvlOverride>")).collect();
    insert(docx, |_, _, _, list| Ok((None, list_xml(list, definition, &own))))
}

fn missing(id: u32) -> DocxError {
    DocxError(format!("liste {id} introuvable"))
}

fn rank_of(n: Node) -> Option<usize> {
    w_attr(n, "ilvl")?.trim().parse().ok().filter(|k| *k < LEVELS)
}

/// Une liste telle qu'écrite : sa définition, ses niveaux (les siens d'abord)
/// et ses départs forcés.
struct Written<'a, 'i> {
    num: Node<'a, 'i>,
    definition: Node<'a, 'i>,
    levels: [Option<Node<'a, 'i>>; LEVELS],
    starts: [Option<u32>; LEVELS],
}

impl<'a, 'i> Written<'a, 'i> {
    fn read(root: Node<'a, 'i>, id: u32) -> Option<Written<'a, 'i>> {
        let find = |tag: &str, name: &str, v: u32| root.children().find(|n| is_w(*n, tag) && w_attr(*n, name).and_then(|x| x.trim().parse().ok()) == Some(v));
        let link = |n: Node<'a, 'i>, tag: &str| w_child(n, tag).and_then(|c| w_attr(c, "val"));
        let num = find("num", "numId", id)?;
        let mut definition = find("abstractNum", "abstractNumId", link(num, "abstractNumId")?.trim().parse().ok()?)?;
        // Une définition vide renvoie à celle d'un style de liste.
        if w_child(definition, "lvl").is_none() && let Some(style) = link(definition, "numStyleLink") {
            definition = root.children().find(|n| is_w(*n, "abstractNum") && link(*n, "styleLink") == Some(style)).unwrap_or(definition);
        }
        let mut out = Written { num, definition, levels: Default::default(), starts: Default::default() };
        for l in definition.children().filter(|n| is_w(*n, "lvl")) {
            let Some(k) = rank_of(l) else { continue };
            out.levels[k] = Some(l);
        }
        for o in num.children().filter(|n| is_w(*n, "lvlOverride")) {
            let Some(k) = rank_of(o) else { continue };
            out.levels[k] = w_child(o, "lvl").or(out.levels[k]);
            out.starts[k] = link(o, "startOverride").and_then(|v| v.trim().parse().ok());
        }
        Some(out)
    }
}

/// Ajoute une définition, que rend `write(source, racine, son numéro)`, et la
/// liste qui s'en sert. Rend le numéro de la liste.
fn add(docx: &mut Docx, write: impl FnOnce(&str, Node, u32) -> Result<String>) -> Result<u32> {
    insert(docx, |src, root, definition, list| Ok((Some(write(src, root, definition)?), list_xml(list, definition, ""))))
}

/// Ajoute une liste à `numbering.xml`, créé s'il manque, et la définition
/// qu'elle demande.
fn insert(docx: &mut Docx, write: impl FnOnce(&str, Node, u32, u32) -> Result<(Option<String>, String)>) -> Result<u32> {
    let src = match docx.part(NUMBERING)? {
        Some(s) => s,
        None => {
            let empty = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:numbering>"#;
            docx.create_part(
                NUMBERING,
                "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml",
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering",
                empty.to_string(),
            )?;
            empty.to_string()
        }
    };
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let root = doc.root_element();
    let next = |tag: &str, name: &str, first: u32| root.children().filter(|n| is_w(*n, tag)).filter_map(|n| w_attr(n, name)?.trim().parse::<u32>().ok()).max().map_or(first, |m| m + 1);
    let id = next("num", "numId", 1);
    let (definition, list) = write(&src, root, next("abstractNum", "abstractNumId", 0), id)?;
    // Ordre du schéma : images de puces, définitions, listes, puis le reste.
    let end = xml::inner_range(root).map_or_else(|| src.rfind("</").unwrap_or(src.len()), |r| r.end);
    let first = |tags: &[&str]| root.children().find(|n| tags.iter().any(|t| is_w(*n, t))).map_or(end, |n| n.range().start);
    let (at_definition, at_list) = (first(&["num", "numIdMacAtCleanup"]), first(&["numIdMacAtCleanup"]));
    drop(doc);
    let definition = definition.unwrap_or_default();
    let edits = if at_definition == at_list { vec![(at_list..at_list, definition + &list)] } else { vec![(at_definition..at_definition, definition), (at_list..at_list, list)] };
    let out = xml::splice(&src, edits)?;
    docx.set_part(NUMBERING, out);
    Ok(id)
}

/// `nsid` : l'identité de la liste pour Word, qui s'en sert au collage.
fn definition_xml(src: &str, definition: u32, kept: &str, kind: &str, levels: &str) -> String {
    let nsid = xml::new_para_id(src, definition);
    format!(r#"<w:abstractNum w:abstractNumId="{definition}"{kept}><w:nsid w:val="{nsid}"/><w:multiLevelType w:val="{kind}"/>{levels}</w:abstractNum>"#)
}

fn list_xml(id: u32, definition: u32, own: &str) -> String {
    format!(r#"<w:num w:numId="{id}"><w:abstractNumId w:val="{definition}"/>{own}</w:num>"#)
}

fn level_of(k: usize, inner: String) -> String {
    format!(r#"<w:lvl w:ilvl="{k}">{inner}</w:lvl>"#)
}

/// Ce qui s'écrit au niveau `k` : format, texte, côté, et police de la puce.
fn sign(f: ListFormat, k: usize) -> (&'static str, String, &'static str, &'static str) {
    match f.at(k) {
        ListFormat::Letter => ("lowerLetter", f.text(k), "left", ""),
        // Les chiffres romains s'alignent à droite, plus près du texte.
        ListFormat::Roman => ("lowerRoman", f.text(k), "right", ""),
        ListFormat::Disc => ("bullet", "\u{F0B7}".into(), "left", "Symbol"),
        ListFormat::Circle => ("bullet", "o".into(), "left", "Courier New"),
        ListFormat::Square => ("bullet", "\u{F0A7}".into(), "left", "Wingdings"),
        ListFormat::Dash => ("bullet", "\u{2013}".into(), "left", ""),
        _ => ("decimal", f.text(k), "left", ""),
    }
}

/// Retraits du texte et du numéro au niveau `k`, en vingtièmes de point : un
/// demi-pouce de plus à chaque cran, ou la place que prend `1.1.1`.
fn place(f: ListFormat, k: usize) -> (usize, usize) {
    const LEGAL: [(usize, usize); LEVELS] = [(360, 360), (792, 432), (1224, 504), (1728, 648), (2232, 792), (2736, 936), (3240, 1080), (3744, 1224), (4320, 1440)];
    match f.at(k) {
        ListFormat::Legal => LEGAL[k],
        ListFormat::Roman => (720 * (k + 1), 180),
        _ => (720 * (k + 1), 360),
    }
}

/// Un niveau tel que Word le crée.
fn level_xml(k: usize, f: ListFormat, start: u32) -> String {
    let (format, text, side, font) = sign(f, k);
    let (left, hanging) = place(f, k);
    let rpr = if font.is_empty() { String::new() } else { format!("<w:rPr>{}</w:rPr>", symbols(font)) };
    level_of(
        k,
        format!(
            r#"<w:start w:val="{start}"/><w:numFmt w:val="{format}"/><w:lvlText w:val="{text}"/><w:lvlJc w:val="{side}"/><w:pPr><w:ind w:left="{left}" w:hanging="{hanging}"/></w:pPr>{rpr}"#
        ),
    )
}

fn symbols(font: &str) -> String {
    format!(r#"<w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:hint="default"/>"#)
}

/// Le niveau `kids`, de rang `k`, réécrit au format `f` : ses retraits, sa
/// couleur et son gras restent. `start` : il quitte sa liste pour une copie, et
/// le style qu'il numérotait avec ; sinon il change sur place.
fn recast(open: &str, mut kids: Vec<Child>, k: usize, f: ListFormat, start: Option<u32>) -> Result<String> {
    let (format, text, side, font) = sign(f, k);
    let symbol = val(&kids, "numFmt").as_deref() == Some("bullet");
    // Un format libre (`001`) s'écrit à côté, dans `mc:AlternateContent`.
    kids.retain(|(name, _, w)| *w && !matches!(name.as_str(), "isLgl" | "lvlPicBulletId" | "legacy"));
    set(&mut kids, "numFmt", Some(format!("<w:numFmt w:val=\"{format}\"/>")));
    set(&mut kids, "lvlText", Some(format!("<w:lvlText w:val=\"{text}\"/>")));
    if let Some(v) = start {
        set(&mut kids, "start", Some(format!("<w:start w:val=\"{v}\"/>")));
        set(&mut kids, "pStyle", None);
        let was = matches!(val(&kids, "lvlJc").as_deref(), Some("right" | "end"));
        if was != (side == "right") {
            set(&mut kids, "lvlJc", Some(format!("<w:lvlJc w:val=\"{side}\"/>")));
            let (from, to) = if was { ("180", "360") } else { ("360", "180") };
            within(open, &mut kids, "pPr", PPR_ORDER, |p| {
                if raw(p, "ind").and_then(|i| attr(i, "w:hanging")) == Some(from) {
                    merge(p, "ind", &["hanging"], &[("hanging", to.to_string())]);
                }
            })?;
        }
    }
    if !font.is_empty() || symbol {
        within(open, &mut kids, "rPr", RPR_ORDER, |r| set(r, "rFonts", (!font.is_empty()).then(|| symbols(font))))?;
    }
    Ok(level_of(k, ordered(kids, LVL_ORDER)))
}

/// Ajuste les enfants de l'enfant `name` ; vide, il s'en va.
fn within(open: &str, kids: &mut Vec<Child>, name: &str, order: &[&str], adjust: impl FnOnce(&mut Vec<Child>)) -> Result<()> {
    let (mut inner, _) = children_of(open, raw(kids, name).unwrap_or_default())?;
    adjust(&mut inner);
    let inner = ordered(inner, order);
    set(kids, name, (!inner.is_empty()).then(|| format!("<w:{name}>{inner}</w:{name}>")));
    Ok(())
}
