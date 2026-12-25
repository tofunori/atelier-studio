//! Citer une notice de Zotero dans le .tex ouvert. L'éditeur pose le texte
//! rendu ici, dans son annulation à lui ; seul le .bib est écrit, et seulement
//! une fois la place de la citation trouvée.

use crate::{
    AppState,
    bib,
    bibadd::{self, Known, Plan, Reference, Refused},
    bibcheck::{Manuscript, exported_by_zotero, file_name, read_manuscript},
    request_allowed, zotero,
};
use atelier_cite::{
    bibtex::{self, Layout},
    tex::{self, Edit, Source},
};
use atelier_core::{durable::replace_durable, find_tex_root, safe_project_path};
use atelier_zotero::Biblio;
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[derive(Deserialize)]
pub struct TexBody {
    path: String,
    /// Le document tel que l'éditeur le montre, et son curseur en UTF-16.
    text: String,
    at: usize,
    /// `KEY`, ou `G/KEY` dans la bibliothèque du groupe `G`.
    items: Vec<String>,
    /// Documents ouverts dans l'app et pas encore enregistrés.
    #[serde(default)]
    dirty: Vec<String>,
}

#[derive(Debug, Serialize)]
struct Posed {
    edit: Edit,
    keys: Vec<String>,
    /// Le .bib qui vient de recevoir une entrée.
    bib: Option<String>,
}

/// Pourquoi rien n'a été écrit. L'app en fait une phrase, dans sa langue.
#[derive(Debug, PartialEq, Serialize)]
struct Refusal {
    refused: &'static str,
    /// Le fichier en cause, ou le message de Zotero.
    name: String,
}

fn refusal(refused: &'static str, name: impl Into<String>) -> Refusal {
    Refusal { refused, name: name.into() }
}

fn references(biblio: &Biblio, items: &[String]) -> Result<Vec<Reference>, String> {
    let catalogue = biblio.catalogue().map_err(|e| e.to_string())?;
    let connection = biblio.connexion().map_err(|e| e.to_string())?;
    let found = atelier_cite::items(&connection, items)?;
    found
        .into_iter()
        .map(|mut cited| {
            let notice = catalogue.notices.iter().find(|n| n.id == cited.id).ok_or_else(|| cited.key.clone())?;
            if !notice.doi.is_empty() {
                cited.data["DOI"] = json!(bib::clean_doi(&notice.doi));
            }
            Ok(Reference { data: cited.data, key: atelier_zotero::champs::cle_citation(notice.champs()).into(), work: notice.into() })
        })
        .collect()
}

struct BibFile {
    path: PathBuf,
    bytes: Vec<u8>,
    known: Vec<Known>,
    /// Zotero le réécrit : une entrée ajoutée ici disparaîtrait.
    exported: bool,
}

fn bib_files(manuscript: &Manuscript) -> Vec<BibFile> {
    let read = |path: &PathBuf| {
        let bytes = fs::read(path).ok()?;
        let text = String::from_utf8_lossy(&bytes);
        let (known, exported) = (bibadd::known(&text), exported_by_zotero(path, &text));
        Some(BibFile { path: path.clone(), bytes, known, exported })
    };
    manuscript.bibs.iter().filter_map(read).collect()
}

/// Le .bib où ce manuscrit range ses références : celui qu'il cite le plus.
fn home<'a>(bibs: &'a [BibFile], manuscript: &Manuscript) -> Option<&'a BibFile> {
    let used = |bib: &BibFile| bib.known.iter().filter(|known| manuscript.cited.contains_key(&known.key)).count();
    bibs.iter().rev().filter(|bib| !bib.exported).max_by_key(|bib| (used(bib), bib.known.len()))
}

fn plan<'a>(references: &'a [Reference], bibs: &[BibFile], manuscript: &Manuscript) -> Plan<'a> {
    let all: Vec<Known> = bibs.iter().flat_map(|bib| bib.known.clone()).collect();
    let like = home(bibs, manuscript).or(bibs.first()).map_or(&[][..], |bib| &bib.known);
    bibadd::plan(references, &all, like, manuscript.cited.keys())
}

