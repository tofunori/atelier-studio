//! Ce que Word a écrit, en LaTeX, à la façon du projet.
//!
//! [`render`] réécrit un passage : tirets, espaces insécables, équations,
//! exposants. Une citation tapée en clair (« Ren et al. 2021 ») redevient une
//! commande de citation, et « Fig. 3 » le `\ref` que le .tex emploie déjà pour
//! cette figure ([`Known`]). Ce qui demanderait de deviner s'arrête là, et dit
//! pourquoi ([`Why`]) : l'auteur tranchera.

use super::Why;
use super::bib::Reference;
use super::edits::fold;
use super::tex::{Atom, Kind, TexText};
use super::word::{Unit, exact, text_of, units_in};
use crate::math;
use std::collections::{HashMap, HashSet};
use std::ops::Range;

// ---------------------------------------------------------------------------
// Citations écrites en clair
// ---------------------------------------------------------------------------

/// Un ouvrage cité en clair : « Ren et al. 2021a ».
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Item {
    /// Noms repliés ([`fold`]), dans l'ordre.
    names: Vec<String>,
    /// « et al. » : d'autres auteurs suivent.
    many: bool,
    year: String,
    /// Tel qu'il est écrit.
    text: String,
}

impl Item {
    fn sign(&self) -> String {
        format!("{}{} {}", self.names.join("+"), if self.many { "+" } else { "" }, self.year)
    }

    /// Ses noms et son année, tels qu'ils sont écrits ; vrai si une virgule les
    /// sépare.
    pub fn parts(&self) -> (&str, bool, &str) {
        // « Warren 1982, 2013 » : les noms finissent à la première année.
        let first = self.text.char_indices().map(|x| x.0).find(|&k| self.text.get(k..k + 4).is_some_and(is_year));
        let names = self.text[..first.unwrap_or(self.text.len())].trim_end();
        (names.trim_end_matches(','), names.ends_with(','), &self.year)
    }

    /// Cette référence de la bibliographie est-elle celle qu'il cite ?
    fn is(&self, r: &Reference) -> bool {
        let families: Vec<String> = r.families.iter().map(|f| fold(f)).collect();
        let named = self.names.len() <= families.len() && self.names.iter().zip(&families).all(|(a, b)| a == b);
        named && r.year.get(..4) == self.year.get(..4)
    }

    /// Autant d'auteurs : « Ren » seul, « Ren and Wang », « Ren et al. ».
    fn counts(&self, r: &Reference) -> bool {
        if self.many { r.families.len() > 2 } else { r.families.len() == self.names.len() }
    }

    /// Cette clé porte-t-elle son nom (« ren2021 », « Ren_etal_2021 ») ?
    fn names_key(&self, key: &str) -> bool {
        self.names.first().is_some_and(|n| !n.is_empty() && fold(key).starts_with(n))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Form {
    /// « (Ren et al. 2021; Wang 2020) »
    Paren,
    /// « Ren et al. (2021) »
    Narrative,
    /// « Ren et al. 2021 », entre des parenthèses qui disent autre chose.
    Bare,
}

/// Des signes de Word qui se lisent comme une citation.
#[derive(Debug, Clone)]
pub(super) struct Run {
    pub units: Range<usize>,
    pub form: Form,
    pub items: Vec<Item>,
    /// « e.g., » devant la première.
    pub prefix: String,
}

const PARTICLES: [&str; 18] = ["van", "von", "der", "den", "de", "del", "della", "di", "da", "du", "des", "dos", "la", "le", "ten", "ter", "zu", "af"];
const MONTHS: [&str; 16] = [
    "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december", "spring", "summer", "autumn", "winter",
];

/// « 1998 » : une année de parution plausible.
pub(super) fn is_year(word: &str) -> bool {
    word.len() == 4 && word.chars().all(|c| c.is_ascii_digit()) && ("1700".."2100").contains(&word)
}

/// « 500 » : rien que des chiffres.
fn is_number(word: &str) -> bool {
    !word.is_empty() && word.chars().all(|c| c.is_ascii_digit())
}

fn capital(word: &str) -> bool {
    word.chars().next().is_some_and(char::is_uppercase)
}

/// Un mot qui peut commencer un nom d'auteur.
fn opens_name(u: &Unit) -> bool {
    u.kind == Kind::Word && (capital(&u.text) || PARTICLES.contains(&u.text.as_str()))
}

/// « 2021 », « 2021a, b », « 2021, 2022 » : ces années, et rien d'autre.
fn years(units: &[Unit]) -> Option<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    let mut glued = false;
    for u in units {
        let letter = u.text.len() == 1 && u.text.chars().all(|c| c.is_ascii_lowercase());
        match u.kind {
            Kind::Space => glued = false,
            Kind::Mark if matches!(u.text.as_str(), "," | ";" | "&") => glued = false,
            Kind::Word if is_year(&u.text) => {
                out.push(u.text.clone());
                glued = true;
            }
            Kind::Word if letter && glued => {
                out.last_mut()?.push_str(&u.text);
                glued = false;
            }
            Kind::Word if letter => {
                let year = out.last()?[..4].to_string();
                out.push(year + &u.text);
            }
            _ => return None,
        }
    }
    (!out.is_empty()).then_some(out)
}

/// Lit les citations écrites en clair. Il connaît les organismes de la
/// bibliographie, dont le nom ne ressemble pas à celui d'une personne :
/// « RGI 7.0 Consortium », « Japan Aerospace Exploration Agency (JAXA) ».
#[derive(Debug, Default)]
pub(super) struct Authors {
    /// Nom signe par signe, blancs ôtés, et replié ; les plus longs d'abord.
    bodies: Vec<(Vec<String>, String)>,
}

impl Authors {
    fn new(bib: &[Reference]) -> Authors {
        let mut bodies: Vec<(Vec<String>, String)> = Vec::new();
        for family in bib.iter().flat_map(|r| &r.families) {
            let signs: Vec<String> = units_in(family).iter().filter(|u| !u.blank()).map(Unit::loose).collect();
            // « van den Broeke » se lit déjà comme un nom.
            if signs.len() > 1 && names_of_people(&units_in(family)).is_none_or(|(names, many)| many || names != [fold(family)]) {
                bodies.push((signs, fold(family)));
            }
        }
        bodies.sort_by(|a, b| b.0.len().cmp(&a.0.len()).then_with(|| a.cmp(b)));
        bodies.dedup();
        Authors { bodies }
    }

    /// L'organisme nommé à partir de `at` : la fin de son nom, et ce nom.
    fn body_at(&self, units: &[Unit], at: usize) -> Option<(usize, &str)> {
        self.bodies.iter().find_map(|(signs, name)| {
            let mut k = at;
            for sign in signs {
                k += units[k.min(units.len())..].iter().take_while(|u| u.blank()).count();
                if units.get(k)?.loose() != *sign {
                    return None;
                }
                k += 1;
            }
            Some((k, name.as_str()))
        })
    }

