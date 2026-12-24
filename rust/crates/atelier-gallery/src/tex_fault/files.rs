//! Ce qu'un document demande et ne trouve pas : un fichier, une étiquette, une
//! référence de la bibliographie.

use super::{
    Case, Explained, Fault, entries, names, pattern,
    sources::{Place, Source, Sources},
};
use crate::tex_log::{Issue, Severity};
use regex::{Captures, Regex};
use std::{path::Path, rc::Rc, sync::LazyLock};

const IMAGES: &[&str] = &["pdf", "png", "jpg", "jpeg", "eps"];

/// `Reference `fig:trend' on page 3 undefined` : son nom et sa clé.
static UNDEFINED: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"^(Reference|Citation) [`'](.+?)' (?:on page \S+ )?undefined"));

/// Un renvoi que la suite du document aurait trouvé.
pub fn may_come_later(issue: &Issue, sources: &Sources) -> bool {
    issue.severity == Severity::Warning
        && UNDEFINED
            .captures(&issue.message)
            .is_some_and(|found| match &found[1] {
                "Reference" => sources.labels().contains(&found[2]),
                _ => sources
                    .references()
                    .iter()
                    .any(|(key, ..)| *key == found[2]),
            })
}

/// Une bibliographie absente ou mal écrite se dit une fois : ni pour chaque
/// citation qu'elle emporte, ni pour la liste qui sort vide.
pub fn said_once(explained: &mut Vec<Explained>) {
    let starts = |one: &Explained, with: &str| one.issue.message.starts_with(with);
    let missing = explained
        .iter()
        .any(|one| starts(one, crate::tex_log::NO_BIBLIOGRAPHY));
    let known = missing
        || explained
            .iter()
            .any(|one| starts(one, "Citation ") || one.issue.severity == Severity::Error);
    explained
        .retain(|one| !(missing && starts(one, "Citation ") || known && starts(one, "Empty ")));
}

/// `asked` entre les accolades d'une commande, le plus près de l'arrêt.
fn between_braces(case: &Case, asked: &str) -> Option<Place> {
    let wanted = pattern(&format!(r"[{{,]\s*({})\s*[}},]", regex::escape(asked)));
    if let Some(source) = &case.source
        && let Some(line) = source.line(case.line)
    {
        let found = source
            .next(&wanted, line.start.saturating_sub(1))
            .filter(|span| span.end <= line.end);
        if let Some(span) = found.or_else(|| source.last(&wanted, line.end)) {
            return Some(source.place(span));
        }
    }
    let mut files = case.sources.chapters().iter();
    files.find_map(|source| source.next(&wanted, 0).map(|span| source.place(span)))
}

/// Le plus proche de `asked` parmi `known`, et de quoi le remplacer.
fn closest(fault: Fault, said: &str, asked: &str, known: &[String]) -> Fault {
    match names::nearest_key(asked, known.iter().map(String::as_str)) {
        Some((near, true)) => fault.hint(said, &[near]).fix(near),
        Some((near, false)) => fault.hint(said, &[near]),
        None => fault,
    }
}

pub fn missing(case: &Case, found: &Captures) -> Option<Fault> {
    let asked = &found[1];
    let (stem, kind) = asked.rsplit_once('.').unwrap_or((asked, ""));
    match kind {
        "sty" => {
            return Some(missing_package(
                case,
                stem,
                &names::packages().into_iter().collect::<Vec<_>>(),
            ));
        }
        "cls" => return Some(missing_class(case, stem)),
        _ => {}
    }
    let image = case.last(r"(\\includegraphics)");
    let input = case.last(r"(\\(?:input|include|subfile|InputIfFileExists|import))\b");
    let is_image = IMAGES.contains(&kind)
        || match (&image, &input) {
            (Some((_, image)), Some((_, input))) => image.start > input.start,
            (image, _) => image.is_some(),
        };
    if is_image {
        return Some(missing_image(case, asked));
    }
    Some(missing_text(case, asked.trim_end_matches(".tex")))
}

fn missing_package(case: &Case, name: &str, known: &[&str]) -> Fault {
    let place = case.sources.asked(name);
    let hint = if place.is_some() {
        "Il n'est pas installé dans votre LaTeX"
    } else {
        "Demandé par un autre paquet"
    };
    let fault = Fault::new("Paquet introuvable : `{}`", &[name])
        .hint(hint, &[])
        .at(place);
    if known.contains(&name) {
        fault
    } else {
        fault.meant(&alike(case, "sty", name, known))
    }
}

fn missing_class(case: &Case, name: &str) -> Fault {
    let known: Vec<&str> = names::CLASSES.split_whitespace().collect();
    let fault = Fault::new("Classe introuvable : `{}`", &[name])
        .hint("Elle n'est pas installée dans votre LaTeX", &[])
        .at(case.sources.asked(name));
    if known.contains(&name) {
        fault
    } else {
        fault.meant(&alike(case, "cls", name, &known))
    }
}

