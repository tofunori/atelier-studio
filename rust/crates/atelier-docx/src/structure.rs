//! Couper un paragraphe en deux (Entrée) ou le joindre au précédent
//! (Retour arrière en tête de paragraphe), en suivi ou non.
//!
//! Chez Word, la marque insérée par Entrée est celle de la première moitié :
//! c'est elle qui porte `w:pPr/w:rPr/w:ins`. Joindre deux paragraphes
//! supprime la marque du premier.

use crate::edit::{END, Target, cut, rev_attrs, run_len, run_starts, run_xml, target};
use crate::erase::{is_struck_table, neighbour};
use crate::math::{self, View};
use crate::story::{parse_ref, ranked};
use crate::walk::{Piece, RevKind, content_after_ppr};
use crate::xml::{self, W, W14, inner_range, is_w, open_tag, w_attr, w_child};
use crate::{Docx, DocxError, Result, Signature, err, hidden};
use roxmltree::Node;
use std::ops::Range;

pub(crate) fn marker(kind: &str, id: u32, sig: &Signature) -> String {
    format!("<w:{kind} {}/>", rev_attrs(id, sig))
}

/// Propriétés d'un paragraphe sans saut de section ni historique, avec un
/// suivi éventuel sur la marque.
fn ppr_for_first_half(src: &str, ppr: Option<Node>, mark: Option<&str>) -> String {
    let mut inner = String::new();
    let mut rpr: Option<String> = None;
    if let Some(ppr) = ppr {
        for c in ppr.children().filter(|n| n.is_element()) {
            match c.tag_name().name() {
                "sectPr" | "pPrChange" if is_w(c, c.tag_name().name()) => {}
                "rPr" if is_w(c, "rPr") => {
                    // Marques déjà présentes : on repart des propriétés seules.
                    let props: String = c
                        .children()
                        .filter(|n| n.is_element() && !["ins", "del", "moveFrom", "moveTo"].iter().any(|k| is_w(*n, k)))
                        .map(|n| &src[n.range()])
                        .collect();
                    rpr = Some(props);
                }
                _ => inner.push_str(&src[c.range()]),
            }
        }
    }
    match (mark, rpr) {
        (Some(m), Some(props)) => inner.push_str(&format!("<w:rPr>{m}{props}</w:rPr>")),
        (Some(m), None) => inner.push_str(&format!("<w:rPr>{m}</w:rPr>")),
        (None, Some(props)) if !props.is_empty() => inner.push_str(&format!("<w:rPr>{props}</w:rPr>")),
        _ => {}
    }
    if inner.is_empty() { String::new() } else { format!("<w:pPr>{inner}</w:pPr>") }
}

/// Où passe une coupe dans le XML d'un paragraphe.
pub(crate) struct CutPoint {
    /// Entre deux éléments, ou au début du run à couper.
    pub pos: usize,
    /// Le run à couper, et à quel caractère.
    pub run: Option<(usize, usize)>,
    /// Les enveloppes (lien, suivi) à fermer, puis à rouvrir : la plus grande
    /// d'abord.
    pub wraps: Vec<Wrap>,
}

pub(crate) struct Wrap {
    pub name: &'static str,
    open: String,
    /// Celui d'un suivi : la moitié rouverte en prend un neuf.
    id: Option<String>,
}

impl CutPoint {
    /// Le passage `at` de `p` est-il dans ces enveloppes, et dans nulle autre ?
    fn holds(&self, p: Node, at: &Range<usize>) -> bool {
        let first = p.descendants().find(|n| n.is_element() && n.range().start == at.start);
        first.is_some_and(|n| n.ancestors().skip(1).take_while(|a| *a != p).count() == self.wraps.len())
    }

    /// Ferme les enveloppes `which`.
    pub(crate) fn shut(&self, which: impl Fn(&Wrap) -> bool) -> String {
        self.wraps.iter().rev().filter(|w| which(w)).map(|w| format!("</w:{}>", w.name)).collect()
    }

