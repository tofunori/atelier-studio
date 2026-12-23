//! Le fil d'un document : tous ses états, dans l'ordre, et ce qui a mené à
//! chacun. C'est la mémoire longue du panneau Versions ; `journal.json` ne
//! tient que les piles annuler / rétablir.
//!
//! - **On n'y fait qu'ajouter** (`fil.jsonl`, une ligne par moment, dans le
//!   dossier d'historique du document) : une frappe ne réécrit rien, et une
//!   ligne coupée par un arrêt brutal n'emporte pas les autres.
//! - **Une version** réunit des retouches qui se suivent, de la même main :
//!   une pause d'une demi-heure, une heure de travail, un document revenu de
//!   Word, un « Tout accepter » ou un nom en commencent une autre. De même,
//!   les enregistrements successifs de Word. C'est une lecture du fil, jamais
//!   écrite : la règle peut changer sans rien perdre.
//! - **Rien de ce qui compte ne part.** Le dernier état de chaque version
//!   reste pour toujours. Les états intermédiaires restent [`FINE_DAYS`]
//!   jours ; le ménage ([`tidy_all`], jamais pendant une écriture) les replie
//!   ensuite dans leur version.
//!
//! Un historique tenu par un Atelier d'avant le fil y est versé une fois
//! ([`import`]).

use crate::history::{self, Journal, Step};
use crate::{Docx, DocxError, Result, err, gist, lock_file, revision_of, states, write_atomic_as};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

const FILE: &str = "fil.jsonl";
/// Date du dernier ménage d'un historique.
const TIDIED: &str = "menage";

/// Une retouche qui vient plus tard commence une autre version (secondes).
const PAUSE: i64 = 30 * 60;
/// Une version ne couvre pas plus de travail : il en reste une par heure,
/// pour toujours.
const SPAN: i64 = 60 * 60;
/// Deux mains qui alternent à moins de ça travaillent ensemble.
const TOGETHER: i64 = 10 * 60;
/// Durée pendant laquelle chaque retouche garde son état.
pub const FINE_DAYS: i64 = 30;
/// Au-delà, les retouches d'un document se replient plus tôt.
const HEAVY: u64 = 2 * 1024 * 1024 * 1024;
const TIDY_EVERY: i64 = 7 * 24 * 3600;
/// Longueur d'un nom de version.
const NAME_MAX: usize = 80;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Kind {
    /// Une retouche dans Atelier.
    #[default]
    #[serde(rename = "pas")]
    Step,
    #[serde(rename = "annule")]
    Undone,
    #[serde(rename = "retabli")]
    Redone,
    /// Le document tel que Word, un relecteur ou un autre programme l'a laissé.
    #[serde(rename = "dehors")]
    Outside,
    /// Le document est revenu à une version d'avant.
    #[serde(rename = "retour")]
    Back,
    /// Un nom donné à un état d'avant (vide : retiré).
    #[serde(rename = "nom")]
    Name,
    /// Une version dont les retouches ont été repliées.
    #[serde(rename = "serie")]
    Fold,
}

/// Qui tenait le document : l'agent (et son nom), ou l'utilisateur.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hand {
    /// `agent`, `panneau` ou `dehors`.
    pub source: String,
    pub author: String,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

/// Une ligne du fil : l'état atteint, d'où l'on vient, par qui et comment.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Moment {
    /// UTC, ISO 8601.
    pub at: String,
    pub kind: Kind,
    pub rev: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub from: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub source: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub author: String,
    /// Sorte de retouche (« retouche », « commentaire »…), programme d'où
    /// vient le document, ou nom de la version.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub label: String,
    /// Ce que la retouche a écrit (`gone` : retiré) ; pour un retour ou un
    /// nom, la date de l'état visé.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub text: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub gone: bool,
    /// Suivis et commentaires que porte un document arrivé de l'extérieur.
    #[serde(skip_serializing_if = "is_zero")]
    pub changes: u32,
    #[serde(skip_serializing_if = "is_zero")]
    pub comments: u32,
    /// Version repliée : son début, ses mains et ses retouches par sorte.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub start: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub hands: Vec<Hand>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub counts: BTreeMap<String, u32>,
}

impl Moment {
    fn hand(&self) -> Hand {
        match self.kind {
            Kind::Outside => Hand { source: "dehors".into(), author: self.author.clone() },
            // Annuler, rétablir et revenir sont toujours des gestes de l'utilisateur.
            _ if self.source == "agent" => Hand { source: "agent".into(), author: self.author.clone() },
            _ => Hand { source: "panneau".into(), author: String::new() },
        }
    }

    /// Une version à lui seul, quoi qu'il y ait autour.
    fn alone(&self) -> bool {
        matches!(self.kind, Kind::Outside | Kind::Back | Kind::Fold)
    }

