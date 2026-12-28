//! Texte d'un PDF rendu lisible avant l'index et les extraits : ligatures
//! défaites, mots coupés en fin de ligne recollés, espaces repliées.

use std::collections::HashSet;

/// Un cache déjà mis à plat n'a besoin ni d'une seconde chaîne ni d'un
/// parcours de décodage caractère par caractère.
pub(crate) fn nettoyer_cache(mut brut: String) -> String {
    if brut.bytes().all(|b| (b' '..=b'~').contains(&b)) && !brut.contains("  ") {
        if brut.ends_with(' ') {
            brut.pop();
        }
        if brut.starts_with(' ') {
            brut.remove(0);
        }
        brut
    } else {
        nettoyer(&brut)
    }
}

pub fn nettoyer(brut: &str) -> String {
    let mut sortie = String::with_capacity(brut.len());
    let mut composes: Option<HashSet<String>> = None;
    let octets = brut.as_bytes();
    let mut i = 0;
    let mut espace = true;
    while i < octets.len() {
        let o = octets[i];
        // Suite de caractères ordinaires, recopiée d'un bloc.
        if (0x21..0x7f).contains(&o) && o != b'-' {
            let debut = i;
            while i < octets.len() && (0x21..0x7f).contains(&octets[i]) && octets[i] != b'-' {
                i += 1;
            }
            sortie.push_str(&brut[debut..i]);
            espace = false;
            continue;
        }
        let c = brut[i..].chars().next().unwrap_or(' ');
        let suite = i + c.len_utf8();
        if matches!(c, '-' | '\u{2010}' | '\u{ad}' | '\u{2}') {
            match cesure(&brut[suite..], c) {
                Some(saut) => {
                    recoller(&mut sortie, &brut[suite + saut..], brut, &mut composes);
                    i = suite + saut;
                }
                None => {
                    // Une césure invisible en milieu de ligne ne se voit pas.
                    if c != '\u{ad}' {
                        sortie.push('-');
                        espace = false;
                    }
                    i = suite;
                }
            }
            continue;
        }
        i = suite;
        let ligature = match c {
            '\u{fb00}' => "ff",
            '\u{fb01}' => "fi",
            '\u{fb02}' => "fl",
            '\u{fb03}' => "ffi",
            '\u{fb04}' => "ffl",
            '\u{fb05}' | '\u{fb06}' => "st",
            _ => "",
        };
        if !ligature.is_empty() {
            sortie.push_str(ligature);
            espace = false;
        } else if c.is_whitespace() || c.is_control() {
            if !espace {
                sortie.push(' ');
                espace = true;
            }
        } else if !matches!(c, '\u{200b}'..='\u{200d}' | '\u{feff}') {
            sortie.push(c);
            espace = false;
        }
    }
    sortie.truncate(sortie.trim_end().len());
    sortie
}

/// Le trait finit-il une ligne ? Rend la longueur du blanc à sauter.
fn cesure(suite: &str, trait_: char) -> Option<usize> {
    let blanc = suite.find(|c: char| !c.is_whitespace()).unwrap_or(suite.len());
    let ligne = suite[..blanc].contains(['\n', '\r', '\u{c}']) || (blanc > 0 && matches!(trait_, '\u{ad}' | '\u{2}'));
    // PDFium note ses césures d'un caractère à lui, parfois sans blanc après.
    (ligne || trait_ == '\u{2}').then_some(blanc)
}

/// « refreez-⏎ing » donne « refreezing » ; « snow-⏎covered » garde son trait
/// si l'article l'écrit ailleurs ainsi, et « Sentinel-⏎2 » toujours.
fn recoller(sortie: &mut String, suite: &str, brut: &str, composes: &mut Option<HashSet<String>>) {
    let fin = suite.find(|c: char| !c.is_alphabetic()).unwrap_or(suite.len());
    let apres = &suite[..fin];
    let debut = sortie.rfind(|c: char| !c.is_alphabetic()).map_or(0, |i| i + sortie[i..].chars().next().map_or(1, char::len_utf8));
    let avant = &sortie[debut..];
    let coupe = !avant.is_empty() && apres.starts_with(char::is_lowercase);
    if !coupe {
        if !sortie.is_empty() {
            sortie.push('-');
        }
        return;
    }
    let mot = format!("{avant}-{apres}").to_lowercase();
    if composes.get_or_insert_with(|| mots_composes(brut)).contains(&mot) {
        sortie.push('-');
    }
}

/// Mots écrits avec un trait d'union au milieu d'une ligne.
fn mots_composes(brut: &str) -> HashSet<String> {
    let mut trouves = HashSet::new();
    for (i, _) in brut.match_indices('-') {
        let debut = brut[..i].rfind(|c: char| !c.is_alphabetic()).map_or(0, |j| j + brut[j..].chars().next().map_or(1, char::len_utf8));
        let fin = brut[i + 1..].find(|c: char| !c.is_alphabetic()).map_or(brut.len(), |j| i + 1 + j);
        if debut < i && fin > i + 1 {
            trouves.insert(brut[debut..fin].to_lowercase());
        }
    }
    trouves
}

#[cfg(test)]
mod tests {
    use super::nettoyer;

    #[test]
    fn le_cache_deja_nettoye_donne_le_meme_texte() {
        for texte in ["", " ", " x ", " A-B ", "x- y", "x-\ny", "deux  espaces", "Été\tﬁrn"] {
            assert_eq!(super::nettoyer_cache(texte.into()), nettoyer(texte));
        }
    }

    #[test]
    fn recolle_les_mots_coupes() {
        assert_eq!(nettoyer("la réﬂec-\ntance  du\u{a0}ﬁrn\r\n\tsec "), "la réflectance du firn sec");
        assert_eq!(nettoyer("snow-covered area, the snow-\ncovered one"), "snow-covered area, the snow-covered one");
        assert_eq!(nettoyer("Sentinel-\n2 et SNICAR-\nAD"), "Sentinel-2 et SNICAR-AD");
        assert_eq!(nettoyer("re\u{ad}\nfreezing, al\u{ad}bedo, melt\u{2}\ning, d\u{2}ry"), "refreezing, albedo, melting, dry");
        assert_eq!(nettoyer("1990 -\n2000, a - b, -5 °C"), "1990 -2000, a - b, -5 °C");
        assert_eq!(nettoyer("\u{c}\n \u{0}"), "");
    }
}
