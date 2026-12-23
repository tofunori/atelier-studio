//! La liste des références de Word, tenue à jour : un ouvrage que le .tex
//! cite et qu'elle n'a pas y entre à sa place, un ouvrage qu'il ne cite plus la
//! quitte, une fiche corrigée la corrige.
//!
//! Une entrée neuve s'écrit comme les autres : la façon de composer qui
//! redonne les entrées déjà là (`chicago`). Si aucune n'y parvient, rien ne
//! s'écrit et tout se signale.

use super::chicago::{EDITIONS, Edition};
use super::diff::Change;
use super::formula::uncommented;
use super::seeds::Seed;
use super::signs::Script;
use super::voice::Voice;
use crate::feedback::bib::{Name, Reference, plain, printed};
use crate::feedback::edits::fold;
use crate::feedback::merge::Page;
use crate::feedback::tex::{Kind, TexText, is_invisible};
use crate::math;
use crate::model::DocModel;
use crate::paste::RunIn;
use std::collections::{HashMap, HashSet};
use std::ops::Range;
use unicode_normalization::UnicodeNormalization as _;

/// « ———. 2026b. » : les auteurs de l'entrée d'avant.
const AGAIN: &str = "———";

/// Une entrée de la liste.
#[derive(Debug, Clone)]
pub(super) struct Entry {
    pub para: usize,
    /// La clé de sa fiche.
    pub key: Option<String>,
    /// Son année, avec sa lettre : « 2026a ».
    pub year: String,
    /// Ses auteurs, écrits devant l'année ; un tiret les remplace si `again`.
    names: String,
    again: bool,
}

/// Ce qu'il faut faire à la liste.
#[derive(Debug, Default)]
pub(super) struct Works {
    /// Les ouvrages qui manquent.
    pub fresh: Vec<(Seed, Vec<RunIn>)>,
    /// Leur adresse est un lien, comme dans les autres entrées.
    pub linked: bool,
    /// Les paragraphes de ceux que le .tex ne cite plus.
    pub gone: Vec<usize>,
    pub changes: Vec<Change>,
    /// Ceux qu'on ne sait pas écrire dans cette liste : la citation qui les
    /// demande.
    pub missing: Vec<(usize, String)>,
    /// Ceux que le .tex ne cite plus, et qui restent.
    pub spare: Vec<usize>,
}

/// Les ouvrages que cite le .tex, et la première citation de chacun.
pub(super) fn cited(tex: &TexText) -> HashMap<&str, usize> {
    let mut out = HashMap::new();
    for (k, a) in tex.atoms.iter().enumerate().filter(|(_, a)| a.kind == Kind::Cite) {
        a.shown.split(',').for_each(|key| {
            out.entry(key).or_insert(k);
        });
    }
    out
}

/// Les entrées de la liste de Word, chacune avec sa fiche.
pub(super) fn entries(page: &Page, model: &DocModel) -> Vec<Entry> {
    let cited = cited(page.tex);
    let cards: Vec<Card> = page.tex.bib.iter().map(Card::new).collect();
    let mut taken: HashSet<&str> = HashSet::new();
    let mut out: Vec<Entry> = Vec::new();
    for para in page.doc.references.clone() {
        let last = out.last().map_or("", |e| e.names.as_str());
        let (text, again) = told(&model.paragraphs[para].text, last);
        if text.is_empty() {
            continue;
        }
        let (doi, start, words) = (doi_in(&text), fold(&text), words(&text));
        // Deux fiches du même ouvrage : celle que cite le .tex.
        let score = |c: &Card| {
            let same = doi.is_some() && c.doi == doi;
            (same || c.is_told(&start, &words)).then_some((same, cited.contains_key(c.r.key.as_str()), !taken.contains(c.r.key.as_str())))
        };
        let best = cards.iter().filter_map(|c| Some((score(c)?, c.r))).max_by_key(|x| x.0).map(|x| x.1);
        let dated = |r: &Reference| if r.year.is_empty() { Some(r.dated()).filter(|y| text.contains(y.as_str())) } else { year_in(&text, &r.year) };
        let year = best.and_then(dated).or_else(|| (1500..2100).filter_map(|y| year_in(&text, &y.to_string())).next()).unwrap_or_default();
        taken.extend(best.map(|r| r.key.as_str()));
        let names = if again { last } else { text.split_once(year.as_str()).map_or("", |t| t.0) };
        out.push(Entry { para, key: best.map(|r| r.key.clone()), names: names.trim_end_matches([' ', '.']).into(), year, again });
    }
    out
}

