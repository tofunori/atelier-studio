//! Accepter ou refuser un suivi de modifications.

use crate::erase::{drop_empty_tables, neighbour, row_rev};
use crate::math::View;
use crate::model::change_kind;
use crate::structure::{has_section, head_edit, holds, is_range_mark, mark_revs, merged_ppr, reads};
use crate::tables;
use crate::walk::{RevKind, content_after_ppr};
use crate::xml::{self, W, id_of, inner_range, is_w, open_tag, w_attr, w_child};
use crate::{DOCUMENT, Docx, DocxError, Result, err};
use roxmltree::{Document, Node};
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Accept,
    Reject,
}

/// Bilan d'un « tout accepter / tout refuser ».
#[derive(Debug, Default, serde::Serialize)]
pub struct Batch {
    pub done: usize,
    /// Suivis laissés en place (cellules, sections…) : à traiter dans Word.
    pub skipped: Vec<u32>,
}

/// Accepte ou refuse le suivi `id` du corps du document. Dans une
/// équation, le geste entier : les marques posées en même temps par le
/// même auteur (une correction en LaTeX barre et ajoute en plusieurs).
/// De même pour des rangées de tableau ajoutées ou barrées ensemble.
pub fn decide(docx: &mut Docx, id: u32, decision: Decision) -> Result<()> {
    decide_group(docx, id, decision).map(|_| ())
}

/// [`decide`], qui rend les suivis décidés avec `id` (son geste, `id`
/// compris) : une suite de décisions saute ceux-là.
pub fn decide_group(docx: &mut Docx, id: u32, decision: Decision) -> Result<Vec<u32>> {
    // Une seule lecture du XML dans le cas courant : dans un gros manuscrit,
    // chacune coûte plus que la décision elle-même.
    for part in docx.story_parts() {
        let Some(src) = docx.part(&part)? else { continue };
        let doc = xml::parse(&src)?;
        let marks = marks_of(&doc, id);
        let Some(&node) = marks.first() else { continue };
        // Figure ou tableau déplacé : l'ancienne place et la nouvelle se
        // décident ensemble.
        if part == DOCUMENT
            && let Some(ids) = crate::moving::decide(docx, &src, node, id, decision)?
        {
            return Ok(ids);
        }
        // Des rangées entières, avec ce qu'elles contiennent.
        if let Some(rows) = crate::table::row_gesture_of(node, &docx.sheet()?.captions) {
            decide_set(docx, &rows.ids, decision)?;
            return Ok(rows.ids);
        }
        // Une image ou une équation passée d'une ligne à une autre, ou ajoutée
        // avec sa ligne.
        let mates = crate::gesture::mates(docx, node, id)?;
        if !mates.is_empty() {
            decide_set(docx, &mates, decision)?;
            return Ok(mates);
        }
        let mut group = math_group(node);
        let out = settle_marks(&src, &marks, decision)?;
        docx.set_part(&part, out);
        crate::story::drop_orphan_notes(docx)?;
        for other in group.iter().copied().filter(|o| *o != id) {
            // Disparue avec la structure qui la portait : rien à faire.
            if let Err(e) = decide_one(docx, other, decision)
                && !e.0.contains("introuvable") {
                    return Err(e);
                }
        }
        if group.is_empty() {
            group.push(id);
        }
        return Ok(group);
    }
    err(format!("suivi {id} introuvable (déjà traité ?)"))
}

/// Éléments qui portent le suivi `id`, dans l'ordre du texte.
fn marks_of<'a, 'i>(doc: &'a Document<'i>, id: u32) -> Vec<Node<'a, 'i>> {
    doc.descendants().filter(|n| n.is_element() && id_of(*n) == Some(id) && change_kind(*n).is_some()).collect()
}

/// Marques du même geste que `node` dans son équation (vide hors équation) :
/// celles de son auteur. Word date chaque signe, qui ne se décide pas à part.
fn math_group(node: Node) -> Vec<u32> {
    let Some(eq) = node.ancestors().filter(|a| crate::math::is_equation(*a)).last() else { return Vec::new() };
    let same = |n: Node| w_attr(n, "author") == w_attr(node, "author");
    eq.descendants().filter(|n| n.is_element() && n.tag_name().namespace() == Some(W) && change_kind(*n).is_some() && same(*n)).filter_map(id_of).collect()
}

