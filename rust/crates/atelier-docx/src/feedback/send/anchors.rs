//! Un commentaire reste sur son passage quand ce passage est récrit.
//!
//! Word laisse ses bornes autour des mots barrés : la retouche acceptée, il
//! n'entoure plus rien. Il passe ici sur les mots qui les remplacent : tout
//! l'ajout s'il tient dans une phrase, sinon la phrase neuve qui ressemble le
//! plus à la sienne.

use crate::comments::{self, Move};
use crate::feedback::word::sentences_in;
use crate::model::{DocModel, Para};
use crate::{Docx, Result};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;

/// Un morceau du texte suivi.
struct Bit {
    para: usize,
    /// Ses caractères dans le texte courant du paragraphe ; vide s'il est
    /// barré.
    now: Range<usize>,
    /// Ses caractères dans le texte de départ, à plat ; vide s'il est neuf.
    was: Range<usize>,
    /// La retouche dont il fait partie ; aucune : gardé.
    change: Option<usize>,
}

/// Une phrase du texte courant : son paragraphe, ses caractères.
type Place = (usize, Range<usize>);

/// Une phrase dit la même chose qu'une autre.
const ALIKE: f64 = 0.5;
/// En dessous, elle ne lui ressemble pas.
const APART: f64 = 0.2;

struct Text<'a> {
    now: &'a DocModel,
    /// Le texte de départ, une marque par paragraphe.
    was: Vec<char>,
    /// Ses phrases.
    sentences: Vec<Range<usize>>,
    bits: Vec<Bit>,
}

/// Pose sur les mots neufs les commentaires dont les mots sont partis.
/// `base` : le texte avant les retouches suivies de `docx`.
pub(super) fn settle(base: &DocModel, docx: &mut Docx) -> Result<()> {
    let now = docx.model()?;
    let Some(text) = Text::new(base, &now) else { return Ok(()) };
    let mut spans: BTreeMap<u32, Range<usize>> = BTreeMap::new();
    let mut at = 0;
    for p in &base.paragraphs {
        for s in &p.segments {
            let end = at + s.text.chars().count();
            for c in &s.comments {
                spans.entry(*c).and_modify(|r| r.end = end).or_insert(at..end);
            }
            at = end;
        }
        at += 1;
    }
    // Où sont leurs bornes à présent, mots barrés compris.
    let mut held: BTreeMap<u32, [(usize, usize); 2]> = BTreeMap::new();
    for (b, s) in text.bits.iter().zip(now.paragraphs.iter().flat_map(|p| &p.segments)) {
        for c in &s.comments {
            held.entry(*c).or_insert([(b.para, b.now.start); 2])[1] = (b.para, b.now.end);
        }
    }
    let mut moves = Vec::new();
    for root in base.comments.iter().filter(|c| c.parent.is_none()) {
        let Some(place) = spans.get(&root.id).and_then(|span| text.place(span)) else { continue };
        let mut ids = vec![root.id];
        ids.extend(base.comments.iter().filter(|c| c.parent == Some(root.id)).map(|c| c.id));
        // Une borne qui touche déjà les mots neufs reste : elle garde aussi
        // les mots barrés, au cas où la retouche serait refusée.
        let [from, to] = [(place.0, place.1.start), (place.0, place.1.end)];
        let here = held.get(&root.id);
        moves.push(Move { ids, from: Some(from).filter(|x| here.is_none_or(|h| h[0] != *x)), to: Some(to).filter(|x| here.is_none_or(|h| h[1] != *x)) });
    }
    comments::anchor(docx, &moves)
}

