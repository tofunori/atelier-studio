//! Ses retouches fondues dans le .tex d'aujourd'hui.
//!
//! Trois textes en présence : celui qu'il a lu, le sien, et le .tex, que
//! l'auteur a pu reprendre depuis l'envoi. Une retouche ne touche que les
//! signes qu'elle vise, et seulement si leurs voisins sont encore là ; le
//! reste de la phrase se recopie octet par octet, commandes et commentaires
//! compris. Le résultat est relu avant d'être proposé : s'il ne dit pas
//! exactement ce qu'on attend, on y renonce.

use super::{Overlap, Why, align_within};
use super::latex::{Known, Rendered, command_name, ends_with_command, is_year, render, said_cite, said_of};
use super::locate::{Located, is_break, locate};
use super::packages::with_number;
use super::round::{Hunk, hunks};
use super::tex::{Atom, Kind, TexText};
use super::word::{Doc, Unit, is_abbreviation, is_closer, is_panel, pretty, text_of, words_of};
use std::collections::HashMap;
use std::ops::Range;

/// Le document et le .tex, signe sur signe.
pub(super) struct Page<'a> {
    pub doc: &'a Doc,
    pub tex: &'a TexText,
    pub known: Known,
    /// Atome de chaque signe de Word.
    pub atom: Vec<Option<usize>>,
    /// Signes de Word de chaque atome.
    pub units: HashMap<usize, Range<usize>>,
    /// Atomes qui s'impriment, blancs exceptés.
    pub signs: Vec<usize>,
    /// Rang, dans `signs`, du premier signe à partir de chaque atome.
    pub rank: Vec<usize>,
    /// L'autre bout de chaque groupe.
    pub pair: Vec<Option<usize>>,
    /// Groupes ouverts devant chaque atome, puis à la fin.
    depth: Vec<usize>,
    /// Phrase de Word qui se lit dans chaque atome.
    owner: Vec<Option<usize>>,
}

/// Commandes dont le texte fait un bloc : une phrase n'en sort pas.
pub(super) const BLOCKS: [&str; 16] = [
    "part", "chapter", "section", "subsection", "subsubsection", "paragraph", "subparagraph", "title", "author", "date", "affil", "abstract", "keywords", "caption", "captionof",
    "subcaption",
];

/// Commandes dont le texte se lit ailleurs que dans la phrase.
const NOTES: [&str; 7] = ["footnote", "footnotetext", "endnote", "thanks", "marginpar", "marginnote", "sidenote"];

