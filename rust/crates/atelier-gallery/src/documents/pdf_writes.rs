//! Le dernier POST du lecteur (keepalive) peut arriver avant les requêtes
//! ordinaires. Ne constater un numéro qu'après une écriture durable.
use serde_json::Value;
use std::{collections::VecDeque, sync::Mutex};

pub(super) const INVALID: &str = "invalid PDF reader or sequence";
pub(super) const INVALID_PATCH: &str = "invalid partial PDF annotation save";
pub(super) const STALE: &str = "a newer PDF annotation save already arrived";
pub(super) const CONFLICT: &str = "the PDF annotation changed after it was read";
const LIMIT: usize = 256;

struct Receipt {
    reader: String,
    file: String,
    sequence: u64,
}

/// Un registre par fichier de stockage. Le registre ne contient aucune
/// annotation. Il ne sert qu'aux envois concurrents de la même vue.
#[derive(Default)]
pub(crate) struct PdfWrites {
    library: Mutex<VecDeque<Receipt>>,
    project: Mutex<VecDeque<Receipt>>,
}

impl PdfWrites {
    pub(super) fn apply(
        &self,
        library: bool,
        file: &str,
        body: &Value,
        write: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let Some(order) = body.get("pdfWriter") else {
            return write(); // clients sans file d'envoi
        };
        let reader = order["reader"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 64)
            .ok_or(INVALID)?;
        let sequence = order["sequence"]
            .as_u64()
            .filter(|n| *n > 0)
            .ok_or(INVALID)?;
        if file.len() > 4096 {
            return Err(INVALID.into());
        }
        if order.get("partial").is_some_and(|v| !v.is_boolean()) {
            return Err(INVALID_PATCH.into());
        }
        let last = if library {
            &self.library
        } else {
            &self.project
        };
        // L'appelant est dans spawn_blocking. Garder l'ordre jusqu'à la fin
        // de l'écriture, y compris si deux POST entrent en même temps.
        let mut receipts = last.lock().map_err(|_| "PDF writer lock failed")?;
        let prior = receipts
            .iter()
            .position(|r| r.reader == reader && r.file == file);
        if prior.is_some_and(|i| receipts[i].sequence >= sequence) {
            return Err(STALE.into());
        }
        write()?;
        if let Some(i) = prior {
            receipts.remove(i);
        } else if receipts.len() == LIMIT {
            receipts.pop_front();
        }
        receipts.push_back(Receipt {
            reader: reader.to_owned(),
            file: file.to_owned(),
            sequence,
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_failed_write_remains_retryable_and_receipts_are_bounded() {
        let writes = PdfWrites::default();
        let order = |seq| json!({"pdfWriter":{"reader":"test", "sequence":seq}});
        let write = |path: &str, seq| writes.apply(false, path, &order(seq), || Ok(()));
        write("a", 1).unwrap();
        let err = writes.apply(false, "a", &order(2), || Err("disk full".into()));
        assert_eq!(err.unwrap_err(), "disk full");
        write("a", 2).unwrap();
        for i in 0..LIMIT {
            write(&i.to_string(), 1).unwrap();
            write("a", (i + 3) as u64).unwrap();
        }
        assert_eq!(writes.project.lock().unwrap().len(), LIMIT);
        assert_eq!(write("a", 2).unwrap_err(), STALE);
        writes.apply(true, "a", &order(1), || Ok(())).unwrap();
    }
}
