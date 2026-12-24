//! Relit une entrée de bibliographie pour y trouver ce qui manque.

use regex::Regex;
use std::{ops::Range, sync::LazyLock};

/// Ce qui manque à une entrée.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Broken {
    /// La virgule entre un champ et le suivant : elle va à `after`.
    Comma { field: Range<usize>, after: usize },
    /// L'accolade ou le guillemet ouvert à `sign`, jamais refermé.
    Open { field: Range<usize>, sign: usize },
    /// L'accolade qui ferme l'entrée.
    End,
}

pub struct Entry {
    pub key: Range<usize>,
    pub broken: Option<Broken>,
}

/// L'entrée où se trouve `offset`, ou celle d'avant si elle a débordé sur elle.
pub fn around(text: &str, offset: usize) -> Option<Entry> {
    static START: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?m)^[ \t]*@[ \t]*[A-Za-z]+[ \t]*[{(]\s*([^\s,{}]*)")
            .expect("motif d'une entrée")
    });
    let starts: Vec<_> = START
        .captures_iter(&text[..offset.min(text.len())])
        .filter_map(|found| Some((found.get(0)?.end(), found.get(1)?.range())))
        .collect();
    let mut entries = starts.iter().rev().take(2).map(|(end, key)| Entry {
        key: key.clone(),
        broken: broken(text, *end),
    });
    let here = entries.next()?;
    if here.broken.is_some() {
        return Some(here);
    }
    Some(
        entries
            .find(|before| before.broken.is_some())
            .unwrap_or(here),
    )
}

/// Première faute des champs qui commencent à `at`, juste après la clé.
fn broken(text: &str, mut at: usize) -> Option<Broken> {
    static FIELD: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*([A-Za-z][\w:-]*)\s*=\s*").expect("motif d'un champ"));
    // La virgule qui suit la clé.
    let blank = |at: usize| at + (text[at..].len() - text[at..].trim_start().len());
    at = blank(at);
    if text[at..].starts_with(',') {
        at += 1;
    }
    loop {
        let found = FIELD.captures(&text[at..])?;
        let field = at + found.get(1)?.start()..at + found.get(1)?.end();
        at += found.get(0)?.end();
        let value = at;
        // Une valeur : `{…}`, `"…"`, un nombre ou un mot, réunis par `#`.
        loop {
            at = match text[at..].chars().next()? {
                sign @ ('{' | '"') => match value_end(text, at) {
                    Some(end) => end,
                    None => return Some(Broken::Open { field, sign: at }),
                }
                .max(at + sign.len_utf8()),
                _ => {
                    at + text[at..]
                        .find(|c: char| c.is_whitespace() || matches!(c, ',' | '}' | '#'))?
                }
            };
            let next = blank(at);
            if !text[next..].starts_with('#') {
                break;
            }
            at = blank(next + 1);
        }
        let next = blank(at);
        match text[next..].chars().next() {
            Some(',') => at = next + 1,
            Some('}' | ')') => return None,
            // L'entrée suivante : la valeur a pris l'accolade de celle-ci, seule
            // sur sa ligne, ou il n'y en a pas.
            None | Some('@')
                if text[value..at]
                    .trim_end_matches('}')
                    .trim_end_matches([' ', '\t'])
                    .ends_with('\n') =>
            {
                return Some(Broken::Open { field, sign: value });
            }
            None | Some('@') => return Some(Broken::End),
            _ => return Some(Broken::Comma { field, after: at }),
        }
        // `year = 2020, }`
        if text[blank(at)..].starts_with(['}', ')']) {
            return None;
        }
    }
}

/// Fin de la valeur ouverte à `at`. Un autre champ ou une autre entrée dedans,
/// et c'est qu'elle ne finit pas.
fn value_end(text: &str, at: usize) -> Option<usize> {
    static NEXT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"\n\s*(?:@[A-Za-z]+\s*[{(]|[A-Za-z][\w:-]*\s*=\s*[{"\d])"#)
            .expect("motif d'un champ")
    });
    let quoted = text[at..].starts_with('"');
    let mut depth = 0usize;
    let end = text[at + 1..].char_indices().find_map(|(index, c)| {
        match c {
            '{' => depth += 1,
            '}' if depth == 0 => return Some(at + 1 + index + usize::from(!quoted)),
            '}' => depth -= 1,
            '"' if quoted && depth == 0 => return Some(at + 2 + index),
            _ => {}
        }
        None
    })?;
    let closed = text[..end].ends_with(if quoted { '"' } else { '}' });
    (closed && !NEXT.is_match(&text[at..end])).then_some(end)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(text: &str) -> String {
        let entry = around(text, text.len()).unwrap();
        let what = match entry.broken {
            None => "rien".to_string(),
            Some(Broken::Comma { field, after }) => format!(
                "virgule après {} : …{}|",
                &text[field],
                &text[after - 3..after]
            ),
            Some(Broken::Open { field, sign }) => {
                format!("{} ouvert à {}", &text[field], &text[sign..sign + 4])
            }
            Some(Broken::End) => "sans fin".to_string(),
        };
        format!("{} · {what}", &text[entry.key])
    }

    #[test]
    fn an_entry_says_what_it_lacks() {
        assert_eq!(
            found(
                "@article{a,\n title = {Un {A} titre},\n year = 2020,\n month = jan # \"~3\"\n}\n"
            ),
            "a · rien"
        );
        assert_eq!(
            found("@article{a,\n title = {Un titre}\n year = 2020\n}\n"),
            "a · virgule après title : …re}|"
        );
        assert_eq!(
            found("@article{a,\n year = 2020\n title = {Un titre}\n}\n"),
            "a · virgule après year : …020|"
        );
        assert_eq!(
            found("@article{a,\n title = {Un titre,\n year = {2020}\n}\n"),
            "a · title ouvert à {Un "
        );
        assert_eq!(
            found("@article{a,\n title = \"Un titre,\n year = {2020}\n}\n"),
            "a · title ouvert à \"Un "
        );
    }

    #[test]
    fn an_entry_that_swallowed_the_next_one_is_the_faulty_one() {
        let text = "@article{a,\n title = {Un titre},\n year = {2020\n}\n\n@book{b,\n title = {Autre}\n}\n";
        assert_eq!(found(text), "a · year ouvert à {202");
        let text =
            "@article{a,\n title = {Un titre},\n year = {2020}\n\n@book{b,\n title = {Autre}\n}\n";
        assert_eq!(found(text), "a · sans fin");
        assert_eq!(
            found("@article{a,\n title = {Un titre},\n year = 2020\n"),
            "a · sans fin"
        );
    }
}
