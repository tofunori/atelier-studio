//! Retour d'un relecteur (.docx) ramené dans le LaTeX.
//!
//! Le .docx envoyé au relecteur a été fabriqué depuis le .tex (pandoc), puis
//! commenté et retouché dans Word. Pour poser chaque commentaire sur son
//! passage dans le .tex :
//!
//! 1. le document est lu « tout refusé » (insertions ignorées, suppressions
//!    gardées) : c'est le texte qu'on lui avait envoyé (module `word`) ;
//! 2. ce texte et le .tex (module `tex` : entrées `\input` déroulées, chaque
//!    commande lue comme elle s'imprime) sont alignés : les mots d'un bout à
//!    l'autre (diff « patience » : mots uniques communs d'abord, puis
//!    l'intervalle entre deux ancres), puis signe par signe entre deux
//!    passages sûrs (module `locate`) ;
//! 3. chaque commentaire va sur les signes alignés de son passage : `exact`
//!    s'ils le sont tous, `changed` si le passage a été retouché depuis
//!    l'envoi, `paragraph` (la phrase la plus proche dans son paragraphe) si
//!    aucun ne l'est, `near` (paragraphe voisin, pour une figure) sinon ;
//! 4. chaque retouche de texte se fond dans la phrase du .tex qui lui répond
//!    (modules `edits` et `merge`).
//!
//! Aucun commentaire n'est perdu : chacun reçoit une place.
//!
//! D'une ronde à l'autre, [`import_since`] compare d'abord le retour à la
//! copie envoyée (module `round`) : il n'en reste que ce qui est neuf.
//!
//! Dans l'autre sens, [`carry`] pose le .tex d'aujourd'hui dans un Word du
//! manuscrit (module `send`).

use crate::model::{Comment, DocModel};
use crate::xml::{self, M, W, W14};
use crate::{Docx, Result};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

mod bib;
mod diff;
mod edits;
mod labels;
mod latex;
mod locate;
mod merge;
mod round;
mod send;
mod tex;
mod word;
pub use bib::Reference;
pub use edits::{Edit, edit_key, key_halves};
pub use labels::{Label, read_labels};
pub use round::{Closeness, Past, Sent, closeness, is_mine, same_person};
#[doc(hidden)]
pub use send::{probe, probe_works};
pub use send::{Carried, Left, carry};
pub use tex::{TexFile, TexText, TexToken, read_tex};

// ---------------------------------------------------------------------------
// Alignement (diff « patience »)
// ---------------------------------------------------------------------------

/// Pour chaque mot de `a`, le mot de `b` qui lui correspond.
pub fn align(a: &[&str], b: &[&str]) -> Vec<Option<usize>> {
    align_within(a, b, 60_000)
}

/// Comme [`align`], en comparant un par un jusqu'à `cells` couples de mots
/// entre deux ancres (au-delà, ces mots restent sans réponse).
fn align_within(a: &[&str], b: &[&str], cells: usize) -> Vec<Option<usize>> {
    let mut out = vec![None; a.len()];
    let mut stack = vec![(0usize, a.len(), 0usize, b.len())];
    while let Some((mut alo, mut ahi, mut blo, mut bhi)) = stack.pop() {
        while alo < ahi && blo < bhi && a[alo] == b[blo] {
            out[alo] = Some(blo);
            alo += 1;
            blo += 1;
        }
        while alo < ahi && blo < bhi && a[ahi - 1] == b[bhi - 1] {
            out[ahi - 1] = Some(bhi - 1);
            ahi -= 1;
            bhi -= 1;
        }
        if alo >= ahi || blo >= bhi {
            continue;
        }
        let anchors = unique_lis(&a[alo..ahi], &b[blo..bhi]);
        if anchors.is_empty() {
            if (ahi - alo) * (bhi - blo) <= cells {
                lcs(a, b, alo, ahi, blo, bhi, &mut out);
            }
            continue;
        }
        let (mut pa, mut pb) = (alo, blo);
        for (x, y) in anchors {
            let (x, y) = (alo + x, blo + y);
            out[x] = Some(y);
            if pa < x && pb < y {
                stack.push((pa, x, pb, y));
            }
            pa = x + 1;
            pb = y + 1;
        }
        if pa < ahi && pb < bhi {
            stack.push((pa, ahi, pb, bhi));
        }
    }
    out
}

