//! Les équations du texte, écrites en LaTeX : on les pose, on les corrige, on
//! les centre ou les rend à leur ligne, on les déplace.
//!
//! En suivi, une équation neuve est un seul ajout. Une correction se note
//! comme Word la note, seuls les signes qui changent barrés ou ajoutés
//! ([`math_track`]). Dans les deux cas, c'est un seul geste : quel que soit le
//! nombre de ses marques, il se lit et se décide d'un coup.
//!
//! Son numéro ([`crate::numbered`]) reste à part : la corriger n'y touche pas.

use crate::crossref::rank;
use crate::edit::{self, next_ids, rev_attrs, target};
use crate::math::{added_by, inner_revisions, is_m, lines_from_latex};
use crate::math_track::{self, Marks};
use crate::model::Para;
use crate::numbered::{Tail, fresh, has_several, split};
use crate::place::{Held, Kind, Load, Place, Seat, Shift, lay};
use crate::review::{self, Decision};
use crate::typed::{self, Automated};
use crate::walk::Formula;
use crate::xml::{self, M, is_w, open_tag, w_attr};
use crate::{Docx, DocxError, Result, Signature, caption, err};
use roxmltree::{Document, Node};
use serde::Deserialize;
use serde_json::Value;
use std::ops::Range;

/// Une équation en OMML : ce que dit chacune de ses lignes, les réglages du cadre
/// qui la centre, et son numéro.
struct Omml {
    lines: Vec<String>,
    frame: Option<String>,
    tail: Option<Tail>,
}

impl Omml {
    /// Celle qu'écrit `latex`, une ligne par `\\`.
    fn written(latex: &str) -> Result<Omml> {
        Ok(Omml { lines: lines_from_latex(latex)?, frame: None, tail: None })
    }

    /// Celle du document, comme Word l'a écrite.
    fn read(src: &str, eq: Node) -> Omml {
        // Le saut qui sépare deux lignes n'est à aucune des deux.
        let breaks = |n: Node| is_m(n, "r") && n.children().any(|c| is_w(c, "br"));
        let line = |n: Node| n.children().filter(|c| c.is_element() && !breaks(*c)).map(|c| &src[c.range()]).collect::<String>();
        let frame = eq.children().find(|c| is_m(*c, "oMathParaPr")).map(|n| src[n.range()].to_string());
        match split(src, eq) {
            Some((lines, tail)) => Omml { lines, frame, tail: Some(tail) },
            None => Omml { lines: lines_of(eq).into_iter().map(line).collect(), frame, tail: None },
        }
    }

    /// Ses `m:oMath` : un par ligne, ou un seul qui les réunit devant leur numéro.
    fn maths(&self) -> Vec<String> {
        // Word réunit deux équations voisines que ne sépare pas un saut de ligne.
        const BREAK: &str = r#"<m:r><m:rPr><m:sty m:val="p"/></m:rPr><w:br/></m:r>"#;
        let whole = |inside: String| format!("<m:oMath xmlns:m=\"{M}\">{inside}</m:oMath>");
        let last = self.lines.len().saturating_sub(1);
        match (&self.tail, &self.lines[..]) {
            (None, lines) => lines.iter().enumerate().map(|(k, line)| whole(format!("{line}{}", if k < last { BREAK } else { "" }))).collect(),
            (Some(tail), [line]) => vec![whole(tail.around(line))],
            (Some(tail), lines) => vec![whole(tail.around(&format!("<m:eqArr>{}</m:eqArr>", lines.iter().map(|line| format!("<m:e>{line}</m:e>")).collect::<String>())))],
        }
    }

    /// Dans une ligne de texte.
    fn inline(&self) -> Result<String> {
        match &self.maths()[..] {
            [line] => Ok(line.clone()),
            _ => err(r"une équation de plusieurs lignes reste centrée : dans une ligne de texte, l'écrire avec \begin{aligned} … \end{aligned}"),
        }
    }

