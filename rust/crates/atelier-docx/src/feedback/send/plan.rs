//! Ce qu'il faut faire au Word pour qu'il dise ce que dit le .tex, et ce
//! qu'il restera à y faire à la main.

use super::aside::{dates, dropped, names, notes};
use super::blocks::{Block, What, blocks, run_in};
use super::contents::{Line, bare, contents, reworded};
use super::diff::{Change, Differ, Lead};
use super::formula::{canonical, formula_at};
use super::numbers::{Numbers, numeral};
use super::pairs::{Pair, Pairs, Role, in_order, pairs, roles};
use super::seeds::Seed;
use super::signs::{Said, Script, is_table_label, label};
use super::typed::{ended, typed, typed_alone};
use super::voice::{Voice, is_numbered};
use super::works::{Works, works};
use crate::feedback::locate::Finder;
use crate::feedback::merge::Page;
use crate::feedback::tex::TexText;
use crate::feedback::word;
use crate::format::StyleInfo;
use crate::list_edit::ListSet;
use crate::math;
use crate::model::DocModel;
use crate::paste::RunIn;
use crate::{Result, err};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;
use std::path::PathBuf;

/// Ce que le Word ne dit pas encore comme le .tex.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Left {
    /// `table`, `figure`, `math`, `number`, `cite`, `work`, `ref`, `note`,
    /// `level`, `front` (les auteurs) : ce qui ne s'écrit pas tout seul.
    /// `place` : une figure ou un tableau qui a changé de place. `field` : une
    /// citation que Zotero tenait, écrite en clair. `extra` : ce que le .tex
    /// ne dit plus.
    /// `file` : un fichier du .tex qui ne se lit pas ; rien ne part du Word.
    /// `refused` : un passage que ce Word n'a pas laissé retoucher.
    pub why: &'static str,
    /// Où, dans le LaTeX.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    pub text: String,
}

/// Ce qu'on écrit dans un paragraphe neuf.
#[derive(Debug, Clone)]
pub(super) enum New {
    Text(Vec<Vec<RunIn>>),
    /// Une équation seule sur sa ligne, en LaTeX.
    Equation(String),
    /// Une référence de la liste ; vrai : son adresse est un lien.
    Work(Vec<RunIn>, bool),
}

/// Les paragraphes sont désignés par leur rang dans le Word de départ.
#[derive(Debug, Default)]
pub(super) struct Plan {
    pub fresh: Vec<(Seed, New)>,
    /// Ceux de `fresh` qui entrent dans une liste que leur modèle n'a pas,
    /// liste par liste.
    pub lists: BTreeMap<usize, (ListSet, Vec<usize>)>,
    /// Ceux de `fresh` qui sont des titres d'un niveau que leur modèle n'a
    /// pas, et le style de ce niveau.
    pub styles: Vec<(usize, String)>,
    pub equations: Vec<(usize, String)>,
    pub changes: Vec<Change>,
    pub leads: Vec<Lead>,
    /// Dans une ligne du sommaire, des caractères et ce qui les remplace : le
    /// lien qu'elle est les entoure, on n'en sort pas.
    pub lines: Vec<(usize, Range<usize>, String)>,
    pub left: Vec<Left>,
    /// Les auteurs et les notes, que rien ici ne récrit.
    pub aside: Vec<Left>,
    /// Paragraphes retirés, références retirées.
    pub removed: usize,
    pub unlisted: usize,
}

struct Planner<'a, 'p> {
    page: &'a Page<'p>,
    /// Les styles de paragraphe de ce Word.
    styles: &'a [StyleInfo],
    blocks: &'a [Block],
    roles: &'a [Role],
    pairs: &'a [Pair],
    numbers: &'a Numbers,
    /// Notes que le .tex ne dit plus.
    dropped: Vec<&'a str>,
    differ: Differ<'a, 'p>,
    out: Plan,
}

