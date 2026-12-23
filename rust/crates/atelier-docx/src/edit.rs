//! Remplacer un passage d'un paragraphe, en suivi de modifications ou non.
//!
//! Seuls les runs « simples » hors suivi et hors champ sont découpés ; un
//! passage qui traverse une citation Zotero, une figure ou le suivi d'un
//! autre auteur est refusé avec une explication.

use crate::format::{Ground, RunProps, beside_link, typed_rpr};
use crate::walk::{self, Inline, Kind, Piece, Tok};
use crate::xml::{self, escape_attr, escape_text};
use crate::{Docx, DocxError, Result, Signature, err};
use roxmltree::{Document, Node};
use std::ops::Range;

/// Paragraphe ciblé, avec son contenu et la position de chaque morceau
/// dans le texte courant (en caractères).
pub(crate) struct Target {
    pub inline: Inline,
    /// (début, fin) en caractères ; `None` pour un morceau supprimé.
    pub spans: Vec<Option<(usize, usize)>>,
    pub text: String,
    pub p_range: Range<usize>,
    pub p_open: String,
    pub ppr_end: Option<usize>,
    pub p_inner_end: Option<usize>,
    /// Mise en forme de la marque de paragraphe : celle de la frappe quand
    /// aucun texte n'est là pour la donner (paragraphe vide).
    pub mark_rpr: String,
    /// Balise ouvrante de la racine (espaces de noms) : pour relire le seul
    /// paragraphe retouché.
    pub root_open: String,
    /// Ce que le paragraphe donne à son texte ; lu quand la frappe a sa
    /// propre mise en forme.
    pub ground: Option<Ground>,
    node: roxmltree::NodeId,
}

/// La toute fin d'un paragraphe, après son texte barré.
pub(crate) const END: usize = usize::MAX;

/// Un lien du paragraphe, et ce qu'il couvre du texte courant.
pub(crate) struct LinkSpan {
    /// Le `w:hyperlink` dans le XML.
    pub at: Range<usize>,
    pub start: usize,
    pub end: usize,
    /// Posé à même le paragraphe : on peut écrire juste à côté.
    direct: bool,
}

impl LinkSpan {
    /// Ce qui se passe de `s` à `e` se passe-t-il dans le lien ? Il ne grandit
    /// que par le milieu : à ses bords, on écrit à côté, comme dans Word.
    pub(crate) fn holds(&self, s: usize, e: usize) -> bool {
        self.start <= s && e <= self.end && (s < e || self.start < s && s < self.end)
    }
}

impl Target {
    /// Le paragraphe, dans le document d'où vient la cible.
    pub(crate) fn node_in<'a, 'i>(&self, doc: &'a Document<'i>) -> Result<Node<'a, 'i>> {
        doc.get_node(self.node).ok_or_else(|| crate::DocxError("paragraphe perdu".into()))
    }

    /// Du texte barré, et rien d'autre, après la position `at` ?
    pub(crate) fn struck_after(&self, at: usize) -> bool {
        let last = self.inline.pieces.iter().zip(&self.spans).rfind(|(p, _)| !p.text.is_empty());
        at == self.text.chars().count() && last.is_some_and(|(_, span)| span.is_none())
    }

    /// Le champ ou l'objet au milieu duquel tombe la position `at`, même
    /// entre deux de ses morceaux : on n'y écrit pas, on n'y coupe pas.
    pub(crate) fn inside_unit(&self, at: usize) -> Option<&Piece> {
        let spans = || self.inline.pieces.iter().zip(&self.spans).filter_map(|(p, s)| Some((p, (*s)?)));
        spans().find(|(p, (a, _))| p.unit.is_some() && *a < at && spans().any(|(q, (_, b))| q.unit == p.unit && at < b)).map(|(p, _)| p)
    }

    /// Les liens qu'on lit dans le paragraphe, dans l'ordre.
    pub(crate) fn links(&self) -> Vec<LinkSpan> {
        let mut out: Vec<LinkSpan> = Vec::new();
        for (p, span) in self.inline.pieces.iter().zip(&self.spans) {
            let at = p.link.as_ref().and_then(|l| l.at.clone());
            let Some((at, (start, end))) = at.zip(*span).filter(|(_, (s, e))| e > s) else { continue };
            match out.last_mut().filter(|l| l.at == at) {
                Some(l) => l.end = end,
                None => out.push(LinkSpan { direct: p.top == at, at, start, end }),
            }
        }
        out
    }

