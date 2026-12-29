//! Les légendes : « Figure 2. Carte du glacier ». Lire leur mot et leur numéro,
//! que Word le tienne (un champ `SEQ`) ou qu'il soit tapé.

use crate::edit::Target;
use crate::field::Code;
use crate::model::{Para, Segment};
use crate::xml::{self, is_w, w_attr};
use serde::{Deserialize, Serialize};
use std::ops::Range;

/// Ce que nomme une légende.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Figure,
    Table,
    Equation,
    /// Une carte, un encadré…
    Other,
}

/// Une légende telle que la lit le panneau.
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Legend {
    pub kind: Kind,
    /// Ce qui précède le numéro, tel qu'écrit : « Figure », « Extended Data
    /// Fig. » ; vide pour une équation.
    pub label: String,
    /// Le numéro qu'on lit : « 2 », « S1 », « 2.3 ».
    pub number: String,
    /// Sa place dans le texte du paragraphe, en caractères.
    pub at: usize,
    /// Où commence ce qu'elle dit, après le numéro et sa ponctuation.
    pub text: usize,
    /// Word tient le numéro ; sinon il est tapé.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub auto: bool,
    pub cite: Cite,
}

/// Ce qu'écrit un renvoi à une légende, sous chacune de ses formes.
#[derive(Serialize, Debug, Clone, Default, PartialEq)]
pub struct Cite {
    /// « Figure 2 », « Équation (3) ».
    pub full: String,
    /// « Fig. 2 », quand le mot s'abrège.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub short: Option<String>,
    /// « 2 », « (3) ».
    pub number: String,
}

/// Les mots des légendes, dans la langue du document.
#[derive(Serialize, Debug, Clone, PartialEq, Default)]
pub struct Words {
    pub figure: &'static str,
    pub table: &'static str,
    pub equation: &'static str,
    /// Où est ce que cite un renvoi, quand il ne dit que cela.
    pub above: &'static str,
    pub below: &'static str,
}

impl Words {
    pub(crate) fn of(french: bool) -> Words {
        match french {
            true => Words { figure: "Figure", table: "Tableau", equation: "Équation", above: "ci-dessus", below: "ci-dessous" },
            false => Words { figure: "Figure", table: "Table", equation: "Equation", above: "above", below: "below" },
        }
    }
}

/// Le texte est-il en français ? Trop court pour le dire, on s'en tient à la
/// langue que Word lui donne, `told`.
pub(crate) fn is_french(paragraphs: &[Para], told: bool) -> bool {
    const HERE: [&str; 12] = ["le", "la", "les", "des", "du", "une", "dans", "est", "que", "pour", "sur", "et"];
    const THERE: [&str; 12] = ["the", "of", "and", "in", "to", "is", "that", "for", "with", "from", "are", "by"];
    let mut balance = 0;
    for w in paragraphs.iter().flat_map(|p| p.text.split(|c: char| !c.is_alphabetic())).filter(|w| !w.is_empty()).take(4000).map(str::to_lowercase) {
        balance += i32::from(HERE.contains(&w.as_str())) - i32::from(THERE.contains(&w.as_str()));
        if balance.abs() >= 40 {
            break;
        }
    }
    if balance.abs() >= 3 { balance > 0 } else { told }
}

/// Word donne-t-il le français au texte ordinaire ? Sans langue, on le croit.
pub(crate) fn told_french(styles: Option<&str>) -> bool {
    let Some(doc) = styles.and_then(|s| xml::parse(s).ok()) else { return true };
    let told = doc.root_element().children().find(|n| is_w(*n, "docDefaults")).and_then(|n| n.descendants().find(|n| is_w(*n, "lang"))).and_then(|n| w_attr(n, "val"));
    told.is_none_or(|l| l.to_lowercase().starts_with("fr"))
}

