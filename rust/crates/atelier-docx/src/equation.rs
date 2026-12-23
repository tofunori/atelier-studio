//! Les équations du texte, écrites en LaTeX : on les pose, on les corrige, on
//! les centre ou les rend à leur ligne, on les déplace.
//!
//! En suivi, une équation neuve est un seul ajout. Une correction se note
//! comme Word la note, seuls les signes qui changent barrés ou ajoutés
//! ([`math_track`]). Dans les deux cas, c'est un seul geste : quel que soit le
//! nombre de ses marques, il se lit et se décide d'un coup.

use crate::edit::{self, next_ids, rev_attrs, target};
use crate::math::{added_by, inner_revisions, is_m, lines_from_latex};
use crate::math_track::{self, Marks};
use crate::place::{Held, Kind, Load, Place, Seat, Shift, lay};
use crate::review::{self, Decision};
use crate::walk::Formula;
use crate::xml::{self, M, is_w, open_tag, w_attr};
use crate::{Docx, DocxError, Result, Signature, err};
use roxmltree::{Document, Node};
use serde_json::Value;
use std::ops::Range;

/// Une équation en OMML : ses lignes (`m:oMath`), et les réglages du cadre qui
/// la centre.
struct Omml {
    lines: Vec<String>,
    frame: Option<String>,
}

impl Omml {
    /// Celle qu'écrit `latex`, une ligne par `\\`.
    fn written(latex: &str) -> Result<Omml> {
        // Word réunit deux équations voisines que ne sépare pas un saut de ligne.
        const BREAK: &str = r#"<m:r><m:rPr><m:sty m:val="p"/></m:rPr><w:br/></m:r></m:oMath>"#;
        let mut lines = lines_from_latex(latex)?;
        let last = lines.len() - 1;
        for line in &mut lines[..last] {
            *line = line.replace("</m:oMath>", BREAK);
        }
        Ok(Omml { lines, frame: None })
    }

    /// Celle du document, comme Word l'a écrite.
    fn read(src: &str, eq: Node) -> Omml {
        // Le cadre est parfois seul à déclarer le préfixe `m:`.
        let line = |n: Node| match &src[n.range()] {
            s if open_tag(src, n).contains("xmlns:m=") => s.to_string(),
            s => s.replacen("<m:oMath", &format!("<m:oMath xmlns:m=\"{M}\""), 1),
        };
        Omml { lines: lines_of(eq).into_iter().map(line).collect(), frame: eq.children().find(|c| is_m(*c, "oMathParaPr")).map(|n| src[n.range()].to_string()) }
    }

    /// Dans une ligne de texte.
    fn inline(&self) -> Result<String> {
        match &self.lines[..] {
            [line] => Ok(line.clone()),
            _ => err(r"une équation de plusieurs lignes reste centrée : dans une ligne de texte, l'écrire avec \begin{aligned} … \end{aligned}"),
        }
    }

