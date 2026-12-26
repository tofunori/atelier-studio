//! An API turn always starts at a complete JSONL boundary. Hold the same
//! advisory lock while validating and writing, never during the HTTP call.
use super::{a_envoyer, ApiChatProvider};
use serde_json::Value;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};

pub(super) struct Prepared {
    pub messages: Vec<Value>,
    pub recovered: bool,
    before: u64,
    after: u64,
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

// Count serialized bytes without allocating a second copy of the context.
struct Size(usize);

impl Write for Size {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 = self.0.saturating_add(bytes.len());
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> { Ok(()) }
}

fn append(file: &mut File, value: &Value) -> io::Result<()> {
    let mut line = serde_json::to_vec(value)?;
    line.push(b'\n');
    file.write_all(&line)?;
    file.sync_data()
}

impl ApiChatProvider {
    pub(super) fn prepare_history(
        &self,
        session: &str,
        resume: bool,
        question: Value,
        budget: usize,
    ) -> io::Result<Option<Prepared>> {
        if session.is_empty() || session.contains(['/', '\\']) {
            return Err(invalid("identifiant de session invalide"));
        }
        let path = self.history_path(session);
        std::fs::create_dir_all(&self.sessions_dir)?;
        let mut file = match OpenOptions::new().read(true).append(true).create(!resume).open(&path) {
            Ok(file) => file,
            Err(e) if resume && e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        file.lock()?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        let mut history = Vec::new();
        let mut recovered = false;
        for line in bytes.split_inclusive(|&b| b == b'\n') {
            if line.iter().all(u8::is_ascii_whitespace) {
                continue;
            }
            match serde_json::from_slice::<Value>(line) {
                Ok(v) if v["role"].is_string() && v["content"].is_string() => history.push(v),
                Err(err) if !line.ends_with(b"\n") && err.is_eof() => {
                    // A partial final record is recoverable only after retaining
                    // the exact original, even if interrupted mid-UTF-8 character.
                    let backup = path.with_extension(format!("{}.incomplete", uuid::Uuid::new_v4()));
                    atelier_store::durable::write_durable(&backup, &bytes)?;
                    file.set_len((bytes.len() - line.len()) as u64)?;
                    recovered = true;
                }
                _ => return Err(invalid("historique API illisible, fichier conservé sans modification")),
            }
        }
        let needs_newline = !recovered && !bytes.is_empty() && !bytes.ends_with(b"\n");
        drop(bytes);
        history.push(question);
        let messages = a_envoyer(&history);
        let mut size = Size(0);
        serde_json::to_writer(&mut size, &messages)?;
        if size.0 > budget {
            return Err(invalid(&format!(
                "Le contexte dépasse le budget de {budget} octets. Raccourcissez le message ou ouvrez un nouveau fil avec un résumé. L’historique est conservé."
            )));
        }
        if needs_newline {
            file.write_all(b"\n")?;
        }
        let before = file.metadata()?.len();
        append(&mut file, history.last().expect("question appended"))?;
        Ok(Some(Prepared { messages, recovered, before, after: file.metadata()?.len() }))
    }

    pub(super) fn finish_history(
        &self,
        session: &str,
        prepared: &Prepared,
        reply: Option<Value>,
    ) -> io::Result<()> {
        let mut file = OpenOptions::new().append(true).open(self.history_path(session))?;
        file.lock()?;
        if file.metadata()?.len() != prepared.after {
            return Err(invalid("historique API modifié pendant la réponse"));
        }
        match reply {
            Some(message) => append(&mut file, &message),
            None => {
                file.set_len(prepared.before)?;
                file.sync_data()
            }
        }
    }
}
