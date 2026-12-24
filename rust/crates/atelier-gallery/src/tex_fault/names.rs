//! Noms que LaTeX connaît, et le plus proche d'un nom mal tapé.

use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    sync::LazyLock,
};

/// Commandes de texte, sans paquet.
const TEXT: &str = "textbf textit texttt textsc textsf textrm textsl textup textmd textnormal textsuperscript \
textsubscript emph underline uppercase lowercase MakeUppercase MakeLowercase bfseries itshape ttfamily sffamily rmfamily \
scshape slshape upshape mdseries normalfont tiny scriptsize footnotesize small normalsize large Large LARGE huge Huge \
centering raggedright raggedleft noindent indent par newline linebreak nolinebreak pagebreak nopagebreak newpage clearpage \
cleardoublepage hspace vspace hfill vfill hrule vrule rule quad qquad thinspace enspace smallskip medskip bigskip footnote footnotemark \
footnotetext marginpar label ref pageref cite nocite bibliography bibliographystyle bibitem part chapter section \
subsection subsubsection paragraph subparagraph appendix tableofcontents listoffigures listoftables title author date \
thanks maketitle and today input include includeonly documentclass usepackage RequirePackage newcommand renewcommand \
providecommand newenvironment renewenvironment newtheorem newcounter setcounter addtocounter stepcounter refstepcounter \
value arabic roman Roman alph Alph fnsymbol setlength addtolength newlength settowidth begin end item caption hline cline \
multicolumn verb pagestyle thispagestyle pagenumbering markboth markright parbox mbox makebox fbox framebox raisebox \
savebox usebox newsavebox onecolumn twocolumn textwidth linewidth columnwidth textheight paperwidth paperheight \
topmargin oddsidemargin parindent parskip baselineskip baselinestretch arraystretch tabcolsep itemsep LaTeX TeX ldots dots \
textbackslash textasciitilde textasciicircum textbar textless textgreater textendash textemdash textquoteleft \
textquoteright textquotedblleft textquotedblright textdegree textregistered texttrademark copyright pounds dag ddag \
protect phantom hphantom vphantom strut smash ignorespaces relax makeatletter makeatother flushbottom raggedbottom \
frontmatter mainmatter backmatter addcontentsline selectfont fontsize sloppy AtBeginDocument ensuremath \
guillemotleft guillemotright";

/// Commandes qui n'ont de sens que dans une formule.
const MATH: &str = "alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi varpi rho \
varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega frac \
sqrt sum prod int oint lim sup inf max min log ln exp sin cos tan arcsin arccos arctan sinh cosh tanh det dim ker gcd arg \
deg cdot cdots vdots ddots times div pm mp leq geq le ge neq ne approx equiv sim simeq cong propto ll gg subset supset \
subseteq supseteq in notin ni cup cap setminus emptyset infty partial nabla forall exists neg land lor to rightarrow \
leftarrow Rightarrow Leftarrow leftrightarrow Leftrightarrow longrightarrow Longrightarrow longleftarrow mapsto uparrow \
downarrow hat bar tilde vec dot ddot overline widehat widetilde overbrace underbrace overrightarrow left right big Big bigg \
Bigg bigl bigr Bigl Bigr biggl biggr Biggl Biggr langle rangle lfloor rfloor lceil rceil mid parallel perp angle triangle star ast circ \
bullet oplus otimes mathrm mathbf mathit mathcal mathsf mathtt mathnormal displaystyle textstyle scriptstyle limits \
nolimits stackrel choose over prime ell hbar Re Im wp aleph dagger ddagger backslash lvert rvert lVert rVert Vert vert \
bigcup bigcap bigoplus nonumber colon";