impl Legend {
    /// Les derniers chiffres de son numéro, ceux qui comptent, dans le texte du
    /// paragraphe.
    pub(crate) fn digits(&self) -> Range<usize> {
        let c: Vec<char> = self.number.chars().collect();
        let end = c.iter().rposition(char::is_ascii_digit).map_or(0, |k| k + 1);
        let start = c[..end].iter().rposition(|x| !x.is_ascii_digit()).map_or(0, |k| k + 1);
        self.at + start..self.at + end
    }

    /// Ce que compte son champ dans la légende `t` (« II » aussi), ou ses derniers
    /// chiffres s'ils sont tapés.
    pub(crate) fn tally(&self, t: &Target) -> Range<usize> {
        let end = self.at + self.number.chars().count();
        let live = t.inline.pieces.iter().zip(&t.spans).filter_map(|(piece, span)| Some((piece, (*span)?)));
        let own = live.filter(|(piece, (a, b))| self.at <= *a && a < b && *b <= end && piece.code.as_ref().is_some_and(|c| Code::read(c).name() == "SEQ"));
        own.map(|(_, (a, b))| a..b).reduce(|x, y| x.start.min(y.start)..x.end.max(y.end)).unwrap_or_else(|| self.digits())
    }
}

/// Les mots qui annoncent un numéro (`true` : au pluriel), les plus longs
/// d'abord quand l'un commence l'autre.
const WORDS: [(Kind, bool, &str); 27] = [
    (Kind::Figure, true, "figures"),
    (Kind::Figure, false, "figure"),
    (Kind::Figure, true, "figs."),
    (Kind::Figure, true, "figs"),
    (Kind::Figure, false, "figura"),
    (Kind::Figure, false, "fig."),
    (Kind::Figure, false, "fig"),
    (Kind::Figure, false, "abbildung"),
    (Kind::Figure, false, "abb."),
    (Kind::Table, true, "tableaux"),
    (Kind::Table, false, "tableau"),
    (Kind::Table, true, "tables"),
    (Kind::Table, false, "table"),
    (Kind::Table, false, "tabelle"),
    (Kind::Table, false, "tabela"),
    (Kind::Table, false, "tabla"),
    (Kind::Table, true, "tabs."),
    (Kind::Table, false, "tab."),
    (Kind::Equation, true, "equations"),
    (Kind::Equation, false, "equation"),
    (Kind::Equation, true, "équations"),
    (Kind::Equation, false, "équation"),
    (Kind::Equation, true, "eqs."),
    (Kind::Equation, false, "eq."),
    (Kind::Equation, true, "éqs."),
    (Kind::Equation, false, "éq."),
    (Kind::Equation, false, "gleichung"),
];

/// Ceux qui nomment une suite à part, avant ou après : « Supplementary
/// Figure 3 », « Figure supplémentaire 3 ».
pub(crate) const EXTRA: [&str; 18] = [
    "supplementary", "supplemental", "supplement", "supporting", "suppl.", "supp.", "extended", "data", "online", "additional", "appendix", "annex", "annexe", "supplémentaire", "complémentaire",
    "additionnelle", "additionnel", "si",
];

/// Le début d'une légende, en caractères de son texte.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Head {
    pub kind: Kind,
    /// Son mot, avec ceux qui l'accompagnent.
    pub label: Range<usize>,
    /// Tout le numéro : « S1 », « 2.3 », « 4a ».
    pub number: Range<usize>,
    /// Ses derniers chiffres, ceux qui comptent.
    pub digits: Range<usize>,
    /// Où commence ce qu'elle dit.
    pub text: usize,
}

/// Ce que dit une légende tapée d'un seul tenant : son mot et son numéro, le
/// document les écrit. « Station 3 en juin » n'en a pas ; `label` : le mot
/// demandé, s'il n'est pas d'usage.
pub(crate) fn said<'t>(text: &'t str, label: Option<&str>) -> &'t str {
    let text = text.trim_start();
    let word = |h: &Head| text.chars().skip(h.label.start).take(h.label.len()).collect::<String>().to_lowercase();
    match Head::typed(text, true).filter(|h| h.kind != Kind::Other || label.is_some_and(|l| l.to_lowercase() == word(h))) {
        Some(h) => text.char_indices().nth(h.text).map_or("", |(k, _)| &text[k..]),
        None => text,
    }
}

