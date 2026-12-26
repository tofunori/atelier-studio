//! Copie de `zotero.sqlite`. Zotero garde un verrou exclusif sur sa base tant
//! qu'il tourne : on n'en lit jamais que la copie.
//!
//! Une copie porte dans son nom la signature de sa source. Elle existe donc
//! entière ou pas du tout, plusieurs processus la partagent, et l'ouvrir ne
//! demande aucun verrou. Une copie ratée laisse la précédente en place.
//!
//! Zotero écrit pendant qu'on copie. En WAL (Zotero 10), cela ne gêne pas tant
//! qu'il allonge le même journal ; sinon, on recommence. Voir `Prise::tient`.

use fs2::FileExt;
use rusqlite::{Connection, OpenFlags};
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Dossier des copies, dans celui d'Atelier.
pub const DOSSIER: &str = "zotero-copie";
const ESSAIS: u32 = 3;
/// Sans copie plus ancienne à montrer, on insiste tant que la base bouge.
const INSISTER: Duration = Duration::from_secs(4);
/// Deux écritures plus proches que cela peuvent porter la même date.
const GRAIN: Duration = Duration::from_millis(12);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Erreur {
    /// Pas de `zotero.sqlite` là où on le cherche.
    Introuvable,
    /// La base est là, mais on n'a pas pu la lire.
    Illisible(String),
}

impl Erreur {
    /// Code du contrat des messages.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Introuvable => "zotero-introuvable",
            Self::Illisible(_) => "zotero-illisible",
        }
    }
}

impl fmt::Display for Erreur {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Introuvable => f.write_str("zotero-introuvable"),
            Self::Illisible(raison) => write!(f, "base Zotero illisible : {raison}"),
        }
    }
}

impl std::error::Error for Erreur {}

impl From<rusqlite::Error> for Erreur {
    fn from(e: rusqlite::Error) -> Self {
        Self::Illisible(e.to_string())
    }
}

impl From<io::Error> for Erreur {
    fn from(e: io::Error) -> Self {
        Self::Illisible(e.to_string())
    }
}

/// Taille, date et numéro d'un fichier : change dès qu'il est réécrit.
/// Absent ou vide : `None` (un journal vide ne dit rien).
pub fn empreinte(chemin: &Path) -> Option<(u64, u128, u64)> {
    empreinte_fichier(fs::metadata(chemin).ok()?)
}

fn empreinte_fichier(meta: fs::Metadata) -> Option<(u64, u128, u64)> {
    if !meta.is_file() || meta.len() == 0 {
        return None;
    }
    let date = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_nanos();
    #[cfg(unix)]
    let numero = std::os::unix::fs::MetadataExt::ino(&meta);
    #[cfg(not(unix))]
    let numero = 0;
    Some((meta.len(), date, numero))
}

/// `zotero.sqlite` + `suffixe` (`-wal`, `-journal`).
fn voisin(base: &Path, suffixe: &str) -> PathBuf {
    let mut nom = base.as_os_str().to_owned();
    nom.push(suffixe);
    PathBuf::from(nom)
}

pub fn hacher(valeur: &impl Hash) -> u64 {
    let mut h = DefaultHasher::new();
    valeur.hash(&mut h);
    h.finish()
}

/// État de la source : la base et ses deux journaux possibles.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Signature([Option<(u64, u128, u64)>; 3]);

impl Signature {
    pub fn lire(source: &Path) -> Result<Self, Erreur> {
        let lire = |chemin: &Path| match fs::metadata(chemin) {
            Ok(meta) if meta.is_file() => Ok(empreinte_fichier(meta)),
            Ok(_) => Err(Erreur::Illisible("fichier Zotero attendu".into())),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        };
        let base = match fs::metadata(source) {
            Ok(meta) => empreinte_fichier(meta).ok_or_else(|| Erreur::Illisible("base vide ou inaccessible".into()))?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(Erreur::Introuvable),
            Err(e) => return Err(e.into()),
        };
        Ok(Self([Some(base), lire(&voisin(source, "-wal"))?, lire(&voisin(source, "-journal"))?]))
    }

    /// La source vient-elle de bouger ? Une écriture qui suit de trop près
    /// porterait la même date et passerait inaperçue.
    fn trop_fraiche(&self) -> bool {
        let Ok(maintenant) = SystemTime::now().duration_since(UNIX_EPOCH) else { return false };
        self.0.iter().flatten().any(|(_, date, _)| maintenant.as_nanos().saturating_sub(*date) < GRAIN.as_nanos())
    }

