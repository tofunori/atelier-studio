//! Ajouter une référence à un .bib : la retrouver si elle y est déjà, sinon une
//! clé et une entrée faites comme les autres. Aucun accès au disque ici.

use crate::bib::{self, BibEntry};
use atelier_cite::{
    bibtex::{self, Layout},
    key::{Form, Parts, Taken, plain, usable},
};
use atelier_zotero::Notice;
use regex::Regex;
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashSet},
    sync::LazyLock,
};

/// Ce qui dit qu'une entrée et une notice sont le même travail.
#[derive(Debug, Clone, Default)]
pub struct Work {
    pub doi: String,
    pub title: String,
    pub year: Option<i64>,
    /// Famille du premier auteur, telle quelle.
    pub family: String,
    pub several: bool,
}

/// Une entrée de .bib, réduite à ce qui l'identifie.
#[derive(Debug, Clone)]
pub struct Known {
    pub key: String,
    pub work: Work,
}

impl From<&Notice> for Work {
    fn from(notice: &Notice) -> Self {
        Self {
            doi: bib::clean_doi(&notice.doi),
            title: bib::strip_markup(notice.titre()),
            year: notice.annee.parse().ok(),
            family: notice.auteurs.first().cloned().unwrap_or_default(),
            several: notice.auteurs.len() > 2,
        }
    }
}

/// Une notice de Zotero prête à citer.
#[derive(Debug, Clone)]
pub struct Reference {
    /// CSL-JSON, DOI d'« Extra » compris.
    pub data: Value,
    /// Clé de citation tenue par Zotero, parfois vide.
    pub key: String,
    pub work: Work,
}

fn family(name: &str) -> String {
    let whole = name.starts_with('{') && name.ends_with('}');
    let mut depth = 0;
    let comma = name.char_indices().find(|(_, c)| {
        depth += match c {
            '{' => 1,
            '}' => -1,
            _ => 0,
        };
        *c == ',' && depth == 0
    });
    match comma {
        Some((at, _)) => bib::delatex(&name[..at]),
        None if whole => bib::delatex(name),
        None => {
            // « Michiel van den Broeke » : dès le premier mot sans majuscule.
            let name = bib::delatex(name);
            let words: Vec<&str> = name.split_whitespace().collect();
            let start = words.iter().position(|word| word.starts_with(char::is_lowercase));
            words[start.unwrap_or(words.len().saturating_sub(1))..].join(" ")
        }
    }
}

impl From<&BibEntry> for Known {
    fn from(entry: &BibEntry) -> Self {
        let names = bib::split_authors(entry.value("author").or(entry.value("editor")).unwrap_or_default());
        let date = entry.value("year").or(entry.value("date")).unwrap_or_default();
        let work = Work {
            doi: bib::entry_doi(entry).unwrap_or_default().replace('\\', ""),
            title: entry.value("title").map(bib::delatex).unwrap_or_default(),
            year: date.get(..4).and_then(|year| year.parse().ok()),
            family: names.first().map(|name| family(name)).unwrap_or_default(),
            several: names.len() > 2 || names.last().is_some_and(|name| name == "others"),
        };
        Self { key: entry.key.clone(), work }
    }
}

pub fn known(text: &str) -> Vec<Known> {
    bib::parse_bib(text).iter().map(Known::from).collect()
}

/// « Part II », « 2003 », « 12 » : ce qui sépare deux titres presque pareils.
fn numbers(title: &str) -> Vec<String> {
    let title = bib::norm(title);
    title.split(' ').filter(|w| w.contains(|c: char| c.is_ascii_digit()) || (!w.is_empty() && w.chars().all(|c| "ivx".contains(c)))).map(str::to_string).collect()
}

impl Work {
    /// Le même travail : même DOI ; sans DOI des deux côtés, même premier
    /// auteur, même année à un an près, et presque le même titre.
    pub fn same(&self, other: &Work) -> bool {
        if !self.doi.is_empty() && !other.doi.is_empty() {
            return self.doi.eq_ignore_ascii_case(&other.doi);
        }
        let near = self.year.zip(other.year).is_some_and(|(a, b)| (a - b).abs() <= 1);
        let titled = !self.title.is_empty() && !other.title.is_empty();
        near && titled && plain(&self.family).eq_ignore_ascii_case(&plain(&other.family)) && {
            let work = bib::Work { title: other.title.clone(), ..Default::default() };
            numbers(&self.title) == numbers(&other.title) && bib::title_similarity(&self.title, &work) >= 0.94
        }
    }

