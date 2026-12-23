//! Ce qui change d'un paragraphe de Word à ce que dit le .tex, mot à mot.
//!
//! Un signe qui dit la même chose des deux côtés ne bouge pas, même si Word
//! l'écrit autrement (une citation, un numéro de figure, une équation). Un
//! mot gardé seul entre deux passages récrits part avec eux : une retouche se
//! lit d'un trait.

use super::blocks::Block;
use super::formula::{canonical, formula_at, formula_source};
use super::pairs::Pair;
use super::signs::{Look, Said, Says, Script, Sign, said, signs};
use super::typed::{letters, typed, typed_in};
use super::voice::{Doubt, Tok, Voice, number_in};
use crate::feedback::latex::{command_name, is_worded};
use crate::feedback::locate::Finder;
use crate::feedback::merge::Page;
use crate::feedback::tex::{Kind, target};
use crate::feedback::word::{exact, text_of};
use crate::link::address;
use crate::paste::RunIn;
use std::collections::{HashMap, HashSet};
use std::ops::Range;

/// Des caractères qui partent, et ce qui vient à leur place.
#[derive(Debug, Clone)]
pub(super) struct Change {
    /// (paragraphe, caractère)
    pub from: (usize, usize),
    pub to: (usize, usize),
    /// Un seul élément : le texte reste dans son paragraphe.
    pub new: Vec<Vec<RunIn>>,
    /// Où le .tex le dit.
    pub atom: Option<usize>,
}

impl Change {
    /// Rien ne vient à la place.
    pub fn is_blank(&self) -> bool {
        self.new.len() < 2 && self.new.iter().flatten().all(RunIn::is_blank)
    }
}

/// Un lien de Word, désigné par ses premiers caractères une fois le reste
/// récrit, et où il doit mener.
#[derive(Debug, Clone)]
pub(super) struct Lead {
    pub para: usize,
    pub at: Range<usize>,
    pub url: String,
}

/// Au-delà de tant de couples, un passage est récrit d'un bloc.
const CELLS: usize = 4_000_000;

pub(super) struct Differ<'a, 'p> {
    pub page: &'a Page<'p>,
    pub script: &'a Script<'a>,
    pub voice: &'a Voice<'a, 'p>,
    pub finder: Finder<'a>,
}

/// Un paragraphe avant et après, et les signes qui se répondent.
struct Draft {
    said: Vec<Said>,
    target: Vec<Tok>,
    same: Vec<(usize, usize)>,
    doubts: Vec<Doubt>,
}

impl Differ<'_, '_> {
    /// Ce qui change dans ces paragraphes, dans l'ordre, ce qu'on n'a pas su
    /// écrire à coup sûr, et les liens qui mènent ailleurs.
    pub fn changes(&mut self, blocks: &[Block], pair: &Pair) -> (Vec<Change>, Vec<Doubt>, Vec<Lead>) {
        let blocks = &blocks[pair.blocks.clone()];
        let draft = self.draft(blocks, &pair.paras);
        let same = self.tidy(&draft);
        let (changes, doubts) = self.write(&draft, &same, &pair.paras);
        (changes, doubts, self.leads(&draft, &same, blocks[0].atoms.start..blocks[blocks.len() - 1].atoms.end))
    }

    /// Les liens que Word garde et que le .tex fait mener ailleurs.
    fn leads(&self, d: &Draft, same: &[(usize, usize)], atoms: Range<usize>) -> Vec<Lead> {
        let tex = self.page.tex;
        let lead = |k: usize| {
            let shown = target(tex.source(&tex.atoms[k]))?;
            let url = address(&shown).ok()?;
            let inside = k..self.page.pair[k].unwrap_or(k + 1);
            let kept = same.iter().filter(|(_, i)| inside.contains(&d.target[*i].atom));
            let (said, to, i) = kept.filter_map(|&(j, i)| Some((&d.said[j], self.script.segment(&d.said[j])?.link.as_ref()?, i))).next()?;
            // Une adresse qui se lit est un lien d'un bout à l'autre.
            let whole = tex.atoms[k].kind == Kind::Ref && (i == 0 || d.target[i - 1].atom != k);
            let len = if whole { shown.chars().count() } else { 1 };
            (*to != url).then_some(Lead { para: said.para, at: said.at.start..said.at.start + len, url })
        };
        atoms.filter_map(lead).collect()
    }

