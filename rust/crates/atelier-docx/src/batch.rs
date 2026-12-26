//! Un lot de retouches, joué sans relire tout le document à chacune.
//!
//! Effacer cent pages, changer la police de tout le manuscrit ou remplacer un
//! mot partout, c'est un seul lot de centaines de retouches, qui ne touchent
//! chacune qu'un paragraphe. Chacune relisait pourtant tout le texte : sur
//! quatre cents pages, changer la police aurait pris onze minutes.
//!
//! Ici le corps est découpé une fois en blocs (paragraphes, tableaux…).
//! Chaque retouche se joue, avec le même code qu'à l'unité, sur un extrait
//! qui n'a que le bloc de son paragraphe (avec ses voisins pour une jointure
//! ou une sélection effacée), puis le résultat reprend sa place. Les
//! identifiants pris dans le reste du paquet sont comptés à part
//! ([`Census`]) : le document obtenu est le même, à l'octet près, que si
//! chaque retouche avait tout relu (`tests/lots.rs`). Ce qui ne se joue pas
//! sur un extrait (une note, un commentaire, un paragraphe dans un champ qui
//! court depuis plus haut, un refus à expliquer) passe par le chemin
//! ordinaire.

use crate::erase::is_struck_table;
use crate::math::View;
use crate::ops::{self, Op};
use crate::paste::Pasted;
use crate::story::Scope;
use crate::structure::{is_range_mark, mark_struck, reads};
use crate::xml::W14;
use crate::{DOCUMENT, Docx, DocxError, Result, Signature, recount, typed, walk, xml};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Range;

/// En dessous, découper le document coûte plus que de le relire.
pub(crate) const FEW: usize = 4;

/// Les gestes à venir du même lot, y compris après un lot imbriqué.
/// Tant qu'une recherche reste à faire, elle vise le texte de départ.
#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum Following {
    End,
    Positions,
    Search,
}

fn searches_text(op: &Op) -> bool {
    match op {
        Op::Replace { .. } | Op::Comment { .. } | Op::FormatText { .. } | Op::LinkText { .. } => true,
        Op::Batch { ops } => ops.iter().any(searches_text),
        _ => false,
    }
}

/// Les retouches `ops` l'une après l'autre, tout ou rien.
pub(crate) fn run(docx: &mut Docx, ops: &[Op], tracked: bool, sig: &Signature) -> Result<Vec<Value>> {
    run_then(docx, ops, tracked, sig, Following::End)
}

fn run_then(docx: &mut Docx, ops: &[Op], tracked: bool, sig: &Signature, following: Following) -> Result<Vec<Value>> {
    steps_then(docx, ops, tracked, sig, following).map_err(|(k, e)| DocxError(ops.get(k).map_or(e.0.clone(), |op| format!("étape {} ({}) : {}", k + 1, op.label(), e.0))))
}

/// [`run`], qui dit le rang de l'étape refusée.
pub(crate) fn steps(docx: &mut Docx, ops: &[Op], tracked: bool, sig: &Signature) -> std::result::Result<Vec<Value>, (usize, DocxError)> {
    steps_then(docx, ops, tracked, sig, Following::End)
}

