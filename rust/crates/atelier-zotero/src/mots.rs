//! Mots d'un texte, comme l'index les voit : sans casse, sans accents.
//! L'index, la recherche et les extraits passent tous par ici ; ils ne
//! peuvent donc pas voir des mots différents.

use std::ops::Range;
use unicode_normalization::UnicodeNormalization;

/// Appelle `f` pour chaque mot : sa forme pliée, et où il est dans `texte`.
/// `f` répond `false` pour s'arrêter.
pub fn parcourir(texte: &str, mut f: impl FnMut(&str, Range<usize>) -> bool) {
    let octets = texte.as_bytes();
    let mut plie = String::with_capacity(32);
    let mut i = 0;
    while i < octets.len() {
        let c = octets[i];
        if c < 0x80 && !c.is_ascii_alphanumeric() {
            i += 1;
            continue;
        }
        let debut = i;
        // Presque tout est de l'ASCII : on évite de décoder.
        let mut majuscule = false;
        while i < octets.len() && octets[i].is_ascii_alphanumeric() {
            majuscule |= octets[i].is_ascii_uppercase();
            i += 1;
        }
        if i == octets.len() || octets[i] < 0x80 {
            if majuscule {
                plie.clear();
                plie.push_str(&texte[debut..i]);
                plie.make_ascii_lowercase();
                if !f(&plie, debut..i) {
                    return;
                }
            } else if !f(&texte[debut..i], debut..i) {
                return;
            }
            continue;
        }
        plie.clear();
        let mut fin = debut;
        i = debut;
        for c in texte[debut..].chars() {
            if est_joint(c) {
                // Accent combinant ou césure invisible : dans le mot s'il est commencé.
                i += c.len_utf8();
                if fin > debut {
                    fin = i;
                }
                continue;
            }
            let avant = plie.len();
            plier_dans(c, &mut plie);
            if plie.len() == avant {
                if fin == debut {
                    i += c.len_utf8();
                }
                break;
            }
            i += c.len_utf8();
            fin = i;
        }
        if fin > debut && !f(&plie, debut..fin) {
            return;
        }
    }
}

fn est_joint(c: char) -> bool {
    matches!(c, '\u{300}'..='\u{36f}' | '\u{ad}' | '\u{200b}'..='\u{200d}' | '\u{feff}')
}

/// Ajoute la forme pliée d'un caractère ; rien si ce n'est ni lettre ni chiffre.
fn plier_dans(c: char, sortie: &mut String) {
    if c.is_ascii() {
        if c.is_ascii_alphanumeric() {
            sortie.push(c.to_ascii_lowercase());
        }
        return;
    }
    // Lettres que la norme ne décompose pas, écrites comme on les tape.
    let tapee = match c {
        'ø' | 'Ø' => "o",
        'æ' | 'Æ' => "ae",
        'œ' | 'Œ' => "oe",
        'ß' | 'ẞ' => "ss",
        'ł' | 'Ł' => "l",
        'đ' | 'Đ' | 'ð' | 'Ð' => "d",
        'þ' | 'Þ' => "th",
        'ı' => "i",
        _ => "",
    };
    if !tapee.is_empty() {
        sortie.push_str(tapee);
        return;
    }
    if !c.is_alphanumeric() && !c.to_string().nfkd().any(char::is_alphanumeric) {
        return;
    }
    for d in std::iter::once(c).nfkd() {
        if d.is_alphanumeric() && !est_joint(d) {
            sortie.extend(d.to_lowercase());
        }
    }
}

/// Un texte entier plié : ses mots, séparés par une espace.
pub fn plier(texte: &str) -> String {
    let mut sortie = String::with_capacity(texte.len());
    parcourir(texte, |mot, _| {
        if !sortie.is_empty() {
            sortie.push(' ');
        }
        sortie.push_str(mot);
        true
    });
    sortie
}

/// Un mot cherché ; `debut` : seul son début est tapé.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Terme {
    pub mot: String,
    pub debut: bool,
}

impl Terme {
    fn va(&self, mot: &str) -> bool {
        if self.debut { mot.starts_with(&self.mot) } else { mot == self.mot }
    }
}

/// Ce que l'utilisateur a tapé, compris une fois pour toutes. Aucun signe de
/// sa saisie n'arrive jusqu'à la syntaxe de FTS5 : il n'en reste que des mots.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Requete {
    pub termes: Vec<Terme>,
    /// Suites de `termes` à trouver telles quelles : une par passage entre
    /// guillemets, une par mot libre.
    suites: Vec<Range<usize>>,
    /// Tout était entre guillemets : la phrase exacte, rien d'autre.
    exacte: bool,
}

