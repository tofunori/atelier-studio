//! Le texte de Word en phrases : ce que le relecteur a lu, ce qu'il en a fait.
//!
//! Chaque paragraphe se lit deux fois, sans ses ajouts puis sans ce qu'il a
//! retiré, signe par signe ([`Unit`]). Les phrases des deux lectures qui
//! partagent des mots n'en font qu'une ([`Sentence`]) : une phrase coupée en
//! deux, ou deux phrases réunies, restent une seule retouche. Rien ici ne
//! regarde le .tex : une retouche garde son rang d'une lecture à l'autre.

use super::tex::{self, Kind, Piece, SUPERSCRIPTS, bare, is_greek, is_invisible, is_subscript, is_superscript, plain_letter, script_run};
use crate::model::{DocModel, Para};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;

/// Un signe du texte de Word, comparable à un signe du .tex.
#[derive(Debug, Clone)]
pub(super) struct Unit {
    pub kind: Kind,
    /// Tel qu'il s'affiche.
    pub text: String,
    /// Sa forme exacte ([`exact`]) : deux signes qui l'ont en commun disent
    /// la même chose.
    pub exact: String,
    /// Son LaTeX, s'il vient d'une équation ou d'un exposant.
    pub latex: Option<String>,
    /// L'équation d'où il vient.
    pub formula: Option<usize>,
}

impl Unit {
    pub fn blank(&self) -> bool {
        self.kind == Kind::Space
    }

    /// Un mot, une équation, une citation : ni blanc, ni ponctuation.
    pub fn is_word(&self) -> bool {
        !matches!(self.kind, Kind::Space | Kind::Mark)
    }

    /// Sa forme sans casse, tous les tirets confondus.
    pub fn loose(&self) -> String {
        loose(self.kind, &self.exact)
    }
}

/// Forme commune à Word et à LaTeX : une seule apostrophe, un seul signe
/// moins, un seul µ.
pub(super) fn exact(kind: Kind, shown: &str) -> String {
    match kind {
        Kind::Space => " ".into(),
        Kind::Mark => match shown {
            "’" | "‘" | "'" | "´" | "′" => "'".into(),
            "“" | "”" | "\"" | "„" => "\"".into(),
            "‑" | "‐" | "−" => "-".into(),
            "∼" | "~" => "∼".into(),
            "⋅" | "·" | "∙" => "·".into(),
            "∗" => "*".into(),
            "º" | "∘" => "°".into(),
            _ => shown.into(),
        },
        // Un texte d'un seul tenant (une adresse, « 5 m s⁻¹ »), signe par signe.
        Kind::Ref => units_in(shown).into_iter().map(|u| u.exact).collect(),
        _ => shown.chars().map(plain_letter).collect(),
    }
}

pub(super) fn loose(kind: Kind, exact: &str) -> String {
    match kind {
        Kind::Word => exact.to_lowercase(),
        Kind::Mark if matches!(exact, "–" | "—") => "-".into(),
        _ => exact.into(),
    }
}

/// Le texte de ces signes, tel qu'il s'affiche.
pub(super) fn text_of(units: &[Unit]) -> String {
    units.iter().map(|u| u.text.as_str()).collect::<String>().trim().to_string()
}

/// Mots de ces signes : lettres et chiffres collés n'en font qu'un, un
/// morceau d'équation vaut « math » ; (mot, premier signe, nombre de signes).
pub(super) fn words_of(units: &[Unit]) -> Vec<(String, usize, usize)> {
    let mut out: Vec<(String, usize, usize)> = Vec::new();
    for (i, u) in units.iter().enumerate() {
        match u.kind {
            Kind::Word => match out.last_mut() {
                Some(w) if w.1 + w.2 == i && units[i - 1].kind == Kind::Word => {
                    w.0.push_str(&u.loose());
                    w.2 += 1;
                }
                _ => out.push((u.loose(), i, 1)),
            },
            Kind::Math => out.push(("math".into(), i, 1)),
            _ => {}
        }
    }
    out
}

/// Ce que le relecteur a fait d'une phrase.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Shape {
    Same,
    Edited,
    Added,
    Removed,
    /// Déplacée : l'autre moitié du geste (retrait ↔ ajout) dans
    /// `Doc::sentences` ; `None` si plusieurs phrases pareilles ont bougé.
    Moved(Option<usize>),
    /// Une consigne tapée en français dans un texte anglais.
    Note,
}

#[derive(Debug)]
pub(super) struct Sentence {
    pub para: usize,
    pub shape: Shape,
    /// Ses signes dans `Doc::units`, tels qu'il les a lus (vide : ajoutée).
    pub old: Range<usize>,
    /// Sa version ; vide si elle n'a pas changé ou s'il l'a retirée.
    pub new: Vec<Unit>,
    /// Les suivis qui la touchent.
    pub changes: Vec<u32>,
    /// L'étiquette d'une légende (« Fig. 3 | ») : LaTeX l'écrit lui-même.
    pub label: bool,
}

/// Le document lu : le texte d'avant ses retouches, à plat, et ses phrases.
#[derive(Debug, Default)]
pub(super) struct Doc {
    pub units: Vec<Unit>,
    /// Caractères de chaque signe dans `Para::text`.
    pub spans: Vec<Range<usize>>,
    /// Phrase de chaque signe.
    pub sentence: Vec<usize>,
    /// Premier signe de chaque paragraphe, puis la fin.
    pub para_start: Vec<usize>,
    pub sentences: Vec<Sentence>,
    /// Mots et équations sous chaque commentaire.
    pub anchors: HashMap<u32, Vec<usize>>,
    /// Où chaque commentaire commence, ajouts compris : le signe qui suit et
    /// son paragraphe.
    pub first: HashMap<u32, (usize, usize)>,
    pub has_image: Vec<bool>,
    /// Paragraphes de la liste des références, tirée du .bib.
    pub references: Range<usize>,
}

