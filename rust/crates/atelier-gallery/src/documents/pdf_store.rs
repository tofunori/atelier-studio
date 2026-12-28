//! Stockage des annotations PDF, Zotero, LaTeX et Markdown.
//! Lectures et sauvegardes ciblées manipulent les sections d'un document.
//! Seule une migration peut avoir à modifier plusieurs sections à la fois.
use serde_json::{Value, json, value::RawValue};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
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
const FILE_LIMIT: u64 = 16 * 1024 * 1024;
const CACHE_BUDGET: u64 = 32 * 1024 * 1024;
const MAX_FILES: usize = 16;

type Index = HashMap<String, Box<RawValue>>;

/// Les GET et les sauvegardes empruntent les sections du dernier index valide.
/// Les seules valeurs décodées et modifiées sont celles de cette opération,
/// y compris si la première sauvegarde doit aussi importer un ancien projet.
#[derive(Debug)]
pub(crate) struct PdfStore {
    path: PathBuf,
    index: Arc<Index>,
    pending: Index,
}

struct CachedPdfStore {
    stamp: PdfStoreStamp,
    snapshot: Arc<Index>,
    cost: u64,
    touched: Instant,
}

type Cache = HashMap<PathBuf, CachedPdfStore>;

fn pdf_store_cache() -> &'static Mutex<Cache> {
    static CACHE: std::sync::OnceLock<Mutex<Cache>> = std::sync::OnceLock::new();
    CACHE.get_or_init(Mutex::default)
}