/// Commandes des paquets courants : `paquet nom nom…`.
const PACKAGES: &[&str] = &[
    "amsmath text dfrac tfrac cfrac binom dbinom tbinom intertext eqref tag notag numberwithin DeclareMathOperator \
     operatorname boldsymbol overset underset sideset substack iint iiint idotsint dotsc dotsb dotsm dotsi allowdisplaybreaks \
     boxed xrightarrow xleftarrow mspace",
    "amssymb mathbb mathfrak lesssim gtrsim leqslant geqslant square blacksquare triangleq therefore because varnothing \
     nexists checkmark hslash",
    "graphicx includegraphics graphicspath rotatebox scalebox resizebox reflectbox DeclareGraphicsExtensions",
    "xcolor textcolor color definecolor colorlet colorbox fcolorbox pagecolor rowcolors",
    "colortbl rowcolor columncolor cellcolor arrayrulecolor",
    "hyperref href url hypersetup nolinkurl autoref nameref hyperlink hypertarget texorpdfstring phantomsection",
    "natbib citep citet citealp citealt citeauthor citeyear citeyearpar citetext Citet Citep setcitestyle bibpunct",
    "biblatex parencite textcite autocite footcite fullcite printbibliography addbibresource citetitle",
    "booktabs toprule midrule bottomrule cmidrule addlinespace specialrule",
    "multirow multirow",
    "makecell makecell thead",
    "siunitx SI si num qty unit ang SIrange numrange qtyrange numlist SIlist qtylist sisetup DeclareSIUnit metre meter \
     kilo gram second ampere kelvin mole candela kilogram hertz newton pascal joule watt volt ohm degreeCelsius celsius degree \
     percent per square cubic squared cubed tothe raiseto milli centi micro nano pico mega giga hecto deci day hour minute \
     hectare litre liter tonne",
    "cleveref cref Cref crefrange Crefrange crefname Crefname cpageref labelcref",
    "subcaption subcaption subcaptionbox subref",
    "caption captionsetup captionof",
    "pdfpages includepdf",
    "geometry geometry newgeometry restoregeometry",
    "enumitem setlist newlist",
    "setspace onehalfspacing doublespacing singlespacing setstretch",
    "titlesec titleformat titlespacing",
    "fancyhdr fancyhf fancyhead fancyfoot lhead chead rhead lfoot cfoot rfoot fancypagestyle",
    "listings lstset lstinline lstinputlisting",
    "minted mint mintinline inputminted",
    "tikz tikz draw node fill path coordinate usetikzlibrary tikzset foreach",
    "pgfplots addplot pgfplotsset addlegendentry",
    "todonotes todo missingfigure listoftodos",
    "ulem sout uline uwave",
    "soul hl",
    "csquotes enquote textquote blockquote",
    "mhchem ce",
    "lineno linenumbers nolinenumbers modulolinenumbers",
    "lipsum lipsum",
    "blindtext blindtext Blindtext",
    "array newcolumntype arraybackslash",
    "babel selectlanguage foreignlanguage",
    "eurosym euro",
    "afterpage afterpage",
    "placeins FloatBarrier",
    "glossaries gls glspl Gls newacronym newglossaryentry printglossary makeglossaries",
    "bm bm",
    "mathtools coloneqq DeclarePairedDelimiter mathclap prescript shortintertext",
    "cancel cancel bcancel xcancel cancelto",
    "xspace xspace",
    "microtype microtypesetup",
    "longtable endhead endfirsthead endfoot endlastfoot",
    "subfiles subfile",
    "import subimport",
    "threeparttable tnote",
    "makeidx makeindex printindex",
    "authblk affil",
];

/// Environnements, sans paquet puis par paquet.
const ENVIRONMENTS: &[&str] = &[
    " document abstract itemize enumerate description center flushleft flushright quote quotation verse figure figure* table \
     table* tabular tabular* array equation eqnarray displaymath math minipage verbatim thebibliography titlepage picture \
     tabbing list trivlist sloppypar",
    "amsmath align align* alignat alignat* gather gather* multline multline* flalign flalign* split aligned gathered alignedat \
     cases matrix pmatrix bmatrix vmatrix Bmatrix Vmatrix smallmatrix subequations equation*",
    "amsthm proof",
    "longtable longtable",
    "tabularx tabularx",
    "subcaption subfigure subtable",
    "wrapfig wrapfigure wraptable",
    "rotating sidewaysfigure sidewaystable",
    "pdflscape landscape",
    "tikz tikzpicture scope",
    "pgfplots axis",
    "listings lstlisting",
    "minted minted",
    "algorithm algorithm",
    "algpseudocode algorithmic",
    "multicol multicols",
    "threeparttable threeparttable tablenotes",
    "comment comment",
    "adjustbox adjustbox",
    "enumitem itemize* enumerate*",
    "csquotes displayquote",
];

