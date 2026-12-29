use super::*;
use crate::codex_rpc::tests::FakeCodex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

fn provider(fake: &FakeCodex) -> CodexProvider {
    CodexProvider::with_server(fake.server(), Duration::from_millis(100), Duration::from_millis(150), Duration::from_millis(200))
}
fn request(
    events: Arc<StdMutex<Vec<Value>>>,
    probes: Arc<AtomicUsize>,
    cancel: Arc<AtomicBool>,
) -> SendRequest {
    SendRequest {
        additional_directories: vec![],
        thread_id: "ui".into(),
        turn_id: "ui-turn".into(),
        prompt: "test".into(),
        inputs: None,
        project_root: "/tmp".into(),
        session_id: None,
        model: None,
        effort: None,
        fast_mode: false,
        permission_mode: None,
        on_event: Arc::new(move |e| events.lock().unwrap().push(e)),
        on_session_opened: None,
        on_interaction: None,
        is_cancelled: Arc::new(move || {
            probes.fetch_add(1, Ordering::SeqCst);
            cancel.load(Ordering::SeqCst)
        }),
        consigne: None,
        goal: None,
        atelier_mcp: None,
        ..Default::default()
    }
}
fn interrupts(fake: &FakeCodex) -> usize {
    fake.requests()
        .iter()
        .filter(|r| r["method"] == "turn/interrupt")
        .count()
}

#[tokio::test]
async fn reading_three_goals_does_not_open_sessions_or_start_tools() {
    let fake = FakeCodex::new("normal");
    let provider = provider(&fake);
    let annonces = annonces(&provider);
    for session in ["native-a", "native-b", "native-c"] {
        let result = provider.native_command("goalGet", json!({
            "threadId": format!("ui-{session}"), "sessionId": session,
            "projectRoot": "/tmp",
        })).await.unwrap();
        assert_eq!(result["goal"]["objective"], "snapshot");
        assert!(!provider.server.has_open_thread(session));
    }
    let requests = fake.requests();
    assert_eq!(requests.iter().filter(|r| r["method"] == "thread/goal/get").count(), 3);
    let relus = annonces.lock().unwrap().iter()
        .filter(|(_, event)| event["__relu"] == true && event["goal"]["objective"] == "snapshot").count();
    assert_eq!(relus, 3, "{annonces:?}");
    assert!(!requests.iter().any(|r| matches!(r["method"].as_str(),
        Some("thread/start" | "thread/resume" | "turn/start"))));
}

/// Un objectif ou une compaction n'ouvre pas la session avec plus de droits que
/// ceux de la conversation.
#[tokio::test]
async fn native_commands_keep_the_permission_mode_of_the_conversation() {
    for (mode, sandbox, approval) in [
        (json!("default"), "workspace-write", json!("untrusted")),
        (json!("plan"), "read-only", codex_safety(Some("plan")).1),
        (json!("bypassPermissions"), "danger-full-access", json!("never")),
        (Value::Null, "read-only", json!("on-request")),
    ] {
        let fake = FakeCodex::new("normal");
        let provider = provider(&fake);
        provider.native_command("goalSet", json!({
            "threadId": "ui", "sessionId": "native", "projectRoot": "/tmp", "objective": "o", "permissionMode": mode,
        })).await.unwrap();
        let requests = fake.requests();
        let opened = &requests.iter().find(|r| r["method"] == "thread/resume").unwrap()["params"];
        assert_eq!((opened["sandbox"].as_str(), &opened["approvalPolicy"]), (Some(sandbox), &approval), "{mode}");
    }
}

/// Un Codex d'avant ne connaît pas la règle fine du mode plan : il garde celle
/// qui refuse tout, au lieu d'échouer.
#[tokio::test]
async fn un_ancien_codex_garde_son_mode_plan() {
    let fake = FakeCodex::new("ancien");
    let mut req = request(Arc::default(), Arc::default(), Arc::default());
    req.permission_mode = Some("plan".into());
    let result = provider(&fake).send(req).await;
    assert!(result.ok, "{:?}", result.error);
    for method in ["thread/start", "turn/start"] {
        let regles: Vec<Value> = fake.requests().iter()
            .filter(|r| r["method"] == method).map(|r| r["params"]["approvalPolicy"].clone()).collect();
        assert_eq!(regles, [codex_safety(Some("plan")).1, json!("never")], "{method}");
    }
}

#[tokio::test]
async fn goal_read_recovers_empty_new_session_without_replaying_mutations() {
    let fake = FakeCodex::new("goal-empty-once");
    let provider = provider(&fake);
    let result = provider.native_command("goalGet", json!({"threadId":"ui","sessionId":"native","projectRoot":"/tmp"})).await;
    assert!(result.is_ok(), "{result:?}");
    assert_eq!(fake.requests().iter().filter(|r| r["method"] == "thread/goal/get").count(), 2);
    assert!(!fake.requests().iter().any(|r| matches!(r["method"].as_str(),
        Some("thread/start" | "thread/resume" | "turn/start" | "thread/goal/set"))));
}

#[tokio::test]
async fn goal_read_does_not_resume_an_open_session_before_turn_start() {
    let fake = FakeCodex::new("normal");
    let provider = provider(&fake);
    provider.server.request("thread/start", json!({})).await.unwrap();
    assert!(provider.active.lock().unwrap().is_empty());
    assert!(provider.native_command("goalGet", json!({"threadId":"ui","sessionId":"native"})).await.is_ok());
    assert!(!fake.requests().iter().any(|r| r["method"] == "thread/resume"));
}

