//! Ce que dit une réponse qui échoue quand l'agent ne l'explique pas : dossier
//! disparu, programme absent, sorti en route ou muet. Les mêmes mots pour tous
//! les agents. La première ligne se lit sous la réponse ; ce que le programme a
//! écrit en sortant suit, replié (`ChatErrorRow`).

use crate::claude_permissions::sans_ansi;
use atelier_store::context_projection::redact_text;
use std::collections::VecDeque;
use std::io::ErrorKind;
use std::process::ExitStatus;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::watch;

/// Le dossier où l'agent travaille. Lancé dans un dossier disparu, un programme
/// passe pour introuvable : c'est le projet qui a bougé.
pub async fn working_dir(project_root: &str) -> Result<String, String> {
    if project_root.is_empty() {
        return Ok(std::env::var("HOME").unwrap_or_else(|_| "/tmp".into()));
    }
    match tokio::fs::metadata(project_root).await {
        Ok(meta) if meta.is_dir() => Ok(project_root.to_string()),
        Err(error) if error.kind() != ErrorKind::NotFound => {
            Err(format!("Le dossier du projet est inaccessible : {project_root}\n{error}"))
        }
        _ => Err(format!("Le dossier du projet est introuvable : {project_root}")),
    }
}

pub fn not_installed(agent: &str) -> String {
    format!("{agent} est introuvable sur cette machine. Installe-le, puis choisis « Revérifier » dans Réglages, Environnement.")
}

pub fn not_started(agent: &str, error: &std::io::Error) -> String {
    if error.kind() == ErrorKind::NotFound {
        not_installed(agent)
    } else {
        format!("{agent} n'a pas pu démarrer : {error}")
    }
}

pub fn exited(agent: &str, status: Option<ExitStatus>, last_words: &str) -> String {
    let how = status.map(describe_status).unwrap_or_default();
    let detail = if last_words.is_empty() { String::new() } else { format!("\n{last_words}") };
    format!("{agent} s'est arrêté avant d'avoir fini{how}.{detail}")
}

/// Aucun signe de vie : Atelier a coupé.
pub fn silent(agent: &str, idle: Duration) -> String {
    format!("{agent} n'a donné aucun signe de vie pendant {}, Atelier a arrêté sa réponse.", crate::turn_idle::describe(idle))
}

/// Une seule demande est restée sans réponse ; l'agent, lui, vit peut-être.
pub fn no_reply(agent: &str, method: &str) -> String {
    format!("{agent} n'a pas répondu à temps ({method}).")
}

/// L'agent dit avoir réussi, sans rien avoir écrit.
pub fn empty(agent: &str) -> String {
    format!("{agent} n'a rien répondu. Renvoie ton message, ou commence un autre chat si cela se répète.")
}

pub fn unknown_protocol(agent: &str, version: u64) -> String {
    format!("{agent} parle une version du protocole qu'Atelier ne connaît pas ({version}). Mets les deux à jour, puis renvoie ton message.")
}

pub fn no_images(agent: &str) -> String {
    format!("{agent} ne lit pas les images dans cette version. Mets-le à jour ou retire l'image.")
}

fn describe_status(status: ExitStatus) -> String {
    #[cfg(unix)]
    if let Some(signal) = std::os::unix::process::ExitStatusExt::signal(&status) {
        return format!(" (signal {signal})");
    }
    match status.code() {
        Some(code) if code != 0 => format!(" (code {code})"),
        _ => String::new(),
    }
}

/// Ce qu'un programme écrit sur sa sortie d'erreur juste avant de sortir. Le
/// reste de cette sortie, bavarde, ne concerne pas l'échec et ne se garde pas.
#[derive(Clone)]
pub struct LastWords {
    lines: Arc<Mutex<VecDeque<(Instant, String)>>>,
    speaking: watch::Receiver<()>,
}

impl LastWords {
    const RECENT: Duration = Duration::from_secs(5);
    const LINES: usize = 12;
    const LINE_CHARS: usize = 300;
    const LINE_BYTES: usize = 4096;

    /// Écoute jusqu'au bout : un programme dont personne ne lit la sortie
    /// d'erreur finit bloqué, ou tué d'y avoir écrit. `on_line` voit tout passer.
    pub fn of(mut stderr: impl AsyncRead + Unpin + Send + 'static, on_line: impl Fn(&str) + Send + 'static) -> Self {
        let (end, speaking) = watch::channel(());
        let words = Self { lines: Arc::default(), speaking };
        let lines = Arc::clone(&words.lines);
        tokio::spawn(async move {
            let _end = end;
            let hear = move |line: &[u8]| {
                let line = sans_ansi(&String::from_utf8_lossy(line));
                let line = line.trim_end();
                if line.is_empty() {
                    return;
                }
                on_line(line);
                let mut lines = lines.lock().unwrap_or_else(|e| e.into_inner());
                if lines.len() == Self::LINES {
                    lines.pop_front();
                }
                lines.push_back((Instant::now(), redact_text(line).chars().take(Self::LINE_CHARS).collect()));
            };
            let (mut chunk, mut line) = ([0; 4096], Vec::new());
            loop {
                let read = stderr.read(&mut chunk).await.unwrap_or(0);
                for &byte in &chunk[..read] {
                    // Une barre de progression se réécrit sans jamais aller à la ligne.
                    if byte == b'\n' || byte == b'\r' {
                        hear(&line);
                        line.clear();
                    } else if line.len() < Self::LINE_BYTES {
                        line.push(byte);
                    }
                }
                if read == 0 {
                    return hear(&line);
                }
            }
        });
        words
    }

    /// À lire une fois le programme sorti. Un enfant qu'il laisse derrière lui
    /// peut garder sa sortie ouverte : on ne l'attend pas.
    pub async fn read(&self) -> String {
        let mut speaking = self.speaking.clone();
        let _ = tokio::time::timeout(Duration::from_millis(300), speaking.changed()).await;
        let lines = self.lines.lock().unwrap_or_else(|e| e.into_inner());
        let recent = lines.iter().filter(|(at, _)| at.elapsed() < Self::RECENT);
        recent.map(|(_, line)| line.as_str()).collect::<Vec<_>>().join("\n")
    }
}
