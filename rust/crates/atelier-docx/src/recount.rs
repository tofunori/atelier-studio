//! Les numéros qui suivent : ce que montrent les champs `SEQ` (« Figure 2 »)
//! et les renvois qui les citent, une fois qu'un geste a ajouté, déplacé ou
//! retiré une légende.
//!
//! Word n'y revient qu'à la demande (F9). Ici, le geste qui change la suite des
//! numéros la recompte aussitôt, hors suivi : personne n'a écrit ces chiffres.
//! Celui qui n'y touche pas laisse tout tel que Word l'a laissé, même un numéro
//! périmé.
//!
//! Les règles du compte sont celles que wordcraft a mesurées dans Word
//! (`references/fields.rs`, licence MIT) : un champ barré garde son numéro et ne
//! compte pas, un champ verrouillé compte sans changer, une zone de texte compte
//! là où elle est ancrée.

use crate::caption::Words;
use crate::field::{Bookmark, Code, Field, bookmarks, fields, show};
use crate::lists::{Numbers, numeral};
use crate::model::Sheet;
use crate::structure::mark_struck;
use crate::xml::{self, is_w};
use crate::{DOCUMENT, Docx, Result};
use roxmltree::{Document, Node};
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::ops::Range;

/// La suite des numéros du document, avec les mots qu'un renvoi en répète, lue dans
/// son texte brut : tant qu'elle ne change pas, il n'y a rien à recompter. `None` :
/// il n'en a pas.
pub(crate) fn trace(docx: &mut Docx) -> Option<u64> {
    let now = docx.edits();
    if let Some((_, seen)) = docx.counted.filter(|(at, _)| *at == now) {
        return seen;
    }
    let seen = sequence(docx.document_xml());
    docx.counted = Some((now, seen));
    seen
}

fn sequence(src: &str) -> Option<u64> {
    // Une recherche simple d'abord : la plupart des frappes n'iront pas plus loin.
    if !src.contains("SEQ ") {
        return None;
    }
    let mut seen: Vec<(usize, &str)> = Vec::new();
    for (at, _) in src.match_indices("SEQ ") {
        let Some(open) = src[..at].rfind('<') else { continue };
        let tag = &src[open..at];
        let is = |kinds: &[&str]| kinds.iter().any(|t| tag.starts_with(t));
        let math = is(&["<m:t>", "<m:t "]);
        let end = if is(&["<w:fldSimple"]) {
            "</w:fldSimple>"
        } else if math || is(&["<w:instrText", "<w:delInstrText"]) {
            "w:fldCharType=\"end\""
        } else {
            continue;
        };
        // Le mot devant le numéro compte s'il est dans un signet : « Figure 2 ». Une
        // équation se barre par le dehors : tout ce qui précède son numéro compte.
        let line = src[..open].rmatch_indices("<w:p").find(|(i, _)| matches!(src.as_bytes().get(i + 4), Some(b' ' | b'>'))).map_or(open, |(i, _)| i);
        let from = if math { line } else { src[line..open].find("<w:bookmarkStart ").map_or(open, |n| line + n) };
        seen.push((from, &src[from..src[at..].find(end).map_or(src.len(), |n| at + n)]));
    }
    if seen.is_empty() {
        return None;
    }
    // Des numéros par chapitre bougent aussi avec les titres.
    let mut hash = DefaultHasher::new();
    if seen.iter().any(|(_, f)| f.contains("\\s")) {
        for tag in ["<w:pStyle ", "<w:outlineLvl ", "<w:numId ", "<w:ilvl "] {
            seen.extend(src.match_indices(tag).map(|(at, _)| (at, &src[at..src[at..].find('>').map_or(src.len(), |n| at + n)])));
        }
    }
    // « ci-dessus » suit ce qu'il cite, qui change de place sans changer de numéro.
    let sides = sides(src);
    if !sides.is_empty() {
        let marks = src.match_indices("<w:bookmarkStart ").map(|(at, _)| (at, &src[at..src[at..].find('>').map_or(src.len(), |n| at + n)]));
        let named = |tag: &str| tag.split("w:name=\"").nth(1).and_then(|t| t.split('"').next()).is_some_and(|name| sides.iter().any(|(_, code)| code.split_whitespace().nth(1).is_some_and(|w| w.eq_ignore_ascii_case(name))));
        seen.extend(marks.filter(|(_, tag)| named(tag)));
        seen.extend(sides);
    }
    seen.sort_unstable_by_key(|(at, _)| *at);
    seen.iter().for_each(|(_, text)| text.hash(&mut hash));
    Some(hash.finish())
}