/// `today` : la date qu'on écrit, « 2026-12-23… ».
pub(super) fn plan(model: &DocModel, styles: &[StyleInfo], tex: &TexText, today: &str) -> Result<Plan> {
    let doc = word::read(model, word::is_french(tex.tokens.iter().map(|t| t.word.as_str())));
    let page = Page::new(&doc, tex);
    if page.overlap().is_stranger() {
        return err("ce document Word ne ressemble pas à cet article");
    }
    if is_numbered(&page) {
        return err("ce Word numérote ses citations : pour l'instant, seules celles qui nomment l'auteur et l'année se renvoient");
    }
    let mut blocks = blocks(&page);
    let titles = run_in(&page, &mut blocks);
    let mut roles = roles(model, &page, &blocks);
    let lines = contents(model, &page, &blocks, &roles);
    lines.iter().for_each(|l| roles[l.para] = Role::Made);
    let found = pairs(model, &page, &blocks, &roles);
    let numbers = Numbers::read(model, &page, &blocks, &roles, &found.pairs);
    let script = Script::new(model, &page, &numbers);
    let voice = Voice::learn(&page, &script, &titles);
    let differ = Differ { page: &page, script: &script, voice: &voice, finder: Finder::new(&doc, tex) };
    let mut p = Planner { page: &page, styles, blocks: &blocks, roles: &roles, pairs: &found.pairs, numbers: &numbers, dropped: dropped(model, tex), differ, out: Plan::default() };
    for pair in &found.pairs {
        match roles[pair.paras.start] {
            // Word présente les auteurs et la date à sa façon.
            Role::Front => {}
            Role::Display => {
                p.equation(pair);
                p.number(pair, p.beside(pair.paras.start));
            }
            role => {
                p.text(pair);
                if role == Role::Caption {
                    p.number(pair, p.labelled(pair.paras.start));
                }
            }
        }
    }
    p.contents(&lines, &found);
    for pair in found.pairs.iter().filter(|pair| roles[pair.paras.start] == Role::Heading) {
        p.counted(pair);
        p.nested(pair);
    }
    numbers.doubtful.iter().for_each(|&b| p.leave("number", blocks[b].atoms.clone()));
    let announced = lines.iter().filter(|l| found.gone.contains(&l.title)).map(|l| l.para);
    let gone: BTreeSet<usize> = found.gone.iter().copied().chain(announced).collect();
    p.out.removed = p.gone(&gone);
    for (run, after) in &found.fresh {
        p.fresh(run.clone(), *after);
    }
    found.tables.iter().for_each(|atoms| p.leave("table", atoms.clone()));
    let spare = found.kept.iter().filter(|&&k| roles[k] != Role::Front).chain(&found.alone);
    spare.for_each(|&k| p.spare(k));
    p.moved();
    for (para, at, text) in dates(model, &roles, tex, today) {
        p.write(para, at, text, None);
    }
    p.works(works(&page, &script, &voice));
    p.out.aside = names(model, &roles, tex).into_iter().chain(notes(model, &page)).collect();
    p.out.left.extend(tex.lost.iter().map(|name| Left { why: "file", file: None, line: None, text: name.clone() }));
    Ok(p.out)
}

impl Planner<'_, '_> {
    fn text(&mut self, pair: &Pair) {
        let (changes, doubts, leads) = self.differ.changes(self.blocks, pair);
        for change in changes {
            self.push(change);
        }
        self.out.leads.extend(leads);
        for d in doubts {
            self.out.left.push(self.at(d.kind, d.atom, d.text));
        }
    }

    fn equation(&mut self, pair: &Pair) {
        let (p, doc) = (pair.paras.start, self.page.doc);
        let atoms = self.blocks[pair.blocks.start].atoms.clone();
        let ours = formula_at(self.page.tex, &atoms);
        let theirs = self.differ.script.model.paragraphs[p].segments.iter().find_map(|s| s.latex.as_deref());
        // Tapée au clavier, elle reste tant qu'elle dit la même chose.
        let units = doc.para_start[p]..doc.para_start[p + 1];
        let spelled = typed_alone(&doc.units[units.clone()]).filter(|_| theirs.is_none());
        let same = match &spelled {
            Some((_, said)) => typed(&ours).is_some_and(|ours| ended(&ours) == said),
            None => canonical(theirs.unwrap_or_default()) == canonical(&ours),
        };
        if same {
            return;
        }
        if math::check_latex(&ours).is_err() {
            return self.leave("math", atoms);
        }
        match spelled {
            Some((at, _)) => {
                let (from, to) = (doc.spans[units.start + at.start].start, doc.spans[units.start + at.end - 1].end);
                let new = vec![vec![RunIn { latex: Some(ours), ..RunIn::default() }]];
                self.push(Change { from: (p, from), to: (p, to), new, atom: Some(atoms.start) });
            }
            None => self.out.equations.push((p, ours)),
        }
    }