    /// Les liens à côté desquels, et non dans lesquels, s'écrit ce qui prend
    /// la place de `s..e`.
    pub(crate) fn links_left(&self, s: usize, e: usize) -> Vec<LinkSpan> {
        let links = self.links();
        if links.iter().any(|l| l.holds(s, e)) { Vec::new() } else { links.into_iter().filter(|l| l.direct).collect() }
    }

    /// La mise en forme du run `ri`, pour un texte écrit à côté des liens
    /// `left` : sans leur allure s'il est à l'un d'eux.
    pub(crate) fn rpr_beside(&self, ri: usize, left: &[LinkSpan]) -> Result<String> {
        let run = &self.inline.runs[ri];
        if link_at(left, &run.range).is_some() { beside_link(&self.root_open, &run.rpr) } else { Ok(run.rpr.clone()) }
    }
}

/// Le lien, parmi `links`, qui contient `r`.
pub(crate) fn link_at<'a>(links: &'a [LinkSpan], r: &Range<usize>) -> Option<&'a LinkSpan> {
    links.iter().find(|l| l.at.start <= r.start && r.end <= l.at.end)
}

pub(crate) fn target(src: &str, doc: &Document, paragraph: &str) -> Result<Target> {
    let story = crate::story::parse_ref(paragraph)?;
    let paras = walk::paragraphs_in(doc, &story.scope);
    let local = story.local.as_str();
    let Some(index) = crate::story::local_index(&paras, local) else {
        return err(format!("paragraphe {paragraph} introuvable"));
    };
    let mut state = walk::State::default();
    for p in &paras[..index] {
        walk::inline(src, p.node, &mut state);
    }
    Ok(target_at(src, paras[index].node, &mut state))
}

/// [`target`] pour le paragraphe `p`, le parcours en étant à `state`
/// (commentaires et champs ouverts plus haut).
pub(crate) fn target_at(src: &str, p: Node, state: &mut walk::State) -> Target {
    let inline = walk::inline(src, p, state);
    let mut spans = Vec::with_capacity(inline.pieces.len());
    let mut text = String::new();
    let mut at = 0;
    for piece in &inline.pieces {
        if piece.rev.is_some_and(|(k, _)| k.removes()) {
            spans.push(None);
            continue;
        }
        let n = piece.text.chars().count();
        spans.push(Some((at, at + n)));
        at += n;
        text.push_str(&piece.text);
    }
    Target {
        inline,
        spans,
        text,
        p_range: p.range(),
        p_open: xml::open_tag(src, p),
        ppr_end: xml::w_child(p, "pPr").map(|n| n.range().end),
        p_inner_end: xml::inner_range(p).map(|r| r.end),
        mark_rpr: walk::mark_rpr(src, p),
        root_open: xml::open_tag(src, p.document().root_element()),
        ground: None,
        node: p.id(),
    }
}

/// Position (en caractères) de la `occurrence`-ième apparition de `find`.
pub(crate) fn find_in(text: &str, find: &str, occurrence: Option<usize>, paragraph: &str) -> Result<(usize, usize)> {
    if find.is_empty() {
        return err("passage à chercher vide");
    }
    let hits: Vec<usize> = text.match_indices(find).map(|(b, _)| text[..b].chars().count()).collect();
    let len = find.chars().count();
    match (hits.len(), occurrence) {
        (0, _) => err(format!("passage introuvable dans {paragraph} : « {find} »")),
        (1, None) => Ok((hits[0], hits[0] + len)),
        (n, None) => err(format!("passage présent {n} fois dans {paragraph} : préciser l'occurrence")),
        (n, Some(k)) if k == 0 || k > n => err(format!("occurrence {k} hors limites ({n} dans {paragraph})")),
        (_, Some(k)) => Ok((hits[k - 1], hits[k - 1] + len)),
    }
}

pub(crate) fn obstacle(p: &Piece) -> String {
    match &p.kind {
        Kind::Field(k) if k.starts_with("zotero") => "une citation Zotero".into(),
        Kind::Field(_) => "un champ (renvoi, numéro…)".into(),
        _ if p.rev.is_some() => "un passage déplacé ou un ajout imbriqué en suivi d'un autre auteur (l'accepter ou le refuser d'abord)".into(),
        Kind::Object(k) => format!("un objet ({k})"),
        _ => "un passage qu'on ne sait pas découper sans risque".into(),
    }
}

pub(crate) fn toks_of(text: &str) -> Vec<Tok> {
    let mut out = Vec::new();
    let mut buf = String::new();
    for c in text.chars() {
        let special = match c {
            '\t' => Some(Tok::Tab),
            '\n' => Some(Tok::Br),
            _ => None,
        };
        match special {
            Some(t) => {
                if !buf.is_empty() {
                    out.push(Tok::Text(std::mem::take(&mut buf)));
                }
                out.push(t);
            }
            None => buf.push(c),
        }
    }
    if !buf.is_empty() {
        out.push(Tok::Text(buf));
    }
    out
}

