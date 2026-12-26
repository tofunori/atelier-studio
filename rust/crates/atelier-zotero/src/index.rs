//! L'index du texte des PDF : une base FTS5 à nous, sans le texte lui-même.
//! Celui de Zotero ne sait ni les phrases ni les accents. Un fil de fond la
//! remplit par lots, et n'y touche que pour ce qui a changé.

use crate::biblio::Biblio;
use crate::catalogue::{Catalogue, Piece};
use crate::copie::{empreinte, hacher};
use crate::mots::plier;
use crate::nettoie::nettoyer_cache;
use atelier_pdf::tool::{self, Output, Source};
use fs2::FileExt;
use rusqlite::{params, Connection, OpenFlags};
use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Seek};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

pub const BASE: &str = "zotero-texte.sqlite";
/// Texte tiré par PDFium des PDF que Zotero n'a pas lus : `<CLÉ>.txt`.
pub const TEXTES: &str = "zotero-texte";
/// À changer dès que le texte indexé change de forme : tout se refait.
const FORME: i64 = 1;
const LOT: usize = 16;
// Après chaque PDF, valider le lot dès que les textes occupent 4 Mio.
// Un document plus grand reste indexé en entier, quel que soit son poids.
const OCTETS_PAR_LOT: usize = 4 * 1024 * 1024;
/// Un PDF qui ne finit pas de se lire ne retient pas les autres.
const PATIENCE: Duration = Duration::from_secs(90);

const TABLES: &str = "
CREATE TABLE pieces (id INTEGER PRIMARY KEY, cle TEXT NOT NULL UNIQUE, empreinte TEXT NOT NULL, origine TEXT NOT NULL);
CREATE VIRTUAL TABLE mots USING fts5(corps, content='', contentless_delete=1, prefix='2 3', tokenize='unicode61 remove_diacritics 2');
";

/// D'où vient le texte d'un PDF.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origine {
    /// Celui que Zotero a extrait (`.zotero-ft-cache`).
    Zotero,
    /// Celui que PDFium a extrait.
    Pdf,
    /// Rien à lire : numérisé, absent du disque, ou pas d'outil.
    Aucune,
}

impl Origine {
    fn code(self) -> &'static str {
        match self {
            Self::Zotero => "z",
            Self::Pdf => "p",
            Self::Aucune => "",
        }
    }

    fn lire(code: &str) -> Self {
        match code {
            "z" => Self::Zotero,
            "p" => Self::Pdf,
            _ => Self::Aucune,
        }
    }
}

fn cache_de_zotero(biblio: &Biblio, cle: &str) -> PathBuf {
    biblio.chemin(cle, ".zotero-ft-cache")
}

fn texte_de_pdfium(app: &Path, cle: &str) -> PathBuf {
    app.join(TEXTES).join(format!("{cle}.txt"))
}

/// Le texte indexé d'un PDF, tel qu'il a été extrait.
fn source_texte(biblio: &Biblio, cle: &str, origine: Origine) -> Option<PathBuf> {
    Some(match origine {
        Origine::Zotero => cache_de_zotero(biblio, cle),
        Origine::Pdf => texte_de_pdfium(biblio.app(), cle),
        Origine::Aucune => return None,
    })
}

pub(crate) fn taille_texte(biblio: &Biblio, cle: &str, origine: Origine) -> Option<u64> {
    fs::metadata(source_texte(biblio, cle, origine)?).ok().map(|m| m.len())
}

