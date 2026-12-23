//! Un retour entre dans les notes du document : une ronde.
//!
//! - Relire le même retour ne double rien : ses notes sont recalculées sur
//!   le texte d'aujourd'hui, et ce que l'auteur, l'éditeur ou l'agent y ont
//!   mis reste.
//! - Une remarque déjà reçue dans un autre fichier du relecteur n'est pas
//!   reprise.
//! - Ce qu'une ronde d'avant a laissé ouvert se ferme quand ce retour montre
//!   que c'est fini : l'auteur y a répondu dans Word, ou il a renvoyé depuis
//!   une copie qui ne le porte plus.
//!
//! Une note que l'auteur a touchée n'est jamais effacée.

use super::desk::{Desk, NOTES, Refusal};
use super::notes::{Origin, is_touched, is_written, key_of, mark_of, minute, notes_of, renew, round_id, said, text};
use super::sent::{self, Found, Return};
use super::{is_edit, is_reviewer, now_ms, project, safe_name, state_of};
use atelier_core::pdf_annots;
use atelier_docx::feedback::{self, Edit, Feedback, Sent, key_halves, same_person};
use atelier_docx::identity::clearly_after;
use atelier_docx::{Docx, DocxError, marks};
use axum::http::StatusCode;
use serde::Serialize;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet, VecDeque};

/// À quelle copie envoyée comparer un retour.
pub enum Against {
    /// Celle dont on était sûr en lisant déjà ce retour, sinon la plus proche.
    Find,
    /// Celle qu'on a gardée en le lisant. Rien ne s'ajoute ni ne s'en va :
    /// ses notes sont seulement relues sur le texte d'aujourd'hui.
    Kept,
    /// La même, dont l'auteur dit maintenant que c'est la bonne.
    Confirmed,
    /// Celle qu'il désigne.
    Chosen { name: String, bytes: Vec<u8> },
}

/// Un retour à lire.
pub struct Ask<'a> {
    pub name: &'a str,
    pub bytes: Vec<u8>,
    /// Sa révision, s'il est déjà inscrit : les premières versions d'Atelier
    /// gardaient ses copies refaites, qui n'ont plus la même empreinte.
    pub rev: Option<&'a str>,
    pub against: Against,
    /// Prendre aussi ce qui est signé de l'auteur du manuscrit.
    pub everyone: bool,
    /// Le texte du fichier ouvert, peut-être pas encore enregistré.
    pub text: Option<&'a str>,
}

pub struct Received {
    pub feedback: Feedback,
    pub woven: Woven,
    /// Rien d'un autre : ce qu'il y a de neuf est signé de l'auteur.
    pub yours: bool,
    /// La ronde, telle qu'elle est inscrite.
    pub round: Value,
}

/// Ce qui a changé dans les notes du document.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Woven {
    pub added: usize,
    /// Déjà là : relues, ou reçues dans un autre fichier.
    pub known: usize,
    /// Notes des rondes d'avant que ce retour ferme.
    pub settled: usize,
    /// Notes de ce retour retirées : elles étaient déjà dans la copie envoyée.
    pub gone: usize,
}

/// Les noms dont l'auteur du manuscrit signe dans Word.
pub fn my_names(desk: &Desk) -> Vec<String> {
    let chosen = marks::preferred_author(&desk.root, &desk.project);
    // Un nom de session (« alex ») pourrait être le prénom d'un autre : il ne
    // compte que faute de mieux.
    let system = Some(marks::system_user_name()).filter(|s| chosen.is_none() || s.contains(' '));
    chosen.into_iter().chain(system).collect()
}

/// Les retours inscrits pour ce document.
pub fn rounds(store: &Map<String, Value>, key: &str) -> Vec<Value> {
    store.get(key).and_then(Value::as_array).cloned().unwrap_or_default()
}

/// Ce qu'une note est pour la ronde en cours, celle du dernier retour lu.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Part {
    /// À voir, ou réglée par l'auteur depuis : « Suivant » y passe.
    Walk,
    /// Le texte y répondait déjà quand ce retour est arrivé.
    Still,
    /// Finie avant ce retour, ou fermée par lui.
    Past,
}

/// Même règle dans l'éditeur (`partOf`, reviewer_round.ts).
pub fn part_of(note: &Value, rounds: &[Value]) -> Part {
    let last = rounds.iter().max_by_key(|r| r["imported"].as_u64());
    let since = last.and_then(|r| r["imported"].as_u64()).unwrap_or(0);
    let at = |field: &str| note["review"][field].as_u64();
    match at("stateAt") {
        _ if state_of(note) != "done" => Part::Walk,
        Some(done) if done >= since && at("settledAt") != Some(done) => Part::Walk,
        None if last.is_some_and(|r| r["rev"] == note["review"]["rev"]) => Part::Still,
        _ => Part::Past,
    }
}

