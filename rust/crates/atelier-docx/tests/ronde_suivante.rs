//! Une ronde à la fois : le retour comparé à la copie envoyée, puis posé sur
//! le .tex d'aujourd'hui. Documents fabriqués ici, personnes fictives.

mod common;

use atelier_docx::Docx;
use atelier_docx::feedback::{self, Feedback, Sent, TexText};
use std::path::Path;

const TEX: &str = "\\documentclass{article}\n\\begin{document}\n\
Glaciers darken in summer when smoke arrives.\n\n\
Snow covers the ice in early June.\n\n\
Melt starts late in the north.\n\n\
The model converges in every zone\\footnote{Zones follow the maps.}.\n\
\\end{document}\n";

const NS: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\"";

/// Le dernier à enregistrer signe ce qu'il a changé sans suivi.
const CORE: &str = "<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dcterms=\"http://purl.org/dc/terms/\"><cp:lastModifiedBy>Camille Roy</cp:lastModifiedBy><dcterms:modified>2026-12-18T15:00:00Z</dcterms:modified></cp:coreProperties>";

/// Un commentaire : numéro, auteur, jour de décembre, texte, fil.
type Said<'a> = (u32, &'a str, u32, &'a str, Option<u32>);

fn text(t: &str) -> String {
    format!("<w:r><w:t xml:space=\"preserve\">{t}</w:t></w:r>")
}

fn ins(id: u32, author: &str, t: &str) -> String {
    format!("<w:ins w:id=\"{id}\" w:author=\"{author}\" w:date=\"2026-12-18T10:0{id}:00Z\">{}</w:ins>", text(t))
}

fn del(id: u32, author: &str, t: &str) -> String {
    format!("<w:del w:id=\"{id}\" w:author=\"{author}\" w:date=\"2026-12-18T10:0{id}:00Z\"><w:r><w:delText xml:space=\"preserve\">{t}</w:delText></w:r></w:del>")
}

/// Ce passage, sous ces commentaires.
fn under(ids: &[u32], t: &str) -> String {
    let all = |f: &dyn Fn(&u32) -> String| ids.iter().map(f).collect::<String>();
    format!(
        "{}{}{}",
        all(&|id| format!("<w:commentRangeStart w:id=\"{id}\"/>")),
        text(t),
        all(&|id| format!("<w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>"))
    )
}

fn docx(paras: &[String], comments: &[Said], more: &[(&str, &str)]) -> Docx {
    let body: Vec<String> = paras.iter().map(|p| format!("<w:p>{p}</w:p>")).collect();
    let said: String = comments
        .iter()
        .map(|(id, author, day, t, _)| {
            format!("<w:comment w:id=\"{id}\" w:author=\"{author}\" w:date=\"2026-12-{day:02}T09:03:00Z\" w:initials=\"X\"><w:p w14:paraId=\"5C0000{id:02}\"><w:r><w:t>{t}</w:t></w:r></w:p></w:comment>")
        })
        .collect();
    let threads: String = comments
        .iter()
        .map(|(id, _, _, _, parent)| {
            let parent = parent.map_or(String::new(), |p| format!(" w15:paraIdParent=\"5C0000{p:02}\""));
            format!("<w15:commentEx w15:paraId=\"5C0000{id:02}\"{parent} w15:done=\"0\"/>")
        })
        .collect();
    let (said, threads) = (format!("<w:comments {NS}>{said}</w:comments>"), format!("<w15:commentsEx {NS}>{threads}</w15:commentsEx>"));
    let mut parts = vec![("word/comments.xml", said.as_str()), ("word/commentsExtended.xml", threads.as_str()), ("docProps/core.xml", CORE)];
    parts.extend_from_slice(more);
    common::with_body_and(&body, &parts)
}

fn tex() -> TexText {
    feedback::read_tex(Path::new("/m.tex"), &|_| Some(TEX.to_string()))
}

const FIRST: [Said; 3] = [
    (1, "Camille Roy", 2, "Which summers?", None),
    (2, "Alex Martin", 5, "All of them.", Some(1)),
    (3, "Camille Roy", 2, "Source?", None),
];

/// La copie envoyée : les commentaires de la ronde d'avant y sont encore.
fn sent() -> Docx {
    docx(
        &[
            format!("{}{}{}", text("Glaciers darken in "), under(&[1, 2], "summer"), text(" when smoke arrives.")),
            format!("{}{}", under(&[3], "Snow covers"), text(" the ice in early June.")),
            text("Melt starts late in the north."),
            text("The model converges in every zone."),
        ],
        &FIRST,
        &[],
    )
}