    fn parts(&self) -> Parts {
        Parts { family: self.family.clone(), several: self.several, title: self.title.clone(), year: self.year.map(|y| y.to_string()).unwrap_or_default() }
    }
}

/// La clé de chaque notice, dans l'ordre, et les notices qui manquent au .bib.
pub struct Plan<'a> {
    pub keys: Vec<String>,
    pub missing: Vec<(String, &'a Reference)>,
}

/// `all` : toutes les entrées du manuscrit ; `home` : celles du .bib qui
/// recevrait les nouvelles ; `cited` : clés citées, avec ou sans entrée.
pub fn plan<'a>(references: &'a [Reference], all: &[Known], home: &[Known], cited: impl Iterator<Item = impl AsRef<str>>) -> Plan<'a> {
    let mut taken = Taken::default();
    all.iter().for_each(|known| taken.add(&known.key));
    // Citées à la main, sans entrée : seule les prend la notice à qui Zotero
    // donne cette clé-là.
    let mut waiting: HashSet<String> = cited.map(|key| key.as_ref().to_string()).filter(|key| !taken.has(key)).collect();
    waiting.iter().for_each(|key| taken.add(key));
    let form = LazyLock::new(|| Form::dominant(home.iter().map(|known| (known.key.as_str(), known.work.parts()))));
    let mut plan = Plan { keys: Vec::new(), missing: Vec::new() };
    for reference in references {
        let there = all.iter().find(|known| known.work.same(&reference.work)).map(|known| known.key.clone());
        let twice = || plan.missing.iter().find(|(_, other)| other.work.same(&reference.work)).map(|(key, _)| key.clone());
        let key = there.or_else(twice).unwrap_or_else(|| {
            let own = usable(&reference.key) && (!taken.has(&reference.key) || waiting.remove(&reference.key));
            let key = if own { reference.key.clone() } else { taken.free(&form.key(&reference.work.parts())) };
            taken.add(&key);
            plan.missing.push((key.clone(), reference));
            key
        });
        plan.keys.push(key);
    }
    plan
}

/// La valeur la plus fréquente.
fn usual<T: Ord>(values: impl Iterator<Item = T>) -> Option<T> {
    let mut counts = BTreeMap::new();
    values.for_each(|value| *counts.entry(value).or_insert(0) += 1);
    counts.into_iter().max_by_key(|(_, n)| *n).map(|(value, _)| value)
}

/// Comment les dernières entrées de ce .bib sont écrites.
fn layout(text: &str, entries: &[BibEntry]) -> Layout {
    static ACCENTS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"\\(?:['`^"~=.]|[cvHkrud]\{|ss\b|o\b|ae\b)"#).unwrap());
    let sample: Vec<&BibEntry> = entries.iter().rev().filter(|entry| entry.fields.len() > 1).take(20).collect();
    let default = Layout::default();
    let line_start = |at: usize| text[..at].rfind('\n').map_or(0, |n| n + 1);
    let fields = || sample.iter().flat_map(|entry| &entry.fields);
    let blank = |raw: &str| raw.chars().all(|c| c == ' ' || c == '\t');
    let indent = usual(fields().map(|field| &text[line_start(field.start)..field.start]).filter(|raw| blank(raw)));
    let name_end = |field: &bib::BibField| field.start + field.name.len();
    // Alignés : des noms de longueurs différentes, un `=` toujours au même rang.
    let column = |entry: &&BibEntry| {
        let width = entry.fields[0].eq - entry.fields[0].start;
        let aligned = entry.fields.iter().all(|f| f.eq - f.start == width) && entry.fields.iter().any(|f| f.name.len() != entry.fields[0].name.len());
        aligned.then_some(width)
    };
    let before = usual(fields().map(|field| &text[name_end(field)..field.eq]).filter(|raw| blank(raw)));
    let after = usual(fields().map(|field| &text[field.eq + 1..field.value_start]).filter(|raw| blank(raw)));
    let last_comma = usual(sample.iter().map(|entry| entry.fields.last().is_some_and(|last| text[last.value_end..entry.end].trim_start().starts_with(','))));
    Layout {
        indent: indent.map_or(default.indent, str::to_string),
        names: usual(sample.iter().map(column)).flatten(),
        before_equals: before.map_or(default.before_equals, str::to_string),
        after_equals: after.map_or(default.after_equals, str::to_string),
        last_comma: last_comma.unwrap_or(false),
        newline: if text.contains("\r\n") { "\r\n" } else { "\n" },
        ascii: text.is_ascii() && ACCENTS.is_match(text),
    }
}