    pub fn marque(&self) -> String {
        format!("{:016x}", hacher(self))
    }
}

/// La source au moment où l'on commence à la copier.
struct Prise {
    signature: Signature,
    /// En-tête du `-wal`. SQLite en change le sel chaque fois qu'il reprend ce
    /// journal du début, après l'avoir versé en entier dans la base.
    entete: Option<[u8; 32]>,
}

impl Prise {
    fn viser(source: &Path) -> Result<Self, Erreur> {
        // L'en-tête d'abord : `tient` le relit en dernier.
        let entete = entete_wal(source);
        Ok(Self { signature: Signature::lire(source)?, entete })
    }

    /// Vise une source dont les dates ne trompent plus : tout ce qui les porte
    /// est déjà écrit. `None` : elle bouge sans arrêt.
    fn posee(source: &Path) -> Result<Option<Self>, Erreur> {
        for _ in 0..ESSAIS {
            let prise = Self::viser(source)?;
            if !prise.signature.trop_fraiche() {
                return Ok(Some(prise));
            }
            std::thread::sleep(GRAIN);
            if prise.tient(source)? {
                return Ok(Some(prise));
            }
        }
        Ok(None)
    }

    /// La base, puis ses journaux.
    fn copier(&self, source: &Path, vers: &Path) -> io::Result<()> {
        copier_fichier(source, vers)?;
        for (suffixe, present) in [("-wal", self.signature.0[1].is_some()), ("-journal", self.signature.0[2].is_some())] {
            if present {
                copier_fichier(&voisin(source, suffixe), &voisin(vers, suffixe))?;
            }
        }
        Ok(())
    }

    /// Ce qu'on a copié depuis la prise fait-il un état entier ?
    ///
    /// Avec un journal WAL, oui tant qu'il n'est pas reparti du début : copié
    /// après la base, il redonne toutes les pages qu'elle a pu recevoir de lui
    /// entre-temps, et SQLite s'arrête à sa dernière écriture entière. Sans
    /// lui, rien ne doit avoir bougé.
    fn tient(&self, source: &Path) -> Result<bool, Erreur> {
        let (avant, apres) = (&self.signature, Signature::lire(source)?);
        if self.entete.is_none() {
            return Ok(apres == *avant);
        }
        let numeros = |s: &Signature| s.0.map(|f| f.map(|(_, _, numero)| numero));
        Ok(numeros(&apres) == numeros(avant) && entete_wal(source) == self.entete)
    }
}

fn entete_wal(source: &Path) -> Option<[u8; 32]> {
    let mut entete = [0; 32];
    File::open(voisin(source, "-wal")).ok()?.read_exact(&mut entete).ok()?;
    Some(entete)
}

/// Copies d'une base Zotero dans un dossier partagé.
#[derive(Debug, Clone)]
pub struct Copies {
    source: PathBuf,
    dossier: PathBuf,
}

impl Copies {
    pub fn new(zotero: &Path, app: &Path) -> Self {
        Self { source: zotero.join("zotero.sqlite"), dossier: app.join(DOSSIER) }
    }

    pub fn source(&self) -> &Path {
        &self.source
    }

    /// Les copies d'une autre bibliothèque Zotero ne nous concernent pas.
    fn prefixe(&self) -> String {
        format!("base-{:08x}-", hacher(&self.source) as u32)
    }

    fn chemin(&self, marque: &str) -> PathBuf {
        self.dossier.join(format!("{}{marque}.sqlite", self.prefixe()))
    }

    /// Marque de la copie la plus récente encore sur le disque.
    pub fn derniere(&self) -> Option<String> {
        let prefixe = self.prefixe();
        fs::read_dir(&self.dossier)
            .ok()?
            .flatten()
            .filter_map(|e| {
                let nom = e.file_name().into_string().ok()?;
                let marque = nom.strip_prefix(&prefixe)?.strip_suffix(".sqlite")?.to_owned();
                Some((e.metadata().ok()?.modified().ok()?, marque))
            })
            .max()
            .map(|(_, marque)| marque)
    }

    /// Ouvre une copie finie. `immutable` : elle ne change jamais, SQLite n'a
    /// ni verrou à prendre ni journal à chercher à côté.
    pub fn ouvrir(&self, marque: &str) -> Result<Connection, Erreur> {
        let chemin = self.chemin(marque);
        let uri = format!("file:{}?immutable=1", pour_uri(&chemin));
        let options = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        Ok(Connection::open_with_flags(uri, options)?)
    }

