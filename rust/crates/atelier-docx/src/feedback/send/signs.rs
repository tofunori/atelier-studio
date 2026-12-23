//! Les deux textes signe par signe : ce que montre Word, ce que dit le .tex.

use super::blocks::Block;
use super::numbers::Numbers;
use super::plan::excerpt;
use crate::feedback::latex::command_name;
use crate::feedback::merge::Page;
use crate::feedback::tex::Kind;
use crate::feedback::word::Unit;
use crate::model::{DocModel, Para, Segment};
use std::collections::HashMap;
use std::ops::Range;

/// Gras, italique, souligné, exposant, indice.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(super) struct Look {
    pub b: bool,
    pub i: bool,
    pub u: bool,
    pub sup: bool,
    pub sub: bool,
}

impl Look {
    fn of(s: &Segment) -> Look {
        Look { b: s.b == Some(true), i: s.i == Some(true), u: s.u, sup: s.sup, sub: s.sub }
    }

    /// Le même, sans exposant ni indice.
    pub fn flat(self) -> Look {
        Look { sup: false, sub: false, ..self }
    }
}

/// Un signe de Word qu'on ne coupe pas ; sans signe, une fin de paragraphe.
#[derive(Debug, Clone)]
pub(super) struct Said {
    pub units: Range<usize>,
    pub para: usize,
    /// Ses caractères dans `Para::text`.
    pub at: Range<usize>,
}

impl Said {
    pub fn is_end(&self) -> bool {
        self.units.is_empty()
    }
}

/// Le texte de Word, avec de quoi en relire chaque caractère.
pub(super) struct Script<'a> {
    pub model: &'a DocModel,
    pub units: &'a [Unit],
    /// Caractères de chaque paragraphe.
    chars: Vec<Vec<char>>,
    /// Ceux que tient chaque champ.
    fields: Vec<Vec<Range<usize>>>,
    /// Où commence le texte des titres dont Word tape le numéro.
    typed: HashMap<usize, usize>,
}

impl<'a> Script<'a> {
    pub fn new(model: &'a DocModel, page: &'a Page, numbers: &Numbers) -> Script<'a> {
        let typed = numbers.typed.iter().map(|(p, n)| (*p, n.body)).collect();
        Script { model, units: &page.doc.units, chars: model.paragraphs.iter().map(|p| p.text.chars().collect()).collect(), fields: model.paragraphs.iter().map(fields).collect(), typed }
    }

    /// Où commence le texte d'un paragraphe : après son numéro.
    pub fn body(&self, para: usize) -> usize {
        self.typed.get(&para).copied().unwrap_or(0)
    }

    /// Le champ que touchent ces caractères.
    fn field(&self, para: usize, at: &Range<usize>) -> Option<&Range<usize>> {
        self.fields[para].iter().find(|f| f.start < at.end && at.start < f.end)
    }

    pub fn raw(&self, para: usize, at: Range<usize>) -> String {
        self.chars[para].get(at).map_or(String::new(), |c| c.iter().collect())
    }

    /// Le blanc entre deux signes d'un même paragraphe ; vide s'ils se
    /// touchent.
    pub fn blank(&self, para: usize, at: Range<usize>) -> String {
        self.raw(para, at).chars().filter(|c| c.is_whitespace()).collect()
    }

    pub fn len(&self, para: usize) -> usize {
        self.chars[para].len()
    }

    /// Les morceaux que touchent ces caractères.
    pub fn segments(&self, para: usize, at: Range<usize>) -> impl Iterator<Item = (&'a Segment, Range<usize>)> {
        let p: &'a Para = &self.model.paragraphs[para];
        let mut next = 0;
        p.segments.iter().filter_map(move |s| {
            let from = next;
            if !matches!(s.rev, Some("del" | "moveFrom")) {
                next += s.text.chars().count();
            }
            (from < at.end && at.start < next).then_some((s, from..next))
        })
    }

    pub fn segment(&self, said: &Said) -> Option<&'a Segment> {
        self.segments(said.para, said.at.clone()).next().map(|x| x.0)
    }

    pub fn look(&self, said: &Said) -> Look {
        self.segment(said).map_or(Look::default(), Look::of)
    }

    /// L'équation de ce signe, en LaTeX.
    pub fn formula(&self, said: &Said) -> Option<&'a str> {
        self.units[said.units.clone()].first()?.formula?;
        self.segment(said)?.latex.as_deref()
    }

    /// La mise en forme de tout un paragraphe, s'il n'en a qu'une.
    pub fn ground(&self, para: usize) -> Look {
        let text = self.model.paragraphs[para].segments.iter().filter(|s| s.kind == "text" && !s.text.trim().is_empty());
        let looks: Vec<Look> = text.map(Look::of).collect();
        let all = |on: fn(&Look) -> bool| !looks.is_empty() && looks.iter().all(on);
        Look { b: all(|l| l.b), i: all(|l| l.i), u: all(|l| l.u), ..Look::default() }
    }

    /// Le début d'un paragraphe.
    pub fn excerpt(&self, para: usize) -> String {
        excerpt(&self.model.paragraphs[para].text)
    }

    /// Un champ, une équation : on ne le récrit pas s'il peut rester.
    pub fn solid(&self, said: &Said) -> bool {
        !said.is_end() && (self.units[said.units.start].formula.is_some() || self.units[said.units.start].kind == Kind::Cite || self.field(said.para, &said.at).is_some())
    }
}

