//! Ce que le document tient dans son texte, tel que l'agent le lit et l'écrit : le
//! numéro d'une légende, une citation, un renvoi. « {renvoi p14 : Figure 2} » cite
//! la légende du paragraphe p14 : dans un texte qu'il pose, c'est un renvoi de
//! Word, dont le numéro suit la légende ; dans un passage qu'il réécrit, ceux
//! qu'il garde restent en place, vivants.

use atelier_docx::caption_edit;
use atelier_docx::crossref::Form;
use atelier_docx::model::{DocModel, Para};
use atelier_docx::ops::{self, Op};
use atelier_docx::{Docx, DocxError, Result, Signature};
use serde_json::{Value, json};
use std::ops::Range;

const REF: &str = "{renvoi ";
const NUMBER: &str = "{numéro ";
const CITE: &str = "{citation ";
const PAGE: &str = "{page ";

const NO_NUMBER: &str = "le numéro d'une légende ne se tape pas : action caption pour légender une figure ou un tableau";
const NO_PAGE: &str = "un numéro de page est tenu par le document : garder {page p14 : 3} là où il est, ou citer la légende par {renvoi p14 : Figure 2}";
const NO_CITE: &str = "une citation ne s'écrit pas à la main : action cite (clés de cite_search)";

fn refuse<T>(why: impl Into<String>) -> Result<T> {
    Err(DocxError(why.into()))
}

/// La première notation de `text` : sa sorte, sa place, et ce qu'elle tient.
fn next<'t>(text: &'t str) -> Option<(&'static str, Range<usize>, &'t str)> {
    let read = |open: &'static str| {
        let at = text.find(open)?;
        let inside = &text[at + open.len()..];
        let inside = &inside[..inside.find('}')?];
        Some((open, at..at + open.len() + inside.len() + 1, inside))
    };
    [REF, NUMBER, CITE, PAGE].into_iter().filter_map(read).min_by_key(|(_, at, _)| at.start)
}

/// Ce que montre une notation, après ses deux points.
fn shown<'t>(open: &str, inside: &'t str) -> &'t str {
    match inside.split_once(':') {
        Some((_, shown)) if open != NUMBER => shown.trim(),
        _ => inside.trim(),
    }
}

/// `req`, où ce que l'agent cherche se lit comme sur la page : « {renvoi p14 :
/// Figure 2} » y est « Figure 2 ». Ce qu'il dit aussi, dans un commentaire ou une
/// réponse, sauf là où un renvoi peut vivre.
pub(super) fn as_shown(action: &str, req: &Value) -> Value {
    let mut req = req.clone();
    let live = matches!(action, "insert_paragraph" | "insert_note" | "caption");
    for key in ["find", "text"].into_iter().filter(|k| *k == "find" || !live) {
        let Some(Value::String(text)) = req.get_mut(key) else { continue };
        while let Some((open, at, inside)) = next(text) {
            let said = shown(open, inside).to_string();
            text.replace_range(at, &said);
        }
    }
    req
}

/// Un renvoi à poser.
#[derive(Clone)]
struct Ref {
    /// Sa place dans le texte, tel qu'il se lira.
    at: Range<usize>,
    /// Le rang de la légende citée, quand l'agent a lu le document.
    to: usize,
    form: Form,
}

/// Un texte que l'agent pose.
pub(super) struct Written {
    /// Tel qu'il se lira, renvois compris.
    text: Vec<char>,
    refs: Vec<Ref>,
    /// Le numéro d'une légende et les citations qu'il recopie, et pourquoi il ne
    /// peut pas les écrire ailleurs.
    copied: Vec<(Range<usize>, &'static str)>,
    /// Paragraphes qu'avait le document.
    paragraphs: usize,
}

impl Written {
    /// Ce que l'agent écrit de neuf : il n'a rien à y recopier, sinon le numéro
    /// de la légende qu'il pose (`caption`), que le document écrit à sa place.
    /// À lire avant : il nomme les paragraphes comme il les a lus.
    pub(super) fn fresh(d: &mut Docx, text: &str, caption: bool) -> Result<Written> {
        let out = Written::read(d, text)?;
        match out.copied.iter().find(|(_, why)| !(caption && *why == NO_NUMBER)) {
            Some((_, why)) => refuse(*why),
            None => Ok(out),
        }
    }