    /// Une copie à jour, faite au besoin. `lire` l'essaie avant qu'elle ne
    /// remplace la précédente : une base abîmée ne prend jamais sa place.
    pub fn a_jour<T>(&self, mut lire: impl FnMut(&Connection) -> Result<T, Erreur>) -> Result<(String, T), Erreur> {
        let marque = Signature::lire(&self.source)?.marque();
        if self.chemin(&marque).is_file() {
            // Un autre processus peut l'effacer entre-temps : on la refait alors.
            if let Ok(lu) = self.ouvrir(&marque).and_then(|db| lire(&db)) {
                return Ok((marque, lu));
            }
        }
        fs::create_dir_all(&self.dossier)?;
        let verrou = OpenOptions::new().create(true).truncate(false).write(true).open(self.dossier.join("verrou"))?;
        FileExt::lock_exclusive(&verrou)?;
        let debut = Instant::now();
        let seule = self.derniere().is_none();
        let mut essai = 0;
        loop {
            essai += 1;
            let (erreur, bouge) = match self.copier(&mut lire) {
                Ok(Some(fait)) => return Ok(fait),
                Ok(None) => (Erreur::Illisible("la base changeait pendant la copie".into()), true),
                Err(Erreur::Introuvable) => return Err(Erreur::Introuvable),
                Err(e) => (e, false),
            };
            if essai >= ESSAIS && !(bouge && seule && debut.elapsed() < INSISTER) {
                return Err(erreur);
            }
            std::thread::sleep(Duration::from_millis(40 * u64::from(essai.min(ESSAIS - 1))));
        }
    }

    /// Un essai, sous le verrou. `None` : la base a bougé, rien n'est gardé.
    fn copier<T>(&self, lire: &mut impl FnMut(&Connection) -> Result<T, Erreur>) -> Result<Option<(String, T)>, Erreur> {
        let Some(prise) = Prise::posee(&self.source)? else { return Ok(None) };
        let marque = prise.signature.marque();
        let finie = self.chemin(&marque);
        if finie.is_file() {
            if let Ok(lu) = self.ouvrir(&marque).and_then(|db| lire(&db)) {
                return Ok(Some((marque, lu)));
            }
        }
        let provisoire = Provisoire::new(&self.dossier);
        let copiee = prise.copier(&self.source, &provisoire.0);
        // D'abord ceci : un journal effacé en chemin n'est pas une panne.
        if !prise.tient(&self.source)? {
            return Ok(None);
        }
        copiee?;
        replier(&provisoire.0)?;
        let lu = {
            let uri = format!("file:{}?immutable=1", pour_uri(&provisoire.0));
            let options = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
            lire(&Connection::open_with_flags(uri, options)?)?
        };
        fs::rename(&provisoire.0, &finie)?;
        self.menage(&finie);
        Ok(Some((marque, lu)))
    }

    /// Efface les générations passées (un lecteur en cours garde la sienne :
    /// le fichier reste ouvert), et ce qu'un processus tué a laissé.
    fn menage(&self, garder: &Path) {
        let prefixe = self.prefixe();
        let vieux = |e: &fs::DirEntry, jours: u64| {
            let age = e.metadata().ok().and_then(|m| m.modified().ok()).and_then(|d| d.elapsed().ok());
            age.is_some_and(|a| a > Duration::from_secs(jours * 86_400))
        };
        for e in fs::read_dir(&self.dossier).into_iter().flatten().flatten() {
            let nom = e.file_name().to_string_lossy().into_owned();
            let perime = nom.starts_with(&prefixe)
                || (nom.starts_with("base-") && vieux(&e, 7))
                || (nom.starts_with("provisoire-") && vieux(&e, 1));
            if perime && e.path() != garder {
                let _ = fs::remove_file(e.path());
            }
        }
        // La copie d'avant, à côté des réglages : plus personne ne la lit.
        for suffixe in ["", "-wal", "-shm", "-journal"] {
            let _ = fs::remove_file(self.dossier.with_file_name(format!("zotero-read.sqlite{suffixe}")));
        }
    }
}

/// Fichiers en cours de copie, effacés quoi qu'il arrive.
struct Provisoire(PathBuf);

impl Provisoire {
    fn new(dossier: &Path) -> Self {
        static SUITE: AtomicU64 = AtomicU64::new(0);
        let suite = SUITE.fetch_add(1, Ordering::Relaxed);
        Self(dossier.join(format!("provisoire-{}-{suite}.sqlite", std::process::id())))
    }
}

impl Drop for Provisoire {
    fn drop(&mut self) {
        for suffixe in ["", "-wal", "-journal", "-shm"] {
            let _ = fs::remove_file(voisin(&self.0, suffixe));
        }
    }
}

