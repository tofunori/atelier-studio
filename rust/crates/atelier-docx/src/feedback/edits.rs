//! Ses modifications de texte posées sur le .tex, une phrase à la fois
//! (maquette « lot2 » choisie par Thierry le 2026-11-12).
//!
//! Chaque phrase qu'il a touchée ([`super::word`]) devient une [`Edit`] :
//! - `apply` : sa retouche se fond dans la phrase d'aujourd'hui
//!   ([`super::merge`]), prête à accepter ;
//! - `done` : le .tex dit déjà ce qu'il propose ;
//! - `changed` : l'auteur a repris les mêmes mots depuis, ou le LaTeX ne
//!   s'écrit pas à coup sûr ([`Why`]) ; sa version s'affiche à côté et Claude
//!   peut fusionner ;
//! - `note` : ce qu'il a tapé en français dans le texte, qui n'est pas du
//!   texte de l'article mais une consigne : il devient un commentaire.
//!
//! Rien n'est écrit dans le .tex ici.

use super::latex::render;
use super::merge::{Merge, Page};
use super::round::UNTRACKED_FROM;
use super::word::{Shape, Unit, is_abbreviation, is_closer, is_panel, text_of, words_of};
use super::{Fit, Place, Why, line_span};
use crate::model::DocModel;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::ops::Range;

#[derive(Debug, Clone, Serialize)]
pub struct Edit {
    /// Rang dans le document (1, 2…).
    pub n: usize,
    /// [`edit_key`] : la même à chaque lecture du .docx, quoi que devienne le
    /// .tex et quelle que soit la copie envoyée à laquelle on le compare.
    pub key: String,
    /// apply, done, changed, note
    pub status: &'static str,
    /// La phrase telle qu'il l'a lue ; celle du .tex si l'auteur l'a reprise
    /// depuis et que la retouche s'y fond (`apply`).
    pub before: String,
    /// La même, avec sa retouche.
    pub after: String,
    /// Sa retouche mot à mot : ("", texte gardé), ("-", retiré), ("+", ajouté).
    pub diff: Vec<(&'static str, String)>,
    /// Ce qui remplace `place.text` si l'auteur accepte (`apply`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latex: Option<String>,
    /// Pourquoi elle attend l'auteur (`changed`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub why: Option<Why>,
    pub author: String,
    pub date: String,
    /// Aucune marque dans Word : vue en comparant à la copie envoyée.
    pub untracked: bool,
    pub place: Place,
}

/// Longueur de chaque moitié d'une clé.
const HALF: usize = 10;

/// Reconnaît une retouche d'un fichier à l'autre : l'empreinte de la phrase
/// avant, puis après ([`key_halves`]).
pub fn edit_key(before: &str, after: &str) -> String {
    let half = |text: &str| if text.is_empty() { "0".repeat(HALF) } else { hex::encode(&Sha256::digest(text)[..HALF / 2]) };
    half(before) + &half(after)
}

/// La phrase d'avant et celle d'après, telles que la clé les reconnaît ;
/// `None` : il n'y en a pas (phrase ajoutée, phrase retirée).
pub fn key_halves(key: &str) -> [Option<&str>; 2] {
    [0..HALF, HALF..2 * HALF].map(|half| key.get(half).filter(|h| h.contains(|c| c != '0')))
}

/// Minuscules ASCII sans accents ni ponctuation : « Sierra-Hernández » →
/// « sierrahernandez ».
pub(super) fn fold(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars().flat_map(char::to_lowercase) {
        let c = match c {
            'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'ö' | 'õ' | 'ø' => 'o',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'ç' => 'c',
            'ñ' => 'n',
            _ => c,
        };
        if c.is_ascii_alphanumeric() {
            out.push(c);
        }
    }
    out
}

/// Mots retirés (-) et ajoutés (+) entre ses deux phrases, espaces compris
/// (plus longue sous-suite commune) : ce que montrent l'éditeur et le chat.
fn word_diff(before: &str, after: &str) -> Vec<(&'static str, String)> {
    let split = |t: &str| -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for c in t.chars() {
            match out.last_mut() {
                Some(last) if last.chars().last().is_some_and(char::is_whitespace) == c.is_whitespace() => last.push(c),
                _ => out.push(c.to_string()),
            }
        }
        out
    };
    let (a, b) = (split(before), split(after));
    let mut out: Vec<(&'static str, String)> = Vec::new();
    let mut push = |op: &'static str, t: &str| match out.last_mut() {
        Some((o, prev)) if *o == op => prev.push_str(t),
        _ => out.push((op, t.to_string())),
    };
    if a.len() * b.len() > 250_000 {
        push("-", before);
        push("+", after);
        return out;
    }
    let mut lcs = vec![vec![0u16; b.len() + 1]; a.len() + 1];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            lcs[i][j] = if a[i] == b[j] { lcs[i + 1][j + 1] + 1 } else { lcs[i + 1][j].max(lcs[i][j + 1]) };
        }
    }
    let (mut i, mut j) = (0, 0);
    while i < a.len() || j < b.len() {
        if i < a.len() && j < b.len() && a[i] == b[j] {
            push("", &a[i]);
            i += 1;
            j += 1;
        } else if i < a.len() && (j == b.len() || lcs[i + 1][j] >= lcs[i][j + 1]) {
            // le mot retiré d'abord, puis celui qui le remplace
            push("-", &a[i]);
            i += 1;
        } else {
            push("+", &b[j]);
            j += 1;
        }
    }
    out
}

