//! Durée de vie des séances Word. Un verrou de table très court, un
//! verrou par document, aucune opération de fichier sous le verrou global.
use atelier_docx::{
    history,
    session::{Session, SessionReceipt},
};
use std::{
    collections::{HashMap, VecDeque},
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, Once},
    time::{Duration, Instant},
};

pub(crate) type Shared = Arc<Mutex<Session>>;

#[derive(Default)]
struct Registry {
    open: HashMap<PathBuf, Shared>,
    recent: VecDeque<(PathBuf, SessionReceipt)>,
}

static SESSIONS: LazyLock<Mutex<Registry>> = LazyLock::new(Default::default);
const RECENT: usize = 256;

fn registry() -> std::sync::MutexGuard<'static, Registry> {
    SESSIONS.lock().unwrap_or_else(|e| e.into_inner())
}

impl Registry {
    fn remember(&mut self, path: PathBuf, receipt: SessionReceipt) {
        if self.recent.len() >= RECENT
            && let Some(i) = self.recent.iter().position(|(_, r)| r.error().is_none())
        {
            self.recent.remove(i);
        }
        // Une alerte non lue a priorité sur la limite des reçus légers.
        self.recent.push_back((path, receipt));
    }

    fn resume(&mut self, key: &Path, session: &mut Session) {
        if let Some(i) = self.recent.iter().position(|(p, _)| p == key)
            && let Some((_, receipt)) = self.recent.remove(i)
        {
            session.resume(receipt);
        }
    }
}

/// Une séance sans appel depuis tout ce temps (panneau fermé) est refermée.
const SESSION_IDLE: Duration = Duration::from_secs(5 * 60);
/// Le panneau actif vérifie régulièrement sa révision. Ne pas retirer sa
/// séance au milieu d’un geste, même si son paquet est à lui seul très gros.
const ACTIVE: Duration = Duration::from_secs(5);
const MAX_CLEAN: usize = 8;
const MAX_BYTES: usize = 64 * 1024 * 1024;

/// Budget des séances propres, examinées de la plus récente à la plus ancienne.
#[derive(Default)]
struct SessionBudget {
    count: usize,
    bytes: usize,
}

impl SessionBudget {
    fn keep(&mut self, idle: Duration, size: usize) -> bool {
        let total = self.bytes.saturating_add(size);
        if idle >= SESSION_IDLE
            || (idle >= ACTIVE && (self.count >= MAX_CLEAN || total > MAX_BYTES))
        {
            return false;
        }
        self.bytes = total;
        self.count += 1;
        true
    }
}

#[test]
fn seules_les_seances_inactives_et_propres_sont_limitees() {
    let mut budget = SessionBudget::default();
    for _ in 0..MAX_CLEAN {
        assert!(budget.keep(ACTIVE, 100));
    }
    assert!(!budget.keep(ACTIVE, 100));
    let mut budget = SessionBudget::default();
    assert!(!budget.keep(SESSION_IDLE, 100));
    assert!(budget.keep(Duration::ZERO, MAX_BYTES + 1));
    assert!(!budget.keep(ACTIVE, 100));
}

fn flush_and_trim(now: Instant) {
    let all: Vec<_> = registry()
        .open
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let mut clean = Vec::new();
    for (key, session) in all {
        let Ok(mut g) = session.try_lock() else {
            continue;
        };
        if g.due(now)
            && let Err(e) = g.flush()
        {
            eprintln!("[docx] séance de {} non écrite : {e}", key.display());
        }
        if let Some(bytes) = g.evictable_bytes() {
            let idle = g.idle_for(now);
            drop(g);
            clean.push((idle, bytes, key, session));
        }
    }
    clean.sort_unstable_by_key(|(idle, ..)| *idle);
    let mut budget = SessionBudget::default();
    for (idle, bytes, key, session) in clean {
        if budget.keep(idle, bytes) {
            continue;
        }
        // Revalider sous le verrou de table : aucune requête ne doit avoir
        // commencé, ni déposé une retouche, pendant le tri.
        let mut map = registry();
        if map
            .open
            .get(&key)
            .is_some_and(|entry| Arc::ptr_eq(entry, &session))
            && Arc::strong_count(&session) == 2
            && let Ok(g) = session.try_lock()
            && g.idle_for(now) == idle
            && g.evictable_bytes() == Some(bytes)
        {
            map.open.remove(&key);
            if let Some(receipt) = g.receipt() {
                map.remember(key, receipt);
            }
        }
    }
}

pub(super) fn sessions_enabled() -> bool {
    std::env::var("ATELIER_DOCX_SESSION")
        .map(|v| v != "0")
        .unwrap_or(true)
}

pub(crate) fn lock_session(s: &Shared) -> std::sync::MutexGuard<'_, Session> {
    s.lock().unwrap_or_else(|e| e.into_inner())
}

