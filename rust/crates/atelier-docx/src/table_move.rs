//! Un tableau déplacé avec sa légende : la reconnaître à côté de lui, les
//! déplacer d'un bloc (`moving`), et retrouver un déplacement fait en suivi,
//! dans Atelier ou dans Word, pour le présenter et le décider d'un seul geste.

use crate::caption::{Head, Kind};
use crate::erase::{neighbour, row_rev, rows_of};
use crate::model::change_kind;
use crate::moving::{Move, Picked, Thing, is_blank, laid, move_blocks, own_runs, wholly};
use crate::structure::mark_struck;
use crate::walk;
use crate::xml::{id_of, is_w, w_attr, w_child, w_in};
use crate::{Docx, Result, Signature, err};
use roxmltree::{Node, NodeId};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashSet};

/// Ce que montre un tableau déplacé en suivi : le texte de son geste.
pub(crate) const MOVED: &str = "tableau déplacé";

/// Déplace le tableau où se trouve le paragraphe `paragraph`, avec sa légende,
/// devant le paragraphe `to` (ou juste `after` lui). Emboîté dans un autre, il
/// reste dans sa cellule : `to` dit lequel des deux on déplace.
pub fn move_table(docx: &mut Docx, paragraph: &str, to: &str, after: bool, tracked: bool, sig: &Signature) -> Result<Value> {
    let sheet = docx.sheet()?;
    move_blocks(docx, Thing::Table, paragraph, to, after, tracked, sig, |_, paras, from, dest| {
        let target = paras[dest].node;
        let around: Vec<Node> = paras[from].node.ancestors().skip(1).filter(|n| is_w(*n, "tbl")).collect();
        let Some(&tbl) = around.iter().find(|t| t.parent() == target.parent()).or(around.first()) else {
            return err(format!("le paragraphe {paragraph} n'est pas dans un tableau"));
        };
        Ok(match caption_of(tbl, &sheet.captions) {
            Some(("above", p)) => Picked { nodes: vec![p, tbl], main: 1, target },
            Some((_, p)) => Picked { nodes: vec![tbl, p], main: 0, target },
            None => Picked { nodes: vec![tbl], main: 0, target },
        })
    })
}

/// Le bloc voisin, au-dessous (`after`) ou au-dessus.
fn beside<'a, 'i>(n: Node<'a, 'i>, after: bool) -> Option<Node<'a, 'i>> {
    neighbour(n, after, &|_| false)
}

// ------------------------------------------------------------- légende

/// La légende d'un tableau, au-dessus (`above`) ou au-dessous (`below`).
/// `styles` : les styles de légende du document.
///
/// Quand tableaux et légendes alternent, rien ne dit à qui est celle du
/// milieu : elles sont toutes au-dessus, comme le veut l'usage, sauf si la
/// suite commence par un tableau et finit par une légende.
pub(crate) fn caption_of<'a, 'i>(tbl: Node<'a, 'i>, styles: &HashSet<String>) -> Option<(&'static str, Node<'a, 'i>)> {
    let end = |after: bool| {
        std::iter::successors(Some(tbl), |n| {
            let next = beside(*n, after)?;
            let (table, caption) = if is_w(next, "tbl") { (next, *n) } else { (*n, next) };
            is_caption(caption, table, styles).then_some(next)
        })
        .last()
        .unwrap_or(tbl)
    };
    let below = is_w(end(false), "tbl") && !is_w(end(true), "tbl");
    beside(tbl, below).filter(|p| is_caption(*p, tbl, styles)).map(|p| (if below { "below" } else { "above" }, p))
}

/// Le paragraphe `p`, voisin du tableau `tbl`, peut-il être sa légende ? Un tableau
/// barré n'en a plus.
fn is_caption(p: Node, tbl: Node, styles: &HashSet<String>) -> bool {
    let drawn = |n: Node| n.descendants().any(|d| is_w(d, "drawing") || is_w(d, "pict"));
    if !is_w(p, "p") || !is_w(tbl, "tbl") || mark_struck(p) || drawn(p) || rows_of(tbl).iter().all(|tr| row_rev(*tr, "del").is_some()) {
        return false;
    }
    let styled = w_in(w_child(p, "pPr"), "pStyle").and_then(|n| w_attr(n, "val")).is_some_and(|s| styles.contains(s));
    let struck = |r: &Node| r.ancestors().take_while(|a| *a != p).any(|a| is_w(a, "del"));
    let text: String = own_runs(p).filter(|r| !struck(r)).flat_map(|r| r.children()).filter(|n| is_w(*n, "t")).filter_map(|n| n.text()).collect();
    if text.trim().is_empty() {
        return false;
    }
    let under = |n: Node| is_w(n, "p") && drawn(n);
    match Head::typed(&text, styled).map(|h| h.kind) {
        Some(Kind::Table) => true,
        // Une planche de figures rangées dans un tableau se légende « Figure 3 ».
        Some(Kind::Figure) => drawn(tbl),
        _ => styled && !beside(p, false).is_some_and(under),
    }
}

