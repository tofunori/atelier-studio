//! Lignes et colonnes de tableau.
//!
//! Une ligne s'ajoute ou se supprime en suivi comme dans Word (marque
//! `w:ins`/`w:del` dans `w:trPr`, contenu barré). Les colonnes changent
//! directement : Word ne les suit pas de façon fiable d'une version à l'autre.
//! Les autres retouches (créer, fusionner, bordures) sont dans `table_edit`.

use crate::edit::{fresh_para_ids, next_ids};
use crate::erase::{Erased, Eraser, own_row, row_rev, rows_of};
use crate::layout::page_in;
use crate::model::change_kind;
use crate::moving::Move;
use crate::review::kept;
use crate::story::{parse_ref, ranked};
use crate::structure::marker;
use crate::table_draft::Draft;
use crate::table_move::moves;
use crate::table_style::TableStyles;
use crate::tables::Frame;
use crate::walk::{self, RevKind};
use crate::xml::{self, id_of, is_w, w_attr};
use crate::{Docx, DocxError, Result, Signature, err};
use roxmltree::{Document, Node};
use std::collections::{HashMap, HashSet};
use std::ops::Range;

/// Des rangées voisines ajoutées, ou barrées, d'un même geste, avec ce qu'il
/// a touché dedans : un tableau supprimé se lit et se décide d'un coup, pas
/// cellule par cellule.
pub(crate) struct RowGesture {
    /// Ses suivis, dans l'ordre du texte : celui de sa première rangée d'abord.
    pub ids: Vec<u32>,
    /// « tableau », « ligne de tableau » ou « 3 lignes de tableau ».
    pub name: String,
}

/// La marque d'une rangée barrée (d'abord) ou ajoutée.
fn row_mark<'a, 'i>(tr: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    row_rev(tr, "del").or_else(|| row_rev(tr, "ins"))
}

/// Les gestes sur des rangées entières sous `root`, dans l'ordre du texte.
/// `moved` : les tableaux déplacés, dont l'ancienne place et la nouvelle font
/// déjà un geste à elles deux.
pub(crate) fn row_gestures(root: Node, moved: &[Move]) -> Vec<RowGesture> {
    let uses = |nodes: &[Node]| {
        let mut n: HashMap<u32, usize> = HashMap::new();
        for id in nodes.iter().flat_map(|n| n.descendants()).filter(|n| change_kind(*n).is_some()).filter_map(id_of) {
            *n.entry(id).or_default() += 1;
        }
        n
    };
    let everywhere = uses(&[root]);
    let alike = |a: Node, b: Node| match (row_mark(a), row_mark(b)) {
        (Some(m), Some(n)) => m.tag_name() == n.tag_name() && ["author", "date"].iter().all(|k| w_attr(m, k) == w_attr(n, k)),
        _ => false,
    };
    let mut out: Vec<RowGesture> = Vec::new();
    // Rangées déjà prises : un tableau logé dans l'une d'elles part avec elle.
    let mut taken: Vec<Range<usize>> = moved.iter().flat_map(|m| m.old.iter().chain(&m.new)).map(|b| b.range()).collect();
    for tbl in root.descendants().filter(|n| is_w(*n, "tbl")) {
        if taken.iter().any(|r| r.contains(&tbl.range().start)) {
            continue;
        }
        let rows = rows_of(tbl);
        for run in rows.chunk_by(|a, b| alike(*a, *b)) {
            let Some(first) = row_mark(run[0]) else { continue };
            // Ce qu'on ajoute dans une rangée ajoutée part ou reste avec
            // elle ; dans une rangée barrée, ce qui l'était déjà garde son sort.
            let added = is_w(first, "ins");
            let same = |n: Node| w_attr(n, "author") == w_attr(first, "author") && (added || w_attr(n, "date") == w_attr(first, "date"));
            let kinds: &[&str] = if added { &["ins", "moveTo", "paragraph-ins", "row-ins"] } else { &["del", "moveFrom", "paragraph-del", "row-del"] };
            // Un identifiant qui sert aussi ailleurs (LibreOffice en
            // réutilise) reste à part : rien ne doit être caché.
            let here = uses(run);
            let mut ids: Vec<u32> = Vec::new();
            let mut seen: HashSet<u32> = HashSet::new();
            for n in run.iter().flat_map(|tr| tr.descendants()) {
                let Some(id) = id_of(n).filter(|_| change_kind(n).is_some_and(|k| kinds.contains(&k.as_str())) && same(n)) else { continue };
                if here.get(&id) == everywhere.get(&id) && seen.insert(id) {
                    ids.push(id);
                }
            }
            if ids.first().copied() != id_of(first) {
                continue;
            }
            taken.extend(run.iter().map(|tr| tr.range()));
            let name = match run.len() {
                n if n == rows.len() => "tableau".into(),
                1 => "ligne de tableau".into(),
                n => format!("{n} lignes de tableau"),
            };
            out.push(RowGesture { ids, name });
        }
    }
    out
}

