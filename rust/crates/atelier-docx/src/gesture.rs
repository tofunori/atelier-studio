//! Ce qu'on a fait d'une image ou d'une équation, relu dans ses suivis. Un seul
//! geste en pose plusieurs : l'ancienne place et la nouvelle, la ligne ouverte
//! pour un objet, chaque signe d'une équation. Ils portent ici le même `group`,
//! l'identifiant du suivi qui parle pour tous, et se décident d'un coup.

use crate::erase::neighbour;
use crate::math::is_equation;
use crate::model::{Change, Para, Segment};
use crate::table_move::MOVED;
use crate::walk::{Piece, mark_rev};
use crate::xml::is_w;
use crate::{Docx, Result};
use roxmltree::Node;
use std::collections::{HashMap, HashSet};

/// Noms des gestes que dit un seul suivi.
const IMAGE: &str = "image";
const EQUATION: &str = "équation";
const CORRECTED: &str = "équation modifiée";
const STRUCK: &str = "équation supprimée";
pub(crate) const SHIFTED: &str = "équation déplacée";

/// Ce suivi parle-t-il pour tout son geste ?
pub(crate) fn speaks(c: &Change) -> bool {
    c.group == Some(c.id) && [MOVED, IMAGE, EQUATION, CORRECTED, STRUCK, SHIFTED].contains(&c.text.as_str())
}

/// Parle-t-il pour une équation ajoutée, corrigée ou supprimée sur place ?
pub(crate) fn rewrites(c: &Change) -> bool {
    speaks(c) && [EQUATION, CORRECTED, STRUCK].contains(&c.text.as_str())
}

/// Les marques posées dans une équation : celles de sa version d'avant et celles
/// de la nouvelle, si elle les a.
pub(crate) struct Marked {
    before: Option<Vec<u32>>,
    now: Option<Vec<u32>>,
}

/// Les équations retouchées signe par signe dans une ligne.
pub(crate) fn marked(pieces: &[Piece]) -> impl Iterator<Item = Marked> {
    let place = |p: &Piece| p.math.as_ref().map(|f| f.at.start);
    pieces.chunk_by(move |a, b| place(a).is_some() && place(a) == place(b)).filter(|eq| eq.iter().any(|p| !p.inner_revs.is_empty())).map(|eq| {
        let version = |removed: bool| eq.iter().find(|p| p.rev.is_some_and(|(kind, _)| kind.removes()) == removed).map(|p| p.inner_revs.iter().map(|(id, _)| *id).collect());
        Marked { before: version(true), now: version(false) }
    })
}

/// Groupe les suivis d'un texte par geste ; `by_id` : leur rang dans `changes`.
pub(crate) fn pair(paragraphs: &[Para], marked: &[Marked], by_id: &HashMap<u32, usize>, changes: &mut [Change]) {
    // L'objet que porte chaque suivi qui ne porte que lui.
    let mut held: HashMap<u32, Option<&Segment>> = HashMap::new();
    for p in paragraphs {
        for s in &p.segments {
            if let Some(id) = s.change {
                held.entry(id).and_modify(|h| *h = None).or_insert(Some(s).filter(|s| s.media.is_some() || s.latex.is_some()));
            }
        }
        held.extend(p.mark_change.map(|id| (id, None)));
    }
    for id in marked.iter().flat_map(|m| [&m.before, &m.now]).flatten().flatten() {
        held.remove(id);
    }
    let held: HashMap<u32, &Segment> = held.into_iter().filter_map(|(id, s)| Some((id, s?))).collect();
    shifted(&held, changes);
    vacated(paragraphs, by_id, changes);
    laid(paragraphs, changes);
    for m in marked {
        retouched(m, by_id, changes);
    }
    // Une équation ajoutée ou barrée d'un bloc.
    for c in changes.iter_mut().filter(|c| c.group.is_none() && held.get(&c.id).is_some_and(|s| s.latex.is_some())) {
        let name = match c.kind.as_str() {
            "ins" => EQUATION,
            "del" => STRUCK,
            _ => continue,
        };
        c.text = name.into();
        c.group = Some(c.id);
    }
}

