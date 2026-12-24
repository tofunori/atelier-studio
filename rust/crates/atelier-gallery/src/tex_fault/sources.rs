//! Les fichiers d'un document LaTeX, et ce qu'on y cherche : l'endroit où TeX
//! s'est arrêté, une clé, une accolade restée ouverte, un nom de commande.

use super::names::{is_formula, is_math_only};
use regex::Regex;
use std::{
    cell::{OnceCell, RefCell},
    collections::{BTreeSet, HashMap, HashSet},
    fs,
    ops::Range,
    path::{Path, PathBuf},
    rc::Rc,
    sync::LazyLock,
};

/// Au-delà, ce n'est plus un texte écrit à la main.
const MAX_BYTES: u64 = 8 * 1024 * 1024;
const MAX_FILES: usize = 400;

fn pattern(source: &str) -> Regex {
    Regex::new(source).expect("motif LaTeX")
}

/// Un mot d'un fichier : `word` commence à la colonne `from` de la ligne `line`,
/// en unités UTF-16 comme les compte l'éditeur. Vide quand seule la ligne est
/// connue.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    pub file: String,
    pub line: u32,
    pub from: u32,
    pub word: String,
}

/// Un fichier du document, avec le début de chaque ligne.
pub struct Source {
    pub name: String,
    pub text: String,
    starts: Vec<usize>,
}

impl Source {
    pub fn new(name: impl Into<String>, text: String) -> Self {
        let starts = std::iter::once(0)
            .chain(text.match_indices('\n').map(|(at, _)| at + 1))
            .collect();
        Self {
            name: name.into(),
            text,
            starts,
        }
    }

    /// Place de la ligne `number` dans le texte, sans son retour.
    pub fn line(&self, number: u32) -> Option<Range<usize>> {
        let index = (number as usize).checked_sub(1)?;
        let from = *self.starts.get(index)?;
        let to = self
            .starts
            .get(index + 1)
            .map_or(self.text.len(), |next| next - 1);
        Some(from..to)
    }

    pub fn line_of(&self, offset: usize) -> u32 {
        self.starts.partition_point(|start| *start <= offset) as u32
    }

    /// Le mot `span`, coupé à la fin de sa ligne.
    pub fn place(&self, span: Range<usize>) -> Place {
        let line = self.line_of(span.start);
        let whole = self.line(line).unwrap_or(0..self.text.len());
        let before = &self.text[whole.start..span.start];
        Place {
            file: self.name.clone(),
            line,
            from: before.encode_utf16().count() as u32,
            word: self.text[span.start..span.end.min(whole.end).max(span.start)].to_owned(),
        }
    }

    /// Seulement la ligne.
    pub fn at_line(&self, line: u32) -> Place {
        Place {
            file: self.name.clone(),
            line,
            from: 0,
            word: String::new(),
        }
    }

    pub fn is_blank(&self, line: u32) -> bool {
        self.line(line)
            .is_some_and(|span| self.text[span].trim().is_empty())
    }

    /// Dans un commentaire : `%` avant lui sur sa ligne, sauf `\%`.
    pub fn is_comment(&self, offset: usize) -> bool {
        let start = self.starts[self.line_of(offset) as usize - 1];
        percent(&self.text[start..offset]).is_some()
    }

    /// Dernière place de `found` avant `upto`, hors des commentaires.
    pub fn last(&self, found: &Regex, upto: usize) -> Option<Range<usize>> {
        let upto = self.floor(upto);
        // Le plus souvent tout près : on élargit par paliers.
        let mut reach = 4000;
        loop {
            let from = self.floor(upto.saturating_sub(reach));
            let near = found
                .captures_iter(&self.text[from..upto])
                .filter_map(|hit| hit.get(1).or_else(|| hit.get(0)))
                .map(|hit| from + hit.start()..from + hit.end())
                .filter(|span| !self.is_comment(span.start))
                .last();
            if near.is_some() || from == 0 {
                return near;
            }
            reach *= 8;
        }
    }

    /// Première place de `found` à partir de `from`, hors des commentaires.
    pub fn next(&self, found: &Regex, from: usize) -> Option<Range<usize>> {
        let from = self.floor(from);
        found
            .captures_iter(&self.text[from..])
            .filter_map(|hit| hit.get(1).or_else(|| hit.get(0)))
            .map(|hit| from + hit.start()..from + hit.end())
            .find(|span| !self.is_comment(span.start))
    }