    /// Le numéro d'une légende ou d'une équation : LaTeX le calcule, Word
    /// l'écrit à l'endroit `written`.
    fn number(&mut self, pair: &Pair, written: Option<(usize, Range<usize>)>) {
        let blocks = &self.blocks[pair.blocks.clone()];
        // Une équation qui n'a de numéro que d'un côté.
        if blocks[0].what == What::Display && self.is_counted(pair.blocks.start) != written.is_some() && (written.is_some() || self.counts() == Some(true)) {
            return self.leave("number", blocks[0].atoms.clone());
        }
        let ours = blocks.iter().find_map(|b| b.label.as_deref()).and_then(|name| self.page.tex.labels.iter().find(|l| l.name == name));
        let Some((ours, (p, at))) = ours.zip(written) else { return };
        let script = self.differ.script;
        let named = script.raw(p, 0..at.start).to_lowercase().contains("suppl");
        let Some(text) = renumbered(&script.raw(p, at.clone()), &ours.number, named) else { return };
        let atoms = blocks[0].atoms.clone();
        // Word recompte lui-même un champ.
        if script.segments(p, at.clone()).any(|(s, _)| s.kind != "text") {
            return self.leave("number", atoms);
        }
        self.write(p, at, text, Some(atoms.start));
    }

    /// LaTeX donne-t-il un numéro à cette équation ?
    fn is_counted(&self, block: usize) -> bool {
        self.blocks[block].what == What::Display && numbered(self.page.tex.source(&self.page.tex.atoms[self.blocks[block].atoms.start]))
    }

    /// Ce Word montre-t-il les numéros de ses équations ? Rien s'il n'en a
    /// aucune que LaTeX numérote.
    fn counts(&self) -> Option<bool> {
        let shown: Vec<bool> = self.pairs.iter().filter(|p| self.is_counted(p.blocks.start)).map(|p| self.beside(p.paras.start).is_some()).collect();
        (!shown.is_empty()).then(|| shown.contains(&true))
    }

    /// Le numéro d'une section, là où Word le tape.
    fn counted(&mut self, pair: &Pair) {
        let (p, b) = (pair.paras.start, pair.blocks.start);
        let atom = Some(self.blocks[b].atoms.start);
        match (self.numbers.typed.get(&p), self.numbers.number(b)) {
            (Some(n), Some(ours)) if n.number != ours => self.write(p, n.at.clone(), ours.into(), atom),
            (None, Some(_)) => self.write(p, 0..0, self.numbers.whole(b).unwrap_or_default(), atom),
            _ => {}
        }
    }

