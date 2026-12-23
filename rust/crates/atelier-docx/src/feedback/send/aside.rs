//! Ce que le .tex dit à part de son texte : la date, les auteurs, les notes
//! de bas de page. La date du jour se remet dans Word ; le reste ne se récrit
//! pas encore, et ce qui diffère se signale.

use super::pairs::Role;
use super::plan::{Left, at_byte, excerpt};
use crate::feedback::latex::command_name;
use crate::feedback::merge::Page;
use crate::feedback::tex::{Kind, TexText, group_end};
use crate::feedback::word::{exact, loose, units_in};
use crate::model::{DocModel, Note, Para};
use std::collections::HashSet;
use std::ops::Range;

/// Ce qu'une commande tient entre ses accolades : (fichier, où, quoi).
type Held<'t> = (usize, usize, &'t str);

/// Ce que tiennent ces commandes, hors des commentaires.
fn held<'t>(tex: &'t TexText, names: &[&str]) -> Vec<Held<'t>> {
    let mut out = Vec::new();
    for (f, file) in tex.files.iter().enumerate() {
        let text = &file.text[..file.text.find("\\end{document}").unwrap_or(file.text.len())];
        let b = text.as_bytes();
        let mut k = 0;
        while k < b.len() {
            match b[k] {
                b'%' => k += text[k..].find('\n').unwrap_or(b.len()),
                b'\\' => {
                    let name = command_name(&text[k..]);
                    let mut at = k + 1 + name.len();
                    if names.contains(&name) {
                        at += usize::from(b.get(at) == Some(&b'*'));
                        if b.get(at) == Some(&b'[') {
                            at = group_end(b, at, b'[', b']');
                        }
                        let end = group_end(b, at, b'{', b'}');
                        // Un paramètre : la définition d'une macro.
                        if b.get(at) == Some(&b'{') && end > at + 1 && !text[at..end].contains('#') {
                            out.push((f, k, &text[at + 1..end - 1]));
                            at = end;
                        }
                    }
                    k = at + usize::from(name.is_empty());
                }
                _ => k += 1,
            }
        }
    }
    out
}

/// Les mots d'un passage de LaTeX, collés, sans leur casse ; un morceau de
/// plus à chaque signe que Word écrit à sa façon : une citation, une équation.
fn letters(tex: &TexText, latex: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    for a in tex.reread(latex) {
        match a.kind {
            Kind::Cite | Kind::Ref | Kind::Math => out.push(String::new()),
            Kind::Word => {
                if let Some(piece) = out.last_mut() {
                    piece.push_str(&loose(a.kind, &exact(a.kind, &a.shown)));
                }
            }
            _ => {}
        }
    }
    out
}

/// Le texte d'un passage de LaTeX.
fn read(tex: &TexText, latex: &str) -> String {
    excerpt(&tex.reread(latex).iter().map(|a| a.shown.as_str()).collect::<String>())
}

/// Les notes que l'un des deux n'a pas, ou pas ainsi, et celles qui se
/// répondent.
#[derive(Default)]
struct Notes<'t, 'm> {
    ours: Vec<Held<'t>>,
    theirs: Vec<&'m Note>,
    both: Vec<(Held<'t>, &'m Note)>,
}

fn compared<'t, 'm>(model: &'m DocModel, tex: &'t TexText) -> Notes<'t, 'm> {
    let words = |p: &Para| -> String { units_in(&p.text).iter().filter(|u| u.kind == Kind::Word).map(|u| u.loose()).collect() };
    let mut theirs: Vec<(String, &Note)> = model.notes.iter().filter(|n| n.number.is_some()).map(|n| (n.paragraphs.iter().map(words).collect(), n)).collect();
    let mut out = Notes::default();
    for (file, at, latex) in held(tex, &["footnote", "footnotetext", "endnote", "thanks"]) {
        let pieces = letters(tex, latex);
        let same = |said: &str| match pieces.as_slice() {
            [one] => said == one,
            all => {
                let mut from = 0;
                all.iter().all(|piece| said[from..].find(piece.as_str()).map(|k| from += k + piece.len()).is_some())
            }
        };
        // Celle d'un auteur : Word la présente à sa façon.
        let author = tex.files[file].text[at..].starts_with("\\thanks");
        match theirs.iter().position(|(said, _)| same(said)).map(|k| theirs.remove(k).1) {
            Some(note) if !author => out.both.push(((file, at, latex), note)),
            None if !author => out.ours.push((file, at, latex)),
            _ => {}
        }
    }
    out.theirs = theirs.into_iter().map(|t| t.1).collect();
    out
}

/// Les notes de Word que le .tex ne dit plus : elles partent avec leur
/// passage. Corrigées dans le .tex, elles restent.
pub(super) fn dropped<'m>(model: &'m DocModel, tex: &TexText) -> Vec<&'m str> {
    let Notes { ours, theirs, .. } = compared(model, tex);
    theirs.iter().filter(|_| ours.is_empty()).map(|n| n.id.as_str()).collect()
}

