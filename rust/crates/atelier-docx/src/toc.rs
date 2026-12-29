//! La table des matières, et les listes des figures et des tableaux : une ligne par
//! titre ou par légende, des points de suite, et sa page.
//!
//! C'est un champ `TOC` de Word, que Word sait donc mettre à jour lui aussi. Chaque
//! ligne est un lien vers le signet `_Toc` de son titre, et sa page un `PAGEREF`.
//!
//! La nôtre (étiquetée [`TAG`]) se tient à jour toute seule : le geste qui change un
//! titre refait aussitôt ses lignes, hors suivi, et le même ⌘Z défait les deux. Une
//! table reçue de Word ne change que si on le demande. Les pages viennent de la page
//! affichée ([`turn_pages`]) : ce module n'en sait rien.
//!
//! Ce qu'une table retient et comment elle l'écrit suit wordcraft
//! (`references/toc.rs`, licence MIT) : les titres dans l'ordre du document, cellules
//! comprises, ceux que leur niveau de plan ajoute ou retire, leur numéro de liste mais
//! jamais une puce, leurs tabulations et sauts de ligne devenus des espaces, et un
//! taquet pour le titre quand son numéro n'a plus la place.

use crate::caption::{self, Kind};
use crate::edit::fresh_para_ids;
use crate::erase::needs_stand_in;
use crate::field::{Code, Codes, Field, bookmarks, close, fields, landing, open, opening, run, said};
use crate::format::{Child, PPR_ORDER, RPR_ORDER, merge, ordered, set};
use crate::layout::{Look, Styles, on, page_of, tabs_of};
use crate::lists::{NumPr, Numbers};
use crate::model::Sheet;
use crate::objects::{new_style, style_id};
use crate::recount::counts;
use crate::sections;
use crate::story::{Scope, local_index, parse_ref};
use crate::edit::END;
use crate::structure::{has_section, is_range_mark, mark_struck, open_at};
use crate::typed::{self, Automated};
use crate::walk::{ParaRef, RevKind, content_after_ppr, paragraphs_in};
use crate::xml::{self, W, escape_attr, is_w, open_tag, w_attr, w_child};
use crate::{DOCUMENT, Docx, NUMBERING, Result, Signature, err};
use roxmltree::{Document, Node, NodeId};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::ops::Range;

/// Ce qui dit qu'une table est la nôtre (`w:sdtPr/w:tag`).
const TAG: &str = "atelier-toc";
/// Les niveaux d'une table neuve, comme chez Word.
const LEVELS: u8 = 3;
/// Entre le plus large numéro d'un niveau et ses titres, en points.
const GAP: f32 = 6.0;

/// Ce que dresse une table.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Of {
    #[default]
    Contents,
    Figure,
    Table,
    /// Des équations, des cartes : une liste que le panneau n'offre pas.
    Other,
}

/// Une table du corps, telle que la lit le panneau ([`crate::model::Para::toc`]).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Toc {
    pub of: Of,
    /// Le dernier niveau de titre qu'elle montre.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub levels: Option<u8>,
    /// Elle suit les titres d'elle-même.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub ours: bool,
    /// Réglée comme seul Word sait la suivre.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub word: bool,
}

// ---------------------------------------------------------------------------
// Lire les tables
// ---------------------------------------------------------------------------

/// Une table, là où elle est écrite. Les rangs sont ceux des paragraphes du corps.
struct Found<'a, 'i> {
    code: Code,
    field: Field<'a, 'i>,
    /// Ses lignes, sans le paragraphe qui ne fait que fermer le champ.
    lines: Range<usize>,
    /// Tout ce qu'elle couvre, son titre compris.
    whole: Range<usize>,
    /// Le contrôle de contenu qui la tient.
    home: Option<Node<'a, 'i>>,
    ours: bool,
}

impl Found<'_, '_> {
    fn of(&self) -> Of {
        match self.code.value(r"\c").map(caption::kind_of) {
            Some(Some(Kind::Figure)) => Of::Figure,
            Some(Some(Kind::Table)) => Of::Table,
            Some(_) => Of::Other,
            None => Of::Contents,
        }
    }

    /// Ses réglages sont-ils de ceux qu'on ne sait pas suivre : un passage du
    /// document, des champs `TC`, un autre séparateur ?
    fn beyond_us(&self) -> bool {
        self.field.locked || [r"\b", r"\f", r"\l", r"\s", r"\a", r"\p"].iter().any(|s| self.code.has(s))
    }

    fn told(&self) -> Toc {
        let of = self.of();
        Toc { of, levels: (of == Of::Contents).then(|| levels(&self.code).1), ours: self.ours, word: self.beyond_us() }
    }
}

/// Le premier et le dernier niveau de titre que demande `code`.
fn levels(code: &Code) -> (u8, u8) {
    let Some(asked) = code.value(r"\o") else { return (1, 9) };
    let mut ends = asked.split('-').map(|v| v.trim().parse::<u8>().unwrap_or(9).clamp(1, 9));
    let first = ends.next().unwrap_or(1);
    (first, ends.next().unwrap_or(first).max(first))
}

/// Les tables du corps, dans l'ordre.
fn tables<'a, 'i>(paras: &[ParaRef<'a, 'i>], all: &[Field<'a, 'i>], sheet: &Sheet) -> Vec<Found<'a, 'i>> {
    let ranks: HashMap<NodeId, usize> = paras.iter().enumerate().map(|(k, p)| (p.node.id(), k)).collect();
    let mut out: Vec<Found> = Vec::new();
    for f in all.iter().filter(|f| f.inside.is_none() && !f.struck && !f.spare && f.shown.is_some()) {
        let code = Code::read(&f.code);
        let (Some(first), Some(last)) = (ranks.get(&f.first.id()).copied(), ranks.get(&f.last.id()).copied()) else { continue };
        if code.name() != "TOC" || last < first {
            continue;
        }
        // Word ferme le champ dans un paragraphe à part, qui ne montre rien.
        let shows = |n: Node| n.range().start < f.at.end && n.tag_name().namespace() == Some(W) && said(n).is_some_and(|t| !t.is_empty());
        let shut = last > first && !paras[last].node.descendants().any(shows);
        let home = f.first.ancestors().find(|a| is_w(*a, "sdt") && gallery(*a));
        let held = |k: usize| home.is_some_and(|h| paras[k].node.ancestors().any(|a| a == h));
        let titled = |k: usize| style_name(paras[k].node, sheet).is_some_and(|n| n == "toc heading");
        let from = match home {
            Some(_) => (0..first).rev().take_while(|k| held(*k)).last().unwrap_or(first),
            None if first > 0 && titled(first - 1) => first - 1,
            None => first,
        };
        let to = (last + 1..paras.len()).take_while(|k| held(*k)).last().unwrap_or(last);
        let ours = home.is_some_and(|h| w_child(h, "sdtPr").and_then(|p| w_child(p, "tag")).and_then(|t| w_attr(t, "val")) == Some(TAG));
        out.push(Found { code, field: f.clone(), lines: first..last + usize::from(!shut), whole: from..to + 1, home, ours });
    }
    out
}

/// Ce contrôle de contenu tient-il une table des matières ?
fn gallery(sdt: Node) -> bool {
    let Some(pr) = w_child(sdt, "sdtPr") else { return false };
    let part = pr.children().filter(|n| is_w(*n, "docPartObj") || is_w(*n, "docPartList")).find_map(|n| w_child(n, "docPartGallery")).and_then(|n| w_attr(n, "val"));
    part == Some("Table of Contents") || w_child(pr, "tag").and_then(|t| w_attr(t, "val")) == Some(TAG)
}

