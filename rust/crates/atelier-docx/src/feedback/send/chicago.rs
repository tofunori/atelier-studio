//! Une référence composée depuis sa fiche, à la façon de Chicago (auteur et
//! date) : c'est ainsi que Pandoc écrit la liste d'un .docx quand rien
//! d'autre ne lui est demandé.

use crate::feedback::bib::{Name, Reference, plain, printed};
use crate::paste::RunIn;
use std::ops::Range;

/// Une façon de composer la liste.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Edition {
    /// Au-delà de tant d'auteurs, « et al. »…
    most: usize,
    /// … après tant d'entre eux.
    first: usize,
    /// La 17e édition : le lieu devant l'éditeur, « In » devant des actes,
    /// entre guillemets tout ce qui n'est pas un livre.
    pub older: bool,
    /// Majuscule aux mots des titres.
    pub titled: bool,
}

pub(super) const EDITIONS: [Edition; 4] = [
    Edition { most: 6, first: 3, older: false, titled: true },
    Edition { most: 10, first: 7, older: true, titled: true },
    Edition { most: 6, first: 3, older: false, titled: false },
    Edition { most: 10, first: 7, older: true, titled: false },
];

/// Ce qu'on écrit, du premier au dernier signe.
#[derive(Default)]
struct Line(Vec<RunIn>);

impl Line {
    fn add(&mut self, run: RunIn) {
        match self.0.last_mut() {
            Some(last) if last.latex.is_none() && run.latex.is_none() && (last.i, last.sup, last.sub) == (run.i, run.sup, run.sub) => last.text.push_str(&run.text),
            _ if run.is_blank() => {}
            _ => self.0.push(run),
        }
    }

    fn text(&mut self, text: &str) {
        self.add(RunIn { text: text.into(), ..RunIn::default() });
    }

    /// Un champ, en italique si `slanted` : ce qui l'était déjà se redresse.
    fn field(&mut self, field: Vec<(RunIn, bool)>, slanted: bool) {
        for (run, _) in field {
            self.add(RunIn { i: run.i != slanted, ..run });
        }
    }

    /// Finit une phrase : « ? » et « . » se suffisent.
    fn stop(&mut self) {
        if !self.0.last().is_some_and(|r| r.text.trim_end_matches(['”', '’']).ends_with(['.', '?', '!'])) {
            self.text(".");
        }
    }
}