/// Le geste sur des rangées entières dont fait partie le suivi `node`.
/// `captions` : les styles de légende du document.
pub(crate) fn row_gesture_of(node: Node, captions: &HashSet<String>) -> Option<RowGesture> {
    let id = id_of(node).filter(|_| node.ancestors().any(|a| is_w(a, "tr") && row_mark(a).is_some()))?;
    let root = node.document().root_element();
    row_gestures(root, &moves(root, captions)).into_iter().find(|g| g.ids.contains(&id))
}

/// Cellule où se trouve `n`, et son tableau.
fn cell_around<'a, 'i>(n: Node<'a, 'i>) -> Option<(Node<'a, 'i>, Node<'a, 'i>)> {
    let tc = n.ancestors().skip(1).find(|a| is_w(*a, "tc"))?;
    Some((tc, tc.ancestors().find(|a| is_w(*a, "tbl"))?))
}

/// Les cellules des paragraphes `a` et `b`, dans le plus petit tableau qui les
/// contient tous les deux.
fn cells_of<'a, 'i>(doc: &'a Document<'i>, a: &str, b: Option<&str>) -> Result<(Node<'a, 'i>, Node<'a, 'i>, Node<'a, 'i>)> {
    let story = parse_ref(a)?;
    let paras = walk::paragraphs_in(doc, &story.scope);
    let find = |r: &str| -> Result<Node<'a, 'i>> {
        let s = parse_ref(r)?;
        let k = crate::story::local_index(&paras, &s.local).filter(|_| (&s.part, &s.scope) == (&story.part, &story.scope));
        k.map(|k| paras[k].node).ok_or_else(|| DocxError(format!("paragraphe {r} introuvable")))
    };
    let cells = |n: Node<'a, 'i>| std::iter::successors(cell_around(n), |(tc, _)| cell_around(*tc));
    let first = find(a)?;
    if cells(first).next().is_none() {
        return err(format!("le paragraphe {a} n'est pas dans un tableau"));
    }
    let last = b.map_or(Ok(first), find)?;
    for (tc, tbl) in cells(first) {
        if let Some((other, _)) = cells(last).find(|(_, t)| *t == tbl) {
            return Ok((tc, other, tbl));
        }
    }
    err("ces cellules ne sont pas dans le même tableau")
}

/// Une place dans un tableau qu'on retouche : la rangée et la cellule.
pub(crate) type At = [usize; 2];

/// Où va le curseur après une retouche de tableau, et si le suivi la note.
#[derive(Debug, serde::Serialize)]
pub struct Landed {
    pub paragraph: String,
    pub at: usize,
    pub tracked: bool,
}

/// Le tableau tel que le fichier le porte, et ce qui l'entoure.
pub(crate) struct Around<'a, 'i> {
    pub src: &'a str,
    pub tbl: Node<'a, 'i>,
    /// Largeur du texte de la page, en vingtièmes de point.
    pub room: u32,
    pub styles: &'a TableStyles,
}

