//! Un document lu depuis l'iPhone : passage récrit, compilation LaTeX.

mod common;

use common::{boot, client, Gateway};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

async fn post(gateway: &Gateway, path: &str, body: Value) -> (u16, Value) {
    let response = client().post(format!("{}{path}", gateway.base)).header("host", &gateway.host)
        .header("x-atelier-device-token", &gateway.token).json(&body).send().await.unwrap();
    (response.status().as_u16(), response.json().await.unwrap())
}

#[tokio::test]
async fn a_passage_is_rewritten_by_the_agent_of_the_mac() {
    let tmp = tempfile::tempdir().unwrap();
    let gateway = boot(tmp.path()).await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let tx = tx.clone();
            tokio::spawn(async move {
                let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
                while let Some(Ok(message)) = ws.next().await {
                    let Ok(value) = serde_json::from_str::<Value>(message.to_text().unwrap_or("")) else { continue };
                    if value["type"] != "reformulerConsigne" { continue }
                    let failed = value["model"] == "muet";
                    // La réponse d'une autre demande ne doit pas être prise pour la nôtre.
                    for (id, text) in [(json!("autre"), json!("Pas pour toi")), (value["requestId"].clone(), if failed { Value::Null } else { json!("La baisse est nette.") })] {
                        ws.send(Message::Text(json!({"type": "consigneReformulee", "requestId": id, "texte": text}).to_string().into())).await.unwrap();
                    }
                    let _ = tx.send(value);
                }
            });
        }
    });
    gateway.handle.state.inner.lock().await.config.sidecar_base = Some(format!("http://{address}"));

    let ask = json!({"name": "chapitre1.docx", "text": " Il est important de noter la baisse. ", "before": "Avant.", "after": "Après.", "ask": "Plus court", "provider": "claude", "model": "opus"});
    let (status, body) = post(&gateway, "/remote/v1/rephrase", ask.clone()).await;
    assert_eq!((status, &body["text"]), (200, &json!(" La baisse est nette. ")), "{body}");
    let sent = rx.recv().await.unwrap();
    assert_eq!(sent["rewrite"], json!({"mode": "passage", "custom": "Plus court"}));
    assert_eq!((&sent["texte"], &sent["description"]), (&json!("Il est important de noter la baisse."), &json!("Avant.[…]Après.")));

    let mut silent = ask.clone(); silent["model"] = json!("muet");
    let (status, body) = post(&gateway, "/remote/v1/rephrase", silent).await;
    assert_eq!((status, &body["code"]), (502, &json!("rephrase_failed")));
    let mut other = ask.clone(); other["provider"] = json!("opencode");
    assert_eq!(post(&gateway, "/remote/v1/rephrase", other).await.0, 400);
    let mut empty = ask; empty["text"] = json!("  ");
    assert_eq!(post(&gateway, "/remote/v1/rephrase", empty).await.1["code"], "missing_text");
}

#[tokio::test]
async fn a_latex_document_says_what_stops_its_compilation() {
    let tmp = tempfile::tempdir().unwrap();
    let project = tmp.path().join("These");
    std::fs::create_dir_all(project.join("chapitres")).unwrap();
    std::fs::write(project.join("main.tex"), "\\documentclass{article}\n\\begin{document}\n\\input{chapitres/un}\n\\end{document}\n").unwrap();
    std::fs::write(project.join("chapitres/un.tex"), "Les glaciers.\n\nLes \\glaciere fondent.\n").unwrap();
    let gateway = boot(tmp.path()).await;
    let (chapter, note) = {
        let mut g = gateway.handle.state.inner.lock().await;
        let id = g.projects.register_project(&project, None).project_id;
        (g.projects.register_file(&id, "chapitres/un.tex").unwrap(), g.projects.register_file(&id, "notes.md").unwrap())
    };
    let route = format!("/remote/v1/latex/{chapter}");
    let state: Value = gateway.get(&route, &[]).await.json().await.unwrap();
    assert_eq!((&state["root"]["name"], &state["pdf"], &state["compiledAt"], &state["problems"]), (&json!("main.tex"), &Value::Null, &Value::Null, &json!([])));

    std::fs::write(project.join("main.pdf"), b"%PDF-1.5").unwrap();
    common::set_mtime(&project.join("main.pdf"), -3600);
    std::fs::write(project.join("main.log"), "This is pdfTeX\n(./main.tex\n(./chapitres/un.tex\n./chapitres/un.tex:3: Undefined control sequence.\nl.3 Les \\glaciere\n                  fondent.\n").unwrap();
    let state: Value = gateway.get(&route, &[]).await.json().await.unwrap();
    assert_eq!(state["pdf"]["name"], "main.pdf");
    let age = state["compiledAt"].as_f64().unwrap() - state["pdf"]["modifiedAt"].as_f64().unwrap();
    assert!((3590.0..3700.0).contains(&age), "{state}");
    let problem = &state["problems"][0];
    assert_eq!((&problem["line"], &problem["file"]["fileId"], &problem["word"]), (&json!(3), &json!(chapter), &json!("\\glaciere")), "{state}");
    assert!(problem["text"].as_str().unwrap().contains("`\\glaciere`"), "{state}");
    assert_eq!(gateway.get(&format!("/remote/v1/latex/{note}"), &[]).await.status(), 400);
}