/// Le texte indexé d'un PDF, sans copie supplémentaire s'il est déjà en UTF-8.
pub fn texte(biblio: &Biblio, cle: &str, origine: Origine) -> Option<String> {
    let octets = fs::read(source_texte(biblio, cle, origine)?).ok()?;
    Some(String::from_utf8(octets).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
}

/// PDFium est-il là ? Sans lui, inutile de lancer l'outil PDF par PDF.
fn outil_present() -> bool {
    let programme = tool::resolve(Output::Text);
    match programme.source {
        Source::Forced => true,
        Source::Tool => programme.path.is_file() && atelier_pdf::engine::library_candidates().iter().any(|p| p.is_file()),
        Source::Poppler => programme.path.is_file(),
    }
}

/// Écrit le texte d'un PDF à sa place ; `false` : rien à en tirer.
fn extraire(app: &Path, cle: &str, pdf: &Path) -> io::Result<bool> {
    let (commande, _) = tool::command(Output::Text, pdf);
    extraire_avec(app, cle, commande)
}

/// Le texte entier sera lu une fois pour l'index. Pour distinguer un scan
/// vide d'un document lisible, s'arrêter au premier bloc qui le prouve.
fn contient_du_texte(mut source: impl Read) -> io::Result<bool> {
    let mut bloc = [0; 16 * 1024];
    loop {
        match source.read(&mut bloc) {
            Ok(0) => return Ok(false),
            Ok(n) if bloc[..n].iter().any(u8::is_ascii_alphanumeric) => return Ok(true),
            Ok(_) => continue,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

fn extraire_avec(app: &Path, cle: &str, mut commande: Command) -> io::Result<bool> {
    let dossier = app.join(TEXTES);
    fs::create_dir_all(&dossier)?;
    let mut en_cours = tempfile::Builder::new().prefix(".atelier-zotero-").tempfile_in(dossier)?;
    let mut enfant = commande
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(en_cours.as_file().try_clone()?)
        .spawn()?;
    drop(commande);
    let debut = Instant::now();
    let fini = loop {
        match enfant.try_wait()? {
            Some(statut) => break statut.success(),
            None if debut.elapsed() < PATIENCE => thread::sleep(Duration::from_millis(5)),
            None => {
                enfant.kill()?;
                enfant.wait()?;
                break false;
            }
        }
    };
    if !fini {
        return Ok(false);
    }
    en_cours.rewind()?;
    if !contient_du_texte(en_cours.as_file())? {
        return Ok(false);
    }
    en_cours.persist(texte_de_pdfium(app, cle)).map_err(|e| e.error)?;
    Ok(true)
}

/// Où en est l'index : `done` PDF lus sur `total`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
pub struct Avancement {
    pub done: usize,
    pub total: usize,
}

/// L'index ouvert pour chercher.
pub struct Index {
    db: Connection,
    origines: HashMap<String, Origine>,
}

impl Index {
    /// `None` : pas encore d'index, ou une forme d'avant.
    pub fn ouvrir(app: &Path) -> Option<Self> {
        let chemin = app.join(BASE);
        // En écriture : une base en WAL s'ouvre avec son journal partagé.
        let db = Connection::open_with_flags(chemin, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX).ok()?;
        db.busy_timeout(Duration::from_secs(2)).ok()?;
        db.execute_batch("PRAGMA query_only = ON").ok()?;
        if forme(&db).ok()? != FORME {
            return None;
        }
        let origines = {
            let mut requete = db.prepare("SELECT cle, origine FROM pieces").ok()?;
            let lignes = requete.query_map([], |r| Ok((r.get(0)?, Origine::lire(&r.get::<_, String>(1)?)))).ok()?;
            lignes.collect::<rusqlite::Result<_>>().ok()?
        };
        Some(Self { db, origines })
    }

    /// PDF qui répondent, le meilleur d'abord.
    pub fn chercher(&self, fts: &str) -> rusqlite::Result<Vec<(String, Origine)>> {
        let mut requete = self.db.prepare("SELECT p.cle FROM mots JOIN pieces p ON p.id = mots.rowid WHERE mots MATCH ? ORDER BY rank")?;
        let lignes = requete.query_map([fts], |r| r.get::<_, String>(0))?;
        lignes.map(|cle| cle.map(|c| {
            let origine = self.origine(&c);
            (c, origine)
        })).collect()
    }

    pub fn origine(&self, cle: &str) -> Origine {
        self.origines.get(cle).copied().unwrap_or(Origine::Aucune)
    }

    pub fn avancement(&self, cat: &Catalogue) -> Avancement {
        let cles = pdfs(cat);
        Avancement { done: cles.keys().filter(|c| self.origines.contains_key(**c)).count(), total: cles.len() }
    }
}

/// Les PDF du catalogue, une fois chacun.
fn pdfs(cat: &Catalogue) -> HashMap<&str, &Piece> {
    cat.notices.iter().flat_map(|n| n.pdfs()).map(|p| (p.cle.as_str(), p)).collect()
}

pub fn avancement_nul(cat: &Catalogue) -> Avancement {
    Avancement { done: 0, total: pdfs(cat).len() }
}

fn forme(db: &Connection) -> rusqlite::Result<i64> {
    db.query_row("PRAGMA user_version", [], |r| r.get(0))
}

fn etats(db: &Connection) -> rusqlite::Result<HashMap<String, (i64, String, Origine)>> {
    let mut requete = db.prepare("SELECT cle, id, empreinte, origine FROM pieces")?;
    let lignes = requete.query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, Origine::lire(&r.get::<_, String>(3)?)))))?;
    lignes.collect()
}