    /// Centrée sur sa ligne.
    fn framed(&self) -> String {
        let frame = self.frame.as_deref().unwrap_or(r#"<m:oMathParaPr><m:jc m:val="centerGroup"/></m:oMathParaPr>"#);
        format!("<m:oMathPara xmlns:m=\"{M}\">{frame}{}</m:oMathPara>", self.maths().concat())
    }

    fn shown(&self, display: bool) -> Result<String> {
        if display { Ok(self.framed()) } else { self.inline() }
    }
}

fn lines_of<'a, 'i>(eq: Node<'a, 'i>) -> Vec<Node<'a, 'i>> {
    if is_m(eq, "oMath") { vec![eq] } else { eq.children().filter(|c| is_m(*c, "oMath")).collect() }
}

/// La `index`-ième équation du paragraphe, depuis 0 et sans celles qui sont
/// barrées : ce qu'elle est, son élément, et la place qu'elle tient dans le
/// texte.
fn nth<'a, 'i>(src: &str, doc: &'a Document<'i>, paragraph: &str, index: usize) -> Result<(Formula, Node<'a, 'i>, Range<usize>)> {
    xml::require_w_prefix(doc)?;
    let t = target(src, doc, paragraph)?;
    let mut seen: Vec<_> = t.inline.pieces.into_iter().zip(t.spans).filter_map(|(p, span)| p.math.zip(span)).collect();
    if index >= seen.len() {
        return err(format!("équation {} introuvable dans {paragraph} ({} équation(s))", index + 1, seen.len()));
    }
    let (formula, (start, end)) = seen.swap_remove(index);
    let eq = doc.descendants().find(|n| n.is_element() && n.range() == formula.at).ok_or_else(|| DocxError("équation introuvable dans le document".into()))?;
    if !src[eq.range()].starts_with("<m:") {
        return err("équation écrite avec un préfixe inhabituel : à corriger dans Word");
    }
    Ok((formula, eq, start..end))
}

/// Les marques d'un autre dans l'équation : la réécrire les perdrait.
fn alone_in(eq: Node, sig: &Signature) -> Result<()> {
    match inner_revisions(eq).iter().find(|r| r.author != sig.author) {
        Some(r) => err(format!("équation déjà retouchée en suivi par {} : accepter ou refuser ce suivi d'abord", r.author)),
        None => Ok(()),
    }
}

// ------------------------------------------------------------- pose

/// Pose une équation à la position `at` du paragraphe : dans la ligne, ou
/// centrée sur la sienne (`display`).
pub fn insert(docx: &mut Docx, paragraph: &str, at: usize, latex: &str, display: bool, tracked: bool, sig: &Signature) -> Result<Seat> {
    pose(docx, paragraph, at, &Omml::written(latex)?, display, tracked, sig)
}

/// Pose une équation sur sa ligne, son numéro contre la marge. Les numéros tapés à
/// la main suivent désormais, puisqu'elle s'y ajoute.
pub fn insert_numbered(docx: &mut Docx, paragraph: &str, at: usize, latex: &str, tracked: bool, sig: &Signature) -> Result<(Seat, Automated)> {
    let mut new = Omml::written(latex)?;
    let mut trial = docx.clone();
    let counted = typed::automate(&mut trial)?;
    new.tail = Some(fresh(&mut trial, paragraph)?);
    let seat = pose(&mut trial, paragraph, at, &new, true, tracked, sig)?;
    *docx = trial;
    Ok((seat, counted))
}

fn pose(docx: &mut Docx, paragraph: &str, at: usize, new: &Omml, display: bool, tracked: bool, sig: &Signature) -> Result<Seat> {
    let raw = new.shown(display)?;
    let load = Load { kind: Kind::Equation, line: &raw, own: &raw, tall: display };
    lay(docx, paragraph, at, if display { Place::Own } else { Place::Line }, &load, tracked, sig)
}

// ------------------------------------------------------- correction

/// Comment se tient une équation : centrée sur sa ligne, numérotée. `None` : comme
/// elle est.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
pub struct Stand {
    #[serde(default)]
    pub display: Option<bool>,
    #[serde(default)]
    pub numbered: Option<bool>,
}

/// Réécrit la `index`-ième équation du paragraphe et, si `stand` le demande, la
/// centre sur sa ligne ou la rend au texte, lui donne un numéro ou le lui ôte. Ce
/// qui n'y change pas reste tel que Word l'a écrit.
#[allow(clippy::too_many_arguments)]
pub fn replace(docx: &mut Docx, paragraph: &str, index: usize, latex: &str, stand: Stand, tracked: bool, sig: &Signature) -> Result<(Seat, Automated)> {
    let new = Omml::written(latex)?;
    let had = {
        let (_, src) = docx.story_src(paragraph)?;
        let doc = xml::parse(&src)?;
        nth(&src, &doc, paragraph, index)?.0.number.is_some()
    };
    let numbered = stand.display != Some(false) && stand.numbered.unwrap_or(had);
    // Un refus ne laisse rien derrière lui.
    let mut trial = docx.clone();
    let mut counted = Automated::default();
    let mut tail = None;
    if numbered && !had {
        unnumbered(&mut trial, paragraph)?;
        counted = typed::automate(&mut trial)?;
        tail = Some(fresh(&mut trial, paragraph)?);
    }
    let display = if numbered { Some(true) } else { stand.display };
    let seat = correct(&mut trial, paragraph, index, latex, new, display, tail, tracked, sig)?;
    if had && !numbered {
        reframe(&mut trial, paragraph, index, seat.own, &|omml| omml.tail = None)?;
    }
    *docx = trial;
    Ok((seat, counted))
}

/// Refuse un second numéro à l'équation qui en a un au bout de sa ligne.
fn unnumbered(docx: &mut Docx, paragraph: &str) -> Result<()> {
    let Some(k) = rank(docx, paragraph)? else { return Ok(()) };
    let model = docx.model()?;
    let row = |p: &Para| p.cell.map(|[t, r, _]| (t, r));
    let home = model.paragraphs.get(k).and_then(row);
    // Dans un tableau, il est dans la cellule d'à côté.
    let near = model.paragraphs.iter().enumerate().filter(|(i, p)| *i == k || home.is_some() && row(p) == home);
    match near.filter_map(|(_, p)| p.legend.as_ref()).find(|l| l.kind == caption::Kind::Equation && l.label.is_empty()) {
        Some(l) => err(format!("cette équation a déjà son numéro au bout de la ligne : ({})", l.number)),
        None => Ok(()),
    }
}

/// La correction de [`replace`] ; `tail` : le numéro que reçoit l'équation.
#[allow(clippy::too_many_arguments)]
fn correct(docx: &mut Docx, paragraph: &str, index: usize, latex: &str, mut new: Omml, display: Option<bool>, tail: Option<Tail>, tracked: bool, sig: &Signature) -> Result<Seat> {
    let (_, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let (old, eq, span) = nth(&src, &doc, paragraph, index)?;
    alone_in(eq, sig)?;
    if has_several(eq) {
        return err("cette équation a un numéro à chaque ligne : elle se corrige dans Word");
    }
    let display = display.unwrap_or(old.display);
    new.shown(display)?;
    let same = old.latex == latex || Omml::written(&old.latex).is_ok_and(|o| o.lines == new.lines);
    let held = Held { paragraph, index, at: span.start, len: span.len() };
    if display && !old.display && !held.is_alone(docx)? {
        // Du texte l'entoure : elle passe sur sa propre ligne.
        let own = if same && inner_revisions(eq).is_empty() { Omml::read(&src, eq) } else { new };
        let raw = Omml { tail, ..own }.framed();
        let load = Load { kind: Kind::Equation, line: &raw, own: &raw, tall: true };
        let to = Shift { to: paragraph.into(), at: span.start, place: Place::Own, copy: false };
        drop(doc);
        return match held.shift(docx, &to, &load, tracked, sig)? {
            Some(seat) => Ok(seat),
            None => err("équation introuvable dans le document"),
        };
    }
    // Son propre ajout, noté signe à signe, se réécrit avec son numéro.
    let mine = tail.is_some() && added_by(eq, &sig.author);
    if display && !old.display {
        reframe(docx, paragraph, index, true, &|_| ())?;
    }
    if mine {
        new.tail = tail.clone();
    }
    let changes = if same && !mine { Vec::new() } else { rewrite(docx, paragraph, index, &new, tracked, sig)? };
    match tail.filter(|_| !mine) {
        Some(tail) => reframe(docx, paragraph, index, true, &|omml| omml.tail = Some(tail.clone()))?,
        None if !display && old.display => reframe(docx, paragraph, index, false, &|omml| omml.tail = None)?,
        None => {}
    }
    Ok(Seat { paragraph: paragraph.into(), index, at: span.start, changes, own: display })
}

/// Met une équation seule sur sa ligne dans un cadre qui la centre, ou l'en sort ;
/// `tune` lui donne un numéro, ou le lui ôte. Comme dans Word, sans suivi.
fn reframe(docx: &mut Docx, paragraph: &str, index: usize, display: bool, tune: &dyn Fn(&mut Omml)) -> Result<()> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let (_, eq, _) = nth(&src, &doc, paragraph, index)?;
    let mut omml = Omml::read(&src, eq);
    tune(&mut omml);
    let out = xml::splice(&src, vec![(eq.range(), omml.shown(display)?)])?;
    drop(doc);
    docx.set_part(&story.part, out);
    Ok(())
}

/// Réécrit une équation à sa place, dans son cadre.
fn rewrite(docx: &mut Docx, paragraph: &str, index: usize, new: &Omml, tracked: bool, sig: &Signature) -> Result<Vec<u32>> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let (old, eq, span) = nth(&src, &doc, paragraph, index)?;
    let kept = Omml::read(&src, eq);
    let mine = added_by(eq, &sig.author);
    let tail = kept.tail.map(|tail| if mine { tail.kept() } else { tail });
    if old.number.is_some() && tail.as_ref().is_none_or(Tail::is_marked) {
        return err("le numéro de cette équation est ajouté en suivi : accepter ou refuser ce suivi d'abord");
    }
    let new = &Omml { lines: new.lines.clone(), frame: kept.frame, tail: new.tail.clone().or(tail) };
    let whole = new.shown(old.display)?;
    let around = eq.ancestors().skip(1).take_while(|a| !is_w(*a, "p")).find(|a| is_w(*a, "ins") || is_w(*a, "moveTo"));
    let inner = inner_revisions(eq);
    let (edits, changes) = match around {
        Some(r) if tracked && !(is_w(r, "ins") && w_attr(r, "author") == Some(sig.author.as_str())) => {
            let who = w_attr(r, "author").unwrap_or("un autre auteur");
            return err(format!("équation ajoutée ou déplacée en suivi par {who} : accepter ou refuser ce suivi d'abord"));
        }
        // Son propre ajout se réécrit sans autre trace.
        Some(_) => (vec![(eq.range(), whole)], Vec::new()),
        None if mine => {
            let since = Signature { date: inner[0].date.clone(), ..sig.clone() };
            (vec![(eq.range(), format!("<w:ins {}>{whole}</w:ins>", rev_attrs(inner[0].id, &since)))], Vec::new())
        }
        // Sa propre correction se reprend de l'équation d'origine : un seul
        // suivi, de l'ancienne à la nouvelle.
        None if !inner.is_empty() => {
            let ids: Vec<u32> = inner.iter().map(|r| r.id).collect();
            drop(doc);
            let mut work = docx.clone();
            review::decide_set(&mut work, &ids, Decision::Reject)?;
            let changes = rewrite(&mut work, paragraph, index, new, true, sig)?;
            *docx = work;
            return Ok(changes);
        }
        None if !tracked => (vec![(eq.range(), whole)], Vec::new()),
        None => {
            let mut marks = Marks { author: sig.author.clone(), date: sig.date.clone(), next: next_ids(docx, 1)?[0], ids: Vec::new() };
            match merged(&src, eq, new, &mut marks) {
                Some(edits) => (edits, marks.ids),
                // Trop différentes pour se comparer signe à signe.
                None if eq.parent().is_some_and(|p| is_w(p, "p")) => {
                    drop(doc);
                    return Ok(edit::replace_raw(docx, paragraph, span.start, span.end, &whole, true, sig)?.changes);
                }
                None => return err("équation dans un lien, un champ ou un contrôle de contenu : à corriger dans Word, ou sans suivi"),
            }
        }
    };
    let out = xml::splice(&src, edits)?;
    drop(doc);
    docx.set_part(&story.part, out);
    Ok(changes)
}

