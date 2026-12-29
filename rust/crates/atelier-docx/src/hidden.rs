//! Les entrées cachées d'une liste des figures : un champ `TC` au bout de la
//! légende, qui en donne le titre court (`TC "Figure 2.1⇥Un glacier" \f F \l 5`).
//! C'est ce que lisent les gabarits de thèse (`TOC \f F`) : sans elle, une figure
//! manque à la liste, même après F9.
//!
//! Une légende neuve prend celle de ses voisines, et son titre suit son texte
//! tant qu'il en est le début ; celui que l'auteur a écrit autrement reste le sien.
//! Word ne montre rien de tout cela, et n'en suit rien.

use crate::caption::{Head, Legend, blank};
use crate::caption_edit::{Bit, nearest};
use crate::edit::{Target, target_at};
use crate::field::{Code, fields, quoted};
use crate::model::DocModel;
use crate::walk::{State, plain_rpr};
use crate::xml::{self, escape_text, is_w, w_attr};
use crate::{DOCUMENT, Docx, Result};
use roxmltree::Node;
use std::collections::HashMap;
use std::ops::Range;

/// L'entrée cachée d'une légende.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Entry {
    /// Du run qui l'ouvre à celui qui la ferme.
    pub at: Range<usize>,
    /// Le mot et le numéro : ils répètent ceux de la légende.
    head: Vec<Bit>,
    /// Ce qui sépare le numéro du titre : une tabulation.
    gap: String,
    title: String,
    /// Ses commutateurs : `\f F \l 5`.
    flags: String,
    rpr: String,
    /// Les signets que Word y a mis (`_Toc`) : ils s'y ouvrent, et s'y ferment.
    marks: [String; 2],
}

/// Un champ dans le code de l'entrée.
const INNER: char = '\u{FFFC}';

impl Entry {
    /// Celle du paragraphe `p`, s'il en a une.
    pub(crate) fn read(src: &str, p: Node) -> Option<Entry> {
        let all = fields(p);
        let k = all.iter().position(|f| f.inside.is_none() && !f.struck && f.first == f.last && Code::read(&f.code).name() == "TC")?;
        let f = &all[k];
        let (mut depth, mut said, mut marks): (usize, String, [String; 2]) = Default::default();
        for n in p.descendants().filter(|n| n.is_element() && f.at.start <= n.range().start && n.range().end <= f.at.end) {
            let own = depth == 1 && n.parent().is_some_and(|r| is_w(r, "r"));
            match n.tag_name().name() {
                "fldChar" => match w_attr(n, "fldCharType") {
                    Some("begin") => {
                        said.extend((depth == 1).then_some(INNER));
                        depth += 1;
                    }
                    Some("end") => depth = depth.saturating_sub(1),
                    _ => {}
                },
                "instrText" if own => said.push_str(n.text().unwrap_or_default()),
                "tab" if own => said.push('\t'),
                "noBreakHyphen" if own => said.push('\u{2011}'),
                "bookmarkStart" => marks[0].push_str(&src[n.range()]),
                "bookmarkEnd" => marks[1].push_str(&src[n.range()]),
                _ => {}
            }
        }
        let (text, flags) = unquoted(&said)?;
        // Le numéro : un champ qui répète celui de la légende, ou des chiffres.
        let after = text.rfind(INNER).map(|k| k + INNER.len_utf8()).or_else(|| {
            let head = Head::typed(&text, true)?;
            text.char_indices().map(|(k, _)| k).chain([text.len()]).nth(head.number.end)
        })?;
        // Les champs qu'elle contient, dans l'ordre où elle les cite.
        let mut inner = all.iter().filter(|f| f.inside == Some(k)).map(|f| Bit { text: f.text.clone(), rpr: String::new(), code: Some(f.code.trim().to_string()) });
        let mut head = Vec::new();
        for (i, words) in text[..after].split(INNER).enumerate() {
            head.extend(if i > 0 { inner.next() } else { None });
            head.extend((!words.is_empty()).then(|| Bit { text: words.to_string(), rpr: String::new(), code: None }));
        }
        let rest = &text[after..];
        let title = rest.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '.' | ':' | '–' | '—' | '-'));
        let rpr = p.descendants().find(|n| is_w(*n, "r") && n.range().start == f.at.start).map(|r| plain_rpr(src, r)).unwrap_or_default();
        Some(Entry { at: f.at.clone(), head, gap: rest[..rest.len() - title.len()].to_string(), title: title.to_string(), flags: flags.trim().to_string(), rpr, marks })
    }

    /// Celle d'une légende dont l'en-tête est `head` et qui dit `text`, sur le
    /// modèle de celle-ci.
    pub(crate) fn like(&self, head: Vec<Bit>, text: &str) -> String {
        Entry { title: short(text), head, marks: Default::default(), ..self.clone() }.write()
    }

    /// Ses runs. Tout y est du code, même ce que montrent les champs qu'elle
    /// contient : c'est ainsi que Word l'écrit.
    fn write(&self) -> String {
        let rpr = &self.rpr;
        let mark = |kind: &str| format!("<w:r>{rpr}<w:fldChar w:fldCharType=\"{kind}\"/></w:r>");
        let code = |t: &str| {
            let part = |t: &str| if t.is_empty() { String::new() } else { format!("<w:r>{rpr}<w:instrText xml:space=\"preserve\">{}</w:instrText></w:r>", escape_text(t)) };
            t.split('\t').map(part).collect::<Vec<_>>().join(&format!("<w:r>{rpr}<w:tab/></w:r>"))
        };
        let held = |t: &str| code(&t.replace('\\', "\\\\").replace('"', "\\\""));
        let mut out = mark("begin") + &code(" TC \"") + &self.marks[0];
        for b in &self.head {
            let Some(c) = &b.code else {
                out.push_str(&held(&b.text));
                continue;
            };
            let read = Code::read(c);
            // Elle répète le numéro de sa légende : elle n'en prend pas un de plus.
            let again = if read.name() == "SEQ" { repeated(read.arg(0).unwrap_or("Figure")) } else { c.clone() };
            out.push_str(&[mark("begin"), code(&format!(" {again} ")), mark("separate"), code(&b.text), mark("end")].concat());
        }
        out + &held(&format!("{}{}", self.gap, self.title)) + &self.marks[1] + &code(&format!("\" {} ", self.flags)) + &mark("end")
    }
}

