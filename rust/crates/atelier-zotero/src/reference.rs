//! L'article d'une référence imprimée : l'entrée d'une bibliographie, telle
//! qu'elle est écrite, rapprochée de la bibliothèque. Une fiche fausse est
//! pire qu'aucune : dans le doute, rien.

use crate::{champs::doi_nu, mots, Catalogue, Notice};

/// Un titre plus court (« Snow », « Mass balance ») se lit n'importe où.
const TITRE_MOTS: usize = 3;
const TITRE_LETTRES: usize = 12;
/// Le premier auteur ouvre l'entrée, après un numéro et ses initiales.
const TETE: usize = 8;

/// La notice que cite `texte`. Le DOI suffit ; sinon il faut le titre entier,
/// le premier auteur et l'année.
pub fn citee<'a>(cat: &'a Catalogue, texte: &str, doi: &str) -> Option<&'a Notice> {
    let doi = Some(doi_nu(doi)).filter(|d| !d.is_empty()).unwrap_or_else(|| {
        texte.split_whitespace().map(doi_nu).find(|d| !d.is_empty()).unwrap_or_default()
    });
    let mienne = |n: &&Notice| (n.bibliotheque == cat.mienne(), n.pdfs().next().is_some());
    let par_doi = cat.notices.iter().filter(|n| !doi.is_empty() && n.doi.eq_ignore_ascii_case(&doi)).max_by_key(mienne);
    par_doi.or_else(|| {
        let entree = Entree::lire(texte);
        cat.notices
            .iter()
            .filter(|n| doi.is_empty() || n.doi.is_empty())
            .filter_map(|n| Some((entree.titre(n)?, n)))
            .max_by_key(|(longueur, n)| (*longueur, mienne(n)))
            .map(|(_, n)| n)
    })
}

/// Une entrée, en lettres seules : « bare-ice », « bare ice » et un mot coupé
/// en fin de ligne s'y lisent pareil.
struct Entree<'a> {
    texte: &'a str,
    lettres: String,
    /// Chaque mot : sa fin dans `lettres`, son début et sa fin dans `texte`.
    mots: Vec<(usize, usize, usize)>,
}

impl<'a> Entree<'a> {
    fn lire(texte: &'a str) -> Self {
        let (mut lettres, mut suite) = (String::new(), Vec::new());
        mots::parcourir(texte, |mot, ou| {
            lettres.push_str(mot);
            suite.push((lettres.len(), ou.start, ou.end));
            true
        });
        Self { texte, lettres, mots: suite }
    }

    fn debut(&self, mot: usize) -> usize {
        mot.checked_sub(1).map_or(0, |avant| self.mots[avant].0)
    }

    fn mot(&self, mot: usize) -> &str {
        &self.lettres[self.debut(mot)..self.mots[mot].0]
    }

    /// Longueur du titre de `n`, si l'entrée est bien la sienne.
    fn titre(&self, n: &Notice) -> Option<usize> {
        let premier = n.signataires().next()?;
        let annee = |mot: &str| mot.strip_prefix(n.annee.as_str()).is_some_and(|r| r.len() < 2 && !r.starts_with(|c: char| c.is_ascii_digit()));
        if n.annee.is_empty() || !(0..self.mots.len()).any(|m| annee(self.mot(m))) {
            return None;
        }
        let titre = mots::plier(n.titre());
        let lettres = titre.replace(' ', "");
        if titre.split(' ').count() < TITRE_MOTS || lettres.len() < TITRE_LETTRES {
            return None;
        }
        let ici = |de: usize| {
            let debut = (0..self.mots.len()).find(|&m| self.debut(m) == de)?;
            let fin = self.mots.iter().position(|m| m.0 == de + lettres.len())?;
            let dehors = (0..debut).chain(fin + 1..self.mots.len());
            (self.seul(debut, fin) && self.signe(&premier.nom, debut) && dehors.into_iter().any(|m| annee(self.mot(m)))).then_some(lettres.len())
        };
        self.lettres.match_indices(&lettres).find_map(|(de, _)| ici(de))
    }

    /// Rien ne prolonge le titre : ni un mot, ni un sous-titre, ni une suite.
    fn seul(&self, debut: usize, fin: usize) -> bool {
        let avant = self.texte[..self.mots[debut].1].trim_end_matches(|c: char| !c.is_alphanumeric() && !".,:;)]".contains(c));
        let apres = self.texte[self.mots[fin].2..].trim_start();
        let suite = self.mots.get(fin + 1).map_or("", |_| self.mot(fin + 1));
        !avant.ends_with(char::is_alphabetic)
            && (apres.is_empty() || apres.starts_with(['.', ',', ';', '?', '!', '"', '”', '’', '»']))
            && !matches!(suite, "part" | "partie")
    }

    /// `nom` est écrit en tête, avant le titre.
    fn signe(&self, nom: &str, titre: usize) -> bool {
        let nom = mots::plier(nom);
        let nom: Vec<&str> = nom.split(' ').filter(|m| !m.is_empty()).collect();
        !nom.is_empty() && (0..titre.min(TETE)).any(|de| de + nom.len() <= titre && nom.iter().enumerate().all(|(i, m)| self.mot(de + i) == *m))
    }
}
