//! Une fiche de la bibliographie, lue comme elle s'imprime.

use super::tex::{Kind, TexText};
use crate::paste::RunIn;

/// Un ouvrage de la bibliographie du projet.
#[derive(Debug, Clone, Default)]
pub struct Reference {
    pub key: String,
    /// Noms de famille de ses auteurs, dans l'ordre.
    pub families: Vec<String>,
    pub year: String,
    /// Le type de sa fiche, en minuscules : `article`, `book`…
    pub kind: String,
    /// Ses champs, tels que le .bib les écrit.
    pub fields: Vec<(String, String)>,
}

/// Un auteur : « Roderik S. W. », « van de Wal ». Un organisme n'a que son
/// nom.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Name {
    pub given: String,
    pub family: String,
    /// « Jr. »
    pub suffix: String,
}

impl Reference {
    /// Une fiche du .bib ; `fields` : ses champs dans l'ordre, sans leurs
    /// délimiteurs.
    pub fn read(kind: &str, key: &str, fields: Vec<(String, String)>) -> Reference {
        let mut out = Reference { key: key.into(), kind: kind.to_lowercase(), fields, ..Reference::default() };
        out.families = out.names(if out.field("author").is_some() { "author" } else { "editor" }).0.into_iter().map(|n| n.family).collect();
        let year = out.first(&["year", "date"]).unwrap_or_default();
        out.year = year.chars().filter(char::is_ascii_digit).take(4).collect();
        out
    }

    pub(super) fn field(&self, name: &str) -> Option<&str> {
        self.fields.iter().find(|f| f.0 == name).map(|f| f.1.trim()).filter(|v| !v.is_empty())
    }

    /// Le premier de ces champs qu'elle a.
    pub(super) fn first(&self, names: &[&str]) -> Option<&str> {
        names.iter().find_map(|n| self.field(n))
    }

    /// Les noms de ce champ ; vrai s'il finit par « and others ».
    pub(super) fn names(&self, field: &str) -> (Vec<Name>, bool) {
        let words = split_open(self.field(field).unwrap_or(""), char::is_whitespace);
        let mut all: Vec<Name> = words.split(|w| w.eq_ignore_ascii_case("and")).filter(|w| !w.is_empty()).map(|w| name(&w.join(" "))).collect();
        let more = all.last().is_some_and(|n| n.given.is_empty() && n.family == "others");
        all.truncate(all.len() - usize::from(more));
        (all, more)
    }

    /// Son année telle qu'elle s'imprime : « 2024 », « in press » ; « n.d. »
    /// si la fiche ne la dit pas.
    pub(super) fn dated(&self) -> String {
        let said = || self.first(&["year", "date"]).map(|y| plain(&printed(y))).filter(|y| !y.is_empty());
        if self.year.is_empty() { said().unwrap_or("n.d.".into()) } else { self.year.clone() }
    }

    pub(super) fn doi(&self) -> Option<String> {
        let raw = |name| self.field(name).map(bare_link);
        let doi = raw("doi").or_else(|| raw("url").filter(|u| u.contains("doi.org/10.")))?;
        doi.find("10.").map(|at| doi[at..].trim_end_matches(['.', ',']).to_string())
    }

    pub(super) fn url(&self) -> Option<String> {
        self.field("url").map(bare_link)
    }
}

/// Coupe `text` hors de ses accolades.
fn split_open(text: &str, at: impl Fn(char) -> bool) -> Vec<&str> {
    let mut depth = 0i32;
    let parts = text.split(|c: char| {
        depth += i32::from(c == '{') - i32::from(c == '}');
        depth == 0 && at(c)
    });
    parts.map(str::trim).filter(|p| !p.is_empty()).collect()
}

/// « van den Broeke, Michiel », « Michiel van den Broeke », « Hunt, Jr.,
/// Raymond » ; un organisme entre accolades reste entier.
fn name(raw: &str) -> Name {
    let text = |t: &str| plain(&printed(t));
    match split_open(raw, |c| c == ',').as_slice() {
        [family, suffix, given, ..] => Name { given: text(given), family: text(family), suffix: text(suffix) },
        [family, given] => Name { given: text(given), family: text(family), suffix: String::new() },
        [all] => {
            let words = split_open(all, char::is_whitespace);
            let last = words.len().saturating_sub(1);
            let from = words[..last].iter().position(|w| w.starts_with(char::is_lowercase)).unwrap_or(last);
            Name { given: text(&words[..from].join(" ")), family: text(&words[from..].join(" ")), suffix: String::new() }
        }
        [] => Name::default(),
    }
}

/// Une adresse n'est pas du LaTeX, à ses échappements près.
fn bare_link(raw: &str) -> String {
    let inner = raw.trim().strip_prefix("\\url{").and_then(|r| r.strip_suffix('}')).unwrap_or(raw);
    inner.replace('\\', "").replace(['{', '}'], "").trim().to_string()
}