/// Les tables du corps pour le panneau, et celle où est chaque paragraphe.
pub(crate) fn read(src: &str, doc: &Document, sheet: &Sheet) -> (Vec<Toc>, HashMap<usize, usize>) {
    if !src.contains("TOC") {
        return Default::default();
    }
    let paras = paragraphs_in(doc, &Scope::Body);
    let found = tables(&paras, &fields(doc.root()), sheet);
    let seats = found.iter().enumerate().flat_map(|(k, t)| t.whole.clone().map(move |p| (p, k))).collect();
    (found.iter().map(Found::told).collect(), seats)
}

fn style_of<'a>(p: Node<'a, '_>) -> Option<&'a str> {
    w_child(w_child(p, "pPr")?, "pStyle").and_then(|n| w_attr(n, "val"))
}

fn style_name<'s>(p: Node, sheet: &'s Sheet) -> Option<&'s str> {
    sheet.styles().name_of(style_of(p)?)
}

// ---------------------------------------------------------------------------
// Ce qu'elle doit dire
// ---------------------------------------------------------------------------

/// Un bout de titre, avec ce qu'il garde de son allure : l'italique d'un nom
/// d'espèce, l'indice de CO₂.
#[derive(Clone, Debug, PartialEq)]
struct Piece {
    text: String,
    look: Vec<Child>,
}

/// Une ligne à écrire.
#[derive(Clone, Debug)]
struct Entry {
    /// Le rang de son titre.
    at: usize,
    level: u8,
    /// Son numéro et ce qui le sépare du titre : « 2.1 », suivi d'une tabulation.
    number: String,
    said: Vec<Piece>,
}

impl Entry {
    fn numbered(&self) -> bool {
        self.number.ends_with('\t')
    }
}

/// Les titres que retient la table, dans l'ordre du document.
fn headings(doc: &Document, ranks: &HashMap<NodeId, usize>, skip: &[Range<usize>], code: &Code, sheet: &Sheet) -> Vec<Entry> {
    let (first, last) = levels(code);
    let outlined = code.has(r"\u");
    let headed = code.has(r"\o") || !outlined && !code.has(r"\t");
    // `\t "Annexe;1;Sous-annexe;2"`, avec le séparateur de liste du pays.
    let words: Vec<&str> = code.value(r"\t").map(|v| v.split([';', ',']).map(str::trim).collect()).unwrap_or_default();
    let named: HashMap<String, u8> = words.chunks(2).filter_map(|c| Some((c[0].to_lowercase(), c.get(1)?.parse::<u8>().ok()?.clamp(1, 9)))).collect();
    let mut numbers = Numbers::default();
    let mut out = Vec::new();
    for p in doc.descendants().filter(|n| is_w(*n, "p")) {
        let num = numbers.next(sheet.styles(), p);
        let Some(at) = ranks.get(&p.id()).copied().filter(|k| !skip.iter().any(|s| s.contains(k)) && !mark_struck(p)) else { continue };
        let name = style_name(p, sheet).unwrap_or_default();
        if name.starts_with("toc ") {
            continue;
        }
        let direct = w_child(p, "pPr").and_then(|n| w_child(n, "outlineLvl")).and_then(|o| w_attr(o, "val")).and_then(|v| v.parse::<u8>().ok());
        let by_name = || named.get(name).or_else(|| named.get(&style_of(p)?.to_lowercase())).copied();
        let by_plan = || direct.filter(|v| outlined && *v < 9).map(|v| v + 1);
        // Le niveau 10 du plan, « Corps de texte », retire un titre de la table.
        let hidden = outlined && direct == Some(9);
        let by_style = || style_of(p).filter(|_| headed && !hidden).and_then(|s| sheet.level_of_style(s)).filter(|l| *l >= first);
        let Some(level) = by_name().or_else(|| by_plan().or_else(by_style).filter(|l| *l <= last && *l > 0)) else { continue };
        let said = tidy(pieces(p, 0..usize::MAX, sheet));
        if said.is_empty() {
            continue;
        }
        let number = num.filter(|n| !n.bullet && !n.label.trim().is_empty()).map(|n| match n.suffix {
            None => format!("{}\t", n.label.trim()),
            Some("space") => format!("{} ", n.label.trim()),
            Some(_) => n.label.trim().to_string(),
        });
        out.push(Entry { at, level, number: number.unwrap_or_default(), said });
    }
    out
}

/// Les légendes de la suite `series` (`Figure`), dans l'ordre du document.
fn captions(ranks: &HashMap<NodeId, usize>, skip: &[Range<usize>], all: &[Field], series: &str, sheet: &Sheet) -> Vec<Entry> {
    let codes: Vec<Code> = all.iter().map(|f| Code::read(&f.code)).collect();
    let mut out: Vec<Entry> = Vec::new();
    for (k, f) in all.iter().enumerate() {
        let ours = codes[k].name() == "SEQ" && codes[k].arg(0).is_some_and(|s| s.eq_ignore_ascii_case(series)) && counts(all, &codes, k);
        let Some(at) = ranks.get(&f.first.id()).copied().filter(|at| ours && !skip.iter().any(|s| s.contains(at))) else { continue };
        if out.last().is_some_and(|e| e.at == at) {
            continue;
        }
        let said = tidy(pieces(f.first, 0..usize::MAX, sheet));
        if !said.is_empty() {
            out.push(Entry { at, level: 1, number: String::new(), said });
        }
    }
    out
}

/// Le texte vivant du paragraphe `p` entre deux positions du fichier, par allure.
fn pieces(p: Node, within: Range<usize>, sheet: &Sheet) -> Vec<Piece> {
    let mut codes = Codes::default();
    let mut out: Vec<Piece> = Vec::new();
    for n in p.descendants().filter(Node::is_element) {
        if codes.hide(n) || !within.contains(&n.range().start) {
            continue;
        }
        let math = n.tag_name().name() == "t" && n.tag_name().namespace() == Some(xml::M);
        let text = if math { n.text() } else if n.tag_name().namespace() == Some(W) && n.parent().is_some_and(|r| is_w(r, "r")) { said(n) } else { None };
        let Some(text) = text.filter(|t| !t.is_empty()) else { continue };
        let up = || n.ancestors().skip(1).take_while(|a| *a != p);
        if up().any(|a| is_w(a, "txbxContent") || is_w(a, "p") || RevKind::of(a).is_some_and(RevKind::removes)) {
            continue;
        }
        let look = n.parent().and_then(|r| w_child(r, "rPr")).map(|r| kept(r, sheet)).unwrap_or_default();
        match out.last_mut().filter(|l| l.look == look) {
            Some(l) => l.text.push_str(text),
            None => out.push(Piece { text: text.to_string(), look }),
        }
    }
    out
}

/// Ce qu'une ligne garde de l'allure d'un titre.
fn kept(rpr: Node, sheet: &Sheet) -> Vec<Child> {
    let mut out = Vec::new();
    let named = || w_child(rpr, "rStyle").and_then(|s| w_attr(s, "val")).filter(|s| !sheet.styles().is_link(s)).and_then(|s| sheet.styles().character(s).i);
    if on(w_child(rpr, "i")).or_else(named) == Some(true) {
        out.push(("i".into(), "<w:i/>".into(), true));
        out.push(("iCs".into(), "<w:iCs/>".into(), true));
    }
    if let Some(v) = w_child(rpr, "vertAlign").and_then(|n| w_attr(n, "val")).filter(|v| *v == "superscript" || *v == "subscript") {
        out.push(("vertAlign".into(), format!("<w:vertAlign w:val=\"{v}\"/>"), true));
    }
    out
}