impl<'a> Text<'a> {
    /// `None` si le texte de départ ne se retrouve pas sous les retouches.
    fn new(base: &DocModel, now: &'a DocModel) -> Option<Text<'a>> {
        let mut was = Vec::new();
        let mut sentences = Vec::new();
        for p in &base.paragraphs {
            sentences.extend(sentences_in(&p.text).into_iter().map(|r| r.start + was.len()..r.end + was.len()));
            was.extend(p.text.chars());
            was.push('\n');
        }
        let added = |p: &Para| p.mark_change.is_some_and(|id| now.changes.iter().any(|c| c.id == id && c.kind == "paragraph-ins"));
        let mut bits = Vec::new();
        let mut back = Vec::with_capacity(was.len());
        // La retouche en cours, d'un morceau à l'autre.
        let (mut change, mut open) = (0, false);
        for (para, p) in now.paragraphs.iter().enumerate() {
            let mut at = 0;
            for s in &p.segments {
                let size = s.text.chars().count();
                let (new, gone) = (matches!(s.rev, Some("ins" | "moveTo")), matches!(s.rev, Some("del" | "moveFrom")));
                if !new {
                    back.extend(s.text.chars());
                }
                let changed = new || gone;
                if changed && !open {
                    change += 1;
                }
                open = changed;
                bits.push(Bit { para, now: at..at + if gone { 0 } else { size }, was: back.len() - if new { 0 } else { size }..back.len(), change: changed.then_some(change) });
                at += if gone { 0 } else { size };
            }
            if !added(p) {
                back.push('\n');
            }
            open &= p.mark_change.is_some();
        }
        (back == was).then_some(Text { now, was, sentences, bits })
    }

    /// Où poser un commentaire du texte de départ ; `None` : il reste sur ses
    /// mots, gardés pour la plupart, ou là où ils étaient.
    fn place(&self, span: &Range<usize>) -> Option<Place> {
        let letters = |r: Range<usize>| self.was.get(r).map_or(0, |c| c.iter().filter(|c| c.is_alphanumeric()).count());
        let within = |b: &Bit| b.was.start.max(span.start)..b.was.end.min(span.end);
        let touched = |b: &&Bit| within(b).start < within(b).end;
        let kept: Vec<&Bit> = self.bits.iter().filter(|b| b.change.is_none()).filter(touched).collect();
        let size = letters(span.clone());
        if size == 0 || 2 * kept.iter().map(|b| letters(within(b))).sum::<usize>() >= size {
            return None;
        }
        let changes: BTreeSet<usize> = self.bits.iter().filter(touched).filter_map(|b| b.change).collect();
        let new: Vec<Place> = self.bits.iter().filter(|b| b.now.start < b.now.end && b.change.is_some_and(|c| changes.contains(&c))).map(|b| (b.para, b.now.clone())).collect();
        let about = self.about(span);
        let choices = self.sentences(&new);
        if let [(para, sentence)] = choices.as_slice() {
            // Les mots neufs, et ceux des siens restés dans la même phrase.
            let own = kept.iter().map(|b| (b.para, b.now.start + within(b).start - b.was.start..b.now.start + within(b).end - b.was.start));
            let own = own.filter(|(p, r)| p == para && sentence.start <= r.start && r.end <= sentence.end);
            let all: Vec<Place> = new.iter().cloned().chain(own).collect();
            let from = all.iter().map(|x| x.1.start).min()?.max(sentence.start);
            let to = all.iter().map(|x| x.1.end).max()?.min(sentence.end);
            return self.trimmed((*para, from..to));
        }
        let best = |all: &[Place]| all.iter().map(|x| (self.alike(&about, x), x.clone())).max_by(|a, b| a.0.total_cmp(&b.0));
        if let Some((score, place)) = best(&choices)
            && score >= APART
        {
            return Some(place);
        }
        // Le passage a changé de place.
        let elsewhere = best(&self.fresh()).filter(|(score, _)| *score >= ALIKE).map(|x| x.1);
        elsewhere.or_else(|| self.across(span, &changes, &choices))
    }

    /// Les phrases de départ que touche ce commentaire, mot à mot.
    fn about(&self, span: &Range<usize>) -> HashMap<String, usize> {
        let all = self.sentences.iter().filter(|r| r.start < span.end && span.start < r.end);
        let (from, to) = all.fold((span.start, span.end), |(a, z), r| (a.min(r.start), z.max(r.end)));
        words(&self.was[from..to])
    }

    /// Les phrases du texte courant que touchent ces passages.
    fn sentences(&self, places: &[Place]) -> Vec<Place> {
        let mut out: Vec<Place> = Vec::new();
        for (para, r) in places {
            for s in sentences_in(&self.now.paragraphs[*para].text) {
                if s.start < r.end && r.start < s.end && !out.contains(&(*para, s.clone())) {
                    out.push((*para, s));
                }
            }
        }
        out
    }

    /// Les phrases neuves de tout le document.
    fn fresh(&self) -> Vec<Place> {
        let new: Vec<Place> = self.bits.iter().filter(|b| b.change.is_some() && b.now.start < b.now.end).map(|b| (b.para, b.now.clone())).collect();
        let size = |(para, s): &Place| -> usize { new.iter().filter(|(p, _)| p == para).map(|(_, r)| r.end.min(s.end).saturating_sub(r.start.max(s.start))).sum() };
        self.sentences(&new).into_iter().filter(|x| 2 * size(x) >= x.1.len()).collect()
    }

    /// Même place dans le passage neuf que dans celui qu'il remplace.
    fn across(&self, span: &Range<usize>, changes: &BTreeSet<usize>, choices: &[Place]) -> Option<Place> {
        let gone = self.bits.iter().filter(|b| b.change.is_some_and(|c| changes.contains(&c)) && b.was.start < b.was.end);
        let (from, to) = gone.fold((usize::MAX, 0), |(a, z), b| (a.min(b.was.start), z.max(b.was.end)));
        let part = ((span.start + span.end) / 2).saturating_sub(from) as f64 / to.saturating_sub(from).max(1) as f64;
        let size: usize = choices.iter().map(|x| x.1.len()).sum();
        let mut past = 0;
        choices.iter().find(|x| {
            past += x.1.len();
            past as f64 >= part * size as f64
        }).cloned()
    }

    fn alike(&self, about: &HashMap<String, usize>, (para, r): &Place) -> f64 {
        let text: Vec<char> = self.now.paragraphs[*para].text.chars().skip(r.start).take(r.len()).collect();
        let theirs = words(&text);
        let weight = |w: &str| if w.chars().count() > 3 { 1.0 } else { 0.2 };
        let total = |all: &HashMap<String, usize>| all.iter().map(|(w, n)| weight(w) * *n as f64).sum::<f64>();
        let common: f64 = about.iter().map(|(w, n)| weight(w) * *n.min(theirs.get(w).unwrap_or(&0)) as f64).sum();
        common / total(about).max(total(&theirs)).max(0.1)
    }

    /// Ce passage sans ses blancs de tête et de queue.
    fn trimmed(&self, (para, r): Place) -> Option<Place> {
        let text: Vec<char> = self.now.paragraphs[para].text.chars().collect();
        let solid = |k: &usize| !text[*k].is_whitespace();
        let from = r.clone().find(solid)?;
        Some((para, from..r.clone().rfind(solid)? + 1))
    }
}

fn words(text: &[char]) -> HashMap<String, usize> {
    let text: String = text.iter().collect();
    let mut out = HashMap::new();
    for w in text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()) {
        *out.entry(w.to_lowercase()).or_default() += 1;
    }
    out
}