/// Ce que devient une phrase retouchée, et où.
struct Verdict {
    status: &'static str,
    latex: Option<String>,
    place: Place,
    /// La phrase avant et après, si ce ne sont pas celles de Word.
    shown: Option<(String, String)>,
    why: Option<Why>,
}

impl Verdict {
    fn new(status: &'static str, place: Place) -> Verdict {
        Verdict { status, latex: None, place, shown: None, why: None }
    }

    fn changed(why: Why, place: Place) -> Verdict {
        Verdict { why: Some(why), ..Verdict::new("changed", place) }
    }

    fn apply(latex: String, place: Place) -> Verdict {
        Verdict { latex: Some(latex), ..Verdict::new("apply", place) }
    }
}

/// Ses modifications, phrase par phrase, dans l'ordre du document.
pub(super) fn edits(model: &DocModel, page: &Page, reviewer: &str) -> Vec<Edit> {
    if page.tex.tokens.is_empty() {
        return Vec::new();
    }
    let changes: HashMap<u32, (&str, &str)> = model.changes.iter().map(|c| (c.id, (c.author.as_str(), c.date.as_str()))).collect();
    let sentences = &page.doc.sentences;
    let mut n = 0;
    let mut out = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    for (k, s) in sentences.iter().enumerate() {
        // Une phrase déplacée compte une fois, à la première des deux places.
        if s.shape == Shape::Same || matches!(s.shape, Shape::Moved(Some(twin)) if twin < k) {
            continue;
        }
        n += 1;
        let verdict = match s.shape {
            _ if is_reference(page, s.para) => page.bibliography().map(|(file, at)| Verdict::changed(Why::new("bib", ""), line(page, file, at, Fit::Paragraph))),
            Shape::Added => added(page, k),
            Shape::Removed => removed(page, k),
            Shape::Moved(twin) => moved(page, k, twin),
            Shape::Note => near(page, k, Fit::Paragraph).map(|p| Verdict::new("note", p)),
            _ => edited(page, k),
        };
        let Some(verdict) = verdict.or_else(|| near(page, k, Fit::Near).map(|p| Verdict::changed(Why::new("lost", ""), p))) else { continue };
        let twin = if let Shape::Moved(Some(twin)) = s.shape { Some(&sentences[twin]) } else { None };
        let ids = || s.changes.iter().chain(twin.iter().flat_map(|t| &t.changes));
        let mut by: HashMap<&str, usize> = HashMap::new();
        let mut date = "";
        for (author, at) in ids().filter_map(|id| changes.get(id)) {
            *by.entry(author).or_default() += 1;
            date = date.max(at);
        }
        let text = (text_of(&page.doc.units[s.old.clone()]), text_of(&s.new));
        let mut key = edit_key(&text.0, &text.1);
        let twins = seen.entry(key.clone()).or_default();
        *twins += 1;
        if *twins > 1 {
            key = format!("{key}x{twins}");
        }
        let (before, after) = verdict.shown.unwrap_or(match s.shape {
            // Une phrase déplacée se montre telle quelle, sans rouge ni vert.
            Shape::Moved(_) if text.0.is_empty() => (text.1.clone(), text.1),
            Shape::Moved(_) => (text.0.clone(), text.0),
            _ => text,
        });
        out.push(Edit {
            n,
            key,
            untracked: ids().next().is_some() && ids().all(|id| *id >= UNTRACKED_FROM),
            status: verdict.status,
            diff: word_diff(&before, &after),
            before,
            after,
            latex: verdict.latex,
            why: verdict.why,
            author: by.iter().max_by_key(|(n, k)| (**k, std::cmp::Reverse(**n))).map_or(reviewer, |(n, _)| n).to_string(),
            date: date.to_string(),
            place: verdict.place,
        });
    }
    out
}

