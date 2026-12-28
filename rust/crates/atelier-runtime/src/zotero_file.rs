//! Classer une référence depuis Atelier : la ranger dans une collection de
//! Zotero, l'en retirer, ou lui en créer une ; et mettre une collection à la
//! corbeille, ou l'en reprendre. Zotero l'écrit lui-même, par
//! notre extension ; Atelier ne touche jamais à sa base.

use crate::state::AppState;
use crate::zotero_extension::empaqueter;
use atelier_zotero::marques::cle_valide;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

/// Moins que ce qu'attend l'interface (15 s) : elle reçoit la vraie raison.
const PATIENCE: Duration = Duration::from_secs(12);
/// Au-delà, zotero.org refuse le nom à la synchronisation.
const NOM_MAX: usize = 255;

#[derive(Debug, Serialize, Deserialize)]
struct Collection {
    id: i64,
    key: String,
}

#[derive(Debug, Deserialize)]
struct Reponse {
    collection: Option<Collection>,
    /// Les collections mises à la corbeille, ou reprises.
    keys: Option<Vec<String>>,
    error: Option<String>,
}

/// `{library, item, collection, on}` range ou retire ; `{library, item, create,
/// parent}` range dans une collection neuve, au premier niveau sans `parent`.
/// `{library, trash}` met une collection à la corbeille avec ce qu'elle
/// contient, et `{library, restore}` reprend celles qu'on y a mises.
/// La première fois, `{setup}` rend le fichier de l'extension à installer, et
/// `{ready}` dit si elle est là.
pub(crate) async fn ranger(state: &AppState, msg: &Value) -> Value {
    if msg["setup"] == true {
        return match empaqueter(state.app_dir()) {
            Ok(fichier) => json!({"ok": true, "file": fichier}),
            Err(error) => json!({"ok": false, "error": error}),
        };
    }
    if msg["ready"] == true {
        return match state.zotero().lire::<Value>("pdfs", PATIENCE).await {
            Ok(_) => json!({"ok": true}),
            Err(panne) => json!({"ok": false, "error": panne.code()}),
        };
    }
    let Some(demande) = demande(msg) else {
        return json!({"ok": false, "error": "rien-a-classer"});
    };
    match state.zotero().envoyer::<Reponse>("file", &demande, PATIENCE).await {
        Ok(Reponse { collection: Some(collection), .. }) => json!({"ok": true, "collection": collection}),
        Ok(Reponse { keys: Some(keys), .. }) => json!({"ok": true, "keys": keys}),
        Ok(Reponse { error, .. }) => json!({"ok": false, "error": error.as_deref().unwrap_or("failed")}),
        Err(panne) => json!({"ok": false, "error": panne.code()}),
    }
}