/// Les champs d'un paragraphe ; Word découpe parfois le texte de l'un d'eux
/// (de l'italique).
fn fields(p: &Para) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = Vec::new();
    let (mut at, mut last) = (0, None);
    for s in p.segments.iter().filter(|s| !matches!(s.rev, Some("del" | "moveFrom"))) {
        let from = at;
        at += s.text.chars().count();
        let here = (s.kind == "field").then_some((&s.label, &s.cite, &s.link));
        match out.last_mut().filter(|_| here.is_some() && here == last) {
            Some(field) => field.end = at,
            None if here.is_some() => out.push(from..at),
            None => {}
        }
        last = here;
    }
    out
}

/// Le numéro d'une légende (« Fig. 1 | ») n'est pas du texte.
fn is_label(page: &Page, unit: usize) -> bool {
    page.doc.sentences.get(page.doc.sentence[unit]).is_some_and(|s| s.label)
}

/// Où il s'écrit dans ce paragraphe.
pub(super) fn label(page: &Page, para: usize) -> Option<Range<usize>> {
    let doc = page.doc;
    let units = || (doc.para_start[para]..doc.para_start[para + 1]).filter(|&u| is_label(page, u) && !doc.units[u].blank());
    Some(doc.spans[units().next()?].start..doc.spans[units().next_back()?].end)
}

/// Est-ce la légende d'un tableau ? D'après son étiquette (« Table 2 »).
pub(super) fn is_table_label(model: &DocModel, page: &Page, para: usize) -> Option<bool> {
    let at = label(page, para)?;
    let said: String = model.paragraphs[para].text.chars().skip(at.start).take(at.len()).collect();
    Some(said.to_lowercase().contains("tab"))
}

/// Les signes de ces paragraphes, et la fin de chacun sauf le dernier.
pub(super) fn said(page: &Page, script: &Script, paras: &Range<usize>) -> Vec<Said> {
    let doc = page.doc;
    let mut out: Vec<Said> = Vec::new();
    for p in paras.clone() {
        for u in (doc.para_start[p]..doc.para_start[p + 1]).filter(|&u| !doc.units[u].blank() && !is_label(page, u) && doc.spans[u].start >= script.body(p)) {
            let (formula, at) = (doc.units[u].formula, doc.spans[u].clone());
            // Un champ se garde ou se récrit en entier.
            let field = script.field(p, &at);
            match out.last_mut().filter(|last| last.para == p && !last.is_end()) {
                Some(last) if formula.is_some() && doc.units[last.units.start].formula == formula => last.units.end = u + 1,
                Some(last) if field.is_some_and(|f| f.start < last.at.end) => (last.units.end, last.at.end) = (u + 1, last.at.end.max(at.end)),
                _ => out.push(Said { units: u..u + 1, para: p, at: field.map_or(at.clone(), |f| f.start.min(at.start)..f.end.max(at.end)) }),
            }
        }
        if p + 1 < paras.end {
            let end = out.last().filter(|s| s.para == p).map_or(0, |s| s.at.end);
            out.push(Said { units: 0..0, para: p, at: end..script.len(p) });
        }
    }
    out
}

