//! Collage riche : des morceaux de texte mis en forme (gras, italique,
//! souligné, exposant, indice) et des équations en LaTeX, sur un ou
//! plusieurs paragraphes. Le panneau extrait les morceaux du presse-papiers
//! (HTML de Word, d'une page web, d'un PDF ou d'Atelier) ; tout ce qui
//! touche le XML se fait ici. En suivi, le collage est une insertion suivie
//! signée, comme la frappe ; chaque nouveau paragraphe naît d'une coupe
//! suivie (Entrée).

use crate::edit::{END, insert_raw, link_at, run_len, run_starts, run_xml, target, toks_of};
use crate::story::{local_index, ranked};
use crate::{Docx, Result, Signature, batch, err, math, structure, walk, xml};
use serde::{Deserialize, Serialize};

/// Un morceau collé : du texte et sa mise en forme, ou une équation.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct RunIn {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub b: bool,
    #[serde(default)]
    pub i: bool,
    #[serde(default)]
    pub u: bool,
    #[serde(default)]
    pub sup: bool,
    #[serde(default)]
    pub sub: bool,
    /// Équation (LaTeX) : convertie en équation Word native.
    #[serde(default)]
    pub latex: Option<String>,
}

impl RunIn {
    /// Rien à écrire.
    pub(crate) fn is_blank(&self) -> bool {
        self.text.is_empty() && self.latex.is_none()
    }
}

#[derive(Debug, Serialize)]
pub struct Pasted {
    /// Paragraphe et position juste après le collage (pour le curseur).
    pub paragraph: String,
    pub at: usize,
    pub changes: Vec<u32>,
}