/// Un objet passé d'un endroit du texte à un autre : barré ici, ajouté là par le
/// même auteur. Une image se reconnaît à son fichier ; la même équation peut se
/// lire en dix endroits, et il y faut aussi la même seconde.
fn shifted(held: &HashMap<u32, &Segment>, changes: &mut [Change]) {
    let mut same: HashMap<(&str, &str, &str), [Vec<usize>; 2]> = HashMap::new();
    for (i, c) in changes.iter().enumerate().filter(|(_, c)| c.group.is_none()) {
        let side = match c.kind.as_str() {
            "ins" => 0,
            "del" => 1,
            _ => continue,
        };
        let key = match held.get(&c.id) {
            Some(Segment { media: Some(file), .. }) => (c.author.as_str(), file.as_str(), ""),
            Some(Segment { latex: Some(latex), .. }) => (c.author.as_str(), latex.as_str(), c.date.as_str()),
            _ => continue,
        };
        same.entry(key).or_default()[side].push(i);
    }
    let twins: Vec<(usize, usize)> = same.into_values().filter_map(|[new, old]| if let ([new], [old]) = (&new[..], &old[..]) { Some((*new, *old)) } else { None }).collect();
    for (new, old) in twins {
        let lead = changes[new].id;
        if held[&lead].latex.is_some() {
            changes[new].text = SHIFTED.into();
        }
        for i in [new, old] {
            changes[i].group = Some(lead);
        }
    }
}

/// La ligne qu'un objet déplacé laisse vide, barrée avec lui, rejoint son geste.
fn vacated(paragraphs: &[Para], by_id: &HashMap<u32, usize>, changes: &mut [Change]) {
    let at = |id: Option<u32>| by_id.get(&id?).copied();
    for p in paragraphs {
        if let [s] = &p.segments[..]
            && let (Some(old), Some(mark)) = (at(s.change), at(p.mark_change))
            && [old, mark].map(|i| changes[i].kind.as_str()) == ["del", "paragraph-del"]
            && (&changes[old].author, &changes[old].date) == (&changes[mark].author, &changes[mark].date)
            && changes[mark].group.is_none()
        {
            changes[mark].group = changes[old].group;
        }
    }
}

/// Un objet posé seul sur sa ligne, avec les marques des paragraphes ouverts pour
/// lui et le centrage de sa ligne : refusé sans eux, il laisserait une ligne
/// vide. Des images posées d'un même geste se décident chacune à part, chacune
/// avec sa ligne.
fn laid(paragraphs: &[Para], changes: &mut [Change]) {
    let at: HashMap<u32, usize> = changes.iter().enumerate().filter(|(_, c)| c.group.is_none_or(|g| g == c.id)).map(|(i, c)| (c.id, i)).collect();
    let mut uses: HashMap<u32, usize> = HashMap::new();
    for id in paragraphs.iter().flat_map(|p| p.segments.iter().map(|s| s.change).chain([p.mark_change])).flatten() {
        *uses.entry(id).or_default() += 1;
    }
    let one = |id: Option<u32>, kind: &str| at.get(&id.filter(|id| uses[id] == 1)?).copied().filter(|i| changes[*i].kind == kind);
    let object = |p: &Para| match &p.segments[..] {
        [s] if s.media.is_some() || s.latex.is_some() => one(s.change, "ins"),
        _ => None,
    };
    let mark = |p: &Para| one(p.mark_change, "paragraph-ins");
    let mut found: Vec<(usize, &str, Vec<usize>)> = Vec::new();
    let mut k = 0;
    while k < paragraphs.len() {
        let Some(first) = object(&paragraphs[k]) else {
            k += 1;
            continue;
        };
        let his = |i: &usize| changes[*i].author == changes[first].author;
        let same = |i: &usize| his(i) && changes[*i].date == changes[first].date;
        let objects: Vec<usize> = paragraphs[k..].iter().map_while(|p| object(p).filter(same)).collect();
        let lines = &paragraphs[k..k + objects.len()];
        // Ouverte par une Entrée à la fin d'un texte, sa ligne tient à la marque
        // d'avant ; une ligne vide qu'il avait ouverte lui-même, à la sienne.
        let before = k.checked_sub(1).map(|b| &paragraphs[b]).filter(|q| q.cell == lines[0].cell).and_then(mark).filter(same);
        let own = lines.iter().filter_map(|p| mark(p).filter(|i| his(i) && changes[*i].date <= changes[first].date));
        let marks: Vec<usize> = before.into_iter().chain(own).collect();
        for (j, (i, line)) in objects.iter().zip(lines).enumerate() {
            // Seul entre deux moitiés de texte, il a ouvert les deux ; à
            // plusieurs, la dernière marque reste à la coupure du texte.
            let own = if objects.len() == 1 { &marks[..] } else { marks.get(j..=j).unwrap_or_default() };
            let look = changes.iter().position(|c| c.kind == "format" && c.group.is_none() && c.paragraph.as_ref() == Some(&line.id) && !uses.contains_key(&c.id)).filter(same);
            let name = if line.segments[0].media.is_some() { IMAGE } else { EQUATION };
            found.push((*i, name, own.iter().copied().chain(look).collect()));
        }
        k += objects.len();
    }
    for (i, name, rest) in found {
        // Déplacé, il a déjà son geste, que sa ligne rejoint.
        if changes[i].group.is_none() {
            changes[i].text = name.into();
            changes[i].group = Some(changes[i].id);
        }
        for j in rest {
            changes[j].group = changes[i].group;
        }
    }
}

