//! Le renvoi : ce que dit le .tex, posé dans un Word du manuscrit.
//!
//! On part du Word où la discussion avec le relecteur est la plus avancée,
//! tous ses suivis acceptés : la mise en page, les figures et les commentaires
//! sont déjà là. Chaque paragraphe est comparé au .tex mot à mot (modules
//! `blocks`, `pairs`, `signs`, `diff`), ce qui change s'écrit comme ce Word
//! l'écrit déjà (`voice`), en suivi. Ce qui ne s'écrit pas à coup sûr n'est
//! jamais tu : [`Left`].

mod anchors;
mod aside;
mod blocks;
mod chicago;
mod contents;
mod diff;
mod formula;
mod numbers;
mod pairs;
mod plan;
mod seeds;
mod signs;
mod tables;
mod typed;
mod voice;
mod works;

pub use plan::Left;

use super::tex::TexText;
use crate::format::{self, ParaProps};
use crate::model::DocModel;
use crate::ops::Op;
use crate::paste::RunIn;
use crate::review::{self, Decision};
use crate::{Docx, Result, Signature, batch, equation, err};
use diff::{Change, Lead};
use plan::{New, Plan, missed, plan};
use std::ops::Range;

/// Ce Word, remis au texte du .tex.
pub struct Carried {
    /// Ce qui a changé, en suivi.
    pub tracked: Docx,
    /// Le même, tout accepté.
    pub clean: Docx,
    /// Passages changés, paragraphes ajoutés, paragraphes retirés.
    pub changed: usize,
    pub added: usize,
    pub removed: usize,
    /// Références entrées dans la liste, références sorties.
    pub listed: usize,
    pub unlisted: usize,
    pub left: Vec<Left>,
}

/// Met le texte de `tex` dans `docx`, un Word du manuscrit ; les changements
/// sont signés `sig`.
pub fn carry(docx: &Docx, tex: &TexText, sig: &Signature) -> Result<Carried> {
    let mut tracked = docx.clone();
    review::decide_all(&mut tracked, Decision::Accept, None)?;
    let base = tracked.model()?;
    let styles = format::styles(&mut tracked)?;
    let plan = plan(&base, &styles, tex, &sig.date)?;
    play(&mut tracked, &plan, sig)?;
    anchors::settle(&base, &mut tracked)?;
    let mut clean = tracked.clone();
    review::decide_all(&mut clean, Decision::Accept, None)?;
    let after = clean.model()?;
    check(&base, &tracked, &after)?;
    let mut left = plan.left;
    left.extend(missed(&after, &styles, tex, &sig.date)?);
    let listed = plan.fresh.iter().filter(|f| matches!(f.1, New::Work(..))).count();
    let (changed, added) = (plan.changes.len() + plan.equations.len() + plan.lines.len(), plan.fresh.len() - listed);
    Ok(Carried { tracked, clean, changed, added, removed: plan.removed, listed, unlisted: plan.unlisted, left })
}

