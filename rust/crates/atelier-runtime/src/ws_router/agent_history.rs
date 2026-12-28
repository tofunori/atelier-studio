//! Réponse à getAgentHistory. Les rappels d'un tour actif peuvent confirmer
//! une révision. Une ouverture sans révision reçoit toujours le transcript.
use super::{json_msg, AppState};
use crate::codex_history::{history_revision, open_codex_history, read_codex_history};
use atelier_providers::{claude_subagent_events, open_claude_subagent_history};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::io::{self, BufRead, BufReader, Read, Seek};
use std::sync::Mutex;
use std::time::SystemTime;

pub(super) async fn get(state: &AppState, msg: &Value) -> Vec<String> {
    let parent = msg["parentThreadId"].as_str().unwrap_or("");
    let child = msg["agentThreadId"].as_str().unwrap_or("").to_owned();
    let claude_session = state
        .threads()
        .lock()
        .await
        .get(parent)
        .filter(|t| t.provider == "claude")
        .map(|t| t.session_id.clone());
    let mut reply = json!({"type":"agentHistory", "parentThreadId":parent, "agentThreadId":child});
    if let Some(id) = msg["requestId"].as_str() {
        reply["requestId"] = json!(id);
    }
    let known = msg["known"].as_str().map(str::to_owned);
    // Garder aussi le calcul de révision et la sérialisation hors de Tokio.
    let result = crate::ws_dispatch::blocking(move || {
        let (format, file) = match claude_session {
            Some(session) => (
                Format::Claude,
                open_claude_subagent_history(session.as_deref(), &child)?,
            ),
            None => (Format::Codex, open_codex_history(&child)?),
        };
        let known = known.as_deref();
        let snapshot = match file {
            Some(file) => {
                let info = file.metadata()?;
                let hint = FileHint {
                    size: info.len(),
                    modified: info.modified().ok(),
                };
                read_snapshot(format, file, hint, known, &RECENT)?
            }
            None => Snapshot::from_events(vec![]),
        };
        Ok::<_, io::Error>(snapshot.reply(reply, known))
    })
    .await;
    match result {
        Ok(Ok(wire)) => vec![wire],
        // Une erreur de lecture ou de tâche ne doit pas effacer le rapport.
        _ => vec![json_msg(json!({
            "type":"error", "code":"HISTORY_UNAVAILABLE", "requestType":"getAgentHistory",
            "threadId":parent, "agentThreadId":msg["agentThreadId"], "requestId":msg.get("requestId"),
            "message":"Lecture de l’historique du sous-agent impossible.",
        }))],
    }
}

struct Snapshot {
    revision: String,
    events: Option<Vec<Value>>,
}

impl Snapshot {
    fn from_events(mut events: Vec<Value>) -> Self {
        // La mission figure déjà dans le parent. Réviser les seuls événements
        // visibles, y compris quand un outil change à longueur constante.
        events.retain(|event| event["kind"] != "user");
        Self {
            revision: history_revision(&events),
            events: Some(events),
        }
    }

    fn reply(self, mut reply: Value, known: Option<&str>) -> String {
        if known == Some(self.revision.as_str()) {
            // [] signifierait que le transcript a réellement été vidé.
            reply["unchanged"] = Value::Bool(true);
        } else if let Some(events) = self.events {
            reply["events"] = Value::Array(events);
        }
        reply["revision"] = Value::String(self.revision);
        json_msg(reply)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Format {
    Codex,
    Claude,
}

// Un changement de taille ou de date évite une lecture de vérification
// avant le décodage. Deux dates égales ne prouvent rien : seule l'empreinte
// des octets lus permet de confirmer un contenu identique.
#[derive(Clone, Copy, PartialEq, Eq)]
struct FileHint {
    size: u64,
    modified: Option<SystemTime>,
}

// Aucune copie des textes, des chemins ou des identifiants de session.
struct Stamp {
    format: Format,
    hint: FileHint,
    digest: [u8; 32],
    revision: String,
}

const LIMIT: usize = 128;
type Recent = Mutex<VecDeque<Stamp>>;
static RECENT: Recent = Mutex::new(VecDeque::new());

// Calculer l'empreinte des octets effectivement décodés pendant la lecture.
// Une seconde ouverture pourrait viser un autre fichier après un remplacement.
struct Fingerprint<R> {
    reader: R,
    hash: Sha256,
}
impl<R: Read> Read for Fingerprint<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let size = self.reader.read(buf)?;
        self.hash.update(&buf[..size]);
        Ok(size)
    }
}

