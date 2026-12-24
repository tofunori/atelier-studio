//! Ce que deux des vues du panneau ne montrent pas : la Lecture (tous les
//! suivis acceptés) et l'Original (tous refusés). Une ligne de tableau barrée
//! n'est pas dans la Lecture, ni un paragraphe barré en entier, marque
//! comprise. Un paragraphe vidé, lui, garde sa ligne vide, sauf quand la
//! marque du précédent est barrée : il ne fait alors que finir son texte. Une
//! cellule fusionnée qui continue sous une ligne barrée reste : la ligne
//! suivante la reprend.

use crate::erase::{neighbour, row_rev, rows_of};
use crate::math::View;
use crate::structure::{holds, mark_revs, reads};
use crate::tables;
use crate::walk::ParaRef;
use crate::xml::is_w;
use roxmltree::{Node, NodeId};
use std::collections::{HashMap, HashSet};

/// Paragraphes d'une histoire que `view` ne montre pas, à leur rang.
pub(crate) fn hidden(paragraphs: &[ParaRef], view: View) -> Vec<bool> {
    let now = view == View::Now;
    let no_row_in = |row: Node| row_rev(row, if now { "del" } else { "ins" }).is_some();
    let mut out = Vec::with_capacity(paragraphs.len());
    // Cellules (`None` : hors des tableaux) où du texte attend sa suite : la
    // marque qui le finirait n'est pas dans la vue. `ends` : de même pour un
    // champ qui finit là, sans rien montrer.
    let mut open: HashSet<Option<NodeId>> = HashSet::new();
    let mut ends: HashSet<Option<NodeId>> = HashSet::new();
    // Par tableau, les cellules d'une ligne absente que la suivante reprend.
    let mut kept: HashMap<NodeId, HashSet<NodeId>> = HashMap::new();
    let mut goes_on = |tbl: Node, tc: NodeId| {
        let cells = kept.entry(tbl.id()).or_insert_with(|| tables::heirs(tbl, &no_row_in).into_iter().map(|(from, _)| from.id()).collect());
        cells.contains(&tc)
    };
    for (k, p) in paragraphs.iter().map(|p| p.node).enumerate() {
        let mut no_row = false;
        for tc in p.ancestors().filter(|n| is_w(*n, "tc")) {
            let Some(row) = tc.ancestors().find(|n| is_w(*n, "tr")) else { continue };
            if no_row_in(row) {
                no_row |= !row.ancestors().find(|n| is_w(*n, "tbl")).is_some_and(|tbl| goes_on(tbl, tc.id()));
            } else {
                // Une ligne que la vue montre coupe le texte autour du tableau.
                open.remove(&cell_of(row));
                ends.remove(&cell_of(row));
            }
        }
        let cell = cell_of(p);
        // La dernière marque d'une cellule, ou de l'histoire, reste toujours.
        let last = paragraphs.get(k + 1).is_none_or(|next| cell.is_some_and(|c| !next.node.ancestors().any(|a| a.id() == c)));
        let no_mark = !last && mark_revs(p).any(|(kind, _)| kind.removes() == now);
        let joined = open.contains(&cell);
        let text = (no_mark || joined) && reads(p, Some(view));
        let bare = no_mark && !joined && !text;
        if !bare {
            ends.remove(&cell);
        } else if holds(p, Some(view)) {
            ends.insert(cell);
        }
        // La fin d'un champ demande un paragraphe : devant un tableau, où elle
        // ne peut pas rejoindre le suivant, il lui reste une ligne vide.
        let stands = bare && ends.contains(&cell) && neighbour(p, true, &|t| is_w(t, "tbl") && rows_of(t).into_iter().all(no_row_in)).is_some_and(|n| !is_w(n, "p"));
        out.push(no_row || ((no_mark || joined) && !text && !stands));
        if no_mark && (text || joined) {
            open.insert(cell);
        } else {
            open.remove(&cell);
        }
    }
    out
}

/// La cellule où se trouve `n`.
fn cell_of(n: Node) -> Option<NodeId> {
    n.ancestors().skip(1).find(|a| is_w(*a, "tc")).map(|a| a.id())
}