fn demande(msg: &Value) -> Option<Value> {
    let library = msg["library"].as_i64()?;
    if let Some(cle) = msg["trash"].as_str() {
        return cle_valide(cle).then(|| json!({"library": library, "trash": cle}));
    }
    if let Some(cles) = msg["restore"].as_array() {
        let bonnes = !cles.is_empty() && cles.iter().all(|cle| cle.as_str().is_some_and(cle_valide));
        return bonnes.then(|| json!({"library": library, "restore": cles}));
    }
    let item = msg["item"].as_str().filter(|cle| cle_valide(cle))?;
    if let Some(nom) = msg["create"].as_str() {
        let nom = nom.trim();
        if nom.is_empty() || nom.chars().count() > NOM_MAX {
            return None;
        }
        let mut demande = json!({"library": library, "item": item, "create": nom});
        if !msg["parent"].is_null() {
            demande["parent"] = json!(msg["parent"].as_str().filter(|cle| cle_valide(cle))?);
        }
        return Some(demande);
    }
    let collection = msg["collection"].as_str().filter(|cle| cle_valide(cle))?;
    Some(json!({"library": library, "item": item, "collection": collection, "on": msg["on"].as_bool()?}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::AppPaths;
    use crate::zotero_extension::{version_livree, PAQUET};
    use axum::{extract::State, http::StatusCode, routing::{get, post}, Json, Router};
    use std::sync::{Arc, Mutex};
    use tempfile::{tempdir, TempDir};

    type Zotero = Arc<Mutex<(Option<Value>, Vec<Value>)>>;

    /// Un faux Zotero : ce que son extension répond (`None` : pas là), et ce
    /// qu'elle a reçu.
    async fn essai(reponse: Option<Value>) -> (AppState, Zotero, TempDir) {
        let dossier = tempdir().unwrap();
        let state = AppState::new(AppPaths::from_app_dir(dossier.path().to_path_buf()), None, "t".into(), "0.1.0".into(), "h".into(), "/tmp".into());
        let zotero: Zotero = Arc::new(Mutex::new((reponse, vec![])));
        let router = Router::new()
            .route(
                "/atelier/file",
                post(|State(z): State<Zotero>, Json(corps): Json<Value>| async move {
                    let mut z = z.lock().unwrap();
                    z.1.push(corps);
                    z.0.clone().map(Json).ok_or(StatusCode::NOT_FOUND)
                }),
            )
            .route("/atelier/pdfs", get(|State(z): State<Zotero>| async move { z.lock().unwrap().0.clone().map(Json).ok_or(StatusCode::NOT_FOUND) }))
            .with_state(zotero.clone());
        let ecoute = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        state.zotero().essayer_sur(ecoute.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(ecoute, router).await });
        (state, zotero, dossier)
    }

    fn dit(corps: Value) -> Option<Value> {
        let mut corps = corps;
        corps["version"] = json!(version_livree());
        Some(corps)
    }

    #[tokio::test]
    async fn zotero_files_removes_and_creates_and_says_where() {
        let (state, zotero, _dossier) = essai(dit(json!({"collection": {"id": 7, "key": "COLFIRN1"}}))).await;
        let ici = json!({"ok": true, "collection": {"id": 7, "key": "COLFIRN1"}});
        for on in [true, false] {
            let msg = json!({"type": "zoteroFile", "requestId": 4, "library": 1, "item": "REGEL022", "collection": "COLFIRN1", "on": on});
            assert_eq!(ranger(&state, &msg).await, ici);
            assert_eq!(zotero.lock().unwrap().1.pop().unwrap(), json!({"library": 1, "item": "REGEL022", "collection": "COLFIRN1", "on": on}));
        }
        assert_eq!(ranger(&state, &json!({"library": 1, "item": "REGEL022", "create": "  Névés "})).await, ici);
        assert_eq!(zotero.lock().unwrap().1.pop().unwrap(), json!({"library": 1, "item": "REGEL022", "create": "Névés"}));
        let dans = json!({"library": 1, "item": "REGEL022", "create": "Névés", "parent": "BILAN001"});
        assert_eq!(ranger(&state, &dans).await, ici);
        assert_eq!(zotero.lock().unwrap().1.pop().unwrap(), dans);
    }

    #[tokio::test]
    async fn a_collection_goes_to_the_bin_and_comes_back() {
        let (state, zotero, _dossier) = essai(dit(json!({"keys": ["COLFIRN1", "SOUSCOLL"]}))).await;
        for msg in [json!({"library": 1, "trash": "COLFIRN1"}), json!({"library": 1, "restore": ["COLFIRN1", "SOUSCOLL"]})] {
            assert_eq!(ranger(&state, &msg).await, json!({"ok": true, "keys": ["COLFIRN1", "SOUSCOLL"]}));
            assert_eq!(zotero.lock().unwrap().1.pop().unwrap(), msg);
        }
    }

    #[tokio::test]
    async fn every_refusal_says_why() {
        let (state, zotero, dossier) = essai(None).await;
        let msg = json!({"library": 1, "item": "REGEL022", "collection": "COLFIRN1", "on": true});
        assert_eq!(ranger(&state, &msg).await["error"], "extension");
        assert_eq!(ranger(&state, &json!({"ready": true})).await, json!({"ok": false, "error": "extension"}));
        // Celle qui ne savait que chercher des PDF.
        zotero.lock().unwrap().0 = Some(json!({"version": "1.0.0", "collection": {"id": 7, "key": "COLFIRN1"}}));
        assert_eq!(ranger(&state, &msg).await["error"], "extension");
        zotero.lock().unwrap().0 = dit(json!({"error": "read-only"}));
        assert_eq!(ranger(&state, &json!({"ready": true})).await, json!({"ok": true}));
        assert_eq!(ranger(&state, &msg).await, json!({"ok": false, "error": "read-only"}));

        let fichier = ranger(&state, &json!({"setup": true})).await["file"].clone();
        assert_eq!(fichier, json!(dossier.path().join(PAQUET)));

        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        let ferme = AppState::new(AppPaths::from_app_dir(dossier.path().join("b")), None, "t".into(), "0.1.0".into(), "h".into(), "/tmp".into());
        ferme.zotero().essayer_sur(port);
        assert_eq!(ranger(&ferme, &msg).await["error"], "zotero-off");
    }

    #[tokio::test]
    async fn a_malformed_request_never_reaches_zotero() {
        let (state, zotero, _dossier) = essai(dit(json!({"collection": {"id": 7, "key": "COLFIRN1"}}))).await;
        for msg in [
            json!({"library": 1, "item": "REGEL022"}),
            json!({"library": 1, "item": "../../xx", "collection": "COLFIRN1", "on": true}),
            json!({"library": 1, "item": "REGEL022", "collection": "COLFIRN1"}),
            json!({"library": 1, "item": "REGEL022", "create": "  "}),
            json!({"library": 1, "item": "REGEL022", "create": "x".repeat(256)}),
            json!({"library": 1, "item": "REGEL022", "create": "Névés", "parent": "../../xx"}),
            json!({"library": 1, "item": "REGEL022", "create": "Névés", "parent": 7}),
            json!({"item": "REGEL022", "create": "Névés"}),
            json!({"trash": "COLFIRN1"}),
            json!({"library": 1, "trash": "../../xx"}),
            json!({"library": 1, "restore": []}),
            json!({"library": 1, "restore": ["COLFIRN1", 7]}),
        ] {
            assert_eq!(ranger(&state, &msg).await["error"], "rien-a-classer", "{msg}");
        }
        assert!(zotero.lock().unwrap().1.is_empty());
    }
}