/// Une fiche, prête à être reconnue.
struct Card<'a> {
    r: &'a Reference,
    doi: Option<String>,
    /// Par quoi elle peut commencer : son premier auteur (« Roy, Camille »,
    /// « Camille Roy », « C. Roy »), sinon son titre.
    opens: Vec<String>,
    title: Vec<String>,
}

impl Card<'_> {
    fn new(r: &Reference) -> Card<'_> {
        let title = titled(r);
        let opens = match authors(r).first() {
            Some(n) => {
                let initials: String = n.given.split([' ', '-']).filter_map(|w| w.chars().next()).collect();
                ["", &n.given, &initials].map(|given| fold(&format!("{given}{}", n.family))).into()
            }
            None => vec![fold(&title)],
        };
        Card { r, doi: r.doi().map(|d| d.to_lowercase()), opens, title: words(&title).into_iter().collect() }
    }

    /// Cette entrée commence par son auteur et dit son titre ; son année aussi,
    /// si toutes deux en ont une.
    fn is_told(&self, start: &str, words: &HashSet<String>) -> bool {
        let lettered = |w: &str| w.len() < 2 && w.chars().all(char::is_alphabetic);
        let any = |w: &String| w.get(..4).and_then(|y| y.parse().ok()).is_some_and(|y| (1500..2100).contains(&y)) && lettered(&w[4..]);
        let same = |w: &String| w.strip_prefix(self.r.year.as_str()).is_some_and(lettered);
        let dated = self.r.year.is_empty() || words.iter().any(same) || !words.iter().any(any);
        let told = self.title.iter().filter(|w| words.contains(*w)).count();
        let opens = self.opens.iter().any(|o| !o.is_empty() && start.starts_with(o));
        opens && !self.title.is_empty() && told * 10 >= self.title.len() * 9 && dated
    }
}

/// Ses auteurs ; à défaut, ses éditeurs.
fn authors(r: &Reference) -> Vec<Name> {
    r.names(if r.field("author").is_some() { "author" } else { "editor" }).0
}

fn titled(r: &Reference) -> String {
    plain(&printed(r.field("title").unwrap_or_default()))
}

/// Ce que dit une entrée, ses auteurs rétablis, et si un tiret en tient lieu.
fn told(text: &str, last: &str) -> (String, bool) {
    let text = flat(text);
    match text.strip_prefix(AGAIN).filter(|_| !last.is_empty()) {
        Some(rest) => (format!("{last}{rest}"), true),
        None => (text, false),
    }
}

/// Sur une ligne, sans les signes qui ne se voient pas.
fn flat(text: &str) -> String {
    let seen: String = text.nfc().filter(|&c| !is_invisible(c)).collect();
    seen.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn words(text: &str) -> HashSet<String> {
    text.split(|c: char| !c.is_alphanumeric()).map(fold).filter(|w| !w.is_empty()).collect()
}

/// Ses lettres et ses chiffres, accents compris.
fn letters(text: &str) -> String {
    text.nfc().flat_map(char::to_lowercase).filter(|c| c.is_alphanumeric()).collect()
}

fn doi_in(text: &str) -> Option<String> {
    let at = text.match_indices("10.").map(|x| x.0).find(|&at| text[at + 3..].starts_with(|c: char| c.is_ascii_digit()) && text[at..].split(' ').next().is_some_and(|d| d.contains('/')))?;
    Some(text[at..].split(' ').next()?.trim_end_matches(['.', ',', ';']).to_lowercase())
}

/// Cette année dans l'entrée, avec sa lettre.
fn year_in(text: &str, year: &str) -> Option<String> {
    let solid = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
    text.match_indices(year).filter(|_| !year.is_empty()).find_map(|(at, _)| {
        let rest = &text[at + year.len()..];
        let letter = rest.chars().next().filter(char::is_ascii_lowercase);
        let after = rest.chars().nth(usize::from(letter.is_some()));
        (!solid(text[..at].chars().next_back()) && !solid(after)).then(|| format!("{year}{}", letter.map(String::from).unwrap_or_default()))
    })
}

/// De quoi classer un ouvrage : ses auteurs, son année, son titre.
type Rank = (Vec<String>, String, String);

fn rank(r: &Reference, year: &str) -> Rank {
    let names = authors(r);
    let title = fold(&titled(r));
    let first = if names.is_empty() { vec![title.clone()] } else { names.iter().flat_map(|n| [fold(&n.family), fold(&n.given)]).collect() };
    (first, year.into(), title)
}

/// D'après l'entrée seule : « Roy, Camille, and Alex Martin. 2024. »
fn rank_of(text: &str, year: &str) -> Rank {
    let (names, title) = text.split_once(year).filter(|_| !year.is_empty()).unwrap_or((text, ""));
    let name = |part: &str| fold(part.trim().trim_start_matches("and "));
    (names.split(',').map(name).filter(|n| !n.is_empty()).collect(), year.into(), fold(title))
}

/// Une ligne de la liste, une fois à jour.
struct Line<'a> {
    rank: Rank,
    /// Ses auteurs, tels que la liste les écrit.
    names: String,
    says: Says<'a>,
}