/// Lit un retour et le range dans les notes du document.
pub fn receive(desk: &Desk, ask: Ask) -> Result<Received, Refusal> {
    let unreadable = |e: DocxError| (StatusCode::BAD_REQUEST, format!("fichier .docx illisible : {}", e.0));
    let refuse = |why: &str| (StatusCode::UNPROCESSABLE_ENTITY, why.to_string());
    let disk = |e: std::io::Error| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    let mut docx = Docx::from_bytes(ask.bytes.clone()).map_err(unreadable)?;
    let rev = ask.rev.map_or_else(|| docx.revision(), str::to_string);
    let (model, identity) = (docx.model().map_err(unreadable)?, docx.identity().map_err(unreadable)?);
    let tex = project::read(&desk.project, &desk.root, ask.text.map(|t| (desk.current.as_path(), t)));
    if tex.tokens.is_empty() {
        return Err(refuse("aucun texte LaTeX lisible à partir de ce fichier"));
    }
    let store = pdf_annots::read(&desk.store()).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let before = rounds(&store, &desk.rounds_key()).into_iter().find(|r| text(r, "/rev") == rev);
    let was = before.as_ref().map_or(Value::Null, |r| r["sent"].clone());

    let me = if ask.everyone { Vec::new() } else { my_names(desk) };
    let ret = Return { name: ask.name, rev: &rev, model: &model, identity: &identity };
    let chosen = was["chosen"] == true || matches!(ask.against, Against::Confirmed | Against::Chosen { .. });
    let only_renew = matches!(ask.against, Against::Kept);
    let copy = match ask.against {
        Against::Chosen { name, bytes } => Some(sent::chosen(&name, bytes, &ret, &me).map_err(refuse)?),
        Against::Confirmed => {
            let mut copy = sent::kept(&desk.project, &was).ok_or_else(|| refuse("La copie à laquelle il était comparé est introuvable."))?;
            copy.exact = true;
            Some(copy)
        }
        Against::Kept => sent::kept(&desk.project, &was),
        Against::Find => {
            let kept = || sent::kept(&desk.project, &was);
            let sure = (chosen || was["exact"] == true).then(kept).flatten();
            sure.or_else(|| sent::find(&desk.project, &ret, &me)).or_else(kept)
        }
    };
    let mut read = |copy: Option<&Found>, me: &[String]| {
        let since = Sent { copy: copy.map(|c| &c.model), near: copy.is_some_and(|c| !c.exact), me };
        feedback::import_since(&mut docx, &since, &tex).map_err(unreadable)
    };
    let mut feedback = read(copy.as_ref(), &me)?;
    if feedback.overlap.is_stranger() {
        return Err(refuse("Ce document Word ne ressemble pas à cet article."));
    }
    if let Some(copy) = &copy {
        feedback.edits = started_earlier(desk, &store, copy, feedback.edits, |older| Ok(read(older, &me)?.edits))?;
    }

    let now = now_ms();
    let source = safe_name(ask.name);
    let kept = desk.store().join(sent::RETURNS).join(format!("{}-{source}", &rev[..8]));
    let relative = |p: &std::path::Path| p.strip_prefix(&desk.project).unwrap_or(p).to_string_lossy().into_owned();
    let files: Vec<String> = feedback.files.iter().map(|f| desk.notes_key(f)).collect();
    let mut round = json!({
        "id": round_id(&rev),
        "rev": rev,
        "source": source,
        "reviewer": feedback.reviewer,
        "date": feedback.last_date,
        "imported": now,
        "counts": feedback.counts,
        "changes": feedback.changes,
        "copy": relative(&kept),
        // Ordre de lecture du document : « Suivant » le parcourt ainsi.
        "files": files.iter().map(|f| f.trim_start_matches(NOTES)).collect::<Vec<_>>(),
        "family": identity.family,
        "print": sent::print(&model),
        "sent": Value::Null,
        "everyone": ask.everyone,
        "untracked": feedback.untracked,
        "mine": feedback.mine,
        "elsewhere": feedback.elsewhere,
    });
    if before.is_none() && feedback.comments.is_empty() && feedback.edits.is_empty() {
        let all = read(copy.as_ref(), &[])?;
        let yours = !(all.comments.is_empty() && all.edits.is_empty());
        pass(desk, &rev)?;
        return Ok(Received { feedback, woven: Woven::default(), yours, round });
    }
    if let Some(copy) = &copy {
        round["sent"] = copy.keep(&desk.project, chosen).map_err(disk)?;
    }
    // Le retour entier : le renvoi repartira de ses commentaires.
    let new_file = before.is_none() && !kept.exists();
    if new_file {
        std::fs::create_dir_all(desk.store().join(sent::RETURNS)).map_err(disk)?;
        std::fs::write(&kept, &ask.bytes).map_err(disk)?;
    }
    if let Some(before) = &before {
        // Le nom sous lequel il est déjà rangé.
        for field in ["source", "copy", "imported"] {
            round[field] = before[field].clone();
        }
    }
    let origin = Origin { source: text(&round, "/source"), rev: &rev, now };
    let notes = notes_of(&feedback, &files, &origin);
    let reading = Reading { feedback: &feedback, notes, only_renew, round: round.clone(), now };
    let woven = pdf_annots::with_store(&desk.store(), |store| -> Result<(Woven, bool), String> { Ok((weave(store, &desk.rounds_key(), reading)?, true)) })
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    if before.is_none() && woven.added == 0 && new_file {
        let _ = std::fs::remove_file(&kept);
    }
    Ok(Received { feedback, woven, yours: false, round })
}

