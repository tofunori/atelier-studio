//! Les textes qui ne sont pas en UTF-8 : vieux .tex et .bib en Windows-1252
//! (Latin-1 compris), exports en UTF-16, UTF-8 abîmé par quelques octets.
//!
//! Ce qui est lu doit pouvoir se récrire à l'octet près, et ce qui est écrit
//! se relire tel quel. Sinon on refuse, sans jamais mettre « � » à la place.
use std::borrow::Cow;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TextEncoding {
    Utf8,
    /// De l'UTF-8 où des octets n'en sont pas. Chacun se montre par un signe
    /// à usage privé (U+EF80 à U+EFFF) et se récrit tel quel.
    BrokenUtf8,
    /// Toujours avec sa marque, qui ne fait pas partie du texte.
    Utf16Le,
    Utf16Be,
    Windows1252,
}

const STRAY: u32 = 0xef00;

/// 0x80 à 0x9F, seuls octets où Windows-1252 s'écarte de Latin-1. Les cinq
/// sans signe gardent leur code de contrôle, comme dans les navigateurs.
const WINDOWS_1252: [char; 32] = [
    '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž', '\u{8f}',
    '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9d}', 'ž', 'Ÿ',
];

fn windows_1252(byte: u8) -> char {
    match byte {
        0x80..=0x9f => WINDOWS_1252[usize::from(byte - 0x80)],
        _ => char::from(byte),
    }
}

fn utf16(units: &[u8], unit: fn([u8; 2]) -> u16) -> Option<String> {
    let (pairs, rest) = units.as_chunks::<2>();
    let text = char::decode_utf16(pairs.iter().map(|&pair| unit(pair))).collect::<Result<_, _>>();
    rest.is_empty().then_some(text.ok()?)
}

/// Le texte et son encodage, ou rien si ces octets ne sont pas du texte.
pub(crate) fn decode(bytes: &[u8]) -> Option<(Cow<'_, str>, TextEncoding)> {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Some((Cow::Borrowed(text), TextEncoding::Utf8));
    }
    let (text, encoding) = match bytes {
        [0xff, 0xfe, units @ ..] => (utf16(units, u16::from_le_bytes)?, TextEncoding::Utf16Le),
        [0xfe, 0xff, units @ ..] => (utf16(units, u16::from_be_bytes)?, TextEncoding::Utf16Be),
        _ => {
            let (mut text, mut valid, mut stray) = (String::with_capacity(bytes.len()), 0, 0);
            for chunk in bytes.utf8_chunks() {
                text.push_str(chunk.valid());
                text.extend(chunk.invalid().iter().filter_map(|&byte| char::from_u32(STRAY + u32::from(byte))));
                valid += chunk.valid().chars().filter(|sign| !sign.is_ascii()).count();
                stray += chunk.invalid().len();
            }
            if valid > stray {
                (text, TextEncoding::BrokenUtf8)
            } else {
                (bytes.iter().copied().map(windows_1252).collect(), TextEncoding::Windows1252)
            }
        }
    };
    let faithful = !text.contains('\0') && encoding.bytes(&text).is_ok_and(|again| again == bytes);
    faithful.then_some((Cow::Owned(text), encoding))
}

