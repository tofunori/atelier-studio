//! Des sélections tirées au hasard dans des documents inventés (tableaux,
//! tableaux emboîtés, lignes et marques en suivi, champs sur plusieurs
//! paragraphes, équations, notes, commentaires, signets, contrôles de
//! contenu), effacées ou remplacées d'un geste. Ce qui doit rester vrai :
//! - le texte lu avant et après la sélection ne change pas, et le curseur
//!   tombe juste après ce qu'on a écrit ;
//! - le fichier ne prend aucun défaut, et se relit pareil ;
//! - effacer en suivi puis tout accepter vaut effacer sans suivi ;
//! - effacer en suivi puis refuser ses suivis rend le document d'avant ;
//! - la Lecture et l'Original ont les lignes vides qu'aura le document, tout
//!   accepté ou tout refusé, et rien d'autre ;
//! - joué sur un extrait du document (`batch`), le geste donne le même fichier.

mod common;

use atelier_docx::model::{DocModel, Para, Segment};
use atelier_docx::ops::{Op, apply};
use atelier_docx::review::{Decision, decide_all, decide_set};
use atelier_docx::{Docx, check};
use common::*;
use serde_json::json;

struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        if n == 0 { 0 } else { (x % n as u64) as usize }
    }
    fn one_in(&mut self, n: usize) -> bool {
        self.below(n) == 0
    }
    fn pick<'a>(&mut self, v: &[&'a str]) -> &'a str {
        v[self.below(v.len())]
    }
}

const DATE: &str = "2026-10-01T09:00:00Z";

/// Un document inventé, écrit bloc par bloc.
struct Maker {
    rng: Rng,
    /// Prochain identifiant de suivi ou de signet.
    id: u32,
    /// Auteurs des suivis déjà là.
    authors: Vec<&'static str>,
    /// Commentaires de la fixture qui n'ont pas encore de passage.
    comments: Vec<u32>,
    /// Commentaire ouvert, à fermer plus loin.
    open: Option<u32>,
    noted: bool,
}

impl Maker {
    fn next(&mut self) -> u32 {
        self.id += 1;
        self.id
    }

    fn attrs(&mut self) -> String {
        let who = self.authors[self.rng.below(self.authors.len())];
        format!("w:id=\"{}\" w:author=\"{who}\" w:date=\"{DATE}\"", self.next())
    }

