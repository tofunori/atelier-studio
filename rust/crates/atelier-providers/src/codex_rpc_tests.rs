use super::*;
use tempfile::TempDir;

pub(crate) struct FakeCodex {
    pub dir: TempDir,
}

#[tokio::test]
async fn opened_sessions_do_not_survive_connection_replacement() {
    let fake = FakeCodex::new("normal");
    let server = fake.server();
    server.request("thread/start", json!({})).await.unwrap();
    assert!(server.has_open_thread("native"));
    server.fail_for_test();
    assert!(!server.has_open_thread("native"));
    server.request("thread/resume", json!({"threadId":"native"})).await.unwrap();
    assert!(server.has_open_thread("native"));
}
impl FakeCodex {
    pub fn new(mode: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("mode"), mode).unwrap();
        // Un lien, pas une copie : un `fork` d'un autre essai pendant l'écriture
        // garderait le fichier ouvert, et il ne se lancerait pas (« Text file busy »).
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake_codex.py");
        std::os::unix::fs::symlink(script, dir.path().join("codex")).unwrap();
        Self { dir }
    }
    pub fn server(&self) -> CodexAppServer {
        CodexAppServer::for_test(self.dir.path().join("codex"), Duration::from_secs(2))
    }
    pub fn requests(&self) -> Vec<Value> {
        std::fs::read_to_string(self.dir.path().join("requests"))
            .unwrap_or_default()
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect()
    }
    fn boots(&self) -> usize {
        std::fs::read_to_string(self.dir.path().join("boots"))
            .unwrap_or_default()
            .lines()
            .count()
    }
}

#[tokio::test]
async fn simultaneous_requests_share_one_ready_initialization() {
    let fake = FakeCodex::new("slow-init");
    let server = Arc::new(fake.server());
    let mut tasks = Vec::new();
    for _ in 0..8 {
        let server = server.clone();
        tasks.push(tokio::spawn(async move {
            server.request("ping", json!({})).await.unwrap()
        }));
    }
    for task in tasks {
        assert_eq!(task.await.unwrap()["method"], "ping");
    }
    assert_eq!(fake.boots(), 1);
    let requests = fake.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|r| r["method"] == "initialize")
            .count(),
        1
    );
    assert_eq!(requests[0]["method"], "initialize");
    assert_eq!(requests[1]["method"], "initialized");
}

/// L'app-server ferme ses commandes quand son entrée se ferme. Tué, ou prévenu
/// par un signal, il les laisse tourner seules (macOS).
#[tokio::test]
async fn a_closed_client_lets_codex_end_its_commands() {
    for close in [true, false] {
        let fake = FakeCodex::new("commande");
        let server = fake.server();
        server.request("ping", json!({})).await.unwrap();
        if close {
            server.close().await;
        } else {
            drop(server);
        }
        assert!(crate::agent_groups::commande_finie(&fake.dir.path().join("commande")).await);
    }
}

#[tokio::test]
async fn failed_initialization_can_retry_with_a_fresh_process() {
    let fake = FakeCodex::new("init-fail-first");
    let server = fake.server();
    assert!(server
        .request("ping", json!({}))
        .await
        .unwrap_err()
        .contains("initialization failed"));
    assert_eq!(
        server.request("ping", json!({})).await.unwrap()["method"],
        "ping"
    );
    assert_eq!(fake.boots(), 2);
}

#[tokio::test]
async fn initialization_timeout_closes_unready_connection_and_recovers() {
    let fake = FakeCodex::new("init-hang");
    let mut server = fake.server();
    assert!(server.ensure().await.unwrap_err().contains("n'a pas répondu à temps"));
    // La reprise lance un nouveau programme : sur une machine chargée, il lui
    // faut plus que les deux secondes qu'on vient d'attendre exprès.
    server.timeout_override = Some(Duration::from_secs(30));
    let old = server.current().unwrap();
    assert!(old.is_closed());
    assert!(old.state.lock().unwrap().pending.is_empty());
    std::fs::write(fake.dir.path().join("mode"), "normal").unwrap();
    server.ensure().await.unwrap();
    old.stop("old cleanup").await;
    assert_eq!(
        server.request("ping", json!({})).await.unwrap()["method"],
        "ping"
    );
    assert_eq!(fake.boots(), 2);
}

#[tokio::test]
async fn expired_request_is_removed_and_late_reply_cannot_complete_another_request() {
    let fake = FakeCodex::new("normal");
    let server = fake.server();
    server.ensure().await.unwrap();
    assert!(server
        .request("late", json!({}))
        .await
        .unwrap_err()
        .contains("n'a pas répondu à temps (late)"));
    assert!(server
        .current()
        .unwrap()
        .state
        .lock()
        .unwrap()
        .pending
        .is_empty());
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(
        server.request("ping", json!({})).await.unwrap()["method"],
        "ping"
    );
    assert_eq!(fake.boots(), 1);
}

