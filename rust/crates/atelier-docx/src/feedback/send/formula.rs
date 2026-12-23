//! Une équation du .tex et celle de Word disent-elles la même chose ?

use crate::feedback::latex::command_name;
use crate::feedback::tex::{TexText, plain_letter};
use crate::math;
use std::ops::Range;

/// L'équation que tiennent ces atomes.
pub(super) fn formula_at(tex: &TexText, atoms: &Range<usize>) -> String {
    let (a, z) = (&tex.atoms[atoms.start], &tex.atoms[atoms.end - 1]);
    formula_source(&tex.files[a.file].text[a.start..z.end])
}

/// L'équation d'une source, sans ce qui l'entoure : `$…$`, `\[…\]`, un
/// environnement et son étiquette.
pub(super) fn formula_source(source: &str) -> String {
    let mut text = source.trim();
    for (open, close) in [("$$", "$$"), ("$", "$"), ("\\[", "\\]"), ("\\(", "\\)")] {
        if let Some(inner) = text.strip_prefix(open).and_then(|t| t.strip_suffix(close)) {
            text = inner;
            break;
        }
    }
    let mut out = text.to_string();
    let mut lines = false;
    if let Some(rest) = text.strip_prefix("\\begin{")
        && let Some((env, inner)) = rest.split_once('}')
    {
        lines = !env.starts_with("equation") && env != "math" && env != "displaymath";
        out = inner.strip_suffix(&format!("\\end{{{env}}}")).unwrap_or(inner).to_string();
    }
    for command in ["\\label", "\\tag"] {
        while let Some(at) = out.find(command) {
            let end = out[at..].find('}').map_or(out.len(), |e| at + e + 1);
            out.replace_range(at..end, "");
        }
    }
    for command in ["\\nonumber", "\\notag"] {
        out = out.replace(command, "");
    }
    let out: String = out.lines().map(uncommented).collect::<Vec<_>>().join(" ");
    let out = out.trim();
    if lines && out.contains("\\\\") { format!("\\begin{{aligned}}{out}\\end{{aligned}}") } else { out.replace('&', "") }
}

/// Une ligne du .tex sans son commentaire.
pub(super) fn uncommented(line: &str) -> &str {
    let mut at = 0;
    while let Some(k) = line[at..].find('%') {
        if !line[..at + k].ends_with('\\') {
            return &line[..at + k];
        }
        at += k + 1;
    }
    line
}

/// Ce que montre une équation, quelle que soit la façon de l'écrire : une
/// fraction en ligne ou à étages, des parenthèses qui s'étirent, un accent
/// large, un blanc de plus. Une racine, un accent gardent leurs accolades :
/// elles disent jusqu'où ils vont.
pub(super) fn canonical(latex: &str) -> String {
    let omml = math::from_latex(latex);
    let through = roxmltree::Document::parse(&omml).map(|d| math::to_latex(d.root_element())).unwrap_or_else(|_| latex.to_string());
    let mut rest = through.as_str();
    let mut out = String::new();
    while !rest.is_empty() {
        out.push_str(&flat(&mut rest));
    }
    out
}

/// Jusqu'à l'accolade qui ferme, ou la fin.
fn flat(rest: &mut &str) -> String {
    std::iter::from_fn(|| piece(rest)).collect()
}

/// L'argument qui suit.
fn argument(rest: &mut &str) -> String {
    *rest = rest.trim_start();
    piece(rest).unwrap_or_default()
}

/// La pièce suivante : un signe, une commande et ses arguments, un groupe.
/// Rien à l'accolade qui ferme, ni à la fin.
fn piece(rest: &mut &str) -> Option<String> {
    let c = rest.chars().next()?;
    *rest = &rest[c.len_utf8()..];
    Some(match c {
        '}' => return None,
        '{' => flat(rest),
        '^' | '_' => {
            let raised = argument(rest);
            match raised.chars().count() {
                0 => String::new(),
                _ if raised.chars().all(|c| c == '′') => raised,
                1 if matches!(raised.as_str(), "∘" | "°") => "°".into(),
                1 => format!("{c}{raised}"),
                _ => format!("{c}{{{raised}}}"),
            }
        }
        '\\' => command(rest),
        '-' => "−".into(),
        '\'' | '′' => "′".into(),
        '&' | '~' | '\u{200b}' | '\u{2060}' | '\u{feff}' => String::new(),
        c if c.is_whitespace() => String::new(),
        c => plain_letter(c).to_string(),
    })
}

