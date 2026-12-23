//! Le retour d'un relecteur, repéré dès qu'il arrive.
//!
//! Un .docx de la famille du manuscrit où quelqu'un d'autre a laissé une
//! marque plus récente que tout ce qu'on a déjà lu de lui, c'est un retour,
//! sous n'importe quel nom et dans n'importe quel dossier du projet. Un
//! premier retour s'annonce si le Word est parti d'ici ; sinon il s'importe à
//! la main : avant lui, rien ne dit quels documents Word sont ceux du
//! manuscrit.

use super::desk::{Desk, Refusal};
use super::notes::text;
use super::papers::{self, Paper};
use atelier_docx::feedback::{is_mine, same_person};
use atelier_docx::identity::Hand;
use axum::http::StatusCode;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::cmp::Reverse;
use std::collections::HashSet;
use std::path::Path;

pub struct Arrival {
    /// Désigne le fichier au serveur, qui seul en connaît le chemin.
    pub id: String,
    pub name: String,
    pub author: String,
    /// Sa dernière marque.
    pub date: String,
}

pub fn id_of(path: &Path) -> String {
    hex::encode(&Sha256::digest(path.to_string_lossy().as_bytes())[..12])
}

/// Les retours inscrits, dans les copies qu'Atelier en garde.
pub fn returns(desk: &Desk, rounds: &[Value]) -> Vec<Paper> {
    rounds.iter().filter_map(|r| Paper::at(desk.project.join(text(r, "/copy")), true)).collect()
}

/// Ce qu'on sait déjà des Word de ce manuscrit, par les retours lus et les
/// envois.
pub struct Known<'a> {
    /// Les signatures de l'auteur.
    me: &'a [String],
    families: HashSet<String>,
    /// La dernière marque connue de chacun.
    hands: Vec<Hand>,
    /// Qui n'en a encore aucune a du neuf s'il écrit après.
    since: &'a str,
}

impl<'a> Known<'a> {
    pub fn new(desk: &Desk, rounds: &'a [Value], sends: &'a [Value], me: &'a [String]) -> Self {
        let read = returns(desk, rounds);
        let families = read.iter().filter_map(|p| Some(p.identity()?.family.as_str())).chain(rounds.iter().chain(sends).map(|r| text(r, "/family")));
        let families = families.filter(|f| !f.is_empty()).map(str::to_string).collect();
        let sent = sends.iter().flat_map(|s| s["hands"].as_array().into_iter().flatten());
        let sent = sent.map(|h| Hand { author: text(h, "/author").into(), last: text(h, "/last").into(), ..Hand::default() });
        let hands = read.iter().flat_map(|p| p.hands().iter().cloned()).chain(sent).collect();
        let date = |list: &'a [Value]| list.iter().map(|r| text(r, "/date")).max();
        Known { me, families, hands, since: date(rounds).or(date(sends)).unwrap_or("") }
    }

    /// C'est un Word de ce manuscrit.
    pub fn is_ours(&self, paper: &Paper) -> bool {
        paper.identity().is_some_and(|id| self.families.contains(&id.family))
    }

    /// Ceux qui y ont laissé une marque plus récente que tout ce qu'on a lu
    /// d'eux ; l'auteur, jamais.
    pub fn unread<'p>(&self, paper: &'p Paper) -> impl Iterator<Item = &'p Hand> {
        let seen = |hand: &Hand| self.hands.iter().filter(|h| same_person(&h.author, &hand.author)).map(|h| h.last.as_str()).max();
        paper.hands().iter().filter(move |hand| !is_mine(self.me, &hand.author) && hand.last.as_str() > seen(hand).unwrap_or(self.since))
    }
}

/// Un retour qu'on n'a pas encore lu ; `me` : les signatures de l'auteur.
pub fn waiting(desk: &Desk, rounds: &[Value], sends: &[Value], me: &[String]) -> Option<Arrival> {
    let known = Known::new(desk, rounds, sends, me);
    if known.families.is_empty() {
        return None;
    }
    let passed = rounds.iter().chain(sends).flat_map(|r| r["passed"].as_array().into_iter().flatten().filter_map(Value::as_str));
    let seen: HashSet<&str> = passed.chain(rounds.iter().map(|r| text(r, "/rev"))).collect();
    let around = papers::around(&desk.project);
    // Celui qu'il a lui-même enregistré, puis le plus annoté ; à égalité, le
    // plus ancien : les autres en sont des copies.
    let found = around.iter().filter(|p| known.is_ours(p))
        .filter_map(|paper| {
            let id = paper.identity()?;
            let weight = |h: &&Hand| (same_person(&id.saved_by, &h.author), h.comments + h.changes);
            let hand = known.unread(paper).max_by_key(weight)?;
            Some((weight(&hand), Reverse(id.written_at()), paper, hand))
        })
        .filter(|(.., paper, _)| paper.revision().is_some_and(|rev| !seen.contains(rev)))
        .max_by_key(|(weight, at, ..)| (*weight, *at))?;
    let (.., paper, hand) = found;
    Some(Arrival { id: id_of(&paper.path), name: paper.name(), author: hand.author.clone(), date: hand.last.clone() })
}

/// Le document Word désigné par `id`, parmi ceux du projet et de ses voisins.
pub fn find(desk: &Desk, id: &str) -> Result<Paper, Refusal> {
    let found = papers::around(&desk.project).into_iter().find(|p| id_of(&p.path) == id);
    found.ok_or((StatusCode::NOT_FOUND, "Ce fichier n’est plus là.".into()))
}

