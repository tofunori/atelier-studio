//! Mise en forme de base : caractères (gras, italique, souligné, barré,
//! exposant, indice, police, taille, couleur) et paragraphes (style,
//! alignement, retraits, interligne, espaces, enchaînements).
//!
//! Comme chez Word, un passage ou un paragraphe n'écrit que ce qui le
//! distingue de ses styles : remettre la valeur du style, c'est retirer la
//! sienne. En suivi, l'ancienne mise en forme est gardée dans `w:rPrChange`
//! ou `w:pPrChange`.

use crate::edit::{cut, find_in, run_len, run_starts, run_xml, target};
use crate::layout::{Look, Partial, Run, Styles};
use crate::lists::{LEVELS, NumPr};
use crate::story::{self, Scope};
use crate::walk::{self, ParaRef, RevKind};
use crate::xml::{self, W, escape_attr, is_w, w_attr, w_child};
use crate::{Docx, DocxError, Result, Signature, err};
use roxmltree::Node;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ops::Range;
use std::sync::Arc;

/// Ordre des enfants de `w:rPr` (CT_RPr) : Word refuse un ordre fantaisiste.
/// D'abord les marques de suivi, que seule porte la marque ¶.
pub(crate) const RPR_ORDER: &[&str] = &[
    "ins", "del", "moveFrom", "moveTo", "rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern",
    "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath",
];
/// Ordre des enfants de `w:pPr` (CT_PPr).
pub(crate) const PPR_ORDER: &[&str] = &[
    "pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl", "numPr", "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens", "kinsoku", "wordWrap", "overflowPunct",
    "topLinePunct", "autoSpaceDE", "autoSpaceDN", "bidi", "adjustRightInd", "snapToGrid", "spacing", "ind", "contextualSpacing", "mirrorIndents", "suppressOverlap", "jc", "textDirection", "textAlignment",
    "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr", "sectPr",
];

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct RunProps {
    pub b: Option<bool>,
    pub i: Option<bool>,
    pub u: Option<bool>,
    pub strike: Option<bool>,
    pub sup: Option<bool>,
    pub sub: Option<bool>,
    pub font: Option<String>,
    /// Taille en points.
    pub size: Option<f32>,
    /// Surlignage de Word (`yellow`, `green`, `cyan`, `magenta`…) ; `none`
    /// ou chaîne vide le retire.
    pub highlight: Option<String>,
    /// Couleur du texte, `RRGGBB` ; `auto` ou chaîne vide : l'encre ordinaire.
    pub color: Option<String>,
    /// D'abord tout effacer : le texte revient à la mise en forme de son
    /// paragraphe.
    pub plain: Option<bool>,
    /// Style des liens (son identifiant) ; vide, le retirer. Suit un lien
    /// qu'on pose ou qu'on retire ([`crate::link`]), jamais demandé seul.
    #[serde(skip)]
    pub linked: Option<String>,
}

impl RunProps {
    pub(crate) fn check(&self) -> Result<()> {
        match self.color.as_deref() {
            Some(c) if !(c.is_empty() || c == "auto" || c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit())) => err(format!("couleur inconnue : {c} (RRGGBB, ou auto)")),
            _ => Ok(()),
        }
    }
}

/// Réglages d'un paragraphe ; toutes les mesures sont en points.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct ParaProps {
    /// Identifiant de style (`Titre1`, `Normal`…), voir [`styles`].
    pub style: Option<String>,
    /// left, center, right, both
    pub align: Option<String>,
    /// Retraits gauche, droit et de première ligne (négatif : suspendu).
    pub left: Option<f32>,
    pub right: Option<f32>,
    pub first: Option<f32>,
    /// Espaces avant et après.
    pub before: Option<f32>,
    pub after: Option<f32>,
    /// Interligne : multiple (1 ; 1,5 ; 2), sinon exact ou minimum.
    pub line: Option<f32>,
    pub line_exact: Option<f32>,
    pub line_min: Option<f32>,
    /// Paragraphes solidaires, lignes solidaires, saut de page avant,
    /// contrôle des veuves et orphelines.
    pub keep_next: Option<bool>,
    pub keep_lines: Option<bool>,
    pub page_break_before: Option<bool>,
    pub widow: Option<bool>,
    /// Pas d'espace entre paragraphes du même style.
    pub contextual: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
pub struct StyleInfo {
    pub id: String,
    /// Nom interne de Word (`heading 1`, `Normal`, `caption`…).
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub heading: Option<u8>,
    /// Style du paragraphe qui naît d'Entrée à la fin de celui-ci, s'il
    /// change (un titre rend la main au texte courant).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
    /// Allure d'un paragraphe de ce style, sans aucun réglage à lui.
    pub look: Look,
    /// Souligné : l'allure ne le dit pas ([`Look::u`]).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub u: bool,
    /// Le premier numéro que donne le style (`1.1`), ou sa puce.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub num: Option<String>,
}

/// Enfant de propriétés : (nom local, XML brut, espace de noms W ?).
pub(crate) type Child = (String, String, bool);

