//! Relire un document Word depuis l'iPhone. Un seul test : le dossier de
//! l'historique vaut pour tout le processus.

mod common;

use atelier_docx::{edit_file, history, marks, new, ops, Docx, Signature};
use common::{boot, client, Gateway};
use serde_json::{json, Value};

async fn post(gateway: &Gateway, path: &str, body: Value) -> (u16, Value) {
    let response = client().post(format!("{}{path}", gateway.base)).header("host", &gateway.host)
        .header("x-atelier-device-token", &gateway.token).json(&body).send().await.unwrap();
    (response.status().as_u16(), response.json().await.unwrap())
}

fn read_text(document: &Value) -> String {
    document["paragraphs"].as_array().unwrap().iter().flat_map(|p| p["segments"].as_array().unwrap())
        .filter(|s| s["rev"] != "del").map(|s| s["text"].as_str().unwrap_or("")).collect()
}

#[tokio::test]
async fn a_word_document_is_read_reviewed_and_commented_from_the_phone() {
    let tmp = tempfile::tempdir().unwrap();
    history::set_root(tmp.path().join("historique"));
    let project = tmp.path().join("These");
    std::fs::create_dir_all(&project).unwrap();
    let path = project.join("resume.docx");
    std::fs::write(&path, new::create(new::Template::Blank).unwrap()).unwrap();
    let write = |op: Value, tracked: bool, sig: &Signature| {
        let op: ops::Op = serde_json::from_value(op).unwrap();
        edit_file(&path, None, |docx| ops::apply(docx, &op, tracked, sig)).unwrap()
    };
    let me = Signature::now("Auteur Exemple");
    let first = Docx::open(&path).unwrap().model().unwrap().paragraphs[0].id.clone();
    write(json!({"op": "insert", "paragraph": first, "at": 0, "with": "L'albédo de la glace a baissé de 12 %."}), false, &me);
    write(json!({"op": "replace", "find": "12 %", "with": "14 %"}), true, &me);
    let model = Docx::open(&path).unwrap().model().unwrap();
    marks::record(&path, &model, &me, "Claude").unwrap();

    let gateway = boot(tmp.path()).await;
    let file = {
        let mut g = gateway.handle.state.inner.lock().await;
        let id = g.projects.register_project(&project, None).project_id;
        g.projects.register_file(&id, "resume.docx").unwrap()
    };
    let route = format!("/remote/v1/word/{file}");

    let reviews: Value = gateway.get("/remote/v1/reviews", &[]).await.json().await.unwrap();
    assert_eq!(reviews["reviews"].as_array().unwrap().len(), 1, "{reviews}");
    assert_eq!((&reviews["reviews"][0]["fileId"], &reviews["reviews"][0]["agent"]), (&json!(file), &json!("Claude")));
    assert!(reviews["reviews"][0]["count"].as_u64().unwrap() >= 1);

    let document: Value = gateway.get(&route, &[]).await.json().await.unwrap();
    assert_eq!(read_text(&document), "L'albédo de la glace a baissé de 14 %.");
    let change = document["changes"][0].clone();
    assert_eq!(change["agent"], "Claude");
    let revision = document["revision"].clone();

    let (status, body) = post(&gateway, &route, json!({"revision": revision, "op": {"op": "split", "paragraph": first, "at": 3}})).await;
    assert_eq!((status, &body["code"]), (400, &json!("invalid_op")));
    let (status, _) = post(&gateway, &route, json!({"revision": "autre", "op": {"op": "accept_all"}})).await;
    assert_eq!(status, 409);

    let (status, accepted) = post(&gateway, &route, json!({"revision": revision, "op": {"op": "accept_all"}})).await;
    assert_eq!(status, 200, "{accepted}");
    assert_eq!((accepted["changes"].as_array().unwrap().len(), &accepted["canUndo"]), (0, &json!(true)));
    let reviews: Value = gateway.get("/remote/v1/reviews", &[]).await.json().await.unwrap();
    assert_eq!(reviews["reviews"], json!([]));

    let (status, undone) = post(&gateway, &format!("{route}/undo"), json!({"revision": accepted["revision"]})).await;
    assert_eq!(status, 200, "{undone}");
    assert_eq!(undone["changes"].as_array().unwrap().len(), document["changes"].as_array().unwrap().len());

    let (status, commented) = post(&gateway, &route, json!({"revision": undone["revision"],
        "op": {"op": "comment_range", "paragraph": first, "start": 2, "end": 8, "text": "Quel albédo ?"}})).await;
    assert_eq!(status, 200, "{commented}");
    assert_eq!((&commented["comments"][0]["quote"], &commented["comments"][0]["text"]), (&json!("albédo"), &json!("Quel albédo ?")));
    let (status, replied) = post(&gateway, &route, json!({"revision": commented["revision"],
        "op": {"op": "reply", "parent": commented["comments"][0]["id"], "text": "Large bande."}})).await;
    assert_eq!((status, replied["comments"].as_array().unwrap().len()), (200, 2));
    assert_eq!(replied["comments"][1]["author"], replied["me"], "la réponse est signée du nom que l'iPhone remplace par « Toi »");
    gateway.handle.shutdown().await;
}
