//! Changer la définition d'un style : la fenêtre « Modifier », et « prend
//! l'allure d'ici ».
//!
//! Comme dans Word, ce changement n'est pas suivi, et le style n'écrit que ce
//! qui le distingue de ses parents. Les paragraphes qui le portent suivent ;
//! ce qu'on a réglé à la main sur l'un d'eux y reste.

use crate::edit::{run_len, run_starts, target};
use crate::format::{self, Child, Edits, Here, PPR_ORDER, ParaProps, RESTYLED, RPR_ORDER, RunProps, apply_over, apply_style_run, children_of, ordered, raw, set, toggle};
use crate::layout::{Look, Theme, partial_of};
use crate::walk::RevKind;
use crate::xml::{self, is_w, w_attr, w_child};
use crate::{Docx, DocxError, Result, STYLES, Signature, err};
use roxmltree::{Document, Node};
use std::ops::Range;

/// Ce qui dit la place et le rôle d'un paragraphe, et non son allure.
const NOT_LOOKS: &[&str] = &["pStyle", "framePr", "numPr", "outlineLvl", "divId", "cnfStyle", "rPr", "sectPr"];

/// Change un style : `para` et `run` ne disent que ce qui change.
pub fn set_style(docx: &mut Docx, style: &str, para: &ParaProps, run: &RunProps) -> Result<bool> {
    run.check()?;
    if let Some(a) = &para.align
        && !["left", "center", "right", "both"].contains(&a.as_str())
    {
        return err(format!("alignement inconnu : {a}"));
    }
    rewrite(docx, style, |ppr, rpr, given| {
        apply_over(ppr, para, given);
        apply_style_run(rpr, run, given);
    })
}