impl Edition {
    /// Cette référence ; `year` : son année et sa lettre ; `again` : ses
    /// auteurs sont ceux de la référence d'avant.
    pub fn write(&self, r: &Reference, year: &str, again: bool) -> Vec<RunIn> {
        let mut out = Line::default();
        let names = if again { "———".into() } else { self.authors(r) };
        let year = if year.is_empty() { r.dated() } else { year.into() };
        // Sans auteur, le titre passe devant l'année.
        let named = !names.is_empty();
        if named {
            out.text(&names);
            out.stop();
            out.text(&format!(" {year}"));
            out.stop();
            out.text(" ");
        }
        let chapter = matches!(r.kind.as_str(), "incollection" | "inbook");
        let journal = r.first(&["journal", "journaltitle"]).filter(|_| matches!(r.kind.as_str(), "article" | "periodical"));
        let book = r.field("booktitle").filter(|_| chapter || matches!(r.kind.as_str(), "inproceedings" | "conference"));
        // Des actes en volumes se citent comme une revue.
        let serial = book.is_some() && !chapter && !self.older && r.field("volume").is_some();
        let thesis = matches!(r.kind.as_str(), "phdthesis" | "mastersthesis" | "thesis");
        let whole = matches!(r.kind.as_str(), "book" | "inbook" | "proceedings" | "collection" | "manual" | "booklet") || !self.older;
        let title = self.title(r.field("title").unwrap_or_default(), r.field("subtitle"));
        if journal.is_none() && book.is_none() && !thesis && whole {
            out.field(title, true);
            out.stop();
        } else {
            out.text("“");
            // Des guillemets dans des guillemets.
            out.field(title.into_iter().map(|(r, own)| (RunIn { text: r.text.replace('“', "‘").replace('”', "’"), ..r }, own)).collect(), false);
            out.stop();
            out.text("”");
        }
        if !named {
            out.text(&format!(" {year}"));
            out.stop();
        }
        let (volume, number) = (r.field("volume").map(span), r.first(&["number", "issue"]).map(span));
        let pages = r.first(&["pages", "eid", "article-number"]).map(|p| self.pages(&plain(&printed(p))));
        if let Some(journal) = journal {
            out.text(" ");
            out.field(self.name(journal), true);
            match (&volume, &number) {
                (Some(v), Some(n)) => out.text(&format!(" {v} ({n})")),
                (Some(v), None) => out.text(&format!(" {v}")),
                (None, Some(n)) => out.text(&format!(", no. {n}")),
                (None, None) => {}
            }
            if let Some(p) = pages {
                out.text(&format!("{} {p}", if volume.is_some() || number.is_some() { ":" } else { "," }));
            }
            out.stop();
        } else if let Some(book) = book {
            out.text(if chapter || self.older { " In " } else { " " });
            out.field(self.title(book, None), true);
            let editors = r.names("editor").0;
            if !editors.is_empty() {
                out.text(&format!(", edited by {}", listed(editors.iter().map(straight).collect(), false)));
            }
            match (volume, pages.filter(|_| !chapter || self.older)) {
                (Some(v), Some(p)) if serial => out.text(&format!(" {v}: {p}")),
                (Some(v), Some(p)) => out.text(&format!(", {v}:{p}")),
                (None, Some(p)) => out.text(&format!(", {p}")),
                _ => {}
            }
            out.stop();
        }
        let link = r.doi().map(|d| format!("https://doi.org/{d}")).or_else(|| r.url());
        if journal.is_none() && !serial {
            self.issue(r, thesis, link.is_some(), &mut out);
        }
        if let Some(link) = link {
            out.text(&format!(" {link}."));
        }
        out.0
    }

    /// Édition, genre, éditeur ; `linked` : l'adresse se dit après.
    fn issue(&self, r: &Reference, thesis: bool, linked: bool, out: &mut Line) {
        let text = |field: &str| r.field(field).map(|v| plain(&printed(v))).filter(|v| !v.is_empty() && !(linked && v.contains("http")));
        if let Some(edition) = text("edition") {
            out.text(&format!(" {}", ordinal(&edition)));
            out.stop();
        }
        if matches!(r.kind.as_str(), "book" | "collection") {
            let volume = text("volume").map(|v| format!("Vol. {v}"));
            let series = text("series").map(|s| [s, text("number").unwrap_or_default()].join(" ").trim().to_string());
            for part in [volume, series].into_iter().flatten() {
                out.text(&format!(" {part}"));
                out.stop();
            }
        }
        if let Some(version) = text("version") {
            out.text(&format!(" Version {version}."));
        }
        let genre = match r.kind.as_str() {
            "phdthesis" => Some(text("type").unwrap_or("PhD diss.".into())),
            "mastersthesis" => Some(text("type").unwrap_or("Master’s thesis".into())),
            "techreport" => text("type").or_else(|| text("number").map(|_| String::new())),
            _ => text("type"),
        };
        if let Some(genre) = genre {
            let genre = if genre.eq_ignore_ascii_case("technical report") { "Technical report".into() } else { genre };
            let named = [genre, text("number").unwrap_or_default()].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join(" ");
            out.text(&format!(" {named}"));
            out.text(if thesis { "," } else { "" });
            if !thesis {
                out.stop();
            }
        }
        let publisher = ["publisher", "howpublished", "institution", "school", "organization"].iter().find_map(|f| text(f));
        let place = text("address").or_else(|| text("location")).filter(|_| self.older);
        if let Some(publisher) = [place, publisher].into_iter().flatten().reduce(|a, b| format!("{a}: {b}")) {
            out.text(&format!(" {publisher}"));
            out.stop();
        }
    }

