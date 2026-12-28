use super::*;
use serde_json::json;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};
use tokio_tungstenite::{connect_async, tungstenite::Message as ClientFrame};

type Client =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

struct CatalogGuard(Arc<AtomicUsize>);
impl Drop for CatalogGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

struct Fixture {
    state: AppState,
    url: String,
    active: Arc<AtomicUsize>,
    /// Barrière des requêtes `testGate` : chacune attend un jeton que le test
    /// donne par `gate.add_permits(1)`. Elle remplace un délai fixe quand le
    /// test doit tenir une action « en cours » sans dépendre de l'horloge.
    gate: Arc<tokio::sync::Semaphore>,
    /// `requestId` des sondes, dans l'ordre où leur route a FINI de
    /// s'exécuter. L'ordre d'arrivée des réponses, lui, n'est pas garanti :
    /// chaque réponse est relayée par sa propre tâche après la libération de
    /// la réservation (voir `ws_dispatch::execute`).
    log: Arc<std::sync::Mutex<Vec<String>>>,
    task: tokio::task::JoinHandle<()>,
    _dir: tempfile::TempDir,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn fixture(deadline: Duration) -> (Client, Fixture) {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::new(
        AppPaths::from_app_dir(dir.path().into()),
        None,
        "now".into(),
        "test".into(),
        "test".into(),
        "/tmp/server".into(),
    )
    .with_test_provider("fake");
    let active = Arc::new(AtomicUsize::new(0));
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    let log = Arc::new(std::sync::Mutex::new(Vec::new()));
    let state_handler = state.clone();
    let active_handler = active.clone();
    let gate_handler = gate.clone();
    let log_handler = log.clone();
    let app = Router::new().route(
        "/",
        get(move |ws: WebSocketUpgrade| {
            let state = state_handler.clone();
            let active = active_handler.clone();
            let gate = gate_handler.clone();
            let log = log_handler.clone();
            async move {
                crate::ws_connection::limits(ws).on_upgrade(move |socket| {
                    handle_socket_with_router(
                        socket,
                        state,
                        move |state, text| {
                            let active = active.clone();
                            let gate = gate.clone();
                            let log = log.clone();
                            async move {
                                let request: Value = serde_json::from_str(&text).unwrap();
                                if let Some(delay) = request["testDelay"].as_u64() {
                                    active.fetch_add(1, Ordering::SeqCst);
                                    let _guard = CatalogGuard(active.clone());
                                    if request["sync"] == true {
                                        std::thread::sleep(Duration::from_millis(delay));
                                    } else {
                                        tokio::time::sleep(Duration::from_millis(delay)).await;
                                    }
                                }
                                if request["testGate"] == true {
                                    active.fetch_add(1, Ordering::SeqCst);
                                    let _guard = CatalogGuard(active.clone());
                                    gate.acquire().await.unwrap().forget();
                                }
                                if request["probe"] == true {
                                    if request["type"] == "interrupt" {
                                        crate::send::handle_interrupt(&state, &request).await;
                                    }
                                    log.lock().unwrap().push(
                                        request["requestId"].as_str().unwrap_or("").to_string(),
                                    );
                                    return vec![
                                        json!({"type":"probe", "requestId":request["requestId"]})
                                            .to_string(),
                                    ];
                                }
                                if request["type"] == "listPlugins" {
                                    active.fetch_add(1, Ordering::SeqCst);
                                    let _guard = CatalogGuard(active);
                                    tokio::time::sleep(Duration::from_millis(
                                        request["delay"].as_u64().unwrap_or(60_000),
                                    ))
                                    .await;
                                    vec![json!({"type":"plugins", "plugins":[{"name":"test"}],
                            "requestId":request["requestId"], "projectRoot":request["projectRoot"]})
                                    .to_string()]
                                } else {
                                    crate::ws_router::route_ws(&state, &text).await
                                }
                            }
                        },
                        deadline,
                    )
                })
            }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let task = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let (client, _) = connect_async(format!("ws://127.0.0.1:{port}"))
        .await
        .unwrap();
    (
        client,
        Fixture {
            state,
            url: format!("ws://127.0.0.1:{port}"),
            active,
            gate,
            log,
            task,
            _dir: dir,
        },
    )
}

async fn send(client: &mut Client, message: Value) {
    client
        .send(ClientFrame::Text(message.to_string().into()))
        .await
        .unwrap();
}

async fn receive(client: &mut Client) -> Value {
    let frame = tokio::time::timeout(Duration::from_secs(2), client.next())
        .await
        .expect("socket stopped responding")
        .unwrap()
        .unwrap();
    serde_json::from_str(frame.to_text().unwrap()).unwrap()
}

#[tokio::test]
async fn slow_plugins_allow_chat_creation_streaming_and_ping_on_same_socket() {
    let (mut client, fixture) = fixture(Duration::from_secs(15)).await;
    send(
        &mut client,
        json!({"type":"listPlugins", "requestId":"slow", "projectRoot":"/p"}),
    )
    .await;
    send(&mut client, json!({"type":"ping"})).await;
    assert_eq!(receive(&mut client).await["type"], "pong");
    wait_active(&fixture, 1).await;
    send(
        &mut client,
        json!({"type":"upsertThread", "thread":{
        "id":"new-chat", "provider":"fake", "projectRoot":"", "title":"Chat test"}}),
    )
    .await;
    send(&mut client, json!({"type":"send", "threadId":"new-chat", "provider":"fake", "projectRoot":"", "prompt":"Allo"})).await;
    let mut listed = false;
    let mut answered = false;
    tokio::time::timeout(Duration::from_secs(3), async {
        while !listed || !answered {
            let message = receive(&mut client).await;
            assert_ne!(message["type"], "plugins");
            listed |= message["type"] == "threads"
                && message["threads"]
                    .as_array()
                    .is_some_and(|ts| ts.iter().any(|t| t["id"] == "new-chat"));
            answered |= message["type"] == "event" && message["event"]["kind"] == "text";
        }
    })
    .await
    .expect("chat waited for plugin discovery");
    wait_active(&fixture, 1).await;
    client.close(None).await.unwrap();
}

#[tokio::test]
async fn plugin_timeout_is_correlated_and_does_not_poison_connection() {
    let (mut client, fixture) = fixture(Duration::from_millis(100)).await;
    let mut bus = fixture.state.subscribe_bus();
    send(
        &mut client,
        json!({"type":"listPlugins", "requestId":"timeout", "projectRoot":"/p"}),
    )
    .await;
    let reply = receive(&mut client).await;
    assert_eq!(reply["type"], "plugins");
    assert_eq!(reply["requestId"], "timeout");
    assert_eq!(reply["projectRoot"], "/p");
    assert!(reply["error"].as_str().unwrap().contains("délai"));
    wait_active(&fixture, 0).await;
    send(
        &mut client,
        json!({"type":"listPlugins", "requestId":"next", "projectRoot":"/next", "delay":1}),
    )
    .await;
    let reply = receive(&mut client).await;
    assert_eq!(reply["requestId"], "next");
    assert_eq!(reply["plugins"][0]["name"], "test");
    assert!(
        bus.try_recv().is_err(),
        "private plugin replies leaked onto shared bus"
    );
    send(&mut client, json!({"type":"ping"})).await;
    assert_eq!(receive(&mut client).await["type"], "pong");
    client.close(None).await.unwrap();
}

#[tokio::test]
async fn plugin_work_is_bounded_and_cancelled_when_socket_closes() {
    let (mut client, fixture) = fixture(Duration::from_secs(15)).await;
    for i in 0..33 {
        send(
            &mut client,
            json!({"type":"listPlugins", "requestId":i, "projectRoot":"/p"}),
        )
        .await;
    }
    let reply = receive(&mut client).await;
    assert_eq!(reply["requestId"], 32);
    assert!(reply["error"].as_str().unwrap().contains("occupé"));
    assert!(fixture.active.load(Ordering::SeqCst) <= 4);
    client.close(None).await.unwrap();
    tokio::time::timeout(Duration::from_secs(2), async {
        while fixture.active.load(Ordering::SeqCst) != 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("catalog work outlived the socket");
}

/// Une lecture ordinaire finit par être servie. Le délai de l'essai est court :
/// sur une machine chargée il peut expirer ; on redemande, dans une limite.
async fn served(client: &mut Client, request: Value, kind: &str) {
    let answered = async {
        loop {
            send(client, request.clone()).await;
            let reply = receive(client).await;
            if reply["type"] == kind {
                break;
            }
            assert_eq!(reply["code"], "REQUEST_TIMEOUT");
        }
    };
    tokio::time::timeout(Duration::from_secs(10), answered)
        .await
        .unwrap_or_else(|_| panic!("jamais servie : {request}"));
}

async fn wait_active(fixture: &Fixture, count: usize) {
    tokio::time::timeout(Duration::from_secs(2), async {
        while fixture.active.load(Ordering::SeqCst) != count {
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    })
    .await
    .expect("worker count did not converge");
}

#[tokio::test]
async fn blocked_history_and_saturated_reads_leave_controls_and_sidebar_available() {
    let (mut client, fixture) = fixture(Duration::from_secs(15)).await;
    for i in 0..8 {
        send(
            &mut client,
            json!({"type":"getHistory","threadId":"old","requestId":i,"testDelay":60000}),
        )
        .await;
    }
    wait_active(&fixture, 4).await;
    send(
        &mut client,
        json!({"type":"getHistory","threadId":"old","requestId":"overflow"}),
    )
    .await;
    let reply = receive(&mut client).await;
    assert_eq!(reply["code"], "REQUEST_BUSY");
    assert_eq!(reply["requestId"], "overflow");
    send(
        &mut client,
        json!({"type":"interrupt","threadId":"old","requestId":"stop","probe":true}),
    )
    .await;
    assert_eq!(receive(&mut client).await["requestId"], "stop");
    send(&mut client, json!({"type":"listThreads"})).await;
    assert_eq!(receive(&mut client).await["type"], "threads");
    send(&mut client, json!({"type":"send","threadId":"independent","provider":"fake","prompt":"hello","projectRoot":""})).await;
    loop {
        let response = receive(&mut client).await;
        if response["type"] == "event" && response["event"]["kind"] == "text" {
            break;
        }
    }
    assert_eq!(fixture.active.load(Ordering::SeqCst), 4);
    client.close(None).await.unwrap();
    wait_active(&fixture, 0).await;
}

#[tokio::test]
async fn synchronous_read_timeout_keeps_budget_until_os_work_finishes_across_reconnect() {
    let (mut first, fixture) = fixture(Duration::from_millis(50)).await;
    let (mut second, _) = connect_async(&fixture.url).await.unwrap();
    for client in [&mut first, &mut second] {
        for i in 0..4 {
            send(
                client,
                json!({"type":"getHistory","requestId":i,"testDelay":500,"sync":true}),
            )
            .await;
        }
    }
    wait_active(&fixture, 8).await;
    send(&mut first, json!({"type":"ping"})).await;
    // Deadline responses may precede the pong, but never an OS wait.
    loop {
        if receive(&mut first).await["type"] == "pong" {
            break;
        }
    }
    for _ in 0..4 {
        let response = receive(&mut second).await;
        assert_eq!(response["code"], "REQUEST_TIMEOUT");
    }
    first.close(None).await.unwrap();
    second.close(None).await.unwrap();
    let (mut third, _) = connect_async(&fixture.url).await.unwrap();
    send(&mut third, json!({"type":"getHistory","requestId":"again"})).await;
    assert_eq!(receive(&mut third).await["code"], "REQUEST_TIMEOUT");
    served(&mut third, json!({"type":"listThreads"}), "threads").await;
    wait_active(&fixture, 0).await;
    served(
        &mut third,
        json!({"type":"getHistory","threadId":"empty"}),
        "history",
    )
    .await;
    third.close(None).await.unwrap();
}

#[tokio::test]
async fn ordered_actions_stay_fifo_but_other_chats_and_interrupt_pass() {
    let (mut client, fixture) = fixture(Duration::from_secs(15)).await;
    send(&mut client, json!({"type":"upsertThread","thread":{"id":"a"},"requestId":"first","probe":true,"testDelay":150})).await;
    send(
        &mut client,
        json!({"type":"send","threadId":"a","requestId":"second","probe":true}),
    )
    .await;
    send(
        &mut client,
        json!({"type":"upsertThread","thread":{"id":"b"},"requestId":"other","probe":true}),
    )
    .await;
    assert_eq!(receive(&mut client).await["requestId"], "other");
    send(
        &mut client,
        json!({"type":"interrupt","threadId":"a","requestId":"stop","probe":true}),
    )
    .await;
    assert_eq!(receive(&mut client).await["requestId"], "stop");
    // Replies are forwarded by independent tasks after execution releases its
    // reservation. The cancelled action may acknowledge before the first.
    let replies = [receive(&mut client).await, receive(&mut client).await];
    assert!(replies.iter().any(|reply| reply["requestId"] == "first"));
    let cancelled = replies.iter().find(|reply| reply["requestId"] == "second").unwrap();
    assert_eq!(cancelled["code"], "REQUEST_CANCELLED");
    assert!(fixture.state.threads().lock().await.get("a").is_none());
    client.close(None).await.unwrap();
}

#[tokio::test]
async fn accepted_mutations_finish_after_disconnect_and_order_new_socket_actions() {
    let (mut client, fixture) = fixture(Duration::from_millis(40)).await;
    send(
        &mut client,
        json!({"type":"upsertThread","thread":{"id":"persist","title":"first"},"testDelay":180}),
    )
    .await;
    wait_active(&fixture, 1).await;
    assert_eq!(receive(&mut client).await["type"], "requestDelayed");
    client.close(None).await.unwrap();
    let (mut next, _) = connect_async(&fixture.url).await.unwrap();
    send(
        &mut next,
        json!({"type":"upsertThread","thread":{"id":"persist","title":"last"}}),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let reply = receive(&mut next).await;
            if reply["type"] == "threads"
                && reply["threads"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|t| t["id"] == "persist" && t["title"] == "last")
            {
                break;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(
        fixture
            .state
            .threads()
            .lock()
            .await
            .get("persist")
            .unwrap()
            .title,
        "last"
    );
    next.close(None).await.unwrap();
}

#[tokio::test]
async fn slow_knowledge_read_and_terminal_open_do_not_block_stop() {
    let (mut client, fixture) = fixture(Duration::from_secs(15)).await;
    send(
        &mut client,
        json!({"type":"kbGbrainPage","slug":"slow","testDelay":60000}),
    )
    .await;
    // L'ouverture du terminal reste en cours tant que le test ne lève pas la
    // barrière : Stop doit répondre pendant qu'elle tourne. L'ancien délai de
    // 100 ms rendait le test dépendant de l'horloge (docs/TESTS_INSTABLES.md).
    send(
        &mut client,
        json!({"type":"termOpen","termId":"t","requestId":"open","probe":true,"testGate":true}),
    )
    .await;
    send(
        &mut client,
        json!({"type":"termInput","termId":"t","requestId":"input","probe":true}),
    )
    .await;
    // La lecture lente et l'ouverture du terminal sont toutes deux en cours.
    wait_active(&fixture, 2).await;
    send(
        &mut client,
        json!({"type":"interrupt","threadId":"a","requestId":"stop","probe":true}),
    )
    .await;
    assert_eq!(receive(&mut client).await["requestId"], "stop");
    fixture.gate.add_permits(1);
    // Chaque réponse est relayée par sa propre tâche une fois la réservation
    // du terminal libérée : « input » peut arriver avant « open ». Ce qui est
    // garanti, et vérifié ici, c'est que les deux aboutissent malgré la lecture
    // lente, et que le terminal les EXÉCUTE dans l'ordre reçu.
    let mut replies = std::collections::BTreeSet::new();
    for _ in 0..2 {
        let reply = receive(&mut client).await;
        assert_eq!(reply["type"], "probe", "{reply}");
        replies.insert(reply["requestId"].as_str().unwrap().to_string());
    }
    assert_eq!(
        replies,
        ["input", "open"].map(String::from).into_iter().collect()
    );
    assert_eq!(*fixture.log.lock().unwrap(), ["stop", "open", "input"]);
    client.close(None).await.unwrap();
}

#[tokio::test]
async fn stop_does_not_cancel_a_send_received_after_it() {
    let (mut client, fixture) = fixture(Duration::from_secs(15)).await;
    // Stop reste en cours (barrière) pendant que le send arrive : c'est le cas
    // à garder. L'ancien délai de 100 ms pouvait s'écouler avant que
    // wait_active ne l'observe sous charge.
    send(&mut client, json!({"type":"interrupt","threadId":"again","requestId":"stop","probe":true,"testGate":true})).await;
    wait_active(&fixture, 1).await;
    send(
        &mut client,
        json!({"type":"send","threadId":"again","requestId":"new","probe":true}),
    )
    .await;
    // Le ping est traité en ligne, dans l'ordre des trames : sa réponse prouve
    // que le send a été reçu et enregistré pendant que Stop tournait encore
    // (Stop est retenu, le send attend derrière lui, rien d'autre ne répond).
    send(&mut client, json!({"type":"ping"})).await;
    assert_eq!(receive(&mut client).await["type"], "pong");
    fixture.gate.add_permits(1);
    // Les deux réponses sont relayées par des tâches indépendantes : leur ordre
    // d'arrivée n'est pas garanti. L'ordre d'exécution l'est (journal).
    let replies = [receive(&mut client).await, receive(&mut client).await];
    let stop = replies
        .iter()
        .find(|reply| reply["requestId"] == "stop")
        .expect("Stop sans réponse");
    assert_eq!(stop["type"], "probe", "{stop}");
    let new = replies
        .iter()
        .find(|reply| reply["requestId"] == "new")
        .expect("send sans réponse");
    // Un send annulé répondrait une erreur REQUEST_CANCELLED.
    assert_eq!(new["type"], "probe", "{new}");
    assert_eq!(*fixture.log.lock().unwrap(), ["stop", "new"]);
    client.close(None).await.unwrap();
}

#[tokio::test]
async fn busy_git_diff_keeps_the_component_response_envelope() {
    let (mut client, _fixture) = fixture(Duration::from_secs(15)).await;
    for i in 0..32 {
        send(&mut client, json!({"type":"listPlugins","requestId":i})).await;
    }
    send(
        &mut client,
        json!({"type":"gitDiff","requestId":"diff","path":"a.rs","projectRoot":"/project"}),
    )
    .await;
    let response = receive(&mut client).await;
    assert_eq!(response["type"], "gitDiff");
    assert_eq!(response["path"], "a.rs");
    assert_eq!(response["projectRoot"], "/project");
    assert_eq!(response["code"], "REQUEST_BUSY");
    assert!(response["error"].as_str().unwrap().contains("occupé"));
    client.close(None).await.unwrap();
}

#[tokio::test]
async fn missed_bus_events_close_socket_and_allow_resynchronization() {
    let (mut client, fixture) = fixture(Duration::from_secs(15)).await;
    send(&mut client, json!({"type":"ping"})).await;
    assert_eq!(receive(&mut client).await["type"], "pong");
    // No yield: deterministically overrun the bounded broadcast subscription.
    for i in 0..256 {
        fixture
            .state
            .publish(json!({"type":"probe","index":i}).to_string());
    }
    tokio::time::timeout(Duration::from_secs(2), async {
        while let Some(Ok(frame)) = client.next().await {
            if frame.is_close() {
                break;
            }
        }
    })
    .await
    .expect("a lost event stream must reconnect, not continue incomplete");
    let (mut next, _) = connect_async(&fixture.url).await.unwrap();
    send(&mut next, json!({"type":"listThreads"})).await;
    assert_eq!(receive(&mut next).await["type"], "threads");
    next.close(None).await.unwrap();
}

#[tokio::test]
async fn histories_keep_the_revision_captured_before_a_concurrent_action() {
    let (mut client, fixture) = fixture(Duration::from_secs(15)).await;
    send(
        &mut client,
        json!({"type":"getHistory","threadId":"a","testGate":true}),
    )
    .await;
    wait_active(&fixture, 1).await;
    send(
        &mut client,
        json!({"type":"upsertThread","thread":{"id":"a"}}),
    )
    .await;
    assert_eq!(receive(&mut client).await["type"], "threads");
    // L'historique n'est rendu qu'une fois l'écriture répondue : avec un délai
    // fixe, une machine lente le laissait passer devant elle.
    fixture.gate.add_permits(1);
    let old = receive(&mut client).await;
    assert_eq!(old["type"], "history");
    send(&mut client, json!({"type":"getHistory","threadId":"a"})).await;
    let fresh = receive(&mut client).await;
    assert_eq!(fresh["type"], "history");
    assert_eq!(old["historyEpoch"], fresh["historyEpoch"]);
    assert!(old["historyRevision"].as_u64().unwrap() < fresh["historyRevision"].as_u64().unwrap());
    client.close(None).await.unwrap();
}

#[tokio::test]
async fn startup_preferences_are_available_even_when_expensive_reads_are_full() {
    let (mut client, _fixture) = fixture(Duration::from_secs(15)).await;
    for i in 0..4 {
        send(&mut client, json!({"type":"listPlugins","requestId":i})).await;
    }
    for kind in ["getSettings", "listHighlights", "listAutomations"] {
        send(
            &mut client,
            json!({"type":kind,"probe":true,"requestId":kind}),
        )
        .await;
        let response = receive(&mut client).await;
        assert_eq!(response["type"], "probe");
        assert_eq!(response["requestId"], kind);
    }
    client.close(None).await.unwrap();
}

#[tokio::test]
async fn startup_read_burst_queues_and_history_bypasses_slow_catalogs() {
    let (mut client, fixture) = fixture(Duration::from_secs(15)).await;
    for i in 0..12 {
        send(
            &mut client,
            json!({"type":"listPlugins", "requestId":i, "testGate":true, "delay":0}),
        )
        .await;
    }
    wait_active(&fixture, 4).await;
    send(
        &mut client,
        json!({"type":"getHistory", "threadId":"empty"}),
    )
    .await;
    let history = receive(&mut client).await;
    assert_eq!(history["type"], "history");
    assert_eq!(fixture.active.load(Ordering::SeqCst), 4);
    fixture.gate.add_permits(12);
    let mut ids = std::collections::HashSet::new();
    for _ in 0..12 {
        let reply = receive(&mut client).await;
        assert_eq!(reply["type"], "plugins");
        assert!(reply.get("code").is_none(), "{reply}");
        ids.insert(reply["requestId"].as_u64().unwrap());
        assert!(fixture.active.load(Ordering::SeqCst) <= 4);
    }
    assert_eq!(ids.len(), 12);
    client.close(None).await.unwrap();
    wait_active(&fixture, 0).await;
}

#[tokio::test]
async fn connector_catalog_has_a_bounded_longer_budget_without_blocking_ping() {
    let (mut client, _fixture) = fixture(Duration::from_millis(200)).await;
    for kind in ["listPlugins", "listCodexApps"] {
    send(&mut client, json!({"type":kind, "requestId":"apps", "probe":true, "testDelay":300})).await;
    send(&mut client, json!({"type":"ping"})).await;
    assert_eq!(receive(&mut client).await["type"], "pong");
    let result = receive(&mut client).await;
    assert_eq!(result["type"], "probe");
    assert_eq!(result["requestId"], "apps");
    }
}

/// Plan 078 : deleteAutomation est une requête ordonnée sans couloir, donc une
/// barrière globale. Tant qu'elle gardait le verrou du magasin, elle ne
/// répondait jamais et toutes les mutations ordonnées suivantes (envois,
/// surlignages, réglages) restaient en file jusqu'à la relance.
#[tokio::test]
async fn delete_automation_answers_and_releases_ordered_queue() {
    let (mut client, _fixture) = fixture(Duration::from_secs(15)).await;
    send(
        &mut client,
        json!({"type":"createAutomation","automation":{
            "name":"Veille","prompt":"p","rrule":"FREQ=DAILY","kind":"cron"}}),
    )
    .await;
    let id = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let reply = receive(&mut client).await;
            if reply["type"] == "automations" {
                if let Some(id) = reply["automations"][0]["id"].as_str() {
                    break id.to_string();
                }
            }
        }
    })
    .await
    .expect("createAutomation sans réponse");
    send(&mut client, json!({"type":"deleteAutomation","id":id})).await;
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let reply = receive(&mut client).await;
            if reply["type"] == "automations"
                && reply["automations"].as_array().is_some_and(Vec::is_empty)
            {
                break;
            }
        }
    })
    .await
    .expect("deleteAutomation ne répond pas");
    send(
        &mut client,
        json!({"type":"upsertThread","thread":{"id":"after-delete","title":"t"}}),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let reply = receive(&mut client).await;
            if reply["type"] == "threads"
                && reply["threads"]
                    .as_array()
                    .is_some_and(|ts| ts.iter().any(|t| t["id"] == "after-delete"))
            {
                break;
            }
        }
    })
    .await
    .expect("la mutation ordonnée suivante reste bloquée derrière deleteAutomation");
    client.close(None).await.unwrap();
}

/// Lit les trames jusqu'à celle qui satisfait `pred` (délai global `secs`).
/// Rend aussi toutes les trames vues, pour vérifier ce qui n'a PAS eu lieu.
async fn receive_until(
    client: &mut Client,
    secs: u64,
    what: &str,
    pred: impl Fn(&Value) -> bool,
) -> (Value, Vec<Value>) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(secs);
    let mut seen = Vec::new();
    loop {
        let frame = tokio::time::timeout_at(deadline, client.next())
            .await
            .unwrap_or_else(|_| panic!("attendu en vain : {what}\nvu : {seen:#?}"))
            .unwrap()
            .unwrap();
        let Ok(text) = frame.to_text() else { continue };
        let Ok(value) = serde_json::from_str::<Value>(text) else { continue };
        if pred(&value) {
            return (value, seen);
        }
        seen.push(value);
    }
}

