//! Stockage des annotations PDF, Zotero, LaTeX et Markdown.
//! Les lecteurs demandent un document. Seules les opérations portant sur
//! le fichier entier ont besoin de matérialiser toutes ses annotations.
use serde_json::{Value, json, value::RawValue};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Instant,
};

#[derive(Clone, PartialEq, Eq)]
struct PdfStoreStamp {
    modified: Option<std::time::SystemTime>,
    size: u64,
    #[cfg(unix)]
    identity: (u64, i64, i64),
}
impl PdfStoreStamp {
    fn of(meta: &fs::Metadata) -> Self {
        Self {
            modified: meta.modified().ok(),
            size: meta.len(),
            #[cfg(unix)]
            identity: {
                use std::os::unix::fs::MetadataExt;
                (meta.ino(), meta.ctime(), meta.ctime_nsec())
            },
        }
    }
    fn read(path: &Path) -> Option<Self> {
        fs::metadata(path).ok().map(|meta| Self::of(&meta))
    }
}
// Un Value par nombre, rectangle, liste et propriété gonfle très vite le JSON
// des grandes bibliothèques. N'en garder en mémoire que les tranches par clé.
const PARSED_LIMIT: u64 = 128 * 1024;
const FILE_LIMIT: u64 = 16 * 1024 * 1024;
const CACHE_BUDGET: u64 = 32 * 1024 * 1024;
const MAX_FILES: usize = 16;

type Index = HashMap<String, Box<RawValue>>;

#[derive(Clone)]
pub(super) enum Snapshot {
    Parsed(Arc<Value>),
    Indexed(Arc<Index>),
}

// La réponse HTTP peut reprendre les annotations validées telles quelles,
// quelle que soit la représentation utilisée par chacun des deux fichiers.
#[derive(serde::Serialize)]
#[serde(untagged)]
pub(super) enum Section<'a> {
    Parsed(&'a Value),
    Raw(&'a RawValue),
}

impl Snapshot {
    pub(super) fn section(&self, rel: &str) -> Option<Section<'_>> {
        match self {
            Self::Parsed(value) => value.get(rel).map(Section::Parsed),
            Self::Indexed(index) => index.get(rel).map(|raw| Section::Raw(raw)),
        }
    }

    fn sections<'a>(&'a self, mut visit: impl FnMut(&'a str, Section<'a>)) {
        match self {
            Self::Parsed(full) => {
                for (rel, value) in full.as_object().into_iter().flatten() {
                    visit(rel, Section::Parsed(value));
                }
            }
            Self::Indexed(index) => {
                for (rel, raw) in index.iter() {
                    visit(rel, Section::Raw(raw));
                }
            }
        }
    }

    /// Seules les clés Zotero sont communes. Un PDF local au même nom
    /// dans un autre projet ne doit jamais remplacer celui de ce projet.
    pub(super) fn library<'a>(&'a self, shared: &'a Self) -> BTreeMap<&'a str, Section<'a>> {
        let mut combined = BTreeMap::new();
        self.sections(|rel, section| {
            combined.insert(rel, section);
        });
        shared.sections(|rel, section| {
            if super::is_zotero_pdf_rel(rel) {
                combined.insert(rel, section);
            }
        });
        combined
    }
}

struct CachedPdfStore {
    stamp: PdfStoreStamp,
    snapshot: Snapshot,
    cost: u64,
    touched: Instant,
}

type Cache = HashMap<PathBuf, CachedPdfStore>;

fn pdf_store_cache() -> &'static Mutex<Cache> {
    static CACHE: std::sync::OnceLock<Mutex<Cache>> = std::sync::OnceLock::new();
    CACHE.get_or_init(Mutex::default)
}

fn lookup(path: &Path) -> Result<(Option<PdfStoreStamp>, Option<Snapshot>), String> {
    let metadata = fs::metadata(path);
    let mut cache = pdf_store_cache().lock().unwrap_or_else(|e| e.into_inner());
    let stamp = match metadata {
        Ok(meta) => PdfStoreStamp::of(&meta),
        Err(error) => {
            cache.remove(path);
            return if error.kind() == std::io::ErrorKind::NotFound {
                Ok((None, None))
            } else {
                Err(format!("{} : {error}", path.display()))
            };
        }
    };
    // Détecter aussi le remplacement atomique par un fichier de même taille.
    if let Some(entry) = cache.get_mut(path).filter(|entry| entry.stamp == stamp) {
        entry.touched = Instant::now();
        return Ok((Some(stamp), Some(entry.snapshot.clone())));
    }
    cache.remove(path);
    Ok((Some(stamp), None))
}

