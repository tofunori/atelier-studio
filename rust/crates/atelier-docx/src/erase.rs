//! Effacer d'un seul geste une sélection qui traverse des paragraphes, des
//! tableaux, des champs ou des équations, en suivi ou non.
//!
//! Comme dans Word :
//! - un tableau couvert en entier part (en suivi, ses lignes sont barrées) ;
//!   une sélection qui reste dans un tableau n'en efface que le texte, et
//!   chaque cellule garde un paragraphe ;
//! - des paragraphes dont la marque est prise n'en font plus qu'un ; il a la
//!   mise en forme du premier qui a encore du texte, sinon du dernier, dont
//!   la marque reste ;
//! - en suivi, son propre ajout part sans trace et le reste est barré.
//!
//! Un paragraphe pris en entier n'est jamais refusé : un champ couvert à
//! moitié (une bibliographie sur plusieurs paragraphes) garde sa structure,
//! et les bornes de commentaires et de signets restent.

use crate::edit::{self, Fill, Target, rev_attrs, run_len, run_starts, span_edits, target_at};
use crate::moving::deleted_run;
use crate::math::{self, View, is_m};
use crate::paste::{self, Ink, RunIn};
use crate::review::{Kept, kept, kept_but};
use crate::story::{local_index, parse_ref, ranked};
use crate::structure::{has_section, holds, is_anchor, is_idle, is_range_mark, mark_struck, marker, merged_ppr, own_mark, reads, strike_mark};
use crate::tables;
use crate::walk::{self, ParaRef, RevKind, content_after_ppr};
use crate::xml::{self, escape_text, inner_range, is_w, open_tag, w_attr, w_child};
use crate::{Docx, DocxError, Result, Signature, err};
use roxmltree::{Node, NodeId};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::ops::Range;

#[derive(Debug, serde::Serialize)]
pub struct Erased {
    /// Où va le curseur : le paragraphe, désigné par son rang, et la position.
    pub paragraph: String,
    pub at: usize,
    /// Suivis posés.
    pub changes: Vec<u32>,
}

/// Efface de la position `start` de `paragraph` à la position `end` de `to`
/// (le même paragraphe ou un suivant de la même histoire), puis écrit à la
/// place `with`, ou le collage `paragraphs`. Dans `with`, `\n` commence un
/// paragraphe et `\u{b}` passe à la ligne, comme dans le texte de Word.
#[allow(clippy::too_many_arguments)]
pub fn delete_range(docx: &mut Docx, paragraph: &str, start: usize, to: &str, end: usize, with: &str, paragraphs: &[Vec<RunIn>], tracked: bool, sig: &Signature) -> Result<Erased> {
    let (story, src) = docx.story_src(paragraph)?;
    let last = parse_ref(to)?;
    if (&story.part, &story.scope) != (&last.part, &last.scope) {
        return err("la sélection va d'une partie du document à une autre (texte, note, en-tête) : effacer dans chacune séparément");
    }
    let typed = paragraphs.is_empty();
    let mut lines = paragraphs.to_vec();
    if typed && !with.is_empty() {
        lines = with.split('\n').map(|l| vec![RunIn { text: l.replace('\u{b}', "\n"), ..RunIn::default() }]).collect();
    }

    let next = edit::next_ids(docx, 1)?[0];
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let seat = |r: &str, local: &str| local_index(&paras, local).ok_or_else(|| DocxError(format!("paragraphe {r} introuvable")));
    let mut sel = Reach { i: seat(paragraph, &story.local)?, start, j: seat(to, &last.local)?, end };
    if (sel.i, start) > (sel.j, end) {
        return err("sélection à l'envers : sa fin passe avant son début");
    }
    // Ce qu'on écrit finit par une fin de ligne : elle vaut la dernière
    // marque effacée. Ce qui reste du dernier paragraphe demeure à part, avec
    // sa mise en forme, et le curseur va à son début. Il reste à part aussi
    // quand on remplace des paragraphes pris avec leur marque (trois clics).
    let level = sel.j > sel.i && level(&paras, sel);
    let below = level && lines.len() > 1 && lines.last().is_some_and(|l| l.iter().all(RunIn::is_blank));
    let apart = below || level && start == 0 && end == 0 && !lines.is_empty();
    if apart {
        sel.j -= 1;
        sel.end = usize::MAX;
    }
    if below {
        lines.pop();
    }

    let mut state = walk::State::default();
    let mut seen = 0;
    let mut stop_at = |k: usize| {
        for p in &paras[seen..k] {
            walk::inline(&src, p.node, &mut state);
        }
        seen = k + 1;
        target_at(&src, paras[k].node, &mut state)
    };
    let first = stop_at(sel.i);
    let tail = (sel.j > sel.i).then(|| stop_at(sel.j));
    let full = tail.as_ref().unwrap_or(&first).text.chars().count();
    if apart {
        sel.end = full;
    }
    let rest = (below && end > 0).then(|| stop_at(sel.j + 1));
    if start > first.text.chars().count() || sel.end > full || rest.as_ref().is_some_and(|t| end > t.text.chars().count()) {
        return err("sélection au-delà de la fin du paragraphe");
    }
    let base = ink_at(&first, start, if sel.i == sel.j { sel.end } else { usize::MAX })?;

    let mut done = None;
    let mut after = sel.j + 1;
    if sel.i == sel.j && rest.is_none() {
        // Dans un seul paragraphe, la retouche ordinaire. Elle refuse ce
        // qu'elle ne sait pas découper ; pris en entier, il s'efface quand même.
        let here = ranked(paragraph, sel.i);
        let with = match &lines[..] {
            [only] if typed => only[0].text.clone(),
            _ => String::new(),
        };
        match edit::replace_range(docx, &here, start, sel.end, &with, tracked, sig) {
            Ok(r) => {
                if !with.is_empty() {
                    lines.clear();
                }
                done = Some(Erased { paragraph: here, at: start + with.chars().count(), changes: r.changes });
            }
            Err(e) if start > 0 || sel.end < full => return Err(e),
            Err(_) => {}
        }
    }
    let mut done = match done {
        Some(d) => d,
        None => {
            let mut eraser = Eraser::new(&src, &paras, next, tracked, sig);
            eraser.sweep(sel, &first, tail.as_ref(), !lines.is_empty())?;
            if let Some(t) = &rest {
                eraser.nibble(t, 0, end)?;
            }
            after = eraser.rank_of(after);
            eraser.finish(docx, &story.part, paragraph, (sel.i, start))?
        }
    };
    if !lines.is_empty() {
        let laid = paste::lay(docx, &done.paragraph, done.at, &lines, Ink::Over { rpr: &base, typed }, tracked, sig)?;
        done.changes.extend(laid.changes);
        (done.paragraph, done.at) = (laid.paragraph, laid.at);
    }
    if below {
        (done.paragraph, done.at) = (ranked(paragraph, after + lines.len().saturating_sub(1)), 0);
    }
    done.changes.sort_unstable();
    done.changes.dedup();
    Ok(done)
}

