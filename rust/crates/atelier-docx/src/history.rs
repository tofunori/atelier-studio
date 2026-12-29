//! Historique sur disque de chaque document : les piles annuler / rétablir,
//! qui survivent à la relance d'Atelier et couvrent aussi les retouches de
//! l'agent, et les versions reçues de l'extérieur (l'original, puis chaque
//! nouvelle ronde).
//!
//! Tout vit HORS du dossier du document (jamais à côté de la thèse) :
//! `~/Library/Application Support/atelier-studio/docx-historique/<empreinte
//! du chemin>/`. On y trouve `journal.json` (ce module), le fil de toutes les
//! versions ([`crate::trail`]) et les états eux-mêmes, gardés par parties
//! (`states`). Les écritures se font sous le verrou du document.
//!
//! Rien de ce qui compte ne se perd : chaque version reçue et le dernier état
//! de chaque version restent pour toujours ; un journal illisible est mis de
//! côté, jamais remplacé à vide ; aucun historique n'est jeté parce que son
//! document a disparu ; un document déplacé retrouve le sien par son contenu.

use crate::gist::Gist;
use crate::trail::{self, Kind, Moment};
use crate::{Docx, DocxError, Result, Seen, Stamp, err, revision_of, states, write_atomic_as};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::RwLock;

/// Pas d'annulation gardés par document, et le poids maximal de leurs copies
/// entières (celles d'avant les états par parties).
const MAX_STEPS: usize = 60;
const MAX_STEP_BYTES: u64 = 600 * 1024 * 1024;

static ROOT: RwLock<Option<PathBuf>> = RwLock::new(None);

/// Dossier racine des historiques (tests, ou réglage de l'app).
pub fn set_root(dir: PathBuf) {
    *ROOT.write().unwrap_or_else(|e| e.into_inner()) = Some(dir);
}

/// `ATELIER_DOCX_HISTORY`, sinon le dossier de l'app dans
/// ~/Library/Application Support (macOS) ou ~/.local/share.
pub fn root() -> PathBuf {
    if let Some(r) = ROOT.read().unwrap_or_else(|e| e.into_inner()).clone() {
        return r;
    }
    if let Some(d) = std::env::var_os("ATELIER_DOCX_HISTORY").filter(|d| !d.is_empty()) {
        return PathBuf::from(d);
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    match home {
        Some(h) if cfg!(target_os = "macos") => h.join("Library/Application Support/atelier-studio/docx-historique"),
        Some(h) => std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|| h.join(".local/share")).join("atelier-studio/docx-historique"),
        None => std::env::temp_dir().join("atelier-studio-docx-historique"),
    }
}

/// Qui a fait une retouche, et laquelle (pour « Annulé : … »).
#[derive(Clone, Debug)]
pub struct Origin<'a> {
    /// `panneau`, `agent`, `atelier`…
    pub source: &'a str,
    pub author: &'a str,
    pub label: &'a str,
}

impl Origin<'_> {
    pub const UNKNOWN: Origin<'static> = Origin { source: "atelier", author: "", label: "retouche" };
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Step {
    /// Révision du fichier après la retouche.
    pub after: String,
    /// Révision d'avant, à remettre pour annuler.
    pub before: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub at: String,
    /// Le fil des versions en répond aussi (faux : pas noté par un Atelier
    /// d'avant le fil, à y verser).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub logged: bool,
}

/// Une version arrivée de l'extérieur (Word, un nouveau tour du relecteur),
/// copiée avant la première retouche d'Atelier.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Base {
    pub revision: String,
    pub at: String,
    pub bytes: u64,
}

