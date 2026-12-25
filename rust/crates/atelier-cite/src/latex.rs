//! Du texte de Zotero (balises HTML, Unicode) en LaTeX.

use unicode_normalization::UnicodeNormalization;

/// Balises de Zotero, et ce qu'elles deviennent.
fn command(tag: &str, attributes: &str) -> Option<&'static str> {
    Some(match tag {
        "i" | "em" => "\\textit{",
        "b" | "strong" => "\\textbf{",
        "sub" => "\\textsubscript{",
        "sup" => "\\textsuperscript{",
        "span" if attributes.contains("small-caps") => "\\textsc{",
        "span" if attributes.contains("nocase") => "{",
        _ => return None,
    })
}

/// Ce que LaTeX, ou une police courante, ne lit pas tel quel. Les accolades
/// disparaissent : BibTeX les compte, même précédées d'une barre.
fn sign(c: char) -> Option<&'static str> {
    Some(match c {
        '{' | '}' | '\u{ad}' | '\u{200b}' | '\u{2060}' | '\u{feff}' => "",
        '&' => "\\&",
        '%' => "\\%",
        '$' => "\\$",
        '#' => "\\#",
        '_' => "\\_",
        '~' => "\\textasciitilde{}",
        '^' => "\\textasciicircum{}",
        '\\' => "\\textbackslash{}",
        '<' => "\\textless{}",
        '>' => "\\textgreater{}",
        '\u{a0}' | '\u{202f}' | '\u{2007}' | '\u{2009}' => "~",
        '\u{2010}' | '\u{2011}' => "-",
        '−' => "$-$",
        '≤' => "$\\leq$",
        '≥' => "$\\geq$",
        '≈' => "$\\approx$",
        '∼' => "$\\sim$",
        '→' => "$\\rightarrow$",
        '∞' => "$\\infty$",
        '′' => "$'$",
        'α' => "$\\alpha$",
        'β' => "$\\beta$",
        'γ' => "$\\gamma$",
        'δ' => "$\\delta$",
        'ε' => "$\\varepsilon$",
        'θ' => "$\\theta$",
        'κ' => "$\\kappa$",
        'λ' => "$\\lambda$",
        'μ' => "$\\mu$",
        'ν' => "$\\nu$",
        'π' => "$\\pi$",
        'ρ' => "$\\rho$",
        'σ' => "$\\sigma$",
        'τ' => "$\\tau$",
        'φ' => "$\\varphi$",
        'χ' => "$\\chi$",
        'ψ' => "$\\psi$",
        'ω' => "$\\omega$",
        'Γ' => "$\\Gamma$",
        'Δ' => "$\\Delta$",
        'Θ' => "$\\Theta$",
        'Λ' => "$\\Lambda$",
        'Σ' => "$\\Sigma$",
        'Φ' => "$\\Phi$",
        'Ω' => "$\\Omega$",
        _ => return None,
    })
}

/// « ₂ » et « ⁻ » : la commande et le signe ordinaire.
fn shifted(c: char) -> Option<(&'static str, char)> {
    let sub = "₀₁₂₃₄₅₆₇₈₉₊₋".chars().position(|x| x == c).map(|i| ("\\textsubscript", i));
    let sup = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻".chars().position(|x| x == c).map(|i| ("\\textsuperscript", i));
    sub.or(sup).and_then(|(name, i)| Some((name, "0123456789+-".chars().nth(i)?)))
}

fn entity(rest: &str) -> Option<(char, usize)> {
    [("&amp;", '&'), ("&lt;", '<'), ("&gt;", '>'), ("&quot;", '"'), ("&#39;", '\''), ("&apos;", '\''), ("&nbsp;", '\u{a0}')]
        .into_iter()
        .find(|(name, _)| rest.starts_with(name))
        .map(|(name, c)| (c, name.len()))
}

/// La balise qui commence `rest` : son nom, ses attributs, sa longueur.
fn tag(rest: &str) -> Option<(bool, String, &str, usize)> {
    let inner = &rest.strip_prefix('<')?[..rest.find('>')? - 1];
    let closing = inner.starts_with('/');
    let body = inner.trim_start_matches('/');
    let end = body.find(|c: char| !c.is_ascii_alphanumeric() && c != ':').unwrap_or(body.len());
    let (name, attributes) = body.split_at(end);
    let named = name.starts_with(|c: char| c.is_ascii_alphabetic()) && (attributes.is_empty() || attributes.starts_with([' ', '/']));
    (named && !attributes.contains('<')).then(|| (closing, name.to_ascii_lowercase(), attributes, inner.len() + 2))
}

