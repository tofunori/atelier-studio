//! Ce qu'une version a changé, montré dans son propre texte.
//!
//! Deux états du document se lisent d'abord comme des textes finis (la
//! Lecture du panneau : tous les suivis acceptés), puis se réunissent en un
//! seul modèle : ce qui est venu y est ajouté, ce qui est parti y est barré,
//! à sa place. Le panneau le dessine comme n'importe quel document suivi.
//! Personne n'a donc besoin d'avoir suivi quoi que ce soit : un texte corrigé
//! sans suivi, une rangée retirée, une figure remplacée se voient aussi.
//!
//! Un changement est un endroit du texte, pas une marque : un mot remplacé,
//! cinq paragraphes collés d'un coup comptent pour un.

use crate::sections::Section;
use crate::blend::{Source, blend, restyled};
use crate::feedback::align;
use crate::figure::FigureBlock;
use crate::float::Float;
use crate::model::{Author, Change, Comment, DocModel, HeaderFooter, Note, Para, Segment};
use crate::shapes::Shape;
use crate::story::{ENDNOTES, FOOTNOTES};
use crate::tables::Table;
use crate::{DOCUMENT, Docx, Result};
use std::cell::OnceCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::ops::Range;

// ------------------------------------------------------------- les deux états

/// Un état du document, prêt à être montré ou comparé.
pub struct State {
    pub model: DocModel,
    /// Contenu de chaque image : partie du paquet, relation → (empreinte, taille).
    prints: HashMap<String, HashMap<String, (u32, u64)>>,
}

impl State {
    pub fn read(docx: &mut Docx) -> Result<State> {
        let model = docx.model()?;
        let mut parts = [DOCUMENT, FOOTNOTES, ENDNOTES].map(String::from).to_vec();
        parts.extend(model.headers.iter().map(|h| part_of_header(&h.id)));
        let prints = docx.rel_prints(&parts)?;
        Ok(State { model, prints })
    }
}

fn part_of_header(id: &str) -> String {
    format!("word/{id}.xml")
}

fn part_of_note(kind: &str) -> &'static str {
    if kind == "endnote" { ENDNOTES } else { FOOTNOTES }
}

/// Un état et sa révision. Une image que le document actuel (`live`) n'a pas
/// à la même place y est nommée `relation@révision` : elle se lit dans cet
/// état-là. Les autres gardent leur nom, et le panneau, son image.
#[derive(Clone, Copy)]
pub struct Side<'a> {
    pub state: &'a State,
    pub rev: &'a str,
    pub live: Option<&'a State>,
}

impl Side<'_> {
    fn print(&self, part: &str, rel: &str) -> Option<(u32, u64)> {
        self.state.prints.get(part)?.get(rel).copied()
    }

    fn media(&self, part: &str, rel: &str) -> String {
        let mine = self.print(part, rel);
        let same = mine.is_some() && self.live.is_some_and(|l| l.prints.get(part).and_then(|m| m.get(rel)).copied() == mine);
        if same { rel.to_string() } else { format!("{rel}@{}", self.rev) }
    }

    fn segment(&self, part: &str, s: &Segment) -> Segment {
        Segment { media: s.media.as_ref().map(|rel| self.media(part, rel)), ..s.clone() }
    }

    fn shape(&self, part: &str, s: &Shape) -> Shape {
        let mut s = s.clone();
        for p in &mut s.parts {
            p.media = p.media.take().map(|rel| self.media(part, &rel));
        }
        s
    }

    /// Un dessin, d'où qu'il vienne : ses images valent par leur contenu, et
    /// ni sa place dans le texte ni son rang d'empilement n'en font partie.
    fn drawing(&self, part: &str, s: &Shape) -> String {
        let mut s = Shape { seg: None, z: 0, ..s.clone() };
        for p in &mut s.parts {
            p.media = p.media.take().map(|rel| self.picture(part, &rel));
        }
        serde_json::to_string(&s).unwrap_or_default()
    }

    fn picture(&self, part: &str, rel: &str) -> String {
        self.print(part, rel).map_or_else(|| format!("{rel}@{}", self.rev), |(crc, n)| format!("{crc:x}+{n:x}"))
    }
}

/// Une version telle qu'elle était : ses suivis, ses commentaires.
pub fn alone(side: &Side) -> DocModel {
    let mut m = side.state.model.clone();
    let dress = |paras: &mut Vec<Para>, part: &str| {
        for p in paras {
            p.segments.iter_mut().filter(|s| s.media.is_some()).for_each(|s| *s = side.segment(part, s));
            p.shapes.iter_mut().for_each(|s| *s = side.shape(part, s));
        }
    };
    dress(&mut m.paragraphs, DOCUMENT);
    m.notes.iter_mut().for_each(|n| dress(&mut n.paragraphs, part_of_note(n.kind)));
    m.headers.iter_mut().for_each(|h| dress(&mut h.paragraphs, &part_of_header(&h.id)));
    m
}

/// Qui a fait ces changements.
#[derive(Clone, Copy)]
pub struct Voice<'a> {
    /// Le nom à donner quand le texte ne le dit pas.
    pub who: &'a str,
    /// Une seule main a fait cette version : tout est d'elle.
    pub alone: bool,
    /// Suivis de l'état d'après qu'un agent a posés, sous le nom de
    /// l'utilisateur ([`crate::marks::list`]).
    pub agents: &'a BTreeMap<u32, String>,
}

