//! Ce qu'un .docx dit de lui-même, lu sans l'ouvrir en entier : sa famille,
//! qui l'a enregistré, qui y a laissé quoi. Les figures d'un manuscrit pèsent
//! des mégaoctets ; ici, seules quelques parties de texte sont décompressées.

use crate::model::{Comment, read_comments};
use crate::{COMMENTS, COMMENTS_EXT, DOCUMENT, Docx, Result, Signature, xml};
use std::collections::BTreeMap;
use std::io::{BufReader, Read, Seek};
use std::path::Path;
use zip::ZipArchive;

const SETTINGS: &str = "word/settings.xml";
const CORE: &str = "docProps/core.xml";
const CT_CORE: &str = "application/vnd.openxmlformats-package.core-properties+xml";
const REL_CORE: &str = "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties";
const CP: &str = "http://schemas.openxmlformats.org/package/2006/metadata/core-properties";
const TERMS: &str = "http://purl.org/dc/terms/";
const XSI: &str = "http://www.w3.org/2001/XMLSchema-instance";
/// Une partie de texte plus lourde n'est pas un manuscrit.
const MAX_PART: u64 = 256 * 1024 * 1024;

/// Ce qui distingue un document de ses voisins.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Identity {
    /// `w15:docId` : Word le garde d'un enregistrement à l'autre, sous
    /// n'importe quel nom de fichier. Vide : jamais enregistré par Word.
    pub family: String,
    /// Le dernier à l'avoir enregistré dans Word.
    pub saved_by: String,
    /// Quand, à l'heure locale, comme les dates que Word donne à ses
    /// commentaires.
    pub saved_at: String,
    /// Quand un autre outil a refait le paquet, qui garde alors la date de
    /// Word. Vide : Word l'a écrit (il ne date pas les parties du paquet).
    pub packed_at: String,
}

impl Identity {
    /// Date au plus tôt du contenu de ce fichier.
    pub fn written_at(&self) -> &str {
        self.saved_at.as_str().max(&self.packed_at)
    }
}

/// Une personne qui a commenté ou retouché en suivi.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Hand {
    pub author: String,
    /// Date de sa dernière marque, telle que Word l'écrit.
    pub last: String,
    pub comments: usize,
    pub changes: usize,
}

fn open(path: &Path) -> Option<ZipArchive<BufReader<std::fs::File>>> {
    ZipArchive::new(BufReader::new(std::fs::File::open(path).ok()?)).ok()
}

fn part<T: Read + Seek>(archive: &mut ZipArchive<T>, name: &str) -> Option<String> {
    let file = archive.by_name(name).ok()?;
    if file.size() > MAX_PART {
        return None;
    }
    let mut out = Vec::with_capacity(file.size() as usize);
    file.take(MAX_PART).read_to_end(&mut out).ok()?;
    String::from_utf8(out).ok()
}

/// L'identité du .docx à ce chemin ; `None` s'il ne se lit pas.
pub fn identity(path: &Path) -> Option<Identity> {
    let mut archive = open(path)?;
    let settings = part(&mut archive, SETTINGS).unwrap_or_default();
    let core = part(&mut archive, CORE).unwrap_or_default();
    archive.index_for_name(DOCUMENT)?;
    Some(Identity { packed_at: packed(&mut archive), ..describe(&settings, &core) })
}

/// La date la plus récente des parties du paquet ; Word y met toujours 1980.
pub(crate) fn packed<T: Read + Seek>(archive: &mut ZipArchive<T>) -> String {
    let dates = (0..archive.len()).filter_map(|i| archive.by_index_raw(i).ok()?.last_modified()).filter(|d| d.year() > 1980);
    let last = dates.map(|d| (d.year(), d.month(), d.day(), d.hour(), d.minute(), d.second())).max();
    last.map(|(y, mo, d, h, mi, s)| format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}Z")).unwrap_or_default()
}

