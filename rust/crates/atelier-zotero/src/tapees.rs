//! Les références tapées dans un texte, « (Solberg et Nakamura 2022, 104) » ou
//! « Solberg et al. (2022) », et l'entrée de la liste de références que chacune
//! désigne. On clique dessus sans relire ce choix : au moindre doute, rien.

use crate::champs::doi_nu;
use crate::citees::PARTICULES;
use crate::mots::{self, plier};
use std::ops::Range;

/// Une référence tapée ; les places sont en octets dans son texte.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tapee<'a> {
    /// Ses noms, dans l'ordre. Le premier peut traîner le mot d'avant
    /// (« Selon Solberg ») : la liste de références en décide.
    noms: Vec<Range<usize>>,
    et_al: bool,
    /// « 2022 », « 2022a ».
    pub annee: &'a str,
    /// La page qu'elle cite, celle de la revue : « 104 ».
    pub page: Option<&'a str>,
    /// Une année de plus pour les mêmes noms n'a que son année à montrer.
    suite: bool,
    corps: Range<usize>,
}

impl Tapee<'_> {
    pub fn ou(&self) -> Range<usize> {
        self.corps.clone()
    }

    /// Sans liste de références, ce qu'elle peut vouloir dire à
    /// [`crate::citees`], et où cela commence : « Selon Solberg 2022 », puis
    /// « Solberg 2022 ».
    pub fn dites(&self, texte: &str) -> Vec<(String, Range<usize>)> {
        let Some(bout) = self.noms.last().map(|n| n.end) else { return Vec::new() };
        let mut dites = Vec::new();
        for ou in &self.noms {
            let mots = mots_de(&texte[ou.clone()]);
            for mot in nus(&mots) {
                let de = ou.start + mots[mot].1.start;
                let autres = if self.et_al { " et al." } else { "" };
                dites.push((format!("{}{autres} {}", &texte[de..bout], self.annee), if self.suite { self.corps.clone() } else { de..self.corps.end }));
            }
        }
        dites
    }
}

/// Ce que la liste de références dit d'une référence tapée.
#[derive(Debug)]
pub enum Designe<'l> {
    /// L'entrée, et la référence sans le mot d'avant.
    Entree(&'l Entree, Range<usize>),
    /// Plusieurs entrées possibles.
    Doute,
    Absente,
}

/// Un mot (un nom composé en est un) ou un signe.
struct Jeton<'a> {
    mot: &'a str,
    ou: Range<usize>,
}

impl Jeton<'_> {
    fn annee(&self) -> bool {
        let chiffres = self.mot.trim_end_matches(|c: char| c.is_ascii_lowercase());
        chiffres.len() == 4 && self.mot.len() <= 5 && chiffres.bytes().all(|o| o.is_ascii_digit()) && (chiffres.starts_with("19") || chiffres.starts_with("20"))
    }

    fn lie(&self) -> bool {
        matches!(self.mot, "et" | "and" | "&" | "und" | "y")
    }

    /// « Solberg », « l’Environnement », mais pas « neige ».
    fn majuscule(&self) -> bool {
        self.mot.rsplit(['’', '\'']).next().and_then(|m| m.chars().next()).is_some_and(char::is_uppercase)
    }

    fn initiale(&self) -> bool {
        self.mot.chars().count() == 1 && self.majuscule()
    }

    fn particule(&self) -> bool {
        PARTICULES.contains(&self.mot) || matches!(self.mot, "des" | "of")
    }
}

fn jetons(texte: &str) -> Vec<Jeton<'_>> {
    let dedans = |c: char| c.is_alphanumeric() || matches!(c, '\u{300}'..='\u{36f}');
    let joint = |c: char| matches!(c, '-' | '\u{2010}' | '\u{2011}' | '’' | '\'' | '\u{ad}');
    let mut suite: Vec<Jeton> = Vec::new();
    let mut signes = texte.char_indices().peekable();
    while let Some((debut, c)) = signes.next() {
        if c.is_whitespace() {
            continue;
        }
        let mut fin = debut + c.len_utf8();
        if dedans(c) {
            while let Some(&(ici, c)) = signes.peek() {
                let suit = texte[ici + c.len_utf8()..].chars().next();
                if !dedans(c) && !(joint(c) && suit.is_some_and(dedans)) {
                    break;
                }
                fin = ici + c.len_utf8();
                signes.next();
            }
        }
        suite.push(Jeton { mot: &texte[debut..fin], ou: debut..fin });
    }
    suite
}

/// Ce que d'autres écrivent après « et » pour « et al. ».
const AUTRES: [&str; 9] = ["al", "coll", "collab", "collaborateurs", "collaboratrices", "collègues", "colleagues", "coworkers", "co-workers"];

