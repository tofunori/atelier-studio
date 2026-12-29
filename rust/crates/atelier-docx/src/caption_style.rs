//! L'allure commune des légendes : « Figure 2.1 : texte », en petit italique, comme
//! wordcraft la pose (`references/fields.rs`, licence MIT) et comme Word définit son
//! style « Légende ». Une légende neuve la prend, quelle que soit celle de ses
//! voisines ; [`unify`] la donne à toutes.
//!
//! Le gabarit du document reste offert : l'allure qu'avaient ses légendes se garde
//! avec lui, dans ses réglages (`w:docVars`), pour y revenir. Comme dans Word, un
//! style qui change ne se suit pas, ni ce qui s'y range avec lui.

use crate::caption::{Head, Kind, Legend, Words, series};
use crate::edit::{Fill, Target, next_ids, span_edits, target_at};
use crate::field::{self, Code, fields};
use crate::format::{self, Child, Edits, Here, ParaProps, RESTYLED, RPR_ORDER, RunProps, apply_over, apply_style_run, children_of, ordered, raw, set, set_style, toggle};
use crate::hidden::{self, Entry};
use crate::layout::Look;
use crate::model::{DocModel, Para, Segment, Sheet};
use crate::objects::{new_style, style_id};
use crate::walk::{Piece, RevKind, State, paragraphs_in, plain_rpr};
use crate::xml::{self, escape_attr, is_w, w_attr, w_child};
use crate::{DOCUMENT, Docx, Result, SETTINGS, STYLES, Signature, err, recount, style_edit, typed};
use roxmltree::Node;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::ops::Range;

/// D'où vient l'allure des légendes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum House {
    /// Celle de Word : petit italique, sans retrait.
    #[default]
    Word,
    /// Celle qu'avait le document.
    Template,
}

/// Ce qui suit le numéro.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum After {
    /// « Figure 1 : texte », ou « Figure 1: text » en anglais.
    #[default]
    Colon,
    /// « Figure 1. Texte ».
    Dot,
    /// Une tabulation.
    Tab,
    /// Une espace, comme certains gabarits.
    Space,
}

impl After {
    fn text(self, french: bool) -> &'static str {
        match self {
            After::Colon if french => "\u{a0}: ",
            After::Colon => ": ",
            After::Dot => ". ",
            After::Tab => "\t",
            After::Space => " ",
        }
    }

    /// Celle qu'écrit `text`, entre le numéro et ce que dit la légende.
    fn read(text: &str) -> After {
        match () {
            _ if text.contains('\t') => After::Tab,
            _ if text.contains(':') => After::Colon,
            _ if text.contains('.') => After::Dot,
            _ => After::Space,
        }
    }
}

/// Le réglage demandé pour toutes les légendes.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Rule {
    #[serde(default)]
    pub look: House,
    /// Ce qui sépare le numéro du chapitre du leur (« 2.1 ») ; sans lui, elles se
    /// comptent d'un bout à l'autre du document.
    #[serde(default)]
    pub chapter: Option<String>,
    #[serde(default)]
    pub after: After,
}

/// Où en sont les légendes d'un document, pour qui veut les régler.
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Captions {
    pub count: usize,
    pub look: House,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chapter: Option<String>,
    pub after: After,
    /// Ses chapitres ont un numéro à leur donner.
    pub chapters: bool,
    /// Son gabarit, s'il en a un autre que Word : ce qu'il met après le numéro.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub template: Option<After>,
}

/// Le choix fait pour ce document.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Kept {
    pub look: House,
    pub after: After,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    template: Option<Template>,
}

/// L'allure qu'avaient les légendes d'un document : la définition de leur style, et
/// ce qu'elles disaient en plus.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
struct Template {
    style: String,
    ppr: String,
    rpr: String,
    block: String,
    label: String,
    text: String,
    after: After,
}

/// Ce que porte chaque légende : son style, ses réglages de bloc, la mise en forme
/// de son en-tête et celle de ce qu'elle dit (`<w:rPr>…</w:rPr>`, ou rien).
#[derive(Clone, Debug, Default)]
pub(crate) struct Dress {
    pub props: Vec<Child>,
    pub label: String,
    pub text: String,
}

// ------------------------------------------------------- l'allure de Word

fn word_block() -> ParaProps {
    ParaProps { align: Some("left".into()), left: Some(0.0), right: Some(0.0), first: Some(0.0), before: Some(0.0), after: Some(10.0), line: Some(1.0), ..ParaProps::default() }
}

fn word_run() -> RunProps {
    RunProps { b: Some(false), i: Some(true), u: Some(false), size: Some(9.0), ..RunProps::default() }
}

