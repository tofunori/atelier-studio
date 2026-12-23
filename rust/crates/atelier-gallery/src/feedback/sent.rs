//! La copie que le relecteur a reçue, retrouvée sans la demander.
//!
//! Le retour dit d'où il vient : Word garde le même identifiant de document
//! (`Identity::family`) sous tous les noms, le texte que le relecteur a lu est
//! celui de la copie, et ses marques n'ont pu commencer qu'après l'envoi. On
//! compare donc le retour aux .docx du projet et de ses voisins, aux retours
//! d'avant et aux versions gardées dans l'historique, et on garde le plus
//! proche.
//!
//! Se tromper de copie prêterait au relecteur des changements qu'il n'a pas
//! faits. Une copie dont on n'est pas sûr qu'elle soit mot pour mot celle
//! qu'il a reçue (`exact`) ne sert qu'à dater ses marques.

use super::papers::{self, Paper};
use atelier_docx::feedback::{Closeness, closeness};
use atelier_docx::identity::{Identity, clearly_after};
use atelier_docx::model::DocModel;
use atelier_docx::{Docx, history};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::cmp::Reverse;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Copies lues en entier, au plus : la suite est de plus en plus douteuse.
const MOST_READ: usize = 24;
/// Documents dont on ouvre l'historique.
const MOST_HISTORIES: usize = 6;

/// Dossiers de `.fig_thumbs` : les retours reçus, les copies envoyées, et
/// celles dont on doute, que rien ne relit pour un autre retour.
pub const RETURNS: &str = "retours";
const SENT: &str = "envois";
const DOUBTFUL: &str = "envois/voisines";

/// Le retour, déjà lu.
pub struct Return<'a> {
    pub name: &'a str,
    pub rev: &'a str,
    pub model: &'a DocModel,
    pub identity: &'a Identity,
}

pub struct Found {
    pub name: String,
    /// Sa date, à l'heure locale.
    pub at: String,
    pub docx: Docx,
    pub model: DocModel,
    /// Mot pour mot celle qu'il a reçue : une différence sans suivi est de lui.
    pub exact: bool,
    /// Son fichier, quand Atelier la garde déjà.
    kept: Option<PathBuf>,
}

impl Found {
    /// La copie qu'Atelier vient d'écrire.
    pub fn new(name: String, at: String, docx: Docx, model: DocModel) -> Found {
        Found { name, at, docx, model, exact: true, kept: None }
    }

    /// Ce qu'une ronde retient de la copie. Son texte est gardé à part, sans
    /// ses images : de quoi relire le retour plus tard, même si la copie
    /// change ou disparaît. `chosen` : l'auteur l'a désignée lui-même.
    pub fn keep(&self, project: &Path, chosen: bool) -> std::io::Result<Value> {
        let store = project.join(".fig_thumbs");
        let print = print(&self.model);
        let folder = store.join(if self.exact { SENT } else { DOUBTFUL });
        let path = match &self.kept {
            Some(path) if !self.exact || !path.starts_with(store.join(DOUBTFUL)) => path.clone(),
            _ => folder.join(format!("{}-{}", &print[..8], super::safe_name(&self.name))),
        };
        if !path.exists() {
            std::fs::create_dir_all(&folder)?;
            std::fs::write(&path, self.docx.text_only().map_err(|e| std::io::Error::other(e.0))?)?;
        }
        let copy = path.strip_prefix(project).unwrap_or(&path).to_string_lossy();
        Ok(json!({"name": self.name, "at": self.at, "print": print, "copy": copy, "exact": self.exact, "chosen": chosen}))
    }
}

/// La copie qu'une ronde a retenue ([`Found::keep`]).
pub fn kept(project: &Path, sent: &Value) -> Option<Found> {
    let path = project.join(sent["copy"].as_str()?);
    let mut docx = Docx::open(&path).ok()?;
    let model = docx.model().ok()?;
    let text = |field: &str| sent[field].as_str().unwrap_or("").to_string();
    Some(Found { name: text("name"), at: text("at"), docx, model, exact: sent["exact"] == true, kept: Some(path) })
}

/// Empreinte de ce que dit un document : la même sans ses images, ou refait
/// par un autre outil.
pub fn print(model: &DocModel) -> String {
    let mut hash = Sha256::new();
    for part in model.paragraphs.iter().map(|p| &p.text).chain(model.comments.iter().flat_map(|c| [&c.author, &c.date, &c.text])) {
        hash.update(part);
        hash.update([0]);
    }
    hex::encode(&hash.finalize()[..12])
}

