//! Le projet LaTeX tel que le retour le lit : son texte, sa bibliographie et
//! les numéros que la dernière compilation a donnés à ses renvois.
//!
//! Rien ici n'est nécessaire pour poser un commentaire. Sans le `.bib`, une
//! citation nouvelle attend l'auteur ; sans le `.aux`, un renvoi que le texte
//! ne contient pas déjà.

use crate::bib;
use atelier_core::safe_project_path;
use atelier_docx::feedback::{self, Label, Reference, TexText};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// Lit le document dont `root` est la racine. `buffer` : le texte d'un
/// fichier ouvert dans l'éditeur, peut-être pas encore enregistré.
pub fn read(project: &Path, root: &Path, buffer: Option<(&Path, &str)>) -> TexText {
    let read = |p: &Path| -> Option<String> {
        let safe = inside(project, p)?;
        match buffer {
            Some((open, text)) if open == safe => Some(text.to_string()),
            _ => std::fs::read_to_string(safe).ok(),
        }
    };
    let mut tex = feedback::read_tex(root, &read);
    let folder = root.parent().unwrap_or(project);
    let sources: Vec<String> = tex.files.iter().map(|f| uncommented(&f.text)).collect();
    tex.bib = references(project, folder, &sources);
    tex.labels = labels(project, folder, root, &sources);
    tex
}

fn inside(project: &Path, p: &Path) -> Option<PathBuf> {
    safe_project_path(project, &p.to_string_lossy()).ok()
}

/// Le texte sans ses commentaires LaTeX.
fn uncommented(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.lines() {
        let mut escaped = false;
        let end = line.char_indices().find(|&(_, c)| {
            let comment = c == '%' && !escaped;
            escaped = c == '\\' && !escaped;
            comment
        });
        out.push_str(&line[..end.map_or(line.len(), |(i, _)| i)]);
        out.push('\n');
    }
    out
}

/// Un `\commande[option]…{argument}` : sa première option, son argument.
struct Call<'a> {
    at: usize,
    option: &'a str,
    argument: &'a str,
}

fn calls<'a>(text: &'a str, command: &str) -> Vec<Call<'a>> {
    let mut out = Vec::new();
    for (at, _) in text.match_indices(command) {
        let mut rest = text[at + command.len()..].trim_start_matches('*').trim_start();
        let mut option = None;
        while let Some(inner) = rest.strip_prefix('[') {
            let Some(end) = inner.find(']') else { break };
            // Vide, c'est encore la première : `\externaldocument[][nocite]{…}`.
            option.get_or_insert(inner[..end].trim());
            rest = inner[end + 1..].trim_start();
        }
        if let Some(inner) = rest.strip_prefix('{')
            && let Some(end) = inner.find('}')
        {
            out.push(Call { at, option: option.unwrap_or_default(), argument: inner[..end].trim() });
        }
    }
    out
}

fn with_extension(name: &str, extension: &str) -> String {
    if name.ends_with(extension) { name.to_string() } else { format!("{name}{extension}") }
}

// ---------------------------------------------------------------------------
// Bibliographie
// ---------------------------------------------------------------------------

fn references(project: &Path, folder: &Path, sources: &[String]) -> Vec<Reference> {
    let mut names: Vec<&str> = Vec::new();
    for text in sources {
        for command in ["\\bibliography", "\\addbibresource", "\\addglobalbib", "\\addsectionbib"] {
            for call in calls(text, command) {
                names.extend(call.argument.split(',').map(str::trim).filter(|n| !n.is_empty() && !names.contains(n)).collect::<Vec<_>>());
            }
        }
    }
    let files = names.iter().filter_map(|n| std::fs::read_to_string(inside(project, &folder.join(with_extension(n, ".bib")))?).ok());
    files.flat_map(|text| bib::parse_bib(&text).iter().map(reference).collect::<Vec<_>>()).collect()
}

fn reference(entry: &bib::BibEntry) -> Reference {
    Reference::read(&entry.kind, &entry.key, entry.fields.iter().map(|f| (f.name.clone(), f.value.clone())).collect())
}

// ---------------------------------------------------------------------------
// Numéros des renvois
// ---------------------------------------------------------------------------

