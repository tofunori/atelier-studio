//! Équations de Word (OMML) ↔ LaTeX.
//!
//! Lecture : chaque `m:oMath` devient une chaîne LaTeX que le panneau
//! affiche avec KaTeX et que l'on corrige comme dans un .tex. Écriture : le
//! LaTeX corrigé redevient de l'OMML que Word ouvre et modifie normalement.
//! Le sous-ensemble couvre ce qu'on écrit dans un article : indices,
//! exposants, fractions, racines, sommes et intégrales, délimiteurs,
//! accents, alphabets (droit, gras, ronde), fonctions, matrices et lignes
//! alignées. La mise en forme fine d'une équation (police, couleur) n'est
//! pas gardée quand on la réécrit.

use crate::xml::{M, escape_text};
use roxmltree::Node;

/// Lettres grecques et symboles : Unicode (OMML) ↔ commande LaTeX.
const SYMBOLS: &[(&str, &str)] = &[
    ("α", "alpha"), ("β", "beta"), ("γ", "gamma"), ("δ", "delta"), ("ε", "epsilon"), ("ϵ", "varepsilon"),
    ("ζ", "zeta"), ("η", "eta"), ("θ", "theta"), ("ϑ", "vartheta"), ("ι", "iota"), ("κ", "kappa"),
    ("λ", "lambda"), ("μ", "mu"), ("ν", "nu"), ("ξ", "xi"), ("π", "pi"), ("ρ", "rho"), ("σ", "sigma"),
    ("τ", "tau"), ("υ", "upsilon"), ("φ", "phi"), ("ϕ", "varphi"), ("χ", "chi"), ("ψ", "psi"), ("ω", "omega"),
    ("Γ", "Gamma"), ("Δ", "Delta"), ("Θ", "Theta"), ("Λ", "Lambda"), ("Ξ", "Xi"), ("Π", "Pi"), ("Σ", "Sigma"),
    ("Υ", "Upsilon"), ("Φ", "Phi"), ("Ψ", "Psi"), ("Ω", "Omega"),
    ("∞", "infty"), ("∂", "partial"), ("∇", "nabla"), ("±", "pm"), ("∓", "mp"), ("×", "times"), ("÷", "div"),
    ("·", "cdot"), ("⋅", "cdot"), ("≤", "leq"), ("≥", "geq"), ("≠", "neq"), ("≈", "approx"), ("≡", "equiv"),
    ("∝", "propto"), ("∼", "sim"), ("→", "to"), ("←", "leftarrow"), ("↑", "uparrow"), ("↓", "downarrow"), ("↔", "leftrightarrow"), ("⇒", "Rightarrow"), ("⇔", "Leftrightarrow"),
    ("∈", "in"), ("∉", "notin"), ("⊂", "subset"), ("⊆", "subseteq"), ("∪", "cup"), ("∩", "cap"), ("∀", "forall"),
    ("∃", "exists"), ("°", "circ"), ("…", "ldots"), ("⋯", "cdots"), ("ℓ", "ell"), ("ℝ", "mathbb{R}"),
    ("⊤", "top"), ("⊥", "perp"), ("∣", "mid"), ("∥", "parallel"), ("∅", "emptyset"), ("⊗", "otimes"), ("⊕", "oplus"), ("⊙", "odot"),
    ("≅", "cong"), ("≲", "lesssim"), ("≳", "gtrsim"), ("∧", "wedge"), ("∨", "vee"), ("¬", "neg"), ("•", "bullet"), ("⋆", "star"),
    ("†", "dagger"), ("⋮", "vdots"), ("⋱", "ddots"), ("⟶", "longrightarrow"), ("⟹", "implies"), ("⟺", "iff"), ("⊃", "supset"), ("⊇", "supseteq"),
];

const NARY: &[(&str, &str)] = &[("∑", "sum"), ("∏", "prod"), ("∫", "int"), ("∬", "iint"), ("∭", "iiint"), ("∮", "oint"), ("⋃", "bigcup"), ("⋂", "bigcap")];
/// Le premier signe d'une commande est celui qu'on écrit ; les autres se lisent.
const ACCENTS: &[(&str, &str)] = &[
    ("\u{302}", "hat"), ("\u{303}", "tilde"), ("\u{304}", "bar"), ("\u{305}", "bar"), ("\u{307}", "dot"), ("\u{308}", "ddot"), ("\u{20D7}", "vec"),
    ("\u{30C}", "check"), ("\u{306}", "breve"), ("\u{301}", "acute"), ("\u{300}", "grave"), ("\u{30A}", "mathring"), ("\u{20DB}", "dddot"),
    ("\u{302}", "widehat"), ("\u{303}", "widetilde"), ("^", "hat"), ("~", "tilde"), ("‾", "bar"), ("¯", "bar"), ("→", "vec"),
];
/// Commandes de saisie reconnues en plus des symboles (LaTeX → OMML seulement).
const ALIASES: &[(&str, &str)] = &[
    ("≤", "le"), ("≥", "ge"), ("≠", "ne"), ("|", "vert"), ("‖", "Vert"), ("{", "lbrace"), ("}", "rbrace"), ("…", "dots"),
    ("⟨", "langle"), ("⟩", "rangle"), ("⌊", "lfloor"), ("⌋", "rfloor"), ("⌈", "lceil"), ("⌉", "rceil"), ("′", "prime"),
    ("∗", "ast"), ("≪", "ll"), ("≫", "gg"), ("≃", "simeq"), ("∖", "setminus"), ("∘", "circ"), ("ℏ", "hbar"), ("↦", "mapsto"),
    ("→", "rightarrow"), ("←", "gets"), ("≤", "leqslant"), ("≥", "geqslant"), ("∅", "varnothing"), ("∧", "land"), ("∨", "lor"), ("¬", "lnot"),
    ("…", "dotsc"), ("⋯", "dotsb"), (":", "colon"), ("|", "lvert"), ("|", "rvert"), ("‖", "lVert"), ("‖", "rVert"), ("°", "degree"),
];
/// Commandes de mise en page sans équivalent dans l'OMML : ignorées.
const IGNORED: &[&str] = &[
    "displaystyle", "textstyle", "scriptstyle", "scriptscriptstyle", "limits", "nolimits", "mathstrut", "middle",
    "big", "Big", "bigg", "Bigg", "bigl", "Bigl", "biggl", "Biggl", "bigr", "Bigr", "biggr", "Biggr", "bigm", "Bigm", "biggm", "Biggm",
];
/// Commandes dont l'argument est de la prose : ses blancs comptent.
const PROSE: &[&str] = &["text", "textrm", "textnormal", "mbox"];
/// L'alphabet que prend l'argument d'une commande : `m:scr`, `m:sty`.
const ALPHABETS: &[(&str, &str, &str)] = &[
    ("mathrm", "", "p"), ("operatorname", "", "p"), ("mathbf", "", "b"), ("mathcal", "script", "p"), ("mathbb", "double-struck", "p"),
    ("mathfrak", "fraktur", "p"), ("mathsf", "sans-serif", "p"), ("mathtt", "monospace", "p"),
];
/// Commandes que l'écriture traite une à une, et leur nombre d'arguments.
const COMMANDS: &[(&str, usize)] = &[
    ("frac", 2), ("dfrac", 2), ("tfrac", 2), ("binom", 2), ("underset", 2), ("overset", 2), ("stackrel", 2), ("sqrt", 1),
    ("boldsymbol", 1), ("bm", 1), ("mathit", 1), ("operatorname*", 1), ("overline", 1), ("underline", 1), ("overbrace", 1), ("underbrace", 1),
    ("left", 0), ("right", 0), ("quad", 0), ("qquad", 0), ("begin", 0), ("end", 0),
];
const ENVS: &[&str] = &["matrix", "pmatrix", "bmatrix", "vmatrix", "smallmatrix", "aligned", "align", "split", "gathered", "gather", "cases"];
const FUNCS: &[&str] = &["sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "log", "ln", "exp", "lim", "max", "min", "sup", "inf", "det", "arg"];
/// Fonctions dont l'indice se met dessous.
const LIMITS: &[&str] = &["lim", "max", "min", "sup", "inf", "det"];

/// Ce qu'imprime une commande de symbole : « alpha » → « α », « le » → « ≤ ».
pub(crate) fn symbol(command: &str) -> Option<&'static str> {
    SYMBOLS.iter().chain(ALIASES).find(|(_, c)| *c == command).map(|(u, _)| *u)
}

/// La commande qui imprime ce signe : « ± » → « pm ».
pub(crate) fn command(sign: char) -> Option<&'static str> {
    SYMBOLS.iter().chain(ALIASES).find(|(u, _)| u.chars().eq([sign])).map(|(_, c)| *c)
}

/// Le signe d'une somme, d'une intégrale : « sum » → « ∑ ».
pub(crate) fn nary(command: &str) -> Option<&'static str> {
    NARY.iter().find(|(_, c)| *c == command).map(|(u, _)| *u)
}

/// L'accent que pose une commande, en signe combiné : « hat » → « ◌̂ ».
pub(crate) fn accent(command: &str) -> Option<&'static str> {
    ACCENTS.iter().find(|(_, c)| *c == command).map(|(u, _)| *u)
}