/// Un état du document gardé pour toujours (fin d'une séance dans Atelier,
/// avant que Word ou un nouveau tour ne le remplace).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Milestone {
    pub revision: String,
    pub at: String,
    /// `seance` : dernier état laissé par Atelier.
    pub kind: String,
    #[serde(default)]
    pub label: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Journal {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub bases: Vec<Base>,
    #[serde(default)]
    pub milestones: Vec<Milestone>,
    /// Dernière révision écrite par Atelier (retouche, annuler, rétablir).
    #[serde(default)]
    pub last: String,
    #[serde(default)]
    pub undo: Vec<Step>,
    /// Pas sortis des piles, dans les journaux d'avant le fil des versions :
    /// ils y sont versés au premier passage, et cette liste reste vide.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub archive: Vec<Step>,
    #[serde(default)]
    pub redo: Vec<Step>,
}

/// Dossier de l'historique d'un document (empreinte du chemin absolu).
pub fn dir_for(path: &Path) -> PathBuf {
    let canon = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    root().join(hex::encode(&Sha256::digest(canon.to_string_lossy().as_bytes())[..8]))
}

/// Le document d'un historique, s'il est toujours à sa place.
pub(crate) fn document_of(dir: &Path) -> Option<PathBuf> {
    let path = PathBuf::from(read_journal(dir)?.path);
    (path.is_file() && dir_for(&path).file_name() == dir.file_name()).then_some(path)
}

/// Tous les documents dont un historique est tenu et qui sont encore là.
pub(crate) fn documents() -> Vec<PathBuf> {
    std::fs::read_dir(root()).into_iter().flatten().flatten().filter_map(|entry| document_of(&entry.path())).collect()
}

/// Lecture seule du journal (vide s'il manque ou ne se lit pas).
pub fn load(path: &Path) -> Journal {
    read_journal(&dir_for(path)).unwrap_or_default()
}

/// `None` si le journal existe mais ne se lit pas.
fn read_journal(dir: &Path) -> Option<Journal> {
    match std::fs::read(dir.join("journal.json")) {
        Err(_) => Some(Journal::default()),
        Ok(b) => serde_json::from_slice(&b).ok(),
    }
}

/// Journal à mettre à jour. Illisible, il est mis de côté
/// (`journal-illisible-<date>.json`) et rien de ce qu'il citait n'est
/// effacé : on repart d'un journal vide, à côté des anciennes versions.
pub(crate) fn open_journal(dir: &Path) -> Journal {
    if let Some(j) = read_journal(dir) {
        return j;
    }
    let stamp = crate::iso_now().replace([':', '-'], "");
    let _ = std::fs::rename(dir.join("journal.json"), dir.join(format!("journal-illisible-{stamp}.json")));
    Journal::default()
}

/// Dossier de l'historique du document, en reprenant celui d'un document
/// déplacé ou renommé : un historique dont le chemin n'existe plus et dont
/// le dernier état connu a exactement le contenu actuel (`rev`) est le sien.
pub fn attach(path: &Path, rev: &str) -> PathBuf {
    let dir = dir_for(path);
    if dir.join("journal.json").is_file() || rev.is_empty() {
        return dir;
    }
    let Ok(entries) = std::fs::read_dir(root()) else { return dir };
    for e in entries.flatten() {
        let old = e.path();
        if old == dir || !old.is_dir() {
            continue;
        }
        let Some(mut j) = std::fs::read(old.join("journal.json")).ok().and_then(|b| serde_json::from_slice::<Journal>(&b).ok()) else { continue };
        if j.path.is_empty() || Path::new(&j.path).exists() {
            continue;
        }
        // Word a pu l'enregistrer en dernier : le fil le sait.
        if !latest(&j).contains(&rev) && trail::last(&old).is_none_or(|m| m.rev != rev) {
            continue;
        }
        if dir.exists() || std::fs::rename(&old, &dir).is_err() {
            return dir;
        }
        j.path = canonical(path);
        let _ = store(&dir, &j);
        return dir;
    }
    dir
}

