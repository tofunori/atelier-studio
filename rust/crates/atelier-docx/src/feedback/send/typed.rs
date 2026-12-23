//! Une équation tapée au clavier : « R̂ ≤ 1.01 », « (1/22) Σ B_g ».
//!
//! Un Word fait par un script, ou par quelqu'un qui n'ouvre pas l'éditeur
//! d'équations, écrit les siennes en texte : des lettres grecques, des accents
//! combinés, des fractions en ligne, des indices mis en forme. Pour savoir s'il
//! dit la même chose que le .tex, les deux prennent ici la même forme. Ce qui
//! ne se tape pas, une matrice, une accolade, n'en a pas.

use super::formula::{canonical, is_factor, is_sum};
use crate::feedback::tex::{Kind, is_invisible, plain_letter};
use crate::feedback::word::Unit;
use crate::math;
use std::ops::Range;
use unicode_normalization::UnicodeNormalization as _;

/// Ce qu'on taperait pour cette équation du .tex.
pub(super) fn typed(latex: &str) -> Option<String> {
    settle(&canonical(latex))
}

/// Ce que disent ces signes de Word, si aucun n'est une vraie équation.
pub(super) fn typed_in(units: &[Unit]) -> Option<String> {
    let mut out = String::new();
    for u in units {
        match u.kind {
            _ if u.formula.is_some() => return None,
            Kind::Space => {}
            Kind::Math => out.push_str(u.latex.as_deref()?),
            Kind::Word | Kind::Mark if !u.text.contains(['\\', '{', '}', '^', '_']) => out.push_str(&u.text),
            _ => return None,
        }
    }
    settle(&out)
}

/// Un paragraphe qui n'est qu'une équation tapée : ses signes, sans le numéro
/// « (3) » qui la suit, et ce qu'ils disent.
pub(super) fn typed_alone(units: &[Unit]) -> Option<(Range<usize>, String)> {
    let from = units.iter().position(|u| !u.blank())?;
    let end = |to: usize| (from..to).rfind(|&k| !units[k].blank()).map_or(from, |k| k + 1);
    let to = end(units.len());
    let open = (from + 1..to).rfind(|&k| units[k].text == "(").filter(|&k| units[to - 1].text == ")" && units[k - 1].blank());
    let number = |u: &Unit| u.kind == Kind::Word || u.text == ".";
    let to = open.filter(|&k| units[k + 1..to - 1].iter().all(number) && to - k < 8).map_or(to, end);
    Some((from..to, ended(&typed_in(&units[from..to])?).into()))
}

/// Une forme sans la ponctuation de la phrase où se trouve l'équation.
pub(super) fn ended(form: &str) -> &str {
    form.trim_end_matches(['.', ',', ';'])
}

/// À quel point deux formes se ressemblent, de 0 à 1 : leur plus longue suite
/// commune.
pub(super) fn kinship(a: &str, b: &str) -> f64 {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut best = vec![0usize; b.len() + 1];
    for x in &a {
        let mut last = 0;
        for (k, y) in b.iter().enumerate() {
            let here = if x == y { last + 1 } else { best[k + 1].max(best[k]) };
            last = std::mem::replace(&mut best[k + 1], here);
        }
    }
    2.0 * best[b.len()] as f64 / (a.len() + b.len()).max(1) as f64
}

/// Combien de lettres et de chiffres dit une forme : deux équations qui n'en
/// ont pas autant ne disent pas la même chose.
pub(super) fn letters(form: &str) -> usize {
    form.nfd().filter(|c| plain(*c).is_alphanumeric()).count()
}

/// Un signe, sous la forme qu'il prend des deux côtés.
fn plain(c: char) -> char {
    match c {
        '-' | '–' => '−',
        '\'' | '’' => '′',
        '∑' => 'Σ',
        '∏' => 'Π',
        '~' => '∼',
        '*' => '∗',
        '⋅' | '∙' => '·',
        '⋯' => '…',
        '∣' => '|',
        '∕' | '⁄' => '/',
        // « \overline » et « \bar », au-dessus d'une seule lettre.
        '\u{305}' => '\u{304}',
        c => plain_letter(c),
    }
}

fn settle(shown: &str) -> Option<String> {
    let all: String = shown.nfd().filter(|c| !c.is_whitespace() && !is_invisible(*c)).map(plain).collect();
    let mut rest = all.as_str();
    let out = row(&mut rest)?;
    (rest.is_empty() && !out.is_empty()).then_some(out)
}

/// Un élément d'une ligne : un signe, un nombre, une parenthèse.
struct Item {
    shown: String,
    /// Ce que tient une parenthèse qui ne porte ni indice ni exposant.
    inner: Option<String>,
}

/// Le signe suivant.
fn take(rest: &mut &str) -> Option<char> {
    let c = rest.chars().next()?;
    *rest = &rest[c.len_utf8()..];
    Some(c)
}

