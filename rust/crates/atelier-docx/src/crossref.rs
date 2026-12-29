//! Renvoyer à une figure, un tableau ou une équation : « Figure 2 », « Fig. 2 » ou
//! « 2 ». Un signet tient le numéro dans la légende, un champ `REF` le répète dans
//! le texte : il reste au bon numéro ([`crate::recount`]).
//!
//! Il dit aussi où elle est : « page 3 » (`PAGEREF`, que la page tient à jour :
//! [`crate::toc::turn_pages`]), « ci-dessus » ou « ci-dessous » (`REF … \p`).
//!
//! C'est le « Renvoi » de Word, à deux choses près : le champ garde l'allure du
//! texte où il est (`\* MERGEFORMAT`), là où Word y met celle de la légende ; et le
//! numéro se cite aussi tout seul.

use crate::caption::{Cite, Kind, Legend, Words, word_at};
use crate::edit::{self, Target, cut, next_ids, run_starts, run_xml, target};
use crate::field::{Bookmark, Code, bookmarks, fresh_names};
use crate::numbered::within;
use crate::ops::{Until, cleared};
use crate::story::{Scope, local_index};
use crate::typed::{self, Cover, dress, opened, shut};
use crate::walk::{Piece, Tok, paragraphs_in};
use crate::xml;
use crate::{Docx, Result, Signature, err};
use roxmltree::Node;
use serde::Deserialize;
use serde_json::{Value, json};
use std::ops::Range;

/// Comment s'écrit un renvoi.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Form {
    /// « Figure 2 », comme le dit la légende.
    #[default]
    Full,
    /// « Fig. 2 ».
    Short,
    /// « 2 ».
    Number,
    /// « page 3 ».
    Page,
    /// « ci-dessus », ou « ci-dessous ».
    Above,
}

/// Ce qui s'écrit : le champ `code`, qui montre `shown`, et ce qui l'entoure.
struct Said {
    before: String,
    shown: String,
    after: String,
    code: String,
}

/// Pose un renvoi à la légende du paragraphe `to` à la position `at` de
/// `paragraph` ; `over` : à la place du texte qui va de `at` jusque-là ; `page` :
/// celle de la légende, que seule la page connaît. Rend où il finit, et les suivis
/// posés.
#[allow(clippy::too_many_arguments)]
pub fn insert(docx: &mut Docx, paragraph: &str, at: usize, over: Option<&Until>, to: &str, form: Form, page: Option<&str>, tracked: bool, sig: &Signature) -> Result<Value> {
    // Un refus ne laisse rien derrière lui.
    let mut trial = docx.clone();
    // Le numéro cité doit suivre, même s'il était tapé.
    let numbered = typed::automate(&mut trial)?;
    let cited = Cited::find(&mut trial, to, form)?;
    let name = anchor(&mut trial, to, &cited)?;
    let seat = cleared(&mut trial, paragraph, at, over, tracked, sig)?;
    let told = match form {
        Form::Page => {
            let Some(page) = page.filter(|p| is_page(p)) else { return err("la page de cette légende n'est pas connue") };
            Said { before: "page\u{a0}".into(), shown: page.to_string(), after: String::new(), code: format!(r"PAGEREF {name} \h \* MERGEFORMAT") }
        }
        Form::Above => {
            let words = trial.model()?.words;
            let shown = if above(&mut trial, &name, &seat.paragraph, seat.at > cited.at.start)? { words.above } else { words.below };
            Said { before: String::new(), shown: shown.to_string(), after: String::new(), code: format!(r"REF {name} \p \h \* MERGEFORMAT") }
        }
        _ => Said { before: cited.before.clone(), shown: cited.text.clone(), after: cited.after.clone(), code: citing(&name) },
    };
    let written = format!("{}{}{}", told.before, told.shown, told.after);
    // Écrit comme une frappe, il a l'allure de ses voisins ; le champ s'y range.
    let mut changes = edit::insert(&mut trial, &seat.paragraph, seat.at, &written, tracked, sig)?.changes;
    let from = seat.at + told.before.chars().count();
    let cover = Cover { at: from..from + told.shown.chars().count(), code: told.code, mark: None };
    let (story, src) = trial.story_src(&seat.paragraph)?;
    let doc = xml::parse(&src)?;
    let t = target(&src, &doc, &seat.paragraph)?;
    let edits = dress(&src, t.node_in(&doc)?, &t, &[cover]);
    trial.set_part(&story.part, xml::splice(&src, edits)?);
    // La légende est-elle encore là, et ne se cite-t-elle pas elle-même ?
    let now = xml::parse(trial.document_xml())?;
    match bookmarks(now.root()).into_iter().find(|b| b.name == name).map(|b| b.text()) {
        Some(text) if text == cited.text => {}
        None => return err("la légende citée est dans le texte que ce renvoi remplace"),
        Some(text) if text.is_empty() => return err("la légende citée est dans le texte que ce renvoi remplace"),
        _ => return err("une légende ne peut pas se citer dans son propre numéro"),
    }
    *docx = trial;
    changes.splice(0..0, seat.changes);
    Ok(numbered.tell(json!({"paragraph": seat.paragraph, "at": seat.at + written.chars().count(), "changes": changes})))
}

