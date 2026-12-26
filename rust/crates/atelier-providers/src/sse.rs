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

/// JSON providers sometimes omit the blank line between complete events.
/// Dispatch a complete JSON object immediately, but keep incomplete values
/// across data lines until a blank line (or a mandatory end marker).
#[derive(Default)]
pub(crate) struct JsonEvents {
    rest: Vec<u8>,
    pending: Vec<u8>,
}

impl JsonEvents {
    pub(crate) fn unfinished(&self) -> bool {
        !self.pending.is_empty() || !self.rest.is_empty()
    }

    pub(crate) fn receive(&mut self, bytes: &[u8]) -> Vec<Result<Option<serde_json::Value>, ()>> {
        self.rest.extend_from_slice(bytes);
        let Some(end) = self.rest.iter().rposition(|&b| b == b'\n') else { return Vec::new() };
        let complete: Vec<u8> = self.rest.drain(..=end).collect();
        let mut events = Vec::new();
        for line in complete.split_inclusive(|&b| b == b'\n') {
            let line = &line[..line.len() - 1];
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            if line.is_empty() {
                if !self.pending.is_empty() {
                    events.push(Err(()));
                    self.pending.clear();
                }
                continue;
            }
            let Some(data) = line.strip_prefix(b"data:") else { continue };
            let data = data.trim_ascii();
            if data.is_empty() { continue; }
            if data == b"[DONE]" {
                if !self.pending.is_empty() {
                    events.push(Err(()));
                    self.pending.clear();
                }
                events.push(Ok(None));
                continue;
            }
            if !self.pending.is_empty() {
                self.pending.push(b'\n');
            }
            self.pending.extend_from_slice(data);
            match serde_json::from_slice::<serde_json::Value>(&self.pending) {
                Ok(value) if value.is_object() => events.push(Ok(Some(value))),
                Err(error) if error.is_eof() => continue,
                _ => events.push(Err(())),
            }
            self.pending.clear();
        }
        events
    }
}