/// `p12` (ou `n1.p0`) : la forme par rang, seule à suivre une coupe.
fn by_rank(docx: &mut Docx, paragraph: &str) -> Result<String> {
    let (story, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    match local_index(&walk::paragraphs_in(&doc, &story.scope), &story.local) {
        Some(k) => Ok(ranked(paragraph, k)),
        None => err(format!("paragraphe {paragraph} introuvable")),
    }
}

/// Paragraphe suivant (celui qu'une coupe vient de créer), d'après son rang.
pub(crate) fn next_rank(id: &str) -> String {
    let k: usize = id.rsplit(['.', 'p']).next().and_then(|n| n.parse().ok()).unwrap_or(0);
    ranked(id, k + 1)
}

/// Ce qui entoure l'endroit où l'on colle.
struct Spot {
    /// Balise racine de la partie (espaces de noms).
    root: String,
    /// `w:rPr` du run qui contient la position, sinon de celui qui y finit
    /// ou y commence ; `None` sans texte voisin.
    near: Option<String>,
    /// Mise en forme de la marque de paragraphe.
    mark: String,
}

fn spot(docx: &mut Docx, paragraph: &str, at: usize) -> Result<Spot> {
    let (_, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    let root = xml::open_tag(&src, doc.root_element());
    let t = target(&src, &doc, paragraph)?;
    let starts = run_starts(&t);
    let span = |ri: usize| starts[ri].map(|s| (s, s + run_len(&t, ri)));
    let n = t.inline.runs.len();
    let inside = (0..n).find(|&ri| span(ri).is_some_and(|(s, e)| s < at && at < e));
    let before = || (0..n).rev().find(|&ri| span(ri).is_some_and(|(s, e)| e == at && e > s));
    let after = || (0..n).find(|&ri| span(ri).is_some_and(|(s, _)| s == at));
    // Au bord d'un lien, on colle à côté : l'autre voisin d'abord.
    let left = t.links_left(at, at);
    let plain = |ri: &usize| link_at(&left, &t.inline.runs[*ri].range).is_none();
    let pick = inside.or_else(|| before().filter(plain)).or_else(|| after().filter(plain)).or_else(before).or_else(after);
    let near = pick.map(|ri| t.rpr_beside(ri, &left)).transpose()?;
    Ok(Spot { root, near, mark: t.mark_rpr })
}

fn struck_after(docx: &mut Docx, paragraph: &str, at: usize) -> Result<bool> {
    let (_, src) = docx.story_src(paragraph)?;
    let doc = xml::parse(&src)?;
    Ok(target(&src, &doc, paragraph)?.struck_after(at))
}

/// Colle `paragraphs` (des morceaux par paragraphe) à la position `at` de
/// `paragraph` : le premier se glisse à cet endroit, chacun des suivants
/// naît d'une coupe. Toutes les équations sont vérifiées avant d'écrire.
pub fn insert_runs(docx: &mut Docx, paragraph: &str, at: usize, paragraphs: &[Vec<RunIn>], tracked: bool, sig: &Signature) -> Result<Pasted> {
    if paragraphs.iter().flatten().all(RunIn::is_blank) && paragraphs.len() < 2 {
        return err("rien à coller");
    }
    let first = by_rank(docx, paragraph)?;
    lay(docx, &first, at, paragraphs, Ink::Near, tracked, sig)
}

/// La mise en forme sur laquelle on écrit.
#[derive(Clone, Copy)]
pub(crate) enum Ink<'a> {
    /// Celle du texte voisin.
    Near,
    /// Celle du texte qu'on vient de remplacer. En suivi, il est encore là,
    /// barré : on écrit après lui. `typed` : une frappe, qui la garde telle
    /// quelle ; un collage y pose son gras, son italique…
    Over { rpr: &'a str, typed: bool },
}

/// [`insert_runs`] à partir du paragraphe `first`, désigné par son rang.
pub(crate) fn lay(docx: &mut Docx, first: &str, at: usize, paragraphs: &[Vec<RunIn>], ink: Ink, tracked: bool, sig: &Signature) -> Result<Pasted> {
    if paragraphs.len() >= batch::FEW
        && let Some(done) = batch::near(docx, first, |small, here| lay(small, here, at, paragraphs, ink, tracked, sig))?
    {
        return Ok(done);
    }
    for (n, l) in paragraphs.iter().flatten().filter_map(|r| r.latex.as_ref()).enumerate() {
        math::check_latex(l).map_err(|e| crate::DocxError(format!("équation {} du collage : {e}", n + 1)))?;
    }
    // Un paragraphe né vide d'une coupe n'a pas de texte voisin : le collage
    // y garde la mise en forme de l'endroit où l'on colle.
    let base = match ink {
        Ink::Over { rpr, .. } => rpr.to_string(),
        Ink::Near => {
            let here = spot(docx, first, at)?;
            here.near.unwrap_or(here.mark)
        }
    };
    let place = match ink {
        Ink::Over { .. } if tracked && struck_after(docx, first, at)? => END,
        _ => at,
    };
    // Les coupes d'abord, dans le texte d'origine (jamais dans le collage
    // qu'on vient d'écrire) : le premier paragraphe garde le début, le
    // dernier la fin, ceux du milieu naissent vides.
    let mut ids = vec![first.to_string()];
    let mut changes = Vec::new();
    for k in 1..paragraphs.len() {
        let prev = ids[k - 1].clone();
        changes.extend(structure::split(docx, &prev, if k == 1 { place } else { 0 }, tracked, sig)?);
        ids.push(next_rank(&prev));
    }
    let mut p = first.to_string();
    let mut pos = at;
    for (k, runs) in paragraphs.iter().enumerate() {
        if k > 0 {
            p = ids[k].clone();
            pos = 0;
        }
        if runs.iter().all(RunIn::is_blank) {
            continue;
        }
        let Spot { root, near, .. } = spot(docx, &p, pos)?;
        let rpr = near.filter(|_| matches!(ink, Ink::Near)).unwrap_or_else(|| base.clone());
        let mut raw = String::new();
        let mut len = 0;
        for r in runs {
            if let Some(l) = &r.latex {
                let omml = math::from_latex(l);
                len += math::text_of(&omml).chars().count();
                raw.push_str(&omml);
            } else if !r.text.is_empty() {
                let (props, text) = match ink {
                    // Un passage à la ligne tapé reste dans le paragraphe.
                    Ink::Over { typed: true, .. } => (rpr.clone(), r.text.clone()),
                    // Une fin de ligne isolée devient une espace : les
                    // paragraphes viennent de la liste, pas du texte.
                    _ => (crate::format::paste_rpr(&root, &rpr, r.b, r.i, r.u, r.sup, r.sub && !r.sup)?, r.text.replace(['\r', '\n'], " ")),
                };
                raw.push_str(&run_xml("<w:r>", &props, &toks_of(&text), false));
                len += text.chars().count();
            }
        }
        if raw.is_empty() {
            continue;
        }
        changes.extend(insert_raw(docx, &p, if k == 0 { place } else { pos }, &raw, tracked, sig)?.changes);
        pos += len;
    }
    changes.sort_unstable();
    changes.dedup();
    Ok(Pasted { paragraph: p, at: pos, changes })
}