/// Barre l'objet ou le champ `raw`, un fragment du paragraphe relu sous la
/// balise racine de sa partie. Rend `false` si rien n'est barré : l'auteur
/// l'avait lui-même ajouté.
pub(crate) fn strike_raw(root_open: &str, raw: &str, id: u32, sig: &Signature) -> Result<(String, bool)> {
    let whole = xml::under_root(root_open, raw);
    let doc = xml::parse(&whole)?;
    let mut pen = Pen { src: &whole, sig, fixed: &HashSet::new(), edits: Vec::new() };
    let struck = pen.strike(doc.root_element(), id);
    let close = whole.len() - root_open.len() - raw.len();
    let out = xml::splice(&whole, pen.edits)?;
    Ok((out[root_open.len()..out.len() - close].to_string(), struck))
}

/// Mise en forme de ce qui remplace une sélection commencée en `at` et finie
/// en `to` (au-delà : dans un autre paragraphe) : celle du premier caractère
/// effacé, sinon du texte qui le précède, sinon de la marque de paragraphe. Si
/// rien n'est effacé, le texte qui précède passe d'abord, comme pour une
/// frappe.
fn ink_at(t: &Target, at: usize, to: usize) -> Result<String> {
    let starts = run_starts(t);
    let spans: Vec<(usize, usize, usize)> = starts.iter().enumerate().filter_map(|(ri, s)| s.map(|s| (ri, s, s + run_len(t, ri)))).collect();
    let left = spans.iter().find(|(_, s, e)| at == to && *s < at && at <= *e);
    let over = left.or_else(|| spans.iter().find(|(_, s, e)| *s <= at && at < *e));
    match over.or_else(|| spans.iter().rfind(|(_, s, e)| s < e && *e <= at)) {
        Some((ri, _, _)) => t.rpr_beside(*ri, &t.links_left(at, to)),
        None => Ok(t.mark_rpr.clone()),
    }
}

/// Une sélection : de la position `start` du paragraphe de rang `i` à la
/// position `end` du paragraphe de rang `j`.
#[derive(Clone, Copy)]
struct Reach {
    i: usize,
    start: usize,
    j: usize,
    end: usize,
}

/// Le dernier paragraphe de la sélection suit-il, dans le même conteneur (le
/// corps, une cellule), celui où s'écrira ce qui la remplace : le premier, ou
/// le premier après le tableau qui part avec elle ?
fn level(paras: &[ParaRef], Reach { i, start, j, .. }: Reach) -> bool {
    let (from, room) = (paras[i].node, paras[j].node.parent());
    if from.parent() == room {
        return true;
    }
    let table = from.ancestors().skip(1).find(|a| a.parent() == room).filter(|a| is_w(*a, "tbl"));
    let covered = table.is_some_and(|t| start == 0 && !(i > 0 && within(paras[i - 1].node, t)));
    covered && paras[i..j].iter().any(|p| p.node.parent() == room)
}

/// Barre du contenu en suivi, sans rien retirer de ce qu'on lit.
struct Pen<'a> {
    src: &'a str,
    sig: &'a Signature,
    /// Runs laissés en place : la structure d'un champ couvert à moitié.
    fixed: &'a HashSet<NodeId>,
    edits: Vec<(Range<usize>, String)>,
}