/// Les étiquettes du document et de ceux qu'il cite (`\externaldocument`).
fn labels(project: &Path, folder: &Path, root: &Path, sources: &[String]) -> Vec<Label> {
    let stem = root.file_stem().unwrap_or_default().to_string_lossy().to_string();
    let others: Vec<(&str, &str)> = sources.iter().flat_map(|text| calls(text, "\\externaldocument")).map(|c| (c.option, c.argument)).collect();
    let mut folders = compiled_in(project, folder);
    // À côté des documents cités.
    folders.extend(others.iter().filter_map(|(_, name)| Some(folder.join(name).parent()?.to_path_buf())));
    let mut out = numbered(project, &folders, &stem, "");
    for (prefix, name) in others {
        let name = name.trim_end_matches(".aux");
        out.extend(numbered(project, &folders[..], name, prefix));
    }
    out
}

/// Le texte a changé depuis la compilation qui a donné ses numéros. Faux si
/// LaTeX n'en a jamais laissé ici : compiler n'y changerait rien.
pub fn numbers_behind(project: &Path, root: &Path, tex: &TexText) -> bool {
    let folder = root.parent().unwrap_or(project);
    let name = root.file_stem().unwrap_or_default().to_string_lossy();
    let Some((compiled, _)) = newest_aux(project, &compiled_in(project, folder), &name) else { return false };
    tex.files.iter().filter_map(|f| std::fs::metadata(&f.path).ok()?.modified().ok()).any(|at| at > compiled)
}

/// Où LaTeX a pu écrire : à côté du .tex, dans le dossier de sortie de latexmk.
fn compiled_in(project: &Path, folder: &Path) -> Vec<PathBuf> {
    let mut out = vec![folder.to_path_buf()];
    out.extend(output_folders(project, folder));
    out
}

/// Dossiers que latexmk remplit (`$out_dir`, `$aux_dir`).
fn output_folders(project: &Path, folder: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for settings in [folder.join("latexmkrc"), folder.join(".latexmkrc"), project.join("latexmkrc"), project.join(".latexmkrc")] {
        let Some(text) = inside(project, &settings).and_then(|p| std::fs::read_to_string(p).ok()) else { continue };
        for line in text.lines().map(str::trim).filter(|l| !l.starts_with('#')) {
            let Some(rest) = line.strip_prefix("$aux_dir").or(line.strip_prefix("$out_dir")) else { continue };
            let Some(value) = rest.trim_start().strip_prefix('=').map(str::trim_start) else { continue };
            let Some(quote) = value.chars().next().filter(|c| matches!(c, '\'' | '"')) else { continue };
            if let Some(name) = value[1..].split(quote).next().filter(|n| !n.is_empty()) {
                out.push(folder.join(name));
            }
        }
    }
    out
}

/// Le `.aux` le plus récent à ce nom, et son heure.
fn newest_aux(project: &Path, folders: &[PathBuf], name: &str) -> Option<(SystemTime, PathBuf)> {
    let file = with_extension(name, ".aux");
    let base = Path::new(&file).file_name().map(PathBuf::from).unwrap_or_default();
    let places = folders.iter().flat_map(|d| [d.join(&file), d.join(&base)]);
    places.filter_map(|p| inside(project, &p)).filter_map(|p| Some((std::fs::metadata(&p).ok()?.modified().ok()?, p))).max()
}