/// Pose en suivi ce que prévoit `plan`, de la fin vers le début : une
/// retouche ne déplace pas les suivantes. Ce que Word refuse ne se fait pas.
fn play(docx: &mut Docx, plan: &Plan, sig: &Signature) -> Result<()> {
    let seeds: Vec<_> = plan.fresh.iter().map(|f| f.0).collect();
    let sown = seeds::sow(docx, &seeds, sig)?;
    let id = |p: usize| format!("p{p}");
    let mut steps: Vec<((usize, usize), Vec<Op>)> = Vec::new();
    for (p, latex) in &plan.equations {
        steps.push(((sown.old[*p], 0), vec![Op::ReplaceMath { paragraph: id(sown.old[*p]), index: 0, latex: latex.clone(), stand: Default::default() }]));
    }
    let write = |(p, at): (usize, usize), paragraphs: &[Vec<RunIn>]| Op::InsertRuns { paragraph: id(p), at, paragraphs: paragraphs.to_vec() };
    for (k, (_, new)) in plan.fresh.iter().enumerate() {
        let at = (sown.new[k], 0);
        match new {
            New::Text(lines) => steps.push((at, vec![write(at, lines)])),
            New::Work(runs, linked) => {
                steps.push((at, vec![write(at, std::slice::from_ref(runs))]));
                // Sans son lien, une adresse se lit quand même.
                steps.extend(link(runs).filter(|_| *linked).map(|(place, url)| (at, vec![Op::Link { paragraph: id(at.0), start: place.start, end: place.end, url, text: None }])));
            }
            New::Equation(latex) => {
                equation::insert(docx, &id(sown.new[k]), 0, latex, true, true, sig)?;
            }
        }
    }
    for Lead { para, at, url } in &plan.leads {
        steps.push(((sown.old[*para], at.start), vec![Op::Link { paragraph: id(sown.old[*para]), start: at.start, end: at.end, url: url.clone(), text: None }]));
    }
    for (p, at, with) in &plan.lines {
        let line = id(sown.old[*p]);
        steps.push(((sown.old[*p], at.start), vec![Op::DeleteRange { paragraph: line.clone(), start: at.start, to: line, end: at.end, with: with.clone(), paragraphs: Vec::new() }]));
    }
    for Change { from, to, new, .. } in &plan.changes {
        let at = (sown.old[from.0], from.1);
        let erase = |paragraphs| Op::DeleteRange { paragraph: id(at.0), start: at.1, to: id(sown.old[to.0]), end: to.1, with: String::new(), paragraphs };
        // Des paragraphes entiers, leur dernière marque comprise : ce qui les
        // remplace se joint au suivant, il s'écrit donc à part.
        let apart = from.1 == 0 && to.1 == 0 && from.0 < to.0;
        let blank = new.len() < 2 && new.iter().flatten().all(|r| r.text.is_empty() && r.latex.is_none());
        let ops = if from == to {
            vec![write(at, new)]
        } else if blank {
            vec![erase(Vec::new())]
        } else if from.0 == to.0 {
            // Le neuf après le barré, comme on le lit dans Word.
            vec![write((at.0, to.1), new), erase(Vec::new())]
        } else if apart {
            vec![erase(Vec::new()), write(at, new)]
        } else {
            vec![erase(new.clone())]
        };
        steps.push((at, ops));
    }
    // Un titre, puis ceux d'une même liste ensemble, une fois leur texte
    // écrit.
    for (k, style) in &plan.styles {
        let props = ParaProps { style: Some(style.clone()), ..ParaProps::default() };
        steps.push(((sown.new[*k], 0), vec![Op::FormatParagraph { paragraph: id(sown.new[*k]), props }]));
    }
    for (set, items) in plan.lists.values() {
        let paragraphs = items.iter().map(|&k| id(sown.new[k])).collect();
        steps.push(((sown.new[items[0]], 0), vec![Op::List { paragraphs, set: *set }]));
    }
    steps.sort_by_key(|s| std::cmp::Reverse(s.0));
    each(docx, &steps.into_iter().map(|s| s.1).collect::<Vec<_>>(), sig)
}

/// Joue ces retouches dans l'ordre, chacune en entier ou pas du tout.
fn each(docx: &mut Docx, mut steps: &[Vec<Op>], sig: &Signature) -> Result<()> {
    while !steps.is_empty() {
        let ops: Vec<Op> = steps.iter().flatten().cloned().collect();
        let Err((at, why)) = batch::steps(docx, &ops, true, sig) else { break };
        let mut end = 0;
        let refused = steps.iter().position(|s| {
            end += s.len();
            at < end
        });
        let Some(k) = refused else { return Err(why) };
        batch::steps(docx, &ops[..end - steps[k].len()], true, sig).map_err(|e| e.1)?;
        steps = &steps[k + 1..];
    }
    Ok(())
}

/// L'adresse qui finit une référence, et sa place.
fn link(runs: &[RunIn]) -> Option<(Range<usize>, String)> {
    let text: String = runs.iter().map(|r| r.text.as_str()).collect();
    let at = text.rfind(" http")? + 1;
    let url = text[at..].trim_end_matches('.');
    let start = text[..at].chars().count();
    Some((start..start + url.chars().count(), url.into()))
}

/// Rien de perdu : tout refusé, on retrouve le Word de départ ; tous les
/// commentaires sont là.
fn check(base: &DocModel, tracked: &Docx, clean: &DocModel) -> Result<()> {
    let mut back = tracked.clone();
    review::decide_all(&mut back, Decision::Reject, None)?;
    let back = back.model()?;
    if !base.paragraphs.iter().map(|p| &p.text).eq(back.paragraphs.iter().map(|p| &p.text)) {
        return err("le renvoi changerait plus que prévu dans ce Word : rien n'a été écrit");
    }
    if !base.comments.iter().map(|c| c.id).eq(clean.comments.iter().map(|c| c.id)) {
        return err("le renvoi perdrait un commentaire : rien n'a été écrit");
    }
    Ok(())
}
