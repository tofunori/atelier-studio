//! Journal des versions d'un document : l'« Historique » des éditeurs et la
//! base de leur diff. Un fichier par document,
//! `.fig_thumbs/dv_versions/<md5 du chemin réel>.v3.json` (gzip, l'écriture
//! d'avant en `.bak`). La galerie l'écrit à chaque enregistrement,
//! l'historique du projet le relit.
//!
//! Un texte est gardé en morceaux partagés avec les autres : enregistrer un
//! paragraphe retouché n'ajoute que ce paragraphe. L'ancien format (v2)
//! gardait le document entier à chaque fois et refusait toute écriture passé
//! 8 Mio, sans fin et sans le dire : un chapitre de 86 Ko perdait son
//! historique à la 96e sauvegarde, une thèse d'un seul fichier à la 9e
//! (mesuré le 2026-12-23).
//!
//! Règles :
//! - un journal long n'est jamais refusé : passé [`SOFT_LIMIT`], les vieilles
//!   séances d'écriture se replient, puis les pas les plus anciens partent ;
//! - un fichier illisible est mis de côté, il ne bloque pas les suivants ;
//! - l'ancien fichier (`<md5>.json`) est repris puis laissé tel quel : une
//!   version plus ancienne de l'app peut encore s'en servir.

use crate::durable;
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{BufWriter, Read};
use std::path::{Path, PathBuf};

/// Dossier des journaux, sous la racine du projet.
pub const VERSIONS_DIR: &str = ".fig_thumbs/dv_versions";
/// Un texte plus long n'est pas journalisé.
pub const TEXT_LIMIT: usize = 8 * 1024 * 1024;
/// Poids à partir duquel le journal se replie (voir [`Journal::shrink`]).
pub const SOFT_LIMIT: usize = 4 * 1024 * 1024;
/// Poids visé quand il se replie : assez bas pour ne pas recommencer à
/// l'enregistrement suivant.
const SHRINK_TARGET: usize = SOFT_LIMIT / 4 * 3;
/// Pas récents que le repli laisse un par un.
const RECENT_STEPS: usize = 100;
/// Deux enregistrements séparés de plus de 30 min sont deux séances (même
/// règle que l'historique du projet).
pub const SESSION_GAP_MS: f64 = 30.0 * 60.0 * 1000.0;

const SOURCES: &[&str] = &[
    "user-save",
    "external-reload",
    "external-merge",
    "external-conflict",
    "restore",
    "legacy",
];
const STATUSES: &[&str] = &["applied", "pending-conflict"];
/// Écritures de l'agent (ou d'un autre outil) entrées dans le document.
const AGENT_SOURCES: &[&str] = &["external-reload", "external-merge"];

/// Pourquoi une écriture n'a pas été appliquée.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpError {
    /// Demande mal formée.
    Invalid(String),
    /// Textes cités que le journal n'a pas (ou plus) : l'éditeur les renvoie.
    Missing(Vec<String>),
}

impl OpError {
    fn invalid(message: &str) -> Self {
        Self::Invalid(message.to_owned())
    }
}

/// Texte de départ du journal. Une fois posé, il ne bouge plus.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Anchor {
    pub hash: String,
    pub kind: String,
    pub sha: String,
    pub ts: Value,
}

/// Texte daté : l'état courant, ou le jalon « Repartir d'ici ».
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Mark {
    pub hash: String,
    pub ts: Value,
}

/// Un pas du journal : une écriture du document, d'un texte à un autre.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Step {
    pub id: String,
    #[serde(rename = "fromHash")]
    pub from: String,
    #[serde(rename = "toHash")]
    pub to: String,
    pub ts: Value,
    pub source: String,
    pub status: String,
    /// Enregistrements repliés dans ce pas.
    #[serde(default = "one", skip_serializing_if = "is_one")]
    pub saves: u32,
}

/// Texte isolé des tout premiers journaux (v1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    pub hash: String,
    pub ts: Value,
    pub label: String,
}

/// Décision de revue sur un pas : la base ajustée et le texte obtenu.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Decision {
    #[serde(rename = "baseHash")]
    pub base: String,
    #[serde(rename = "textHash")]
    pub text: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub accepted: bool,
}

fn one() -> u32 {
    1
}

fn is_one(n: &u32) -> bool {
    *n == 1
}

/// Journal d'un document, en mémoire.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Journal {
    pub path: String,
    pub revision: i64,
    pub base: Option<Anchor>,
    pub current: Option<Mark>,
    pub milestone: Option<Mark>,
    pub steps: Vec<Step>,
    pub snapshots: Vec<Snapshot>,
    pub review: BTreeMap<String, Decision>,
    pieces: Pieces,
}

/// Forme écrite sur le disque et servie aux éditeurs. `chunks` : les morceaux ;
/// `texts` : `[empreinte, [début commun, fin commune, place, nombre, …]]`, un
/// texte par ligne, dit par rapport à la ligne d'avant.
#[derive(Serialize)]
struct Written<'a> {
    v: u32,
    path: &'a str,
    revision: i64,
    base: &'a Option<Anchor>,
    current: &'a Option<Mark>,
    #[serde(skip_serializing_if = "Option::is_none")]
    milestone: &'a Option<Mark>,
    interventions: &'a [Step],
    #[serde(rename = "legacySnapshots")]
    snapshots: &'a [Snapshot],
    review: &'a BTreeMap<String, Decision>,
    chunks: &'a [String],
    texts: Vec<(&'a str, Vec<u32>)>,
}

/// La même forme, relue.
#[derive(Deserialize)]
struct Stored {
    v: u32,
    path: String,
    revision: i64,
    base: Option<Anchor>,
    current: Option<Mark>,
    milestone: Option<Mark>,
    interventions: Vec<Step>,
    #[serde(rename = "legacySnapshots")]
    snapshots: Vec<Snapshot>,
    #[serde(default)]
    review: BTreeMap<String, Decision>,
    #[serde(default)]
    chunks: Vec<String>,
    texts: Vec<(String, Vec<u32>)>,
}

impl Serialize for Journal {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        Written {
            v: 3,
            path: &self.path,
            revision: self.revision,
            base: &self.base,
            current: &self.current,
            milestone: &self.milestone,
            interventions: &self.steps,
            snapshots: &self.snapshots,
            review: &self.review,
            chunks: &self.pieces.chunks,
            texts: self.pieces.rows(),
        }
        .serialize(serializer)
    }
}

impl Journal {
    pub fn empty(path: &str) -> Self {
        Self {
            path: path.to_owned(),
            ..Self::default()
        }
    }

    /// Texte d'empreinte `hash`, s'il est au journal.
    pub fn text(&self, hash: &str) -> Option<String> {
        self.pieces.text(hash)
    }

    pub fn has_text(&self, hash: &str) -> bool {
        self.pieces.rank.contains_key(hash)
    }

    /// Poids approché du journal, en octets.
    pub fn weight(&self) -> usize {
        let chunks: usize = self.pieces.chunks.iter().map(String::len).sum();
        chunks + 100 * self.pieces.texts.len() + 300 * self.steps.len()
    }

    /// Relit la forme écrite (`v` = 3).
    pub fn from_slice(raw: &[u8]) -> Result<Self, String> {
        let mut stored: Stored = serde_json::from_slice(raw).map_err(|error| error.to_string())?;
        if stored.v != 3 {
            return Err(format!("format de journal inconnu : {}", stored.v));
        }
        let pieces = Pieces::from_rows(std::mem::take(&mut stored.chunks), std::mem::take(&mut stored.texts))?;
        Self::assemble(stored, pieces)
    }

    fn assemble(stored: Stored, pieces: Pieces) -> Result<Self, String> {
        let journal = Self {
            path: stored.path,
            revision: stored.revision,
            base: stored.base,
            current: stored.current,
            milestone: stored.milestone,
            steps: stored.interventions,
            snapshots: stored.snapshots,
            review: stored.review,
            pieces,
        };
        journal.check()?;
        Ok(journal)
    }