impl<'a> Page<'a> {
    pub fn new(doc: &'a Doc, tex: &'a TexText) -> Page<'a> {
        let Located { atom, units, known } = locate(doc, tex);
        let n = tex.atoms.len();
        let (mut signs, mut rank, mut depth) = (Vec::new(), Vec::with_capacity(n), Vec::with_capacity(n + 1));
        let mut pair = vec![None; n];
        let mut open: Vec<usize> = Vec::new();
        for (k, a) in tex.atoms.iter().enumerate() {
            rank.push(signs.len());
            depth.push(open.len());
            match a.kind {
                Kind::Open => open.push(k),
                Kind::Close => {
                    // Un groupe ne se ferme que dans le fichier qui l'ouvre.
                    if let Some(at) = open.iter().rposition(|&o| tex.atoms[o].file == a.file) {
                        pair[k] = Some(open[at]);
                        pair[open[at]] = Some(k);
                        open.truncate(at);
                    }
                }
                Kind::Silent | Kind::Space => {}
                _ => signs.push(k),
            }
        }
        depth.push(open.len());
        let mut page = Page { doc, tex, known, atom, units, signs, rank, pair, depth, owner: vec![None; n] };
        for (s, sentence) in doc.sentences.iter().enumerate() {
            let here = page.together(sentence.old.clone());
            for u in sentence.old.clone() {
                if !here.contains(&u) {
                    page.atom[u] = None;
                } else if let Some(k) = page.atom[u] {
                    page.owner[k] = Some(s);
                }
            }
        }
        page
    }

    pub fn overlap(&self) -> Overlap {
        let words = || (0..self.doc.units.len()).filter(|&u| self.doc.units[u].is_word());
        Overlap { shared: words().filter(|&u| self.atom[u].is_some()).count(), word: words().count(), tex: self.tex.tokens.len() }
    }

    pub fn is_sign(&self, k: usize) -> bool {
        let a = &self.tex.atoms[k];
        a.printed() && a.kind != Kind::Space
    }

    /// Les signes d'une phrase qui se lisent au même endroit du .tex ; ceux
    /// qui se sont égarés au loin ne comptent pas.
    fn together(&self, units: Range<usize>) -> Range<usize> {
        let found: Vec<(usize, usize)> = units.filter(|&u| !self.doc.units[u].blank()).filter_map(|u| Some((u, self.atom[u]?))).collect();
        let weight = |u: usize| if self.doc.units[u].kind == Kind::Mark { 1 } else { 4 };
        let mut best = (0, 0..0);
        let mut i = 0;
        while i < found.len() {
            let mut size = weight(found[i].0);
            let mut j = i;
            while j + 1 < found.len() && self.close(found[j], found[j + 1]) {
                j += 1;
                size += weight(found[j].0);
            }
            if size > best.0 {
                best = (size, found[i].0..found[j].0 + 1);
            }
            i = j + 1;
        }
        best.1
    }

    /// Deux signes qui se suivent dans Word se suivent-ils dans le .tex, à
    /// quelques ajouts près ?
    fn close(&self, (u, a): (usize, usize), (v, b): (usize, usize)) -> bool {
        let extra = (self.rank[b] - self.rank[a]).saturating_sub(v - u);
        self.tex.atoms[a].file == self.tex.atoms[b].file && (extra <= 12 || extra <= 60 && !(a + 1..b).any(|k| self.border(k) || self.between_sentences(k)))
    }

    /// Fin de paragraphe, équation seule, titre, légende, `\begin`… : une
    /// phrase ne passe pas par-dessus.
    fn border(&self, k: usize) -> bool {
        let a = &self.tex.atoms[k];
        let source = self.tex.source(a);
        match a.kind {
            Kind::Space => is_break(self.tex, k),
            Kind::Math => a.math == Some((a.start, a.end)),
            Kind::Open => BLOCKS.contains(&command_name(source)),
            Kind::Close => self.pair[k].is_some_and(|open| self.border(open)),
            Kind::Silent => {
                let before = self.tex.files[a.file].text[..a.start].trim_end_matches([' ', '\t']);
                let alone = source.starts_with('%') && (before.is_empty() || before.ends_with('\n'));
                alone || source == "&" || ["\\begin", "\\end", "\\item", "\\par", "\\input", "\\include"].iter().any(|c| source.contains(c))
            }
            _ => false,
        }
    }

    /// L'atome `k` est-il le blanc qui sépare deux phrases ?
    fn between_sentences(&self, k: usize) -> bool {
        let atoms = &self.tex.atoms;
        if atoms[k].kind != Kind::Space {
            return false;
        }
        let mut before = (0..k).rev().filter(|&j| atoms[j].printed());
        let closes = |a: &Atom| (a.kind == Kind::Mark && a.shown.chars().all(is_closer)) || (a.kind == Kind::Math && a.shown.starts_with('^'));
        let Some(end) = before.by_ref().find(|&j| !closes(&atoms[j])) else { return true };
        let word = before.next().filter(|&j| atoms[j].kind == Kind::Word).map_or("", |j| atoms[j].shown.as_str());
        let stops = atoms[end].kind == Kind::Mark && matches!(atoms[end].shown.as_str(), "." | "?" | "!") && !(atoms[end].shown == "." && is_abbreviation(word));
        let next = |n: usize| self.signs.get(self.rank[k] + n).map_or("", |&j| atoms[j].shown.as_str());
        let word = self.signs.get(self.rank[k]).is_some_and(|&j| atoms[j].kind == Kind::Word);
        stops && !(word && next(0).starts_with(char::is_lowercase) && !is_panel(next(0), next(1)))
    }

    /// La phrase du .tex autour de ces signes, sans empiéter sur une voisine
    /// que Word connaît ; avec les mises en forme qu'elle remplit.
    pub fn around(&self, first: usize, last: usize, sentence: Option<usize>) -> Range<usize> {
        let atoms = &self.tex.atoms;
        let linked = |k: usize| k + 1 < atoms.len() && atoms[k].file == atoms[k + 1].file && atoms[k].end == atoms[k + 1].start;
        let free = |k: usize| !self.border(k) && !self.between_sentences(k) && (self.owner[k].is_none() || self.owner[k] == sentence || atoms[k].kind == Kind::Space);
        let (mut from, mut to) = (first, last);
        while from > 0 && linked(from - 1) && free(from - 1) {
            from -= 1;
        }
        while linked(to) && free(to + 1) {
            to += 1;
        }
        while from < first && !self.is_sign(from) {
            from += 1;
        }
        while to > last && !self.is_sign(to) {
            to -= 1;
        }
        loop {
            let opens = from.checked_sub(1).filter(|&k| linked(k) && atoms[k].kind == Kind::Open && !self.border(k) && self.pair[k].is_some_and(|c| c <= to + 1));
            if let Some(k) = opens {
                to = to.max(self.pair[k].unwrap_or(to));
                from = k;
            } else if linked(to) && atoms[to + 1].kind == Kind::Close && !self.border(to + 1) && self.pair[to + 1].is_some_and(|o| o >= from) {
                to += 1;
            } else {
                return from..to + 1;
            }
        }
    }

    /// Le passage du .tex où se lit cette phrase de Word.
    pub fn passage(&self, sentence: usize) -> Option<Range<usize>> {
        let mut found = self.doc.sentences[sentence].old.clone().filter(|&u| !self.doc.units[u].blank()).filter_map(|u| self.atom[u]);
        let first = found.next()?;
        Some(self.around(first, found.next_back().unwrap_or(first), Some(sentence)))
    }

    /// Octets d'un passage : (fichier, début, fin).
    pub fn bytes(&self, passage: &Range<usize>) -> (usize, usize, usize) {
        let (a, b) = (&self.tex.atoms[passage.start], &self.tex.atoms[passage.end - 1]);
        (a.file, a.start, if a.file == b.file { b.end.max(a.end) } else { a.end })
    }

    /// Ces atomes se suivent-ils dans un même fichier ?
    fn unbroken(&self, passage: &Range<usize>) -> bool {
        self.tex.atoms[passage.clone()].windows(2).all(|w| w[0].file == w[1].file && w[0].end == w[1].start)
    }

    /// Tous les signes de la phrase sont-ils dans ce passage, et eux seuls ?
    pub fn untouched(&self, sentence: usize, passage: &Range<usize>) -> bool {
        let units = self.doc.sentences[sentence].old.clone();
        units.clone().all(|u| self.doc.units[u].blank() || self.atom[u].is_some())
            && passage.clone().all(|k| !self.is_sign(k) || self.units.get(&k).is_some_and(|r| units.contains(&r.start)))
    }

    /// L'auteur a-t-il repris cette phrase depuis l'envoi ? Une équation, une
    /// citation que Word écrit autrement ne compte pas.
    fn reworded(&self, sentence: usize, passage: &Range<usize>) -> bool {
        let end = self.signs.partition_point(|&k| k < passage.end);
        let mut from = self.rank[passage.start];
        let mut lost = false;
        let odd = |gap: Range<usize>, lost: bool| match &self.signs[gap] {
            [] => lost,
            gap => gap.iter().map(|&k| &self.tex.atoms[k]).any(|a| a.math.is_none() && matches!(a.kind, Kind::Word | Kind::Mark)),
        };
        for u in self.doc.sentences[sentence].old.clone().filter(|&u| !self.doc.units[u].blank()) {
            let Some(at) = self.atom[u].map(|k| self.rank[k]) else {
                lost = true;
                continue;
            };
            // Plusieurs signes de Word pour un seul du .tex (une citation).
            if at + 1 != from && odd(from..at, std::mem::take(&mut lost)) {
                return true;
            }
            from = at + 1;
        }
        odd(from..end, lost)
    }

    /// Pourquoi ce signe de Word ne se lit pas dans le .tex : l'auteur l'a
    /// changé depuis, sauf s'il vient d'une équation ou d'une citation que
    /// rien n'a reconnues.
    fn lost(&self, u: usize) -> Why {
        let unit = &self.doc.units[u];
        if unit.kind == Kind::Math || unit.formula.is_some() {
            return Why::new("math", "");
        }
        let old = self.doc.sentences[self.doc.sentence[u]].old.clone();
        let cited = self.known.citations(&self.doc.units[old.clone()]);
        let unknown = cited.iter().find(|(run, cite)| cite.is_none() && run.units.contains(&(u - old.start)));
        unknown.map_or_else(|| Why::new("mine", ""), |(run, _)| self.known.missing(run))
    }

    /// Trois mots sur cinq au moins se retrouvent : c'est bien cette phrase.
    fn sure(&self, sentence: usize) -> bool {
        let words: Vec<usize> = self.doc.sentences[sentence].old.clone().filter(|&u| self.doc.units[u].is_word()).collect();
        let found = words.iter().filter(|&&u| self.atom[u].is_some()).count();
        found > 0 && found * 5 >= words.len() * 3
    }

    /// Ce que dit un passage du .tex.
    pub fn said(&self, atoms: impl IntoIterator<Item = usize>) -> String {
        said_of(atoms.into_iter().map(|k| &self.tex.atoms[k]), |a| self.tex.source(a))
    }

    /// Un atome tel que l'auteur le lit : ses mots à lui, et la ponctuation,
    /// les citations et les équations telles que Word les montre.
    fn shown(&self, k: usize) -> String {
        let a = &self.tex.atoms[k];
        match (self.units.get(&k), a.kind) {
            (Some(r), kind) if kind != Kind::Word && self.atom[r.start] == Some(k) => self.doc.units[r.clone()].iter().map(|u| u.text.as_str()).collect(),
            (_, Kind::Space) => " ".into(),
            (_, Kind::Math) => pretty(&a.shown),
            (_, Kind::Cite) => format!("[{}]", a.shown.replace(',', ", ")),
            (_, Kind::Ref) if a.shown.is_empty() => "?".into(),
            (_, Kind::Word | Kind::Mark | Kind::Ref) => a.shown.clone(),
            _ => String::new(),
        }
    }

    /// Les atomes de l'équation qui contient celui-ci, marques comprises.
    pub fn equation(&self, k: usize) -> Option<Range<usize>> {
        let atoms = &self.tex.atoms;
        let same = |j: usize| atoms[j].math == atoms[k].math && atoms[j].file == atoms[k].file;
        atoms[k].math?;
        let from = (0..k).rev().take_while(|&j| same(j)).last().unwrap_or(k);
        Some(from..(k..atoms.len()).take_while(|&j| same(j)).last().unwrap_or(k) + 1)
    }

    /// Phrase de Word qui se lit dans cet atome.
    pub fn sentence_at(&self, k: usize) -> Option<usize> {
        self.owner[k]
    }

    /// Les deux voisins de cette phrase se touchent-ils dans le .tex ?
    pub fn neighbours_meet(&self, sentence: usize) -> bool {
        let old = &self.doc.sentences[sentence].old;
        let solid = |u: &usize| !self.doc.units[*u].blank();
        let left = (0..old.start).rev().find(solid).and_then(|u| self.atom[u]);
        let right = (old.end..self.doc.units.len()).find(solid).and_then(|u| self.atom[u]);
        matches!((left, right), (Some(a), Some(b)) if self.rank[b] == self.rank[a] + 1)
    }

    /// Ce qui reste du passage d'une phrase retirée : ses repères et ses
    /// commentaires. Une phrase que l'auteur a reprise, une note, la moitié
    /// d'un groupe ne partent pas sans lui.
    pub fn emptied(&self, sentence: usize, passage: &Range<usize>) -> Result<String, Why> {
        if !self.untouched(sentence, passage) {
            let gone = self.doc.sentences[sentence].old.clone().find(|&u| !self.doc.units[u].blank() && self.atom[u].is_none());
            let mine = self.reworded(sentence, passage);
            return Err(gone.filter(|_| !mine).map_or_else(|| Why::new("mine", ""), |u| self.lost(u)));
        }
        let mut rest = String::new();
        for k in passage.clone() {
            let source = self.tex.source(&self.tex.atoms[k]);
            let stays = match self.tex.atoms[k].kind {
                Kind::Open | Kind::Close => self.pair[k].is_none_or(|j| !passage.contains(&j)),
                Kind::Silent => {
                    rest.push_str(source);
                    source.split('\\').skip(1).any(|command| NOTES.contains(&command_name(command)))
                }
                _ => false,
            };
            if stays {
                return Err(Why::new("latex", ""));
            }
        }
        if self.unbroken(passage) { Ok(rest) } else { Err(Why::new("latex", "")) }
    }

    /// La commande qui imprime la liste des références : (fichier, octet).
    pub fn bibliography(&self) -> Option<(usize, usize)> {
        self.tex.atoms.iter().filter(|a| a.kind == Kind::Silent).find_map(|a| {
            let source = self.tex.source(a);
            let live = |at: &usize| !source[..*at].rsplit('\n').next().is_some_and(|line| line.contains('%'));
            let at = ["\\bibliography{", "\\printbibliography"].iter().find_map(|c| source.match_indices(c).map(|m| m.0).find(live))?;
            Some((a.file, a.start + at))
        })
    }

    /// Le blanc qui suit un passage fini en `end`, passé la note ou le repère
    /// qui s'y accroche.
    pub fn gap_after(&self, end: usize) -> Option<usize> {
        let atoms = &self.tex.atoms;
        let hangs = |k: &usize| matches!(atoms[*k].kind, Kind::Close | Kind::Silent) && !self.border(*k) && atoms[*k].end == atoms.get(*k + 1).map_or(0, |a| a.start);
        (end..atoms.len()).find(|k| !hangs(k)).filter(|&k| atoms[k].kind == Kind::Space && atoms[k].file == atoms[end - 1].file)
    }

    /// Ce que l'auteur a écrit de lui-même entre deux passages, si cela
    /// ressemble à ce texte (trois mots sur cinq).
    pub fn similar(&self, from: Option<usize>, to: Option<usize>, units: &[Unit]) -> Option<Range<usize>> {
        let free = |k: &usize| self.owner[*k].is_none();
        let start = from.or_else(|| to.map(|t| t - (0..t).rev().take_while(free).count()))?;
        let end = to.unwrap_or_else(|| start + (start..self.owner.len()).take_while(free).count());
        let mine: Vec<_> = self.tex.tokens.iter().filter(|t| !t.cite && t.atom >= start && t.atom < end && free(&t.atom)).collect();
        let words = words_of(units);
        let a: Vec<&str> = words.iter().map(|w| w.0.as_str()).collect();
        let b: Vec<&str> = mine.iter().map(|t| t.word.as_str()).collect();
        let shared: Vec<usize> = align_within(&a, &b, 1_000_000).into_iter().flatten().collect();
        (a.len() >= 4 && shared.len() * 5 >= a.len() * 3).then(|| self.around(mine[shared[0]].atom, mine[shared[shared.len() - 1]].atom, None))
    }

    /// Fond sa version d'une phrase dans le passage qui lui répond.
    pub fn merge(&self, sentence: usize, passage: &Range<usize>) -> Merge {
        let new = &self.doc.sentences[sentence].new;
        let merged = if !self.sure(sentence) {
            Err(Why::new("mine", ""))
        } else if !self.unbroken(passage) {
            Err(Why::new("latex", ""))
        } else {
            Merger::new(self, sentence, passage.clone()).run()
        };
        merged.unwrap_or_else(|why| {
            let there = render(new, 0..new.len(), &self.known, false).is_ok_and(|r| same(&r.said, &self.said(passage.clone())));
            if there { Merge::Done } else { Merge::Clash(why) }
        })
    }
}

