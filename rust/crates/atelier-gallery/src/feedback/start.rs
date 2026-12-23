//! Le Word d'où repart un renvoi.
//!
//! Le texte vient du .tex. La mise en page, les figures et la discussion avec
//! le relecteur viennent d'un Word du manuscrit : c'est là que l'auteur lui a
//! répondu. Parmi les .docx du projet, de ses voisins et les retours gardés,
//! on prend celui où cette discussion est allée le plus loin. S'il s'éloigne
//! du .tex bien plus qu'un autre, c'est peut-être une version laissée de
//! côté : on demande.
//!
//! Un Word qu'Atelier vient d'écrire n'a peut-être été vu de personne. Pour
//! montrer au relecteur ce qui a changé, on repart de ce qu'il a lu, pas de
//! cet envoi, sauf si l'auteur y a répondu depuis.

use super::arrival::{Known, id_of, returns};
use super::desk::{Desk, NOTES};
use super::notes::{mark_of, minute, said, text};
use super::papers::{self, Paper};
use super::{is_reviewer, state_of};
use atelier_docx::feedback::{TexText, is_mine, overlap, same_person};
use atelier_docx::identity::clearly_after;
use atelier_docx::model::Comment;
use atelier_docx::review::{self, Decision};
use atelier_docx::{Docx, Result, comments};
use serde_json::{Map, Value, json};
use std::cmp::Reverse;
use std::collections::HashSet;

/// Word que l'on compare au .tex, au plus.
const MOST_COMPARED: usize = 8;

/// Ce Word, prêt à recevoir le texte du .tex.
pub struct Start {
    pub name: String,
    /// Sa date, à l'heure locale.
    pub at: String,
    pub docx: Docx,
    /// De quand datent ses images, à l'heure locale.
    pub pictures: String,
    /// Son fichier, dans le projet ou à côté.
    pub file: Option<String>,
}

/// Les échanges avec le relecteur, tels qu'ils sont inscrits.
pub struct Exchange<'a> {
    pub desk: &'a Desk,
    pub rounds: &'a [Value],
    pub sends: &'a [Value],
    /// Les signatures de l'auteur.
    pub me: &'a [String],
}

pub enum Choice {
    One(Start),
    /// Le premier dit presque ce que dit le .tex ; l'auteur a répondu plus
    /// tard dans le second.
    Between([Value; 2]),
}

/// Un Word d'où l'on peut repartir.
struct Candidate {
    paper: Paper,
    /// Mots qui le séparent du .tex.
    apart: usize,
    words: usize,
    /// Date du dernier commentaire, à la minute.
    last_word: String,
    /// Le relecteur ne l'a peut-être jamais reçu.
    unread: bool,
}

fn mark(c: &Comment) -> String {
    said(&c.author, &c.date, &c.text)
}

/// Le dernier retour lu : sa ronde.
pub fn last_round(rounds: &[Value]) -> Option<&Value> {
    rounds.iter().max_by_key(|r| r["imported"].as_u64())
}

/// Les remarques d'un retour qui manquent dans ces commentaires ; à
/// quelques-unes près, que l'auteur a pu effacer, il n'en manque pas.
fn missing(kept: &Paper, said: &[Comment], me: &[String]) -> usize {
    let has: HashSet<String> = said.iter().map(mark).collect();
    let asked: Vec<String> = kept.said().iter().filter(|c| c.parent.is_none() && !is_mine(me, &c.author)).map(mark).collect();
    let gone = asked.iter().filter(|m| !has.contains(*m)).count();
    if gone * 10 > asked.len() { gone } else { 0 }
}