    /// Le texte d'un paragraphe que Word n'a pas encore, sur le ton du
    /// paragraphe `like`.
    pub fn fresh(&self, blocks: &[Block], like: usize) -> (Vec<Vec<RunIn>>, Vec<Doubt>) {
        let signs = signs(self.page, blocks, |equation| self.voice.is_whole(equation), |_| true);
        let ground = self.script.ground(like);
        let (mut toks, mut doubts) = (Vec::new(), Vec::new());
        for (n, sign) in signs.iter().enumerate() {
            let before = self.voice.before(n.checked_sub(1).map(|n| &signs[n]), sign);
            toks.extend(self.voice.write(sign, before, &mut doubts));
        }
        for tok in toks.iter_mut().filter(|t| self.voice.look(t.atom) == Look::default()) {
            tok.look = Look { b: ground.b, i: ground.i || tok.look.i, u: ground.u, ..tok.look };
        }
        (runs_of(&toks, ""), doubts)
    }

    fn draft(&mut self, blocks: &[Block], paras: &Range<usize>) -> Draft {
        let page = self.page;
        let doc = page.doc;
        let said = said(page, self.script, paras);
        let atoms = blocks[0].atoms.start..blocks[blocks.len() - 1].atoms.end;
        let units = doc.para_start[paras.start]..doc.para_start[paras.end];
        let near = || units.clone().filter_map(|u| Some((u, page.atom[u].filter(|k| atoms.contains(k))?))).collect();
        let mut links: HashMap<usize, usize> = self.finder.pairs(units.clone(), &atoms).map_or_else(near, |all| all.into_iter().collect());
        self.surrounded(&units, &atoms, &mut links);
        let typed = self.typed(&units, &atoms, &mut links);
        let mut back: HashMap<usize, usize> = HashMap::new();
        links.iter().for_each(|(&u, &k)| {
            back.entry(k).and_modify(|v| *v = u.min(*v)).or_insert(u);
        });
        let whole = |equation: &Range<usize>| {
            let there = equation.clone().find_map(|k| back.get(&k));
            typed.contains(&equation.start) || self.voice.is_built(equation) || there.map_or_else(|| self.voice.is_whole(equation), |&u| doc.units[u].formula.is_some())
        };
        let joined = |n: usize| {
            let at = blocks[n].atoms.start;
            let left = (atoms.start..at).rev().find_map(|k| back.get(&k));
            let right = (at..atoms.end).find_map(|k| back.get(&k));
            left.zip(right).is_none_or(|(&u, &v)| doc.para_of(u) == doc.para_of(v))
        };
        let signs = signs(page, blocks, whole, joined);
        let kept = self.kept(&said, &signs, &links);
        let (mut target, mut same, mut doubts): (Vec<Tok>, Vec<(usize, usize)>, Vec<Doubt>) = Default::default();
        let mut kept = kept.into_iter().peekable();
        let mut i = 0;
        while i < signs.len() {
            let last = i.checked_sub(1).map(|n| &signs[n]);
            let mut before = self.voice.before(last, &signs[i]);
            let Some((words, tex)) = kept.next_if(|(_, tex)| tex.start == i) else {
                target.extend(self.voice.write(&signs[i], before, &mut doubts));
                i += 1;
                continue;
            };
            let sign = &page.tex.atoms[signs[i].atoms.start];
            if sign.kind == Kind::Ref && sign.shown.is_empty() && !said[words.clone()].iter().any(|s| self.script.raw(s.para, s.at.clone()).contains(char::is_alphanumeric)) {
                doubts.push(Doubt { kind: "ref", text: page.tex.source(sign).into(), atom: signs[i].atoms.start });
            }
            for j in words.clone() {
                let gap = j.checked_sub(1).filter(|&g| said[g].para == said[j].para).map(|g| self.script.blank(said[j].para, said[g].at.end..said[j].at.start));
                // Word met des blancs dans une équation, LaTeX non.
                let inside = j > words.start || (same.last() == Some(&(j.wrapping_sub(1), target.len().wrapping_sub(1))) && self.together(last, &signs[i]));
                if inside {
                    before = gap.unwrap_or_default();
                }
                same.push((j, target.len()));
                target.push(self.own(&said[j], std::mem::take(&mut before), signs[i].atoms.start));
            }
            i = tex.end;
        }
        let mut draft = Draft { said, target, same, doubts };
        self.fill(&mut draft);
        draft
    }