enum Source {
    File(PathBuf),
    /// Une version de ce document, dans son historique.
    Version(PathBuf, String),
}

struct Candidate {
    source: Source,
    name: String,
    /// Du plus au moins probable : même famille, même nom, sans famille.
    rank: u8,
    /// Le retour porte son nom.
    named: bool,
    /// Date au plus tard de son contenu ; vide : Atelier l'a gardée telle
    /// qu'elle a été écrite.
    touched: String,
    /// Dans les dossiers d'Atelier.
    kept: bool,
}

impl Candidate {
    fn read(&self) -> Option<Docx> {
        match &self.source {
            Source::File(path) => Docx::open(path).ok(),
            Source::Version(path, revision) => Docx::from_bytes(history::base_bytes(path, revision).ok()?).ok(),
        }
    }
}

/// Le retour porte-t-il le nom de la copie, suivi ou non d'initiales, d'une
/// date ou d'un « (1) » ?
fn named_after(ret: &str, copy: &str) -> bool {
    let plain = |name: &str| crate::bib::norm(&Path::new(name).file_stem().unwrap_or_default().to_string_lossy()).replace(' ', "");
    let copy = plain(copy);
    copy.len() >= 6 && plain(ret).contains(&copy)
}

/// Le nom d'origine d'une copie gardée : « 1a2b3c4d-article.docx ».
fn plain_name(kept: &str) -> &str {
    match kept.split_once('-') {
        Some((rev, name)) if rev.len() == 8 && rev.chars().all(|c| c.is_ascii_hexdigit()) => name,
        _ => kept,
    }
}

fn candidates(project: &Path, ret: &Return) -> Vec<Candidate> {
    let returned = &ret.identity.saved_at;
    let mut out: Vec<(String, Candidate)> = Vec::new();
    let mut histories: Vec<(Paper, u8, bool)> = Vec::new();
    let kept = [RETURNS, SENT].into_iter().filter_map(|f| std::fs::read_dir(project.join(".fig_thumbs").join(f)).ok()).flatten().flatten();
    let kept = kept.filter(|e| papers::is_docx(&e.file_name().to_string_lossy())).filter_map(|e| Some((Paper::at(e.path(), true)?, true)));
    for (paper, kept) in kept.chain(papers::around(project).into_iter().map(|p| (p, false))) {
        let Some(id) = paper.identity() else { continue };
        let name = paper.name();
        let name = if kept { plain_name(&name).to_string() } else { name };
        let named = named_after(ret.name, &name);
        let alone = id.family.is_empty() || ret.identity.family.is_empty();
        let rank = match () {
            _ if !alone && id.family == ret.identity.family => 0,
            _ if named => 1,
            _ if alone && paper.inside => 2,
            _ => continue,
        };
        if !kept && rank < 2 {
            histories.push((paper.clone(), rank, named));
        }
        // Enregistrée après le retour : elle n'a pas pu être envoyée avant.
        if returned.is_empty() || id.saved_at <= *returned && !clearly_after(id.written_at(), returned) {
            let touched = if kept { String::new() } else { paper.touched_at() };
            out.push((id.written_at().into(), Candidate { source: Source::File(paper.path.clone()), name, rank, named, touched, kept }));
        }
    }
    for (paper, rank, named) in histories.into_iter().take(MOST_HISTORIES) {
        let journal = history::load(&paper.path);
        // Une version reçue est copiée quand Atelier la retouche : elle date
        // d'avant. Un jalon porte la date de ce qu'Atelier a écrit.
        let bases = journal.bases.into_iter().map(|b| (b.at.clone(), b.revision, b.at));
        let mut versions: Vec<(String, String, String)> = bases.chain(journal.milestones.into_iter().map(|m| (m.at, m.revision, String::new()))).collect();
        versions.sort_unstable();
        // Les dernières avant le retour, et les premières copiées après.
        let cut = versions.partition_point(|v| v.0 <= *returned);
        for (at, revision, touched) in versions.drain(cut.saturating_sub(3)..versions.len().min(cut + 2)) {
            out.push((at, Candidate { source: Source::Version(paper.path.clone(), revision), name: paper.name(), rank, named, touched, kept: false }));
        }
    }
    out.sort_by(|a, b| a.1.rank.cmp(&b.1.rank).then_with(|| b.0.cmp(&a.0)));
    out.into_iter().map(|c| c.1).take(MOST_READ).collect()
}