fn back(ret: &mut Docx, copy: Option<&mut Docx>, me: &[&str]) -> Feedback {
    let copy = copy.map(|c| c.model().unwrap());
    let me: Vec<String> = me.iter().map(|m| m.to_string()).collect();
    feedback::import_since(ret, &Sent { copy: copy.as_ref(), me: &me }, &tex()).unwrap()
}

/// Le retour : une réponse, un mot suivi, un mot changé sans suivi, un mot de
/// l'auteur lui-même, un commentaire neuf.
fn returned() -> Docx {
    let mut all = FIRST.to_vec();
    all.push((4, "Camille Roy", 18, "Then say so.", Some(1)));
    all.push((5, "Camille Roy", 18, "Is that new?", None));
    docx(
        &[
            format!("{}{}{}", text("Glaciers darken in "), under(&[1, 2, 4], "summer"), text(" when smoke arrives.")),
            format!("{}{}{}", under(&[3], "Snow "), del(1, "Camille Roy", "covers") + &ins(2, "Camille Roy", "hides"), text(" the ice in early June.")),
            text("Melt starts very late in the north."),
            format!("{}{}{}", under(&[5], "The model"), ins(3, "Alex Martin", " always"), text(" converges in every zone.")),
        ],
        &all,
        &[],
    )
}

#[test]
fn only_what_is_new_comes_back() {
    let f = back(&mut returned(), Some(&mut sent()), &["Alex Martin"]);
    assert!(f.compared);
    assert_eq!(f.reviewer, "Camille Roy");
    let seen: Vec<(&str, bool)> = f.comments.iter().map(|c| (c.text.as_str(), c.again)).collect();
    assert_eq!(seen, [("Then say so.", true), ("Is that new?", false)]);
    let edits: Vec<(&str, &str, Option<&str>)> = f.edits.iter().map(|e| (e.status, e.author.as_str(), e.latex.as_deref())).collect();
    assert_eq!(
        edits,
        [
            ("apply", "Camille Roy", Some("Snow hides the ice in early June.")),
            ("apply", "Camille Roy", Some("Melt starts very late in the north.")),
        ]
    );
    assert_eq!((f.untracked, f.mine), (1, 1));
}

#[test]
fn an_answer_in_an_old_thread_brings_the_thread_with_it() {
    let f = back(&mut returned(), Some(&mut sent()), &["Alex Martin"]);
    let c = &f.comments[0];
    assert_eq!(c.place.text, "summer");
    let thread: Vec<(&str, &str)> = c.replies.iter().map(|r| (r.author.as_str(), r.text.as_str())).collect();
    assert_eq!(thread, [("Camille Roy", "Which summers?"), ("Alex Martin", "All of them.")]);
    assert!(!c.done);
    let past: Vec<(&str, bool)> = f.past.iter().map(|p| (p.text.as_str(), p.closed)).collect();
    assert_eq!(past, [("Which summers?", true), ("Source?", false)]);
}

#[test]
fn without_the_copy_only_signatures_tell() {
    let f = back(&mut returned(), None, &["Alex Martin"]);
    assert!(!f.compared);
    // Le mot changé sans suivi passe inaperçu ; celui de l'auteur est écarté.
    assert_eq!(f.edits.len(), 1);
    assert_eq!(f.edits[0].after, "Snow hides the ice in early June.");
    assert_eq!((f.untracked, f.mine), (0, 1));
}

/// Ce que proposent ces deux versions d'un paragraphe : la copie, le retour.
fn proposed(copy: &str, ret: &str) -> Vec<(String, String)> {
    let one = |p: &str| docx(&[text("Glaciers darken in summer when smoke arrives."), p.to_string(), text("The model converges in every zone.")], &[], &[]);
    let f = back(&mut one(ret), Some(&mut one(copy)), &["Alex Martin"]);
    f.edits.iter().map(|e| (e.author.clone(), e.latex.clone().unwrap_or(e.status.into()))).collect()
}

fn his(latex: &str) -> Vec<(String, String)> {
    vec![("Camille Roy".into(), latex.into())]
}

/// Un mot ajouté par l'un, barré par l'autre.
fn struck(id: u32, by: &str, t: &str, from: &str) -> String {
    format!("<w:ins w:id=\"9{id}\" w:author=\"{from}\" w:date=\"2026-12-10T10:00:00Z\">{}</w:ins>", del(id, by, t))
}