/// `new`, avec ce qui a changé depuis `old`.
pub fn between(old: &Side, new: &Side, voice: Voice) -> DocModel {
    let (a, b) = (&old.state.model, &new.state.model);
    let author = |c: &Change| voice.agents.get(&c.id).cloned().unwrap_or_else(|| c.author.clone());
    let known = b.changes.iter().filter(|c| !voice.alone && !c.author.is_empty());
    let writers = known.clone().map(|c| (c.id, author(c))).collect();
    let dressers = known.filter(|c| c.kind == "format").filter_map(|c| Some((c.paragraph.clone()?, author(c)))).collect();
    let (threads, talk) = new_threads(a, b);
    let (order, notes) = pair_notes(a, b);
    let mut cx = Cx { who: voice.who, writers, dressers, talk, notes, changes: Vec::new(), open: false, homes: HashMap::new() };

    let mut body = Story::new("", [DOCUMENT; 2].map(String::from), [&a.tables, &b.tables], [old, new]);
    cx.blocks(&mut body, &a.paragraphs, &b.paragraphs);

    let mut notes = Vec::new();
    for (was, now) in order {
        let (was, now) = (was.map(|i| &a.notes[i]), now.map(|j| &b.notes[j]));
        let Some(n) = now.or(was) else { continue };
        let id = if now.is_some() { n.id.clone() } else { cx.notes.get(&n.id).cloned().unwrap_or_default() };
        let tables = [was, now].map(|n| n.map_or(&[][..], |n| &n.tables));
        let mut story = Story::new(&id, [part_of_note(n.kind); 2].map(String::from), tables, [old, new]);
        cx.blocks(&mut story, was.map_or(&[], |n| &n.paragraphs), now.map_or(&[], |n| &n.paragraphs));
        notes.push(Note { id, kind: n.kind, number: n.number, paragraphs: story.out, tables: story.tables });
    }

    let mut headers = Vec::new();
    for h in &b.headers {
        let was = a.headers.iter().find(|x| x.kind == h.kind && x.which == h.which);
        let tables = [was.map_or(&[][..], |w| &w.tables), &h.tables];
        let mut story = Story::new(&h.id, [&was.unwrap_or(h).id, &h.id].map(|id| part_of_header(id)), tables, [old, new]);
        cx.blocks(&mut story, was.map_or(&[], |w| &w.paragraphs), &h.paragraphs);
        headers.push(HeaderFooter { id: h.id.clone(), kind: h.kind, which: h.which.clone(), paragraphs: story.out, tables: story.tables });
    }

    let comments: Vec<Comment> = threads.into_iter().map(|c| Comment { paragraph: c.paragraph.as_ref().and_then(|p| cx.homes.get(p)).cloned(), ..c.clone() }).collect();
    let changes = cx.changes;
    let mut by: BTreeMap<&str, (usize, usize)> = BTreeMap::new();
    changes.iter().for_each(|c| by.entry(&c.author).or_default().0 += 1);
    comments.iter().for_each(|c| by.entry(&c.author).or_default().1 += 1);
    let authors = by.into_iter().map(|(name, (changes, comments))| Author { name: name.to_string(), changes, comments }).collect();
    // Une section finit au même paragraphe, mais les retraits en ont ajouté avant.
    let place = |k: usize| cx.homes.get(&format!("p{k}"))?.strip_prefix('p')?.parse().ok();
    let sections = b.sections.iter().map(|s| Section { last: place(s.last).unwrap_or(s.last), ..s.clone() }).collect();
    DocModel {
        revision: b.revision.clone(),
        page: b.page.clone(),
        sections,
        compat: b.compat,
        paragraphs: body.out,
        tables: body.tables,
        // On n'écrit pas dans une version : pas de style à y proposer.
        table_styles: Vec::new(),
        new_table: b.new_table.clone(),
        tocs: b.tocs.clone(),
        words: b.words.clone(),
        captions: b.captions.clone(),
        notes,
        headers,
        changes,
        comments,
        authors,
        other_parts: Vec::new(),
    }
}

/// Les fils venus ou touchés depuis `old`, et les identifiants de leurs
/// commentaires. Word renumérote les siens en enregistrant : un fil se
/// reconnaît à ce qu'il dit.
fn new_threads<'a>(old: &DocModel, new: &'a DocModel) -> (Vec<&'a Comment>, HashSet<u32>) {
    let root = |m: &DocModel, c: &Comment| {
        let mut top = (c.id, c.parent);
        for _ in 0..32 {
            let Some(up) = top.1.and_then(|p| m.comments.iter().find(|x| x.id == p)) else { break };
            top = (up.id, up.parent);
        }
        top.0
    };
    let threads = |m: &DocModel| {
        let mut out: BTreeMap<u32, String> = BTreeMap::new();
        for c in &m.comments {
            *out.entry(root(m, c)).or_default() += &format!("{}\n{}\n{}\n{}\n", c.author, c.date, c.done, c.text);
        }
        out
    };
    let was: HashSet<String> = threads(old).into_values().collect();
    let fresh: HashSet<u32> = threads(new).into_iter().filter(|(_, said)| !was.contains(said)).map(|(id, _)| id).collect();
    let talk: Vec<&Comment> = new.comments.iter().filter(|c| fresh.contains(&root(new, c))).collect();
    let ids = talk.iter().map(|c| c.id).collect();
    (talk, ids)
}

/// Les notes des deux états, dans l'ordre où elles se lisent, et le nom que
/// chaque note d'avant porte dans le résultat : celui qu'elle a après (Word
/// les renumérote aussi), ou un nom à elle quand elle est partie.
fn pair_notes(a: &DocModel, b: &DocModel) -> (Vec<Pair>, HashMap<String, String>) {
    fn units(m: &DocModel) -> Vec<Unit<'_>> {
        let text = |n: &Note| n.paragraphs.iter().map(|p| p.text.as_str()).collect::<Vec<_>>().join("\n");
        m.notes.iter().map(|n| Unit::new(text(n), n.paragraphs.first(), if n.kind == "endnote" { Sort::Table } else { Sort::Row })).collect()
    }
    let order = merged(&pair(&units(a), &units(b)), b.notes.len());
    let mut names = HashMap::new();
    let mut gone = 1;
    for (was, now) in &order {
        let Some(was) = was.map(|i| &a.notes[i]) else { continue };
        // Les numéros négatifs sont libres : Word n'y met que ses séparateurs (-1).
        gone += u32::from(now.is_none());
        names.insert(was.id.clone(), now.map_or_else(|| format!("{}-{gone}", &was.id[..1]), |j| b.notes[j].id.clone()));
    }
    (order, names)
}

// -------------------------------------------------------------- appariement

