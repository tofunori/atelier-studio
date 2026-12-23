//! Mettre, retirer et changer de niveau une puce, un numéro ou un retrait,
//! comme les boutons et les touches de Word. En suivi, l'ancien état du
//! paragraphe reste dans `w:pPrChange`, à accepter ou refuser comme toute
//! mise en forme.

use crate::format::{Child, ParaProps, apply_para, rewrite_paragraphs, set, set_style};
use crate::layout::Styles;
use crate::lists::NumPr;
use crate::walk::ParaRef;
use crate::xml::{self, is_w, w_attr, w_child};
use crate::{Docx, DocxError, NUMBERING, Result, SETTINGS, STYLES, Signature, err, story, walk};
use roxmltree::Node;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ListSet {
    /// Puces ou numéros : à la suite de la liste du même genre juste
    /// au-dessus, sinon une liste neuve.
    Bullet,
    Number,
    /// Plus de liste : le texte revient à la marge.
    Off,
    /// Plus de numéro, mais le texte reste où il est (premier Retour arrière
    /// au début d'un élément).
    Unmark,
    /// Un niveau plus profond, ou moins profond (Tab, ⇧Tab).
    In,
    Out,
}

/// Ce qui change dans les propriétés d'un paragraphe. Champ absent : rien.
#[derive(Default)]
struct Plan {
    style: Option<Option<String>>,
    num: Option<Option<(u32, u8)>>,
    ind: Option<Option<String>>,
}

impl Plan {
    fn apply(&self, kids: &mut Vec<Child>) {
        if let Some(s) = &self.style {
            set_style(kids, s.as_deref());
        }
        if let Some(n) = self.num {
            set(kids, "numPr", n.map(|(id, level)| format!("<w:numPr><w:ilvl w:val=\"{level}\"/><w:numId w:val=\"{id}\"/></w:numPr>")));
        }
        if let Some(i) = &self.ind {
            set(kids, "ind", i.clone());
        }
    }
}

/// Applique `how` aux paragraphes `refs`. Rend le nombre de paragraphes qui
/// ont changé : au dernier niveau, un pas de plus ne fait rien.
pub fn set_list(docx: &mut Docx, refs: &[String], how: ListSet, tracked: bool, sig: &Signature) -> Result<usize> {
    if refs.is_empty() {
        return err("aucun paragraphe à mettre en liste");
    }
    // Liste où entrer, et style des paragraphes de liste du document.
    let into = match how {
        ListSet::Bullet | ListSet::Number => {
            let bullet = how == ListSet::Bullet;
            let id = match list_above(docx, &refs[0], bullet)? {
                Some(id) => id,
                None => new_list(docx, bullet)?,
            };
            Some((id, list_paragraph(docx)?))
        }
        _ => None,
    };
    let sheet = docx.sheet()?;
    let styles = sheet.styles();
    rewrite_paragraphs(docx, refs, tracked, sig, |p, kids| {
        match (how, &into) {
            // Word ne met rien devant les lignes vides d'une sélection.
            (ListSet::Bullet | ListSet::Number, Some(_)) if refs.len() > 1 && blank(p) => Plan::default(),
            (ListSet::Bullet | ListSet::Number, Some((id, style))) => enter(styles, p, *id, style.as_deref()),
            (ListSet::In, _) => step(styles, p, 1),
            (ListSet::Out, _) => step(styles, p, -1),
            (ListSet::Unmark, _) => unmark(styles, p),
            _ => leave(styles, p),
        }
        .apply(kids)
    })
}

/// Un cran de retrait de plus (`by` = 1) ou de moins (-1), comme les deux
/// boutons de Word : un élément de liste change de niveau, tout autre
/// paragraphe va au taquet par défaut suivant ou précédent.
pub fn indent(docx: &mut Docx, refs: &[String], by: i8, tracked: bool, sig: &Signature) -> Result<usize> {
    if refs.is_empty() {
        return err("aucun paragraphe à décaler");
    }
    let tab = default_tab(docx)?;
    let sheet = docx.sheet()?;
    let styles = sheet.styles();
    rewrite_paragraphs(docx, refs, tracked, sig, |p, kids| {
        if styles.numbering(p).is_some() {
            return step(styles, p, by).apply(kids);
        }
        let look = styles.paragraph(p);
        let twips = |v: Option<f32>| (v.unwrap_or(0.0) * 20.0).round() as i32;
        let left = twips(look.left);
        let to = if by > 0 {
            (left.div_euclid(tab) + 1) * tab
        } else {
            // Ni au-delà de la marge, ni une première ligne suspendue dehors.
            ((left + tab - 1).div_euclid(tab) - 1).max(0).saturating_mul(tab).max(-twips(look.first)).min(left)
        };
        apply_para(kids, &ParaProps { left: Some(to as f32 / 20.0), ..Default::default() }, styles);
    })
}