pub(crate) fn run_xml(start_tag: &str, rpr: &str, toks: &[Tok], deleted: bool) -> String {
    let mut out = String::from(start_tag);
    out.push_str(rpr);
    for t in toks {
        match t {
            Tok::Text(s) if deleted => out.push_str(&format!("<w:delText xml:space=\"preserve\">{}</w:delText>", escape_text(s))),
            Tok::Text(s) => out.push_str(&format!("<w:t xml:space=\"preserve\">{}</w:t>", escape_text(s))),
            Tok::Tab => out.push_str("<w:tab/>"),
            Tok::Ptab(raw) => out.push_str(raw),
            Tok::Br => out.push_str("<w:br/>"),
            Tok::Cr => out.push_str("<w:cr/>"),
            Tok::NoBreakHyphen => out.push_str("<w:noBreakHyphen/>"),
            Tok::SoftHyphen => out.push_str("<w:softHyphen/>"),
        }
    }
    out.push_str("</w:r>");
    out
}

/// Jetons d'un run coupés aux positions `a` et `b` (relatives au run, en
/// caractères) : avant, milieu, après.
pub(crate) fn cut(toks: &[Tok], a: usize, b: usize) -> (Vec<Tok>, Vec<Tok>, Vec<Tok>) {
    let (mut before, mut mid, mut after) = (Vec::new(), Vec::new(), Vec::new());
    let mut at = 0;
    for t in toks {
        let n = t.text().chars().count();
        let (s, e) = (at, at + n);
        at = e;
        match t {
            Tok::Text(txt) if s < a.max(s) || e > b.min(e) => {
                let chars: Vec<char> = txt.chars().collect();
                let take = |from: usize, to: usize| -> Option<Tok> {
                    let (from, to) = (from.clamp(s, e) - s, to.clamp(s, e) - s);
                    (from < to).then(|| Tok::Text(chars[from..to].iter().collect()))
                };
                before.extend(take(s, a));
                mid.extend(take(a, b));
                after.extend(take(b, e));
            }
            _ if n == 0 => {
                // Trait d'union conditionnel : suit le caractère précédent.
                if s <= a { before.push(t.clone()) } else if s < b { mid.push(t.clone()) } else { after.push(t.clone()) }
            }
            _ if e <= a => before.push(t.clone()),
            _ if s >= b => after.push(t.clone()),
            _ => mid.push(t.clone()),
        }
    }
    (before, mid, after)
}

/// Début (en caractères) de chaque run retouchable dans le texte courant.
pub(crate) fn run_starts(t: &Target) -> Vec<Option<usize>> {
    let mut starts = vec![None; t.inline.runs.len()];
    for (piece, span) in t.inline.pieces.iter().zip(&t.spans) {
        if let (Some((ri, ti)), Some((s, _))) = (piece.run, span)
            && starts[ri].is_none() {
                let before: usize = t.inline.runs[ri].toks[..ti].iter().map(|k| k.text().chars().count()).sum();
                starts[ri] = Some(s - before);
            }
    }
    starts
}

pub(crate) fn run_len(t: &Target, ri: usize) -> usize {
    t.inline.runs[ri].toks.iter().map(|k| k.text().chars().count()).sum()
}

/// La balise ouvrante `tag` (`<w:ins w:id="7" …>`) avec un autre identifiant.
fn with_id(tag: &str, id: u32) -> String {
    let tag = tag.find('>').map_or(tag, |i| &tag[..=i]);
    match tag.find(" w:id=\"") {
        Some(i) => {
            let v = i + " w:id=\"".len();
            let end = tag[v..].find('"').map_or(tag.len(), |j| v + j);
            format!("{}{id}{}", &tag[..v], &tag[end..])
        }
        None => tag.replacen("<w:ins", &format!("<w:ins w:id=\"{id}\""), 1),
    }
}

/// `w:id`, `w:author` et `w:date` d'un suivi.
pub(crate) fn rev_attrs(id: u32, sig: &Signature) -> String {
    format!("w:id=\"{id}\" w:author=\"{}\" w:date=\"{}\"", escape_attr(&sig.author), escape_attr(&sig.date))
}

