//! Ce que dit le .tex, écrit comme ce Word l'écrit déjà.
//!
//! Les passages restés les mêmes montrent comment il rend un tiret, une
//! espace insécable, un exposant, une petite équation, une citation : le
//! texte neuf suit. Ce que rien ne montre s'écrit à la façon courante, et ce
//! qui ne s'écrit pas à coup sûr est signalé ([`Voice::write`]).

use super::formula::{canonical, formula_at};
use super::signs::{Look, Said, Says, Script, Sign, looks};
use super::works::{Entry, cited, entries};
use crate::feedback::bib::Reference;
use crate::feedback::latex::{Form, Item, Known, command_name, is_worded, label_in};
use crate::feedback::merge::Page;
use crate::feedback::tex::{Atom, Kind, TexText, bare};
use crate::feedback::word::{exact, units_in};
use crate::math;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::Hash;
use std::ops::Range;

/// Un signe à écrire dans Word.
#[derive(Debug, Clone)]
pub(super) struct Tok {
    /// Le blanc qui le précède.
    pub before: String,
    pub text: String,
    pub look: Look,
    /// Une équation, en LaTeX.
    pub latex: Option<String>,
    /// Une fin de paragraphe.
    pub end: bool,
    /// L'atome qu'il écrit.
    pub atom: usize,
    /// Sa forme, pour le comparer à un signe de Word.
    pub form: (Kind, String),
    /// Repris de Word tel quel.
    pub own: bool,
}

/// Combien de fois chaque réponse a été vue.
struct Votes<K, V>(HashMap<K, HashMap<V, usize>>);

impl<K: Eq + Hash, V: Eq + Hash + Clone + Ord> Votes<K, V> {
    fn new() -> Self {
        Votes(HashMap::new())
    }

    fn add(&mut self, key: K, value: V) {
        *self.0.entry(key).or_default().entry(value).or_default() += 1;
    }

    /// La réponse la plus fréquente à chaque question.
    fn settle(self) -> HashMap<K, V> {
        let best = |all: HashMap<V, usize>| all.into_iter().max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(&a.0))).map(|(v, _)| v);
        self.0.into_iter().filter_map(|(k, all)| Some((k, best(all)?))).collect()
    }
}

/// Un signe tel que Word l'écrit : son texte, en exposant, en indice.
type Piece = (String, bool, bool);

/// De quoi est faite une équation : ce que Word écrit en clair, ou non.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum Build {
    /// « −0.004 »
    Number,
    /// « z », « P < 0.95 »
    Plain,
    Raised,
    Lowered,
    Built,
}

/// La façon de citer de ce Word.
struct Citing {
    /// Clé → ses noms et son année, déjà écrits quelque part.
    works: HashMap<String, (String, String)>,
    /// « Ren et al., 2021 »
    comma: bool,
    /// « Ren & Wang »
    and: String,
    /// « et al. » à partir de tant d'auteurs.
    many: usize,
}

pub(super) struct Voice<'a, 'p> {
    page: &'a Page<'p>,
    pub looks: Vec<Look>,
    /// (dans une équation, source) → ce que Word écrit.
    signs: HashMap<(bool, String), Vec<Piece>>,
    /// Source d'un blanc → ce blanc.
    blanks: HashMap<String, String>,
    /// Genre d'équation → Word la garde d'un seul tenant.
    whole: HashMap<Build, bool>,
    /// Les lettres d'une équation écrite en clair sont en italique.
    slanted: bool,
    /// Un opérateur d'équation a un blanc de chaque côté.
    spaced: HashMap<String, bool>,
    citing: Citing,
    /// La liste des références de Word.
    pub list: Vec<Entry>,
    /// Étiquette → numéro.
    numbers: HashMap<String, String>,
    /// (commande, genre) → ce qui entoure le numéro : « Fig. 3 », « Eqs. (2) ».
    words: HashMap<(String, String), (String, String)>,
}

/// Ce qu'on n'a pas su écrire à coup sûr : son genre, et ce qui l'a écrit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Doubt {
    pub kind: &'static str,
    pub text: String,
    pub atom: usize,
}

