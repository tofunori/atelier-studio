//! Les outils peuvent écrire des dizaines de Mo d'avertissements dans
//! .log et .blg, même quand leur sortie standard est déjà plafonnée.
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::Path,
};

const BYTES: u64 = 4 * 1024 * 1024;
const LINES: usize = 128 * 1024;

#[derive(Default)]
pub(super) struct Logs {
    pub shortened: bool,
    bytes: u64,
}

impl Logs {
    /// Priorité aux diagnostics de la dernière passe. Conserver un budget
    /// pour les bibliographies, même si le journal TeX sature le sien.
    pub(super) fn read(&mut self, path: &Path) -> Option<Vec<u8>> {
        let remaining = (2 * BYTES - self.bytes).min(BYTES);
        if remaining == 0 {
            self.shortened = true;
            return None;
        }
        if !fs::metadata(path).ok()?.is_file() {
            return None;
        }
        let mut file = File::open(path).ok()?;
        let len = file.metadata().ok()?.len();
        let offset = len.saturating_sub(remaining);
        file.seek(SeekFrom::Start(offset)).ok()?;
        let mut bytes = Vec::with_capacity(len.min(remaining) as usize);
        file.take(remaining).read_to_end(&mut bytes).ok()?;
        self.bytes += bytes.len() as u64;
        // Le décodeur reconstruit les lignes coupées par TeX. Borner aussi
        // le nombre de lignes très courtes et ignorer une première ligne
        // incomplète, qui pourrait donner un lien vers un mauvais fichier.
        let mut cut = 0;
        let mut lines = 0;
        for (index, &byte) in bytes.iter().enumerate().rev() {
            if byte == b'\n' {
                lines += 1;
                if lines > LINES {
                    cut = index + 1;
                    break;
                }
            }
        }
        if cut == 0 && offset != 0 {
            cut = bytes
                .iter()
                .position(|&b| b == b'\n')
                .map_or(bytes.len(), |i| i + 1);
        }
        if cut != 0 {
            self.shortened = true;
            bytes.drain(..cut);
        }
        Some(bytes)
    }
}

/// Le diagnostic a besoin du nombre de lignes, pas du manuscrit en mémoire.
pub(super) fn line_count(path: &Path) -> Option<u32> {
    if !path.is_file() {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let mut buf = [0; 32 * 1024];
    let mut count = 1u32;
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            return Some(count);
        }
        count = count.checked_add(buf[..n].iter().filter(|&&b| b == b'\n').count() as u32)?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn un_journal_plein_de_lignes_vides_respecte_le_budget() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("empty.log");
        fs::write(&log, vec![b'\n'; LINES * 4]).unwrap();
        let mut logs = Logs::default();
        assert_eq!(logs.read(&log).unwrap().len(), LINES);
        assert!(logs.shortened);
        assert_eq!(line_count(&log), Some((LINES * 4 + 1) as u32));
    }
}
