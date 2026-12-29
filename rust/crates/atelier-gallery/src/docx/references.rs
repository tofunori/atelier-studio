//! Les références d'un paragraphe et l'article de Zotero que chacune
//! désigne : la fiche au survol, et de quoi aller à la phrase citée. Seulement
//! des lectures, du document comme de Zotero.

use super::{docx_path, existing, json_error, lock_session};
use crate::{AppState, request_allowed, zotero::biblio};
use atelier_cite::tex::{byte, utf16};
use atelier_docx::{Docx, cite::{self, CiteItem}, model::DocModel};
use atelier_zotero::tapees::{self, Designe, Liste, Tapee};
use atelier_zotero::{Biblio, Catalogue, Erreur, Notice, champs, citees::Citees, reference, retrouver::{cle_de_citation, par_cle}};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use std::{
    cell::OnceCell,
    collections::VecDeque,
    ops::Range,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
};

/// Un paragraphe, même très long ; pas un document.
const TEXTE_MAX: usize = 60_000;
/// Ce qui précède la phrase et l'éclaire (« Cette valeur… »).
const AVANT_MAX: usize = 400;

#[derive(Deserialize)]
pub struct Demande {
    path: String,
    /// Le paragraphe tel que la page le montre ; les places rendues y
    /// renvoient, en unités UTF-16.
    text: String,
    /// Ses citations de Zotero.
    #[serde(default)]
    live: Vec<Vive>,
}

#[derive(Deserialize)]
struct Vive {
    start: usize,
    end: usize,
    cite: String,
}

#[derive(Debug, Serialize, PartialEq)]
struct Trouvee {
    start: usize,
    end: usize,
    /// La page citée, celle de la revue.
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<String>,
    /// La phrase où elle est, et ce qui la précède dans le paragraphe.
    claim: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    before: String,
    /// L'entrée de la liste de références, quand le document en a une.
    #[serde(skip_serializing_if = "String::is_empty")]
    entry: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    doi: String,
    item: Option<Fiche>,
}

#[derive(Debug, Serialize, PartialEq)]
struct Fiche {
    #[serde(rename = "ref")]
    cle: String,
    title: String,
    authors: Vec<String>,
    source: String,
    year: String,
    pdf: bool,
}

/// `POST /docx/references` — `{path, text, live}`.
pub async fn lire(State(state): State<AppState>, headers: HeaderMap, Json(d): Json<Demande>) -> Response {
    if !request_allowed(&headers, &state) {
        return json_error(StatusCode::FORBIDDEN, "cross-origin blocked");
    }
    let path = match docx_path(&state, &d.path) {
        Ok(p) => p,
        Err(r) => return r,
    };
    if d.text.len() > TEXTE_MAX {
        return json_error(StatusCode::BAD_REQUEST, "invalid-paragraph");
    }
    let job = move || -> Result<Vec<Trouvee>, String> {
        let (liste, vives) = du_document(&path, &d).map_err(|e| e.0)?;
        let biblio = biblio();
        let cat = match biblio.catalogue() {
            // Sans Zotero, la fiche dit encore l'ouvrage et son DOI.
            Err(Erreur::Introuvable) => None,
            lu => Some(lu.map_err(|e| e.to_string())?),
        };
        Ok(Lecture::new(&liste, &vives, cat.as_deref().map(|cat| (&biblio, cat))).lire(&d.text))
    };
    match tokio::task::spawn_blocking(job).await {
        Ok(Ok(references)) => Json(serde_json::json!({"references": references})).into_response(),
        Ok(Err(e)) => json_error(StatusCode::UNPROCESSABLE_ENTITY, e),
        Err(e) => json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
    }
}

/// Une citation de Zotero et ses ouvrages ; sa place est en octets.
struct Citation {
    ou: Range<usize>,
    ouvrages: Vec<CiteItem>,
    liste: Liste,
}

impl Citation {
    fn new(ou: Range<usize>, ouvrages: Vec<CiteItem>) -> Self {
        let entrees: Vec<String> = ouvrages.iter().map(entree).collect();
        Self { ou, liste: Liste::d_une_citation(entrees.iter().map(String::as_str)), ouvrages }
    }
}

fn entree(it: &CiteItem) -> String {
    it.data.as_ref().map(|data| cite::reference(data, "fr-CA")).unwrap_or_default()
}

/// La liste de références de quelques documents, à cette révision.
type Listes = VecDeque<(PathBuf, String, Arc<Liste>)>;
static LISTES: LazyLock<Mutex<Listes>> = LazyLock::new(Default::default);
const LISTES_MAX: usize = 4;