    /// Une citation que Word écrit déjà avec ce qui l'entoure : « (Roy 2021,
    /// §12.2) » est d'un seul tenant.
    fn surrounded(&self, units: &Range<usize>, atoms: &Range<usize>, links: &mut HashMap<usize, usize>) {
        let (tex, doc) = (self.page.tex, self.page.doc);
        let mut next = units.start;
        for k in atoms.clone().filter(|&k| tex.atoms[k].kind == Kind::Cite) {
            let source = tex.source(&tex.atoms[k]);
            let (before, after) = self.voice.options(source);
            if before.is_empty() && after.is_empty() {
                continue;
            }
            let Some(text) = self.voice.cites_like(source, &tex.atoms[k].shown).map(|t| dense(&t)) else { continue };
            let whole = (next..units.end).filter(|&u| !doc.units[u].blank()).find_map(|from| {
                let mut size = 0;
                let to = 1 + (from..doc.para_start[doc.para_of(from) + 1]).find(|&v| {
                    size += dense(&doc.units[v].text).len();
                    size >= text.len()
                })?;
                (dense(&text_of(&doc.units[from..to])) == text).then_some(from..to)
            });
            let Some(whole) = whole else { continue };
            next = whole.end;
            links.retain(|_, a| *a != k);
            links.extend(whole.map(|v| (v, k)));
        }
    }

    /// Les équations que Word écrit en toutes lettres : « R̂ ≤ 1.01 »,
    /// « (1/22) Σ B_g ». Tous leurs signes leur répondent ; rend où chacune
    /// commence.
    fn typed(&self, units: &Range<usize>, atoms: &Range<usize>, links: &mut HashMap<usize, usize>) -> HashSet<usize> {
        let all = &self.page.doc.units;
        let mut out = HashSet::new();
        let (mut k, mut next) = (atoms.start, units.start);
        while k < atoms.end {
            let Some(equation) = self.page.equation(k) else {
                k += 1;
                continue;
            };
            k = equation.end;
            let Some(form) = typed(&formula_at(self.page.tex, &equation)) else { continue };
            // Entre ce qui se répond avant elle et après elle.
            let from = links.iter().filter(|(_, a)| **a < equation.start).map(|(u, _)| u + 1).max().unwrap_or(next).max(next);
            let to = links.iter().filter(|(_, a)| **a >= equation.end).map(|(u, _)| *u).min().unwrap_or(units.end);
            let size = letters(&form);
            let run = |from: usize| {
                let mut said = 0;
                let ends = (from..to).take_while(|&u| all[u].formula.is_none()).take_while(|&u| {
                    said += letters(all[u].latex.as_deref().unwrap_or(&all[u].text));
                    said <= size
                });
                let ends: Vec<usize> = ends.filter(|&u| !all[u].blank()).collect();
                ends.into_iter().rev().map(|u| from..u + 1).find(|r| typed_in(&all[r.clone()]).as_ref() == Some(&form))
            };
            let known = |r: &Range<usize>| r.clone().filter(|u| links.get(u).is_some_and(|a| equation.contains(a))).count();
            let Some(run) = (from..to).filter(|&u| !all[u].blank()).filter_map(run).rev().max_by_key(known) else { continue };
            next = run.end;
            links.retain(|_, a| !equation.contains(a));
            links.extend(run.map(|u| (u, equation.start)));
            out.insert(equation.start);
        }
        out
    }

