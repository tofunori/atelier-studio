//! Sérialisation des écritures d'éditeurs, y compris entre deux serveurs du même projet.
//! Le verrou porte sur un fichier stable, car un remplacement change l'inode de la cible.
use axum::{http::StatusCode, response::Response};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

use super::json_error;
use crate::workspace::content_version;

/// Les empreintes, les lectures de gros textes et le fsync ne doivent pas bloquer
/// les tâches asynchrones qui servent une frappe, un PDF ou un contrôle de santé.
pub(crate) async fn disk_task(work: impl FnOnce() -> Response + Send + 'static) -> Response {
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or_else(|e| json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

fn lock(dir: &Path, path: &Path) -> io::Result<fs::File> {
    if dir.is_symlink() || dir.parent().is_some_and(Path::is_symlink) {
        return Err(io::Error::other("Dossier de verrouillage inaccessible"));
    }
    fs::create_dir_all(dir)?;
    // /codesave peut aussi viser directement le fichier .edits.json.
    let edits;
    let path = if path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("svg"))
    {
        edits = super::edits_path(path);
        &edits
    } else {
        path
    };
    let key = content_version(path.as_os_str().as_encoded_bytes());
    let file = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(dir.join(format!("{key}.lock")))?;
    file.lock()?;
    Ok(file)
}

/// Conserver le descripteur pendant la vérification ET le remplacement, y compris
/// si le client a déjà fermé la connexion. Ne jamais effacer le fichier de verrou.
pub(crate) async fn with_file_lock(
    project: &Path,
    path: PathBuf,
    work: impl FnOnce(&Path) -> Response + Send + 'static,
) -> Response {
    let dir = project.join(".fig_thumbs/locks");
    disk_task(move || {
        let _guard = match lock(&dir, &path) {
            Ok(guard) => guard,
            Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
        };
        work(&path)
    })
    .await
}