// ------------------------------------------------- déplacement en suivi

/// Un tableau dont un même auteur a barré, ou ajouté, toutes les lignes.
struct Side<'a, 'i> {
    tbl: Node<'a, 'i>,
    author: &'a str,
    /// Dates de ses lignes : la plus ancienne est celle du geste.
    dates: BTreeSet<&'a str>,
    /// Texte de ses cellules, trié, les vides à part.
    texts: Vec<String>,
    shape: Vec<usize>,
}

impl<'a, 'i> Side<'a, 'i> {
    fn read(tbl: Node<'a, 'i>, kind: &str) -> Option<Self> {
        let rows = rows_of(tbl);
        let marks: Vec<Node> = rows.iter().map(|tr| row_rev(*tr, kind).filter(|_| kind == "del" || row_rev(*tr, "del").is_none())).collect::<Option<_>>()?;
        let author = w_attr(*marks.first()?, "author")?;
        if marks.iter().any(|m| w_attr(*m, "author") != Some(author)) {
            return None;
        }
        let cells = rows.iter().map(|tr| walk::cells(*tr));
        let text = |tc: Node| tc.descendants().filter(|n| is_w(*n, "t") || is_w(*n, "delText")).filter_map(|n| n.text()).collect::<String>();
        let shape = cells.clone().map(|c| c.len()).collect();
        let mut texts: Vec<String> = cells.flatten().map(text).filter(|t| !t.is_empty()).collect();
        texts.sort_unstable();
        Some(Side { tbl, author, dates: marks.iter().map(|m| w_attr(*m, "date").unwrap_or_default()).collect(), texts, shape })
    }

    /// Part des cellules que deux tableaux ont en commun.
    fn likeness(&self, other: &Side) -> f32 {
        if self.texts.is_empty() && other.texts.is_empty() {
            return if self.shape == other.shape { 1.0 } else { 0.0 };
        }
        let (mut a, mut b, mut same) = (0, 0, 0);
        while let (Some(x), Some(y)) = (self.texts.get(a), other.texts.get(b)) {
            same += usize::from(x == y);
            a += usize::from(x <= y);
            b += usize::from(y <= x);
        }
        2.0 * same as f32 / (self.texts.len() + other.texts.len()) as f32
    }

    /// Le paragraphe `p` est-il parti, ou arrivé, avec le tableau ?
    fn brought(&self, p: Node, kind: &str) -> bool {
        is_w(p, "p") && wholly(p, kind, self.author).is_some_and(|date| self.dates.contains(date))
    }
}

