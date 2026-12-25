//! « Cité dans » : les .tex et .docx du projet qui citent une notice de Zotero.
//! Le projet est lu une fois ; ensuite, seulement les fichiers qui changent.

use crate::{
    AppState,
    bib,
    bibadd::{self, Known, Work},
    bibcheck::{bibliography_re, file_name, input_re, strip_tex_comments, with_ext},
    citing::answer,
    zotero,
};
use atelier_cite::tex::Source;
use atelier_core::is_excluded_dir_path;
use atelier_docx::Docx;
use atelier_zotero::Biblio;
use axum::{
    extract::{Query, State},
    http::HeaderMap,
    response::Response,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime},
};

/// Un nouveau document se remarque au plus tard à la fiche suivante.
const WALK_AGAIN: Duration = Duration::from_secs(3);

#[derive(Default)]
struct Tex {
    main: bool,
    /// Noms écrits dans le fichier, relatifs au document principal.
    inputs: Vec<String>,
    bibs: Vec<String>,
    /// clé → nombre de fois, première ligne.
    cited: HashMap<String, (usize, usize)>,
}

struct InWord {
    citation: String,
    uri: String,
    doi: String,
}

enum Content {
    Tex(Tex),
    Bib(Vec<Known>),
    Docx(Vec<InWord>),
    /// Illisible : ignoré tant qu'il ne change pas.
    Nothing,
}

type Stamp = (SystemTime, u64);

/// Un document qui cite la notice.
#[derive(Debug, PartialEq, Serialize)]
pub struct Citing {
    path: PathBuf,
    name: String,
    kind: &'static str,
    count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    citation: Option<String>,
}

#[derive(Default)]
struct Index {
    files: BTreeMap<PathBuf, (Stamp, Content)>,
    walked: Option<Instant>,
}

fn extension(path: &Path) -> String {
    path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// Les documents du projet, sans les dossiers que la galerie saute.
fn walk(root: &Path) -> BTreeSet<PathBuf> {
    let mut found = BTreeSet::new();
    let mut folders = vec![root.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            let (path, name) = (entry.path(), entry.file_name());
            if name.to_string_lossy().starts_with(['.', '~']) {
                continue;
            }
            match entry.file_type() {
                Ok(kind) if kind.is_dir() && !is_excluded_dir_path(&path) => folders.push(path),
                Ok(kind) if kind.is_file() && matches!(&*extension(&path), "tex" | "bib" | "docx") => {
                    found.insert(path);
                }
                _ => {}
            }
        }
    }
    found
}

fn read_tex(text: &str) -> Tex {
    let source = Source::new(text);
    let mut tex = Tex::default();
    for (key, at) in source.cited() {
        tex.cited.entry(key.to_string()).or_insert_with(|| (0, bib::line_of(text, at))).0 += 1;
    }
    let plain = strip_tex_comments(text);
    tex.main = plain.contains("\\documentclass");
    tex.inputs = input_re().captures_iter(&plain).map(|c| with_ext(&c[1], "tex")).collect();
    tex.bibs = bibliography_re().captures_iter(&plain).flat_map(|c| c[1].split(',').map(|name| with_ext(name, "bib")).collect::<Vec<_>>()).collect();
    tex
}

fn read_docx(path: &Path) -> Option<Vec<InWord>> {
    let cited = atelier_docx::cite::cited(&mut Docx::open(path).ok()?).ok()?;
    let doi = |data: serde_json::Value| data["DOI"].as_str().map(bib::clean_doi).unwrap_or_default();
    Some(cited.into_iter().map(|(citation, item)| InWord { citation, uri: item.uri.unwrap_or_default(), doi: item.data.map(doi).unwrap_or_default() }).collect())
}

fn read(path: &Path) -> Option<Content> {
    if extension(path) == "docx" {
        return read_docx(path).map(Content::Docx);
    }
    let text = String::from_utf8_lossy(&fs::read(path).ok()?).into_owned();
    Some(if extension(path) == "bib" { Content::Bib(bibadd::known(&text)) } else { Content::Tex(read_tex(&text)) })
}

impl Index {
    /// Relit un fichier s'il a changé, l'oublie s'il n'est plus là.
    fn load(&mut self, path: &Path) {
        let Some(stamp) = fs::metadata(path).ok().and_then(|meta| Some((meta.modified().ok()?, meta.len()))) else {
            self.files.remove(path);
            return;
        };
        if self.files.get(path).is_none_or(|(known, _)| *known != stamp) {
            self.files.insert(path.into(), (stamp, read(path).unwrap_or(Content::Nothing)));
        }
    }