/// Rang d'avant et rang d'après ; l'un des deux manque à ce qui est venu ou parti.
type Pair = (Option<usize>, Option<usize>);

/// Les deux suites en une, dans l'ordre où elles se lisent : ce qui est parti
/// précède ce qui est venu à la même place.
fn merged(pairs: &[Option<usize>], m: usize) -> Vec<Pair> {
    let mut out = Vec::with_capacity(pairs.len().max(m));
    let (mut i, mut j) = (0, 0);
    for (x, y) in pairs.iter().enumerate().filter_map(|(x, y)| Some((x, (*y)?))).chain([(pairs.len(), m)]) {
        out.extend((i..x).map(|k| (Some(k), None)));
        out.extend((j..y).map(|k| (None, Some(k))));
        if x < pairs.len() {
            out.push((Some(x), Some(y)));
        }
        (i, j) = (x + 1, y + 1);
    }
    out
}

/// Étendues que rien n'apparie encore, de part et d'autre.
fn gaps(pairs: &[Option<usize>], m: usize) -> Vec<(Range<usize>, Range<usize>)> {
    let mut out = Vec::new();
    let (mut i, mut j) = (0, 0);
    for (x, y) in pairs.iter().enumerate().filter_map(|(x, y)| Some((x, (*y)?))).chain([(pairs.len(), m)]) {
        if i < x && j < y {
            out.push((i..x, j..y));
        }
        (i, j) = (x + 1, y + 1);
    }
    out
}

#[derive(Clone, Copy, PartialEq)]
enum Sort {
    Para,
    Table,
    Row,
    Cell,
}

/// Un paragraphe, un tableau, une rangée ou une cellule, à retrouver de
/// l'autre côté.
struct Unit<'a> {
    key: String,
    /// `w14:paraId` de son premier paragraphe.
    id: Option<&'a str>,
    sort: Sort,
    words: OnceCell<Vec<u64>>,
}

impl<'a> Unit<'a> {
    fn new(key: String, first: Option<&'a Para>, sort: Sort) -> Self {
        Unit { key, id: first.and_then(|p| p.para_id.as_deref()), sort, words: OnceCell::new() }
    }

    fn of(lines: &[Line<'a>], sort: Sort) -> Self {
        let key = match lines {
            [one] => one.key.clone(),
            many => many.iter().map(|l| l.key.as_str()).collect::<Vec<_>>().join("\n"),
        };
        Unit::new(key, lines.first().map(|l| l.para), sort)
    }

    fn bare(&self) -> bool {
        self.key.trim().is_empty()
    }

    /// Dit-il quelque chose, ou n'est-il qu'une figure ?
    fn speaks(&self) -> bool {
        self.key.split(OBJECT).step_by(2).any(|text| text.contains(char::is_alphanumeric))
    }

    /// Ses mots et ses objets, triés.
    fn words(&self) -> &[u64] {
        self.words.get_or_init(|| {
            let mut out = Vec::new();
            let mut push = |w: &str| {
                let mut h = DefaultHasher::new();
                w.hash(&mut h);
                out.push(h.finish());
            };
            // Un morceau sur deux est un objet.
            for (k, part) in self.key.split(OBJECT).enumerate() {
                if k % 2 == 1 { push(part) } else { part.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).for_each(&mut push) }
            }
            out.sort_unstable();
            out
        })
    }

    /// Part des mots que les deux ont en commun, de 0 à 1.
    fn likeness(&self, other: &Unit) -> f32 {
        let (a, b) = (self.words(), other.words());
        if self.sort != other.sort || a.is_empty() || b.is_empty() {
            return 0.0;
        }
        let (mut i, mut j, mut n) = (0, 0, 0usize);
        while i < a.len() && j < b.len() {
            match a[i].cmp(&b[j]) {
                std::cmp::Ordering::Less => i += 1,
                std::cmp::Ordering::Greater => j += 1,
                std::cmp::Ordering::Equal => (n, i, j) = (n + 1, i + 1, j + 1),
            }
        }
        2.0 * n as f32 / (a.len() + b.len()) as f32
    }
}

/// Les mêmes textes, dans l'ordre ; deux unités de sortes différentes ne se
/// valent jamais.
fn same_texts(a: &[Unit], b: &[Unit], key: impl Fn(&Unit, usize, char) -> String) -> Vec<Option<usize>> {
    let keys = |v: &[Unit], side: char| v.iter().enumerate().map(|(i, u)| format!("{}{}", u.sort as u8, key(u, i, side))).collect::<Vec<_>>();
    let (a, b) = (keys(a, 'a'), keys(b, 'b'));
    align(&a.iter().map(String::as_str).collect::<Vec<_>>(), &b.iter().map(String::as_str).collect::<Vec<_>>())
}

/// Ce que chaque unité de `a` est devenue dans `b`, dans l'ordre. Ce qui a
/// changé de place part d'un endroit et arrive à l'autre.
fn pair(a: &[Unit], b: &[Unit]) -> Vec<Option<usize>> {
    // Le même texte d'abord. Des paragraphes vides ne prouvent rien : ils
    // attendent la fin.
    let mut out = same_texts(a, b, |u, i, side| if u.bare() { format!("\u{0}{side}{i}") } else { u.key.clone() });
    // Puis le même identifiant : Word et Atelier le gardent au paragraphe retouché.
    for (x, y) in gaps(&out, b.len()) {
        let mut at: HashMap<&str, Option<usize>> = HashMap::new();
        for j in y {
            if let Some(id) = b[j].id {
                at.entry(id).and_modify(|v| *v = None).or_insert(Some(j));
            }
        }
        let same: Vec<(usize, usize)> = x.filter_map(|i| Some((i, (*at.get(a[i].id?)?)?))).filter(|(i, j)| a[*i].sort == b[*j].sort).collect();
        rising(&same).into_iter().for_each(|(i, j)| out[i] = Some(j));
    }
    // Puis ce qui se ressemble le plus.
    for (x, y) in gaps(&out, b.len()) {
        if x.len() * y.len() <= 10_000 {
            alike(&a[x.clone()], &b[y.clone()]).into_iter().for_each(|(i, j)| out[x.start + i] = Some(y.start + j));
        }
    }
    // Enfin les vides, et ce qui reste seul face à seul : un titre réécrit.
    for (x, y) in gaps(&out, b.len()) {
        for (i, j) in same_texts(&a[x.clone()], &b[y.clone()], |u, _, _| u.key.trim().to_string()).into_iter().enumerate() {
            out[x.start + i] = j.map(|j| y.start + j);
        }
    }
    for (x, y) in gaps(&out, b.len()) {
        let (u, v) = (&a[x.start], &b[y.start]);
        if x.len() == 1 && y.len() == 1 && u.sort == v.sort && u.bare() == v.bare() && u.speaks() == v.speaks() {
            out[x.start] = Some(y.start);
        }
    }
    out
}