fn copier_fichier(de: &Path, vers: &Path) -> io::Result<()> {
    fs::copy(de, vers)?;
    // La copie garde les droits de l'original, peut-être en lecture seule.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(vers, fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

/// Fait entrer le journal dans la base copiée : il ne reste qu'un fichier.
fn replier(copie: &Path) -> Result<(), Erreur> {
    let journal = voisin(copie, "-wal").exists() || voisin(copie, "-journal").exists();
    let mut tete = [0u8; 20];
    File::open(copie)?.read_exact(&mut tete)?;
    // Octets 18 et 19 : 2 = base en WAL, même sans journal à côté.
    if !journal && tete[18] != 2 && tete[19] != 2 {
        return Ok(());
    }
    let db = Connection::open_with_flags(copie, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    // Verrou exclusif : pas de fichier `-shm`. Pas de synchro : c'est un cache.
    db.execute_batch("PRAGMA locking_mode=EXCLUSIVE; PRAGMA synchronous=OFF;")?;
    let mode: String = db.query_row("PRAGMA journal_mode=DELETE", [], |r| r.get(0))?;
    if mode != "delete" {
        return Err(Erreur::Illisible(format!("journal non replié ({mode})")));
    }
    // Lit l'en-tête, et défait une transaction restée ouverte.
    db.query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(()))?;
    db.close().map_err(|(_, e)| Erreur::from(e))
}

/// `%`, `?` et `#` ont un sens dans une adresse `file:`.
fn pour_uri(chemin: &Path) -> String {
    chemin.to_string_lossy().replace('%', "%25").replace('?', "%3f").replace('#', "%23")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::essai::{self, Base};

    fn bibliotheque(reglages: &str) -> (tempfile::TempDir, Base, PathBuf) {
        let dossier = tempfile::tempdir().unwrap();
        let base = essai::bibliotheque(&dossier.path().join("Zotero"));
        base.executer(reglages);
        let source = base.dossier.join("zotero.sqlite");
        (dossier, base, source)
    }

    fn noter(base: &Base, cle: &str) {
        base.notice("journalArticle", cle, &[("title", "Écrite pendant la copie")]);
    }

    /// Le pire moment : Zotero écrit, puis verse son journal dans la base alors
    /// qu'elle n'est copiée qu'à moitié. Le journal copié ensuite la répare.
    #[test]
    fn une_base_copiee_pendant_que_le_journal_s_y_verse_est_entiere() {
        let (dossier, base, source) = bibliotheque("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA locking_mode=EXCLUSIVE;");
        noter(&base, "AVANT001");
        let prise = Prise::viser(&source).unwrap();
        let ancienne = fs::read(&source).unwrap();
        noter(&base, "PENDANT1");
        base.executer("PRAGMA wal_checkpoint(PASSIVE)");
        let mut melee = fs::read(&source).unwrap();
        assert_ne!(ancienne, melee[..ancienne.len()], "le journal est entré dans la base");
        for (i, page) in ancienne.chunks(4096).enumerate().filter(|(i, _)| i % 2 == 0) {
            melee[i * 4096..][..page.len()].copy_from_slice(page);
        }
        let copie = dossier.path().join("copie.sqlite");
        fs::write(&copie, melee).unwrap();
        copier_fichier(&voisin(&source, "-wal"), &voisin(&copie, "-wal")).unwrap();
        assert!(prise.tient(&source).unwrap(), "le même journal a seulement reçu la suite");

        replier(&copie).unwrap();
        let db = Connection::open(&copie).unwrap();
        assert_eq!(db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0)).unwrap(), "ok");
        let lues = db.query_row("SELECT count(*) FROM items WHERE key IN ('AVANT001', 'PENDANT1')", [], |r| r.get::<_, i64>(0));
        assert_eq!(lues.unwrap(), 2);

        // Tout est versé : l'écriture suivante reprend le journal du début.
        noter(&base, "APRES001");
        assert!(!prise.tient(&source).unwrap(), "ce n'est plus le même journal");
    }

    /// Zotero 7 à 9 écrivent dans la base elle-même.
    #[test]
    fn sans_journal_wal_la_moindre_ecriture_fait_recommencer() {
        let (_dossier, base, source) = bibliotheque("PRAGMA journal_mode=DELETE;");
        std::thread::sleep(GRAIN);
        let prise = Prise::posee(&source).unwrap().expect("la base est au repos");
        assert!(prise.tient(&source).unwrap());
        noter(&base, "PENDANT1");
        assert!(!prise.tient(&source).unwrap());
    }
}