pub(crate) fn next_ids(docx: &mut Docx, n: u32) -> Result<Vec<u32>> {
    // Un seul espace d'identifiants pour toutes les histoires et les commentaires.
    let mut base = 0;
    if let Some(c) = &docx.census {
        if c.orphans {
            return err("une note vient de partir avec son appel : à jouer sur le document entier");
        }
        base = c.top().max(xml::max_w_id(docx.document_xml()));
    } else {
        for part in docx.numbered_parts() {
            base = base.max(xml::max_w_id(&docx.part(&part)?.unwrap_or_default()));
        }
    }
    Ok((1..=n).map(|k| base + k).collect())
}

/// `w14:paraId` neuf, absent de toutes les histoires et des commentaires :
/// deux paragraphes coupés dans le même geste (même texte, même date)
/// auraient sinon reçu le même, ce que Word répare à l'ouverture.
pub(crate) fn fresh_para_id(docx: &mut Docx, seed: &str) -> Result<String> {
    Ok(fresh_para_ids(docx, seed, 1)?.remove(0))
}

/// `n` identifiants neufs d'un coup (les cellules d'un tableau) : les
/// histoires ne sont relues qu'une fois.
pub(crate) fn fresh_para_ids(docx: &mut Docx, seed: &str, n: usize) -> Result<Vec<String>> {
    let mut taken = std::collections::BTreeSet::new();
    if docx.census.is_some() {
        taken.extend(xml::para_ids(docx.document_xml()));
    } else {
        for part in docx.numbered_parts() {
            taken.extend(xml::para_ids(&docx.part(&part)?.unwrap_or_default()));
        }
    }
    let mut out = Vec::with_capacity(n);
    let mut salt = 0;
    while out.len() < n {
        let pid = xml::new_para_id(seed, salt);
        salt += 1;
        if !docx.census.as_ref().is_some_and(|c| c.has_para(&pid)) && taken.insert(pid.clone()) {
            out.push(pid);
        }
    }
    Ok(out)
}

#[derive(Debug, serde::Serialize)]
pub struct EditResult {
    /// Identifiants des suivis créés (suppression puis insertion).
    pub changes: Vec<u32>,
}

/// Ce qu'une retouche met à la place du passage.
#[derive(Clone, Copy)]
pub(crate) enum Fill<'a> {
    /// Du texte, dans la mise en forme du passage voisin, ajustée par celle
    /// choisie avant de taper.
    Text(&'a str, Option<&'a RunProps>),
    /// Un run déjà écrit (figure, appel de note).
    Raw(&'a str),
}

/// Remplace `find` par `with` dans le paragraphe `paragraph` (`p12` ou un
/// `w14:paraId`). `with` vide = suppression ; en suivi, signé `sig`.
pub fn replace(docx: &mut Docx, paragraph: &str, find: &str, occurrence: Option<usize>, with: &str, tracked: bool, sig: &Signature) -> Result<EditResult> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let t = target(&src, &doc, paragraph)?;
    let (s, e) = find_in(&t.text, find, occurrence, paragraph)?;
    drop(doc);
    replace_span(docx, &story.part, &src, &t, s, e, Fill::Text(with, None), tracked, sig)
}

/// Insère `with` à la position `at` (en caractères) du texte courant.
pub fn insert(docx: &mut Docx, paragraph: &str, at: usize, with: &str, tracked: bool, sig: &Signature) -> Result<EditResult> {
    type_over(docx, paragraph, at, at, with, None, tracked, sig)
}

/// Remplace les caractères `start..end` du texte courant par `with`.
pub fn replace_range(docx: &mut Docx, paragraph: &str, start: usize, end: usize, with: &str, tracked: bool, sig: &Signature) -> Result<EditResult> {
    type_over(docx, paragraph, start, end, with, None, tracked, sig)
}

/// La frappe du panneau : `start..end` du texte courant remplacé par `with`
/// (texte ajouté, sélection remplacée, retour arrière, Suppr). `props` : la
/// mise en forme choisie avant de taper, posée sur le seul texte ajouté.
#[allow(clippy::too_many_arguments)]
pub fn type_over(docx: &mut Docx, paragraph: &str, start: usize, end: usize, with: &str, props: Option<&RunProps>, tracked: bool, sig: &Signature) -> Result<EditResult> {
    replace_at(docx, paragraph, start, end, Fill::Text(with, props), tracked, sig)
}

/// Insère un run déjà écrit (figure, appel de note) à la position `at`, ou
/// à la toute fin du paragraphe ([`END`]).
pub(crate) fn insert_raw(docx: &mut Docx, paragraph: &str, at: usize, raw: &str, tracked: bool, sig: &Signature) -> Result<EditResult> {
    replace_at(docx, paragraph, at, at, Fill::Raw(raw), tracked, sig)
}