impl<'a, 'p> Voice<'a, 'p> {
    /// `titles` : les titres qui ouvrent leur paragraphe.
    pub fn learn(page: &'a Page<'p>, script: &Script, titles: &[Range<usize>]) -> Voice<'a, 'p> {
        let tex = page.tex;
        let linked = |k: usize| page.units.get(&k).filter(|r| page.atom[r.start] == Some(k));
        let raw = |u: usize| script.raw(page.doc.para_of(u), page.doc.spans[u].clone());
        let formula = |r: &Range<usize>| page.doc.units[r.clone()].iter().any(|u| u.formula.is_some());
        let look = |u: usize| script.segments(page.doc.para_of(u), page.doc.spans[u].clone()).next().map_or(Look::default(), |(s, _)| Look { i: s.i == Some(true), sup: s.sup, sub: s.sub, ..Look::default() });
        let (mut signs, mut blanks, mut whole, mut spaced) = (Votes::new(), Votes::new(), Votes::new(), Votes::new());
        let (mut numbers, mut words): (Votes<String, String>, Votes<_, _>) = (Votes::new(), Votes::new());
        let (mut slanted, mut upright) = (0, 0);
        for (k, a) in tex.atoms.iter().enumerate() {
            let source = tex.source(a);
            if a.kind == Kind::Open && a.math.is_some_and(|m| m.0 == a.start) {
                let Some(equation) = page.equation(k) else { continue };
                if let Some(r) = equation.clone().filter(|&j| page.is_sign(j)).find_map(linked) {
                    whole.add(build(page, &equation), formula(r));
                }
            }
            let Some(r) = linked(k).filter(|r| !formula(r)) else { continue };
            let units = &page.doc.units[r.clone()];
            match a.kind {
                Kind::Space => blanks.add(source.to_string(), raw(r.start).chars().filter(|c| c.is_whitespace()).take(1).collect::<String>()),
                Kind::Mark | Kind::Math => {
                    if a.kind == Kind::Mark || units.iter().map(|u| u.exact.as_str()).collect::<String>() == a.shown {
                        let pieces: Vec<Piece> = r.clone().map(|u| (raw(u), look(u).sup, look(u).sub)).collect();
                        signs.add((a.math.is_some(), source.to_string()), pieces);
                    }
                    if a.math.is_some() && between(page, k) {
                        let touch = |u: Option<usize>| u.and_then(|u| page.doc.units.get(u)).is_none_or(|u| !u.blank());
                        spaced.add(a.shown.clone(), !touch(r.start.checked_sub(1)) && !touch(Some(r.end)));
                    }
                }
                Kind::Word if a.math.is_some() && a.shown.chars().all(char::is_alphabetic) => *(if look(r.start).i { &mut slanted } else { &mut upright }) += 1,
                Kind::Ref if a.shown.is_empty() => {
                    let said = units.iter().map(|u| u.text.as_str()).collect::<String>();
                    let number = number_in(&said);
                    // « ?? » n'est pas un numéro, « 3 and 4 » en sont deux.
                    if let Some(label) = label_in(source).filter(|l| number.contains(char::is_alphanumeric) && !l.contains(',')) {
                        numbers.add(label.to_string(), number.to_string());
                        if let Some((before, after)) = said.rsplit_once(number).filter(|_| is_worded(source)) {
                            words.add(target_of(source, label), (before.to_string(), after.to_string()));
                        }
                    }
                }
                _ => {}
            }
        }
        // Un titre au fil du texte : comme Word les montre déjà, sinon en gras.
        let mut looks = looks(page);
        let mut shown = Votes::new();
        for r in titles.iter().flat_map(|t| t.clone()).filter_map(linked) {
            let (para, at) = (page.doc.para_of(r.start), page.doc.spans[r.start].clone());
            shown.add((), script.look(&Said { units: r.clone(), para, at }).flat());
        }
        let title = shown.settle().remove(&()).unwrap_or(Look { b: true, ..Look::default() });
        for k in titles.iter().flat_map(|t| t.clone()) {
            looks[k] = Look { b: title.b || looks[k].b, i: title.i != looks[k].i, u: title.u || looks[k].u, ..looks[k] };
        }
        let list = entries(page, script.model);
        let mut citing = Citing::learn(page);
        citing.letters(page.tex, &list);
        let mut numbers = numbers.settle();
        numbers.extend(tex.labels.iter().map(|l| (l.name.clone(), l.number.clone())));
        Voice {
            page,
            looks,
            signs: signs.settle(),
            blanks: blanks.settle(),
            whole: whole.settle(),
            slanted: slanted > upright,
            spaced: spaced.settle(),
            citing,
            list,
            numbers,
            words: words.settle(),
        }
    }

