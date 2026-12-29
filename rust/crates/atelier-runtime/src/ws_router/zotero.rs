//! La bibliothèque Zotero du routeur WebSocket : les messages du contrat
//! (`zoteroLibrary`, `zoteroArticle`, `zoteroFind`, `zoteroCites`,
//! `zoteroMark`, `zoteroFollow`) et les anciens, que lisent encore la palette
//! « @ » et le Word. Tout vient du même catalogue (`atelier-zotero`).

use super::*;
use atelier_zotero::citees::Citees;
use atelier_zotero::{ancien, cherche, marques, reponse, Biblio};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::Path;

/// Le corps d'une réponse, avec son type et le `requestId` reçu.
#[derive(Serialize)]
struct Envoi<'a, T: Serialize> {
    #[serde(rename = "type")]
    type_: &'a str,
    #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
    demande: Option<&'a Value>,
    #[serde(flatten)]
    corps: T,
}

fn envoi(type_: &str, demande: Option<&Value>, corps: impl Serialize) -> String {
    serde_json::to_string(&Envoi { type_, demande, corps }).unwrap_or_else(|e| err(e.to_string()))
}

fn mot<'a>(msg: &'a Value, champ: &str) -> &'a str {
    msg.get(champ).and_then(Value::as_str).unwrap_or("")
}

pub(super) async fn handle_zotero(state: &AppState, msg: Value) -> Vec<String> {
    let app = state.app_dir().to_path_buf();
    let kind = mot(&msg, "type").to_owned();
    let echo = msg.get("requestId").filter(|v| v.is_string() || v.is_number()).cloned();
    let panne = (kind.clone(), echo.clone());
    let travail = move || {
        let biblio = Biblio::reglee(&app);
        let echo = echo.as_ref();
        match kind.as_str() {
            "zoteroLibrary" => reponse::bibliotheque(&biblio, msg.get("known").and_then(Value::as_str), |r| envoi(&kind, echo, r)),
            "zoteroArticle" => article(&biblio, &msg, echo),
            "zoteroFind" => trouver(&biblio, &msg, echo),
            "zoteroCites" => citer(&biblio, &msg, echo),
            "zoteroMark" => fait(&kind, echo, &biblio, marquer(&app, &msg)),
            "zoteroFollow" => {
                let on = msg.get("on").and_then(Value::as_bool).unwrap_or(true);
                fait(&kind, echo, &biblio, marques::suivre(&app, mot(&msg, "collection"), on))
            }
            "zoteroCollections" => {
                let corps = match biblio.catalogue() {
                    Ok(cat) => json!({"collections": ancien::collections(&cat)}),
                    Err(e) => json!({"collections": [], "error": e.code()}),
                };
                envoi(&kind, None, corps)
            }
            "zoteroFav" => etoile(&biblio, &msg),
            "zoteroDigest" => resume(&app, &msg),
            _ => chercher(&biblio, &msg, echo),
        }
    };
    vec![crate::ws_dispatch::blocking(travail).await.unwrap_or_else(|e| envoi(&panne.0, panne.1.as_ref(), json!({"error": e.to_string()})))]
}

/// Ce qu'un autre fait pour nous. Zotero, par notre extension : chercher les
/// PDF qui manquent, ranger une référence. Un agent : trouver la phrase citée.
pub(super) async fn handle_zotero_ailleurs(state: &AppState, msg: &Value) -> Vec<String> {
    let echo = msg.get("requestId").filter(|v| v.is_string() || v.is_number());
    let kind = mot(msg, "type");
    let corps = match kind {
        "zoteroFile" => crate::zotero_file::ranger(state, msg).await,
        "zoteroPhrase" => crate::zotero_phrase::trouver(state, msg).await,
        _ => crate::zotero_pdfs::demander(state, msg).await,
    };
    vec![envoi(kind, echo, corps)]
}

fn article(biblio: &Biblio, msg: &Value, echo: Option<&Value>) -> String {
    let cle = mot(msg, "key");
    let bibliotheque = msg.get("library").and_then(Value::as_i64);
    #[derive(Serialize)]
    struct De<'a, T: Serialize> {
        key: &'a str,
        library: Option<i64>,
        #[serde(flatten)]
        corps: T,
    }
    // Sans bibliothèque, la clé désigne d'abord la mienne.
    let bibliotheque = bibliotheque.or_else(|| Some(biblio.catalogue().ok()?.par_cle(cle).next()?.bibliotheque));
    match reponse::article(biblio, cle, bibliotheque.unwrap_or(1)) {
        Ok(corps) => envoi("zoteroArticle", echo, De { key: cle, library: bibliotheque, corps }),
        Err(error) => envoi("zoteroArticle", echo, De { key: cle, library: bibliotheque, corps: json!({"error": error}) }),
    }
}

