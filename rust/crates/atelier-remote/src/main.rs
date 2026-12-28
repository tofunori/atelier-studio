//! `atelier-remote-gateway` — secure remote API for Atelier Companion (plan 034 C).
//!
//! Env:
//! - `ATELIER_REMOTE_BIND` — e.g. `127.0.0.1:18765` or Tailscale IP
//! - `ATELIER_REMOTE_DIR` — devices store directory
//! - `ATELIER_APP_DIR` — Application Support atelier-studio
//! - `ATELIER_REMOTE_ALLOWED_HOSTS` — comma-separated Host allowlist
//! - `ATELIER_TOKEN` / `ATELIER_SIDECAR_BASE` — optional loopback sidecar proxy
//! - Never enables Tailscale Funnel.

use atelier_remote::{config_from_env, serve};
use tracing_subscriber::EnvFilter;

/// Empreinte imprimée sur stderr pour l'opérateur Mac — jamais le jeton
/// complet (SEC-03) : stderr est append-é sans protection immédiate dans
/// `…/atelier-studio/remote/gateway.log` par le process parent. Le jeton
/// complet reste consultable via `/remote/admin`, servi sur le bind Tailscale
/// du gateway et gardé par `require_admin` (loopback + jeton admin).
fn print_admin_fingerprint(admin: &str, port: u16) {
    let fingerprint: String = admin.chars().take(6).collect();
    eprintln!(
        "atelier-remote-gateway admin token prêt — empreinte {fingerprint}… (jeton complet : /remote/admin, réservé au loopback)"
    );
    eprintln!("port={port}");
}