    /// Centrée sur sa ligne.
    fn framed(&self) -> String {
        let frame = self.frame.as_deref().unwrap_or(r#"<m:oMathParaPr><m:jc m:val="centerGroup"/></m:oMathParaPr>"#);
        format!("<m:oMathPara xmlns:m=\"{M}\">{frame}{}</m:oMathPara>", self.lines.concat())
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
    let raw = Omml::written(latex)?.shown(display)?;
    let load = Load { kind: Kind::Equation, line: &raw, own: &raw, tall: display };
    lay(docx, paragraph, at, if display { Place::Own } else { Place::Line }, &load, tracked, sig)
}

// ------------------------------------------------------- correction

/// Réécrit la `index`-ième équation du paragraphe et, si `display` le demande,
/// la centre sur sa ligne ou la rend au texte. Ce qui n'y change pas reste tel
/// que Word l'a écrit.
#[allow(clippy::too_many_arguments)]
pub fn replace(docx: &mut Docx, paragraph: &str, index: usize, latex: &str, display: Option<bool>, tracked: bool, sig: &Signature) -> Result<Seat> {
    let new = Omml::written(latex)?;
    let (_, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let (old, eq, span) = nth(&src, &doc, paragraph, index)?;
    alone_in(eq, sig)?;
    let display = display.unwrap_or(old.display);
    new.shown(display)?;
    let same = old.latex == latex || Omml::written(&old.latex).is_ok_and(|o| o.lines == new.lines);
    let held = Held { paragraph, index, at: span.start, len: span.len() };
    if display && !old.display && !held.is_alone(docx)? {
        // Du texte l'entoure : elle passe sur sa propre ligne.
        let raw = if same && inner_revisions(eq).is_empty() { Omml::read(&src, eq).framed() } else { new.framed() };
        let load = Load { kind: Kind::Equation, line: &raw, own: &raw, tall: true };
        let to = Shift { to: paragraph.into(), at: span.start, place: Place::Own, copy: false };
        drop(doc);
        if let Some(seat) = held.shift(docx, &to, &load, tracked, sig)? {
            return Ok(seat);
        }
    }
    if display && !old.display {
        reframe(docx, paragraph, index, true)?;
    }
    let changes = if same { Vec::new() } else { rewrite(docx, paragraph, index, &new, tracked, sig)? };
    if !display && old.display {
        reframe(docx, paragraph, index, false)?;
    }
    Ok(Seat { paragraph: paragraph.into(), index, at: span.start, changes, own: display })
}

/// Met une équation seule sur sa ligne dans un cadre qui la centre, ou l'en
/// sort. Comme dans Word, sans suivi.
fn reframe(docx: &mut Docx, paragraph: &str, index: usize, display: bool) -> Result<()> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let (_, eq, _) = nth(&src, &doc, paragraph, index)?;
    let out = xml::splice(&src, vec![(eq.range(), Omml::read(&src, eq).shown(display)?)])?;
    drop(doc);
    docx.set_part(&story.part, out);
    Ok(())
}

/// Réécrit une équation à sa place, dans son cadre.
fn rewrite(docx: &mut Docx, paragraph: &str, index: usize, new: &Omml, tracked: bool, sig: &Signature) -> Result<Vec<u32>> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let (old, eq, span) = nth(&src, &doc, paragraph, index)?;
    let whole = Omml { lines: new.lines.clone(), frame: Omml::read(&src, eq).frame }.shown(old.display)?;
    let around = eq.ancestors().skip(1).take_while(|a| !is_w(*a, "p")).find(|a| is_w(*a, "ins") || is_w(*a, "moveTo"));
    let inner = inner_revisions(eq);
    let (edits, changes) = match around {
        Some(r) if tracked && !(is_w(r, "ins") && w_attr(r, "author") == Some(sig.author.as_str())) => {
            let who = w_attr(r, "author").unwrap_or("un autre auteur");
            return err(format!("équation ajoutée ou déplacée en suivi par {who} : accepter ou refuser ce suivi d'abord"));
        }
        // Son propre ajout se réécrit sans autre trace.
        Some(_) => (vec![(eq.range(), whole)], Vec::new()),
        None if added_by(eq, &sig.author) => {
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
    for (old, line) in olds.iter().zip(&new.lines).filter(|_| olds.len() == new.lines.len()) {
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
    let omml = if inner_revisions(eq).is_empty() { Omml::read(&src, eq) } else { Omml::written(&old.latex)? };
    let own = omml.framed();
    let line = omml.inline().ok();
    let to = Shift { place: if line.is_some() { to.place } else { Place::Own }, ..to.clone() };
    let load = Load { kind: Kind::Equation, line: line.as_deref().unwrap_or(&own), own: &own, tall: old.display };
    drop(doc);
    let held = Held { paragraph, index, at: span.start, len: span.len() };
    let seat = held.shift(docx, &to, &load, tracked, sig)?;
    Ok(held.tell(seat))
}
