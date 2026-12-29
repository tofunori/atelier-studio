//! Les champs de Word, et les signets où ils mènent : les lire, les écrire,
//! changer ce qu'ils montrent.
//!
//! Un champ a un code (`SEQ Figure \* ARABIC`, `REF _Ref123 \h`,
//! `TOC \o "1-3"`) et ce qu'il montre, écrit en clair dans le fichier : Word ne
//! le recalcule que sur demande. Il s'écrit d'un bloc (`w:fldSimple`) ou en
//! runs (`begin`, le code, `separate`, ce qu'il montre, `end`) ; sous cette
//! forme il court parfois sur plusieurs paragraphes et en contient d'autres
//! (une table des matières : un lien par ligne, et un `PAGEREF` dedans).
//!
//! Dans une équation, Word pose les mêmes bornes dans des `m:r`, et le code du
//! champ dans un `m:t`, comme si c'en était un signe.
//!
//! Ce module ne sait pas ce qu'un champ doit montrer, un numéro ou une page :
//! celui qui l'appelle le lui donne.
//!
//! La lecture d'un code (ses guillemets, ses commutateurs) suit celle de
//! wordcraft (`field_words`, licence MIT).

use crate::edit::next_ids;
use crate::math::is_m;
use crate::story::{Scope, Seats, parse_ref};
use crate::structure::{head_edit, is_idle, is_range_mark};
use crate::walk::{RevKind, content_after_ppr, paragraphs_in};
use crate::xml::{self, W, escape_attr, escape_text, inner_range, is_w, open_tag, w_attr};
use crate::{Docx, Result, err};
use roxmltree::{Node, NodeId};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::ops::Range;

// ---------------------------------------------------------------------------
// Le code
// ---------------------------------------------------------------------------

/// Le code d'un champ, lu mot à mot : son nom, ce qu'il vise, ses commutateurs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Code(Vec<(String, bool)>);

/// Un commutateur (`\h`, `\*`), et non un mot entre guillemets qui y ressemble.
fn is_switch((word, quoted): &(String, bool)) -> bool {
    !quoted && word.starts_with('\\')
}

impl Code {
    pub(crate) fn read(code: &str) -> Code {
        let mut out = Vec::new();
        for (word, quoted) in words(code) {
            if quoted {
                out.push((word, true));
                continue;
            }
            // Word lit aussi les commutateurs collés à leur valeur ou au mot
            // d'avant : `\*MERGEFORMAT`, `_Ref12\h`, `\h\z`.
            let mut rest = word.as_str();
            while !rest.is_empty() {
                let switch = rest.starts_with('\\');
                let n = if switch { rest.chars().take(2).map(char::len_utf8).sum() } else { rest.find('\\').unwrap_or(rest.len()) };
                out.push((if switch { rest[..n].to_lowercase() } else { rest[..n].to_string() }, false));
                rest = &rest[n..];
            }
        }
        if let Some((name, _)) = out.first_mut() {
            *name = name.to_uppercase();
        }
        Code(out)
    }

    /// `SEQ`, `REF`, `TOC`… en capitales ; vide si le code l'est.
    pub(crate) fn name(&self) -> &str {
        self.0.first().map_or("", |(w, _)| w)
    }

    /// Le `k`-ième mot après son nom, devant ses commutateurs : `Figure` pour
    /// `SEQ Figure \* ARABIC`, `_Ref123` pour `REF _Ref123 \h`.
    pub(crate) fn arg(&self, k: usize) -> Option<&str> {
        self.0.iter().skip(1).take_while(|w| !is_switch(w)).nth(k).map(|(w, _)| w.as_str())
    }

    pub(crate) fn has(&self, switch: &str) -> bool {
        self.0.iter().any(|w| is_switch(w) && w.0 == switch)
    }

    /// Ce que valent les commutateurs `switch`, dans l'ordre : `roman` puis
    /// `MERGEFORMAT` pour `\* roman \* MERGEFORMAT`.
    pub(crate) fn values<'a>(&'a self, switch: &'a str) -> impl Iterator<Item = &'a str> {
        self.0.windows(2).filter(move |w| is_switch(&w[0]) && w[0].0 == switch && !is_switch(&w[1])).map(|w| w[1].0.as_str())
    }

    /// Ce que vaut le commutateur `switch` : `1-3` pour `\o "1-3"`.
    pub(crate) fn value<'a>(&'a self, switch: &'a str) -> Option<&'a str> {
        self.values(switch).next()
    }
}

/// Les mots du code d'un champ, et s'ils étaient entre guillemets (une barre
/// oblique inverse y protège le caractère suivant).
pub(crate) fn words(code: &str) -> Vec<(String, bool)> {
    let mut out = Vec::new();
    let mut chars = code.chars().peekable();
    while let Some(c) = chars.next() {
        if c.is_whitespace() {
            continue;
        }
        let mut word = String::new();
        let quoted = c == '"';
        if quoted {
            while let Some(c) = chars.next() {
                match c {
                    '"' => break,
                    '\\' => word.extend(chars.next()),
                    _ => word.push(c),
                }
            }
        } else {
            word.push(c);
            while let Some(c) = chars.next_if(|c| !c.is_whitespace() && *c != '"') {
                word.push(c);
            }
        }
        out.push((word, quoted));
    }
    out
}

/// `text` entre guillemets, tel que [`words`] le relit.
pub(crate) fn quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

// ---------------------------------------------------------------------------
// Lire
// ---------------------------------------------------------------------------