pub(crate) fn decide_one(docx: &mut Docx, id: u32, decision: Decision) -> Result<()> {
    // La partie (corps, note, en-tête) qui porte ce suivi.
    for part in docx.story_parts() {
        let Some(src) = docx.part(&part)? else { continue };
        let doc = xml::parse(&src)?;
        let marks = marks_of(&doc, id);
        if marks.is_empty() {
            continue;
        }
        let out = settle_marks(&src, &marks, decision)?;
        docx.set_part(&part, out);
        return crate::story::drop_orphan_notes(docx);
    }
    err(format!("suivi {id} introuvable (déjà traité ?)"))
}

/// Le texte de la partie `src` une fois décidé le suivi que portent `marks`.
///
/// Une mise en forme appliquée d'un geste couvre plusieurs runs sous le même
/// identifiant : on les traite tous, d'un coup si leurs retouches ne se
/// touchent pas, sinon l'un après l'autre (paragraphes fusionnés à la suite).
fn settle_marks(src: &str, marks: &[Node], decision: Decision) -> Result<String> {
    let doc = marks[0].document();
    xml::require_w_prefix(doc)?;
    // Même genre seulement : LibreOffice réutilise des identifiants.
    let kind = change_kind(marks[0]);
    let marks: Vec<Node> = marks.iter().copied().filter(|n| change_kind(*n) == kind).collect();
    let mut edits: Vec<(Range<usize>, String)> = Vec::new();
    // Paragraphes touchés, à nettoyer ensuite.
    let mut zones: Vec<Range<usize>> = Vec::new();
    for node in &marks {
        let plan = plan(src, *node, decision)?;
        let p = node.ancestors().find(|a| is_w(*a, "p")).unwrap_or(*node).range();
        zones.push(plan.iter().fold(p, |z, (r, _)| z.start.min(r.start)..z.end.max(r.end)));
        edits.extend(plan);
    }
    edits.sort_by_key(|(r, _)| (r.start, r.end));
    if edits.windows(2).any(|w| w[0].0.end > w[1].0.start) {
        return settle_in_turn(src, marks[0], decision);
    }
    zones.sort_by_key(|z| z.start);
    zones.dedup_by(|z, before| {
        let touch = z.start < before.end;
        if touch {
            before.end = before.end.max(z.end);
        }
        touch
    });
    let moved = |at: usize| at.wrapping_add_signed(edits.iter().take_while(|(r, _)| r.end <= at).map(|(r, t)| t.len() as isize - r.len() as isize).sum());
    let zones: Vec<Range<usize>> = zones.iter().map(|z| moved(z.start)..moved(z.end)).collect();
    let mut out = xml::splice(src, edits)?;
    // Un suivi imbriqué traité (effacement d'un autre dans un ajout) peut
    // laisser l'ajout vide. De la fin vers le début : ce qui précède ne
    // bouge pas.
    let root = xml::start_tag(src, doc.root_element());
    for zone in zones.into_iter().rev() {
        out = crate::edit::drop_empty_revisions_in(out, zone, root)?;
    }
    if marks.iter().any(|n| drops_row(*n, decision)) { drop_empty_tables(out, &|_| false) } else { Ok(out) }
}

/// [`settle_marks`], un élément après l'autre, chacun relu dans le texte que
/// laisse le précédent.
fn settle_in_turn(src: &str, first: Node, decision: Decision) -> Result<String> {
    let (id, kind) = (id_of(first).unwrap_or(0), change_kind(first));
    let mut out = src.to_string();
    for _ in 0..10_000 {
        let doc = xml::parse(&out)?;
        let Some(node) = marks_of(&doc, id).into_iter().find(|n| change_kind(*n) == kind) else { break };
        let next = xml::splice(&out, plan(&out, node, decision)?)?;
        drop(doc);
        out = next;
    }
    drop_empty_tables(crate::edit::drop_empty_revisions(&out)?, &|_| false)
}

/// L'équation `eq` telle qu'elle était avant ce que `author` y a changé en
/// suivi. Ce qu'un autre y a noté reste en attente.
pub(crate) fn math_before(src: &str, eq: Node, author: &str) -> Result<String> {
    let root = xml::open_tag(src, eq.document().root_element());
    let mut whole = xml::under_root(&root, &src[eq.range()]);
    for _ in 0..10_000 {
        let doc = xml::parse(&whole)?;
        let Some(mark) = doc.descendants().find(|n| n.is_element() && change_kind(*n).is_some() && w_attr(*n, "author") == Some(author)) else { break };
        let next = xml::splice(&whole, plan(&whole, mark, Decision::Reject)?)?;
        drop(doc);
        whole = next;
    }
    let doc = xml::parse(&whole)?;
    Ok(doc.root_element().first_element_child().map_or_else(String::new, |n| whole[n.range()].to_string()))
}

