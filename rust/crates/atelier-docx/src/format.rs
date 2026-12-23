//! Mise en forme de base : caractères (gras, italique, souligné, barré,
//! exposant, indice, police, taille, couleur) et paragraphes (style,
//! alignement).
//! En suivi, l'ancienne mise en forme est gardée dans `w:rPrChange` ou
//! `w:pPrChange`, comme le fait Word.

use crate::edit::{cut, find_in, run_len, run_starts, run_xml, target};
use crate::layout::{Look, Run};
use crate::story::{self, Scope};
use crate::walk::{self, ParaRef};
use crate::xml::{self, W, escape_attr, is_w, w_attr, w_child};
use crate::{Docx, Result, Signature, err};
use roxmltree::Node;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ops::Range;
use std::sync::Arc;

/// Ordre des enfants de `w:rPr` (CT_RPr) : Word refuse un ordre fantaisiste.
const RPR_ORDER: &[&str] = &[
    "rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern",
    "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath",
];
/// Ordre des enfants de `w:pPr` (CT_PPr).
const PPR_ORDER: &[&str] = &[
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
}

impl RunProps {
    pub(crate) fn check(&self) -> Result<()> {
        match self.color.as_deref() {
            Some(c) if !(c.is_empty() || c == "auto" || c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit())) => err(format!("couleur inconnue : {c} (RRGGBB, ou auto)")),
            _ => Ok(()),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct ParaProps {
    /// Identifiant de style (`Titre1`, `Normal`…), voir [`styles`].
    pub style: Option<String>,
    /// left, center, right, both
    pub align: Option<String>,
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
}

/// Enfant de propriétés : (nom local, XML brut, espace de noms W ?).
pub(crate) type Child = (String, String, bool);

/// Découpe un `w:rPr`/`w:pPr` brut en enfants. Le fragment est relu dans
/// la balise racine du document pour hériter de ses espaces de noms.
fn children_of(root_open: &str, raw: &str) -> Result<(Vec<Child>, Option<String>)> {
    if raw.is_empty() {
        return Ok((Vec::new(), None));
    }
    let wrapped = xml::under_root(root_open, raw);
    let doc = xml::parse(&wrapped)?;
    let el = doc.root_element().first_element_child().ok_or_else(|| crate::DocxError("propriétés illisibles".into()))?;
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

fn val(kids: &[Child], name: &str) -> Option<String> {
    kids.iter().find(|(n, _, w)| *w && n == name).and_then(|(_, raw, _)| raw.split("w:val=\"").nth(1).and_then(|r| r.split('"').next()).map(str::to_string))
}

fn ordered(mut kids: Vec<Child>, order: &[&str]) -> String {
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
        let look = sheet.styles().paragraph(p);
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
        let name = val(kids, "rStyle").and_then(|id| self.sheet.styles().name_of(&id).map(str::to_string));
        name.is_some_and(|n| n.ends_with(" reference") || n.contains("hyperlink"))
    }
}

/// Propriétés de caractère qui ne sont pas de la mise en forme : langue,
/// texte caché, sens d'écriture.
const NOT_LOOKS: &[&str] = &["noProof", "vanish", "webHidden", "rtl", "cs", "lang", "eastAsianLayout", "specVanish", "oMath"];

/// Met (`true`) ou retire (`false`) une propriété à bascule ; `given` : ce que
/// le passage reçoit déjà de ses styles.
fn toggle(kids: &mut Vec<Child>, name: &str, on: Option<bool>, given: Option<bool>) {
    let Some(on) = on else { return };
    let direct = match (on, given == Some(true)) {
        (true, false) => Some(format!("<w:{name}/>")),
        (false, true) => Some(format!("<w:{name} w:val=\"0\"/>")),
        _ => None,
    };
    set(kids, name, direct);
}

fn apply_run(kids: &mut Vec<Child>, p: &RunProps, ground: Option<&Ground>) {
    if p.plain == Some(true) {
        let named = ground.is_some_and(|g| g.says_what(kids));
        kids.retain(|(n, _, w)| !*w || NOT_LOOKS.contains(&n.as_str()) || named && n == "rStyle");
    }
    let given = ground.map(|g| g.given(kids)).unwrap_or_default();
    toggle(kids, "b", p.b, given.b);
    toggle(kids, "i", p.i, given.i);
    if p.strike.is_some() {
        set(kids, "dstrike", None);
    }
    toggle(kids, "strike", p.strike, None);
    if let Some(on) = p.u {
        let direct = match (on, given.u == Some(true)) {
            (true, false) => Some("<w:u w:val=\"single\"/>"),
            (false, true) => Some("<w:u w:val=\"none\"/>"),
            _ => None,
        };
        set(kids, "u", direct.map(str::to_string));
    }
    if let Some(c) = &p.color {
        let wanted = if c.is_empty() || c == "auto" { "auto".to_string() } else { c.to_ascii_uppercase() };
        let same = given.color.as_deref().unwrap_or("auto") == wanted;
        set(kids, "color", (!same).then(|| format!("<w:color w:val=\"{wanted}\"/>")));
    }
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
        let half = (s * 2.0).round().clamp(2.0, 3276.0) as u32;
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

/// Style et alignement d'un paragraphe.
pub fn format_paragraph(docx: &mut Docx, paragraph: &str, props: &ParaProps, tracked: bool, sig: &Signature) -> Result<()> {
    if let Some(a) = &props.align
        && !["left", "center", "right", "both"].contains(&a.as_str()) {
            return err(format!("alignement inconnu : {a}"));
        }
    if let Some(s) = &props.style
        && !styles(docx)?.iter().any(|x| &x.id == s) {
            return err(format!("style absent du document : {s}"));
        }
    rewrite_paragraphs(docx, &[paragraph.to_string()], tracked, sig, |_, kids| {
        if let Some(s) = &props.style {
            set_style(kids, Some(s.as_str()).filter(|s| *s != "Normal"));
        }
        if let Some(a) = &props.align {
            set(kids, "jc", Some(format!("<w:jc w:val=\"{a}\"/>")));
        }
    })?;
    Ok(())
}

/// Change le style d'un paragraphe ; `None` : celui par défaut.
pub(crate) fn set_style(kids: &mut Vec<Child>, style: Option<&str>) {
    set(kids, "pStyle", style.map(|s| format!("<w:pStyle w:val=\"{}\"/>", escape_attr(s))));
}

/// Réécrit les propriétés (`w:pPr`) de paragraphes, en une seule lecture par
/// partie : `change(k, propriétés)` ajuste celles du k-ième de `refs`. En
/// suivi, l'ancien état va dans `w:pPrChange`. Rend le nombre de paragraphes
/// qui ont changé.
pub(crate) fn rewrite_paragraphs(docx: &mut Docx, refs: &[String], tracked: bool, sig: &Signature, mut change: impl FnMut(usize, &mut Vec<Child>)) -> Result<usize> {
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
        let missing = |k: usize| crate::DocxError(format!("paragraphe {} introuvable", refs[k]));
        let Some(src) = docx.part(part)? else { return Err(missing(here().next().map_or(0, |(k, _)| k))) };
        let doc = xml::parse(&src)?;
        xml::require_w_prefix(&doc)?;
        let open = xml::open_tag(&src, doc.root_element());
        let mut listed: Option<(&Scope, Vec<ParaRef>, story::Seats)> = None;
        let mut edits = Vec::new();
        for (k, s) in here() {
            let (paras, mut seats) = match listed.take() {
                Some((scope, paras, seats)) if *scope == s.scope => (paras, seats),
                _ => (walk::paragraphs_in(&doc, &s.scope), story::Seats::default()),
            };
            let p = seats.find(&paras, &s.local).map(|i| paras[i].node).ok_or_else(|| missing(k))?;
            listed = Some((&s.scope, paras, seats));
            edits.extend(new_ppr(&src, &open, p, tracked.then(|| (ids[k], sig)), |kids| change(k, kids))?);
        }
        drop(listed);
        drop(doc);
        if !edits.is_empty() {
            done += edits.len();
            let out = xml::splice(&src, edits)?;
            docx.set_part(part, out);
        }
    }
    Ok(done)
}

/// L'épissure qui donne au paragraphe `p` ses propriétés ajustées par
/// `change`, ou `None` si rien n'a bougé.
fn new_ppr(src: &str, root_open: &str, p: Node, tracked: Option<(u32, &Signature)>, change: impl FnOnce(&mut Vec<Child>)) -> Result<Option<(Range<usize>, String)>> {
    // La marque ¶ et le saut de section ne sont pas des propriétés suivies.
    let props = |kids: &[Child]| kids.iter().filter(|k| !(k.2 && (k.0 == "rPr" || k.0 == "sectPr"))).map(|k| k.1.as_str()).collect::<String>();
    let ppr = w_child(p, "pPr");
    let (mut kids, before) = children_of(root_open, ppr.map_or("", |n| &src[n.range()]))?;
    let old = props(&kids);
    change(&mut kids);
    if props(&kids) == old {
        return Ok(None);
    }
    let mut inner = ordered(kids, PPR_ORDER);
    match (before, tracked) {
        // Le premier état d'origine reste la référence, comme chez Word.
        (Some(c), _) => inner.push_str(&c),
        (None, Some((id, sig))) => inner.push_str(&format!("<w:pPrChange {}><w:pPr>{old}</w:pPr></w:pPrChange>", change_attrs(id, sig))),
        (None, None) => {}
    }
    let new = if inner.is_empty() { String::new() } else { format!("<w:pPr>{inner}</w:pPr>") };
    Ok(Some(match ppr {
        Some(n) => (n.range(), new),
        None => match p.first_child() {
            Some(c) => (c.range().start..c.range().start, new),
            None => (p.range(), format!("{}{new}</w:p>", xml::open_tag(src, p))),
        },
    }))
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
    let normal = || StyleInfo { id: "Normal".into(), name: "Normal".into(), heading: None, next: None };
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
            let name = w_child(n, "name").and_then(|x| w_attr(x, "val")).unwrap_or(&id).to_string();
            StyleInfo { heading: levels.get(&id).copied(), next: next_of(n, &id), id, name }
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
