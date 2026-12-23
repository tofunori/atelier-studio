//! Les tableaux, rangée par rangée. Une case se compare à celle qui lui
//! répond ; une rangée ajoutée, retirée ou coupée autrement se signale seule,
//! et le reste du tableau suit le .tex.

use super::blocks::Block;
use super::pairs::{ALIKE, Pair, overlap};
use crate::feedback::merge::Page;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;

/// Les cases d'une rangée : des paragraphes de Word, ou un bloc du .tex.
type Row = Vec<Range<usize>>;

#[derive(Debug, Default)]
pub(super) struct Tables {
    /// Les cases qui se répondent.
    pub pairs: Vec<Pair>,
    /// Les tableaux de Word que le .tex dit, à peu près au moins.
    pub known: HashSet<usize>,
    /// Ce que Word n'a pas, ou sous une autre forme : un tableau, une rangée,
    /// par leurs atomes.
    pub lost: Vec<Range<usize>>,
    /// Des rangées de Word que le .tex n'a plus, par leur premier paragraphe.
    pub spare: Vec<usize>,
}

/// Deux rangées qui se ressemblent au moins autant se répondent.
const NEAR: f64 = 0.4;
/// Une rangée en vaut deux de l'autre côté si elle dit au moins cette part de
/// leurs mots.
const JOINED: f64 = 0.75;

/// Les mots de quelques rangées, triés pour les compter vite : tous, et ceux
/// de la première case, qui nomme la rangée.
struct Words {
    whole: Vec<Vec<usize>>,
    head: Vec<Vec<usize>>,
}

impl Words {
    /// Ceux de chaque rangée et de la suivante.
    fn twice(&self) -> Words {
        let both = |rows: &[Vec<usize>]| rows.windows(2).map(|w| sorted(w.concat())).collect();
        Words { whole: both(&self.whole), head: both(&self.head) }
    }

    /// À quel point deux rangées se ressemblent, de 0 à 1.
    fn near(&self, i: usize, other: &Words, j: usize) -> f64 {
        let (whole, head) = (share(&self.whole[i], &other.whole[j]), share(&self.head[i], &other.head[j]));
        whole.max((whole + head) / 2.0)
    }
}

fn sorted(mut words: Vec<usize>) -> Vec<usize> {
    words.sort_unstable();
    words
}

/// Part des mots communs à deux listes triées.
fn share(a: &[usize], b: &[usize]) -> f64 {
    let (mut i, mut j, mut common) = (0, 0, 0);
    while i < a.len() && j < b.len() {
        common += usize::from(a[i] == b[j]);
        (i, j) = (i + usize::from(a[i] <= b[j]), j + usize::from(b[j] <= a[i]));
    }
    common as f64 / a.len().max(b.len()).max(1) as f64
}

/// Un côté d'un tableau.
struct Side<'a> {
    rows: Vec<&'a Row>,
    one: Words,
    two: Words,
}

impl<'a> Side<'a> {
    /// `full` : cette case montre quelque chose. `ids` : un nombre par mot, le
    /// même des deux côtés.
    fn new(rows: &'a [Row], full: impl Fn(&Range<usize>) -> bool, words: &'a [Vec<String>], ids: &mut HashMap<&'a str, usize>) -> Side<'a> {
        // Une rangée vide ne sert qu'à espacer les autres.
        let rows: Vec<&Row> = rows.iter().filter(|r| r.iter().any(&full)).collect();
        let mut id = |w: &'a String| {
            let next = ids.len();
            *ids.entry(w).or_insert(next)
        };
        let mut read = |cells: &[Range<usize>]| sorted(cells.iter().flat_map(|c| words[c.clone()].iter().flatten()).map(&mut id).collect());
        let one = Words { whole: rows.iter().map(|r| read(r)).collect(), head: rows.iter().map(|r| read(&r[..1])).collect() };
        Side { rows, two: one.twice(), one }
    }
}

