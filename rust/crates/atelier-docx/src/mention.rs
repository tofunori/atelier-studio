//! Ce que le texte dit des figures, des tableaux et des équations : « (Fig. 3a) »,
//! « Tables 1 et 2 », « Eqs. (4)–(6) ». Chaque numéro y trouve la légende qui le
//! porte.
//!
//! Dans le doute, rien n'est cité : mieux vaut un numéro qui ne suit pas qu'un
//! « 3 glaciers » qui devient « 4 glaciers ». La figure d'un autre article
//! (« Fig. 3 of Smith et al. (2020) ») n'est pas une des nôtres.

use crate::caption::{EXTRA, blank, series, word_at};
use std::collections::HashMap;
use std::ops::Range;

/// Une légende, telle que le texte peut la citer.
#[derive(Clone)]
pub(crate) struct Cited {
    /// Sa suite : [`family`].
    pub family: String,
    /// Son numéro dans cette suite, et la lettre qui le suit : « 4b ».
    pub value: u32,
    pub letter: String,
    /// Le chapitre où elle est : les numéros peuvent y repartir de 1.
    pub chapter: usize,
}

/// Un numéro du texte.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Mention {
    /// Tout le numéro, « S3 » ou « 2.3 », puis ses derniers chiffres : des
    /// caractères du texte.
    pub number: Range<usize>,
    pub digits: Range<usize>,
    /// La fin de ses panneaux.
    end: usize,
    /// Le rang de la légende citée.
    pub to: usize,
}

/// Les légendes d'un document.
pub(crate) struct Book {
    all: Vec<Cited>,
    by: HashMap<(String, u32), Vec<usize>>,
    /// D'autres mots que « Figure », « Tableau » et « Équation » : « carte ».
    words: Vec<Vec<char>>,
}

/// Ce qui distingue une suite de numéros, de quelque façon qu'on l'écrive :
/// « Fig. S3 » et « Supplementary Figure S3 » sont de la même.
pub(crate) fn family(label: &str, prefix: &str) -> String {
    let id = series(label, prefix).to_lowercase();
    let same = |w| match w {
        "tableau" => "table",
        "équation" => "equation",
        w if w == "supp" || w.starts_with("suppl") => "s",
        w => w,
    };
    let mut words: Vec<&str> = id.split('_').map(same).collect();
    words.sort_unstable();
    words.dedup();
    words.join("_")
}

impl Book {
    pub(crate) fn new(all: Vec<Cited>, words: impl Iterator<Item = String>) -> Book {
        let mut by: HashMap<(String, u32), Vec<usize>> = HashMap::new();
        for (k, c) in all.iter().enumerate() {
            by.entry((c.family.clone(), c.value)).or_default().push(k);
        }
        Book { all, by, words: words.map(|w| lower(w.trim()).collect()).filter(|w: &Vec<char>| !w.is_empty()).collect() }
    }

    /// Les légendes que cite `c` à partir du caractère `from`, lu dans le
    /// chapitre `chapter`.
    pub(crate) fn read(&self, c: &[char], from: usize, chapter: Option<usize>) -> Vec<Mention> {
        let mut out = Vec::new();
        let mut i = from;
        while i < c.len() {
            let Some((many, end)) = self.word(c, i).filter(|_| i == 0 || !c[i - 1].is_alphanumeric()) else {
                i += 1;
                continue;
            };
            let (start, end) = (lead(c, i, from), trail(c, end));
            let label: String = c[start..end].iter().collect();
            let list = self.list(c, blank(c, end), &label, many, chapter);
            i = list.last().map_or(end, |m| m.end);
            if !borrowed(c, start) && !lent(c, i) {
                out.extend(list);
            }
        }
        out
    }

    /// Le mot qui annonce un numéro en `i` : s'il est au pluriel, et sa fin.
    fn word(&self, c: &[char], i: usize) -> Option<(bool, usize)> {
        if let Some((_, many, end)) = word_at(c, i) {
            return Some((many, end));
        }
        let read = |w: &&Vec<char>| c.get(i..i + w.len()).is_some_and(|x| lower_of(x) == ***w) && !c.get(i + w.len()).is_some_and(|x| x.is_alphabetic());
        self.words.iter().find(read).map(|w| (false, i + w.len()))
    }

