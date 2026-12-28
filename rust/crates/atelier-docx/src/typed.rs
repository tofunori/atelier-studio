//! Les numéros tapés à la main : « Figure 3. » dans une légende, « (Fig. 3) » dans
//! le texte. Dès qu'un geste change l'ordre des figures, ils deviennent ceux de
//! Word, un champ `SEQ` dans la légende et un renvoi `REF` partout où le texte la
//! cite, et suivent comme les autres ([`crate::recount`]).
//!
//! Aucun mot ne change : seuls les chiffres se rangent dans un champ, hors suivi,
//! et les paragraphes comme les positions restent les mêmes. Un numéro qu'on n'est
//! pas sûr de comprendre reste tapé ([`crate::mention`]).

use crate::batch::Following;
use crate::caption::{Head, Kind, series};
use crate::caption_edit::{anew, held};
use crate::crossref::{citing, enclose, holding};
use crate::edit::{Target, cut, next_ids, run_len, run_starts, run_xml, target, target_at};
use crate::field::{Code, close, fields, fresh_names, open};
use crate::mention::{Book, Cited, Mention, family};
use crate::model::{DocModel, Para};
use crate::numbered::within;
use crate::ops::{self, Op};
use crate::recount::{self, Series, counts};
use crate::story::{Scope, local_index, parse_ref};
use crate::walk::{State, Tok, content_after_ppr, paragraphs_in, plain_rpr};
use crate::xml::{self, escape_attr, is_w};
use crate::{DOCUMENT, Docx, Result, Signature};
use roxmltree::Node;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::ops::Range;

/// Ce qui est devenu automatique : des légendes, et des numéros qui les citent.
#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Automated {
    pub captions: usize,
    pub mentions: usize,
}

impl Automated {
    pub(crate) fn any(self) -> bool {
        self != Automated::default()
    }

    /// Le résultat d'un geste, avec ce qu'il a rendu automatique.
    pub(crate) fn tell(self, mut result: Value) -> Value {
        if let Some(told) = result.as_object_mut().filter(|_| self.any()) {
            told.insert("numbered".into(), json!(self));
        }
        result
    }
}

/// Joue `op` sur le document dont les numéros tapés sont devenus automatiques, si
/// elle en change un. `None` : elle n'en change pas, et rien n'est joué.
pub(crate) fn through(docx: &mut Docx, op: &Op, tracked: bool, sig: &Signature, following: Following) -> Result<Option<Value>> {
    if !shuffles(docx, op) {
        return Ok(None);
    }
    let mut trial = docx.clone();
    let done = automate(&mut trial)?;
    // Une retouche refusée le dit par le chemin ordinaire.
    let Some(result) = done.any().then(|| ops::play(&mut trial, op, tracked, sig).ok()).flatten() else { return Ok(None) };
    // Une légende désormais automatique peut être barrée à l'étape
    // suivante. Conserver son bon numéro dans le suivi, sauf si le nouveau
    // texte décalerait une position ou changerait une recherche du lot.
    let previous = (following != Following::End).then(|| trial.clone());
    let (changed, same_offsets) = recount::settle_and_check_offsets(&mut trial)?;
    if !changed {
        return Ok(None);
    }
    if let Some(before) = previous.filter(|_| !same_offsets || following == Following::Search) {
        trial = before;
    }
    *docx = trial;
    Ok(Some(done.tell(result)))
}

