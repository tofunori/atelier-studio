//! Le renvoi : un Word neuf qui dit ce que dit le .tex aujourd'hui.
//!
//! - On part d'un Word du manuscrit (`start`), qu'on ne touche pas : le neuf
//!   porte la date du jour, à côté du fichier principal.
//! - Chaque envoi est inscrit dans l'entrée `tex-envoi:<racine>` du store, et
//!   le texte de la copie gardé avec les autres (`sent`) : le prochain retour
//!   s'y comparera.
//! - Ce que le Word ne dit pas encore comme le .tex n'est jamais tu.
//!
//! Avant d'écrire, l'auteur tranche ce que lui seul sait : partir sans un
//! texte pas enregistré (`unsaved`), de quel Word (`between`), et compiler
//! quand les numéros datent d'avant le texte (`compile`).

use super::desk::{Desk, Refusal};
use super::notes::text;
use super::sent::Found;
use super::start::{Choice, Exchange, last_round};
use super::{now_ms, project, read_store, round};
use crate::{documents, drafts};
use atelier_core::pdf_annots;
use atelier_docx::feedback::{Left, TexText, carry, is_mine};
use atelier_docx::identity::{self, local};
use atelier_docx::model::DocModel;
use atelier_docx::{Docx, DocxError, Signature, marks};
use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::ops::Range;
use std::path::{Path, PathBuf};

/// Autant de Word du même jour, au plus.
const MOST_COPIES: usize = 99;

/// Le Word d'où partir.
pub enum From {
    Find,
    /// L'un des deux entre lesquels on a demandé de choisir.
    Known(String),
    /// Un autre, que l'auteur désigne : son nom, ses octets.
    File(String, Vec<u8>),
}

/// Les numéros des figures, des tableaux et des équations, tels que LaTeX les
/// a donnés en compilant.
#[derive(Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Numbers {
    /// Demander de compiler s'ils datent d'avant le texte.
    #[default]
    Check,
    /// On vient de compiler.
    Fresh,
    /// Ceux d'avant, faute de pouvoir compiler.
    Old,
}

pub struct Order {
    pub from: From,
    /// Montrer au relecteur ce qui a changé depuis ce qu'il a lu.
    pub tracked: bool,
    /// Partir du texte tel qu'il est enregistré, même s'il en reste à
    /// enregistrer.
    pub as_saved: bool,
    pub numbers: Numbers,
}

/// Les envois inscrits pour ce document.
pub fn sends(store: &Map<String, Value>, desk: &Desk) -> Vec<Value> {
    store.get(&desk.sends_key()).and_then(Value::as_array).cloned().unwrap_or_default()
}

/// Le dernier, avec son chemin s'il est encore là ; `null` : aucun.
pub fn last(store: &Map<String, Value>, desk: &Desk) -> Value {
    let Some(mut record) = sends(store, desk).pop() else { return Value::Null };
    let path = desk.project.join(record["file"].as_str().unwrap_or_default());
    record["path"] = json!(path.is_file().then(|| desk.shown(&path)));
    record
}

/// Les fichiers du texte qu'un éditeur garde changés sans les avoir
/// enregistrés.
fn unsaved(desk: &Desk, tex: &TexText) -> Vec<String> {
    let draft = |path: &Path| drafts::read_draft(&drafts::draft_file(&desk.project, path), path);
    let waiting = tex.files.iter().filter(|f| draft(&f.path).is_some_and(|d| d["text"] != json!(f.text)));
    waiting.map(|f| desk.shown(&f.path)).collect()
}

