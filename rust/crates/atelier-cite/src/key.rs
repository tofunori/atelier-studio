//! Une clé de citation faite comme celles que le .bib porte déjà :
//! `Solberg2022`, `solberg_albedo_2022`, `solberg2022albedo`…

use std::collections::HashSet;
use unicode_normalization::UnicodeNormalization;

/// Ce dont une clé se compose.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Parts {
    /// Premier auteur (ou institution), tel quel.
    pub family: String,
    /// Trois signataires ou plus.
    pub several: bool,
    pub title: String,
    pub year: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Case {
    Lower,
    Capital,
    Upper,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Order {
    AuthorYear,
    AuthorWordYear,
    AuthorYearWord,
}

/// La façon dont un .bib écrit ses clés.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Form {
    author: Case,
    et_al: Option<&'static str>,
    separator: &'static str,
    order: Order,
    word: Case,
    short_year: bool,
}

impl Default for Form {
    fn default() -> Self {
        Self { author: Case::Lower, et_al: None, separator: "", order: Order::AuthorYear, word: Case::Lower, short_year: false }
    }
}

const SMALL_WORDS: &str = " a an the on of in and for to from with by at is are how what le la les l un une des du de d et en sur dans pour par au aux ";
/// Une clé sur quatre au moins doit suivre une façon pour qu'elle compte.
const SHARE: usize = 4;
/// Les dernières entrées d'un gros .bib disent assez comment il s'écrit.
const LOOKED_AT: usize = 200;

/// Lettres et chiffres sans accent : « Tremblay-Roy » → « TremblayRoy ».
pub fn plain(text: &str) -> String {
    let mut out = String::new();
    for c in text.nfd() {
        match c {
            'ø' => out.push('o'),
            'Ø' => out.push('O'),
            'æ' => out.push_str("ae"),
            'Æ' => out.push_str("Ae"),
            'œ' => out.push_str("oe"),
            'ß' => out.push_str("ss"),
            'ł' => out.push('l'),
            'Ł' => out.push('L'),
            'đ' | 'ð' => out.push('d'),
            'ı' => out.push('i'),
            _ if c.is_ascii_alphanumeric() => out.push(c),
            _ => {}
        }
    }
    out
}

/// Premier mot du titre qui dit quelque chose.
fn title_word(title: &str) -> String {
    title
        .split(|c: char| !c.is_alphanumeric())
        .map(plain)
        .find(|w| !w.is_empty() && !SMALL_WORDS.contains(&format!(" {} ", w.to_lowercase())))
        .unwrap_or_default()
}

fn cased(word: &str, case: Case) -> String {
    match case {
        Case::Lower => word.to_lowercase(),
        Case::Upper => word.to_uppercase(),
        Case::Capital => word.chars().take(1).flat_map(char::to_uppercase).chain(word.chars().skip(1)).collect(),
    }
}

fn forms() -> Vec<Form> {
    const CASES: [Case; 3] = [Case::Lower, Case::Capital, Case::Upper];
    let mut out = Vec::new();
    for (order, words) in [(Order::AuthorYear, &CASES[..1]), (Order::AuthorWordYear, &CASES[..2]), (Order::AuthorYearWord, &CASES[..2])] {
        for separator in ["", "_", "-", ":", "."] {
            for et_al in [None, Some("etal"), Some("EtAl"), Some("_etal")] {
                for author in CASES {
                    for &word in words {
                        for short_year in [false, true] {
                            out.push(Form { author, et_al, separator, order, word, short_year });
                        }
                    }
                }
            }
        }
    }
    out
}

impl Form {
    /// Ce que cette façon donne ; rien si un morceau manque.
    fn of(&self, parts: &Prepared) -> Option<String> {
        if parts.family.is_empty() || parts.year.len() != 4 {
            return None;
        }
        let mut author = cased(&parts.family, self.author);
        if parts.several {
            author.push_str(self.et_al.unwrap_or(""));
        }
        let year = if self.short_year { &parts.year[2..] } else { &parts.year[..] };
        let word = cased(&parts.word, self.word);
        if self.order != Order::AuthorYear && word.is_empty() {
            return None;
        }
        Some(match self.order {
            Order::AuthorYear => [&author, year].join(self.separator),
            Order::AuthorWordYear => [&author, &word[..], year].join(self.separator),
            Order::AuthorYearWord => [&author, year, &word].join(self.separator),
        })
    }

    /// La façon la plus suivie par ces clés ; sinon `solberg2022`.
    pub fn dominant<'a>(keys: impl DoubleEndedIterator<Item = (&'a str, Parts)>) -> Self {
        let known: Vec<(&str, Prepared)> = keys.rev().map(|(key, parts)| (key, Prepared::from(&parts))).filter(|(_, p)| !p.family.is_empty() && p.year.len() == 4).take(LOOKED_AT).collect();
        let mut best = (0, Self::default());
        for form in forms() {
            let followed = known.iter().filter(|(key, parts)| form.of(parts).is_some_and(|made| same_but_letter(key, &made))).count();
            if followed > best.0 {
                best = (followed, form);
            }
        }
        if best.0 * SHARE >= known.len() { best.1 } else { Self::default() }
    }

    /// Une clé pour cette notice, avant toute collision.
    pub fn key(&self, parts: &Parts) -> String {
        let prepared = Prepared::from(parts);
        self.of(&prepared).unwrap_or_else(|| {
            let start = if prepared.family.is_empty() { &prepared.word } else { &prepared.family };
            let made = format!("{}{}", cased(start, self.author), prepared.year);
            if made.is_empty() { "ref".into() } else { made }
        })
    }
}