/// Ce geste peut-il emporter ou déplacer une légende ?
pub(crate) fn shuffles(docx: &mut Docx, op: &Op) -> bool {
    match op {
        Op::MoveFigure { .. } | Op::MoveTable { .. } => true,
        // Une figure et sa légende, dans leur cadre.
        Op::WrapImage { ask, .. } => ask.to.is_some(),
        // Des légendes rangées dans les cellules d'un tableau.
        Op::DeleteTable { .. } | Op::DeleteRow { .. } | Op::DeleteColumn { .. } => true,
        // Une équation qui perd son numéro.
        Op::ReplaceMath { stand, .. } => stand.display == Some(false) || stand.numbered == Some(false),
        // Toute sa ligne, ou plus ; un numéro qu'on corrige à la main reste à soi.
        Op::DeleteRange { paragraph, start, to, with, paragraphs, .. } => {
            (paragraph != to || *start == 0 && with.is_empty() && paragraphs.is_empty()) && captioned(docx, paragraph, to).unwrap_or(false)
        }
        // Les rangs sont ceux de l'étape elle-même, après les coupes et
        // les suppressions précédentes. Seuls les anciens journaux les
        // examinaient tous sur le document de départ.
        Op::Batch { ops } => docx.legacy_edits && ops.iter().any(|op| shuffles(docx, op)),
        _ => false,
    }
}

/// Un des paragraphes de `from` à `to` a-t-il un numéro : une légende, ou une
/// équation qui peut en porter un ?
fn captioned(docx: &mut Docx, from: &str, to: &str) -> Result<bool> {
    let (story, src) = docx.story_src(from)?;
    let doc = xml::parse(&src)?;
    let paras = paragraphs_in(&doc, &story.scope);
    let (Some(a), Some(b)) = (local_index(&paras, &story.local), local_index(&paras, &parse_ref(to)?.local)) else { return Ok(false) };
    let said = |p: Node| p.descendants().filter(|n| is_w(*n, "t")).filter_map(|n| n.text()).collect::<String>();
    let math = |p: Node| p.descendants().any(|n| n.tag_name().name() == "oMath");
    Ok(story.scope == Scope::Body && paras.get(a..=b).unwrap_or_default().iter().any(|p| math(p.node) || Head::typed(&said(p.node), true).is_some()))
}

/// Une légende du corps, avec son numéro.
struct Caption {
    /// Le rang de son paragraphe.
    at: usize,
    cited: Cited,
    /// Son mot, quand il n'est pas de ceux qu'on connaît : « carte ».
    word: Option<String>,
    /// L'étiquette du champ `SEQ` qui la numérote, ou la numérotera.
    series: String,
    /// Word tient déjà son numéro.
    auto: bool,
    /// Ses chiffres, et le début de ce qu'un renvoi en répète : le « 2. » de
    /// « 2.3 » en est quand Word le tient aussi.
    digits: Range<usize>,
    from: usize,
    /// Où commence ce qu'elle dit.
    text: usize,
}

impl Caption {
    fn read(at: usize, p: &Para, chapter: usize) -> Option<Caption> {
        let l = p.legend.as_ref()?;
        let digits = l.digits();
        let part = |r: Range<usize>| p.text.chars().skip(r.start).take(r.len()).collect::<String>();
        let value = part(digits.clone()).parse().ok()?;
        let prefix = part(l.at..digits.start);
        let label = if l.kind == Kind::Equation && l.label.is_empty() { "Equation" } else { l.label.as_str() };
        let own = p.segments.iter().find_map(|s| s.series.clone().filter(|_| s.rev.is_none_or(|r| r != "del" && r != "moveFrom")));
        // Le « 2. » est-il un champ, lui aussi ?
        let mut seen = 0;
        let told = p.segments.iter().filter(|s| s.rev.is_none_or(|r| r != "del" && r != "moveFrom")).any(|s| {
            let from = seen;
            seen += s.text.chars().count();
            s.kind == "field" && from == l.at && seen <= digits.start
        });
        Some(Caption {
            at,
            cited: Cited { family: family(label, &prefix), value, letter: part(digits.end..l.at + l.number.chars().count()).to_lowercase(), chapter },
            word: (l.kind == Kind::Other).then(|| l.label.clone()),
            series: own.unwrap_or_else(|| series(label, &prefix)),
            auto: l.auto,
            from: if l.auto && told { l.at } else { digits.start },
            digits,
            text: l.text,
        })
    }

