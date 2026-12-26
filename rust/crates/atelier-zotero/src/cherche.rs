//! Recherche dans les annotations et dans le texte des PDF : `zoteroFind`,
//! et de quoi choisir les PDF où l'agent cherchera des passages.

use crate::annots;
use crate::biblio::Biblio;
use crate::catalogue::{Catalogue, Notice, Piece};
use crate::index::{avancement_nul, taille_texte, texte, Avancement, Index, Origine};
use crate::marques::Marques;
use crate::mots::{chercher, citation, extrait, Morceaux, Requete, ECART};
use crate::nettoie::nettoyer_cache;
use crate::parallele::pour_chacun;
use serde::Serialize;
use std::cmp::Reverse;
use std::collections::HashSet;

/// Extraits d'annotations montrés par article ; `count` les compte tous.
const TOUCHES: usize = 20;

#[derive(Debug, Default, Serialize)]
pub struct Trouvailles {
    pub annotations: Vec<DansAnnotations>,
    #[serde(rename = "annotationsTotal")]
    pub annotations_total: usize,
    pub text: Vec<DansTexte>,
    #[serde(rename = "textTotal")]
    pub text_total: usize,
    pub index: Avancement,
}

#[derive(Debug, Serialize)]
pub struct DansAnnotations {
    pub id: i64,
    pub count: usize,
    pub hits: Vec<Touche>,
}

#[derive(Debug, Serialize)]
pub struct Touche {
    pub from: &'static str,
    pub pdf: String,
    pub file: String,
    pub page: i64,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub color: String,
    /// Trouvé dans la note, pas dans le passage.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub note: bool,
    pub parts: Morceaux,
}

#[derive(Debug, Serialize)]
pub struct DansTexte {
    pub id: i64,
    pub pdf: String,
    pub file: String,
    pub count: usize,
    pub parts: Morceaux,
    /// Mots du texte autour du premier résultat, que le lecteur PDF cherche.
    pub quote: String,
}

/// Réponse à `zoteroFind`, sans son en-tête.
pub fn trouver(biblio: &Biblio, saisie: &str, limite: usize) -> Result<Trouvailles, String> {
    let cat = biblio.catalogue().map_err(|e| e.code().to_owned())?;
    let index = Index::ouvrir(biblio.app());
    let avancement = index.as_ref().map_or_else(|| avancement_nul(&cat), |i| i.avancement(&cat));
    let requete = Requete::lire(saisie);
    if requete.vide() {
        return Ok(Trouvailles { index: avancement, ..Default::default() });
    }
    let (mut annotations, touchees) = dans_annotations(&cat, &biblio.marques(), &requete);
    annotations.truncate(limite);
    let textes = index.map(|i| dans_textes(&cat, &i, &requete)).unwrap_or_default();
    Ok(Trouvailles {
        annotations,
        annotations_total: touchees,
        text_total: textes.len(),
        text: extraits(biblio, &requete, &textes[..textes.len().min(limite)]),
        index: avancement,
    })
}

/// Où la requête répond dans une annotation : le passage d'abord, puis la note.
fn repond(texte: &str, note: &str, requete: &Requete) -> Option<bool> {
    let dans = |t: &str| !t.is_empty() && chercher(t, requete, None).nombre > 0;
    if dans(texte) {
        Some(false)
    } else {
        dans(note).then_some(true)
    }
}

fn touche(piece: &Piece, marques: &Marques, requete: &Requete) -> bool {
    let atelier = marques.annotations.get(&piece.cle).into_iter().flatten();
    atelier.into_iter().any(|a| repond(&a.passage, &a.note, requete).is_some() || repond(a.tampon, "", requete).is_some())
        || piece.annotations.iter().any(|a| repond(&a.texte, &a.note, requete).is_some())
}

/// Articles dont une annotation répond, les plus touchés d'abord.
fn dans_annotations(cat: &Catalogue, marques: &Marques, requete: &Requete) -> (Vec<DansAnnotations>, usize) {
    let mut trouvees = Vec::new();
    for n in &cat.notices {
        let mut hits = Vec::new();
        let mut count = 0;
        // Ranger les annotations d'un PDF coûte : seulement s'il répond.
        for a in n.pdfs().filter(|p| touche(p, marques, requete)).flat_map(|p| annots::d_un_pdf(p, marques)) {
            let Some(dans_la_note) = repond(&a.text, &a.note, requete) else { continue };
            count += 1;
            if hits.len() == TOUCHES {
                continue;
            }
            let ou = if dans_la_note { &a.note } else { &a.text };
            let Some(endroit) = chercher(ou, requete, None).meilleur else { continue };
            hits.push(Touche { from: a.from, page: a.page, parts: extrait(ou, &endroit), pdf: a.pdf, file: a.file, color: a.color, note: dans_la_note });
        }
        if count > 0 {
            trouvees.push(DansAnnotations { id: n.id, count, hits });
        }
    }
    let total = trouvees.len();
    trouvees.sort_by_key(|t| Reverse(t.count));
    (trouvees, total)
}