/// Les noms qui finissent juste avant le jeton `fin`, et s'il y en a d'autres.
fn noms_avant(j: &[Jeton], fin: usize) -> (Vec<Range<usize>>, bool) {
    let mut i = fin;
    let mot = |i: usize| i.checked_sub(1).map(|i| &j[i]);
    let signe = |i: usize, s: &str| mot(i).is_some_and(|t| t.mot == s);
    let mut et_al = false;
    let point = usize::from(signe(i, "."));
    if mot(i - point.min(i)).is_some_and(|t| AUTRES.contains(&t.mot)) {
        let k = i - point - 1;
        let k = k - usize::from(mot(k).is_some_and(|t| matches!(t.mot, "ses" | "leurs" | "his" | "her" | "their")));
        if mot(k).is_some_and(Jeton::lie) {
            et_al = true;
            i = k - 1;
            i -= usize::from(signe(i, ","));
        }
    }
    let mut noms = Vec::new();
    loop {
        // Un nom, de sa fin à son début.
        let (bout, mut plein) = (i, false);
        while let Some(t) = mot(i) {
            // « A. Solberg », « Solberg, A. »
            let abrege = t.mot == "." && mot(i - 1).is_some_and(Jeton::initiale);
            // « RGI 7.0 Consortium »
            let chiffre = |t: &Jeton| t.mot.bytes().all(|o| o.is_ascii_digit()) && !t.annee();
            let nombre = plein && (chiffre(t) || (t.mot == "." && mot(i - 1).is_some_and(chiffre) && chiffre(&j[i])));
            if !abrege && !nombre && !t.majuscule() && !t.particule() {
                break;
            }
            plein |= t.majuscule() && !t.initiale();
            i -= 1;
        }
        if !plein {
            break;
        }
        noms.push(j[i].ou.start..j[bout - 1].ou.end);
        // « A, B, et C » ; « A & B »
        let mut k = i;
        k -= usize::from(mot(k).is_some_and(Jeton::lie));
        k -= usize::from(signe(k, ","));
        if k == i {
            break;
        }
        i = k;
    }
    noms.reverse();
    (noms, et_al)
}

/// La page après l'année : « , 104 », « , p. 104-106 », « : 104 ». Rend le
/// jeton qui la suit.
fn page_apres<'a>(j: &[Jeton<'a>], mut i: usize) -> Option<(&'a str, usize)> {
    if !matches!(j.get(i)?.mot, "," | ":") {
        return None;
    }
    i += 1;
    if matches!(j.get(i)?.mot, "p" | "pp" | "page" | "pages") {
        i += 1;
        i += usize::from(j.get(i)?.mot == ".");
    }
    let dite = j.get(i).filter(|t| !t.annee())?.mot;
    let page = dite.split(|c: char| !c.is_ascii_alphanumeric()).next()?;
    if page.len() > 6 || !page.bytes().any(|o| o.is_ascii_digit()) {
        return None;
    }
    i += 1;
    if matches!(j.get(i).map(|t| t.mot), Some("–" | "-" | "—")) && j.get(i + 1).is_some_and(|t| t.mot.starts_with(|c: char| c.is_ascii_digit())) {
        i += 2;
    }
    // « Solberg 2004, 104 glaciers » ne cite pas de page.
    matches!(j.get(i).map(|t| t.mot), Some(")" | ";" | "]")).then_some((page, i))
}