/// Les rangées qui se répondent, dans l'ordre ; deux d'un côté en valent
/// parfois une de l'autre, comme un titre sur deux lignes.
fn aligned(w: &Side, t: &Side) -> Vec<(Range<usize>, Range<usize>)> {
    let (n, m) = (w.rows.len(), t.rows.len());
    // Les mêmes en haut et en bas : il n'y a qu'à chercher au milieu.
    let same = |i: usize, j: usize| w.one.whole[i] == t.one.whole[j] && !w.one.whole[i].is_empty() && w.rows[i].len() == t.rows[j].len();
    let top = (0..n.min(m)).take_while(|&k| same(k, k)).count();
    let tail = (0..n.min(m) - top).take_while(|&k| same(n - 1 - k, m - 1 - k)).count();
    let (ends, rows, cols) = ((n - tail, m - tail), n - top - tail, m - top - tail);
    // Une rangée d'un côté et deux de l'autre : ensemble, ces deux disent au
    // moins autant de ses mots que chacune.
    let joined = |one: &Side, i: usize, two: &Side, j: usize| {
        let parts = [&two.one.whole[j], &two.one.whole[j + 1]];
        let (said, both) = (&one.one.whole[i], share(&one.one.whole[i], &two.two.whole[j]));
        let fits = both >= JOINED && parts.iter().all(|p| !p.is_empty() && p.len() < said.len() && share(said, p) <= both);
        if fits { one.one.near(i, &two.two, j) } else { 0.0 }
    };
    // Le meilleur score d'ici à la fin, et le pas qui y mène.
    let mut best = vec![vec![(0.0f64, (0, 0)); cols + 1]; rows + 1];
    for i in (0..=rows).rev() {
        for j in (0..=cols).rev() {
            let (a, b) = (top + i, top + j);
            let mut ways = Vec::new();
            if i < rows && j + 1 < cols {
                ways.push((joined(w, a, t, b), (1, 2)));
            }
            if i + 1 < rows && j < cols {
                ways.push((joined(t, b, w, a), (2, 1)));
            }
            if i < rows && j < cols {
                ways.push((Some(w.one.near(a, &t.one, b)).filter(|s| *s >= NEAR).unwrap_or(0.0), (1, 1)));
            }
            ways.retain(|way| way.0 > 0.0);
            ways.extend((i < rows).then_some((0.0, (1, 0))));
            ways.extend((j < cols).then_some((0.0, (0, 1))));
            for (score, step) in ways {
                let total = score + best[i + step.0][j + step.1].0;
                if best[i][j].1 == (0, 0) || total > best[i][j].0 {
                    best[i][j] = (total, step);
                }
            }
        }
    }
    let mut sure: Vec<(Range<usize>, Range<usize>)> = (0..top).map(|k| (k..k + 1, k..k + 1)).collect();
    let (mut i, mut j) = (0, 0);
    while i < rows || j < cols {
        let (a, b) = best[i][j].1;
        if a * b > 0 {
            sure.push((top + i..top + i + a, top + j..top + j + b));
        }
        (i, j) = (i + a, j + b);
    }
    sure.extend((0..tail).map(|k| (ends.0 + k..ends.0 + k + 1, ends.1 + k..ends.1 + k + 1)));
    // Entre deux rangées sûres, les autres vont ensemble s'il y en a autant,
    // de même forme.
    let mut out = Vec::new();
    let (mut p, mut q) = (0, 0);
    for (a, b) in sure.into_iter().chain([(n..n, m..m)]) {
        let between = || (p..a.start).zip(q..b.start);
        if a.start - p == b.start - q && between().all(|(i, j)| w.rows[i].len() == t.rows[j].len()) {
            out.extend(between().map(|(i, j)| (i..i + 1, j..j + 1)));
        }
        (p, q) = (a.end, b.end);
        out.push((a, b));
    }
    out.pop();
    out
}

/// Tableau par tableau, rangée par rangée.
fn grid(cells: impl Iterator<Item = ([usize; 3], usize)>) -> BTreeMap<usize, Vec<Row>> {
    let mut all: BTreeMap<usize, BTreeMap<usize, BTreeMap<usize, Range<usize>>>> = BTreeMap::new();
    for ([t, r, c], k) in cells {
        all.entry(t).or_default().entry(r).or_default().entry(c).or_insert(k..k).end = k + 1;
    }
    all.into_iter().map(|(t, rows)| (t, rows.into_values().map(|r| r.into_values().collect()).collect())).collect()
}