    /// « Ren et al. », « Ren and Wang », ou un organisme : ces noms, et rien
    /// d'autre ; vrai si d'autres auteurs suivent.
    fn names(&self, units: &[Unit]) -> Option<(Vec<String>, bool)> {
        let start = units.iter().position(|u| !u.blank())?;
        if let Some((end, name)) = self.body_at(units, start)
            && units[end..].iter().all(|u| u.blank() || u.text == ",")
        {
            return Some((vec![name.to_string()], false));
        }
        names_of_people(units)
    }

    /// Un ouvrage, ou plusieurs années du même auteur : « Ren 2021, 2022 ».
    fn work(&self, units: &[Unit]) -> Option<Vec<Item>> {
        let at = units.iter().position(|u| u.kind == Kind::Word && is_year(&u.text))?;
        let years = years(&units[at..])?;
        let (names, many) = self.names(&units[..at])?;
        if names.len() == 1 && !many && MONTHS.contains(&names[0].as_str()) {
            return None;
        }
        let text = text_of(units);
        Some(years.into_iter().map(|year| Item { names: names.clone(), many, year, text: text.clone() }).collect())
    }

    /// Des ouvrages séparés par des points-virgules, et ce qui les annonce
    /// (« e.g., », « see »).
    fn works(&self, units: &[Unit]) -> Option<(String, Vec<Item>)> {
        let mut prefix = String::new();
        let mut out = Vec::new();
        for (k, part) in units.split(|u| u.kind == Kind::Mark && u.text == ";").enumerate() {
            let start = if k == 0 && self.work(part).is_none() { part.iter().position(opens_name)? } else { 0 };
            let lead = &part[..start];
            if lead.iter().filter(|u| u.kind == Kind::Word).count() > 4 || lead.iter().any(|u| matches!(u.kind, Kind::Math | Kind::Cite)) {
                return None;
            }
            if k == 0 {
                prefix = text_of(lead);
            }
            out.extend(self.work(&part[start..])?);
        }
        Some((prefix, out))
    }

    /// Où peuvent commencer les noms qui finissent avant `end`, du plus proche
    /// au plus lointain.
    fn name_starts(&self, units: &[Unit], from: usize, end: usize) -> Vec<usize> {
        let window = from.max(end.saturating_sub(24))..end;
        let mut out = Vec::new();
        for k in window.clone().rev() {
            let u = &units[k];
            let fits = match u.kind {
                Kind::Space => true,
                Kind::Mark => matches!(u.exact.as_str(), "," | "." | "-" | "'" | "&"),
                Kind::Word => opens_name(u) || matches!(u.text.as_str(), "and" | "et" | "al" | "und" | "y"),
                _ => false,
            };
            if !fits {
                break;
            }
            if opens_name(u) && !is_inside(units, from, k) && names_of_people(&units[k..end]).is_some() {
                out.push(k);
            }
        }
        let bodies = window.filter(|&k| self.body_at(units, k).is_some_and(|(e, _)| units[e.min(end)..end].iter().all(|u| u.blank() || u.text == ",")));
        out.extend(bodies.collect::<Vec<_>>());
        out
    }