/// Mots présents une seule fois de chaque côté, gardés dans le même ordre
/// (plus longue sous-suite croissante).
fn unique_lis(a: &[&str], b: &[&str]) -> Vec<(usize, usize)> {
    let mut count: HashMap<&str, (u32, usize, u32, usize)> = HashMap::new();
    for (i, w) in a.iter().enumerate() {
        let e = count.entry(w).or_insert((0, i, 0, 0));
        e.0 += 1;
    }
    for (j, w) in b.iter().enumerate() {
        if let Some(e) = count.get_mut(w) {
            e.2 += 1;
            e.3 = j;
        }
    }
    let mut pairs: Vec<(usize, usize)> = count
        .values()
        .filter(|e| e.0 == 1 && e.2 == 1)
        .map(|e| (e.1, e.3))
        .collect();
    pairs.sort_unstable();
    // plus longue sous-suite croissante sur le second indice
    let mut tails: Vec<usize> = Vec::new();
    let mut prev: Vec<Option<usize>> = vec![None; pairs.len()];
    for (k, &(_, y)) in pairs.iter().enumerate() {
        let pos = tails.partition_point(|&t| pairs[t].1 < y);
        if pos > 0 {
            prev[k] = Some(tails[pos - 1]);
        }
        if pos == tails.len() {
            tails.push(k);
        } else {
            tails[pos] = k;
        }
    }
    let mut out = Vec::new();
    let mut cur = tails.last().copied();
    while let Some(k) = cur {
        out.push(pairs[k]);
        cur = prev[k];
    }
    out.reverse();
    out
}

fn lcs(
    a: &[&str],
    b: &[&str],
    alo: usize,
    ahi: usize,
    blo: usize,
    bhi: usize,
    out: &mut [Option<usize>],
) {
    let (n, m) = (ahi - alo, bhi - blo);
    let mut dp = vec![0u16; (n + 1) * (m + 1)];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i * (m + 1) + j] = if a[alo + i] == b[blo + j] {
                dp[(i + 1) * (m + 1) + j + 1] + 1
            } else {
                dp[(i + 1) * (m + 1) + j].max(dp[i * (m + 1) + j + 1])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if a[alo + i] == b[blo + j] {
            out[alo + i] = Some(blo + j);
            i += 1;
            j += 1;
        } else if dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
}

// ---------------------------------------------------------------------------
// Commentaires placés
// ---------------------------------------------------------------------------

/// Justesse de la place trouvée.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Fit {
    /// Tout le passage commenté se retrouve tel quel.
    Exact,
    /// Une partie seulement : le passage a été retouché depuis l'envoi.
    Changed,
    /// Passage introuvable : la phrase la plus proche de son paragraphe.
    Paragraph,
    /// Paragraphe introuvable (figure, paragraphe réécrit) : le plus proche.
    Near,
}

/// Pourquoi une retouche attend l'œil de l'auteur.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Why {
    /// - `mine` : l'auteur a changé les mêmes mots depuis l'envoi ;
    /// - `close` : il a déjà écrit presque la même chose ;
    /// - `lost` : le passage n'est plus dans le .tex ;
    /// - `moved` : une phrase déplacée ;
    /// - `cite` : un ouvrage absent de la bibliographie ;
    /// - `ref` : un renvoi dont le numéro est inconnu ;
    /// - `math` : une équation ;
    /// - `bib` : une entrée de la liste des références, tirée du .bib ;
    /// - `latex` : le reste de ce qui ne s'écrit pas à coup sûr.
    pub kind: &'static str,
    /// Ce qui manque : « Ren et al. 2031 », « Fig. 12 ».
    #[serde(skip_serializing_if = "String::is_empty")]
    pub what: String,
}

impl Why {
    fn new(kind: &'static str, what: &str) -> Why {
        Why { kind, what: what.trim().to_string() }
    }
}

/// Où va un commentaire : fichier, octets, ligne et colonne (UTF-16, base 0,
/// celles de l'éditeur) de début et de fin, et le texte du .tex couvert.
#[derive(Debug, Clone, Serialize)]
pub struct Place {
    pub file: usize,
    pub start: usize,
    pub end: usize,
    pub from: (usize, usize),
    pub to: (usize, usize),
    pub text: String,
    pub fit: Fit,
}

