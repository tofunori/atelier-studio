//! Un article fictif, ses copies Word et leurs retours (essais).

use super::desk::{Desk, NOTES, Refusal};
use super::round::{self, Against, Ask, Received};
use atelier_core::pdf_annots;
use serde_json::{Map, Value};
use std::io::Write;
use std::path::Path;

pub const TEX: &str = "\\documentclass{article}\n\\begin{document}\n\
Glaciers darken in summer when smoke arrives from burning forests.\n\n\
Snow covers the ice in early June.\n\n\
Melt starts late in the north.\n\n\
The model converges in every zone.\n\
\\end{document}\n";

const NS: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\"";

/// Un commentaire : numéro, auteur, date, texte, fil.
pub type Said<'a> = (u32, &'a str, &'a str, &'a str, Option<u32>);

/// Un document Word. Les dates s'écrivent « 2026-12-18T10:00:00Z ».
#[derive(Clone)]
pub struct Word<'a> {
    pub family: &'a str,
    pub saved_by: &'a str,
    pub saved_at: &'a str,
    pub paras: Vec<String>,
    pub said: Vec<Said<'a>>,
    /// Commentaires fermés.
    pub closed: Vec<u32>,
    /// Refait par un outil à cette date ; `None` : écrit par Word.
    pub packed: Option<zip::DateTime>,
}

pub fn text(t: &str) -> String {
    format!("<w:r><w:t xml:space=\"preserve\">{t}</w:t></w:r>")
}

pub fn ins(id: u32, author: &str, at: &str, t: &str) -> String {
    format!("<w:ins w:id=\"{id}\" w:author=\"{author}\" w:date=\"{at}\">{}</w:ins>", text(t))
}

pub fn del(id: u32, author: &str, at: &str, t: &str) -> String {
    format!("<w:del w:id=\"{id}\" w:author=\"{author}\" w:date=\"{at}\"><w:r><w:delText xml:space=\"preserve\">{t}</w:delText></w:r></w:del>")
}

/// Ce passage, sous ces commentaires.
pub fn under(ids: &[u32], t: &str) -> String {
    let all = |f: &dyn Fn(&u32) -> String| ids.iter().map(f).collect::<String>();
    let end = |id: &u32| format!("<w:commentRangeEnd w:id=\"{id}\"/><w:r><w:commentReference w:id=\"{id}\"/></w:r>");
    format!("{}{}{}", all(&|id| format!("<w:commentRangeStart w:id=\"{id}\"/>")), text(t), all(&end))
}

impl Word<'_> {
    pub fn bytes(&self) -> Vec<u8> {
        let body: String = self.paras.iter().enumerate().map(|(i, p)| format!("<w:p w14:paraId=\"1A{i:06}\">{p}</w:p>")).collect();
        let said = self.said.iter().map(|(id, author, at, t, _)| {
            format!("<w:comment w:id=\"{id}\" w:author=\"{author}\" w:date=\"{at}\" w:initials=\"X\"><w:p w14:paraId=\"5C0000{id:02}\"><w:r><w:t>{t}</w:t></w:r></w:p></w:comment>")
        });
        let threads = self.said.iter().map(|(id, _, _, _, parent)| {
            let parent = parent.map_or(String::new(), |p| format!(" w15:paraIdParent=\"5C0000{p:02}\""));
            format!("<w15:commentEx w15:paraId=\"5C0000{id:02}\"{parent} w15:done=\"{}\"/>", u8::from(self.closed.contains(id)))
        });
        let family = if self.family.is_empty() { String::new() } else { format!("<w15:docId w15:val=\"{{{}}}\"/>", self.family) };
        let relation = |i: u32, kind: &str, target: &str| format!("<Relationship Id=\"rId{i}\" Type=\"{kind}\" Target=\"{target}\"/>");
        let relations = |all: String| format!("<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{all}</Relationships>");
        const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        const WORD: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml";
        let part = |name: &str, kind: &str| format!("<Override PartName=\"/word/{name}.xml\" ContentType=\"{WORD}.{kind}+xml\"/>");
        let parts = [
            (
                "[Content_Types].xml",
                format!(
                    "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/>{}{}{}{}</Types>",
                    part("document", "document.main"),
                    part("comments", "comments"),
                    part("commentsExtended", "commentsExtended"),
                    part("settings", "settings")
                ),
            ),
            ("_rels/.rels", relations(relation(1, &format!("{OFFICE}/officeDocument"), "word/document.xml"))),
            (
                "word/_rels/document.xml.rels",
                relations(
                    relation(1, &format!("{OFFICE}/comments"), "comments.xml")
                        + &relation(2, "http://schemas.microsoft.com/office/2011/relationships/commentsExtended", "commentsExtended.xml")
                        + &relation(3, &format!("{OFFICE}/settings"), "settings.xml"),
                ),
            ),
            ("word/document.xml", format!("<w:document {NS}><w:body>{body}<w:sectPr/></w:body></w:document>")),
            ("word/comments.xml", format!("<w:comments {NS}>{}</w:comments>", said.collect::<String>())),
            ("word/commentsExtended.xml", format!("<w15:commentsEx {NS}>{}</w15:commentsEx>", threads.collect::<String>())),
            ("word/settings.xml", format!("<w:settings {NS}>{family}</w:settings>")),
            (
                "docProps/core.xml",
                format!(
                    "<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dcterms=\"http://purl.org/dc/terms/\"><cp:lastModifiedBy>{}</cp:lastModifiedBy><dcterms:modified>{}</dcterms:modified></cp:coreProperties>",
                    self.saved_by, self.saved_at
                ),
            ),
        ];
        let options = zip::write::SimpleFileOptions::default().last_modified_time(self.packed.unwrap_or_default());
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, xml) in parts {
            zip.start_file(name, options).unwrap();
            zip.write_all(xml.as_bytes()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    /// Écrit le document à `path`, comme si on l'y avait laissé à `at`.
    pub fn save(&self, path: &Path, at: &str) {
        write_at(path, &self.bytes(), at);
    }
}

pub fn write_at(path: &Path, bytes: &[u8], at: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, bytes).unwrap();
    let since = |day: &str, hour: &str| -> u64 {
        // Jours depuis 1970 (dates d'essai de 2026 et 2027 seulement).
        let n: Vec<u64> = day.split('-').map(|n| n.parse().unwrap()).collect();
        let before: u64 = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30].iter().take(n[1] as usize - 1).sum();
        let days = 20_454 + (n[0] - 2026) * 365 + before + n[2] - 1;
        let h: Vec<u64> = hour.trim_end_matches('Z').split(':').map(|n| n.parse().unwrap()).collect();
        days * 86_400 + h[0] * 3600 + h[1] * 60 + h[2]
    };
    let (day, hour) = at.split_once('T').unwrap();
    let at = std::time::UNIX_EPOCH + std::time::Duration::from_secs(since(day, hour));
    std::fs::File::options().write(true).open(path).unwrap().set_modified(at).unwrap();
}