/// Remplace les caractères `start..end` (un objet entier : la figure qu'on
/// change) par un run déjà écrit : l'ancien effacé, le nouveau ajouté juste
/// après lui, d'un seul geste.
pub(crate) fn replace_raw(docx: &mut Docx, paragraph: &str, start: usize, end: usize, raw: &str, tracked: bool, sig: &Signature) -> Result<EditResult> {
    replace_at(docx, paragraph, start, end, Fill::Raw(raw), tracked, sig)
}

fn replace_at(docx: &mut Docx, paragraph: &str, start: usize, end: usize, fill: Fill, tracked: bool, sig: &Signature) -> Result<EditResult> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let mut t = target(&src, &doc, paragraph)?;
    if start > end || end != END && end > t.text.chars().count() {
        return err(if start == end { "position au-delà de la fin du paragraphe" } else { "passage au-delà de la fin du paragraphe" });
    }
    if let Fill::Text(_, Some(props)) = fill {
        props.check()?;
        t.ground = Some(Ground::of(docx, t.node_in(&doc)?)?);
    }
    drop(doc);
    replace_span(docx, &story.part, &src, &t, start, end, fill, tracked, sig)
}

#[allow(clippy::too_many_arguments)]
fn replace_span(docx: &mut Docx, part: &str, src: &str, t: &Target, s: usize, e: usize, fill: Fill, tracked: bool, sig: &Signature) -> Result<EditResult> {
    if s == e && matches!(fill, Fill::Text("", _)) {
        return Ok(EditResult { changes: Vec::new() });
    }
    let ids = next_ids(docx, 3)?;
    let Span { edits, made, lost } = span_edits(src, t, s, e, fill, tracked, sig, [ids[0], ids[1], ids[2]])?;
    // Toutes les épissures tombent dans le paragraphe : seul lui peut
    // garder une enveloppe de suivi vidée.
    let grow: isize = edits.iter().map(|(r, t)| t.len() as isize - r.len() as isize).sum();
    let p_after = t.p_range.start..(t.p_range.end as isize + grow) as usize;
    let out = drop_empty_revisions_in(xml::splice(src, edits)?, p_after, &t.root_open)?;
    docx.set_part(part, out);
    if lost {
        crate::story::drop_orphan_notes(docx)?;
    }
    Ok(EditResult { changes: made })
}

/// Les retouches d'un passage dans le XML de sa partie.
pub(crate) struct Span {
    pub edits: Vec<(Range<usize>, String)>,
    /// Suivis posés, sans doublon.
    pub made: Vec<u32>,
    /// Un objet entier est parti sans trace : peut-être un appel de note.
    pub lost: bool,
}