/// Plus longue suite croissante de ces paires, déjà triées par le premier rang.
fn rising(pairs: &[(usize, usize)]) -> Vec<(usize, usize)> {
    let mut tails: Vec<usize> = Vec::new();
    let mut back: Vec<Option<usize>> = Vec::with_capacity(pairs.len());
    for (k, &(_, y)) in pairs.iter().enumerate() {
        let pos = tails.partition_point(|&t| pairs[t].1 < y);
        back.push(pos.checked_sub(1).map(|p| tails[p]));
        if pos == tails.len() { tails.push(k) } else { tails[pos] = k }
    }
    let mut out = Vec::new();
    let mut at = tails.last().copied();
    while let Some(k) = at {
        out.push(pairs[k]);
        at = back[k];
    }
    out.reverse();
    out
}

/// Les paires qui, dans l'ordre, se ressemblent le plus en tout.
fn alike(a: &[Unit], b: &[Unit]) -> Vec<(usize, usize)> {
    let (n, m) = (a.len(), b.len());
    // Un tableau, une rangée ont peu de mots : le tiers en commun suffit.
    let like = |i: usize, j: usize| {
        let l = a[i].likeness(&b[j]);
        if l >= if a[i].sort == Sort::Para { 0.5 } else { 0.3 } { l } else { 0.0 }
    };
    let at = |i: usize, j: usize| i * (m + 1) + j;
    let mut best = vec![0f32; (n + 1) * (m + 1)];
    let mut took = vec![false; (n + 1) * (m + 1)];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            let (l, skip) = (like(i, j), best[at(i + 1, j)].max(best[at(i, j + 1)]));
            took[at(i, j)] = l > 0.0 && best[at(i + 1, j + 1)] + l > skip;
            best[at(i, j)] = if took[at(i, j)] { best[at(i + 1, j + 1)] + l } else { skip };
        }
    }
    let mut out = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if took[at(i, j)] {
            out.push((i, j));
            (i, j) = (i + 1, j + 1);
        } else if best[at(i + 1, j)] >= best[at(i, j + 1)] {
            i += 1;
        } else {
            j += 1;
        }
    }
    out
}

// --------------------------------------------------------------- les textes

/// Entoure ce que vaut un objet, dans le texte qui sert à comparer.
const OBJECT: char = '\u{1}';

fn removed(s: &Segment) -> bool {
    matches!(s.rev, Some("del" | "moveFrom"))
}

/// Un paragraphe de la Lecture, et le texte qui sert à le comparer.
struct Line<'a> {
    para: &'a Para,
    key: String,
}

/// Un mot, un signe, une espace ou un objet ; et où il se trouve : segment du
/// paragraphe, octets dans son texte.
struct Token {
    key: String,
    at: Vec<(usize, Range<usize>)>,
}

impl Token {
    fn object(&self) -> bool {
        self.key.starts_with(OBJECT)
    }
}

/// Une tranche des deux textes, en rangs de mots : inchangée, ou retouchée.
#[derive(Debug, PartialEq)]
struct Cut {
    same: bool,
    a: Range<usize>,
    b: Range<usize>,
}

/// Le chemin d'un texte à l'autre. Deux mots restés pareils au milieu d'une
/// phrase réécrite ne la hachent pas : ils en font partie.
fn path(a: &[Token], b: &[Token]) -> Vec<Cut> {
    let pairs = align(&a.iter().map(|t| t.key.as_str()).collect::<Vec<_>>(), &b.iter().map(|t| t.key.as_str()).collect::<Vec<_>>());
    let mut cuts: Vec<Cut> = Vec::new();
    for (x, y) in merged(&pairs, b.len()) {
        let (i, j) = cuts.last().map_or((0, 0), |c| (c.a.end, c.b.end));
        let same = x.is_some() && y.is_some();
        if cuts.last().is_none_or(|c| c.same != same) {
            cuts.push(Cut { same, a: i..i, b: j..j });
        }
        let c = cuts.last_mut().unwrap();
        (c.a.end, c.b.end) = (i + usize::from(x.is_some()), j + usize::from(y.is_some()));
    }
    let size = |v: &[Token], r: &Range<usize>| v[r.clone()].iter().map(|t| t.key.chars().count()).sum::<usize>();
    let weight = |c: &Cut| size(a, &c.a).max(size(b, &c.b));
    while let Some(k) = (1..cuts.len().saturating_sub(1)).find(|&k| cuts[k].same && !a[cuts[k].a.clone()].iter().any(Token::object) && weight(&cuts[k]) <= weight(&cuts[k - 1]).min(weight(&cuts[k + 1]))) {
        let next = cuts.drain(k..k + 2).nth(1).unwrap();
        (cuts[k - 1].a.end, cuts[k - 1].b.end) = (next.a.end, next.b.end);
    }
    cuts
}

/// Des mots qui se suivent, regroupés par segment d'origine.
fn runs(tokens: &[Token]) -> Vec<(usize, Range<usize>)> {
    let mut out: Vec<(usize, Range<usize>)> = Vec::new();
    for (k, r) in tokens.iter().flat_map(|t| &t.at) {
        match out.last_mut() {
            Some((seg, last)) if seg == k && last.end == r.start => last.end = r.end,
            _ => out.push((*k, r.clone())),
        }
    }
    out
}

