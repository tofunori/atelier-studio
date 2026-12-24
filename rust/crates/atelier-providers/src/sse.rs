//! Lecture d'un flux SSE.

/// Ce que portent les lignes `data:` complètes. Le réseau coupe n'importe où,
/// même au milieu d'une lettre accentuée : la ligne inachevée attend sa suite
/// dans `rest`.
pub(crate) fn data_lines(rest: &mut Vec<u8>, piece: &[u8]) -> Vec<String> {
    rest.extend_from_slice(piece);
    let Some(end) = rest.iter().rposition(|byte| *byte == b'\n') else {
        return Vec::new();
    };
    let lines: Vec<u8> = rest.drain(..=end).collect();
    String::from_utf8_lossy(&lines)
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .map(|data| data.trim().to_string())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn un_flux_coupe_n_importe_ou_rend_les_memes_lignes() {
        let flux = "event: a\ndata: {\"t\":\"été\"}\n\n: battement\ndata:névé\r\n\ndata: inachevé";
        for size in [1, 2, 7, flux.len()] {
            let mut rest = Vec::new();
            let lines: Vec<String> = flux.as_bytes().chunks(size).flat_map(|piece| data_lines(&mut rest, piece)).collect();
            assert_eq!(lines, ["{\"t\":\"été\"}", "névé"], "{size}");
            assert_eq!(rest, "data: inachevé".as_bytes());
        }
    }
}