    /// Word garde-t-il cette équation d'un seul tenant ? Un nombre s'écrit
    /// toujours en clair ; une fraction, une racine, un accent, jamais.
    pub fn is_whole(&self, equation: &Range<usize>) -> bool {
        match build(self.page, equation) {
            Build::Number => false,
            Build::Built => true,
            build => self.whole.get(&build).copied().unwrap_or(build >= Build::Lowered),
        }
    }

    /// Une équation qu'on n'écrit pas signe par signe.
    pub fn is_built(&self, equation: &Range<usize>) -> bool {
        build(self.page, equation) == Build::Built
    }

    /// Ce que Word met entre un signe et celui qui le précède.
    pub fn before(&self, last: Option<&Sign>, sign: &Sign) -> String {
        let atoms = &self.page.tex.atoms;
        let Some(last) = last.filter(|s| s.says != Says::End) else { return String::new() };
        let equation = |s: &Sign| atoms[s.atoms.start].math;
        let source = sign.blank.map(|k| self.page.tex.source(&atoms[k]));
        if equation(sign).is_none() || equation(sign) != equation(last) || self.page.tex.atoms[last.atoms.start].file != atoms[sign.atoms.start].file {
            // « \og » imprime aussi le blanc qui suit son guillemet.
            let text = if let Says::Literal(text) = &last.says { text } else { &atoms[last.atoms.start].shown };
            return source.map_or_else(|| text[text.trim_end().len()..].into(), |s| self.blank(s));
        }
        // Dans une équation, un blanc de la source ne s'imprime pas.
        if let Some(s) = source.filter(|s| s.contains(['\\', '~'])) {
            return self.blank(s);
        }
        let air = |s: &Sign| between(self.page, s.atoms.start) && self.spaced.get(&atoms[s.atoms.start].shown).copied().unwrap_or(true);
        if air(sign) || air(last) { " ".into() } else { String::new() }
    }

    fn blank(&self, source: &str) -> String {
        let hard = source.contains('~') || source.contains("\\,") || source.contains("\\;") || source.contains("\\:");
        self.blanks.get(source).filter(|b| !b.is_empty()).cloned().unwrap_or_else(|| if hard { "\u{a0}" } else { " " }.into())
    }

    /// Ce signe du .tex, tel que Word l'écrirait ; `before` : le blanc qui le
    /// précède.
    pub fn write(&self, sign: &Sign, before: String, doubts: &mut Vec<Doubt>) -> Vec<Tok> {
        let k = sign.atoms.start;
        let tex = self.page.tex;
        let look = self.looks.get(k).copied().unwrap_or_default();
        let mut out = match &sign.says {
            Says::End => vec![Tok { before: String::new(), text: String::new(), look, latex: None, end: true, atom: k, form: (Kind::Silent, "¶".into()), own: false }],
            Says::Literal(text) => toks(text, look, k),
            Says::Equation => {
                let latex = formula_at(tex, &sign.atoms);
                if let Err(why) = math::check_latex(&latex) {
                    doubts.push(Doubt { kind: "math", text: format!("{latex} ({why})"), atom: k });
                    toks(&bare(&latex), look, k)
                } else {
                    vec![Tok { before: String::new(), text: String::new(), look, form: (Kind::Math, canonical(&latex)), latex: Some(latex), end: false, atom: k, own: false }]
                }
            }
            Says::Atom => self.atom(k, look, doubts),
        };
        if let Some(first) = out.first_mut().filter(|t| t.before.is_empty()) {
            first.before = before;
        }
        out
    }