/// Ces atomes, comme place d'une retouche.
fn place(page: &Page, atoms: &Range<usize>, fit: Fit) -> Place {
    let (file, start, end) = page.bytes(atoms);
    Place::new(page.tex, file, start, end, fit)
}

/// La ligne du .tex la plus proche d'une phrase dont rien ne se retrouve :
/// avant elle dans son paragraphe, sinon après, sinon chez les voisins.
fn near(page: &Page, sentence: usize, fit: Fit) -> Option<Place> {
    let doc = page.doc;
    let s = &doc.sentences[sentence];
    let hit = |u: usize| page.atom[u].filter(|_| doc.units[u].is_word());
    let (from, to) = (doc.para_start[s.para], doc.para_start[s.para + 1]);
    let atom = (from..s.old.start)
        .rev()
        .find_map(hit)
        .or_else(|| (s.old.start..to).find_map(hit))
        .or_else(|| (0..from).rev().find_map(hit))
        .or_else(|| (to..doc.units.len()).find_map(hit))?;
    let a = &page.tex.atoms[atom];
    Some(line(page, a.file, a.start, fit))
}

/// La ligne du .tex qui contient cet octet.
pub(super) fn line(page: &Page, file: usize, byte: usize, fit: Fit) -> Place {
    let (start, end) = line_span(&page.tex.files[file].text, byte);
    Place::new(page.tex, file, start, end, fit)
}

/// Ce paragraphe est une entrée de la liste des références, composée depuis
/// le .bib : rien n'y répond dans le .tex.
pub(super) fn is_reference(page: &Page, para: usize) -> bool {
    page.doc.references.contains(&para) && page.bibliography().is_some()
}

/// Une phrase récrite : fondue dans celle du .tex si c'est sûr.
fn edited(page: &Page, sentence: usize) -> Option<Verdict> {
    let here = page.passage(sentence).map(|p| (page.merge(sentence, &p), p));
    Some(match here {
        Some((Merge::Ready { latex, before, after, mine }, p)) => {
            let fit = if mine { Fit::Changed } else { Fit::Exact };
            Verdict { shown: mine.then_some((before, after)), ..Verdict::apply(latex, place(page, &p, fit)) }
        }
        Some((Merge::Done, p)) => Verdict::new("done", place(page, &p, Fit::Exact)),
        Some((Merge::Clash(why), p)) => match already(page, &page.doc.sentences[sentence].new) {
            Some(found) => Verdict::new("done", place(page, &found, Fit::Exact)),
            None => Verdict::changed(why, place(page, &p, Fit::Changed)),
        },
        None => Verdict::new("done", place(page, &already(page, &page.doc.sentences[sentence].new)?, Fit::Exact)),
    })
}

