//! What a file says at first sight: the few lines, or the few cells, that its
//! card shows in the phone's gallery. Pictures have thumbnails instead.
//!
//! Only the head of the file is read, and nothing is ever run or fetched.
use serde_json::{Value, json};
use std::io::Read;
use std::path::Path;

/// Enough for the first screen of any text.
const HEAD: u64 = 192 * 1024;
/// A notebook is one JSON value: it is read whole, up to here.
const NOTEBOOK: u64 = 24 * 1024 * 1024;
const LINES: usize = 12;
const WIDE: usize = 72;
const ROWS: usize = 8;
const COLUMNS: usize = 4;

/// The files that have a glimpse.
pub fn reads(ext: &str) -> bool {
    matches!(ext, "tex" | "bib" | "md" | "txt" | "csv" | "tsv" | "json" | "html" | "css" | "rs" | "py" | "r" | "jl"
        | "ts" | "tsx" | "js" | "jsx" | "toml" | "yaml" | "yml" | "sh" | "ipynb" | "docx" | "xlsx")
}

pub fn of(path: &Path, ext: &str) -> Option<Value> {
    match ext {
        "docx" => word(path),
        "xlsx" => sheet(path),
        "ipynb" => notebook(&serde_json::from_slice(&whole(path, NOTEBOOK)?).ok()?),
        "csv" | "tsv" => table(cells(&head(path)?, ext == "tsv")),
        "md" | "txt" => note(&head(path)?),
        "html" => page(&head(path)?),
        "tex" => code(body(&head(path)?)),
        _ => code(&head(path)?),
    }
}

fn bytes(path: &Path, most: u64) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    std::fs::File::open(path).ok()?.take(most).read_to_end(&mut out).ok()?;
    Some(out)
}

fn whole(path: &Path, most: u64) -> Option<Vec<u8>> {
    bytes(path, most + 1).filter(|read| read.len() as u64 <= most)
}

fn head(path: &Path) -> Option<String> {
    let read = bytes(path, HEAD)?;
    // A binary file under a text name shows nothing rather than noise.
    if read.contains(&0) { return None; }
    Some(String::from_utf8_lossy(&read).trim_start_matches('\u{feff}').trim_end_matches('\u{fffd}').to_owned())
}

/// `text` in at most `most` characters, never cut inside one.
fn short(text: &str, most: usize) -> String {
    match text.char_indices().nth(most) {
        Some((at, _)) => format!("{}…", text[..at].trim_end()),
        None => text.to_owned(),
    }
}

fn one_line(text: &str) -> String { text.split_whitespace().collect::<Vec<_>>().join(" ") }

fn code(text: &str) -> Option<Value> {
    let lines: Vec<String> = text.lines().map(|line| line.trim_end().replace('\t', "    "))
        .skip_while(|line| line.is_empty()).take(LINES)
        // The end of a long line is out of the card anyway: no ellipsis there.
        .map(|line| line.chars().take(WIDE).collect()).collect();
    (!lines.is_empty()).then(|| json!({"kind": "code", "lines": lines}))
}

/// Where a LaTeX file starts to say something: after its preamble.
fn body(text: &str) -> &str {
    const START: &str = "\\begin{document}";
    text.find(START).map_or(text, |at| &text[at + START.len()..])
}

/// Markdown without its marks, one paragraph or one item per line.
fn plain(line: &str) -> String {
    let line = line.trim().trim_start_matches(['#', '>']).trim_start();
    // A list item, not a negative number.
    let line = ["- ", "* ", "+ "].iter().find_map(|mark| line.strip_prefix(mark)).unwrap_or(line);
    let line = line.strip_prefix("[ ]").or_else(|| line.strip_prefix("[x]")).unwrap_or(line).trim_start();
    let mut out = String::new();
    let mut rest = line;
    // `[words](address)` says its words.
    while let Some(open) = rest.find('[') {
        let Some((words, after)) = rest[open + 1..].split_once("](") else { break };
        let Some((_, after)) = after.split_once(')') else { break };
        out.push_str(rest[..open].trim_end_matches('!'));
        out.push_str(words);
        rest = after;
    }
    out.push_str(rest);
    out.replace("**", "").replace("__", "").replace('`', "")
}