impl Doc {
    pub fn para_of(&self, unit: usize) -> usize {
        self.sentences[self.sentence[unit]].para
    }
}

// ---------------------------------------------------------------------------
// Signes d'un paragraphe
// ---------------------------------------------------------------------------

/// Équations et citations Zotero : un caractère privé chacune.
const OBJECT: u32 = 0xF_0000;

enum Object {
    Formula(Vec<Piece>),
    Citation(String),
}

fn object_of(c: char) -> Option<usize> {
    (c as u32).checked_sub(OBJECT).map(|k| k as usize)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Rev {
    Kept,
    Ins,
    Del,
}

#[derive(Clone, Copy)]
struct Char {
    c: char,
    /// « ^ » en exposant, « _ » en indice.
    script: Option<char>,
    rev: Rev,
    change: Option<u32>,
    segment: usize,
    /// Où il commence et finit dans `Para::text`.
    at: (usize, usize),
}

/// Les caractères d'un paragraphe, et celui où commence chaque segment.
fn chars_of(p: &Para, objects: &mut Vec<Object>) -> (Vec<Char>, Vec<usize>) {
    let mut out: Vec<Char> = Vec::new();
    let mut starts = Vec::with_capacity(p.segments.len());
    let mut field: Option<(&Option<String>, &Option<String>, Rev)> = None;
    let mut next = 0;
    for (segment, s) in p.segments.iter().enumerate() {
        starts.push(out.len());
        let rev = match s.rev {
            Some("ins" | "moveTo") => Rev::Ins,
            Some("del" | "moveFrom") => Rev::Del,
            _ => Rev::Kept,
        };
        // `Para::text` ne garde pas ce qui est barré.
        let start = next;
        next += if rev == Rev::Del { 0 } else { s.text.chars().count() };
        // Ajouté puis retiré par lui : personne ne l'a lu.
        if rev == Rev::Del && s.no_original {
            continue;
        }
        let script = if s.sup { Some('^') } else { s.sub.then_some('_') };
        let whole = (start, next);
        let mut push = |c: char, script: Option<char>, at: (usize, usize)| out.push(Char { c, script, rev, change: s.change, segment, at });
        let last = field.take();
        let object = match (s.kind, s.label.as_deref()) {
            ("field", Some("zotero" | "endnote")) => {
                // Word découpe parfois une citation (italique, date).
                let here = (&s.cite, &s.label, rev);
                field = Some(here);
                match objects.last_mut() {
                    Some(Object::Citation(text)) if last == Some(here) => {
                        text.push_str(&s.text);
                        if let Some(c) = out.last_mut() {
                            c.at.1 = next;
                        }
                        continue;
                    }
                    _ => Object::Citation(s.text.clone()),
                }
            }
            ("text" | "field", _) => {
                let at = |k: usize| if rev == Rev::Del { whole } else { (start + k, start + k + 1) };
                s.text.chars().enumerate().filter(|(_, c)| !is_invisible(*c)).for_each(|(k, c)| push(c, script, at(k)));
                continue;
            }
            ("object", Some("note" | "note de fin")) => continue,
            ("object", _) if s.latex.is_some() => Object::Formula(tex::formula(s.latex.as_deref().unwrap_or_default())),
            _ => {
                push(' ', None, whole);
                continue;
            }
        };
        if let Some(c) = char::from_u32(OBJECT + objects.len() as u32) {
            objects.push(object);
            push(c, None, whole);
        }
    }
    (out, starts)
}

/// Une équation d'un seul tenant, telle qu'on la montre : « T_s », « ⁻² ».
pub(super) fn pretty(bare: &str) -> String {
    if bare.contains('\\') || bare.chars().count() > 16 {
        return "[équation]".into();
    }
    let raised = |c: char| "0123456789−+".chars().position(|d| d == c).and_then(|k| SUPERSCRIPTS.chars().nth(k));
    match bare.strip_prefix('^') {
        Some(rest) if !rest.is_empty() => rest.chars().map(raised).collect::<Option<String>>().unwrap_or_else(|| rest.into()),
        _ => bare.trim_start_matches('_').into(),
    }
}

/// Les signes de ces caractères, et les caractères de chacun.
fn units_of(chars: &[Char], objects: &[Object]) -> Vec<(Unit, Range<usize>)> {
    let mut out: Vec<(Unit, Range<usize>)> = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let run = |same: &dyn Fn(Char) -> bool| i + chars[i..].iter().take_while(|c| same(**c)).count();
        let read = |to: usize| -> String { chars[i..to].iter().map(|c| c.c).collect() };
        let mut add = |kind: Kind, text: String, exact: String, latex: Option<String>, formula: Option<usize>, to: usize| {
            out.push((Unit { kind, text, exact, latex, formula }, i..to));
        };
        if let Some(k) = object_of(c.c) {
            match objects.get(k) {
                Some(Object::Citation(text)) => add(Kind::Cite, text.clone(), text.trim().into(), None, None, i + 1),
                Some(Object::Formula(pieces)) => {
                    for p in pieces {
                        let text = match p.kind {
                            Kind::Math => pretty(&p.shown),
                            Kind::Ref => "?".into(),
                            _ => p.shown.clone(),
                        };
                        add(p.kind, text, exact(p.kind, &p.shown), Some(p.latex.clone()), Some(k), i + 1);
                    }
                }
                None => {}
            }
            i += 1;
            continue;
        }
        let blank = |c: Char| c.c.is_whitespace();
        let to = if blank(c) {
            let to = run(&blank);
            let hard = read(to).contains(['\u{a0}', '\u{202f}']);
            add(Kind::Space, if hard { "\u{a0}" } else { " " }.into(), " ".into(), None, None, to);
            to
        } else if let Some(mark) = c.script {
            let to = run(&|n: Char| n.script == Some(mark) && !blank(n) && object_of(n.c).is_none());
            let text = read(to);
            let latex = format!("{mark}{{{}}}", text.replace('−', "-"));
            let shown = bare(&latex);
            let seen = if mark == '^' { pretty(&shown) } else { text };
            add(Kind::Math, seen, shown, Some(latex), None, to);
            to
        } else if is_superscript(c.c) || is_subscript(c.c) {
            let to = run(&|n: Char| is_superscript(n.c) == is_superscript(c.c) && is_subscript(n.c) == is_subscript(c.c) && n.script.is_none());
            let (mark, digits) = script_run(&read(to));
            let latex = format!("{mark}{{{digits}}}");
            add(Kind::Math, read(to), bare(&latex), Some(latex), None, to);
            to
        } else if c.c.is_alphabetic() || c.c.is_numeric() {
            let (digits, greek) = (c.c.is_numeric(), is_greek(c.c));
            let accent = |c: char| ('\u{300}'..'\u{370}').contains(&c);
            let same = |n: Char| {
                let n = n.c;
                n.is_numeric() == digits && (n.is_alphanumeric() && is_greek(n) == greek || accent(n)) && !is_superscript(n) && !is_subscript(n) && object_of(n).is_none()
            };
            let to = run(&|n: Char| n.script.is_none() && same(n)).max(i + 1);
            let text = read(to);
            let form = exact(Kind::Word, &text);
            add(Kind::Word, text, form, None, None, to);
            to
        } else if c.c == '.' && read((i + 3).min(chars.len())) == "..." {
            add(Kind::Mark, "…".into(), "…".into(), None, None, i + 3);
            i + 3
        } else {
            let text = c.c.to_string();
            let form = exact(Kind::Mark, &text);
            add(Kind::Mark, text, form, None, None, i + 1);
            i + 1
        };
        i = to;
    }
    out
}