/// L'équation `eq` devenue `new`, ligne à ligne, ce qui change noté en suivi.
fn merged(src: &str, eq: Node, new: &Omml, marks: &mut Marks) -> Option<Vec<(Range<usize>, String)>> {
    let root = open_tag(src, eq.document().root_element());
    let olds = lines_of(eq);
    let mut edits = Vec::new();
    let news = new.maths();
    for (old, line) in olds.iter().zip(&news).filter(|_| olds.len() == news.len()) {
        let line = xml::under_root(&root, line);
        let doc = xml::parse(&line).ok()?;
        let body = math_track::merge(src, *old, &line, doc.root_element().first_element_child()?, marks)?;
        edits.push((old.range(), format!("<m:oMath xmlns:m=\"{M}\">{body}</m:oMath>")));
    }
    (!edits.is_empty()).then_some(edits)
}

// ------------------------------------------------------ déplacement

/// Porte la `index`-ième équation du paragraphe à un autre endroit du même
/// texte.
pub fn shift(docx: &mut Docx, paragraph: &str, index: usize, to: &Shift, tracked: bool, sig: &Signature) -> Result<Value> {
    let (_, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let (old, eq, span) = nth(&src, &doc, paragraph, index)?;
    alone_in(eq, sig)?;
    let kept = Omml::read(&src, eq);
    let omml = if inner_revisions(eq).is_empty() { kept } else { Omml { tail: kept.tail.map(|t| t.kept()), ..Omml::written(&old.latex)? } };
    // L'ancienne place, barrée, garderait le signet que cite un renvoi.
    if tracked && !to.copy && omml.tail.as_ref().is_some_and(Tail::is_cited) {
        return err("cette équation est citée par un renvoi : elle se déplace hors suivi");
    }
    let own = omml.framed();
    // Avec un numéro ou plusieurs lignes, elle reste seule sur la sienne.
    let line = if omml.tail.is_some() { None } else { omml.inline().ok() };
    let to = Shift { place: if line.is_some() { to.place } else { Place::Own }, ..to.clone() };
    let load = Load { kind: Kind::Equation, line: line.as_deref().unwrap_or(&own), own: &own, tall: old.display };
    drop(doc);
    let held = Held { paragraph, index, at: span.start, len: span.len() };
    let seat = held.shift(docx, &to, &load, tracked, sig)?;
    Ok(held.tell(seat))
}