/// Les renvois qui disent où est ce qu'ils citent (`REF _Ref1 \p`), et leur place.
fn sides(src: &str) -> Vec<(usize, &str)> {
    if !src.contains(r"\p") {
        return Vec::new();
    }
    let code = |at: usize| &src[at..src[at..].find(['<', '"']).map_or(src.len(), |n| at + n)];
    src.match_indices("REF ").map(|(at, _)| (at, code(at))).filter(|(_, code)| code.split_whitespace().any(|w| w == r"\p")).collect()
}

/// Recompte les numéros du corps, puis les renvois qui les citent. Dit si l'un
/// d'eux a changé.
pub(crate) fn settle(docx: &mut Docx) -> Result<bool> {
    settle_and_check_offsets(docx).map(|(changed, _)| changed)
}

/// Si une légende « 10 » devient « 9 », les positions de frappe mesurées
/// avant le geste ne sont plus celles du nouveau texte. Les renvois dans
/// une autre histoire (note, en-tête…) comptent eux aussi.
pub(crate) fn settle_and_check_offsets(docx: &mut Docx) -> Result<(bool, bool)> {
    let start = docx.edits();
    let sheet = docx.sheet()?;
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    let all = fields(doc.root());
    let mut same_offsets = true;
    let mut edits = Vec::new();
    for (number, f) in numbers(&doc, &all, &sheet).into_iter().zip(&all) {
        if let Some(n) = number.filter(|n| *n != f.text) {
            same_offsets &= n.chars().count() == f.text.chars().count();
            edits.extend(show(&src, f, &n));
        }
    }
    if !edits.is_empty() {
        docx.set_part(DOCUMENT, xml::splice(&src, edits)?);
    }
    echo(docx, &mut same_offsets)?;
    turn(docx, &mut same_offsets)?;
    Ok((docx.edits() != start, same_offsets))
}

/// Où sont, sous `n`, les numéros qui suivent : une légende et sa copie barrée,
/// d'où elle vient, peuvent ne différer que par eux.
pub(crate) fn told(n: Node) -> Vec<Range<usize>> {
    let ours = |f: &Field| ["SEQ", "STYLEREF", "REF", "PAGEREF"].contains(&Code::read(&f.code).name());
    fields(n).into_iter().filter(ours).filter_map(|f| f.shown).collect()
}

/// Le champ est-il parti ? Un `w:fldSimple` garde son enveloppe autour d'un
/// texte barré.
fn gone(f: &Field) -> bool {
    f.struck || f.text.is_empty() && f.first.descendants().any(|n| n.range() == f.at && n.descendants().any(|x| is_w(x, "delText")))
}

/// Le champ de rang `k` compte-t-il ? Pas s'il est barré, ni s'il est dans la copie
/// de secours d'un dessin ; et le numéro que cite un renvoi, ou une liste des
/// figures, n'en est pas un de plus.
pub(crate) fn counts(all: &[Field], codes: &[Code], k: usize) -> bool {
    let mut around = std::iter::successors(all[k].inside, |i| all[*i].inside);
    !gone(&all[k]) && !all[k].spare && !around.any(|i| ["REF", "TOC", "PAGEREF"].contains(&codes[i].name()))
        // Un second mot vise un signet : le champ répète le numéro d'un autre.
        && (codes[k].name() != "SEQ" || codes[k].arg(1).is_none())
}

