//! Quel paragraphe de Word dit quel paragraphe du .tex.
//!
//! Les signes alignés d'un bout à l'autre du document en décident ; un
//! paragraphe coupé en deux, ou deux réunis, restent ensemble. Entre deux
//! paragraphes sûrs, ceux de même nature vont ensemble dans l'ordre. Un
//! tableau se compare case par case.

use super::aside::front;
use super::blocks::{Block, What};
use crate::feedback::merge::Page;
use crate::feedback::tex::Kind;
use crate::feedback::word::{exact, loose};
use crate::model::{DocModel, Para};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;

/// Ce qu'est un paragraphe de Word.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Role {
    Title,
    Heading,
    Text,
    Caption,
    Cell,
    Display,
    Front,
    /// Ce que le .tex ne dit pas : une image, le numéro d'une équation, un
    /// titre que LaTeX écrit lui-même, une référence.
    Made,
}

/// Des paragraphes de Word et ceux du .tex qu'ils disent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Pair {
    pub paras: Range<usize>,
    pub blocks: Range<usize>,
}

#[derive(Debug, Default)]
pub(super) struct Pairs {
    /// Dans l'ordre de Word.
    pub pairs: Vec<Pair>,
    /// Paragraphes que le .tex ne dit plus.
    pub gone: Vec<usize>,
    /// Paragraphes du .tex que Word n'a pas, et celui de Word qu'ils suivent.
    pub fresh: Vec<(Range<usize>, Option<usize>)>,
    /// Paragraphes de Word sans réponse qu'on laisse en place.
    pub kept: Vec<usize>,
    /// Tableaux du .tex que Word n'a pas, ou sous une autre forme.
    pub tables: Vec<usize>,
    /// Tableaux de Word qui ne répondent à aucun, par leur premier
    /// paragraphe qui parle.
    pub alone: Vec<usize>,
}

/// Styles des paragraphes que Word ou LaTeX compose : une table des matières.
const BUILT: [&str; 6] = ["toc", "tm ", "table of", "table des", "tdm", "index"];

/// Titres que LaTeX compose sans que le .tex les écrive.
const MADE: [&str; 14] = [
    "abstract", "summary", "résumé", "references", "reference", "bibliography", "literature cited", "références", "bibliographie", "références bibliographiques", "keywords", "contents",
    "figures", "tables",
];