    fn read(d: &mut Docx, text: &str) -> Result<Written> {
        let mut out = Written { text: Vec::new(), refs: Vec::new(), copied: Vec::new(), paragraphs: 0 };
        let model = next(text).map(|_| d.model()).transpose()?;
        let mut rest = text;
        while let (Some((open, at, inside)), Some(model)) = (next(rest), &model) {
            out.paragraphs = model.paragraphs.len();
            out.text.extend(rest[..at.start].chars());
            let from = out.text.len();
            if open == REF {
                let to = inside.split_once(':').map_or(inside, |(to, _)| to).trim();
                let (to, form, said) = cited(model, to, inside.split_once(':').map_or("", |(_, said)| said.trim()))?;
                out.text.extend(said.chars());
                out.refs.push(Ref { at: from..out.text.len(), to, form });
            } else {
                out.text.extend(shown(open, inside).chars());
                out.copied.push((from..out.text.len(), match open {
                    NUMBER => NO_NUMBER,
                    PAGE => NO_PAGE,
                    _ => NO_CITE,
                }));
            }
            rest = &rest[at.end..];
        }
        out.text.extend(rest.chars());
        Ok(out)
    }

    /// Le texte sans ses renvois, qui se posent ensuite ([`Written::lay`]).
    pub(super) fn bare(&self) -> String {
        let inside = |k: &usize| self.refs.iter().any(|r| r.at.contains(k));
        (0..self.text.len()).filter(|k| !inside(k)).map(|k| self.text[k]).collect()
    }

    /// Ce qu'il dit de `at.start` à `at.end`, sans rien de recopié.
    fn part(&self, at: &Range<usize>) -> Written {
        let own = self.refs.iter().filter(|r| within(&r.at, at));
        let refs = own.map(|r| Ref { at: r.at.start - at.start..r.at.end - at.start, ..r.clone() }).collect();
        Written { text: self.text[at.clone()].to_vec(), refs, copied: Vec::new(), paragraphs: self.paragraphs }
    }

    /// Pose ses renvois dans `paragraph`, où il finit à `end`, sinon avec lui.
    /// `new` : ce qui vient d'être posé, et qui a pu décaler les légendes citées.
    pub(super) fn lay(&self, d: &mut Docx, new: &mut Value, paragraph: &str, end: Option<usize>, sig: &Signature) -> Result<()> {
        if self.refs.is_empty() {
            return Ok(());
        }
        let model = d.model()?;
        let whole = model.all_paragraphs().find(|p| p.id == paragraph).map_or(0, |p| p.text.chars().count());
        let mut at = end.unwrap_or(whole);
        let more = model.paragraphs.len().saturating_sub(self.paragraphs);
        let first = ["paragraph", "of", "caption"].iter().filter_map(|k| rank(new[*k].as_str()?)).min().unwrap_or(0);
        let mut until = self.text.len();
        for r in self.refs.iter().rev() {
            at -= until - r.at.end;
            until = r.at.start;
            let to = format!("p{}", if r.to >= first { r.to + more } else { r.to });
            let done = ops::apply(d, &Op::InsertRef { paragraph: paragraph.to_string(), at, to, form: r.form, page: None, over: None }, true, sig)?;
            // Les numéros étaient tapés à la main : ils ne le sont plus.
            if let Some(told) = done.get("numbered") {
                new["numbered"] = told.clone();
            }
        }
        Ok(())
    }
}

/// Le rang d'un paragraphe du corps du texte (`p14`).
pub(super) fn rank(paragraph: &str) -> Option<usize> {
    paragraph.strip_prefix('p')?.parse().ok()
}

/// La légende que nomme `to`, elle-même ou ce qu'elle légende ; l'écriture que
/// demande `said` (« Figure 2 », « Fig. 2 », « 2 » ou « ci-dessus »), et comment elle
/// se lira.
fn cited(model: &DocModel, to: &str, said: &str) -> Result<(usize, Form, String)> {
    let Some(p) = rank(to).and_then(|k| model.paragraphs.get(k)) else {
        return refuse(format!("renvoi : « {to} » n'est pas le paragraphe d'une légende (écrire {{renvoi p14 : Figure 2}}, avec le paragraphe que donne read)"));
    };
    let own = if p.legend.is_some() { Some(p) } else { caption_edit::naming(model, to) };
    let Some((own, legend)) = own.and_then(|own| Some((rank(&own.id)?, own.legend.as_ref()?))) else {
        return refuse(format!("renvoi : {to} n'a pas de numéro à citer (action caption pour légender une figure ou un tableau)"));
    };
    let letters = |s: &str| s.chars().filter(|c| c.is_alphabetic()).collect::<String>().to_lowercase();
    let cite = &legend.cite;
    Ok(match (letters(said), cite.short.as_ref()) {
        _ if aside(model, said) => (own, Form::Above, said.to_string()),
        (w, _) if w.is_empty() && !said.is_empty() => (own, Form::Number, cite.number.clone()),
        (w, Some(short)) if letters(short) == w => (own, Form::Short, short.clone()),
        _ => (own, Form::Full, cite.full.clone()),
    })
}

/// `said` dit-il seulement où est ce qu'il cite, « ci-dessus » ?
fn aside(model: &DocModel, said: &str) -> bool {
    [model.words.above, model.words.below].contains(&said.to_lowercase().as_str())
}

// ---------------------------------------------------- un passage réécrit

fn within(a: &Range<usize>, b: &Range<usize>) -> bool {
    b.start <= a.start && a.end <= b.end
}

fn apart(a: &Range<usize>, b: &Range<usize>) -> bool {
    a.end <= b.start || b.end <= a.start
}

/// Un champ du passage que l'agent réécrit.
struct Held {
    /// Sa place dans le passage, et ce qu'il montre.
    at: Range<usize>,
    said: Vec<char>,
    /// Une citation : son identifiant.
    cite: Option<String>,
    /// Un renvoi : le rang de la légende qu'il cite, comment il l'écrit, et les mots
    /// qui la nomment quand il n'en montre que le numéro (« figure », « fig »).
    to: Option<usize>,
    form: Form,
    after: Option<Vec<String>>,
}

impl Held {
    /// Les champs de `p` entre les caractères `at`.
    fn all(model: &DocModel, p: &Para, at: &Range<usize>) -> Vec<Held> {
        let mut out: Vec<Held> = Vec::new();
        let mut end = 0;
        for seg in p.segments.iter().filter(|s| !matches!(s.rev, Some("del" | "moveFrom"))) {
            let own = end..end + seg.text.chars().count();
            end = own.end;
            if seg.kind != "field" || own.is_empty() || !within(&own, at) {
                continue;
            }
            let own = own.start - at.start..own.end - at.start;
            // Une citation tient parfois en plusieurs morceaux.
            if let Some(last) = out.last_mut().filter(|h| h.cite.is_some() && h.cite == seg.cite && h.at.end == own.start) {
                last.at.end = own.end;
                last.said.extend(seg.text.chars());
                continue;
            }
            // Une page reste où elle est : elle ne se cite pas ailleurs.
            let name = seg.refers.as_deref().filter(|_| seg.label.as_deref() != Some("pageref")).map(str::to_lowercase);
            let to = name.and_then(|name| model.paragraphs.iter().position(|p| p.anchors.iter().any(|a| a.to_lowercase() == name)));
            let cite = to.and_then(|k| model.paragraphs[k].legend.as_ref()).map(|l| &l.cite).filter(|c| c.number == seg.text);
            let word = |s: &String| s.split(|c: char| !c.is_alphabetic()).find(|w| !w.is_empty()).map(str::to_lowercase);
            let form = if aside(model, &seg.text) { Form::Above } else if cite.is_some() { Form::Number } else { Form::Full };
            let after = cite.map(|c| [Some(&c.full), c.short.as_ref()].into_iter().flatten().filter_map(word).collect());
            out.push(Held { at: own, said: seg.text.chars().collect(), cite: seg.cite.clone(), to, form, after });
        }
        out
    }