fn command(rest: &mut &str) -> String {
    let n = rest.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(rest.len());
    if n == 0 {
        let Some(sign) = rest.chars().next() else { return String::new() };
        *rest = &rest[sign.len_utf8()..];
        return match sign {
            ',' | ';' | ':' | '!' | ' ' => String::new(),
            '\\' => "¶".into(),
            sign => sign.to_string(),
        };
    }
    let name = &rest[..n];
    *rest = &rest[n..];
    match name {
        "left" | "right" => {
            // Un côté sans parenthèse s'écrit d'un point.
            *rest = rest.trim_start();
            *rest = rest.strip_prefix('.').unwrap_or(rest);
            String::new()
        }
        "frac" => {
            let (over, under) = (argument(rest), argument(rest));
            let over = if is_sum(&over) { format!("({over})") } else { over };
            if is_factor(&under) { format!("{over}/{under}") } else { format!("{over}/({under})") }
        }
        // Le gras et le droit sont de la mise en forme.
        "quad" | "qquad" | "mathrm" | "mathit" | "mathbf" | "boldsymbol" | "mathbb" | "mathsf" | "mathtt" | "text" | "operatorname" => String::new(),
        _ if math::is_function(name) => name.into(),
        _ => {
            if let Some(sign) = math::symbol(name).or_else(|| math::nary(name)) {
                return sign.chars().map(plain_letter).collect();
            }
            let mut out = format!("\\{name}");
            while rest.starts_with('{') {
                out.push_str(&format!("{{{}}}", argument(rest)));
            }
            out
        }
    }
}

/// Une somme, une égalité : au-dessus d'une barre, elle se passe de
/// parenthèses.
pub(super) fn is_sum(shown: &str) -> bool {
    let mut depth = 0;
    shown.char_indices().any(|(at, c)| {
        match c {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => depth -= 1,
            _ => {}
        }
        depth == 0 && at > 0 && matches!(c, '+' | '−' | '±' | '=' | '<' | '>' | '≤' | '≥')
    })
}

/// Un seul facteur, avec ses indices : « s_{fire} », « 24 », « (a+b) ».
pub(super) fn is_factor(shown: &str) -> bool {
    let end = |open: usize, from: char, to: char| -> usize {
        let mut depth = 0;
        let mut at = open;
        for c in shown[open..].chars() {
            at += c.len_utf8();
            depth += i32::from(c == from) - i32::from(c == to);
            if depth == 0 {
                break;
            }
        }
        at
    };
    let number = shown.find(|c: char| !c.is_ascii_digit() && !matches!(c, '.' | ',')).unwrap_or(shown.len());
    let mut at = match shown.chars().next() {
        None => return true,
        Some('(') => end(0, '(', ')'),
        Some('\\') => {
            let mut at = 1 + command_name(shown).len();
            while shown[at..].starts_with('{') {
                at = end(at, '{', '}');
            }
            at
        }
        Some(_) if number > 0 => number,
        Some(c) => c.len_utf8(),
    };
    while let Some(c) = shown[at..].chars().next() {
        at += c.len_utf8();
        match c {
            '′' | '°' => {}
            '^' | '_' if shown[at..].starts_with('{') => at = end(at, '{', '}'),
            '^' | '_' => at += shown[at..].chars().next().map_or(0, char::len_utf8),
            _ => return false,
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_ways_to_write_an_equation_say_the_same() {
        for (tex, word) in [
            (r"\sum_{h=1}^{24}\max(T_h, 0)/24", r"\frac{\sum_{h=1}^{24} \max \left( T_{h},0 \right)}{24}"),
            (r"D/s_\mathrm{fire}", r"\frac{D}{s_{fire}}"),
            (r"(a+b)/(cd)", r"\frac{a+b}{cd}"),
            (r"\widehat R \le 1.01", r"\hat{R}\leq 1.01"),
            (r"^{-2}", "\u{200b}^{-2}"),
            (r"t'", r"t^{'}"),
            (r"T_s\,=\,3{,}600", r"T_{s}=3,600"),
            (r"\mathrm{SW}_{\downarrow,p}", r"{\mathrm{SW}}_{↓,p}"),
            (r"20^{\circ}", "20°"),
        ] {
            assert_eq!(canonical(tex), canonical(word), "{tex}");
        }
    }

    #[test]
    fn a_change_in_an_equation_is_seen() {
        for (a, b) in [(r"T_{s1}", r"T_s1"), (r"\frac{1}{2x}", r"\frac{1}{2}x"), (r"\frac{a+b}{c}", r"a+b/c"), (r"x^2", r"x_2"), (r"\hat{R}", "R"), (r"a-b", r"a+b"), (r"\sqrt{ab}", r"\sqrt{a}b"), (r"\overline{x}y", r"\overline{xy}")] {
            assert_ne!(canonical(a), canonical(b), "{a}");
        }
    }

    #[test]
    fn the_source_of_a_formula_stands_without_its_frame() {
        assert_eq!(formula_source("$x_1$"), "x_1");
        assert_eq!(formula_source("\\begin{equation}\n  a = b \\label{eq:a} % note\n\\end{equation}"), "a = b");
        assert_eq!(formula_source("\\begin{align}\n a &= b \\\\\n c &= d\n\\end{align}"), "\\begin{aligned}a &= b \\\\  c &= d\\end{aligned}");
    }
}