    fn atom(&self, k: usize, look: Look, doubts: &mut Vec<Doubt>) -> Vec<Tok> {
        let tex = self.page.tex;
        let a = &tex.atoms[k];
        let source = tex.source(a);
        let form = (a.kind, exact(a.kind, &a.shown));
        let one = |text: String, look: Look, form: (Kind, String)| Tok { before: String::new(), text, look, latex: None, end: false, atom: k, form, own: false };
        match a.kind {
            Kind::Word => {
                let slanted = a.math.is_some() && self.slanted && a.shown.chars().all(char::is_alphabetic);
                vec![one(a.shown.clone(), Look { i: look.i || slanted, ..look }, form)]
            }
            Kind::Mark | Kind::Math => {
                let pieces = self.signs.get(&(a.math.is_some(), source.to_string())).cloned().unwrap_or_else(|| if a.kind == Kind::Mark { vec![(a.shown.clone(), false, false)] } else { plain(&a.shown) });
                let mut out: Vec<Tok> = Vec::new();
                for (text, sup, sub) in pieces {
                    let form = script_form(&text, sup, sub);
                    out.push(one(text, Look { sup, sub, ..look }, form));
                }
                if let [only] = out.as_mut_slice() {
                    only.form = form;
                }
                out
            }
            Kind::Cite => match self.citing.write(&self.page.known, &tex.bib, source, &a.shown, &self.options(source)) {
                Ok(text) => toks(&text, look, k),
                Err(key) => {
                    doubts.push(Doubt { kind: "cite", text: key, atom: k });
                    toks(&format!("[{}]", a.shown.replace(',', ", ")), look, k)
                }
            },
            Kind::Ref => {
                let text = if a.shown.is_empty() { self.number(a) } else { Some(a.shown.clone()) };
                toks(
                    &text.unwrap_or_else(|| {
                        doubts.push(Doubt { kind: "ref", text: source.into(), atom: k });
                        "??".into()
                    }),
                    look,
                    k,
                )
            }
            _ => Vec::new(),
        }
    }

    /// Le numéro qu'imprime un renvoi, d'après la dernière compilation.
    pub fn number(&self, a: &Atom) -> Option<String> {
        let tex = self.page.tex;
        tex.body(a).map_or_else(|| self.printed(tex.source(a)), |body| self.said(body))
    }

    /// Ce qu'imprime un bout de LaTeX, s'il s'écrit tout en texte.
    fn said(&self, latex: &str) -> Option<String> {
        let mut out = String::new();
        for a in self.page.tex.reread(latex) {
            match a.kind {
                Kind::Ref if a.shown.is_empty() => out.push_str(&self.printed(&latex[a.start..a.end])?),
                Kind::Word | Kind::Mark | Kind::Ref => out.push_str(&a.shown),
                Kind::Space => out.push_str(&self.blank(&latex[a.start..a.end])),
                Kind::Math | Kind::Cite => return None,
                _ => {}
            }
        }
        Some(out)
    }

    /// « \citep[e.g.,][p. 3]{…} » : ce qui précède et ce qui suit les ouvrages.
    pub fn options(&self, source: &str) -> (String, String) {
        let head = source.split('{').next().unwrap_or("");
        let mut all = head.split('[').skip(1).map(|o| o.split(']').next().unwrap_or("")).map(|o| self.said(o).unwrap_or_else(|| o.into()));
        match (all.next(), all.next()) {
            (Some(before), Some(after)) => (before, after),
            (Some(after), None) => (String::new(), after),
            _ => Default::default(),
        }
    }

    fn printed(&self, source: &str) -> Option<String> {
        let label = label_in(source)?;
        let number = self.numbers.get(label)?;
        match command_name(source) {
            "ref" | "labelcref" => Some(number.clone()),
            "eqref" => Some(format!("({number})")),
            _ => self.words.get(&target_of(source, label)).map(|(before, after)| format!("{before}{number}{after}")),
        }
    }

    /// Ce que Word écrit d'ordinaire pour ce signe.
    pub fn usual(&self, a: &Atom) -> Option<String> {
        let pieces = self.signs.get(&(a.math.is_some(), self.page.tex.source(a).to_string()))?;
        Some(pieces.iter().map(|p| p.0.as_str()).collect())
    }

    /// La mise en forme que le .tex donne à cet atome.
    pub fn look(&self, k: usize) -> Look {
        self.looks.get(k).copied().unwrap_or_default().flat()
    }