fn ouvrir_pour_ecrire(chemin: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(chemin)?;
    db.busy_timeout(Duration::from_secs(10))?;
    db.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")?;
    if forme(&db)? != FORME {
        db.execute_batch(&format!("BEGIN; DROP TABLE IF EXISTS mots; DROP TABLE IF EXISTS pieces; {TABLES} PRAGMA user_version = {FORME}; COMMIT;"))?;
    }
    Ok(db)
}

fn effacer(chemin: &Path) {
    for suffixe in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(PathBuf::from(format!("{}{suffixe}", chemin.display())));
    }
}

/// Ce qu'un passage a fait.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Bilan {
    pub lus: usize,
    pub retires: usize,
    /// Un autre processus remplit déjà l'index.
    pub occupe: bool,
}

/// Met l'index au niveau de la bibliothèque. `continuer` est demandé entre
/// deux lots : ce qui est déjà écrit reste, le reste se fera au prochain.
pub fn mettre_a_jour(biblio: &Biblio, continuer: impl Fn() -> bool) -> Result<Bilan, String> {
    let app = biblio.app();
    let cat = biblio.catalogue().map_err(|e| e.to_string())?;
    fs::create_dir_all(app).map_err(|e| e.to_string())?;
    let chemin = app.join(BASE);
    let verrou = OpenOptions::new().create(true).truncate(false).write(true).open(chemin.with_extension("lock")).map_err(|e| e.to_string())?;
    if FileExt::try_lock_exclusive(&verrou).is_err() {
        return Ok(Bilan { occupe: true, ..Default::default() });
    }
    // L'index se refait toujours : abîmé, on repart de rien.
    let passer = |db: Connection| remplir(biblio, &cat, db, &continuer);
    let bilan = ouvrir_pour_ecrire(&chemin).and_then(passer).or_else(|e| {
        // Une erreur d'accès, un verrou ou un disque plein n'indiquent
        // pas une corruption. Conserver le dernier index lisible.
        if !matches!(e.sqlite_error_code(), Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)) {
            return Err(e);
        }
        eprintln!("[zotero] index du texte refait : {e}");
        effacer(&chemin);
        ouvrir_pour_ecrire(&chemin).and_then(passer)
    });
    bilan.map_err(|e| e.to_string())
}