    /// Le même travail dans Word, enregistré en chemin : la suite de `prev`.
    fn saved_again(&self, prev: &Moment) -> bool {
        let live = |m: &Moment| m.kind == Kind::Outside && m.start.is_empty();
        live(self) && live(prev) && self.label == prev.label
    }

    /// Décide de tout un lot d'un coup : l'état d'avant reste une version.
    fn sweeping(&self) -> bool {
        matches!(self.label.as_str(), "tout accepter" | "tout refuser" | "accepter un ensemble" | "refuser un ensemble")
    }
}

/// Secondes depuis 1970 ; 0 pour une date illisible.
fn seconds(at: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(at).map(|d| d.timestamp()).unwrap_or(0)
}

fn log_path(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

fn read_log(dir: &Path) -> Vec<Moment> {
    let Ok(text) = std::fs::read(log_path(dir)) else { return Vec::new() };
    // Une ligne illisible (coupure, version plus récente d'Atelier) n'emporte
    // pas les autres.
    text.split(|b| *b == b'\n').filter(|l| !l.is_empty()).filter_map(|l| serde_json::from_slice::<Moment>(l).ok()).filter(|m| !m.rev.is_empty()).collect()
}

fn lines(moments: &[Moment]) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(moments.len() * 200);
    for m in moments {
        serde_json::to_writer(&mut out, m).map_err(|e| DocxError(format!("fil des versions : {e}")))?;
        out.push(b'\n');
    }
    Ok(out)
}

/// Ajoute au fil. `durable` : forcé sur le disque (une version reçue ou
/// nommée) ; un pas perdu dans une coupure reste, lui, dans le journal.
pub(crate) fn append(dir: &Path, moments: &[Moment], durable: bool) -> Result<()> {
    if moments.is_empty() {
        return Ok(());
    }
    std::fs::create_dir_all(dir)?;
    let mut f = std::fs::OpenOptions::new().create(true).read(true).append(true).open(log_path(dir))?;
    let mut text = lines(moments)?;
    // Une ligne coupée par un arrêt brutal ne doit pas avaler la suivante.
    if f.seek(SeekFrom::End(0))? > 0 {
        let mut last = [0u8];
        f.seek(SeekFrom::End(-1))?;
        f.read_exact(&mut last)?;
        if last[0] != b'\n' {
            text.insert(0, b'\n');
        }
    }
    f.write_all(&text)?;
    if durable {
        f.sync_all()?;
    }
    Ok(())
}

/// Le dernier moment du fil (hors noms), sans le relire en entier.
pub(crate) fn last(dir: &Path) -> Option<Moment> {
    const TAIL: u64 = 64 * 1024;
    let mut f = std::fs::File::open(log_path(dir)).ok()?;
    let len = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(len.saturating_sub(TAIL))).ok()?;
    let mut text = Vec::new();
    f.read_to_end(&mut text).ok()?;
    let found = text.split(|b| *b == b'\n').rev().filter_map(|l| serde_json::from_slice::<Moment>(l).ok()).find(|m| m.kind != Kind::Name && !m.rev.is_empty());
    found.or_else(|| read_log(dir).into_iter().rev().find(|m| m.kind != Kind::Name))
}

// ------------------------------------------------- histoire d'avant le fil

/// Ce que le journal sait et que le fil ignore, dans l'ordre.
fn from_journal(j: &Journal, log: &[Moment]) -> Vec<Moment> {
    let mut known: HashSet<&str> = log.iter().map(|m| m.rev.as_str()).collect();
    let mut out: Vec<(u8, Moment)> = Vec::new();
    for b in &j.bases {
        if known.insert(&b.revision) {
            out.push((1, Moment { at: b.at.clone(), kind: Kind::Outside, rev: b.revision.clone(), ..Default::default() }));
        }
    }
    let steps: Vec<&Step> = j.archive.iter().chain(&j.undo).chain(&j.redo).filter(|s| !s.at.is_empty()).collect();
    let moment = |s: &Step, rev: &str, from: &str| Moment {
        at: s.at.clone(),
        rev: rev.to_string(),
        from: from.to_string(),
        source: s.source.clone(),
        author: s.author.clone(),
        label: s.label.clone(),
        ..Default::default()
    };
    // Un pas de la pile « rétablir » est à l'envers : son état d'avant est le
    // plus récent des deux. Il vient donc après ceux qu'on sait lire à l'endroit.
    for s in &steps {
        if known.insert(&s.after) {
            out.push((2, moment(s, &s.after, &s.before)));
        }
    }
    for s in &steps {
        if known.insert(&s.before) {
            out.push((3, moment(s, &s.before, &s.after)));
        }
    }
    for m in &j.milestones {
        if known.insert(&m.revision) {
            out.push((0, Moment { at: m.at.clone(), kind: Kind::Fold, rev: m.revision.clone(), hands: vec![Hand { source: "panneau".into(), author: String::new() }], ..Default::default() }));
        }
    }
    out.sort_by(|(a, x), (b, y)| (&x.at, a).cmp(&(&y.at, b)));
    out.into_iter().map(|(_, m)| m).collect()
}

