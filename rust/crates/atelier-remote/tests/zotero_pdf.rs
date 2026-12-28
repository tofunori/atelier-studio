//! `GET /remote/v1/zotero/pdf/{key}` against a fixture Zotero library.
//!
//! Its own test binary: `ATELIER_ZOTERO_DIR` is process-wide, so this file
//! holds a single test.

mod common;

use common::{boot, client, set_mtime};
use serde_json::Value;

/// Three articles, each with a PDF that this test writes itself.
fn library(zotero: &std::path::Path) {
    let base = atelier_zotero::essai::Base::vide(zotero);
    let marked = base.notice("journalArticle", "ITEM0004", &[("title", "Dark ice")]);
    let pdf = base.pdf(marked, "ATTACH04", "ice.pdf", None);
    base.annotation(pdf, "MARK0001", 1, 3, "the surface darkens in July", "à citer");
    for (item, pdf, file) in [("ITEM0001", "ATTACH01", "paper.pdf"), ("ITEM0002", "ATTACH02", "escape.pdf"), ("ITEM0003", "ATTACH03", "notes.pdf")] {
        let id = base.notice("journalArticle", item, &[("title", "Invented snow"), ("date", "2024-00-00 2024")]);
        base.auteur(id, "author", "Ingrid", "Solberg");
        base.auteur(id, "author", "Haruka", "Nakamura");
        let pdf = base.pdf(id, pdf, file, None);
        if item == "ITEM0001" {
            base.collection(1, "COLL0001", "Glace nue", None, &[id]);
            base.derniere_page("lastPageIndex_u_ATTACH01", pdf, 2, 1_700_000_000);
        }
    }
}

async fn attach(gw: &common::Gateway, key: &str) -> reqwest::Response {
    client().post(format!("{}/remote/v1/zotero/attach/{key}", gw.base)).header("host", &gw.host)
        .header("x-atelier-device-token", &gw.token).json(&serde_json::json!({})).send().await.unwrap()
}