impl Head {
    /// L'en-tête par lequel commence `text`. Hors d'un style de légende
    /// (`styled`), son numéro est suivi d'une ponctuation : « Figure 3 montre
    /// que… » est une phrase du texte.
    pub(crate) fn typed(text: &str, styled: bool) -> Option<Head> {
        let c: Vec<char> = text.chars().take(160).collect();
        let start = blank(&c, 0);
        let mut kind = None;
        let mut end = start;
        for _ in 0..4 {
            let at = if end == start { start } else { blank(&c, end) };
            if let Some((k, _, e)) = word_at(&c, at).filter(|_| kind.is_none()) {
                (kind, end) = (Some(k), e);
            } else {
                let e = at + c[at..].iter().take_while(|x| x.is_alphabetic()).count();
                let e = e + usize::from(e > at && c.get(e) == Some(&'.') && c.get(e + 1).is_some_and(|x| x.is_whitespace()));
                let word: String = c[at..e].iter().flat_map(|x| x.to_lowercase()).collect();
                if word.is_empty() || !EXTRA.contains(&word.as_str()) && !(styled && kind.is_none() && c[at].is_uppercase()) {
                    return None;
                }
                end = e;
            }
            let Some((number, digits)) = number_at(&c, blank(&c, end)) else { continue };
            let (text, stopped) = rest(&c, number.end);
            // « Carte 1 : … » : un seul mot, et un vrai numéro.
            let kind = match kind {
                Some(k) => k,
                None if c[start..end].iter().any(|x| x.is_whitespace()) || !stopped || digits.len() > 3 => return None,
                None => Kind::Other,
            };
            return (styled || stopped || text == c.len()).then_some(Head { kind, label: start..end, number, digits, text });
        }
        None
    }

    /// L'en-tête de la légende `t`, lue dans le XML : son numéro est tenu, ou tapé.
    pub(crate) fn of(t: &Target) -> Option<Head> {
        let live = t.inline.pieces.iter().zip(&t.spans).filter_map(|(piece, span)| Some((piece, (*span)?)));
        let counted = live.filter(|(_, (a, b))| a < b).find_map(|(piece, (a, b))| {
            let code = Code::read(piece.code.as_ref()?);
            (code.name() == "SEQ").then(|| Head::counted(&t.text, a..b, code.arg(0).unwrap_or_default())).flatten()
        });
        counted.or_else(|| Head::typed(&t.text, true))
    }

    /// L'en-tête d'un paragraphe dont le numéro est tenu par un champ, aux
    /// caractères `field` ; `series` : l'étiquette du champ.
    pub(crate) fn counted(text: &str, field: Range<usize>, series: &str) -> Option<Head> {
        let c: Vec<char> = text.chars().collect();
        let touching = |x: &&char| !x.is_whitespace() && !matches!(x, '(' | '[' | '\u{FFFC}');
        let start = field.start - c[..field.start].iter().rev().take_while(touching).count();
        let end = field.end + usize::from(c.get(field.end).is_some_and(|x| x.is_alphabetic()) && !c.get(field.end + 1).is_some_and(|x| x.is_alphanumeric()));
        let from = blank(&c, 0);
        let label = from..c[..start].iter().rposition(|x| !x.is_whitespace() && !matches!(x, '(' | '[')).map_or(from, |k| k + 1).max(from);
        if label.len() > 40 || c[label.clone()].iter().any(|x| matches!(x, '\n' | '\t')) {
            return None;
        }
        let named = label.clone().filter(|i| *i == label.start || !c[*i - 1].is_alphabetic()).filter_map(|i| word_at(&c, i)).last();
        let kind = named.map(|(k, ..)| k).or_else(|| kind_of(series)).unwrap_or(Kind::Other);
        Some(Head { kind, label, number: start..end, digits: field, text: rest(&c, end).0 })
    }
}