/// Ce qu'il faut réécrire pour mettre `fill` à la place des caractères
/// `s..e` du paragraphe. `ids` : trois identifiants neufs (le passage
/// effacé, l'ajout, et la suite d'un ajout d'autrui qu'on coupe).
#[allow(clippy::too_many_arguments)]
pub(crate) fn span_edits(src: &str, t: &Target, s: usize, e: usize, fill: Fill, tracked: bool, sig: &Signature, ids: [u32; 3]) -> Result<Span> {
    let inserting = !matches!(fill, Fill::Text("", _));
    // Tout ce qui est couvert doit être retouchable par cet auteur, ou un
    // objet entier (figure, note, citation, équation) qu'on efface d'un bloc.
    // Son propre ajout se retouche sans trace ; dans l'ajout d'un autre, on
    // efface en suivi imbriqué (`w:ins` > `w:del`) et on ajoute en coupant
    // son insertion, comme Word.
    let own = |ri: usize| t.inline.runs[ri].ins.as_ref().is_some_and(|(_, a)| *a == sig.author);
    let foreign = |ri: usize| t.inline.runs[ri].ins.as_ref().is_some_and(|(_, a)| *a != sig.author);
    let allowed = |ri: usize| !foreign(ri) || t.inline.runs[ri].ins_tag.is_some();
    // (position XML, effacé sans trace : ajout de l'auteur lui-même)
    let mut units: Vec<(Range<usize>, bool)> = Vec::new();
    let mut unit_spans: Vec<(Range<usize>, usize, usize)> = Vec::new();
    for (piece, span) in t.inline.pieces.iter().zip(&t.spans) {
        let Some((ps, pe)) = *span else { continue };
        if !(ps < e && pe > s && ps != pe) || piece.run.is_some_and(|(ri, _)| allowed(ri)) {
            continue;
        }
        if let Some(u) = &piece.unit {
            if let Some(a) = piece.unit_ins.as_ref().filter(|a| **a != sig.author) {
                return err(format!("le passage touche un objet ajouté en suivi par {a} : refuser cet ajout plutôt que l'effacer"));
            }
            match unit_spans.iter_mut().find(|(r, _, _)| r == u) {
                Some((_, a, b)) => {
                    *a = (*a).min(ps);
                    *b = (*b).max(pe);
                }
                None => unit_spans.push((u.clone(), ps, pe)),
            }
            continue;
        }
        return err(format!("le passage touche {} : retouche refusée", obstacle(piece)));
    }
    if s == e
        && let Some(piece) = t.inside_unit(s)
    {
        return err(format!("le passage coupe {} : écrire avant ou après", obstacle(piece)));
    }
    for (u, _, _) in &unit_spans {
        // Bornes de l'objet entier dans le texte (tous ses morceaux).
        let (us, ue) = t.inline.pieces.iter().zip(&t.spans).filter(|(p, _)| p.unit.as_ref() == Some(u)).filter_map(|(_, sp)| *sp).fold((usize::MAX, 0), |(a, b), (x, y)| (a.min(x), b.max(y)));
        if us < s || ue > e {
            let piece = t.inline.pieces.iter().find(|p| p.unit.as_ref() == Some(u)).unwrap();
            return err(format!("le passage coupe {} : le sélectionner en entier pour l'effacer", obstacle(piece)));
        }
        units.push((u.clone(), t.inline.pieces.iter().any(|p| p.unit.as_ref() == Some(u) && p.unit_ins.is_some())));
    }
    let starts = run_starts(t);
    // Les liens à côté desquels on écrit, et leurs runs.
    let left = if inserting { t.links_left(s, e) } else { Vec::new() };
    let beside = |ri: usize| link_at(&left, &t.inline.runs[ri].range);
    let mut touched: Vec<usize> = (0..t.inline.runs.len())
        .filter(|&ri| allowed(ri))
        .filter(|&ri| {
            let Some(rs) = starts[ri] else { return false };
            let re = rs + run_len(t, ri);
            if s == e { rs < s && s < re } else { rs < e && re > s }
        })
        .collect();
    // Insertion pure à une frontière : accrocher au run qui finit en `s`,
    // sinon à celui qui commence en `s`.
    let mut anchor_after = true;
    if touched.is_empty() && s == e {
        // Une insertion de l'auteur au même endroit passe devant : la frappe
        // prolonge son propre ajout.
        // Hors de l'ajout d'un autre si possible : texte ordinaire d'abord.
        let ends_here = |ri: &usize| allowed(*ri) && beside(*ri).is_none() && starts[*ri].is_some_and(|rs| rs + run_len(t, *ri) == s);
        let starts_here = |ri: &usize| allowed(*ri) && beside(*ri).is_none() && starts[*ri] == Some(s);
        let n = t.inline.runs.len();
        let own_end = (0..n).rev().filter(ends_here).find(|ri| own(*ri));
        let own_start = (0..n).filter(starts_here).find(|ri| own(*ri));
        if let Some(ri) = own_end {
            touched.push(ri);
        } else if let Some(ri) = own_start {
            touched.push(ri);
            anchor_after = false;
        } else if let Some(ri) = (0..n).rev().filter(ends_here).find(|ri| !foreign(*ri)) {
            touched.push(ri);
        } else if let Some(ri) = (0..n).filter(starts_here).find(|ri| !foreign(*ri)) {
            touched.push(ri);
            anchor_after = false;
        } else if let Some(ri) = (0..n).rev().find(ends_here) {
            touched.push(ri);
        } else if let Some(ri) = (0..n).find(starts_here) {
            touched.push(ri);
            anchor_after = false;
        }
    }
    let [del_id, ins_id, reopen_id] = ids;
    let mut made = Vec::new();
    let mut edits: Vec<(Range<usize>, String)> = Vec::new();
    let mut lost = false;
    for (u, own) in &units {
        let out = if tracked && !own {
            let (text, struck) = crate::erase::strike_raw(&t.root_open, &src[u.clone()], del_id, sig)?;
            if struck {
                made.push(del_id);
            }
            lost |= !struck;
            text
        } else {
            // Un commentaire ou un signet posé sur l'objet peut finir plus
            // loin : ses bornes restent.
            lost = true;
            crate::review::kept_markers_in(&t.root_open, &src[u.clone()])?
        };
        edits.push((u.clone(), out));
    }

    let plain_run = |rpr: &str| -> Result<String> {
        Ok(match fill {
            Fill::Raw(run) => run.to_string(),
            Fill::Text(text, props) => run_xml("<w:r>", &typed_rpr(&t.root_open, rpr, props, t.ground.as_ref())?, &toks_of(text), false),
        })
    };
    let new_run = |rpr: &str| -> Result<String> {
        let r = plain_run(rpr)?;
        Ok(if tracked { format!("<w:ins {}>{r}</w:ins>", rev_attrs(ins_id, sig)) } else { r })
    };

    if touched.is_empty() {
        if s != e && units.is_empty() {
            return err("aucun texte retouchable à cet endroit");
        }
        if inserting {
            // Après l'objet effacé, sinon contre l'objet voisin (figure, note,
            // lien…), sinon en fin de paragraphe ou juste après ses propriétés.
            let outer = |r: &Range<usize>| link_at(&left, r).map_or(r, |l| &l.at).clone();
            let pieces = || t.inline.pieces.iter().zip(&t.spans).filter_map(|(p, sp)| sp.filter(|(ps, pe)| pe > ps).map(|x| (p, x)));
            let before = pieces().rfind(|(_, (_, pe))| *pe == s).map(|(p, _)| p);
            let after = pieces().find(|(_, (ps, _))| *ps == s).map(|(p, _)| p);
            let place = |p: &Piece| outer(p.unit.as_ref().unwrap_or(&p.top));
            let next_to = before.map(|p| place(p).end).or(after.map(|p| place(p).start));
            let at = units.iter().map(|(u, _)| outer(u).end).max().or(next_to).or(if s == 0 { t.ppr_end.or(t.p_inner_end) } else { t.p_inner_end });
            // À côté d'un lien, la mise en forme de son texte moins la sienne ;
            // sans texte voisin, celle de la marque de paragraphe, comme Word.
            let near = before.into_iter().chain(after).find_map(|p| p.run).map(|(ri, _)| ri).filter(|ri| beside(*ri).is_some());
            let run = new_run(&near.map_or_else(|| Ok(t.mark_rpr.clone()), |ri| t.rpr_beside(ri, &left))?)?;
            match at {
                Some(a) => edits.push((a..a, run)),
                // `<w:p/>` ou `<w:p></w:p>` : on réécrit le paragraphe entier.
                None => edits.push((t.p_range.clone(), format!("{}{run}</w:p>", t.p_open))),
            }
            if tracked {
                made.push(ins_id);
            }
        }
    } else {
        // Accroché devant son propre ajout, le texte se lit à la suite de ce
        // qui le précède : il en prend la mise en forme.
        let before = (!anchor_after).then(|| (0..t.inline.runs.len()).rev().find(|&ri| starts[ri].is_some_and(|rs| rs + run_len(t, ri) == s && rs < s))).flatten();
        // L'ajout va dans le dernier run qui n'est pas à un lien qu'on quitte,
        // sinon juste après le premier de ces liens.
        let host = touched.iter().rev().copied().find(|&ri| beside(ri).is_none());
        let first = before.into_iter().chain(touched.iter().copied()).find(|&ri| beside(ri).is_none()).unwrap_or(touched[0]);
        let first_rpr = t.rpr_beside(first, &left)?;
        let mut deleted_any = false;
        let mut inserted = false;
        for &ri in &touched {
            let run = &t.inline.runs[ri];
            let rs = starts[ri].unwrap();
            let (before, mid, after) = if s == e && touched.len() == 1 && !(rs < s && s < rs + run_len(t, ri)) {
                // Accroche à une frontière.
                if anchor_after { (run.toks.clone(), vec![], vec![]) } else { (vec![], vec![], run.toks.clone()) }
            } else {
                cut(&run.toks, s.saturating_sub(rs), e.saturating_sub(rs).min(run_len(t, ri)))
            };
            let mut out = String::new();
            if !before.is_empty() {
                out.push_str(&run_xml(&run.start_tag, &run.rpr, &before, false));
            }
            // Dans son propre ajout, l'auteur efface et ajoute sans suivi.
            let mine = own(ri);
            if !mid.is_empty() && tracked && !mine {
                deleted_any = true;
                out.push_str(&format!("<w:del {}>{}</w:del>", rev_attrs(del_id, sig), run_xml(&run.start_tag, &run.rpr, &mid, true)));
            }
            if Some(ri) == host && inserting {
                if mine || (foreign(ri) && !tracked) {
                    out.push_str(&plain_run(&first_rpr)?);
                } else if foreign(ri) {
                    // Couper l'ajout de l'autre : le sien, puis la suite du sien.
                    let reopen = run.ins_tag.as_deref().map(|tag| with_id(tag, reopen_id)).unwrap_or_default();
                    out.push_str(&format!("</w:ins>{}{reopen}", new_run(&first_rpr)?));
                    inserted = true;
                } else {
                    out.push_str(&new_run(&first_rpr)?);
                    inserted = tracked;
                }
            }
            if !after.is_empty() {
                out.push_str(&run_xml(&run.start_tag, &run.rpr, &after, false));
            }
            edits.push((run.range.clone(), out));
        }
        if host.is_none() && inserting {
            let end = touched.first().and_then(|&ri| beside(ri)).map_or(t.p_range.end, |l| l.at.end);
            edits.push((end..end, new_run(&first_rpr)?));
            inserted = tracked;
        }
        if deleted_any {
            made.push(del_id);
        }
        if inserted {
            made.push(ins_id);
        }
    }
    made.sort_unstable();
    made.dedup();
    Ok(Span { edits, made, lost })
}