/// Paquets courants qui ne donnent pas de commande ci-dessus.
const OTHER_PACKAGES: &str = "inputenc fontenc lmodern amsfonts float lscape titletoc tocloft verbatim chemformula appendix \
textcomp gensymb acronym algorithmic algorithm2e physics xparse etoolbox ifthen calc epstopdf dcolumn tabulary parskip \
ragged2e changepage footmisc varioref xr nomencl imakeidx standalone currfile bookmark doi orcidlink changes trackchanges \
mathptmx newtxtext newtxmath times helvet courier palatino libertine fourier kpfonts stmaryrd esint wasysym marvosym pifont \
fontawesome5 tcolorbox mdframed framed hyphenat url color subfig subfigure supertabular nicefrac units upgreek bbm dsfont \
mathrsfs thmtools fontspec unicode-math polyglossia";

pub const CLASSES: &str = "article report book letter memoir scrartcl scrreprt scrbook beamer standalone subfiles elsarticle \
revtex4-2 IEEEtran acmart llncs svjour3 copernicus igs agujournal2019 ametsoc amsart amsbook wlscirep sn-jnl exam moderncv";

pub const BIBLIOGRAPHY_STYLES: &str = "plain unsrt abbrv alpha plainnat abbrvnat unsrtnat apalike ieeetr IEEEtran acm siam \
chicago agsm dcu kluwer nature naturemag science agu ametsoc copernicus elsarticle-num elsarticle-harv apa apacite spbasic \
spmpsci splncs04 igs rusnat";

pub const COLORS: &str = "black white red green blue cyan magenta yellow gray darkgray lightgray brown lime olive orange pink \
purple teal violet";

pub const IMAGE_KEYS: &str = "width height totalheight keepaspectratio scale angle origin trim viewport clip page draft \
interpolate alt";

/// Environnements qui composent une formule.
const FORMULAS: &str =
    "equation eqnarray displaymath math align alignat gather multline flalign dmath";

fn by_package(lists: &'static [&'static str]) -> BTreeMap<&'static str, &'static str> {
    lists
        .iter()
        .flat_map(|list| {
            let (package, names) = list.split_once(' ').unwrap_or((list, ""));
            names.split_whitespace().map(move |name| (name, package))
        })
        .collect()
}

static COMMANDS: LazyLock<BTreeMap<&str, &str>> = LazyLock::new(|| {
    let mut all = by_package(PACKAGES);
    all.extend(
        [TEXT, MATH]
            .iter()
            .flat_map(|list| list.split_whitespace())
            .map(|name| (name, "")),
    );
    all
});
static ENVIRONMENT_NAMES: LazyLock<BTreeMap<&str, &str>> =
    LazyLock::new(|| by_package(ENVIRONMENTS));
static MATH_ONLY: LazyLock<HashSet<&str>> = LazyLock::new(|| {
    let amsmath = "dfrac tfrac cfrac binom dbinom tbinom overset underset substack iint iiint mathbb mathfrak lesssim gtrsim \
                   leqslant geqslant boldsymbol operatorname xrightarrow xleftarrow";
    MATH.split_whitespace()
        .chain(amsmath.split_whitespace())
        .collect()
});

/// Commandes connues d'avance, chacune avec son paquet (`""` : aucun).
pub fn commands() -> &'static BTreeMap<&'static str, &'static str> {
    &COMMANDS
}

pub fn environments() -> &'static BTreeMap<&'static str, &'static str> {
    &ENVIRONMENT_NAMES
}

pub fn packages() -> BTreeSet<&'static str> {
    COMMANDS
        .values()
        .chain(ENVIRONMENT_NAMES.values())
        .copied()
        .chain(OTHER_PACKAGES.split_whitespace())
        .filter(|name| !name.is_empty())
        .collect()
}

pub fn is_math_only(command: &str) -> bool {
    MATH_ONLY.contains(command)
}

pub fn is_formula(environment: &str) -> bool {
    let plain = environment.trim_end_matches('*');
    FORMULAS.split_whitespace().any(|name| name == plain)
}

/// Nombre de groupes `{…}` que prend une commande dont un homonyme, à une
/// majuscule près, en prend un autre nombre.
pub fn takes(command: &str) -> Option<usize> {
    match command {
        "SI" => Some(2),
        "si" => Some(1),
        _ => None,
    }
}

/// Commande de formule qui ne veut rien dire sans ce qui la suit : `\bar`,
/// `\frac`.
pub fn needs_argument(command: &str) -> bool {
    const COMMANDS: &str = "bar hat tilde vec dot ddot check breve acute grave mathring overline underline overbrace underbrace widehat widetilde \
        overrightarrow frac dfrac tfrac cfrac binom sqrt mathrm mathbf mathit mathcal mathbb mathsf mathfrak mathtt boldsymbol bm operatorname \
        text left right big Big bigg Bigg overset underset stackrel";
    COMMANDS.split_whitespace().any(|name| name == command)
}