pub(super) fn roles(model: &DocModel, page: &Page, blocks: &[Block]) -> Vec<Role> {
    let doc = page.doc;
    let named = |text: &str| text.trim().trim_end_matches([':', '.']).to_lowercase();
    let titles: HashSet<String> = blocks.iter().filter(|b| matches!(b.what, What::Heading(_))).map(|b| named(&page.said(b.atoms.clone()))).collect();
    let made = |p: &Para| MADE.contains(&named(&p.text).as_str()) && !titles.contains(&named(&p.text));
    let styled = |p: &Para, names: &[&str]| p.style.as_deref().is_some_and(|s| names.iter().any(|n| s.to_lowercase().contains(n)));
    let built = |p: &Para| p.style.as_deref().is_some_and(|s| BUILT.iter().any(|n| s.to_lowercase().starts_with(n)));
    let shows = |k: usize| doc.para_start[k]..doc.para_start[k + 1];
    let number = |text: &str| text.trim_matches(['(', ')']).chars().all(|c| c.is_alphanumeric() || matches!(c, '.' | '-'));
    // Une équation seule sur sa ligne, son numéro au bout ou non.
    let alone = |k: usize| {
        let mut solid = shows(k).filter(|&u| !doc.units[u].blank());
        let shown = model.paragraphs[k].cell.is_some() || model.paragraphs[k].segments.iter().any(|s| s.display);
        let first = solid.next().and_then(|u| doc.units[u].formula);
        let rest: String = solid.filter(|&u| doc.units[u].formula != first).map(|u| doc.units[u].text.as_str()).collect();
        let numbered = rest.starts_with('(') && rest.ends_with(')') && number(&rest);
        first.is_some() && (numbered || shown && rest.is_empty())
    };
    let mut out: Vec<Role> = model
        .paragraphs
        .iter()
        .enumerate()
        .map(|(k, p)| {
            let empty = shows(k).all(|u| doc.units[u].blank());
            let label = doc.sentences.get(doc.sentence.get(doc.para_start[k]).copied().unwrap_or(usize::MAX)).is_some_and(|s| s.para == k && s.label);
            match p.heading {
                _ if doc.references.contains(&k) || built(p) => Role::Made,
                _ if p.cell.is_some() => Role::Cell,
                _ if empty => Role::Made,
                Some(0) => Role::Title,
                _ if made(p) => Role::Made,
                Some(_) => Role::Heading,
                None if alone(k) => Role::Display,
                None if styled(p, &["caption", "légende", "legende", "lgende"]) || label => Role::Caption,
                None if styled(p, &["author", "auteur", "date", "affiliation"]) => Role::Front,
                None => Role::Text,
            }
        })
        .collect();
    // Les auteurs et la date, sous le titre, dont le style ne dit rien.
    let is_front = front(page.tex);
    let body = out.iter().position(|r| *r == Role::Heading).unwrap_or(out.len());
    for (role, p) in out[..body].iter_mut().zip(&model.paragraphs) {
        if *role == Role::Text && is_front(&p.text) {
            *role = Role::Front;
        }
    }
    // Une équation numérotée vit dans un tableau d'une rangée : l'équation,
    // et son numéro à côté.
    let mut from = 0;
    while from < out.len() {
        let Some([table, ..]) = model.paragraphs[from].cell else {
            from += 1;
            continue;
        };
        let to = (from..out.len()).find(|&k| model.paragraphs[k].cell.is_none_or(|c| c[0] != table)).unwrap_or(out.len());
        let full: Vec<usize> = (from..to).filter(|&k| shows(k).any(|u| !doc.units[u].blank())).collect();
        if let [equation, rest @ ..] = full.as_slice()
            && alone(*equation)
            && rest.len() < 2
            && rest.iter().all(|&k| number(model.paragraphs[k].text.trim()))
        {
            out[from..to].fill(Role::Made);
            out[*equation] = Role::Display;
        }
        from = to;
    }
    out
}

struct Matching<'a, 'p> {
    page: &'a Page<'p>,
    blocks: &'a [Block],
    roles: &'a [Role],
    /// Mots de chaque paragraphe et de chaque bloc, sans leur casse.
    said: Vec<Vec<String>>,
    written: Vec<Vec<String>>,
}

/// Au moins cette part des mots du plus court se répondent.
const SHARED: f64 = 0.4;
/// Deux paragraphes dont la moitié des mots, ou presque, sont les mêmes.
const ALIKE: f64 = 0.3;

impl Matching<'_, '_> {
    fn fits(&self, p: usize, b: usize) -> bool {
        matches!(
            (self.roles[p], self.blocks[b].what),
            (Role::Title, What::Title | What::Heading(1))
                | (Role::Heading, What::Heading(_))
                | (Role::Text, What::Text)
                | (Role::Caption, What::Caption)
                | (Role::Display, What::Display)
                | (Role::Front, What::Front)
        )
    }

    /// Combien de mots en commun, dans n'importe quel ordre, de 0 à 1.
    fn alike(&self, p: usize, b: usize) -> f64 {
        let weight = |w: &str| if w.chars().count() > 3 { 1.0 } else { 0.2 };
        let total = |words: &[String]| words.iter().map(|w| weight(w)).sum::<f64>();
        let mut left: HashMap<&str, i32> = HashMap::new();
        self.said[p].iter().for_each(|w| *left.entry(w).or_default() += 1);
        let mut common = 0.0;
        for w in &self.written[b] {
            if let Some(n) = left.get_mut(w.as_str()).filter(|n| **n > 0) {
                *n -= 1;
                common += weight(w);
            }
        }
        common / total(&self.said[p]).max(total(&self.written[b])).max(0.1)
    }

