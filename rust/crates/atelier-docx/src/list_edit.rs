//! Mettre, retirer et changer de niveau une puce, un numéro ou un retrait,
//! comme les boutons et les touches de Word. En suivi, l'ancien état du
//! paragraphe reste dans `w:pPrChange`, à accepter ou refuser comme toute
//! mise en forme.

use crate::format::{Child, ParaProps, apply_para, rewrite_paragraphs, set, set_style};
use crate::layout::Styles;
use crate::lists::{ListFormat, Lists, NumPr};
use crate::numbering::{self, Levels};
use crate::walk::ParaRef;
use crate::xml::{self, is_w, w_attr, w_child};
use crate::{Docx, DocxError, Result, SETTINGS, STYLES, Signature, err, story, walk};
use roxmltree::Node;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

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
    /// Ce numéro repart de 1, et les suivants avec lui.
    Restart,
    /// La liste reprend le compte de la précédente.
    Continue,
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
        ListSet::Restart => return restart(docx, &refs[0], tracked, sig),
        ListSet::Continue => return resume(docx, &refs[0], tracked, sig),
        ListSet::Bullet | ListSet::Number => {
            let bullet = how == ListSet::Bullet;
            let id = match list_above(docx, &refs[0], |lists, id, level| lists.level(id, level).is_some_and(|l| l.bullet() == bullet))? {
                Some((id, _)) => id,
                None => numbering::create(docx, if bullet { ListFormat::Disc } else { ListFormat::Decimal })?,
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
            (ListSet::Bullet | ListSet::Number, Some((id, style))) => {
                // Au niveau où il était déjà.
                let level = styles.numbering(p).map_or(0, |(_, level)| level);
                enter(styles, p, (*id, level), style.as_deref())
            }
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
        let cell = sheet.around(p);
        let look = styles.paragraph_in(p, cell.as_ref());
        let twips = |v: Option<f32>| (v.unwrap_or(0.0) * 20.0).round() as i32;
        let left = twips(look.left);
        let to = if by > 0 {
            (left.div_euclid(tab) + 1) * tab
        } else {
            // Ni au-delà de la marge, ni une première ligne suspendue dehors.
            ((left + tab - 1).div_euclid(tab) - 1).max(0).saturating_mul(tab).max(-twips(look.first)).min(left)
        };
        apply_para(kids, &ParaProps { left: Some(to as f32 / 20.0), ..Default::default() }, styles, cell.as_ref());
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

/// Donne aux paragraphes `refs`, d'une même histoire, le format `f` du menu.
/// Une liste garde ses niveaux et ses retraits : seul change ce qui s'écrit
/// devant, au niveau des paragraphes choisis (à tous, pour un format de toute
/// la liste). `all` : le curseur est dans la liste sans rien y choisir, elle
/// change d'un bout à l'autre. Les titres, que leur style numérote, changent
/// ensemble. Rend le nombre de paragraphes choisis qui ont changé.
pub fn set_format(docx: &mut Docx, refs: &[String], f: ListFormat, all: bool, tracked: bool, sig: &Signature) -> Result<usize> {
    let sheet = docx.sheet()?;
    let styles = sheet.styles();
    let Survey { items, at, blank } = Survey::of(docx, styles, refs)?;
    // Les niveaux à changer : par liste telle qu'elle se lit, et par liste de titres.
    let mut lists: BTreeMap<usize, (u32, Levels)> = BTreeMap::new();
    let mut titles: BTreeMap<u32, Levels> = BTreeMap::new();
    for i in at.iter().filter_map(|k| items[*k]).filter(|i| !styles.lists.follows(i.id, i.level.into(), f)) {
        match i.title {
            true if f.bullet() => {}
            true => _ = titles.entry(i.id).or_default().insert(i.level),
            false => _ = lists.entry(i.list).or_insert_with(|| (i.id, Levels::new())).1.insert(i.level),
        }
    }
    let mut to: HashMap<usize, u32> = HashMap::new();
    for (list, (id, levels)) in &lists {
        to.insert(*list, numbering::copy(docx, *id, levels, f)?);
    }
    for (id, levels) in &titles {
        numbering::change(docx, *id, levels, f)?;
    }
    let titled = at.iter().filter_map(|k| items[*k]).filter(|i| i.title && titles.get(&i.id).is_some_and(|l| l.contains(&i.level))).count();
    // Le reste de la sélection entre dans sa première liste, dans celle juste
    // au-dessus si elle est déjà à ce format, ou dans une neuve.
    let loose = |k: usize| match items[k] {
        Some(i) => i.title && f.bullet(),
        None => at.len() == 1 || !blank.contains(&k),
    };
    let into = if !at.iter().any(|k| loose(*k)) {
        None
    } else if let Some(i) = at.iter().filter_map(|k| items[*k]).find(|i| !i.title) {
        Some((to.get(&i.list).copied().unwrap_or(i.id), if f.whole() { 0 } else { i.level }))
    } else if let Some((id, level)) = list_above(docx, &refs[0], |lists, id, level| lists.follows(id, level, f))? {
        Some((id, if f.whole() { 0 } else { level }))
    } else {
        Some((numbering::create(docx, f)?, 0))
    };
    let style = if into.is_some() { list_paragraph(docx)? } else { None };
    let mine: HashSet<usize> = at.iter().copied().collect();
    let moved = |k: usize| items[k].and_then(|i| Some((*to.get(&i.list)?, i.level)));
    let picked: Vec<usize> = (0..items.len()).filter(|k| if mine.contains(k) { loose(*k) || moved(*k).is_some() } else { all && moved(*k).is_some() }).collect();
    let mut next = picked.iter();
    let done = rewrite_paragraphs(docx, &ranks(&refs[0], &picked), tracked, sig, |p, kids| {
        let Some(k) = next.next() else { return };
        match (moved(*k), into) {
            (Some(num), _) => Plan { num: Some(Some(num)), ind: f.whole().then(|| right_only(w_child(p, "pPr"))), ..Plan::default() },
            (None, Some(into)) => enter(styles, p, into, style.as_deref()),
            _ => Plan::default(),
        }
        .apply(kids);
    })?;
    Ok(done + titled)
}

/// « Recommencer à 1 » : ce paragraphe prend une liste qui repart de 1 à son
/// niveau, et ceux qui suivent dans la sienne la prennent aussi.
fn restart(docx: &mut Docx, paragraph: &str, tracked: bool, sig: &Signature) -> Result<usize> {
    let sheet = docx.sheet()?;
    let styles = sheet.styles();
    let Survey { items, at, .. } = Survey::of(docx, styles, &[paragraph.to_string()])?;
    let Some(here) = items[at[0]].filter(|i| !i.bullet) else { return err("ce paragraphe n'a pas de numéro") };
    let id = numbering::restarted(docx, here.id, here.level)?;
    let after = docx.sheet()?;
    // Ceux qu'un style numérote continuent d'eux-mêmes : la définition, et son
    // compte, restent les mêmes.
    let picked: Vec<usize> = (at[0]..items.len()).filter(|k| *k == at[0] || items[*k].is_some_and(|i| i.direct && i.id == here.id)).collect();
    let mut next = picked.iter();
    rewrite_paragraphs(docx, &ranks(paragraph, &picked), tracked, sig, |p, kids| {
        let Some(item) = next.next().and_then(|k| items[*k]) else { return };
        repoint(styles, after.styles(), p, kids, Some((id, item.level)));
    })
}

/// « Continuer la liste précédente » : la liste du paragraphe reprend le
/// compte de celle qui la précède, de préférence une au même format.
fn resume(docx: &mut Docx, paragraph: &str, tracked: bool, sig: &Signature) -> Result<usize> {
    let sheet = docx.sheet()?;
    let styles = sheet.styles();
    let Survey { items, at, .. } = Survey::of(docx, styles, &[paragraph.to_string()])?;
    let here = items[at[0]].filter(|i| !i.bullet);
    if here.is_some_and(|i| i.title && i.direct) {
        // Un titre recommencé rend la main à son style.
        return rewrite_paragraphs(docx, &[paragraph.to_string()], tracked, sig, |p, kids| repoint(styles, styles, p, kids, None));
    }
    let above = || (0..at[0]).rev().filter_map(|k| items[k]).filter(|i| !i.title && !i.bullet && here.is_none_or(|h| h.list != i.list));
    let alike = |i: &Item| here.is_some_and(|h| styles.lists.alike(h.id, i.id, h.level.into()));
    let Some(to) = above().find(alike).or_else(|| above().next()).filter(|_| here.is_none_or(|h| !h.title)) else { return err("aucune liste numérotée plus haut à continuer") };
    let Some(here) = here else {
        let style = list_paragraph(docx)?;
        return rewrite_paragraphs(docx, &[paragraph.to_string()], tracked, sig, |p, kids| enter(styles, p, (to.id, 0), style.as_deref()).apply(kids));
    };
    // Toute sa liste, à partir de l'endroit où l'autre s'arrête.
    let end = (0..at[0]).rev().find(|k| items[*k].is_some_and(|i| i.list == to.list)).unwrap_or(0);
    let picked: Vec<usize> = (end..items.len()).filter(|k| items[*k].is_some_and(|i| i.list == here.list)).collect();
    let same = styles.lists.definition(to.id) == styles.lists.definition(here.id);
    let mut next = picked.iter();
    rewrite_paragraphs(docx, &ranks(paragraph, &picked), tracked, sig, |p, kids| {
        let Some(item) = next.next().and_then(|k| items[*k]) else { return };
        let level = (0..=item.level).rev().find(|l| styles.lists.level(to.id, usize::from(*l)).is_some()).unwrap_or(0);
        Plan { num: Some(Some((to.id, level))), ind: (!same).then(|| right_only(w_child(p, "pPr"))), ..Plan::default() }.apply(kids);
    })
}

/// Change la liste du paragraphe (`None` : celle de son style) sans que son
/// texte bouge. `after` : les styles et les listes qui la connaissent.
fn repoint(styles: &Styles, after: &Styles, p: Node, kids: &mut Vec<Child>, num: Option<(u32, u8)>) {
    let look = styles.paragraph(p);
    Plan { num: Some(num), ..Plan::default() }.apply(kids);
    let same = |v: Option<f32>| Some(v.unwrap_or(0.0));
    apply_para(kids, &ParaProps { left: same(look.left), right: same(look.right), first: same(look.first), ..Default::default() }, after, None);
}

/// Un paragraphe d'une histoire qui a un numéro ou une puce.
#[derive(Clone, Copy)]
struct Item {
    id: u32,
    level: u8,
    /// Le rang de sa liste telle qu'elle se lit : les listes d'une même
    /// définition se suivent, un départ forcé en commence une autre.
    list: usize,
    bullet: bool,
    /// Le paragraphe porte sa liste lui-même.
    direct: bool,
    /// Il suit les numéros de son style, comme un titre : les changer change
    /// le style.
    title: bool,
}

/// Les listes d'une histoire, avant qu'un geste n'y touche.
struct Survey {
    /// Tous ses paragraphes, dans l'ordre de lecture.
    items: Vec<Option<Item>>,
    /// Les rangs des paragraphes demandés, et ceux d'entre eux qui sont vides.
    at: Vec<usize>,
    blank: HashSet<usize>,
}

impl Survey {
    fn of(docx: &mut Docx, styles: &Styles, refs: &[String]) -> Result<Survey> {
        let Some(first) = refs.first() else { return err("aucun paragraphe à mettre en liste") };
        let (here, src) = docx.story_src(first)?;
        let doc = xml::parse(&src)?;
        let paras = walk::paragraphs_in(&doc, &here.scope);
        let mut seats = story::Seats::default();
        let mut at = Vec::with_capacity(refs.len());
        for r in refs {
            let s = story::parse_ref(r)?;
            let k = seats.find(&paras, &s.local).filter(|_| s.part == here.part && s.scope == here.scope);
            at.push(k.ok_or_else(|| DocxError(format!("paragraphe {r} introuvable")))?);
        }
        let blank = at.iter().copied().filter(|k| self::blank(paras[*k].node)).collect();
        // Par définition, la liste en cours ; et les départs forcés déjà servis.
        let (mut now, mut seen, mut count) = (HashMap::new(), HashSet::new(), 0);
        let items = paras.iter().map(|q| {
            let (id, level) = styles.numbering(q.node)?;
            let definition = styles.lists.definition(id)?;
            let forced = level == 0 && seen.insert(id) && styles.lists.restarts(id);
            if forced || !now.contains_key(&definition) {
                now.insert(definition, count);
                count += 1;
            }
            let ppr = w_child(q.node, "pPr");
            let direct = NumPr::read(ppr).is_some_and(|n| n.id.is_some());
            let style = style_of(ppr).or(styles.default_style()).filter(|s| !list_family(styles, s));
            let given = style.and_then(|s| styles.numbering_of_style(s));
            Some(Item {
                id,
                level,
                list: now[&definition],
                bullet: styles.lists.level(id, level.into())?.bullet(),
                direct,
                title: given.is_some_and(|(g, _)| !direct || styles.lists.definition(g) == Some(definition)),
            })
        });
        Ok(Survey { items: items.collect(), at, blank })
    }
}

/// Les références, dans l'histoire de `paragraph`, des paragraphes de ces rangs.
fn ranks(paragraph: &str, at: &[usize]) -> Vec<String> {
    at.iter().map(|k| story::ranked(paragraph, *k)).collect()
}

/// Le paragraphe entre dans une liste, à ce niveau.
fn enter(styles: &Styles, p: Node, into: (u32, u8), style: Option<&str>) -> Plan {
    let ppr = w_child(p, "pPr");
    let plain = style_of(ppr).is_none_or(|s| Some(s) == styles.default_style());
    Plan { style: plain.then(|| style.map(str::to_string)), num: Some(Some(into)), ind: Some(right_only(ppr)) }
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

/// Liste et niveau où continuer : ceux du paragraphe lui-même, sinon ceux du
/// paragraphe juste au-dessus, s'ils conviennent.
fn list_above(docx: &mut Docx, first: &str, fits: impl Fn(&Lists, u32, usize) -> bool) -> Result<Option<(u32, u8)>> {
    let sheet = docx.sheet()?;
    let styles = sheet.styles();
    let mut found = None;
    each(docx, &[first.to_string()], |p, before| {
        let of = |p: Node| {
            let direct = NumPr::read(w_child(p, "pPr")).is_some_and(|n| n.id.is_some());
            styles.numbering(p).filter(|(id, level)| direct && fits(&styles.lists, *id, usize::from(*level)))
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