/// Le champ qui répète le dernier numéro de la suite `id`.
fn repeated(id: &str) -> String {
    let id = if id.contains(char::is_whitespace) { quoted(id) } else { id.to_string() };
    format!(r"SEQ {id} \c")
}

/// Ce que `code` tient entre ses premiers guillemets, et ce qui les suit.
fn unquoted(code: &str) -> Option<(String, &str)> {
    let from = code.find('"')? + 1;
    let (mut text, mut held) = (String::new(), false);
    for (k, c) in code[from..].char_indices() {
        match c {
            '\\' if !held => held = true,
            '"' if !held => return Some((text, &code[from + k + 1..])),
            _ => {
                text.push(c);
                held = false;
            }
        }
    }
    None
}

/// Où est l'entrée du paragraphe `p`, si une coupe à la position `at` lui laisse le
/// numéro de sa légende.
pub(crate) fn kept_by(src: &str, p: Node, t: &Target, at: usize) -> Option<Range<usize>> {
    let entry = homes(&src[p.range()]).first().and_then(|_| Entry::read(src, p))?;
    (Head::of(t)?.number.end <= at).then_some(entry.at)
}

/// L'entrée de la légende la plus proche de `home` qui en a une, parmi celles que
/// retient `fits`.
pub(crate) fn model_of(docx: &mut Docx, model: &DocModel, home: usize, fits: &dyn Fn(usize, &Legend) -> bool) -> Result<Option<Entry>> {
    let src = docx.document_xml().to_string();
    if homes(&src).is_empty() {
        return Ok(None);
    }
    let doc = xml::parse(&src)?;
    let paras = crate::walk::paragraphs_in(&doc, &crate::story::Scope::Body);
    let entry = |i: usize| paras.get(i).and_then(|p| Entry::read(&src, p.node));
    Ok(nearest(model, home, &|i, l| fits(i, l) && entry(i).is_some()).and_then(entry))
}

