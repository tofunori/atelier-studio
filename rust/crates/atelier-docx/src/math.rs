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

use crate::field::Codes;
use crate::xml::{M, escape_text};
use roxmltree::Node;

/// Lettres grecques et symboles : Unicode (OMML) ↔ commande LaTeX.
const SYMBOLS: &[(&str, &str)] = &[
    ("α", "alpha"), ("β", "beta"), ("γ", "gamma"), ("δ", "delta"), ("ε", "varepsilon"), ("ϵ", "epsilon"),
    ("ζ", "zeta"), ("η", "eta"), ("θ", "theta"), ("ϑ", "vartheta"), ("ι", "iota"), ("κ", "kappa"),
    ("λ", "lambda"), ("μ", "mu"), ("ν", "nu"), ("ξ", "xi"), ("π", "pi"), ("ρ", "rho"), ("σ", "sigma"),
    ("τ", "tau"), ("υ", "upsilon"), ("φ", "varphi"), ("ϕ", "phi"), ("χ", "chi"), ("ψ", "psi"), ("ω", "omega"),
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
    "displaystyle", "textstyle", "scriptstyle", "scriptscriptstyle", "mathstrut", "middle",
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
    ("left", 0), ("right", 0), ("quad", 0), ("qquad", 0), ("begin", 0), ("end", 0), ("limits", 0), ("nolimits", 0),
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
        '\u{2006}' | '\u{2009}' => "\\,".into(),
        '\u{205F}' => "\\:".into(),
        '\u{2004}' | '\u{2005}' => "\\;".into(),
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
pub(crate) struct Face {
    sty: String,
    scr: String,
    prose: bool,
}

/// Ce que tient un run dans la version lue. Word 365 pose ses marques entre le
/// run et son contenu (`m:r > w:ins > m:rPr, m:t`) : on regarde au travers.
fn held<'a, 'i>(run: Node<'a, 'i>) -> Vec<Node<'a, 'i>> {
    run.children()
        .filter(|c| c.is_element() && !gone(*c, view()))
        .flat_map(|c| if rev_name(c).is_some() { held(c) } else { vec![c] })
        .collect()
}

fn face(run: Node) -> Face {
    let pr = held(run).into_iter().find(|c| is_m(*c, "rPr"));
    Face { sty: val(pr, "sty").unwrap_or_default(), scr: val(pr, "scr").unwrap_or_default(), prose: pr.is_some_and(|p| child(p, "nor").is_some()) }
}

fn text_in(run: Node, codes: &mut Codes) -> String {
    held(run).into_iter().filter(|c| !codes.hide(*c) && is_m(*c, "t")).filter_map(|c| c.text()).collect()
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

/// Une base, son indice, son exposant ; des primes se collent à la base, ou à
/// l'exposant qui les suit : `T'_{s}`, `T_{s}'^{2}`.
fn scripted_latex(base: &str, sub: Option<&str>, sup: Option<&str>) -> String {
    let base = atom(base);
    let sub = sub.map(|sub| format!("_{{{sub}}}")).unwrap_or_default();
    let Some(sup) = sup else { return base + &sub };
    let (primes, sup) = sup.split_at(sup.len() - sup.trim_start_matches('\'').len());
    if sup.is_empty() && !primes.is_empty() {
        return base + primes + &sub;
    }
    // Un « ° » mis en exposant n'y monte qu'une fois.
    let sup = if sup == "^{\\circ}" { "\\circ" } else { sup };
    format!("{base}{sub}{primes}^{{{sup}}}")
}

fn arg(n: Option<Node>) -> String {
    n.map(seq).unwrap_or_default().trim().to_string()
}

/// `out` finit par le nom d'une commande.
fn ends_with_command(out: &str) -> bool {
    let head = out.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    head.len() < out.len() && head.ends_with('\\')
}

/// Ce qui se suit dans une équation, ou dans un de ses arguments.
#[derive(Clone)]
pub(crate) enum Item<'a, 'i> {
    /// Les signes d'un run.
    Signs(Node<'a, 'i>, Face, String),
    /// Une structure : une fraction, des parenthèses…
    Elem(Node<'a, 'i>),
}

/// Ce que tient `n` dans la version lue. Un suivi (Word l'écrit autour des `m:r`) se
/// lit comme le reste ; le code d'un champ ne se lit pas.
pub(crate) fn items<'a, 'i>(n: Node<'a, 'i>) -> Vec<Item<'a, 'i>> {
    fn read<'a, 'i>(n: Node<'a, 'i>, codes: &mut Codes, out: &mut Vec<Item<'a, 'i>>) {
        for c in n.children().filter(|c| c.is_element() && !gone(*c, view())) {
            if rev_name(c).is_some() {
                read(c, codes, out);
            } else if is_m(c, "r") {
                // Vide : un saut de ligne, une borne de champ, ou un signe que cette
                // version n'a pas.
                let text = text_in(c, codes);
                if !text.is_empty() {
                    out.push(Item::Signs(c, face(c), text));
                }
            } else if !codes.hide(c) {
                out.push(Item::Elem(c));
            }
        }
    }
    let mut out = Vec::new();
    read(n, &mut Codes::default(), &mut out);
    out
}

fn seq(n: Node) -> String {
    line(&items(n))
}

fn line(items: &[Item]) -> String {
    let mut out = String::new();
    let mut items = items.iter().peekable();
    while let Some(item) = items.next() {
        let s = match item {
            Item::Elem(n) => elem(*n),
            Item::Signs(_, face, text) => {
                // Les signes de même dessin qui se suivent, d'un run à l'autre.
                let mut row = text.clone();
                while let Some(Item::Signs(.., more)) = items.next_if(|x| matches!(x, Item::Signs(_, f, _) if f == face)) {
                    row.push_str(more);
                }
                signs(face, &row)
            }
        };
        // Deux commandes collées : garder l'espace qui les sépare.
        if s.starts_with(|c: char| c.is_ascii_alphabetic()) && ends_with_command(&out) {
            out.push(' ');
        }
        out.push_str(&s);
    }
    out
}

/// Une rangée d'équation numérotée : ce qu'elle dit, et son numéro.
pub(crate) struct Row<'a, 'i> {
    pub body: Vec<Item<'a, 'i>>,
    pub number: Vec<Item<'a, 'i>>,
}

/// Les rangées d'une équation que Word numérote contre la marge : un tableau étalé
/// (`m:maxDist`) où un « # » précède le numéro. `None` : ce n'en est pas une.
pub(crate) fn numbered_rows<'a, 'i>(array: Node<'a, 'i>) -> Option<Vec<Row<'a, 'i>>> {
    let wide = val(child(array, "eqArrPr"), "maxDist").is_some_and(|v| v != "0" && v != "off" && v != "false");
    if !is_m(array, "eqArr") || !wide {
        return None;
    }
    let split = |e: Node<'a, 'i>| {
        let mut body = items(e);
        let Some((k, cut)) = body.iter().enumerate().rev().find_map(|(k, x)| match x {
            Item::Signs(.., text) => text.rfind('#').map(|cut| (k, cut)),
            Item::Elem(_) => None,
        }) else {
            return Row { body, number: Vec::new() };
        };
        let mut number = body.split_off(k + 1);
        if let Some(Item::Signs(run, face, text)) = body.pop() {
            if cut + 1 < text.len() {
                number.insert(0, Item::Signs(run, face.clone(), text[cut + 1..].to_string()));
            }
            if cut > 0 {
                body.push(Item::Signs(run, face, text[..cut].to_string()));
            }
        }
        Row { body, number }
    };
    let rows: Vec<Row> = array.children().filter(|c| is_m(*c, "e")).map(split).collect();
    rows.iter().any(|r| !r.number.is_empty()).then_some(rows)
}

/// Les lignes que réunit une équation numérotée d'un seul numéro : sans elles, le
/// tableau qui les tient n'aurait rien à aligner.
pub(crate) fn gathered<'a, 'i>(body: &[Item<'a, 'i>]) -> Option<Vec<Node<'a, 'i>>> {
    let [Item::Elem(array)] = body else { return None };
    let aligned = |e: Node| items(e).iter().any(|x| matches!(x, Item::Signs(.., t) if t.contains('&')));
    let rows: Vec<Node> = array.children().filter(|c| is_m(*c, "e")).collect();
    (is_m(*array, "eqArr") && numbered_rows(*array).is_none() && !rows.iter().any(|e| aligned(*e))).then_some(rows)
}

/// Une équation numérotée, sans son numéro si elle n'en a qu'un.
fn rows_to_latex(rows: &[Row]) -> String {
    let align = |s: String, sign: &str| s.replace("\\&", sign);
    match rows {
        [one] => match gathered(&one.body) {
            Some(lines) => lines.into_iter().map(seq).collect::<Vec<_>>().join(" \\\\ "),
            None => align(line(&one.body), ""),
        },
        _ => {
            let row = |r: &Row| {
                let number = said(&r.number);
                let bare = number.strip_prefix('(').and_then(|n| n.strip_suffix(')'));
                let tag = match bare {
                    _ if number.is_empty() => String::new(),
                    Some(n) => format!("\\tag{{{n}}}"),
                    None => format!("\\tag*{{{number}}}"),
                };
                align(line(&r.body), "&") + &tag
            };
            format!("\\begin{{align}}{}\\end{{align}}", rows.iter().map(row).collect::<Vec<_>>().join(" \\\\ "))
        }
    }
}

/// Le texte d'une suite, ses parenthèses comprises : « (2.3) ».
pub(crate) fn said(items: &[Item]) -> String {
    let one = |x: &Item| match x {
        Item::Signs(.., text) => text.clone(),
        Item::Elem(d) if is_m(*d, "d") => {
            let (open, close) = delimiters(*d);
            let inside: Vec<String> = d.children().filter(|c| is_m(*c, "e")).map(|e| said(&self::items(e))).collect();
            format!("{open}{}{close}", inside.join("|"))
        }
        Item::Elem(n) => plain(*n),
    };
    items.iter().map(one).collect()
}

/// Les deux signes d'une paire de parenthèses.
pub(crate) fn delimiters(d: Node) -> (String, String) {
    let pr = child(d, "dPr");
    (val(pr, "begChr").unwrap_or_else(|| "(".into()), val(pr, "endChr").unwrap_or_else(|| ")".into()))
}

fn elem(n: Node) -> String {
    if n.tag_name().namespace() != Some(M) {
        // w:r dans une équation (texte ordinaire), suivis : on lit le texte.
        return n.descendants().filter(|d| d.tag_name().name() == "t").filter_map(|d| d.text()).collect::<String>();
    }
    let part = |name: &str| arg(child(n, name));
    match n.tag_name().name() {
        "r" => signs(&face(n), &text_in(n, &mut Codes::default())),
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
            let (beg, end) = delimiters(n);
            let sep = val(child(n, "dPr"), "sepChr").unwrap_or_else(|| "|".into());
            if let Some((over, under)) = choice(n).filter(|_| beg == "(" && end == ")") {
                return format!("\\binom{{{over}}}{{{under}}}");
            }
            if let Some(lines) = conditions(n).filter(|_| beg == "{" && end.is_empty()) {
                return format!("\\begin{{cases}}{}\\end{{cases}}", lines.join(" \\\\ "));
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
            // Leur place, quand ce n'est pas celle que LaTeX leur donne.
            match val(pr, "limLoc").as_deref() {
                Some("undOvr") if s.ends_with("int") => s.push_str("\\limits"),
                Some("subSup") if !s.ends_with("int") => s.push_str("\\nolimits"),
                _ => {}
            }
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
            let name = match name.strip_prefix("\\mathrm{") {
                Some(rest) => format!("\\operatorname{{{rest}"),
                None if name.starts_with('\\') => name,
                None => format!("\\operatorname{{{name}}}"),
            };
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
            } else if let Some(name) = e.strip_prefix("\\mathrm{").and_then(|e| e.strip_suffix('}')).filter(|n| under && n.chars().all(char::is_alphabetic)) {
                format!("\\operatorname*{{{name}}}_{{{lim}}}")
            } else {
                format!("\\{}{{{lim}}}{{{e}}}", if under { "underset" } else { "overset" })
            }
        }
        "m" => {
            let rows: Vec<String> = n.children().filter(|c| is_m(*c, "mr")).map(|r| r.children().filter(|c| is_m(*c, "e")).map(seq).collect::<Vec<_>>().join(" & ")).collect();
            format!("\\begin{{matrix}}{}\\end{{matrix}}", rows.join(" \\\\ "))
        }
        "eqArr" => {
            if let Some(rows) = n.parent().and_then(array_of).filter(|a| *a == n).and_then(numbered_rows) {
                return rows_to_latex(&rows);
            }
            // « & » marque l'alignement des lignes, comme en LaTeX ; sans lui, elles se centrent.
            let rows: Vec<String> = n.children().filter(|c| is_m(*c, "e")).map(|e| seq(e).replace("\\&", "&")).collect();
            let env = if rows.iter().any(|r| r.contains('&')) { "aligned" } else { "gathered" };
            format!("\\begin{{{env}}}{}\\end{{{env}}}", rows.join(" \\\\ "))
        }
        "oMath" | "e" | "box" | "borderBox" | "phant" | "num" | "den" | "sub" | "sup" | "deg" | "lim" | "fName" => seq(n),
        "oMathPara" => n.children().filter(|c| is_m(*c, "oMath")).map(seq).collect::<Vec<_>>().join(" \\\\ "),
        // Propriétés et marques sans contenu affiché.
        _ => String::new(),
    }
}

/// Ce qui est seul entre des parenthèses, si c'est un `m:name`.
fn alone_in<'a, 'i>(d: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    let mut parts = d.children().filter(|c| is_m(*c, "e"));
    let (e, None) = (parts.next()?, parts.next()) else { return None };
    let mut inside = e.children().filter(|c| c.is_element() && !is_m(*c, "ctrlPr"));
    let (only, None) = (inside.next()?, inside.next()) else { return None };
    is_m(only, name).then_some(only)
}

/// Le dessus et le dessous d'une fraction sans barre, seule entre ses
/// parenthèses : un coefficient binomial.
fn choice(d: Node) -> Option<(String, String)> {
    let f = alone_in(d, "f").filter(|f| val(child(*f, "fPr"), "type").as_deref() == Some("noBar"))?;
    Some((arg(child(f, "num")), arg(child(f, "den"))))
}

/// Les lignes que tient une accolade ouvrante seule : une valeur, sa condition.
fn conditions(d: Node) -> Option<Vec<String>> {
    alone_in(d, "eqArr")?.children().filter(|c| is_m(*c, "e")).map(|e| {
        let line = seq(e);
        let cells: Vec<&str> = line.split("\\&").map(|c| c.trim().trim_end_matches("\\quad").trim_end()).collect();
        (cells.len() < 3).then(|| cells.join(" & "))
    }).collect()
}

/// Version d'une équation qui porte des suivis : telle qu'elle est
/// maintenant (ajouts compris, suppressions écartées), telle qu'elle était, ou avec
/// tout ce qu'elle porte.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum View {
    Now,
    Before,
    Both,
}

