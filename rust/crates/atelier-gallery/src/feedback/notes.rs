//! Ce que le relecteur a écrit, en notes de l'éditeur (`by: "reviewer"`).
//!
//! Une note garde sous `review` ce qu'elle sait du .docx (auteur, date,
//! passage tel qu'il l'a lu) et ce que le serveur calcule sur le texte du
//! moment (place, proposition) ; `readAt` date ce calcul.

use super::REVIEWER_BY;
use atelier_docx::feedback::{Edit, Feedback, Fit, Imported, Place, edit_key, key_halves};
use serde_json::{Value, json};

fn fit_name(fit: Fit) -> &'static str {
    match fit {
        Fit::Exact => "exact",
        Fit::Changed => "changed",
        Fit::Paragraph => "paragraph",
        Fit::Near => "near",
    }
}

/// Le retour dont viennent des notes, et l'heure où on l'a lu.
pub struct Origin<'a> {
    pub source: &'a str,
    pub rev: &'a str,
    pub now: u64,
}

impl Origin<'_> {
    /// Nom court du retour, en tête de l'identifiant de ses notes.
    pub fn id(&self) -> String {
        round_id(self.rev)
    }

    fn note(&self, id: String, place: &Place, comment: &str, author: &str, review: Value) -> Value {
        let mut note = json!({
            "id": format!("{}-{id}", self.id()),
            "from": {"line": place.from.0, "ch": place.from.1},
            "to": {"line": place.to.0, "ch": place.to.1},
            "text": place.text,
            "comment": comment,
            "by": REVIEWER_BY,
            "author": author,
            "at": self.now,
            "review": review,
        });
        note["review"]["source"] = json!(self.source);
        note["review"]["rev"] = json!(self.rev);
        note["review"]["readAt"] = json!(self.now);
        note["review"]["fit"] = json!(fit_name(place.fit));
        note
    }

    fn comment(&self, c: &Imported) -> Value {
        let replies: Vec<Value> = c.replies.iter().map(|r| json!({"id": r.id, "author": r.author, "date": r.date, "text": r.text})).collect();
        let review = json!({
            "cid": c.id,
            "date": c.date,
            "initials": c.initials,
            "quote": c.quote,
            "on": c.on,
            "kind": c.kind,
            "state": if c.done { "done" } else { "todo" },
            "replies": replies,
            "again": c.again,
        });
        self.note(c.id.to_string(), &c.place, &c.text, &c.author, review)
    }

    /// Une retouche (`kind: "edit"`), sa version en LaTeX prête à accepter
    /// quand elle se fond dans le texte ; ce qu'il a tapé en français dans
    /// l'article devient un commentaire.
    fn edit(&self, e: &Edit, initials: String) -> Value {
        let typed = e.status == "note";
        let mut review = json!({
            "eid": e.n,
            "key": e.key,
            "date": e.date,
            "initials": initials,
            "quote": e.before,
            "on": if typed { "inserted" } else { "text" },
            "kind": if typed { "remark" } else { "edit" },
            "state": if e.status == "done" { "done" } else { "todo" },
            "replies": [],
        });
        if !typed {
            review["edit"] = json!({
                "status": e.status,
                "before": e.before,
                "after": e.after,
                "diff": e.diff,
                "latex": e.latex,
                // Le passage que `latex` remplace : s'il a changé depuis, la
                // proposition ne vaut plus.
                "base": e.place.text,
                "why": e.why,
                "untracked": e.untracked,
            });
        }
        self.note(format!("e{}", e.key), &e.place, &e.after, &e.author, review)
    }
}

/// `rv` et les huit premiers signes de la révision du .docx.
pub fn round_id(rev: &str) -> String {
    format!("rv{}", rev.get(..8).unwrap_or(rev))
}

/// Les notes du retour, chacune avec son entrée du store (`keys` : une par
/// fichier du document).
pub fn notes_of(fb: &Feedback, keys: &[String], from: &Origin) -> Vec<(String, Value)> {
    let initials = |author: &str| {
        let known = fb.comments.iter().find(|c| c.author == author).map(|c| c.initials.clone());
        known.unwrap_or_else(|| author.split_whitespace().filter_map(|w| w.chars().next()).collect())
    };
    let comments = fb.comments.iter().map(|c| (c.place.file, from.comment(c)));
    let edits = fb.edits.iter().map(|e| (e.place.file, from.edit(e, initials(&e.author))));
    comments.chain(edits).filter_map(|(file, note)| Some((keys.get(file)?.clone(), note))).collect()
}

