//! Une figure et son calque partagent une révision. Les deux renommages ne
//! sont pas atomiques ensemble. Avant de remplacer le SVG, préparer le calque
//! sous une clé liée au nouveau dessin ET à l'ancien calque. Une interruption
//! est récupérable à la réouverture sans écriture implicite lors d'un GET.
use std::{
    fs, io,
    path::{Path, PathBuf},
};

use atelier_core::{
    atomic_replace_text, atomic_write, durable, ensure_orig_backup, file_mtime_secs,
};
use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};

use super::{
    EditsSidecar, SVG_BODY_MAX, SaveSvgBody, changed_elsewhere, content_version, edits_path,
    edits_sidecar, is_known_version, json_error, project_rel, text_revision,
};

fn failed(error: impl std::fmt::Display) -> Response {
    json_error(StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
}

/// Ne jamais suivre un lien d'un projet vers un autre fichier, même pour
/// lire un calque. Aucun nom de destination n'est tiré du JSON de reprise.
fn layer_bytes(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
        Ok(meta) if meta.is_file() && meta.len() <= SVG_BODY_MAX as u64 => fs::read(path).map(Some),
        Ok(_) => Err(io::Error::other("Chemin ou taille du calque inutilisable")),
    }
}

fn stamp(bytes: Option<&[u8]>) -> String {
    bytes.map(content_version).unwrap_or_default()
}

fn revision(svg: &str, layer: &str) -> String {
    if layer.is_empty() {
        svg.to_owned()
    } else {
        content_version(format!("{svg}/{layer}").as_bytes())
    }
}

fn pending_file(root: &Path, path: &Path, svg: &str, old: &str) -> PathBuf {
    let key = content_version(project_rel(root, path).as_bytes());
    root.join(".fig_thumbs/svg-pending")
        .join(format!("{key}-{svg}-{old}.json"))
}

struct Layers {
    disk: Option<Vec<u8>>,
    pending: Option<Vec<u8>>,
    file: PathBuf,
}

impl Layers {
    fn read(root: &Path, path: &Path, svg: &str) -> io::Result<Self> {
        let disk = layer_bytes(&edits_path(path))?;
        let file = pending_file(root, path, svg, &stamp(disk.as_deref()));
        if root.join(".fig_thumbs").is_symlink() || file.parent().is_some_and(Path::is_symlink) {
            return Err(io::Error::other("Dossier des calques inaccessible"));
        }
        let pending = layer_bytes(&file)?;
        Ok(Self {
            disk,
            pending,
            file,
        })
    }

    fn version(&self, svg: &str) -> String {
        let rev = revision(svg, &stamp(self.disk.as_deref()));
        revision(&rev, &stamp(self.pending.as_deref()))
    }
}

pub(super) fn load(root: &Path, path: &Path) -> Response {
    let Ok(mtime) = file_mtime_secs(path) else {
        return json_error(StatusCode::NOT_FOUND, "not found");
    };
    let svg = match text_revision(path) {
        Ok(svg) if !svg.is_empty() => svg,
        Ok(_) => return changed_elsewhere(path),
        Err(e) => return e,
    };
    let layers = match Layers::read(root, path, &svg) {
        Ok(layers) => layers,
        Err(e) => return failed(e),
    };
    let layer = layers
        .pending
        .as_ref()
        .or(layers.disk.as_ref())
        .and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok());
    Json(json!({
        "mtime": mtime, "revision": layers.version(&svg), "layer": layer,
        "recovered": layers.pending.is_some()
    }))
    .into_response()
}

fn remove_if_same(path: &Path, expected: &[u8]) {
    if layer_bytes(path).is_ok_and(|found| found.as_deref() == Some(expected)) {
        let _ = fs::remove_file(path);
    }
}