/// Une équation retouchée signe par signe : un geste par auteur.
fn retouched(m: &Marked, by_id: &HashMap<u32, usize>, changes: &mut [Change]) {
    let marks: Vec<usize> = m.now.iter().chain(&m.before).flatten().filter_map(|id| by_id.get(id).copied()).collect();
    // Neuve, elle est à qui a posé son premier signe.
    let added = |i: &&usize| m.before.is_none() && changes[**i].kind == "ins";
    let maker = marks.iter().filter(added).min_by_key(|i| &changes[**i].date).map(|i| changes[*i].author.clone());
    let mut told: HashSet<String> = HashSet::new();
    for first in &marks {
        let author = changes[*first].author.clone();
        if !told.insert(author.clone()) {
            continue;
        }
        let his: Vec<usize> = marks.iter().copied().filter(|i| changes[*i].author == author).collect();
        // Seule sur sa ligne, elle a déjà son geste.
        let lead = his.iter().find_map(|i| changes[*i].group).unwrap_or_else(|| {
            changes[*first].text = match () {
                _ if maker.as_ref() == Some(&author) => EQUATION,
                _ if m.now.is_none() && his.iter().any(|i| changes[*i].kind == "del") => STRUCK,
                _ => CORRECTED,
            }
            .into();
            changes[*first].id
        });
        for i in his {
            changes[i].group = Some(lead);
        }
    }
}

/// Les suivis du même geste que le suivi `id`, posé par `node`, s'il touche une
/// image ou une équation ajoutée ou déplacée.
pub(crate) fn mates(docx: &mut Docx, node: Node, id: u32) -> Result<Vec<u32>> {
    if !["ins", "del", "pPrChange"].iter().any(|t| is_w(node, t)) {
        return Ok(Vec::new());
    }
    let holds = |n: Node| n.descendants().any(|n| is_w(n, "drawing") || is_w(n, "pict") || is_equation(n));
    let line = node.ancestors().find(|a| is_w(*a, "p"));
    // La ligne de ce suivi, ou sa voisine, a-t-elle `what` ?
    let around = |after: bool, what: &dyn Fn(Node) -> bool| line.is_some_and(|p| what(p) || neighbour(p, after, &|_| false).is_some_and(what));
    let near = if node.parent().is_some_and(|r| is_w(r, "rPr") || is_w(r, "pPr")) {
        // La marque d'un paragraphe : l'objet est dans sa ligne ou la suivante.
        around(true, &holds)
    } else if node.ancestors().any(is_equation) {
        // Un signe : son équation n'a d'autres suivis que ceux de sa ligne.
        around(false, &|p| is_w(p, "p") && mark_rev(p).is_some())
    } else {
        holds(node)
    };
    if !near {
        return Ok(Vec::new());
    }
    let changes = docx.model()?.changes;
    let group = changes.iter().find(|c| c.id == id).and_then(|c| c.group);
    Ok(changes.iter().filter(|c| group.is_some() && c.group == group).map(|c| c.id).collect())
}
