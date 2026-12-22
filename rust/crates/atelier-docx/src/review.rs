//! Accepter ou refuser un suivi de modifications.

use crate::model::change_kind;
use crate::walk::content_after_ppr;
use crate::xml::{self, W, id_of, inner_range, is_w, open_tag, w_attr, w_child};
use crate::{DOCUMENT, Docx, Result, err};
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
pub fn decide(docx: &mut Docx, id: u32, decision: Decision) -> Result<()> {
    decide_group(docx, id, decision).map(|_| ())
}

/// [`decide`], qui rend les suivis décidés avec `id` (son geste dans une
/// équation, `id` compris) : une suite de décisions saute ceux-là.
pub fn decide_group(docx: &mut Docx, id: u32, decision: Decision) -> Result<Vec<u32>> {
    // Une seule lecture du XML dans le cas courant : dans un gros manuscrit,
    // chacune coûte plus que la décision elle-même.
    for part in docx.story_parts() {
        let Some(src) = docx.part(&part)? else { continue };
        let doc = xml::parse(&src)?;
        let marks = marks_of(&doc, id);
        let Some(&node) = marks.first() else { continue };
        // Figure déplacée : l'ancienne place et la nouvelle se décident ensemble.
        if part == DOCUMENT
            && crate::figure::near_drawing(node)
            && let Some(ids) = crate::figure::settle(docx, id, decision)?
        {
            return Ok(ids);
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

/// Marques du même geste que `node` dans son équation (vide hors équation).
fn math_group(node: Node) -> Vec<u32> {
    let Some(eq) = node.ancestors().find(|a| a.tag_name().namespace() == Some(xml::M) && matches!(a.tag_name().name(), "oMath" | "oMathPara")) else { return Vec::new() };
    let same = |n: Node| w_attr(n, "author") == w_attr(node, "author") && w_attr(n, "date") == w_attr(node, "date");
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
    Ok(out)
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
    crate::edit::drop_empty_revisions(&out)
}

/// Tous les suivis (d'un auteur, si précisé).
///
/// En quelques passes sur le XML, pas une par suivi : chaque passe relit la
/// partie une fois et traite d'un coup tous les suivis dont les retouches
/// ne se chevauchent pas ; ceux qu'une autre retouche englobe (suivi
/// imbriqué, paragraphes fusionnés à la suite) attendent la passe suivante,
/// qui les voit dans le XML déjà retouché, comme un traitement un par un.
pub fn decide_all(docx: &mut Docx, decision: Decision, author: Option<&str>) -> Result<Batch> {
    // Les figures déplacées d'abord, chacune d'un bloc : refusée, elle
    // retrouve sa place avec ses signets et ses commentaires.
    let moved = crate::figure::settle_all(docx, decision, author)?;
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
            for node in doc.descendants() {
                if !node.is_element() || change_kind(node).is_none() || id_of(node).is_some_and(|i| skipped.contains(&i)) || !keep(node) {
                    continue;
                }
                let r = node.range();
                if overlaps(&taken, &r) {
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
                        done.insert(id);
                    }
                    Err(_) => {
                        skipped.insert(id);
                    }
                }
            }
            drop(doc);
            if edits.is_empty() {
                break;
            }
            src = xml::splice(&src, edits)?;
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
        let next = doc.descendants().find(|n| {
            n.is_element()
                && change_kind(*n).is_some()
                && !id_of(*n).is_some_and(|i| skipped.contains(&i))
                && author.is_none_or(|a| w_attr(*n, "author") == Some(a))
        });
        let Some(node) = next else { break };
        let id = id_of(node).unwrap_or(0);
        match plan(&src, node, decision).and_then(|e| xml::splice(&src, e)) {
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

fn plan(src: &str, node: Node, decision: Decision) -> Result<Vec<(Range<usize>, String)>> {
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
        ("ins" | "moveTo", Reject) | ("del" | "moveFrom", Accept) => vec![(node.range(), kept_markers(src, node))],
        ("paragraph-ins", Accept) | ("paragraph-del", Reject) => vec![(node.range(), String::new())],
        ("paragraph-ins", Reject) | ("paragraph-del", Accept) => merge_with_next(src, node)?,
        ("row-ins", Accept) | ("row-del", Reject) => vec![(node.range(), String::new())],
        ("row-ins", Reject) | ("row-del", Accept) => {
            let tr = node.parent().and_then(|p| p.parent()).filter(|n| is_w(*n, "tr"));
            match tr {
                Some(tr) => vec![(tr.range(), String::new())],
                None => return err("ligne de tableau introuvable"),
            }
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

/// Ce qu'on garde d'un passage effacé : les bornes de commentaires et de
/// signets, et les appels de commentaire, pour ne rien laisser de bancal.
fn kept_markers(src: &str, node: Node) -> String {
    let mut out = String::new();
    let mut skip_until = 0;
    for d in node.descendants().filter(|n| n.is_element()) {
        if d.range().start < skip_until {
            continue;
        }
        if d.tag_name().namespace() != Some(W) {
            continue;
        }
        match d.tag_name().name() {
            "commentRangeStart" | "commentRangeEnd" | "bookmarkStart" | "bookmarkEnd" | "permStart" | "permEnd" | "moveFromRangeStart" | "moveFromRangeEnd" | "moveToRangeStart"
            | "moveToRangeEnd" => out.push_str(&src[d.range()]),
            "r" if w_child(d, "commentReference").is_some() => {
                let rpr = w_child(d, "rPr").map(|n| &src[n.range()]).unwrap_or("");
                let reference = &src[w_child(d, "commentReference").unwrap().range()];
                out.push_str(&format!("<w:r>{rpr}{reference}</w:r>"));
                skip_until = d.range().end;
            }
            _ => {}
        }
    }
    out
}

/// Les mêmes bornes, d'un fragment relu sous la balise racine de sa partie.
pub(crate) fn kept_markers_in(root_open: &str, raw: &str) -> Result<String> {
    let wrapped = xml::under_root(root_open, raw);
    let doc = xml::parse(&wrapped)?;
    Ok(kept_markers(&wrapped, doc.root_element()))
}

/// Supprime la marque de fin du paragraphe : son texte rejoint le suivant,
/// qui garde ses propriétés (c'est la marque qui porte la mise en forme).
fn merge_with_next(src: &str, marker: Node) -> Result<Vec<(Range<usize>, String)>> {
    let p = marker.ancestors().find(|n| is_w(*n, "p")).ok_or_else(|| crate::DocxError("paragraphe introuvable".into()))?;
    // Word laisse parfois des balises de plage (fin de déplacement, signet)
    // entre les deux paragraphes : on les traverse et on les garde.
    let between: Vec<Node> = p.next_siblings().skip(1).filter(|n| n.is_element()).take_while(|n| crate::structure::is_range_mark(*n)).collect();
    let next = p.next_siblings().skip(1).filter(|n| n.is_element()).find(|n| !crate::structure::is_range_mark(*n));
    let Some(next) = next.filter(|n| is_w(*n, "p")) else {
        // Dernier paragraphe d'une cellule ou suivi d'un tableau : Word garde
        // la marque ; on retire seulement le suivi.
        return Ok(vec![(marker.range(), String::new())]);
    };
    if w_child(p, "pPr").and_then(|ppr| w_child(ppr, "sectPr")).is_some() {
        return err("cette marque porte un saut de section : à traiter dans Word");
    }
    let mut out = open_tag(src, next);
    if let Some(ppr) = w_child(next, "pPr") {
        out.push_str(&src[ppr.range()]);
    }
    if let Some(r) = content_after_ppr(p) {
        out.push_str(&src[r]);
    }
    for n in &between {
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
        _ => return err("cette mise en forme se traite dans Word (tableau ou section)"),
    };
    Ok(vec![(parent_inner, new_inner)])
}