/// Ces mots (quatre au moins) se suivent déjà quelque part dans le .tex.
fn already(page: &Page, units: &[Unit]) -> Option<Range<usize>> {
    let words = words_of(units);
    let tokens: Vec<_> = page.tex.tokens.iter().filter(|t| !t.cite).collect();
    if words.len() < 4 {
        return None;
    }
    let run = tokens.windows(words.len()).find(|w| w.iter().zip(&words).all(|(t, w)| t.word == w.0) && w[0].file == w[w.len() - 1].file)?;
    let (first, last) = (run[0].atom, run[run.len() - 1].atom);
    Some(page.around(first, last, page.sentence_at(first)))
}

/// Une phrase retirée, avec le blanc qui la sépare de sa voisine.
fn removed(page: &Page, sentence: usize) -> Option<Verdict> {
    let Some(p) = page.passage(sentence) else {
        // Ses voisines se touchent dans le .tex : elle y est déjà retirée.
        let here = near(page, sentence, Fit::Near)?;
        return Some(if page.neighbours_meet(sentence) { Verdict::new("done", here) } else { Verdict::changed(Why::new("lost", ""), here) });
    };
    Some(match page.emptied(sentence, &p) {
        Ok(rest) => {
            let (file, start, end) = page.bytes(&p);
            let text = &page.tex.files[file].text;
            let (a, b) = if rest.is_empty() { with_gap(text, start, end) } else { (start, end) };
            Verdict::apply(rest, Place::new(page.tex, file, a, b, Fit::Exact))
        }
        Err(why) => Verdict::changed(why, place(page, &p, Fit::Changed)),
    })
}

/// Une phrase déplacée se montre à sa place d'aujourd'hui : un paragraphe
/// réorganisé ne se rejoue pas phrase par phrase sans risque, Claude la
/// déplace avec ses voisines.
fn moved(page: &Page, sentence: usize, twin: Option<usize>) -> Option<Verdict> {
    let doc = page.doc;
    let s = &doc.sentences[sentence];
    let units = if s.old.is_empty() { &s.new[..] } else { &doc.units[s.old.clone()] };
    let here = already(page, units).or_else(|| page.passage(sentence)).or_else(|| page.passage(twin?))?;
    let (gone, come) = if s.old.is_empty() { (twin, Some(sentence)) } else { (Some(sentence), twin) };
    // Les trois mots qui la précèdent, chez lui et dans le .tex.
    let before = |at: Option<usize>, new: bool| -> Vec<String> {
        let sentences = &doc.sentences[..at.unwrap_or(0)];
        let units = sentences.iter().rev().map(|s| match s.shape {
            Shape::Note => &[][..],
            Shape::Same => &doc.units[s.old.clone()],
            _ if new => &s.new[..],
            _ => &doc.units[s.old.clone()],
        });
        units.flat_map(|u| words_of(u).into_iter().rev().map(|w| w.0)).take(3).collect()
    };
    let tokens = &page.tex.tokens;
    let first = tokens.partition_point(|t| t.atom < here.start);
    let there: Vec<String> = tokens[..first].iter().rev().filter(|t| !t.cite).take(3).map(|t| t.word.clone()).collect();
    let (was, is) = (before(gone, false), before(come, true));
    let done = twin.is_some() && was != is && there == is;
    let here = place(page, &here, Fit::Exact);
    Some(if done { Verdict::new("done", here) } else { Verdict::changed(Why::new("moved", ""), here) })
}