    /// La liste de numéros qui commence en `i` : « 3 », « 3a–c », « 2, 3 et 5 »,
    /// « 2–4 ». Un numéro de plus n'en est un que si la suite ne laisse pas de
    /// doute : « Fig. 2 et 3 glaciers » n'en cite qu'une.
    fn list(&self, c: &[char], i: usize, label: &str, many: bool, chapter: Option<usize>) -> Vec<Mention> {
        let mut out: Vec<Mention> = self.one(c, i, label, chapter).into_iter().collect();
        let mut sure = 1;
        let mut last = None;
        while let Some(m) = out.last_mut() {
            m.end = panels(c, m.end);
            let at = m.end;
            // « Figs. 1 et 2, 5 glaciers » : la liste finit à son « et ».
            let Some((next, join)) = link(c, at).filter(|(_, j)| (last, *j) != (Some(Join::And), Join::Comma)) else { break };
            let Some(m) = self.one(c, next, label, chapter) else { break };
            out.push(m);
            if if many { join != Join::Comma } else { out.len() == 2 && join == Join::Dash && next == at + 1 } {
                sure = out.len();
            }
            last = Some(join);
        }
        if out.last().is_some_and(|m| !closed(c, m.end)) {
            out.truncate(sure);
        }
        out
    }

    /// Le numéro écrit en `i` après le mot `label`, si une légende le porte.
    fn one(&self, c: &[char], i: usize, label: &str, chapter: Option<usize>) -> Option<Mention> {
        // « Eq. (3) »
        let shut = c.get(i).and_then(|x| match x {
            '(' => Some(')'),
            '[' => Some(']'),
            _ => None,
        });
        let i = if shut.is_some() { blank(c, i + 1) } else { i };
        let joins = |at: usize| usize::from(matches!(c.get(at), Some('.' | '-' | '\u{2011}')));
        let letters = c.get(i..)?.iter().take_while(|x| x.is_uppercase()).count();
        let mut at = i + letters + if letters > 0 { joins(i + letters) } else { 0 };
        let mut runs: Vec<Range<usize>> = Vec::new();
        while let n @ 1.. = c[at.min(c.len())..].iter().take_while(|x| x.is_ascii_digit()).count() {
            runs.push(at..at + n);
            at += n + joins(at + n);
        }
        // Du plus long au plus court : « 2-3 » est un numéro par chapitre, ou deux
        // numéros ; mais « 2.3 » n'est pas « 2 ».
        for (k, digits) in runs.iter().enumerate().rev() {
            if letters > 3 || k + 1 < runs.len() && c[digits.end] == '.' {
                return None;
            }
            let prefix: String = c[i..digits.start].iter().collect();
            let value = c[digits.clone()].iter().collect::<String>().parse().ok();
            let found = value.zip(glued(c, digits.end)).and_then(|(value, (letter, end))| Some((self.find(label, &prefix, value, &letter, chapter)?, end)));
            let Some((to, end)) = found else { continue };
            let end = match shut {
                Some(x) => Some(blank(c, end)).filter(|e| c.get(*e) == Some(&x))? + 1,
                None => end,
            };
            return Some(Mention { number: i..digits.end, digits: digits.clone(), end, to });
        }
        None
    }

    /// La légende d'un numéro. S'il y en a plusieurs, celle du même chapitre.
    fn find(&self, label: &str, prefix: &str, value: u32, letter: &str, chapter: Option<usize>) -> Option<usize> {
        let all = self.by.get(&(family(label, prefix), value))?;
        let lettered = |x: &str| all.iter().copied().filter(|k| self.all[*k].letter == x).collect::<Vec<_>>();
        // « Fig. 3a » : la légende 3a, sinon un panneau de la figure 3.
        let mut found = lettered(letter);
        if found.is_empty() {
            found = lettered("");
        }
        let apart = found.is_empty() && letter.is_empty();
        if apart {
            found = all.clone();
        }
        if found.len() > 1 {
            found.retain(|k| found_in(&self.all[*k], chapter));
        }
        // « Fig. 1 », pour 1a et 1b qui ont chacune leur légende.
        found.first().copied().filter(|_| found.len() == 1 || apart)
    }
}

fn found_in(c: &Cited, chapter: Option<usize>) -> bool {
    chapter == Some(c.chapter)
}

fn lower(s: &str) -> impl Iterator<Item = char> {
    s.chars().map(|x| x.to_lowercase().next().unwrap_or(x))
}