/// Les révisions où le document a pu être laissé en dernier : celle
/// qu'Atelier a écrite en dernier (journaux d'avant ce champ : le haut des
/// piles, ou la dernière version reçue).
fn latest(j: &Journal) -> Vec<&str> {
    if !j.last.is_empty() {
        return vec![j.last.as_str()];
    }
    let mut v: Vec<&str> = Vec::new();
    v.extend(j.undo.last().map(|s| s.after.as_str()));
    v.extend(j.redo.last().map(|s| s.after.as_str()));
    v.extend(j.bases.last().map(|b| b.revision.as_str()));
    v
}

fn canonical(path: &Path) -> String {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf()).to_string_lossy().into_owned()
}

/// Le journal n'est pas forcé sur le disque : l'écriture du document l'a
/// déjà été, et un journal perdu ou illisible après une coupure est mis de
/// côté sans rien effacer ([`open_journal`]).
pub(crate) fn store(dir: &Path, j: &Journal) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    let text = serde_json::to_vec_pretty(j).map_err(|e| DocxError(format!("historique : {e}")))?;
    write_atomic_as(&dir.join("journal.json"), &text, false)
}

/// Le document tel que l'extérieur l'a laissé (Word, un relecteur, un autre
/// programme) : gardé AVANT que quoi que ce soit ne le remplace. `first` : il
/// va être retouché ou nommé, c'est sa première version même s'il n'a pas
/// encore d'historique ; sinon, un document jamais retouché ici n'en reçoit
/// pas un pour avoir été ouvert. Sous le verrou du document.
pub(crate) fn arrive(path: &Path, bytes: &[u8], rev: &str, first: bool) -> Result<()> {
    let dir = attach(path, rev);
    if !first && !dir.join("journal.json").is_file() {
        return Ok(());
    }
    let mut j = open_journal(&dir);
    if is_ours(&j, rev) {
        return Ok(());
    }
    let mut changed = catch_up(&dir, &mut j);
    if trail::last(&dir).is_none_or(|m| m.rev != rev) {
        // Lu d'abord : un fichier pris au milieu d'un enregistrement n'est pas
        // une version.
        let docx = Docx::from_bytes(bytes.to_vec())?;
        states::keep(&dir, rev, bytes, None, true)?;
        trail::append(&dir, &[trail::outside(&dir, path, rev, &docx)], true)?;
    }
    if first && !j.bases.iter().any(|b| b.revision == rev) {
        j.bases.push(Base { revision: rev.to_string(), at: crate::iso_now(), bytes: bytes.len() as u64 });
        changed = true;
    }
    if changed {
        j.path = canonical(path);
        store(&dir, &j)?;
    }
    Ok(())
}

/// La révision du fichier. S'il a un historique et qu'un autre programme l'a
/// changé depuis, cet état-là rejoint d'abord ses versions.
pub fn look(path: &Path) -> Result<String> {
    let lock = crate::lock_file(path)?;
    lock.lock()?;
    let bytes = std::fs::read(path)?;
    let rev = revision_of(&bytes);
    if let Err(e) = arrive(path, &bytes, &rev, false) {
        eprintln!("atelier-docx : version de {} pas gardée : {e}", path.display());
    }
    Ok(rev)
}

/// Verse au fil un journal d'avant lui ; rend si le journal est à réécrire.
/// Un échec n'arrête rien : le fil se lit alors avec le journal, et l'on
/// réessaiera.
pub(crate) fn catch_up(dir: &Path, j: &mut Journal) -> bool {
    trail::behind(j) && trail::import(dir, j).inspect_err(|e| eprintln!("atelier-docx : historique de {} pas encore versé au fil : {e}", j.path)).is_ok()
}

/// Ajoute au fil ; rend s'il en répond.
fn log(dir: &Path, j: &Journal, moments: &[Moment], durable: bool) -> bool {
    match trail::append(dir, moments, durable) {
        Ok(()) => true,
        Err(e) => {
            eprintln!("atelier-docx : fil des versions de {} non tenu : {e}", j.path);
            false
        }
    }
}