/// Texte lisible par LaTeX, accolades toujours équilibrées, accents laissés.
pub(crate) fn from_markup(source: &str) -> String {
    let mut out = String::with_capacity(source.len() + 16);
    // Une balise ouverte sans traduction garde sa place, pour sa fermeture.
    let mut open: Vec<(String, bool)> = Vec::new();
    let mut at = 0;
    while let Some(c) = source[at..].chars().next() {
        let rest = &source[at..];
        if let Some((closing, name, attributes, length)) = tag(rest) {
            if closing {
                if let Some(rank) = open.iter().rposition(|(n, _)| *n == name) {
                    open.drain(rank..).filter(|(_, translated)| *translated).for_each(|_| out.push('}'));
                }
            } else if !attributes.ends_with('/') && name != "br" {
                let translated = command(&name, attributes);
                out.push_str(translated.unwrap_or(""));
                open.push((name, translated.is_some()));
            } else {
                out.push(' ');
            }
            at += length;
            continue;
        }
        let (c, length) = entity(rest).unwrap_or((c, c.len_utf8()));
        at += length;
        if let Some(latex) = sign(c) {
            out.push_str(latex);
        } else if let Some((name, plain)) = shifted(c) {
            // « ⁻² » : une seule commande pour toute la suite.
            if out.ends_with('}') && out.rfind('{').is_some_and(|brace| out[..brace].ends_with(name)) {
                out.pop();
            } else {
                out.push_str(name);
                out.push('{');
            }
            out.push(plain);
            out.push('}');
        } else {
            out.push(if c.is_whitespace() { ' ' } else { c });
        }
    }
    open.iter().filter(|(_, translated)| *translated).for_each(|_| out.push('}'));
    out.split(' ').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Un mot du titre et ce qui l'entoure : `(`, `ERA5`, `)`, et le blanc qui suit.
struct Word<'a> {
    before: &'a str,
    core: &'a str,
    after: &'a str,
    gap: Option<char>,
}

fn word(raw: &str, gap: Option<char>) -> Word<'_> {
    let head = raw.find(|c: char| c.is_alphanumeric() || "\\{$".contains(c)).unwrap_or(raw.len());
    let tail = raw.trim_end_matches(|c: char| !c.is_alphanumeric() && !"}$".contains(c)).len().max(head);
    Word { before: &raw[..head], core: &raw[head..tail], after: &raw[tail..], gap }
}

/// Les mots séparés par un blanc hors de toute accolade.
fn words(text: &str) -> Vec<Word<'_>> {
    let mut out = Vec::new();
    let (mut depth, mut start) = (0i32, 0);
    for (i, c) in text.char_indices() {
        match c {
            '{' => depth += 1,
            '}' => depth -= 1,
            ' ' | '~' if depth == 0 => {
                out.push(word(&text[start..i], Some(c)));
                start = i + 1;
            }
            _ => {}
        }
    }
    out.push(word(&text[start..], None));
    out
}

/// Majuscules hors accolades et hors commandes : celles qu'un style peut
/// abaisser. `first` : la première lettre du titre, que tout style garde.
fn at_risk(core: &str, first: bool) -> bool {
    let (mut depth, mut command, mut seen) = (0i32, false, 0);
    for c in core.chars() {
        match c {
            '\\' => command = true,
            '{' => depth += 1,
            '}' => depth -= 1,
            _ if command && c.is_ascii_alphabetic() => continue,
            _ => {}
        }
        if c != '\\' {
            command = false;
        }
        if depth == 0 && c.is_alphabetic() {
            seen += 1;
            if c.is_uppercase() && !(first && seen == 1) {
                return true;
            }
        }
    }
    false
}

/// Noms propres et sigles entre accolades, mots voisins ensemble :
/// « {ERA5} winds over the {Greenland Ice Sheet} ».
pub(crate) fn protect_capitals(title: &str) -> String {
    let words = words(title);
    let mut out = String::with_capacity(title.len() + 16);
    let mut grouped = false;
    for (i, word) in words.iter().enumerate() {
        let opens = i == 0 || words[i - 1].after.ends_with(':');
        let risk = at_risk(word.core, opens);
        out.push_str(word.before);
        if risk && !grouped {
            // Une barre juste après l'accolade ferait un « caractère spécial »
            // de BibTeX, qui en change la casse.
            out.push_str(if word.core.starts_with('\\') { "{{}" } else { "{" });
        }
        out.push_str(word.core);
        let next = words.get(i + 1);
        grouped = risk && word.after.is_empty() && next.is_some_and(|n| n.before.is_empty() && at_risk(n.core, false));
        if risk && !grouped {
            out.push('}');
        }
        out.push_str(word.after);
        out.extend(word.gap);
    }
    out
}