/// Un champ, là où il est écrit.
#[derive(Clone, Debug)]
pub(crate) struct Field<'a, 'i> {
    /// Son code tel quel ([`Code::read`] le découpe), sans celui des champs
    /// qu'il contient.
    pub code: String,
    /// Le texte qu'il montre, celui des champs qu'il contient compris, sans ce
    /// qui est barré.
    pub text: String,
    /// Du run qui l'ouvre à celui qui le ferme ; tout le `w:fldSimple`.
    pub at: Range<usize>,
    /// La place de ce qu'il montre, au ras de ses bornes. `None` : jamais
    /// calculé.
    pub shown: Option<Range<usize>>,
    /// Les paragraphes où il commence et où il finit.
    pub first: Node<'a, 'i>,
    pub last: Node<'a, 'i>,
    /// Le rang du champ qui le contient.
    pub inside: Option<usize>,
    /// Supprimé en suivi.
    pub struck: bool,
    /// Verrouillé : Word ne le recalcule jamais.
    pub locked: bool,
    /// Dans la copie de secours d'un dessin (`mc:Fallback`), que Word tient
    /// pareille à l'autre : à écrire comme elle, à ne compter qu'une fois.
    pub spare: bool,
    /// Ce qu'il montre fait partie du code d'un autre (le numéro d'une entrée
    /// cachée, `TC "Figure {SEQ Figure \c}"`) : Word l'y écrit comme du code.
    pub coded: bool,
    /// Les éléments qui l'ouvrent, le séparent et le ferment ; `w:fldSimple`
    /// fait les trois.
    open: Node<'a, 'i>,
    separate: Option<Node<'a, 'i>>,
    shut: Node<'a, 'i>,
    /// Les textes vivants qu'il montre.
    texts: Vec<Node<'a, 'i>>,
}

/// Les champs sous `root` (une partie, un paragraphe…), dans l'ordre où ils
/// s'ouvrent. Celui que rien ne ferme n'en est pas un.
pub(crate) fn fields<'a, 'i>(root: Node<'a, 'i>) -> Vec<Field<'a, 'i>> {
    let mut r = Reader { out: Vec::new(), open: Vec::new() };
    r.read(root, false, false);
    let whole: Vec<bool> = r.out.iter().map(|f| f.at.end > 0).collect();
    let rank: Vec<usize> = whole.iter().scan(0, |n, w| Some(std::mem::replace(n, *n + usize::from(*w)))).collect();
    let parents: Vec<Option<usize>> = r.out.iter().map(|f| f.inside).collect();
    let mut out: Vec<Field> = r.out.into_iter().filter(|f| f.at.end > 0).collect();
    for f in &mut out {
        while let Some(k) = f.inside.filter(|k| !whole[*k]) {
            f.inside = parents[k];
        }
        f.inside = f.inside.map(|k| rank[k]);
    }
    out
}

/// Un champ ouvert : son rang, et si l'on est dans ce qu'il montre.
struct Opened {
    field: usize,
    told: bool,
}

struct Reader<'a, 'i> {
    out: Vec<Field<'a, 'i>>,
    open: Vec<Opened>,
}

impl<'a, 'i> Reader<'a, 'i> {
    /// `struck` : dans un passage supprimé ; `spare` : dans une copie de secours.
    fn read(&mut self, n: Node<'a, 'i>, struck: bool, spare: bool) {
        for c in n.children().filter(Node::is_element) {
            let name = c.tag_name().name();
            if is_m(c, "t") {
                self.sign(c, struck);
                continue;
            }
            if c.tag_name().namespace() != Some(W) {
                self.read(c, struck, spare || name == "Fallback");
                continue;
            }
            match name {
                // Les taquets de tabulation d'un paragraphe s'appellent aussi `w:tab`.
                "pPr" | "rPr" | "sectPr" | "tblPr" | "tblGrid" | "trPr" | "tcPr" => {}
                "fldChar" => self.mark(c, struck, spare),
                "fldSimple" => {
                    let k = self.begin(c, struck, spare);
                    self.out[k].code = w_attr(c, "instr").unwrap_or_default().to_string();
                    self.out[k].shown = inner_range(c);
                    self.apart(c, struck, spare, Some(Opened { field: k, told: true }));
                    self.out[k].at = c.range();
                }
                // Un champ ne sort pas de sa note ni de sa zone de texte.
                "footnote" | "endnote" | "comment" | "txbxContent" => self.apart(c, struck, spare, None),
                // Du code, ou ce que montre un champ dans le code d'un autre.
                "instrText" | "delInstrText" => {
                    if !self.coded(c) && self.open.iter().any(|o| !o.told) {
                        self.tell(c, c.text().unwrap_or_default(), struck);
                    }
                }
                _ => match said(c) {
                    Some(text) => self.tell(c, text, struck),
                    None => self.read(c, struck || RevKind::of(c).is_some_and(RevKind::removes), spare),
                },
            }
        }
    }

    /// `n` écrit le code du dernier champ ouvert, s'il en est encore là.
    fn coded(&mut self, n: Node) -> bool {
        let Some(o) = self.open.last().filter(|o| !o.told) else { return false };
        self.out[o.field].code.push_str(n.text().unwrap_or_default());
        true
    }

    /// Des signes d'une équation : un code, ou ce qu'un champ montre.
    fn sign(&mut self, n: Node<'a, 'i>, struck: bool) {
        if !self.coded(n) {
            self.tell(n, n.text().unwrap_or_default(), struck);
        }
    }

    /// Lit `n` à part : les champs ouverts autour n'y courent pas, et ceux
    /// qu'il ouvre n'en sortent pas.
    fn apart(&mut self, n: Node<'a, 'i>, struck: bool, spare: bool, within: Option<Opened>) {
        let around = std::mem::replace(&mut self.open, within.into_iter().collect());
        self.read(n, struck, spare);
        self.open = around;
    }

    fn begin(&mut self, n: Node<'a, 'i>, struck: bool, spare: bool) -> usize {
        let p = paragraph(n);
        self.out.push(Field {
            code: String::new(),
            text: String::new(),
            at: 0..0,
            shown: None,
            first: p,
            last: p,
            inside: self.open.last().map(|o| o.field),
            struck,
            locked: matches!(w_attr(n, "fldLock"), Some("1" | "true" | "on")),
            spare,
            coded: self.open.iter().any(|o| !o.told),
            open: n,
            separate: None,
            shut: n,
            texts: Vec::new(),
        });
        self.out.len() - 1
    }