enum Says<'a> {
    /// Une entrée de Word, et sa fiche.
    Old(&'a Entry, Option<&'a Reference>),
    /// Un ouvrage qui manque, son année, le paragraphe qu'il suit.
    New(&'a Reference, String, Option<usize>),
}

struct List<'a, 'p> {
    page: &'a Page<'p>,
    model: &'a DocModel,
    voice: &'a Voice<'a, 'p>,
    edition: Option<Edition>,
    /// Les entrées qu'elle redonne au signe près.
    exact: HashSet<usize>,
}

pub(super) fn works(page: &Page, script: &Script, voice: &Voice) -> Works {
    let mut out = Works::default();
    let (model, entries) = (script.model, &voice.list);
    let bib: HashMap<&str, &Reference> = page.tex.bib.iter().rev().map(|r| (r.key.as_str(), r)).collect();
    let work = |e: &Entry| e.key.as_deref().and_then(|k| bib.get(k).copied());
    let known: Vec<(&Entry, &Reference)> = entries.iter().filter_map(|e| Some((e, work(e)?))).collect();
    if entries.is_empty() || page.tex.bib.is_empty() {
        return out;
    }
    // Zotero ou Word composent leur liste eux-mêmes ; une liste faite d'autres
    // ouvrages n'est pas celle de cette bibliographie.
    let field = |e: &Entry| model.paragraphs[e.para].segments.iter().any(|s| s.kind == "field" && s.label.as_deref() != Some("hyperlink"));
    let ours = known.len() * 2 >= entries.len() && !entries.iter().any(field);
    let list = List::new(page, model, voice, if ours { &known } else { &[] });

    let cited = cited(page.tex);
    let named = |key: &str| cited.contains_key(key) || mentioned(page.tex, key);
    let names = |r: &Reference| list.edition.map(|e| e.authors(r).trim_end_matches('.').to_string());
    let mut lines: Vec<Line> = Vec::new();
    for e in entries {
        match work(e) {
            Some(r) if !named(&r.key) => if ours { &mut out.gone } else { &mut out.spare }.push(e.para),
            Some(r) => lines.push(Line { rank: rank(r, &e.year), names: names(r).unwrap_or(e.names.clone()), says: Says::Old(e, Some(r)) }),
            None => {
                out.spare.push(e.para);
                let text = told(&model.paragraphs[e.para].text, &e.names).0;
                lines.push(Line { rank: rank_of(&text, &e.year), names: e.names.clone(), says: Says::Old(e, None) });
            }
        }
    }

    let mut missing: Vec<(&str, usize)> = cited.into_iter().filter(|(key, _)| bib.contains_key(key) && !entries.iter().any(|e| e.key.as_deref() == Some(key))).collect();
    missing.sort_by_key(|x| x.1);
    let mut fresh: Vec<Line> = Vec::new();
    for (key, atom) in missing {
        let r = bib[key];
        let (short, year) = voice.work(key).unwrap_or_else(|| (titled(r), r.dated()));
        let sound = |e: Edition| e.write(r, &year, false).iter().filter_map(|r| r.latex.as_deref()).all(|l| math::check_latex(l).is_ok());
        if list.edition.is_some_and(sound) {
            fresh.push(Line { rank: rank(r, &year), names: names(r).unwrap_or_default(), says: Says::New(r, year, None) });
        } else {
            out.missing.push((atom, format!("{short} {year}").trim().to_string()));
        }
    }
    fresh.sort_by(|a, b| a.rank.cmp(&b.rank));
    let last = model.paragraphs.len() - 1;
    let ends = (0..=last).rev().take_while(|p| out.gone.contains(p)).last();
    let mut seats: Vec<Vec<Line>> = (0..=lines.len()).map(|_| Vec::new()).collect();
    for mut line in fresh {
        let seat = seat(&lines, &line.rank);
        let before = seat.checked_sub(1).and_then(|n| if let Says::Old(e, _) = &lines[n].says { Some(e.para) } else { None });
        let mut after = before.or(entries[0].para.checked_sub(1));
        // Ce qui part à la toute fin emporte la fin du paragraphe d'avant.
        if ends.is_some_and(|p| after.map_or(0, |a| a + 1) == p) {
            after = Some(last);
        }
        if let Says::New(.., place) = &mut line.says {
            *place = after;
        }
        seats[seat].push(line);
    }
    // Des auteurs qui se répètent : un tiret, si cette liste en met.
    let repeats = known.windows(2).any(|w| !w[1].0.again && names(w[0].1) == names(w[1].1));
    let dashes = entries.iter().any(|e| e.again) || list.edition.is_some_and(|e| e.older) && !repeats;
    let mut lines = lines.into_iter();
    let mut said = String::new();
    for line in seats.into_iter().flat_map(|new| new.into_iter().chain(lines.next()).collect::<Vec<_>>()) {
        let again = dashes && !line.names.is_empty() && line.names == said;
        said = line.names;
        match line.says {
            Says::Old(e, r) => out.changes.extend(list.corrected(e, r, again)),
            Says::New(r, year, after) => {
                let near = after.unwrap_or(0);
                let like = entries.iter().map(|e| e.para).min_by_key(|p| (!list.exact.contains(p), p.abs_diff(near))).unwrap_or(near);
                out.fresh.extend(list.edition.map(|e| (Seed { after, like }, e.write(r, &year, again))));
            }
        }
    }
    let link = |e: &&Entry| model.paragraphs[e.para].segments.iter().any(|s| s.link.is_some());
    out.linked = entries.iter().filter(link).count() * 2 > entries.len();
    out
}