/// Ce que chaque champ doit montrer ; `None` : ce n'est pas un numéro, ou il
/// garde le sien.
fn numbers(doc: &Document, all: &[Field], sheet: &Sheet) -> Vec<Option<String>> {
    let codes: Vec<Code> = all.iter().map(|f| Code::read(&f.code)).collect();
    let chapters = if codes.iter().any(|c| c.name() == "SEQ" && c.has(r"\s") || c.name() == "STYLEREF") { Chapters::read(doc, sheet) } else { Chapters::default() };
    let mut out: Vec<Option<String>> = vec![None; all.len()];
    let mut series: HashMap<String, Series> = HashMap::new();
    for (k, (f, code)) in all.iter().zip(&codes).enumerate() {
        if !counts(all, &codes, k) {
            continue;
        }
        let number = match code.name() {
            "SEQ" => code.arg(0).map(|label| {
                let run = series.entry(label.to_lowercase()).or_default();
                run.next(code, code.value(r"\s").and_then(|v| v.parse().ok()).map(|level| chapters.above(f.at.start, level).0));
                let own = code.values(r"\*").any(|v| !v.eq_ignore_ascii_case("MERGEFORMAT"));
                if code.has(r"\h") && !own { String::new() } else { numeral(run.value, code.values(r"\*")) }
            }),
            "STYLEREF" if code.has(r"\s") => code.arg(0).and_then(|v| v.parse().ok()).and_then(|level| chapters.above(f.at.start, level).1).filter(|n| !n.is_empty()),
            _ => None,
        };
        out[k] = number.filter(|_| !f.locked);
    }
    // La copie de secours d'un dessin montre les mêmes numéros que lui.
    let drawing = |f: &Field| f.first.ancestors().find(|a| a.tag_name().name() == "AlternateContent").map(|n| n.id());
    let mut met: HashMap<_, usize> = HashMap::new();
    for (k, f) in all.iter().enumerate().filter(|(_, f)| f.spare) {
        let Some(home) = drawing(f) else { continue };
        let nth = met.entry(home).or_default();
        let twin = all.iter().enumerate().filter(|(_, x)| !x.spare && drawing(x) == Some(home)).nth(*nth);
        *nth += 1;
        if let Some((i, _)) = twin.filter(|(i, _)| codes[*i] == codes[k]) {
            out[k] = out[i].clone();
        }
    }
    out
}

/// Les numéros d'une même étiquette (`Figure`), l'un après l'autre.
#[derive(Clone, Default)]
pub(crate) struct Series {
    pub value: u32,
    /// Le titre après lequel elle a repris, pour des numéros par chapitre.
    chapter: Option<usize>,
}

impl Series {
    /// Le numéro du champ `code`, sous le titre de rang `chapter`.
    pub(crate) fn next(&mut self, code: &Code, chapter: Option<usize>) {
        if chapter.is_some() && chapter != self.chapter {
            (self.value, self.chapter) = (0, chapter);
        }
        if let Some(n) = code.value(r"\r").and_then(|v| v.parse().ok()) {
            self.value = n;
        } else if !code.has(r"\c") {
            self.value += 1;
        }
    }
}

/// Les titres du corps, dans l'ordre : où ils sont, leur niveau et leur numéro.
#[derive(Default)]
struct Chapters(Vec<(usize, u8, String)>);

impl Chapters {
    fn read(doc: &Document, sheet: &Sheet) -> Chapters {
        let mut numbers = Numbers::default();
        let mut out = Vec::new();
        for p in doc.descendants().filter(|n| is_w(*n, "p")) {
            let label = numbers.next(sheet.styles(), p).filter(|n| !n.bullet).map(|n| n.label).unwrap_or_default();
            if let Some(level) = sheet.level_of(p).filter(|l| *l > 0 && !mark_struck(p)) {
                out.push((p.range().start, level, label.trim_end_matches(['.', ')', ' ']).to_string()));
            }
        }
        Chapters(out)
    }

    /// Le rang du dernier titre de niveau `level` ou plus haut avant la
    /// position `at` (0 s'il n'y en a pas), et le numéro du dernier de ce
    /// niveau même.
    fn above(&self, at: usize, level: u8) -> (usize, Option<String>) {
        let before = || self.0.iter().enumerate().take_while(|(_, (start, ..))| *start < at);
        let rank = before().filter(|(_, (_, l, _))| *l <= level).last().map_or(0, |(k, _)| k + 1);
        (rank, before().filter(|(_, (_, l, _))| *l == level).last().map(|(_, (_, _, label))| label.clone()))
    }
}