    /// Le journal se tient : formes connues, identifiants uniques, aucun texte
    /// cité qui manque.
    fn check(&self) -> Result<(), String> {
        if self.revision < 0 {
            return Err("invalid versions state".into());
        }
        let known_kind = |base: &Anchor| matches!(base.kind.as_str(), "git" | "session" | "legacy");
        if self.base.as_ref().is_some_and(|base| !known_kind(base) || !is_date(&base.ts)) {
            return Err("invalid base".into());
        }
        if self.current.as_ref().is_some_and(|mark| !is_date(&mark.ts)) {
            return Err("invalid current".into());
        }
        if self.milestone.as_ref().is_some_and(|mark| !is_date(&mark.ts)) {
            return Err("invalid milestone".into());
        }
        if self.snapshots.iter().any(|snapshot| !is_date(&snapshot.ts)) {
            return Err("invalid legacy snapshot".into());
        }
        let mut ids = HashSet::new();
        for step in &self.steps {
            if step.id.is_empty()
                || !ids.insert(step.id.as_str())
                || !is_date(&step.ts)
                || !SOURCES.contains(&step.source.as_str())
                || !STATUSES.contains(&step.status.as_str())
            {
                return Err("invalid intervention".into());
            }
        }
        if self.review.keys().any(String::is_empty) {
            return Err("invalid review".into());
        }
        match self.missing().first() {
            Some(hash) => Err(format!("missing text {hash}")),
            None => Ok(()),
        }
    }

    /// Empreintes citées par le journal.
    fn cited(&self) -> HashSet<&str> {
        let mut out = HashSet::new();
        out.extend(self.base.iter().map(|base| base.hash.as_str()));
        out.extend(self.current.iter().chain(&self.milestone).map(|mark| mark.hash.as_str()));
        out.extend(self.steps.iter().flat_map(|step| [step.from.as_str(), step.to.as_str()]));
        out.extend(self.snapshots.iter().map(|snapshot| snapshot.hash.as_str()));
        out.extend(self.review.values().flat_map(|d| [d.base.as_str(), d.text.as_str()]));
        out
    }

    fn missing(&self) -> Vec<String> {
        let mut out: Vec<String> = self
            .cited()
            .into_iter()
            .filter(|hash| !self.has_text(hash))
            .map(str::to_owned)
            .collect();
        out.sort();
        out
    }

    /// Applique les opérations d'un éditeur. En cas d'erreur le journal est à
    /// jeter : l'appelant l'a lu du disque et n'écrit rien.
    ///
    /// Chaque opération est rejouable : un pas déjà connu, une base déjà posée
    /// ne changent rien. Une réponse perdue ne bloque donc jamais la suite.
    pub fn apply(&mut self, ops: &Value) -> Result<(), OpError> {
        let list = ops
            .as_array()
            .filter(|list| list.len() <= 500)
            .ok_or_else(|| OpError::invalid("invalid ops"))?;
        for op in list {
            let op = op.as_object().ok_or_else(|| OpError::invalid("invalid op"))?;
            self.apply_one(op)?;
        }
        self.sort_steps();
        // Une décision ne vaut que pour un pas présent : celui-ci a pu partir
        // avec les plus anciens.
        let ids: HashSet<&str> = self.steps.iter().map(|step| step.id.as_str()).collect();
        self.review.retain(|id, _| ids.contains(id.as_str()));
        let missing = self.missing();
        if !missing.is_empty() {
            return Err(OpError::Missing(missing));
        }
        self.check().map_err(OpError::Invalid)?;
        self.collect();
        self.shrink(SOFT_LIMIT, SHRINK_TARGET);
        Ok(())
    }

