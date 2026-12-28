//! Integration smoke tests: spawn atelier-server against a fixture project.
//! No Python process is started.

use std::{
    fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

static FIXTURE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// Empreinte des textes du journal de versions (même fonction que le serveur).
fn sha256_hex(text: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hex::encode(hasher.finalize())
}
static SERVER_TEST_LOCK: Mutex<()> = Mutex::new(());

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

fn http(port: u16, method: &str, path: &str, body: Option<&str>) -> (u16, String) {
    http_with_origin(port, method, path, body, None)
}

fn http_with_origin(
    port: u16,
    method: &str,
    path: &str,
    body: Option<&str>,
    origin: Option<&str>,
) -> (u16, String) {
    http_with_header(port, method, path, body, origin.map(|value| ("Origin", value)))
}

fn http_with_header(
    port: u16,
    method: &str,
    path: &str,
    body: Option<&str>,
    header: Option<(&str, &str)>,
) -> (u16, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
    let body_bytes = body.unwrap_or("").as_bytes();
    let mut req =
        format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n");
    if let Some((name, value)) = header {
        req.push_str(&format!("{name}: {value}\r\n"));
    }
    if body.is_some() {
        req.push_str(&format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            body_bytes.len()
        ));
    }
    req.push_str("\r\n");
    stream.write_all(req.as_bytes()).unwrap();
    // Un corps au-delà de la limite (DefaultBodyLimit) : le serveur répond 413
    // et ferme AVANT d'avoir tout lu — le client peut alors recevoir EPIPE /
    // ConnectionReset en plein write. Ce n'est pas un échec du test, c'est le
    // refus lui-même : on tente quand même de lire la réponse, et sans elle on
    // rend un statut 0 (≠ 200) plutôt que de paniquer (flake vu sous charge).
    let reset = |e: &std::io::Error| {
        matches!(
            e.kind(),
            std::io::ErrorKind::BrokenPipe
                | std::io::ErrorKind::ConnectionReset
                | std::io::ErrorKind::ConnectionAborted
        )
    };
    if !body_bytes.is_empty() {
        if let Err(e) = stream.write_all(body_bytes) {
            assert!(reset(&e), "write body: {e}");
        }
    }
    let mut buf = Vec::new();
    if let Err(e) = stream.read_to_end(&mut buf) {
        assert!(reset(&e) || !buf.is_empty(), "read response: {e}");
    }
    if buf.is_empty() {
        return (0, "connexion fermée par le serveur avant toute réponse".into());
    }
    let text = String::from_utf8_lossy(&buf);
    let status = text
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let body = text.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
    (status, body)
}

struct Server {
    child: Child,
    port: u16,
    root: PathBuf,
    _test_guard: MutexGuard<'static, ()>,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn start_server() -> Server {
    start_server_with(&[])
}

#[test]
fn zotero_reading_survives_project_and_server_changes() {
    let shared = tempfile::tempdir().unwrap();
    let env = [("ATELIER_APP_DIR", shared.path().display().to_string())];
    {
        let server = start_server_with(&env);
        let (status, body) = http(server.port, "GET", "/zotero-reading", None);
        assert_eq!(status, 200);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&body).unwrap()["readKeys"], serde_json::json!([]));
        let payload = r#"{"key":"ARTICLE1","read":true}"#;
        assert_eq!(http_with_origin(server.port, "POST", "/zotero-reading", Some(payload), Some("https://evil.example")).0, 403);
        assert_eq!(http_with_origin(server.port, "POST", "/zotero-reading", Some(payload), Some("tauri://localhost")).0, 200);
        assert!(!server.root.join("zotero-read.json").exists());
    }
    {
        let server = start_server_with(&env);
        let (status, body) = http(server.port, "GET", "/zotero-reading", None);
        assert_eq!(status, 200);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&body).unwrap()["readKeys"], serde_json::json!(["ARTICLE1"]));
        assert_eq!(http(server.port, "POST", "/zotero-reading", Some(r#"{"key":"ARTICLE1","read":false}"#)).0, 200);
        assert_eq!(http(server.port, "POST", "/zotero-reading", Some(r#"{"key":"../wrong","read":true}"#)).0, 400);
        let (_, body) = http(server.port, "GET", "/zotero-reading", None);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&body).unwrap()["readKeys"], serde_json::json!([]));
    }
}

fn start_server_with(extra_env: &[(&str, String)]) -> Server {
    start_server_opts(extra_env, true)
}

/// Binaire du serveur et assets Studio du dépôt.
fn server_paths() -> (PathBuf, PathBuf) {
    // CARGO_MANIFEST_DIR = rust/crates/atelier-gallery → repo root is ../../..
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .unwrap();
    // Studio assets live under gallery/assets (not cmux top-level assets/).
    let assets = repo.join("gallery/assets");
    assert!(
        assets.join("gallery_template.html").is_file(),
        "assets missing at {}",
        assets.display()
    );
    // Celui que cargo vient de construire, où que soit son dossier de sortie.
    let binary = PathBuf::from(env!("CARGO_BIN_EXE_atelier-gallery-server"));
    (binary, assets)
}

fn start_server_opts(extra_env: &[(&str, String)], seed_index: bool) -> Server {
    // Each smoke test launches a real gallery server. Running all of those
    // subprocesses concurrently makes the rescan/build test vulnerable to
    // runner-level resource pressure and connection resets. Keep this binary's
    // integration servers sequential while leaving the rest of the workspace
    // test suite parallel.
    let test_guard = SERVER_TEST_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let root = std::env::temp_dir().join(format!(
        "atelier-http-smoke-{}-{}",
        std::process::id(),
        FIXTURE_SEQUENCE.fetch_add(1, Ordering::Relaxed),
    ));
    fs::create_dir_all(&root).unwrap();
    fs::write(
        root.join("tiny.png"),
        [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    )
    .unwrap();
    fs::write(root.join("script.py"), b"print('fixture')\n").unwrap();
    fs::write(root.join("notes.md"), b"# notes\n").unwrap();
    // Minimal gallery artefacts (absents : le serveur bâtit l'index au boot)
    if seed_index {
        fs::write(root.join("figures_data.json"), b"{\"files\":[]}\n").unwrap();
        fs::write(root.join("figures_index.html"), b"<html></html>\n").unwrap();
    }

    let (child, port) = launch_server(&root, extra_env);
    Server {
        child,
        port,
        root,
        _test_guard: test_guard,
    }
}

fn launch_server(root: &std::path::Path, extra_env: &[(&str, String)]) -> (Child, u16) {
    let (binary, assets) = server_paths();

    let port = free_port();
    let mut command = Command::new(binary);
    command
        .args([
            "--root",
            root.to_str().unwrap(),
            "--port",
            &port.to_string(),
            "--no-watch",
        ])
        .env("ATELIER_ASSETS_DIR", &assets)
        // Historique des .docx d'essai hors du dossier de l'app.
        .env("ATELIER_DOCX_HISTORY", std::env::temp_dir().join(format!("atelier-http-smoke-historique-{}", std::process::id())))
        .env("ATELIER_STUDIO", "1")
        .env("ATELIER_APP_VERSION", "test")
        .env("ATELIER_BUNDLE_HASH", "http-smoke")
        .env("ATELIER_AGENT_HOST", "codex")
        .env("ATELIER_AGENT_TOKEN", "smoke-token")
        .env("HOME", root.join("home"))
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for (key, value) in extra_env {
        command.env(key, value);
    }
    let mut child = command.spawn().expect("spawn server");

    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if Instant::now() > deadline {
            let _ = child.kill();
            panic!("server did not answer /ping in time");
        }
        if child.try_wait().ok().flatten().is_some() {
            panic!("server exited early");
        }
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            let (st, body) = http(port, "GET", "/ping", None);
            if st == 200 {
                assert!(
                    body.contains("\"backend\":\"rust\"") || body.contains("\"backend\": \"rust\""),
                    "{body}"
                );
                break;
            }
        }
        thread::sleep(Duration::from_millis(50));
    }
    (child, port)
}

#[test]
fn boot_build_runs_after_listening_and_data_waits_for_it() {
    // issue #1 : le serveur écoute avant le build initial ; /data attend ce
    // build au lieu de répondre 404 à la coquille qui vient de charger.
    let srv = start_server_opts(&[], false);
    let (st, body) = http(srv.port, "GET", "/data", None);
    assert_eq!(st, 200, "{body}");
    let data: serde_json::Value = serde_json::from_str(&body).unwrap();
    let mut rels: Vec<&str> = data["files"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|row| row["rel"].as_str())
        .collect();
    rels.sort();
    assert_eq!(rels, vec!["notes.md", "script.py", "tiny.png"]);
    assert!(srv.root.join("figures_data.json").is_file());
}

#[cfg(unix)]
#[test]
fn server_exits_when_its_parent_app_dies() {
    // issue #1 : après un arrêt forcé de l'app, le serveur orphelin continuait
    // son build. Ici le « parent » est un shell qui se termine après 2 s.
    let _guard = SERVER_TEST_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("figures_data.json"), b"{\"files\":[]}\n").unwrap();
    fs::write(root.path().join("figures_index.html"), b"<html></html>\n").unwrap();
    let (binary, assets) = server_paths();
    let port = free_port();
    let script = format!(
        "ATELIER_PARENT_PID=$$ '{}' --root '{}' --port {port} --no-watch >/dev/null 2>&1 & echo $!; sleep 2",
        binary.display(),
        root.path().display(),
    );
    let mut shell = Command::new("sh")
        .args(["-c", &script])
        .env("ATELIER_ASSETS_DIR", &assets)
        .env("HOME", root.path().join("home"))
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut pid = String::new();
    {
        use std::io::BufRead;
        std::io::BufReader::new(shell.stdout.take().unwrap())
            .read_line(&mut pid)
            .unwrap();
    }
    let pid: i32 = pid.trim().parse().unwrap();
    let alive = |port: u16| TcpStream::connect(("127.0.0.1", port)).is_ok();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !alive(port) {
        assert!(Instant::now() < deadline, "le serveur n'a jamais écouté");
        thread::sleep(Duration::from_millis(50));
    }
    shell.wait().unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while alive(port) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(100));
    }
    let still_alive = alive(port);
    unsafe {
        libc::kill(pid, libc::SIGKILL);
    }
    assert!(
        !still_alive,
        "le serveur doit s'arrêter quand l'app parente disparaît"
    );
}

#[test]
fn ping_and_health() {
    let srv = start_server();
    let (st, body) = http(srv.port, "GET", "/health", None);
    assert_eq!(st, 200);
    assert!(
        body.contains("atelier-gallery") && body.contains("rust"),
        "{body}"
    );
    assert!(body.contains("http-smoke"), "{body}");
}

#[test]
fn notes_roundtrip() {
    let srv = start_server();
    let (st, _) = http(
        srv.port,
        "POST",
        "/notes/save",
        Some("{\"markdown\":\"# hello smoke\"}"),
    );
    assert_eq!(st, 200);
    let (st, body) = http(srv.port, "GET", "/notes/load", None);
    assert_eq!(st, 200);
    assert!(body.contains("hello smoke"));
}