const MOTS_MAX: usize = 16;
/// Mots d'écart permis entre le premier et le dernier (`NEAR` de FTS5).
pub const ECART: usize = 12;

impl Requete {
    pub fn lire(saisie: &str) -> Self {
        let mut r = Self::default();
        let mut libres = false;
        let mut passages = 0;
        // Un guillemet jamais refermé : « "surface alb » se tape encore.
        for (i, morceau) in saisie.split(['"', '«', '»', '“', '”']).enumerate() {
            let entre = i % 2 == 1;
            let depart = r.termes.len();
            parcourir(morceau, |mot, _| {
                if r.termes.len() < MOTS_MAX {
                    r.termes.push(Terme { mot: mot.to_owned(), debut: false });
                }
                true
            });
            let ajoutes = depart..r.termes.len();
            if ajoutes.is_empty() {
                continue;
            }
            if entre {
                passages += 1;
                r.suites.push(ajoutes);
            } else {
                libres = true;
                r.suites.extend(ajoutes.map(|j| j..j + 1));
            }
        }
        r.exacte = !libres && passages == 1;
        // Le dernier mot se tape encore tant que rien ne le suit.
        let en_cours = saisie.chars().last().is_some_and(char::is_alphanumeric);
        if let Some(dernier) = r.termes.last_mut().filter(|t| en_cours && t.mot.chars().count() > 1) {
            dernier.debut = true;
        }
        r
    }

    pub fn vide(&self) -> bool {
        self.termes.is_empty()
    }

    fn citer(&self, suite: Range<usize>) -> String {
        let mots: Vec<&str> = self.termes[suite.clone()].iter().map(|t| t.mot.as_str()).collect();
        let etoile = if self.termes[suite].last().is_some_and(|t| t.debut) { " *" } else { "" };
        format!("\"{}\"{etoile}", mots.join(" "))
    }

    /// Tous les mots, dans l'ordre, sans rien entre eux.
    pub fn fts_phrase(&self) -> String {
        self.citer(0..self.termes.len())
    }

    /// Les mots proches les uns des autres ; `None` si la phrase dit déjà tout.
    pub fn fts_proches(&self) -> Option<String> {
        if self.exacte || self.suites.len() < 2 {
            return None;
        }
        let suites: Vec<String> = self.suites.iter().map(|s| self.citer(s.clone())).collect();
        Some(format!("NEAR({}, {ECART})", suites.join(" ")))
    }

    /// N'importe quel mot : pour classer, quand rien de plus précis ne va.
    pub fn fts_un_mot(&self) -> String {
        (0..self.suites.len()).map(|i| self.citer(self.suites[i].clone())).collect::<Vec<_>>().join(" OR ")
    }

    pub fn fts_tous(&self) -> String {
        (0..self.suites.len()).map(|i| self.citer(self.suites[i].clone())).collect::<Vec<_>>().join(" AND ")
    }
}

/// Un endroit du texte qui répond : octets de chaque morceau trouvé.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endroit {
    pub morceaux: Vec<Range<usize>>,
}

impl Endroit {
    pub fn etendue(&self) -> Range<usize> {
        let fin = self.morceaux.iter().map(|m| m.end).max().unwrap_or(0);
        self.morceaux.first().map_or(0, |m| m.start)..fin
    }
}

/// Ce qu'une requête trouve dans un texte.
#[derive(Debug, Default)]
pub struct Trouve {
    pub nombre: usize,
    /// Le plus serré ; à égalité, le premier.
    pub meilleur: Option<Endroit>,
    /// La phrase entière y est, mot à mot.
    pub phrase: bool,
}

/// Positions des mots de la fenêtre courante. Un même mot peut satisfaire
/// plusieurs termes, par exemple « glace gla » en cours de frappe.
struct Mot {
    termes: u16,
    ou: Range<usize>,
}

/// Dernière occurrence d'une des suites demandées, dans l'ordre du texte.
struct Suite {
    rang: usize,
    longueur: usize,
    ou: Range<usize>,
}

