//! Brouillons de secours des éditeurs (LaTeX, Markdown, code).
//!
//! Un tampon modifié et non enregistré vit dans l'iframe de l'éditeur : fermer
//! l'onglet, changer de projet, passer en vue chat seule ou quitter l'app
//! démonte cette iframe et le texte disparaissait (audit du 2026-10-18). Les
//! éditeurs écrivent donc régulièrement leur tampon ici, et le relisent à la
//! réouverture du fichier : le texte revient avec son état « modifié », jamais
//! écrit en silence dans le fichier lui-même.
//!
//! Le stockage est côté serveur, pas dans le `localStorage` de la WebView, qui
//! ne survit pas au redémarrage de l'app (docs/PIEGES_CONNUS.md §1).
//!
//! - `GET /draft?path=` : `{ok:true, draft:{text, base, baseMtime, savedAt} | null}`
//!   Si `X-Atelier-Draft-Write: éditeur/séquence` est fourni, `writeMatched`
//!   indique si cette écriture précise était présente lors de la lecture.
//! - `POST /draft {path, text, base, baseMtime, revision}` : création ou remplacement conditionnel
//!   Après un reçu `reuseBase:true`, la base inchangée peut être désignée par
//!   `{fromDraft:revision}`. Le fichier écrit reste autonome et au format v1.
//! - `POST /draft {path, clear:true, revision}` : l'efface (tampon enregistré ou abandonné)
//!
//! La révision rendue par GET ou POST doit accompagner l’écriture suivante.
//! Sans révision, seule la création d’un nouveau brouillon est possible.
//! Deux écritures parties de la même révision dans le même éditeur peuvent
//! se croiser à la fermeture. Leur ordre local tranche uniquement ce cas.
//! Fichier : `.fig_thumbs/drafts/<md5(realpath)>.json`, écrit atomiquement.

use atelier_core::{atomic_write, safe_project_path};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
};
use md5::{Digest as Md5Digest, Md5};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use crate::{AppState, request_allowed};

/// Un brouillon garde à la fois la base et le texte courant, chacun devant
/// pouvoir contenir un document dont /codesave accepte le corps.
pub const DRAFT_MAX_BYTES: usize = 2 * crate::files::CODE_BODY_MAX;

#[derive(Deserialize)]
pub struct DraftQuery {
    path: String,
}

#[derive(Deserialize)]
pub struct DraftBody {
    path: String,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    base: Option<DraftBase>,
    #[serde(default, rename = "baseMtime")]
    base_mtime: Option<f64>,
    #[serde(rename = "baseRevision")]
    base_revision: Option<String>,
    revision: Option<String>,
    write: Option<WriteOrder>,
    #[serde(default, rename = "afterClear")]
    after_clear: bool,
    #[serde(default)]
    clear: bool,
}

// Un serveur plus ancien, qui exige une chaîne, refuse l'objet au lieu de
// prendre une base omise pour une demande de suppression de cette base.
#[derive(Deserialize)]
#[serde(untagged)]
enum DraftBase {
    Text(String),
    Previous {
        #[serde(rename = "fromDraft")]
        revision: String,
    },
}

#[derive(Deserialize, Serialize)]
struct WriteOrder {
    editor: String,
    sequence: u64,
}

#[derive(Deserialize, Serialize)]
struct WrittenFrom {
    order: WriteOrder,
    revision: String,
}

impl WrittenFrom {
    fn precedes(&self, next: &DraftBody) -> bool {
        !next.clear
            && next.revision.as_ref() == Some(&self.revision)
            && next.write.as_ref().is_some_and(|w| {
                w.editor == self.order.editor && w.sequence > self.order.sequence
            })
    }
}

fn json_error(status: StatusCode, message: impl Into<String>) -> axum::response::Response {
    (status, Json(json!({"ok": false, "error": message.into()}))).into_response()
}