    fn apply_one(&mut self, op: &Map<String, Value>) -> Result<(), OpError> {
        let kind = op
            .get("type")
            .and_then(Value::as_str)
            .ok_or_else(|| OpError::invalid("invalid op"))?;
        match op.get("texts") {
            None => {}
            Some(Value::Object(texts)) => {
                for (hash, text) in texts {
                    let text = text.as_str().ok_or_else(|| OpError::invalid("invalid text hash"))?;
                    if text.len() > TEXT_LIMIT {
                        return Err(OpError::invalid("text too large"));
                    }
                    if self.has_text(hash) {
                        continue;
                    }
                    if text_hash(text) != *hash {
                        return Err(OpError::invalid("invalid text hash"));
                    }
                    self.pieces.add(hash, text);
                }
            }
            Some(_) => return Err(OpError::invalid("invalid texts")),
        }
        if let Some(current) = op.get("current") {
            self.current = parse(current, "invalid current")?;
        }
        match kind {
            "init" => {
                if self.base.is_none() {
                    self.base = match op.get("base") {
                        Some(base) => parse(base, "invalid base")?,
                        None => None,
                    };
                }
                for snapshot in op.get("legacySnapshots").and_then(Value::as_array).into_iter().flatten() {
                    let snapshot: Snapshot = parse(snapshot, "invalid legacy snapshot")?;
                    let known = |other: &Snapshot| {
                        other.hash == snapshot.hash
                            && other.label == snapshot.label
                            && date(&other.ts) == date(&snapshot.ts)
                    };
                    if !self.snapshots.iter().any(known) {
                        self.snapshots.push(snapshot);
                    }
                }
            }
            "append" => {
                let step: Step = parse(op.get("intervention").unwrap_or(&Value::Null), "invalid intervention")?;
                if !self.steps.iter().any(|known| known.id == step.id) {
                    self.steps.push(step);
                }
            }
            // Jalon de comparaison (« Repartir d'ici », 2026-08-24) : base
            // d'AFFICHAGE, distincte de l'ancre `base` qui, elle, ne bouge
            // jamais (PIEGES_CONNUS §3b). Les pas d'avant restent au journal.
            "milestone" => {
                self.milestone = parse(
                    op.get("milestone").ok_or_else(|| OpError::invalid("invalid op"))?,
                    "invalid milestone",
                )?;
            }
            "set-current" => {
                if !op.contains_key("current") {
                    return Err(OpError::invalid("invalid op"));
                }
            }
            // Décision de revue durable (2026-09-11) : par passage ou « Tout
            // accepter ». `null` la retire. Ni `base` ni `current` ne changent.
            "review" => {
                let id = op
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty())
                    .ok_or_else(|| OpError::invalid("invalid op"))?;
                match op.get("review").ok_or_else(|| OpError::invalid("invalid op"))? {
                    Value::Null => {
                        self.review.remove(id);
                    }
                    decision => {
                        // `accepted` n'existe que sous la forme `true`.
                        if decision.get("accepted").is_some_and(|accepted| accepted != true) {
                            return Err(OpError::invalid("invalid review"));
                        }
                        self.review.insert(id.to_owned(), parse(decision, "invalid review")?);
                    }
                }
            }
            _ => return Err(OpError::invalid("invalid op type")),
        }
        Ok(())
    }

    fn sort_steps(&mut self) {
        self.steps
            .sort_by(|a, b| date(&a.ts).total_cmp(&date(&b.ts)).then_with(|| a.id.cmp(&b.id)));
    }

    /// Retire les textes que plus rien ne cite.
    fn collect(&mut self) {
        let mut pieces = std::mem::take(&mut self.pieces);
        pieces.keep(&self.cited());
        self.pieces = pieces;
    }

    /// Allège un journal de plus de `limit` octets, jusqu'à `target` : les
    /// séances d'écriture anciennes se replient, puis les pas les plus vieux
    /// partent. Un passage de l'agent encore à décider part en dernier : sans
    /// lui, sa revue se fermerait toute seule.
    fn shrink(&mut self, limit: usize, target: usize) {
        if self.weight() <= limit {
            return;
        }
        self.fold_sessions();
        self.collect();
        for pending_too in [false, true] {
            while self.weight() > target && self.steps.len() > 1 {
                let old = self.steps.len().saturating_sub(if pending_too { 1 } else { RECENT_STEPS });
                let batch = (self.steps.len() / 8).max(1);
                let leaving: HashSet<String> = self.steps[..old]
                    .iter()
                    .filter(|step| pending_too || !self.is_pending(step))
                    .take(batch)
                    .map(|step| step.id.clone())
                    .collect();
                if leaving.is_empty() {
                    break;
                }
                self.steps.retain(|step| !leaving.contains(&step.id));
                self.review.retain(|id, _| !leaving.contains(id));
                self.collect();
            }
        }
    }

    /// Écriture de l'agent que l'auteur n'a pas fini de relire.
    fn is_pending(&self, step: &Step) -> bool {
        AGENT_SOURCES.contains(&step.source.as_str())
            && step.status == "applied"
            && !self.review.get(&step.id).is_some_and(|decision| decision.accepted)
    }

    /// Replie les vieux enregistrements d'une même séance : d'une suite de
    /// petites sauvegardes il reste un pas, du premier texte au dernier.
    fn fold_sessions(&mut self) {
        let recent = self.steps.len().saturating_sub(RECENT_STEPS);
        let mut out: Vec<Step> = Vec::with_capacity(self.steps.len());
        for (at, step) in std::mem::take(&mut self.steps).into_iter().enumerate() {
            let plain = |step: &Step| {
                step.source == "user-save" && step.status == "applied" && !self.review.contains_key(&step.id)
            };
            match out.last_mut() {
                Some(last)
                    if at < recent
                        && plain(last)
                        && plain(&step)
                        && last.to == step.from
                        && date(&step.ts) - date(&last.ts) <= SESSION_GAP_MS =>
                {
                    let saves = last.saves + step.saves;
                    let from = std::mem::take(&mut last.from);
                    *last = Step { from, saves, ..step };
                }
                _ => out.push(step),
            }
        }
        out.retain(|step| step.from != step.to);
        self.steps = out;
    }

    /// Reprend d'un ancien journal ce qui y est plus récent : la version
    /// d'avant de l'app a servi entre-temps.
    fn absorb_newer(&mut self, other: &Journal) {
        let last = self.steps.iter().map(|step| date(&step.ts)).fold(f64::NEG_INFINITY, f64::max);
        let known: HashSet<String> = self.steps.iter().map(|step| step.id.clone()).collect();
        for step in &other.steps {
            if date(&step.ts) <= last || known.contains(&step.id) {
                continue;
            }
            self.steps.push(step.clone());
            if let Some(decision) = other.review.get(&step.id) {
                self.review.insert(step.id.clone(), decision.clone());
            }
        }
        let at = |mark: &Option<Mark>| mark.as_ref().map(|mark| date(&mark.ts));
        if at(&other.current) > at(&self.current) {
            self.current = other.current.clone();
        }
        for hash in self.missing() {
            if let Some(text) = other.text(&hash) {
                self.pieces.add(&hash, &text);
            }
        }
        self.sort_steps();
    }

    /// Journal d'un fichier v2 (textes entiers) ou v1 (instantanés).
    fn from_legacy(mut value: Value, path: &str) -> Result<Self, String> {
        if value.get("v").and_then(Value::as_i64) != Some(2) {
            return Self::from_v1(value, path);
        }
        let object = value.as_object_mut().ok_or("invalid versions state")?;
        let Some(Value::Object(texts)) = object.insert("texts".into(), json!([])) else {
            return Err("invalid versions state".into());
        };
        if object.get("review").is_some_and(Value::is_null) {
            object.remove("review");
        }
        let stored: Stored = serde_json::from_value(value).map_err(|error| error.to_string())?;
        // Dans l'ordre du journal : deux textes voisins partagent presque tout.
        let mut order: Vec<&str> = stored.base.iter().map(|base| base.hash.as_str()).collect();
        order.extend(stored.interventions.iter().flat_map(|step| [step.from.as_str(), step.to.as_str()]));
        order.extend(texts.keys().map(String::as_str));
        let mut pieces = Pieces::default();
        for hash in order {
            let Some(text) = texts.get(hash).and_then(Value::as_str) else {
                return Err(format!("missing text {hash}"));
            };
            if pieces.rank.contains_key(hash) {
                continue;
            }
            if text_hash(text) != hash {
                return Err("invalid text hash".into());
            }
            pieces.add(hash, text);
        }
        Self::assemble(stored, pieces)
    }

    fn from_v1(value: Value, path: &str) -> Result<Self, String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Item {
            b: String,
            t: Option<f64>,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct V1 {
            v: Option<i64>,
            #[serde(rename = "path")]
            _path: Option<String>,
            items: Vec<Item>,
            last: Option<String>,
        }
        let old: V1 = serde_json::from_value(value).map_err(|_| "invalid versions v1 schema")?;
        if old.v.unwrap_or(1) != 1 {
            return Err("invalid versions v1 schema".into());
        }
        let mut texts: Vec<(String, f64, String)> = old
            .items
            .into_iter()
            .enumerate()
            .map(|(i, item)| (item.b, item.t.unwrap_or(i as f64), format!("snapshot v1 {}", i + 1)))
            .collect();
        if let Some(last) = old.last {
            let ts = texts.last().map_or(0.0, |text| text.1);
            texts.push((last, ts, "dernier connu v1".into()));
        }
        let mut journal = Self::empty(path);
        for (text, ts, label) in &texts {
            let hash = text_hash(text);
            journal.pieces.add(&hash, text);
            journal.snapshots.push(Snapshot { hash, ts: json!(ts), label: label.clone() });
        }
        let snapshots = &journal.snapshots;
        journal.steps = (1..snapshots.len())
            .filter(|&i| snapshots[i - 1].hash != snapshots[i].hash)
            .map(|i| {
                let (from, to) = (&snapshots[i - 1].hash, &snapshots[i].hash);
                Step {
                    id: format!("legacy-{i}-{}-{}", &from[..8], &to[..8]),
                    from: from.clone(),
                    to: to.clone(),
                    ts: snapshots[i].ts.clone(),
                    source: "legacy".into(),
                    status: "applied".into(),
                    saves: 1,
                }
            })
            .collect();
        journal.base = snapshots.first().map(|first| Anchor {
            hash: first.hash.clone(),
            kind: "legacy".into(),
            sha: String::new(),
            ts: first.ts.clone(),
        });
        journal.current = snapshots.last().map(|last| Mark { hash: last.hash.clone(), ts: last.ts.clone() });
        journal.check()?;
        Ok(journal)
    }
}

/// Lit une partie d'opération ; une forme inattendue rend `message`.
fn parse<T: serde::de::DeserializeOwned>(value: &Value, message: &str) -> Result<T, OpError> {
    T::deserialize(value).map_err(|_| OpError::invalid(message))
}

/// Date d'un pas : un nombre (ou son écriture), `null` quand elle est inconnue.
fn is_date(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::Number(n) => n.as_f64().is_some_and(f64::is_finite),
        Value::String(s) => s.parse::<f64>().is_ok(),
        _ => false,
    }
}