    fn fill(&mut self, root: &Path, found: &BTreeSet<PathBuf>) {
        // Un .bib rangé hors du projet n'est pas dans le parcours.
        self.files.retain(|path, _| found.contains(path) || !path.starts_with(root));
        found.iter().for_each(|path| self.load(path));
        self.walked = Some(Instant::now());
    }

    fn check(&mut self) {
        let known: Vec<PathBuf> = self.files.keys().cloned().collect();
        known.iter().for_each(|path| self.load(path));
    }

    fn tex(&self, path: &Path) -> Option<&Tex> {
        match self.files.get(path) {
            Some((_, Content::Tex(tex))) => Some(tex),
            _ => None,
        }
    }

    /// Un manuscrit : son document principal, ses fichiers, ses .bib.
    fn manuscripts(&self) -> Vec<(PathBuf, Vec<PathBuf>, Vec<PathBuf>)> {
        let mut out = Vec::new();
        for main in self.files.keys().filter(|path| self.tex(path).is_some_and(|tex| tex.main)) {
            let base = main.parent().unwrap_or(main);
            let (mut parts, mut bibs, mut queue) = (Vec::new(), Vec::new(), vec![main.clone()]);
            while let Some(path) = queue.pop() {
                let Some(tex) = self.tex(&path).filter(|_| !parts.contains(&path)) else { continue };
                queue.extend(tex.inputs.iter().filter_map(|name| fs::canonicalize(base.join(name)).ok()));
                bibs.extend(tex.bibs.iter().filter_map(|name| fs::canonicalize(base.join(name)).ok()));
                parts.push(path);
            }
            out.push((main.clone(), parts, bibs));
        }
        out
    }

    fn citing(&mut self, work: &Work, group: Option<i64>, key: &str) -> Vec<Citing> {
        let manuscripts = self.manuscripts();
        manuscripts.iter().flat_map(|(_, _, bibs)| bibs).for_each(|bib| self.load(bib));
        let mut out: BTreeMap<&Path, Citing> = BTreeMap::new();
        for (_, parts, bibs) in &manuscripts {
            let entries = bibs.iter().filter_map(|bib| match self.files.get(bib) {
                Some((_, Content::Bib(known))) => Some(known),
                _ => None,
            });
            let keys: BTreeSet<&str> = entries.flatten().filter(|known| known.work.same(work)).map(|known| known.key.as_str()).collect();
            for path in parts {
                let cited = self.tex(path).into_iter().flat_map(|tex| keys.iter().filter_map(|key| tex.cited.get(*key)));
                let (count, line) = cited.fold((0, usize::MAX), |(n, first), (count, line)| (n + count, first.min(*line)));
                if count > 0 {
                    out.insert(path, Citing { path: path.clone(), name: file_name(path), kind: "tex", count, line: Some(line), citation: None });
                }
            }
        }
        let place = group.map_or("/users/".to_string(), |id| format!("/groups/{id}/"));
        let address = format!("/items/{key}");
        for (path, (_, content)) in &self.files {
            let Content::Docx(cited) = content else { continue };
            let same = |it: &&InWord| (it.uri.contains(&place) && it.uri.ends_with(&address)) || (!work.doi.is_empty() && it.doi.eq_ignore_ascii_case(&work.doi));
            let mut found = cited.iter().filter(same);
            if let Some(first) = found.next() {
                out.insert(path, Citing { path: path.clone(), name: file_name(path), kind: "docx", count: 1 + found.count(), line: None, citation: Some(first.citation.clone()) });
            }
        }
        let mut out: Vec<Citing> = out.into_values().collect();
        out.sort_by_key(|doc| std::cmp::Reverse(doc.count));
        out
    }
}

/// L'index de ce serveur, qui ne sert qu'un projet, à jour de ses fichiers.
fn index(root: &Path) -> MutexGuard<'static, Index> {
    static INDEX: LazyLock<Mutex<Index>> = LazyLock::new(Mutex::default);
    let lock = || INDEX.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut index = lock();
    match index.walked {
        None => index.fill(root, &walk(root)),
        Some(walked) => {
            index.check();
            if walked.elapsed() > WALK_AGAIN {
                // Une fiche n'attend jamais le parcours du projet.
                index.walked = Some(Instant::now());
                let root = root.to_path_buf();
                std::thread::spawn(move || {
                    let found = walk(&root);
                    lock().fill(&root, &found);
                });
            }
        }
    }
    index
}

/// Le manuscrit du projet : le dernier document principal qui a un .bib.
pub(crate) fn manuscript(root: &Path) -> Option<PathBuf> {
    let index = index(root);
    let date = |path: &PathBuf| index.files.get(path).map(|(stamp, _)| stamp.0);
    index.manuscripts().into_iter().filter(|(_, _, bibs)| !bibs.is_empty()).map(|(main, _, _)| main).max_by_key(date)
}

