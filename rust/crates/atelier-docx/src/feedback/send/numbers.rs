//! Les numéros de section que Word porte en toutes lettres : « 3. Méthodes ».
//!
//! LaTeX compte les siens sans les écrire. Un Word qui ne les compte pas
//! lui-même les a tapés : ils ne sont pas du texte, et suivent les sections
//! du .tex tant que ce Word compte comme LaTeX. Sinon ils restent, et ce qui
//! les dérange se signale.

use super::blocks::{Block, What};
use super::pairs::{Pair, Role};
use crate::feedback::latex::command_name;
use crate::feedback::merge::Page;
use crate::feedback::tex::Kind;
use crate::model::DocModel;
use std::collections::{BTreeMap, HashMap};
use std::ops::Range;

/// Un numéro tapé devant un titre.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Numeral {
    /// Où est « 2.1 » dans « S2.1. Méthodes », et où commence le titre.
    pub at: Range<usize>,
    pub body: usize,
    pub number: String,
    /// Ce qui l'entoure : « S » devant, « . » et un blanc derrière.
    frame: (String, String),
}

impl Numeral {
    /// Un autre numéro, écrit comme celui-ci.
    pub fn with(&self, number: &str) -> String {
        framed(&self.frame, number)
    }
}

fn framed((before, after): &(String, String), number: &str) -> String {
    format!("{before}{number}{after}")
}

/// « 3. », « 2.1 », « S4 », « A.1 », « B) », « IV. » au début de ce texte.
pub(super) fn numeral(text: &str) -> Option<Numeral> {
    let chars: Vec<char> = text.chars().collect();
    let run = |from: usize, is: fn(&char) -> bool| (from..chars.len()).find(|&k| !is(&chars[k])).unwrap_or(chars.len());
    // Un nombre d'au plus trois chiffres : « 2023 » est une année.
    let digits = |from: usize| Some(run(from, char::is_ascii_digit)).filter(|to| (1..=3).contains(&(to - from)));
    let parts = |mut to: usize| {
        while let Some(end) = chars.get(to).filter(|c| **c == '.').and_then(|_| digits(to + 1)) {
            to = end;
        }
        to
    };
    let start = run(0, |c| c.is_whitespace());
    let letters = run(start, |c| "IVXLCDM".contains(*c));
    let (from, to, alone) = if let Some(to) = digits(start) {
        (start, parts(to), false)
    } else if chars.get(start).is_some_and(char::is_ascii_uppercase) {
        match digits(start + 1) {
            Some(to) => (start + 1, parts(to), false),
            None if parts(start + 1) > start + 1 => (start, parts(start + 1), false),
            None => (start, letters.max(start + 1), true),
        }
    } else {
        return None;
    };
    let mark = to + usize::from(chars.get(to).is_some_and(|c| matches!(c, '.' | ')' | ':')));
    let body = run(mark, |c| c.is_whitespace());
    // « A new method » n'est pas numéroté.
    if body == mark || body == chars.len() || alone && mark == to {
        return None;
    }
    let text = |r: Range<usize>| chars[r].iter().collect::<String>();
    Some(Numeral { at: from..to, body, number: text(from..to), frame: (text(start..from), text(to..body)) })
}

/// Un compteur de sections, comme celui de LaTeX.
#[derive(Default)]
struct Counter {
    at: [usize; 4],
    /// Après `\appendix`, la première partie est une lettre.
    letters: bool,
}

impl Counter {
    /// Le numéro du titre suivant de ce niveau, de 0 à 3.
    fn next(&mut self, level: usize) -> String {
        self.at[level] += 1;
        self.at[level + 1..].fill(0);
        let letter = |n: usize| n.checked_sub(1).and_then(|k| u8::try_from(k).ok()).map_or('?', |k| char::from(b'A' + k.min(25)));
        self.at[..=level].iter().enumerate().map(|(k, n)| if k == 0 && self.letters { letter(*n).to_string() } else { n.to_string() }).collect::<Vec<_>>().join(".")
    }