    /// Deux signes d'une même équation.
    fn together(&self, last: Option<&Sign>, sign: &Sign) -> bool {
        let atoms = &self.page.tex.atoms;
        let at = |s: &Sign| (atoms[s.atoms.start].file, atoms[s.atoms.start].math);
        last.is_some_and(|l| at(l) == at(sign) && at(sign).1.is_some())
    }

    /// Un signe de Word, tel quel.
    fn own(&self, said: &Said, before: String, atom: usize) -> Tok {
        let latex = self.script.formula(said).map(String::from);
        let text = if latex.is_some() { String::new() } else { self.script.raw(said.para, said.at.clone()) };
        Tok { before, text, look: self.script.look(said), latex, end: false, atom, form: self.form(said), own: true }
    }

    fn form(&self, said: &Said) -> (Kind, String) {
        if said.is_end() {
            return (Kind::Silent, "¶".into());
        }
        match self.script.formula(said) {
            Some(latex) => (Kind::Math, canonical(latex)),
            None if said.units.len() > 1 => (Kind::Silent, format!("«{}»", self.script.raw(said.para, said.at.clone()))),
            None => (self.script.units[said.units.start].kind, self.script.units[said.units.start].exact.clone()),
        }
    }

    /// Les signes qui disent la même chose des deux côtés : (signes de Word,
    /// signes du .tex).
    fn kept(&self, said: &[Said], signs: &[Sign], links: &HashMap<usize, usize>) -> Vec<(Range<usize>, Range<usize>)> {
        let mut sign_of: HashMap<usize, usize> = HashMap::new();
        for (i, s) in signs.iter().enumerate().filter(|(_, s)| matches!(s.says, Says::Atom | Says::Equation)) {
            s.atoms.clone().for_each(|k| {
                sign_of.insert(k, i);
            });
        }
        let mut out: Vec<(Range<usize>, Range<usize>)> = Vec::new();
        for (j, s) in said.iter().enumerate() {
            let hits: Vec<usize> = s.units.clone().filter_map(|u| links.get(&u)).filter_map(|k| sign_of.get(k)).copied().collect();
            let (Some(&first), Some(&last)) = (hits.iter().min(), hits.iter().max()) else { continue };
            match out.last_mut() {
                Some((words, tex)) if *tex == (first..last + 1) && words.end == j => words.end = j + 1,
                Some((_, tex)) if first < tex.end => {}
                _ => out.push((j..j + 1, first..last + 1)),
            }
        }
        out.retain(|(words, tex)| match (&said[words.clone()], &signs[tex.clone()]) {
            ([field], [_, _, ..]) if self.script.formula(field).is_none() => self.spells(field, &signs[tex.clone()], links),
            (said, signs) => self.agrees(said, signs),
        });
        out
    }

    /// Un champ qui tient plusieurs signes : dit-il chacun d'eux ?
    fn spells(&self, field: &Said, signs: &[Sign], links: &HashMap<usize, usize>) -> bool {
        let doc = self.page.doc;
        let mut units = field.units.clone().filter(|&u| !doc.units[u].blank()).peekable();
        let told = signs.iter().all(|sign| {
            let from = units.peek().copied().unwrap_or_default();
            let mut to = from;
            while let Some(u) = units.next_if(|u| links.get(u).is_some_and(|k| sign.atoms.contains(k))) {
                to = u + 1;
            }
            from < to && self.agrees(&[Said { units: from..to, para: field.para, at: doc.spans[from].start..doc.spans[to - 1].end }], std::slice::from_ref(sign))
        });
        told && units.peek().is_none()
    }