/// Un titre sur une seule ligne, sans blancs autour.
fn tidy(mut all: Vec<Piece>) -> Vec<Piece> {
    for p in &mut all {
        p.text = p.text.replace(['\t', '\n'], " ");
    }
    while let Some(p) = all.first_mut() {
        p.text = p.text.trim_start().to_string();
        if !p.text.is_empty() {
            break;
        }
        all.remove(0);
    }
    while let Some(p) = all.last_mut() {
        p.text = p.text.trim_end().to_string();
        if !p.text.is_empty() {
            break;
        }
        all.pop();
    }
    all
}

// ---------------------------------------------------------------------------
// Ses lignes
// ---------------------------------------------------------------------------

/// Une ligne déjà écrite, modèle des suivantes.
struct Line<'a, 'i> {
    p: Node<'a, 'i>,
    level: u8,
    numbered: bool,
    /// Le signet de son titre.
    mark: Option<String>,
    said: Vec<Piece>,
    page: String,
    /// L'allure du titre, puis celle de la page.
    title: String,
    tail: String,
}

impl<'a, 'i> Line<'a, 'i> {
    fn read(src: &str, p: Node<'a, 'i>, table: &Found, all: &[Field], sheet: &Sheet) -> Line<'a, 'i> {
        let within = |r: &Range<usize>| p.range().start <= r.start && r.end <= p.range().end;
        let page = all.iter().filter(|f| within(&f.at) && Code::read(&f.code).name() == "PAGEREF").next_back();
        let from = table.field.shown.as_ref().map_or(0, |s| s.start);
        let mut said = pieces(p, from..page.map_or(table.field.at.end, |f| f.at.start), sheet);
        let mut text = page.map(|f| f.text.clone()).unwrap_or_default();
        // Sans champ, la page est ce qui suit la dernière tabulation.
        if let Some(l) = said.last_mut().filter(|l| l.text.contains('\t')) {
            let at = l.text.rfind('\t').unwrap_or_default();
            if page.is_none() {
                text = l.text[at + 1..].to_string();
            }
            l.text.truncate(at);
        }
        said.retain(|s| !s.text.is_empty());
        let runs: Vec<Node> = p.descendants().filter(|n| is_w(*n, "r") && n.range().start >= from).collect();
        let written = |r: &&Node| r.children().any(|c| is_w(c, "t"));
        let numbered = said.iter().any(|s| s.text.contains('\t'));
        let tab = |r: &Node| r.children().any(|c| is_w(c, "tab"));
        // Le titre vient après la tabulation de son numéro.
        let after = if numbered { runs.iter().position(tab).unwrap_or(0) } else { 0 };
        let title = runs[after.min(runs.len())..].iter().filter(written).find(|r| !numbered || !tab(r)).or_else(|| runs.iter().find(|r| written(r)));
        let tail = page.and_then(|f| runs.iter().find(|r| r.range().start >= f.at.start)).or_else(|| runs.iter().rfind(|r| tab(r)));
        let name = style_name(p, sheet).unwrap_or_default();
        Line {
            p,
            level: name.strip_prefix("toc ").and_then(|v| v.trim().parse().ok()).unwrap_or(1),
            numbered,
            mark: page.and_then(|f| Code::read(&f.code).arg(0).map(str::to_string)).or_else(|| p.descendants().find(|n| is_w(*n, "hyperlink")).and_then(|h| w_attr(h, "anchor")).map(str::to_string)),
            said,
            page: text.trim().to_string(),
            title: title.map(|r| plain(src, *r)).unwrap_or_default(),
            tail: tail.map(|r| plain(src, *r)).unwrap_or_default(),
        }
    }
}

/// L'allure d'un run, sans ses suivis ni ce qu'il doit à son titre.
fn plain(src: &str, r: Node) -> String {
    let own = |c: &Node| c.is_element() && RevKind::of(*c).is_none() && !["i", "iCs", "vertAlign", "rPrChange"].iter().any(|k| is_w(*c, k));
    let kids: String = w_child(r, "rPr").into_iter().flat_map(|n| n.children()).filter(own).map(|c| &src[c.range()]).collect();
    if kids.is_empty() { kids } else { format!("<w:rPr>{kids}</w:rPr>") }
}

/// Le texte d'une ligne avant sa page, dans l'allure `rpr`.
fn write_said(said: &[Piece], rpr: &str) -> String {
    let inner = rpr.strip_prefix("<w:rPr>").and_then(|v| v.strip_suffix("</w:rPr>")).unwrap_or_default();
    let one = |p: &Piece| {
        if p.look.is_empty() {
            return run(&p.text, rpr);
        }
        // L'ordre des propriétés compte pour Word : celles du run restent devant,
        // et l'indice, le dernier des siens, derrière.
        let (sub, slant): (Vec<_>, Vec<_>) = p.look.iter().cloned().partition(|c| c.0 == "vertAlign");
        let at = after_faces(inner);
        run(&p.text, &format!("<w:rPr>{}{}{}{}</w:rPr>", &inner[..at], ordered(slant, RPR_ORDER), &inner[at..], ordered(sub, RPR_ORDER)))
    };
    said.iter().map(one).collect()
}

/// Où finissent, dans `inner`, les propriétés qui viennent avant l'italique.
fn after_faces(inner: &str) -> usize {
    let mut at = 0;
    while let Some(tag) = ["<w:rStyle ", "<w:rFonts ", "<w:b/>", "<w:b ", "<w:bCs/>", "<w:bCs "].iter().find(|t| inner[at..].starts_with(**t)) {
        let Some(end) = inner[at + tag.len() - 1..].find('>') else { break };
        at += tag.len() - 1 + end + 1;
    }
    at
}

/// Ce que mesure à peu près `number` dans un corps de `size` points : le moteur n'a
/// pas les polices, et l'on préfère un peu trop.
fn width(number: &str, size: f32) -> f32 {
    let em = |c: char| match c {
        '.' | ',' | ' ' | ':' | '(' | ')' | '-' | 'I' | 'i' | 'l' => 0.34,
        '0'..='9' | 'a'..='z' => 0.56,
        _ => 0.78,
    };
    number.trim_end().chars().map(em).sum::<f32>() * size
}

/// Ce qui règle les lignes d'un niveau.
struct Ruler<'s> {
    styles: &'s Styles,
    /// La largeur de la colonne, en points.
    column: f32,
    /// Le plus large numéro de chaque niveau.
    widest: HashMap<u8, f32>,
    ours: bool,
}