    fn appendix(&mut self) {
        *self = Counter { at: [0; 4], letters: true };
    }
}

/// Ces numéros se suivent-ils comme LaTeX les compterait ?
fn runs(numbers: &[String]) -> bool {
    let mut counter = Counter::default();
    numbers.iter().all(|n| {
        if lettered(n) && !counter.letters {
            counter.appendix();
        }
        let level = n.matches('.').count();
        level < 4 && counter.next(level) == *n
    })
}

/// Ce numéro peut-il venir juste après `last` ? « 2.4 » après « 2.3.1 »,
/// « VI » après « V », « A » après le dernier chiffre.
fn follows(last: &str, next: &str) -> bool {
    let (last, next): (Vec<&str>, Vec<&str>) = (last.split('.').collect(), next.split('.').collect());
    let at = last.iter().zip(&next).take_while(|(a, b)| a == b).count();
    let digits = |n: &str| n.parse::<u32>().ok();
    let letter = |n: &str| n.bytes().next().filter(|b| n.len() == 1 && b.is_ascii_uppercase()).map(u32::from);
    let steps = |a: &str, b: &str| [digits(a).zip(digits(b)), letter(a).zip(letter(b)), roman(a).zip(roman(b))].into_iter().flatten().any(|(a, b)| b == a + 1);
    at + 1 == next.len() && last.get(at).map_or(next[at] == "1", |a| steps(a, next[at]) || next[at] == "A" && digits(a).is_some())
}

fn roman(number: &str) -> Option<u32> {
    let value = |c: char| [('I', 1), ('V', 5), ('X', 10), ('L', 50), ('C', 100), ('D', 500), ('M', 1000)].into_iter().find(|x| x.0 == c).map(|x| x.1);
    let all: Vec<u32> = number.chars().map(value).collect::<Option<_>>()?;
    Some(all.iter().rev().fold((0, 0), |(sum, most), &v| if v < most { (sum.max(v) - v, most) } else { (sum + v, v) }).0)
}

/// Le numéro que LaTeX imprime devant chaque titre, s'il suffit de compter.
fn counted(page: &Page, blocks: &[Block]) -> Option<BTreeMap<usize, String>> {
    let tex = page.tex;
    if tex.files.iter().any(|f| ["counter{section}", "counter{subsection}", "\\chapter", "\\part{", "\\part*"].iter().any(|c| f.text.contains(c))) {
        return None;
    }
    let mut counter = Counter::default();
    let mut out = BTreeMap::new();
    let mut from = 0;
    for (b, block) in blocks.iter().enumerate() {
        let What::Heading(level) = block.what else { continue };
        let appendix = |k: usize| tex.atoms[k].kind == Kind::Silent && ["\\appendix", "\\begin{appendices}"].iter().any(|c| tex.source(&tex.atoms[k]).contains(c));
        if !counter.letters && (from..block.atoms.start).any(appendix) {
            counter.appendix();
        }
        from = block.atoms.start;
        if starred(page, block) == Some(false) {
            out.insert(b, counter.next(usize::from(level.clamp(1, 4)) - 1));
        }
    }
    Some(out)
}

/// `\section*{…}` ? Rien : ce bloc ne commence pas un titre.
fn starred(page: &Page, block: &Block) -> Option<bool> {
    let open = &page.tex.atoms[block.atoms.start.checked_sub(1)?];
    let source = page.tex.source(open);
    (open.kind == Kind::Open && !command_name(source).is_empty()).then(|| source.contains('*'))
}