impl Pen<'_> {
    /// Barre sous l'identifiant `id` tout ce que contient `parent` (un
    /// paragraphe, un lien, l'ajout d'un autre…). Rend `true` si quelque
    /// chose a été barré.
    fn strike(&mut self, parent: Node, id: u32) -> bool {
        let mut any = false;
        // Voisins barrés ensemble, sous une seule enveloppe.
        let mut open: Option<(Range<usize>, String)> = None;
        for c in parent.children().filter(|n| n.is_element() && !is_w(*n, "proofErr")) {
            if let Some(text) = self.struck(c) {
                match &mut open {
                    Some((r, raw)) => {
                        r.end = c.range().end;
                        raw.push_str(&text);
                    }
                    None => open = Some((c.range(), text)),
                }
                continue;
            }
            any |= self.wrap(open.take(), id);
            if self.own(c) {
                self.edits.push((c.range(), kept(self.src, c, &|r| holds_up(r, self.fixed)).all));
            } else if is_w(c, "sdt") {
                any |= w_child(c, "sdtContent").is_some_and(|n| self.strike(n, id));
            } else if ["ins", "moveTo", "hyperlink", "smartTag", "customXml", "dir", "bdo", "fldSimple"].iter().any(|k| is_w(c, k)) {
                any |= self.strike(c, id);
            }
        }
        self.wrap(open, id) || any
    }

    fn wrap(&mut self, group: Option<(Range<usize>, String)>, id: u32) -> bool {
        let Some((r, raw)) = group else { return false };
        self.edits.push((r, format!("<w:del {}>{raw}</w:del>", rev_attrs(id, self.sig))));
        true
    }

    /// `c` tel qu'il s'écrit dans un `w:del`, s'il s'y range d'un bloc.
    fn struck(&self, c: Node) -> Option<String> {
        if is_w(c, "r") {
            let seen = c.children().filter(|x| x.is_element()).any(|x| !is_idle(x));
            return (seen && !self.fixed.contains(&c.id())).then(|| deleted_run(self.src, c));
        }
        if is_w(c, "fldSimple") {
            return self.long_field(c);
        }
        (is_m(c, "oMath") || is_m(c, "oMathPara")).then_some(c).filter(|c| !self.own(*c)).map(|c| self.src[c.range()].to_string())
    }

    /// Un champ simple n'a pas sa place dans un `w:del` : il y entre sous sa
    /// forme longue (début, code, séparateur, résultat, fin), la même pour
    /// Word.
    fn long_field(&self, f: Node) -> Option<String> {
        let kids: Vec<Node> = f.children().filter(|n| n.is_element() && !is_w(*n, "proofErr")).collect();
        if !kids.iter().all(|k| is_w(*k, "r")) {
            return None;
        }
        let rpr = kids.first().and_then(|r| w_child(*r, "rPr")).map_or("", |n| &self.src[n.range()]);
        let mark = |kind: &str| format!("<w:r>{rpr}<w:fldChar w:fldCharType=\"{kind}\"/></w:r>");
        let code = escape_text(w_attr(f, "instr").unwrap_or_default());
        let shown: String = kids.iter().map(|r| deleted_run(self.src, *r)).collect();
        Some(format!("{}<w:r>{rpr}<w:delInstrText xml:space=\"preserve\">{code}</w:delInstrText></w:r>{}{shown}{}", mark("begin"), mark("separate"), mark("end")))
    }

    /// Son propre ajout, qui part sans trace : un `w:ins`, ou une équation
    /// dont tous les symboles sont de lui.
    fn own(&self, c: Node) -> bool {
        let me = self.sig.author.as_str();
        if is_w(c, "ins") {
            return w_attr(c, "author") == Some(me);
        }
        if !(is_m(c, "oMath") || is_m(c, "oMathPara")) {
            return false;
        }
        let revs = math::inner_revisions(c);
        !revs.is_empty() && revs.iter().all(|r| r.author == me) && math::text_view(c, View::Before).is_empty()
    }
}

/// Runs qui tiennent la structure d'un champ (début, code, séparateur, fin)
/// dont une partie seulement tombe dans `zone` : partis sans l'autre moitié,
/// ils laisseraient un champ bancal.
fn straddling<'a, 'i: 'a>(zone: impl Iterator<Item = Node<'a, 'i>>) -> HashSet<NodeId> {
    let mut fixed = HashSet::new();
    let mut open: Vec<Vec<NodeId>> = Vec::new();
    for r in zone.flat_map(|p| p.descendants()).filter(|n| is_w(*n, "r")) {
        for c in r.children().filter(|c| ["fldChar", "instrText", "delInstrText"].iter().any(|k| is_w(*c, k))) {
            match w_attr(c, "fldCharType") {
                Some("begin") => open.push(vec![r.id()]),
                Some("end") => {
                    if open.pop().is_none() {
                        fixed.insert(r.id());
                    }
                }
                _ => match open.last_mut() {
                    Some(f) => f.push(r.id()),
                    None => {
                        fixed.insert(r.id());
                    }
                },
            }
        }
    }
    fixed.extend(open.into_iter().flatten());
    fixed
}

/// Un run qui reste quand tout part autour de lui : la structure d'un champ
/// couvert à moitié (`fixed`), ou le signe qui ouvre une note.
fn holds_up(r: Node, fixed: &HashSet<NodeId>) -> bool {
    fixed.contains(&r.id()) || r.children().any(|c| is_anchor(c) && !is_w(c, "commentReference"))
}

fn within(p: Node, block: Node) -> bool {
    let (p, b) = (p.range(), block.range());
    b.start <= p.start && p.end <= b.end
}

/// Ligne de tableau ajoutée en suivi par `sig`.
pub(crate) fn own_row(tr: Node, sig: &Signature) -> bool {
    row_rev(tr, "ins").is_some_and(|n| w_attr(n, "author") == Some(sig.author.as_str()))
}

/// Le suivi `ins` ou `del` d'une ligne de tableau.
pub(crate) fn row_rev<'a, 'i>(tr: Node<'a, 'i>, kind: &str) -> Option<Node<'a, 'i>> {
    w_child(tr, "trPr").and_then(|p| w_child(p, kind))
}

/// Le tableau le plus proche autour de `n`.
fn table_of<'a, 'i>(n: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    n.ancestors().skip(1).find(|a| is_w(*a, "tbl"))
}

/// Lignes du tableau, sans celles des tableaux qu'il contient.
pub(crate) fn rows_of<'a, 'i>(tbl: Node<'a, 'i>) -> Vec<Node<'a, 'i>> {
    tbl.descendants().filter(|n| is_w(*n, "tr") && table_of(*n) == Some(tbl)).collect()
}