/// Les signes d'un texte sans mise en forme.
pub(super) fn units_in(text: &str) -> Vec<Unit> {
    let chars: Vec<Char> = text.chars().map(|c| Char { c, script: None, rev: Rev::Kept, change: None, segment: 0, at: (0, 0) }).collect();
    units_of(&chars, &[]).into_iter().map(|(u, _)| u).collect()
}

// ---------------------------------------------------------------------------
// Phrases
// ---------------------------------------------------------------------------

/// Abréviations après lesquelles un point ne finit pas la phrase.
const ABBREV: [&str; 22] = [
    "al", "e", "g", "i", "fig", "figs", "eq", "eqs", "sect", "sec", "approx", "vs", "ca", "resp", "ref", "refs", "no", "nos", "cf", "tab", "dr", "suppl",
];

/// Le point qui suit ce mot peut-il finir une phrase ?
pub(super) fn is_abbreviation(word: &str) -> bool {
    ABBREV.contains(&word.to_lowercase().as_str()) || (word.chars().count() == 1 && word.chars().all(char::is_uppercase))
}

pub(super) fn is_closer(c: char) -> bool {
    matches!(c, ')' | ']' | '"' | '\'' | '”' | '’' | '»')
}

/// « a, », « b–e, » : la lettre d'un panneau ouvre une phrase, toute
/// minuscule qu'elle soit.
pub(super) fn is_panel(letter: &str, next: &str) -> bool {
    letter.len() == 1 && letter.starts_with(|c: char| c.is_ascii_lowercase()) && matches!(next, "," | "–" | "-" | ")" | ":" | "|")
}

/// Fin de l'étiquette d'une légende (« Fig. 1 | », « Table S2: », « Extended
/// Data Fig. 3. ») : LaTeX la numérote, le .tex ne la contient pas.
fn label_end(text: &[Char]) -> usize {
    let head: Vec<char> = text.iter().take(80).map(|c| c.c).collect();
    let past = |mut i: usize, same: fn(&char) -> bool| {
        while head.get(i).is_some_and(same) {
            i += 1;
        }
        i
    };
    let blanks = |i: usize| past(i, |c| c.is_whitespace());
    let word = |i: usize| -> (String, usize) {
        let end = past(i, |c| c.is_alphanumeric());
        (head[i..end].iter().collect::<String>().to_lowercase(), end)
    };
    let (mut name, mut i) = word(blanks(0));
    if name == "extended" {
        (name, i) = word(blanks(i));
    }
    if matches!(name.as_str(), "data" | "supplementary" | "supplemental" | "supporting") {
        (name, i) = word(blanks(i));
    }
    if !matches!(name.as_str(), "fig" | "figure" | "table" | "tableau" | "tab" | "box" | "scheme" | "plate" | "video") {
        return 0;
    }
    let (number, mut i) = word(blanks(past(i, |c| *c == '.')));
    let digits = number.trim_start_matches(|c: char| c.is_ascii_lowercase());
    if digits.is_empty() || number.len() > digits.len() + 1 || !digits.chars().all(|c| c.is_ascii_digit()) {
        return 0;
    }
    while head.get(i) == Some(&'.') && head.get(i + 1).is_some_and(char::is_ascii_digit) {
        i = word(i + 1).1;
    }
    let mark = blanks(i);
    let ends = matches!(head.get(mark), Some('|' | ':' | '.' | '–' | '—')) && head.get(mark + 1).is_some_and(|c| c.is_whitespace());
    if ends { mark + 1 } else { 0 }
}