/// Écart des taquets par défaut du document, en vingtièmes de point : un
/// demi-pouce, sauf réglage contraire.
fn default_tab(docx: &mut Docx) -> Result<i32> {
    let Some(src) = docx.part(SETTINGS)? else { return Ok(720) };
    let doc = xml::parse(&src)?;
    let own = w_child(doc.root_element(), "defaultTabStop").and_then(|n| w_attr(n, "val")).and_then(|v| v.trim().parse().ok());
    Ok(own.filter(|v| *v > 0).unwrap_or(720))
}

/// Le paragraphe entre dans la liste `id`, au niveau où il était déjà.
fn enter(styles: &Styles, p: Node, id: u32, style: Option<&str>) -> Plan {
    let ppr = w_child(p, "pPr");
    let level = styles.numbering(p).map_or(0, |(_, level)| level);
    let plain = style_of(ppr).is_none_or(|s| Some(s) == styles.default_style());
    Plan { style: plain.then(|| style.map(str::to_string)), num: Some(Some((id, level))), ind: Some(right_only(ppr)) }
}

/// Plus de liste du tout. Un style qui ne sert qu'aux listes s'en va aussi ;
/// un titre numéroté reste un titre, sans numéro.
fn leave(styles: &Styles, p: Node) -> Plan {
    let ppr = w_child(p, "pPr");
    let style = style_of(ppr);
    let family = style.is_some_and(|s| list_family(styles, s));
    if !family && styles.numbering(p).is_none() {
        return Plan::default();
    }
    let kept = style.filter(|_| !family).or(styles.default_style());
    Plan { style: family.then_some(None), num: Some(kept.and_then(|s| silent(styles, s))), ind: Some(right_only(ppr)) }
}

/// Plus de numéro, le texte à la même place.
fn unmark(styles: &Styles, p: Node) -> Plan {
    if styles.numbering(p).is_none() {
        return Plan::default();
    }
    let ppr = w_child(p, "pPr");
    let style = style_of(ppr).or(styles.default_style());
    let left = styles.paragraph(p).left.unwrap_or(0.0);
    let own = style.map(|s| styles.style_indents(s)).unwrap_or_default();
    let ind = if left == own[0].unwrap_or(0.0) && own[2].unwrap_or(0.0) == 0.0 {
        right_only(ppr)
    } else {
        let right = right_only(ppr).unwrap_or_else(|| "<w:ind/>".into());
        Some(right.replacen("<w:ind", &format!("<w:ind w:left=\"{}\" w:firstLine=\"0\"", (left * 20.0).round() as i32), 1))
    };
    Plan { num: Some(style.and_then(|s| silent(styles, s))), ind: Some(ind), ..Plan::default() }
}

/// Un niveau de plus (`by` = 1) ou de moins (-1), si la liste l'a.
fn step(styles: &Styles, p: Node, by: i8) -> Plan {
    let Some((id, level)) = styles.numbering(p) else { return Plan::default() };
    let ppr = w_child(p, "pPr");
    let style = style_of(ppr).or(styles.default_style());
    let direct = NumPr::read(ppr).is_some_and(|n| n.id.is_some());
    let to = level.checked_add_signed(by);
    let there = to.and_then(|l| styles.lists.level(id, l as usize));
    // Titres numérotés : le niveau 2 est le style « Titre 2 ».
    let linked = |l: u8| styles.lists.level(id, l as usize).and_then(|l| l.style.as_deref());
    if let (Some(to), Some(next)) = (to, there.and_then(|l| l.style.as_deref()))
        && (!direct || linked(level) == style)
        && styles.numbering_of_style(next) == Some((id, to))
    {
        return Plan { style: Some(Some(next.to_string())), num: Some(None), ind: Some(right_only(ppr)) };
    }
    // « Liste à puces » → « Liste à puces 2 » : chacun sa liste d'un niveau.
    if !direct && let Some(next) = style.and_then(|s| neighbour(styles, s, by)) {
        return Plan { style: Some(Some(next.to_string())), num: Some(None), ind: Some(right_only(ppr)) };
    }
    match (to, there) {
        (Some(to), Some(_)) => Plan { num: Some(Some((id, to))), ind: Some(right_only(ppr)), ..Plan::default() },
        _ => Plan::default(),
    }
}

