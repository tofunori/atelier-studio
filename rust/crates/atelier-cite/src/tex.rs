//! Les citations d'un fichier LaTeX : les lire, et en poser une au curseur
//! sans jamais toucher au reste.

use std::ops::Range;

/// Commandes dont les accolades portent des clés, et qu'on complète d'un clic
/// juste après elles.
const CITES: &[&str] = &[
    "cite", "citep", "citet", "citealp", "citealt", "Citep", "Citet", "Citealp", "Citealt", "autocite", "Autocite", "parencite", "Parencite", "textcite", "Textcite", "footcite",
    "footcitetext", "footfullcite", "fullcite", "smartcite", "Smartcite", "supercite", "onlinecite", "shortcite", "citeA", "shortciteA", "citeNP", "citeasnoun",
];
/// Un nom, une année, un titre : une citation aussi, mais d'un seul travail.
const PARTS: &[&str] = &["citeauthor", "Citeauthor", "citefullauthor", "citeyear", "citeyearpar", "citeyearNP", "citetitle", "citedate", "citeurl", "citenum", "citetalias", "citepalias"];
/// `\autocites[p. 2]{a}{b}` : une clé, ou plus, par accolade.
const SERIES: &[&str] = &["cites", "autocites", "Autocites", "parencites", "Parencites", "textcites", "Textcites", "footcites", "smartcites", "supercites"];

/// Ce que l'app sait poser, dans l'ordre où deux commandes à égalité se départagent.
const PUT: [&str; 4] = ["citep", "autocite", "parencite", "cite"];
/// Classes qui chargent natbib.
const NATBIB_CLASSES: &[&str] = &["copernicus", "elsarticle", "agujournal", "sn-jnl", "igs", "aastex", "mnras"];

/// Contenus que LaTeX n'interprète pas.
const RAW: &[&str] = &["verbatim", "Verbatim", "lstlisting", "minted", "comment", "filecontents"];
const MATH: &[&str] = &["equation", "align", "gather", "multline", "eqnarray", "math", "displaymath", "alignat", "flalign", "tikzpicture"];
/// Commandes dont les premiers arguments ne sont pas du texte.
const NOT_TEXT: &[(&str, usize)] = &[
    ("href", 1), ("textcolor", 1), ("colorbox", 1), ("multicolumn", 2), ("multirow", 2), ("parbox", 1), ("raisebox", 1), ("resizebox", 2), ("scalebox", 1),
];
const NEVER_TEXT: &[&str] = &[
    "label", "ref", "eqref", "autoref", "cref", "Cref", "pageref", "nameref", "nocite", "input", "include", "subfile", "includegraphics", "includepdf", "graphicspath", "bibliography",
    "bibliographystyle", "addbibresource", "url", "nolinkurl", "path", "begin", "end", "usepackage", "documentclass", "vspace", "hspace", "setlength", "addtolength", "setcounter", "si", "SI",
    "qty", "num", "unit", "ang", "ce", "color", "hypersetup", "ensuremath", "lstinputlisting", "hyperref", "bibitem", "verb",
];
/// Pas du texte non plus, et leurs arguments passent un paragraphe.
const DEFINITIONS: &[&str] = &["newcommand", "renewcommand", "providecommand", "newenvironment", "renewenvironment", "def"];
/// Une adresse, où `%` est un signe comme un autre.
const ADDRESSES: &[&str] = &["url", "nolinkurl", "path", "href"];

/// Un texte où commentaires et contenus bruts sont blanchis, à longueur égale.
pub struct Source<'a> {
    text: &'a str,
    clear: String,
    /// Zones blanchies : y écrire ne se verrait pas dans le PDF.
    hidden: Vec<Range<usize>>,
    /// Ce que LaTeX compose : après `\begin{document}`, avant `\end{document}`.
    body: Range<usize>,
}

/// Une commande de citation et ses clés.
#[derive(Debug, Clone, PartialEq)]
pub struct Cite {
    pub command: String,
    pub span: Range<usize>,
    /// L'intérieur de chaque accolade.
    groups: Vec<Range<usize>>,
}

/// Où la citation se pose.
#[derive(Debug, Clone, PartialEq)]
pub enum Spot {
    /// Dans la liste d'une citation déjà là.
    Join { span: Range<usize>, at: usize, separator: String, known: Vec<String> },
    New { at: usize, before: &'static str, after: &'static str },
}