/// Écrit l'allure de Word sur des propriétés qui reçoivent `given` : seul s'écrit ce
/// qui en diffère.
fn word_over(ppr: &mut Vec<Child>, rpr: &mut Vec<Child>, given: &Look, ink: &str) {
    apply_over(ppr, &word_block(), given);
    apply_style_run(rpr, &word_run(), given);
    toggle(rpr, "caps", Some(false), given.caps);
    let same = given.color.as_deref() == Some(ink);
    set(rpr, "color", (!same).then(|| format!(r#"<w:color w:val="{ink}" w:themeColor="text2"/>"#)));
}

/// Une allure est-elle celle de Word ?
fn is_word(look: &Look, ink: &str) -> bool {
    let zero = |v: Option<f32>| v.unwrap_or(0.0).abs() < 0.05;
    let near = |v: Option<f32>, to: f32| v.is_some_and(|v| (v - to).abs() < 0.05);
    let lone = look.line_exact.is_none() && look.line_min.is_none();
    let block = look.align.as_deref().unwrap_or("left") == "left" && zero(look.left) && zero(look.right) && zero(look.first) && zero(look.before) && near(look.after, 10.0) && lone && near(look.line.or(Some(1.0)), 1.0);
    block && near(look.size, 9.0) && look.i == Some(true) && look.b != Some(true) && look.caps != Some(true) && look.color.as_deref() == Some(ink)
}

/// La couleur du texte des légendes : le second ton du thème.
fn ink(sheet: &Sheet) -> String {
    sheet.theme_color("tx2")
}

/// Le style des légendes. Un document qui n'en a jamais eu n'en porte pas : celui de
/// Word s'y ajoute, comme Word le fait lui-même.
fn style(docx: &mut Docx) -> Result<Option<String>> {
    if let Some(id) = style_id(docx, "caption")? {
        return Ok(Some(id));
    }
    let sheet = docx.sheet()?;
    if let Some(id) = sheet.captions.iter().min() {
        return Ok(Some(id.clone()));
    }
    let Some(id) = new_style(docx, "caption", "Caption", None, r#"<w:uiPriority w:val="35"/><w:unhideWhenUsed/><w:qFormat/>"#)? else { return Ok(None) };
    define_word(docx, &id)?;
    Ok(Some(id))
}

/// Donne au style `id` la définition de Word.
fn define_word(docx: &mut Docx, id: &str) -> Result<()> {
    let ink = ink(&*docx.sheet()?);
    style_edit::rewrite(docx, id, |ppr, rpr, given| {
        ppr.retain(|k| k.2 && KEPT_BLOCK.contains(&k.0.as_str()));
        rpr.retain(|k| !k.2 || !RESTYLED.contains(&k.0.as_str()));
        word_over(ppr, rpr, given, &ink);
    })?;
    Ok(())
}

// ------------------------------------------------------------- la mémoire

/// Le nom de la variable du document où se garde le choix.
const NAME: &str = "AtelierLegendes";

/// Ce qui suit les variables dans les réglages, dans l'ordre que Word exige.
const LATER: &[&str] = &[
    "<w:rsids", "<m:mathPr", "<w:attachedSchema", "<w:themeFontLang", "<w:clrSchemeMapping", "<w:doNotIncludeSubdocsInStats", "<w:doNotAutoCompressPictures", "<w:forceUpgrade", "<w:captions", "<w:readModeInkLockDown",
    "<w:smartTagType", "<sl:schemaLibrary", "<w:shapeDefaults", "<w:doNotEmbedSmartTags", "<w:decimalSymbol", "<w:listSeparator", "<w14:", "<w15:", "<w16",
];

fn variable<'a, 'i>(doc: &'a roxmltree::Document<'i>) -> Option<Node<'a, 'i>> {
    w_child(doc.root_element(), "docVars")?.children().find(|n| is_w(*n, "docVar") && w_attr(*n, "name") == Some(NAME))
}

/// Le choix fait pour ce document, s'il y en a un.
pub(crate) fn kept(docx: &mut Docx) -> Result<Option<Kept>> {
    let Some(src) = docx.part(SETTINGS)?.filter(|s| s.contains(NAME)) else { return Ok(None) };
    let doc = xml::parse(&src)?;
    Ok(variable(&doc).and_then(|n| w_attr(n, "val")).and_then(|v| serde_json::from_str(v).ok()))
}

/// Garde le choix dans le document.
fn keep(docx: &mut Docx, what: &Kept) -> Result<()> {
    let Some(src) = docx.part(SETTINGS)? else {
        let kind = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings";
        let bare = format!(r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="{}"></w:settings>"#, xml::W);
        docx.create_part(SETTINGS, "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml", kind, bare)?;
        return keep(docx, what);
    };
    let doc = xml::parse(&src)?;
    if xml::require_w_prefix(&doc).is_err() {
        return Ok(());
    }
    let told = serde_json::to_string(what).unwrap_or_default();
    let new = format!(r#"<w:docVar w:name="{NAME}" w:val="{}"/>"#, escape_attr(&told));
    let root = doc.root_element();
    let edit = if let Some(old) = variable(&doc) {
        (old.range(), new)
    } else if let Some(all) = w_child(root, "docVars") {
        match xml::inner_range(all) {
            Some(r) => (r.end..r.end, new),
            None => (all.range(), format!("<w:docVars>{new}</w:docVars>")),
        }
    } else {
        let new = format!("<w:docVars>{new}</w:docVars>");
        let after = root.children().filter(|n| n.is_element()).find(|n| LATER.iter().any(|t| src[n.range()].starts_with(t))).map(|n| n.range().start);
        match after.or_else(|| xml::inner_range(root).map(|r| r.end)) {
            Some(at) => (at..at, new),
            None => (root.range(), format!("{}{new}</w:settings>", xml::open_tag(&src, root))),
        }
    };
    let out = xml::splice(&src, vec![edit])?;
    docx.set_part(SETTINGS, out);
    Ok(())
}

// ------------------------------------------------------- lire les légendes

/// Les légendes d'un document, celles des équations à part, et leur rang.
fn captions(all: &[Para]) -> impl Iterator<Item = (usize, &Para, &Legend)> {
    all.iter().enumerate().filter_map(|(i, p)| Some((i, p, p.legend.as_ref()?))).filter(|(_, _, l)| l.kind != Kind::Equation && !l.label.is_empty())
}

/// Le chapitre d'un numéro de légende, et ce qui l'en sépare : « 2 » et « . » dans
/// « 2.1 ». La lettre de « S1 » n'en est pas un.
fn chaptered(prefix: &str) -> Option<(&str, &str)> {
    let at = prefix.char_indices().last().filter(|(at, c)| *at > 0 && matches!(c, '.' | '-' | ':' | '–' | '—' | '\u{2011}'))?.0;
    Some(prefix.split_at(at))
}

fn slice(p: &Para, at: Range<usize>) -> String {
    p.text.chars().skip(at.start).take(at.len()).collect()
}

/// Ce qui précède ses propres chiffres, dans le numéro d'une légende.
fn prefix_of(p: &Para, l: &Legend) -> String {
    slice(p, l.at..l.digits().start)
}

fn after_of(p: &Para, l: &Legend) -> String {
    slice(p, l.at + l.number.chars().count()..l.text)
}

/// Le numéro du chapitre où est le paragraphe de rang `i` : celui que Word lui
/// donne (`true`), ou celui que son titre écrit, « Chapitre 2 ».
fn chapter_at(all: &[Para], i: usize) -> Option<(String, bool)> {
    let p = all[..i.min(all.len())].iter().rev().find(|p| p.heading == Some(1) && !p.no_read)?;
    if let Some(n) = p.num.as_ref().filter(|n| !n.bullet) {
        let label = n.label.trim_end_matches(['.', ')', ' ']);
        if label.chars().any(|c| c.is_ascii_digit()) {
            return Some((label.rsplit(' ').next().unwrap_or(label).to_string(), true));
        }
    }
    let mut words = p.text.split(|c: char| c.is_whitespace() || matches!(c, ':' | '.' | '–' | '—' | '-')).filter(|w| !w.is_empty());
    let first = words.next()?;
    let told = if ["chapitre", "chapter"].contains(&first.to_lowercase().as_str()) { words.next()? } else { first };
    (told.chars().all(|c| c.is_ascii_digit()) && told.len() < 3).then(|| (told.to_string(), false))
}

/// La forme d'une légende, pour les comparer entre elles.
#[derive(Clone, Debug, PartialEq)]
struct Shape {
    block: Look,
    head: String,
    /// Ce qu'elle dit : sans texte, elle ne contredit personne.
    text: Option<String>,
    after: String,
    chapter: Option<String>,
}

impl Shape {
    fn of(p: &Para, l: &Legend) -> Shape {
        let (mut at, mut head, mut texts) = (0, None, HashMap::<String, usize>::new());
        for s in p.segments.iter().filter(|s| !matches!(s.rev, Some("del" | "moveFrom"))) {
            let from = at;
            at += s.text.chars().count();
            let n = s.text.chars().filter(|c| !c.is_whitespace()).count();
            if n == 0 || s.kind != "text" && s.kind != "field" {
                continue;
            }
            if from < l.at + l.number.chars().count() {
                head.get_or_insert_with(|| letters(s, &p.look));
            } else if from >= l.text {
                *texts.entry(letters(s, &p.look)).or_default() += n;
            }
        }
        let zero = |v: Option<f32>| Some(v.unwrap_or(0.0));
        let block = Look {
            align: Some(p.look.align.clone().unwrap_or_else(|| "left".into())),
            before: zero(p.look.before),
            after: zero(p.look.after),
            line: p.look.line,
            line_exact: p.look.line_exact,
            line_min: p.look.line_min,
            left: zero(p.look.left),
            right: zero(p.look.right),
            first: zero(p.look.first),
            ..Look::default()
        };
        let text = texts.into_iter().max_by(|a, b| (a.1, &a.0).cmp(&(b.1, &b.0))).map(|(k, _)| k);
        Shape { block, head: head.unwrap_or_default(), text, after: after_of(p, l), chapter: chaptered(&prefix_of(p, l)).map(|(_, sep)| sep.to_string()) }
    }

    fn agrees(&self, other: &Shape) -> bool {
        let text = self.text.is_none() || other.text.is_none() || self.text == other.text;
        text && self.block == other.block && self.head == other.head && self.after == other.after && self.chapter == other.chapter
    }
}

/// Ce qu'on voit d'un passage : gras, italique, taille, police, couleur.
fn letters(s: &Segment, look: &Look) -> String {
    let color = s.color.as_deref().or(look.color.as_deref()).unwrap_or("auto");
    let on = |own: Option<bool>, given: Option<bool>| own.or(given).unwrap_or(false);
    format!("{} {} {} {:?} {:?} {color}", on(s.b, look.b), on(s.i, look.i), s.u, s.size.or(look.size), s.font.as_ref().or(look.font.as_ref()))
}

/// Combien de légendes ont une autre allure que la neuve, au rang `own`. Quand
/// toutes ont déjà la sienne, qui est celle de leur style, le choix se garde : une
/// retouche du style les tiendra ensemble.
pub(crate) fn others(docx: &mut Docx, own: usize) -> Result<usize> {
    let model = docx.model()?;
    let Some((p, mine)) = model.paragraphs.get(own).and_then(|p| Some((p, Shape::of(p, p.legend.as_ref()?)))) else { return Ok(0) };
    let n = captions(&model.paragraphs).filter(|(i, p, l)| *i != own && !Shape::of(p, l).agrees(&mine)).count();
    if n == 0 && kept(docx)?.is_none() {
        let sheet = docx.sheet()?;
        if is_word(&sheet.styles().received(p.style.as_deref(), Default::default(), None), &ink(&sheet)) {
            keep(docx, &Kept { look: House::Word, after: After::Colon, template: None })?;
        }
    }
    Ok(n)
}

/// Le chapitre que doit taper une légende au rang `home`, sur l'exemple de celle de
/// rang `like`, d'un autre chapitre : « 3. » quand elle tape « 2. ».
pub(crate) fn moved_chapter(all: &[Para], like: usize, home: usize) -> Option<String> {
    let p = &all[like];
    let prefix = prefix_of(p, p.legend.as_ref()?);
    let (own, sep) = chaptered(&prefix)?;
    let (there, (here, _)) = (chapter_at(all, like)?.0, chapter_at(all, home)?);
    (own == there && here != there).then(|| format!("{here}{sep}"))
}

/// Où en sont les légendes du document. `None` : il n'en a pas.
pub(crate) fn state(all: &[Para], sheet: &Sheet, kept: Option<&Kept>) -> Option<Captions> {
    let count = captions(all).count();
    let last = captions(all).last()?.0;
    let mut seps: Vec<String> = captions(all).filter_map(|(_, p, l)| chaptered(&prefix_of(p, l)).map(|(_, sep)| sep.to_string())).collect();
    let chapter = seps.first().cloned().map(|first| {
        seps.sort_unstable();
        let best = seps.chunk_by(|a, b| a == b).max_by_key(|c| c.len());
        best.map_or(first, |c| c[0].clone())
    });
    let template = match kept {
        Some(k) => k.template.as_ref().map(|t| t.after),
        None => pattern(all, sheet).map(|(_, p, l)| After::read(&after_of(p, l))),
    };
    let (look, after) = kept.map_or_else(Default::default, |k| (k.look, k.after));
    let chapters = chapter.is_some() || (0..=last).any(|i| all[i].heading == Some(1) && chapter_at(all, i + 1).is_some());
    Some(Captions { count, look, chapter, after, chapters, template })
}

/// La légende qui montre le gabarit du document : une de celles qui se ressemblent
/// le plus. `None` : elles ont déjà l'allure de Word.
fn pattern<'a>(all: &'a [Para], sheet: &Sheet) -> Option<(usize, &'a Para, &'a Legend)> {
    let ink = ink(sheet);
    let plain = |p: &Para, l: &Legend| {
        let bold = p.segments.iter().find(|s| !s.text.trim().is_empty()).is_some_and(|s| s.b.or(p.look.b) == Some(true));
        is_word(&p.look, &ink) && !bold && After::read(&after_of(p, l)) == After::Colon
    };
    let own: Vec<_> = captions(all).filter(|(_, p, l)| !plain(p, l)).map(|c| (Shape::of(c.1, c.2), c)).collect();
    let votes = |k: usize| own.iter().filter(|(s, _)| s.agrees(&own[k].0)).count();
    // La première, à égalité.
    (0..own.len()).rev().max_by_key(|k| votes(*k)).map(|k| own[k].1)
}

/// Le gabarit du document, tel que ses légendes le montrent.
fn template(docx: &mut Docx, model: &DocModel) -> Result<Option<Template>> {
    let sheet = docx.sheet()?;
    let Some((_, p, l)) = pattern(&model.paragraphs, &sheet) else { return Ok(None) };
    let after = After::read(&after_of(p, l));
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    let t = crate::edit::target(&src, &doc, &p.id)?;
    let node = t.node_in(&doc)?;
    let ppr = w_child(node, "pPr");
    let style = sheet.styles().style_of(ppr).unwrap_or("Normal").to_string();
    let (kids, _) = children_of(&t.root_open, ppr.map_or("", |n| &src[n.range()]))?;
    let block = kids.into_iter().filter(|k| k.2 && !KEPT_BLOCK.contains(&k.0.as_str()) && k.0 != "pStyle").map(|k| k.1).collect();
    let runs: HashMap<usize, Node> = node.descendants().filter(|n| is_w(*n, "r")).map(|n| (n.range().start, n)).collect();
    // Ce que dit un run de son allure, et rien de plus.
    let look = |from: usize| -> Result<String> {
        let live = t.inline.pieces.iter().zip(&t.spans).filter_map(|(piece, span)| Some((piece, (*span)?)));
        let said = live.filter(|(piece, (a, _))| *a >= from && !piece.text.trim().is_empty()).find_map(|(piece, _)| runs.get(&t.inline.runs[piece.run?.0].range.start));
        let (kids, _) = children_of(&t.root_open, &said.map(|r| plain_rpr(&src, *r)).unwrap_or_default())?;
        let kids: String = kids.into_iter().filter(|k| k.2 && (RESTYLED.contains(&k.0.as_str()) || k.0 == "rStyle")).map(|k| k.1).collect();
        Ok(if kids.is_empty() { kids } else { format!("<w:rPr>{kids}</w:rPr>") })
    };
    let (ppr, rpr) = defined(docx, &style)?;
    Ok(Some(Template { block, label: look(0)?, text: look(l.text)?, style, ppr, rpr, after }))
}

/// Ce que le style `id` dit lui-même : ses réglages de bloc, puis de caractère.
fn defined(docx: &mut Docx, id: &str) -> Result<(String, String)> {
    let Some(src) = docx.part(STYLES)? else { return Ok(Default::default()) };
    let doc = xml::parse(&src)?;
    let own = doc.root_element().children().find(|n| is_w(*n, "style") && w_attr(*n, "styleId") == Some(id));
    let read = |tag: &str| own.and_then(|n| w_child(n, tag)).map(|n| src[n.range()].to_string()).unwrap_or_default();
    Ok((read("pPr"), read("rPr")))
}

/// Rend au style du gabarit la définition qu'il avait.
fn define_template(docx: &mut Docx, t: &Template) -> Result<()> {
    let Some(src) = docx.part(STYLES)? else { return Ok(()) };
    let open = {
        let doc = xml::parse(&src)?;
        xml::open_tag(&src, doc.root_element())
    };
    let (block, letters) = (children_of(&open, &t.ppr)?.0, children_of(&open, &t.rpr)?.0);
    style_edit::rewrite(docx, &t.style, |ppr, rpr, _| (*ppr, *rpr) = (block, letters))?;
    Ok(())
}

// --------------------------------------------------- habiller une légende

/// Ce que porte une légende neuve, ce qui y suit le numéro, et le choix à garder
/// s'il n'y en avait pas.
pub(crate) fn fresh(docx: &mut Docx, model: &DocModel) -> Result<(Dress, &'static str)> {
    let french = model.words == Words::of(true);
    if let Some(kept) = kept(docx)? {
        return Ok((dress(docx, &kept)?, kept.after.text(french)));
    }
    let after = After::default().text(french);
    let had = style_id(docx, "caption")?.is_some() || !docx.sheet()?.captions.is_empty();
    let Some(id) = style(docx)? else { return Ok((Dress::default(), after)) };
    let sheet = docx.sheet()?;
    let given = sheet.styles().received(Some(&id), Default::default(), None);
    let mut out = Dress::default();
    set_style(&mut out.props, Some(&id));
    if captions(&model.paragraphs).next().is_none() {
        // La première : le style lui-même prend l'allure, et le gabarit se garde.
        let template = if had && !is_word(&given, &ink(&sheet)) {
            let (ppr, rpr) = defined(docx, &id)?;
            define_word(docx, &id)?;
            Some(Template { style: id, ppr, rpr, ..Template::default() })
        } else {
            None
        };
        keep(docx, &Kept { look: House::Word, after: After::Colon, template })?;
        return Ok((out, after));
    }
    // D'autres suivent encore leur gabarit : elle dit elle-même ce qui l'en sépare.
    let mut rpr = Vec::new();
    word_over(&mut out.props, &mut rpr, &given, &ink(&sheet));
    let rpr = ordered(rpr, RPR_ORDER);
    if !rpr.is_empty() {
        out.label = format!("<w:rPr>{rpr}</w:rPr>");
        out.text.clone_from(&out.label);
        set(&mut out.props, "rPr", Some(out.label.clone()));
    }
    Ok((out, after))
}

/// Ce que porte chaque légende quand le choix est `kept` : son style fait le reste.
fn dress(docx: &mut Docx, kept: &Kept) -> Result<Dress> {
    let mut out = Dress::default();
    match kept.template.as_ref().filter(|_| kept.look == House::Template) {
        Some(t) => {
            let open = {
                let src = docx.document_xml();
                xml::open_tag(src, xml::parse(src)?.root_element())
            };
            set_style(&mut out.props, Some(&t.style));
            out.props.extend(children_of(&open, &format!("<w:pPr>{}</w:pPr>", t.block))?.0);
            (out.label, out.text) = (t.label.clone(), t.text.clone());
        }
        None => set_style(&mut out.props, style(docx)?.as_deref()),
    }
    Ok(out)
}

// ------------------------------------------------------------ uniformiser

/// Donne à toutes les légendes du document la même allure et la même forme.
pub fn unify(docx: &mut Docx, rule: &Rule, sig: &Signature) -> Result<Value> {
    if rule.chapter.as_ref().is_some_and(|sep| !["-", ".", ":", "–", "—"].contains(&sep.as_str())) {
        return err("ce qui sépare le numéro du chapitre est un point, un deux-points ou un tiret");
    }
    let mut trial = docx.clone();
    let numbered = typed::automate(&mut trial)?;
    let model = trial.model()?;
    let ranks: Vec<usize> = captions(&model.paragraphs).map(|(i, ..)| i).collect();
    let refs: Vec<String> = ranks.iter().map(|i| model.paragraphs[*i].id.clone()).collect();
    if refs.is_empty() {
        return err("ce document n'a pas de légende");
    }
    let before = kept(&mut trial)?;
    let mut template = match &before {
        Some(k) => k.template.clone(),
        None => template(&mut trial, &model)?,
    };
    if rule.look == House::Template && template.is_none() {
        return err("les légendes de ce document ont déjà l'allure de Word : il n'a pas d'autre gabarit");
    }
    // Un style retouché depuis (« Police et taille… ») garde ses retouches.
    if before.as_ref().is_none_or(|k| k.look != rule.look) {
        if let Some(t) = template.as_mut().filter(|_| before.as_ref().is_some_and(|k| k.look == House::Template)) {
            (t.ppr, t.rpr) = defined(&mut trial, &t.style)?;
        }
        match (rule.look, &template) {
            (House::Template, Some(t)) => define_template(&mut trial, t)?,
            _ => {
                if let Some(id) = style(&mut trial)? {
                    define_word(&mut trial, &id)?;
                }
            }
        }
    }
    let choice = Kept { look: rule.look, after: rule.after, template };
    heads(&mut trial, &model, rule, sig)?;
    let look = dress(&mut trial, &choice)?;
    wear(&mut trial, &refs, &look, sig)?;
    hidden::renew(&mut trial, &ranks)?;
    recount::settle(&mut trial)?;
    keep(&mut trial, &choice)?;
    *docx = trial;
    Ok(numbered.tell(json!({"captions": refs.len()})))
}

/// Écrit l'en-tête de chaque légende selon `rule` : son numéro, par chapitre ou à la
/// suite, et ce qui le suit. Un signet autour du numéro tient toujours le numéro.
fn heads(docx: &mut Docx, model: &DocModel, rule: &Rule, sig: &Signature) -> Result<()> {
    let after = rule.after.text(model.words == Words::of(true));
    let ids = next_ids(docx, 6 * captions(&model.paragraphs).count() as u32)?;
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let paras = paragraphs_in(&doc, &crate::story::Scope::Body);
    let mut edits: Edits = Vec::new();
    for ((i, p, l), ids) in captions(&model.paragraphs).zip(ids.chunks(6)) {
        let Some(node) = paras.get(i).map(|x| x.node) else { continue };
        let t = target_at(&src, node, &mut State::default());
        // Celle qui se lit autrement ici, ou dont le numéro est resté tapé, garde son en-tête.
        let Some(seq) = counting(&t, node, l).filter(|_| t.text == p.text) else { continue };
        let own = Line { src: &src, t: &t, p, l, seq, sig };
        let chapter = rule.chapter.as_ref().and_then(|sep| own.chapter(&model.paragraphs, i).map(|c| (c, sep.as_str())));
        // Un champ d'autrui, un passage barré : ce qui ne se réécrit pas reste.
        if let Some(new) = own.number(chapter, chapter_at(&model.paragraphs, i).is_some() || model.paragraphs[..i].iter().any(|p| p.heading == Some(1)), [ids[0], ids[1], ids[2]]) {
            edits.extend(new);
        }
        if let Some(new) = own.follows(after, [ids[3], ids[4], ids[5]]) {
            edits.extend(new);
        }
    }
    if edits.is_empty() {
        return Ok(());
    }
    let out = xml::splice(&src, edits)?;
    let out = if out.contains("<w:ins ") { crate::edit::drop_empty_revisions(&out)? } else { out };
    docx.set_part(DOCUMENT, out);
    Ok(())
}

/// Le champ qui tient les chiffres de la légende `l` : son code, sa place, sa mise en
/// forme et ce qu'il montre.
struct Seq {
    code: Code,
    /// Où il est dans le texte.
    digits: Range<usize>,
    at: Range<usize>,
    /// Où écrire ce qui suit le numéro : après les signets qui se ferment sur lui.
    past: usize,
    rpr: String,
    text: String,
}

fn counting(t: &Target, p: Node, l: &Legend) -> Option<Seq> {
    let digits = l.tally(t);
    let live = t.inline.pieces.iter().zip(&t.spans).filter_map(|(piece, span)| Some((piece, (*span)?)));
    let unit = live.filter(|(_, (a, b))| *a < digits.end && digits.start < *b).find_map(|(piece, _)| piece.unit.clone().filter(|_| piece.code.as_ref().is_some_and(|c| Code::read(c).name() == "SEQ")))?;
    let f = fields(p).into_iter().find(|f| unit.start <= f.at.start && f.at.end <= unit.end && Code::read(&f.code).name() == "SEQ")?;
    let shut = p.descendants().filter(|n| n.is_element() && n.range().end == f.at.end).next_back()?;
    let last = shut.ancestors().take_while(|n| *n != p).find(|n| n.range().end == f.at.end && (is_w(*n, "r") || is_w(*n, "fldSimple")))?;
    let past = last.next_siblings().skip(1).take_while(|n| is_w(*n, "bookmarkEnd")).last().map_or(f.at.end, |n| n.range().end);
    let rpr = p.descendants().find(|n| is_w(*n, "r") && f.at.start <= n.range().start && n.range().end <= f.at.end && n.children().any(|c| is_w(c, "t"))).map(|r| plain_rpr(p.document().input_text(), r)).unwrap_or_default();
    Some(Seq { digits, code: Code::read(&f.code), at: f.at.clone(), past, rpr, text: f.text })
}

/// Une légende dont on réécrit l'en-tête.
struct Line<'a> {
    src: &'a str,
    t: &'a Target,
    p: &'a Para,
    l: &'a Legend,
    seq: Seq,
    sig: &'a Signature,
}

impl Line<'_> {
    /// Le numéro de son chapitre, et s'il est tenu par Word : celui qu'elle montre
    /// déjà, sinon celui du titre au-dessus d'elle.
    fn chapter(&self, all: &[Para], i: usize) -> Option<(String, bool)> {
        let prefix = self.prefix();
        let Some((own, _)) = chaptered(&prefix) else { return chapter_at(all, i) };
        let range = self.l.at..self.seq.digits.start;
        let held = |(piece, span): (&Piece, &Option<(usize, usize)>)| span.is_some_and(|(a, b)| a < range.end && range.start < b) && piece.code.as_ref().is_some_and(|c| Code::read(c).name() == "STYLEREF");
        let field = self.t.inline.pieces.iter().zip(&self.t.spans).any(held);
        Some((own.to_string(), field))
    }

    fn prefix(&self) -> String {
        slice(self.p, self.l.at..self.seq.digits.start)
    }

    /// Efface les caractères `at`.
    fn without(&self, at: Range<usize>, ids: [u32; 3]) -> Option<Edits> {
        if at.is_empty() {
            return Some(Vec::new());
        }
        span_edits(self.src, self.t, at.start, at.end, Fill::Text("", None), false, self.sig, ids).ok().map(|s| s.edits)
    }

    /// Le numéro, par chapitre ou à la suite. `titled` : un titre fait reprendre le
    /// compte.
    fn number(&self, chapter: Option<((String, bool), &str)>, titled: bool, ids: [u32; 3]) -> Option<Edits> {
        let prefix = self.prefix();
        let had = chaptered(&prefix);
        // La lettre de « Figure S1 » dit une autre suite.
        if !prefix.is_empty() && had.is_none() {
            return None;
        }
        let (code, seq) = (&self.seq.code, &self.seq);
        let id = code.arg(0).unwrap_or("Figure");
        let apart = !prefix.is_empty() && id == series(&self.l.label, &prefix);
        let id = if apart && (chapter.is_none() || titled) { series(&self.l.label, "") } else { id.to_string() };
        let level = match (&chapter, code.value(r"\s")) {
            (None, _) => None,
            (Some(_), Some(v)) => Some(v.to_string()),
            (Some(_), None) => titled.then(|| "1".to_string()),
        };
        let new = counted(code, &id, level.as_deref());
        let mut edits = Vec::new();
        if chapter.is_some() != code.has(r"\s") && (level.is_some() || code.has(r"\s")) || !code.arg(0).is_some_and(|old| old == id) {
            edits.push((seq.at.clone(), field::write(&new, &field::run(&seq.text, &seq.rpr), &seq.rpr)));
        }
        let want = chapter.as_ref().map(|((n, _), sep)| format!("{n}{sep}")).unwrap_or_default();
        if want == prefix {
            return Some(edits);
        }
        edits.extend(self.without(self.l.at..self.seq.digits.start, ids)?);
        if let Some(((n, held), sep)) = chapter {
            let raw = if held {
                field::write(r"STYLEREF 1 \s", &field::run(&n, &seq.rpr), &seq.rpr) + &field::run(sep, &seq.rpr)
            } else {
                field::run(&want, &seq.rpr)
            };
            edits.push((seq.at.start..seq.at.start, raw));
        }
        Some(edits)
    }

    /// Ce qui suit le numéro.
    fn follows(&self, after: &str, ids: [u32; 3]) -> Option<Edits> {
        let end = self.l.at + self.l.number.chars().count();
        // « 1a » : la lettre est à elle, hors du champ.
        if after_of(self.p, self.l) == after || end != self.seq.digits.end {
            return Some(Vec::new());
        }
        let mut edits = self.without(end..self.l.text, ids)?;
        // Un run qui commence là ne peut pas être coupé deux fois.
        let at = self.seq.past;
        if edits.iter().any(|(r, _)| r.start < at && at < r.end) {
            return None;
        }
        edits.push((at..at, field::run(after, &self.seq.rpr)));
        Some(edits)
    }
}

/// Le code d'un champ `SEQ` de la suite `id`, qui reprend après chaque titre de
/// niveau `level`.
fn counted(code: &Code, id: &str, level: Option<&str>) -> String {
    let id = if id.contains(char::is_whitespace) { field::quoted(id) } else { id.to_string() };
    let formats: String = code.values(r"\*").map(|v| format!(r" \* {v}")).collect();
    format!("SEQ {id}{formats}{}", level.map(|v| format!(r" \s {v}")).unwrap_or_default())
}

/// Ce qui n'est pas de l'allure d'une légende, mais de sa place et de son rôle.
const KEPT_BLOCK: &[&str] = &["keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl", "numPr", "suppressLineNumbers", "outlineLvl", "divId", "cnfStyle", "rPr", "sectPr"];

/// Ce qui ne distingue jamais un mot dans une légende : sa police, sa taille, sa
/// couleur. Le gras ou l'italique d'un seul mot, si.
const ALWAYS: &[&str] = &["rFonts", "sz", "szCs", "color", "kern", "spacing", "position", "outline", "shadow", "emboss", "imprint"];

/// Donne l'habit `look` aux légendes `refs`, hors suivi.
fn wear(docx: &mut Docx, refs: &[String], look: &Dress, sig: &Signature) -> Result<usize> {
    let open = {
        let src = docx.document_xml();
        xml::open_tag(src, xml::parse(src)?.root_element())
    };
    let kids = |rpr: &str| children_of(&open, rpr).map(|(kids, _)| kids);
    let (label, text) = (kids(&look.label)?, kids(&look.text)?);
    format::rewrite(docx, refs, false, sig, |here, props| {
        let old = raw(props, "rPr").map(str::to_string);
        props.retain(|k| k.2 && KEPT_BLOCK.contains(&k.0.as_str()));
        props.extend(look.props.iter().filter(|k| k.0 != "rPr").cloned());
        if let Some(mark) = old {
            let (mut own, change) = children_of(here.open, &mark)?;
            own.retain(|k| !k.2 || !RESTYLED.contains(&k.0.as_str()) || k.0 == "vanish");
            own.extend(text.iter().filter(|k| k.0 != "rStyle").cloned());
            let inner = ordered(own, RPR_ORDER) + &change.unwrap_or_default();
            set(props, "rPr", Some(inner).filter(|i| !i.is_empty()).map(|i| format!("<w:rPr>{i}</w:rPr>")));
        }
        letter(here, &label, &text)
    })
}

/// Les retouches qui donnent à l'en-tête d'une légende la mise en forme `label`, et à
/// ce qu'elle dit la mise en forme `text`.
fn letter(here: &Here, label: &[Child], text: &[Child]) -> Result<Edits> {
    let t = target_at(here.src, here.p, &mut State::default());
    let from = Head::of(&t).map_or(0, |h| h.text);
    let live = t.inline.pieces.iter().zip(&t.spans).filter_map(|(piece, span)| Some((piece, (*span)?)));
    let spot = |piece: &Piece| piece.unit.clone().or_else(|| Some(t.inline.runs[piece.run?.0].range.clone())).unwrap_or(piece.top.clone()).start;
    let border = live.filter(|(_, (a, b))| *a >= from && a < b).map(|(piece, _)| spot(piece)).next().unwrap_or(here.p.range().end);
    let hidden = Entry::read(here.src, here.p).map(|e| e.at).unwrap_or_default();
    let own = |r: &Node| !hidden.contains(&r.range().start) && !r.ancestors().skip(1).take_while(|a| *a != here.p).any(|a| is_w(a, "p") || RevKind::of(a).is_some_and(RevKind::removes));
    let runs: Vec<Node> = here.p.descendants().filter(|n| is_w(*n, "r")).filter(own).collect();
    let chars = |r: &Node| r.children().filter(|c| is_w(*c, "t")).filter_map(|c| c.text()).map(|t| t.chars().count()).sum::<usize>();
    let says = |r: &&Node| r.range().start >= border;
    let total: usize = runs.iter().filter(says).map(chars).sum();
    // Le gras de presque toute la légende est son allure ; celui d'un mot est à lui.
    let common = |name: &str| 2 * runs.iter().filter(says).filter(|r| w_child(**r, "rPr").is_some_and(|n| w_child(n, name).is_some())).map(chars).sum::<usize>() >= total.max(1);
    let gone: Vec<&str> = RESTYLED.iter().copied().filter(|name| *name != "vanish" && (ALWAYS.contains(name) || common(name))).collect();
    let mut edits = Edits::new();
    for r in &runs {
        let head = r.range().start < border;
        let old = w_child(*r, "rPr");
        let (mut kids, change) = children_of(here.open, old.map_or("", |n| &here.src[n.range()]))?;
        // Une lettre grecque de la police Symbol n'est plus elle-même sans elle.
        let signs = raw(&kids, "rFonts").is_some_and(|f| f.contains("\"Symbol\"") || f.contains("\"Wingdings"));
        kids.retain(|k| !k.2 || k.0 == "vanish" || k.0 == "rFonts" && signs || !(if head { RESTYLED.contains(&k.0.as_str()) } else { gone.contains(&k.0.as_str()) }));
        for k in if head { label } else { text } {
            if raw(&kids, &k.0).is_none() {
                kids.push(k.clone());
            }
        }
        let marks = ["ins", "del", "moveFrom", "moveTo"];
        let now: String = kids.iter().filter(|k| !marks.contains(&k.0.as_str())).map(|k| k.1.as_str()).collect();
        let mut inner = ordered(kids, RPR_ORDER);
        if let Some(c) = change
            && !format::undone(here.open, &c, &now)?
        {
            inner.push_str(&c);
        }
        let new = if inner.is_empty() { inner } else { format!("<w:rPr>{inner}</w:rPr>") };
        match old {
            Some(n) if here.src[n.range()] != new => edits.push((n.range(), new)),
            None if !new.is_empty() => edits.extend(r.first_child().map(|c| (c.range().start..c.range().start, new))),
            _ => {}
        }
    }
    Ok(edits)
}
