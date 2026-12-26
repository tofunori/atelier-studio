//! Préserve la dernière paire PDF/SyncTeX pendant une compilation en place.
//! Changer le répertoire de sortie casse certains \include{chapitres/un},
//! les bibliographies et les lecteurs du .aux. TeX peut tronquer le PDF sur
//! son inode puis le supprimer. Un lien physique n'est donc pas une copie.
//!
//! Après un échec, ne recréer que les fichiers absents (création exclusive).
//! Si un autre outil a publié une version différente, ne pas y toucher.
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::SystemTime,
};

use tempfile::TempDir;

const MARKER: &str = ".atelier-tex-v1";
const EXTENSIONS: [&str; 3] = ["synctex.gz", "synctex", "pdf"];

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

/// Détection des troncatures évidentes d'une sortie TeX, et non validation
/// du PDF. Ne lire que les deux extrémités, même pour une thèse volumineuse.
pub(super) fn pdf_complet(path: &Path) -> io::Result<bool> {
    let Some(meta) = stamp(path)? else {
        return Ok(false);
    };
    if meta.size < 10 {
        return Ok(false);
    }
    let mut file = File::open(path)?;
    let mut header = [0; 5];
    file.read_exact(&mut header)?;
    if &header != b"%PDF-" {
        return Ok(false);
    }
    let mut tail = [0; 1024];
    let len = meta.size.min(tail.len() as u64) as usize;
    file.seek(SeekFrom::End(-(len as i64)))?;
    file.read_exact(&mut tail[..len])?;
    Ok(tail[..len].trim_ascii_end().ends_with(b"%%EOF"))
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
    pdf: PathBuf,
    recovery: PathBuf,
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
        let recovery = dir.join(format!("tex-recuperation-{key}"));
        if recovery.is_symlink() || (recovery.exists() && !recovery.is_dir()) {
            return Err(io::Error::other("Dossier de récupération TeX inaccessible"));
        }
        let dir = tempfile::Builder::new()
            .prefix("tex-sauvegarde-")
            .tempdir_in(&dir)?;
        let mut files = Vec::new();
        let pdf = root.with_extension("pdf");
        let pdf_before = stamp(&pdf)?;
        // Restaurer le PDF en dernier. Un observateur ne doit pas voir sa
        // réapparition avant celle des repères de la même compilation.
        for ext in EXTENSIONS {
            let path = root.with_extension(ext);
            let before = stamp(&path)?;
            if path == pdf && before != pdf_before {
                return Err(io::Error::other("Le PDF a changé avant la compilation"));
            }
            if pdf_before.is_none() {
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
            pdf,
            recovery,
        })
    }

    /// Ni le nom du dossier ni celui du PDF n'en indiquent le propriétaire.
    /// Le marqueur identifie la source et les fichiers que nous avons déposés.
    /// Si une autre application remplace l'un d'eux, ne plus les retirer.
    fn marker(&self, dir: &Path) -> io::Result<String> {
        let key = self.recovery.file_name().unwrap().to_string_lossy();
        let mut manifest = format!("Atelier Studio TeX v1 {key}\n");
        for ext in EXTENSIONS {
            let path = dir.join(self.pdf.file_name().unwrap()).with_extension(ext);
            if let Some(meta) = stamp(&path)? {
                let date = meta
                    .modified
                    .duration_since(SystemTime::UNIX_EPOCH)
                    .map(|d| d.as_nanos())
                    .unwrap_or_default();
                manifest.push_str(&format!("{ext} {} {date}", meta.size));
                #[cfg(unix)]
                manifest.push_str(&format!(
                    " {} {} {}",
                    meta.inode, meta.change.0, meta.change.1
                ));
                manifest.push('\n');
            }
        }
        Ok(manifest)
    }

    fn owned_recovery(&self, dir: &Path) -> bool {
        if self.recovery.is_symlink() || dir.is_symlink() {
            return false;
        }
        let path = dir.join(MARKER);
        let Ok(Some(meta)) = stamp(&path) else {
            return false;
        };
        let Ok(expected) = self.marker(dir) else {
            return false;
        };
        let mut bytes = Vec::new();
        meta.size == expected.len() as u64
            && File::open(path)
                .and_then(|file| file.take(meta.size + 1).read_to_end(&mut bytes))
                .is_ok()
            && bytes == expected.as_bytes()
    }

    fn mark_copy(&self) -> io::Result<()> {
        let manifest = self.marker(self.dir.path())?;
        let mut file = File::create_new(self.dir.path().join(MARKER))?;
        file.write_all(manifest.as_bytes())?;
        file.sync_all()
    }

    /// Un seul dossier de récupération par source, sous le verrou de la
    /// compilation. Ne remplacer la paire précédente qu'une fois la nouvelle
    /// entièrement copiée. En cas d'erreur, le dossier préparé reste lisible.
    fn keep_copy(mut self) -> PathBuf {
        if self.mark_copy().is_err() {
            return self.dir.keep();
        }
        let rotation = self.recovery.exists();
        if rotation {
            // Ne jamais déplacer un dossier étranger au mécanisme.
            let known = |entry: io::Result<fs::DirEntry>| {
                entry.is_ok_and(|e| {
                    e.file_type().is_ok_and(|t| t.is_file())
                        && (e.file_name() == MARKER
                            || self
                                .files
                                .iter()
                                .any(|f| f.path.file_name() == Some(&e.file_name())))
                })
            };
            if !self.owned_recovery(&self.recovery)
                || !fs::read_dir(&self.recovery).is_ok_and(|mut entries| entries.all(known))
            {
                return self.dir.keep();
            }
        }
        self.dir.disable_cleanup(true);
        let staged = self.dir.path().to_path_buf();
        let previous = staged.join("precedente");
        if rotation && fs::rename(&self.recovery, &previous).is_err() {
            return staged;
        }
        if fs::rename(&staged, &self.recovery).is_err() {
            if rotation {
                let _ = fs::rename(previous, &self.recovery);
            }
            return staged;
        }
        // Vérifier à nouveau après les renommages, au cas où le contenu du
        // dossier aurait changé pendant la rotation. Pas d'effacement récursif.
        let previous = self.recovery.join("precedente");
        if rotation && self.owned_recovery(&previous) {
            for file in self.files {
                let _ = fs::remove_file(previous.join(file.path.file_name().unwrap()));
            }
            let _ = fs::remove_file(previous.join(MARKER));
            let _ = fs::remove_dir(previous);
        }
        self.recovery
    }

    /// `true` si la paire d'origine est encore là ou a pu être restaurée.
    /// En cas de conflit avec une autre publication, ne jamais mélanger les
    /// deux versions. Laisser une copie si une sortie a disparu ou est tronquée.
    pub(super) fn restore(self) -> Result<bool, String> {
        // Une sortie atypique reste protégée contre la suppression. Les
        // marqueurs servent seulement à choisir la copie de récupération.
        let complete = self
            .files
            .iter()
            .find(|f| f.path == self.pdf)
            .is_some_and(|file| pdf_complet(&file.copy).unwrap_or(false));
        if !complete {
            // Après un premier échec, ne jamais promouvoir le fragment de la
            // passe précédente au rang de « dernier PDF valide ».
            let saved_pdf = self.recovery.join(self.pdf.file_name().unwrap());
            if self.owned_recovery(&self.recovery) && pdf_complet(&saved_pdf).unwrap_or(false) {
                if !pdf_complet(&self.pdf).unwrap_or(false) {
                    return Err(format!(
                        "PDF absent ou incomplet. Copie précédente conservée dans {}",
                        self.recovery.display()
                    ));
                }
                return Ok(false);
            }
            if self.files.is_empty() {
                return Ok(false);
            }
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
                if !missing.is_empty() {
                    return Err(io::Error::other(
                        "Une autre version du PDF ou de SyncTeX a été publiée",
                    ));
                }
                if complete && !pdf_complet(&self.pdf)? {
                    return Err(io::Error::other("Le PDF produit est vide ou incomplet"));
                }
                return Ok(false);
            }
            for file in missing {
                fs::hard_link(&file.copy, &file.path)?;
            }
            Ok(true)
        };
        attempt().map_err(|err| {
            if !complete {
                return err.to_string();
            }
            format!(
                "{err}. Copie précédente conservée dans {}",
                self.keep_copy().display()
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VALID: &[u8] = b"%PDF-1.7\nancienne edition\n%%EOF\n";

    fn seule_copie(root: &Path, message: &str) -> PathBuf {
        let dirs: Vec<_> = fs::read_dir(root.parent().unwrap().join(".fig_thumbs"))
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| p.is_dir())
            .collect();
        assert_eq!(dirs.len(), 1, "{dirs:?}");
        assert!(
            message.contains(&dirs[0].display().to_string()),
            "{message}"
        );
        dirs[0].clone()
    }

    #[test]
    fn echec_avec_pdf_tronque_present_conserve_une_seule_paire_sans_ecraser_la_sortie() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("mémoire.tex");
        let pdf = root.with_extension("pdf");
        let sync = root.with_extension("synctex.gz");
        let brut = root.with_extension("synctex");
        fs::write(&pdf, VALID).unwrap();
        fs::write(&sync, b"reperes originaux").unwrap();
        fs::write(&brut, b"reperes bruts").unwrap();
        let modified = fs::metadata(&pdf).unwrap().modified().unwrap();
        for fragment in [b"%PDF-1.7\nfragment".as_slice(), b"", b"%PDF-2.0\nobj"] {
            let outputs = TexOutputs::protect(&root).unwrap();
            fs::write(&pdf, fragment).unwrap();
            fs::write(&sync, b"autre publication").unwrap();
            let dossier = seule_copie(&root, &outputs.restore().unwrap_err());
            assert_eq!(fs::read(&pdf).unwrap(), fragment);
            assert_eq!(fs::read(&sync).unwrap(), b"autre publication");
            let copie = dossier.join("mémoire.pdf");
            assert_eq!(fs::read(&copie).unwrap(), VALID);
            assert_eq!(fs::metadata(&copie).unwrap().modified().unwrap(), modified);
            assert_eq!(
                fs::read(dossier.join("mémoire.synctex.gz")).unwrap(),
                b"reperes originaux"
            );
            assert_eq!(
                fs::read(dossier.join("mémoire.synctex")).unwrap(),
                b"reperes bruts"
            );
        }
        // Un échec qui ne touche à rien ne réhabilite pas le dernier fragment.
        let outputs = TexOutputs::protect(&root).unwrap();
        seule_copie(&root, &outputs.restore().unwrap_err());
    }

    #[test]
    fn apres_une_nouvelle_edition_complete_le_dossier_contient_uniquement_la_derniere_paire() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("main.tex");
        let pdf = root.with_extension("pdf");
        let compressed = root.with_extension("synctex.gz");
        let sync = root.with_extension("synctex");
        fs::write(&pdf, VALID).unwrap();
        fs::write(&compressed, b"anciennes positions").unwrap();
        let first = TexOutputs::protect(&root).unwrap();
        fs::write(&pdf, b"").unwrap();
        let saved = seule_copie(&root, &first.restore().unwrap_err());
        assert_eq!(fs::read(saved.join("main.pdf")).unwrap(), VALID);

        let next = b"%PDF-2.0\r\nversion suivante\r\n%%EOF\r\n";
        fs::write(&pdf, next).unwrap();
        fs::remove_file(&compressed).unwrap();
        fs::write(&sync, b"positions suivantes").unwrap();
        let second = TexOutputs::protect(&root).unwrap();
        fs::write(&pdf, b"%PDF-2.0\r\nversion suivante\r\n%%EO").unwrap();
        let latest = seule_copie(&root, &second.restore().unwrap_err());
        assert_eq!(saved, latest);
        assert_eq!(fs::read(latest.join("main.pdf")).unwrap(), next);
        assert_eq!(
            fs::read(latest.join("main.synctex")).unwrap(),
            b"positions suivantes"
        );
        assert!(latest.join(MARKER).is_file());
        assert_eq!(fs::read_dir(latest).unwrap().count(), 3);
    }

    #[test]
    fn la_rotation_ne_supprime_ni_un_dossier_etranger_ni_une_copie_remplacee() {
        for remplace in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let root = dir.path().join("main.tex");
            let pdf = root.with_extension("pdf");
            fs::write(&pdf, VALID).unwrap();
            let first = TexOutputs::protect(&root).unwrap();
            let foreign = first.recovery.clone();
            if remplace {
                fs::write(&pdf, b"").unwrap();
                assert!(first.restore().is_err());
                assert!(foreign.join(MARKER).is_file());
            } else {
                drop(first);
                fs::create_dir(&foreign).unwrap();
            }
            let original = b"%PDF-1.5\nversion personnelle\n%%EOF";
            fs::write(foreign.join("main.pdf"), original).unwrap();
            fs::write(&pdf, VALID).unwrap();
            let next = TexOutputs::protect(&root).unwrap();
            fs::write(&pdf, b"").unwrap();
            let message = next.restore().unwrap_err();
            assert_eq!(fs::read(foreign.join("main.pdf")).unwrap(), original);
            let saved = Path::new(message.split_once("conservée dans ").unwrap().1);
            assert_ne!(saved, foreign);
            assert_eq!(fs::read(saved.join("main.pdf")).unwrap(), VALID);
        }
    }

    #[test]
    fn une_sortie_inchangee_garde_le_contrat_statut_meme_sans_marqueur_final() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("main.tex");
        fs::write(root.with_extension("pdf"), b"%PDF-1.4").unwrap();
        assert!(TexOutputs::protect(&root).unwrap().restore().unwrap());
    }

    #[test]
    fn une_publication_complete_ou_un_fragment_deja_invalide_ne_creent_pas_de_copie() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("main.tex");
        let pdf = root.with_extension("pdf");
        let sync = root.with_extension("synctex.gz");
        fs::write(&pdf, VALID).unwrap();
        fs::write(&sync, b"reperes").unwrap();
        let outputs = TexOutputs::protect(&root).unwrap();
        let external = b"%PDF-1.6\npublication externe\n%%EOF\n";
        fs::write(&pdf, external).unwrap();
        fs::write(&sync, b"reperes externes").unwrap();
        assert!(!outputs.restore().unwrap());
        assert_eq!(fs::read(&pdf).unwrap(), external);
        assert_eq!(fs::read(&sync).unwrap(), b"reperes externes");

        fs::write(&pdf, b"%PDF-1.7\nfragment").unwrap();
        let outputs = TexOutputs::protect(&root).unwrap();
        fs::write(&pdf, b"").unwrap();
        assert!(!outputs.restore().unwrap());
        assert!(
            fs::read_dir(dir.path().join(".fig_thumbs"))
                .unwrap()
                .all(|entry| !entry.unwrap().path().is_dir())
        );
    }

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