/// `solberg2022` et `solberg2022b`.
fn same_but_letter(key: &str, made: &str) -> bool {
    key.strip_prefix(made).is_some_and(|rest| rest.is_empty() || (rest.len() == 1 && rest.as_bytes()[0].is_ascii_lowercase()))
}

struct Prepared {
    family: String,
    several: bool,
    word: String,
    year: String,
}

impl From<&Parts> for Prepared {
    fn from(parts: &Parts) -> Self {
        Self { family: plain(&parts.family), several: parts.several, word: title_word(&parts.title), year: parts.year.clone() }
    }
}

/// Les clés d'un manuscrit. BibTeX confond `Solberg2022` et `solberg2022`.
#[derive(Debug, Default)]
pub struct Taken(HashSet<String>);

impl Taken {
    pub fn add(&mut self, key: &str) {
        self.0.insert(key.to_lowercase());
    }

    pub fn has(&self, key: &str) -> bool {
        self.0.contains(&key.to_lowercase())
    }

    /// `key`, ou `keya`, `keyb`… la première libre, prise du même coup.
    pub fn free(&mut self, key: &str) -> String {
        let letter = |rank: usize| {
            let last = char::from(b'a' + (rank % 26) as u8);
            if rank < 26 { last.to_string() } else { format!("{}{last}", rank / 26) }
        };
        let free = std::iter::once(key.to_string()).chain((0..).map(|rank| format!("{key}{}", letter(rank)))).find(|k| !self.has(k)).unwrap_or_default();
        self.add(&free);
        free
    }
}

/// Une clé que BibTeX, biber et `\cite` lisent sans surprise.
pub fn usable(key: &str) -> bool {
    !key.is_empty() && key.chars().all(|c| c.is_ascii_alphanumeric() || "_-:.+/".contains(c))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parts(family: &str, title: &str, year: &str) -> Parts {
        Parts { family: family.into(), several: true, title: title.into(), year: year.into() }
    }

    /// La clé que recevrait Solberg 2022 dans un .bib qui porte celles-ci.
    fn like(keys: [&str; 3]) -> String {
        let works = [parts("Tremblay-Roy", "Neige et fonte", "2019"), parts("Øvstedal", "The dust of the Alps", "2004"), parts("Nguyen", "On black carbon", "2011")];
        let form = Form::dominant(keys.into_iter().zip(works));
        form.key(&parts("Solberg", "Quantifying bare-ice extent", "2022"))
    }

    #[test]
    fn la_cle_suit_la_facon_du_bib() {
        assert_eq!(like(["TremblayRoy2019", "Ovstedal2004", "Nguyen2011"]), "Solberg2022");
        assert_eq!(like(["tremblayroy2019", "ovstedal2004b", "nguyen2011"]), "solberg2022");
        assert_eq!(like(["tremblayroy_neige_2019", "ovstedal_dust_2004", "nguyen_black_2011"]), "solberg_quantifying_2022");
        assert_eq!(like(["tremblayroy2019neige", "ovstedal2004dust", "nguyen2011black"]), "solberg2022quantifying");
        assert_eq!(like(["TremblayRoyEtAl2019", "OvstedalEtAl2004", "NguyenEtAl2011"]), "SolbergEtAl2022");
        assert_eq!(like(["TremblayRoy:19", "Ovstedal:04", "Nguyen:11"]), "Solberg:22");
        assert_eq!(like(["un", "deux", "trois"]), "solberg2022");
    }

    #[test]
    fn la_majorite_l_emporte_et_une_notice_pauvre_a_sa_cle() {
        assert_eq!(like(["TremblayRoy2019", "ovstedal_dust_2004", "Nguyen2011"]), "Solberg2022");
        let form = Form::default();
        assert_eq!(form.key(&parts("", "The state of the cryosphere", "2020")), "state2020");
        assert_eq!(form.key(&parts("NASA Earth Observatory", "", "")), "nasaearthobservatory");
        assert_eq!(form.key(&Parts::default()), "ref");
    }

    #[test]
    fn collisions_sans_regarder_la_casse() {
        let mut taken = Taken::default();
        taken.add("Solberg2022");
        assert_eq!(taken.free("solberg2022"), "solberg2022a");
        assert_eq!(taken.free("solberg2022"), "solberg2022b");
        assert_eq!(taken.free("keller2024"), "keller2024");
        assert!(usable("solberg_albedo-2022") && !usable("solberg 2022") && !usable("a,b") && !usable("é2022"));
    }
}