/// Un remplacement dans le document, en unités UTF-16 comme les éditeurs.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Edit {
    pub at: usize,
    pub insert: String,
    /// La citation une fois posée ; le curseur va à sa fin.
    pub shown: Range<usize>,
}

pub fn utf16(text: &str, byte: usize) -> usize {
    text[..byte].encode_utf16().count()
}

pub fn byte(text: &str, utf16: usize) -> Option<usize> {
    let mut units = 0;
    for (at, c) in text.char_indices() {
        if units >= utf16 {
            return (units == utf16).then_some(at);
        }
        units += c.len_utf16();
    }
    (units == utf16).then_some(text.len())
}

/// `\nom` ou `\nom*` : début, fin, nom.
fn command_at(text: &str, at: usize) -> Option<(usize, &str)> {
    let rest = text[at..].strip_prefix('\\')?;
    let length = rest.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(rest.len());
    let star = usize::from(length > 0 && rest[length..].starts_with('*'));
    (length > 0).then(|| (at + 1 + length + star, &rest[..length]))
}

fn commands(text: &str) -> impl Iterator<Item = (usize, usize, &str)> {
    let mut from = 0;
    std::iter::from_fn(move || {
        while let Some(found) = text[from..].find('\\') {
            let at = from + found;
            if let Some((end, name)) = command_at(text, at) {
                from = end;
                return Some((at, end, name));
            }
            from = at + 1 + text[at + 1..].chars().next().map_or(0, char::len_utf8);
        }
        None
    })
}

fn skip_blank(text: &str, at: usize) -> usize {
    text.len() - text[at..].trim_start().len()
}

/// L'intérieur de `{…}` ou `[…]` ouvert en `at`.
fn argument(text: &str, at: usize, open: char, close: char) -> Option<Range<usize>> {
    let (mut depth, mut braces, mut escaped) = (0, 0, false);
    for (i, c) in text[at..].char_indices() {
        if std::mem::take(&mut escaped) {
            continue;
        }
        match c {
            '\\' => escaped = true,
            _ if c == open && (open == '{' || braces == 0) => depth += 1,
            _ if c == close && (open == '{' || braces == 0) => {
                depth -= 1;
                if depth == 0 {
                    return Some(at + 1..at + i);
                }
            }
            '{' => braces += 1,
            '}' => braces -= 1,
            _ => {}
        }
        if depth == 0 {
            return None;
        }
    }
    None
}

/// Premier `{…}` d'une commande, ses options passées.
fn first_argument(text: &str, mut at: usize) -> Option<Range<usize>> {
    loop {
        at = skip_blank(text, at);
        match text[at..].chars().next()? {
            '[' => at = argument(text, at, '[', ']')?.end + 1,
            '{' => return argument(text, at, '{', '}'),
            _ => return None,
        }
    }
}

/// Le nom que `\begin` ou `\end` porte.
fn environment(text: &str, name: &str, end: usize) -> Option<Range<usize>> {
    matches!(name, "begin" | "end").then(|| first_argument(text, end)).flatten()
}

fn named(list: &[&str], environment: &str) -> bool {
    list.contains(&environment.trim_end_matches('*'))
}

/// Commentaires, `\verb` et contenus bruts.
fn hidden(text: &str) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = Vec::new();
    let mut at = 0;
    while let Some(found) = text[at..].find(['\\', '%']) {
        let start = at + found;
        if text[start..].starts_with('%') {
            at = text[start..].find('\n').map_or(text.len(), |n| start + n);
            out.push(start..at);
            continue;
        }
        let Some((end, name)) = command_at(text, start) else {
            at = start + 1 + text[start + 1..].chars().next().map_or(0, char::len_utf8);
            continue;
        };
        at = end;
        if name == "verb" {
            let Some(mark) = text[end..].chars().next() else { break };
            let inner = end + mark.len_utf8();
            let line = text[inner..].find('\n').unwrap_or(text.len() - inner);
            at = text[inner..inner + line].find(mark).map_or(inner + line, |n| inner + n + mark.len_utf8());
            out.push(start..at);
        } else if ADDRESSES.contains(&name) {
            at = first_argument(text, end).map_or(end, |inner| inner.end + 1);
        } else if let Some(inner) = environment(text, name, end).filter(|inner| name == "begin" && named(RAW, &text[inner.clone()])) {
            let close = format!("\\end{{{}}}", &text[inner.clone()]);
            at = text[inner.end..].find(&close).map_or(text.len(), |n| inner.end + n);
            out.push(inner.end + 1..at.max(inner.end + 1));
        }
    }
    out
}