/// Ouvre le tableau de la cellule de `paragraph` (et de `to`), laisse
/// `change` le retoucher, et l'écrit. `change` reçoit les deux cellules et
/// rend celle où va le curseur.
pub(crate) fn rework(docx: &mut Docx, paragraph: &str, to: Option<&str>, change: impl for<'a, 'i> FnOnce(&mut Draft, [At; 2], &Around<'a, 'i>) -> Result<At>) -> Result<Landed> {
    let (story, src) = docx.story_src(paragraph)?;
    let sheet = docx.sheet()?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let (a, b, tbl) = cells_of(&doc, paragraph, to)?;
    let text = page_in(&doc, &sheet.styles).map_or(468.0, |p| p.width - p.left - p.right);
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let mut draft = Draft::read(&src, tbl, &paras, &Frame { styles: &sheet.tables, captions: &sheet.captions, text, flush: true })?;
    let at = |tc: Node| draft.find(tc.range().start).ok_or_else(|| DocxError("cellule introuvable".into()));
    let ends = [at(a)?, at(b)?];
    let home = change(&mut draft, ends, &Around { src: &src, tbl, room: (text * 20.0) as u32, styles: &sheet.tables })?;
    let k = draft.rank(home);
    // De nouvelles cellules ont leur identité si celles du fichier en ont.
    let fresh = if src.contains(" w14:paraId=\"") { draft.fresh() } else { 0 };
    let ids = fresh_para_ids(docx, &format!("{paragraph}{}", src.len()), fresh)?;
    let out = xml::splice(&src, vec![(tbl.range(), draft.write(ids))])?;
    drop(doc);
    docx.set_part(&story.part, out);
    Ok(Landed { paragraph: ranked(paragraph, k), at: 0, tracked: false })
}

/// `count` lignes vides au-dessus ou en dessous de celle du paragraphe. Une
/// cellule fusionnée qu'elles traversent s'étend sur elles ; sous l'en-tête,
/// elles prennent l'apparence des lignes qui le suivent.
pub fn insert_row(docx: &mut Docx, paragraph: &str, above: bool, count: usize, tracked: bool, sig: &Signature) -> Result<Landed> {
    let ids = next_ids(docx, count as u32)?;
    let landed = rework(docx, paragraph, None, |t, [at, _], _| {
        let ([r, k], reach) = t.seen(at);
        let col = t.rows[r].cells[k].slot.col;
        let last = reach.end - 1;
        let place = if above { r } else { reach.end };
        t.insert_rows(place, if above { r } else { last }, if above { r } else { t.look_below(last) }, count);
        for (row, id) in t.rows[place..place + count].iter_mut().zip(&ids).filter(|_| tracked) {
            row.mark("ins", marker("ins", *id, sig));
        }
        Ok(t.open_cell(place, col))
    })?;
    Ok(Landed { tracked, ..landed })
}

/// Supprime la ligne du paragraphe, et celles jusqu'à `to`. En suivi :
/// marquées supprimées, leur texte barré ; une ligne que l'auteur avait
/// lui-même ajoutée part sans trace. Toutes les lignes emportent le tableau.
/// Une cellule fusionnée qui continue plus bas garde son contenu.
pub fn delete_row(docx: &mut Docx, paragraph: &str, to: Option<&str>, tracked: bool, sig: &Signature) -> Result<Erased> {
    erase(docx, paragraph, to, tracked, sig, |eraser, rows, tbl| {
        let open: Vec<Node> = rows.iter().copied().filter(|tr| row_rev(*tr, "del").is_none()).collect();
        let Some(first) = open.first().copied() else {
            return err(if rows.len() > 1 { "ces lignes sont déjà supprimées en suivi : accepter ou refuser la suppression" } else { "cette ligne est déjà supprimée en suivi : accepter ou refuser la suppression" });
        };
        if let Some(i) = open.iter().filter(|tr| !own_row(**tr, sig)).find_map(|tr| row_rev(*tr, "ins")) {
            return err(format!("ligne ajoutée en suivi par {} : refuser cet ajout plutôt que la supprimer", w_attr(i, "author").unwrap_or("un autre auteur")));
        }
        eraser.drop_rows(tbl, &open);
        Ok(first)
    })
}