/// Ce que devient une phrase retouchée.
#[derive(Debug, PartialEq)]
pub(super) enum Merge {
    /// Le passage réécrit, et la phrase avant et après, telle qu'elle se lit.
    /// `mine` : l'auteur y avait touché lui aussi depuis l'envoi.
    Ready { latex: String, before: String, after: String, mine: bool },
    /// Le .tex le dit déjà.
    Done,
    /// L'auteur a changé les mêmes mots, ou le LaTeX ne s'écrit pas à coup sûr.
    Clash(Why),
}

/// Deux passages disent la même chose, aux blancs de bord près.
fn same(a: &str, b: &str) -> bool {
    a.split_whitespace().eq(b.split_whitespace())
}

/// Une lecture de Word, blancs mis à part.
struct Side<'a> {
    units: &'a [Unit],
    /// Rang de chaque signe dans `units`.
    at: Vec<usize>,
}

impl<'a> Side<'a> {
    fn new(units: &'a [Unit], range: Range<usize>) -> Side<'a> {
        Side { units, at: range.filter(|&k| !units[k].blank()).collect() }
    }

    fn unit(&self, k: usize) -> &Unit {
        &self.units[self.at[k]]
    }

    fn forms(&self) -> Vec<&str> {
        self.at.iter().map(|&u| self.units[u].exact.as_str()).collect()
    }

    /// Un blanc sépare-t-il le signe `k` du précédent ?
    fn blank(&self, k: usize) -> bool {
        k > 0 && k < self.at.len() && self.at[k] > self.at[k - 1] + 1
    }

    fn span(&self, signs: &Range<usize>) -> Range<usize> {
        if signs.is_empty() { 0..0 } else { self.at[signs.start]..self.at[signs.end - 1] + 1 }
    }
}

/// Pourquoi une retouche ne se pose pas telle quelle.
enum Stop {
    /// Il faut reprendre avec elle ces signes d'avant.
    Wider(Range<usize>),
    Clash(Why),
}

impl From<Why> for Stop {
    fn from(why: Why) -> Stop {
        Stop::Clash(why)
    }
}

/// Une retouche posée : des atomes en moins, un texte en plus.
#[derive(Default)]
struct Patch {
    drop: Vec<usize>,
    /// Atome devant lequel va le texte.
    at: usize,
    text: Rendered,
    shown: String,
}

struct Merger<'a> {
    page: &'a Page<'a>,
    old: Side<'a>,
    new: Side<'a>,
    passage: Range<usize>,
    /// Rang du premier signe du passage, et nombre de signes.
    first: usize,
    count: usize,
    /// Groupes toujours ouverts dans la phrase.
    base: usize,
}