/// Le style du paragraphe prend l'allure réglée à la main sur lui, et sur son
/// `at`-ième caractère : le paragraphe n'a plus à la dire. La liste, le niveau
/// de titre, le surlignage et la langue n'en sont pas.
pub fn adopt(docx: &mut Docx, paragraph: &str, at: usize, sig: &Signature) -> Result<bool> {
    let (_, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let t = target(&src, &doc, paragraph)?;
    let p = t.node_in(&doc)?;
    let ppr = w_child(p, "pPr");
    let style = docx.sheet()?.styles().style_of(ppr).unwrap_or("Normal").to_string();
    let here = run_starts(&t).iter().enumerate().find_map(|(k, s)| (*s)?.checked_add(run_len(&t, k)).filter(|end| at < *end).map(|_| k));
    let (run, _) = children_of(&t.root_open, here.map_or(&t.mark_rpr, |k| &t.inline.runs[k].rpr))?;
    let letters: Vec<Child> = run.into_iter().filter(|k| k.2 && k.0 != "vanish" && RESTYLED.contains(&k.0.as_str())).collect();
    let (props, _) = children_of(&t.root_open, ppr.map_or("", |n| &src[n.range()]))?;
    let block: Vec<Child> = props.into_iter().filter(|k| k.2 && !NOT_LOOKS.contains(&k.0.as_str())).collect();
    if letters.is_empty() && block.is_empty() {
        return Ok(false);
    }
    let direct = partial_of(ppr, None, &Theme::default()).look();
    drop(doc);
    let open = t.root_open.clone();
    let changed = rewrite(docx, &style, |ppr, rpr, given| {
        take_block(ppr, &block, &direct, given);
        take_letters(rpr, &letters, given, &open);
    })?;
    // Ce que le style dit maintenant, le paragraphe n'a plus à le répéter.
    let bare = format::rewrite(docx, &[paragraph.to_string()], false, sig, |here, kids| {
        kids.retain(|k| !block.contains(k));
        let mut edits = Edits::new();
        for rpr in own_runs(here) {
            if let Some(new) = shed(here, rpr, &letters)? {
                edits.push((rpr.range(), new));
            }
        }
        if let Some(mark) = w_child(here.p, "pPr").and_then(|n| w_child(n, "rPr"))
            && let Some(new) = shed(here, mark, &letters)?
        {
            set(kids, "rPr", Some(new).filter(|n| !n.is_empty()));
        }
        Ok(edits)
    })?;
    Ok(changed || bare > 0)
}

/// Les réglages de bloc `taken` d'un paragraphe, dont l'allure directe est
/// `direct`, passent au style.
fn take_block(ppr: &mut Vec<Child>, taken: &[Child], direct: &Look, given: &Look) {
    let measured = ParaProps {
        align: direct.align.clone(),
        left: direct.left,
        right: direct.right,
        first: direct.first,
        before: direct.before,
        after: direct.after,
        line: direct.line,
        line_exact: direct.line_exact,
        line_min: direct.line_min,
        ..ParaProps::default()
    };
    apply_over(ppr, &measured, given);
    for (name, text, _) in taken {
        let on = || Some(!matches!(format::attr(text, "w:val"), Some("0" | "false" | "off")));
        match name.as_str() {
            "jc" | "ind" | "spacing" => {}
            "keepNext" => toggle(ppr, name, on(), Some(given.keep_next)),
            "keepLines" => toggle(ppr, name, on(), Some(given.keep_lines)),
            "pageBreakBefore" => toggle(ppr, name, on(), Some(given.page_break_before)),
            "widowControl" => toggle(ppr, name, on(), Some(!given.widow_off)),
            "contextualSpacing" => toggle(ppr, name, on(), Some(given.contextual)),
            "tabs" => {
                let tabs = join_tabs(raw(ppr, "tabs").unwrap_or_default(), text);
                set(ppr, "tabs", Some(tabs));
            }
            _ => set(ppr, name, Some(text.clone())),
        }
    }
}

/// Les taquets `new` s'ajoutent à ceux du style ; à la même place, les nouveaux.
fn join_tabs(old: &str, new: &str) -> String {
    let list = |raw: &str| -> Vec<(i64, String)> {
        raw.split("<w:tab ").skip(1).filter_map(|t| Some(format!("<w:tab {}/>", t.split_once("/>")?.0.trim_end()))).map(|t| (format::attr(&t, "w:pos").and_then(|v| v.trim().parse().ok()).unwrap_or(0), t)).collect()
    };
    let new = list(new);
    let mut all: Vec<(i64, String)> = list(old).into_iter().filter(|(pos, _)| !new.iter().any(|(n, _)| (n - pos).abs() < 10)).collect();
    all.extend(new);
    all.sort_by_key(|(pos, _)| *pos);
    format!("<w:tabs>{}</w:tabs>", all.into_iter().map(|(_, t)| t).collect::<String>())
}

/// Les réglages de caractère `taken` passent au style.
fn take_letters(rpr: &mut Vec<Child>, taken: &[Child], given: &Look, open: &str) {
    let wrapped = xml::under_root(open, &format!("<w:rPr>{}</w:rPr>", taken.iter().map(|k| k.1.as_str()).collect::<String>()));
    let Ok(doc) = xml::parse(&wrapped) else { return };
    let run = partial_of(None, doc.root_element().first_element_child(), &Theme::default()).run;
    let plain = RunProps { b: run.b, i: run.i, u: run.u, size: run.size, font: run.font, color: run.color, ..RunProps::default() };
    apply_style_run(rpr, &plain, given);
    for (name, text, _) in taken {
        let said = match name.as_str() {
            "b" | "bCs" | "i" | "iCs" | "sz" | "szCs" => true,
            "u" => matches!(format::attr(text, "w:val"), None | Some("single" | "none")),
            "color" => plain.color.is_some(),
            // La police d'un thème se nomme par son rôle.
            "rFonts" => plain.font.is_some(),
            _ => false,
        };
        if !said {
            set(rpr, name, Some(text.clone()));
        }
    }
}

/// Les mises en forme des passages du paragraphe, hors du texte barré et des
/// zones de texte qu'il porte.
fn own_runs<'a, 'i>(here: &Here<'a, 'i>) -> Vec<Node<'a, 'i>> {
    let own = |r: &Node| !r.ancestors().skip(1).take_while(|a| *a != here.p).any(|a| is_w(a, "p") || RevKind::of(a).is_some_and(RevKind::removes));
    here.p.descendants().filter(|n| is_w(*n, "r")).filter(own).filter_map(|r| w_child(r, "rPr")).collect()
}

/// `rpr` sans ce que le style vient de prendre, ou `None` s'il n'en disait
/// rien. Un suivi de mise en forme qui ne change plus rien s'en va aussi.
fn shed(here: &Here, rpr: Node, taken: &[Child]) -> Result<Option<String>> {
    let (mut kids, change) = children_of(here.open, &here.src[rpr.range()])?;
    let had = kids.len();
    kids.retain(|k| !taken.contains(k));
    if kids.len() == had {
        return Ok(None);
    }
    let marks = ["ins", "del", "moveFrom", "moveTo"];
    let now: String = kids.iter().filter(|k| !marks.contains(&k.0.as_str())).map(|k| k.1.as_str()).collect();
    let mut inner = ordered(kids, RPR_ORDER);
    if let Some(c) = change
        && !format::undone(here.open, &c, &now)?
    {
        inner.push_str(&c);
    }
    Ok(Some(if inner.is_empty() { inner } else { format!("<w:rPr>{inner}</w:rPr>") }))
}

/// Réécrit un style : `change(bloc, caractères, ce qu'il reçoit de ses parents)`.
/// Son jumeau de caractère (« Titre 1 Car »), que Word tient à la même allure,
/// le suit.
pub(crate) fn rewrite(docx: &mut Docx, style: &str, change: impl FnOnce(&mut Vec<Child>, &mut Vec<Child>, &Look)) -> Result<bool> {
    let missing = || DocxError(format!("style absent du document : {style}"));
    let src = docx.part(STYLES)?.ok_or_else(missing)?;
    let sheet = docx.sheet()?;
    let given = sheet.styles().under(style);
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let Some(node) = find(&doc, "paragraph", style) else {
        // Word donne le style ordinaire même aux documents qui ne le définissent pas.
        let end = src.rfind("</w:styles>").filter(|_| style == "Normal" && sheet.styles().default_style().is_none()).ok_or_else(missing)?;
        drop(doc);
        let made = r#"<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>"#;
        docx.set_part(STYLES, format!("{}{made}{}", &src[..end], &src[end..]));
        rewrite(docx, style, change)?;
        return Ok(true);
    };
    let open = xml::open_tag(&src, doc.root_element());
    let read = |n: Node, tag: &str| children_of(&open, w_child(n, tag).map_or("", |c| &src[c.range()])).map(|(kids, _)| kids);
    let (mut ppr, mut rpr) = (read(node, "pPr")?, read(node, "rPr")?);
    let had = rpr.clone();
    change(&mut ppr, &mut rpr, &given);
    let letters = ordered(rpr, RPR_ORDER);
    let mut edits = vec![put(node, &ordered(ppr, PPR_ORDER), &letters)?];
    let twin = w_child(node, "link").and_then(|n| w_attr(n, "val")).and_then(|id| find(&doc, "character", id));
    if let Some(twin) = twin
        && read(twin, "rPr")? == had
    {
        edits.push(put(twin, "", &letters)?);
    }
    let out = xml::splice(&src, edits)?;
    let changed = out != src;
    docx.set_part(STYLES, out);
    Ok(changed)
}

fn find<'a, 'i>(doc: &'a Document<'i>, kind: &str, id: &str) -> Option<Node<'a, 'i>> {
    doc.root_element().children().find(|n| is_w(*n, "style") && w_attr(*n, "type").unwrap_or("paragraph") == kind && w_attr(*n, "styleId") == Some(id))
}

/// L'épissure qui donne au style ses propriétés de bloc, puis de caractère,
/// dans l'ordre que Word exige.
fn put(style: Node, ppr: &str, rpr: &str) -> Result<(Range<usize>, String)> {
    let old: Vec<Range<usize>> = ["pPr", "rPr"].iter().filter_map(|t| w_child(style, t)).map(|n| n.range()).collect();
    let at = match (old.iter().map(|r| r.start).min(), old.iter().map(|r| r.end).max()) {
        (Some(from), Some(to)) => from..to,
        _ => xml::inner_range(style).map(|r| r.end..r.end).ok_or_else(|| DocxError("style illisible".into()))?,
    };
    let wrap = |tag: &str, inner: &str| if inner.is_empty() { String::new() } else { format!("<w:{tag}>{inner}</w:{tag}>") };
    Ok((at, format!("{}{}", wrap("pPr", ppr), wrap("rPr", rpr))))
}
