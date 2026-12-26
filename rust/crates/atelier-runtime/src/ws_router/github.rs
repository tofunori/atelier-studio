//! « Depuis GitHub » : le compte, ses dépôts, la copie d'un dépôt, puis
//! recevoir et envoyer dans un projet qui en vient.
//!
//! Tout cela peut durer plus longtemps qu'une demande n'attend : la réponse
//! part toujours sur le bus, `requestId` ou `projectRoot` dit à qui elle va.

use super::*;
use atelier_github::{account, address, clone, repos, Failure, Hosts};
use atelier_workspace::git_sync::{self, SyncState};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// Ce qu'on peut encore arrêter : l'attente du code, et les copies.
static LINKING: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);
static CLONING: Mutex<Vec<(String, Arc<AtomicBool>)>> = Mutex::new(Vec::new());

fn held<T>(lock: &'static Mutex<T>) -> std::sync::MutexGuard<'static, T> {
    lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Un fil à part, pas `spawn_blocking` : quitter l'app n'attend pas la fin
/// d'une copie de plusieurs minutes.
fn aside(state: &AppState, work: impl FnOnce(&AppState) + Send + 'static) -> Vec<String> {
    let state = state.clone();
    std::thread::spawn(move || work(&state));
    vec![]
}

fn say(state: &AppState, event: &str, request_id: &Value, body: Value) {
    let mut message = json!({"type":"github","event":event,"requestId":request_id});
    if let (Some(message), Value::Object(body)) = (message.as_object_mut(), body) {
        message.extend(body);
    }
    state.publish(json_msg(message));
}

fn why(failure: &Failure) -> Value {
    json!({"error":{"code":failure.code(),"detail":failure.detail()}})
}

fn status(ask: bool) -> Value {
    let account = account::current(&Hosts::current(), ask);
    json!({
        "account": account.as_ref().ok(),
        // « Aucun compte » est un état, pas une panne.
        "error": account.as_ref().err().filter(|failure| **failure != Failure::Unlinked).map(|failure| why(failure)["error"].clone()),
        "canLink": account::can_link(),
        "folder": clone::default_folder(),
    })
}

fn text(msg: &Value, key: &str) -> String {
    msg[key].as_str().unwrap_or("").trim().to_string()
}

/// Le dossier des copies : celui demandé, sinon le dossier habituel.
fn folder(msg: &Value) -> PathBuf {
    let asked = text(msg, "folder");
    if asked.is_empty() { clone::default_folder().unwrap_or_default() } else { asked.into() }
}

pub(super) fn handle_github(state: &AppState, msg: &Value) -> Vec<String> {
    let request_id = msg["requestId"].clone();
    match msg["action"].as_str().unwrap_or("") {
        "status" => {
            let ask = msg["ask"].as_bool().unwrap_or(false);
            aside(state, move |state| say(state, "status", &request_id, status(ask)))
        }
        "link" => {
            let cancelled = Arc::new(AtomicBool::new(false));
            if let Some(before) = held(&LINKING).replace(cancelled.clone()) {
                before.store(true, Ordering::SeqCst);
            }
            aside(state, move |state| {
                let hosts = Hosts::current();
                let linked = account::ask_code(&hosts).and_then(|(code, pending)| {
                    if !cancelled.load(Ordering::SeqCst) {
                        say(state, "code", &request_id, json!(code));
                    }
                    account::wait(&hosts, pending, &cancelled)
                });
                match linked {
                    Ok(_) => say(state, "status", &request_id, status(false)),
                    Err(Failure::Cancelled) => {}
                    Err(failure) => say(state, "linkFailed", &request_id, why(&failure)),
                }
            })
        }
        "cancelLink" => {
            if let Some(waiting) = held(&LINKING).take() {
                waiting.store(true, Ordering::SeqCst);
            }
            vec![]
        }
        "unlink" => aside(state, move |state| {
            account::unlink();
            say(state, "status", &request_id, status(false));
        }),
        "repos" => {
            let roots: Vec<PathBuf> =
                msg["roots"].as_array().into_iter().flatten().filter_map(Value::as_str).map(PathBuf::from).collect();
            let folder = folder(msg);
            aside(state, move |state| {
                let local = repos::on_this_computer(&roots, &folder);
                let body = match repos::list(&Hosts::current()) {
                    Ok(repos) => json!({"repos":repos,"local":local}),
                    Err(failure) => {
                        let mut body = why(&failure);
                        body["local"] = json!(local);
                        body
                    }
                };
                say(state, "repos", &request_id, body);
            })
        }
        "clone" => {
            let Some(repo) = address::parse(&text(msg, "repo")) else {
                say(state, "cloned", &request_id, why(&Failure::NoAccess));
                return vec![];
            };
            let folder = folder(msg);
            let id = request_id.as_str().unwrap_or("").to_string();
            let cancelled = Arc::new(AtomicBool::new(false));
            held(&CLONING).push((id, cancelled.clone()));
            aside(state, move |state| {
                let copied = clone::clone(&Hosts::current(), &repo, &folder, &cancelled, &mut |progress| {
                    say(state, "cloning", &request_id, json!({"percent":progress.percent,"received":progress.received}));
                });
                held(&CLONING).retain(|(_, flag)| !Arc::ptr_eq(flag, &cancelled));
                match copied {
                    Ok(copied) => say(state, "cloned", &request_id, json!({"root":copied.root,"existing":copied.existing})),
                    Err(Failure::Cancelled) => {}
                    Err(failure) => say(state, "cloned", &request_id, why(&failure)),
                }
            })
        }
        "cancelClone" => {
            let id = request_id.as_str().unwrap_or("");
            for (_, cancelled) in held(&CLONING).iter().filter(|(cloning, _)| cloning == id) {
                cancelled.store(true, Ordering::SeqCst);
            }
            vec![]
        }
        _ => vec![err("action GitHub inconnue")],
    }
}

/// Un agent écrit-il dans ce projet en ce moment ?
async fn busy(state: &AppState, root: &str) -> bool {
    let running = state.harness().running_threads().await;
    let threads = state.threads().lock().await;
    let same = |other: &str| other == root || (Path::new(other).canonicalize().ok().is_some_and(|other| Path::new(root).canonicalize().is_ok_and(|root| root == other)));
    running.iter().filter_map(|(id, _)| threads.get(id)).any(|thread| same(&thread.project_root))
}

pub(super) async fn handle_git_sync(state: &AppState, msg: &Value) -> Vec<String> {
    let root = git_root(state, msg).await;
    let action = msg["action"].as_str().unwrap_or("look").to_string();
    let asked = msg["asked"].as_bool().unwrap_or(false);
    let message = text(msg, "message");
    let busy = matches!(action.as_str(), "receive" | "send") && busy(state, &root).await;
    aside(state, move |state| {
        let before = matches!(action.as_str(), "receive" | "send").then(|| git_sync::look(&root));
        let now: SyncState = match action.as_str() {
            "check" => git_sync::check(&root),
            "receive" => git_sync::receive(&root, asked, busy),
            "send" => git_sync::send(&root, &message, busy),
            _ => git_sync::look(&root),
        };
        // Le panneau Git, l'arbre et les documents ouverts suivent.
        let moved = before.is_some_and(|before| {
            now.sent || before.received != now.received || before.ahead != now.ahead || before.total != now.total
        });
        state.publish(json_msg(json!({"type":"gitSyncState","projectRoot":root,"action":action,"state":now})));
        if moved {
            state.publish(json_msg(json!({"type":"gitChanged","threadId":null,"projectRoot":root})));
        }
    })
}

#[cfg(all(test, debug_assertions))]
mod tests {
    use super::*;
    use std::process::Command;
    use std::time::Duration;

    fn git(root: &Path, args: &[&str]) {
        let out = Command::new("git").arg("-C").arg(root).args(args).output().unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    /// Le prochain message du bus qui satisfait `wanted`.
    async fn next(bus: &mut tokio::sync::broadcast::Receiver<String>, wanted: impl Fn(&Value) -> bool) -> Value {
        tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let message: Value = serde_json::from_str(&bus.recv().await.unwrap()).unwrap();
                if wanted(&message) {
                    return message;
                }
            }
        })
        .await
        .expect("aucune réponse sur le bus")
    }

    #[tokio::test]
    async fn a_repository_opens_receives_and_sends_over_the_bus() {
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("ATELIER_GITHUB_ALONE", "1");
        std::env::set_var("ATELIER_GITHUB_WEB", format!("file://{}", dir.path().display()));
        std::env::set_var("ATELIER_GITHUB_API", "http://127.0.0.1:9");
        std::fs::create_dir_all(dir.path().join("moi")).unwrap();
        git(&dir.path().join("moi"), &["init", "-q", "--bare", "glacier.git"]);

        let state = AppState::new(
            crate::paths::AppPaths::from_app_dir(dir.path().join("app")),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        );
        let mut bus = state.subscribe_bus();
        let ask = |msg: Value| {
            let state = state.clone();
            async move { assert!(route_ws(&state, &msg.to_string()).await.is_empty()) }
        };

        ask(json!({"type":"github","action":"status","requestId":"s"})).await;
        let status = next(&mut bus, |message| message["event"] == "status").await;
        assert!(status["account"].is_null() && status["error"].is_null(), "{status}");
        assert!(status["folder"].as_str().is_some_and(|folder| folder.ends_with("Documents/Atelier")));

        let folder = dir.path().join("projets");
        ask(json!({"type":"github","action":"clone","requestId":"c","repo":"moi/glacier","folder":folder})).await;
        let cloned = next(&mut bus, |message| message["event"] == "cloned").await;
        assert_eq!((cloned["requestId"].as_str(), cloned["existing"].as_bool()), (Some("c"), Some(false)), "{cloned}");
        let root = PathBuf::from(cloned["root"].as_str().unwrap());
        git(&root, &["config", "user.name", "Essai"]);
        git(&root, &["config", "user.email", "essai@example.org"]);

        ask(json!({"type":"github","action":"repos","requestId":"r","roots":[],"folder":folder})).await;
        let repos = next(&mut bus, |message| message["event"] == "repos").await;
        assert_eq!(repos["error"]["code"], "unlinked");
        assert_eq!(repos["local"]["moi/glacier"], json!(root), "sans compte, on retrouve quand même la copie");

        std::fs::write(root.join("note.md"), "neige").unwrap();
        ask(json!({"type":"gitSync","action":"send","projectRoot":root,"message":"note"})).await;
        let sent = next(&mut bus, |message| message["type"] == "gitSyncState").await;
        assert_eq!((sent["state"]["sent"].as_bool(), sent["state"]["total"].as_u64()), (Some(true), Some(0)), "{sent}");
        next(&mut bus, |message| message["type"] == "gitChanged").await;

        ask(json!({"type":"gitSync","action":"receive","projectRoot":root})).await;
        let received = next(&mut bus, |message| message["type"] == "gitSyncState").await;
        assert_eq!(received["action"], "receive");
        assert_eq!((&received["state"]["error"], &received["state"]["behind"]), (&Value::Null, &json!(0)), "{received}");
    }

    #[tokio::test]
    async fn an_address_that_is_not_github_is_refused_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(
            crate::paths::AppPaths::from_app_dir(dir.path().join("app")),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        );
        let mut bus = state.subscribe_bus();
        route_ws(&state, &json!({"type":"github","action":"clone","requestId":"x","repo":"https://exemple.org/a/b"}).to_string()).await;
        let refused = next(&mut bus, |message| message["requestId"] == "x").await;
        assert_eq!(refused["error"]["code"], "no-access");
    }
}
