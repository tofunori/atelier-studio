//! Ce qu'on retient d'un PDF de Zotero en le lisant : lu ou non, page où l'on
//! s'est arrêté, les annotations faites dans Zotero, à dessiner sur la page, et
//! l'article de la bibliothèque qu'une de ses références cite.
//! Partagé par tous les projets ; rien ne s'écrit chez Zotero.

use crate::{AppState, request_allowed, zotero::biblio};
use atelier_zotero::{annots, marques, reference, retrouver::cle_de_citation, Erreur};
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};

fn failure(what: &str, error: impl std::fmt::Display) -> Response {
    eprintln!("Zotero {what}: {error}");
    (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": format!("{what}-unavailable")}))).into_response()
}

fn refus(code: &str) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({"error": code}))).into_response()
}

async fn hors_boucle(quoi: &'static str, faire: impl FnOnce() -> Result<Value, String> + Send + 'static) -> Response {
    match tokio::task::spawn_blocking(faire).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => failure(quoi, e),
        Err(e) => failure(quoi, e),
    }
}

pub async fn get() -> Response {
    hors_boucle("reading-status", || {
        let cles = marques::liste(&atelier_integrations::app_dir().join(marques::LUS))?;
        Ok(json!({"readKeys": cles}))
    })
    .await
}

#[derive(Deserialize)]
pub struct Update {
    key: String,
    read: bool,
}

pub async fn post(Json(update): Json<Update>) -> Response {
    if !marques::cle_valide(&update.key) {
        return refus("invalid-zotero-key");
    }
    hors_boucle("reading-status", move || {
        marques::marquer_lus(&atelier_integrations::app_dir(), std::slice::from_ref(&update.key), update.read)?;
        Ok(json!({"key": update.key, "read": update.read}))
    })
    .await
}

#[derive(Deserialize)]
pub struct Fichier {
    #[serde(default)]
    file: String,
}

/// `GET /pdf-position?file=zotero/<CLÉ>/<fichier.pdf>` : où rouvrir ce PDF.
pub async fn position(Query(q): Query<Fichier>) -> Response {
    if marques::rel_valide(&q.file).is_none() {
        return refus("invalid-file");
    }
    hors_boucle("pdf-position", move || Ok(biblio().position(&q.file)?.map_or(json!({}), |p| json!(p)))).await
}

#[derive(Deserialize)]
pub struct Arret {
    #[serde(default)]
    file: String,
    #[serde(default)]
    page: f64,
    #[serde(default)]
    pages: f64,
    #[serde(default)]
    y: f64,
}

pub async fn noter_position(State(state): State<AppState>, headers: HeaderMap, Json(a): Json<Arret>) -> Response {
    if !request_allowed(&headers, &state) {
        return (StatusCode::FORBIDDEN, Json(json!({"error": "cross-origin blocked"}))).into_response();
    }
    if marques::rel_valide(&a.file).is_none() || a.page < 1.0 {
        return refus("invalid-position");
    }
    let when = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64);
    let ici = marques::Position { page: a.page as i64, pages: a.pages as i64, y: a.y, when };
    hors_boucle("pdf-position", move || {
        marques::noter_position(&atelier_integrations::app_dir(), &a.file, &ici)?;
        Ok(json!({"ok": true}))
    })
    .await
}

/// `GET /zotero-annots?file=…` : jamais écrites dans le store d'Atelier.
pub async fn annotations(Query(q): Query<Fichier>) -> Response {
    let Some((cle, _)) = marques::rel_valide(&q.file) else {
        return refus("invalid-file");
    };
    let cle = cle.to_owned();
    hors_boucle("zotero-annots", move || {
        let lues = biblio().catalogue().map(|cat| cat.fichier(&cle).map(annots::dessins).unwrap_or_default());
        Ok(match lues {
            Ok(liste) => json!({"annotations": liste}),
            Err(e) => json!({"annotations": [], "error": e.code()}),
        })
    })
    .await
}

/// Une entrée de bibliographie tient en quelques lignes.
const ENTREE_MAX: usize = 4000;

#[derive(Deserialize)]
pub struct Entree {
    text: String,
    #[serde(default)]
    doi: String,
}

/// `POST /zotero-reference` : la fiche de l'article que cite cette entrée, ou
/// `null` s'il n'est pas dans la bibliothèque, ou si l'on n'en est pas sûr.
pub async fn citee(State(state): State<AppState>, headers: HeaderMap, Json(entree): Json<Entree>) -> Response {
    if !request_allowed(&headers, &state) {
        return (StatusCode::FORBIDDEN, Json(json!({"error": "cross-origin blocked"}))).into_response();
    }
    if entree.text.len() + entree.doi.len() > ENTREE_MAX {
        return refus("invalid-reference");
    }
    hors_boucle("zotero-reference", move || {
        let cat = match biblio().catalogue() {
            Err(Erreur::Introuvable) => return Ok(json!({"item": null})),
            lu => lu.map_err(|e| e.to_string())?,
        };
        let fiche = reference::citee(&cat, &entree.text, &entree.doi).map(|n| {
            json!({
                "ref": cle_de_citation(&cat, n),
                "title": n.titre(),
                "authors": n.auteurs,
                "source": n.source(),
                "year": n.annee,
            })
        });
        Ok(json!({"item": fiche}))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn rejects_invalid_keys_before_writing() {
        let response = post(Json(Update { key: "../invalid".into(), read: true })).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }
}