    /// Ce qu'un renvoi en répète, dans son texte.
    fn told(&self) -> Range<usize> {
        self.from..self.digits.end
    }

    /// Ce que répète un renvoi, dans le texte de `m`.
    fn covers(&self, m: &Mention) -> Range<usize> {
        if self.from < self.digits.start { m.number.clone() } else { m.digits.clone() }
    }
}

/// Le rang du dernier titre de niveau `level`, ou plus haut, au-dessus de chaque
/// paragraphe (0 : aucun).
fn chapters(model: &DocModel, level: u8) -> Vec<usize> {
    let mut last = 0;
    let above = |(k, p): (usize, &Para)| {
        if !p.no_read && p.heading.is_some_and(|h| (1..=level).contains(&h)) {
            last = k + 1;
        }
        last
    };
    model.paragraphs.iter().enumerate().map(above).collect()
}

/// Les légendes du corps. Deux qui ont le même numéro n'en font qu'une : une ligne
/// d'une liste des figures tapée, ou la légende dite dans une autre langue, cite
/// celle qui touche sa figure.
fn captions(model: &DocModel) -> Vec<Caption> {
    let chapter = chapters(model, 1);
    let held = held(model);
    let mut all: Vec<Caption> = model.paragraphs.iter().enumerate().filter_map(|(k, p)| Caption::read(k, p, chapter[k])).collect();
    let mut same: HashMap<(&str, u32, &str), Vec<usize>> = HashMap::new();
    for (i, c) in all.iter().enumerate() {
        same.entry((&c.cited.family, c.cited.value, &c.cited.letter)).or_default().push(i);
    }
    let weight = |i: usize| {
        let c: &Caption = &all[i];
        let next = |j: Option<usize>| j.and_then(|j| all.get(j)).is_some_and(|x| x.at.abs_diff(c.at) == 1 && x.cited.family == c.cited.family && !held.contains_key(&x.at));
        match () {
            _ if c.auto || held.contains_key(&c.at) => 2,
            // Une ligne parmi d'autres.
            _ if next(i.checked_sub(1)) || next(Some(i + 1)) => 0,
            _ => 1,
        }
    };
    let says = |i: usize| model.paragraphs[all[i].at].text.chars().skip(all[i].text).filter(|x| x.is_alphanumeric()).flat_map(char::to_lowercase).take(16).collect::<String>();
    let alike = |i: usize, j: usize| {
        let (a, b) = (says(i), says(j));
        all[i].cited.chapter == all[j].cited.chapter || !a.is_empty() && !b.is_empty() && (a.starts_with(&b) || b.starts_with(&a))
    };
    let spare: Vec<bool> = (0..all.len())
        .map(|i| {
            let c = &all[i].cited;
            let own = weight(i);
            own < 2 && same[&(c.family.as_str(), c.value, c.letter.as_str())].iter().any(|j| *j != i && (weight(*j), i) > (own, *j) && alike(i, *j))
        })
        .collect();
    let mut kept = spare.iter().map(|s| !s);
    all.retain(|_| kept.next().unwrap_or(true));
    all
}

/// Un champ à poser sur des chiffres, qui restent ce qu'il montre ; et le signet
/// neuf qui l'entoure.
pub(crate) struct Cover {
    pub at: Range<usize>,
    pub code: String,
    pub mark: Option<(u32, String)>,
}

impl Cover {
    /// Un renvoi à la légende `c`, sur le numéro `m`.
    fn citing(c: &Caption, name: &str, m: &Mention) -> Cover {
        Cover { at: c.covers(m), code: citing(name), mark: None }
    }
}