impl TextEncoding {
    fn name(self) -> &'static str {
        match self {
            Self::Utf8 | Self::BrokenUtf8 => "UTF-8",
            Self::Utf16Le | Self::Utf16Be => "UTF-16",
            Self::Windows1252 => "Windows-1252",
        }
    }

    /// Le premier signe que cet encodage n'a pas, s'il y en a un.
    fn bytes(self, text: &str) -> Result<Vec<u8>, char> {
        let mut out = Vec::with_capacity(text.len());
        match self {
            Self::Utf8 => out.extend_from_slice(text.as_bytes()),
            Self::BrokenUtf8 => {
                for sign in text.chars() {
                    match u32::from(sign).checked_sub(STRAY) {
                        Some(byte @ 0x80..=0xff) => out.push(byte as u8),
                        _ => out.extend_from_slice(sign.encode_utf8(&mut [0; 4]).as_bytes()),
                    }
                }
            }
            Self::Utf16Le => {
                out.extend([0xff, 0xfe]);
                out.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
            }
            Self::Utf16Be => {
                out.extend([0xfe, 0xff]);
                out.extend(text.encode_utf16().flat_map(u16::to_be_bytes));
            }
            Self::Windows1252 => {
                for sign in text.chars() {
                    let byte = match u32::from(sign) {
                        code @ (0..=0x7f | 0xa0..=0xff) => code as u8,
                        _ => WINDOWS_1252.iter().position(|&known| known == sign).ok_or(sign)? as u8 + 0x80,
                    };
                    out.push(byte);
                }
            }
        }
        Ok(out)
    }

    /// Les octets à enregistrer, ou ce qui empêche de garder cet encodage.
    pub(crate) fn encode(self, text: &str) -> Result<Cow<'_, [u8]>, String> {
        if self == Self::Utf8 {
            return Ok(Cow::Borrowed(text.as_bytes()));
        }
        let kept = "Rien n’a été enregistré et ton texte reste dans l’éditeur.";
        let bytes = self.bytes(text).map_err(|sign| {
            format!("Le signe « {sign} » n’existe pas dans l’encodage de ce fichier ({}). {kept}", self.name())
        })?;
        if decode(&bytes).is_none_or(|(again, _)| again != text) {
            return Err(format!("Ce texte se relirait autrement dans l’encodage de ce fichier. {kept}"));
        }
        Ok(Cow::Owned(bytes))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chaque_octet_d_un_vieux_texte_revient_a_sa_place() {
        // Un octet sur deux est une lettre : rien n'y ressemble à de l'UTF-8.
        let every: Vec<u8> = (1..=255).flat_map(|byte| [byte, b'a']).collect();
        let (text, encoding) = decode(&every).unwrap();
        assert_eq!(encoding, TextEncoding::Windows1252);
        assert!(text.contains('é') && text.contains('œ') && !text.contains('\u{fffd}'));
        assert_eq!(encoding.encode(&text).unwrap(), every);

        let broken = [b"\xc3\xa9t\xc3\xa9 ".repeat(200), every].concat();
        let (text, encoding) = decode(&broken).unwrap();
        assert_eq!(encoding, TextEncoding::BrokenUtf8);
        assert!(text.starts_with("été "));
        assert_eq!(encoding.encode(&text).unwrap(), broken);
    }

    #[test]
    fn l_utf16_se_lit_dans_les_deux_sens_et_garde_sa_marque() {
        for (bytes, encoding) in [
            (&b"\xff\xfe\xe9\0\x3d\xd8\x00\xde"[..], TextEncoding::Utf16Le),
            (b"\xfe\xff\0\xe9\xd8\x3d\xde\x00", TextEncoding::Utf16Be),
        ] {
            assert_eq!(decode(bytes), Some((Cow::Borrowed("é😀"), encoding)));
            assert_eq!(encoding.encode("é😀").unwrap(), bytes);
        }
    }

    #[test]
    fn ce_qui_n_est_pas_du_texte_est_refuse() {
        let refused: [&[u8]; 5] = [
            b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR",
            b"caf\xe9\0",
            b"\xff\xfe\xe9",             // un octet de trop
            b"\xff\xfe\x3d\xd8",         // une moitié de signe
            b"\xff\xfe\0\0\xe9\0\0\0",   // de l'UTF-32
        ];
        for bytes in refused {
            assert_eq!(decode(bytes), None, "{bytes:x?}");
        }
    }

    #[test]
    fn un_texte_que_l_encodage_changerait_n_est_pas_enregistre() {
        let old = TextEncoding::Windows1252;
        assert!(old.encode("x ≤ y").unwrap_err().contains("« ≤ »"));
        // « Ã© » donnerait les deux octets d'un « é » en UTF-8.
        assert!(old.encode("Ã©").is_err());
        // Plus aucun accent : les octets sont les mêmes partout.
        assert_eq!(old.encode("ete").unwrap(), &b"ete"[..]);
        // L'interface remplace les messages qui nomment l'UTF-8.
        for sign in ["≤", "Ã©"] {
            assert!(!old.encode(sign).unwrap_err().contains("UTF"));
        }
        // L'octet fautif corrigé, le fichier redevient de l'UTF-8 ordinaire.
        let fixed = TextEncoding::BrokenUtf8.encode("Noël ≤").unwrap();
        assert_eq!(decode(&fixed), Some((Cow::Borrowed("Noël ≤"), TextEncoding::Utf8)));
    }
}
