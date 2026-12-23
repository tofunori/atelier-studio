//! Le .tex en paragraphes, tels que Word les montre : titres, texte,
//! légendes, équations seules, cellules de tableau.

use crate::feedback::latex::command_name;
use crate::feedback::locate::is_break;
use crate::feedback::merge::{BLOCKS, Page};
use crate::feedback::tex::Kind;
use std::collections::BTreeMap;
use std::ops::Range;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum What {
    Title,
    /// Son niveau : 1 pour `\section`.
    Heading(u8),
    Text,
    Caption,
    Cell,
    /// Une équation seule sur sa ligne.
    Display,
    /// Auteurs, affiliations, date : Word les présente à sa façon.
    Front,
}

/// Des atomes qui font un paragraphe.
#[derive(Debug, Clone)]
pub(super) struct Block {
    pub atoms: Range<usize>,
    pub what: What,
    /// Tableau, rangée, cellule.
    pub cell: Option<[usize; 3]>,
    /// Peut continuer le paragraphe d'avant : un `\\`, un fichier chargé.
    pub follows: bool,
    /// Commence un élément de liste : le rang de sa liste, et si elle se
    /// numérote.
    pub item: Option<(usize, bool)>,
    /// Son étiquette (`\label`) : le numéro d'une légende, d'une équation.
    pub label: Option<String>,
}