pub fn text<'a>(value: &'a Value, pointer: &str) -> &'a str {
    value.pointer(pointer).and_then(Value::as_str).unwrap_or("")
}

/// Une date à la minute : Word n'écrit pas les secondes partout.
pub fn minute(date: &str) -> &str {
    date.get(..16).unwrap_or(date)
}

/// Un commentaire se reconnaît d'un fichier à l'autre à qui l'a écrit, quand,
/// et à ses mots.
pub fn said(author: &str, date: &str, words: &str) -> String {
    let words: Vec<&str> = words.split_whitespace().collect();
    format!("{}|{}|{}", crate::bib::norm(author), minute(date), words.join(" "))
}

/// Une note venue de son texte, et non d'un commentaire.
pub fn is_written(note: &Value) -> bool {
    note.pointer("/review/cid").is_none()
}

/// Clé d'une retouche ([`edit_key`]) ; les notes des premières versions
/// d'Atelier ne la portaient pas.
pub fn key_of(note: &Value) -> String {
    match text(note, "/review/key") {
        "" => edit_key(text(note, "/review/quote"), text(note, "/comment")),
        key => key.to_string(),
    }
}

/// Ce qui reconnaît une remarque d'un fichier à l'autre : un commentaire à
/// [`said`], une retouche à la phrase qu'il veut lire, ou à celle qu'il
/// retire.
pub fn mark_of(note: &Value) -> String {
    if !is_written(note) {
        return said(text(note, "/author"), text(note, "/review/date"), text(note, "/comment"));
    }
    let key = key_of(note);
    key_halves(&key)[1].map_or_else(|| key.clone(), str::to_string)
}

/// Ce que l'auteur ou l'agent font d'une note : le champ de `review` qui date
/// le geste, et ce qu'il écrit.
const GESTURES: [(&str, &[&str]); 5] = [
    ("/stateAt", &["state", "stateAt", "settledAt"]),
    ("/chatAt", &["chatAt"]),
    ("/refused", &["refused"]),
    ("/accepted", &["accepted"]),
    ("/likely/at", &["likely"]),
];

fn date(note: &Value, field: &str) -> u64 {
    note["review"].pointer(field).and_then(Value::as_u64).unwrap_or(0)
}

/// La même note, relue : sa place, sa proposition et ce qu'on sait du .docx
/// sont ceux de `read` ; ce qu'on en a fait reste. Même règle dans l'éditeur
/// (`mergeReview`, reviewer_notes.ts).
pub fn renew(note: &mut Value, read: &Value) {
    for field in ["from", "to", "text", "comment", "author"] {
        note[field] = read[field].clone();
    }
    let gesture = |field: &str| GESTURES.iter().any(|(_, fields)| fields.contains(&field));
    for (field, value) in read["review"].as_object().into_iter().flatten().filter(|(f, _)| !gesture(f)) {
        note["review"][field] = value.clone();
    }
    // Déjà dans le texte ou non : la lecture le dit, tant que l'auteur n'a
    // rien décidé.
    if date(note, "/stateAt") == 0 {
        note["review"]["state"] = read["review"]["state"].clone();
    }
}

/// La copie de l'éditeur et celle du store : la lecture la plus récente, et de
/// chaque geste le dernier.
pub fn reconcile(note: &mut Value, stored: &Value) {
    if date(stored, "/readAt") > date(note, "/readAt") {
        renew(note, stored);
    }
    for (at, fields) in GESTURES {
        if date(stored, at) > date(note, at) {
            for field in fields {
                note["review"][field] = stored["review"][field].clone();
            }
        }
    }
}

/// L'auteur, l'éditeur ou l'agent y ont déjà fait quelque chose.
pub fn is_touched(note: &Value) -> bool {
    note["thread"].as_array().is_some_and(|t| !t.is_empty()) || GESTURES.iter().any(|(at, _)| date(note, at) > 0)
}