/// Écrit le Word à renvoyer, et rend ce qu'il faut en dire.
pub fn send(desk: &Desk, order: Order) -> Result<Value, Refusal> {
    let unreadable = |e: DocxError| (StatusCode::BAD_REQUEST, format!("fichier .docx illisible : {}", e.0));
    let refuse = |e: DocxError| (StatusCode::UNPROCESSABLE_ENTITY, e.0);
    let disk = |e: std::io::Error| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    let store = read_store(desk)?;
    let (rounds, sends, me) = (round::rounds(&store, &desk.rounds_key()), sends(&store, desk), round::my_names(desk));
    let past = Exchange { desk, rounds: &rounds, sends: &sends, me: &me };
    let tex = project::read(&desk.project, &desk.root, None);
    if tex.tokens.is_empty() {
        return Err((StatusCode::UNPROCESSABLE_ENTITY, "aucun texte LaTeX lisible à partir de ce fichier".into()));
    }
    let unsaved = unsaved(desk, &tex);
    if !order.as_saved && !unsaved.is_empty() {
        return Ok(json!({"ok": false, "unsaved": unsaved}));
    }
    let mut from = match order.from {
        From::File(name, bytes) => past.open(name, bytes).map_err(unreadable)?,
        From::Known(id) => past.chosen(&id).map_err(unreadable)?.ok_or((StatusCode::NOT_FOUND, "Ce fichier n’est plus là.".to_string()))?,
        From::Find => match past.start(&tex, order.tracked).map_err(unreadable)? {
            Some(Choice::One(start)) => start,
            Some(Choice::Between(two)) => return Ok(json!({"ok": false, "between": two})),
            None => return Err((StatusCode::NOT_FOUND, "Aucun Word de ce manuscrit n’est connu.".into())),
        },
    };
    let behind = || documents::compiling(&desk.root) || project::numbers_behind(&desk.project, &desk.root, &tex);
    if order.numbers == Numbers::Check && behind() {
        return Ok(json!({"ok": false, "compile": true}));
    }
    if order.tracked {
        past.unshown(&mut from.docx).map_err(refuse)?;
    }
    let sig = Signature::now(&marks::signer(&desk.root, &desk.project, &from.docx.model().map_err(unreadable)?));
    let carried = carry(&from.docx, &tex, &sig).map_err(refuse)?;
    let mut docx = if order.tracked { carried.tracked } else { carried.clean };
    past.threads(&mut docx, &store).map_err(refuse)?;
    identity::sign(&mut docx, &sig).map_err(refuse)?;
    let (mut docx, model) = docx.proof().map_err(refuse)?;
    let absent = past.absent(&model.comments);

    let mut left = carried.left;
    // Une figure à refaire en entier dit déjà tout de son image.
    let told: Vec<(PathBuf, usize)> = left.iter().filter(|l| l.why == "figure").filter_map(|l| Some((l.file.clone()?, l.line?))).collect();
    let newer = project::pictures(&desk.project, &desk.root, &tex).into_iter().filter(|p| !from.pictures.is_empty() && local(p.modified) > from.pictures);
    let newer = newer.filter(|p| !told.iter().any(|(file, line)| *file == p.file && p.figure.contains(line)));
    left.extend(newer.map(|p| Left { why: "image", file: Some(p.file), line: Some(p.line), text: p.name }));

    let day = sig.date.get(..10).unwrap_or(&sig.date);
    let stem = format!("{}_{day}{}", stem(&from.name, &model, &me, &desk.root), if order.tracked { "_suivi" } else { "" });
    let path = write_new(&docx, desk.root.parent().unwrap_or(&desk.project), &stem).map_err(disk)?;
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let (rev, family, hands) = (docx.revision(), docx.identity().map_err(unreadable)?.family, identity::hands(&path));
    let reader = last_round(&rounds).map(|r| text(r, "/reviewer"));
    let commented = hands.iter().filter(|h| !is_mine(&me, &h.author)).max_by_key(|h| &h.last).map(|h| h.author.as_str());
    let copy = Found::new(name, sig.date.clone(), docx, model).keep(&desk.project, false).map_err(disk)?;
    let record = json!({
        "at": now_ms(),
        "date": sig.date,
        "name": copy["name"],
        "file": desk.relative(&path),
        "rev": rev,
        "family": family,
        "hands": hands.iter().map(|h| json!({"author": h.author, "last": h.last})).collect::<Vec<_>>(),
        "print": copy["print"],
        "copy": copy["copy"],
        "tracked": order.tracked,
        "from": {"name": from.name, "at": from.at, "file": from.file},
        "pictures": from.pictures,
        "to": reader.or(commented),
        "counts": {"changed": carried.changed, "added": carried.added, "removed": carried.removed, "listed": carried.listed, "unlisted": carried.unlisted},
        "absent": absent,
        "left": left.iter().map(|l| json!({"why": l.why, "file": l.file.as_deref().map(|f| desk.shown(f)), "line": l.line, "text": l.text})).collect::<Vec<_>>(),
        "numbers": (order.numbers == Numbers::Old).then_some("old"),
    });
    let sent = pdf_annots::with_store(&desk.store(), |store| -> Result<(Value, bool), String> {
        let list = store.entry(desk.sends_key()).or_insert_with(|| json!([])).as_array_mut();
        list.ok_or("envois illisibles")?.push(record);
        Ok((last(store, desk), true))
    })
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(json!({"ok": true, "sent": sent}))
}

