//! Les « histoires » d'un document Word : le corps, chaque note de bas de
//! page ou de fin, chaque en-tête et pied de page. Chacune vit dans sa
//! partie XML et a ses propres paragraphes, numérotés à partir de zéro.
//!
//! Désignation d'un paragraphe :
//! - `p12`, `id:1A2B3C4D` ou un `w14:paraId` nu : corps du document (le
//!   paraId ne bouge pas quand une Entrée décale les rangs ; le panneau
//!   vise ainsi un paragraphe sans dépendre des gestes en vol) ;
//! - `n3.p0` : premier paragraphe de la note de bas de page `w:id="3"` ;
//! - `e3.p0` : note de fin ;
//! - `header1.p0`, `footer2.p0` : en-tête ou pied de page (`word/header1.xml`…).

use crate::walk::ParaRef;
use crate::xml::{id_of, is_w, w_attr};
use crate::{DOCUMENT, Docx, Result, err};
use roxmltree::{Document, Node};
use std::collections::{HashMap, HashSet};

pub const FOOTNOTES: &str = "word/footnotes.xml";
pub const ENDNOTES: &str = "word/endnotes.xml";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Scope {
    Body,
    /// `footnote` ou `endnote`, et son `w:id`.
    Note(&'static str, i64),
    /// En-tête ou pied de page : la racine contient les paragraphes.
    Root,
}

#[derive(Clone, Debug)]
pub(crate) struct StoryRef {
    pub part: String,
    pub scope: Scope,
    /// `p<i>`, `id:<paraId>` ou un `w14:paraId` nu.
    pub local: String,
}

/// Décode une référence de paragraphe.
pub(crate) fn parse_ref(r: &str) -> Result<StoryRef> {
    let Some((story, local)) = r.rsplit_once('.') else {
        return Ok(StoryRef { part: DOCUMENT.into(), scope: Scope::Body, local: r.to_string() });
    };
    let num = |s: &str| s.parse::<i64>().ok();
    let (part, scope) = if let Some(id) = story.strip_prefix('n').and_then(num) {
        (FOOTNOTES.to_string(), Scope::Note("footnote", id))
    } else if let Some(id) = story.strip_prefix('e').and_then(num) {
        (ENDNOTES.to_string(), Scope::Note("endnote", id))
    } else if (story.starts_with("header") || story.starts_with("footer")) && story.chars().all(|c| c.is_ascii_alphanumeric()) {
        (format!("word/{story}.xml"), Scope::Root)
    } else {
        return err(format!("paragraphe {r} introuvable"));
    };
    Ok(StoryRef { part, scope, local: local.to_string() })
}

/// Rang, dans `paras`, du paragraphe désigné par `local` : `p<i>`,
/// `id:<paraId>` ou un `w14:paraId` nu (sans tenir compte de la casse, Word
/// écrit l'hexadécimal en majuscules mais le lit dans les deux).
pub(crate) fn local_index(paras: &[ParaRef], local: &str) -> Option<usize> {
    match rank(local) {
        Some(i) => (i < paras.len()).then_some(i),
        None => {
            let pid = bare(local);
            paras.iter().position(|p| !pid.is_empty() && para_id(p).is_some_and(|v| v.eq_ignore_ascii_case(pid)))
        }
    }
}

/// La référence, par son rang, du `k`-ième paragraphe de la même histoire
/// que `paragraph` : `p7`, `n3.p7`…
pub(crate) fn ranked(paragraph: &str, k: usize) -> String {
    match paragraph.rsplit_once('.') {
        Some((story, _)) => format!("{story}.p{k}"),
        None => format!("p{k}"),
    }
}

fn rank(local: &str) -> Option<usize> {
    local.strip_prefix('p').and_then(|n| n.parse().ok())
}

fn bare(local: &str) -> &str {
    local.strip_prefix("id:").unwrap_or(local)
}

fn para_id<'a>(p: &ParaRef<'a, '_>) -> Option<&'a str> {
    p.node.attribute((crate::xml::W14, "paraId"))
}

/// [`local_index`] pour toute une sélection dans les mêmes paragraphes : les
/// `w14:paraId` ne sont lus qu'une fois.
#[derive(Default)]
pub(crate) struct Seats(Option<HashMap<String, usize>>);

impl Seats {
    pub(crate) fn find(&mut self, paras: &[ParaRef], local: &str) -> Option<usize> {
        if rank(local).is_some() {
            return local_index(paras, local);
        }
        let ids = self.0.get_or_insert_with(|| {
            let mut ids = HashMap::new();
            for (i, id) in paras.iter().enumerate().filter_map(|(i, p)| Some((i, para_id(p)?))) {
                ids.entry(id.to_ascii_uppercase()).or_insert(i);
            }
            ids
        });
        ids.get(&bare(local).to_ascii_uppercase()).copied()
    }
}

/// Conteneur des paragraphes d'une histoire dans sa partie.
pub(crate) fn container<'a, 'i>(doc: &'a Document<'i>, scope: &Scope) -> Option<Node<'a, 'i>> {
    match scope {
        Scope::Body => crate::xml::w_child(doc.root_element(), "body"),
        Scope::Note(tag, id) => doc.root_element().children().find(|n| is_w(*n, tag) && w_attr(*n, "id").and_then(|v| v.trim().parse::<i64>().ok()) == Some(*id)),
        Scope::Root => Some(doc.root_element()),
    }
}

/// Note ordinaire (pas un séparateur) ?
pub(crate) fn is_real_note(n: Node) -> bool {
    matches!(w_attr(n, "type"), None | Some("normal")) && id_of(n).is_some()
}

impl Docx {
    /// Partie et texte XML de l'histoire du paragraphe `paragraph`.
    pub(crate) fn story_src(&mut self, paragraph: &str) -> Result<(StoryRef, String)> {
        let story = parse_ref(paragraph)?;
        let Some(src) = self.part(&story.part)? else {
            return err(format!("paragraphe {paragraph} introuvable"));
        };
        Ok((story, src))
    }

    /// Parties qui partagent les identifiants : les histoires et les commentaires.
    pub(crate) fn numbered_parts(&self) -> Vec<String> {
        let mut parts = self.story_parts();
        parts.push(crate::COMMENTS.to_string());
        parts
    }

    /// Parties qui portent des histoires (corps, notes, en-têtes, pieds).
    pub(crate) fn story_parts(&self) -> Vec<String> {
        let mut out = vec![DOCUMENT.to_string()];
        for n in &self.names {
            let f = n.strip_prefix("word/").unwrap_or("");
            if f.ends_with(".xml") && !f.contains('/') && (f.starts_with("footnotes") || f.starts_with("endnotes") || f.starts_with("header") || f.starts_with("footer")) {
                out.push(n.clone());
            }
        }
        for n in self.parts.keys() {
            if !out.contains(n) && (n == FOOTNOTES || n == ENDNOTES) {
                out.push(n.clone());
            }
        }
        out
    }
}

/// Retire les notes dont l'appel a disparu (appel effacé sans suivi, ou
/// suppression acceptée) : Word ne garde pas de note orpheline.
pub(crate) fn drop_orphan_notes(docx: &mut Docx) -> Result<()> {
    // Sur un extrait, presque tous les appels sont ailleurs : à la fin du lot.
    if let Some(c) = &mut docx.census {
        c.orphans = true;
        return Ok(());
    }
    for (part, tag) in [(FOOTNOTES, "footnote"), (ENDNOTES, "endnote")] {
        let Some(src) = docx.part(part)? else { continue };
        // Tous les appels en un passage : un manuscrit porte des dizaines de notes.
        let call = format!("{tag}Reference w:id=\"");
        let mut called: HashSet<String> = HashSet::new();
        for p in docx.story_parts().into_iter().filter(|p| p != part) {
            let text = docx.part(&p)?.unwrap_or_default();
            called.extend(text.match_indices(&call).filter_map(|(i, _)| text[i + call.len()..].split_once('"')).map(|(id, _)| id.to_string()));
        }
        let doc = crate::xml::parse(&src)?;
        let edits: Vec<_> = doc
            .root_element()
            .children()
            .filter(|n| is_w(*n, tag) && is_real_note(*n))
            .filter(|n| !called.contains(w_attr(*n, "id").unwrap_or("").trim()))
            .map(|n| (n.range(), String::new()))
            .collect();
        if edits.is_empty() {
            continue;
        }
        drop(doc);
        let out = crate::xml::splice(&src, edits)?;
        docx.set_part(part, out);
    }
    Ok(())
}