/// Où entre un ouvrage : là où le moins d'entrées se retrouvent du mauvais
/// côté.
fn seat(kept: &[Line], new: &Rank) -> usize {
    let wrong = |at: usize| kept[..at].iter().filter(|k| k.rank > *new).count() + kept[at..].iter().filter(|k| k.rank < *new).count();
    (0..=kept.len()).rev().min_by_key(|&at| wrong(at)).unwrap_or(0)
}

/// Le .tex nomme-t-il cette clé là où on ne lit pas (une note, une macro) ?
fn mentioned(tex: &TexText, key: &str) -> bool {
    let part = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | ':' | '.' | '/' | '+'));
    let here = |line: &str| line.match_indices(key).any(|(at, _)| !part(line[..at].chars().next_back()) && !part(line[at + key.len()..].chars().next()));
    tex.files.iter().flat_map(|f| f.text.lines()).map(uncommented).any(|l| here(l) || l.contains("\\nocite{*}"))
}

impl<'a, 'p> List<'a, 'p> {
    /// `known` : les entrées dont on a la fiche.
    fn new(page: &'a Page<'p>, model: &'a DocModel, voice: &'a Voice<'a, 'p>, known: &[(&Entry, &Reference)]) -> List<'a, 'p> {
        let said = |runs: &[RunIn]| flat(&runs.iter().map(|r| r.text.as_str()).collect::<String>());
        let same = |edition: &Edition| -> HashSet<usize> { known.iter().filter(|(e, r)| said(&edition.write(r, &e.year, e.again)) == flat(&model.paragraphs[e.para].text)).map(|x| x.0.para).collect() };
        let best = EDITIONS.iter().rev().map(|e| (same(e), *e)).max_by_key(|x| x.0.len());
        // Quelques entrées ont pu être retouchées à la main, ou leur fiche.
        let enough = |n: usize| n * 10 >= known.len() * 7 || n > 1 && n + 1 >= known.len();
        match best.filter(|(exact, _)| !exact.is_empty() && enough(exact.len())) {
            Some((exact, edition)) => List { page, model, voice, edition: Some(edition), exact },
            None => List { page, model, voice, edition: None, exact: HashSet::new() },
        }
    }