/// Rend automatiques les numéros tapés du document, et dit combien. Ses
/// paragraphes, leur texte et ses positions restent les mêmes.
pub(crate) fn automate(docx: &mut Docx) -> Result<Automated> {
    let model = docx.model()?;
    let mut captions = captions(&model);
    if captions.is_empty() {
        return Ok(Automated::default());
    }
    // Ce que cite chaque paragraphe du corps, puis de chaque note.
    let book = Book::new(captions.iter().map(|c| c.cited.clone()).collect(), captions.iter().filter_map(|c| c.word.clone()));
    let chapter = chapters(&model, 1);
    let own: HashMap<usize, usize> = captions.iter().enumerate().map(|(i, c)| (c.at, i)).collect();
    let read = |p: &Para, from: usize, chapter| if p.text.contains(|x: char| x.is_ascii_digit()) { book.read(&p.text.chars().collect::<Vec<_>>(), from, chapter) } else { Vec::new() };
    let mut body: HashMap<usize, Vec<Mention>> = HashMap::new();
    for (k, p) in model.paragraphs.iter().enumerate() {
        let list = read(p, own.get(&k).map_or(0, |i| captions[*i].text), Some(chapter[k]));
        if !list.is_empty() {
            body.insert(k, list);
        }
    }
    let mut notes: Vec<(&str, Vec<Mention>)> = model.notes.iter().flat_map(|n| &n.paragraphs).map(|p| (p.id.as_str(), read(p, 0, None))).filter(|(_, list)| !list.is_empty()).collect();
    if body.is_empty() && notes.is_empty() && captions.iter().all(|c| c.auto) {
        return Ok(Automated::default());
    }

    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    xml::require_w_prefix(&doc)?;
    let paras = paragraphs_in(&doc, &Scope::Body);
    let mut state = State::default();
    let mut targets: HashMap<usize, Target> = HashMap::new();
    for (k, p) in paras.iter().enumerate() {
        let t = target_at(&src, p.node, &mut state);
        if own.contains_key(&k) || body.contains_key(&k) {
            targets.insert(k, t);
        }
    }
    // Celle dont le numéro ne peut pas tenir dans un champ, ou dans un signet,
    // reste comme elle est, et ce qui la cite aussi.
    let spots: Vec<Option<Option<String>>> = captions.iter().map(|c| spot(paras[c.at].node, &targets[&c.at], c)).collect();
    let seated = |k: usize, m: &Mention| spots[m.to].is_some() && seats(paras[k].node, &targets[&k], &captions[m.to].covers(m));
    for (k, list) in &mut body {
        list.retain(|m| seated(*k, m));
    }
    body.retain(|_, list| !list.is_empty());
    for (id, list) in &mut notes {
        let (_, src) = docx.story_src(id)?;
        let doc = xml::parse(&src)?;
        let t = target(&src, &doc, id)?;
        let p = t.node_in(&doc)?;
        list.retain(|m| spots[m.to].is_some() && seats(p, &t, &captions[m.to].covers(m)));
    }

    let seqs = Counted::read(&doc, &paras.iter().map(|p| p.node).collect::<Vec<_>>());
    adopt(&mut captions, &seqs);
    let free: Vec<usize> = (0..captions.len()).filter(|i| !captions[*i].auto && spots[*i].is_some()).collect();
    let (codes, starts) = codes(&captions, &free, &seqs, &|level| chapters(&model, level));

    // Les légendes citées ont un signet sur leur numéro.
    let mut to: Vec<usize> = body.values().chain(notes.iter().map(|(_, list)| list)).flatten().map(|m| m.to).collect();
    to.sort_unstable();
    to.dedup();
    let mut names: HashMap<usize, String> = to.iter().filter_map(|i| Some((*i, spots[*i].clone()??))).collect();
    to.retain(|i| !names.contains_key(i));
    let ids = next_ids(docx, to.len() as u32)?;
    let seed: String = to.iter().map(|i| format!("{}{}", captions[*i].cited.family, captions[*i].cited.value)).collect();
    let marks: HashMap<usize, (u32, String)> = to.iter().copied().zip(ids.into_iter().zip(fresh_names(docx, "_Ref", &seed, to.len())?)).collect();
    names.extend(marks.iter().map(|(i, (_, name))| (*i, name.clone())));

    let mut covers: HashMap<usize, Vec<Cover>> = HashMap::new();
    for (i, code) in &codes {
        let c = &captions[*i];
        covers.entry(c.at).or_default().push(Cover { at: c.digits.clone(), code: code.clone(), mark: marks.get(i).cloned() });
    }
    let mut mentions = 0;
    for (k, list) in &body {
        covers.entry(*k).or_default().extend(list.iter().map(|m| Cover::citing(&captions[m.to], &names[&m.to], m)));
        mentions += list.len();
    }
    let mut edits = Vec::new();
    for (k, list) in &mut covers {
        list.sort_by_key(|c| c.at.start);
        edits.extend(dress(&src, paras[*k].node, &targets[k], list));
    }
    // Un numéro que Word tenait déjà n'a besoin que de son signet.
    for (i, mark) in marks.iter().filter(|(i, _)| captions[**i].auto) {
        let c = &captions[*i];
        edits.extend(enclose(&targets[&c.at], &c.told(), &opened(mark), &shut(mark)).unwrap_or_default());
    }
    // Une suite qui commence à 5 le doit au début du document, et non à sa
    // première figure, qui peut partir.
    if let Some(p) = paras.first().filter(|_| !starts.is_empty()) {
        let hidden: String = starts.iter().map(|code| open(code, "") + &close("")).collect();
        match content_after_ppr(p.node) {
            Some(r) => edits.push((r.start..r.start, hidden)),
            None => edits.push(crate::structure::head_edit(&src, p.node, hidden)),
        }
    }
    if !edits.is_empty() {
        docx.set_part(DOCUMENT, xml::splice(&src, edits)?);
    }
    for (id, list) in notes.iter().filter(|(_, list)| !list.is_empty()) {
        let (story, src) = docx.story_src(id)?;
        let doc = xml::parse(&src)?;
        let t = target(&src, &doc, id)?;
        let covers: Vec<Cover> = list.iter().map(|m| Cover::citing(&captions[m.to], &names[&m.to], m)).collect();
        docx.set_part(&story.part, xml::splice(&src, dress(&src, t.node_in(&doc)?, &t, &covers))?);
        mentions += list.len();
    }
    Ok(Automated { captions: codes.len(), mentions })
}