/// Les entrées des légendes de rangs `own` reprennent le mot et le numéro qu'elles
/// ont maintenant. Celle qui a changé de mot passe dans la liste de ses semblables.
pub(crate) fn renew(docx: &mut Docx, own: &[usize]) -> Result<()> {
    let src = docx.document_xml().to_string();
    if homes(&src).is_empty() {
        return Ok(());
    }
    let doc = xml::parse(&src)?;
    let paras = crate::walk::paragraphs_in(&doc, &crate::story::Scope::Body);
    let mut lists: HashMap<String, String> = HashMap::new();
    let mut found = Vec::new();
    for (i, p) in paras.iter().enumerate() {
        let Some(entry) = Entry::read(&src, p.node) else { continue };
        let t = target_at(&src, p.node, &mut State::default());
        let Some(head) = Head::of(&t) else { continue };
        let label = t.text.chars().skip(head.label.start).take(head.label.len()).collect::<String>().to_lowercase();
        if own.contains(&i) {
            found.push((entry, head_of(&t, &head), label));
        } else {
            lists.entry(label).or_insert(entry.flags);
        }
    }
    let mut edits = Vec::new();
    for (entry, head, label) in found {
        let flags = lists.get(&label).cloned().unwrap_or_else(|| entry.flags.clone());
        if flags != entry.flags || !alike(&entry.head, &head) {
            edits.push((entry.at.clone(), Entry { head, flags, ..entry }.write()));
        }
    }
    if !edits.is_empty() {
        docx.set_part(DOCUMENT, xml::splice(&src, edits)?);
    }
    Ok(())
}

/// Le mot et le numéro de la légende `t`, tels que son entrée les répète.
fn head_of(t: &Target, head: &Head) -> Vec<Bit> {
    let text: Vec<char> = t.text.chars().collect();
    let (from, end) = (blank(&text, 0), head.digits.end);
    let mut out: Vec<Bit> = Vec::new();
    for (piece, span) in t.inline.pieces.iter().zip(&t.spans) {
        let Some((a, b)) = span.filter(|(a, b)| a < b && *a < end && *b > from) else { continue };
        let words: String = text[a.max(from)..b.min(end)].iter().collect();
        match (&piece.code, out.last_mut().filter(|b| b.code.is_none())) {
            (Some(code), _) => out.push(Bit { text: words, rpr: String::new(), code: Some(code.trim().to_string()) }),
            (None, Some(last)) => last.text.push_str(&words),
            (None, None) => out.push(Bit::words(&words)),
        }
    }
    out
}

/// Deux en-têtes disent-ils la même chose, à leurs numéros près ?
fn alike(a: &[Bit], b: &[Bit]) -> bool {
    let same = |(a, b): (&Bit, &Bit)| match (&a.code, &b.code) {
        (Some(a), Some(b)) => {
            let (a, b) = (Code::read(a), Code::read(b));
            a.name() == b.name() && a.arg(0).map(str::to_lowercase) == b.arg(0).map(str::to_lowercase)
        }
        (None, None) => a.text == b.text,
        _ => false,
    };
    a.len() == b.len() && a.iter().zip(b).all(same)
}

// ------------------------------------------------------------ le titre

/// Le titre court d'une légende : sa première phrase, sans son point.
fn short(text: &str) -> String {
    let text = plain(text);
    text[..sentence(&text)].trim_end_matches('.').trim_end().to_string()
}

/// Un texte de légende d'une seule ligne, sans ses objets.
fn plain(text: &str) -> String {
    text.replace(['\n', '\t'], " ").replace(INNER, "").trim().to_string()
}

/// Où finit la première phrase, son point compris. Celui de « Fig. » ou de
/// « J. Dupont » n'en est pas un.
fn sentence(text: &str) -> usize {
    const HELD: [&str; 22] = ["fig", "figs", "tab", "eq", "éq", "cf", "al", "env", "ca", "etc", "vs", "no", "vol", "p", "pp", "éd", "ed", "st", "dr", "approx", "resp", "ex"];
    for (k, c) in text.char_indices().filter(|(_, c)| matches!(c, '.' | '!' | '?')) {
        let after = &text[k + c.len_utf8()..];
        let next = after.trim_start().chars().next();
        if next.is_some() && !after.starts_with(char::is_whitespace) {
            continue;
        }
        let word = text[..k].rsplit(|c: char| !c.is_alphanumeric()).next().unwrap_or_default();
        let brief = c == '.' && next.is_some() && (word.chars().count() == 1 && !word.chars().all(|c| c.is_ascii_digit()) || HELD.contains(&word.to_lowercase().as_str()));
        if !brief && !next.is_some_and(char::is_lowercase) {
            return k + c.len_utf8();
        }
    }
    text.len()
}