/// Un état d'une suite de retouches écrite d'un coup (séance du panneau).
pub(crate) struct Chained<'a> {
    pub bytes: &'a [u8],
    pub rev: String,
    pub origin: Origin<'a>,
    /// Ce que la retouche a écrit ou retiré.
    pub gist: Gist,
}

/// Note des écritures d'Atelier : `before` (révision `before_rev`), puis
/// chaque état de `steps`, dont le dernier est le document qu'on vient
/// d'écrire ; chacun s'annule à part. Si le fichier d'avant ne vient pas
/// d'Atelier (premier passage, ou Word / un nouveau tour l'a remplacé), c'est
/// une version reçue ; le dernier état laissé par Atelier devient un jalon,
/// et la pile d'annulation repart de là. Sous le verrou du document.
///
/// `back` : la date et le nom de la version à laquelle on revient, quand le
/// pas n'est pas une retouche mais un retour en arrière.
pub(crate) fn record(path: &Path, before: &[u8], before_rev: &str, steps: &[Chained], back: Option<(&str, &str)>) -> Result<()> {
    let Some(last) = steps.last() else { return Ok(()) };
    let dir = attach(path, before_rev);
    let mut j = open_journal(&dir);
    j.path = canonical(path);
    catch_up(&dir, &mut j);
    let received = !is_ours(&j, before_rev);
    if received {
        if !j.bases.iter().any(|b| b.revision == before_rev) {
            j.bases.push(Base { revision: before_rev.to_string(), at: crate::iso_now(), bytes: before.len() as u64 });
        }
        close_session(&dir, &mut j);
        j.undo.clear();
    }
    // Une version reçue n'existe nulle part ailleurs : forcée sur le disque.
    // Sinon c'est l'état d'après du pas précédent, en général déjà gardé.
    states::keep(&dir, before_rev, before, None, received)?;
    let mut prev = (before_rev, before);
    let mut moments = Vec::with_capacity(steps.len());
    for st in steps {
        // Les états d'après sont gardés aussi : si Word remplace le document
        // ensuite, le travail d'ici se retrouve.
        states::keep(&dir, &st.rev, st.bytes, Some(prev), false)?;
        let (source, author, label) = (st.origin.source.to_string(), st.origin.author.to_string(), st.origin.label.to_string());
        let at = crate::iso_now();
        let moment = Moment { at: at.clone(), rev: st.rev.clone(), from: prev.0.to_string(), source: source.clone(), author: author.clone(), ..Default::default() };
        moments.push(match back {
            Some((date, name)) => Moment { kind: Kind::Back, label: name.to_string(), text: date.to_string(), ..moment },
            None => Moment { label: label.clone(), text: st.gist.text.clone(), gone: st.gist.gone, ..moment },
        });
        j.undo.push(Step { after: st.rev.clone(), before: prev.0.to_string(), source, author, label, at, logged: false });
        prev = (&st.rev, st.bytes);
    }
    j.redo.clear();
    j.last = last.rev.clone();
    if log(&dir, &j, &moments, back.is_some()) {
        let n = j.undo.len() - steps.len();
        j.undo[n..].iter_mut().for_each(|s| s.logged = true);
    }
    trim(&dir, &mut j);
    store(&dir, &j)
}

/// Le document a quitté Atelier (Word, un nouveau tour) : son dernier état
/// connu d'Atelier devient un jalon permanent, s'il est bien gardé.
fn close_session(dir: &Path, j: &mut Journal) {
    let last = if j.last.is_empty() { j.undo.last().map(|s| s.after.clone()).unwrap_or_default() } else { j.last.clone() };
    if last.is_empty() || j.bases.iter().any(|b| b.revision == last) || j.milestones.iter().any(|m| m.revision == last) || !states::has(dir, &last) {
        return;
    }
    j.milestones.push(Milestone { revision: last, at: crate::iso_now(), kind: "seance".into(), label: "Fin de séance dans Atelier".into() });
}