fn note(text: &str) -> Option<Value> {
    // The front matter of a note is for programs.
    let text = text.strip_prefix("---\n").and_then(|rest| rest.split_once("\n---").map(|(_, after)| after)).unwrap_or(text);
    let mut title = None;
    let mut lines = Vec::new();
    for line in text.lines().map(str::trim).filter(|line| line.chars().any(char::is_alphanumeric)) {
        let words = plain(line);
        if words.is_empty() { continue; }
        if title.is_none() && lines.is_empty() && line.starts_with('#') { title = Some(short(&words, 90)); continue; }
        lines.push(short(&words, 160));
        if lines.len() == 6 { break; }
    }
    told("note", title, lines)
}

fn told(kind: &str, title: Option<String>, lines: Vec<String>) -> Option<Value> {
    if title.is_none() && lines.is_empty() { return None; }
    let mut out = json!({"kind": kind, "lines": lines});
    if let Some(title) = title { out["title"] = json!(title); }
    Some(out)
}

/// The first rows of a delimited file, by the separator its first line uses.
fn cells(text: &str, tabs: bool) -> Vec<Vec<String>> {
    let first = text.lines().next().unwrap_or_default();
    let count = |mark: char| first.matches(mark).count();
    let mark = if tabs || count('\t') > count(',').max(count(';')) { '\t' } else if count(';') > count(',') { ';' } else { ',' };
    let (mut rows, mut row, mut cell, mut quoted) = (Vec::new(), Vec::new(), String::new(), false);
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => { chars.next(); cell.push('"'); }
            '"' => quoted = !quoted,
            '\r' if !quoted => {}
            '\n' if !quoted => {
                row.push(std::mem::take(&mut cell));
                rows.push(std::mem::take(&mut row));
                if rows.len() == ROWS { return rows; }
            }
            c if c == mark && !quoted => row.push(std::mem::take(&mut cell)),
            c => cell.push(c),
        }
    }
    if !cell.is_empty() || !row.is_empty() { row.push(cell); rows.push(row); }
    rows
}

fn table(rows: Vec<Vec<String>>) -> Option<Value> {
    let rows: Vec<Vec<String>> = rows.into_iter()
        .map(|row| row.iter().take(COLUMNS).map(|cell| short(&number(&one_line(cell)), 24)).collect())
        .filter(|row: &Vec<String>| row.iter().any(|cell| !cell.is_empty())).collect();
    (!rows.is_empty()).then(|| json!({"kind": "table", "rows": rows}))
}

/// `0.53112345678` is `0.531` on a card.
fn number(cell: &str) -> String {
    match cell.split_once('.') {
        Some((_, digits)) if digits.len() > 3 => cell.parse::<f64>().ok().filter(|n| n.abs() >= 0.01 && n.abs() < 1e9)
            .map_or_else(|| cell.to_owned(), |n| format!("{n:.3}")),
        _ => cell.to_owned(),
    }
}

fn source(cell: &Value) -> String {
    match &cell["source"] {
        Value::Array(lines) => lines.iter().filter_map(Value::as_str).collect(),
        Value::String(text) => text.clone(),
        _ => String::new(),
    }
}

fn notebook(value: &Value) -> Option<Value> {
    let all = value["cells"].as_array()?;
    let text: Vec<String> = all.iter().filter(|cell| cell["cell_type"] == "code").map(source)
        .filter(|text| !text.trim().is_empty()).take(4).collect();
    let mut out = code(&text.join("\n\n")).or_else(|| note(&all.iter().map(source).collect::<Vec<_>>().join("\n")))?;
    if figure_of(value).is_some() { out["figure"] = json!(true); }
    Some(out)
}

/// The first picture a notebook drew, still in base64.
fn figure_of(value: &Value) -> Option<String> {
    let data = value["cells"].as_array()?.iter()
        .flat_map(|cell| cell["outputs"].as_array().into_iter().flatten())
        .map(|output| &output["data"]["image/png"]).find(|data| !data.is_null())?;
    let text = match data {
        Value::Array(lines) => lines.iter().filter_map(Value::as_str).collect::<String>(),
        other => other.as_str()?.to_owned(),
    };
    Some(text.split_whitespace().collect())
}