/// L'apparence d'un passage, telle qu'on la voit : ce que le style du
/// paragraphe lui donne déjà ne compte pas.
#[derive(PartialEq)]
struct Face<'a> {
    marks: [bool; 6],
    font: Option<&'a str>,
    size: Option<u32>,
    highlight: Option<&'a str>,
    color: Option<&'a str>,
    link: Option<&'a str>,
    /// Taille d'une image, et son recadrage.
    frame: (Option<u32>, Option<u32>, Option<[u64; 4]>),
    float: Option<&'a Float>,
    display: bool,
}

fn face<'a>(p: &'a Para, s: &'a Segment) -> Face<'a> {
    let l = &p.look;
    Face {
        marks: [s.b.unwrap_or(l.b == Some(true)), s.i.unwrap_or(l.i == Some(true)), s.u, s.strike, s.sup, s.sub],
        font: s.font.as_deref().or(l.font.as_deref()),
        size: s.size.or(l.size).map(f32::to_bits),
        highlight: s.highlight.as_deref(),
        color: s.color.as_deref().or(l.color.as_deref()).filter(|c| *c != "auto"),
        link: s.link.as_deref(),
        frame: (s.width, s.height, s.crop.map(|c| c.map(f64::to_bits))),
        float: s.float.as_ref(),
        display: s.display,
    }
}

/// Les apparences qui se suivent dans `runs`, et la longueur de chacune.
fn faces<'a>(p: &'a Para, runs: impl Iterator<Item = (usize, usize)>) -> Vec<(Face<'a>, usize)> {
    let mut out: Vec<(Face, usize)> = Vec::new();
    for (k, len) in runs.filter(|(_, len)| *len > 0) {
        let f = face(p, &p.segments[k]);
        match out.last_mut() {
            Some((last, n)) if *last == f => *n += len,
            _ => out.push((f, len)),
        }
    }
    out
}

/// La forme d'un paragraphe : style, alignement, retraits, interligne, liste,
/// cadre.
fn same_build(p: &Para, q: &Para) -> bool {
    let build = |p: &Para| {
        let l = &p.look;
        let lengths = [l.before, l.after, l.line, l.line_exact, l.line_min, l.left, l.right, l.first].map(|v| v.unwrap_or(0.0).to_bits());
        (p.num.as_ref().map(|n| (n.bullet, n.level, n.format)), lengths, l.page_break_before)
    };
    let side = |p: &Para| p.look.align.clone().or_else(|| p.align.clone()).filter(|a| a != "left");
    p.style == q.style && side(p) == side(q) && build(p) == build(q) && p.frame == q.frame
}

// -------------------------------------------------------------- le résultat

/// Une histoire en train de s'écrire : le corps, une note, un en-tête.
struct Story<'a> {
    prefix: String,
    old: &'a Side<'a>,
    new: &'a Side<'a>,
    /// Sa partie du paquet, avant et après.
    parts: [String; 2],
    /// La forme de ses tableaux, avant et après.
    shapes: [&'a [Table]; 2],
    out: Vec<Para>,
    tables: Vec<Table>,
}

impl<'a> Story<'a> {
    fn new(id: &str, parts: [String; 2], shapes: [&'a [Table]; 2], [old, new]: [&'a Side<'a>; 2]) -> Self {
        Story { prefix: if id.is_empty() { String::new() } else { format!("{id}.") }, old, new, parts, shapes, out: Vec::new(), tables: Vec::new() }
    }

    fn next_id(&self) -> String {
        format!("{}p{}", self.prefix, self.out.len())
    }
}

/// Un segment du résultat, et le rang de celui d'où il vient dans le
/// paragraphe dont le résultat prend la forme.
type Piece = (Segment, Option<usize>);

/// Paragraphes barrés de l'état d'après, par `w14:paraId` : ils disent encore
/// qui les a barrés.
type Barred<'p> = HashMap<&'p str, &'p Para>;

struct Cx<'a> {
    who: &'a str,
    /// Auteur de chaque suivi de l'état d'après, et de chaque mise en forme
    /// suivie, par paragraphe.
    writers: HashMap<u32, String>,
    dressers: HashMap<String, String>,
    /// Commentaires à montrer.
    talk: HashSet<u32>,
    /// Nom, dans le résultat, de chaque note d'avant.
    notes: HashMap<String, String>,
    changes: Vec<Change>,
    /// Rien d'inchangé depuis le dernier changement : la suite le prolonge.
    open: bool,
    /// Paragraphe de l'état d'après → sa place dans le résultat.
    homes: HashMap<String, String>,
}

