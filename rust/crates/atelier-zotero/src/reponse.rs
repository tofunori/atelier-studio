//! Réponses `zoteroLibrary` et `zoteroArticle` : la forme du contrat, où un
//! champ faux, vide ou nul ne s'envoie pas.

use crate::annots::{self, Annotation};
use crate::biblio::{revision, Biblio};
use crate::catalogue::{Catalogue, Notice, Piece};
use crate::champs;
use crate::copie::Erreur;
use crate::marques::Marques;
use serde::Serialize;

fn vide<T>(t: &[T]) -> bool {
    t.is_empty()
}
fn faux(b: &bool) -> bool {
    !*b
}
fn nul(n: &usize) -> bool {
    *n == 0
}
fn zero(n: &i64) -> bool {
    *n == 0
}
fn rien(s: &str) -> bool {
    s.is_empty()
}

#[derive(Debug, Default, Serialize)]
pub struct Bibliotheque<'a> {
    pub revision: String,
    #[serde(skip_serializing_if = "faux")]
    pub unchanged: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub items: Option<Vec<Item<'a>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collections: Option<Vec<Collection<'a>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub libraries: Option<Vec<Library<'a>>>,
    #[serde(skip_serializing_if = "faux")]
    pub stale: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<&'static str>,
}

#[derive(Debug, Serialize)]
pub struct Item<'a> {
    pub id: i64,
    pub key: &'a str,
    pub library: i64,
    #[serde(rename = "type")]
    pub type_: &'a str,
    pub title: &'a str,
    pub authors: &'a [String],
    #[serde(skip_serializing_if = "faux")]
    pub editors: bool,
    #[serde(skip_serializing_if = "rien")]
    pub year: &'a str,
    #[serde(skip_serializing_if = "rien")]
    pub source: &'a str,
    #[serde(skip_serializing_if = "rien")]
    pub doi: &'a str,
    pub added: String,
    pub modified: String,
    #[serde(skip_serializing_if = "vide")]
    pub tags: &'a [String],
    #[serde(rename = "autoTags", skip_serializing_if = "vide")]
    pub auto_tags: &'a [String],
    #[serde(skip_serializing_if = "vide")]
    pub collections: &'a [i64],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pdf: Option<Pdf<'a>>,
    #[serde(skip_serializing_if = "nul")]
    pub pdfs: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing: Option<&'static str>,
    #[serde(skip_serializing_if = "nul")]
    pub annots: usize,
    #[serde(skip_serializing_if = "nul")]
    pub notes: usize,
    #[serde(skip_serializing_if = "faux")]
    pub fav: bool,
    #[serde(skip_serializing_if = "faux")]
    pub read: bool,
    #[serde(skip_serializing_if = "faux")]
    pub retracted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<Reprise>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Pdf<'a> {
    pub key: &'a str,
    pub file: &'a str,
}

/// Page de reprise, depuis 1. `when` en secondes ; absent si Zotero ne l'a
/// pas dit.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Reprise {
    pub page: i64,
    #[serde(skip_serializing_if = "zero")]
    pub pages: i64,
    #[serde(skip_serializing_if = "zero")]
    pub when: i64,
}

#[derive(Debug, Serialize)]
pub struct Collection<'a> {
    pub id: i64,
    pub key: &'a str,
    pub name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<i64>,
    pub library: i64,
    #[serde(skip_serializing_if = "faux")]
    pub followed: bool,
}

#[derive(Debug, Serialize)]
pub struct Library<'a> {
    pub id: i64,
    pub kind: &'static str,
    pub name: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<i64>,
}

/// Zotero écrit « 2026-03-01 10:00:00 », en temps universel. On le dit.
pub fn date_iso(date: &str) -> String {
    match date.split_once(' ') {
        Some((jour, heure)) if !heure.is_empty() => format!("{jour}T{heure}Z"),
        _ => date.to_owned(),
    }
}

/// Le PDF que la rangée ouvre, combien s'ouvrent s'il y en a plusieurs, et ce
/// qu'il en est du premier absent.
fn presence<'a>(biblio: &Biblio, n: &'a Notice) -> (Option<&'a Piece>, usize, Option<&'static str>) {
    let mut premier = None;
    let mut ouverts = 0;
    let mut absent = None;
    for p in n.pdfs() {
        if biblio.ouvrable(p) {
            premier = premier.or(Some(p));
            ouverts += 1;
        } else {
            absent = absent.or(Some(if p.liee() { "linked" } else { "stored" }));
        }
    }
    let manque = if premier.is_none() { absent } else { None };
    (premier, if ouverts > 1 { ouverts } else { 0 }, manque)
}

fn etat_fichier(biblio: &Biblio, p: &Piece) -> &'static str {
    if p.liee() {
        "linked"
    } else if biblio.ouvrable(p) {
        "ok"
    } else {
        "missing"
    }
}

/// Page où ce PDF a été laissé : la plus récente d'Atelier ou de Zotero.
fn reprise(p: &Piece, marques: &Marques) -> Option<Reprise> {
    let ici = marques.positions.get(&p.cle).filter(|a| a.page > 0);
    let ici = ici.map(|a| Reprise { page: a.page, pages: if a.pages > 0 { a.pages } else { p.pages }, when: a.when });
    let zotero = p.page.map(|page| Reprise { page, pages: p.pages, when: p.lu_le });
    match (ici, zotero) {
        (Some(a), Some(z)) if z.when > a.when => Some(z),
        (ici, zotero) => ici.or(zotero),
    }
}

/// Page où l'article a été laissé, dans le PDF que sa rangée ouvre.
pub fn lecture(biblio: &Biblio, n: &Notice, marques: &Marques) -> Option<Reprise> {
    presence(biblio, n).0.and_then(|p| reprise(p, marques))
}