/// Les références d'un texte, dans l'ordre. Un groupe en donne autant qu'il
/// nomme d'ouvrages.
pub fn lire(texte: &str) -> Vec<Tapee<'_>> {
    let j = jetons(texte);
    let mut suite: Vec<Tapee> = Vec::new();
    // Le jeton qui suit la dernière référence lue.
    let mut apres = usize::MAX;
    let mut i = 0;
    while i < j.len() {
        let ici = i;
        i += 1;
        if !j[ici].annee() || (matches!(j.get(i).map(|t| t.mot), Some("–" | "—")) && j.get(i + 1).is_some_and(Jeton::annee)) {
            continue;
        }
        let ouvre = ici > 0 && matches!(j[ici - 1].mot, "(" | "[");
        // « Solberg 2019, 2022 » : les mêmes noms encore.
        let encore = apres < ici && ici - apres <= 2 && j[apres..ici].iter().all(|t| t.mot == "," || t.lie());
        let (noms, et_al) = match suite.last() {
            Some(avant) if encore => (avant.noms.clone(), avant.et_al),
            _ => {
                let bout = ici - usize::from(ouvre);
                noms_avant(&j, bout - usize::from(bout > 0 && j[bout - 1].mot == ","))
            }
        };
        if noms.is_empty() {
            continue;
        }
        let (page, reste) = page_apres(&j, i).map_or((None, i), |(page, reste)| (Some(page), reste));
        let ferme = ouvre && !encore && matches!(j.get(reste).map(|t| t.mot), Some(")" | "]"));
        let debut = if encore { j[ici].ou.start } else { noms[0].start };
        let fin = j[if ferme { reste } else { reste - 1 }].ou.end;
        suite.push(Tapee { noms, et_al, annee: j[ici].mot, page, suite: encore, corps: debut..fin });
        (apres, i) = (reste, reste);
        // « 2020a, b »
        while let (Some(v), Some(l)) = (j.get(i), j.get(i + 1)) {
            let avant = suite.last().expect("une référence vient d'être lue");
            let lettre = l.mot.len() == 1 && l.mot.bytes().all(|o| o.is_ascii_lowercase()) && avant.annee.len() == 5;
            if !lettre || !(v.mot == "," || v.lie()) || l.mot <= &avant.annee[4..] {
                break;
            }
            // L'année d'une lettre seule n'est écrite nulle part : la lettre
            // la porte, et `annee_de` la recompose.
            let nouvelle = Tapee { annee: l.mot, page: None, suite: true, corps: l.ou.clone(), ..avant.clone() };
            suite.push(nouvelle);
            i += 2;
            apres = i;
            if j.get(i).is_none_or(|t| t.mot != ",") {
                break;
            }
        }
    }
    suite
}

/// Une lettre seule reprend l'année de la référence d'avant.
fn annee_de(suite: &[Tapee], k: usize) -> String {
    let annee = suite[k].annee;
    if annee.len() > 1 {
        return annee.to_owned();
    }
    let avant = suite[..k].iter().rev().find(|t| t.annee.len() > 1).map_or("", |t| &t.annee[..4]);
    format!("{avant}{annee}")
}

/// Un mot plié, et où il est.
type Mot = (String, Range<usize>);

fn mots_de(texte: &str) -> Vec<Mot> {
    let mut suite = Vec::new();
    mots::parcourir(texte, |mot, ou| {
        suite.push((mot.to_owned(), ou));
        true
    });
    suite
}

/// Les rangs des mots qui font un nom : sans initiales ni particules.
fn nus(mots: &[Mot]) -> Vec<usize> {
    let entiers: Vec<usize> = (0..mots.len()).filter(|&i| mots[i].0.chars().count() > 1).collect();
    let nus: Vec<usize> = entiers.iter().copied().filter(|&i| !PARTICULES.contains(&mots[i].0.as_str())).collect();
    if nus.is_empty() { entiers } else { nus }
}

/// Le rang, dans `long`, du mot où commence `court`, s'il le finit.
fn finit(long: &[Mot], court: &[Mot]) -> Option<usize> {
    let (l, c) = (nus(long), nus(court));
    let de = l.len().checked_sub(c.len())?;
    let memes = !c.is_empty() && l[de..].iter().zip(&c).all(|(&a, &b)| long[a].0 == court[b].0);
    memes.then(|| {
        // « van den Broeke » : la particule en est, si la liste l'écrit.
        let (mut a, mut b) = (l[de], c[0]);
        while a > 0 && b > 0 && long[a - 1].0 == court[b - 1].0 {
            (a, b) = (a - 1, b - 1);
        }
        a
    })
}

/// Une entrée de la liste de références.
#[derive(Debug)]
pub struct Entree {
    /// Sa place parmi les paragraphes ou les entrées donnés.
    pub rang: usize,
    /// L'entrée, ses auteurs écrits en entier.
    pub texte: String,
    imprimee: String,
    pub doi: String,
    annee: String,
    /// Ses auteurs tels qu'ils se suivent ; un prénom écrit en entier après le
    /// premier nom y compte aussi.
    auteurs: Vec<Vec<Mot>>,
    nombre: usize,
    et_al: bool,
    /// Celle du prénom du premier.
    initiale: Option<char>,
}

const TIRETS: [char; 4] = ['—', '–', '_', '-'];
/// Au-delà, ce n'est plus la tête d'une entrée.
const TETE_MAX: usize = 1200;
const ENTREE_MIN: usize = 30;