/// Style de la même famille un cran plus loin (`List Number 2` → `List Number 3`).
fn neighbour<'a>(styles: &'a Styles, style: &str, by: i8) -> Option<&'a str> {
    let name = styles.name_of(style).filter(|_| list_family(styles, style))?;
    let (base, n) = match name.rsplit_once(' ').and_then(|(b, n)| Some((b, n.parse::<i8>().ok()?))) {
        Some((b, n)) => (b, n),
        None => (name, 1),
    };
    match n + by {
        1 => styles.named(base),
        n @ 2..=5 => styles.named(&format!("{base} {n}")),
        _ => None,
    }
}

/// Styles de Word faits pour les listes : `List Paragraph`, `List Bullet 2`…
fn list_family(styles: &Styles, style: &str) -> bool {
    styles.name_of(style).is_some_and(|n| n == "list" || n.starts_with("list "))
}

/// Ce qui fait taire la numérotation que donne un style : la liste 0.
fn silent(styles: &Styles, style: &str) -> Option<(u32, u8)> {
    styles.numbering_of_style(style).map(|_| (0, 0))
}

fn style_of<'a>(ppr: Option<Node<'a, '_>>) -> Option<&'a str> {
    ppr.and_then(|n| w_child(n, "pStyle")).and_then(|n| w_attr(n, "val"))
}

/// `w:ind` sans ses retraits de gauche et de première ligne : ceux de la
/// liste (ou du style) reprennent la main.
fn right_only(ppr: Option<Node>) -> Option<String> {
    let ind = w_child(ppr?, "ind")?;
    let kept: String = ["right", "end", "rightChars", "endChars"].iter().filter_map(|a| w_attr(ind, a).map(|v| format!(" w:{a}=\"{}\"", xml::escape_attr(v)))).collect();
    (!kept.is_empty()).then(|| format!("<w:ind{kept}/>"))
}

/// Paragraphe sans rien d'écrit ni de dessiné.
fn blank(p: Node) -> bool {
    !p.descendants().any(|n| (is_w(n, "t") && n.text().is_some_and(|t| !t.is_empty())) || matches!(n.tag_name().name(), "drawing" | "pict" | "object" | "oMath" | "sym"))
}

/// Liste où continuer : celle du paragraphe lui-même, sinon celle du
/// paragraphe juste au-dessus, si elle est du même genre.
fn list_above(docx: &mut Docx, first: &str, bullet: bool) -> Result<Option<u32>> {
    let sheet = docx.sheet()?;
    let styles = sheet.styles();
    let mut found = None;
    each(docx, &[first.to_string()], |p, before| {
        let of = |p: Node| {
            let (id, level) = styles.numbering(p).filter(|_| NumPr::read(w_child(p, "pPr")).is_some_and(|n| n.id.is_some()))?;
            styles.lists.level(id, level as usize).filter(|l| l.bullet() == bullet).map(|_| id)
        };
        found = of(p).or_else(|| of(before?));
    })?;
    Ok(found)
}

/// Appelle `see` pour chaque paragraphe de `refs`, avec celui qui le précède
/// dans le même conteneur (corps, cellule).
fn each(docx: &mut Docx, refs: &[String], mut see: impl FnMut(Node, Option<Node>)) -> Result<()> {
    let mut k = 0;
    while k < refs.len() {
        let here = story::parse_ref(&refs[k])?;
        let missing = |r: &str| DocxError(format!("paragraphe {r} introuvable"));
        let src = docx.part(&here.part)?.ok_or_else(|| missing(&refs[k]))?;
        let doc = xml::parse(&src)?;
        let paras: Vec<ParaRef> = walk::paragraphs_in(&doc, &here.scope);
        let mut seats = story::Seats::default();
        // La même histoire, lue une fois, sert aux paragraphes qui suivent.
        while k < refs.len() {
            let r = story::parse_ref(&refs[k])?;
            if r.part != here.part || r.scope != here.scope {
                break;
            }
            let i = seats.find(&paras, &r.local).ok_or_else(|| missing(&refs[k]))?;
            let p = paras[i].node;
            let before = i.checked_sub(1).map(|j| paras[j].node).filter(|q| q.parent() == p.parent());
            see(p, before);
            k += 1;
        }
    }
    Ok(())
}