/// Un PDF que Zotero connaît et que ce Mac n'a pas : « stored » (resté sur
/// zotero.org) ou « linked » (fichier lié introuvable).
pub fn absent(biblio: &Biblio, n: &Notice) -> Option<&'static str> {
    presence(biblio, n).2
}

fn item<'a>(biblio: &Biblio, n: &'a Notice, marques: &Marques) -> Item<'a> {
    let (pdf, pdfs, missing) = presence(biblio, n);
    Item {
        id: n.id,
        key: &n.cle,
        library: n.bibliotheque,
        type_: &n.type_,
        title: n.titre(),
        authors: &n.auteurs,
        editors: n.directeurs,
        year: &n.annee,
        source: n.source(),
        doi: &n.doi,
        added: date_iso(&n.ajout),
        modified: date_iso(&n.modif),
        tags: &n.tags,
        auto_tags: &n.auto_tags,
        collections: &n.collections,
        pdf: pdf.map(|p| Pdf { key: &p.cle, file: &p.fichier }),
        pdfs,
        missing,
        annots: annots::compter(n, marques),
        notes: n.notes.len(),
        fav: marques.favoris.contains(&n.cle),
        read: marques.lus.contains(&n.cle),
        retracted: n.retiree,
        at: pdf.and_then(|p| reprise(p, marques)),
    }
}

impl<'a> Bibliotheque<'a> {
    fn remplir(&mut self, biblio: &Biblio, cat: &'a Catalogue, marques: &Marques) {
        let suivie = |c: &crate::Collection| marques.suivies.contains(&format!("{}/{}", c.bibliotheque, c.cle));
        self.items = Some(cat.notices.iter().map(|n| item(biblio, n, marques)).collect());
        self.collections = Some(
            cat.collections
                .iter()
                .map(|c| Collection { id: c.id, key: &c.cle, name: &c.nom, parent: c.parent, library: c.bibliotheque, followed: suivie(c) })
                .collect(),
        );
        self.libraries = Some(
            cat.bibliotheques
                .iter()
                .map(|b| Library { id: b.id, kind: if b.groupe.is_some() { "group" } else { "user" }, name: &b.nom, group: b.groupe })
                .collect(),
        );
    }
}

/// Réponse à `zoteroLibrary`. `rendre` la reçoit tant que le catalogue vit :
/// rien n'est recopié.
pub fn bibliotheque<R>(biblio: &Biblio, connue: Option<&str>, rendre: impl FnOnce(&Bibliotheque) -> R) -> R {
    // La révision d'abord : un changement pendant la réponse en donnera une autre.
    let (etat, marques) = (biblio.etat(), biblio.marques());
    let mut r = Bibliotheque { revision: revision(&etat, &marques), ..Default::default() };
    if connue == Some(r.revision.as_str()) {
        r.unchanged = true;
        return rendre(&r);
    }
    r.error = etat.erreur.as_ref().map(Erreur::code);
    if let Some(cat) = &etat.catalogue {
        r.stale = etat.erreur.is_some();
        r.remplir(biblio, cat, &marques);
    }
    rendre(&r)
}

#[derive(Debug, Default, Serialize)]
pub struct Article {
    #[serde(rename = "abstract", skip_serializing_if = "String::is_empty")]
    pub resume: String,
    pub creators: Vec<Createur>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub volume: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub issue: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub pages: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub publisher: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub place: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub url: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub language: String,
    #[serde(rename = "citeKey", skip_serializing_if = "String::is_empty")]
    pub cite_key: String,
    pub annotations: Vec<Annotation>,
    pub notes: Vec<Note>,
    pub files: Vec<Fichier>,
}

#[derive(Debug, Serialize)]
pub struct Createur {
    pub role: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub first: String,
    pub last: String,
}

#[derive(Debug, Serialize)]
pub struct Note {
    pub key: String,
    pub title: String,
    pub text: String,
}

#[derive(Debug, Serialize)]
pub struct Fichier {
    pub key: String,
    pub file: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub title: String,
    pub state: &'static str,
}

/// Réponse à `zoteroArticle`.
pub fn article(biblio: &Biblio, cle: &str, bibliotheque: i64) -> Result<Article, String> {
    let cat = biblio.catalogue().map_err(|e| e.code().to_owned())?;
    let n = cat.notice(bibliotheque, cle).ok_or("article-introuvable")?;
    let marques = biblio.marques();
    let champ = |nom| n.champ(nom).to_owned();
    Ok(Article {
        resume: champ("abstractNote"),
        creators: n.createurs.iter().map(|c| Createur { role: c.role.clone(), first: c.prenom.clone(), last: c.nom.clone() }).collect(),
        volume: champ("volume"),
        issue: champ("issue"),
        pages: champ("pages"),
        publisher: champs::editeur(n.champs()).to_owned(),
        place: champ("place"),
        url: champ("url"),
        language: champ("language"),
        cite_key: champs::cle_citation(n.champs()).to_owned(),
        annotations: n.pdfs().flat_map(|p| annots::d_un_pdf(p, &marques)).collect(),
        notes: n
            .notes
            .iter()
            .map(|note| {
                let text = champs::texte_brut(&note.html);
                let title = if note.titre.is_empty() { text.lines().next().unwrap_or("").to_owned() } else { note.titre.clone() };
                Note { key: note.cle.clone(), title, text }
            })
            .collect(),
        files: n
            .pieces
            .iter()
            .map(|p| Fichier {
                key: p.cle.clone(),
                file: p.nom().to_owned(),
                title: if p.titre == p.nom() { String::new() } else { p.titre.clone() },
                state: etat_fichier(biblio, p),
            })
            .collect(),
    })
}
