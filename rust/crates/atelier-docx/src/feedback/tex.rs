//! Le .tex lu comme il s'imprime.
//!
//! Chaque octet du corps du document appartient à un [`Atom`] : un mot, un
//! signe, un blanc, une citation, un renvoi, ou une commande qui n'imprime
//! rien. Une retouche de Word se pose ainsi sur les signes voulus, et sur eux
//! seuls : le reste de la source se recopie tel quel (`super::merge`).
//!
//! Les [`TexToken`] sont les mots de cette lecture ; ils servent à retrouver
//! un passage (`super::align`).
//!
//! Une équation se lit comme du texte quand Word l'écrit aussi en clair
//! (« −0,004 », « ρ = 0,74 ») ; ce qui porte un indice, un exposant ou une
//! fraction reste un signe d'un seul tenant.

use super::Label;
use super::bib::Reference;
use super::latex::command_name;
use super::packages::{Packages, arity, declares};
use crate::math;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization as _;

/// Un fichier du projet LaTeX lu pendant le déroulé des `\input`.
#[derive(Debug, Clone, Serialize)]
pub struct TexFile {
    pub path: PathBuf,
    #[serde(skip)]
    pub text: String,
}

/// Un mot du .tex : sa forme normalisée et ses octets dans son fichier.
#[derive(Debug, Clone)]
pub struct TexToken {
    pub word: String,
    pub file: usize,
    pub start: usize,
    pub end: usize,
    /// Clé d'un \cite : jamais un mot du texte.
    pub(super) cite: bool,
    /// Son premier signe dans `TexText::atoms`.
    pub(super) atom: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    /// Lettres à la suite, ou chiffres à la suite.
    Word,
    /// Un signe imprimé : ponctuation, symbole.
    Mark,
    /// Espace, saut de ligne, « ~ », « \, ».
    Space,
    /// Morceau d'équation d'un seul tenant (indice, exposant, fraction…).
    Math,
    /// Une commande de citation entière.
    Cite,
    /// Un numéro que LaTeX calcule : \ref, ou une macro qui en contient un.
    Ref,
    /// Ouvre ou ferme un groupe, une mise en forme, une équation.
    Open,
    Close,
    /// Commande ou commentaire qui n'imprime rien.
    Silent,
}

#[derive(Debug, Clone)]
pub(super) struct Atom {
    pub kind: Kind,
    pub file: usize,
    pub start: usize,
    pub end: usize,
    /// Ce qui s'imprime ([`bare`] pour un morceau d'équation). Citation : ses
    /// clés. Renvoi : vide si LaTeX seul connaît le numéro.
    pub shown: String,
    /// L'équation qui le contient, d'un `$` à l'autre.
    pub math: Option<(usize, usize)>,
}

impl Atom {
    /// Se voit sur la page.
    pub fn printed(&self) -> bool {
        !matches!(self.kind, Kind::Open | Kind::Close | Kind::Silent)
    }
}

#[derive(Debug, Default)]
pub struct TexText {
    pub files: Vec<TexFile>,
    pub tokens: Vec<TexToken>,
    /// La bibliographie du projet, pour retrouver la clé d'un ouvrage cité en
    /// clair dans Word. Celui qui lit le projet la remplit ; vide, on s'en
    /// remet à la forme des clés.
    pub bib: Vec<Reference>,
    /// Les étiquettes de la dernière compilation ([`super::read_labels`]),
    /// remplies de même ; vide, on ne connaît que celles du texte.
    pub labels: Vec<Label>,
    /// Les fichiers que le .tex appelle et qui ne se lisent pas.
    pub lost: Vec<String>,
    pub(super) atoms: Vec<Atom>,
    macros: HashMap<String, Macro>,
    packages: Packages,
}

impl TexText {
    /// Les octets d'un signe.
    pub(super) fn source(&self, a: &Atom) -> &str {
        &self.files[a.file].text[a.start..a.end]
    }

    /// Ce qu'une macro du projet imprime autour du texte que ce groupe ouvre.
    pub(super) fn frame(&self, open: &Atom) -> Option<&(String, String)> {
        match self.macros.get(command_name(self.source(open)))? {
            Macro::Around(_, frame) if *frame != Default::default() => Some(frame),
            _ => None,
        }
    }

    /// Le texte d'une macro qui contient un renvoi ou une équation.
    pub(super) fn body(&self, a: &Atom) -> Option<&str> {
        match self.macros.get(command_name(self.source(a)))? {
            Macro::Ref(0, body) => Some(body),
            _ => None,
        }
    }

    /// Un passage de LaTeX lu avec les macros du projet.
    pub(super) fn reread(&self, latex: &str) -> Vec<Atom> {
        let mut reader = Reader { macros: self.macros.clone(), packages: self.packages.clone(), ..Reader::alone(&|_| None) };
        reader.text(0, latex, 0, latex.len(), Path::new(""));
        reader.atoms
    }
}

const MATH_ENVS: [&str; 12] = [
    "equation",
    "equation*",
    "align",
    "align*",
    "gather",
    "gather*",
    "multline",
    "multline*",
    "eqnarray",
    "eqnarray*",
    "displaymath",
    "math",
];
/// Environnements dont les arguments règlent la mise en page.
const LAYOUT_ENVS: [&str; 9] = [
    "tabular",
    "tabular*",
    "tabularx",
    "longtable",
    "array",
    "minipage",
    "wrapfigure",
    "adjustbox",
    "multicols",
];
/// Commandes dont les arguments ne sont pas du texte lu par le relecteur, et
/// combien elles en ont (les notes de bas de page se lisent ailleurs dans
/// Word).
const SKIP_ARGS: [(&str, usize); 48] = [
    ("label", 1),
    ("includegraphics", 1),
    ("usepackage", 1),
    ("documentclass", 1),
    ("bibliography", 1),
    ("bibliographystyle", 1),
    ("newcommand", 1),
    ("renewcommand", 1),
    ("providecommand", 1),
    ("def", 1),
    ("setlength", 2),
    ("addtolength", 2),
    ("setcounter", 2),
    ("addtocounter", 2),
    ("vspace", 1),
    ("hspace", 1),
    ("color", 1),
    ("pagestyle", 1),
    ("thispagestyle", 1),
    ("hypersetup", 1),
    ("graphicspath", 1),
    ("footnote", 1),
    ("footnotetext", 1),
    ("thanks", 1),
    ("marginpar", 1),
    ("index", 1),
    ("phantom", 1),
    ("hphantom", 1),
    ("vphantom", 1),
    ("cmidrule", 1),
    ("markright", 1),
    ("linespread", 1),
    ("captionsetup", 1),
    ("geometry", 1),
    ("sisetup", 1),
    ("setlist", 1),
    ("hyphenation", 1),
    ("addbibresource", 1),
    ("newcounter", 1),
    ("newlength", 1),
    ("numberwithin", 2),
    ("addtocontents", 2),
    ("markboth", 2),
    ("pdfbookmark", 2),
    ("addcontentsline", 3),
    ("definecolor", 3),
    ("crefname", 3),
    ("Crefname", 3),
];
const REFS: [&str; 13] = [
    "ref", "eqref", "autoref", "cref", "Cref", "pageref", "nameref", "vref", "Vref", "labelcref", "cpageref", "crefrange", "Crefrange",
];
/// Commandes dont les premiers arguments règlent la mise en forme du dernier.
const LEADING_ARGS: [(&str, usize); 14] = [
    ("captionof", 1),
    ("textcolor", 1),
    ("colorbox", 1),
    ("fcolorbox", 2),
    ("multicolumn", 2),
    ("multirow", 2),
    ("parbox", 1),
    ("resizebox", 2),
    ("scalebox", 1),
    ("raisebox", 1),
    ("fontsize", 2),
    ("href", 1),
    ("hyperlink", 1),
    ("hypertarget", 1),
];
const INPUTS: [&str; 3] = ["input", "include", "subfile"];
/// Commandes que suivent des noms de commandes, et combien : « \ifdefined\Seul ».
const NAMING: [(&str, usize); 3] = [("ifdefined", 1), ("ifx", 2), ("let", 2)];
/// Réglages de TeX que leur valeur suit : « \looseness=-1 », « \vskip 2pt ».
const REGISTERS: [&str; 24] = [
    "looseness",
    "tolerance",
    "pretolerance",
    "emergencystretch",
    "penalty",
    "hyphenpenalty",
    "exhyphenpenalty",
    "widowpenalty",
    "clubpenalty",
    "interlinepenalty",
    "hbadness",
    "vbadness",
    "hfuzz",
    "vfuzz",
    "parindent",
    "parskip",
    "baselineskip",
    "leftskip",
    "rightskip",
    "tabcolsep",
    "abovecaptionskip",
    "hskip",
    "vskip",
    "kern",
];
/// Commandes de texte qui impriment un signe.
const SIGNS: [(&str, &str); 53] = [
    ("textdegree", "°"),
    ("degree", "°"),
    ("textmu", "μ"),
    ("textpm", "±"),
    ("texttimes", "×"),
    ("textendash", "–"),
    ("textemdash", "—"),
    ("textminus", "−"),
    ("ldots", "…"),
    ("dots", "…"),
    ("textellipsis", "…"),
    ("textquoteright", "’"),
    ("textquoteleft", "‘"),
    ("textquotedblleft", "“"),
    ("textquotedblright", "”"),
    ("textasciitilde", "~"),
    ("textbar", "|"),
    ("textless", "<"),
    ("textgreater", ">"),
    ("S", "§"),
    ("copyright", "©"),
    ("textregistered", "®"),
    ("texttrademark", "™"),
    ("texteuro", "€"),
    ("euro", "€"),
    ("ss", "ß"),
    ("ae", "æ"),
    ("AE", "Æ"),
    ("oe", "œ"),
    ("OE", "Œ"),
    ("o", "ø"),
    ("O", "Ø"),
    ("aa", "å"),
    ("AA", "Å"),
    ("l", "ł"),
    ("L", "Ł"),
    ("LaTeX", "LaTeX"),
    ("TeX", "TeX"),
    ("og", "«\u{a0}"),
    ("fg", "\u{a0}»"),
    ("guillemotleft", "«"),
    ("guillemotright", "»"),
    ("textperthousand", "‰"),
    ("textcelsius", "°C"),
    ("degres", "°"),
    ("textohm", "Ω"),
    ("textperiodcentered", "·"),
    ("textbullet", "•"),
    ("textbackslash", "\\"),
    ("textunderscore", "_"),
    ("textasciicircum", "^"),
    ("dag", "†"),
    ("ddag", "‡"),
];
/// Mises en forme en mode mathématique : leur argument se lit tel quel.
const MATH_STYLES: [&str; 17] = [
    "mathrm",
    "mathit",
    "mathbf",
    "mathsf",
    "mathtt",
    "mathcal",
    "mathbb",
    "mathnormal",
    "boldsymbol",
    "bm",
    "text",
    "textrm",
    "textit",
    "textbf",
    "mbox",
    "operatorname",
    "ensuremath",
];
/// Mise en page d'une équation : rien ne s'imprime.
const MATH_LAYOUT: [&str; 20] = [
    "left",
    "right",
    "big",
    "Big",
    "bigg",
    "Bigg",
    "bigl",
    "bigr",
    "Bigl",
    "Bigr",
    "biggl",
    "biggr",
    "displaystyle",
    "textstyle",
    "scriptstyle",
    "limits",
    "nolimits",
    "nonumber",
    "notag",
    "mathstrut",
];
/// Constructions d'une équation, et leur nombre d'arguments.
const MATH_BUILDS: [(&str, usize); 29] = [
    ("frac", 2),
    ("dfrac", 2),
    ("tfrac", 2),
    ("binom", 2),
    ("underset", 2),
    ("overset", 2),
    ("stackrel", 2),
    ("sqrt", 1),
    ("hat", 1),
    ("widehat", 1),
    ("tilde", 1),
    ("widetilde", 1),
    ("bar", 1),
    ("overline", 1),
    ("underline", 1),
    ("vec", 1),
    ("dot", 1),
    ("ddot", 1),
    ("overbrace", 1),
    ("underbrace", 1),
    ("sum", 0),
    ("prod", 0),
    ("int", 0),
    ("iint", 0),
    ("iiint", 0),
    ("oint", 0),
    ("bigcup", 0),
    ("bigcap", 0),
    ("lim", 0),
];

