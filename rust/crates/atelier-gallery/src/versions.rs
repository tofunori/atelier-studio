//! `GET/POST /versions` : l'historique d'un document et les décisions de sa
//! revue. Le journal lui-même, son format et ses règles :
//! `atelier_store::versions_journal`. Côté éditeur : `diff_versions.ts`.

use atelier_core::{
    safe_project_path,
    versions_journal::{Journal, JournalFiles, OpError, TEXT_LIMIT, VERSIONS_DIR},
};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, path::Path};

use crate::{AppState, request_allowed};

/// Une écriture porte au plus trois textes neufs : la base, l'avant, l'après.
/// Le JSON double les barres obliques inverses, nombreuses en LaTeX.
pub const BODY_LIMIT: usize = 4 * TEXT_LIMIT;

#[derive(Debug, Deserialize)]
pub struct VersionsQuery {
    path: Option<String>,
}

fn journal_files(project: &Path, path: &Path) -> JournalFiles {
    let real = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let key = hex::encode(Md5::digest(real.to_string_lossy().as_bytes()));
    JournalFiles::new(&project.join(VERSIONS_DIR), &key)
}

/// Réponse JSON déjà écrite : le journal peut peser quelques Mio, il ne passe
/// pas par une copie intermédiaire.
fn json_reply(status: StatusCode, body: &impl Serialize) -> Response {
    match serde_json::to_vec(body) {
        Ok(bytes) => (status, [(header::CONTENT_TYPE, "application/json")], bytes).into_response(),
        Err(error) => refusal(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
    }
}

fn refusal(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"ok": false, "error": message}))).into_response()
}

pub async fn get_versions(State(state): State<AppState>, Query(query): Query<VersionsQuery>) -> Response {
    #[derive(Serialize)]
    struct Reply {
        ok: bool,
        recovered: bool,
        #[serde(flatten)]
        journal: Journal,
    }
    let Ok(path) = safe_project_path(&state.root, query.path.as_deref().unwrap_or("")) else {
        return (StatusCode::OK, Json(json!({"ok": false}))).into_response();
    };
    let files = journal_files(&state.root, &path);
    let read = tokio::task::spawn_blocking(move || {
        match files.read_checked(&path.to_string_lossy()) {
            Ok((journal, recovered)) => json_reply(StatusCode::OK, &Reply { ok: true, recovered, journal }),
            Err(error) => refusal(StatusCode::INTERNAL_SERVER_ERROR, &error),
        }
    });
    read.await
        .unwrap_or_else(|error| refusal(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()))
}

/// Ajoute au journal ce que l'éditeur n'a pas encore fait garder.
///
/// - 200 `{ok, revision}` ;
/// - 409 `revision-conflict` + le journal : une autre vue a écrit entre-temps ;
/// - 422 `missing-texts` + les empreintes : textes que le journal n'a plus,
///   à renvoyer ;
/// - 400 : demande mal formée, rien n'est écrit.
pub async fn post_versions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !request_allowed(&headers, &state) {
        return refusal(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let Ok(path) = safe_project_path(&state.root, body.get("path").and_then(Value::as_str).unwrap_or("")) else {
        return refusal(StatusCode::FORBIDDEN, "outside the project");
    };
    let files = journal_files(&state.root, &path);
    let written = tokio::task::spawn_blocking(move || {
        let path = path.to_string_lossy();
        let outcome = files.update(&path, |journal| apply_post(journal, &path, &body));
        match outcome {
            Ok(Ok(revision)) => json_reply(StatusCode::OK, &json!({"ok": true, "revision": revision})),
            Ok(Err(reply)) => *reply,
            Err(error) => refusal(StatusCode::INTERNAL_SERVER_ERROR, &error),
        }
    });
    written
        .await
        .unwrap_or_else(|error| refusal(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()))
}

/// Une demande sur le journal lu à l'instant, sous son verrou : aucune autre
/// écriture ne s'intercale entre le contrôle de la révision et la suivante.
fn apply_post(journal: &mut Journal, path: &str, body: &Value) -> Result<i64, Box<Response>> {
    #[derive(Serialize)]
    struct Conflict<'a> {
        ok: bool,
        error: &'static str,
        revision: i64,
        state: &'a Journal,
    }
    if body.get("expectedRevision").and_then(Value::as_i64) != Some(journal.revision) {
        let conflict = Conflict {
            ok: false,
            error: "revision-conflict",
            revision: journal.revision,
            state: journal,
        };
        return Err(Box::new(json_reply(StatusCode::CONFLICT, &conflict)));
    }
    journal
        .apply(body.get("ops").unwrap_or(&json!([])))
        .map_err(|error| {
            Box::new(match error {
                OpError::Missing(hashes) => json_reply(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    &json!({"ok": false, "error": "missing-texts", "hashes": hashes}),
                ),
                OpError::Invalid(message) => refusal(StatusCode::BAD_REQUEST, &format!("bad request: {message}")),
            })
        })?;
    journal.path = path.to_owned();
    journal.revision += 1;
    Ok(journal.revision)
}