/// Tous les suivis (d'un auteur, si précisé).
///
/// En quelques passes sur le XML, pas une par suivi : chaque passe relit la
/// partie une fois et traite d'un coup tous les suivis dont les retouches
/// ne se chevauchent pas ; ceux qu'une autre retouche englobe (suivi
/// imbriqué, paragraphes fusionnés à la suite) ou qui [`waits`] attendent la
/// passe suivante, qui les voit dans le XML déjà retouché, comme un
/// traitement un par un.
pub fn decide_all(docx: &mut Docx, decision: Decision, author: Option<&str>) -> Result<Batch> {
    // Les figures et les tableaux déplacés d'abord, chacun d'un bloc : refusé,
    // il retrouve sa place avec ses signets et ses commentaires.
    let moved = crate::moving::decide_all(docx, decision, author)?;
    let mut batch = decide_where(docx, decision, &|n: Node| author.is_none_or(|a| w_attr(n, "author") == Some(a)))?;
    batch.done += moved;
    Ok(batch)
}

/// Les suivis `ids` d'un coup (« accepter les retouches mineures ») : même
/// traitement que [`decide`] pour chacun (tous les éléments qui portent cet
/// identifiant et le genre de son premier élément), en quelques passes.
/// Un identifiant introuvable est rendu dans `skipped`.
pub fn decide_set(docx: &mut Docx, ids: &[u32], decision: Decision) -> Result<Batch> {
    let mut wanted: BTreeSet<u32> = ids.iter().copied().collect();
    // Genre du premier élément de chaque suivi (LibreOffice réutilise des
    // identifiants d'un genre à l'autre), et les gestes entiers dans les
    // équations.
    let mut kinds: BTreeMap<u32, String> = BTreeMap::new();
    for part in docx.story_parts() {
        let Some(src) = docx.part(&part)? else { continue };
        let doc = xml::parse(&src)?;
        let mut first: BTreeMap<u32, (Node, String)> = BTreeMap::new();
        for n in doc.descendants().filter(|n| n.is_element()) {
            if let (Some(id), Some(kind)) = (id_of(n), change_kind(n)) {
                first.entry(id).or_insert((n, kind));
            }
        }
        for id in ids.iter().filter(|id| !kinds.contains_key(id)) {
            if let Some((n, _)) = first.get(id) {
                wanted.extend(math_group(*n));
            }
        }
        for (id, (_, kind)) in first {
            if wanted.contains(&id) {
                kinds.entry(id).or_insert(kind);
            }
        }
    }
    let mut batch = decide_where(docx, decision, &|n: Node| id_of(n).is_some_and(|id| kinds.get(&id).is_some_and(|k| change_kind(n).as_ref() == Some(k))))?;
    batch.skipped.extend(wanted.iter().filter(|id| !kinds.contains_key(id)));
    batch.skipped.sort_unstable();
    batch.skipped.dedup();
    Ok(batch)
}

