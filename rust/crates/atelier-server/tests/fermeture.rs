//! Un serveur remplacé (mise à jour, relance) conclut ses réponses, arrête ses
//! agents, et seulement alors le suivant commence. Tué, il laisse tout en plan :
//! c'est au suivant de le faire.
#![cfg(unix)]

use atelier_store::process;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::net::TcpStream;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::Duration;
use tungstenite::{stream::MaybeTlsStream, Message, WebSocket};

/// Le CLI Claude, sans réseau : il lance une commande hors de son groupe, comme
/// le vrai, et ne répond pas au Stop. Prévenu par un signal, il la ferme.
const CLAUDE: &str = r#"#!/bin/bash
case "$*" in *stream-json*) ;; *) exit 0;; esac
set -m
sleep 100 &
echo $$ > "$HOME/agent"
echo $! > "$HOME/commande"
trap 'kill $(cat "$HOME/commande"); exit 143' TERM
echo '{"type":"system","subtype":"init","session_id":"11111111-1111-4111-8111-111111111111"}'
echo '{"type":"assistant","message":{"id":"m","content":[{"type":"tool_use","id":"t","name":"Bash","input":{"command":"sleep 100"}}]}}'
for _ in $(seq 2000); do sleep 0.05; done
"#;

struct Serveur {
    process: Child,
    ws: WebSocket<MaybeTlsStream<TcpStream>>,
}

impl Serveur {
    /// Rend la main une fois sa ligne de démarrage écrite, comme pour l'app.
    fn lancer(maison: &Path, version: &str) -> Self {
        let mut process = Command::new(env!("CARGO_BIN_EXE_atelier-studio-server"))
            .env("HOME", maison)
            .env("ATELIER_APP_DIR", maison.join("app"))
            .env("ATELIER_CLAUDE_BIN", maison.join("claude"))
            .env("ATELIER_TOKEN", "jeton")
            .env("ATELIER_BUNDLE_HASH", version)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut ligne = String::new();
        BufReader::new(process.stdout.take().unwrap()).read_line(&mut ligne).unwrap();
        let depart: Value = serde_json::from_str(&ligne).unwrap();
        let adresse = format!("ws://127.0.0.1:{}/?token=jeton", depart["port"]);
        let (ws, _) = tungstenite::connect(adresse).unwrap();
        if let MaybeTlsStream::Plain(tcp) = ws.get_ref() {
            tcp.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        }
        Self { process, ws }
    }

    fn demander(&mut self, message: Value) {
        self.ws.send(Message::text(message.to_string())).unwrap();
    }

    fn recevoir(&mut self, attendu: impl Fn(&Value) -> bool) -> Value {
        loop {
            let recu = self.ws.read().expect("réponse du serveur");
            let recu = serde_json::from_str(recu.to_text().unwrap_or_default()).unwrap_or(Value::Null);
            if attendu(&recu) {
                return recu;
            }
        }
    }
}

impl Drop for Serveur {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

fn s_arrete(numero: &Path) -> bool {
    let pid = std::fs::read_to_string(numero).unwrap().trim().parse().unwrap();
    (0..40).any(|_| {
        std::thread::sleep(Duration::from_millis(25));
        process::read(pid).is_none()
    })
}

fn remplacer_en_pleine_reponse(tuer: bool) {
    let dossier = tempfile::tempdir().unwrap();
    let maison = dossier.path();
    let claude = maison.join("claude");
    std::fs::write(&claude, CLAUDE).unwrap();
    std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();

    let mut premier = Serveur::lancer(maison, "a");
    premier.demander(json!({"type":"send", "threadId":"fil", "provider":"claude",
        "prompt":"travaille", "clientMessageId":"m"}));
    premier.recevoir(|recu| recu["event"]["status"] == "running");
    if tuer {
        premier.process.kill().unwrap();
    }

    let mut suivant = Serveur::lancer(maison, "b");
    assert!(premier.process.try_wait().unwrap().is_some(), "le suivant n'a pas attendu");
    assert!(s_arrete(&maison.join("agent")), "l'agent continue seul");
    assert!(s_arrete(&maison.join("commande")), "sa commande continue seule");

    suivant.demander(json!({"type":"getHistory", "threadId":"fil"}));
    let recu = suivant.recevoir(|recu| recu["type"] == "history");
    let evenements = recu["events"].as_array().unwrap();
    let fin = evenements.last().unwrap();
    assert_eq!((&fin["kind"], &fin["cause"]), (&json!("error"), &json!("app_closed")), "{recu:#}");
    assert!(evenements.iter().all(|event| event["status"] != "running"), "{recu:#}");
}

#[test]
fn un_serveur_remplace_conclut_avant_de_laisser_la_place() {
    remplacer_en_pleine_reponse(false);
}

#[test]
fn apres_un_serveur_tue_le_suivant_arrete_ses_agents_et_referme_ses_reponses() {
    remplacer_en_pleine_reponse(true);
}