/// Découpe un `w:rPr`/`w:pPr` brut en enfants. Le fragment est relu dans
/// la balise racine du document pour hériter de ses espaces de noms.
pub(crate) fn children_of(root_open: &str, raw: &str) -> Result<(Vec<Child>, Option<String>)> {
    if raw.is_empty() {
        return Ok((Vec::new(), None));
    }
    let wrapped = xml::under_root(root_open, raw);
    let doc = xml::parse(&wrapped)?;
    let el = doc.root_element().first_element_child().ok_or_else(|| DocxError("propriétés illisibles".into()))?;
    let mut kids = Vec::new();
    let mut change = None;
    for c in el.children().filter(|n| n.is_element()) {
        let name = c.tag_name().name().to_string();
        let is_w_ns = c.tag_name().namespace() == Some(W);
        let text = wrapped[c.range()].to_string();
        if is_w_ns && (name == "rPrChange" || name == "pPrChange") {
            change = Some(text);
        } else {
            kids.push((name, text, is_w_ns));
        }
    }
    Ok((kids, change))
}

pub(crate) fn set(kids: &mut Vec<Child>, name: &str, value: Option<String>) {
    kids.retain(|(n, _, w)| !(*w && n == name));
    if let Some(v) = value {
        kids.push((name.to_string(), v, true));
    }
}

pub(crate) fn raw<'a>(kids: &'a [Child], name: &str) -> Option<&'a str> {
    kids.iter().find(|(n, _, w)| *w && n == name).map(|k| k.1.as_str())
}

pub(crate) fn val(kids: &[Child], name: &str) -> Option<String> {
    attr(raw(kids, name)?, "w:val").map(str::to_string)
}

/// Attributs de la première balise de `raw`, tels qu'écrits.
pub(crate) fn attrs(raw: &str) -> Vec<(&str, &str)> {
    let mut out = Vec::new();
    let mut rest = raw.trim_start_matches('<');
    while let Some(eq) = rest.find('=') {
        let (head, tail) = (&rest[..eq], rest[eq + 1..].trim_start());
        let name = head.split_whitespace().next_back().filter(|_| !head.contains('>'));
        let Some((name, quote)) = name.zip(tail.chars().next().filter(|c| matches!(c, '"' | '\''))) else { break };
        let Some(end) = tail[1..].find(quote) else { break };
        out.push((name, &tail[1..end + 1]));
        rest = &tail[end + 2..];
    }
    out
}

pub(crate) fn attr<'a>(raw: &'a str, name: &str) -> Option<&'a str> {
    attrs(raw).into_iter().find(|(n, _)| *n == name).map(|(_, v)| v)
}

/// Ajuste les attributs de l'enfant `name` (`w:ind`, `w:spacing`) : `gone`
/// s'en vont, `put` les remplacent. Sans attribut, l'enfant part aussi.
pub(crate) fn merge(kids: &mut Vec<Child>, name: &str, gone: &[&str], put: &[(&str, String)]) {
    if gone.is_empty() {
        return;
    }
    let old = raw(kids, name).unwrap_or_default().to_string();
    let kept = attrs(&old).into_iter().filter(|(n, _)| !n.strip_prefix("w:").is_some_and(|n| gone.contains(&n)));
    let all: String = kept.map(|(n, v)| format!(" {n}=\"{}\"", v.replace('"', "&quot;"))).chain(put.iter().map(|(n, v)| format!(" w:{n}=\"{v}\""))).collect();
    set(kids, name, (!all.is_empty()).then(|| format!("<w:{name}{all}/>")));
}

/// La liste et le niveau (`w:numPr`) que disent ces propriétés de paragraphe.
fn num_pr(kids: &[Child]) -> NumPr {
    let raw = raw(kids, "numPr").unwrap_or_default();
    let int = |tag: &str| attr(&raw[raw.find(tag)?..], "w:val")?.trim().parse::<u32>().ok();
    NumPr { id: int("<w:numId"), level: int("<w:ilvl").map(|v| v.min(LEVELS as u32 - 1) as u8) }
}

pub(crate) fn ordered(mut kids: Vec<Child>, order: &[&str]) -> String {
    let rank = |k: &Child| if k.2 { order.iter().position(|o| *o == k.0).unwrap_or(order.len()) } else { order.len() };
    kids.sort_by_key(rank);
    kids.into_iter().map(|k| k.1).collect()
}

/// Ce qu'un paragraphe donne à son texte avant toute mise en forme directe :
/// on n'écrit que ce qui en diffère, et ⌘B retire aussi le gras d'un titre.
pub(crate) struct Ground {
    sheet: Arc<crate::model::Sheet>,
    look: Look,
}

impl Ground {
    pub(crate) fn of(docx: &mut Docx, p: Node) -> Result<Ground> {
        let sheet = docx.sheet()?;
        let look = sheet.paragraph(p);
        Ok(Ground { sheet, look })
    }

    /// Ce que reçoit un passage de ces propriétés, style de caractère compris.
    fn given(&self, kids: &[Child]) -> Run {
        let own = val(kids, "rStyle").map(|id| self.sheet.styles().character(&id)).unwrap_or_default();
        self.sheet.styles().given(&self.look, &own)
    }