/// L'article au propre, tel qu'il part chez Camille le 16 décembre.
pub fn sent() -> Word<'static> {
    Word {
        family: "F1",
        saved_by: "Alex Martin",
        saved_at: "2026-12-16T15:00:00Z",
        paras: vec![
            text("Glaciers darken in summer when smoke arrives from burning forests."),
            text("Snow covers the ice in early June."),
            text("Melt starts late in the north."),
            text("The model converges in every zone."),
        ],
        said: Vec::new(),
        closed: Vec::new(),
        packed: None,
    }
}

/// Son retour du 20 : un commentaire, un mot suivi, un mot changé sans suivi.
pub fn returned() -> Word<'static> {
    let at = "2026-12-19T10:00:00Z";
    Word {
        saved_by: "Camille Roy",
        saved_at: "2026-12-20T15:00:00Z",
        paras: vec![
            format!("{}{}{}", text("Glaciers darken in "), under(&[1], "summer"), text(" when smoke arrives from burning forests.")),
            format!("{}{}{}{}", text("Snow "), del(11, "Camille Roy", at, "covers"), ins(12, "Camille Roy", at, "hides"), text(" the ice in early June.")),
            text("Melt starts very late in the north."),
            text("The model converges in every zone."),
        ],
        said: vec![(1, "Camille Roy", at, "Which summers?", None)],
        ..sent()
    }
}

/// Son retour, où Alex lui a répondu le 21.
pub fn answered() -> Word<'static> {
    let mut w = Word { saved_by: "Alex Martin", saved_at: "2026-12-21T15:00:00Z", ..returned() };
    w.said.push((2, "Alex Martin", "2026-12-21T09:00:00Z", "2000 to 2024.", Some(1)));
    w
}

/// Un essai qu'Alex a laissé de côté : un autre texte, et une réponse de plus.
pub fn aside() -> Word<'static> {
    let mut w = Word { saved_at: "2026-12-22T15:00:00Z", ..answered() };
    w.paras[2] = text("In northern valleys, surface melt begins only after the solstice.");
    w.said.push((3, "Alex Martin", "2026-12-22T09:00:00Z", "Every one of them.", Some(1)));
    w
}

/// L'article d'Alex Martin ouvert dans l'éditeur (`these/article/main.tex`).
pub fn desk() -> (tempfile::TempDir, Desk) {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().canonicalize().unwrap().join("these/article");
    std::fs::create_dir_all(project.join(".fig_thumbs")).unwrap();
    std::fs::write(project.join("main.tex"), TEX).unwrap();
    std::fs::write(project.join(".fig_thumbs/docx_prefs.json"), "{\"author\": \"Alex Martin\"}").unwrap();
    let desk = Desk::open(&project, &project.join("main.tex").to_string_lossy()).ok().unwrap();
    (dir, desk)
}

/// Importe ce retour, comme l'éditeur.
pub fn receive(desk: &Desk, name: &str, word: &Word) -> Result<Received, Refusal> {
    round::receive(desk, Ask { name, bytes: word.bytes(), rev: None, against: Against::Find, everyone: false, text: None })
}

pub fn store(desk: &Desk) -> Map<String, Value> {
    pdf_annots::read(&desk.store()).unwrap()
}

/// Les notes du document, dans l'ordre du store.
pub fn notes(desk: &Desk) -> Vec<Value> {
    store(desk).iter().filter(|(k, _)| k.starts_with(NOTES)).flat_map(|(_, l)| l.as_array().unwrap().clone()).collect()
}