/// Le code d'un renvoi au signet `name`.
pub(crate) fn citing(name: &str) -> String {
    format!(r"REF {name} \h \* MERGEFORMAT")
}

/// Un numéro de page se lit-il dans `p` ? « 12 », « iv », « A3 ».
pub(crate) fn is_page(p: &str) -> bool {
    (1..=12).contains(&p.len()) && p.chars().all(char::is_alphanumeric)
}

/// Le champ `code` montre-t-il la page d'une légende, et la page le tient-elle à
/// jour ? Ceux que Word a posés l'attendent, lui.
pub(crate) fn turns(code: &Code) -> bool {
    let ours = code.arg(0).is_some_and(|mark| mark.to_lowercase().starts_with("_ref"));
    code.name() == "PAGEREF" && ours && code.values(r"\*").any(|v| v.eq_ignore_ascii_case("MERGEFORMAT"))
}

/// Le signet `name` est-il plus haut que le paragraphe `id` ? `same` : s'il est
/// dedans.
fn above(docx: &mut Docx, name: &str, id: &str, same: bool) -> Result<bool> {
    let Some(k) = rank(docx, id)? else { return err("« ci-dessus » ne se dit que dans le corps du texte") };
    let doc = xml::parse(docx.document_xml())?;
    let here = paragraphs_in(&doc, &Scope::Body)[k].node;
    let mark = bookmarks(doc.root()).into_iter().find(|b| b.name == name).map_or(0, |b| b.start.range().start);
    Ok(if here.range().contains(&mark) { same } else { mark < here.range().start })
}

/// Ce qu'un renvoi prend à une légende.
struct Cited {
    /// Ce qu'il répète, et où, dans le texte de la légende.
    text: String,
    at: Range<usize>,
    /// Ce qui s'écrit autour : « Fig. », ou les parenthèses d'une équation.
    before: String,
    after: String,
}

impl Cited {
    fn find(docx: &mut Docx, to: &str, form: Form) -> Result<Cited> {
        let Some(k) = rank(docx, to)? else { return err("un renvoi cite une légende du corps du texte") };
        let model = docx.model()?;
        let Some((p, l)) = model.paragraphs.get(k).and_then(|p| Some((p, p.legend.as_ref()?))) else {
            return err("ce paragraphe n'a pas de numéro à citer");
        };
        Ok(Cited::of(l, &p.text, form, &model.words))
    }

    /// Ce qu'un renvoi prend à la légende `l`, qui commence le paragraphe `text`.
    fn of(l: &Legend, text: &str, form: Form, words: &Words) -> Cited {
        let text: Vec<char> = text.chars().collect();
        let number = l.at..l.at + l.number.chars().count();
        // « (3) », au bout de la ligne d'une équation : la parenthèse se répète aussi.
        let around = |k: Option<usize>, signs: [char; 2]| k.and_then(|k| text.get(k)).filter(|x| signs.contains(x)).map(char::to_string).unwrap_or_default();
        let bare = l.label.is_empty();
        let (open, close) = if bare { (around(number.start.checked_sub(1), ['(', '[']), around(Some(number.end), [')', ']'])) } else { Default::default() };
        let word = match form {
            Form::Number => None,
            Form::Short => short(l).or_else(|| bare.then(|| words.equation.chars().take(2).chain(['.']).collect())),
            // « page 3 » et « ci-dessus » se tiennent à ce que cite « Figure 2 ».
            Form::Full | Form::Page | Form::Above => bare.then(|| words.equation.to_string()),
        };
        // Le mot de la légende, quand c'est lui qu'on répète.
        let whole = word.is_none() && form != Form::Number;
        let at = if whole { blank(&text)..number.end } else { number };
        Cited {
            text: text[at.clone()].iter().collect(),
            at,
            before: word.map(|w| w + "\u{a0}").unwrap_or_default() + &open,
            after: close,
        }
    }