    /// Un style de caractère qui dit ce qu'est le passage (un appel de note,
    /// un lien), pas seulement son allure.
    fn says_what(&self, kids: &[Child]) -> bool {
        let styles = self.sheet.styles();
        val(kids, "rStyle").is_some_and(|id| styles.is_link(&id) || styles.name_of(&id).is_some_and(|n| n.ends_with(" reference")))
    }

    fn says_link(&self, kids: &[Child]) -> bool {
        val(kids, "rStyle").is_some_and(|id| self.sheet.styles().is_link(&id))
    }
}

/// Propriétés de caractère qui ne sont pas de la mise en forme : langue,
/// texte caché, sens d'écriture.
const NOT_LOOKS: &[&str] = &["noProof", "vanish", "webHidden", "rtl", "cs", "lang", "eastAsianLayout", "specVanish", "oMath"];

/// Met (`true`) ou retire (`false`) une propriété à bascule ; `given` : ce que
/// le passage reçoit déjà de ses styles.
pub(crate) fn toggle(kids: &mut Vec<Child>, name: &str, on: Option<bool>, given: Option<bool>) {
    let Some(on) = on else { return };
    let direct = match (on, given == Some(true)) {
        (true, false) => Some(format!("<w:{name}/>")),
        (false, true) => Some(format!("<w:{name} w:val=\"0\"/>")),
        _ => None,
    };
    set(kids, name, direct);
}

/// Souligne, ou retire le trait que le passage reçoit.
fn underline(kids: &mut Vec<Child>, on: Option<bool>, given: Option<bool>) {
    let Some(on) = on else { return };
    let direct = match (on, given == Some(true)) {
        (true, false) => Some("<w:u w:val=\"single\"/>"),
        (false, true) => Some("<w:u w:val=\"none\"/>"),
        _ => None,
    };
    set(kids, "u", direct.map(str::to_string));
}

/// La couleur du texte ; vide ou `auto`, l'encre ordinaire.
fn ink(kids: &mut Vec<Child>, color: Option<&str>, given: Option<&str>) {
    let Some(c) = color else { return };
    let wanted = if c.is_empty() || c == "auto" { "auto".to_string() } else { c.to_ascii_uppercase() };
    let same = given.unwrap_or("auto") == wanted;
    set(kids, "color", (!same).then(|| format!("<w:color w:val=\"{wanted}\"/>")));
}

/// Des points aux demi-points du fichier.
fn halves(pt: f32) -> u32 {
    (pt * 2.0).round().clamp(2.0, 3276.0) as u32
}

/// Pose `p` sur les caractères d'un style, qui reçoit `given` de ses parents :
/// seul s'écrit ce qui en diffère.
pub(crate) fn apply_style_run(kids: &mut Vec<Child>, p: &RunProps, given: &Look) {
    for (name, on, had) in [("b", p.b, given.b), ("bCs", p.b, given.b), ("i", p.i, given.i), ("iCs", p.i, given.i)] {
        toggle(kids, name, on, had);
    }
    underline(kids, p.u, Some(given.u));
    ink(kids, p.color.as_deref(), given.color.as_deref());
    if let Some(s) = p.size.map(halves) {
        let same = given.size.map(halves) == Some(s);
        for name in ["sz", "szCs"] {
            set(kids, name, (!same).then(|| format!("<w:{name} w:val=\"{s}\"/>")));
        }
    }
    if let Some(f) = p.font.as_deref().filter(|f| !f.is_empty()) {
        let own = if given.font.as_deref() == Some(f) { Vec::new() } else { ["ascii", "hAnsi", "cs"].map(|n| (n, escape_attr(f).to_string())).to_vec() };
        // La police de l'écriture asiatique n'est pas celle qu'on choisit.
        merge(kids, "rFonts", &["ascii", "hAnsi", "cs", "asciiTheme", "hAnsiTheme", "cstheme"], &own);
    }
}

