//! Le descripteur conservé pendant les seules retouches non écrites permet
//! de distinguer deux journaux successifs, même de même taille et même date.
//! Le verrou du document est tenu pour toutes les mutations.
use super::{Entry, JOURNAL};
use crate::{DocxError, Result, err, history};
use std::{
    fs::{self, File, Metadata},
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    time::SystemTime,
};

pub(super) struct OwnedJournal {
    file: File,
    confirmed: Metadata,
}

impl OwnedJournal {
    pub(super) fn append(path: &Path, base: Option<&Entry>, entry: &Entry) -> Result<Self> {
        let j = journal_of(path);
        let mut text = Vec::new();
        for line in base.into_iter().chain([entry]) {
            serde_json::to_writer(&mut text, line).map_err(|e| DocxError(e.to_string()))?;
            text.push(b'\n');
        }
        if let Some(dir) = j.parent() {
            fs::create_dir_all(dir)?;
        }
        // Une première retouche ne doit jamais tronquer un journal existant.
        // Inversement un ajout sans sa base ne serait pas récupérable.
        let fresh = base.is_some();
        let mut file = File::options()
            .create_new(fresh)
            .read(true)
            .write(true)
            .append(!fresh)
            .open(&j)?;
        file.write_all(&text)?;
        crate::sync_light(&file)?;
        #[cfg(all(unix, not(target_vendor = "apple")))]
        if fresh && let Some(dir) = j.parent() {
            File::open(dir)?.sync_all()?;
        }
        Ok(Self {
            confirmed: file.metadata()?,
            file,
        })
    }

    pub(super) fn owns(&self, path: &Path, rev: &str) -> Result<bool> {
        let current = match fs::metadata(journal_of(path)) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(e.into()),
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let expected = &self.confirmed;
            if (current.dev(), current.ino()) != (expected.dev(), expected.ino()) {
                return Ok(false);
            }
            if current.len() == expected.len()
                && (current.ctime(), current.ctime_nsec())
                    == (expected.ctime(), expected.ctime_nsec())
            {
                return Ok(true);
            }
        }
        // Une tentative interrompue a pu ajouter Flush à nos opérations.
        // Un journal partiel ne doit jamais recevoir de nouvelle retouche.
        let Some((entries, false)) = read_journal(path)? else {
            return Ok(false);
        };
        Ok(entries.iter().rev().find_map(|e| match e {
            Entry::Op { rev, .. } => Some(rev.as_str()),
            _ => None,
        }) == Some(rev))
    }

    pub(super) fn archive(&mut self, path: &Path) -> Result<()> {
        self.file.rewind()?;
        if self.file.metadata()?.len() < self.confirmed.len() {
            return err("journal tronqué, retouches conservées en mémoire");
        }
        archive(&journal_of(path), (&self.file).take(self.confirmed.len()))
    }
}

pub(super) fn journal_of(path: &Path) -> PathBuf {
    history::dir_for(path).join(JOURNAL)
}

/// Seul le préfixe lisible peut être rejoué. Le reste, même non UTF-8,
/// peut contenir d’autres opérations déjà confirmées au panneau.
pub(super) fn read_journal(path: &Path) -> Result<Option<(Vec<Entry>, bool)>> {
    use std::io::{BufRead, BufReader, ErrorKind};
    let file = match File::open(journal_of(path)) {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let mut entries = Vec::new();
    for line in BufReader::new(file).split(b'\n') {
        match serde_json::from_slice(&line?) {
            Ok(entry) => entries.push(entry),
            Err(_) => return Ok(Some((entries, true))),
        }
    }
    Ok(Some((entries, false)))
}

/// La sauvegarde doit réussir avant de modifier le journal. Deux reprises
/// la même seconde gardent chacune leur exemplaire, octet pour octet.
pub(super) fn archive_journal(path: &Path) -> Result<()> {
    let j = journal_of(path);
    archive(&j, File::open(&j)?)
}

fn archive(j: &Path, mut src: impl Read) -> Result<()> {
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let target = j.with_file_name(format!("seance-mise-de-cote-{stamp}.jsonl"));
    let mut copy = File::options().create_new(true).write(true).open(&target)?;
    std::io::copy(&mut src, &mut copy)?;
    copy.sync_all()?;
    #[cfg(all(unix, not(target_vendor = "apple")))]
    if let Some(dir) = target.parent() {
        File::open(dir)?.sync_all()?;
    }
    Ok(())
}

pub(super) fn set_aside(path: &Path) -> Result<()> {
    archive_journal(path)?;
    std::fs::remove_file(journal_of(path))?;
    Ok(())
}

pub(super) fn drop_journal(path: &Path) {
    let _ = std::fs::remove_file(journal_of(path));
}

/// Un arrêt entre le remplacement du fichier et le retrait du journal
/// laisse le marqueur Flush sur disque. À la reprise, il autorise settle
/// à effacer le journal sans le rejouer. Les gestes écartés doivent donc
/// avoir leur propre copie AVANT de publier ce marqueur.
pub(super) fn mark_flush(path: &Path, rev: &str, rejected: bool) -> Result<()> {
    let jpath = journal_of(path);
    if rejected {
        archive_journal(path)?;
    }
    if jpath.is_file() {
        let mut f = std::fs::OpenOptions::new().append(true).open(&jpath)?;
        let entry = Entry::Flush {
            rev: rev.to_owned(),
        };
        let mut line = serde_json::to_vec(&entry).map_err(|e| DocxError(e.to_string()))?;
        line.push(b'\n');
        f.write_all(&line)?;
        crate::sync_light(&f)?;
    }
    Ok(())
}