/// Ce dont dépend le texte d'un PDF : s'il change, on le relit.
fn marque(biblio: &Biblio, p: &Piece, outil: bool) -> (String, bool, PathBuf) {
    let pdf = if p.fichier.is_empty() { PathBuf::from(&p.chemin) } else { biblio.chemin(&p.cle, &p.fichier) };
    let cache = empreinte(&cache_de_zotero(biblio, &p.cle));
    // Le texte entier vaut mieux que le début qu'en garde Zotero.
    let par_pdfium = outil && (cache.is_none() || p.partiel) && pdf.is_file();
    let source = if par_pdfium { empreinte(&pdf) } else { cache };
    (format!("{:x}", hacher(&(par_pdfium, source))), par_pdfium, pdf)
}

fn remplir(biblio: &Biblio, cat: &Catalogue, mut db: Connection, continuer: &impl Fn() -> bool) -> rusqlite::Result<Bilan> {
    let outil = outil_present();
    let connues = etats(&db)?;
    let voulues = pdfs(cat);
    let mut bilan = Bilan::default();

    let parties: Vec<(&String, i64)> = connues.iter().filter(|(cle, _)| !voulues.contains_key(cle.as_str())).map(|(cle, e)| (cle, e.0)).collect();
    if !parties.is_empty() {
        let t = db.transaction()?;
        for (_, id) in &parties {
            t.execute("DELETE FROM mots WHERE rowid = ?", [id])?;
            t.execute("DELETE FROM pieces WHERE id = ?", [id])?;
        }
        t.commit()?;
        for (cle, _) in &parties {
            let _ = fs::remove_file(texte_de_pdfium(biblio.app(), cle));
        }
        bilan.retires = parties.len();
    }

    // Les derniers ajouts d'abord : ce sont eux qu'on cherche.
    let mut vues = HashSet::new();
    let ordre = cat.notices.iter().flat_map(|n| n.pdfs()).filter(|p| vues.insert(p.cle.as_str()));
    let a_lire = ordre.filter_map(|p| {
        let (marque, par_pdfium, pdf) = marque(biblio, p, outil);
        let connue = connues.get(&p.cle);
        connue.is_none_or(|c| c.1 != marque).then(|| (p, connue.map(|c| c.0), marque, par_pdfium, pdf))
    });
    let mut a_lire = a_lire.peekable();
    while a_lire.peek().is_some() {
        if !continuer() {
            break;
        }
        // Les textes se lisent avant d'ouvrir la transaction.
        let mut lot = Vec::with_capacity(LOT);
        let mut octets = 0;
        for (p, ancien, marque, par_pdfium, pdf) in a_lire.by_ref().take(LOT) {
            let tire = par_pdfium && extraire(biblio.app(), &p.cle, &pdf).unwrap_or(false);
            let origine = if tire { Origine::Pdf } else { Origine::Zotero };
            let (origine, corps) = match texte(biblio, &p.cle, origine) {
                Some(brut) if !brut.trim().is_empty() => (origine, plier(&nettoyer_cache(brut))),
                _ => (Origine::Aucune, String::new()),
            };
            octets += corps.capacity();
            lot.push((p, ancien, marque, origine, corps));
            if octets >= OCTETS_PAR_LOT {
                break;
            }
        }
        let t = db.transaction()?;
        for (p, ancien, marque, origine, corps) in &lot {
            if let Some(id) = ancien {
                t.execute("DELETE FROM mots WHERE rowid = ?", [id])?;
                t.execute("DELETE FROM pieces WHERE id = ?", [id])?;
            }
            t.execute("INSERT INTO pieces (cle, empreinte, origine) VALUES (?, ?, ?)", params![p.cle, marque, origine.code()])?;
            t.execute("INSERT INTO mots (rowid, corps) VALUES (?, ?)", params![t.last_insert_rowid(), corps])?;
        }
        t.commit()?;
        bilan.lus += lot.len();
    }
    if bilan.lus > LOT {
        // Beaucoup de lots laissent beaucoup de morceaux.
        db.execute("INSERT INTO mots (mots) VALUES ('optimize')", [])?;
    }
    Ok(bilan)
}