    /// Paragraphes et blocs qui se répondent, d'après leurs signes alignés.
    fn linked(&self) -> Vec<Pair> {
        let mut owner = vec![None; self.page.tex.atoms.len()];
        for (b, block) in self.blocks.iter().enumerate() {
            block.atoms.clone().for_each(|k| owner[k] = Some(b));
        }
        let mut shared: BTreeMap<(usize, usize), usize> = BTreeMap::new();
        let doc = self.page.doc;
        for (u, k) in self.page.atom.iter().enumerate() {
            if doc.units[u].is_word()
                && let Some(b) = k.and_then(|k| owner[k])
            {
                *shared.entry((doc.para_of(u), b)).or_default() += 1;
            }
        }
        // Un titre écrit au fil du texte (`\paragraph`).
        let run_in = |p: usize, b: usize| {
            matches!(self.blocks[b].what, What::Heading(4)) && self.roles[p] == Role::Text && shared.contains_key(&(p, b + 1)) && self.blocks.get(b + 1).is_some_and(|n| n.what == What::Text)
        };
        // Un `\\` laisse le paragraphe continuer : un bout court lui reste.
        let goes_on = |p: usize, b: usize| {
            let joined = |a: usize, b: usize| self.blocks.get(b).is_some_and(|n| n.follows && n.what == self.blocks[a].what) && shared.contains_key(&(p, a)) && shared.contains_key(&(p, b));
            joined(b, b + 1) || b > 0 && joined(b - 1, b)
        };
        let mut edges: Vec<(usize, usize, usize)> = shared
            .iter()
            .filter(|((p, b), n)| {
                let (said, written) = (self.said[*p].len().max(1) as f64, self.written[*b].len().max(1) as f64);
                let n = **n as f64;
                let strong = n >= 0.6 * said.max(written);
                let same = matches!(self.roles[*p], Role::Text | Role::Heading | Role::Title) && matches!(self.blocks[*b].what, What::Text | What::Heading(_) | What::Title);
                let fits = self.fits(*p, *b);
                n >= 0.6 * written && (run_in(*p, *b) || (fits || same) && goes_on(*p, *b)) || strong && (fits || same) || fits && n >= 3.0 && n >= SHARED * said.min(written)
            })
            .map(|((p, b), n)| (*p, *b, *n))
            .collect();
        self.unbridge(&mut edges);
        let mut out: Vec<Pair> = Vec::new();
        for (p, b, _) in edges {
            match out.last_mut() {
                Some(last) if last.paras.contains(&p) || last.blocks.contains(&b) => {
                    last.paras.end = last.paras.end.max(p + 1);
                    last.blocks.end = last.blocks.end.max(b + 1);
                }
                _ => out.push(Pair { paras: p..p + 1, blocks: b..b + 1 }),
            }
        }
        out
    }

    /// Un bloc ne passe pas par-dessus une figure ou un titre : entre deux
    /// paragraphes que quelque chose sépare, il garde le plus proche.
    fn unbridge(&self, edges: &mut Vec<(usize, usize, usize)>) {
        let mut k = 0;
        while k + 1 < edges.len() {
            let ((p, b, n), (q, c, m)) = (edges[k], edges[k + 1]);
            let between = if b == c {
                (p + 1..q).any(|x| self.roles[x] != Role::Text)
            } else if p == q {
                (b + 1..c).any(|x| self.blocks[x].what != What::Text)
            } else {
                false
            };
            if between {
                edges.remove(if n >= m { k + 1 } else { k });
                k = k.saturating_sub(1);
            } else {
                k += 1;
            }
        }
    }