fn remember(path: &Path, stamp: PdfStoreStamp, snapshot: Snapshot) {
    // Budget estimatif, incluant les entrées de table et les petites valeurs.
    let cost = match &snapshot {
        Snapshot::Parsed(_) => stamp.size.saturating_mul(16),
        Snapshot::Indexed(items) => stamp.size.saturating_add(items.len() as u64 * 96),
    };
    // Pas de publication si un autre écrivain a remplacé le fichier en cours de lecture.
    if stamp.size > FILE_LIMIT
        || cost > CACHE_BUDGET
        || PdfStoreStamp::read(path).as_ref() != Some(&stamp)
    {
        return;
    }
    let mut cache = pdf_store_cache().lock().unwrap_or_else(|e| e.into_inner());
    insert_bounded(&mut cache, path, stamp, snapshot, cost);
}

fn insert_bounded(
    cache: &mut Cache,
    path: &Path,
    stamp: PdfStoreStamp,
    snapshot: Snapshot,
    cost: u64,
) {
    cache.insert(
        path.to_owned(),
        CachedPdfStore {
            stamp,
            snapshot,
            cost,
            touched: Instant::now(),
        },
    );
    while cache.len() > MAX_FILES
        || cache.values().map(|item| item.cost).sum::<u64>() > CACHE_BUDGET
    {
        let Some(oldest) = cache
            .iter()
            .min_by_key(|(_, item)| item.touched)
            .map(|(p, _)| p.clone())
        else {
            break;
        };
        cache.remove(&oldest);
    }
}

fn load_full(path: &Path, stamp: PdfStoreStamp) -> Result<Arc<Value>, String> {
    let map = atelier_core::durable::load_object(path).map_err(|e| e.to_string())?;
    let full = Arc::new(Value::Object(map));
    if stamp.size <= PARSED_LIMIT {
        remember(path, stamp, Snapshot::Parsed(full.clone()));
    }
    Ok(full)
}

/// Les écritures et les opérations globales relisent toujours l'objet complet
/// quand seul l'index est en cache. Un fichier illisible ne devient jamais {}.
pub(super) fn read_pdf_store(path: &Path) -> Result<Arc<Value>, String> {
    match lookup(path)? {
        (_, Some(Snapshot::Parsed(full))) => Ok(full),
        (Some(stamp), _) => load_full(path, stamp),
        (None, _) => Ok(Arc::new(json!({}))),
    }
}

/// Le store peut déjà contenir une migration en attente d'écriture. En
/// l'absence de migration, un GET simple se contente de lire un document.
pub(crate) struct PdfStore<'a> {
    path: &'a Path,
    full: Option<Arc<Value>>,
}

impl<'a> PdfStore<'a> {
    pub(crate) fn new(path: &'a Path) -> Self {
        Self { path, full: None }
    }

    pub(super) fn all(&mut self) -> Result<&mut Arc<Value>, String> {
        if let Some(ref mut full) = self.full {
            return Ok(full);
        }
        Ok(self.full.insert(read_pdf_store(self.path)?))
    }

    pub(super) fn edit(&mut self) -> Result<&mut Value, String> {
        let path = self.path;
        let full = self.all()?;
        // Lâcher la référence du cache avant make_mut. Seul un autre lecteur
        // actif doit obliger l'écrivain à copier la totalité du document.
        let mut cache = pdf_store_cache().lock().unwrap_or_else(|e| e.into_inner());
        if matches!(cache.get(path).map(|e| &e.snapshot), Some(Snapshot::Parsed(v)) if Arc::ptr_eq(v, full))
        {
            cache.remove(path);
        }
        drop(cache);
        Ok(Arc::make_mut(full))
    }

    pub(super) fn snapshot(&self) -> Result<Snapshot, String> {
        if let Some(full) = &self.full {
            return Ok(Snapshot::Parsed(full.clone()));
        }
        match lookup(self.path)? {
            (None, _) => Ok(Snapshot::Parsed(Arc::new(json!({})))),
            (_, Some(snapshot)) => Ok(snapshot),
            (Some(stamp), None) if stamp.size <= PARSED_LIMIT => {
                load_full(self.path, stamp).map(Snapshot::Parsed)
            }
            (Some(stamp), None) => {
                let index = atelier_core::durable::load_with(self.path, |bytes| {
                    checked_index(bytes).map_err(|e| format!("JSON invalide : {e}"))
                })
                .map_err(|e| e.to_string())?
                .unwrap_or_default();
                let snapshot = Snapshot::Indexed(Arc::new(index));
                remember(self.path, stamp, snapshot.clone());
                Ok(snapshot)
            }
        }
    }

    pub(crate) fn document(&self, rel: &str) -> Result<Value, String> {
        match self.snapshot()?.section(rel) {
            Some(Section::Parsed(value)) => Ok(value.clone()),
            Some(Section::Raw(raw)) => {
                serde_json::from_str(raw.get()).map_err(|e| format!("JSON invalide : {e}"))
            }
            None => Ok(json!([])),
        }
    }
}