/// Les plus proches de `name` parmi les fichiers du projet, puis les noms connus.
fn alike(case: &Case, kind: &str, name: &str, known: &[&str]) -> Vec<String> {
    let mine = case.sources.listing(&[kind]);
    let mine = mine
        .iter()
        .filter_map(|file| Path::new(file).file_stem()?.to_str());
    let all = mine
        .map(|name| (name, 0))
        .chain(known.iter().map(|name| (*name, 1)));
    names::nearest(name, all)
        .into_iter()
        .map(str::to_string)
        .collect()
}

fn missing_image(case: &Case, asked: &str) -> Fault {
    let fault = Fault::new("Image introuvable : `{}`", &[asked]).at(between_braces(case, asked));
    let bare = Path::new(asked).extension().is_none();
    let files = case.sources.listing(IMAGES);
    // Comparées sans leur extension : `carte.png` est peut-être `carte.pdf`.
    let stem = without_extension(asked);
    if let Some(same) = files.iter().find(|file| without_extension(file) == stem) {
        return fault
            .hint("La plus proche : `{}`", &[same])
            .fix(same.clone());
    }
    let stems: Vec<String> = files.iter().map(|file| without_extension(file)).collect();
    let Some((near, sure)) = names::nearest_key(&stem, stems.iter().map(String::as_str)) else {
        return fault;
    };
    let whole = files
        .iter()
        .find(|file| without_extension(file) == near)
        .filter(|_| !bare);
    let near = whole.map_or(near, String::as_str);
    let fault = fault.hint("La plus proche : `{}`", &[near]);
    if sure { fault.fix(near) } else { fault }
}

fn missing_text(case: &Case, stem: &str) -> Fault {
    let place = between_braces(case, stem).or_else(|| between_braces(case, &format!("{stem}.tex")));
    let known: Vec<String> = case
        .sources
        .listing(&["tex"])
        .iter()
        .map(|file| without_extension(file))
        .collect();
    closest(
        Fault::new("Fichier introuvable : `{}`", &[&format!("{stem}.tex")]).at(place),
        "Le plus proche : `{}`",
        stem,
        &known,
    )
}

fn without_extension(file: &str) -> String {
    Path::new(file)
        .with_extension("")
        .to_string_lossy()
        .into_owned()
}

/// `\include` d'un fichier absent : TeX n'en fait pas une erreur, et le PDF
/// sort sans le chapitre.
pub fn missing_chapter(case: &Case, found: &Captures) -> Option<Fault> {
    static INCLUDE: LazyLock<Regex> = LazyLock::new(|| pattern(r"\\include\s*\{([^{}]*)\}"));
    // Il le dit aussi des fichiers qu'il écrit lui-même (`main.toc`).
    let mut asked = false;
    case.sources
        .each(&INCLUDE, |_, name, _| asked |= name.trim() == &found[1]);
    asked.then(|| missing_text(case, &found[1]))
}

pub fn unreadable_kind(case: &Case, found: &Captures) -> Option<Fault> {
    let (source, span) = case.last(r"\\includegraphics\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}")?;
    let asked = source.text[span.clone()].to_string();
    let fault = Fault::new("LaTeX ne lit pas les images `{}`", &[&found[1]]).at(source.place(span));
    let stem = without_extension(&asked);
    let same = case
        .sources
        .listing(IMAGES)
        .into_iter()
        .find(|file| without_extension(file) == stem.trim_start_matches("./"));
    Some(match same {
        Some(file) => fault.hint("`{}` existe déjà", &[&file]).fix(file),
        None => fault.hint("Enregistrez-la en PDF", &[]),
    })
}

pub fn broken_image(case: &Case, found: &Captures) -> Option<Fault> {
    static IMAGE: LazyLock<Regex> =
        LazyLock::new(|| pattern(r"\\includegraphics\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}"));
    let file = Path::new(&found[1]);
    let stem = file.file_stem()?;
    let mut place = None;
    case.sources.each(&IMAGE, |source, asked, span| {
        if Path::new(asked).file_stem() == Some(stem) {
            place.get_or_insert_with(|| source.place(span));
        }
    });
    let name = found[1].trim_start_matches("./");
    Some(
        Fault::new("Image illisible : `{}`", &[name])
            .hint("Le fichier est abîmé : exportez-la de nouveau", &[])
            .at(place),
    )
}

pub fn unknown_label(case: &Case, found: &Captures) -> Option<Fault> {
    let known: Vec<String> = case.sources.labels().into_iter().collect();
    let fault =
        Fault::new("Renvoi introuvable : `{}`", &[&found[1]]).at(between_braces(case, &found[1]));
    Some(closest(fault, "Le plus proche : `{}`", &found[1], &known))
}

pub fn unknown_citation(case: &Case, found: &Captures) -> Option<Fault> {
    let known: Vec<String> = case
        .sources
        .references()
        .into_iter()
        .map(|(key, ..)| key)
        .collect();
    let fault = Fault::new("Citation absente de la bibliographie : `{}`", &[&found[1]])
        .at(between_braces(case, &found[1]));
    Some(closest(fault, "La plus proche : `{}`", &found[1], &known))
}

