//! Préserve la dernière paire PDF/SyncTeX pendant une compilation en place.
//! Changer le répertoire de sortie casse certains \include{chapitres/un},
//! les bibliographies et les lecteurs du .aux. TeX peut tronquer le PDF sur
//! son inode puis le supprimer. Un lien physique n'est donc pas une copie.
//!
//! Après un échec, ne recréer que les fichiers absents (création exclusive).
//! Si un autre outil a publié une version différente, ne pas y toucher.
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    time::SystemTime,
};

use tempfile::TempDir;

#[derive(Debug, PartialEq, Eq)]
struct Stamp {
    modified: SystemTime,
    size: u64,
    #[cfg(unix)]
    inode: u64,
    #[cfg(unix)]
    change: (i64, i64),
}

fn stamp(path: &Path) -> io::Result<Option<Stamp>> {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => meta,
        Ok(_) => return Err(io::Error::other("Sortie TeX non ordinaire")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    Ok(Some(Stamp {
        modified: meta.modified()?,
        size: meta.len(),
        #[cfg(unix)]
        inode: meta.ino(),
        #[cfg(unix)]
        change: (meta.ctime(), meta.ctime_nsec()),
    }))
}

struct Output {
    path: PathBuf,
    before: Option<Stamp>,
    copy: PathBuf,
}

pub(super) struct TexOutputs {
    _lock: File,
    dir: TempDir,
    files: Vec<Output>,
}

impl TexOutputs {
    pub(super) fn protect(root: &Path) -> io::Result<Self> {
        let dir = root.parent().unwrap_or(Path::new(".")).join(".fig_thumbs");
        if dir.is_symlink() {
            return Err(io::Error::other("Dossier de sauvegarde TeX inaccessible"));
        }
        fs::create_dir_all(&dir)?;
        // Le coordinateur asynchrone réunit les demandes d'un même serveur.
        // Un second serveur du même projet doit aussi respecter la passe.
        let key = crate::workspace::content_version(root.as_os_str().as_encoded_bytes());
        let lock_path = dir.join(format!("tex-{key}.lock"));
        if lock_path.is_symlink() {
            return Err(io::Error::other("Verrou de compilation inaccessible"));
        }
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(lock_path)?;
        fs2::FileExt::try_lock_exclusive(&lock).map_err(|e| {
            if e.kind() == io::ErrorKind::WouldBlock {
                io::Error::other("Une compilation de ce document est déjà en cours")
            } else {
                e
            }
        })?;
        let dir = tempfile::Builder::new()
            .prefix("tex-sauvegarde-")
            .tempdir_in(&dir)?;
        let mut files = Vec::new();
        let pdf_exists = stamp(&root.with_extension("pdf"))?.is_some();
        // Restaurer le PDF en dernier. Un observateur ne doit pas voir sa
        // réapparition avant celle des repères de la même compilation.
        for ext in ["synctex.gz", "synctex", "pdf"] {
            let path = root.with_extension(ext);
            let before = stamp(&path)?;
            if !pdf_exists {
                continue;
            }
            let copy = dir.path().join(path.file_name().unwrap());
            if let Some(ref meta) = before {
                // Copie de fichier à fichier, sans charger une thèse en mémoire.
                fs::copy(&path, &copy)?;
                let backup = File::open(&copy)?;
                backup.set_modified(meta.modified)?;
                backup.sync_all()?;
            }
            files.push(Output { path, before, copy });
        }
        for file in &files {
            if stamp(&file.path)? != file.before {
                return Err(io::Error::other(
                    "Le PDF ou SyncTeX a changé avant la compilation",
                ));
            }
        }
        Ok(Self {
            _lock: lock,
            dir,
            files,
        })
    }

    /// `true` si la paire d'origine est encore là ou a pu être restaurée.
    /// En cas de conflit avec une autre publication, ne jamais mélanger les
    /// deux versions. Laisser une copie accessible si un fichier a disparu.
    pub(super) fn restore(self) -> Result<bool, String> {
        if self.files.is_empty() {
            return Ok(false);
        }
        let attempt = || -> io::Result<bool> {
            let mut missing = Vec::new();
            let mut replaced = false;
            for file in &self.files {
                let now = stamp(&file.path)?;
                if now == file.before {
                    continue;
                }
                if now.is_none() {
                    missing.push(file);
                } else {
                    replaced = true;
                }
            }
            if replaced {
                return if missing.is_empty() {
                    Ok(false)
                } else {
                    Err(io::Error::other(
                        "Une autre version du PDF ou de SyncTeX a été publiée",
                    ))
                };
            }
            for file in missing {
                fs::hard_link(&file.copy, &file.path)?;
            }
            Ok(true)
        };
        attempt().map_err(|err| {
            format!(
                "{err}. Copie précédente conservée dans {}",
                self.dir.keep().display()
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn echec_apres_troncature_et_suppression_retablit_la_paire_et_sa_date() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("mémoire.tex");
        let pdf = root.with_extension("pdf");
        let sync = root.with_extension("synctex.gz");
        fs::write(&pdf, b"%PDF-1.7\nancienne edition").unwrap();
        fs::write(&sync, b"reperes").unwrap();
        let modified = fs::metadata(&pdf).unwrap().modified().unwrap();
        let outputs = TexOutputs::protect(&root).unwrap();
        assert!(TexOutputs::protect(&root).is_err());
        fs::write(&pdf, b"incomplet").unwrap();
        fs::remove_file(&pdf).unwrap();
        fs::remove_file(&sync).unwrap();
        assert!(outputs.restore().unwrap());
        assert_eq!(fs::read(&pdf).unwrap(), b"%PDF-1.7\nancienne edition");
        assert_eq!(fs::metadata(&pdf).unwrap().modified().unwrap(), modified);
        assert_eq!(fs::read(&sync).unwrap(), b"reperes");
        assert!(TexOutputs::protect(&root).unwrap().restore().unwrap());
    }

    #[test]
    fn une_publication_externe_interdit_la_restauration_partielle() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("thesis.tex");
        let pdf = root.with_extension("pdf");
        let sync = root.with_extension("synctex");
        fs::write(&pdf, b"%PDF premier").unwrap();
        fs::write(&sync, b"positions").unwrap();
        let outputs = TexOutputs::protect(&root).unwrap();
        fs::remove_file(&sync).unwrap();
        fs::write(&pdf, b"%PDF externe").unwrap();
        assert!(outputs.restore().is_err());
        assert_eq!(fs::read(&pdf).unwrap(), b"%PDF externe");
        assert!(!sync.exists());
    }
}