    fn mark(&mut self, n: Node<'a, 'i>, struck: bool, spare: bool) {
        let kind = w_attr(n, "fldCharType");
        if kind == Some("begin") {
            let field = self.begin(n, struck, spare);
            self.open.push(Opened { field, told: false });
            return;
        }
        // La fin d'un champ ouvert autour d'un `w:fldSimple` ne le ferme pas.
        let Some(o) = self.open.last_mut().filter(|o| is_w(self.out[o.field].open, "fldChar")) else { return };
        let f = &mut self.out[o.field];
        match kind {
            Some("separate") if !o.told => {
                o.told = true;
                f.separate = Some(n);
            }
            Some("end") => {
                f.at = run_of(f.open).range().start..run_of(n).range().end;
                f.shown = f.separate.map(|s| after(s)..before(n));
                f.last = paragraph(n);
                f.shut = n;
                self.open.pop();
            }
            _ => {}
        }
    }

    /// `n` écrit `text` : c'est ce que montrent les champs ouverts, jusqu'à
    /// celui dont il ferait partie du code.
    fn tell(&mut self, n: Node<'a, 'i>, text: &str, struck: bool) {
        for o in self.open.iter().rev().take_while(|o| o.told) {
            let f = &mut self.out[o.field];
            if !struck {
                f.texts.push(n);
            }
            if !struck || f.struck {
                f.text.push_str(text);
            }
        }
    }
}

/// Ce qui s'ouvre et se ferme dans une suite d'éléments lus dans l'ordre : le code
/// d'un champ n'est pas du texte, même écrit avec les signes d'une équation.
#[derive(Clone, Default)]
pub(crate) struct Codes(Vec<bool>);

impl Codes {
    /// `n` est-il dans un code ?
    pub(crate) fn hide(&mut self, n: Node) -> bool {
        if is_w(n, "fldChar") {
            match w_attr(n, "fldCharType") {
                Some("begin") => self.0.push(true),
                Some("separate") => {
                    self.0.pop();
                    self.0.push(false);
                }
                _ => {
                    self.0.pop();
                }
            }
        }
        self.0.contains(&true)
    }
}

/// Le texte que porte un élément d'un run.
pub(crate) fn said<'a>(n: Node<'a, '_>) -> Option<&'a str> {
    match n.tag_name().name() {
        "t" | "delText" => Some(n.text().unwrap_or_default()),
        "tab" | "ptab" => Some("\t"),
        "br" | "cr" => Some("\n"),
        "noBreakHyphen" => Some("\u{2011}"),
        "softHyphen" => Some(""),
        _ => None,
    }
}

fn run_of<'a, 'i>(n: Node<'a, 'i>) -> Node<'a, 'i> {
    let up = n.parent();
    // Word 365 note un suivi dans le signe d'une équation, et non autour.
    let up = up.filter(|r| RevKind::of(*r).is_some()).map_or(up, |r| r.parent().filter(|r| is_m(*r, "r")));
    up.filter(|r| is_w(*r, "r") || is_m(*r, "r")).unwrap_or(n)
}

fn paragraph<'a, 'i>(n: Node<'a, 'i>) -> Node<'a, 'i> {
    n.ancestors().find(|a| is_w(*a, "p")).unwrap_or(n)
}

/// Au ras de `n`, juste après lui : hors de son run s'il le termine.
fn after(n: Node) -> usize {
    if n.next_sibling_element().is_none() { run_of(n).range().end } else { n.range().end }
}

/// Au ras de `n`, juste avant lui : hors de son run s'il le commence.
fn before(n: Node) -> usize {
    if leads(n) { run_of(n).range().start } else { n.range().start }
}

/// `n` est-il le premier de son run, après ses propriétés ?
fn leads(n: Node) -> bool {
    n.prev_sibling_element().is_none_or(is_look)
}

/// Les propriétés d'un run, ou d'un signe.
fn is_look(n: Node) -> bool {
    is_w(n, "rPr") || is_m(n, "rPr")
}

// ---------------------------------------------------------------------------
// Écrire
// ---------------------------------------------------------------------------

/// Un run de texte, dans la mise en forme `rpr` (`<w:rPr>…</w:rPr>`, ou rien).
pub(crate) fn run(text: &str, rpr: &str) -> String {
    format!("<w:r>{rpr}{}</w:r>", content(text))
}

/// Un champ : son code, et ce qu'il montre, des runs déjà écrits ([`run`], un
/// lien, d'autres champs).
pub(crate) fn write(code: &str, shown: &str, rpr: &str) -> String {
    format!("{}{shown}{}", open(code, rpr), close(rpr))
}

/// Le début d'un champ, jusqu'à ce qu'il montre : [`close`] le ferme, dans le
/// même paragraphe ou plus loin.
pub(crate) fn open(code: &str, rpr: &str) -> String {
    format!(
        "<w:r>{rpr}<w:fldChar w:fldCharType=\"begin\"/></w:r><w:r>{rpr}<w:instrText xml:space=\"preserve\"> {} </w:instrText></w:r><w:r>{rpr}{SEPARATE}</w:r>",
        escape_text(code.trim())
    )
}

pub(crate) fn close(rpr: &str) -> String {
    format!("<w:r>{rpr}<w:fldChar w:fldCharType=\"end\"/></w:r>")
}

const SEPARATE: &str = "<w:fldChar w:fldCharType=\"separate\"/>";

/// Un champ dans une équation, tel que Word l'écrit : son code est un signe comme
/// les autres. `look` : les propriétés de ses signes.
pub(crate) fn write_math(code: &str, text: &str, look: &str) -> String {
    let mark = |kind: &str| format!("<w:fldChar w:fldCharType=\"{kind}\"/>");
    let parts = [mark("begin"), signs(&format!(" {} ", code.trim())), SEPARATE.into(), signs(text), mark("end")];
    parts.map(|inside| format!("<m:r>{look}{inside}</m:r>")).concat()
}

/// Des signes d'une équation.
pub(crate) fn signs(text: &str) -> String {
    format!("<m:t xml:space=\"preserve\">{}</m:t>", escape_text(text))
}