fn citing(index: &mut Index, biblio: &Biblio, item: &str) -> Vec<Citing> {
    let (group, key) = item.split_once('/').map_or((None, item), |(group, key)| (group.parse().ok(), key));
    let Ok(catalogue) = biblio.catalogue() else { return Vec::new() };
    let in_group = |id| catalogue.bibliotheque(id).and_then(|library| library.groupe) == group;
    let notice = catalogue.par_cle(key).find(|notice| in_group(notice.bibliotheque));
    notice.map(|notice| index.citing(&notice.into(), group, key)).unwrap_or_default()
}

#[derive(Deserialize)]
pub struct Asked {
    /// `KEY`, ou `G/KEY` dans la bibliothèque du groupe `G`.
    item: String,
}

pub async fn get(State(state): State<AppState>, headers: HeaderMap, Query(asked): Query<Asked>) -> Response {
    answer(&state, &headers, move |root| citing(&mut index(root), &zotero::biblio(), &asked.item)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use atelier_docx::{
        Signature,
        cite::{self, CiteItem},
        new::{Template, create},
    };
    use atelier_zotero::essai;
    use serde_json::json;

    fn word(path: &Path, uris: &[&str]) {
        let mut docx = Docx::from_bytes(create(Template::Blank).unwrap()).unwrap();
        let date = "2026-01-01T00:00:00Z".to_string();
        let sig = Signature { author: "Essai".into(), initials: "E".into(), date: date.clone(), date_utc: date };
        for uri in uris {
            let data = json!({"title": "x", "DOI": if uri.contains("AILLEURS") { "10.5555/ALBEDO.2019" } else { "" }});
            let item = CiteItem { key: "x".into(), id: Some(1), uri: Some(uri.to_string()), data: Some(data), ..Default::default() };
            cite::insert_citation(&mut docx, "p0", 0, &[item], false, &sig).unwrap();
        }
        docx.save(path).unwrap();
    }

    #[test]
    fn documents_du_projet_qui_citent_la_notice() {
        let dir = tempfile::tempdir().unwrap();
        let zotero = essai::bibliotheque(&dir.path().join("Zotero"));
        let biblio = Biblio::new(&zotero.dossier, &dir.path().join("app"));
        let root = fs::canonicalize(dir.path()).unwrap().join("projet");
        fs::create_dir_all(root.join("node_modules")).unwrap();
        let write = |name: &str, text: &str| fs::write(root.join(name), text).unwrap();
        write("article.tex", "\\documentclass{article}\\begin{document}\n\\citep{moi}\n% \\citep{moi}\n\\citet[p. 2]{a, moi} \\nocite{moi}\\input{suite}\\bibliography{refs}\\end{document}");
        write("suite.tex", "Une ligne.\n\nPuis \\autocite{moi}.");
        // La même clé, un autre .bib, un autre travail.
        write("autre.tex", "\\documentclass{article}\\begin{document}\\cite{moi}\\bibliography{autre}\\end{document}");
        write("refs.bib", "@article{moi, title={Peu importe}, doi={10.5555/albedo.2019}}");
        write("autre.bib", "@article{moi, title={Peu importe}, doi={10.5555/autre}}");
        write("casse.docx", "pas un zip");
        write("node_modules/article.tex", "\\documentclass{article}\\cite{moi}\\bibliography{../refs}");
        word(&root.join("rapport.docx"), &["http://zotero.org/users/12/items/ALBEDO19", "http://zotero.org/groups/9/items/ALBEDO19", "http://zotero.org/users/12/items/REGEL022", "http://zotero.org/groups/9/items/AILLEURS"]);
        word(&root.join("groupe.docx"), &["http://zotero.org/groups/5550001/items/REGEL022"]);

        let mut index = Index::default();
        index.fill(&root, &walk(&root));
        let mut seen = |item: &str| citing(&mut index, &biblio, item).into_iter().map(|doc| (doc.name, doc.count, doc.line)).collect::<Vec<_>>();
        assert_eq!(seen("ALBEDO19"), [("article.tex".into(), 2, Some(2)), ("rapport.docx".into(), 2, None), ("suite.tex".into(), 1, Some(3))]);
        assert_eq!(seen("REGEL022"), [("rapport.docx".into(), 1, None)]);
        assert_eq!(seen("5550001/REGEL022"), [("groupe.docx".into(), 1, None)]);
        assert_eq!(seen("ABSENTE1"), []);

        write("suite.tex", "Plus rien.");
        fs::remove_file(root.join("rapport.docx")).unwrap();
        index.check();
        assert_eq!(citing(&mut index, &biblio, "ALBEDO19").len(), 1);
    }
}