#[tokio::test]
async fn cancelled_caller_removes_its_pending_request() {
    let fake = FakeCodex::new("normal");
    let server = Arc::new(fake.server());
    server.ensure().await.unwrap();
    let task_server = server.clone();
    let task = tokio::spawn(async move { task_server.request("never", json!({})).await });
    tokio::time::timeout(Duration::from_secs(1), async {
        while server
            .current()
            .unwrap()
            .state
            .lock()
            .unwrap()
            .pending
            .is_empty()
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    task.abort();
    let _ = task.await;
    assert!(server
        .current()
        .unwrap()
        .state
        .lock()
        .unwrap()
        .pending
        .is_empty());
    assert_eq!(
        server.request("ping", json!({})).await.unwrap()["method"],
        "ping"
    );
}

#[tokio::test]
async fn process_exit_fails_pending_requests_then_allows_recovery() {
    let fake = FakeCodex::new("normal");
    let server = fake.server();
    let error = server.request("exit", json!({})).await.unwrap_err();
    assert!(error.starts_with("Codex s'est arrêté avant d'avoir fini"), "{error}");
    assert_eq!(
        server.request("ping", json!({})).await.unwrap()["method"],
        "ping"
    );
    assert_eq!(fake.boots(), 2);
}

#[tokio::test]
async fn terminal_notification_is_dispatched_before_eof_failure() {
    let fake = FakeCodex::new("normal");
    let server = fake.server();
    server.ensure().await.unwrap();
    let statuses = Arc::new(StdMutex::new(Vec::new()));
    let observed = statuses.clone();
    server
        .set_handler(
            "native",
            Arc::new(move |_, params| {
                observed
                    .lock()
                    .unwrap()
                    .push(params["turn"]["status"].clone());
                true
            }),
        )
        .await;
    let _ = server.request("finish-then-exit", json!({})).await;
    tokio::time::timeout(Duration::from_secs(1), async {
        while !server.current().unwrap().is_closed() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(statuses.lock().unwrap()[0], "completed");
}

#[tokio::test]
async fn bound_thread_requests_and_cleanup_never_migrate_to_replacement_process() {
    let fake = FakeCodex::new("normal");
    let server = fake.server();
    let (_, old) = server.open_thread("thread/start", json!({})).await.unwrap();
    assert!(server.request("exit", json!({})).await.is_err());
    server.ensure().await.unwrap();
    let connection = server.current().unwrap();
    let called = Arc::new(AtomicBool::new(false));
    let flag = called.clone();
    server
        .set_handler(
            "native",
            Arc::new(move |_, _| {
                flag.store(true, Ordering::SeqCst);
                true
            }),
        )
        .await;
    assert!(old
        .request("thread/settings/update", json!({"threadId":"native"}))
        .await
        .is_err());
    drop(old);
    connection.dispatch(json!({"method":"turn/completed","params":{"threadId":"native","turn":{"status":"completed"}}}));
    assert!(called.load(Ordering::SeqCst));
    assert!(!fake
        .requests()
        .iter()
        .any(|r| r["method"] == "thread/settings/update"));
}

#[tokio::test]
async fn goal_observer_keeps_rpc_order_without_a_turn_handler() {
    let fake = FakeCodex::new("normal");
    let server = fake.server();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    server.set_observer(Arc::new(move |method, params| tx.send((method.to_string(), params.clone())).is_ok()));
    server.request("thread/goal/get", json!({"threadId":"native"})).await.unwrap();
    let first = tokio::time::timeout(Duration::from_secs(2), rx.recv()).await.unwrap().unwrap();
    let second = tokio::time::timeout(Duration::from_secs(2), rx.recv()).await.unwrap().unwrap();
    // Une relecture se reconnaît : elle ne dit souvent rien de neuf.
    assert_eq!((&first.1["goal"]["objective"], &first.1["relu"]), (&json!("snapshot"), &json!(true)));
    assert_eq!((&second.1["goal"]["objective"], &second.1["relu"]), (&json!("newer"), &Value::Null));
    server.clear_handler("native").await;
    server.request("thread/goal/clear", json!({"threadId":"native"})).await.unwrap();
    let cleared = tokio::time::timeout(Duration::from_secs(2), rx.recv()).await.unwrap().unwrap();
    assert_eq!(cleared.0, "thread/goal/cleared");
}