/// Écrit ce Word sous le premier nom libre : jamais par-dessus un autre.
fn write_new(docx: &Docx, folder: &Path, stem: &str) -> std::io::Result<PathBuf> {
    for n in 1..=MOST_COPIES {
        let path = folder.join(if n == 1 { format!("{stem}.docx") } else { format!("{stem}_{n}.docx") });
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
        // Le nom est pris ; le document vient d'un seul geste.
        return match docx.save(&path) {
            Ok(()) => Ok(path),
            Err(e) => {
                let _ = std::fs::remove_file(&path);
                Err(std::io::Error::other(e.0))
            }
        };
    }
    Err(std::io::Error::other(format!("trop de copies de {stem}.docx dans ce dossier")))
}

/// Le nom du manuscrit, sans la date, les initiales ni le reste qu'on ajoute
/// d'une ronde à l'autre : « Article_2026-12-16_CR (1).docx » → « Article ».
fn stem(name: &str, model: &DocModel, me: &[String], root: &Path) -> String {
    let whole = Path::new(name).file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let initials = |n: &str| atelier_docx::initials(n).to_lowercase();
    let hands: Vec<String> = model.authors.iter().map(|a| initials(&a.name)).chain(me.iter().map(|n| initials(n))).filter(|i| i.len() > 1).collect();
    let mut kept = date_in(&whole).map_or(whole.as_str(), |day| if day.start == 0 { &whole[day.end..] } else { &whole[..day.start] }).trim_start_matches([' ', '_', '-', '.']);
    loop {
        kept = kept.trim_end_matches([' ', '_', '-', '.']);
        let Some(at) = kept.rfind(['_', '-', ' ']) else { break };
        let word = kept[at + 1..].to_lowercase();
        // « (1) » d'un téléchargement, « v2 » ; un « 1 » tout court peut être
        // celui du chapitre.
        let number = word.strip_prefix('v').or_else(|| word.strip_prefix('(')?.strip_suffix(')'));
        let added = number.is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
            || matches!(word.as_str(), "suivi" | "propre" | "biffe" | "biffé" | "copie" | "rev")
            || hands.iter().any(|i| word == *i || word == format!("rev{i}"));
        if !added {
            break;
        }
        kept = &kept[..at];
    }
    if kept.chars().filter(|c| c.is_alphanumeric()).count() < 3 { root.file_stem().unwrap_or_default().to_string_lossy().into_owned() } else { kept.to_string() }
}