/// La révision `rev` est-elle le résultat connu d'une écriture d'Atelier ?
fn is_ours(j: &Journal, rev: &str) -> bool {
    j.last == rev || j.undo.last().is_some_and(|s| s.after == rev) || j.redo.last().is_some_and(|s| s.after == rev)
}

/// Garde la fenêtre d'annulation ; les pas qui en sortent restent dans le fil.
fn trim(dir: &Path, j: &mut Journal) {
    let size = |s: &Step| states::whole_weight(dir, &s.before);
    let over = |undo: &[Step]| undo.len() > MAX_STEPS || (undo.len() > 1 && undo.iter().map(size).sum::<u64>() > MAX_STEP_BYTES);
    while over(&j.undo) {
        j.undo.remove(0);
    }
}

/// Ce que l'historique sait du document.
#[derive(Debug, Serialize)]
pub struct Status {
    pub folder: String,
    pub bases: Vec<Base>,
    pub milestones: Vec<Milestone>,
    pub can_undo: bool,
    pub can_redo: bool,
    pub undo_label: Option<String>,
    pub redo_label: Option<String>,
}

pub fn status(path: &Path, current_rev: &str) -> Status {
    let dir = attach(path, current_rev);
    let j = read_journal(&dir).unwrap_or_default();
    let undo = j.undo.last().filter(|s| s.after == current_rev);
    let redo = j.redo.last().filter(|s| s.after == current_rev);
    Status {
        folder: dir.to_string_lossy().into_owned(),
        bases: j.bases.clone(),
        milestones: j.milestones.clone(),
        can_undo: undo.is_some(),
        can_redo: redo.is_some(),
        undo_label: undo.map(describe),
        redo_label: redo.map(describe),
    }
}

fn describe(s: &Step) -> String {
    match (s.source.as_str(), s.author.is_empty()) {
        ("agent", false) => format!("{} de {}", s.label, s.author),
        _ => s.label.clone(),
    }
}

/// Résultat d'un annuler / rétablir.
#[derive(Debug, Serialize)]
pub struct Undone {
    pub revision: String,
    /// Ce qui a été annulé (« frappe », « commentaire de Claude »…).
    pub label: String,
}

/// Annule (ou rétablit) le dernier pas, si le document est encore à la
/// révision `expected` affichée et que ce pas en est bien l'auteur.
pub fn undo(path: &Path, expected: &str, redo: bool) -> Result<Undone> {
    let lock = crate::lock_file(path)?;
    lock.lock()?;
    crate::refuse_if_open_in_word(path)?;
    // Un client sans séance locale peut annuler pendant la frappe d'un
    // autre panneau. Rattraper son journal avant de comparer la révision.
    crate::session::settle(path)?;
    let bytes = std::sync::Arc::new(std::fs::read(path)?);
    if revision_of(&bytes) != expected {
        return err(crate::CONFLICT);
    }
    Ok(step_back(path, Seen { bytes: &bytes, rev: expected }, redo)?.0)
}

/// [`undo`], sous le verrou du document et quand ce que le fichier contient
/// est déjà connu (`current`). Rend aussi le document remis en place et
/// l'identité du fichier écrit.
pub(crate) fn step_back(path: &Path, current: Seen, redo: bool) -> Result<(Undone, Docx, Option<Stamp>)> {
    let dir = attach(path, current.rev);
    let mut j = open_journal(&dir);
    let stack = if redo { &j.redo } else { &j.undo };
    let Some(step) = stack.last().cloned() else {
        return err(if redo { "rien à rétablir" } else { "rien à annuler" });
    };
    if step.after != current.rev {
        return err("le document a changé hors d'Atelier depuis (Word ou un nouveau tour) : plus rien à annuler ici");
    }
    catch_up(&dir, &mut j);
    let (docx, own) = put_back(&dir, path, current, &step.before)?;
    if redo { j.redo.pop() } else { j.undo.pop() };
    let moment = Moment {
        at: crate::iso_now(),
        kind: if redo { Kind::Redone } else { Kind::Undone },
        rev: step.before.clone(),
        from: current.rev.to_string(),
        source: "panneau".into(),
        label: step.label.clone(),
        ..Default::default()
    };
    let logged = log(&dir, &j, &[moment], false);
    let back = Step { after: step.before.clone(), before: current.rev.to_string(), logged: step.logged && logged, ..step.clone() };
    if redo { j.undo.push(back) } else { j.redo.push(back) }
    j.last = step.before.clone();
    trim(&dir, &mut j);
    store(&dir, &j)?;
    let label = describe(&step);
    Ok((Undone { revision: step.before, label }, docx, own))
}