/// Comment écrire dans le texte un signe que la police n'a pas.
pub fn in_latex(sign: char) -> Option<String> {
    const DIGITS: &str = "0123456789+-=()";
    const RAISED: &str = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾";
    const LOWERED: &str = "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎";
    const GREEK: &str = "α alpha β beta γ gamma δ delta ε varepsilon ζ zeta η eta θ theta ι iota κ kappa λ lambda μ mu \
        ν nu ξ xi π pi ρ rho σ sigma ς varsigma τ tau υ upsilon φ varphi χ chi ψ psi ω omega Γ Gamma Δ Delta Θ Theta Λ Lambda \
        Ξ Xi Π Pi Σ Sigma Φ Phi Ψ Psi Ω Omega ϕ phi ϵ epsilon ∆ Delta";
    const SIGNS: &str = "≤ leq ≥ geq ≠ neq ≈ approx ≃ simeq ∼ sim ≡ equiv ∝ propto ≪ ll ≫ gg ± pm ∓ mp × times ÷ div ⋅ cdot ∙ cdot \
        ∞ infty ∂ partial ∇ nabla ∑ sum ∏ prod ∫ int √ surd → rightarrow ← leftarrow ↔ leftrightarrow ⇒ Rightarrow ⇐ Leftarrow \
        ⇔ Leftrightarrow ↑ uparrow ↓ downarrow ∈ in ∉ notin ⊂ subset ⊆ subseteq ∪ cup ∩ cap ∅ emptyset ∀ forall ∃ exists \
        ∧ land ∨ lor ¬ neg ∥ parallel ⊥ perp ∠ angle ⟨ langle ⟩ rangle ℓ ell ℏ hbar ★ star • bullet";
    let digit = |signs: &str| {
        signs
            .chars()
            .position(|c| c == sign)
            .and_then(|at| DIGITS.chars().nth(at))
    };
    if let Some(digit) = digit(RAISED) {
        return Some(format!("$^{digit}$"));
    }
    if let Some(digit) = digit(LOWERED) {
        return Some(format!("$_{digit}$"));
    }
    let written = match sign {
        '\u{2212}' => "$-$",
        '\u{2006}' | '\u{2009}' | '\u{200a}' | '\u{202f}' => "\\,",
        '\u{a0}' | '\u{2007}' => "~",
        '\u{2002}' => "\\enspace ",
        '\u{2003}' => "\\quad ",
        sign if sign.is_whitespace() => " ",
        _ => "",
    };
    if !written.is_empty() {
        return Some(written.to_string());
    }
    let mut pairs = GREEK.split_whitespace().chain(SIGNS.split_whitespace());
    while let (Some(written), Some(command)) = (pairs.next(), pairs.next()) {
        if written.chars().eq([sign]) {
            return Some(format!("$\\{command}$"));
        }
    }
    None
}

/// Fautes de frappe entre deux noms : une lettre changée, ajoutée, oubliée, ou
/// deux lettres échangées. Au-delà de `most`, `None`.
fn typos(typed: &str, known: &str, most: usize) -> Option<usize> {
    let typed: Vec<char> = typed.chars().collect();
    let known: Vec<char> = known.chars().collect();
    if typed.len().abs_diff(known.len()) > most {
        return None;
    }
    let mut before: Vec<usize> = Vec::new();
    let mut last: Vec<usize> = (0..=known.len()).collect();
    for (i, a) in typed.iter().enumerate() {
        let mut row = vec![i + 1];
        for (j, b) in known.iter().enumerate() {
            let mut cost = (last[j] + usize::from(a != b))
                .min(last[j + 1] + 1)
                .min(row[j] + 1);
            if i > 0 && j > 0 && *a == known[j - 1] && typed[i - 1] == *b {
                cost = cost.min(before[j - 1] + 1);
            }
            row.push(cost);
        }
        before = std::mem::replace(&mut last, row);
    }
    last.last().copied().filter(|cost| *cost <= most)
}