/// Quand l'index est déjà tenu, le fil de fond repasse après ce délai.
const REPRISE: Duration = Duration::from_secs(1);

/// Le fil de fond : un seul passage à la fois, jamais deux d'avance.
pub struct Fond {
    reveil: mpsc::SyncSender<()>,
    attente: Arc<Mutex<Option<Biblio>>>,
}

impl Fond {
    pub fn lancer() -> Self {
        let (reveil, signaux) = mpsc::sync_channel(1);
        let attente = Arc::new(Mutex::new(None::<Biblio>));
        let prochaine = attente.clone();
        let tourner = move || {
            while signaux.recv().is_ok() {
                let prendre = || prochaine.lock().unwrap_or_else(|e| e.into_inner()).take();
                let Some(mut biblio) = prendre() else { continue };
                loop {
                    match mettre_a_jour(&biblio, || true) {
                        // Celui qui tient l'index peut s'arrêter en route (l'outil
                        // de l'agent a son temps compté) : on finit après lui.
                        Ok(bilan) if bilan.occupe => match signaux.recv_timeout(REPRISE) {
                            Ok(()) => {
                                if let Some(nouvelle) = prendre() {
                                    biblio = nouvelle;
                                }
                            }
                            Err(mpsc::RecvTimeoutError::Timeout) => {}
                            Err(mpsc::RecvTimeoutError::Disconnected) => return,
                        },
                        Ok(_) => break,
                        Err(e) => {
                            eprintln!("[zotero] texte des PDF non indexé : {e}");
                            break;
                        }
                    }
                }
            }
        };
        if let Err(e) = thread::Builder::new().name("zotero-texte".into()).spawn(tourner) {
            eprintln!("[zotero] texte des PDF non indexé : {e}");
        }
        Self { reveil, attente }
    }

    pub fn reveiller(&self, biblio: &Biblio) {
        // Seul le dernier réglage est utile pendant une indexation lente.
        // Ne pas empiler une copie de chaque bibliothèque à chaque notification.
        *self.attente.lock().unwrap_or_else(|e| e.into_inner()) = Some(biblio.clone());
        let _ = self.reveil.try_send(());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn la_sonde_sarrete_au_premier_bloc_lisible() {
        let mut texte = vec![b' '; 4 * 1024 * 1024];
        assert!(!contient_du_texte(&texte[..]).unwrap());
        *texte.last_mut().unwrap() = b'8';
        assert!(contient_du_texte(&texte[..]).unwrap());
        texte[0] = b'a';
        let mut source = io::Cursor::new(texte);
        assert!(contient_du_texte(&mut source).unwrap());
        assert!(source.position() <= 16 * 1024);
    }

    #[cfg(unix)]
    #[test]
    fn publication_uniquement_apres_extraction_valide_sans_toucher_au_tmp_existant() {
        let dir = tempfile::tempdir().unwrap();
        let texte = texte_de_pdfium(dir.path(), "ABCD1234");
        let tiers = texte.with_extension("tmp");
        fs::create_dir_all(dir.path().join(TEXTES)).unwrap();
        fs::write(&tiers, "un autre logiciel").unwrap();
        fs::write(&texte, "ancienne version").unwrap();
        let lancer = |script: &str| {
            let mut commande = Command::new("sh");
            commande.args(["-c", script]);
            extraire_avec(dir.path(), "ABCD1234", commande).unwrap()
        };
        assert!(!lancer("printf incomplet; exit 1"));
        assert!(!lancer("printf '   '"));
        assert_eq!(fs::read_to_string(&texte).unwrap(), "ancienne version");
        assert!(lancer("printf nouveau"));
        assert_eq!(fs::read_to_string(&texte).unwrap(), "nouveau");
        assert_eq!(fs::read_to_string(&tiers).unwrap(), "un autre logiciel");
        assert_eq!(fs::read_dir(dir.path().join(TEXTES)).unwrap().count(), 2);
    }
}