/// Une ou plusieurs phrases ajoutées : déjà dans le .tex, ou à poser après
/// celle qui les précède (avant la suivante sinon).
fn added(page: &Page, sentence: usize) -> Option<Verdict> {
    let doc = page.doc;
    let new = &doc.sentences[sentence].new;
    if let Some(found) = already(page, new) {
        return Some(Verdict::new("done", place(page, &found, Fit::Exact)));
    }
    let para = doc.sentences[sentence].para;
    let known = |k: &usize| -> Option<Range<usize>> {
        let s = &doc.sentences[*k];
        match s.shape {
            Shape::Removed | Shape::Moved(_) | Shape::Note => None,
            // Un ajout que l'auteur a déjà recopié sert aussi de repère.
            Shape::Added => already(page, &s.new),
            _ => page.passage(*k),
        }
    };
    let here = |k: &usize| doc.sentences[*k].para == para;
    let previous = (0..sentence).rev().take_while(here).find_map(|k| known(&k));
    let next = (sentence + 1..doc.sentences.len()).take_while(here).find_map(|k| known(&k));
    // L'auteur a-t-il déjà écrit à peu près la même chose à cet endroit ?
    if let Some(close) = page.similar(previous.as_ref().map(|p| p.end), next.as_ref().map(|p| p.start), new) {
        return Some(Verdict::changed(Why::new("close", ""), place(page, &close, Fit::Changed)));
    }
    let spot = match (&previous, &next) {
        (Some(p), _) => after(page, p),
        (None, Some(p)) => before(page, p),
        // Un paragraphe tout neuf, derrière le précédent.
        _ => Spot { lead: "\n\n".into(), ..after(page, &(0..sentence).rev().find_map(|k| known(&k))?) },
    };
    let written: Result<Vec<String>, Why> = split(new).into_iter().map(|r| render(new, r, &page.known, false).map(|w| w.latex)).collect();
    Some(match written {
        Ok(list) => Verdict::apply(format!("{}{}{}", spot.lead, list.join(spot.unit), spot.tail), spot.place),
        Err(why) => Verdict::changed(why, Place { fit: Fit::Paragraph, ..spot.place }),
    })
}

/// Où poser un ajout, et ce qui l'encadre.
struct Spot {
    place: Place,
    lead: String,
    tail: String,
    /// Ce qui sépare deux phrases dans ce paragraphe.
    unit: &'static str,
}

/// Une phrase par ligne, ou un paragraphe d'un seul tenant : comme l'auteur
/// sépare déjà ses phrases, de ce côté du passage ou de l'autre.
fn unit(here: &str, there: &str) -> &'static str {
    let known = if is_paragraph(here) && !there.is_empty() && !is_paragraph(there) { there } else { here };
    if known.contains('\n') { "\n" } else { " " }
}

fn is_paragraph(blank: &str) -> bool {
    blank.matches('\n').count() > 1
}

/// Les blancs du .tex de part et d'autre de ces octets.
fn gaps(text: &str, start: usize, end: usize) -> (&str, &str) {
    let after = &text[end..];
    (&text[text[..start].trim_end().len()..start], &after[..after.len() - after.trim_start().len()])
}

/// Derrière un passage.
fn after(page: &Page, p: &Range<usize>) -> Spot {
    let (file, start, end) = page.bytes(p);
    let text = &page.tex.files[file].text;
    let Some(k) = page.gap_after(p.end) else {
        // Pas de blanc derrière (la fin d'une légende) : à la suite du
        // dernier signe.
        let last = p.end - 1..p.end;
        let source = page.tex.source(&page.tex.atoms[last.start]);
        return Spot { place: place(page, &last, Fit::Exact), lead: format!("{source} "), tail: String::new(), unit: " " };
    };
    let a = &page.tex.atoms[k];
    let unit = unit(&text[a.start..a.end], gaps(text, start, end).0);
    Spot { place: Place::new(page.tex, file, a.start, a.end, Fit::Exact), lead: unit.into(), tail: text[a.start..a.end].into(), unit }
}

