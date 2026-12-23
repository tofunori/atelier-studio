//! Un sommaire tapé : des lignes qui redisent, dans l'ordre, les titres qui
//! viennent plus loin. Le .tex n'en dit rien (`\tableofcontents`) ; elles
//! suivent leurs titres.

use super::blocks::{Block, What};
use super::numbers::numeral;
use super::pairs::{Role, is_built};
use crate::feedback::merge::Page;
use crate::model::DocModel;
use std::ops::Range;

/// Une ligne d'un sommaire, et le titre qu'elle annonce.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Line {
    pub para: usize,
    pub title: usize,
}

/// Lignes de suite qui n'annoncent plus leur titre dans les mêmes mots.
const STALE: usize = 2;

/// Le sommaire de ce Word, ligne par ligne ; vide s'il n'en a pas de tapé.
pub(super) fn contents(model: &DocModel, page: &Page, blocks: &[Block], roles: &[Role]) -> Vec<Line> {
    let said: Vec<Vec<char>> = model.paragraphs.iter().map(|p| title(&p.text)).collect();
    // Un sommaire annonce aussi les titres que LaTeX compose lui-même.
    let heads = |p: usize| roles[p] == Role::Heading || roles[p] == Role::Made && model.paragraphs[p].heading.is_some_and(|h| h > 0);
    let titles: Vec<usize> = (0..roles.len()).filter(|&p| heads(p) && !said[p].is_empty()).collect();
    let mut told = vec![false; page.tex.atoms.len()];
    blocks.iter().filter(|b| !matches!(b.what, What::Heading(_))).for_each(|b| told[b.atoms.clone()].fill(true));
    // Le .tex écrit-il ce paragraphe ailleurs que dans un titre ?
    let text = |p: usize| {
        let doc = page.doc;
        let words: Vec<usize> = (doc.para_start[p]..doc.para_start[p + 1]).filter(|&u| doc.units[u].is_word()).collect();
        2 * words.iter().filter(|&&u| page.atom[u].is_some_and(|k| told[k])).count() >= words.len().max(1)
    };
    // Un titre retouché dans Word sans son sommaire : le même numéro, ou les
    // mêmes mots en bonne partie.
    let akin = |p: usize, t: usize| {
        let number = |p: usize| numeral(&model.paragraphs[p].text).map(|n| n.number);
        let words = |p: usize| said[p].iter().collect::<String>().to_lowercase().split_whitespace().map(String::from).collect::<Vec<_>>();
        let (mine, theirs) = (words(p), words(t));
        number(p).is_some_and(|n| number(t) == Some(n)) || 2 * mine.iter().filter(|w| theirs.contains(w)).count() > mine.len().max(theirs.len())
    };
    let settle = |out: &mut Vec<Line>, stale: &mut Vec<usize>, titles: &[usize]| {
        let mut left = titles.iter();
        for para in stale.drain(..) {
            out.extend(left.find(|&&t| akin(para, t)).map(|&title| Line { para, title }));
        }
    };
    // Celle qui dit « References » passe pour un titre que LaTeX compose.
    let line = |p: usize| (roles[p] == Role::Text || roles[p] == Role::Made && model.paragraphs[p].heading.is_none() && !is_built(&model.paragraphs[p])) && !text(p);
    let (mut out, mut stale): (Vec<Line>, Vec<usize>) = Default::default();
    let mut from = 0;
    for p in (0..roles.len()).filter(|&p| !said[p].is_empty()) {
        let line = line(p);
        let hit = (from..titles.len()).find(|&t| titles[t] > p && said[titles[t]] == said[p]).filter(|_| line);
        if let Some(t) = hit {
            settle(&mut out, &mut stale, &titles[from..t]);
            out.push(Line { para: p, title: titles[t] });
            from = t + 1;
        } else if line && stale.len() < STALE {
            stale.push(p);
        } else if out.len() > 1 {
            break;
        } else {
            (out, stale, from) = (Vec::new(), if line { vec![p] } else { Vec::new() }, 0);
        }
    }
    if out.len() < 2 {
        return Vec::new();
    }
    let last = out[out.len() - 1].para;
    settle(&mut out, &mut stale, titles.get(from..).unwrap_or_default());
    out.retain(|l| l.para <= last + STALE);
    out
}