#[derive(Debug, Clone, Serialize)]
pub struct Reply {
    pub id: u32,
    pub author: String,
    pub date: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Imported {
    pub id: u32,
    pub author: String,
    pub initials: String,
    pub date: String,
    pub text: String,
    /// Résolu dans Word, ou l'auteur du manuscrit y a déjà répondu.
    pub done: bool,
    /// Sa réponse dans un fil d'une ronde d'avant : `replies` est ce fil.
    pub again: bool,
    /// Passage commenté, tel qu'il le voyait (ses retouches comprises).
    pub quote: String,
    /// text, equation, figure, point (commentaire sans passage), inserted
    /// (posé sur un passage qu'il a lui-même ajouté).
    pub on: &'static str,
    /// question (il demande quelque chose) ou remark.
    pub kind: &'static str,
    pub replies: Vec<Reply>,
    pub place: Place,
}

#[derive(Debug, Default, Clone, Serialize)]
pub struct Counts {
    pub received: usize,
    pub placed: usize,
    pub exact: usize,
    pub changed: usize,
    pub paragraph: usize,
    pub near: usize,
    pub replies: usize,
}

#[derive(Debug, Serialize)]
pub struct Feedback {
    /// Le relecteur : l'auteur le plus présent dans ce qui est neuf.
    pub reviewer: String,
    pub files: Vec<PathBuf>,
    pub comments: Vec<Imported>,
    pub counts: Counts,
    /// Suivis de modifications : mots insérés ou supprimés, déplacements,
    /// mises en forme.
    pub changes: usize,
    pub moves: usize,
    pub formats: usize,
    /// Ses retouches de texte, phrase par phrase (lot 2).
    pub edits: Vec<Edit>,
    /// Date du dernier commentaire ou de la dernière retouche (ISO 8601).
    pub last_date: String,
    /// Le retour a été comparé à la copie envoyée.
    pub compared: bool,
    /// Passages retouchés sans suivi, trouvés par cette comparaison.
    pub untracked: usize,
    /// Suivis de l'auteur du manuscrit, laissés de côté.
    pub mine: usize,
    /// Retouches dans les notes de bas de page, en-têtes et pieds : le .tex
    /// ne les reçoit pas, elles se lisent dans Word.
    pub elsewhere: usize,
    /// Commentaires du relecteur venus des rondes d'avant.
    pub past: Vec<Past>,
    /// Ses suivis d'une ronde d'avant encore dans la copie envoyée :
    /// (auteur, date à la minute).
    pub pending: Vec<(String, String)>,
    pub overlap: Overlap,
}

/// Ce que le .docx et le .tex ont en commun, en mots.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Overlap {
    pub shared: usize,
    pub word: usize,
    pub tex: usize,
}

impl Overlap {
    /// Un autre document : ni l'un ni l'autre ne se reconnaît dans l'autre.
    pub fn is_stranger(&self) -> bool {
        self.shared * 10 < self.word.min(self.tex) * 3
    }

    /// Mots que l'un dit et pas l'autre.
    pub fn apart(&self) -> usize {
        self.word + self.tex - 2 * self.shared
    }
}

/// Ce que disent en commun ce document Word et ce .tex.
pub fn overlap(model: &DocModel, tex: &TexText) -> Overlap {
    merge::Page::new(&word::read(model, word::is_french(tex.tokens.iter().map(|t| t.word.as_str()))), tex).overlap()
}

impl Place {
    fn new(tex: &TexText, file: usize, start: usize, end: usize, fit: Fit) -> Place {
        let text = &tex.files[file].text;
        Place {
            file,
            start,
            end,
            from: position(text, start),
            to: position(text, end),
            text: text[start..end].to_string(),
            fit,
        }
    }
}

fn position(text: &str, byte: usize) -> (usize, usize) {
    let byte = byte.min(text.len());
    let before = &text[..byte];
    let line = before.matches('\n').count();
    let start = before.rfind('\n').map_or(0, |i| i + 1);
    (line, text[start..byte].chars().map(char::len_utf16).sum())
}

