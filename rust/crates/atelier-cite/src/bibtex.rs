//! Une notice CSL-JSON en entrée BibTeX, que natbib et biblatex lisent.

use crate::latex::{from_markup, protect_capitals, to_ascii};
use serde_json::Value;

/// La mise en page des entrées d'un .bib : la nouvelle leur ressemble.
#[derive(Debug, Clone, PartialEq)]
pub struct Layout {
    pub indent: String,
    /// Largeur de la colonne des noms, quand les `=` sont alignés.
    pub names: Option<usize>,
    pub before_equals: String,
    pub after_equals: String,
    pub last_comma: bool,
    pub newline: &'static str,
    /// Accents en commandes.
    pub ascii: bool,
}

impl Default for Layout {
    fn default() -> Self {
        Self { indent: "  ".into(), names: None, before_equals: " ".into(), after_equals: " ".into(), last_comma: false, newline: "\n", ascii: false }
    }
}

fn text<'a>(data: &'a Value, name: &str) -> &'a str {
    data.get(name).and_then(Value::as_str).map(str::trim).unwrap_or("")
}

pub fn year(data: &Value) -> String {
    data.pointer("/issued/date-parts/0/0").and_then(Value::as_i64).map(|y| y.to_string()).unwrap_or_default()
}

fn family(name: &Value) -> &str {
    let family = text(name, "family");
    if family.is_empty() { text(name, "literal") } else { family }
}

fn thesis_kind(genre: &str) -> &'static str {
    let genre = genre.to_lowercase();
    if ["master", "m.sc", "msc", "maîtrise", "maitrise", "mémoire"].iter().any(|word| genre.contains(word)) { "mastersthesis" } else { "phdthesis" }
}

fn kind(data: &Value) -> &'static str {
    match text(data, "type") {
        "article-journal" | "article-magazine" | "article-newspaper" => "article",
        "book" => "book",
        "chapter" | "entry-encyclopedia" | "entry-dictionary" => "incollection",
        "paper-conference" => "inproceedings",
        "thesis" => thesis_kind(text(data, "genre")),
        "report" | "standard" => "techreport",
        _ => "misc",
    }
}

/// « Solberg, Ingrid », « {NASA Earth Observatory} ».
fn person(name: &Value) -> String {
    let (family, given) = (from_markup(family(name)), from_markup(text(name, "given")));
    let family = if given.is_empty() && family.contains([' ', ',', '~']) || format!(" {family} ").to_lowercase().contains(" and ") { format!("{{{family}}}") } else { family };
    match given.split_once(',') {
        _ if given.is_empty() => family,
        // « John, Jr. » : BibTeX veut le suffixe avant le prénom.
        Some((given, suffix)) => format!("{family}, {}, {}", suffix.trim(), given.trim()),
        None => format!("{family}, {given}"),
    }
}

fn people(data: &Value, role: &str) -> String {
    data.get(role).and_then(Value::as_array).map(|names| names.iter().map(person).filter(|n| !n.is_empty()).collect::<Vec<_>>().join(" and ")).unwrap_or_default()
}

/// « 112-130 », « 112 – 130 » → « 112--130 ».
fn pages(raw: &str) -> String {
    let dash = |c: char| matches!(c, '-' | '\u{2010}'..='\u{2015}' | '−');
    from_markup(&raw.split(dash).map(str::trim).filter(|part| !part.is_empty()).collect::<Vec<_>>().join("\u{1}")).replace('\u{1}', "--")
}

/// Adresse ou DOI, recopiés tels quels : `\url` et `\doi` les échappent.
fn verbatim(raw: &str) -> String {
    raw.replace('{', "%7B").replace('}', "%7D")
}