fn du_document(path: &Path, d: &Demande) -> atelier_docx::Result<(Arc<Liste>, Vec<Citation>)> {
    if let Some(s) = existing(path) {
        let mut g = lock_session(&s);
        let revision = g.revision().to_owned();
        let liste = tenue(path, &revision).unwrap_or_else(|| tenir(path, revision, g.model()));
        return Ok((liste, citations(g.docx_mut(), d)?));
    }
    let revision = std::fs::metadata(path).map(|m| format!("{:?} {}", m.modified().ok(), m.len())).unwrap_or_default();
    match tenue(path, &revision) {
        Some(liste) if d.live.is_empty() => Ok((liste, Vec::new())),
        deja => {
            let mut docx = atelier_docx::open_settled(path)?;
            let liste = match deja {
                Some(liste) => liste,
                None => tenir(path, revision, &docx.model()?),
            };
            Ok((liste, citations(&mut docx, d)?))
        }
    }
}

fn tenue(path: &Path, revision: &str) -> Option<Arc<Liste>> {
    let listes = LISTES.lock().unwrap_or_else(|e| e.into_inner());
    listes.iter().find(|(p, r, _)| p == path && r == revision).map(|(.., liste)| liste.clone())
}

fn tenir(path: &Path, revision: String, model: &DocModel) -> Arc<Liste> {
    let liste = Arc::new(Liste::du_document(model.paragraphs.iter().map(|p| (p.text.as_str(), p.heading))));
    let mut listes = LISTES.lock().unwrap_or_else(|e| e.into_inner());
    listes.retain(|(p, ..)| p != path);
    listes.push_front((path.to_path_buf(), revision, liste.clone()));
    listes.truncate(LISTES_MAX);
    liste
}

fn citations(docx: &mut Docx, d: &Demande) -> atelier_docx::Result<Vec<Citation>> {
    if d.live.is_empty() {
        return Ok(Vec::new());
    }
    let cites = cite::cited(docx)?;
    let ouvrages = |id: &str| cites.iter().filter(|(c, _)| c == id).map(|(_, it)| it.clone()).collect::<Vec<_>>();
    let ou = |v: &Vive| Some(byte(&d.text, v.start)?..byte(&d.text, v.end)?);
    Ok(d.live.iter().filter_map(|v| Some(Citation::new(ou(v)?, ouvrages(&v.cite)))).collect())
}

/// L'ouvrage qu'une référence désigne.
struct Ouvrage<'l> {
    entree: String,
    doi: String,
    article: Option<Article<'l>>,
}

/// Ce qui dit déjà quel article c'est dans Zotero.
enum Article<'l> {
    Notice(&'l Notice),
    Adresse(&'l str),
}

impl<'l> Ouvrage<'l> {
    fn vif(it: &'l CiteItem) -> Self {
        let doi = it.data.as_ref().and_then(|d| d["DOI"].as_str()).unwrap_or_default().to_owned();
        Self { entree: entree(it), doi, article: it.uri.as_deref().map(Article::Adresse) }
    }
}

struct Lecture<'l> {
    liste: &'l Liste,
    vives: &'l [Citation],
    zotero: Option<(&'l Biblio, &'l Catalogue)>,
    /// La bibliothèque rangée par noms, dressée si l'on en a besoin.
    citees: OnceCell<Citees<'l>>,
}

impl<'l> Lecture<'l> {
    fn new(liste: &'l Liste, vives: &'l [Citation], zotero: Option<(&'l Biblio, &'l Catalogue)>) -> Self {
        Self { liste, vives, zotero, citees: OnceCell::new() }
    }

    fn lire(&self, texte: &str) -> Vec<Trouvee> {
        if self.liste.contient(texte) {
            return Vec::new();
        }
        let suite = tapees::lire(texte);
        let mut lues: Vec<_> = (0..suite.len()).filter_map(|k| self.tapee(texte, &suite, k)).collect();
        // « [12] » ne nomme personne : la citation entière est son ouvrage.
        for v in self.vives {
            if let [seul] = v.ouvrages.as_slice()
                && !lues.iter().any(|(ou, ..)| ou.start < v.ou.end && v.ou.start < ou.end)
            {
                lues.push((v.ou.clone(), seul.locator.clone(), Ouvrage::vif(seul)));
            }
        }
        lues.sort_by_key(|(ou, ..)| ou.start);
        lues.into_iter().map(|(ou, page, ouvrage)| self.trouvee(texte, ou, page, ouvrage)).collect()
    }