/// Fonction écrite en romain par LaTeX (`\log`, `\exp`).
pub(crate) fn is_function(command: &str) -> bool {
    FUNCS.contains(&command)
}

// ------------------------------------------------------------ OMML → LaTeX

pub(crate) fn is_m(n: Node, name: &str) -> bool {
    n.is_element() && n.tag_name().namespace() == Some(M) && n.tag_name().name() == name
}

pub(crate) fn child<'a, 'i>(n: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    n.children().find(|c| is_m(*c, name))
}

pub(crate) fn val(n: Option<Node>, prop: &str) -> Option<String> {
    let p = n?.children().find(|c| is_m(*c, prop))?;
    p.attribute((M, "val")).map(str::to_string)
}

fn sign_to_latex(c: char) -> String {
    match c {
        '{' | '}' | '%' | '#' | '&' | '_' | '$' => format!("\\{c}"),
        '−' => "-".into(),
        '′' => "'".into(),
        '″' => "''".into(),
        '‴' => "'''".into(),
        '°' => "^{\\circ}".into(),
        'µ' => "\\mu ".into(),
        '∆' => "\\Delta ".into(),
        '\u{2009}' => "\\,".into(),
        '\u{2001}' | '\u{2003}' => "\\quad ".into(),
        '\u{a0}' => "~".into(),
        // Tient la place d'une base absente (« m⁻² »).
        '\u{200B}' => String::new(),
        c if c.is_ascii() => c.into(),
        c => command(c).map_or_else(|| c.into(), |cmd| format!("\\{cmd} ")),
    }
}

fn sym_to_latex(text: &str) -> String {
    text.chars().map(sign_to_latex).collect()
}

/// Le dessin d'un signe : droit ou gras (`m:sty`), ronde ou double
/// (`m:scr`), ou de la prose (`m:nor`).
#[derive(Clone, Default, PartialEq)]
struct Face {
    sty: String,
    scr: String,
    prose: bool,
}

fn face(run: Node) -> Face {
    let pr = child(run, "rPr");
    Face { sty: val(pr, "sty").unwrap_or_default(), scr: val(pr, "scr").unwrap_or_default(), prose: pr.is_some_and(|p| child(p, "nor").is_some()) }
}

fn text_in(run: Node) -> String {
    run.children().filter(|c| is_m(*c, "t")).filter_map(|c| c.text()).collect()
}

/// Des signes d'un même dessin. Seules les lettres prennent l'alphabet : un
/// `=` ou une parenthèse sont les mêmes sans lui.
fn signs(face: &Face, text: &str) -> String {
    if face.prose && !text.trim().is_empty() {
        let text: String = text.chars().map(|c| if matches!(c, '%' | '#' | '&' | '_' | '$') { format!("\\{c}") } else { c.to_string() }).filter(|c| c != "{" && c != "}").collect();
        return format!("\\text{{{text}}}");
    }
    let bold = matches!(face.sty.as_str(), "b" | "bi");
    let alphabet = ALPHABETS.iter().find(|(_, scr, _)| !scr.is_empty() && *scr == face.scr).map(|(name, ..)| *name);
    let alphabet = match (alphabet, face.sty.as_str()) {
        (Some(name), _) => name,
        (None, "p") => "mathrm",
        (None, "b") => "mathbf",
        (None, "bi") => "boldsymbol",
        _ => return sym_to_latex(text),
    };
    let latin = |c: char| c.is_alphabetic() && command(c).is_none();
    let mut out = String::new();
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        let starts = latin(c) || bold && c.is_alphanumeric();
        if !starts {
            out.push_str(&sign_to_latex(c));
            rest = &rest[c.len_utf8()..];
            continue;
        }
        let end = rest.find(|c: char| !(latin(c) || c.is_ascii_digit() || c == ' ' || bold && c.is_alphanumeric())).unwrap_or(rest.len());
        let word = rest[..end].trim_end();
        rest = &rest[word.len()..];
        if alphabet == "mathrm" && FUNCS.contains(&word) {
            out.push_str(&format!("\\{word} "));
            continue;
        }
        // `\mathbf` ne connaît pas les lettres grecques.
        let name = if alphabet == "mathbf" && !word.is_ascii() { "boldsymbol" } else { alphabet };
        out.push_str(&format!("\\{name}{{{}}}", sym_to_latex(word).trim_end().replace(' ', "\\ ")));
    }
    out
}

/// Une base courte se passe d'accolades : `x_1`, `\rho_1`, `10^{-3}`,
/// `\mathrm{SW}_p`.
fn atom(s: &str) -> String {
    let t = s.trim();
    let short = match t.strip_prefix('\\') {
        Some(rest) => {
            let after = rest.trim_start_matches(|c: char| c.is_ascii_alphabetic());
            after.len() < rest.len() && (after.is_empty() || one_group(after))
        }
        None => t.chars().count() == 1 || !t.is_empty() && t.chars().all(|c| c.is_ascii_digit()),
    };
    if short { t.to_string() } else { format!("{{{t}}}") }
}

/// Une seule paire d'accolades, du début à la fin.
fn one_group(s: &str) -> bool {
    let mut depth = 0;
    let mut escaped = false;
    for (at, c) in s.char_indices() {
        match c {
            _ if escaped => escaped = false,
            '\\' => escaped = true,
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return at + 1 == s.len();
                }
            }
            _ if depth == 0 => return false,
            _ => {}
        }
    }
    false
}

/// Une base, son indice, son exposant ; des primes se collent à la base.
fn scripted_latex(base: &str, sub: Option<&str>, sup: Option<&str>) -> String {
    let mut out = atom(base);
    let primes = sup.filter(|s| !s.is_empty() && s.chars().all(|c| c == '\''));
    out.push_str(primes.unwrap_or(""));
    if let Some(sub) = sub {
        out.push_str(&format!("_{{{sub}}}"));
    }
    if let Some(sup) = sup.filter(|_| primes.is_none()) {
        // Un « ° » mis en exposant n'y monte qu'une fois.
        let sup = if sup == "^{\\circ}" { "\\circ" } else { sup };
        out.push_str(&format!("^{{{sup}}}"));
    }
    out
}

fn arg(n: Option<Node>) -> String {
    n.map(seq).unwrap_or_default().trim().to_string()
}

/// `out` finit par le nom d'une commande.
fn ends_with_command(out: &str) -> bool {
    let head = out.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    head.len() < out.len() && head.ends_with('\\')
}

fn seq(n: Node) -> String {
    let mut out = String::new();
    // Les signes de même dessin qui se suivent, d'un run à l'autre.
    let mut row: Option<(Face, String)> = None;
    let mut push = |s: &str| {
        // Deux commandes collées : garder l'espace qui les sépare.
        if s.starts_with(|c: char| c.is_ascii_alphabetic()) && ends_with_command(&out) {
            out.push(' ');
        }
        out.push_str(s);
    };
    for c in n.children().filter(|c| c.is_element()) {
        if gone(c, view()) {
            continue;
        }
        if is_m(c, "r") {
            let (face, text) = (face(c), text_in(c));
            match &mut row {
                Some((last, texts)) if *last == face => texts.push_str(&text),
                _ => {
                    if let Some((face, text)) = row.replace((face, text)) {
                        push(&signs(&face, &text));
                    }
                }
            }
            continue;
        }
        if let Some((face, text)) = row.take() {
            push(&signs(&face, &text));
        }
        // Suivi dans l'équation (Word l'écrit autour des m:r) : son contenu
        // se lit comme le reste, selon la version lue.
        push(&if rev_name(c).is_some() { seq(c) } else { elem(c) });
    }
    if let Some((face, text)) = row {
        push(&signs(&face, &text));
    }
    out
}