// RawValue vérifie la syntaxe mais accepte notamment un nombre hors limites
// ou un substitut Unicode isolé. Vérifier tout le fichier, même les autres
// documents, avec les mêmes limites que Value, sans construire leur arbre.
fn checked_index(bytes: &[u8]) -> serde_json::Result<Index> {
    use serde::de::{Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
    struct Check;
    impl<'de> Deserialize<'de> for Check {
        fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
            d.deserialize_any(Check)
        }
    }
    impl<'de> Visitor<'de> for Check {
        type Value = Check;
        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("valeur JSON")
        }
        fn visit_unit<E>(self) -> Result<Check, E> {
            Ok(self)
        }
        fn visit_bool<E>(self, _: bool) -> Result<Check, E> {
            Ok(self)
        }
        fn visit_i64<E>(self, _: i64) -> Result<Check, E> {
            Ok(self)
        }
        fn visit_u64<E>(self, _: u64) -> Result<Check, E> {
            Ok(self)
        }
        fn visit_f64<E>(self, _: f64) -> Result<Check, E> {
            Ok(self)
        }
        fn visit_str<E>(self, _: &str) -> Result<Check, E> {
            Ok(self)
        }
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Check, A::Error> {
            while map.next_entry::<Check, Check>()?.is_some() {}
            Ok(self)
        }
        fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Check, A::Error> {
            while seq.next_element::<Check>()?.is_some() {}
            Ok(self)
        }
    }
    serde_json::from_slice::<Check>(bytes)?;
    serde_json::from_slice(bytes)
}

/// Sauvegarde du jour puis écriture durable (`atelier_core::durable::save`),
/// au format de tous les écrivains du store : JSON indenté, saut de ligne final.
pub(super) fn write_pdf_store(path: &Path, store: &Value) -> Result<(), String> {
    let result =
        atelier_core::durable::save_json_pretty(path, store).map_err(|error| error.to_string());
    pdf_store_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(path);
    result
}

#[cfg(test)]
mod pdf_store_cache_tests {
    use super::*;
    use atelier_core::atomic_write;