    /// Un sommaire tapé suit ses titres : leurs mots, leurs numéros, et ceux
    /// qui arrivent.
    fn contents(&mut self, lines: &[Line], found: &Pairs) {
        let model = self.differ.script.model;
        let mut known: Vec<(usize, usize)> = Vec::new();
        for l in lines {
            let Some(b) = found.pairs.iter().find(|p| p.paras.contains(&l.title)).map(|p| p.blocks.start) else { continue };
            known.push((b, l.para));
            let text = &model.paragraphs[l.para].text;
            let number = numeral(text);
            let theirs = self.numbers.typed.get(&l.title).map(|n| n.number.as_str());
            if let Some((n, ours)) = number.as_ref().zip(self.numbers.number(b).or(theirs)).filter(|(n, ours)| n.number != *ours) {
                self.out.lines.push((l.para, n.at.clone(), ours.into()));
            }
            let body = number.map_or(0, |n| n.body);
            let have = bare(text.chars().skip(body).collect());
            if let Some((at, with)) = self.after(l.title).and_then(|want| reworded(&have, &bare(want))) {
                self.out.lines.push((l.para, body + at.start..body + at.end, with));
            }
        }
        for (run, _) in &found.fresh {
            let (b, what) = (run.start, self.blocks[run.start].what);
            // Un sommaire ne descend pas toujours jusqu'à ce niveau.
            let same = known.iter().filter(|x| matches!(what, What::Heading(_)) && self.blocks[x.0].what == what);
            let Some(like) = same.min_by_key(|x| x.0.abs_diff(b)).map(|x| x.1) else { continue };
            let last = known.iter().filter(|x| x.0 < b).max().map(|x| x.1);
            let after = last.or_else(|| lines[0].para.checked_sub(1));
            let (mut text, _) = self.differ.fresh(&self.blocks[run.clone()], like);
            let number = self.numbers.number(b).and_then(|n| Some(numeral(&model.paragraphs[like].text)?.with(n)));
            self.lead(&mut text, number, like);
            self.out.fresh.push((Seed { after, like }, New::Text(text)));
        }
    }

    /// Ce que dira ce titre une fois retouché, sans son numéro ; rien s'il se
    /// coupe ou si une équation y entre.
    fn after(&self, para: usize) -> Option<Vec<char>> {
        let script = self.differ.script;
        let mut changes: Vec<&Change> = self.out.changes.iter().filter(|c| c.from.0 <= para && para <= c.to.0).collect();
        changes.sort_by_key(|c| c.from);
        let (mut out, mut at) = (String::new(), script.body(para));
        for c in changes {
            let line = c.new.first().filter(|line| c.from.0 == c.to.0 && c.new.len() == 1 && line.iter().all(|r| r.latex.is_none()))?;
            out.push_str(&script.raw(para, at..c.from.1));
            line.iter().for_each(|r| out.push_str(&r.text));
            at = c.to.1;
        }
        out.push_str(&script.raw(para, at..script.len(para)));
        Some(out.chars().collect())
    }

    /// Un numéro devant ce texte neuf, sur le ton du paragraphe `like`.
    fn lead(&self, text: &mut [Vec<RunIn>], number: Option<String>, like: usize) {
        let look = self.differ.script.ground(like);
        if let Some((line, text)) = text.first_mut().zip(number) {
            line.insert(0, RunIn { text, b: look.b, i: look.i, u: look.u, ..RunIn::default() });
        }
    }

    /// Un numéro, une date, à la place de ces caractères.
    fn write(&mut self, para: usize, at: Range<usize>, text: String, atom: Option<usize>) {
        let look = self.differ.script.look(&Said { units: 0..0, para, at: at.start..at.end.max(at.start + 1) });
        let new = vec![vec![RunIn { text, b: look.b, i: look.i, u: look.u, ..RunIn::default() }]];
        self.push(Change { from: (para, at.start), to: (para, at.end), new, atom });
    }

    /// Les figures, puis les tableaux, qui ne se suivent plus dans Word comme
    /// dans le .tex : le moins possible, les autres étant à leur place.
    fn moved(&mut self) {
        let captions = || self.pairs.iter().filter(|p| self.roles[p.paras.start] == Role::Caption);
        let table = |p: &Pair| is_table_label(self.differ.script.model, self.page, p.paras.start) == Some(true);
        let mut out = Vec::new();
        for kind in [false, true] {
            let all: Vec<&Pair> = captions().filter(|p| table(p) == kind).collect();
            let still = in_order(&all.iter().map(|p| (p.blocks.start, 1)).collect::<Vec<_>>());
            out.extend(all.iter().zip(still).filter(|x| !x.1).map(|(p, _)| self.blocks[p.blocks.start].atoms.clone()));
        }
        out.into_iter().for_each(|atoms| self.leave("place", atoms));
    }