pub(super) fn is_cite(name: &str) -> bool {
    name.starts_with("cite")
        || matches!(
            name,
            "parencite" | "textcite" | "autocite" | "footcite" | "nocite"
        )
}

/// « 0123456789-+ » en exposant, et en indice.
pub(super) const SUPERSCRIPTS: &str = "⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺";
pub(super) const SUBSCRIPTS: &str = "₀₁₂₃₄₅₆₇₈₉₋₊";

pub(super) fn is_superscript(c: char) -> bool {
    SUPERSCRIPTS.contains(c)
}

pub(super) fn is_subscript(c: char) -> bool {
    SUBSCRIPTS.contains(c)
}

/// Caractères sans largeur que Word glisse dans son texte et ses équations.
pub(super) fn is_invisible(c: char) -> bool {
    matches!(c, '\u{ad}' | '\u{200b}' | '\u{feff}' | '\u{2060}'..='\u{2064}')
}

/// Une forme par lettre : Word et LaTeX n'écrivent pas toujours le même µ.
pub(super) fn plain_letter(c: char) -> char {
    match c {
        '\u{b5}' => 'μ',
        '\u{2206}' => 'Δ',
        '\u{2126}' => 'Ω',
        'ϵ' => 'ε',
        'ϕ' => 'φ',
        _ => c,
    }
}

/// Ce que montre une équation d'un seul tenant, sans ses accolades ni ses
/// styles : « T_{s} » et « T_\mathrm{s} » se lisent toutes deux « T_s ».
pub(super) fn bare(latex: &str) -> String {
    let mut out = String::new();
    let mut rest = latex;
    while let Some(c) = rest.chars().next() {
        rest = &rest[c.len_utf8()..];
        match c {
            '\\' => {
                let n = rest.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(rest.len());
                let name = &rest[..n];
                rest = &rest[n..];
                if n == 0 {
                    let Some(sign) = rest.chars().next() else { break };
                    rest = &rest[sign.len_utf8()..];
                    if !matches!(sign, ',' | ';' | ':' | '!' | ' ' | '\\' | '[' | ']' | '(' | ')') {
                        out.push(sign);
                    }
                } else if matches!(name, "begin" | "end" | "label" | "tag") {
                    let end = group_end(rest.as_bytes(), 0, b'{', b'}');
                    rest = if rest.starts_with('{') { &rest[end..] } else { rest };
                } else if let Some(sign) = math::symbol(name) {
                    out.extend(sign.chars().map(plain_letter));
                } else if !MATH_STYLES.contains(&name) && !MATH_LAYOUT.contains(&name) {
                    out.push('\\');
                    out.push_str(name);
                }
            }
            '{' | '}' | '$' | '&' | '~' => {}
            '-' => out.push('−'),
            c if c.is_whitespace() => {}
            c => out.push(plain_letter(c)),
        }
    }
    // « 10^{∘} » est un degré, écrit de deux façons.
    out.replace('∘', "°")
}

/// Exposants et indices Unicode (« ⁻² ») comme LaTeX les écrit : (« ^ », « -2 »).
pub(super) fn script_run(run: &str) -> (char, String) {
    let plain = |set: &str| -> String { run.chars().filter_map(|c| set.chars().position(|s| s == c)).filter_map(|k| "0123456789-+".chars().nth(k)).collect() };
    if run.starts_with(is_subscript) { ('_', plain(SUBSCRIPTS)) } else { ('^', plain(SUPERSCRIPTS)) }
}

fn skip_spaces(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && (b[i] == b' ' || b[i] == b'\t') {
        i += 1;
    }
    i
}

/// Fin (exclusive) du groupe ouvert en `i` par `open`, en tenant compte des
/// groupes imbriqués, des caractères échappés et des commentaires.
pub(super) fn group_end(b: &[u8], i: usize, open: u8, close: u8) -> usize {
    closing(b, i, open, close, true)
}

/// La même ; dans une adresse, « % » n'ouvre pas de commentaire.
fn closing(b: &[u8], i: usize, open: u8, close: u8, comments: bool) -> usize {
    let mut depth = 0usize;
    let mut k = i;
    while k < b.len() {
        match b[k] {
            b'\\' => k += 1,
            c if c == open => depth += 1,
            c if c == close => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return k + 1;
                }
            }
            b'%' if comments => {
                while k < b.len() && b[k] != b'\n' {
                    k += 1;
                }
            }
            _ => {}
        }
        k += 1;
    }
    b.len()
}

/// Ce que tient le groupe `from..to`, même resté ouvert.
pub(super) fn inside(text: &str, from: usize, to: usize) -> &str {
    let inner = &text[(from + 1).min(to)..to];
    inner.strip_suffix(['}', ']']).unwrap_or(inner)
}

/// Où mène ce lien : « \url{…} », « \href{…}{ ».
pub(super) fn target(source: &str) -> Option<String> {
    let at = source.find('{').filter(|_| matches!(command_name(source), "url" | "href"))?;
    Some(address(inside(source, at, closing(source.as_bytes(), at, b'{', b'}', false))))
}

/// Une adresse telle qu'elle s'imprime : « a\_b » dit « a_b ».
fn address(latex: &str) -> String {
    let mut chars = latex.chars().filter(|c| !c.is_whitespace()).peekable();
    std::iter::from_fn(|| {
        let c = chars.next()?;
        if c == '\\' { chars.next_if(char::is_ascii_punctuation).or(Some(c)) } else { Some(c) }
    })
    .collect()
}

/// Fin de la valeur donnée à un réglage de TeX : « =-1 », « 2pt ».
fn value_end(text: &str, i: usize, to: usize) -> usize {
    let b = text.as_bytes();
    let mut k = skip_spaces(b, i);
    if b.get(k) == Some(&b'=') {
        k = skip_spaces(b, k + 1);
    }
    if matches!(b.get(k), Some(b'-' | b'+')) {
        k += 1;
    }
    let number = k;
    while k < b.len() && (b[k].is_ascii_digit() || b[k] == b'.') {
        k += 1;
    }
    if k == number {
        return i;
    }
    let units = ["pt", "em", "ex", "cm", "mm", "in", "bp", "pc", "sp", "mu"];
    let unit = units.iter().find(|u| text[k..].starts_with(**u)).map_or(0, |u| u.len());
    (k + unit).min(to)
}