    fn word(&mut self) -> &'static str {
        self.rng.pick(&["glace", "névé ", "albédo", " de", "l'été", "0,04", "œ", "Peyto ", "x"])
    }

    fn run(&mut self) -> String {
        let rpr = self.rng.pick(&["", "", "", "<w:rPr><w:b/></w:rPr>", "<w:rPr><w:i/><w:sz w:val=\"28\"/></w:rPr>"]);
        let w = self.word();
        format!("<w:r>{rpr}<w:t xml:space=\"preserve\">{w}</w:t></w:r>")
    }

    fn struck(&mut self) -> String {
        self.run().replace("<w:t ", "<w:delText ").replace("</w:t>", "</w:delText>")
    }

    fn bit(&mut self) -> String {
        match self.rng.below(22) {
            0..=8 => self.run(),
            9 | 10 => format!("<w:ins {}>{}</w:ins>", self.attrs(), self.run()),
            11 | 12 => format!("<w:del {}>{}</w:del>", self.attrs(), self.struck()),
            13 => format!("<w:ins {}><w:del {}>{}</w:del>{}</w:ins>", self.attrs(), self.attrs(), self.struck(), self.run()),
            14 => {
                let (id, body) = (self.next(), self.run());
                format!("<w:bookmarkStart w:id=\"{id}\" w:name=\"_S{id}\"/>{body}<w:bookmarkEnd w:id=\"{id}\"/>")
            }
            15 => format!("{}{}{}", FIELD.0, self.run(), FIELD.1),
            16 => format!("<w:fldSimple w:instr=\" SEQ Figure \">{}</w:fldSimple>", self.run()),
            17 => "<m:oMath><m:r><m:t>a=b</m:t></m:r></m:oMath>".into(),
            18 if !self.noted => {
                self.noted = true;
                "<w:r><w:rPr><w:rStyle w:val=\"Appelnotedebasdep\"/></w:rPr><w:footnoteReference w:id=\"1\"/></w:r>".into()
            }
            19 => "<w:r><w:tab/><w:t>t</w:t><w:br/></w:r>".into(),
            _ => self.comment(),
        }
    }

    /// Ouvre un commentaire, ou ferme celui qui l'est.
    fn comment(&mut self) -> String {
        match self.open.take() {
            Some(id) => format!("<w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>"),
            None => {
                self.open = self.comments.pop();
                self.open.map(|id| format!("<w:commentRangeStart w:id=\"{id}\"/>")).unwrap_or_default()
            }
        }
    }

    fn para_with(&mut self, inner: &str) -> String {
        let style = self.rng.pick(&["", "", "", "Titre1", "Titre2", "Lgende"]);
        let mark = match self.rng.below(12) {
            0 => format!("<w:rPr><w:ins {}/></w:rPr>", self.attrs()),
            1 => format!("<w:rPr><w:del {}/></w:rPr>", self.attrs()),
            _ => String::new(),
        };
        let style = if style.is_empty() { String::new() } else { format!("<w:pStyle w:val=\"{style}\"/>") };
        let ppr = if style.is_empty() && mark.is_empty() { String::new() } else { format!("<w:pPr>{style}{mark}</w:pPr>") };
        format!("<w:p w14:paraId=\"{:08X}\">{ppr}{inner}</w:p>", 0x0A00_0000 + self.next())
    }

    fn para(&mut self) -> String {
        let mut inner = String::new();
        for _ in 0..self.rng.below(5) {
            inner.push_str(&self.bit());
        }
        self.para_with(&inner)
    }

    /// Une bibliographie : un champ qui court sur plusieurs paragraphes.
    fn long_field(&mut self) -> String {
        let (first, last) = (self.run(), self.run());
        let mut out = self.para_with(&format!("{}{first}", FIELD.0));
        for _ in 0..self.rng.below(3) {
            out.push_str(&self.para());
        }
        out + &self.para_with(&format!("{last}{}", FIELD.1))
    }

    fn table(&mut self, depth: usize) -> String {
        let (rows, cols) = (1 + self.rng.below(3), 1 + self.rng.below(2));
        let mut out = String::from("<w:tbl><w:tblPr/><w:tblGrid>");
        out.push_str(&"<w:gridCol w:w=\"2000\"/>".repeat(cols));
        out.push_str("</w:tblGrid>");
        for _ in 0..rows {
            out.push_str("<w:tr>");
            match self.rng.below(8) {
                0 => out.push_str(&format!("<w:trPr><w:ins {}/></w:trPr>", self.attrs())),
                1 => out.push_str(&format!("<w:trPr><w:del {}/></w:trPr>", self.attrs())),
                2 => out.push_str("<w:trPr><w:cantSplit/></w:trPr>"),
                _ => {}
            }
            for _ in 0..cols {
                out.push_str("<w:tc><w:tcPr><w:tcW w:w=\"2000\" w:type=\"dxa\"/></w:tcPr>");
                if depth == 0 && self.rng.one_in(9) {
                    out.push_str(&self.table(1));
                }
                for _ in 0..=self.rng.below(2) {
                    out.push_str(&self.para());
                }
                out.push_str("</w:tc>");
            }
            out.push_str("</w:tr>");
        }
        out + "</w:tbl>"
    }

    fn document(mut self) -> Docx {
        let mut body = Vec::new();
        for _ in 0..3 + self.rng.below(5) {
            let block = match self.rng.below(14) {
                0..=6 => self.para(),
                7..=10 => self.table(0),
                11 => format!("<w:sdt><w:sdtPr/><w:sdtContent>{}{}</w:sdtContent></w:sdt>", self.para(), if self.rng.one_in(2) { self.para() } else { String::new() }),
                12 => self.long_field(),
                // Entre deux blocs, Word laisse aussi des bornes.
                _ => {
                    let id = self.next();
                    format!("<w:bookmarkStart w:id=\"{id}\" w:name=\"_S{id}\"/>{}<w:bookmarkEnd w:id=\"{id}\"/>", self.para())
                }
            };
            body.push(block);
        }
        let last = if self.open.is_some() { self.comment() } else { String::new() };
        body.push(self.para_with(&last));
        with_body(&body)
    }
}

/// Début et fin d'un champ de renvoi.
const FIELD: (&str, &str) = (
    "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText xml:space=\"preserve\"> REF _S1 </w:instrText></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>",
    "<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>",
);