fn apply_run(kids: &mut Vec<Child>, p: &RunProps, ground: Option<&Ground>) {
    if p.plain == Some(true) {
        let named = ground.is_some_and(|g| g.says_what(kids));
        kids.retain(|(n, _, w)| !*w || NOT_LOOKS.contains(&n.as_str()) || named && n == "rStyle");
    }
    match p.linked.as_deref() {
        // Un autre style (« Accentuation ») n'est pas celui du lien : il reste.
        Some("") if raw(kids, "rStyle").is_none() || ground.is_some_and(|g| g.says_link(kids)) => unlink(kids),
        Some("") | None => {}
        Some(id) => set(kids, "rStyle", Some(format!("<w:rStyle w:val=\"{}\"/>", escape_attr(id)))),
    }
    let given = ground.map(|g| g.given(kids)).unwrap_or_default();
    toggle(kids, "b", p.b, given.b);
    toggle(kids, "i", p.i, given.i);
    if p.strike.is_some() {
        set(kids, "dstrike", None);
    }
    toggle(kids, "strike", p.strike, None);
    underline(kids, p.u, given.u);
    ink(kids, p.color.as_deref(), given.color.as_deref());
    match p.highlight.as_deref() {
        Some("" | "none") => set(kids, "highlight", None),
        Some(c) => set(kids, "highlight", Some(format!("<w:highlight w:val=\"{}\"/>", escape_attr(c)))),
        None => {}
    }
    let va = val(kids, "vertAlign");
    match (p.sup, p.sub) {
        (Some(true), _) => set(kids, "vertAlign", Some("<w:vertAlign w:val=\"superscript\"/>".into())),
        (_, Some(true)) => set(kids, "vertAlign", Some("<w:vertAlign w:val=\"subscript\"/>".into())),
        (Some(false), _) if va.as_deref() == Some("superscript") => set(kids, "vertAlign", None),
        (_, Some(false)) if va.as_deref() == Some("subscript") => set(kids, "vertAlign", None),
        _ => {}
    }
    if let Some(f) = &p.font {
        let f = escape_attr(f);
        set(kids, "rFonts", Some(format!("<w:rFonts w:ascii=\"{f}\" w:hAnsi=\"{f}\" w:cs=\"{f}\"/>")));
    }
    if let Some(s) = p.size {
        let half = halves(s);
        set(kids, "sz", Some(format!("<w:sz w:val=\"{half}\"/>")));
        set(kids, "szCs", Some(format!("<w:szCs w:val=\"{half}\"/>")));
    }
}

/// `w:rPr` d'un texte collé : celui du run voisin (police, taille, style),
/// gras, italique, souligné, exposant et indice remplacés par ceux du
/// collage. Une mise en forme suivie du voisin ne le suit pas.
pub(crate) fn paste_rpr(root_open: &str, rpr: &str, b: bool, i: bool, u: bool, sup: bool, sub: bool) -> Result<String> {
    let (mut kids, _change) = children_of(root_open, rpr)?;
    for (name, on) in [("b", b), ("bCs", b), ("i", i), ("iCs", i)] {
        set(&mut kids, name, on.then(|| format!("<w:{name}/>")));
    }
    set(&mut kids, "u", u.then(|| "<w:u w:val=\"single\"/>".to_string()));
    let va = if sup { Some("superscript") } else if sub { Some("subscript") } else { None };
    set(&mut kids, "vertAlign", va.map(|v| format!("<w:vertAlign w:val=\"{v}\"/>")));
    let inner = ordered(kids, RPR_ORDER);
    Ok(if inner.is_empty() { String::new() } else { format!("<w:rPr>{inner}</w:rPr>") })
}

/// `w:rPr` d'un texte écrit à côté d'un lien : celui du lien, moins son allure.
pub(crate) fn beside_link(root_open: &str, rpr: &str) -> Result<String> {
    let (mut kids, _change) = children_of(root_open, rpr)?;
    unlink(&mut kids);
    let inner = ordered(kids, RPR_ORDER);
    Ok(if inner.is_empty() { String::new() } else { format!("<w:rPr>{inner}</w:rPr>") })
}

/// Retire ce qui donne au texte d'un lien son allure : son style de caractère
/// ou, comme l'écrit Google Docs, une couleur et un soulignement.
fn unlink(kids: &mut Vec<Child>) {
    if raw(kids, "rStyle").is_some() {
        set(kids, "rStyle", None);
    } else if raw(kids, "color").is_some() && raw(kids, "u").is_some() {
        set(kids, "color", None);
        set(kids, "u", None);
    }
}

/// `w:rPr` d'un texte tapé : celui du passage voisin, ajusté par la mise en
/// forme choisie avant de taper. Une mise en forme suivie du voisin ne le
/// suit pas : ce texte est neuf, rien n'y a changé.
pub(crate) fn typed_rpr(root_open: &str, rpr: &str, props: Option<&RunProps>, ground: Option<&Ground>) -> Result<String> {
    if props.is_none() && !rpr.contains("<w:rPrChange") {
        return Ok(rpr.to_string());
    }
    let (mut kids, _change) = children_of(root_open, rpr)?;
    if let Some(p) = props {
        apply_run(&mut kids, p, ground);
    }
    let inner = ordered(kids, RPR_ORDER);
    Ok(if inner.is_empty() { String::new() } else { format!("<w:rPr>{inner}</w:rPr>") })
}

fn change_attrs(id: u32, sig: &Signature) -> String {
    format!("w:id=\"{id}\" w:author=\"{}\" w:date=\"{}\"", escape_attr(&sig.author), escape_attr(&sig.date))
}

/// Nouveau `w:rPr` d'un run.
fn new_rpr(root_open: &str, rpr: &str, p: &RunProps, ground: &Ground, tracked: bool, id: u32, sig: &Signature) -> Result<String> {
    let (mut kids, change) = children_of(root_open, rpr)?;
    let old: String = kids.iter().map(|k| k.1.clone()).collect();
    apply_run(&mut kids, p, Some(ground));
    let mut inner = ordered(kids, RPR_ORDER);
    match change {
        // Le premier état d'origine reste la référence, comme chez Word.
        Some(c) => inner.push_str(&c),
        None if tracked && inner != old => inner.push_str(&format!("<w:rPrChange {}><w:rPr>{old}</w:rPr></w:rPrChange>", change_attrs(id, sig))),
        None => {}
    }
    Ok(if inner.is_empty() { String::new() } else { format!("<w:rPr>{inner}</w:rPr>") })
}