fn lower_of(c: &[char]) -> Vec<char> {
    c.iter().map(|x| x.to_lowercase().next().unwrap_or(*x)).collect()
}

/// Le mot écrit en `at`, en minuscules, et sa fin.
fn word(c: &[char], at: usize) -> (String, usize) {
    let end = at + c.get(at..).map_or(0, |r| r.iter().take_while(|x| x.is_alphabetic()).count());
    (lower_of(&c[at.min(end)..end]).into_iter().collect(), end)
}

/// Un mot qui nomme une suite à part. « si » n'en est un qu'en capitales.
fn is_extra(c: &[char]) -> bool {
    let said: String = lower_of(c).into_iter().collect();
    let bare = said.trim_end_matches('.');
    EXTRA.iter().any(|x| x.trim_end_matches('.') == bare) && (bare != "si" || c.iter().all(|x| !x.is_lowercase()))
}

/// Où finit ce qui précède `i`, sans les espaces.
fn back(c: &[char], i: usize) -> usize {
    c[..i].iter().rposition(|x| !x.is_whitespace()).map_or(0, |k| k + 1)
}

/// Où commence le nom de la suite dont le mot est en `i` : à « Extended » pour
/// « Extended Data Fig. ».
fn lead(c: &[char], i: usize, from: usize) -> usize {
    let mut start = i;
    loop {
        let end = back(c, start).max(from);
        let at = c[..end].iter().rposition(|x| x.is_whitespace() || matches!(x, '(' | '[' | ',' | ';')).map_or(0, |k| k + 1).max(from);
        if end == start || at == end || !is_extra(&c[at..end]) {
            break;
        }
        start = at;
    }
    // « nos data Fig. 3 »
    if word(c, start).0 == "data" { i } else { start }
}

/// Où finit le nom de la suite dont le mot finit en `end` : « Figure
/// supplémentaire ».
fn trail(c: &[char], end: usize) -> usize {
    let at = blank(c, end);
    let (_, stop) = word(c, at);
    let stop = stop + usize::from(c.get(stop) == Some(&'.'));
    if at > end && is_extra(&c[at..stop]) { stop } else { end }
}

/// Les panneaux collés au numéro qui finit en `i` : leur première lettre (« 3a »,
/// « 3ab ») et leur fin. `None` : ce n'en sont pas, « 3rd », « 3km ».
fn glued(c: &[char], i: usize) -> Option<(String, usize)> {
    let read = lower_of(&c[i..i + c[i..].iter().take_while(|x| x.is_alphanumeric()).count()]);
    let rising = read.len() <= 4 && read.iter().all(char::is_ascii_lowercase) && read.windows(2).all(|w| w[0] < w[1]);
    let said: String = read.iter().collect();
    (rising && !["st", "km", "mm", "cm"].contains(&said.as_str())).then(|| (read.first().map(char::to_string).unwrap_or_default(), i + read.len()))
}

/// Ce qui relie deux numéros.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Join {
    Comma,
    And,
    /// Un trait, d'un numéro à l'autre.
    Dash,
    To,
}

/// Ce qui suit le numéro qui finit en `i`, s'il en annonce un autre, et où
/// celui-ci commence.
fn link(c: &[char], i: usize) -> Option<(usize, Join)> {
    let at = blank(c, i);
    let said = |at: usize| {
        let (w, end) = word(c, at);
        let join = match w.as_str() {
            "and" | "et" | "or" | "ou" => Join::And,
            "to" | "à" | "through" => Join::To,
            _ => return (c.get(at) == Some(&'&')).then(|| (blank(c, at + 1), Join::And)),
        };
        Some((blank(c, end), join)).filter(|(next, _)| *next > end)
    };
    match c.get(at)? {
        ',' => {
            let next = blank(c, at + 1);
            Some(said(next).filter(|(_, j)| *j == Join::And).unwrap_or((next, Join::Comma)))
        }
        '–' | '—' | '-' | '\u{2011}' | '−' => Some((blank(c, at + 1), Join::Dash)),
        x => said(at).filter(|_| at > i || *x == '&'),
    }
}