    /// Le numéro d'une légende : « 3 » dans « Fig. 3 | ».
    fn labelled(&self, para: usize) -> Option<(usize, Range<usize>)> {
        let at = label(self.page, para)?;
        let said: Vec<char> = self.differ.script.raw(para, at.clone()).chars().collect();
        let digit = said.iter().position(char::is_ascii_digit)?;
        let start = said[..digit].iter().rposition(|c| !c.is_alphanumeric()).map_or(0, |k| k + 1);
        let part = |k: usize| said[k].is_alphanumeric() || said[k] == '.' && said.get(k + 1).is_some_and(char::is_ascii_digit);
        let end = (digit..said.len()).find(|&k| !part(k)).unwrap_or(said.len());
        Some((para, at.start + start..at.start + end))
    }

    /// Celui d'une équation, au bout de sa ligne ou dans la case d'à côté :
    /// « 3 » dans « (3) ».
    fn beside(&self, para: usize) -> Option<(usize, Range<usize>)> {
        let (script, doc) = (self.differ.script, self.page.doc);
        self.whole(para).rev().find_map(|p| {
            let text: Vec<char> = script.raw(p, 0..script.len(p)).chars().collect();
            let end = text.iter().rposition(|c| !c.is_whitespace() && *c != ')')? + 1;
            let start = text[..end].iter().rposition(|c| c.is_whitespace() || *c == '(').map_or(0, |k| k + 1);
            // Après l'équation, si elle est tapée elle aussi.
            let units = doc.para_start[p]..doc.para_start[p + 1];
            let body = typed_alone(&doc.units[units.clone()]).filter(|_| p == para).map_or(0, |(at, _)| doc.spans[units.start + at.end - 1].end);
            let typed = start >= body && script.segments(p, start..end).all(|(s, _)| s.latex.is_none());
            (typed && text[start..end].iter().any(char::is_ascii_digit)).then_some((p, start..end))
        })
    }

    /// Ce paragraphe, ou tout le tableau où il se trouve.
    fn whole(&self, para: usize) -> Range<usize> {
        let model = self.differ.script.model;
        let Some([table, ..]) = model.paragraphs[para].cell else { return para..para + 1 };
        let inside = |p: &usize| model.paragraphs[*p].cell.is_some_and(|c| c[0] == table);
        (0..=para).rev().take_while(inside).last().unwrap_or(para)..(para..model.paragraphs.len()).take_while(inside).last().unwrap_or(para) + 1
    }

    fn works(&mut self, list: Works) {
        self.out.unlisted = self.gone(&list.gone.into_iter().collect());
        self.out.fresh.extend(list.fresh.into_iter().map(|(seed, runs)| (seed, New::Work(runs, list.linked))));
        self.out.changes.extend(list.changes);
        for (atom, text) in list.missing {
            self.out.left.push(self.at("work", atom, text));
        }
        list.spare.into_iter().for_each(|p| self.spare(p));
    }

    /// Des paragraphes que le .tex ne dit plus ; ceux qui se suivent partent
    /// ensemble. Rend combien.
    fn gone(&mut self, gone: &BTreeSet<usize>) -> usize {
        let mut count = 0;
        let model = self.differ.script.model;
        let len = |p: usize| self.differ.script.len(p);
        let mut runs: Vec<Range<usize>> = Vec::new();
        let mut called: Vec<usize> = Vec::new();
        for &p in gone {
            // Un fichier du .tex n'a pas été lu : ils y sont peut-être.
            if self.page.doc.has_image[p] || !self.page.tex.lost.is_empty() {
                self.spare(p);
                continue;
            }
            count += 1;
            // L'appel d'une note que le .tex dit encore garde sa ligne.
            if model.paragraphs[p].cell.is_none() && !self.fixed((p, 0), (p, len(p))).is_empty() {
                called.push(p);
                continue;
            }
            // Une équation numérotée part avec son tableau.
            let r = self.whole(p);
            match runs.last_mut() {
                Some(last) if last.end >= r.start => last.end = last.end.max(r.end),
                _ => runs.push(r),
            }
        }
        let empty = |from, to| Change { from, to, new: vec![Vec::new()], atom: None };
        let mut out: Vec<Change> = called.into_iter().map(|p| empty((p, 0), (p, len(p)))).collect();
        for r in runs {
            let (from, to) = if r.end < self.roles.len() {
                ((r.start, 0), (r.end, 0))
            } else if r.start > 0 && model.paragraphs[r.start - 1].cell.is_none() {
                ((r.start - 1, len(r.start - 1)), (r.end - 1, len(r.end - 1)))
            } else {
                ((r.start, 0), (r.end - 1, len(r.end - 1)))
            };
            out.push(empty(from, to));
        }
        out.into_iter().for_each(|c| self.push(c));
        count
    }