/// Audit du 2026-10-18, problème 6 : l'onglet Notes et le tableau blanc
/// envoient la version chargée ; un fichier changé depuis par un autre
/// écrivain n'est jamais écrasé (409, contenu du disque renvoyé).
#[test]
fn notes_and_board_refuse_a_stale_base() {
    let srv = start_server();
    let json = |body: &str| serde_json::from_str::<serde_json::Value>(body).unwrap();
    let (st, body) = http(srv.port, "GET", "/notes/load", None);
    assert_eq!(st, 200, "{body}");
    let base = json(&body)["version"].as_str().unwrap().to_string();
    // un agent écrit notes.md pendant que l'onglet est ouvert
    fs::write(srv.root.join("notes.md"), "# notes\n\nparagraphe de l'agent\n").unwrap();
    let stale = format!(r#"{{"markdown":"tapé dans l'onglet","base":"{base}"}}"#);
    let (st, body) = http(srv.port, "POST", "/notes/save", Some(&stale));
    assert_eq!(st, 409, "{body}");
    assert!(json(&body)["markdown"].as_str().unwrap().contains("paragraphe de l'agent"));
    assert_eq!(
        fs::read_to_string(srv.root.join("notes.md")).unwrap(),
        "# notes\n\nparagraphe de l'agent\n"
    );
    // version à jour : l'écriture passe et renvoie la nouvelle version
    let fresh = json(&body)["version"].as_str().unwrap().to_string();
    let ok = format!(r#"{{"markdown":"fusionné","base":"{fresh}"}}"#);
    let (st, body) = http(srv.port, "POST", "/notes/save", Some(&ok));
    assert_eq!(st, 200, "{body}");
    let (_, loaded) = http(srv.port, "GET", "/notes/load", None);
    assert_eq!(json(&body)["version"], json(&loaded)["version"]);
    // sans base (agents, scripts) : comportement inchangé
    let (st, _) = http(srv.port, "POST", "/notes/save", Some(r#"{"markdown":"libre"}"#));
    assert_eq!(st, 200);

    let (_, body) = http(srv.port, "GET", "/board/load", None);
    let board_base = json(&body)["version"].as_str().unwrap().to_string();
    let first = format!(r#"{{"snapshot":{{"a":1}},"base":"{board_base}"}}"#);
    let (st, body) = http(srv.port, "POST", "/board/save", Some(&first));
    assert_eq!(st, 200, "{body}");
    let (st, body) = http(srv.port, "POST", "/board/save", Some(&first));
    assert_eq!(st, 409, "une seconde fenêtre sur l'ancienne base : {body}");
    let (_, loaded) = http(srv.port, "GET", "/board/load", None);
    assert_eq!(json(&loaded)["snapshot"]["a"], 1);
}

#[test]
fn a_window_behind_its_own_beacon_is_not_a_conflict() {
    // relecture du 2026-10-19 : une sauvegarde envoyée par sendBeacon écrit
    // le fichier sans que la fenêtre lise la nouvelle version ; la sauvegarde
    // suivante de la même fenêtre ne doit pas recevoir 409.
    let srv = start_server();
    let json = |body: &str| serde_json::from_str::<serde_json::Value>(body).unwrap();
    let (_, body) = http(srv.port, "GET", "/notes/load", None);
    let base = json(&body)["version"].as_str().unwrap().to_string();
    let beacon = format!(r#"{{"markdown":"Premier.","base":"{base}","writer":"w1"}}"#);
    let (st, body) = http(srv.port, "POST", "/notes/save", Some(&beacon));
    assert_eq!(st, 200, "{body}");
    // même fenêtre, base restée en arrière : accepté
    let next = format!(r#"{{"markdown":"Premier. Second.","base":"{base}","writer":"w1"}}"#);
    let (st, body) = http(srv.port, "POST", "/notes/save", Some(&next));
    assert_eq!(st, 200, "{body}");
    assert_eq!(
        fs::read_to_string(srv.root.join("notes.md")).unwrap(),
        "Premier. Second."
    );
    // une autre fenêtre sur la même vieille base : 409, rien d'écrit, sa
    // version est gardée dans notes.md.conflit
    let other = format!(r#"{{"markdown":"autre fenêtre","base":"{base}","writer":"w2"}}"#);
    let (st, body) = http(srv.port, "POST", "/notes/save", Some(&other));
    assert_eq!(st, 409, "{body}");
    assert_eq!(json(&body)["rescue"], "notes.md.conflit");
    assert_eq!(
        fs::read_to_string(srv.root.join("notes.md")).unwrap(),
        "Premier. Second."
    );
    assert_eq!(
        fs::read_to_string(srv.root.join("notes.md.conflit")).unwrap(),
        "autre fenêtre"
    );
    // un agent écrit : la fenêtre w1 n'est plus « seulement en retard »
    fs::write(srv.root.join("notes.md"), "agent").unwrap();
    let (st, _) = http(srv.port, "POST", "/notes/save", Some(&next));
    assert_eq!(st, 409);
    assert_eq!(
        fs::read_to_string(srv.root.join("notes.md")).unwrap(),
        "agent"
    );

    let (_, body) = http(srv.port, "GET", "/board/load", None);
    let board_base = json(&body)["version"].as_str().unwrap().to_string();
    let one = format!(r#"{{"snapshot":{{"a":1}},"base":"{board_base}","writer":"b1"}}"#);
    let (st, _) = http(srv.port, "POST", "/board/save", Some(&one));
    assert_eq!(st, 200);
    let two = format!(r#"{{"snapshot":{{"a":2}},"base":"{board_base}","writer":"b1"}}"#);
    let (st, body) = http(srv.port, "POST", "/board/save", Some(&two));
    assert_eq!(st, 200, "{body}");
    let (_, loaded) = http(srv.port, "GET", "/board/load", None);
    assert_eq!(json(&loaded)["snapshot"]["a"], 2);
    let three = format!(r#"{{"snapshot":{{"a":3}},"base":"{board_base}","writer":"b2"}}"#);
    let (st, body) = http(srv.port, "POST", "/board/save", Some(&three));
    assert_eq!(st, 409, "{body}");
    let rescued = fs::read_to_string(srv.root.join(".fig_thumbs/board.tldr.json.conflit")).unwrap();
    assert_eq!(json(&rescued)["a"], 3);
}

#[test]
fn zotero_annotations_migrate_to_shared_store_without_reappearing_after_delete() {
    let app_dir = tempfile::tempdir().unwrap();
    let shared_env = || {
        [(
            "ATELIER_APP_DIR",
            app_dir.path().to_string_lossy().to_string(),
        )]
    };
    let zotero_query = "/pdfannot?rel=zotero%2FABCD1234%2Farticle.pdf";
    {
        let first_project = start_server_with(&shared_env());
        let thumbs = first_project.root.join(".fig_thumbs");
        fs::create_dir_all(&thumbs).unwrap();
        fs::write(
            thumbs.join("pdf_annots.json"),
            serde_json::to_vec_pretty(&serde_json::json!({
                "zotero/ABCD1234/article.pdf": [{"id": "z1", "note": "premier projet"}]
            }))
            .unwrap(),
        )
        .unwrap();
        let (status, body) = http(first_project.port, "GET", zotero_query, None);
        assert_eq!(status, 200, "{body}");
        assert!(body.contains("premier projet"), "{body}");
    }

    let srv = start_server_with(&shared_env());
    let thumbs = srv.root.join(".fig_thumbs");
    fs::create_dir_all(&thumbs).unwrap();
    fs::write(
        thumbs.join("pdf_annots.json"),
        serde_json::to_vec_pretty(&serde_json::json!({
            "zotero/ABCD1234/article.pdf": [{"id": "z2", "note": "second projet"}],
            "article.pdf": [{"id": "p1", "note": "locale"}]
        }))
        .unwrap(),
    )
    .unwrap();
    let (status, body) = http(srv.port, "GET", zotero_query, None);
    assert_eq!(status, 200, "{body}");
    assert!(body.contains("premier projet"), "{body}");
    assert!(body.contains("second projet"), "{body}");

    let shared: serde_json::Value =
        serde_json::from_slice(&fs::read(app_dir.path().join("pdf_annots.json")).unwrap()).unwrap();
    assert!(shared.get("zotero/ABCD1234/article.pdf").is_some());
    assert!(shared.get("article.pdf").is_none());

    let (status, body) = http(
        srv.port,
        "POST",
        "/pdfannot",
        Some(r#"{"rel":"zotero/ABCD1234/article.pdf","annots":[]}"#),
    );
    assert_eq!(status, 200, "{body}");
    let (status, body) = http(srv.port, "GET", zotero_query, None);
    assert_eq!(status, 200, "{body}");
    assert!(
        !body.contains("premier projet") && !body.contains("second projet"),
        "une suppression ne doit pas etre remigree: {body}"
    );

    let (status, body) = http(srv.port, "GET", "/pdfannot?rel=article.pdf", None);
    assert_eq!(status, 200, "{body}");
    assert!(body.contains("locale"), "{body}");
}

#[test]
fn path_escape_rejected() {
    let srv = start_server();
    let (st, _) = http(srv.port, "GET", "/code?path=../outside.py", None);
    assert_eq!(st, 404);
}

/// Un PDF ouvert depuis l'explorateur arrive sur la route statique avec son
/// chemin encodé (`%20` pour les espaces). Le nom vient d'une remise du
/// portail : espaces, crochets, parenthèses, et un dièse qui ne survit qu'encodé.
#[test]
fn un_pdf_au_nom_a_crochets_parentheses_et_espaces_s_ouvre() {
    let srv = start_server();
    let dir = srv.root.join("03_TP/Remises portail");
    fs::create_dir_all(&dir).unwrap();
    let pdf = b"%PDF-1.4\n%remise\n";
    fs::write(dir.join("tp6_VAIS79540407 [1] (06 nov 2026 00h49).pdf"), pdf).unwrap();
    fs::write(dir.join("note #2 50%.pdf"), pdf).unwrap();
    // Forme envoyée par WebKit pour `"/" + rel` : seules les espaces encodées.
    let (st, body) = http(
        srv.port,
        "GET",
        "/03_TP/Remises%20portail/tp6_VAIS79540407%20[1]%20(06%20nov%202026%2000h49).pdf",
        None,
    );
    assert_eq!(st, 200, "{body}");
    assert!(body.starts_with("%PDF-1.4"), "{body}");
    // Forme encodée segment par segment (encodeURIComponent).
    let (st, body) = http(
        srv.port,
        "GET",
        "/03_TP/Remises%20portail/tp6_VAIS79540407%20%5B1%5D%20%2806%20nov%202026%2000h49%29.pdf",
        None,
    );
    assert_eq!(st, 200, "{body}");
    assert!(body.starts_with("%PDF-1.4"), "{body}");
    let (st, body) = http(
        srv.port,
        "GET",
        "/03_TP/Remises%20portail/note%20%232%2050%25.pdf",
        None,
    );
    assert_eq!(st, 200, "{body}");
    assert!(body.starts_with("%PDF-1.4"), "{body}");
    // Le décodage ne rouvre pas la sortie du projet.
    fs::write(srv.root.parent().unwrap().join("dehors.pdf"), pdf).ok();
    let (st, _) = http(srv.port, "GET", "/%2e%2e/dehors.pdf", None);
    assert_eq!(st, 404);
    let (st, _) = http(srv.port, "GET", "/03_TP/%00.pdf", None);
    assert_eq!(st, 404);
    let _ = fs::remove_file(srv.root.parent().unwrap().join("dehors.pdf"));
}

#[test]
fn un_brouillon_d_editeur_survit_puis_s_efface_sans_toucher_au_fichier() {
    // Problème 1 de l'audit du 2026-10-18 : un tampon non enregistré doit
    // survivre au démontage de l'éditeur, sans jamais être écrit dans le
    // fichier lui-même.
    let srv = start_server();
    let target = srv.root.join("script.py");
    let path = target.to_str().unwrap().to_string();
    let query = format!("/draft?path={}", path.replace('/', "%2F"));
    let (st, body) = http(srv.port, "GET", &query, None);
    assert_eq!(st, 200, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["draft"], serde_json::Value::Null, "aucun brouillon au départ");

    let payload = serde_json::json!({
        "path": path,
        "text": "print('tapé sans ⌘S')\n",
        "base": "print('fixture')\n",
        "baseMtime": 12.5,
    })
    .to_string();
    let (st, body) = http(srv.port, "POST", "/draft", Some(&payload));
    assert_eq!(st, 200, "{body}");
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        "print('fixture')\n",
        "le fichier n'est jamais écrit par un brouillon"
    );
    let (st, body) = http(srv.port, "GET", &query, None);
    assert_eq!(st, 200);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["draft"]["text"], "print('tapé sans ⌘S')\n");
    assert_eq!(v["draft"]["base"], "print('fixture')\n");
    assert_eq!(v["draft"]["baseMtime"], 12.5);
    assert!(v["draft"]["savedAt"].as_f64().unwrap() > 0.0);

    // Une autre origine ne peut ni écrire ni effacer un brouillon.
    let (st, _) = http_with_origin(srv.port, "POST", "/draft", Some(&payload), Some("https://evil.example"));
    assert_eq!(st, 403);
    // Hors projet : refusé.
    let outside = serde_json::json!({"path": "/etc/passwd", "text": "x"}).to_string();
    let (st, _) = http(srv.port, "POST", "/draft", Some(&outside));
    assert_eq!(st, 403);

    let no_revision = serde_json::json!({"path": path, "clear": true}).to_string();
    assert_eq!(http(srv.port, "POST", "/draft", Some(&no_revision)).0, 409);
    let clear = serde_json::json!({"path": path, "clear": true, "revision": v["revision"]}).to_string();
    let (st, body) = http(srv.port, "POST", "/draft", Some(&clear));
    assert_eq!(st, 200, "{body}");
    assert!(body.contains("\"cleared\":true"), "{body}");
    let (_, body) = http(srv.port, "GET", &query, None);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["draft"], serde_json::Value::Null, "brouillon effacé");
    // Effacer deux fois n'est pas une erreur.
    let (st, _) = http(srv.port, "POST", "/draft", Some(&clear));
    assert_eq!(st, 200);
}

#[test]
fn options_preflight() {
    let srv = start_server();
    let (st, body) = http(srv.port, "OPTIONS", "/state", None);
    assert_eq!(st, 200);
    assert!(body.contains('{') || body.is_empty() || body.trim() == "{}");
}

#[test]
fn rescan_uses_rust_builder() {
    let srv = start_server();
    // Ensure assets available so rebuild succeeds
    let (st, body) = http(srv.port, "POST", "/rescan", Some("{}"));
    assert_eq!(st, 200, "{body}");
    assert!(
        body.contains("\"ok\":true") || body.contains("\"ok\": true"),
        "{body}"
    );
    // cache-bust de la coquille : ?v= porte le BUNDLE_HASH, pas un timestamp
    let index = fs::read_to_string(srv.root.join("figures_index.html")).unwrap();
    assert!(
        index.contains("http-smoke"),
        "index must carry ATELIER_BUNDLE_HASH as asset revision"
    );
}

#[test]
fn codebook_and_passage_codes_roundtrip() {
    let app_dir = tempfile::tempdir().unwrap();
    let env = [("ATELIER_APP_DIR", app_dir.path().to_string_lossy().to_string())];
    let srv = start_server_with(&env);
    let rel = "zotero/ABCD1234/article.pdf";
    let (st, body) = http(srv.port, "GET", "/codebook", None);
    assert_eq!(st, 200, "{body}");
    assert!(body.contains(r#""codes":[]"#), "{body}");

    let create = |name: &str, parent: &str| {
        let payload = serde_json::json!({"op": "create", "name": name, "parent": parent}).to_string();
        let (st, body) = http(srv.port, "POST", "/codebook", Some(&payload));
        assert_eq!(st, 200, "{body}");
        let v: serde_json::Value = serde_json::from_str(&body).unwrap();
        v["code"]["id"].as_str().unwrap().to_string()
    };
    let parent = create("Processus", "");
    let child = create("Rétroaction albédo", &parent);
    let (st, body) = http(srv.port, "GET", "/codebook", None);
    assert_eq!(st, 200);
    assert!(body.contains("Processus › Rétroaction albédo"), "{body}");
    // un nom vide est une erreur de l'utilisateur, pas du serveur
    let (st, _) = http(srv.port, "POST", "/codebook", Some(r#"{"op":"create","name":"  "}"#));
    assert_eq!(st, 400);

    let annots = serde_json::json!({"rel": rel, "annots": [
        {"id": "h1", "page": 1, "kind": "hl", "text": "albedo fell", "suggested": [child]},
        {"id": "k1", "page": 2, "kind": "code", "text": "dark ice", "codes": [child]}
    ]}).to_string();
    assert_eq!(http(srv.port, "POST", "/pdfannot", Some(&annots)).0, 200);
    let keep = serde_json::json!({"rel": rel, "id": "h1", "keep": [child]}).to_string();
    let (st, body) = http(srv.port, "POST", "/pdfannot-codes", Some(&keep));
    assert_eq!(st, 200, "{body}");
    assert!(body.contains(&child) && !body.contains("suggested"), "{body}");
    // un passage codé sans plus aucun code disparaît
    let remove = serde_json::json!({"rel": rel, "id": "k1", "remove": [child]}).to_string();
    let (st, body) = http(srv.port, "POST", "/pdfannot-codes", Some(&remove));
    assert_eq!(st, 200, "{body}");
    let (_, body) = http(srv.port, "GET", "/pdfannot?rel=zotero%2FABCD1234%2Farticle.pdf", None);
    // Par identifiant d'annotation, pas par sous-chaîne : l'identifiant du
    // code est aléatoire et peut lui-même finir par « k1 ».
    let listed: serde_json::Value = serde_json::from_str(&body).unwrap();
    let ids: Vec<&str> = listed["annots"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|a| a["id"].as_str())
        .collect();
    assert_eq!(ids, ["h1"], "{body}");

    // supprimer le parent emporte le sous-code et ses traces
    let del = serde_json::json!({"op": "delete", "id": parent}).to_string();
    let (st, body) = http(srv.port, "POST", "/codebook", Some(&del));
    assert_eq!(st, 200, "{body}");
    let (_, body) = http(srv.port, "GET", "/pdfannot?rel=zotero%2FABCD1234%2Farticle.pdf", None);
    assert!(!body.contains(&child), "{body}");
    let (_, stamp) = http(srv.port, "GET", "/pdfannot-stamp?rel=zotero%2FABCD1234%2Farticle.pdf", None);
    assert!(stamp.contains(r#""codebook":"#), "{stamp}");
}

#[test]
fn origin_boundary_guards_every_route_before_routing() {
    let srv = start_server();
    // plan 005 : inter-origines refusé AVANT tout routage — y compris les
    // routes qui n'ont pas de vérification locale (vu : /data fuyait)
    for route in ["/data", "/state", "/ls", "/rev", "/claude-targets", "/ping"] {
        let (st, _) = http_with_origin(srv.port, "GET", route, None, Some("https://evil.example"));
        assert_eq!(st, 403, "{route} inter-origines doit être refusé");
    }
    // un AUTRE port loopback n'est pas la même origine (parité Node)
    let (st, _) = http_with_origin(
        srv.port,
        "GET",
        "/data",
        None,
        Some(&format!("http://127.0.0.1:{}", srv.port + 1)),
    );
    assert_eq!(st, 403, "autre port loopback → 403");
    // la même origine, le webview de l'app et l'absence d'Origin passent
    let (st, _) = http_with_origin(
        srv.port,
        "GET",
        "/data",
        None,
        Some(&format!("http://127.0.0.1:{}", srv.port)),
    );
    assert_eq!(st, 200, "même origine → 200");
    let (st, _) = http_with_origin(srv.port, "GET", "/data", None, Some("tauri://localhost"));
    assert_eq!(st, 200, "origine webview de l'app → 200");
    let (st, _) = http(srv.port, "GET", "/data", None);
    assert_eq!(st, 200, "sans Origin → 200");
    // Origin null (iframe sandboxée) refusé, et OPTIONS reste 200 sans Origin
    let (st, _) = http_with_origin(srv.port, "GET", "/state", None, Some("null"));
    assert_eq!(st, 403, "Origin null → 403");
    let (st, _) = http(srv.port, "OPTIONS", "/state", None);
    assert_eq!(st, 200, "OPTIONS sans Origin → 200");
}

/// Envoie une requête écrite à la main (en-têtes compris) et rend le statut :
/// pour choisir l'en-tête `Host`, que `http()` fixe à `127.0.0.1:<port>`.
fn raw_status(port: u16, request: &str) -> u16 {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
    stream.write_all(request.as_bytes()).unwrap();
    let mut buf = Vec::new();
    let _ = stream.read_to_end(&mut buf);
    String::from_utf8_lossy(&buf)
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|status| status.parse().ok())
        .unwrap_or(0)
}

/// DNS rebinding : une page servie depuis `evil.example`, dont le nom est
/// ensuite re-résolu vers 127.0.0.1, interroge la galerie en MÊME origine.
/// Ses GET n'ont donc pas d'`Origin` — que le garde d'origine acceptait — mais
/// leur `Host` reste celui de l'attaquant. Avant ce contrôle, elle lisait
/// `/data`, `/raw` et tout fichier du projet.
#[test]
fn le_host_ferme_la_lecture_par_dns_rebinding() {
    let srv = start_server();
    let port = srv.port;
    fs::write(srv.root.join("secret.py"), b"CLE = 'a ne pas lire'\n").unwrap();
    let get = |path: &str, host: &str| {
        raw_status(port, &format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"))
    };
    let local = format!("127.0.0.1:{port}");
    let evil = format!("evil.example:{port}");
    for route in [
        "/data",
        "/raw?path=secret.py",
        "/code?path=secret.py",
        "/secret.py",
        "/ls",
        "/state",
        "/",
        "/figures_index.html",
        "/health",
        "/ping",
    ] {
        assert_eq!(get(route, &local), 200, "{route} : témoin, servi à la boucle locale");
        assert_eq!(get(route, &evil), 403, "{route} ne doit pas être servi à un Host étranger");
    }
    // Un nom qui contient ou imite une adresse de boucle locale reste un nom
    // étranger ; un autre port n'est pas ce serveur ; un Host vide non plus.
    for host in [
        "evil.example".to_string(),
        format!("127.0.0.1.evil.example:{port}"),
        format!("localhost.evil.example:{port}"),
        format!("evil.localhost:{port}"),
        format!("127.0.0.1:{}", port + 1),
        format!("localhost:{}", port + 1),
        format!("127.0.0.1:{port}:{port}"),
        String::new(),
    ] {
        assert_eq!(get("/data", &host), 403, "Host {host:?}");
    }
    // Deux en-têtes Host : jamais servi (403 ici, ou 400 si hyper refuse).
    let twice = raw_status(
        port,
        &format!("GET /data HTTP/1.1\r\nHost: {local}\r\nHost: {evil}\r\nConnection: close\r\n\r\n"),
    );
    assert!(matches!(twice, 400 | 403), "deux Host → {twice}");
    // L'écriture en même origine était déjà refusée par l'Origin ; elle le reste.
    let post = raw_status(
        port,
        &format!(
            "POST /favorite HTTP/1.1\r\nHost: {evil}\r\nOrigin: http://{evil}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
        ),
    );
    assert_eq!(post, 403);
}

/// Inventaire des appelants de la galerie : chacun envoie un `Host` de boucle
/// locale (ou aucun) et doit rester servi. Les requêtes sont celles du code
/// cité, à l'octet près quand il écrit la requête lui-même.
#[test]
fn le_controle_du_host_ne_refuse_aucun_appelant_legitime() {
    let srv = start_server();
    let port = srv.port;
    let cases: Vec<(&str, String)> = vec![
        // src-tauri/src/identity.rs `http_json` (sonde /health de l'app)
        (
            "sonde de l'app",
            format!("GET /health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nAccept: application/json\r\n\r\n"),
        ),
        // iframes et fetch de la webview : `http://127.0.0.1:<port>/…`
        // (src-tauri/src/atelier.rs `gallery_url`), origine tauri://localhost
        (
            "webview de l'app",
            format!("GET /data HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: tauri://localhost\r\nConnection: close\r\n\r\n"),
        ),
        // pages de la galerie elles-mêmes (fetch en même origine)
        (
            "page de la galerie",
            format!("GET /rev HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nConnection: close\r\n\r\n"),
        ),
        // gallery/tests/unit/diff_suite.mts et l'onglet navigateur de l'app
        // (`http://localhost:<port>`)
        (
            "localhost",
            format!("GET /data HTTP/1.1\r\nHost: localhost:{port}\r\nConnection: close\r\n\r\n"),
        ),
        ("casse", format!("GET /data HTTP/1.1\r\nHost: LocalHost:{port}\r\nConnection: close\r\n\r\n")),
        ("point final", format!("GET /data HTTP/1.1\r\nHost: localhost.:{port}\r\nConnection: close\r\n\r\n")),
        ("IPv6", format!("GET /data HTTP/1.1\r\nHost: [::1]:{port}\r\nConnection: close\r\n\r\n")),
        // rust/crates/atelier-workspace/src/scan.rs `html_title`
        (
            "titre d'un serveur local",
            format!("GET / HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"),
        ),
        // scan.rs `check_frame` : HTTP/1.0 et Host SANS port
        (
            "check_frame",
            "GET /figures_index.html HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n".to_string(),
        ),
        (
            "check_frame localhost",
            "GET /figures_index.html HTTP/1.0\r\nHost: localhost\r\nConnection: close\r\n\r\n".to_string(),
        ),
        (
            "check_frame IPv6",
            "GET /figures_index.html HTTP/1.0\r\nHost: [::1]\r\nConnection: close\r\n\r\n".to_string(),
        ),
        // sonde minimale sans aucun Host : jamais un navigateur
        ("sans Host", "GET /ping HTTP/1.0\r\n\r\n".to_string()),
        // agent muni du jeton : le Host ne compte pas (liaison distante)
        (
            "jeton d'agent",
            "GET /data HTTP/1.1\r\nHost: mac.tailnet.example:8443\r\nAuthorization: Bearer smoke-token\r\nConnection: close\r\n\r\n".to_string(),
        ),
    ];
    for (caller, request) in cases {
        assert_eq!(raw_status(port, &request), 200, "{caller} : {request:?}");
    }
    // sans le jeton, le même Host distant est refusé
    assert_eq!(
        raw_status(port, "GET /data HTTP/1.1\r\nHost: mac.tailnet.example:8443\r\nConnection: close\r\n\r\n"),
        403
    );
}

#[test]
fn live_shell_ignores_disk_index_written_by_other_tools() {
    let srv = start_server();
    // un autre outil (cmux sur le même projet) écrase l'index disque avec SON
    // template — la coquille servie doit venir du template bundlé, en mémoire
    fs::write(
        srv.root.join("figures_index.html"),
        "<html>CMUX_CORRUPTED</html>",
    )
    .unwrap();
    let (st, body) = http(srv.port, "GET", "/figures_index.html", None);
    assert_eq!(st, 200);
    assert!(
        !body.contains("CMUX_CORRUPTED"),
        "la coquille ne vient JAMAIS du fichier disque"
    );
    assert!(
        body.contains("applyGalleryData"),
        "coquille live du template"
    );
    let (st2, body2) = http(srv.port, "GET", "/", None);
    assert_eq!(st2, 200);
    assert_eq!(
        body2, body,
        "les deux URLs d'entrée partagent la même coquille"
    );
    // parité Node : la coquille n'inline AUCUNE donnée scannée (le client
    // récupère /data) et le cache-bust des assets porte le BUNDLE_HASH
    assert!(
        !body.contains("script.py"),
        "shell has no inline scanned data"
    );
    assert!(
        body.contains("http-smoke"),
        "assets versionnés par ATELIER_BUNDLE_HASH"
    );
}

#[test]
fn commitmsg_is_a_get_route_like_the_client_calls_it() {
    let srv = start_server();
    // fixture sans repo git → soft-fail {ok:false}, mais JAMAIS un 405 :
    // diff_versions.js appelle fetch("/commitmsg?path=…") en GET
    let (st, body) = http(srv.port, "GET", "/commitmsg?path=script.py", None);
    assert_eq!(st, 200, "{body}");
    assert!(
        body.contains("\"ok\":false") || body.contains("\"ok\": false"),
        "{body}"
    );
}

#[test]
fn latex_suggest_warm_roundtrip_empty_and_normalized() {
    // faux CLI `claude` : un result stream-json par ligne reçue sur stdin —
    // exerce le process chaud réel (boot, tour, normalisation) sans réseau
    let fake_dir = std::env::temp_dir().join(format!(
        "fake-claude-{}-{}",
        std::process::id(),
        FIXTURE_SEQUENCE.fetch_add(1, Ordering::Relaxed),
    ));
    fs::create_dir_all(&fake_dir).unwrap();
    let script = fake_dir.join("claude");
    fs::write(
        &script,
        "#!/bin/sh\nwhile IFS= read -r line; do\n  printf '%s\\n' '{\"type\":\"result\",\"subtype\":\"success\",\"result\":\"`la suite  logique`\"}'\ndone\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let path_env = format!(
        "{}:{}",
        fake_dir.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let srv = start_server_with(&[("PATH", path_env)]);

    // before vide → réponse locale, aucun process lancé
    let (st, body) = http(
        srv.port,
        "POST",
        "/latex-suggest",
        Some(r#"{"before":"   ","after":""}"#),
    );
    assert_eq!(st, 200, "{body}");
    assert!(body.contains("\"source\":\"empty\""), "{body}");

    // tour chaud : réponse du faux CLI, normalisée (backticks et espaces doublés retirés)
    let (st, body) = http(
        srv.port,
        "POST",
        "/latex-suggest",
        Some(r#"{"before":"Le glacier ","after":" fond."}"#),
    );
    assert_eq!(st, 200, "{body}");
    assert!(body.contains("\"ok\":true"), "{body}");
    assert!(body.contains("la suite logique"), "{body}");
    assert!(!body.contains('`'), "{body}");
    assert!(body.contains("\"model\":\"haiku\""), "{body}");

    let _ = fs::remove_dir_all(&fake_dir);
}

/// Arbre propre parce que le hook Stop a déjà tout committé en « auto: », mais
/// le fichier a bougé depuis la dernière base significative : le bouton commit
/// de l'éditeur doit poser un JALON (commit vide porteur du message) pour que
/// `/githead` — donc la gouttière et le ± — reparte de là. Parité avec la route
/// Node (`diff_suite` : « gitcommit jalon sur arbre propre »).
#[test]
fn gitcommit_places_a_milestone_when_auto_commits_left_a_clean_tree() {
    let srv = start_server();
    let repo = srv.root.join("paper");
    fs::create_dir_all(&repo).unwrap();
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .args(args)
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    git(&["init", "-q", "-b", "main"]);
    git(&["config", "user.name", "smoke"]);
    git(&["config", "user.email", "smoke@example.invalid"]);
    git(&["config", "commit.gpgsign", "false"]);
    let file = repo.join("methods.tex");
    fs::write(&file, "version un\n").unwrap();
    git(&["add", "methods.tex"]);
    git(&["commit", "-q", "-m", "redaction initiale"]);
    // le hook Stop de fond enregistre la suite du travail sans message parlant
    fs::write(&file, "version deux\n").unwrap();
    git(&["add", "methods.tex"]);
    git(&["commit", "-q", "-m", "auto: sauvegarde de tour"]);

    let head = format!("/githead?path={}", file.display());
    let (st, body) = http(srv.port, "GET", &head, None);
    assert_eq!(st, 200);
    assert!(body.contains("version un"), "base significative — {body}");

    let payload = format!(
        "{{\"path\":\"{}\",\"message\":\"jalon methodes\"}}",
        file.display()
    );
    let (st, body) = http(srv.port, "POST", "/gitcommit", Some(&payload));
    assert_eq!(st, 200);
    assert!(body.contains("\"ok\":true"), "jalon posé — {body}");

    let (_, body) = http(srv.port, "GET", &head, None);
    assert!(body.contains("version deux"), "base déplacée — {body}");

    // deuxième appel : plus rien à jalonner
    let (_, body) = http(srv.port, "POST", "/gitcommit", Some(&payload));
    assert!(body.contains("\"ok\":false"), "doublon refusé — {body}");
}

/// Étoile de favori depuis l'app (2026-08-31) : Thierry veut marquer une
/// figure ouverte dans un onglet sans ouvrir la galerie. Un POST /state
/// partiel effacerait le reste de l'état — /favorite ne touche que `favs`.
#[test]
fn le_favori_bascule_sans_effacer_le_reste_de_l_etat() {
    let srv = start_server();

    let plein = r#"{"favs":["deja.png"],"ratings":{"deja.png":4},"hidden":["cache.png"],
        "tags":{"deja.png":["albedo"]},"hideRules":[],"collections":{},"workflow":{},
        "fileTypes":["tex","pdf"]}"#;
    let (st, body) = http(srv.port, "POST", "/state", Some(plein));
    assert_eq!(st, 200, "POST /state — {body}");

    // ajout
    let (st, body) = http(
        srv.port,
        "POST",
        "/favorite",
        Some(r#"{"rel":"figs/albedo.pdf"}"#),
    );
    assert_eq!(st, 200, "POST /favorite — {body}");
    assert!(
        body.contains("\"fav\":true"),
        "bascule vers favori — {body}"
    );

    let (_, body) = http(srv.port, "GET", "/state", None);
    assert!(body.contains("figs/albedo.pdf"), "favori absent — {body}");
    assert!(body.contains("deja.png"), "favori existant perdu — {body}");
    assert!(body.contains("albedo"), "tags perdus — {body}");
    assert!(body.contains("cache.png"), "masqués perdus — {body}");
    assert!(
        body.contains("\"fileTypes\""),
        "filtre du projet perdu — {body}"
    );

    // deuxième appel : bascule inverse
    let (_, body) = http(
        srv.port,
        "POST",
        "/favorite",
        Some(r#"{"rel":"figs/albedo.pdf"}"#),
    );
    assert!(body.contains("\"fav\":false"), "retrait — {body}");
    let (_, body) = http(srv.port, "GET", "/state", None);
    assert!(
        !body.contains("figs/albedo.pdf"),
        "favori non retiré — {body}"
    );

    // `on` explicite : idempotent, l'ordre d'arrivée ne décide de rien
    for _ in 0..2 {
        let (_, body) = http(
            srv.port,
            "POST",
            "/favorite",
            Some(r#"{"rel":"figs/albedo.pdf","on":true}"#),
        );
        assert!(body.contains("\"fav\":true"), "on:true — {body}");
    }
    let (_, body) = http(srv.port, "GET", "/state", None);
    assert_eq!(
        body.matches("figs/albedo.pdf").count(),
        1,
        "doublon — {body}"
    );

    // chemins hors projet refusés
    for sale in [
        r#"{"rel":"/etc/passwd"}"#,
        r#"{"rel":"../secret.png"}"#,
        r#"{"rel":""}"#,
    ] {
        let (st, _) = http(srv.port, "POST", "/favorite", Some(sale));
        assert_eq!(st, 400, "rel accepté à tort : {sale}");
    }
}

#[test]
fn gallery_presentation_and_saved_view_survive_partial_writes() {
    let srv = start_server();
    let payload = r#"{"presentation":{"mode":"list","size":240,"rows":"compact","widths":{"name":340}},"filePresets":[{"id":"view-1","label":"Brouillons","extensions":["png"],"view":{"favorites":true,"status":"draft","collection":"Figures","folder":"figs","query":"albedo","sort":"name","rate":0,"archive":false,"hidden":false}}]}"#;
    assert_eq!(http(srv.port, "POST", "/state", Some(payload)).0, 200);
    assert_eq!(
        http(srv.port, "POST", "/state", Some(r#"{"favs":["plot.png"]}"#)).0,
        200
    );
    let (_, body) = http(srv.port, "GET", "/state", None);
    let state: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(state["presentation"]["mode"], "list");
    assert_eq!(
        state["presentation"]["widths"]["name"].as_f64(),
        Some(340.0)
    );
    assert_eq!(state["filePresets"][0]["view"]["query"], "albedo");
    assert_eq!(state["filePresets"][0]["view"]["favorites"], true);
    let bounds = r#"{"presentation":{"mode":"bad","size":99999,"rows":"bad","widths":{"name":-1}},"filePresets":[]}"#;
    assert_eq!(http(srv.port, "POST", "/state", Some(bounds)).0, 200);
    let (_, body) = http(srv.port, "GET", "/state", None);
    let state: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(state["presentation"]["size"].as_f64(), Some(320.0));
    assert_eq!(state["presentation"]["widths"]["name"].as_f64(), Some(70.0));
    assert_eq!(state["filePresets"].as_array().unwrap().len(), 0);
}

/// Filtre de types par PROJET (2026-08-24). Le panneau Filtres ne gardait son
/// état que dans le localStorage du WebView, qui ne survit pas au redémarrage
/// de l'app (PIEGES_CONNUS §1) : « pas de PNG dans FRQNT » était perdu à chaque
/// relance. Le filtre rejoint donc .fig_state.json, comme les favoris.
#[test]
fn le_filtre_de_types_survit_dans_l_etat_du_projet() {
    let srv = start_server();

    let payload = r#"{"favs":[],"ratings":{},"hidden":[],"tags":{},"hideRules":[],
        "collections":{},"workflow":{},
        "fileTypes":["tex","pdf"],
        "pinnedTypes":["pdf","tex"],
        "filePresets":[{"id":"p1","label":"Sources","extensions":["tex","py"]}]}"#;
    let (st, body) = http(srv.port, "POST", "/state", Some(payload));
    assert_eq!(st, 200, "POST /state — {body}");

    // relecture : c'est ce que verra la galerie au prochain démarrage
    let (st, body) = http(srv.port, "GET", "/state", None);
    assert_eq!(st, 200);
    assert!(body.contains("\"fileTypes\""), "types absents — {body}");
    assert!(
        body.contains("\"tex\"") && body.contains("\"pdf\""),
        "{body}"
    );
    assert!(
        body.contains("\"pinnedTypes\""),
        "épinglés absents — {body}"
    );
    assert!(body.contains("\"filePresets\""), "presets absents — {body}");
    assert!(body.contains("Sources"), "libellé de preset perdu — {body}");

    // un POST SANS ces clés (vieux client, ou simple ajout de favori) ne doit
    // pas effacer le filtre du projet — même garde que texAutoRewrap
    let sans = r#"{"favs":["fig.png"],"ratings":{},"hidden":[],"tags":{},
        "hideRules":[],"collections":{},"workflow":{}}"#;
    let (st, _) = http(srv.port, "POST", "/state", Some(sans));
    assert_eq!(st, 200);
    let (_, body) = http(srv.port, "GET", "/state", None);
    assert!(
        body.contains("\"fileTypes\""),
        "filtre effacé par un POST partiel — {body}"
    );
    assert!(body.contains("fig.png"), "favori perdu — {body}");

    // « Reset filters » efface EXPLICITEMENT (null) : distinct d'une clé
    // absente, sinon le projet resterait prisonnier de son ancien filtre.
    let reset = r#"{"favs":[],"ratings":{},"hidden":[],"tags":{},"hideRules":[],
        "collections":{},"workflow":{},"fileTypes":null}"#;
    let (st, _) = http(srv.port, "POST", "/state", Some(reset));
    assert_eq!(st, 200);
    let (_, body) = http(srv.port, "GET", "/state", None);
    assert!(
        !body.contains("\"fileTypes\""),
        "reset n'a pas effacé — {body}"
    );

    // extensions farfelues : bornées, jamais recopiées telles quelles
    let sale = r#"{"favs":[],"ratings":{},"hidden":[],"tags":{},"hideRules":[],
        "collections":{},"workflow":{},
        "fileTypes":[".PNG","tex ","","../etc","toolongextensionvalue","p*g"]}"#;
    let (st, _) = http(srv.port, "POST", "/state", Some(sale));
    assert_eq!(st, 200);
    let (_, body) = http(srv.port, "GET", "/state", None);
    assert!(
        body.contains("\"png\"") && body.contains("\"tex\""),
        "normalisation — {body}"
    );
    assert!(
        !body.contains("etc") && !body.contains("p*g"),
        "entrée non bornée — {body}"
    );
}

/// Jalon de comparaison « Repartir d'ici » (2026-08-24). Un fichier dont la
/// base ne peut pas avancer (hors dépôt) empilait ses interventions sans fin.
/// Le jalon est une base D'AFFICHAGE distincte : l'ancre persistée (`base`)
/// ne bouge JAMAIS — la déplacer ferait diverger l'empreinte et couperait la
/// persistance (PIEGES_CONNUS §3b).
#[test]
fn un_jalon_deplace_la_base_daffichage_sans_toucher_lancre() {
    let srv = start_server();
    let file = srv.root.join("notes.tex");
    fs::write(&file, "version un\n").unwrap();
    let path = file.display().to_string();

    // état initial : ancre posée à l'init
    let init = format!(
        r#"{{"path":"{path}","expectedRevision":0,"ops":[{{"type":"init",
          "texts":{{"{h1}":"version un\n"}},
          "base":{{"hash":"{h1}","kind":"session","sha":"","ts":1}},
          "current":{{"hash":"{h1}","ts":1}}}}]}}"#,
        path = path,
        h1 = sha256_hex("version un\n"),
    );
    let (st, body) = http(srv.port, "POST", "/versions", Some(&init));
    assert_eq!(st, 200, "init — {body}");

    // le jalon : nouvel état courant posé comme base d'affichage
    let h2 = sha256_hex("version deux\n");
    let jalon = format!(
        r#"{{"path":"{path}","expectedRevision":1,"ops":[{{"type":"milestone",
          "texts":{{"{h2}":"version deux\n"}},
          "milestone":{{"hash":"{h2}","ts":2}},
          "current":{{"hash":"{h2}","ts":2}}}}]}}"#,
    );
    let (st, body) = http(srv.port, "POST", "/versions", Some(&jalon));
    assert_eq!(st, 200, "jalon — {body}");

    let (_, body) = http(srv.port, "GET", &format!("/versions?path={path}"), None);
    assert!(body.contains("\"milestone\""), "jalon absent — {body}");
    assert!(body.contains(&h2), "texte du jalon perdu — {body}");
    // l'ancre d'origine est intacte : c'est elle qui garantit la persistance
    assert!(
        body.contains("\"kind\":\"session\""),
        "ancre modifiée — {body}"
    );
    assert!(
        body.contains(&sha256_hex("version un\n")),
        "texte de l'ancre collecté par le GC — {body}"
    );
}

/// Décisions de revue durables (2026-09-11). Le `localStorage` du WebView ne
/// survit pas au redémarrage (PIEGES_CONNUS §1) : « Garder »/« Ignorer » et
/// « Tout accepter » se journalisent côté serveur via l'op `review`, rendue
/// par GET avec le reste de l'état ; `null` retire la décision ; un `id`
/// vide est refusé. Cette route est celle que l'app exécute (§3b).
#[test]
fn un_journal_de_trois_mo_passe_la_limite_de_corps() {
    // « Tout accepter » sur 189 interventions d'un chapitre de 17 Ko envoyait
    // 3,2 Mo : l'extracteur `Json` d'axum coupe à 2 Mio par défaut (413 avant
    // le handler), alors que la route annonce 8 Mo (Thierry 2026-09-11,
    // results_en.tex). La limite suit la garde, comme /save.
    let srv = start_server();
    let file = srv.root.join("gros.tex");
    fs::write(&file, "x\n").unwrap();
    let path = file.display().to_string();
    let big = "a".repeat(3 * 1024 * 1024);
    let h_big = sha256_hex(&big);
    let init = format!(
        r#"{{"path":"{path}","expectedRevision":0,"ops":[
          {{"type":"init","texts":{{"{h_big}":"{big}"}},
            "base":{{"hash":"{h_big}","kind":"session","sha":"","ts":1}},
            "current":{{"hash":"{h_big}","ts":1}}}}]}}"#,
    );
    let (st, body) = http(srv.port, "POST", "/versions", Some(&init));
    assert_eq!(st, 200, "3 Mo refusés — {body}");
    // Au-delà de la garde annoncée (8 Mo) : refus net, pas de 413 muet.
    let huge = "b".repeat(9 * 1024 * 1024);
    let h_huge = sha256_hex(&huge);
    let too_big = format!(
        r#"{{"path":"{path}","expectedRevision":1,"ops":[{{"type":"set-current",
          "current":{{"hash":"{h_huge}","ts":2}},"texts":{{"{h_huge}":"{huge}"}}}}]}}"#,
    );
    let (st, _) = http(srv.port, "POST", "/versions", Some(&too_big));
    assert_ne!(st, 200, "9 Mo acceptés");
}