impl<'a> Merger<'a> {
    fn new(page: &'a Page<'a>, sentence: usize, passage: Range<usize>) -> Merger<'a> {
        let s = &page.doc.sentences[sentence];
        let first = page.rank[passage.start];
        let signs = passage.clone().filter(|&k| page.is_sign(k));
        let base = signs.clone().map(|k| page.depth[page.equation(k).map_or(k, |e| e.start)]).min().unwrap_or(0);
        let (old, new) = (Side::new(&page.doc.units, s.old.clone()), Side::new(&s.new, 0..s.new.len()));
        Merger { page, old, new, first, count: signs.count(), base, passage }
    }

    /// Atome du signe d'avant `i`.
    fn atom(&self, i: usize) -> Option<usize> {
        self.page.atom[self.old.at[i]]
    }

    /// Sa place parmi les signes du passage : 1 pour le premier.
    fn rank(&self, i: usize) -> Option<usize> {
        self.atom(i).map(|k| self.page.rank[k] - self.first + 1)
    }

    fn sign(&self, rank: usize) -> usize {
        self.page.signs[self.first + rank - 1]
    }

    /// Les blancs entre deux signes voisins du passage.
    fn blanks(&self, left: usize, right: usize) -> Vec<usize> {
        if left == 0 || right > self.count {
            return Vec::new();
        }
        (self.sign(left)..self.sign(right)).filter(|&k| self.page.tex.atoms[k].kind == Kind::Space).collect()
    }

    fn run(&self) -> Result<Merge, Why> {
        let mut map = align_within(&self.old.forms(), &self.new.forms(), 4_000_000);
        let patches = loop {
            self.settle(&mut map);
            let found: Result<Vec<Option<Patch>>, Stop> = hunks(&map, self.new.at.len()).iter().map(|h| self.patch(h)).collect();
            match found {
                Ok(list) => break list.into_iter().flatten().chain(self.joints(&map)?).collect::<Vec<Patch>>(),
                Err(Stop::Wider(signs)) if map[signs.clone()].iter().any(Option::is_some) => map[signs].fill(None),
                Err(Stop::Wider(_)) => return Err(Why::new("math", "")),
                Err(Stop::Clash(why)) => return Err(why),
            }
        };
        self.write(patches)
    }

    /// Une citation, un numéro de renvoi se touche d'un seul tenant : tout
    /// signe gardé au milieu d'une retouche la rejoint.
    fn settle(&self, map: &mut [Option<usize>]) {
        let mut before: Vec<Range<usize>> = Vec::new();
        for i in 0..map.len() {
            match before.last_mut() {
                Some(b) if self.atom(i).is_some() && self.atom(b.start) == self.atom(i) => b.end = i + 1,
                _ => before.push(i..i + 1),
            }
        }
        let after: Vec<Range<usize>> = self.page.known.blocks(self.new.units).into_iter().map(|r| self.new.at.partition_point(|&u| u < r.start)..self.new.at.partition_point(|&u| u < r.end)).collect();
        loop {
            let mut held = 0;
            for b in &before {
                let whole = map[b.start].is_some_and(|j| b.clone().all(|i| map[i] == Some(j + i - b.start)));
                if !whole {
                    held += map[b.clone()].iter_mut().filter_map(Option::take).count();
                }
            }
            for c in &after {
                let kept: Vec<usize> = (0..map.len()).filter(|&i| map[i].is_some_and(|j| c.contains(&j))).collect();
                if !kept.is_empty() && (kept.len() < c.len() || kept[kept.len() - 1] - kept[0] >= c.len()) {
                    held += kept.len();
                    kept.into_iter().for_each(|i| map[i] = None);
                }
            }
            if held == 0 {
                return;
            }
        }
    }

    /// Pose une retouche, si ses voisins sont encore là. `None` : le .tex la
    /// dit déjà.
    fn patch(&self, h: &Hunk) -> Result<Option<Patch>, Stop> {
        let place = |i: usize| self.rank(i).ok_or_else(|| self.page.lost(self.old.at[i]));
        let left = if h.old.start == 0 { 0 } else { place(h.old.start - 1)? };
        let right = if h.old.end == self.old.at.len() { self.count + 1 } else { place(h.old.end)? };
        let span = self.new.span(&h.new);
        let write = |in_math: bool| if span.is_empty() { Ok(Rendered::default()) } else { render(self.new.units, span.clone(), &self.page.known, in_math) };
        let whole = |seen: &[usize]| match (seen.first(), seen.last()) {
            (Some(a), Some(b)) => seen.windows(2).all(|w| w[1] - w[0] <= 1) && (*a == left + 1 || *b + 1 == right),
            _ => right == left + 1,
        };
        let seen = h.old.clone().map(place).collect::<Result<Vec<usize>, Why>>();
        let seen = match seen.and_then(|seen| if whole(&seen) { Ok(seen) } else { Err(Why::new("mine", "")) }) {
            Ok(seen) => seen,
            Err(why) => {
                // L'auteur est passé par là : a-t-il écrit la même chose ?
                let there = if left + 1 < right { self.page.said(self.sign(left + 1)..=self.sign(right - 1)) } else { String::new() };
                return if write(false).is_ok_and(|w| same(&w.said, &there)) { Ok(None) } else { Err(Stop::Clash(why)) };
            }
        };
        let mut patch = match (seen.first(), seen.last()) {
            (Some(&a), Some(&b)) => self.replaced(h, a, b, write)?,
            _ => Some(self.inserted(h, left, right, write)?),
        };
        if let Some(p) = &mut patch
            && p.drop.iter().any(|&k| self.page.tex.atoms[k].kind == Kind::Space && is_break(self.page.tex, k))
        {
            return Err(Stop::Clash(Why::new("latex", "")));
        }
        Ok(patch)
    }

    /// Du texte entre deux signes voisins.
    fn inserted(&self, h: &Hunk, left: usize, right: usize, write: impl Fn(bool) -> Result<Rendered, Why>) -> Result<Patch, Stop> {
        let page = self.page;
        let from = if left == 0 { self.passage.start } else { self.sign(left) + 1 };
        let to = if right > self.count { self.passage.end } else { self.sign(right) };
        let inside = (left > 0 && right <= self.count).then(|| page.equation(from - 1).filter(|e| e.contains(&to))).flatten();
        let text = write(inside.is_some())?;
        let blanks = self.blanks(left, right);
        // Le blanc qui séparait les deux signes reste d'un côté de l'ajout.
        let was = self.old.blank(h.old.start);
        let (l, r) = (self.new.blank(h.new.start), self.new.blank(h.new.end));
        let before = from..blanks.first().map_or(to, |k| *k) + 1;
        let after = blanks.last().map_or(from, |k| k + 1)..to + 1;
        let (lead, trail, range, drop) = match (r == was, l == was) {
            (true, _) => (l, false, before, Vec::new()),
            (_, true) => (false, r, after, Vec::new()),
            _ if was => (false, false, before, blanks),
            _ => (true, blanks.is_empty(), before, Vec::new()),
        };
        let at = self.slot(range, inside, lead || trail).ok_or_else(|| Why::new("latex", ""))?;
        Ok(self.dressed(h, Patch { drop, at, text, shown: String::new() }, lead, trail))
    }

    /// Entre deux signes, où glisser un ajout : hors des mises en forme ; un
    /// mot derrière un appel de note, une ponctuation contre son mot.
    fn slot(&self, range: Range<usize>, inside: Option<Range<usize>>, late: bool) -> Option<usize> {
        let page = self.page;
        let fits = |k: &usize| match &inside {
            Some(e) => *k > e.start && *k < e.end,
            None => page.depth[*k] >= self.base && !(*k > 0 && *k < page.tex.atoms.len() && page.equation(*k - 1).is_some_and(|e| e.contains(k))),
        };
        let low = range.clone().filter(fits).map(|k| page.depth[k]).min()?;
        let mut all = range.filter(fits).filter(|&k| page.depth[k] == low);
        if late { all.next_back() } else { all.next() }
    }

    /// Un texte à la place des signes `a` à `b` du passage (ou rien).
    fn replaced(&self, h: &Hunk, a: usize, b: usize, write: impl Fn(bool) -> Result<Rendered, Why>) -> Result<Option<Patch>, Stop> {
        let page = self.page;
        let atoms = &page.tex.atoms;
        let (from, to) = (self.sign(a), self.sign(b));
        let gone: Vec<usize> = (from..=to).filter(|&k| atoms[k].printed()).collect();
        let mut drop = gone.clone();
        let mut place = (usize::MAX, 0);
        let mut inside = None;
        for &k in gone.iter().filter(|&&k| page.is_sign(k)) {
            let mut here = (page.depth[k], k);
            if let Some(e) = page.equation(k) {
                if e.len() == 1 {
                    return Err(Stop::Clash(Why::new("math", "")));
                }
                if e.clone().all(|j| !page.is_sign(j) || (from..=to).contains(&j)) {
                    // L'équation entière : le texte prend sa place, marques comprises.
                    drop.extend([e.start, e.end - 1]);
                    here = (page.depth[e.start], e.start);
                } else if from > e.start && to < e.end {
                    inside = Some(e);
                } else {
                    return Err(self.whole(&e));
                }
            }
            place = place.min(here);
        }
        let text = match (self.recited(h, from, to), &inside) {
            (Some(same), _) => same,
            (_, Some(e)) => write(true).map_err(|_| self.whole(e))?,
            _ => write(false)?,
        };
        if let Some(why) = self.garbled(h, &gone) {
            return Err(Stop::Clash(why));
        }
        if !h.new.is_empty() && same(&text.said, &page.said(gone)) {
            return Ok(None);
        }
        // Les blancs de part et d'autre suivent les siens ; ceux qu'il n'a pas
        // touchés restent ceux du .tex.
        let (sl, sr) = (self.blanks(a - 1, a), self.blanks(b, b + 1));
        let (ol, or) = (self.old.blank(h.old.start), self.old.blank(h.old.end));
        let (l, r) = (self.new.blank(h.new.start), self.new.blank(h.new.end));
        let (mut lead, mut trail) = (false, false);
        if !h.new.is_empty() {
            lead = l && !ol && sl.is_empty();
            trail = r && !or && sr.is_empty();
            drop.extend(sl.iter().filter(|_| ol && !l).chain(sr.iter().filter(|_| or && !r)));
        } else if !l {
            drop.extend(sl.iter().filter(|_| ol).chain(sr.iter().filter(|_| or)));
        } else if ol && or && !sl.is_empty() && !sr.is_empty() {
            // Un seul blanc reste entre les deux voisins : hors d'une mise en
            // forme plutôt qu'à son bord, le saut de ligne plutôt que
            // l'espace, l'espace plutôt que l'insécable.
            let worth = |list: &[usize]| {
                let blank = |s: &str| if s.contains('\n') { 2 } else { i32::from(s.trim().is_empty()) };
                list.iter().map(|&k| (std::cmp::Reverse(page.depth[k]), blank(page.tex.source(&atoms[k])))).max()
            };
            drop.extend(if worth(&sl) > worth(&sr) { &sr } else { &sl });
        } else {
            lead = !ol && !or && sl.is_empty() && sr.is_empty();
        }
        Ok(Some(self.dressed(h, Patch { drop, at: place.1, text: self.cased(h, a, text), shown: String::new() }, lead, trail)))
    }

    /// Une citation qu'il a retouchée et qu'on ne reconnaît plus : « (RGI 0.7
    /// Consortium 2023) » resterait en clair à la place d'un `\cite`.
    fn garbled(&self, h: &Hunk, gone: &[usize]) -> Option<Why> {
        if !gone.iter().any(|&k| self.page.tex.atoms[k].kind == Kind::Cite) {
            return None;
        }
        let units = self.new.units;
        let known = self.page.known.citations(units);
        let closes = |u: usize| units[u + 1..].iter().find(|n| n.text.len() > 1 || n.kind != Kind::Word).is_some_and(|n| matches!(n.text.as_str(), ")" | ";"));
        let year = self.new.span(&h.new).find(|&u| is_year(&units[u].text) && closes(u) && !known.iter().any(|(run, _)| run.units.contains(&u)))?;
        let from = units[..year].iter().rposition(|u| matches!(u.text.as_str(), "(" | ";")).map_or(0, |k| k + 1);
        Some(Why::new("cite", &text_of(&units[from..=year])))
    }

    /// L'équation entière, si ses signes se récrivent en clair sans rien
    /// perdre (« −0,4 »).
    fn whole(&self, e: &Range<usize>) -> Stop {
        let mine: Vec<usize> = (0..self.old.at.len()).filter(|&i| self.atom(i).is_some_and(|k| e.contains(&k))).collect();
        let plain = |i: &usize| match self.old.unit(*i) {
            u if u.kind == Kind::Word => u.text.chars().all(|c| c.is_ascii_digit()),
            u => u.kind == Kind::Mark,
        };
        match (mine.first(), mine.last()) {
            (Some(&a), Some(&b)) if mine.iter().all(plain) => Stop::Wider(a..b + 1),
            _ => Stop::Clash(Why::new("math", "")),
        }
    }

    /// Une citation remplacée par une autre de la même forme : la commande et
    /// ses options restent, les clés changent. De même un nombre dans son
    /// unité : « \SI{1.3}{\celsius} ».
    fn recited(&self, h: &Hunk, from: usize, to: usize) -> Option<Rendered> {
        let known = &self.page.known;
        let atom = Some(&self.page.tex.atoms[from]).filter(|_| from == to)?;
        let (old, new) = (self.old.span(&h.old), self.new.span(&h.new));
        if atom.kind == Kind::Ref && !atom.shown.is_empty() {
            let now: String = self.new.units[new].iter().map(|u| u.exact.as_str()).collect();
            let number = now.find(|c: char| !c.is_ascii_digit() && !matches!(c, '-' | '.')).map_or(now.as_str(), |at| &now[..at]);
            let latex = with_number(self.page.tex.source(atom), number)?;
            let said = said_of(&self.page.tex.reread(&latex), |_| "");
            return (said == now).then_some(Rendered { latex, said, tied: false });
        }
        if atom.kind != Kind::Cite {
            return None;
        }
        let units = &self.old.units[old.clone()];
        let (was, _) = known.citations(units).into_iter().find(|(r, _)| r.units == (0..units.len()))?;
        let (run, cite) = known.citations(self.new.units).into_iter().find(|(r, _)| r.units == new)?;
        let keys = cite?.1;
        let source = self.page.tex.source(atom);
        let command = &source[..source.rfind('{')?];
        (was.form == run.form).then(|| Rendered { latex: format!("{command}{{{keys}}}"), said: said_cite(&keys), tied: false })
    }

    /// Sa majuscule de début de phrase n'en est plus une si la phrase de
    /// l'auteur commence autrement, et inversement.
    fn cased(&self, h: &Hunk, a: usize, mut text: Rendered) -> Rendered {
        if h.new.is_empty() {
            return text;
        }
        let atom = &self.page.tex.atoms[self.sign(a)];
        let (old, new) = (self.old.unit(h.old.start), self.new.unit(h.new.start));
        let upper = |s: &str| s.starts_with(char::is_uppercase);
        let swapped = old.kind == Kind::Word && atom.kind == Kind::Word && new.kind == Kind::Word && old.loose() == atom.shown.to_lowercase() && upper(&old.text) != upper(&atom.shown);
        if swapped && upper(&new.text) == upper(&old.text) {
            for s in [&mut text.latex, &mut text.said] {
                if let Some(c) = s.chars().next() {
                    let other: String = if c.is_uppercase() { c.to_lowercase().collect() } else { c.to_uppercase().collect() };
                    s.replace_range(..c.len_utf8(), &other);
                }
            }
        }
        text
    }

    /// Les blancs de l'ajout, et ce que l'auteur en lira.
    fn dressed(&self, h: &Hunk, mut patch: Patch, lead: bool, trail: bool) -> Patch {
        patch.shown = text_of(&self.new.units[self.new.span(&h.new)]);
        for s in [&mut patch.text.latex, &mut patch.text.said, &mut patch.shown] {
            if lead {
                s.insert(0, ' ');
            }
            if trail {
                s.push(' ');
            }
        }
        if lead && patch.text.tied {
            patch.text.latex.replace_range(..1, "~");
        }
        patch
    }

    /// Deux mots gardés qu'il a collés, ou séparés.
    fn joints(&self, map: &[Option<usize>]) -> Result<Vec<Patch>, Why> {
        let mut out = Vec::new();
        for i in 1..map.len() {
            let (Some(j), Some(p)) = (map[i], map[i - 1]) else { continue };
            let words = self.old.unit(i).kind == Kind::Word && self.old.unit(i - 1).kind == Kind::Word;
            let (was, is) = (self.old.blank(i), self.new.blank(j));
            let (Some(a), Some(b)) = (self.rank(i - 1), self.rank(i)) else { continue };
            if j != p + 1 || !words || was == is || b != a + 1 {
                continue;
            }
            let blanks = self.blanks(a, b);
            if was {
                out.push(Patch { drop: blanks, ..Patch::default() });
            } else if blanks.is_empty() {
                let at = self.slot(self.sign(a) + 1..self.sign(b) + 1, None, true).ok_or_else(|| Why::new("latex", ""))?;
                out.push(Patch { at, text: Rendered { latex: " ".into(), said: " ".into(), tied: false }, shown: " ".into(), ..Patch::default() });
            }
        }
        Ok(out)
    }

    /// Le passage avec ces retouches, relu pour en être sûr.
    fn write(&self, patches: Vec<Patch>) -> Result<Merge, Why> {
        let (page, tex) = (self.page, self.page.tex);
        let mut gone = vec![false; self.passage.len()];
        // La marque d'une équation que le passage ne contient qu'à moitié.
        if patches.iter().flat_map(|p| &p.drop).any(|k| !self.passage.contains(k)) {
            return Err(Why::new("latex", ""));
        }
        patches.iter().flat_map(|p| &p.drop).for_each(|k| gone[k - self.passage.start] = true);
        let dropped = |k: usize, gone: &[bool]| gone[k - self.passage.start];
        // Une mise en forme vidée disparaît avec son texte.
        for open in self.passage.clone() {
            let Some(close) = page.pair[open].filter(|c| *c > open && *c < self.passage.end) else { continue };
            let mut signs = (open + 1..close).filter(|&k| page.is_sign(k)).peekable();
            if signs.peek().is_some() && signs.all(|k| dropped(k, &gone)) && !patches.iter().any(|p| !p.text.latex.is_empty() && p.at > open && p.at <= close) {
                gone[open - self.passage.start] = true;
                gone[close - self.passage.start] = true;
            }
        }
        let (mut latex, mut said, mut before, mut after) = (String::new(), String::new(), String::new(), String::new());
        let mut seam = false;
        for k in self.passage.start..=self.passage.end {
            for p in patches.iter().filter(|p| p.at == k && !p.text.latex.is_empty()) {
                seal(&mut latex, &p.text.latex);
                latex.push_str(&p.text.latex);
                said.push_str(&p.text.said);
                after.push_str(&p.shown);
                seam = true;
            }
            if k == self.passage.end {
                break;
            }
            let shown = page.shown(k);
            before.push_str(&shown);
            if dropped(k, &gone) {
                seam = true;
                continue;
            }
            let source = tex.source(&tex.atoms[k]);
            if std::mem::take(&mut seam) {
                seal(&mut latex, source);
            }
            latex.push_str(source);
            said.push_str(&page.said([k]));
            after.push_str(&shown);
        }
        let (file, start, end) = page.bytes(&self.passage);
        if latex == tex.files[file].text[start..end] {
            return Ok(Merge::Done);
        }
        let read = tex.reread(&latex);
        let level = |atoms: &[Atom]| atoms.iter().map(|a| i32::from(a.kind == Kind::Open) - i32::from(a.kind == Kind::Close)).sum::<i32>();
        let sound = same(&said_of(&read, |a| &latex[a.start..a.end]), &said) && level(&read) == level(&tex.atoms[self.passage.clone()]);
        if !sound {
            return Err(Why::new("latex", ""));
        }
        let mine = page.reworded(page.doc.sentence[self.old.at[0]], &self.passage);
        let tidy = |s: String| s.trim().replace("  ", " ");
        Ok(Merge::Ready { latex, before: tidy(before), after: tidy(after), mine })
    }
}