fn notebook_event<'a>(frame: &'a Value, event: &str) -> Option<&'a Value> {
    (frame["type"] == "notebookEvent" && frame["data"]["event"] == event).then(|| &frame["data"])
}

/// De bout en bout par la vraie connexion de l'app, avec un vrai ipykernel :
/// une cellule plus longue que le délai des requêtes (ici 1 s, 15 s dans
/// l'app) va jusqu'au bout au lieu d'être coupée ; `input()` reçoit sa
/// réponse ; Enregistrer écrit les sorties.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn notebook_long_cell_and_input_over_the_real_socket() {
    let Ok(python) = std::env::var("ATELIER_TEST_IPYKERNEL_PYTHON") else {
        eprintln!("ATELIER_TEST_IPYKERNEL_PYTHON absent : test ipykernel réel sauté");
        return;
    };
    let (mut client, fixture) = fixture(Duration::from_secs(1)).await;
    let project = tempfile::tempdir().unwrap();
    // Le projet porte son env (.venv) : c'est lui que l'onglet choisit.
    let prefix = std::path::Path::new(&python).parent().unwrap().parent().unwrap();
    std::os::unix::fs::symlink(prefix, project.path().join(".venv")).unwrap();
    let nb = project.path().join("analyse.ipynb");
    let cell = |id: &str, src: &str| {
        json!({"id": id, "cell_type": "code", "source": src, "outputs": [], "metadata": {}, "execution_count": null})
    };
    std::fs::write(
        &nb,
        json!({
            "nbformat": 4, "nbformat_minor": 5, "metadata": {},
            "cells": [
                cell("slow", "import time\nfor i in range(3):\n    print('tic', i, flush=True)\n    time.sleep(1)"),
                cell("ask", "nom = input('Votre nom ? ')\nprint('bonjour', nom)"),
            ]
        })
        .to_string(),
    )
    .unwrap();
    let root = project.path().display().to_string();
    let path = nb.display().to_string();
    let reply_to = |id: &'static str| move |v: &Value| v["type"] == "notebookCommand" && v["requestId"] == id;

    send(&mut client, json!({"type":"notebookCommand","requestId":"open","op":"open","path":path,"projectRoot":root})).await;
    let (opened, _) = receive_until(&mut client, 10, "open", reply_to("open")).await;
    assert!(opened["error"].is_null(), "{opened}");

    // 1. Cellule de 3 s, délai des requêtes 1 s : réponse immédiate, puis la
    //    cellule finit (sorties complètes) sans erreur de délai.
    let started = tokio::time::Instant::now();
    send(&mut client, json!({"type":"notebookCommand","requestId":"run","op":"runCell","path":path,"projectRoot":root,"cellId":"slow"})).await;
    let (reply, _) = receive_until(&mut client, 5, "réponse runCell", reply_to("run")).await;
    assert_eq!(reply["data"]["started"], true, "{reply}");
    assert!(started.elapsed() < Duration::from_secs(1), "runCell a attendu la fin de la cellule");
    let (done, seen) = receive_until(&mut client, 60, "fin de la cellule lente", |v| {
        notebook_event(v, "cellUpdated")
            .is_some_and(|d| d["cell"]["id"] == "slow" && d["running"] == false)
    })
    .await;
    let text = done["data"]["cell"]["outputs"][0]["text"].as_str().unwrap_or("");
    assert_eq!(text, "tic 0\ntic 1\ntic 2\n", "{done}");
    assert!(
        !seen.iter().any(|v| v["code"] == "REQUEST_TIMEOUT" || v["code"] == "REQUEST_DELAYED"),
        "délai dépassé renvoyé à l'onglet : {seen:#?}"
    );
    assert!(seen.iter().any(|v| notebook_event(v, "runFailed").is_some()) == false);

    // 2. input() : la demande arrive, la réponse passe pendant que la
    //    cellule tourne.
    send(&mut client, json!({"type":"notebookCommand","requestId":"run2","op":"runCell","path":path,"projectRoot":root,"cellId":"ask"})).await;
    let (asked, _) = receive_until(&mut client, 30, "inputRequested", |v| notebook_event(v, "inputRequested").is_some()).await;
    assert_eq!(asked["data"]["cellId"], "ask");
    assert_eq!(asked["data"]["prompt"], "Votre nom ? ");
    send(&mut client, json!({"type":"notebookCommand","requestId":"answer","op":"sendInput","path":path,"projectRoot":root,"value":"Ada"})).await;
    let (answered, _) = receive_until(&mut client, 10, "réponse sendInput", reply_to("answer")).await;
    assert!(answered["error"].is_null(), "{answered}");
    let (done, _) = receive_until(&mut client, 30, "fin de la cellule input", |v| {
        notebook_event(v, "cellUpdated")
            .is_some_and(|d| d["cell"]["id"] == "ask" && d["running"] == false)
    })
    .await;
    let text: String = done["data"]["cell"]["outputs"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|o| o["text"].as_str())
        .collect();
    assert!(text.contains("bonjour Ada"), "{done}");

    // 3. Enregistrer écrit les sorties dans le fichier.
    send(&mut client, json!({"type":"notebookCommand","requestId":"save","op":"save","path":path,"projectRoot":root})).await;
    let (saved, _) = receive_until(&mut client, 10, "save", reply_to("save")).await;
    assert_eq!(saved["data"]["snapshot"]["unsaved"], false, "{saved}");
    let on_disk: Value = serde_json::from_str(&std::fs::read_to_string(&nb).unwrap()).unwrap();
    assert_eq!(on_disk["cells"][0]["outputs"][0]["text"], json!(["tic 0\n", "tic 1\n", "tic 2\n"]));

    fixture.state.notebooks().shutdown_all().await;
    client.close(None).await.unwrap();
}