/// Cherche en une passe. Garder au plus les seize derniers mots suffit
/// pour reconnaître toute phrase, même avec des termes répétés.
pub fn chercher(texte: &str, requete: &Requete, ecart: Option<usize>) -> Trouve {
    let mut trouve = Trouve::default();
    if requete.vide() {
        return trouve;
    }
    let termes = &requete.termes;
    if termes.len() == 1 {
        parcourir(texte, |mot, ou| {
            if termes[0].va(mot) {
                if !trouve.phrase {
                    trouve.meilleur = Some(Endroit { morceaux: vec![ou] });
                    trouve.phrase = true;
                }
                trouve.nombre += 1;
            }
            true
        });
        return trouve;
    }

    const { assert!(MOTS_MAX <= u16::BITS as usize) };
    let mut fenetre = std::collections::VecDeque::with_capacity(termes.len());
    let mut dernieres: Vec<Option<Suite>> = requete.suites.iter().map(|_| None).collect();
    let mut serre = usize::MAX;
    let mut rang = 0;
    let mut examiner = |mots: &std::collections::VecDeque<Mot>| {
        let debut = rang;
        rang += 1;
        let correspond = |suite: Range<usize>| {
            mots.len() >= suite.len() && suite.enumerate().all(|(i, t)| mots[i].termes & (1 << t) != 0)
        };
        // La première phrase remplace les éventuels résultats de proximité.
        if correspond(0..termes.len()) {
            if !trouve.phrase {
                let ou = mots[0].ou.start..mots[termes.len() - 1].ou.end;
                trouve = Trouve { nombre: 0, meilleur: Some(Endroit { morceaux: vec![ou] }), phrase: true };
            }
            trouve.nombre += 1;
        } else if !trouve.phrase && !requete.exacte && dernieres.len() >= 2 {
            // À début égal, les suites sont traitées dans l'ordre de la requête.
            for (i, suite) in requete.suites.iter().enumerate() {
                if !correspond(suite.clone()) {
                    continue;
                }
                let ou = mots[0].ou.start..mots[suite.len() - 1].ou.end;
                dernieres[i] = Some(Suite { rang: debut, longueur: suite.len(), ou });
                if dernieres.iter().any(Option::is_none) {
                    continue;
                }
                let premiere = dernieres.iter().flatten().min_by_key(|p| p.rang).unwrap();
                let distance = debut.saturating_sub(premiere.rang + premiere.longueur);
                if ecart.is_some_and(|max| distance > max) {
                    continue;
                }
                trouve.nombre += 1;
                if distance < serre {
                    serre = distance;
                    let mut choisies: Vec<_> = dernieres.iter().flatten().collect();
                    choisies.sort_by_key(|p| p.rang);
                    let mut morceaux: Vec<_> = choisies.iter().map(|p| p.ou.clone()).collect();
                    morceaux.dedup();
                    trouve.meilleur = Some(Endroit { morceaux });
                }
                dernieres.fill_with(|| None);
            }
        }
    };
    parcourir(texte, |mot, ou| {
        let mut masque = 0;
        for (i, terme) in termes.iter().enumerate() {
            if terme.mot.as_bytes().first() == mot.as_bytes().first() && terme.va(mot) {
                masque |= 1 << i;
            }
        }
        fenetre.push_back(Mot { termes: masque, ou });
        if fenetre.len() == termes.len() {
            examiner(&fenetre);
            fenetre.pop_front();
        }
        true
    });
    // Les dernières suites courtes peuvent encore compléter une proximité.
    while !fenetre.is_empty() && !requete.exacte {
        examiner(&fenetre);
        fenetre.pop_front();
    }
    trouve
}

/// Morceaux d'un extrait : le texte, et s'il répond à la recherche.
pub type Morceaux = Vec<(String, bool)>;

const EXTRAIT: usize = 180;

/// ~180 caractères autour de l'endroit trouvé, coupés aux mots.
pub fn extrait(texte: &str, endroit: &Endroit) -> Morceaux {
    let ou = endroit.etendue();
    let reste = EXTRAIT.saturating_sub(texte[ou.clone()].chars().count());
    // Un tiers avant, deux tiers après ; ce qui manque d'un côté va à l'autre.
    let avant_max = reculer(texte, ou.start, reste);
    let apres_max = avancer(texte, ou.end, reste);
    let (libre_avant, libre_apres) = (texte[avant_max..ou.start].chars().count(), texte[ou.end..apres_max].chars().count());
    let avant = (reste / 3).max(reste.saturating_sub(libre_apres)).min(libre_avant);
    let apres = (reste - avant).min(libre_apres);
    let debut = couper_avant(texte, reculer(texte, ou.start, avant), ou.start);
    let fin = couper_apres(texte, avancer(texte, ou.end, apres), ou.end);

    let mut morceaux: Morceaux = Vec::new();
    let mut ici = debut;
    for m in &endroit.morceaux {
        if m.start < ici {
            continue;
        }
        if m.start > ici {
            morceaux.push((texte[ici..m.start].to_owned(), false));
        }
        morceaux.push((texte[m.clone()].to_owned(), true));
        ici = m.end;
    }
    if fin > ici {
        morceaux.push((texte[ici..fin].to_owned(), false));
    }
    if debut > 0 {
        match morceaux.first_mut() {
            Some((t, false)) => t.insert_str(0, "… "),
            _ => morceaux.insert(0, ("… ".into(), false)),
        }
    }
    if fin < texte.len() {
        match morceaux.last_mut() {
            Some((t, false)) => t.push_str(" …"),
            _ => morceaux.push((" …".into(), false)),
        }
    }
    morceaux
}