/// La date écrite dans un nom de fichier : « 2026-12-16 », « 20261216 ».
fn date_in(name: &str) -> Option<Range<usize>> {
    let begins = |i: &usize| name[*i..].starts_with("20") && !name[..*i].ends_with(|c: char| c.is_ascii_digit());
    name.char_indices().map(|(i, _)| i).filter(begins).find_map(|i| {
        let mut digits = String::new();
        let end = name[i..].char_indices().take(10).find_map(|(at, c)| {
            if c.is_ascii_digit() {
                digits.push(c);
            }
            (digits.len() == 8 || !c.is_ascii_digit() && !matches!(c, '-' | '_' | '.')).then_some(i + at + 1)
        })?;
        let n = |r: Range<usize>| digits.get(r).and_then(|d| d.parse::<u32>().ok()).unwrap_or(0);
        ((1..=12).contains(&n(4..6)) && (1..=31).contains(&n(6..8))).then_some(i..end)
    })
}

#[cfg(test)]
mod tests {
    use super::super::round::{Against, Ask, receive as receive_as};
    use super::super::samples::{TEX, Word, answered, aside, desk, notes, receive, returned, sent, store, write_at};
    use super::*;
    use atelier_docx::{comments, edit};

    fn order(from: From, tracked: bool) -> Order {
        Order { from, tracked, as_saved: false, numbers: Numbers::Check }
    }

    fn go(desk: &Desk, from: From, tracked: bool) -> Value {
        send(desk, order(from, tracked)).unwrap()
    }

    fn refused(desk: &Desk, from: From) -> u16 {
        send(desk, order(from, true)).unwrap_err().0.as_u16()
    }

    /// Le Word écrit par cet envoi.
    fn written(desk: &Desk, answer: &Value) -> PathBuf {
        desk.project.join(text(answer, "/sent/file"))
    }

    fn model(path: &Path) -> DocModel {
        Docx::open(path).unwrap().model().unwrap()
    }

    fn texts(model: &DocModel) -> Vec<&str> {
        model.paragraphs.iter().map(|p| p.text.as_str()).collect()
    }

    /// Les paragraphes qui portent un changement en suivi.
    fn changed(model: &DocModel) -> Vec<&str> {
        model.paragraphs.iter().filter(|p| model.changes.iter().any(|c| c.paragraph.as_ref() == Some(&p.id))).map(|p| p.text.as_str()).collect()
    }

    /// L'article une fois la ronde de Camille finie : ses deux retouches y
    /// sont, avec une phrase de plus.
    fn revise(desk: &Desk) {
        let tex = TEX.replace("Snow covers", "Snow hides").replace("Melt starts late in the north.", "Melt starts very late in the north.\n\nIt ends in September.");
        std::fs::write(&desk.root, tex).unwrap();
    }

    const REVISED: [&str; 5] = [
        "Glaciers darken in summer when smoke arrives from burning forests.",
        "Snow hides the ice in early June.",
        "Melt starts very late in the north.",
        "It ends in September.",
        "The model converges in every zone.",
    ];

    #[test]
    fn a_new_word_is_written_beside_the_tex_and_none_is_replaced() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_2026-12-16_CR.docx", &returned()).unwrap();
        revise(&desk);
        let first = go(&desk, From::Find, true);
        let day = text(&first, "/sent/date")[..10].to_string();
        let bytes = std::fs::read(written(&desk, &first)).unwrap();
        let names = [go(&desk, From::Find, true), go(&desk, From::Find, false), go(&desk, From::Find, false)].map(|a| text(&a, "/sent/file").to_string());
        assert_eq!(text(&first, "/sent/file"), format!("Article_{day}_suivi.docx"));
        assert_eq!(names, [format!("Article_{day}_suivi_2.docx"), format!("Article_{day}.docx"), format!("Article_{day}_2.docx")]);
        assert_eq!(std::fs::read(written(&desk, &first)).unwrap(), bytes);
        // Aucun ne part d'un autre : personne ne les a encore lus.
        let sends = sends(&store(&desk), &desk);
        assert_eq!(sends.iter().map(|s| text(s, "/from/name")).collect::<Vec<_>>(), ["Article_2026-12-16_CR.docx"; 4]);
        assert_eq!(text(&sends[0], "/rev"), Docx::open(&written(&desk, &first)).unwrap().revision());

