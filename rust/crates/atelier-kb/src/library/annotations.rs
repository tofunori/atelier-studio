//! Ce que l'utilisateur a surligné et noté, dans un article ou dans tous à la
//! fois : « qu'ai-je noté pour la discussion ? ».

use super::{fiche, lien, Library, OCTETS_MAX};
use atelier_zotero::annots::{self, nom_de_couleur, Annotation};
use atelier_zotero::mots::plier;
use atelier_zotero::retrouver::Cible;
use atelier_zotero::{champs, Notice, Piece};
use serde_json::{json, Map, Value};
use std::cmp::Reverse;
use std::collections::HashSet;

/// Un mot plus court se cherche entier : « ice » ne trouve pas « Iceland ».
const COURT: usize = 4;
/// Une note de Zotero peut tenir des pages : au-delà, elle se lit en entier
/// avec les annotations de son article.
const NOTE_MAX: usize = 1_500;
const LIMITE_MAX: usize = 200;

/// Mots qui ne disent pas de quoi l'on parle.
const VIDES: [&str; 52] = [
    "an", "and", "are", "as", "at", "au", "aux", "avec", "be", "by", "ce", "ces", "cette", "dans", "de", "des", "du", "en", "est", "et",
    "for", "from", "in", "is", "it", "its", "la", "le", "les", "leur", "leurs", "mes", "of", "on", "or", "ou", "par", "pour", "que",
    "qui", "sa", "ses", "sur", "that", "the", "their", "this", "to", "un", "une", "was", "with",
];

/// Les annotations qu'on veut. Rien de précisé : toutes.
#[derive(Debug, Default)]
pub struct Voulues {
    /// Mots et passages entre guillemets, pliés.
    termes: Vec<String>,
    /// Seulement celles qui portent une note écrite.
    notes_seules: bool,
}

impl Voulues {
    pub fn lire(query: &str, notes_seules: bool) -> Self {
        let mut termes: Vec<String> = Vec::new();
        for (i, morceau) in query.split(['"', '«', '»', '“', '”']).enumerate() {
            let plie = plier(morceau);
            if i % 2 == 1 {
                termes.push(plie);
            } else {
                termes.extend(plie.split(' ').map(|mot| singulier(mot).to_owned()));
            }
        }
        termes.retain(|t| !t.is_empty());
        let plein = |t: &String| t.chars().count() > 1 && !VIDES.contains(&t.as_str());
        if termes.iter().any(plein) {
            termes.retain(plein);
        }
        termes.sort_unstable();
        termes.dedup();
        Self { termes, notes_seules }
    }

    /// `None` : pas voulue. Sinon ce qu'elle vaut : plus elle porte de mots
    /// demandés, puis si l'un d'eux est dans la note, qui dit à quoi servira
    /// le passage.
    fn valeur(&self, passage: &str, note: &str) -> Option<usize> {
        if self.notes_seules && note.trim().is_empty() {
            return None;
        }
        if self.termes.is_empty() {
            return Some(0);
        }
        let (passage, note) = (entoure(passage), entoure(note));
        let dans_la_note = self.termes.iter().filter(|t| porte(&note, t)).count();
        let mots = dans_la_note + self.termes.iter().filter(|t| !porte(&note, t) && porte(&passage, t)).count();
        (mots > 0).then_some(2 * mots + usize::from(dans_la_note > 0))
    }

    /// Les lignes d'une longue note qui répondent, ou son début ; `true` s'il
    /// en manque.
    fn extrait(&self, texte: &str) -> (String, bool) {
        if texte.chars().count() <= NOTE_MAX {
            return (texte.to_owned(), false);
        }
        let repond = |ligne: &&str| self.termes.is_empty() || self.termes.iter().any(|t| porte(&entoure(ligne), t));
        let lignes = texte.lines().filter(repond).collect::<Vec<_>>().join("\n");
        // Une phrase à cheval sur deux lignes ne répond dans aucune.
        let source = if lignes.is_empty() { texte } else { &lignes };
        (source.chars().take(NOTE_MAX).collect(), true)
    }

    fn rien(&self) -> &'static str {
        match (self.termes.is_empty(), self.notes_seules) {
            (false, _) => "aucune annotation ne porte ces mots : essaie-en d'autres, en français et en anglais, ou reprends sans query",
            (true, true) => "aucune note écrite sur un passage : reprends sans notesOnly pour les surlignages",
            (true, false) => "aucune annotation",
        }
    }
}

/// « impuretés » trouve « impureté » ; « mass » et « gas » restent entiers.
fn singulier(mot: &str) -> &str {
    match mot.strip_suffix('s') {
        Some(reste) if reste.chars().count() >= COURT && !reste.ends_with('s') => reste,
        _ => mot,
    }
}

fn entoure(texte: &str) -> String {
    format!(" {} ", plier(texte))
}

/// `terme` commence un mot du texte ; trop court, il est ce mot.
fn porte(entoure: &str, terme: &str) -> bool {
    entoure.match_indices(terme).any(|(i, _)| {
        entoure[..i].ends_with(' ') && (terme.chars().count() >= COURT || entoure[i + terme.len()..].starts_with(' '))
    })
}