/// Le signet qui tient déjà le numéro de la légende `c`, et lui seul. `None` : rien
/// ne peut le tenir.
fn spot(p: Node, t: &Target, c: &Caption) -> Option<Option<String>> {
    if !c.auto {
        return seats(p, t, &c.digits).then_some(None);
    }
    enclose(t, &c.told(), "", "").map(|_| holding(p, t, &c.told()))
}

/// Ces caractères sont-ils du texte qu'on retouche, d'un seul tenant ?
fn seats(p: Node, t: &Target, at: &Range<usize>) -> bool {
    if let Some((number, own)) = within(t, at) {
        return number.typed(&own);
    }
    let over = t.inline.pieces.iter().zip(&t.spans).filter(|(_, s)| s.is_some_and(|(a, b)| a < at.end && at.start < b));
    let Some(runs) = over.map(|(piece, _)| Some(t.inline.runs[piece.run?.0].range.start)).collect::<Option<Vec<usize>>>() else { return false };
    let mut homes = p.descendants().filter(|n| is_w(*n, "r") && runs.contains(&n.range().start)).map(|n| n.parent().map(|x| x.id()));
    let home = homes.next();
    home.is_some() && homes.all(|x| Some(x) == home)
}

pub(crate) fn opened((id, name): &(u32, String)) -> String {
    format!("<w:bookmarkStart w:id=\"{id}\" w:name=\"{}\"/>", escape_attr(name))
}