/// « ^{\prime} » : une apostrophe derrière sa lettre.
fn is_prime(script: &str) -> bool {
    let inner = script.trim().trim_start_matches('^').trim().trim_start_matches('{').trim_end_matches('}').trim();
    matches!(inner, "'" | "′" | "\\prime")
}

fn find_from(text: &str, from: usize, needle: &str) -> Option<usize> {
    text.get(from..)?.find(needle).map(|i| from + i)
}

/// Fin du commentaire ouvert en `i`, son saut de ligne compris.
fn comment_end(b: &[u8], i: usize, to: usize) -> usize {
    let mut k = i;
    while k < to && b[k] != b'\n' {
        k += 1;
    }
    (k + 1).min(to)
}

/// Accents écrits en commande, et le signe qu'ils ajoutent à leur lettre.
const ACCENTS: [(char, char); 13] = [
    ('\'', '\u{301}'),
    ('`', '\u{300}'),
    ('^', '\u{302}'),
    ('"', '\u{308}'),
    ('~', '\u{303}'),
    ('=', '\u{304}'),
    ('.', '\u{307}'),
    ('c', '\u{327}'),
    ('v', '\u{30c}'),
    ('H', '\u{30b}'),
    ('k', '\u{328}'),
    ('u', '\u{306}'),
    ('r', '\u{30a}'),
];

/// Lettre accentuée écrite en commande (`\'e`, `\"{o}`, `\c{c}`, `\'{\i}`) : la
/// lettre et la fin de la commande.
fn accent(text: &str, i: usize) -> Option<(char, usize)> {
    let mark = text.get(i + 1..)?.chars().next()?;
    let combining = ACCENTS.iter().find(|a| a.0 == mark)?.1;
    let mut rest = &text[i + 1 + mark.len_utf8()..];
    if mark.is_ascii_alphabetic() && !rest.starts_with(['{', ' ']) {
        return None;
    }
    let braced = rest.starts_with('{');
    rest = rest.strip_prefix(['{', ' ']).unwrap_or(rest);
    let base = match rest.strip_prefix("\\i").or(rest.strip_prefix("\\j")).filter(|r| !r.starts_with(|c: char| c.is_ascii_alphabetic())) {
        Some(after) => {
            let dotless = if rest.starts_with("\\i") { 'i' } else { 'j' };
            rest = after;
            dotless
        }
        None => {
            let base = rest.chars().next()?;
            rest = &rest[base.len_utf8()..];
            base
        }
    };
    let mut both = [base, combining].into_iter().nfc();
    let letter = both.next().filter(|_| base.is_alphabetic() && both.next().is_none())?;
    if braced {
        rest = rest.strip_prefix('}')?;
    }
    Some((letter, text.len() - rest.len()))
}

/// Tient la place d'un argument dans le texte d'une macro.
pub(super) const ARGUMENT: &str = "\u{e000}";

/// Ce que lit le relecteur d'une macro du projet.
#[derive(Debug, Clone)]
enum Macro {
    /// Rien, arguments compris (note à soi, mise en page).
    Silent(usize),
    /// Un texte fixe.
    Text(String),
    /// Un numéro calculé par LaTeX (elle contient un \ref), et son texte.
    Ref(usize, String),
    /// Une mise en forme : ces arguments-là se lisent, entre ces deux textes.
    Around(Vec<bool>, (String, String)),
}

fn shown(atoms: &[Atom]) -> String {
    atoms.iter().map(|a| a.shown.as_str()).collect()
}

struct Reader<'a> {
    files: Vec<TexFile>,
    atoms: Vec<Atom>,
    /// Clés de chaque citation : (atome, début, fin).
    keys: Vec<(usize, usize, usize)>,
    lost: Vec<String>,
    read: &'a dyn Fn(&Path) -> Option<String>,
    root: PathBuf,
    seen: HashSet<PathBuf>,
    macros: HashMap<String, Macro>,
    packages: Packages,
}