impl<'a> Source<'a> {
    pub fn new(text: &'a str) -> Self {
        let hidden = hidden(text);
        let mut clear = String::with_capacity(text.len());
        let mut from = 0;
        for zone in &hidden {
            clear.push_str(&text[from..zone.start]);
            clear.extend(text[zone.clone()].bytes().map(|b| if b == b'\n' { '\n' } else { ' ' }));
            from = zone.end;
        }
        clear.push_str(&text[from..]);
        let start = clear.find("\\begin{document}").map_or(0, |at| at + "\\begin{document}".len());
        let end = clear[start..].find("\\end{document}").map_or(text.len(), |at| start + at);
        Self { text, clear, hidden, body: start..end }
    }

    fn cite(&self, start: usize, mut end: usize, name: &str) -> Option<Cite> {
        let series = SERIES.contains(&name);
        if !series && !CITES.contains(&name) && !PARTS.contains(&name) {
            return None;
        }
        let mut groups = Vec::new();
        while series || groups.is_empty() {
            let next = skip_blank(&self.clear, end);
            if series && self.clear[next..].starts_with('(') {
                end = argument(&self.clear, next, '(', ')')?.end + 1;
                continue;
            }
            // `\cites{a}{b}` puis une phrase entre accolades plus loin : seules
            // comptent celles qui se touchent.
            if !groups.is_empty() && next != end {
                break;
            }
            let Some(inner) = first_argument(&self.clear, end) else { break };
            end = inner.end + 1;
            groups.push(inner);
        }
        (!groups.is_empty()).then(|| Cite { command: name.into(), span: start..end, groups })
    }

    /// Les citations que le PDF montre. `\nocite` n'en est pas une.
    pub fn cites(&self) -> Vec<Cite> {
        commands(&self.clear).filter(|(at, _, _)| self.body.contains(at)).filter_map(|(at, end, name)| self.cite(at, end, name)).collect()
    }

    /// Clés d'une accolade, et leur place.
    fn keys(&self, group: &Range<usize>) -> Vec<Range<usize>> {
        let mut at = group.start;
        let mut out = Vec::new();
        for piece in self.clear[group.clone()].split(',') {
            let start = at + (piece.len() - piece.trim_start().len());
            if !piece.trim().is_empty() {
                out.push(start..start + piece.trim().len());
            }
            at += piece.len() + 1;
        }
        out
    }

    /// Chaque clé citée, dans l'ordre du texte, et où.
    pub fn cited(&self) -> Vec<(&str, usize)> {
        self.cites().iter().flat_map(|cite| cite.groups.iter().flat_map(|group| self.keys(group)).map(|key| (&self.clear[key], cite.span.start))).collect()
    }

    /// Où poser une citation demandée en `at` ; rien si le texte n'en veut pas là.
    pub fn spot(&self, at: usize) -> Option<Spot> {
        if at < self.body.start || at > self.body.end || self.hidden.iter().any(|zone| zone.start < at && at <= zone.end) {
            return None;
        }
        let inside = |cite: &Cite| cite.span.start < at && (at < cite.span.end || (at == cite.span.end && !PARTS.contains(&cite.command.as_str())));
        if let Some(cite) = self.cites().into_iter().find(inside) {
            return Some(self.join(&cite, at));
        }
        if !self.takes_text(at) {
            return None;
        }
        let word = |c: char| c.is_alphanumeric() || c == '\'' || c == '’';
        let mut at = at;
        if self.text[..at].ends_with(word) && self.text[at..].starts_with(word) {
            at += self.text[at..].find(|c| !word(c)).unwrap_or(self.text.len() - at);
        }
        let glued = |c: char| c.is_whitespace() || "~([{«“‘`/".contains(c);
        let before = if self.text[..at].chars().next_back().is_none_or(glued) { "" } else { " " };
        let after = if self.text[at..].starts_with(|c: char| c.is_alphanumeric() || "\\$(«“`".contains(c)) { " " } else { "" };
        Some(Spot::New { at, before, after })
    }