    fn said(&self) -> String {
        format!("{}{}{}", self.before, self.text, self.after)
    }
}

/// Ce qu'écrirait un renvoi à la légende `l`, qui commence le paragraphe `text`.
pub(crate) fn cite(l: &Legend, text: &str, words: &Words) -> Cite {
    let said = |form| Cited::of(l, text, form, words).said();
    let (full, short) = (said(Form::Full), said(Form::Short));
    Cite { short: (short != full).then_some(short), full, number: said(Form::Number) }
}

/// Où commence le mot d'une légende.
fn blank(text: &[char]) -> usize {
    crate::caption::blank(text, 0)
}

/// Ce qui précède le numéro, abrégé : « Fig. », « Extended Data Fig. ». `None` :
/// ce mot ne s'abrège pas, comme « Tableau ».
fn short(l: &Legend) -> Option<String> {
    let c: Vec<char> = l.label.chars().collect();
    let (from, to) = (0..c.len()).filter(|i| *i == 0 || !c[*i - 1].is_alphabetic()).find_map(|i| word_at(&c, i).filter(|(k, ..)| matches!(k, Kind::Figure | Kind::Equation)).map(|(.., end)| (i, end)))?;
    let brief = match c[from].to_ascii_lowercase() {
        'a' => "Abb.",
        'e' => "Eq.",
        'é' | 'É' => "Éq.",
        'g' => "Gl.",
        _ => "Fig.",
    };
    Some(c[..from].iter().collect::<String>() + brief + &c[to..].iter().collect::<String>())
}

/// Le rang d'un paragraphe du corps du texte ; `None` : il est ailleurs.
pub(crate) fn rank(docx: &mut Docx, paragraph: &str) -> Result<Option<usize>> {
    let (story, src) = docx.story_src(paragraph)?;
    if story.scope != Scope::Body {
        return Ok(None);
    }
    let doc = xml::parse(&src)?;
    match local_index(&paragraphs_in(&doc, &story.scope), &story.local) {
        Some(k) => Ok(Some(k)),
        None => Err(crate::place::lost(paragraph)),
    }
}

/// Le nom du signet qui tient `cited` dans la légende du paragraphe `id` : un neuf
/// s'il n'y en a pas. Rien ne se voit, et Word n'en suit aucun.
fn anchor(docx: &mut Docx, id: &str, cited: &Cited) -> Result<String> {
    let (story, src) = docx.story_src(id)?;
    let doc = xml::parse(&src)?;
    let t = target(&src, &doc, id)?;
    let p = t.node_in(&doc)?;
    if let Some(name) = holding(p, &t, &cited.at) {
        return Ok(name);
    }
    let mark = (next_ids(docx, 1)?[0], fresh_names(docx, "_Ref", &format!("{id}{}", cited.text), 1)?.remove(0));
    let Some(edits) = enclose(&t, &cited.at, &opened(&mark), &shut(&mark)) else { return err("le numéro de cette légende ne se prête pas à un renvoi") };
    docx.set_part(&story.part, xml::splice(&src, edits)?);
    Ok(mark.1)
}