/// `cells` : les paragraphes de Word qui sont dans un tableau, et leur place ;
/// `said`, `written` : les mots de chaque paragraphe et de chaque bloc.
pub(super) fn tables(cells: impl Iterator<Item = ([usize; 3], usize)>, page: &Page, blocks: &[Block], said: &[Vec<String>], written: &[Vec<String>]) -> Tables {
    let word = grid(cells);
    let tex = grid(blocks.iter().enumerate().filter_map(|(b, block)| Some((block.cell?, b))));
    let doc = page.doc;
    let shows = |c: &Range<usize>| c.clone().any(|p| doc.has_image[p] || (doc.para_start[p]..doc.para_start[p + 1]).any(|u| !doc.units[u].blank()));
    let writes = |c: &Range<usize>| c.clone().any(|b| blocks[b].atoms.clone().any(|k| page.is_sign(k)));
    let bag = |rows: &[Row], words: &[Vec<String>]| -> Vec<String> { rows.iter().flatten().flat_map(|c| &words[c.clone()]).flatten().cloned().collect() };

    let mut out = Tables::default();
    for theirs in tex.values() {
        let first = theirs.iter().flatten().find(|c| writes(c)).unwrap_or(&theirs[0][0]);
        let whole = blocks[first.start].atoms.clone();
        let mine = bag(theirs, written);
        let near = word.iter().filter(|(w, _)| !out.known.contains(w)).map(|(w, rows)| (overlap(&mine, &bag(rows, said)), *w)).max_by(|x, y| x.0.total_cmp(&y.0).then(y.1.cmp(&x.1)));
        let Some((_, table)) = near.filter(|x| x.0 >= ALIKE) else {
            out.lost.push(whole);
            continue;
        };
        out.known.insert(table);
        let ours = &word[&table];
        // De même forme, case par case.
        if ours.iter().map(Vec::len).eq(theirs.iter().map(Vec::len)) {
            out.pairs.extend(ours.iter().flatten().zip(theirs.iter().flatten()).map(|(p, b)| Pair { paras: p.clone(), blocks: b.clone() }));
            continue;
        }
        let mut ids = HashMap::new();
        let (w, t) = (Side::new(ours, shows, said, &mut ids), Side::new(theirs, writes, written, &mut ids));
        let (mut pairs, mut odd): (Vec<Pair>, Vec<bool>) = (Vec::new(), vec![true; t.rows.len()]);
        let mut alone = vec![true; w.rows.len()];
        for (a, b) in aligned(&w, &t) {
            alone[a.clone()].fill(false);
            let (i, j) = (a.start, b.start);
            // Des cases vides en plus d'un côté : les pleines se répondent.
            let full: [Vec<&Range<usize>>; 2] = [w.rows[i].iter().filter(|c| shows(c)).collect(), t.rows[j].iter().filter(|c| writes(c)).collect()];
            let cells: Option<Vec<(&Range<usize>, &Range<usize>)>> = match (a.len(), b.len()) {
                (1, 1) if w.rows[i].len() == t.rows[j].len() => Some(w.rows[i].iter().zip(t.rows[j]).collect()),
                (1, 1) if full[0].len() == full[1].len() => Some(full[0].iter().copied().zip(full[1].iter().copied()).collect()),
                (1, 1) => (w.one.whole[i] == t.one.whole[j]).then(Vec::new),
                (1, _) => (w.one.whole[i] == t.two.whole[j]).then(Vec::new),
                _ => (w.two.whole[i] == t.one.whole[j]).then(Vec::new),
            };
            if let Some(cells) = cells {
                odd[b].fill(false);
                pairs.extend(cells.into_iter().map(|(p, b)| Pair { paras: p.clone(), blocks: b.clone() }));
            }
        }
        // Peu de rangées se suivent : c'est un autre tableau.
        let most = |x: &[bool]| 2 * x.iter().filter(|x| **x).count() > x.len();
        if most(&odd) || most(&alone) {
            out.lost.push(whole);
            continue;
        }
        out.pairs.extend(pairs);
        for run in runs(&odd) {
            let (from, to) = (&t.rows[run.start][0], &t.rows[run.end - 1][t.rows[run.end - 1].len() - 1]);
            out.lost.push(blocks[from.start].atoms.start..blocks[to.end - 1].atoms.end);
        }
        out.spare.extend(runs(&alone).into_iter().filter_map(|run| w.rows[run].iter().copied().flatten().find(|c| shows(c)).map(|c| c.start)));
    }
    out
}

/// Les suites de rangées marquées.
fn runs(marked: &[bool]) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = Vec::new();
    for k in (0..marked.len()).filter(|&k| marked[k]) {
        match out.last_mut() {
            Some(run) if run.end == k => run.end = k + 1,
            _ => out.push(k..k + 1),
        }
    }
    out
}