#[tokio::test]
async fn zotero_pdf_is_streamed_with_an_etag_and_revalidated() {
    let tmp = tempfile::tempdir().unwrap();
    let zotero = tmp.path().join("Zotero");
    let storage = zotero.join("storage");
    for dir in ["ATTACH01", "ATTACH02", "ATTACH03"] {
        std::fs::create_dir_all(storage.join(dir)).unwrap();
    }
    library(&zotero);
    let paper = storage.join("ATTACH01/paper.pdf");
    std::fs::write(&paper, b"%PDF-1.4 first revision").unwrap();
    set_mtime(&paper, -100);
    std::env::set_var("ATELIER_ZOTERO_DIR", &zotero);
    let gw = boot(tmp.path()).await;

    let library: Value = gw.get("/remote/v1/zotero", &[]).await.json().await.unwrap();
    assert_eq!(library["items"].as_array().unwrap().len(), 4);
    let first = library["items"].as_array().unwrap().iter().find(|i| i["key"] == "ITEM0001").unwrap();
    assert_eq!((&first["creators"], &first["pdfKey"]), (&"Solberg, Nakamura".into(), &"ATTACH01".into()));
    let bare = &library["collections"][0];
    assert_eq!((&bare["name"], &first["collections"][0]), (&"Glace nue".into(), &bare["id"]));
    assert_eq!((&first["at"]["page"], &first["annots"]), (&3.into(), &0.into()), "{first}");
    let marked = library["items"].as_array().unwrap().iter().find(|i| i["key"] == "ITEM0004").unwrap();
    assert_eq!((&marked["annots"], marked.get("at")), (&1.into(), None));
    let inside: Value = gw.get(&format!("/remote/v1/zotero?collectionId={}", bare["id"]), &[]).await.json().await.unwrap();
    assert_eq!(inside["items"].as_array().unwrap().len(), 1);

    let marks: Value = gw.get("/remote/v1/zotero/highlights", &[]).await.json().await.unwrap();
    assert_eq!((&marks["total"], &marks["items"][0]["key"]), (&1.into(), &"ITEM0004".into()), "{marks}");
    assert_eq!(marks["items"][0]["annotations"][0]["text"], "the surface darkens in July");
    let found: Value = gw.get("/remote/v1/zotero/search?q=darkens", &[]).await.json().await.unwrap();
    assert_eq!((&found["annotations"][0]["key"], &found["annotations"][0]["count"]), (&"ITEM0004".into(), &1.into()), "{found}");
    assert!(found["annotations"][0]["hits"][0]["parts"].as_array().unwrap().iter().any(|part| part[1] == true));

    let response = gw.get("/remote/v1/zotero/pdf/ITEM0001", &[]).await;
    assert_eq!(response.status(), 200);
    let headers = response.headers().clone();
    assert_eq!(headers["content-type"], "application/pdf");
    assert_eq!(headers["cache-control"], "private, no-cache");
    assert_eq!(headers["x-content-type-options"], "nosniff");
    assert_eq!(headers["accept-ranges"], "bytes");
    assert_eq!(headers["content-length"], "23");
    let etag = headers["etag"].to_str().unwrap().to_owned();
    assert!(etag.starts_with("\"17-"), "{etag}");
    assert_eq!(response.bytes().await.unwrap().as_ref(), b"%PDF-1.4 first revision");

    let response = gw.get("/remote/v1/zotero/pdf/ITEM0001", &[("if-none-match", &etag)]).await;
    assert_eq!(response.status(), 304);
    assert_eq!(response.headers()["etag"], etag.as_str());
    assert_eq!(response.headers()["cache-control"], "private, no-cache");
    assert!(response.bytes().await.unwrap().is_empty());

    let response = gw.get("/remote/v1/zotero/pdf/ITEM0001", &[("range", "bytes=0-7")]).await;
    assert_eq!(response.status(), 206);
    assert_eq!(response.headers()["content-range"], "bytes 0-7/23");
    assert_eq!(response.bytes().await.unwrap().as_ref(), b"%PDF-1.4");

    // Attached to a message without crossing the network, and without the
    // library showing up among the projects.
    let attached: Value = attach(&gw, "ITEM0001").await.json().await.unwrap();
    assert_eq!((&attached["name"], &attached["size"]), (&"paper.pdf".into(), &23.into()), "{attached}");
    let response = gw.get(&format!("/remote/v1/file/{}", attached["fileId"].as_str().unwrap()), &[]).await;
    assert_eq!(response.bytes().await.unwrap().as_ref(), b"%PDF-1.4 first revision");
    let projects: Value = gw.get("/remote/v1/projects", &[]).await.json().await.unwrap();
    assert!(projects["projects"].as_array().unwrap().iter().all(|project| project["name"] != "Zotero"), "{projects}");

    // The PDF changes on the Mac: the old validator no longer matches.
    std::fs::write(&paper, b"%PDF-1.4 annotated").unwrap();
    set_mtime(&paper, -50);
    let response = gw.get("/remote/v1/zotero/pdf/ITEM0001", &[("if-none-match", &etag)]).await;
    assert_eq!(response.status(), 200);
    assert_ne!(response.headers()["etag"], etag.as_str());
    assert_eq!(response.bytes().await.unwrap().as_ref(), b"%PDF-1.4 annotated");

    // Storage links never reach a file outside the storage, nor a non-PDF.
    #[cfg(unix)]
    {
        let outside = tmp.path().join("secret.pdf");
        std::fs::write(&outside, b"%PDF-1.4 secret").unwrap();
        std::os::unix::fs::symlink(&outside, storage.join("ATTACH02/escape.pdf")).unwrap();
        let notes = storage.join("ATTACH03/notes.txt");
        std::fs::write(&notes, b"private notes").unwrap();
        std::os::unix::fs::symlink(&notes, storage.join("ATTACH03/notes.pdf")).unwrap();
        for key in ["ITEM0002", "ITEM0003"] {
            let response = gw.get(&format!("/remote/v1/zotero/pdf/{key}"), &[]).await;
            assert_eq!(response.status(), 400, "{key}");
            assert_eq!(response.json::<Value>().await.unwrap()["code"], "invalid_pdf");
            assert_eq!(attach(&gw, key).await.status(), 400, "{key}");
        }
    }

    assert_eq!(gw.get("/remote/v1/zotero/pdf/NOTHERE1", &[]).await.status(), 404);
    assert_eq!(gw.get("/remote/v1/zotero/pdf/bad", &[]).await.status(), 400);
    let anonymous = client().get(format!("{}/remote/v1/zotero/pdf/ITEM0001", gw.base)).header("host", &gw.host).send().await.unwrap();
    assert_eq!(anonymous.status(), 401);
    gw.handle.shutdown().await;
}