    /// Début de caractère le plus proche avant `offset`.
    fn floor(&self, offset: usize) -> usize {
        let mut offset = offset.min(self.text.len());
        while !self.text.is_char_boundary(offset) {
            offset -= 1;
        }
        offset
    }

    /// Le dernier mot écrit avant `offset` : une commande entière, un signe
    /// seul, ou le mot autour.
    pub fn word_before(&self, offset: usize) -> Option<Range<usize>> {
        let offset = self.floor(offset);
        let read = self.text[..offset].trim_end_matches([' ', '\t', '\n', '\r']);
        let last = read.chars().next_back()?;
        let end = read.len();
        if last.is_ascii_alphabetic() {
            let start = read
                .rfind(|c: char| !c.is_ascii_alphabetic() && c != '@')
                .map_or(0, |at| {
                    at + read[at..].chars().next().map_or(1, char::len_utf8)
                });
            if read[..start].ends_with('\\') {
                return Some(start - 1..end);
            }
        }
        if read[..end - last.len_utf8()].ends_with('\\') {
            return Some(end - last.len_utf8() - 1..end);
        }
        if last.is_alphanumeric() {
            let start = read.rfind(|c: char| !c.is_alphanumeric()).map_or(0, |at| {
                at + read[at..].chars().next().map_or(1, char::len_utf8)
            });
            let rest = &self.text[end..];
            let more = rest
                .find(|c: char| !c.is_alphanumeric())
                .unwrap_or(rest.len());
            return Some(start..end + more);
        }
        Some(end - last.len_utf8()..end)
    }

    /// Où TeX s'est arrêté sur la ligne `line`, d'après ce qu'il en avait lu.
    /// Un début trop long s'écrit `...la fin seulement`.
    pub fn stopped_at(&self, line: u32, read: &str) -> Option<usize> {
        let span = self.line(line)?;
        let text = &self.text[span.clone()];
        // Il compte en octets : une lettre accentuée peut être coupée.
        let read = read.trim_end_matches('\u{fffd}').trim_end();
        let Some(tail) = read.strip_prefix("...") else {
            return text.starts_with(read).then(|| span.start + read.len());
        };
        let tail = tail.trim_start_matches('\u{fffd}');
        (!tail.is_empty())
            .then(|| text.find(tail).map(|at| span.start + at + tail.len()))
            .flatten()
    }

    /// Où finit, avant `upto`, le texte `read` que TeX tenait déjà en mémoire
    /// (une note, une légende, une rangée) : il l'écrit avec d'autres blancs,
    /// et ses propres commandes devant ; BibTeX change les majuscules.
    pub fn held_until(&self, upto: usize, read: &str) -> Option<usize> {
        let wanted: Vec<char> = read
            .chars()
            .rev()
            .filter(|c| !c.is_whitespace())
            .take(80)
            .collect();
        let word = wanted
            .iter()
            .take_while(|c| c.is_ascii_alphabetic())
            .count();
        let least = if wanted.get(word) == Some(&'\\') {
            word + 1
        } else {
            1
        };
        let upto = self.floor(upto);
        let from = self.floor(upto.saturating_sub(40_000));
        let mut best: Option<(usize, usize)> = None;
        for (at, first) in self.text[from..upto].char_indices().rev() {
            if !wanted
                .first()
                .is_some_and(|last| last.eq_ignore_ascii_case(&first))
            {
                continue;
            }
            let end = from + at + first.len_utf8();
            let same = self.text[..end]
                .chars()
                .rev()
                .filter(|c| !c.is_whitespace())
                .zip(&wanted)
                .take_while(|(mine, theirs)| mine.eq_ignore_ascii_case(theirs))
                .count();
            if same >= least
                && best.is_none_or(|(longest, _)| same > longest)
                && !self.is_comment(end - 1)
            {
                best = Some((same, end));
            }
        }
        best.map(|(_, end)| end)
    }