#[test]
fn a_word_i_added_and_he_struck_is_his_edit() {
    let mine = |t: &str| format!("<w:ins w:id=\"91\" w:author=\"Alex Martin\" w:date=\"2026-12-10T10:00:00Z\">{}</w:ins>", text(t));
    let copy = format!("{}{}{}", text("Snow covers the ice in "), mine("early "), text("June."));
    let ret = format!("{}{}{}", text("Snow covers the ice in "), struck(1, "Camille Roy", "early ", "Alex Martin"), text("June."));
    assert_eq!(proposed(&copy, &ret), his("Snow covers the ice in June."));
    // Envoyé au propre : le retour garde quand même mes suivis.
    assert_eq!(proposed(&text("Snow covers the ice in early June."), &ret), his("Snow covers the ice in June."));
    // Ce qu'il a tapé puis barré lui-même n'est rien.
    let ret = format!("{}{}{}", text("Snow covers the ice in early "), struck(1, "Camille Roy", "cold ", "Camille Roy"), text("June."));
    assert_eq!(proposed(&text("Snow covers the ice in early June."), &ret), []);
}

#[test]
fn what_i_changed_in_his_file_afterwards_is_not_his() {
    let copy = text("Snow covers the ice in early June.");
    let (del, ins) = (|t: &str| del(5, "Alex Martin", t), |t: &str| ins(6, "Alex Martin", t));
    for ret in [
        format!("{}{}{}{}", text("Snow "), del("covers"), ins("hides"), text(" the ice in early June.")),
        format!("{}{}{}", text("Snow covers the"), ins(" old"), text(" ice in early June.")),
        format!("{}{}{}", text("Snow covers the ice in"), del(" early"), text(" June.")),
        format!("{}{}{}", text("Snow cover"), del("s"), text(" the ice in early June.")),
        format!("{}{}{}", text("Snow covers the ice"), ins("bergs"), text(" in early June.")),
        format!("{}{}", del("Snow covers the ice in early June."), ins("Something else entirely.")),
        del("Snow covers the ice in early June."),
    ] {
        assert_eq!(proposed(&copy, &ret), [], "{ret}");
    }
    // Sa retouche à côté de la mienne reste la sienne.
    let ret = format!("{}{}{}{}", text("Snow covers "), del("the"), ins("all"), text(" thin ice in early June."));
    assert_eq!(proposed(&copy, &ret), his("Snow covers the thin ice in early June."));
}

#[test]
fn a_clean_copy_answers_for_my_tracked_one() {
    // La copie envoyée est au propre, le retour porte mes suivis.
    let copy = text("Snow covers the ice in early June.");
    let ret = |word: &str| format!("{}{}{}{}", text("Snow "), del(5, "Alex Martin", "hides"), ins(6, "Alex Martin", "covers"), text(&format!(" the {word}ice in early June.")));
    assert_eq!(proposed(&copy, &ret("")), []);
    assert_eq!(proposed(&copy, &ret("old ")), his("Snow covers the old ice in early June."));
}

#[test]
fn a_word_he_added_and_i_struck_is_still_proposed() {
    let ret = format!("{}{}{}", text("Snow covers the ice in "), struck(1, "Alex Martin", "very ", "Camille Roy"), text("early June."));
    assert_eq!(proposed(&text("Snow covers the ice in early June."), &ret), his("Snow covers the ice in very early June."));
}

#[test]
fn the_same_file_brings_nothing() {
    let f = back(&mut sent(), Some(&mut sent()), &["Alex Martin"]);
    assert!(f.edits.is_empty() && f.comments.is_empty(), "{f:#?}");
}

#[test]
fn a_comment_in_a_footnote_goes_to_its_call() {
    let notes = format!(
        "<w:footnotes {NS}><w:footnote w:type=\"separator\" w:id=\"-1\"><w:p/></w:footnote><w:footnote w:type=\"continuationSeparator\" w:id=\"0\"><w:p/></w:footnote>\
         <w:footnote w:id=\"1\"><w:p w14:paraId=\"5F000001\">{}</w:p></w:footnote></w:footnotes>",
        under(&[1], "Zones follow the maps.")
    );
    let mut ret = docx(
        &[
            text("Snow covers the ice in early June."),
            format!("{}<w:r><w:footnoteReference w:id=\"1\"/></w:r>{}", text("The model converges in every zone"), text(".")),
        ],
        &[(1, "Camille Roy", 18, "Which maps?", None)],
        &[("word/footnotes.xml", &notes)],
    );
    let f = back(&mut ret, None, &["Alex Martin"]);
    assert_eq!(f.comments.len(), 1);
    assert!(f.comments[0].place.text.starts_with("The model converges"), "{:?}", f.comments[0].place);
}