/// Une commande qui avale les blancs, ou à laquelle une lettre se collerait,
/// se ferme avant ce qui la suit désormais.
fn seal(latex: &mut String, next: &str) {
    let end = latex.trim_end().len();
    if ends_with_command(&latex[..end]) && next.starts_with(|c: char| c.is_alphabetic() || c.is_whitespace()) {
        latex.truncate(end);
        latex.push_str("{}");
    }
}

#[cfg(test)]
mod tests {
    use super::super::tex::read_tex;
    use super::super::word::Shape;
    use super::super::word::tests::doc;
    use super::*;
    use std::path::Path;

    /// Le .tex une fois ses retouches fondues, ou pourquoi elles attendent
    /// (« =… »). `word` : le paragraphe du .docx, « gardé [-retiré-][+ajouté+] ».
    fn merged(word: &str, source: &str) -> String {
        let text = source.to_string();
        let tex = read_tex(Path::new("/m.tex"), &move |_| Some(text.clone()));
        let doc = doc(&[word]);
        let page = Page::new(&doc, &tex);
        let mut out = source.to_string();
        for k in (0..doc.sentences.len()).rev().filter(|&k| doc.sentences[k].shape == Shape::Edited) {
            let Some(passage) = page.passage(k) else { return "=lost".into() };
            match page.merge(k, &passage) {
                Merge::Ready { latex, .. } => {
                    let (_, start, end) = page.bytes(&passage);
                    out.replace_range(start..end, &latex);
                }
                Merge::Done => return "=done".into(),
                Merge::Clash(why) => return format!("={} {}", why.kind, why.what).trim().into(),
            }
        }
        out
    }