pub(super) fn save(root: &Path, dst: &Path, body: SaveSvgBody) -> Response {
    let current = match text_revision(dst) {
        Ok(svg) if !svg.is_empty() => svg,
        Ok(_) => return changed_elsewhere(dst),
        Err(e) => return e,
    };
    let layers = match Layers::read(root, dst, &current) {
        Ok(layers) => layers,
        Err(e) => return failed(e),
    };
    if !is_known_version(
        dst,
        body.mtime,
        body.revision.as_deref(),
        &layers.version(&current),
    ) {
        return changed_elsewhere(dst);
    }
    let name = dst.file_name().and_then(|s| s.to_str()).unwrap_or_default();
    let action = body
        .edits
        .as_ref()
        .and_then(|edits| edits_sidecar(name, edits));
    let encoded = match action {
        Some(EditsSidecar::Write(payload)) => match serde_json::to_vec(&payload) {
            Ok(bytes) if bytes.len() <= SVG_BODY_MAX => Some(bytes),
            Ok(_) => return json_error(StatusCode::PAYLOAD_TOO_LARGE, "Calque trop lourd"),
            Err(e) => return failed(e),
        },
        Some(EditsSidecar::Remove) => None,
        None if layers.pending.is_some() => return changed_elsewhere(dst),
        None => layers.disk.clone(),
    };
    let old = layers.disk.as_deref();
    let target = encoded.as_deref();
    let changed = old != target;
    if changed && old.is_some_and(|bytes| serde_json::from_slice::<Value>(bytes).is_err()) {
        return json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Calque illisible, sauvegarde refusée",
        );
    }
    if let Err(error) = ensure_orig_backup(dst) {
        return failed(error);
    }
    let svg = content_version(body.svg.as_bytes());
    let ep = edits_path(dst);
    let same_layer = || layer_bytes(&ep).is_ok_and(|bytes| bytes.as_deref() == old);
    let stage = pending_file(root, dst, &svg, &stamp(old));
    let both = changed && svg != current;
    let prepared = target.unwrap_or(b"null");
    if both {
        if let Err(error) = atomic_write(&stage, prepared) {
            return failed(error);
        }
    }
    let unchanged = || same_layer() && text_revision(dst).is_ok_and(|rev| rev == current);
    let result = atomic_replace_text(dst, &body.svg, unchanged);
    let mtime = match result {
        Ok(Some(mtime)) => mtime,
        other => {
            if both {
                remove_if_same(&stage, prepared);
            }
            return match other {
                Err(error) => failed(error),
                _ => changed_elsewhere(dst),
            };
        }
    };
    if changed {
        // Le SVG est publié. Un script peut déjà l'avoir régénéré. Le
        // calque sert précisément à remettre nos retouches sur le nouveau
        // dessin. Ne plus toucher au SVG, et respecter tout autre calque
        // arrivé entre les deux remplacements.
        let ready = same_layer;
        let saved = match target {
            Some(bytes) => durable::replace_durable(&ep, bytes, ready).map(|t| t.is_some()),
            None if ready() => fs::remove_file(&ep).map(|()| true),
            None => Ok(false),
        };
        match saved {
            Err(error) => return failed(error),
            Ok(false) => return changed_elsewhere(dst),
            Ok(true) => {}
        }
    }
    if both {
        remove_if_same(&stage, prepared);
    }
    if let Some(previous) = &layers.pending {
        remove_if_same(&layers.file, previous);
    }
    Json(json!({
        "ok": true, "path": project_rel(root, dst), "mtime": mtime,
        "revision": revision(&svg, &stamp(target)),
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn une_interruption_ne_rejoue_un_calque_que_sur_la_paire_concernee() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let path = root.join("graph.svg");
        let after = "<svg>dessin</svg>";
        let old = br#"{"edits":[]}"#;
        let layer = br#"{"edits":[{"id":"texte"}]}"#;
        let sidecar = edits_path(&path);
        fs::write(&sidecar, old).unwrap();
        let svg = content_version(after.as_bytes());
        let pending = pending_file(root, &path, &svg, &content_version(old));
        atomic_write(&pending, layer).unwrap();
        assert!(
            Layers::read(root, &path, "autre")
                .unwrap()
                .pending
                .is_none()
        );

        // Arrêt entre les deux renommages. L'ouverture ne modifie aucun fichier.
        fs::write(&path, after).unwrap();
        let state = Layers::read(root, &path, &svg).unwrap();
        assert_eq!(state.pending.as_deref(), Some(layer.as_slice()));
        assert_eq!(fs::read(&sidecar).unwrap(), old);
        let request = || SaveSvgBody {
            rel: None,
            name: None,
            svg: after.into(),
            mtime: None,
            revision: Some(state.version(&svg)),
            edits: Some(json!([{"id":"texte"}])),
        };
        fs::write(&sidecar, b"{}").unwrap();
        assert!(Layers::read(root, &path, &svg).unwrap().pending.is_none());
        assert_eq!(save(root, &path, request()).status(), StatusCode::CONFLICT);
        assert_eq!(fs::read(&sidecar).unwrap(), b"{}");
        fs::write(&sidecar, old).unwrap();
        assert_eq!(save(root, &path, request()).status(), StatusCode::OK);
        assert!(!pending.exists());
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(sidecar).unwrap()).unwrap()["edits"][0]["id"],
            "texte"
        );
    }
}
