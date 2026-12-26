//! Publication du document, du journal des versions et des états Word.
use crate::{CONFLICT, Result, err};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    sync::Arc,
    time::SystemTime,
};

/// Identité d'un fichier sur le disque : un autre écrivain la change.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Stamp {
    len: u64,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

impl From<fs::Metadata> for Stamp {
    fn from(meta: fs::Metadata) -> Self {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Self {
            len: meta.len(),
            modified: meta.modified().ok(),
            #[cfg(unix)]
            identity: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
        }
    }
}

pub(crate) fn stamp(path: &Path) -> Option<Stamp> {
    fs::metadata(path).ok().map(Stamp::from)
}

/// Lit un document, et l'identité de son fichier D'ABORD : dans l'autre
/// ordre, un enregistrement venu entre les deux passerait pour lu, et le
/// suivant d'Atelier l'effacerait.
pub(crate) fn read_stamped(path: &Path) -> Result<(Arc<Vec<u8>>, Option<Stamp>)> {
    let seen = stamp(path);
    Ok((Arc::new(std::fs::read(path)?), seen))
}

/// Le document qu'une écriture remplace, tel qu'on l'a lu.
#[derive(Clone, Copy)]
pub(crate) struct Seen<'a> {
    pub bytes: &'a Arc<Vec<u8>>,
    pub rev: &'a str,
}

impl Seen<'_> {
    /// Met `bytes` à sa place, et rend l'identité du fichier écrit. Si un
    /// autre programme l'a enregistré depuis (Word, un script, une
    /// synchronisation), rien n'est remplacé : c'est un conflit.
    pub(crate) fn replace(&self, path: &Path, bytes: &[u8]) -> Result<Option<Stamp>> {
        // Les statistiques suffisent aux sondes, pas à la publication :
        // un programme peut avoir conservé date, taille et inode. Comparer
        // directement à la base déjà en mémoire, sans allouer un second ZIP.
        put(path, bytes, true, || {
            matches_bytes(path, self.bytes).unwrap_or(false)
        })
    }
}

/// Écrit à côté, force l'écriture sur le disque, recopie droits et
/// attributs étendus (étiquettes du Finder…) de l'original, puis remplace
/// d'un seul geste : après une coupure, on retrouve l'ancien fichier ou le
/// nouveau, jamais un fichier vide ou à moitié écrit.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    write_atomic_as(path, bytes, true)
}

/// `durable = false` : même remplacement d'un seul geste, sans forcer le
/// disque (copies de l'historique qui doublent un fichier déjà forcé).
pub(crate) fn write_atomic_as(path: &Path, bytes: &[u8], durable: bool) -> Result<()> {
    put(path, bytes, durable, || true).map(drop)
}

fn matches_bytes(path: &Path, expected: &[u8]) -> std::io::Result<bool> {
    compare_open(path, File::open(path)?, expected)
}

fn compare_open(path: &Path, mut current: File, expected: &[u8]) -> std::io::Result<bool> {
    let seen = Stamp::from(current.metadata()?);
    if seen.len != expected.len() as u64 {
        return Ok(false);
    }
    let mut buffer = [0; 64 * 1024];
    for chunk in expected.chunks(buffer.len()) {
        let dst = &mut buffer[..chunk.len()];
        current.read_exact(dst)?;
        if chunk != dst {
            return Ok(false);
        }
    }
    // Une synchronisation peut avoir remplacé le chemin pendant la
    // comparaison : dans ce cas le descripteur lit encore l'ancienne copie.
    Ok(current.read(&mut buffer[..1])? == 0 && Some(seen) == stamp(path))
}