    /// Les rouvre ; `ids` : un numéro neuf pour chacune.
    pub(crate) fn again(&self, ids: &[u32], which: impl Fn(&Wrap) -> bool) -> String {
        let fresh = |(w, id): (&Wrap, &u32)| match &w.id {
            Some(old) => w.open.replacen(&format!("w:id=\"{old}\""), &format!("w:id=\"{id}\""), 1),
            None => w.open.clone(),
        };
        self.wraps.iter().zip(ids).filter(|(w, _)| which(w)).map(fresh).collect()
    }
}

/// Le point de coupe à la position `at` du texte courant de `p`.
pub(crate) fn cut_point(src: &str, p: Node, t: &Target, at: usize) -> Result<CutPoint> {
    let starts = run_starts(t);
    // Les morceaux qu'on voit, et où ils sont écrits (quand on le sait).
    let seen = || t.inline.pieces.iter().zip(&t.spans).filter_map(|(pc, span)| span.filter(|(s, e)| e > s).map(|x| (pc, x)));
    let spot = |pc: &Piece| pc.unit.clone().or_else(|| pc.run.map(|(ri, _)| t.inline.runs[ri].range.clone()));

    // Point de coupe dans le XML : (position, run découpé éventuel).
    let mut cut_at: Option<(usize, Option<(usize, usize)>)> = (at == END).then(|| (t.p_inner_end.unwrap_or(t.p_range.end), None));
    for (ri, run) in t.inline.runs.iter().enumerate() {
        let Some(rs) = starts[ri] else { continue };
        let re = rs + run_len(t, ri);
        if rs < at && at < re {
            cut_at = Some((run.range.start, Some((ri, at - rs))));
            break;
        }
    }
    if cut_at.is_none() {
        // Frontière : après le dernier morceau qui finit en `at`.
        // Seul le dernier compte : un jeton intérieur d'un run (tabulation
        // suivie de texte) n'est pas une frontière, mais il n'empêche rien.
        let last = seen().filter(|(_, (_, pe))| *pe <= at).last();
        let pos = match last {
            None => None,
            Some((piece, (_, pe))) => {
                Some(match piece.run {
                    // Champ ou objet entier : la coupe passe après sa marque de fin.
                    _ if piece.unit.is_some() => piece.unit.as_ref().unwrap().end,
                    Some((ri, _)) if starts[ri].is_some_and(|rs| rs + run_len(t, ri) == pe) => t.inline.runs[ri].range.end,
                    Some(_) => return err("coupe impossible à cet endroit"),
                    // On ne sait pas où il finit : au bout de ce qui le tient,
                    // ou devant ce qui le suit.
                    None => match seen().find(|(pc, (s, _))| *s >= at && pc.top == piece.top) {
                        None => piece.top.end,
                        Some((next, _)) => spot(next).ok_or_else(|| DocxError("coupe impossible à cet endroit : placer le curseur ailleurs".into()))?.start,
                    },
                })
            }
        };
        let content = content_after_ppr(p);
        let start = || note_sign(p).map(|r| r.range().end).or_else(|| content.as_ref().map(|r| r.start));
        let pos = pos.or_else(start).unwrap_or_else(|| t.ppr_end.or(t.p_inner_end).unwrap_or(t.p_range.end));
        cut_at = Some((pos, None));
    }
    let (mut pos, run) = cut_at.unwrap();
    let over = |r: &Range<usize>, pos: usize| r.start < pos && pos < r.end;
    // Ce qui est ouvert à cet endroit, du plus grand au plus petit.
    let mut open: Vec<Node> = Vec::new();
    while let Some(n) = open.last().unwrap_or(&p).children().find(|n| n.is_element() && over(&n.range(), pos)) {
        open.push(n);
    }
    let kind = |n: &Node| ["ins", "hyperlink"].into_iter().find(|k| is_w(*n, k));
    if t.inside_unit(at).is_some() || t.inline.pieces.iter().any(|pc| pc.unit.as_ref().is_some_and(|u| over(u, pos))) || open.iter().any(|n| kind(n).is_none()) {
        return err("coupe au milieu d'un champ ou d'un suivi : placer le curseur ailleurs");
    }
    // Collée au bord d'une enveloppe, la coupe passe dehors ; au milieu,
    // l'enveloppe est fermée puis rouverte. Le passage qu'un autre y a barré
    // suit sa moitié.
    while let Some(r) = open.last().filter(|_| run.is_none()).map(|n| n.range()) {
        let within = |pc: &Piece| pc.top == r || spot(pc).is_some_and(|x| r.start <= x.start && x.end <= r.end);
        if !seen().any(|(pc, (_, e))| e > at && within(pc)) {
            pos = r.end;
        } else if !seen().any(|(pc, (s, _))| s < at && within(pc)) {
            pos = r.start;
        } else {
            break;
        }
        open.pop();
    }
    let wraps = open.iter().filter_map(|n| Some(Wrap { name: kind(n)?, open: open_tag(src, *n), id: w_attr(*n, "id").filter(|_| is_w(*n, "ins")).map(str::to_string) })).collect();
    Ok(CutPoint { pos, run, wraps })
}