/// Cette copie a-t-elle pu être envoyée ? Rend sa distance au retour.
fn judge(candidate: &Candidate, ret: &Return, me: &[String]) -> Option<(Closeness, Found)> {
    let mut docx = candidate.read()?;
    if docx.revision() == ret.rev {
        return None;
    }
    let id = docx.identity().ok()?;
    let model = docx.model().ok()?;
    let near = closeness(ret.model, &model, me);
    let returned = &ret.identity.saved_at;
    // Un outil l'a tirée du retour, sans toucher à la date de Word.
    let copied = !id.saved_at.is_empty() && id.saved_at == *returned && near.fresh == 0;
    let began = if near.since.is_empty() { returned } else { &near.since };
    if near.is_stranger() || near.has_it_all() || near.pruned || copied || clearly_after(id.written_at(), began) {
        return None;
    }
    // Qui suit ses changements en laisse échapper quelques-uns ; davantage, et
    // c'est la copie qui a changé.
    let few = near.tracked == 0 || near.apart <= 10.max(near.words / 100);
    let exact = near.apart == 0 || candidate.named && few && !clearly_after(&candidate.touched, began);
    let kept = match &candidate.source {
        Source::File(path) if candidate.kept => Some(path.clone()),
        _ => None,
    };
    Some((near, Found { name: candidate.name.clone(), at: id.written_at().into(), docx, model, exact, kept }))
}

/// La copie que l'auteur désigne lui-même, si elle a pu servir.
pub fn chosen(name: &str, bytes: Vec<u8>, ret: &Return, me: &[String]) -> Result<Found, &'static str> {
    const UNREADABLE: &str = "Cette copie n'est pas un document Word lisible.";
    let mut docx = Docx::from_bytes(bytes).map_err(|_| UNREADABLE)?;
    if docx.revision() == ret.rev {
        return Err("C'est son retour, pas la copie envoyée.");
    }
    let (id, model) = (docx.identity().map_err(|_| UNREADABLE)?, docx.model().map_err(|_| UNREADABLE)?);
    let near = closeness(ret.model, &model, me);
    if near.is_stranger() {
        return Err("Ce n'est pas une version de ce document.");
    }
    if near.has_it_all() {
        return Err("Cette copie contient déjà tout son retour.");
    }
    Ok(Found { name: name.into(), at: id.written_at().into(), docx, model, exact: true, kept: None })
}

/// La copie envoyée au relecteur, ou la version la plus proche.
pub fn find(project: &Path, ret: &Return, me: &[String]) -> Option<Found> {
    let list = candidates(project, ret);
    let mut best: Option<(Closeness, Found)> = None;
    for group in list.chunk_by(|a, b| a.rank == b.rank) {
        let (next, read) = (AtomicUsize::new(0), Mutex::new(Vec::new()));
        std::thread::scope(|threads| {
            for _ in 0..group.len().min(4) {
                threads.spawn(|| {
                    while let Some(candidate) = group.get(next.fetch_add(1, Ordering::Relaxed)) {
                        if let Some(found) = judge(candidate, ret, me) {
                            read.lock().unwrap_or_else(|e| e.into_inner()).push(found);
                        }
                    }
                });
            }
        });
        let read = read.into_inner().unwrap_or_else(|e| e.into_inner());
        best = best.into_iter().chain(read).min_by_key(|(near, found)| (near.apart + 3 * near.missing, !found.exact, Reverse(near.shared), Reverse(found.at.clone())));
        // Un ancien brouillon de la même famille ne vaut pas la copie envoyée.
        if best.as_ref().is_some_and(|(near, _)| near.apart * 20 <= near.words) {
            break;
        }
    }
    best.map(|b| b.1)
}

#[cfg(test)]
mod tests {
    use super::super::samples::{Word, returned, sent, text, under, write_at};
    use super::*;

    /// La copie retrouvée pour ce retour : son nom, et si on en est sûr.
    fn found(project: &Path, name: &str, ret: &Word) -> Option<(String, bool)> {
        let mut docx = Docx::from_bytes(ret.bytes()).unwrap();
        let (rev, model, identity) = (docx.revision(), docx.model().unwrap(), docx.identity().unwrap());
        find(project, &Return { name, rev: &rev, model: &model, identity: &identity }, &["Alex Martin".to_string()]).map(|f| (f.name, f.exact))
    }

    fn some(name: &str, exact: bool) -> Option<(String, bool)> {
        Some((name.to_string(), exact))
    }