    fn tapee(&self, texte: &str, suite: &[Tapee], k: usize) -> Option<(Range<usize>, Option<String>, Ouvrage<'l>)> {
        let page = suite[k].page.map(str::to_owned);
        let ici = suite[k].ou();
        if let Some(v) = self.vives.iter().find(|v| v.ou.start < ici.end && ici.start < v.ou.end)
            && let Designe::Entree(e, ou) = v.liste.trouver(texte, suite, k)
        {
            let it = &v.ouvrages[e.rang];
            return Some((ou, page.or_else(|| it.locator.clone()), Ouvrage::vif(it)));
        }
        match self.liste.trouver(texte, suite, k) {
            Designe::Entree(e, ou) => Some((ou, page, Ouvrage { entree: e.texte.clone(), doi: e.doi.clone(), article: None })),
            Designe::Doute => None,
            // Pas dans la liste, ou pas de liste : ces noms et cette année,
            // s'ils ne désignent qu'un article de Zotero.
            Designe::Absente => {
                let (biblio, cat) = self.zotero?;
                let citees = self.citees.get_or_init(|| Citees::new(biblio, cat));
                let (n, ou) = suite[k].dites(texte).into_iter().find_map(|(dite, ou)| Some((citees.notice(&dite)?, ou)))?;
                Some((ou, page, Ouvrage { entree: String::new(), doi: n.doi.clone(), article: Some(Article::Notice(n)) }))
            }
        }
    }

    fn trouvee(&self, texte: &str, ou: Range<usize>, page: Option<String>, ouvrage: Ouvrage) -> Trouvee {
        let article = self.zotero.and_then(|(biblio, cat)| {
            let notice = match &ouvrage.article {
                Some(Article::Notice(n)) => Some(*n),
                Some(Article::Adresse(uri)) => par_cle(cat, uri).map(|c| c.notice),
                None => None,
            };
            let n = notice.or_else(|| reference::citee(cat, &ouvrage.entree, &ouvrage.doi))?;
            Some((fiche(biblio, cat, n), &n.doi))
        });
        // L'entrée n'a pas toujours de DOI ; l'article de Zotero, souvent.
        let doi = match &article {
            Some((_, doi)) if ouvrage.doi.is_empty() => doi.to_string(),
            _ => ouvrage.doi,
        };
        let phrase = tapees::phrase(texte, ou.start);
        let avant = texte[..phrase.start].trim();
        let coupe = avant.char_indices().rev().take(AVANT_MAX).last().map_or(0, |(i, _)| i);
        Trouvee {
            start: utf16(texte, ou.start),
            end: utf16(texte, ou.end),
            page,
            claim: texte[phrase].trim().to_owned(),
            before: avant[coupe..].to_owned(),
            entry: ouvrage.entree,
            doi,
            item: article.map(|(fiche, _)| fiche),
        }
    }
}