/// Les numéros tapés de ce Word, et ceux que le .tex leur donne.
#[derive(Debug, Default)]
pub(super) struct Numbers {
    /// Celui que porte chaque titre de Word.
    pub typed: BTreeMap<usize, Numeral>,
    /// Bloc → son numéro, et ce qui l'entoure dans ce Word. Vide si ce Word
    /// ne compte pas comme LaTeX.
    ours: BTreeMap<usize, (String, (String, String))>,
    /// Niveaux dont Word tape le numéro.
    levels: Vec<u8>,
    /// Titres dont le numéro manque ou ne suit pas, quand on ne sait pas
    /// compter celui que LaTeX leur donne.
    pub doubtful: Vec<usize>,
}

impl Numbers {
    pub fn read(model: &DocModel, page: &Page, blocks: &[Block], roles: &[Role], pairs: &[Pair]) -> Numbers {
        let numeral = |p: usize| numeral(&model.paragraphs[p].text);
        // (paragraphe, bloc, niveau)
        let titles: Vec<(usize, usize, u8)> = pairs
            .iter()
            .filter_map(|p| match blocks[p.blocks.start].what {
                What::Heading(level) if roles[p.paras.start] == Role::Heading => Some((p.paras.start, p.blocks.start, level)),
                _ => None,
            })
            .collect();
        // Un numéro que le .tex écrit lui aussi est du texte.
        let written = |b: usize, n: &Numeral| self::numeral(&page.said(blocks[b].atoms.clone())).is_some_and(|m| m.number == n.number);
        let mut typed: BTreeMap<usize, Numeral> = titles.iter().filter_map(|&(p, b, _)| Some((p, numeral(p).filter(|n| !written(b, n))?))).collect();
        let plain = |b: usize| starred(page, &blocks[b]) == Some(false);
        let most = |level: u8| {
            let same = || titles.iter().filter(|t| t.2 == level && plain(t.1));
            let n = same().filter(|t| typed.contains_key(&t.0)).count();
            n > 0 && 2 * n >= same().count()
        };
        let levels: Vec<u8> = (1..=4).filter(|l| most(*l)).collect();
        let level: HashMap<usize, u8> = titles.iter().map(|t| (t.0, t.2)).collect();
        typed.retain(|p, _| levels.contains(&level[p]));
        // Tous ceux de Word, titres que le .tex n'a plus compris.
        let all: Vec<Numeral> = (0..roles.len()).filter_map(|p| typed.get(&p).cloned().or_else(|| numeral(p).filter(|_| roles[p] == Role::Heading && !level.contains_key(&p)))).collect();
        // Un seul nombre nu devant un titre peut être le sien.
        if typed.is_empty() || all.len() < 2 && all.iter().all(|n| n.frame.1.trim().is_empty()) {
            return Numbers::default();
        }
        let all: Vec<String> = all.into_iter().map(|n| n.number).collect();
        let agrees = |counted: &BTreeMap<usize, String>| {
            let same = |t: &&(usize, usize, u8)| match (typed.get(&t.0), counted.get(&t.1)) {
                (Some(n), Some(ours)) => lettered(&n.number) == lettered(ours),
                (n, ours) => n.is_none() && ours.is_none(),
            };
            let known = || titles.iter().filter(|t| levels.contains(&t.2));
            3 * known().filter(same).count() >= 2 * known().count()
        };
        let Some(counted) = counted(page, blocks).filter(|c| runs(&all) && agrees(c)) else {
            // Ceux qui n'en ont pas, et ceux qui ne suivent plus le précédent.
            let mut last: Option<&str> = None;
            let doubtful = titles.iter().filter(|t| levels.contains(&t.2) && plain(t.1)).filter(|t| {
                let Some(n) = typed.get(&t.0) else { return true };
                last.replace(&n.number).is_some_and(|last| !follows(last, &n.number))
            });
            let doubtful = doubtful.map(|t| t.1).collect();
            return Numbers { typed, levels, doubtful, ..Numbers::default() };
        };
        // LaTeX n'en imprime pas devant un `\section*` : le sien part.
        typed.retain(|p, _| titles.iter().any(|t| t.0 == *p && plain(t.1)));
        let usual = |l: Option<u8>| {
            let mut seen: BTreeMap<&(String, String), usize> = BTreeMap::new();
            typed.iter().filter(|(p, _)| l.is_none_or(|l| level[p] == l)).for_each(|(_, n)| *seen.entry(&n.frame).or_default() += 1);
            seen.into_iter().max_by_key(|s| s.1).map(|s| s.0.clone())
        };
        let frame = |b: usize| match blocks[b].what {
            What::Heading(l) if levels.contains(&l) => usual(Some(l)).or_else(|| usual(None)),
            _ => None,
        };
        let ours = counted.into_iter().filter_map(|(b, n)| Some((b, (n, frame(b)?)))).collect();
        Numbers { typed, ours, levels, doubtful: Vec::new() }
    }