/// [`split`], pour qu'un bloc neuf (un tableau, une image seule) se pose entre
/// les deux moitiés : rend la référence de la seconde, devant laquelle il va,
/// et le suivi de la coupe.
pub(crate) fn open_at(docx: &mut Docx, paragraph: &str, at: usize, tracked: bool, sig: &Signature) -> Result<(String, Option<u32>)> {
    let mark = split(docx, paragraph, at, tracked, sig)?;
    // Le rang reste à la première moitié, l'identité passe à la seconde.
    let rank = parse_ref(paragraph)?.local.strip_prefix('p').and_then(|k| k.parse::<usize>().ok());
    Ok((rank.map_or_else(|| paragraph.to_string(), |k| ranked(paragraph, k + 1)), mark))
}

/// Coupe le paragraphe à la position `at` (en caractères du texte courant),
/// ou à sa toute fin ([`END`]). Rend le suivi posé sur la nouvelle marque.
pub fn split(docx: &mut Docx, paragraph: &str, at: usize, tracked: bool, sig: &Signature) -> Result<Option<u32>> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let t = target(&src, &doc, paragraph)?;
    let len = t.text.chars().count();
    if at != END && at > len {
        return err("position au-delà de la fin du paragraphe");
    }
    let p = t.node_in(&doc)?;
    let cut_at = cut_point(&src, p, &t, at)?;
    let CutPoint { pos, run: split_run, .. } = cut_at;

    let ppr = w_child(p, "pPr");
    let content: Range<usize> = content_after_ppr(p).unwrap_or(pos..pos);
    let (first_tail, second_head, resume) = match split_run {
        Some((ri, rel)) => {
            let run = &t.inline.runs[ri];
            let (before, _, after) = cut(&run.toks, rel, rel);
            (run_xml(&run.start_tag, &run.rpr, &before, false), run_xml(&run.start_tag, &run.rpr, &after, false), run.range.end)
        }
        None => (String::new(), String::new(), pos),
    };
    let first_content = if content.start < pos { &src[content.start..pos] } else { "" };
    let second_content = if resume < content.end { &src[resume..content.end] } else { "" };
    // L'entrée cachée d'une légende reste avec son numéro.
    let entry = hidden::kept_by(&src, p, &t, at).filter(|r| resume <= r.start && cut_at.holds(p, r));
    let kept = entry.clone().map_or("", |r| &src[r]);
    let second_content = entry.map_or(second_content.to_string(), |r| [&src[resume..r.start], &src[r.end..content.end]].concat());

    let ids = crate::edit::next_ids(docx, 1 + cut_at.wraps.len() as u32)?;
    let id = ids[0];
    let (wrap_open, wrap_close) = (cut_at.again(&ids[1..], |_| true), cut_at.shut(|_| true));
    let mark = tracked.then(|| marker("ins", id, sig));
    // Première moitié : nouveau paragraphe (paraId neuf), mêmes propriétés.
    // Un lot met les numéros de légende à jour à la fin. La même coupe à
    // l'unité peut donc lire « Figure 1 » au lieu de « Figure 2 ». L'identité
    // de départ reste la même. Les anciens journaux rejouent leur calcul.
    let mut first_open = open_tag(&src, p);
    if let Some(old) = p.attribute_node((W14, "paraId")) {
        let source = if docx.legacy_edits { t.text.as_str() } else { old.value() };
        let pid = crate::edit::fresh_para_id(docx, &format!("{source}{at}{}{id}", sig.date))?;
        let pos = old.range_value();
        let start = p.range().start;
        let local = pos.start - start..pos.end - start;
        if first_open.get(local.clone()).is_none() || !matches!(first_open.as_bytes().get(local.start - 1), Some(b'"' | b'\'')) {
            return err("identifiant du paragraphe illisible");
        }
        first_open.replace_range(local, &pid);
    }
    let first = format!("{first_open}{}{first_content}{first_tail}{kept}{wrap_close}</w:p>", ppr_for_first_half(&src, ppr, mark.as_deref()));
    // Seconde moitié : garde l'identité du paragraphe et sa marque. Entrée
    // en fin de titre : la suite prend le style suivant (Normal).
    let style = ppr.and_then(|n| w_child(n, "pStyle")).and_then(|n| w_attr(n, "val")).map(str::to_string);
    let next = match (&style, at >= len && !runs_on(p, docx.census.as_ref().is_some_and(|c| c.below))) {
        (Some(s), true) => crate::format::next_style(docx, s)?,
        _ => None,
    };
    let second_ppr = match (ppr, next) {
        (Some(ppr), Some(next)) => {
            // De la marque, il ne reste que son suivi : la mise en forme du
            // titre (taille, gras posés à la main) ne passe pas à la suite.
            let revs: String = w_child(ppr, "rPr").iter().flat_map(|r| r.children()).filter(|n| ["ins", "del", "moveFrom", "moveTo"].iter().any(|k| is_w(*n, k))).map(|n| &src[n.range()]).collect();
            let sect = w_child(ppr, "sectPr").map_or("", |n| &src[n.range()]);
            let keep = if revs.is_empty() { sect.to_string() } else { format!("<w:rPr>{revs}</w:rPr>{sect}") };
            if next == "Normal" { if keep.is_empty() { String::new() } else { format!("<w:pPr>{keep}</w:pPr>") } } else { format!("<w:pPr><w:pStyle w:val=\"{next}\"/>{keep}</w:pPr>") }
        }
        (Some(ppr), None) => src[ppr.range()].to_string(),
        (None, _) => String::new(),
    };
    let second = format!("{}{second_ppr}{wrap_open}{second_head}{second_content}</w:p>", open_tag(&src, p));
    drop(doc);
    let out = xml::splice(&src, vec![(t.p_range.clone(), format!("{first}{second}"))])?;
    docx.set_part(&story.part, out);
    Ok(tracked.then_some(id))
}