/// Octets de la ligne qui contient `byte`, blancs de tête et de fin ôtés.
fn line_span(text: &str, byte: usize) -> (usize, usize) {
    let byte = byte.min(text.len());
    let start = text[..byte].rfind('\n').map_or(0, |i| i + 1);
    let end = text[byte..].find('\n').map_or(text.len(), |i| byte + i);
    let line = &text[start..end];
    let lead = line.len() - line.trim_start().len();
    (start + lead, start + line.trim_end().len())
}

fn kind_of(text: &str) -> &'static str {
    if text.contains('?') {
        "question"
    } else {
        "remark"
    }
}

/// Paragraphe (w14:paraId) de chaque commentaire, et ceux posés dans une
/// équation : le modèle ne suit pas les commentaires à l'intérieur des
/// équations (OMML).
#[derive(Debug, Default)]
pub struct Marks {
    pub para: HashMap<u32, String>,
    pub in_math: HashSet<u32>,
}

pub fn marks(document_xml: &str) -> Marks {
    let mut out = Marks::default();
    let Ok(doc) = xml::parse(document_xml) else {
        return out;
    };
    for node in doc.descendants().filter(|n| {
        n.tag_name().namespace() == Some(W)
            && matches!(
                n.tag_name().name(),
                "commentRangeStart" | "commentReference"
            )
    }) {
        let Some(id) = node
            .attribute((W, "id"))
            .and_then(|v| v.parse::<u32>().ok())
        else {
            continue;
        };
        if node
            .ancestors()
            .any(|a| a.tag_name().namespace() == Some(M) && a.tag_name().name() == "oMath")
        {
            out.in_math.insert(id);
        }
        if let Some(pid) = node
            .ancestors()
            .find(|a| a.tag_name().namespace() == Some(W) && a.tag_name().name() == "p")
            .and_then(|p| p.attribute((W14, "paraId")))
        {
            out.para.entry(id).or_insert_with(|| pid.to_string());
        }
    }
    out
}

/// Lit le retour du relecteur et place ses commentaires dans le .tex.
pub fn import(docx: &mut Docx, tex: &TexText) -> Result<Feedback> {
    import_since(docx, &Sent::default(), tex)
}

/// Ce que le relecteur a ajouté depuis la copie envoyée, placé dans le .tex.
pub fn import_since(docx: &mut Docx, sent: &Sent, tex: &TexText) -> Result<Feedback> {
    let model = docx.model()?;
    let marks = marks(docx.document_xml());
    let last = docx.identity()?;
    let round = round::isolate(model, sent, (&last.saved_by, &last.saved_at));
    Ok(place(round, &marks, tex, sent))
}

