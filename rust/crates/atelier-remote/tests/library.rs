//! La bibliothèque Zotero de l'iPhone : ce qu'elle montre, l'étoile et « lu »,
//! classer, demander un PDF.

mod common;

use common::{boot, client, Gateway};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

/// Deux articles chez moi, un dans un groupe ; seul le premier a son PDF.
fn zotero(tmp: &std::path::Path) -> Vec<i64> {
    let dir = tmp.join("Zotero");
    let base = atelier_zotero::essai::Base::vide(&dir);
    let read = base.notice("journalArticle", "ARTICLE1", &[("title", "Bare ice albedo"), ("date", "2022-00-00 2022")]);
    base.auteur(read, "author", "Ingrid", "Solberg");
    base.tag(read, "albédo", false);
    base.pdf(read, "ATTACH01", "ice.pdf", None);
    std::fs::create_dir_all(dir.join("storage/ATTACH01")).unwrap();
    std::fs::write(dir.join("storage/ATTACH01/ice.pdf"), b"%PDF-1.4").unwrap();
    let bare = base.notice("journalArticle", "ARTICLE2", &[("title", "Snow grains")]);
    let away = base.notice("journalArticle", "ARTICLE3", &[("title", "Left on the server")]);
    base.pdf(away, "ATTACH03", "away.pdf", None);
    let plan = base.collection(1, "COLLPLAN", "Plan", None, &[bare]);
    base.collection(1, "COLLSTEP", "1. Lire", Some(plan), &[read]);
    std::fs::create_dir_all(tmp.join("atelier")).unwrap();
    std::fs::write(tmp.join("atelier/integrations.json"), json!({"version": 1, "zoteroDir": dir}).to_string()).unwrap();
    vec![read, bare, away]
}

async fn post(gateway: &Gateway, path: &str, body: Value) -> (u16, Value) {
    let answer = client().post(format!("{}/remote/v1/zotero/{path}", gateway.base)).header("host", &gateway.host)
        .header("x-atelier-device-token", &gateway.token).json(&body).send().await.unwrap();
    (answer.status().as_u16(), answer.json().await.unwrap_or_default())
}

async fn library(gateway: &Gateway) -> Value {
    gateway.get("/remote/v1/zotero", &[]).await.json().await.unwrap()
}

fn article<'a>(library: &'a Value, key: &str) -> &'a Value {
    library["items"].as_array().unwrap().iter().find(|item| item["key"] == key).unwrap()
}

#[tokio::test]
async fn the_library_says_what_the_mac_shows() {
    let tmp = tempfile::tempdir().unwrap();
    let ids = zotero(tmp.path());
    std::fs::write(tmp.path().join("atelier/zotero-suivi.json"), json!(["1/COLLPLAN"]).to_string()).unwrap();
    let gateway = boot(tmp.path()).await;

    let answer = gateway.get("/remote/v1/zotero", &[]).await;
    let etag = answer.headers()["etag"].to_str().unwrap().to_owned();
    let shown: Value = answer.json().await.unwrap();
    let first = article(&shown, "ARTICLE1");
    assert_eq!((&first["library"], &first["tags"], &first["hasPdf"]), (&json!(1), &json!(["albédo"]), &json!(true)));
    assert_eq!((first.get("fav"), first.get("read"), first.get("missing")), (None, None, None));
    assert_eq!(article(&shown, "ARTICLE3")["missing"], "stored");
    assert_eq!(article(&shown, "ARTICLE2").get("missing"), None);
    let named = |name: &str| shown["collections"].as_array().unwrap().iter().find(|c| c["name"] == name).unwrap().clone();
    let (plan, step) = (named("Plan"), named("1. Lire"));
    assert_eq!((&plan["key"], &plan["library"], &plan["followed"]), (&json!("COLLPLAN"), &json!(1), &json!(true)));
    assert_eq!((&step["parent"], step.get("followed")), (&plan["id"], None));
    assert_eq!(shown["libraries"][0]["group"], false);

    // Rien n'a bougé : rien ne se renvoie. Une étoile, une recherche finie : si.
    assert_eq!(gateway.get("/remote/v1/zotero", &[("if-none-match", &etag)]).await.status(), 304);
    let search = |state: &str, missed: &[i64]| std::fs::write(tmp.path().join("atelier/zotero-pdfs.json"),
        json!({"run": "r", "ids": ids, "place": "all", "state": state, "found": [], "missed": missed}).to_string()).unwrap();
    search("done", &ids[1..2]);
    let answer = gateway.get("/remote/v1/zotero", &[("if-none-match", &etag)]).await;
    assert_eq!(answer.status(), 200);
    let etag = answer.headers()["etag"].to_str().unwrap().to_owned();
    let shown: Value = answer.json().await.unwrap();
    assert_eq!((&article(&shown, "ARTICLE2")["sought"], article(&shown, "ARTICLE3").get("sought")), (&json!(true), None));
    search("done", &ids[2..]);
    assert_eq!(gateway.get("/remote/v1/zotero", &[("if-none-match", &etag)]).await.status(), 200, "autant, mais pas les mêmes");
    gateway.handle.shutdown().await;
}