/// Joint le paragraphe à celui qui le précède (sa marque est supprimée).
pub fn join(docx: &mut Docx, paragraph: &str, tracked: bool, sig: &Signature) -> Result<()> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let t = target(&src, &doc, paragraph)?;
    let q = doc.descendants().find(|n| is_w(*n, "p") && n.range() == t.p_range).unwrap();
    // Entre deux paragraphes, Word laisse souvent des balises de plage
    // (fin de déplacement, de commentaire, signet…) : elles ne séparent pas
    // les paragraphes et suivent le texte dans la fusion.
    let between: Vec<Node> = q.prev_siblings().skip(1).filter(|n| n.is_element()).take_while(|n| is_range_mark(*n)).collect();
    let Some(p) = q.prev_siblings().skip(1).filter(|n| n.is_element()).find(|n| !is_range_mark(*n)).filter(|n| is_w(*n, "p")) else {
        return err("pas de paragraphe juste avant (début de cellule ou après un tableau)");
    };
    // Marque insérée par l'auteur lui-même : on défait simplement son Entrée.
    if tracked && !own_mark(p, sig) {
        // Déjà supprimée en suivi : rien à ajouter. Sans suivi, on fusionne
        // pour de bon (la marque supprimée disparaît avec le paragraphe).
        if mark_struck(p) {
            return Ok(());
        }
        let id = crate::edit::next_ids(docx, 1)?[0];
        let out = xml::splice(&src, vec![strike_mark(&src, p, &marker("del", id, sig))])?;
        docx.set_part(&story.part, out);
        return Ok(());
    }
    if crate::sections::is_ours(p) {
        return err("la mise en page change ici : elle se règle dans le menu « Page »");
    }
    if has_section(p) {
        return err("la marque précédente porte un saut de section : à joindre dans Word");
    }
    // Le texte du second rejoint le premier, qui garde sa mise en forme ;
    // vide, il prend celle du second, comme dans Word.
    let look = if reads(p, None) || !reads(q, None) { p } else { q };
    let mut out = open_tag(&src, q);
    out.push_str(&merged_ppr(&src, look, q, None));
    if let Some(r) = content_after_ppr(p) {
        out.push_str(&src[r]);
    }
    for n in between.iter().rev() {
        out.push_str(&src[n.range()]);
    }
    if let Some(r) = content_after_ppr(q) {
        out.push_str(&src[r]);
    }
    out.push_str("</w:p>");
    let range = p.range().start..q.range().end;
    drop(doc);
    let text = xml::splice(&src, vec![(range, out)])?;
    docx.set_part(&story.part, text);
    Ok(())
}