    #[test]
    fn words_are_swapped_added_and_removed_in_place() {
        let tex = "Rain falls. Snow covers\n  the ice in June. Melt starts.";
        assert_eq!(merged("Rain falls. Snow [-covers-][+hides+] the ice in June. Melt starts.", tex), tex.replace("covers", "hides"));
        assert_eq!(merged("Rain falls. Snow covers the [+old +]ice in June. Melt starts.", tex), tex.replace("the ice", "the old ice"));
        assert_eq!(merged("Rain falls. Snow covers [+all +]the ice in June. Melt starts.", tex), tex.replace("covers", "covers all"));
        assert_eq!(merged("Rain falls. Snow covers the ice[- in June-]. Melt starts.", tex), tex.replace(" in June", ""));
        assert_eq!(merged("Rain falls. [+In June, s+][-S-]now covers the ice[- in June-]. Melt starts.", tex), tex.replace("Snow", "In June, snow").replace("ice in June", "ice"));
        assert_eq!(merged("Rain falls. Snow covers[+,+] the ice in June. Melt starts.", tex), tex.replace("covers", "covers,"));
        assert_eq!(merged("Rain falls. Snow covers the ice in June[-.-][+?+] Melt starts.", tex), tex.replace("June.", "June?"));
    }

    #[test]
    fn a_line_break_outlives_the_word_beside_it() {
        assert_eq!(merged("Snow covers the [-old -]ice in June.", "Snow covers the\nold ice in June."), "Snow covers the\nice in June.");
        assert_eq!(merged("Snow covers the [-old -]ice in June.", "Snow covers the old\nice in June."), "Snow covers the\nice in June.");
        assert_eq!(merged("The glacier[- -]s melt in June.", "The glacier s melt in June."), "The glaciers melt in June.");
        assert_eq!(merged("The ice[+ +]sheet melts in June.", "The icesheet melts in June."), "The ice sheet melts in June.");
    }