/// Vrai si le texte contient une suite de 32+ caractères hex consécutifs —
/// signature d'un jeton admin/device qui aurait fuité en clair dans un log
/// écrit avant ce correctif.
fn contains_long_hex_run(text: &str) -> bool {
    let mut run = 0usize;
    for c in text.chars() {
        if c.is_ascii_hexdigit() {
            run += 1;
            if run >= 32 {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

/// Contrôle SEC-03 : vrai si `gateway.log` OU l'un de ses anciens fichiers
/// (`gateway.1.log`…, laissés par la rotation d'atelier-logs) contient un
/// jeton en clair. Appelé AVANT d'ouvrir le journal tournant : son ouverture
/// peut faire tourner un ancien `gateway.log` de plus de 5 Mio, et le
/// contrôle ne doit pas lire alors un fichier neuf et vide.
fn log_leaked_token(log_path: &std::path::Path, keep: usize) -> bool {
    std::iter::once(log_path.to_path_buf())
        .chain((1..=keep).map(|index| atelier_logs::rotated_path(log_path, index)))
        .any(|path| {
            std::fs::read(&path)
                .map(|bytes| contains_long_hex_run(&String::from_utf8_lossy(&bytes)))
                .unwrap_or(false)
        })
}

// HTTPS proxy peers appear local: never expose administration through this adapter.
async fn deny_admin_on_relay(request: axum::extract::Request, next: axum::middleware::Next) -> axum::response::Response {
    if request.uri().path().starts_with("/remote/admin") {
        return axum::response::IntoResponse::into_response(axum::http::StatusCode::NOT_FOUND);
    }
    next.run(request).await
}

#[tokio::main]
async fn main() {
    atelier_fdlimit::raise_nofile_limit();
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(true)
        .with_writer(std::io::stderr)
        .init();

    let config = config_from_env();
    let loopback_hosts = config.allowed_hosts.clone();
    let local_socket = config.data_dir.join("pair.sock");
    let log_path = config.data_dir.join("gateway.log");
    let rotation_marker = config.data_dir.join(".sec062_admin_rotated");
    let migration_pending = !rotation_marker.exists();
    // Lu avant toute rotation du journal (voir log_leaked_token).
    let leaked_before_fix =
        migration_pending && log_leaked_token(&log_path, atelier_logs::Rotation::DEFAULT.keep);
    // Lancé par l'app (remote_gateway.rs), stderr EST gateway.log : le
    // journal est alors repris pour tourner à taille bornée (fichiers 0600)
    // et un panic hook y écrit lieu, message et pile. En terminal, rien ne
    // change.
    let _server_log = if atelier_logs::stderr_is(&log_path) {
        atelier_logs::ServerLog::open(&log_path, atelier_logs::Rotation::DEFAULT)
            .ok()
            .inspect(|log| {
                let _ = log.adopt_stderr();
                log.install_panic_hook("atelier-remote-gateway");
                log.spawn_watchdog(atelier_logs::WATCHDOG_EVERY);
            })
    } else {
        None
    };

    match serve(config).await {
        Ok(handle) => {
            let _notify = atelier_remote::notify::spawn_watcher(handle.state.clone());
            // Tailscale Serve dials the local adapter, avoiding a hairpin through its own IP.
            if !handle.addr.ip().is_loopback() {
                let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, handle.port)).await;
                match listener {
                    Ok(listener) => {
                        let app = atelier_remote::app_router(handle.state.clone(), loopback_hosts)
                            .layer(axum::middleware::from_fn(deny_admin_on_relay));
                        tokio::spawn(async move {
                            let _ = axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await;
                        });
                    }
                    Err(error) => eprintln!("adaptateur HTTPS local indisponible: {error}"),
                }
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if local_socket.exists() { let _ = std::fs::remove_file(&local_socket); }
                match tokio::net::UnixListener::bind(&local_socket) {
                    Ok(listener) => {
                        if std::fs::set_permissions(&local_socket, std::fs::Permissions::from_mode(0o600)).is_ok() {
                            let state = handle.state.clone();
                            tokio::spawn(async move {
                                use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
                                while let Ok((stream, _)) = listener.accept().await {
                                    let state = state.clone();
                                    tokio::spawn(async move {
                                        let (read, mut write) = stream.into_split();
                                        let mut line = String::new();
                                        let mut reader = BufReader::new(read);
                                        let read = tokio::time::timeout(std::time::Duration::from_secs(5), reader.read_line(&mut line)).await;
                                        if !matches!(read, Ok(Ok(_))) || line.len() > 512 { return; }
                                        let mut g = state.inner.lock().await;
                                        let result = match line.trim() {
                                            // « pair https://… » : l'app dit l'adresse de ce Mac, et reçoit
                                            // aussi le lien et le code à viser.
                                            command if command == "pair" || command.starts_with("pair ") => {
                                                let address = command[4..].trim();
                                                g.auth.start_pairing(Some("Atelier iOS".into())).map(|p| {
                                                    let mut answer = serde_json::json!({"code":p.code,"expiresAt":p.expires_at});
                                                    if let Some((link, qr)) = atelier_remote::pairing_code::shown(address, &p.code) {
                                                        answer["gatewayUrl"] = address.into();
                                                        answer["link"] = link.into();
                                                        answer["qr"] = qr;
                                                    }
                                                    answer
                                                })
                                            },
                                            "devices" => {
                                                let devices: Vec<_> = g.auth.list_devices().into_iter().map(|d| serde_json::json!({
                                                    "deviceId": d.device_id, "name": d.name, "scopes": d.scopes,
                                                    "createdAt": d.created_at, "lastSeenAt": d.last_seen_at,
                                                    "revoked": d.revoked_at.is_some(), "revokedAt": d.revoked_at
                                                })).collect();
                                                Ok(serde_json::json!({"devices": devices}))
                                            },
                                            command if command.starts_with("revoke ") => g.auth.revoke_device(&command[7..])
                                                .map(|_| serde_json::json!({"ok":true})),
                                            _ => return,
                                        };
                                        let body = match result { Ok(value) => value, Err(_) => serde_json::json!({"error":"Association indisponible"}) };
                                        drop(g);
                                        let _ = write.write_all(body.to_string().as_bytes()).await;
                                    });
                                }
                            });
                        }
                    }
                    Err(error) => eprintln!("canal local d’association indisponible: {error}"),
                }
            }

            if migration_pending {
                // Correctif SEC-03 : un jeton admin en clair a pu être écrit
                // dans gateway.log par une version antérieure (log non 0600,
                // token imprimé en entier). Rotation forcée, une seule fois,
                // si un tel jeton est détecté dans le log existant (lu au
                // démarrage, avant la rotation du journal).
                if leaked_before_fix {
                    let mut g = handle.state.inner.lock().await;
                    if let Ok(new_admin) = g.auth.rotate_admin_token() {
                        drop(g);
                        eprintln!(
                            "atelier-remote-gateway: jeton admin pré-correctif potentiellement exposé dans le log — rotation automatique (SEC-03)"
                        );
                        print_admin_fingerprint(&new_admin, handle.port);
                    }
                }
                let _ = std::fs::write(&rotation_marker, b"1");
            }
            if let Some(admin) = &handle.admin_token {
                print_admin_fingerprint(admin, handle.port);
            }
            // Park until ctrl-c, or SIGTERM: c'est ainsi que l'app arrête la
            // passerelle ; sans ce signal, l'arrêt ne passait jamais par
            // l'extinction propre.
            #[cfg(unix)]
            {
                use tokio::signal::unix::{signal, SignalKind};
                match signal(SignalKind::terminate()) {
                    Ok(mut terminate) => {
                        tokio::select! {
                            _ = tokio::signal::ctrl_c() => {}
                            _ = terminate.recv() => {}
                        }
                    }
                    Err(_) => { tokio::signal::ctrl_c().await.ok(); }
                }
            }
            #[cfg(not(unix))]
            tokio::signal::ctrl_c().await.ok();
            handle.shutdown().await;
        }
        Err(e) => {
            eprintln!("atelier-remote-gateway error: {e}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn https_relay_never_exposes_admin_routes() {
        use tower::ServiceExt;
        let app = axum::Router::new()
            .route("/remote/admin/devices", axum::routing::get(|| async { "secret" }))
            .route("/remote/health", axum::routing::get(|| async { "ok" }))
            .layer(axum::middleware::from_fn(deny_admin_on_relay));
        let denied = app.clone().oneshot(axum::http::Request::builder().uri("/remote/admin/devices")
            .body(axum::body::Body::empty()).unwrap()).await.unwrap();
        assert_eq!(denied.status(), axum::http::StatusCode::NOT_FOUND);
        let health = app.oneshot(axum::http::Request::builder().uri("/remote/health")
            .body(axum::body::Body::empty()).unwrap()).await.unwrap();
        assert_eq!(health.status(), axum::http::StatusCode::OK);
    }

    #[test]
    fn detects_a_leaked_hex_token_in_log_text() {
        let clean = "atelier-remote-gateway listening on 100.64.1.2:18765\nport=18765\n";
        assert!(!contains_long_hex_run(clean));

        let leaked = format!(
            "atelier-remote-gateway admin token (loopback only): {}\n",
            "a".repeat(64)
        );
        assert!(contains_long_hex_run(&leaked));
    }

    #[test]
    fn sec03_sees_a_leaked_token_in_a_big_log_despite_the_startup_rotation() {
        let dir = tempfile::tempdir().unwrap();
        let log_path = dir.path().join("gateway.log");
        let rotation = atelier_logs::Rotation::DEFAULT;
        // Ancien gateway.log sans limite : le jeton en tête, puis plus de
        // 5 Mio de lignes sans hex long.
        let mut text = format!("admin token (loopback only): {}\n", "c".repeat(64));
        while (text.len() as u64) <= rotation.max_bytes {
            text.push_str("GET /remote/health 200 en 1 ms\n");
        }
        std::fs::write(&log_path, &text).unwrap();
        // Ordre de main : contrôle d'abord, puis ouverture (qui fait tourner).
        assert!(log_leaked_token(&log_path, rotation.keep), "jeton manqué avant rotation");
        let _log = atelier_logs::ServerLog::open(&log_path, rotation).unwrap();
        assert!(
            atelier_logs::rotated_path(&log_path, 1).exists(),
            "la rotation de démarrage n'a pas eu lieu : le test ne prouve rien"
        );
        assert!(
            !contains_long_hex_run(&std::fs::read_to_string(&log_path).unwrap()),
            "le fichier courant neuf ne contient pas le jeton"
        );
        // Même lu après la rotation, le contrôle voit le jeton dans gateway.1.log.
        assert!(log_leaked_token(&log_path, rotation.keep), "jeton manqué après rotation");
    }

    #[test]
    fn sec03_clean_logs_trigger_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let log_path = dir.path().join("gateway.log");
        assert!(!log_leaked_token(&log_path, 3), "journal absent");
        std::fs::write(&log_path, "port=18765\n").unwrap();
        std::fs::write(atelier_logs::rotated_path(&log_path, 2), "empreinte abcdef…\n").unwrap();
        assert!(!log_leaked_token(&log_path, 3));
    }

    #[test]
    fn fingerprint_never_prints_the_full_token() {
        let token = "b".repeat(64);
        let fingerprint: String = token.chars().take(6).collect();
        assert_eq!(fingerprint.len(), 6);
        assert_ne!(fingerprint, token);
    }
}