impl Exchange<'_> {
    fn kept(&self, round: &Value) -> Option<Paper> {
        Paper::at(self.desk.project.join(text(round, "/copy")), true)
    }

    /// L'envoi inscrit à ce fichier.
    fn sent(&self, paper: &Paper) -> Option<&Value> {
        self.sends.iter().rev().find(|s| self.desk.is_at(text(s, "/file"), &paper.path))
    }

    /// Les Word qui viennent après le dernier retour et en gardent les
    /// remarques, du plus récent au plus ancien. Un envoi qu'on n'a pas
    /// touché n'ajoute rien à celui d'où il vient ; un retour pas encore lu,
    /// ou écarté, n'est pas une version de l'auteur.
    fn candidates(&self, tex: &TexText, tracked: bool) -> Vec<Candidate> {
        let Some((round, last)) = last_round(self.rounds).and_then(|r| Some((r, self.kept(r)?))) else { return Vec::new() };
        let known = Known::new(self.desk, self.rounds, self.sends, self.me);
        let since = |p: &Paper| p.identity().is_some_and(|id| !clearly_after(text(round, "/date"), id.written_at()));
        let mut all: Vec<Paper> = papers::around(&self.desk.project).into_iter().filter(|p| known.is_ours(p) && since(p)).chain([last.clone()]).collect();
        all.retain(|p| known.unread(p).next().is_none() && missing(&last, p.said(), self.me) == 0 && self.sent(p).is_none_or(|s| p.revision() != s["rev"].as_str()));
        all.sort_by_cached_key(|p| Reverse((p.identity().map_or(String::new(), |id| id.written_at().to_string()), p.touched_at())));
        all.truncate(MOST_COMPARED);
        let read = |paper: Paper| {
            let common = overlap(&Docx::open(&paper.path).ok()?.model().ok()?, tex);
            let last_word = paper.said().iter().map(|c| minute(&c.date).to_string()).max().unwrap_or_default();
            Some(Candidate { apart: common.apart(), words: common.word, last_word, unread: tracked && self.sent(&paper).is_some(), paper })
        };
        let mut all: Vec<Candidate> = all.into_iter().filter_map(read).collect();
        let read = all.iter().filter(|c| !c.unread).map(|c| c.last_word.clone()).max();
        all.retain(|c| !c.unread || Some(&c.last_word) > read.as_ref());
        all
    }

    /// Le Word d'où repartir ; `tracked` : pour montrer ce qui a changé.
    /// `None` : aucun Word de ce manuscrit n'est connu.
    pub fn start(&self, tex: &TexText, tracked: bool) -> Result<Option<Choice>> {
        let all = self.candidates(tex, tracked);
        let (Some(nearest), Some(latest)) = (all.iter().min_by_key(|c| c.apart), all.iter().map(|c| &c.last_word).max()) else {
            // Encore aucun retour : on reprend l'envoi d'avant.
            let sent = self.sends.last().and_then(|s| Paper::at(self.desk.project.join(text(s, "/file")), true));
            return sent.map(|p| Ok(Choice::One(self.read(&p)?))).transpose();
        };
        let one = |c: &Candidate| Ok(Some(Choice::One(self.read(&c.paper)?)));
        let mut further = all.iter().filter(|c| c.last_word == *latest);
        // À quelques phrases près, c'est la même version.
        if let Some(c) = further.clone().find(|c| c.apart <= nearest.apart + c.words / 50) {
            return one(c);
        }
        let Some(further) = further.next() else { return Ok(None) };
        // Il a déjà choisi, depuis ce retour.
        let since = last_round(self.rounds).and_then(|r| r["imported"].as_u64());
        let before = self.sends.last().filter(|s| s["at"].as_u64() > since);
        if let Some(c) = [nearest, further].into_iter().find(|c| before.is_some_and(|s| self.desk.is_at(text(s, "/from/file"), &c.paper.path))) {
            return one(c);
        }
        let row = |c: &Candidate, why: &str| json!({"id": id_of(&c.paper.path), "name": self.name(&c.paper), "why": why, "at": c.paper.identity().map(|id| id.written_at().to_string()), "said": c.last_word});
        Ok(Some(Choice::Between([row(nearest, "text"), row(further, "talk")])))
    }

    /// Celui que l'auteur a choisi entre les deux.
    pub fn chosen(&self, id: &str) -> Result<Option<Start>> {
        let mut all = papers::around(&self.desk.project).into_iter().chain(returns(self.desk, self.rounds));
        all.find(|p| id_of(&p.path) == id).map(|p| self.read(&p)).transpose()
    }

    /// Une copie gardée porte sa révision devant son nom.
    fn name(&self, paper: &Paper) -> String {
        let kept = self.rounds.iter().find(|r| self.desk.is_at(text(r, "/copy"), &paper.path));
        kept.map_or_else(|| paper.name(), |r| text(r, "/source").to_string())
    }

    fn read(&self, paper: &Paper) -> Result<Start> {
        let start = self.open(self.name(paper), std::fs::read(&paper.path)?)?;
        let file = Some(self.desk.relative(&paper.path));
        // Les images d'un envoi n'ont pas été refaites.
        let pictures = self.sent(paper).map_or(start.pictures, |s| text(s, "/pictures").to_string());
        Ok(Start { file, pictures, ..start })
    }

    pub fn open(&self, name: String, bytes: Vec<u8>) -> Result<Start> {
        let mut docx = Docx::from_bytes(bytes)?;
        let at = docx.identity()?.written_at().to_string();
        // Son retour, ou un Word qui en vient : le relecteur ne refait pas les
        // images, elles datent de la copie qu'il a reçue.
        let his = docx.model()?.changes.iter().any(|c| !is_mine(self.me, &c.author));
        let last = last_round(self.rounds).filter(|_| his);
        let pictures = last.map_or(at.as_str(), |r| [text(r, "/sent/at"), text(r, "/date")].into_iter().find(|d| !d.is_empty()).unwrap_or(""));
        Ok(Start { pictures: pictures.to_string(), name, at, docx, file: None })
    }

    /// Les relecteurs dont ce Word n'a pas les remarques, et combien.
    pub fn absent(&self, said: &[Comment]) -> Vec<Value> {
        let mut seen: Vec<&str> = Vec::new();
        let mut out = Vec::new();
        for round in self.rounds.iter().rev() {
            let reviewer = text(round, "/reviewer");
            if seen.iter().any(|name| same_person(name, reviewer)) {
                continue;
            }
            seen.push(reviewer);
            let gone = self.kept(round).map_or(0, |kept| missing(&kept, said, self.me));
            if gone > 0 {
                out.push(json!({"reviewer": reviewer, "comments": gone}));
            }
        }
        out
    }

    /// Remet le texte de départ à ce que le relecteur a lu : ce que l'auteur
    /// y a changé en suivi depuis son dernier retour redevient un changement
    /// à lui montrer.
    pub fn unshown(&self, docx: &mut Docx) -> Result<()> {
        let Some(since) = last_round(self.rounds).map(|r| text(r, "/date")) else { return Ok(()) };
        let changes = docx.model()?.changes;
        let mine: Vec<u32> = changes.iter().filter(|c| is_mine(self.me, &c.author) && c.date.as_str() > since).map(|c| c.id).collect();
        if !mine.is_empty() {
            review::decide_set(docx, &mine, Decision::Reject)?;
        }
        Ok(())
    }

    /// Ferme les fils réglés et ouvre les autres : Word replie un fil fermé.
    /// Reste ouvert celui où l'auteur a répondu depuis le dernier retour : le
    /// relecteur n'a pas encore lu cette réponse.
    pub fn threads(&self, docx: &mut Docx, store: &Map<String, Value>) -> Result<()> {
        let (mut known, mut closed) = (HashSet::new(), HashSet::new());
        let seen = last_round(self.rounds).and_then(|r| self.kept(r));
        for c in seen.iter().flat_map(|p| p.said()) {
            known.insert(mark(c));
            if c.done {
                closed.insert(mark(c));
            }
        }
        let notes = store.iter().filter(|(key, _)| key.starts_with(NOTES)).flat_map(|(_, list)| list.as_array().into_iter().flatten());
        let settled: HashSet<String> = notes.filter(|n| is_reviewer(n) && state_of(n) == "done").map(mark_of).collect();
        let all = docx.model()?.comments;
        let root = |c: &Comment| {
            let mut top = c;
            // Une boucle de réponses ne doit pas en faire une ici.
            for _ in 0..all.len() {
                let Some(parent) = top.parent.and_then(|p| all.iter().find(|c| c.id == p)) else { break };
                top = parent;
            }
            top.id
        };
        let answered: HashSet<u32> = all.iter().filter(|c| c.parent.is_some() && is_mine(self.me, &c.author) && !known.contains(&mark(c))).map(root).collect();
        for c in all.iter().filter(|c| c.parent.is_none()) {
            let name = mark(c);
            let done = !answered.contains(&c.id) && (c.done || closed.contains(&name) || settled.contains(&name));
            if done != c.done {
                comments::resolve(docx, c.id, done)?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::round::{my_names, rounds};
    use super::super::samples::{Word, answered, aside, desk, ins, notes, receive, returned, sent, store, text as words, under};
    use super::super::send::sends;
    use super::*;

    /// Son retour suivant, où elle ajoute une question.
    fn again() -> Word<'static> {
        let mut w = Word { saved_by: "Camille Roy", saved_at: "2026-12-27T15:00:00Z", ..answered() };
        w.paras[3] = under(&[3], "The model converges in every zone.");
        w.said.push((3, "Camille Roy", "2026-12-27T10:00:00Z", "How fast?", None));
        w
    }

    /// Ce que le store sait des échanges.
    fn past<T>(desk: &Desk, read: impl FnOnce(&Exchange) -> T) -> T {
        let store = store(desk);
        let (rounds, sends, me) = (rounds(&store, &desk.rounds_key()), sends(&store, desk), my_names(desk));
        read(&Exchange { desk, rounds: &rounds, sends: &sends, me: &me })
    }

    fn choice(desk: &Desk) -> Option<Choice> {
        let tex = super::super::project::read(&desk.project, &desk.root, None);
        past(desk, |p| p.start(&tex, true)).unwrap()
    }

    fn one(desk: &Desk) -> Start {
        let Some(Choice::One(start)) = choice(desk) else { panic!("un seul Word possible") };
        start
    }

    #[test]
    fn it_leaves_from_where_the_discussion_went_furthest() {
        let (dir, desk) = desk();
        let away = dir.path().join("these/pour_Camille");
        sent().save(&away.join("Article.docx"), "2026-12-16T15:00:00Z");
        assert!(choice(&desk).is_none(), "aucun Word de ce manuscrit n'est encore connu");
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        let start = one(&desk);
        assert_eq!(start.name, "Article_CR.docx", "son retour, dans la copie qu'Atelier en garde");
        let saved = |word: Word| Docx::from_bytes(word.bytes()).unwrap().identity().unwrap().saved_at;
        assert_eq!((start.at, start.pictures), (saved(returned()), saved(sent())), "ses images sont celles de la copie envoyée");
        // Une version plus récente sans ses remarques ne sert à rien ; un
        // document d'une autre famille non plus.
        Word { saved_at: "2026-12-22T15:00:00Z", ..sent() }.save(&desk.project.join("Article_v3.docx"), "2026-12-22T15:00:00Z");
        Word { family: "F2", saved_at: "2026-12-22T15:00:00Z", ..answered() }.save(&desk.project.join("Ailleurs.docx"), "2026-12-22T15:00:00Z");
        assert_eq!(one(&desk).name, "Article_CR.docx");
        answered().save(&away.join("Article_reponses.docx"), "2026-12-21T15:00:00Z");
        assert_eq!(one(&desk).name, "Article_reponses.docx");
        // À discussion égale, le dernier écrit, sauf s'il s'éloigne du .tex.
        Word { saved_at: "2026-12-23T15:00:00Z", ..answered() }.save(&desk.project.join("Article_2.docx"), "2026-12-23T15:00:00Z");
        Word { saved_at: "2026-12-24T15:00:00Z", said: answered().said, ..aside() }.save(&desk.project.join("essais/Article_3.docx"), "2026-12-24T15:00:00Z");
        assert_eq!(one(&desk).name, "Article_2.docx");
        // Son retour suivant, une fois lu seulement.
        again().save(&away.join("Article_CR2.docx"), "2026-12-27T15:00:00Z");
        assert_eq!(one(&desk).name, "Article_2.docx");
        receive(&desk, "Article_CR2.docx", &again()).unwrap();
        assert_eq!(one(&desk).name, "Article_CR2.docx");
    }

    #[test]
    fn it_asks_when_the_latest_answers_are_in_another_text() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        answered().save(&desk.project.join("Article_AM.docx"), "2026-12-21T15:00:00Z");
        aside().save(&desk.project.join("essais/Article_fluide.docx"), "2026-12-22T15:00:00Z");
        let Some(Choice::Between(two)) = choice(&desk) else { panic!("on doit demander") };
        let said = |c: &Value| [text(c, "/name"), text(c, "/why"), text(c, "/said")].map(str::to_string);
        assert_eq!(said(&two[0]), ["Article_AM.docx", "text", "2026-12-21T09:00"]);
        assert_eq!(said(&two[1]), ["Article_fluide.docx", "talk", "2026-12-22T09:00"]);
        let chosen = past(&desk, |p| p.chosen(text(&two[1], "/id"))).unwrap().unwrap();
        assert_eq!((chosen.name.as_str(), chosen.file.as_deref()), ("Article_fluide.docx", Some("essais/Article_fluide.docx")));
        assert!(past(&desk, |p| p.chosen("0123")).unwrap().is_none());
    }

    /// L'état de chaque fil, une fois réglés.
    fn settled(desk: &Desk, base: &Word) -> Vec<(u32, bool)> {
        let mut docx = Docx::from_bytes(base.bytes()).unwrap();
        past(desk, |p| p.threads(&mut docx, &store(desk))).unwrap();
        docx.model().unwrap().comments.iter().filter(|c| c.parent.is_none()).map(|c| (c.id, c.done)).collect()
    }

    fn tick(desk: &Desk, state: &str) {
        let (key, id) = (desk.notes_key(&desk.root), text(&notes(desk)[0], "/id").to_string());
        atelier_core::pdf_annots::with_store(&desk.store(), |store| -> std::result::Result<((), bool), String> {
            let note = store.get_mut(&key).and_then(Value::as_array_mut).and_then(|l| l.iter_mut().find(|n| n["id"] == id)).ok_or("note")?;
            note["review"]["state"] = state.into();
            Ok(((), true))
        })
        .unwrap();
    }

    #[test]
    fn a_thread_closes_once_settled_unless_an_answer_waits_in_it() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        assert_eq!(settled(&desk, &returned()), [(1, false)]);
        tick(&desk, "done");
        assert_eq!(settled(&desk, &returned()), [(1, true)], "réglé dans le .tex");
        // Il n'a pas encore lu cette réponse : un fil fermé la lui cacherait.
        assert_eq!(settled(&desk, &Word { closed: vec![1], ..answered() }), [(1, false)]);
        tick(&desk, "agenda");
        assert_eq!(settled(&desk, &returned()), [(1, false)]);
        // Lue, elle ne le rouvre plus.
        receive(&desk, "Article_CR2.docx", &Word { closed: vec![1], ..again() }).unwrap();
        assert_eq!(settled(&desk, &answered()), [(1, true)], "fermé dans son dernier retour");
    }

    #[test]
    fn what_the_author_changed_since_is_shown_again() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        let mut base = returned();
        base.paras[2] = format!("{}{}", words("Melt starts very late in the north"), ins(21, "Alex Martin", "2026-12-21T09:00:00Z", " and in the west"));
        base.paras[3] = format!("{}{}", words("The model converges"), ins(22, "Alex Martin", "2026-12-18T09:00:00Z", " in every zone."));
        let mut docx = Docx::from_bytes(base.bytes()).unwrap();
        past(&desk, |p| p.unshown(&mut docx)).unwrap();
        let model = docx.model().unwrap();
        assert_eq!(model.paragraphs[2].text, "Melt starts very late in the north");
        assert_eq!(model.paragraphs[3].text, "The model converges in every zone.", "il l'avait déjà lu");
        assert_eq!(model.changes.iter().map(|c| c.author.as_str()).collect::<Vec<_>>(), ["Camille Roy", "Camille Roy", "Alex Martin"]);
    }
}