    fn join(&self, cite: &Cite, at: usize) -> Spot {
        let group = cite.groups.iter().find(|group| group.start <= at && at <= group.end).or(cite.groups.last()).cloned().unwrap_or(at..at);
        let keys = self.keys(&group);
        let separator = match &keys[..] {
            [.., a, b] => &self.text[a.end..b.start],
            _ => ",",
        };
        // Un commentaire entre deux clés ne se recopie pas.
        let separator = if separator.trim() == "," { separator } else { "," };
        Spot::Join {
            span: cite.span.clone(),
            at: keys.last().map_or(group.start, |key| key.end),
            separator: separator.into(),
            known: keys.into_iter().map(|key| self.clear[key].to_string()).collect(),
        }
    }

    /// `at` est-il dans du texte composé : ni dans une formule, ni dans un nom de
    /// commande, ni dans un argument qui n'est pas du texte ?
    fn takes_text(&self, at: usize) -> bool {
        struct Open<'t> {
            owner: &'t str,
            rank: usize,
            close: char,
        }
        let text = &self.clear;
        let mut stack: Vec<Open> = Vec::new();
        let (mut math, mut displayed, mut math_environments) = (false, false, 0i32);
        // La commande qui attend peut-être un argument, et son rang.
        let mut owner: Option<(&str, usize)> = None;
        let mut i = self.body.start;
        while i < at {
            let c = text[i..].chars().next().unwrap_or(' ');
            let mut next = i + c.len_utf8();
            match c {
                '\\' => {
                    if let Some((end, name)) = command_at(text, i) {
                        if at < end {
                            return false;
                        }
                        next = end;
                        if environment(text, name, end).is_some_and(|inner| named(MATH, &text[inner])) {
                            math_environments += if name == "begin" { 1 } else { -1 };
                        }
                        owner = Some((name, 0));
                    } else {
                        let sign = text[next..].chars().next().unwrap_or(' ');
                        next += sign.len_utf8();
                        if at < next {
                            return false;
                        }
                        displayed = match sign {
                            '[' | '(' => true,
                            ']' | ')' => false,
                            _ => displayed,
                        };
                        owner = None;
                    }
                }
                '$' => {
                    if text[next..].starts_with('$') {
                        next += 1;
                    }
                    if at < next {
                        return false;
                    }
                    math = !math;
                    owner = None;
                }
                '{' => {
                    let (name, rank) = owner.take().unwrap_or(("", 0));
                    stack.push(Open { owner: name, rank, close: '}' });
                }
                '[' if owner.is_some() => {
                    let (name, rank) = owner.take().unwrap_or(("", 0));
                    stack.push(Open { owner: name, rank, close: ']' });
                }
                '}' | ']' if stack.last().is_some_and(|open| open.close == c) => {
                    owner = stack.pop().filter(|open| !open.owner.is_empty()).map(|open| (open.owner, open.rank + usize::from(c == '}')));
                }
                '\n' if text[next..].trim_start_matches([' ', '\t']).starts_with('\n') => {
                    // Ni une formule, ni un renvoi mal fermé ne passent un paragraphe.
                    (math, owner) = (false, None);
                    stack.retain(|open| !NEVER_TEXT.contains(&open.owner));
                }
                _ if c.is_whitespace() => {}
                _ => owner = None,
            }
            i = next;
        }
        let refused = |open: &Open| {
            [NEVER_TEXT, DEFINITIONS].iter().any(|list| list.contains(&open.owner))
                || (open.close == ']' && open.owner != "item")
                || NOT_TEXT.iter().any(|(name, count)| *name == open.owner && open.rank < *count)
        };
        let between_arguments = owner.is_some() && text[at..].trim_start_matches([' ', '\t']).starts_with(['{', '[']);
        !math && !displayed && math_environments <= 0 && !between_arguments && !stack.iter().any(refused)
    }

    fn uses(&self, wanted: &str, list: &[&str]) -> bool {
        commands(&self.clear)
            .filter(|(_, _, name)| *name == wanted)
            .filter_map(|(_, end, _)| first_argument(&self.clear, end))
            .any(|inner| self.clear[inner].split(',').any(|used| list.iter().any(|name| used.trim().starts_with(name))))
    }

    fn dominant(&self) -> Option<&'static str> {
        let cites = self.cites();
        let count = |name: &str| cites.iter().filter(|cite| cite.command == name).count();
        // `rev` : à égalité, `max_by_key` garde le dernier.
        PUT.into_iter().rev().map(|name| (name, count(name))).filter(|(_, n)| *n > 0).max_by_key(|(_, n)| *n).map(|(name, _)| name)
    }
}