/// Remplace le document par l'état `rev` de son historique. Ce qu'il
/// contient est d'abord mis à l'abri : sa copie doit tenir seule.
fn put_back(dir: &Path, path: &Path, current: Seen, rev: &str) -> Result<(Docx, Option<Stamp>)> {
    let docx = states::read(dir, rev).and_then(Docx::from_bytes).map_err(|e| DocxError(format!("{} : rien n'a été changé", e.0)))?;
    // states::read a vérifié l'empreinte du paquet entier, figures incluses.
    let _ = docx.digest.set(rev.to_owned());
    states::keep(dir, current.rev, current.bytes, Some((rev, docx.original_bytes())), true)?;
    let own = current.replace(path, docx.original_bytes())?;
    Ok((docx, own))
}

/// Remet le document dans l'état `rev` de son historique, atteint à `at` : un
/// pas de plus, qui s'annule comme une retouche. Rien de ce qui est venu après
/// ne part. Sous le verrou du document ; rend ce qui a été fait, le document
/// et l'identité du fichier écrit.
pub(crate) fn go_back(path: &Path, current: Seen, (rev, at): (&str, &str), author: &str) -> Result<(String, Docx, Option<Stamp>)> {
    if rev == current.rev {
        return err("le document est déjà dans l'état de cette version");
    }
    // Word a pu l'enregistrer entre-temps : cet état-là compte aussi.
    arrive(path, current.bytes, current.rev, true)?;
    let dir = dir_for(path);
    let Some((at, name)) = trail::about(&dir, &load(path), rev, at) else { return err("version introuvable dans l'historique") };
    let (docx, own) = put_back(&dir, path, current, rev)?;
    let label = if name.is_empty() { format!("retour à la version du {}", trail::spoken(&at)) } else { format!("retour à « {name} »") };
    let step = Chained { bytes: docx.original_bytes(), rev: rev.to_string(), origin: Origin { source: "panneau", author, label: &label }, gist: Gist::default() };
    // Le document est déjà remis : un historique mal tenu ne le défait pas.
    if let Err(e) = record(path, current.bytes, current.rev, &[step], Some((&at, &name))) {
        eprintln!("atelier-docx : historique non tenu pour {} : {e}", path.display());
    }
    Ok((label, docx, own))
}

/// Octets d'une version reçue ou d'un jalon gardés (pour les rouvrir ou
/// les comparer), vérifiés.
pub fn base_bytes(path: &Path, revision: &str) -> Result<Vec<u8>> {
    let j = load(path);
    if !j.bases.iter().any(|b| b.revision == revision) && !j.milestones.iter().any(|m| m.revision == revision) {
        return err("version introuvable dans l'historique");
    }
    state_bytes(path, revision)
}

/// Octets de n'importe quel état gardé du document, vérifiés.
pub fn state_bytes(path: &Path, revision: &str) -> Result<Vec<u8>> {
    states::read(&dir_for(path), revision)
}

/// L'historique garde-t-il cet état ?
pub fn keeps(path: &Path, revision: &str) -> bool {
    states::has(&dir_for(path), revision)
}