/// Le même texte en ASCII, pour un .bib qui n'est pas en UTF-8 ou qui écrit
/// ses accents en commandes. `None` : un signe n'a pas d'écriture connue.
pub(crate) fn to_ascii(text: &str) -> Option<String> {
    let mut out = String::with_capacity(text.len());
    for c in text.nfc() {
        if c.is_ascii() {
            out.push(c);
            continue;
        }
        let whole = match c {
            'ø' => "{\\o}",
            'Ø' => "{\\O}",
            'æ' => "{\\ae}",
            'Æ' => "{\\AE}",
            'œ' => "{\\oe}",
            'Œ' => "{\\OE}",
            'ß' => "{\\ss}",
            'ł' => "{\\l}",
            'Ł' => "{\\L}",
            'đ' => "{\\dj}",
            'Đ' => "{\\DJ}",
            'ð' => "{\\dh}",
            'Ð' => "{\\DH}",
            'þ' => "{\\th}",
            'Þ' => "{\\TH}",
            'ı' => "{\\i}",
            '–' => "--",
            '—' => "---",
            '‘' => "`",
            '’' | 'ʼ' => "'",
            '“' => "``",
            '”' => "''",
            '«' => "{\\guillemotleft}",
            '»' => "{\\guillemotright}",
            '…' => "{\\ldots}",
            '°' => "{\\textdegree}",
            'µ' => "{\\textmu}",
            '×' => "$\\times$",
            '±' => "$\\pm$",
            '·' => "$\\cdot$",
            _ => "",
        };
        if !whole.is_empty() {
            out.push_str(whole);
            continue;
        }
        let mut parts = std::iter::once(c).nfd();
        let letter = parts.next().filter(char::is_ascii_alphabetic)?;
        let marks: Vec<char> = parts.collect();
        let [mark] = marks[..] else { return None };
        let accent = match mark {
            '\u{300}' => '`',
            '\u{301}' => '\'',
            '\u{302}' => '^',
            '\u{303}' => '~',
            '\u{304}' => '=',
            '\u{306}' => 'u',
            '\u{307}' => '.',
            '\u{308}' => '"',
            '\u{30a}' => 'r',
            '\u{30b}' => 'H',
            '\u{30c}' => 'v',
            '\u{323}' => 'd',
            '\u{327}' => 'c',
            '\u{328}' => 'k',
            _ => return None,
        };
        let base = if letter == 'i' && accent != 'k' { "\\i".to_string() } else { letter.to_string() };
        out.push_str(&if accent.is_ascii_alphabetic() || base.len() > 1 { format!("{{\\{accent}{{{base}}}}}") } else { format!("{{\\{accent}{base}}}") });
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn balises_entites_et_signes() {
        assert_eq!(from_markup("CO<sub>2</sub> &amp; <i>Picea</i> &lt;5&nbsp;% of 10⁻² m₂"), "CO\\textsubscript{2} \\& \\textit{Picea} \\textless{}5~\\% of 10\\textsuperscript{-2} m\\textsubscript{2}");
        assert_eq!(from_markup("<i>ouvert <b>jamais fermé"), "\\textit{ouvert \\textbf{jamais fermé}}");
        assert_eq!(from_markup("a < b > c, {x} </i>"), "a \\textless{} b \\textgreater{} c, x");
        assert_eq!(from_markup("<span class=\"nocase\">van der Waals</span> <jats:p>x</jats:p>"), "{van der Waals} x");
        assert_eq!(from_markup("Ice‐sheet δ¹⁸O\n records"), "Ice-sheet $\\delta$\\textsuperscript{18}O records");
    }

    #[test]
    fn noms_propres_et_sigles_proteges() {
        assert_eq!(protect_capitals("Albedo of the Greenland Ice Sheet (MODIS), 2000–2018"), "Albedo of the {Greenland Ice Sheet} ({MODIS}), 2000–2018");
        assert_eq!(protect_capitals("ERA5 winds: evidence from Svalbard"), "{ERA5} winds: evidence from {Svalbard}");
        assert_eq!(protect_capitals("Neige et poussière dans les Alpes"), "Neige et poussière dans les {Alpes}");
        assert_eq!(protect_capitals("Snow: Methods? Results"), "Snow: Methods? {Results}");
        assert_eq!(protect_capitals("Sources of CO\\textsubscript{2} and \\textit{Picea abies}"), "Sources of {CO\\textsubscript{2}} and \\textit{Picea abies}");
        assert_eq!(protect_capitals("Uptake of \\textit{E}Coli"), "Uptake of {{}\\textit{E}Coli}");
        assert_eq!(protect_capitals(""), "");
    }

    #[test]
    fn accents_en_commandes_ou_refus() {
        assert_eq!(to_ascii("Hétérogénéité – Šilc, Åke, naïf, Çelik").as_deref(), Some("H{\\'e}t{\\'e}rog{\\'e}n{\\'e}it{\\'e} -- {\\v{S}}ilc, {\\r{A}}ke, na{\\\"{\\i}}f, {\\c{C}}elik"));
        assert_eq!(to_ascii("Søren Æ ßœ"), Some("S{\\o}ren {\\AE} {\\ss}{\\oe}".into()));
        assert_eq!(to_ascii("Лёд"), None);
    }
}