/// Ce qu'il reste à faire aux notes de Word.
pub(super) fn notes(model: &DocModel, page: &Page) -> Vec<Left> {
    let tex = page.tex;
    let Notes { ours, theirs, both } = compared(model, tex);
    let text = |n: &Note| excerpt(&n.paragraphs.iter().map(|p| p.text.as_str()).collect::<Vec<_>>().join(" "));
    // Une note corrigée ne se compte qu'une fois.
    let extra = theirs.iter().skip(ours.len()).map(|n| Left { why: "extra", file: None, line: None, text: text(n) });
    let astray = both.into_iter().filter(|(held, note)| is_astray(model, page, held, note)).map(|x| x.0);
    ours.iter().copied().chain(astray).map(|(file, at, latex)| at_byte(tex, "note", file, at, read(tex, latex))).chain(extra).collect()
}

/// L'appel de cette note suit-il, dans Word, un autre mot que dans le .tex ?
fn is_astray(model: &DocModel, page: &Page, &(file, at, _): &Held, note: &Note) -> bool {
    let label = if note.kind == "endnote" { "note de fin" } else { "note" };
    let call = model.paragraphs.iter().enumerate().find_map(|(p, para)| {
        let mut end = 0;
        para.segments.iter().find(|s| {
            end += s.text.chars().count();
            s.kind == "object" && s.label.as_deref() == Some(label) && s.number == note.number
        })?;
        Some((p, end))
    });
    let Some((p, end)) = call else { return false };
    let doc = page.doc;
    let said = (doc.para_start[p]..doc.para_start[p + 1]).rev().find(|&u| doc.units[u].is_word() && doc.spans[u].end <= end);
    let written = |k: &usize| page.tex.atoms[*k].file == file && page.tex.atoms[*k].end <= at && page.is_sign(*k) && page.tex.atoms[*k].kind != Kind::Mark;
    said.and_then(|u| page.atom[u]) != (0..page.tex.atoms.len()).rev().find(written)
}

const NAMES: [&str; 5] = ["author", "affil", "affiliation", "address", "institute"];

/// Les mots d'un passage de LaTeX qui peuvent nommer quelqu'un ou un lieu.
fn named(tex: &TexText, latex: &str) -> Vec<String> {
    let words = tex.reread(latex).into_iter().filter(|a| a.kind == Kind::Word);
    words.map(|a| loose(a.kind, &exact(a.kind, &a.shown))).filter(|w| is_name(w)).collect()
}

fn is_name(word: &str) -> bool {
    word.chars().count() > 2 && word.chars().all(char::is_alphabetic)
}

/// Les mêmes, dans un paragraphe de Word.
fn names_in(text: &str) -> Vec<String> {
    units_in(text).iter().filter(|u| u.kind == Kind::Word).map(|u| u.loose()).filter(|w| is_name(w)).collect()
}

/// Reconnaît, sous un titre de Word, les auteurs et la date que LaTeX compose
/// lui-même.
pub(super) fn front(tex: &TexText) -> impl Fn(&str) -> bool + use<> {
    let all = [NAMES.as_slice(), &["thanks", "email"]].concat();
    let known: HashSet<String> = held(tex, &all).iter().flat_map(|h| named(tex, h.2)).collect();
    move |text| {
        let words = names_in(text);
        let ours = words.iter().filter(|w| known.contains(*w)).count();
        ours > 0 && ours * 2 >= words.len() || words.len() < 6 && told(text).is_some()
    }
}

/// Un nom ou une adresse que Word n'a pas sous son titre, s'il y nomme les
/// auteurs.
pub(super) fn names(model: &DocModel, roles: &[Role], tex: &TexText) -> Option<Left> {
    let front = model.paragraphs.iter().zip(roles).filter(|(_, r)| **r == Role::Front);
    let theirs: HashSet<String> = front.flat_map(|(p, _)| names_in(&p.text)).collect();
    let ours = held(tex, &NAMES);
    let has = |latex: &str| named(tex, latex).iter().any(|w| theirs.contains(w));
    let (file, at, latex) = ours.iter().find(|h| named(tex, h.2).iter().any(|w| !theirs.contains(w)))?;
    ours.iter().any(|h| has(h.2)).then(|| at_byte(tex, "front", *file, *at, read(tex, latex)))
}

const MONTHS: [[&str; 12]; 2] = [
    ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"],
    ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"],
];

/// La langue d'un mois et son rang.
fn month(word: &str) -> Option<(usize, usize)> {
    let word = word.to_lowercase();
    MONTHS.iter().enumerate().find_map(|(tongue, names)| Some((tongue, names.iter().position(|n| *n == word)?)))
}