fn read_snapshot(
    format: Format,
    mut reader: impl Read + Seek,
    hint: FileHint,
    known: Option<&str>,
    recent: &Recent,
) -> io::Result<Snapshot> {
    // Le verrou ne couvre aucune opération de fichier.
    if let Some(revision) = known {
        // Deux prompts différents peuvent donner le même texte visible.
        // Vérifier tous les candidats de cette révision, sans garder le verrou.
        let expected: Vec<_> = recent
            .lock()
            .map(|entries| {
                entries
                    .iter()
                    .filter(|s| s.format == format && s.hint == hint && s.revision == revision)
                    .map(|s| s.digest)
                    .collect()
            })
            .unwrap_or_default();
        if !expected.is_empty() {
            let mut hash = Sha256::new();
            io::copy(&mut reader, &mut hash)?;
            if expected.contains(&hash.finalize().into()) {
                return Ok(Snapshot {
                    revision: revision.to_owned(),
                    events: None,
                });
            }
            reader.rewind()?;
        }
    }
    let mut source = Fingerprint {
        reader,
        hash: Sha256::new(),
    };
    let events = match format {
        Format::Codex => read_codex_history(BufReader::new(&mut source).lines())?,
        Format::Claude => claude_subagent_events(&io::read_to_string(&mut source)?),
    };
    let snapshot = Snapshot::from_events(events);
    let digest = source.hash.finalize().into();
    if let Ok(mut entries) = recent.lock() {
        if let Some(index) = entries
            .iter()
            // Les copies d'un même rapport peuvent avoir des dates distinctes.
            // Leur indice de lecture doit rester disponible à toutes les deux.
            .position(|s| s.format == format && s.hint == hint && s.digest == digest)
        {
            entries.remove(index);
        } else if entries.len() == LIMIT {
            entries.pop_front();
        }
        entries.push_back(Stamp {
            format,
            hint,
            digest,
            revision: snapshot.revision.clone(),
        });
    }
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn agent_reply(msg: &Value, events: Vec<Value>) -> String {
        let mut reply = msg.clone();
        reply["type"] = json!("agentHistory");
        reply.as_object_mut().unwrap().remove("known");
        Snapshot::from_events(events).reply(reply, msg["known"].as_str())
    }

    #[test]
    fn agent_polls_confirm_only_the_exact_visible_revision() {
        let mut request = json!({"parentThreadId":"parent", "agentThreadId":"enfant"});
        let events = vec![
            json!({"kind":"user", "text":"consigne du parent"}),
            json!({"kind":"text", "text":"x".repeat(128 * 1024)}),
        ];
        let decode = |s: String| serde_json::from_str::<Value>(&s).unwrap();
        let full = decode(agent_reply(&request, events.clone()));
        assert_eq!(full["events"], json!([events[1]]));
        assert_eq!(full["type"], "agentHistory");
        assert!(full.get("unchanged").is_none());
        assert!(full.get("requestId").is_none());

        request["known"] = full["revision"].clone();
        request["requestId"] = json!("agent-4");
        let mut updated = events;
        updated[0]["text"] = json!("nouvelle consigne");
        let wire = agent_reply(&request, updated.clone());
        assert!(wire.len() < 256);
        let same = decode(wire);
        assert_eq!(
            same,
            json!({
                "type":"agentHistory", "parentThreadId":"parent", "agentThreadId":"enfant",
                "requestId":"agent-4", "revision":full["revision"], "unchanged":true,
            })
        );

        updated[1]["text"] = json!("y".repeat(128 * 1024));
        let changed = decode(agent_reply(&request, updated.clone()));
        assert_eq!(changed["events"], json!([updated[1]]));
        assert_ne!(changed["revision"], full["revision"]);
        assert_eq!(changed["requestId"], "agent-4");
        assert!(changed.get("unchanged").is_none());

        let empty = decode(agent_reply(&request, vec![]));
        assert_eq!(empty["events"], json!([]));
        assert_ne!(empty["revision"], full["revision"]);
        request["known"] = empty["revision"].clone();
        assert_eq!(decode(agent_reply(&request, vec![]))["unchanged"], true);
    }

    fn codex(message: &str) -> Vec<u8> {
        json!({"type":"event_msg","payload":{"type":"agent_message","message":message}})
            .to_string()
            .into_bytes()
    }

    fn undated(size: usize) -> FileHint {
        FileHint {
            size: size as u64,
            modified: None,
        }
    }

    #[test]
    fn a_new_date_skips_the_extra_pass_but_an_old_date_never_masks_a_rewrite() {
        use std::io::SeekFrom;
        struct Once(Cursor<Vec<u8>>);
        impl Read for Once {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                self.0.read(buf)
            }
        }
        impl Seek for Once {
            fn seek(&mut self, _: SeekFrom) -> io::Result<u64> {
                panic!("Le changement de date suffisait à écarter cette empreinte");
            }
        }
        let recent = Recent::default();
        let before = codex("nord");
        let after = codex("nuit");
        assert_eq!(before.len(), after.len());
        let mut hint = FileHint {
            size: before.len() as u64,
            modified: Some(SystemTime::UNIX_EPOCH),
        };
        let a = read_snapshot(Format::Codex, Cursor::new(&before), hint, None, &recent).unwrap();
        hint.modified = Some(SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1));
        let b = read_snapshot(
            Format::Codex,
            Once(Cursor::new(after)),
            hint,
            Some(&a.revision),
            &recent,
        )
        .unwrap();
        assert_ne!(a.revision, b.revision);
        let c = read_snapshot(
            Format::Codex,
            Cursor::new(before),
            hint,
            Some(&b.revision),
            &recent,
        )
        .unwrap();
        assert_eq!(c.events, a.events);
        assert_eq!(c.revision, a.revision);
    }

    #[test]
    fn two_copies_of_a_report_with_different_dates_keep_their_fast_path() {
        let recent = Recent::default();
        let data = codex("Même réponse");
        let load = |seconds, known: Option<&str>| {
            let hint = FileHint {
                size: data.len() as u64,
                modified: Some(SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(seconds)),
            };
            read_snapshot(Format::Codex, Cursor::new(&data), hint, known, &recent).unwrap()
        };
        let first = load(1, None);
        let copy = load(2, None);
        assert_eq!(first.events, copy.events);
        for seconds in [1, 2, 1, 2] {
            let same = load(seconds, Some(&first.revision));
            assert!(same.events.is_none(), "rapport décodé une nouvelle fois");
        }
        // Une relecture complète ne duplique pas les métadonnées.
        load(2, None);
        assert_eq!(recent.lock().unwrap().len(), 2);
    }

    #[test]
    fn identical_files_skip_decoding_but_not_equal_length_rewrites_or_other_formats() {
        let recent = Recent::default();
        let load = |format, data: &[u8], known: Option<&str>| {
            read_snapshot(
                format,
                Cursor::new(data),
                undated(data.len()),
                known,
                &recent,
            )
            .unwrap()
        };
        let a = codex("nord");
        let b = codex("ouest");
        let c = codex("nuit");
        let first = load(Format::Codex, &a, None);
        let known = Some(first.revision.as_str());
        assert_eq!(first.events.as_ref().unwrap()[0]["text"], "nord");
        assert!(load(Format::Codex, &a, known).events.is_none());
        assert!(load(Format::Claude, &a, known).events.is_some());
        assert_eq!(a.len(), c.len());
        for data in [b, c] {
            let changed = load(Format::Codex, &data, known);
            assert_ne!(changed.revision, first.revision);
            assert_eq!(changed.events.unwrap().len(), 1);
            assert!(load(Format::Codex, &data, Some(&changed.revision))
                .events
                .is_none());
        }
        let reset = load(Format::Codex, b"", known);
        assert_eq!(reset.events, Some(vec![]));
        assert_ne!(reset.revision, first.revision);
        assert_eq!(load(Format::Codex, &a, None).events, first.events);

        let claude = br#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"rapport"}]}}"#;
        let report = load(Format::Claude, claude, None);
        assert_eq!(report.events.unwrap()[0]["text"], "rapport");
        assert!(load(Format::Claude, claude, Some(&report.revision))
            .events
            .is_none());
    }

    #[test]
    fn equal_visible_revisions_can_have_distinct_sources() {
        let recent = Recent::default();
        let load = |prompt: &str, known: Option<&str>| {
            let input = format!(
                "{}\n{}",
                json!({"type":"event_msg","payload":{"type":"user_message","message":prompt}}),
                String::from_utf8(codex("Réponse")).unwrap()
            );
            let hint = undated(input.len());
            read_snapshot(Format::Codex, Cursor::new(input), hint, known, &recent).unwrap()
        };
        let first = load("abcd", None);
        let second = load("1234", None);
        assert_eq!(first.revision, second.revision);
        for prompt in ["abcd", "1234"] {
            assert!(load(prompt, Some(&first.revision)).events.is_none());
        }
    }

    #[test]
    fn interrupted_sources_never_cache_a_partial_snapshot() {
        let recent = Recent::default();
        let mut input = codex("premier");
        input.extend_from_slice(b"\n\xff");
        for format in [Format::Codex, Format::Claude] {
            assert!(read_snapshot(
                format,
                Cursor::new(&input),
                undated(input.len()),
                None,
                &recent
            )
            .is_err());
        }
        assert!(recent.lock().unwrap().is_empty());
    }

    #[test]
    fn bounded_stamps_fall_back_to_decoding_after_eviction() {
        let recent = Recent::default();
        let load = |i: usize, known: Option<&str>| {
            let data = codex(&format!("lot {i}"));
            let hint = undated(data.len());
            read_snapshot(Format::Codex, Cursor::new(data), hint, known, &recent).unwrap()
        };
        let first = load(0, None);
        for index in 1..=LIMIT {
            load(index, None);
        }
        assert_eq!(recent.lock().unwrap().len(), LIMIT);
        let reread = load(0, Some(&first.revision));
        assert_eq!(reread.events, first.events);
        assert_eq!(reread.revision, first.revision);
        assert_eq!(recent.lock().unwrap().len(), LIMIT);
    }
}