/// Les étiquettes de ce `.aux` ; `prefix` : ce que `\externaldocument[S-]{…}`
/// met devant chacune.
fn numbered(project: &Path, folders: &[PathBuf], name: &str, prefix: &str) -> Vec<Label> {
    let Some((_, path)) = newest_aux(project, folders, name) else { return Vec::new() };
    let Ok(text) = std::fs::read_to_string(&path) else { return Vec::new() };
    let mut parts = vec![text];
    // Un chapitre appelé par `\include` a son propre .aux.
    let chapters: Vec<String> = calls(&parts[0], "\\@input").into_iter().map(|c| c.argument.to_string()).collect();
    let here = path.parent().unwrap_or(project);
    parts.extend(chapters.iter().filter_map(|c| std::fs::read_to_string(inside(project, &here.join(c))?).ok()));
    let document = Path::new(name).file_name().unwrap_or_default().to_string_lossy();
    let mut out: Vec<Label> = parts.iter().flat_map(|text| feedback::read_labels(text, &document)).collect();
    for label in &mut out {
        label.name.insert_str(0, prefix);
    }
    out
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

/// Une image que le texte appelle.
pub struct Picture {
    /// Le .tex qui l'appelle, et à quelle ligne.
    pub file: PathBuf,
    pub line: usize,
    /// Les lignes de la figure où elle se trouve.
    pub figure: Range<usize>,
    pub name: String,
    /// Sa dernière écriture.
    pub modified: SystemTime,
}

/// Les images du document qu'on trouve sur le disque, dans l'ordre du texte.
pub fn pictures(project: &Path, root: &Path, tex: &TexText) -> Vec<Picture> {
    let folder = root.parent().unwrap_or(project);
    let sources: Vec<String> = tex.files.iter().map(|f| uncommented(&f.text)).collect();
    // `\graphicspath{{figures/}{cartes/}}`
    let given = sources.iter().flat_map(|text| text.split("\\graphicspath{").skip(1)).flat_map(|rest| {
        let end = rest.find("}}").map_or(rest.len(), |i| i + 1);
        rest[..end].split('{').skip(1).filter_map(|p| Some(folder.join(p.split_once('}')?.0)))
    });
    let folders: Vec<PathBuf> = std::iter::once(folder.to_path_buf()).chain(given).collect();
    let find = |name: &str| {
        let endings = ["", ".pdf", ".png", ".jpg", ".jpeg", ".eps"];
        let places = folders.iter().flat_map(|d| endings.map(|e| d.join(format!("{name}{e}"))));
        places.filter_map(|p| std::fs::metadata(inside(project, &p)?).ok()).find(|m| m.is_file())?.modified().ok()
    };
    let mut out = Vec::new();
    for (file, text) in tex.files.iter().zip(&sources) {
        let line = |at: usize| text[..at].matches('\n').count() + 1;
        for Call { at, argument: name, .. } in calls(text, "\\includegraphics") {
            let Some(modified) = find(name) else { continue };
            let begin = text[..at].rfind("\\begin{figure").filter(|begin| !text[*begin..at].contains("\\end{figure")).unwrap_or(at);
            let end = text[at..].find("\\end{figure").filter(|_| begin < at).map_or(at, |end| at + end);
            out.push(Picture { file: file.path.clone(), line: line(at), figure: line(begin)..line(end) + 1, name: name.to_string(), modified });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, files: &[(&str, &str)]) {
        for (name, text) in files {
            let path = root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
    }

    fn names(tex: &TexText) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = tex.labels.iter().map(|l| (l.name.clone(), l.number.clone())).collect();
        out.sort();
        out
    }

    #[test]
    fn the_bibliography_is_read_with_the_text() {
        let dir = tempfile::tempdir().unwrap();
        write(
            dir.path(),
            &[
                ("tex/main.tex", "\\documentclass{article}\n% \\bibliography{old}\n\\begin{document}\nIce melts \\citep{roy2020}.\n\\bibliography{refs, ../shared/more.bib}\n\\end{document}\n"),
                ("tex/refs.bib", "@article{roy2020, author = {Roy, Camille and Martin, Alex}, year = {2020}, title = {Ice}}\n@misc{wmo, author = {{World Meteorological Organization}}, date = {2019-05}, title = {W}}\n"),
                ("shared/more.bib", "@book{tremblay, editor = {Jean Tremblay and Michiel van den Broeke}, year = 1998, title = {Snow}}\n"),
                ("tex/old.bib", "@article{gone, author = {No One}, year = {1900}}\n"),
            ],
        );
        let tex = read(dir.path(), &dir.path().join("tex/main.tex"), None);
        let seen: Vec<(&str, String, &str)> = tex.bib.iter().map(|r| (r.key.as_str(), r.families.join("|"), r.year.as_str())).collect();
        assert_eq!(
            seen,
            [("roy2020", "Roy|Martin".to_string(), "2020"), ("wmo", "World Meteorological Organization".to_string(), "2019"), ("tremblay", "Tremblay|van den Broeke".to_string(), "1998")]
        );
    }

    #[test]
    fn numbers_come_from_the_freshest_compilation() {
        let dir = tempfile::tempdir().unwrap();
        let label = |name: &str, n: &str| format!("\\newlabel{{{name}}}{{{{{n}}}{{4}}{{}}{{figure.{n}}}{{}}}}\n");
        write(
            dir.path(),
            &[
                ("tex/main.tex", "\\documentclass{article}\n\\externaldocument[S-]{../build/supplement}\n\\externaldocument[][nocite]{../build/annex}[annex.pdf]\n\\begin{document}\nSee \\ref{fig:a} and \\ref{S-fig:b}.\n\\end{document}\n"),
                // Laissé là par une vieille compilation.
                ("tex/main.aux", &label("fig:a", "9")),
                ("build/main.aux", &format!("{}\\@input{{chap.aux}}\n", label("fig:a", "1"))),
                ("build/chap.aux", &label("fig:c", "2")),
                ("build/supplement.aux", &label("fig:b", "S4")),
                ("build/annex.aux", &label("fig:d", "A1")),
            ],
        );
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        std::fs::File::options().write(true).open(dir.path().join("tex/main.aux")).unwrap().set_modified(old).unwrap();
        let tex = read(dir.path(), &dir.path().join("tex/main.tex"), None);
        let pair = |a: &str, b: &str| (a.to_string(), b.to_string());
        assert_eq!(names(&tex), [pair("S-fig:b", "S4"), pair("fig:a", "1"), pair("fig:c", "2"), pair("fig:d", "A1")]);
    }

    #[test]
    fn a_picture_says_where_it_is_called_and_when_it_changed() {
        let dir = tempfile::tempdir().unwrap();
        write(
            dir.path(),
            &[
                ("tex/main.tex", "\\documentclass{article}\n\\graphicspath{{../figures/}{../cartes/}}\n\\begin{document}\n\\includegraphics[width=\\linewidth]{albedo}\n% \\includegraphics{old}\n\\input{annex}\n\\includegraphics{gone}\n\\end{document}\n"),
                ("tex/annex.tex", "Regions.\n\n\\includegraphics*{regions.png}\n"),
                ("figures/albedo.pdf", "a"),
                ("cartes/regions.png", "r"),
                ("figures/old.pdf", "o"),
            ],
        );
        let old = SystemTime::now() - std::time::Duration::from_secs(3600);
        std::fs::File::options().write(true).open(dir.path().join("cartes/regions.png")).unwrap().set_modified(old).unwrap();
        let root = dir.path().join("tex/main.tex");
        let found = pictures(dir.path(), &root, &read(dir.path(), &root, None));
        let seen: Vec<(String, usize, &str, bool)> = found.iter().map(|p| (p.file.file_name().unwrap().to_string_lossy().into_owned(), p.line, p.name.as_str(), p.modified == old)).collect();
        assert_eq!(seen, [("main.tex".to_string(), 4, "albedo", false), ("annex.tex".to_string(), 3, "regions.png", true)]);
    }

    #[test]
    fn latexmk_says_where_it_writes() {
        let dir = tempfile::tempdir().unwrap();
        write(
            dir.path(),
            &[
                ("main.tex", "\\documentclass{article}\n\\begin{document}\nSee \\ref{sec:x}.\n\\end{document}\n"),
                (".latexmkrc", "# $out_dir = 'no';\n$out_dir = \"out/pdf\";\n"),
                ("out/pdf/main.aux", "\\newlabel{sec:x}{{2.1}{3}{}{section.2.1}{}}\n"),
            ],
        );
        assert_eq!(names(&read(dir.path(), &dir.path().join("main.tex"), None)), [("sec:x".to_string(), "2.1".to_string())]);
    }

    #[test]
    fn nothing_outside_the_project_is_read() {
        let dir = tempfile::tempdir().unwrap();
        write(
            dir.path(),
            &[
                ("project/main.tex", "\\documentclass{article}\n\\externaldocument{../secret}\n\\begin{document}\nIce melts.\n\\bibliography{../secret}\n\\end{document}\n"),
                ("secret.bib", "@article{x, author = {A, B}, year = {2020}}\n"),
                ("secret.aux", "\\newlabel{x}{{1}{1}{}{s}{}}\n"),
            ],
        );
        let project = dir.path().join("project");
        let tex = read(&project, &project.join("main.tex"), None);
        assert!(tex.bib.is_empty() && tex.labels.is_empty());
        assert!(!tex.tokens.is_empty());
    }

    #[test]
    fn the_open_editor_speaks_for_its_file() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), &[("main.tex", "\\documentclass{article}\n\\begin{document}\nIce melts.\n\\end{document}\n")]);
        let main = dir.path().canonicalize().unwrap().join("main.tex");
        let tex = read(dir.path(), &main, Some((&main, "\\begin{document}\nSnow falls.\n\\end{document}\n")));
        assert_eq!(tex.tokens.iter().map(|t| t.word.as_str()).collect::<Vec<_>>(), ["snow", "falls"]);
    }
}