fn decide_where(docx: &mut Docx, decision: Decision, keep: &dyn Fn(Node) -> bool) -> Result<Batch> {
    let mut skipped: BTreeSet<u32> = BTreeSet::new();
    let mut done: BTreeSet<u32> = BTreeSet::new();
    for part in docx.story_parts() {
        let Some(mut src) = docx.part(&part)? else { continue };
        // Chaque passe traite au moins un suivi ; une longue suite de
        // paragraphes fusionnés se règle en log(n) passes.
        for _ in 0..10_000 {
            let doc = xml::parse(&src)?;
            let mut edits: Vec<(Range<usize>, String)> = Vec::new();
            let mut taken: Vec<Range<usize>> = Vec::new();
            let mut deferred = false;
            let mut rows = false;
            let refused = skipped.len();
            for node in doc.descendants() {
                let open = |n: Node| !id_of(n).is_some_and(|i| skipped.contains(&i)) && keep(n);
                if !node.is_element() || change_kind(node).is_none() || !open(node) {
                    continue;
                }
                let r = node.range();
                if overlaps(&taken, &r) || waits(node, decision, &open) {
                    deferred = true;
                    continue;
                }
                let id = id_of(node).unwrap_or(0);
                match plan(&src, node, decision) {
                    Ok(plan) => {
                        if plan.iter().any(|(pr, _)| overlaps(&taken, pr)) {
                            deferred = true;
                            continue;
                        }
                        for (pr, text) in plan {
                            insert_sorted(&mut taken, pr.clone());
                            edits.push((pr, text));
                        }
                        rows |= drops_row(node, decision);
                        done.insert(id);
                    }
                    Err(_) => {
                        skipped.insert(id);
                    }
                }
            }
            drop(doc);
            // Rien de fait ni de refusé : ce qui attend attendrait toujours.
            deferred &= !edits.is_empty() || skipped.len() > refused;
            if !edits.is_empty() {
                src = xml::splice(&src, edits)?;
            }
            if rows {
                let open = |n: Node| !id_of(n).is_some_and(|i| skipped.contains(&i)) && keep(n);
                src = drop_empty_tables(src, &|tr| row_goes(tr, decision, &open))?;
            }
            if !deferred {
                break;
            }
        }
        let out = crate::edit::drop_empty_revisions(&src)?;
        docx.set_part(&part, out);
    }
    crate::story::drop_orphan_notes(docx)?;
    Ok(Batch { done: done.len(), skipped: skipped.into_iter().collect() })
}

/// `r` chevauche-t-il l'une des plages (triées, disjointes) de `taken` ?
/// Deux plages qui se touchent ne se chevauchent pas.
fn overlaps(taken: &[Range<usize>], r: &Range<usize>) -> bool {
    let i = taken.partition_point(|t| t.end <= r.start);
    taken.get(i).is_some_and(|t| t.start < r.end)
}

fn insert_sorted(taken: &mut Vec<Range<usize>>, r: Range<usize>) {
    let i = taken.partition_point(|t| t.start < r.start);
    taken.insert(i, r);
}

/// Ancien traitement, un suivi après l'autre (une relecture du XML par
/// suivi) : gardé comme référence pour les tests de [`decide_all`].
#[doc(hidden)]
pub fn decide_all_one_by_one(docx: &mut Docx, decision: Decision, author: Option<&str>) -> Result<Batch> {
    let mut batch = Batch::default();
    let mut skipped: BTreeSet<u32> = BTreeSet::new();
    let mut done: BTreeSet<u32> = BTreeSet::new();
    for part in docx.story_parts() {
    while let Some(src) = docx.part(&part)? {
        let doc = xml::parse(&src)?;
        let open = |n: Node| !id_of(n).is_some_and(|i| skipped.contains(&i)) && author.is_none_or(|a| w_attr(n, "author") == Some(a));
        let next = doc.descendants().find(|n| n.is_element() && change_kind(*n).is_some() && open(*n) && !waits(*n, decision, &open));
        let Some(node) = next else { break };
        let id = id_of(node).unwrap_or(0);
        match plan(&src, node, decision).and_then(|e| drop_empty_tables(xml::splice(&src, e)?, &|tr| row_goes(tr, decision, &open))) {
            Ok(out) => {
                docx.set_part(&part, out);
                done.insert(id);
            }
            Err(_) => {
                skipped.insert(id);
            }
        }
        if done.len() + skipped.len() > 100_000 {
            break;
        }
    }
    if let Some(src) = docx.part(&part)? {
        let out = crate::edit::drop_empty_revisions(&src)?;
        docx.set_part(&part, out);
    }
    }
    crate::story::drop_orphan_notes(docx)?;
    batch.done = done.len();
    batch.skipped = skipped.into_iter().collect();
    Ok(batch)
}