/// La date qu'écrit ce texte : ses trois mots, et le rang parmi eux de
/// l'année, du mois et du jour.
fn date(chars: &[char]) -> Option<([Range<usize>; 3], [usize; 3])> {
    let mut words: Vec<Range<usize>> = Vec::new();
    for (k, _) in chars.iter().enumerate().filter(|(_, c)| c.is_alphanumeric()) {
        match words.last_mut() {
            Some(w) if w.end == k => w.end = k + 1,
            _ => words.push(k..k + 1),
        }
    }
    let said = |w: &Range<usize>| -> String { chars[w.clone()].iter().collect() };
    let number = |w: &Range<usize>, len: usize| w.len() == len && said(w).parse::<u32>().is_ok();
    let day = |w: &Range<usize>| said(w) == "1er" || number(w, 1) || number(w, 2);
    words.windows(3).find_map(|w| {
        let [a, b, c] = w else { return None };
        let order = if day(a) && month(&said(b)).is_some() && number(c, 4) {
            [2, 1, 0]
        } else if month(&said(a)).is_some() && day(b) && number(c, 4) {
            [2, 0, 1]
        } else if number(a, 4) && number(b, 2) && number(c, 2) {
            [0, 1, 2]
        } else {
            return None;
        };
        Some(([a.clone(), b.clone(), c.clone()], order))
    })
}

/// La date qu'écrit ce texte, « 2026-12-23 ».
fn told(text: &str) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let (words, [y, m, d]) = date(&chars)?;
    let said = |k: usize| -> String { chars[words[k].clone()].iter().collect() };
    let rank = month(&said(m)).map_or_else(|| said(m).parse().ok(), |(_, rank)| Some(rank + 1))?;
    let day: usize = said(d).trim_end_matches("er").parse().ok()?;
    Some(format!("{}-{rank:02}-{day:02}", said(y)))
}

/// La date du .tex, à la place de celle que Word écrit sous le titre :
/// (paragraphe, caractères, la date neuve).
pub(super) fn dates(model: &DocModel, roles: &[Role], tex: &TexText, today: &str) -> Vec<(usize, Range<usize>, String)> {
    let day = match held(tex, &["date"]).last() {
        Some((_, _, latex)) if !latex.contains("\\today") => told(&read(tex, latex)),
        None if !tex.files.first().is_some_and(|f| f.text.contains("\\maketitle")) => None,
        _ => today.get(..10).map(str::to_string),
    };
    let front = model.paragraphs.iter().enumerate().filter(|(p, _)| roles[*p] == Role::Front);
    front.filter_map(|(p, para)| redated(&para.text, day.as_deref()?).map(|(at, new)| (p, at, new))).collect()
}

/// La date qu'écrit ce texte, remplacée par `day` (« 2026-12-23 ») sans
/// changer sa forme.
fn redated(text: &str, day: &str) -> Option<(Range<usize>, String)> {
    let chars: Vec<char> = text.chars().collect();
    let (words, order) = date(&chars)?;
    let said = |w: &Range<usize>| -> String { chars[w.clone()].iter().collect() };
    let new: Vec<&str> = day.split('-').collect();
    let named = month(&said(&words[order[1]]));
    let mut out = String::new();
    let mut from = words[0].start;
    for (k, w) in words.iter().enumerate() {
        out.extend(&chars[from..w.start]);
        from = w.end;
        let part = *new.get(order.iter().position(|&o| o == k)?)?;
        match named {
            Some((tongue, _)) if k == order[1] => {
                let mut name = MONTHS[tongue].get(part.parse::<usize>().ok()?.checked_sub(1)?)?.chars();
                let first = name.next()?;
                out.extend(if chars[w.start].is_uppercase() { first.to_uppercase().collect::<Vec<_>>() } else { vec![first] });
                out.extend(name);
            }
            Some((tongue, _)) if k == order[2] => out.push_str(if tongue == 1 && part == "01" { "1er" } else { part.trim_start_matches('0') }),
            _ => out.push_str(part),
        }
    }
    let at = words[0].start..from;
    (out != said(&at)).then_some((at, out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_date_keeps_the_way_it_is_written() {
        let new = |text: &str| {
            redated(text, "2026-12-03").map(|(at, new)| {
                let all: Vec<char> = text.chars().collect();
                format!("{}{new}{}", all[..at.start].iter().collect::<String>(), all[at.end..].iter().collect::<String>())
            })
        };
        assert_eq!(new("Draft, 17 November 2025").as_deref(), Some("Draft, 3 December 2026"));
        assert_eq!(new("November 17, 2025 (draft)").as_deref(), Some("December 3, 2026 (draft)"));
        assert_eq!(new("Brouillon du 17 août 2026").as_deref(), Some("Brouillon du 3 décembre 2026"));
        assert_eq!(new("Version 2026-11-17").as_deref(), Some("Version 2026-12-03"));
        assert_eq!(redated("Le 17 août 2026", "2027-01-01").map(|r| r.1).as_deref(), Some("1er janvier 2027"));
        assert_eq!(new("Draft, 3 December 2026"), None);
        assert_eq!(new("Alex Martin, Camille Roy"), None);
        assert_eq!(new("12 zones in 2025"), None);
        assert_eq!(["December 3, 2026", "1er août 2026", "2026-08-01"].map(|t| told(t).unwrap()), ["2026-12-03", "2026-08-01", "2026-08-01"]);
    }
}