/// Retire les enveloppes de suivi vidées par une retouche (pas les marques
/// de paragraphe ou de ligne, vides par nature).
pub(crate) fn drop_empty_revisions(text: &str) -> Result<String> {
    let doc = xml::parse(text)?;
    let edits: Vec<_> = doc.descendants().filter(|n| droppable(*n)).map(|n| (n.range(), String::new())).collect();
    if edits.is_empty() {
        return Ok(text.to_string());
    }
    xml::splice(text, edits)
}

/// Suivi vide (dans un paragraphe, un lien ou une équation), ou lien ou
/// équation que les décisions ont vidés (un ajout refusé) : le plus haut.
fn droppable(n: roxmltree::Node) -> bool {
    let math = |n: roxmltree::Node, name: &str| n.is_element() && n.tag_name().namespace() == Some(xml::M) && n.tag_name().name() == name;
    let empty_rev = |n: roxmltree::Node| (xml::is_w(n, "ins") || xml::is_w(n, "del")) && !n.children().any(|c| c.is_element());
    let blank_link = |n: roxmltree::Node| xml::is_w(n, "hyperlink") && n.children().filter(|c| c.is_element()).all(empty_rev);
    let blank_eq = |n: roxmltree::Node| math(n, "oMath") && n.children().filter(|c| c.is_element()).all(empty_rev);
    let blank_para = |n: roxmltree::Node| math(n, "oMathPara") && n.children().filter(|c| c.is_element()).all(|c| math(c, "oMathParaPr") || blank_eq(c)) && n.children().any(blank_eq);
    if blank_para(n) || blank_link(n) {
        return true;
    }
    if blank_eq(n) {
        return !n.parent().is_some_and(blank_para);
    }
    empty_rev(n)
        && n.parent().is_some_and(|p| {
            xml::is_w(p, "p") || xml::is_w(p, "hyperlink") && !blank_link(p) || (p.tag_name().namespace() == Some(xml::M) && !(blank_eq(p) || p.parent().is_some_and(blank_para)) && !math(p, "ctrlPr"))
        })
}