#[derive(Debug, Default, Serialize)]
pub struct FormatResult {
    /// Passages laissés tels quels (citations, figures, suivis d'autrui).
    pub skipped: usize,
}

/// Met en forme les caractères [start, end) du texte courant.
pub fn format_range(docx: &mut Docx, paragraph: &str, start: usize, end: usize, props: &RunProps, tracked: bool, sig: &Signature) -> Result<FormatResult> {
    if start >= end {
        return err("sélection vide");
    }
    props.check()?;
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let t = target(&src, &doc, paragraph)?;
    let ground = Ground::of(docx, t.node_in(&doc)?)?;
    drop(doc);
    let starts = run_starts(&t);
    let id = crate::edit::next_ids(docx, 1)?[0];
    let mut skipped = 0;
    for (piece, span) in t.inline.pieces.iter().zip(&t.spans) {
        if let Some((ps, pe)) = span
            && *ps < end && *pe > start && ps != pe && piece.run.is_none() {
                skipped += 1;
            }
    }
    let mut edits: Vec<(Range<usize>, String)> = Vec::new();
    for (ri, run) in t.inline.runs.iter().enumerate() {
        let Some(rs) = starts[ri] else { continue };
        let re = rs + run_len(&t, ri);
        if re <= start || rs >= end {
            continue;
        }
        let (before, mid, after) = cut(&run.toks, start.saturating_sub(rs), end.min(re) - rs);
        let rpr = new_rpr(&t.root_open, &run.rpr, props, &ground, tracked, id, sig)?;
        let mut out = String::new();
        if !before.is_empty() {
            out.push_str(&run_xml(&run.start_tag, &run.rpr, &before, false));
        }
        out.push_str(&run_xml(&run.start_tag, &rpr, &mid, false));
        if !after.is_empty() {
            out.push_str(&run_xml(&run.start_tag, &run.rpr, &after, false));
        }
        edits.push((run.range.clone(), out));
    }
    if edits.is_empty() {
        return Ok(FormatResult { skipped });
    }
    let out = xml::splice(&src, edits)?;
    docx.set_part(&story.part, out);
    Ok(FormatResult { skipped })
}