/// Place les commentaires du relecteur dans le .tex. Les réponses (fils de
/// commentaires) suivent leur commentaire.
fn place(round: round::Isolated, marks: &Marks, tex: &TexText, sent: &Sent) -> Feedback {
    let round::Isolated {
        model,
        fresh,
        reviewer,
        untracked,
        mine,
        pending,
        past,
    } = round;
    let model = &model;
    let doc = word::read(model, word::is_french(tex.tokens.iter().map(|t| t.word.as_str())));
    let page = merge::Page::new(&doc, tex);
    let by_para_id: HashMap<&str, usize> = model
        .paragraphs
        .iter()
        .enumerate()
        .filter_map(|(i, p)| p.para_id.as_deref().map(|id| (id, i)))
        .collect();
    let mut para_index: HashMap<&str, usize> = model
        .paragraphs
        .iter()
        .enumerate()
        .map(|(i, p)| (p.id.as_str(), i))
        .collect();
    // Un commentaire dans une note de bas de page va au paragraphe de son appel.
    for note in &model.notes {
        let label = if note.kind == "endnote" { "note de fin" } else { "note" };
        let called = |p: &crate::model::Para| {
            p.segments
                .iter()
                .any(|s| s.label.as_deref() == Some(label) && note.id[1..] == *s.text.trim())
        };
        if let Some(home) = model.paragraphs.iter().position(called) {
            para_index.extend(note.paragraphs.iter().map(|p| (p.id.as_str(), home)));
        }
    }
    let marked = |c: &Comment| marks.para.get(&c.id).and_then(|p| by_para_id.get(p.as_str()).copied());
    let listed = |c: &Comment| c.paragraph.as_deref().and_then(|p| para_index.get(p).copied());

    // Mot du .tex sous un signe de Word (la ponctuation ne situe rien).
    let hit = |u: usize| page.atom[u].filter(|_| doc.units[u].is_word());
    let line = |k: usize, fit: Fit| edits::line(&page, tex.atoms[k].file, tex.atoms[k].start, fit);
    // Mots alignés d'un paragraphe du .docx, et combien il en compte.
    let para_hits = |p: usize| -> (Vec<usize>, usize) {
        let words = (doc.para_start[p]..doc.para_start[p + 1]).filter(|&u| doc.units[u].is_word());
        (words.clone().filter_map(hit).collect(), words.count())
    };

    let place_one = |c: &Comment| -> Place {
        if page.signs.is_empty() {
            return Place {
                file: 0,
                start: 0,
                end: 0,
                from: (0, 0),
                to: (0, 0),
                text: String::new(),
                fit: Fit::Near,
            };
        }
        let all = doc.anchors.get(&c.id).map_or(&[][..], Vec::as_slice);
        // L'étiquette d'une légende commentée en entier n'est pas dans le .tex.
        let text: Vec<usize> = all.iter().copied().filter(|&u| !doc.sentences[doc.sentence[u]].label).collect();
        let anchor = if text.is_empty() { all } else { &text };
        let seen = doc.first.get(&c.id).copied();
        let para = anchor
            .first()
            .map(|&u| doc.para_of(u))
            .or(seen.map(|s| s.1))
            .or_else(|| marked(c))
            .or_else(|| listed(c))
            .unwrap_or(0);
        if let Some((file, at)) = page.bibliography().filter(|_| edits::is_reference(&page, para)) {
            return edits::line(&page, file, at, Fit::Paragraph);
        }
        let mapped: Vec<usize> = anchor.iter().filter_map(|&u| page.atom[u]).collect();
        let enough = mapped.len() >= 2 || (anchor.len() <= 2 && !mapped.is_empty());
        // Le plus gros groupe de mots qui se suivent dans le .tex, à quelques
        // signes près.
        let runs = mapped.chunk_by(|a, b| page.rank[*b] - page.rank[*a] <= 12 && tex.atoms[*a].file == tex.atoms[*b].file);
        if enough && let Some(run) = runs.rev().max_by_key(|r| r.len()) {
            // Une équation se montre en entier.
            let first = page.equation(run[0]).map_or(run[0], |e| e.start);
            let last = page.equation(run[run.len() - 1]).map_or(run[run.len() - 1], |e| e.end - 1);
            let (file, start, end) = page.bytes(&(first..last + 1));
            let fit = if run.len() == anchor.len() { Fit::Exact } else { Fit::Changed };
            return Place::new(tex, file, start, end, fit);
        }
        // La phrase la plus proche dans son paragraphe : le dernier mot aligné
        // avant son passage (ou au début de son passage), sinon le premier
        // aligné du paragraphe. Une équation seule suffit à situer son
        // paragraphe.
        let end = doc.para_start[para + 1];
        let start = anchor.first().copied().or(seen.filter(|s| s.1 == para).map(|s| s.0)).unwrap_or(end);
        let (hits, words) = para_hits(para);
        if !hits.is_empty() && hits.len() >= words.min(3) {
            let before = (doc.para_start[para]..(start + 1).min(end)).rev().find_map(hit);
            return line(before.unwrap_or(hits[0]), Fit::Paragraph);
        }
        // Paragraphe sans texte retrouvé (image, paragraphe réécrit) : le plus
        // proche qui en a, la légende d'une figure d'abord.
        let n = model.paragraphs.len();
        for d in 1..n.max(1) {
            let mut order = [para.wrapping_sub(d), para + d];
            if doc.has_image.get(para).copied().unwrap_or(false) {
                order.reverse();
            }
            for q in order.into_iter().filter(|q| *q < n) {
                let (hits, _) = para_hits(q);
                if hits.len() >= 3 {
                    return line(if q < para { hits[hits.len() - 1] } else { hits[0] }, Fit::Near);
                }
            }
        }
        line(page.signs[0], Fit::Near)
    };

    let mut comments = Vec::new();
    let mut counts = Counts {
        received: fresh.len(),
        ..Counts::default()
    };
    for c in model.comments.iter().filter(|c| c.parent.is_none()) {
        let thread: Vec<&Comment> = std::iter::once(c)
            .chain(model.comments.iter().filter(|r| r.parent == Some(c.id)))
            .collect();
        // Son commentaire, ou sa dernière réponse dans un fil d'avant.
        let said = if fresh.contains(&c.id) {
            c
        } else if let Some(r) = thread.iter().rev().find(|r| fresh.contains(&r.id)) {
            r
        } else {
            continue;
        };
        let answered = thread
            .last()
            .is_some_and(|m| sent.is_mine(&m.author));
        let place = place_one(c);
        match place.fit {
            Fit::Exact => counts.exact += 1,
            Fit::Changed => counts.changed += 1,
            Fit::Paragraph => counts.paragraph += 1,
            Fit::Near => counts.near += 1,
        }
        let anchor = doc.anchors.get(&c.id).map_or(&[][..], Vec::as_slice);
        let para = doc.first.get(&c.id).map(|s| s.1).or_else(|| marked(c)).or_else(|| listed(c));
        let quoted = c.quote.chars().any(char::is_alphanumeric);
        let on = if !anchor.is_empty() {
            if anchor.iter().all(|&u| doc.units[u].formula.is_some()) { "equation" } else { "text" }
        } else if marks.in_math.contains(&c.id) {
            "equation"
        } else if quoted {
            "inserted"
        } else if para.is_some_and(|p| doc.has_image[p]) {
            "figure"
        } else {
            "point"
        };
        let replies: Vec<Reply> = thread
            .iter()
            .filter(|r| r.id != said.id)
            .map(|r| Reply {
                id: r.id,
                author: r.author.clone(),
                date: r.date.clone(),
                text: r.text.clone(),
            })
            .collect();
        counts.replies += thread.iter().filter(|r| r.id != said.id && fresh.contains(&r.id)).count();
        comments.push(Imported {
            id: said.id,
            author: said.author.clone(),
            initials: said.initials.clone(),
            date: said.date.clone(),
            text: said.text.clone(),
            done: c.done || answered,
            again: said.id != c.id,
            quote: c.quote.clone(),
            on,
            kind: kind_of(&said.text),
            replies,
            place,
        });
    }
    // Réponse dont le parent manque : traitée comme un commentaire.
    counts.placed = comments.len() + counts.replies;
    let overlap = page.overlap();
    let edits = edits::edits(model, &page, &reviewer);
    Feedback {
        edits,
        reviewer,
        files: tex.files.iter().map(|f| f.path.clone()).collect(),
        comments,
        counts,
        changes: model
            .changes
            .iter()
            .filter(|c| matches!(c.kind.as_str(), "ins" | "del"))
            .count(),
        moves: model
            .changes
            .iter()
            .filter(|c| c.kind == "moveFrom")
            .count(),
        formats: model.changes.iter().filter(|c| c.kind == "format").count(),
        last_date: model
            .comments
            .iter()
            .filter(|c| fresh.contains(&c.id))
            .map(|c| c.date.as_str())
            .chain(model.changes.iter().map(|c| c.date.as_str()))
            .max()
            .unwrap_or("")
            .to_string(),
        compared: sent.copy.is_some(),
        untracked,
        mine,
        elsewhere: model
            .changes
            .iter()
            .filter(|c| c.paragraph.as_deref().is_some_and(|p| p.contains('.')))
            .count(),
        past,
        pending,
        overlap,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patience_aligns_around_edits() {
        let a: Vec<&str> = "the quick brown fox jumps over the lazy dog today"
            .split(' ')
            .collect();
        let b: Vec<&str> = "the quick red fox leaps over the lazy dog"
            .split(' ')
            .collect();
        let m = align(&a, &b);
        assert_eq!(m[0], Some(0));
        assert_eq!(m[2], None); // brown
        assert_eq!(m[3], Some(3)); // fox
        assert_eq!(m[4], None); // jumps
        assert_eq!(m[8], Some(8)); // dog
        assert_eq!(m[9], None);
    }

    #[test]
    fn line_span_trims() {
        let text = "a\n   hello world  \nb";
        let (s, e) = line_span(text, 8);
        assert_eq!(&text[s..e], "hello world");
        assert_eq!(position(text, s), (1, 3));
    }
}
