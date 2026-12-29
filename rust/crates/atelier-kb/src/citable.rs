//! Ce qui se cite d'un article : une phrase à lui, sans les titres d'au-dessus
//! ni les entrées de sa bibliographie.

use crate::search::{query_tokens, search_passages, Page, Passage};
use once_cell::sync::Lazy;
use regex::Regex;
use std::collections::HashSet;

/// Les meilleurs passages d'un PDF, chacun une seule fois. Sa bibliographie ne
/// répond que si rien d'autre ne répond.
pub fn passages(pages: &[Page], query: &str, limit: usize) -> Vec<Passage> {
    // Plus qu'il n'en faut : deux morceaux voisins partagent parfois leur phrase.
    let mut trouves = search_passages(&sans_bibliographie(pages), query, 10);
    if trouves.is_empty() {
        trouves = search_passages(pages, query, 10);
    }
    let jetons = query_tokens(query);
    for t in &mut trouves {
        let page = pages.iter().find(|p| p.page == t.page).map_or("", |p| &p.text);
        t.quote = sans_titre(&t.quote, page, &jetons);
    }
    let mut vues = HashSet::new();
    trouves.retain(|t| vues.insert(t.quote.clone()));
    trouves.truncate(limit);
    trouves
}

/// Ligne qui ouvre la bibliographie.
static OUVRE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)^[\d.\s]*(references?( cited| and notes)?|literature cited|bibliography|références( bibliographiques)?|bibliographie)\W*$").unwrap()
});
/// « 38(4), 1228-1240 », « 61, 331–344 », un DOI : ce que seule une entrée de
/// bibliographie porte. Un volume a trois chiffres au plus, une année non.
static SOURCE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\bdoi\b|https?:|\b\d{1,3}\s?\(\d+\)|\b\d{1,3}\s?[,:]\s?[a-z]?\d+\s?[-–]\s?\d+").unwrap());
static ANNEE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b(19|20)\d\d[a-z]?\b").unwrap());

/// Une source et une année au moins toutes les 300 lettres. Avant le titre de
/// la bibliographie, il en faut plusieurs : une phrase peut citer un DOI.
fn est_bibliographie(texte: &str, ouverte: bool) -> bool {
    let assez = |r: &Regex| {
        let n = r.find_iter(texte).count();
        n >= if ouverte { 1 } else { 3 } && n * 300 >= texte.len()
    };
    assez(&SOURCE) && assez(&ANNEE)
}

/// Les pages sans leur bibliographie : ses titres portent les mots de la
/// question, mais l'article n'y affirme rien.
pub(crate) fn sans_bibliographie(pages: &[Page]) -> Vec<Page> {
    let mut ouverte = false;
    let garder = |p: &Page| {
        let mut blocs: Vec<String> = Vec::new();
        for bloc in p.text.split("\n\n") {
            // Le titre peut suivre la conclusion sans ligne vide.
            let mut reste: Vec<&str> = bloc.lines().collect();
            if let Some(i) = reste.iter().position(|l| OUVRE.is_match(l.trim())) {
                let avant = reste[..i].join("\n");
                if !est_bibliographie(&avant, ouverte) {
                    blocs.push(avant);
                }
                reste.drain(..=i);
                ouverte = true;
            }
            let reste = reste.join("\n");
            if !est_bibliographie(&reste, ouverte) {
                blocs.push(reste);
            }
        }
        Page { page: p.page, text: blocs.join("\n\n") }
    };
    pages.iter().map(garder).collect()
}

/// Un titre n'a pas de point : il entrerait dans la citation avec la phrase
/// qui le suit. Il se voit à sa ligne, bien plus courte que ses voisines, et à
/// la majuscule d'après. Des morceaux ainsi séparés, garde celui qui répond.
pub(crate) fn sans_titre(quote: &str, page: &str, jetons: &[String]) -> String {
    let lignes: Vec<&str> = page.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let mots: Vec<(usize, &str)> = lignes.iter().enumerate().flat_map(|(i, l)| l.split_whitespace().map(move |m| (i, m))).collect();
    let cites: Vec<&str> = quote.split_whitespace().collect();
    // Une très longue phrase se coupe au milieu d'un mot : le dernier est un début.
    let pareils = |f: &[(usize, &str)]| f.iter().zip(&cites).enumerate().all(|(k, ((_, m), c))| m == c || k + 1 == cites.len() && m.starts_with(c));
    let Some(siens) = mots.windows(cites.len().max(1)).find(|f| pareils(f)) else {
        return quote.to_owned();
    };
    let (premiere, derniere) = (siens[0].0, siens[siens.len() - 1].0);
    let longueur = |i: usize| if (premiere..=derniere).contains(&i) { lignes[i].chars().count() } else { 0 };
    let titre = |i: usize| longueur(i) * 4 < longueur(i + 1).max(i.checked_sub(1).map_or(0, longueur)) * 3;
    let mut morceaux: Vec<Vec<&str>> = vec![Vec::new()];
    for (k, mot) in cites.iter().enumerate() {
        let neuve = k > 0 && siens[k].0 != siens[k - 1].0;
        if neuve && titre(siens[k - 1].0) && mot.starts_with(|c: char| c.is_uppercase() || c.is_ascii_digit()) {
            morceaux.push(Vec::new());
        }
        morceaux.last_mut().expect("jamais vide").push(mot);
    }
    let valeur = |m: &String| {
        let portes = query_tokens(m);
        (jetons.iter().filter(|j| portes.contains(j)).count(), m.ends_with(['.', '!', '?']), m.len())
    };
    morceaux.iter().filter(|m| m.len() >= 4).map(|m| m.join(" ")).max_by_key(valeur).unwrap_or_else(|| quote.to_owned())
}