impl<'a> Reader<'a> {
    /// Sans racine ni macro connue.
    fn alone(read: &'a dyn Fn(&Path) -> Option<String>) -> Reader<'a> {
        Reader {
            files: Vec::new(),
            atoms: Vec::new(),
            keys: Vec::new(),
            lost: Vec::new(),
            read,
            root: PathBuf::new(),
            seen: HashSet::new(),
            // csquotes
            macros: HashMap::from([("enquote".into(), Macro::Around(vec![true], ("“".into(), "”".into())))]),
            packages: Packages::default(),
        }
    }

    fn resolve(&self, base: &Path, name: &str) -> Option<PathBuf> {
        let name = name.trim();
        if name.is_empty() {
            return None;
        }
        let with_ext = if Path::new(name).extension().is_some() {
            name.to_string()
        } else {
            format!("{name}.tex")
        };
        [base.join(&with_ext), self.root.join(&with_ext)]
            .into_iter()
            .find(|p| (self.read)(p).is_some())
    }

    fn file(&mut self, path: &Path, body_only: bool) {
        let key = path.to_path_buf();
        if !self.seen.insert(key.clone()) {
            return;
        }
        let Some(text) = (self.read)(path) else {
            return;
        };
        let index = self.files.len();
        self.files.push(TexFile {
            path: key,
            text: text.clone(),
        });
        let base = path.parent().map(Path::to_path_buf).unwrap_or_default();
        let (from, to) = if body_only && let Some(open) = text.find("\\begin{document}") {
            self.define(&text[..open], &base, 0);
            // Le titre se lit en tête de page, où qu'il soit posé.
            if let Some((s, e)) = title(&text[..open]) {
                self.text(index, &text, s, e, &base);
            }
            let from = open + "\\begin{document}".len();
            let to = find_from(&text, from, "\\end{document}").unwrap_or(text.len());
            (from, to)
        } else {
            (0, text.len())
        };
        self.text(index, &text, from, to, &base);
    }

    /// Les macros définies dans `text`, et dans les fichiers qu'il charge.
    fn define(&mut self, text: &str, base: &Path, depth: usize) {
        let b = text.as_bytes();
        let mut i = 0;
        while i < b.len() {
            if b[i] == b'%' {
                i = comment_end(b, i, b.len());
                continue;
            }
            if b[i] != b'\\' {
                i += 1;
                continue;
            }
            let mut k = i + 1;
            while k < b.len() && b[k].is_ascii_alphabetic() {
                k += 1;
            }
            let name = &text[i + 1..k];
            if INPUTS.contains(&name) && depth < 4 {
                let s = skip_spaces(b, k);
                if b.get(s) == Some(&b'{') {
                    let e = group_end(b, s, b'{', b'}');
                    let inner = inside(text, s, e);
                    if let Some(path) = self.resolve(base, inner)
                        && let Some(more) = (self.read)(&path)
                    {
                        self.define(&more, base, depth + 1);
                    }
                    i = e;
                    continue;
                }
            }
            if matches!(name, "newcommand" | "renewcommand" | "providecommand" | "def" | "DeclareMathOperator") {
                i = self.definition(text, name, k);
                continue;
            }
            if let Some(n) = declares(name) {
                i = self.declaration(text, name, n, k);
                continue;
            }
            i = k.max(i + 2);
        }
    }

    /// Une définition dont le nom commence après `k` ; renvoie où reprendre.
    fn definition(&mut self, text: &str, command: &str, k: usize) -> usize {
        let b = text.as_bytes();
        let mut j = k;
        if b.get(j) == Some(&b'*') {
            j += 1;
        }
        j = skip_spaces(b, j);
        let braced = b.get(j) == Some(&b'{');
        if braced {
            j = skip_spaces(b, j + 1);
        }
        if b.get(j) != Some(&b'\\') {
            return j.max(k);
        }
        let start = j + 1;
        j = start;
        while j < b.len() && (b[j].is_ascii_alphabetic() || b[j] == b'@') {
            j += 1;
        }
        let name = text[start..j].to_string();
        if braced {
            j = skip_spaces(b, j);
            if b.get(j) != Some(&b'}') {
                return j;
            }
            j += 1;
        }
        let mut args = 0;
        if command == "def" {
            while b.get(j) == Some(&b'#') {
                args += 1;
                j += 2;
            }
        }
        j = skip_spaces(b, j);
        if b.get(j) == Some(&b'[') {
            let e = group_end(b, j, b'[', b']');
            args = inside(text, j, e).trim().parse().unwrap_or(0);
            j = skip_spaces(b, e);
            if b.get(j) == Some(&b'[') {
                j = skip_spaces(b, group_end(b, j, b'[', b']'));
            }
        }
        if b.get(j) != Some(&b'{') {
            return j;
        }
        let e = group_end(b, j, b'{', b'}');
        let body = inside(text, j, e).to_string();
        let meaning = self.meaning(&body, args);
        self.macros.insert(name, meaning);
        e
    }

    /// Une déclaration à `n` arguments, qui commencent après `k` ; renvoie où
    /// reprendre.
    fn declaration(&mut self, text: &str, name: &str, n: usize, k: usize) -> usize {
        let b = text.as_bytes();
        let (mut args, mut option, mut j) = (Vec::new(), None, k);
        while args.len() < n {
            let s = skip_spaces(b, j);
            match b.get(s) {
                Some(b'[') => {
                    j = group_end(b, s, b'[', b']');
                    option = Some(inside(text, s, j));
                }
                Some(b'{') => {
                    j = group_end(b, s, b'{', b'}');
                    args.push(inside(text, s, j));
                }
                // « \DeclareSIUnit\year{yr} »
                Some(b'\\') if args.is_empty() => {
                    j = text[s + 1..].find(|c: char| !c.is_ascii_alphabetic()).map_or(text.len(), |x| s + 1 + x);
                    args.push(&text[s..j]);
                }
                _ => break,
            }
        }
        let mut packages = std::mem::take(&mut self.packages);
        packages.declare(name, &args, option, |latex| {
            let atoms = self.said(latex);
            let plain = atoms.iter().all(|a| !matches!(a.kind, Kind::Cite | Kind::Math) && !(a.kind == Kind::Ref && a.shown.is_empty()));
            plain.then(|| shown(&atoms))
        });
        self.packages = packages;
        j.max(k)
    }

    /// Ce que lit le relecteur d'un bout de LaTeX.
    fn said(&self, latex: &str) -> Vec<Atom> {
        let mut inner = Reader { macros: self.macros.clone(), packages: self.packages.clone(), ..Reader::alone(&|_| None) };
        inner.text(0, latex, 0, latex.len(), Path::new(""));
        inner.atoms.into_iter().filter(Atom::printed).collect()
    }

    fn meaning(&self, body: &str, args: usize) -> Macro {
        // Ce qui compose un nom de commande ne s'imprime pas.
        let mut plain = body.to_string();
        while let Some(s) = plain.find("\\csname") {
            let e = find_from(&plain, s, "\\endcsname").map_or(plain.len(), |e| e + "\\endcsname".len());
            plain.replace_range(s..e, "");
        }
        if ["\\def", "\\gdef", "\\edef", "\\let", "\\newcommand"].iter().any(|d| plain.contains(d)) {
            return Macro::Silent(args);
        }
        if REFS.iter().any(|r| plain.contains(&format!("\\{r}{{"))) {
            return Macro::Ref(args, plain);
        }
        if args > 0 {
            let read: Vec<bool> = (1..=args).map(|k| plain.contains(&format!("#{k}"))).collect();
            if !read.contains(&true) {
                return Macro::Silent(args);
            }
            // « [[#1]] » : ce qu'elle imprime autour de son argument.
            let body = (1..=args).fold(plain, |text, k| text.replace(&format!("#{k}"), ARGUMENT));
            let text = shown(&self.said(&body));
            let frame = text.split_once(ARGUMENT).filter(|(_, after)| !after.contains(ARGUMENT));
            return Macro::Around(read, frame.map(|(before, after)| (before.into(), after.into())).unwrap_or_default());
        }
        let atoms = self.said(&plain);
        if atoms.iter().any(|a| matches!(a.kind, Kind::Cite | Kind::Math)) {
            return Macro::Ref(0, plain);
        }
        let text = shown(&atoms);
        if text.trim().is_empty() { Macro::Silent(0) } else { Macro::Text(text) }
    }

    /// Un morceau d'équation d'un seul tenant.
    fn whole(&mut self, file: usize, text: &str, start: usize, end: usize, math: Option<(usize, usize)>) {
        match bare(&text[start.min(end)..end]).as_str() {
            // « 5$^\circ$C » : « ° » se lit, comme dans le texte.
            "^°" => self.push_in(Kind::Mark, file, start, end, "°", math),
            shown => self.push_in(Kind::Math, file, start, end, shown, math),
        }
    }

    fn push(&mut self, kind: Kind, file: usize, start: usize, end: usize, shown: &str) {
        self.push_in(kind, file, start, end, shown, None);
    }

    fn push_in(&mut self, kind: Kind, file: usize, start: usize, end: usize, shown: &str, math: Option<(usize, usize)>) {
        if start >= end {
            return;
        }
        if let Some(last) = self.atoms.last_mut()
            && last.kind == kind
            && last.file == file
            && last.end == start
            && last.math == math
        {
            let made = |t: &str| (t.chars().all(char::is_numeric), t.starts_with(is_greek));
            match kind {
                // « cl\'e », « \Delta\alpha » : un seul mot.
                Kind::Word if made(&last.shown) == made(shown) => {
                    last.shown.push_str(shown);
                    last.end = end;
                    return;
                }
                Kind::Space | Kind::Silent => {
                    last.end = end;
                    return;
                }
                _ => {}
            }
        }
        self.atoms.push(Atom {
            kind,
            file,
            start,
            end,
            shown: shown.to_string(),
            math,
        });
    }

    /// Un texte fixe imprimé par une commande.
    fn print(&mut self, file: usize, start: usize, end: usize, shown: &str, math: Option<(usize, usize)>) {
        let mut chars = shown.chars();
        let one = |c: char| c.is_alphabetic() && is_greek(c) == shown.starts_with(is_greek);
        let kind = match (chars.next(), chars.next()) {
            _ if shown.trim().is_empty() => Kind::Space,
            _ if shown.chars().all(one) || shown.chars().all(|c| c.is_ascii_digit()) => Kind::Word,
            (Some(_), None) => Kind::Mark,
            _ => Kind::Ref,
        };
        self.push_in(kind, file, start, end, shown, math);
    }

    fn text(&mut self, file: usize, text: &str, from: usize, to: usize, base: &Path) {
        let b = text.as_bytes();
        let mut i = from;
        while i < to {
            let Some(c) = text[i..].chars().next() else { return };
            let len = c.len_utf8();
            let run = |same: &dyn Fn(char) -> bool| -> usize { text[i..to].find(|c| !same(c)).map_or(to, |n| i + n) };
            match c {
                '%' => {
                    let end = comment_end(b, i, to);
                    self.push(Kind::Silent, file, i, end, "");
                    i = end;
                }
                '$' => i = self.dollars(file, text, i, to),
                '\\' => i = self.command(file, text, i, to, base),
                '{' => {
                    self.push(Kind::Open, file, i, i + 1, "");
                    i += 1;
                }
                '}' => {
                    self.push(Kind::Close, file, i, i + 1, "");
                    i += 1;
                }
                '&' | '#' => {
                    self.push(Kind::Silent, file, i, i + 1, "");
                    i += 1;
                }
                '~' => {
                    self.push(Kind::Space, file, i, i + 1, "\u{a0}");
                    i += 1;
                }
                '-' => {
                    let end = run(&|c| c == '-').min(i + 3);
                    let shown = ["-", "–", "—"][end - i - 1];
                    self.push(Kind::Mark, file, i, end, shown);
                    i = end;
                }
                '`' | '\'' => {
                    let twice = b.get(i + 1) == Some(&b[i]) && i + 1 < to;
                    let shown = match (c, twice) {
                        ('`', false) => "‘",
                        ('`', true) => "“",
                        (_, false) => "’",
                        (_, true) => "”",
                    };
                    let end = i + 1 + usize::from(twice);
                    self.push(Kind::Mark, file, i, end, shown);
                    i = end;
                }
                c if is_superscript(c) || is_subscript(c) => {
                    let end = run(&|n| is_superscript(n) == is_superscript(c) && is_subscript(n) == is_subscript(c));
                    let (mark, digits) = script_run(&text[i..end]);
                    self.push(Kind::Math, file, i, end, &bare(&format!("{mark}{digits}")));
                    i = end;
                }
                c if c.is_whitespace() => {
                    let end = run(&char::is_whitespace);
                    self.push(Kind::Space, file, i, end, " ");
                    i = end;
                }
                c if c.is_numeric() => {
                    let end = run(&char::is_numeric);
                    self.push(Kind::Word, file, i, end, &text[i..end]);
                    i = end;
                }
                c if c.is_alphabetic() => {
                    let end = run(&|n| n.is_alphabetic() && is_greek(n) == is_greek(c));
                    self.push(Kind::Word, file, i, end, &text[i..end]);
                    i = end;
                }
                _ => {
                    self.push(Kind::Mark, file, i, i + len, &text[i..i + len]);
                    i += len;
                }
            }
        }
    }

    /// `$…$` se lit signe par signe ; `$$…$$` est une équation seule.
    fn dollars(&mut self, file: usize, text: &str, i: usize, to: usize) -> usize {
        let b = text.as_bytes();
        let display = b.get(i + 1) == Some(&b'$');
        let open = if display { 2 } else { 1 };
        let mut k = i + open;
        let close = loop {
            if k >= to {
                break to;
            }
            match b[k] {
                b'\\' => k += 2,
                b'$' => break if display { (k + 2).min(to) } else { k + 1 },
                _ => k += 1,
            }
        };
        if display || close - i < 3 || b[close - 1] != b'$' {
            self.whole(file, text, i, close, Some((i, close)));
        } else {
            self.inline(file, text, (i, i + 1), (close - 1, close));
        }
        close
    }

    /// Une équation dans le texte, entre ses deux marques.
    fn inline(&mut self, file: usize, text: &str, open: (usize, usize), close: (usize, usize)) {
        let whole = Some((open.0, close.1));
        self.push_in(Kind::Open, file, open.0, open.1, "", whole);
        self.math(file, text, open.1, close.0, whole);
        self.push_in(Kind::Close, file, close.0, close.1, "", whole);
    }

    /// Une commande à l'octet `i` (`\`) : renvoie où reprendre la lecture.
    fn command(&mut self, file: usize, text: &str, i: usize, to: usize, base: &Path) -> usize {
        let b = text.as_bytes();
        if let Some((letter, end)) = accent(text, i)
            && end <= to
        {
            self.push(Kind::Word, file, i, end, &letter.to_string());
            return end;
        }
        let mut k = i + 1;
        while k < to && b[k].is_ascii_alphabetic() {
            k += 1;
        }
        if k == i + 1 {
            let Some(c) = text[k..to].chars().next() else {
                self.push(Kind::Silent, file, i, to, "");
                return to;
            };
            let end = (k + c.len_utf8()).min(to);
            match c {
                '[' => {
                    let close = find_from(text, end, "\\]").map_or(to, |x| x + 2).min(to);
                    self.whole(file, text, i, close, Some((i, close)));
                    return close;
                }
                '(' => {
                    let Some(close) = find_from(text, end, "\\)").filter(|x| *x < to) else {
                        self.whole(file, text, i, to, Some((i, to)));
                        return to;
                    };
                    self.inline(file, text, (i, end), (close, close + 2));
                    return close + 2;
                }
                ',' | ';' | ':' => self.push(Kind::Space, file, i, end, "\u{2009}"),
                ' ' | '\n' | '\t' => self.push(Kind::Space, file, i, end, " "),
                '\\' => {
                    let mut e = end + usize::from(b.get(end) == Some(&b'*'));
                    if b.get(e) == Some(&b'[') {
                        e = group_end(b, e, b'[', b']').min(to);
                    }
                    self.push(Kind::Space, file, i, e, " ");
                    return e;
                }
                '%' | '&' | '#' | '_' | '$' | '{' | '}' => {
                    self.push(Kind::Mark, file, i, end, &c.to_string());
                }
                _ => self.push(Kind::Silent, file, i, end, ""),
            }
            return end;
        }
        let name = &text[i + 1..k];
        if name == "iffalse" {
            let end = find_from(text, k, "\\fi").map_or(to, |j| j + 3).min(to);
            self.push(Kind::Silent, file, i, end, "");
            return end;
        }
        if let Some((_, names)) = NAMING.iter().find(|(n, _)| *n == name) {
            // Les commandes qu'elle nomme ne s'impriment pas.
            let mut end = k;
            for _ in 0..*names {
                let mut s = skip_spaces(b, end);
                s += usize::from(name == "let" && b.get(s) == Some(&b'='));
                if s >= to || b[s] != b'\\' {
                    break;
                }
                end = s + 1;
                while end < to && (b[end].is_ascii_alphabetic() || b[end] == b'@') {
                    end += 1;
                }
            }
            self.push(Kind::Silent, file, i, end, "");
            return end;
        }
        if name == "csname" {
            let end = find_from(text, k, "\\endcsname").map_or(k, |e| e + "\\endcsname".len()).min(to);
            self.push(Kind::Silent, file, i, end, "");
            return end;
        }
        let j = k + usize::from(b.get(k) == Some(&b'*') && k < to);
        let link = matches!(name, "url" | "nolinkurl" | "path" | "href");
        let arg = |j: usize| -> Option<(usize, usize)> {
            let s = skip_spaces(b, j);
            (s < to && b[s] == b'{').then(|| (s, closing(b, s, b'{', b'}', !link).min(to)))
        };
        let skip_options = |mut j: usize| -> usize {
            loop {
                let s = skip_spaces(b, j);
                if s < to && b[s] == b'[' {
                    j = group_end(b, s, b'[', b']').min(to);
                } else {
                    return j;
                }
            }
        };
        let skip_args = |mut j: usize, n: usize| -> usize {
            for _ in 0..n {
                match arg(j) {
                    Some((_, e)) => j = e,
                    None => break,
                }
            }
            j
        };
        // Une commande sans argument avale les blancs qui la suivent, et une
        // paire d'accolades vide (« \textdegree{}C »).
        let alone = |j: usize| -> usize {
            if j + 1 < to && &b[j..j + 2] == b"{}" { j + 2 } else { skip_spaces(b, j).min(to) }
        };
        if name == "begin" {
            let Some((s, e)) = arg(j) else {
                self.push(Kind::Silent, file, i, j, "");
                return j;
            };
            let env = inside(text, s, e).trim();
            if MATH_ENVS.contains(&env) {
                let close = format!("\\end{{{env}}}");
                let end = find_from(text, e, &close).map_or(to, |x| x + close.len()).min(to);
                self.whole(file, text, i, end, Some((i, end)));
                return end;
            }
            let mut end = skip_options(e);
            if LAYOUT_ENVS.contains(&env) {
                end = skip_options(skip_args(end, 2));
            }
            self.push(Kind::Silent, file, i, end, "");
            return end;
        }
        if name == "end" {
            let end = arg(j).map_or(j, |(_, e)| e);
            self.push(Kind::Silent, file, i, end, "");
            return end;
        }
        if is_cite(name) {
            let Some((s, e)) = arg(skip_options(j)) else {
                self.push(Kind::Silent, file, i, j, "");
                return j;
            };
            let mut keys = Vec::new();
            let mut offset = s + 1;
            for key in inside(text, s, e).split(',') {
                if key.chars().any(char::is_alphanumeric) {
                    let start = offset + key.len() - key.trim_start().len();
                    keys.push((start, start + key.trim().len()));
                }
                offset += key.len() + 1;
            }
            if name == "nocite" || keys.is_empty() {
                self.push(Kind::Silent, file, i, e, "");
                return e;
            }
            let shown: Vec<&str> = keys.iter().map(|&(s, e)| &text[s..e]).collect();
            self.push(Kind::Cite, file, i, e, &shown.join(","));
            let atom = self.atoms.len() - 1;
            self.keys.extend(keys.iter().map(|&(s, e)| (atom, s, e)));
            return e;
        }
        if INPUTS.contains(&name) {
            let Some((s, e)) = arg(j) else {
                self.push(Kind::Silent, file, i, j, "");
                return j;
            };
            self.push(Kind::Silent, file, i, e, "");
            let called = inside(text, s, e);
            match self.resolve(base, called) {
                Some(path) => self.file(&path, false),
                None => self.lost.push(called.trim().to_string()),
            }
            return e;
        }
        if REFS.contains(&name) {
            let end = arg(skip_options(j)).map_or(j, |(_, e)| e);
            let end = if name.ends_with("range") { skip_args(end, 1) } else { end };
            self.push(Kind::Ref, file, i, end, "");
            return end;
        }
        if matches!(name, "newcommand" | "renewcommand" | "providecommand" | "def") {
            let end = self.definition(text, name, k).clamp(j, to);
            self.push(Kind::Silent, file, i, end, "");
            return end;
        }
        if let Some(n) = declares(name) {
            let end = self.declaration(text, name, n, j).clamp(j, to);
            self.push(Kind::Silent, file, i, end, "");
            return end;
        }
        if let Some(what) = self.macros.get(name).cloned() {
            match what {
                Macro::Silent(n) => {
                    let end = if n == 0 { alone(j) } else { skip_args(skip_options(j), n) };
                    self.push(Kind::Silent, file, i, end, "");
                    return end;
                }
                Macro::Text(shown) => {
                    let end = alone(j);
                    self.print(file, i, end, &shown, None);
                    return end;
                }
                Macro::Ref(n, _) => {
                    let end = if n == 0 { alone(j) } else { skip_args(skip_options(j), n) };
                    self.push(Kind::Ref, file, i, end, "");
                    return end;
                }
                Macro::Around(read, _) => {
                    // Jusqu'à l'argument qui se lit, puis lui ; un autre
                    // argument lu ensuite s'ouvre comme un groupe ordinaire.
                    let lead = read.iter().take_while(|r| !**r).count();
                    return self.open(file, i, skip_args(skip_options(j), lead), to, b);
                }
            }
        }
        if let Some(n) = arity(name) {
            let (mut args, mut end) = (Vec::new(), j);
            while args.len() < n && let Some((s, e)) = arg(skip_options(end)) {
                args.push(inside(text, s, e));
                end = e;
            }
            if let Some(shown) = self.packages.print(name, &args) {
                self.print(file, i, end, &shown, None);
                return end;
            }
        }
        if matches!(name, "glsresetall" | "acresetall") {
            self.packages.forget();
        }
        // « \verb|a_b| »
        if matches!(name, "verb" | "lstinline")
            && let s = if name == "verb" { j } else { skip_options(j) }
            && let Some(mark) = text[s..to].chars().next()
            && let Some(end) = find_from(text, s + mark.len_utf8(), if mark == '{' { "}" } else { &text[s..s + mark.len_utf8()] }).filter(|e| *e < to)
        {
            self.print(file, i, end + mark.len_utf8(), &text[s + mark.len_utf8()..end], None);
            return end + mark.len_utf8();
        }
        // Une adresse se lit d'un seul tenant.
        if link && name != "href" && let Some((s, e)) = arg(j) {
            self.print(file, i, e, &address(inside(text, s, e)), None);
            return e;
        }
        if matches!(name, "textsuperscript" | "textsubscript") {
            let (s, end) = arg(j).unwrap_or((j, j));
            let mark = if name == "textsubscript" { '_' } else { '^' };
            self.push(Kind::Math, file, i, end, &bare(&format!("{mark}{}", &text[s..end])));
            return end;
        }
        if let Some((_, shown)) = SIGNS.iter().find(|(n, _)| *n == name) {
            let end = alone(j);
            self.print(file, i, end, shown, None);
            return end;
        }
        if matches!(name, "quad" | "qquad" | "enspace" | "thinspace" | "space" | "nobreakspace") {
            let end = alone(j);
            self.push(Kind::Space, file, i, end, " ");
            return end;
        }
        if REGISTERS.contains(&name) {
            let end = value_end(text, j, to);
            self.push(Kind::Silent, file, i, end, "");
            return end;
        }
        if let Some((_, n)) = SKIP_ARGS.iter().find(|(skipped, _)| *skipped == name) {
            let j = if name == "cmidrule" && b.get(j) == Some(&b'(') { group_end(b, j, b'(', b')').min(to) } else { j };
            let end = skip_args(skip_options(j), *n);
            self.push(Kind::Silent, file, i, end, "");
            return end;
        }
        // Le nom d'un élément de liste s'imprime.
        if name == "item"
            && let s = skip_spaces(b, j)
            && s < to
            && b[s] == b'['
            && let end = group_end(b, s, b'[', b']').min(to)
            && end > s + 2
        {
            let last = s + 1 + inside(text, s, end).len();
            self.push(Kind::Silent, file, i, s + 1, "");
            self.text(file, text, s + 1, last, base);
            if last < end {
                self.push(Kind::Silent, file, last, end, "");
            }
            return end;
        }
        // Ce qui s'imprime, puis le même texte pour le signet du PDF.
        if name == "texorpdfstring"
            && let Some((s, e)) = arg(j).filter(|&(s, e)| e > s + 1 && b[e - 1] == b'}')
        {
            self.push(Kind::Open, file, i, s + 1, "");
            self.text(file, text, s + 1, e - 1, base);
            self.push(Kind::Close, file, e - 1, e, "");
            let end = skip_args(e, 1);
            if end > e {
                self.push(Kind::Silent, file, e, end, "");
            }
            return end;
        }
        let lead = LEADING_ARGS.iter().find(|(n, _)| *n == name).map_or(0, |(_, k)| *k);
        self.open(file, i, skip_args(skip_options(j), lead), to, b)
    }

    /// Une commande de mise en forme, de `i` à l'accolade du texte qu'elle
    /// met en forme ; sans accolade, elle n'imprime rien.
    fn open(&mut self, file: usize, i: usize, j: usize, to: usize, b: &[u8]) -> usize {
        let s = skip_spaces(b, j);
        if s < to && b[s] == b'{' {
            self.push(Kind::Open, file, i, s + 1, "");
            return s + 1;
        }
        let end = s.min(to).max(i + 1);
        self.push(Kind::Silent, file, i, end, "");
        end
    }

    // ----------------------------------------------------------- équations

    fn math(&mut self, file: usize, text: &str, from: usize, to: usize, whole: Option<(usize, usize)>) {
        let b = text.as_bytes();
        let mut i = from;
        while i < to {
            let Some(c) = text[i..].chars().next() else { return };
            let len = c.len_utf8();
            match c {
                '%' => {
                    let end = comment_end(b, i, to);
                    self.push_in(Kind::Silent, file, i, end, "", whole);
                    i = end;
                }
                '&' => {
                    self.push_in(Kind::Silent, file, i, i + 1, "", whole);
                    i += 1;
                }
                '~' => {
                    self.push_in(Kind::Space, file, i, i + 1, " ", whole);
                    i += 1;
                }
                '{' => {
                    let end = group_end(b, i, b'{', b'}').min(to);
                    let after = scripts_end(text, end, to);
                    let inner = (i + 1, i + 1 + inside(text, i, end).len());
                    let number = !text[inner.0..inner.1].is_empty() && text[inner.0..inner.1].chars().all(|c| c.is_ascii_digit());
                    if after > end && !number {
                        self.whole(file, text, i, after, whole);
                        i = after;
                        continue;
                    }
                    self.push_in(Kind::Open, file, i, i + 1, "", whole);
                    self.math(file, text, inner.0, inner.1, whole);
                    if inner.1 < end {
                        self.push_in(Kind::Close, file, inner.1, end, "", whole);
                    }
                    self.whole(file, text, end, after, whole);
                    i = after;
                }
                '}' => {
                    self.push_in(Kind::Close, file, i, i + 1, "", whole);
                    i += 1;
                }
                '^' | '_' => {
                    let end = scripts_end(text, i, to).max(i + 1);
                    self.whole(file, text, i, end, whole);
                    i = end;
                }
                '\\' => i = self.math_command(file, text, i, to, whole),
                c if c.is_whitespace() => {
                    let end = text[i..to].find(|c: char| !c.is_whitespace()).map_or(to, |n| i + n);
                    // Deux lettres séparées par un blanc s'impriment collées.
                    let next = text[end..to].chars().next();
                    let letter = next.is_some_and(char::is_alphabetic) || greek_at(text, end, to);
                    match self.atoms.last_mut() {
                        Some(last) if letter && last.kind == Kind::Word && last.end == i && last.math == whole && last.shown.chars().all(char::is_alphabetic) => {
                            last.end = end;
                        }
                        _ => self.push_in(Kind::Space, file, i, end, " ", whole),
                    }
                    i = end;
                }
                c if c.is_ascii_digit() => {
                    let end = text[i..to].find(|c: char| !c.is_ascii_digit()).map_or(to, |n| i + n);
                    let after = scripts_end(text, end, to);
                    if after > end && text[end..after].trim_start().starts_with('_') {
                        self.whole(file, text, i, after, whole);
                    } else {
                        self.push_in(Kind::Word, file, i, end, &text[i..end], whole);
                        self.whole(file, text, end, after, whole);
                    }
                    i = after;
                }
                c if c.is_alphabetic() => {
                    let end = i + len;
                    i = self.letter(file, text, i, end, to, &text[i..end], whole);
                }
                _ => {
                    let shown = match c {
                        '-' => "−",
                        '*' => "∗",
                        '\'' => "′",
                        _ => &text[i..i + len],
                    };
                    self.push_in(Kind::Mark, file, i, i + len, shown, whole);
                    i += len;
                }
            }
        }
    }

    /// Une lettre, ou une équation d'un seul tenant si elle porte un indice
    /// ou un exposant. Renvoie où reprendre.
    #[allow(clippy::too_many_arguments)]
    fn letter(&mut self, file: usize, text: &str, start: usize, end: usize, to: usize, shown: &str, whole: Option<(usize, usize)>) -> usize {
        let after = scripts_end(text, end, to);
        if after > end && !is_prime(&text[end..after]) {
            self.whole(file, text, start, after, whole);
        } else {
            self.push_in(Kind::Word, file, start, end, shown, whole);
            self.push_in(Kind::Mark, file, end, after, "′", whole);
        }
        after
    }

    fn math_command(&mut self, file: usize, text: &str, i: usize, to: usize, whole: Option<(usize, usize)>) -> usize {
        let b = text.as_bytes();
        let mut k = i + 1;
        while k < to && b[k].is_ascii_alphabetic() {
            k += 1;
        }
        if k == i + 1 {
            let c = text[k..to].chars().next().unwrap_or(' ');
            let end = (k + c.len_utf8()).min(to);
            match c {
                ',' | ';' | ':' | ' ' | '\\' => self.push_in(Kind::Space, file, i, end, "\u{2009}", whole),
                '%' | '&' | '#' | '_' | '$' | '{' | '}' => self.push_in(Kind::Mark, file, i, end, &c.to_string(), whole),
                '|' => self.push_in(Kind::Mark, file, i, end, "‖", whole),
                _ => self.push_in(Kind::Silent, file, i, end, "", whole),
            }
            return end;
        }
        let name = &text[i + 1..k];
        let group = |j: usize| -> Option<(usize, usize)> {
            let s = skip_spaces(b, j);
            (s < to && b[s] == b'{').then(|| (s, group_end(b, s, b'{', b'}').min(to)))
        };
        if MATH_STYLES.contains(&name) {
            if let Some((s, e)) = group(k) {
                let after = scripts_end(text, e, to);
                if after > e {
                    self.whole(file, text, i, after, whole);
                    return after;
                }
                let last = s + 1 + inside(text, s, e).len();
                self.push_in(Kind::Open, file, i, s + 1, "", whole);
                self.math(file, text, s + 1, last, whole);
                if last < e {
                    self.push_in(Kind::Close, file, last, e, "", whole);
                }
                return e;
            }
            // « \mathbf R » : la lettre qui suit, dans ce style.
            let s = skip_spaces(b, k);
            if let Some(c) = text[s..to].chars().next().filter(|c| c.is_alphanumeric()) {
                let end = s + c.len_utf8();
                return self.letter(file, text, i, end, to, &text[s..end], whole);
            }
            self.push_in(Kind::Silent, file, i, k, "", whole);
            return k;
        }
        if let Some((_, args)) = MATH_BUILDS.iter().find(|(n, _)| *n == name) {
            let mut e = k;
            if name == "sqrt" && b.get(skip_spaces(b, e)) == Some(&b'[') {
                e = group_end(b, skip_spaces(b, e), b'[', b']').min(to);
            }
            for _ in 0..*args {
                e = match group(e) {
                    Some((_, end)) => end,
                    // « \widehat R », « \frac12 » : un signe.
                    None => {
                        let s = skip_spaces(b, e);
                        text[s..to].chars().next().map_or(to, |c| s + c.len_utf8())
                    }
                };
            }
            let end = scripts_end(text, e, to);
            self.whole(file, text, i, end, whole);
            return end;
        }
        if matches!(name, "quad" | "qquad" | "enspace" | "thinspace") {
            self.push_in(Kind::Space, file, i, k, " ", whole);
            return k;
        }
        if matches!(name, "label" | "tag" | "begin" | "end") {
            let end = group(k).map_or(k, |(_, e)| e);
            self.push_in(Kind::Silent, file, i, end, "", whole);
            return end;
        }
        if REFS.contains(&name) {
            let end = group(k).map_or(k, |(_, e)| e);
            self.push_in(Kind::Ref, file, i, end, "", whole);
            return end;
        }
        if let Some(shown) = math::symbol(name) {
            if shown.chars().all(char::is_alphabetic) {
                return self.letter(file, text, i, k, to, shown, whole);
            }
            self.push_in(Kind::Mark, file, i, k, shown, whole);
            return k;
        }
        if math::is_function(name) {
            return self.letter(file, text, i, k, to, name, whole);
        }
        if let Some(Macro::Text(shown)) = self.macros.get(name).cloned() {
            self.print(file, i, k, &shown, whole);
            return k;
        }
        if MATH_LAYOUT.contains(&name) {
            self.push_in(Kind::Silent, file, i, k, "", whole);
            return k;
        }
        // Commande inconnue : elle imprime sans doute un signe.
        let end = scripts_end(text, k, to);
        self.whole(file, text, i, end, whole);
        end
    }
}

/// Une lettre grecque. Un mot s'arrête où l'alphabet change : « ΔT » en fait
/// deux dans Word comme dans le .tex, où « Δelpd » s'écrit `$\Delta$elpd`.
pub(super) fn is_greek(c: char) -> bool {
    matches!(c, '\u{370}'..='\u{3FF}' | '\u{1F00}'..='\u{1FFF}' | '\u{B5}' | '\u{2126}')
}

/// Une lettre grecque écrite en commande à l'octet `i`.
fn greek_at(text: &str, i: usize, to: usize) -> bool {
    text[i..to].strip_prefix('\\').is_some_and(|rest| {
        let n = rest.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(rest.len());
        math::symbol(&rest[..n]).is_some_and(|s| s.chars().all(char::is_alphabetic))
    })
}

/// Fin des indices et exposants qui suivent `i` (`i` s'il n'y en a pas).
fn scripts_end(text: &str, i: usize, to: usize) -> usize {
    let b = text.as_bytes();
    let mut end = i;
    loop {
        let mut k = skip_spaces(b, end);
        if k >= to || !matches!(b[k], b'^' | b'_') {
            return end;
        }
        k = skip_spaces(b, k + 1);
        if k >= to {
            return to;
        }
        end = match b[k] {
            b'{' => group_end(b, k, b'{', b'}').min(to),
            b'\\' => {
                let mut e = k + 1;
                while e < to && b[e].is_ascii_alphabetic() {
                    e += 1;
                }
                let name = &text[k + 1..e];
                if (MATH_STYLES.contains(&name) || MATH_BUILDS.iter().any(|(n, a)| *n == name && *a > 0)) && b.get(e) == Some(&b'{') {
                    e = group_end(b, e, b'{', b'}').min(to);
                }
                e.max((k + 2).min(to))
            }
            _ => k + text[k..].chars().next().map_or(1, char::len_utf8),
        };
    }
}

/// Le titre de l'article dans son préambule : le texte entre ses accolades.
fn title(preamble: &str) -> Option<(usize, usize)> {
    let mut from = 0;
    while let Some(i) = find_from(preamble, from, "\\title") {
        let line = preamble[..i].rfind('\n').map_or(0, |n| n + 1);
        let s = i + "\\title".len();
        if !preamble[line..i].contains('%') && preamble.as_bytes().get(s) == Some(&b'{') {
            return Some((s + 1, group_end(preamble.as_bytes(), s, b'{', b'}') - 1));
        }
        from = s;
    }
    None
}

/// Un signe d'une équation de Word : ce qu'il est, ce qu'il montre, et son
/// LaTeX.
pub(super) struct Piece {
    pub kind: Kind,
    pub shown: String,
    pub latex: String,
}

/// Une équation de Word signe par signe, lue comme celles du .tex.
pub(super) fn formula(latex: &str) -> Vec<Piece> {
    let latex: String = latex.chars().filter(|c| !is_invisible(*c)).collect();
    let mut reader = Reader::alone(&|_| None);
    reader.math(0, &latex, 0, latex.len(), None);
    reader.atoms.into_iter().filter(Atom::printed).map(|a| Piece { kind: a.kind, latex: latex[a.start..a.end].to_string(), shown: a.shown }).collect()
}

/// Lit le projet à partir de son fichier principal : son titre, puis le corps
/// du document (entre `\begin{document}` et `\end{document}` s'il y en a),
/// `\input` déroulés à leur place, chaque fichier une seule fois (un chapitre
/// qui se recompile seul en rechargeant le principal ne boucle pas).
pub fn read_tex(main: &Path, read: &dyn Fn(&Path) -> Option<String>) -> TexText {
    let mut reader = Reader { root: main.parent().map(Path::to_path_buf).unwrap_or_default(), ..Reader::alone(read) };
    reader.file(main, true);
    let tokens = tokens_of(&reader);
    TexText {
        files: reader.files,
        tokens,
        bib: Vec::new(),
        labels: Vec::new(),
        lost: reader.lost,
        atoms: reader.atoms,
        macros: reader.macros,
        packages: reader.packages,
    }
}

fn tokens_of(reader: &Reader) -> Vec<TexToken> {
    let atoms = &reader.atoms;
    let mut keys = reader.keys.iter().peekable();
    let mut out: Vec<TexToken> = Vec::new();
    for (k, a) in atoms.iter().enumerate() {
        match a.kind {
            Kind::Word => {
                let word: String = a.shown.chars().map(plain_letter).collect::<String>().to_lowercase();
                match out.last_mut() {
                    // « MOD09GA » : lettres et chiffres collés, un seul mot.
                    Some(last) if k > 0 && atoms[k - 1].kind == Kind::Word && last.file == a.file && last.end == a.start => {
                        last.word.push_str(&word);
                        last.end = a.end;
                    }
                    _ => out.push(TexToken { word, file: a.file, start: a.start, end: a.end, cite: false, atom: k }),
                }
            }
            Kind::Math => out.push(TexToken { word: "math".into(), file: a.file, start: a.start, end: a.end, cite: false, atom: k }),
            Kind::Cite => {
                while let Some(&&(_, start, end)) = keys.peek().filter(|x| x.0 == k) {
                    keys.next();
                    let key = &reader.files[a.file].text[start..end];
                    let norm: String = key.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase();
                    out.push(TexToken { word: format!("cite{norm}"), file: a.file, start, end, cite: true, atom: k });
                }
            }
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn tex_of(files: &[(&str, &str)], main: &str) -> TexText {
        let map: HashMap<PathBuf, String> = files.iter().map(|(p, t)| (PathBuf::from(p), t.to_string())).collect();
        read_tex(Path::new(main), &move |p: &Path| map.get(p).cloned())
    }

    fn words(t: &TexText) -> Vec<&str> {
        t.tokens.iter().map(|t| t.word.as_str()).collect()
    }

    /// Un passage de LaTeX lu seul.
    fn read_piece(latex: &str) -> Vec<Atom> {
        TexText::default().reread(latex)
    }

    /// Ce que le relecteur lit d'un passage (les signes sans numéro connu
    /// entre crochets).
    fn seen(latex: &str) -> String {
        read_piece(latex)
            .iter()
            .filter(|a| a.printed())
            .map(|a| match a.kind {
                Kind::Math => "[m]".to_string(),
                Kind::Cite => format!("[c:{}]", a.shown),
                Kind::Ref if a.shown.is_empty() => "[r]".to_string(),
                _ => a.shown.clone(),
            })
            .collect()
    }

    #[test]
    fn a_word_ends_where_the_alphabet_changes() {
        let cut = |latex: &str| read_piece(latex).into_iter().filter(Atom::printed).map(|a| (a.kind, a.shown)).collect::<Vec<_>>();
        let word = |w: &str| (Kind::Word, w.to_string());
        assert_eq!(cut("Δelpd"), [word("Δ"), word("elpd")]);
        assert_eq!(cut("$\\Delta T\\alpha\\beta$"), [word("Δ"), word("T"), word("αβ")]);
        // Imprimé par une commande, il reste d'un seul tenant.
        assert_eq!(cut("\\si{\\micro\\metre}"), [(Kind::Ref, "\u{3BC}m".to_string())]);
    }

    /// Chaque octet appartient à un seul signe, dans l'ordre.
    fn covers(latex: &str) {
        let mut at = 0;
        for a in read_piece(latex) {
            assert_eq!(a.start, at, "trou dans {latex:?} : {a:?}");
            at = a.end;
        }
        assert_eq!(at, latex.len(), "{latex:?}");
    }

    #[test]
    fn every_byte_belongs_to_one_atom() {
        for t in [
            "Plain words, 0.05 and 99\\% (Fig.~\\ref{f}b).",
            "slope of $-0.004$ (95\\% interval, $-0.007$ to $\\beta_{rz}$) % note\n next",
            "\\textit{Abies} trees \\citep[e.g.,][]{A2020, B2021}; \\citealp{C} \\textdegree C{}",
            "$\\frac{a}{b}^2$ $\\hat{k}=0.72$ $\\mathbf R_a$ ${10}^{5}$ $\\widehat R$ $x_\\mathrm{fire}$",
            "\\[a = b\\] $$c$$ \\(d + e\\) \\begin{equation}x\\end{equation} \\\\[2pt] end \\",
            "caf\\'e na\\\"{\\i}ve \\c{c}a \\'{e}t\\'e $unclosed",
            "a{b{c}d}e}f \\iffalse no \\fi g \\unknown h \\unknown{i}{j} \\footnote{k \\emph{l}} m",
            "é–à “q” `r' ``s'' t---u m⁻² CO₂ 10\u{a0}km",
            "\\texorpdfstring{$\\alpha$ now}{alpha} \\texorpdfstring{b} \\texorpdfstring{c \\addcontentsline{toc}{section}{d}",
            "\\url{https://example.org/a%20b} \\href{https://example.org/%7E}{c} \\url d \\path{e} \\url{} \\url{f",
            "\\SI{1.3}{\\celsius} \\SI{x}{\\unknown} \\num{5} \\gls{ice} \\verb|a_b| \\crefrange{a}{b} \\DeclareSIUnit\\year{yr} \\SI{4",
            // Un groupe resté ouvert, fini par une lettre accentuée.
            "\\url{é",
            "\\cite{é",
            "\\item[é",
            "\\SI{4}{é",
            "$\\text{é$",
            "${é$",
        ] {
            covers(latex(t));
        }
        fn latex(t: &str) -> &str {
            t
        }
    }

    #[test]
    fn simple_maths_read_like_word_writes_them() {
        assert_eq!(seen("by $-0.004$ (95\\%, $-0.007$ to $0.001$)"), "by −0.004 (95%, −0.007 to 0.001)");
        assert_eq!(seen("9.0~$\\pm$~0.9~Gt~yr$^{-1}$"), "9.0\u{a0}±\u{a0}0.9\u{a0}Gt\u{a0}yr[m]");
        assert_eq!(seen("(Spearman $\\rho = 0.74$)"), "(Spearman ρ = 0.74)");
        assert_eq!(seen("$\\gamma \\sim \\mathrm{HalfNormal}(0.5)$"), "γ ∼ HalfNormal(0.5)");
        assert_eq!(seen("$-\\Delta \\alpha$ and $d-1$ and $70^\\circ$"), "−Δα and d−1 and 70°");
        assert_eq!(seen("5~$^{\\circ}$C or 5$^\\circ$ but yr$^{-1}$"), "5\u{a0}°C or 5° but yr[m]");
        assert_eq!(seen("5~${}^{\\circ}$C but yr${}^{-1}$"), "5\u{a0}°C but yr[m]");
        assert_eq!(seen("$3.34\\times {10}^{5}$ or $10^{-3}$"), "3.34× 10[m] or 10[m]");
        assert_eq!(seen("$T_s$, $\\hat{k}=0.72$, $\\mathbf{R}_a$, $\\mathbf R$"), "[m], [m]=0.72, [m], R");
    }

    #[test]
    fn commands_print_what_the_reader_sees() {
        assert_eq!(seen("In \\textit{Abies} trees~\\citep[e.g.,][]{A2020, B2021}."), "In Abies trees\u{a0}[c:A2020,B2021].");
        assert_eq!(seen("5~\\textdegree{}C, \\textcolor{red}{new} text\\footnote{Not here.}"), "5\u{a0}°C, new text");
        assert_eq!(seen("``quoted'' it's 2002--2023, see Fig.~\\ref{f}b"), "“quoted” it’s 2002–2023, see Fig.\u{a0}[r]b");
        assert_eq!(seen("Universit\\'e d'\\'{e}t\\'e"), "Université d’été");
        assert_eq!(seen("a % comment\nb"), "a b");
        assert_eq!(seen("Student-\\texorpdfstring{$t$}{t} models\\addcontentsline{toc}{section}{Models}"), "Student-t models");
        // Une adresse d'un seul tenant, « % » compris.
        let link = "at \\url{https://example.org/snow\\_line%20map} or \\href{https://example.org/%7Ecamille}{her page} now";
        assert_eq!(seen(link), "at https://example.org/snow_line%20map or her page now");
        assert_eq!(read_piece(link).iter().filter(|a| a.kind == Kind::Ref).count(), 1);
    }

    #[test]
    fn packages_print_what_the_reader_sees() {
        let reads = |latex: &str, said: &str| assert_eq!(seen(latex).replace('\u{a0}', " "), said, "{latex}");
        reads("warmed by \\SI{1.3}{\\celsius} in \\SI{12}{\\metre\\per\\second}, or \\num{12000}", "warmed by 1.3 °C in 12 m s⁻¹, or 12000");
        reads("\\DeclareSIUnit\\year{yr}\\SI{9}{\\mm\\per\\year} of \\ce{CO2}", "9 mm yr⁻¹ of CO₂");
        reads("\\newacronym{smb}{SMB}{mass balance}The \\gls{smb}, the \\gls{smb}. \\glsresetall\\Gls{smb}", "The mass balance (SMB), the SMB. Mass balance (SMB)");
        reads("\\verb|snow_line| in \\og neige\\fg{} of \\Cref{fig:a,fig:b}", "snow_line in « neige » of [r]");
        // Une unité inconnue ne s'invente pas ; une macro du projet passe devant.
        reads("\\SI{5}{\\smoot} \\newcommand{\\ce}[1]{\\emph{#1}}\\ce{CO2}", "5 CO2");
    }

    #[test]
    fn the_same_equation_reads_the_same_in_word_and_in_latex() {
        let read = |latex: &str| -> Vec<(Kind, String)> { formula(latex).into_iter().filter(|p| p.kind != Kind::Space).map(|p| (p.kind, p.shown)).collect() };
        for (word, tex) in [
            ("\\gamma \\geq 0", "\\gamma \\ge 0"),
            ("T_{s}", "T_s"),
            ("{10}^{5}", "10^{5}"),
            ("f_{p}\\geq 0.50", "f_p \\ge 0.50"),
            ("Normal(\\mu_{zp},\\tau_{zp})", "\\mathrm{Normal}(\\mu_{zp},\\tau_{zp})"),
            ("Gamma(shape=2,\\,rate=0.1)", "\\mathrm{Gamma}(\\mathrm{shape}=2,\\,\\mathrm{rate}=0.1)"),
            ("\\Delta \\alpha", "\\Delta\\alpha"),
        ] {
            assert_eq!(read(word), read(tex), "{word} / {tex}");
        }
    }

    #[test]
    fn macros_of_the_preamble_are_understood() {
        let t = tex_of(
            &[(
                "/p/main.tex",
                "\\documentclass{article}\n\\newcommand{\\SFmap}{\\ref{fig:map}}\\newcommand{\\nglaciers}{17900}\n\
                 \\newcommand{\\idea}[1]{\\par\\csname idea-#1\\endcsname}\n\\newcommand{\\new}[1]{\\textcolor{red}{#1}}\n\
                 \\title{Fires and ice}\n\\begin{document}\n\\idea{one}\nWe map \\nglaciers{} glaciers (Fig.~\\SFmap) in \\new{two} steps.\n\\end{document}",
            )],
            "/p/main.tex",
        );
        assert_eq!(words(&t), ["fires", "and", "ice", "we", "map", "17900", "glaciers", "fig", "in", "two", "steps"]);
        assert_eq!(t.atoms.iter().filter(|a| a.kind == Kind::Ref).count(), 1);
    }

    #[test]
    fn tokens_drop_commands_and_reduce_cites_and_math() {
        let t = tex_of(
            &[(
                "/p/main.tex",
                "\\documentclass{article}\n\\usepackage{x}\n\\begin{document}\n\\section{MODIS albedo}\\label{s:a}\n\
                 Following \\citet{stroeve2006,Ren_2021}, values below $T_s$ or above 0.99 % commentaire\n\
                 are removed (Fig.~\\ref{f1}) and cited.\n\\iffalse caché \\fi\n\\begin{equation}a=b\\end{equation}\n\\end{document}\nfin",
            )],
            "/p/main.tex",
        );
        assert_eq!(
            words(&t),
            [
                "modis",
                "albedo",
                "following",
                "citestroeve2006",
                "citeren2021",
                "values",
                "below",
                "math",
                "or",
                "above",
                "0",
                "99",
                "are",
                "removed",
                "fig",
                "and",
                "cited",
                "math"
            ]
        );
        let cite = &t.tokens[3];
        assert!(cite.cite && !t.tokens[16].cite);
        assert_eq!(&t.files[0].text[cite.start..cite.end], "stroeve2006");
    }

    #[test]
    fn inputs_unroll_in_place_once() {
        let t = tex_of(
            &[
                ("/p/main.tex", "\\input{sections/idees}\n\\begin{document}\nAlpha \\input{sections/a}\nOmega\n\\end{document}"),
                ("/p/sections/a.tex", "\\def\\Load{\\input{main}\\endinput}\nBeta gamma"),
                ("/p/sections/idees.tex", "jamais lu"),
            ],
            "/p/main.tex",
        );
        assert_eq!(words(&t), ["alpha", "beta", "gamma", "omega"]);
        assert_eq!(t.files.len(), 2);
        assert_eq!(t.tokens[1].file, 1);
    }
}