fn elem(n: Node) -> String {
    if n.tag_name().namespace() != Some(M) {
        // w:r dans une équation (texte ordinaire), suivis : on lit le texte.
        return n.descendants().filter(|d| d.tag_name().name() == "t").filter_map(|d| d.text()).collect::<String>();
    }
    let part = |name: &str| arg(child(n, name));
    match n.tag_name().name() {
        "r" => signs(&face(n), &text_in(n)),
        "sSub" => scripted_latex(&part("e"), Some(&part("sub")), None),
        "sSup" => scripted_latex(&part("e"), None, Some(&part("sup"))),
        "sSubSup" => scripted_latex(&part("e"), Some(&part("sub")), Some(&part("sup"))),
        "sPre" => format!("{{}}_{{{}}}^{{{}}}{}", part("sub"), part("sup"), atom(&part("e"))),
        "f" => {
            if val(child(n, "fPr"), "type").as_deref() == Some("lin") {
                format!("{}/{}", atom(&part("num")), atom(&part("den")))
            } else {
                format!("\\frac{{{}}}{{{}}}", part("num"), part("den"))
            }
        }
        "rad" => {
            let hide = val(child(n, "radPr"), "degHide").is_some_and(|v| v == "1" || v == "on" || v == "true");
            let deg = part("deg");
            if hide || deg.is_empty() { format!("\\sqrt{{{}}}", part("e")) } else { format!("\\sqrt[{deg}]{{{}}}", part("e")) }
        }
        "d" => {
            let pr = child(n, "dPr");
            let beg = val(pr, "begChr").unwrap_or_else(|| "(".into());
            let end = val(pr, "endChr").unwrap_or_else(|| ")".into());
            let sep = val(pr, "sepChr").unwrap_or_else(|| "|".into());
            if let Some((over, under)) = choice(n).filter(|_| beg == "(" && end == ")") {
                return format!("\\binom{{{over}}}{{{under}}}");
            }
            let parts: Vec<String> = n.children().filter(|c| is_m(*c, "e")).map(seq).collect();
            let delim = |c: &str| match c {
                "" => ".".to_string(),
                "{" => "\\{".into(),
                "}" => "\\}".into(),
                "〈" => "\\langle".into(),
                "〉" => "\\rangle".into(),
                "‖" | "∥" => "\\|".into(),
                "∣" => "|".into(),
                c => sym_to_latex(c).trim_end().to_string(),
            };
            format!("\\left{} {} \\right{}", delim(&beg), parts.join(&format!(" {} ", sym_to_latex(&sep).trim())), delim(&end))
        }
        "nary" => {
            let pr = child(n, "naryPr");
            let chr = val(pr, "chr").unwrap_or_else(|| "∫".into());
            let cmd = NARY.iter().find(|(u, _)| *u == chr).map(|(_, c)| format!("\\{c}")).unwrap_or_else(|| sym_to_latex(&chr));
            let mut s = cmd;
            let hidden = |k: &str| val(pr, k).is_some_and(|v| v == "1" || v == "on" || v == "true");
            let sub = part("sub");
            let sup = part("sup");
            if !hidden("subHide") && !sub.is_empty() {
                s.push_str(&format!("_{{{sub}}}"));
            }
            if !hidden("supHide") && !sup.is_empty() {
                s.push_str(&format!("^{{{sup}}}"));
            }
            format!("{s} {}", part("e"))
        }
        "func" => {
            let name = part("fName");
            let name = if name.starts_with('\\') { name.replacen("\\mathrm{", "\\operatorname{", 1) } else { format!("\\operatorname{{{name}}}") };
            let e = part("e");
            // D'un seul tenant, l'argument se passe d'accolades : `\log x_{i}`.
            let mut parser = Parser { toks: tokenize(&e), i: 0 };
            parser.operand();
            if !e.is_empty() && parser.peek().is_none() { format!("{name} {e}") } else { format!("{name} {{{e}}}") }
        }
        "acc" => {
            let chr = val(child(n, "accPr"), "chr").unwrap_or_else(|| "\u{302}".into());
            match ACCENTS.iter().find(|(u, _)| *u == chr) {
                Some((_, cmd)) => format!("\\{cmd}{{{}}}", part("e")),
                None => format!("\\overset{{{}}}{{{}}}", sym_to_latex(&chr).trim(), part("e")),
            }
        }
        "bar" => {
            let top = val(child(n, "barPr"), "pos").as_deref() == Some("top");
            format!("\\{}{{{}}}", if top { "overline" } else { "underline" }, part("e"))
        }
        "groupChr" => {
            let chr = val(child(n, "groupChrPr"), "chr").unwrap_or_else(|| "⏟".into());
            format!("\\{}{{{}}}", if chr == "⏞" { "overbrace" } else { "underbrace" }, part("e"))
        }
        "limLow" | "limUpp" => {
            let (e, lim) = (part("e"), part("lim"));
            let under = is_m(n, "limLow");
            let mark = if under { '_' } else { '^' };
            let brace = if under { "underbrace" } else { "overbrace" };
            if lim == "⏟" || lim == "⏞" {
                format!("\\{brace}{{{e}}}")
            } else if e.starts_with(&format!("\\{brace}{{")) || under && e.strip_prefix('\\').is_some_and(|f| LIMITS.contains(&f)) {
                format!("{e}{mark}{{{lim}}}")
            } else {
                format!("\\{}{{{lim}}}{{{e}}}", if under { "underset" } else { "overset" })
            }
        }
        "m" => {
            let rows: Vec<String> = n.children().filter(|c| is_m(*c, "mr")).map(|r| r.children().filter(|c| is_m(*c, "e")).map(seq).collect::<Vec<_>>().join(" & ")).collect();
            format!("\\begin{{matrix}}{}\\end{{matrix}}", rows.join(" \\\\ "))
        }
        "eqArr" => {
            // « & » marque l'alignement des lignes, comme en LaTeX.
            let rows: Vec<String> = n.children().filter(|c| is_m(*c, "e")).map(|e| seq(e).replace("\\&", "&")).collect();
            format!("\\begin{{aligned}}{}\\end{{aligned}}", rows.join(" \\\\ "))
        }
        "oMath" | "e" | "box" | "borderBox" | "phant" | "num" | "den" | "sub" | "sup" | "deg" | "lim" | "fName" => seq(n),
        "oMathPara" => n.children().filter(|c| is_m(*c, "oMath")).map(seq).collect::<Vec<_>>().join(" \\\\ "),
        // Propriétés et marques sans contenu affiché.
        _ => String::new(),
    }
}

/// Le dessus et le dessous d'une fraction sans barre, seule entre ses
/// parenthèses : un coefficient binomial.
fn choice(d: Node) -> Option<(String, String)> {
    let mut parts = d.children().filter(|c| is_m(*c, "e"));
    let (e, None) = (parts.next()?, parts.next()) else { return None };
    let mut inside = e.children().filter(|c| c.is_element() && !is_m(*c, "ctrlPr"));
    let (f, None) = (inside.next()?, inside.next()) else { return None };
    (is_m(f, "f") && val(child(f, "fPr"), "type").as_deref() == Some("noBar")).then(|| (arg(child(f, "num")), arg(child(f, "den"))))
}

/// Version d'une équation qui porte des suivis : telle qu'elle est
/// maintenant (ajouts compris, suppressions écartées) ou telle qu'elle était.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum View {
    Now,
    Before,
}

thread_local! {
    static VIEW: std::cell::Cell<View> = const { std::cell::Cell::new(View::Now) };
}

fn view() -> View {
    VIEW.with(|v| v.get())
}

/// `ins` / `del` (et déplacements) d'un élément de suivi WordprocessingML.
pub(crate) fn rev_name(n: Node) -> Option<&'static str> {
    if !n.is_element() || n.tag_name().namespace() != Some(crate::xml::W) {
        return None;
    }
    match n.tag_name().name() {
        "ins" | "moveTo" => Some("ins"),
        "del" | "moveFrom" => Some("del"),
        _ => None,
    }
}

/// Structures d'une équation (fraction, indice…) : leurs propriétés
/// (`m:fPr`…) portent dans `m:ctrlPr` le suivi de la structure entière.
pub(crate) const STRUCTS: &[&str] = &[
    "acc", "bar", "box", "borderBox", "d", "eqArr", "f", "func", "groupChr", "limLow", "limUpp", "m", "nary", "phant", "rad", "sPre", "sSub", "sSubSup", "sSup",
];

/// Suivi d'une structure entière (`m:xPr/m:ctrlPr/w:ins|w:del`).
pub(crate) fn struct_mark<'a, 'i>(n: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    if n.tag_name().namespace() != Some(M) || !STRUCTS.contains(&n.tag_name().name()) {
        return None;
    }
    let pr = child(n, &format!("{}Pr", n.tag_name().name()))?;
    child(pr, "ctrlPr")?.children().find(|c| rev_name(*c).is_some())
}

/// Élément écarté de la version `v` : suppression (maintenant) ou ajout
/// (avant), en enveloppe ou en marque de structure.
fn gone(n: Node, v: View) -> bool {
    let hidden = |kind: &str| match v {
        View::Now => kind == "del",
        View::Before => kind == "ins",
    };
    rev_name(n).is_some_and(hidden) || struct_mark(n).and_then(rev_name).is_some_and(hidden)
}

/// LaTeX d'une équation dans la version `v` (voir [`View`]).
pub fn to_latex_view(n: Node, v: View) -> String {
    let before = VIEW.with(|c| c.replace(v));
    let s = to_latex(n);
    VIEW.with(|c| c.set(before));
    s
}

/// Texte affiché (`m:t`) d'une équation dans la version `v`.
pub fn text_view(n: Node, v: View) -> String {
    n.descendants()
        .filter(|t| is_m(*t, "t"))
        .filter(|t| !t.ancestors().skip(1).take_while(|a| *a != n).any(|a| gone(a, v)))
        .filter_map(|t| t.text())
        .collect()
}

/// Un suivi posé à l'intérieur d'une équation (comme Word les note).
#[derive(Clone, Debug)]
pub struct InnerRev {
    pub kind: &'static str,
    pub id: u32,
    pub author: String,
    pub date: String,
    /// Texte qu'il touche : ses `m:t`, ou ceux de la structure qu'il marque.
    pub text: String,
}