/// La fin des panneaux nommés après le numéro qui finit en `i` : « 3a, b et d »,
/// « 3 (a–c) ».
fn panels(c: &[char], i: usize) -> usize {
    let single = |at: usize| c.get(at).is_some_and(char::is_ascii_alphabetic) && !c.get(at + 1).is_some_and(|x| x.is_alphanumeric());
    let one = |at: usize| {
        if c.get(at) != Some(&'(') {
            return single(at).then_some(at + 1);
        }
        let shut = at + c[at..].iter().take(16).position(|x| *x == ')')?;
        let said: String = c[at + 1..shut].iter().collect();
        let mut words = said.split(|x: char| !x.is_alphanumeric()).filter(|w| !w.is_empty()).peekable();
        (words.peek().is_some() && words.all(|w| w.len() == 1 && !w.starts_with(|x: char| x.is_ascii_digit()) || ["and", "et", "to"].contains(&w))).then_some(shut + 1)
    };
    let mut end = Some(blank(c, i)).filter(|at| c.get(*at) == Some(&'(')).and_then(one).unwrap_or(i);
    while let Some(next) = link(c, end).and_then(|(at, _)| one(at)) {
        end = next;
    }
    end
}

/// Ce qui suit une liste de numéros et dit qu'elle est finie.
const SHOWS: [&str; 30] = [
    "show", "illustrate", "present", "indicate", "confirm", "suggest", "summarize", "summarise", "compare", "depict", "display", "give", "are", "were", "respectively", "montrent", "illustrent",
    "présentent", "indiquent", "confirment", "suggèrent", "résument", "comparent", "représentent", "donnent", "sont", "étaient", "respectivement", "ont", "have",
];

/// La liste de numéros qui finit en `i` est-elle bien finie ?
fn closed(c: &[char], i: usize) -> bool {
    let at = blank(c, i);
    match c.get(at) {
        None | Some('\n' | '(' | ')' | '[' | ']' | ';' | ':' | '?' | '!' | '»' | '”' | '"') => true,
        Some(',' | '.') => !c.get(at + 1).is_some_and(char::is_ascii_digit),
        Some(_) => SHOWS.contains(&word(c, at).0.as_str()),
    }
}

/// Ce qui est à quelqu'un d'autre.
const THEIRS: [&str; 9] = ["their", "his", "her", "its", "leur", "leurs", "sa", "son", "ses"];

/// Ce qui est dans un autre document que le nôtre.
const APART: [&str; 9] = ["supplement", "supplementary", "supporting", "appendix", "annex", "annexe", "supplément", "si", "esm"];

/// Un mot en capitale devant une année, qui n'est pas un nom d'auteur.
const TIMES: [&str; 32] = [
    "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december", "janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
    "septembre", "octobre", "novembre", "décembre", "summer", "winter", "spring", "autumn", "in", "since", "en", "depuis",
];

/// Une année, écrite en `at` et finie là.
fn year(c: &[char], at: usize) -> bool {
    let read: String = c.get(at..at + 4).unwrap_or_default().iter().collect();
    let tail = usize::from(c.get(at + 4).is_some_and(char::is_ascii_lowercase));
    read.parse().is_ok_and(|y: u32| (1500..2100).contains(&y)) && !c.get(at + 4 + tail).is_some_and(|x| x.is_alphanumeric()) && (at == 0 || !c[at - 1].is_alphanumeric())
}

/// Le nom qui commence en `start` est-il celui d'une figure d'ailleurs, d'après ce
/// qui le précède : « their Fig. 3 », « (Smith et al., 2020, Fig. 3) » ?
fn borrowed(c: &[char], start: usize) -> bool {
    let begin = |end: usize| c[..end].iter().rposition(|x| !x.is_alphabetic() && !matches!(x, '-' | '\'' | '’')).map_or(0, |k| k + 1);
    let said = |end: usize| lower_of(&c[begin(end)..end]).into_iter().collect::<String>();
    let mut end = back(c, start);
    if THEIRS.contains(&said(end).as_str()) {
        return true;
    }
    if end > 0 && matches!(c[end - 1], ',' | ':') {
        end = back(c, end - 1);
        if APART.contains(&said(end).as_str()) {
            return true;
        }
    }
    // Son année, ou ses années : « 2019, 2020a », « (2020) ».
    let mut dated = false;
    loop {
        let stop = end - c[..end].iter().rev().take_while(|x| matches!(x, ')' | ']')).count();
        let at = stop.saturating_sub(4 + usize::from(stop > 0 && c[stop - 1].is_ascii_lowercase()));
        if !year(c, at) {
            break;
        }
        dated = true;
        end = back(c, at);
        while end > 0 && matches!(c[end - 1], ',' | '(' | '[') {
            end = back(c, end - 1);
        }
    }
    let end = end - usize::from(end > 0 && c[end - 1] == '.');
    let name = said(end);
    dated && (name == "al" || c.get(begin(end)).is_some_and(|x| x.is_uppercase()) && !TIMES.contains(&name.as_str()))
}