pub(crate) fn shut((id, _): &(u32, String)) -> String {
    format!("<w:bookmarkEnd w:id=\"{id}\"/>")
}

/// Les retouches qui posent `covers`, dans l'ordre du texte, dans le paragraphe
/// `p` : ses runs se coupent autour des chiffres, qui gardent leur allure.
pub(crate) fn dress(src: &str, p: Node, t: &Target, covers: &[Cover]) -> Vec<(Range<usize>, String)> {
    let looks: HashMap<usize, Node> = p.descendants().filter(|n| is_w(*n, "r")).map(|n| (n.range().start, n)).collect();
    let mut edits = Vec::new();
    for (ri, (run, start)) in t.inline.runs.iter().zip(run_starts(t)).enumerate() {
        let Some(start) = start else { continue };
        let end = start + run_len(t, ri);
        let rpr = looks.get(&run.range.start).map(|n| plain_rpr(src, *n)).unwrap_or_default();
        let mut marks: Vec<(usize, String)> = Vec::new();
        for c in covers {
            if (start..end).contains(&c.at.start) {
                marks.push((c.at.start, c.mark.as_ref().map(opened).unwrap_or_default() + &open(&c.code, &rpr)));
            }
            if start < c.at.end && c.at.end <= end {
                marks.push((c.at.end, close(&rpr) + &c.mark.as_ref().map(shut).unwrap_or_default()));
            }
        }
        if marks.is_empty() {
            continue;
        }
        let written = |toks: &[Tok]| if toks.is_empty() { String::new() } else { run_xml(&run.start_tag, &run.rpr, toks, false) };
        let (mut out, mut rest, mut at) = (String::new(), run.toks.clone(), start);
        for (k, mark) in marks {
            let (left, _, right) = cut(&rest, k - at, k - at);
            out.push_str(&written(&left));
            out.push_str(&mark);
            (rest, at) = (right, k);
        }
        edits.push((run.range.clone(), out + &written(&rest)));
    }
    // Les chiffres d'une équation sont dans ses signes.
    edits.extend(covers.iter().filter_map(|c| {
        let (number, own) = within(t, &c.at)?;
        let (open, shut) = c.mark.as_ref().map(|m| (opened(m), shut(m))).unwrap_or_default();
        number.count(&own, &c.code, &open, &shut)
    }));
    edits
}

/// Un champ `SEQ` du document : le rang de son paragraphe, son étiquette et son
/// code.
struct Counted {
    at: usize,
    series: String,
    code: Code,
}

impl Counted {
    /// Ceux qui comptent, dans l'ordre.
    fn read(doc: &roxmltree::Document, paras: &[Node]) -> Vec<Counted> {
        let rank: HashMap<_, usize> = paras.iter().enumerate().map(|(k, p)| (p.id(), k)).collect();
        let all = fields(doc.root());
        let codes: Vec<Code> = all.iter().map(|f| Code::read(&f.code)).collect();
        let home = |n: Node| n.ancestors().filter_map(|a| rank.get(&a.id()).copied()).next();
        (0..all.len())
            .filter(|k| codes[*k].name() == "SEQ" && counts(&all, &codes, *k))
            .filter_map(|k| Some(Counted { at: home(all[k].first)?, series: codes[k].arg(0)?.to_string(), code: codes[k].clone() }))
            .collect()
    }
}

/// Une légende tapée compte avec celles de sa sorte que Word numérote déjà, et
/// que rien ne distingue d'elle.
fn adopt(captions: &mut [Caption], seqs: &[Counted]) {
    let mut known: HashMap<String, String> = HashMap::new();
    for c in captions.iter().filter(|c| c.auto) {
        known.entry(c.cited.family.clone()).or_insert_with(|| c.series.clone());
    }
    for c in captions.iter_mut().filter(|c| !c.auto) {
        if let Some(id) = known.get(&c.cited.family).or_else(|| seqs.iter().map(|s| &s.series).find(|s| s.eq_ignore_ascii_case(&c.series))) {
            c.series = id.clone();
        }
    }
}

