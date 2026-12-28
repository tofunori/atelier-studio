//! Outil `atelier_library` : l'agent cherche dans la bibliothèque Zotero, lit
//! un article et en cite des passages exacts, sans que l'utilisateur ait rien
//! à joindre. Lecture seule ; le travail est dans `atelier_kb::library`.

use crate::state::AppState;
use atelier_kb::library::{Library, Voulues};
use atelier_zotero::Biblio;
use serde_json::{json, Value};

fn run(library: &Library, action: &str, req: &Value) -> Result<Value, String> {
    // Un nombre tapé sans guillemets reste une page.
    let texte = |cle: &str| match &req[cle] {
        Value::String(s) => s.trim().to_owned(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    };
    let (query, article, pages) = (texte("query"), texte("article"), texte("pages"));
    let limit = |sinon: usize| req["limit"].as_u64().map_or(sinon, |n| usize::try_from(n).unwrap_or(sinon));
    let voulu = || (!article.is_empty()).then_some(article.as_str());
    let requis = || voulu().ok_or("article manquant : une clé, un DOI, « Solberg 2022 » ou des mots du titre");
    match action {
        "search" => library.search(&query, limit(10)),
        "passages" => library.passages(voulu(), &query, limit(5)),
        "read" => library.read(requis()?, Some(&pages)),
        "annotations" => {
            let voulues = Voulues::lire(&query, req["notesOnly"].as_bool().unwrap_or(false));
            match voulu() {
                Some(article) => library.annotations(article, &voulues),
                None => library.toutes_les_annotations(&voulues, limit(40)),
            }
        }
        _ => Err(format!("action inconnue : {action}")),
    }
}

pub async fn action(state: &AppState, action: &str, req: &Value) -> Result<Value, String> {
    let action = action.trim_start_matches("library_").to_owned();
    let (req, app_dir) = (req.clone(), state.app_dir().to_path_buf());
    let job = move || run(&Library::new(Biblio::reglee(&app_dir)), &action, &req);
    match tokio::task::spawn_blocking(job).await {
        Ok(Ok(v)) => Ok(v),
        // Un refus n'est pas une panne : l'agent lit la raison et corrige.
        Ok(Err(raison)) => Ok(json!({"ok": false, "error": raison})),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::AppPaths;
    use atelier_zotero::essai::bibliotheque;

    fn etat() -> (tempfile::TempDir, AppState) {
        let d = tempfile::tempdir().unwrap();
        bibliotheque(&d.path().join("Zotero"));
        let app = d.path().join("app");
        std::fs::create_dir_all(&app).unwrap();
        std::fs::write(app.join("integrations.json"), json!({"version": 1, "zoteroDir": d.path().join("Zotero")}).to_string()).unwrap();
        let etat = AppState::new(AppPaths::from_app_dir(app), None, "t".into(), "0.1.0".into(), "h".into(), "/tmp".into());
        (d, etat)
    }

    /// « Que dit Solberg 2022 sur le regel, et cite-le dans mon Word » : tout
    /// se fait sans rien joindre, et la clé trouvée se cite telle quelle.
    #[tokio::test]
    async fn l_agent_trouve_lit_et_cite_un_article_sans_qu_on_le_joigne() {
        let (_d, etat) = etat();
        let trouve = action(&etat, "library_search", &json!({"query": "Solberg et Nakamura 2022"})).await.unwrap();
        let article = &trouve["results"][0];
        assert_eq!(article["title"], "Refreezing of meltwater in a cold firn pack");
        for cle in [article["key"].as_str().unwrap(), "5550001/REGEL022"] {
            let notices = atelier_workspace::zotero_notices(etat.app_dir(), &[cle.to_owned()]).unwrap();
            let (_, uri, _) = &notices[cle];
            assert!(uri.ends_with("/items/REGEL022") && uri.contains("groups/5550001") == cle.contains('/'), "{uri}");
        }
        let passages = action(&etat, "library_passages", &json!({"article": "Solberg et Nakamura 2022", "query": "refreezing"})).await.unwrap();
        assert_eq!(passages["ok"], true);
        assert!(passages["passages"][0]["markdownLink"].as_str().unwrap().contains("key=REGEL022"), "{passages}");
        let partout = action(&etat, "library_passages", &json!({"query": "refreezing retained meltwater", "limit": 2})).await.unwrap();
        assert_eq!(partout["passages"][0]["key"], "REGEL022");
        let lu = action(&etat, "library_read", &json!({"article": "REGEL022", "pages": 1})).await.unwrap();
        assert!(lu["pages"][0]["text"].as_str().unwrap().contains("equilibrium line"), "{lu}");
        assert_eq!(action(&etat, "library_annotations", &json!({"article": "REGEL022"})).await.unwrap()["annotations"][0]["from"], "zotero");
        // « Qu'ai-je noté sur les carottes ? » : tous les articles d'un coup.
        let notees = action(&etat, "library_annotations", &json!({"query": "carotte", "notesOnly": true})).await.unwrap();
        assert_eq!((&notees["found"], &notees["articles"][0]["key"]), (&json!(1), &json!("REGEL022")), "{notees}");
        assert_eq!(notees["articles"][0]["annotations"][0]["note"], "Comparer avec nos carottes");
    }

    #[tokio::test]
    async fn un_refus_dit_quoi_faire() {
        let (_d, etat) = etat();
        for (nom, req, dit) in [
            ("library_read", json!({}), "article manquant"),
            ("library_search", json!({}), "query manquant"),
            ("library_passages", json!({"article": "REGEL022"}), "query manquant"),
            ("library_read", json!({"article": "Personne 1999"}), "aucun article"),
            ("library_read", json!({"article": "RAPPORT1"}), "absent de l'ordinateur"),
        ] {
            let r = action(&etat, nom, &req).await.unwrap();
            assert!(r["ok"] == false && r["error"].as_str().unwrap().contains(dit), "{nom} : {r}");
        }
    }
}