impl Ruler<'_> {
    /// Les propriétés d'une ligne de ce niveau, d'après celles d'une autre.
    fn ppr(&self, src: &str, model: Option<Node>, own: bool, style: Option<&str>, level: u8, numbered: bool) -> String {
        let ppr = model.and_then(|p| w_child(p, "pPr"));
        let look = match model {
            Some(p) => self.styles.paragraph(p),
            None => self.styles.received(style, NumPr::default(), None),
        };
        // Le saut de section et les suivis restent à la ligne qui les porte.
        let kids = ppr.into_iter().flat_map(|n| n.children()).filter(|c| c.is_element() && (own || !["sectPr", "pPrChange", "rPr"].iter().any(|k| is_w(*c, k))));
        let mut kids: Vec<Child> = kids.map(|c| (c.tag_name().name().to_string(), src[c.range()].to_string(), c.tag_name().namespace() == Some(W))).collect();
        if ppr.is_none()
            && let Some(s) = style
        {
            kids.push(("pStyle".into(), format!("<w:pStyle w:val=\"{}\"/>", escape_attr(s)), true));
        }
        if own && self.fits(&look, level, numbered) {
            return ppr.map(|n| src[n.range()].to_string()).unwrap_or_default();
        }
        let direct = ppr.map(tabs_of).unwrap_or_default();
        self.rule(&mut kids, &look, &direct, style, level, numbered);
        let inner = ordered(kids, PPR_ORDER);
        if inner.is_empty() { inner } else { format!("<w:pPr>{inner}</w:pPr>") }
    }

    /// Où finit le numéro le plus large du niveau.
    fn end(&self, look: &Look, level: u8) -> f32 {
        look.left.unwrap_or(0.0) + look.first.unwrap_or(0.0) + self.widest.get(&level).copied().unwrap_or(0.0)
    }

    /// Le titre part-il d'un taquet, et la page va-t-elle au bout de la colonne ?
    fn fits(&self, look: &Look, level: u8, numbered: bool) -> bool {
        let right = look.tabs.iter().rfind(|t| t.align == Some("right"));
        let page = right.is_some_and(|t| !self.ours || (t.pos - self.column).abs() < 0.6);
        let before = |t: &crate::layout::Tab| t.align != Some("right") && t.align != Some("bar") && t.pos < self.column - 0.6;
        let end = self.end(look, level);
        let title = match numbered {
            true => look.tabs.iter().any(|t| before(t) && t.pos > end) || look.first.unwrap_or(0.0) < 0.0 && look.left.unwrap_or(0.0) > end,
            // Un taquet pour le numéro arrêterait la page d'un titre court.
            false => !look.tabs.iter().any(before),
        };
        page && title
    }

    /// Pose les taquets qui manquent : le titre au ras du plus large numéro, la page
    /// au bout de la colonne.
    fn rule(&self, kids: &mut Vec<Child>, look: &Look, direct: &[(f32, Option<crate::layout::Tab>)], style: Option<&str>, level: u8, numbered: bool) {
        let received = self.styles.received(style, NumPr::default(), None);
        let leader = look.tabs.iter().rfind(|t| t.align == Some("right")).map_or(Some("dot"), |t| t.leader);
        let place = if self.ours || leader.is_none() || !look.tabs.iter().any(|t| t.align == Some("right")) { self.column } else { look.tabs.iter().rfind(|t| t.align == Some("right")).map_or(self.column, |t| t.pos) };
        let mut stops: Vec<(f32, String)> = Vec::new();
        let start = look.left.unwrap_or(0.0) + look.first.unwrap_or(0.0);
        let room = self.widest.get(&level).copied().unwrap_or(0.0) + GAP;
        let lefts = |t: &&(f32, Option<crate::layout::Tab>)| t.1.as_ref().is_some_and(|t| t.align != Some("right"));
        if numbered {
            let end = self.end(look, level);
            let known = look.tabs.iter().any(|t| t.align != Some("right") && t.pos > end && t.pos < self.column - 0.6);
            if known {
                stops.extend(direct.iter().filter(lefts).map(|(at, _)| (*at, "w:val=\"left\"".to_string())));
            } else if look.first.unwrap_or(0.0) < 0.0 {
                if look.left.unwrap_or(0.0) <= end {
                    let twip = |v: f32| ((v * 20.0).round() as i32).to_string();
                    merge(kids, "ind", &["left", "start", "hanging", "firstLine"], &[("left", twip(start + room)), ("hanging", twip(room))]);
                }
            } else {
                stops.push((start + room.max(22.0), "w:val=\"left\"".into()));
            }
        } else {
            stops.extend(received.tabs.iter().filter(|t| t.align != Some("right") && t.pos < self.column).map(|t| (t.pos, "w:val=\"clear\"".to_string())));
        }
        let dots = leader.map(|l| format!(" w:leader=\"{l}\"")).unwrap_or_default();
        stops.push((place, format!("w:val=\"right\"{dots}")));
        stops.sort_by(|a, b| a.0.total_cmp(&b.0));
        let inner: String = stops.iter().map(|(at, what)| format!("<w:tab {what} w:pos=\"{}\"/>", (at * 20.0).round() as i32)).collect();
        set(kids, "tabs", Some(format!("<w:tabs>{inner}</w:tabs>")));
    }
}

/// La largeur de la colonne où est `p`, en points : celle de sa section.
fn column(doc: &Document, p: Node, styles: &Styles) -> f32 {
    let Some(sect) = sections::around(doc, p) else { return 468.0 };
    let text = page_of(sect, styles).text_width().max(72.0);
    let twip = |n: Node, a: &str| w_attr(n, a).and_then(|v| v.parse::<f32>().ok()).map(|v| v / 20.0);
    let Some(cols) = w_child(sect, "cols") else { return text };
    if let Some(w) = cols.children().find(|c| is_w(*c, "col")).and_then(|c| twip(c, "w")) {
        return w;
    }
    let n = w_attr(cols, "num").and_then(|v| v.parse::<f32>().ok()).unwrap_or(1.0).max(1.0);
    (text - twip(cols, "space").unwrap_or(36.0) * (n - 1.0)) / n
}