    /// Nombre de signes de `swallowed` qui suivent `from`, aux blancs, aux
    /// commentaires et aux fins de paragraphe (`\par`) près.
    fn follows(&self, from: usize, swallowed: &str) -> usize {
        let mut mine = self.text[from..].char_indices().peekable();
        let mut theirs = swallowed.char_indices();
        let mut escaped = false;
        let mut same = 0;
        while let Some((at, wanted)) = theirs.next() {
            if wanted.is_whitespace() {
                continue;
            }
            let rest = &swallowed[at..];
            if rest.starts_with("\\ETC.") {
                break;
            }
            if rest.starts_with("\\par")
                && !rest[4..].starts_with(|c: char| c.is_ascii_alphabetic())
            {
                theirs.nth(2);
                continue;
            }
            let next = loop {
                match mine.next() {
                    Some((_, '%')) if !escaped => {
                        while mine.next_if(|(_, c)| *c != '\n').is_some() {}
                    }
                    Some((_, c)) if c.is_whitespace() => escaped = false,
                    other => break other,
                }
            };
            match next {
                Some((_, c)) if c == wanted => {
                    escaped = c == '\\' && !escaped;
                    same += 1;
                }
                _ => break,
            }
        }
        same
    }

    /// L'accolade dont l'argument a avalé `swallowed`, et la ressemblance.
    pub fn swallowing(&self, swallowed: &str) -> Option<(usize, usize)> {
        self.text
            .match_indices('{')
            .map(|(at, _)| (at, self.follows(at + 1, swallowed)))
            .filter(|(at, same)| *same > 0 && !self.is_comment(*at))
            .max_by_key(|(at, same)| (*same, std::cmp::Reverse(*at)))
    }

    /// La commande à laquelle appartient l'accolade `brace` : `\textbf{`,
    /// `\caption[court]{`, `_{`. Seule, l'accolade.
    pub fn owner(&self, brace: usize) -> Range<usize> {
        static COMMAND: LazyLock<Regex> = LazyLock::new(|| {
            pattern(r"(?:\\[A-Za-z@]+\*?|[_^])\s*(?:\[[^\[\]]*\]\s*|\{[^{}]*\}\s*)*$")
        });
        let from = self.floor(brace.saturating_sub(400));
        let start = COMMAND
            .find(&self.text[from..brace])
            .map_or(brace, |found| from + found.start());
        start..brace + 1
    }

    /// Accolades encore ouvertes entre `from` et `to`.
    pub fn open_braces(&self, from: usize, to: usize) -> Vec<usize> {
        let mut open = Vec::new();
        self.scan(from, to, |at, token| match token {
            "{" => open.push(at),
            "}" => {
                open.pop();
            }
            _ => {}
        });
        open
    }

    /// Commandes et signes de `from` à `to`, hors des commentaires.
    pub fn scan(&self, from: usize, to: usize, mut each: impl FnMut(usize, &str)) {
        static TOKEN: LazyLock<Regex> =
            LazyLock::new(|| pattern(r"\\(?:[A-Za-z@]+|(?s:.))|%[^\n]*|\$\$?|[{}]"));
        let (from, to) = (self.floor(from), self.floor(to));
        for token in TOKEN.find_iter(&self.text[from..to.max(from)]) {
            if !token.as_str().starts_with('%') {
                each(from + token.start(), token.as_str());
            }
        }
    }

