//! Numéros des renvois, lus dans le `.aux` que LaTeX écrit en compilant.

/// Une étiquette (`\label`) et le numéro que la dernière compilation lui a
/// donné.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Label {
    pub name: String,
    /// « 3 », « S4 », « 2.1 ».
    pub number: String,
    /// L'objet qu'elle désigne ; deux étiquettes d'un même objet l'ont en
    /// commun.
    pub target: String,
}

/// Les étiquettes d'un `.aux`. `document` distingue les objets de deux
/// documents (l'article et ses informations supplémentaires).
pub fn read_labels(aux: &str, document: &str) -> Vec<Label> {
    let mut out = Vec::new();
    for entry in aux.split("\\newlabel").skip(1) {
        let Some((name, rest)) = group(entry) else { continue };
        let Some((fields, _)) = group(rest) else { continue };
        let mut values = Vec::new();
        let mut rest = fields;
        while let Some((value, after)) = group(rest) {
            values.push(value);
            rest = after;
        }
        // cleveref et caption y rangent aussi leurs propres notes.
        let number = plain(values.first().copied().unwrap_or(""));
        if name.contains('@') || number.is_empty() {
            continue;
        }
        let anchor = values.get(3).copied().filter(|a| !a.is_empty()).unwrap_or(&number);
        out.push(Label { name: name.to_string(), target: format!("{document}#{anchor}"), number });
    }
    out
}

/// « {a{b}c}d » → (« a{b}c », « d »).
fn group(text: &str) -> Option<(&str, &str)> {
    let text = text.trim_start().strip_prefix('{')?;
    let mut depth = 1;
    let mut escaped = false;
    for (i, c) in text.char_indices() {
        match c {
            _ if escaped => escaped = false,
            '\\' => escaped = true,
            '{' => depth += 1,
            '}' => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            return Some((&text[..i], &text[i + 1..]));
        }
    }
    None
}

/// « \relax S{4} » → « S4 ».
fn plain(number: &str) -> String {
    let mut out = String::new();
    let mut chars = number.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => while chars.next_if(char::is_ascii_alphabetic).is_some() {},
            '{' | '}' => {}
            c if c.is_whitespace() => {}
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_come_from_the_aux_file() {
        let aux = "\\relax\n\
            \\newlabel{SI:forcing}{{10}{11}{Forcing and \\textbf {melt}}{section.10}{}}\n\
            \\newlabel{SI:forcing@cref}{{[section][10][]10}{[1][11][]11}}\n\
            \\newlabel{SI:melt}{{10}{11}{Forcing and \\textbf {melt}}{section.10}{}}\n\
            \\newlabel{fig:map}{{S\\relax 4}{2}}\n\
            \\newlabel{sub@fig:map}{{a}{2}}\n\
            \\newlabel{broken}{{1}{2";
        let labels = read_labels(aux, "si");
        let seen: Vec<(&str, &str, &str)> = labels.iter().map(|l| (l.name.as_str(), l.number.as_str(), l.target.as_str())).collect();
        assert_eq!(seen, [("SI:forcing", "10", "si#section.10"), ("SI:melt", "10", "si#section.10"), ("fig:map", "S4", "si#S4")]);
    }
}