pub fn label_twice(case: &Case, found: &Captures) -> Option<Fault> {
    let label = pattern(&format!(
        r"\\label\s*\{{\s*({})\s*\}}",
        regex::escape(&found[1])
    ));
    let mut places = Vec::new();
    case.sources
        .each(&label, |source, _, span| places.push(source.place(span)));
    let fault = Fault::new("Étiquette donnée deux fois : `{}`", &[&found[1]]);
    Some(match &places[..] {
        [first, second, ..] => already(fault, first, second).at(second.clone()),
        _ => fault,
    })
}

/// « Déjà l. 12 », avec le fichier quand c'en est un autre.
fn already(fault: Fault, first: &Place, second: &Place) -> Fault {
    let line = first.line.to_string();
    if first.file == second.file {
        fault.hint("Déjà l. {}", &[&line])
    } else {
        fault.hint(
            "Déjà dans {}, l. {}",
            &[first.file.trim_start_matches("./"), &line],
        )
    }
}

pub fn missing_bibliography(case: &Case, found: &Captures) -> Option<Fault> {
    let asked = found[1]
        .trim()
        .trim_start_matches("./")
        .trim_end_matches(".bib");
    let file = format!("{asked}.bib");
    let place = case
        .sources
        .bibliographies()
        .into_iter()
        .find(|(name, _)| *name == file)
        .map(|(_, place)| place);
    // `\bibliography{refs}` et `\addbibresource{refs.bib}`.
    let bare = place
        .as_ref()
        .is_none_or(|place| (place.to - place.from) as usize == asked.encode_utf16().count());
    let known: Vec<String> = case
        .sources
        .listing(&["bib"])
        .into_iter()
        .map(|file| if bare { without_extension(&file) } else { file })
        .collect();
    let fault = Fault::new("Bibliographie introuvable : `{}`", &[&file]).at(place);
    Some(closest(
        fault,
        "La plus proche : `{}`",
        if bare { asked } else { &file },
        &known,
    ))
}

pub fn missing_style(case: &Case, found: &Captures) -> Option<Fault> {
    let place = case.find_place(&format!(
        r"\\bibliographystyle\s*\{{\s*({})",
        regex::escape(&found[1])
    ));
    let mine: Vec<String> = case
        .sources
        .listing(&["bst"])
        .iter()
        .map(|file| without_extension(file))
        .collect();
    let known = mine.iter().map(|name| (name.as_str(), 0)).chain(
        names::BIBLIOGRAPHY_STYLES
            .split_whitespace()
            .map(|name| (name, 1)),
    );
    let near: Vec<String> = names::nearest(&found[1], known)
        .into_iter()
        .map(str::to_string)
        .collect();
    Some(
        Fault::new("Style de bibliographie introuvable : `{}`", &[&found[1]])
            .at(place)
            .meant(&near),
    )
}

pub fn repeated_entry(case: &Case, _: &Captures) -> Option<Fault> {
    let source = case.source.as_ref()?;
    let entry = entries::around(&source.text, source.line(case.line)?.end)?;
    let key = source.text[entry.key.clone()].to_string();
    let second = source.place(entry.key);
    let fault = Fault::new("Référence en double : `{}`", &[&key]);
    let first = case
        .sources
        .references()
        .into_iter()
        .find(|(name, ..)| name.eq_ignore_ascii_case(&key));
    let first = first
        .map(|(_, source, span)| source.place(span))
        .filter(|first| *first != second);
    Some(match first {
        Some(first) => already(fault, &first, &second).at(second),
        None => fault.at(second),
    })
}

/// BibTeX et biber s'arrêtent à la ligne qui suit la faute, ou à la fin de
/// l'entrée : on la relit.
pub fn broken_entry(case: &Case, _: &Captures) -> Option<Fault> {
    let source: &Rc<Source> = case.source.as_ref()?;
    let entry = entries::around(&source.text, source.line(case.line)?.end)?;
    let key = source.text[entry.key.clone()].to_string();
    Some(match entry.broken {
        Some(entries::Broken::Comma { field, after }) => {
            let last = source.text[..after].chars().next_back()?;
            let fault = Fault::new("Il manque une virgule après `{}`", &[&source.text[field]])
                .hint("Dans la référence `{}`", &[&key]);
            fault
                .at(source.place(after - last.len_utf8()..after))
                .fix(format!("{last},"))
        }
        Some(entries::Broken::Open { field, sign }) => {
            let closer = if source.text[sign..].starts_with('"') {
                "\""
            } else {
                "}"
            };
            let fault = Fault::new(
                "`{}` jamais refermé dans la référence `{}`",
                &[&source.text[field], &key],
            );
            fault
                .hint("Il manque `{}`", &[closer])
                .at(source.place(sign..sign + 1))
        }
        Some(entries::Broken::End) => Fault::new("Référence jamais refermée : `{}`", &[&key])
            .hint("Il manque `}` à la fin", &[])
            .at(source.place(entry.key)),
        None => Fault::new("Référence mal écrite : `{}`", &[&key]).at(source.place(entry.key)),
    })
}