/// Les renvois à un signet qui tient un numéro montrent ce qu'il montre
/// maintenant, dans le corps comme dans les notes.
fn echo(docx: &mut Docx, same_offsets: &mut bool) -> Result<()> {
    let told = {
        let doc = xml::parse(docx.document_xml())?;
        let all = fields(doc.root());
        let seqs: Vec<&Field> = all.iter().filter(|f| Code::read(&f.code).name() == "SEQ").collect();
        let holds = |b: &Bookmark| seqs.iter().any(|f| b.start.range().start <= f.at.start && f.at.end <= b.end.range().end);
        let paragraph = |n: Node| n.ancestors().find(|a| is_w(*a, "p")).map(|p| p.id());
        let whole = bookmarks(doc.root()).into_iter().filter(|b| paragraph(b.start) == paragraph(b.end) && holds(b));
        // Vide : sa légende est barrée ; le renvoi garde ce qu'il disait.
        whole.map(|b| (b.name.to_lowercase(), b.text())).filter(|(_, t)| !t.is_empty()).collect::<HashMap<_, _>>()
    };
    if told.is_empty() {
        return Ok(());
    }
    for part in docx.story_parts() {
        let Some(src) = docx.part(&part)?.filter(|s| s.contains("REF ")) else { continue };
        let doc = xml::parse(&src)?;
        let mut edits = Vec::new();
        for f in fields(doc.root()).iter().filter(|f| !f.locked && !gone(f)) {
            let code = Code::read(&f.code);
            // `\p`, `\r`, `\n`, `\w` disent où est la cible, ou son numéro de liste.
            if code.name() != "REF" || [r"\p", r"\r", r"\n", r"\w"].iter().any(|s| code.has(s)) {
                continue;
            }
            if let Some(text) = code.arg(0).and_then(|n| told.get(&n.to_lowercase())).map(|t| cased(t, &code)).filter(|t| *t != f.text) {
                *same_offsets &= text.chars().count() == f.text.chars().count();
                edits.extend(show(&src, f, &text));
            }
        }
        if !edits.is_empty() {
            docx.set_part(&part, xml::splice(&src, edits)?);
        }
    }
    Ok(())
}

/// Un renvoi qui dit seulement où est ce qu'il cite, « ci-dessus » ou « ci-dessous »,
/// le dit de là où ils sont maintenant tous les deux. Un autre mot reste.
fn turn(docx: &mut Docx, same_offsets: &mut bool) -> Result<()> {
    if sides(docx.document_xml()).is_empty() {
        return Ok(());
    }
    let src = docx.document_xml().to_string();
    let doc = xml::parse(&src)?;
    // Une légende barrée laisse au renvoi ce qu'il disait.
    let marks: HashMap<String, usize> = bookmarks(doc.root()).iter().filter(|b| !b.text().is_empty()).map(|b| (b.name.to_lowercase(), b.start.range().start)).collect();
    let mut edits = Vec::new();
    for f in fields(doc.root()).iter().filter(|f| !f.locked && !gone(f)) {
        let code = Code::read(&f.code);
        if code.name() != "REF" || !code.has(r"\p") || [r"\r", r"\n", r"\w"].iter().any(|s| code.has(s)) {
            continue;
        }
        let Some(at) = code.arg(0).and_then(|n| marks.get(&n.to_lowercase())) else { continue };
        let said = f.text.to_lowercase();
        let Some(words) = [true, false].map(Words::of).into_iter().find(|w| [w.above, w.below].contains(&said.as_str())) else { continue };
        let now = if *at < f.at.start { words.above } else { words.below };
        if now != said {
            let mut rest = now.chars();
            let first = rest.next().filter(|_| f.text.starts_with(char::is_uppercase)).map(|c| c.to_uppercase().chain(rest).collect::<String>());
            let text = first.unwrap_or_else(|| now.to_string());
            *same_offsets &= text.chars().count() == f.text.chars().count();
            edits.extend(show(&src, f, &text));
        }
    }
    if !edits.is_empty() {
        docx.set_part(DOCUMENT, xml::splice(&src, edits)?);
    }
    Ok(())
}

/// `text` dans la casse que demande un renvoi (`\* lower`…).
fn cased(text: &str, code: &Code) -> String {
    let mut out = text.to_string();
    for v in code.values(r"\*") {
        out = match v.to_ascii_lowercase().as_str() {
            "lower" => out.to_lowercase(),
            "upper" => out.to_uppercase(),
            "firstcap" => {
                let mut rest = out.chars();
                rest.next().map(|c| c.to_uppercase().chain(rest).collect()).unwrap_or_default()
            }
            _ => out,
        };
    }
    out
}