/// Ce qu'une commande qui n'imprime rien fait au paragraphe.
enum Event<'a> {
    Begin(&'a str),
    End(&'a str),
    /// `&`
    Cell,
    /// `\item`, et s'il porte un nom à la place de son numéro.
    Item(bool),
    /// `\par`
    Stop,
    /// `\input`
    File,
    /// `\label`
    Label(&'a str),
}

const TABLES: [&str; 6] = ["tabular", "tabular*", "tabularx", "tabulary", "longtable", "longtabu"];
/// Les listes ; vrai : elle se numérote, rien : ses éléments portent un nom.
const LISTS: [(&str, Option<bool>); 6] =
    [("itemize", Some(false)), ("compactitem", Some(false)), ("enumerate", Some(true)), ("compactenum", Some(true)), ("inparaenum", Some(true)), ("description", None)];

fn events(source: &str) -> Vec<Event<'_>> {
    let mut out = Vec::new();
    let mut rest = source;
    while let Some(c) = rest.chars().next() {
        rest = &rest[c.len_utf8()..];
        match c {
            '%' => rest = rest.split_once('\n').map_or("", |(_, after)| after),
            '&' => out.push(Event::Cell),
            '\\' => {
                let n = rest.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(rest.len());
                let name = &rest[..n];
                rest = &rest[n.max(rest.chars().next().map_or(0, |c| if n == 0 { c.len_utf8() } else { 0 }))..];
                match name {
                    "begin" | "end" | "label" => {
                        let Some((named, after)) = rest.trim_start().strip_prefix('{').and_then(|r| r.split_once('}')) else { continue };
                        let named = named.trim();
                        // Après un tableau qui s'ouvre, le reste règle ses colonnes.
                        rest = if name == "begin" && TABLES.contains(&named) { "" } else { after };
                        out.push(match name {
                            "begin" => Event::Begin(named),
                            "end" => Event::End(named),
                            _ => Event::Label(named),
                        });
                    }
                    "item" => out.push(Event::Item(rest.trim_start().starts_with('['))),
                    "par" => out.push(Event::Stop),
                    "input" | "include" | "subfile" => out.push(Event::File),
                    _ => {}
                }
            }
            _ => {}
        }
    }
    out
}

/// Le tableau où l'on est.
struct Table {
    rank: usize,
    row: usize,
    cell: usize,
    /// Tableaux ouverts dans une de ses cellules.
    inner: usize,
}

struct Cutter<'a, 'p> {
    page: &'a Page<'p>,
    out: Vec<Block>,
    from: usize,
    what: Vec<What>,
    table: Option<Table>,
    tables: usize,
    follows: bool,
    /// Listes ouvertes, l'une dans l'autre, combien il y en a eu, et si un
    /// élément commence.
    lists: Vec<Option<(usize, bool)>>,
    listed: usize,
    item: bool,
    /// L'étiquette du bloc en cours.
    label: Option<String>,
    /// La dernière légende de la figure : son étiquette la suit souvent.
    caption: Option<usize>,
}

impl Cutter<'_, '_> {
    /// Finit le bloc avant l'atome `k` ; le suivant commence à `next`.
    fn cut(&mut self, k: usize, next: usize, follows: bool) {
        let what = if self.table.is_some() && self.what.is_empty() { What::Cell } else { self.what.last().copied().unwrap_or(What::Text) };
        let full = (self.from..k).any(|j| self.page.is_sign(j));
        let cell = self.table.as_ref().filter(|_| what == What::Cell).map(|t| [t.rank, t.row, t.cell]);
        let label = self.label.take();
        // Un tableau pas encore fermé finit avec le texte, sans une case de plus.
        if full || cell.is_some() && self.from < self.page.tex.atoms.len() {
            let item = self.lists.last().copied().flatten().filter(|_| what == What::Text && std::mem::take(&mut self.item));
            if what != What::Cell {
                self.caption = (what == What::Caption).then_some(self.out.len());
            }
            // Dans `a && b`, une case vide finit là où elle commence.
            self.out.push(Block { atoms: self.from..k.max(self.from), what, cell, follows: self.follows, item, label });
            self.follows = false;
        }
        self.follows = follows && (self.follows || full);
        self.from = next;
    }

    fn event(&mut self, event: Event, k: usize) {
        if matches!(event, Event::End(env) if env.contains("figure") || env.contains("table")) {
            self.caption = None;
        }
        match (event, self.table.as_mut()) {
            (Event::Label(name), _) if self.what.last() == Some(&What::Caption) => self.label = Some(name.into()),
            (Event::Label(name), _) => {
                if let Some(caption) = self.caption.and_then(|b| self.out.get_mut(b)).filter(|b| b.label.is_none()) {
                    caption.label = Some(name.into());
                }
            }
            (Event::Begin(env), None) if TABLES.contains(&env) => {
                self.cut(k, k + 1, false);
                self.table = Some(Table { rank: self.tables, row: 0, cell: 0, inner: 0 });
                self.tables += 1;
            }
            (Event::Begin(env), Some(t)) if TABLES.contains(&env) => t.inner += 1,
            (Event::End(env), Some(t)) if TABLES.contains(&env) => {
                if t.inner > 0 {
                    t.inner -= 1;
                } else {
                    self.cut(k, k + 1, false);
                    self.table = None;
                }
            }
            (Event::Cell, Some(t)) => {
                if t.inner == 0 {
                    self.cut(k, k + 1, false);
                    if let Some(t) = self.table.as_mut() {
                        t.cell += 1;
                    }
                }
            }
            (_, Some(_)) | (Event::Cell, None) => {}
            (Event::File, None) => self.cut(k, k + 1, true),
            (Event::Begin(env), None) if LISTS.iter().any(|l| l.0 == env) => {
                self.cut(k, k + 1, false);
                let numbered = LISTS.iter().find(|l| l.0 == env).and_then(|l| l.1);
                self.lists.push(numbered.map(|n| (self.listed, n)));
                (self.listed, self.item) = (self.listed + 1, false);
            }
            (Event::End(env), None) if LISTS.iter().any(|l| l.0 == env) => {
                self.cut(k, k + 1, false);
                self.lists.pop();
                self.item = false;
            }
            (Event::Item(named), None) => {
                self.cut(k, k + 1, false);
                self.item = !named;
            }
            _ => self.cut(k, k + 1, false),
        }
    }
}

pub(super) fn blocks(page: &Page) -> Vec<Block> {
    let tex = page.tex;
    let n = tex.atoms.len();
    let mut c = Cutter { page, out: Vec::new(), from: 0, what: Vec::new(), table: None, tables: 0, follows: false, lists: Vec::new(), listed: 0, item: false, label: None, caption: None };
    for (k, a) in tex.atoms.iter().enumerate() {
        let source = tex.source(a);
        if let Some(last) = k.checked_sub(1).map(|j| &tex.atoms[j]).filter(|_| c.table.is_none()) {
            // Un fichier chargé finit ou commence ; du préambule au corps.
            if last.file != a.file {
                c.cut(k, k, true);
            } else if last.end != a.start && !(c.from..k).any(|j| tex.atoms[j].file != a.file) {
                c.cut(k, k, false);
            }
        }
        match a.kind {
            Kind::Space if is_break(tex, k) => {
                // Dans `\shortstack{…}`, la case continue.
                let inside = |from: usize| (from..k).any(|j| tex.atoms[j].kind == Kind::Open && page.pair[j].is_some_and(|end| end > k));
                let line = source.contains("\\\\");
                match &mut c.table {
                    None => c.cut(k, k + 1, line && !source.contains("\n\n")),
                    Some(t) if line && t.inner == 0 && c.what.is_empty() && !inside(c.from) => {
                        c.cut(k, k + 1, false);
                        if let Some(t) = &mut c.table {
                            (t.row, t.cell) = (t.row + 1, 0);
                        }
                    }
                    Some(_) => {}
                }
            }
            Kind::Math if a.math == Some((a.start, a.end)) => {
                c.cut(k, k, false);
                c.what.push(What::Display);
                c.label = only_label(source);
                c.cut(k + 1, k + 1, false);
                c.what.pop();
            }
            Kind::Open if BLOCKS.contains(&command_name(source)) => {
                // Une légende dans le tableau lui-même (`longtable`).
                c.cut(k, k + 1, false);
                c.what.push(match command_name(source) {
                    "title" => What::Title,
                    "author" | "date" | "affil" => What::Front,
                    "abstract" | "keywords" => What::Text,
                    "caption" | "captionof" | "subcaption" => What::Caption,
                    "part" | "chapter" | "section" => What::Heading(1),
                    "subsection" => What::Heading(2),
                    "subsubsection" => What::Heading(3),
                    _ => What::Heading(4),
                });
            }
            Kind::Close if page.pair[k].is_some_and(|o| BLOCKS.contains(&command_name(tex.source(&tex.atoms[o])))) => {
                c.cut(k, k + 1, false);
                c.what.pop();
            }
            Kind::Silent => events(source).into_iter().for_each(|e| c.event(e, k)),
            _ => {}
        }
    }
    c.cut(n, n, false);
    let mut out = c.out;
    // Le titre du préambule se lit sans sa commande.
    if let Some(first) = out.first_mut().filter(|b| b.what == What::Text)
        && tex.files[tex.atoms[first.atoms.start].file].text[..tex.atoms[first.atoms.start].start].ends_with("\\title{")
    {
        first.what = What::Title;
        let title = first.atoms.clone();
        out.iter_mut().skip(1).take_while(|b| b.follows && b.atoms.start >= title.end).for_each(|b| b.what = What::Title);
    }
    drop_blank_rows(page, &mut out);
    out
}

/// Le titre d'un `\paragraph` s'imprime au début du texte qui le suit. Word
/// l'y met aussi, ou le laisse seul au-dessus : ses mots le disent, sinon
/// l'usage de ce Word. Rend les atomes de ceux qui ouvrent leur paragraphe.
pub(super) fn run_in(page: &Page, blocks: &mut Vec<Block>) -> Vec<Range<usize>> {
    let paras = |b: usize| -> Vec<usize> {
        let here = |k: &Option<usize>| k.is_some_and(|k| blocks[b].atoms.contains(&k));
        page.atom.iter().enumerate().filter(|(u, k)| here(k) && page.doc.units[*u].is_word()).map(|(u, _)| page.doc.para_of(u)).collect()
    };
    let there = |b: usize| -> Option<bool> {
        let title = paras(b);
        let words = blocks[b].atoms.clone().filter(|&k| page.tex.atoms[k].kind == Kind::Word).count();
        let count = |p: usize| title.iter().filter(|q| **q == p).count();
        let para = title.iter().copied().max_by_key(|p| count(*p))?;
        (2 * count(para) >= words).then(|| paras(b + 1).contains(&para))
    };
    let opens = |b: &usize| blocks[*b].what == What::Heading(4) && blocks.get(b + 1).is_some_and(|n| n.what == What::Text && n.item.is_none());
    let seen: Vec<(usize, Option<bool>)> = (0..blocks.len()).filter(opens).map(|b| (b, there(b))).collect();
    let usual = seen.iter().filter(|s| s.1 == Some(true)).count() > seen.iter().filter(|s| s.1 == Some(false)).count();
    let joined: Vec<usize> = seen.into_iter().filter(|s| s.1.unwrap_or(usual)).map(|s| s.0).collect();
    let titles = joined.iter().map(|&b| blocks[b].atoms.clone()).collect();
    for b in joined.into_iter().rev() {
        let text = blocks.remove(b + 1);
        let title = &mut blocks[b];
        *title = Block { atoms: title.atoms.start..text.atoms.end, follows: title.follows, ..text };
    }
    titles
}

/// Est-ce la légende d'un tableau ? D'après ce qui la tient dans le .tex.
pub(super) fn is_of_table(page: &Page, block: &Block) -> Option<bool> {
    let a = &page.tex.atoms[block.atoms.start];
    let before = &page.tex.files[a.file].text[..a.start];
    before.rmatch_indices("\\begin{").find_map(|(k, begin)| {
        let env = before[k + begin.len()..].split('}').next()?;
        let open = !before[k..].contains(&format!("\\end{{{env}}}"));
        (open && (env.contains("figure") || env.contains("table"))).then(|| env.contains("table"))
    })
}

/// L'étiquette d'une équation, si elle n'en a qu'une.
fn only_label(source: &str) -> Option<String> {
    let mut labels = source.split("\\label{").skip(1).filter_map(|rest| rest.split_once('}'));
    let (name, _) = labels.next()?;
    labels.next().is_none().then(|| name.trim().into())
}

/// Une rangée d'une seule cellule vide n'en est pas une : la fin du tableau,
/// la ligne de sa légende.
fn drop_blank_rows(page: &Page, blocks: &mut Vec<Block>) {
    let blank = |b: &Block| b.cell.is_some_and(|c| c[2] == 0) && !b.atoms.clone().any(|k| page.is_sign(k));
    let row = |b: &Block| b.cell.map(|[t, r, _]| (t, r));
    let mut rows: BTreeMap<(usize, usize), bool> = BTreeMap::new();
    for (b, r) in blocks.iter().filter_map(|b| Some((b, row(b)?))) {
        *rows.entry(r).or_insert(true) &= blank(b);
    }
    let gone: Vec<(usize, usize)> = rows.into_iter().filter(|r| r.1).map(|r| r.0).collect();
    blocks.retain(|b| !row(b).is_some_and(|r| gone.contains(&r)));
    for b in blocks.iter_mut() {
        if let Some([t, r, _]) = &mut b.cell {
            *r -= gone.iter().filter(|(table, row)| table == t && row < r).count();
        }
    }
}
