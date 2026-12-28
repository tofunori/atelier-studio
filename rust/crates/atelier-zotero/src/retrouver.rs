//! Retrouver un article d'après ce qu'on en dit : une clé, un DOI,
//! « Solberg et al. 2022 », des mots du titre.

use crate::biblio::Biblio;
use crate::catalogue::{Catalogue, Notice, Piece};
use crate::champs;
use crate::mots::plier;
use std::collections::HashMap;

/// Candidats rendus quand la demande en désigne plusieurs.
const CANDIDATS: usize = 8;

/// L'article retrouvé ; `piece` si la demande visait un de ses PDF.
#[derive(Debug, Clone, Copy)]
pub struct Cible<'a> {
    pub notice: &'a Notice,
    pub piece: Option<&'a Piece>,
}

impl<'a> Cible<'a> {
    /// Les PDF à lire : celui qu'on a nommé, sinon tous ceux qui s'ouvrent,
    /// l'article d'abord.
    pub fn pdfs(&self, biblio: &Biblio) -> Vec<&'a Piece> {
        match self.piece {
            Some(p) => Vec::from_iter(biblio.ouvrable(p).then_some(p)),
            None => self.notice.pdfs().filter(|p| biblio.ouvrable(p)).collect(),
        }
    }
}

/// La clé que rend l'agent et qu'attend une citation de Word : nue dans ma
/// bibliothèque, `<groupe>/<CLÉ>` dans un groupe.
pub fn cle_de_citation(cat: &Catalogue, n: &Notice) -> String {
    match cat.bibliotheque(n.bibliotheque).and_then(|b| b.groupe) {
        Some(groupe) => format!("{groupe}/{}", n.cle),
        None => n.cle.clone(),
    }
}

/// `Err` : les candidats, aucun si rien ne ressemble. Une ressemblance
/// partielle ne désigne jamais un article à elle seule.
pub fn retrouver<'a>(biblio: &Biblio, cat: &'a Catalogue, demande: &str) -> Result<Cible<'a>, Vec<&'a Notice>> {
    let demande = demande.trim_matches(|c: char| c.is_whitespace() || "\"'«»“”()[]@".contains(c));
    if let Some(cible) = par_cle(cat, demande) {
        return Ok(cible);
    }
    let doi = champs::doi_nu(demande);
    let (trouvees, sures) = if !doi.is_empty() {
        (cat.notices.iter().filter(|n| n.doi.eq_ignore_ascii_case(&doi)).collect(), true)
    } else {
        let epinglees: Vec<&Notice> =
            cat.notices.iter().filter(|n| !demande.is_empty() && champs::cle_citation(n.champs()).eq_ignore_ascii_case(demande)).collect();
        if epinglees.is_empty() { par_mots(cat, demande) } else { (epinglees, true) }
    };
    let mut distinctes = sans_doubles(biblio, cat, trouvees);
    match distinctes.as_slice() {
        [seule] if sures => Ok(Cible { notice: seule, piece: None }),
        _ => {
            distinctes.truncate(CANDIDATS);
            Err(distinctes)
        }
    }
}

/// `KEY`, `<groupe>/KEY`, ou une adresse de Zotero, web ou `zotero://`.
pub(crate) fn par_cle<'a>(cat: &'a Catalogue, demande: &str) -> Option<Cible<'a>> {
    let mut morceaux = demande.split(['/', '?']).filter(|m| !m.is_empty()).peekable();
    let (mut groupe, mut cle) = (None, None);
    while let Some(m) = morceaux.next() {
        if let Ok(n) = m.parse::<i64>() {
            // Dans « users/123/items/KEY », le nombre est un compte.
            groupe = (!demande.contains("users/")).then_some(n);
        }
        if m.len() == 8 && m.bytes().all(|o| o.is_ascii_uppercase() || o.is_ascii_digit()) {
            cle = Some(m);
        } else if morceaux.peek().is_none() && !demande.contains("://") {
            return None;
        }
    }
    let cle = cle?;
    let ici = |n: &Notice| groupe.is_none_or(|g| cat.bibliotheque(n.bibliotheque).and_then(|b| b.groupe) == Some(g));
    let notice = cat.par_cle(cle).find(|n| ici(n)).map(|notice| Cible { notice, piece: None });
    notice.or_else(|| cat.pieces(cle).find(|(n, _)| ici(n)).map(|(notice, p)| Cible { notice, piece: Some(p) }))
}

/// Ce qu'une demande en mots contient : une année, et le reste.
struct Mots {
    mots: Vec<String>,
    annee: Option<String>,
    /// « et al. » : au moins trois auteurs.
    et_al: bool,
}

/// Mots qui ne désignent aucun article.
const LIAISONS: [&str; 18] =
    ["al", "and", "article", "de", "des", "du", "et", "for", "in", "la", "le", "les", "of", "on", "paper", "par", "sur", "the"];

