//! Les longues réponses que l'iPhone redemande : compressées pour qui sait les
//! lire, et pas renvoyées quand rien n'a changé.

mod common;

use common::{boot, Gateway};
use serde_json::{json, Value};
use std::io::Read;

const GZIP: (&str, &str) = ("accept-encoding", "br, gzip");

fn chats(atelier: &std::path::Path, title: &str) {
    let threads: Vec<Value> = (0..40).map(|i| json!({"id": format!("{i:08x}-1111-4222-8333-444444444444"), "provider": "codex",
        "title": if i == 3 { title } else { "Pente du modèle" }, "status": "idle", "projectRoot": "", "updatedAt": "2026-12-29T14:12:33.120Z"})).collect();
    std::fs::write(atelier.join("threads.json"), json!(threads).to_string()).unwrap();
}

/// La même réponse, entière puis compressée : le même contenu, bien plus court.
async fn same_but_smaller(gateway: &Gateway, path: &str) -> Value {
    let whole = gateway.get(path, &[]).await;
    assert_eq!((whole.status().as_u16(), whole.headers().get("content-encoding")), (200, None), "{path}");
    let whole: Value = whole.json().await.unwrap();
    let small = gateway.get(path, &[GZIP]).await;
    assert_eq!((&small.headers()["content-encoding"], &small.headers()["content-type"]), (&"gzip".parse().unwrap(), &"application/json".parse().unwrap()), "{path}");
    let small = small.bytes().await.unwrap();
    let mut text = String::new();
    flate2::read::GzDecoder::new(small.as_ref()).read_to_string(&mut text).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), whole, "{path}");
    assert!(small.len() * 3 < text.len(), "{path} : {} sur {}", small.len(), text.len());
    whole
}

#[tokio::test]
async fn the_list_of_chats_is_sent_again_only_when_it_changed() {
    let tmp = tempfile::tempdir().unwrap();
    let atelier = tmp.path().join("atelier");
    std::fs::create_dir_all(&atelier).unwrap();
    chats(&atelier, "Albédo");
    let gateway = boot(tmp.path()).await;
    let list = same_but_smaller(&gateway, "/remote/v1/threads").await;
    assert_eq!(list["threads"].as_array().unwrap().len(), 40);

    let first = gateway.get("/remote/v1/threads", &[]).await;
    let etag = first.headers()["etag"].to_str().unwrap().to_owned();
    let same = gateway.get("/remote/v1/threads", &[GZIP, ("if-none-match", &etag)]).await;
    assert_eq!((same.status().as_u16(), same.headers()["etag"].to_str().unwrap()), (304, etag.as_str()));
    assert!(same.bytes().await.unwrap().is_empty());

    // Un titre, puis une réponse écrite dans un chat : la liste repart.
    chats(&atelier, "Albédo de la glace");
    let renamed = gateway.get("/remote/v1/threads", &[("if-none-match", &etag)]).await;
    assert_eq!(renamed.status(), 200);
    let etag = renamed.headers()["etag"].to_str().unwrap().to_owned();
    let journal = atelier_store::HarnessJournal::new(&atelier);
    assert!(journal.append(&json!({"kind": "text", "text": "La pente baisse.", "ts": 1_766_000_000_000i64,
        "meta": {"threadId": "00000003-1111-4222-8333-444444444444", "turnId": "t", "eventId": "e", "sequence": 1, "durable": true}})));
    let answered = gateway.get("/remote/v1/threads", &[("if-none-match", &etag)]).await;
    assert_eq!(answered.status(), 200);
    assert_eq!(answered.json::<Value>().await.unwrap()["threads"].as_array().unwrap().iter().filter(|t| t["lastSequence"] == 1).count(), 1);
    gateway.handle.shutdown().await;
}

#[tokio::test]
async fn a_long_chat_and_a_long_library_come_compressed() {
    let tmp = tempfile::tempdir().unwrap();
    let atelier = tmp.path().join("atelier");
    std::fs::create_dir_all(&atelier).unwrap();
    chats(&atelier, "Albédo");
    let id = "00000003-1111-4222-8333-444444444444";
    let journal = atelier_store::HarnessJournal::new(&atelier);
    for sequence in 1..=6 {
        assert!(journal.append(&json!({"kind": "text", "text": format!("Réponse {sequence}. ").repeat(120), "ts": 1_766_000_000_000i64 + sequence,
            "meta": {"threadId": id, "turnId": "t", "eventId": format!("e{sequence}"), "sequence": sequence, "durable": true}})));
    }
    let dir = tmp.path().join("Zotero");
    let base = atelier_zotero::essai::Base::vide(&dir);
    for i in 0..40 { base.notice("journalArticle", &format!("ARTICL{i:02}"), &[("title", "Bare ice albedo of mountain glaciers"), ("date", "2022-00-00 2022")]); }
    std::fs::write(atelier.join("integrations.json"), json!({"version": 1, "zoteroDir": dir}).to_string()).unwrap();
    let gateway = boot(tmp.path()).await;

    let history = same_but_smaller(&gateway, &format!("/remote/v1/threads/{id}/history")).await;
    assert_eq!((history["events"].as_array().unwrap().len(), &history["complete"], &history["snapshotRequired"]), (6, &json!(true), &json!(false)));
    let library = same_but_smaller(&gateway, "/remote/v1/zotero").await;
    assert_eq!(library["items"].as_array().unwrap().len(), 40);

    // Une réponse courte ne gagne rien à être compressée.
    let end = format!("/remote/v1/threads/{id}/history?afterSequence=6&epoch=ancien&eventId=e6");
    let short = gateway.get(&end, &[GZIP]).await;
    assert_eq!((short.status().as_u16(), short.headers().get("content-encoding")), (200, None));
    assert_eq!(short.json::<Value>().await.unwrap()["snapshotRequired"], true);
    gateway.handle.shutdown().await;
}