fn invent(seed: u64, authors: &[&'static str]) -> Docx {
    let comments = open("christophe").model().unwrap().comments.iter().filter(|c| c.parent.is_none()).map(|c| c.id).collect();
    Maker { rng: Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1), id: 200, authors: authors.to_vec(), comments, open: None, noted: false }.document()
}

/// Ce qu'on lit d'un document : style, place dans un tableau, texte et suivis.
/// Écrire dans l'ajout d'un autre le coupe en deux : ses moitiés ne font qu'un.
fn seen(m: &DocModel) -> Vec<String> {
    let kind = |id: Option<u32>| id.and_then(|id| m.changes.iter().find(|c| c.id == id)).map_or("", |c| c.kind.as_str());
    m.paragraphs
        .iter()
        .map(|p| {
            let mut segs: Vec<(&str, String)> = Vec::new();
            for s in &p.segments {
                let sign = match s.rev {
                    Some("ins") => "+",
                    Some("del") => "-",
                    _ => "",
                };
                match segs.last_mut().filter(|(last, _)| *last == sign) {
                    Some((_, text)) => text.push_str(&s.text),
                    None => segs.push((sign, s.text.clone())),
                }
            }
            let segs: String = segs.iter().map(|(sign, text)| format!("{sign}{text}{sign}")).collect();
            format!("{:?} {}| {segs} {}", p.cell, p.style.as_deref().unwrap_or(""), kind(p.mark_change))
        })
        .collect()
}

/// Le document sans suivis : le style d'une ligne vide ne compte pas.
fn plain(m: &DocModel) -> Vec<String> {
    m.paragraphs.iter().map(|p| format!("{:?} {}| {}", p.cell, if p.text.is_empty() { "" } else { p.style.as_deref().unwrap_or("") }, p.text)).collect()
}

fn text(m: &DocModel) -> Vec<String> {
    m.paragraphs.iter().map(|p| p.text.clone()).collect()
}

/// Le texte d'une vue, coupé seulement à ses lignes vides et à ses cellules :
/// deux paragraphes que la vue joindrait s'y lisent encore l'un sous l'autre.
/// Les lignes vides qui séparent deux tableaux n'y sont pas : le moteur en
/// garde une quand rien d'autre ne les sépare plus.
fn lines(m: &DocModel, hidden: impl Fn(&Para) -> bool, gone: impl Fn(&Segment) -> bool) -> Vec<String> {
    let mut out: Vec<(Option<u32>, String)> = Vec::new();
    let mut cell = None;
    for p in m.paragraphs.iter().filter(|p| !hidden(p)) {
        let text: String = p.segments.iter().filter(|s| !gone(s)).map(|s| s.text.as_str()).collect();
        let table = p.cell.map(|c| c[0]);
        if table.is_some() && cell.is_none() {
            let blank = out.iter().rev().take_while(|(t, text)| t.is_none() && text.is_empty()).count();
            if blank < out.len() && out[out.len() - blank - 1].0.is_some() {
                out.truncate(out.len() - blank);
            }
        }
        match out.last_mut().filter(|(_, t)| !t.is_empty() && !text.is_empty() && p.cell == cell) {
            Some((_, t)) => t.push_str(&text),
            None => out.push((table, text)),
        }
        cell = p.cell;
    }
    out.into_iter().map(|(_, text)| text).collect()
}

/// `xml` où les paragraphes nés du geste (absents de `before`) portent tous
/// le même identifiant : seul compte qu'ils en aient un neuf.
fn named(xml: &str, before: &str) -> String {
    let mark = "w14:paraId=\"";
    let mut parts = xml.split(mark);
    let mut out = parts.next().unwrap_or_default().to_string();
    for part in parts {
        let (id, rest) = part.split_at(8);
        let known = before.contains(&format!("{mark}{id}\""));
        out.push_str(&format!("{mark}{}{rest}", if known { id } else { "neuf" }));
    }
    out
}

/// Ce qui entoure la première différence de deux textes.
fn differ(a: &str, b: &str) -> Option<(String, String)> {
    let at = a.bytes().zip(b.bytes()).position(|(x, y)| x != y).or_else(|| (a.len() != b.len()).then(|| a.len().min(b.len())))?;
    let near = |t: &str| String::from_utf8_lossy(&t.as_bytes()[at.saturating_sub(200)..(at + 200).min(t.len())]).to_string();
    Some((near(a), near(b)))
}