/// Une annotation voulue, ou une note de la notice (`a_part`).
struct Touche {
    valeur: usize,
    a_part: bool,
    rendue: Value,
}

/// Un article, et ce qu'on y a trouvé, dans l'ordre des pages.
struct Annote {
    fiche: Map<String, Value>,
    touches: Vec<Touche>,
}

impl Annote {
    /// Les meilleurs articles d'abord, puis les plus annotés.
    fn rang(&self) -> impl Ord {
        let mieux = self.touches.iter().map(|t| t.valeur).max();
        (Reverse(mieux), Reverse(self.touches.len()), self.fiche.get("article").map(Value::to_string))
    }
}

/// Ce qui passe quand tout ne passe pas : ce qui répond le mieux ; à égalité,
/// un passage de chaque article avant le deuxième d'aucun. Rend les places
/// (article, touche) gardées.
fn choisir(articles: &[Annote], limite: usize) -> HashSet<(usize, usize)> {
    let mut candidats = Vec::new();
    for (i, article) in articles.iter().enumerate() {
        let mut places: Vec<usize> = (0..article.touches.len()).collect();
        places.sort_by_key(|j| Reverse(article.touches[*j].valeur));
        candidats.extend(places.into_iter().enumerate().map(|(tour, j)| (Reverse(article.touches[j].valeur), tour, i, j)));
    }
    candidats.sort_unstable();
    let mut octets = 0;
    let mut gardees = HashSet::new();
    let mut nommes = HashSet::new();
    for (_, _, i, j) in candidats.into_iter().take(limite) {
        let nom = if nommes.contains(&i) { 0 } else { json!(articles[i].fiche).to_string().len() };
        let cout = nom + articles[i].touches[j].rendue.to_string().len();
        // Un passage démesuré laisse sa place aux suivants.
        if octets + cout <= OCTETS_MAX {
            octets += cout;
            nommes.insert(i);
            gardees.insert((i, j));
        }
    }
    gardees
}

/// Ce que l'agent lit d'une annotation.
fn rendre(a: &Annotation) -> Value {
    let mut v = json!(a);
    let nom = nom_de_couleur(&a.color);
    if !nom.is_empty() {
        v["color"] = json!(nom);
    }
    v
}