/// The PNG of that picture.
pub fn notebook_figure(path: &Path) -> Option<Vec<u8>> {
    use base64::Engine as _;
    let value: Value = serde_json::from_slice(&whole(path, NOTEBOOK)?).ok()?;
    base64::engine::general_purpose::STANDARD.decode(figure_of(&value)?).ok()
}

fn unescape(text: &str) -> String {
    if !text.contains('&') { return text.to_owned(); }
    text.replace("&nbsp;", " ").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"")
        .replace("&apos;", "'").replace("&#39;", "'").replace("&amp;", "&")
}

/// What is inside each `<name …>` of `xml`, in order. The file may be cut:
/// an element without its end is left out.
fn inside<'a>(xml: &'a str, name: &'a str) -> impl Iterator<Item = (&'a str, &'a str)> {
    let mut rest = xml;
    std::iter::from_fn(move || loop {
        let at = rest.find(&format!("<{name}"))?;
        let tag = &rest[at + 1 + name.len()..];
        if !tag.starts_with([' ', '>', '/', '\n', '\r', '\t']) { rest = tag; continue; }
        let close = tag.find('>')?;
        let attributes = &tag[..close];
        if attributes.ends_with('/') { rest = &tag[close + 1..]; return Some((attributes, "")); }
        let content = &tag[close + 1..];
        let end = content.find(&format!("</{name}>"))?;
        rest = &content[end..];
        return Some((attributes, &content[..end]));
    })
}

/// The words of a piece of HTML.
fn words(html: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    for c in html.chars() {
        match c { '<' => tag = true, '>' => { tag = false; out.push(' '); } c if !tag => out.push(c), _ => {} }
    }
    one_line(&unescape(&out)).replace(" ,", ",").replace(" .", ".")
}

fn page(html: &str) -> Option<Value> {
    // What a script or a style holds is not for reading.
    let mut text = html.to_owned();
    for name in ["script", "style", "svg"] {
        while let Some(at) = text.find(&format!("<{name}")) {
            let end = text[at..].find(&format!("</{name}>")).map_or(text.len(), |end| at + end + name.len() + 3);
            text.replace_range(at..end, "");
        }
    }
    let first = |name| inside(&text, name).map(|(_, content)| words(content)).find(|words| !words.is_empty());
    let title = first("h1").or_else(|| first("title")).map(|title| short(&title, 90));
    let lines: Vec<String> = inside(&text, "p").map(|(_, content)| short(&words(content), 160))
        .filter(|line| !line.is_empty()).take(4).collect();
    told("page", title, lines)
}

/// The start of one part of a zipped document, as text.
fn part(archive: &mut zip::ZipArchive<std::fs::File>, name: &str, most: u64) -> Option<String> {
    let mut read = Vec::new();
    archive.by_name(name).ok()?.take(most).read_to_end(&mut read).ok()?;
    Some(String::from_utf8_lossy(&read).into_owned())
}

fn word(path: &Path) -> Option<Value> {
    let mut archive = zip::ZipArchive::new(std::fs::File::open(path).ok()?).ok()?;
    let xml = part(&mut archive, "word/document.xml", 1024 * 1024)?;
    let paragraphs: Vec<(bool, String)> = inside(&xml, "w:p").map(|(_, content)| {
        let heading = inside(content, "w:pStyle").next().is_some_and(|(style, _)| {
            let style = style.to_lowercase();
            ["heading", "titre", "title"].iter().any(|name| style.contains(&format!("\"{name}")))
        });
        // Struck words are `w:delText`: they are not read.
        (heading, one_line(&inside(content, "w:t").map(|(_, text)| unescape(text)).collect::<String>()))
    }).filter(|(_, text)| !text.is_empty()).take(60).collect();
    let from = paragraphs.iter().position(|(heading, _)| *heading);
    let title = from.map(|at| short(&paragraphs[at].1, 120));
    let after = from.map_or(0, |at| at + 1);
    let lines = paragraphs[after..].iter().take(4).map(|(_, text)| short(text, 260)).collect();
    told("paper", title, lines)
}