/// Les champs utiles, dans l'ordre où on les lit. Ni résumé, ni étiquettes, ni
/// chemin de fichier.
fn fields(data: &Value) -> Vec<(&'static str, String)> {
    let kind = kind(data);
    let plain = |name: &str| from_markup(text(data, name));
    let container = plain("container-title");
    let publisher = plain("publisher");
    let mut out = vec![
        ("author", people(data, "author")),
        ("title", protect_capitals(&plain("title"))),
        ("year", year(data)),
    ];
    let part_of_book = matches!(kind, "incollection" | "inproceedings");
    if part_of_book || people(data, "author").is_empty() {
        out.insert(2, ("editor", people(data, "editor")));
    }
    match kind {
        "article" => out.extend([("journal", container), ("volume", plain("volume")), ("number", plain("issue")), ("pages", pages(text(data, "page")))]),
        "book" | "incollection" | "inproceedings" => {
            if part_of_book {
                let book = if container.is_empty() { plain("event-title") } else { container };
                out.push(("booktitle", book));
            }
            out.extend([
                ("series", plain("collection-title")),
                ("volume", plain("volume")),
                ("edition", plain("edition")),
                ("pages", if part_of_book { pages(text(data, "page")) } else { String::new() }),
                ("publisher", publisher),
                ("address", plain("publisher-place")),
            ]);
        }
        "phdthesis" | "mastersthesis" => out.extend([("school", publisher), ("address", plain("publisher-place")), ("type", plain("genre"))]),
        "techreport" => out.extend([("institution", publisher), ("address", plain("publisher-place")), ("type", plain("genre")), ("number", plain("number"))]),
        _ => out.push(("howpublished", if publisher.is_empty() { container } else { publisher })),
    }
    let doi = verbatim(text(data, "DOI"));
    out.push(if doi.is_empty() { ("url", verbatim(text(data, "URL"))) } else { ("doi", doi) });
    out.retain(|(_, value)| !value.is_empty());
    out
}

