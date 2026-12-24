//! Un en-tête à trois places (à gauche, au milieu, à droite) sur des pages de
//! largeurs différentes. Ses taquets sont comptés pour la page debout : couchée,
//! la page les garderait et l'en-tête s'arrêterait aux deux tiers. On les remplace
//! par des tabulations de position (`w:ptab`), que Word mesure sur chaque page.
//! Debout, rien ne bouge.

use crate::layout::{Look, Tab};
use crate::story::Scope;
use crate::walk::{ParaRef, paragraphs_in};
use crate::xml::{self, is_w};
use crate::{Docx, Result};
use roxmltree::Node;

/// Deux longueurs égales, à l'arrondi près d'un taquet posé à la main.
fn near(a: f32, b: f32) -> bool {
    (a - b).abs() < 2.0
}

/// Ce que devient chaque tabulation d'un paragraphe réglé pour un texte large de
/// `width` ; `None` : ses taquets disent autre chose.
fn places<'a>(look: &'a Look, count: usize, width: f32) -> Option<Vec<&'a Tab>> {
    let set_in = [look.left, look.first, look.right].into_iter().flatten().any(|x| x != 0.0);
    if set_in || matches!(look.align.as_deref(), Some("center" | "right")) {
        return None;
    }
    let holds = |t: &&Tab| match t.align {
        Some("center") => near(t.pos, width / 2.0),
        Some("right") => near(t.pos, width),
        _ => false,
    };
    let stops: Vec<&Tab> = look.tabs.iter().take(count).filter(holds).collect();
    (stops.len() == count).then_some(stops)
}

/// Fait tenir aux marges de leur page les en-têtes et les pieds réglés pour un
/// texte large de l'une de ces `widths`, en points.
pub(crate) fn hold(docx: &mut Docx, widths: &[f32]) -> Result<()> {
    let sheet = docx.sheet()?;
    for part in docx.story_parts() {
        if !part.starts_with("word/header") && !part.starts_with("word/footer") {
            continue;
        }
        let Some(src) = docx.part(&part)?.filter(|s| s.contains("<w:tab/>")) else { continue };
        let doc = xml::parse(&src)?;
        let mut edits = Vec::new();
        for ParaRef { node, cell, .. } in paragraphs_in(&doc, &Scope::Root) {
            let typed: Vec<Node> = node.descendants().filter(|n| is_w(*n, "tab") && n.parent().is_some_and(|r| is_w(r, "r"))).collect();
            if cell.is_some() || typed.is_empty() {
                continue;
            }
            let look = sheet.styles.paragraph(node);
            let Some(stops) = widths.iter().find_map(|w| places(&look, typed.len(), *w)) else { continue };
            edits.extend(typed.iter().zip(stops).map(|(n, stop)| {
                let leader = stop.leader.filter(|l| *l != "heavy").unwrap_or("none");
                (n.range(), format!("<w:ptab w:relativeTo=\"margin\" w:alignment=\"{}\" w:leader=\"{leader}\"/>", stop.align.unwrap_or("left")))
            }));
        }
        drop(doc);
        if !edits.is_empty() {
            docx.set_part(&part, xml::splice(&src, edits)?);
        }
    }
    Ok(())
}