/// Un champ signe par signe, tel qu'il s'imprime ; vrai : entre accolades, sa
/// casse reste.
pub(super) fn printed(value: &str) -> Vec<(RunIn, bool)> {
    // Dans une fiche, « % » n'ouvre pas de commentaire.
    let value = value.replace("\\%", "%").replace('%', "\\%");
    let mut out: Vec<(RunIn, bool)> = Vec::new();
    // Les groupes ouverts : ce qui s'y écrit est-il en italique ?
    let mut open: Vec<bool> = Vec::new();
    let mut formula = None;
    for a in TexText::default().reread(&value) {
        let source = &value[a.start..a.end];
        let i = open.last().copied().unwrap_or(false);
        let run = RunIn { text: a.shown.clone(), i, ..RunIn::default() };
        match a.kind {
            Kind::Open if a.math.is_none() => open.push(match source.trim_end_matches('{') {
                "\\emph" | "\\textit" => !i,
                _ => i,
            }),
            Kind::Close if a.math.is_none() => {
                open.pop();
            }
            Kind::Space => out.push((RunIn { text: " ".into(), ..run }, false)),
            Kind::Word | Kind::Mark => out.push((run, !open.is_empty())),
            // Une adresse : `\url{…}`.
            Kind::Ref if !run.is_blank() => out.push((run, true)),
            Kind::Math => match (a.shown.strip_prefix('^'), a.shown.strip_prefix('_')) {
                (Some(up), _) if plain_script(up) => out.push((RunIn { text: up.into(), sup: true, ..run }, true)),
                (_, Some(down)) if plain_script(down) => out.push((RunIn { text: down.into(), sub: true, ..run }, true)),
                _ if formula == Some(a.math) => {}
                // Le reste de l'équation part avec elle.
                _ => {
                    formula = Some(a.math);
                    let whole = a.math.map_or(source, |(from, to)| value[from..to].trim_matches('$'));
                    out.push((RunIn { text: String::new(), latex: Some(whole.into()), ..run }, true));
                }
            },
            _ => {}
        }
    }
    out
}

fn plain_script(script: &str) -> bool {
    !script.contains(['^', '_', '\\', '{'])
}

/// Son texte seul.
pub(super) fn plain(runs: &[(RunIn, bool)]) -> String {
    let text: String = runs.iter().map(|(r, _)| r.latex.as_deref().unwrap_or(&r.text)).collect();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn work(kind: &str, fields: &[(&str, &str)]) -> Reference {
        Reference::read(kind, "roy2024", fields.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect())
    }

    #[test]
    fn names_are_read_as_bibtex_reads_them() {
        let r = work("Article", &[("author", "van den Berg, Camille L. and Lou {\\'E}ric de Haas and {Service des glaciers} and Hunt, Jr., Raymond and others"), ("date", "2024-05-03")]);
        let (names, more) = r.names("author");
        let name = |given: &str, family: &str, suffix: &str| Name { given: given.into(), family: family.into(), suffix: suffix.into() };
        assert_eq!(names, [name("Camille L.", "van den Berg", ""), name("Lou Éric", "de Haas", ""), name("", "Service des glaciers", ""), name("Raymond", "Hunt", "Jr.")]);
        assert!(more);
        assert_eq!((r.kind.as_str(), r.year.as_str()), ("article", "2024"));
        assert_eq!(r.families, ["van den Berg", "de Haas", "Service des glaciers", "Hunt"]);
        // Sans auteur, ce sont ceux qui l'ont dirigé.
        assert_eq!(work("book", &[("editor", "Roy, Camille")]).families, ["Roy"]);
    }

    #[test]
    fn a_field_reads_as_it_prints() {
        let shown = |v: &str| plain(&printed(v));
        assert_eq!(shown("Snow and Ice: {A} User's Guide, 2002--2023"), "Snow and Ice: A User’s Guide, 2002–2023");
        assert_eq!(shown("Available at \\url{https://example.org/a\\_b%20c}"), "Available at https://example.org/a_b%20c");
        assert_eq!(shown("M{\\\"u}ller, Wi\\'sniewski, \\v{Z}ak, Ko\\c{c}, {\\'{\\i}}, \\O degaard \\& 5\\% of it"), "Müller, Wiśniewski, Žak, Koç, í, Ødegaard & 5% of it");
        let runs = printed("PM$_{2.5}$ \\emph{in situ}");
        let seen: Vec<(&str, bool, bool)> = runs.iter().map(|(r, _)| (r.text.as_str(), r.sub, r.i)).collect();
        assert_eq!(seen, [("PM", false, false), ("2.5", true, false), (" ", false, false), ("in", false, true), (" ", false, true), ("situ", false, true)]);
    }

    #[test]
    fn a_year_can_be_said_in_words() {
        let dated = |fields: &[(&str, &str)]| work("article", fields).dated();
        assert_eq!([dated(&[("date", "2024-05")]), dated(&[("year", "{in press}")]), dated(&[])], ["2024", "in press", "n.d."]);
    }

    #[test]
    fn a_link_keeps_its_signs() {
        let r = work("misc", &[("url", "https://example.org/a%20b/c\\_d")]);
        assert_eq!((r.doi(), r.url().as_deref()), (None, Some("https://example.org/a%20b/c_d")));
        assert_eq!(work("article", &[("doi", "https://doi.org/10.1000/x.1.")]).doi().as_deref(), Some("10.1000/x.1"));
        assert_eq!(work("misc", &[("url", "http://dx.doi.org/10.1000/x")]).doi().as_deref(), Some("10.1000/x"));
    }
}