/// Ce qui suit la liste finie en `end` dit-il qu'elle est ailleurs : « Fig. 3 of
/// Smith et al. (2020) », « Figure 2 in the supplement » ?
fn lent(c: &[char], end: usize) -> bool {
    let skip = |at: usize| blank(c, at + c.get(at..).map_or(0, |r| r.iter().take_while(|x| matches!(x, ',' | '(' | '[' | '\'' | '’' | '-' | '&' | '.')).count()));
    let mut at = skip(blank(c, end));
    let (w, stop) = word(c, at);
    if !["of", "in", "from", "by", "de", "du", "d", "dans"].contains(&w.as_str()) {
        return false;
    }
    at = skip(blank(c, stop));
    let mut named = false;
    loop {
        let (w, stop) = word(c, at);
        if w.is_empty() {
            return named && year(c, at);
        }
        if w == "al" || APART.contains(&w.as_str()) {
            return true;
        }
        let name = c[at].is_uppercase() && !TIMES.contains(&w.as_str());
        let small = ["the", "le", "la", "les", "l", "their", "leur", "and", "et", "van", "von", "der", "den", "de", "di", "du"].contains(&w.as_str());
        if !name && !small {
            return false;
        }
        named |= name;
        at = skip(blank(c, stop));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::caption::{Head, Kind};

    /// Le livre de ces légendes, et ce que `text` y cite : « Fig. [3]a », avec la
    /// légende quand son numéro ne la dit pas.
    fn read(captions: &[&str], text: &str) -> String {
        let mut words = Vec::new();
        let all = captions.iter().map(|t| {
            let (t, chapter) = t.split_once('@').map_or((*t, 0), |(t, c)| (t, c.parse().unwrap()));
            let h = Head::typed(t, true).unwrap_or_else(|| panic!("{t}"));
            let part = |r: Range<usize>| t.chars().skip(r.start).take(r.len()).collect::<String>();
            if h.kind == Kind::Other {
                words.push(part(h.label.clone()));
            }
            Cited { family: family(&part(h.label), &part(h.number.start..h.digits.start)), value: part(h.digits.clone()).parse().unwrap(), letter: part(h.digits.end..h.number.end), chapter }
        });
        let all = all.collect();
        let (text, chapter) = text.split_once('@').map_or((text, 0), |(t, c)| (t, c.parse().unwrap()));
        let c: Vec<char> = text.chars().collect();
        let mut out = String::new();
        let mut at = 0;
        for m in Book::new(all, words.into_iter()).read(&c, 0, Some(chapter)) {
            assert!(m.number.end == m.digits.end && at <= m.number.start, "{text} : {m:?}");
            out.extend(&c[at..m.digits.start]);
            out.push_str(&format!("[{}→{}]", c[m.digits.clone()].iter().collect::<String>(), m.to));
            at = m.digits.end;
        }
        out.extend(&c[at..]);
        out
    }

    const FIVE: [&str; 9] = ["Figure 1", "Figure 2", "Figure 3", "Figure 4", "Figure 5", "Table 1", "Table 2", "Figure S1", "Figure S2"];

    fn same(cases: &[&str]) {
        for case in cases {
            let bare: String = case.split('→').enumerate().map(|(k, s)| if k == 0 { s.to_string() } else { s.trim_start_matches(|x: char| x.is_ascii_digit()).to_string() }).collect();
            let bare = bare.replace(['[', ']'], "");
            assert_eq!(read(&FIVE, &bare), *case, "{bare}");
        }
    }

    #[test]
    fn un_numero_trouve_sa_legende() {
        same(&[
            "La figure [3→2] montre (Fig. [1→0]; Tableau [2→6]).",
            "See Fig. [3→2]a, Fig. [3→2]a–c, Fig. [3→2]ab and FIGURE [4→3]B.",
            "as in Fig.\u{a0}[2→1](a) and Fig. [2→1] (a, b)",
            "Fig. S[1→7] et Supplementary Fig. S[2→8], Supplementary Figure [1→7]",
            "Fig. 9, Fig. 2.3, Fig. 3rd, Fig. 20 et figure de style",
            "config. 3, prefig 2, Figure\n3",
        ]);
    }

    #[test]
    fn une_liste_de_numeros() {
        same(&[
            "Figs. [1→0], [2→1] and [4→3] show",
            "Figures [1→0], [2→1], et [3→2].",
            "Figs. [1→0]a, b and [2→1]c–e",
            "Figs. [2→1]–[4→3]; Tables [1→5] & [2→6]",
            "Figs. [2→1]-[4→3], figures [2→1] à [4→3]",
            "(Fig. [2→1]–[4→3]) puis Fig. [2→1]-[4→3]",
            "Figs. S[1→7] and [3→2]",
            "Figs. [1→0] and [2→1], 5 glaciers",
            // Elle s'arrête au premier numéro inconnu.
            "Figs. [1→0], 9 and 2.",
        ]);
    }

    #[test]
    fn un_doute_le_laisse_tape() {
        same(&[
            "Fig. [2→1] and 3 glaciers, Fig. [2→1], 5 km au nord",
            "(Fig. [2→1] and [3→2]) ; Fig. [2→1] et [3→2] montrent",
            "Fig. [2→1], [3→2]. Fig. [2→1] and [3→2], respectively",
            "Figs. [2→1], 3 other glaciers",
        ]);
    }

    #[test]
    fn la_figure_d_un_autre() {
        same(&[
            "their Fig. 3 and leur figure 2, but our Fig. [3→2]",
            "(Smith et al., 2020, Fig. 3), (Smith et al., 2020; Fig. [3→2])",
            "Smith (2020a), Fig. 3 ; Smith et al. (2019, 2020), their Fig. 3 ; Naegeli et Huss (2017, fig. 2)",
            "in 2020, Fig. [3→2]; In July 2020, Fig. [3→2]; Smith (2020) (Fig. [3→2])",
            "Fig. 3 of Smith et al. (2020), Figure 2 in Smith and Jones (2019), la figure 2 de Naegeli et Huss (2017)",
            "Fig. [3→2] in July 2020, Fig. [3→2] of the glacier, Fig. [3→2] from Peyto",
            "Fig. 3 in the supplement, Table 1 in Appendix B, in the Supplement, Fig. 3",
            "Extended Data Fig. 1, Appendix Fig. 2",
        ]);
    }

    #[test]
    fn d_autres_suites() {
        assert_eq!(read(&["Eq. 1", "Eq. 2", "Eq. 3"], "Eq. (2), Eqs. (1)–(3), equation 3, Eq. (2a), Eq. (7), (2)"), "Eq. ([2→1]), Eqs. ([1→0])–([3→2]), equation [3→2], Eq. ([2→1]a), Eq. (7), (2)");
        assert_eq!(read(&["Carte 1 : Vue", "Figure 1"], "la carte 1, la Figure 1, la carte 2"), "la carte [1→0], la Figure [1→1], la carte 2");
        // Par chapitre, avec un point ou un trait.
        assert_eq!(read(&["Figure 2.1", "Figure 2.3", "Table 2-1", "Table 2-2"], "Fig. 2.3, Fig. 2, Table 2-1, Tables 2-1 and 2-2"), "Fig. 2.[3→1], Fig. 2, Table 2-[1→2], Tables 2-[1→2] and 2-[2→3]");
        // Une légende par panneau.
        assert_eq!(read(&["Figure 1a", "Figure 1b", "Figure 2"], "Fig. 1b, Fig. 1, Fig. 1c, Fig. 2b"), "Fig. [1→1]b, Fig. [1→0], Fig. 1c, Fig. [2→2]b");
        // Des numéros qui repartent à chaque chapitre : celle du même.
        let two = ["Figure 1@1", "Figure 2@1", "Figure 1@2"];
        assert_eq!(read(&two, "Fig. 1 et Fig. 2@2"), "Fig. [1→2] et Fig. [2→1]");
        assert_eq!(read(&two, "Fig. 1@3"), "Fig. 1");
    }
}