    fn fresh(&mut self, run: Range<usize>, after: Option<usize>) {
        let first = run.start;
        let block = &self.blocks[first];
        let atoms = block.atoms.start..self.blocks[run.end - 1].atoms.end;
        match block.what {
            What::Front | What::Cell => return,
            What::Caption => return self.leave("figure", atoms),
            _ => {}
        }
        let Some(like) = self.like(run.start, after) else { return self.leave("refused", atoms) };
        let seed = Seed { after, like };
        if block.what == What::Display {
            let latex = formula_at(self.page.tex, &atoms);
            if math::check_latex(&latex).is_err() {
                return self.leave("math", atoms);
            }
            if self.is_counted(first) && self.counts() != Some(false) {
                self.leave("number", atoms);
            }
            self.out.fresh.push((seed, New::Equation(latex)));
            return;
        }
        if let (What::Heading(level), Some(shown)) = (block.what, self.differ.script.model.paragraphs[like].heading)
            && let Some(wanted) = self.level(level).filter(|l| *l != shown)
        {
            match self.styled(wanted) {
                Some(style) => self.out.styles.push((self.out.fresh.len(), style)),
                None => self.leave("level", atoms.clone()),
            }
        }
        if self.numbers.unsure(block.what) {
            self.leave("number", atoms);
        }
        let (mut lines, doubts) = self.differ.fresh(&self.blocks[run], like);
        self.lead(&mut lines, self.numbers.whole(first), like);
        for d in doubts {
            self.out.left.push(self.at(d.kind, d.atom, d.text));
        }
        if let Some((list, numbered)) = self.blocks[first].item.filter(|i| !self.listed(like, i.1)) {
            let kind = if numbered { ListSet::Number } else { ListSet::Bullet };
            self.out.lists.entry(list).or_insert_with(|| (kind, Vec::new())).1.push(self.out.fresh.len());
        }
        self.out.fresh.push((seed, New::Text(lines)));
    }

    /// Ce paragraphe de Word est-il dans une liste de ce genre ?
    fn listed(&self, para: usize, numbered: bool) -> bool {
        self.differ.script.model.paragraphs[para].num.as_ref().is_some_and(|n| n.bullet != numbered)
    }

    /// Un titre que Word met au niveau de celui qui le contient, faute d'un
    /// style pour le sien.
    fn nested(&mut self, pair: &Pair) {
        let model = self.differ.script.model;
        let seen = |p: &Pair| match self.blocks[p.blocks.start].what {
            What::Heading(l) => model.paragraphs[p.paras.start].heading.map(|h| (l, h)),
            _ => None,
        };
        let Some((level, shown)) = seen(pair) else { return };
        let above = self.pairs.iter().filter_map(seen).find(|x| x.0 < level);
        if above.is_some_and(|(l, h)| h >= shown && self.styled(h + level - l).is_none()) {
            self.leave("level", self.blocks[pair.blocks.start].atoms.clone());
        }
    }

    /// Le style des titres de ce niveau.
    fn styled(&self, level: u8) -> Option<String> {
        self.styles.iter().find(|s| s.heading == Some(level)).map(|s| s.id.clone())
    }

    /// Le niveau de titre que Word donne à ceux de ce niveau du .tex.
    fn level(&self, level: u8) -> Option<u8> {
        let model = self.differ.script.model;
        let seen = |p: &Pair| match (self.blocks[p.blocks.start].what, model.paragraphs[p.paras.start].heading) {
            (What::Heading(l), Some(h)) => Some((l, h)),
            _ => None,
        };
        let same = self.pairs.iter().filter_map(seen).find(|x| x.0 == level).map(|x| x.1);
        same.or_else(|| self.pairs.iter().filter_map(seen).next().map(|(l, h)| (h + level).saturating_sub(l)))
    }