/// Suivis à l'intérieur de l'équation `n`, dans l'ordre du XML.
pub fn inner_revisions(n: Node) -> Vec<InnerRev> {
    n.descendants()
        .skip(1)
        .filter_map(|d| {
            let kind = rev_name(d)?;
            // Marque d'une structure : m:xPr > m:ctrlPr > w:ins|w:del.
            let whole = d.parent().filter(|c| is_m(*c, "ctrlPr")).and_then(|c| c.parent()).filter(|pr| pr.tag_name().name().ends_with("Pr")).and_then(|pr| pr.parent());
            let over = whole.unwrap_or(d);
            let text = over.descendants().filter(|t| is_m(*t, "t")).filter_map(|t| t.text()).collect();
            Some(InnerRev {
                kind,
                id: crate::xml::id_of(d).unwrap_or(0),
                author: crate::xml::w_attr(d, "author").unwrap_or("").to_string(),
                date: crate::xml::w_attr(d, "date").unwrap_or("").to_string(),
                text,
            })
        })
        .collect()
}

/// Clé de comparaison d'un élément d'équation : son LaTeX.
pub(crate) fn elem_key(n: Node) -> String {
    elem(n)
}

/// LaTeX d'une équation (`m:oMath` ou `m:oMathPara`).
pub fn to_latex(n: Node) -> String {
    let s = elem(n);
    // Espaces doubles laissés par les commandes.
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if ch == ' ' && out.ends_with(' ') {
            continue;
        }
        out.push(ch);
    }
    out.trim().to_string()
}

// ------------------------------------------------------------ LaTeX → OMML

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Cmd(String),
    Ch(char),
    Open,
    Close,
    Sub,
    Sup,
    Amp,
    Row,
    OpenOpt,
    CloseOpt,
}

fn tokenize(s: &str) -> Vec<Tok> {
    let mut out = Vec::new();
    // Accolades ouvertes depuis un `\text` : les blancs y comptent.
    let mut prose = 0usize;
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        out.push(match c {
            '\\' => {
                let mut name = String::new();
                while let Some(n) = it.next_if(char::is_ascii_alphabetic) {
                    name.push(n);
                }
                if IGNORED.contains(&name.as_str()) {
                    continue;
                }
                if !name.is_empty() {
                    // Avec l'étoile, l'indice du nom se met dessous.
                    if name == "operatorname" && it.next_if_eq(&'*').is_some() {
                        name.push('*');
                    }
                    out.push(Tok::Cmd(name));
                    continue;
                }
                match it.next() {
                    Some('\\') => {
                        // `\\[2pt]` : l'écart entre deux lignes ne se garde pas.
                        if it.peek() == Some(&'[') {
                            it.by_ref().take_while(|c| *c != ']').for_each(drop);
                        }
                        Tok::Row
                    }
                    Some(',') => Tok::Ch('\u{2009}'),
                    Some(';' | ':' | ' ') => Tok::Ch(' '),
                    Some('|') => Tok::Ch('‖'),
                    Some('!') | None => continue,
                    Some(o) => Tok::Ch(o),
                }
            }
            '{' => {
                if prose > 0 || matches!(out.last(), Some(Tok::Cmd(c)) if PROSE.contains(&c.as_str())) {
                    prose += 1;
                }
                Tok::Open
            }
            '}' => {
                prose = prose.saturating_sub(1);
                Tok::Close
            }
            '_' => Tok::Sub,
            '^' => Tok::Sup,
            '&' => Tok::Amp,
            '[' => Tok::OpenOpt,
            ']' => Tok::CloseOpt,
            '~' => Tok::Ch('\u{a0}'),
            '-' if prose == 0 => Tok::Ch('−'),
            c if !c.is_whitespace() => Tok::Ch(c),
            _ if prose > 0 && out.last() != Some(&Tok::Ch(' ')) => Tok::Ch(' '),
            _ => continue,
        });
    }
    out
}

struct Parser {
    toks: Vec<Tok>,
    i: usize,
}