    /// Les façons de lire une citation qui finit avant `end`, dans le
    /// paragraphe qui commence en `from`.
    pub fn runs_ending(&self, units: &[Unit], from: usize, end: usize) -> Vec<Run> {
        let mut out = Vec::new();
        let last = &units[end - 1];
        if last.kind == Kind::Cite {
            let inner = units_in(last.text.trim());
            let whole = self.runs_ending(&inner, 0, inner.len()).into_iter().find(|r| r.units.start == 0);
            let (form, items, prefix) = whole.map_or((Form::Paren, Vec::new(), String::new()), |r| (r.form, r.items, r.prefix));
            out.push(Run { units: end - 1..end, form, items, prefix });
        }
        if last.text == ")" || last.kind == Kind::Cite {
            let Some((open, inner)) = parenthesis(units, from, end) else { return out };
            if let Some(years) = years(&inner) {
                for start in self.name_starts(units, from, open) {
                    if let Some((names, many)) = self.names(&units[start..open]) {
                        let text = text_of(&units[start..open]);
                        let items = years.iter().map(|y| Item { names: names.clone(), many, year: y.clone(), text: format!("{text} {y}") }).collect();
                        out.push(Run { units: start..end, form: Form::Narrative, items, prefix: String::new() });
                    }
                }
            } else if last.kind != Kind::Cite
                && let Some((prefix, items)) = self.works(&inner)
            {
                out.push(Run { units: open..end, form: Form::Paren, items, prefix });
            }
            return out;
        }
        // « Ren et al. 2021; Wang 2020a »
        let letter = last.kind == Kind::Word && last.text.len() == 1 && end >= from + 2 && is_year(&units[end - 2].text);
        if !(last.kind == Kind::Word && is_year(&last.text)) && !letter {
            return out;
        }
        if units.get(end).is_some_and(|n| n.kind == Kind::Word) {
            return out;
        }
        let window = from.max(end.saturating_sub(160))..end;
        let bodies: Vec<Range<usize>> = window.clone().filter_map(|k| Some(k..self.body_at(units, k)?.0)).collect();
        for k in window.rev() {
            let u = &units[k];
            let named = bodies.iter().any(|b| b.contains(&k));
            if !named && (matches!(u.kind, Kind::Math | Kind::Cite | Kind::Ref) || matches!(u.text.as_str(), "(" | ")" | ":")) {
                break;
            }
            if opens_name(u)
                && !is_inside(units, from, k)
                && let Some((prefix, items)) = self.works(&units[k..end])
                && prefix.is_empty()
            {
                out.push(Run { units: k..end, form: Form::Bare, items, prefix });
            }
        }
        out
    }
}

/// « Hernández » dans « Sierra-Hernández » : le nom commence plus tôt.
fn is_inside(units: &[Unit], from: usize, k: usize) -> bool {
    k > from && matches!(units[k - 1].exact.as_str(), "-" | "'")
}

/// « Ren et al. », « Ren and Wang », « van den Broeke » : ces noms, et rien
/// d'autre ; vrai si d'autres auteurs suivent.
fn names_of_people(units: &[Unit]) -> Option<(Vec<String>, bool)> {
    let mut out = vec![String::new()];
    let mut many = false;
    if !units.iter().find(|u| !u.blank()).is_some_and(opens_name) {
        return None;
    }
    for u in units.iter().filter(|u| !u.blank()) {
        match (u.kind, u.exact.as_str()) {
            (Kind::Mark, "," | "&") | (Kind::Word, "and" | "et" | "und" | "y") => out.push(String::new()),
            (Kind::Mark, "." | "-" | "'") => {}
            (Kind::Word, "al") => many = true,
            (Kind::Word, _) if opens_name(u) => out.last_mut()?.push_str(&fold(&u.text)),
            _ => return None,
        }
    }
    out.retain(|n| !n.is_empty());
    (!out.is_empty() && units.iter().any(|u| capital(&u.text))).then_some((out, many))
}

/// La parenthèse qui se ferme avant `end` : où elle s'ouvre, et ce qu'elle
/// contient. Un champ de citation (« (2021) ») en est une à lui seul.
fn parenthesis(units: &[Unit], from: usize, end: usize) -> Option<(usize, Vec<Unit>)> {
    let last = &units[end - 1];
    if last.kind == Kind::Cite {
        let inner = units_in(last.text.trim());
        return match inner.as_slice() {
            [open, inside @ .., close] if open.text == "(" && close.text == ")" => Some((end - 1, inside.to_vec())),
            _ => None,
        };
    }
    let mut depth = 0;
    for k in (from.max(end.saturating_sub(240))..end).rev() {
        match units[k].text.as_str() {
            ")" => depth += 1,
            "(" => {
                depth -= 1;
                if depth == 0 {
                    return Some((k, units[k + 1..end - 1].to_vec()));
                }
            }
            _ => {}
        }
        if depth == 0 {
            break;
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Renvois : « Fig. 3 »
// ---------------------------------------------------------------------------

/// Ce que désigne un numéro.
struct Class {
    /// « fig » pour « Figs. 2a and 3 » (vu du 3), « s-fig » pour
    /// « Supplementary Fig. 4 ».
    name: String,
    /// Le mot, et le signe où commence ce qui l'annonce (« Supplementary »).
    word: usize,
    from: usize,
    /// Rien ne permet d'y voir un nombre ordinaire : il suit le mot, ou le mot
    /// en annonce plusieurs.
    sure: bool,
}

fn class_of(units: &[Unit], at: usize) -> Option<Class> {
    let class = |word: &str| -> Option<&'static str> {
        Some(match word {
            "fig" | "figs" | "figure" | "figures" => "fig",
            "table" | "tables" | "tab" => "table",
            "eq" | "eqs" | "equation" | "equations" => "eq",
            "section" | "sections" | "sect" | "sec" | "§" => "section",
            "appendix" | "appendices" => "appendix",
            "note" | "notes" => "note",
            _ => return None,
        })
    };
    let (mut depth, mut next) = (0, true);
    for k in (at.saturating_sub(24)..at).rev() {
        let u = &units[k];
        let word = u.text.to_lowercase();
        if depth == 0
            && let Some(class) = class(&word)
        {
            let before = units[..k].iter().rposition(|u| !u.blank());
            let kind = before.and_then(|b| match units[b].text.to_lowercase().as_str() {
                "supplementary" | "supporting" | "supplemental" => Some("s-"),
                "extended" | "data" => Some("e-"),
                _ => None,
            });
            let from = before.filter(|_| kind.is_some()).unwrap_or(k);
            return Some(Class { name: format!("{}{class}", kind.unwrap_or("")), word: k, from, sure: next || word.ends_with('s') });
        }
        let digits = is_number(&word);
        next &= !digits;
        let listed = match (u.kind, u.exact.as_str()) {
            (Kind::Space, _) | (Kind::Mark, "," | "–" | "-" | "&" | ".") => true,
            (Kind::Mark, ")") => {
                depth += 1;
                true
            }
            (Kind::Mark, "(") => {
                depth -= 1;
                depth >= 0
            }
            (Kind::Word, _) => digits || word.len() == 1 || matches!(word.as_str(), "and" | "to" | "or"),
            _ => false,
        };
        if !listed {
            return None;
        }
    }
    None
}

/// Le numéro de renvoi écrit à partir de `at` : « 3 », « S4 », « 2.1 »,
/// « (3) ».
fn number_at(units: &[Unit], at: usize) -> Option<(Range<usize>, String)> {
    let text = |k: usize| units.get(k).map_or("", |u| u.text.as_str());
    let digits = |k: usize| units.get(k).is_some_and(|u| u.kind == Kind::Word && u.text.len() <= 3 && u.text.chars().all(|c| c.is_ascii_digit()));
    let open = text(at) == "(";
    let mut k = at + usize::from(open);
    if text(k) == "S" && digits(k + 1) {
        k += 1;
    }
    if !digits(k) {
        return None;
    }
    k += 1;
    while text(k) == "." && digits(k + 1) {
        k += 2;
    }
    if open {
        if text(k) != ")" {
            return None;
        }
        k += 1;
    }
    Some((at..k, units[at..k].iter().map(|u| u.text.as_str()).collect()))
}

/// Un renvoi écrit en clair : ses signes, et ce qu'il désigne. « Fig. 3 and 20
/// glaciers » n'en contient qu'un, « Fig. 3 and 4a » deux.
struct Pointer {
    number: Range<usize>,
    /// (classe, numéro)
    to: (String, String),
    /// Signe où commence le mot qui l'annonce.
    from: usize,
}

fn pointer_at(units: &[Unit], at: usize) -> Option<Pointer> {
    let (number, name) = number_at(units, at)?;
    let class = class_of(units, at)?;
    let panel = units.get(number.end).is_some_and(|u| u.kind == Kind::Word && u.text.len() == 1 && u.text.starts_with(|c: char| c.is_ascii_lowercase()));
    (class.sure || panel).then_some(Pointer { number, to: (class.name, name), from: class.from })
}

/// Commandes qui impriment aussi le mot : « Fig. 3 ».
pub(super) fn is_worded(source: &str) -> bool {
    matches!(command_name(source), "cref" | "Cref" | "autoref")
}

/// Le signe où commence ce mot, si le numéro écrit en `at` le suit : juste
/// derrière, ou dans une liste si la commande en désigne plusieurs.
pub(super) fn worded(units: &[Unit], at: usize, source: &str) -> Option<usize> {
    let many = label_in(source).filter(|_| is_worded(source))?.contains(',');
    let word = class_of(units, at)?.word;
    (units[word..at].iter().any(|u| is_number(&u.text)) == many).then_some(word)
}

/// « \ref{fig:map} » → « fig:map ».
pub(super) fn label_in(source: &str) -> Option<&str> {
    source.split_once('{')?.1.split_once('}').map(|(label, _)| label)
}

// ---------------------------------------------------------------------------
// Ce que le .tex sait déjà
// ---------------------------------------------------------------------------

/// Les citations, renvois et signes du projet, tels qu'il les écrit.
#[derive(Default)]
pub(super) struct Known {
    keys: Vec<String>,
    bib: Vec<Reference>,
    pub authors: Authors,
    /// Citation en clair → clé, apprise des passages restés les mêmes.
    cites: HashMap<String, String>,
    /// (classe, numéro) → commande ; `None` si deux commandes l'impriment.
    refs: HashMap<(String, String), Option<String>>,
    /// Étiquette → ce qu'elle désigne : l'objet du `.aux`, l'endroit du .tex.
    labels: HashMap<String, Vec<String>>,
    /// Signe → sa source dans le texte (« ° » → « \textdegree{} »).
    signs: HashMap<String, String>,
    /// Commandes de citation du projet, selon la forme.
    paren: &'static str,
    narrative: &'static str,
    bare: &'static str,
    /// Le projet lie une citation, un renvoi, à ce qui les précède (« ~ »).
    ties_cites: bool,
    ties_refs: bool,
    /// Unités qu'il lie à leur nombre : « 500~km ».
    tied: HashSet<String>,
}

impl Known {
    pub fn new(tex: &TexText) -> Known {
        let mut keys: Vec<String> = tex.tokens.iter().filter(|t| t.cite).map(|t| tex.files[t.file].text[t.start..t.end].to_string()).collect();
        keys.extend(tex.bib.iter().map(|r| r.key.clone()));
        keys.sort();
        keys.dedup();
        let mut signs = HashMap::new();
        let mut labels: HashMap<String, Vec<String>> = HashMap::new();
        tex.labels.iter().for_each(|l| labels.entry(l.name.clone()).or_default().push(l.target.clone()));
        let mut printed = 0;
        let mut used: HashMap<&str, usize> = HashMap::new();
        for a in &tex.atoms {
            let source = tex.source(a);
            printed += usize::from(a.printed() && a.kind != Kind::Space);
            match a.kind {
                Kind::Silent => source.split("\\label").skip(1).filter_map(label_in).for_each(|l| labels.entry(l.to_string()).or_default().push(format!("@{printed}"))),
                Kind::Mark if a.math.is_none() && !a.shown.is_ascii() && !matches!(a.shown.as_str(), "–" | "—" | "’" | "‘" | "“" | "”") => {
                    signs.entry(a.shown.clone()).or_insert_with(|| closed(source));
                }
                Kind::Cite => *used.entry(command_name(source)).or_default() += 1,
                _ => {}
            }
        }
        // natbib, sauf si le projet cite avec biblatex.
        let count = |name: &str| used.get(name).copied().unwrap_or(0);
        let biblatex = count("parencite") + count("textcite") + count("autocite") > count("citep") + count("citet");
        let [paren, narrative, bare] = if biblatex { ["\\parencite", "\\textcite", "\\cite"] } else { ["\\citep", "\\citet", "\\citealp"] };
        // Le blanc que le projet met devant une citation, un renvoi, une unité.
        let (mut cites, mut refs, mut tied) = ((0, 0), (0, 0), HashSet::new());
        for w in tex.atoms.windows(3).filter(|w| w[1].kind == Kind::Space && w[1].end == w[2].start) {
            let hard = tex.source(&w[1]) == "~";
            let count = |(free, held): &mut (usize, usize)| if hard { *held += 1 } else { *free += 1 };
            match w[2].kind {
                Kind::Cite if tex.source(&w[2]).starts_with(paren) => count(&mut cites),
                Kind::Ref if w[2].shown.is_empty() && !is_worded(tex.source(&w[2])) => count(&mut refs),
                Kind::Word if hard && is_number(&w[0].shown) => {
                    tied.insert(w[2].shown.clone());
                }
                _ => {}
            }
        }
        let (ties_cites, ties_refs) = (cites.1 > cites.0, refs.1 > refs.0);
        Known { keys, authors: Authors::new(&tex.bib), bib: tex.bib.clone(), signs, labels, paren, narrative, bare, ties_cites, ties_refs, tied, ..Known::default() }
    }

    /// La citation `run` de Word répond à celle-ci dans le .tex.
    pub fn learn_cite(&mut self, run: &Run, atom: &Atom) {
        let keys: Vec<&str> = atom.shown.split(',').collect();
        let (mut free, mut left) = (keys.clone(), Vec::new());
        for item in &run.items {
            let hits: Vec<&str> = keys.iter().copied().filter(|k| self.agrees(item, k)).collect();
            match hits.as_slice() {
                [key] => {
                    self.cites.insert(item.sign(), key.to_string());
                    free.retain(|k| k != key);
                }
                [] => left.push(item),
                _ => {}
            }
        }
        // Il reste un ouvrage et une clé, que la bibliographie ne connaît pas :
        // ils vont ensemble.
        if let ([item], [key]) = (left.as_slice(), free.as_slice())
            && run.items.len() == keys.len()
            && !self.is_listed(key)
        {
            self.cites.insert(item.sign(), key.to_string());
        }
    }

    /// Cette clé est dans la bibliographie lue avec le projet.
    pub fn is_listed(&self, key: &str) -> bool {
        self.bib.iter().any(|r| r.key == key)
    }

    /// Ces signes de Word répondent à ce renvoi du .tex.
    pub fn learn_ref(&mut self, units: &[Unit], at: Range<usize>, source: &str) {
        // « \cref{fig:map,fig:dose} » : lequel des deux ?
        if label_in(source).is_some_and(|l| l.contains(',')) {
            return;
        }
        let number: String = units[at.clone()].iter().map(|u| u.text.as_str()).collect();
        let Some(class) = class_of(units, at.start) else { return };
        let source = closed(source);
        // « \ref{melt} » et « \ref{forcing} » désignent la même section.
        let named = |source: &str| label_in(source).and_then(|l| self.labels.get(l)).map_or(&[][..], Vec::as_slice);
        let slot = self.refs.entry((class.name, number)).or_insert_with(|| Some(source.clone()));
        if slot.as_ref().is_some_and(|s| *s != source && !named(s).iter().any(|t| named(&source).contains(t))) {
            *slot = None;
        }
    }

    /// Cet ouvrage est-il celui que désigne cette clé ?
    pub fn agrees(&self, item: &Item, key: &str) -> bool {
        let Some(r) = self.bib.iter().find(|r| r.key == key && !r.families.is_empty() && r.year.len() >= 4) else {
            return self.cites.get(&item.sign()).is_some_and(|k| k == key) || item.names_key(key);
        };
        // Un nom que la bibliographie écrit autrement (« WMO ») : la clé le
        // porte. « Ren 2021 » n'est pas « Ren et al. 2021 » s'il y a les deux.
        let better = || !item.counts(r) && self.bib.iter().any(|o| item.is(o) && item.counts(o));
        r.year.get(..4) == item.year.get(..4) && (item.is(r) || item.names_key(key)) && !better()
    }

    /// Ce qu'imprime cette commande de citation.
    pub fn form(&self, command: &str) -> Form {
        match command.trim_end_matches('*') {
            "citet" | "Citet" | "textcite" | "Textcite" => Form::Narrative,
            "citealp" | "citealt" | "Citealp" | "Citealt" => Form::Bare,
            "cite" if self.paren == "\\citep" => Form::Narrative,
            "cite" => Form::Bare,
            _ => Form::Paren,
        }
    }

    fn key_of(&self, item: &Item) -> Option<String> {
        if let Some(key) = self.cites.get(&item.sign()) {
            return Some(key.clone());
        }
        let one = |hits: Vec<&String>| -> Option<String> {
            match hits.as_slice() {
                [key] => Some((*key).clone()),
                _ => None,
            }
        };
        let mut hits: Vec<&Reference> = self.bib.iter().filter(|r| item.is(r)).collect();
        if hits.len() > 1 {
            hits.retain(|r| item.counts(r));
        }
        if let Some(key) = one(hits.iter().map(|r| &r.key).collect()) {
            return Some(key);
        }
        // Clés du genre « Ren_2021 », « ren2021a ».
        let want = format!("{}{}", item.names.first()?, &item.year[..4]);
        let close: Vec<&String> = self.keys.iter().filter(|k| fold(k).starts_with(&want)).collect();
        let suffix = &item.year[4..];
        if close.len() > 1 && !suffix.is_empty() {
            return one(close.into_iter().filter(|k| fold(k) == format!("{want}{suffix}")).collect());
        }
        one(close)
    }

    fn keys_of(&self, run: &Run) -> Option<Vec<String>> {
        if run.items.is_empty() {
            return None;
        }
        run.items.iter().map(|i| self.key_of(i)).collect()
    }

    /// Les ouvrages d'une citation que la bibliographie ne connaît pas.
    pub fn missing(&self, run: &Run) -> Why {
        let names: Vec<&str> = run.items.iter().filter(|i| self.key_of(i).is_none()).map(|i| i.text.as_str()).collect();
        Why::new("cite", &names.join("; "))
    }

    /// Une citation en LaTeX, et ses clés.
    fn cite(&self, run: &Run) -> Option<(String, String)> {
        let keys = self.keys_of(run)?;
        let command = match run.form {
            Form::Paren => self.paren,
            Form::Narrative => self.narrative,
            Form::Bare => self.bare,
        };
        let lead = if run.prefix.is_empty() { String::new() } else { format!("[{}][]", plain_latex(&run.prefix)) };
        Some((format!("{command}{lead}{{{}}}", keys.join(",")), keys.join(",")))
    }

    /// Les citations d'une phrase, et leur LaTeX : `None` quand il faut
    /// renoncer à la phrase plutôt que laisser un ouvrage introuvable en clair.
    pub fn citations(&self, units: &[Unit]) -> Vec<(Run, Option<(String, String)>)> {
        let mut all: Vec<(Run, Option<(String, String)>)> = Vec::new();
        for end in 1..=units.len() {
            let mut runs: Vec<(Run, Option<(String, String)>)> = self.authors.runs_ending(units, 0, end).into_iter().map(|r| (self.cite(&r), r)).map(|(c, r)| (r, c)).collect();
            // La plus longue qu'on sait écrire ; à défaut, la plus courte.
            runs.sort_by_key(|(r, c)| (c.is_none(), if c.is_some() { usize::MAX - r.units.len() } else { r.units.len() }));
            if let Some((run, cite)) = runs.into_iter().next() {
                let sure = run.form == Form::Paren || run.items.iter().any(|i| i.many || i.names.len() > 1);
                if cite.is_some() || sure {
                    all.push((run, cite));
                }
            }
        }
        // Une citation entière avant ses morceaux.
        all.sort_by_key(|(r, c)| (r.form == Form::Bare, c.is_none(), usize::MAX - r.units.len()));
        let mut out: Vec<(Run, Option<(String, String)>)> = Vec::new();
        for (run, cite) in all {
            if out.iter().all(|(o, _)| run.units.end <= o.units.start || o.units.end <= run.units.start) {
                out.push((run, cite));
            }
        }
        out.sort_by_key(|(r, _)| r.units.start);
        out
    }

    /// Citations et numéros de renvoi d'une phrase : on n'y touche que d'un
    /// seul tenant.
    pub fn blocks(&self, units: &[Unit]) -> Vec<Range<usize>> {
        let mut out: Vec<Range<usize>> = self.citations(units).into_iter().map(|(r, _)| r.units).collect();
        let mut i = 0;
        while i < units.len() {
            let number = pointer_at(units, i).map(|p| p.number).filter(|_| !out.iter().any(|r| r.contains(&i)));
            i = number.as_ref().map_or(i + 1, |at| at.end);
            out.extend(number);
        }
        out
    }
}

/// Nom de la commande qui ouvre ce passage : « \\textit{ » → « textit ».
pub(super) fn command_name(source: &str) -> &str {
    let rest = source.strip_prefix('\\').unwrap_or(source);
    &rest[..rest.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(rest.len())]
}

/// Une commande qui avale les blancs qui la suivent se ferme d'une paire
/// d'accolades : « \SFmap » → « \SFmap{} ».
fn closed(source: &str) -> String {
    let source = source.trim();
    if ends_with_command(source) { format!("{source}{{}}") } else { source.to_string() }
}

/// Finit par un nom de commande : une lettre collée derrière en changerait le
/// sens.
pub(super) fn ends_with_command(source: &str) -> bool {
    let name = source.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    name.len() < source.len() && name.ends_with('\\') && !name.ends_with("\\\\")
}

// ---------------------------------------------------------------------------
// Écriture
// ---------------------------------------------------------------------------

/// Bornes d'une citation et d'un renvoi dans [`said_of`].
const CITE: char = '\u{2}';
const REF: char = '\u{3}';

/// Ce qui s'imprime, en une ligne comparable : les mots et les signes tels
/// quels, les citations par leurs clés, les renvois par leur commande.
pub(super) fn said_of<'a>(atoms: impl IntoIterator<Item = &'a Atom>, source: impl Fn(&Atom) -> &'a str) -> String {
    let mut out = String::new();
    for a in atoms {
        match a.kind {
            Kind::Word | Kind::Mark | Kind::Math => out.push_str(&exact(a.kind, &a.shown)),
            Kind::Space => out.push(' '),
            Kind::Cite => out.push_str(&said_cite(&a.shown)),
            Kind::Ref if a.shown.is_empty() => out.push_str(&said_ref(source(a))),
            Kind::Ref => out.push_str(&exact(a.kind, &a.shown)),
            _ => {}
        }
    }
    out
}

pub(super) fn said_cite(keys: &str) -> String {
    let keys: String = keys.chars().filter(|c| !c.is_whitespace()).collect();
    format!("{CITE}{keys}{CITE}")
}

fn said_ref(source: &str) -> String {
    format!("{REF}{}{REF}", closed(source))
}

/// Un passage de Word en LaTeX, et ce qu'il imprime ([`said_of`]).
#[derive(Debug, Clone, Default)]
pub(super) struct Rendered {
    pub latex: String,
    pub said: String,
    /// Commence par une citation que le projet lie au mot d'avant.
    pub tied: bool,
}

/// Signes qui ne s'impriment bien qu'en mode mathématique.
const MATH_SIGNS: &str = "−±∓×÷·⋅≤≥≠≈≡∝∼→←⇒⇔∞∂∇∈<>|‖≪≫≃∗~";

fn math_sign(sign: &str) -> Option<String> {
    let c = sign.chars().next().filter(|c| MATH_SIGNS.contains(*c) && sign.chars().count() == 1)?;
    Some(match c {
        '−' => "-".into(),
        '<' | '>' | '|' => c.to_string(),
        '~' => "\\sim".into(),
        '∗' => "*".into(),
        _ => format!("\\{}", math::command(c)?),
    })
}

fn greek(c: char) -> Option<&'static str> {
    (matches!(c, '\u{391}'..='\u{3c9}' | 'ϵ' | 'ϕ' | 'µ' | '∆')).then(|| math::command(if c == 'µ' { 'μ' } else if c == '∆' { 'Δ' } else { c })).flatten()
}

struct Writer<'a> {
    known: &'a Known,
    out: String,
    said: String,
    /// `out` finit par une équation qu'on peut prolonger.
    math: bool,
}