    /// Le paragraphe de Word qui montre comment s'y présente ce bloc : de même
    /// nature, à la même place après un titre ou dans une liste, le plus près.
    fn like(&self, block: usize, after: Option<usize>) -> Option<usize> {
        let model = self.differ.script.model;
        let near = after.unwrap_or(0);
        let b = &self.blocks[block];
        let level = if let What::Heading(l) = b.what { self.level(l) } else { None };
        let opens = |p: usize| (0..p).rev().find(|&q| self.roles[q] != Role::Made).is_none_or(|q| matches!(self.roles[q], Role::Heading | Role::Title));
        let first = block.checked_sub(1).is_none_or(|b| matches!(self.blocks[b].what, What::Heading(_) | What::Title | What::Front));
        // Plus le défaut est grave, plus il pèse.
        let fault = |p: usize| -> Option<usize> {
            let shown = &model.paragraphs[p];
            if shown.cell.is_some() {
                return None;
            }
            // Loin de la liste qu'il imite, un numéro continuerait son compte.
            let beside = p == near || p == near + 1;
            let list = match b.item {
                None => usize::from(shown.num.is_some()) * 8,
                Some((_, numbered)) if self.listed(p, numbered) && (beside || !numbered) => 0,
                Some(_) => 4 + usize::from(shown.num.is_some()) * 4,
            };
            let text = list + usize::from(opens(p) != first);
            match (b.what, self.roles[p]) {
                (What::Heading(_), Role::Heading) => Some(shown.heading.zip(level).map_or(1, |(a, b)| usize::from(a.abs_diff(b)))),
                (What::Heading(_), Role::Text) => Some(20),
                (What::Display, Role::Display) => Some(0),
                (What::Display | What::Text, Role::Text) => Some(text + 1),
                (What::Title, Role::Title) => Some(0),
                (_, Role::Text) => Some(20 + text),
                _ => None,
            }
        };
        (0..self.roles.len()).filter_map(|p| Some((fault(p)?, p.abs_diff(near), p))).min().map(|x| x.2)
    }

    /// Une image, un appel de note dans ce qui part : ils restent.
    fn push(&mut self, change: Change) {
        let Change { mut from, to, new, atom } = change;
        let mut new = Some(new);
        for (p, at) in self.fixed(from, to) {
            let here = Change { from, to: (p, at.start), new: new.take().unwrap_or_else(|| vec![Vec::new()]), atom };
            if here.from < here.to || !here.is_blank() {
                self.out.changes.push(here);
            }
            from = (p, at.end);
        }
        let rest = Change { from, to, new: new.unwrap_or_else(|| vec![Vec::new()]), atom };
        if from < to || !rest.is_blank() {
            self.out.changes.push(rest);
        }
    }

    /// Les images et les appels de note entre ces deux endroits.
    fn fixed(&self, from: (usize, usize), to: (usize, usize)) -> Vec<(usize, Range<usize>)> {
        let script = self.differ.script;
        let mut out = Vec::new();
        for p in from.0..=to.0 {
            let start = if p == from.0 { from.1 } else { 0 };
            let end = if p == to.0 { to.1 } else { script.len(p) };
            for (s, at) in script.segments(p, start..end) {
                match s.label.as_deref() {
                    _ if s.kind != "object" || s.latex.is_some() => {}
                    Some("image" | "objet") => out.push((p, at)),
                    Some(kind @ ("note" | "note de fin")) => {
                        let id = format!("{}{}", if kind == "note" { "n" } else { "e" }, s.text.trim());
                        if !self.dropped.contains(&id.as_str()) {
                            out.push((p, at));
                        }
                    }
                    _ => {}
                }
            }
        }
        out
    }

    fn at(&self, why: &'static str, atom: usize, text: String) -> Left {
        at(self.page.tex, why, Some(atom), text)
    }