fn lookup(path: &Path) -> Result<(Option<PdfStoreStamp>, Option<Arc<Index>>), String> {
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

fn remember(path: &Path, stamp: PdfStoreStamp, snapshot: Arc<Index>) {
    // Budget estimatif, incluant les entrées de table et les petites valeurs.
    let cost = stamp.size.saturating_add(snapshot.len() as u64 * 96);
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
    snapshot: Arc<Index>,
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

fn read_index(path: &Path) -> Result<Arc<Index>, String> {
    let stamp = match lookup(path)? {
        (_, Some(snapshot)) => return Ok(snapshot),
        (None, _) => return Ok(Arc::default()),
        (Some(stamp), _) => stamp,
    };
    let index = atelier_core::durable::load_with(path, |bytes| {
        checked_index(bytes).map_err(|e| format!("JSON invalide : {e}"))
    })
    .map_err(|e| e.to_string())?
    .unwrap_or_default();
    let snapshot = Arc::new(index);
    remember(path, stamp, snapshot.clone());
    Ok(snapshot)
}

impl PdfStore {
    pub(crate) fn read(path: &Path) -> Result<Self, String> {
        Ok(Self {
            path: path.to_owned(),
            index: read_index(path)?,
            pending: Index::new(),
        })
    }

    pub(super) fn section(&self, rel: &str) -> Option<&RawValue> {
        self.pending
            .get(rel)
            .or_else(|| self.index.get(rel))
            .map(Box::as_ref)
    }

    pub(crate) fn document(&self, rel: &str) -> Result<Value, String> {
        match self.section(rel) {
            Some(raw) => {
                serde_json::from_str(raw.get()).map_err(|e| format!("JSON invalide : {e}"))
            }
            None => Ok(json!([])),
        }
    }

    pub(super) fn put(&mut self, key: &str, value: &impl serde::Serialize) -> Result<(), String> {
        let raw = serde_json::value::to_raw_value(value).map_err(|e| e.to_string())?;
        self.pending.insert(key.to_owned(), raw);
        Ok(())
    }

    fn sections(&self) -> impl Iterator<Item = (&str, &RawValue)> {
        // Ne jamais confier au collecteur le choix entre deux versions.
        self.index
            .iter()
            .filter(|(key, _)| !self.pending.contains_key(*key))
            .chain(&self.pending)
            .map(|(key, raw)| (key.as_str(), raw.as_ref()))
    }

    pub(super) fn entries(&self) -> BTreeMap<&str, &RawValue> {
        self.sections().collect()
    }

    /// Seules les clés Zotero sont communes. Un PDF local au même nom
    /// dans un autre projet ne doit jamais remplacer celui de ce projet.
    pub(super) fn library<'a>(&'a self, shared: &'a Self) -> BTreeMap<&'a str, &'a RawValue> {
        let mut combined = self.entries();
        combined.extend(
            shared
                .sections()
                .filter(|(rel, _)| super::is_zotero_pdf_rel(rel)),
        );
        combined
    }

    /// Une migration ne décode qu'un article à la fois. Les autres PDF, les
    /// notes de relecture et les articles sans modification restent intacts.
    pub(super) fn import_legacy(&mut self, legacy: &Self) -> Result<(), String> {
        for (rel, raw) in legacy
            .index
            .iter()
            .filter(|(rel, _)| super::is_zotero_pdf_rel(rel))
        {
            let Value::Array(old) = legacy.document(rel)? else {
                continue;
            };
            if old.is_empty() {
                continue;
            }
            let mut current = match self.document(rel)? {
                Value::Array(list) => list,
                _ => Vec::new(),
            };
            let count = old.len();
            let empty = current.is_empty();
            if super::merge_legacy_zotero_entries(&mut current, old) {
                if empty && current.len() == count {
                    self.pending.insert(rel.clone(), raw.clone());
                } else {
                    self.put(rel, &current)?;
                }
            }
        }
        Ok(())
    }

    /// Les tours de relecture permettent de reconnaître les notes retirées par
    /// leur auteur. Une sauvegarde sans note de relecteur n'en a pas besoin.
    fn merge_context(&self, rel: &str, body: &Value, stored: Value) -> Result<Value, String> {
        let mut context = serde_json::Map::new();
        context.insert(rel.to_owned(), stored);
        if body
            .get("annots")
            .and_then(Value::as_array)
            .is_some_and(|notes| notes.iter().any(crate::feedback::is_reviewer))
        {
            for key in self
                .index
                .keys()
                .filter(|key| key.starts_with(crate::feedback::ROUNDS))
            {
                context.insert(key.to_owned(), self.document(key)?);
            }
        }
        Ok(Value::Object(context))
    }

    fn backup(&self) -> Result<(), String> {
        let mut name = self.path.as_os_str().to_owned();
        name.push(".bak");
        let bytes = serde_json::to_vec(&self.entries()).map_err(|e| e.to_string())?;
        atelier_core::atomic_write(Path::new(&name), &bytes).map_err(|e| e.to_string())
    }

    /// Le dernier paquet peut ne contenir que les notes encore à écrire.
    /// L'éditeur LaTeX peut aussi cibler une note lue dans le PDF et
    /// conditionner sa retouche ou son retrait à cette version précise.
    /// Refuser les listes ambiguës avant de retirer quoi que ce soit.
    fn partial(&mut self, rel: &str, body: &Value) -> Result<(), String> {
        use super::pdf_writes::INVALID_PATCH;
        let ids = super::annotation_ids(&body["known"], "known")?;
        let notes = body["annots"].as_array().ok_or(INVALID_PATCH)?;
        if let Some(expected) = body.get("expectedAnnotation") {
            let id = super::annotation_id(expected).ok_or(INVALID_PATCH)?;
            if id.is_empty() || ids.len() != 1 || !ids.contains(id.as_str()) {
                return Err(INVALID_PATCH.into());
            }
        }
        if body.get("removeIds").is_some()
            || body["known"]
                .as_array()
                .is_none_or(|keys| keys.len() != ids.len())
        {
            return Err(INVALID_PATCH.into());
        }
        let mut sent = HashSet::new();
        for note in notes {
            let id = super::annotation_id(note).ok_or(INVALID_PATCH)?;
            if !ids.contains(id.as_str()) || !sent.insert(id) {
                return Err(INVALID_PATCH.into());
            }
        }
        let mut insert_before = HashMap::new();
        if let Some(anchors) = body["pdfWriter"].get("insertBefore") {
            for (id, next) in anchors.as_object().ok_or(INVALID_PATCH)? {
                let next = next.as_str().ok_or(INVALID_PATCH)?;
                if !sent.contains(id) || id == next {
                    return Err(INVALID_PATCH.into());
                }
                insert_before.insert(id.as_str(), next);
            }
        }
        self.update_ids(rel, ids, Some(body), insert_before)
    }

    /// Commun aux suppressions ciblées et au paquet de départ. Une note
    /// absente du paquet conserve sa place et ses octets (coordonnées,
    /// extensions inconnues, etc.). Seules les notes visées par une fusion
    /// passent par la réconciliation des réponses et des relectures.
    fn update_ids(
        &mut self,
        rel: &str,
        ids: HashSet<&str>,
        patch: Option<&Value>,
        insert_before: HashMap<&str, &str>,
    ) -> Result<(), String> {
        #[derive(serde::Serialize)]
        #[serde(untagged)]
        enum Slot<'a> {
            Stored(&'a RawValue),
            Edited(Value),
        }
        if ids.is_empty() && patch.is_some() {
            return Ok(());
        }
        let raw = self.section(rel).map_or("[]", RawValue::get);
        let notes: Vec<&RawValue> = serde_json::from_str(raw).map_err(|e| e.to_string())?;
        let neighbours: HashSet<_> = insert_before.values().copied().collect();
        let mut positions = HashMap::new();
        let mut targeted = Vec::new();
        let mut kept = Vec::with_capacity(notes.len());
        for note in &notes {
            let id = stored_id(note)?;
            if let Some(id) = id.as_ref().filter(|id| ids.contains(id.as_str())) {
                if patch.is_some() {
                    if positions.insert(id.clone(), kept.len()).is_some() {
                        return Err(super::pdf_writes::INVALID_PATCH.into());
                    }
                    targeted.push(serde_json::from_str(note.get()).map_err(|e| e.to_string())?);
                }
                kept.push(None);
            } else {
                if let Some(id) = id.filter(|id| neighbours.contains(id.as_str())) {
                    positions.entry(id).or_insert(kept.len());
                }
                kept.push(Some(Slot::Stored(note)));
            }
        }
        if let Some(body) = patch {
            // Comparer sous le verrou du fichier, après lecture et avant
            // toute modification. L'accusé d'un premier POST peut s'être
            // perdu. Si le résultat est déjà présent, ne rien réécrire.
            if let Some(expected) = body.get("expectedAnnotation") {
                let current = targeted.first();
                let requested = body["annots"].get(0);
                if match (current, requested) {
                    (None, None) => true,
                    (Some(old), Some(next)) => same_annotation(old, next),
                    _ => false,
                } {
                    return Ok(());
                }
                if current.is_none_or(|old| !same_annotation(old, expected)) {
                    return Err(super::pdf_writes::CONFLICT.into());
                }
            }
            let context = self.merge_context(rel, body, Value::Array(targeted))?;
            let Value::Array(updated) = super::updated_annotations(&context, rel, body)? else {
                return Err(super::pdf_writes::INVALID_PATCH.into());
            };
            let mut added = Vec::new();
            for note in updated {
                let id = super::annotation_id(&note).ok_or(super::pdf_writes::INVALID_PATCH)?;
                let slot = Some(Slot::Edited(note));
                if let Some(&at) = positions.get(&id) {
                    kept[at] = slot;
                } else if insert_before.is_empty() {
                    kept.push(slot);
                } else {
                    added.push((id, slot));
                }
            }
            if !added.is_empty() {
                // Annuler un retrait peut rétablir plusieurs notes voisines.
                // En remontant la liste on connaît déjà la place de la suivante.
                // Une voisine disparue ne revient pas, la note va alors à la fin.
                let mut ordered = Vec::with_capacity(kept.len() + added.len());
                let mut at = HashMap::new();
                for (id, slot) in added.into_iter().rev() {
                    let index = insert_before
                        .get(id.as_str())
                        .and_then(|next| positions.get(*next))
                        .copied()
                        .unwrap_or(kept.len());
                    positions.insert(id, index);
                    at.entry(index).or_insert_with(Vec::new).push(slot);
                }
                for (index, slot) in kept.into_iter().enumerate() {
                    if let Some(group) = at.remove(&index) {
                        ordered.extend(group.into_iter().rev());
                    }
                    ordered.push(slot);
                }
                if let Some(group) = at.remove(&notes.len()) {
                    ordered.extend(group.into_iter().rev());
                }
                kept = ordered;
            }
        }
        kept.retain(Option::is_some);
        if kept.is_empty() && !notes.is_empty() {
            self.backup()?;
        }
        let replacement = serde_json::value::to_raw_value(&kept).map_err(|e| e.to_string())?;
        self.pending.insert(rel.to_owned(), replacement);
        Ok(())
    }

    /// L'effacement total conserve aussi l'état d'avant la modification.
    pub(super) fn update_document(&mut self, rel: &str, body: &Value) -> Result<(), String> {
        if body.get("expectedAnnotation").is_some() || body["pdfWriter"]["partial"] == true {
            return self.partial(rel, body);
        }
        if let Some(ids) = body.get("removeIds") {
            return self.update_ids(
                rel,
                super::annotation_ids(ids, "removeIds")?,
                None,
                HashMap::new(),
            );
        }
        let context = self.merge_context(rel, body, self.document(rel)?)?;
        let updated = super::updated_annotations(&context, rel, body)?;
        let list = updated
            .as_array()
            .ok_or_else(|| "annots must be an array".to_string())?;
        if list.is_empty() && context[rel].as_array().is_some_and(|v| !v.is_empty()) {
            self.backup()?;
        }
        self.put(rel, &updated)
    }

    /// Sous verrou inter-processus. Le premier enregistrement peut suivre
    /// une importation sur le même instantané, sans redécoder le fichier.
    pub(super) fn commit(&self) -> Result<(), String> {
        if self.pending.is_empty() {
            return Ok(());
        }
        write_pdf_store(&self.path, &self.entries())
    }
}

/// Les nombres entiers (coordonnées comprises) peuvent perdre le suffixe
/// « .0 » lors du passage par JSON.stringify. Ne jamais convertir un grand
/// identifiant entier en flottant pour décider d'un écrasement.
fn same_annotation(stored: &Value, sent: &Value) -> bool {
    match (stored, sent) {
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(k, v)| b.get(k).is_some_and(|w| same_annotation(v, w)))
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(v, w)| same_annotation(v, w))
        }
        (Value::Number(a), Value::Number(b)) if a.is_f64() != b.is_f64() => a
            .as_f64()
            .is_some_and(|v| v.abs() < 9_007_199_254_740_992.0 && Some(v) == b.as_f64()),
        _ => stored == sent,
    }
}

