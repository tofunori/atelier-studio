#![allow(dead_code)]

pub mod legende;
pub mod pose;

use atelier_docx::{Docx, Signature};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;

pub fn fixture_dir(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)
}

/// Zippe un dossier de fixture dans l'ordre de Word ([Content_Types] d'abord).
/// La date des entrées est fixe : zippé deux fois, le même dossier donne les
/// mêmes octets, même quand l'horloge a changé de seconde entre les deux.
pub fn build(name: &str) -> Vec<u8> {
    let dir = fixture_dir(name);
    let mut files = Vec::new();
    collect(&dir, &dir, &mut files);
    files.sort_by_key(|(rel, _)| (rel != "[Content_Types].xml", rel.clone()));
    let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).last_modified_time(zip::DateTime::default());
    for (rel, path) in files {
        out.start_file(rel, options).unwrap();
        out.write_all(&std::fs::read(path).unwrap()).unwrap();
    }
    out.finish().unwrap().into_inner()
}

fn collect(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() {
            collect(root, &p, out);
        } else {
            out.push((p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"), p));
        }
    }
}

pub fn open(name: &str) -> Docx {
    Docx::from_bytes(build(name)).unwrap()
}

pub fn sig(author: &str) -> Signature {
    Signature { author: author.into(), initials: atelier_docx::initials(author), date: "2026-10-19T15:00:00Z".into(), date_utc: "2026-10-19T19:00:00Z".into() }
}

/// Enregistre puis rouvre : vérifie que le paquet reste lisible.
pub fn reopen(docx: &Docx) -> Docx {
    Docx::from_bytes(docx.to_bytes().unwrap()).unwrap()
}

pub fn entries(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut a = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
    (0..a.len())
        .map(|i| {
            let mut f = a.by_index(i).unwrap();
            let mut v = Vec::new();
            f.read_to_end(&mut v).unwrap();
            (f.name().to_string(), v)
        })
        .collect()
}

/// Le paquet d'une fixture, ces parties remplacées ou ajoutées.
pub fn package_with(name: &str, parts: &[(&str, &str)]) -> Vec<u8> {
    let base = build(name);
    let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (n, bytes) in entries(&base) {
        out.start_file(n.as_str(), opts).unwrap();
        match parts.iter().find(|(p, _)| *p == n) {
            Some((_, text)) => out.write_all(text.as_bytes()).unwrap(),
            None => out.write_all(&bytes).unwrap(),
        }
    }
    for (p, text) in parts {
        if !entries(&base).iter().any(|(n, _)| n == p) {
            out.start_file(*p, opts).unwrap();
            out.write_all(text.as_bytes()).unwrap();
        }
    }
    out.finish().unwrap().into_inner()
}

/// La fixture « christophe » avec ce corps : chaque `<w:p>` nu reçoit un paraId.
pub fn with_body(body: &[String]) -> Docx {
    with_body_and(body, &[])
}

/// Le même, avec d'autres parties (styles, numérotation).
pub fn with_body_and(body: &[String], parts: &[(&str, &str)]) -> Docx {
    let (_, data) = entries(&build("christophe")).into_iter().find(|(n, _)| n == "word/document.xml").unwrap();
    let d = String::from_utf8(data).unwrap();
    let mut xml = d[..d.find("<w:body>").unwrap() + 8].to_string();
    for (k, p) in body.iter().enumerate() {
        xml.push_str(&p.replacen("<w:p>", &format!("<w:p w14:paraId=\"0000A0{k:02X}\">"), 1));
    }
    xml.push_str(&d[d.rfind("<w:sectPr").unwrap()..]);
    let mut all = vec![("word/document.xml", xml.as_str())];
    all.extend_from_slice(parts);
    Docx::from_bytes(package_with("christophe", &all)).unwrap()
}

pub fn para_text(docx: &mut Docx, id: &str) -> String {
    docx.model().unwrap().paragraphs.into_iter().find(|p| p.id == id).unwrap().text
}

/// LibreOffice sait-il ouvrir le résultat ? (test sauté s'il est absent)
pub fn libreoffice_text(bytes: &[u8]) -> Option<String> {
    let bin = ["soffice", "libreoffice"].into_iter().find(|b| std::process::Command::new("which").arg(b).output().is_ok_and(|o| o.status.success()))?;
    let dir = tempfile::tempdir().unwrap();
    let input = dir.path().join("doc.docx");
    std::fs::write(&input, bytes).unwrap();
    let status = std::process::Command::new(bin)
        .args(["--headless", &format!("-env:UserInstallation=file://{}/profile", dir.path().display()), "--convert-to", "txt:Text (encoded):UTF8", "--outdir"])
        .arg(dir.path())
        .arg(&input)
        .output()
        .ok()?;
    if !status.status.success() {
        return None;
    }
    std::fs::read_to_string(dir.path().join("doc.txt")).ok()
}