/// Une phrase qu'il reprend une deuxième fois part de sa première version. Si
/// l'auteur ne l'a pas acceptée, le .tex ne l'a pas : la retouche se relit
/// depuis la copie d'avant, où elle part des mots du .tex.
fn started_earlier(
    desk: &Desk,
    store: &Map<String, Value>,
    copy: &Found,
    mut edits: Vec<Edit>,
    mut read: impl FnMut(Option<&Found>) -> Result<Vec<Edit>, Refusal>,
) -> Result<Vec<Edit>, Refusal> {
    let first: Vec<String> = reviewer_notes(store).filter(|n| is_edit(n)).map(key_of).collect();
    let mut waiting: Vec<(usize, [Option<String>; 2])> = Vec::new();
    for (i, edit) in edits.iter().enumerate().filter(|(_, e)| e.status == "changed") {
        let [before, after] = key_halves(&edit.key);
        let first = first.iter().map(|k| key_halves(k)).find(|k| before.is_some() && k[1] == before);
        waiting.extend(first.map(|k| (i, [k[0], after].map(|h| h.map(str::to_string)))));
    }
    let rounds = rounds(store, &desk.rounds_key());
    let mut print = sent::print(&copy.model);
    for _ in 0..rounds.len() {
        let Some(round) = rounds.iter().find(|r| text(r, "/print") == print).filter(|_| !waiting.is_empty()) else { break };
        let older = sent::kept(&desk.project, &round["sent"]);
        let from_there = read(older.as_ref())?;
        waiting.retain(|(i, wanted)| {
            let lands = |e: &&Edit| matches!(e.status, "apply" | "done") && key_halves(&e.key).map(|h| h.map(str::to_string)) == *wanted;
            let found = from_there.iter().find(lands);
            if let Some(found) = found {
                edits[*i] = Edit { n: edits[*i].n, ..found.clone() };
            }
            found.is_none()
        });
        let Some(older) = older else { break };
        print = sent::print(&older.model);
    }
    Ok(edits)
}

/// Relit, sur le texte d'aujourd'hui, les rondes dont il reste quelque chose
/// d'ouvert : la place des notes et leur proposition, rien d'autre. Rend le
/// nombre de notes relues.
pub fn refresh(desk: &Desk, buffer: Option<&str>) -> Result<usize, Refusal> {
    let store = pdf_annots::read(&desk.store()).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let open: HashSet<&str> = reviewer_notes(&store).filter(|n| state_of(n) != "done").map(|n| text(n, "/review/rev")).collect();
    let mut read = 0;
    for round in rounds(&store, &desk.rounds_key()).iter().filter(|r| open.contains(text(r, "/rev"))) {
        match reread(desk, round, Against::Kept, buffer) {
            Ok(done) => read += done.woven.known,
            // Sa copie n'est plus là, ou le texte a trop changé pour elle :
            // ses notes restent où elles sont.
            Err((StatusCode::NOT_FOUND | StatusCode::UNPROCESSABLE_ENTITY, _)) => {}
            Err(e) => return Err(e),
        }
    }
    Ok(read)
}

/// Relit la copie gardée d'une ronde inscrite.
pub fn reread(desk: &Desk, round: &Value, against: Against, buffer: Option<&str>) -> Result<Received, Refusal> {
    let lost = |_| (StatusCode::NOT_FOUND, "La copie gardée de ce retour est introuvable.".to_string());
    let bytes = std::fs::read(desk.project.join(text(round, "/copy"))).map_err(lost)?;
    receive(desk, Ask { name: text(round, "/source"), bytes, rev: Some(text(round, "/rev")), against, everyone: round["everyone"] == true, text: buffer })
}

/// Ce fichier n'apporte rien : ne plus l'annoncer.
pub fn pass(desk: &Desk, rev: &str) -> Result<(), Refusal> {
    let done = pdf_annots::with_store(&desk.store(), |store| -> Result<((), bool), String> { Ok(((), pass_in(store, &desk.rounds_key(), rev))) });
    done.map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}

fn pass_in(store: &mut Map<String, Value>, key: &str, rev: &str) -> bool {
    let Some(last) = store.get_mut(key).and_then(Value::as_array_mut).and_then(|l| l.last_mut()).and_then(Value::as_object_mut) else {
        return false;
    };
    let passed = last.entry("passed").or_insert_with(|| json!([]));
    match passed.as_array_mut() {
        Some(list) if !list.iter().any(|r| r == rev) => list.push(json!(rev)),
        _ => return false,
    }
    true
}

// ---------------------------------------------------------------------------
// Les notes
// ---------------------------------------------------------------------------

/// Un retour lu, prêt à entrer dans les notes.
struct Reading<'a> {
    feedback: &'a Feedback,
    notes: Vec<(String, Value)>,
    only_renew: bool,
    round: Value,
    now: u64,
}

/// Une note d'une autre ronde du document.
struct Other {
    id: String,
    /// [`mark_of`]
    mark: String,
    /// Pour une retouche : [`key_of`].
    key: String,
    author: String,
    date: String,
    written: bool,
    edit: bool,
    open: bool,
    touched: bool,
    /// Déjà fermée une fois par un renvoi : si l'auteur l'a rouverte, il la
    /// garde.
    settled: bool,
    /// L'auteur a renvoyé une autre copie depuis.
    resent: bool,
    twin: bool,
}

fn reviewer_notes(store: &Map<String, Value>) -> impl Iterator<Item = &Value> {
    store.iter().filter(|(key, _)| key.starts_with(NOTES)).flat_map(|(_, list)| list.as_array().into_iter().flatten()).filter(|n| is_reviewer(n))
}

/// Ce qui reconnaît une note quand on relit le même fichier.
fn place_of(note: &Value) -> String {
    note.pointer("/review/cid").map_or_else(|| key_of(note), Value::to_string)
}

/// L'auteur a-t-il renvoyé une autre copie entre ces deux rondes ?
fn sent_between(old: &Value, new: &Value) -> bool {
    let copy = text(new, "/sent/print");
    new.pointer("/sent/exact") == Some(&json!(true))
        && copy != text(old, "/sent/print")
        && copy != text(old, "/print")
        && clearly_after(text(new, "/sent/at"), text(old, "/date"))
}