    /// Cette citation, telle que Word l'écrirait.
    pub fn cites_like(&self, source: &str, keys: &str) -> Option<String> {
        self.citing.write(&self.page.known, &self.page.tex.bib, source, keys, &self.options(source)).ok()
    }

    /// Les noms et l'année d'un ouvrage, tels que Word le cite.
    pub fn work(&self, key: &str) -> Option<(String, String)> {
        self.citing.work(&self.page.tex.bib, key)
    }

    /// Cette citation de Word, écrite ainsi, est-elle celle de cette clé ?
    pub fn is_work(&self, item: &Item, key: &str) -> bool {
        self.page.known.agrees(item, key) && self.citing.owns(item, key)
    }
}

/// Ce Word met-il un numéro là où le .tex cite ? (« [3] », « ⁴ »)
pub(super) fn is_numbered(page: &Page) -> bool {
    let doc = page.doc;
    let word = |k: &usize| page.tex.atoms[*k].kind == Kind::Word && page.units.contains_key(k);
    let (mut names, mut numbers) = (0, 0);
    for (k, _) in page.tex.atoms.iter().enumerate().filter(|(_, a)| a.kind == Kind::Cite) {
        if page.units.contains_key(&k) {
            names += 1;
            continue;
        }
        let Some(left) = (0..k).rev().find(word).map(|j| page.units[&j].end) else { continue };
        let end = doc.para_start[doc.para_of(left - 1) + 1];
        let right = (k + 1..page.tex.atoms.len()).find(word).map_or(end, |j| page.units[&j].start.min(end));
        let there: String = (left..right).filter(|&u| page.atom[u].is_none()).map(|u| doc.units[u].exact.as_str()).collect();
        let bare = there.trim_matches(|c: char| !c.is_ascii_digit());
        numbers += usize::from(!bare.is_empty() && bare.chars().all(|c| c.is_ascii_digit() || matches!(c, ',' | ';' | '–' | '-' | '−' | ' ')));
    }
    numbers > 1 && numbers > names
}

/// Le numéro de « Fig. 3 », de « (3) ».
pub(super) fn number_in(said: &str) -> &str {
    said.rsplit(char::is_whitespace).next().unwrap_or(said).trim_matches(['(', ')'])
}

/// La commande, et le genre de ce qu'elle désigne : « fig » dans « fig:map ».
fn target_of(source: &str, label: &str) -> (String, String) {
    (command_name(source).into(), label.split_once(':').map_or(label, |l| l.0).into())
}

/// Le texte d'un bout, signe par signe, comme Word le lirait.
fn toks(text: &str, look: Look, atom: usize) -> Vec<Tok> {
    let mut out: Vec<Tok> = Vec::new();
    let mut before = String::new();
    for u in units_in(text) {
        if u.blank() {
            before = u.text;
            continue;
        }
        // « m⁻² » : l'exposant de Word plutôt que des lettres à part.
        let (text, look) = match (u.kind, u.exact.split_at_checked(1)) {
            (Kind::Math, Some((mark @ ("^" | "_"), script))) => (script.into(), Look { sup: mark == "^", sub: mark == "_", ..look }),
            _ => (u.text, look),
        };
        out.push(Tok { before: std::mem::take(&mut before), text, look, latex: None, end: false, atom, form: (u.kind, u.exact), own: false });
    }
    out
}

fn operator(sign: &str) -> bool {
    matches!(sign, "=" | "<" | ">" | "≤" | "≥" | "≈" | "∼" | "≃" | "≅" | "≠" | "≡" | "∝" | "±" | "∓" | "×" | "+" | "−" | "·" | "→" | "∈")
}

/// Un opérateur entre deux termes d'une même équation.
fn between(page: &Page, k: usize) -> bool {
    let atoms = &page.tex.atoms;
    let a = &atoms[k];
    let mut left = (0..k).rev().take_while(|&j| atoms[j].math == a.math && atoms[j].file == a.file).filter(|&j| page.is_sign(j));
    a.kind == Kind::Mark && operator(&a.shown) && left.next().is_some_and(|j| !operator(&atoms[j].shown) && !matches!(atoms[j].shown.as_str(), "(" | "[" | "{" | ","))
}

