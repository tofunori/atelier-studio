//! Les marges de la page, comme la règle de Word les pose.

use crate::sections::{self, Sect};
use crate::xml::{self, is_w};
use crate::{DOCUMENT, Docx, Result, err};
use serde::{Deserialize, Serialize};

/// Marges en points ; celle qui manque ne change pas.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
pub struct Margins {
    pub top: Option<f32>,
    pub right: Option<f32>,
    pub bottom: Option<f32>,
    pub left: Option<f32>,
}

/// Pose ces marges à la section du paragraphe `at` (sans lui, à la dernière), et
/// à toutes celles qui avaient la même page et les mêmes marges. Rend le nombre
/// de sections changées.
pub fn set_margins(docx: &mut Docx, at: Option<&str>, m: &Margins) -> Result<usize> {
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let sects = sections::all(&doc);
    if sects.last().is_none_or(|n| !n.parent().is_some_and(|b| is_w(b, "body"))) {
        return err("document sans section");
    }
    let here = at.map_or(Ok(sects.len() - 1), |p| sections::rank_of(&doc, &sects, p))?;
    let read: Vec<Sect> = sects.iter().map(|s| Sect::read(&src, *s)).collect();
    let page = |s: &Sect| (s.size(), s.margins());
    let mut edits = Vec::new();
    for (node, sect) in sects.iter().zip(&read).filter(|(_, s)| page(s) == page(&read[here])) {
        let mut new = sect.clone();
        if new.set_margins(m)? {
            edits.push((node.range(), new.write()));
        }
    }
    let n = edits.len();
    drop(doc);
    if n > 0 {
        docx.set_part(DOCUMENT, xml::splice(&src, edits)?);
    }
    Ok(n)
}