/// Refait les lignes de la table de rang `k`. Celles qui disent déjà ce qu'il faut
/// restent telles quelles. `marked` : ses titres viennent de recevoir leur signet.
fn rebuild(docx: &mut Docx, k: usize, sig: &Signature, marked: bool) -> Result<Shift> {
    let sheet = docx.sheet()?;
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    let paras = paragraphs_in(&doc, &Scope::Body);
    let all = fields(doc.root());
    let found = tables(&paras, &all, &sheet);
    let Some(table) = found.get(k) else { return err("table introuvable") };
    if table.beyond_us() {
        return err("cette table a des réglages que seul Word sait suivre : à mettre à jour dans Word");
    }
    let ranks: HashMap<NodeId, usize> = paras.iter().enumerate().map(|(k, p)| (p.node.id(), k)).collect();
    let skip: Vec<Range<usize>> = found.iter().map(|t| t.whole.clone()).collect();
    let of = table.of();
    let entries = match table.code.value(r"\c") {
        Some(series) => captions(&ranks, &skip, &all, series, &sheet),
        None => headings(&doc, &ranks, &skip, &table.code, &sheet),
    };
    // Ses titres reçoivent le signet où mène leur ligne ; le document est alors relu.
    if !marked && entries.iter().any(|e| opening(paras[e.at].node, "_Toc").is_none()) {
        let ids: Vec<String> = entries.iter().map(|e| format!("p{}", e.at)).collect();
        landing(docx, &ids, "_Toc", &sig.date)?;
        return rebuild(docx, k, sig, true);
    }
    // Un style de ligne que le document n'a pas encore.
    let mut styles: HashMap<u8, Option<String>> = HashMap::new();
    for e in &entries {
        if let std::collections::hash_map::Entry::Vacant(v) = styles.entry(e.level) {
            v.insert(line_style(docx, of, e.level)?);
        }
    }
    if entries.is_empty() {
        styles.insert(1, line_style(docx, of, 1)?);
    }
    let sheet = docx.sheet()?;

    let lines: Vec<Line> = table.lines.clone().map(|i| Line::read(&src, paras[i].node, table, &all, &sheet)).collect();
    let Some((first, last)) = lines.first().zip(lines.last()) else { return err("table illisible") };
    if lines.iter().any(|l| has_section(l.p) && l.p != last.p) {
        return err("un saut de section coupe cette table : à mettre à jour dans Word");
    }
    let size = |style: Option<&str>| sheet.styles().received(style, NumPr::default(), None).size.unwrap_or(11.0);
    let mut widest: HashMap<u8, f32> = HashMap::new();
    for e in entries.iter().filter(|e| e.numbered()) {
        let w = width(&e.number, size(styles[&e.level].as_deref()));
        let seen = widest.entry(e.level).or_default();
        *seen = seen.max(w);
    }
    let ruler = Ruler { styles: sheet.styles(), column: column(&doc, first.p, sheet.styles()), widest, ours: table.ours };

    // Le début du champ ouvre la première ligne, sa fin ferme parfois la dernière.
    let shown = table.field.shown.clone().unwrap_or_default();
    let inside = |p: Node| content_after_ppr(p).unwrap_or(p.range().end..p.range().end);
    let head = inside(first.p).start..shown.start;
    let shut = table.field.last == last.p;
    let foot = if shut { shown.end..inside(last.p).end } else { 0..0 };
    let edge = |p: Node, at: usize| inside(p).start == at || inside(p).end == at || p.children().any(|c| c.range().start == at || c.range().end == at);
    if !edge(first.p, shown.start) || shut && !edge(last.p, shown.end) || head.start > head.end {
        return err("table illisible : à mettre à jour dans Word");
    }
    let body = |p: Node| {
        let r = inside(p);
        r.start.max(shown.start)..if shut && p == last.p { shown.end } else { r.end }
    };

    let known: HashMap<&str, &str> = lines.iter().filter_map(|l| Some((l.mark.as_deref()?, l.page.as_str()))).filter(|(_, p)| !p.is_empty()).collect();
    let marks: Vec<&str> = entries.iter().map(|e| opening(paras[e.at].node, "_Toc").unwrap_or_default()).collect();
    let mut page = marks.iter().find_map(|m| known.get(m).copied()).unwrap_or("1");
    let linked = table.code.has(r"\h");
    // `\n "2-3"` : des niveaux sans numéro de page.
    let quiet = |level: u8| {
        table.code.has(r"\n") && table.code.value(r"\n").is_none_or(|v| {
            let mut ends = v.split('-').map(|v| v.trim().parse::<u8>().unwrap_or(9));
            let a = ends.next().unwrap_or(1);
            (a..=ends.next().unwrap_or(a)).contains(&level)
        })
    };
    let fresh = src.contains(" w14:paraId=\"");
    let mut taken: Vec<bool> = vec![false; lines.len()];
    let mut written: Vec<(Option<usize>, String, String)> = Vec::new();
    for (e, mark) in entries.iter().zip(&marks) {
        page = known.get(mark).copied().unwrap_or(page);
        let kin = lines.iter().position(|l| l.mark.as_deref() == Some(mark)).filter(|i| !std::mem::replace(&mut taken[*i], true));
        let style = styles[&e.level].as_deref();
        let same = kin.filter(|i| lines[*i].level == e.level);
        // Sinon la première de son niveau sert de modèle, numérotée comme elle.
        let of_level = |numbered: Option<bool>| lines.iter().find(|l| l.mark.is_some() && l.level == e.level && numbered.is_none_or(|n| l.numbered == n));
        let model = same.map(|i| &lines[i]).filter(|l| l.numbered == e.numbered()).or_else(|| of_level(Some(e.numbered())));
        let own = same.is_some_and(|i| model.is_some_and(|m| m.p == lines[i].p));
        let ppr = ruler.ppr(&src, model.map(|l| l.p), own, style, e.level, e.numbered());
        let mut said = e.said.clone();
        if !e.number.is_empty() {
            match said.first_mut().filter(|p| p.look.is_empty()) {
                Some(p) => p.text.insert_str(0, &e.number),
                None => said.insert(0, Piece { text: e.number.clone(), look: Vec::new() }),
            }
        }
        let told = kin.filter(|i| lines[*i].said == said && lines[*i].page.is_empty() == quiet(e.level));
        let raw = match told {
            Some(i) => src[body(lines[i].p)].to_string(),
            None => {
                let look = model.or_else(|| of_level(None)).or_else(|| lines.iter().find(|l| l.mark.is_some()));
                let (title, tail) = look.map_or(("", ""), |l| (l.title.as_str(), l.tail.as_str()));
                let mut inner = write_said(&said, title);
                if !quiet(e.level) {
                    inner.push_str(&format!("{}{}{}{}", run("\t", tail), open(&format!("PAGEREF {mark} \\h"), tail), run(page, tail), close(tail)));
                }
                let marks = kin.map(|i| loose(&src, lines[i].p, body(lines[i].p))).unwrap_or_default();
                if linked { format!("<w:hyperlink w:anchor=\"{}\" w:history=\"1\">{inner}</w:hyperlink>{marks}", escape_attr(mark)) } else { inner + &marks }
            }
        };
        written.push((kin, ppr, raw));
    }
    if written.is_empty() {
        let french = docx.model()?.words == caption::Words::of(true);
        let none = match (of, french) {
            (Of::Contents, true) => "Aucune entrée de table des matières n'a été trouvée.",
            (Of::Contents, false) => "No table of contents entries found.",
            (_, true) => "Aucune entrée de table d'illustration n'a été trouvée.",
            (_, false) => "No table of figures entries found.",
        };
        let style = styles[&1].as_deref().map(|s| format!("<w:pPr><w:pStyle w:val=\"{}\"/></w:pPr>", escape_attr(s))).unwrap_or_default();
        written.push((Some(0), style, run(none, "")));
        taken[0] = true;
    }
    // Les signets et les commentaires des lignes parties restent au bout de la table.
    let left: String = lines.iter().zip(&taken).filter(|(_, t)| !**t).map(|(l, _)| loose(&src, l.p, body(l.p))).collect();
    let between: String = lines.windows(2).flat_map(|w| w[0].p.next_siblings().skip(1).take_while(|n| *n != w[1].p)).filter(|n| n.is_element()).map(|n| &src[n.range()]).collect();
    let seed = format!("toc{k}{}{}", src.len(), sig.date);
    let mut ids = fresh_para_ids(docx, &seed, if fresh { written.iter().filter(|w| w.0.is_none()).count() } else { 0 })?.into_iter();
    let n = written.len();
    let mut out = String::new();
    for (i, (kin, ppr, raw)) in written.into_iter().enumerate() {
        let tag = match kin {
            Some(j) => open_tag(&src, lines[j].p),
            None => ids.next().map_or("<w:p>".to_string(), |id| format!("<w:p w14:paraId=\"{id}\">")),
        };
        // La section finit avec la table, quelle que soit sa dernière ligne.
        let sect = (i + 1 == n && has_section(last.p) && kin.is_none_or(|j| lines[j].p != last.p)).then(|| w_child(last.p, "pPr").and_then(|p| w_child(p, "sectPr"))).flatten();
        let ppr = match sect {
            Some(s) => format!("{}{}</w:pPr>", ppr.strip_suffix("</w:pPr>").unwrap_or("<w:pPr>"), &src[s.range()]),
            None => ppr,
        };
        let (before, after) = (if i == 0 { &src[head.clone()] } else { "" }, if i + 1 == n { format!("{left}{}", &src[foot.clone()]) } else { String::new() });
        out.push_str(&format!("{tag}{ppr}{before}{raw}{after}</w:p>"));
    }
    out.push_str(&between);
    let span = first.p.range().start..last.p.range().end;
    let shift = Shift { from: table.whole.end, by: n as i64 - lines.len() as i64 };
    if out == src[span.clone()] {
        return Ok(shift);
    }
    let out = xml::splice(&src, vec![(span, out)])?;
    drop((lines, found, paras, all));
    drop(doc);
    docx.set_part(DOCUMENT, out);
    Ok(shift)
}