/// PDF qui portent la phrase, puis ceux où les mots se suivent de près ; un
/// seul par article, son meilleur.
fn dans_textes<'a>(cat: &'a Catalogue, index: &Index, requete: &Requete) -> Vec<(&'a Notice, &'a Piece, Origine)> {
    let phrase = index.chercher(&requete.fts_phrase());
    let proches = requete.fts_proches().map_or(Ok(Vec::new()), |q| index.chercher(&q));
    let mut vues = HashSet::new();
    let mut textes = Vec::new();
    for trouvees in [phrase, proches] {
        match trouvees {
            Ok(cles) => ranger(cat, cles, &mut vues, &mut textes),
            Err(e) => eprintln!("[zotero] recherche dans le texte : {e}"),
        }
    }
    textes
}

fn ranger<'a>(cat: &'a Catalogue, cles: Vec<(String, Origine)>, vues: &mut HashSet<i64>, textes: &mut Vec<(&'a Notice, &'a Piece, Origine)>) {
    for (cle, origine) in cles {
        for (n, p) in cat.pieces(&cle) {
            if vues.insert(n.id) {
                textes.push((n, p, origine));
            }
        }
    }
}

/// Articles où chercher des passages, le plus probable d'abord : la phrase,
/// les mots proches, tous les mots, puis n'importe lequel. Une question
/// d'agent n'a presque jamais la forme d'une phrase de l'article.
pub fn meilleurs<'a>(cat: &'a Catalogue, index: &Index, requete: &Requete, limite: usize) -> Vec<(&'a Notice, &'a Piece)> {
    if requete.vide() {
        return Vec::new();
    }
    let mut vues = HashSet::new();
    let mut textes = Vec::new();
    let essais = [Some(requete.fts_phrase()), requete.fts_proches(), Some(requete.fts_tous()), Some(requete.fts_un_mot())];
    for fts in essais.into_iter().flatten() {
        if textes.len() >= limite {
            break;
        }
        ranger(cat, index.chercher(&fts).unwrap_or_default(), &mut vues, &mut textes);
    }
    textes.into_iter().take(limite).map(|(n, p, _)| (n, p)).collect()
}

/// Relit les PDF rendus, à plusieurs : c'est presque tout le temps d'une
/// recherche.
fn extraits(biblio: &Biblio, requete: &Requete, textes: &[(&Notice, &Piece, Origine)]) -> Vec<DansTexte> {
    const OCTETS_EN_VOL: u64 = 4 * 1024 * 1024;
    let lire = |(n, p, origine): &(&Notice, &Piece, Origine)| {
        let propre = nettoyer_cache(texte(biblio, &p.cle, *origine)?);
        let trouve = chercher(&propre, requete, Some(ECART));
        // Un PDF peut avoir changé depuis l'index : rien à montrer.
        let endroit = trouve.meilleur?;
        Some(DansTexte {
            id: n.id,
            pdf: p.cle.clone(),
            file: p.nom().to_owned(),
            count: trouve.nombre,
            parts: extrait(&propre, &endroit),
            quote: citation(&propre, &endroit),
        })
    };
    // Ces tailles sont indicatives, un fichier peut changer entre le stat
    // et la lecture. Un gros PDF passe seul, sans tronquer son extrait.
    let mut resultats = Vec::new();
    let mut debut = 0;
    let mut octets = 0u64;
    for (i, (_, p, origine)) in textes.iter().enumerate() {
        let taille = taille_texte(biblio, &p.cle, *origine).unwrap_or(OCTETS_EN_VOL);
        if i > debut && octets.saturating_add(taille) > OCTETS_EN_VOL {
            resultats.extend(pour_chacun(&textes[debut..i], 8, lire).into_iter().flatten());
            debut = i;
            octets = 0;
        }
        octets += taille;
    }
    resultats.extend(pour_chacun(&textes[debut..], 8, lire).into_iter().flatten());
    resultats
}