    /// Entre deux couples sûrs : les plus ressemblants d'abord, dans l'ordre,
    /// puis ceux de même nature quand il y en a autant des deux côtés.
    fn fill(&self, paras: Range<usize>, blocks: Range<usize>, taken: &[Vec<bool>; 2], out: &mut Vec<Pair>) {
        let free: Vec<usize> = paras.clone().filter(|&p| !taken[0][p] && !matches!(self.roles[p], Role::Made | Role::Cell)).collect();
        let open: Vec<usize> = blocks.clone().filter(|&b| !taken[1][b] && self.blocks[b].cell.is_none()).collect();
        if free.is_empty() || open.is_empty() {
            return;
        }
        let (n, m) = (free.len(), open.len());
        let mut best = vec![vec![0.0f64; m + 1]; n + 1];
        for i in (0..n).rev() {
            for j in (0..m).rev() {
                let here = if self.fits(free[i], open[j]) { self.alike(free[i], open[j]) } else { 0.0 };
                let with = if here >= ALIKE { here + best[i + 1][j + 1] } else { 0.0 };
                best[i][j] = with.max(best[i + 1][j]).max(best[i][j + 1]);
            }
        }
        let mut cuts = vec![(0, 0)];
        let (mut i, mut j) = (0, 0);
        while i < n && j < m {
            let here = if self.fits(free[i], open[j]) { self.alike(free[i], open[j]) } else { 0.0 };
            if here >= ALIKE && (best[i][j] - here - best[i + 1][j + 1]).abs() < 1e-9 {
                out.push(Pair { paras: free[i]..free[i] + 1, blocks: open[j]..open[j] + 1 });
                (i, j) = (i + 1, j + 1);
                cuts.push((i, j));
            } else if best[i + 1][j] >= best[i][j + 1] {
                i += 1;
            } else {
                j += 1;
            }
        }
        // Ce qui reste entre deux ressemblants.
        cuts.push((n + 1, m + 1));
        for w in cuts.windows(2) {
            let (left, right) = (&free[w[0].0.min(n)..(w[1].0 - 1).clamp(w[0].0.min(n), n)], &open[w[0].1.min(m)..(w[1].1 - 1).clamp(w[0].1.min(m), m)]);
            for kind in [What::Title, What::Heading(1), What::Text, What::Caption, What::Display, What::Front] {
                let role = |p: usize| match self.roles[p] {
                    Role::Title => What::Title,
                    Role::Heading => What::Heading(1),
                    Role::Caption => What::Caption,
                    Role::Display => What::Display,
                    Role::Front => What::Front,
                    _ => What::Text,
                };
                let what = |b: usize| if let What::Heading(_) = self.blocks[b].what { What::Heading(1) } else { self.blocks[b].what };
                let ps: Vec<usize> = left.iter().copied().filter(|&p| role(p) == kind).collect();
                let bs: Vec<usize> = right.iter().copied().filter(|&b| what(b) == kind).collect();
                if ps.len() == bs.len() {
                    out.extend(ps.into_iter().zip(bs).map(|(p, b)| Pair { paras: p..p + 1, blocks: b..b + 1 }));
                }
            }
        }
    }
}

fn words(page: &Page, blocks: &[Block]) -> (Vec<Vec<String>>, Vec<Vec<String>>) {
    let doc = page.doc;
    let said = doc.para_start.windows(2).map(|w| doc.units[w[0]..w[1]].iter().filter(|u| u.is_word()).map(|u| u.loose()).collect()).collect();
    let sign = |k: &usize| page.is_sign(*k) && page.tex.atoms[*k].kind != Kind::Mark;
    let form = |k: usize| {
        let a = &page.tex.atoms[k];
        loose(a.kind, &exact(a.kind, &a.shown))
    };
    let written = blocks.iter().map(|b| b.atoms.clone().filter(sign).map(form).collect()).collect();
    (said, written)
}