/// Ce que nomme l'étiquette d'un champ `SEQ` : `Figure`, `Tableau_annexe`…
pub(crate) fn kind_of(series: &str) -> Option<Kind> {
    let c: Vec<char> = series.replace('_', " ").chars().collect();
    let named = (0..c.len()).filter(|i| *i == 0 || !c[*i - 1].is_alphabetic()).find_map(|i| word_at(&c, i)).map(|(k, ..)| k);
    named.or_else(|| ["eq", "éq"].contains(&series.to_lowercase().as_str()).then_some(Kind::Equation))
}

/// L'étiquette du champ `SEQ` qui tient les numéros de `label` : celle de Word,
/// `Figure` pour « Fig. 2 », et les mots ou le préfixe qui en font une suite à
/// part, `Extended_Data_Figure` ou `Tableau_S` (« Tableau S2 »).
pub(crate) fn series(label: &str, prefix: &str) -> String {
    let c: Vec<char> = label.chars().collect();
    let mut words: Vec<String> = Vec::new();
    let mut i = blank(&c, 0);
    while i < c.len() {
        let end = match word_at(&c, i) {
            Some((kind, _, end)) => {
                let said: String = c[i..end].iter().flat_map(|x| x.to_lowercase()).collect();
                words.push(match kind {
                    Kind::Table if said.starts_with("tableau") => "Tableau",
                    Kind::Table => "Table",
                    Kind::Equation if said.starts_with('é') => "Équation",
                    Kind::Equation => "Equation",
                    _ => "Figure",
                }
                .into());
                end
            }
            None => {
                let end = i + c[i..].iter().take_while(|x| !x.is_whitespace()).count();
                words.push(c[i..end].iter().filter(|x| x.is_alphanumeric()).collect());
                end
            }
        };
        i = blank(&c, end).max(i + 1);
    }
    words.extend(prefix.split(|x: char| !x.is_alphanumeric()).map(str::to_string));
    words.retain(|w| !w.is_empty());
    words.join("_").chars().take(40).collect()
}

/// Le mot qui annonce un numéro à la position `i` : ce qu'il nomme, s'il est au
/// pluriel, et sa fin.
pub(crate) fn word_at(c: &[char], i: usize) -> Option<(Kind, bool, usize)> {
    let lower = |x: char| x.to_lowercase().next().unwrap_or(x);
    WORDS.iter().find_map(|(kind, many, word)| {
        let n = word.chars().count();
        let read = c.get(i..i + n)?;
        let whole = word.ends_with('.') || !c.get(i + n).is_some_and(|x| x.is_alphabetic());
        (whole && read.iter().zip(word.chars()).all(|(a, b)| lower(*a) == b)).then_some((*kind, *many, i + n))
    })
}

/// La fin des espaces qui commencent en `i`.
pub(crate) fn blank(c: &[char], i: usize) -> usize {
    i + c[i.min(c.len())..].iter().take_while(|x| x.is_whitespace() && **x != '\n').count()
}

/// Le numéro écrit en `i`, et ses derniers chiffres : « 12 », « S1 », « 2.3 »,
/// « A-4 », « 1a ».
pub(crate) fn number_at(c: &[char], i: usize) -> Option<(Range<usize>, Range<usize>)> {
    let digits = |from: usize| from..from + c.get(from..).map_or(0, |r| r.iter().take_while(|x| x.is_ascii_digit()).count());
    let joins = |at: usize| matches!(c.get(at), Some('.' | '-' | '\u{2011}'));
    let letters = c.get(i..)?.iter().take_while(|x| x.is_uppercase()).count();
    let after = i + letters;
    let mut run = digits(after + usize::from(letters > 0 && joins(after)));
    if letters > 3 || run.is_empty() || run.len() > 4 {
        return None;
    }
    while joins(run.end) && !digits(run.end + 1).is_empty() {
        run = digits(run.end + 1);
    }
    let mut end = run.end;
    if c.get(end).is_some_and(|x| x.is_alphabetic()) {
        // « 3rd », « 2cm » n'en sont pas.
        if c.get(end + 1).is_some_and(|x| x.is_alphanumeric()) {
            return None;
        }
        end += 1;
    }
    Some((i..end, run))
}