/// Famille et dernier enregistrement, à partir des deux parties qui les portent.
pub(crate) fn describe(settings: &str, core: &str) -> Identity {
    let family = xml::parse(settings)
        .ok()
        .and_then(|d| d.descendants().find(|n| n.tag_name().name() == "docId" && n.tag_name().namespace() == Some(xml::W15)).and_then(|n| n.attribute((xml::W15, "val")).map(str::to_string)))
        .unwrap_or_default();
    let (saved_by, saved_at) = saved(core);
    Identity { family, saved_by, saved_at, ..Identity::default() }
}

/// Qui a enregistré le document en dernier, et quand (heure locale).
fn saved(core: &str) -> (String, String) {
    let Ok(doc) = xml::parse(core) else {
        return Default::default();
    };
    let text = |name: &str| -> String { doc.descendants().find(|n| n.tag_name().name() == name).and_then(|n| n.text()).unwrap_or("").trim().to_string() };
    let at = chrono::DateTime::parse_from_rfc3339(&text("modified")).map(|d| local(d.into())).unwrap_or_default();
    (text("lastModifiedBy"), at)
}

/// Le document vient d'être écrit par `sig` : ses propriétés le disent, comme
/// après un enregistrement dans Word.
pub fn sign(docx: &mut Docx, sig: &Signature) -> Result<()> {
    let author = xml::escape_text(&sig.author);
    // Une propriété neuve porte son espace de noms : le document peut
    // l'appeler autrement.
    let facts = [
        ("lastModifiedBy", CP, &author, format!("<cp:lastModifiedBy xmlns:cp=\"{CP}\">{author}</cp:lastModifiedBy>")),
        (
            "modified",
            TERMS,
            &sig.date_utc,
            format!("<dcterms:modified xmlns:dcterms=\"{TERMS}\" xmlns:xsi=\"{XSI}\" xsi:type=\"dcterms:W3CDTF\">{}</dcterms:modified>", sig.date_utc),
        ),
    ];
    let src = docx.part(CORE)?.unwrap_or_default();
    let doc = xml::parse(&src).ok();
    let inside = doc.as_ref().and_then(|d| Some((d.root_element(), xml::inner_range(d.root_element())?.end)));
    let out = match inside {
        Some((root, end)) => {
            let edits = facts.into_iter().map(|(name, space, value, whole)| match root.children().find(|n| n.has_tag_name((space, name))) {
                Some(n) => xml::inner_range(n).map_or((n.range(), whole), |r| (r, value.clone())),
                None => (end..end, whole),
            });
            xml::splice(&src, edits.collect())?
        }
        None => format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<cp:coreProperties xmlns:cp=\"{CP}\">{}</cp:coreProperties>", facts.map(|f| f.3).concat()),
    };
    drop(doc);
    docx.create_package_part(CORE, CT_CORE, REL_CORE, out)
}