    /// Lit le texte de `from` à `to` comme TeX : ce qui y est écrit hors d'une
    /// formule et n'y a pas sa place, et la formule restée ouverte.
    pub fn formulas(&self, from: usize, to: usize) -> Formulas {
        let mut read = Formulas::default();
        // `Some` : une formule, et ce qui l'ouvre. `None` : du texte.
        let mut open: Vec<Level> = Vec::new();
        let mut at = from;
        while at < to {
            let rest = &self.text[at..to];
            let sign = rest.chars().next().expect("un signe");
            let start = at;
            at += sign.len_utf8();
            let formula = open.iter().rev().find_map(|level| level.formula.clone());
            let formula = formula.filter(|_| !open.last().is_some_and(|level| level.text));
            match sign {
                '%' => at += rest.find('\n').unwrap_or(rest.len()) - 1,
                '{' => open.push(Level::group(start, formula)),
                '}' if open.last().is_some_and(|level| level.brace) => {
                    open.pop();
                }
                '$' => {
                    let twice = rest.starts_with("$$");
                    at += usize::from(twice);
                    let Some(opener) = formula else {
                        open.push(Level::formula(start..at));
                        continue;
                    };
                    // `$x vaut $y$` : celui-ci en ouvre une autre.
                    if !twice && self.opens(start) && read.unclosed.is_none() {
                        read.unclosed = Some(opener);
                    }
                    while let Some(level) = open.pop() {
                        if !level.brace {
                            break;
                        }
                        // `$x_{ab$` : l'accolade ne sort pas de sa formule.
                        read.brace.get_or_insert(level.at);
                    }
                }
                '_' | '^' if formula.is_none() => {
                    read.stray.get_or_insert(start..at);
                }
                '\\' => {
                    let name = rest[1..]
                        .bytes()
                        .take_while(u8::is_ascii_alphabetic)
                        .count();
                    if name == 0 {
                        let escaped = rest[1..].chars().next();
                        at += escaped.map_or(0, char::len_utf8);
                        match escaped {
                            Some('(' | '[') => open.push(Level::formula(start..at)),
                            Some(')' | ']') => {
                                open.pop_if(|level| !level.brace);
                            }
                            _ => {}
                        }
                        continue;
                    }
                    at += name;
                    let name = &rest[1..=name];
                    let argument = &self.text[at..to];
                    match name {
                        "begin" | "end" => {
                            let Some(environment) = braced(argument) else {
                                continue;
                            };
                            at += environment.end;
                            if is_formula(&argument[environment.start + 1..environment.end - 1]) {
                                if name == "begin" {
                                    open.push(Level::formula(start..at));
                                } else {
                                    open.pop_if(|level| !level.brace);
                                }
                            }
                        }
                        "ensuremath" => {
                            if let Some(brace) = argument
                                .find('{')
                                .filter(|brace| argument[..*brace].trim().is_empty())
                            {
                                at += brace + 1;
                                open.push(Level {
                                    brace: true,
                                    at: at - 1,
                                    ..Level::formula(start..at)
                                });
                            }
                        }
                        "text" | "textrm" | "textbf" | "textit" | "textnormal" | "mbox"
                        | "hbox" | "intertext" | "tag" | "label"
                            if formula.is_some() =>
                        {
                            if let Some(brace) = argument
                                .find('{')
                                .filter(|brace| argument[..*brace].trim().is_empty())
                            {
                                at += brace + 1;
                                open.push(Level {
                                    text: true,
                                    ..Level::group(at - 1, None)
                                });
                            }
                        }
                        "verb" => {
                            let mark = argument.chars().next().unwrap_or(' ');
                            at += argument
                                .get(mark.len_utf8()..)
                                .and_then(|text| text.find(mark))
                                .map_or(0, |end| end + 2 * mark.len_utf8());
                        }
                        "newcommand"
                        | "renewcommand"
                        | "providecommand"
                        | "DeclareRobustCommand"
                        | "def" => {
                            let body = argument
                                .find('{')
                                .map_or(argument, |brace| &argument[brace..]);
                            at += argument.len() - body.len() + skipped(body);
                            at += braced(&self.text[at..to])
                                .filter(|_| name != "def")
                                .map_or(0, |body| body.end);
                        }
                        _ if takes_a_name(name) => at += skipped(argument),
                        _ if formula.is_none() && is_math_only(name) => {
                            read.stray.get_or_insert(start..at);
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        read.open = open.into_iter().rev().find_map(|level| level.formula);
        read
    }

    /// Un `$` collé à ce qui le suit, pas à ce qui le précède : il ouvre.
    fn opens(&self, dollar: usize) -> bool {
        let before = self.text[..dollar].chars().next_back();
        let after = self.text[dollar + 1..].chars().next();
        before.is_none_or(|c| c.is_whitespace() || matches!(c, '(' | '[' | '~'))
            && after.is_some_and(|c| c.is_alphanumeric() || matches!(c, '\\' | '-' | '('))
    }

    /// Début du paragraphe de `offset` : après la dernière ligne vide, ou le
    /// début du document. Dans une bibliographie, celui du champ : une clé a
    /// droit à ses `_`.
    pub fn paragraph(&self, offset: usize) -> usize {
        if self.name.ends_with(".bib") {
            return self.text[..self.floor(offset)]
                .rfind('=')
                .map_or(0, |at| at + 1);
        }
        let mut line = self.line_of(offset);
        // Arrêté sur la ligne vide qui le termine.
        if self.is_blank(line) && line > 1 {
            line -= 1;
        }
        while line > 1 && !self.is_blank(line - 1) {
            line -= 1;
        }
        let start = self.starts[line as usize - 1];
        const BEGIN: &str = "\\begin{document}";
        let text = &self.text[start..self.floor(offset).max(start)];
        text.rfind(BEGIN)
            .map_or(start, |at| start + at + BEGIN.len())
    }
}

/// Ce qu'on trouve en lisant un paragraphe comme TeX.
#[derive(Default)]
pub struct Formulas {
    /// Premier `_`, `^` ou commande de formule écrit dans le texte.
    pub stray: Option<Range<usize>>,
    /// Ce qui ouvre la formule où la lecture s'arrête.
    pub open: Option<Range<usize>>,
    /// Le `$` qu'un autre a suivi sans le refermer.
    pub unclosed: Option<Range<usize>>,
    /// L'accolade encore ouverte à la fin de sa formule.
    pub brace: Option<usize>,
}

/// Un groupe ou une formule en cours de lecture.
struct Level {
    at: usize,
    /// Ouvert par `{`.
    brace: bool,
    /// Du texte dans une formule : `\text{…}`.
    text: bool,
    formula: Option<Range<usize>>,
}

impl Level {
    fn group(at: usize, formula: Option<Range<usize>>) -> Self {
        Self {
            at,
            brace: true,
            text: false,
            formula,
        }
    }

    fn formula(opener: Range<usize>) -> Self {
        Self {
            at: opener.start,
            brace: false,
            text: false,
            formula: Some(opener),
        }
    }
}

/// Commandes dont l'argument est un nom, une adresse ou une longueur : ses `_`
/// ne sont pas du texte.
fn takes_a_name(command: &str) -> bool {
    matches!(
        command,
        "label"
            | "ref"
            | "eqref"
            | "pageref"
            | "autoref"
            | "nameref"
            | "url"
            | "href"
            | "nolinkurl"
            | "path"
            | "input"
            | "include"
            | "subfile"
            | "includegraphics"
            | "bibliography"
            | "bibliographystyle"
            | "usepackage"
            | "hypersetup"
            | "vspace"
            | "hspace"
            | "lstinputlisting"
            | "gls"
            | "todo"
    ) || command.contains("cite")
        || command.ends_with("cref")
        || command.ends_with("Cref")
}

/// Place de `{…}` au début de `text`, accolades comprises.
pub fn braced(text: &str) -> Option<Range<usize>> {
    let start = text.len() - text.trim_start().len();
    let mut depth = 0usize;
    for (at, c) in text[start..].char_indices() {
        match c {
            '{' => depth += 1,
            '}' => depth = depth.checked_sub(1)?,
            _ => {}
        }
        if depth == 0 {
            return (at > 0).then(|| start..start + at + 1);
        }
    }
    None
}

/// Longueur de `*[…]{…}` au début de `text`.
fn skipped(text: &str) -> usize {
    let mut at = usize::from(text.starts_with('*'));
    while let Some(close) = text[at..].strip_prefix('[').and_then(|rest| rest.find(']')) {
        at += close + 2;
    }
    at + braced(&text[at..]).map_or(0, |span| span.end)
}

/// Place du `%` qui ouvre un commentaire.
fn percent(line: &str) -> Option<usize> {
    let mut escaped = false;
    line.char_indices().find_map(|(at, c)| {
        let comment = c == '%' && !escaped;
        escaped = c == '\\' && !escaped;
        comment.then_some(at)
    })
}

/// Fichiers écrits par LaTeX lui-même.
fn is_generated(name: &str) -> bool {
    let kind = Path::new(name).extension().and_then(|kind| kind.to_str());
    matches!(
        kind,
        Some("aux" | "bbl" | "toc" | "lof" | "lot" | "out" | "ind" | "gls" | "glo" | "nav" | "snm")
    )
}

/// Les fichiers du document : ceux que TeX a ouverts, et ceux qu'il demande.
pub struct Sources<'a> {
    pub dir: &'a Path,
    root: String,
    /// Noms écrits dans le journal, dans l'ordre où TeX les a ouverts.
    opened: Vec<String>,
    read: RefCell<HashMap<String, Option<Rc<Source>>>>,
    chapters: OnceCell<Vec<Rc<Source>>>,
}

impl<'a> Sources<'a> {
    pub fn new(root: &Path, dir: &'a Path, opened: Vec<String>) -> Self {
        let name = root.file_name().unwrap_or_default().to_string_lossy();
        Self {
            dir,
            root: format!("./{name}"),
            opened,
            read: RefCell::new(HashMap::new()),
            chapters: OnceCell::new(),
        }
    }

    pub fn get(&self, name: &str) -> Option<Rc<Source>> {
        let key = self.plain_name(name);
        if let Some(known) = self.read.borrow().get(&key) {
            return known.clone();
        }
        let path = self.dir.join(&key);
        let source = fs::metadata(&path)
            .ok()
            .filter(|meta| meta.is_file() && meta.len() <= MAX_BYTES)
            .and_then(|_| fs::read(&path).ok())
            .map(|bytes| {
                Rc::new(Source::new(
                    key.clone(),
                    String::from_utf8_lossy(&bytes).into_owned(),
                ))
            });
        self.read.borrow_mut().insert(key, source.clone());
        source
    }

    /// `chapitres/un.tex`, `./chapitres/un.tex` et son chemin entier : un seul
    /// fichier, un seul nom.
    fn plain_name(&self, name: &str) -> String {
        let inside = Path::new(name).strip_prefix(self.dir).ok();
        let name = inside.map_or_else(
            || name.to_string(),
            |path| path.to_string_lossy().into_owned(),
        );
        if name.starts_with("./") || name.starts_with("../") || name.starts_with('/') {
            return name;
        }
        format!("./{name}")
    }

    pub fn is_mine(&self, name: &str) -> bool {
        !self.plain_name(name).starts_with('/') && !is_generated(name)
    }

    /// Les textes de l'auteur, le document principal d'abord.
    pub fn chapters(&self) -> &[Rc<Source>] {
        self.chapters.get_or_init(|| {
            static CALL: LazyLock<Regex> = LazyLock::new(|| {
                pattern(r"\\(input|include|subfile|subfileinclude|InputIfFileExists|usepackage|RequirePackage|documentclass|LoadClass)\*?\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}")
            });
            let mut chapters: Vec<Rc<Source>> = Vec::new();
            let mut seen = HashSet::new();
            let mut waiting: Vec<String> = self
                .opened
                .iter()
                .rev()
                .filter(|name| self.is_mine(name))
                .cloned()
                .chain([self.root.clone()])
                .collect();
            while let Some(name) = waiting.pop() {
                if chapters.len() >= MAX_FILES || !seen.insert(self.plain_name(&name)) {
                    continue;
                }
                let Some(source) = self.get(&name) else { continue };
                let asked: Vec<String> = CALL
                    .captures_iter(&source.text)
                    .filter(|call| !source.is_comment(call.get(0).map_or(0, |all| all.start())))
                    .flat_map(|call| {
                        let kind = match &call[1] {
                            "usepackage" | "RequirePackage" => "sty",
                            "documentclass" | "LoadClass" => "cls",
                            _ => "tex",
                        };
                        call[2]
                            .split(',')
                            .map(|name| format!("{}.{kind}", name.trim().trim_end_matches(".tex")))
                            .collect::<Vec<_>>()
                    })
                    .filter(|name| self.dir.join(name).is_file())
                    .collect();
                waiting.extend(asked.into_iter().rev());
                chapters.push(source);
            }
            chapters
        })
    }

    /// Paquet ou classe chargé par le document, ou par un autre paquet.
    pub fn loads(&self, package: &str) -> bool {
        self.opened.iter().any(|name| {
            let path = Path::new(name);
            path.file_stem().is_some_and(|stem| stem == package)
                && path
                    .extension()
                    .is_some_and(|kind| kind == "sty" || kind == "cls")
        }) || self.asked(package).is_some()
    }

    /// Où le document demande ce paquet ou cette classe.
    pub fn asked(&self, package: &str) -> Option<Place> {
        static CALL: LazyLock<Regex> = LazyLock::new(|| {
            pattern(
                r"\\(?:usepackage|RequirePackage|documentclass|LoadClass)\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}",
            )
        });
        let mut place = None;
        self.each(&CALL, |source, names, span| {
            let mut at = span.start;
            for name in names.split(',') {
                if name.trim() == package {
                    let start = at + (name.len() - name.trim_start().len());
                    place.get_or_insert_with(|| source.place(start..start + package.len()));
                }
                at += name.len() + 1;
            }
        });
        place
    }

    /// Ce que fait `\name`, quand un fichier de l'auteur la crée.
    pub fn definition(&self, name: &str) -> Option<(Rc<Source>, Range<usize>)> {
        let found = pattern(&format!(
            r"\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:New|Renew)DocumentCommand|[gex]?def)\*?\s*\{{?\s*\\{}\s*\}}?",
            regex::escape(name)
        ));
        self.chapters().iter().find_map(|source| {
            let call = found
                .find(&source.text)
                .filter(|call| !source.is_comment(call.start()))?;
            let after = &source.text[call.end()..];
            let mut at = call.end() + skipped(after);
            // `\NewDocumentCommand{\x}{m}{…}`, `\newcommand{\x}[1][a]{…}` : le
            // dernier groupe est le corps.
            while let Some(more) =
                braced(&source.text[at..]).filter(|_| call.as_str().contains("Document"))
            {
                at += more.end;
            }
            Some((source.clone(), call.end()..at))
        })
    }

    /// Chaque `\commande{nom}` du document : le nom et sa place.
    pub fn each(&self, call: &Regex, mut found: impl FnMut(&Rc<Source>, &str, Range<usize>)) {
        for source in self.chapters() {
            for hit in call
                .captures_iter(&source.text)
                .filter_map(|hit| hit.get(1))
            {
                if !source.is_comment(hit.start()) {
                    found(source, hit.as_str(), hit.range());
                }
            }
        }
    }

    pub fn labels(&self) -> BTreeSet<String> {
        static LABEL: LazyLock<Regex> =
            LazyLock::new(|| pattern(r"\\label\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}"));
        let mut labels = BTreeSet::new();
        self.each(&LABEL, |_, name, _| {
            labels.insert(name.trim().to_string());
        });
        labels
    }

    /// Fichiers `.bib` nommés par le document, avec la place de leur nom.
    pub fn bibliographies(&self) -> Vec<(String, Place)> {
        static CALL: LazyLock<Regex> = LazyLock::new(|| {
            pattern(
                r"\\(?:bibliography|addbibresource|addglobalbib|addsectionbib)\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}",
            )
        });
        let mut files = Vec::new();
        self.each(&CALL, |source, names, span| {
            let mut at = span.start;
            for name in names.split(',') {
                let start = at + (name.len() - name.trim_start().len());
                let plain = name.trim();
                let file = format!("{}.bib", plain.trim_end_matches(".bib"));
                files.push((file, source.place(start..start + plain.len())));
                at += name.len() + 1;
            }
        });
        files
    }

    /// Clés de la bibliographie, avec la place de chacune.
    pub fn references(&self) -> Vec<(String, Rc<Source>, Range<usize>)> {
        static ENTRY: LazyLock<Regex> =
            LazyLock::new(|| pattern(r"(?m)^\s*@\s*([A-Za-z]+)\s*[{(]\s*([^,\s}]+)\s*,"));
        static ITEM: LazyLock<Regex> =
            LazyLock::new(|| pattern(r"\\bibitem\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}"));
        let mut keys = Vec::new();
        for source in self
            .bibliographies()
            .iter()
            .filter_map(|(file, _)| self.get(file))
        {
            for entry in ENTRY.captures_iter(&source.text) {
                if !matches!(
                    entry[1].to_ascii_lowercase().as_str(),
                    "string" | "comment" | "preamble"
                ) {
                    let key = entry.get(2).expect("clé");
                    keys.push((key.as_str().to_string(), source.clone(), key.range()));
                }
            }
        }
        self.each(&ITEM, |source, key, span| {
            keys.push((key.to_string(), source.clone(), span))
        });
        keys
    }

    /// Ce que cite la ligne `line` de `bbl`, le fichier que BibTeX écrit : la
    /// faute est dans la bibliographie de l'auteur.
    pub fn behind(&self, bbl: &str, line: u32, read: &str) -> Option<(Rc<Source>, usize)> {
        static ITEM: LazyLock<Regex> = LazyLock::new(|| {
            pattern(r"\\(?:bibitem\s*(?:\[(?:[^\[\]]|\{[^{}]*\})*\]\s*)?|entry)\{([^{}]+)\}")
        });
        let written = self.get(bbl)?;
        let item = written.last(&ITEM, written.line(line)?.end)?;
        let key = &written.text[item];
        let (_, source, at) = self
            .references()
            .into_iter()
            .find(|(name, ..)| name == key)?;
        let end = source.text[at.end..]
            .find("\n@")
            .map_or(source.text.len(), |next| at.end + next);
        let stop = source.held_until(end, read).filter(|stop| *stop > at.end)?;
        Some((source, stop))
    }

    /// Fichiers du dossier de ces genres-là, relatifs à lui.
    pub fn listing(&self, kinds: &[&str]) -> Vec<String> {
        const MAX_ENTRIES: usize = 6000;
        let mut files = Vec::new();
        let mut folders = vec![(self.dir.to_path_buf(), 0)];
        let mut entries = 0;
        while let Some((folder, depth)) = folders.pop() {
            for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
                entries += 1;
                let path = entry.path();
                if entries > MAX_ENTRIES || entry.file_name().to_string_lossy().starts_with('.') {
                    continue;
                }
                if path.is_dir() {
                    if depth < 5 && entry.file_name() != "node_modules" {
                        folders.push((path, depth + 1));
                    }
                    continue;
                }
                let kind = path
                    .extension()
                    .and_then(|kind| kind.to_str())
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                if kinds.contains(&kind.as_str())
                    && let Ok(name) = path.strip_prefix(self.dir)
                {
                    files.push(name.to_string_lossy().into_owned());
                }
            }
        }
        files.sort();
        files
    }

    /// Commandes et environnements que créent les fichiers du document, puis
    /// ceux de ses paquets et de LaTeX.
    pub fn defined(&self, mine: bool) -> (BTreeSet<String>, BTreeSet<String>) {
        static COMMAND: LazyLock<Regex> = LazyLock::new(|| {
            pattern(concat!(
                r"\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:New|Provide|Declare)(?:Expandable)?DocumentCommand",
                r"|DeclareMathOperator|DeclareSIUnit|DeclareSIPrefix|DeclareSIPower|DeclareSIQualifier|DeclareBinary\w+|newlength|newsavebox|let|[gex]?def|mathchardef|chardef",
                r"|DeclareMath(?:Symbol|Accent|Delimiter|Radical|Alphabet)|DeclareText(?:Symbol|Accent|Command|FontCommand)(?:Default)?|DeclareOldFontCommand|DeclareCiteCommand)",
                r"\*?\s*\{?\s*\\([A-Za-z@_:]+)"
            ))
        });
        static ENVIRONMENT: LazyLock<Regex> = LazyLock::new(|| {
            pattern(
                r"\\(?:newenvironment|newtheorem|(?:New|Provide|Declare)DocumentEnvironment|newtcolorbox|newtcbtheorem|lstnewenvironment|newfloat)\*?\s*(?:\[[^\]]*\]\s*)?\{([A-Za-z]+\*?)\}",
            )
        });
        let (mut commands, mut environments) = (BTreeSet::new(), BTreeSet::new());
        let mut take = |text: &str| {
            let public = |name: &&str| name.bytes().all(|b| b.is_ascii_alphabetic());
            commands.extend(
                COMMAND
                    .captures_iter(text)
                    .filter_map(|c| c.get(1))
                    .map(|c| c.as_str())
                    .filter(public)
                    .map(str::to_string),
            );
            environments.extend(
                ENVIRONMENT
                    .captures_iter(text)
                    .filter_map(|c| c.get(1))
                    .map(|c| c.as_str().to_string()),
            );
        };
        if mine {
            self.chapters().iter().for_each(|source| take(&source.text));
            return (commands, environments);
        }
        let packages: Vec<PathBuf> = self
            .opened
            .iter()
            .filter(|name| name.starts_with('/'))
            .map(PathBuf::from)
            .collect();
        let kernel = packages.iter().find_map(|path| {
            let whole = path.to_str()?;
            let at = whole.find("/tex/latex/")?;
            Some(Path::new(&whole[..at]).join("tex/latex/base"))
        });
        let kernel = kernel
            .into_iter()
            .flat_map(|base| [base.join("latex.ltx"), base.join("fontmath.ltx")]);
        for path in packages.into_iter().chain(kernel) {
            if fs::metadata(&path).is_ok_and(|meta| meta.is_file() && meta.len() <= MAX_BYTES)
                && let Ok(bytes) = fs::read(&path)
            {
                take(&String::from_utf8_lossy(&bytes));
            }
        }
        (commands, environments)
    }
}
