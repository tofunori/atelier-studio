//! Ce que Zotero range différemment selon le type de notice : qui en est
//! l'auteur, d'où elle vient, quand elle a paru.

use std::borrow::Cow;

/// Champs lus dans `itemData`. Les autres ne servent nulle part.
pub const LUS: [&str; 41] = [
    "title", "caseName", "subject", "nameOfAct", "date", "issueDate", "dateDecided", "dateEnacted",
    "publicationTitle", "bookTitle", "proceedingsTitle", "websiteTitle", "blogTitle", "forumTitle",
    "encyclopediaTitle", "dictionaryTitle", "programTitle", "conferenceName", "meetingName",
    "university", "institution", "publisher", "company", "label", "studio", "network", "distributor",
    "repository", "legislativeBody", "court", "committee",
    "DOI", "abstractNote", "url", "language", "citationKey", "extra", "volume", "issue", "pages", "place",
];

/// Du plus précis au plus général : revue, livre, actes, site, puis
/// université, institution, éditeur, dépôt.
const SOURCES: [&str; 23] = [
    "publicationTitle", "bookTitle", "proceedingsTitle", "websiteTitle", "blogTitle", "forumTitle",
    "encyclopediaTitle", "dictionaryTitle", "programTitle", "conferenceName", "meetingName",
    "university", "institution", "publisher", "company", "label", "studio", "network", "distributor",
    "repository", "legislativeBody", "court", "committee",
];
const EDITEURS: [&str; 9] =
    ["publisher", "university", "institution", "company", "label", "studio", "network", "distributor", "repository"];
const TITRES: [&str; 4] = ["title", "caseName", "subject", "nameOfAct"];
const DATES: [&str; 4] = ["date", "issueDate", "dateDecided", "dateEnacted"];

/// Nom stable d'un champ lu, pour ne pas le recopier dans chaque notice.
pub fn connu(nom: &str) -> Option<&'static str> {
    LUS.iter().find(|n| **n == nom).copied()
}

pub type Champs = [(&'static str, String)];

pub fn champ<'a>(champs: &'a Champs, nom: &str) -> &'a str {
    champs.iter().find(|(n, _)| *n == nom).map_or("", |(_, v)| v.as_str())
}

fn premier<'a>(champs: &'a Champs, noms: &[&str]) -> &'a str {
    noms.iter().map(|n| champ(champs, n)).find(|v| !v.is_empty()).unwrap_or("")
}

pub fn titre(champs: &Champs) -> &str {
    premier(champs, &TITRES)
}

/// Zotero garde l'italique et les indices d'un titre en balises.
pub fn sans_balises(titre: &str) -> Cow<'_, str> {
    if !titre.contains('<') {
        return titre.into();
    }
    let (mut nu, mut reste) = (String::with_capacity(titre.len()), titre);
    while let Some(k) = reste.find('<') {
        nu.push_str(&reste[..k]);
        let balise = &reste[k + 1..];
        let nom = balise.trim_start_matches('/');
        let nom = &nom[..nom.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(nom.len())];
        // « p < 0,05 » n'en est pas une.
        reste = match balise.find('>') {
            Some(fin) if matches!(nom, "i" | "b" | "em" | "strong" | "sub" | "sup" | "span" | "sc") => &balise[fin + 1..],
            _ => {
                nu.push('<');
                balise
            }
        };
    }
    nu.push_str(reste);
    nu.into()
}

pub fn source(champs: &Champs) -> &str {
    premier(champs, &SOURCES)
}

pub fn editeur(champs: &Champs) -> &str {
    premier(champs, &EDITEURS)
}

/// L'année d'une date Zotero : « 2019-03-00 mars 2019 », « 0000-00-00 s. d. ».
/// Vide plutôt que « 0000 ».
pub fn annee(champs: &Champs) -> String {
    let date = premier(champs, &DATES);
    date.split(|c: char| !c.is_ascii_digit())
        .find(|n| n.len() == 4 && !n.starts_with('0'))
        .unwrap_or("")
        .to_owned()
}

/// DOI nu. Les types sans champ DOI le portent dans « Extra ».
pub fn doi(champs: &Champs) -> String {
    let nu = doi_nu(champ(champs, "DOI"));
    if nu.is_empty() { doi_nu(extra(champs, "doi")) } else { nu }
}

pub fn doi_nu(brut: &str) -> String {
    let brut = &sans_pourcents(brut.trim());
    // Tout ce qui précède « 10. » est une adresse ou une étiquette.
    match brut.find("10.") {
        Some(debut) if brut[debut..].contains('/') => brut[debut..].trim_end_matches(['.', ',', ' ']).to_owned(),
        _ => String::new(),
    }
}

/// Une adresse écrit « %3C » pour le « < » d'un vieux DOI.
fn sans_pourcents(brut: &str) -> Cow<'_, str> {
    if !brut.contains('%') {
        return brut.into();
    }
    let mut morceaux = brut.split('%');
    let mut clair = morceaux.next().unwrap_or_default().to_owned();
    for m in morceaux {
        let signe = m.get(..2).and_then(|code| u8::from_str_radix(code, 16).ok()).filter(u8::is_ascii_graphic);
        match signe {
            Some(signe) => clair.extend([char::from(signe)].into_iter().chain(m[2..].chars())),
            None => clair.extend(['%'].into_iter().chain(m.chars())),
        }
    }
    clair.into()
}

/// Ligne « Nom: valeur » de « Extra ».
fn extra<'a>(champs: &'a Champs, nom: &str) -> &'a str {
    champ(champs, "extra")
        .lines()
        .filter_map(|l| l.split_once(':'))
        .find(|(n, _)| n.trim().eq_ignore_ascii_case(nom))
        .map_or("", |(_, v)| v.trim())
}

