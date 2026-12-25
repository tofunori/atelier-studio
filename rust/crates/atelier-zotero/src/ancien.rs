//! La forme d'avant le contrat, que lisent la palette « @ », l'iPhone, le
//! Word et le sélecteur de citations. Elle ne bouge plus ; elle est
//! seulement plus juste.

use crate::biblio::Biblio;
use crate::catalogue::{Catalogue, Notice};
use crate::copie::Erreur;
use crate::mots::plier;
use serde::Serialize;
use serde_json::{json, Value};
use std::cmp::Reverse;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroItem {
    pub key: String,
    pub date_added: String,
    pub title: String,
    pub creators: String,
    pub year: String,
    pub publication: String,
    pub doi: String,
    #[serde(rename = "abstract")]
    pub abstract_text: String,
    pub tags: Vec<String>,
    pub has_pdf: bool,
    pub pdf_key: Option<String>,
    pub pdf_file: Option<String>,
}

impl ZoteroItem {
    pub fn de(biblio: &Biblio, n: &Notice) -> Self {
        let pdf = n.pdfs().find(|p| biblio.ouvrable(p));
        Self {
            key: n.cle.clone(),
            date_added: n.ajout.clone(),
            title: if n.titre().is_empty() { "(sans titre)".into() } else { n.titre().to_owned() },
            creators: n.auteurs.join(", "),
            year: n.annee.clone(),
            publication: n.source().to_owned(),
            doi: n.doi.clone(),
            abstract_text: n.champ("abstractNote").to_owned(),
            tags: n.tags.iter().chain(&n.auto_tags).cloned().collect(),
            has_pdf: pdf.is_some(),
            pdf_key: pdf.map(|p| p.cle.clone()),
            pdf_file: pdf.map(|p| p.fichier.clone()),
        }
    }

    /// Clé que montre le sélecteur de la galerie : « solberg2022 ».
    pub fn cite_key(&self) -> String {
        let nom: String = self.creators.split(',').next().unwrap_or("").chars().filter(char::is_ascii_alphabetic).collect();
        format!("{}{}", if nom.is_empty() { "ref".into() } else { nom.to_ascii_lowercase() }, self.year)
    }
}

/// Tous les mots de `question` dans la notice, où qu'ils soient.
fn repond(n: &Notice, mots: &[String]) -> bool {
    if mots.is_empty() {
        return true;
    }
    let mut foin = format!("{} {} {} {} {} {}", n.cle, n.titre(), n.auteurs.join(" "), n.annee, n.source(), n.doi);
    for p in n.pdfs() {
        foin.push_str(&format!(" {} {}", p.cle, p.fichier));
    }
    for t in n.tags.iter().chain(&n.auto_tags) {
        foin.push(' ');
        foin.push_str(t);
    }
    let foin = plier(&foin);
    mots.iter().all(|m| foin.contains(m.as_str()))
}

/// Notices qui portent tous les mots, la dernière modifiée d'abord.
pub fn notices<'a>(cat: &'a Catalogue, question: &str) -> Vec<&'a Notice> {
    let mots: Vec<String> = question.split_whitespace().map(plier).filter(|m| !m.is_empty()).collect();
    let mut trouvees: Vec<&Notice> = cat.notices.iter().filter(|n| repond(n, &mots)).collect();
    trouvees.sort_by_key(|n| (Reverse(&n.modif), Reverse(n.id)));
    trouvees
}

pub fn chercher(biblio: &Biblio, question: &str, collection: Option<i64>, tag: Option<&str>, limite: usize) -> Result<Vec<ZoteroItem>, Erreur> {
    let cat = biblio.catalogue()?;
    let tag = tag.filter(|t| !t.is_empty());
    let gardees = notices(&cat, question)
        .into_iter()
        .filter(|n| collection.is_none_or(|c| n.collections.contains(&c)))
        .filter(|n| tag.is_none_or(|t| n.tags.iter().chain(&n.auto_tags).any(|x| x == t)));
    Ok(gardees.take(limite.max(1)).map(|n| ZoteroItem::de(biblio, n)).collect())
}

pub fn collections(cat: &Catalogue) -> Vec<Value> {
    let mut liste: Vec<_> = cat.collections.iter().collect();
    liste.sort_by_cached_key(|c| (plier(&c.nom), c.id));
    liste.iter().map(|c| json!({"id": c.id, "name": c.nom, "parent": c.parent})).collect()
}

/// Adresse qui ouvre la notice dans Zotero.
pub fn lien(cat: &Catalogue, n: &Notice) -> String {
    match cat.bibliotheque(n.bibliotheque).and_then(|b| b.groupe) {
        Some(groupe) => format!("zotero://select/groups/{groupe}/items/{}", n.cle),
        None => format!("zotero://select/library/items/{}", n.cle),
    }
}