/// Pourquoi un .bib ne reçoit pas l'entrée.
#[derive(Debug, PartialEq)]
pub enum Refused {
    /// Une entrée ne se lit pas : la nouvelle pourrait s'y perdre.
    Broken,
    /// Le fichier n'est pas en UTF-8 et un signe n'y a pas d'écriture.
    Encoding,
}

/// Le .bib avec les entrées à la fin ; tout ce qui y était, à l'octet près.
pub fn appended(bytes: &[u8], missing: &[(String, &Reference)]) -> Result<Vec<u8>, Refused> {
    let utf8 = std::str::from_utf8(bytes).ok();
    // Un octet, un caractère : assez pour lire la mise en page d'un vieux fichier.
    let text = utf8.map_or_else(|| bytes.iter().map(|b| *b as char).collect(), str::to_string);
    let before = bib::parse_bib(&text);
    let mut layout = layout(&text, &before);
    layout.ascii |= utf8.is_none();
    let entry = |(key, reference): &(String, &Reference)| {
        let made = bibtex::entry(&reference.data, key, &layout);
        if utf8.is_none() { made } else { made.or_else(|| bibtex::entry(&reference.data, key, &Layout { ascii: false, ..layout.clone() })) }
    };
    let entries = missing.iter().map(entry).collect::<Option<Vec<_>>>().ok_or(Refused::Encoding)?;

    let tight = before.windows(2).next_back().is_some_and(|pair| text[pair[0].end..pair[1].start].matches('\n').count() < 2);
    let gap = layout.newline.repeat(if tight { 1 } else { 2 });
    let ending = text.trim_end_matches([' ', '\t', '\r', '\n']);
    let there = text[ending.len()..].matches('\n').count();
    let lead = if ending.is_empty() { String::new() } else { layout.newline.repeat((if tight { 1usize } else { 2 }).saturating_sub(there)) };
    let addition = format!("{lead}{}{}", entries.join(&gap), layout.newline);

    let after = bib::parse_bib(&format!("{text}{addition}"));
    let same = |a: &BibEntry, b: &BibEntry| (a.start, a.end, &a.key) == (b.start, b.end, &b.key);
    let kept = after.len() == before.len() + missing.len() && before.iter().zip(&after).all(|(a, b)| same(a, b));
    let added = after.iter().skip(before.len()).zip(missing).all(|(entry, (key, _))| entry.key == *key);
    if kept && added { Ok([bytes, addition.as_bytes()].concat()) } else { Err(Refused::Broken) }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use serde_json::json;

    pub fn reference(family: &str, title: &str, year: i64, doi: &str) -> Reference {
        Reference {
            data: json!({"type": "article-journal", "title": title, "author": [{"family": family, "given": "A."}], "issued": {"date-parts": [[year]]}, "container-title": "The Cryosphere", "DOI": doi}),
            key: String::new(),
            work: Work { doi: doi.into(), title: title.into(), year: Some(year), family: family.into(), several: false },
        }
    }

    const BIB: &str = "% mes articles\n@string{tc = {The Cryosphere}}\n\n@article{Tremblay2019,\n    author    = {Tremblay-Roy, Zo{\\'e}},\n    title     = {{Neige} et fonte, {Part I}},\n    journal   = tc,\n    year      = {2019},\n    doi       = {10.5194/TC-13\\_1},\n}\n\n@book{Ovstedal2004,\n    author    = {{\\O}vstedal, Per and Li, Bo and Roy, Al},\n    title     = {Dust of the Alps},\n    year      = 2004,\n}\n";

    fn keys(references: &[Reference], text: &str) -> (Vec<String>, usize) {
        let all = known(text);
        let plan = plan(references, &all, &all, ["Cite2020"].iter());
        (plan.keys, plan.missing.len())
    }

    #[test]
    fn une_reference_deja_la_garde_sa_cle() {
        assert_eq!(keys(&[reference("X", "Autre titre", 1999, "10.5194/tc-13_1")], BIB), (vec!["Tremblay2019".into()], 0));
        assert_eq!(keys(&[reference("Øvstedal", "Dust of the <i>Alps</i>.", 2005, "10.1/sans-doi-dans-le-bib")], BIB), (vec!["Ovstedal2004".into()], 0));
        // Autre partie, autre année, autre DOI : un autre travail.
        assert_eq!(keys(&[reference("Tremblay-Roy", "Neige et fonte, Part II", 2019, "")], BIB).1, 1);
        assert_eq!(keys(&[reference("Øvstedal", "Dust of the Alps", 2010, "")], BIB).1, 1);
        assert_eq!(keys(&[reference("Tremblay-Roy", "Neige et fonte, Part I", 2019, "10.5194/autre")], BIB).1, 1);
    }

    #[test]
    fn une_nouvelle_cle_est_libre_et_a_la_facon_du_bib() {
        let solberg = reference("Solberg", "Bare ice", 2022, "10.1/a");
        assert_eq!(keys(&[solberg.clone(), solberg.clone(), reference("Solberg", "Dark ice", 2022, "10.1/b")], BIB), (vec!["Solberg2022".into(), "Solberg2022".into(), "Solberg2022a".into()], 2));
        let mut kept = solberg.clone();
        kept.key = "solbergBare2022".into();
        assert_eq!(keys(&[kept.clone()], BIB).0, ["solbergBare2022"]);
        kept.key = "tremblay2019".into();
        assert_eq!(keys(&[kept], BIB).0, ["Solberg2022"]);
        // Citée à la main, sans entrée : la clé n'est pas à nous, sauf si
        // c'est celle que Zotero donne à cette notice.
        let mut cited = reference("Cite", "Bare ice", 2020, "");
        assert_eq!(keys(&[cited.clone()], BIB).0, ["Cite2020a"]);
        cited.key = "cite2020".into();
        assert_eq!(keys(&[cited.clone()], BIB).0, ["Cite2020a"]);
        cited.key = "Cite2020".into();
        assert_eq!(keys(&[cited], BIB), (vec!["Cite2020".into()], 1));
    }

    #[test]
    fn premier_auteur_ecrit_de_toutes_les_facons() {
        let first = |author: &str| known(&format!("@misc{{a, title={{T}}, author={{{author}}}}}")).remove(0).work;
        for (author, family) in [
            ("van den Broeke, Michiel R. and Li, Bo", "van den Broeke"),
            ("Michiel R. van den Broeke", "van den Broeke"),
            ("Ingrid Solberg and others", "Solberg"),
            ("{NASA Earth Observatory}", "NASA Earth Observatory"),
            ("", ""),
        ] {
            assert_eq!(first(author).family, family);
        }
        assert!(first("Ingrid Solberg and others").several && !first("Solberg, Ingrid and Li, Bo").several);
    }

    #[test]
    fn le_bib_reste_a_l_octet_pres_hors_de_l_ajout() {
        let solberg = reference("Solberg", "Étendue de glace & co", 2022, "10.1/a_b");
        let missing = [("Solberg2022".to_string(), &solberg)];
        let made = appended(BIB.as_bytes(), &missing).unwrap();
        assert!(made.starts_with(BIB.as_bytes()));
        assert_eq!(
            std::str::from_utf8(&made[BIB.len()..]).unwrap(),
            "\n@article{Solberg2022,\n    author    = {Solberg, A.},\n    title     = {{\\'E}tendue de glace \\& co},\n    year      = {2022},\n    journal   = {The Cryosphere},\n    doi       = {10.1/a_b},\n}\n"
        );
        // Fin de ligne de Windows, pas de saut final, entrées serrées, noms collés au `=`.
        let tight = "@misc{a,\r\n  title={É},\r\n  year={2001}\r\n}\r\n@misc{b,\r\n  title={B},\r\n  year={2002}\r\n}";
        let made = appended(tight.as_bytes(), &missing).unwrap();
        assert!(made.starts_with(tight.as_bytes()));
        let added = std::str::from_utf8(&made[tight.len()..]).unwrap();
        assert!(added.starts_with("\r\n@article{Solberg2022,\r\n  author={Solberg, A.},\r\n  title={Étendue") && added.ends_with("doi={10.1/a_b}\r\n}\r\n"), "{added}");
        assert_eq!(appended(b"", &missing).unwrap()[..9], *b"@article{");
    }

    #[test]
    fn un_vieux_fichier_garde_son_encodage_et_un_fichier_casse_est_refuse() {
        let solberg = reference("Solberg", "Étendue", 2022, "");
        let missing = [("Solberg2022".to_string(), &solberg)];
        let latin1 = b"@misc{a,\n  title = {\xc9t\xe9},\n  year = {2001}\n}\n";
        let made = appended(latin1, &missing).unwrap();
        assert!(made.starts_with(latin1) && made[latin1.len()..].is_ascii());
        let russian = reference("Solberg", "Лёд", 2022, "");
        assert_eq!(appended(latin1, &[("x".into(), &russian)]), Err(Refused::Encoding));
        assert_eq!(appended(b"@misc{a,\n  title = {ouvert,\n  year = {2001}\n", &missing), Err(Refused::Broken));
    }
}