impl Cx<'_> {
    /// Le changement où se range ce qui vient (`came`) ou part ici.
    fn mark(&mut self, came: bool, who: &str, home: &str, text: &str) -> u32 {
        let kind = if came { "ins" } else { "del" };
        let joined = self.open && self.changes.last().is_some_and(|c| c.author == who);
        self.open = true;
        if !joined {
            self.changes.push(Change { id: self.changes.len() as u32 + 1, kind: kind.into(), author: who.to_string(), date: String::new(), paragraph: Some(home.to_string()), text: String::new(), group: None });
        }
        let c = self.changes.last_mut().unwrap();
        // Ce qui est venu se lit ; à défaut, ce qui est parti.
        if c.kind != kind {
            if came && c.kind == "del" {
                c.text.clear();
            }
            c.kind = "edit".into();
        }
        if (came || c.kind == "del") && c.text.len() < 200 {
            c.text.push_str(text);
        }
        c.id
    }

    /// Qui a écrit ce passage de l'état d'après, s'il est suivi.
    fn writer(&self, s: &Segment) -> Option<String> {
        s.rev.and(s.change).and_then(|id| self.writers.get(&id)).cloned()
    }

    /// Qui a retiré `text` : l'auteur du suivi qui le barre dans l'état d'après.
    fn remover(&self, now: Option<&Para>, text: &str) -> Option<String> {
        let text = text.trim();
        let mut barred = now?.segments.iter().filter(|s| removed(s) && !s.text.trim().is_empty());
        barred.find(|s| !text.is_empty() && (s.text.contains(text) || text.contains(s.text.trim()))).and_then(|s| self.writer(s))
    }

    /// Le texte d'un paragraphe pour le comparer ; `None` : la Lecture ne le
    /// montre pas.
    fn line<'p>(&self, st: &Story, p: &'p Para, old: bool) -> Option<Line<'p>> {
        let read = |s: &Segment| if s.kind == "text" { s.text.clone() } else { self.object(st, p, s, old) };
        (!p.no_read).then(|| Line { para: p, key: p.segments.iter().filter(|s| !removed(s)).map(read).collect() })
    }

    /// Ce qu'est un objet, d'où qu'il vienne : une image vaut par son contenu,
    /// une note par la note qu'elle appelle, une équation par son LaTeX.
    fn object(&self, st: &Story, p: &Para, s: &Segment, old: bool) -> String {
        let (side, part) = if old { (st.old, &st.parts[0]) } else { (st.new, &st.parts[1]) };
        let label = s.label.as_deref().unwrap_or("");
        let what = match s.kind {
            "tab" => return "\t".into(),
            "break" => return if label == "page" { "\u{c}" } else { "\n" }.into(),
            _ => {
                if let Some(rel) = &s.media {
                    side.picture(part, rel)
                } else if let Some(tex) = &s.latex {
                    format!("${tex}$")
                } else if let Some(shape) = s.shape.and_then(|k| p.shapes.get(k)) {
                    side.drawing(part, shape)
                } else if let Some(note) = called(s) {
                    if old { self.notes.get(&note).cloned().unwrap_or(note) } else { note }
                } else {
                    format!("{label}:{}", s.text)
                }
            }
        };
        format!("{OBJECT}{what}{OBJECT}")
    }

    fn tokens(&self, st: &Story, p: &Para, old: bool) -> Vec<Token> {
        let mut out: Vec<Token> = Vec::new();
        // Le dernier mot peut continuer dans le segment suivant (gras au milieu d'un mot).
        let mut word = false;
        for (k, s) in p.segments.iter().enumerate().filter(|(_, s)| !removed(s)) {
            if s.kind != "text" {
                out.push(Token { key: self.object(st, p, s, old), at: vec![(k, 0..s.text.len())] });
                word = false;
                continue;
            }
            let mut chars = s.text.char_indices().peekable();
            while let Some((i, c)) = chars.next() {
                // Un nombre reste entier : 0,35 et 1.5 sont des mots.
                let digit = |c: Option<char>| c.is_some_and(|c| c.is_ascii_digit());
                let point = word && matches!(c, '.' | ',') && digit(out.last().and_then(|t| t.key.chars().last())) && digit(chars.peek().map(|(_, n)| *n));
                let inside = c.is_alphanumeric() || c == '\u{ad}' || point;
                if !(inside && word) {
                    out.push(Token { key: String::new(), at: Vec::new() });
                }
                let t = out.last_mut().unwrap();
                t.key.push(c);
                match t.at.last_mut() {
                    Some((seg, r)) if *seg == k => r.end = i + c.len_utf8(),
                    _ => t.at.push((k, i..i + c.len_utf8())),
                }
                word = inside;
            }
        }
        out
    }

    /// Un passage tel qu'on le lit : ses suivis faits, et seulement les
    /// commentaires à montrer.
    fn plain(&self, st: &Story, s: &Segment, r: Range<usize>, old: bool) -> Segment {
        let mut seg = if old { st.old.segment(&st.parts[0], s) } else { st.new.segment(&st.parts[1], s) };
        seg.text = s.text.get(r).unwrap_or_default().to_string();
        (seg.change, seg.rev, seg.no_original) = (None, None, false);
        seg.comments.retain(|c| !old && self.talk.contains(c));
        // Une note partie n'a plus que le nom que le résultat lui donne.
        if let Some(name) = called(s).filter(|_| old).and_then(|n| self.notes.get(&n)) {
            seg.text = name[1..].to_string();
        }
        seg
    }

    /// Un paragraphe du résultat, à partir de celui dont il prend la forme.
    fn push(&mut self, st: &mut Story, p: &Para, cell: Option<[u32; 3]>, pieces: Vec<Piece>, mut shapes: Vec<Shape>, whole: Option<(u32, bool)>) {
        let blank = |s: &Segment| Segment { text: String::new(), ..s.clone() };
        let mut segments: Vec<Segment> = Vec::with_capacity(pieces.len());
        // Où commence chaque segment d'origine : un dessin peut s'y ancrer, et
        // coupe alors le texte.
        let mut starts: Vec<(usize, usize)> = Vec::new();
        for (seg, from) in pieces {
            let first = from.filter(|k| starts.last().is_none_or(|(o, _)| o != k));
            let anchor = first.is_some_and(|k| shapes.iter().any(|s| s.seg == Some(k)));
            match segments.last_mut() {
                Some(last) if !anchor && last.kind == "text" && seg.kind == "text" && blank(last) == blank(&seg) => last.text.push_str(&seg.text),
                _ => segments.push(seg),
            }
            starts.extend(first.map(|k| (k, segments.len() - 1)));
        }
        for s in &mut shapes {
            s.seg = s.seg.and_then(|k| starts.iter().find(|(o, _)| *o >= k)).map(|(_, at)| *at);
        }
        let num = p.num.clone().map(|mut n| {
            n.label = n.read.take().unwrap_or(n.label);
            n.original = None;
            n
        });
        let gone = whole.is_some_and(|(_, came)| !came);
        st.out.push(Para {
            id: st.next_id(),
            para_id: p.para_id.clone(),
            style: p.style.clone(),
            heading: p.heading,
            num,
            align: p.align.clone(),
            cell,
            no_read: gone,
            no_original: whole.is_some() && !gone,
            mark_change: whole.map(|(id, _)| id),
            text: segments.iter().filter(|s| !removed(s)).map(|s| s.text.as_str()).collect(),
            segments,
            mark: p.mark.clone(),
            look: p.look.clone(),
            shapes,
            figure: p.figure.as_ref().map(|_| FigureBlock::default()),
            frame: p.frame.clone(),
            legend: p.legend.clone().filter(|_| !gone),
            anchors: p.anchors.clone(),
            toc: p.toc.filter(|_| !gone),
        });
    }

    /// Un paragraphe entier, venu ou parti ; `now` : celui de l'état d'après
    /// qui le garde barré.
    fn whole(&mut self, st: &mut Story, p: &Para, came: bool, cell: Option<[u32; 3]>, now: Option<&Para>) {
        let home = st.next_id();
        let mut pieces = Vec::new();
        let mut last = self.who.to_string();
        for (k, s) in p.segments.iter().enumerate().filter(|(_, s)| !removed(s)) {
            last = if came { self.writer(s) } else { self.remover(now, &s.text) }.unwrap_or_else(|| self.who.to_string());
            let id = self.mark(came, &last, &home, if s.kind == "text" { &s.text } else { "" });
            let mut seg = self.plain(st, s, 0..s.text.len(), !came);
            (seg.change, seg.rev) = (Some(id), Some(if came { "ins" } else { "del" }));
            pieces.push((seg, Some(k)));
        }
        let id = self.mark(came, &last, &home, "\n");
        let (side, part) = if came { (st.new, &st.parts[1]) } else { (st.old, &st.parts[0]) };
        let shapes = p.shapes.iter().map(|s| side.shape(part, s)).collect();
        if came {
            self.homes.insert(p.id.clone(), home);
        }
        self.push(st, p, cell, pieces, shapes, Some((id, came)));
    }

    /// Un paragraphe resté, avec ce qui y a changé.
    fn both(&mut self, st: &mut Story, was: &Line, now: &Line, cell: Option<[u32; 3]>) {
        let (p, q) = (was.para, now.para);
        let (home, first) = (st.next_id(), self.changes.len());
        self.open = false;
        self.homes.insert(q.id.clone(), home.clone());
        let mut shapes: Vec<Shape> = q.shapes.iter().map(|s| st.new.shape(&st.parts[1], s)).collect();
        let drawings = |side: &Side, part: &str, p: &Para| p.shapes.iter().map(|s| side.drawing(part, s)).collect::<Vec<_>>();
        let mut other = !same_build(p, q) || drawings(st.old, &st.parts[0], p) != drawings(st.new, &st.parts[1], q);
        let mut dressed = String::new();
        let mut pieces: Vec<Piece> = Vec::new();
        let read = |p: &Para| p.segments.iter().enumerate().filter(|(_, s)| !removed(s)).map(|(k, s)| (k, s.text.chars().count().max(usize::from(s.kind != "text")))).collect::<Vec<_>>();
        if was.key == now.key && faces(p, read(p).into_iter()) == faces(q, read(q).into_iter()) {
            for (k, s) in q.segments.iter().enumerate().filter(|(_, s)| !removed(s)) {
                pieces.push((self.plain(st, s, 0..s.text.len(), false), Some(k)));
            }
        } else {
            let (a, b) = (self.tokens(st, p, true), self.tokens(st, q, false));
            for cut in path(&a, &b) {
                self.open &= !cut.same;
                if cut.same {
                    for (x, y) in cut.a.clone().zip(cut.b.clone()) {
                        let look = |p, t: &Token| faces(p, t.at.iter().map(|(k, r)| (*k, r.len().max(1))));
                        if look(p, &a[x]) != look(q, &b[y]) {
                            other |= b[y].object();
                            dressed.push_str(if b[y].object() { "" } else { &b[y].key });
                        }
                    }
                    pieces.extend(runs(&b[cut.b]).into_iter().map(|(k, r)| (self.plain(st, &q.segments[k], r, false), Some(k))));
                    continue;
                }
                let (gone, came) = (runs(&a[cut.a]), runs(&b[cut.b]));
                let said: String = gone.iter().filter_map(|(k, r)| p.segments[*k].text.get(r.clone())).collect();
                let who = came.iter().find_map(|(k, _)| self.writer(&q.segments[*k])).or_else(|| self.remover(Some(q), &said)).unwrap_or_else(|| self.who.to_string());
                for (k, r) in gone {
                    let s = &p.segments[k];
                    let mut seg = self.plain(st, s, r, true);
                    (seg.change, seg.rev) = (Some(self.mark(false, &who, &home, if s.kind == "text" { &seg.text } else { "" })), Some("del"));
                    if let Some(shape) = s.shape.and_then(|k| p.shapes.get(k)) {
                        seg.shape = Some(shapes.len());
                        shapes.push(Shape { seg: None, ..st.old.shape(&st.parts[0], shape) });
                    }
                    pieces.push((seg, None));
                }
                for (k, r) in came {
                    let s = &q.segments[k];
                    let who = self.writer(s).unwrap_or_else(|| who.clone());
                    let mut seg = self.plain(st, s, r, false);
                    (seg.change, seg.rev) = (Some(self.mark(true, &who, &home, if s.kind == "text" { &seg.text } else { "" })), Some("ins"));
                    pieces.push((seg, Some(k)));
                }
            }
        }
        if other || !dressed.is_empty() {
            self.dress(st, q, home, dressed, first == self.changes.len());
        }
        self.push(st, q, cell, pieces, shapes, None);
    }

    /// Une mise en forme ; `alone` : rien d'autre n'a changé dans ce
    /// paragraphe. Plusieurs de suite sont un seul geste.
    fn dress(&mut self, st: &Story, q: &Para, home: String, text: String, alone: bool) {
        let who = self.dressers.get(&q.id).cloned().unwrap_or_else(|| self.who.to_string());
        let before = st.out.last().map(|p| p.id.as_str());
        let lead = self.changes.last_mut().filter(|c| alone && c.kind == "format" && c.author == who && c.paragraph.as_deref() == before).map(|c| *c.group.get_or_insert(c.id));
        let id = self.changes.len() as u32 + 1;
        self.changes.push(Change { id, kind: "format".into(), author: who, date: String::new(), paragraph: Some(home), text: text.chars().take(200).collect(), group: lead });
    }

    // ------------------------------------------------------ blocs et tableaux

    /// Le corps, une note ou un en-tête : paragraphes et tableaux dans l'ordre.
    fn blocks(&mut self, st: &mut Story, old: &[Para], new: &[Para]) {
        self.open = false;
        let a: Vec<Line> = old.iter().filter_map(|p| self.line(st, p, true)).collect();
        let b: Vec<Line> = new.iter().filter_map(|p| self.line(st, p, false)).collect();
        let barred: Barred = new.iter().filter(|p| p.no_read).filter_map(|p| Some((p.para_id.as_deref()?, p))).collect();
        let table = |l: &Line| l.para.cell.map(|c| c[0]);
        let sort = |l: &[Line]| if l[0].para.cell.is_some() { Sort::Table } else { Sort::Para };
        for (was, now) in matched(&a, &b, table, sort) {
            if was.or(now).is_some_and(|l| sort(l) == Sort::Table) {
                self.table(st, was.unwrap_or(&[]), now.unwrap_or(&[]), &barred);
            } else {
                self.para(st, was.map(|l| &l[0]), now.map(|l| &l[0]), None, &barred);
            }
        }
    }

    fn table(&mut self, st: &mut Story, a: &[Line], b: &[Line], barred: &Barred) {
        let t = st.tables.len();
        let shape = |side: usize, lines: &[Line]| lines.first().and_then(|l| st.shapes[side].get(l.para.cell?[0] as usize)).cloned().unwrap_or_default();
        let (old, new) = (shape(0, a), shape(1, b));
        st.tables.push(Table::default());
        // Bordures, trames, largeurs : rien ne le dit dans le texte des cellules.
        if let Some(first) = b.first().filter(|_| restyled(&old, &new)) {
            self.dress(st, first.para, st.next_id(), String::new(), false);
        }
        let mut rows = Vec::new();
        for (r, (was, now)) in matched(a, b, |l| l.para.cell.map(|c| c[1]), |_| Sort::Row).into_iter().enumerate() {
            self.row(st, [t as u32, r as u32], was.unwrap_or(&[]), now.unwrap_or(&[]), barred);
            let rev = st.out.last().filter(|_| was.is_none() || now.is_none()).and_then(|p| p.mark_change);
            rows.extend(now.or(was).and_then(|l| l[0].para.cell).map(|[_, row, _]| Source { old: now.is_none(), row: row as usize, rev }));
        }
        st.tables[t] = blend(&old, &new, &rows);
    }

    /// Une rangée. La grille est celle d'après : ce que disait une cellule
    /// partie reste barré dans sa voisine.
    fn row(&mut self, st: &mut Story, [t, r]: [u32; 2], a: &[Line], b: &[Line], barred: &Barred) {
        let cell = |l: &Line| l.para.cell.map(|c| c[2]);
        let (x, y) = (slices(a, cell), slices(b, cell));
        // Autant de cellules : chacune à sa place, quoi qu'elle dise.
        let pairs = if x.len() == y.len() || b.is_empty() { x.iter().copied().map(Some).zip(y.iter().copied().map(Some).chain(std::iter::repeat(None))).collect() } else { matched(a, b, cell, |_| Sort::Cell) };
        let rank = |l: &[Line]| l.first().and_then(|l| l.para.cell).map_or(0, |c| c[2]);
        let mut c = y.first().map_or(0, |l| rank(l));
        for (was, now) in pairs {
            c = now.or(was.filter(|_| b.is_empty())).map_or(c, rank);
            let (was, now) = (was.unwrap_or(&[]), now.unwrap_or(&[]));
            for (was, now) in matched(was, now, |_| None, |_| Sort::Para) {
                self.para(st, was.map(|l| &l[0]), now.map(|l| &l[0]), Some([t, r, c]), barred);
            }
        }
    }

    /// Un paragraphe resté, venu ou parti.
    fn para(&mut self, st: &mut Story, was: Option<&Line>, now: Option<&Line>, cell: Option<[u32; 3]>, barred: &Barred) {
        match (was, now) {
            (Some(a), Some(b)) => self.both(st, a, b, cell),
            (None, Some(b)) => self.whole(st, b.para, true, cell, None),
            (Some(a), None) => self.whole(st, a.para, false, cell, a.para.para_id.as_deref().and_then(|id| barred.get(id)).copied()),
            (None, None) => {}
        }
    }
}