    #[test]
    fn what_the_author_wrote_nearby_stays() {
        let tex = "Every June, fresh snow covers the thin ice of the north.";
        assert_eq!(merged("Snow covers the ice of the [-north-][+south+].", tex), tex.replace("north", "south"));
        assert_eq!(merged("Snow covers the ice[- of the north-].", tex), tex.replace(" of the north", ""));
        // Sa majuscule n'en est plus une derrière les mots de l'auteur.
        assert_eq!(merged("[-Snow-][+Firn+] covers the ice of the north.", tex), tex.replace("snow", "firn"));
    }

    #[test]
    fn the_same_words_changed_twice_wait_for_the_author() {
        assert_eq!(merged("Snow [-covers-][+hides+] the ice of the north.", "Snow buries the ice of the north."), "=mine");
        assert_eq!(merged("Snow covers the [-ice-][+firn+] of the north.", "Snow covers the thin firn field of the north."), "=mine");
        assert_eq!(merged("Snow [-covers-][+hides+] the ice of the north.", "Snow hides the ice of the north."), "=done");
        assert_eq!(merged("Snow covers the [+old +]ice of the north.", "Snow covers the old ice of the north."), "=done");
        assert_eq!(merged("Snow covers the [-old -]ice of the north.", "Snow covers the ice of the north."), "=done");
    }

    #[test]
    fn emphasis_follows_its_words() {
        let tex = "The \\emph{very old} ice \\textbf{melts} here.";
        assert_eq!(merged("The very old ice [-melts-][+thaws+] here.", tex), tex.replace("melts", "thaws"));
        assert_eq!(merged("The [-very -]old ice melts here.", tex), tex.replace("very old", "old"));
        assert_eq!(merged("The very[- old-] ice melts here.", tex), tex.replace("very old", "very"));
        assert_eq!(merged("The [-very old -]ice melts here.", tex), tex.replace("\\emph{very old} ", ""));
        assert_eq!(merged("The very old ice melts[+ fast+] here.", tex), tex.replace("} here", "} fast here"));
        assert_eq!(merged("The very old [+blue +]ice melts here.", tex), tex.replace("} ice", "} blue ice"));
    }

    #[test]
    fn comments_and_marks_of_the_author_stay() {
        let tex = "Snow covers % vérifier\nthe old ice\\label{x} in June.";
        assert_eq!(merged("Snow covers the [-old-][+thin+] ice in June.", tex), tex.replace("old", "thin"));
        assert_eq!(merged("Snow [-covers-][+hides+] the old ice in June.", tex), tex.replace("covers", "hides"));
        assert_eq!(merged("Snow covers the old ice[- in June-].", tex), tex.replace(" in June", ""));
    }

    #[test]
    fn special_signs_are_written_in_latex() {
        assert_eq!(merged("About [-half-][+50% & more+] of the ice melts.", "About half of the ice melts."), "About 50\\% \\& more of the ice melts.");
        assert_eq!(merged("Ice melts [+(−2 to 3 °C) +]in June.", "Ice melts in June."), "Ice melts ($-2$ to 3 $^\\circ$C) in June.");
        assert_eq!(merged("Ice melts [+at 3 °C +]in June.", "Ice melts in June. Air at 4~\\textdegree{}C."), "Ice melts at 3 \\textdegree{}C in June. Air at 4~\\textdegree{}C.");
        assert_eq!(merged("Air at [-4-][+6+] °C.", "Air at 4~$^{\\circ}$C."), "Air at 6~$^{\\circ}$C.");
        assert_eq!(merged("Losses of [-9.0-][+9.4+] ± 0.9 Gt yr⁻¹ here.", "Losses of 9.0~$\\pm$~0.9~Gt~yr$^{-1}$ here."), "Losses of 9.4~$\\pm$~0.9~Gt~yr$^{-1}$ here.");
    }

    #[test]
    fn numbers_in_maths_change_inside_the_equation() {
        let tex = "A slope of $-0.004$ holds for $\\alpha_z$ here.";
        assert_eq!(merged("A slope of −0.[-004-][+005+] holds for αz here.", tex), tex.replace("004", "005"));
        assert_eq!(merged("A slope of [-−0.004-][+zero+] holds for αz here.", tex), tex.replace("$-0.004$", "zero"));
    }

    #[test]
    fn citations_change_by_their_keys() {
        let tex = "Ice darkens~\\citep{Ren2021,Pu2020}. Smoke spreads \\citep{Wang2019}. As \\citet{Pu2020} show, it melts.";
        let said = |first: &str| format!("Ice darkens {first}. Smoke spreads (Wang 2019). As Pu et al. (2020) show, it melts.");
        assert_eq!(merged(&said("(Ren et al. 2021; Pu et al. 2020[+; Wang 2019+])"), tex), tex.replace("Pu2020}. S", "Pu2020,Wang2019}. S"));
        assert_eq!(merged(&said("(Ren et al. 2021[-; Pu et al. 2020-])"), tex), tex.replace(",Pu2020", ""));
        assert_eq!(merged(&said("[-(Ren et al. 2021; Pu et al. 2020)-]").replace(" [-", "[- "), tex), tex.replace("~\\citep{Ren2021,Pu2020}", ""));
        assert_eq!(merged(&said("(Ren et al. 2021; Pu et al. 2020[+; Zed et al. 2031+])"), tex), "=cite Zed et al. 2031");
        assert_eq!(merged(&said("(Ren et al. 202[-1-][+4+]; Pu et al. 2020)"), tex), "=cite Ren et al. 2024");
    }