impl Writer<'_> {
    fn text(&mut self, piece: &str) {
        if ends_with_command(&self.out) && piece.starts_with(|c: char| c.is_ascii_alphabetic() || c.is_whitespace()) {
            self.out.push_str("{}");
        }
        self.out.push_str(piece);
        self.math = false;
    }

    fn math(&mut self, piece: &str, in_math: bool) {
        if !in_math && self.math {
            self.out.pop();
        } else if !in_math {
            self.out.push('$');
        }
        if ends_with_command(&self.out) && piece.starts_with(|c: char| c.is_ascii_alphabetic()) {
            self.out.push(' ');
        }
        self.out.push_str(piece);
        if !in_math {
            self.out.push('$');
            self.math = true;
        }
    }

    /// Un signe de ponctuation, dans le texte ; faux si LaTeX ne l'écrit pas.
    fn mark(&mut self, u: &Unit, after_blank: bool) -> bool {
        if let Some(source) = self.known.signs.get(&u.text) {
            let source = source.clone();
            self.text(&source);
            return true;
        }
        let piece = match u.text.as_str() {
            "–" => "--",
            "—" => "---",
            "…" => "\\ldots{}",
            "‑" | "‐" => "-",
            "’" | "'" | "′" | "´" => "'",
            "‘" => "`",
            "“" | "„" => "``",
            "”" => "''",
            "\"" if after_blank => "``",
            "\"" => "''",
            "%" => "\\%",
            "&" => "\\&",
            "#" => "\\#",
            "_" => "\\_",
            "$" => "\\$",
            "{" => "\\{",
            "}" => "\\}",
            "\\" => "\\textbackslash{}",
            "^" => "\\textasciicircum{}",
            "°" | "º" => {
                self.math("^\\circ", false);
                return true;
            }
            s if s.is_ascii() || s.chars().all(|c| ('\u{a1}'..='\u{ff}').contains(&c)) => s,
            _ => return false,
        };
        self.text(piece);
        true
    }
}