    /// Le numéro que LaTeX donne à ce titre, si Word en tape à ce niveau.
    pub fn number(&self, block: usize) -> Option<&str> {
        self.ours.get(&block).map(|o| o.0.as_str())
    }

    /// Le même, avec ce que ce Word met autour : « S2.1. ».
    pub fn whole(&self, block: usize) -> Option<String> {
        self.ours.get(&block).map(|(n, frame)| framed(frame, n))
    }

    /// Word tape-t-il le numéro de ces titres sans les compter comme LaTeX ?
    pub fn unsure(&self, what: What) -> bool {
        self.ours.is_empty() && matches!(what, What::Heading(l) if self.levels.contains(&l))
    }
}

/// « B.2 » ?
fn lettered(number: &str) -> bool {
    number.starts_with(|c: char| c.is_ascii_uppercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_typed_before_a_title_is_seen() {
        let read = |text: &str| numeral(text).map(|n| (n.frame.0, n.number, n.frame.1, text.chars().skip(n.body).collect::<String>()));
        let some = |a: &str, n: &str, b: &str, t: &str| Some((a.to_string(), n.to_string(), b.to_string(), t.to_string()));
        assert_eq!(read("3. Methods"), some("", "3", ". ", "Methods"));
        assert_eq!(read("2.1\tSites"), some("", "2.1", "\t", "Sites"));
        assert_eq!(read("S4.2. Melt rates"), some("S", "4.2", ". ", "Melt rates"));
        assert_eq!(read("A.1 More sites"), some("", "A.1", " ", "More sites"));
        assert_eq!(read("B) More sites"), some("", "B", ") ", "More sites"));
        assert_eq!(read("IV. Results"), some("", "IV", ". ", "Results"));
        for title in ["Methods", "A new method", "2023 fires", "10", "3.", "CO2 fluxes", "Snow in 2 zones", "I think so"] {
            assert_eq!(read(title), None, "{title}");
        }
    }

    #[test]
    fn a_number_follows_another() {
        for (last, next) in [("5", "6"), ("5", "5.1"), ("5.1", "5.2"), ("5.2.3", "6"), ("2.3.1", "2.4"), ("IV", "V"), ("VIII", "IX"), ("C", "D"), ("H", "I"), ("7", "A"), ("A.1", "A.2")] {
            assert!(follows(last, next), "{last} {next}");
        }
        for (last, next) in [("5", "7"), ("5", "5"), ("5", "5.2"), ("5.1", "5.3"), ("IV", "VI"), ("5", "6.1"), ("C", "A")] {
            assert!(!follows(last, next), "{last} {next}");
        }
    }

    #[test]
    fn numbers_run_as_latex_counts_them() {
        let runs = |numbers: &str| runs(&numbers.split(' ').map(String::from).collect::<Vec<_>>());
        assert!(runs("1 2 2.1 2.2 2.2.1 3 3.1"));
        assert!(runs("1 2 A A.1 B"));
        for wrong in ["1 3", "2 3", "1 1.2", "I II", "1 2 2"] {
            assert!(!runs(wrong), "{wrong}");
        }
    }
}