/// La note qu'appelle ce segment : `n3`, `e1`.
fn called(s: &Segment) -> Option<String> {
    let letter = match s.label.as_deref().filter(|_| s.kind == "object")? {
        "note" => 'n',
        "note de fin" => 'e',
        _ => return None,
    };
    Some(format!("{letter}{}", s.text.trim()))
}

/// Tranches de lignes qui se suivent sous la même clé ; `None` : chacune la sienne.
fn slices<'l, 'p>(lines: &'l [Line<'p>], key: impl Fn(&Line) -> Option<u32>) -> Vec<&'l [Line<'p>]> {
    lines.chunk_by(|a, b| key(a).is_some() && key(a) == key(b)).collect()
}

/// Les tranches des deux côtés, celles qui vont ensemble réunies, dans
/// l'ordre où elles se lisent.
#[allow(clippy::type_complexity)]
fn matched<'l, 'p>(a: &'l [Line<'p>], b: &'l [Line<'p>], key: impl Fn(&Line) -> Option<u32>, sort: impl Fn(&[Line]) -> Sort) -> Vec<(Option<&'l [Line<'p>]>, Option<&'l [Line<'p>]>)> {
    let (x, y) = (slices(a, &key), slices(b, &key));
    let units = |v: &[&'l [Line<'p>]]| v.iter().map(|l| Unit::of(l, sort(l))).collect::<Vec<Unit<'p>>>();
    let pairs = if x.is_empty() || y.is_empty() { vec![None; x.len()] } else { pair(&units(&x), &units(&y)) };
    merged(&pairs, y.len()).into_iter().map(|(i, j)| (i.map(|i| x[i]), j.map(|j| y[j]))).collect()
}