/// Un tableau dont toutes les lignes sont supprimées en suivi.
pub(crate) fn is_struck_table(n: Node) -> bool {
    is_w(n, "tbl") && rows_of(n).iter().all(|r| row_rev(*r, "del").is_some())
}

/// La retouche qui pose `marker` sur la ligne `tr`.
pub(crate) fn row_mark(src: &str, tr: Node, marker: &str) -> (Range<usize>, String) {
    let at = |n: usize| n..n;
    let own = format!("<w:trPr>{marker}</w:trPr>");
    match w_child(tr, "trPr") {
        Some(pr) => match inner_range(pr) {
            // L'ordre du schéma : ins, del, puis l'ancienne mise en forme.
            Some(r) => (at(pr.children().find(|n| is_w(*n, "trPrChange")).map_or(r.end, |n| n.range().start)), marker.to_string()),
            None => (pr.range(), own),
        },
        None => match (tr.children().find(|n| is_w(*n, "tblPrEx")), tr.first_child()) {
            (Some(n), _) => (at(n.range().end), own),
            (None, Some(c)) => (at(c.range().start), own),
            (None, None) => (tr.range(), format!("{}{own}</w:tr>", open_tag(src, tr))),
        },
    }
}

/// Voisin de `n` dans son conteneur, par-dessus les bornes et `skip`.
pub(crate) fn neighbour<'a, 'i>(n: Node<'a, 'i>, after: bool, skip: &dyn Fn(Node) -> bool) -> Option<Node<'a, 'i>> {
    let solid = |n: &Node| n.is_element() && !is_range_mark(*n) && !skip(*n);
    if after { n.next_siblings().skip(1).find(solid) } else { n.prev_siblings().skip(1).find(solid) }
}

/// Faut-il un paragraphe à la place du bloc `b` qu'on retire, `removed`
/// partant aussi ? Un document et une cellule finissent par un paragraphe,
/// et deux tableaux qui se touchent n'en feraient plus qu'un.
pub(crate) fn needs_stand_in(b: Node, removed: &[Node]) -> bool {
    let after = neighbour(b, true, &|_| false);
    // D'une suite de blocs, le dernier décide.
    if is_w(b, "tr") || after.is_some_and(|n| removed.contains(&n)) {
        return false;
    }
    let before = neighbour(b, false, &|n| removed.iter().any(|r| r.id() == n.id()));
    match after {
        Some(n) if is_w(n, "tbl") => before.is_some_and(|p| is_w(p, "tbl")),
        Some(n) if !is_w(n, "sectPr") => false,
        _ => !before.is_some_and(|p| is_w(p, "p")),
    }
}

/// Retire les tableaux que des décisions ont laissés sans ligne : Word
/// refuse d'ouvrir un fichier qui en porte. `goes` : les lignes qui vont
/// partir à leur tour, et avec elles leur tableau.
pub(crate) fn drop_empty_tables(src: String, goes: &dyn Fn(Node) -> bool) -> Result<String> {
    let doc = xml::parse(&src)?;
    let tables = || doc.descendants().filter(|n| is_w(*n, "tbl"));
    let empty: Vec<Node> = tables().filter(|t| rows_of(*t).is_empty()).collect();
    if empty.is_empty() {
        return Ok(src);
    }
    let leaving: Vec<Node> = tables().filter(|t| rows_of(*t).iter().all(|r| goes(*r))).collect();
    let edits = empty
        .iter()
        .map(|t| {
            let marks = kept(&src, *t, &|_| false).marks;
            (t.range(), if needs_stand_in(*t, &leaving) { format!("{marks}<w:p/>") } else { marks })
        })
        .collect();
    xml::splice(&src, edits)
}

/// Un effacement en préparation : chaque règle ajoute ses retouches, et
/// [`Eraser::finish`] les écrit d'un coup.
pub(crate) struct Eraser<'a, 'i> {
    src: &'a str,
    paras: &'a [ParaRef<'a, 'i>],
    tracked: bool,
    sig: &'a Signature,
    /// Prochain identifiant libre, et ceux des suivis posés.
    next: u32,
    made: Vec<u32>,
    edits: Vec<(Range<usize>, String)>,
    /// Blocs et lignes de tableau qui disparaissent.
    removed: Vec<Node<'a, 'i>>,
    /// Tableaux barrés, qui restent à l'écran.
    struck: Vec<Node<'a, 'i>>,
    /// Lignes barrées.
    crossed_rows: Vec<Node<'a, 'i>>,
    /// Runs gardés : la structure d'un champ couvert à moitié.
    fixed: HashSet<NodeId>,
    /// Paragraphes réunis au suivant : son rang, et ce qu'on garde entre eux.
    links: BTreeMap<usize, (usize, String)>,
    /// Marques de paragraphe à barrer.
    marks: BTreeMap<usize, String>,
    /// Appels de commentaire sauvés d'un tableau, à mettre en tête.
    leads: BTreeMap<usize, String>,
    /// Paragraphes où il reste du texte.
    left: BTreeSet<usize>,
    /// Paragraphes vidés où il reste du texte barré.
    crossed_out: BTreeSet<usize>,
    /// Paragraphes entamés, où un suivi vidé peut traîner.
    nibbled: Vec<Range<usize>>,
}