fn steps_then(docx: &mut Docx, ops: &[Op], tracked: bool, sig: &Signature, following: Following) -> std::result::Result<Vec<Value>, (usize, DocxError)> {
    let whole = |e: DocxError| (ops.len(), e);
    // Sur une copie : une étape qui échoue n'en laisse aucune à moitié.
    let mut work = docx.clone();
    let before = if following == Following::End { recount::trace(&mut work) } else { None };
    let last_search = ops.iter().rposition(searches_text);
    let mut body: Option<Body> = None;
    let many = ops.iter().filter(|o| aim(o).is_some()).count() >= FEW;
    let mut results = Vec::with_capacity(ops.len());
    // Suivis déjà décidés avec un autre (le geste d'une équation).
    let mut decided: BTreeSet<u64> = BTreeSet::new();
    for (k, op) in ops.iter().enumerate() {
        if let Op::Accept { id } | Op::Reject { id } = op
            && decided.contains(&(*id as u64)) {
                results.push(json!({"decided": [], "already": id}));
                continue;
            }
        let quick = match aim(op).filter(|_| many) {
            Some(at) => {
                if body.is_none() {
                    body = Body::cut(&mut work).map_err(whole)?;
                }
                body.as_mut().and_then(|b| b.play(at, op, tracked, sig))
            }
            None => None,
        };
        let r = match quick {
            Some(r) => r,
            None => {
                close(&mut body, &mut work).map_err(whole)?;
                let next = if following == Following::Search || last_search.is_some_and(|i| i > k) {
                    Following::Search
                } else if k + 1 < ops.len() {
                    Following::Positions
                } else {
                    following
                };
                if work.legacy_edits {
                    ops::play(&mut work, op, tracked, sig).map_err(|e| (k, e))?
                } else if let Op::Batch { ops } = op {
                    let nested = run_then(&mut work, ops, tracked, sig, next).map_err(|e| (k, e))?;
                    json!({"results": nested})
                } else if let Some(result) = typed::through(&mut work, op, tracked, sig, next).map_err(|e| (k, e))? {
                    result
                } else {
                    ops::play(&mut work, op, tracked, sig).map_err(|e| (k, e))?
                }
            }
        };
        // Une note partie avec son appel rend ses identifiants : la suite les
        // recompte.
        if body.as_ref().and_then(|b| b.small.census.as_ref()).is_some_and(|c| c.orphans) {
            close(&mut body, &mut work).map_err(whole)?;
        }
        decided.extend(r.get("decided").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_u64));
        results.push(r);
    }
    close(&mut body, &mut work).map_err(whole)?;
    // Après le dernier lot, mettre à jour les numéros dont la modification
    // aurait décalé les positions ou les recherches des étapes restantes.
    if following == Following::End && recount::trace(&mut work) != before {
        recount::settle(&mut work).map_err(whole)?;
    }
    *docx = work;
    Ok(results)
}

/// Joue `f` sur un extrait qui n'a que le paragraphe `p` ; elle reçoit
/// l'extrait et le rang qu'y a ce paragraphe. C'est pour un long collage, qui
/// fait autant de coupes et d'ajouts que de paragraphes. `None` : à jouer par
/// le chemin ordinaire.
pub(crate) fn near(docx: &mut Docx, p: &str, f: impl FnOnce(&mut Docx, &str) -> Result<Pasted>) -> Result<Option<Pasted>> {
    let Some(rank) = rank_of(p).filter(|_| docx.census.is_none()) else { return Ok(None) };
    let Some(mut body) = Body::cut(docx)? else { return Ok(None) };
    let Some((k, here)) = body.find(At::Rank(rank)) else { return Ok(None) };
    let Some(mut done) = body.on(k..k + 1, |small| f(small, &format!("p{here}")).ok()) else { return Ok(None) };
    done.paragraph = body.whole(&done.paragraph, k);
    close(&mut Some(body), docx)?;
    Ok(Some(done))
}

/// Un paragraphe du corps : son rang (`p12`), ou son `w14:paraId`, que Word
/// donne à chacun et que le panneau préfère (il ne bouge pas).
#[derive(Clone, Copy)]
enum At {
    Rank(usize),
    Id(u32),
}

/// Le premier et le dernier paragraphe que touche `op`, le même le plus
/// souvent ; `None` si la retouche a besoin du reste du document.
fn aim(op: &Op) -> Option<(At, At)> {
    let at = |p: &str| rank_of(p).map(At::Rank).or_else(|| para_id(p.strip_prefix("id:").unwrap_or(p)).map(At::Id));
    let p = match op {
        Op::DeleteRange { paragraph, to, .. } => return at(paragraph).zip(at(to)),
        Op::ReplaceRange { paragraph, .. }
        | Op::Insert { paragraph, .. }
        | Op::Split { paragraph, .. }
        | Op::Join { paragraph }
        | Op::FormatRange { paragraph, .. }
        | Op::FormatParagraph { paragraph, .. }
        | Op::InsertRuns { paragraph, .. } => paragraph,
        Op::Replace { paragraph: Some(paragraph), .. } | Op::FormatText { paragraph: Some(paragraph), .. } => paragraph,
        _ => return None,
    };
    at(p).map(|p| (p, p))
}

