//! Partager un arbre par édition du document, y compris au premier clic après
//! la compilation. Les consultations d'un arbre chaud n'attendent jamais le
//! décodage d'un autre document.
use super::{Synctex, synctex_path_for};
use flate2::read::MultiGzDecoder;
use std::{
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};

const ENTRIES: usize = 4;
const BUDGET: usize = 96 * 1024 * 1024;

#[derive(Debug, PartialEq)]
struct Source {
    path: PathBuf,
    modified: Option<SystemTime>,
    len: u64,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

impl Source {
    fn read(pdf: &Path) -> Result<Self, String> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        let path = synctex_path_for(pdf).ok_or("pas de fichier SyncTeX à côté du PDF")?;
        let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
        Ok(Self {
            path,
            modified: meta.modified().ok(),
            len: meta.len(),
            #[cfg(unix)]
            identity: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
        })
    }

    fn parse(&self) -> Result<Synctex, String> {
        let dir = self.path.parent().unwrap_or(Path::new("."));
        let file = fs::File::open(&self.path).map_err(|e| e.to_string())?;
        let mut raw = BufReader::new(file);
        let header = raw.fill_buf().map_err(|e| e.to_string())?;
        let decoded = if header.starts_with(&[0x1f, 0x8b]) {
            Synctex::from_lines(BufReader::new(MultiGzDecoder::new(raw)), dir)
        } else {
            Synctex::from_lines(raw, dir)
        };
        decoded.map_err(|e| format!("SyncTeX illisible : {e}"))
    }
}

struct Entry {
    source: Source,
    bytes: usize,
    parsed: Arc<Synctex>,
}

struct Cache {
    entries: Mutex<Vec<Entry>>,
    parsing: Mutex<()>,
}

impl Cache {
    const fn new() -> Self {
        Self {
            entries: Mutex::new(Vec::new()),
            parsing: Mutex::new(()),
        }
    }

    fn get(&self, source: &Source) -> Option<Arc<Synctex>> {
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let index = entries.iter().position(|entry| entry.source == *source)?;
        entries[..=index].rotate_right(1);
        Some(entries[0].parsed.clone())
    }

    fn load(&self, pdf: &Path, budget: usize) -> Result<Arc<Synctex>, String> {
        if let Some(parsed) = self.get(&Source::read(pdf)?) {
            return Ok(parsed);
        }
        // Limiter également le pic de mémoire des décompressions simultanées.
        // Relire l'identité après l'attente et avant de publier le résultat.
        let _work = self.parsing.lock().unwrap_or_else(|e| e.into_inner());
        let source = Source::read(pdf)?;
        if let Some(parsed) = self.get(&source) {
            return Ok(parsed);
        }
        let parsed = Arc::new(source.parse()?);
        if Source::read(pdf)? != source {
            return Err("SyncTeX modifié pendant sa lecture".to_owned());
        }
        let bytes = parsed.estimated_bytes();
        let mut retired = Vec::new();
        {
            let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(i) = entries.iter().position(|e| e.source.path == source.path) {
                retired.push(entries.remove(i));
            }
            let mut retained = entries.iter().map(|e| e.bytes).sum::<usize>() + bytes;
            // La thèse active peut dépasser à elle seule le budget. Dans ce
            // cas, la garder seule évite de la relire à chaque mouvement.
            while entries.len() >= ENTRIES || retained > budget {
                let Some(entry) = entries.pop() else { break };
                retained -= entry.bytes;
                retired.push(entry);
            }
            entries.insert(
                0,
                Entry {
                    source,
                    bytes,
                    parsed: parsed.clone(),
                },
            );
        }
        // La destruction d'un ancien arbre peut être longue. Aucun verrou
        // des consultations rapides n'est détenu ici.
        drop(retired);
        Ok(parsed)
    }
}

pub(super) fn load(pdf: &Path) -> Result<Arc<Synctex>, String> {
    static CACHE: Cache = Cache::new();
    CACHE.load(pdf, BUDGET)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, sync::Barrier, thread};

    #[test]
    fn une_seule_analyse_a_froid_et_eviction_selon_le_poids() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("main.pdf");
        fs::write(
            pdf.with_extension("synctex"),
            b"Input:1:chapter.tex\nContent:\n",
        )
        .unwrap();
        let cache = Cache::new();
        let start = Barrier::new(8);
        let docs = thread::scope(|s| {
            (0..8)
                .map(|_| {
                    s.spawn(|| {
                        start.wait();
                        cache.load(&pdf, BUDGET).unwrap()
                    })
                })
                .collect::<Vec<_>>()
                .into_iter()
                .map(|job| job.join().unwrap())
                .collect::<Vec<_>>()
        });
        assert!(docs.iter().all(|entry| Arc::ptr_eq(entry, &docs[0])));
        let old = Arc::downgrade(&docs[0]);
        drop(docs);
        let other = dir.path().join("other.pdf");
        fs::write(other.with_extension("synctex"), b"Content:\n").unwrap();
        let active = cache.load(&other, 1).unwrap();
        assert!(old.upgrade().is_none());
        assert!(Arc::ptr_eq(&active, &cache.load(&other, 1).unwrap()));
    }

    #[cfg(unix)]
    #[test]
    fn recompiler_a_taille_et_date_constantes_invalide_le_cache() {
        let dir = tempfile::tempdir().unwrap();
        let pdf = dir.path().join("a.pdf");
        let file = pdf.with_extension("synctex");
        let cache = Cache::new();
        fs::write(&file, b"Input:1:a.tex\nContent:\n").unwrap();
        let first = cache.load(&pdf, BUDGET).unwrap();
        let mut replacement = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
        replacement.write_all(b"Input:1:b.tex\nContent:\n").unwrap();
        replacement
            .as_file()
            .set_modified(fs::metadata(&file).unwrap().modified().unwrap())
            .unwrap();
        replacement.persist(&file).unwrap();
        let second = cache.load(&pdf, BUDGET).unwrap();
        assert!(!Arc::ptr_eq(&first, &second));
        assert_eq!(second.inputs[0].name, "b.tex");
    }
}