impl<'a, 'i> Eraser<'a, 'i> {
    /// `next` : premier identifiant de suivi libre.
    pub(crate) fn new(src: &'a str, paras: &'a [ParaRef<'a, 'i>], next: u32, tracked: bool, sig: &'a Signature) -> Self {
        Eraser {
            src,
            paras,
            tracked,
            sig,
            next,
            made: Vec::new(),
            edits: Vec::new(),
            removed: Vec::new(),
            struck: Vec::new(),
            crossed_rows: Vec::new(),
            fixed: HashSet::new(),
            links: BTreeMap::new(),
            marks: BTreeMap::new(),
            leads: BTreeMap::new(),
            left: BTreeSet::new(),
            crossed_out: BTreeSet::new(),
            nibbled: Vec::new(),
        }
    }

    fn id(&mut self) -> u32 {
        self.made.push(self.next);
        self.next += 1;
        self.next - 1
    }

    fn node(&self, k: usize) -> Node<'a, 'i> {
        self.paras[k].node
    }

    /// Rang du premier paragraphe qui commence en `at` ou après.
    pub(crate) fn rank_at(&self, at: usize) -> usize {
        self.paras.partition_point(|p| p.node.range().start < at)
    }

    fn inside(&self, k: usize, block: Node) -> bool {
        self.paras.get(k).is_some_and(|p| within(p.node, block))
    }

    /// Le paragraphe part-il avec un tableau ou une ligne ?
    fn gone(&self, k: usize) -> bool {
        self.removed.iter().any(|b| self.inside(k, *b))
    }

    /// … ou reste-t-il à l'écran, dans un tableau barré ?
    fn crossed(&self, k: usize) -> bool {
        self.struck.iter().any(|b| self.inside(k, *b))
    }

    /// Efface la sélection. `first` et `tail` : ses deux paragraphes de bout
    /// (`tail` absent s'il n'y en a qu'un) ; `writes` : du texte prendra sa
    /// place, dans le premier.
    fn sweep(&mut self, mut sel: Reach, first: &Target, tail: Option<&Target>, writes: bool) -> Result<()> {
        let full = tail.unwrap_or(first).text.chars().count();
        let blocks = self.covered(sel, full);
        // Commencée en tête d'un paragraphe et finie au bout d'un tableau,
        // la sélection prend aussi la marque qui sépare ce tableau de la
        // suite : il ne reste pas de ligne vide.
        if !writes && sel.start == 0
            && let Some(next) = blocks.iter().find(|t| self.inside(sel.j, **t)).and_then(|t| neighbour(*t, true, &|_| false)).filter(|n| is_w(*n, "p"))
        {
            (sel.j, sel.end) = (self.rank_at(next.range().start), 0);
        }
        let Reach { i, start, j, end } = sel;
        // Paragraphes pris en entier.
        let lo = if start == 0 { i } else { i + 1 };
        let hi = if end > 0 && end == full { j + 1 } else { j };
        self.fixed = straddling(self.paras[lo.min(hi)..hi].iter().map(|p| p.node));
        for t in blocks {
            if is_w(t, "tbl") {
                self.drop_table(t);
            } else {
                self.removed.push(t);
            }
        }
        for k in lo..hi {
            if !self.gone(k) && !self.crossed(k) {
                self.clear(k);
            }
        }
        if start > 0 {
            self.nibble(first, start, if i == j { end } else { first.text.chars().count() })?;
            self.left.insert(i);
        }
        if let Some(tail) = tail.filter(|_| hi == j) {
            if end > 0 {
                self.nibble(tail, 0, end)?;
            }
            // Des lignes entières effacées ne changent rien à la suivante,
            // même vide.
            if end > 0 || start == 0 || reads(self.node(j), None) {
                self.left.insert(j);
            }
        }
        let home = if writes { self.home(i) } else { None };
        self.left.extend(home);
        self.join_up(lo, i..j, home);
        Ok(())
    }

    /// Blocs pris en entier par la sélection, dans l'ordre ; de blocs
    /// emboîtés, le plus grand. `full` : longueur du dernier paragraphe. En
    /// suivi, un contrôle de contenu reste, comme dans Word.
    fn covered(&self, Reach { i, start, j, end }: Reach, full: usize) -> Vec<Node<'a, 'i>> {
        let block = |n: &Node| {
            is_w(*n, "tbl")
                || !self.tracked
                    && (is_w(*n, "sdt") || is_w(*n, "customXml"))
                    && !n.parent().is_some_and(|p| is_w(p, "tbl") || is_w(p, "tr"))
                    && !w_child(*n, "sdtContent").unwrap_or(*n).children().any(|c| is_w(c, "tr") || is_w(c, "tc"))
        };
        let covers = |t: &Node| {
            let inside = |k: usize| self.inside(k, *t);
            let (head, foot) = (inside(i), inside(j));
            !(i > 0 && inside(i - 1))
                && !inside(j + 1)
                && !(head && foot)
                && !(head && start > 0)
                // Finir en tête du bloc, c'est s'arrêter devant lui.
                && !(foot && (end < full || end == 0 && !inside(j - 1)))
        };
        let mut out: Vec<Node> = Vec::new();
        for k in i..=j {
            if !out.last().is_some_and(|t| self.inside(k, *t)) {
                out.extend(self.node(k).ancestors().skip(1).filter(block).filter(covers).last());
            }
        }
        out
    }

    /// Efface un tableau entier. En suivi, ses lignes sont barrées ; celles
    /// que l'auteur avait lui-même ajoutées partent. Rend `false` si toutes
    /// l'étaient déjà.
    pub(crate) fn drop_table(&mut self, tbl: Node<'a, 'i>) -> bool {
        let rows = rows_of(tbl);
        if !self.tracked || rows.iter().all(|r| own_row(*r, self.sig)) {
            self.removed.push(tbl);
            return true;
        }
        self.struck.push(tbl);
        let (own, others): (Vec<Node>, Vec<Node>) = rows.iter().filter(|r| row_rev(**r, "del").is_none()).partition(|r| own_row(**r, self.sig));
        // Ce qu'une ligne déjà barrée garde encore part aussi.
        for tr in rows.iter().filter(|r| row_rev(**r, "del").is_some()) {
            self.clear_in(*tr);
        }
        let any = !(own.is_empty() && others.is_empty());
        self.removed.extend(own);
        self.strike_rows(tbl, &others);
        any
    }