    /// Le texte `c` le dit-il à partir de `k` ? Un numéro seul, seulement après le
    /// mot qui le nomme : « 2 » n'est pas « 2 % ».
    fn told(&self, c: &[char], k: usize) -> bool {
        let end = k + self.said.len();
        let same = |(a, b): (&char, &char)| a == b || a.is_whitespace() && b.is_whitespace();
        let joined = |i: usize, f: fn(&char) -> bool| i > 0 && c.get(i).is_some_and(f) && f(&c[i - 1]);
        if end > c.len() || !c[k..end].iter().zip(&self.said).all(same) || joined(k, |c| c.is_alphanumeric()) || joined(end, char::is_ascii_digit) {
            return false;
        }
        let Some(words) = &self.after else { return true };
        let stop = c[..k].iter().rposition(|c| c.is_alphabetic()).map_or(0, |i| i + 1);
        let start = c[..stop].iter().rposition(|c| !c.is_alphabetic()).map_or(0, |i| i + 1);
        let word = c[start..stop].iter().collect::<String>().to_lowercase();
        words.iter().any(|w| *w == word || word.strip_suffix(['s', 'x']).is_some_and(|word| w == word))
    }
}

/// Ce que le passage et le texte qui le remplace ont en commun, et qui reste en
/// place : la tête d'une légende (`own` caractères), puis chaque champ que
/// l'agent a recopié, dans l'ordre. Les renvois qui changent de place se reposent.
fn kept(fields: &[Held], old: &[char], own: usize, new: &mut Written) -> Result<Vec<[Range<usize>; 2]>> {
    let mut out: Vec<[Range<usize>; 2]> = Vec::new();
    let head = own.min(old.len());
    if head > 0 && !(new.text.is_empty() && old.len() >= own) {
        if !new.text.starts_with(&old[..head]) || new.text.get(head).is_some_and(|c| c.is_alphanumeric()) {
            return refuse("le mot et le numéro d'une légende sont tenus par le document : ne retoucher que ce qui les suit. Pour changer le mot : action caption, avec paragraph et label");
        }
        out.push([0..head, 0..head]);
    }
    let mut moved = Vec::new();
    for h in fields.iter().filter(|h| h.at.start >= head) {
        let from = out.last().map_or(0, |[_, n]| n.end);
        let free = |at: &Range<usize>| new.refs.iter().all(|r| apart(&r.at, at));
        // Le même renvoi, écrit par l'agent ; de « Fig. 2 », le champ n'est que « 2 ».
        let asked = |at: &Range<usize>| new.refs.iter().any(|r| h.to == Some(r.to) && r.at.end == at.end && (r.at == *at || r.form == Form::Short) && new.text[at.clone()] == h.said[..]);
        let spot = |from: usize| (from..=new.text.len().saturating_sub(h.said.len())).map(|k| k..k + h.said.len()).find(|at| asked(at) || h.told(&new.text, at.start) && free(at));
        match (spot(from), h.to) {
            (Some(at), _) => {
                new.refs.retain(|r| r.at.end != at.end);
                out.push([h.at.clone(), at]);
            }
            (None, Some(to)) => moved.push((h, to)),
            (None, None) if h.cite.is_some() && spot(0).is_some() => {
                let said: String = h.said.iter().collect();
                return refuse(format!("la citation {said} est tenue par Zotero : garder les citations du passage dans le même ordre, ou retoucher seulement le texte qui les entoure"));
            }
            _ => {}
        }
    }
    for (h, to) in moved {
        let free = |at: &Range<usize>| new.refs.iter().map(|r| &r.at).chain(out.iter().map(|[_, n]| n)).all(|taken| apart(taken, at));
        let found = (0..new.text.len()).filter(|k| h.told(&new.text, *k)).map(|k| k..k + h.said.len()).find(free);
        new.refs.extend(found.map(|at| Ref { at, to, form: h.form }));
    }
    new.refs.sort_by_key(|r| r.at.start);
    match new.copied.iter().find(|(at, _)| !out.iter().any(|[_, n]| within(at, n))) {
        Some((_, why)) => refuse(*why),
        None => Ok(out),
    }
}

/// Ce qui diffère vraiment entre `a` dans `old` et `b` dans `new` : des mots
/// entiers, jamais un bout de champ ni de renvoi (`solid`).
fn differing(old: &[char], new: &[char], [a, b]: [Range<usize>; 2], solid: [&[Range<usize>]; 2]) -> [Range<usize>; 2] {
    let whole = |i: usize, solid: &[Range<usize>]| !solid.iter().any(|r| r.contains(&i));
    let same = |i: usize, j: usize| old[i] == new[j] && whole(i, solid[0]) && whole(j, solid[1]);
    let split = |c: &[char], i: usize| i > 0 && i < c.len() && c[i - 1].is_alphanumeric() && c[i].is_alphanumeric();
    let most = a.len().min(b.len());
    let mut head = (0..most).take_while(|k| same(a.start + k, b.start + k)).count();
    if head == a.len() && head == b.len() {
        return [a.end..a.end, b.end..b.end];
    }
    while head > 0 && (split(old, a.start + head) || split(new, b.start + head)) {
        head -= 1;
    }
    let mut tail = (0..most - head).take_while(|k| same(a.end - k - 1, b.end - k - 1)).count();
    while tail > 0 && (split(old, a.end - tail) || split(new, b.end - tail)) {
        tail -= 1;
    }
    [a.start + head..a.end - tail, b.start + head..b.end - tail]
}

/// Réécrit un passage où le document tient quelque chose, ou bien où l'agent écrit
/// un renvoi : seul change ce qui diffère. `None` : il n'y a rien de tel.
fn rewrite(d: &mut Docx, paragraph: Option<&str>, find: &str, occurrence: Option<usize>, with: &str, sig: &Signature) -> Result<Option<Value>> {
    let (id, start, end) = ops::place_of(d, paragraph, find, occurrence)?;
    let model = d.model()?;
    let Some(p) = model.all_paragraphs().find(|p| p.id == id) else { return Ok(None) };
    let fields = Held::all(&model, p, &(start..end));
    // Une légende commence par son mot et son numéro.
    let own = p.legend.as_ref().filter(|l| l.auto && !l.label.is_empty()).map_or(0, |l| l.at + l.number.chars().count());
    let mut new = Written::read(d, with)?;
    if fields.is_empty() && new.refs.is_empty() && new.copied.is_empty() && start >= own {
        return Ok(None);
    }
    new.paragraphs = model.paragraphs.len();
    let old: Vec<char> = find.chars().collect();
    let kept = kept(&fields, &old, own.saturating_sub(start), &mut new)?;
    let solid = [fields.iter().map(|h| h.at.clone()).collect::<Vec<_>>(), new.refs.iter().map(|r| r.at.clone()).collect()];
    let mut done = json!({"paragraph": id, "changes": []});
    let mut until = [old.len(), new.text.len()];
    for [a, b] in kept.into_iter().rev().chain([[0..0, 0..0]]) {
        let [gone, come] = differing(&old, &new.text, [a.end..until[0], b.end..until[1]], [&solid[0], &solid[1]]);
        until = [a.start, b.start];
        let part = new.part(&come);
        let with = part.bare();
        let at = start + gone.start;
        if !gone.is_empty() || !with.is_empty() {
            let one = ops::apply(d, &Op::ReplaceRange { paragraph: id.clone(), start: at, end: start + gone.end, with: with.clone(), props: None }, true, sig)?;
            if let (Some(all), Some(more)) = (done["changes"].as_array_mut(), one["changes"].as_array()) {
                all.extend(more.iter().cloned());
            }
        }
        part.lay(d, &mut done, &id, Some(at + with.chars().count()), sig)?;
    }
    Ok(Some(done))
}

/// Joue la retouche `op` en suivi, avec les renvois qu'écrit son texte.
pub(super) fn play(d: &mut Docx, mut op: Op, sig: &Signature) -> Result<Value> {
    let caption = matches!(op, Op::InsertCaption { .. });
    let text = match &mut op {
        Op::Replace { paragraph, find, occurrence, with } => {
            if let Some(done) = rewrite(d, paragraph.as_deref(), find, *occurrence, with, sig)? {
                return Ok(done);
            }
            return ops::apply(d, &op, true, sig);
        }
        Op::InsertParagraph { text, .. } | Op::InsertNote { text, .. } => text,
        Op::InsertCaption { ask, .. } => &mut ask.text,
        _ => return ops::apply(d, &op, true, sig),
    };
    let new = Written::fresh(d, text, caption)?;
    *text = new.bare();
    let mut done = ops::apply(d, &op, true, sig)?;
    let paragraph = match done["id"].as_str() {
        Some(note) => format!("{note}.p0"),
        None => done["paragraph"].as_str().unwrap_or_default().to_string(),
    };
    new.lay(d, &mut done, &paragraph, None, sig)?;
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::super::run;
    use super::super::tests::{invented, line};
    use super::*;

    /// Deux légendes tapées à la main, et des phrases autour.
    fn typed(root: &std::path::Path) -> impl Fn(&str, Value) -> std::result::Result<Value, String> {
        let body = [line("", "Début."), line("Lgende", "Figure 1. Albédo."), line("", "Milieu, selon la figure 2."), line("Lgende", "Figure 2. Fonte."), line("", "Fin.")];
        invented(root, &body.concat());
        let root = root.to_str().unwrap().to_string();
        move |action, mut req| {
            req["path"] = json!("article.docx");
            run(&root, "claude", action, &req)
        }
    }

    fn texts(root: &std::path::Path) -> Vec<String> {
        Docx::open(&root.join("article.docx")).unwrap().model().unwrap().paragraphs.iter().map(|p| p.text.clone()).collect()
    }

    #[test]
    fn les_renvois_ecrits_dans_un_texte_sont_vivants() {
        let dir = tempfile::tempdir().unwrap();
        let act = typed(dir.path());
        // Le paragraphe neuf décale celles qu'il cite ; trois écritures.
        let text = "La {renvoi p1 : Figure 1}, puis la {renvoi p3 : Fig. 2} et la {renvoi p3 : 2}.";
        let r = act("insert_paragraph", json!({"after": "p0", "text": text})).unwrap();
        assert_eq!(r["now"].as_str().unwrap().matches("{renvoi p2 : ").count(), 1, "{r}");
        assert_eq!(r["now"].as_str().unwrap().matches("{renvoi p4 : 2}").count(), 2, "{r}");
        assert!(r["numbered"].as_str().unwrap().contains("tapés à la main"), "{r}");
        assert_eq!(texts(dir.path())[1], "La Figure 1, puis la Fig.\u{a0}2 et la 2.");
        // À la place du numéro tapé, et dans une note.
        act("edit", json!({"paragraph": "p3", "find": "la {renvoi p4 : figure 2}", "with": "les {renvoi p2} et {renvoi p4 : 2}"})).unwrap();
        assert_eq!(texts(dir.path())[3], "Milieu, selon les Figure 1 et 2.");
        act("insert_note", json!({"find": "Fin", "text": "Comparer à la {renvoi p2 : Figure 1}."})).unwrap();
        let m = Docx::open(&dir.path().join("article.docx")).unwrap().model().unwrap();
        let note = m.notes.iter().map(|n| &n.paragraphs[0]).find(|p| p.text.ends_with(" Comparer à la Figure 1.")).expect("la note de l'agent");
        assert!(note.segments.iter().any(|s| s.refers.is_some()), "{note:?}");
        // Et dans les cellules d'un tableau neuf, posé avant elles.
        let r = act("insert_table", json!({"after": "p0", "rows": [["Carte", "{renvoi p2 : 1}"], ["Courbe", "la {renvoi p4 : Fig. 2}, en bas"]]})).unwrap();
        let m = Docx::open(&dir.path().join("article.docx")).unwrap().model().unwrap();
        let first = r["result"]["paragraph"].as_str().unwrap()[1..].parse::<usize>().unwrap();
        let cells: Vec<_> = m.paragraphs[first..first + 4].iter().map(|p| (p.text.as_str(), p.segments.iter().filter(|s| s.refers.is_some()).count())).collect();
        assert_eq!(cells, [("Carte", 0), ("1", 1), ("Courbe", 0), ("la Fig.\u{a0}2, en bas", 1)]);
    }

    #[test]
    fn un_passage_reecrit_garde_ses_numeros() {
        let dir = tempfile::tempdir().unwrap();
        let act = typed(dir.path());
        act("insert_paragraph", json!({"after": "p3", "text": "La {renvoi p1 : Figure 1} et la {renvoi p3 : 2} disent la même chose."})).unwrap();
        // Les numéros tenus, et ce qui est barré ou ajouté, dans le paragraphe `k`.
        let seen = |k: usize| {
            let m = Docx::open(&dir.path().join("article.docx")).unwrap().model().unwrap();
            let p = &m.paragraphs[k];
            let live = p.segments.iter().filter(|s| s.kind == "field" && s.rev != Some("del")).map(|s| s.text.clone()).collect::<Vec<_>>().join(" ");
            let struck = p.segments.iter().filter(|s| s.rev == Some("del")).map(|s| s.text.as_str()).collect::<String>();
            (p.text.clone(), live, struck)
        };
        let ok = |k: usize, text: &str, live: &str, struck: &str| assert_eq!(seen(k), (text.to_string(), live.to_string(), struck.to_string()));

        // Une légende : son numéro reste en place, avec ou sans la notation de `read`.
        act("edit", json!({"paragraph": "p1", "find": "Figure {numéro 1}. Albédo", "with": "Figure {numéro 1}. Albédo moyen"})).unwrap();
        ok(1, "Figure 1. Albédo moyen.", "1", "");
        act("edit", json!({"paragraph": "p3", "find": "Figure 2. Fonte.", "with": "Figure 2. Fonte en juin."})).unwrap();
        ok(3, "Figure 2. Fonte en juin.", "2", "");
        for (find, with) in [("Figure 1. Albédo", "Tableau 1. Albédo"), ("Figure 1. Albédo", "Fig. {numéro 1}. Albédo"), ("Figure 1. Albédo", "Figure 3. Albédo"), ("Figure", "Carte"), ("Figure 1. Albédo", "1. Albédo")] {
            let e = act("edit", json!({"paragraph": "p1", "find": find, "with": with})).unwrap_err();
            assert!(e.contains("tenus par le document"), "{e}");
        }

        // Une phrase : ce qui ne change pas n'est pas barré, et un renvoi recopié
        // sans sa notation en reste un.
        act("edit", json!({"paragraph": "p2", "find": "selon la figure 2.", "with": "selon la figure 2, en juin."})).unwrap();
        ok(2, "Milieu, selon la figure 2, en juin.", "2", "");
        act("edit", json!({"find": "Milieu, selon la figure 2, en juin.", "with": "En juin, la figure 2 ne dit rien de 2014."})).unwrap();
        assert_eq!((seen(2).0.as_str(), seen(2).1.as_str()), ("En juin, la figure 2 ne dit rien de 2014.", "2"));
        // Un renvoi change de légende, un autre s'en va.
        act("edit", json!({"paragraph": "p4", "find": "La Figure 1 et la 2 disent", "with": "La {renvoi p3 : Figure 2} dit"})).unwrap();
        assert_eq!((seen(4).0.as_str(), seen(4).1.as_str()), ("La Figure 2 dit la même chose.", "Figure 2"));
        // Un ajout de l'agent se retouche sans trace ; le reste est barré.
        assert_eq!(seen(4).2, "");
        // Un nombre seul n'est pas un renvoi, et deux renvois qui changent de place
        // se reposent.
        act("edit", json!({"paragraph": "p4", "find": "La {renvoi p3 : Figure 2} dit la même chose", "with": "2 % de fonte, selon les {renvoi p1 : Figure 1} et {renvoi p3 : 2}"})).unwrap();
        assert_eq!((seen(4).0.as_str(), seen(4).1.as_str()), ("2 % de fonte, selon les Figure 1 et 2.", "Figure 1 2"));
        act("edit", json!({"paragraph": "p2", "find": "la figure 2 ne dit rien", "with": "2 cas : la figure 2, où 2 % fond, ne dit rien"})).unwrap();
        assert_eq!((seen(2).0.as_str(), seen(2).1.as_str()), ("En juin, 2 cas : la figure 2, où 2 % fond, ne dit rien de 2014.", "2"));
        act("edit", json!({"paragraph": "p4", "find": "2 % de fonte, selon les Figure 1 et 2", "with": "La Figure 1, puis la {renvoi p3 : Fig. 2}"})).unwrap();
        act("edit", json!({"paragraph": "p4", "find": "La Figure 1, puis la Fig.\u{a0}2", "with": "La Fig. 2, puis la Figure 1"})).unwrap();
        assert_eq!((seen(4).0.as_str(), seen(4).1.as_str()), ("La Fig. 2, puis la Figure 1.", "2 Figure 1"));
        // Effacer tout un passage efface son numéro.
        act("edit", json!({"paragraph": "p3", "find": "Figure 2. Fonte en juin.", "with": ""})).unwrap();
        assert_eq!((seen(3).0.as_str(), seen(3).2.as_str()), ("", "Figure 2. Fonte."));
    }

    #[test]
    fn une_citation_reste_vivante_dans_une_phrase_reecrite() {
        let dir = tempfile::tempdir().unwrap();
        let mark = |kind: &str| format!(r#"<w:r><w:fldChar w:fldCharType="{kind}"/></w:r>"#);
        let said = |t: &str| format!(r#"<w:r><w:t xml:space="preserve">{t}</w:t></w:r>"#);
        let cite = |id: &str, shown: &str| {
            let code = format!(r#" ADDIN ZOTERO_ITEM CSL_CITATION {{"citationID":"{id}","properties":{{"plainCitation":"{shown}"}},"citationItems":[]}} "#);
            format!("{}<w:r><w:instrText>{code}</w:instrText></w:r>{}{}{}", mark("begin"), mark("separate"), said(shown), mark("end"))
        };
        let body = [said("La neige fond "), cite("ab1", "(Painter, 2013)"), said(" et noircit "), cite("cd2", "(Skiles, 2018)"), said(".")].concat();
        invented(dir.path(), &format!("<w:p>{body}</w:p>"));
        let root = dir.path().to_str().unwrap().to_string();
        let act = |action: &str, mut req: Value| {
            req["path"] = json!("article.docx");
            run(&root, "claude", action, &req)
        };
        let seen = || {
            let p = Docx::open(&dir.path().join("article.docx")).unwrap().model().unwrap().paragraphs.remove(0);
            let live = p.segments.iter().filter(|s| s.rev != Some("del")).filter_map(|s| s.cite.clone()).collect::<Vec<_>>().join(" ");
            (p.text, live)
        };
        act("edit", json!({"find": "La neige fond (Painter, 2013) et noircit {citation cd2 : (Skiles, 2018)}.", "with": "Sale, la neige fond plus vite (Painter, 2013), puis noircit {citation cd2 : (Skiles, 2018)}."})).unwrap();
        assert_eq!(seen(), ("Sale, la neige fond plus vite (Painter, 2013), puis noircit (Skiles, 2018).".into(), "ab1 cd2".into()));
        // Elle ne change pas de place, et ne s'écrit pas à la main.
        let e = act("edit", json!({"find": "vite (Painter, 2013), puis noircit (Skiles, 2018)", "with": "vite (Skiles, 2018), puis noircit (Painter, 2013)"})).unwrap_err();
        assert!(e.contains("dans le même ordre"), "{e}");
        for (action, req) in [("edit", json!({"find": "Sale", "with": "Sale {citation ab1 : (Painter, 2013)}"})), ("insert_paragraph", json!({"after": "p0", "text": "Voir {citation ab1 : (Painter, 2013)}."}))] {
            assert!(act(action, req).unwrap_err().contains("action cite"));
        }
        // Retirée du texte, elle est barrée.
        act("edit", json!({"find": "vite (Painter, 2013), puis noircit", "with": "vite et noircit"})).unwrap();
        assert_eq!(seen(), ("Sale, la neige fond plus vite et noircit (Skiles, 2018).".into(), "cd2".into()));
    }

    #[test]
    fn une_equation_se_numerote_et_se_cite() {
        let dir = tempfile::tempdir().unwrap();
        let act = typed(dir.path());
        let r = act("insert_equation", json!({"paragraph": "p0", "latex": "E = m c^{2}", "numbered": true})).unwrap();
        assert!(r["now"].as_str().unwrap().contains("{équation 1, numéro (1) : E"), "{r}");
        act("edit", json!({"paragraph": "p0", "find": "Début", "with": "Début, selon l'{renvoi p1 : Équation (1)}"})).unwrap();
        assert_eq!(texts(dir.path())[0], "Début, selon l'Équation\u{a0}(1).");
        // Une autre avant elle : son numéro avance, et le renvoi avec lui.
        act("insert_paragraph", json!({"after": "p0", "text": "Avant."})).unwrap();
        act("insert_equation", json!({"paragraph": "p1", "latex": "x", "numbered": true})).unwrap();
        assert_eq!(texts(dir.path())[0], "Début, selon l'Équation\u{a0}(2).");
    }

    #[test]
    fn un_renvoi_sans_legende_ne_laisse_rien() {
        let dir = tempfile::tempdir().unwrap();
        let act = typed(dir.path());
        let before = std::fs::read(dir.path().join("article.docx")).unwrap();
        for (with, said) in [("voir {renvoi p0 : Figure 1}", "p0 n'a pas de numéro"), ("voir {renvoi Figure 1}", "« Figure 1 » n'est pas"), ("voir {renvoi p99 : Figure 1}", "« p99 » n'est pas")] {
            let e = act("edit", json!({"find": "Milieu", "with": with})).unwrap_err();
            assert!(e.contains(said), "{e}");
        }
        assert_eq!(std::fs::read(dir.path().join("article.docx")).unwrap(), before);
    }

    #[test]
    fn un_passage_se_cherche_comme_read_le_montre() {
        let plain = |find: &str| as_shown("edit", &json!({"find": find, "with": find}))["find"].as_str().unwrap().to_string();
        assert_eq!(plain("la {renvoi p14 : Figure 2} et la {renvoi perdu : Figure 3}"), "la Figure 2 et la Figure 3");
        assert_eq!(plain("Figure {numéro 2}. Albédo"), "Figure 2. Albédo");
        assert_eq!(plain("un {ensemble} ordinaire"), "un {ensemble} ordinaire");
        assert_eq!(plain("{renvoi p14 : sans fin"), "{renvoi p14 : sans fin");
        let told = json!({"with": "{numéro 2}", "text": "la {renvoi p14 : Figure 2}"});
        assert_eq!(as_shown("insert_paragraph", &told), told);
        assert_eq!(as_shown("comment", &told)["text"], "la Figure 2");
    }

    /// « ci-dessous » et « page 3 » dans une phrase que l'agent réécrit : ils restent
    /// vivants, et une page ne s'écrit pas à la main.
    #[test]
    fn un_passage_reecrit_garde_ou_est_ce_qu_il_cite() {
        let dir = tempfile::tempdir().unwrap();
        let act = typed(dir.path());
        let path = dir.path().join("article.docx");
        let mut d = Docx::open(&path).unwrap();
        let sig = Signature::now("Thierry");
        for (at, form, page) in [(5, Form::Page, Some("3")), (5, Form::Above, None)] {
            ops::apply(&mut d, &Op::InsertRef { paragraph: "p0".into(), at, to: "p3".into(), form, page: page.map(str::to_string), over: None }, false, &sig).unwrap();
        }
        std::fs::write(&path, d.to_bytes().unwrap()).unwrap();
        let live = || {
            let m = Docx::open(&path).unwrap().model().unwrap();
            let p = &m.paragraphs[0];
            (p.text.clone(), p.segments.iter().filter(|s| s.refers.is_some() && s.rev != Some("del")).map(|s| s.text.clone()).collect::<Vec<_>>())
        };
        assert_eq!(live(), ("Débutci-dessouspage\u{a0}3.".into(), vec!["ci-dessous".to_string(), "3".into()]));
        let read = act("read", json!({})).unwrap().to_string();
        assert!(read.contains("Début{renvoi p3 : ci-dessous}page\u{a0}{page p3 : 3}."), "{read}");
        act("edit", json!({"paragraph": "p0", "find": "Début{renvoi p3 : ci-dessous}page\u{a0}{page p3 : 3}.", "with": "Plus {renvoi p3 : ci-dessous}, à la page\u{a0}{page p3 : 3}, la fonte."})).unwrap();
        assert_eq!(live(), ("Plus ci-dessous, à la page\u{a0}3, la fonte.".into(), vec!["ci-dessous".to_string(), "3".into()]));
        // Ailleurs, « ci-dessus » se place de lui-même ; une page, non.
        act("insert_paragraph", json!({"after": "p4", "text": "La figure {renvoi p1 : ci-dessous} le dit."})).unwrap();
        assert_eq!(texts(dir.path())[5], "La figure ci-dessus le dit.");
        let e = act("insert_paragraph", json!({"after": "p4", "text": "Voir page {page p3 : 3}."})).unwrap_err();
        assert!(e.contains("numéro de page est tenu"), "{e}");
    }
}