/// Comme [`drop_empty_revisions`], en ne relisant que `range` (un
/// paragraphe) sous la balise racine `root_open`, qui déclare les espaces de
/// noms ; relit tout le texte si ce fragment ne s'analyse pas seul.
pub(crate) fn drop_empty_revisions_in(text: String, range: Range<usize>, root_open: &str) -> Result<String> {
    let Some(slice) = text.get(range.clone()) else { return drop_empty_revisions(&text) };
    if !["<w:ins", "<w:del", "oMath", "<w:hyperlink"].iter().any(|k| slice.contains(k)) {
        return Ok(text);
    }
    let close = root_open.trim_start_matches('<').split(|c: char| c.is_whitespace() || c == '>' || c == '/').next().unwrap_or("");
    let wrapped = format!("{root_open}{slice}</{close}>");
    let shift = root_open.len();
    let edits: Vec<(Range<usize>, String)> = match xml::parse(&wrapped) {
        Ok(doc) => doc
            .descendants()
            .filter(|n| droppable(*n))
            .filter(|n| n.range().start >= shift && n.range().end <= shift + slice.len())
            .map(|n| (n.range().start - shift + range.start..n.range().end - shift + range.start, String::new()))
            .collect(),
        Err(_) => return drop_empty_revisions(&text),
    };
    if edits.is_empty() {
        return Ok(text);
    }
    xml::splice(&text, edits)
}

impl From<std::fmt::Error> for DocxError {
    fn from(e: std::fmt::Error) -> Self {
        DocxError(e.to_string())
    }
}