/// Les phrases de ce texte, blancs de tête et de queue ôtés.
fn split(text: &[Char]) -> Vec<Range<usize>> {
    let blank = |i: usize| text[i].c.is_whitespace();
    let mut out = Vec::new();
    let mut start = label_end(text);
    if start > 0 {
        out.push(0..start);
    }
    let mut i = start;
    while i < text.len() {
        if !matches!(text[i].c, '.' | '?' | '!') {
            i += 1;
            continue;
        }
        let mut end = i + 1;
        while end < text.len() && (is_closer(text[end].c) || text[end].script == Some('^') || is_superscript(text[end].c)) {
            end += 1;
        }
        let next = (end..text.len()).find(|&k| !blank(k));
        let word: String = text[start..i].iter().rev().map(|c| c.c).take_while(|c| c.is_alphanumeric()).collect::<Vec<_>>().into_iter().rev().collect();
        let opens = |k: usize| !text[k].c.is_lowercase() || text.get(k + 1).is_some_and(|n| is_panel(&text[k].c.to_string(), &n.c.to_string()));
        let ends = match next {
            None => true,
            Some(k) => k > end && opens(k) && !(text[i].c == '.' && is_abbreviation(&word)),
        };
        if ends {
            out.push(start..end);
            start = next.unwrap_or(text.len());
        }
        i = end;
    }
    if start < text.len() {
        out.push(start..text.len());
    }
    out.into_iter().filter_map(|r| trimmed(text, r)).collect()
}

/// Les phrases d'un texte en clair, en caractères.
pub(super) fn sentences_in(text: &str) -> Vec<Range<usize>> {
    let chars: Vec<Char> = text.chars().enumerate().map(|(k, c)| Char { c, script: None, rev: Rev::Kept, change: None, segment: 0, at: (k, k + 1) }).collect();
    split(&chars)
}

/// Ces caractères sans leurs blancs de tête et de queue ; `None` s'il n'y a
/// que des blancs.
fn trimmed(text: &[Char], mut range: Range<usize>) -> Option<Range<usize>> {
    let solid = |k: &usize| !text[*k].c.is_whitespace();
    let from = range.clone().find(solid)?;
    Some(from..range.rfind(solid)? + 1)
}

/// Une lecture du paragraphe : ses caractères et ses phrases.
struct Reading {
    /// Rang de chaque caractère dans le paragraphe.
    at: Vec<usize>,
    chars: Vec<Char>,
    sentences: Vec<Range<usize>>,
}

impl Reading {
    /// `whole` : le paragraphe ne se découpe pas (une référence).
    fn new(chars: &[Char], without: Rev, whole: bool) -> Reading {
        let at: Vec<usize> = (0..chars.len()).filter(|&i| chars[i].rev != without).collect();
        let kept: Vec<Char> = at.iter().map(|&i| chars[i]).collect();
        let sentences = if whole { trimmed(&kept, 0..kept.len()).into_iter().collect() } else { split(&kept) };
        Reading { at, chars: kept, sentences }
    }

    /// Caractères de ces phrases, blancs qui les séparent compris.
    fn span(&self, sentences: &Range<usize>) -> Range<usize> {
        if sentences.is_empty() {
            return 0..0;
        }
        self.sentences[sentences.start].start..self.sentences[sentences.end - 1].end
    }

    fn units(&self, sentences: &Range<usize>, objects: &[Object]) -> Vec<(Unit, Range<usize>)> {
        let span = self.span(sentences);
        let from = span.start;
        let mut out = units_of(&self.chars[span], objects);
        for (_, r) in &mut out {
            *r = r.start + from..r.end + from;
        }
        out
    }

    fn plain(&self, sentences: &Range<usize>, objects: &[Object]) -> Vec<Unit> {
        self.units(sentences, objects).into_iter().map(|(u, _)| u).collect()
    }
}

/// Des phrases d'avant et ce qu'elles sont devenues.
#[derive(Clone)]
struct Group {
    old: Range<usize>,
    new: Range<usize>,
    /// Elles partagent des mots ; sinon, tout ce qui se trouve entre deux
    /// groupes qui en partagent.
    linked: bool,
}

/// Une phrase d'avant et une phrase d'après vont ensemble quand un quart au
/// moins de la plus courte est resté.
fn groups(chars: &[Char], old: &Reading, new: &Reading) -> Vec<Group> {
    let weight = |c: char| if object_of(c).is_some() { 4 } else { usize::from(c.is_alphanumeric()) };
    let side = |r: &Reading| -> (Vec<Option<usize>>, Vec<usize>) {
        let mut which = vec![None; chars.len()];
        let mut size = vec![0; r.sentences.len()];
        for (k, s) in r.sentences.iter().enumerate() {
            for p in s.clone() {
                which[r.at[p]] = Some(k);
                size[k] += weight(r.chars[p].c);
            }
        }
        (which, size)
    };
    let ((wo, so), (wn, sn)) = (side(old), side(new));
    let mut shared: BTreeMap<(usize, usize), usize> = BTreeMap::new();
    for (i, c) in chars.iter().enumerate() {
        if let (Rev::Kept, Some(o), Some(n)) = (c.rev, wo[i], wn[i]) {
            *shared.entry((o, n)).or_default() += weight(c.c);
        }
    }
    let mut linked: Vec<(Range<usize>, Range<usize>)> = Vec::new();
    for ((o, n), k) in shared {
        if k == 0 || k * 4 < so[o].min(sn[n]) {
            continue;
        }
        match linked.last_mut() {
            Some((a, b)) if o < a.end || n < b.end => {
                a.end = a.end.max(o + 1);
                b.end = b.end.max(n + 1);
            }
            _ => linked.push((o..o + 1, n..n + 1)),
        }
    }
    let mut out = Vec::new();
    let (mut o, mut n) = (0, 0);
    let ends = (old.sentences.len()..old.sentences.len(), new.sentences.len()..new.sentences.len());
    for (a, b) in linked.into_iter().chain([ends]) {
        if o < a.start || n < b.start {
            out.push(Group { old: o..a.start, new: n..b.start, linked: false });
        }
        (o, n) = (a.end, b.end);
        if !a.is_empty() {
            out.push(Group { old: a, new: b, linked: true });
        }
    }
    out
}