/// Un `w14:paraId` tel que Word l'écrit : huit chiffres hexadécimaux.
fn para_id(v: &str) -> Option<u32> {
    (v.len() == 8 && v.bytes().all(|b| b.is_ascii_hexdigit())).then(|| u32::from_str_radix(v, 16).ok()).flatten()
}

fn rank_of(p: &str) -> Option<usize> {
    p.strip_prefix('p').filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())).and_then(|n| n.parse().ok())
}

/// La même retouche, du paragraphe de rang `rank` à celui de rang `end`.
fn aimed(op: &Op, rank: usize, end: usize) -> Op {
    let mut op = op.clone();
    match &mut op {
        Op::DeleteRange { paragraph, to, .. } => (*paragraph, *to) = (format!("p{rank}"), format!("p{end}")),
        Op::ReplaceRange { paragraph, .. }
        | Op::Insert { paragraph, .. }
        | Op::Split { paragraph, .. }
        | Op::Join { paragraph }
        | Op::FormatRange { paragraph, .. }
        | Op::FormatParagraph { paragraph, .. }
        | Op::InsertRuns { paragraph, .. } => *paragraph = format!("p{rank}"),
        Op::Replace { paragraph, .. } | Op::FormatText { paragraph, .. } => *paragraph = Some(format!("p{rank}")),
        _ => {}
    }
    op
}

/// Identifiants pris dans tout le paquet sauf l'extrait où l'on retouche,
/// comptés : on en choisit de neufs sans relire le reste.
#[derive(Clone, Default)]
pub(crate) struct Census {
    /// `w:id` des suivis, commentaires et signets.
    ids: BTreeMap<u32, u32>,
    /// `w14:paraId`, en majuscules.
    paras: HashMap<String, u32>,
    /// Un appel de note a pu disparaître : à voir sur le document entier.
    pub(crate) orphans: bool,
    /// Le dernier paragraphe de l'extrait, si sa marque est barrée, se lit
    /// avec du texte qui le suit dans le document entier.
    pub(crate) below: bool,
}

impl Census {
    /// Le plus grand `w:id` hors de l'extrait.
    pub(crate) fn top(&self) -> u32 {
        self.ids.keys().next_back().copied().unwrap_or(0)
    }

    pub(crate) fn has_para(&self, pid: &str) -> bool {
        self.paras.contains_key(pid)
    }

    fn count(&mut self, text: &str) {
        for id in xml::w_ids(text) {
            *self.ids.entry(id).or_default() += 1;
        }
        for pid in xml::para_ids(text) {
            *self.paras.entry(pid).or_default() += 1;
        }
    }

    fn forget(&mut self, text: &str) {
        for id in xml::w_ids(text) {
            if let Some(n) = self.ids.get_mut(&id) {
                *n -= 1;
                if *n == 0 {
                    self.ids.remove(&id);
                }
            }
        }
        for pid in xml::para_ids(text) {
            if let Some(n) = self.paras.get_mut(&pid) {
                *n -= 1;
                if *n == 0 {
                    self.paras.remove(&pid);
                }
            }
        }
    }
}

/// Un bloc du corps : paragraphe, tableau, contrôle de contenu…
struct Block {
    xml: String,
    /// Ses paragraphes, cellules comprises : leur `w14:paraId`, s'ils en ont un.
    paras: Vec<Option<u32>>,
    /// Un champ ouvert plus haut court encore ici (table des matières,
    /// bibliographie) : ce qu'on peut y toucher dépend de ce qui précède.
    inside: bool,
    flow: Flow,
}