/// Une image PNG en `n` mégaoctets de base64, telle que l'app l'envoie.
fn image_collee(id: &str, mega: usize) -> Value {
    json!({"type":"saveImage", "requestId":id, "dataURL":format!("data:image/png;base64,{}", "QUJD".repeat(mega << 18))})
}

async fn receive_within(client: &mut Client, secs: u64) -> Value {
    let frame = tokio::time::timeout(Duration::from_secs(secs), client.next())
        .await
        .expect("socket stopped responding")
        .expect("la connexion s'est fermée")
        .unwrap();
    serde_json::from_str(frame.to_text().unwrap()).unwrap()
}

#[tokio::test]
async fn une_grande_capture_collee_est_enregistree_sans_couper_la_connexion() {
    let (mut client, _fixture) = fixture(Duration::from_secs(15)).await;
    send(&mut client, image_collee("grande", 20)).await;
    let reply = receive_within(&mut client, 20).await;
    assert_eq!(reply["type"], "imageSaved", "{reply}");
    assert_eq!(reply["requestId"], "grande");
    let path = reply["path"].as_str().unwrap();
    assert_eq!(std::fs::metadata(path).unwrap().len(), (20 << 20) / 4 * 3);
    send(&mut client, json!({"type":"ping"})).await;
    assert_eq!(receive(&mut client).await["type"], "pong");
}