    #[test]
    fn figure_numbers_point_to_their_labels() {
        let tex = "It peaks in 2018 (Fig.~\\ref{fig:map}b). See Fig.~\\ref{fig:dose} too.";
        let said = |first: &str| format!("It peaks in 2018 ({first}). See Fig. 2 too.");
        assert_eq!(merged(&said("Fig. [-1b-][+2a+]"), tex), tex.replace("\\ref{fig:map}b", "\\ref{fig:dose}a"));
        assert_eq!(merged(&said("Fig. 1[-b-][+c+]"), tex), tex.replace("}b", "}c"));
        assert_eq!(merged(&said("Fig. [-1-][+9+]b"), tex), "=ref Fig. 9");
    }

    #[test]
    fn a_changed_value_stays_in_its_command() {
        let tex = "Ice warms by \\SI{1.3}{\\celsius} in \\cref{fig:a} and \\SI[x]{12}{\\metre\\per\\second} in \\cref{fig:b}.";
        let said = |value: &str, figure: &str, wind: &str| merged(&format!("Ice warms by {value} in {figure} and {wind} in Fig. 2."), tex);
        assert_eq!(said("[-1.3-][+1.4+]\u{a0}°C", "Fig. 1", "12 m s⁻¹"), tex.replace("1.3", "1.4"));
        assert_eq!(said("1.3 °C", "Fig. 1", "[-12-][+−9.5+] m s⁻¹"), tex.replace("12", "-9.5"));
        assert_eq!(said("1.3 [-°C-][+K+]", "Fig. 1", "12 m s⁻¹"), tex.replace("\\SI{1.3}{\\celsius}", "1.3 K"));
        assert_eq!(said("1.3 °C[+ or more+]", "Fig. 1", "12 m s⁻¹"), tex.replace("celsius}", "celsius} or more"));
        assert_eq!(said("1.3 °C", "Fig. [-1-][+2+]", "12 m s⁻¹"), tex.replace("fig:a", "fig:b"));
        assert_eq!(said("1.3 °C", "[-Fig. 1-][+the north+]", "12 m s⁻¹"), tex.replace("\\cref{fig:a}", "the north"));
    }

    /// Un paragraphe signe par signe : ce que lit Word, et son .tex.
    const SIGNS: [(&str, &str); 23] = [
        ("Glaciers", "Glaciers"),
        ("in", "in"),
        ("the", "the"),
        ("north", "\\emph{north}"),
        ("darken", "darken"),
        ("by", "by"),
        ("−0.004", "$-0.004$"),
        ("each", "each"),
        ("summer", "summer"),
        ("(Ren et al. 2021; Pu et al. 2020),", "\\citep{Ren2021,Pu2020},"),
        ("and", "and"),
        ("snow", "snow% à revoir\n"),
        ("melts", "melts"),
        ("5%", "5\\%"),
        ("faster", "faster"),
        ("(Fig. 1b)", "(Fig.~\\ref{fig:map}b)"),
        ("when", "when"),
        ("smoke", "\\textbf{smoke"),
        ("from", "from"),
        ("fires", "fires}"),
        ("arrives", "arrives"),
        ("over", "over"),
        ("ice.", "ice."),
    ];

    /// Un mot qu'on peut remplacer sans toucher au reste.
    fn plain(k: usize) -> bool {
        SIGNS[k].0.chars().all(char::is_alphabetic)
    }

    #[test]
    fn his_word_and_mine_both_stay() {
        let word = |k: usize, change: &str| SIGNS.iter().enumerate().map(|(i, s)| if i == k { change.to_string() } else { s.0.to_string() }).collect::<Vec<_>>().join(" ");
        let tex = |swaps: &[(usize, &str)]| {
            let sign = |(i, s): (usize, &(&str, &str))| swaps.iter().find(|w| w.0 == i).map_or(s.1.to_string(), |w| s.1.replace(s.0, w.1));
            SIGNS.iter().enumerate().map(sign).collect::<Vec<_>>().join(" ")
        };
        for his in (0..SIGNS.len()).filter(|&k| plain(k)) {
            let change = word(his, &format!("[-{}-][+Quartz+]", SIGNS[his].0));
            assert_eq!(merged(&change, &tex(&[])), tex(&[(his, "Quartz")]), "{change}");
            for mine in (0..SIGNS.len()).filter(|&k| plain(k)) {
                let seen = merged(&change, &tex(&[(mine, "Basalt")]));
                let both = tex(&[(his, "Quartz"), (mine, "Basalt")]);
                match his.abs_diff(mine) {
                    0 => assert_eq!(seen, "=mine", "{change}"),
                    1 => assert!(seen == both || seen == "=mine", "{change} : {seen}"),
                    _ => assert_eq!(seen, both, "{change}"),
                }
            }
        }
    }

    /// Des retouches au hasard des deux côtés : ce qui se fond dit ses mots et
    /// les miens, rien de plus, et garde chaque commande.
    #[test]
    fn whatever_merges_says_his_words_and_mine() {
        let mut seed = 7_u64;
        let mut dice = |n: u64| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (seed >> 33) % n
        };
        let words = |text: &str| {
            let mut list: Vec<String> = text.split(|c: char| !c.is_alphabetic()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect();
            list.sort();
            list
        };
        let mut merges = 0;
        for round in 0..600 {
            let (mut word, mut tex, mut wanted) = (String::new(), String::new(), String::new());
            for (k, (seen, source)) in SIGNS.iter().enumerate() {
                let (his, mine) = (dice(24), dice(24));
                let sound = plain(k);
                // Lui : un mot retiré, remplacé ou ajouté derrière.
                word.push_str(&match his {
                    0 if sound => format!("[-{seen} -]"),
                    1 if sound => format!("[-{seen}-][+his{k}+] "),
                    2 => format!("{seen} [+new{k} +]"),
                    _ => format!("{seen} "),
                });
                // Moi, dans le .tex.
                let source = match mine {
                    0 if sound => source.replace(seen, ""),
                    1 if sound => source.replace(seen, &format!("mine{k}")),
                    2 => format!("{source} extra{k}"),
                    _ => source.to_string(),
                };
                tex.push_str(&format!("{source} "));
                wanted.push_str(&match his {
                    0 if sound => source.replace(seen, ""),
                    1 if sound => source.replace(seen, "his"),
                    2 => format!("{source} new"),
                    _ => source,
                });
                wanted.push(' ');
            }
            let (word, tex) = (word.trim_end(), tex.trim_end());
            let seen = merged(word, tex);
            if seen.starts_with('=') {
                continue;
            }
            merges += 1;
            // Une mise en forme vidée part avec ses mots.
            let bare = |text: &str| words(&text.replace("\\emph", "").replace("\\textbf", ""));
            assert_eq!(bare(&seen), bare(&wanted), "{round}\n{word}\n{tex}\n{seen}");
        }
        assert!(merges > 300, "{merges}");
    }
}