/// Les signets et les bornes de commentaire que porte `within` dans le paragraphe `p`.
fn loose(src: &str, p: Node, within: Range<usize>) -> String {
    p.descendants().filter(|n| is_range_mark(*n) && !is_w(*n, "proofErr") && within.start <= n.range().start && n.range().end <= within.end).map(|n| &src[n.range()]).collect()
}

/// Le style des lignes d'un niveau. S'il manque, il s'ajoute avec l'allure de la
/// maquette : le numéro dans sa colonne, et de l'air entre les lignes.
fn line_style(docx: &mut Docx, of: Of, level: u8) -> Result<Option<String>> {
    let (name, stem) = match of {
        Of::Contents => (format!("toc {level}"), format!("TOC{level}")),
        _ => ("table of figures".to_string(), "TableofFigures".to_string()),
    };
    if let Some(id) = style_id(docx, &name)? {
        return Ok(Some(id));
    }
    // Le retrait du niveau, puis la colonne de son numéro, en points.
    let (left, room) = match (of, level) {
        (Of::Contents, 1) => (0, 16),
        (Of::Contents, 2) => (14, 22),
        (Of::Contents, n) => (14 + 22 * (i32::from(n) - 2), 30),
        _ => (0, 0),
    };
    let ind = format!("<w:ind w:left=\"{}\" w:right=\"0\" w:{}=\"{}\"/>", (left + room) * 20, if room > 0 { "hanging" } else { "firstLine" }, room * 20);
    let look = format!("<w:uiPriority w:val=\"39\"/><w:unhideWhenUsed/><w:pPr><w:spacing w:before=\"0\" w:after=\"80\" w:line=\"312\" w:lineRule=\"auto\"/>{ind}<w:jc w:val=\"left\"/></w:pPr>");
    new_style(docx, &name, &stem, None, &look)
}

/// Le style de son titre : celui des titres du document, hors de leur numérotation
/// et hors de la table.
fn heading_style(docx: &mut Docx) -> Result<Option<String>> {
    if let Some(id) = style_id(docx, "TOC Heading")? {
        return Ok(Some(id));
    }
    let base = style_id(docx, "heading 1")?;
    let look = "<w:uiPriority w:val=\"39\"/><w:unhideWhenUsed/><w:qFormat/><w:pPr><w:numPr><w:numId w:val=\"0\"/></w:numPr><w:outlineLvl w:val=\"9\"/></w:pPr>";
    new_style(docx, "TOC Heading", "TOCHeading", base.as_deref(), look)
}

// ---------------------------------------------------------------------------
// Les gestes
// ---------------------------------------------------------------------------

/// Des lignes ajoutées ou retirées devant le paragraphe de rang `from`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Shift {
    pub from: usize,
    pub by: i64,
}