/// Le titre que dit une ligne, sans son numéro ni sa page.
fn title(text: &str) -> Vec<char> {
    bare(text.chars().skip(numeral(text).map_or(0, |n| n.body)).collect())
}

/// Un titre sans la page qui le suit dans un sommaire, chaque blanc rendu par
/// une espace : aucun caractère ne change de place.
pub(super) fn bare(mut chars: Vec<char>) -> Vec<char> {
    let digits = chars.iter().rev().take_while(|c| c.is_ascii_digit()).count();
    let lead: Vec<char> = chars.iter().rev().skip(digits).take_while(|c| c.is_whitespace() || matches!(c, '.' | '…')).copied().collect();
    // « Fires of 2023 » finit par une année, « Melt ..... 12 » par sa page.
    if digits > 0 && (lead.iter().any(|c| matches!(c, '\t' | '…')) || lead.iter().filter(|c| **c == '.').count() > 1) {
        chars.truncate(chars.len() - digits - lead.len());
    }
    chars.truncate(chars.iter().rposition(|c| !c.is_whitespace()).map_or(0, |k| k + 1));
    chars.iter_mut().filter(|c| c.is_whitespace()).for_each(|c| *c = ' ');
    chars
}

/// Les mots de `have` à remplacer pour qu'il dise `want`, et par quoi.
pub(super) fn reworded(have: &[char], want: &[char]) -> Option<(Range<usize>, String)> {
    if have == want {
        return None;
    }
    let mut start = have.iter().zip(want).take_while(|(a, b)| a == b).count();
    let most = have.len().min(want.len()) - start;
    let mut end = have.iter().rev().zip(want.iter().rev()).take(most).take_while(|(a, b)| a == b).count();
    // Des mots entiers, et toujours un au moins : la ligne est un lien, où l'on
    // n'écrit qu'à la place de quelque chose.
    let splits = |text: &[char], at: usize| at > 0 && at < text.len() && text[at - 1].is_alphanumeric() && text[at].is_alphanumeric();
    while start > 0 && (splits(have, start) || splits(want, start) || start + end == have.len()) {
        start -= 1;
    }
    while end > 0 && (splits(have, have.len() - end) || splits(want, want.len() - end) || start + end == have.len()) {
        end -= 1;
    }
    Some((start..have.len() - end, want[start..want.len() - end].iter().collect()))
}

#[cfg(test)]
mod tests {
    use super::{reworded, title};

    #[test]
    fn a_line_of_the_contents_says_its_title() {
        let read = |text: &str| title(text).into_iter().collect::<String>();
        assert_eq!(read("3. Snow on 1 June"), "Snow on 1 June");
        assert_eq!(read("3.2\tMelt\t14"), "Melt");
        assert_eq!(read("Melt rates ........ 7"), "Melt rates");
        assert_eq!(read("Fires of 2023"), "Fires of 2023");
        assert_eq!(read("Model v2.1"), "Model v2.1");
    }

    #[test]
    fn whole_words_are_replaced_and_never_none() {
        let read = |have: &str, want: &str| {
            let chars = |t: &str| t.chars().collect::<Vec<_>>();
            reworded(&chars(have), &chars(want)).map(|(at, with)| (chars(have)[at].iter().collect::<String>(), with))
        };
        let some = |a: &str, b: &str| Some((a.to_string(), b.to_string()));
        assert_eq!(read("Snow on 1 June", "Snow on 1 June"), None);
        assert_eq!(read("Snow on 1 June", "Snow on 1 July"), some("June", "July"));
        assert_eq!(read("Snow", "Snow and ice"), some("Snow", "Snow and ice"));
        assert_eq!(read("Snow (old) ice", "Snow ice"), some("(old) ", ""));
        assert_eq!(read("Ice", "Old ice"), some("Ice", "Old ice"));
        assert_eq!(read("ice", "Old ice"), some("ice", "Old ice"));
    }
}