    fn agrees(&self, said: &[Said], signs: &[Sign]) -> bool {
        let tex = self.page.tex;
        let units = &self.page.doc.units[said[0].units.start..said[said.len() - 1].units.end];
        if let [one] = said
            && let Some(latex) = self.script.formula(one)
        {
            let (first, last) = (&tex.atoms[signs[0].atoms.start], &tex.atoms[signs[signs.len() - 1].atoms.end - 1]);
            if first.file != last.file || first.start > last.end {
                return false;
            }
            let source = &tex.files[first.file].text[first.start..last.end];
            return canonical(latex) == canonical(&formula_source(source));
        }
        let [sign] = signs else { return false };
        if sign.says == Says::Equation {
            return typed_in(units).is_some_and(|said| typed(&formula_at(tex, &sign.atoms)) == Some(said));
        }
        let a = &tex.atoms[sign.atoms.start];
        let shown: String = units.iter().map(|u| u.exact.as_str()).collect();
        let raw = || -> String { said.iter().map(|s| self.script.raw(s.para, s.at.clone())).collect() };
        let bare_script = |t: &str| t.trim_start_matches(['_', '^']).to_string();
        match a.kind {
            Kind::Word | Kind::Math => shown == exact(a.kind, &a.shown) || bare_script(&shown) == bare_script(&a.shown),
            Kind::Mark => shown == exact(a.kind, &a.shown) || self.voice.usual(a).is_some_and(|usual| usual == raw()),
            Kind::Cite => self.cites(units, said, a.shown.split(',').collect(), tex.source(a)),
            // « Figure 2 » et « Fig. 2 » : le même numéro.
            Kind::Ref if is_worded(tex.source(a)) => self.voice.number(a).is_none_or(|n| number_in(&n) == number_in(&raw())),
            Kind::Ref if a.shown.is_empty() => self.voice.number(a).is_none_or(|n| n.split_whitespace().collect::<String>() == raw().split_whitespace().collect::<String>()),
            Kind::Ref => shown.replace(' ', "") == exact(a.kind, &a.shown).replace(' ', ""),
            _ => false,
        }
    }

    /// Cette citation de Word nomme-t-elle ces ouvrages, et eux seuls ?
    fn cites(&self, units: &[crate::feedback::word::Unit], said: &[Said], keys: Vec<&str>, source: &str) -> bool {
        let known = &self.page.known;
        let doc = self.page.doc;
        let at = said[0].units.start..said[said.len() - 1].units.end;
        let Some(run) = known.authors.runs_ending(&doc.units, doc.para_start[said[0].para], at.end).into_iter().find(|r| r.units == at) else {
            return self.voice.cites_like(source, &keys.join(",")).is_some_and(|text| dense(&text) == dense(&text_of(units)));
        };
        let (before, after) = self.voice.options(source);
        let mut left = keys;
        run.items.iter().all(|item| {
            let hit = left.iter().position(|key| self.voice.is_work(item, key));
            hit.map(|n| left.remove(n)).is_some()
        }) && left.is_empty()
            && run.form == known.form(command_name(source))
            && run.prefix.trim() == before.trim()
            && after.is_empty()
    }

    /// Entre deux signes gardés, ceux qui s'écrivent pareil.
    fn fill(&self, d: &mut Draft) {
        let forms: Vec<(Kind, String)> = d.said.iter().map(|s| self.form(s)).collect();
        let (mut j, mut i) = (0, 0);
        let mut all = Vec::new();
        for (b, t) in d.same.iter().copied().chain([(d.said.len(), d.target.len())]) {
            if j < b && i < t && (b - j) * (t - i) <= CELLS {
                all.extend(common(&forms[j..b], &d.target[i..t]).into_iter().map(|(x, y)| (j + x, i + y)));
            }
            if b < d.said.len() {
                all.push((b, t));
            }
            (j, i) = (b + 1, t + 1);
        }
        d.same = all;
    }

    /// Un blanc sépare-t-il le signe `j` de Word du précédent ?
    fn apart(&self, said: &[Said], j: usize) -> bool {
        j > 0 && !said[j].is_end() && !said[j - 1].is_end() && said[j - 1].para == said[j].para && !self.script.blank(said[j].para, said[j - 1].at.end..said[j].at.start).is_empty()
    }