pub(super) fn pairs(model: &DocModel, page: &Page, blocks: &[Block], roles: &[Role]) -> Pairs {
    let (said, written) = words(page, blocks);
    let m = Matching { page, blocks, roles, said, written };
    let mut out = m.linked();
    let mut taken = [vec![false; roles.len()], vec![false; blocks.len()]];
    let mark = |taken: &mut [Vec<bool>; 2], pair: &Pair| {
        taken[0][pair.paras.clone()].fill(true);
        taken[1][pair.blocks.clone()].fill(true);
    };
    out.iter().for_each(|p| mark(&mut taken, p));
    // Une légende peut changer de place : on la reconnaît à ses mots.
    let captions: Vec<usize> = (0..roles.len()).filter(|&p| roles[p] == Role::Caption && !taken[0][p]).collect();
    for p in captions {
        let near = (0..blocks.len()).filter(|&b| blocks[b].what == What::Caption && !taken[1][b]).map(|b| (m.alike(p, b), b)).max_by(|x, y| x.0.total_cmp(&y.0));
        if let Some((score, b)) = near
            && score >= 0.5
        {
            let pair = Pair { paras: p..p + 1, blocks: b..b + 1 };
            mark(&mut taken, &pair);
            out.push(pair);
        }
    }
    // Entre les couples qui se suivent des deux côtés.
    out.sort_by_key(|p| p.paras.start);
    let mut anchors: Vec<Pair> = Vec::new();
    for pair in &out {
        if anchors.last().is_none_or(|l| l.blocks.end <= pair.blocks.start) {
            anchors.push(pair.clone());
        }
    }
    let (mut p, mut b) = (0, 0);
    let mut more = Vec::new();
    for next in anchors.iter().map(|a| (a.paras.clone(), a.blocks.clone())).chain([(roles.len()..roles.len(), blocks.len()..blocks.len())]) {
        m.fill(p..next.0.start, b..next.1.start, &taken, &mut more);
        (p, b) = (next.0.end, next.1.end);
    }
    more.iter().for_each(|p| mark(&mut taken, p));
    out.extend(more);
    let tables = tables(model, &m, &mut out, &mut taken);
    out.sort_by_key(|p| p.paras.start);

    // Avant le premier paragraphe du texte, Word a ce que LaTeX compose
    // lui-même.
    let first = out.iter().find(|p| !matches!(blocks[p.blocks.start].what, What::Title | What::Front)).map_or(0, |p| p.paras.start);
    let last = out.iter().map(|p| p.paras.end).max().unwrap_or(0);
    let free = (0..roles.len()).filter(|&p| !taken[0][p] && !matches!(roles[p], Role::Made | Role::Cell));
    let (gone, kept) = free.partition(|&p| (first..last).contains(&p) && matches!(roles[p], Role::Text | Role::Heading | Role::Display));
    // Un tableau sans un mot ne sert qu'à placer une image.
    let table = |p: usize| model.paragraphs[p].cell.map(|c| c[0]);
    let mut alone: Vec<usize> = (0..roles.len()).filter(|&p| roles[p] == Role::Cell && !taken[0][p] && !m.said[p].is_empty()).collect();
    alone.dedup_by_key(|p| table(*p));
    let seats = seats(&m, &out);
    let mut fresh: Vec<(Range<usize>, Option<usize>)> = Vec::new();
    for b in (0..blocks.len()).filter(|&b| !taken[1][b] && blocks[b].cell.is_none()) {
        match fresh.last_mut() {
            Some((run, _)) if run.end == b && blocks[b].follows && blocks[b].what == blocks[run.start].what => run.end = b + 1,
            _ => fresh.push((b..b + 1, seats.range(..b).next_back().map(|(_, p)| *p))),
        }
    }
    Pairs { pairs: out, gone, fresh, kept, tables, alone }
}

/// Le paragraphe de Word après lequel vient ce qui suit chaque bloc. Une
/// figure ou un tableau ne donne le sien que s'il se trouve, dans Word aussi,
/// entre le texte d'avant et celui d'après.
fn seats(m: &Matching, pairs: &[Pair]) -> BTreeMap<usize, usize> {
    let flows = |p: &&Pair| matches!(m.roles[p.paras.start], Role::Text | Role::Heading | Role::Display | Role::Title | Role::Front);
    let mut out: BTreeMap<usize, usize> = pairs.iter().filter(flows).map(|p| (p.blocks.end - 1, p.paras.end - 1)).collect();
    let first: BTreeMap<usize, usize> = pairs.iter().filter(flows).map(|p| (p.blocks.start, p.paras.start)).collect();
    let floats: Vec<(usize, usize)> = pairs.iter().filter(|p| !flows(p)).map(|p| (p.blocks.end - 1, below(m.roles, m.page, p.paras.end - 1))).collect();
    for (b, p) in floats {
        let before = out.range(..b).next_back().map(|x| *x.1);
        let after = first.range(b..).next().map(|x| *x.1);
        if before.is_none_or(|q| q < p) && after.is_none_or(|q| p < q) {
            out.insert(b, p);
        }
    }
    out
}