/// Le texte d'un run : ses tabulations et ses traits d'union insécables
/// s'écrivent à part, comme Word le fait.
fn content(text: &str) -> String {
    let plain = |t: &str| if t.is_empty() { String::new() } else { format!("<w:t xml:space=\"preserve\">{}</w:t>", escape_text(t)) };
    let words = |t: &str| t.split('\u{2011}').map(plain).collect::<Vec<_>>().join("<w:noBreakHyphen/>");
    text.split('\t').map(words).collect::<Vec<_>>().join("<w:tab/>")
}

/// Les retouches qui font montrer `text` au champ `f` de la partie `src`, sans
/// suivi, comme Word qui le recalcule. Le texte prend l'allure de ce que le
/// champ montrait, ou celle de son code s'il ne montrait rien.
pub(crate) fn show(src: &str, f: &Field, text: &str) -> Vec<(Range<usize>, String)> {
    let (head, rest) = match f.texts.split_first() {
        Some((first, rest)) if !text.is_empty() => (vec![(first.range(), if is_m(*first, "t") { signs(text) } else { shown_in(f, text) })], rest),
        None if !text.is_empty() => return vec![told(src, f, text)],
        _ => (Vec::new(), &f.texts[..]),
    };
    // Le reste s'en va, avec les runs et les suivis qui ne portaient rien
    // d'autre.
    let mut gone: HashSet<NodeId> = HashSet::new();
    let mut out: Vec<Node> = Vec::new();
    for text in rest {
        let mut n = *text;
        gone.insert(n.id());
        while let Some(up) = n.parent().filter(|p| is_m(*p, "r") || ["r", "ins", "moveTo"].iter().any(|k| is_w(*p, k)))
            && up.children().filter(Node::is_element).all(|c| gone.contains(&c.id()) || is_look(c) || is_w(c, "lastRenderedPageBreak"))
        {
            gone.insert(up.id());
            n = up;
        }
        out.push(n);
    }
    let kept = out.iter().filter(|n| !n.ancestors().skip(1).any(|a| gone.contains(&a.id())));
    kept.map(|n| (n.range(), String::new())).chain(head).collect()
}

/// `text` tel que `f` l'écrit : du texte, ou du code s'il est dans celui d'un autre.
fn shown_in(f: &Field, text: &str) -> String {
    if f.coded { format!("<w:instrText xml:space=\"preserve\">{}</w:instrText>", escape_text(text)) } else { content(text) }
}

/// La retouche qui donne un premier texte à un champ qui n'en montrait pas.
fn told(src: &str, f: &Field, text: &str) -> (Range<usize>, String) {
    let simple = is_w(f.open, "fldSimple");
    let model = if simple { f.open.children().find(|c| is_w(*c, "r")) } else { Some(run_of(f.separate.unwrap_or(f.open))) };
    let look = Look::of(src, model);
    let said = if look.math { signs(text) } else { shown_in(f, text) };
    if simple {
        return match inner_range(f.open) {
            Some(r) => (r.end..r.end, look.run(&said)),
            None => (f.open.range(), format!("{}{}</w:fldSimple>", open_tag(src, f.open), look.run(&said))),
        };
    }
    let at = before(f.shut);
    let own = leads(f.shut);
    let sign = match (f.separate, own) {
        (Some(_), _) => String::new(),
        (None, true) => look.run(SEPARATE),
        (None, false) => SEPARATE.to_string(),
    };
    (at..at, format!("{sign}{}", if own { look.run(&said) } else { said }))
}

/// L'allure d'un run, ou d'un signe d'équation, sans ses suivis.
struct Look {
    math: bool,
    props: String,
}

impl Look {
    fn of(src: &str, model: Option<Node>) -> Look {
        let math = model.is_some_and(|r| is_m(r, "r"));
        let own = |pr: Node| {
            let kept: String = pr.children().filter(|c| c.is_element() && RevKind::of(*c).is_none() && !is_w(*c, "rPrChange")).map(|c| &src[c.range()]).collect();
            let tag = if is_m(pr, "rPr") { "m:rPr" } else { "w:rPr" };
            if kept.is_empty() { kept } else { format!("<{tag}>{kept}</{tag}>") }
        };
        Look { math, props: model.into_iter().flat_map(|r| r.children()).filter(|c| is_look(*c)).map(own).collect() }
    }

    fn run(&self, inside: &str) -> String {
        let tag = if self.math { "m:r" } else { "w:r" };
        format!("<{tag}>{}{inside}</{tag}>", self.props)
    }
}

// ---------------------------------------------------------------------------
// Les signets
// ---------------------------------------------------------------------------

/// Un signet : son nom, et les éléments qui l'ouvrent et le ferment.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Bookmark<'a, 'i> {
    pub name: &'a str,
    pub start: Node<'a, 'i>,
    pub end: Node<'a, 'i>,
}

impl Bookmark<'_, '_> {
    /// Le texte qu'il entoure, sans ce qui est barré : ce que montre un `REF`.
    pub(crate) fn text(&self) -> String {
        let doc = self.start.document();
        let struck = |n: &Node| n.ancestors().any(|a| RevKind::of(a).is_some_and(RevKind::removes));
        let mut codes = Codes::default();
        (self.start.id().get()..self.end.id().get())
            .filter_map(|k| doc.get_node(NodeId::new(k)))
            .filter_map(|n| match n.parent() {
                _ if codes.hide(n) => None,
                _ if is_m(n, "t") => n.text(),
                Some(r) if is_w(r, "r") && n.tag_name().namespace() == Some(W) => said(n),
                _ => None,
            }.filter(|_| !struck(&n)))
            .collect()
    }
}

/// Les signets sous `root`, dans l'ordre où ils s'ouvrent. Celui que rien ne
/// ferme n'en est pas un.
pub(crate) fn bookmarks<'a, 'i>(root: Node<'a, 'i>) -> Vec<Bookmark<'a, 'i>> {
    let mut out: Vec<(Node, Option<Node>)> = Vec::new();
    let mut open: HashMap<&str, usize> = HashMap::new();
    for n in root.descendants() {
        let Some(id) = w_attr(n, "id") else { continue };
        if is_w(n, "bookmarkStart") {
            open.insert(id, out.len());
            out.push((n, None));
        } else if is_w(n, "bookmarkEnd")
            && let Some(k) = open.remove(id)
        {
            out[k].1 = Some(n);
        }
    }
    out.into_iter().filter_map(|(start, end)| Some(Bookmark { name: w_attr(start, "name")?, start, end: end? })).collect()
}