/// Met en forme la `occurrence`-ième apparition de `find` (pour l'agent).
pub fn format_text(docx: &mut Docx, paragraph: &str, find: &str, occurrence: Option<usize>, props: &RunProps, tracked: bool, sig: &Signature) -> Result<FormatResult> {
    let (_, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let t = target(&src, &doc, paragraph)?;
    let (s, e) = find_in(&t.text, find, occurrence, paragraph)?;
    drop(doc);
    format_range(docx, paragraph, s, e, props, tracked, sig)
}

/// Style, alignement, retraits, interligne et espaces d'un paragraphe.
pub fn format_paragraph(docx: &mut Docx, paragraph: &str, props: &ParaProps, tracked: bool, sig: &Signature) -> Result<()> {
    if let Some(a) = &props.align
        && !["left", "center", "right", "both"].contains(&a.as_str()) {
            return err(format!("alignement inconnu : {a}"));
        }
    let sheet = docx.sheet()?;
    let styles = sheet.styles();
    let wanted = match &props.style {
        Some(s) => Some(sheet.offered().iter().find(|x| &x.id == s).ok_or_else(|| DocxError(format!("style absent du document : {s}")))?),
        None => None,
    };
    rewrite(docx, &[paragraph.to_string()], tracked, sig, |here, kids| {
        let mut edits = Vec::new();
        if let Some(s) = wanted {
            // D'abord le style : le reste se compare à ce qu'il donne.
            let ordinary = Some(s.id.as_str()) == styles.default_style().or(Some("Normal"));
            set_style(kids, Some(s.id.as_str()).filter(|_| !ordinary));
            // Le numéro d'un titre vient de son style ; un titre ou le style
            // ordinaire sortent le paragraphe de sa liste.
            let numbered = styles.numbering_of_style(&s.id).is_some();
            if numbered || (ordinary || s.heading.is_some()) && num_pr(kids).id.is_some_and(|id| id != 0) {
                set(kids, "numPr", None);
            }
            edits = restyle(here, kids);
        }
        apply_para(kids, props, styles, sheet.around(here.p).as_ref());
        Ok(edits)
    })?;
    Ok(())
}

/// Change le style d'un paragraphe ; `None` : celui par défaut.
pub(crate) fn set_style(kids: &mut Vec<Child>, style: Option<&str>) {
    set(kids, "pStyle", style.map(|s| format!("<w:pStyle w:val=\"{}\"/>", escape_attr(s))));
}

/// Des points aux vingtièmes de point du fichier.
fn twentieths(pt: f32) -> i32 {
    (pt * 20.0).round() as i32
}

/// Pose les réglages `p`, style à part, sur les propriétés d'un paragraphe :
/// seul s'écrit ce que son style, sa liste et sa cellule (`cell`) ne donnent
/// pas déjà.
pub(crate) fn apply_para(kids: &mut Vec<Child>, p: &ParaProps, styles: &Styles, cell: Option<&Partial>) {
    let base = styles.received(val(kids, "pStyle").as_deref(), num_pr(kids), cell);
    apply_over(kids, p, &base);
}

/// Pose les réglages `p` sur des propriétés qui reçoivent déjà `base`.
pub(crate) fn apply_over(kids: &mut Vec<Child>, p: &ParaProps, base: &Look) {
    if let Some(a) = &p.align {
        let same = base.align.as_deref().unwrap_or("left") == a;
        set(kids, "jc", (!same).then(|| format!("<w:jc w:val=\"{a}\"/>")));
    }
    // Retraits : Word ne dépasse pas 22 pouces.
    const FAR: f32 = 1584.0;
    let (mut gone, mut put) = (Vec::new(), Vec::new());
    for (wanted, given, names) in [
        (p.left, base.left, ["left", "start", "leftChars", "startChars"]),
        (p.right, base.right, ["right", "end", "rightChars", "endChars"]),
        (p.first, base.first, ["firstLine", "hanging", "firstLineChars", "hangingChars"]),
    ] {
        let Some(v) = wanted.map(|v| twentieths(v.clamp(-FAR, FAR))) else { continue };
        gone.extend(names);
        if v != twentieths(given.unwrap_or(0.0)) {
            // La première ligne : avancée, ou suspendue.
            let hangs = names[1] == "hanging" && v < 0;
            put.push(if hangs { ("hanging", (-v).to_string()) } else { (names[0], v.to_string()) });
        }
    }
    merge(kids, "ind", &gone, &put);
    let (mut gone, mut put) = (Vec::new(), Vec::new());
    for (wanted, given, auto, names) in [
        (p.before, base.before, base.before_auto, ["before", "beforeLines", "beforeAutospacing"]),
        (p.after, base.after, base.after_auto, ["after", "afterLines", "afterAutospacing"]),
    ] {
        let Some(v) = wanted.map(|v| twentieths(v.clamp(0.0, FAR))) else { continue };
        gone.extend(names);
        if v != twentieths(given.unwrap_or(0.0)) {
            put.push((names[0], v.to_string()));
            // L'espace automatique d'un style l'emporterait.
            if auto {
                put.push((names[2], "0".into()));
            }
        }
    }
    let rule = |line: Option<f32>, exact: Option<f32>, min: Option<f32>| match (line, exact, min) {
        (Some(m), ..) => Some(((m.clamp(0.06, 132.0) * 240.0).round() as i32, "auto")),
        (_, Some(pt), _) => Some((twentieths(pt.clamp(0.7, FAR)), "exact")),
        (.., Some(pt)) => Some((twentieths(pt.clamp(0.0, FAR)), "atLeast")),
        _ => None,
    };
    if let Some((v, how)) = rule(p.line, p.line_exact, p.line_min) {
        gone.extend(["line", "lineRule"]);
        if (v, how) != rule(base.line, base.line_exact, base.line_min).unwrap_or((240, "auto")) {
            put.extend([("line", v.to_string()), ("lineRule", how.to_string())]);
        }
    }
    merge(kids, "spacing", &gone, &put);
    toggle(kids, "keepNext", p.keep_next, Some(base.keep_next));
    toggle(kids, "keepLines", p.keep_lines, Some(base.keep_lines));
    toggle(kids, "pageBreakBefore", p.page_break_before, Some(base.page_break_before));
    toggle(kids, "widowControl", p.widow, Some(!base.widow_off));
    toggle(kids, "contextualSpacing", p.contextual, Some(base.contextual));
}

/// Un paragraphe qu'on réécrit, dans sa partie.
pub(crate) struct Here<'a, 'i> {
    pub(crate) src: &'a str,
    /// La balise racine, pour ses espaces de noms.
    pub(crate) open: &'a str,
    pub(crate) p: Node<'a, 'i>,
    /// Identifiant et signature du suivi.
    tracked: Option<(u32, &'a Signature)>,
}

pub(crate) type Edits = Vec<(Range<usize>, String)>;

/// Ce qu'un style de paragraphe reprend à son texte, tel que mesuré dans Word
/// par wordcraft (`crates/engine/src/cmd/para/styles.rs`, licence MIT) : la
/// police, la taille, la couleur… Le surlignage, l'exposant, la langue et le
/// style de caractère restent.
pub(crate) const RESTYLED: &[&str] = &[
    "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "vanish", "color", "spacing", "kern", "position", "sz", "szCs", "u", "em",
];

/// Un style vient d'être donné au paragraphe : chaque réglage de caractère
/// posé à la main sur au moins la moitié de son texte (la marque ¶ compte
/// pour un caractère) lui rend la main. Un mot en gras garde son gras.
fn restyle(here: &Here, kids: &mut Vec<Child>) -> Edits {
    let own = |r: &Node| {
        let above = || r.ancestors().skip(1).take_while(|a| *a != here.p);
        !above().any(|a| is_w(a, "p") || RevKind::of(a).is_some_and(RevKind::removes))
    };
    let runs: Vec<Node> = here.p.descendants().filter(|n| is_w(*n, "r")).filter(own).collect();
    let chars = |r: Node| r.children().filter(|c| is_w(*c, "t")).filter_map(|c| c.text()).map(|t| t.chars().count()).sum::<usize>();
    let mark = w_child(here.p, "pPr").and_then(|n| w_child(n, "rPr"));
    let direct: Vec<(Node, usize)> = runs.iter().filter_map(|r| Some((w_child(*r, "rPr")?, chars(*r)))).chain(mark.map(|m| (m, 1))).collect();
    let total = 1 + runs.iter().map(|r| chars(*r)).sum::<usize>();
    let gone: Vec<&str> = RESTYLED.iter().copied().filter(|name| 2 * direct.iter().filter(|(rpr, _)| w_child(*rpr, name).is_some()).map(|(_, n)| n).sum::<usize>() >= total).collect();
    let mut edits = Edits::new();
    for (rpr, _) in direct {
        let Some(new) = without(here, rpr, &gone) else { continue };
        if Some(rpr) == mark { set(kids, "rPr", Some(new).filter(|n| !n.is_empty())) } else { edits.push((rpr.range(), new)) }
    }
    edits
}

/// `rpr` sans les réglages `gone`, ou `None` s'il n'en a aucun.
fn without(here: &Here, rpr: Node, gone: &[&str]) -> Option<String> {
    let kids: Vec<Node> = rpr.children().filter(|n| n.is_element()).collect();
    let kept = |out: &[&str]| kids.iter().filter(|n| !out.iter().any(|o| is_w(**n, o))).map(|n| &here.src[n.range()]).collect::<String>();
    let mut inner = kept(gone);
    if inner == kept(&[]) {
        return None;
    }
    // Le premier état d'origine reste la référence, comme chez Word.
    if let Some((id, sig)) = here.tracked.filter(|_| w_child(rpr, "rPrChange").is_none()) {
        inner.push_str(&format!("<w:rPrChange {}><w:rPr>{}</w:rPr></w:rPrChange>", change_attrs(id, sig), kept(&["ins", "del", "moveFrom", "moveTo"])));
    }
    Some(if inner.is_empty() { inner } else { format!("<w:rPr>{inner}</w:rPr>") })
}

/// Réécrit les propriétés (`w:pPr`) de paragraphes, en une seule lecture par
/// partie : `change(paragraphe, propriétés)` ajuste celles de chacun. En
/// suivi, l'ancien état va dans `w:pPrChange`. Rend le nombre de paragraphes
/// qui ont changé.
pub(crate) fn rewrite_paragraphs(docx: &mut Docx, refs: &[String], tracked: bool, sig: &Signature, mut change: impl FnMut(Node, &mut Vec<Child>)) -> Result<usize> {
    rewrite(docx, refs, tracked, sig, |here, kids| {
        change(here.p, kids);
        Ok(Edits::new())
    })
}

/// [`rewrite_paragraphs`], dont le geste touche aussi au texte : `change` rend
/// les retouches à faire hors des propriétés du paragraphe.
pub(crate) fn rewrite(docx: &mut Docx, refs: &[String], tracked: bool, sig: &Signature, mut change: impl FnMut(&Here, &mut Vec<Child>) -> Result<Edits>) -> Result<usize> {
    let stories = refs.iter().map(|r| story::parse_ref(r)).collect::<Result<Vec<_>>>()?;
    let ids = if tracked { crate::edit::next_ids(docx, refs.len() as u32)? } else { Vec::new() };
    let mut parts: Vec<&str> = Vec::new();
    for s in &stories {
        if !parts.contains(&s.part.as_str()) {
            parts.push(&s.part);
        }
    }
    let mut done = 0;
    for part in parts {
        let here = || stories.iter().enumerate().filter(|(_, s)| s.part == part);
        let missing = |k: usize| DocxError(format!("paragraphe {} introuvable", refs[k]));
        let Some(src) = docx.part(part)? else { return Err(missing(here().next().map_or(0, |(k, _)| k))) };
        let doc = xml::parse(&src)?;
        xml::require_w_prefix(&doc)?;
        let open = xml::open_tag(&src, doc.root_element());
        let mut listed: Option<(&Scope, Vec<ParaRef>, story::Seats)> = None;
        let mut edits = Edits::new();
        for (k, s) in here() {
            let (paras, mut seats) = match listed.take() {
                Some((scope, paras, seats)) if *scope == s.scope => (paras, seats),
                _ => (walk::paragraphs_in(&doc, &s.scope), story::Seats::default()),
            };
            let p = seats.find(&paras, &s.local).map(|i| paras[i].node).ok_or_else(|| missing(k))?;
            listed = Some((&s.scope, paras, seats));
            let here = Here { src: &src, open: &open, p, tracked: tracked.then(|| (ids[k], sig)) };
            let new = rewritten(&here, &mut change)?;
            done += usize::from(!new.is_empty());
            edits.extend(new);
        }
        drop(listed);
        drop(doc);
        if !edits.is_empty() {
            let out = xml::splice(&src, edits)?;
            docx.set_part(part, out);
        }
    }
    Ok(done)
}

/// Les épissures qui donnent au paragraphe ses propriétés ajustées par
/// `change` ; aucune si rien n'a bougé.
fn rewritten(here: &Here, change: &mut impl FnMut(&Here, &mut Vec<Child>) -> Result<Edits>) -> Result<Edits> {
    let &Here { src, open, p, tracked } = here;
    // La marque ¶ et le saut de section ne sont pas des propriétés suivies.
    let props = |kids: &[Child]| kids.iter().filter(|k| !(k.2 && (k.0 == "rPr" || k.0 == "sectPr"))).map(|k| k.1.as_str()).collect::<String>();
    let mark = |kids: &[Child]| raw(kids, "rPr").map(str::to_string);
    let ppr = w_child(p, "pPr");
    let (mut kids, before) = children_of(open, ppr.map_or("", |n| &src[n.range()]))?;
    let (old, old_mark) = (props(&kids), mark(&kids));
    let mut edits = change(here, &mut kids)?;
    let same = props(&kids) == old;
    if same && mark(&kids) == old_mark {
        return Ok(edits);
    }
    let now = props(&kids);
    let mut inner = ordered(kids, PPR_ORDER);
    match (before, tracked) {
        // Sans suivi, revenir à l'état d'origine ne laisse rien à décider.
        (Some(c), None) if undone(open, &c, &now)? => {}
        // Le premier état d'origine reste la référence, comme chez Word.
        (Some(c), _) => inner.push_str(&c),
        (None, Some((id, sig))) if !same => inner.push_str(&format!("<w:pPrChange {}><w:pPr>{old}</w:pPr></w:pPrChange>", change_attrs(id, sig))),
        _ => {}
    }
    let new = if inner.is_empty() { String::new() } else { format!("<w:pPr>{inner}</w:pPr>") };
    edits.push(match ppr {
        Some(n) => (n.range(), new),
        None => match p.first_child() {
            Some(c) => (c.range().start..c.range().start, new),
            None => (p.range(), format!("{}{new}</w:p>", xml::open_tag(src, p))),
        },
    });
    Ok(edits)
}

/// La mise en forme `now` est-elle celle d'avant le suivi `change` ?
pub(crate) fn undone(open: &str, change: &str, now: &str) -> Result<bool> {
    let (was, _) = children_of(open, change)?;
    let (was, _) = children_of(open, was.first().map_or("", |k| k.1.as_str()))?;
    Ok(was.into_iter().map(|k| k.1).collect::<String>() == now)
}

/// Styles de paragraphe définis dans le document.
pub fn styles(docx: &mut Docx) -> Result<Vec<StyleInfo>> {
    Ok(docx.sheet()?.offered().to_vec())
}

/// Style qui suit `style` après Entrée (`w:next`), s'il diffère.
pub(crate) fn next_style(docx: &mut Docx, style: &str) -> Result<Option<String>> {
    Ok(docx.sheet()?.next_of(style).map(str::to_string))
}

/// Les styles de paragraphe à proposer, et celui qui suit chaque style.
pub(crate) fn offered(styles_xml: Option<&str>) -> (Vec<StyleInfo>, HashMap<String, String>) {
    let named = |id: &str, name: &str| StyleInfo { id: id.into(), name: name.into(), heading: None, next: None, look: Look::default(), u: false, num: None };
    let normal = || named("Normal", "Normal");
    let read = styles_xml.and_then(|text| Some((text, xml::parse(text).ok()?)));
    let Some((text, doc)) = read else { return (vec![normal()], HashMap::new()) };
    let levels = crate::model::heading_levels(Some(text));
    let all = || doc.root_element().children().filter(|n| is_w(*n, "style")).filter_map(|n| Some((n, w_attr(n, "styleId")?.to_string())));
    // Deux styles de même identifiant : le premier compte.
    let mut next = HashMap::new();
    for (n, id) in all() {
        next.entry(id.clone()).or_insert_with(|| next_of(n, &id));
    }
    let mut out: Vec<StyleInfo> = all()
        .filter(|(n, _)| w_attr(*n, "type") == Some("paragraph"))
        .filter(|(n, _)| w_child(*n, "semiHidden").is_none() || w_child(*n, "qFormat").is_some())
        .map(|(n, id)| {
            let name = w_child(n, "name").and_then(|x| w_attr(x, "val")).unwrap_or(&id);
            StyleInfo { heading: levels.get(&id).copied(), next: next_of(n, &id), ..named(&id, &name) }
        })
        .collect();
    if !out.iter().any(|s| s.id == "Normal") {
        out.insert(0, normal());
    }
    (out, next.into_iter().filter_map(|(id, n)| Some((id, n?))).collect())
}

fn next_of(style: roxmltree::Node, id: &str) -> Option<String> {
    w_child(style, "next").and_then(|n| w_attr(n, "val")).filter(|v| *v != id).map(str::to_string)
}