/// Ce qu'écrit un signe du .tex.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Says {
    /// Un atome.
    Atom,
    /// Une équation que Word garde d'un seul tenant.
    Equation,
    /// Ce qu'une macro du projet imprime autour de son texte : « [[ ».
    Literal(String),
    /// Une fin de paragraphe.
    End,
}

#[derive(Debug, Clone)]
pub(super) struct Sign {
    pub says: Says,
    pub atoms: Range<usize>,
    /// Le blanc qui le précède.
    pub blank: Option<usize>,
}

/// Les signes de ces blocs, une fin de paragraphe entre deux. `whole` dit
/// quelles équations Word garde d'un seul tenant, `joined` si deux blocs qui
/// peuvent se suivre font un seul paragraphe.
pub(super) fn signs(page: &Page, blocks: &[Block], whole: impl Fn(&Range<usize>) -> bool, joined: impl Fn(usize) -> bool) -> Vec<Sign> {
    let tex = page.tex;
    let mut out: Vec<Sign> = Vec::new();
    for (n, block) in blocks.iter().enumerate() {
        let mut blank = None;
        if n > 0 && block.follows && joined(n) {
            blank = Some(block.atoms.start);
        } else if n > 0 {
            out.push(Sign { says: Says::End, atoms: block.atoms.start..block.atoms.start, blank: None });
        }
        let mut k = block.atoms.start;
        while k < block.atoms.end {
            let a = &tex.atoms[k];
            let mut literal = |text: &str, blank: &mut Option<usize>| {
                if !text.is_empty() {
                    out.push(Sign { says: Says::Literal(text.into()), atoms: k..k + 1, blank: blank.take() });
                }
            };
            match a.kind {
                Kind::Space => blank = Some(k),
                Kind::Silent => {}
                Kind::Open if a.math.is_none() => literal(tex.frame(a).map_or("", |f| f.0.as_str()), &mut blank),
                Kind::Close if a.math.is_none() => {
                    let open = page.pair[k].map(|o| &tex.atoms[o]);
                    literal(open.and_then(|o| tex.frame(o)).map_or("", |f| f.1.as_str()), &mut blank);
                }
                _ => {
                    if let Some(equation) = page.equation(k).filter(|e| whole(e)) {
                        k = equation.end;
                        out.push(Sign { says: Says::Equation, atoms: equation, blank: blank.take() });
                        continue;
                    }
                    if !matches!(a.kind, Kind::Open | Kind::Close) {
                        out.push(Sign { says: Says::Atom, atoms: k..k + 1, blank: blank.take() });
                    }
                }
            }
            k += 1;
        }
    }
    out
}

/// La mise en forme de chaque atome, d'après les groupes qui l'entourent.
pub(super) fn looks(page: &Page) -> Vec<Look> {
    let tex = page.tex;
    let mut open = vec![Look::default()];
    let mut out = Vec::with_capacity(tex.atoms.len());
    for (k, a) in tex.atoms.iter().enumerate() {
        let now = *open.last().unwrap_or(&Look::default());
        let source = tex.source(a);
        match a.kind {
            Kind::Open => open.push(styled(now, command_name(source))),
            Kind::Close if page.pair[k].is_some() && open.len() > 1 => {
                open.pop();
            }
            Kind::Silent => {
                for command in source.split('\\').skip(1).map(command_name) {
                    if let (Some(last), Some(declared)) = (open.last_mut(), DECLARED.iter().find(|d| d.0 == command)) {
                        *last = styled(*last, declared.1);
                    }
                }
            }
            _ => {}
        }
        out.push(now);
    }
    out
}

/// Déclarations qui valent jusqu'à la fin du groupe, et leur commande.
const DECLARED: [(&str, &str); 8] =
    [("bfseries", "textbf"), ("bf", "textbf"), ("itshape", "textit"), ("it", "textit"), ("slshape", "textit"), ("em", "emph"), ("normalfont", "textnormal"), ("upshape", "textup")];

fn styled(look: Look, command: &str) -> Look {
    match command {
        "emph" => Look { i: !look.i, ..look },
        "textit" | "textsl" => Look { i: true, ..look },
        "textbf" => Look { b: true, ..look },
        "underline" | "uline" => Look { u: true, ..look },
        "textup" => Look { i: false, ..look },
        "textmd" => Look { b: false, ..look },
        "textnormal" => Look::default(),
        _ => look,
    }
}