#[test]
fn une_decision_de_revue_persiste_dans_le_journal() {
    let srv = start_server();
    let file = srv.root.join("revue.tex");
    fs::write(&file, "apres\n").unwrap();
    let path = file.display().to_string();
    let h_before = sha256_hex("avant\n");
    let h_after = sha256_hex("apres\n");
    let h_adjusted = sha256_hex("avant ajuste\n");

    let init = format!(
        r#"{{"path":"{path}","expectedRevision":0,"ops":[
          {{"type":"init","texts":{{"{h_before}":"avant\n"}},
            "base":{{"hash":"{h_before}","kind":"session","sha":"","ts":1}},
            "current":{{"hash":"{h_before}","ts":1}}}},
          {{"type":"append","texts":{{"{h_after}":"apres\n"}},
            "intervention":{{"id":"i-1","fromHash":"{h_before}","toHash":"{h_after}",
              "ts":2,"source":"user-save","status":"applied"}},
            "current":{{"hash":"{h_after}","ts":2}}}}]}}"#,
    );
    let (st, body) = http(srv.port, "POST", "/versions", Some(&init));
    assert_eq!(st, 200, "init — {body}");

    // « Garder » un passage : base ajustée + texte résultant
    let decide = format!(
        r#"{{"path":"{path}","expectedRevision":1,"ops":[{{"type":"review","id":"i-1",
          "review":{{"baseHash":"{h_adjusted}","textHash":"{h_after}"}},
          "texts":{{"{h_adjusted}":"avant ajuste\n"}}}}]}}"#,
    );
    let (st, body) = http(srv.port, "POST", "/versions", Some(&decide));
    assert_eq!(st, 200, "review — {body}");
    let (_, body) = http(srv.port, "GET", &format!("/versions?path={path}"), None);
    let state: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(
        state["review"]["i-1"]["baseHash"], h_adjusted,
        "décision absente — {body}"
    );
    assert_eq!(state["review"]["i-1"]["textHash"], h_after, "{body}");
    let journal = atelier_core::versions_journal::Journal::from_slice(body.as_bytes()).unwrap();
    assert_eq!(
        journal.text(&h_adjusted).as_deref(),
        Some("avant ajuste\n"),
        "texte de la base ajustée collecté — {body}"
    );

    // « Tout accepter » : accepted:true
    let accept = format!(
        r#"{{"path":"{path}","expectedRevision":2,"ops":[{{"type":"review","id":"i-1",
          "review":{{"baseHash":"{h_after}","textHash":"{h_after}","accepted":true}},
          "texts":{{}}}}]}}"#,
    );
    let (st, body) = http(srv.port, "POST", "/versions", Some(&accept));
    assert_eq!(st, 200, "accept — {body}");
    let (_, body) = http(srv.port, "GET", &format!("/versions?path={path}"), None);
    let state: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(state["review"]["i-1"]["accepted"], true, "{body}");

    // Annulation : `null` retire la décision
    let undo = format!(
        r#"{{"path":"{path}","expectedRevision":3,"ops":[{{"type":"review","id":"i-1",
          "review":null,"texts":{{}}}}]}}"#,
    );
    let (st, body) = http(srv.port, "POST", "/versions", Some(&undo));
    assert_eq!(st, 200, "undo — {body}");
    let (_, body) = http(srv.port, "GET", &format!("/versions?path={path}"), None);
    let state: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert!(
        state["review"].get("i-1").is_none(),
        "décision non retirée — {body}"
    );
    assert_eq!(state["revision"], 4);

    // id vide → invalid op, révision inchangée
    let bad = format!(
        r#"{{"path":"{path}","expectedRevision":4,"ops":[{{"type":"review","id":"",
          "review":{{"baseHash":"{h_after}","textHash":"{h_after}"}},"texts":{{}}}}]}}"#,
    );
    let (st, body) = http(srv.port, "POST", "/versions", Some(&bad));
    assert_eq!(st, 400, "id vide accepté — {body}");
    assert!(body.contains("invalid op"), "{body}");
    let (_, body) = http(srv.port, "GET", &format!("/versions?path={path}"), None);
    assert!(body.contains("\"revision\":4"), "{body}");
}

/// Une thèse d'un seul fichier : l'ancien journal gardait le document entier à
/// chaque fois et refusait tout, sans fin, à partir de la 9e sauvegarde
/// (« versions texts too large », 2026-12-23).
#[test]
fn une_these_d_un_seul_fichier_s_enregistre_sans_fin() {
    use atelier_core::versions_journal::{Journal, text_hash};
    use serde_json::{Value, json};
    let srv = start_server();
    let file = srv.root.join("these.tex");
    let paragraph = |n: usize| format!("Paragraphe {n} : \\textit{{albédo}} de la neige, mesuré à midi.\n\n").repeat(3);
    let mut parts: Vec<String> = (0..4_500).map(paragraph).collect();
    let mut text = parts.concat();
    assert!(text.len() > 850_000);
    fs::write(&file, &text).unwrap();
    let path = file.display().to_string();
    let mut hash = text_hash(&text);
    let init = json!({"path": path, "expectedRevision": 0, "ops": [{"type": "init", "texts": {&hash: &text},
        "base": {"hash": &hash, "kind": "session", "sha": "", "ts": 0}, "current": {"hash": &hash, "ts": 0}}]});
    let (st, body) = http(srv.port, "POST", "/versions", Some(&init.to_string()));
    assert_eq!(st, 200, "init — {body}");
    let first = text.clone();
    for n in 1..=14 {
        parts[n * 300] = format!("Retouche {n}.\n\n");
        text = parts.concat();
        let next = text_hash(&text);
        let post = json!({"path": path, "expectedRevision": n, "ops": [{"type": "append", "texts": {&next: &text},
            "intervention": {"id": format!("s{n}"), "fromHash": &hash, "toHash": &next, "ts": n,
                "source": "user-save", "status": "applied"},
            "current": {"hash": &next, "ts": n}}]});
        let (st, body) = http(srv.port, "POST", "/versions", Some(&post.to_string()));
        assert_eq!(st, 200, "sauvegarde {n} — {body}");
        hash = next;
    }
    let (_, body) = http(srv.port, "GET", &format!("/versions?path={path}"), None);
    assert!(body.len() < 1_200_000, "{} octets servis", body.len());
    let state: Value = serde_json::from_str(&body).unwrap();
    assert_eq!((&state["ok"], &state["v"], &state["revision"]), (&json!(true), &json!(3), &json!(15)));
    let journal = Journal::from_slice(body.as_bytes()).unwrap();
    assert_eq!(journal.steps.len(), 14);
    assert_eq!(journal.text(&journal.steps[0].from), Some(first));
    assert_eq!(journal.text(&hash), Some(text));
}

/// L'éditeur ne renvoie pas un texte qu'il croit gardé. S'il est parti (un
/// vieux pas replié), le serveur le redemande au lieu de refuser sans fin.
#[test]
fn un_texte_parti_du_journal_est_redemande() {
    use serde_json::{Value, json};
    let srv = start_server();
    let file = srv.root.join("a.tex");
    fs::write(&file, "deux\n").unwrap();
    let path = file.display().to_string();
    let (one, two, gone) = (sha256_hex("un\n"), sha256_hex("deux\n"), sha256_hex("parti\n"));
    let init = json!({"path": path, "expectedRevision": 0, "ops": [
        {"type": "init", "texts": {&one: "un\n"}, "base": {"hash": &one, "kind": "session", "sha": "", "ts": 1},
            "current": {"hash": &one, "ts": 1}},
        {"type": "append", "texts": {&two: "deux\n"}, "intervention": {"id": "i-1", "fromHash": &one, "toHash": &two,
            "ts": 2, "source": "external-reload", "status": "applied"}, "current": {"hash": &two, "ts": 2}}]});
    let (st, body) = http(srv.port, "POST", "/versions", Some(&init.to_string()));
    assert_eq!(st, 200, "{body}");
    let decide = |texts: Value| {
        json!({"path": path, "expectedRevision": 1, "ops": [{"type": "review", "id": "i-1", "texts": texts,
            "review": {"baseHash": &gone, "textHash": &two}}]}).to_string()
    };
    let (st, body) = http(srv.port, "POST", "/versions", Some(&decide(json!({}))));
    assert_eq!(st, 422, "{body}");
    let reply: Value = serde_json::from_str(&body).unwrap();
    assert_eq!((&reply["error"], &reply["hashes"]), (&json!("missing-texts"), &json!([gone])));
    let (st, body) = http(srv.port, "POST", "/versions", Some(&decide(json!({&gone: "parti\n"}))));
    assert_eq!((st, body.contains("\"revision\":2")), (200, true), "{body}");
}

/// Deux vues du même `.tex` (ou plus) enregistrent en même temps : le contrôle
/// de `expectedRevision` doit être atomique avec la lecture et l'écriture du
/// journal (problème 19 de l'audit du 2026-10-18 ; au run CI 233, une
/// intervention manquait alors que les deux pages avaient reçu ok:true).
/// Chaque client rejoue ici ce que fait `diff_versions` : POST avec la
/// révision connue, et sur 409 nouvel essai avec la révision rendue. Les
/// premiers POST partent ensemble (barrière) avec la même révision.
#[test]
fn des_post_versions_concurrents_ne_perdent_aucune_intervention() {
    use serde_json::{Value, json};
    const WRITERS: usize = 8;
    const ROUNDS: usize = 4;
    let srv = start_server();
    for round in 0..ROUNDS {
        let file = srv.root.join(format!("concurrent-{round}.tex"));
        let base = "base commune\n";
        fs::write(&file, base).unwrap();
        let path = file.display().to_string();
        let h_base = sha256_hex(base);
        let init = json!({"path": path, "expectedRevision": 0, "ops": [{"type": "init",
            "texts": {&h_base: base},
            "base": {"hash": &h_base, "kind": "session", "sha": "", "ts": 1},
            "current": {"hash": &h_base, "ts": 1}}]});
        let (st, body) = http(srv.port, "POST", "/versions", Some(&init.to_string()));
        assert_eq!(st, 200, "init — {body}");

        let barrier = std::sync::Barrier::new(WRITERS);
        let acked: Vec<i64> = thread::scope(|scope| {
            let handles: Vec<_> = (0..WRITERS)
                .map(|writer| {
                    let (barrier, path, h_base) = (&barrier, &path, &h_base);
                    scope.spawn(move || {
                        let text = format!("vue {writer} du tour {round}\n");
                        let h_text = sha256_hex(&text);
                        let ts = 10 + writer;
                        let mut expected = 1;
                        barrier.wait();
                        for _attempt in 0..(4 * WRITERS) {
                            let post = json!({"path": path, "expectedRevision": expected,
                                "ops": [{"type": "append", "texts": {&h_text: &text},
                                    "intervention": {"id": format!("r{round}-w{writer}"),
                                        "fromHash": h_base, "toHash": &h_text, "ts": ts,
                                        "source": "user-save", "status": "applied"},
                                    "current": {"hash": &h_text, "ts": ts}}]});
                            let (st, body) =
                                http(srv.port, "POST", "/versions", Some(&post.to_string()));
                            let reply: Value = serde_json::from_str(&body)
                                .unwrap_or_else(|_| panic!("réponse illisible {st} — {body}"));
                            match st {
                                200 => return reply["revision"].as_i64().unwrap(),
                                409 => expected = reply["revision"].as_i64().unwrap(),
                                _ => panic!("POST /versions {st} — {body}"),
                            }
                        }
                        panic!("vue {writer} : jamais acquittée");
                    })
                })
                .collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });

        let (_, body) = http(srv.port, "GET", &format!("/versions?path={path}"), None);
        let state: Value = serde_json::from_str(&body).unwrap();
        let interventions = state["interventions"].as_array().unwrap();
        let ids: std::collections::BTreeSet<&str> = interventions
            .iter()
            .map(|it| it["id"].as_str().unwrap())
            .collect();
        let wanted: Vec<String> = (0..WRITERS).map(|w| format!("r{round}-w{w}")).collect();
        let wanted: std::collections::BTreeSet<&str> = wanted.iter().map(String::as_str).collect();
        assert_eq!(ids, wanted, "tour {round} : intervention perdue — {body}");
        assert_eq!(interventions.len(), WRITERS, "tour {round} : doublon — {body}");
        assert_eq!(state["revision"], 1 + WRITERS as i64, "tour {round} — {body}");
        // Une révision par acquittement : deux ok:true pour la même révision,
        // c'est une écriture qui en a écrasé une autre.
        let mut revisions = acked.clone();
        revisions.sort_unstable();
        assert_eq!(
            revisions,
            (2..=1 + WRITERS as i64).collect::<Vec<_>>(),
            "tour {round} : révisions acquittées {acked:?}"
        );
    }
}

/// Pastille git : distinguer « pas de dépôt » de « fichier non suivi », et
/// pouvoir suivre le fichier d'un clic.
#[test]
fn githead_distingue_non_suivi_et_hors_depot_puis_gittrack_suit() {
    let srv = start_server();
    let repo = srv.root.join("dossier");
    fs::create_dir_all(&repo).unwrap();
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .args(args)
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    git(&["init", "-q", "-b", "main"]);
    git(&["config", "user.name", "smoke"]);
    git(&["config", "user.email", "smoke@example.invalid"]);
    git(&["config", "commit.gpgsign", "false"]);
    fs::write(repo.join("suivi.tex"), "suivi\n").unwrap();
    git(&["add", "suivi.tex"]);
    git(&["commit", "-q", "-m", "depart"]);

    // le fichier de brouillon, lui, n'a jamais été ajouté
    let file = repo.join("brouillon.tex");
    fs::write(&file, "texte\n").unwrap();
    let path = file.display().to_string();

    let (st, body) = http(srv.port, "GET", &format!("/githead?path={path}"), None);
    assert_eq!(st, 200);
    assert!(body.contains("\"ok\":false"), "{body}");
    assert!(body.contains("\"repo\":true"), "dépôt non détecté — {body}");
    assert!(
        body.contains("\"tracked\":false"),
        "suivi mal rapporté — {body}"
    );

    let payload = format!(r#"{{"path":"{path}"}}"#);
    let (st, body) = http(srv.port, "POST", "/gittrack", Some(&payload));
    assert_eq!(st, 200, "gittrack — {body}");
    assert!(body.contains("\"ok\":true"), "{body}");

    let (_, body) = http(srv.port, "GET", &format!("/githead?path={path}"), None);
    assert!(
        body.contains("\"tracked\":true"),
        "toujours non suivi — {body}"
    );
}

/// Panneau Provenance du viewer (spec provenance-figures, sections C/F) :
/// le sidecar `<figure>.prov.json` se lit par `GET /prov?file=…`. Trois états
/// distincts — présent, absent, illisible — parce que le panneau les affiche
/// différemment (fiche riche, encart « antérieure au système », erreur douce).
#[test]
fn prov_sert_le_sidecar_absent_present_et_malforme() {
    let srv = start_server();
    // absent : 404 propre, jamais une 500
    let (st, body) = http(srv.port, "GET", "/prov?file=tiny.png", None);
    assert_eq!(st, 404, "{body}");
    assert!(body.contains("no provenance"), "{body}");

    // présent : le JSON du sidecar ressort tel quel, avec son chemin absolu
    fs::write(
        srv.root.join("tiny.png.prov.json"),
        br#"{"version":1,"figure":"tiny.png","history":[{"ts":"2026-08-27T20:43:26Z","scripts":["plot.py"]}]}"#,
    )
    .unwrap();
    let (st, body) = http(srv.port, "GET", "/prov?file=tiny.png", None);
    assert_eq!(st, 200, "{body}");
    assert!(body.contains("\"ok\":true"), "{body}");
    assert!(body.contains("plot.py"), "{body}");
    assert!(body.contains("tiny.png.prov.json"), "{body}");

    // le chemin du sidecar lui-même est accepté : aller-retour idempotent
    let (st, _) = http(srv.port, "GET", "/prov?file=tiny.png.prov.json", None);
    assert_eq!(st, 200);

    // malformé : erreur douce distincte du 404 (le panneau dit « illisible »)
    fs::write(srv.root.join("tiny.png.prov.json"), b"{ pas du json").unwrap();
    let (st, body) = http(srv.port, "GET", "/prov?file=tiny.png", None);
    assert_eq!(st, 422, "{body}");
    assert!(body.contains("invalid prov.json"), "{body}");
}

/// Chantier 2d : une figure annotée qui a une recette donne à l'agent son
/// script et sa commande, sans qu'il ait à les chercher.
#[test]
fn annotation_d_une_figure_avec_recette_porte_script_et_commande() {
    let srv = start_server();
    fs::write(
        srv.root.join("tiny.png.prov.json"),
        br#"{"version":2,"figure":"tiny.png","history":[{"scripts":["plot.py"],"command":"python3 plot.py --out tiny.png","env":{"conda":"albedo"}}]}"#,
    )
    .unwrap();
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==";
    let payload = format!(
        r#"{{"name":"tiny.png","rel":"tiny.png","dataURL":"{png}","direct":true,"previewOnly":true,"notes":[{{"n":1,"text":"axe y en log"}}]}}"#
    );
    let (st, body) = http(srv.port, "POST", "/save", Some(&payload));
    assert_eq!(st, 200, "{body}");
    let message = serde_json::from_str::<serde_json::Value>(&body).unwrap()["message"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(message.contains("Script qui l'a produite : plot.py"), "{message}");
    assert!(message.contains("Commande : python3 plot.py --out tiny.png"), "{message}");
    assert!(message.contains("Env conda : albedo"), "{message}");
    assert!(message.contains("relance cette commande"), "{message}");

    // Sans recette : le message reste celui d'avant.
    fs::remove_file(srv.root.join("tiny.png.prov.json")).unwrap();
    let (_, body) = http(srv.port, "POST", "/save", Some(&payload));
    assert!(!body.contains("Recette de la figure"), "{body}");
    assert!(body.contains("retrouve le script"), "{body}");
}

/// Lot 2 (2026-11-16) : chaque note part avec sa position en pourcentages et
/// un recadrage de sa zone, écrit à côté de l'image annotée. La liste des
/// notes lue par la carte du fil ne change pas.
#[test]
fn annotation_d_une_figure_donne_position_et_recadrage_de_chaque_note() {
    let srv = start_server();
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==";
    let payload = format!(
        r#"{{"name":"tiny.png","rel":"tiny.png","dataURL":"{png}","previewOnly":true,"notes":[
            {{"n":1,"text":"axe y en log","kind":"box","x":0.62,"y":0.4,"w":0.16,"h":0.15,"crop":"{png}"}},
            {{"n":2,"text":"ce point","kind":"point","x":0.5,"y":0.25}},
            {{"n":3,"text":"ancien client"}}]}}"#
    );
    let (st, body) = http(srv.port, "POST", "/save", Some(&payload));
    assert_eq!(st, 200, "{body}");
    let reply = serde_json::from_str::<serde_json::Value>(&body).unwrap();
    let message = reply["message"].as_str().unwrap();
    let lines: Vec<&str> = message.lines().collect();
    let image = reply["path"].as_str().unwrap();
    assert_eq!(lines[0], image);
    assert_eq!(
        &lines[1..5],
        ["Annotations (badges numerotes sur l'image) :", "1. axe y en log", "2. ce point", "3. ancien client"]
    );
    assert!(lines[5].starts_with("Positions des notes : "), "{message}");
    let crop = image.replace(".png", "_note1.png");
    assert_eq!(lines[6], format!("Note 1 : cadre x 62–78 %, y 40–55 % ; détail {crop}"));
    assert_eq!(lines[7], "Note 2 : point x 50 %, y 25 %");
    assert_eq!(lines.len(), 8, "une note sans position n'a pas de ligne : {message}");
    assert!(srv.root.join(&crop).is_file(), "recadrage écrit dans le projet");

    // Sans position, le message reste celui d'avant.
    let plain = format!(
        r#"{{"name":"tiny.png","dataURL":"{png}","previewOnly":true,"notes":[{{"n":1,"text":"axe y en log"}}]}}"#
    );
    let (_, body) = http(srv.port, "POST", "/save", Some(&plain));
    assert!(!body.contains("Positions des notes"), "{body}");
}