/// La commande à poser : celle du fichier, sinon celle du manuscrit, sinon
/// celle que ses paquets offrent.
pub fn command(current: &Source, manuscript: &[Source]) -> &'static str {
    let mut all = std::iter::once(current).chain(manuscript);
    if let Some(name) = all.clone().find_map(Source::dominant) {
        return name;
    }
    if all.clone().any(|s| s.uses("usepackage", &["natbib"]) || s.uses("documentclass", NATBIB_CLASSES)) {
        "citep"
    } else if all.any(|s| s.uses("usepackage", &["biblatex"])) {
        "autocite"
    } else {
        "cite"
    }
}

impl Spot {
    pub fn edit(&self, text: &str, keys: &[String], command: &str) -> Edit {
        let units = |s: &str| s.encode_utf16().count();
        let there = if let Spot::Join { known, .. } = self { &known[..] } else { &[] };
        let mut new: Vec<&str> = Vec::new();
        for key in keys {
            if !there.contains(key) && !new.contains(&key.as_str()) {
                new.push(key);
            }
        }
        match self {
            Spot::Join { span, at, separator, known } => {
                let lead = if known.is_empty() || new.is_empty() { "" } else { separator };
                let insert = format!("{lead}{}", new.join(separator));
                let shown = utf16(text, span.start)..utf16(text, span.end) + units(&insert);
                Edit { at: utf16(text, *at), insert, shown }
            }
            Spot::New { at, before, after } => {
                let cite = format!("\\{command}{{{}}}", new.join(","));
                let at = utf16(text, *at);
                let start = at + units(before);
                Edit { at, shown: start..start + units(&cite), insert: format!("{before}{cite}{after}") }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Pose `x` (et `y`) au `|`, et montre le curseur de la même façon.
    fn put(marked: &str, keys: &[&str]) -> Option<String> {
        let at = marked.find('|').unwrap();
        let text = marked.replacen('|', "", 1);
        let keys: Vec<String> = keys.iter().map(|k| k.to_string()).collect();
        let edit = Source::new(&text).spot(at)?.edit(&text, &keys, "citep");
        let place = byte(&text, edit.at).unwrap();
        let mut out = format!("{}{}{}", &text[..place], edit.insert, &text[place..]);
        assert!(out[byte(&out, edit.shown.start).unwrap()..].starts_with('\\'), "{out}");
        out.insert(byte(&out, edit.shown.end).unwrap(), '|');
        Some(out)
    }

    #[test]
    fn au_curseur_avec_les_bonnes_espaces() {
        for (before, after) in [
            ("la glace|.", "la glace \\citep{x}|."),
            ("la glace |fond", "la glace \\citep{x}| fond"),
            ("la glace| fond", "la glace \\citep{x}| fond"),
            ("la gla|ce fond", "la glace \\citep{x}| fond"),
            ("été 🧊 à (|)", "été 🧊 à (\\citep{x}|)"),
            ("glace~|", "glace~\\citep{x}|"),
            ("\\textit{glace|}", "\\textit{glace \\citep{x}|}"),
            ("\\caption{Albédo|.}", "\\caption{Albédo \\citep{x}|.}"),
            ("à 5\\,\\% |et $x$", "à 5\\,\\% \\citep{x}| et $x$"),
            ("\\href{a%20b}{lien|}", "\\href{a%20b}{lien \\citep{x}|}"),
            ("\\url{a%20b} fond|", "\\url{a%20b} fond \\citep{x}|"),
            ("\\item[|] un", "\\item[\\citep{x}|] un"),
            ("|", "\\citep{x}|"),
        ] {
            assert_eq!(put(before, &["x"]).as_deref(), Some(after), "{before}");
        }
        assert_eq!(put("a |", &["x", "y", "x"]).as_deref(), Some("a \\citep{x,y}|"));
    }

    #[test]
    fn dans_une_citation_la_cle_rejoint_la_liste() {
        for (before, after) in [
            ("a \\citep{b|} c", "a \\citep{b,x}| c"),
            ("a \\citep{b}| c", "a \\citep{b,x}| c"),
            ("a \\citep{|b, c}.", "a \\citep{b, c, x}|."),
            ("a \\citep[voir][p.~2|]{b}", "a \\citep[voir][p.~2]{b,x}|"),
            ("a \\cite{|}", "a \\cite{x}|"),
            ("a \\autocite{b, x}|", "a \\autocite{b, x}|"),
            ("a \\autocites{b}[p. 2]{c}|", "a \\autocites{b}[p. 2]{c,x}|"),
            ("a \\citep{b,% note, ici\n c|}", "a \\citep{b,% note, ici\n c,x}|"),
            ("\\citeauthor{b}| dit", "\\citeauthor{b} \\citep{x}| dit"),
        ] {
            assert_eq!(put(before, &["x"]).as_deref(), Some(after), "{before}");
        }
        assert_eq!(put("\\citet{b}|", &["b", "x", "y"]).as_deref(), Some("\\citet{b,x,y}|"));
    }

    #[test]
    fn refus_la_ou_une_citation_casserait_le_texte() {
        for text in [
            "a % note |",
            "$x + |y$",
            "\\begin{equation}\nx|\n\\end{equation}",
            "\\begin{align*}x|\\end{align*}",
            "\\[ x | \\]",
            "voir \\ref{fig:|a}",
            "voir \\ref{fig: puis|",
            "\\newcommand{\\a}{un\n\ndeux|}",
            "\\tex|tit{a}",
            "\\textit|{a}",
            "\\includegraphics[width=|2cm]{a}",
            "\\href{a|}{b}",
            "\\begin{fig|ure}",
            "\\begin{figure}[h|t]",
            "\\documentclass{article}|\n\\begin{document}\na\\end{document}",
            "\\begin{document}a\\end{document}\n|",
            "\\verb+a|b+",
            "\\begin{verbatim}\n|a\n\\end{verbatim}",
            "a \\|% b",
        ] {
            assert_eq!(put(text, &["x"]), None, "{text}");
        }
        assert!(put("prix : 5\\$ |et", &["x"]).is_some());
        assert!(put("$x$ \n\n seul $ ici\n\n puis |", &["x"]).is_some());
        assert!(put("voir \\ref{fig: puis\n\n la glace |", &["x"]).is_some());
    }

    #[test]
    fn cles_citees_sans_les_commentaires() {
        let text = "\\documentclass{article}\\newcommand{\\c}{\\cite{non}}\\begin{document}\nà \\citep[p. 3]{a, b} % \\citep{c}\n\\nocite{*}\\nocite{d} \\url{a%20b}\\citet*{a}\\citestyle{agu}\\footcites{e}{f} \\% \\cite{g}\\end{document}\\cite{h}";
        let source = Source::new(text);
        assert_eq!(source.cited().iter().map(|(key, _)| *key).collect::<Vec<_>>(), ["a", "b", "a", "e", "f", "g"]);
        assert!(text[source.cited()[0].1..].starts_with("\\citep[p. 3]"));
        assert_eq!(Source::new("\\cite{a").cited(), []);
    }

    #[test]
    fn commande_dominante() {
        let of = |current: &str, rest: &[&str]| command(&Source::new(current), &rest.iter().map(|t| Source::new(t)).collect::<Vec<_>>());
        assert_eq!(of("\\citep{a}\\cite{b}\\citep{c}\\citet{d}\\citet{e}\\citet{f}", &[]), "citep");
        assert_eq!(of("\\parencite{a}", &["\\citep{a}\\citep{b}"]), "parencite");
        assert_eq!(of("rien", &["", "\\autocite{a}"]), "autocite");
        assert_eq!(of("rien", &["\\usepackage[round]{natbib}"]), "citep");
        assert_eq!(of("rien", &["\\documentclass[tc, manuscript]{copernicus}"]), "citep");
        assert_eq!(of("rien", &["\\usepackage[style=apa]{csquotes, biblatex}"]), "autocite");
        assert_eq!(of("% \\usepackage{natbib}", &[]), "cite");
    }

    #[test]
    fn unites_des_editeurs() {
        assert_eq!((utf16("é🧊a", 6), byte("é🧊a", 3), byte("é🧊a", 2), byte("é", 1), byte("é", 2)), (3, Some(6), None, Some(2), None));
    }
}