/// Où commence le texte après le numéro qui finit en `i`, et si une ponctuation
/// les sépare.
fn rest(c: &[char], i: usize) -> (usize, bool) {
    let at = blank(c, i);
    let dots = c[at.min(c.len())..].iter().take_while(|x| matches!(x, '.' | ':' | '–' | '—' | '-' | '|' | ')' | ']')).count();
    (blank(c, at + dots), dots > 0)
}

/// Les morceaux du texte courant : ce qui est barré n'en est pas.
fn live(s: &Segment) -> bool {
    !matches!(s.rev, Some("del" | "moveFrom"))
}

/// La légende que porte un paragraphe ; `styled` : il en a le style.
pub(crate) fn legend_of(p: &Para, styled: bool) -> Option<Legend> {
    let mut at = 0;
    let mut spans = p.segments.iter().filter(|s| live(s)).map(|s| {
        let from = at;
        at += s.text.chars().count();
        (from..at, s)
    });
    let counted = spans.find_map(|(span, s)| s.series.as_ref().filter(|_| !span.is_empty()).map(|x| (span, x, s.latex.is_some())));
    let equation = p.segments.iter().any(|s| live(s) && s.latex.is_some());
    let auto = counted.is_some();
    let head = match counted {
        // Ce qu'écrit l'équation n'est pas le mot de sa légende.
        Some((span, series, inside)) => numbered_equation(p).filter(|_| equation).or_else(|| Head::counted(&p.text, span, series).filter(|_| !inside))?,
        // Une entrée de table des figures finit par une page.
        None if listed(&p.text) => return None,
        None if equation => numbered_equation(p)?,
        None => Head::typed(&p.text, styled)?,
    };
    // Le numéro d'une équation se lit au bout de sa ligne.
    let kind = if equation && head.label.is_empty() { Kind::Equation } else { head.kind };
    let read = |r: &Range<usize>| p.text.chars().skip(r.start).take(r.len()).collect::<String>();
    Some(Legend { kind, label: read(&head.label), number: read(&head.number), at: head.number.start, text: head.text, auto, cite: Cite::default() })
}

/// « Figure 1. Carte du glacier → 12 », dans une table des figures tapée.
fn listed(text: &str) -> bool {
    text.trim_end().rsplit_once('\t').is_some_and(|(_, page)| !page.is_empty() && page.chars().all(|x| x.is_ascii_digit()))
}

/// Le « (3) » que porte une équation contre la marge, ou qui est tapé au bout de la
/// ligne où elle est seule.
fn numbered_equation(p: &Para) -> Option<Head> {
    let c: Vec<char> = p.text.chars().collect();
    let head = |(number, digits): (Range<usize>, Range<usize>)| Head { kind: Kind::Equation, label: number.start..number.start, number, digits, text: c.len() };
    let mut end = 0;
    for s in p.segments.iter().filter(|s| live(s)) {
        end += s.text.chars().count();
        if let Some(tag) = &s.tag {
            let from = end - tag.chars().count();
            let (open, shut) = (matches!(c.get(from), Some('(' | '[')), matches!(c.get(end - 1), Some(')' | ']')));
            return number_at(&c, from + usize::from(open)).filter(|(n, _)| n.end == end - usize::from(shut)).map(head);
        }
    }
    let shut = c.iter().rposition(|x| !x.is_whitespace())?;
    let open = c.iter().rposition(|x| matches!(x, '(' | '['))?;
    let (number, digits) = number_at(&c, blank(&c, open + 1))?;
    let len = number.len();
    let mut others = p.segments.iter().filter(|s| live(s) && s.latex.is_none()).flat_map(|s| s.text.chars()).filter(|x| !x.is_whitespace());
    let alone = matches!(others.next(), Some('(' | '[')) && others.count() == len + 1;
    (alone && matches!(c[shut], ')' | ']') && blank(&c, number.end) == shut).then(|| head((number, digits)))
}