/// Ne pas allouer le texte ou les coordonnées pour chercher un identifiant.
/// Une ancienne note atypique doit rester lisible comme avec Value.
fn stored_id(note: &RawValue) -> Result<Option<String>, String> {
    if !note.get().starts_with('{') {
        return Ok(None);
    }
    #[derive(serde::Deserialize)]
    struct Identity {
        id: Option<Value>,
    }
    match serde_json::from_str::<Identity>(note.get()) {
        Ok(item) => Ok(item.id.as_ref().and_then(super::annotation_key)),
        Err(_) => serde_json::from_str(note.get())
            .map(|value| super::annotation_id(&value))
            .map_err(|e| e.to_string()),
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
fn write_pdf_store(path: &Path, store: &impl serde::Serialize) -> Result<(), String> {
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
    fn targeted_writes_preserve_other_sections_verbatim_and_back_up_the_preimage() {
        // La lecture en f64 puis réécriture produirait 0.4330000000000001.
        let exact = r#"[{"id":1,"rects":[[0.43300000000000005, 0.2, 0.1, 0.3]],"extra":"\u00e9"}]"#;
        for n in [10, 128 * 1024 + 1] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("pdf_annots.json");
            let body = format!(
                r#"{{"a.pdf":[{{"id":"a"}}],"b.pdf":{exact},"other":"{}"}}"#,
                "x".repeat(n)
            );
            fs::write(&path, &body).unwrap();
            let mut view = PdfStore::read(&path).unwrap();
            assert_eq!(view.document("a.pdf").unwrap(), json!([{"id":"a"}]));
            view.update_document("a.pdf", &json!({"annots":[{"id":"a","memo":"nouveau"}]}))
                .unwrap();
            view.commit().unwrap();
            let mut view = PdfStore::read(&path).unwrap();
            let edited = fs::read_to_string(&path).unwrap();
            assert!(edited.contains(exact));
            view.update_document("a.pdf", &json!({"removeIds":["a"]}))
                .unwrap();
            view.commit().unwrap();
            assert_eq!(
                PdfStore::read(&path).unwrap().document("a.pdf").unwrap(),
                json!([])
            );
            let backup = fs::read_to_string(dir.path().join("pdf_annots.json.bak")).unwrap();
            assert!(backup.contains(exact));
            assert_eq!(
                serde_json::from_str::<Value>(&backup).unwrap(),
                serde_json::from_str::<Value>(&edited).unwrap()
            );
            assert!(fs::read_to_string(&path).unwrap().contains(exact));
        }
    }

    #[test]
    fn deleting_a_note_keeps_the_other_rectangles_and_extensions_verbatim() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pdf_annots.json");
        let kept = r#"{"id":"a","x":0.43300000000000005, "future":"\u00e9"}"#;
        fs::write(&path, format!(r#"{{"a.pdf":[{kept},{{"id":2}}]}}"#)).unwrap();
        let mut store = PdfStore::read(&path).unwrap();
        store
            .update_document("a.pdf", &json!({"removeIds":["2"]}))
            .unwrap();
        store.commit().unwrap();
        let next = PdfStore::read(&path).unwrap();
        assert_eq!(next.section("a.pdf").unwrap().get(), format!("[{kept}]"));
    }

    #[test]
    fn conditional_notes_tolerate_json_decimals_without_rounding_integer_ids() {
        assert!(same_annotation(
            &json!([{"x":1.0,"y":-0.0}]),
            &json!([{"y":0,"x":1}])
        ));
        assert!(!same_annotation(&json!({"x":null}), &json!({})));
        assert!(!same_annotation(&json!([0.25, 0.5]), &json!([0.25, 0.51])));
        let large = json!({"id":9_007_199_254_740_993_u64});
        assert!(!same_annotation(
            &large,
            &json!({"id":9_007_199_254_740_992.0})
        ));
        assert!(!same_annotation(
            &large,
            &json!({"id":9_007_199_254_740_992_u64})
        ));
    }

    #[test]
    fn a_conditional_edit_preserves_the_note_order_and_rejects_a_stale_copy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pdf_annots.json");
        let other = r#"{"id":"voisine","x":0.43300000000000005, "future":"\u00e9"}"#;
        let raw = format!(r#"{{"a.pdf":[{other},{{"id":2,"rects":[[0.0,1.0]],"memo":"avant"}}]}}"#);
        fs::write(&path, &raw).unwrap();
        // JSON.stringify écrit « 1 » pour « 1.0 ».
        let earlier = json!({"id":2,"rects":[[0,1]],"memo":"avant"});
        let later = json!({"id":2,"rects":[[0,1]],"memo":"après"});
        let change = json!({"expectedAnnotation":earlier,"known":["2"],"annots":[later]});
        let apply = |body: &Value| {
            let mut view = PdfStore::read(&path)?;
            view.update_document("a.pdf", body)?;
            view.commit()
        };
        for bad in [
            json!({"expectedAnnotation":null}),
            json!({"expectedAnnotation":{"id":3}}),
            json!({"known":[]}),
            json!({"known":["2","voisine"]}),
            json!({"annots":[{"id":"voisine"}]}),
            json!({"removeIds":["voisine"]}),
        ] {
            let mut invalid = change.clone();
            invalid
                .as_object_mut()
                .unwrap()
                .extend(bad.as_object().unwrap().clone());
            assert!(apply(&invalid).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), raw);
        }
        apply(&change).unwrap();
        let saved = fs::read_to_string(&path).unwrap();
        assert!(saved.contains(other));
        assert_eq!(
            PdfStore::read(&path).unwrap().document("a.pdf").unwrap()[1],
            later
        );
        // L'accusé peut se perdre. Acquitter une répétition sans réécrire.
        apply(&change).unwrap();
        let mut stale = change.clone();
        stale["annots"][0]["memo"] = json!("concurrent");
        assert!(apply(&stale).is_err());
        stale["annots"] = json!([]);
        assert!(apply(&stale).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), saved);
        stale["expectedAnnotation"] = later;
        apply(&stale).unwrap();
        apply(&stale).unwrap();
        assert!(apply(&change).is_err());
        let saved = fs::read_to_string(&path).unwrap();
        assert!(saved.contains(other));
        assert_eq!(
            PdfStore::read(&path)
                .unwrap()
                .document("a.pdf")
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn a_partial_save_keeps_the_order_unknown_bytes_and_concurrent_replies() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pdf_annots.json");
        let other = r#"{"id":"voisine","x":0.43300000000000005, "future":"\u00e9"}"#;
        let raw = format!(
            r#"{{"a.pdf":[{other},{{"id":2,"memo":"avant","thread":[{{"id":"r"}}]}},{{"id":"x"}},["x"],{{"id":"last"}}]}}"#
        );
        fs::write(&path, &raw).unwrap();
        let mut store = PdfStore::read(&path).unwrap();
        let mut change = json!({
            "pdfWriter":{"reader":"moi","sequence":3,"partial":true},
            "known":["2","x","new"],"annots":[{"id":"new"},{"id":"2","memo":"après"}]
        });
        for bad in [
            json!({"known":["2"]}),
            json!({"known":["2","2","new"]}),
            json!({"annots":[{"id":2},{"id":"2"}]}),
            json!({"annots":[{}]}),
            json!({"annots":null}),
            json!({"removeIds":["voisine"]}),
        ] {
            let mut mixed = change.clone();
            mixed
                .as_object_mut()
                .unwrap()
                .extend(bad.as_object().unwrap().clone());
            assert!(store.update_document("a.pdf", &mixed).is_err());
            assert!(store.pending.is_empty());
        }
        store.update_document("a.pdf", &change).unwrap();
        store.commit().unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains(other));
        let mut view = PdfStore::read(&path).unwrap();
        let before = view.document("a.pdf").unwrap();
        assert_eq!(before[0]["id"], "voisine");
        assert_eq!(
            before[1],
            json!({"id":"2","memo":"après","thread":[{"id":"r"}]})
        );
        assert_eq!(before[2], json!(["x"]));
        assert_eq!(before[3]["id"], "last");
        assert_eq!(before[4]["id"], "new");
        assert_eq!(before.as_array().unwrap().len(), 5);
        change["annots"] = json!([]);
        change["known"] = json!([]);
        view.update_document("a.pdf", &change).unwrap();
        assert!(view.pending.is_empty());
    }

    #[test]
    fn restoring_annotations_keeps_neighbours_and_concurrent_writes_in_place() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pdf_annots.json");
        let neighbour = r#"{"id":"b", "future":0.43300000000000005}"#;
        fs::write(
            &path,
            format!(r#"{{"a.pdf":[{{"id":"tiers"}},{neighbour},{{"id":"z"}}]}}"#),
        )
        .unwrap();
        let mut store = PdfStore::read(&path).unwrap();
        let change = json!({
            "pdfWriter":{"reader":"moi","sequence":3,"partial":true,
                "insertBefore":{"a":"2","2":"b","z":"tiers","d":"supprimée"}},
            "known":["a","2","z","d"],"annots":[{"id":"a"},{"id":2},{"id":"z","memo":"suite"},{"id":"d"}]
        });
        for bad in [
            json!(["a", "b"]),
            json!({"autre":"b"}),
            json!({"a":null}),
            json!({"a":"a"}),
        ] {
            let mut invalid = change.clone();
            invalid["pdfWriter"]["insertBefore"] = bad;
            assert!(store.update_document("a.pdf", &invalid).is_err());
            assert!(store.pending.is_empty());
        }
        store.update_document("a.pdf", &change).unwrap();
        store.commit().unwrap();
        // La réponse s'est perdue. Même avec une seconde livraison, z reste
        // à sa place et la voisine n'est jamais décodée puis réécrite.
        let mut store = PdfStore::read(&path).unwrap();
        store.update_document("a.pdf", &change).unwrap();
        store.commit().unwrap();
        assert!(fs::read_to_string(&path).unwrap().contains(neighbour));
        let notes = PdfStore::read(&path).unwrap().document("a.pdf").unwrap();
        let order: Vec<_> = notes
            .as_array()
            .unwrap()
            .iter()
            .filter_map(super::super::annotation_id)
            .collect();
        assert_eq!(order, ["tiers", "a", "2", "b", "z", "d"]);
        assert_eq!(notes[4]["memo"], "suite");
    }

    #[test]
    fn a_partial_save_cannot_reopen_or_erase_a_reviewers_decision() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pdf_annots.json");
        let rel = "a.pdf";
        let store = json!({
            rel:[{"id":"ici","by":"reviewer","review":{"rev":"r1","state":"done","stateAt":13}}],
            "tex-review:racine.tex":[{"rev":"r1"}]
        });
        write_pdf_store(&path, &store).unwrap();
        let mut view = PdfStore::read(&path).unwrap();
        let mut body = json!({
            "pdfWriter":{"reader":"moi","sequence":3,"partial":true},
            "known":["ici","retirée"],"annots":[
                {"id":"ici","by":"reviewer","review":{"rev":"r1","state":"todo","stateAt":3}},
                {"id":"retirée","by":"reviewer","review":{"rev":"r1"}}
            ]
        });
        view.update_document(rel, &body).unwrap();
        assert_eq!(view.document(rel).unwrap().as_array().unwrap().len(), 1);
        body["annots"] = json!([]);
        view.update_document(rel, &body).unwrap();
        assert_eq!(view.document(rel).unwrap()[0]["review"]["state"], "done");
    }

    #[test]
    fn an_indexed_write_keeps_the_reviewers_latest_round_and_rejects_bad_lists() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pdf_annots.json");
        let rel = "tex-comments:chapitre.tex";
        let round = "tex-review:racine.tex";
        let store = json!({
            rel:[{"id":"ici","by":"reviewer","review":{"rev":"r1","state":"done","stateAt":13}}],
            round:[{"rev":"r1"}],
            "image.pdf":[{"text":"x".repeat(128 * 1024+1)}]
        });
        write_pdf_store(&path, &store).unwrap();
        let mut view = PdfStore::read(&path).unwrap();
        let before = fs::read(&path).unwrap();
        for body in [
            json!({"annots":{}}),
            json!({"known":[1]}),
            json!({"removeIds":[2]}),
        ] {
            assert!(view.update_document(rel, &body).is_err());
            assert_eq!(fs::read(&path).unwrap(), before);
        }
        let body = json!({"annots":[
            {"id":"ici","by":"reviewer","review":{"rev":"r1","state":"todo","stateAt":3}},
            {"id":"retirée","by":"reviewer","review":{"rev":"r1"}}
        ],"known":["ici","retirée"]});
        view.update_document(rel, &body).unwrap();
        view.commit().unwrap();
        let view = PdfStore::read(&path).unwrap();
        let notes = view.document(rel).unwrap();
        assert_eq!(notes.as_array().unwrap().len(), 1);
        assert_eq!(notes[0]["review"]["state"], "done");
        assert_eq!(view.document(round).unwrap(), store[round]);
    }

    #[test]
    fn a_large_library_only_caches_the_index_even_after_a_full_read_and_releases_it_on_removal() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pdf_annots.json");
        let other = json!([{"id":"1","note":"x".repeat(128 * 1024)}]);
        let mut store = json!({
            "α.pdf":[{"id":1,"ok":true,"at":null,"rect":[1.23,-2,3]}],
            "tex-comments:doc.tex":other
        });
        atomic_write(&path, &serde_json::to_vec(&store).unwrap()).unwrap();
        let view = PdfStore::read(&path).unwrap();
        assert_eq!(view.document("α.pdf").unwrap(), store["α.pdf"]);
        assert_eq!(view.document("absent").unwrap(), json!([]));
        let index = Arc::downgrade(&view.index);
        let all = serde_json::to_vec(&view.entries()).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&all).unwrap(), store);
        drop(view);
        assert!(index.upgrade().is_some());
        store["α.pdf"][0]["id"] = json!(2);
        atomic_write(&path, &serde_json::to_vec(&store).unwrap()).unwrap();
        assert_eq!(
            PdfStore::read(&path).unwrap().document("α.pdf").unwrap(),
            store["α.pdf"]
        );
        assert!(index.upgrade().is_none());
        fs::remove_file(&path).unwrap();
        assert_eq!(
            PdfStore::read(&path).unwrap().document("α.pdf").unwrap(),
            json!([])
        );
        assert!(!pdf_store_cache().lock().unwrap().contains_key(&path));
    }

    #[test]
    fn an_edit_keeps_other_documents_and_does_not_change_an_active_reader() {
        for n in [12, 128 * 1024 + 1] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("pdf_annots.json");
            let store = json!({"a":[1],"b":[{"note":"x".repeat(n)}]});
            write_pdf_store(&path, &store).unwrap();
            let mut view = PdfStore::read(&path).unwrap();
            let reader = PdfStore::read(&path).unwrap();
            view.put("a", &json!([2])).unwrap();
            assert_eq!(view.document("a").unwrap(), json!([2]));
            assert_eq!(reader.document("a").unwrap(), json!([1]));
            assert_eq!(
                PdfStore::read(&path).unwrap().document("a").unwrap(),
                json!([1])
            );
            view.commit().unwrap();
            assert_eq!(
                PdfStore::read(&path).unwrap().document("a").unwrap(),
                json!([2])
            );
            assert_eq!(
                PdfStore::read(&path).unwrap().document("b").unwrap(),
                store["b"]
            );
            assert_eq!(reader.document("a").unwrap(), json!([1]));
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
            let body = format!("{raw}{}", " ".repeat(128 * 1024 + 1));
            fs::write(&path, &body).unwrap();
            let error = PdfStore::read(&path).unwrap_err();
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
        let blank = Arc::new(Index::new());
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
        let first = PdfStore::read(&path).unwrap();
        let warm = PdfStore::read(&path).unwrap();
        assert!(std::sync::Arc::ptr_eq(&first.index, &warm.index));
        atomic_write(&path, br#"{"a.pdf":[{"id":"new"}]}"#).unwrap();
        let external = PdfStore::read(&path).unwrap();
        assert_eq!(external.document("a.pdf").unwrap()[0]["id"], "new");
        assert!(!std::sync::Arc::ptr_eq(&first.index, &external.index));
        write_pdf_store(&path, &json!({"a.pdf":[]})).unwrap();
        assert_eq!(
            PdfStore::read(&path).unwrap().document("a.pdf").unwrap(),
            json!([])
        );
        // Readers holding the old snapshot remain immutable across writes.
        assert_eq!(first.document("a.pdf").unwrap()[0]["id"], "old");
    }

    #[test]
    fn cached_project_stores_never_mix_same_relative_pdf_names() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let a = a.path().join("pdf_annots.json");
        let b = b.path().join("pdf_annots.json");
        write_pdf_store(&a, &json!({"same.pdf":[{"id":"a"}]})).unwrap();
        write_pdf_store(&b, &json!({"same.pdf":[{"id":"b"}]})).unwrap();
        assert_eq!(
            PdfStore::read(&a).unwrap().document("same.pdf").unwrap()[0]["id"],
            "a"
        );
        assert_eq!(
            PdfStore::read(&b).unwrap().document("same.pdf").unwrap()[0]["id"],
            "b"
        );
    }

    #[test]
    fn an_unreadable_store_is_an_error_that_is_never_cached() {
        for (case, raw) in atelier_core::durable::UNREADABLE_SAMPLES {
            let root = tempfile::tempdir().unwrap();
            let path = root.path().join("pdf_annots.json");
            fs::write(&path, raw).unwrap();
            let error = PdfStore::read(&path).unwrap_err();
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
            assert_eq!(
                PdfStore::read(&path).unwrap().document("a").unwrap(),
                json!([]),
                "{case}"
            );
        }
    }
}
