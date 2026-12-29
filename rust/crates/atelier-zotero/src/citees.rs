//! « Knap, Brock et al. (1999) », lu dans une phrase : l'article de la
//! bibliothèque que ces mots désignent. Personne ne relit ce choix avant de
//! cliquer ; au moindre doute, rien.

use crate::biblio::Biblio;
use crate::catalogue::{Catalogue, Notice};
use crate::mots::plier;
use crate::retrouver::{par_cle, sans_doubles};
use serde::Serialize;
use std::collections::HashMap;

/// De quoi dire l'article au survol, et l'ouvrir.
#[derive(Debug, Serialize)]
pub struct Citee<'a> {
    pub key: &'a str,
    pub title: &'a str,
    pub authors: &'a [String],
    #[serde(skip_serializing_if = "str::is_empty")]
    pub year: &'a str,
    #[serde(skip_serializing_if = "str::is_empty")]
    pub source: &'a str,
}

/// Les notices rangées par premier auteur et par année.
pub struct Citees<'a> {
    biblio: &'a Biblio,
    cat: &'a Catalogue,
    rangees: HashMap<(String, &'a str), Vec<&'a Notice>>,
}

impl<'a> Citees<'a> {
    pub fn new(biblio: &'a Biblio, cat: &'a Catalogue) -> Self {
        let mut rangees: HashMap<_, Vec<&Notice>> = HashMap::new();
        for n in &cat.notices {
            if let Some(premier) = n.auteurs.first() {
                rangees.entry((nom_nu(premier), n.annee.as_str())).or_default().push(n);
            }
        }
        Self { biblio, cat, rangees }
    }

    /// `dite` : une clé de Zotero, ou des noms suivis d'une année.
    pub fn notice(&self, dite: &str) -> Option<&'a Notice> {
        par_cle(self.cat, dite.trim()).map(|c| c.notice).or_else(|| self.par_noms(&Dite::lire(dite)?))
    }

    pub fn trouver(&self, dite: &str) -> Option<Citee<'a>> {
        let notice = self.notice(dite)?;
        Some(Citee { key: &notice.cle, title: notice.titre(), authors: &notice.auteurs, year: &notice.annee, source: notice.source() })
    }

    fn par_noms(&self, dite: &Dite) -> Option<&'a Notice> {
        let proches = self.rangees.get(&(dite.noms.first()?.clone(), dite.annee))?;
        let nommes = dite.noms.len();
        let memes_noms = |n: &&Notice| n.auteurs.len() >= nommes && n.auteurs.iter().zip(&dite.noms).all(|(a, nom)| nom_nu(a) == *nom);
        let seule = |garder: &dyn Fn(usize) -> bool| {
            let trouvees = proches.iter().copied().filter(memes_noms).filter(|n| garder(n.auteurs.len())).collect();
            match sans_doubles(self.biblio, self.cat, trouvees).as_slice() {
                [seule] => Ok(Some(*seule)),
                [] => Ok(None),
                _ => Err(()),
            }
        };
        if dite.et_al {
            return seule(&|auteurs| auteurs > nommes.max(2)).ok()?;
        }
        // « Solberg 2022 » s'écrit aussi pour un article à plusieurs, mais
        // celui que Solberg signe seul passe devant.
        match seule(&|auteurs| auteurs == nommes) {
            Ok(None) if nommes == 1 => seule(&|_| true).ok()?,
            exacte => exacte.ok()?,
        }
    }
}

/// Ce qu'une citation dit : ses noms dans l'ordre, son année, et s'il y a
/// d'autres auteurs.
struct Dite<'a> {
    noms: Vec<String>,
    annee: &'a str,
    et_al: bool,
}

impl<'a> Dite<'a> {
    /// `None` pour « 2004a » : il y en a plusieurs, et Zotero ne sait pas laquelle.
    fn lire(texte: &'a str) -> Option<Self> {
        let texte = texte.trim_end_matches(|c: char| c.is_whitespace() || matches!(c, ')' | ']'));
        let (avant, annee) = texte.split_at_checked(texte.len().checked_sub(4)?)?;
        if !annee.bytes().all(|o| o.is_ascii_digit()) {
            return None;
        }
        let mut noms = vec![String::new()];
        let mut et_al = false;
        for morceau in avant.split([',', ';', '&', '(', '[']) {
            noms.push(String::new());
            for mot in morceau.split_whitespace() {
                match mot {
                    "et" | "and" => noms.push(String::new()),
                    "al" | "al." | "coll" | "coll." => et_al = true,
                    _ => {
                        let nom = noms.last_mut()?;
                        nom.push(' ');
                        nom.push_str(mot);
                    }
                }
            }
        }
        let noms: Vec<String> = noms.iter().map(|nom| nom_nu(nom)).filter(|nom| !nom.is_empty()).collect();
        (!noms.is_empty()).then_some(Self { noms, annee, et_al })
    }
}

/// Mots d'un nom que les uns écrivent et les autres non.
pub(crate) const PARTICULES: [&str; 16] =
    ["da", "de", "del", "den", "der", "di", "du", "el", "la", "le", "ten", "ter", "the", "van", "von", "zu"];

/// Un nom sans initiales ni particules : « M. van den Broeke » et « Broeke »
/// sont le même. « Du » ou « Le », seuls, sont des noms.
fn nom_nu(nom: &str) -> String {
    let plie = plier(nom);
    let entiers: Vec<&str> = plie.split(' ').filter(|m| m.chars().count() > 1).collect();
    let nus: Vec<&str> = entiers.iter().copied().filter(|m| !PARTICULES.contains(m)).collect();
    if nus.is_empty() { entiers.join(" ") } else { nus.join(" ") }
}