/// Lot 3 : les notes d'une figure sont gardées avec la version où elles ont
/// été posées, reviennent avec l'historique, et se règlent une à une.
#[test]
fn les_notes_d_une_figure_sont_durables_et_suivent_leur_version() {
    let srv = start_server();
    let png = |marker: u8| {
        let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
        bytes.push(marker);
        bytes.extend_from_slice(b"\0\0\0\0IEND\xaeB`\x82");
        bytes
    };
    let history = |port: u16| {
        let (st, body) = http(port, "POST", "/figure-history", Some(r#"{"paths":["notee.png"]}"#));
        assert_eq!(st, 200, "{body}");
        serde_json::from_str::<serde_json::Value>(&body).unwrap()["versions"].clone()
    };
    std::fs::write(srv.root.join("notee.png"), png(1)).unwrap();
    let v1 = history(srv.port)[0]["hash"].as_str().unwrap().to_string();

    let save = format!(
        r#"{{"hash":"{v1}","notes":[
            {{"id":"n-1","n":1,"kind":"box","x":0.62,"y":0.4,"w":0.16,"h":0.15,"text":"Étiqueter le creux","status":"sent","t":10,"sentAt":20}},
            {{"id":"n-2","n":2,"kind":"point","x":0.5,"y":0.25,"text":"Unité manquante","t":11}}]}}"#
    );
    let (st, body) = http(srv.port, "POST", "/figure-notes", Some(&save));
    assert_eq!(st, 200, "{body}");
    assert_eq!(serde_json::from_str::<serde_json::Value>(&body).unwrap()["notes"].as_array().unwrap().len(), 2);

    // Une nouvelle version arrive : les notes restent sur v1, v2 n'en a pas.
    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(srv.root.join("notee.png"), png(2)).unwrap();
    let versions = history(srv.port);
    assert_eq!(versions.as_array().unwrap().len(), 2);
    assert_eq!(versions[0]["notes"][0]["text"], "Étiqueter le creux");
    assert_eq!(versions[0]["notes"][1]["status"], "draft");
    assert!(versions[1].get("notes").is_none());

    // Régler la note 1 depuis la version suivante, sans renvoyer la liste.
    let done = format!(r#"{{"hash":"{v1}","id":"n-1","status":"done"}}"#);
    let (st, body) = http(srv.port, "POST", "/figure-note-status", Some(&done));
    assert_eq!(st, 200, "{body}");
    let note = serde_json::from_str::<serde_json::Value>(&body).unwrap()["note"].clone();
    assert_eq!(note["status"], "done");
    assert_eq!(note["sentAt"], 20);
    assert!(note["doneAt"].as_i64().unwrap() > 20);
    assert_eq!(history(srv.port)[0]["notes"][0]["status"], "done");

    let missing = format!(r#"{{"hash":"{v1}","id":"absente","status":"done"}}"#);
    assert_eq!(http(srv.port, "POST", "/figure-note-status", Some(&missing)).0, 404);
    let unknown = format!(r#"{{"hash":"{}","notes":[]}}"#, "0".repeat(64));
    assert_eq!(http(srv.port, "POST", "/figure-notes", Some(&unknown)).0, 409, "version inconnue");
}

/// Confinement : `/prov` ne sort jamais du projet, et reste derrière le garde
/// d'origine comme toute autre route (mémoire projet : CORS/ACAO commun).
#[test]
fn prov_reste_confine_au_projet_et_derriere_le_garde_dorigine() {
    let srv = start_server();
    for escape in [
        "/prov?file=../outside.png",
        "/prov?file=%2Fetc%2Fpasswd",
        "/prov?file=a/../../outside.png",
        "/prov?file=",
    ] {
        let (st, body) = http(srv.port, "GET", escape, None);
        assert_eq!(st, 400, "{escape} devrait être refusé — {body}");
    }
    let (st, _) = http_with_origin(
        srv.port,
        "GET",
        "/prov?file=tiny.png",
        None,
        Some("https://evil.example"),
    );
    assert_eq!(st, 403, "/prov inter-origines doit être refusé");
}

/// L'éditeur SVG envoie ses retouches en OBJET v2 (`collectEdits()` :
/// `{version: 2, transforms, added, removed, styles}`). `/save-svg` n'écrivait
/// `<figure>.edits.json` que pour un tableau : le calque durable n'existait
/// jamais, et une figure régénérée perdait toutes ses retouches.
#[test]
fn save_svg_ecrit_le_calque_de_retouches_v2_et_le_lecteur_le_reapplique() {
    let srv = start_server();
    let fresh = concat!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\">",
        "<!-- title --><text id=\"title_1\" style=\"fill: #000\">Titre</text>",
        "<g id=\"legend_1\"><rect width=\"3\" height=\"2\"/></g>",
        "</svg>",
    );
    let figure = srv.root.join("fig.svg");
    let sidecar = srv.root.join("fig.edits.json");
    fs::write(&figure, fresh).unwrap();
    let save = |edits: serde_json::Value| {
        let body = serde_json::json!({
            "rel": "fig.svg", "name": "fig.svg", "svg": fresh, "edits": edits,
        })
        .to_string();
        let (st, body) = http(srv.port, "POST", "/save-svg", Some(&body));
        assert_eq!(st, 200, "{body}");
    };
    let read_sidecar = || -> serde_json::Value {
        serde_json::from_str(&fs::read_to_string(&sidecar).expect("fig.edits.json absent"))
            .unwrap()
    };

    // 1. Le calque v2 est écrit à la racine du fichier, tel que le client
    //    l'envoie : c'est le format que relisent `reapply_svg_edits.py` et
    //    `atelier_core::svg_edits`.
    let v2 = serde_json::json!({
        "version": 2,
        "transforms": [{"id": "title_1", "text": "title", "delta": "translate(3,4)"}],
        "added": [{"id": "added_text_1", "x": 12.5, "y": 8, "content": "Note",
                   "style": "fill: #000", "transform": ""}],
        "removed": [{"id": "legend_1", "text": null}],
        "styles": [{"id": "title_1", "text": "title", "props": {"fill": "rgb(204, 0, 0)"}}],
        "texts": [],
    });
    save(v2.clone());
    assert_eq!(read_sidecar(), v2);

    // 2. De bout en bout : le script régénère la figure, le lecteur repose
    //    les retouches enregistrées par la route.
    fs::write(&figure, fresh).unwrap();
    let report = atelier_core::svg_edits::reapply_file(&figure, None, None).unwrap();
    assert_eq!(
        (report.applied, report.total, report.missing),
        (4, 4, 0),
        "{:?}",
        report.missing_detail
    );
    assert_eq!(
        fs::read_to_string(&figure).unwrap(),
        concat!(
            "<svg xmlns=\"http://www.w3.org/2000/svg\">",
            "<!-- title --><text id=\"title_1\" style=\"fill: rgb(204, 0, 0)\" transform=\"translate(3,4)\">Titre</text>",
            "<text id=\"added_text_1\" x=\"12.5\" y=\"8\" style=\"fill: #000\">Note</text>",
            "</svg>",
        )
    );

    // 3. Une liste absente vaut liste vide ; le fichier les garde toutes.
    save(serde_json::json!({"version": 2, "removed": [{"id": "legend_1"}]}));
    assert_eq!(
        read_sidecar(),
        serde_json::json!({
            "version": 2, "transforms": [], "added": [], "removed": [{"id": "legend_1"}], "styles": [],
            "texts": [],
        })
    );

    // 4. Un calque mal formé (une liste qui n'en est pas une) ne touche pas
    //    au calque déjà enregistré.
    let kept = read_sidecar();
    save(serde_json::json!({"version": 2, "transforms": "oups"}));
    save(serde_json::json!("oups"));
    assert_eq!(read_sidecar(), kept);

    // 5. Un calque v2 vide (plus aucune retouche) supprime le fichier, comme
    //    le faisait un tableau vide.
    save(serde_json::json!({
        "version": 2, "transforms": [], "added": [], "removed": [], "styles": [],
    }));
    assert!(!sidecar.exists(), "un calque v2 vide doit supprimer le fichier");

    // 6. L'ancien tableau reste accepté, sous son enveloppe d'origine.
    let legacy = serde_json::json!([{"id": "title_1", "text": "title", "delta": "translate(1,1)"}]);
    save(legacy.clone());
    assert_eq!(
        read_sidecar(),
        serde_json::json!({"svg": "fig.svg", "edits": legacy})
    );
    fs::write(&figure, fresh).unwrap();
    let report = atelier_core::svg_edits::reapply_file(&figure, None, None).unwrap();
    assert_eq!((report.applied, report.missing), (1, 0));
    save(serde_json::json!([]));
    assert!(!sidecar.exists(), "un tableau vide supprime toujours le fichier");
}

/// Ce que l'éditeur lit à l'ouverture, et le garde-fou qu'il en tire : une
/// figure refaite depuis par son script n'est pas écrasée par l'ancien dessin.
#[test]
fn save_svg_n_ecrase_pas_une_figure_refaite_depuis_son_ouverture() {
    let srv = start_server();
    let figure = srv.root.join("fig.svg");
    fs::write(&figure, "<svg><g id=\"text_1\"/></svg>").unwrap();
    let layer = || -> serde_json::Value {
        let (st, body) = http(srv.port, "GET", "/svg-layer?path=fig.svg", None);
        assert_eq!(st, 200, "{body}");
        serde_json::from_str(&body).unwrap()
    };
    let save = |svg: &str, mtime: f64| {
        let body = serde_json::json!({
            "rel": "fig.svg", "svg": svg, "mtime": mtime,
            "edits": {"version": 2, "transforms": [{"id": "text_1", "delta": "translate(1,2)"}]},
        })
        .to_string();
        let (st, body) = http(srv.port, "POST", "/save-svg", Some(&body));
        (st, serde_json::from_str::<serde_json::Value>(&body).unwrap())
    };

    // Jamais retouchée : pas de calque, mais une date.
    let opened = layer();
    assert_eq!(opened["layer"], serde_json::Value::Null);
    let first = opened["mtime"].as_f64().unwrap();

    // Enregistrer rend la nouvelle date : l'enregistrement suivant passe.
    let (st, answer) = save("<svg><g id=\"text_1\" transform=\"translate(1,2)\"/></svg>", first);
    assert_eq!(st, 200, "{answer}");
    let second = answer["mtime"].as_f64().unwrap();
    let reopened = layer();
    assert_eq!(reopened["mtime"].as_f64(), Some(second));
    assert_eq!(reopened["layer"]["transforms"][0]["id"], "text_1");
    let (st, _) = save("<svg><g id=\"text_1\" transform=\"translate(1,2)\"/></svg>", second);
    assert_eq!(st, 200);

    // Le script refait la figure : l'ancien dessin est refusé, rien n'est écrit.
    let redone = "<svg><g id=\"text_1\"/><g id=\"text_2\"/></svg>";
    fs::write(&figure, redone).unwrap();
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
    fs::File::options().write(true).open(&figure).unwrap().set_modified(later).unwrap();
    let (st, answer) = save("<svg><g id=\"text_1\" transform=\"translate(9,9)\"/></svg>", second);
    assert_eq!(st, 409, "{answer}");
    assert_eq!(answer["error"], "conflit");
    assert_eq!(answer["mtime"], layer()["mtime"]);
    assert_eq!(fs::read_to_string(&figure).unwrap(), redone);

    // Un calque illisible n'empêche pas d'ouvrir la figure ; une figure absente
    // ou hors du projet se refuse.
    fs::write(srv.root.join("fig.edits.json"), "{oups").unwrap();
    assert_eq!(layer()["layer"], serde_json::Value::Null);
    assert_eq!(http(srv.port, "GET", "/svg-layer?path=nope.svg", None).0, 404);
    assert_eq!(http(srv.port, "GET", "/svg-layer?path=../nope.svg", None).0, 403);
}

/// Une carte vectorielle dépasse vite 2 Mio, le plafond par défaut d'axum :
/// l'enregistrement et l'export PNG répondaient 413.
#[test]
fn une_figure_de_plus_de_deux_mio_s_enregistre() {
    let srv = start_server();
    let figure = srv.root.join("carte.svg");
    fs::write(&figure, "<svg/>").unwrap();
    let big = format!("<svg><!--{}--></svg>", "é".repeat(3 * 1024 * 1024));
    let body = serde_json::json!({"rel": "carte.svg", "svg": big}).to_string();
    let (st, answer) = http(srv.port, "POST", "/save-svg", Some(&body));
    assert_eq!(st, 200, "{answer}");
    assert_eq!(fs::read_to_string(&figure).unwrap(), big);
    // L'export lit le même corps : jamais 413 (501 sans rsvg-convert).
    let (st, answer) = http(srv.port, "POST", "/export-png", Some(&body));
    assert_ne!(st, 413, "{answer}");
}
// --- HTTP Range / ETag / 304 (Porte : PDF/vidéo streamables + cache) -------

/// Fichier "vidéo" bidon — seule l'extension compte pour `is_video_path`,
/// qui route vers `serve_file_ranged` (plan Range/ETag).
fn write_ranged_fixture(srv: &Server, name: &str, bytes: &[u8]) -> String {
    fs::write(srv.root.join(name), bytes).unwrap();
    format!("http://127.0.0.1:{}/{name}", srv.port)
}

#[test]
fn range_bytes_0_9_returns_206_with_exact_window() {
    let srv = start_server();
    let url = write_ranged_fixture(&srv, "clip.mp4", b"0123456789ABCDEFGHIJ");
    let client = reqwest::blocking::Client::new();
    let resp = client
        .get(&url)
        .header("Range", "bytes=0-9")
        .send()
        .unwrap();
    assert_eq!(resp.status(), 206);
    assert_eq!(resp.headers().get("content-range").unwrap(), "bytes 0-9/20");
    let body = resp.bytes().unwrap();
    assert_eq!(body.len(), 10, "{body:?}");
    assert_eq!(&body[..], b"0123456789");
}

#[test]
fn project_and_raw_pdf_routes_share_range_cache_and_path_guards() {
    let server = start_server();
    fs::write(server.root.join("article.pdf"), b"0123456789ABCDEFGHIJ").unwrap();
    let base = format!("http://127.0.0.1:{}", server.port);
    let client = reqwest::blocking::Client::new();
    for route in ["/article.pdf", "/raw?path=article.pdf"] {
        let response = client.get(format!("{base}{route}")).header("Range", "bytes=10-14").send().unwrap();
        assert_eq!(response.status(), 206, "{route}");
        assert_eq!(response.headers()["content-type"], "application/pdf");
        let etag = response.headers()["etag"].clone();
        assert_eq!(&response.bytes().unwrap()[..], b"ABCDE");
        assert_eq!(client.get(format!("{base}{route}")).header("If-None-Match", etag).send().unwrap().status(), 304);
        assert_eq!(client.get(format!("{base}{route}")).header("Origin", "https://evil.example").send().unwrap().status(), 403);
        let head = client.head(format!("{base}{route}")).send().unwrap();
        assert_eq!(head.headers()["content-length"], "20"); assert!(head.bytes().unwrap().is_empty());
    }
    assert_eq!(client.get(format!("{base}/raw?path=../outside.pdf")).send().unwrap().status(), 404);
}

#[test]
fn reflow_concurrent_cold_requests_convert_once_and_head_never_converts() {
    use std::os::unix::fs::PermissionsExt;
    let tools = tempfile::tempdir().unwrap();
    let script = tools.path().join("pdftohtml"); let calls = tools.path().join("calls");
    let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/reflow/twocol.xml");
    fs::write(&script, "#!/bin/sh\nprintf 'run\\n' >> \"$ATELIER_TEST_CALLS\"\nsleep 0.15\ncat \"$ATELIER_TEST_XML\"\n").unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    let server = start_server_with(&[("ATELIER_PDFTOHTML",script.display().to_string()),
        ("ATELIER_TEST_CALLS",calls.display().to_string()), ("ATELIER_TEST_XML",fixture.display().to_string())]);
    fs::copy(reflow_fixture_pdf(), server.root.join("paper.pdf")).unwrap();
    assert_eq!(http(server.port,"HEAD","/reflow?path=paper.pdf",None).0,404);
    assert!(!calls.exists());
    std::thread::scope(|scope| {
        for _ in 0..8 {
            let port = server.port;
            scope.spawn(move || { let (status, body) = http(port,"GET","/reflow?path=paper.pdf",None); assert_eq!(status,200,"{body}"); });
        }
    });
    assert_eq!(fs::read_to_string(&calls).unwrap().lines().count(),1);
    for _ in 0..3 { assert_eq!(http(server.port,"HEAD","/reflow?path=paper.pdf",None).0,200); }
    assert_eq!(fs::read_to_string(&calls).unwrap().lines().count(),1);
}

#[test]
fn reflow_deadline_includes_pipes_inherited_by_a_helper_descendant() {
    use std::os::unix::fs::PermissionsExt;
    let tools = tempfile::tempdir().unwrap(); let script = tools.path().join("pdftohtml");
    fs::write(&script, "#!/bin/sh\nsleep 5 &\nexit 0\n").unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    let server = start_server_with(&[("ATELIER_PDFTOHTML", script.display().to_string()),
        ("ATELIER_PDFTOHTML_TIMEOUT_MS", "50".into())]);
    fs::copy(reflow_fixture_pdf(), server.root.join("paper.pdf")).unwrap();
    let started = Instant::now();
    let (status, body) = http(server.port, "GET", "/reflow?path=paper.pdf", None);
    assert_eq!(status, 502, "{body}"); assert!(body.contains("délai dépassé"));
    assert!(started.elapsed() < Duration::from_secs(2), "descendant must not retain the request");
}

#[test]
fn pdf_departure_cannot_be_undone_by_a_slower_post_from_the_same_reader() {
    let app_dir = tempfile::tempdir().unwrap();
    let server = start_server_with(&[("ATELIER_APP_DIR", app_dir.path().display().to_string())]);
    for rel in ["zotero/ABCD1234/paper.pdf", "article.pdf"] {
        let write = |reader: &str, seq: u64, note: &str| {
            let value = serde_json::json!({
                "rel": rel,
                "pdfWriter": {"reader": reader, "sequence": seq},
                "known": [], "annots": [{"id": reader, "note": note}]
            });
            http(server.port, "POST", "/pdfannot", Some(&value.to_string())).0
        };
        assert_eq!(write("reader-1", 3, "sortie"), 200);
        assert_eq!(write("reader-2", 1, "autre"), 200);
        assert_eq!(write("reader-1", 1, "retard"), 409);
        assert_eq!(write("reader-1", 3, "doublon"), 409);
        assert_eq!(write("reader-1", 0, "incorrect"), 400);
        let (status, text) = http(server.port, "GET", &format!("/pdfannot?rel={rel}"), None);
        assert_eq!(status, 200);
        let data: serde_json::Value = serde_json::from_str(&text).unwrap();
        let notes = data["annots"].as_array().unwrap();
        assert_eq!(notes.len(), 2);
        assert!(notes.iter().any(|n| n["note"] == "sortie"));
        assert!(notes.iter().any(|n| n["note"] == "autre"));
        assert_eq!(write("reader-1", 4, "suite"), 200);
    }
}

#[test]
fn pdf_concurrent_tex_editors_cannot_overwrite_or_remove_a_newer_note() {
    use serde_json::{Value, json};
    let app_dir = tempfile::tempdir().unwrap();
    let server = start_server_with(&[("ATELIER_APP_DIR", app_dir.path().display().to_string())]);
    let port = server.port;
    let post = |body: &Value| http(port, "POST", "/pdfannot", Some(&body.to_string())).0;
    for rel in ["zotero/ABCD1234/article.pdf", "article.pdf"] {
        let get = || {
            let (status, body) = http(port, "GET", &format!("/pdfannot?rel={rel}"), None);
            assert_eq!(status, 200);
            serde_json::from_str::<Value>(&body).unwrap()["annots"].clone()
        };
        let old = json!({"id":"a","memo":"ancien","page":3});
        let neighbour = json!({"id":"b","note":"voisine"});
        assert_eq!(post(&json!({"rel":rel,"annots":[old]})), 200);
        let expected = get()[0].clone();
        // Une autre note ajoutée entre GET et POST ne gêne aucun des deux éditeurs.
        assert_eq!(
            post(&json!({"rel":rel,"known":[],"annots":[neighbour]})),
            200
        );
        let edit = |memo: &str| {
            json!({"rel":rel,"known":["a"],"expectedAnnotation":expected,
            "annots":[{"id":"a","memo":memo,"page":3}]})
        };
        let left = edit("éditeur 1");
        let right = edit("éditeur 2");
        let gate = std::sync::Barrier::new(2);
        let send = |body: &Value| {
            gate.wait();
            post(body)
        };
        let (one, two) = std::thread::scope(|s| {
            let background = s.spawn(|| send(&left));
            let two = send(&right);
            (background.join().unwrap(), two)
        });
        assert!(matches!((one, two), (200, 409) | (409, 200)), "{one} {two}");
        let winner = if one == 200 { &left } else { &right };
        assert_eq!(post(winner), 200);
        let mut remove = json!({"rel":rel,"known":["a"],"expectedAnnotation":expected,"annots":[]});
        assert_eq!(post(&remove), 409);
        let current = get();
        assert_eq!(current.as_array().unwrap().len(), 2);
        assert!(current.as_array().unwrap().contains(&neighbour));
        assert!(current.as_array().unwrap().contains(&winner["annots"][0]));
        remove["expectedAnnotation"] = winner["annots"][0].clone();
        assert_eq!(post(&remove), 200);
        assert_eq!(post(&remove), 200);
        assert_eq!(post(winner), 409);
        assert_eq!(get(), json!([neighbour]));
        remove["known"] = json!(["b"]);
        assert_eq!(post(&remove), 400);
        assert_eq!(get(), json!([neighbour]));
    }
}

#[test]
fn pdf_departure_can_update_just_the_pending_ids_and_reject_ambiguous_requests() {
    use serde_json::{Value, json};
    let app_dir = tempfile::tempdir().unwrap();
    let server = start_server_with(&[("ATELIER_APP_DIR", app_dir.path().display().to_string())]);
    for rel in ["zotero/ABCD1234/paper.pdf", "article.pdf"] {
        let post = |body: &Value| http(server.port, "POST", "/pdfannot", Some(&body.to_string())).0;
        let get = || {
            let (status, text) = http(server.port, "GET", &format!("/pdfannot?rel={rel}"), None);
            assert_eq!(status, 200);
            serde_json::from_str::<Value>(&text).unwrap()["annots"].clone()
        };
        let first = json!({"id":"a","note":"voisin"});
        let initial = json!({
            "rel":rel, "pdfWriter":{"reader":"me","sequence":1},
            "annots":[first,{"id":2,"memo":"avant"},{"id":"x"}]
        });
        assert_eq!(post(&initial), 200);
        let mut packet = json!({
            "rel":rel,"pdfWriter":{"reader":"me","sequence":3,"partial":true},
            "annots":[{"id":2,"memo":"après"},{"id":"nouvelle"}]
        });
        assert_eq!(post(&packet), 400);
        packet["known"] = json!(["2"]);
        assert_eq!(post(&packet), 400);
        packet["known"] = json!(["2","x","nouvelle"]);
        packet["pdfWriter"]["partial"] = json!("true");
        assert_eq!(post(&packet), 400);
        assert_eq!(get(), initial["annots"]);
        packet["pdfWriter"]["partial"] = json!(true);
        assert_eq!(post(&packet), 200);
        let mut delayed = initial.clone();
        delayed["pdfWriter"]["sequence"] = json!(2);
        assert_eq!(post(&delayed), 409);
        assert_eq!(get(), json!([first,{"id":2,"memo":"après"},{"id":"nouvelle"}]));
    }
}

#[test]
fn annotation_migration_on_the_first_post_does_not_overwrite_the_confirmed_change() {
    use serde_json::{Value, json};
    let app_dir = tempfile::tempdir().unwrap();
    let server = start_server_with(&[("ATELIER_APP_DIR", app_dir.path().display().to_string())]);
    let local = server.root.join(".fig_thumbs/pdf_annots.json");
    fs::create_dir_all(local.parent().unwrap()).unwrap();
    let common = app_dir.path().join("pdf_annots.json");
    let rel = "zotero/ABCD1234/test.pdf";
    let other = "zotero/DCBA4321/autre.pdf";
    let untouched = r#"[{"id":1,"x":0.43300000000000005,"label":"\u00e9"}]"#;
    fs::write(&common, format!(r#"{{"zotero/EFGH5678/tiers.pdf":{untouched}}}"#)).unwrap();
    let replies = json!([{"id":"m1","at":7,"text":"réponse extérieure"}]);
    let hidden = json!({"id":"h","memo":"hors de la vue du lecteur"});
    let legacy = json!({rel:[{"id":"a","thread":replies}, hidden], other:[{"id":"b"}]});
    fs::write(&local, legacy.to_string()).unwrap();
    let request = json!({"rel":rel,"known":["a"],"annots":[{"id":"a","memo":"confirmée"}]});
    assert_eq!(
        http(server.port, "POST", "/pdfannot", Some(&request.to_string())).0,
        200
    );
    let persisted: Value = serde_json::from_slice(&fs::read(&common).unwrap()).unwrap();
    assert_eq!(persisted[rel], json!([{"id":"a","memo":"confirmée","thread":replies},hidden]));
    assert_eq!(persisted[other], json!([{"id":"b"}]));
    assert!(fs::read_to_string(&common).unwrap().contains(untouched));
    let (code, response) = http(server.port, "GET", &format!("/pdfannot?rel={rel}"), None);
    assert_eq!(code, 200);
    assert_eq!(serde_json::from_str::<Value>(&response).unwrap()["annots"], persisted[rel]);
}

#[test]
fn annotation_migration_failure_never_commits_an_unacknowledged_deletion() {
    use serde_json::{Value, json};
    let app_dir = tempfile::tempdir().unwrap();
    let server = start_server_with(&[("ATELIER_APP_DIR", app_dir.path().display().to_string())]);
    let local = server.root.join(".fig_thumbs/pdf_annots.json");
    fs::create_dir_all(local.parent().unwrap()).unwrap();
    let common = app_dir.path().join("pdf_annots.json");
    let rel = "zotero/ABCD1234/test.pdf";
    let legacy = json!({rel:[{"id":"a"},{"id":"b"}]});
    fs::write(&local, legacy.to_string()).unwrap();
    // Le nouveau fichier commun peut être créé. Le journal, déjà présent,
    // ne peut pas être sauvegardé tant que "backups" est un simple fichier.
    let blocker = app_dir.path().join("backups");
    fs::write(&blocker, b"").unwrap();
    fs::write(app_dir.path().join("pdf_annots_migrations.json"), b"{}").unwrap();
    let request = json!({"rel":rel,"removeIds":["a"]}).to_string();
    let remove = || http(server.port, "POST", "/pdfannot", Some(&request)).0;
    let persisted = || serde_json::from_slice::<Value>(&fs::read(&common).unwrap()).unwrap();
    assert_eq!(remove(), 500);
    assert_eq!(persisted(), legacy);
    fs::remove_file(&blocker).unwrap();
    assert_eq!(remove(), 200);
    let (code, response) = http(server.port, "GET", &format!("/pdfannot?rel={rel}"), None);
    assert_eq!(code, 200);
    assert_eq!(serde_json::from_str::<Value>(&response).unwrap()["annots"], json!([{"id":"b"}]));
    assert_eq!(persisted()[rel], json!([{"id":"b"}]));
}

#[test]
fn annotation_library_combines_large_and_small_stores_without_leaking_other_projects() {
    use serde_json::{Value, json};
    let app_dir = tempfile::tempdir().unwrap();
    let server = start_server_with(&[("ATELIER_APP_DIR", app_dir.path().display().to_string())]);
    let local = server.root.join(".fig_thumbs/pdf_annots.json");
    fs::create_dir_all(local.parent().unwrap()).unwrap();
    let common = app_dir.path().join("pdf_annots.json");
    let rel = "zotero/ABCD1234/test.pdf";
    let query = format!("/pdfannot?rel={rel}");
    let get = |url: &str| -> Value {
        let (status, body) = http(server.port, "GET", url, None);
        assert_eq!(status, 200);
        serde_json::from_str::<Value>(&body).unwrap()["annots"].take()
    };
    // Enregistrer la migration avant d'ajouter une entrée Zotero locale périmée.
    assert_eq!(get(&query), json!([]));
    for (a, b) in [(10, 160_000), (160_000, 10), (160_000, 160_000)] {
        let notes = json!([{"id": "local", "memo": "a".repeat(a)}]);
        let shared = json!([{
            "id": 123, "rects":[[0.1,0.3,0.2,0.1]],
            "thread":[{"id":"m1","by":"user","at":1,"text":"b".repeat(b)}]
        }]);
        fs::write(
            &local,
            json!({"article.pdf":notes,rel:[{"id":"ancien"}]}).to_string(),
        )
        .unwrap();
        fs::write(
            &common,
            serde_json::to_vec_pretty(&json!({
                rel:shared,"article.pdf":[{"id":"autre"}],"tex-comments:a.tex":[{"id":"privé"}]
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(get(&query), shared);
        assert_eq!(get("/pdfannot?rel=article.pdf"), notes);
        assert_eq!(
            get("/pdfannot-all"),
            json!({"article.pdf":notes,rel:shared})
        );
        let edit = json!({"rel":rel,"annots":[{"id":"123","memo":"corrigé"}],"known":["123"]});
        assert_eq!(
            http(server.port, "POST", "/pdfannot", Some(&edit.to_string())).0,
            200
        );
        let changed = get("/pdfannot-all");
        assert_eq!(changed[rel][0]["thread"], shared[0]["thread"]);
        assert_eq!(changed[rel][0]["memo"], "corrigé");
        assert_eq!(changed["article.pdf"], notes);
    }
}

#[test]
fn cached_annotations_see_external_writes_and_keep_concurrent_document_updates() {
    let app_dir = tempfile::tempdir().unwrap();
    let server = start_server_with(&[("ATELIER_APP_DIR", app_dir.path().display().to_string())]);
    let rel = "zotero/ABCD1234/paper.pdf";
    assert_eq!(http(server.port, "GET", &format!("/pdfannot?rel={rel}"), None).0, 200);
    fs::write(app_dir.path().join("pdf_annots.json"), format!(r#"{{"{rel}":[{{"id":"external"}}]}}"#)).unwrap();
    assert!(http(server.port, "GET", &format!("/pdfannot?rel={rel}"), None).1.contains("external"));
    std::thread::scope(|scope| {
        for n in 0..8 {
            let port = server.port;
            scope.spawn(move || {
                let body = format!(r#"{{"rel":"zotero/ABCD1234/paper{n}.pdf","annots":[{{"id":"note{n}"}}]}}"#);
                assert_eq!(http(port,"POST","/pdfannot",Some(&body)).0,200);
            });
        }
    });
    let store: serde_json::Value = serde_json::from_slice(&fs::read(app_dir.path().join("pdf_annots.json")).unwrap()).unwrap();
    assert_eq!(store.as_object().unwrap().len(),9);
    assert_eq!(store[rel][0]["id"],"external");
}

#[test]
fn head_request_reports_accept_ranges_and_length_with_empty_body() {
    let srv = start_server();
    let url = write_ranged_fixture(&srv, "clip.mp4", b"0123456789ABCDEFGHIJ");
    let client = reqwest::blocking::Client::new();
    let resp = client.head(&url).send().unwrap();
    assert_eq!(resp.status(), 200);
    assert_eq!(resp.headers().get("accept-ranges").unwrap(), "bytes");
    assert_eq!(resp.headers().get("content-length").unwrap(), "20");
    assert!(resp.bytes().unwrap().is_empty());
}

#[test]
fn if_none_match_round_trip_returns_304() {
    let srv = start_server();
    let url = write_ranged_fixture(&srv, "clip.mp4", b"0123456789ABCDEFGHIJ");
    let client = reqwest::blocking::Client::new();
    let first = client.get(&url).send().unwrap();
    assert_eq!(first.status(), 200);
    let etag = first
        .headers()
        .get("etag")
        .expect("ETag manquant")
        .to_str()
        .unwrap()
        .to_string();
    let second = client
        .get(&url)
        .header("If-None-Match", etag)
        .send()
        .unwrap();
    assert_eq!(second.status(), 304);
}

#[test]
fn range_out_of_bounds_is_416() {
    let srv = start_server();
    let url = write_ranged_fixture(&srv, "clip.mp4", b"0123456789ABCDEFGHIJ");
    let client = reqwest::blocking::Client::new();
    let resp = client
        .get(&url)
        .header("Range", "bytes=1000-2000")
        .send()
        .unwrap();
    assert_eq!(resp.status(), 416);
    assert_eq!(resp.headers().get("content-range").unwrap(), "bytes */20");
}

#[test]
fn static_asset_etag_304_round_trip_for_non_html() {
    let srv = start_server();
    let base = format!("http://127.0.0.1:{}", srv.port);
    let client = reqwest::blocking::Client::new();
    let first = client.get(format!("{base}/tiny.png")).send().unwrap();
    assert_eq!(first.status(), 200);
    let etag = first
        .headers()
        .get("etag")
        .expect("ETag manquant sur /tiny.png")
        .to_str()
        .unwrap()
        .to_string();
    let second = client
        .get(format!("{base}/tiny.png"))
        .header("If-None-Match", &etag)
        .send()
        .unwrap();
    assert_eq!(second.status(), 304);
}

/// Contrat HTTP du lecteur : page de reprise et annotations de Zotero ; et le
/// sélecteur de citations du Word, sur une base encore ouverte en WAL.
#[test]
fn zotero_position_annotations_et_recherche() {
    let dir = tempfile::tempdir().unwrap();
    let base = atelier_zotero::essai::bibliotheque(&dir.path().join("Zotero"));
    base.executer("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
    let app = dir.path().join("app");
    let srv = start_server_with(&[
        ("ATELIER_ZOTERO_DIR", base.dossier.to_string_lossy().into_owned()),
        ("ATELIER_APP_DIR", app.to_string_lossy().into_owned()),
    ]);
    let json = |(status, body): (u16, String)| -> serde_json::Value {
        assert_eq!(status, 200, "{body}");
        serde_json::from_str(&body).unwrap()
    };
    let get = |url: &str| json(http(srv.port, "GET", url, None));

    // Le PDF a un « é » et des espaces dans son nom, comme dans la vraie vie.
    let regel = "/pdf-position?file=zotero%2FPDFREGEL%2FSolberg%20et%20Nakamura%20-%202022%20-%20Refreezing.pdf";
    assert_eq!(get(regel), serde_json::json!({"page": 3, "pages": 12, "y": 0.0, "when": 1_767_000_000}), "la page de Zotero");
    let autre = "/pdf-position?file=zotero%2FPDFALBED%2F%C3%A9t%C3%A9.pdf";
    assert_eq!(get(autre), serde_json::json!({}));
    let corps = r#"{"file":"zotero/PDFALBED/été.pdf","page":4,"pages":9,"y":0.25}"#;
    assert_eq!(json(http(srv.port, "POST", "/pdf-position", Some(corps))), serde_json::json!({"ok": true}));
    let lue = get(autre);
    assert_eq!((&lue["page"], &lue["pages"], &lue["y"]), (&4.into(), &9.into(), &0.25.into()));
    assert!(lue["when"].as_i64().unwrap() > 1_700_000_000);
    for (corps, attendu) in [(r#"{"file":"../x.pdf","page":1}"#, 400), (r#"{"file":"zotero/PDFALBED/a.pdf","page":0}"#, 400)] {
        assert_eq!(http(srv.port, "POST", "/pdf-position", Some(corps)).0, attendu, "{corps}");
    }
    assert_eq!(http(srv.port, "GET", "/pdf-position?file=chapitre.pdf", None).0, 400);

    // La référence d'un article : la fiche de la bibliothèque, ou rien.
    let citee = |texte: &str| json(http(srv.port, "POST", "/zotero-reference", Some(&serde_json::json!({"text": texte}).to_string())))["item"].clone();
    let fiche = citee("Solberg, I. and Nakamura, H. (2022): Refreezing of meltwater in a cold firn pack, J. Glaciol.");
    assert_eq!((&fiche["ref"], &fiche["year"], &fiche["authors"]), (&"REGEL022".into(), &"2022".into(), &serde_json::json!(["Solberg", "Nakamura"])));
    assert!(citee("Marin, C. (2019): Un article qu'on n'a pas, J. Glaciol.").is_null());
    let court = Some(r#"{"text":"Solberg"}"#);
    assert_eq!(http_with_origin(srv.port, "POST", "/zotero-reference", court, Some("https://evil.example")).0, 403);
    assert_eq!(http(srv.port, "POST", "/zotero-reference", Some(&serde_json::json!({"text": "a".repeat(5000)}).to_string())).0, 400);
    assert_eq!(http_with_origin(srv.port, "POST", "/pdf-position", Some(corps), Some("https://evil.example")).0, 403);

    let annots = get("/zotero-annots?file=zotero%2FPDFREGEL%2FSolberg%20et%20Nakamura%20-%202022%20-%20Refreezing.pdf");
    let liste = annots["annotations"].as_array().unwrap();
    assert_eq!(liste.len(), 3, "l'annotation muette se dessine, la jetée non");
    assert_eq!(liste[2], serde_json::json!({
        "id": "ANNOT001", "page": 3, "label": "3", "type": "highlight", "text": "refreezing retained 44 % of the meltwater",
        "note": "Comparer avec nos carottes", "color": "#ffd400", "rects": [[72.0, 600.0, 300.0, 612.0]]
    }));
    assert_eq!(get("/zotero-annots?file=zotero%2FINCONNUE%2Fx.pdf"), serde_json::json!({"annotations": []}));

    // Les auteurs dans l'ordre, puis une notice qui n'est que dans le journal.
    let items = get("/zotero-items?q=cold%20firn");
    let item = &items["items"][0];
    assert_eq!((&item["creators"], &item["citeKey"], &item["fav"]), (&"Solberg, Nakamura".into(), &"solberg2022".into(), &false.into()));
    base.notice("journalArticle", "JOURNAL1", &[("title", "Seulement dans le journal")]);
    assert_eq!(get("/zotero-items?q=seulement")["items"][0]["key"], "JOURNAL1");
    base.executer("PRAGMA wal_checkpoint(TRUNCATE)");
    drop(base);
    assert_eq!(get("/zotero-items?q=seulement")["items"].as_array().unwrap().len(), 1, "Zotero fermé");
    assert_eq!(get("/zotero-items?collection=1")["items"].as_array().unwrap().len(), 1);
    assert_eq!(get("/zotero-items?collection=rien")["items"], serde_json::json!([]));
    assert_eq!(get("/zotero-collections")["collections"][0], serde_json::json!({"id": 2, "name": "Firn", "parent": 1}));
}

/// Route Zotero PDF de bout en bout : le serveur est lancé avec
/// `ATELIER_ZOTERO_DIR` pointant vers une fixture (env passé au process
/// enfant — jamais `std::env::set_var` en process, cf. leçon
/// rust-tests-env-var-race). Vérifie Range → 206 + ETag valide.
#[test]
fn zotero_pdf_route_serves_range_and_etag() {
    let zdir = std::env::temp_dir().join(format!(
        "atelier-zotero-fixture-{}-{}",
        std::process::id(),
        FIXTURE_SEQUENCE.fetch_add(1, Ordering::Relaxed),
    ));
    let storage = zdir.join("storage").join("ABCD1234");
    fs::create_dir_all(&storage).unwrap();
    let pdf_bytes = b"%PDF-1.4 fixture bytes for the zotero range route test".to_vec();
    fs::write(storage.join("paper.pdf"), &pdf_bytes).unwrap();

    let srv = start_server_with(&[("ATELIER_ZOTERO_DIR", zdir.to_string_lossy().to_string())]);
    let client = reqwest::blocking::Client::new();
    let url = format!("http://127.0.0.1:{}/zotero/ABCD1234/paper.pdf", srv.port);
    let resp = client
        .get(&url)
        .header("Range", "bytes=0-9")
        .send()
        .unwrap();
    assert_eq!(resp.status(), 206, "route zotero-pdf attendue en 206");
    assert!(resp.headers().get("etag").is_some(), "ETag attendu");
    let content_range = resp
        .headers()
        .get("content-range")
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    assert!(content_range.starts_with("bytes 0-9/"), "{content_range}");
    let body = resp.bytes().unwrap();
    assert_eq!(&body[..], &pdf_bytes[..10]);

    let _ = fs::remove_dir_all(&zdir);
}

fn reflow_fixture_pdf() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/reflow/twocol.pdf")
}

#[test]
fn reflow_analyse_un_pdf_du_projet_et_le_met_en_cache() {
    let server = start_server();
    fs::copy(reflow_fixture_pdf(), server.root.join("twocol.pdf")).unwrap();
    let (status, body) = http(server.port, "HEAD", "/reflow?path=twocol.pdf", None);
    assert_eq!(
        status, 404,
        "pas de cache avant la première analyse: {body}"
    );
    let (status, body) = http(server.port, "GET", "/reflow?path=twocol.pdf", None);
    assert_eq!(status, 200, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    // REFLOW_VERSION courant (à monter avec la constante de reflow.rs :
    // c'est elle qui périme les caches quand une heuristique change).
    assert_eq!(v["version"], 3);
    assert!(v["blocks"].as_array().unwrap().len() >= 8);
    assert!(
        v["blocks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["kind"] == "heading")
    );
    let cache_dir = server.root.join(".fig_thumbs/reflow");
    let cached: Vec<_> = fs::read_dir(&cache_dir).unwrap().flatten()
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json")).collect();
    assert_eq!(cached.len(), 1);
    let mtime1 = cached[0].metadata().unwrap().modified().unwrap();
    thread::sleep(Duration::from_millis(1100));
    let (status, _) = http(server.port, "HEAD", "/reflow?path=twocol.pdf", None);
    assert_eq!(status, 200);
    let (status, body2) = http(server.port, "GET", "/reflow?path=twocol.pdf", None);
    assert_eq!(status, 200);
    assert_eq!(body, body2, "2e réponse identique (cache)");
    let mtime2 = fs::metadata(cached[0].path()).unwrap().modified().unwrap();
    assert_eq!(mtime1, mtime2, "le cache n'a pas été réécrit");
}

#[test]
fn reflow_refuse_hors_projet_et_signale_pdftohtml_absent() {
    let server = start_server_with(&[("ATELIER_PDFTOHTML", "/nonexistent/pdftohtml".to_string())]);
    fs::copy(reflow_fixture_pdf(), server.root.join("twocol.pdf")).unwrap();
    let (status, _) = http(server.port, "GET", "/reflow?path=../etc/passwd", None);
    assert_eq!(status, 403);
    let (status, _) = http(server.port, "GET", "/reflow?path=missing.pdf", None);
    assert_eq!(status, 404);
    let (status, body) = http(server.port, "GET", "/reflow?path=twocol.pdf", None);
    assert_eq!(status, 502, "{body}");
    assert!(body.contains("pdftohtml"));
}

/// `pdftohtml` qui ne rend jamais la main : le handler doit le tuer et
/// répondre 502 plutôt que retenir un thread bloquant indéfiniment. L'échéance
/// est raccourcie par l'environnement PASSÉ AU SERVEUR (jamais par une mutation
/// d'env dans ce test, qui serait une course avec les autres).
#[test]
fn reflow_tue_un_pdftohtml_qui_traine_et_repond_502() {
    let sleeper =
        std::env::temp_dir().join(format!("atelier-pdftohtml-sleep-{}", std::process::id()));
    fs::write(&sleeper, "#!/bin/sh\nsleep 120\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&sleeper, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let server = start_server_with(&[
        ("ATELIER_PDFTOHTML", sleeper.to_string_lossy().to_string()),
        ("ATELIER_PDFTOHTML_TIMEOUT_MS", "400".to_string()),
    ]);
    fs::copy(reflow_fixture_pdf(), server.root.join("twocol.pdf")).unwrap();
    let started = Instant::now();
    let (status, body) = http(server.port, "GET", "/reflow?path=twocol.pdf", None);
    assert_eq!(status, 502, "{body}");
    assert!(body.contains("délai dépassé"), "{body}");
    assert!(
        started.elapsed() < Duration::from_secs(30),
        "le handler a attendu la fin du processus au lieu de le tuer"
    );
    let _ = fs::remove_file(&sleeper);
}

#[test]
fn reflow_sert_un_pdf_zotero() {
    let zotero = std::env::temp_dir().join(format!("atelier-reflow-zotero-{}", std::process::id()));
    let storage = zotero.join("storage/ABCD1234");
    fs::create_dir_all(&storage).unwrap();
    fs::copy(reflow_fixture_pdf(), storage.join("paper.pdf")).unwrap();
    let server = start_server_with(&[("ATELIER_ZOTERO_DIR", zotero.to_string_lossy().to_string())]);
    let (status, body) = http(
        server.port,
        "GET",
        "/reflow?path=zotero/ABCD1234/paper.pdf",
        None,
    );
    assert_eq!(status, 200, "{body}");
    assert!(body.contains("\"blocks\""));
    let _ = fs::remove_dir_all(&zotero);
}

#[test]
fn stale_gallery_state_preserves_favorites_changed_on_phone() {
    let srv = start_server();
    assert_eq!(http(srv.port, "POST", "/state", Some(r#"{"favs":["old.pdf"]}"#)).0, 200);
    assert_eq!(http(srv.port, "POST", "/favorite", Some(r#"{"rel":"phone.py","on":true}"#)).0, 200);
    assert_eq!(http(srv.port, "POST", "/favorite", Some(r#"{"rel":"old.pdf","on":false}"#)).0, 200);
    assert_eq!(http(srv.port, "POST", "/state", Some(r#"{"favsBase":["old.pdf"],"favs":["old.pdf","mac.py"],"ratings":{"figure.pdf":4}}"#)).0, 200);
    let (_, body) = http(srv.port, "GET", "/state", None);
    let value: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(value["favs"], serde_json::json!(["mac.py","phone.py"]));
    assert_eq!(value["ratings"]["figure.pdf"], 4);
}

#[test]
fn pdf_save_with_known_keeps_a_highlight_added_meanwhile_and_moves_the_stamp() {
    let app_dir = tempfile::tempdir().unwrap();
    let srv = start_server_with(&[(
        "ATELIER_APP_DIR",
        app_dir.path().to_string_lossy().to_string(),
    )]);
    let rel = "zotero/ABCD1234/article.pdf";
    let stamp_query = "/pdfannot-stamp?rel=zotero%2FABCD1234%2Farticle.pdf";
    let stamp = |body: &str| -> u64 {
        serde_json::from_str::<serde_json::Value>(body).unwrap()["stamp"]
            .as_u64()
            .unwrap()
    };
    let (status, body) = http(srv.port, "GET", stamp_query, None);
    assert_eq!(status, 200, "{body}");
    assert_eq!(stamp(&body), 0, "no store yet");

    // Le lecteur a vu « a » ; le MCP pose « c » directement dans le store.
    let post = |annots: &str, known: &str| {
        let payload = format!(r#"{{"rel":"{rel}","known":{known},"annots":{annots}}}"#);
        http(srv.port, "POST", "/pdfannot", Some(&payload))
    };
    assert_eq!(post(r#"[{"id":"a"}]"#, "[]").0, 200);
    let store_path = app_dir.path().join("pdf_annots.json");
    let mut store: serde_json::Value =
        serde_json::from_slice(&fs::read(&store_path).unwrap()).unwrap();
    store[rel]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({"id": "c", "text": "posé par Claude"}));
    fs::write(&store_path, serde_json::to_vec(&store).unwrap()).unwrap();
    let (_, body) = http(srv.port, "GET", stamp_query, None);
    assert!(stamp(&body) > 0);

    // Sa sauvegarde suivante (il ignore « c ») ne l'efface pas.
    assert_eq!(post(r#"[{"id":"a","note":"x"},{"id":"b"}]"#, r#"["a"]"#).0, 200);
    let (_, body) = http(
        srv.port,
        "GET",
        "/pdfannot?rel=zotero%2FABCD1234%2Farticle.pdf",
        None,
    );
    assert!(body.contains("posé par Claude"), "{body}");
    assert!(body.contains(r#""b""#), "{body}");

    // Une suppression voulue (id vu, absent) passe toujours.
    assert_eq!(post(r#"[{"id":"a"}]"#, r#"["a","b","c"]"#).0, 200);
    let (_, body) = http(
        srv.port,
        "GET",
        "/pdfannot?rel=zotero%2FABCD1234%2Farticle.pdf",
        None,
    );
    assert!(!body.contains("posé par Claude"), "{body}");
}

// ---------------------------------------------------------------------------
// LaTeX sans MacTeX : SyncTeX lu en Rust, tectonic téléchargé au besoin
// ---------------------------------------------------------------------------

fn synctex_fixture() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/synctex")
}

/// Première réponse enregistrée du CLI dont les premiers champs valent `prefix`.
fn cli_answer(prefix: &[&str]) -> Vec<String> {
    let answers = fs::read_to_string(synctex_fixture().join("pdflatex/cli_answers.tsv")).unwrap();
    answers
        .lines()
        .map(|l| l.split('\t').map(str::to_owned).collect::<Vec<_>>())
        .find(|f| f.len() >= prefix.len() && f.iter().zip(prefix).all(|(a, b)| a == b))
        .unwrap_or_else(|| panic!("pas de réponse enregistrée pour {prefix:?}"))
}

#[test]
fn synctex_route_answers_like_the_cli_without_it() {
    let srv = start_server();
    // Projet compilé ailleurs (/compil/pdflatex) puis ouvert ici : sources,
    // `main.synctex.gz`, et pas même le PDF (seul le SyncTeX compte).
    let fixture = synctex_fixture();
    fs::create_dir_all(srv.root.join("chapitres")).unwrap();
    fs::copy(fixture.join("main.tex"), srv.root.join("main.tex")).unwrap();
    fs::copy(
        fixture.join("chapitres/methode.tex"),
        srv.root.join("chapitres/methode.tex"),
    )
    .unwrap();
    fs::copy(
        fixture.join("pdflatex/main.synctex.gz"),
        srv.root.join("main.synctex.gz"),
    )
    .unwrap();
    let json = |body: &str| serde_json::from_str::<serde_json::Value>(body).unwrap();

    // Source → PDF, depuis le sous-fichier `\input`.
    let want = cli_answer(&["view", "chapitres/methode.tex", "7"]);
    let (st, body) = http(
        srv.port,
        "POST",
        "/synctex",
        Some(r#"{"dir":"view","tex":"chapitres/methode.tex","pdf":"main.pdf","line":7}"#),
    );
    assert_eq!(st, 200, "{body}");
    let got = json(&body);
    assert_eq!(
        got["page"],
        serde_json::json!(want[3].parse::<i64>().unwrap()),
        "{body}"
    );
    for (key, value) in [("x", &want[4]), ("y", &want[5])] {
        let expected: f64 = value.parse().unwrap();
        assert!(
            (got[key].as_f64().unwrap() - expected).abs() < 0.01,
            "{body}"
        );
    }

    // PDF → source.
    let want = cli_answer(&["edit", "2", "105", "155"]);
    let (st, body) = http(
        srv.port,
        "POST",
        "/synctex",
        Some(r#"{"dir":"edit","tex":"main.tex","pdf":"main.pdf","page":2,"x":105,"y":155}"#),
    );
    assert_eq!(st, 200, "{body}");
    let got = json(&body);
    assert_eq!(
        got["line"],
        serde_json::json!(want[4].parse::<i64>().unwrap()),
        "{body}"
    );
    assert_eq!(got["input"], serde_json::json!(want[5]), "{body}");
    // Cette réponse appartient à `chapitres/methode.tex`, alors que la requête
    // nomme `main.tex` : le serveur doit le signaler et donner le chemin à
    // ouvrir, ré-ancré sur la racine du projet (le projet a bougé depuis la
    // compilation : `/compil/pdflatex` n'existe plus ici).
    assert_eq!(got["sameFile"], serde_json::json!(false), "{body}");
    // Le serveur travaille sur la racine résolue (`/private/var/…` sur Mac).
    assert_eq!(
        got["source"],
        serde_json::json!(fs::canonicalize(&srv.root)
            .unwrap()
            .join("chapitres/methode.tex")
            .to_string_lossy()
            .into_owned()),
        "{body}"
    );

    // Depuis le sous-fichier lui-même, la même réponse est « le fichier ouvert ».
    let (st, body) = http(
        srv.port,
        "POST",
        "/synctex",
        Some(r#"{"dir":"edit","tex":"chapitres/methode.tex","pdf":"main.pdf","page":2,"x":105,"y":155}"#),
    );
    assert_eq!(st, 200, "{body}");
    let got = json(&body);
    assert_eq!(got["sameFile"], serde_json::json!(true), "{body}");
    assert_eq!(got["line"], serde_json::json!(13), "{body}");

    // Pas de SyncTeX à côté de ce PDF : « no match », comme le CLI muet.
    let (st, body) = http(
        srv.port,
        "POST",
        "/synctex",
        Some(r#"{"dir":"view","tex":"main.tex","pdf":"autre.pdf","line":3}"#),
    );
    assert_eq!(
        (st, json(&body)),
        (200, serde_json::json!({"error": "no match"}))
    );
    let (st, _) = http(
        srv.port,
        "POST",
        "/synctex",
        Some(r#"{"dir":"view","tex":"../dehors.tex","pdf":"main.pdf","line":3}"#),
    );
    assert_eq!(st, 403);
}

#[test]
fn synctex_edit_opens_the_project_file_when_the_pdf_sits_in_a_subfolder() {
    let srv = start_server();
    // Manuscrit rangé dans `manuscrit/` (PDF et SyncTeX à côté de main.tex),
    // compilé ailleurs (`/compil/pdflatex`). La racine du projet ne contient
    // PAS `chapitres/methode.tex` : seul le dossier du PDF le connaît.
    let fixture = synctex_fixture();
    let book = srv.root.join("manuscrit");
    fs::create_dir_all(book.join("chapitres")).unwrap();
    fs::copy(fixture.join("main.tex"), book.join("main.tex")).unwrap();
    fs::copy(
        fixture.join("chapitres/methode.tex"),
        book.join("chapitres/methode.tex"),
    )
    .unwrap();
    fs::copy(
        fixture.join("pdflatex/main.synctex.gz"),
        book.join("main.synctex.gz"),
    )
    .unwrap();
    let ask = || {
        http(
            srv.port,
            "POST",
            "/synctex",
            Some(
                r#"{"dir":"edit","tex":"manuscrit/main.tex","pdf":"manuscrit/main.pdf","page":2,"x":105,"y":155}"#,
            ),
        )
    };
    let (st, body) = ask();
    assert_eq!(st, 200, "{body}");
    let got: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(got["sameFile"], serde_json::json!(false), "{body}");
    assert_eq!(
        got["source"],
        serde_json::json!(fs::canonicalize(&book)
            .unwrap()
            .join("chapitres/methode.tex")
            .to_string_lossy()),
        "ré-ancré sur le dossier du PDF, pas sur la racine : {body}"
    );

    // Fichier absent du projet (supprimé, ou `.sty` de la distribution) :
    // pas de chemin à ouvrir plutôt qu'un chemin inventé.
    fs::remove_file(book.join("chapitres/methode.tex")).unwrap();
    let (st, body) = ask();
    assert_eq!(st, 200, "{body}");
    let got: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(got["sameFile"], serde_json::json!(false), "{body}");
    assert_eq!(got["source"], serde_json::Value::Null, "{body}");
}

/// Archive au format des releases tectonic : une seule entrée `tectonic`.
fn fake_tectonic_archive() -> Vec<u8> {
    // Faux tectonic : note ses arguments et écrit un PDF.
    let script = b"#!/bin/sh\necho \"$@\" > tectonic-args.txt\necho '%PDF-1.4' > main.pdf\necho '%%EOF' >> main.pdf\n";
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    {
        let mut builder = tar::Builder::new(&mut gz);
        let mut header = tar::Header::new_gnu();
        header.set_size(script.len() as u64);
        header.set_mode(0o755);
        header.set_cksum();
        builder
            .append_data(&mut header, "tectonic", &script[..])
            .unwrap();
        builder.finish().unwrap();
    }
    gz.finish().unwrap()
}

/// Serveur HTTP local qui sert `body` et compte les requêtes.
fn serve_archive(body: Vec<u8>) -> (String, std::sync::Arc<AtomicU64>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/tectonic.tar.gz", listener.local_addr().unwrap());
    let hits = std::sync::Arc::new(AtomicU64::new(0));
    let counter = hits.clone();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            counter.fetch_add(1, Ordering::SeqCst);
            let mut request = [0u8; 4096];
            let _ = stream.read(&mut request);
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(&body);
        }
    });
    (url, hits)
}

/// PATH sans latexmk ni tectonic (seulement `which`, dont se sert la
/// découverte) ; `None` si la machine a MacTeX à son chemin fixe, que la
/// découverte trouve quel que soit le PATH.
fn path_without_tex(dir: &std::path::Path) -> Option<String> {
    if std::path::Path::new("/Library/TeX/texbin/latexmk").exists() {
        return None;
    }
    let which = std::env::var("PATH")
        .unwrap_or_default()
        .split(':')
        .map(|d| PathBuf::from(d).join("which"))
        .find(|p| p.is_file())?;
    fs::create_dir_all(dir).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(which, dir.join("which")).unwrap();
    Some(dir.display().to_string())
}

#[test]
fn compile_downloads_tectonic_once_when_no_tex_is_installed() {
    let tools = tempfile::tempdir().unwrap();
    let Some(path) = path_without_tex(&tools.path().join("bin")) else {
        return;
    };
    let archive = fake_tectonic_archive();
    let sha = {
        use sha2::{Digest, Sha256};
        hex::encode(Sha256::digest(&archive))
    };
    let (url, hits) = serve_archive(archive);
    let app = tools.path().join("app");
    let srv = start_server_with(&[
        ("PATH", path),
        ("ATELIER_APP_DIR", app.display().to_string()),
        ("ATELIER_TECTONIC_URL", url),
        ("ATELIER_TECTONIC_SHA256", sha),
    ]);
    fs::write(srv.root.join("main.tex"), "\\documentclass{article}\n").unwrap();
    for _ in 0..2 {
        let (st, body) = http(srv.port, "POST", "/compile", Some(r#"{"path":"main.tex"}"#));
        assert_eq!(st, 200, "{body}");
        assert!(body.contains("\"ok\":true"), "{body}");
    }
    // Téléchargé une fois, rangé à l'emplacement partagé avec Réglages.
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    assert!(app.join("tools/tectonic-0.17.0/tectonic").is_file());
    let args = fs::read_to_string(srv.root.join("tectonic-args.txt")).unwrap();
    assert_eq!(args.trim(), "-X compile --synctex ./main.tex");
}

/// latexmk factice : annonce une passe, expédie trois pages, attend, puis
/// écrit le PDF (ou échoue sans le toucher si `fail` existe). Comme le vrai,
/// il ne recompile pas un document déjà en échec : il le redit en une ligne.
#[cfg(unix)]
fn fake_latexmk(bin: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    let script = bin.join("latexmk");
    fs::write(
        &script,
        "#!/bin/sh\n\
         if [ -e fail ] && [ -e main.log ]; then\n\
           echo \"Latexmk: Nothing to do for './main.tex'.\"\n\
           echo 'Collected error summary (may duplicate other messages):'\n\
           echo '  pdflatex: gave an error in previous invocation of latexmk.'\n\
           exit 12\n\
         fi\n\
         echo \"$max_print_line $*\" > latexmk-args.txt\n\
         echo \"Run number 1 of rule 'pdflatex'\"\n\
         echo '(./main.aux) [1] [2] [3]'\n\
         /bin/sleep 1.5\n\
         if [ -e fail ]; then\n\
           log='(./main.tex (./chapitres/un.tex\\n./chapitres/un.tex:4: Undefined control sequence.\\nl.4 \\134oops\\n'\n\
           printf \"$log\" > main.log; printf \"$log\"\n\
           echo 'Transcript written on main.log.'; exit 12\n\
         fi\n\
         echo '%PDF-1.4' > main.pdf\n\
         if [ ! -e truncated ]; then echo '%%EOF' >> main.pdf; fi\n",
    )
    .unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(unix)]
#[test]
fn un_succes_du_compilateur_ne_valide_pas_un_pdf_tronque() {
    let tools = tempfile::tempdir().unwrap();
    let bin = tools.path().join("bin");
    let Some(path) = path_without_tex(&bin) else {
        return;
    };
    fake_latexmk(&bin);
    let srv = start_server_with(&[("PATH", path)]);
    fs::write(srv.root.join("main.tex"), "\\documentclass{article}\n").unwrap();
    let original = b"%PDF-1.7\nancienne edition\n%%EOF\n";
    fs::write(srv.root.join("main.pdf"), original).unwrap();
    fs::write(srv.root.join("main.synctex.gz"), b"reperes").unwrap();
    fs::write(srv.root.join("truncated"), "").unwrap();
    let (st, body) = http(srv.port, "POST", "/compile", Some(r#"{"path":"main.tex"}"#));
    assert_eq!(st, 200, "{body}");
    let got: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(got["ok"], false, "{body}");
    assert!(got["pdf"].is_null(), "{body}");
    assert_ne!(got["stale"], true, "{body}");
    assert!(got["error"].as_str().unwrap().contains("sans PDF complet"), "{body}");
    let diagnostic = got["issues"].as_array().unwrap().last().unwrap();
    let (_, dir) = diagnostic["message"].as_str().unwrap().split_once("conservée dans ").unwrap();
    let dir = std::path::Path::new(dir);
    assert_eq!(fs::read(dir.join("main.pdf")).unwrap(), original);
    assert_eq!(fs::read(dir.join("main.synctex.gz")).unwrap(), b"reperes");
}

#[cfg(unix)]
#[test]
fn un_pdf_qui_est_un_lien_se_compile_sans_perdre_le_lien() {
    let tools = tempfile::tempdir().unwrap();
    let bin = tools.path().join("bin");
    let Some(path) = path_without_tex(&bin) else {
        return;
    };
    fake_latexmk(&bin);
    let srv = start_server_with(&[("PATH", path)]);
    fs::write(srv.root.join("main.tex"), "\\documentclass{article}\n").unwrap();
    let elsewhere = tools.path().join("remise.pdf");
    fs::write(&elsewhere, b"%PDF-1.7\nancienne edition\n%%EOF\n").unwrap();
    std::os::unix::fs::symlink(&elsewhere, srv.root.join("main.pdf")).unwrap();
    let (st, body) = http(srv.port, "POST", "/compile", Some(r#"{"path":"main.tex"}"#));
    assert_eq!(st, 200, "{body}");
    let got: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(got["ok"], true, "{body}");
    assert_eq!(fs::read_link(srv.root.join("main.pdf")).unwrap(), elsewhere);
    assert_eq!(fs::read(&elsewhere).unwrap(), b"%PDF-1.4\n%%EOF\n");
}

#[cfg(unix)]
#[test]
fn compile_publishes_live_progress_and_flags_a_kept_pdf() {
    let json = |body: &str| serde_json::from_str::<serde_json::Value>(body).unwrap();
    let tools = tempfile::tempdir().unwrap();
    let bin = tools.path().join("bin");
    let Some(path) = path_without_tex(&bin) else {
        return;
    };
    fake_latexmk(&bin);
    let srv = start_server_with(&[("PATH", path)]);
    fs::write(srv.root.join("main.tex"), "\\documentclass{article}\n").unwrap();
    let (st, body) = http(srv.port, "GET", "/compile/progress?path=main.tex", None);
    assert_eq!(
        (st, json(&body)["running"].clone()),
        (200, serde_json::json!(false)),
        "{body}"
    );

    let port = srv.port;
    let compile =
        std::thread::spawn(move || http(port, "POST", "/compile", Some(r#"{"path":"main.tex"}"#)));
    let mut seen = serde_json::Value::Null;
    for _ in 0..40 {
        std::thread::sleep(std::time::Duration::from_millis(50));
        let (_, body) = http(srv.port, "GET", "/compile/progress?path=main.tex", None);
        let got = json(&body);
        if got["page"] == serde_json::json!(3) {
            seen = got;
            break;
        }
    }
    assert_eq!(seen["running"], serde_json::json!(true), "{seen}");
    assert_eq!(
        (seen["pass"].clone(), seen["stage"].clone()),
        (serde_json::json!(1), serde_json::json!("tex")),
        "{seen}"
    );
    let (st, body) = compile.join().unwrap();
    assert_eq!(st, 200, "{body}");
    assert_eq!(json(&body)["ok"], serde_json::json!(true), "{body}");
    let (_, body) = http(srv.port, "GET", "/compile/progress?path=main.tex", None);
    assert_eq!(json(&body)["running"], serde_json::json!(false), "{body}");

    // Échec sans réécriture du PDF : la réponse dit que l'aperçu reste valide.
    fs::write(srv.root.join("fail"), "").unwrap();
    let (st, body) = http(srv.port, "POST", "/compile", Some(r#"{"path":"main.tex"}"#));
    assert_eq!(st, 200, "{body}");
    let got = json(&body);
    assert_eq!(
        (got["ok"].clone(), got["stale"].clone()),
        (serde_json::json!(false), serde_json::json!(true)),
        "{body}"
    );
    assert!(got["pdfMtime"].as_f64().is_some(), "{body}");

    // L'erreur est rendue dans son chapitre, et y reste quand on recompile
    // sans rien changer, ici depuis le chapitre lui-même.
    let chapter = srv.root.join("chapitres/un.tex");
    fs::create_dir_all(chapter.parent().unwrap()).unwrap();
    fs::write(
        &chapter,
        "% !TEX root = ../main.tex\n\\chapter{Un}\n\n\\oops\n",
    )
    .unwrap();
    fs::remove_file(srv.root.join("main.log")).unwrap();
    // Le serveur connaît sa racine sans lien symbolique (`/private/var` sur Mac).
    let chapter = fs::canonicalize(&chapter).unwrap();
    for (request, same) in [
        (r#"{"path":"main.tex"}"#, false),
        (r#"{"path":"chapitres/un.tex"}"#, true),
    ] {
        let (st, body) = http(srv.port, "POST", "/compile", Some(request));
        assert_eq!(st, 200, "{body}");
        let got = json(&body);
        assert_eq!(
            got["issues"],
            serde_json::json!([{
                "severity": "error",
                "message": "Undefined control sequence: \\oops",
                "text": ["Commande inconnue : ", "\\oops"],
                "hint": [],
                "file": "./chapitres/un.tex",
                "line": 4,
                "from": 0,
                "word": "\\oops",
                "fix": null,
                "name": "chapitres/un.tex",
                "source": chapter.to_string_lossy(),
                "sameFile": same,
            }]),
            "{body}"
        );
        assert_eq!(
            got["error"],
            serde_json::json!("chapitres/un.tex, l. 4 : Commande inconnue : \\oops"),
        );
    }
    // Une ligne de journal entière, et le fichier de chaque erreur.
    let asked = fs::read_to_string(srv.root.join("latexmk-args.txt")).unwrap();
    assert!(asked.starts_with("1000 "), "{asked}");
    assert!(asked.contains(" -file-line-error "), "{asked}");

    let (st, _) = http(
        srv.port,
        "GET",
        "/compile/progress?path=../dehors.tex",
        None,
    );
    assert_eq!(st, 403);
}

#[test]
fn compile_reports_a_failed_tectonic_download() {
    let tools = tempfile::tempdir().unwrap();
    let Some(path) = path_without_tex(&tools.path().join("bin")) else {
        return;
    };
    // Port fermé : le téléchargement échoue.
    let port = free_port();
    let app = tools.path().join("app");
    let srv = start_server_with(&[
        ("PATH", path),
        ("ATELIER_APP_DIR", app.display().to_string()),
        (
            "ATELIER_TECTONIC_URL",
            format!("http://127.0.0.1:{port}/tectonic.tar.gz"),
        ),
        ("ATELIER_TECTONIC_SHA256", "0".repeat(64)),
    ]);
    fs::write(srv.root.join("main.tex"), "\\documentclass{article}\n").unwrap();
    let (st, body) = http(srv.port, "POST", "/compile", Some(r#"{"path":"main.tex"}"#));
    assert_eq!(st, 200, "{body}");
    let got = serde_json::from_str::<serde_json::Value>(&body).unwrap();
    assert_eq!(got["ok"], serde_json::json!(false), "{body}");
    assert_eq!(
        got["reason"],
        serde_json::json!("toolchain-download-failed"),
        "{body}"
    );
    assert!(
        got["error"]
            .as_str()
            .unwrap()
            .starts_with("Téléchargement de tectonic impossible"),
        "{body}"
    );
    assert!(!app.join("tools/tectonic-0.17.0/tectonic").exists());
}

/// Copie `<nom>.corrupt-*` de `dir` qui porte exactement `raw`.
fn has_corrupt_copy(dir: &std::path::Path, name: &str, raw: &str) -> bool {
    fs::read_dir(dir).unwrap().flatten().any(|e| {
        e.file_name().to_string_lossy().starts_with(&format!("{name}.corrupt-"))
            && fs::read(e.path()).is_ok_and(|b| b == raw.as_bytes())
    })
}

/// Un store d'annotations présent mais illisible (vide, tronqué, JSON
/// invalide, pas un objet) : le GET répond une erreur (jamais `[]` en 200),
/// le POST est refusé, le fichier reste tel quel et une copie `.corrupt-` est
/// mise de côté. Vaut pour le store partagé (PDF Zotero) comme pour le store
/// du projet (PDF du projet, commentaires LaTeX).
#[test]
fn unreadable_annotation_stores_are_reported_and_never_rewritten() {
    let app_dir = tempfile::tempdir().unwrap();
    let srv = start_server_with(&[("ATELIER_APP_DIR", app_dir.path().display().to_string())]);
    let thumbs = srv.root.join(".fig_thumbs");
    fs::create_dir_all(&thumbs).unwrap();
    let cases = [
        ("vide", ""),
        ("tronqué", "{\"zotero/ABCD1234/a.pdf\": [{\"id\": \"1\", \"te"),
        ("JSON invalide", "{pas du json}"),
        ("non-objet", "[1, 2, 3]"),
    ];
    let shared = app_dir.path().join("pdf_annots.json");
    let local = thumbs.join("pdf_annots.json");
    for (case, raw) in cases {
        // store partagé illisible, store du projet sain
        fs::write(&shared, raw).unwrap();
        fs::write(&local, r#"{"these.pdf":[{"id":"t1"}]}"#).unwrap();
        let (status, body) = http(srv.port, "GET", "/pdfannot?rel=zotero%2FABCD1234%2Fa.pdf", None);
        assert_eq!(status, 500, "{case}: {body}");
        assert!(body.contains("illisible") && !body.contains("\"annots\""), "{case}: {body}");
        let (status, body) = http(srv.port, "GET", "/pdfannot-all", None);
        assert_eq!(status, 500, "{case}: {body}");
        let post = r#"{"rel":"zotero/ABCD1234/a.pdf","annots":[{"id":"nouveau"}]}"#;
        let (status, body) = http(srv.port, "POST", "/pdfannot", Some(post));
        assert_eq!(status, 500, "{case}: {body}");
        assert_eq!(fs::read_to_string(&shared).unwrap(), raw, "{case}: store partagé intact");
        assert!(has_corrupt_copy(app_dir.path(), "pdf_annots.json", raw), "{case}");
        // le store du projet, lui, reste utilisable
        let (status, body) = http(srv.port, "GET", "/pdfannot?rel=these.pdf", None);
        assert_eq!(status, 200, "{case}: {body}");
        assert!(body.contains("t1"), "{case}: {body}");

        // store du projet illisible
        fs::write(&local, raw).unwrap();
        let (status, body) = http(srv.port, "GET", "/pdfannot?rel=these.pdf", None);
        assert_eq!(status, 500, "{case}: {body}");
        assert!(body.contains("illisible"), "{case}: {body}");
        let post = r#"{"rel":"tex-comments:chapitre1.tex","annots":[{"id":"c1"}]}"#;
        let (status, body) = http(srv.port, "POST", "/pdfannot", Some(post));
        assert_eq!(status, 500, "{case}: {body}");
        assert_eq!(fs::read_to_string(&local).unwrap(), raw, "{case}: store du projet intact");
        assert!(has_corrupt_copy(&thumbs, "pdf_annots.json", raw), "{case}");
    }
    // réparé : tout repart, et la première réécriture du jour est sauvegardée
    fs::write(&shared, r#"{"zotero/ABCD1234/b.pdf":[{"id":"b1"}]}"#).unwrap();
    let post = r#"{"rel":"zotero/ABCD1234/a.pdf","annots":[{"id":"nouveau"}]}"#;
    let (status, body) = http(srv.port, "POST", "/pdfannot", Some(post));
    assert_eq!(status, 200, "{body}");
    let store: serde_json::Value = serde_json::from_slice(&fs::read(&shared).unwrap()).unwrap();
    assert_eq!(store["zotero/ABCD1234/b.pdf"][0]["id"], "b1");
    assert_eq!(store["zotero/ABCD1234/a.pdf"][0]["id"], "nouveau");
    let backups: Vec<_> = fs::read_dir(app_dir.path().join("backups")).unwrap().flatten().collect();
    assert_eq!(backups.len(), 1);
    assert!(fs::read_to_string(backups[0].path()).unwrap().contains("b1"));
}

/// Problème 8 : un `.fig_state.json` illisible n'est ni servi comme un état
/// vide (GET 500, jamais 200 `{}`), ni réécrit par un POST /state ou /favorite.
#[test]
fn an_unreadable_gallery_state_is_reported_and_never_rewritten() {
    let srv = start_server();
    let path = srv.root.join(".fig_state.json");
    for (label, raw) in [
        ("vide", ""),
        ("tronqué", r#"{"favs":["a.png"],"ratings":{"a.png":4"#),
        ("JSON invalide", "{pas du json}"),
        ("non-objet", "[1, 2, 3]"),
    ] {
        fs::write(&path, raw).unwrap();
        let (st, body) = http(srv.port, "GET", "/state", None);
        assert_eq!(st, 500, "{label} : GET — {body}");
        assert!(body.contains("illisible"), "{label} : erreur dite — {body}");
        let (st, _) = http(srv.port, "POST", "/state", Some(r#"{"favs":["b.png"]}"#));
        assert_eq!(st, 500, "{label} : POST /state refusé");
        let (st, _) = http(srv.port, "POST", "/favorite", Some(r#"{"rel":"b.png","on":true}"#));
        assert_eq!(st, 500, "{label} : POST /favorite refusé");
        assert_eq!(fs::read_to_string(&path).unwrap(), raw, "{label} : fichier intact");
        assert!(has_corrupt_copy(&srv.root, ".fig_state.json", raw), "{label} : copie mise de côté");
    }
}

/// Un onglet dont le GET initial a échoué, ou un éditeur LaTeX qui ne POSTe
/// qu'un réglage, n'efface plus le reste de l'état : le serveur fusionne par
/// clé au lieu de remplacer. Les réglages de Lecture passent la liste blanche.
#[test]
fn a_partial_state_post_keeps_every_other_key() {
    let srv = start_server();
    let plein = r#"{"favs":["a.png"],"ratings":{"a.png":4},"hidden":["h.png"],
        "tags":{"a.png":["albedo"]},"hideRules":["*.tmp"],"collections":{"Article":["a.png"]},
        "workflow":{"a.png":"final"},"fileTypes":["png"],"texAutoRewrap":true}"#;
    assert_eq!(http(srv.port, "POST", "/state", Some(plein)).0, 200);
    for partial in [
        r#"{"texReadTheme":"sepia"}"#,
        r#"{"texReadFontSize":99}"#,
        r#"{"texVisualEditor":true}"#,
        r#"{"texReadWidth":"full"}"#,
        r#"{"texReadTheme":"fluo","texReadFontSize":"x","texReadWidth":"immense"}"#,
    ] {
        assert_eq!(http(srv.port, "POST", "/state", Some(partial)).0, 200, "{partial}");
    }
    let (st, body) = http(srv.port, "GET", "/state", None);
    assert_eq!(st, 200);
    let state: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(state["favs"], serde_json::json!(["a.png"]));
    assert_eq!(state["ratings"]["a.png"], 4);
    assert_eq!(state["hidden"], serde_json::json!(["h.png"]));
    assert_eq!(state["tags"]["a.png"], serde_json::json!(["albedo"]));
    assert_eq!(state["hideRules"], serde_json::json!(["*.tmp"]));
    assert_eq!(state["collections"]["Article"], serde_json::json!(["a.png"]));
    assert_eq!(state["workflow"]["a.png"], "final");
    assert_eq!(state["fileTypes"], serde_json::json!(["png"]));
    assert_eq!(state["texAutoRewrap"], true);
    assert_eq!(state["texReadTheme"], "sepia", "valeur hors liste ignorée");
    assert_eq!(state["texReadFontSize"], 24, "borné à 13–24");
    assert_eq!(state["texVisualEditor"], true);
    assert_eq!(state["texReadWidth"], "full", "largeur hors liste ignorée");
    // chaque réécriture garde d'abord la sauvegarde du jour, sous .fig_thumbs/
    // (jamais un backups/ au milieu des figures du projet)
    let backups: Vec<_> = fs::read_dir(srv.root.join(".fig_thumbs").join("backups"))
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(".fig_state."))
        .collect();
    assert_eq!(backups.len(), 1, "une sauvegarde par jour");
    assert!(fs::read_to_string(backups[0].path()).unwrap().contains("a.png"));
    assert!(!srv.root.join("backups").exists());
}

/// `stateBase` : un onglet resté sur une vue ancienne n'applique que SES
/// changements ; une note, un masquage ou un tag posés ailleurs entre-temps
/// survivent, et ce qu'il a retiré disparaît.
#[test]
fn a_stale_tab_applies_only_its_own_changes_since_state_base() {
    let srv = start_server();
    let base = r#"{"favs":["a.png"],"ratings":{"a.png":4},"hidden":["h.png"],"tags":{},
        "hideRules":[],"collections":{},"workflow":{}}"#;
    assert_eq!(http(srv.port, "POST", "/state", Some(base)).0, 200);
    // un autre onglet ajoute une note et un masquage
    let other = r#"{"stateBase":{"favs":["a.png"],"ratings":{"a.png":4},"hidden":["h.png"]},
        "favs":["a.png"],"ratings":{"a.png":4,"b.png":5},"hidden":["h.png","k.png"]}"#;
    assert_eq!(http(srv.port, "POST", "/state", Some(other)).0, 200);
    // l'onglet ancien retire la note de a.png, note c.png, démasque h.png
    let stale = r#"{"stateBase":{"favs":["a.png"],"ratings":{"a.png":4},"hidden":["h.png"]},
        "favs":["a.png"],"ratings":{"c.png":3},"hidden":[],"tags":{"c.png":["glace"]}}"#;
    assert_eq!(http(srv.port, "POST", "/state", Some(stale)).0, 200);
    let (_, body) = http(srv.port, "GET", "/state", None);
    let state: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(state["ratings"], serde_json::json!({"b.png":5,"c.png":3}), "{body}");
    assert_eq!(state["hidden"], serde_json::json!(["k.png"]), "{body}");
    assert_eq!(state["tags"]["c.png"], serde_json::json!(["glace"]));
    assert!(state.get("stateBase").is_none(), "la base n'est jamais écrite");
}

/// La copie corrigée de la fixture d'atelier-docx, zippée comme Word.
fn christophe_docx() -> Vec<u8> {
    fixture_docx("christophe")
}

/// Un dossier de fixture d'atelier-docx, zippé comme Word.
fn fixture_docx(name: &str) -> Vec<u8> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../atelier-docx/tests/fixtures").join(name);
    fn walk(root: &std::path::Path, dir: &std::path::Path, out: &mut Vec<(String, PathBuf)>) {
        for e in fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                walk(root, &p, out);
            } else {
                out.push((p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"), p));
            }
        }
    }
    let mut files = Vec::new();
    walk(&dir, &dir, &mut files);
    files.sort_by_key(|(rel, _)| (rel != "[Content_Types].xml", rel.clone()));
    let mut z = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (rel, p) in files {
        z.start_file(rel, zip::write::SimpleFileOptions::default()).unwrap();
        z.write_all(&fs::read(p).unwrap()).unwrap();
    }
    z.finish().unwrap().into_inner()
}

#[test]
fn la_vignette_docx_lit_la_premiere_page_sans_toucher_au_fichier() {
    let srv = start_server();
    let target = srv.root.join("revCK.docx");
    fs::write(&target, christophe_docx()).unwrap();
    let before = fs::read(&target).unwrap();
    let (st, body) = http(srv.port, "GET", "/docx/peek?path=revCK.docx&v=1", None);
    assert_eq!(st, 200, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert!(v["page"]["width"].as_f64().unwrap() > 0.0, "{body}");
    let paras = v["paragraphs"].as_array().unwrap();
    assert!(!paras.is_empty());
    assert_eq!(paras[0]["heading"], 1);
    // Ni suivis supprimés, ni commentaires, ni identifiants de révision.
    assert!(!body.contains("\"rev\""), "{body}");
    assert!(!body.contains("\"comments\""), "{body}");
    assert!(v.get("changes").is_none() && v.get("comments").is_none());
    assert_eq!(fs::read(&target).unwrap(), before, "lecture seule");
    let (st, _) = http(srv.port, "GET", "/docx/peek?path=notes.md", None);
    assert_eq!(st, 400);
    let (st, _) = http(srv.port, "GET", "/docx/peek?path=..%2F..%2Fetc%2Fx.docx", None);
    assert!(st == 403 || st == 404, "{st}");
}

#[test]
fn le_panneau_docx_lit_retouche_et_refuse_une_version_perimee() {
    let srv = start_server();
    let target = srv.root.join("Chapitre 2 corrigé CK.docx");
    fs::write(&target, christophe_docx()).unwrap();
    let rel = "Chapitre%202%20corrig%C3%A9%20CK.docx";
    let (st, body) = http(srv.port, "GET", &format!("/docx/model?path={rel}"), None);
    assert_eq!(st, 200, "{body}");
    let m: serde_json::Value = serde_json::from_str(&body).unwrap();
    let rev0 = m["revision"].as_str().unwrap().to_string();
    assert_eq!(m["paragraphs"][0]["heading"], 1);
    assert!(m["styles"].as_array().unwrap().iter().any(|s| s["id"] == "Titre2"));
    assert_eq!(m["openInWord"], false);

    let op = |revision: &str, op: serde_json::Value| {
        serde_json::json!({"path": "Chapitre 2 corrigé CK.docx", "revision": revision, "author": "Thierry", "op": op}).to_string()
    };
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op(&rev0, serde_json::json!({"op": "accept", "id": 101}))));
    assert_eq!(st, 200, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    let rev1 = v["revision"].as_str().unwrap().to_string();
    assert_ne!(rev0, rev1);
    assert_eq!(v["model"]["revision"], rev1.as_str(), "le modèle rendu est celui du disque");
    assert!(!v["model"]["changes"].as_array().unwrap().iter().any(|c| c["id"] == 101));

    // Version périmée : 409, rien n'est écrit.
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op(&rev0, serde_json::json!({"op": "accept", "id": 102}))));
    assert_eq!(st, 409, "{body}");
    // Retouche impossible : 422 avec la raison en français.
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op(&rev1, serde_json::json!({"op": "replace", "find": "MOD09GA (Ren", "paragraph": "p1", "with": "x"}))));
    assert_eq!(st, 422, "{body}");
    assert!(body.contains("Zotero"), "{body}");
    // Word a le document ouvert : 423, rien n'est écrit.
    let word_lock = srv.root.join("~$apitre 2 corrigé CK.docx");
    fs::write(&word_lock, b"x").unwrap();
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op(&rev1, serde_json::json!({"op": "accept", "id": 102}))));
    assert_eq!(st, 423, "{body}");
    assert!(body.contains("Word"), "{body}");
    fs::remove_file(&word_lock).unwrap();
    // Hors du projet et autre extension : refusés.
    let (st, _) = http(srv.port, "GET", "/docx/model?path=..%2F..%2Fetc%2Fx.docx", None);
    assert!(st == 403 || st == 404, "{st}");
    let (st, _) = http(srv.port, "GET", "/docx/model?path=notes.md", None);
    assert_eq!(st, 400);
    let (st, body) = http(srv.port, "GET", &format!("/docx/stat?path={rel}"), None);
    assert_eq!(st, 200, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["drafts"], serde_json::json!({}), "aucun brouillon de l'agent");
    // Brouillon de réponse posé par l'agent : visible au sondage, effacé après envoi.
    let doc = srv.root.join("Chapitre 2 corrigé CK.docx");
    atelier_docx::drafts::put(&doc, 1, "Le seuil est justifié en 2.3.", "Claude").unwrap();
    let (_, body) = http(srv.port, "GET", &format!("/docx/stat?path={rel}"), None);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["drafts"]["1"]["text"], "Le seuil est justifié en 2.3.");
    assert_eq!(v["drafts"]["1"]["author"], "Claude");
    // Effacer un brouillon plus ancien laisse celui-ci.
    let before = serde_json::json!({"path": "Chapitre 2 corrigé CK.docx", "comment": 1, "at": 1}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/draft/clear", Some(&before));
    assert_eq!(st, 200, "{body}");
    assert!(body.contains("\"cleared\":false"), "{body}");
    let clear = serde_json::json!({"path": "Chapitre 2 corrigé CK.docx", "comment": 1}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/draft/clear", Some(&clear));
    assert_eq!(st, 200, "{body}");
    assert!(body.contains("\"cleared\":true"), "{body}");
    let (_, body) = http(srv.port, "GET", &format!("/docx/stat?path={rel}"), None);
    assert!(body.contains("\"drafts\":{}"), "{body}");
    // Bulle que l'agent a corrigée : non lue jusqu'à l'ouverture de la carte.
    let m = atelier_docx::Docx::open(&doc).unwrap().model().unwrap();
    let c1 = m.comments.iter().find(|c| c.id == 1).unwrap();
    let mark = atelier_docx::unread::Mark { author: c1.author.clone(), date: c1.date.clone() };
    atelier_docx::unread::touch(&doc, &m, &[mark]).unwrap();
    let (_, body) = http(srv.port, "GET", &format!("/docx/model?path={rel}"), None);
    assert_eq!(json_of(&body)["unreadComments"], serde_json::json!([1]), "{body}");
    let seen = serde_json::json!({"path": "Chapitre 2 corrigé CK.docx", "comment": 1}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/seen", Some(&seen));
    assert_eq!(st, 200, "{body}");
    assert!(body.contains("\"had\":true"), "{body}");
    let (_, body) = http(srv.port, "GET", &format!("/docx/model?path={rel}"), None);
    assert_eq!(json_of(&body)["unreadComments"], serde_json::json!([]), "{body}");
    // Rubans de couleur : posé, recoloré, retrouvé dans le modèle, retiré ; rien dans le .docx.
    let before = std::fs::read(&doc).unwrap();
    let mark = serde_json::json!({"path": "Chapitre 2 corrigé CK.docx", "action": "set", "comment": 1}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/bookmark", Some(&mark));
    assert_eq!(st, 200, "{body}");
    assert_eq!(json_of(&body)["marks"], serde_json::json!([{"id": 1, "color": "gris"}]), "{body}");
    let red = serde_json::json!({"path": "Chapitre 2 corrigé CK.docx", "action": "set", "comment": 1, "color": "rouge"}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/bookmark", Some(&red));
    assert_eq!(st, 200, "{body}");
    let (_, body) = http(srv.port, "GET", &format!("/docx/model?path={rel}"), None);
    assert_eq!(json_of(&body)["bookmark"]["marks"], serde_json::json!([{"id": 1, "color": "rouge"}]), "{body}");
    let clear = serde_json::json!({"path": "Chapitre 2 corrigé CK.docx", "action": "clear", "comment": 1}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/bookmark", Some(&clear));
    assert_eq!(st, 200, "{body}");
    assert_eq!(json_of(&body)["marks"], serde_json::json!([]), "{body}");
    let bad = serde_json::json!({"path": "Chapitre 2 corrigé CK.docx", "action": "set"}).to_string();
    assert_eq!(http(srv.port, "POST", "/docx/bookmark", Some(&bad)).0, 400);
    let orange = serde_json::json!({"path": "Chapitre 2 corrigé CK.docx", "action": "set", "comment": 1, "color": "orange"}).to_string();
    assert_eq!(http(srv.port, "POST", "/docx/bookmark", Some(&orange)).0, 400);
    assert_eq!(std::fs::read(&doc).unwrap(), before, "le signet n'écrit jamais dans le .docx");

    // Annuler puis rétablir l'acceptation.
    let undo = |revision: &str, redo: bool| serde_json::json!({"path": "Chapitre 2 corrigé CK.docx", "revision": revision, "redo": redo}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/undo", Some(&undo(&rev1, false)));
    assert_eq!(st, 200, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["revision"], rev0.as_str());
    assert!(v["model"]["changes"].as_array().unwrap().iter().any(|c| c["id"] == 101));
    assert_eq!(v["model"]["steps"], serde_json::json!({"undo": null, "redo": "accepter"}), "ce que la barre peut proposer");
    let (st, body) = http(srv.port, "POST", "/docx/undo", Some(&undo(&rev0, false)));
    assert_eq!(st, 409, "rien à annuler : {body}");
    let (st, body) = http(srv.port, "POST", "/docx/undo", Some(&undo(&rev0, true)));
    assert_eq!(st, 200, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["revision"], rev1.as_str());

    // L'historique est sur disque, hors du projet, avec l'original reçu.
    let (st, body) = http(srv.port, "GET", &format!("/docx/history?path={rel}"), None);
    assert_eq!(st, 200, "{body}");
    let h: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(h["bases"][0]["revision"], rev0.as_str());
    assert_eq!(h["can_undo"], true);
    assert!(!h["folder"].as_str().unwrap().starts_with(srv.root.to_str().unwrap()));

    // Préférences gardées côté serveur.
    let (st, body) = http(srv.port, "GET", "/docx/prefs", None);
    assert_eq!(st, 200, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["page"], "blanche");
    assert!(v["systemAuthor"].as_str().is_some_and(|s| !s.is_empty()));
    let (st, _) = http(srv.port, "POST", "/docx/prefs", Some(r#"{"author":"Thierry","page":"theme"}"#));
    assert_eq!(st, 200);
    let (_, body) = http(srv.port, "GET", "/docx/prefs", None);
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!((v["author"].as_str(), v["page"].as_str()), (Some("Thierry"), Some("theme")));
    // La voix des réponses : une ligne, gardée avec le reste ; vide = oubliée.
    assert!(v["replyVoice"].is_null());
    let (st, _) = http(srv.port, "POST", "/docx/prefs", Some(r#"{"replyVoice":"court  et\nfamilier <b>"}"#));
    assert_eq!(st, 200);
    let v = json_of(&http(srv.port, "GET", "/docx/prefs", None).1);
    assert_eq!((v["replyVoice"].as_str(), v["author"].as_str()), (Some("court et familier b"), Some("Thierry")));
    let (st, _) = http(srv.port, "POST", "/docx/prefs", Some(r#"{"replyVoice":"  "}"#));
    assert_eq!(st, 200);
    assert!(json_of(&http(srv.port, "GET", "/docx/prefs", None).1)["replyVoice"].is_null());
}

fn json_of(body: &str) -> serde_json::Value {
    serde_json::from_str(body).unwrap_or_else(|e| panic!("{e} : {body}"))
}

/// Le panneau en séance : retouches confirmées en delta sans écrire le
/// fichier, delta appliqué = modèle complet, écriture coalescée sur
/// `/docx/flush` et avant toute lecture, révision de séance au sondage,
/// annulation, conflit avec un écrivain extérieur, Word ouvert.
#[test]
fn le_panneau_en_seance_recoit_des_deltas_et_ecrit_d_un_coup() {
    let srv = start_server();
    let target = srv.root.join("seance.docx");
    fs::write(&target, christophe_docx()).unwrap();
    let original = fs::read(&target).unwrap();
    let (st, body) = http(srv.port, "GET", "/docx/model?path=seance.docx", None);
    assert_eq!(st, 200, "{body}");
    let mut shown = json_of(&body);
    let rev0 = shown["revision"].as_str().unwrap().to_string();
    let op = |revision: &str, op: serde_json::Value| {
        serde_json::json!({"path": "seance.docx", "revision": revision, "author": "Thierry", "op": op, "delta": true}).to_string()
    };
    // Trois gestes : réponses en delta, fichier intact.
    let mut rev = rev0.clone();
    for g in [
        serde_json::json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "Glace : "}),
        serde_json::json!({"op": "split", "paragraph": "p1", "at": 4}),
        serde_json::json!({"op": "accept", "id": 101}),
    ] {
        let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op(&rev, g.clone())));
        assert_eq!(st, 200, "{g} : {body}");
        let v = json_of(&body);
        assert!(v.get("model").is_none(), "pas de modèle complet en séance");
        assert!(v["pending"].as_u64().is_some_and(|n| n > 0));
        assert_eq!(v["saveError"], serde_json::Value::Null);
        let d = &v["delta"];
        assert_eq!(d["base"], rev.as_str());
        rev = v["revision"].as_str().unwrap().to_string();
        assert_eq!(d["revision"], rev.as_str());
        shown = atelier_docx::session::apply_delta(&shown, d).expect("delta applicable");
        shown["steps"] = d["steps"].clone();
    }
    assert_eq!(fs::read(&target).unwrap(), original, "rien n'est encore écrit");
    assert_eq!(shown["steps"], serde_json::json!({"undo": "accepter", "redo": null}));
    // Le sondage voit la révision de la séance et les retouches en attente.
    let (_, body) = http(srv.port, "GET", "/docx/stat?path=seance.docx", None);
    let v = json_of(&body);
    assert_eq!(v["revision"], rev.as_str());
    assert_eq!(v["pending"], 3);
    // Une révision périmée : 409.
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op(&rev0, serde_json::json!({"op": "accept", "id": 102}))));
    assert_eq!(st, 409, "{body}");
    // Le modèle complet (qui écrit d'abord) est celui qu'ont reconstruit les deltas.
    let (st, body) = http(srv.port, "GET", "/docx/model?path=seance.docx", None);
    assert_eq!(st, 200, "{body}");
    let mut full = json_of(&body);
    assert_ne!(fs::read(&target).unwrap(), original, "la lecture a écrit la séance");
    assert_eq!(full["revision"], rev.as_str());
    for m in [&mut full, &mut shown] {
        m.as_object_mut().unwrap().remove("mtime");
        m.as_object_mut().unwrap().remove("openInWord");
    }
    assert_eq!(full, shown, "delta appliqué = modèle complet");
    let on_disk = atelier_docx::Docx::open(&target).unwrap().model().unwrap();
    assert!(on_disk.paragraphs[1].text.starts_with("Glac"), "{}", on_disk.paragraphs[1].text);

    // Un geste de plus, puis /docx/flush l'écrit tout de suite.
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op(&rev, serde_json::json!({"op": "accept", "id": 102}))));
    assert_eq!(st, 200, "{body}");
    rev = json_of(&body)["revision"].as_str().unwrap().to_string();
    let before = fs::read(&target).unwrap();
    let (st, body) = http(srv.port, "POST", "/docx/flush", Some(r#"{"path":"seance.docx"}"#));
    assert_eq!(st, 200, "{body}");
    assert_eq!(json_of(&body)["pending"], 0);
    assert_ne!(fs::read(&target).unwrap(), before);
    // Annuler en séance : delta, et la séance montre l'état d'avant.
    let undo = serde_json::json!({"path": "seance.docx", "revision": rev, "delta": true}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/undo", Some(&undo));
    assert_eq!(st, 200, "{body}");
    let v = json_of(&body);
    assert_eq!(v["delta"]["base"], rev.as_str());
    rev = v["revision"].as_str().unwrap().to_string();
    let (_, body) = http(srv.port, "GET", "/docx/model?path=seance.docx", None);
    let m = json_of(&body);
    assert_eq!(m["revision"], rev.as_str());
    assert!(m["changes"].as_array().unwrap().iter().any(|c| c["id"] == 102), "l'acceptation est annulée");

    // Écriture coalescée par le fil de fond après l'inactivité.
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op(&rev, serde_json::json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "Névé "}))));
    assert_eq!(st, 200, "{body}");
    rev = json_of(&body)["revision"].as_str().unwrap().to_string();
    let deadline = Instant::now() + Duration::from_secs(8);
    while !atelier_docx::Docx::open(&target).unwrap().model().unwrap().paragraphs[1].text.starts_with("Névé ") {
        assert!(Instant::now() < deadline, "le fil de fond n'a pas écrit la séance");
        thread::sleep(Duration::from_millis(100));
    }

    // Un autre programme remplace le fichier : la séance relit, l'ancienne
    // révision est en conflit, la nouvelle se voit au sondage.
    fs::write(&target, christophe_docx()).unwrap();
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op(&rev, serde_json::json!({"op": "accept", "id": 103}))));
    assert_eq!(st, 409, "{body}");
    let (_, body) = http(srv.port, "GET", "/docx/stat?path=seance.docx", None);
    let fresh = json_of(&body)["revision"].as_str().unwrap().to_string();
    assert_ne!(fresh, rev);
    // Word ouvert : 423.
    let word_lock = srv.root.join("~$seance.docx");
    fs::write(&word_lock, b"x").unwrap();
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op(&fresh, serde_json::json!({"op": "accept", "id": 101}))));
    assert_eq!(st, 423, "{body}");
    fs::remove_file(&word_lock).unwrap();
    // Le chemin d'origine (sans delta) reçoit une révision de séance : il
    // écrit d'abord la séance, puis retouche le fichier.
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op(&fresh, serde_json::json!({"op": "insert", "paragraph": "p1", "at": 0, "with": "Firn "}))));
    assert_eq!(st, 200, "{body}");
    let vrev = json_of(&body)["revision"].as_str().unwrap().to_string();
    let plain = serde_json::json!({"path": "seance.docx", "revision": vrev, "author": "Thierry", "op": {"op": "accept", "id": 101}}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&plain));
    assert_eq!(st, 200, "{body}");
    let v = json_of(&body);
    assert!(v["model"]["paragraphs"][1]["text"].as_str().unwrap().starts_with("Firn "));
}

/// « Ouvrir dans Word » : la séance est écrite, puis Word reçoit une copie
/// de lecture (jamais l'original), en lecture seule, nouvelle à chaque clic ;
/// Word absent donne un message clair ; jamais hors d'un .docx.
#[cfg(unix)]
#[test]
fn ouvrir_dans_word_ecrit_la_seance_puis_passe_une_copie_de_lecture_a_word() {
    use std::os::unix::fs::PermissionsExt;
    let tools = tempfile::tempdir().unwrap();
    let seen = tools.path().join("seen.txt");
    let opener = tools.path().join("word.sh");
    // Le faux Word note le chemin reçu et ce que le fichier contenait alors.
    fs::write(
        &opener,
        format!("#!/bin/sh\nprintf '%s' \"$1\" > '{0}'\nrm -f '{0}.docx'\ncp \"$1\" '{0}.docx'\n", seen.display()),
    )
    .unwrap();
    fs::set_permissions(&opener, fs::Permissions::from_mode(0o755)).unwrap();
    let srv = start_server_with(&[("ATELIER_WORD_OPENER", opener.display().to_string())]);
    let target = srv.root.join("word.docx");
    fs::write(&target, christophe_docx()).unwrap();
    let (st, body) = http(srv.port, "GET", "/docx/model?path=word.docx", None);
    assert_eq!(st, 200, "{body}");
    let rev = json_of(&body)["revision"].as_str().unwrap().to_string();
    let op = serde_json::json!({"path": "word.docx", "revision": rev, "author": "Thierry", "delta": true,
        "op": {"op": "insert", "paragraph": "p1", "at": 0, "with": "Névé "}})
    .to_string();
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op));
    assert_eq!(st, 200, "{body}");
    let (st, body) = http(srv.port, "POST", "/docx/open-word", Some(r#"{"path":"word.docx"}"#));
    assert_eq!(st, 200, "{body}");
    let first = PathBuf::from(fs::read_to_string(&seen).unwrap());
    assert_ne!(first, fs::canonicalize(&target).unwrap(), "jamais l'original");
    assert!(first.ends_with("word (copie de lecture).docx"), "{}", first.display());
    assert!(fs::metadata(&first).unwrap().permissions().readonly(), "copie en lecture seule");
    let handed = atelier_docx::Docx::open(&tools.path().join("seen.txt.docx")).unwrap().model().unwrap();
    assert!(handed.paragraphs[1].text.starts_with("Névé "), "Word reçoit la retouche : {}", handed.paragraphs[1].text);
    assert_eq!(json_of(&body)["copy"], first.display().to_string());
    // L'original reste modifiable pendant que Word montre la copie.
    let (_, body) = http(srv.port, "GET", "/docx/model?path=word.docx", None);
    let rev = json_of(&body)["revision"].as_str().unwrap().to_string();
    let op2 = serde_json::json!({"path": "word.docx", "revision": rev, "author": "Thierry", "delta": true,
        "op": {"op": "insert", "paragraph": "p1", "at": 0, "with": "Firn "}})
    .to_string();
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op2));
    assert_eq!(st, 200, "{body}");
    // Un second clic : une autre copie, à jour.
    let (st, body) = http(srv.port, "POST", "/docx/open-word", Some(r#"{"path":"word.docx"}"#));
    assert_eq!(st, 200, "{body}");
    let second = PathBuf::from(fs::read_to_string(&seen).unwrap());
    assert_ne!(first, second);
    let handed = atelier_docx::Docx::open(&tools.path().join("seen.txt.docx")).unwrap().model().unwrap();
    assert!(handed.paragraphs[1].text.starts_with("Firn Névé "), "{}", handed.paragraphs[1].text);

    // Refus : pas un .docx, hors du projet.
    fs::write(srv.root.join("note.txt"), "x").unwrap();
    let (st, _) = http(srv.port, "POST", "/docx/open-word", Some(r#"{"path":"note.txt"}"#));
    assert_eq!(st, 400);
    let (st, _) = http(srv.port, "POST", "/docx/open-word", Some(r#"{"path":"../x.docx"}"#));
    assert!(st == 403 || st == 404, "{st}");

    // Word absent : `open` le dit sur stderr.
    fs::write(&opener, "#!/bin/sh\necho 'Unable to find application with identifier com.microsoft.Word' >&2\nexit 1\n").unwrap();
    let (st, body) = http(srv.port, "POST", "/docx/open-word", Some(r#"{"path":"word.docx"}"#));
    assert_eq!(st, 404, "{body}");
    assert!(body.contains("pas installé"), "{body}");
}

/// L'agent écrit le fichier entre deux sondages du panneau, séance déjà
/// écrite : la révision du panneau est périmée. Une retouche sans delta et
/// ⌘Z sont refusés (409) au lieu de viser le mauvais paragraphe ou
/// d'annuler la retouche de l'agent.
#[test]
fn une_ecriture_de_l_agent_entre_deux_sondages_rend_la_revision_du_panneau_perimee() {
    let srv = start_server();
    let target = srv.root.join("agent.docx");
    fs::write(&target, christophe_docx()).unwrap();
    let (_, body) = http(srv.port, "GET", "/docx/model?path=agent.docx", None);
    let rev0 = json_of(&body)["revision"].as_str().unwrap().to_string();
    let op = serde_json::json!({"path": "agent.docx", "revision": rev0, "author": "Thierry", "delta": true,
        "op": {"op": "insert", "paragraph": "p1", "at": 0, "with": "Glace : "}}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&op));
    assert_eq!(st, 200, "{body}");
    let rev = json_of(&body)["revision"].as_str().unwrap().to_string();
    let (st, _) = http(srv.port, "POST", "/docx/flush", Some(r#"{"path":"agent.docx"}"#));
    assert_eq!(st, 200);
    // L'agent (un autre processus) insère un paragraphe plus haut.
    let sig = atelier_docx::Signature::now("Claude");
    let origin = atelier_docx::history::Origin { source: "agent", author: "Claude", label: "insertion" };
    let agent: atelier_docx::ops::Op = serde_json::from_value(serde_json::json!({"op": "insert_paragraph", "after": "p0", "text": "Ajout de l'agent."})).unwrap();
    atelier_docx::edit_file_as(&target, None, &origin, |d| atelier_docx::ops::apply(d, &agent, true, &sig)).unwrap();
    // Sans delta, révision de séance périmée : refusé.
    let plain = serde_json::json!({"path": "agent.docx", "revision": rev, "author": "Thierry",
        "op": {"op": "insert", "paragraph": "p4", "at": 0, "with": "X"}}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/op", Some(&plain));
    assert_eq!(st, 409, "{body}");
    // ⌘Z non plus : la retouche de l'agent n'est pas annulée à l'aveugle.
    let undo = serde_json::json!({"path": "agent.docx", "revision": rev, "delta": true}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/undo", Some(&undo));
    assert_eq!(st, 409, "{body}");
    let m = atelier_docx::Docx::open(&target).unwrap().model().unwrap();
    assert!(m.paragraphs.iter().any(|p| p.text.contains("Ajout de l'agent.")));
}

/// Le même paquet, une entrée remplacée ou ajoutée.
fn with_entry(docx: &[u8], name: &str, bytes: &[u8]) -> Vec<u8> {
    let mut from = zip::ZipArchive::new(std::io::Cursor::new(docx)).unwrap();
    let mut z = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for i in 0..from.len() {
        let f = from.by_index(i).unwrap();
        if f.name() != name {
            z.raw_copy_file(f).unwrap();
        }
    }
    z.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
    z.write_all(bytes).unwrap();
    z.finish().unwrap().into_inner()
}

/// Le panneau Versions, d'un bout à l'autre : la liste, le détail, l'aperçu
/// (images d'un état d'avant comprises), un nom, une copie, un retour en
/// arrière et son annulation.
#[test]
fn le_panneau_versions_liste_montre_nomme_et_remet() {
    let srv = start_server();
    let target = srv.root.join("Chapitre 2.docx");
    // Seul de son espèce : l'historique d'un fichier disparu suit sa copie.
    let received = with_entry(&christophe_docx(), "customXml/essai.xml", b"<panneau-versions/>");
    fs::write(&target, &received).unwrap();
    let get = |route: &str| {
        let (st, body) = http(srv.port, "GET", &format!("/docx/{route}path=Chapitre%202.docx"), None);
        assert_eq!(st, 200, "{route} : {body}");
        json_of(&body)
    };
    let post = |route: &str, mut v: serde_json::Value| {
        v["path"] = "Chapitre 2.docx".into();
        let (st, body) = http(srv.port, "POST", &format!("/docx/{route}"), Some(&v.to_string()));
        (st, json_of(&body))
    };
    let s = |v: &serde_json::Value| v.as_str().unwrap().to_string();

    // Jamais retouché : rien à montrer.
    let rev0 = s(&get("model?")["revision"]);
    let list = get("versions?");
    assert_eq!((list["rows"].as_array().unwrap().len(), s(&list["revision"])), (0, rev0.clone()));

    // Une retouche encore en mémoire : la liste l'écrit d'abord.
    let (st, v) = post("op", serde_json::json!({"revision": rev0, "author": "Thierry", "delta": true, "op": {"op": "insert", "paragraph": "p1", "at": 0, "with": "Sérac "}}));
    assert_eq!(st, 200, "{v}");
    let list = get("versions?");
    assert_eq!(list["revision"], v["revision"], "la liste vaut pour ce que le panneau affiche");
    let rows = list["rows"].as_array().unwrap().clone();
    assert_eq!(rows.iter().map(|r| s(&r["kind"])).collect::<Vec<_>>(), ["travail", "dehors"]);
    let place = |r: &serde_json::Value| format!("rev={}&at={}&", s(&r["rev"]), s(&r["at"]));
    let (work, word) = (place(&rows[0]), place(&rows[1]));
    assert_eq!(rows[0]["current"], true);
    assert_eq!(get(&format!("versions/steps?{work}"))["steps"][0]["text"], "Sérac");
    assert_eq!(get("versions?limit=1&")["more"], 1);

    // Ce que la version a changé ; ce qui a changé depuis la première ; et la
    // première, qui n'a rien avant elle, telle qu'elle était.
    let texts = |v: &serde_json::Value| v["changes"].as_array().unwrap().iter().map(|c| s(&c["text"])).collect::<Vec<_>>();
    let m = get(&format!("versions/model?{work}"));
    assert_eq!((s(&m["show"]), texts(&m)), ("changes".into(), vec!["Sérac ".to_string()]));
    let m = get(&format!("versions/model?{word}show=since&"));
    assert_eq!((s(&m["show"]), texts(&m)), ("since".into(), vec!["Sérac ".to_string()]));
    let m = get(&format!("versions/model?{word}"));
    assert_eq!(m["show"], "whole");
    assert_eq!(m["comments"], serde_json::json!(atelier_docx::Docx::from_bytes(received.clone()).unwrap().model().unwrap().comments));
    assert!(m["styles"].is_array() && m["agentChanges"].is_object());

    // Word change l'image à la même place : l'aperçu montre l'ancienne.
    let original = {
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(&received)).unwrap();
        let mut b = Vec::new();
        z.by_name("word/media/image1.png").unwrap().read_to_end(&mut b).unwrap();
        b
    };
    let mut other = original.clone();
    other.extend_from_slice(b"autre");
    fs::write(&target, with_entry(&fs::read(&target).unwrap(), "word/media/image1.png", &other)).unwrap();
    let m = get(&format!("versions/model?{word}"));
    let (para, media) = m["paragraphs"].as_array().unwrap().iter().find_map(|p| Some((s(&p["id"]), p["segments"].as_array()?.iter().find_map(|x| Some(x["media"].as_str()?.to_string()))?))).unwrap();
    assert!(media.contains('@'), "{media}");
    let size = |rel: &str| http(srv.port, "GET", &format!("/docx/media?path=Chapitre%202.docx&para={para}&rel={rel}"), None);
    assert_eq!((size(&media).0, size(media.split('@').next().unwrap()).0), (200, 200));
    assert_ne!(size(&media).1, size(media.split('@').next().unwrap()).1, "deux images différentes");
    assert_ne!(size("rId1@../../etc/passwd").0, 200);

    // Un nom, une copie datée à côté, à l'octet près.
    let at = serde_json::json!({"rev": rows[1]["rev"], "at": rows[1]["at"]});
    let with = |more: serde_json::Value| {
        let mut v = at.clone();
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        v
    };
    assert_eq!(post("versions/name", with(serde_json::json!({"name": " Reçue de  Christophe "}))).0, 200);
    let list = get("versions?");
    assert_eq!(list["rows"].as_array().unwrap().last().unwrap()["name"], "Reçue de Christophe");
    let (st, v) = post("version", with(serde_json::json!({"kind": "past"})));
    assert_eq!(st, 200, "{v}");
    let copy = PathBuf::from(s(&v["path"]));
    assert_eq!(fs::read(&copy).unwrap(), received);
    assert_eq!(copy.parent(), fs::canonicalize(&target).unwrap().parent());

    // Revenir à la première version, puis l'annuler.
    let shown = s(&list["revision"]);
    let worked = fs::read(&target).unwrap();
    let (st, v) = post("versions/restore", with(serde_json::json!({"revision": rev0, "author": "Thierry"})));
    assert_eq!(st, 409, "une révision périmée : {v}");
    let (st, v) = post("versions/restore", with(serde_json::json!({"revision": shown, "author": "Thierry"})));
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["label"], "retour à « Reçue de Christophe »");
    assert!(v["delta"]["mtime"].is_number());
    assert_eq!(fs::read(&target).unwrap(), received);
    assert_eq!(get("versions?")["rows"][0]["kind"], "retour");
    let (st, v) = post("undo", serde_json::json!({"revision": v["revision"], "delta": true}));
    assert_eq!(st, 200, "{v}");
    assert_eq!(fs::read(&target).unwrap(), worked);

    // Une version inconnue, un autre fichier, une autre origine : refusés.
    let unknown = format!("/docx/versions/model?path=Chapitre%202.docx&rev={}&at=", "0".repeat(24));
    assert_eq!(http(srv.port, "GET", &unknown, None).0, 422);
    assert_eq!(http(srv.port, "GET", "/docx/versions?path=notes.md", None).0, 400);
    let body = with(serde_json::json!({"path": "Chapitre 2.docx", "revision": shown})).to_string();
    assert_eq!(http_with_origin(srv.port, "POST", "/docx/versions/restore", Some(&body), Some("https://evil.example")).0, 403);
    assert_eq!(fs::read(&target).unwrap(), worked);
}

/// On travaille dans Word, le panneau ouvert à côté et sans y toucher : chaque
/// enregistrement qu'il a montré se retrouve dans les versions.
#[test]
fn ce_que_word_enregistre_sous_les_yeux_du_panneau_est_garde() {
    let srv = start_server();
    atelier_docx::history::set_root(std::env::temp_dir().join(format!("atelier-http-smoke-historique-{}", std::process::id())));
    let target = srv.root.join("cote a cote.docx");
    let save = |n: u32| {
        let bytes = with_entry(&christophe_docx(), "customXml/essai.xml", format!("<cote-a-cote n=\"{n}\"/>").as_bytes());
        fs::write(&target, &bytes).unwrap();
        atelier_docx::revision_of(&bytes)
    };
    let read = || assert_eq!(http(srv.port, "GET", "/docx/model?path=cote%20a%20cote.docx", None).0, 200);
    let versions = || atelier_docx::trail::list(&target, "", 100).rows;

    // Un document que l'on ne fait que lire n'a pas d'historique.
    save(0);
    read();
    let named = serde_json::json!({"path": "cote a cote.docx", "name": "Départ"}).to_string();
    let first = save(1);
    read();
    assert!(versions().is_empty());
    assert_eq!(http(srv.port, "POST", "/docx/versions/name", Some(&named)).0, 200);

    let mut seen = vec![first];
    for n in 2..5 {
        let rev = save(n);
        read();
        let limit = Instant::now() + Duration::from_secs(5);
        while versions().first().is_none_or(|r| r.rev != rev) {
            assert!(Instant::now() < limit, "l'enregistrement {n} n'est pas dans les versions");
            std::thread::sleep(Duration::from_millis(10));
        }
        seen.push(rev);
    }
    let rows = versions();
    assert_eq!(rows.iter().map(|r| (r.kind, r.steps)).collect::<Vec<_>>(), [("dehors", 3), ("dehors", 0)], "une suite d'enregistrements, une version");
    assert!(seen.iter().all(|rev| atelier_docx::history::keeps(&target, rev)));
}

/// Arrêt brutal du serveur pendant une séance : le journal tient les gestes
/// confirmés, et la reprise (celle du démarrage) les écrit dans le fichier.
#[test]
fn une_seance_coupee_par_un_arret_brutal_est_rejouee() {
    let mut srv = start_server();
    let target = srv.root.join("coupure.docx");
    fs::write(&target, christophe_docx()).unwrap();
    let original = fs::read(&target).unwrap();
    let rev0 = atelier_docx::revision_of(&original);
    let body = serde_json::json!({"path": "coupure.docx", "revision": rev0, "author": "Thierry", "delta": true,
        "op": {"op": "insert", "paragraph": "p1", "at": 0, "with": "Sérac "}}).to_string();
    let (st, text) = http(srv.port, "POST", "/docx/op", Some(&body));
    assert_eq!(st, 200, "{text}");
    // SIGKILL avant l'écriture coalescée.
    srv.child.kill().unwrap();
    let _ = srv.child.wait();
    assert_eq!(fs::read(&target).unwrap(), original, "le geste n'était pas encore écrit");
    atelier_docx::history::set_root(std::env::temp_dir().join(format!("atelier-http-smoke-historique-{}", std::process::id())));
    atelier_docx::session::recover_all();
    let m = atelier_docx::Docx::open(&target).unwrap().model().unwrap();
    assert!(m.paragraphs[1].text.starts_with("Sérac "), "{}", m.paragraphs[1].text);
}

#[test]
fn le_panneau_docx_trie_les_suivis_et_accepte_les_mineurs_d_un_geste() {
    let srv = start_server();
    fs::write(srv.root.join("tri.docx"), fixture_docx("tri")).unwrap();
    let (st, body) = http(srv.port, "GET", "/docx/triage?path=tri.docx", None);
    assert_eq!(st, 200, "{body}");
    let t: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(t["total"], 30);
    let groups = t["groups"].as_array().unwrap();
    let count = |key: &str| groups.iter().find(|g| g["key"] == key).unwrap()["items"].as_array().unwrap().len();
    assert_eq!((count("fond"), count("nombres"), count("ponctuation"), count("espaces")), (7, 3, 7, 3));
    let smoke = groups[0]["items"].as_array().unwrap().iter().find(|i| i["ids"] == serde_json::json!([5, 6])).unwrap().clone();
    assert_eq!((smoke["kind"].as_str(), smoke["before"].as_str(), smoke["after"].as_str()), (Some("remplacement"), Some("smoke from wildfires deposited"), Some("wildfire smoke deposited")));
    assert_eq!((smoke["author"].as_str(), smoke["paragraph"].as_str()), (Some("Christophe"), Some("p1")));
    let rev0 = t["revision"].as_str().unwrap().to_string();
    let minors: Vec<u64> = groups.iter().filter(|g| g["minor"] == true).flat_map(|g| g["items"].as_array().unwrap().iter().flat_map(|i| i["ids"].as_array().unwrap().iter().map(|v| v.as_u64().unwrap()))).collect();
    assert_eq!(minors.len(), 13);

    let set = |revision: &str, ids: &[u64], decision: &str| serde_json::json!({"path": "tri.docx", "revision": revision, "ids": ids, "decision": decision, "author": "Thierry"}).to_string();
    // Mauvaise décision, liste vide, autre origine : refusés.
    assert_eq!(http(srv.port, "POST", "/docx/decide-set", Some(&set(&rev0, &minors, "maybe"))).0, 400);
    assert_eq!(http(srv.port, "POST", "/docx/decide-set", Some(&set(&rev0, &[], "accept"))).0, 400);
    assert_eq!(http_with_origin(srv.port, "POST", "/docx/decide-set", Some(&set(&rev0, &minors, "accept")), Some("https://evil.example")).0, 403);

    let (st, body) = http(srv.port, "POST", "/docx/decide-set", Some(&set(&rev0, &minors, "accept")));
    assert_eq!(st, 200, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["result"]["done"], 13);
    let rev1 = v["revision"].as_str().unwrap().to_string();
    assert_eq!(v["model"]["revision"], rev1.as_str());
    let left: Vec<u64> = v["model"]["changes"].as_array().unwrap().iter().map(|c| c["id"].as_u64().unwrap()).collect();
    assert_eq!(left.len(), 17);
    assert!(minors.iter().all(|id| !left.contains(id)));
    assert!(v["model"]["paragraphs"][1]["text"].as_str().unwrap().contains("Coast Range, where"));
    // Le tri suivant n'a plus de mineurs ; une version périmée est refusée.
    let t: serde_json::Value = serde_json::from_str(&http(srv.port, "GET", "/docx/triage?path=tri.docx", None).1).unwrap();
    assert_eq!(t["total"], 17);
    let (st, _) = http(srv.port, "POST", "/docx/decide-set", Some(&set(&rev0, &[5, 6], "reject")));
    assert_eq!(st, 409);
    // Un seul geste, une seule annulation.
    let undo = serde_json::json!({"path": "tri.docx", "revision": rev1, "redo": false}).to_string();
    let (st, body) = http(srv.port, "POST", "/docx/undo", Some(&undo));
    assert_eq!(st, 200, "{body}");
    let v: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["revision"], rev0.as_str());
    assert_eq!(v["model"]["changes"].as_array().unwrap().len(), 30);
}

#[test]
fn manuscript_counts_words_lists_todos_and_keeps_its_settings() {
    let srv = start_server();
    fs::create_dir_all(srv.root.join("sections")).unwrap();
    fs::write(
        srv.root.join("main.tex"),
        "\\documentclass{article}\n\\begin{document}\n\\section{Data}\nWe use MODIS albedo.\n% TODO ajouter la référence\n\\input{sections/discussion}\n\\end{document}\n",
    )
    .unwrap();
    fs::write(srv.root.join("sections/discussion.tex"), "\\section{Discussion}\nFires darken glaciers.\n\\todo{Comparer}\n").unwrap();
    let path = srv.root.join("main.tex").to_string_lossy().to_string();
    let body = serde_json::json!({"path": path, "day": "2026-11-08"}).to_string();
    assert_eq!(http_with_origin(srv.port, "POST", "/tex/manuscript", Some(&body), Some("https://evil.example")).0, 403);
    let (status, text) = http(srv.port, "POST", "/tex/manuscript", Some(&body));
    assert_eq!(status, 200, "{text}");
    let value: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(value["total"], 7);
    assert_eq!(value["today"], 0);
    assert_eq!(value["todos"].as_array().unwrap().len(), 2);
    // Le texte non sauvegardé du fichier ouvert compte tout de suite, et
    // l'écart du jour part de la première mesure de la journée.
    let edited = serde_json::json!({
        "path": path, "day": "2026-11-08",
        "text": "\\begin{document}\n\\section{Data}\nWe use MODIS albedo every day.\n\\input{sections/discussion}\n\\end{document}\n",
    })
    .to_string();
    let value: serde_json::Value = serde_json::from_str(&http(srv.port, "POST", "/tex/manuscript", Some(&edited)).1).unwrap();
    assert_eq!(value["total"], 9);
    assert_eq!(value["today"], 2);
    // Réglages : la limite revient avec la section, sur disque.
    let prefs = serde_json::json!({"path": path, "captions": false, "limits": {"Data": 250}}).to_string();
    assert_eq!(http(srv.port, "POST", "/tex/manuscript/prefs", Some(&prefs)).0, 200);
    let value: serde_json::Value = serde_json::from_str(&http(srv.port, "POST", "/tex/manuscript", Some(&body)).1).unwrap();
    assert_eq!(value["captions"], false);
    let data = value["sections"].as_array().unwrap().iter().find(|s| s["key"] == "Data").unwrap().clone();
    assert_eq!(data["limit"], 250);
    let (status, text) = http(srv.port, "POST", "/tex/wordcount", Some(r#"{"text":"Glacier \\emph{albedo} $x$ drops \\cite{a}."}"#));
    assert_eq!(status, 200);
    assert_eq!(serde_json::from_str::<serde_json::Value>(&text).unwrap()["words"], 3);
    let outside = serde_json::json!({"path": "/etc/passwd"}).to_string();
    assert_eq!(http(srv.port, "POST", "/tex/manuscript", Some(&outside)).0, 403);
}

/// Enregistre `ours` par `route` pendant qu'un agent guette `file` : dès que `moment` rend `Some(true)`, il
/// écrit sa version, datée dans une heure ; `Some(false)`, il passe son tour. Rend `true` s'il a écrit, le
/// statut de l'enregistrement et la date rendue.
fn save_beside_an_agent(
    server: &Server,
    (name, route): (&str, &str),
    ours: &str,
    moment: impl Fn() -> Option<bool> + Send + 'static,
) -> (bool, u16, Option<f64>) {
    let file = server.root.join(name);
    fs::write(&file, "<svg/>").unwrap();
    let known = fs::metadata(&file).unwrap().modified().unwrap();
    let known = known.duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64();
    let agent = thread::spawn(move || {
        let started = Instant::now();
        loop {
            match moment() {
                Some(false) => return false,
                Some(true) => break,
                None => assert!(started.elapsed() < Duration::from_secs(20), "rien ne s'est enregistré"),
            }
        }
        fs::write(&file, AGENT).unwrap();
        let later = std::time::SystemTime::now() + Duration::from_secs(3600);
        fs::File::options().write(true).open(&file).unwrap().set_modified(later).unwrap();
        true
    });
    let body = serde_json::json!({
        "path": name, "text": ours, "rel": name, "svg": ours, "mtime": known,
        "edits": {"version": 2, "texts": [{"text": "a"}]},
    });
    let (status, reply) = http(server.port, "POST", route, Some(&body.to_string()));
    let reply: serde_json::Value = serde_json::from_str(&reply).unwrap_or_default();
    (agent.join().unwrap(), status, reply["mtime"].as_f64())
}

const AGENT: &str = "<svg>agent</svg>";
const SAVES: [(&str, &str); 2] = [("article.tex", "/codesave"), ("figure.svg", "/save-svg")];

/// Un agent écrit juste après nous : la date rendue reste celle de NOTRE texte. Avec la sienne, l'éditeur se
/// croit à jour, ne montre jamais sa version, et le ⌘S suivant l'efface.
#[test]
fn enregistrer_ne_rend_pas_la_date_d_un_agent_qui_ecrit_juste_apres() {
    let server = start_server();
    for round in 0..5 {
        for save in SAVES {
            let ours = format!("<svg>Atelier {round}</svg>");
            let (file, expected) = (server.root.join(save.0), ours.clone());
            let in_place = move || fs::read_to_string(&file).is_ok_and(|text| text == expected).then_some(true);
            let (_, status, date) = save_beside_an_agent(&server, save, &ours, in_place);
            assert_eq!(status, 200, "{}", save.1);
            assert_eq!(fs::read_to_string(server.root.join(save.0)).unwrap(), AGENT);
            if save.1 == "/save-svg" {
                let bytes = fs::read(server.root.join("figure.edits.json")).unwrap();
                let layer: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                assert_eq!(layer["texts"][0]["text"], "a");
            }
            let now = std::time::UNIX_EPOCH.elapsed().unwrap().as_secs_f64();
            assert!(date.unwrap() < now + 1800.0, "{}, essai {round} : date de l'agent", save.1);
        }
    }
}

/// Un agent écrit pendant que notre texte part sur le disque : sa version reste, l'éditeur reçoit un 409.
/// Entre le dernier contrôle et le rename, il reste des microsecondes (plus si le système nous suspend là,
/// machine chargée) : on compte, au lieu d'exiger zéro. Sans ce contrôle, sa version part à chaque fois.
#[test]
fn enregistrer_garde_la_version_qu_un_agent_ecrit_pendant_ce_temps() {
    const ROUNDS: usize = 12;
    let server = start_server();
    let ours = format!("<svg>{}</svg>", "x".repeat(1 << 19));
    for save in SAVES {
        let erased = (0..ROUNDS)
            .filter(|_| {
                let (root, file, size) = (server.root.clone(), server.root.join(save.0), ours.len() as u64);
                let temporary = format!(".{}.", save.0);
                let being_written = move || {
                    let seen = |entry: fs::DirEntry| entry.file_name().to_string_lossy().starts_with(&temporary);
                    if fs::read_dir(&root).unwrap().flatten().any(seen) {
                        return Some(true);
                    }
                    fs::metadata(&file).is_ok_and(|meta| meta.len() == size).then_some(false)
                };
                let (wrote, ..) = save_beside_an_agent(&server, save, &ours, being_written);
                wrote && fs::read_to_string(server.root.join(save.0)).unwrap() != AGENT
            })
            .count();
        assert!(erased <= ROUNDS / 2, "{} : version de l'agent effacée {erased} fois sur {ROUNDS}", save.1);
    }
}

/// `/code` : la date rendue n'est jamais plus neuve que le texte, sinon l'éditeur garde l'ancien pour de bon.
#[test]
fn lire_ne_rend_jamais_une_date_plus_neuve_que_le_texte() {
    let server = start_server();
    let file = server.root.join("article.tex");
    let epoch = std::time::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
    let write = {
        let (file, tmp) = (file.clone(), server.root.join("article.tmp"));
        move |version: u64| {
            fs::write(&tmp, version.to_string()).unwrap();
            fs::File::options().write(true).open(&tmp).unwrap().set_modified(epoch + Duration::from_secs(version)).unwrap();
            fs::rename(&tmp, &file).unwrap();
        }
    };
    write(0);
    let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let agent = thread::spawn({
        let done = done.clone();
        move || {
            let mut version = 1;
            while !done.load(Ordering::Relaxed) {
                write(version);
                version += 1;
            }
        }
    });
    let late = (0..400)
        .filter(|_| {
            let (status, reply) = http(server.port, "GET", "/code?path=article.tex", None);
            assert_eq!(status, 200, "{reply}");
            let reply: serde_json::Value = serde_json::from_str(&reply).unwrap();
            let version: f64 = reply["text"].as_str().unwrap().parse().unwrap();
            reply["mtime"].as_f64().unwrap() > 1_700_000_000.0 + version + 0.5
        })
        .count();
    done.store(true, Ordering::Relaxed);
    agent.join().unwrap();
    assert_eq!(late, 0, "lectures datées d'une version plus neuve que leur texte");
}

#[test]
fn durabilite_deux_serveurs_une_seule_ecriture_par_revision() {
    struct Peer(Child);
    impl Drop for Peer {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let server = start_server();
    let (child, other) = launch_server(&server.root, &[]);
    let _peer = Peer(child);
    for (file, route) in SAVES {
        let read = if route == "/codesave" { "/code" } else { "/svg-layer" };
        let load = || {
            let (status, text) = http(server.port, "GET", &format!("{read}?path={file}"), None);
            assert_eq!(status, 200, "{text}");
            json_of(&text)
        };
        let path = server.root.join(file);
        fs::write(&path, "<svg/>").unwrap();
        for (round, port) in [other, server.port].into_iter().enumerate() {
            let opened = load();
            assert!(opened["revision"].is_string());
            let barrier = std::sync::Barrier::new(2);
            let write = |port, label: &str| {
                let text = format!("<svg>{round}{label}{}</svg>", "x".repeat(128 * 1024));
                let body = serde_json::json!({
                    "path": file, "rel": file, "text": text, "svg": text,
                    "revision": opened["revision"], "mtime": opened["mtime"],
                }).to_string();
                barrier.wait();
                http(port, "POST", route, Some(&body))
            };
            let mut replies = thread::scope(|scope| {
                let a = scope.spawn(|| write(server.port, "A"));
                let b = write(port, "B");
                [a.join().unwrap(), b]
            });
            replies.sort_by_key(|r| r.0);
            assert_eq!([replies[0].0, replies[1].0], [200, 409], "{route} {replies:?}");
            let saved = load();
            assert_eq!(json_of(&replies[0].1)["revision"], saved["revision"]);
            assert_ne!(saved["revision"], opened["revision"]);
        }

        let opened = load();
        let stamp = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, AGENT).unwrap();
        fs::File::options().write(true).open(&path).unwrap().set_modified(stamp).unwrap();
        let body = serde_json::json!({
            "path":file, "rel":file, "text":"<svg/>", "svg":"<svg/>",
            "revision":opened["revision"], "mtime":opened["mtime"],
        }).to_string();
        assert_eq!(http(other, "POST", route, Some(&body)).0, 409);
        assert_eq!(fs::read_to_string(&path).unwrap(), AGENT);
    }
}

#[test]
fn la_derniere_frappe_peut_devancer_l_accuse_de_son_propre_editeur() {
    let s = start_server();
    let send = |data: serde_json::Value| http(s.port, "POST", "/draft", Some(&data.to_string())).0;
    let get = || json_of(&http(s.port, "GET", "/draft?path=a.tex", None).1);
    let a = "00000000-0000-4000-8000-000000000001";
    let b = "00000000-0000-4000-8000-000000000002";
    let matched = |editor: &str, sequence: u32| {
        let expected = format!("{editor}/{sequence}");
        let (status, reply) = http_with_header(
            s.port, "GET", "/draft?path=a.tex", None, Some(("X-Atelier-Draft-Write", &expected)),
        );
        assert_eq!(status, 200);
        assert!(!reply.contains(a) && !reply.contains(b));
        json_of(&reply)["writeMatched"].as_bool().unwrap()
    };
    let draft = |editor: &str, sequence: u32, revision: &str, text: &str| {
        serde_json::json!({"path":"a.tex", "revision":revision, "text":text,
            "write":{"editor":editor,"sequence":sequence}})
    };
    assert!(!matched(a, 1));
    assert_eq!(send(draft(a, 1, "", "A")), 200);
    let first = get();
    assert!(!first.to_string().contains(a));
    assert!(first.get("writeMatched").is_none());
    assert!(matched(a, 1));
    assert!(!matched(a, 2));
    assert!(!matched(b, 1));
    assert_eq!(send(draft(b, 2, "", "autre onglet")), 409);
    assert_eq!(send(draft(b, 2, "", "A")), 409);
    assert_eq!(send(draft(a, 1, "", "A")), 200);
    assert_eq!(get()["revision"], first["revision"]);
    assert_eq!(send(draft(a, 2, "périmée", "autre base")), 409);
    let mut clear = draft(a, 2, "", "");
    clear["clear"] = true.into();
    assert_eq!(send(clear), 409);
    assert_eq!(send(draft(a, 2, "", "AB")), 200);
    assert!(!matched(a, 1));
    assert!(matched(a, 2));
    assert_eq!(send(draft(a, 1, "", "A")), 409);
    assert_eq!(send(draft(a, 2, "", "autre")), 409);
    assert_eq!(get()["draft"]["text"], "AB");
    let revision = get()["revision"].as_str().unwrap().to_owned();
    assert_eq!(send(serde_json::json!({"path":"a.tex","clear":true,"revision":revision})), 200);
    assert!(!matched(a, 2));
    let mut next = draft(a, 4, &revision, "après enregistrement");
    assert_eq!(send(next.clone()), 409);
    next["afterClear"] = true.into();
    assert_eq!(send(next.clone()), 200);
    let latest = get();
    assert_eq!(send(draft(b, 1, latest["revision"].as_str().unwrap(), "B")), 200);
    assert_eq!(send(next), 409);
    assert_eq!(send(draft(a, 5, &revision, "trop tard")), 409);
    assert_eq!(get()["draft"]["text"], "B");
}

#[test]
fn durabilite_anciens_textes_et_conflits_de_brouillons() {
    let s = start_server();
    let post = |route, data: serde_json::Value| http(s.port, "POST", route, Some(&data.to_string()));
    let bad = s.root.join("donnees.txt");
    fs::write(&bad, b"\xff\0\xfe").unwrap();
    assert_eq!(http(s.port, "GET", "/code?path=donnees.txt", None).0, 422);
    assert_eq!(post("/codesave", serde_json::json!({"path":"donnees.txt","text":"autre"})).0, 422);
    assert_eq!(fs::read(&bad).unwrap(), b"\xff\0\xfe");
    let draft = |rev, text| post("/draft", serde_json::json!({
        "path":"notes.md", "revision":rev, "baseRevision":"ab", "text":text,
    }));
    let get = || json_of(&http(s.port, "GET", "/draft?path=notes.md", None).1);
    let clear = |rev| post("/draft", serde_json::json!({"path":"notes.md","revision":rev,"clear":true}));
    assert_eq!(get()["revision"], "");
    let (code, reply) = draft("", "un");
    assert_eq!(code, 200, "{reply}");
    let first = json_of(&reply);
    assert_eq!(get()["revision"], first["revision"]);
    assert_eq!(get()["draft"]["baseRevision"], "ab");
    let (code, duplicate) = draft("", "un");
    assert_eq!(code, 200);
    assert_eq!(json_of(&duplicate)["revision"], first["revision"]);
    assert_eq!(post("/draft", serde_json::json!({"path":"notes.md","text":"ancien client"})).0, 409);
    assert_eq!(post("/draft", serde_json::json!({"path":"notes.md","clear":true})).0, 409);
    assert_eq!(get()["draft"]["text"], "un");
    assert_eq!(post("/draft", serde_json::json!({"path":"notes.md","text":"un","revision":"","baseRevision":"cd"})).0, 409);
    assert_eq!(draft("", "écrasement").0, 409);
    assert_eq!(draft(first["revision"].as_str().unwrap(), "deux").0, 200);
    assert_eq!(clear(first["revision"].clone()).0, 409);
    assert_eq!(get()["draft"]["text"], "deux");
    assert_eq!(clear(get()["revision"].clone()).0, 200);
    assert_eq!(get()["revision"], "");
}

#[test]
fn un_texte_qui_n_est_pas_en_utf8_s_ouvre_et_garde_son_encodage() {
    use serde_json::json;
    let s = start_server();
    let open = |name: &str| {
        let (code, body) = http(s.port, "GET", &format!("/code?path={name}"), None);
        assert_eq!(code, 200, "{name} : {body}");
        json_of(&body)
    };
    let save = |name: &str, text: &str, revision: &serde_json::Value| {
        let body = json!({"path":name, "text":text, "revision":revision}).to_string();
        let (code, reply) = http(s.port, "POST", "/codesave", Some(&body));
        (code, json_of(&reply))
    };
    // Windows-1252, une ligne UTF-8 abîmée, UTF-16 avec sa marque.
    let cases: [(&str, &[u8], &str, &[u8]); 3] = [
        ("latin.tex", b"L'\xe9t\xe9 \x96 \x8cuvre\r\n", "L'été – Œuvre\r\nÀ suivre", b"L'\xe9t\xe9 \x96 \x8cuvre\r\n\xc0 suivre"),
        ("notes.bib", b"\xc3\xa9t\xc3\xa9, No\xebl\n", "été, No\u{efeb}l\nÀ suivre", b"\xc3\xa9t\xc3\xa9, No\xebl\n\xc3\x80 suivre"),
        ("export.txt", b"\xff\xfe\xe9\0\n\0", "é\nÀ", b"\xff\xfe\xe9\0\n\0\xc0\0"),
    ];
    for (name, before, text, after) in cases {
        let path = s.root.join(name);
        fs::write(&path, before).unwrap();
        let read = open(name);
        let shown = read["text"].as_str().unwrap();
        assert!(text.starts_with(shown), "{name} : {shown:?}");
        // Enregistrer sans rien changer rend le fichier à l'octet près.
        let (code, same) = save(name, shown, &read["revision"]);
        assert_eq!(code, 200, "{name} : {same}");
        assert_eq!(fs::read(&path).unwrap(), before, "{name}");
        let (code, reply) = save(name, text, &same["revision"]);
        assert_eq!(code, 200, "{name} : {reply}");
        assert_eq!(fs::read(&path).unwrap(), after, "{name}");
        assert_eq!(open(name)["revision"], reply["revision"], "{name}");
        assert_eq!(save(name, "ancien", &read["revision"]).0, 409, "{name}");
    }
    // Un signe sans écriture dans cet encodage : rien n'est remplacé.
    let latin = fs::read(s.root.join("latin.tex")).unwrap();
    let (code, refused) = save("latin.tex", "été ≤ hiver", &open("latin.tex")["revision"]);
    assert_eq!(code, 422);
    let why = refused["error"].as_str().unwrap();
    assert!(why.contains('≤') && why.contains("Windows-1252"), "{why}");
    assert_eq!(fs::read(s.root.join("latin.tex")).unwrap(), latin);
    // notes.md s'enregistre seul : même lecture, mêmes octets.
    let notes = s.root.join("notes.md");
    fs::write(&notes, b"\xc9t\xe9\n").unwrap();
    let load = || json_of(&http(s.port, "GET", "/notes/load", None).1);
    let first = load();
    assert_eq!(first["markdown"], "Été\n");
    let body = json!({"markdown":"Été\nà voir", "base":first["version"], "writer":"w", "sequence":1}).to_string();
    let (code, reply) = http(s.port, "POST", "/notes/save", Some(&body));
    assert_eq!(code, 200, "{reply}");
    assert_eq!(fs::read(&notes).unwrap(), b"\xc9t\xe9\n\xe0 voir");
    assert_eq!(load()["version"], json_of(&reply)["version"]);
    let body = json!({"markdown":"Été ≤", "base":load()["version"], "writer":"w", "sequence":2}).to_string();
    assert_eq!(http(s.port, "POST", "/notes/save", Some(&body)).0, 200);
    assert_eq!(fs::read_to_string(&notes).unwrap(), "Été ≤");
    assert_eq!(fs::read(s.root.join("notes.md.bak")).unwrap(), b"\xc9t\xe9\n\xe0 voir");
}

#[test]
fn un_brouillon_peut_reutiliser_sa_base_confirmee_sans_perdre_la_protection_concurrente() {
    use serde_json::json;
    let s = start_server();
    let post = |data: serde_json::Value| http(s.port, "POST", "/draft", Some(&data.to_string()));
    let get = || json_of(&http(s.port, "GET", "/draft?path=chapitre.tex", None).1);
    let base = "Résumé d’un chapitre.\r\n".repeat(1000);
    let mut data = json!({
        "path":"chapitre.tex","text":"premier","base":base,"baseMtime":1.5,
        "baseRevision":"disque","revision":""
    });
    let (code, body) = post(data.clone());
    assert_eq!(code, 200, "{body}");
    let receipt = json_of(&body);
    assert_eq!(receipt["reuseBase"], true);
    let first = receipt["revision"].clone();
    data["revision"] = first.clone();
    data["base"] = json!({"fromDraft": first});
    data["text"] = json!("second");
    for (key, mismatch) in [
        ("revision", json!("")),
        ("base", json!({"fromDraft":"autre"})),
        ("baseMtime", json!(2.0)),
        ("baseRevision", json!("tiers")),
        ("afterClear", json!(true)),
    ] {
        let mut invalid = data.clone();
        invalid[key] = mismatch;
        assert_eq!(post(invalid).0, 412, "{key}");
        assert_eq!(get()["revision"], first);
    }
    let (code, body) = post(data.clone());
    assert_eq!(code, 200, "{body}");
    let next = get();
    assert_eq!(next["draft"]["text"], "second");
    assert_eq!(next["draft"]["base"], base);
    assert_eq!(next["draft"]["baseRevision"], "disque");
    // Un reçu perdu se récupère avec le corps complet et l'ancienne révision.
    assert_eq!(post(data.clone()).0, 412);
    data["base"] = json!(base);
    let (code, body) = post(data.clone());
    assert_eq!(code, 200, "{body}");
    assert_eq!(json_of(&body)["revision"], next["revision"]);
    data["text"] = json!("écriture concurrente");
    assert_eq!(post(data).0, 409);
    assert_eq!(get(), next);
    assert!(!s.root.join("chapitre.tex").exists());
}

#[test]
fn durabilite_une_copie_impossible_bloque_le_remplacement() {
    let s = start_server();
    fs::create_dir(s.root.join("notes.md.bak")).unwrap();
    assert_eq!(http(s.port, "POST", "/notes/save", Some(r#"{"markdown":"test"}"#)).0, 500);
    assert_eq!(fs::read_to_string(s.root.join("notes.md")).unwrap(), "# notes\n");
    fs::create_dir(s.root.join("plot.edits.json")).unwrap();
    fs::write(s.root.join("plot.svg"), AGENT).unwrap();
    let data = r#"{"rel":"plot.svg","svg":"<svg/>","edits":[{}]}"#;
    assert_eq!(http(s.port, "POST", "/save-svg", Some(data)).0, 500);
    assert_eq!(fs::read_to_string(s.root.join("plot.svg")).unwrap(), AGENT);
}

#[test]
fn une_ancienne_requete_de_la_meme_fenetre_ne_remplace_pas_la_plus_recente() {
    let s = start_server();
    for kind in ["notes", "board"] {
        let load = || json_of(&http(s.port, "GET", &format!("/{kind}/load"), None).1);
        let base = load()["version"].clone();
        let save = |sequence: u64, value: &str| {
            let mut data = serde_json::json!({"writer":"fenêtre", "sequence":sequence, "base":base});
            if kind == "notes" {
                data["markdown"] = serde_json::json!(value);
            } else {
                data["snapshot"] = serde_json::json!({"version":value});
            }
            http(s.port, "POST", &format!("/{kind}/save"), Some(&data.to_string()))
        };
        assert_eq!(save(2, "après").0, 200);
        let accepted = load();
        let (code, old) = save(1, "avant");
        assert_eq!(code, 409, "{old}");
        assert_eq!(load(), accepted);
        let first_copy = json_of(&old)["rescue"].clone();
        let (code, other) = save(1, "autre");
        assert_eq!(code, 409);
        assert_ne!(json_of(&other)["rescue"], first_copy);
        assert_eq!(json_of(&save(1, "avant").1)["rescue"], first_copy);
        assert_eq!(load(), accepted);
        assert_eq!(save(3, "suite").0, 200, "la base restée en arrière est licite");
        assert_ne!(load(), accepted);
    }
}

#[test]
fn svg_un_calque_seul_modifie_la_revision_meme_a_date_identique() {
    let s = start_server();
    let svg = "<svg><text id=\"t\">A</text></svg>";
    let path = s.root.join("graph.svg");
    let layer = s.root.join("graph.edits.json");
    fs::write(&path, svg).unwrap();
    let stamp = fs::metadata(&path).unwrap().modified().unwrap();
    let load = || json_of(&http(s.port, "GET", "/svg-layer?path=graph.svg", None).1);
    let save = |rev: &serde_json::Value, id: &str| {
        let body = serde_json::json!({
            "rel":"graph.svg", "svg":svg, "edits":[{"id":id}], "revision":rev,
        });
        http(s.port, "POST", "/save-svg", Some(&body.to_string()))
    };
    let initial = load();
    let (status, receipt) = save(&initial["revision"], "u");
    assert_eq!(status, 200, "{receipt}");
    fs::File::options().write(true).open(&path).unwrap().set_modified(stamp).unwrap();
    let next = load();
    assert_eq!(next["mtime"], initial["mtime"]);
    assert_ne!(next["revision"], initial["revision"]);
    assert_eq!(next["revision"], json_of(&receipt)["revision"]);
    assert_eq!(next["recovered"], false);
    assert_eq!(save(&initial["revision"], "t").0, 409);
    assert_eq!(load()["layer"]["edits"][0]["id"], "u");
    fs::write(&layer, b"\xff").unwrap();
    assert_eq!(save(&next["revision"], "v").0, 409);
    assert_eq!(save(&load()["revision"], "v").0, 422);
    assert_eq!(fs::read(layer).unwrap(), [255]);
}

#[test]
fn notes_et_tableau_rejouent_un_recu_sans_reecrire_ni_accepter_une_ancienne_frappe() {
    use serde_json::{Value, json};
    let srv = start_server();
    for (kind, field, first, second) in [
        ("notes", "markdown", json!("Hier"), json!("Aujourd’hui")),
        ("board", "snapshot", json!({"shape":1}), json!({"shape":2})),
    ] {
        let read = || {
            let (status, raw) = http(srv.port, "GET", &format!("/{kind}/load"), None);
            assert_eq!(status, 200, "{raw}");
            serde_json::from_str::<Value>(&raw).unwrap()
        };
        let save = |payload: &Value| {
            let (status, raw) = http(srv.port, "POST", &format!("/{kind}/save"), Some(&payload.to_string()));
            (status, serde_json::from_str::<Value>(&raw).unwrap())
        };
        let base = read()["version"].clone();
        let first = json!({(field): first, "base":base, "writer":"w", "sequence":1});
        let second = json!({(field): second, "base":base, "writer":"w", "sequence":2});
        let (status, receipt) = save(&second);
        assert_eq!(status, 200, "{receipt}");
        assert_eq!(save(&second), (200, receipt.clone()));
        assert_eq!(save(&first).0, 409);
        let mut wrong = first.clone();
        wrong["sequence"] = json!(2);
        assert_eq!(save(&wrong).0, 409);
        wrong["sequence"] = json!(3);
        wrong.as_object_mut().unwrap().remove("base");
        assert_eq!(save(&wrong).0, 409);
        let after = read();
        assert_eq!(after["version"], receipt["version"]);
        assert_eq!(after[field], second[field]);
    }
}

#[test]
fn un_tableau_illisible_ne_presente_pas_un_document_vide() {
    let srv = start_server();
    let board = srv.root.join(".fig_thumbs/board.tldr.json");
    fs::create_dir_all(board.parent().unwrap()).unwrap();
    for raw in ["null", "[]", "{", "1"] {
        fs::write(&board, raw).unwrap();
        assert_eq!(http(srv.port, "GET", "/board/load", None).0, 422);
        assert_eq!(fs::read_to_string(&board).unwrap(), raw);
    }
}