pub(crate) fn plan(src: &str, node: Node, decision: Decision) -> Result<Vec<(Range<usize>, String)>> {
    let kind = change_kind(node).unwrap_or_default();
    use Decision::*;
    // Marque d'une structure d'équation (m:fPr/m:ctrlPr/w:ins|w:del) : la
    // structure entière part (ajout refusé, suppression acceptée) ou reste.
    let ctrl = node.parent().filter(|c| c.tag_name().namespace() == Some(xml::M) && c.tag_name().name() == "ctrlPr");
    if let Some(ctrl) = ctrl {
        let removes = matches!((kind.as_str(), decision), ("ins" | "moveTo", Reject) | ("del" | "moveFrom", Accept));
        let structure = ctrl.parent().filter(|pr| pr.tag_name().name().ends_with("Pr")).and_then(|pr| pr.parent()).filter(|s| s.tag_name().namespace() == Some(xml::M));
        return Ok(match (removes, structure) {
            (true, Some(s)) => vec![(s.range(), String::new())],
            (true, None) => vec![(node.range(), String::new())],
            (false, _) => vec![(node.range(), inner_range(node).map(|r| src[r].to_string()).unwrap_or_default())],
        });
    }
    Ok(match (kind.as_str(), decision) {
        ("ins" | "moveTo", Accept) | ("del" | "moveFrom", Reject) => vec![(node.range(), unwrap(src, node, decision == Reject))],
        ("ins" | "moveTo", Reject) | ("del" | "moveFrom", Accept) => vec![(node.range(), kept(src, node, &|_| false).all)],
        ("paragraph-ins", Accept) | ("paragraph-del", Reject) => vec![(node.range(), String::new())],
        ("paragraph-ins", Reject) | ("paragraph-del", Accept) => merge_with_next(src, node, decision)?,
        ("row-ins", Accept) | ("row-del", Reject) => vec![(node.range(), String::new())],
        ("row-ins", Reject) | ("row-del", Accept) => {
            let tr = node.parent().and_then(|p| p.parent()).filter(|n| is_w(*n, "tr"));
            take_away(src, tr.ok_or_else(|| DocxError("ligne de tableau introuvable".into()))?, decision)
        }
        ("format", Accept) => vec![(node.range(), String::new())],
        ("format", Reject) => reject_format(src, node)?,
        _ => return err("ce type de modification se traite dans Word (cellules de tableau)"),
    })
}

/// Contenu d'un suivi sans son enveloppe ; pour une suppression refusée,
/// le texte supprimé redevient du texte.
fn unwrap(src: &str, node: Node, restore_deleted: bool) -> String {
    let Some(r) = inner_range(node) else { return String::new() };
    let inner = &src[r];
    if restore_deleted {
        inner
            .replace("<w:delText", "<w:t")
            .replace("</w:delText>", "</w:t>")
            .replace("<w:delInstrText", "<w:instrText")
            .replace("</w:delInstrText>", "</w:instrText>")
    } else {
        inner.to_string()
    }
}

/// Ce qu'on garde d'un passage effacé, pour ne rien laisser de bancal.
pub(crate) struct Kept {
    /// Tout, dans l'ordre du texte.
    pub all: String,
    /// Les seules bornes (commentaires, signets…) : elles ont aussi leur
    /// place entre deux blocs.
    pub marks: String,
    /// Les seuls runs (les appels de commentaire) : il leur faut un paragraphe.
    pub runs: String,
}

/// Les bornes et les appels de commentaire que contient `node`, et les runs
/// que `hold` désigne, entiers et dans leur suivi.
pub(crate) fn kept(src: &str, node: Node, hold: &dyn Fn(Node) -> bool) -> Kept {
    kept_but(src, node, hold, &[])
}

/// [`kept`], sans regarder dans les cellules `spared` : elles restent.
pub(crate) fn kept_but(src: &str, node: Node, hold: &dyn Fn(Node) -> bool, spared: &[Node]) -> Kept {
    let mut out = Kept { all: String::new(), marks: String::new(), runs: String::new() };
    let mut skip_until = 0;
    for d in node.descendants().filter(|n| n.is_element()) {
        let r = d.range();
        if r.start < skip_until {
            continue;
        }
        if spared.contains(&d) {
            skip_until = r.end;
            continue;
        }
        if is_range_mark(d) && !is_w(d, "proofErr") {
            out.all.push_str(&src[r.clone()]);
            out.marks.push_str(&src[r]);
            continue;
        }
        if !is_w(d, "r") {
            continue;
        }
        let run = if hold(d) {
            match d.parent().filter(|p| RevKind::of(*p).is_some()) {
                Some(rev) => format!("{}{}</w:{}>", open_tag(src, rev), &src[r.clone()], rev.tag_name().name()),
                None => src[r.clone()].to_string(),
            }
        } else if let Some(call) = w_child(d, "commentReference") {
            let rpr = w_child(d, "rPr").map_or("", |n| &src[n.range()]);
            format!("<w:r>{rpr}{}</w:r>", &src[call.range()])
        } else {
            continue;
        };
        out.all.push_str(&run);
        out.runs.push_str(&run);
        skip_until = r.end;
    }
    out
}

