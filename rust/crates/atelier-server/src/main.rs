//! `atelier-studio-server` — Rust backend binary (plan 033 R1).
//!
//! Env:
//! - `ATELIER_TOKEN` — required in production (HTTP header / WS query)
//! - `ATELIER_APP_VERSION`, `ATELIER_BUNDLE_HASH` — identity for single-instance
//! - `ATELIER_APP_DIR` — override Application Support dir (tests)
//! - `ATELIER_WRITE_LOCK=1` — write sidecar.lock after bind
//! - `ATELIER_SKIP_SINGLE_INSTANCE=1` — skip peer probe
//! - `ATELIER_LOG_FILE` — journal durable ouvert par l'app
//!   (`~/Library/Logs/Atelier/studio-server.log`) : stderr, stdout après la
//!   ligne de démarrage, tracing et panic hook y écrivent (crate atelier-logs)
//! - `RUST_LOG` — tracing filter (default `info`)

use atelier_logs::ServerLog;
use atelier_runtime::server::{config_from_env, run_server_with};
use tracing_subscriber::EnvFilter;

const PROGRAM: &str = "atelier-studio-server";

fn main() {
    atelier_fdlimit::raise_nofile_limit();
    // Les CLI d'agent et tout ce qu'ils lancent ne doivent pas hériter du
    // chemin de CE journal (ils y écriraient leurs propres serveurs de
    // test). Le chemin est lu puis la variable retirée AVANT tout fil (ni
    // runtime tokio, ni fil de maintenance d'atelier-logs, que adopt_path
    // lance) : modifier l'environnement n'est sûr que dans un processus à
    // un seul fil.
    let log_path = atelier_logs::log_file_from_env();
    std::env::remove_var(atelier_logs::LOG_FILE_ENV);
    let log = log_path.and_then(ServerLog::adopt_path);
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap_or_else(|e| {
            eprintln!("{PROGRAM} error: runtime tokio : {e}");
            std::process::exit(1);
        });
    runtime.block_on(run(log));
    // Une lecture qui ne rend jamais la main (terminal ouvert, disque absent)
    // garderait sinon ce processus en vie, et ses fichiers avec lui.
    runtime.shutdown_timeout(std::time::Duration::from_secs(2));
}

async fn run(log: Option<ServerLog>) {
    if let Some(log) = &log {
        log.install_panic_hook(PROGRAM);
        log.line(&format!(
            "{PROGRAM} démarre (pid {}, version {})",
            std::process::id(),
            std::env::var("ATELIER_APP_VERSION").unwrap_or_else(|_| "dev".into())
        ));
    }
    init_tracing(log.as_ref());
    let config = config_from_env();
    // stdout ne sert qu'à la ligne de démarrage que l'app lit ; son pipe
    // meurt avec l'app qui l'a lancée, donc il passe ensuite au journal.
    let after_startup = {
        let log = log.clone();
        move || {
            if let Some(log) = &log {
                let _ = log.adopt_stdout();
            }
        }
    };
    if let Err(e) = run_server_with(config, after_startup).await {
        eprintln!("{PROGRAM} error: {e}");
        std::process::exit(1);
    }
}

fn init_tracing(log: Option<&ServerLog>) {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    // JSON-ish structured logs without secrets (no token fields logged).
    // log_internal_errors(false) : un échec d'écriture ne doit jamais faire
    // appeler eprintln! à tracing (qui paniquait sur un stderr mort).
    let builder = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(true)
        .log_internal_errors(false);
    match log {
        Some(log) => builder
            .with_ansi(false)
            .with_writer(log.make_writer())
            .init(),
        None => builder.with_writer(std::io::stderr).init(),
    }
}