/// Une ligne, jusqu'à la parenthèse qui la ferme ou la fin.
fn row(rest: &mut &str) -> Option<String> {
    let mut items = Vec::new();
    while !rest.is_empty() && !rest.starts_with([')', ']', '}']) {
        items.push(item(rest)?);
    }
    Some(render(&items))
}

fn item(rest: &mut &str) -> Option<Item> {
    let mut out = base(rest)?;
    let (mut below, mut above, mut primes) = (String::new(), String::new(), String::new());
    loop {
        if let Some(after) = rest.strip_prefix('_') {
            *rest = after;
            below.push_str(&script(rest)?);
        } else if let Some(after) = rest.strip_prefix('^') {
            *rest = after;
            above.push_str(&script(rest)?);
        } else if let Some(after) = rest.strip_prefix('′') {
            *rest = after;
            primes.push('′');
        } else {
            break;
        }
    }
    // L'ordre où on les tape ne change rien.
    for (mark, text) in [("_", below), ("", primes), ("^", above)].into_iter().filter(|x| !x.1.is_empty()) {
        out.shown.push_str(&if mark.is_empty() { text } else { format!("{mark}{{{text}}}") });
        out.inner = None;
    }
    Some(out)
}

/// Un élément, sans ce qu'il porte.
fn base(rest: &mut &str) -> Option<Item> {
    let one = |shown: String| Item { shown, inner: None };
    Some(match take(rest)? {
        open @ ('(' | '[') => {
            let inner = row(rest)?;
            let close = take(rest).filter(|c| matches!(c, ')' | ']'))?;
            Item { shown: format!("{open}{inner}{close}"), inner: Some(inner) }
        }
        '{' => one(braces(rest)?),
        '√' => one(root(&base(rest).map(|i| i.inner.unwrap_or(i.shown))?)),
        '\\' => {
            let n = rest.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(rest.len());
            let name = &rest[..n];
            *rest = rest[n..].strip_prefix('{')?;
            let inner = braces(rest)?;
            if name == "sqrt" {
                return Some(one(root(&inner)));
            }
            let mark = if name == "overline" { "\u{304}" } else { math::accent(name).filter(|m| m.starts_with(is_combining))? };
            // Un accent ne se tape qu'au-dessus d'une lettre.
            let alone = inner.chars().count() == 1 && inner.starts_with(char::is_alphabetic);
            one(alone.then(|| format!("{inner}{mark}"))?)
        }
        c if c.is_ascii_digit() => {
            let mut number = c.to_string();
            while let Some(c) = rest.chars().next().filter(|c| c.is_ascii_digit() || matches!(c, '.' | ',') && rest[1..].starts_with(|n: char| n.is_ascii_digit())) {
                number.push(c);
                *rest = &rest[1..];
            }
            one(number)
        }
        c => {
            let mut sign = c.to_string();
            while let Some(c) = rest.chars().next().filter(|c| is_combining(*c)) {
                sign.push(c);
                *rest = &rest[c.len_utf8()..];
            }
            one(sign)
        }
    })
}

fn is_combining(c: char) -> bool {
    matches!(c, '\u{300}'..='\u{36f}' | '\u{20d0}'..='\u{20ff}')
}

/// Ce que tient une accolade déjà ouverte.
fn braces(rest: &mut &str) -> Option<String> {
    let inner = row(rest)?;
    take(rest).filter(|c| *c == '}').map(|_| inner)
}

/// Un indice, un exposant.
fn script(rest: &mut &str) -> Option<String> {
    match rest.strip_prefix('{') {
        Some(after) => {
            *rest = after;
            braces(rest)
        }
        None => base(rest).map(|i| i.shown),
    }
}

/// Un exposant sous la racine n'est pas un exposant de la racine.
fn root(inner: &str) -> String {
    if is_factor(inner) && !inner.contains('^') { format!("√{inner}") } else { format!("√({inner})") }
}

/// Les parenthèses qu'une barre de fraction rend inutiles s'en vont, celles
/// qu'elle rend nécessaires restent.
fn render(items: &[Item]) -> String {
    let is = |k: Option<usize>, test: &dyn Fn(&str) -> bool| k.and_then(|k| items.get(k)).is_some_and(|i| test(&i.shown));
    let slash = |s: &str| s == "/";
    // Une parenthèse après une lettre peut être celle d'une fonction.
    let opens = |k: usize| k == 0 || is(Some(k - 1), &|s| !s.ends_with([')', ']', '}', '′', '°']) && !s.starts_with('√') && !s.chars().all(|c| c.is_alphanumeric() || is_combining(c) || matches!(c, '.' | ',')));
    // « |a + b| » se passe de parenthèses.
    let barred = |s: &str| s.strip_prefix('|').and_then(|s| s.strip_suffix('|')).is_some_and(|s| !s.is_empty() && !s.contains('|'));
    let one = |(k, item): (usize, &Item)| match item.inner.as_deref() {
        Some(inner) if is(k.checked_sub(1), &slash) => if is_factor(inner) || barred(inner) { inner.into() } else { format!("({inner})") },
        Some(inner) if is(Some(k + 1), &slash) && opens(k) => if is_sum(inner) && !barred(inner) { format!("({inner})") } else { inner.into() },
        Some(inner) if opens(k) && is_fraction(inner) => inner.into(),
        _ => item.shown.clone(),
    };
    items.iter().enumerate().map(one).collect()
}