/// Ce qu'on garde d'un fragment, relu sous la balise racine de sa partie.
pub(crate) fn kept_markers_in(root_open: &str, raw: &str) -> Result<String> {
    let wrapped = xml::under_root(root_open, raw);
    let doc = xml::parse(&wrapped)?;
    Ok(kept(&wrapped, doc.root_element(), &|_| false).all)
}

/// Le suivi `node` retire-t-il sa ligne de tableau ?
fn drops_row(node: Node, decision: Decision) -> bool {
    matches!((change_kind(node).as_deref(), decision), (Some("row-ins"), Decision::Reject) | (Some("row-del"), Decision::Accept))
}

/// Une ligne de tableau qu'un suivi encore ouvert fera partir.
fn row_goes(tr: Node, decision: Decision, open: &dyn Fn(Node) -> bool) -> bool {
    ["ins", "del"].iter().filter_map(|k| row_rev(tr, k)).any(|m| drops_row(m, decision) && open(m))
}

/// … ou sa marque de paragraphe ?
fn drops_mark(node: Node, decision: Decision) -> bool {
    matches!((change_kind(node).as_deref(), decision), (Some("paragraph-ins"), Decision::Reject) | (Some("paragraph-del"), Decision::Accept))
}

/// Une marque de paragraphe qui part devant un tableau attend son tour : ce
/// que deviennent son texte et les tableaux qui l'entourent (`open` : les
/// suivis à décider) dit s'il reste un paragraphe, et lequel vient ensuite.
/// L'ancien état d'un paragraphe attend que parte l'Entrée qui le précède.
fn waits(node: Node, decision: Decision, open: &dyn Fn(Node) -> bool) -> bool {
    let after_break = |p| neighbour(p, false, &|_| false).is_some_and(|q| is_w(q, "p") && mark_revs(q).any(|(_, n)| drops_mark(n, decision) && open(n)));
    if is_w(node, "pPrChange") {
        return decision == Decision::Reject && node.ancestors().find(|n| is_w(*n, "p")).is_some_and(after_break);
    }
    if !drops_mark(node, decision) {
        return false;
    }
    let Some(p) = node.ancestors().find(|n| is_w(*n, "p")) else { return false };
    let Some(next) = neighbour(p, true, &|_| false).filter(|n| !is_w(*n, "p")) else { return false };
    let busy = |b: Node| b.descendants().any(|n| n.is_element() && n.id() != node.id() && change_kind(n).is_some() && open(n));
    busy(p) || busy(next) || neighbour(p, false, &|_| false).is_some_and(|n| is_w(n, "tbl") && busy(n))
}

/// Retire une ligne de tableau ou un paragraphe. Ses bornes restent à sa
/// place ; ses appels de commentaire, qui vivent dans un paragraphe, passent
/// au suivant, sauf s'il est dans une ligne qui part aussi. Une cellule
/// fusionnée qui continue dans la ligne suivante y garde son contenu.
fn take_away(src: &str, b: Node, decision: Decision) -> Vec<(Range<usize>, String)> {
    let tbl = b.ancestors().skip(1).find(|a| is_w(*a, "tbl")).filter(|_| is_w(b, "tr"));
    let heirs = tbl.map_or(Vec::new(), |t| tables::heirs(t, &|tr| tr.id() == b.id()));
    let spared: Vec<Node> = heirs.iter().map(|(from, _)| *from).collect();
    let Kept { marks, runs, .. } = kept_but(src, b, &|_| false, &spared);
    let mut edits = vec![(b.range(), marks)];
    edits.extend(heirs.iter().flat_map(|(from, to)| tables::hand_over(src, *from, *to)));
    if runs.is_empty() {
        return edits;
    }
    let going = if decision == Decision::Accept { "del" } else { "ins" };
    let stays = |p: &Node| !p.ancestors().any(|a| is_w(a, "tr") && row_rev(a, going).is_some() || heirs.iter().any(|(_, to)| to.id() == a.id()));
    let story = b.ancestors().skip(1).find(|a| ["body", "footnote", "endnote", "hdr", "ftr", "txbxContent"].iter().any(|k| is_w(*a, k)));
    let paras: Vec<Node> = story.into_iter().flat_map(|s| s.descendants()).filter(|n| is_w(*n, "p")).filter(stays).collect();
    let after = paras.iter().find(|p| p.range().start >= b.range().end);
    if let Some(home) = after.or_else(|| paras.iter().rfind(|p| p.range().end <= b.range().start)) {
        edits.push(head_edit(src, *home, runs));
    }
    edits
}