/// Le texte de `p` continue-t-il après lui ? Sa marque est barrée, et il reste
/// à lire dans le paragraphe auquel il se joindra. `below` : la réponse pour
/// ce qui suit la fin du corps, quand on n'en a qu'un extrait (`batch`).
fn runs_on(mut p: Node, below: bool) -> bool {
    while mark_struck(p) {
        match neighbour(p, true, &is_struck_table) {
            Some(next) if is_w(next, "p") => {
                if reads(next, Some(View::Now)) {
                    return true;
                }
                p = next;
            }
            Some(_) => return false,
            None => return below && p.parent().is_some_and(|n| is_w(n, "body")),
        }
    }
    false
}

/// Suivis posés sur la marque du paragraphe.
pub(crate) fn mark_revs<'a, 'i>(p: Node<'a, 'i>) -> impl Iterator<Item = (RevKind, Node<'a, 'i>)> {
    w_child(p, "pPr").and_then(|n| w_child(n, "rPr")).into_iter().flat_map(|n| n.children()).filter_map(|n| Some((RevKind::of(n)?, n)))
}

/// Paragraphe né d'une Entrée que l'auteur a lui-même faite en suivi.
pub(crate) fn own_mark(p: Node, sig: &Signature) -> bool {
    mark_revs(p).any(|(k, n)| k == RevKind::Ins && w_attr(n, "author") == Some(sig.author.as_str()))
}

/// Paragraphe dont la marque est déjà supprimée en suivi.
pub(crate) fn mark_struck(p: Node) -> bool {
    mark_revs(p).any(|(k, _)| k.removes())
}

/// La marque du paragraphe finit-elle une section ?
pub(crate) fn has_section(p: Node) -> bool {
    w_child(p, "pPr").is_some_and(|n| w_child(n, "sectPr").is_some())
}

