//! Les marges de la page, comme la règle de Word les pose.

use crate::format::attrs;
use crate::layout::twips;
use crate::xml::{self, is_w, w_child};
use crate::{Docx, DocxError, Result, err};
use roxmltree::Node;
use serde::{Deserialize, Serialize};
use std::ops::Range;

/// Marges en points ; celle qui manque ne change pas.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
pub struct Margins {
    pub top: Option<f32>,
    pub right: Option<f32>,
    pub bottom: Option<f32>,
    pub left: Option<f32>,
}

/// Ce que Word laisse au moins au texte, en points.
const ROOM: f32 = 36.0;
/// Ce qui suit `w:pgMar` dans une section (CT_SectPr).
const AFTER: &[&str] = &[
    "paperSrc", "pgBorders", "lnNumType", "pgNumType", "cols", "formProt", "vAlign", "noEndnote", "titlePg", "textDirection", "bidi", "rtlGutter", "docGrid", "printerSettings", "sectPrChange",
];

/// Une section telle qu'écrite : sa page (et sa reliure), puis ses marges,
/// celles de Word quand elle n'en dit rien.
fn read(sect: Node) -> ([f32; 3], [f32; 4]) {
    let (size, mar) = (w_child(sect, "pgSz"), w_child(sect, "pgMar"));
    let get = |n: Option<Node>, a: &str, d: f32| n.and_then(|n| twips(n, a)).unwrap_or(d);
    ([get(size, "w", 612.0), get(size, "h", 792.0), get(mar, "gutter", 0.0)], ["top", "right", "bottom", "left"].map(|a| get(mar, a, 72.0)))
}

/// Pose ces marges à la dernière section, celle que montre la page, et à
/// toutes celles qui avaient la même page et les mêmes marges. Rend le nombre
/// de sections changées.
pub fn set_margins(docx: &mut Docx, m: &Margins) -> Result<usize> {
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let body = w_child(doc.root_element(), "body").ok_or_else(|| DocxError("document sans corps".into()))?;
    // L'état d'avant un suivi (`w:sectPrChange`) porte aussi une section.
    let sections: Vec<Node> = body.descendants().filter(|n| is_w(*n, "sectPr") && !n.ancestors().any(|a| is_w(a, "sectPrChange"))).collect();
    let Some(last) = sections.last().copied().filter(|n| n.parent() == Some(body)) else { return err("document sans section") };
    let (page, old) = read(last);
    let [width, height, gutter] = page;
    let wanted = [m.top, m.right, m.bottom, m.left.map(|v| v - gutter)];
    let new: [f32; 4] = std::array::from_fn(|k| wanted[k].map_or(old[k].abs(), |v| v.max(0.0)));
    if width - gutter - new[1] - new[3] < ROOM || height - new[0] - new[2] < ROOM {
        return err("ces marges ne laissent pas de place au texte");
    }
    if (0..4).all(|k| new[k] == old[k].abs()) {
        return Ok(0);
    }
    let mut edits: Vec<(Range<usize>, String)> = Vec::new();
    for sect in sections.into_iter().filter(|s| read(*s) == (page, old)) {
        let mar = w_child(sect, "pgMar");
        let own = mar.map(|n| attrs(xml::start_tag(&src, n))).unwrap_or_default();
        let sides = ["w:top", "w:right", "w:bottom", "w:left"];
        let mut all: Vec<(&str, String)> = sides
            .iter()
            .enumerate()
            // Négative en haut ou en bas : fixe, l'en-tête ne la pousse pas.
            .map(|(k, a)| (*a, ((new[k] * 20.0).round() as i32 * if old[k] < 0.0 { -1 } else { 1 }).to_string()))
            .collect();
        for (a, v) in [("w:header", "720"), ("w:footer", "720"), ("w:gutter", "0")] {
            all.push((a, own.iter().find(|(n, _)| *n == a).map_or(v, |(_, v)| v).to_string()));
        }
        let new = format!("<w:pgMar{}/>", all.iter().map(|(a, v)| format!(" {a}=\"{v}\"")).collect::<String>());
        match (mar, sect.children().find(|n| AFTER.iter().any(|a| is_w(*n, a)))) {
            (Some(n), _) => edits.push((n.range(), new)),
            (None, Some(next)) => edits.push((next.range().start..next.range().start, new)),
            (None, None) => match xml::inner_range(sect) {
                Some(r) => edits.push((r.end..r.end, new)),
                None => edits.push((sect.range(), format!("{}{new}</w:sectPr>", xml::open_tag(&src, sect)))),
            },
        }
    }
    let n = edits.len();
    drop(doc);
    let out = xml::splice(&src, edits)?;
    docx.set_part(crate::DOCUMENT, out);
    Ok(n)
}