/// Supprime tout le tableau du paragraphe (celui qui le contient de plus
/// près). En suivi, ses lignes sont barrées.
pub fn delete_table(docx: &mut Docx, paragraph: &str, tracked: bool, sig: &Signature) -> Result<Erased> {
    erase(docx, paragraph, None, tracked, sig, |eraser, _, tbl| {
        if !eraser.drop_table(tbl) {
            return err("ce tableau est déjà supprimé en suivi : accepter ou refuser la suppression");
        }
        Ok(tbl)
    })
}

/// Efface ce que `drop` désigne : elle reçoit les lignes de `paragraph` à
/// `to` et leur tableau, et rend le bloc effacé, où tombe le curseur.
fn erase(docx: &mut Docx, paragraph: &str, to: Option<&str>, tracked: bool, sig: &Signature, drop: impl for<'a, 'i> Fn(&mut Eraser<'a, 'i>, &[Node<'a, 'i>], Node<'a, 'i>) -> Result<Node<'a, 'i>>) -> Result<Erased> {
    let (story, src) = docx.story_src(paragraph)?;
    let id = next_ids(docx, 1)?[0];
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let (a, b, tbl) = cells_of(&doc, paragraph, to)?;
    let rows = rows_of(tbl);
    let at = |tc: Node| rows.iter().position(|tr| tc.ancestors().any(|x| x == *tr)).unwrap_or(0);
    let (from, until) = (at(a).min(at(b)), at(a).max(at(b)));
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let mut eraser = Eraser::new(&src, &paras, id, tracked, sig);
    let block = drop(&mut eraser, &rows[from..=until], tbl)?;
    let from = eraser.rank_at(block.range().start);
    eraser.finish(docx, &story.part, paragraph, (from, 0))
}

/// `count` colonnes vides à gauche ou à droite de celle du paragraphe, de la
/// même largeur qu'elle ; les autres se resserrent, et le tableau garde sa
/// largeur.
pub fn insert_column(docx: &mut Docx, paragraph: &str, left: bool, count: usize) -> Result<Landed> {
    rework(docx, paragraph, None, |t, [at, _], around| {
        let ([r, k], _) = t.seen(at);
        let slot = t.rows[r].cells[k].slot;
        let g = if left { slot.col } else { slot.col + slot.span };
        t.insert_cols(g, left, count, around.room)?;
        Ok([r, t.rows[r].over(g).unwrap_or(k)])
    })
}

/// Supprime la colonne du paragraphe, et celles jusqu'à `to` ; les autres
/// prennent leur place. Toutes, elles emportent le tableau.
pub fn delete_column(docx: &mut Docx, paragraph: &str, to: Option<&str>, tracked: bool, sig: &Signature) -> Result<Landed> {
    let mut whole = false;
    let landed = rework(docx, paragraph, to, |t, [a, b], around| {
        let rect = t.rect(a, b);
        if rect.cols.len() == t.grid.len() {
            whole = true;
            return Ok(a);
        }
        for at @ [r, k] in t.lost_with(&rect.cols) {
            let from = &t.rows[r].cells[k].from;
            let Some(tc) = around.tbl.descendants().find(|n| is_w(*n, "tc") && from.contains(&n.range().start)) else { continue };
            // Word ne suit pas les colonnes : ce qu'un autre a écrit ou barré
            // là disparaîtrait sans laisser de trace.
            if tc.descendants().any(|n| RevKind::of(n).is_some_and(|k| k.removes() || w_attr(n, "author") != Some(sig.author.as_str()))) {
                return err("cette colonne porte des modifications en suivi : les accepter ou les refuser d'abord");
            }
            let kept = kept(around.src, tc, &|_| false);
            t.salvage(at, &rect.cols, &kept.marks, &kept.runs);
        }
        t.drop_cols(rect.cols.clone());
        let r = a[0].min(t.rows.len() - 1);
        Ok(t.open_cell(r, rect.cols.start.min(t.grid.len() - 1)))
    });
    if whole {
        let e = delete_table(docx, paragraph, tracked, sig)?;
        return Ok(Landed { paragraph: e.paragraph, at: e.at, tracked });
    }
    crate::story::drop_orphan_notes(docx)?;
    landed
}