fn date(value: &Value) -> f64 {
    match value {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => s.parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

/// SHA-256 hexadécimal du texte : l'empreinte que calcule aussi l'éditeur.
pub fn text_hash(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

// ---- morceaux ---------------------------------------------------------------

/// Textes en morceaux partagés, dans l'ordre où ils sont arrivés.
#[derive(Debug, Clone, Default)]
struct Pieces {
    chunks: Vec<String>,
    texts: Vec<(String, Vec<u32>)>,
    /// Empreinte d'un texte → sa place dans `texts`.
    rank: HashMap<String, usize>,
    /// Morceau → son numéro. Rempli au premier ajout.
    known: HashMap<String, u32>,
}

impl PartialEq for Pieces {
    fn eq(&self, other: &Self) -> bool {
        self.chunks == other.chunks && self.texts == other.texts
    }
}

impl Pieces {
    fn text(&self, hash: &str) -> Option<String> {
        let (_, list) = &self.texts[*self.rank.get(hash)?];
        let size = list.iter().map(|&at| self.chunks[at as usize].len()).sum();
        let mut out = String::with_capacity(size);
        for &at in list {
            out.push_str(&self.chunks[at as usize]);
        }
        Some(out)
    }

    fn add(&mut self, hash: &str, text: &str) {
        if self.rank.contains_key(hash) {
            return;
        }
        if self.known.is_empty() {
            self.known = self.chunks.iter().cloned().zip(0..).collect();
        }
        let mut list = Vec::new();
        for piece in cut(text) {
            let at = match self.known.get(piece) {
                Some(&at) => at,
                None => {
                    let at = self.chunks.len() as u32;
                    self.chunks.push(piece.to_owned());
                    self.known.insert(piece.to_owned(), at);
                    at
                }
            };
            list.push(at);
        }
        self.rank.insert(hash.to_owned(), self.texts.len());
        self.texts.push((hash.to_owned(), list));
    }

    /// Ne garde que les textes `cited` et leurs morceaux.
    fn keep(&mut self, cited: &HashSet<&str>) {
        if self.texts.iter().all(|(hash, _)| cited.contains(hash.as_str())) {
            return;
        }
        self.texts.retain(|(hash, _)| cited.contains(hash.as_str()));
        let mut used = vec![false; self.chunks.len()];
        for (_, list) in &self.texts {
            for &at in list {
                used[at as usize] = true;
            }
        }
        let mut moved = vec![0u32; self.chunks.len()];
        let mut next = 0;
        for (at, used) in used.iter().enumerate() {
            moved[at] = next;
            next += u32::from(*used);
        }
        let mut at = 0;
        self.chunks.retain(|_| {
            at += 1;
            used[at - 1]
        });
        for (_, list) in &mut self.texts {
            for at in list {
                *at = moved[*at as usize];
            }
        }
        self.rank = rank_of(&self.texts);
        self.known.clear();
    }

    /// Forme écrite d'un texte, par rapport au texte de la ligne d'avant :
    /// `[morceaux communs au début, à la fin, début, nombre, début, nombre…]`.
    fn rows(&self) -> Vec<(&str, Vec<u32>)> {
        let mut previous: &[u32] = &[];
        let mut out = Vec::with_capacity(self.texts.len());
        for (hash, list) in &self.texts {
            let head = previous.iter().zip(list).take_while(|(a, b)| a == b).count();
            let tail = previous[head..]
                .iter()
                .rev()
                .zip(list[head..].iter().rev())
                .take_while(|(a, b)| a == b)
                .count();
            let mut row = vec![head as u32, tail as u32];
            for &at in &list[head..list.len() - tail] {
                let count = row.len();
                if count > 2 && row[count - 2] + row[count - 1] == at {
                    row[count - 1] += 1;
                } else {
                    row.extend([at, 1]);
                }
            }
            out.push((hash.as_str(), row));
            previous = list;
        }
        out
    }

    fn from_rows(chunks: Vec<String>, rows: Vec<(String, Vec<u32>)>) -> Result<Self, String> {
        let bad = || "texte du journal illisible".to_owned();
        let mut texts: Vec<(String, Vec<u32>)> = Vec::with_capacity(rows.len());
        for (hash, row) in rows {
            let previous: &[u32] = texts.last().map_or(&[], |(_, list)| list);
            let [head, tail, runs @ ..] = row.as_slice() else { return Err(bad()) };
            let (head, tail) = (*head as usize, *tail as usize);
            if head + tail > previous.len() || runs.len() % 2 != 0 {
                return Err(bad());
            }
            let mut list = previous[..head].to_vec();
            for run in runs.chunks_exact(2) {
                let end = run[0].checked_add(run[1]).ok_or_else(bad)?;
                if end as usize > chunks.len() {
                    return Err(bad());
                }
                list.extend(run[0]..end);
            }
            list.extend_from_slice(&previous[previous.len() - tail..]);
            texts.push((hash, list));
        }
        let rank = rank_of(&texts);
        if rank.len() != texts.len() {
            return Err(bad());
        }
        Ok(Self { chunks, texts, rank, known: HashMap::new() })
    }
}

fn rank_of(texts: &[(String, Vec<u32>)]) -> HashMap<String, usize> {
    texts.iter().enumerate().map(|(at, (hash, _))| (hash.clone(), at)).collect()
}

/// Coupe un texte en morceaux : un paragraphe, ou une quinzaine de lignes là
/// où il n'y a pas de ligne vide (code, bibliographie). La coupe ne dépend que
/// de la ligne elle-même, jamais de sa place : une retouche ne change que le
/// morceau qu'elle touche.
fn cut(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let (mut start, mut end) = (0, 0);
    for line in text.split_inclusive('\n') {
        end += line.len();
        if line.trim().is_empty() || line_hash(line) % 16 == 0 {
            out.push(&text[start..end]);
            start = end;
        }
    }
    if start < end {
        out.push(&text[start..end]);
    }
    out
}

/// FNV-1a : rapide, et le même partout.
fn line_hash(line: &str) -> u32 {
    line.bytes().fold(0x811c_9dc5, |hash, byte| (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193))
}

// ---- fichiers ---------------------------------------------------------------

/// Fichiers du journal `key` (md5 du chemin réel du document) dans `dir`.
#[derive(Debug, Clone)]
pub struct JournalFiles {
    dir: PathBuf,
    key: String,
}

impl JournalFiles {
    pub fn new(dir: &Path, key: &str) -> Self {
        Self { dir: dir.to_path_buf(), key: key.to_owned() }
    }

    /// Le journal.
    pub fn main(&self) -> PathBuf {
        self.dir.join(format!("{}.v3.json", self.key))
    }

    /// L'écriture précédente.
    fn backup(&self) -> PathBuf {
        self.dir.join(format!("{}.v3.json.bak", self.key))
    }

    /// Journal des versions précédentes de l'app : lu, jamais réécrit.
    fn legacy(&self) -> PathBuf {
        self.dir.join(format!("{}.json", self.key))
    }

    fn legacy_backup(&self) -> PathBuf {
        self.dir.join(format!("{}.json.bak", self.key))
    }

    /// Même verrou que les versions précédentes de l'app.
    fn lock(&self) -> PathBuf {
        self.dir.join(format!("{}.json.lock", self.key))
    }

    /// Lit le journal du document `path`. Jamais d'erreur : un fichier
    /// illisible est copié de côté et l'écriture d'avant prend sa place ; sans
    /// aucun fichier lisible, le journal est vide. Sans verrou : chaque
    /// écriture remplace le fichier d'un bloc.
    pub fn read(&self, path: &str) -> Journal {
        self.read_checked(path).map(|(journal, _)| journal).unwrap_or_else(|_| Journal::empty(path))
    }

    /// Distinguer une récupération de l'absence normale de journal. Les
    /// erreurs d'E/S et de copie interdisent une écriture sur une base vide.
    pub fn read_checked(&self, path: &str) -> Result<(Journal, bool), String> {
        let mut recovered = false;
        let decode = |raw: &[u8]| Journal::from_slice(&inflate(raw));
        let mut journal = load(&self.main(), decode, &mut recovered)?;
        if journal.is_none() {
            journal = load(&self.backup(), decode, &mut recovered)?;
            recovered |= journal.is_some();
        }
        // Une ancienne version de l'app a éventuellement servi depuis.
        if journal.is_none() || modified(&self.legacy()) > modified(&self.main()) {
            let legacy = |raw: &[u8]| {
                let value: Value = serde_json::from_slice(&inflate(raw)).map_err(|e| e.to_string())?;
                Journal::from_legacy(value, path)
            };
            let mut old = load(&self.legacy(), legacy, &mut recovered)?;
            if old.is_none() {
                old = load(&self.legacy_backup(), legacy, &mut recovered)?;
                recovered |= old.is_some();
            }
            if let Some(old) = old {
                if let Some(current) = &mut journal {
                    current.absorb_newer(&old);
                } else {
                    journal = Some(old);
                }
            }
        }
        Ok((journal.unwrap_or_else(|| Journal::empty(path)), recovered))
    }

    /// Lit le journal, laisse `change` le modifier et l'écrit si elle réussit,
    /// d'un seul tenant : deux serveurs peuvent servir le même projet, `flock`
    /// sur un fichier voisin les fait passer l'un après l'autre (chaque appel
    /// ouvre son propre descripteur). Appel bloquant : à lancer hors des
    /// threads réseau.
    pub fn update<T, E>(
        &self,
        path: &str,
        change: impl FnOnce(&mut Journal) -> Result<T, E>,
    ) -> Result<Result<T, E>, String> {
        fs::create_dir_all(&self.dir).map_err(|error| error.to_string())?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.lock())
            .map_err(|error| error.to_string())?;
        lock.lock_exclusive().map_err(|error| error.to_string())?;
        let (mut journal, recovered) = self.read_checked(path)?;
        let out = match change(&mut journal) {
            Ok(value) => self.write(&journal, recovered).map(|()| Ok(value)),
            Err(error) => Ok(Err(error)),
        };
        let _ = FileExt::unlock(&lock);
        out
    }

    /// Écrit le journal ; l'écriture d'avant reste en `.bak`.
    fn write(&self, journal: &Journal, recovered: bool) -> Result<(), String> {
        let encoder = GzEncoder::new(Vec::new(), Compression::fast());
        let mut out = BufWriter::with_capacity(64 * 1024, encoder);
        serde_json::to_writer(&mut out, journal).map_err(|error| error.to_string())?;
        let encoder = out.into_inner().map_err(|error| error.to_string())?;
        let data = encoder.finish().map_err(|error| error.to_string())?;
        // Une archive gzip intacte peut contenir un journal JSON invalide.
        // Ne jamais remplacer la bonne sauvegarde par cette archive.
        if !recovered {
            self.keep_previous()?;
        }
        durable::write_durable(&self.main(), &data).map_err(|error| error.to_string())
    }

    /// Le fichier courant a déjà été validé sous le même verrou. Le
    /// sauvegarder sans le décompresser une deuxième fois. En cas d'échec
    /// de la copie, laisser les deux versions en place.
    fn keep_previous(&self) -> Result<(), String> {
        let main = self.main();
        if !main.try_exists().map_err(|e| e.to_string())? {
            return Ok(());
        }
        let backup = self.backup();
        let tmp = durable::tmp_path(&backup);
        if let Err(e) = fs::hard_link(&main, &tmp) {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                return Err(e.to_string());
            }
            durable::copy_new(&main, &tmp).map_err(|e| e.to_string())?;
        }
        if let Err(error) = fs::rename(&tmp, &backup) {
            let _ = fs::remove_file(&tmp);
            return Err(error.to_string());
        }
        Ok(())
    }
}

/// Clés des journaux du dossier `dir`, dans l'ordre.
pub fn journal_keys(dir: &Path) -> Vec<String> {
    let mut keys: Vec<String> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let key = name.strip_suffix(".v3.json").or_else(|| name.strip_suffix(".json"))?;
            (key.len() == 32 && key.bytes().all(|c| c.is_ascii_hexdigit())).then(|| key.to_owned())
        })
        .collect();
    keys.sort();
    keys.dedup();
    keys
}