/// La retouche qui pose `marker` (`<w:del …/>`) sur la marque du paragraphe.
pub(crate) fn strike_mark(src: &str, p: Node, marker: &str) -> (Range<usize>, String) {
    let rpr = format!("<w:rPr>{marker}</w:rPr>");
    let Some(ppr) = w_child(p, "pPr") else {
        let own = format!("<w:pPr>{rpr}</w:pPr>");
        return match p.first_child() {
            Some(c) => (c.range().start..c.range().start, own),
            None => (p.range(), format!("{}{own}</w:p>", open_tag(src, p))),
        };
    };
    match w_child(ppr, "rPr") {
        Some(old) => match inner_range(old) {
            // L'ordre du schéma veut ins avant del.
            Some(r) => {
                let at = old.children().rfind(|n| is_w(*n, "ins")).map_or(r.start, |n| n.range().end);
                (at..at, marker.to_string())
            }
            None => (old.range(), rpr),
        },
        None => match inner_range(ppr) {
            // rPr se place avant sectPr et pPrChange.
            Some(r) => {
                let at = ppr.children().find(|n| is_w(*n, "sectPr") || is_w(*n, "pPrChange")).map_or(r.end, |n| n.range().start);
                (at..at, rpr)
            }
            None => (ppr.range(), format!("<w:pPr>{rpr}</w:pPr>")),
        },
    }
}

/// La retouche qui glisse `text` en tête du contenu du paragraphe.
pub(crate) fn head_edit(src: &str, p: Node, text: String) -> (Range<usize>, String) {
    let at = |n: usize| n..n;
    match (w_child(p, "pPr"), p.first_child()) {
        (Some(ppr), _) => (at(ppr.range().end), text),
        (None, Some(c)) => (at(c.range().start), text),
        (None, None) => (p.range(), format!("{}{text}</w:p>", open_tag(src, p))),
    }
}

/// Propriétés du paragraphe né de la réunion de plusieurs : la mise en forme
/// de `look` (style, retraits, liste, police de la marque), et ce qui tient à
/// la fin du dernier, `tail` : le suivi de sa marque, avec `marker` en plus
/// quand on la barre, et son saut de section.
pub(crate) fn merged_ppr(src: &str, look: Node, tail: Node, marker: Option<&str>) -> String {
    if look == tail && marker.is_none() {
        return w_child(tail, "pPr").map(|n| src[n.range()].to_string()).unwrap_or_default();
    }
    let (mine, last) = (w_child(look, "pPr"), w_child(tail, "pPr"));
    // Les enfants de `n` que `pick` retient, tels qu'écrits.
    let some = |n: Option<Node>, pick: &dyn Fn(Node) -> bool| -> String {
        n.into_iter().flat_map(|n| n.children()).filter(|c| c.is_element() && pick(*c)).map(|c| &src[c.range()]).collect()
    };
    let (my_mark, last_mark) = (mine.and_then(|n| w_child(n, "rPr")), last.and_then(|n| w_child(n, "rPr")));
    // L'ordre du schéma : ins, del, les déplacements, puis la police.
    let rpr = [
        some(last_mark, &|c| is_w(c, "ins")),
        marker.unwrap_or_default().to_string(),
        some(last_mark, &|c| RevKind::of(c).is_some_and(|k| k != RevKind::Ins)),
        some(my_mark, &|c| RevKind::of(c).is_none()),
    ]
    .concat();
    let inner = [
        some(mine, &|c| !["rPr", "sectPr", "pPrChange"].iter().any(|k| is_w(c, k))),
        // Vide, celui du dernier reste : le résultat ne dépend pas de l'ordre
        // où l'on décide les suivis.
        if rpr.is_empty() && last_mark.is_none() { rpr } else { format!("<w:rPr>{rpr}</w:rPr>") },
        some(last, &|c| is_w(c, "sectPr")),
        some(mine, &|c| is_w(c, "pPrChange")),
    ]
    .concat();
    if inner.is_empty() { inner } else { format!("<w:pPr>{inner}</w:pPr>") }
}