    /// Suites de signes gardés qui se touchent des deux côtés.
    fn runs(&self, d: &Draft, same: &[(usize, usize)]) -> Vec<Range<usize>> {
        let mut out: Vec<Range<usize>> = Vec::new();
        for (n, &(j, i)) in same.iter().enumerate() {
            let follows = n > 0 && same[n - 1] == (j.wrapping_sub(1), i.wrapping_sub(1)) && self.apart(&d.said, j) != d.target[i].before.is_empty();
            // Une équation, un champ, une fin de paragraphe restent.
            let fixed = |n: usize| d.said[same[n].0].is_end() || self.script.solid(&d.said[same[n].0]);
            match out.last_mut() {
                Some(run) if follows && !fixed(n) && !fixed(n - 1) => run.end = n + 1,
                _ => out.push(n..n + 1),
            }
        }
        out
    }

    /// Les signes gardés, sauf ceux qui hacheraient la lecture : la moitié
    /// d'un nombre, un mot isolé entre deux passages récrits.
    fn tidy(&self, d: &Draft) -> Vec<(usize, usize)> {
        let word = |f: &(Kind, String)| f.0 == Kind::Word;
        let digits = |f: &(Kind, String)| f.0 == Kind::Word && f.1.chars().all(char::is_numeric);
        let point = |f: &(Kind, String)| f.0 == Kind::Mark && matches!(f.1.as_str(), "." | ",");
        let glued = |a: &(Kind, String), b: &(Kind, String), c: Option<&(Kind, String)>, z: Option<&(Kind, String)>| {
            word(a) && word(b) || digits(a) && point(b) && c.is_some_and(digits) || point(a) && digits(b) && z.is_some_and(digits)
        };
        let forms: Vec<(Kind, String)> = d.said.iter().map(|s| self.form(s)).collect();
        // Chaque signe tient-il au suivant ?
        let held_old: Vec<bool> =
            (0..forms.len()).map(|j| j + 1 < forms.len() && !d.said[j].is_end() && !d.said[j + 1].is_end() && !self.apart(&d.said, j + 1) && glued(&forms[j], &forms[j + 1], forms.get(j + 2), j.checked_sub(1).map(|z| &forms[z]))).collect();
        let t = &d.target;
        let held_new: Vec<bool> = (0..t.len()).map(|i| i + 1 < t.len() && t[i + 1].before.is_empty() && glued(&t[i].form, &t[i + 1].form, t.get(i + 2).map(|x| &x.form), i.checked_sub(1).map(|z| &t[z].form))).collect();
        let mut same = d.same.clone();
        loop {
            let old: HashMap<usize, usize> = same.iter().copied().collect();
            let n = same.len();
            same.retain(|&(j, i)| {
                let next = old.get(&(j + 1)) == Some(&(i + 1));
                let last = j > 0 && i > 0 && old.get(&(j - 1)) == Some(&(i - 1));
                (next || !held_old[j] && !held_new[i]) && (last || !(j > 0 && held_old[j - 1]) && !(i > 0 && held_new[i - 1]))
            });
            if same.len() == n {
                break;
            }
        }
        let size_old = |r: Range<usize>| -> usize { r.map(|j| d.said[j].at.len() + usize::from(self.apart(&d.said, j))).sum() };
        let size_new = |r: Range<usize>| -> usize { r.map(|i| t[i].text.chars().count().max(usize::from(t[i].latex.is_some())) + usize::from(!t[i].before.is_empty())).sum() };
        loop {
            let runs = self.runs(d, &same);
            let edge = |n: Option<usize>| n.map_or((d.said.len(), t.len()), |n| same[runs[n].start]);
            let end = |n: Option<usize>| n.map_or((0, 0), |n| (same[runs[n].end - 1].0 + 1, same[runs[n].end - 1].1 + 1));
            let gap = |from: (usize, usize), to: (usize, usize)| size_old(from.0..to.0).max(size_new(from.1..to.1));
            let lone = |n: &usize| -> Option<usize> {
                let run = &runs[*n];
                if run.len() == 1 && (d.said[same[run.start].0].is_end() || self.script.solid(&d.said[same[run.start].0])) {
                    return None;
                }
                let size = size_old(same[run.start].0..same[run.end - 1].0 + 1);
                let left = gap(end(n.checked_sub(1)), edge(Some(*n)));
                let right = gap(end(Some(*n)), edge(Some(*n + 1).filter(|n| *n < runs.len())));
                (size <= left.min(right)).then_some(size)
            };
            let Some(n) = (0..runs.len()).filter(|n| lone(n).is_some()).min_by_key(|n| lone(n)) else { return same };
            same.drain(runs[n].clone());
        }
    }