/// Un texte sans équation ni citation.
fn plain_latex(text: &str) -> String {
    let known = Known::default();
    let units = units_in(text);
    render(&units, 0..units.len(), &known, false).map_or_else(|_| text.to_string(), |r| r.latex)
}

/// Les signes `range` d'une phrase de Word en LaTeX. La phrase entière sert à
/// reconnaître citations et renvois ; dans une équation (`in_math`), seuls
/// passent des nombres, des lettres et des opérateurs.
pub(super) fn render(units: &[Unit], range: Range<usize>, known: &Known, in_math: bool) -> Result<Rendered, Why> {
    let citations = if in_math { Vec::new() } else { known.citations(units) };
    let starts = |at: usize| citations.iter().find(|(r, _)| r.units.start == at).map(|(r, _)| r.form);
    // Le renvoi dont le numéro s'écrit ici : sa commande, et la fin du numéro.
    let reference = |at: usize| -> Option<Result<(&String, usize), Why>> {
        if in_math || units.get(at)?.formula.is_some() {
            return None;
        }
        let p = pointer_at(units, at)?;
        match known.refs.get(&p.to) {
            Some(Some(source)) => Some(Ok((source, p.number.end))),
            // Ce projet numérote ces renvois tout seul : un numéro en clair
            // serait faux à la première figure ajoutée.
            _ => known.refs.keys().any(|(class, _)| *class == p.to.0).then(|| Err(Why::new("ref", &text_of(&units[p.from..p.number.end])))),
        }
    };
    let math = || Why::new("math", "");
    let mut w = Writer { known, out: String::new(), said: String::new(), math: false };
    let mut i = range.start;
    while i < range.end {
        let u = &units[i];
        if let Some((run, cite)) = citations.iter().find(|(r, _)| r.units.contains(&i)) {
            let Some((latex, keys)) = cite else { return Err(known.missing(run)) };
            if run.units.start < i || run.units.end > range.end {
                return Err(Why::new("cite", &text_of(&units[run.units.clone()])));
            }
            w.text(latex);
            w.said.push_str(&said_cite(keys));
            i = run.units.end;
            continue;
        }
        // « \cref{fig:map} » écrit lui-même le mot qui annonce son numéro.
        let named = || (i + 1..range.end.min(i + 5)).find_map(|k| reference(k).filter(|r| matches!(r, Ok((source, _)) if worded(units, k, source) == Some(i))));
        if let Some(found) = reference(i).or_else(named) {
            let (source, end) = found?;
            w.text(source);
            w.said.push_str(&said_ref(source));
            i = end;
            continue;
        }
        w.said.push_str(&u.exact);
        if let (Some(formula), false) = (u.formula, in_math) {
            // Les morceaux d'une même équation, d'un seul tenant.
            let end = i + units[i..range.end].iter().take_while(|n| n.formula == Some(formula)).count();
            let mut latex = String::new();
            for (k, piece) in units[i..end].iter().enumerate() {
                if k > 0 {
                    w.said.push_str(&piece.exact);
                }
                let piece = piece.latex.as_deref().unwrap_or(&piece.text);
                if ends_with_command(&latex) && piece.starts_with(|c: char| c.is_ascii_alphabetic()) {
                    latex.push(' ');
                }
                latex.push_str(piece);
            }
            w.math(&latex, false);
            i = end;
            continue;
        }
        match u.kind {
            Kind::Space if in_math => w.out.push(' '),
            Kind::Space => {
                let after_number = i > range.start && is_number(&units[i - 1].text);
                let tied = match units.get(i + 1).filter(|_| i + 1 < range.end) {
                    Some(_) if starts(i + 1) == Some(Form::Paren) => known.ties_cites,
                    Some(_) if known.ties_refs && matches!(reference(i + 1), Some(Ok(_))) => true,
                    Some(next) => after_number && known.tied.contains(&next.text),
                    None => false,
                };
                w.text(if tied || u.text.contains('\u{a0}') { "~" } else { " " });
            }
            Kind::Math => w.math(u.latex.as_deref().ok_or_else(math)?, in_math),
            Kind::Word if in_math => {
                let mut chars = u.text.chars();
                match (chars.next(), chars.next()) {
                    (Some(c), _) if c.is_ascii_digit() => w.math(&u.text, true),
                    (Some(c), None) if c.is_ascii_alphabetic() => w.math(&u.text, true),
                    (Some(c), None) => w.math(&format!("\\{}", greek(c).ok_or_else(math)?), true),
                    _ => return Err(math()),
                }
            }
            Kind::Word => {
                for c in u.text.chars() {
                    match greek(c) {
                        Some(name) => w.math(&format!("\\{name}"), false),
                        None => w.text(c.encode_utf8(&mut [0; 4])),
                    }
                }
            }
            Kind::Mark if in_math => match u.text.as_str() {
                "%" => w.math("\\%", true),
                "-" => w.math("-", true),
                s if ".,;:()[]=+/".contains(s) => w.math(s, true),
                s => w.math(&math_sign(s).ok_or_else(math)?, true),
            },
            Kind::Mark => match math_sign(&u.text) {
                Some(sign) if !known.signs.contains_key(&u.text) => {
                    w.math(&sign, false);
                    // « −0,4 » : le nombre dans la même équation que son signe.
                    let mut k = i + 1;
                    let digits = |k: usize| k < range.end && units[k].kind == Kind::Word && is_number(&units[k].text);
                    while digits(k) || (k > i + 1 && k < range.end && units[k].text == "." && digits(k + 1)) {
                        w.math(&units[k].text, false);
                        w.said.push_str(&units[k].exact);
                        k += 1;
                    }
                    i = k;
                    continue;
                }
                _ => {
                    if !w.mark(u, i == 0 || units[i - 1].blank() || units[i - 1].text == "(") {
                        return Err(Why::new("latex", &u.text));
                    }
                }
            },
            Kind::Cite => return Err(Why::new("cite", &u.text)),
            Kind::Ref => return Err(Why::new("ref", "")),
            Kind::Open | Kind::Close | Kind::Silent => {}
        }
        i += 1;
    }
    let tied = known.ties_cites && starts(range.start) == Some(Form::Paren);
    Ok(Rendered { latex: w.out, said: w.said, tied })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn known(tex: &str) -> Known {
        let text = tex.to_string();
        Known::new(&super::super::tex::read_tex(Path::new("/m.tex"), &move |_| Some(text.clone())))
    }

    fn written(text: &str, known: &Known) -> Result<String, Why> {
        let units = units_in(text);
        render(&units, 0..units.len(), known, false).map(|r| r.latex)
    }

    fn latex(text: &str, known: &Known) -> Option<String> {
        written(text, known).ok()
    }

    fn work(key: &str, families: &[&str], year: &str) -> Reference {
        Reference { key: key.into(), families: families.iter().map(|f| f.to_string()).collect(), year: year.into(), ..Reference::default() }
    }

    fn with_bib(tex: &str, bib: Vec<Reference>) -> Known {
        let text = tex.to_string();
        let mut read = super::super::tex::read_tex(Path::new("/m.tex"), &move |_| Some(text.clone()));
        read.bib = bib;
        Known::new(&read)
    }

    #[test]
    fn typography_and_signs() {
        let k = Known::default();
        for (word, tex) in [
            ("2002–2023 is 5% \u{a0}w.e.", "2002--2023 is 5\\%~w.e."),
            ("by −0.004 (from −0.007 to 0.001)", "by $-0.004$ (from $-0.007$ to 0.001)"),
            ("9.0 ± 0.9 Gt yr⁻¹", "9.0 $\\pm$ 0.9 Gt yr$^{-1}$"),
            ("p < 0.05, ρ = 0.74", "p $<$ 0.05, $\\rho$ = 0.74"),
            ("“quoted” it’s A&B_c", "``quoted'' it's A\\&B\\_c"),
            ("Δα of 70°…", "$\\Delta\\alpha$ of 70$^\\circ$\\ldots{}"),
            ("a \"word\" here", "a ``word'' here"),
        ] {
            assert_eq!(latex(word, &k).as_deref(), Some(tex), "{word}");
        }
    }

    #[test]
    fn citations_in_every_form() {
        let k = known("\\citep{Ren_2021,wang2020,Cuffey_2010,Sierra_2022,Pu_2021a,Pu_2021b}");
        for (word, tex) in [
            ("dark (Ren et al. 2021).", "dark \\citep{Ren_2021}."),
            ("dark (Ren et al., 2021; Wang 2020).", "dark \\citep{Ren_2021,wang2020}."),
            ("Following Ren et al. (2021), we", "Following \\citet{Ren_2021}, we"),
            ("Cuffey and Paterson (2010) show", "\\citet{Cuffey_2010} show"),
            ("dark (e.g., Ren et al. 2021)", "dark \\citep[e.g.,][]{Ren_2021}"),
            ("dark (soot, Ren et al. 2021; see also Wang 2020)", "dark (soot, \\citealp{Ren_2021}; see also \\citealp{wang2020})"),
            ("as in (Pu et al. 2021b)", "as in \\citep{Pu_2021b}"),
            ("in June 2021 (July 2020)", "in June 2021 (July 2020)"),
        ] {
            assert_eq!(latex(word, &k).as_deref(), Some(tex), "{word}");
        }
        // Un ouvrage que le projet ne connaît pas, ou deux qui conviennent.
        assert_eq!(written("dark (Ren et al. 2021; Nobody et al. 2021)", &k), Err(Why::new("cite", "Nobody et al. 2021")));
        assert_eq!(written("dark (Pu et al. 2021)", &k), Err(Why::new("cite", "Pu et al. 2021")));
        assert_eq!(written("as Nobody et al. (2019, 2021) say", &k), Err(Why::new("cite", "Nobody et al. 2019; Nobody et al. 2021")));
    }

    #[test]
    fn the_bibliography_settles_what_keys_do_not_say() {
        let k = with_bib("\\parencite{x1}", vec![work("x1", &["Ren", "Li", "Wu"], "2021"), work("x2", &["Ren", "Wang"], "2021"), work("x3", &["Ren"], "2021")]);
        assert_eq!(latex("(Ren et al. 2021)", &k).as_deref(), Some("\\parencite{x1}"));
        assert_eq!(latex("(Ren and Wang 2021)", &k).as_deref(), Some("\\parencite{x2}"));
        assert_eq!(latex("Ren (2021)", &k).as_deref(), Some("\\textcite{x3}"));
    }

    #[test]
    fn organisations_are_read_as_the_bibliography_names_them() {
        let k = with_bib(
            "\\citep{rgi}",
            vec![
                work("rgi", &["RGI 7.0 Consortium"], "2023"),
                work("jaxa", &["Japan Aerospace Exploration Agency (JAXA)"], "2024"),
                work("nrcan", &["Natural Resources Canada"], "2026"),
                work("broeke", &["van den Broeke", "Box"], "2023"),
            ],
        );
        for (word, tex) in [
            ("outlines (RGI 7.0 Consortium 2023) of", "outlines \\citep{rgi} of"),
            ("(van den Broeke and Box 2023; RGI 7.0 Consortium, 2023)", "\\citep{broeke,rgi}"),
            ("data (Japan Aerospace Exploration Agency (JAXA) 2024).", "data \\citep{jaxa}."),
            ("The Natural Resources Canada (2026) maps", "The \\citet{nrcan} maps"),
        ] {
            assert_eq!(latex(word, &k).as_deref(), Some(tex), "{word}");
        }
    }

    #[test]
    fn a_key_that_says_nothing_is_learned_when_it_is_the_only_one_left() {
        let mut k = known("\\citep{Ren_2021,zq17}");
        let units = units_in("(Ren et al. 2021; Wang 2020)");
        let run = k.authors.runs_ending(&units, 0, units.len()).remove(0);
        let atom = |keys: &str| Atom { shown: keys.into(), ..super::super::tex::read_tex(Path::new("/m.tex"), &|_| Some("\\cite{a}".into())).atoms.remove(0) };
        k.learn_cite(&run, &atom("Ren_2021,zq17"));
        assert_eq!(latex("dark (Wang 2020)", &k).as_deref(), Some("dark \\citep{zq17}"));
        // La bibliographie dit que cette clé est à quelqu'un d'autre.
        let mut k = with_bib("\\citep{zq17}", vec![work("zq17", &["Zhou"], "2017")]);
        k.learn_cite(&run, &atom("Ren_2021,zq17"));
        assert_eq!(written("dark (Wang 2020)", &k), Err(Why::new("cite", "Wang 2020")));
    }

    #[test]
    fn blanks_are_tied_where_the_project_ties_them() {
        let mut k = known("dark~\\citep{Ren_2021} over 500~km in Fig.~\\ref{fig:a}");
        let seen = units_in("Figs. 1 and 2");
        for (at, source) in [("1", "\\ref{fig:a}"), ("2", "\\ref{fig:b}")] {
            let i = seen.iter().position(|u| u.text == at).unwrap();
            k.learn_ref(&seen, i..i + 1, source);
        }
        assert_eq!(latex("bright (Ren et al. 2021) over 300 km of 20 sites (Fig. 2)", &k).as_deref(), Some("bright~\\citep{Ren_2021} over 300~km of 20 sites (Fig.~\\ref{fig:b})"));
        let k = known("dark \\citep{Ren_2021} over 500 km");
        assert_eq!(latex("bright (Ren et al. 2021) over 300 km", &k).as_deref(), Some("bright \\citep{Ren_2021} over 300 km"));
    }

    #[test]
    fn numbers_become_the_references_they_were() {
        let mut k = Known::default();
        let seen = units_in("(Supplementary Fig. 4, Figs. 1b and 2)");
        for (at, source) in [("4", "\\SFsoot"), ("1", "\\ref{fig:map}"), ("2", "\\ref{fig:zones}")] {
            let i = seen.iter().position(|u| u.text == at).unwrap();
            k.learn_ref(&seen, i..i + 1, source);
        }
        assert_eq!(latex("see Fig. 2c and Supplementary Fig. 4", &k).as_deref(), Some("see Fig. \\ref{fig:zones}c and Supplementary Fig. \\SFsoot{}"));
        assert_eq!(latex("Table 2 has 4 rows", &k).as_deref(), Some("Table 2 has 4 rows"));
        assert_eq!(written("see Supplementary Figs. 4 and 7", &k), Err(Why::new("ref", "Supplementary Figs. 4 and 7")));
        // Des nombres qui ne sont pas des renvois.
        assert_eq!(latex("(Fig. 2 and 20 sites; Fig. 1), or 16.5% of 4", &k).as_deref(), Some("(Fig. \\ref{fig:zones} and 20 sites; Fig. \\ref{fig:map}), or 16.5\\% of 4"));
        assert_eq!(latex("Fig. 2a and 1b", &k).as_deref(), Some("Fig. \\ref{fig:zones}a and \\ref{fig:map}b"));
    }

    #[test]
    fn a_command_that_says_fig_replaces_the_word_too() {
        let mut k = Known::default();
        let seen = units_in("Fig. 1 and Fig. 2");
        for (at, source) in [("1", "\\cref{fig:map}"), ("2", "\\cref{fig:zones}")] {
            let i = seen.iter().position(|u| u.text == at).unwrap();
            k.learn_ref(&seen, i..i + 1, source);
        }
        assert_eq!(latex("see Fig. 2c, or Figs. 1 and 2", &k).as_deref(), Some("see \\cref{fig:zones}c, or \\cref{fig:map} and \\cref{fig:zones}"));
        assert_eq!(written("see Fig. 7", &k), Err(Why::new("ref", "Fig. 7")));
    }

    #[test]
    fn two_labels_in_one_place_are_the_same_reference() {
        let mut k = known("\\section{Melt}\\label{forcing}\\label{melt} Text. \\section{Limits}\\label{limits} See Sections~\\ref{melt}, \\ref{forcing} and~\\ref{limits}.");
        let seen = units_in("Section 3 and Section 4");
        let mut learn = |number: &str, source: &str| {
            let i = seen.iter().position(|u| u.text == number).unwrap();
            k.learn_ref(&seen, i..i + 1, source);
        };
        learn("3", "\\ref{melt}");
        learn("3", "\\ref{forcing}");
        learn("4", "\\ref{limits}");
        learn("4", "\\ref{melt}");
        assert_eq!(latex("in Section 3", &k).as_deref(), Some("in Section~\\ref{melt}"));
        assert_eq!(written("in Section 4", &k), Err(Why::new("ref", "Section 4")));
        // Les mêmes, dans un autre document : le `.aux` le dit.
        let mut tex = super::super::tex::read_tex(Path::new("/m.tex"), &|_| Some("See Sections~\\ref{melt} and~\\ref{forcing}.".into()));
        tex.labels = super::super::read_labels("\\newlabel{forcing}{{3}{1}{Melt}{section.3}{}}\\newlabel{melt}{{3}{1}{Melt}{section.3}{}}", "si");
        let mut k = Known::new(&tex);
        k.learn_ref(&seen, 2..3, "\\ref{forcing}");
        k.learn_ref(&seen, 2..3, "\\ref{melt}");
        assert_eq!(latex("in Section 3", &k).as_deref(), Some("in Section~\\ref{forcing}"));
    }

    #[test]
    fn inside_an_equation_only_numbers_letters_and_operators_pass() {
        let k = Known::default();
        let inside = |text: &str| {
            let units = units_in(text);
            render(&units, 0..units.len(), &k, true).ok().map(|r| r.latex)
        };
        assert_eq!(inside("0.75").as_deref(), Some("0.75"));
        assert_eq!(inside("≤ρ").as_deref(), Some("\\leq\\rho"));
        assert_eq!(inside("±a").as_deref(), Some("\\pm a"));
        assert_eq!(inside("roughly"), None);
    }

    #[test]
    fn the_projects_own_signs_are_kept() {
        let k = known("5~\\textdegree{}C and \\textdegree C");
        assert_eq!(latex("70° N", &k).as_deref(), Some("70\\textdegree{} N"));
    }
}