fn read_only(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|meta| meta.permissions().readonly())
}

/// Le .bib prêt à recevoir une entrée, ou ce qui l'en empêche.
fn writable<'a>(project: &Path, bibs: &'a [BibFile], manuscript: &Manuscript, root: &Path, dirty: &[String]) -> Result<&'a BibFile, Refusal> {
    let Some(first) = bibs.first() else { return Err(refusal("no-bib", file_name(root))) };
    let home = home(bibs, manuscript).ok_or_else(|| refusal("zotero-bib", file_name(&first.path)))?;
    let name = || file_name(&home.path);
    if safe_project_path(project, &home.path.to_string_lossy()).is_err() {
        return Err(refusal("outside", name()));
    }
    if read_only(&home.path) {
        return Err(refusal("read-only", name()));
    }
    let open = |raw: &String| safe_project_path(project, raw).is_ok_and(|path| path == home.path);
    if dirty.iter().any(open) { Err(refusal("bib-dirty", name())) } else { Ok(home) }
}

fn cite_tex(project: &Path, biblio: &Biblio, body: &TexBody) -> Result<Posed, Refusal> {
    let path = safe_project_path(project, &body.path).map_err(|_| refusal("outside", &body.path))?;
    let name = file_name(&path);
    if read_only(&path) {
        return Err(refusal("read-only", name));
    }
    let source = Source::new(&body.text);
    let spot = tex::byte(&body.text, body.at).and_then(|at| source.spot(at)).ok_or_else(|| refusal("place", name))?;
    let references = references(biblio, &body.items).map_err(|message| refusal("zotero", message))?;
    let root = find_tex_root(&path);
    let overrides = HashMap::from([(path.clone(), body.text.clone())]);

    static WRITING: Mutex<()> = Mutex::new(());
    let _one_at_a_time = WRITING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    // Trois lectures : un agent ou un autre éditeur peut écrire le .bib entre
    // la nôtre et l'écriture, qui ne remplace que ce qu'elle a lu.
    for _ in 0..3 {
        let manuscript = read_manuscript(&root, &overrides);
        let bibs = bib_files(&manuscript);
        let plan = plan(&references, &bibs, &manuscript);
        let mut written = None;
        if !plan.missing.is_empty() {
            let home = writable(project, &bibs, &manuscript, &root, &body.dirty)?;
            let name = file_name(&home.path);
            let bytes = bibadd::appended(&home.bytes, &plan.missing).map_err(|why| match why {
                Refused::Broken => refusal("bib-broken", &name),
                Refused::Encoding => refusal("bib-encoding", &name),
            })?;
            let unchanged = || fs::read(&home.path).is_ok_and(|now| now == home.bytes);
            match replace_durable(&home.path, &bytes, unchanged) {
                Ok(Some(_)) => written = Some(name),
                Ok(None) => continue,
                Err(_) => return Err(refusal("read-only", name)),
            }
        }
        let others: Vec<String> = manuscript.tex_files.iter().filter(|file| **file != path).filter_map(|file| fs::read_to_string(file).ok()).collect();
        let others: Vec<Source> = others.iter().map(|text| Source::new(text)).collect();
        let edit = spot.edit(&body.text, &plan.keys, tex::command(&source, &others));
        return Ok(Posed { edit, keys: plan.keys, bib: written });
    }
    Err(refusal("busy", file_name(&root)))
}

#[derive(Deserialize)]
pub struct CopyBody {
    /// Le .tex ouvert ; sans lui, le manuscrit du projet.
    #[serde(default)]
    path: Option<String>,
    items: Vec<String>,
    #[serde(default)]
    lang: String,
}

/// Référence, clé et BibTeX de chaque notice, sans rien écrire.
fn copies(project: &Path, biblio: &Biblio, body: &CopyBody) -> Result<Value, String> {
    let references = references(biblio, &body.items)?;
    let open = body.path.as_ref().and_then(|path| safe_project_path(project, path).ok()).map(|path| find_tex_root(&path));
    let root = open.or_else(|| crate::cited_in::manuscript(project));
    let manuscript = root.map(|root| read_manuscript(&root, &HashMap::new())).unwrap_or_default();
    let keys = plan(&references, &bib_files(&manuscript), &manuscript).keys;
    let copy = |(reference, key): (&Reference, &String)| {
        json!({
            "reference": bib::strip_markup(&atelier_docx::cite::reference(&reference.data, &body.lang)),
            "key": key,
            "bibtex": bibtex::entry(&reference.data, key, &Layout::default()),
        })
    };
    Ok(references.iter().zip(&keys).map(copy).collect())
}