impl Library {
    fn d_un_pdf<'a>(&self, n: &'a Notice, p: &'a Piece, liste: Vec<Annotation>, voulues: &'a Voulues) -> impl Iterator<Item = (usize, Value)> + 'a {
        let ouvrable = !liste.is_empty() && self.biblio.ouvrable(p);
        liste.into_iter().filter_map(move |a| {
            let valeur = voulues.valeur(&a.text, &a.note)?;
            let mut v = rendre(&a);
            if ouvrable {
                v["markdownLink"] = json!(lien(n, p, u32::try_from(a.page).ok().filter(|page| *page > 0), &a.text));
            }
            Some((valeur, v))
        })
    }

    /// Surlignages et notes d'un article, d'Atelier et de Zotero.
    pub fn annotations(&self, article: &str, voulues: &Voulues) -> Result<Value, String> {
        let cat = self.catalogue()?;
        let Cible { notice: n, piece } = match self.article(&cat, article) {
            Ok(c) => c,
            Err(refus) => return Ok(refus),
        };
        let marques = self.biblio.marques();
        let (mut octets, mut total) = (0, 0);
        let mut garder = |v: Value| {
            total += 1;
            octets += v.to_string().len();
            (octets < OCTETS_MAX).then_some(v)
        };
        let mut notees = Vec::new();
        for p in n.pdfs().filter(|p| piece.is_none_or(|voulu| voulu.cle == p.cle)) {
            notees.extend(self.d_un_pdf(n, p, annots::d_un_pdf(p, &marques), voulues).filter_map(|(_, v)| garder(v)));
        }
        let notes: Vec<Value> = n.notes.iter().filter_map(|note| {
            let texte = champs::texte_brut(&note.html);
            voulues.valeur(&note.titre, &texte)?;
            garder(json!({"title": note.titre, "text": texte}))
        }).collect();
        let mut r = json!({"ok": true, "article": fiche(&self.biblio, &cat, n)});
        if total > notees.len() + notes.len() {
            r["omitted"] = json!(total - notees.len() - notes.len());
        }
        if total == 0 {
            r["hint"] = json!(voulues.rien());
        }
        r["annotations"] = json!(notees);
        r["notes"] = json!(notes);
        Ok(r)
    }

    /// Ce que l'utilisateur a surligné et noté dans tous ses articles.
    pub fn toutes_les_annotations(&self, voulues: &Voulues, limite: usize) -> Result<Value, String> {
        let cat = self.catalogue()?;
        let marques = self.biblio.marques();
        let page = |(valeur, mut v): (usize, Value)| {
            // Le lien dit déjà le fichier ; surligner est le cas ordinaire.
            if let Some(champs) = v.as_object_mut() {
                for cle in ["id", "from", "pdf", "file"] {
                    champs.remove(cle);
                }
                champs.retain(|cle, v| cle != "kind" || v != "hl");
            }
            Touche { valeur, a_part: false, rendue: v }
        };
        let mut articles = Vec::new();
        for n in &cat.notices {
            let mut touches: Vec<Touche> =
                n.pdfs().flat_map(|p| self.d_un_pdf(n, p, annots::d_un_pdf(p, &marques), voulues)).map(page).collect();
            touches.extend(n.notes.iter().filter_map(|note| {
                let texte = champs::texte_brut(&note.html);
                let valeur = voulues.valeur(&note.titre, &texte)?;
                let (extrait, coupee) = voulues.extrait(&texte);
                let mut rendue = json!({"title": note.titre, "text": extrait});
                if coupee {
                    rendue["cut"] = json!(true);
                }
                Some(Touche { valeur, a_part: true, rendue })
            }));
            if !touches.is_empty() {
                let mut fiche = fiche(&self.biblio, &cat, n);
                fiche.remove("pdf");
                articles.push(Annote { fiche, touches });
            }
        }
        // Un PDF sans notice, ou que Zotero n'a plus : ses notes comptent, mais
        // aucun lien ne l'ouvre depuis le chat.
        let isoles = cat.isoles.iter().filter(|p| p.pdf).map(|p| (p.nom().to_owned(), annots::d_un_pdf(p, &marques)));
        for (nom, liste) in isoles.chain(annots::sans_pdf(&cat, &marques)) {
            let voulue = |a: Annotation| Some(page((voulues.valeur(&a.text, &a.note)?, rendre(&a))));
            let touches: Vec<Touche> = liste.into_iter().filter_map(voulue).collect();
            if !touches.is_empty() {
                let fiche = json!({"article": nom, "missing": "PDF sans notice dans Zotero"});
                articles.push(Annote { fiche: fiche.as_object().cloned().unwrap_or_default(), touches });
            }
        }
        articles.sort_by_cached_key(Annote::rang);
        let total: usize = articles.iter().map(|a| a.touches.len()).sum();
        let gardees = choisir(&articles, limite.clamp(1, LIMITE_MAX));
        let mut r = json!({"ok": true, "found": total, "inArticles": articles.len()});
        if total == 0 {
            r["hint"] = json!(voulues.rien());
        } else if gardees.len() < total {
            r["omitted"] = json!(total - gardees.len());
            r["hint"] = json!("tout n'est pas là : précise query, ou monte limit (200 au plus)");
        }
        let rendus = articles.into_iter().enumerate().filter_map(|(i, Annote { mut fiche, touches })| {
            let trouvees = touches.len();
            let gardees = touches.into_iter().enumerate().filter(|(j, _)| gardees.contains(&(i, *j))).map(|(_, t)| t);
            let (notes, pages): (Vec<Touche>, Vec<Touche>) = gardees.partition(|t| t.a_part);
            let rendues = notes.len() + pages.len();
            for (nom, liste) in [("annotations", pages), ("notes", notes)] {
                if !liste.is_empty() {
                    fiche.insert(nom.into(), liste.into_iter().map(|t| t.rendue).collect());
                }
            }
            if rendues < trouvees {
                fiche.insert("more".into(), json!(trouvees - rendues));
            }
            (rendues > 0).then_some(Value::Object(fiche))
        });
        r["articles"] = rendus.collect();
        Ok(r)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn termes(query: &str) -> Vec<String> {
        Voulues::lire(query, false).termes
    }

    #[test]
    fn la_question_ne_garde_que_ses_mots_pleins() {
        assert_eq!(termes("Mes notes pour la discussion"), ["discussion", "note"]);
        assert_eq!(termes("l'albédo, « bare ice » BC"), ["albedo", "bare ice", "bc"]);
        assert_eq!(termes("mass process impuretés gas"), ["gas", "impurete", "mass", "process"]);
        // Rien d'autre que des mots vides : on les cherche quand même.
        assert_eq!(termes("pour"), ["pour"]);
        assert_eq!(termes(" — "), Vec::<String>::new());
    }

    #[test]
    fn un_mot_se_trouve_par_son_debut_et_un_mot_court_en_entier() {
        let vaut = |query: &str, passage: &str, note: &str| Voulues::lire(query, false).valeur(passage, note);
        assert_eq!(vaut("limite", "", "Limites : BC trop élevé"), Some(3));
        assert_eq!(vaut("impurit", "light-absorbing impurities", ""), Some(2));
        assert_eq!(vaut("ice", "Iceland", ""), None);
        assert_eq!(vaut("ice", "nice ice", ""), Some(2));
        assert_eq!(vaut("albedo", "Pseudoalbedo", ""), None);
        // Dans le passage et dans la note, un mot ne compte qu'une fois.
        assert_eq!(vaut("albedo soot", "albedo", "albédo"), Some(3));
        assert_eq!(vaut("albedo soot", "albedo and soot", ""), Some(4));
        assert_eq!(Voulues::lire("albedo", true).valeur("albedo", " "), None);
        assert_eq!(Voulues::lire("", true).valeur("", "à relire"), Some(0));
    }
}
