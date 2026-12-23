//! Versions d'un document à côté de lui, sans jamais rien écraser :
//! « Enregistrer une nouvelle version » (`nom_v2.docx`, `nom_v3.docx`…),
//! « Ouvrir la version reçue » (`nom_recu.docx`, la dernière version reçue de
//! l'extérieur que garde l'historique, telle qu'elle est arrivée) et la copie
//! de n'importe quelle version (`nom_2026-12-21_16h02.docx`).

use crate::{DocxError, Result, history, revision_of, trail};
use std::io::Write;
use std::path::{Path, PathBuf};

/// Nom sans `.docx` ni suffixe de version (`_v2`, `_recu`, une date) : la
/// racine commune à toutes les versions d'un même document.
fn root_name(path: &Path) -> String {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("document");
    if let Some(base) = stem.strip_suffix("_recu").or_else(|| without_date(stem)) {
        return base.to_string();
    }
    match stem.rfind("_v") {
        Some(i) if i > 0 && stem[i + 2..].len() <= 4 && !stem[i + 2..].is_empty() && stem[i + 2..].bytes().all(|b| b.is_ascii_digit()) => stem[..i].to_string(),
        _ => stem.to_string(),
    }
}

/// `nom_2026-12-21_16h02` sans sa date.
fn without_date(stem: &str) -> Option<&str> {
    const SHAPE: &[u8] = b"_0000-00-00_00h00";
    let at = stem.len().checked_sub(SHAPE.len()).filter(|at| *at > 0 && stem.is_char_boundary(*at))?;
    let dated = stem.as_bytes()[at..].iter().zip(SHAPE).all(|(c, s)| if *s == b'0' { c.is_ascii_digit() } else { c == s });
    dated.then(|| &stem[..at])
}

/// Numéro de version d'un fichier frère `racine_vN.docx`, s'il en est un.
fn version_number(name: &str, root: &str) -> Option<u32> {
    let rest = name.strip_prefix(root)?.strip_prefix("_v")?;
    let num = rest.strip_suffix(".docx").or_else(|| rest.strip_suffix(".DOCX"))?;
    (!num.is_empty() && num.len() <= 4 && num.bytes().all(|b| b.is_ascii_digit())).then(|| num.parse().ok()).flatten()
}

/// Crée `path` avec ces octets, seulement s'il n'existe pas encore.
fn create_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}

/// Premier numéro de version libre après la plus haute déjà à côté (2 au moins).
fn next_number(path: &Path) -> Result<u32> {
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let root = root_name(path);
    let mut next = 2;
    for entry in std::fs::read_dir(dir)?.flatten() {
        if let Some(n) = entry.file_name().to_str().and_then(|name| version_number(name, &root)) {
            next = next.max(n + 1);
        }
    }
    Ok(next)
}

/// Nom que prendra la prochaine version (`racine_vN.docx`), pour l'annoncer.
pub fn next_version_name(path: &Path) -> Option<String> {
    Some(format!("{}_v{}.docx", root_name(path), next_number(path).ok()?))
}

/// Copie le document tel qu'il est sur le disque en `racine_vN.docx`, N
/// étant le premier numéro libre après la plus haute version déjà là (2 au
/// moins). Le document ouvert n'est pas touché. Rend le chemin créé.
pub fn save_version(path: &Path) -> Result<PathBuf> {
    let lock = crate::lock_file(path)?;
    lock.lock()?;
    let bytes = std::fs::read(path)?;
    crate::Docx::from_bytes(bytes.clone())?;
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let root = root_name(path);
    let next = next_number(path)?;
    for n in next..next + 100 {
        let target = dir.join(format!("{root}_v{n}.docx"));
        match create_new(&target, &bytes) {
            Ok(()) => return Ok(target),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Err(DocxError("trop de versions portent déjà ce nom".into()))
}

/// La dernière version reçue de l'extérieur que garde l'historique, si elle
/// diffère du document actuel : `(révision, date)`.
pub fn received(path: &Path) -> Option<(String, String)> {
    let current = revision_of(&std::fs::read(path).ok()?);
    let j = history::load(path);
    let base = j.bases.last()?;
    (base.revision != current).then(|| (base.revision.clone(), base.at.clone()))
}

/// Écrit la dernière version reçue en `racine_recu.docx` et rend son chemin.
pub fn open_received(path: &Path) -> Result<PathBuf> {
    let Some((revision, _)) = received(path) else {
        return Err(DocxError("aucune autre version reçue : le document est encore tel qu'il est arrivé".into()));
    };
    beside(path, "recu", &history::base_bytes(path, &revision)?, &revision)
}

/// Écrit la version `revision` de l'historique, atteinte à `at`, en
/// `racine_2026-12-21_16h02.docx` et rend son chemin.
pub fn copy_of(path: &Path, revision: &str, at: &str) -> Result<PathBuf> {
    let when = trail::stamp(at).ok_or_else(|| DocxError("version introuvable dans l'historique".into()))?;
    beside(path, &when, &history::state_bytes(path, revision)?, revision)
}

/// Une copie `racine_suffixe.docx` à côté du document (ou `racine_suffixe
/// 2.docx`… si ce nom est pris par un autre contenu). Une copie identique
/// déjà là est reprise telle quelle.
fn beside(path: &Path, suffix: &str, bytes: &[u8], revision: &str) -> Result<PathBuf> {
    if revision_of(bytes) != revision {
        return Err(DocxError("cette version est abîmée dans l'historique".into()));
    }
    crate::Docx::from_bytes(bytes.to_vec())?;
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let root = root_name(path);
    for n in 1..100 {
        let target = if n == 1 { dir.join(format!("{root}_{suffix}.docx")) } else { dir.join(format!("{root}_{suffix} {n}.docx")) };
        match create_new(&target, bytes) {
            Ok(()) => return Ok(target),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if std::fs::read(&target).map(|b| revision_of(&b) == revision).unwrap_or(false) {
                    return Ok(target);
                }
            }
            Err(e) => return Err(e.into()),
        }
    }
    Err(DocxError("trop de copies portent déjà ce nom".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn root_drops_version_suffixes() {
        assert_eq!(root_name(Path::new("/d/Chap_revCK.docx")), "Chap_revCK");
        assert_eq!(root_name(Path::new("/d/Chap_revCK_v3.docx")), "Chap_revCK");
        assert_eq!(root_name(Path::new("/d/Chap_revCK_recu.docx")), "Chap_revCK");
        assert_eq!(root_name(Path::new("/d/rapport_vert.docx")), "rapport_vert");
        assert_eq!(root_name(Path::new("/d/_v2.docx")), "_v2");
        assert_eq!(root_name(Path::new("/d/Chap_revCK_2026-12-21_16h02.docx")), "Chap_revCK");
        assert_eq!(root_name(Path::new("/d/Été_2026-12-21.docx")), "Été_2026-12-21");
        assert_eq!(root_name(Path::new("/d/_2026-12-21_16h02.docx")), "_2026-12-21_16h02");
    }

    #[test]
    fn version_numbers_belong_to_their_root() {
        assert_eq!(version_number("Chap_v12.docx", "Chap"), Some(12));
        assert_eq!(version_number("Chap_v.docx", "Chap"), None);
        assert_eq!(version_number("Chapitre_v2.docx", "Chap"), None);
        assert_eq!(version_number("Chap_vert.docx", "Chap"), None);
    }
}