/// Lit et décode un fichier. Illisible : copie de côté, et `None`.
fn load(
    file: &Path,
    decode: impl Fn(&[u8]) -> Result<Journal, String>,
    recovered: &mut bool,
) -> Result<Option<Journal>, String> {
    let raw = match fs::read(file) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    match decode(&raw) {
        Ok(journal) => Ok(Some(journal)),
        Err(reason) => {
            let error = durable::unreadable(file, &raw, reason);
            if matches!(error, durable::StoreError::Unreadable { copy: None, .. }) {
                return Err(error.to_string());
            }
            *recovered = true;
            Ok(None)
        }
    }
}

/// Contenu d'un fichier gzip ; les tout premiers journaux étaient en clair.
fn inflate(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    match GzDecoder::new(raw).read_to_end(&mut out) {
        Ok(_) => out,
        Err(_) => raw.to_vec(),
    }
}

fn modified(file: &Path) -> Option<std::time::SystemTime> {
    fs::metadata(file).and_then(|meta| meta.modified()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// Tirage reproductible, sans dépendance.
    struct Dice(u64);

    impl Dice {
        fn roll(&mut self, max: usize) -> usize {
            self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (self.0 >> 33) as usize % max.max(1)
        }
    }

    fn sentence(dice: &mut Dice) -> String {
        const WORDS: &[&str] = &["albédo", "glacier", "neige", "suie", "fonte", "mesure", "été", "\\cite{Hock2005}", "surface"];
        let words: Vec<&str> = (0..12).map(|_| WORDS[dice.roll(WORDS.len())]).collect();
        format!("{}.", words.join(" "))
    }

    /// Chapitre fictif d'environ `size` octets : paragraphes d'une ligne,
    /// séparés par des lignes vides, comme un manuscrit.
    fn chapter(dice: &mut Dice, size: usize) -> Vec<String> {
        let mut out = Vec::new();
        let mut total = 0;
        while total < size {
            let paragraph = (0..6).map(|_| sentence(dice)).collect::<Vec<_>>().join(" ");
            total += paragraph.len() + 2;
            out.push(paragraph);
        }
        out
    }

    fn text_of(paragraphs: &[String]) -> String {
        let mut text = paragraphs.join("\n\n");
        text.push('\n');
        text
    }

    fn save(id: &str, from: &str, to: &str, ts: f64, source: &str) -> Value {
        let (h_from, h_to) = (text_hash(from), text_hash(to));
        json!({"type": "append", "texts": {&h_from: from, &h_to: to},
            "intervention": {"id": id, "fromHash": &h_from, "toHash": &h_to, "ts": ts,
                "source": source, "status": "applied"},
            "current": {"hash": &h_to, "ts": ts}})
    }

    fn begin(text: &str) -> Value {
        let hash = text_hash(text);
        json!({"type": "init", "texts": {&hash: text},
            "base": {"hash": &hash, "kind": "session", "sha": "", "ts": 0},
            "current": {"hash": &hash, "ts": 0}})
    }

    fn reread(journal: &Journal) -> Journal {
        Journal::from_slice(&serde_json::to_vec(journal).unwrap()).unwrap()
    }

    #[test]
    fn la_coupe_rend_le_texte_et_ne_bouge_qu_autour_d_une_retouche() {
        let mut dice = Dice(1);
        for round in 0..60 {
            let mut paragraphs = chapter(&mut dice, 40_000);
            // Une fois sur deux : des lignes courtes sans ligne vide (code).
            let code = round % 2 == 1;
            let render = |parts: &[String]| if code { parts.join("\n").replace(". ", ".\n") } else { text_of(parts) };
            let before = render(&paragraphs);
            assert_eq!(cut(&before).concat(), before);
            let at = dice.roll(paragraphs.len());
            paragraphs[at] = sentence(&mut dice);
            let after = render(&paragraphs);
            let known: HashSet<&str> = cut(&before).into_iter().collect();
            let pieces = cut(&after);
            let fresh: usize = pieces.iter().filter(|piece| !known.contains(*piece)).map(|piece| piece.len()).sum();
            assert_eq!(pieces.concat(), after);
            assert!(fresh < after.len() / 3, "tour {round} : {fresh} octets neufs sur {}", after.len());
        }
    }

    #[test]
    fn les_textes_se_relisent_a_l_identique() {
        let mut dice = Dice(7);
        for round in 0..60 {
            let mut pieces = Pieces::default();
            let mut texts = Vec::new();
            let mut paragraphs = chapter(&mut dice, 3_000);
            for _ in 0..1 + dice.roll(25) {
                match dice.roll(5) {
                    0 => {
                        let at = dice.roll(paragraphs.len());
                        paragraphs.remove(at);
                    }
                    1 => {
                        // un passage déplacé
                        let from = dice.roll(paragraphs.len().max(1));
                        if !paragraphs.is_empty() {
                            let moved = paragraphs.remove(from);
                            paragraphs.insert(dice.roll(paragraphs.len() + 1), moved);
                        }
                    }
                    2 => paragraphs.clear(),
                    _ => paragraphs.insert(dice.roll(paragraphs.len() + 1), sentence(&mut dice)),
                }
                if paragraphs.is_empty() {
                    paragraphs.push(sentence(&mut dice));
                }
                let text = text_of(&paragraphs);
                pieces.add(&text_hash(&text), &text);
                texts.push(text);
            }
            let rows: Vec<(String, Vec<u32>)> = pieces.rows().into_iter().map(|(h, row)| (h.to_owned(), row)).collect();
            let back = Pieces::from_rows(pieces.chunks.clone(), rows).unwrap();
            for text in &texts {
                assert_eq!(back.text(&text_hash(text)).as_ref(), Some(text), "tour {round}");
            }
            // Et encore après avoir retiré la moitié des textes.
            let kept: Vec<String> = texts.iter().step_by(2).map(|text| text_hash(text)).collect();
            let mut thin = back;
            thin.keep(&kept.iter().map(String::as_str).collect());
            for text in texts.iter().step_by(2) {
                assert_eq!(thin.text(&text_hash(text)).as_ref(), Some(text), "tour {round}, allégé");
            }
            let used: HashSet<u32> = thin.texts.iter().flat_map(|(_, list)| list.iter().copied()).collect();
            assert_eq!(used.len(), thin.chunks.len(), "tour {round} : morceaux orphelins");
        }
    }

    #[test]
    fn des_lignes_abimees_sont_refusees_sans_panique() {
        let chunks = vec!["a\n".to_owned(), "b\n".to_owned()];
        for row in [vec![], vec![0], vec![1, 0], vec![0, 1], vec![0, 0, 0], vec![0, 0, 1, 2], vec![0, 0, u32::MAX, 2]] {
            let rows = vec![("x".to_owned(), row.clone())];
            assert!(Pieces::from_rows(chunks.clone(), rows).is_err(), "{row:?}");
        }
        assert!(Pieces::from_rows(chunks.clone(), vec![("x".into(), vec![0, 0, 0, 2])]).is_ok());
        assert!(Pieces::from_rows(chunks, vec![("x".into(), vec![0, 0]), ("x".into(), vec![0, 0])]).is_err());
    }

    /// L'ancien journal refusait tout à partir de la 96e sauvegarde d'un
    /// chapitre de 86 Ko.
    #[test]
    fn un_chapitre_s_enregistre_quatre_cents_fois_sans_refus() {
        let mut dice = Dice(3);
        let mut paragraphs = chapter(&mut dice, 86_000);
        let mut text = text_of(&paragraphs);
        let mut journal = Journal::empty("/x/chapitre.tex");
        journal.apply(&json!([begin(&text)])).unwrap();
        let mut texts = vec![text.clone()];
        for n in 1..=400 {
            let at = dice.roll(paragraphs.len());
            paragraphs[at] = format!("{} {}", sentence(&mut dice), sentence(&mut dice));
            let next = text_of(&paragraphs);
            // Une sauvegarde par minute, une pause d'une heure toutes les 40.
            let ts = f64::from(n * 60 + n / 40 * 3600) * 1000.0;
            journal
                .apply(&json!([save(&format!("s{n}"), &text, &next, ts, "user-save")]))
                .unwrap_or_else(|error| panic!("sauvegarde {n} : {error:?}"));
            texts.push(next.clone());
            text = next;
        }
        assert!(journal.weight() < 500_000, "{} octets", journal.weight());
        let whole = reread(&journal);
        assert_eq!(whole.steps.len(), 400);
        for (step, pair) in whole.steps.iter().zip(texts.windows(2)) {
            assert_eq!(whole.text(&step.from).as_ref(), Some(&pair[0]));
            assert_eq!(whole.text(&step.to).as_ref(), Some(&pair[1]));
        }
        // Trop lourd : le détail des vieilles séances se replie, les cent
        // derniers pas restent un par un, et rien ne se perd du compte.
        let weight = journal.weight();
        journal.shrink(weight - 1, weight);
        let folded = reread(&journal);
        assert!(folded.steps.len() < 120, "{} pas", folded.steps.len());
        assert_eq!(folded.steps.iter().map(|step| step.saves).sum::<u32>(), 400);
        assert_eq!(folded.steps[folded.steps.len() - 100..], whole.steps[300..]);
        for pair in folded.steps.windows(2) {
            assert_eq!(pair[0].to, pair[1].from);
        }
        assert_eq!(folded.text(&folded.steps[0].from).as_ref(), Some(&texts[0]));
        assert_eq!(folded.text(&folded.current.as_ref().unwrap().hash).as_ref(), Some(&text));
        assert_eq!(folded.text(&folded.base.as_ref().unwrap().hash).as_ref(), Some(&texts[0]));
    }

    /// Une thèse d'un seul fichier ne passait pas la 9e sauvegarde.
    #[test]
    fn une_these_d_un_seul_fichier_s_enregistre_aussi() {
        let mut dice = Dice(5);
        let mut paragraphs = chapter(&mut dice, 880_000);
        let mut text = text_of(&paragraphs);
        let mut journal = Journal::empty("/x/these.tex");
        journal.apply(&json!([begin(&text)])).unwrap();
        for n in 1..=20 {
            let at = dice.roll(paragraphs.len());
            paragraphs[at] = sentence(&mut dice);
            let next = text_of(&paragraphs);
            journal.apply(&json!([save(&format!("s{n}"), &text, &next, f64::from(n) * 60_000.0, "user-save")])).unwrap();
            text = next;
        }
        assert_eq!(journal.steps.len(), 20);
        assert!(journal.weight() < 950_000, "{} octets", journal.weight());
        assert!(serde_json::to_vec(&journal).unwrap().len() < 1_000_000);
    }

    /// L'agent récrit tout le document à chaque passage : le journal garde les
    /// derniers, il ne refuse jamais.
    #[test]
    fn un_document_recrit_en_entier_ne_bloque_pas_non_plus() {
        let mut dice = Dice(11);
        let mut text = text_of(&chapter(&mut dice, 500_000));
        let mut journal = Journal::empty("/x/these.tex");
        journal.apply(&json!([begin(&text)])).unwrap();
        for n in 1..=12 {
            let next = text_of(&chapter(&mut dice, 500_000));
            journal.apply(&json!([save(&format!("a{n}"), &text, &next, f64::from(n), "external-reload")])).unwrap();
            text = next;
            assert_eq!(journal.steps.last().unwrap().id, format!("a{n}"), "le dernier pas reste toujours");
        }
        assert!(journal.steps.len() >= 2 && journal.steps.len() < 12, "{}", journal.steps.len());
        assert_eq!(journal.text(&journal.steps.last().unwrap().to), Some(text));
    }

    #[test]
    fn le_repli_garde_les_decisions_et_les_passages_a_decider() {
        let mut dice = Dice(13);
        let mut paragraphs = chapter(&mut dice, 20_000);
        let mut text = text_of(&paragraphs);
        let mut journal = Journal::empty("/x/a.tex");
        journal.apply(&json!([begin(&text)])).unwrap();
        for n in 1..=400 {
            let at = dice.roll(paragraphs.len());
            paragraphs[at] = sentence(&mut dice);
            let next = text_of(&paragraphs);
            let source = if n % 50 == 0 { "external-reload" } else { "user-save" };
            journal.apply(&json!([save(&format!("s{n:03}"), &text, &next, n as f64 * 1000.0, source)])).unwrap();
            text = next;
        }
        // Le premier passage de l'agent est décidé, les autres attendent.
        let first = journal.steps.iter().find(|step| step.source == "external-reload").unwrap().clone();
        journal.apply(&json!([{"type": "review", "id": first.id,
            "review": {"baseHash": first.to, "textHash": first.to, "accepted": true}}])).unwrap();
        let pending: Vec<String> = journal.steps.iter().filter(|step| journal.is_pending(step)).map(|step| step.id.clone()).collect();
        assert_eq!(pending.len(), 7);
        let whole = journal.weight();
        journal.shrink(whole - 1, whole * 3 / 4);
        assert!(journal.weight() <= whole * 3 / 4, "{} sur {whole}", journal.weight());
        for id in &pending {
            assert!(journal.steps.iter().any(|step| step.id == *id), "{id} attend encore une décision");
        }
        assert_eq!(journal.review.len(), 1);
        journal.check().unwrap();
        // La suite des pas reste d'un seul tenant : chacun part du texte où le
        // précédent s'arrête.
        for pair in journal.steps.windows(2) {
            assert_eq!(pair[0].to, pair[1].from);
        }
        // Beaucoup trop lourd : même les passages à décider partent, sauf le dernier pas.
        journal.shrink(1, 1);
        assert_eq!(journal.steps.len(), 1);
        assert_eq!(journal.steps[0].id, "s400");
        journal.check().unwrap();
    }

    #[test]
    fn rejouer_une_operation_ne_change_rien() {
        let mut journal = Journal::empty("/x/a.tex");
        let ops = json!([begin("un\n"), save("i-1", "un\n", "deux\n", 1.0, "user-save")]);
        journal.apply(&ops).unwrap();
        let once = journal.clone();
        journal.apply(&ops).unwrap();
        assert_eq!(journal, once);
        // Une autre base, ou un autre contenu sous le même identifiant : ce
        // qui est au journal reste.
        journal.apply(&json!([begin("ailleurs\n"), save("i-1", "un\n", "trois\n", 1.0, "user-save"),
            {"type": "set-current", "current": {"hash": text_hash("deux\n"), "ts": 1.0}}])).unwrap();
        assert_eq!(journal.base, once.base);
        assert_eq!(journal.steps, once.steps);
    }

    #[test]
    fn un_texte_parti_est_redemande() {
        let mut journal = Journal::empty("/x/a.tex");
        journal.apply(&json!([begin("un\n"), save("i-1", "un\n", "deux\n", 1.0, "user-save")])).unwrap();
        let gone = text_hash("parti\n");
        let review = |texts: Value| json!([{"type": "review", "id": "i-1", "texts": texts,
            "review": {"baseHash": &gone, "textHash": text_hash("deux\n")}}]);
        assert_eq!(journal.clone().apply(&review(json!({}))), Err(OpError::Missing(vec![gone.clone()])));
        journal.apply(&review(json!({&gone: "parti\n"}))).unwrap();
        assert_eq!(journal.review["i-1"].base, gone);
    }

    #[test]
    fn les_operations_mal_formees_sont_refusees() {
        let hash = text_hash("un\n");
        let zero = "0".repeat(64);
        for (op, message) in [
            (json!({"type": "autre"}), "invalid op type"),
            (json!({}), "invalid op"),
            (json!({"type": "set-current"}), "invalid op"),
            (json!({"type": "milestone"}), "invalid op"),
            (json!({"type": "review", "id": "", "review": null}), "invalid op"),
            (json!({"type": "review", "review": null}), "invalid op"),
            (json!({"type": "review", "id": "i-1", "review": {"baseHash": hash}}), "invalid review"),
            (json!({"type": "review", "id": "i-1", "review": {"baseHash": hash, "textHash": hash, "accepted": false}}), "invalid review"),
            (json!({"type": "append", "intervention": {"id": "x"}}), "invalid intervention"),
            (json!({"type": "append", "intervention": {"id": "x", "fromHash": hash, "toHash": hash, "ts": 1,
                "source": "inconnue", "status": "applied"}}), "invalid intervention"),
            (json!({"type": "append", "intervention": {"id": "", "fromHash": hash, "toHash": hash, "ts": 1,
                "source": "user-save", "status": "applied"}}), "invalid intervention"),
            (json!({"type": "set-current", "current": {"hash": hash, "ts": true}}), "invalid current"),
            (json!({"type": "set-current", "current": null, "texts": {&zero: "un\n"}}), "invalid text hash"),
            (json!({"type": "set-current", "current": null, "texts": []}), "invalid texts"),
        ] {
            let mut journal = Journal::empty("/x/a.tex");
            journal.apply(&json!([begin("un\n"), save("i-1", "un\n", "deux\n", 1.0, "user-save")])).unwrap();
            assert_eq!(journal.apply(&json!([op])), Err(OpError::Invalid(message.into())), "{op}");
        }
        assert!(Journal::empty("/x").apply(&json!({})).is_err());
        assert!(Journal::empty("/x").apply(&Value::Array(vec![json!({"type": "set-current", "current": null}); 501])).is_err());
    }

    /// Décisions de revue durables (2026-09-11) : elles vivent au journal,
    /// jamais seulement dans le `localStorage` de la vue web (§1).
    #[test]
    fn une_decision_garde_ses_textes_et_se_retire() {
        let mut journal = Journal::empty("/x/a.tex");
        journal.apply(&json!([begin("avant\n"), save("i-1", "avant\n", "apres\n", 2.0, "external-reload")])).unwrap();
        let (after, adjusted) = (text_hash("apres\n"), text_hash("avant ajuste\n"));
        journal.apply(&json!([{"type": "review", "id": "i-1", "texts": {&adjusted: "avant ajuste\n"},
            "review": {"baseHash": &adjusted, "textHash": &after}}])).unwrap();
        assert_eq!(journal.text(&adjusted).as_deref(), Some("avant ajuste\n"));
        assert!(journal.is_pending(&journal.steps[0]), "un passage reste à décider");
        journal.apply(&json!([{"type": "review", "id": "i-1",
            "review": {"baseHash": &after, "textHash": &after, "accepted": true}}])).unwrap();
        assert!(!journal.is_pending(&journal.steps[0]));
        assert_eq!(journal.text(&adjusted), None, "l'ancienne base ajustée n'est plus citée");
        let written = serde_json::to_value(&journal).unwrap();
        assert_eq!(written["review"]["i-1"]["accepted"], json!(true));
        journal.apply(&json!([{"type": "review", "id": "i-1", "review": null}])).unwrap();
        assert!(journal.review.is_empty());
        // Une décision sur un pas parti ne compte plus, sans erreur.
        journal.apply(&json!([{"type": "review", "id": "parti",
            "review": {"baseHash": "0".repeat(64), "textHash": &after}}])).unwrap();
        assert!(journal.review.is_empty());
    }

    // ---- fichiers ----

    fn files(dir: &Path) -> JournalFiles {
        JournalFiles::new(dir, &"a".repeat(32))
    }

    fn gzip(value: &Value) -> Vec<u8> {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(value.to_string().as_bytes()).unwrap();
        encoder.finish().unwrap()
    }

    fn write(files: &JournalFiles, ops: &Value) {
        files
            .update("/x/a.tex", |journal| {
                journal.apply(ops)?;
                journal.revision += 1;
                Ok::<_, OpError>(())
            })
            .unwrap()
            .unwrap();
    }

    fn v2(steps: &[(&str, &str, &str, f64)], revision: i64) -> Value {
        let mut texts = Map::new();
        let interventions: Vec<Value> = steps
            .iter()
            .map(|(id, from, to, ts)| {
                texts.insert(text_hash(from), json!(from));
                texts.insert(text_hash(to), json!(to));
                json!({"id": id, "fromHash": text_hash(from), "toHash": text_hash(to), "ts": ts,
                    "source": "user-save", "status": "applied"})
            })
            .collect();
        let (first, last) = (text_hash(steps[0].1), text_hash(steps[steps.len() - 1].2));
        json!({"v": 2, "path": "/x/a.tex", "revision": revision, "texts": texts, "interventions": interventions,
            "base": {"hash": first, "kind": "git", "sha": "c0ffee", "ts": null}, "legacySnapshots": [],
            "current": {"hash": last, "ts": steps[steps.len() - 1].3},
            "review": {steps[0].0: {"baseHash": first, "textHash": first, "accepted": true}}})
    }

    #[test]
    fn l_ancien_journal_est_repris_et_reste_intact() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path());
        let old = gzip(&v2(&[("i-1", "un\n", "deux\n", 1.0), ("i-2", "deux\n", "trois\n", 2.0)], 7));
        fs::write(files.legacy(), &old).unwrap();
        let journal = files.read("/x/a.tex");
        assert_eq!(journal.revision, 7);
        assert_eq!(journal.steps.len(), 2);
        assert_eq!(journal.text(&journal.steps[1].to).as_deref(), Some("trois\n"));
        assert_eq!(journal.base.as_ref().unwrap().kind, "git");
        assert!(journal.review["i-1"].accepted);
        assert!(!files.main().exists(), "lire n'écrit rien");
        write(&files, &json!([save("i-3", "trois\n", "quatre\n", 3.0, "user-save")]));
        assert_eq!(fs::read(files.legacy()).unwrap(), old, "la version d'avant de l'app le lit encore");
        let journal = files.read("/x/a.tex");
        assert_eq!((journal.revision, journal.steps.len()), (8, 3));
    }

    #[test]
    fn un_journal_v1_est_repris() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path());
        let v1 = json!({"v": 1, "path": "/x/a.tex", "items": [{"b": "un\n", "t": 10}, {"b": "deux\n", "t": 20}], "last": "trois\n"});
        fs::write(files.legacy(), v1.to_string()).unwrap();
        let journal = files.read("/x/a.tex");
        assert_eq!(journal.steps.len(), 2);
        assert!(journal.steps.iter().all(|step| step.source == "legacy"));
        assert_eq!(journal.snapshots.len(), 3);
        assert_eq!(journal.text(&journal.current.as_ref().unwrap().hash).as_deref(), Some("trois\n"));
        assert_eq!(journal.text(&journal.base.as_ref().unwrap().hash).as_deref(), Some("un\n"));
        // Rien à reprendre : un journal vide, sans base.
        fs::write(files.legacy(), json!({"v": 1, "items": [], "last": null}).to_string()).unwrap();
        assert_eq!(files.read("/x/a.tex"), Journal::empty("/x/a.tex"));
    }

    /// Retour à la version d'avant de l'app, puis de nouveau à celle-ci : ce
    /// qui a été enregistré entre-temps revient au journal, sous son auteur.
    #[test]
    fn les_pas_ecrits_par_la_version_d_avant_reviennent() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path());
        let touch = |file: &Path, seconds: u64| {
            let at = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000 + seconds);
            fs::File::options().append(true).open(file).unwrap().set_modified(at).unwrap();
        };
        fs::write(files.legacy(), gzip(&v2(&[("i-1", "un\n", "deux\n", 1.0)], 1))).unwrap();
        write(&files, &json!([save("i-2", "deux\n", "trois\n", 2.0, "user-save")]));
        touch(&files.main(), 100);
        // L'ancien fichier recopié plus tard (sauvegarde, transfert) sans rien
        // de neuf : le journal ne recule pas.
        touch(&files.legacy(), 200);
        let journal = files.read("/x/a.tex");
        assert_eq!(journal.steps.len(), 2);
        assert_eq!(journal.text(&journal.current.as_ref().unwrap().hash).as_deref(), Some("trois\n"));
        // La version d'avant enregistre deux fois.
        let old = v2(&[("i-1", "un\n", "deux\n", 1.0), ("i-8", "trois\n", "huit\n", 8.0), ("i-9", "huit\n", "neuf\n", 9.0)], 3);
        fs::write(files.legacy(), gzip(&old)).unwrap();
        touch(&files.legacy(), 300);
        let journal = files.read("/x/a.tex");
        let ids: Vec<&str> = journal.steps.iter().map(|step| step.id.as_str()).collect();
        assert_eq!(ids, ["i-1", "i-2", "i-8", "i-9"]);
        assert_eq!(journal.text(&journal.current.as_ref().unwrap().hash).as_deref(), Some("neuf\n"));
        write(&files, &json!([save("i-10", "neuf\n", "dix\n", 10.0, "user-save")]));
        assert_eq!(files.read("/x/a.tex").steps.len(), 5);
    }

    #[test]
    fn un_fichier_illisible_ne_bloque_rien_et_reste_de_cote() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path());
        let aside = || {
            fs::read_dir(dir.path())
                .unwrap()
                .flatten()
                .filter(|entry| entry.file_name().to_string_lossy().contains(durable::CORRUPT_MARK))
                .count()
        };
        write(&files, &json!([begin("un\n"), save("i-1", "un\n", "deux\n", 1.0, "user-save")]));
        write(&files, &json!([save("i-2", "deux\n", "trois\n", 2.0, "user-save")]));
        // Écriture coupée net : la copie d'avant prend la place.
        let whole = fs::read(files.main()).unwrap();
        fs::write(files.main(), &whole[..whole.len() / 2]).unwrap();
        assert_eq!(files.read("/x/a.tex").steps.len(), 1);
        assert_eq!(aside(), 1);
        write(&files, &json!([save("i-3", "deux\n", "quatre\n", 3.0, "user-save")]));
        assert_eq!(files.read("/x/a.tex").steps.len(), 2);
        assert_eq!(Journal::from_slice(&inflate(&fs::read(files.backup()).unwrap())).unwrap().steps.len(), 1,
            "le fichier coupé n'a pas pris la place de la bonne copie");
        // Tout est illisible : le journal repart, les restes sont de côté.
        fs::write(files.main(), b"rien").unwrap();
        fs::write(files.backup(), b"rien non plus").unwrap();
        assert_eq!(files.read("/x/a.tex"), Journal::empty("/x/a.tex"));
        write(&files, &json!([begin("neuf\n"), save("i-4", "neuf\n", "dix\n", 4.0, "user-save")]));
        assert_eq!(files.read("/x/a.tex").steps.len(), 1);
        assert_eq!(aside(), 3);
    }

    #[test]
    fn un_gzip_valide_au_json_invalide_ne_remplace_pas_la_derniere_copie_valide() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path());
        assert!(!files.read_checked("/x/a.tex").unwrap().1);
        write(&files, &json!([begin("un")]));
        write(&files, &json!([save("i-1", "un", "deux", 1.0, "user-save")]));
        let good = fs::read(files.backup()).unwrap();
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(b"{").unwrap();
        fs::write(files.main(), encoder.finish().unwrap()).unwrap();
        let (saved, recovered) = files.read_checked("/x/a.tex").unwrap();
        assert!(recovered);
        assert_eq!(saved.revision, 1);
        write(&files, &json!([save("i-2", "un", "trois", 2.0, "user-save")]));
        assert_eq!(fs::read(files.backup()).unwrap(), good);
        assert!(!files.read_checked("/x/a.tex").unwrap().1);
    }

    #[test]
    fn la_copie_impossible_refuse_le_pas_sans_avancer_la_revision() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path());
        write(&files, &json!([begin("un")]));
        fs::create_dir(files.backup()).unwrap();
        let step = json!([save("i-1", "un", "deux", 1.0, "user-save")]);
        assert!(files.update("/x/a.tex", |j| j.apply(&step)).is_err());
        assert_eq!(files.read("/x/a.tex").revision, 1);
    }

    #[test]
    fn un_refus_n_ecrit_rien() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path());
        write(&files, &json!([begin("un\n")]));
        let before = fs::read(files.main()).unwrap();
        let refused = files.update("/x/a.tex", |journal| journal.apply(&json!([{"type": "autre"}]))).unwrap();
        assert!(refused.is_err());
        assert_eq!(fs::read(files.main()).unwrap(), before);
    }

    /// Huit serveurs écrivent ensemble : personne ne perd son pas, et aucun
    /// fichier temporaire ne reste.
    #[test]
    fn des_ecritures_simultanees_passent_l_une_apres_l_autre() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path());
        write(&files, &json!([begin("un\n")]));
        std::thread::scope(|scope| {
            for writer in 0..8 {
                let files = &files;
                scope.spawn(move || {
                    for round in 0..12 {
                        let text = format!("vue {writer}, tour {round}\n");
                        write(files, &json!([save(&format!("{writer}-{round}"), "un\n", &text, 1.0, "user-save")]));
                        assert!(files.read("/x/a.tex").steps.len() > round, "lu pendant une écriture");
                    }
                });
            }
        });
        let journal = files.read("/x/a.tex");
        assert_eq!((journal.steps.len(), journal.revision), (96, 97));
        let left: Vec<String> = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".tmp") || name.contains(durable::CORRUPT_MARK))
            .collect();
        assert!(left.is_empty(), "{left:?}");
    }

    #[test]
    fn les_cles_du_dossier() {
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = ("a".repeat(32), "b".repeat(32));
        for name in [format!("{a}.json"), format!("{a}.v3.json"), format!("{b}.v3.json"), format!("{b}.v3.json.bak"),
            format!("{a}.json.lock"), "autre.json".into(), format!("{a}.v3.json.corrupt-20261223-010203")] {
            fs::write(dir.path().join(name), "").unwrap();
        }
        assert_eq!(journal_keys(dir.path()), [a, b]);
        assert!(journal_keys(&dir.path().join("absent")).is_empty());
    }
}