fn fiche(biblio: &Biblio, cat: &Catalogue, n: &Notice) -> Fiche {
    Fiche {
        cle: cle_de_citation(cat, n),
        title: champs::sans_balises(n.titre()).into_owned(),
        authors: n.auteurs.clone(),
        source: n.source().to_owned(),
        year: n.annee.clone(),
        pdf: n.pdfs().any(|p| biblio.ouvrable(p)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use atelier_zotero::essai;
    use serde_json::{Value, json};

    const LISTE: [&str; 3] = [
        "Solberg, Ingrid, et Haruka Nakamura. 2022. « Refreezing of meltwater in a cold firn pack ». Journal of Invented Glaciology 68 (4): 101‑118. https://doi.org/10.5555/regel.2022.",
        "Nakamura, Kenji, Chidi Okafor, et Élise Moreau. 2019. « Albedo of bare ice under dust ». Invented Cryosphere Letters.",
        "Roy, Camille. 2021. « Un article absent de la bibliothèque ». Revue d’exemple 3: 1‑9. https://doi.org/10.5555/absent.",
    ];

    fn liste() -> Liste {
        Liste::du_document([("Références", Some(1))].into_iter().chain(LISTE.map(|e| (e, None))))
    }

    fn lire(texte: &str, liste: &Liste, vives: &[Citation]) -> Vec<Value> {
        let dir = tempfile::tempdir().unwrap();
        let base = essai::bibliotheque(&dir.path().join("Zotero"));
        let biblio = Biblio::new(&base.dossier, &dir.path().join("app"));
        let cat = biblio.catalogue().unwrap();
        Lecture::new(liste, vives, Some((&biblio, &cat))).lire(texte).iter().map(|t| serde_json::to_value(t).unwrap()).collect()
    }

    /// Ce que souligne chaque référence, et l'article qu'elle ouvre.
    fn liens(texte: &str, lues: &[Value]) -> Vec<(String, Value)> {
        let unites: Vec<u16> = texte.encode_utf16().collect();
        let place = |t: &Value, quoi: &str| t[quoi].as_u64().unwrap() as usize;
        lues.iter().map(|t| (String::from_utf16(&unites[place(t, "start")..place(t, "end")]).unwrap(), t["item"]["ref"].clone())).collect()
    }

    fn vive(texte: &str, dite: &str, ouvrages: Value) -> Citation {
        let de = texte.find(dite).unwrap();
        Citation::new(de..de + dite.len(), serde_json::from_value(ouvrages).unwrap())
    }

    #[test]
    fn une_reference_tapee_ouvre_l_article_de_la_liste() {
        let texte = "🏔 Le névé garde l’eau de fonte. Selon Solberg et Nakamura (2022, 104), il en garde 44 % (voir aussi Nakamura et al. 2019 ; Roy 2021).";
        let lues = lire(texte, &liste(), &[]);
        assert_eq!(liens(texte, &lues), [
            ("Solberg et Nakamura (2022, 104)".into(), json!("REGEL022")),
            ("Nakamura et al. 2019".into(), json!("ALBEDO19")),
            ("Roy 2021".into(), Value::Null),
        ]);
        assert_eq!(lues[0]["page"], "104");
        assert!(lues[0]["claim"].as_str().unwrap().starts_with("Selon Solberg"), "{}", lues[0]);
        assert_eq!(lues[0]["before"], "🏔 Le névé garde l’eau de fonte.");
        assert_eq!(lues[0]["item"], json!({
            "ref": "REGEL022", "title": "Refreezing of meltwater in a cold firn pack", "authors": ["Solberg", "Nakamura"],
            "source": "Journal of Invented Glaciology", "year": "2022", "pdf": true,
        }));
        // Absent de Zotero : l'entrée et son DOI restent à montrer.
        assert_eq!((&lues[2]["doi"], lues[2]["entry"].as_str().unwrap().contains("Un article absent")), (&json!("10.5555/absent"), true));
    }

    #[test]
    fn sans_liste_les_noms_et_l_annee_suffisent_s_ils_sont_seuls() {
        let texte = "Selon Nakamura et al. (2019), la glace fonce ; Bergeron 2020 le dit aussi, et Tremblay 2020 non.";
        let lues = lire(texte, &Liste::default(), &[]);
        assert_eq!(liens(texte, &lues), [("Nakamura et al. (2019)".into(), json!("ALBEDO19")), ("Bergeron 2020".into(), json!("THESELIE"))]);
        // Un PDF lié, que l'app n'ouvre pas.
        assert_eq!((&lues[0]["item"]["pdf"], &lues[1]["item"]["pdf"]), (&json!(true), &json!(false)));
    }

    #[test]
    fn la_liste_de_references_ne_se_cite_pas_elle_meme() {
        assert!(lire(LISTE[0], &liste(), &[]).is_empty());
    }

    #[test]
    fn une_citation_de_zotero_donne_ses_ouvrages() {
        let notice = |famille: &str, titre: &str| json!({"type": "article-journal", "title": titre, "author": [{"family": famille, "given": "Ada"}], "issued": {"date-parts": [["2019"]]}});
        let albedo = json!({"key": "ALBEDO19", "uri": "http://zotero.org/users/1/items/ALBEDO19", "data": notice("Nakamura", "Albedo of bare ice under dust")});
        let autre = json!({"key": "INCONNUE", "uri": "http://zotero.org/users/1/items/INCONNUE", "locator": "7", "data": notice("Whitfield", "Ailleurs")});
        let texte = "La glace fonce (Nakamura 2019a ; Whitfield 2019).";
        let lues = lire(texte, &Liste::default(), &[vive(texte, "(Nakamura 2019a ; Whitfield 2019)", json!([albedo, autre]))]);
        assert_eq!(liens(texte, &lues), [("Nakamura 2019a".into(), json!("ALBEDO19")), ("Whitfield 2019".into(), Value::Null)]);
        assert_eq!(lues[1]["page"], "7");
        assert!(lues[1]["entry"].as_str().unwrap().contains("Ailleurs"));

        // Un style à numéros ne nomme personne.
        let texte = "La glace fonce [12].";
        let lues = lire(texte, &Liste::default(), &[vive(texte, "[12]", json!([albedo]))]);
        assert_eq!(liens(texte, &lues), [("[12]".into(), json!("ALBEDO19"))]);
        assert!(lire(texte, &Liste::default(), &[vive(texte, "[12]", json!([albedo, autre]))]).is_empty());
    }
}