/// Les équations rangées dans un tableau sans bordures, leur « (3) » tapé dans la
/// cellule d'à côté : une rangée, une équation, un numéro.
pub(crate) fn beside_equations(paragraphs: &mut [Para]) {
    let row = |p: &Para| p.cell.map(|[t, r, _]| (t, r));
    let mut found = Vec::new();
    let mut from = 0;
    for mates in paragraphs.chunk_by(|a, b| row(a).is_some() && row(a) == row(b)) {
        let at = from;
        from += mates.len();
        if row(&mates[0]).is_none() || !mates.iter().any(|p| p.segments.iter().any(|s| s.latex.is_some())) {
            continue;
        }
        let said: Vec<usize> = (0..mates.len()).filter(|k| !mates[*k].text.trim().is_empty()).collect();
        let alone = |p: &Para| p.legend.is_none() && p.segments.iter().filter(|s| live(s)).all(|s| s.latex.is_some() || s.text.trim().is_empty());
        let [a, b] = said[..] else { continue };
        let (math, k) = if alone(&mates[a]) { (a, b) } else { (b, a) };
        let p = &mates[k];
        if !alone(&mates[math]) || alone(p) || p.cell == mates[math].cell || p.legend.is_some() {
            continue;
        }
        let c: Vec<char> = p.text.chars().collect();
        let open = blank(&c, 0);
        let Some((number, _)) = number_at(&c, open + 1).filter(|(n, _)| matches!((c[open], c.get(n.end)), ('(', Some(')')) | ('[', Some(']'))) && blank(&c, n.end + 1) == c.len()) else { continue };
        found.push((at + k, Legend { kind: Kind::Equation, label: String::new(), number: c[number.clone()].iter().collect(), at: number.start, text: c.len(), auto: false, cite: Cite::default() }));
    }
    for (k, legend) in found {
        paragraphs[k].legend = Some(legend);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Ce que `Head::typed` lit de `text` : ce qu'il nomme, son mot, son
    /// numéro, ses chiffres, et la suite.
    fn read(text: &str, styled: bool) -> Option<String> {
        let h = Head::typed(text, styled)?;
        let part = |r: &Range<usize>| text.chars().skip(r.start).take(r.len()).collect::<String>();
        Some(format!("{:?} | {} | {} | {} | {}", h.kind, part(&h.label), part(&h.number), part(&h.digits), text.chars().skip(h.text).collect::<String>()))
    }

    #[test]
    fn une_legende_tapee() {
        for (text, want) in [
            ("Figure 2. Carte du glacier", "Figure | Figure | 2 | 2 | Carte du glacier"),
            ("  Fig. 3 – Carte", "Figure | Fig. | 3 | 3 | Carte"),
            ("Figure\u{a0}12 : Carte", "Figure | Figure | 12 | 12 | Carte"),
            ("Tableau S1. Stations", "Table | Tableau | S1 | 1 | Stations"),
            ("TABLE 2.3. Stations", "Table | TABLE | 2.3 | 3 | Stations"),
            ("Table 2-3: Stations", "Table | Table | 2-3 | 3 | Stations"),
            ("Figure A.4 | Carte", "Figure | Figure | A.4 | 4 | Carte"),
            ("Figure 1a. Vue", "Figure | Figure | 1a | 1 | Vue"),
            ("Fig.4: Vue", "Figure | Fig. | 4 | 4 | Vue"),
            ("Figure 5", "Figure | Figure | 5 | 5 | "),
            ("Figure 5.", "Figure | Figure | 5 | 5 | "),
            ("Extended Data Fig. 1 | Vue", "Figure | Extended Data Fig. | 1 | 1 | Vue"),
            ("Figure supplémentaire 3. Vue", "Figure | Figure supplémentaire | 3 | 3 | Vue"),
        ] {
            assert_eq!(read(text, false).as_deref(), Some(want), "{text}");
        }
        for text in ["Figure 3 montre que", "Figures 3 et 4. Suite", "Figure 3rd. Suite", "Tableau de bord 3.", "Comme la Figure 3.", "Figure. Carte", "Carte 1 : Vue", "", "Fig", "Figure 20131. Vue", "2. Résultats"] {
            assert_eq!(read(text, false), None, "{text}");
        }
        // Le style dit que c'en est une.
        for (text, want) in [
            ("Figure 3 Carte du glacier", "Figure | Figure | 3 | 3 | Carte du glacier"),
            ("Carte 1 : Vue", "Other | Carte | 1 | 1 | Vue"),
            ("Online Resource Figure 2 Vue", "Figure | Online Resource Figure | 2 | 2 | Vue"),
        ] {
            assert_eq!(read(text, true).as_deref(), Some(want), "{text}");
        }
        for text in ["Carte du glacier en 2013", "Juillet 2013 : vue", "Carte de la Figure 2", "Vue du glacier"] {
            assert_eq!(read(text, true), None, "{text}");
        }
    }

    #[test]
    fn une_legende_que_word_numerote() {
        // `[…]` : ce que montre le champ.
        let read = |marked: &str, series: &str| {
            let from = marked.chars().position(|x| x == '[').unwrap();
            let to = marked.chars().position(|x| x == ']').unwrap() - 1;
            let text: String = marked.chars().filter(|x| !matches!(x, '[' | ']')).collect();
            let h = Head::counted(&text, from..to, series)?;
            let part = |r: &Range<usize>| text.chars().skip(r.start).take(r.len()).collect::<String>();
            Some(format!("{:?} | {} | {} | {}", h.kind, part(&h.label), part(&h.number), text.chars().skip(h.text).collect::<String>()))
        };
        for (text, series, want) in [
            ("Figure [2]. Carte", "Figure", "Figure | Figure | 2 | Carte"),
            ("Figure S[2] – Carte", "Figure_S", "Figure | Figure | S2 | Carte"),
            ("Tableau 2.[3]\tStations", "Tableau", "Table | Tableau | 2.3 | Stations"),
            ("Extended Data Fig. [1] | Vue", "ExtendedFigure", "Figure | Extended Data Fig. | 1 | Vue"),
            ("Carte [4]", "Carte", "Other | Carte | 4 | "),
            ("([3])", "Equation", "Equation |  | 3 | "),
            ("Figure [1]a. Vue", "Figure", "Figure | Figure | 1a | Vue"),
        ] {
            assert_eq!(read(text, series).as_deref(), Some(want), "{text}");
        }
        assert_eq!(read("Une phrase bien plus longue qu'un mot de légende [3] suit.", "Figure"), None);
        assert_eq!([kind_of("Tableau_annexe"), kind_of("Eq"), kind_of("Extended_Data_Figure"), kind_of("Carte")], [Some(Kind::Table), Some(Kind::Equation), Some(Kind::Figure), None]);
        for (label, prefix, want) in [("Fig.", "", "Figure"), ("TABLEAU", "S", "Tableau_S"), ("Table", "2.", "Table_2"), ("Extended Data Fig.", "", "Extended_Data_Figure"), ("Figure supplémentaire", "A-", "Figure_supplémentaire_A"), ("Carte", "", "Carte"), ("Éq.", "", "Équation")] {
            assert_eq!(series(label, prefix), want);
        }
    }
}