/// Ce que trouve la lecture en passant d'un paragraphe barré à la suite.
#[derive(Clone, Copy, PartialEq)]
enum Flow {
    /// Un paragraphe où il reste du texte.
    Reads,
    /// Rien : une borne, un paragraphe ou un tableau tout barrés. Elle continue.
    Slips,
    /// Autre chose : elle s'arrête.
    Stops,
}

impl Flow {
    fn of(n: roxmltree::Node) -> Flow {
        if is_range_mark(n) || is_struck_table(n) {
            Flow::Slips
        } else if !xml::is_w(n, "p") {
            Flow::Stops
        } else if reads(n, Some(View::Now)) {
            Flow::Reads
        } else if mark_struck(n) {
            Flow::Slips
        } else {
            Flow::Stops
        }
    }
}

/// Le corps du document, en blocs.
struct Body {
    /// Tout ce qui précède le premier bloc, balises racine comprises, et tout
    /// ce qui suit le dernier.
    head: String,
    tail: String,
    blocks: Vec<Block>,
    /// Pour chaque `w14:paraId` : combien de paragraphes le portent, et un
    /// bloc proche de celui du dernier vu (les retouches d'avant décalent).
    seats: HashMap<u32, (u32, usize)>,
    /// Le paquet, dont le corps n'est que l'extrait retouché.
    small: Docx,
    /// Figures ajoutées avant ce lot.
    binaries: usize,
}

/// Remet dans `work` le corps découpé, s'il l'est.
fn close(body: &mut Option<Body>, work: &mut Docx) -> Result<()> {
    let Some(b) = body.take() else { return Ok(()) };
    let mut text = String::with_capacity(b.head.len() + b.tail.len() + b.blocks.iter().map(|x| x.xml.len()).sum::<usize>());
    text.push_str(&b.head);
    b.blocks.iter().for_each(|x| text.push_str(&x.xml));
    text.push_str(&b.tail);
    work.set_part(DOCUMENT, text);
    if b.small.census.is_some_and(|c| c.orphans) {
        crate::story::drop_orphan_notes(work)?;
    }
    Ok(())
}

impl Body {
    /// Découpe le corps de `docx` ; `None` s'il est vide.
    fn cut(docx: &mut Docx) -> Result<Option<Body>> {
        let mut census = Census::default();
        for part in docx.numbered_parts() {
            census.count(&docx.part(&part)?.unwrap_or_default());
        }
        let src = docx.document_xml();
        let doc = xml::parse(src)?;
        let Some(inner) = xml::w_child(doc.root_element(), "body").and_then(xml::inner_range) else { return Ok(None) };
        let (head, tail) = (src[..inner.start].to_string(), src[inner.end..].to_string());
        let blocks = blocks_of(src, &doc, false).0;
        if blocks.is_empty() {
            return Ok(None);
        }
        drop(doc);
        let mut small = docx.clone();
        small.census = Some(Box::new(census));
        let binaries = small.binaries.len();
        let mut body = Body { head, tail, blocks, seats: HashMap::new(), small, binaries };
        body.seat(0..body.blocks.len());
        Ok(Some(body))
    }

    /// Note où sont les paragraphes de ces blocs.
    fn seat(&mut self, blocks: Range<usize>) {
        for k in blocks {
            for id in self.blocks[k].paras.iter().flatten() {
                let seat = self.seats.entry(*id).or_insert((0, k));
                *seat = (seat.0 + 1, k);
            }
        }
    }

    /// Le bloc du paragraphe visé, et son rang dans ce bloc.
    fn find(&self, at: At) -> Option<(usize, usize)> {
        match at {
            At::Rank(rank) => {
                let mut left = rank;
                let k = self.blocks.iter().position(|b| {
                    let here = left < b.paras.len();
                    left -= if here { 0 } else { b.paras.len() };
                    here
                })?;
                Some((k, left))
            }
            At::Id(id) => {
                // Porté par deux paragraphes : le chemin ordinaire prend le premier.
                let (_, near) = self.seats.get(&id).copied().filter(|(n, _)| *n == 1)?;
                let here = |k: usize| self.blocks.get(k)?.paras.iter().position(|p| *p == Some(id)).map(|i| (k, i));
                (0..self.blocks.len()).find_map(|d| near.checked_sub(d).and_then(here).or_else(|| here(near + d)))
            }
        }
    }