impl Entree {
    /// `avant` : la tête de l'entrée d'avant, que « ——— » reprend.
    fn lire(texte: &str, avant: &str) -> Option<(Self, String)> {
        let texte = texte.trim();
        // « [12] Solberg » ; « 12. Solberg »
        let nu = texte.trim_start_matches(['[', '(']).trim_start_matches(|c: char| c.is_ascii_digit()).trim_start_matches([']', ')', '.', '\t', ' ']);
        let texte = if nu.len() < texte.len() && !nu.is_empty() { nu } else { texte };
        if texte.len() < ENTREE_MIN {
            return None;
        }
        let j = jetons(texte);
        let annee = j.iter().find(|t| t.annee()).filter(|t| t.ou.start > 0 && t.ou.start < TETE_MAX)?;
        let mut tete = texte[..annee.ou.start].trim_end_matches(|c: char| c.is_whitespace() || matches!(c, '(' | '[' | '.' | ',')).to_owned();
        let sans = tete.trim_start_matches(TIRETS);
        if tete.len() - sans.len() >= 3 || tete.starts_with('—') {
            let sans = sans.trim_start_matches(['.', ' ']);
            tete = if sans.is_empty() { avant.to_owned() } else { format!("{}{sans}", premier_de(avant)) };
        }
        if !tete.contains(char::is_alphabetic) {
            return None;
        }
        let et_al = noms_autres(&tete);
        let mut auteurs: Vec<Vec<Mot>> = Vec::new();
        let (mut initiale, mut inities) = (None, false);
        let coupee = tete.replace(" et ", ",").replace(" and ", ",").replace(['&', ';'], ",").replace(",et ", ",").replace(",and ", ",");
        for part in coupee.split(',') {
            let part = part.trim();
            let mots = mots_de(part);
            let vide = |m: &Mot| m.0 == "al" || m.0 == "eds" || m.0 == "ed" || m.0 == "dir";
            if mots.iter().all(vide) {
                continue;
            }
            // « A. K. », « AK » : l'initiale du nom d'avant.
            let court = part.split_whitespace().all(|m| m.trim_matches('.').chars().filter(|c| c.is_alphabetic()).all(char::is_uppercase) && m.chars().filter(|c| c.is_alphabetic()).count() <= 3);
            if court && !auteurs.is_empty() {
                inities = true;
                if auteurs.len() == 1 && initiale.is_none() {
                    initiale = mots[0].0.chars().next();
                }
                continue;
            }
            if auteurs.len() == 1 && initiale.is_none() && !inities {
                initiale = mots[0].0.chars().next();
            }
            // « Solberg A » : l'initiale collée au nom.
            let colle = part.split_whitespace().next_back().filter(|m| part.contains(' ') && m.chars().all(char::is_uppercase) && m.chars().count() <= 3);
            if let Some(i) = colle.filter(|_| auteurs.is_empty()) {
                (initiale, inities) = (i.chars().next().map(|c| c.to_ascii_lowercase()), true);
            }
            let gardes = mots.len() - usize::from(colle.is_some() && mots.len() > 1);
            auteurs.push(mots.into_iter().take(gardes).collect());
        }
        let premier = auteurs.first()?;
        if premier.is_empty() {
            return None;
        }
        // Sans initiales, le deuxième morceau est le prénom du premier.
        let nombre = if inities || auteurs.len() == 1 { auteurs.len() } else { auteurs.len() - 1 };
        let doi = texte.split_whitespace().map(doi_nu).find(|d| !d.is_empty()).unwrap_or_default();
        let entree = Self { rang: 0, texte: format!("{tete}. {}", &texte[annee.ou.start..]), imprimee: texte.to_owned(), doi, annee: annee.mot.to_owned(), auteurs, nombre, et_al, initiale };
        Some((entree, tete))
    }

    fn meme(&self, autre: &Self) -> bool {
        if self.doi.is_empty() || autre.doi.is_empty() { plier(&self.texte) == plier(&autre.texte) } else { self.doi.eq_ignore_ascii_case(&autre.doi) }
    }
}

/// « Solberg, Astrid » dans la tête de l'entrée d'avant, pour « ———, et Nakamura ».
fn premier_de(tete: &str) -> String {
    tete.split(',').take(2).collect::<Vec<_>>().join(",")
}

fn noms_autres(tete: &str) -> bool {
    let mots = plier(tete);
    mots.ends_with(" et al") || mots.contains(" et al ") || tete.contains('…')
}

/// La liste de références d'un document.
#[derive(Debug, Default)]
pub struct Liste {
    entrees: Vec<Entree>,
    /// La lettre de « 2020a » n'est pas dans ces entrées.
    sans_lettre: bool,
}

const TITRES: [&str; 17] = [
    "references", "reference list", "references cited", "references citees", "references bibliographiques", "liste de references",
    "liste des references", "liste des references bibliographiques", "bibliographie", "bibliography", "literature cited", "works cited",
    "ouvrages cites", "sources citees", "sources", "bibliographie generale", "references et bibliographie",
];

