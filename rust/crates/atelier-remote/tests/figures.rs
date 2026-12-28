//! Les versions d'une figure et la recherche, depuis l'iPhone.

mod common;

use common::{boot, client, Gateway};
use serde_json::{json, Value};
use std::path::Path;

fn png(marker: u8) -> Vec<u8> {
    let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
    bytes.push(marker);
    bytes.extend_from_slice(b"\0\0\0\0IEND\xaeB`\x82");
    bytes
}

async fn json_of(gateway: &Gateway, path: &str) -> Value {
    gateway.get(path, &[]).await.json().await.unwrap()
}

async fn register(gateway: &Gateway, root: &Path) -> String {
    gateway.handle.state.inner.lock().await.projects.register_project(root, None).project_id
}

#[tokio::test]
async fn a_figure_tells_its_versions_and_goes_back_to_one() {
    let tmp = tempfile::tempdir().unwrap();
    let project = tmp.path().canonicalize().unwrap().join("These");
    std::fs::create_dir_all(project.join("figures")).unwrap();
    std::fs::create_dir_all(project.join("scripts")).unwrap();
    std::fs::write(project.join("scripts/trace.py"), "print(1)").unwrap();
    let path = project.join("figures/fig3.png");
    std::fs::write(&path, png(1)).unwrap();
    std::fs::write(project.join("figures_data.json"), json!({"files": [
        {"rel": "figures/fig3.png", "ext": "png", "provenance": {"generator": "scripts/trace.py"}}]}).to_string()).unwrap();
    let gateway = boot(tmp.path()).await;
    let id = register(&gateway, &project).await;

    let listed = json_of(&gateway, &format!("/remote/v1/gallery/{id}")).await;
    let item = listed["items"].as_array().unwrap().iter().find(|item| item["name"] == "fig3.png").unwrap().clone();
    assert!(item.get("figureVersion").is_none(), "nobody looked at its history yet: {item}");
    let route = format!("/remote/v1/figure/{}", item["fileId"].as_str().unwrap());

    let first = json_of(&gateway, &route).await;
    assert_eq!((first["versions"].as_array().unwrap().len(), &first["current"]), (1, &json!(1)));
    assert_eq!(first["script"]["name"], "trace.py");
    let script = gateway.get(&format!("/remote/v1/file/{}", first["script"]["fileId"].as_str().unwrap()), &[]).await;
    assert_eq!(script.text().await.unwrap(), "print(1)");

    std::fs::write(&path, png(2)).unwrap();
    let second = json_of(&gateway, &route).await;
    assert_eq!(second["current"], 2);
    let old = second["versions"][0]["hash"].as_str().unwrap();
    let bytes = gateway.get(&format!("{route}/version/{old}"), &[]).await;
    assert_eq!(bytes.headers()["content-type"], "image/png");
    assert_eq!(bytes.bytes().await.unwrap().to_vec(), png(1));
    assert_eq!(gateway.get(&format!("{route}/version/{}", "0".repeat(64)), &[]).await.status(), 404);

    let post = |action: &str, body: Value| {
        let (url, host, token) = (format!("{}{route}/{action}", gateway.base), gateway.host.clone(), gateway.token.clone());
        async move {
            let answer = client().post(url).header("host", host).header("x-atelier-device-token", token).json(&body).send().await.unwrap();
            (answer.status().as_u16(), answer.json::<Value>().await.unwrap())
        }
    };
    let (status, noted) = post("notes", json!({"hash": old, "notes": [
        {"text": "Monte l’étiquette", "x": 0.7, "y": 0.5, "w": 0.6, "h": 0.2}, {"text": "  ", "x": 0, "y": 0}, {"text": "Ce point", "x": 0.2, "y": 0.4}]})).await;
    assert_eq!((status, &noted["versions"][0]["notes"]), (200, &json!(["Monte l’étiquette", "Ce point"])), "{noted}");
    assert_eq!(noted["versions"][1]["notes"], json!([]));
    assert_eq!(post("notes", json!({"hash": "0".repeat(64), "notes": []})).await.0, 404);

    let (status, back) = post("restore", json!({"hash": old})).await;
    assert_eq!((status, &back["current"]), (200, &json!(3)), "{back}");
    assert_eq!(std::fs::read(&path).unwrap(), png(1));
    assert_eq!(post("restore", json!({"hash": "../autre"})).await.0, 409);

    let listed = json_of(&gateway, &format!("/remote/v1/gallery/{id}")).await;
    let item = listed["items"].as_array().unwrap().iter().find(|item| item["name"] == "fig3.png").unwrap().clone();
    assert_eq!(item["figureVersion"], 3);
    gateway.handle.shutdown().await;
}