/// Les deux lectures disent-elles autre chose ? Un blanc ne compte que s'il
/// colle ou sépare deux mots (Word découpe ses suivis au milieu des espaces).
fn differs(old: &[Unit], new: &[Unit]) -> bool {
    let said = |units: &[Unit]| -> Vec<(Kind, String)> {
        let mut out: Vec<(Kind, String)> = Vec::new();
        let mut blank = true;
        for u in units {
            if !u.blank() {
                if !blank && u.kind == Kind::Word && out.last().is_some_and(|l| l.0 == Kind::Word) {
                    out.push((Kind::Silent, String::new()));
                }
                out.push((u.kind, u.exact.clone()));
            }
            blank = u.blank();
        }
        out
    };
    said(old) != said(new)
}

const FRENCH: [&str; 24] = [
    "le", "la", "les", "des", "du", "pour", "est", "une", "ici", "ton", "ta", "tes", "dans", "avec", "que", "qui", "pas", "ce", "cette", "mettre", "expliquer", "important", "sur",
    "au",
];

/// Au moins trois mots-outils du français : une consigne, dans un article
/// écrit en anglais.
fn sounds_french(units: &[Unit]) -> bool {
    let words = words_of(units);
    let hits: HashSet<&str> = words.iter().map(|w| w.0.as_str()).filter(|w| FRENCH.contains(w)).collect();
    hits.len() >= 3
}

/// Un texte en français : un mot sur vingt au moins est un de ces mots-outils.
pub(super) fn is_french<'a>(words: impl Iterator<Item = &'a str>) -> bool {
    let (mut french, mut all) = (0, 0);
    for word in words {
        french += usize::from(FRENCH.contains(&word));
        all += 1;
    }
    french * 20 > all
}

struct Draft {
    chars: Vec<Char>,
    starts: Vec<usize>,
    old: Reading,
    new: Reading,
    groups: Vec<Group>,
}

/// Phrases déplacées : la même retirée ici, ajoutée là (quatre mots au
/// moins). Clé : (paragraphe, phrase, ajoutée).
type Moves = HashMap<(usize, usize, bool), Option<(usize, usize)>>;

fn moves(drafts: &[Draft], objects: &[Object]) -> Moves {
    let mut by: HashMap<String, (Vec<(usize, usize)>, Vec<(usize, usize)>)> = HashMap::new();
    for (p, d) in drafts.iter().enumerate() {
        for g in d.groups.iter().filter(|g| !g.linked) {
            let mut note = |r: &Reading, k: usize, added: bool| {
                let words: Vec<String> = words_of(&r.plain(&(k..k + 1), objects)).into_iter().map(|w| w.0).collect();
                if words.len() >= 4 {
                    let e = by.entry(words.join(" ")).or_default();
                    if added { e.1.push((p, k)) } else { e.0.push((p, k)) }
                }
            };
            g.old.clone().for_each(|k| note(&d.old, k, false));
            g.new.clone().for_each(|k| note(&d.new, k, true));
        }
    }
    let mut out = Moves::new();
    for (gone, added) in by.into_values() {
        match (gone.as_slice(), added.as_slice()) {
            ([], _) | (_, []) => {}
            ([a], [b]) => {
                out.insert((a.0, a.1, false), Some(*b));
                out.insert((b.0, b.1, true), Some(*a));
            }
            // On ne sait pas laquelle va où.
            _ => {
                out.extend(gone.iter().map(|k| ((k.0, k.1, false), None)));
                out.extend(added.iter().map(|k| ((k.0, k.1, true), None)));
            }
        }
    }
    out
}

/// Lit le document. `french` : le .tex est en français, une phrase ajoutée
/// dans cette langue est donc du texte et non une consigne.
pub(super) fn read(model: &DocModel, french: bool) -> Doc {
    let mut objects = Vec::new();
    let references = references(&model.paragraphs);
    let drafts: Vec<Draft> = model
        .paragraphs
        .iter()
        .enumerate()
        .map(|(k, p)| {
            let (chars, starts) = chars_of(p, &mut objects);
            let whole = references.contains(&k);
            let (old, new) = (Reading::new(&chars, Rev::Ins, whole), Reading::new(&chars, Rev::Del, whole));
            let groups = groups(&chars, &old, &new);
            Draft { chars, starts, old, new, groups }
        })
        .collect();
    let moves = moves(&drafts, &objects);
    let mut doc = Doc { references, ..Doc::default() };
    // Phrase de `Doc::sentences` de chaque phrase déplacée.
    let mut moved: HashMap<(usize, usize, bool), usize> = HashMap::new();
    for (para, (p, d)) in model.paragraphs.iter().zip(&drafts).enumerate() {
        doc.para_start.push(doc.units.len());
        doc.has_image.push(p.segments.iter().any(|s| s.label.as_deref() == Some("image")));
        // Premier caractère de chaque signe posé, pour situer les commentaires.
        let mut placed: Vec<usize> = Vec::new();
        for (shape, group) in shapes(para, d, &moves, &objects, french) {
            let old = d.old.units(&group.old, &objects);
            let new = d.new.plain(&group.new, &objects);
            let shape = match shape {
                Shape::Edited if !differs(&old.iter().map(|x| x.0.clone()).collect::<Vec<_>>(), &new) => Shape::Same,
                shape => shape,
            };
            let from = doc.units.len();
            let rank = doc.sentences.len();
            for (k, (unit, chars)) in old.into_iter().enumerate() {
                let here = from + k;
                if unit.is_word() {
                    for c in chars.clone().map(|q| d.old.chars[q].segment).flat_map(|s| &p.segments[s].comments) {
                        let list = doc.anchors.entry(*c).or_default();
                        if list.last() != Some(&here) {
                            list.push(here);
                        }
                    }
                }
                placed.push(d.old.at[chars.start]);
                doc.spans.push(d.old.chars[chars.start].at.0..d.old.chars[chars.end - 1].at.1);
                doc.units.push(unit);
                doc.sentence.push(rank);
            }
            if let Shape::Moved(_) = shape {
                let (k, added) = if group.old.is_empty() { (group.new.start, true) } else { (group.old.start, false) };
                moved.insert((para, k, added), rank);
            }
            let changes = if shape == Shape::Same { Vec::new() } else { changes_in(d, &group) };
            doc.sentences.push(Sentence {
                para,
                shape,
                old: from..doc.units.len(),
                new: if shape == Shape::Same { Vec::new() } else { new },
                changes,
                label: group.old == (0..1) && label_end(&d.old.chars) > 0,
            });
        }
        for (s, start) in p.segments.iter().zip(&d.starts) {
            for c in &s.comments {
                let next = doc.para_start[para] + placed.partition_point(|x| x < start);
                doc.first.entry(*c).or_insert((next, para));
            }
        }
    }
    doc.para_start.push(doc.units.len());
    for (key, twin) in &moves {
        if let (Some(&here), Some(twin)) = (moved.get(key), twin) {
            let there = moved.get(&(twin.0, twin.1, !key.2)).copied();
            doc.sentences[here].shape = Shape::Moved(there);
        }
    }
    doc
}