/// Le fil, avec ce que seul le journal sait, chaque chose à sa date.
fn gather(dir: &Path, j: &Journal) -> Vec<Moment> {
    let log = read_log(dir);
    let old = from_journal(j, &log);
    if old.is_empty() {
        return log;
    }
    let mut out = Vec::with_capacity(log.len() + old.len());
    let mut old = old.into_iter().peekable();
    for m in log {
        while old.peek().is_some_and(|o| o.at < m.at) {
            out.extend(old.next());
        }
        out.push(m);
    }
    out.extend(old);
    out
}

/// Le journal cite-t-il des pas que le fil n'a jamais vus ? (Historique
/// d'avant le fil, ou tenu entre-temps par un Atelier plus ancien.)
pub(crate) fn behind(j: &Journal) -> bool {
    !j.archive.is_empty() || j.undo.iter().chain(&j.redo).any(|s| !s.logged)
}

/// Verse au fil ce que le journal sait et qu'il ignore, puis vide l'archive
/// du journal : c'est le fil qui en répond désormais.
pub(crate) fn import(dir: &Path, j: &mut Journal) -> Result<()> {
    let mut all = gather(dir, j);
    for m in all.iter_mut().filter(|m| m.kind == Kind::Outside && m.author.is_empty() && m.label.is_empty()) {
        if let Ok(d) = states::read(dir, &m.rev).and_then(Docx::from_bytes) {
            sign(m, &d);
        }
    }
    std::fs::create_dir_all(dir)?;
    write_atomic_as(&log_path(dir), &lines(&all)?, true)?;
    j.archive.clear();
    for s in j.undo.iter_mut().chain(&mut j.redo) {
        s.logged = true;
    }
    Ok(())
}

/// Qui a laissé ce document, et ce qu'il y a mis.
fn sign(m: &mut Moment, docx: &Docx) {
    let a = gist::arrival(docx);
    m.author = a.author;
    m.label = a.app;
    m.changes = a.changes;
    m.comments = a.comments;
}

/// Un document arrivé de l'extérieur, à la date du fichier : celle où Word
/// l'a enregistré. Jamais avant ce que le fil connaît déjà, ni dans le futur.
pub(crate) fn outside(dir: &Path, path: &Path, rev: &str, docx: &Docx) -> Moment {
    let now = crate::iso_now();
    let saved = std::fs::metadata(path).and_then(|m| m.modified()).map(|t| chrono::DateTime::<chrono::Utc>::from(t).format("%Y-%m-%dT%H:%M:%SZ").to_string()).unwrap_or_else(|_| now.clone());
    let before = last(dir);
    let at = saved.min(now).max(before.as_ref().map(|m| m.at.clone()).unwrap_or_default());
    let mut m = Moment { at, kind: Kind::Outside, rev: rev.to_string(), from: before.map(|m| m.rev).unwrap_or_default(), ..Default::default() };
    sign(&mut m, docx);
    m
}

// ------------------------------------------------------------ les versions

/// Une version : des moments qui se suivent, du premier au dernier compris.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Run {
    first: usize,
    last: usize,
}

/// Le fil lu en versions, et le nom de celles qui en ont un.
struct View {
    /// Sans les noms.
    moments: Vec<Moment>,
    names: HashMap<usize, String>,
    runs: Vec<Run>,
}

impl View {
    fn of(all: Vec<Moment>) -> View {
        let mut moments: Vec<Moment> = Vec::with_capacity(all.len());
        let mut names: HashMap<usize, String> = HashMap::new();
        let mut at: HashMap<(String, String), usize> = HashMap::new();
        for m in all {
            if m.kind == Kind::Name {
                if let Some(&i) = at.get(&(m.rev.clone(), m.text.clone())) {
                    if m.label.is_empty() { names.remove(&i) } else { names.insert(i, m.label) };
                }
            } else {
                at.insert((m.rev.clone(), m.at.clone()), moments.len());
                moments.push(m);
            }
        }
        let runs = braid(&moments, &names, group(&moments, &names));
        View { moments, names, runs }
    }

    /// L'état d'où part le moment `i` : le sien, ou le dernier qui reste avant
    /// lui ; vide quand il n'y en a pas.
    fn before(&self, i: usize, kept: &HashSet<String>) -> String {
        let from = &self.moments[i].from;
        if kept.contains(from) {
            return from.clone();
        }
        self.moments[..i].iter().rev().find(|m| kept.contains(&m.rev)).map(|m| m.rev.clone()).unwrap_or_default()
    }