/// Range la lecture dans le store, d'un seul geste.
fn weave(store: &mut Map<String, Value>, rounds_key: &str, reading: Reading) -> Result<Woven, String> {
    let Reading { feedback, notes, only_renew, round, now } = reading;
    let mut out = Woven::default();
    let mut placed = Vec::new();
    let new = renew_all(store, text(&round, "/rev"), notes, only_renew, &mut placed, &mut out);
    if !only_renew {
        let since: HashMap<String, bool> =
            rounds(store, rounds_key).iter().filter(|r| r["rev"] != round["rev"]).map(|r| (text(r, "/rev").to_string(), sent_between(r, &round))).collect();
        let mut others = others(store, &since);
        let mut over = add_new(&mut others, new, &mut placed, &mut out);
        over.extend(others.iter().filter(|o| is_over(o, feedback)).map(|o| o.id.clone()));
        out.settled = close(store, &others, &over, now);
    }
    for (home, note) in placed {
        let list = store.entry(home.clone()).or_insert_with(|| json!([])).as_array_mut();
        list.ok_or_else(|| format!("annotations de {home} illisibles"))?.push(note);
    }
    inscribe(store, rounds_key, round, out.added > 0)?;
    Ok(out)
}

/// À quelle note relue répond chaque note du store : même commentaire ou même
/// retouche, sinon mêmes mots. Comparée à une autre copie, une retouche ne
/// part plus de la même phrase : reste celle qu'il veut lire.
fn pair(stored: &[&Value], read: &[(String, Value)]) -> HashMap<String, usize> {
    let mut pairs: HashMap<String, usize> = HashMap::new();
    for same in [place_of, mark_of] {
        let taken: HashSet<usize> = pairs.values().copied().collect();
        let mut free: HashMap<String, VecDeque<usize>> = HashMap::new();
        for (i, (_, note)) in read.iter().enumerate().filter(|(i, _)| !taken.contains(i)) {
            free.entry(same(note)).or_default().push_back(i);
        }
        for note in stored {
            let id = text(note, "/id");
            if !pairs.contains_key(id)
                && let Some(i) = free.get_mut(&same(note)).and_then(VecDeque::pop_front)
            {
                pairs.insert(id.to_string(), i);
            }
        }
    }
    pairs
}

/// Recale les notes que ce même retour a déjà données, et rend celles qu'il
/// donne pour la première fois. Celles qui changent de fichier vont dans
/// `placed`.
fn renew_all(store: &mut Map<String, Value>, rev: &str, read: Vec<(String, Value)>, only_renew: bool, placed: &mut Vec<(String, Value)>, out: &mut Woven) -> Vec<(String, Value)> {
    let stored: Vec<&Value> = reviewer_notes(store).filter(|n| text(n, "/review/rev") == rev).collect();
    let pairs = pair(&stored, &read);
    let mut read: Vec<Option<(String, Value)>> = read.into_iter().map(Some).collect();
    for (key, list) in store.iter_mut().filter(|(key, _)| key.starts_with(NOTES)) {
        let Some(list) = list.as_array_mut() else { continue };
        for note in list.iter_mut().filter(|n| is_reviewer(n) && text(n, "/review/rev") == rev) {
            match pairs.get(text(note, "/id")).and_then(|&i| read[i].take()) {
                Some((home, new)) => {
                    out.known += 1;
                    let decided = note["review"]["stateAt"].is_u64();
                    if decided && state_of(note) == "done" {
                        continue;
                    }
                    renew(note, &new);
                    if !decided {
                        note["review"]["state"] = new["review"]["state"].clone();
                    }
                    if home != *key {
                        placed.push((home, note.take()));
                    }
                }
                None if only_renew || is_touched(note) => {}
                None => {
                    out.gone += 1;
                    note.take();
                }
            }
        }
        list.retain(|n| !n.is_null());
    }
    read.into_iter().flatten().collect()
}

/// Ajoute à `placed` les notes que nulle autre ronde n'a déjà données, et rend
/// celles d'avant qu'elles remplacent.
fn add_new(others: &mut [Other], new: Vec<(String, Value)>, placed: &mut Vec<(String, Value)>, out: &mut Woven) -> HashSet<String> {
    let mut replaced = HashSet::new();
    for (home, note) in new {
        let (mark, written, author, date) = (mark_of(&note), is_written(&note), text(&note, "/author"), text(&note, "/review/date"));
        // Refaite sur une nouvelle copie après une réponse : il insiste.
        let again = |o: &Other| written && o.resent && !o.open && minute(&o.date) != minute(date);
        if let Some(twin) = others.iter_mut().find(|o| !o.twin && o.written == written && o.mark == mark && same_person(&o.author, author) && !again(o)) {
            twin.twin = true;
            out.known += 1;
            continue;
        }
        // La même phrase, ou la sienne, qu'il a reprise autrement depuis.
        let key = key_of(&note);
        if let Some(from) = key_halves(&key)[0].filter(|_| is_edit(&note)) {
            let retaken = |o: &&Other| !o.twin && o.edit && !o.touched && o.date.as_str() <= date && same_person(&o.author, author) && key_halves(&o.key).contains(&Some(from));
            replaced.extend(others.iter().filter(retaken).map(|o| o.id.clone()));
        }
        out.added += 1;
        placed.push((home, note));
    }
    replaced
}

/// Ce retour montre-t-il que cette note d'une ronde d'avant est finie ? Une
/// remarque l'est quand son fil l'est ; ce qui n'y est plus, quand l'auteur a
/// renvoyé une copie depuis.
fn is_over(o: &Other, feedback: &Feedback) -> bool {
    let left_out = o.resent && same_person(&o.author, &feedback.reviewer);
    let pending = || feedback.pending.iter().any(|(author, at)| same_person(author, &o.author) && at == minute(&o.date));
    let mut threads = feedback.past.iter().filter(|p| said(&p.author, &p.date, &p.text) == o.mark).peekable();
    match () {
        _ if o.twin => false,
        _ if o.written => left_out && !pending(),
        _ if threads.peek().is_some() => threads.all(|p| p.closed),
        _ => left_out,
    }
}

