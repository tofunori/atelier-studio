//! Une ronde à la fois : ce que le relecteur a ajouté depuis la copie qu'on
//! lui a envoyée.
//!
//! Un .docx qui va et vient garde tout : les commentaires des rondes d'avant,
//! leurs réponses, les suivis de celui qui l'envoie. Lu tel quel, un deuxième
//! retour ramènerait les vieux commentaires comme s'ils étaient neufs et
//! prendrait les retouches de l'auteur pour celles du relecteur ; une retouche
//! faite sans suivi, elle, ne porte aucune marque.
//!
//! [`isolate`] compare le retour à la copie envoyée et rend un document où il
//! ne reste que cette ronde :
//! - les suivis de l'auteur, et ceux qui étaient déjà dans la copie, sont
//!   acceptés : c'est le texte que le relecteur a lu ;
//! - ceux que l'auteur a posés dans le retour, après coup, sont annulés : le
//!   relecteur ne les a pas lus, et ils ne sont pas de lui ;
//! - ses suivis à lui restent des suivis ;
//! - un mot du retour absent de la copie, ou l'inverse, devient un suivi à
//!   son nom : il l'a retouché sans suivi ;
//! - seuls les commentaires et réponses absents de la copie sont neufs.
//!
//! Sans copie envoyée, il ne reste que le tri par auteur : une retouche sans
//! suivi passe inaperçue, et un commentaire auquel l'auteur a déjà répondu
//! compte comme réglé.

use super::{align, align_within, edits::fold};
use crate::marks::is_agent;
use crate::model::{Change, Comment, DocModel, Para, Segment};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;

/// Premier numéro des suivis reconstitués (retouches faites sans suivi) :
/// Word numérote les siens à partir de zéro.
pub(super) const UNTRACKED_FROM: u32 = 0xF000_0000;

/// Ce qu'on sait de l'envoi au moment de lire le retour.
#[derive(Default, Clone, Copy)]
pub struct Sent<'a> {
    /// La copie envoyée au relecteur ; `None` : introuvable.
    pub copy: Option<&'a DocModel>,
    /// Ce n'est peut-être qu'une version voisine : elle dit quelles marques
    /// datent d'une ronde d'avant, mais une différence de texte sans suivi ne
    /// prouve pas que le relecteur a retouché le passage.
    pub near: bool,
    /// Signatures de l'auteur du manuscrit. Vide : inconnues, tout ce que
    /// porte le retour est au relecteur.
    pub me: &'a [String],
}

impl Sent<'_> {
    /// L'auteur du manuscrit, ou un agent qui écrit pour lui.
    pub(super) fn is_mine(&self, name: &str) -> bool {
        is_mine(self.me, name)
    }
}

/// Un commentaire ou une réponse du relecteur, venus d'une ronde d'avant.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Past {
    pub author: String,
    pub date: String,
    pub text: String,
    /// L'auteur y a répondu depuis, l'un des deux a résolu le fil, ou sa suite
    /// est dans cette ronde.
    pub closed: bool,
}

/// Deux signatures de la même personne : les mots de l'une sont tous dans
/// l'autre (« Alex », « Alex Martin »), sans casse ni accents.
pub fn same_person(a: &str, b: &str) -> bool {
    let words = |n: &str| -> Vec<String> {
        n.split(|c: char| !c.is_alphanumeric())
            .map(fold)
            .filter(|w| !w.is_empty())
            .collect()
    };
    let (a, b) = (words(a), words(b));
    let (few, many) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    !few.is_empty() && few.iter().all(|w| many.contains(w))
}

/// Signé de l'auteur du manuscrit (`me`), ou d'un agent qui écrit pour lui.
pub fn is_mine(me: &[String], name: &str) -> bool {
    !me.is_empty() && (is_agent(name) || me.iter().any(|m| same_person(m, name)))
}

fn removes(rev: Option<&str>) -> bool {
    matches!(rev, Some("del" | "moveFrom"))
}

fn adds(rev: Option<&str>) -> bool {
    matches!(rev, Some("ins" | "moveTo"))
}

/// Un même suivi d'un enregistrement à l'autre : Word les renumérote et les
/// découpe, mais garde leur auteur et leur minute.
type ChangeKey = (String, String, bool, String);

fn change_key(c: &Change) -> ChangeKey {
    let text = if c.date.is_empty() { c.text.clone() } else { String::new() };
    (fold(&c.author), minute(&c.date), c.kind.contains("del") || c.kind == "moveFrom", text)
}

fn minute(date: &str) -> String {
    date.chars().take(16).collect()
}

/// Un même commentaire d'un enregistrement à l'autre.
type CommentKey = (String, String, String);