/// L'entrée, sans saut de ligne à la fin. `None` : un signe ne s'écrit pas dans
/// ce fichier, qui n'est pas en UTF-8.
pub fn entry(data: &Value, key: &str, layout: &Layout) -> Option<String> {
    let mut lines = Vec::new();
    for (name, value) in fields(data) {
        let value = if layout.ascii { to_ascii(&value)? } else { value };
        let padded = match layout.names {
            Some(width) => format!("{name:0$}", width.max(name.len() + 1)),
            None => format!("{name}{}", layout.before_equals),
        };
        lines.push(format!("{}{padded}={}{{{value}}}", layout.indent, layout.after_equals));
    }
    let between = format!(",{}", layout.newline);
    let last = if layout.last_comma { "," } else { "" };
    Some(format!("@{}{{{key}{between}{}{last}{}}}", kind(data), lines.join(&between), layout.newline))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn made(data: Value) -> String {
        entry(&data, "cle", &Layout::default()).unwrap()
    }

    #[test]
    fn article_complet() {
        let data = json!({"id": 4, "type": "article-journal", "title": "Quantifying bare-ice extent across eastern Greenland with ERA5",
            "author": [{"family": "Solberg", "given": "Ingrid"}, {"family": "van den Broeke", "given": "Michiel R."}, {"family": "Nováková", "given": "Eva"}],
            "issued": {"date-parts": [[2022, 3]]}, "container-title": "Snow & Ice", "volume": "15", "issue": "4", "page": "2281–2297",
            "DOI": "10.5555/geo_2022%1", "URL": "https://example.org/x", "language": "en", "source": "Crossref"});
        assert_eq!(made(data), "@article{cle,\n  author = {Solberg, Ingrid and van den Broeke, Michiel R. and Nováková, Eva},\n  title = {Quantifying bare-ice extent across eastern {Greenland} with {ERA5}},\n  year = {2022},\n  journal = {Snow \\& Ice},\n  volume = {15},\n  number = {4},\n  pages = {2281--2297},\n  doi = {10.5555/geo_2022%1}\n}");
    }

    #[test]
    fn livre_chapitre_et_actes() {
        let editors = json!([{"family": "Cuffey", "given": "Kurt"}]);
        assert_eq!(
            made(json!({"type": "book", "title": "The physics of glaciers", "editor": editors, "issued": {"date-parts": [[2010]]}, "publisher": "Elsevier", "publisher-place": "Oxford", "edition": "4", "ISBN": "9"})),
            "@book{cle,\n  title = {The physics of glaciers},\n  editor = {Cuffey, Kurt},\n  year = {2010},\n  edition = {4},\n  publisher = {Elsevier},\n  address = {Oxford}\n}"
        );
        let chapter = made(json!({"type": "chapter", "title": "Snow", "author": editors, "editor": editors, "container-title": "Handbook of Snow", "page": "12"}));
        assert!(chapter.starts_with("@incollection{cle,") && chapter.contains("editor = {Cuffey, Kurt}") && chapter.contains("booktitle = {Handbook of Snow}") && chapter.contains("pages = {12}"), "{chapter}");
        let paper = made(json!({"type": "paper-conference", "title": "Dust", "event-title": "EGU General Assembly"}));
        assert!(paper.starts_with("@inproceedings{") && paper.contains("booktitle = {EGU General Assembly}"), "{paper}");
    }

    #[test]
    fn these_rapport_donnees_et_page_web() {
        let thesis = made(json!({"type": "thesis", "genre": "Mémoire de maîtrise", "title": "Fonte", "publisher": "Université Laval", "publisher-place": "Québec"}));
        assert!(thesis.starts_with("@mastersthesis{") && thesis.contains("school = {Université Laval}") && thesis.contains("type = {Mémoire de maîtrise}"), "{thesis}");
        assert!(made(json!({"type": "thesis", "title": "Fonte"})).starts_with("@phdthesis{"));
        let report = made(json!({"type": "report", "title": "Sea level", "author": [{"literal": "NASA Earth Observatory"}], "publisher": "NASA", "number": "12_b"}));
        assert!(report.contains("author = {{NASA Earth Observatory}}") && report.contains("institution = {NASA}") && report.contains("number = {12\\_b}"), "{report}");
        let data = made(json!({"type": "dataset", "title": "Albedo", "publisher": "PANGAEA", "DOI": "10.1594/P.1"}));
        assert!(data.starts_with("@misc{") && data.contains("howpublished = {PANGAEA}"), "{data}");
        assert!(made(json!({"type": "webpage", "title": "Glacier", "container-title": "GLIMS", "URL": "https://glims.org/a_b"})).contains("url = {https://glims.org/a_b}"));
    }

    #[test]
    fn noms_difficiles() {
        let name = |v: Value| person(&v);
        assert_eq!(name(json!({"family": "King", "given": "Martin, Jr."})), "King, Jr., Martin");
        assert_eq!(name(json!({"literal": "Environment and Climate Change Canada"})), "{Environment and Climate Change Canada}");
        assert_eq!(name(json!({"family": "Sand and Gravel", "given": "A."})), "{Sand and Gravel}, A.");
        assert_eq!(name(json!({"family": "Aristote", "given": ""})), "Aristote");
        assert_eq!(pages("S12 - S15"), "S12--S15");
        assert_eq!(pages("e2020JF005941"), "e2020JF005941");
    }

    #[test]
    fn mise_en_page_du_fichier() {
        let layout = Layout { indent: "\t".into(), names: Some(9), last_comma: true, newline: "\r\n", ascii: true, ..Layout::default() };
        let data = json!({"type": "article-journal", "title": "Étude", "container-title": "La Météorologie", "issued": {"date-parts": [[1999]]}});
        assert_eq!(entry(&data, "x1999", &layout).unwrap(), "@article{x1999,\r\n\ttitle    = {{\\'E}tude},\r\n\tyear     = {1999},\r\n\tjournal  = {La M{\\'e}t{\\'e}orologie},\r\n}");
        assert_eq!(entry(&json!({"title": "Лёд"}), "x", &layout), None);
    }
}