    /// L'extrait qu'il faut à `op`, des paragraphes `from` à `to` : son
    /// premier et son dernier bloc, et le rang qu'y ont ces paragraphes.
    fn extract(&self, op: &Op, (from, to): (At, At)) -> Option<(Range<usize>, usize, usize)> {
        let ((mut first, mut start), (mut last, end)) = (self.find(from)?, self.find(to)?);
        if (last, end) < (first, start) {
            return None;
        }
        let mut end = end + self.blocks[first..last].iter().map(|b| b.paras.len()).sum::<usize>();
        // Une jointure touche aussi le paragraphe d'avant, par-dessus les
        // balises de plage qui les séparent. Une sélection effacée regarde en
        // plus celui qui la suit, et plus haut si tout y est barré.
        let range = matches!(op, Op::DeleteRange { .. });
        while (range || matches!(op, Op::Join { .. })) && first > 0 {
            first -= 1;
            let before = &self.blocks[first];
            (start, end) = (start + before.paras.len(), end + before.paras.len());
            if !before.paras.is_empty() && !(range && before.flow == Flow::Slips) {
                break;
            }
        }
        while range && last + 1 < self.blocks.len() {
            last += 1;
            if !self.blocks[last].paras.is_empty() {
                break;
            }
        }
        Some((first..last + 1, start, end))
    }

    /// Joue `op`, qui vise les paragraphes `at`, et rend son résultat ; `None`
    /// si elle ne se joue pas ici (le chemin ordinaire dira pourquoi). Les
    /// blocs ne changent que si elle réussit.
    fn play(&mut self, at: (At, At), op: &Op, tracked: bool, sig: &Signature) -> Option<Value> {
        let (extract, start, end) = self.extract(op, at)?;
        let first = extract.start;
        let local = aimed(op, start, end);
        let mut result = self.on(extract, |small| {
            // Une légende peut être citée hors de l'extrait. Seules les
            // sélections concernées reviennent au chemin du document entier.
            if !small.legacy_edits && typed::shuffles(small, &local) {
                return None;
            }
            ops::apply(small, &local, tracked, sig).ok()
        })?;
        if let Some(p) = result.get_mut("paragraph") {
            *p = match op {
                // Le paragraphe où l'on a remplacé, tel qu'on l'a désigné.
                Op::Replace { paragraph, .. } => json!(paragraph),
                // Celui où va le curseur.
                _ => json!(self.whole(p.as_str().unwrap_or_default(), first)),
            };
        }
        Some(result)
    }

    /// Le rang dans tout le document de ce qui a le rang `p` dans un extrait
    /// commencé au bloc `first`.
    fn whole(&self, p: &str, first: usize) -> String {
        let before: usize = self.blocks[..first].iter().map(|b| b.paras.len()).sum();
        rank_of(p).map_or(p.to_string(), |k| format!("p{}", k + before))
    }