/// Supprime la marque de fin du paragraphe : il ne fait plus qu'un avec le
/// suivant, dont il prend la marque. Comme dans Word, il garde sa mise en
/// forme (un titre reste un titre) s'il lui reste du texte une fois tout
/// décidé, sinon celle du suivant. Vides tous les deux, une Entrée refusée
/// rend au paragraphe celle d'avant. Une Entrée n'a rien changé à la mise en
/// forme : refusée, celle du suivant garde l'ancien état qu'elle note.
fn merge_with_next(src: &str, marker: Node, decision: Decision) -> Result<Vec<(Range<usize>, String)>> {
    let p = marker.ancestors().find(|n| is_w(*n, "p")).ok_or_else(|| DocxError("paragraphe introuvable".into()))?;
    let next = neighbour(p, true, &|_| false);
    let Some(next) = next.filter(|n| is_w(*n, "p")) else {
        // Un paragraphe vidé devant un tableau part avec sa marque, sauf
        // entre deux tableaux, qui n'en feraient plus qu'un.
        let apart = neighbour(p, false, &|_| false).is_some_and(|n| is_w(n, "tbl"));
        if next.is_some_and(|n| !is_w(n, "sectPr")) && !apart && !holds(p, None) && !has_section(p) {
            return Ok(take_away(src, p, decision));
        }
        // Dernier paragraphe d'une cellule, ou qui porte du texte : Word
        // garde la marque ; on retire seulement le suivi.
        return Ok(vec![(marker.range(), String::new())]);
    };
    if has_section(p) {
        return err("cette marque porte un saut de section : à traiter dans Word");
    }
    let view = Some(if decision == Decision::Accept { View::Now } else { View::Before });
    let own = |n: Node| w_child(n, "pPr").into_iter().flat_map(|x| x.children()).filter(|c| c.is_element() && !["rPr", "sectPr", "pPrChange"].iter().any(|k| is_w(*c, k))).map(|c| &src[c.range()]).collect::<String>();
    let mine = match decision {
        Decision::Accept => reads(p, view),
        Decision::Reject => (reads(p, view) || !reads(next, view)) && own(p) != own(next),
    };
    let look = if mine { p } else { next };
    let mut out = open_tag(src, next);
    out.push_str(&merged_ppr(src, look, next, None));
    if let Some(r) = content_after_ppr(p) {
        out.push_str(&src[r]);
    }
    // Word laisse parfois des balises de plage (fin de déplacement, signet)
    // entre les deux paragraphes : elles suivent le texte.
    for n in p.next_siblings().skip(1).take_while(|n| *n != next).filter(|n| n.is_element()) {
        out.push_str(&src[n.range()]);
    }
    if let Some(r) = content_after_ppr(next) {
        out.push_str(&src[r]);
    }
    out.push_str("</w:p>");
    Ok(vec![(p.range().start..next.range().end, out)])
}

fn reject_format(src: &str, change: Node) -> Result<Vec<(Range<usize>, String)>> {
    let name = change.tag_name().name();
    let parent = change.parent().ok_or_else(|| crate::DocxError("mise en forme orpheline".into()))?;
    let old = change.children().find(|n| n.is_element());
    let old_inner = old.and_then(inner_range).map(|r| src[r].to_string()).unwrap_or_default();
    let Some(parent_inner) = inner_range(parent) else { return err("mise en forme vide") };
    let keep = |names: &[&str]| -> String {
        parent.children().filter(|n| n.is_element() && n.tag_name().namespace() == Some(W) && names.contains(&n.tag_name().name())).map(|n| &src[n.range()]).collect()
    };
    let new_inner = match name {
        "rPrChange" => format!("{}{old_inner}", keep(&["ins", "del", "moveFrom", "moveTo"])),
        "pPrChange" => format!("{old_inner}{}", keep(&["rPr", "sectPr"])),
        // Les en-têtes d'une section ne sont pas suivis.
        "sectPrChange" => format!("{}{old_inner}", keep(&["headerReference", "footerReference"])),
        _ => return err("cette mise en forme se traite dans Word (tableau)"),
    };
    Ok(vec![(parent_inner, new_inner)])
}