    /// Efface des lignes du tableau `tbl` ; toutes, elles emportent le tableau.
    pub(crate) fn drop_rows(&mut self, tbl: Node<'a, 'i>, rows: &[Node<'a, 'i>]) {
        let (gone, struck): (Vec<Node>, Vec<Node>) = rows.iter().partition(|r| !self.tracked || own_row(**r, self.sig));
        if gone.len() == rows_of(tbl).len() {
            self.removed.push(tbl);
            return;
        }
        self.removed.extend(gone);
        self.strike_rows(tbl, &struck);
    }

    /// Barre des lignes : leur marque, et le texte de leurs cellules. Celui
    /// d'une cellule fusionnée attend que toutes les siennes le soient.
    fn strike_rows(&mut self, tbl: Node<'a, 'i>, rows: &[Node<'a, 'i>]) {
        let before = |tr: Node| row_rev(tr, "del").is_some();
        let waiting: Vec<Node> = tables::heirs(tbl, &before).into_iter().map(|(from, _)| from).collect();
        let goes = |tr: Node| before(tr) || rows.iter().chain(&self.removed).any(|r| r.id() == tr.id());
        let spared: Vec<Node> = tables::heirs(tbl, &goes).into_iter().map(|(from, _)| from).collect();
        for tr in rows {
            let id = self.id();
            self.edits.push(row_mark(self.src, *tr, &marker("del", id, self.sig)));
            for tc in walk::cells(*tr).into_iter().filter(|tc| !spared.contains(tc)) {
                self.clear_in(tc);
            }
        }
        for tc in waiting.into_iter().filter(|tc| !spared.contains(tc)) {
            self.clear_in(tc);
        }
        self.crossed_rows.extend(rows);
    }

    /// Efface tout le texte d'une ligne ou d'une cellule.
    fn clear_in(&mut self, block: Node) {
        for k in self.rank_at(block.range().start)..self.rank_at(block.range().end) {
            self.clear(k);
        }
    }

    /// Les cellules fusionnées d'une ligne qui part, et celles qui reprennent
    /// leur contenu dans une ligne qui reste.
    fn heirs(&self) -> Vec<(Node<'a, 'i>, Node<'a, 'i>)> {
        let gone = |tr: Node| self.removed.iter().any(|b| b.id() == tr.id());
        let goes = |tr: Node| gone(tr) || row_rev(tr, "del").is_some() || self.crossed_rows.iter().any(|r| r.id() == tr.id());
        let mut tables: Vec<Node> = self.removed.iter().filter(|b| is_w(**b, "tr")).filter_map(|b| table_of(*b)).collect();
        tables.dedup();
        let all = tables.into_iter().flat_map(|t| tables::heirs(t, &goes));
        all.filter(|(from, _)| from.ancestors().find(|a| is_w(*a, "tr")).is_some_and(gone)).collect()
    }

    /// Efface tout le texte d'un paragraphe.
    fn clear(&mut self, k: usize) {
        let p = self.node(k);
        if !self.tracked {
            if let Some(r) = content_after_ppr(p) {
                let rest = kept(self.src, p, &|r| holds_up(r, &self.fixed)).all;
                self.edits.push((r, rest));
            }
            return;
        }
        let mut pen = Pen { src: self.src, sig: self.sig, fixed: &self.fixed, edits: Vec::new() };
        let struck = pen.strike(p, self.next);
        // Du texte déjà barré compte aussi, sauf dans son propre ajout.
        let before = p.descendants().any(|d| RevKind::of(d).is_some_and(RevKind::removes) && holds(d, None) && !d.ancestors().any(|a| pen.own(a)));
        self.edits.append(&mut pen.edits);
        if struck {
            self.id();
        }
        if struck || before {
            self.crossed_out.insert(k);
        }
    }

    /// Efface `s..e` d'un paragraphe pris en partie.
    fn nibble(&mut self, t: &Target, s: usize, e: usize) -> Result<()> {
        if s == e {
            return Ok(());
        }
        let ids = [self.next, self.next + 1, self.next + 2];
        let span = span_edits(self.src, t, s, e, Fill::Text("", None), self.tracked, self.sig, ids)?;
        if !span.made.is_empty() {
            self.id();
        }
        self.edits.extend(span.edits);
        self.nibbled.push(t.p_range.clone());
        Ok(())
    }

    /// Prend les marques des paragraphes `taken`, dont ceux à partir de `lo`
    /// sont pris en entier : chacun rejoint le suivant. `home` : le paragraphe
    /// où s'écrira ce qui remplace la sélection.
    fn join_up(&mut self, lo: usize, taken: Range<usize>, home: Option<usize>) {
        let (first, lo) = home.map_or((taken.start, lo), |k| (k, k + 1));
        for k in taken.clone() {
            if self.gone(k) || self.crossed(k) || has_section(self.node(k)) {
                continue;
            }
            let (Some(next), gap) = self.follower(k) else { continue };
            let to = self.rank_at(next.range().start);
            if to > taken.end || is_w(next, "sectPr") {
                continue;
            }
            if is_w(next, "p") {
                self.take_mark(k, gap.map(|g| (to, g)));
            } else {
                self.drop_before(first, lo, k);
            }
        }
    }