    /// Joue `f` sur les seuls blocs `extract`, puis remet le résultat à leur
    /// place ; `None`, et rien ne change, si `f` échoue ou touche autre chose.
    fn on<T>(&mut self, extract: Range<usize>, f: impl FnOnce(&mut Docx) -> Option<T>) -> Option<T> {
        if self.blocks[extract.start].inside {
            return None;
        }
        let first = extract.start;
        let below = self.blocks[extract.end..].iter().map(|b| b.flow).find(|f| *f != Flow::Slips) == Some(Flow::Reads);
        let mut text = self.head.clone();
        let census = self.small.census.as_mut()?;
        census.below = below;
        for b in &self.blocks[extract.clone()] {
            census.forget(&b.xml);
            text.push_str(&b.xml);
        }
        text.push_str(&self.tail);
        self.small.dirty.clear();
        self.small.parts.insert(DOCUMENT.to_string(), text);
        let result = f(&mut self.small)?;
        // Rien d'autre que le corps ne change ici.
        if self.small.dirty.iter().any(|p| p != DOCUMENT) || self.small.binaries.len() != self.binaries {
            return None;
        }
        let text = self.small.document_xml();
        let inner = self.head.len()..text.len().checked_sub(self.tail.len())?;
        if !text.starts_with(&self.head) || !text.ends_with(&self.tail) || inner.start > inner.end {
            return None;
        }
        let doc = xml::parse(text).ok()?;
        let (fresh, open) = blocks_of(text, &doc, false);
        drop(doc);
        // Un champ qui courait s'arrête, ou l'inverse : la suite se relit.
        if self.blocks.get(extract.end).is_some_and(|next| next.inside != open) {
            return None;
        }
        let census = self.small.census.as_mut()?;
        fresh.iter().for_each(|b| census.count(&b.xml));
        let seats = first..first + fresh.len();
        for b in self.blocks.splice(extract, fresh) {
            for id in b.paras.iter().flatten() {
                if let Some(seat) = self.seats.get_mut(id) {
                    seat.0 -= 1;
                }
            }
        }
        self.seat(seats);
        Some(result)
    }
}