/// Le signet `kind` (`_Toc`, `_Ref`…) qui s'ouvre en tête du paragraphe `p`, ou
/// juste avant lui : Word en pose aussi entre deux paragraphes.
pub(crate) fn opening<'a>(p: Node<'a, '_>, kind: &str) -> Option<&'a str> {
    let name = |n: Node<'a, '_>| w_attr(n, "name").filter(|v| is_w(n, "bookmarkStart") && v.starts_with(kind));
    let idle = |n: &Node| is_range_mark(*n) || is_w(*n, "r") && n.children().filter(Node::is_element).all(is_idle);
    if let Some(v) = p.children().filter(|c| c.is_element() && !is_w(*c, "pPr")).take_while(idle).find_map(name) {
        return Some(v);
    }
    let mut shut = HashSet::new();
    for n in p.prev_siblings().skip(1).filter(Node::is_element).take_while(|n| is_range_mark(*n)) {
        if is_w(n, "bookmarkEnd") {
            shut.insert(w_attr(n, "id"));
        } else if let Some(v) = name(n)
            && !shut.contains(&w_attr(n, "id"))
        {
            return Some(v);
        }
    }
    None
}

/// `n` noms de signets neufs, comme Word les fait (`_Toc` ou `_Ref`, puis neuf
/// chiffres). Les mêmes au rejeu du geste : `seed` les décide.
pub(crate) fn fresh_names(docx: &mut Docx, kind: &str, seed: &str, n: usize) -> Result<Vec<String>> {
    // Word ne distingue pas les majuscules d'un nom de signet.
    let mut taken: HashSet<String> = HashSet::new();
    for part in docx.numbered_parts() {
        let src = docx.part(&part)?.unwrap_or_default();
        for tag in src.split("<w:bookmarkStart").skip(1) {
            let tag = &tag[..tag.find('>').unwrap_or(tag.len())];
            taken.extend(tag.split_once("w:name=\"").and_then(|(_, v)| v.split('"').next()).map(str::to_lowercase));
        }
    }
    let names = (0u64..).map(|salt| {
        let h = Sha256::digest(format!("{kind}{seed}{salt}").as_bytes());
        format!("{kind}{}", 100_000_000 + u32::from_be_bytes([h[0], h[1], h[2], h[3]]) % 900_000_000)
    });
    Ok(names.filter(|v| taken.insert(v.to_lowercase())).take(n).collect())
}