/// Les morceaux qui portent les caractères `at` d'un paragraphe, et la place de
/// ces morceaux dans le XML. `None` : un autre texte s'y mêle, ou un objet n'y est
/// qu'à moitié.
fn spread<'t>(t: &'t Target, at: &Range<usize>) -> Option<(Vec<(&'t Piece, usize, usize)>, Range<usize>)> {
    let spot = |pc: &Piece| pc.run.map(|(ri, _)| t.inline.runs[ri].range.clone()).or_else(|| pc.unit.clone());
    let live = t.inline.pieces.iter().zip(&t.spans).filter_map(|(pc, s)| s.filter(|(a, b)| a < b).map(|(a, b)| (pc, a, b)));
    let (own, others): (Vec<_>, Vec<_>) = live.partition(|(_, a, b)| *a < at.end && at.start < *b);
    let whole = |(pc, a, b): &(&Piece, usize, usize)| pc.run.is_some() || at.start <= *a && *b <= at.end;
    if !own.iter().all(whole) {
        return None;
    }
    let place = spot(own.first()?.0)?.start..spot(own.last()?.0)?.end;
    // Le run qui dépasse se coupe : ce qu'il a d'autre reste dehors.
    let edges = [own.first()?.0.run, own.last()?.0.run].map(|r| r.map(|(ri, _)| ri));
    let apart = |pc: &Piece| {
        let s = spot(pc).unwrap_or(pc.top.clone());
        s.end <= place.start || place.end <= s.start || pc.run.is_some_and(|(ri, _)| edges.contains(&Some(ri)))
    };
    others.iter().all(|(pc, ..)| apart(pc)).then_some((own, place))
}

/// Le signet qui tient les caractères `at` du paragraphe `p`, et eux seuls. Word
/// refait ceux de ses tables (`_Toc`) : on n'y compte pas.
pub(crate) fn holding(p: Node, t: &Target, at: &Range<usize>) -> Option<String> {
    let inside = within(t, at);
    let place = match &inside {
        Some((number, own)) => number.place(own)?,
        None => spread(t, at)?.1,
    };
    let said: String = t.text.chars().skip(at.start).take(at.len()).collect();
    // Autour du numéro d'une équation, il répéterait aussi ses parenthèses.
    let home = p.descendants().find(|n| n.range().start == place.start && n.is_element()).and_then(|n| n.parent());
    let level = |b: &Bookmark| inside.is_none() || b.start.parent() == home;
    let around = bookmarks(p).into_iter().filter(|b| b.start.range().start <= place.start && place.end <= b.end.range().end && level(b));
    around.filter(|b| !b.name.to_lowercase().starts_with("_toc")).find(|b| b.text() == said).map(|b| b.name.to_string())
}

/// Les retouches qui posent `open` devant les caractères `at` du paragraphe, et
/// `close` derrière : un run qui dépasse se coupe.
pub(crate) fn enclose(t: &Target, at: &Range<usize>, open: &str, close: &str) -> Option<Vec<(Range<usize>, String)>> {
    if let Some((number, own)) = within(t, at) {
        return number.enclose(&own, open, close);
    }
    let (own, place) = spread(t, at)?;
    let starts = run_starts(t);
    let mut edits = Vec::new();
    // Où couper chaque run, et ce qui s'y pose.
    let mut cuts: Vec<(usize, usize, &str)> = Vec::new();
    for (pc, k, x, tag) in [(own.first()?.0, at.start, place.start, open), (own.last()?.0, at.end, place.end, close)] {
        match pc.run {
            Some((ri, _)) => cuts.push((ri, k - starts[ri]?, tag)),
            None => edits.push((x..x, tag.to_string())),
        }
    }
    for cuts in cuts.chunk_by(|a, b| a.0 == b.0) {
        let run = &t.inline.runs[cuts[0].0];
        let written = |toks: &[Tok]| if toks.is_empty() { String::new() } else { run_xml(&run.start_tag, &run.rpr, toks, false) };
        let (mut out, mut rest, mut from) = (String::new(), run.toks.clone(), 0);
        for (_, k, tag) in cuts {
            let (left, _, right) = cut(&rest, k - from, k - from);
            out.push_str(&written(&left));
            out.push_str(tag);
            (rest, from) = (right, *k);
        }
        edits.push((run.range.clone(), out + &written(&rest)));
    }
    Some(edits)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn un_mot_abrege() {
        let of = |label: &str| short(&Legend { kind: Kind::Figure, label: label.into(), number: "1".into(), at: 0, text: 0, auto: true, cite: Cite::default() });
        for (label, want) in [
            ("Figure", Some("Fig.")),
            ("FIGURE", Some("Fig.")),
            ("Fig.", Some("Fig.")),
            ("Extended Data Figure", Some("Extended Data Fig.")),
            ("Figure supplémentaire", Some("Fig. supplémentaire")),
            ("Équation", Some("Éq.")),
            ("Equation", Some("Eq.")),
            ("Abbildung", Some("Abb.")),
            ("Tableau", None),
            ("Table", None),
            ("Carte", None),
        ] {
            assert_eq!(of(label).as_deref(), want, "{label}");
        }
    }
}