impl Mots {
    fn lire(demande: &str) -> Self {
        let plie = plier(demande);
        let mut lus = Self { mots: Vec::new(), annee: None, et_al: plie.split(' ').any(|m| m == "al") };
        for mot in plie.split(' ') {
            let reste = match nom_et_annee(mot) {
                Some((nom, annee)) if lus.annee.is_none() => {
                    lus.annee = Some(annee.to_owned());
                    nom
                }
                _ => mot,
            };
            // Une initiale n'apprend rien.
            if reste.chars().count() > 1 && !LIAISONS.contains(&reste) {
                lus.mots.push(reste.to_owned());
            }
        }
        lus
    }
}

/// « 2022 », « 2022a », « solberg2022 », « solberg2022a ».
fn nom_et_annee(mot: &str) -> Option<(&str, &str)> {
    let sans_rang = mot.strip_suffix(|c: char| c.is_ascii_lowercase()).unwrap_or(mot);
    let (nom, annee) = sans_rang.split_at_checked(sans_rang.len().checked_sub(4)?)?;
    let bonne = annee.bytes().all(|o| o.is_ascii_digit()) && (annee.starts_with('1') || annee.starts_with("20"));
    (bonne && nom.chars().all(char::is_alphabetic)).then_some((nom, annee))
}

fn contient(foin: &str, mot: &str) -> bool {
    foin.split(' ').any(|m| m == mot)
}

fn par_mots<'a>(cat: &'a Catalogue, demande: &str) -> (Vec<&'a Notice>, bool) {
    let mut voulu = Mots::lire(demande);
    let trouvees = les_meilleures(cat, &voulu);
    if !trouvees.0.is_empty() || voulu.annee.take().is_none() {
        return trouvees;
    }
    // Une année fausse arrive : on propose, sans choisir.
    (les_meilleures(cat, &voulu).0, false)
}

/// Les notices qui répondent le mieux, et si elles répondent en entier.
fn les_meilleures<'a>(cat: &'a Catalogue, voulu: &Mots) -> (Vec<&'a Notice>, bool) {
    if voulu.mots.is_empty() {
        return (Vec::new(), false);
    }
    // Rang : 0, le premier auteur est nommé en premier ; 1, tous les mots sont
    // des auteurs ; 2, auteurs, titre et source ; plus loin, il en manque.
    let mut rangs: Vec<(usize, &Notice)> = Vec::new();
    let manque_permis = voulu.mots.len() / 3;
    for n in &cat.notices {
        let titre = plier(&format!("{} {}", n.titre(), n.champ("shortTitle")));
        let bonne_annee = voulu.annee.as_ref().is_none_or(|a| *a == n.annee || contient(&titre, a));
        if !bonne_annee {
            continue;
        }
        let noms: Vec<String> = n.signataires().map(|c| plier(&format!("{} {}", c.nom, c.prenom))).collect();
        let auteur = |m: &String| noms.iter().any(|nom| contient(nom, m));
        if voulu.mots.iter().all(auteur) {
            rangs.push((usize::from(!contient(&noms[0], &voulu.mots[0])), n));
            continue;
        }
        let source = plier(n.source());
        let manque = voulu.mots.iter().filter(|m| !auteur(m) && !contient(&titre, m) && !contient(&source, m)).count();
        // Un seul mot du titre ne désigne rien, mais il propose.
        if manque <= manque_permis {
            rangs.push((2 + manque, n));
        }
    }
    let Some(rang) = rangs.iter().map(|(r, _)| *r).min() else { return (Vec::new(), false) };
    let mut meilleures: Vec<&Notice> = rangs.into_iter().filter(|(r, _)| *r == rang).map(|(_, n)| n).collect();
    let nombreux = |n: &&Notice| n.auteurs.len() > 2;
    if voulu.et_al && meilleures.iter().any(nombreux) {
        meilleures.retain(|n| nombreux(n));
    }
    let assez = rang < 2 || rang == 2 && voulu.mots.len() > 1;
    (meilleures, assez)
}

/// Le même article rangé deux fois (ma bibliothèque et un groupe, un import
/// répété) n'est pas un doute : celui dont le PDF s'ouvre, le mien d'abord.
pub(crate) fn sans_doubles<'a>(biblio: &Biblio, cat: &Catalogue, notices: Vec<&'a Notice>) -> Vec<&'a Notice> {
    let mienne = cat.mienne();
    let merite = |n: &Notice| (n.pdfs().any(|p| biblio.ouvrable(p)), n.bibliotheque == mienne);
    let mut distinctes: Vec<&Notice> = Vec::new();
    let mut places: HashMap<String, usize> = HashMap::new();
    for n in notices {
        let titre = plier(n.titre());
        let qui = if n.doi.is_empty() { format!("{titre} {}", n.annee) } else { n.doi.to_ascii_lowercase() };
        match places.get(&qui) {
            Some(&i) if merite(n) > merite(distinctes[i]) => distinctes[i] = n,
            Some(_) => {}
            None => {
                places.insert(qui, distinctes.len());
                distinctes.push(n);
            }
        }
    }
    distinctes.sort_by_key(|n| n.bibliotheque != mienne);
    distinctes
}