    fn leave(&mut self, why: &'static str, atoms: Range<usize>) {
        let tex = self.page.tex;
        let first = atoms.clone().find(|&k| self.page.is_sign(k)).unwrap_or(atoms.start);
        // Une équation se cite en LaTeX, comme on l'a écrite.
        let whole = tex.atoms[atoms.start].math.is_some_and(|m| tex.atoms[atoms.end - 1].math == Some(m));
        let text = excerpt(&if whole { formula_at(tex, &atoms) } else { self.page.said(atoms) });
        self.out.left.push(self.at(why, first, text));
    }

    fn spare(&mut self, para: usize) {
        self.out.left.push(Left { why: "extra", file: None, line: None, text: self.differ.script.excerpt(para) });
    }
}

fn at(tex: &TexText, why: &'static str, atom: Option<usize>, text: String) -> Left {
    match atom.map(|k| &tex.atoms[k]) {
        Some(a) => at_byte(tex, why, a.file, a.start, text),
        None => Left { why, file: None, line: None, text },
    }
}

pub(super) fn at_byte(tex: &TexText, why: &'static str, file: usize, byte: usize, text: String) -> Left {
    let f = &tex.files[file];
    Left { why, file: Some(f.path.clone()), line: Some(f.text[..byte].matches('\n').count() + 1), text }
}

/// Ce qui manque au Word d'arrivée : ce qu'il n'a pas laissé faire, qu'un
/// renvoi parti de lui trouverait encore à changer, les auteurs et les notes.
pub(super) fn missed(model: &DocModel, styles: &[StyleInfo], tex: &TexText, today: &str) -> Result<Vec<Left>> {
    let again = plan(model, styles, tex, today)?;
    let shown = |p: usize| excerpt(&model.paragraphs[p].text);
    let runs = |lines: &[Vec<RunIn>]| -> String { lines.iter().flatten().map(|r| r.latex.as_deref().unwrap_or(&r.text)).collect() };
    let changes = again.changes.iter().map(|c| (c.atom, Some(shown(c.from.0)).filter(|t| !t.is_empty()).unwrap_or_else(|| excerpt(&runs(&c.new)))));
    let equations = again.equations.iter().map(|(_, latex)| (None, excerpt(latex)));
    let leads = again.leads.iter().map(|l| (None, l.url.clone()));
    let lines = again.lines.iter().map(|l| (None, shown(l.0)));
    let fresh = again.fresh.iter().map(|(_, new)| match new {
        New::Text(lines) => (None, excerpt(&runs(lines))),
        New::Work(line, _) => (None, excerpt(&runs(std::slice::from_ref(line)))),
        New::Equation(latex) => (None, excerpt(latex)),
    });
    let mut out: Vec<Left> = Vec::new();
    for (atom, text) in changes.chain(equations).chain(leads).chain(lines).chain(fresh) {
        if out.last().is_none_or(|l| l.text != text) {
            out.push(at(tex, "refused", atom, text));
        }
    }
    out.extend(again.aside);
    Ok(out)
}

/// Le début d'un passage, sur une ligne.
pub(super) fn excerpt(text: &str) -> String {
    const LONG: usize = 90;
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= LONG {
        return text;
    }
    let cut: String = text.chars().take(LONG).collect();
    format!("{}…", cut.rsplit_once(' ').map_or(cut.as_str(), |x| x.0))
}

/// Le numéro à écrire à la place de `theirs`, s'il a changé. « S4 » et
/// « 4 » désignent la même figure supplémentaire : l'un dans son numéro,
/// l'autre dans son nom (`named`).
fn renumbered(theirs: &str, ours: &str, named: bool) -> Option<String> {
    let split = |n: &str| n.find(|c: char| c.is_ascii_digit()).unwrap_or(n.len());
    let (mut prefix, digits) = ours.split_at(split(ours));
    let shown = &theirs[..split(theirs)];
    if prefix.is_empty() || named && shown.is_empty() {
        prefix = shown;
    }
    let new = format!("{prefix}{digits}");
    (new != theirs).then_some(new)
}

/// LaTeX donne-t-il un numéro à cette équation ?
fn numbered(source: &str) -> bool {
    let env = source.trim_start().strip_prefix("\\begin{").and_then(|r| r.split('}').next());
    env.is_some_and(|e| !e.ends_with('*')) && !source.contains("\\nonumber") && !source.contains("\\notag")
}