fn key(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// La séance ouverte sur ce document, s'il y en a une.
pub(super) fn existing(path: &Path) -> Option<Shared> {
    let path = key(path);
    registry().open.get(&path).cloned()
}

/// Les sondages, les vignettes et les lectures de médias ne réveillent
/// jamais un gros fichier. Une interaction peut retrouver une séance
/// déchargée, avec la révision visible et une éventuelle alerte.
pub(super) fn resume_if_known(path: &Path) -> atelier_docx::Result<Option<Shared>> {
    let path = key(path);
    {
        let map = registry();
        if let Some(s) = map.open.get(&path) {
            return Ok(Some(s.clone()));
        }
        if !map.recent.iter().any(|(p, _)| p == &path) {
            return Ok(None);
        }
    }
    session_for(&path).map(Some)
}

/// Un sondage ou une demande de sauvegarde doit voir la séance OU son
/// alerte dans la même lecture de table, même en cas d'éviction simultanée.
pub(super) fn active_or_alert(path: &Path) -> Result<Option<Shared>, String> {
    let path = key(path);
    let map = registry();
    if let Some(open) = map.open.get(&path) {
        return Ok(Some(open.clone()));
    }
    if let Some(message) = map
        .recent
        .iter()
        .find(|(p, _)| p == &path)
        .and_then(|(_, r)| r.error())
    {
        return Err(message.to_owned());
    }
    Ok(None)
}

/// Une seule ouverture à froid par chemin. Répartir les verrous pour ne
/// pas bloquer les autres documents sur la décompression d'une archive.
pub(super) fn session_for(path: &Path) -> atelier_docx::Result<Shared> {
    static OPENING: [Mutex<()>; 32] = [const { Mutex::new(()) }; 32];
    let path = key(path);
    if let Some(open) = registry().open.get(&path) {
        return Ok(open.clone());
    }
    let mut hash = DefaultHasher::new();
    path.hash(&mut hash);
    let _opening = OPENING[hash.finish() as usize % OPENING.len()]
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(open) = registry().open.get(&path) {
        return Ok(open.clone());
    }
    let mut session = Session::open(&path)?;
    let mut map = registry();
    map.resume(&path, &mut session);
    let shared = Arc::new(Mutex::new(session));
    map.open.insert(path, shared.clone());
    Ok(shared)
}

/// La séance du document, ou une à usage unique quand elles sont coupées :
/// pour un geste qui n'existe que là (revenir à une version).
pub(crate) fn session_or_one(path: &Path) -> Result<Shared, atelier_docx::DocxError> {
    if sessions_enabled() {
        session_for(path)
    } else {
        Ok(Arc::new(Mutex::new(Session::open(path)?)))
    }
}

/// Le document tel qu'il est vraiment, tout écrit : la révision du fichier, et
/// celle que le panneau affiche pour lui.
pub(crate) fn settled(path: &Path) -> Result<(String, String), atelier_docx::DocxError> {
    if let Some(s) = resume_if_known(path)? {
        let mut g = lock_session(&s);
        g.flush()?;
        g.sync()?;
        return Ok((g.disk_revision().to_string(), g.revision().to_string()));
    }
    let rev = history::look(path)?;
    Ok((rev.clone(), rev))
}

/// Écrit tout de suite les retouches en attente de la séance du document
/// (avant qu'un autre ne le lise ou ne l'écrive).
pub(super) fn flush_session(path: &Path) {
    if let Some(s) = existing(path)
        && let Err(e) = lock_session(&s).flush()
    {
        eprintln!("[docx] séance de {} non écrite : {e}", path.display());
    }
}

/// Fil de fond : écrit les séances arrivées à échéance, referme celles
/// qu'aucun panneau n'utilise plus. Au premier passage, rejoue les séances
/// interrompues (arrêt brutal) de tous les documents.
fn start_flusher() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        std::thread::Builder::new()
            .name("docx-seances".into())
            .spawn(|| {
                atelier_docx::session::recover_all();
                loop {
                    std::thread::sleep(Duration::from_millis(250));
                    let now = Instant::now();
                    crate::docx_versions::cool(now);
                    flush_and_trim(now);
                }
            })
            .ok();
    });
}

/// Au démarrage du serveur : séances interrompues rejouées, fil de fond prêt ;
/// plus tard, puis chaque jour, le ménage des historiques qui l'attendent.
pub fn start() {
    if sessions_enabled() {
        start_flusher();
    }
    std::thread::Builder::new()
        .name("docx-menage".into())
        .spawn(|| {
            std::thread::sleep(Duration::from_secs(3 * 60));
            loop {
                atelier_docx::trail::tidy_all();
                std::thread::sleep(Duration::from_secs(24 * 3600));
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;
    use atelier_docx::{Signature, new};
    use serde_json::json;

    #[test]
    fn les_ouvertures_partagent_le_modele_et_un_sondage_ne_le_reveille_pas() {
        let dir = tempfile::tempdir().unwrap();
        history::set_root(dir.path().join("historique"));
        let path = dir.path().join("memoire.docx");
        std::fs::write(&path, new::create(new::Template::Article).unwrap()).unwrap();
        let concurrent = std::thread::scope(|scope| {
            (0..6)
                .map(|_| scope.spawn(|| session_for(&path).unwrap()))
                .collect::<Vec<_>>()
                .into_iter()
                .map(|t| t.join().unwrap())
                .collect::<Vec<_>>()
        });
        assert!(concurrent.iter().all(|s| Arc::ptr_eq(s, &concurrent[0])));
        let shared = &concurrent[0];
        let edit = json!({"op":"insert","paragraph":"p0","at":0,"with":"Givre "});
        let rev = {
            let mut g = lock_session(shared);
            let rev = g.revision().to_owned();
            let updated = g
                .apply(Some(&rev), &edit, true, &Signature::now("Test"))
                .unwrap();
            g.flush().unwrap();
            updated.revision
        };
        let weak = Arc::downgrade(shared);
        // Tant qu'une requête garde la séance, même une date future ne l'évince pas.
        let future = Instant::now() + SESSION_IDLE;
        flush_and_trim(future);
        assert!(existing(&path).is_some());
        drop(concurrent);
        flush_and_trim(future);
        assert!(weak.upgrade().is_none());
        assert!(existing(&path).is_none());
        assert!(active_or_alert(&path).unwrap().is_none());
        let fresh = resume_if_known(&path).unwrap().unwrap();
        assert_eq!(lock_session(&fresh).revision(), rev);
        assert!(lock_session(&fresh).undo(&rev, false).is_ok());
    }
}