    fn write(&self, d: &Draft, same: &[(usize, usize)], paras: &Range<usize>) -> (Vec<Change>, Vec<Doubt>) {
        let head = |p: usize| d.said.iter().find(|s| s.para == p && !s.is_end()).map_or(0, |s| s.at.start);
        let tail = |p: usize| d.said.iter().rfind(|s| s.para == p && !s.is_end()).map_or(0, |s| s.at.end);
        let mut out = Vec::new();
        // Ce qu'un renvoi d'avant a déjà écrit faute de mieux se redit.
        let mut doubts = d.doubts.clone();
        let mut last: Option<(usize, usize)> = None;
        for next in same.iter().copied().map(Some).chain([None]) {
            let (j, i) = last.map_or((0, 0), |(j, i)| (j + 1, i + 1));
            let (b, t) = next.unwrap_or((d.said.len(), d.target.len()));
            let follows = j == b && i == t;
            let blank = next.is_some_and(|(b, t)| last.is_some() && self.apart(&d.said, b) == d.target[t].before.is_empty());
            if follows && !blank {
                last = next;
                continue;
            }
            let from = match last.map(|(j, _)| &d.said[j]) {
                None => (paras.start, head(paras.start)),
                Some(s) if s.is_end() => (s.para + 1, head(s.para + 1)),
                Some(s) => (s.para, s.at.end),
            };
            let to = next.map_or((paras.end - 1, tail(paras.end - 1)), |(b, _)| (d.said[b].para, d.said[b].at.start));
            let trail = next.filter(|_| last.is_some() || i < t).map_or(String::new(), |(_, t)| d.target[t].before.clone());
            if let Some(change) = self.change(d, same, from, to, i..t, trail) {
                doubts.extend(self.released(&d.said[j..b], &d.target[i..t]));
                out.push(change);
            }
            last = next;
        }
        (out, doubts)
    }

    /// Une citation que Zotero ou EndNote tenait, récrite en clair.
    fn released(&self, said: &[Said], new: &[Tok]) -> Option<Doubt> {
        said.iter().filter_map(|s| self.script.segment(s)).find(|s| s.kind == "field" && matches!(s.label.as_deref(), Some("zotero" | "endnote")))?;
        let atom = new.iter().find(|t| self.page.tex.atoms[t.atom].kind == Kind::Cite)?.atom;
        let text: String = new.iter().filter(|t| t.atom == atom).map(|t| format!("{}{}", t.before, t.text)).collect();
        Some(Doubt { kind: "field", text: text.trim().into(), atom })
    }

    /// Une retouche, sans les blancs qu'elle a en commun avec ce qu'elle
    /// remplace.
    fn change(&self, d: &Draft, same: &[(usize, usize)], mut from: (usize, usize), mut to: (usize, usize), toks: Range<usize>, mut trail: String) -> Option<Change> {
        let raw = |at: Range<usize>, p: usize| self.script.raw(p, at);
        let mut new: Vec<Tok> = d.target[toks.clone()].to_vec();
        let head = |p: usize, at: usize, to: usize| raw(at..to, p).chars().take_while(|c| c.is_whitespace()).count();
        let limit = if from.0 == to.0 { to.1 } else { self.script.len(from.0) };
        let lead = new.first().map_or(!trail.is_empty(), |t| !t.before.is_empty());
        let blanks = head(from.0, from.1, limit);
        if lead && blanks > 0 {
            from.1 += blanks;
            match new.first_mut() {
                Some(first) => first.before.clear(),
                None => trail.clear(),
            }
        }
        let start = if from.0 == to.0 { from.1 } else { 0 };
        let blanks = raw(start..to.1, to.0).chars().rev().take_while(|c| c.is_whitespace()).count();
        if !trail.is_empty() && blanks > 0 {
            to.1 -= blanks;
            trail.clear();
        }
        if from == to && new.is_empty() && trail.is_empty() {
            return None;
        }
        // La mise en forme du voisin gardé, là où le .tex n'en change pas.
        let near = same.iter().rfind(|(_, i)| *i < toks.start).filter(|(j, _)| d.said[*j].para == from.0).or_else(|| same.iter().find(|(_, i)| *i >= toks.end)).filter(|(j, _)| !d.said[*j].is_end());
        let near = near.map(|&(j, i)| (self.voice.look(d.target[i].atom), self.script.look(&d.said[j]).flat()));
        let atom = d.target.get(toks.start).or(d.target.last()).map(|t| t.atom);
        for tok in new.iter_mut().filter(|t| !t.own) {
            let asked = self.voice.look(tok.atom);
            if let Some((_, theirs)) = near.filter(|(tex, _)| *tex == asked) {
                tok.look = Look { sup: tok.look.sup, sub: tok.look.sub, i: theirs.i || tok.look.i && !asked.i, ..theirs };
            }
        }
        Some(Change { from, to, new: runs_of(&new, &trail), atom })
    }
}