fn r(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    let space = if text.starts_with(' ') || text.ends_with(' ') { r#" xml:space="preserve""# } else { "" };
    format!("<m:r><m:t{space}>{}</m:t></m:r>", escape_text(text))
}

/// Les signes qui n'ont pas encore d'alphabet prennent celui-ci.
fn dress(omml: &str, scr: &str, sty: &str) -> String {
    let scr = if scr.is_empty() { String::new() } else { format!(r#"<m:scr m:val="{scr}"/>"#) };
    omml.replace("<m:r><m:t", &format!(r#"<m:r><m:rPr>{scr}<m:sty m:val="{sty}"/></m:rPr><m:t"#))
}

/// Les mêmes signes, en gras.
fn bold(omml: &str) -> String {
    dress(&omml.replace(r#"<m:sty m:val="p"/>"#, r#"<m:sty m:val="b"/>"#), "", "bi")
}

/// Une base, son indice, son exposant. Sans base, Word montre une case vide :
/// une espace nulle la tient.
fn scripted(base: String, sub: Option<String>, sup: Option<String>) -> String {
    let base = if base.is_empty() && (sub.is_some() || sup.is_some()) { r("\u{200B}") } else { base };
    match (sub, sup) {
        (Some(b), Some(p)) => format!("<m:sSubSup><m:e>{base}</m:e><m:sub>{b}</m:sub><m:sup>{p}</m:sup></m:sSubSup>"),
        (Some(b), None) => format!("<m:sSub><m:e>{base}</m:e><m:sub>{b}</m:sub></m:sSub>"),
        (None, Some(p)) => format!("<m:sSup><m:e>{base}</m:e><m:sup>{p}</m:sup></m:sSup>"),
        (None, None) => base,
    }
}

/// Ce qui suit une base.
#[derive(Default)]
struct Scripts {
    primes: String,
    sub: Option<String>,
    sup: Option<String>,
}

impl Scripts {
    /// Ni indice ni exposant : des primes s'écrivent alors à la suite de la base.
    fn is_plain(&self) -> bool {
        self.sub.is_none() && self.sup.is_none()
    }

    /// L'indice et l'exposant, les primes en tête de celui-ci.
    fn split(self) -> (Option<String>, Option<String>) {
        (self.sub, if self.primes.is_empty() { self.sup } else { Some(r(&self.primes) + &self.sup.unwrap_or_default()) })
    }

    fn on(self, base: String) -> String {
        if self.is_plain() {
            return base + &r(&self.primes);
        }
        let (sub, sup) = self.split();
        scripted(base, sub, sup)
    }
}

impl Parser {
    fn peek(&self) -> Option<&Tok> {
        self.toks.get(self.i)
    }

    fn next(&mut self) -> Option<Tok> {
        let t = self.toks.get(self.i).cloned();
        self.i += 1;
        t
    }

    fn next_if(&mut self, tok: &Tok) -> bool {
        let found = self.peek() == Some(tok);
        self.i += usize::from(found);
        found
    }

    /// Fin d'un groupe, d'une cellule, d'une ligne ou de l'équation.
    fn at_end(&self) -> bool {
        match self.peek() {
            None | Some(Tok::Close | Tok::Amp | Tok::Row) => true,
            Some(Tok::Cmd(c)) => c == "right" || c == "end",
            _ => false,
        }
    }

    /// Suite d'éléments jusqu'à `}` / `]` / `&` / `\\` / `\right` / `\end`.
    fn seq(&mut self, stop_opt: bool) -> String {
        let mut out = String::new();
        let mut text = String::new();
        while !(self.at_end() || stop_opt && self.peek() == Some(&Tok::CloseOpt)) {
            let bare = matches!(self.peek(), Some(Tok::Sub | Tok::Sup | Tok::Ch('\'')));
            let (base, sign) = if bare { (String::new(), None) } else { self.atom() };
            let scripts = self.scripts();
            let base = match sign {
                Some(c) if scripts.is_plain() => {
                    text.push(c);
                    text.push_str(&scripts.primes);
                    continue;
                }
                Some(c) => {
                    // Un nombre porte son exposant d'un bloc : « 10 » dans 10^{-3}.
                    let head = if c.is_ascii_digit() { text.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.').len() } else { text.len() };
                    text.push(c);
                    r(&text.split_off(head))
                }
                None => base,
            };
            out.push_str(&r(&std::mem::take(&mut text)));
            out.push_str(&scripts.on(base));
        }
        out.push_str(&r(&text));
        out
    }

    /// Primes, indice et exposant collés à ce qui précède.
    fn scripts(&mut self) -> Scripts {
        let mut found = Scripts::default();
        loop {
            if found.sub.is_none() && self.next_if(&Tok::Sub) {
                found.sub = Some(self.group());
            } else if found.sup.is_none() && self.next_if(&Tok::Sup) {
                found.sup = Some(self.group());
            } else if self.next_if(&Tok::Ch('\'')) {
                found.primes.push('′');
            } else {
                return found;
            }
        }
    }

    /// Argument entre accolades (ou un seul élément).
    fn group(&mut self) -> String {
        if self.next_if(&Tok::Open) {
            let s = self.seq(false);
            self.next_if(&Tok::Close);
            s
        } else {
            let (s, c) = self.atom();
            c.map(|c| r(&c.to_string())).unwrap_or(s)
        }
    }

    /// Ce que prend une somme ou une fonction : l'élément suivant, avec son
    /// indice et son exposant.
    fn operand(&mut self) -> String {
        if self.at_end() {
            // Une case vide se verrait.
            return r("\u{200B}");
        }
        let (s, c) = self.atom();
        let mut base = c.map(|c| r(&c.to_string())).unwrap_or(s);
        if let Some(mut c) = c.filter(char::is_ascii_digit) {
            let mut number = String::new();
            loop {
                number.push(c);
                match self.peek() {
                    Some(Tok::Ch(n)) if n.is_ascii_digit() || *n == '.' => c = *n,
                    _ => break,
                }
                self.i += 1;
            }
            base = r(&number);
        }
        self.scripts().on(base)
    }

    /// Une fonction prend ce qui la suit, sauf une parenthèse écrite à la
    /// main, un blanc ou un signe d'opération.
    fn has_operand(&self) -> bool {
        match self.peek() {
            Some(Tok::Open) => true,
            Some(Tok::Ch(c)) => c.is_alphanumeric(),
            Some(Tok::Cmd(c)) => !matches!(c.as_str(), "right" | "end" | "quad" | "qquad") && symbol(c).is_none_or(|s| s.chars().all(char::is_alphabetic)),
            _ => false,
        }
    }

    /// Texte brut d'un argument (`\text{…}`, le nom d'un environnement).
    fn raw_group(&mut self) -> String {
        let mut s = String::new();
        let mut depth = 0usize;
        while let Some(t) = self.next() {
            match t {
                Tok::Open => depth += 1,
                Tok::Close => depth = depth.saturating_sub(1),
                Tok::Ch(c) => s.push(c),
                Tok::Cmd(c) => s.push_str(symbol(&c).unwrap_or(&c)),
                Tok::OpenOpt => s.push('['),
                Tok::CloseOpt => s.push(']'),
                Tok::Sub => s.push('_'),
                Tok::Sup => s.push('^'),
                Tok::Amp => s.push('&'),
                Tok::Row => s.push(' '),
            }
            if depth == 0 {
                break;
            }
        }
        s
    }

    /// Un élément ; un simple caractère est rendu à part pour être fusionné
    /// avec ses voisins dans un même `m:r`.
    fn atom(&mut self) -> (String, Option<char>) {
        match self.next() {
            None => (String::new(), None),
            Some(Tok::Ch(c)) => (String::new(), Some(c)),
            Some(Tok::Open) => {
                let s = self.seq(false);
                self.next_if(&Tok::Close);
                (s, None)
            }
            Some(Tok::OpenOpt) => (String::new(), Some('[')),
            Some(Tok::CloseOpt) => (String::new(), Some(']')),
            Some(Tok::Cmd(c)) => (self.command(&c), None),
            Some(_) => (String::new(), None),
        }
    }

    /// Le délimiteur de `\left` ou de `\right` ; un point n'en montre aucun.
    fn delim(&mut self) -> String {
        match self.next() {
            Some(Tok::Ch('.')) => String::new(),
            Some(Tok::Ch('<')) => "⟨".into(),
            Some(Tok::Ch('>')) => "⟩".into(),
            Some(Tok::Ch(c)) => c.to_string(),
            Some(Tok::OpenOpt) => "[".into(),
            Some(Tok::CloseOpt) => "]".into(),
            Some(Tok::Cmd(c)) => symbol(&c).unwrap_or_default().into(),
            _ => String::new(),
        }
    }

    fn command(&mut self, c: &str) -> String {
        if c == "circ" {
            // En exposant, le signe du degré ; seul, la composition.
            return r("∘");
        }
        if let Some(u) = symbol(c) {
            return r(u);
        }
        if let Some((u, _)) = NARY.iter().find(|(_, cmd)| *cmd == c) {
            let (sub, sup) = self.scripts().split();
            let e = self.operand();
            let hide = |v: &Option<String>, k: &str| if v.is_none() { format!(r#"<m:{k} m:val="1"/>"#) } else { String::new() };
            return format!(
                r#"<m:nary><m:naryPr><m:chr m:val="{u}"/>{}{}</m:naryPr><m:sub>{}</m:sub><m:sup>{}</m:sup><m:e>{e}</m:e></m:nary>"#,
                hide(&sub, "subHide"),
                hide(&sup, "supHide"),
                sub.clone().unwrap_or_default(),
                sup.clone().unwrap_or_default()
            );
        }
        if let Some((u, _)) = ACCENTS.iter().find(|(_, cmd)| *cmd == c) {
            let e = self.group();
            return format!(r#"<m:acc><m:accPr><m:chr m:val="{u}"/></m:accPr><m:e>{e}</m:e></m:acc>"#);
        }
        if FUNCS.contains(&c) {
            let name = dress(&r(c), "", "p");
            let Scripts { primes, mut sub, sup } = self.scripts();
            let name = match sub.take_if(|_| LIMITS.contains(&c)) {
                Some(lim) => format!("<m:limLow><m:e>{name}</m:e><m:lim>{lim}</m:lim></m:limLow>"),
                None => name,
            };
            let name = Scripts { primes, sub, sup }.on(name);
            return if self.has_operand() { format!("<m:func><m:fName>{name}</m:fName><m:e>{}</m:e></m:func>", self.operand()) } else { name };
        }
        if PROSE.contains(&c) {
            return format!(r#"<m:r><m:rPr><m:nor/></m:rPr><m:t xml:space="preserve">{}</m:t></m:r>"#, escape_text(&self.raw_group()));
        }
        if let Some((_, scr, sty)) = ALPHABETS.iter().find(|(name, ..)| *name == c) {
            let e = self.group();
            // Les ensembles de nombres ont leur propre signe.
            let set = |letter: &str| [("N", "ℕ"), ("Z", "ℤ"), ("Q", "ℚ"), ("R", "ℝ"), ("C", "ℂ")].into_iter().find(|(l, _)| r(l) == letter).map(|(_, set)| r(set));
            return set(&e).filter(|_| c == "mathbb").unwrap_or_else(|| dress(&e, scr, sty));
        }
        match c {
            "mathit" => self.group(),
            "boldsymbol" | "bm" => bold(&self.group()),
            "operatorname*" => {
                let name = dress(&self.group(), "", "p");
                if self.next_if(&Tok::Sub) { format!("<m:limLow><m:e>{name}</m:e><m:lim>{}</m:lim></m:limLow>", self.group()) } else { name }
            }
            "frac" | "dfrac" | "tfrac" => {
                let num = self.group();
                let den = self.group();
                format!("<m:f><m:num>{num}</m:num><m:den>{den}</m:den></m:f>")
            }
            "binom" => {
                let over = self.group();
                let under = self.group();
                format!(r#"<m:d><m:e><m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num>{over}</m:num><m:den>{under}</m:den></m:f></m:e></m:d>"#)
            }
            "sqrt" => {
                let mut deg = String::new();
                if self.next_if(&Tok::OpenOpt) {
                    deg = self.seq(true);
                    self.next_if(&Tok::CloseOpt);
                }
                let e = self.group();
                let pr = if deg.is_empty() { r#"<m:radPr><m:degHide m:val="1"/></m:radPr>"# } else { "" };
                format!("<m:rad>{pr}<m:deg>{deg}</m:deg><m:e>{e}</m:e></m:rad>")
            }
            "left" => {
                let beg = self.delim();
                let e = self.seq(false);
                let end = if self.next_if(&Tok::Cmd("right".into())) { self.delim() } else { ")".into() };
                format!(r#"<m:d><m:dPr><m:begChr m:val="{}"/><m:endChr m:val="{}"/></m:dPr><m:e>{e}</m:e></m:d>"#, crate::xml::escape_attr(&beg), crate::xml::escape_attr(&end))
            }
            "overline" | "underline" => {
                let e = self.group();
                format!(r#"<m:bar><m:barPr><m:pos m:val="{}"/></m:barPr><m:e>{e}</m:e></m:bar>"#, if c == "overline" { "top" } else { "bot" })
            }
            "overbrace" | "underbrace" => {
                let e = self.group();
                let over = c == "overbrace";
                let (chr, pos) = if over { ("⏞", "top") } else { ("⏟", "bot") };
                let braced = format!(r#"<m:groupChr><m:groupChrPr><m:chr m:val="{chr}"/><m:pos m:val="{pos}"/></m:groupChrPr><m:e>{e}</m:e></m:groupChr>"#);
                // Ce qu'on écrit au-delà de l'accolade s'y centre.
                let (mark, tag) = if over { (Tok::Sup, "limUpp") } else { (Tok::Sub, "limLow") };
                if self.next_if(&mark) { format!("<m:{tag}><m:e>{braced}</m:e><m:lim>{}</m:lim></m:{tag}>", self.group()) } else { braced }
            }
            "underset" | "overset" | "stackrel" => {
                let lim = self.group();
                let e = self.group();
                let tag = if c == "underset" { "limLow" } else { "limUpp" };
                format!("<m:{tag}><m:e>{e}</m:e><m:lim>{lim}</m:lim></m:{tag}>")
            }
            "quad" => r("\u{2003}"),
            "qquad" => r("\u{2003}\u{2003}"),
            "begin" => self.environment(),
            other => r(&format!("\\{other}")),
        }
    }

    /// Des lignes et leurs cellules, jusqu'au `\end` qui les ferme.
    fn environment(&mut self) -> String {
        let env = self.raw_group();
        let env = env.trim_end_matches('*');
        let lined = matches!(env, "aligned" | "align" | "split" | "gathered" | "gather" | "cases");
        if lined && self.next_if(&Tok::OpenOpt) {
            // `[t]` : la place de l'ensemble sur sa ligne.
            self.seq(true);
            self.next_if(&Tok::CloseOpt);
        }
        let mut rows: Vec<Vec<String>> = vec![vec![]];
        loop {
            let cell = self.seq(false);
            rows.last_mut().unwrap().push(cell);
            match self.next() {
                Some(Tok::Amp) => {}
                Some(Tok::Row) => rows.push(vec![]),
                Some(Tok::Cmd(e)) if e == "end" => {
                    self.raw_group();
                    break;
                }
                None => break,
                _ => {}
            }
        }
        if rows.last().is_some_and(|r| r.len() == 1 && r[0].is_empty()) && rows.len() > 1 {
            rows.pop();
        }
        let fenced = |beg: &str, end: &str, e: String| format!(r#"<m:d><m:dPr><m:begChr m:val="{beg}"/><m:endChr m:val="{end}"/></m:dPr><m:e>{e}</m:e></m:d>"#);
        if lined {
            // Dans l'OMML aussi, « & » aligne les lignes ; une condition se
            // tient à l'écart de sa valeur.
            let gap = r(if env == "cases" { "\u{2003}" } else { "" }) + &r("&");
            let es: String = rows.iter().map(|r| format!("<m:e>{}</m:e>", r.join(&gap))).collect();
            let lines = format!("<m:eqArr>{es}</m:eqArr>");
            return if env == "cases" { fenced("{", "", lines) } else { lines };
        }
        let mrs: String = rows.iter().map(|r| format!("<m:mr>{}</m:mr>", r.iter().map(|c| format!("<m:e>{c}</m:e>")).collect::<String>())).collect();
        let m = format!("<m:m>{mrs}</m:m>");
        match env {
            "pmatrix" => format!("<m:d><m:e>{m}</m:e></m:d>"),
            "bmatrix" => fenced("[", "]", m),
            "vmatrix" => fenced("|", "|", m),
            _ => m,
        }
    }
}

/// OMML d'une équation écrite en LaTeX (`m:oMath`, espace de noms déclaré).
pub fn from_latex(latex: &str) -> String {
    let mut p = Parser { toks: tokenize(latex), i: 0 };
    let mut body = String::new();
    while p.peek().is_some() {
        body.push_str(&p.seq(false));
        // Accolade fermante ou séparateur orphelin : on le passe.
        p.next();
    }
    format!(r#"<m:oMath xmlns:m="{M}">{body}</m:oMath>"#)
}

/// Combien d'arguments prend une commande ; `None` : elle n'a pas
/// d'équivalent dans une équation Word.
fn arity(c: &str) -> Option<usize> {
    if PROSE.contains(&c) || ACCENTS.iter().any(|(_, k)| *k == c) || ALPHABETS.iter().any(|(k, ..)| *k == c) {
        return Some(1);
    }
    let bare = || symbol(c).is_some() || FUNCS.contains(&c) || NARY.iter().any(|(_, k)| *k == c);
    COMMANDS.iter().find(|(k, _)| *k == c).map(|(_, n)| *n).or_else(|| bare().then_some(0))
}

/// Le jeton qui suit l'argument commencé en `i` ; `None` : il n'y en a pas.
fn after_argument(toks: &[Tok], i: usize) -> Option<usize> {
    match toks.get(i)? {
        Tok::Open => {
            let mut depth = 0;
            let close = toks[i..].iter().position(|t| {
                depth += i32::from(*t == Tok::Open) - i32::from(*t == Tok::Close);
                depth == 0
            });
            Some(close.map_or(toks.len(), |k| i + k + 1))
        }
        Tok::Cmd(c) if c == "right" || c == "end" => None,
        Tok::Cmd(c) => (0..arity(c).unwrap_or(0)).try_fold(i + 1, |at, _| after_argument(toks, at)),
        Tok::Ch(_) | Tok::OpenOpt | Tok::CloseOpt => Some(i + 1),
        _ => None,
    }
}

/// Vérifie qu'un LaTeX se convertit fidèlement en équation Word : accolades
/// équilibrées, `\left`/`\right` et environnements appariés, commandes
/// connues, arguments présents. Le message dit quoi corriger.
pub fn check_latex(latex: &str) -> std::result::Result<(), String> {
    if latex.trim().is_empty() {
        return Err("équation vide".into());
    }
    let toks = tokenize(latex);
    let unknown = |c: &str| format!("commande inconnue : \\{c} (sans équivalent dans une équation Word)");
    let (mut depth, mut lefts) = (0i32, 0i32);
    let mut envs: Vec<String> = Vec::new();
    let mut i = 0;
    while i < toks.len() {
        match &toks[i] {
            Tok::Open => depth += 1,
            Tok::Close => {
                depth -= 1;
                if depth < 0 {
                    return Err("une accolade « } » ferme un groupe qui n'est pas ouvert".into());
                }
            }
            Tok::Sub | Tok::Sup => {
                if after_argument(&toks, i + 1).is_none() {
                    return Err("indice ou exposant sans argument (« _ » ou « ^ » seul)".into());
                }
            }
            Tok::Cmd(c) => {
                let c = c.as_str();
                let mut at = i + 1;
                if c == "sqrt" && toks.get(at) == Some(&Tok::OpenOpt) {
                    at = toks[at..].iter().position(|t| *t == Tok::CloseOpt).map_or(at, |k| at + k + 1);
                }
                for _ in 0..arity(c).ok_or_else(|| unknown(c))? {
                    at = after_argument(&toks, at).ok_or_else(|| format!("\\{c} attend un argument"))?;
                }
                match c {
                    "left" => lefts += 1,
                    "right" => {
                        lefts -= 1;
                        if lefts < 0 {
                            return Err("\\right sans \\left".into());
                        }
                    }
                    "begin" | "end" => {
                        let end = after_argument(&toks, at).filter(|_| toks.get(at) == Some(&Tok::Open)).ok_or_else(|| format!("\\{c} attend son environnement entre accolades"))?;
                        let name = Parser { toks: toks[at..end].to_vec(), i: 0 }.raw_group();
                        if !ENVS.contains(&name.trim_end_matches('*')) {
                            return Err(format!("environnement non pris en charge : {name}"));
                        }
                        if c == "begin" {
                            envs.push(name);
                        } else if envs.pop().as_deref() != Some(name.as_str()) {
                            return Err(format!("\\end{{{name}}} sans \\begin{{{name}}}"));
                        }
                        i = end;
                        continue;
                    }
                    _ if PROSE.contains(&c) => {
                        let inside = &toks[i + 1..at];
                        if inside.first() == Some(&Tok::Open) && inside.iter().filter(|t| **t == Tok::Open).count() != inside.iter().filter(|t| **t == Tok::Close).count() {
                            return Err(format!("il manque l'accolade fermante de \\{c}"));
                        }
                        if let Some(c) = inside.iter().find_map(|t| if let Tok::Cmd(c) = t { symbol(c).is_none().then_some(c) } else { None }) {
                            return Err(unknown(c));
                        }
                        i = at;
                        continue;
                    }
                    _ => {}
                }
            }
            _ => {}
        }
        i += 1;
    }
    if depth > 0 {
        return Err("il manque une accolade fermante « } »".into());
    }
    if lefts > 0 {
        return Err("\\left sans \\right".into());
    }
    if let Some(e) = envs.pop() {
        return Err(format!("\\begin{{{e}}} sans \\end{{{e}}}"));
    }
    Ok(())
}

/// [`from_latex`] après [`check_latex`] : refuse plutôt que d'écrire une
/// équation fausse.
pub fn try_from_latex(latex: &str) -> crate::Result<String> {
    check_latex(latex).map_err(|e| crate::DocxError(format!("LaTeX non converti : {e}")))?;
    Ok(from_latex(latex))
}

// ------------------------------------------------- retouche dans le document

/// Équations de premier niveau d'un paragraphe, dans l'ordre de lecture du
/// panneau : celles d'une suppression en suivi ne comptent pas (on ne les
/// retouche plus), ni celles des zones de texte (hors du flux lu).
fn equations_of<'a, 'i>(p: Node<'a, 'i>) -> Vec<Node<'a, 'i>> {
    p.descendants()
        .filter(|n| is_m(*n, "oMath") || is_m(*n, "oMathPara"))
        .filter(|n| {
            let mut up = n.ancestors().skip(1).take_while(|a| *a != p);
            !up.any(|a| {
                is_m(a, "oMath")
                    || is_m(a, "oMathPara")
                    || crate::xml::is_w(a, "del")
                    || crate::xml::is_w(a, "moveFrom")
                    || a.tag_name().name() == "txbxContent"
                    || a.tag_name().name() == "AlternateContent"
            })
        })
        .collect()
}

/// Remplace la `index`-ième équation (depuis 0) du paragraphe par celle
/// écrite en `latex`. En suivi : l'ancienne passe dans un `w:del`, la
/// nouvelle dans un `w:ins`, signés `sig` ; une équation que l'auteur a
/// lui-même ajoutée se réécrit sans nouvelle trace. Rend les suivis créés.
pub fn replace_math(docx: &mut crate::Docx, paragraph: &str, index: usize, latex: &str, tracked: bool, sig: &crate::Signature) -> crate::Result<Vec<u32>> {
    use crate::xml::{escape_attr, is_w, w_attr};
    let omml = try_from_latex(latex)?;
    let (story, src) = docx.story_src(paragraph)?;
    let doc = crate::xml::parse(&src)?;
    crate::xml::require_w_prefix(&doc)?;
    let t = crate::edit::target(&src, &doc, paragraph)?;
    let p = doc.descendants().find(|n| is_w(*n, "p") && n.range() == t.p_range).unwrap();
    let eqs = equations_of(p);
    let Some(node) = eqs.get(index).copied() else {
        return crate::err(format!("équation {} introuvable dans {paragraph} ({} équation(s))", index + 1, eqs.len()));
    };
    let old = &src[node.range()];
    if !old.starts_with("<m:") {
        return crate::err("équation écrite avec un préfixe inhabituel : à corriger dans Word");
    }
    // Équation en display : la nouvelle garde son cadre et ses réglages (alignement).
    let new = if is_m(node, "oMathPara") {
        let pr = child(node, "oMathParaPr").map(|n| &src[n.range()]).unwrap_or("");
        format!(r#"<m:oMathPara xmlns:m="{M}">{pr}{omml}</m:oMathPara>"#)
    } else {
        omml.clone()
    };
    let rev = node.ancestors().skip(1).take_while(|a| *a != p).find(|a| is_w(*a, "ins") || is_w(*a, "moveTo"));
    let attrs = |id: u32| format!(r#"w:id="{id}" w:author="{}" w:date="{}""#, escape_attr(&sig.author), escape_attr(&sig.date));
    let mut changes = Vec::new();
    // En suivi, hors d'un ajout : noté dans l'équation, comme Word (seuls
    // les symboles qui changent sont barrés ou ajoutés).
    if tracked && rev.is_none() {
        let inner = inner_revisions(node);
        if let Some(other) = inner.iter().find(|r| r.author != sig.author) {
            return crate::err(format!("équation déjà retouchée en suivi par {} : accepter ou refuser ce suivi d'abord", other.author));
        }
        if !inner.is_empty() {
            // Sa propre correction se reprend depuis l'équation d'origine :
            // un seul suivi, de l'ancienne à la nouvelle.
            let ids: Vec<u32> = inner.iter().map(|r| r.id).collect();
            drop(doc);
            let mut work = docx.clone();
            crate::review::decide_set(&mut work, &ids, crate::review::Decision::Reject)?;
            let changes = replace_math(&mut work, paragraph, index, latex, tracked, sig)?;
            *docx = work;
            return Ok(changes);
        }
        let target = if is_m(node, "oMathPara") {
            let lines: Vec<_> = node.children().filter(|c| is_m(*c, "oMath")).collect();
            (lines.len() == 1).then(|| lines[0])
        } else {
            Some(node)
        };
        let new_doc = roxmltree::Document::parse(&omml).map_err(|e| crate::DocxError(format!("équation illisible : {e}")))?;
        if let Some(target) = target {
            let start = crate::edit::next_ids(docx, 1)?[0];
            let mut marks = crate::math_track::Marks { author: sig.author.clone(), date: sig.date.clone(), next: start, ids: Vec::new() };
            if let Some(body) = crate::math_track::merge(&src, target, &omml, new_doc.root_element(), &mut marks) {
                // Le préfixe m: peut n'être déclaré que sur l'équation elle-même.
                let text = crate::xml::splice(&src, vec![(target.range(), format!(r#"<m:oMath xmlns:m="{M}">{body}</m:oMath>"#))])?;
                drop(doc);
                docx.set_part(&story.part, text);
                return Ok(marks.ids);
            }
        }
    }
    let out = match rev {
        // Son propre ajout : se réécrit sur place.
        Some(r) if is_w(r, "ins") && w_attr(r, "author") == Some(sig.author.as_str()) => new,
        Some(r) if tracked => {
            let who = w_attr(r, "author").unwrap_or("un autre auteur");
            return crate::err(format!("équation ajoutée ou déplacée en suivi par {who} : accepter ou refuser ce suivi d'abord"));
        }
        _ if !tracked => new,
        _ => {
            let parent = node.parent().filter(|a| is_w(*a, "p") || is_w(*a, "hyperlink") || is_w(*a, "smartTag") || is_w(*a, "customXml"));
            if parent.is_none() {
                return crate::err("équation dans un champ ou un contrôle de contenu : à corriger dans Word, ou sans suivi");
            }
            let ids = crate::edit::next_ids(docx, 2)?;
            changes = ids.clone();
            let gone = old
                .replace("<w:t>", "<w:delText>")
                .replace("<w:t ", "<w:delText ")
                .replace("</w:t>", "</w:delText>")
                .replace("<w:instrText", "<w:delInstrText")
                .replace("</w:instrText>", "</w:delInstrText>");
            format!("<w:del {}>{gone}</w:del><w:ins {}>{new}</w:ins>", attrs(ids[0]), attrs(ids[1]))
        }
    };
    let text = crate::xml::splice(&src, vec![(node.range(), out)])?;
    drop(doc);
    docx.set_part(&story.part, text);
    Ok(changes)
}

/// Une équation insérée : son paragraphe et les suivis posés.
#[derive(Debug, serde::Serialize)]
pub struct Inserted {
    pub paragraph: String,
    pub changes: Vec<u32>,
}

/// Nouvelle équation écrite en `latex`, à la position `at` de `paragraph`
/// ou, `display`, seule et centrée dans un paragraphe neuf qui le suit
/// (`m:oMathPara`, comme Word). En suivi, chaque symbole et chaque
/// structure porte sa marque d'ajout, comme Word les note.
pub fn insert_math(docx: &mut crate::Docx, paragraph: &str, at: usize, latex: &str, display: bool, tracked: bool, sig: &crate::Signature) -> crate::Result<Inserted> {
    let omml = try_from_latex(latex)?;
    let (target, pos) = if display {
        // Comme Entrée en fin de paragraphe : un paragraphe neuf, puis l'équation.
        let model = docx.model()?;
        let Some(p) = model.all_paragraphs().find(|p| p.id == paragraph || p.para_id.as_deref() == Some(paragraph)) else {
            return crate::err(format!("paragraphe {paragraph} introuvable"));
        };
        let (id, end) = (p.id.clone(), p.text.chars().count());
        crate::structure::split(docx, &id, end, tracked, sig)?;
        let local = id.rsplit('.').next().unwrap_or(&id);
        let n: usize = local.trim_start_matches('p').parse().map_err(|_| crate::DocxError(format!("paragraphe {id} : rang illisible")))?;
        (format!("{}p{}", &id[..id.len() - local.len()], n + 1), 0)
    } else {
        (paragraph.to_string(), at)
    };
    let mut changes = write_math(docx, &target, pos, &omml, display, tracked, sig)?;
    if tracked && display {
        let m = docx.model()?;
        changes.extend(m.changes.iter().filter(|c| c.author == sig.author && c.date == sig.date && c.kind == "paragraph-ins").map(|c| c.id));
        changes.sort_unstable();
        changes.dedup();
    }
    Ok(Inserted { paragraph: target, changes })
}

/// Pose l'équation `omml` à la position `at` d'un paragraphe ; `display` :
/// centrée sur sa ligne, dans un paragraphe qui n'a qu'elle.
pub(crate) fn write_math(docx: &mut crate::Docx, paragraph: &str, at: usize, omml: &str, display: bool, tracked: bool, sig: &crate::Signature) -> crate::Result<Vec<u32>> {
    let mut changes = Vec::new();
    let body = if tracked {
        let doc = roxmltree::Document::parse(omml).map_err(|e| crate::DocxError(format!("équation illisible : {e}")))?;
        let start = crate::edit::next_ids(docx, 1)?[0];
        let mut marks = crate::math_track::Marks { author: sig.author.clone(), date: sig.date.clone(), next: start, ids: Vec::new() };
        let inner = crate::math_track::inserted(omml, doc.root_element(), &mut marks);
        changes = marks.ids;
        format!(r#"<m:oMath xmlns:m="{M}">{inner}</m:oMath>"#)
    } else {
        omml.to_string()
    };
    let raw = if display { format!(r#"<m:oMathPara xmlns:m="{M}"><m:oMathParaPr><m:jc m:val="centerGroup"/></m:oMathParaPr>{body}</m:oMathPara>"#) } else { body };
    // Les marques sont dans l'équation : l'insertion elle-même n'en ajoute pas.
    crate::edit::insert_raw(docx, paragraph, at, &raw, false, sig)?;
    Ok(changes)
}

/// Texte affiché d'une équation (positions du panneau) : celui des `m:t`.
pub fn text_of(omml: &str) -> String {
    let doc = match roxmltree::Document::parse(omml) {
        Ok(d) => d,
        Err(_) => return String::new(),
    };
    doc.descendants().filter(|n| is_m(*n, "t")).filter_map(|n| n.text()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn latex_of(omml: &str) -> String {
        let doc = roxmltree::Document::parse(omml).unwrap();
        to_latex(doc.root_element())
    }

    /// Ce qu'on écrit dans un article, sous ses formes courantes.
    const FORMES: &[&str] = &[
        r"\alpha =0,356\rho_{1}+0,130\rho_{2}",
        r"\frac{a+b}{2}",
        r"\frac12",
        r"\sqrt{x^{2}+1}",
        r"\sqrt[3]{x}",
        r"\sum_{i=1}^{n} x_{i}",
        r"\int_{0}^{1} f",
        r"\left( a+b \right)",
        r"\left. x \right|_{0}",
        r"\hat{x}",
        r"\hat{\beta}_{rz}'",
        r"\sin x",
        r"\sin^2\theta+\cos^2\theta",
        r"\log_{10} x_i",
        r"\max_{i}(T_i, 0)",
        r"\mathrm{NDSI}",
        r"\begin{matrix}a & b \\ c & d\end{matrix}",
        r"\begin{aligned} a &= b \\ c &= d \end{aligned}",
        r"\begin{cases} 0 & x<0 \\ 1 & x \ge 0 \end{cases}",
        r"x_{1}^{2}",
        r"\text{W m}^{-2}",
        r"\text{for all } i",
        r"\mathrm{W\,m^{-2}}",
        r"\mathrm{SW}_{\downarrow }",
        r"\mathbf{x}_{rzt}^{\top}\boldsymbol{\beta}",
        r"\mathcal{N}(0,1)\in\mathbb{R}",
        r"\mathbb{E}[x]",
        r"\underbrace{a+b}_{c}",
        r"\operatorname*{argmin}_\theta f",
        r"\binom{n}{k}",
        r"20^{\circ}\mathrm{C}",
        r"3{,}600\times 10^{-3}",
        r"T'_s-T''",
        r"\mathbf a=(a_1,a_2)\,\mathbf R_a",
    ];

    #[test]
    fn aller_retour_des_formes_courantes() {
        for src in FORMES {
            assert_eq!(check_latex(src), Ok(()), "{src}");
            let back = latex_of(&from_latex(src));
            assert_eq!(check_latex(&back), Ok(()), "{src} → {back}");
            assert_eq!(latex_of(&from_latex(&back)), back, "{src}");
        }
        assert_eq!(latex_of(&from_latex(r"\widehat{R}")), r"\hat{R}");
        // Un exposant sans base garde sa place, et Word ne montre pas de case vide.
        assert_eq!(latex_of(&from_latex(r"^{-2}")), r"{}^{-2}");
        assert_eq!(from_latex(r"{}^{-2}"), from_latex(r"^{-2}"));
        assert!(from_latex(r"^{-2}").contains("<m:e><m:r><m:t>\u{200B}</m:t></m:r></m:e>"));
        assert_eq!(text_of(&from_latex(r"\alpha=0,3")), "α=0,3");
    }

    #[test]
    fn ce_qui_se_lit_reste_du_latex_ordinaire() {
        for (src, read) in [
            (r"\frac{a}{b}", r"\frac{a}{b}"),
            (r"\rho_1", r"\rho_{1}"),
            (r"\sin x", r"\sin x"),
            (r"\log_{10} x_i", r"\log_{10} x_{i}"),
            (r"\max_{i}(T_i, 0)", r"\max_{i}(T_{i},0)"),
            (r"\mathrm{W\,m^{-2}}", r"\mathrm{W}\,\mathrm{m}^{-2}"),
            (r"\text{if } x", r"\text{if }x"),
            (r"\mathbf{x}_{rzt}^\top", r"\mathbf{x}_{rzt}^{\top}"),
            (r"\boldsymbol{\Sigma}_{rt}", r"\boldsymbol{\Sigma}_{rt}"),
            (r"T'_s", r"T'_{s}"),
            (r"a - b", r"a-b"),
            (r"10^{-3}", r"10^{-3}"),
            (r"20^\circ", r"20^{\circ}"),
            (r"\begin{aligned} a &= b \\[2pt] c &= d \end{aligned}", r"\begin{aligned}a&=b \\ c&=d\end{aligned}"),
        ] {
            assert_eq!(latex_of(&from_latex(src)), read, "{src}");
        }
    }

    #[test]
    fn un_symbole_garde_son_alphabet() {
        let run = |look: &str, text: &str| format!("<m:r><m:rPr>{look}</m:rPr><m:t>{text}</m:t></m:r>");
        for (src, look, text) in [
            (r"\mathrm{ice}", r#"<m:sty m:val="p"/>"#, "ice"),
            (r"\mathbf{x}", r#"<m:sty m:val="b"/>"#, "x"),
            (r"\mathbf x", r#"<m:sty m:val="b"/>"#, "x"),
            (r"\boldsymbol{\tau}", r#"<m:sty m:val="bi"/>"#, "τ"),
            (r"\mathcal{N}", r#"<m:scr m:val="script"/><m:sty m:val="p"/>"#, "N"),
        ] {
            assert!(from_latex(src).contains(&run(look, text)), "{src} → {}", from_latex(src));
        }
        // Le gras d'une unité droite reste droit.
        assert!(from_latex(r"\boldsymbol{\mathrm{x}}").contains(&run(r#"<m:sty m:val="b"/>"#, "x")));
    }

    #[test]
    fn un_indice_revient_a_ce_qu_il_touche() {
        // Le n-ième terme d'une somme, la base d'un logarithme, un nombre entier.
        assert!(from_latex(r"\sum_{i} x_i").contains("<m:e><m:sSub><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub></m:sSub></m:e></m:nary>"));
        assert!(from_latex(r"\sum\limits_{i} x").contains(r#"<m:sub><m:r><m:t>i</m:t></m:r></m:sub>"#));
        assert!(from_latex(r"\log_{10} x").contains("<m:sub><m:r><m:t>10</m:t></m:r></m:sub></m:sSub></m:fName>"));
        assert!(from_latex(r"\max_{i} x").contains("<m:fName><m:limLow>"));
        assert!(from_latex(r"2 \times 10^{-3}").contains("<m:sSup><m:e><m:r><m:t>10</m:t></m:r></m:e><m:sup><m:r><m:t>−3</m:t></m:r></m:sup></m:sSup>"));
    }

    #[test]
    fn un_latex_mal_forme_est_refuse() {
        for (src, why) in [
            (r"\foo{x}", "commande inconnue : \\foo"),
            (r"\text{\foo}", "commande inconnue : \\foo"),
            (r"\frac{a}", "\\frac attend un argument"),
            (r"\mathbf", "\\mathbf attend un argument"),
            (r"x_", "indice ou exposant sans argument"),
            (r"{a", "accolade fermante"),
            (r"\text{a", "accolade fermante de \\text"),
            (r"a}", "ferme un groupe"),
            (r"\left( a", "\\left sans \\right"),
            (r"\begin{aligned} a", "\\begin{aligned} sans"),
            (r"\begin{array}{c} a \end{array}", "environnement non pris en charge : array"),
        ] {
            assert!(check_latex(src).is_err_and(|e| e.contains(why)), "{src} : {:?}", check_latex(src));
        }
    }

    #[test]
    fn une_equation_de_pandoc_se_lit() {
        for (omml, read) in [
            // Le trait de la moyenne est un autre signe que celui de Word.
            (r#"<m:acc><m:accPr><m:chr m:val="‾"/></m:accPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc>"#, r"\bar{x}"),
            (r#"<m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>μ</m:t></m:r><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>g</m:t></m:r>"#, r"\mu \mathrm{g}"),
            (r#"<m:sSup><m:e><m:r><m:t>20</m:t></m:r></m:e><m:sup><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>∘</m:t></m:r></m:sup></m:sSup>"#, r"20^{\circ}"),
            (r#"<m:r><m:t>T</m:t></m:r><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>′=</m:t></m:r>"#, r"T'="),
            (r#"<m:func><m:fName><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>sin</m:t></m:r></m:fName><m:e><m:r><m:t>x+y</m:t></m:r></m:e></m:func>"#, r"\sin {x+y}"),
            (r#"<m:eqArr><m:e><m:r><m:t>a&amp;=b</m:t></m:r></m:e><m:e><m:r><m:t>c&amp;=d</m:t></m:r></m:e></m:eqArr>"#, r"\begin{aligned}a&=b \\ c&=d\end{aligned}"),
        ] {
            assert_eq!(latex_of(&format!(r#"<m:oMath xmlns:m="{M}">{omml}</m:oMath>"#)), read);
        }
    }

    #[test]
    fn equation_de_word() {
        let omml = format!(r#"<m:oMath xmlns:m="{M}"><m:r><m:t>α=0,356</m:t></m:r><m:sSub><m:e><m:r><m:t>ρ</m:t></m:r></m:e><m:sub><m:r><m:t>1</m:t></m:r></m:sub></m:sSub></m:oMath>"#);
        assert_eq!(latex_of(&omml), r"\alpha =0,356\rho_{1}");
    }
}
