//! De quoi écrire des légendes, leurs champs et leurs renvois comme Word.

use super::pose::{styled, texts};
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

/// Une légende tapée d'un bout à l'autre.
pub fn typed(t: &str) -> String {
    styled(t, r#"<w:pStyle w:val="Lgende"/>"#)
}

pub fn title(t: &str) -> String {
    styled(t, r#"<w:pStyle w:val="Titre1"/>"#)
}

/// La liste qui numérote les titres de [`chapter`] : « 1. », « 1.1. ».
pub fn outline() -> String {
    format!(r#"<w:numbering {NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>"#)
}

/// Un titre numéroté ; `level` : 0 pour un chapitre, 1 pour une de ses parties.
pub fn chapter(t: &str, level: u8) -> String {
    styled(t, &format!(r#"<w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="{level}"/>"#))
}

/// La note 1, qui dit `t`, et son appel.
pub fn note(t: &str) -> (String, String) {
    let call = r#"<w:r><w:footnoteReference w:id="1"/></w:r>"#.to_string();
    (call, format!(r#"<w:footnotes {NS}><w:footnote w:id="1">{}</w:footnote></w:footnotes>"#, para(&run(t))))
}

/// Le texte du corps sans les images, et ses champs : leur code et ce qu'ils
/// montrent.
pub fn shown(d: &mut Docx) -> (Vec<String>, Vec<(String, String)>) {
    let xml = d.document_xml().to_string();
    let doc = roxmltree::Document::parse(&xml).unwrap();
    let name = |n: &roxmltree::Node, k: &str| n.is_element() && n.tag_name().name() == k;
    let (mut all, mut open, mut inside): (Vec<(String, String)>, Vec<usize>, Vec<bool>) = (vec![], vec![], vec![]);
    for n in doc.descendants() {
        if name(&n, "fldChar") {
            match n.attributes().find(|a| a.name() == "fldCharType").unwrap().value() {
                "begin" => (open.push(all.len()), inside.push(false), all.push(Default::default())).0,
                "separate" => *inside.last_mut().unwrap() = true,
                _ => (open.pop(), inside.pop()).0.map(|_| ()).unwrap(),
            }
        } else if (name(&n, "instrText") || name(&n, "t")) && let Some(k) = open.last() {
            let to = if *inside.last().unwrap() { &mut all[*k].1 } else { &mut all[*k].0 };
            to.push_str(n.text().unwrap_or_default().trim());
        }
    }
    (texts(d).into_iter().filter(|t| t != "▣").collect(), all)
}