/// « 1/22 »
fn is_fraction(shown: &str) -> bool {
    let sides = |(a, b): (&str, &str)| is_factor(a) && is_factor(b) && !a.is_empty() && !b.is_empty();
    shown.split_once('/').is_some_and(sides)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::feedback::word::units_in;

    /// « _{…} » et « ^{…} » : ce que Word met en indice, en exposant.
    fn word(text: &str) -> Option<String> {
        settle(text)
    }

    #[test]
    fn an_equation_typed_by_hand_says_what_the_tex_says() {
        for (tex, said) in [
            (r"\widehat{R}\le 1.01", "R̂ ≤ 1.01"),
            (r"\hat{y}", "ŷ"),
            (r"\hat{k} > 0.7", "k̂ > 0.7"),
            (r"\overline{B}_g", "B̄_{g}"),
            (r"\hat{\beta}'_{rz}", "β̂_{rz}′"),
            (r"M_g = \frac{1}{22}\sum_{y=1}^{22} B_{g,y}", "M_{g} = (1/22) Σ_{y=1}^{22} B_{g,y}"),
            (r"M_g = \frac{1}{22}\sum_{y=1}^{22} B_{g,y}", "M_{g} = (1/22) ∑^{22}_{y=1} B_{g,y}"),
            (r"\sigma_{\bar g} = \frac{\sqrt{\sum_{y} s_{g,y}^2}}{22 \times 1.96}", "σ_{ḡ} = √(Σ_{y} s_{g,y}^{2})/(22 × 1.96)"),
            (r"\frac{a+b}{c}", "(a + b)/c"),
            (r"\frac{ab}{c+d}", "ab/(c + d)"),
            (r"D/s_\mathrm{fire}", "D/s_{fire}"),
            (r"\Delta\mathrm{elpd}/\mathrm{SE}", "Δelpd/SE"),
            (r"p(x \mid \theta)", "p(x | θ)"),
            (r"10^{-3}\,\mathrm{W\,m^{-2}}", "10^{-3} W m^{−2}"),
            (r"\max(T_h, 0)", "max(T_{h}, 0)"),
            (r"\frac{M_G}{|\bar{B}_G|}", "M_{G} / |B̄_{G}|"),
        ] {
            assert!(typed(tex).is_some(), "{tex}");
            assert_eq!(typed(tex), word(said), "{tex}");
        }
    }

    #[test]
    fn a_difference_shows_and_a_doubt_is_a_difference() {
        for (tex, said) in [
            (r"\frac{1}{22}\sum_y B_y", "1/(22 Σ_{y} B_{y})"),
            (r"\sqrt{ab}", "√ab"),
            (r"\sqrt{x^2}", "√x^{2}"),
            (r"\hat{R}", "R"),
            (r"\bar{R}", "R̂"),
            (r"f\,\frac{a}{b}", "f(a/b)"),
            (r"\frac{a+b}{c}", "a + b/c"),
            (r"x_1^2", "x_{2}^{1}"),
            (r"P < 0.95", "P < 0.9"),
        ] {
            assert_ne!(typed(tex), word(said), "{tex}");
        }
        // Ce qui ne se tape pas n'a pas de forme.
        for tex in [r"\begin{matrix}a & b \\ c & d\end{matrix}", r"\underbrace{a+b}_{c}", r"\widehat{ab}", r"\sqrt[3]{x}"] {
            assert_eq!(typed(tex), None, "{tex}");
        }
    }

    #[test]
    fn an_equation_alone_leaves_its_number_out() {
        let read = |text: &str| typed_alone(&units_in(text)).map(|x| x.1);
        assert_eq!(read(" R = a/b, (3) "), Some("R=a/b".into()));
        assert_eq!(read("R = a/b.\t(S2.1)"), Some("R=a/b".into()));
        assert_eq!(read("R = f(3)"), Some("R=f(3)".into()));
        assert_eq!(read("R = a (b + c + d)"), Some("R=a(b+c+d)".into()));
        assert!(kinship("R=a/b", "R=a/c") > 0.75);
        assert!(kinship("R=a/b", "Smokedarkens") < 0.2);
    }

    #[test]
    fn the_signs_of_word_are_read_as_they_show() {
        assert_eq!(typed_in(&units_in("R\u{302} ≤ 1.01")), typed(r"\widehat R \leq 1.01"));
        assert_eq!(typed_in(&units_in("20 W m⁻²")), typed(r"20\,\mathrm{W\,m^{-2}}"));
        assert_eq!(typed_in(&units_in("a\\b")), None);
        assert_eq!(letters("(1/22) ∑ B̄"), letters("1/22ΣB"));
    }
}