    /// Le moment de cet état ; `at` vide : le dernier.
    fn find(&self, rev: &str, at: &str) -> Option<usize> {
        self.moments.iter().rposition(|m| m.rev == rev && (at.is_empty() || m.at == at))
    }

    fn run_of(&self, i: usize) -> Run {
        self.runs.iter().copied().find(|r| (r.first..=r.last).contains(&i)).unwrap_or(Run { first: i, last: i })
    }

    fn hands(&self, r: Run) -> Vec<Hand> {
        let mut out: Vec<Hand> = Vec::new();
        for m in &self.moments[r.first..=r.last] {
            let own = [m.hand()];
            for h in if m.hands.is_empty() { &own[..] } else { &m.hands[..] } {
                if !out.contains(h) {
                    out.push(h.clone());
                }
            }
        }
        out
    }

    /// Combien de retouches de chaque sorte : une retouche annulée ne compte
    /// plus, une annulation compte si elle défait le travail d'avant.
    fn counts(&self, r: Run) -> BTreeMap<String, u32> {
        let mut out: BTreeMap<String, u32> = BTreeMap::new();
        for m in &self.moments[r.first..=r.last] {
            match m.kind {
                Kind::Undone => match out.get_mut(&m.label) {
                    Some(n) if *n > 1 => *n -= 1,
                    Some(_) => {
                        out.remove(&m.label);
                    }
                    None => *out.entry("annuler".into()).or_default() += 1,
                },
                Kind::Fold => {
                    for (k, n) in &m.counts {
                        *out.entry(k.clone()).or_default() += n;
                    }
                }
                Kind::Step | Kind::Redone if !m.label.is_empty() => *out.entry(m.label.clone()).or_default() += 1,
                _ => {}
            }
        }
        out
    }
}

fn group(moments: &[Moment], names: &HashMap<usize, String>) -> Vec<Run> {
    let t: Vec<i64> = moments.iter().map(|m| seconds(&m.at)).collect();
    let mut out: Vec<Run> = Vec::new();
    for (i, m) in moments.iter().enumerate() {
        let joins = |r: &Run| {
            let prev = &moments[i - 1];
            let on = m.saved_again(prev) || !m.alone() && !prev.alone() && !m.sweeping();
            on && !names.contains_key(&(i - 1)) && m.hand() == prev.hand() && t[i] - t[i - 1] < PAUSE && t[i] - t[r.first] < SPAN
        };
        match out.last_mut() {
            Some(r) if joins(r) => r.last = i,
            _ => out.push(Run { first: i, last: i }),
        }
    }
    out
}

/// Deux mains qui alternent à quelques minutes près (« traite-les un à un »,
/// pendant que l'on accepte) : une seule version, pas une rangée par geste.
fn braid(moments: &[Moment], names: &HashMap<usize, String>, runs: Vec<Run>) -> Vec<Run> {
    let t = |i: usize| seconds(&moments[i].at);
    let hand = |r: &Run| moments[r.first].hand();
    let close = |a: &Run, b: &Run| {
        let (x, y) = (&moments[a.last], &moments[b.first]);
        !x.alone() && !y.alone() && !y.sweeping() && !names.contains_key(&a.last) && t(b.first) - t(a.last) < TOGETHER
    };
    let mut out: Vec<Run> = Vec::with_capacity(runs.len());
    let mut i = 0;
    while i < runs.len() {
        let mut j = i;
        while j + 1 < runs.len()
            && close(&runs[j], &runs[j + 1])
            && t(runs[j + 1].last) - t(runs[i].first) < SPAN
            && hand(&runs[j]) != hand(&runs[j + 1])
            && (j == i || hand(&runs[j + 1]) == hand(&runs[j - 1]))
        {
            j += 1;
        }
        // Une réponse à une proposition fait deux versions ; un va-et-vient, une seule.
        if j - i >= 3 {
            out.push(Run { first: runs[i].first, last: runs[j].last });
        } else {
            out.extend_from_slice(&runs[i..=j]);
        }
        i = j + 1;
    }
    out
}

/// Une version, telle que le panneau la montre.
#[derive(Debug, Default, Serialize)]
pub struct Row {
    /// Son dernier état, celui que l'on ouvre.
    pub rev: String,
    pub at: String,
    pub start: String,
    /// L'état d'avant, pour montrer ce qu'elle a changé ; vide : il n'y en a pas.
    pub from: String,
    /// `travail`, `dehors` ou `retour`.
    pub kind: &'static str,
    pub hands: Vec<Hand>,
    pub name: String,
    pub counts: BTreeMap<String, u32>,
    /// Retouches qu'on peut encore ouvrir une à une.
    pub steps: usize,
    /// Suivis et commentaires d'un document arrivé de l'extérieur.
    pub changes: u32,
    pub comments: u32,
    /// Programme d'où il vient ; pour un retour, le nom de la version remise.
    pub label: String,
    /// Pour un retour : la date de la version remise.
    pub to: String,
    /// C'est le document tel qu'il est maintenant.
    pub current: bool,
}