/// Le signet `kind` de chacun des `paragraphs` : celui qui s'ouvre déjà en
/// tête du paragraphe, sinon un neuf autour de tout ce qu'il contient. Le
/// document n'est relu et récrit qu'une fois par partie.
pub(crate) fn landing(docx: &mut Docx, paragraphs: &[String], kind: &str, seed: &str) -> Result<Vec<String>> {
    let mut names = vec![String::new(); paragraphs.len()];
    let refs = paragraphs.iter().map(|p| parse_ref(p)).collect::<Result<Vec<_>>>()?;
    let mut parts: Vec<&str> = refs.iter().map(|r| r.part.as_str()).collect();
    parts.sort_unstable();
    parts.dedup();
    for part in parts {
        let src = docx.part(part)?.unwrap_or_default();
        let doc = xml::parse(&src)?;
        xml::require_w_prefix(&doc)?;
        // Les paragraphes de chaque histoire de la partie, lus une fois.
        let mut read: Vec<(&Scope, Vec<_>, Seats)> = Vec::new();
        let mut bare: Vec<(Node, Vec<usize>)> = Vec::new();
        for (k, r) in refs.iter().enumerate().filter(|(_, r)| r.part == part) {
            let at = match read.iter().position(|(s, ..)| **s == r.scope) {
                Some(at) => at,
                None => {
                    read.push((&r.scope, paragraphs_in(&doc, &r.scope), Seats::default()));
                    read.len() - 1
                }
            };
            let (_, paras, seats) = &mut read[at];
            let Some(p) = seats.find(paras, &r.local).map(|i| paras[i].node) else {
                return err(format!("paragraphe {} introuvable", paragraphs[k]));
            };
            match opening(p, kind) {
                Some(name) => names[k] = name.to_string(),
                None => match bare.iter_mut().find(|(n, _)| *n == p) {
                    Some((_, wanted)) => wanted.push(k),
                    None => bare.push((p, vec![k])),
                },
            }
        }
        if bare.is_empty() {
            continue;
        }
        let ids = next_ids(docx, bare.len() as u32)?;
        let fresh = fresh_names(docx, kind, seed, bare.len())?;
        let mut edits = Vec::new();
        for (((p, wanted), id), name) in bare.iter().zip(ids).zip(fresh) {
            let start = format!("<w:bookmarkStart w:id=\"{id}\" w:name=\"{}\"/>", escape_attr(&name));
            let end = format!("<w:bookmarkEnd w:id=\"{id}\"/>");
            match content_after_ppr(*p) {
                Some(r) => edits.extend([(r.start..r.start, start), (r.end..r.end, end)]),
                None => edits.push(head_edit(&src, *p, start + &end)),
            }
            wanted.iter().for_each(|k| names[*k] = name.clone());
        }
        docx.set_part(part, xml::splice(&src, edits)?);
    }
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::check::problems;
    use crate::xml::{parse, w_child};
    use crate::DOCUMENT;

    const NS: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math""#;

    fn body(inner: &str) -> String {
        format!("<w:document {NS}><w:body>{inner}</w:body></w:document>")
    }

    /// Un document neuf dont le corps est `inner`.
    fn docx(inner: &str) -> Docx {
        let mut d = Docx::from_bytes(crate::new::create(crate::new::Template::Article).unwrap()).unwrap();
        let src = d.document_xml().to_string();
        let (a, b) = (src.find("<w:body>").unwrap() + 8, src.find("<w:sectPr").unwrap());
        d.set_part(DOCUMENT, format!("{}{inner}{}", &src[..a], &src[b..]));
        d
    }

    /// Ce que montre le seul champ de `src` une fois qu'il doit montrer `text`,
    /// et le XML obtenu.
    fn shown(inner: &str, text: &str) -> (String, String) {
        let src = body(inner);
        let edits = show(&src, &fields(parse(&src).unwrap().root())[0], text);
        let out = xml::splice(&src, edits).unwrap();
        let doc = parse(&out).unwrap();
        let read = fields(doc.root());
        assert_eq!(read.len(), 1, "{out}");
        let b = xml::inner_range(doc.root_element().first_child().unwrap()).unwrap();
        (read[0].text.clone(), out[b].to_string())
    }

    #[test]
    fn un_code_se_lit_mot_a_mot() {
        let c = Code::read(r" SEQ Figure \* ARABIC \* MERGEFORMAT ");
        assert_eq!((c.name(), c.arg(0), c.arg(1)), ("SEQ", Some("Figure"), None));
        assert_eq!(c.values(r"\*").collect::<Vec<_>>(), ["ARABIC", "MERGEFORMAT"]);
        assert!(!c.has(r"\h") && c.value(r"\s").is_none());

        // Collés, en minuscules ou entre guillemets : Word lit la même chose.
        let c = Code::read(r#"toc \o"1-3"\H\z \t "Titre 1;1;Annexe;2" \*MERGEFORMAT"#);
        assert_eq!((c.name(), c.value(r"\o"), c.value(r"\t")), ("TOC", Some("1-3"), Some("Titre 1;1;Annexe;2")));
        assert!(c.has(r"\h") && c.has(r"\z") && c.value(r"\h").is_none());
        assert_eq!(c.value(r"\*"), Some("MERGEFORMAT"));
        let c = Code::read(r"REF _Ref12\h");
        assert_eq!((c.arg(0), c.has(r"\h")), (Some("_Ref12"), true));

        // Un mot entre guillemets n'est jamais un commutateur.
        let c = Code::read(&format!(r"SEQ {} \h", quoted(r#"a \h "b""#)));
        assert_eq!(c.arg(0), Some(r#"a \h "b""#));
        assert_eq!(Code::read("  ").name(), "");
    }

    #[test]
    fn un_champ_ecrit_se_relit_pareil() {
        let page = |mark: &str, n: &str| write(&format!(r"PAGEREF {mark} \h"), &run(n, ""), "");
        let line = |mark: &str, title: &str, n: &str| format!(r#"<w:hyperlink w:anchor="{mark}" w:history="1">{}{}</w:hyperlink>"#, run(&format!("{title}\t"), ""), page(mark, n));
        // Une table des matières comme Word l'écrit : elle court sur trois paragraphes.
        let src = body(&format!(
            "<w:p><w:pPr><w:tabs><w:tab w:val=\"right\" w:pos=\"9000\"/></w:tabs></w:pPr>{}{}</w:p><w:p>{}</w:p><w:p>{}</w:p><w:p><w:r><w:t>Après</w:t></w:r></w:p>",
            open(r#"TOC \o "1-3" \h \z \u"#, ""),
            line("_Toc1", "Introduction", "1"),
            line("_Toc2", "Glace & neige", "12"),
            close(""),
        ));
        let doc = parse(&src).unwrap();
        let all = fields(doc.root());
        assert_eq!(all.iter().map(|f| f.code.trim()).collect::<Vec<_>>(), [r#"TOC \o "1-3" \h \z \u"#, r"PAGEREF _Toc1 \h", r"PAGEREF _Toc2 \h"]);
        assert_eq!(all[0].text, "Introduction\t1Glace & neige\t12");
        assert_eq!((all[1].text.as_str(), all[2].text.as_str()), ("1", "12"));
        assert_eq!(all.iter().map(|f| f.inside).collect::<Vec<_>>(), [None, Some(0), Some(0)]);
        let paras: Vec<Node> = doc.descendants().filter(|n| is_w(*n, "p")).collect();
        assert_eq!((all[0].first, all[0].last, all[2].first), (paras[0], paras[2], paras[1]));
        // Ses bornes sont au ras des runs, sans rien couper.
        assert!(src[all[0].at.clone()].starts_with("<w:r><w:fldChar") && src[..all[0].at.end].ends_with("</w:r>"));
        assert!(src[all[0].shown.clone().unwrap()].starts_with("<w:hyperlink") && src[all[0].shown.clone().unwrap()].ends_with("<w:p>"));
        assert_eq!(&src[all[1].shown.clone().unwrap()], run("1", ""));
    }

    #[test]
    fn ce_qui_n_est_pas_un_champ_entier_ne_compte_pas() {
        let seq = |n: &str| write(r"SEQ Figure \* ARABIC", &run(n, ""), "");
        // Ouvert et jamais fermé : ce qu'il contient reste, sans parent.
        let src = body(&format!("<w:p>{}{}</w:p><w:p>{}</w:p>", open("TOC", ""), seq("1"), seq("2")));
        let doc = parse(&src).unwrap();
        let all = fields(doc.root());
        assert_eq!(all.iter().map(|f| (f.text.as_str(), f.inside)).collect::<Vec<_>>(), [("1", None), ("2", None)]);
        // Une fin sans début ne ferme rien.
        let src = body(&format!("<w:p>{}{}</w:p>", close(""), seq("3")));
        assert_eq!(fields(parse(&src).unwrap().root()).len(), 1);
    }

    #[test]
    fn une_zone_de_texte_a_ses_champs_et_sa_copie() {
        let cap = |n: &str| format!("<w:txbxContent><w:p>{}{}</w:p></w:txbxContent>", run("Figure ", ""), write("SEQ Figure", &run(n, ""), ""));
        let src = body(&format!(
            "<w:p>{}<w:r><mc:AlternateContent><mc:Choice Requires=\"wps\">{}</mc:Choice><mc:Fallback>{}</mc:Fallback></mc:AlternateContent></w:r>{}{}</w:p>",
            open("REF _Ref1", ""),
            cap("1"),
            cap("1"),
            run("Figure 2", ""),
            close(""),
        ));
        let doc = parse(&src).unwrap();
        let all = fields(doc.root());
        assert_eq!(all.iter().map(|f| (f.text.as_str(), f.inside, f.spare)).collect::<Vec<_>>(), [("Figure 2", None, false), ("1", None, false), ("1", None, true)]);
    }

    #[test]
    fn un_champ_supprime_le_dit() {
        let del = |s: &str| format!("<w:del w:id=\"1\" w:author=\"A\" w:date=\"2026-01-01T00:00:00Z\">{}</w:del>", s.replace("w:t>", "w:delText>").replace("<w:t ", "<w:delText ").replace("instrText", "delInstrText"));
        let src = body(&format!("<w:p>{}{}</w:p>", del(&write("SEQ Figure", &run("1", ""), "")), write("SEQ Figure", &run("2", ""), "")));
        let doc = parse(&src).unwrap();
        let all = fields(doc.root());
        assert_eq!(all.iter().map(|f| (f.code.trim(), f.text.as_str(), f.struck)).collect::<Vec<_>>(), [("SEQ Figure", "1", true), ("SEQ Figure", "2", false)]);
        // Mis à jour en suivi par Word : l'ancien numéro barré, le neuf ajouté.
        let ins = format!("<w:ins w:id=\"2\" w:author=\"A\" w:date=\"2026-01-01T00:00:00Z\">{}</w:ins>", run("2", ""));
        let field = write("SEQ Figure", &format!("{}{ins}", del(&run("1", ""))), "");
        let (text, out) = shown(&format!("<w:p>{field}</w:p>"), "3");
        assert_eq!(text, "3");
        assert!(out.contains("<w:delText xml:space=\"preserve\">1</w:delText>") && out.contains(&ins.replace(">2<", ">3<")), "{out}");
    }

    #[test]
    fn le_texte_change_garde_son_allure() {
        let b = "<w:rPr><w:b/></w:rPr>";
        // Dans le premier morceau ; les autres, vides, s'en vont.
        let old = format!("{}<w:ins w:id=\"1\" w:author=\"A\">{}{}</w:ins>", run("Figure", b), run("\u{2011}", ""), run("1", b));
        let (text, out) = shown(&format!("<w:p>{}</w:p>", write(r"REF _Ref1 \h", &old, "")), "Figure\u{2011}12");
        assert_eq!(text, "Figure\u{2011}12");
        assert!(out.contains("<w:r><w:rPr><w:b/></w:rPr><w:t xml:space=\"preserve\">Figure</w:t><w:noBreakHyphen/><w:t xml:space=\"preserve\">12</w:t></w:r>"), "{out}");
        assert!(!out.contains("<w:ins "), "un suivi vide reste : {out}");
        // Plus rien à montrer : les bornes restent, le champ aussi.
        let (text, out) = shown(&format!("<w:p>{}</w:p>", write("SEQ Figure", &run("1", b), "")), "");
        assert_eq!((text.as_str(), out.matches("<w:r>").count()), ("", 4));
    }

    #[test]
    fn un_champ_jamais_calcule_prend_son_premier_texte() {
        let i = "<w:rPr><w:i/></w:rPr>";
        let mark = |k: &str| format!("<w:fldChar w:fldCharType=\"{k}\"/>");
        let code = "<w:instrText> SEQ Figure </w:instrText>";
        let bare = format!("<w:r>{i}{}</w:r><w:r>{i}{code}</w:r><w:r>{i}{}</w:r>", mark("begin"), mark("end"));
        let one = format!("<w:r>{i}{}{code}{}</w:r>", mark("begin"), mark("end"));
        let hollow = write("SEQ Figure", "", i);
        let within = format!("<w:r>{i}{}{code}{}{}</w:r>", mark("begin"), mark("separate"), mark("end"));
        for (what, field) in [("sans séparateur", bare), ("d'un seul run", one), ("vide", hollow), ("vide, d'un seul run", within)] {
            let (text, out) = shown(&format!("<w:p>{field}</w:p>"), "7");
            assert_eq!((text.as_str(), out.matches("separate").count()), ("7", 1), "{what} : {out}");
            let doc = body(&out);
            let doc = parse(&doc).unwrap();
            let t = doc.descendants().find(|n| is_w(*n, "t")).unwrap();
            assert!(w_child(t.parent().unwrap(), "rPr").is_some_and(|r| w_child(r, "i").is_some()), "{what} : {out}");
        }
        for simple in [r#"<w:fldSimple w:instr=" SEQ Figure "/>"#, r#"<w:fldSimple w:instr=" SEQ Figure "></w:fldSimple>"#, r#"<w:fldSimple w:instr=" SEQ Figure "><w:r><w:rPr><w:i/></w:rPr></w:r></w:fldSimple>"#] {
            let (text, out) = shown(&format!("<w:p>{simple}</w:p>"), "7");
            assert_eq!(text, "7", "{out}");
        }
        let (text, _) = shown(&format!("<w:p><w:fldSimple w:instr=\"SEQ Figure\">{}</w:fldSimple></w:p>", run("1", "")), "2");
        assert_eq!(text, "2");
    }

    /// Le numéro d'une équation : Word en écrit le code comme un signe de plus.
    #[test]
    fn un_champ_dans_une_equation() {
        let look = r#"<m:rPr><m:sty m:val="p"/></m:rPr><w:rPr><w:sz w:val="22"/></w:rPr>"#;
        let line = |field: &str| format!("<w:p><m:oMath><m:r><m:t>a#</m:t></m:r><m:d><m:e><w:bookmarkStart w:id=\"1\" w:name=\"_Ref1\"/>{field}<w:bookmarkEnd w:id=\"1\"/></m:e></m:d></m:oMath></w:p>");
        let field = |n: &str| write_math(r"SEQ Equation \* ARABIC", n, look);
        let src = body(&line(&field("3")));
        let doc = parse(&src).unwrap();
        let all = fields(doc.root());
        assert_eq!((all[0].code.trim(), all[0].text.as_str()), (r"SEQ Equation \* ARABIC", "3"));
        assert_eq!(src[all[0].at.clone()], field("3"));
        assert_eq!(bookmarks(doc.root())[0].text(), "3");
        // Seul le numéro change.
        assert_eq!(shown(&line(&field("3")), "12"), ("12".into(), line(&field("12"))));
        // D'autres écrivent le code comme partout ailleurs.
        let usual = field("3").replacen("<m:t xml:space=\"preserve\"> SEQ Equation \\* ARABIC </m:t>", "<w:instrText>SEQ Equation</w:instrText>", 1);
        assert_eq!(shown(&line(&usual), "4"), ("4".into(), line(&usual.replace(">3<", ">4<"))));
        // Jamais calculé, il prend l'allure de ses bornes ; un morceau de trop s'en va.
        let three = format!("<m:r>{look}{}</m:r>", signs("3"));
        assert_eq!(shown(&line(&field("3").replace(&three, "")), "5"), ("5".into(), line(&field("5"))));
        assert_eq!(shown(&line(&field("3").replace(&three, &three.repeat(2))), "6"), ("6".into(), line(&field("6"))));
        // Word 365 note un suivi dans le signe : le numéro ajouté reste un ajout.
        let tracked = field("3").replace("</w:rPr>", "</w:rPr><w:ins w:id=\"9\" w:author=\"A\">").replace("</m:r>", "</w:ins></m:r>");
        assert_eq!(shown(&line(&tracked), "7"), ("7".into(), line(&tracked.replace(">3<", ">7<"))));
    }

    #[test]
    fn un_signet_dit_ce_qu_il_entoure() {
        let src = body(&format!(
            "<w:p><w:bookmarkStart w:id=\"1\" w:name=\"_Ref1\"/><w:bookmarkStart w:id=\"3\" w:name=\"perdu\"/>{}{}<w:bookmarkEnd w:id=\"1\"/>{}</w:p>",
            run("Figure ", ""),
            write(r"SEQ Figure \* ARABIC", &run("4", ""), ""),
            run(". La glace", ""),
        ));
        let doc = parse(&src).unwrap();
        let all = bookmarks(doc.root());
        assert_eq!(all.iter().map(|b| (b.name, b.text())).collect::<Vec<_>>(), [("_Ref1", "Figure 4".to_string())]);
    }

    #[test]
    fn un_titre_garde_son_signet_ou_en_recoit_un() {
        let p = |inner: &str| format!("<w:p>{inner}</w:p>");
        let start = |id: u32, name: &str| format!("<w:bookmarkStart w:id=\"{id}\" w:name=\"{name}\"/>");
        let end = |id: u32| format!("<w:bookmarkEnd w:id=\"{id}\"/>");
        let mut d = docx(
            &[
                p(&format!("{}{}{}{}{}", start(7, "_GoBack"), end(7), start(8, "_Toc100000001"), run("Introduction", ""), end(8))),
                // Celui-ci s'ouvre entre deux paragraphes, et l'autre s'y referme.
                start(9, "_Toc100000002"),
                end(9),
                start(10, "_Toc100000003"),
                p(&format!("<w:pPr><w:keepNext/></w:pPr>{}", run("Méthode", ""))),
                end(10),
                // Il s'ouvre ici au milieu : il mène ailleurs.
                p(&format!("{}{}{}{}", run("Résultats", ""), start(11, "_Toc100000004"), run(" et données", ""), end(11))),
                p(""),
                "<w:p/>".into(),
                "<w:p><w:pPr><w:keepNext/></w:pPr></w:p>".into(),
            ]
            .concat(),
        );
        let refs: Vec<String> = ["p0", "p1", "p2", "p3", "p4", "p5", "p2"].map(String::from).to_vec();
        let before = problems(&mut d).unwrap();
        let mut again = d.clone();
        let names = landing(&mut d, &refs, "_Toc", "geste").unwrap();
        assert_eq!((names[0].as_str(), names[1].as_str()), ("_Toc100000001", "_Toc100000003"));
        assert_eq!(names[2], names[6]);
        assert!(names[2..6].iter().all(|n| n.len() == 13 && n.starts_with("_Toc")), "{names:?}");
        assert_eq!(names.iter().collect::<HashSet<_>>().len(), 6);
        // Chacun entoure son paragraphe, et le fichier reste sans défaut.
        let src = d.document_xml().to_string();
        let doc = parse(&src).unwrap();
        let marks = bookmarks(doc.root());
        let of = |n: &str| marks.iter().find(|b| b.name == n).map(|b| b.text());
        assert_eq!(names[..6].iter().map(|n| of(n).unwrap()).collect::<Vec<_>>(), ["Introduction", "Méthode", "Résultats et données", "", "", ""]);
        assert_eq!(problems(&mut d).unwrap(), before);
        // Une seconde fois, rien ne bouge ; rejoué, le geste donne les mêmes.
        assert_eq!(landing(&mut d, &refs, "_Toc", "autre").unwrap(), names);
        assert_eq!(d.document_xml(), src);
        assert_eq!(landing(&mut again, &refs, "_Toc", "geste").unwrap(), names);
        assert_eq!(again.document_xml(), src);
        assert!(landing(&mut d, &["p99".into()], "_Toc", "geste").is_err());
    }

    #[test]
    fn un_nom_de_signet_ne_sert_jamais_deux_fois() {
        let mut d = docx("<w:p/>");
        let first = fresh_names(&mut d, "_Ref", "geste", 3).unwrap();
        // Word ne distingue pas les majuscules : le premier nom est pris.
        let mut d = docx(&format!("<w:p><w:bookmarkStart w:id=\"1\" w:name=\"{}\"/><w:bookmarkEnd w:id=\"1\"/></w:p>", first[0].to_uppercase()));
        assert_eq!(fresh_names(&mut d, "_Ref", "geste", 2).unwrap(), first[1..]);
    }
}