fn comment_key(c: &Comment) -> CommentKey {
    (fold(&c.author), minute(&c.date), c.text.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// Commentaires de la copie, comptés : deux « Idem » de la même minute sont
/// deux commentaires.
fn comments_of(copy: &DocModel) -> HashMap<CommentKey, usize> {
    let mut out = HashMap::new();
    for c in &copy.comments {
        *out.entry(comment_key(c)).or_default() += 1;
    }
    out
}

fn take(known: &mut HashMap<CommentKey, usize>, key: &CommentKey) -> bool {
    match known.get_mut(key) {
        Some(n) if *n > 0 => {
            *n -= 1;
            true
        }
        _ => false,
    }
}

/// Ce que devient un suivi du retour.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Fate {
    /// Une retouche du relecteur, dans cette ronde.
    Kept,
    /// Dans le texte qu'il a lu.
    Accepted,
    /// Posé après coup : il ne l'a pas lu.
    Undone,
}

/// Un morceau tel que le relecteur l'a lu ; `None` : il n'y était pas.
fn read_as(s: &Segment, fate: &dyn Fn(u32) -> Fate) -> Option<Segment> {
    let (Some(rev), Some(id)) = (s.rev, s.change) else { return Some(s.clone()) };
    let plain = || Segment { rev: None, change: None, no_original: false, added: None, ..s.clone() };
    match (fate(id), s.added.map(|a| (a, fate(a)))) {
        // Ajouté après coup, puis barré.
        (_, Some((_, Fate::Undone))) => None,
        // Son ajout, que l'auteur a barré depuis : il l'a bien proposé.
        (Fate::Accepted | Fate::Undone, Some((a, Fate::Kept))) => Some(Segment { rev: Some("ins"), change: Some(a), ..plain() }),
        // Un ajout de l'auteur, qu'il a lu et barré.
        (Fate::Kept, Some((_, Fate::Accepted))) => Some(Segment { no_original: false, added: None, ..s.clone() }),
        (Fate::Kept, _) => Some(s.clone()),
        (Fate::Accepted, _) => adds(Some(rev)).then(plain),
        (Fate::Undone, _) => removes(Some(rev)).then(plain),
    }
}

// ---------------------------------------------------------------------------
// Un paragraphe, signe par signe
// ---------------------------------------------------------------------------

const FIELD: char = '\u{1}';
const MATH: char = '\u{2}';
/// Image, appel de note… : ne compte pas dans le texte, mais garde sa place.
const OTHER: char = '\u{3}';

/// Un signe du paragraphe ; un champ ou une équation en vaut un seul.
struct Cell {
    seg: usize,
    at: usize,
    len: usize,
    ch: char,
}

fn cells_of(segments: &[Segment]) -> Vec<Cell> {
    let mut out = Vec::new();
    for (seg, s) in segments.iter().enumerate() {
        let whole = |ch: char| Cell { seg, at: 0, len: s.text.len(), ch };
        match s.kind {
            "text" => out.extend(s.text.char_indices().map(|(at, ch)| Cell { seg, at, len: ch.len_utf8(), ch })),
            "field" => out.push(whole(FIELD)),
            "object" if s.latex.is_some() => out.push(whole(MATH)),
            "tab" | "break" => out.push(whole(' ')),
            _ => out.push(whole(OTHER)),
        }
    }
    out
}

/// Un mot, un signe de ponctuation, un champ ou une équation du texte lu par
/// le relecteur (ses ajouts sautés, même barrés), et ses signes dans le
/// paragraphe.
struct Tok {
    key: String,
    first: usize,
    last: usize,
}

fn toks_of(segments: &[Segment], cells: &[Cell]) -> Vec<Tok> {
    let mut out: Vec<Tok> = Vec::new();
    // Ce que le dernier jeton peut encore recevoir : un mot, ou un champ.
    let mut open = ' ';
    for (i, c) in cells.iter().enumerate() {
        let s = &segments[c.seg];
        if adds(s.rev) || s.no_original {
            continue;
        }
        let (kind, piece) = match c.ch {
            FIELD => (FIELD, s.text.chars().filter(|c| c.is_alphanumeric()).collect::<String>()),
            MATH => (MATH, s.text.split_whitespace().collect::<String>()),
            OTHER => (' ', String::new()),
            ch if ch.is_alphanumeric() => ('w', ch.to_string()),
            ch if ch.is_whitespace() => (' ', String::new()),
            '\u{2011}' => ('.', "-".to_string()),
            ch => ('.', ch.to_string()),
        };
        // Un champ se découpe parfois en plusieurs segments (mise en forme).
        let same_field = kind == FIELD && c.seg > 0 && segments[c.seg - 1].cite == s.cite && segments[c.seg - 1].label == s.label;
        match out.last_mut() {
            Some(t) if kind == open && (kind == 'w' || same_field) => {
                t.key.push_str(&piece);
                t.last = i;
            }
            _ if kind != ' ' => {
                let key = if matches!(kind, FIELD | MATH) { format!("{kind}{piece}") } else { piece };
                out.push(Tok { key, first: i, last: i });
            }
            _ => {}
        }
        open = kind;
    }
    out
}

/// Un paragraphe découpé : segments, signes, mots.
struct Text {
    segments: Vec<Segment>,
    cells: Vec<Cell>,
    toks: Vec<Tok>,
}

impl Text {
    fn new(segments: Vec<Segment>) -> Text {
        let cells = cells_of(&segments);
        let toks = toks_of(&segments, &cells);
        Text { segments, cells, toks }
    }

    /// Les signes `range` en segments, avec ce suivi.
    fn slice(&self, range: Range<usize>, rev: &'static str, change: u32) -> Vec<Segment> {
        let mut out: Vec<(usize, Segment)> = Vec::new();
        for c in &self.cells[range] {
            let s = &self.segments[c.seg];
            match out.last_mut() {
                Some((seg, last)) if *seg == c.seg => last.text.push_str(&s.text[c.at..c.at + c.len]),
                _ => out.push((
                    c.seg,
                    Segment {
                        text: s.text[c.at..c.at + c.len].to_string(),
                        rev: Some(rev),
                        change: Some(change),
                        comments: Vec::new(),
                        ..s.clone()
                    },
                )),
            }
        }
        out.into_iter().map(|(_, s)| s).collect()
    }
}

/// Mots de `a` et de `b` à la suite, et leur correspondance. Les paragraphes
/// restés les mêmes se retrouvent d'abord ; les autres se comparent mot à mot.
fn match_words(a: &[&Text], b: &[&Text]) -> (Vec<(usize, usize)>, Vec<(usize, usize)>, Vec<Option<usize>>) {
    let flat = |t: &[&Text]| -> Vec<(usize, usize)> { t.iter().enumerate().flat_map(|(p, x)| (0..x.toks.len()).map(move |k| (p, k))).collect() };
    let (fa, fb) = (flat(a), flat(b));
    let mut map = vec![None; fa.len()];
    let sign = |t: &[&Text]| -> Vec<(usize, String)> {
        t.iter()
            .enumerate()
            .filter(|(_, x)| !x.toks.is_empty())
            .map(|(p, x)| (p, x.toks.iter().map(|k| k.key.as_str()).collect::<Vec<_>>().join("\u{4}")))
            .collect()
    };
    let (sa, sb) = (sign(a), sign(b));
    let same = align_within(
        &sa.iter().map(|x| x.1.as_str()).collect::<Vec<_>>(),
        &sb.iter().map(|x| x.1.as_str()).collect::<Vec<_>>(),
        1_000_000,
    );
    let start = |t: &[(usize, usize)], p: usize| t.partition_point(|x| x.0 < p);
    let keys = |t: &[&Text], f: &[(usize, usize)]| -> Vec<String> { f.iter().map(|&(p, k)| t[p].toks[k].key.clone()).collect() };
    let (ka, kb) = (keys(a, &fa), keys(b, &fb));
    let mut between = |a0: usize, a1: usize, b0: usize, b1: usize| {
        if a0 < a1 && b0 < b1 {
            let x: Vec<&str> = ka[a0..a1].iter().map(String::as_str).collect();
            let y: Vec<&str> = kb[b0..b1].iter().map(String::as_str).collect();
            for (k, hit) in align_within(&x, &y, 4_000_000).into_iter().enumerate() {
                map[a0 + k] = hit.map(|h| b0 + h);
            }
        }
    };
    let (mut a0, mut b0) = (0, 0);
    let mut twins = Vec::new();
    for (i, hit) in same.iter().enumerate() {
        let Some(j) = *hit else { continue };
        let (pa, pb) = (sa[i].0, sb[j].0);
        let (a1, b1) = (start(&fa, pa), start(&fb, pb));
        between(a0, a1, b0, b1);
        let n = a[pa].toks.len();
        twins.push((a1, b1, n));
        (a0, b0) = (a1 + n, b1 + n);
    }
    between(a0, fa.len(), b0, fb.len());
    for (x, y, n) in twins {
        for k in 0..n {
            map[x + k] = Some(y + k);
        }
    }
    (fa, fb, map)
}

/// Des mots de la copie remplacés par des mots du retour (l'un des deux côtés
/// peut être vide).
pub(super) struct Hunk {
    pub old: Range<usize>,
    pub new: Range<usize>,
}

pub(super) fn hunks(map: &[Option<usize>], total: usize) -> Vec<Hunk> {
    let mut out = Vec::new();
    let (mut a, mut b) = (0, 0);
    while a < map.len() || b < total {
        if a < map.len() && map[a] == Some(b) {
            a += 1;
            b += 1;
            continue;
        }
        let (a0, b0) = (a, b);
        while a < map.len() && map[a].is_none() {
            a += 1;
        }
        b = if a < map.len() { map[a].unwrap_or(total) } else { total };
        out.push(Hunk { old: a0..a, new: b0..b });
    }
    out
}

/// Les mots `range` rangés par paragraphe : (paragraphe, premier, dernier).
fn portions(flat: &[(usize, usize)], range: Range<usize>) -> Vec<(usize, usize, usize)> {
    let mut out: Vec<(usize, usize, usize)> = Vec::new();
    for &(p, k) in &flat[range] {
        match out.last_mut() {
            Some(l) if l.0 == p => l.2 = k,
            _ => out.push((p, k, k)),
        }
    }
    out
}

/// Ce qui change dans un paragraphe du retour : signes ajoutés sans suivi,
/// signes à oublier, texte de la copie à remettre barré devant un signe.
#[derive(Default)]
struct Marks {
    added: HashMap<usize, u32>,
    dropped: HashSet<usize>,
    before: BTreeMap<usize, Vec<Segment>>,
}

impl Marks {
    /// Les segments du paragraphe avec ces marques.
    fn dress(mut self, t: &Text) -> Vec<Segment> {
        let mut out: Vec<Segment> = Vec::new();
        // Segment d'origine et suivi du dernier morceau posé.
        let mut last: Option<(usize, Option<u32>)> = None;
        for (i, c) in t.cells.iter().enumerate() {
            if let Some(gone) = self.before.remove(&i) {
                out.extend(gone);
                last = None;
            }
            if self.dropped.contains(&i) {
                continue;
            }
            let s = &t.segments[c.seg];
            let added = self.added.get(&i).copied();
            let piece = &s.text[c.at..c.at + c.len];
            match out.last_mut() {
                Some(seg) if last == Some((c.seg, added)) => seg.text.push_str(piece),
                _ => {
                    let mut seg = Segment { text: piece.to_string(), ..s.clone() };
                    if let Some(id) = added {
                        seg.rev = Some("ins");
                        seg.change = Some(id);
                    }
                    out.push(seg);
                }
            }
            last = Some((c.seg, added));
        }
        out.extend(self.before.into_values().flatten());
        out
    }
}

/// La copie envoyée, telle que le relecteur l'a lue.
fn texts_of(copy: &DocModel) -> Vec<Text> {
    copy.paragraphs.iter().map(|p| Text::new(p.segments.iter().filter_map(|s| read_as(s, &|_| Fate::Accepted)).collect())).collect()
}

/// Un paragraphe du retour, dont certains suivis de l'auteur sont annulés, et
/// le morceau d'où vient chaque segment.
fn read_with(p: &Para, fate: &dyn Fn(u32) -> Fate, undone: &dyn Fn(usize) -> bool) -> (Vec<usize>, Text) {
    let late = |id: u32| if fate(id) == Fate::Accepted { Fate::Undone } else { fate(id) };
    let read = p.segments.iter().enumerate().filter_map(|(k, s)| Some((k, if undone(k) { read_as(s, &late) } else { read_as(s, fate) }?)));
    let (from, segments) = read.unzip();
    (from, Text::new(segments))
}

/// Le retour tel que le relecteur l'a lu, ses retouches en suivi.
///
/// Un suivi de l'auteur que la copie n'a pas (`loose`) est de deux sortes :
/// déjà accepté dans la copie, envoyée au propre, ou posé dans le retour après
/// coup. La copie tranche : est annulé celui dont elle a le texte d'avant.
fn settle(ret: &[Para], copy: &[Text], fate: &dyn Fn(u32) -> Fate, loose: &dyn Fn(u32) -> bool) -> Vec<Vec<Segment>> {
    let read: Vec<(Vec<usize>, Text)> = ret.iter().map(|p| read_with(p, fate, &|_| false)).collect();
    let is_loose = |p: &Para, k: usize| p.segments[k].change.is_some_and(loose);
    let mut undone: HashSet<(usize, usize)> = HashSet::new();
    if ret.iter().any(|p| (0..p.segments.len()).any(|k| is_loose(p, k))) {
        let (origins, texts): (Vec<&Vec<usize>>, Vec<&Text>) = read.iter().map(|r| (&r.0, &r.1)).unzip();
        let (fa, fb, map) = match_words(&copy.iter().collect::<Vec<_>>(), &texts);
        let mut back = vec![None; fb.len()];
        map.iter().enumerate().filter_map(|(x, y)| Some((x, (*y)?))).for_each(|(x, y)| back[y] = Some(x));
        let keys = |t: &Text, r: Range<usize>| -> Vec<String> { t.toks[r].iter().map(|k| k.key.clone()).collect() };
        for (q, p) in ret.iter().enumerate() {
            let (from, t) = (origins[q], texts[q]);
            let start = fb.partition_point(|x| x.0 < q);
            let mut k = 0;
            while k < p.segments.len() {
                let zone = k..k + (k..p.segments.len()).take_while(|&k| is_loose(p, k)).count();
                k = zone.end + 1;
                if zone.is_empty() {
                    continue;
                }
                // Les mots que ces suivis touchent, d'un bout à l'autre.
                let cell = |at: usize| t.cells.partition_point(|c| from[c.seg] < at);
                let (c0, c1) = (cell(zone.start), cell(zone.end));
                let t0 = t.toks.partition_point(|w| w.last + 1 < c0);
                let t1 = t.toks.partition_point(|w| w.first <= c1).max(t0);
                let (w0, w1) = (start + t0, start + t1);
                // Entre deux voisins retrouvés, ce que dit la copie.
                let left = (0..w0).rev().find(|&y| back[y].is_some());
                let right = (w1..fb.len()).find(|&y| back[y].is_some());
                let (x0, y0) = left.map_or((0, 0), |y| (back[y].unwrap_or(0) + 1, y + 1));
                let (x1, y1) = right.map_or((fa.len(), fb.len()), |y| (back[y].unwrap_or(0), y));
                if x1 < x0 || x1 - x0 == y1 - y0 && (y0..y1).all(|y| back[y].is_some()) {
                    continue;
                }
                let (_, other) = read_with(p, fate, &|k| zone.contains(&k));
                let mine = keys(&other, t0..(other.toks.len() + t1).saturating_sub(t.toks.len()).max(t0));
                let said = |r: Range<usize>| fb[r].iter().map(|&(p, k)| texts[p].toks[k].key.clone()).collect::<Vec<_>>();
                let old: Vec<String> = fa[x0..x1].iter().map(|&(p, k)| copy[p].toks[k].key.clone()).collect();
                let apart = |words: Vec<String>| {
                    let (x, y): (Vec<&str>, Vec<&str>) = (words.iter().map(String::as_str).collect(), old.iter().map(String::as_str).collect());
                    x.len() + y.len() - 2 * align_within(&x, &y, 250_000).iter().flatten().count()
                };
                let (before, after) = (said(y0..w0), said(w1..y1));
                if apart([before.clone(), mine, after.clone()].concat()) < apart([before, said(w0..w1), after].concat()) {
                    undone.extend(zone.map(|k| (q, k)));
                }
            }
        }
    }
    let settled = read.into_iter().zip(ret).enumerate();
    settled.map(|(q, ((_, t), p))| if undone.iter().any(|u| u.0 == q) { read_with(p, fate, &|k| undone.contains(&(q, k))).1.segments } else { t.segments }).collect()
}

/// Retouches faites sans suivi : le retour comparé à la copie. Rend les
/// segments de chaque paragraphe (des paragraphes disparus compris) et les
/// suivis reconstitués.
fn untracked(ret: &[Para], a: &[Text], settled: Vec<Vec<Segment>>, author: &str, date: &str) -> (Vec<Para>, Vec<Change>) {
    let b: Vec<Text> = settled.into_iter().map(Text::new).collect();
    let (fa, fb, map) = match_words(&a.iter().collect::<Vec<_>>(), &b.iter().collect::<Vec<_>>());
    let mut marks: HashMap<usize, Marks> = HashMap::new();
    // Paragraphes disparus, à remettre barrés après ce paragraphe du retour.
    let mut gone: BTreeMap<Option<usize>, Vec<Vec<Segment>>> = BTreeMap::new();
    let mut changes: Vec<Change> = Vec::new();
    let mut next = UNTRACKED_FROM;
    let mut note = |kind: &str, paragraph: Option<&Para>, text: String| -> u32 {
        let id = next;
        next += 1;
        changes.push(Change {
            id,
            kind: kind.into(),
            author: author.to_string(),
            date: date.to_string(),
            paragraph: paragraph.map(|p| p.id.clone()),
            text,
            group: None,
        });
        id
    };
    let key_a = |x: usize| a[fa[x].0].toks[fa[x].1].key.as_str();
    let key_b = |x: usize| b[fb[x].0].toks[fb[x].1].key.as_str();
    for h in hunks(&map, fb.len()) {
        // Un renvoi ou une citation que Word a rafraîchi n'est pas une retouche.
        let fields = h.old.len() == h.new.len() && h.old.clone().map(key_a).chain(h.new.clone().map(key_b)).all(|k| k.starts_with(FIELD));
        if fields {
            continue;
        }
        let olds = portions(&fa, h.old.clone());
        let news = portions(&fb, h.new.clone());
        for &(q, t0, t1) in &news {
            let t = &b[q];
            let (mut from, mut to) = (t.toks[t0].first, t.toks[t1].last);
            // Un ajout seul emporte le blanc qui le précède (celui qui le suit
            // en tête de paragraphe).
            if olds.is_empty() && (from..=to).all(|i| t.segments[t.cells[i].seg].rev.is_none()) {
                let blank = |i: usize| t.cells[i].ch.is_whitespace() && t.segments[t.cells[i].seg].rev.is_none();
                if t0 > 0 {
                    while from > 0 && blank(from - 1) {
                        from -= 1;
                    }
                } else {
                    while to + 1 < t.cells.len() && blank(to + 1) {
                        to += 1;
                    }
                }
            }
            let text: String = (from..=to).map(|i| &t.segments[t.cells[i].seg].text[t.cells[i].at..t.cells[i].at + t.cells[i].len]).collect();
            let id = note("ins", ret.get(q), text);
            let m = marks.entry(q).or_default();
            for i in from..=to {
                match t.segments[t.cells[i].seg].rev {
                    None => {
                        m.added.insert(i, id);
                    }
                    // Tapé sans suivi, puis barré : la copie ne l'a jamais eu.
                    rev if removes(rev) => {
                        m.dropped.insert(i);
                    }
                    _ => {}
                }
            }
        }
        // Paragraphes neufs en entier : ils répondent, dans l'ordre, aux
        // paragraphes disparus en entier.
        let mut fresh = news.iter().filter(|&&(q, t0, t1)| t0 == 0 && t1 + 1 == b[q].toks.len());
        for &(p, s0, s1) in &olds {
            let t = &a[p];
            let (first, last) = (t.toks[s0].first, t.toks[s1].last);
            let at = |k: usize| -> Option<(usize, usize)> { map[fa.partition_point(|x| *x < (p, k))].map(|j| fb[j]) };
            let after = (s0 > 0).then(|| at(s0 - 1)).flatten();
            let ahead = (s1 + 1 < t.toks.len()).then(|| at(s1 + 1)).flatten();
            // Des mots neufs au même endroit : la version barrée se pose
            // juste devant eux.
            let twin = after
                .and_then(|(q, k)| news.iter().find(|n| n.0 == q && n.1 == k + 1))
                .or_else(|| ahead.and_then(|(q, k)| news.iter().find(|n| n.0 == q && n.2 + 1 == k)))
                .or_else(|| if after.is_none() && ahead.is_none() { fresh.next() } else { None });
            let (q, cell, range) = if let Some(&(q, k, _)) = twin {
                (Some(q), b[q].toks[k].first, first..last + 1)
            } else if let Some((q, k)) = after {
                (Some(q), b[q].toks[k].last + 1, t.toks[s0 - 1].last + 1..last + 1)
            } else if let Some((q, k)) = ahead {
                (Some(q), b[q].toks[k].first, first..t.toks[s1 + 1].first)
            } else {
                (None, 0, first..last + 1)
            };
            let text: String = t.cells[range.clone()].iter().map(|c| &t.segments[c.seg].text[c.at..c.at + c.len]).collect();
            let id = note("del", q.and_then(|q| ret.get(q)), text);
            let segs = t.slice(range, "del", id);
            match q {
                Some(q) => marks.entry(q).or_default().before.entry(cell).or_default().extend(segs),
                None => {
                    let host = map[..h.old.start].iter().rev().find_map(|m| *m).map(|j| fb[j].0);
                    gone.entry(host).or_default().push(segs);
                }
            }
        }
    }
    let mut out: Vec<Para> = Vec::with_capacity(ret.len());
    let mut lost = 0;
    let mut bring_back = |host: Option<usize>, out: &mut Vec<Para>| {
        for segments in gone.remove(&host).unwrap_or_default() {
            let Some(model) = host.and_then(|q| ret.get(q)).or(ret.first()) else { continue };
            lost += 1;
            out.push(Para {
                id: format!("disparu{lost}"),
                para_id: None,
                heading: None,
                num: None,
                mark_change: None,
                text: String::new(),
                segments,
                mark: None,
                shapes: Vec::new(),
                figure: None,
                ..model.clone()
            });
        }
    };
    bring_back(None, &mut out);
    for (q, (p, t)) in ret.iter().zip(&b).enumerate() {
        let segments = match marks.remove(&q) {
            Some(m) => m.dress(t),
            None => t.segments.clone(),
        };
        out.push(Para { segments, ..p.clone() });
        bring_back(Some(q), &mut out);
    }
    (out, changes)
}

// ---------------------------------------------------------------------------
// La ronde
// ---------------------------------------------------------------------------

/// Le retour réduit à cette ronde.
pub(super) struct Isolated {
    pub model: DocModel,
    /// Commentaires et réponses neufs du relecteur, par numéro.
    pub fresh: HashSet<u32>,
    pub reviewer: String,
    /// Passages retouchés sans suivi.
    pub untracked: usize,
    /// Suivis de l'auteur laissés de côté.
    pub mine: usize,
    /// Suivis d'une ronde d'avant encore dans la copie : (auteur, minute).
    pub pending: Vec<(String, String)>,
    pub past: Vec<Past>,
}

/// Le relecteur : l'auteur le plus présent parmi ce qui est neuf.
fn reviewer_of<'a>(names: impl Iterator<Item = &'a str>) -> Option<String> {
    let mut by: Vec<(&str, usize)> = Vec::new();
    for n in names.filter(|n| !n.trim().is_empty()) {
        match by.iter_mut().find(|(m, _)| *m == n) {
            Some((_, k)) => *k += 1,
            None => by.push((n, 1)),
        }
    }
    // Ses deux signatures (« Christophe », « Christophe Kinnard ») comptent
    // ensemble ; la plus fréquente le nomme.
    let total = |n: &str| -> usize { by.iter().filter(|(m, _)| same_person(m, n)).map(|(_, k)| k).sum() };
    by.iter().max_by_key(|(n, k)| (total(n), *k, std::cmp::Reverse(*n))).map(|(n, _)| n.to_string())
}