#[derive(Debug, Default, Serialize)]
pub struct Timeline {
    /// De la plus récente à la plus ancienne.
    pub rows: Vec<Row>,
    /// Versions plus anciennes, pas rendues ici.
    pub more: usize,
}

/// L'historique tel qu'on peut le lire ; au premier passage, celui d'un
/// Atelier d'avant est d'abord versé au fil.
fn view(path: &Path) -> (PathBuf, View) {
    let dir = history::dir_for(path);
    if behind(&history::load(path)) {
        let _ = locked(path, || {
            let mut j = history::open_journal(&dir);
            if history::catch_up(&dir, &mut j) { history::store(&dir, &j) } else { Ok(()) }
        });
    }
    let v = View::of(gather(&dir, &history::load(path)));
    (dir, v)
}

fn locked<T>(path: &Path, f: impl FnOnce() -> Result<T>) -> Result<T> {
    let lock = lock_file(path)?;
    lock.lock()?;
    f()
}

/// Les versions du document, de la plus récente à la plus ancienne, `limit`
/// au plus. `current` : la révision du fichier.
pub fn list(path: &Path, current: &str, limit: usize) -> Timeline {
    let (dir, v) = view(path);
    let kept = states::all(&dir);
    let mut rows: Vec<Row> = Vec::with_capacity(v.runs.len());
    for (k, r) in v.runs.iter().enumerate() {
        let moments = &v.moments[r.first..=r.last];
        // Un état manque (effacé à la main…) : le dernier qui reste.
        let Some(end) = moments.iter().rev().find(|m| kept.contains(&m.rev)) else { continue };
        let first = &moments[0];
        let before = v.before(r.first, &kept);
        let steps = moments.iter().filter(|m| m.kind != Kind::Fold && kept.contains(&m.rev)).count();
        rows.push(Row {
            rev: end.rev.clone(),
            at: end.at.clone(),
            start: if first.start.is_empty() { first.at.clone() } else { first.start.clone() },
            from: if before == end.rev { String::new() } else { before },
            kind: match end.kind {
                Kind::Outside => "dehors",
                Kind::Back => "retour",
                _ => "travail",
            },
            hands: v.hands(*r),
            name: v.names.get(&r.last).cloned().unwrap_or_default(),
            counts: v.counts(*r),
            steps: if steps > 1 { steps } else { 0 },
            changes: end.changes,
            comments: end.comments,
            label: if end.alone() { end.label.clone() } else { String::new() },
            to: if end.kind == Kind::Back { end.text.clone() } else { String::new() },
            current: k + 1 == v.runs.len() && end.rev == current,
        });
    }
    let more = rows.len().saturating_sub(limit);
    let rows = rows.into_iter().rev().take(limit).collect();
    Timeline { rows, more }
}

/// Les retouches de la version où l'état `rev` a été atteint à `at`, de la plus
/// récente à la plus ancienne, avec l'état que chacune a laissé.
pub fn steps(path: &Path, rev: &str, at: &str) -> Vec<Moment> {
    let (dir, v) = view(path);
    let kept = states::all(&dir);
    let Some(r) = v.find(rev, at).map(|i| v.run_of(i)) else { return Vec::new() };
    v.moments[r.first..=r.last].iter().rev().filter(|m| m.kind != Kind::Fold && kept.contains(&m.rev)).cloned().collect()
}

/// Ce qui a mené à un état : celui d'où l'on partait (vide : il n'y en a pas
/// ou il n'est plus là), et ceux qui tenaient le document.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Lead {
    pub from: String,
    pub hands: Vec<Hand>,
}

/// Ce qui a mené à l'état `rev` atteint à `at` : toute sa version, ou cette
/// seule retouche (`step`).
pub fn lead(path: &Path, rev: &str, at: &str, step: bool) -> Option<Lead> {
    let (dir, v) = view(path);
    let i = v.find(rev, at)?;
    let r = if step { Run { first: i, last: i } } else { Run { last: i, ..v.run_of(i) } };
    let from = v.before(r.first, &states::all(&dir));
    Some(Lead { from: if from == rev { String::new() } else { from }, hands: v.hands(r) })
}

/// Ceux qui ont tenu le document depuis cet état.
pub fn since(path: &Path, rev: &str, at: &str) -> Vec<Hand> {
    let (_, v) = view(path);
    let end = v.moments.len();
    v.find(rev, at).filter(|i| i + 1 < end).map(|i| v.hands(Run { first: i + 1, last: end - 1 })).unwrap_or_default()
}