        assert_eq!(first["sent"]["counts"], json!({"changed": 0, "added": 1, "removed": 0, "listed": 0, "unlisted": 0}));
        let tracked = model(&written(&desk, &first));
        assert_eq!(texts(&tracked), REVISED);
        assert_eq!(changed(&tracked), ["It ends in September."], "les changements de Camille sont acceptés");
        assert!(tracked.changes.iter().all(|c| c.author == "Alex Martin"));
        let clean = model(&desk.project.join(&names[1]));
        assert_eq!((texts(&clean), clean.changes.len(), clean.comments.len()), (REVISED.to_vec(), 0, 1));
        let identity = identity::identity(&written(&desk, &first)).unwrap();
        assert_eq!((identity.family.trim_matches(['{', '}']), identity.saved_by.as_str()), ("F1", "Alex Martin"));
    }

    /// Camille ouvre ce Word, y change un mot, pose une question, et le renvoie.
    fn camille(path: &Path) -> Vec<u8> {
        let at = "2027-01-05T10:00:00Z".to_string();
        let sig = Signature { author: "Camille Roy".into(), initials: "CR".into(), date: at.clone(), date_utc: at };
        let mut docx = Docx::open(path).unwrap();
        let id = |docx: &mut Docx, t: &str| docx.model().unwrap().paragraphs.iter().find(|p| p.text.contains(t)).unwrap().id.clone();
        let p = id(&mut docx, "converges");
        edit::replace(&mut docx, &p, "every", None, "each", true, &sig).unwrap();
        let p = id(&mut docx, "September");
        comments::add(&mut docx, &p, "September", None, "Which year?", &sig).unwrap();
        identity::sign(&mut docx, &sig).unwrap();
        docx.to_bytes().unwrap()
    }

    #[test]
    fn what_comes_back_is_only_what_the_reviewer_added() {
        for tracked in [true, false] {
            let (_dir, desk) = desk();
            receive(&desk, "Article_CR.docx", &returned()).unwrap();
            revise(&desk);
            let away = go(&desk, From::Find, tracked);
            let before: Vec<Value> = notes(&desk).iter().map(|n| n["id"].clone()).collect();
            let ask = Ask { name: "retour.docx", bytes: camille(&written(&desk, &away)), rev: None, against: Against::Find, everyone: false, text: None };
            let back = receive_as(&desk, ask).unwrap();
            assert_eq!((&back.round["sent"]["name"], &back.round["sent"]["exact"]), (&away["sent"]["name"], &json!(true)));
            let new = notes(&desk).into_iter().filter(|n| !before.contains(&n["id"]));
            let mut said: Vec<[String; 3]> = new.map(|n| ["/review/kind", "/text", "/comment"].map(|f| text(&n, f).to_string())).collect();
            said.sort_unstable();
            let one = "The model converges in every zone.";
            assert_eq!(said, [["edit", one, "The model converges in each zone."], ["question", "September", "Which year?"]]);
        }
    }

    #[test]
    fn the_word_i_chose_serves_until_the_next_return() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        answered().save(&desk.project.join("Article_AM.docx"), "2026-12-21T15:00:00Z");
        aside().save(&desk.project.join("essais/Article_fluide.docx"), "2026-12-22T15:00:00Z");
        revise(&desk);
        let asked = go(&desk, From::Find, true);
        assert_eq!((&asked["ok"], text(&asked, "/between/1/name")), (&json!(false), "Article_fluide.docx"));
        assert!(sends(&store(&desk), &desk).is_empty(), "rien n'est écrit avant de savoir");
        go(&desk, From::Known(text(&asked, "/between/0/id").into()), true);
        assert_eq!(text(&go(&desk, From::Find, false), "/sent/from/name"), "Article_AM.docx");
    }

    #[test]
    fn an_answer_written_in_a_sent_word_leaves_with_the_next() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        revise(&desk);
        let path = written(&desk, &go(&desk, From::Find, true));
        // Alex relit ce Word avant de l'envoyer, et y répond à Camille.
        let mut docx = Docx::open(&path).unwrap();
        let first = docx.model().unwrap().comments[0].id;
        comments::reply(&mut docx, first, "2000 to 2024.", &Signature::now("Alex Martin")).unwrap();
        docx.save(&path).unwrap();
        std::fs::write(&desk.root, std::fs::read_to_string(&desk.root).unwrap().replace("every zone", "each zone")).unwrap();
        let next = go(&desk, From::Find, true);
        assert_eq!(next["sent"]["from"]["name"], json!(path.file_name().unwrap().to_string_lossy()));
        let next = model(&written(&desk, &next));
        assert_eq!(next.comments.iter().map(|c| c.text.as_str()).collect::<Vec<_>>(), ["Which summers?", "2000 to 2024."]);
        // Camille n'a rien lu depuis son retour : elle voit les deux changements.
        assert_eq!(changed(&next), ["It ends in September.", "The model converges in each zone."]);
    }

    #[test]
    fn the_first_word_is_chosen_then_followed() {
        let (_dir, desk) = desk();
        assert_eq!(refused(&desk, From::Find), 404);
        let first = go(&desk, From::File("Article.docx".into(), sent().bytes()), false);
        assert_eq!((&first["sent"]["to"], &first["sent"]["from"]["file"]), (&Value::Null, &Value::Null));
        revise(&desk);
        let next = go(&desk, From::Find, true);
        assert_eq!(next["sent"]["from"]["name"], first["sent"]["name"]);
        assert_eq!(texts(&model(&written(&desk, &next))), REVISED);
    }

    #[test]
    fn what_is_not_this_article_is_refused_and_nothing_is_written() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        assert_eq!(refused(&desk, From::File("notes.docx".into(), b"rien".to_vec())), 400);
        assert_eq!(refused(&desk, From::Known("0123".into())), 404);
        let other = ["Dear committee,", "Thank you for reading this letter.", "Best regards,"].map(super::super::samples::text);
        assert_eq!(refused(&desk, From::File("lettre.docx".into(), Word { paras: other.to_vec(), ..sent() }.bytes())), 422);
        std::fs::write(&desk.root, "\\documentclass{article}\n\\begin{document}\n\\end{document}\n").unwrap();
        assert_eq!(refused(&desk, From::Find), 422);
        let left = std::fs::read_dir(&desk.project).unwrap().flatten().filter(|e| e.path().extension().is_some_and(|x| x == "docx")).count();
        assert_eq!((left, sends(&store(&desk), &desk).len()), (0, 0));
    }

    #[test]
    fn a_text_not_saved_yet_waits_for_my_word() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        revise(&desk);
        let typed = |text: String| {
            let draft = drafts::draft_file(&desk.project, &desk.root);
            std::fs::create_dir_all(draft.parent().unwrap()).unwrap();
            std::fs::write(draft, json!({"path": desk.root, "text": text}).to_string()).unwrap();
        };
        let saved = std::fs::read_to_string(&desk.root).unwrap();
        typed(saved.replace("September", "October"));
        assert_eq!(go(&desk, From::Find, true), json!({"ok": false, "unsaved": [desk.root]}));
        assert!(sends(&store(&desk), &desk).is_empty());
        let without = send(&desk, Order { as_saved: true, ..order(From::Find, true) }).unwrap();
        assert_eq!(texts(&model(&written(&desk, &without))), REVISED);
        // Un brouillon qui dit la même chose n'est plus à enregistrer.
        typed(saved);
        assert_eq!(go(&desk, From::Find, true)["ok"], json!(true));
    }

    #[test]
    fn numbers_older_than_the_text_ask_for_a_compilation() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        let aux = desk.root.with_extension("aux");
        write_at(&desk.root, TEX.as_bytes(), "2026-12-20T10:00:00Z");
        write_at(&aux, b"\\relax\n", "2026-12-20T10:01:00Z");
        assert_eq!(go(&desk, From::Find, true)["ok"], json!(true));
        write_at(&aux, b"\\relax\n", "2026-12-20T09:00:00Z");
        assert_eq!(go(&desk, From::Find, true), json!({"ok": false, "compile": true}));
        let numbers = |numbers| send(&desk, Order { numbers, ..order(From::Find, true) }).unwrap()["sent"]["numbers"].clone();
        assert_eq!([numbers(Numbers::Fresh), numbers(Numbers::Old)], [Value::Null, json!("old")]);
    }

    #[test]
    fn the_last_word_sent_is_known_wherever_it_went() {
        let (_dir, desk) = desk();
        assert_eq!(last(&store(&desk), &desk), Value::Null);
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        let sent = go(&desk, From::Find, true)["sent"].clone();
        let path = written(&desk, &json!({"sent": sent}));
        assert_eq!((&sent["path"], &sent["to"]), (&json!(path), &json!("Camille Roy")));
        assert_eq!(last(&store(&desk), &desk), sent);
        std::fs::rename(&path, desk.project.join("Pour Camille.docx")).unwrap();
        assert_eq!(last(&store(&desk), &desk)["path"], Value::Null);
    }

    #[test]
    fn a_picture_remade_since_is_told() {
        let (_dir, desk) = desk();
        receive(&desk, "Article_CR.docx", &returned()).unwrap();
        std::fs::write(&desk.root, TEX.replace("\\end{document}", "\n\\includegraphics{carte.png}\n\\end{document}")).unwrap();
        let told = |at: &str| {
            write_at(&desk.project.join("carte.png"), b"image", at);
            let left = go(&desk, From::Find, false)["sent"]["left"].as_array().unwrap().clone();
            left.iter().filter(|l| l["why"] == "image").map(|l| (l["text"].clone(), l["line"].clone())).collect::<Vec<_>>()
        };
        assert_eq!(told("2026-12-01T10:00:00Z"), []);
        assert_eq!(told("2026-12-23T10:00:00Z"), [(json!("carte.png"), json!(11))]);
        // Dans une figure que le Word n'a pas, la figure suffit.
        let figure = "\n\\begin{figure}\n\\includegraphics{carte.png}\n\\caption{A map of every zone.}\n\\end{figure}\n\\end{document}";
        std::fs::write(&desk.root, TEX.replace("\\end{document}", figure)).unwrap();
        assert_eq!(told("2026-12-23T10:00:00Z"), []);
        assert_eq!(go(&desk, From::Find, false)["sent"]["left"][0]["why"], "figure");
    }

    #[test]
    fn the_name_drops_what_rounds_add_to_it() {
        let model = Docx::from_bytes(returned().bytes()).unwrap().model().unwrap();
        let of = |name: &str| stem(name, &model, &["Alex Martin".into()], Path::new("these/main.tex"));
        for (name, kept) in [
            ("Article_2026-12-16_CR (1).docx", "Article"),
            ("Article_20261216.docx", "Article"),
            ("Article_v2_revCR.docx", "Article"),
            ("Article_suivi_AM.docx", "Article"),
            ("2026-12-16 Glaciers et feux.docx", "Glaciers et feux"),
            ("Chapitre_1.docx", "Chapitre_1"),
            ("Smoke 2023 summer.docx", "Smoke 2023 summer"),
            ("Été-2026.12.16.docx", "Été"),
            ("v3.docx", "main"),
        ] {
            assert_eq!(of(name), kept, "{name}");
        }
    }
}