/// Fautes permises dans un nom. Un nom court ressemble à trop d'autres : une
/// majuscule pour une minuscule, ou deux lettres échangées, rien de plus.
fn allowed(typed: &str, known: &str) -> Option<usize> {
    if typed == known {
        return None;
    }
    let length = typed.chars().count().min(known.chars().count());
    if length <= 3 {
        let sorted = |name: &str| {
            let mut letters: Vec<char> = name.to_lowercase().chars().collect();
            letters.sort_unstable();
            letters
        };
        let same_letters = sorted(typed) == sorted(known);
        return same_letters.then_some(1);
    }
    typos(typed, known, if length < 6 { 1 } else { 2 })
}

/// Les noms les plus proches de `typed`, au plus deux, à égalité. Chaque nom
/// vient avec son rang : à fautes égales, le plus petit l'emporte.
pub fn nearest<'n>(typed: &str, known: impl IntoIterator<Item = (&'n str, usize)>) -> Vec<&'n str> {
    let mut best = (usize::MAX, usize::MAX);
    let mut names: Vec<&str> = Vec::new();
    for (name, rank) in known {
        let Some(score) = allowed(typed, name).map(|typos| (typos, rank)) else {
            continue;
        };
        if score < best {
            best = score;
            names.clear();
        }
        if score == best && !names.contains(&name) {
            names.push(name);
        }
    }
    if names.len() > 2 { Vec::new() } else { names }
}

/// La clé la plus proche de `typed` : `fig:trnd` et `fig:trend`, `haugen2024`
/// et `haugen2023`, `fig:trend` et `tab:trend`. Vrai quand l'écart est assez
/// petit pour proposer de la remplacer.
pub fn nearest_key<'n>(
    typed: &str,
    known: impl IntoIterator<Item = &'n str>,
) -> Option<(&'n str, bool)> {
    let plain = |key: &str| key.to_lowercase().replace(['_', '-', '.', ' ', '/'], ":");
    let bare = |key: &str| key.rsplit(':').next().unwrap_or_default().to_string();
    let wanted = plain(typed);
    let most = (wanted.chars().count() / 4).max(2);
    known
        .into_iter()
        .filter(|key| *key != typed)
        .filter_map(|key| {
            let other = plain(key);
            let gap = typos(&wanted, &other, most).or_else(|| {
                let (mine, theirs) = (bare(&wanted), bare(&other));
                let same = mine == theirs
                    || (mine.len() > 3
                        && (theirs.starts_with(&mine)
                            || mine.starts_with(&theirs) && theirs.len() > 3));
                same.then_some(most + 1)
            })?;
            Some((gap, key))
        })
        .min()
        .map(|(gap, key)| (key, gap <= 2))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn near(typed: &str, known: &str) -> Vec<String> {
        nearest(typed, known.split_whitespace().map(|name| (name, 0)))
            .into_iter()
            .map(str::to_string)
            .collect()
    }

    #[test]
    fn a_mistyped_name_finds_the_one_that_was_meant() {
        assert_eq!(near("emhp", "emph textbf"), ["emph"]);
        assert_eq!(near("varepsilonn", "epsilon varepsilon"), ["varepsilon"]);
        assert_eq!(near("Si", "SI si pi"), ["SI", "si"]);
        // Trop court, ou trop loin : rien plutôt qu'un hasard.
        assert!(near("foo", "for to fbox").is_empty());
        assert!(near("glacier", "gather geometry").is_empty());
        // Le nom exact n'est pas une faute.
        assert!(near("emph", "emph").is_empty());
    }

    #[test]
    fn the_surest_list_wins_between_two_names() {
        let known = [("tolerance", 2), ("tolerant", 1)];
        assert_eq!(nearest("toleranc", known), ["tolerant"]);
        assert!(nearest("abcde", [("abcdf", 0), ("abcdg", 0), ("abcdh", 0)]).is_empty());
    }

    #[test]
    fn a_key_is_compared_beyond_its_prefix_and_its_separators() {
        let keys = ["fig:trend", "fig:map", "eq:balance"];
        assert_eq!(nearest_key("fig:trnd", keys), Some(("fig:trend", true)));
        assert_eq!(nearest_key("fig_trend", keys), Some(("fig:trend", true)));
        assert_eq!(nearest_key("tab:trend", keys), Some(("fig:trend", false)));
        assert_eq!(nearest_key("sec:methods", keys), None);
        assert_eq!(
            nearest_key("haugen2024", ["haugen2023", "dupont2020"]),
            Some(("haugen2023", true))
        );
    }
}