    /// Un projet, et le dossier d'envoi rangé à côté.
    fn desk() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let (project, away) = (dir.path().join("these/article"), dir.path().join("these/pour_Camille"));
        std::fs::create_dir_all(&project).unwrap();
        (dir, project, away)
    }

    fn draft(second: &str, saved_at: &'static str) -> Word<'static> {
        let mut w = Word { saved_at, ..sent() };
        w.paras[1] = text(second);
        w
    }

    #[test]
    fn the_copy_sent_from_a_neighbouring_folder_is_found() {
        let (_dir, project, away) = desk();
        sent().save(&away.join("Article.docx"), "2026-12-16T15:00:00Z");
        // Un brouillon plus ancien, un plus récent, le retour lui-même.
        draft("Snow hid old ice all winter long.", "2026-12-04T15:00:00Z").save(&project.join("versions/Article_v1.docx"), "2026-12-04T15:00:00Z");
        draft("New snow covers thin ice in early June.", "2026-12-18T15:00:00Z").save(&project.join("Article_v3.docx"), "2026-12-18T15:00:00Z");
        returned().save(&project.join("Article_CR.docx"), "2026-12-20T15:00:00Z");
        assert_eq!(found(&project, "Article_CR.docx", &returned()), some("Article.docx", true));
        // Un document d'une autre famille n'est jamais pris pour elle.
        assert_eq!(found(&project, "Article_CR.docx", &Word { family: "F2", ..returned() }).map(|f| f.0), Some("Article.docx".into()), "même nom");
        assert_eq!(found(&project, "CR.docx", &Word { family: "F2", ..returned() }), None);
    }

    #[test]
    fn what_comes_from_the_return_is_not_what_was_sent() {
        let (_dir, project, _) = desk();
        // Le retour, réglé en partie puis enregistré sous un autre nom.
        let mut solved = returned();
        solved.said.clear();
        solved.paras[0] = text("Glaciers darken in summer when smoke arrives from burning forests.");
        Word { saved_by: "Alex Martin", saved_at: "2026-12-21T15:00:00Z", ..solved.clone() }.save(&project.join("Article.docx"), "2026-12-21T15:00:00Z");
        assert_eq!(found(&project, "Article_CR.docx", &returned()), None);
        // Un outil l'a refait sans changer la date de Word.
        solved.packed = zip::DateTime::from_date_and_time(2026, 12, 22, 9, 0, 0).ok();
        solved.save(&project.join("Article.docx"), "2026-12-22T09:00:00Z");
        assert_eq!(found(&project, "Article_CR.docx", &returned()), None);
    }

    #[test]
    fn a_doubtful_copy_is_not_exact() {
        let (_dir, project, away) = desk();
        // Écrite depuis qu'il a commencé, sans que Word le dise.
        sent().save(&away.join("Article.docx"), "2026-12-22T15:00:00Z");
        assert_eq!(found(&project, "Article_CR.docx", &returned()), some("Article.docx", false));
        // Son nom ne dit pas que c'est elle.
        sent().save(&away.join("Article.docx"), "2026-12-16T15:00:00Z");
        assert_eq!(found(&project, "corrections.docx", &returned()), some("Article.docx", false));
        // Mot pour mot ce qu'il a lu : peu importe le reste.
        let mut only_marks = returned();
        only_marks.paras[2] = text("Melt starts late in the north.");
        assert_eq!(found(&project, "corrections.docx", &only_marks), some("Article.docx", true));
    }

    #[test]
    fn an_earlier_return_answers_for_a_second_one() {
        let (_dir, project, away) = desk();
        sent().save(&away.join("Article.docx"), "2026-12-16T15:00:00Z");
        // Le premier retour, gardé par Atelier ; il en ajoute, et renvoie.
        write_at(&project.join(".fig_thumbs/retours/1a2b3c4d-Article_CR.docx"), &returned().bytes(), "2026-12-24T09:00:00Z");
        let mut second = Word { saved_at: "2026-12-23T15:00:00Z", ..returned() };
        second.paras[3] = under(&[2], "The model converges in every zone.");
        second.said.push((2, "Camille Roy", "2026-12-23T10:00:00Z", "How fast?", None));
        assert_eq!(found(&project, "Article_CR2.docx", &second), some("Article_CR.docx", true));
    }

    #[test]
    fn names_that_follow_each_other() {
        assert!(named_after("Article_2026-12-16_CR.docx", "Article_2026-12-16.docx"));
        assert!(named_after("article 2026-12-16 (1).DOCX", "Article_2026-12-16.docx"));
        assert!(!named_after("Article_2026-12-16_CR.docx", "Article_2026-12-04.docx"));
        assert!(!named_after("a_b.docx", "a.docx"));
        assert_eq!(plain_name("1a2b3c4d-Article.docx"), "Article.docx");
        assert_eq!(plain_name("chapitre-Article.docx"), "chapitre-Article.docx");
    }
}