fn trouver(biblio: &Biblio, msg: &Value, echo: Option<&Value>) -> String {
    let q = mot(msg, "q");
    let limite = msg.get("limit").and_then(Value::as_u64).unwrap_or(50).min(500) as usize;
    #[derive(Serialize)]
    struct Pour<'a, T: Serialize> {
        q: &'a str,
        #[serde(flatten)]
        corps: T,
    }
    match cherche::trouver(biblio, q, limite) {
        Ok(corps) => envoi("zoteroFind", echo, Pour { q, corps }),
        Err(error) => {
            let rien = cherche::Trouvailles::default();
            let mut corps = json!(Pour { q, corps: rien });
            corps["error"] = json!(error);
            envoi("zoteroFind", echo, corps)
        }
    }
}

/// Les articles que nomme une réponse du chat, par ce qu'elle en dit : une clé
/// ou « Solberg et Nakamura (2022) ». `null` : pas dans la bibliothèque, ou
/// plusieurs possibles.
fn citer(biblio: &Biblio, msg: &Value, echo: Option<&Value>) -> String {
    let dites = msg.get("refs").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let dites = dites.iter().filter_map(Value::as_str).filter(|d| d.len() <= 300).take(500);
    match biblio.catalogue() {
        Ok(cat) => {
            let citees = Citees::new(biblio, &cat);
            let cites: BTreeMap<_, _> = dites.map(|dite| (dite, citees.trouver(dite))).collect();
            envoi("zoteroCites", echo, json!({"cites": cites}))
        }
        Err(e) => envoi("zoteroCites", echo, json!({"cites": {}, "error": e.code()})),
    }
}

/// `{ok, revision?, error?}` ; la révision dit déjà le changement.
fn fait(type_: &str, echo: Option<&Value>, biblio: &Biblio, ecrit: Result<(), String>) -> String {
    let corps = match ecrit {
        Ok(()) => json!({"ok": true, "revision": biblio.revision()}),
        Err(error) => json!({"ok": false, "error": error}),
    };
    envoi(type_, echo, corps)
}

fn marquer(app: &Path, msg: &Value) -> Result<(), String> {
    let cles = msg.get("keys").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let cles: Vec<String> = cles.iter().filter_map(Value::as_str).filter(|c| marques::cle_valide(c)).map(str::to_owned).collect();
    let (fav, lu) = (msg.get("fav").and_then(Value::as_bool), msg.get("read").and_then(Value::as_bool));
    if cles.is_empty() || (fav.is_none() && lu.is_none()) {
        return Err("rien-a-marquer".into());
    }
    if let Some(oui) = fav {
        marques::etoiler(app, &cles, oui)?;
    }
    if let Some(oui) = lu {
        marques::marquer_lus(app, &cles, oui)?;
    }
    Ok(())
}

/// « q » est le champ du contrat, « query » celui d'avant ; « collection »
/// accepte un nombre ou son texte.
fn chercher(biblio: &Biblio, msg: &Value, echo: Option<&Value>) -> String {
    let question = msg.get("q").or_else(|| msg.get("query")).and_then(Value::as_str).unwrap_or("");
    let collection = msg.get("collection").and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()));
    let collection = collection.or_else(|| msg.get("collectionId").and_then(Value::as_i64));
    let limite = msg.get("limit").and_then(Value::as_u64).unwrap_or(400) as usize;
    let favoris = biblio.marques().favoris.clone();
    let seulement_favoris = msg.get("fav").and_then(Value::as_bool).unwrap_or(false);
    // Le tri des favoris passe avant la limite, sinon les anciens manquent.
    let large = if seulement_favoris { usize::MAX } else { limite };
    let corps = match ancien::chercher(biblio, question, collection, msg.get("tag").and_then(Value::as_str), large) {
        Ok(trouvees) => {
            let mut items = Vec::new();
            for item in trouvees {
                let fav = favoris.contains(&item.key);
                if fav || !seulement_favoris {
                    let mut item = json!(item);
                    item["fav"] = json!(fav);
                    items.push(item);
                }
            }
            items.truncate(limite);
            json!({"items": items})
        }
        Err(e) => json!({"items": [], "error": e.code()}),
    };
    envoi("zoteroItems", echo, corps)
}