/// Chemin réel d'un fichier (liens symboliques résolus), le chemin donné
/// s'il n'existe pas encore.
fn real_path(path: &Path) -> String {
    fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

/// Même clé que le journal des versions (`dv_versions`) : chemin réel du
/// fichier, pour qu'un même fichier ouvert par deux chemins partage son
/// brouillon (`read_draft` compare aussi les chemins réels).
pub fn draft_file(project: &Path, path: &Path) -> PathBuf {
    let mut hasher = Md5::new();
    hasher.update(real_path(path).as_bytes());
    let key = hex::encode(hasher.finalize());
    project
        .join(".fig_thumbs")
        .join("drafts")
        .join(format!("{key}.json"))
}

/// Lit un brouillon. Un fichier absent, illisible ou d'un autre fichier
/// (collision improbable de hachage) ne donne aucun brouillon : on ne
/// restaure jamais un texte dont on n'est pas sûr.
pub fn read_draft(file: &Path, path: &Path) -> Option<Value> {
    let raw = fs::read(file).ok()?;
    decode_draft(&raw, path).map(|(draft, _)| draft)
}

fn decode_draft(raw: &[u8], path: &Path) -> Option<(Value, Option<WrittenFrom>)> {
    let mut value: Value = serde_json::from_slice(raw).ok()?;
    let stored = value.get("path").and_then(Value::as_str)?;
    if stored != path.to_string_lossy() && real_path(Path::new(stored)) != real_path(path) {
        return None;
    }
    value.get("text")?.as_str()?;
    let object = value.as_object_mut()?;
    // L'identifiant de l'éditeur reste interne, y compris pour les lecteurs
    // du brouillon hors de la route GET (retour de l'agent, par exemple).
    let written = object.remove("writtenFrom").and_then(|v| serde_json::from_value(v).ok());
    object.retain(|key, _| matches!(key.as_str(), "text" | "base" | "baseRevision" | "baseMtime" | "savedAt"));
    for field in ["base", "baseRevision", "baseMtime", "savedAt"] {
        object.entry(field).or_insert(Value::Null);
    }
    Some((value, written))
}

// Une révision vide signifie « créer seulement si absent ». Un brouillon
// endommagé doit rester récupérable, même si le client tente de l’effacer.
fn current_draft(file: &Path, path: &Path) -> Result<(Value, String, Option<WrittenFrom>), axum::response::Response> {
    match fs::read(file) {
        Ok(raw) => decode_draft(&raw, path)
            .map(|(draft, written)| (draft, crate::workspace::content_version(&raw), written))
            .ok_or_else(|| json_error(StatusCode::CONFLICT, "Brouillon illisible, copie conservée")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok((Value::Null, String::new(), None)),
        Err(e) => Err(json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
    }
}

fn now_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

/// `GET /draft?path=`
pub async fn get_draft(
    State(state): State<AppState>,
    Query(query): Query<DraftQuery>,
    headers: HeaderMap,
) -> impl IntoResponse {
    let Ok(path) = safe_project_path(&state.root, &query.path) else {
        return json_error(StatusCode::FORBIDDEN, "outside the project");
    };
    crate::files::disk_task(move || match current_draft(&draft_file(&state.root, &path), &path) {
        Ok((draft, revision, written)) => {
            let mut reply = json!({"ok": true, "revision": revision});
            // Un GET lancé au rechargement peut dépasser le POST keepalive.
            // Vérifier ce reçu sans révéler l'identifiant de la vue qui a écrit.
            if let Some(expected) = headers.get("x-atelier-draft-write") {
                reply["writeMatched"] = json!(written.is_some_and(|last| {
                    expected.as_bytes() == format!("{}/{}", last.order.editor, last.order.sequence).as_bytes()
                }));
            }
            reply["draft"] = draft;
            Json(reply).into_response()
        }
        Err(e) => e,
    }).await
}

/// `POST /draft`
pub async fn post_draft(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<DraftBody>,
) -> impl IntoResponse {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let Ok(path) = safe_project_path(&state.root, &body.path) else {
        return json_error(StatusCode::FORBIDDEN, "outside the project");
    };
    let file = draft_file(&state.root, &path);
    crate::files::with_file_lock(&state.root, file, move |file| write_draft(file, &path, body)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DraftRecord<'a> {
    v: u8,
    path: std::borrow::Cow<'a, str>,
    text: String,
    base: Option<String>,
    base_mtime: Option<f64>,
    base_revision: Option<String>,
    saved_at: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    written_from: Option<WrittenFrom>,
}

fn write_draft(file: &Path, path: &Path, mut body: DraftBody) -> axum::response::Response {
    let (mut draft, current, written) = match current_draft(file, path) {
        Ok(pair) => pair,
        Err(e) => return e,
    };
    if body.clear && current.is_empty() {
        return Json(json!({"ok": true, "revision": "", "cleared": false})).into_response();
    }
    if body.write.as_ref().is_some_and(|w| {
        w.editor.len() != 36 || w.sequence == 0 || body.revision.as_ref().is_none_or(|r| r.len() > 24)
    }) {
        return json_error(StatusCode::BAD_REQUEST, "Invalid draft write order");
    }
    let base = match body.base.take() {
        None => None,
        Some(DraftBase::Text(text)) => Some(text),
        Some(DraftBase::Previous { revision }) => {
            // Lire sous le même verrou que l'écriture. Un autre onglet ou un
            // reçu perdu imposent de rejouer le corps complet, toujours avec
            // la révision d'origine et les mêmes contrôles de concurrence.
            if current.is_empty() || revision != current || body.revision.as_ref() != Some(&revision)
                || body.clear || body.after_clear
                || draft["baseRevision"].as_str() != body.base_revision.as_deref()
                || draft["baseMtime"].as_f64() != body.base_mtime
            {
                return json_error(StatusCode::PRECONDITION_FAILED, "Base du brouillon indisponible");
            }
            let Value::String(text) = draft["base"].take() else {
                return json_error(StatusCode::PRECONDITION_FAILED, "Base du brouillon absente");
            };
            Some(text)
        }
    };
    // La page part après un effacement dont elle attend encore l'accusé.
    // Dans ce seul cas, elle demande aussi une création si le fichier a
    // déjà disparu. Un autre brouillon reste protégé par sa révision.
    let recreate = !body.clear && body.after_clear && current.is_empty();
    if !recreate && body.revision.as_deref().unwrap_or_default() != current
        && !written.as_ref().is_some_and(|previous| previous.precedes(&body))
    {
        // Une réponse perdue après le renommage ne doit pas bloquer le client.
        // Renvoyer le reçu de la même copie, sans la réécrire ni changer sa date.
        if !body.clear && body.revision.is_some() && body.text.is_some()
            && body.write.as_ref().is_none_or(|w| written.as_ref().is_some_and(|last| {
                last.order.editor == w.editor && last.order.sequence == w.sequence
                    && Some(&last.revision) == body.revision.as_ref()
            }))
            && draft["text"].as_str() == body.text.as_deref()
            && draft["base"].as_str() == base.as_deref()
            && draft["baseRevision"].as_str() == body.base_revision.as_deref()
            && draft["baseMtime"].as_f64() == body.base_mtime
        {
            return Json(json!({"ok": true, "revision": current})).into_response();
        }
        return json_error(StatusCode::CONFLICT, "Brouillon modifié dans une autre fenêtre");
    }
    // Le brouillon précédent peut peser deux fois le document.
    drop(draft);
    if body.clear {
        return match fs::remove_file(file) {
            Ok(()) => (StatusCode::OK, Json(json!({"ok": true, "revision": "", "cleared": true}))).into_response(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                (StatusCode::OK, Json(json!({"ok": true, "revision": "", "cleared": false}))).into_response()
            }
            Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
        };
    }
    let Some(text) = body.text else {
        return json_error(StatusCode::BAD_REQUEST, "text must be a string");
    };
    let size = text.len() + base.as_ref().map_or(0, String::len);
    if size > DRAFT_MAX_BYTES {
        return json_error(StatusCode::PAYLOAD_TOO_LARGE, "draft too large");
    }
    let record = DraftRecord {
        v: 1,
        path: path.to_string_lossy(),
        text,
        base,
        base_mtime: body.base_mtime.filter(|value| value.is_finite()),
        base_revision: body.base_revision,
        saved_at: now_secs(),
        written_from: body.write.zip(body.revision)
            .map(|(order, revision)| WrittenFrom { order, revision }),
    };
    let mut payload = Vec::with_capacity(size + 256);
    if let Err(error) = serde_json::to_writer(&mut payload, &record) {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    drop(record);
    match atomic_write(file, &payload) {
        Ok(()) => Json(json!({
            "ok": true, "revision": crate::workspace::content_version(&payload), "reuseBase": true,
        })).into_response(),
        Err(error) => json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_draft_of_another_file_is_never_restored() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("d.json");
        fs::write(
            &file,
            serde_json::to_vec(
                &json!({"v":1,"path":"/a.tex","text":"x","base":"b","baseMtime":1.0}),
            )
            .unwrap(),
        )
        .unwrap();
        assert!(read_draft(&file, Path::new("/b.tex")).is_none());
        let draft = read_draft(&file, Path::new("/a.tex")).unwrap();
        assert_eq!(draft["text"], "x");
        assert_eq!(draft["base"], "b");
    }

    #[test]
    fn a_corrupt_draft_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("d.json");
        fs::write(&file, b"{\"path\":\"/a.tex\",\"text\":").unwrap();
        assert!(read_draft(&file, Path::new("/a.tex")).is_none());
        assert!(read_draft(&dir.path().join("absent.json"), Path::new("/a.tex")).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_draft_follows_the_file_through_a_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("these.tex");
        fs::write(&real, "x").unwrap();
        let link = dir.path().join("lien.tex");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        // même clé de brouillon par les deux chemins
        assert_eq!(draft_file(dir.path(), &real), draft_file(dir.path(), &link));
        let file = dir.path().join("d.json");
        fs::write(
            &file,
            serde_json::to_vec(&json!({"v":1,"path":real.to_string_lossy(),"text":"tampon"}))
                .unwrap(),
        )
        .unwrap();
        // écrit sous le vrai chemin, relu par le lien : restauré
        assert_eq!(read_draft(&file, &link).unwrap()["text"], "tampon");
    }
}