/// Les notes des autres rondes ; `since` : leur révision, et si une autre
/// copie est partie depuis.
fn others(store: &Map<String, Value>, since: &HashMap<String, bool>) -> Vec<Other> {
    let other = |n: &Value| {
        let resent = *since.get(text(n, "/review/rev"))?;
        Some(Other {
            id: text(n, "/id").to_string(),
            mark: mark_of(n),
            key: key_of(n),
            author: text(n, "/author").to_string(),
            date: text(n, "/review/date").to_string(),
            written: is_written(n),
            edit: is_edit(n),
            open: state_of(n) == "todo",
            touched: is_touched(n),
            settled: n["review"]["settledAt"].is_u64(),
            resent,
            twin: false,
        })
    };
    reviewer_notes(store).filter_map(other).collect()
}

/// Ferme ces notes, si elles sont encore à faire.
fn close(store: &mut Map<String, Value>, others: &[Other], ids: &HashSet<String>, now: u64) -> usize {
    let wanted: HashSet<&str> = others.iter().filter(|o| o.open && !o.settled && ids.contains(&o.id)).map(|o| o.id.as_str()).collect();
    let mut n = 0;
    for (_, list) in store.iter_mut().filter(|(key, _)| key.starts_with(NOTES)) {
        for note in list.as_array_mut().into_iter().flatten().filter(|n| is_reviewer(n) && wanted.contains(text(n, "/id"))) {
            note["review"]["state"] = json!("done");
            note["review"]["stateAt"] = json!(now);
            note["review"]["settledAt"] = json!(now);
            n += 1;
        }
    }
    n
}