/// The column of a cell named `C12`: 2.
fn column(name: &str) -> usize {
    name.bytes().take_while(u8::is_ascii_uppercase).fold(0usize, |n, c| n.saturating_mul(26) + usize::from(c - b'A') + 1).saturating_sub(1)
}

fn attribute<'a>(attributes: &'a str, name: &str) -> Option<&'a str> {
    attributes.split(&format!(" {name}=\"")).nth(1)?.split('"').next()
}

fn sheet(path: &Path) -> Option<Value> {
    let mut archive = zip::ZipArchive::new(std::fs::File::open(path).ok()?).ok()?;
    let name = archive.file_names().filter(|name| name.starts_with("xl/worksheets/") && name.ends_with(".xml"))
        .min_by_key(|name| (name.len(), name.to_string()))?.to_owned();
    let xml = part(&mut archive, &name, 1024 * 1024)?;
    let shared: Vec<String> = part(&mut archive, "xl/sharedStrings.xml", 4 * 1024 * 1024).map(|xml| {
        inside(&xml, "si").map(|(_, item)| inside(item, "t").map(|(_, text)| unescape(text)).collect()).collect()
    }).unwrap_or_default();
    let rows = inside(&xml, "row").take(ROWS).map(|(_, row)| {
        let mut cells = vec![String::new(); COLUMNS];
        for (attributes, content) in inside(row, "c") {
            let at = attribute(attributes, "r").map_or(0, column);
            if at >= COLUMNS { break; }
            let value = inside(content, "v").next().map(|(_, value)| unescape(value));
            cells[at] = match attribute(attributes, "t") {
                Some("s") => value.and_then(|v| shared.get(v.parse::<usize>().ok()?).cloned()).unwrap_or_default(),
                Some("inlineStr") => inside(content, "t").map(|(_, text)| unescape(text)).collect(),
                _ => value.unwrap_or_default(),
            };
        }
        while cells.last().is_some_and(String::is_empty) { cells.pop(); }
        cells
    }).collect();
    table(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn glimpse(name: &str, content: &str) -> Option<Value> {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(name);
        std::fs::write(&path, content).unwrap();
        of(&path, path.extension().unwrap().to_str().unwrap())
    }

    fn zipped(name: &str, parts: &[(&str, &str)]) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(name);
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (name, content) in parts {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        (dir, path)
    }

    #[test]
    fn code_shows_its_first_lines_and_latex_skips_its_preamble() {
        let seen = glimpse("trace.py", "\n\nimport numpy as np\n\ndef f(x):\n\treturn x\n").unwrap();
        assert_eq!(seen, json!({"kind": "code", "lines": ["import numpy as np", "", "def f(x):", "    return x"]}));
        let seen = glimpse("article.tex", "\\documentclass{article}\n\\usepackage{x}\n\\begin{document}\n\n\\section{Modèle}\nTexte.\n").unwrap();
        assert_eq!(seen["lines"], json!(["\\section{Modèle}", "Texte."]));
        assert!(glimpse("vide.py", "\n \n").is_none());
        assert!(glimpse("faux.py", "a\0b").is_none(), "du binaire sous un nom de texte");
        assert_eq!(glimpse("long.sh", &"é".repeat(400)).unwrap()["lines"][0].as_str().unwrap().chars().count(), WIDE);
    }

    #[test]
    fn a_note_reads_without_its_marks() {
        let seen = glimpse("a_faire.md", "---\nname: x\n---\n# À faire\n\n- [ ] Masquer la **glace** nue\n- Voir [la carte](carte.svg)\n\n---\n").unwrap();
        assert_eq!(seen, json!({"kind": "note", "title": "À faire", "lines": ["Masquer la glace nue", "Voir la carte"]}));
    }

    #[test]
    fn a_table_keeps_quoted_cells_whole() {
        let seen = glimpse("a.csv", "annee;region;albedo\n2016;\"Rocheuses; sud\";0,531\n2017;\"dit \"\"ici\"\"\";0.53112345\n").unwrap();
        assert_eq!(seen["rows"], json!([["annee", "region", "albedo"], ["2016", "Rocheuses; sud", "0,531"], ["2017", "dit \"ici\"", "0.531"]]));
        assert_eq!(glimpse("a.tsv", "a\tb\n1\t2").unwrap()["rows"], json!([["a", "b"], ["1", "2"]]));
        let wide = glimpse("b.csv", &"1,2,3,4,5,6\n".repeat(40)).unwrap();
        assert_eq!((wide["rows"].as_array().unwrap().len(), wide["rows"][0].as_array().unwrap().len()), (ROWS, COLUMNS));
    }

    #[test]
    fn a_page_says_its_title_and_its_text() {
        let seen = glimpse("carte.html", "<html><head><title>Carte</title><style>p{}</style><script>var x='<p>non</p>'</script></head><body><h1>Dépôts <em>par région</em></h1><p>Onze régions &amp; vingt ans.</p><p></p></body></html>").unwrap();
        assert_eq!(seen, json!({"kind": "page", "title": "Dépôts par région", "lines": ["Onze régions & vingt ans."]}));
    }

    #[test]
    fn a_notebook_shows_its_code_and_says_it_has_a_figure() {
        let book = json!({"cells": [
            {"cell_type": "markdown", "source": ["# Essai"]},
            {"cell_type": "code", "source": ["import xarray as xr\n", "ds = xr.open_dataset(f)"], "outputs": [{"data": {"image/png": ["aGVs\n", "bG8="]}}]},
        ]});
        let seen = glimpse("essai.ipynb", &book.to_string()).unwrap();
        assert_eq!(seen, json!({"kind": "code", "figure": true, "lines": ["import xarray as xr", "ds = xr.open_dataset(f)"]}));
        assert_eq!(figure_of(&book).unwrap(), "aGVsbG8=");
        assert!(glimpse("casse.ipynb", "{").is_none());
    }

    #[test]
    fn a_word_document_opens_on_its_first_heading() {
        let run = |text: &str| format!("<w:r><w:t xml:space=\"preserve\">{text}</w:t></w:r>");
        let xml = format!("<w:document><w:body><w:p><w:pPr><w:jc/></w:pPr>{}</w:p><w:p w:rsid=\"1\"><w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr>{}{}</w:p><w:p/><w:p>{}<w:del><w:r><w:delText>retiré</w:delText></w:r></w:del></w:p></w:body></w:document>",
            run("Une page de garde"), run("4.2 Saisons "), run("de feux &amp; albédo"), run("La plupart des saisons."));
        let (_dir, path) = zipped("chapitre.docx", &[("word/document.xml", &xml)]);
        assert_eq!(of(&path, "docx").unwrap(), json!({"kind": "paper", "title": "4.2 Saisons de feux & albédo", "lines": ["La plupart des saisons."]}));
    }

    #[test]
    fn a_workbook_shows_its_first_sheet() {
        let (_dir, path) = zipped("sites.xlsx", &[
            ("xl/sharedStrings.xml", "<sst><si><t>Site</t></si><si><r><t>Pey</t></r><r><t>to</t></r></si></sst>"),
            ("xl/worksheets/sheet10.xml", "<worksheet/>"),
            ("xl/worksheets/sheet1.xml", "<worksheet><cols><col min=\"1\"/></cols><sheetData><row r=\"1\"><c r=\"A1\" t=\"s\"><v>0</v></c><c r=\"C1\" t=\"inlineStr\"><is><t>Altitude</t></is></c></row><row r=\"2\"><c r=\"A2\" t=\"s\"><v>1</v></c><c r=\"B2\"/><c r=\"C2\"><v>2650.123456</v></c><c r=\"F2\"><v>9</v></c></row></sheetData></worksheet>"),
        ]);
        assert_eq!(of(&path, "xlsx").unwrap()["rows"], json!([["Site", "", "Altitude"], ["Peyto", "", "2650.123"]]));
    }
}