/// Un texte sans ses blancs : Word n'en montre pas entre deux phrases.
fn dense(text: &str) -> String {
    text.split_whitespace().collect()
}

/// Le texte neuf, morceau par morceau, un élément par paragraphe.
pub(super) fn runs_of(toks: &[Tok], trail: &str) -> Vec<Vec<RunIn>> {
    let mut out: Vec<Vec<RunIn>> = vec![Vec::new()];
    let mut last = Look::default();
    let push = |out: &mut Vec<Vec<RunIn>>, text: &str, look: Look| {
        let run = RunIn { text: text.into(), b: look.b, i: look.i, u: look.u, sup: look.sup, sub: look.sub, latex: None };
        let Some(line) = out.last_mut().filter(|_| !text.is_empty()) else { return };
        match line.last_mut() {
            Some(r) if r.latex.is_none() && (r.b, r.i, r.u, r.sup, r.sub) == (run.b, run.i, run.u, run.sup, run.sub) => r.text.push_str(text),
            _ => line.push(run),
        }
    };
    for tok in toks {
        if tok.end {
            out.push(Vec::new());
            continue;
        }
        // Un blanc n'est souligné ou en gras qu'entre deux mots qui le sont.
        let both = Look { b: last.b && tok.look.b, i: last.i && tok.look.i, u: last.u && tok.look.u, sup: false, sub: false };
        push(&mut out, &tok.before, both);
        match &tok.latex {
            Some(latex) => {
                if let Some(line) = out.last_mut() {
                    line.push(RunIn { latex: Some(latex.clone()), ..RunIn::default() });
                }
            }
            None => push(&mut out, &tok.text, tok.look),
        }
        last = tok.look;
    }
    push(&mut out, trail, last.flat());
    out
}

/// La plus longue suite commune, comptée en lettres.
fn common(old: &[(Kind, String)], new: &[Tok]) -> Vec<(usize, usize)> {
    let same = |j: usize, i: usize| old[j] == new[i].form;
    let weight = |j: usize| if old[j].0 == Kind::Mark { 1 } else { 1 + old[j].1.chars().count().min(12) as u32 };
    let (n, m) = (old.len(), new.len());
    let w = m + 1;
    let mut best = vec![0u32; (n + 1) * w];
    for j in (0..n).rev() {
        for i in (0..m).rev() {
            best[j * w + i] = if same(j, i) { best[(j + 1) * w + i + 1] + weight(j) } else { best[(j + 1) * w + i].max(best[j * w + i + 1]) };
        }
    }
    let mut out = Vec::new();
    let (mut j, mut i) = (0, 0);
    while j < n && i < m {
        if same(j, i) {
            out.push((j, i));
            (j, i) = (j + 1, i + 1);
        } else if best[(j + 1) * w + i] >= best[j * w + i + 1] {
            j += 1;
        } else {
            i += 1;
        }
    }
    out
}
