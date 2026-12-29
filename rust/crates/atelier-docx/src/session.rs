//! Séance du panneau : le document reste ouvert en mémoire, chaque retouche
//! s'y applique et se confirme sans relire ni réécrire le .docx.
//!
//! - **Journal avant écriture.** Chaque retouche est ajoutée à un journal
//!   (`seance.jsonl`, dans le dossier d'historique du document, jamais à
//!   côté de lui) et forcée sur le disque AVANT la réponse. Rien de ce que
//!   le panneau a vu confirmé ne se perd sur un arrêt brutal : au démarrage
//!   du serveur, à l'ouverture, ou avant toute écriture par un autre (agent,
//!   autre processus : [`settle`] sous le verrou du document), un journal en
//!   avance sur le fichier est rejoué puis écrit.
//! - **Écriture coalescée.** Le .docx est réécrit après [`IDLE`] sans
//!   retouche, au plus tard [`MAX_WAIT`] après la première en attente, ou à
//!   la demande ([`Session::flush`]), toujours avec le contrôle complet
//!   (relecture, défauts que Word refuserait) et l'écriture atomique. Chaque
//!   retouche reste un pas d'annulation à part dans l'historique.
//! - **Dernier état sain.** Si le contrôle refuse l'état à écrire, on écrit
//!   le dernier état qui passe (les retouches suivantes sont retirées) ;
//!   l'erreur est rendue au prochain appel. Aucun fichier abîmé n'est écrit.
//! - **Deux écrivains.** L'agent (autre processus) écrit sous le même verrou
//!   après [`settle`]. La séance compare à chaque appel la date, la taille
//!   et l'inode du fichier : s'il a changé, elle le relit, et la retouche
//!   calculée sur l'ancienne révision échoue en conflit (409). Elle compare
//!   encore juste avant d'écrire : ce qu'un autre vient d'enregistrer n'est
//!   pas remplacé.
//! - **Réponses en delta.** [`Session::apply`] rend ce qui change dans le
//!   modèle (plages de paragraphes, suivis, commentaires…) par rapport à la
//!   révision précédente : quelques Ko au lieu de tout le modèle.
//!
//! Les révisions de la séance sont virtuelles (`s…-n`) tant que rien n'est
//! relu du disque : le panneau les renvoie, la séance les compare.

mod journal;
mod undo_model;

use journal::{OwnedJournal, archive_journal, drop_journal, journal_of, mark_flush, read_journal, set_aside};

use crate::history::{self, Chained, Origin};
use crate::lists::Num;
use crate::model::{Change, Comment, DocModel, Para};
use crate::ops::{self, Op};
use crate::{CONFLICT, Docx, DocxError, Result, Seen, Signature, Stamp, err, format, gist, lock_file, prepare, read_stamped, refuse_if_open_in_word, revision_of, stamp, write_known};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

/// Inactivité après laquelle les retouches en attente sont écrites.
pub const IDLE: Duration = Duration::from_millis(1500);
/// Attente maximale d'une retouche avant écriture, même en pleine frappe.
pub const MAX_WAIT: Duration = Duration::from_secs(10);
/// Au-delà, on écrit tout de suite.
const MAX_PENDING: usize = 200;
const JOURNAL: &str = "seance.jsonl";
const RESET: &str = "séance relue : ";

impl DocxError {
    /// La séance a dû revenir en arrière ou relire le disque : rien de ce
    /// que la retouche visait n'existe plus (à traiter comme un conflit).
    pub fn is_reset(&self) -> bool {
        self.0.starts_with(RESET)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "t", rename_all = "snake_case")]
enum Entry {
    /// Le fichier sur lequel les retouches qui suivent s'appliquent.
    Base {
        rev: String,
        path: String,
        at: String,
        #[serde(default)]
        stable_paragraphs: bool,
    },
    Op { op: Value, tracked: bool, author: String, initials: String, date: String, date_utc: String, rev: String },
    /// Écriture du fichier en cours, à cette révision.
    Flush { rev: String },
}

/// Verrou du document tenu le temps d'une portée.
struct Held<'a>(&'a File);

impl<'a> Held<'a> {
    fn new(f: &'a File) -> Result<Self> {
        f.lock()?;
        Ok(Held(f))
    }
}

impl Drop for Held<'_> {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

/// Un état de la séance pas encore écrit : celui d'après une retouche.
#[derive(Clone)]
struct Pending {
    docx: Docx,
    rev: String,
    label: String,
    author: String,
}

/// Range l'état d'après `op`. Celle qui complète la retouche d'avant
/// ([`Op::trails`]) prend sa place, sous son nom : ⌘Z les défait ensemble.
fn push(states: &mut Vec<Pending>, now: Pending, op: &Op) {
    match states.last_mut().filter(|_| op.trails()) {
        Some(last) => (last.docx, last.rev) = (now.docx, now.rev),
        None => states.push(now),
    }
}

/// Ce qu'une retouche rend au panneau.
#[derive(Debug)]
pub struct Applied {
    pub result: Value,
    pub revision: String,
    /// Changements du modèle depuis la révision envoyée (`base`).
    pub delta: Value,
}

/// Seules les révisions et les alertes non lues doivent survivre à
/// l'éviction du modèle. Aucun octet du paquet ou du document n'est gardé.
pub struct SessionReceipt {
    path: PathBuf,
    revision: String,
    disk: String,
    error: Option<String>,
}

impl SessionReceipt {
    pub fn error(&self) -> Option<&str> {
        self.error.as_deref()
    }
}

pub struct Session {
    path: PathBuf,
    lock: File,
    /// Le fichier tel que la séance l'a lu ou écrit en dernier.
    disk: Arc<Vec<u8>>,
    disk_rev: String,
    stamp: Option<Stamp>,
    docx: Docx,
    model: DocModel,
    undo_model: undo_model::ModelHistory,
    styles: Value,
    rev: String,
    nonce: String,
    counter: u64,
    pending: Vec<Pending>,
    journal: Option<OwnedJournal>,
    first_pending: Option<Instant>,
    last_change: Instant,
    last_use: Instant,
    /// Erreur à rendre au prochain appel (retour au dernier état sain).
    error: Option<String>,
}

/// L'historique ne fait jamais échouer une ouverture ni une relecture.
fn untold(path: &Path, e: DocxError) {
    eprintln!("atelier-docx : historique non tenu pour {} : {e}", path.display());
}

fn styles_of(docx: &mut Docx) -> Result<Value> {
    Ok(json!(format::styles(docx)?))
}