thread_local! {
    static VIEW: std::cell::Cell<View> = const { std::cell::Cell::new(View::Now) };
}

fn view() -> View {
    VIEW.with(|v| v.get())
}

/// Lit dans la version `v`.
pub(crate) fn seen<T>(v: View, read: impl FnOnce() -> T) -> T {
    let before = VIEW.with(|c| c.replace(v));
    let out = read();
    VIEW.with(|c| c.set(before));
    out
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
        View::Both => false,
    };
    rev_name(n).is_some_and(hidden) || struct_mark(n).and_then(rev_name).is_some_and(hidden)
}

/// LaTeX d'une équation dans la version `v` (voir [`View`]).
pub fn to_latex_view(n: Node, v: View) -> String {
    seen(v, || to_latex(n))
}

/// Texte affiché d'une équation dans la version `v` : ses signes l'un après l'autre
/// et, si elle en a un, son numéro : « E=mc2 (1) ».
pub fn text_view(n: Node, v: View) -> String {
    seen(v, || array_of(n).and_then(numbered_rows).map_or_else(|| plain(n), |rows| spoken(&rows)))
}

/// Le texte de rangées numérotées : « E=mc2 (1) ».
fn spoken(rows: &[Row]) -> String {
    let flat = |x: &Item| match x {
        Item::Signs(.., text) => text.clone(),
        Item::Elem(n) => plain(*n),
    };
    let parts = rows.iter().flat_map(|row| [row.body.iter().map(flat).collect::<String>(), said(&row.number)]);
    parts.filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Les signes que tient `n` dans la version lue.
fn plain(n: Node) -> String {
    let mut codes = Codes::default();
    let kept = |t: &Node| !t.ancestors().skip(1).take_while(|a| *a != n).any(|a| gone(a, view()));
    n.descendants().filter(|t| !codes.hide(*t) && is_m(*t, "t") && kept(t)).filter_map(|t| t.text()).collect()
}

/// Le tableau qui tient toute une équation.
pub(crate) fn array_of<'a, 'i>(eq: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let only = |n: Node<'a, 'i>| {
        let mut inside = n.children().filter(|c| c.tag_name().namespace() == Some(M) && !c.tag_name().name().ends_with("Pr"));
        inside.next().filter(|_| inside.next().is_none())
    };
    let line = if is_m(eq, "oMathPara") { only(eq)? } else { eq };
    only(line).filter(|a| is_m(*a, "eqArr"))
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

pub(crate) fn is_equation(n: Node) -> bool {
    is_m(n, "oMath") || is_m(n, "oMathPara")
}

/// Une équation que `author` a ajoutée, encore en suivi : tous ses signes
/// portent sa marque, et il n'y avait rien avant elle.
pub(crate) fn added_by(eq: Node, author: &str) -> bool {
    let revs = inner_revisions(eq);
    !revs.is_empty() && revs.iter().all(|r| r.author == author) && text_view(eq, View::Before).is_empty()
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
                    Some(':') => Tok::Ch('\u{205F}'),
                    Some(';') => Tok::Ch('\u{2005}'),
                    Some(' ') => Tok::Ch(if prose > 0 { ' ' } else { '\u{a0}' }),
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
            } else if self.bounds().is_some() {
                self.i += 1;
            } else {
                return found;
            }
        }
    }

    /// Où `\limits` et `\nolimits` mettent les bornes d'une somme.
    fn bounds(&self) -> Option<&'static str> {
        match self.peek() {
            Some(Tok::Cmd(c)) if c == "limits" => Some("undOvr"),
            Some(Tok::Cmd(c)) if c == "nolimits" => Some("subSup"),
            _ => None,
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
            let bounds = self.bounds().map(|at| format!(r#"<m:limLoc m:val="{at}"/>"#)).unwrap_or_default();
            let (sub, sup) = self.scripts().split();
            let e = self.operand();
            let hide = |v: &Option<String>, k: &str| if v.is_none() { format!(r#"<m:{k} m:val="1"/>"#) } else { String::new() };
            return format!(
                r#"<m:nary><m:naryPr><m:chr m:val="{u}"/>{bounds}{}{}</m:naryPr><m:sub>{}</m:sub><m:sup>{}</m:sup><m:e>{e}</m:e></m:nary>"#,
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
        let named = c.starts_with("operatorname");
        if named || FUNCS.contains(&c) {
            let name = dress(&if named { self.group() } else { r(c) }, "", "p");
            let Scripts { primes, mut sub, sup } = self.scripts();
            let name = match sub.take_if(|_| c.ends_with('*') || LIMITS.contains(&c)) {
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
            "limits" | "nolimits" => String::new(),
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
    alone(&lines(latex).concat())
}

fn alone(body: &str) -> String {
    format!(r#"<m:oMath xmlns:m="{M}">{body}</m:oMath>"#)
}

/// L'intérieur de chacune des lignes d'une équation, que sépare un `\\` hors
/// de tout environnement.
fn lines(latex: &str) -> Vec<String> {
    let mut p = Parser { toks: tokenize(latex), i: 0 };
    let mut out = vec![String::new()];
    while p.peek().is_some() {
        out.last_mut().expect("une ligne").push_str(&p.seq(false));
        // Accolade fermante ou séparateur orphelin : on le passe.
        if p.next() == Some(Tok::Row) {
            out.push(String::new());
        }
    }
    out.retain(|l| !l.is_empty());
    out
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

/// Ce que dit chaque ligne d'une équation écrite en LaTeX, en OMML : refuse plutôt
/// que d'en écrire une fausse.
pub(crate) fn lines_from_latex(latex: &str) -> crate::Result<Vec<String>> {
    let wrong = |e: String| crate::DocxError(format!("LaTeX non converti : {e}"));
    check_latex(latex).map_err(wrong)?;
    let out = lines(latex);
    if out.iter().all(|l| text_of(&alone(l)).is_empty()) {
        return Err(wrong("équation vide".into()));
    }
    Ok(out)
}

/// Texte affiché d'une équation (positions du panneau).
pub fn text_of(omml: &str) -> String {
    roxmltree::Document::parse(omml).map(|d| text_view(d.root_element(), View::Now)).unwrap_or_default()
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
            (r"\begin{gathered} a \\ b \end{gathered}", r"\begin{gathered}a \\ b\end{gathered}"),
            (r"\begin{cases} 0 & x<0 \\ 1 & x \ge 0 \end{cases}", r"\begin{cases}0 & x<0 \\ 1 & x\geq 0\end{cases}"),
            (r"T'_s^2", r"T_{s}'^{2}"),
            (r"a\,b\:c\;d\ e", r"a\,b\:c\;d~e"),
            (r"\operatorname*{argmin}_\theta f", r"\operatorname*{argmin}_{\theta} f"),
            // Des bornes ne disent leur place que si ce n'est pas celle de LaTeX.
            (r"\sum\limits_{i} x", r"\sum_{i} x"),
            (r"\sum\nolimits_{i} x", r"\sum\nolimits_{i} x"),
            (r"\int\limits_0^1 f", r"\int\limits_{0}^{1} f"),
            // Les lettres grecques sont celles que LaTeX imprime.
            (r"\varepsilon\phi", r"\varepsilon \phi"),
        ] {
            assert_eq!(latex_of(&from_latex(src)), read, "{src}");
        }
    }

    /// Le panneau écrit les équations avec les mêmes tables (docx_math.ts) : une
    /// seule fixture les tient toutes deux.
    #[test]
    fn le_panneau_ecrit_le_latex_que_la_base_lit() {
        let shared: serde_json::Value = serde_json::from_str(include_str!("../tests/fixtures/equations.json")).unwrap();
        let signs = shared["signes"].as_object().unwrap();
        for (name, sign) in signs {
            assert_eq!(symbol(name), sign.as_str(), "\\{name}");
        }
        // « \circ » seul se lit de deux façons, un degré ou un rond.
        let known: Vec<&str> = SYMBOLS.iter().chain(ALIASES).map(|(_, c)| *c).filter(|c| *c != "circ" && !c.contains('{')).collect();
        assert_eq!(known.iter().filter(|c| !signs.contains_key(**c)).collect::<Vec<_>>(), Vec::<&&str>::new());

        let commands: Vec<&str> = shared["commandes"].as_array().unwrap().iter().filter_map(|c| c.as_str()).collect();
        assert_eq!(commands.iter().filter(|c| arity(c).is_none() && !IGNORED.contains(c)).collect::<Vec<_>>(), Vec::<&&str>::new());
        let ours = NARY.iter().chain(ACCENTS).map(|(_, c)| *c).chain(PROSE.iter().chain(FUNCS).chain(IGNORED).copied()).chain(ALPHABETS.iter().map(|(c, ..)| *c));
        assert_eq!(ours.filter(|c| !commands.contains(c)).collect::<Vec<_>>(), Vec::<&str>::new());

        let read = |latex: &str| lines_from_latex(latex).unwrap().iter().map(|l| latex_of(&alone(l))).collect::<Vec<_>>();
        for pair in shared["formes"].as_array().unwrap() {
            let (typed, page) = (pair[0].as_str().unwrap(), pair[1].as_str().unwrap());
            check_latex(page).unwrap_or_else(|e| panic!("{page} : {e}"));
            assert_eq!(read(page), read(typed), "{typed}");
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
        assert!(from_latex(r"\operatorname*{argmin}_{i} x").contains("<m:fName><m:limLow>"));
        assert_eq!(text_of(&from_latex(r"\varepsilon\epsilon\varphi\phi")), "εϵφϕ");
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