#[tokio::test]
async fn goal_read_retry_does_not_interfere_with_concurrent_session_opening() {
    let fake = FakeCodex::new("goal-empty-once");
    let provider = Arc::new(provider(&fake));
    provider.server.request("test/ready", json!({})).await.unwrap();
    let p = provider.clone();
    let read = tokio::spawn(async move {
        p.native_command("goalGet", json!({"threadId":"ui","sessionId":"native"})).await
    });
    tokio::time::timeout(Duration::from_secs(1), async {
        while !fake.requests().iter().any(|r| r["method"] == "thread/goal/get") {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    }).await.unwrap();
    provider.server.request("thread/start", json!({})).await.unwrap();
    assert!(read.await.unwrap().is_ok());
    assert!(!fake.requests().iter().any(|r| r["method"] == "thread/resume"));
}

#[tokio::test]
async fn first_message_after_goal_read_still_initializes_thread_mcp() {
    let fake = FakeCodex::new("normal");
    let provider = provider(&fake);
    provider.native_command("goalGet", json!({"threadId":"ui","sessionId":"native"})).await.unwrap();
    assert!(!provider.server.has_open_thread("native"));
    let mut req = request(Arc::default(), Arc::default(), Arc::default());
    req.session_id = Some("native".into());
    req.atelier_mcp = Some(atelier_mcp());
    assert!(provider.send(req).await.ok);
    let requests = fake.requests();
    let resume = requests.iter().find(|r| r["method"] == "thread/resume").unwrap();
    assert_eq!(resume["params"]["config"]["mcp_servers"]["atelier_test"]["command"], "/tmp/atelier-test-mcp");
    assert_eq!(requests.iter().filter(|r| r["method"] == "thread/resume").count(), 1);
    assert_eq!(requests.iter().filter(|r| r["method"] == "turn/start").count(), 1);
}

#[tokio::test]
async fn goal_read_keeps_real_failures_visible_and_bounds_empty_session_retries() {
    for (mode, attempts) in [("goal-store-error", 1), ("goal-empty-always", 5)] {
        let fake = FakeCodex::new(mode);
        let provider = provider(&fake);
        let error = provider.native_command("goalGet", json!({"threadId":"ui","sessionId":"native"})).await.unwrap_err();
        assert!(error.contains(if attempts == 1 { "permission denied" } else { "is empty" }));
        assert_eq!(fake.requests().iter().filter(|r| r["method"] == "thread/goal/get").count(), attempts);
    }
}
#[tokio::test]
async fn completed_turn_leaves_no_cancellation_watcher() {
    let fake = FakeCodex::new("normal");
    let provider = provider(&fake);
    let events = Arc::default();
    let probes = Arc::new(AtomicUsize::new(0));
    let result = provider.send(request(events, probes.clone(), Arc::default())).await;
    assert!(result.ok, "{:?}", result.error);
    let count = probes.load(Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(probes.load(Ordering::SeqCst), count);
    assert!(provider.active.lock().unwrap().is_empty());
    assert_eq!(interrupts(&fake), 0);
}
#[tokio::test]
async fn silent_in_progress_turn_is_not_interrupted_until_explicit_cancel() {
    let fake = FakeCodex::new("turn-hang");
    let provider = Arc::new(provider(&fake));
    let events = Arc::new(StdMutex::new(vec![]));
    let cancelled = Arc::new(AtomicBool::new(false));
    let p = provider.clone();
    let req = request(events.clone(), Arc::default(), cancelled.clone());
    let send = tokio::spawn(async move { p.send(req).await });
    // L'événement de supervision part après la réponse à thread/read : attendre
    // l'événement lui-même, pas seulement la requête (course vue en CI macOS).
    let in_progress = || events.lock().unwrap().iter().any(|event| {
        event["name"] == "codex_supervision" && event["supervisionState"] == "inProgress"
    });
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let requests = fake.requests();
            if requests.iter().any(|request| request["method"] == "thread/read") && in_progress() { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
    assert_eq!(interrupts(&fake), 0);
    cancelled.store(true, Ordering::SeqCst);
    let result = tokio::time::timeout(Duration::from_secs(1), send).await.unwrap().unwrap();
    assert!(!result.ok);
    assert_eq!(result.error.as_deref(), Some("annulation demandée"));
    assert_eq!(interrupts(&fake), 1);
    let events = events.lock().unwrap();
    let terminals: Vec<_> = events
        .iter()
        .filter(|e| e["kind"] == "error" || e["kind"] == "done")
        .collect();
    assert_eq!(terminals.len(), 1);
    assert_eq!(terminals[0]["message"], "annulation demandée");
    assert!(!events.iter().any(|e| e["name"] == "__notice"), "l'arrêt est confirmé : rien à signaler");
    assert!(provider.active.lock().unwrap().is_empty());
}

#[tokio::test]
async fn unavailable_native_read_reports_uncertainty_without_interrupting() {
    let fake = FakeCodex::new("turn-hang-read-unavailable");
    let provider = Arc::new(provider(&fake));
    let events = Arc::new(StdMutex::new(vec![]));
    let cancelled = Arc::new(AtomicBool::new(false));
    let p = provider.clone();
    let req = request(events.clone(), Arc::default(), cancelled.clone());
    let send = tokio::spawn(async move { p.send(req).await });
    tokio::time::timeout(Duration::from_secs(4), async {
        loop {
            if events.lock().unwrap().iter().any(|event| {
                event["name"] == "codex_supervision"
                    && event["supervisionState"] == "unknown"
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(interrupts(&fake), 0);
    cancelled.store(true, Ordering::SeqCst);
    let result = tokio::time::timeout(Duration::from_secs(1), send)
        .await
        .unwrap()
        .unwrap();
    assert!(!result.ok);
    assert_eq!(interrupts(&fake), 1);
}
#[tokio::test]
async fn interrupt_ack_without_terminal_never_claims_a_confirmed_stop() {
    for mode in ["turn-hang-no-ack", "turn-hang-ack-only"] {
        let fake = FakeCodex::new(mode);
        let provider = Arc::new(provider(&fake));
        let cancelled = Arc::new(AtomicBool::new(false));
        let p = provider.clone();
        let events: Arc<StdMutex<Vec<Value>>> = Arc::default();
        let req = request(events.clone(), Arc::default(), cancelled.clone());
        let start = tokio::time::Instant::now();
        let send = tokio::spawn(async move { p.send(req).await });
        tokio::time::timeout(Duration::from_secs(2), async {
            while !fake.requests().iter().any(|r| r["method"] == "turn/start") {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        cancelled.store(true, Ordering::SeqCst);
        let result = send.await.unwrap();
        assert!(!result.ok);
        assert_eq!(result.error.as_deref(), Some("annulation demandée"));
        assert!(start.elapsed() < Duration::from_secs(3));
        assert_eq!(interrupts(&fake), 1);
        let events = events.lock().unwrap();
        let [.., avis, fin] = &events[..] else { panic!("{events:?}") };
        assert_eq!((&avis["name"], &fin["kind"]), (&json!("__notice"), &json!("error")), "{events:?}");
    }
}
#[tokio::test]
async fn missing_start_ack_interrupts_the_turn_identified_by_notification() {
    let fake = FakeCodex::new("start-rpc-hang");
    let provider = provider(&fake);
    let result = provider
        .send(request(Arc::default(), Arc::default(), Arc::default()))
        .await;
    assert!(!result.ok);
    assert_eq!(result.error.as_deref(), Some("Codex n'a pas répondu à temps (turn/start)."));
    assert_eq!(interrupts(&fake), 1);
}
#[tokio::test]
async fn cancellation_during_start_ack_wait_is_bounded_and_cleans_up() {
    let fake = FakeCodex::new("start-rpc-hang");
    let provider = Arc::new(provider(&fake));
    let cancelled = Arc::new(AtomicBool::new(false));
    let req = request(Arc::default(), Arc::default(), cancelled.clone());
    let p = provider.clone();
    let send = tokio::spawn(async move { p.send(req).await });
    tokio::time::timeout(Duration::from_secs(2), async {
        while !fake.requests().iter().any(|r| r["method"] == "turn/start") {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    cancelled.store(true, Ordering::SeqCst);
    let result = tokio::time::timeout(Duration::from_secs(1), send)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(result.error.as_deref(), Some("annulation demandée"));
    assert!(provider.active.lock().unwrap().is_empty());
    assert_eq!(interrupts(&fake), 1);
}
#[tokio::test]
async fn dropped_send_interrupts_on_its_connection_and_releases_active_turn() {
    let fake = FakeCodex::new("turn-hang");
    let provider = Arc::new(provider(&fake));
    let p = provider.clone();
    let send = tokio::spawn(async move {
        p.send(request(Arc::default(), Arc::default(), Arc::default()))
            .await
    });
    tokio::time::timeout(Duration::from_secs(2), async {
        while provider
            .active
            .lock()
            .unwrap()
            .get("ui")
            .and_then(|t| t.turn_id.as_ref())
            .is_none()
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    send.abort();
    let _ = send.await;
    assert!(provider.active.lock().unwrap().is_empty());
    tokio::time::timeout(Duration::from_secs(1), async {
        while interrupts(&fake) == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn dropped_send_before_ack_or_started_still_interrupts_delayed_native_turn() {
    let fake = FakeCodex::new("start-delayed");
    let provider = Arc::new(provider(&fake));
    let p = provider.clone();
    let send = tokio::spawn(async move {
        p.send(request(Arc::default(), Arc::default(), Arc::default()))
            .await
    });
    tokio::time::timeout(Duration::from_secs(2), async {
        while !fake.requests().iter().any(|r| r["method"] == "turn/start") {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert!(provider.active.lock().unwrap()["ui"].turn_id.is_none());
    send.abort();
    let _ = send.await;
    assert!(provider.active.lock().unwrap().is_empty());
    tokio::time::timeout(Duration::from_secs(2), async {
        while interrupts(&fake) == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(interrupts(&fake), 1);
}

#[tokio::test]
async fn transport_failure_during_interrupt_cannot_confirm_native_stop() {
    let fake = FakeCodex::new("turn-hang-no-ack");
    let provider = Arc::new(provider(&fake));
    let cancelled = Arc::new(AtomicBool::new(false));
    let p = provider.clone();
    let events: Arc<StdMutex<Vec<Value>>> = Arc::default();
    let req = request(events.clone(), Arc::default(), cancelled.clone());
    let send = tokio::spawn(async move {
        p.send(req).await
    });
    tokio::time::timeout(Duration::from_secs(2), async {
        while !fake.requests().iter().any(|r| r["method"] == "turn/start") {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    cancelled.store(true, Ordering::SeqCst);
    tokio::time::timeout(Duration::from_secs(2), async {
        while interrupts(&fake) == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    provider.server.fail_for_test();
    let result = send.await.unwrap();
    assert_eq!(result.error.as_deref(), Some("annulation demandée"));
    assert!(events.lock().unwrap().iter().any(|e| e["name"] == "__notice"), "l'arrêt n'est pas confirmé : il se signale");
}

#[tokio::test]
async fn native_session_binding_finishes_before_first_turn_start() {
    let fake = FakeCodex::new("normal");
    let mut req = request(Arc::default(), Arc::default(), Arc::default());
    let request_log = fake.dir.path().join("requests");
    let bound = Arc::new(AtomicBool::new(false));
    let bound_flag = bound.clone();
    req.on_session_opened = Some(Arc::new(move |native_id| {
        let request_log = request_log.clone();
        let bound_flag = bound_flag.clone();
        Box::pin(async move {
            assert_eq!(native_id, "native");
            let log = std::fs::read_to_string(request_log).unwrap();
            assert!(log.contains("thread/start"));
            assert!(!log.contains("turn/start"));
            bound_flag.store(true, Ordering::SeqCst);
            Ok(())
        })
    }));
    let result = provider(&fake).send(req).await;
    assert!(result.ok, "{:?}", result.error);
    assert!(bound.load(Ordering::SeqCst));
}

#[tokio::test]
async fn failed_native_session_binding_prevents_first_turn_start() {
    let fake = FakeCodex::new("normal");
    let mut req = request(Arc::default(), Arc::default(), Arc::default());
    req.on_session_opened = Some(Arc::new(|_| {
        Box::pin(async { Err("threads.json indisponible".to_string()) })
    }));
    let result = provider(&fake).send(req).await;
    assert!(!result.ok);
    assert!(result.error.unwrap().contains("liaison Atelier non sauvegardée"));
    let requests = fake.requests();
    assert!(requests.iter().any(|request| request["method"] == "thread/start"));
    assert!(!requests.iter().any(|request| request["method"] == "turn/start"));
}

#[tokio::test]
async fn resumed_session_is_bound_before_turn_start() {
    let fake = FakeCodex::new("normal");
    let mut req = request(Arc::default(), Arc::default(), Arc::default());
    req.session_id = Some("saved-native".to_string());
    let request_log = fake.dir.path().join("requests");
    req.on_session_opened = Some(Arc::new(move |native_id| {
        let request_log = request_log.clone();
        Box::pin(async move {
            assert_eq!(native_id, "native");
            let log = std::fs::read_to_string(request_log).unwrap();
            assert!(log.contains("thread/resume"));
            assert!(!log.contains("turn/start"));
            Ok(())
        })
    }));
    let result = provider(&fake).send(req).await;
    assert!(result.ok, "{:?}", result.error);
    let requests = fake.requests();
    let reprises: Vec<_> = requests.iter().filter(|request| request["method"] == "thread/resume").collect();
    assert_eq!(reprises.len(), 1);
    assert_eq!(reprises[0]["params"]["excludeTurns"], true, "tout l'historique reviendrait à chaque message");
    assert!(!requests.iter().any(|request| request["method"] == "thread/start"));
}

/// Codex n'a plus la conversation (rollout effacé ou abîmé, autre machine), ou ne
/// sait pas l'arrêter au bon endroit : le tour n'a pas commencé, rien ne
/// s'affiche en échec, le runtime la rouvre.
#[tokio::test]
async fn une_conversation_perdue_est_signalee_sans_echec_affiche() {
    let cas = [("effacee", None), ("abimee", None), ("effacee", Some("first")), ("retour", Some("perdu")), ("retour-ancien", Some("first"))];
    for (mode, at) in cas {
        let fake = FakeCodex::new(mode);
        let events = Arc::new(StdMutex::new(vec![]));
        let mut req = request(events.clone(), Arc::default(), Arc::default());
        req.session_id = Some("0199-perdue".into());
        req.fork = at.map(|at| Fork { at: Some(at.into()), goal: false });
        let result = provider(&fake).send(req).await;
        assert!(result.is_session_gone(), "{mode} {at:?} : {result:?}");
        assert_eq!(result.session_id.as_deref(), Some("0199-perdue"));
        let events = events.lock().unwrap();
        assert!(!events.iter().any(|e| matches!(e["kind"].as_str(), Some("error" | "done"))), "{events:?}");
        let requests = fake.requests();
        assert!(!requests.iter().any(|r| matches!(r["method"].as_str(), Some("thread/start" | "turn/start"))));
    }
}

fn steer(prompt: &str) -> SteerRequest {
    SteerRequest { thread_id: "ui".into(), message_id: "m2".into(), prompt: prompt.into(), ..Default::default() }
}

/// Codex a donné son identifiant au tour : un message peut le viser.
async fn tour_ouvert(provider: &CodexProvider) {
    tokio::time::timeout(Duration::from_secs(2), async {
        while provider.active.lock().unwrap().get("ui").is_none_or(|tour| tour.turn_id.is_none()) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }).await.unwrap();
}

/// Un message pendant un tour est offert à CE tour, jamais à un autre : trop
/// tôt il attend, à l'identifiant périmé il vise le bon, refusé il le dit.
#[tokio::test]
async fn un_message_en_route_vise_le_tour_vivant_et_n_en_ouvre_aucun() {
    for (mode, attendu) in [("turn-hang", SteerOutcome::Taken), ("turn-hang-review", SteerOutcome::Closed)] {
        let fake = FakeCodex::new(mode);
        let provider = Arc::new(provider(&fake));
        assert_eq!(provider.steer(&steer("trop tôt")).await, SteerOutcome::NoTurn);
        let cancelled = Arc::new(AtomicBool::new(false));
        let req = request(Arc::default(), Arc::default(), cancelled.clone());
        let p = provider.clone();
        let send = tokio::spawn(async move { p.send(req).await });
        tour_ouvert(&provider).await;
        assert_eq!(provider.steer(&steer("précision")).await, attendu, "{mode}");
        if attendu == SteerOutcome::Taken {
            provider.active.lock().unwrap().get_mut("ui").unwrap().turn_id = Some("périmé".into());
            assert_eq!(provider.steer(&steer("encore")).await, SteerOutcome::Taken);
            provider.active.lock().unwrap().get_mut("ui").unwrap().turn_id = Some("turn".into());
        }
        cancelled.store(true, Ordering::SeqCst);
        tokio::time::timeout(Duration::from_secs(2), send).await.unwrap().unwrap();
        assert_eq!(provider.steer(&steer("trop tard")).await, SteerOutcome::NoTurn);
        assert_eq!(fake.requests().iter().filter(|r| r["method"] == "turn/start").count(), 1);
    }
}

/// Un chat de deux réponses, `m1` et `m2`, chacune dans son tour natif.
fn deux_reponses() -> Vec<Value> {
    let message = |id: &str, reponse: &str| json!({"kind": "user", "meta": {"eventId": id, "turnId": reponse}});
    let texte = |reponse: &str, natif: &str| json!({"kind": "text", "meta": {"eventId": natif, "turnId": reponse, "nativeTurnId": natif}});
    vec![message("m1", "r1"), texte("r1", "first"), message("m2", "r2"), texte("r2", "second")]
}

/// Revenir avant `m2` ne fait que lire la session : si le chat ne peut pas être
/// coupé ensuite, rien n'est à défaire.
#[tokio::test]
async fn revenir_lit_la_session_sans_y_toucher() {
    let events = deux_reponses();
    let copie = || Resume { session_id: "s".into(), fork: Some(Fork { at: Some("first".into()), goal: false }), missing: vec![] };
    for (mode, branch, attendu) in [
        ("retour", false, Ok(Some(copie()))),
        ("retour-actif", false, Err("Codex répond encore : réessaie après son arrêt".to_string())),
        ("retour-actif", true, Ok(Some(copie()))),
        ("retour-refus", false, Err("serveur saturé".to_string())),
        ("effacee", false, Ok(None)),
        ("abimee", false, Ok(None)),
    ] {
        let fake = FakeCodex::new(mode);
        let cut = Cut { kept: &events[..2], removed: &events[2..], branch };
        assert_eq!(provider(&fake).session_until("s", &cut).await, attendu, "{mode}");
        let requests = fake.requests();
        let faites: Vec<_> = requests.iter().filter_map(|r| r["method"].as_str()).filter(|method| method.starts_with("thread/")).collect();
        assert_eq!(faites, ["thread/read"], "{mode}");
    }
}

fn atelier_mcp() -> crate::traits::AtelierMcpLaunch {
    crate::traits::AtelierMcpLaunch {
        command: "/tmp/atelier-test-mcp".into(),
        server_name: "atelier_test".into(),
        env: Default::default(),
        linked: false,
        restriction: None,
        skills: None,
    }
}

/// Une copie sans les outils d'Atelier ne les aurait jamais, et poursuivrait
/// seule un objectif que le chat ne montre plus.
#[tokio::test]
async fn la_suite_va_dans_une_copie_qui_a_les_outils_du_chat() {
    for goal in [false, true] {
        let fake = FakeCodex::new("retour");
        let provider = provider(&fake);
        provider.attribuer("s", "source");
        let mut req = request(Arc::default(), Arc::default(), Arc::default());
        req.session_id = Some("s".into());
        req.fork = Some(Fork { at: Some("first".into()), goal });
        req.atelier_mcp = Some(atelier_mcp());
        let result = provider.send(req).await;
        assert!(result.ok, "{:?}", result.error);
        assert_eq!(result.session_id.as_deref(), Some("copie"));
        let requests = fake.requests();
        assert!(!requests.iter().any(|r| matches!(r["method"].as_str(), Some("thread/start" | "thread/resume"))));
        let fork = &requests.iter().find(|r| r["method"] == "thread/fork").unwrap()["params"];
        assert_eq!((&fork["threadId"], &fork["lastTurnId"], &fork["deferGoalContinuation"]), (&json!("s"), &json!("first"), &json!(goal)));
        assert_eq!(fork["config"]["mcp_servers"]["atelier_test"]["command"], "/tmp/atelier-test-mcp");
        let turn = requests.iter().find(|r| r["method"] == "turn/start").unwrap();
        assert_eq!(turn["params"]["threadId"], "copie");
        assert_eq!(provider.goal_owners.lock().unwrap()["s"], "source", "la session copiée a changé de chat");
    }
}

/// Une commande native peut venir avant le premier message : la copie est faite
/// pour elle, et rien d'autre ne démarre.
#[tokio::test]
async fn une_copie_se_fait_aussi_sans_message() {
    let fake = FakeCodex::new("retour");
    let copie = json!({"sessionId": "s", "at": "first", "goal": true, "projectRoot": "/tmp", "permissionMode": "plan"});
    assert_eq!(provider(&fake).native_command("fork", copie).await, Ok(json!({"sessionId": "copie"})));
    let requests = fake.requests();
    let fork = requests.last().unwrap();
    assert_eq!((&fork["method"], &fork["params"]["lastTurnId"]), (&json!("thread/fork"), &json!("first")));
    assert_eq!((&fork["params"]["deferGoalContinuation"], &fork["params"]["sandbox"]), (&json!(true), &json!("read-only")));
}

/// Codex accepte un message ajouté, puis un Stop le devance : il ne le lira
/// jamais. La fin le dit, pour qu'il lui soit redonné.
#[tokio::test]
async fn la_fin_dit_les_messages_que_codex_n_a_pas_lus() {
    for (mode, non_lus) in [("turn-hang", json!(["m2"])), ("turn-hang-lit", json!([])), ("turn-hang-review", json!([]))] {
        let fake = FakeCodex::new(mode);
        let provider = Arc::new(provider(&fake));
        let events = Arc::new(StdMutex::new(vec![]));
        let cancelled = Arc::new(AtomicBool::new(false));
        let mut req = request(events.clone(), Arc::default(), cancelled.clone());
        req.message_id = Some("m1".into());
        let p = provider.clone();
        let send = tokio::spawn(async move { p.send(req).await });
        tour_ouvert(&provider).await;
        provider.steer(&steer("précision")).await;
        cancelled.store(true, Ordering::SeqCst);
        tokio::time::timeout(Duration::from_secs(2), send).await.unwrap().unwrap();
        assert_eq!(events.lock().unwrap().last().unwrap()["session"], json!({"unread": non_lus}), "{mode}");
        let requests = fake.requests();
        let donne = |method: &str| requests.iter().find(|r| r["method"] == method).unwrap()["params"]["clientUserMessageId"].clone();
        assert_eq!((donne("turn/start"), donne("turn/steer")), (json!("m1"), json!("m2")));
    }
    // Refusé avant de commencer, lu, ou lu par un Codex qui ne dit pas quoi.
    for (mode, session) in [("depart-refuse", json!({"unread": ["m1"]})), ("normal", json!({"unread": []})), ("ancien", Value::Null)] {
        let fake = FakeCodex::new(mode);
        let events = Arc::new(StdMutex::new(vec![]));
        let mut req = request(events.clone(), Arc::default(), Arc::default());
        req.message_id = Some("m1".into());
        provider(&fake).send(req).await;
        assert_eq!(events.lock().unwrap().last().unwrap()["session"], session, "{mode}");
    }
}

#[tokio::test]
async fn legacy_completion_recovers_once_without_interrupt_and_native_completion_wins() {
    for mode in ["legacy-complete", "legacy-and-native"] {
        let fake = FakeCodex::new(mode);
        let mut provider = provider(&fake);
        provider.idle = Duration::from_secs(5);
        let events = Arc::new(StdMutex::new(vec![]));
        let result = tokio::time::timeout(Duration::from_secs(3), provider.send(request(events.clone(), Arc::default(), Arc::default()))).await.unwrap();
        assert!(result.ok, "{mode}: {:?}", result.error);
        assert_eq!(events.lock().unwrap().iter().filter(|event| event["kind"] == "done").count(), 1);
        assert_eq!(interrupts(&fake), 0);
        tokio::time::sleep(Duration::from_millis(800)).await;
        assert_eq!(events.lock().unwrap().iter().filter(|event| event["kind"] == "done").count(), 1);
    }
}

#[tokio::test]
async fn child_completion_does_not_finish_parent() {
    let fake = FakeCodex::new("child-complete");
    let mut provider = provider(&fake);
    provider.idle = Duration::from_millis(100);
    let cancelled = Arc::new(AtomicBool::new(false));
    let cancel = cancelled.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(350)).await;
        cancel.store(true, Ordering::SeqCst);
    });
    let result = provider.send(request(Arc::default(), Arc::default(), cancelled)).await;
    assert!(!result.ok);
    assert!(result.error.unwrap().contains("annulation demandée"));
    assert_eq!(interrupts(&fake), 1);
}

#[tokio::test]
async fn human_question_pauses_idle_timeout_and_resumes_after_response() {
    let fake = FakeCodex::new("human-wait");
    let provider = provider(&fake);
    let mut req = request(Arc::default(), Arc::default(), Arc::default());
    req.on_interaction = Some(Arc::new(|_, _| Box::pin(async {
        tokio::time::sleep(Duration::from_millis(350)).await;
        Some(json!({"answers":{}}))
    })));
    let result = provider.send(req).await;
    assert!(result.ok, "{:?}", result.error);
    assert_eq!(interrupts(&fake), 0);
}

/// Codex demande l'accord d'une modification sans dire laquelle. Un sous-agent
/// la demande depuis sa propre session : elle revient à la réponse qui l'a lancé.
#[tokio::test]
async fn une_demande_d_accord_dit_ce_qu_elle_modifie() {
    for (mode, reason) in [("accord-patch", Value::Null), ("sous-agent", json!("Demandé par un sous-agent"))] {
        let fake = FakeCodex::new(mode);
        let provider = provider(&fake);
        let mut req = request(Arc::default(), Arc::default(), Arc::default());
        let demandes = Arc::new(StdMutex::new(vec![]));
        let vues = demandes.clone();
        req.on_interaction = Some(Arc::new(move |method, params| {
            vues.lock().unwrap().push(crate::codex_approval_spec(&method, &params).unwrap());
            Box::pin(async { Some(json!({"allow":true})) })
        }));
        let result = provider.send(req).await;
        assert!(result.ok, "{mode} {:?}", result.error);
        let demandes = demandes.lock().unwrap();
        assert_eq!(demandes[0]["detail"], "neuf.md", "{mode}");
        assert_eq!(demandes[0]["preview"], json!([{"path":"neuf.md","oldText":"","newText":"bonjour\n"}]), "{mode}");
        assert_eq!(demandes[0]["reason"], reason, "{mode}");
        assert!(fake.requests().iter().any(|r| r["id"] == 77 && r["result"]["decision"] == "accept"), "{mode}");
    }
}

/// « Accès complet » choisi au milieu d'une réponse vaut pour ses demandes
/// suivantes. Codex garde le reste jusqu'au message d'après.
#[tokio::test]
async fn l_acces_complet_vaut_des_la_demande_suivante() {
    for (depart, choisis, now, cartes) in [
        ("default", vec!["bypassPermissions"], vec![true], 1),
        ("default", vec!["bypassPermissions", "default"], vec![true, true], 3),
        ("default", vec!["acceptEdits"], vec![false], 3),
        ("acceptEdits", vec!["auto"], vec![true], 3),
        ("plan", vec!["bypassPermissions"], vec![false], 3),
    ] {
        let fake = FakeCodex::new("trois-accords");
        let provider = Arc::new(provider(&fake));
        let mut req = request(Arc::default(), Arc::default(), Arc::default());
        req.permission_mode = Some(depart.into());
        let vus = Arc::new(StdMutex::new((0, vec![])));
        let (agent, noter, a_choisir) = (provider.clone(), vus.clone(), choisis.clone());
        req.on_interaction = Some(Arc::new(move |_, _| {
            let (agent, noter, choisis) = (agent.clone(), noter.clone(), a_choisir.clone());
            Box::pin(async move {
                let premiere = {
                    let mut vus = noter.lock().unwrap();
                    vus.0 += 1;
                    vus.0 == 1
                };
                for mode in choisis.into_iter().filter(|_| premiere) {
                    let now = agent.set_permission_mode("ui", mode).await;
                    noter.lock().unwrap().1.push(now);
                }
                Some(json!({"allow": true}))
            })
        }));
        let result = provider.send(req).await;
        assert!(result.ok, "{depart} {choisis:?} {:?}", result.error);
        assert_eq!(*vus.lock().unwrap(), (cartes, now), "{depart} {choisis:?}");
        let accordees = fake.requests().iter().filter(|r| r["result"]["decision"] == "accept").count();
        assert_eq!(accordees, 3, "{depart} {choisis:?}");
        assert!(!provider.set_permission_mode("ui", "bypassPermissions").await, "la réponse est finie");
    }
}

/// Codex, qu'on interrompt, laisse finir les sous-agents et les commandes de la
/// réponse : un calcul de dix minutes irait au bout sans personne pour le voir.
/// Le serveur qu'une réponse d'avant a laissé tourner, lui, reste.
#[tokio::test]
async fn un_stop_arrete_tout_ce_que_la_reponse_a_lance() {
    // Le serveur interrompt aussi Codex de son côté : sa fin arrive la première.
    for avec_le_serveur in [false, true] {
        let fake = FakeCodex::new("laisse-tourner");
        let provider = Arc::new(provider(&fake));
        let premiere = provider.send(request(Arc::default(), Arc::default(), Arc::default())).await;
        assert!(premiere.ok, "{:?}", premiere.error);
        let arret = Arc::new(AtomicBool::new(false));
        let req = request(Arc::default(), Arc::default(), arret.clone());
        let p = provider.clone();
        let send = tokio::spawn(async move { p.send(req).await });
        attends("le tour", || provider.active.lock().unwrap().get("ui").is_some_and(|tour| tour.turn_id.is_some())).await;
        tokio::time::sleep(Duration::from_millis(30)).await;
        arret.store(true, Ordering::SeqCst);
        if avec_le_serveur {
            assert!(provider.interrupt("ui").await);
        }
        let result = tokio::time::timeout(Duration::from_secs(1), send).await.unwrap().unwrap();
        assert!(!result.ok);
        let demandes = fake.requests();
        let arretes = |method: &str, id: &str| -> Vec<String> {
            let params = demandes.iter().filter(|r| r["method"] == method).map(|r| &r["params"]);
            let mut arretes: Vec<_> = params.map(|p| format!("{} {}", p["threadId"], p[id]).replace('"', "")).collect();
            arretes.sort();
            arretes
        };
        assert_eq!(arretes("turn/interrupt", "turnId"), ["enfant tour-enfant", "native turn"]);
        assert_eq!(arretes("thread/backgroundTerminals/terminate", "processId"), ["enfant 3", "native 2"]);
        let ordre: Vec<_> = demandes.iter().filter_map(|r| r["method"].as_str()).rev().take(4).collect();
        assert_eq!(ordre[3], "turn/interrupt", "la réponse d'abord : sa commande finie, le modèle repartirait");
    }
}

/// Le flux casse au milieu d'une phrase : Codex la recommence, et ce qui en
/// restait à l'écran cède la place.
#[tokio::test]
async fn une_reponse_recommencee_ne_se_colle_pas_a_son_debut() {
    let fake = FakeCodex::new("flux-casse");
    let events = Arc::new(StdMutex::new(vec![]));
    let result = provider(&fake).send(request(events.clone(), Arc::default(), Arc::default())).await;
    assert!(result.ok, "{:?}", result.error);
    let events = events.lock().unwrap();
    let dits: Vec<_> = events.iter()
        .filter_map(|e| e["text"].as_str().or(e["note"].as_str()).map(|text| (e["kind"].as_str().unwrap(), text)))
        .collect();
    assert_eq!(dits, [
        ("delta", "Un déb"),
        ("heartbeat", "Connexion au modèle coupée, nouvel essai 1/5"),
        ("stream_set", "Un début"),
        ("text", "Un début entier."),
    ]);
}

/// Un tour relu donne à ses messages d'autres identifiants qu'en direct.
#[tokio::test]
async fn quiet_completed_snapshot_backfills_final_text_without_duplicate_items() {
    let fake = FakeCodex::new("silent-completed");
    let mut provider = provider(&fake);
    provider.idle = Duration::from_millis(100);
    let events = Arc::new(StdMutex::new(vec![]));
    let result = tokio::time::timeout(Duration::from_secs(25), provider.send(request(events.clone(), Arc::default(), Arc::default()))).await.unwrap();
    assert!(result.ok, "{:?}", result.error);
    let events = events.lock().unwrap();
    let texts: Vec<_> = events.iter().filter(|event| event["kind"] == "text").map(|event| event["text"].as_str().unwrap()).collect();
    assert_eq!(texts, ["OK", "Recovered final", "OK"]);
    assert_eq!(events.last().unwrap()["kind"], "done");
    assert_eq!(interrupts(&fake), 0);
}

#[tokio::test]
async fn legacy_final_payload_is_recovered_before_done() {
    let fake = FakeCodex::new("legacy-final-missing");
    let mut provider = provider(&fake);
    provider.idle = Duration::from_secs(5);
    let events = Arc::new(StdMutex::new(vec![]));
    let before = tokio::time::Instant::now();
    let result = provider.send(request(events.clone(), Arc::default(), Arc::default())).await;
    assert!(result.ok);
    assert!(before.elapsed() >= Duration::from_millis(750));
    let events = events.lock().unwrap();
    let final_index = events.iter().position(|event| event["text"] == "Recovered legacy final").unwrap();
    let done_index = events.iter().position(|event| event["kind"] == "done").unwrap();
    assert!(final_index < done_index);
}

#[tokio::test]
async fn goal_created_on_first_turn_has_an_atelier_owner_before_send_returns() {
    let fake = FakeCodex::new("goal-first-turn");
    let provider = provider(&fake);
    let goals = Arc::new(StdMutex::new(Vec::new()));
    let sink = goals.clone();
    provider.set_native_event_sink(Arc::new(move |id, event| { sink.lock().unwrap().push((id, event)); }));
    let result = provider.send(request(Arc::default(), Arc::default(), Arc::default())).await;
    assert!(result.ok);
    let goals = goals.lock().unwrap();
    assert_eq!(goals.len(), 1);
    assert_eq!(goals[0].0, "ui");
    assert_eq!(goals[0].1["goal"]["objective"], "first turn");
}

fn textes(events: &StdMutex<Vec<Value>>) -> Vec<String> {
    events.lock().unwrap().iter().filter(|event| event["kind"] == "text")
        .map(|event| event["text"].as_str().unwrap().to_string()).collect()
}
fn fins(events: &StdMutex<Vec<Value>>) -> Vec<Value> {
    events.lock().unwrap().iter().filter(|event| matches!(event["kind"].as_str(), Some("done" | "error"))).cloned().collect()
}
async fn attends(quoi: &str, pret: impl Fn() -> bool) {
    tokio::time::timeout(Duration::from_secs(3), async {
        while !pret() { tokio::time::sleep(Duration::from_millis(5)).await; }
    }).await.unwrap_or_else(|_| panic!("jamais arrivé : {quoi}"));
}
fn pauses(fake: &FakeCodex) -> usize {
    fake.requests().iter().filter(|r| r["method"] == "thread/goal/set" && r["params"]["status"] == "paused").count()
}

/// Un objectif actif fait repartir Codex tout seul : ses tours natifs qui
/// s'enchaînent ne font qu'une réponse, qui finit avec le dernier.
#[tokio::test]
async fn un_objectif_se_poursuit_dans_une_seule_reponse() {
    let fake = FakeCodex::new("objectif");
    let provider = provider(&fake);
    let events = Arc::new(StdMutex::new(vec![]));
    let result = provider.send(request(events.clone(), Arc::default(), Arc::default())).await;
    assert!(result.ok, "{:?}", result.error);
    assert_eq!(textes(&events), ["Un", "Deux"]);
    assert_eq!(fins(&events).len(), 1);
    assert_eq!(events.lock().unwrap().last().unwrap()["kind"], "done");
    assert_eq!(interrupts(&fake) + pauses(&fake), 0);
}

/// Entre deux tours natifs, aucun ne peut prendre un message : il attend la
/// suite, puis la vise.
#[tokio::test]
async fn un_message_pendant_un_objectif_vise_le_tour_natif_qui_suit() {
    let fake = FakeCodex::new("objectif-long");
    let provider = Arc::new(provider(&fake));
    let events = Arc::new(StdMutex::new(vec![]));
    let cancelled = Arc::new(AtomicBool::new(false));
    let req = request(events.clone(), Arc::default(), cancelled.clone());
    let p = provider.clone();
    let send = tokio::spawn(async move { p.send(req).await });
    attends("la suite", || textes(&events).len() == 2).await;
    let message = SteerRequest { thread_id: "ui".into(), message_id: "m".into(), prompt: "précision".into(), ..Default::default() };
    assert_eq!(provider.steer(&message).await, SteerOutcome::Taken);
    let steer = fake.requests().into_iter().find(|r| r["method"] == "turn/steer").unwrap();
    assert_eq!(steer["params"]["expectedTurnId"], "suite");
    cancelled.store(true, Ordering::SeqCst);
    send.await.unwrap();
}

/// Stop vaut pour tout le travail : l'objectif se met en pause, et la suite
/// que Codex avait déjà lancée s'arrête aussi.
#[tokio::test]
async fn stop_arrete_la_poursuite_et_met_l_objectif_en_pause() {
    for (mode, avant) in [("objectif-long", 2), ("objectif-creux", 1)] {
        let fake = FakeCodex::new(mode);
        let mut provider = provider(&fake);
        provider.stop_wait = Duration::from_secs(2);
        let provider = Arc::new(provider);
        let events = Arc::new(StdMutex::new(vec![]));
        let cancelled = Arc::new(AtomicBool::new(false));
        let req = request(events.clone(), Arc::default(), cancelled.clone());
        let p = provider.clone();
        let send = tokio::spawn(async move { p.send(req).await });
        attends(mode, || textes(&events).len() == avant).await;
        cancelled.store(true, Ordering::SeqCst);
        let result = send.await.unwrap();
        assert_eq!(result.error.as_deref(), Some("annulation demandée"), "{mode}");
        assert!(!events.lock().unwrap().iter().any(|e| e["name"] == "__notice"), "{mode}");
        assert_eq!((pauses(&fake), interrupts(&fake)), (1, 1), "{mode}");
        let arret = fake.requests().into_iter().find(|r| r["method"] == "turn/interrupt").unwrap();
        assert_eq!(arret["params"]["turnId"], "suite", "{mode}");
        assert_eq!(fins(&events).len(), 1, "{mode}");
    }
}

/// Le Stop du runtime n'attend pas la réponse : il met lui aussi l'objectif en
/// pause, sinon Codex repartirait.
#[tokio::test]
async fn l_interruption_directe_met_aussi_l_objectif_en_pause() {
    let fake = FakeCodex::new("objectif-long");
    let provider = Arc::new(provider(&fake));
    let events = Arc::new(StdMutex::new(vec![]));
    let req = request(events.clone(), Arc::default(), Arc::default());
    let p = provider.clone();
    let send = tokio::spawn(async move { p.send(req).await });
    attends("la suite", || textes(&events).len() == 2).await;
    assert!(provider.interrupt("ui").await);
    let result = tokio::time::timeout(Duration::from_secs(2), send).await.unwrap().unwrap();
    assert!(!result.ok);
    assert_eq!((pauses(&fake), interrupts(&fake)), (1, 1));
    assert_eq!(fins(&events)[0]["result"], "tour interrompu");
}

/// Un tour qu'un Stop n'a pas pu confirmer finit parfois après coup, quand le
/// suivant s'ouvre : sa fin n'est pas celle de la nouvelle réponse.
#[tokio::test]
async fn la_fin_tardive_d_un_ancien_tour_ne_ferme_pas_le_nouveau() {
    let fake = FakeCodex::new("fin-tardive");
    let events = Arc::new(StdMutex::new(vec![]));
    let result = provider(&fake).send(request(events.clone(), Arc::default(), Arc::default())).await;
    assert!(result.ok, "{:?}", result.error);
    assert_eq!(textes(&events), ["Réponse"]);
    assert_eq!(events.lock().unwrap().last().unwrap()["kind"], "done");
}

/// Codex refuse le tour, ou meurt : rien ne reste à arrêter, l'échec se dit
/// tout de suite et dans ses mots.
#[tokio::test]
async fn un_depart_refuse_ou_un_codex_mort_se_disent_sans_attendre() {
    for (mode, attendu) in [("depart-refuse", "modèle inconnu"), ("meurt", "Codex s'est arrêté avant d'avoir fini (code 1).")] {
        let fake = FakeCodex::new(mode);
        let mut provider = provider(&fake);
        provider.stop_wait = Duration::from_secs(3);
        let events = Arc::new(StdMutex::new(vec![]));
        let debut = tokio::time::Instant::now();
        let result = provider.send(request(events.clone(), Arc::default(), Arc::default())).await;
        assert_eq!(result.error.as_deref(), Some(attendu), "{mode}");
        assert!(debut.elapsed() < Duration::from_millis(1500), "{mode}: {:?}", debut.elapsed());
        assert_eq!(fins(&events).len(), 1, "{mode}");
    }
}

/// Ce que Codex annonce à Atelier hors de toute réponse.
fn annonces(provider: &CodexProvider) -> Arc<StdMutex<Vec<(String, Value)>>> {
    let annonces: Arc<StdMutex<Vec<(String, Value)>>> = Arc::default();
    let sink = annonces.clone();
    provider.set_native_event_sink(Arc::new(move |id, event| sink.lock().unwrap().push((id, event))));
    annonces
}
fn tours_seuls(annonces: &StdMutex<Vec<(String, Value)>>) -> Vec<Value> {
    annonces.lock().unwrap().iter().filter(|(id, event)| id == "ui" && event["kind"] == "native_turn").map(|(_, e)| e.clone()).collect()
}
/// Ce qu'Atelier demande à Codex. Relire l'état d'un tour silencieux n'en fait
/// pas partie : une machine lente suffit à le provoquer.
fn demandes(fake: &FakeCodex) -> Vec<String> {
    fake.requests().iter().filter_map(|r| r["method"].as_str())
        .filter(|m| !m.starts_with("initialize") && *m != "thread/read").map(str::to_string).collect()
}
fn commande(suite: Value) -> Value {
    let mut params = json!({"threadId":"ui","sessionId":"native","projectRoot":"/tmp","permissionMode":"default"});
    params.as_object_mut().unwrap().extend(suite.as_object().unwrap().clone());
    params
}
/// Suit ce que Codex fait seul, comme le ferait le runtime.
async fn suit(provider: &CodexProvider, cancel: bool) -> (SendResult, Arc<StdMutex<Vec<Value>>>) {
    let events = Arc::new(StdMutex::new(vec![]));
    let mut req = request(events.clone(), Arc::default(), Arc::new(AtomicBool::new(cancel)));
    req.session_id = Some("native".into());
    // Le mode plan vaut pour un message, pas pour ce que Codex fait de lui-même.
    req.permission_mode = Some("plan".into());
    let result = tokio::time::timeout(Duration::from_secs(3), provider.follow(req)).await.expect("suivi sans fin");
    (result, events)
}

/// Un objectif fixé au repos met Codex au travail sans qu'aucun message parte :
/// il l'annonce, et la réponse qui le suit n'en manque rien.
#[tokio::test]
async fn un_objectif_fixe_au_repos_s_annonce_et_se_suit() {
    let fake = FakeCodex::new("fidele");
    let provider = provider(&fake);
    let annonces = annonces(&provider);
    provider.native_command("goalSet", commande(json!({"objective":"o","tokenBudget":null}))).await.unwrap();
    attends("le tour seul", || !tours_seuls(&annonces).is_empty()).await;
    assert_eq!(tours_seuls(&annonces)[0]["objective"], "o");
    assert!(provider.native_turn("native"));
    // La réponse n'arrive qu'après : le premier tour a déjà fini.
    tokio::time::sleep(Duration::from_millis(100)).await;
    let (result, events) = suit(&provider, false).await;
    assert!(result.ok, "{result:?}");
    assert_eq!(textes(&events), ["Travail 1", "Travail 2"]);
    assert_eq!(fins(&events).len(), 1);
    assert_eq!(tours_seuls(&annonces).len(), 1);
    assert!(!provider.native_turn("native"));
}

/// Une compaction est un tour de Codex, qui se montre et finit comme un autre.
#[tokio::test]
async fn une_compaction_se_suit_jusqu_a_sa_fin() {
    let fake = FakeCodex::new("fidele");
    let provider = provider(&fake);
    let annonces = annonces(&provider);
    provider.native_command("compact", commande(json!({}))).await.unwrap();
    attends("la compaction", || !tours_seuls(&annonces).is_empty()).await;
    assert_eq!(tours_seuls(&annonces)[0]["objective"], Value::Null);
    let (result, events) = suit(&provider, false).await;
    assert!(result.ok, "{result:?}");
    assert!(events.lock().unwrap().iter().any(|e| e["name"] == "__compacted"), "{events:?}");
    assert_eq!(events.lock().unwrap().last().unwrap()["kind"], "done");
}

/// Une session pas encore rouverte s'ouvre seulement s'il le faut : la rouvrir
/// remettrait au travail un objectif qu'on veut justement arrêter.
#[tokio::test]
async fn une_pause_n_ouvre_pas_la_session_et_garde_le_budget() {
    for (nom, params, attendu) in [
        ("goalSet", json!({"status":"paused","objective":null,"tokenBudget":null}), vec!["thread/goal/set"]),
        ("goalClear", json!({}), vec!["thread/goal/clear"]),
        ("goalSet", json!({"status":"active","objective":null,"tokenBudget":null}), vec!["thread/goal/set", "thread/resume"]),
        ("compact", json!({}), vec!["thread/compact/start", "thread/resume", "thread/compact/start"]),
    ] {
        let fake = FakeCodex::new("fidele-actif");
        let provider = provider(&fake);
        let result = provider.native_command(nom, commande(params)).await.unwrap();
        assert_eq!(demandes(&fake), attendu);
        if nom == "goalSet" {
            assert_eq!((&result["goal"]["objective"], &result["goal"]["tokenBudget"]), (&json!("finir"), &json!(500000)));
        }
    }
}

/// Rouvrir la session relance l'objectif avant que le message parte : Codex le
/// joint au travail en cours, et tout tient dans une seule réponse.
#[tokio::test]
async fn un_message_rejoint_le_travail_que_codex_a_repris_seul() {
    let fake = FakeCodex::new("fidele-actif");
    let provider = provider(&fake);
    let annonces = annonces(&provider);
    let events = Arc::new(StdMutex::new(vec![]));
    let mut req = request(events.clone(), Arc::default(), Arc::default());
    req.session_id = Some("native".into());
    let result = provider.send(req).await;
    assert!(result.ok, "{:?}", result.error);
    let mut textes = textes(&events);
    textes.sort();
    assert_eq!(textes, ["Réponse", "Travail 1", "Travail 2"]);
    assert_eq!(fins(&events).len(), 1);
    assert!(tours_seuls(&annonces).len() <= 1);
    assert!(!provider.native_turn("native"));
}

/// Suit le travail que Codex a commencé seul ; `pendant` se joue avant que son
/// premier tour natif finisse.
async fn suit_et(provider: &Arc<CodexProvider>, pendant: impl Fn(&CodexProvider) + Send + Sync + 'static, cancel: Arc<AtomicBool>)
    -> (SendResult, Arc<StdMutex<Vec<Value>>>) {
    let events = Arc::new(StdMutex::new(vec![]));
    let mut req = request(events.clone(), Arc::default(), cancel);
    req.session_id = Some("native".into());
    let codex = provider.clone();
    req.on_interaction = Some(Arc::new(move |_, _| {
        pendant(&codex);
        Box::pin(async { Some(json!({"allow":true})) })
    }));
    let result = tokio::time::timeout(Duration::from_secs(3), provider.follow(req)).await.expect("suivi sans fin");
    (result, events)
}

/// Un message attend la fin de la réponse : elle lui laisse la place dès que
/// Codex passe d'un tour natif au suivant, sans aller au bout de l'objectif.
#[tokio::test]
async fn une_poursuite_laisse_la_place_au_message_qui_attend() {
    let fake = FakeCodex::new("fidele-accord");
    let provider = Arc::new(provider(&fake));
    let _annonces = annonces(&provider);
    provider.native_command("goalSet", commande(json!({"objective":"o"}))).await.unwrap();
    attends("le tour seul", || provider.native_turn("native")).await;
    let (result, events) = suit_et(&provider, |codex| codex.make_way("ui"), Arc::default()).await;
    assert!(result.ok, "{result:?}");
    assert_eq!(textes(&events), ["Travail 1"]);
    assert_eq!((fins(&events).len(), pauses(&fake)), (1, 0));
    // Le message accompagne la suite, que Codex a commencée sans l'attendre.
    attends("la suite", || provider.native_turn("native")).await;
    let events = Arc::new(StdMutex::new(vec![]));
    let mut req = request(events.clone(), Arc::default(), Arc::default());
    req.session_id = Some("native".into());
    let result = provider.send(req).await;
    assert!(result.ok, "{result:?}");
    let mut textes = textes(&events);
    textes.sort();
    assert_eq!(textes, ["Réponse", "Travail 2"]);
}

/// Stop l'emporte sur le message qui attendait : l'objectif se met en pause,
/// même si Codex passe justement d'un tour natif au suivant.
#[tokio::test]
async fn stop_l_emporte_sur_le_message_qui_attend() {
    let fake = FakeCodex::new("fidele-accord");
    let provider = Arc::new(provider(&fake));
    let _annonces = annonces(&provider);
    provider.native_command("goalSet", commande(json!({"objective":"o"}))).await.unwrap();
    attends("le tour seul", || provider.native_turn("native")).await;
    let cancel = Arc::new(AtomicBool::new(false));
    let stop = cancel.clone();
    let (result, _) = suit_et(&provider, move |codex| {
        codex.make_way("ui");
        stop.store(true, Ordering::SeqCst);
    }, cancel).await;
    assert!(!result.ok, "{result:?}");
    assert_eq!(pauses(&fake), 1);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!provider.native_turn("native"), "la poursuite continue après Stop");
}

fn objectifs(fake: &FakeCodex) -> Vec<Value> {
    fake.requests().into_iter().filter(|r| r["method"] == "thread/goal/set").map(|r| r["params"].clone()).collect()
}

/// `/goal …` est un message comme un autre. Son objectif se fixe une fois que
/// Codex l'a pris, avec ses droits, et la poursuite tient dans sa réponse même
/// quand le premier tour natif finit tout de suite.
#[tokio::test]
async fn un_message_fixe_son_objectif_et_sa_reponse_le_poursuit() {
    let fake = FakeCodex::new("fidele");
    let provider = provider(&fake);
    let annonces = annonces(&provider);
    let events = Arc::new(StdMutex::new(vec![]));
    let mut req = request(events.clone(), Arc::default(), Arc::default());
    req.session_id = Some("native".into());
    req.goal = Some("finir la figure".into());
    let result = provider.send(req).await;
    assert!(result.ok, "{result:?}");
    assert_eq!(textes(&events), ["Réponse", "Travail 1", "Travail 2"]);
    assert_eq!(fins(&events).len(), 1);
    assert_eq!(demandes(&fake), ["thread/resume", "turn/start", "thread/goal/set"]);
    assert_eq!(objectifs(&fake), [json!({"threadId":"native", "objective":"finir la figure", "status":"active", "origin":"user"})]);
    assert!(tours_seuls(&annonces).is_empty());
}

/// Codex limite un objectif à quatre mille caractères. Le message, lui, part en
/// entier : l'objectif y renvoie.
#[tokio::test]
async fn un_objectif_trop_long_renvoie_au_message() {
    let fake = FakeCodex::new("fidele");
    let mut req = request(Arc::default(), Arc::default(), Arc::default());
    req.session_id = Some("native".into());
    req.goal = Some("é".repeat(5000));
    assert!(provider(&fake).send(req).await.ok);
    let objectif = objectifs(&fake)[0]["objective"].as_str().unwrap().to_string();
    assert!(objectif.starts_with("ééé") && objectif.ends_with("message."), "{objectif}");
    assert!((3900..=4000).contains(&objectif.chars().count()), "{}", objectif.chars().count());
}

/// Un objectif refusé n'empêche pas la réponse : elle dit pourquoi, et finit.
#[tokio::test]
async fn un_objectif_refuse_se_dit_dans_la_reponse() {
    let fake = FakeCodex::new("fidele-refus");
    let provider = provider(&fake);
    let events = Arc::new(StdMutex::new(vec![]));
    let mut req = request(events.clone(), Arc::default(), Arc::default());
    req.session_id = Some("native".into());
    req.goal = Some("finir".into());
    let result = provider.send(req).await;
    assert!(result.ok, "{result:?}");
    assert!(!provider.goals.is_active("native"));
    let events = events.lock().unwrap();
    let avis = events.iter().position(|e| e["name"] == "__notice").expect("refus tu");
    assert_eq!(events[avis]["tone"], "warning");
    assert!(events[avis]["detail"].as_str().unwrap().contains("goal objective must not be empty"), "{}", events[avis]);
    assert_eq!(events.last().unwrap()["kind"], "done");
}

/// Un message que Codex n'a pas pris ne fixe rien.
#[tokio::test]
async fn un_message_refuse_ne_fixe_pas_d_objectif() {
    let fake = FakeCodex::new("depart-refuse");
    let mut req = request(Arc::default(), Arc::default(), Arc::default());
    req.goal = Some("finir".into());
    assert!(!provider(&fake).send(req).await.ok);
    assert_eq!(objectifs(&fake), [] as [Value; 0]);
}

/// Stop pendant que l'objectif se fixe : il finit en pause, et rien ne repart.
#[tokio::test]
async fn stop_vaut_pour_un_objectif_a_peine_fixe() {
    let fake = FakeCodex::new("fidele-long");
    let provider = provider(&fake);
    let annonces = annonces(&provider);
    let cancel = Arc::new(AtomicBool::new(false));
    let mut req = request(Arc::default(), Arc::default(), cancel.clone());
    req.session_id = Some("native".into());
    req.goal = Some("finir".into());
    req.on_event = Arc::new(move |event| if event["kind"] == "text" { cancel.store(true, Ordering::SeqCst) });
    let result = tokio::time::timeout(Duration::from_secs(3), provider.send(req)).await.expect("Stop sans effet");
    assert!(!result.ok, "{result:?}");
    let statuts: Vec<_> = objectifs(&fake).iter().map(|o| o["status"].as_str().unwrap().to_string()).collect();
    assert_eq!(statuts, ["active", "paused"]);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!provider.native_turn("native"), "{:?}", tours_seuls(&annonces));
}

/// Glissé dans une réponse en cours, le message fixe son objectif une fois pris.
#[tokio::test]
async fn un_message_pris_en_route_fixe_aussi_son_objectif() {
    let fake = FakeCodex::new("objectif-long");
    let provider = Arc::new(provider(&fake));
    let events = Arc::new(StdMutex::new(vec![]));
    let cancelled = Arc::new(AtomicBool::new(false));
    let req = request(events.clone(), Arc::default(), cancelled.clone());
    let p = provider.clone();
    let send = tokio::spawn(async move { p.send(req).await });
    let message = SteerRequest { thread_id: "ui".into(), message_id: "m".into(), prompt: "autre chose".into(), goal: Some("autre chose".into()), ..Default::default() };
    let ailleurs = SteerRequest { thread_id: "absent".into(), ..message.clone() };
    assert_eq!(provider.steer(&ailleurs).await, SteerOutcome::NoTurn);
    attends("la suite", || textes(&events).len() == 2).await;
    assert_eq!(objectifs(&fake), [] as [Value; 0]);
    assert_eq!(provider.steer(&message).await, SteerOutcome::Taken);
    let demandes = demandes(&fake);
    assert_eq!(demandes[demandes.len() - 2..], ["turn/steer", "thread/goal/set"]);
    assert_eq!(objectifs(&fake)[0]["objective"], "autre chose");
    cancelled.store(true, Ordering::SeqCst);
    send.await.unwrap();
}

/// Codex tarde à enchaîner : la réponse est finie, la suite en ouvre une autre.
#[tokio::test]
async fn une_suite_trop_tardive_ouvre_une_autre_reponse() {
    let fake = FakeCodex::new("fidele-lent");
    let provider = provider(&fake);
    let annonces = annonces(&provider);
    provider.native_command("goalSet", commande(json!({"objective":"o"}))).await.unwrap();
    for travail in ["Travail 1", "Travail 2"] {
        attends(travail, || provider.native_turn("native")).await;
        let (result, events) = suit(&provider, false).await;
        assert!(result.ok, "{result:?}");
        assert_eq!(textes(&events), [travail]);
    }
    assert_eq!(tours_seuls(&annonces).len(), 2);
}

/// Une demande d'accord attend la réponse qui la montrera, au lieu d'être
/// tranchée sans personne.
#[tokio::test]
async fn un_accord_demande_avant_le_suivi_attend_la_reponse() {
    let fake = FakeCodex::new("fidele-accord");
    let provider = provider(&fake);
    let annonces = annonces(&provider);
    provider.native_command("goalSet", commande(json!({"objective":"o"}))).await.unwrap();
    attends("le tour seul", || !tours_seuls(&annonces).is_empty()).await;
    tokio::time::sleep(Duration::from_millis(120)).await;
    let reponses = |fake: &FakeCodex| fake.requests().into_iter().filter(|r| r["id"] == 77).collect::<Vec<_>>();
    assert!(reponses(&fake).is_empty(), "{:?}", reponses(&fake));
    let events = Arc::new(StdMutex::new(vec![]));
    let demandes = Arc::new(AtomicUsize::new(0));
    let vues = demandes.clone();
    let mut req = request(events.clone(), Arc::default(), Arc::default());
    req.session_id = Some("native".into());
    req.on_interaction = Some(Arc::new(move |_, _| {
        vues.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { Some(json!({"allow":true})) })
    }));
    let result = tokio::time::timeout(Duration::from_secs(3), provider.follow(req)).await.unwrap();
    assert!(result.ok, "{result:?}");
    assert_eq!(demandes.load(Ordering::SeqCst), 2);
    assert!(reponses(&fake).iter().all(|r| r["result"]["decision"] == "accept"), "{:?}", reponses(&fake));
}

/// Stop sur un travail que Codex a commencé seul : l'objectif se met en pause.
/// Abandonner ce qu'aucune conversation ne peut montrer passe par là aussi.
#[tokio::test]
async fn un_travail_commence_seul_s_arrete_pour_de_bon() {
    let fake = FakeCodex::new("fidele-long");
    let provider = provider(&fake);
    let annonces = annonces(&provider);
    provider.native_command("goalSet", commande(json!({"objective":"o"}))).await.unwrap();
    attends("le tour seul", || !tours_seuls(&annonces).is_empty()).await;
    let (result, events) = suit(&provider, true).await;
    assert!(!result.ok);
    assert_eq!((pauses(&fake), interrupts(&fake)), (1, 1));
    assert_eq!(fins(&events).len(), 1);
    assert!(!provider.native_turn("native"));
}

/// Codex mort avant le suivi : la réponse le dit et finit.
#[tokio::test]
async fn suivre_un_codex_mort_finit_aussitot() {
    let fake = FakeCodex::new("fidele-long");
    let provider = provider(&fake);
    provider.native_command("goalSet", commande(json!({"objective":"o"}))).await.unwrap();
    let _ = annonces(&provider);
    let _ = provider.server.request("exit", json!({})).await;
    let (result, _) = suit(&provider, false).await;
    assert!(!result.ok && result.error.is_some(), "{result:?}");
}

fn review_request(model: &str, effort: &str) -> ReviewRequest {
    ReviewRequest { model: model.into(), effort: effort.into(), dossier: "DOSSIER-123".into(), access: None, system: None, timeout: crate::traits::REVIEW_PROVIDER_TIMEOUT }
}

/// Lot 1b : le fil éphémère s'ouvre dans le dossier du projet, toujours en
/// bac à sable lecture seule et sans accord possible ; le serveur des
/// annotations y est déclaré en lecture seule.
#[tokio::test]
async fn structured_review_with_access_reads_the_project_in_a_read_only_sandbox() {
    let fake = FakeCodex::new("normal");
    let provider = provider(&fake);
    let root = tempfile::tempdir().unwrap();
    let mut request = review_request("gpt-5.5", "high");
    request.access = Some(crate::traits::ReviewAccess {
        project_root: root.path().display().to_string(),
        additional_directories: vec![],
        annotations: Some(crate::traits::ReviewAnnotations {
            command: "/opt/atelier/atelier-annots-mcp".into(),
            env: std::collections::BTreeMap::new(),
        }),
    });
    provider.review(request).await.unwrap();
    let requests = fake.requests();
    let start = requests.iter().find(|r| r["method"] == "thread/start").unwrap();
    assert_eq!(start["params"]["sandbox"], "read-only");
    assert_eq!(start["params"]["approvalPolicy"], "never");
    assert_eq!(start["params"]["cwd"], json!(root.path().display().to_string()));
    assert!(start["params"].get("threadId").is_none());
    let server = &start["params"]["config"]["mcp_servers"]["atelier-annotations"];
    assert_eq!(server["command"], "/opt/atelier/atelier-annots-mcp");
    assert_eq!(server["env"]["ATELIER_ANNOTS_READONLY"], "1");
    let turn = requests.iter().find(|r| r["method"] == "turn/start").unwrap();
    // Le tour ne rouvre aucun droit : ni politique de bac à sable, ni accord.
    assert!(turn["params"].get("sandboxPolicy").is_none());
    assert!(turn["params"].get("approvalPolicy").is_none());
    let text = turn["params"]["input"][0]["text"].as_str().unwrap();
    assert!(text.starts_with(crate::traits::REVIEW_TOOLS_SYSTEM_PROMPT), "{text}");
    assert!(text.contains("lecture seule"), "{text}");
    assert!(text.ends_with("DOSSIER-123"), "{text}");
}

#[test]
fn structured_review_thread_options_never_leave_the_read_only_sandbox() {
    let mut request = review_request("m", "high");
    assert_eq!(
        super::review_thread_opts(&request),
        json!({"cwd": null, "sandbox": "read-only", "approvalPolicy": "never"})
    );
    request.access = Some(crate::traits::ReviewAccess {
        project_root: "/projets/albedo".into(),
        additional_directories: vec!["/nas/donnees".into()],
        annotations: None,
    });
    assert_eq!(
        super::review_thread_opts(&request),
        json!({"cwd": "/projets/albedo", "sandbox": "read-only", "approvalPolicy": "never"})
    );
}

#[tokio::test]
async fn structured_review_with_access_refuses_a_missing_project() {
    let fake = FakeCodex::new("normal");
    let provider = provider(&fake);
    let mut request = review_request("gpt-5.5", "high");
    request.access = Some(crate::traits::ReviewAccess {
        project_root: "/dossier/qui/n-existe-pas".into(),
        additional_directories: vec![],
        annotations: None,
    });
    let error = provider.review(request).await.unwrap_err();
    assert!(matches!(&error, ReviewError::Provider(m) if m.contains("dossier du projet introuvable")), "{error:?}");
    assert!(!fake.requests().iter().any(|r| r["method"] == "thread/start"));
}

#[tokio::test]
async fn structured_review_runs_in_a_read_only_ephemeral_thread() {
    let fake = FakeCodex::new("normal");
    let provider = provider(&fake);
    assert!(provider.structured_review());
    let response = provider.review(review_request("gpt-5.5", "high")).await.unwrap();
    assert_eq!(response.text, "OK");
    let requests = fake.requests();
    let start = requests.iter().find(|r| r["method"] == "thread/start").unwrap();
    assert_eq!(start["params"]["sandbox"], "read-only");
    assert_eq!(start["params"]["approvalPolicy"], "never");
    assert!(start["params"].get("threadId").is_none());
    let turn = requests.iter().find(|r| r["method"] == "turn/start").unwrap();
    assert_eq!(turn["params"]["model"], "gpt-5.5");
    let text = turn["params"]["input"][0]["text"].as_str().unwrap();
    assert!(text.starts_with(crate::traits::REVIEW_SYSTEM_PROMPT), "{text}");
    assert!(text.ends_with("DOSSIER-123"), "{text}");
    assert!(!requests.iter().any(|r| r["method"] == "review/start"));
}

#[tokio::test]
async fn structured_review_without_model_lets_codex_choose() {
    let fake = FakeCodex::new("normal");
    let provider = provider(&fake);
    provider.review(ReviewRequest { system: Some("CONSIGNE"), ..review_request("", "") }).await.unwrap();
    let requests = fake.requests();
    let turn = requests.iter().find(|r| r["method"] == "turn/start").unwrap();
    assert!(turn["params"].get("model").is_none());
    assert!(turn["params"].get("effort").is_none());
}

#[tokio::test]
async fn failed_review_turn_is_a_provider_error_not_a_verdict() {
    let fake = FakeCodex::new("turn-failed");
    let provider = provider(&fake);
    let error = provider.review(review_request("gpt-5.5", "high")).await.unwrap_err();
    assert_eq!(error, ReviewError::Provider("relecture Codex : quota atteint".into()));
}

#[tokio::test]
async fn abandoned_review_interrupts_its_ephemeral_turn() {
    let fake = FakeCodex::new("turn-hang");
    let provider = provider(&fake);
    let request = ReviewRequest { timeout: Duration::from_millis(200), ..review_request("gpt-5.5", "high") };
    let error = provider.review(request).await.unwrap_err();
    assert_eq!(error, ReviewError::Timeout);
    let interrupt = fake.requests().into_iter().find(|r| r["method"] == "turn/interrupt").unwrap();
    assert_eq!(interrupt["params"], json!({"threadId": "native", "turnId": "turn"}));
}