/// Ce qui accompagne « references » dans le titre d'une liste.
const AROUND: [&str; 50] = [
    "supplementary", "supplemental", "supplement", "supporting", "additional", "further", "other", "selected", "cited", "literature", "works", "list", "main", "text", "article",
    "manuscript", "paper", "methods", "notes", "information", "material", "materials", "appendix", "online", "of", "for", "to", "in", "the", "and", "supplémentaires", "complémentaires",
    "additionnelles", "citées", "bibliographiques", "liste", "texte", "principal", "manuscrit", "méthodes", "matériel", "annexe", "des", "de", "du", "les", "la", "le", "l'article", "et",
];

/// Le titre d'une liste de références : « References », « 5. Supplementary
/// References », « Références citées ».
pub(super) fn is_list_title(text: &str) -> bool {
    let text = text.trim().trim_end_matches([':', '.']).replace('’', "'").to_lowercase();
    let mut words: Vec<&str> = text.split_whitespace().collect();
    // Son numéro : « 5. », « S5 », « IV. »
    if words.len() > 1 && (words[0].ends_with(['.', ')']) || words[0].contains(|c: char| c.is_ascii_digit())) {
        words.remove(0);
    }
    let has = |names: &[&str]| words.iter().any(|w| names.contains(w));
    match words.as_slice() {
        ["reference"] | ["reference", "list"] => true,
        _ => {
            let list = ["references", "références", "bibliography", "bibliographie"];
            (has(&list) || has(&["cited"]) && has(&["literature", "works"])) && words.len() < 7 && words.iter().all(|w| list.contains(w) || AROUND.contains(w))
        }
    }
}

/// Les paragraphes sous le titre « References », jusqu'au titre suivant.
fn references(paras: &[Para]) -> Range<usize> {
    // Une colonne de tableau peut s'appeler « Reference », et la ligne d'un
    // sommaire redire ce titre ; de deux listes, celle qui n'est que
    // « References ».
    let rank = |p: &Para| (p.heading.is_some_and(|h| h > 0), p.text.split_whitespace().count() == 1);
    let titles = paras.iter().enumerate().filter(|(_, p)| p.cell.is_none() && is_list_title(&p.text));
    let Some((title, _)) = titles.max_by_key(|(k, p)| (rank(p), *k)) else {
        // Sans titre, les paragraphes qui en ont le style.
        let styled = |p: &Para| p.style.as_deref().is_some_and(|s| s.to_lowercase().starts_with("bibliogra"));
        let end = paras.iter().rposition(styled).map_or(0, |n| n + 1);
        return (0..end).rev().take_while(|&n| styled(&paras[n])).last().unwrap_or(end)..end;
    };
    let next = paras[title + 1..].iter().position(|p| p.heading.is_some_and(|h| h > 0)).map_or(paras.len(), |n| title + 1 + n);
    title + 1..next
}

/// Suivis de ces phrases, blancs exceptés.
fn changes_in(d: &Draft, g: &Group) -> Vec<u32> {
    let bounds = |r: &Reading, s: &Range<usize>| (!s.is_empty()).then(|| (r.at[r.span(s).start], r.at[r.span(s).end - 1]));
    let spans: Vec<(usize, usize)> = [bounds(&d.old, &g.old), bounds(&d.new, &g.new)].into_iter().flatten().collect();
    let from = spans.iter().map(|s| s.0).min().unwrap_or(0);
    let to = spans.iter().map(|s| s.1 + 1).max().unwrap_or(0);
    let mut out: Vec<u32> = d.chars[from..to].iter().filter(|c| c.rev != Rev::Kept && !c.c.is_whitespace()).filter_map(|c| c.change).collect();
    out.sort_unstable();
    out.dedup();
    out
}