/// Style des paragraphes de liste (`List Paragraph`), créé s'il manque.
fn list_paragraph(docx: &mut Docx) -> Result<Option<String>> {
    let sheet = docx.sheet()?;
    let styles = sheet.styles();
    if let Some(id) = styles.named("list paragraph") {
        return Ok(Some(id.to_string()));
    }
    let Some(src) = docx.part(STYLES)? else { return Ok(None) };
    let Some(end) = src.rfind("</w:styles>").filter(|_| styles.name_of("ListParagraph").is_none()) else { return Ok(None) };
    let base = styles.default_style().map(|d| format!("<w:basedOn w:val=\"{}\"/>", xml::escape_attr(d))).unwrap_or_default();
    let style = format!(
        r#"<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/>{base}<w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>"#
    );
    docx.set_part(STYLES, format!("{}{style}{}", &src[..end], &src[end..]));
    Ok(Some("ListParagraph".into()))
}

/// Une liste neuve, aux niveaux de Word : • ○ ▪, ou 1. a. i. Des puces n'ont
/// rien à compter : celles du document resservent.
fn new_list(docx: &mut Docx, bullet: bool) -> Result<u32> {
    if bullet && let Some(id) = docx.sheet()?.styles().lists.plain_bullets() {
        return Ok(id);
    }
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
    let after = |tag: &str, attr: &str| root.children().filter(|n| is_w(*n, tag)).filter_map(|n| w_attr(n, attr)?.trim().parse::<u32>().ok()).max();
    let definition = after("abstractNum", "abstractNumId").map_or(0, |m| m + 1);
    let id = after("num", "numId").map_or(1, |m| m + 1);
    let levels: String = (0..crate::lists::LEVELS).map(|k| level_xml(k, bullet)).collect();
    // Identité de la liste pour Word (`w:nsid`), qui s'en sert au collage.
    let nsid = xml::new_para_id(&src, definition);
    let definition_xml = format!(r#"<w:abstractNum w:abstractNumId="{definition}"><w:nsid w:val="{nsid}"/><w:multiLevelType w:val="hybridMultilevel"/>{levels}</w:abstractNum>"#);
    let list_xml = format!(r#"<w:num w:numId="{id}"><w:abstractNumId w:val="{definition}"/></w:num>"#);
    // Ordre du schéma : images de puces, définitions, listes, puis le reste.
    let end = xml::inner_range(root).map_or_else(|| src.rfind("</").unwrap_or(src.len()), |r| r.end);
    let first = |tags: &[&str]| root.children().find(|n| tags.iter().any(|t| is_w(*n, t))).map(|n| n.range().start);
    let at_definition = first(&["num", "numIdMacAtCleanup"]).unwrap_or(end);
    let at_list = first(&["numIdMacAtCleanup"]).unwrap_or(end);
    drop(doc);
    let edits = if at_definition == at_list { vec![(at_list..at_list, definition_xml + &list_xml)] } else { vec![(at_definition..at_definition, definition_xml), (at_list..at_list, list_xml)] };
    let out = xml::splice(&src, edits)?;
    docx.set_part(NUMBERING, out);
    Ok(id)
}

/// Un niveau tel que Word le crée : 1,27 cm de plus à chaque cran.
fn level_xml(k: usize, bullet: bool) -> String {
    let left = 720 * (k + 1);
    let (format, text, side, hanging, font) = match (bullet, k % 3) {
        (true, 0) => ("bullet", "\u{F0B7}".to_string(), "left", 360, "Symbol"),
        (true, 1) => ("bullet", "o".into(), "left", 360, "Courier New"),
        (true, _) => ("bullet", "\u{F0A7}".into(), "left", 360, "Wingdings"),
        (false, 0) => ("decimal", format!("%{}.", k + 1), "left", 360, ""),
        (false, 1) => ("lowerLetter", format!("%{}.", k + 1), "left", 360, ""),
        (false, _) => ("lowerRoman", format!("%{}.", k + 1), "right", 180, ""),
    };
    let rpr = if font.is_empty() { String::new() } else { format!(r#"<w:rPr><w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:hint="default"/></w:rPr>"#) };
    format!(
        r#"<w:lvl w:ilvl="{k}"><w:start w:val="1"/><w:numFmt w:val="{format}"/><w:lvlText w:val="{text}"/><w:lvlJc w:val="{side}"/><w:pPr><w:ind w:left="{left}" w:hanging="{hanging}"/></w:pPr>{rpr}</w:lvl>"#
    )
}