/// `unchanged` est demandé juste avant le renommage. Conserver le descripteur
/// pendant le remplacement pour identifier notre écriture même si un autre
/// enregistrement arrive aussitôt. Un seul sync_all (F_FULLFSYNC sur macOS).
fn put(
    path: &Path,
    bytes: &[u8],
    durable: bool,
    unchanged: impl FnOnce() -> bool,
) -> Result<Option<Stamp>> {
    let dir = path
        .parent()
        .filter(|d| !d.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    // Création exclusive, dans le même dossier pour le renommage atomique.
    // Une sauvegarde interrompue ou concurrente n'est jamais tronquée.
    let mut tmp = tempfile::Builder::new()
        .prefix(".atelier-docx-")
        .tempfile_in(dir)?;
    tmp.write_all(bytes)?;
    if let Ok(meta) = fs::metadata(path) {
        tmp.as_file().set_permissions(meta.permissions())?;
        copy_xattrs(path, tmp.path());
    }
    if durable {
        tmp.as_file().sync_all()?;
    }
    if !unchanged() {
        return err(CONFLICT);
    }
    let own = tmp.persist(path).map_err(|e| e.error)?;
    let published = own.metadata().ok().map(Stamp::from);
    #[cfg(all(unix, not(target_vendor = "apple")))]
    if durable && let Ok(d) = File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(published)
}

/// Recopie les attributs étendus (étiquettes et commentaires du Finder,
/// provenance) : un fichier neuf les perdrait au renommage.
#[cfg(unix)]
fn copy_xattrs(from: &Path, to: &Path) {
    let Ok(names) = xattr::list(from) else { return };
    for name in names {
        if let Ok(Some(value)) = xattr::get(from, &name) {
            let _ = xattr::set(to, &name, &value);
        }
    }
}

#[cfg(not(unix))]
fn copy_xattrs(_: &Path, _: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn une_ecriture_ne_touche_jamais_un_temporaire_preexistant() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("article.docx");
        let other = dir.path().join(".article.docx.atelier-tmp");
        fs::write(&path, b"initial").unwrap();
        fs::write(&other, b"recuperation").unwrap();
        assert!(
            put(&path, b"incomplet", true, || false)
                .unwrap_err()
                .is_conflict()
        );
        assert_eq!(fs::read(&path).unwrap(), b"initial");
        assert_eq!(fs::read(&other).unwrap(), b"recuperation");
        assert_eq!(put(&path, b"final", true, || true).unwrap(), stamp(&path));
        assert_eq!(fs::read(&path).unwrap(), b"final");
        assert_eq!(fs::read(&other).unwrap(), b"recuperation");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn la_comparaison_ne_valide_pas_un_descripteur_remplace() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("article.docx");
        let replacement = dir.path().join("synchro");
        fs::write(&path, b"ancien").unwrap();
        let original = File::open(&path).unwrap();
        fs::write(&replacement, b"recent").unwrap();
        fs::rename(replacement, &path).unwrap();
        assert!(!compare_open(&path, original, b"ancien").unwrap());
        assert!(matches_bytes(&path, b"recent").unwrap());
    }

    #[test]
    fn comparer_la_derniere_tranche_meme_si_taille_et_date_sont_identiques() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("article.docx");
        let bytes = Arc::new(vec![1; 2 * 65536 + 5]);
        fs::write(&path, bytes.as_slice()).unwrap();
        let original = fs::metadata(&path).unwrap().modified().unwrap();
        let mut next = bytes.as_ref().clone();
        *next.last_mut().unwrap() = 2;
        fs::write(&path, &next).unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(original)
            .unwrap();
        // Même si le système présente une identité inchangée, les octets
        // font foi. Une date seule ne suffit pas non plus à refuser un geste.
        let old = Seen {
            bytes: &bytes,
            rev: &crate::revision_of(&bytes),
        };
        assert!(old.replace(&path, b"non").unwrap_err().is_conflict());
        assert_eq!(fs::read(&path).unwrap(), next);
        fs::write(&path, bytes.as_slice()).unwrap();
        assert_eq!(old.replace(&path, b"oui").unwrap(), stamp(&path));
    }
}