#[tokio::test]
async fn un_message_trop_lourd_est_refuse_en_mots_sans_couper_la_connexion() {
    let (mut client, _fixture) = fixture(Duration::from_secs(15)).await;
    send(&mut client, json!({"type":"send", "threadId":"a", "clientMessageId":"m1", "provider":"fake",
        "projectRoot":"", "prompt":"é".repeat(5 << 20)})).await;
    let reply = receive_within(&mut client, 20).await;
    assert_eq!((reply["type"].as_str(), reply["code"].as_str()), (Some("error"), Some("REQUEST_TOO_LARGE")));
    assert_eq!((reply["requestType"].as_str(), reply["clientMessageId"].as_str()), (Some("send"), Some("m1")));
    assert!(reply["message"].as_str().unwrap().contains("11 Mo, la limite est de 8 Mo"), "{reply}");
    send(&mut client, json!({"type":"ping"})).await;
    assert_eq!(receive(&mut client).await["type"], "pong");
}

#[tokio::test]
async fn coller_une_image_n_attend_ni_ne_retient_aucune_conversation() {
    let (mut client, fixture) = fixture(Duration::from_secs(15)).await;
    send(&mut client, json!({"type":"upsertThread","thread":{"id":"a"},"requestId":"a","probe":true,"testGate":true})).await;
    wait_active(&fixture, 1).await;
    send(&mut client, image_collee("image", 0)).await;
    assert_eq!(receive(&mut client).await["requestId"], "image");
    send(&mut client, json!({"type":"upsertThread","thread":{"id":"b"},"requestId":"b","probe":true})).await;
    assert_eq!(receive(&mut client).await["requestId"], "b");
    fixture.gate.add_permits(1);
    assert_eq!(receive(&mut client).await["requestId"], "a");
}