#[tokio::test]
async fn a_star_and_a_reading_are_kept_where_the_mac_keeps_them() {
    let tmp = tempfile::tempdir().unwrap();
    zotero(tmp.path());
    let gateway = boot(tmp.path()).await;
    std::fs::write(tmp.path().join("atelier/zotero-favs.json"), json!(["DUMAC001"]).to_string()).unwrap();

    assert_eq!(post(&gateway, "mark/ARTICLE1", json!({"fav": true, "read": true})).await, (200, json!({"ok": true})));
    let first = article(&library(&gateway).await, "ARTICLE1").clone();
    assert_eq!((&first["fav"], &first["read"]), (&json!(true), &json!(true)));
    let kept: Value = serde_json::from_slice(&std::fs::read(tmp.path().join("atelier/zotero-favs.json")).unwrap()).unwrap();
    assert_eq!(kept, json!(["ARTICLE1", "DUMAC001"]), "les étoiles du Mac restent");
    assert_eq!(post(&gateway, "mark/ARTICLE1", json!({"fav": false})).await.0, 200);
    let first = article(&library(&gateway).await, "ARTICLE1").clone();
    assert_eq!((first.get("fav"), &first["read"]), (None, &json!(true)));

    assert_eq!(post(&gateway, "mark/ARTICLE1", json!({})).await.0, 400);
    assert_eq!(post(&gateway, "mark/..%2Fxxxx", json!({"fav": true})).await.0, 400);
    std::fs::write(tmp.path().join("atelier/zotero-favs.json"), "[\"ARTI").unwrap();
    assert_eq!(post(&gateway, "mark/ARTICLE1", json!({"fav": true})).await.0, 503);
    assert_eq!(std::fs::read(tmp.path().join("atelier/zotero-favs.json")).unwrap(), b"[\"ARTI", "un fichier illisible ne se réécrit pas");
    let anonymous = client().post(format!("{}/remote/v1/zotero/mark/ARTICLE1", gateway.base)).header("host", &gateway.host)
        .json(&json!({"fav": true})).send().await.unwrap();
    assert_eq!(anonymous.status(), 401);
    gateway.handle.shutdown().await;
}

/// Un moteur qui répond `answer` à ce qu'on demande à Zotero.
async fn engine(gateway: &Gateway, answer: Value) -> tokio::sync::mpsc::UnboundedReceiver<Value> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    gateway.handle.state.inner.lock().await.config.sidecar_base = Some(format!("http://{}", listener.local_addr().unwrap()));
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            while let Some(Ok(frame)) = ws.next().await {
                let Ok(ask) = serde_json::from_str::<Value>(frame.to_text().unwrap_or_default()) else { continue };
                if ask["requestId"].is_null() { continue; }
                // Une autre fenêtre du Mac : sa réponse n'est pas la nôtre.
                ws.send(Message::Text(json!({"type": ask["type"], "requestId": "autre", "ok": false}).to_string().into())).await.unwrap();
                let mut said = answer.clone();
                said["type"] = ask["type"].clone();
                said["requestId"] = ask["requestId"].clone();
                ws.send(Message::Text(said.to_string().into())).await.unwrap();
                let _ = tx.send(ask);
            }
        }
    });
    rx
}

#[tokio::test]
async fn zotero_files_an_article_through_the_mac() {
    let tmp = tempfile::tempdir().unwrap();
    let ids = zotero(tmp.path());
    let gateway = boot(tmp.path()).await;
    let ranged = json!({"library": 1, "item": "ARTICLE1", "collection": "COLLPLAN", "on": false});
    assert_eq!(post(&gateway, "file", ranged.clone()).await.0, 502, "Atelier fermé");

    let mut asked = engine(&gateway, json!({"ok": true, "collection": {"id": 7, "key": "COLLPLAN"}})).await;
    assert_eq!(post(&gateway, "file", ranged).await, (200, json!({"ok": true, "collection": {"id": 7, "key": "COLLPLAN"}})));
    let ask = asked.recv().await.unwrap();
    assert_eq!((&ask["type"], &ask["item"], &ask["collection"], &ask["on"]), (&json!("zoteroFile"), &json!("ARTICLE1"), &json!("COLLPLAN"), &json!(false)));
    assert_eq!(post(&gateway, "file", json!({"library": 1, "item": "ARTICLE1", "create": " Névés ", "parent": "COLLPLAN"})).await.0, 200);
    let ask = asked.recv().await.unwrap();
    assert_eq!((&ask["create"], &ask["parent"], ask.get("on")), (&json!("Névés"), &json!("COLLPLAN"), None));
    for bad in [json!({"library": 1, "item": "ARTICLE1"}), json!({"library": 1, "item": "ARTICLE1", "create": "  "}),
        json!({"library": 1, "item": "../../xx", "collection": "COLLPLAN"}), json!({"library": 1, "item": "ARTICLE1", "create": "x", "parent": "../../xx"})] {
        assert_eq!(post(&gateway, "file", bad.clone()).await.0, 400, "{bad}");
    }
    assert!(asked.try_recv().is_err(), "rien de mal formé n'arrive au Mac");

    assert_eq!(post(&gateway, "find/ARTICLE2", json!({})).await.0, 200);
    let ask = asked.recv().await.unwrap();
    assert_eq!((&ask["type"], &ask["ids"]), (&json!("zoteroPdfs"), &json!([ids[1]])));
    assert_eq!(post(&gateway, "find/NOTHERE1", json!({})).await.0, 404);
    std::fs::write(tmp.path().join("atelier/zotero-pdfs.json"), json!({"state": "running", "missed": []}).to_string()).unwrap();
    assert_eq!(post(&gateway, "find/ARTICLE2", json!({})).await.1["code"], "already_finding");
    assert!(asked.try_recv().is_err());

    for (said, code) in [("zotero-off", "zotero_off"), ("extension", "zotero_extension"), ("read-only", "zotero_read_only"), ("autre chose", "zotero_failed")] {
        let _asked = engine(&gateway, json!({"ok": false, "error": said})).await;
        let (status, refusal) = post(&gateway, "file", json!({"library": 1, "item": "ARTICLE1", "collection": "COLLPLAN", "on": true})).await;
        assert_eq!((status, refusal["code"].as_str()), (409, Some(code)), "{refusal}");
    }
    gateway.handle.shutdown().await;
}