    #[test]
    fn a_large_library_only_caches_the_index_even_after_a_full_read_and_releases_it_on_removal() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pdf_annots.json");
        let other = json!([{"id":"1","note":"x".repeat(PARSED_LIMIT as usize)}]);
        let mut store = json!({
            "α.pdf":[{"id":1,"ok":true,"at":null,"rect":[1.23,-2,3]}],
            "tex-comments:doc.tex":other
        });
        atomic_write(&path, &serde_json::to_vec(&store).unwrap()).unwrap();
        let view = PdfStore::new(&path);
        assert_eq!(view.document("α.pdf").unwrap(), store["α.pdf"]);
        assert_eq!(view.document("absent").unwrap(), json!([]));
        let index = {
            let cache = pdf_store_cache().lock().unwrap();
            let Snapshot::Indexed(index) = &cache[&path].snapshot else {
                panic!("arbre complet en cache")
            };
            Arc::downgrade(index)
        };
        let snapshot = read_pdf_store(&path).unwrap();
        assert_eq!(*snapshot, store);
        let weak = Arc::downgrade(&snapshot);
        drop(snapshot);
        assert!(weak.upgrade().is_none());
        assert!(index.upgrade().is_some());
        store["α.pdf"][0]["id"] = json!(2);
        atomic_write(&path, &serde_json::to_vec(&store).unwrap()).unwrap();
        assert_eq!(view.document("α.pdf").unwrap(), store["α.pdf"]);
        assert!(index.upgrade().is_none());
        fs::remove_file(&path).unwrap();
        assert_eq!(view.document("α.pdf").unwrap(), json!([]));
        assert!(!pdf_store_cache().lock().unwrap().contains_key(&path));
    }

    #[test]
    fn an_edit_keeps_other_documents_and_does_not_change_an_active_reader() {
        for n in [12, PARSED_LIMIT as usize + 1] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("pdf_annots.json");
            let store = json!({"a":[1],"b":[{"note":"x".repeat(n)}]});
            write_pdf_store(&path, &store).unwrap();
            let mut view = PdfStore::new(&path);
            assert_eq!(view.document("a").unwrap(), json!([1]));
            let reader = read_pdf_store(&path).unwrap();
            view.edit().unwrap()["a"] = json!([2]);
            assert_eq!(view.document("a").unwrap(), json!([2]));
            assert_eq!(reader["a"], json!([1]));
            assert_eq!(PdfStore::new(&path).document("a").unwrap(), json!([1]));
            write_pdf_store(&path, view.all().unwrap()).unwrap();
            assert_eq!(PdfStore::new(&path).document("a").unwrap(), json!([2]));
            assert_eq!(PdfStore::new(&path).document("b").unwrap(), store["b"]);
        }
    }

    #[test]
    fn invalid_unrequested_values_also_fail_a_single_document_read() {
        for (case, raw) in atelier_core::durable::UNREADABLE_SAMPLES
            .into_iter()
            .chain([
                ("Unicode", r#"{"ok":[1],"other":"\ud800"}"#),
                ("nombre", r#"{"ok":[1],"other":1e900}"#),
                ("racine", r#"[{"ok":[1]}]"#),
            ])
        {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("pdf_annots.json");
            let body = format!("{raw}{}", " ".repeat(PARSED_LIMIT as usize + 1));
            fs::write(&path, &body).unwrap();
            let error = PdfStore::new(&path).document("ok").unwrap_err();
            assert!(
                error.contains("illisible") && error.contains(".corrupt-"),
                "{case}: {error}"
            );
            assert!(!pdf_store_cache().lock().unwrap().contains_key(&path));
            assert_eq!(fs::read_to_string(&path).unwrap(), body);
        }
    }

    #[test]
    fn the_budget_drops_the_coldest_store_without_flushing_the_hot_one() {
        let dir = tempfile::tempdir().unwrap();
        let stamp = PdfStoreStamp::read(dir.path()).unwrap();
        let mut cache = Cache::new();
        let blank = Snapshot::Parsed(Arc::new(json!({})));
        for i in 0..=MAX_FILES {
            insert_bounded(
                &mut cache,
                Path::new(&i.to_string()),
                stamp.clone(),
                blank.clone(),
                1,
            );
            if i == 0 {
                cache.get_mut(Path::new("0")).unwrap().touched -= std::time::Duration::from_secs(1);
            }
        }
        assert_eq!(cache.len(), MAX_FILES);
        assert!(!cache.contains_key(Path::new("0")));
        for item in cache.values_mut() {
            item.touched -= std::time::Duration::from_secs(1);
        }
        insert_bounded(&mut cache, Path::new("hot"), stamp, blank, CACHE_BUDGET - 1);
        assert_eq!(cache.len(), 2);
        assert!(cache.contains_key(Path::new("hot")));
    }

    #[test]
    fn cached_reads_share_a_value_and_external_atomic_updates_invalidate_it() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("pdf_annots.json");
        write_pdf_store(&path, &json!({"a.pdf":[{"id":"old"}]})).unwrap();
        let first = read_pdf_store(&path).unwrap();
        let warm = read_pdf_store(&path).unwrap();
        assert!(std::sync::Arc::ptr_eq(&first, &warm));
        atomic_write(&path, br#"{"a.pdf":[{"id":"new"}]}"#).unwrap();
        let external = read_pdf_store(&path).unwrap();
        assert_eq!(external["a.pdf"][0]["id"], "new");
        assert!(!std::sync::Arc::ptr_eq(&first, &external));
        write_pdf_store(&path, &json!({"a.pdf":[]})).unwrap();
        assert_eq!(read_pdf_store(&path).unwrap()["a.pdf"], json!([]));
        // Readers holding the old snapshot remain immutable across writes.
        assert_eq!(first["a.pdf"][0]["id"], "old");
    }

    #[test]
    fn cached_project_stores_never_mix_same_relative_pdf_names() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let a = a.path().join("pdf_annots.json");
        let b = b.path().join("pdf_annots.json");
        write_pdf_store(&a, &json!({"same.pdf":[{"id":"a"}]})).unwrap();
        write_pdf_store(&b, &json!({"same.pdf":[{"id":"b"}]})).unwrap();
        assert_eq!(read_pdf_store(&a).unwrap()["same.pdf"][0]["id"], "a");
        assert_eq!(read_pdf_store(&b).unwrap()["same.pdf"][0]["id"], "b");
    }

    #[test]
    fn an_unreadable_store_is_an_error_that_is_never_cached() {
        for (case, raw) in atelier_core::durable::UNREADABLE_SAMPLES {
            let root = tempfile::tempdir().unwrap();
            let path = root.path().join("pdf_annots.json");
            fs::write(&path, raw).unwrap();
            let error = read_pdf_store(&path).unwrap_err();
            assert!(
                error.contains("illisible") && error.contains(".corrupt-"),
                "{case}: {error}"
            );
            // l'échec n'est pas en cache : une fois réparé, le fichier est relu
            assert!(
                pdf_store_cache().lock().unwrap().get(&path).is_none(),
                "{case}"
            );
            fs::write(&path, r#"{"a":[]}"#).unwrap();
            assert_eq!(read_pdf_store(&path).unwrap()["a"], json!([]), "{case}");
        }
    }
}