/// Une date comme Word les écrit : l'heure locale, suivie d'un « Z ».
pub fn local(at: std::time::SystemTime) -> String {
    chrono::DateTime::<chrono::Local>::from(at).format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// `a` est-elle après `b`, où qu'on les ait écrites ? Word donne l'heure de
/// l'ordinateur sans dire de quel fuseau.
pub fn clearly_after(a: &str, b: &str) -> bool {
    let read = |t: &str| chrono::NaiveDateTime::parse_from_str(t.get(..19)?, "%Y-%m-%dT%H:%M:%S").ok();
    matches!((read(a), read(b)), (Some(a), Some(b)) if a - b > chrono::TimeDelta::hours(14))
}

/// Qui a laissé des commentaires ou des suivis dans ce .docx.
pub fn hands(path: &Path) -> Vec<Hand> {
    let Some(mut archive) = open(path) else { return Vec::new() };
    let mut by: BTreeMap<String, Hand> = BTreeMap::new();
    for (name, comments) in [(COMMENTS, true), (DOCUMENT, false), ("word/footnotes.xml", false), ("word/endnotes.xml", false)] {
        let Some(text) = part(&mut archive, name) else { continue };
        for (tag, author, date) in signed(&text) {
            let counts = if comments { tag == "comment" } else { matches!(tag, "ins" | "del" | "moveFrom" | "moveTo") };
            if !counts {
                continue;
            }
            let hand = by.entry(author.clone()).or_insert_with(|| Hand { author, ..Hand::default() });
            if comments { hand.comments += 1 } else { hand.changes += 1 }
            if date > hand.last {
                hand.last = date;
            }
        }
    }
    by.into_values().collect()
}

/// Les commentaires de ce .docx, sans le passage qu'ils visent.
pub fn said(path: &Path) -> Vec<Comment> {
    let Some(mut archive) = open(path) else { return Vec::new() };
    let (comments, threads) = (part(&mut archive, COMMENTS), part(&mut archive, COMMENTS_EXT));
    read_comments(comments.as_deref(), threads.as_deref(), &Default::default(), &Default::default()).unwrap_or_default()
}

/// Les balises signées d'une partie : (nom sans préfixe, auteur, date).
fn signed(text: &str) -> impl Iterator<Item = (&str, String, String)> {
    text.match_indices("w:author=\"").filter_map(|(at, _)| {
        let open = text[..at].rfind('<')?;
        let tag = &text[open + 1..at + text[at..].find('>')?];
        let name = tag.split_whitespace().next()?.trim_end_matches('/');
        let attribute = |key: &str| -> String {
            let raw = tag.find(key).and_then(|k| tag[k + key.len()..].split('"').next()).unwrap_or("");
            raw.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
        };
        Some((name.rsplit(':').next()?, attribute("w:author=\""), attribute("w:date=\"")))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const NS: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\"";

    /// Comme Word : les parties du paquet n'ont pas de date.
    fn package(parts: &[(&str, String)]) -> tempfile::NamedTempFile {
        package_at(zip::DateTime::default(), parts)
    }

    fn package_at(at: zip::DateTime, parts: &[(&str, String)]) -> tempfile::NamedTempFile {
        let mut out = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, text) in parts {
            out.start_file(*name, zip::write::SimpleFileOptions::default().last_modified_time(at)).unwrap();
            out.write_all(text.as_bytes()).unwrap();
        }
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), out.finish().unwrap().into_inner()).unwrap();
        file
    }

    #[test]
    fn a_document_says_its_family_and_who_saved_it() {
        let core = "<c:coreProperties xmlns:c=\"c\" xmlns:d=\"d\"><c:lastModifiedBy>Camille Roy</c:lastModifiedBy><d:modified>2026-12-18T15:00:00Z</d:modified></c:coreProperties>";
        let file = package(&[
            (DOCUMENT, format!("<w:document {NS}/>")),
            (SETTINGS, format!("<w:settings {NS}><w15:docId w15:val=\"{{AB-1}}\"/></w:settings>")),
            (CORE, core.into()),
        ]);
        let id = identity(file.path()).unwrap();
        assert_eq!((id.family.as_str(), id.saved_by.as_str()), ("{AB-1}", "Camille Roy"));
        let utc = chrono::DateTime::parse_from_rfc3339("2026-12-18T15:00:00Z").unwrap();
        assert_eq!(id.saved_at, local(utc.into()));
        // Sans réglages ni propriétés : lisible, mais anonyme.
        let bare = package(&[(DOCUMENT, format!("<w:document {NS}/>"))]);
        assert_eq!(identity(bare.path()), Some(Identity::default()));
        // Un zip qui n'est pas un document Word.
        assert_eq!(identity(package(&[("x.txt", "x".into())]).path()), None);
    }

    #[test]
    fn a_file_rewritten_by_a_tool_says_when() {
        let at = zip::DateTime::from_date_and_time(2026, 12, 19, 17, 17, 4).unwrap();
        let core = "<c:coreProperties xmlns:c=\"c\" xmlns:d=\"d\"><d:modified>2026-12-04T18:05:00Z</d:modified></c:coreProperties>";
        let id = identity(package_at(at, &[(DOCUMENT, format!("<w:document {NS}/>")), (CORE, core.into())]).path()).unwrap();
        assert!(id.saved_at.starts_with("2026-12-04"), "{id:?}");
        assert_eq!(id.written_at(), "2026-12-19T17:17:04Z");
    }

    #[test]
    fn a_document_says_who_wrote_it_last() {
        let sig = Signature { author: "Alex & Co".into(), initials: "A".into(), date: String::new(), date_utc: "2026-12-23T17:00:00Z".into() };
        let utc = chrono::DateTime::parse_from_rfc3339(&sig.date_utc).unwrap();
        let types = ("[Content_Types].xml", "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"></Types>".to_string());
        let rels = ("_rels/.rels", "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"></Relationships>".to_string());
        let old = "<c:coreProperties xmlns:c=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:d=\"http://purl.org/dc/terms/\"><c:lastModifiedBy/><c:revision>4</c:revision><d:modified>2026-12-04T18:05:00Z</d:modified></c:coreProperties>";
        for core in [Some(old), None, Some("<c:coreProperties xmlns:c=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\"/>")] {
            let parts: Vec<(&str, String)> = [types.clone(), rels.clone(), (DOCUMENT, format!("<w:document {NS}/>"))].into_iter().chain(core.map(|c| (CORE, c.to_string()))).collect();
            let mut docx = Docx::open(package(&parts).path()).unwrap();
            sign(&mut docx, &sig).unwrap();
            sign(&mut docx, &sig).unwrap();
            let mut again = Docx::from_bytes(docx.to_bytes().unwrap()).unwrap();
            let id = again.identity().unwrap();
            assert_eq!((id.saved_by.as_str(), id.saved_at.as_str()), ("Alex & Co", local(utc.into()).as_str()));
            let text = again.part(CORE).unwrap().unwrap();
            assert_eq!((text.matches("lastModifiedBy>").count(), text.matches("modified>").count()), if core == Some(old) { (1, 2) } else { (1, 1) }, "{text}");
            assert_eq!(text.contains("<c:revision>4</c:revision><d:modified>2026-12-23T17:00:00Z</d:modified>"), core == Some(old), "{text}");
        }
    }

    #[test]
    fn two_clocks_agree_within_a_day() {
        assert!(clearly_after("2026-12-19T08:00:00Z", "2026-12-18T09:00:00Z"));
        // Matin à Québec, soir à Oslo : on ne sait pas lequel vient d'abord.
        assert!(!clearly_after("2026-12-18T15:00:00Z", "2026-12-18T09:00:00Z"));
        assert!(!clearly_after("2026-12-19T08:00:00Z", ""));
        assert!(!clearly_after("hier", "2026-12-18T09:00:00Z"));
    }

    #[test]
    fn every_hand_in_the_document_is_counted_with_its_last_mark() {
        let comment = |author: &str, day: u32| format!("<w:comment w:id=\"1\" w:author=\"{author}\" w:date=\"2026-12-{day:02}T09:00:00Z\"><w:p/></w:comment>");
        let file = package(&[
            (
                DOCUMENT,
                format!(
                    "<w:document {NS}><w:ins w:id=\"1\" w:author=\"Camille Roy\" w:date=\"2026-12-20T09:00:00Z\"/><w:rPrChange w:id=\"2\" w:author=\"Camille Roy\" w:date=\"2026-12-22T09:00:00Z\"/><w:del w:date=\"2026-12-01T09:00:00Z\" w:author=\"A &amp; B\" w:id=\"3\"></w:del></w:document>"
                ),
            ),
            (COMMENTS, format!("<w:comments {NS}>{}{}</w:comments>", comment("Camille Roy", 18), comment("Alex Martin", 3))),
        ]);
        let hand = |author: &str, last: &str, comments: usize, changes: usize| Hand { author: author.into(), last: last.into(), comments, changes };
        assert_eq!(
            hands(file.path()),
            [hand("A & B", "2026-12-01T09:00:00Z", 0, 1), hand("Alex Martin", "2026-12-03T09:00:00Z", 1, 0), hand("Camille Roy", "2026-12-20T09:00:00Z", 1, 1)]
        );
    }
}