/// Les blocs du corps de `doc`, et si un champ y reste ouvert à la fin.
/// Ce qui sépare deux blocs (blancs) suit le premier.
fn blocks_of(src: &str, doc: &roxmltree::Document, mut open: bool) -> (Vec<Block>, bool) {
    let Some(body) = xml::w_child(doc.root_element(), "body") else { return (Vec::new(), open) };
    let Some(inner) = xml::inner_range(body) else { return (Vec::new(), open) };
    let nodes: Vec<roxmltree::Node> = body.children().filter(|n| n.is_element()).collect();
    let mut starts: Vec<usize> = nodes.iter().map(|n| n.range().start).collect();
    if let Some(s) = starts.first_mut() {
        *s = inner.start;
    }
    let paras = walk::paragraphs_in(doc, &Scope::Body);
    let mut paras = paras.iter().peekable();
    let mut state = walk::State::default();
    let mut out = Vec::with_capacity(starts.len());
    for (k, &start) in starts.iter().enumerate() {
        let end = starts.get(k + 1).copied().unwrap_or(inner.end);
        let mut block = Block { xml: src[start..end].to_string(), paras: Vec::new(), inside: open, flow: Flow::of(nodes[k]) };
        let fields = open || block.xml.contains("fldChar");
        while let Some(p) = paras.next_if(|p| p.node.range().start < end) {
            block.paras.push(p.node.attribute((W14, "paraId")).and_then(para_id));
            if fields {
                walk::inline(src, p.node, &mut state);
            }
        }
        open = state.in_field();
        out.push(block);
    }
    (out, open)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml::READ;

    /// Un document inventé de `n` paragraphes, chacun avec l'identifiant que
    /// Word lui donne à l'enregistrement.
    fn long(n: usize) -> Docx {
        let mut d = Docx::from_bytes(crate::new::create(crate::new::Template::Article).unwrap()).unwrap();
        let text = d.document_xml().to_string();
        let at = text.find("<w:body>").unwrap() + 8;
        let paras: String = (0..n).map(|k| format!("<w:p xmlns:w14=\"{W14}\" w14:paraId=\"{:08X}\"><w:r><w:t xml:space=\"preserve\">Le glacier numéro {k} a perdu de la masse pendant tout l'été, comme les autres.</w:t></w:r></w:p>", 0x4A00_0000 + k)).collect();
        d.set_part(DOCUMENT, format!("{}{paras}{}", &text[..at], &text[at..]));
        d
    }

    /// Ce que `ops` fait relire, en nombre de fois le document.
    fn reads(d: &Docx, ops: Vec<Value>) -> f64 {
        let op: Op = serde_json::from_value(json!({"op": "batch", "ops": ops})).unwrap();
        let mut d = d.clone();
        READ.with(|r| r.set(0));
        ops::apply(&mut d, &op, true, &Signature::now("Thierry")).unwrap();
        READ.with(|r| r.get()) as f64 / d.document_xml().len() as f64
    }

    #[test]
    fn un_geste_sur_tout_le_document_ne_le_relit_pas_a_chaque_paragraphe() {
        let d = long(600);
        let all = |op: &dyn Fn(usize) -> Value| (0..600).rev().map(op).collect::<Vec<_>>();
        // Le panneau désigne un paragraphe par l'identifiant de Word, qui ne
        // bouge pas, ou par son rang quand il n'en a pas.
        let id = |k: usize| format!("id:{:08X}", 0x4A00_0000 + k);
        // Une par une, chacune de ces listes relirait le document 600 fois ou plus.
        for (what, ops) in [
            ("police", all(&|k| json!({"op": "format_range", "paragraph": format!("p{k}"), "start": 0, "end": 30, "props": {"font": "Arial"}}))),
            ("police, par identifiant", all(&|k| json!({"op": "format_range", "paragraph": id(k), "start": 0, "end": 30, "props": {"font": "Arial"}}))),
            ("effacer, par identifiant", (100..400).flat_map(|k| [json!({"op": "replace_range", "paragraph": id(k), "start": 0, "end": 40, "with": ""}), json!({"op": "join", "paragraph": id(k)})]).collect()),
            ("alignement", all(&|k| json!({"op": "format_paragraph", "paragraph": format!("p{k}"), "props": {"align": "both"}}))),
            ("remplacer", all(&|k| json!({"op": "replace_range", "paragraph": format!("p{k}"), "start": 3, "end": 10, "with": "névé"}))),
            ("effacer", all(&|k| json!({"op": "replace_range", "paragraph": format!("p{k}"), "start": 0, "end": 40, "with": ""})).into_iter().chain((100..400).rev().map(|k| json!({"op": "join", "paragraph": format!("p{k}")}))).collect()),
        ] {
            let n = reads(&d, ops);
            assert!(n < 25.0, "{what} : le document relu {n:.0} fois");
        }
    }

    #[test]
    fn un_long_collage_ne_relit_pas_le_document_a_chaque_paragraphe() {
        let d = long(600);
        let lines: Vec<Value> = (0..40).map(|k| json!([{"text": format!("Ligne {k} "), "b": true}, {"text": "collée"}])).collect();
        let op: Op = serde_json::from_value(json!({"op": "insert_runs", "paragraph": "p300", "at": 5, "paragraphs": lines})).unwrap();
        let mut w = d.clone();
        READ.with(|r| r.set(0));
        let r = ops::apply(&mut w, &op, true, &Signature::now("Thierry")).unwrap();
        let n = READ.with(|r| r.get()) as f64 / d.document_xml().len() as f64;
        assert_eq!(r["paragraph"], "p339");
        assert!(n < 25.0, "le document relu {n:.0} fois");
    }

    #[test]
    fn ecrire_par_dessus_une_longue_selection_ne_relit_pas_tout_a_chaque_ligne() {
        let d = long(600);
        let lines: Vec<Value> = (0..40).map(|k| json!([{"text": format!("Ligne {k} collée")}])).collect();
        let text = (0..40).map(|k| format!("Ligne {k} écrite")).collect::<Vec<_>>().join("\n");
        for (what, extra) in [("texte", json!({"with": text})), ("collage", json!({"paragraphs": lines}))] {
            let mut op = json!({"op": "delete_range", "paragraph": "p100", "start": 5, "to": "p400", "end": 12});
            op.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            for tracked in [false, true] {
                let mut w = d.clone();
                READ.with(|r| r.set(0));
                let r = ops::apply(&mut w, &serde_json::from_value(op.clone()).unwrap(), tracked, &Signature::now("Thierry")).unwrap();
                let n = READ.with(|r| r.get()) as f64 / d.document_xml().len() as f64;
                assert_eq!(r["paragraph"], "p139", "{what}, suivi {tracked}");
                assert!(n < 25.0, "{what}, suivi {tracked} : le document relu {n:.0} fois");
            }
        }
    }
}
