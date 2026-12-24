//! De quoi écrire des légendes, leurs champs et leurs renvois comme Word.

use super::pose::texts;
use super::{build, entries, with_body_and};
use atelier_docx::Docx;

pub const NS: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main""#;

pub fn run(t: &str) -> String {
    format!(r#"<w:r><w:t xml:space="preserve">{t}</w:t></w:r>"#)
}

/// Un champ comme Word l'écrit, qui montre `shown`.
pub fn field(code: &str, shown: &str) -> String {
    let mark = |kind: &str| format!(r#"<w:r><w:fldChar w:fldCharType="{kind}"/></w:r>"#);
    format!(r#"{}<w:r><w:instrText xml:space="preserve"> {code} </w:instrText></w:r>{}{}{}"#, mark("begin"), mark("separate"), run(shown), mark("end"))
}

/// `inner` tenu par le signet `_Ref{n}`.
pub fn marked(n: u32, inner: &str) -> String {
    format!(r#"<w:bookmarkStart w:id="{}" w:name="_Ref{n}"/>{inner}<w:bookmarkEnd w:id="{}"/>"#, 500 + n, 500 + n)
}

pub fn para(inner: &str) -> String {
    format!("<w:p>{inner}</w:p>")
}

/// « Figure `shown`. `said` », le signet `_Ref{n}` autour de « Figure n ».
pub fn caption(n: u32, shown: &str, said: &str) -> String {
    let head = marked(n, &(run("Figure ") + &field(r"SEQ Figure \* ARABIC", shown)));
    format!(r#"<w:p><w:pPr><w:pStyle w:val="Lgende"/></w:pPr>{head}{}</w:p>"#, run(&format!(". {said}")))
}

/// Un renvoi à `_Ref{n}`, qui montre `shown`.
pub fn cite(n: u32, shown: &str) -> String {
    field(&format!(r"REF _Ref{n} \h"), shown)
}

/// L'image de la fixture, dans son run.
pub fn image() -> String {
    let (_, data) = entries(&build("christophe")).into_iter().find(|(n, _)| n == "word/document.xml").unwrap();
    let d = String::from_utf8(data).unwrap();
    let at = d.find("<w:drawing").unwrap();
    let from = d[..at].rfind("<w:r>").unwrap();
    d[from..at + d[at..].find("</w:r>").unwrap() + 6].to_string()
}

/// La même, seule dans son paragraphe.
pub fn figure() -> String {
    para(&image())
}

/// Trois figures légendées, citées dans le texte et dans une note : p0 le texte,
/// puis chaque figure et sa légende, puis « Fin. » et l'appel de la note.
pub fn three() -> Docx {
    let note = format!(r#"<w:footnotes {NS}><w:footnote w:id="1"><w:p>{}{}{}</w:p></w:footnote></w:footnotes>"#, run("Comme la "), cite(3, "Figure 3"), run("."));
    let mut body = vec![para(&[run("Voir "), cite(1, "Figure 1"), run(", "), cite(2, "Figure 2"), run(" et "), cite(3, "Figure 3"), run(".")].concat())];
    for (n, said) in [(1, "Un."), (2, "Deux."), (3, "Trois.")] {
        body.extend([figure(), caption(n, &n.to_string(), said)]);
    }
    body.push(para(&(run("Fin.") + r#"<w:r><w:footnoteReference w:id="1"/></w:r>"#)));
    with_body_and(&body, &[("word/footnotes.xml", &note)])
}

/// Les textes du corps sans les images, puis celui de la note.
pub fn said(d: &mut Docx) -> Vec<String> {
    let note = d.model().unwrap().notes.iter().map(|n| n.paragraphs[0].text.clone()).collect::<Vec<_>>();
    texts(d).into_iter().filter(|t| t != "▣").chain(note).collect()
}