/// Des styles qu'une équation écrite en clair perdrait.
const STYLES: [&str; 7] = ["\\mathbf", "\\boldsymbol", "\\bm", "\\mathsf", "\\mathtt", "\\mathcal", "\\mathbb"];

fn build(page: &Page, equation: &Range<usize>) -> Build {
    let atoms = &page.tex.atoms;
    let one = |k: usize| match atoms[k].kind {
        _ if STYLES.iter().any(|s| page.tex.source(&atoms[k]).starts_with(s)) => Build::Built,
        Kind::Math if atoms[k].shown.contains('\\') => Build::Built,
        Kind::Math if atoms[k].shown.contains('_') => Build::Lowered,
        Kind::Math => Build::Raised,
        Kind::Word if atoms[k].shown.contains(char::is_alphabetic) => Build::Plain,
        _ => Build::Number,
    };
    equation.clone().map(one).max().unwrap_or(Build::Number)
}

/// « x_max^2 » en clair : « x », « max » en indice, « 2 » en exposant.
fn plain(shown: &str) -> Vec<Piece> {
    let mut out: Vec<Piece> = vec![(String::new(), false, false)];
    for c in shown.chars() {
        match c {
            '^' => out.push((String::new(), true, false)),
            '_' => out.push((String::new(), false, true)),
            c => {
                if let Some(last) = out.last_mut() {
                    last.0.push(c);
                }
            }
        }
    }
    out.retain(|p| !p.0.is_empty());
    out
}

fn script_form(text: &str, sup: bool, sub: bool) -> (Kind, String) {
    if sup || sub {
        return (Kind::Math, bare(&format!("{}{{{text}}}", if sup { '^' } else { '_' })));
    }
    match units_in(text).as_slice() {
        [u] => (u.kind, u.exact.clone()),
        _ => (Kind::Word, text.to_string()),
    }
}

impl Citing {
    fn learn(page: &Page) -> Citing {
        let doc = page.doc;
        let mut works: Votes<String, (String, String)> = Votes::new();
        let (mut commas, mut bares) = (0, 0);
        let mut ands: HashMap<&str, usize> = HashMap::new();
        for (k, a) in page.tex.atoms.iter().enumerate().filter(|(_, a)| a.kind == Kind::Cite) {
            let Some(r) = page.units.get(&k).filter(|r| page.atom[r.start] == Some(k)) else { continue };
            let from = doc.para_start[doc.para_of(r.start)];
            let Some(run) = page.known.authors.runs_ending(&doc.units, from, r.end).into_iter().find(|x| x.units == *r) else { continue };
            let keys: Vec<&str> = a.shown.split(',').collect();
            for item in &run.items {
                let hits: Vec<&&str> = keys.iter().filter(|key| page.known.agrees(item, key)).collect();
                let (names, comma, year) = item.parts();
                *(if comma { &mut commas } else { &mut bares }) += 1;
                for and in ["&", "and", "et", "und", "y"] {
                    if names.split_whitespace().any(|w| w == and) && !(and == "et" && names.contains("et al")) {
                        *ands.entry(and).or_default() += 1;
                    }
                }
                if let [key] = hits.as_slice() {
                    works.add(key.to_string(), (names.to_string(), year.to_string()));
                }
            }
        }
        let works = works.settle();
        // Trois auteurs : tous nommés, ou « et al. » ?
        let three = |r: &&Reference| r.families.len() == 3;
        let listed = page.tex.bib.iter().filter(three).filter_map(|r| works.get(&r.key)).filter(|(names, _)| !names.contains("et al")).count();
        let and = ands.into_iter().max_by_key(|(_, n)| *n).map_or("and", |(and, _)| and).to_string();
        Citing { many: if listed > 0 { 4 } else { 3 }, works, comma: commas > bares, and }
    }