impl Session {
    /// Ouvre le document : refus si Word l'a ouvert, retouches d'une séance
    /// interrompue rejouées d'abord.
    pub fn open(path: &Path) -> Result<Session> {
        let path = path.canonicalize()?;
        let lock = lock_file(&path)?;
        let held = Held::new(&lock)?;
        refuse_if_open_in_word(&path)?;
        settle(&path)?;
        let (bytes, st) = read_stamped(&path)?;
        drop(held);
        let mut docx = Docx::from_shared(bytes.clone())?;
        let model = docx.model()?;
        let disk_rev = model.revision.clone();
        let styles = styles_of(&mut docx)?;
        // Word a pu l'enregistrer depuis la dernière séance : cet état-là
        // rejoint les versions du document, s'il en a déjà.
        let held = Held::new(&lock)?;
        if stamp(&path) == st {
            history::arrive(&path, &bytes, &disk_rev, false).unwrap_or_else(|e| untold(&path, e));
        }
        drop(held);
        let nonce = format!("s{:x}", SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        let now = Instant::now();
        Ok(Session {
            path,
            lock,
            disk: bytes,
            disk_rev: disk_rev.clone(),
            stamp: st,
            docx,
            model,
            undo_model: Default::default(),
            styles,
            rev: disk_rev,
            nonce,
            counter: 0,
            pending: Vec::new(),
            journal: None,
            first_pending: None,
            last_change: now,
            last_use: now,
            error: None,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Révision montrée au panneau.
    pub fn revision(&self) -> &str {
        &self.rev
    }

    pub fn model(&self) -> &DocModel {
        &self.model
    }

    pub fn styles(&self) -> &Value {
        &self.styles
    }

    /// Le document en mémoire (images d'un paragraphe…).
    pub fn docx_mut(&mut self) -> &mut Docx {
        &mut self.docx
    }

    pub fn pending(&self) -> usize {
        self.pending.len()
    }

    /// Une séance encore en écriture ne peut jamais être déchargée. Le
    /// modèle et les parties XML décompressées peuvent peser bien davantage
    /// que le .docx. Compter au moins les principaux vecteurs résidents sans
    /// parcourir tous les paragraphes à chaque tour du fil de fond.
    pub fn evictable_bytes(&self) -> Option<usize> {
        if !self.pending.is_empty() { return None; }
        let xml: usize = self.docx.parts.values().map(String::capacity).sum();
        let paragraphs = self.model.paragraphs.capacity() * std::mem::size_of::<crate::model::Para>();
        Some(self.disk.capacity() + xml + paragraphs + self.undo_model.bytes())
    }

    /// À conserver si l'éditeur affiche une révision virtuelle ou si une
    /// alerte doit encore lui être rendue. Ne suffit pas à rouvrir un fichier.
    pub fn receipt(&self) -> Option<SessionReceipt> {
        if !self.pending.is_empty() || (self.rev == self.disk_rev && self.error.is_none()) {
            return None;
        }
        Some(SessionReceipt {
            path: self.path.clone(),
            revision: self.rev.clone(),
            disk: self.disk_rev.clone(),
            error: self.error.clone(),
        })
    }

    /// N'accepter la révision de l'onglet rouvert que si le document lu
    /// correspond, octet pour octet, au fichier de la séance déchargée.
    pub fn resume(&mut self, previous: SessionReceipt) {
        if self.path != previous.path || !self.pending.is_empty() || self.rev != self.disk_rev {
            return;
        }
        if self.disk_rev == previous.disk {
            self.rev = previous.revision;
            self.model.revision.clone_from(&self.rev);
        }
        if self.error.is_none() {
            self.error = previous.error;
        }
    }

    /// Ce qu'Annuler et Rétablir feraient maintenant (`None` : rien).
    pub fn steps(&self) -> (Option<String>, Option<String>) {
        if let Some(last) = self.pending.last() {
            return (Some(last.label.clone()), None);
        }
        let h = history::status(&self.path, &self.disk_rev);
        (h.undo_label, h.redo_label)
    }

    /// Des retouches attendent et c'est le moment de les écrire.
    pub fn due(&self, now: Instant) -> bool {
        !self.pending.is_empty()
            && (now.duration_since(self.last_change) >= IDLE || self.first_pending.is_some_and(|t| now.duration_since(t) >= MAX_WAIT) || self.pending.len() >= MAX_PENDING)
    }

    /// Temps depuis le dernier appel du panneau.
    pub fn idle_for(&self, now: Instant) -> Duration {
        now.duration_since(self.last_use)
    }

    fn next_rev(&mut self) -> String {
        self.counter += 1;
        format!("{}-{}", self.nonce, self.counter)
    }

    /// Applique une retouche (`raw` : l'op JSON du panneau) en mémoire,
    /// l'ajoute au journal et rend le delta du modèle. `expected` : révision
    /// affichée par le panneau ; autre que celle de la séance = conflit.
    pub fn apply(&mut self, expected: Option<&str>, raw: &Value, tracked: bool, sig: &Signature) -> Result<Applied> {
        self.last_use = Instant::now();
        let lock = self.lock.try_clone()?;
        let _held = Held::new(&lock)?;
        refuse_if_open_in_word(&self.path)?;
        self.sync_locked()?;
        if let Some(e) = self.error.take() {
            return Err(DocxError(format!("{RESET}{e}")));
        }
        // Révision dépassée : conflit, sauf pour une retouche qui vise
        // toujours le même commentaire ou suivi (voir [`ops::still_aimed`]).
        if expected.is_some_and(|e| e != self.rev) && !ops::still_aimed(&self.model, raw) {
            return err(CONFLICT);
        }
        let op: Op = serde_json::from_value(raw.clone()).map_err(|e| DocxError(format!("retouche illisible : {e}")))?;
        let before = self.docx.clone();
        let edits = self.docx.edits();
        let result = match ops::apply(&mut self.docx, &op, tracked, sig) {
            Ok(v) => v,
            Err(e) => {
                self.docx = before;
                return Err(e);
            }
        };
        // Une retouche qui complète celle d'avant, déjà écrite : il est trop tard.
        if op.lapses() && self.pending.is_empty() {
            self.docx = before;
            return Ok(Applied { result: json!({"late": true}), revision: self.rev.clone(), delta: json!({"base": self.rev, "revision": self.rev}) });
        }
        let base = self.rev.clone();
        if self.docx.edits() == edits {
            return Ok(Applied { result, revision: base.clone(), delta: json!({"base": base, "revision": base}) });
        }
        // Le modèle se construit avant de confirmer : un paquet que l'on ne
        // sait plus lire n'est jamais confirmé.
        let rev = self.next_rev();
        let built = self.docx.model().and_then(|mut m| {
            m.revision = rev.clone();
            let styles = if self.docx.same_sheet(&before) { None } else { Some(styles_of(&mut self.docx)?) };
            Ok((m, styles))
        });
        let (model, styles) = match built {
            Ok(x) => x,
            Err(e) => {
                self.docx = before;
                return Err(e);
            }
        };
        let entry = Entry::Op {
            op: raw.clone(),
            tracked,
            author: sig.author.clone(),
            initials: sig.initials.clone(),
            date: sig.date.clone(),
            date_utc: sig.date_utc.clone(),
            rev: rev.clone(),
        };
        if let Err(e) = self.append(&entry) {
            self.docx = before;
            return Err(e);
        }
        let delta = delta(&self.model, &model, &self.styles, styles.as_ref().unwrap_or(&self.styles), &base);
        let previous = std::mem::replace(&mut self.model, model);
        self.undo_model.consider(previous, &self.model, &delta, self.pending.is_empty() && styles.is_none());
        if let Some(styles) = styles { self.styles = styles; }
        self.rev = rev.clone();
        push(&mut self.pending, Pending { docx: self.docx.clone(), rev: rev.clone(), label: op.label().to_string(), author: sig.author.clone() }, &op);
        let now = Instant::now();
        self.first_pending.get_or_insert(now);
        self.last_change = now;
        Ok(Applied { result, revision: rev, delta })
    }

    /// Ce que montrerait le document après cette retouche, sans la faire : rien
    /// n'est gardé ni écrit, et la révision reste la même.
    pub fn preview(&mut self, expected: Option<&str>, raw: &Value, tracked: bool, sig: &Signature) -> Result<Applied> {
        self.last_use = Instant::now();
        let lock = self.lock.try_clone()?;
        let _held = Held::new(&lock)?;
        self.sync_locked()?;
        if expected.is_some_and(|e| e != self.rev) {
            return err(CONFLICT);
        }
        let op: Op = serde_json::from_value(raw.clone()).map_err(|e| DocxError(format!("retouche illisible : {e}")))?;
        let mut tried = self.docx.clone();
        let result = ops::apply(&mut tried, &op, tracked, sig)?;
        let mut model = tried.model()?;
        model.revision = self.rev.clone();
        let styles = if tried.same_sheet(&self.docx) { &self.styles } else { &styles_of(&mut tried)? };
        let delta = delta(&self.model, &model, &self.styles, styles, &self.rev);
        Ok(Applied { result, revision: self.rev.clone(), delta })
    }

    fn append(&mut self, entry: &Entry) -> Result<()> {
        let base = self.pending.is_empty().then(|| Entry::Base {
            rev: self.disk_rev.clone(),
            path: self.path.to_string_lossy().into_owned(),
            at: crate::iso_now(),
            stable_paragraphs: true,
        });
        self.journal = Some(OwnedJournal::append(&self.path, base.as_ref(), entry)?);
        Ok(())
    }

    // Un rechargement suivi d'Annuler dans un autre processus peut ramener
    // le fichier aux mêmes octets alors que le journal a changé de mains.
    fn owns_pending(&self) -> Result<bool> {
        match &self.journal {
            Some(journal) => journal.owns(&self.path, &self.rev),
            None => Ok(self.pending.is_empty()),
        }
    }

    // Si un autre panneau a rejoué notre journal, la dernière retouche doit
    // être sur disque ou dans la chaîne active qui conduit au fichier lu.
    // Cette comparaison coûteuse n'intervient qu'après le transfert.
    fn replayed_elsewhere(&self, rev: &str) -> bool {
        let Ok(wanted) = self.docx.revision_of_bytes() else { return false };
        if wanted == rev {
            return true;
        }
        if rev == self.disk_rev {
            return false;
        }
        let log = history::load(&self.path);
        log.last == rev && log.undo.iter().any(|s| s.after == wanted && s.source == "panneau")
    }

    /// Le fichier a-t-il changé hors de la séance ? Alors on le relit (et
    /// l'on rend le delta du modèle), sinon `None`.
    pub fn sync(&mut self) -> Result<Option<Value>> {
        self.last_use = Instant::now();
        if stamp(&self.path) == self.stamp && self.owns_pending()? {
            return Ok(None);
        }
        let lock = self.lock.try_clone()?;
        let _held = Held::new(&lock)?;
        let base = self.rev.clone();
        let Some((old_model, old_styles)) = self.sync_locked()? else {
            return Ok(None);
        };
        Ok(Some(delta(&old_model, &self.model, old_styles.as_ref().unwrap_or(&self.styles), &self.styles, &base)))
    }

    /// Sous le verrou, rend le modèle précédent en cas de relecture.
    fn sync_locked(&mut self) -> Result<Option<(DocModel, Option<Value>)>> {
        // Deux serveurs peuvent avoir ouvert le même document avant la
        // première frappe. Ne jamais tronquer le journal de l’autre.
        if self.pending.is_empty() && journal_of(&self.path).try_exists()? {
            settle(&self.path)?;
        }
        let now = stamp(&self.path);
        let owned = self.owns_pending()?;
        if owned && now == self.stamp {
            return Ok(None);
        }
        let bytes = std::fs::read(&self.path)?;
        let rev = revision_of(&bytes);
        if owned && rev == self.disk_rev {
            self.stamp = now;
            return Ok(None);
        }
        if !self.pending.is_empty() && (owned || !self.replayed_elsewhere(&rev)) {
            if owned {
                set_aside(&self.path)?;
            } else if let Some(journal) = &mut self.journal {
                // Copier le descripteur gardé par cette séance, surtout pas
                // le fichier de la nouvelle séance qui porte le même nom.
                journal.archive(&self.path)?;
            } else {
                return err("le journal de cette séance n'est plus disponible");
            }
            self.error = Some(format!(
                "le document a été remplacé (Word ou un autre programme) alors que {} retouche(s) attendaient d'être écrites : elles sont gardées à part dans {} ; le document est relu.",
                self.pending.len(),
                history::dir_for(&self.path).display()
            ));
        }
        history::arrive(&self.path, &bytes, &rev, false).unwrap_or_else(|e| untold(&self.path, e));
        self.restart(Docx::from_bytes(bytes)?, now).map(Some)
    }

    /// Repart de `docx` et transfère l’ancien modèle au calcul du delta :
    /// annuler une frappe ne demande pas une copie de tous les paragraphes.
    fn restart(&mut self, mut docx: Docx, st: Option<Stamp>) -> Result<(DocModel, Option<Value>)> {
        docx.share_sheet(&mut self.docx)?;
        let model = docx.model()?;
        let rev = model.revision.clone();
        let previous_styles = if docx.same_sheet(&self.docx) {
            None
        } else {
            Some(std::mem::replace(&mut self.styles, styles_of(&mut docx)?))
        };
        let previous = std::mem::replace(&mut self.model, model);
        self.install(docx, st, rev);
        Ok((previous, previous_styles))
    }

    fn install(&mut self, docx: Docx, st: Option<Stamp>, rev: String) {
        self.disk = docx.bytes.clone();
        self.disk_rev = rev.clone();
        self.stamp = st;
        self.docx = docx;
        self.rev = rev;
        self.pending.clear();
        self.journal = None;
        self.undo_model.forget_pending();
        self.first_pending = None;
    }

    /// Écrit les retouches en attente (contrôle complet, écriture atomique,
    /// un pas d'historique par retouche). Word ouvert : rien n'est écrit,
    /// elles restent dans le journal.
    pub fn flush(&mut self) -> Result<()> {
        if self.pending.is_empty() {
            return Ok(());
        }
        let lock = self.lock.try_clone()?;
        let _held = Held::new(&lock)?;
        if crate::open_in_word(&self.path) {
            return Ok(());
        }
        self.sync_locked()?;
        if self.pending.is_empty() {
            return Ok(());
        }
        self.write_pending()
    }

    /// Sous le verrou, le fichier venant d'être comparé : écrit ce qui attend.
    fn write_pending(&mut self) -> Result<()> {
        let written = match write_states(&self.path, self.seen(), &self.pending) {
            // Un autre l'a enregistré pendant le contrôle : son fichier reste,
            // et la séance le relit.
            Err(e) if e.is_conflict() => {
                // L'écriture a comparé les octets. Même si les dates sont
                // restées identiques, la relecture doit aller jusqu'au bout.
                self.stamp = None;
                return self.sync_locked().map(drop);
            }
            written => written?,
        };
        let n = self.pending.len();
        match written {
            Some((k, mut fresh, model, own)) => {
                if k < n {
                    let kept = &self.pending[k - 1];
                    self.error = Some(format!(
                        "« {} » aurait laissé un défaut que Word refuserait : {} retouche(s) retirée(s), le document est revenu au dernier état sain ; elles sont gardées à part dans {}.",
                        self.pending[k].label,
                        n - k,
                        history::dir_for(&self.path).display()
                    ));
                    self.rev = kept.rev.clone();
                    let mut model = model;
                    model.revision = self.rev.clone();
                    self.model = model;
                    self.undo_model.forget_pending();
                } else {
                    self.undo_model.confirm(&self.disk_rev, &self.model, model);
                }
                self.disk = fresh.bytes.clone();
                self.disk_rev = fresh.revision();
                fresh.share_sheet(&mut self.docx)?;
                if !fresh.same_sheet(&self.docx) {
                    self.styles = styles_of(&mut fresh)?;
                }
                self.docx = fresh;
                self.stamp = own;
                self.pending.clear();
                self.journal = None;
                self.first_pending = None;
            }
            None => {
                self.error = Some(format!("aucune des {n} retouche(s) en attente ne passait le contrôle : le document est revenu à la version enregistrée."));
                set_aside(&self.path)?;
                let (bytes, st) = read_stamped(&self.path)?;
                self.restart(Docx::from_shared(bytes)?, st)?;
            }
        }
        Ok(())
    }

    /// Annule (ou rétablit) la dernière retouche d'Atelier, la sienne ou
    /// celle de l'agent. `expected` : révision affichée par le panneau.
    /// Rend ce qui a été annulé et le delta du modèle.
    pub fn undo(&mut self, expected: &str, redo: bool) -> Result<(String, Value)> {
        self.replace(expected, |s| history::step_back(&s.path, s.seen(), redo).map(|(done, docx, own)| (done.label, docx, own)))
    }

    /// Remet le document dans l'état de cette version (révision et date) : un
    /// pas de plus, que [`Session::undo`] annule. Rend ce qui a été fait et le
    /// delta du modèle.
    pub fn restore(&mut self, expected: &str, version: (&str, &str), author: &str) -> Result<(String, Value)> {
        self.replace(expected, |s| history::go_back(&s.path, s.seen(), version, author))
    }

    /// Écrit ce qui attend, puis laisse `f` remplacer le document par un état
    /// de son historique. Rien ne bouge si le panneau n'affiche pas le
    /// document tel qu'il est vraiment.
    fn replace(&mut self, expected: &str, f: impl FnOnce(&Session) -> Result<(String, Docx, Option<Stamp>)>) -> Result<(String, Value)> {
        self.last_use = Instant::now();
        // Une fois écrite, chaque retouche est un pas de l'historique.
        self.flush()?;
        let lock = self.lock.try_clone()?;
        let _held = Held::new(&lock)?;
        refuse_if_open_in_word(&self.path)?;
        // Relu avant de comparer : sinon ⌘Z annulerait une retouche de
        // l'agent que le panneau n'a pas encore vue.
        self.sync_locked()?;
        if let Some(e) = self.error.take() {
            return Err(DocxError(format!("{RESET}{e}")));
        }
        if self.rev != expected || !self.pending.is_empty() {
            return err(CONFLICT);
        }
        // Le fichier est celui que la séance tient : inutile de le relire.
        let (label, mut docx, own) = f(self)?;
        // La nouvelle révision a déjà été vérifiée et le fichier remplacé.
        // Seule la reconstruction du modèle peut être économisée.
        docx.share_sheet(&mut self.docx)?;
        let rev = docx.revision();
        if docx.same_sheet(&self.docx)
            && let Some(d) = self.undo_model.swap(&self.disk_rev, &rev, &mut self.model)
        {
            self.install(docx, own, rev);
            return Ok((label, d));
        }
        let (model, styles) = self.restart(docx, own)?;
        Ok((label, delta(&model, &self.model, styles.as_ref().unwrap_or(&self.styles), &self.styles, expected)))
    }

    /// Le fichier, tel que la séance l'a lu ou écrit.
    fn seen(&self) -> Seen<'_> {
        Seen { bytes: &self.disk, rev: &self.disk_rev }
    }

    /// Révision du fichier, une fois les retouches en attente écrites.
    pub fn disk_revision(&self) -> &str {
        &self.disk_rev
    }

    /// Consulter l’alerte sans la consommer, y compris lors d’un envoi en
    /// arrière-plan dont la réponse peut ne plus avoir de destinataire.
    pub fn pending_error(&self) -> Option<&str> {
        self.error.as_deref()
    }

    /// Erreur en attente (retour au dernier état sain), rendue une fois.
    pub fn take_error(&mut self) -> Option<String> {
        self.error.take()
    }
}

/// Écrit le dernier état de `states` qui passe le contrôle (du plus récent
/// au plus ancien) et note chaque état jusqu'à lui dans l'historique. Rend
/// le nombre d'états gardés, le document écrit, son modèle et l'identité de
/// son fichier ; `None` si aucun ne passe. Sous le verrou du document.
fn write_states(path: &Path, disk: Seen, states: &[Pending]) -> Result<Option<(usize, Docx, DocModel, Option<Stamp>)>> {
    let mut chosen = None;
    for k in (1..=states.len()).rev() {
        match prepare(&states[k - 1].docx, disk.bytes, disk.rev) {
            Ok((fresh, model)) => {
                chosen = Some((k, fresh, model));
                break;
            }
            Err(e) => eprintln!("atelier-docx : séance de {} : état {k} refusé : {e}", path.display()),
        }
    }
    let Some((k, fresh, model)) = chosen else { return Ok(None) };
    let rev = fresh.revision();
    mark_flush(path, &rev, k < states.len())?;
    // Un pas d'annulation par retouche : les états intermédiaires, jamais
    // allés sur le disque, sont reconstitués depuis la mémoire.
    let mut bytes: Vec<Vec<u8>> = Vec::with_capacity(k);
    for st in &states[..k - 1] {
        bytes.push(st.docx.to_bytes()?);
    }
    let own = write_known(path, &fresh, disk, |old| {
        let mut before = old;
        states[..k].iter().enumerate().map(|(i, st)| {
            let (bytes, rev) = if i + 1 == k { (fresh.original_bytes(), rev.clone()) } else { (bytes[i].as_slice(), revision_of(&bytes[i])) };
            let gist = gist::between(before, &st.docx);
            before = &st.docx;
            Chained { bytes, rev, origin: Origin { source: "panneau", author: &st.author, label: &st.label }, gist }
        }).collect()
    })?;
    drop_journal(path);
    Ok(Some((k, fresh, model, own)))
}

/// Rejoue et écrit les retouches d'une séance restées dans le journal
/// (arrêt brutal, ou séance d'un autre processus), si le fichier est encore
/// celui sur lequel elles s'appliquent. Sinon le journal est mis de côté.
/// Appelé sous le verrou du document.
pub fn settle(path: &Path) -> Result<()> {
    // Word a le document ouvert : rien n'est écrit (son prochain
    // enregistrement l'écraserait) ; le journal attend.
    if crate::open_in_word(path) {
        return Ok(());
    }
    let Some((entries, partial)) = read_journal(path)? else { return Ok(()) };
    let ops: Vec<&Entry> = entries.iter().filter(|e| matches!(e, Entry::Op { .. })).collect();
    let bytes = Arc::new(std::fs::read(path)?);
    let rev = revision_of(&bytes);
    let base = entries.iter().find_map(|e| if let Entry::Base { rev, .. } = e { Some(rev.clone()) } else { None });
    let flushed = matches!(entries.last(), Some(Entry::Flush { rev: r }) if *r == rev);
    if ops.is_empty() || flushed {
        if partial { set_aside(path)? } else { drop_journal(path) }
        return Ok(());
    }
    if base.as_deref() != Some(rev.as_str()) {
        eprintln!("atelier-docx : {} a changé depuis la séance interrompue : journal mis de côté", path.display());
        set_aside(path)?;
        return Ok(());
    }
    let mut docx = Docx::from_shared(bytes.clone())?;
    docx.legacy_edits = matches!(entries.first(), Some(Entry::Base { stable_paragraphs: false, .. }));
    let mut states: Vec<Pending> = Vec::new();
    let mut set_aside_after = partial;
    for e in ops {
        let Entry::Op { op, tracked, author, initials, date, date_utc, rev } = e else { continue };
        let sig = Signature { author: author.clone(), initials: initials.clone(), date: date.clone(), date_utc: date_utc.clone() };
        let parsed: Option<Op> = serde_json::from_value(op.clone()).ok();
        let Some(parsed) = parsed else {
            set_aside_after = true;
            break;
        };
        // Rejouée à l'identique, une retouche ne devrait pas échouer : sinon
        // on garde ce qui précède (le journal entier est mis de côté).
        if ops::apply(&mut docx, &parsed, *tracked, &sig).is_err() {
            set_aside_after = true;
            break;
        }
        push(&mut states, Pending { docx: docx.clone(), rev: rev.clone(), label: parsed.label().to_string(), author: author.clone() }, &parsed);
    }
    if states.is_empty() {
        set_aside(path)?;
        return Ok(());
    }
    if set_aside_after {
        archive_journal(path)?;
        eprintln!("atelier-docx : journal partiellement rejoué pour {}, copie intégrale conservée", path.display());
    }
    match write_states(path, Seen { bytes: &bytes, rev: &rev }, &states) {
        Ok(Some(_)) => Ok(()),
        Err(e) if !e.is_conflict() => Err(e),
        // Aucun état ne passe, ou un autre vient d'enregistrer le document.
        _ => {
            set_aside(path)?;
            Ok(())
        }
    }
}

/// Au démarrage : rejoue les séances interrompues de tous les documents.
pub fn recover_all() {
    let Ok(dirs) = std::fs::read_dir(history::root()) else { return };
    for d in dirs.flatten() {
        let j = d.path().join(JOURNAL);
        use std::io::{BufRead, BufReader};
        let Ok(file) = File::open(&j) else { continue };
        let Some(Ok(first)) = BufReader::new(file).lines().next() else { continue };
        let Ok(Entry::Base { path, .. }) = serde_json::from_str(&first) else { continue };
        let path = PathBuf::from(path);
        if !path.is_file() {
            continue;
        }
        let Ok(lock) = lock_file(&path) else { continue };
        let Ok(_held) = Held::new(&lock) else { continue };
        if let Err(e) = settle(&path) {
            eprintln!("atelier-docx : séance interrompue de {} non rejouée : {e}", path.display());
        }
    }
}

/// Une Entrée décale le rang de tout ce qui suit : les paragraphes du corps
/// au rang `from` et après ont avancé de `by`, et leurs tableaux de `tables`
/// (un tableau supprimé avant eux : −1).
#[derive(Clone, Copy)]
struct Shift {
    from: usize,
    by: isize,
    tables: i64,
}

/// `p12` → `p13` ; toute autre référence (note, en-tête) ne bouge pas.
fn moved(id: &str, s: Shift) -> Option<String> {
    let n: usize = id.strip_prefix('p')?.parse().ok()?;
    (n >= s.from).then(|| format!("p{}", n as isize + s.by))
}

fn same_ref(a: &Option<String>, b: &Option<String>, s: Shift) -> bool {
    match (a, b) {
        (Some(x), Some(y)) => if s.by == 0 { x == y } else { moved(x, s).map_or(x == y, |m| m == *y) },
        _ => a == b,
    }
}

/// Le même numéro de liste, à son compte près : ce que [`recount`] renvoie à part.
fn same_num(a: &Option<Num>, b: &Option<Num>) -> bool {
    let (Some(a), Some(b)) = (a, b) else { return a.is_none() && b.is_none() };
    let Num { id, level, label: _, bullet, styled, format, scheme, read: _, original: _, suffix, align, tab, b: bold, i, caps, size, font, color } = a;
    *id == b.id
        && *level == b.level
        && *bullet == b.bullet
        && *styled == b.styled
        && *format == b.format
        && *scheme == b.scheme
        && *suffix == b.suffix
        && *align == b.align
        && *tab == b.tab
        && *bold == b.b
        && *i == b.i
        && *caps == b.caps
        && *size == b.size
        && *font == b.font
        && *color == b.color
}

/// `[rang, numéro, en Lecture, en Original]` du paragraphe de `b` gardé de `a`
/// mais compté autrement ; `None` s'il garde son numéro.
fn recount(a: &Para, b: &Para, rank: usize) -> Option<Value> {
    let (x, y) = (a.num.as_ref()?, b.num.as_ref()?);
    (x.label != y.label || x.read != y.read || x.original != y.original).then(|| json!([rank, y.label, y.read, y.original]))
}

/// Deux paragraphes identiques, `by` rangs et `tables` tableaux plus loin :
/// leur `id` (`p<rang>`) et la légende d'une figure, sa voisine, avancent
/// ensemble. Leur numéro de liste peut compter autrement ([`recount`]).
fn same_para(a: &Para, b: &Para, by: isize, tables: i64) -> bool {
    // Déstructuré : un champ ajouté à `Para` ne compile pas tant qu'il n'est pas comparé ici.
    let Para { id: _, para_id, style, heading, num, align, cell, no_read, no_original, mark_change, text, segments, mark, look, shapes, figure, frame, legend, anchors, toc } = a;
    let caption = |p: &Option<crate::figure::FigureBlock>| p.as_ref().map(|f| f.caption.clone());
    *para_id == b.para_id
        && *text == b.text
        && *segments == b.segments
        && *style == b.style
        && *heading == b.heading
        && same_num(num, &b.num)
        && *align == b.align
        && cell.map(|[t, r, c]| (i64::from(t) + tables, r, c)) == b.cell.map(|[t, r, c]| (i64::from(t), r, c))
        && (*no_read, *no_original) == (b.no_read, b.no_original)
        && *mark_change == b.mark_change
        && *mark == b.mark
        && *look == b.look
        && *shapes == b.shapes
        && *frame == b.frame
        && *legend == b.legend
        && *anchors == b.anchors
        && *toc == b.toc
        && match (caption(figure), caption(&b.figure)) {
            (Some(x), Some(y)) => same_ref(&x, &y, Shift { from: 0, by, tables }),
            (x, y) => x == y,
        }
}

/// Le même paragraphe, où un numéro a pu changer, ou qu'on s'est mis à citer :
/// un geste sur une figure en touche d'un bout à l'autre du document. De même, un
/// titre qu'on récrit change sa ligne dans la table des matières.
fn recounted(a: &Para, b: &Para, tables: i64) -> bool {
    if a.toc.is_some() || b.toc.is_some() {
        return a.toc == b.toc;
    }
    let counts = |p: &Para| p.segments.iter().any(|s| s.series.is_some() || s.refers.is_some());
    let bare = |p: &Para| p.text.chars().filter(|c| !c.is_ascii_digit()).collect::<String>();
    a.para_id == b.para_id
        && a.cell.map(|[t, r, c]| (i64::from(t) + tables, r, c)) == b.cell.map(|[t, r, c]| (i64::from(t), r, c))
        && (counts(a) || counts(b) || a.anchors != b.anchors)
        && (a.para_id.is_some() || bare(a) == bare(b))
}

/// Ce qui remplace `a` par `b` : `[début, retirés, ajoutés]` (préfixe et
/// suffixe communs ôtés), ou `None` si rien ne change.
fn span<T>(a: &[T], b: &[T], head: impl Fn(&T, &T) -> bool, tail: impl Fn(&T, &T) -> bool) -> Option<[usize; 3]> {
    let start = a.iter().zip(b).take_while(|(x, y)| head(x, y)).count();
    if start == a.len() && start == b.len() {
        return None;
    }
    let end = a[start..].iter().rev().zip(b[start..].iter().rev()).take_while(|(x, y)| tail(x, y)).count();
    Some([start, a.len() - start - end, b.len() - start - end])
}

fn splice<T: Serialize>(b: &[T], [start, remove, insert]: [usize; 3]) -> Value {
    json!({"start": start, "remove": remove, "insert": &b[start..start + insert]})
}

/// Delta du modèle `a` (révision `base`) au modèle `b` : les listes longues
/// (paragraphes, suivis, commentaires, tableaux) en plages à remplacer, le
/// reste en entier quand il change. Quand des paragraphes s'ajoutent ou s'en
/// vont, `shift` (`{from, by, tables}`) dit de combien avancent les rangs qui
/// suivent, partout où ils sont cités : les paragraphes eux-mêmes, la légende
/// d'une figure, les suivis et les commentaires ; et ceux des tableaux.
/// `labels` recompte de même les listes : un titre numéroté de plus change le
/// numéro de tous les suivants, pas leur texte. Une Entrée au début d'une
/// thèse tient ainsi en quelques Ko. `renumbered` (`[rang, paragraphe]`) porte
/// ceux où une légende ou un renvoi a changé de numéro, loin du geste.
pub fn delta(a: &DocModel, b: &DocModel, styles_a: &Value, styles_b: &Value, base: &str) -> Value {
    let mut d = json!({"base": base, "revision": b.revision});
    let by = b.paragraphs.len() as isize - a.paragraphs.len() as isize;
    let last_table = |m: &DocModel| m.paragraphs.iter().rev().find_map(|p| p.cell).map_or(0, |[t, ..]| i64::from(t));
    let tables = last_table(b) - last_table(a);
    let mut shift = Shift { from: a.paragraphs.len(), by, tables };
    let alike = |x: &Para, y: &Para, by, tables| same_para(x, y, by, tables) || recounted(x, y, tables);
    let changed = span(&a.paragraphs, &b.paragraphs, |x, y| alike(x, y, 0, 0), |x, y| alike(x, y, by, tables));
    if let Some(s) = changed {
        shift.from = s[0] + s[1];
        d["paragraphs"] = splice(&b.paragraphs, s);
        if by != 0 || tables != 0 {
            d["shift"] = json!({"from": shift.from, "by": by, "tables": tables});
        }
    }
    let [start, remove, insert] = changed.unwrap_or([a.paragraphs.len(), 0, 0]);
    let kept = a.paragraphs[..start].iter().chain(&a.paragraphs[start + remove..]);
    let ranks = (0..start).chain(start + insert..b.paragraphs.len());
    let (mut labels, mut renumbered) = (Vec::new(), Vec::new());
    for (x, k) in kept.zip(ranks) {
        let y = &b.paragraphs[k];
        let (by, tables) = if k < start { (0, 0) } else { (by, tables) };
        if recounted(x, y, tables) && !same_para(x, y, by, tables) {
            renumbered.push(json!([k, y]));
        } else {
            labels.extend(recount(x, y, k));
        }
    }
    if !labels.is_empty() {
        d["labels"] = json!(labels);
    }
    if !renumbered.is_empty() {
        d["renumbered"] = json!(renumbered);
    }
    let change = |x: &Change, y: &Change| {
        let Change { id, kind, author, date, paragraph, text, group } = x;
        *id == y.id && *kind == y.kind && *author == y.author && *date == y.date && same_ref(paragraph, &y.paragraph, shift) && *text == y.text && *group == y.group
    };
    if let Some(s) = span(&a.changes, &b.changes, change, change) {
        d["changes"] = splice(&b.changes, s);
    }
    if let Some(s) = span(&a.tables, &b.tables, |x, y| x == y, |x, y| x == y) {
        d["tables"] = splice(&b.tables, s);
    }
    let comment = |x: &Comment, y: &Comment| {
        let Comment { id, author, initials, date, text, parent, done, paragraph, quote } = x;
        *id == y.id && *author == y.author && *initials == y.initials && *date == y.date && *text == y.text && *parent == y.parent && *done == y.done
            && same_ref(paragraph, &y.paragraph, shift) && *quote == y.quote
    };
    if let Some(s) = span(&a.comments, &b.comments, comment, comment) {
        d["comments"] = splice(&b.comments, s);
    }
    if a.notes != b.notes {
        d["notes"] = json!(b.notes);
    }
    if a.headers != b.headers {
        d["headers"] = json!(b.headers);
    }
    if a.authors != b.authors {
        d["authors"] = json!(b.authors);
    }
    if a.other_parts != b.other_parts {
        d["other_parts"] = json!(b.other_parts);
    }
    if a.page != b.page {
        d["page"] = json!(b.page);
    }
    if a.sections != b.sections {
        d["sections"] = json!(b.sections);
    }
    if a.compat != b.compat {
        d["compat"] = json!(b.compat);
    }
    if a.table_styles != b.table_styles {
        d["table_styles"] = json!(b.table_styles);
    }
    if a.tocs != b.tocs {
        d["tocs"] = json!(b.tocs);
    }
    if a.words != b.words {
        d["words"] = json!(b.words);
    }
    if a.captions != b.captions {
        d["captions"] = json!(b.captions);
    }
    if styles_a != styles_b {
        d["styles"] = styles_b.clone();
    }
    d
}

/// Applique un delta à un modèle en JSON (tel que le panneau le reçoit) ;
/// `None` si le delta ne part pas de sa révision. Sert aux tests ; le
/// panneau fait de même en TypeScript.
pub fn apply_delta(model: &Value, d: &Value) -> Option<Value> {
    if model.get("revision")? != d.get("base")? {
        return None;
    }
    let mut m = model.clone();
    let shift = d.get("shift").and_then(|s| Some(Shift { from: s.get("from")?.as_u64()? as usize, by: s.get("by")?.as_i64()? as isize, tables: s.get("tables")?.as_i64()? }));
    // Un rang cité par `at` avance avec les autres.
    let advance = |at: Option<&mut Value>, s: Shift| {
        if let Some(v) = at && let Some(id) = v.as_str().and_then(|id| moved(id, s)) {
            *v = json!(id);
        }
    };
    if let Some(s) = shift {
        for p in m.get_mut("paragraphs")?.as_array_mut()?.iter_mut().skip(s.from) {
            advance(p.get_mut("id"), s);
            advance(p.pointer_mut("/figure/caption"), Shift { from: 0, ..s });
            if let Some(t) = p.pointer_mut("/cell/0") {
                *t = json!(t.as_i64()? + s.tables);
            }
        }
        for key in ["changes", "comments"] {
            for c in m.get_mut(key)?.as_array_mut()? {
                advance(c.get_mut("paragraph"), s);
            }
        }
    }
    if d.get("tables").is_some() && m.get("tables").is_none() {
        m["tables"] = json!([]);
    }
    for key in ["paragraphs", "changes", "comments", "tables"] {
        if let Some(s) = d.get(key) {
            let list = m.get_mut(key)?.as_array_mut()?;
            let start = s.get("start")?.as_u64()? as usize;
            let remove = s.get("remove")?.as_u64()? as usize;
            if start + remove > list.len() {
                return None;
            }
            let insert = s.get("insert")?.as_array()?.clone();
            list.splice(start..start + remove, insert);
        }
    }
    if let Some(labels) = d.get("labels") {
        for l in labels.as_array()? {
            let num = m.pointer_mut(&format!("/paragraphs/{}/num", l.get(0)?.as_u64()?))?.as_object_mut()?;
            for (key, v) in ["label", "read", "original"].iter().zip(&l.as_array()?[1..]) {
                match v {
                    Value::Null => num.remove(*key),
                    v => num.insert(key.to_string(), v.clone()),
                };
            }
        }
    }
    for r in d.get("renumbered").and_then(Value::as_array).into_iter().flatten() {
        *m.get_mut("paragraphs")?.get_mut(r.get(0)?.as_u64()? as usize)? = r.get(1)?.clone();
    }
    for key in ["notes", "headers", "authors", "other_parts", "page", "compat", "styles", "table_styles", "words", "captions", "tocs"] {
        if let Some(v) = d.get(key) {
            m[key] = v.clone();
        }
    }
    m["revision"] = d["revision"].clone();
    Some(m)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arret_apres_remplacement_conserve_aussi_les_gestes_refuses() {
        history::set_root(std::env::temp_dir().join(format!("atelier-docx-seance-unit-{}", std::process::id())));
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("interrompu.docx");
        std::fs::write(&path, crate::new::create(crate::new::Template::Article).unwrap()).unwrap();
        let mut s = Session::open(&path).unwrap();
        for word in ["Gardé ", "Retiré "] {
            s.apply(None, &json!({"op": "insert", "paragraph": "p0", "at": 0, "with": word}), true, &Signature::now("Thierry")).unwrap();
        }
        // Simule la validation du seul premier état et l’arrêt juste après
        // l’écriture, avant que write_states ait retiré le journal.
        let path = s.path.clone();
        let journal = journal_of(&path);
        let original = std::fs::read(&journal).unwrap();
        let first = s.pending[0].docx.to_bytes().unwrap();
        mark_flush(&path, &revision_of(&first), true).unwrap();
        std::fs::write(&path, first).unwrap();
        drop(s);
        let resumed = Session::open(&path).unwrap();
        assert!(resumed.model().paragraphs[0].text.starts_with("Gardé "));
        assert!(!journal.exists());
        assert!(std::fs::read_dir(history::dir_for(&path)).unwrap().flatten().any(|f|
            f.file_name().to_string_lossy().starts_with("seance-mise-de-cote-")
                && std::fs::read(f.path()).unwrap() == original));
    }

    #[test]
    fn un_etat_qui_ajouterait_un_defaut_n_est_jamais_ecrit() {
        history::set_root(std::env::temp_dir().join(format!("atelier-docx-seance-unit-{}", std::process::id())));
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.docx");
        std::fs::write(&path, crate::new::create(crate::new::Template::Article).unwrap()).unwrap();
        let rev0 = revision_of(&std::fs::read(&path).unwrap());
        let mut s = Session::open(&path).unwrap();
        let sig = Signature::now("Thierry");
        let a = s.apply(Some(&rev0), &json!({"op": "insert", "paragraph": "p0", "at": 0, "with": "Sain "}), true, &sig).unwrap();
        // Un état abîmé (borne de commentaire orpheline) arrive ensuite.
        let mut bad = s.docx.clone();
        let xml = bad.document_xml().replacen("<w:body>", "<w:body><w:p><w:commentRangeStart w:id=\"9999\"/></w:p>", 1);
        bad.set_part(crate::DOCUMENT, xml);
        s.pending.push(Pending { docx: bad, rev: "abime".into(), label: "geste abîmé".into(), author: "Thierry".into() });
        s.rev = "abime".into();
        let before = std::fs::read(journal_of(&s.path)).unwrap();
        s.flush().unwrap();
        assert!(std::fs::read_dir(history::dir_for(&s.path)).unwrap().flatten().any(|f|
            f.file_name().to_string_lossy().starts_with("seance-mise-de-cote-")
                && std::fs::read(f.path()).unwrap() == before));
        let on_disk = Docx::open(&path).unwrap().model().unwrap();
        assert!(on_disk.paragraphs[0].text.starts_with("Sain "), "le dernier état sain est écrit");
        assert!(!Docx::open(&path).unwrap().document_xml().contains("9999"));
        assert_eq!(s.revision(), a.revision);
        assert!(s.pending_error().unwrap().contains("geste abîmé"));
        let e = s.apply(Some("abime"), &json!({"op": "insert", "paragraph": "p0", "at": 0, "with": "x"}), true, &sig).unwrap_err();
        assert!(e.is_reset() && e.0.contains("geste abîmé"), "{e}");
        assert!(s.pending_error().is_none());
    }

    /// Entre le moment où la séance compare le fichier et celui où elle le
    /// remplace, un autre programme a le temps de l'enregistrer.
    #[test]
    fn ce_qu_un_autre_enregistre_pendant_l_ecriture_n_est_pas_efface() {
        history::set_root(std::env::temp_dir().join(format!("atelier-docx-seance-unit-{}", std::process::id())));
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pendant.docx");
        std::fs::write(&path, crate::new::create(crate::new::Template::Article).unwrap()).unwrap();
        let on_disk = || revision_of(&std::fs::read(&path).unwrap());
        let outside = |title: &str| {
            let mut docx = Docx::open(&path).unwrap();
            let xml = docx.document_xml().replacen("<w:body>", &format!("<w:body><w:p><w:r><w:t>{title}</w:t></w:r></w:p>"), 1);
            docx.set_part(crate::DOCUMENT, xml);
            docx.save(&path).unwrap();
            on_disk()
        };
        let sig = Signature::now("Thierry");
        let write = |s: &mut Session, text: &str| {
            let rev = s.revision().to_string();
            s.apply(Some(&rev), &json!({"op": "insert", "paragraph": "p0", "at": 0, "with": text}), true, &sig).unwrap();
        };
        let mut s = Session::open(&path).unwrap();
        write(&mut s, "Un. ");
        s.flush().unwrap();
        assert_eq!(s.stamp, stamp(&s.path), "l'identité relevée avant le renommage est celle du fichier");

        write(&mut s, "Deux. ");
        let word = outside("Pendant l'écriture");
        s.write_pending().unwrap();
        assert_eq!(on_disk(), word);
        assert_eq!((s.model().paragraphs[0].text.as_str(), s.pending()), ("Pendant l'écriture", 0), "la séance l'a relu");
        assert!(s.take_error().unwrap().contains("1 retouche(s) attendaient d'être écrites : elles sont gardées à part"));
        assert!(history::keeps(&path, &word));

        write(&mut s, "Trois. ");
        s.flush().unwrap();
        let first = crate::trail::list(&path, s.disk_revision(), 100).rows.pop().unwrap();
        let steps = history::load(&path).undo.len();
        for back in [None, Some((first.rev.as_str(), first.at.as_str()))] {
            let rev = s.revision().to_string();
            let word = std::cell::RefCell::default();
            let e = s.replace(&rev, |s| {
                word.replace(outside("Pendant le retour"));
                match back {
                    None => history::step_back(&s.path, s.seen(), false).map(|(done, docx, own)| (done.label, docx, own)),
                    Some(version) => history::go_back(&s.path, s.seen(), version, "Thierry"),
                }
            }).unwrap_err();
            assert!(e.is_conflict(), "{e}");
            assert_eq!(on_disk(), word.take());
            assert_eq!(history::load(&path).undo.len(), steps, "rien n'est annulé");
            assert!(s.sync().unwrap().is_some());
            write(&mut s, "Encore. ");
            s.flush().unwrap();
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1, "pas de fichier temporaire oublié");
    }
}
