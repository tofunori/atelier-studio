//! Ce dont l'accueil de l'iPhone se sert : ce qui attend une réponse dans
//! chaque chat, renommer un chat, le changer de projet.

mod common;

use common::{boot, client, Gateway};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

fn event(thread: &str, sequence: i64, mut event: Value) -> Value {
    event["ts"] = json!(1_000 * sequence);
    event["meta"] = json!({"threadId": thread, "turnId": "t1", "eventId": format!("{thread}-{sequence}"), "sequence": sequence, "durable": true});
    event
}

async fn threads(gateway: &Gateway) -> Vec<Value> {
    gateway.get("/remote/v1/threads", &[]).await.json::<Value>().await.unwrap()["threads"].as_array().unwrap().clone()
}

async fn patch(gateway: &Gateway, thread: &str, body: Value) -> (u16, Value) {
    let response = client().patch(format!("{}/remote/v1/threads/{thread}", gateway.base)).header("host", &gateway.host)
        .header("x-atelier-device-token", &gateway.token).json(&body).send().await.unwrap();
    (response.status().as_u16(), response.json().await.unwrap())
}

#[tokio::test]
async fn the_list_says_which_chats_wait_for_an_answer() {
    let tmp = tempfile::tempdir().unwrap();
    let atelier = tmp.path().join("atelier");
    std::fs::create_dir_all(&atelier).unwrap();
    std::fs::write(atelier.join("threads.json"), json!([
        {"id": "waits", "provider": "claude", "title": "Tracer les séries", "status": "running"},
        {"id": "ready", "provider": "claude", "title": "Raccourcir le résumé", "status": "idle"},
        {"id": "stale", "provider": "codex", "title": "Coupé net", "status": "idle"},
        {"id": "helper", "provider": "claude", "title": "Relecteur", "status": "idle", "delegue": {"par": "agent"},
         "agentLink": {"parentThreadId": "ready", "createdAt": "2026-12-28T00:00:00Z", "autoDeliveryLimit": 3}},
    ]).to_string()).unwrap();
    let journal = atelier_store::HarnessJournal::new(&atelier);
    let ask = json!({"kind": "interaction", "requestId": "int-1", "interactionType": "approval", "title": "Exécution de commande",
        "detail": "python trace.py", "state": "pending"});
    for (sequence, body) in [(1, json!({"kind": "user", "text": "Trace"})), (2, json!({"kind": "tool", "name": "Read", "detail": "a.py"})), (3, ask.clone())] {
        assert!(journal.append(&event("waits", sequence, body)));
    }
    for (sequence, body) in [(1, json!({"kind": "user", "text": "Raccourcis"})), (2, json!({"kind": "text", "text": "Le résumé tient en 248 mots."})), (3, json!({"kind": "done", "ok": true}))] {
        assert!(journal.append(&event("ready", sequence, body)));
    }
    for (sequence, body) in [(1, json!({"kind": "user", "text": "Lance"})), (2, ask)] {
        assert!(journal.append(&event("stale", sequence, body)));
    }
    let gateway = boot(tmp.path()).await;

    let list = threads(&gateway).await;
    let of = |id: &str| list.iter().find(|thread| thread["id"] == id).unwrap();
    assert_eq!(of("waits")["attention"]["requests"][0]["detail"], "python trace.py");
    assert_eq!(of("waits")["attention"]["step"]["name"], "Read");
    assert_eq!(of("waits")["attention"]["since"], 1_000);
    assert_eq!(of("ready")["attention"]["excerpt"], "Le résumé tient en 248 mots.");
    assert_eq!(of("ready")["attention"]["repliedAt"], 3_000);
    assert_eq!(of("stale")["attention"]["requests"], json!([]), "l'agent est parti : plus personne n'attend la réponse");
    assert_eq!((&of("helper")["parentId"], &of("ready")["parentId"]), (&json!("ready"), &Value::Null));

    assert!(journal.append(&event("waits", 4, json!({"kind": "interaction", "requestId": "int-1", "interactionType": "approval", "state": "answered"}))));
    let list = threads(&gateway).await;
    assert_eq!(list.iter().find(|thread| thread["id"] == "waits").unwrap()["attention"]["requests"], json!([]));
    gateway.handle.shutdown().await;
}

/// Un moteur qui applique les commandes et diffuse sa liste, ou les refuse.
async fn engine(gateway: &Gateway, refuse: Option<&'static str>) -> tokio::sync::mpsc::UnboundedReceiver<Value> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    gateway.handle.state.inner.lock().await.config.sidecar_base = Some(format!("http://{}", listener.local_addr().unwrap()));
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            while let Some(Ok(frame)) = ws.next().await {
                let Ok(command) = serde_json::from_str::<Value>(frame.to_text().unwrap_or_default()) else { continue };
                let id = command["threadId"].clone();
                let answer = match (command["type"].as_str(), refuse) {
                    (Some("renameThread" | "moveThread"), Some(reason)) => json!({"type": "error", "threadId": id, "message": reason}),
                    (Some("renameThread"), _) => json!({"type": "threads", "threads": [{"id": id, "title": command["title"]}]}),
                    (Some("moveThread"), _) => json!({"type": "threads", "threads": [{"id": id, "projectRoot": command["projectRoot"]}]}),
                    _ => continue,
                };
                let _ = tx.send(command);
                ws.send(Message::Text(json!({"type": "threads", "threads": []}).to_string().into())).await.unwrap();
                ws.send(Message::Text(answer.to_string().into())).await.unwrap();
            }
        }
    });
    rx
}

#[tokio::test]
async fn a_chat_is_renamed_and_moved_by_the_engine() {
    let tmp = tempfile::tempdir().unwrap();
    let project = tmp.path().join("Albedo");
    std::fs::create_dir_all(&project).unwrap();
    let gateway = boot(tmp.path()).await;
    let target = {
        let mut g = gateway.handle.state.inner.lock().await;
        g.threads.upsert(json!({"id": "chat", "provider": "claude", "title": "Avant", "status": "idle"}), false).unwrap();
        g.projects.register_project(&project, None).project_id
    };
    let mut commands = engine(&gateway, None).await;

    assert_eq!(patch(&gateway, "chat", json!({"title": "  Après \n la  relance "})).await.0, 200);
    assert_eq!(commands.recv().await.unwrap()["title"], "Après la relance");
    assert_eq!(patch(&gateway, "chat", json!({"projectId": target})).await.0, 200);
    let moved = commands.recv().await.unwrap();
    assert_eq!((&moved["type"], moved["projectRoot"].as_str().unwrap().ends_with("Albedo")), (&json!("moveThread"), true));

    assert_eq!(patch(&gateway, "chat", json!({"title": "Avant"})).await.0, 200, "rien à changer");
    assert!(commands.try_recv().is_err());
    assert_eq!(patch(&gateway, "chat", json!({"title": "   "})).await.0, 400);
    assert_eq!(patch(&gateway, "chat", json!({"projectId": "/etc"})).await.0, 404);
    assert_eq!(patch(&gateway, "inconnu", json!({"title": "x"})).await.0, 404);

    let _commands = engine(&gateway, Some("Ce chat répond encore")).await;
    let (status, body) = patch(&gateway, "chat", json!({"projectId": target})).await;
    assert_eq!((status, body["error"].as_str().unwrap_or_default()), (409, "Ce chat répond encore"), "{body}");
    gateway.handle.shutdown().await;
}