/// `saved` : qui a enregistré le retour en dernier, et quand (il signe les
/// retouches sans suivi).
pub(super) fn isolate(ret: DocModel, sent: &Sent, saved: (&str, &str)) -> Isolated {
    let mine = |name: &str| sent.is_mine(name);
    let mut known = sent.copy.map(comments_of).unwrap_or_default();
    let mut fresh = HashSet::new();
    let mut old = HashSet::new();
    for c in &ret.comments {
        let seen = take(&mut known, &comment_key(c));
        if seen {
            old.insert(c.id);
        } else if !mine(&c.author) {
            fresh.insert(c.id);
        }
    }
    let before: HashSet<ChangeKey> = sent.copy.map(|m| m.changes.iter().map(change_key).collect()).unwrap_or_default();
    let mut kept = HashSet::new();
    let mut loose = HashSet::new();
    let mut pending: Vec<(String, String)> = Vec::new();
    let mut left = 0;
    for c in &ret.changes {
        if mine(&c.author) {
            left += 1;
            if !before.contains(&change_key(c)) {
                loose.insert(c.id);
            }
        } else if before.contains(&change_key(c)) {
            pending.push((c.author.clone(), minute(&c.date)));
        } else {
            kept.insert(c.id);
        }
    }
    pending.sort();
    pending.dedup();
    let reviewer = reviewer_of(
        ret.comments
            .iter()
            .filter(|c| fresh.contains(&c.id))
            .map(|c| c.author.as_str())
            .chain(ret.changes.iter().filter(|c| kept.contains(&c.id)).map(|c| c.author.as_str())),
    )
    .or_else(|| Some(saved.0.to_string()).filter(|n| !n.trim().is_empty() && !mine(n)))
    .or_else(|| reviewer_of(ret.comments.iter().map(|c| c.author.as_str()).filter(|n| !mine(n))))
    .unwrap_or_default();

    let mut past = Vec::new();
    for root in ret.comments.iter().filter(|c| c.parent.is_none()) {
        let thread: Vec<&Comment> = std::iter::once(root).chain(ret.comments.iter().filter(|r| r.parent == Some(root.id))).collect();
        for (i, c) in thread.iter().enumerate().filter(|(_, c)| !mine(&c.author) && old.contains(&c.id)) {
            past.push(Past {
                author: c.author.clone(),
                date: c.date.clone(),
                text: c.text.clone(),
                closed: root.done || thread[i + 1..].iter().any(|r| mine(&r.author) || fresh.contains(&r.id)),
            });
        }
    }

    let fate = |id: u32| if kept.contains(&id) { Fate::Kept } else { Fate::Accepted };
    let mut changes: Vec<Change> = ret.changes.iter().filter(|c| kept.contains(&c.id)).cloned().collect();
    let (paragraphs, found) = match sent.copy {
        Some(copy) => {
            let copy = texts_of(copy);
            let settled = settle(&ret.paragraphs, &copy, &fate, &|id| loose.contains(&id));
            if sent.near {
                let read = |(p, segments): (&Para, Vec<Segment>)| Para { segments, ..p.clone() };
                (ret.paragraphs.iter().zip(settled).map(read).collect(), Vec::new())
            } else {
                untracked(&ret.paragraphs, &copy, settled, &reviewer, saved.1)
            }
        }
        None => {
            let read = |p: &Para| Para { segments: p.segments.iter().filter_map(|s| read_as(s, &fate)).collect(), ..p.clone() };
            (ret.paragraphs.iter().map(read).collect(), Vec::new())
        }
    };
    let count = found.iter().filter(|c| c.kind == "ins" || c.text.chars().any(char::is_alphanumeric)).count();
    changes.extend(found);
    Isolated {
        model: DocModel { paragraphs, changes, ..ret },
        fresh,
        reviewer,
        untracked: count,
        mine: left,
        pending,
        past,
    }
}