fn est_titre(texte: &str) -> bool {
    if texte.len() > 80 {
        return false;
    }
    let plie = plier(texte);
    let nu = plie.split(' ').skip_while(|m| m.bytes().all(|o| o.is_ascii_digit())).collect::<Vec<_>>().join(" ");
    TITRES.contains(&nu.as_str())
}

impl Liste {
    /// Les paragraphes d'un document, chacun avec son niveau de titre. Une
    /// section de références finit au titre suivant de même rang.
    pub fn du_document<'t>(paragraphes: impl IntoIterator<Item = (&'t str, Option<u8>)>) -> Self {
        let mut suite = Self::default();
        // Le niveau de la section où l'on est ; 9 : son titre n'en a pas.
        let mut section: Option<u8> = None;
        let mut avant = String::new();
        for (rang, (texte, niveau)) in paragraphes.into_iter().enumerate() {
            if est_titre(texte) {
                (section, avant) = (Some(niveau.unwrap_or(9)), String::new());
            } else if section.is_some_and(|s| niveau.is_some_and(|n| n <= s)) {
                section = None;
            } else if section.is_some() && niveau.is_none() {
                suite.ajouter(rang, texte, &mut avant);
            }
        }
        suite
    }

    /// Les ouvrages d'une citation de Zotero, écrits comme des entrées.
    pub fn d_une_citation<'t>(ouvrages: impl IntoIterator<Item = &'t str>) -> Self {
        let mut suite = Self { sans_lettre: true, ..Self::default() };
        for (rang, texte) in ouvrages.into_iter().enumerate() {
            suite.ajouter(rang, texte, &mut String::new());
        }
        suite
    }

    fn ajouter(&mut self, rang: usize, texte: &str, avant: &mut String) {
        if let Some((entree, tete)) = Entree::lire(texte, avant) {
            *avant = tete;
            self.entrees.push(Entree { rang, ..entree });
        }
    }

    pub fn vide(&self) -> bool {
        self.entrees.is_empty()
    }

    /// Ce paragraphe est une entrée de la liste, pas une phrase du texte.
    pub fn contient(&self, texte: &str) -> bool {
        let texte = texte.trim();
        self.entrees.iter().any(|e| texte.ends_with(e.imprimee.as_str()))
    }

    /// Ce que désigne la référence `k` d'un texte. « Selon Solberg » ne
    /// souligne que « Solberg ».
    pub fn trouver(&self, texte: &str, suite: &[Tapee], k: usize) -> Designe<'_> {
        let dite = &suite[k];
        let annee = annee_de(suite, k);
        let noms: Vec<Vec<Mot>> = dite.noms.iter().map(|ou| mots_de(&texte[ou.clone()])).collect();
        for i in 0..noms.len() {
            match self.une(&noms[i..], dite.et_al, &annee) {
                Ok(Some((entree, mot))) => {
                    let de = if dite.suite { dite.corps.start } else { dite.noms[i].start + noms[i][mot].1.start };
                    return Designe::Entree(entree, de..dite.corps.end);
                }
                Ok(None) => {}
                Err(()) => return Designe::Doute,
            }
        }
        Designe::Absente
    }

    /// La seule entrée de ces noms et de cette année, et le mot du premier nom
    /// où il commence. Erreur : elles sont plusieurs.
    fn une(&self, noms: &[Vec<Mot>], et_al: bool, annee: &str) -> Result<Option<(&Entree, usize)>, ()> {
        let Some((premier, autres)) = noms.split_first() else { return Ok(None) };
        let mut proches: Vec<(&Entree, usize)> = self
            .entrees
            .iter()
            .filter(|e| (e.annee == annee || (self.sans_lettre && annee.starts_with(&e.annee))) && !(et_al && e.nombre < 2 && !e.et_al))
            .filter_map(|e| Some((e, finit(premier, &e.auteurs[0])?)))
            .filter(|(e, _)| {
                // Les autres noms sont là, dans l'ordre ; une liste coupée par
                // « et al. » peut ne pas les dire.
                let mut reste = e.auteurs[1..].iter();
                autres.iter().all(|nom| reste.any(|a| finit(a, nom).is_some())) || (e.et_al && autres.len() >= e.nombre)
            })
            .collect();
        let seule = |l: &[(&'_ Entree, usize)]| l.iter().all(|(e, _)| e.meme(l[0].0));
        // Le même ouvrage dans deux listes n'est pas un doute.
        for tri in 0..3 {
            if proches.is_empty() || seule(&proches) {
                break;
            }
            let gardees: Vec<(&Entree, usize)> = proches
                .iter()
                .copied()
                .filter(|(e, mot)| match tri {
                    // Le nom le plus long l'emporte : « Van Berg » avant « Berg ».
                    0 => *mot == proches.iter().map(|p| p.1).min().unwrap_or(0),
                    1 if et_al => e.et_al || e.nombre > noms.len().max(2),
                    1 => !e.et_al && e.nombre == noms.len(),
                    // « Z. Zhang » et « C. Zhang »
                    _ => mot.checked_sub(1).is_some_and(|m| premier[m].0.chars().count() == 1 && premier[m].0.chars().next() == e.initiale),
                })
                .collect();
            if !gardees.is_empty() {
                proches = gardees;
            }
        }
        if proches.is_empty() || seule(&proches) { Ok(proches.first().copied()) } else { Err(()) }
    }
}

/// Mots dont le point ne finit pas une phrase.
const ABREGES: [&str; 26] = [
    "al", "cf", "p", "pp", "ex", "fig", "figs", "éq", "eq", "vol", "no", "st", "ste", "m", "mme", "dr", "vs", "env", "ca", "approx", "sect", "chap", "tab", "e.g", "i.e", "resp",
];

/// La phrase de `texte` où est l'octet `ici`.
pub fn phrase(texte: &str, ici: usize) -> Range<usize> {
    let ouvre = |s: &str| s.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '«' | '“' | '"' | '(' | '[')).chars().next().is_some_and(|c| c.is_uppercase() || c.is_ascii_digit());
    let coupe = |fin: usize, c: char| {
        let reste = &texte[fin..];
        let apres = reste.trim_start_matches(['»', '”', '"', ')', ' ', '\u{a0}', '\u{202f}']);
        let mot = texte[..fin - c.len_utf8()].rsplit(|c: char| c.is_whitespace() || matches!(c, '(' | '[' | '’' | '\'')).next().unwrap_or("").to_lowercase();
        let abrege = c == '.' && ((mot.chars().count() == 1 && mot.chars().all(char::is_alphabetic)) || ABREGES.contains(&mot.as_str()));
        !abrege && reste.starts_with(|c: char| c.is_whitespace() || matches!(c, '»' | '”' | '"' | ')')) && ouvre(apres)
    };
    let mut debut = 0;
    for (at, c) in texte.char_indices().filter(|(_, c)| matches!(c, '.' | '!' | '?' | '…')) {
        let fin = at + c.len_utf8();
        if !coupe(fin, c) {
            continue;
        }
        if fin > ici {
            return debut..fin;
        }
        debut = fin + (texte[fin..].len() - texte[fin..].trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '»' | '”' | '"' | ')')).len());
    }
    debut..texte.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    const LISTE: [&str; 14] = [
        "Solberg, Astrid, et Kenji Nakamura. 2022. « Mesures d’albédo au sol, trois étés sur un glacier d’exemple ». Revue d’exemple 12 (3): 95‑118. https://doi.org/10.5555/ex.2022.0042.",
        "———. 2024. « Une suite, avec les mêmes auteurs ». Revue d’exemple 14: 1‑20. https://doi.org/10.5555/ex.2024.0001.",
        "Solberg, Astrid, Kenji Nakamura, et Camille Roy. 2023. « Trois auteurs et une neige ». Revue d’exemple 13: 4‑9.",
        "Zhang, Wei, Lin Chen, et Hao Liu. 2022. « Un premier Zhang de cette année-là ». Annales inventées 3: 1‑9. https://doi.org/10.5555/zw.",
        "Zhang, Chen, Li Wang, et Bo Sun. 2022. « Un autre Zhang de la même année ». Annales inventées 3: 10‑19. https://doi.org/10.5555/zc.",
        "van den Berg, Lotte, Aart Smit, et Jan de Vries. 2004. « La glace au bord ». Annales inventées 1: 95‑110. https://doi.org/10.5555/vdb.",
        "Aubry-Test, Caroline, et Dhiraj Exemple. 2020a. « Le premier de l’année ». Annales inventées 2: 1‑8. https://doi.org/10.5555/a.",
        "Aubry-Test, Caroline, et Dhiraj Exemple. 2020b. « Le second de l’année ». Annales inventées 2: 9‑18. https://doi.org/10.5555/b.",
        "GIEC. 2021. Changement climatique 2021 : les bases inventées. Genève : Presses d’exemple.",
        "O’Neil, S. R., & Østergård, K. (2018). An invented ice record. Journal of Examples, 4(2), 11–20. https://doi.org/10.5555/oneil",
        "Mölg T, Sharp MJ (2015) Dust on an invented glacier. J Examples 9:33–41",
        "Environnement et Climat Exemple. 2013. Rapport sur la neige inventée. Ottawa : Presses d’exemple.",
        "ZNG 7.0 Consortium. 2023. Un inventaire de glaciers inventés, version 7.0. Presses d’exemple.",
        "Solberg, Astrid, Kenji Nakamura, Camille Roy, et al. 2019. « Beaucoup d’auteurs ». Revue d’exemple 9: 1‑7.",
    ];

    fn liste() -> Liste {
        let corps = [("Introduction", Some(1)), ("Un texte qui parle de 2022.", None), ("6. Références", Some(1))];
        Liste::du_document(corps.into_iter().chain(LISTE.map(|e| (e, None))).chain([("Annexe A", Some(1)), ("En 2022, Berg, Lotte a tout mesuré sur ce glacier inventé.", None)]))
    }

    /// Ce que chaque référence souligne, et le début de l'entrée trouvée.
    fn lues(texte: &str) -> Vec<(&str, String)> {
        let (liste, suite) = (liste(), lire(texte));
        (0..suite.len())
            .filter_map(|k| match liste.trouver(texte, &suite, k) {
                Designe::Entree(e, ou) => Some((&texte[ou], e.texte.split('«').nth(1).unwrap_or(&e.texte).trim().chars().take(12).collect())),
                _ => None,
            })
            .collect()
    }

    fn seules(texte: &str) -> Vec<&str> {
        lues(texte).into_iter().map(|(dit, _)| dit).collect()
    }

    #[test]
    fn un_groupe_donne_chaque_reference_a_part() {
        assert_eq!(
            lues("L’albédo baisse (voir Solberg et Nakamura 2022, 104 ; van den Berg et al. 2004, p. 97-99; GIEC 2021)."),
            [("Solberg et Nakamura 2022, 104", "Mesures d’al".into()), ("van den Berg et al. 2004, p. 97-99", "La glace au ".into()), ("GIEC 2021", "GIEC. 2021. ".into())]
        );
        let suite = lire("(Solberg et Nakamura 2022, 104 ; van den Berg et al. 2004, p. 97-99; GIEC 2021)");
        assert_eq!(suite.iter().map(|t| t.page).collect::<Vec<_>>(), [Some("104"), Some("97"), None]);
    }

    #[test]
    fn une_reference_dans_la_phrase() {
        assert_eq!(seules("Selon Solberg et Nakamura (2022), la glace fond."), ["Solberg et Nakamura (2022)"]);
        assert_eq!(seules("D’après l’étude de van den Berg et al. (2004), la glace fond."), ["van den Berg et al. (2004)"]);
        assert_eq!(seules("Dans les Alpes, Solberg, Nakamura et Roy (2023) ont vu"), ["Solberg, Nakamura et Roy (2023)"]);
        assert_eq!(seules("Solberg et ses collaborateurs (2023) ont vu ; Solberg and colleagues (2019) too."), ["Solberg et ses collaborateurs (2023)", "Solberg and colleagues (2019)"]);
        assert_eq!(seules("qu’O’Neil and Østergård [2018] found"), ["O’Neil and Østergård [2018]"]);
        assert_eq!(seules("(e.g., Mölg and Sharp, 2015; p. ex. O’Neil & Ostergard, 2018)"), ["Mölg and Sharp, 2015", "O’Neil & Ostergard, 2018"]);
        assert_eq!(seules("Environnement et Climat Exemple (2013) l’écrit."), ["Environnement et Climat Exemple (2013)"]);
        assert_eq!(seules("Les contours viennent du ZNG 7.0 Consortium (2023)."), ["ZNG 7.0 Consortium (2023)"]);
    }

    #[test]
    fn plusieurs_annees_pour_les_memes_noms() {
        assert_eq!(
            lues("(Solberg et Nakamura 2022, 2024)"),
            [("Solberg et Nakamura 2022", "Mesures d’al".into()), ("2024", "Une suite, a".into())]
        );
        assert_eq!(
            lues("Aubry-Test et Exemple (2020a, b) ; (Aubry‑Test et Exemple 2020b)"),
            [("Aubry-Test et Exemple (2020a", "Le premier d".into()), ("b", "Le second de".into()), ("Aubry‑Test et Exemple 2020b", "Le second de".into())]
        );
    }

    #[test]
    fn dans_le_doute_rien() {
        // Deux Zhang la même année, deux textes de 2020, un absent, un doute sur l'année.
        assert_eq!(seules("(Zhang et al. 2022 ; Aubry-Test et Exemple 2020 ; Tremblay 2022 ; Solberg et Nakamura 2021)"), [""; 0]);
        assert_eq!(lues("(W. Zhang et al. 2022 ; C. Zhang et al. 2022)"), [("Zhang et al. 2022", "Un premier Z".to_string()), ("Zhang et al. 2022", "Un autre Zha".into())]);
        assert_eq!(seules("(Zhang, Chen et Liu 2022)"), ["Zhang, Chen et Liu 2022"]);
        assert_eq!(seules("(GIEC et al. 2021)"), [""; 0]);
        assert_eq!(seules("En 2022, au Québec 2022, entre 2004 et 2022, Landsat 2004–2022, Solberg (2004–2022)."), [""; 0]);
        assert_eq!(seules("Solberg et Nakamura avaient 2022 mesures"), [""; 0]);
    }

    #[test]
    fn la_page_ne_prend_pas_un_nombre_du_texte() {
        assert_eq!(seules("Comme Solberg et Nakamura 2022, 104 glaciers ont fondu."), ["Solberg et Nakamura 2022"]);
        assert_eq!(lire("(Solberg 2022, fig. 3)")[0].page, None);
        assert_eq!(lire("(Solberg 2022 : 45)")[0].page, Some("45"));
    }

    #[test]
    fn la_liste_se_lit_dans_plusieurs_styles() {
        let liste = liste();
        assert_eq!(liste.entrees.len(), LISTE.len());
        let lue = |i: usize| (liste.entrees[i].nombre, liste.entrees[i].et_al, liste.entrees[i].annee.as_str());
        assert_eq!([lue(0), lue(1), lue(3), lue(9), lue(10), lue(13)], [(2, false, "2022"), (2, false, "2024"), (3, false, "2022"), (2, false, "2018"), (2, false, "2015"), (3, true, "2019")]);
        assert!(liste.contient(LISTE[4]) && !liste.contient("Selon Solberg (2022), la glace fond."));
        assert!(Liste::du_document([("Rien ici", None)]).vide());
    }

    #[test]
    fn le_meme_ouvrage_deux_fois_n_est_pas_un_doute() {
        let deux = Liste::du_document([("Références", None), (LISTE[0], None), ("Bibliography", None), (LISTE[0], None)]);
        let texte = "Solberg et Nakamura (2022)";
        assert!(matches!(deux.trouver(texte, &lire(texte), 0), Designe::Entree(..)));
    }

    #[test]
    fn un_doute_n_est_pas_une_absence() {
        let texte = "(Zhang et al. 2022 ; Tremblay 2022)";
        let (liste, suite) = (liste(), lire(texte));
        assert!(matches!(liste.trouver(texte, &suite, 0), Designe::Doute));
        assert!(matches!(liste.trouver(texte, &suite, 1), Designe::Absente));
        // Les mêmes auteurs qu'à l'entrée d'avant y sont écrits en entier.
        assert!(liste.entrees[1].texte.starts_with("Solberg, Astrid, et Kenji Nakamura. 2024. « Une suite"));
        assert!(liste.contient(LISTE[1]));
    }

    #[test]
    fn une_citation_de_zotero_ne_dit_pas_la_lettre() {
        let sans: Vec<String> = LISTE[6..8].iter().map(|e| e.replace("2020a", "2020").replace("2020b", "2020")).collect();
        let texte = "(Aubry-Test et Exemple 2020b)";
        let rang = |ouvrages: &[String]| match Liste::d_une_citation(ouvrages.iter().map(String::as_str)).trouver(texte, &lire(texte), 0) {
            Designe::Entree(e, _) => Some(e.rang),
            _ => None,
        };
        assert_eq!((rang(&sans[..1]), rang(&sans)), (Some(0), None));
    }

    #[test]
    fn sans_liste_les_noms_restent() {
        let texte = "Selon Solberg et Nakamura (2022, 104)";
        let dites: Vec<_> = lire(texte)[0].dites(texte).into_iter().map(|(dite, ou)| (dite, &texte[ou])).collect();
        assert_eq!(dites[1], ("Solberg et Nakamura 2022".to_owned(), "Solberg et Nakamura (2022, 104)"));
        assert_eq!(dites[0].0, "Selon Solberg et Nakamura 2022");
        assert_eq!(lire("(Roy et al. 2019)")[0].dites("(Roy et al. 2019)")[0].0, "Roy et al. 2019");
    }

    #[test]
    fn la_phrase_garde_ses_abreviations() {
        let texte = "Une première. Selon Solberg et al. (2022), l’écart est de 0,04 (p. ex. fig. 3). Et C. Zhang dit « non ». Fin";
        let de = |mot: &str| &texte[phrase(texte, texte.find(mot).unwrap())];
        assert_eq!(de("Solberg"), "Selon Solberg et al. (2022), l’écart est de 0,04 (p. ex. fig. 3).");
        assert_eq!(de("Zhang"), "Et C. Zhang dit « non ».");
        assert_eq!((de("Une"), de("Fin")), ("Une première.", "Fin"));
    }
}