/// L'ancien message d'étoile : « on » était le nom d'avant de « fav ». `ok`
/// dit à l'interface si elle doit revenir en arrière.
fn etoile(biblio: &Biblio, msg: &Value) -> String {
    let cle = mot(msg, "key");
    let oui = msg.get("fav").and_then(Value::as_bool).or_else(|| msg.get("on").and_then(Value::as_bool)).unwrap_or(true);
    let corps = match atelier_workspace::zotero_toggle_fav(biblio.app(), cle, oui) {
        Ok(fav) => json!({"key": cle, "fav": fav, "ok": true}),
        Err(e) => json!({"key": cle, "fav": oui, "ok": false, "error": e}),
    };
    envoi("zoteroFav", None, corps)
}

fn resume(app: &Path, msg: &Value) -> String {
    let (cle, citation) = (mot(msg, "key"), mot(msg, "citeKey"));
    let nom = if citation.is_empty() { cle } else { citation };
    let nom: String = nom.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')).collect();
    let chemin = (!nom.is_empty()).then(|| app.join("paper-digests").join(format!("{nom}.md")));
    let digest = chemin.as_ref().and_then(|p| std::fs::read_to_string(p).ok());
    let corps = json!({
        "key": cle,
        "citeKey": citation,
        "digest": digest,
        "path": chemin,
        "pdfPath": pdf_absolute_path(mot(msg, "pdfKey"), mot(msg, "pdfFile")),
    });
    envoi("zoteroDigest", None, corps)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::AppPaths;
    use atelier_zotero::essai;

    fn etat(app: &Path) -> AppState {
        AppState::new(AppPaths::from_app_dir(app.to_path_buf()), None, "t".into(), "0.1.0".into(), "h".into(), "/tmp".into())
    }

    /// Un Atelier dont les réglages désignent la bibliothèque d'essai.
    fn atelier(dir: &Path) -> (AppState, essai::Base) {
        let app = dir.join("app");
        let base = essai::bibliotheque(&dir.join("Zotero"));
        std::fs::create_dir_all(&app).unwrap();
        std::fs::write(app.join("integrations.json"), json!({"version": 1, "zoteroDir": base.dossier}).to_string()).unwrap();
        essai::ecrire_annotations(&app, &essai::annotations_atelier());
        (etat(&app), base)
    }

    async fn dire(state: &AppState, msg: Value) -> Value {
        let recu = route_ws(state, &msg.to_string()).await;
        serde_json::from_str(&recu[0]).unwrap()
    }

    #[tokio::test]
    async fn la_bibliotheque_ne_se_renvoie_que_si_elle_a_change() {
        let dir = tempfile::tempdir().unwrap();
        let (s, _base) = atelier(dir.path());
        let r = dire(&s, json!({"type": "zoteroLibrary", "requestId": "r1"})).await;
        assert_eq!((&r["type"], &r["requestId"]), (&json!("zoteroLibrary"), &json!("r1")));
        let item = r["items"].as_array().unwrap().iter().find(|i| i["key"] == "REGEL022" && i["library"] == 1).unwrap();
        assert_eq!(item["authors"], json!(["Solberg", "Nakamura"]));
        let revision = r["revision"].as_str().unwrap();
        let meme = dire(&s, json!({"type": "zoteroLibrary", "requestId": 7, "known": revision})).await;
        assert_eq!(meme, json!({"type": "zoteroLibrary", "requestId": 7, "revision": revision, "unchanged": true}));

        let m = dire(&s, json!({"type": "zoteroMark", "requestId": "m", "keys": ["REGEL022", "ALBEDO19"], "fav": true, "read": true})).await;
        assert_eq!(m["ok"], true);
        assert_ne!(m["revision"], json!(revision));
        let r = dire(&s, json!({"type": "zoteroLibrary", "requestId": "r2", "known": revision})).await;
        assert_eq!(r["revision"], m["revision"], "la réponse à une marque dit la révision de la suivante");
        let items = r["items"].as_array().unwrap();
        assert!(items.iter().filter(|i| i["key"] == "ALBEDO19").all(|i| i["fav"] == true && i["read"] == true));

        let f = dire(&s, json!({"type": "zoteroFollow", "requestId": "f", "collection": "1/COLFIRN1", "on": true})).await;
        assert_eq!(f["ok"], true);
        let r = dire(&s, json!({"type": "zoteroLibrary", "requestId": "r3"})).await;
        let suivies: Vec<_> = r["collections"].as_array().unwrap().iter().filter(|c| c["followed"] == true).map(|c| &c["key"]).collect();
        assert_eq!(suivies, ["COLFIRN1"]);
    }

    #[tokio::test]
    async fn un_article_se_detaille_et_un_inconnu_se_dit() {
        let dir = tempfile::tempdir().unwrap();
        let (s, _base) = atelier(dir.path());
        let a = dire(&s, json!({"type": "zoteroArticle", "requestId": "a", "key": "REGEL022", "library": 1})).await;
        assert_eq!((&a["key"], &a["library"], &a["volume"]), (&json!("REGEL022"), &json!(1), &json!("68")));
        assert_eq!(a["creators"][0], json!({"role": "author", "first": "Ingrid", "last": "Solberg"}));
        assert!(a["annotations"].as_array().unwrap().iter().any(|n| n["from"] == "atelier"));
        assert!(a["annotations"].as_array().unwrap().iter().any(|n| n["from"] == "zotero"));
        let absent = dire(&s, json!({"type": "zoteroArticle", "requestId": "b", "key": "INCONNUE", "library": 1})).await;
        assert_eq!(absent, json!({"type": "zoteroArticle", "requestId": "b", "key": "INCONNUE", "library": 1, "error": "article-introuvable"}));
    }

    #[tokio::test]
    async fn la_recherche_rend_les_annotations_le_texte_et_l_avancement() {
        let dir = tempfile::tempdir().unwrap();
        let (s, _base) = atelier(dir.path());
        let q = json!({"type": "zoteroFind", "requestId": 3, "q": "refreezing retained"});
        let avant = dire(&s, q.clone()).await;
        assert_eq!((&avant["requestId"], &avant["q"], &avant["text"]), (&json!(3), &json!("refreezing retained"), &json!([])));
        assert_eq!(avant["index"]["done"], 0, "pas encore d'index : il se dit, les annotations répondent");
        assert_eq!(avant["annotationsTotal"], 1);

        atelier_zotero::index::mettre_a_jour(&Biblio::reglee(s.app_dir()), || true).unwrap();
        let r = dire(&s, q).await;
        assert_eq!(r["index"]["done"], r["index"]["total"]);
        assert_eq!((&r["textTotal"], &r["text"][0]["pdf"]), (&json!(1), &json!("PDFREGEL")));
        assert_eq!(r["text"][0]["id"], r["annotations"][0]["id"]);
        assert!(r["text"][0]["parts"].as_array().unwrap().contains(&json!(["refreezing retained", true])), "{r}");
        assert!((8..=14).contains(&r["text"][0]["quote"].as_str().unwrap().split(' ').count()));
        let touche = &r["annotations"][0]["hits"][0];
        assert_eq!((&touche["from"], &touche["pdf"], &touche["page"]), (&json!("zotero"), &json!("PDFREGEL"), &json!(3)));
        for q in ["", "\"", "NEAR(", "* OR -"] {
            let r = dire(&s, json!({"type": "zoteroFind", "requestId": "v", "q": q})).await;
            assert!(r["text"].is_array() && r.get("error").is_none(), "{q} : {r}");
        }
    }

    #[tokio::test]
    async fn une_reponse_du_chat_retrouve_les_articles_qu_elle_nomme() {
        let dir = tempfile::tempdir().unwrap();
        let (s, _base) = atelier(dir.path());
        let r = dire(&s, json!({"type": "zoteroCites", "refs": ["Solberg et Nakamura (2022)", "ALBEDO19", "Personne (2022)", 7]})).await;
        let regel = json!({
            "key": "REGEL022", "title": "Refreezing of meltwater in a cold firn pack", "authors": ["Solberg", "Nakamura"],
            "year": "2022", "source": "Journal of Invented Glaciology",
        });
        assert_eq!((&r["type"], &r["cites"]["Solberg et Nakamura (2022)"]), (&json!("zoteroCites"), &regel));
        assert_eq!((&r["cites"]["ALBEDO19"]["key"], &r["cites"]["Personne (2022)"]), (&json!("ALBEDO19"), &Value::Null));
        assert_eq!(r["cites"].as_object().unwrap().len(), 3);
        assert_eq!(dire(&s, json!({"type": "zoteroCites", "requestId": "c"})).await, json!({"type": "zoteroCites", "requestId": "c", "cites": {}}));
    }

    #[tokio::test]
    async fn sans_zotero_la_bibliotheque_le_dit_au_lieu_d_etre_vide() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("app");
        std::fs::create_dir_all(&app).unwrap();
        std::fs::write(app.join("integrations.json"), json!({"version": 1, "zoteroDir": dir.path().join("rien")}).to_string()).unwrap();
        let s = etat(&app);
        let r = dire(&s, json!({"type": "zoteroLibrary", "requestId": "r"})).await;
        assert_eq!(r["error"], "zotero-introuvable");
        assert!(r.get("items").is_none());
        let r = dire(&s, json!({"type": "zoteroFind", "requestId": "q", "q": "firn"})).await;
        assert_eq!(r["error"], "zotero-introuvable");
        let refus = dire(&s, json!({"type": "zoteroMark", "requestId": "m", "keys": ["../../x"], "fav": true})).await;
        assert_eq!((&refus["ok"], &refus["error"]), (&json!(false), &json!("rien-a-marquer")));
        let refus = dire(&s, json!({"type": "zoteroFollow", "requestId": "f", "collection": "1/../x", "on": true})).await;
        assert_eq!(refus["ok"], false);
    }

    /// Un fichier d'étoiles illisible n'est jamais réécrit.
    #[tokio::test]
    async fn des_etoiles_illisibles_restent_sur_le_disque() {
        let dir = tempfile::tempdir().unwrap();
        let (s, _base) = atelier(dir.path());
        let chemin = dir.path().join("app/zotero-favs.json");
        for (cas, abime) in atelier_store::durable::UNREADABLE_LIST_SAMPLES {
            std::fs::write(&chemin, abime).unwrap();
            for msg in [json!({"type": "zoteroFav", "key": "REGEL022", "fav": true}), json!({"type": "zoteroMark", "requestId": 1, "keys": ["REGEL022"], "fav": true})] {
                let r = dire(&s, msg).await;
                assert_eq!(r["ok"], false, "{cas}");
            }
            assert_eq!(std::fs::read(&chemin).unwrap(), abime.as_bytes(), "{cas}");
            assert_eq!(atelier_store::durable::corrupt_copies_of(&chemin, abime.as_bytes()), 1, "{cas} : une seule copie de côté");
        }
    }

    #[tokio::test]
    async fn les_anciens_messages_gardent_leur_forme() {
        let dir = tempfile::tempdir().unwrap();
        let (s, base) = atelier(dir.path());
        base.executer("BEGIN");
        for i in 0..450 {
            base.notice("journalArticle", &format!("LOT{i:05}"), &[("title", "Lot")]);
        }
        base.executer("COMMIT");
        assert_eq!(dire(&s, json!({"type": "zoteroFav", "key": "REGEL022", "fav": true})).await, json!({"type": "zoteroFav", "key": "REGEL022", "fav": true, "ok": true}));
        // Plus de 400 notices plus récentes : le favori reste trouvé.
        let r = dire(&s, json!({"type": "zoteroSearch", "q": "", "fav": true, "requestId": "s"})).await;
        assert_eq!((&r["type"], &r["requestId"]), (&json!("zoteroItems"), &json!("s")));
        assert!(!r["items"].as_array().unwrap().is_empty());
        let r = dire(&s, json!({"type": "zoteroSearch", "query": "cold firn"})).await;
        let item = &r["items"][0];
        assert_eq!((&item["creators"], &item["pdfKey"], &item["hasPdf"]), (&json!("Solberg, Nakamura"), &json!("PDFREGEL"), &json!(true)));
        let c = dire(&s, json!({"type": "zoteroCollections"})).await;
        assert_eq!(c["collections"][0], json!({"id": 2, "name": "Firn", "parent": 1}));
        assert_eq!(dire(&s, json!({"type": "zoteroSearch", "q": "", "collection": "1"})).await["items"].as_array().unwrap().len(), 1);
    }
}