    /// Ce qui change dans une entrée dont la fiche dit autre chose, ou que
    /// ses auteurs quittent ou rejoignent.
    fn corrected(&self, e: &Entry, r: Option<&Reference>, again: bool) -> Option<Change> {
        let raw = &self.model.paragraphs[e.para].text;
        let said = |again: bool| if again { AGAIN } else { e.names.as_str() };
        let turned = (e.again != again && raw.starts_with(said(e.again))).then(|| {
            let new = RunIn { text: said(again).into(), ..RunIn::default() };
            Change { from: (e.para, 0), to: (e.para, said(e.again).chars().count()), new: vec![vec![new]], atom: None }
        });
        let (Some(edition), Some(r)) = (self.edition, r) else { return turned };
        let year = self.voice.work(&r.key).map_or_else(|| e.year.clone(), |w| w.1);
        if self.exact.contains(&e.para) && year == e.year || tells(&edition, r, &year, &told(raw, &e.names).0) {
            return turned;
        }
        let new = edition.write(r, &year, again);
        let (old, all): (Vec<char>, Vec<char>) = (raw.chars().collect(), new.iter().flat_map(|r| r.text.chars()).collect());
        if new.iter().any(|r| r.latex.is_some()) || self.page.doc.has_image[e.para] {
            return None;
        }
        // Du premier au dernier mot qui diffère.
        let most = old.len().min(all.len());
        let inside = |v: &[char], at: usize| at > 0 && at < v.len() && v[at - 1].is_alphanumeric() && v[at].is_alphanumeric();
        let mut head = (0..most).take_while(|&k| old[k] == all[k]).count();
        while inside(&old, head) || inside(&all, head) {
            head -= 1;
        }
        let mut tail = (0..most - head).take_while(|&k| old[old.len() - 1 - k] == all[all.len() - 1 - k]).count();
        while inside(&old, old.len() - tail) || inside(&all, all.len() - tail) {
            tail -= 1;
        }
        Some(Change { from: (e.para, head), to: (e.para, old.len() - tail), new: vec![part(&new, head..all.len() - tail)], atom: None })
    }
}

/// Tout ce que dit la fiche est dans l'entrée ; sa ponctuation et sa casse ne
/// comptent pas.
fn tells(edition: &Edition, r: &Reference, year: &str, text: &str) -> bool {
    let said = letters(text);
    let has = |part: &str| said.contains(&letters(part));
    let field = |names: &[&str]| r.first(names).is_none_or(|v| printed(v).split(|x| x.0.latex.is_some() || x.0.sub || x.0.sup).all(|runs| has(&plain(runs))));
    let page = r.field("pages").map(|p| plain(&printed(p))).unwrap_or_default();
    let doi = r.doi().is_none_or(|d| doi_in(text) == Some(d.to_lowercase()));
    // Sans année dans la fiche, celle de l'entrée reste.
    let dated = match year.get(..4).filter(|y| y.parse::<u32>().is_ok()) {
        Some(number) => year_in(text, number).as_deref() == Some(year),
        None => year == "n.d." || has(year),
    };
    has(&edition.authors(r)) && dated && field(&["title"]) && field(&["journal", "journaltitle", "booktitle"]) && field(&["volume"]) && has(page.split(['–', '-']).next().unwrap_or_default()) && doi
}

/// Ces caractères d'un passage.
fn part(runs: &[RunIn], at: Range<usize>) -> Vec<RunIn> {
    let mut next = 0;
    let mut out = Vec::new();
    for r in runs {
        let from = next;
        next += r.text.chars().count();
        let (start, end) = (at.start.clamp(from, next), at.end.clamp(from, next));
        if start < end {
            out.push(RunIn { text: r.text.chars().skip(start - from).take(end - start).collect(), ..r.clone() });
        }
    }
    out
}