/// Inscrit la ronde, ou met à jour ce qu'on en sait ; un retour qui n'apporte
/// rien n'en est pas une.
fn inscribe(store: &mut Map<String, Value>, key: &str, round: Value, brings: bool) -> Result<(), String> {
    let list = store.entry(key.to_string()).or_insert_with(|| json!([])).as_array_mut().ok_or("historique des retours illisible")?;
    match list.iter_mut().find(|r| r["rev"] == round["rev"]) {
        Some(known) => {
            for (field, value) in round.as_object().cloned().unwrap_or_default() {
                known[field] = value;
            }
        }
        None if brings => list.push(round),
        None => {
            pass_in(store, key, text(&round, "/rev"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::samples::{TEX, Word, del, desk, ins, notes, receive, returned, sent, store, text as words, under};
    use super::*;
    use std::path::Path;

    /// Ses remarques dans cet état, dans l'ordre du store.
    fn in_state(desk: &Desk, state: &str) -> Vec<String> {
        notes(desk).iter().filter(|n| state_of(n) == state).map(|n| text(n, "/comment").to_string()).collect()
    }

    /// Le geste de l'auteur sur la note de ce texte.
    fn touch(desk: &Desk, comment: &str, gesture: impl Fn(&mut Value)) {
        let done = pdf_annots::with_store(&desk.store(), |store| -> Result<((), bool), String> {
            let mut all = store.iter_mut().filter(|(k, _)| k.starts_with(NOTES)).flat_map(|(_, l)| l.as_array_mut().unwrap());
            gesture(all.find(|n| n["comment"] == comment).unwrap());
            Ok(((), true))
        });
        done.unwrap();
    }

    fn one(desk: &Desk, comment: &str) -> Value {
        notes(desk).into_iter().find(|n| n["comment"] == comment).unwrap_or_else(|| panic!("{comment}: {:#?}", in_state(desk, "todo")))
    }

    fn ask(name: &str, word: &Word, against: Against) -> Ask<'static> {
        Ask { name: Box::leak(name.to_string().into_boxed_str()), bytes: word.bytes(), rev: None, against, everyone: false, text: None }
    }

    fn known(desk: &Desk) -> Vec<Value> {
        rounds(&store(desk), &desk.rounds_key())
    }

    fn part(desk: &Desk, comment: &str) -> Part {
        part_of(&one(desk, comment), &known(desk))
    }

    /// La copie envoyée, rangée à côté du projet.
    fn send(dir: &Path, name: &str, word: &Word, at: &str) {
        word.save(&dir.join("these/pour_Camille").join(name), at);
    }

    const HIDES: &str = "Snow hides the ice in early June.";
    const VERY: &str = "Melt starts very late in the north.";

    #[test]
    fn reading_a_return_again_keeps_what_i_did_and_follows_the_text() {
        let (dir, desk) = desk();
        send(dir.path(), "Article.docx", &sent(), "2026-12-16T15:00:00Z");
        let first = receive(&desk, "Article_CR.docx", &returned()).unwrap();
        assert_eq!(first.woven, Woven { added: 3, ..Woven::default() });
        assert_eq!((first.round["untracked"].as_u64(), &first.round["sent"]["exact"]), (Some(1), &json!(true)));
        assert_eq!(in_state(&desk, "todo"), ["Which summers?", HIDES, VERY]);
        let was = one(&desk, HIDES);
        assert_eq!(was["review"]["edit"]["latex"], HIDES);

        touch(&desk, "Which summers?", |n| {
            n["review"]["state"] = json!("agenda");
            n["review"]["stateAt"] = json!(5);
        });
        touch(&desk, HIDES, |n| n["thread"] = json!([{"text": "Plutôt « masks » ?", "at": 6}]));
        let mine = TEX.replace("Glaciers darken", "\\section{Smoke}\nGlaciers darken").replace("Snow covers", "Fresh snow covers");
        std::fs::write(&desk.root, mine).unwrap();
        let again = receive(&desk, "Article_CR (1).docx", &returned()).unwrap();
        assert_eq!(again.woven, Woven { known: 3, ..Woven::default() });
        assert_eq!(in_state(&desk, "agenda"), ["Which summers?"]);
        // Sa retouche se fond dans la phrase d'aujourd'hui.
        let now = one(&desk, "Fresh snow hides the ice in early June.");
        assert_eq!(now["review"]["edit"]["latex"], now["comment"]);
        assert_eq!((&now["id"], &now["at"], &now["thread"][0]["at"]), (&was["id"], &was["at"], &json!(6)));
        assert_eq!(now["from"]["line"].as_u64(), was["from"]["line"].as_u64().map(|l| l + 1));
        assert_eq!(now["review"]["edit"]["base"], now["text"]);
        // Sous un nom qui ne dit plus d'où il vient, la copie reste sûre.
        assert_eq!(receive(&desk, "corrections.docx", &returned()).unwrap().woven, Woven { known: 3, ..Woven::default() });
        // Une seule ronde, sous le nom du premier import.
        assert_eq!(known(&desk).len(), 1);
        assert_eq!(known(&desk)[0]["source"], "Article_CR.docx");
    }

    #[test]
    fn a_return_is_kept_as_it_came_and_read_again_under_its_name() {
        let (_dir, desk) = desk();
        // Un zip tel qu'aucun outil ne le referait : un mot à la fin.
        let mut bytes = returned().bytes();
        let end = bytes.len() - 2;
        bytes[end] = 1;
        bytes.push(b'.');
        let came = Ask { bytes: bytes.clone(), ..ask("Article_CR.docx", &returned(), Against::Find) };
        let copy = desk.project.join(text(&super::receive(&desk, came).unwrap().round, "/copy"));
        assert_eq!(std::fs::read(&copy).unwrap(), bytes);
        // Les premières versions d'Atelier gardaient un fichier refait.
        std::fs::write(&copy, returned().bytes()).unwrap();
        assert_eq!(refresh(&desk, None).unwrap(), 2);
        assert_eq!(reread(&desk, &known(&desk)[0], Against::Find, None).unwrap().woven, Woven { known: 2, ..Woven::default() });
        assert_eq!((known(&desk).len(), &known(&desk)[0]["passed"]), (1, &Value::Null));
    }

    #[test]
    fn a_second_return_brings_only_what_is_new() {
        let (dir, desk) = desk();
        send(dir.path(), "Article.docx", &sent(), "2026-12-16T15:00:00Z");
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        let mut second = Word { saved_at: "2026-12-27T15:00:00Z", ..returned() };
        second.paras[3] = under(&[2], "The model converges in every zone.");
        second.said.push((2, "Camille Roy", "2026-12-27T10:00:00Z", "How fast?", None));
        let done = receive(&desk, "Article_CR2.docx", &second).unwrap();
        assert_eq!(done.woven, Woven { added: 1, ..Woven::default() });
        assert_eq!(done.round["sent"]["name"], "Article_CR.docx");
        assert_eq!(in_state(&desk, "todo"), ["Which summers?", HIDES, VERY, "How fast?"]);
        assert_eq!(known(&desk).len(), 2);

        // La copie de comparaison perdue : ses anciennes remarques sont
        // reconnues une à une.
        let (_dir, alone) = super::super::samples::desk();
        receive(&alone, "Article_CR.docx", &returned()).unwrap();
        std::fs::remove_dir_all(alone.store().join("retours")).unwrap();
        let done = receive(&alone, "Article_CR2.docx", &second).unwrap();
        assert_eq!(done.woven, Woven { added: 1, known: 2, ..Woven::default() });
    }

    #[test]
    fn what_i_answered_and_sent_back_is_over() {
        let (dir, desk) = desk();
        send(dir.path(), "Article.docx", &sent(), "2026-12-16T15:00:00Z");
        let mut first = returned();
        first.paras[3] = under(&[2], "The model converges in every zone.");
        first.said.push((2, "Camille Roy", "2026-12-19T10:00:00Z", "How fast?", None));
        first.said.push((3, "Camille Roy", "2026-12-19T10:00:00Z", "Cite someone.", None));
        first.paras[1] = under(&[3], "Snow") + &first.paras[1].replacen("Snow ", " ", 1);
        receive(&desk, "Article_CR.docx", &first).unwrap();
        touch(&desk, "Cite someone.", |n| {
            n["review"]["state"] = json!("agenda");
            n["review"]["stateAt"] = json!(5);
        });

        // Alex reprend « hides », pas « very », répond à la première question
        // dans Word, retire les autres commentaires, et renvoie.
        let mut resent = Word { saved_at: "2026-12-24T15:00:00Z", said: vec![first.said[0], (7, "Alex Martin", "2026-12-24T10:00:00Z", "All of them.", Some(1))], ..sent() };
        resent.paras[0] = returned().paras[0].clone();
        resent.paras[1] = words(HIDES);
        send(dir.path(), "Article_v2.docx", &resent, "2026-12-24T15:00:00Z");
        let mut second = Word { saved_by: "Camille Roy", saved_at: "2026-12-27T15:00:00Z", ..resent.clone() };
        second.paras[3] = under(&[8], "The model converges in every zone.");
        second.said.push((8, "Camille Roy", "2026-12-27T10:00:00Z", "Show it.", None));
        let done = receive(&desk, "Article_v2_CR.docx", &second).unwrap();
        assert_eq!(done.round["sent"]["name"], "Article_v2.docx");
        assert_eq!(done.woven, Woven { added: 1, settled: 4, ..Woven::default() });
        assert_eq!(in_state(&desk, "todo"), ["Show it."]);
        assert_eq!(in_state(&desk, "agenda"), ["Cite someone."]);
        assert_eq!(part(&desk, VERY), Part::Past);

        // Rouverte, elle le reste.
        touch(&desk, VERY, |n| {
            n["review"]["state"] = json!("todo");
            n["review"]["stateAt"] = json!(9);
        });
        receive(&desk, "Article_v2_CR.docx", &second).unwrap();
        assert_eq!(in_state(&desk, "todo"), [VERY, "Show it."]);
        let settled = one(&desk, VERY)["review"]["settledAt"].as_u64().unwrap();
        touch(&desk, VERY, |n| {
            n["review"]["state"] = json!("done");
            n["review"]["stateAt"] = json!(settled + 1);
        });
        assert_eq!(part(&desk, VERY), Part::Walk, "réglée par l'auteur, cette fois");
    }

    #[test]
    fn a_round_is_what_it_brings_and_what_is_left() {
        let (dir, desk) = desk();
        send(dir.path(), "Article.docx", &sent(), "2026-12-16T15:00:00Z");
        std::fs::write(&desk.root, TEX.replace("starts late", "starts very late")).unwrap();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        let parts = || ["Which summers?", HIDES, VERY].map(|c| part(&desk, c));
        assert_eq!(parts(), [Part::Walk, Part::Walk, Part::Still], "déjà dans le texte");
        let now = known(&desk)[0]["imported"].clone();
        touch(&desk, HIDES, |n| {
            n["review"]["state"] = json!("done");
            n["review"]["stateAt"] = now.clone();
        });
        assert_eq!(parts(), [Part::Walk, Part::Walk, Part::Still], "réglée pendant la ronde");

        let mut second = Word { saved_at: "2026-12-27T15:00:00Z", ..returned() };
        second.paras[3] = under(&[2], "The model converges in every zone.");
        second.said.push((2, "Camille Roy", "2026-12-27T10:00:00Z", "How fast?", None));
        receive(&desk, "Article_CR2.docx", &second).unwrap();
        assert_eq!(parts(), [Part::Walk, Part::Past, Part::Past]);
        assert_eq!(part(&desk, "How fast?"), Part::Walk);
    }

    #[test]
    fn the_same_sentence_changed_again_replaces_his_first_change() {
        let (dir, desk) = desk();
        send(dir.path(), "Article.docx", &sent(), "2026-12-16T15:00:00Z");
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        let mut second = Word { saved_at: "2026-12-27T15:00:00Z", ..returned() };
        let at = "2026-12-27T10:00:00Z";
        second.paras[1] = words("Snow ") + &del(11, "Camille Roy", "2026-12-19T10:00:00Z", "covers") + &ins(13, "Camille Roy", at, "buries") + &words(" the ice in early June.");
        let done = receive(&desk, "Article_CR2.docx", &second).unwrap();
        assert_eq!((done.woven.added, done.woven.settled), (1, 1), "{:#}", json!(done.feedback.edits));
        // Le .tex dit encore « covers » : elle part de là, pas de « hides ».
        const BURIES: &str = "Snow buries the ice in early June.";
        assert_eq!(in_state(&desk, "todo"), ["Which summers?", VERY, BURIES]);
        assert_eq!(in_state(&desk, "done"), [HIDES]);
        assert_eq!((&one(&desk, BURIES)["review"]["edit"]["latex"], &one(&desk, BURIES)["review"]["quote"]), (&json!(BURIES), &json!("Snow covers the ice in early June.")));
        // « hides » écrit entre-temps : la même note part maintenant de lui.
        let id = one(&desk, BURIES)["id"].clone();
        std::fs::write(&desk.root, TEX.replace("covers", "hides")).unwrap();
        assert_eq!(receive(&desk, "Article_CR2.docx", &second).unwrap().woven, Woven { known: 1, ..Woven::default() });
        assert_eq!((&one(&desk, BURIES)["review"]["quote"], &one(&desk, BURIES)["id"]), (&json!(HIDES), &id));
    }

    #[test]
    fn a_new_sentence_does_not_replace_another() {
        let (dir, desk) = desk();
        send(dir.path(), "Article.docx", &sent(), "2026-12-16T15:00:00Z");
        let adds = |mut word: Word<'static>, id: u32, at: &str, t: &str| {
            word.paras[2] += &ins(id, "Camille Roy", at, t);
            word
        };
        let first = adds(returned(), 21, "2026-12-19T11:00:00Z", " Rain follows.");
        receive(&desk, "Article_CR.docx", &first).unwrap();
        let second = adds(Word { saved_at: "2026-12-27T15:00:00Z", ..first }, 22, "2026-12-27T10:00:00Z", " Rivers swell.");
        assert_eq!(receive(&desk, "Article_CR2.docx", &second).unwrap().woven, Woven { added: 1, ..Woven::default() });
        assert_eq!(in_state(&desk, "todo").len(), 5);
    }

    #[test]
    fn the_copy_i_point_at_decides_what_he_changed() {
        let (dir, desk) = desk();
        // Récrite depuis son retour : rien ne dit que c'est elle.
        send(dir.path(), "Article.docx", &sent(), "2026-12-22T15:00:00Z");
        let near = receive(&desk, "Article_CR.docx", &returned()).unwrap();
        assert_eq!((near.woven.added, &near.round["sent"]["exact"]), (2, &json!(false)));
        assert_eq!(in_state(&desk, "todo"), ["Which summers?", HIDES]);

        let sure = super::receive(&desk, ask("Article_CR.docx", &returned(), Against::Confirmed)).unwrap();
        assert_eq!(sure.woven, Woven { added: 1, known: 2, ..Woven::default() });
        assert_eq!((&sure.round["sent"]["exact"], &sure.round["sent"]["chosen"]), (&json!(true), &json!(true)));
        assert_eq!(in_state(&desk, "todo"), ["Which summers?", HIDES, VERY]);
        // Et ça reste vrai au prochain import.
        assert_eq!(receive(&desk, "Article_CR.docx", &returned()).unwrap().woven, Woven { known: 3, ..Woven::default() });

        // La vraie copie disait déjà « very late ».
        let mut other = Word { saved_at: "2026-12-17T15:00:00Z", ..sent() };
        other.paras[2] = words(VERY);
        let chosen = |word: &Word| ask("Article_CR.docx", &returned(), Against::Chosen { name: "Envoi.docx".into(), bytes: word.bytes() });
        let done = super::receive(&desk, chosen(&other)).unwrap();
        assert_eq!(done.woven, Woven { known: 2, gone: 1, ..Woven::default() });
        assert_eq!(known(&desk)[0]["sent"]["name"], "Envoi.docx");
        for wrong in [returned(), Word { paras: vec![words("A recipe for bread.")], ..sent() }] {
            assert_eq!(super::receive(&desk, chosen(&wrong)).err().unwrap().0, StatusCode::UNPROCESSABLE_ENTITY);
        }
    }

    #[test]
    fn a_file_with_nothing_of_his_is_not_a_round() {
        let (dir, desk) = desk();
        send(dir.path(), "Article.docx", &sent(), "2026-12-16T15:00:00Z");
        let mut mine = returned();
        mine.said[0].1 = "Alex Martin";
        mine.paras[1] = mine.paras[1].replace("Camille Roy", "Alex Martin");
        mine.paras[2] = words("Melt starts late in the north.");
        let done = receive(&desk, "Article_AM.docx", &mine).unwrap();
        assert!(done.yours && done.woven == Woven::default() && known(&desk).is_empty());
        let done = super::receive(&desk, Ask { everyone: true, ..ask("Article_AM.docx", &mine, Against::Find) }).unwrap();
        assert_eq!((done.woven.added, &done.round["everyone"]), (2, &json!(true)));

        // Le même retour, enregistré une fois de plus.
        let (_dir, desk) = super::super::samples::desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        let again = receive(&desk, "Article_CR (1).docx", &Word { saved_at: "2026-12-21T15:00:00Z", ..returned() }).unwrap();
        assert!(!again.yours);
        assert_eq!(again.woven, Woven { known: 2, ..Woven::default() });
        assert_eq!((known(&desk).len(), known(&desk)[0]["passed"].as_array().map(Vec::len)), (1, Some(1)));
        assert_eq!(std::fs::read_dir(desk.store().join("retours")).unwrap().count(), 1);
    }

    #[test]
    fn open_notes_follow_the_text_being_typed() {
        let (dir, desk) = desk();
        send(dir.path(), "Article.docx", &sent(), "2026-12-16T15:00:00Z");
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        touch(&desk, VERY, |n| {
            n["review"]["state"] = json!("done");
            n["review"]["stateAt"] = json!(5);
        });
        let done = one(&desk, VERY);
        let typed = TEX.replace("Snow covers", "Old snow covers").replace("Glaciers darken", "% note\nGlaciers darken");
        assert_eq!(refresh(&desk, Some(&typed)).unwrap(), 3);
        assert_eq!(one(&desk, "Old snow hides the ice in early June.")["review"]["edit"]["status"], "apply");
        assert_eq!(one(&desk, "Which summers?")["from"]["line"], 3);
        assert_eq!(one(&desk, VERY), done, "réglée : elle reste où elle est");
        // Le texte a disparu : rien ne s'efface.
        refresh(&desk, Some("\\documentclass{article}\n\\begin{document}\nNothing left here.\n\\end{document}\n")).unwrap();
        assert_eq!(notes(&desk).len(), 3);
    }

    #[test]
    fn a_note_follows_its_passage_to_another_file() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        touch(&desk, HIDES, |n| n["thread"] = json!([{"text": "?", "at": 6}]));
        let id = one(&desk, HIDES)["id"].clone();
        std::fs::write(desk.project.join("snow.tex"), "Snow covers the ice in early June.\n").unwrap();
        std::fs::write(&desk.root, TEX.replace("Snow covers the ice in early June.", "\\input{snow}")).unwrap();
        assert_eq!(receive(&desk, "Article_CR.docx", &returned()).unwrap().woven, Woven { known: 2, ..Woven::default() });
        let store = store(&desk);
        let there = store[&desk.notes_key(&desk.project.join("snow.tex"))].as_array().unwrap();
        assert_eq!((there.len(), &there[0]["id"], there[0]["thread"].as_array().map(Vec::len)), (1, &id, Some(1)));
        assert_eq!(store[&desk.notes_key(&desk.root)].as_array().unwrap().len(), 1);
    }

    #[test]
    fn notes_of_the_first_versions_are_recognised() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        touch(&desk, HIDES, |n| {
            n["id"] = json!("rv12345678-e1");
            for field in ["key", "readAt"] {
                n["review"].as_object_mut().unwrap().remove(field);
            }
        });
        assert_eq!(receive(&desk, "Article_CR.docx", &returned()).unwrap().woven, Woven { known: 2, ..Woven::default() });
        assert_eq!(one(&desk, HIDES)["id"], "rv12345678-e1");
    }
}