    /// La marque de `k` part : pour de bon avec `link`, barrée sinon.
    fn take_mark(&mut self, k: usize, link: Option<(usize, String)>) {
        let p = self.node(k);
        if !self.tracked {
            self.links.extend(link.map(|l| (k, l)));
            return;
        }
        // Son propre ajout part sans trace. Devant un tableau barré, ou après
        // du texte barré qui garde sa mise en forme, il se barre aussi.
        if own_mark(p, self.sig) && !self.crossed_out.contains(&k)
            && let Some(link) = link
        {
            self.links.insert(k, link);
        } else if !mark_struck(p) {
            let id = self.id();
            self.marks.insert(k, marker("del", id, self.sig));
        }
    }

    /// Des paragraphes pris en entier (à partir du rang `lo`), dont la marque
    /// du dernier, `last`, devant un tableau ou un contrôle de contenu qui
    /// reste : pas de ligne vide à leur place, sauf entre deux tableaux, qui
    /// n'en feraient plus qu'un. S'ils se joignent à un paragraphe où il reste
    /// du texte (celui de rang `first`, entamé, ou un autre avant lui), cette
    /// marque devient la sienne : elle reste.
    fn drop_before(&mut self, first: usize, lo: usize, last: usize) {
        let mut head = last;
        for k in (0..=last).rev().filter(|k| !self.gone(*k) && !self.crossed(*k)) {
            let goes = self.links.contains_key(&k) || self.marks.contains_key(&k) || self.tracked && mark_struck(self.node(k));
            if k < last && (!goes || self.follower(k).0 != Some(self.node(head))) {
                break;
            }
            if k < lo && (k >= first || reads(self.node(k), Some(View::Now))) {
                return;
            }
            head = k;
        }
        let strike = self.tracked && !own_mark(self.node(last), self.sig);
        let away = |n: Node| self.removed.iter().any(|b| b.id() == n.id()) || strike && self.struck.iter().any(|b| b.id() == n.id());
        if neighbour(self.node(head), false, &away).is_some_and(|n| is_w(n, "tbl")) {
            return;
        }
        if strike {
            // Acceptée, la suppression retirera le paragraphe vidé.
            self.take_mark(last, None);
            return;
        }
        let group = self.chain(head);
        let busy = |k: &usize| self.left.contains(k) || self.crossed_out.contains(k) || self.node(*k).descendants().any(|r| is_w(r, "r") && holds_up(r, &self.fixed));
        if group.iter().any(busy) {
            return;
        }
        let whole = self.node(head).range().start..self.node(last).range().end;
        self.edits.retain(|(r, _)| r.end <= whole.start || whole.end <= r.start);
        for k in group {
            self.links.remove(&k);
            self.removed.push(self.node(k));
        }
    }

    /// Les paragraphes réunis à celui de rang `head`, lui compris.
    fn chain(&self, head: usize) -> Vec<usize> {
        std::iter::successors(Some(head), |k| self.links.get(k).map(|(to, _)| *to)).collect()
    }

    /// Ce qui suit le paragraphe `k` dans son conteneur, par-dessus les
    /// bornes et les tableaux effacés, et ce qu'on garde entre les deux
    /// (`None` si un tableau barré les sépare encore).
    fn follower(&self, k: usize) -> (Option<Node<'a, 'i>>, Option<String>) {
        let mut gap = Some(String::new());
        for n in self.node(k).next_siblings().skip(1).filter(|n| n.is_element()) {
            if is_range_mark(n) {
                gap = gap.map(|g| g + &self.src[n.range()]);
            } else if self.removed.contains(&n) {
                gap = gap.map(|g| g + &kept(self.src, n, &|_| false).all);
            } else if self.struck.contains(&n) {
                gap = None;
            } else {
                return (Some(n), gap);
            }
        }
        (None, gap)
    }

    /// Écrit le tout dans la partie `part` ; `from` : le début de la
    /// sélection, d'où l'on tire la place du curseur.
    pub(crate) fn finish(mut self, docx: &mut Docx, part: &str, paragraph: &str, from: (usize, usize)) -> Result<Erased> {
        let (k, at) = self.landing(from);
        self.take_out();
        let zones = self.weld_all();
        let notes = self.edits.iter().any(|(r, _)| self.src[r.clone()].contains("noteReference"));
        // De la fin vers le début : ce qui précède ne bouge pas.
        let mut zones: Vec<Range<usize>> = zones.iter().map(|z| xml::moved(&self.edits, z.start)..xml::moved(&self.edits, z.end)).collect();
        zones.sort_by_key(|z| std::cmp::Reverse(z.start));
        zones.dedup();
        let doc = self.paras[0].node.document();
        let root = open_tag(self.src, doc.root_element());
        let mut out = xml::splice(self.src, self.edits)?;
        for z in zones {
            out = edit::drop_empty_revisions_in(out, z, &root)?;
        }
        docx.set_part(part, out);
        if notes {
            crate::story::drop_orphan_notes(docx)?;
        }
        Ok(Erased { paragraph: ranked(paragraph, k), at, changes: self.made })
    }

    /// Le rang que le paragraphe `k` aura une fois le tout écrit.
    fn rank_of(&self, k: usize) -> usize {
        let away = (0..k).filter(|b| self.gone(*b) || self.links.contains_key(b)).count();
        let stands = self.removed.iter().filter(|b| self.rank_at(b.range().end) <= k && needs_stand_in(**b, &self.removed)).count();
        // Une cellule fusionnée a changé de ligne avec ses paragraphes.
        let paras = |b: Node| self.rank_at(b.range().end) - self.rank_at(b.range().start);
        let (came, left) = self.heirs().into_iter().filter(|(_, to)| self.rank_at(to.range().end) <= k).fold((0, 0), |(c, l), (from, to)| (c + paras(from), l + paras(to)));
        k - away + stands + came - left
    }