    /// Deux ouvrages qu'une citation ne distinguerait pas portent une lettre :
    /// un ouvrage déjà là garde la sienne, un neuf prend la suivante. Un
    /// ouvrage resté seul n'en a plus besoin.
    fn letters(&mut self, tex: &TexText, list: &[Entry]) {
        let mut same: BTreeMap<(String, String), Vec<(bool, String, &str)>> = BTreeMap::new();
        for key in cited(tex).into_keys() {
            // « in press », « n.d. » n'en portent pas.
            let Some((names, mut year)) = self.work(&tex.bib, key).filter(|w| w.1.starts_with(|c: char| c.is_ascii_digit())) else { continue };
            let known = self.works.contains_key(key);
            if let Some(e) = list.iter().find(|e| !known && e.key.as_deref() == Some(key) && e.year.get(..4) == year.get(..4)) {
                year.clone_from(&e.year);
            }
            let letter = year.split_off(year.len().min(4));
            same.entry((names, year)).or_default().push((!known, letter, key));
        }
        for ((names, year), mut works) in same {
            let one = works.len() == 1;
            let taken: HashSet<String> = works.iter().map(|w| w.1.clone()).collect();
            let mut free = ('a'..='z').map(String::from).filter(|l| !taken.contains(l));
            works.sort();
            for (fresh, mut letter, key) in works {
                if one {
                    letter.clear();
                } else if letter.is_empty() {
                    letter = free.next().unwrap_or_default();
                }
                if !fresh || !letter.is_empty() {
                    self.works.insert(key.to_string(), (names.clone(), format!("{year}{letter}")));
                }
            }
        }
    }

    /// « Ren et al. 2021a » ne se dit pas de deux ouvrages.
    fn owns(&self, item: &Item, key: &str) -> bool {
        let (names, _, year) = item.parts();
        match self.works.get(key) {
            Some(known) => known.1 == year,
            None => !self.works.values().any(|known| known.0 == names && known.1 == year),
        }
    }

    /// Les noms et l'année d'un ouvrage.
    fn work(&self, bib: &[Reference], key: &str) -> Option<(String, String)> {
        if let Some(known) = self.works.get(key) {
            return Some(known.clone());
        }
        let r = bib.iter().find(|r| r.key == key && !r.families.is_empty())?;
        let names = match r.families.as_slice() {
            [one] => one.clone(),
            [first, ..] if r.families.len() >= self.many => format!("{first} et al."),
            [one, two] => format!("{one} {} {two}", self.and),
            [first @ .., last] => format!("{}, {} {last}", first.join(", "), self.and),
            [] => return None,
        };
        Some((names, r.dated()))
    }

    /// Une citation en clair ; à défaut, la clé qu'on ne connaît pas.
    fn write(&self, known: &Known, bib: &[Reference], source: &str, keys: &str, (before, after): &(String, String)) -> Result<String, String> {
        // Les années d'un même auteur se suivent : « Ren et al. 2021, 2022 ».
        let mut works: Vec<(String, Vec<String>)> = Vec::new();
        for key in keys.split(',') {
            let (names, year) = self.work(bib, key).ok_or_else(|| key.to_string())?;
            match works.last_mut() {
                Some((last, years)) if *last == names => years.push(year),
                _ => works.push((names, vec![year])),
            }
        }
        let comma = |years: &[String]| if self.comma || years[0].starts_with("n.d.") { "," } else { "" };
        let all = |works: &[(String, Vec<String>)]| works.iter().map(|(names, years)| format!("{names}{} {}", comma(years), years.join(", "))).collect::<Vec<_>>().join("; ");
        let lead = if before.is_empty() { String::new() } else { format!("{before} ") };
        let trail = if after.is_empty() { String::new() } else { format!(", {after}") };
        let narrative = || works.iter().map(|(names, years)| format!("{names} ({lead}{}{trail})", years.join(", "))).collect::<Vec<_>>().join("; ");
        let years = || works.iter().map(|w| w.1.join(", ")).collect::<Vec<_>>().join("; ");
        Ok(match command_name(source) {
            "citeauthor" => works.iter().map(|w| w.0.clone()).collect::<Vec<_>>().join("; "),
            "citeyear" => years(),
            "citeyearpar" => format!("({lead}{}{trail})", years()),
            command => match known.form(command) {
                Form::Narrative => narrative(),
                Form::Bare => format!("{lead}{}{trail}", all(&works)),
                Form::Paren => format!("({lead}{}{trail})", all(&works)),
            },
        })
    }
}