/// Le dernier paragraphe de la figure ou du tableau de cette légende, si elle
/// est au-dessus.
fn below(roles: &[Role], page: &Page, caption: usize) -> usize {
    if roles[caption] != Role::Caption {
        return caption;
    }
    let shown = |p: usize| roles[p] == Role::Cell || page.doc.has_image.get(p) == Some(&true);
    if caption.checked_sub(1).is_some_and(shown) {
        return caption;
    }
    let end = (caption + 1..roles.len()).find(|&p| !shown(p)).unwrap_or(roles.len());
    end - 1
}

/// Les tableaux qui ont la même forme des deux côtés, case par case ; rend
/// ceux du .tex qu'on n'a pas su suivre.
fn tables(model: &DocModel, m: &Matching, out: &mut Vec<Pair>, taken: &mut [Vec<bool>; 2]) -> Vec<usize> {
    let mut word: BTreeMap<usize, BTreeMap<(usize, usize), Vec<usize>>> = BTreeMap::new();
    for (p, para) in model.paragraphs.iter().enumerate().filter(|(p, _)| m.roles[*p] == Role::Cell) {
        if let Some([t, r, c]) = para.cell {
            word.entry(t as usize).or_default().entry((r as usize, c as usize)).or_default().push(p);
        }
    }
    let mut tex: BTreeMap<usize, BTreeMap<(usize, usize), usize>> = BTreeMap::new();
    for (b, block) in m.blocks.iter().enumerate() {
        if let Some([t, r, c]) = block.cell {
            tex.entry(t).or_default().insert((r, c), b);
        }
    }
    let bag = |cells: Vec<&Vec<String>>| -> Vec<String> { cells.into_iter().flatten().cloned().collect() };
    let mut lost = Vec::new();
    let mut free: Vec<usize> = word.keys().copied().collect();
    for (t, cells) in &tex {
        let mine = bag(cells.values().map(|&b| &m.written[b]).collect());
        let near = free
            .iter()
            .map(|w| {
                let theirs = bag(word[w].values().flatten().map(|&p| &m.said[p]).collect());
                let common = overlap(&mine, &theirs);
                (common, *w)
            })
            .max_by(|x, y| x.0.total_cmp(&y.0).then(y.1.cmp(&x.1)));
        let Some((_, w)) = near.filter(|x| x.0 >= ALIKE) else {
            lost.push(*t);
            continue;
        };
        free.retain(|x| *x != w);
        if !word[&w].keys().eq(cells.keys()) {
            word[&w].values().flatten().for_each(|&p| taken[0][p] = true);
            lost.push(*t);
            continue;
        }
        for (at, &b) in cells {
            let ps = &word[&w][at];
            let pair = Pair { paras: ps[0]..ps[ps.len() - 1] + 1, blocks: b..b + 1 };
            taken[0][pair.paras.clone()].fill(true);
            taken[1][b] = true;
            out.push(pair);
        }
    }
    lost
}

/// Part des mots communs, dans n'importe quel ordre.
fn overlap(a: &[String], b: &[String]) -> f64 {
    let mut left: HashMap<&str, i32> = HashMap::new();
    a.iter().for_each(|w| *left.entry(w).or_default() += 1);
    let common = b.iter().filter(|w| left.get_mut(w.as_str()).is_some_and(|n| std::mem::replace(n, *n - 1) > 0)).count();
    common as f64 / a.len().max(b.len()).max(1) as f64
}