/// À quel point une copie est celle que le relecteur a reçue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Closeness {
    /// Mots qui diffèrent entre cette copie et le texte qu'il a lu.
    pub apart: usize,
    /// Mots du texte qu'il a lu.
    pub words: usize,
    /// Commentaires de la copie retrouvés dans le retour, et disparus.
    pub shared: usize,
    pub missing: usize,
    /// Commentaires et suivis du relecteur que la copie n'a pas ; dont ses
    /// suivis.
    pub fresh: usize,
    pub tracked: usize,
    /// Date du premier d'entre eux : la copie qu'il a reçue est d'avant.
    pub since: String,
    /// La copie porte une marque du relecteur plus récente qu'une autre qui
    /// lui manque : on l'a tirée de ce retour, puis élaguée.
    pub pruned: bool,
}

impl Closeness {
    /// Trop loin du texte qu'il a lu pour en être la source.
    pub fn is_stranger(&self) -> bool {
        self.words == 0 || self.apart * 5 > self.words
    }

    /// La copie contient déjà tout le retour : elle en vient.
    pub fn has_it_all(&self) -> bool {
        self.fresh == 0 && self.apart == 0
    }
}

/// Mesure une copie candidate contre le retour.
pub fn closeness(ret: &DocModel, copy: &DocModel, me: &[String]) -> Closeness {
    let mut known = comments_of(copy);
    let total: usize = known.values().sum();
    let mut shared = 0;
    // (auteur, date) des marques du relecteur que la copie a, et n'a pas.
    let (mut old, mut fresh) = (Vec::new(), Vec::new());
    for c in &ret.comments {
        let seen = take(&mut known, &comment_key(c));
        shared += usize::from(seen);
        if !is_mine(me, &c.author) {
            if seen { &mut old } else { &mut fresh }.push((c.author.as_str(), c.date.as_str()));
        }
    }
    let before: HashSet<ChangeKey> = copy.changes.iter().map(change_key).collect();
    let (mut kept, mut loose) = (HashSet::new(), HashSet::new());
    for c in &ret.changes {
        let (seen, mine) = (before.contains(&change_key(c)), is_mine(me, &c.author));
        if !mine {
            if seen { &mut old } else { &mut fresh }.push((c.author.as_str(), c.date.as_str()));
        }
        if !seen {
            if mine { &mut loose } else { &mut kept }.insert(c.id);
        }
    }
    let later = |a: &str, b: &str| !b.is_empty() && minute(a) > minute(b);
    let pruned = old.iter().any(|o| fresh.iter().any(|f| f.0 == o.0 && later(o.1, f.1)));
    let words = |texts: &[Text]| -> Vec<String> {
        texts.iter().flat_map(|t| &t.toks).filter(|t| t.key.chars().all(char::is_alphanumeric)).map(|t| t.key.clone()).collect()
    };
    let copy = texts_of(copy);
    let fate = |id: u32| if kept.contains(&id) { Fate::Kept } else { Fate::Accepted };
    let settled = settle(&ret.paragraphs, &copy, &fate, &|id| loose.contains(&id));
    let read = words(&settled.into_iter().map(Text::new).collect::<Vec<_>>());
    let sent = words(&copy);
    let (x, y): (Vec<&str>, Vec<&str>) = (read.iter().map(String::as_str).collect(), sent.iter().map(String::as_str).collect());
    let same = align(&x, &y).iter().flatten().count();
    Closeness {
        apart: x.len() + y.len() - 2 * same,
        words: x.len(),
        shared,
        missing: total - shared,
        fresh: fresh.len(),
        tracked: kept.len(),
        since: fresh.into_iter().map(|f| f.1).filter(|d| !d.is_empty()).min().unwrap_or("").to_string(),
        pruned,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(text: &str) -> Segment {
        Segment { text: text.into(), kind: "text", ..Segment::default() }
    }

    fn shown(segments: &[Segment]) -> String {
        segments
            .iter()
            .map(|s| match s.rev {
                Some("ins") => format!("[+{}]", s.text),
                Some("del") => format!("[-{}]", s.text),
                _ => s.text.clone(),
            })
            .collect()
    }

    /// Paragraphes à partir de leur texte, comparés : ce que devient chacun.
    fn compared(copy: &[&str], ret: &[&str]) -> Vec<String> {
        let model = crate::Docx::from_bytes(crate::new::create(crate::new::Template::Blank).unwrap()).unwrap().model().unwrap().paragraphs[0].clone();
        let paras = |texts: &[&str]| -> Vec<Para> {
            texts.iter().enumerate().map(|(i, t)| Para { id: format!("p{i}"), segments: vec![seg(t)], ..model.clone() }).collect()
        };
        let (copy, ret) = (paras(copy), paras(ret));
        let settled = ret.iter().map(|p| p.segments.clone()).collect();
        let copy: Vec<Text> = copy.into_iter().map(|p| Text::new(p.segments)).collect();
        untracked(&ret, &copy, settled, "Camille", "2026-12-18T10:00:00Z").0.iter().map(|p| shown(&p.segments)).collect()
    }

    #[test]
    fn two_signatures_of_the_same_person() {
        assert!(same_person("Alex", "Alex Martin"));
        assert!(same_person("ALEX MARTIN", "Martin, Alex"));
        assert!(same_person("Élodie Roy", "elodie roy"));
        assert!(!same_person("Alex Martin", "Camille Martin"));
        assert!(!same_person("", "Alex"));
    }

    #[test]
    fn an_untracked_word_swap_is_struck_then_added() {
        assert_eq!(compared(&["Clouds hid the glacier."], &["Clouds covered the glacier."]), ["Clouds [-hid][+covered] the glacier."]);
    }

    #[test]
    fn an_untracked_word_takes_its_blank_with_it() {
        assert_eq!(compared(&["Clouds hid the glacier."], &["Clouds hid the small glacier."]), ["Clouds hid the[+ small] glacier."]);
        assert_eq!(compared(&["Clouds hid the small glacier."], &["Clouds hid the glacier."]), ["Clouds hid the[- small] glacier."]);
        assert_eq!(compared(&["Clouds hid the glacier."], &["Often clouds hid the glacier."]), ["[-Clouds][+Often clouds] hid the glacier."]);
        assert_eq!(compared(&["Very often clouds hid it."], &["often clouds hid it."]), ["[-Very ]often clouds hid it."]);
    }

    #[test]
    fn punctuation_counts() {
        assert_eq!(compared(&["In 2018 the ice melted."], &["In 2018, the ice melted."]), ["In 2018[+,] the ice melted."]);
    }

    #[test]
    fn whole_paragraphs_come_and_go() {
        assert_eq!(
            compared(&["First one stays.", "Second one goes away.", "Third one stays."], &["First one stays.", "Third one stays."]),
            ["First one stays.", "[-Second one goes away.]", "Third one stays."]
        );
        assert_eq!(
            compared(&["First one stays.", "Third one stays."], &["Brand new opening paragraph.", "First one stays.", "Third one stays."]),
            ["[+Brand new opening paragraph.]", "First one stays.", "Third one stays."]
        );
        assert_eq!(compared(&["Gone from the top.", "First one stays."], &["First one stays."]), ["[-Gone from the top.]", "First one stays."]);
    }

    #[test]
    fn the_same_text_split_otherwise_is_not_an_edit() {
        assert_eq!(compared(&["One sentence. Another sentence."], &["One sentence.", "Another sentence."]), ["One sentence.", "Another sentence."]);
    }

    #[test]
    fn a_refreshed_field_is_not_an_edit() {
        let field = |t: &str| Segment { text: t.into(), kind: "field", label: Some("ref".into()), ..Segment::default() };
        let a = [Text::new(vec![seg("See Fig. "), field("1"), seg(".")])];
        let b = [Text::new(vec![seg("See Fig. "), field("2"), seg(".")])];
        let (_, fb, map) = match_words(&[&a[0]], &[&b[0]]);
        let h = hunks(&map, fb.len());
        assert_eq!(h.len(), 1);
        assert!(a[0].toks[h[0].old.start].key.starts_with(FIELD));
    }
}