#[cfg(test)]
mod tests {
    use super::super::round::{my_names, pass, rounds};
    use super::super::samples::{Word, desk, receive, returned, sent, text as words, under};
    use super::super::send::{From, Numbers, Order, send, sends};
    use super::*;
    use atelier_core::pdf_annots;

    fn seen(desk: &Desk) -> Option<(String, String)> {
        let store = pdf_annots::read(&desk.store()).unwrap();
        waiting(desk, &rounds(&store, &desk.rounds_key()), &sends(&store, desk), &my_names(desk)).map(|a| (a.name, a.author))
    }

    fn some(name: &str, author: &str) -> Option<(String, String)> {
        Some((name.to_string(), author.to_string()))
    }

    /// Son deuxième retour : une question de plus, le 27.
    fn second() -> Word<'static> {
        let mut w = Word { saved_at: "2026-12-27T15:00:00Z", ..returned() };
        w.paras[3] = under(&[2], "The model converges in every zone.");
        w.said.push((2, "Camille Roy", "2026-12-27T10:00:00Z", "How fast?", None));
        w
    }

    #[test]
    fn a_return_is_seen_as_soon_as_it_lands() {
        let (dir, desk) = desk();
        let away = dir.path().join("these/pour_Camille");
        sent().save(&away.join("Article.docx"), "2026-12-16T15:00:00Z");
        returned().save(&away.join("Article_CR.docx"), "2026-12-20T15:00:00Z");
        // Rien n'est encore lu : on ne sait pas quels .docx sont du manuscrit.
        assert_eq!(seen(&desk), None);
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        assert_eq!(seen(&desk), None, "celui-là est lu");

        // Ma propre copie de travail porte encore ses marques, et les miennes.
        let mut mine = returned();
        mine.said.push((9, "Alex Martin", "2026-12-26T10:00:00Z", "Done.", Some(1)));
        mine.save(&desk.project.join("Article_AM.docx"), "2026-12-26T10:00:00Z");
        assert_eq!(seen(&desk), None);

        second().save(&away.join("retour/final (2).docx"), "2026-12-27T15:00:00Z");
        // Un outil en a tiré une copie, à mon nom.
        Word { saved_by: "Alex Martin", ..second() }.save(&desk.project.join("Article_propre.docx"), "2026-12-28T15:00:00Z");
        assert_eq!(seen(&desk), some("final (2).docx", "Camille Roy"));
        receive(&desk, "final (2).docx", &second()).unwrap();
        assert_eq!(seen(&desk), None);
    }

    #[test]
    fn the_first_return_is_seen_when_its_word_left_from_here() {
        let (dir, desk) = desk();
        // Le Word choisi porte déjà une question de Lou : elle est connue.
        let mut base = sent();
        base.paras[3] = under(&[7], "The model converges in every zone.");
        base.said.push((7, "Lou Tremblay", "2026-12-10T10:00:00Z", "Which model?", None));
        let from = From::File("Article.docx".into(), base.bytes());
        let answer = send(&desk, Order { from, tracked: false, as_saved: false, numbers: Numbers::Check }).ok().unwrap();
        assert_eq!(answer["sent"]["to"], "Lou Tremblay");
        assert_eq!(seen(&desk), None, "mon propre envoi, avec sa question, n'est pas un retour");
        let mut back = base.clone();
        back.said.push((8, "Lou Tremblay", "2099-01-05T10:00:00Z", "Now I see.", Some(7)));
        let path = dir.path().join("these/recu/Article_LT.docx");
        back.save(&path, "2026-12-27T15:00:00Z");
        assert_eq!(seen(&desk), some("Article_LT.docx", "Lou Tremblay"));
        let paper = find(&desk, &id_of(&path.canonicalize().unwrap())).ok().unwrap();
        pass(&desk, paper.revision().unwrap()).ok().unwrap();
        assert_eq!(seen(&desk), None);
    }

    #[test]
    fn someone_elses_document_is_not_a_return() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        Word { family: "F2", ..second() }.save(&desk.project.join("Autre.docx"), "2026-12-27T15:00:00Z");
        assert_eq!(seen(&desk), None);
        // Un autre relecteur, sur le même document, avant et après cette ronde.
        let other = |at: &'static str| Word { paras: vec![under(&[1], "Glaciers darken"), words(" in summer.")], said: vec![(1, "Lou Tremblay", at, "Nice.", None)], ..sent() };
        other("2026-12-01T10:00:00Z").save(&desk.project.join("Vieux.docx"), "2026-12-01T10:00:00Z");
        assert_eq!(seen(&desk), None);
        other("2026-12-28T10:00:00Z").save(&desk.project.join("Article_LT.docx"), "2026-12-28T10:00:00Z");
        assert_eq!(seen(&desk), some("Article_LT.docx", "Lou Tremblay"));
    }

    #[test]
    fn an_arrival_i_dismiss_does_not_come_back() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        let path = desk.project.join("Article_CR2.docx");
        second().save(&path, "2026-12-27T15:00:00Z");
        let paper = find(&desk, &id_of(&path.canonicalize().unwrap())).ok().unwrap();
        assert_eq!(paper.name(), "Article_CR2.docx");
        pass(&desk, paper.revision().unwrap()).ok().unwrap();
        assert_eq!(seen(&desk), None);
        assert!(find(&desk, "0123").is_err());
    }
}