/// Ce que le relecteur a fait de chaque phrase, dans l'ordre du paragraphe.
/// Au même endroit, des phrases retirées et des phrases ajoutées sont une
/// seule réécriture ; deux ajouts qui se suivent, un seul ajout.
fn shapes(para: usize, d: &Draft, moves: &Moves, objects: &[Object], french: bool) -> Vec<(Shape, Group)> {
    let mut out: Vec<(Shape, Group)> = Vec::new();
    for g in &d.groups {
        if g.linked {
            out.push((Shape::Edited, g.clone()));
            continue;
        }
        let one = |k: usize, added: bool| -> Group {
            if added { Group { old: g.old.end..g.old.end, new: k..k + 1, linked: false } } else { Group { old: k..k + 1, new: g.new.start..g.new.start, linked: false } }
        };
        let moved = |k: usize, added: bool| moves.contains_key(&(para, k, added));
        let note = |k: usize| !french && sounds_french(&d.new.plain(&(k..k + 1), objects));
        let plain = !g.old.clone().any(|k| moved(k, false)) && !g.new.clone().any(|k| moved(k, true) || note(k));
        if plain {
            let shape = match (g.old.is_empty(), g.new.is_empty()) {
                (true, _) => Shape::Added,
                (_, true) => Shape::Removed,
                _ => Shape::Edited,
            };
            out.push((shape, g.clone()));
            continue;
        }
        // Dans l'ordre du paragraphe, chacune pour soi.
        let mut list: Vec<(usize, Shape, Group)> = Vec::new();
        for k in g.old.clone() {
            let shape = if moved(k, false) { Shape::Moved(None) } else { Shape::Removed };
            list.push((d.old.at[d.old.sentences[k].start], shape, one(k, false)));
        }
        for k in g.new.clone() {
            let shape = if moved(k, true) {
                Shape::Moved(None)
            } else if note(k) {
                Shape::Note
            } else {
                Shape::Added
            };
            list.push((d.new.at[d.new.sentences[k].start], shape, one(k, true)));
        }
        list.sort_by_key(|x| x.0);
        for (_, shape, group) in list {
            match out.last_mut() {
                Some((last, before)) if *last == shape && matches!(shape, Shape::Added | Shape::Note) && before.new.end == group.new.start => before.new.end = group.new.end,
                Some((last, before)) if *last == shape && shape == Shape::Removed && before.old.end == group.old.start => before.old.end = group.old.end,
                _ => out.push((shape, group)),
            }
        }
    }
    out
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::model::Segment;

    /// Un paragraphe écrit « gardé [-retiré-][+ajouté+] ».
    fn para(text: &str) -> Para {
        let model = crate::Docx::from_bytes(crate::new::create(crate::new::Template::Blank).unwrap()).unwrap().model().unwrap().paragraphs[0].clone();
        let mut segments = Vec::new();
        let mut rest = text;
        let mut id = 0;
        let mut push = |text: &str, rev: Option<&'static str>| {
            if !text.is_empty() {
                id += 1;
                segments.push(Segment { text: text.into(), kind: "text", rev, change: rev.map(|_| id), ..Segment::default() });
            }
        };
        while let Some(i) = rest.find("[-").into_iter().chain(rest.find("[+")).min() {
            push(&rest[..i], None);
            let (close, rev) = if rest[i..].starts_with("[-") { ("-]", "del") } else { ("+]", "ins") };
            let end = rest[i..].find(close).unwrap() + i;
            push(&rest[i + 2..end], Some(rev));
            rest = &rest[end + 2..];
        }
        push(rest, None);
        Para { segments, ..model }
    }

    pub fn model(paras: &[&str]) -> DocModel {
        let mut model = crate::Docx::from_bytes(crate::new::create(crate::new::Template::Blank).unwrap()).unwrap().model().unwrap();
        model.paragraphs = paras.iter().map(|p| Para { text: p.to_string(), ..para(p) }).collect();
        model
    }

    pub fn doc(paras: &[&str]) -> Doc {
        read(&model(paras), false)
    }

    /// Ce qu'il a fait de chaque phrase touchée.
    fn seen(paras: &[&str]) -> Vec<(Shape, String, String)> {
        let d = doc(paras);
        d.sentences.iter().filter(|s| s.shape != Shape::Same).map(|s| (s.shape, text_of(&d.units[s.old.clone()]), text_of(&s.new))).collect()
    }

    fn owned(list: &[(Shape, &str, &str)]) -> Vec<(Shape, String, String)> {
        list.iter().map(|(s, a, b)| (*s, a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn a_column_called_reference_does_not_open_the_list() {
        let mut model = model(&["Reference", "Ren 2021", "Ice melts.", "References", "Ren, S. 2021. Glacier albedo."]);
        (0..2).for_each(|k| model.paragraphs[k].cell = Some([0, k as u32, 0]));
        assert_eq!(references(&model.paragraphs), 4..5);
        model.paragraphs.truncate(3);
        assert!(references(&model.paragraphs).is_empty());
    }

    #[test]
    fn a_list_of_references_goes_by_many_titles() {
        for title in ["References", "references:", "5. References", "S5 Supplementary References", "Literature cited", "Works Cited", "References and notes", "Reference", "Reference list", "Références citées", "Références de l’article"] {
            assert!(is_list_title(title), "{title}");
        }
        for title in ["", "5.", "Works", "Cited", "Reference run", "Reference material", "References are listed below", "Supplementary methods"] {
            assert!(!is_list_title(title), "{title}");
        }
    }

    #[test]
    fn the_list_is_under_its_title_not_under_its_line_in_the_contents() {
        let mut model = model(&["Methods", "References", "Figures", "Methods", "Ice melts.", "Supplementary References", "Ren, S. 2021. Glacier albedo.", "Figures"]);
        [3, 5, 7].iter().for_each(|&k| model.paragraphs[k].heading = Some(1));
        assert_eq!(references(&model.paragraphs), 6..7);
    }

    #[test]
    fn a_word_ends_where_the_alphabet_changes() {
        let cut = |text: &str| units_in(text).into_iter().map(|u| u.text).collect::<Vec<_>>();
        assert_eq!(cut("Δelpd µm αβ R\u{302}T"), ["Δ", "elpd", " ", "µ", "m", " ", "αβ", " ", "R\u{302}T"]);
        // Collés, ils ne font qu'un mot pour qui aligne ou compte.
        let units = units_in("a Δelpd");
        assert_eq!(words_of(&units).iter().map(|w| w.0.as_str()).collect::<Vec<_>>(), ["a", "δelpd"]);
    }

    #[test]
    fn a_retouched_sentence_stays_one_edit() {
        assert_eq!(
            seen(&["Snow falls. Ice [-melts-][+thaws+] fast. Rain comes."]),
            owned(&[(Shape::Edited, "Ice melts fast.", "Ice thaws fast.")])
        );
    }

    #[test]
    fn sentences_cut_or_joined_stay_together() {
        assert_eq!(
            seen(&["Snow falls[-, and i-][+. I+]ce melts. Rain comes."]),
            owned(&[(Shape::Edited, "Snow falls, and ice melts.", "Snow falls. Ice melts.")])
        );
        assert_eq!(
            seen(&["Snow falls[-. I-][+, and i+]ce melts. Rain comes."]),
            owned(&[(Shape::Edited, "Snow falls. Ice melts.", "Snow falls, and ice melts.")])
        );
    }

    #[test]
    fn added_and_removed_sentences_stand_alone() {
        assert_eq!(
            seen(&["Snow falls. [+New one here. And another. +]Ice melts.[- It goes.-] Rain comes."]),
            owned(&[(Shape::Added, "", "New one here. And another."), (Shape::Removed, "It goes.", "")])
        );
        // Le point tapé avant le point final est celui de la phrase d'avant.
        assert_eq!(seen(&["Snow falls[+. It converges+]."]), owned(&[(Shape::Added, "", "It converges.")]));
    }

    #[test]
    fn a_sentence_written_again_replaces_the_old_one() {
        assert_eq!(
            seen(&["Snow falls. [-Old words here.-][+Something else entirely.+] Rain comes."]),
            owned(&[(Shape::Edited, "Old words here.", "Something else entirely.")])
        );
    }

    #[test]
    fn blanks_alone_are_not_an_edit() {
        assert!(seen(&["Snow [- -]falls [+ +]. Ice melts."]).is_empty());
        assert_eq!(seen(&["The glacier[- -]s melt."]), owned(&[(Shape::Edited, "The glacier s melt.", "The glaciers melt.")]));
    }

    #[test]
    fn a_moved_sentence_is_recognised_at_both_ends() {
        let d = doc(&["First one stays. [-This long sentence moves away. -]Last one stays.", "Other place.[+ This long sentence moves away.+]"]);
        let moved: Vec<usize> = (0..d.sentences.len()).filter(|&k| matches!(d.sentences[k].shape, Shape::Moved(_))).collect();
        assert_eq!(moved.len(), 2);
        assert_eq!(d.sentences[moved[0]].shape, Shape::Moved(Some(moved[1])));
        assert_eq!(d.sentences[moved[1]].shape, Shape::Moved(Some(moved[0])));
    }

    #[test]
    fn french_in_an_english_text_is_a_note() {
        assert_eq!(
            seen(&["Snow falls. [+Ici expliquer pourquoi la neige est importante pour le bilan. +]Ice melts."]),
            owned(&[(Shape::Note, "", "Ici expliquer pourquoi la neige est importante pour le bilan.")])
        );
    }

    #[test]
    fn abbreviations_and_references_do_not_end_a_sentence() {
        let d = doc(&["We follow Ren et al. (2021), e.g. in Fig. 2 (panels d,e). Next one. J. Smith agrees."]);
        let all: Vec<String> = d.sentences.iter().map(|s| text_of(&d.units[s.old.clone()])).collect();
        assert_eq!(all, ["We follow Ren et al. (2021), e.g. in Fig. 2 (panels d,e).", "Next one.", "J. Smith agrees."]);
    }

    #[test]
    fn a_caption_label_and_its_panels_stand_apart() {
        let all = |text: &str| -> Vec<String> {
            let d = doc(&[text]);
            d.sentences.iter().map(|s| text_of(&d.units[s.old.clone()])).collect()
        };
        assert_eq!(
            all("Extended Data Fig. 3 | Slopes by zone. a–c, One panel per zone. d, As in a, but for ice. See Fig. 2."),
            ["Extended Data Fig. 3 |", "Slopes by zone.", "a–c, One panel per zone.", "d, As in a, but for ice.", "See Fig. 2."]
        );
        assert_eq!(all("Table S2: Ranges. Mean values."), ["Table S2:", "Ranges.", "Mean values."]);
        assert_eq!(all("Figure 3.1. Albedo by year."), ["Figure 3.1.", "Albedo by year."]);
        // Une phrase du texte qui commence pareil n'est pas une légende.
        assert_eq!(all("Fig. 3 shows the slopes. Table 2 lists them."), ["Fig. 3 shows the slopes.", "Table 2 lists them."]);
        assert_eq!(all("Tables are useful. approx. all of them."), ["Tables are useful. approx. all of them."]);
    }

    #[test]
    fn exponents_read_alike_in_every_form() {
        let mut p = para("mass m⁻² here");
        p.segments.push(Segment { text: " and yr".into(), kind: "text", ..Segment::default() });
        p.segments.push(Segment { text: "−1".into(), kind: "text", sup: true, ..Segment::default() });
        let (chars, _) = chars_of(&p, &mut Vec::new());
        let units: Vec<(String, String)> = units_of(&chars, &[]).into_iter().filter(|(u, _)| u.kind == Kind::Math).map(|(u, _)| (u.exact, u.text)).collect();
        assert_eq!(units, [("^−2".to_string(), "⁻²".to_string()), ("^−1".to_string(), "⁻¹".to_string())]);
    }
}