    /// Le premier paragraphe neuf qui prendra la place d'un bloc effacé après
    /// le paragraphe `i` : le rang du premier paragraphe de ce bloc.
    fn stand_in(&self, i: usize) -> Option<usize> {
        self.removed.iter().filter(|b| self.rank_at(b.range().end) > i && needs_stand_in(**b, &self.removed)).map(|b| self.rank_at(b.range().start)).min()
    }

    /// Le paragraphe où s'écrit ce qui remplace une sélection commencée dans
    /// celui de rang `i` : lui, sinon le premier qui reste après le tableau
    /// d'où il part. `None` : un paragraphe neuf.
    fn home(&self, i: usize) -> Option<usize> {
        let k = (i..self.paras.len()).find(|k| !self.gone(*k) && !self.crossed(*k))?;
        self.stand_in(i).is_none_or(|s| k < s).then_some(k)
    }

    /// Où va le curseur une fois la sélection commencée en `(i, start)` effacée.
    fn landing(&self, (i, start): (usize, usize)) -> (usize, usize) {
        if let Some(k) = self.home(i) {
            return if k == i { (i, start) } else { (self.rank_of(k), 0) };
        }
        if let Some(s) = self.stand_in(i) {
            return (self.rank_of(s), 0);
        }
        if i == 0 || self.crossed(i) {
            return (i, 0);
        }
        // Tout a disparu jusqu'à la fin : au bout de ce qui précède.
        let text = walk::inline(self.src, self.node(i - 1), &mut walk::State::default());
        (i - 1, text.pieces.iter().filter(|p| !p.rev.is_some_and(|(k, _)| k.removes())).map(|p| p.text.chars().count()).sum())
    }

    /// Retire les blocs disparus, sauf ceux qu'une réunion de paragraphes
    /// emporte. Leurs bornes restent à leur place ; leurs appels de
    /// commentaire, qui vivent dans un paragraphe, passent au suivant.
    fn take_out(&mut self) {
        let merged: Vec<Range<usize>> = self.links.iter().map(|(k, (to, _))| self.node(*k).range().end..self.node(*to).range().start).collect();
        let heirs = self.heirs();
        let spared: Vec<Node> = heirs.iter().map(|(from, _)| *from).collect();
        let mut stray = String::new();
        self.removed.sort_by_key(|b| b.range().start);
        for b in self.removed.clone() {
            let r = b.range();
            if merged.iter().any(|m| m.start <= r.start && r.end <= m.end) {
                continue;
            }
            let Kept { mut marks, runs, .. } = kept_but(self.src, b, &|_| false, &spared);
            stray.push_str(&runs);
            let after = self.rank_at(r.end);
            let stays = |k: &usize| !self.gone(*k) && !heirs.iter().any(|(_, to)| self.inside(*k, *to));
            if needs_stand_in(b, &self.removed) {
                marks.push_str(&format!("<w:p>{}</w:p>", std::mem::take(&mut stray)));
            } else if !stray.is_empty()
                && let Some(home) = (after..self.paras.len()).chain((0..after).rev()).find(stays)
            {
                self.leads.entry(home).or_default().push_str(&std::mem::take(&mut stray));
            }
            self.edits.push((r, marks));
        }
        self.edits.extend(heirs.into_iter().flat_map(|(from, to)| tables::hand_over(self.src, from, to)));
    }

    /// Écrit les réunions de paragraphes et les marques barrées. Rend les
    /// passages à nettoyer.
    fn weld_all(&mut self) -> Vec<Range<usize>> {
        let targets: BTreeSet<usize> = self.links.values().map(|(to, _)| *to).collect();
        let heads: BTreeSet<usize> = self.links.keys().chain(self.leads.keys()).copied().filter(|k| !targets.contains(k)).collect();
        let mut zones = std::mem::take(&mut self.nibbled);
        for head in heads {
            let whole = self.weld(&self.chain(head));
            for z in zones.iter_mut().filter(|z| whole.start <= z.start && z.end <= whole.end) {
                *z = whole.clone();
            }
        }
        for (k, mark) in std::mem::take(&mut self.marks) {
            self.edits.push(strike_mark(self.src, self.node(k), &mark));
        }
        zones
    }

    /// Fait un seul paragraphe de ceux de `group`. Le dernier donne sa
    /// marque, et avec elle l'identité du paragraphe, comme dans Word.
    fn weld(&mut self, group: &[usize]) -> Range<usize> {
        let (head, tail) = (group[0], group[group.len() - 1]);
        let look = group.iter().copied().find(|k| self.left.contains(k)).unwrap_or(tail);
        let mark = self.marks.remove(&tail);
        let start = self.node(head).range().start;
        let mut from = start;
        let mut text = open_tag(self.src, self.node(tail));
        text.push_str(&merged_ppr(self.src, self.node(look), self.node(tail), mark.as_deref()));
        for k in group {
            text.push_str(&self.leads.remove(k).unwrap_or_default());
            if let Some(r) = content_after_ppr(self.node(*k)) {
                self.edits.push((from..r.start, std::mem::take(&mut text)));
                from = r.end;
            }
            if let Some((_, gap)) = self.links.get(k) {
                text.push_str(gap);
            }
        }
        text.push_str("</w:p>");
        let end = self.node(tail).range().end;
        self.edits.push((from..end, text));
        start..end
    }
}
