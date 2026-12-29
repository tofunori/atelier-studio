//! Ce que le Mac montre pour associer un iPhone ou un iPad : le lien à coller,
//! et le même lien en code à viser avec l'appareil photo.

use qrcodegen::{QrCode, QrCodeEcc};
use serde_json::{json, Value};

/// L'adresse n'est acceptée que si l'app iPhone saurait l'ouvrir : HTTPS, un
/// nom d'hôte, un port au besoin.
fn plausible(gateway_url: &str) -> bool {
    gateway_url.strip_prefix("https://").is_some_and(|host| {
        host.starts_with(|c: char| c.is_ascii_alphanumeric()) && host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':'))
    })
}

/// Le lien que l'app sait ouvrir (`AtelierLink.swift`).
pub fn link(gateway_url: &str, code: &str) -> String {
    let address = gateway_url.replace(':', "%3A").replace('/', "%2F");
    format!("atelier-native://pair?address={address}&code={code}")
}

/// Le dessin du code : ses carrés foncés, une ligne à la fois, dans une grille
/// de `size` de côté. La marge claire autour revient à qui le pose.
fn drawing(text: &str) -> Option<Value> {
    let code = QrCode::encode_text(text, QrCodeEcc::Medium).ok()?;
    let size = code.size();
    let mut path = String::new();
    for y in 0..size {
        let mut x = 0;
        while x < size {
            let from = x;
            while x < size && code.get_module(x, y) {
                x += 1;
            }
            if x > from {
                path.push_str(&format!("M{from} {y}h{0}v1h-{0}z", x - from));
            }
            x += 1;
        }
    }
    Some(json!({ "size": size, "path": path }))
}

/// `link` et `qr`, à joindre à la réponse d'une association qui commence.
pub fn shown(gateway_url: &str, code: &str) -> Option<(String, Value)> {
    if !plausible(gateway_url) {
        return None;
    }
    let link = link(gateway_url, code);
    let qr = drawing(&link)?;
    Some((link, qr))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Les carrés foncés que le dessin remplit.
    fn squares(qr: &Value) -> std::collections::BTreeSet<(i32, i32)> {
        let mut dark = std::collections::BTreeSet::new();
        for run in qr["path"].as_str().unwrap().split_terminator('z') {
            let (at, rest) = run[1..].split_once('h').unwrap();
            let (x, y) = at.split_once(' ').unwrap();
            let (x, y): (i32, i32) = (x.parse().unwrap(), y.parse().unwrap());
            let (width, back) = rest.split_once("v1h-").unwrap();
            assert_eq!(width, back);
            for step in 0..width.parse::<i32>().unwrap() {
                assert!(dark.insert((x + step, y)), "un carré rempli deux fois");
            }
        }
        dark
    }

    #[test]
    fn le_lien_est_celui_que_l_iphone_attend() {
        let (link, _) = shown("https://mac.exemple.ts.net:8443", "ABCD2345").unwrap();
        assert_eq!(link, "atelier-native://pair?address=https%3A%2F%2Fmac.exemple.ts.net%3A8443&code=ABCD2345");
    }

    #[test]
    fn le_dessin_remplit_exactement_les_carres_du_code() {
        let (link, qr) = shown("https://mac.exemple.ts.net:8443", "ABCD2345").unwrap();
        let code = QrCode::encode_text(&link, QrCodeEcc::Medium).unwrap();
        assert_eq!(qr["size"], code.size());
        let expected = (0..code.size())
            .flat_map(|y| (0..code.size()).map(move |x| (x, y)))
            .filter(|&(x, y)| code.get_module(x, y))
            .collect();
        assert_eq!(squares(&qr), expected);
    }

    #[test]
    fn une_adresse_douteuse_ne_donne_pas_de_code() {
        for address in ["", "http://mac.exemple.ts.net:8443", "https://", "https://:8443", "https://mac/chemin", "https://mac&code=X"] {
            assert!(shown(address, "ABCD2345").is_none(), "{address}");
        }
    }
}