/// Une table à la position `at` du paragraphe : devant lui, après lui, ou entre ses
/// deux moitiés. Le curseur va juste après. Celle que le document a déjà est mise à
/// jour, et le curseur la rejoint.
pub fn insert(docx: &mut Docx, paragraph: &str, at: usize, of: Of, levels: Option<u8>, sig: &Signature) -> Result<Value> {
    if parse_ref(paragraph)?.scope != Scope::Body {
        return err("une table des matières va dans le texte, pas dans une note ni un en-tête");
    }
    // Une légende au numéro tapé devient de celles que Word sait lister.
    let counted = if of == Of::Contents { Automated::default() } else { typed::automate(docx)? };
    let model = docx.model()?;
    if let Some(k) = model.tocs.iter().position(|t| t.of == of) {
        if !model.tocs[k].word {
            rebuild(docx, k, sig, false)?;
        }
        let home = place_of(docx, k)?;
        return Ok(counted.tell(json!({"paragraph": format!("p{}", home.start), "at": 0, "tracked": false, "existing": true})));
    }
    let french = model.words == caption::Words::of(true);
    let (title, code) = match of {
        Of::Contents => (if french { "Table des matières" } else { "Contents" }, format!(r#"TOC \o "1-{}" \h \z \u"#, levels.unwrap_or(LEVELS).clamp(1, 9))),
        Of::Figure => ("Figures", format!(r#"TOC \h \z \c "{}""#, series_of(&model, Kind::Figure, model.words.figure))),
        Of::Table => (if french { "Tableaux" } else { "Tables" }, format!(r#"TOC \h \z \c "{}""#, series_of(&model, Kind::Table, model.words.table))),
        Of::Other => return err("une liste des figures ou des tableaux seulement"),
    };
    let (_, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let paras = paragraphs_in(&doc, &Scope::Body);
    let Some(k) = local_index(&paras, &parse_ref(paragraph)?.local) else { return err(format!("paragraphe {paragraph} introuvable")) };
    let p = paras[k].node;
    if p.ancestors().any(|a| is_w(a, "tc")) {
        return err("une table des matières dans une cellule : à insérer dans Word");
    }
    let len = model.paragraphs.get(k).map_or(0, |p| p.text.chars().count());
    // Dans une autre table, elle vient après elle.
    let behind = model.paragraphs.get(k).and_then(|p| p.toc);
    let before = behind.is_none() && (len == 0 || at == 0);
    let cut = behind.is_none() && !before && (at < len || has_section(p));
    drop(paras);
    drop(doc);
    let k = if cut {
        open_at(docx, &format!("p{k}"), if at < len { at } else { END }, false, sig)?;
        k + 1
    } else {
        k
    };

    let style = heading_style(docx)?;
    let numbered = match &style {
        Some(s) => docx.sheet()?.styles().numbering_of_style(s).is_some(),
        None => false,
    };
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    let paras = paragraphs_in(&doc, &Scope::Body);
    let p = paras[k].node;
    let sheet = docx.sheet()?;
    let all = fields(doc.root());
    let found = tables(&paras, &all, &sheet);
    let place = match behind.and_then(|b| found.get(b)) {
        Some(t) => t.home.map_or(paras[t.whole.end - 1].node.range().end, |h| h.range().end),
        None if before || cut => p.range().start,
        None => p.range().end,
    };
    let rank = found.iter().filter(|t| t.field.at.start < place).count();
    // Le curseur a besoin d'un paragraphe à lui juste après.
    let next = doc.descendants().find(|n| n.is_element() && n.range().start >= place && !is_range_mark(*n));
    let gap = !next.is_some_and(|n| is_w(n, "p") && !found.iter().any(|t| paras[t.whole.start].node == n));
    let known = src.contains(" w14:paraId=\"");
    let mut ids = fresh_para_ids(docx, &format!("toc{}{}", src.len(), sig.date), if known { 3 } else { 0 })?.into_iter().map(|id| format!(" w14:paraId=\"{id}\""));
    let mut tag = || format!("<w:p{}>", ids.next().unwrap_or_default());
    let named = style.map(|s| format!("<w:pStyle w:val=\"{}\"/>", escape_attr(&s))).unwrap_or_default();
    let unlisted = if numbered { "<w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"0\"/></w:numPr>" } else { "" };
    let gallery = if of == Of::Contents { "<w:docPartObj><w:docPartGallery w:val=\"Table of Contents\"/><w:docPartUnique/></w:docPartObj>" } else { "" };
    let mut hash = DefaultHasher::new();
    (src.len(), &sig.date).hash(&mut hash);
    let id = hash.finish() % 1_900_000_000 + 1;
    let raw = format!(
        "<w:sdt><w:sdtPr><w:tag w:val=\"{TAG}\"/><w:id w:val=\"{id}\"/>{gallery}</w:sdtPr><w:sdtContent>{}<w:pPr>{named}{unlisted}</w:pPr>{}</w:p>{}{}{}</w:p></w:sdtContent></w:sdt>{}",
        tag(),
        run(title, ""),
        tag(),
        open(&code, ""),
        close(""),
        if gap { tag() + "</w:p>" } else { String::new() },
    );
    drop((found, all, paras));
    let out = xml::splice(&src, vec![(place..place, raw)])?;
    drop(doc);
    docx.set_part(DOCUMENT, out);
    rebuild(docx, rank, sig, false)?;
    let home = place_of(docx, rank)?;
    Ok(counted.tell(json!({"paragraph": format!("p{}", home.end), "at": 0, "tracked": false})))
}

/// L'étiquette que portent la plupart des légendes de ce genre : `Figure`, `Tableau`.
fn series_of(model: &crate::model::DocModel, kind: Kind, word: &str) -> String {
    let mut seen: HashMap<&str, usize> = HashMap::new();
    for p in model.paragraphs.iter().filter(|p| p.legend.as_ref().is_some_and(|l| l.kind == kind)) {
        for s in p.segments.iter().filter_map(|s| s.series.as_deref()) {
            *seen.entry(s).or_default() += 1;
        }
    }
    let most = seen.into_iter().max_by(|a, b| a.1.cmp(&b.1).then(b.0.cmp(a.0))).map(|(s, _)| s);
    most.unwrap_or(word).replace('"', "")
}

/// Les paragraphes de la table de rang `k`.
fn place_of(docx: &mut Docx, k: usize) -> Result<Range<usize>> {
    let sheet = docx.sheet()?;
    let doc = xml::parse(docx.document_xml())?;
    let paras = paragraphs_in(&doc, &Scope::Body);
    match tables(&paras, &fields(doc.root()), &sheet).get(k) {
        Some(t) => Ok(t.whole.clone()),
        None => err("table introuvable"),
    }
}

/// Le rang de la table où est `paragraph`.
fn holding(docx: &mut Docx, paragraph: &str) -> Result<usize> {
    let r = parse_ref(paragraph)?;
    let sheet = docx.sheet()?;
    let doc = xml::parse(docx.document_xml())?;
    let paras = paragraphs_in(&doc, &Scope::Body);
    let at = local_index(&paras, &r.local).filter(|_| r.scope == Scope::Body);
    match at.and_then(|at| tables(&paras, &fields(doc.root()), &sheet).iter().position(|t| t.whole.contains(&at))) {
        Some(k) => Ok(k),
        None => err("ce paragraphe n'est pas dans une table des matières"),
    }
}

/// Met à jour la table où est `paragraph`, jusqu'au niveau `levels` s'il est donné.
pub fn update(docx: &mut Docx, paragraph: &str, levels: Option<u8>, sig: &Signature) -> Result<Value> {
    let k = holding(docx, paragraph)?;
    if let Some(n) = levels {
        relevel(docx, k, n.clamp(1, 9))?;
    }
    let shift = rebuild(docx, k, sig, false)?;
    let home = place_of(docx, k)?;
    Ok(json!({"paragraph": format!("p{}", home.start), "at": 0, "tracked": false, "moved": shift}))
}

/// Récrit le code de la table `k` : ses titres vont jusqu'au niveau `last`.
fn relevel(docx: &mut Docx, k: usize, last: u8) -> Result<()> {
    let sheet = docx.sheet()?;
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    let paras = paragraphs_in(&doc, &Scope::Body);
    let all = fields(doc.root());
    let found = tables(&paras, &all, &sheet);
    let Some(t) = found.get(k) else { return err("table introuvable") };
    if t.of() != Of::Contents || t.beyond_us() {
        return err("cette table a des réglages que seul Word sait suivre : à régler dans Word");
    }
    let first = levels(&t.code).0.min(last);
    let old = t.field.code.trim();
    let new = format!("\\o \"{first}-{last}\"");
    let code = match old.to_lowercase().find("\\o") {
        Some(at) => {
            let rest = &old[at + 2..];
            let skip = rest.len() - rest.trim_start().len();
            let value = &rest[skip..];
            let len = match value.strip_prefix('"') {
                Some(v) => v.find('"').map_or(value.len(), |n| n + 2),
                None if value.starts_with('\\') => 0,
                None => value.find(char::is_whitespace).unwrap_or(value.len()),
            };
            let tail = value[len..].trim_start();
            format!("{}{new}{}{tail}", &old[..at], if tail.is_empty() { "" } else { " " })
        }
        None => format!("{old} {new}"),
    };
    let until = t.field.shown.as_ref().map_or(t.field.at.end, |s| s.start);
    let parts: Vec<Node> = t.field.first.descendants().filter(|n| is_w(*n, "instrText") && (t.field.at.start..until).contains(&n.range().start)).collect();
    let texts = std::iter::once(format!(" {} ", xml::escape_text(&code))).chain(std::iter::repeat(String::new()));
    let edits = parts.iter().zip(texts).map(|(n, text)| (n.range(), format!("<w:instrText xml:space=\"preserve\">{text}</w:instrText>"))).collect();
    let out = xml::splice(&src, edits)?;
    drop((found, all, paras));
    drop(doc);
    docx.set_part(DOCUMENT, out);
    Ok(())
}

/// Retire la table où est `paragraph`, avec son titre.
pub fn remove(docx: &mut Docx, paragraph: &str) -> Result<Value> {
    let k = holding(docx, paragraph)?;
    let sheet = docx.sheet()?;
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    let paras = paragraphs_in(&doc, &Scope::Body);
    let all = fields(doc.root());
    let found = tables(&paras, &all, &sheet);
    let t = &found[k];
    let held = &paras[t.whole.clone()];
    if held.iter().any(|p| has_section(p.node)) {
        return err("un saut de section est dans cette table : à retirer dans Word");
    }
    let mut edits: Vec<(Range<usize>, String)> = Vec::new();
    let (lead, tail) = (t.whole.start, t.whole.end - 1);
    match t.home {
        Some(h) => {
            let marks = loose(&src, h, h.range());
            let stand = if needs_stand_in(h, &[]) { "<w:p/>" } else { "" };
            edits.push((h.range(), balanced(&src, h, &marks) + stand));
        }
        None => {
            for (i, p) in held.iter().enumerate() {
                // Ce qui suit le champ dans son dernier paragraphe est du document.
                let rest = (lead + i == tail).then(|| content_after_ppr(p.node)).flatten().filter(|r| r.end > t.field.at.end && pieces(p.node, t.field.at.end..usize::MAX, &sheet).iter().any(|x| !x.text.trim().is_empty()));
                match rest {
                    Some(r) => edits.push((r.start..t.field.at.end, String::new())),
                    None => {
                        let gone: Vec<Node> = held.iter().map(|p| p.node).collect();
                        let stand = if needs_stand_in(p.node, &gone) { "<w:p/>" } else { "" };
                        edits.push((p.node.range(), balanced(&src, p.node, &loose(&src, p.node, p.node.range())) + stand));
                    }
                }
            }
        }
    }
    let gone = held.len();
    let out = xml::splice(&src, edits)?;
    drop((found, all, paras));
    drop(doc);
    docx.set_part(DOCUMENT, out);
    let left = paragraphs_in(&xml::parse(docx.document_xml())?, &Scope::Body).len();
    Ok(json!({"paragraph": format!("p{}", lead.min(left.saturating_sub(1))), "at": 0, "tracked": false, "removed": gone}))
}

/// Les bornes `marks` de `n`, sauf les paires qui s'ouvrent et se ferment en lui :
/// ce qu'elles entouraient part avec lui.
fn balanced(src: &str, n: Node, marks: &str) -> String {
    if marks.is_empty() {
        return String::new();
    }
    let inside = |m: Node| (n.range().start..n.range().end).contains(&m.range().start);
    let whole: Vec<(NodeId, NodeId)> = bookmarks(n).into_iter().filter(|b| inside(b.start) && inside(b.end)).map(|b| (b.start.id(), b.end.id())).collect();
    let paired = |m: &Node| whole.iter().any(|(a, b)| *a == m.id() || *b == m.id());
    n.descendants().filter(|m| is_range_mark(*m) && !is_w(*m, "proofErr") && !paired(m)).map(|m| &src[m.range()]).collect()
}

/// Les pages que montre maintenant chaque titre (`_Toc…` → « 12 »), dans nos tables et
/// dans celle où est `paragraph`, et chaque légende (`_Ref…`) dans nos renvois « page 3 »
/// ([`crate::crossref::turns`]). Hors suivi, comme Word qui met à jour un champ.
pub fn turn_pages(docx: &mut Docx, paragraph: Option<&str>, pages: &HashMap<String, String>) -> Result<Value> {
    let asked = paragraph.map(|p| holding(docx, p)).transpose()?;
    let sheet = docx.sheet()?;
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    let paras = paragraphs_in(&doc, &Scope::Body);
    let all = fields(doc.root());
    let found = tables(&paras, &all, &sheet);
    let spans: Vec<Range<usize>> = found.iter().enumerate().filter(|(k, t)| t.ours && !t.field.locked || asked == Some(*k)).map(|(_, t)| t.field.at.clone()).collect();
    let mut edits = Vec::new();
    for f in all.iter().filter(|f| !f.locked && spans.iter().any(|s| s.start < f.at.start && f.at.end <= s.end)) {
        let code = Code::read(&f.code);
        if let Some(page) = turned(&code, pages).filter(|p| **p != f.text) {
            edits.extend(crate::field::show(&src, f, page));
        }
    }
    let mut changed = edits.len();
    let out = xml::splice(&src, edits)?;
    drop((found, all, paras));
    drop(doc);
    if changed > 0 {
        docx.set_part(DOCUMENT, out);
    }
    for part in docx.story_parts() {
        let Some(src) = docx.part(&part)?.filter(|s| s.contains("PAGEREF _Ref")) else { continue };
        let doc = xml::parse(&src)?;
        let mut edits = Vec::new();
        for f in fields(doc.root()).iter().filter(|f| !f.locked && !f.struck) {
            let code = Code::read(&f.code);
            if let Some(page) = turned(&code, pages).filter(|p| crate::crossref::turns(&code) && **p != f.text) {
                edits.extend(crate::field::show(&src, f, page));
            }
        }
        changed += edits.len();
        if !edits.is_empty() {
            docx.set_part(&part, xml::splice(&src, edits)?);
        }
    }
    Ok(json!({"changed": changed, "tracked": false}))
}

/// La page que `pages` donne à ce que vise le champ `code`.
fn turned<'p>(code: &Code, pages: &'p HashMap<String, String>) -> Option<&'p String> {
    code.arg(0).filter(|_| code.name() == "PAGEREF").and_then(|m| pages.get(m)).filter(|p| crate::crossref::is_page(p))
}

// ---------------------------------------------------------------------------
// Suivre les titres
// ---------------------------------------------------------------------------

/// Ce que nos tables regardent du document, lu dans son texte brut : ses titres, ses
/// légendes, leurs numéros et la largeur de la colonne. Tant que rien n'en change, il
/// n'y a rien à refaire. `None` : le document n'a pas de table à nous.
pub(crate) fn trace(docx: &mut Docx) -> Option<u64> {
    let now = docx.edits();
    if let Some((_, seen)) = docx.listed.filter(|(at, _)| *at == now) {
        return seen;
    }
    let seen = glance(docx);
    docx.listed = Some((now, seen));
    seen
}

fn glance(docx: &mut Docx) -> Option<u64> {
    if !docx.document_xml().contains(&format!("<w:tag w:val=\"{TAG}\"")) {
        return None;
    }
    let sheet = docx.sheet().ok()?;
    let mut hash = DefaultHasher::new();
    docx.part(NUMBERING).ok()?.hash(&mut hash);
    let src = docx.document_xml();
    let tag = |at: usize| &src[at..src[at..].find('>').map_or(src.len(), |n| at + n)];
    // Jusqu'au paragraphe suivant.
    let line = |at: usize| &src[at..src[at..].find("</w:p>").map_or(src.len(), |n| at + n)];
    for (at, _) in src.match_indices("<w:pStyle ") {
        let style = tag(at).split('"').nth(1).unwrap_or_default();
        if sheet.level_of_style(style).is_some_and(|l| l > 0) {
            line(at).hash(&mut hash);
        }
    }
    src.match_indices("<w:outlineLvl ").for_each(|(at, _)| line(at).hash(&mut hash));
    for kind in ["<w:numId ", "<w:ilvl ", "<w:pgSz ", "<w:pgMar ", "<w:cols "] {
        src.match_indices(kind).for_each(|(at, _)| tag(at).hash(&mut hash));
    }
    for (at, _) in src.match_indices("SEQ ") {
        let from = src[..at].rmatch_indices("<w:p").find(|(i, _)| matches!(src.as_bytes().get(i + 4), Some(b' ' | b'>'))).map_or(at, |(i, _)| i);
        line(from).hash(&mut hash);
    }
    Some(hash.finish())
}

/// Refait nos tables après un geste qui a changé ce qu'elles regardent. Une table qui
/// ne se lit plus reste telle quelle : elle n'empêche jamais d'écrire.
pub(crate) fn follow(docx: &mut Docx, sig: &Signature) -> Vec<Shift> {
    let ours = |docx: &mut Docx| -> Result<Vec<usize>> {
        let sheet = docx.sheet()?;
        let doc = xml::parse(docx.document_xml())?;
        let paras = paragraphs_in(&doc, &Scope::Body);
        Ok(tables(&paras, &fields(doc.root()), &sheet).iter().enumerate().filter(|(_, t)| t.ours).map(|(k, _)| k).collect())
    };
    let mut out = Vec::new();
    for k in ours(docx).unwrap_or_default() {
        let before = docx.clone();
        match rebuild(docx, k, sig, false) {
            Ok(shift) if shift.by != 0 => out.push(shift),
            Ok(_) => {}
            Err(_) => *docx = before,
        }
    }
    out
}