/// Devant un passage.
fn before(page: &Page, p: &Range<usize>) -> Spot {
    let (file, start, end) = page.bytes(p);
    let (here, there) = gaps(&page.tex.files[file].text, start, end);
    if here.is_empty() {
        let first = p.start..p.start + 1;
        let source = page.tex.source(&page.tex.atoms[p.start]);
        return Spot { place: place(page, &first, Fit::Exact), lead: String::new(), tail: format!(" {source}"), unit: " " };
    }
    let unit = unit(here, there);
    Spot { place: Place::new(page.tex, file, start - here.len(), start, Fit::Exact), lead: here.into(), tail: unit.into(), unit }
}

/// Les phrases d'un ajout, blancs qui les séparent ôtés.
fn split(units: &[Unit]) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let mut start = 0;
    for k in 1..units.len().saturating_sub(1) {
        let next = units[k + 1].text.as_str();
        if !units[k].blank() || next.starts_with(char::is_lowercase) && !units.get(k + 2).is_some_and(|n| is_panel(next, &n.text)) {
            continue;
        }
        let mut back = (start..k).rev().filter(|&j| !(units[j].text.chars().all(is_closer) || units[j].exact.starts_with('^')));
        let end = back.next().map_or("", |j| units[j].text.as_str());
        let word = back.next().map_or("", |j| units[j].text.as_str());
        if matches!(end, "?" | "!") || end == "." && !is_abbreviation(word) {
            out.push(start..k);
            start = k + 1;
        }
    }
    out.push(start..units.len());
    out
}

/// Un passage retiré avec le blanc qui le sépare du précédent (du suivant en
/// début de paragraphe), sans fondre deux paragraphes.
fn with_gap(text: &str, start: usize, end: usize) -> (usize, usize) {
    let (before, after) = gaps(text, start, end);
    if before.len() < start && !before.is_empty() && (!is_paragraph(before) || is_paragraph(after)) {
        (start - before.len(), end)
    } else if !is_paragraph(after) {
        (start, end + after.len())
    } else {
        (start, end)
    }
}

#[cfg(test)]
mod tests {
    use super::super::tex::read_tex;
    use super::super::word::tests::model;
    use super::super::word::{read, units_in};
    use super::*;
    use std::path::Path;

    /// Ses retouches dans ce .tex : état, raison, et la ligne où elles vont
    /// ou le .tex une fois acceptées.
    fn proposed(paras: &[&str], source: &str) -> Vec<(&'static str, String, String)> {
        let text = source.to_string();
        let tex = read_tex(Path::new("/m.tex"), &move |_| Some(text.clone()));
        let model = model(paras);
        let doc = read(&model, false);
        let after = |e: &Edit| match &e.latex {
            Some(latex) => format!("{}{latex}{}", &source[..e.place.start], &source[e.place.end..]),
            None => e.place.text.clone(),
        };
        edits(&model, &Page::new(&doc, &tex), "Camille").iter().map(|e| (e.status, e.why.as_ref().map_or(String::new(), |w| format!("{} {}", w.kind, w.what).trim().into()), after(e))).collect()
    }

    fn one(status: &'static str, why: &str, text: &str) -> Vec<(&'static str, String, String)> {
        vec![(status, why.into(), text.into())]
    }

    #[test]
    fn a_sentence_the_author_already_wrote_his_way_waits() {
        let word = "Snow falls in June. [+The ice melts faster under thick smoke. +]Rain comes later.";
        assert_eq!(proposed(&[word], "Snow falls in June. Rain comes later."), one("apply", "", "Snow falls in June. The ice melts faster under thick smoke. Rain comes later."));
        assert_eq!(proposed(&[word], "Snow falls in June. The ice melts much faster under the smoke. Rain comes later."), one("changed", "close", "The ice melts much faster under the smoke."));
        assert_eq!(proposed(&[word], "Snow falls in June. The ice melts faster under thick smoke. Rain comes later."), one("done", "", "The ice melts faster under thick smoke."));
    }