fn reculer(texte: &str, de: usize, caracteres: usize) -> usize {
    texte[..de].char_indices().rev().take(caracteres).last().map_or(de, |(i, _)| i)
}

fn avancer(texte: &str, de: usize, caracteres: usize) -> usize {
    texte[de..].char_indices().nth(caracteres).map_or(texte.len(), |(i, _)| de + i)
}

/// Début de mot à partir de `i`, sans dépasser `max`.
fn couper_avant(texte: &str, i: usize, max: usize) -> usize {
    if i == 0 || texte[..i].ends_with(char::is_whitespace) {
        return i;
    }
    texte[i..max].char_indices().find(|(_, c)| c.is_whitespace()).map_or(max, |(j, c)| i + j + c.len_utf8())
}

fn couper_apres(texte: &str, i: usize, min: usize) -> usize {
    if i == texte.len() || texte[i..].starts_with(char::is_whitespace) {
        return texte[min..i].trim_end().len() + min;
    }
    texte[min..i].rfind(char::is_whitespace).map_or(min, |j| min + texte[min..min + j].trim_end().len())
}

/// 8 à 14 mots autour de l'endroit : ce que le lecteur PDF cherchera.
pub fn citation(texte: &str, endroit: &Endroit) -> String {
    let ou = endroit.etendue();
    // Le mot entier, ponctuation comprise.
    let debut = texte[..ou.start].rfind(char::is_whitespace).map_or(0, |i| i + texte[i..].chars().next().map_or(1, char::len_utf8));
    let fin = texte[ou.end..].find(char::is_whitespace).map_or(texte.len(), |i| ou.end + i);
    let coeur: Vec<&str> = texte[debut..fin].split_whitespace().take(14).collect();
    let voulus = 12usize.max(coeur.len()).min(14);
    let avant: Vec<&str> = texte[..debut].split_whitespace().rev().take(voulus - coeur.len()).collect();
    let apres: Vec<&str> = texte[fin..].split_whitespace().take(voulus - coeur.len()).collect();
    let manque = voulus - coeur.len();
    let pris_apres = apres.len().min(manque.div_ceil(2).max(manque.saturating_sub(avant.len())));
    let pris_avant = avant.len().min(manque - pris_apres);
    let mut mots: Vec<&str> = avant[..pris_avant].iter().rev().copied().collect();
    mots.extend(coeur);
    mots.extend(&apres[..pris_apres]);
    mots.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seuls(saisie: &str) -> Vec<String> {
        Requete::lire(saisie).termes.into_iter().map(|t| if t.debut { t.mot + "*" } else { t.mot }).collect()
    }

    #[test]
    fn plie_casse_accents_et_ligatures() {
        assert_eq!(plier("L’Été à Kårsa : Sørensen, œuvre, m², CO₂, ﬁrn, 0,23 e\u{301}te"), "l ete a karsa sorensen oeuvre m2 co2 firn 0 23 ete");
        assert_eq!(plier("—;« »…\u{301}"), "");
        assert_eq!(plier("氷河 Ελλάδα"), "氷河 ελλαδα");
    }

    #[test]
    fn les_positions_tombent_sur_les_mots() {
        let texte = "Été—Sørensen, l’eau.";
        let mut vus = Vec::new();
        parcourir(texte, |mot, ou| {
            vus.push((mot.to_owned(), texte[ou].to_owned()));
            true
        });
        let attendu = [("ete", "Été"), ("sorensen", "Sørensen"), ("l", "l"), ("eau", "eau")];
        assert_eq!(vus, attendu.map(|(a, b)| (a.to_owned(), b.to_owned())));
    }

    #[test]
    fn le_dernier_mot_se_tape_encore() {
        assert_eq!(seuls("surface alb"), ["surface", "alb*"]);
        assert_eq!(seuls("surface albedo "), ["surface", "albedo"]);
        assert_eq!(seuls("\"surface albedo\""), ["surface", "albedo"]);
        assert_eq!(seuls("a"), ["a"]);
    }

    #[test]
    fn une_saisie_hostile_ne_laisse_que_des_mots() {
        for saisie in ["\"", "\"\"", "*", "-", "OR", "a OR b", "NEAR(", "corps:x", "^a", "a\"b'c", "();--", "\0", "(((", "a* b*", "{x y}:z", "«»"] {
            let r = Requete::lire(saisie);
            for t in &r.termes {
                assert!(t.mot.chars().all(char::is_alphanumeric), "{saisie:?} → {t:?}");
            }
        }
        assert_eq!(Requete::lire(&"mot ".repeat(500)).termes.len(), MOTS_MAX);
    }

    #[test]
    fn phrase_puis_mots_proches() {
        let texte = "The albedo of the surface fell. Surface albedo rose. Surface and much later its albedo.";
        let r = Requete::lire("surface albedo ");
        assert_eq!(r.fts_phrase(), "\"surface albedo\"");
        assert_eq!(r.fts_proches().unwrap(), "NEAR(\"surface\" \"albedo\", 12)");
        let t = chercher(texte, &r, Some(ECART));
        assert!(t.phrase);
        assert_eq!((t.nombre, &texte[t.meilleur.unwrap().etendue()]), (1, "Surface albedo"));

        let t = chercher("The albedo of the surface fell.", &r, Some(ECART));
        assert!(!t.phrase);
        assert_eq!((t.nombre, t.meilleur.unwrap().morceaux.len()), (1, 2));
        let loin = format!("albedo {} surface", "x ".repeat(13));
        assert_eq!(chercher(&loin, &r, Some(ECART)).nombre, 0);
        assert_eq!(chercher(&loin, &r, None).nombre, 1);
        assert_eq!(chercher("albedo of the surface", &Requete::lire("\"surface albedo\""), None).nombre, 0);
        let mixte = Requete::lire("\"surface albedo\" fel");
        assert_eq!(mixte.fts_proches().unwrap(), "NEAR(\"surface albedo\" \"fel\" *, 12)");
        assert_eq!(chercher("Surface albedo then fell", &mixte, Some(ECART)).nombre, 1);
    }

    #[test]
    fn traite_les_chevauchements_et_les_suites_en_fin_de_texte() {
        let r = Requete::lire("été été ");
        let t = chercher("Été été été", &r, None);
        assert_eq!(t.nombre, 2);
        assert_eq!(t.meilleur.unwrap().etendue(), 0.."Été été".len());
        let r = Requete::lire("\"surface albedo\" firn");
        let t = chercher("surface albedo du firn", &r, Some(1));
        assert_eq!(t.meilleur.unwrap().morceaux, [0..14, 18..22]);
        let t = chercher("surface albedo du firn puis surface albedo firn", &r, Some(1));
        assert!(t.phrase);
        assert_eq!(t.nombre, 1);
        assert_eq!(chercher(&"été ".repeat(3000), &Requete::lire(&"été ".repeat(16)), None).nombre, 2985);
    }

    #[test]
    fn extrait_coupe_aux_mots() {
        let texte = format!("{} albédo de surface {}", "avant ".repeat(60).trim(), "après ".repeat(60).trim());
        let t = chercher(&texte, &Requete::lire("albedo surface "), Some(ECART));
        let parts = extrait(&texte, &t.meilleur.unwrap());
        let marques: Vec<&str> = parts.iter().filter(|p| p.1).map(|p| p.0.as_str()).collect();
        assert_eq!(marques, ["albédo", "surface"]);
        let tout: String = parts.iter().map(|p| p.0.as_str()).collect();
        assert!(tout.starts_with("… avant ") && tout.ends_with("après …"), "{tout}");
        let n = tout.chars().count();
        assert!((160..=186).contains(&n), "{n} caractères");
        let court = extrait("albédo", &chercher("albédo", &Requete::lire("alb"), None).meilleur.unwrap());
        assert_eq!(court, [("albédo".to_owned(), true)]);
    }

    #[test]
    fn citation_de_8_a_14_mots() {
        let texte = "un deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze (seize), dix-sept dix-huit";
        for mot in ["un ", "neuf ", "seize ", "huit "] {
            let t = chercher(texte, &Requete::lire(mot), None);
            let c = citation(texte, &t.meilleur.unwrap());
            let n = c.split_whitespace().count();
            assert!((8..=14).contains(&n), "{mot}: {c}");
            assert!(texte.contains(&c), "{c}");
        }
        assert_eq!(citation("deux mots", &chercher("deux mots", &Requete::lire("mots"), None).meilleur.unwrap()), "deux mots");
    }
}