/// La date d'un état cité par le fil, et son nom s'il en a un. Un document
/// repasse par le même état (annuler, revenir) : `at` dit de quelle fois on
/// parle ; sinon, celle qui a un nom, ou la dernière.
pub(crate) fn about(dir: &Path, j: &Journal, rev: &str, at: &str) -> Option<(String, String)> {
    let v = View::of(gather(dir, j));
    let times = || v.moments.iter().enumerate().rev().filter(|(_, m)| m.rev == rev);
    let (i, m) = times().find(|(_, m)| m.at == at).or_else(|| times().find(|(i, _)| v.names.contains_key(i))).or_else(|| times().next())?;
    Some((m.at.clone(), v.names.get(&i).cloned().unwrap_or_default()))
}

/// Une date comme on la dit, à l'heure d'ici : « 21 déc. à 16 h 02 ».
pub(crate) fn spoken(at: &str) -> String {
    const MONTHS: [&str; 12] = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juill.", "août", "sept.", "oct.", "nov.", "déc."];
    let Ok(d) = chrono::DateTime::parse_from_rfc3339(at) else { return at.to_string() };
    let d = d.with_timezone(&chrono::Local);
    use chrono::{Datelike, Timelike};
    let day = if d.day() == 1 { "1er".to_string() } else { d.day().to_string() };
    format!("{day} {} à {} h {:02}", MONTHS[d.month0() as usize], d.hour(), d.minute())
}

/// La même, dans un nom de fichier : `2026-12-21_16h02`.
pub(crate) fn stamp(at: &str) -> Option<String> {
    let d = chrono::DateTime::parse_from_rfc3339(at).ok()?;
    Some(d.with_timezone(&chrono::Local).format("%Y-%m-%d_%Hh%M").to_string())
}

/// Un nom sur une ligne, sans rien d'invisible.
fn clean_name(raw: &str) -> String {
    let flat: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    flat.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(NAME_MAX).collect::<String>().trim_end().to_string()
}

/// Nomme l'état `rev` (atteint à `at` ; vide : le document tel qu'il est),
/// ou retire son nom (`name` vide). Un état nommé reste pour toujours.
/// Rend la date de l'état nommé.
pub fn name(path: &Path, rev: &str, at: &str, name: &str) -> Result<String> {
    let name = clean_name(name);
    locked(path, || {
        let dir = history::dir_for(path);
        let now = Some(std::fs::read(path)?).filter(|b| revision_of(b) == rev);
        if !states::has(&dir, rev) {
            // Un document jamais retouché ici : sa première version est
            // celle que l'on nomme.
            let Some(bytes) = &now else { return err("version introuvable dans l'historique") };
            history::arrive(path, bytes, rev, true)?;
        }
        let mut j = history::open_journal(&dir);
        if history::catch_up(&dir, &mut j) {
            history::store(&dir, &j)?;
        }
        let v = View::of(gather(&dir, &j));
        let Some(m) = v.find(rev, at).map(|i| &v.moments[i]) else { return err("version introuvable dans l'historique") };
        // Un nom promet que la version reste : elle est relue avant.
        match &now {
            Some(bytes) => states::keep(&dir, rev, bytes, None, true)?,
            None => states::read(&dir, rev).and_then(|_| states::settle(&dir, rev))?,
        }
        append(&dir, &[Moment { at: crate::iso_now(), kind: Kind::Name, rev: rev.to_string(), label: name, text: m.at.clone(), ..Default::default() }], true)?;
        Ok(m.at.clone())
    })
}

// --------------------------------------------------------------- le ménage

/// Replie les versions finies depuis plus de `days` jours : elles gardent
/// leur dernier état et le compte de leurs retouches. Ce que les piles, les
/// versions reçues et les jalons citent ne part jamais ; une version dont le
/// dernier état manque garde ceux qui restent.
fn fold(dir: &Path, j: &mut Journal, now: i64, days: i64) -> Result<()> {
    if behind(j) {
        import(dir, j)?;
        history::store(dir, j)?;
    }
    let log = read_log(dir);
    let names: Vec<Moment> = log.iter().filter(|m| m.kind == Kind::Name).cloned().collect();
    let v = View::of(log);
    let kept = states::all(dir);
    let mut keep: HashSet<&str> = j.bases.iter().map(|b| b.revision.as_str()).chain(j.milestones.iter().map(|m| m.revision.as_str())).collect();
    keep.insert(&j.last);
    for s in j.undo.iter().chain(&j.redo) {
        keep.extend([s.before.as_str(), s.after.as_str()]);
    }
    let mut out: Vec<Moment> = Vec::with_capacity(v.moments.len());
    let mut leave: HashSet<&str> = HashSet::new();
    for r in &v.runs {
        let (first, end) = (&v.moments[r.first], &v.moments[r.last]);
        keep.extend([end.rev.as_str(), first.from.as_str()]);
        if r.first == r.last || seconds(&end.at) >= now - days * 24 * 3600 || !kept.contains(&end.rev) {
            keep.extend(v.moments[r.first..=r.last].iter().map(|m| m.rev.as_str()));
            out.extend_from_slice(&v.moments[r.first..=r.last]);
            continue;
        }
        leave.extend(v.moments[r.first..r.last].iter().map(|m| m.rev.as_str()));
        out.push(match end.kind {
            // Des enregistrements de Word : le dernier dit déjà ce qu'il faut.
            Kind::Outside => Moment { from: first.from.clone(), start: first.at.clone(), ..end.clone() },
            _ => Moment { at: end.at.clone(), kind: Kind::Fold, rev: end.rev.clone(), from: first.from.clone(), start: first.at.clone(), hands: v.hands(*r), counts: v.counts(*r), ..Default::default() },
        });
    }
    if out.len() < v.moments.len() {
        // Les états d'abord : une coupure entre les deux laisse un fil qui en
        // cite trop, et que la lecture sait trier.
        for rev in leave.difference(&keep) {
            states::remove(dir, rev);
        }
        out.extend(names);
        write_atomic_as(&log_path(dir), &lines(&out)?, true)?;
    }
    states::sweep(dir)?;
    Ok(())
}