/// Les tableaux déplacés en suivi sous `root` : un tableau barré et un tableau
/// ajouté par le même auteur, avec le même texte. `styles` : les styles de
/// légende. Tient aussi après un passage par Word, qui renumérote les suivis.
pub(crate) fn moves<'a, 'i>(root: Node<'a, 'i>, styles: &HashSet<String>) -> Vec<Move<'a, 'i>> {
    let (mut gone, mut come): (Vec<Side>, Vec<Side>) = (Vec::new(), Vec::new());
    let mut done = 0;
    for tbl in root.descendants().filter(|n| is_w(*n, "tbl")) {
        // Logé dans un tableau déjà vu, il part avec lui.
        if tbl.range().start < done {
            continue;
        }
        let side = Side::read(tbl, "del").map(|s| (s, &mut gone)).or_else(|| Side::read(tbl, "ins").map(|s| (s, &mut come)));
        if let Some((side, list)) = side {
            done = tbl.range().end;
            list.push(side);
        }
    }
    let mut twins: Vec<(f32, usize, usize)> = Vec::new();
    for (i, old) in gone.iter().enumerate() {
        for (j, new) in come.iter().enumerate().filter(|(_, new)| new.author == old.author) {
            // À ressemblance égale, le même instant l'emporte.
            let close = old.likeness(new);
            let same_time = old.dates.first() == new.dates.first();
            twins.extend((close >= 0.5).then_some((close + if same_time { 0.1 } else { 0.0 }, i, j)));
        }
    }
    twins.sort_by(|a, b| b.0.total_cmp(&a.0));
    let (mut left, mut right) = (HashSet::new(), HashSet::new());
    let pairs: Vec<(&Side, &Side)> = twins.into_iter().filter(|(_, i, j)| !left.contains(i) && !right.contains(j) && left.insert(*i) && right.insert(*j)).map(|(_, i, j)| (&gone[i], &come[j])).collect();
    if pairs.is_empty() {
        return Vec::new();
    }
    // La légende partie avec chaque tableau, du même côté aux deux places :
    // celui que dit la nouvelle place d'abord, puis l'autre, si elle n'est à
    // personne.
    let mut taken: HashSet<NodeId> = HashSet::new();
    let mut captions = vec![None; pairs.len()];
    for other in [false, true] {
        for ((gone, come), caption) in pairs.iter().zip(&mut captions).filter(|(_, c)| c.is_none()) {
            let below = caption_of(come.tbl, styles).is_some_and(|(side, _)| side == "below") != other;
            let (Some(old), Some(new)) = (beside(gone.tbl, below), beside(come.tbl, below)) else { continue };
            if gone.brought(old, "del") && come.brought(new, "ins") && is_caption(new, come.tbl, styles) && taken.insert(new.id()) {
                taken.insert(old.id());
                *caption = Some((below, old, new));
            }
        }
    }
    let mut out: Vec<Move> = pairs.iter().zip(captions).filter_map(|((gone, come), caption)| join(gone, come, caption, &mut taken)).collect();
    // Un identifiant partagé avec une retouche d'ailleurs (LibreOffice en
    // réutilise) : on ne groupe pas, rien ne doit être caché.
    let mut uses: BTreeMap<u32, usize> = BTreeMap::new();
    for id in root.descendants().filter(|n| change_kind(*n).is_some()).filter_map(id_of) {
        *uses.entry(id).or_default() += 1;
    }
    out.retain(|m| {
        let here = m.old.iter().chain(&m.new).flat_map(|b| b.descendants()).filter(|n| change_kind(*n).is_some() && id_of(*n).is_some_and(|id| m.ids.contains(&id))).count();
        here == m.ids.iter().filter_map(|id| uses.get(id)).sum::<usize>()
    });
    out.sort_by_key(|m| m.new[0].range().start);
    out
}

/// Un tableau, sa légende (au-dessous ? sa place d'avant, la nouvelle) et les
/// lignes vides ajoutées pour le tenir à l'écart d'un autre, en un seul geste.
/// `taken` : les paragraphes déjà à un autre tableau.
fn join<'a, 'i>(gone: &Side<'a, 'i>, come: &Side<'a, 'i>, caption: Option<(bool, Node<'a, 'i>, Node<'a, 'i>)>, taken: &mut HashSet<NodeId>) -> Option<Move<'a, 'i>> {
    let (mut old, mut new) = (vec![gone.tbl], vec![come.tbl]);
    if let Some((below, o, n)) = caption {
        old.insert(usize::from(below), o);
        new.insert(usize::from(below), n);
    }
    let mut blank = |n: &Node| is_blank(*n) && come.brought(*n, "ins") && taken.insert(n.id());
    let (above, below) = (beside(new[0], false).filter(&mut blank), beside(new[new.len() - 1], true).filter(&mut blank));
    let new: Vec<Node> = above.into_iter().chain(new).chain(below).collect();
    let since = |s: &Side<'a, 'i>| s.dates.first().copied().unwrap_or_default();
    let laid_new = laid(&new, "ins", come.author, since(come));
    // Celui qui parle pour le geste : du texte, sinon une marque de paragraphe.
    let speaks = |kind: &str| laid_new.iter().find(|n| change_kind(**n).as_deref() == Some(kind) && n.ancestors().any(|a| a == come.tbl)).copied();
    let lead = speaks("ins").or_else(|| speaks("paragraph-ins")).and_then(id_of)?;
    let ids = laid(&old, "del", gone.author, since(gone)).into_iter().chain(laid_new).filter_map(id_of).collect();
    Some(Move { ids, lead, author: come.author.to_string(), old, new })
}