/// L'iPhone dit bonjour à chaque lecture : ce bonjour ne met aucune
/// conversation en attente derrière l'action lente d'une autre.
#[tokio::test]
async fn un_bonjour_ne_retient_aucune_conversation() {
    let (mut client, fixture) = fixture(Duration::from_secs(15)).await;
    send(&mut client, json!({"type":"upsertThread","thread":{"id":"a"},"requestId":"a","probe":true,"testGate":true})).await;
    wait_active(&fixture, 1).await;
    send(&mut client, json!({"type":"clientHello","clientInstanceId":"telephone-live"})).await;
    send(&mut client, json!({"type":"upsertThread","thread":{"id":"b"},"requestId":"b","probe":true})).await;
    assert_eq!(receive(&mut client).await["requestId"], "b");
    fixture.gate.add_permits(1);
    assert_eq!(receive(&mut client).await["requestId"], "a");
}

/// Qui ouvre une conversation, ou retrouve sa connexion, pendant qu'une réponse
/// s'écrit reçoit ce qui est déjà écrit, puis la suite, sans trou.
#[tokio::test]
async fn ouvrir_un_fil_pendant_une_reponse_montre_ce_qui_est_deja_ecrit() {
    let (_bureau, fixture) = fixture(Duration::from_secs(15)).await;
    let emit = crate::send::make_emit(fixture.state.clone(), "fil".into());
    let harnais = fixture.state.harness().harness_for("fil", "claude", emit).await;
    let ecrit = |event: Value| {
        let harnais = harnais.clone();
        async move {
            let mut harnais = harnais.lock().await;
            let tour = harnais.active_turn_id().unwrap().to_string();
            harnais.emit(&tour, event, None).unwrap();
        }
    };
    harnais.lock().await.start_turn(None, None, Some(json!({"kind":"user","text":"Raconte."}))).unwrap();
    ecrit(json!({"kind":"thinking_delta","text":"Par où commencer"})).await;
    ecrit(json!({"kind":"delta","text":"Le glacier "})).await;
    ecrit(json!({"kind":"delta","text":"recule "})).await;

    let (mut telephone, _) = connect_async(&fixture.url).await.unwrap();
    // Un autre fil n'a rien à redire, un bonjour sans fil non plus.
    send(&mut telephone, json!({"type":"clientHello","clientInstanceId":"t"})).await;
    send(&mut telephone, json!({"type":"clientHello","clientInstanceId":"t","threadId":"autre"})).await;
    send(&mut telephone, json!({"type":"clientHello","clientInstanceId":"t","threadId":"fil"})).await;
    let pensee = receive(&mut telephone).await;
    assert_eq!((pensee["threadId"].as_str(), pensee["event"]["kind"].as_str()), (Some("fil"), Some("thinking_set")), "{pensee}");
    assert_eq!(pensee["event"]["text"], "Par où commencer");
    let texte = receive(&mut telephone).await;
    assert_eq!((texte["event"]["kind"].as_str(), texte["event"]["text"].as_str()), (Some("stream_set"), Some("Le glacier recule ")));
    ecrit(json!({"kind":"delta","text":"depuis 1984."})).await;
    let suite = receive(&mut telephone).await;
    assert_eq!((suite["event"]["kind"].as_str(), suite["event"]["text"].as_str()), (Some("delta"), Some("depuis 1984.")));
    let rang = |message: &Value| message.pointer("/event/meta/sequence").and_then(Value::as_u64).unwrap();
    assert!(rang(&pensee) < rang(&texte) && rang(&texte) < rang(&suite));
}