    pub fn authors(&self, r: &Reference) -> String {
        let (mut names, mut more) = r.names("author");
        let edited = names.is_empty();
        if edited {
            (names, more) = r.names("editor");
        }
        if more || names.len() > self.most {
            names.truncate(self.first);
            more = true;
        }
        // « Roy, Camille, and Alex Martin », mais « Service A and Service B ».
        let inverted = names.first().is_some_and(|n| !n.given.is_empty());
        let mut all: Vec<String> = names.iter().map(straight).collect();
        if let (Some(first), Some(name)) = (all.first_mut(), names.first()) {
            *first = turned(name, self.older);
        }
        let many = all.len() > 1 || more;
        let mut out = if more { format!("{}, et al.", all.join(", ")) } else { listed(all, inverted || self.older) };
        if edited && !out.is_empty() {
            out.push_str(if many { ", eds." } else { ", ed." });
        }
        out
    }

    /// Des pages comme Chicago les abrège : « 1123–1131 » devient « 1123–31 »,
    /// « 101–108 » « 101–8 ».
    fn pages(&self, pages: &str) -> String {
        let digits = |t: &str| !t.is_empty() && t.chars().all(|c| c.is_ascii_digit());
        let range = |part: &str| -> Option<String> {
            let (a, b) = part.split_once(['–', '-'])?;
            let (a, b) = (a.trim(), b.trim());
            if !digits(a) || !digits(b) {
                return None;
            }
            let same = a.bytes().zip(b.bytes()).take_while(|(x, y)| x == y).count();
            let apart = a.bytes().zip(b.bytes()).filter(|(x, y)| x != y).count();
            let whole = a.len() != b.len() || a.len() < 3 || a.ends_with("00") || (self.older && b.len() == 4 && apart > 2);
            let least = if a.len() > 1 && a.as_bytes()[a.len() - 2] == b'0' { 1 } else { 2 };
            Some(format!("{a}–{}", if whole { b } else { &b[same.min(b.len() - least)..] }))
        };
        pages.split(',').map(|p| range(p).unwrap_or_else(|| p.trim().to_string())).collect::<Vec<_>>().join(", ")
    }

    /// Le nom d'une revue : ses majuscules restent.
    fn name(&self, name: &str) -> Vec<(RunIn, bool)> {
        self.cased(printed(name).into_iter().map(|(r, own)| (own || r.text.starts_with(char::is_uppercase), r)).map(|(own, r)| (r, own)).collect())
    }

    /// Un titre, avec la casse de cette liste.
    fn title(&self, title: &str, rest: Option<&str>) -> Vec<(RunIn, bool)> {
        let mut out = printed(title);
        if let Some(rest) = rest {
            out.push((RunIn { text: ": ".into(), ..RunIn::default() }, false));
            out.extend(printed(rest));
        }
        self.cased(out)
    }

    fn cased(&self, mut title: Vec<(RunIn, bool)>) -> Vec<(RunIn, bool)> {
        if self.titled {
            capitals(&mut title);
        }
        title
    }
}

/// « Roderik S. W. van de Wal »
fn straight(n: &Name) -> String {
    [&n.given, &n.family, &n.suffix].into_iter().filter(|p| !p.is_empty()).cloned().collect::<Vec<_>>().join(" ")
}

/// « van de Wal, Roderik S. W. » ; `older` : « Wal, Roderik S. W. van de ».
fn turned(n: &Name, older: bool) -> String {
    let words: Vec<&str> = n.family.split(' ').collect();
    let small = words.iter().take_while(|w| w.starts_with(char::is_lowercase)).count();
    let (small, family) = if older && small < words.len() { words.split_at(small) } else { words.split_at(0) };
    let given = [&[n.given.as_str()], small].concat().join(" ");
    [family.join(" ").as_str(), given.trim(), &n.suffix].into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(", ")
}