/// Le code du champ que reçoit chaque légende tapée de `free`, pour que Word compte
/// ce qu'elle disait ; et ceux, cachés, qui font commencer une suite ailleurs qu'à
/// 1.
///
/// La plupart n'ont besoin de rien. `\c` répète le numéro d'avant (« 1b » après
/// « 1a ») ; `\s 1` repart à chaque chapitre ; `\r 7` saute à 7. Des numéros de 1 à
/// N dans le désordre se remettent dans l'ordre : c'est ce que fait ce geste.
fn codes(captions: &[Caption], free: &[usize], seqs: &[Counted], chapters: &dyn Fn(u8) -> Vec<usize>) -> (HashMap<usize, String>, Vec<String>) {
    let mut out = HashMap::new();
    let mut starts = Vec::new();
    let mut ids: Vec<String> = free.iter().map(|i| captions[*i].series.to_lowercase()).collect();
    ids.sort_unstable();
    ids.dedup();
    for id in ids {
        let mine: Vec<usize> = free.iter().copied().filter(|i| captions[*i].series.to_lowercase() == id).collect();
        let held: Vec<&Counted> = seqs.iter().filter(|s| s.series.to_lowercase() == id).collect();
        let name = &captions[mine[0]].series;
        let plain = held.first().map_or_else(|| format!(r"SEQ {name} \* ARABIC"), |s| anew(&s.code, None));
        let numbers: Vec<u32> = mine.iter().map(|i| captions[*i].cited.value).collect();
        let level = |code: &Code| code.value(r"\s").and_then(|v| v.parse().ok());
        let count = |plain: &str, first: u32| -> Vec<String> {
            let mut run = Series::default();
            run.value = first;
            let mut ahead = held.iter().peekable();
            let mut told = Vec::with_capacity(mine.len());
            let mut parts: HashMap<u8, Vec<usize>> = HashMap::new();
            let mut step = |run: &mut Series, code: &Code, at: usize| {
                let chapter = level(code).map(|l| parts.entry(l).or_insert_with(|| chapters(l))[at]);
                run.next(code, chapter);
            };
            for i in &mine {
                let c = &captions[*i];
                while let Some(s) = ahead.next_if(|s| s.at < c.at) {
                    step(&mut run, &s.code, s.at);
                }
                let n = c.cited.value;
                let mut code = plain.to_string();
                let mut trial = run.clone();
                step(&mut trial, &Code::read(&code), c.at);
                if trial.value != n {
                    code.push_str(&if run.value == n { r" \c".to_string() } else { format!(r" \r {n}") });
                    trial = run.clone();
                    step(&mut trial, &Code::read(&code), c.at);
                }
                run = trial;
                told.push(code);
            }
            told
        };
        let jumps = |codes: &[String]| codes.iter().any(|c| c.contains(r"\r"));
        let mut told = count(&plain, 0);
        if jumps(&told) && held.is_empty() {
            let mut sorted = numbers.clone();
            sorted.sort_unstable();
            let ways = [
                (format!(r"{plain} \s 1"), 0),
                // Tout le document est le chapitre d'un autre.
                (plain.clone(), numbers[0].saturating_sub(1)),
            ];
            if sorted.iter().copied().eq(1..=numbers.len() as u32) {
                told = vec![plain.clone(); mine.len()];
            } else if let Some((codes, first)) = ways.iter().map(|(code, first)| (count(code, *first), *first)).find(|(codes, _)| !jumps(codes)) {
                if first > 0 {
                    starts.push(format!(r"SEQ {name} \h \r {first}"));
                }
                told = codes;
            }
        }
        out.extend(mine.into_iter().zip(told));
    }
    (out, starts)
}