/// Le travail loin du fil d'exécution des routes, et sa réponse.
pub(crate) async fn answer<T: Serialize + Send + 'static>(state: &AppState, headers: &HeaderMap, work: impl FnOnce(&Path) -> T + Send + 'static) -> Response {
    if !request_allowed(headers, state) {
        return (StatusCode::FORBIDDEN, Json(json!({"error": "cross-origin blocked"}))).into_response();
    }
    let root = state.root.clone();
    match tokio::task::spawn_blocking(move || work(&root)).await {
        Ok(value) => Json(value).into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": error.to_string()}))).into_response(),
    }
}

pub async fn tex(State(state): State<AppState>, headers: HeaderMap, Json(body): Json<TexBody>) -> Response {
    answer(&state, &headers, move |project| match cite_tex(project, &zotero::biblio(), &body) {
        Ok(posed) => json!(posed),
        Err(refusal) => json!(refusal),
    })
    .await
}

pub async fn copy(State(state): State<AppState>, headers: HeaderMap, Json(body): Json<CopyBody>) -> Response {
    answer(&state, &headers, move |project| copies(project, &zotero::biblio(), &body).unwrap_or_else(|error| json!({"error": error}))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use atelier_zotero::essai;

    const MAIN: &str = "\\documentclass{article}\n\\usepackage{natbib}\n\\begin{document}\nVu \\citep{Roy2018}.\n\\input{suite}\n\\bibliography{refs}\n\\end{document}\n";
    const REFS: &str = "@article{Roy2018,\n  title = {Neige},\n  author = {Roy, Al},\n  year = {2018}\n}\n";

    struct Project {
        dir: tempfile::TempDir,
        biblio: Biblio,
        _zotero: essai::Base,
    }

    impl Project {
        fn new(refs: &str) -> Self {
            let dir = tempfile::tempdir().unwrap();
            let zotero = essai::bibliotheque(&dir.path().join("Zotero"));
            let biblio = Biblio::new(&zotero.dossier, &dir.path().join("app"));
            let project = Self { dir, biblio, _zotero: zotero };
            fs::create_dir(project.root()).unwrap();
            for (name, text) in [("main.tex", MAIN), ("suite.tex", "La glace fond."), ("refs.bib", refs)] {
                fs::write(project.root().join(name), text).unwrap();
            }
            project
        }

        fn root(&self) -> PathBuf {
            fs::canonicalize(self.dir.path()).unwrap().join("projet")
        }

        fn refs(&self) -> String {
            fs::read_to_string(self.root().join("refs.bib")).unwrap()
        }

        fn cite(&self, text: &str, items: &[&str], dirty: &[&str]) -> Result<Posed, Refusal> {
            let strings = |list: &[&str]| list.iter().map(|s| s.to_string()).collect();
            let at = text.find('|').unwrap();
            let body = TexBody { path: "suite.tex".into(), text: text.replace('|', ""), at: tex::utf16(text, at), items: strings(items), dirty: strings(dirty) };
            cite_tex(&self.root(), &self.biblio, &body)
        }
    }

    #[test]
    fn la_citation_et_son_entree() {
        let project = Project::new(REFS);
        let posed = project.cite("La glace fond|.", &["ALBEDO19", "REGEL022", "ALBEDO19"], &["main.tex"]).unwrap();
        // La clé tenue par Zotero d'abord ; sinon, une clé à la façon du .bib.
        assert_eq!(posed.edit.insert, " \\citep{Nakamura2019,solberg2022regel}");
        assert_eq!((posed.edit.at, posed.edit.shown, posed.bib.as_deref()), (13, 14..51, Some("refs.bib")));
        let refs = project.refs();
        assert!(refs.starts_with(REFS) && refs.contains("\n\n@article{Nakamura2019,\n  author = {Nakamura, Kenji and Okafor, Chidi and Moreau, Élise},"), "{refs}");
        assert!(!refs.contains("abstract") && !refs.contains("firn}") && refs.contains("doi = {10.5555/regel.2022}"), "{refs}");

        // Citée de nouveau : la même clé, et le .bib ne bouge plus.
        let again = project.cite("La glace \\citep{Roy2018|}.", &["ALBEDO19"], &["refs.bib"]).unwrap();
        assert_eq!((again.edit.insert.as_str(), again.bib), (",Nakamura2019", None));
        assert_eq!(project.refs(), refs);
    }

    #[test]
    fn un_refus_ne_change_rien() {
        let refused = |project: &Project, text: &str, dirty: &[&str]| {
            let before = project.refs();
            let refusal = project.cite(text, &["ALBEDO19"], dirty).unwrap_err();
            assert_eq!(project.refs(), before);
            (refusal.refused, refusal.name)
        };
        let project = Project::new(REFS);
        assert_eq!(refused(&project, "$x|$", &[]), ("place", "suite.tex".into()));
        assert_eq!(refused(&project, "a|", &["refs.bib"]), ("bib-dirty", "refs.bib".into()));
        assert_eq!(project.cite("a|", &["ABSENTE1"], &[]).unwrap_err().refused, "zotero");
        for (refs, code) in [("% Exporté par Better BibTeX\n", "zotero-bib"), ("@article{Roy2018,\n title = {ouvert\n", "bib-broken")] {
            assert_eq!(refused(&Project::new(refs), "a|", &[]), (code, "refs.bib".into()));
        }

        let lock = |name: &str, locked: bool| {
            let path = project.root().join(name);
            let mut permissions = fs::metadata(&path).unwrap().permissions();
            permissions.set_readonly(locked);
            fs::set_permissions(&path, permissions).unwrap();
        };
        for name in ["refs.bib", "suite.tex"] {
            lock(name, true);
            assert_eq!(refused(&project, "a|", &[]), ("read-only", name.into()));
            lock(name, false);
        }
        fs::write(project.root().join("main.tex"), MAIN.replace("\\bibliography{refs}", "")).unwrap();
        assert_eq!(refused(&project, "a|", &[]), ("no-bib", "main.tex".into()));
    }

    #[test]
    fn un_bib_hors_du_projet_se_lit_mais_ne_s_ecrit_pas() {
        let project = Project::new(REFS);
        fs::rename(project.root().join("refs.bib"), project.root().join("../refs.bib")).unwrap();
        fs::write(project.root().join("main.tex"), MAIN.replace("{refs}", "{../refs}")).unwrap();
        assert_eq!(project.cite("a|", &["ALBEDO19"], &[]).unwrap_err().refused, "outside");
        fs::write(project.root().join("../refs.bib"), "@article{ici, doi={10.5555/ALBEDO.2019}, title={x}}").unwrap();
        assert_eq!(project.cite("a|", &["ALBEDO19"], &[]).unwrap().keys, ["ici"]);
    }

    #[test]
    fn copier_sans_rien_ecrire() {
        let project = Project::new(REFS);
        let body = CopyBody { path: Some("suite.tex".into()), items: vec!["REGEL022".into(), "5550001/REGEL022".into()], lang: "fr".into() };
        let copied = copies(&project.root(), &project.biblio, &body).unwrap();
        assert_eq!(copied[0]["reference"], "Solberg, I., et Nakamura, H. (2022). Refreezing of meltwater in a cold firn pack. Journal of Invented Glaciology, 68(4), 101–118. https://doi.org/10.5555/regel.2022");
        assert_eq!((&copied[0]["key"], &copied[1]["key"]), (&json!("solberg2022regel"), &json!("Solberg2022")));
        assert!(copied[0]["bibtex"].as_str().unwrap().starts_with("@article{solberg2022regel,\n  author = {Solberg, Ingrid and Nakamura, Haruka},"));
        assert_eq!(project.refs(), REFS);
    }
}
