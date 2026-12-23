//! Les paragraphes que Word n'a pas encore : d'abord vides, chacun à sa place,
//! sur le modèle d'un autre. Refusé, un paragraphe né ainsi part sans rien
//! changer à ses voisins.

use crate::edit::{fresh_para_id, next_ids};
use crate::structure::{marker, strike_mark};
use crate::xml::{self, W14, is_w, open_tag, w_child};
use crate::{Docx, Result, Signature, walk};
use roxmltree::Node;

/// Un paragraphe à faire naître dans le corps du document.
#[derive(Debug, Clone, Copy)]
pub(super) struct Seed {
    /// Le paragraphe qu'il suit, par son rang (dans un tableau : il suit le
    /// tableau) ; `None` : en tête.
    pub after: Option<usize>,
    /// Celui dont il prend le style et la mise en forme.
    pub like: usize,
}

/// Les rangs d'après.
#[derive(Debug, Default)]
pub(super) struct Sown {
    /// De chaque paragraphe né, dans l'ordre demandé.
    pub new: Vec<usize>,
    /// De chaque paragraphe qui était là.
    pub old: Vec<usize>,
}

/// Ceux qui suivent un même paragraphe gardent leur ordre.
pub(super) fn sow(docx: &mut Docx, seeds: &[Seed], sig: &Signature) -> Result<Sown> {
    let (story, src) = docx.story_src("p0")?;
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let paras = walk::paragraphs_in(&doc, &story.scope);
    let whole = |p: usize| paras[p].node.ancestors().filter(|a| is_w(*a, "tbl")).last().unwrap_or(paras[p].node).range();
    let place = |s: &Seed| s.after.map_or_else(|| whole(0).start, |p| whole(p).end);
    let mut order: Vec<usize> = (0..seeds.len()).collect();
    order.sort_by_key(|&k| place(&seeds[k]));

    // À la toute fin, c'est la marque du dernier paragraphe qui naît : le
    // dernier venu garde celle d'avant.
    let end = paras.last().map(|p| p.node.range().end);
    let ends = order.last().is_some_and(|&k| Some(place(&seeds[k])) == end);
    let ids = next_ids(docx, seeds.len() as u32)?;
    let mut sown = Sown { new: vec![0; seeds.len()], old: Vec::with_capacity(paras.len()) };
    let mut edits = Vec::with_capacity(seeds.len());
    for (n, &k) in order.iter().enumerate() {
        let at = place(&seeds[k]);
        let like = paras[seeds[k].like].node;
        let pid = fresh_para_id(docx, &format!("{k}/{n}{}{}", ids[k], sig.date))?;
        let open = match like.attribute((W14, "paraId")) {
            Some(old) => open_tag(&src, like).replace(&format!("w14:paraId=\"{old}\""), &format!("w14:paraId=\"{pid}\"")),
            None => open_tag(&src, like),
        };
        let mark = if ends && n + 1 == order.len() { String::new() } else { marker("ins", ids[k], sig) };
        edits.push((at..at, format!("{open}{}</w:p>", dressed(&src, like, &mark))));
        sown.new[k] = paras.partition_point(|p| p.node.range().start < at) + n;
    }
    if let (Some(&k), Some(last)) = (order.last().filter(|_| ends), paras.last()) {
        edits.push(strike_mark(&src, last.node, &marker("ins", ids[k], sig)));
    }
    let places: Vec<usize> = order.iter().map(|&k| place(&seeds[k])).collect();
    sown.old = (0..paras.len()).map(|p| p + places.partition_point(|&at| at <= paras[p].node.range().start)).collect();
    let out = xml::splice(&src, edits)?;
    drop(doc);
    docx.set_part(&story.part, out);
    Ok(sown)
}

/// Les propriétés d'un paragraphe pareil à `like`, sans ce qui n'est qu'à lui
/// (section, saut de page) ; sa marque a la mise en forme de son texte.
fn dressed(src: &str, like: Node, mark: &str) -> String {
    const OWN: [&str; 5] = ["rPr", "sectPr", "pPrChange", "pageBreakBefore", "framePr"];
    const TRACKED: [&str; 5] = ["ins", "del", "moveFrom", "moveTo", "rPrChange"];
    let inner = |n: Option<Node>, skip: &[&str]| -> String { n.iter().flat_map(|n| n.children()).filter(|c| c.is_element() && !skip.iter().any(|k| is_w(*c, k))).map(|c| &src[c.range()]).collect() };
    let ppr = w_child(like, "pPr");
    let size = |r: &Node| r.children().filter(|t| is_w(*t, "t")).filter_map(|t| t.text()).map(str::len).sum::<usize>();
    let ink = like.descendants().filter(|n| is_w(*n, "r")).max_by_key(size).filter(|r| size(r) > 0);
    let look = match ink {
        Some(run) => inner(w_child(run, "rPr"), &TRACKED),
        None => inner(ppr.and_then(|n| w_child(n, "rPr")), &TRACKED),
    };
    format!("<w:pPr>{}<w:rPr>{mark}{look}</w:rPr></w:pPr>", inner(ppr, &OWN))
}