/// Les titres qu'on tire d'une légende : sa première phrase, ce qui précède ses
/// premiers deux-points, tout ce qu'elle dit.
fn titles(text: &str) -> [String; 3] {
    let whole = plain(text);
    let colon = whole.match_indices(':').find(|(k, _)| whole[k + 1..].starts_with(char::is_whitespace)).map_or(whole.len(), |(k, _)| k);
    [short(text), whole[..colon].trim_end().trim_end_matches('.').to_string(), whole]
}

/// Le titre d'une entrée quand sa légende disait `before`, et dit `after` ; `None` :
/// il n'en était pas tiré, il est à son auteur.
fn followed(title: &str, before: &str, after: &str) -> Option<String> {
    let same = |a: &str| plain(a) == plain(title);
    let k = titles(before).iter().position(|t| same(t))?;
    Some(titles(after)[k].clone())
}

// ------------------------------------------------------------ le suivi

/// Les paragraphes qui ont une entrée cachée : leur identité, et leur XML.
pub(crate) type Seen = Vec<(Option<String>, String)>;

/// Où sont les paragraphes qui ont une entrée cachée.
fn homes(src: &str) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = Vec::new();
    for (at, _) in src.match_indices("TC \"") {
        let Some(open) = src[..at].rfind('<') else { continue };
        let code = src[open..at].starts_with("<w:instrText") && src[..at].ends_with(['>', ' ']);
        if !code || out.last().is_some_and(|r| r.contains(&at)) {
            continue;
        }
        let line = src[..open].rmatch_indices("<w:p").find(|(i, _)| matches!(src.as_bytes().get(i + 4), Some(b' ' | b'>')));
        if let (Some((from, _)), Some(to)) = (line, src[at..].find("</w:p>")) {
            out.push(from..at + to + "</w:p>".len());
        }
    }
    out
}

/// Ce qu'elles sont avant un geste, pour [`follow`]. Vide presque toujours : une
/// recherche simple le dit.
pub(crate) fn seen(docx: &mut Docx) -> Seen {
    let src = docx.document_xml();
    homes(src).into_iter().map(|r| (xml::para_ids(&src[r.clone()]).next(), src[r].to_string())).collect()
}

/// Après un geste, le titre d'une entrée suit le texte de sa légende.
pub(crate) fn follow(docx: &mut Docx, before: &Seen) -> Result<()> {
    if before.is_empty() {
        return Ok(());
    }
    let src = docx.document_xml().to_string();
    let now = homes(&src);
    let Some(open) = src.find("<w:document").and_then(|k| Some(src[k..=k + src[k..].find('>')?].to_string())) else { return Ok(()) };
    let mut edits = Vec::new();
    let ids: Vec<Option<String>> = now.iter().map(|r| xml::para_ids(&src[r.clone()]).next()).collect();
    for (k, r) in now.iter().enumerate() {
        let id = ids[k].clone();
        let same = |(was, _): &&(Option<String>, String)| id.is_some() && *was == id;
        // Une coupe donne une autre identité à la moitié qui garde l'entrée.
        let there = |(was, _): &&(Option<String>, String)| before.len() == now.len() && (was.is_none() || !ids.contains(was));
        let Some((_, was)) = before.iter().find(same).or_else(|| before.get(k).filter(there)) else { continue };
        if *was == src[r.clone()] {
            continue;
        }
        let Some((_, old)) = read(&open, was) else { continue };
        let Some((entry, text)) = read(&open, &src[r.clone()]) else { continue };
        let Some(title) = followed(&entry.title, &old, &text).filter(|t| *t != entry.title) else { continue };
        // Sa place, lue dans un paragraphe à part.
        let place = |at: usize| r.start + at - open.len();
        edits.push((place(entry.at.start)..place(entry.at.end), Entry { title, ..entry }.write()));
    }
    if !edits.is_empty() {
        docx.set_part(DOCUMENT, xml::splice(&src, edits)?);
    }
    Ok(())
}

/// L'entrée du paragraphe `raw`, et ce que dit sa légende.
fn read(open: &str, raw: &str) -> Option<(Entry, String)> {
    let src = xml::under_root(open, raw);
    let doc = xml::parse(&src).ok()?;
    let p = doc.root_element().first_element_child()?;
    let entry = Entry::read(&src, p)?;
    Some((entry, told(&target_at(&src, p, &mut State::default()))?))
}

/// Ce que dit la légende `t`, après son numéro.
fn told(t: &Target) -> Option<String> {
    let head = Head::of(t)?;
    Some(t.text.chars().skip(head.text).collect())
}