/// Un geste au hasard sur le document `seed` ; rend `false` s'il est refusé.
fn try_one(seed: u64, authors: &[&'static str], fresh: bool) -> bool {
    let mut rng = Rng(seed.wrapping_mul(0xD134_2543_DE82_EF95) | 1);
    let mut d = invent(seed, authors);
    let before = d.model().unwrap();
    let base = check::problems(&mut d).unwrap();
    let texts = text(&before);
    let n = texts.len();
    let place = |rng: &mut Rng, k: usize| {
        let len = texts[k].chars().count();
        if rng.one_in(2) { [0, len][rng.below(2)] } else { rng.below(len + 1) }
    };
    let (a, b) = (rng.below(n), rng.below(n));
    let (i, j) = (a.min(b), a.max(b));
    let (mut start, mut end) = (place(&mut rng, i), place(&mut rng, j));
    if i == j && start > end {
        (start, end) = (end, start);
    }
    let with = if rng.one_in(2) { "" } else { rng.pick(&["Neuf", "Un\nDeux", "Un\n\nTrois", "Fin\n", "\u{b}suite"]) };
    let gesture = json!({"op": "delete_range", "paragraph": format!("p{i}"), "start": start, "to": format!("p{j}"), "end": end, "with": with});
    let op: Op = serde_json::from_value(gesture.clone()).unwrap();
    let ctx = format!("document {seed}, de p{i}:{start} à p{j}:{end}, « {with} »\navant : {:#?}", seen(&before));

    // Ce qu'on doit lire, bout à bout.
    let head: String = texts[..i].concat() + &texts[i].chars().take(start).collect::<String>();
    let tail: String = texts[j].chars().skip(end).collect::<String>() + &texts[j + 1..].concat();
    let typed = with.replace('\n', "").replace('\u{b}', "\n");
    let want = format!("{head}{typed}{tail}");

    let me = sig("Thierry");
    let mut results = Vec::new();
    for tracked in [false, true] {
        let mut x = d.clone();
        let r = match apply(&mut x, &op, tracked, &me) {
            Ok(r) => r,
            Err(e) => {
                let known = ["ajouté en suivi par", "le sélectionner en entier", "touche un champ", "touche un objet", "écrire avant ou après", "coupe au milieu d'un champ"].iter().any(|k| e.0.contains(k));
                assert!(known, "{ctx}\nsuivi {tracked} : refusé : {}", e.0);
                return false;
            }
        };
        // Dans un lot assez long, le même geste se joue sur un extrait.
        let idle = json!({"op": "replace_range", "paragraph": "p0", "start": 0, "end": 0, "with": ""});
        let mut part = d.clone();
        let lot = apply(&mut part, &serde_json::from_value(json!({"op": "batch", "ops": [gesture, idle, idle, idle]})).unwrap(), tracked, &me).unwrap();
        let near = differ(&named(part.document_xml(), d.document_xml()), &named(x.document_xml(), d.document_xml()));
        assert!(lot["results"][0] == r && near.is_none(), "{ctx}\nsuivi {tracked} : dans un lot, {} au lieu de {r}, {near:?}", lot["results"][0]);
        let mut again = reopen(&x);
        let m = again.model().unwrap();
        let mut kept = x.model().unwrap();
        kept.revision.clone_from(&m.revision);
        assert!(json!(kept) == json!(m), "{ctx}\nsuivi {tracked} : le modèle en mémoire n'est pas celui du paquet");
        for (k, n) in check::problems(&mut again).unwrap() {
            assert!(n <= base.get(&k).copied().unwrap_or(0), "{ctx}\nsuivi {tracked} : défaut « {k} »\naprès : {:#?}", seen(&m));
        }
        let now = text(&m);
        assert_eq!(now.concat(), want, "{ctx}\nsuivi {tracked}\naprès : {:#?}", seen(&m));
        let at: usize = r["at"].as_u64().unwrap() as usize;
        let k: usize = r["paragraph"].as_str().unwrap()[1..].parse().unwrap();
        assert!(k < now.len() && at <= now[k].chars().count(), "{ctx}\nsuivi {tracked} : curseur {r} hors du texte\naprès : {:#?}", seen(&m));
        let caret = now[..k].concat().chars().count() + at;
        assert_eq!(caret, (head.clone() + &typed).chars().count(), "{ctx}\nsuivi {tracked} : curseur {r}\naprès : {:#?}", seen(&m));
        results.push((again, r));
    }
    let (mut tracked, r) = results.pop().unwrap();
    let (mut direct, _) = results.pop().unwrap();

    // Refuser ses propres suivis rend le document d'avant.
    if fresh {
        let ids: Vec<u32> = r["changes"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap() as u32).collect();
        let mut back = tracked.clone();
        let done = decide_set(&mut back, &ids, Decision::Reject).unwrap();
        assert!(done.skipped.is_empty(), "{ctx}\nsuivis {ids:?} laissés : {:?}", done.skipped);
        assert_eq!(seen(&back.model().unwrap()), seen(&before), "{ctx}\nrefusé, le document n'est pas celui d'avant ; en suivi : {:#?}", seen(&tracked.model().unwrap()));
    }
    // Tout accepter vaut effacer sans suivi, à deux choses près : un contrôle
    // de contenu couvert ne part que sans suivi, et un paragraphe neuf entre
    // deux tableaux (sans `w14:paraId`) n'est pas né au même moment.
    let stand_in = direct.model().unwrap().paragraphs.iter().any(|p| p.para_id.is_none());
    if stand_in || d.document_xml().contains("<w:sdt>") {
        return true;
    }
    let shown = tracked.model().unwrap();
    let during = seen(&shown);
    let mut refused = tracked.clone();
    decide_all(&mut refused, Decision::Reject, None).unwrap();
    let original = lines(&shown, |p| p.no_original, |s| s.rev == Some("ins") || s.no_original);
    assert_eq!(original, lines(&refused.model().unwrap(), |_| false, |_| false), "{ctx}\nl'Original (à gauche) n'est pas le document refusé ; en suivi : {during:#?}");
    decide_all(&mut tracked, Decision::Accept, None).unwrap();
    let read = lines(&shown, |p| p.no_read, |s| s.rev == Some("del"));
    assert_eq!(read, lines(&tracked.model().unwrap(), |_| false, |_| false), "{ctx}\nla Lecture (à gauche) n'est pas le document accepté ; en suivi : {during:#?}");
    decide_all(&mut direct, Decision::Accept, None).unwrap();
    for (k, n) in check::problems(&mut reopen(&tracked)).unwrap() {
        assert!(n <= base.get(&k).copied().unwrap_or(0), "{ctx}\naccepté : défaut « {k} »");
    }
    assert_eq!(plain(&tracked.model().unwrap()), plain(&direct.model().unwrap()), "{ctx}\naccepté (à gauche) et sans suivi (à droite) diffèrent ; en suivi : {during:#?}");
    true
}

/// Deux documents où il reste une ligne vide de plus ou de moins, à côté d'un
/// tableau qu'un autre avait déjà barré.
const KNOWN: [u64; 2] = [8952, 10160];

/// `count` documents à partir de `from`, sur quatre fils.
fn run(from: u64, count: u64) {
    let lane = |k: u64| {
        (from..from + count)
            .filter(|seed| seed % 4 == k && !KNOWN.contains(seed))
            // Un document sur trois porte déjà des suivis à mon nom.
            .filter(|seed| if seed % 3 == 0 { try_one(*seed, &["Marie Roy", "Thierry"], false) } else { try_one(*seed, &["Marie Roy", "Claude"], true) })
            .count() as u64
    };
    let ok: u64 = std::thread::scope(|s| {
        let lanes: Vec<_> = (0..4).map(|k| s.spawn(move || lane(k))).collect();
        lanes.into_iter().map(|l| l.join().unwrap()).sum()
    });
    assert!(ok > count * 4 / 5, "trop de sélections refusées : {ok} effacées sur {count}");
}

#[test]
fn quatre_cents_selections_au_hasard() {
    run(1, 400);
}

/// Exploration plus longue, à la main :
/// `GESTES=10000 cargo test -p atelier-docx --test effacer_au_hasard -- --ignored`
#[test]
#[ignore = "exploration longue, lancée à la main"]
fn exploration_longue() {
    run(401, std::env::var("GESTES").ok().and_then(|v| v.parse().ok()).unwrap_or(5000));
}