/// Clé de citation : champ de Zotero, sinon celle que Better BibTeX épingle.
pub fn cle_citation(champs: &Champs) -> &str {
    let champ = champ(champs, "citationKey");
    if champ.is_empty() { extra(champs, "citation key") } else { champ }
}

/// Rôle principal d'un type (`itemTypeCreatorTypes.primaryField` de Zotero).
pub fn role_auteur(type_: &str) -> &'static str {
    match type_ {
        "artwork" => "artist",
        "audioRecording" => "performer",
        "bill" => "sponsor",
        "computerProgram" => "programmer",
        "film" | "radioBroadcast" | "tvBroadcast" | "videoRecording" => "director",
        "hearing" => "contributor",
        "interview" => "interviewee",
        "map" => "cartographer",
        "patent" => "inventor",
        "podcast" => "podcaster",
        "presentation" => "presenter",
        _ => "author",
    }
}

pub fn est_directeur(role: &str) -> bool {
    matches!(role, "editor" | "seriesEditor")
}

/// Un surlignage en page HTML, une note : le texte sans ses balises.
pub fn texte_brut(html: &str) -> String {
    let mut texte = String::with_capacity(html.len());
    let mut reste = html;
    while let Some(debut) = reste.find('<') {
        texte.push_str(&reste[..debut]);
        let Some(fin) = reste[debut..].find('>') else {
            // « p < 0,05 » : ce n'est pas une balise.
            texte.push_str(&reste[debut..]);
            reste = "";
            break;
        };
        let balise = &reste[debut + 1..debut + fin];
        if !balise.starts_with(|c: char| c.is_ascii_alphabetic() || c == '/' || c == '!') {
            texte.push('<');
            reste = &reste[debut + 1..];
            continue;
        }
        let nom = balise.trim_start_matches('/').split(|c: char| !c.is_ascii_alphanumeric()).next().unwrap_or("");
        if matches!(nom.to_ascii_lowercase().as_str(), "p" | "br" | "div" | "li" | "tr" | "blockquote" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "pre" | "ul" | "ol" | "table") {
            texte.push('\n');
        }
        reste = &reste[debut + fin + 1..];
    }
    texte.push_str(reste);
    let texte = entites(&texte);
    let lignes: Vec<String> = texte.lines().map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|l| !l.is_empty()).collect();
    lignes.join("\n")
}

fn entites(texte: &str) -> String {
    if !texte.contains('&') {
        return texte.to_owned();
    }
    let mut sortie = String::with_capacity(texte.len());
    let mut reste = texte;
    while let Some(debut) = reste.find('&') {
        sortie.push_str(&reste[..debut]);
        reste = &reste[debut..];
        let fin = reste.char_indices().take(10).find(|(_, c)| *c == ';').map(|(i, _)| i);
        let lu = fin.and_then(|fin| {
            let nom = &reste[1..fin];
            let c = match nom {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                "nbsp" => ' ',
                _ => {
                    let code = nom.strip_prefix('#')?;
                    let code = match code.strip_prefix(['x', 'X']) {
                        Some(hexa) => u32::from_str_radix(hexa, 16).ok()?,
                        None => code.parse().ok()?,
                    };
                    char::from_u32(code)?
                }
            };
            Some((c, fin))
        });
        match lu {
            Some((c, fin)) => {
                sortie.push(c);
                reste = &reste[fin + 1..];
            }
            None => {
                sortie.push('&');
                reste = &reste[1..];
            }
        }
    }
    sortie.push_str(reste);
    sortie
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn annee_jamais_0000() {
        let annee_de = |d: &str| annee(&[("date", d.to_owned())]);
        assert_eq!(annee_de("2019-03-00 mars 2019"), "2019");
        assert_eq!(annee_de("0000-00-00 s. d."), "");
        assert_eq!(annee_de("0000-00-00 vers 1987"), "1987");
        assert_eq!(annee(&[]), "");
        assert_eq!(annee(&[("issueDate", "1999-05-01 1999".into())]), "1999");
    }

    #[test]
    fn un_titre_sans_ses_balises() {
        for (brut, nu) in [
            ("Albedo of <i>bare</i> ice", "Albedo of bare ice"),
            (r#"CO<sub>2</sub> and <span style="font-variant:small-caps;">ice</span>"#, "CO2 and ice"),
            ("Trends with p < 0.05 and q > 2", "Trends with p < 0.05 and q > 2"),
            ("Une <balise inconnue> reste", "Une <balise inconnue> reste"),
        ] {
            assert_eq!(sans_balises(brut), nu);
        }
    }

    #[test]
    fn doi_sans_adresse() {
        for brut in ["10.5555/Ab.1", "https://doi.org/10.5555/Ab.1", "http://dx.doi.org/10.5555/Ab.1 ", "doi:10.5555/Ab.1.", "https://doi.org/10.5555%2FAb.1"] {
            assert_eq!(doi(&[("DOI", brut.into())]), "10.5555/Ab.1");
        }
        assert_eq!(doi_nu("https://doi.org/10.5555/0442(2001)014%3C2204:C%3E2.0.CO%3B2."), "10.5555/0442(2001)014<2204:C>2.0.CO;2");
        assert_eq!(doi(&[("extra", "Citation Key: x\nDOI: 10.5555/extra".into())]), "10.5555/extra");
        assert_eq!(doi(&[("DOI", "à paraître 10.".into())]), "");
    }

    #[test]
    fn note_en_texte() {
        assert_eq!(texte_brut("<h1>Titre</h1><p>a&nbsp;&amp; b<br/>p &lt; 0,05 &#233;</p>"), "Titre\na & b\np < 0,05 é");
        assert_eq!(texte_brut("a < b & c &inconnu; <"), "a < b & c &inconnu; <");
    }
}