/// « A, B, and C » ; à deux, la virgule dépend de `comma`.
fn listed(mut names: Vec<String>, comma: bool) -> String {
    let Some(last) = names.pop() else { return String::new() };
    match names.len() {
        0 => last,
        1 if !comma => format!("{} and {last}", names[0]),
        _ => format!("{}, and {last}", names.join(", ")),
    }
}

/// « 5-6 » devient « 5–6 », mais « II-4 » reste.
fn span(number: &str) -> String {
    let text = plain(&printed(number));
    match text.split_once('-') {
        Some((a, b)) if [a, b].iter().all(|t| !t.is_empty() && t.chars().all(|c| c.is_ascii_digit())) => format!("{a}–{b}"),
        _ => text,
    }
}

/// « 2 » et « Second » : « 2nd ed », « Second edition ».
fn ordinal(edition: &str) -> String {
    let digits: String = edition.chars().take_while(char::is_ascii_digit).collect();
    let Ok(n) = digits.parse::<u32>() else { return edition.to_string() };
    let end = match (n % 10, n % 100) {
        (_, 11..=13) => "th",
        (1, _) => "st",
        (2, _) => "nd",
        (3, _) => "rd",
        _ => "th",
    };
    format!("{n}{end} ed")
}

/// Mots qui gardent leur minuscule dans un titre.
const SMALL: [&str; 29] = [
    "a", "an", "and", "as", "at", "but", "by", "de", "down", "et", "for", "from", "in", "into", "la", "nor", "of", "on", "onto", "or", "over", "so", "the", "to", "till", "up", "via", "with", "yet",
];

/// Met une majuscule aux mots d'un titre, sauf aux petits et à ceux que la
/// fiche protège.
fn capitals(title: &mut [(RunIn, bool)]) {
    let word = |r: &(RunIn, bool)| r.0.latex.is_none() && !r.0.sup && !r.0.sub && r.0.text.chars().any(char::is_alphanumeric);
    // Un mot peut tenir en plusieurs morceaux : « M », « ü », « ller » ;
    // « User », « ’ », « s ».
    let mut words: Vec<Range<usize>> = Vec::new();
    for k in (0..title.len()).filter(|&k| word(&title[k])) {
        let joined = |last: &Range<usize>| last.end == k || (last.end + 1 == k && title[k - 1].0.text == "’");
        match words.last_mut() {
            Some(last) if joined(last) => last.end = k + 1,
            _ => words.push(k..k + 1),
        }
    }
    let count = words.len();
    for (n, w) in words.into_iter().enumerate() {
        let text: String = title[w.clone()].iter().map(|r| r.0.text.as_str()).collect();
        let ahead = title[..w.start].iter().rev().map(|r| r.0.text.trim()).find(|t| !t.is_empty()).unwrap_or(":");
        let opens = n + 1 == count || matches!(ahead, "." | ":" | "?" | "!");
        let mixed = text.chars().skip(1).any(char::is_uppercase);
        if title[w.clone()].iter().any(|r| r.1) || mixed || !text.starts_with(char::is_alphabetic) {
            continue;
        }
        let small = SMALL.contains(&text.to_lowercase().as_str()) && !opens;
        // « n », ou « d’une » en français.
        let short = text.chars().count() == 1 || title[w.start].0.text.chars().count() == 1 && title.get(w.start + 1).is_some_and(|r| r.0.text == "’");
        if short && !small && !opens {
            continue;
        }
        let first = &mut title[w.start].0.text;
        let mut letters = first.chars();
        if let Some(c) = letters.next() {
            *first = if small { c.to_lowercase().chain(letters).collect() } else { c.to_uppercase().chain(letters).collect() };
        }
    }
}