#[tokio::test]
async fn one_search_reads_the_chats_and_the_files_of_every_project() {
    let tmp = tempfile::tempdir().unwrap();
    let (these, cours) = (tmp.path().join("These"), tmp.path().join("Cours"));
    for dir in [&these, &cours] { std::fs::create_dir_all(dir.join("_archives")).unwrap(); }
    std::fs::write(these.join("pentes_cote.png"), png(1)).unwrap();
    std::fs::write(these.join("_archives/pentes_cote.png"), png(1)).unwrap();
    std::fs::write(cours.join("plan.md"), "Le bilan d'énergie.\nLa pente estivale atteint son maximum en août.").unwrap();
    std::fs::write(cours.join("autre.md"), "Rien ici.").unwrap();
    std::fs::create_dir_all(tmp.path().join("atelier")).unwrap();
    std::fs::write(tmp.path().join("atelier/threads.json"), json!([
        {"id": "t-fig", "title": "Refaire la figure 3", "provider": "claude", "status": "idle", "projectRoot": "", "createdAt": "2026-12-27T10:00:00Z", "updatedAt": "2026-12-28T10:00:00Z"},
        {"id": "t-vide", "title": "Autre", "provider": "claude", "status": "idle", "projectRoot": "", "createdAt": "2026-12-27T10:00:00Z", "updatedAt": "2026-12-27T10:00:00Z"}
    ]).to_string()).unwrap();
    let gateway = boot(tmp.path()).await;
    register(&gateway, &these).await;
    let cours_id = register(&gateway, &cours).await;
    {
        let journal = gateway.handle.state.inner.lock().await.journal.clone();
        for (sequence, kind, text) in [(1, "user", "Et sans 2021 ?"), (2, "text", "La **pente** change peu : -0,0036 par an."), (3, "text", "Je refais la figure.")] {
            journal.append(&json!({"kind": kind, "text": text, "ts": 1_000 + sequence,
                "meta": {"sequence": sequence, "eventId": format!("e{sequence}"), "turnId": "u1", "threadId": "t-fig"}}));
        }
    }
    let found = json_of(&gateway, "/remote/v1/search?q=Pente").await;
    assert_eq!((&found["chatsTotal"], &found["chats"][0]["id"]), (&json!(1), &json!("t-fig")), "{found}");
    assert!(found["chats"][0]["parts"].as_array().unwrap().contains(&json!(["pente", true])), "{found}");
    let files = found["files"].as_array().unwrap();
    let names: Vec<_> = files.iter().map(|file| file["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["pentes_cote.png", "plan.md"], "a backup copy is not listed twice: {found}");
    assert!(files[0].get("parts").is_none());
    assert_eq!(files[1]["projectId"], json!(cours_id));
    assert!(files.iter().all(|file| file.get("_relative").is_none()));
    // Ce qui est trouvé s'ouvre, même dans un projet jamais ouvert.
    let opened = gateway.get(&format!("/remote/v1/file/{}", files[1]["fileId"].as_str().unwrap()), &[]).await;
    assert_eq!(opened.status(), 200);

    let empty = json_of(&gateway, "/remote/v1/search?q=%20%2C").await;
    assert_eq!((&empty["filesTotal"], &empty["partial"]), (&json!(0), &json!(false)));
    gateway.handle.shutdown().await;
}