    #[test]
    fn a_sentence_that_is_gone_or_moved_says_so() {
        assert_eq!(
            proposed(&["Snow falls in June. Old [-words-][+terms+] stand here. Rain comes later."], "Snow falls in June. Rain comes later."),
            one("changed", "lost", "Snow falls in June. Rain comes later.")
        );
        let moved = "[-The ice melts faster under thick smoke. -]Snow falls in June. Rain comes later.[+ The ice melts faster under thick smoke.+]";
        assert_eq!(proposed(&[moved], "The ice melts faster under thick smoke. Snow falls in June. Rain comes later."), one("changed", "moved", "The ice melts faster under thick smoke."));
        assert_eq!(proposed(&[moved], "Snow falls in June. Rain comes later. The ice melts faster under thick smoke.")[0].0, "done");
    }

    #[test]
    fn a_removed_sentence_keeps_what_word_does_not_show() {
        let word = "Snow falls in June. [-The ice melts under smoke. -]Rain comes later.";
        assert_eq!(proposed(&[word], "Snow falls in June. The ice melts under smoke. Rain comes later."), one("apply", "", "Snow falls in June. Rain comes later."));
        assert_eq!(
            proposed(&[word], "Snow falls in June. The ice\\label{ice} melts under smoke. Rain comes later."),
            one("apply", "", "Snow falls in June. \\label{ice} Rain comes later.")
        );
        let note = "The ice melts\\footnote{Except in the north.} under smoke.";
        assert_eq!(proposed(&[word], &format!("Snow falls in June. {note} Rain comes later.")), one("changed", "latex", note));
        assert_eq!(proposed(&[word], "Snow falls in June. The thin ice melts under smoke. Rain comes later."), one("changed", "mine", "The thin ice melts under smoke."));
        assert_eq!(proposed(&[word], "Snow falls in June. Rain comes later.").iter().map(|e| e.0).collect::<Vec<_>>(), ["done"]);
    }

    #[test]
    fn the_reference_list_is_corrected_in_the_bibliography() {
        let word = ["Snow falls in June.", "References", "Ren, S. (202[-1-][+2+]). Glacier albedo from space."];
        assert_eq!(proposed(&word, "Snow falls in June.\n\n% \\bibliography{old}\n\\bibliography{refs}\n"), one("changed", "bib", "\\bibliography{refs}"));
    }

    #[test]
    fn a_caption_changes_without_its_label() {
        let tex = "Snow falls.\n\\begin{figure}\n\\caption{\\textbf{Albedo by zone.} Bars show the spread.}\n\\label{fig:map}\n\\end{figure}";
        assert_eq!(
            proposed(&["Snow falls.", "Fig. 1 | Albedo by [-zone-][+region+]. Bars show the spread."], tex),
            one("apply", "", &tex.replace("by zone", "by region"))
        );
    }

    #[test]
    fn added_sentences_are_split_where_word_splits_them() {
        let cut = |text: &str| -> Vec<String> {
            let units = units_in(text);
            split(&units).into_iter().map(|r| text_of(&units[r])).collect()
        };
        assert_eq!(cut("It converges (Ren et al. 2021). A second one follows."), ["It converges (Ren et al. 2021).", "A second one follows."]);
        assert_eq!(cut("See Fig. 3 here. e.g. this"), ["See Fig. 3 here. e.g. this"]);
        assert_eq!(cut("One"), ["One"]);
    }

    #[test]
    fn a_removed_sentence_takes_one_blank_with_it() {
        let gone = |text: &str, sentence: &str| {
            let at = text.find(sentence).unwrap();
            let (a, b) = with_gap(text, at, at + sentence.len());
            format!("{}{}", &text[..a], &text[b..])
        };
        assert_eq!(gone("A b. C d. E f.", "C d."), "A b. E f.");
        assert_eq!(gone("X.\n\nC d. E f.", "C d."), "X.\n\nE f.");
        assert_eq!(gone("X.\n\nC d.\n\nE f.", "C d."), "X.\n\nE f.");
    }
}