/// Y a-t-il quelque chose dans ce paragraphe : du texte, une figure, une
/// note, un champ ? `view` : une fois tous les suivis acceptés (`Now`) ou
/// refusés (`Before`) ; `None` : tel quel, texte barré compris.
pub(crate) fn holds(n: Node, view: Option<View>) -> bool {
    any_run(n, view, &|x| !is_idle(x))
}

/// Y a-t-il quelque chose à lire ? Comme [`holds`], sans la structure d'un
/// champ qui commence ou finit dans un autre paragraphe : elle ne se voit pas.
pub(crate) fn reads(n: Node, view: Option<View>) -> bool {
    any_run(n, view, &|x| !is_idle(x) && !["fldChar", "instrText", "delInstrText"].iter().any(|k| is_w(x, k)))
}

/// Un run de `n`, vu selon `view`, contient-il ce que `seen` cherche ? Une
/// équation qui n'est pas vide compte toujours.
fn any_run(n: Node, view: Option<View>, seen: &dyn Fn(Node) -> bool) -> bool {
    n.children().filter(|c| c.is_element()).any(|c| {
        let name = c.tag_name().name();
        if math::is_m(c, "oMath") || math::is_m(c, "oMathPara") {
            return match view {
                Some(v) => !math::text_view(c, v).is_empty(),
                None => c.descendants().any(|t| math::is_m(t, "t") && t.text().is_some_and(|x| !x.is_empty())),
            };
        }
        if c.tag_name().namespace() != Some(W) {
            return false;
        }
        match name {
            "r" => c.children().filter(|x| x.is_element()).any(seen),
            "ins" | "moveTo" if view == Some(View::Before) => false,
            "del" | "moveFrom" if view == Some(View::Now) => false,
            "ins" | "moveTo" | "del" | "moveFrom" | "hyperlink" | "smartTag" | "customXml" | "dir" | "bdo" | "fldSimple" | "sdt" | "sdtContent" => any_run(c, view, seen),
            _ => false,
        }
    })
}

/// Ce qu'un run porte sans rien montrer dans le texte : ses propriétés, un
/// appel de commentaire, le numéro d'une note devant sa note…
pub(crate) fn is_idle(n: Node) -> bool {
    n.tag_name().namespace() == Some(W)
        && match n.tag_name().name() {
            "rPr" | "lastRenderedPageBreak" => true,
            "t" | "delText" => n.text().is_none_or(str::is_empty),
            _ => is_anchor(n),
        }
}

/// Un appel de commentaire, ou le signe qui ouvre une note : il reste quand
/// on efface le texte autour de lui.
pub(crate) fn is_anchor(n: Node) -> bool {
    n.tag_name().namespace() == Some(W) && matches!(n.tag_name().name(), "commentReference" | "annotationRef" | "footnoteRef" | "endnoteRef" | "separator" | "continuationSeparator")
}

/// Le run qui porte le numéro d'une note, devant sa première ligne : il y reste,
/// quoi qu'on pose au début du texte.
pub(crate) fn note_sign<'a, 'i>(p: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let sign = |c: Node| is_w(c, "footnoteRef") || is_w(c, "endnoteRef");
    p.children().find(|r| is_w(*r, "r") && r.children().any(sign) && r.children().filter(|c| c.is_element()).all(is_idle))
}

/// Balise de plage permise entre deux paragraphes comme dans un paragraphe :
/// elle ne porte aucun texte et ne sépare pas les paragraphes.
pub(crate) fn is_range_mark(n: Node) -> bool {
    n.tag_name().namespace() == Some(W)
        && matches!(
            n.tag_name().name(),
            "bookmarkStart" | "bookmarkEnd" | "commentRangeStart" | "commentRangeEnd" | "moveFromRangeStart" | "moveFromRangeEnd"
                | "moveToRangeStart" | "moveToRangeEnd" | "permStart" | "permEnd" | "proofErr"
        )
}