/// Le ménage de cet historique a-t-il été fait il y a peu ?
fn tidied(dir: &Path, now: i64) -> bool {
    let last = std::fs::read_to_string(dir.join(TIDIED)).map(|t| seconds(t.trim())).unwrap_or(0);
    (now - last).abs() < TIDY_EVERY
}

/// Le ménage d'un historique, sous le verrou du document. Trop lourd malgré
/// tout, il replie des versions plus récentes.
fn tidy(dir: &Path, now: i64) -> Result<()> {
    // Un autre serveur (un projet ouvert à côté) a pu passer juste avant.
    if tidied(dir, now) {
        return Ok(());
    }
    let mut j = history::open_journal(dir);
    for days in [FINE_DAYS, 14, 7, 2] {
        fold(dir, &mut j, now, days)?;
        if states::weight(dir) <= HEAVY {
            break;
        }
    }
    write_atomic_as(&dir.join(TIDIED), crate::iso_now().as_bytes(), false)
}

/// Le ménage de tous les historiques, au plus une fois par semaine chacun.
/// À lancer à part : jamais pendant qu'une retouche s'enregistre.
pub fn tidy_all() {
    let now = chrono::Utc::now().timestamp();
    for d in std::fs::read_dir(history::root()).into_iter().flatten().flatten() {
        let dir = d.path();
        if tidied(&dir, now) {
            continue;
        }
        // L'historique d'un document disparu attend son retour, intact.
        let Some(path) = history::document_of(&dir) else { continue };
        if let Err(e) = locked(&path, || tidy(&dir, now)) {
            eprintln!("atelier-docx : ménage de l'historique de {} : {e}", path.display());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(minute: i64) -> String {
        (chrono::DateTime::from_timestamp(1_766_480_400, 0).unwrap() + chrono::Duration::minutes(minute)).format("%Y-%m-%dT%H:%M:%SZ").to_string()
    }

    fn step(minute: i64, source: &str, label: &str) -> Moment {
        Moment { at: at(minute), rev: format!("{:024x}", minute * 7 + 1), source: source.into(), author: if source == "agent" { "Claude".into() } else { "Thierry".into() }, label: label.into(), ..Default::default() }
    }

    /// Les versions, en minutes de leur premier et de leur dernier moment.
    fn spans(all: &[Moment]) -> Vec<(usize, usize)> {
        View::of(all.to_vec()).runs.iter().map(|r| (r.first, r.last)).collect()
    }

    #[test]
    fn a_pause_an_hour_or_another_hand_starts_a_new_version() {
        let me = |m| step(m, "panneau", "retouche");
        assert_eq!(spans(&[me(0), me(10), me(39), me(70)]), [(0, 2), (3, 3)], "une demi-heure sans rien");
        assert_eq!(spans(&[me(0), me(20), me(40), me(59), me(61)]), [(0, 3), (4, 4)], "une heure de travail");
        assert_eq!(spans(&[me(0), step(2, "agent", "retouche"), me(4)]), [(0, 0), (1, 1), (2, 2)]);
    }

    #[test]
    fn a_whole_batch_a_return_and_word_stand_alone() {
        let me = |m| step(m, "panneau", "retouche");
        let all = |m| step(m, "panneau", "tout accepter");
        assert_eq!(spans(&[me(0), me(1), all(2), me(3)]), [(0, 1), (2, 3)], "l'état d'avant « Tout accepter » reste une version");
        let word = Moment { kind: Kind::Outside, ..step(2, "", "Word") };
        assert_eq!(spans(&[me(0), me(1), word, me(3)]), [(0, 1), (2, 2), (3, 3)]);
        let back = Moment { kind: Kind::Back, ..step(2, "panneau", "") };
        assert_eq!(spans(&[me(0), back, me(3)]), [(0, 0), (1, 1), (2, 2)]);
    }

    #[test]
    fn saves_in_a_row_from_word_are_one_version() {
        let word = |m, who: &str| Moment { kind: Kind::Outside, author: who.into(), ..step(m, "", "Word") };
        assert_eq!(spans(&[word(0, "Marie"), word(5, "Marie"), word(20, "Marie")]), [(0, 2)]);
        assert_eq!(spans(&[word(0, "Marie"), word(31, "Marie")]), [(0, 0), (1, 1)], "une vraie pause");
        assert_eq!(spans(&[word(0, "Marie"), word(5, "Jules")]), [(0, 0), (1, 1)], "quelqu'un d'autre");
        assert_eq!(spans(&[word(0, "Marie"), step(1, "panneau", "retouche"), word(2, "Marie")]), [(0, 0), (1, 1), (2, 2)]);
        // Une suite déjà repliée ne reprend pas.
        let folded = Moment { start: at(0), ..word(50, "Marie") };
        assert_eq!(spans(&[folded, word(55, "Marie")]), [(0, 0), (1, 1)]);
    }

    #[test]
    fn hands_that_alternate_share_a_version() {
        let (me, claude) = (|m| step(m, "panneau", "accepter"), |m| step(m, "agent", "retouche"));
        let v = View::of(vec![claude(0), me(1), claude(3), me(4), claude(6), me(7)]);
        assert_eq!(v.runs, [Run { first: 0, last: 5 }]);
        let hands: Vec<String> = v.hands(v.runs[0]).into_iter().map(|h| h.source).collect();
        assert_eq!(hands, ["agent", "panneau"]);
        assert_eq!(v.counts(v.runs[0]), BTreeMap::from([("accepter".into(), 3), ("retouche".into(), 3)]));
        // Une proposition, puis sa réponse : deux versions, qu'on lit à part.
        assert_eq!(spans(&[claude(0), claude(1), me(2), me(3)]), [(0, 1), (2, 3)]);
        // Le va-et-vient s'arrête à la première vraie pause.
        assert_eq!(spans(&[claude(0), me(1), claude(3), me(4), claude(25)]), [(0, 3), (4, 4)]);
    }

    #[test]
    fn a_name_ends_its_version_and_can_be_taken_back() {
        let me = |m| step(m, "panneau", "retouche");
        let name = |m: &Moment, n: &str| Moment { at: at(50), kind: Kind::Name, rev: m.rev.clone(), label: n.into(), text: m.at.clone(), ..Default::default() };
        let all = vec![me(0), me(1), me(2), name(&me(1), "Remis à Christophe")];
        let v = View::of(all.clone());
        assert_eq!(v.runs, [Run { first: 0, last: 1 }, Run { first: 2, last: 2 }]);
        assert_eq!(v.names.get(&1).map(String::as_str), Some("Remis à Christophe"));
        let v = View::of([all, vec![name(&me(1), "")]].concat());
        assert_eq!(v.runs, [Run { first: 0, last: 2 }]);
        assert!(v.names.is_empty());
    }

    #[test]
    fn an_undone_edit_no_longer_counts() {
        let undone = |m, label: &str| Moment { kind: Kind::Undone, ..step(m, "panneau", label) };
        let v = View::of(vec![step(0, "panneau", "retouche"), step(1, "panneau", "commentaire"), undone(2, "commentaire"), undone(3, "retouche"), undone(4, "retouche")]);
        assert_eq!(v.counts(v.runs[0]), BTreeMap::from([("annuler".into(), 1)]), "seule compte l'annulation du travail d'avant");
    }

    #[test]
    fn a_cut_line_does_not_swallow_the_next_one() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        append(dir, &[step(0, "panneau", "retouche")], false).unwrap();
        let mut f = std::fs::OpenOptions::new().append(true).open(log_path(dir)).unwrap();
        f.write_all(br#"{"at":"2026-12-23T09:0"#).unwrap();
        append(dir, &[step(1, "panneau", "retouche"), Moment { kind: Kind::Name, ..step(1, "", "Un nom") }], true).unwrap();
        assert_eq!(read_log(dir).len(), 3);
        assert_eq!(last(dir).unwrap(), step(1, "panneau", "retouche"), "un nom n'est pas un état");
    }

    #[test]
    fn a_name_is_one_short_line() {
        assert_eq!(clean_name("  Remis\nà\tChristophe  "), "Remis à Christophe");
        assert_eq!(clean_name(&"é".repeat(200)).chars().count(), NAME_MAX);
        assert_eq!(clean_name(" \u{7} "), "");
    }
}
