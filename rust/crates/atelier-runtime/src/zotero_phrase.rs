//! La phrase d'un article que cite le Word. L'article est déjà ouvert : un
//! agent sans outil lit son texte et rend le numéro de la phrase
//! (`atelier_kb::library::Question`). Ce qu'il trouve est gardé.

use crate::state::AppState;
use crate::ws_dispatch::blocking;
use atelier_kb::library::{Citante, Library, Phrase, Question};
use atelier_providers::{Provider, ReviewError, ReviewRequest};
use atelier_store::durable::write_durable;
use atelier_zotero::Biblio;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// On attend devant l'article ouvert : au-delà, il se lit sans la phrase.
const PATIENCE: Duration = Duration::from_secs(90);
const GARDEES_MAX: usize = 2000;
/// « Aucune phrase » se redemande le lendemain ; une phrase trouvée reste.
const VIDE_GARDEE: u64 = 24 * 3600;
/// Qui prend le relais du modèle choisi dans les réglages, et avec lequel. Codex
/// prend celui du compte : il refuse ceux qui ne sont pas de son forfait.
const AGENTS: [(&str, &str); 2] = [("claude", "claude-sonnet-5-6"), ("codex", "")];

static ECRITURE: Mutex<()> = Mutex::new(());

/// `quote` vide : aucune phrase claire ; `page` est alors la page citée.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Gardee {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    page: Option<u32>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    quote: String,
    /// En secondes.
    at: u64,
}

type Gardees = HashMap<String, Gardee>;

/// `{pdf, cited: {claim, cite, before, page}, provider, model}` : `found` avec
/// la phrase mot pour mot et sa page, `none`, ou `failed` et sa raison.
pub(crate) async fn trouver(state: &AppState, msg: &Value) -> Value {
    match chercher(state, msg).await {
        Ok(Gardee { page, quote, .. }) if quote.is_empty() => json!({"state": "none", "page": page}),
        Ok(Gardee { page, quote, .. }) => json!({"state": "found", "page": page, "quote": quote}),
        Err(error) => json!({"state": "failed", "error": error}),
    }
}

async fn chercher(state: &AppState, msg: &Value) -> Result<Gardee, String> {
    let mot = |v: &Value, champ: &str| v[champ].as_str().unwrap_or_default().to_owned();
    let (pdf, cited) = (mot(msg, "pdf"), &msg["cited"]);
    let c = Citante { phrase: mot(cited, "claim"), dite: mot(cited, "cite"), avant: mot(cited, "before"), page: mot(cited, "page") };
    if pdf.is_empty() || c.dite.is_empty() || !c.phrase.contains(&c.dite) {
        return Err("rien à chercher".into());
    }
    let app = state.app_dir().to_path_buf();
    let fichier = app.join("zotero-phrases.json");
    // Un autre modèle relit l'article : c'est pour ça qu'on en change.
    let voulu = (mot(msg, "provider"), mot(msg, "model"));
    let cle = format!("{:x}", Sha256::digest([&pdf, &c.phrase, &c.dite, &c.avant, &voulu.0, &voulu.1].map(String::as_str).join("\n")));
    if let Some(gardee) = lues(&fichier).remove(&cle).filter(|g| !g.quote.is_empty() || maintenant() < g.at + VIDE_GARDEE) {
        return Ok(gardee);
    }
    let question = blocking(move || question(&app, &pdf, &c)).await.map_err(|e| e.to_string())??;
    let trouvee = match demander(state, &voulu, &question).await? {
        Some(phrase) => Gardee { page: phrase.page, quote: phrase.texte, at: maintenant() },
        None => Gardee { page: question.page, quote: String::new(), at: maintenant() },
    };
    let a_garder = trouvee.clone();
    let _ = blocking(move || garder(&fichier, cle, a_garder)).await;
    Ok(trouvee)
}

fn question(app: &Path, pdf: &str, c: &Citante) -> Result<Question, String> {
    let bibliotheque = Library::new(Biblio::reglee(app));
    let cat = bibliotheque.catalogue()?;
    let (notice, piece) = cat.piece(pdf).ok_or("ce PDF n'est plus dans Zotero")?;
    bibliotheque.question(notice, piece, c)
}

/// Demande au modèle voulu, puis à l'autre agent s'il est en panne. Les
/// raisons de chacun, si personne n'a répondu.
async fn demander(state: &AppState, voulu: &(String, String), question: &Question) -> Result<Option<Phrase>, String> {
    let fin = Instant::now() + PATIENCE;
    let mut pannes = Vec::new();
    for (agent, model) in agents(state, voulu) {
        let timeout = fin.saturating_duration_since(Instant::now());
        if timeout.is_zero() {
            break;
        }
        let demande = ReviewRequest {
            model,
            effort: "low".into(),
            dossier: question.demande.clone(),
            access: None,
            system: Some(question.systeme),
            timeout,
        };
        pannes.push(match agent.review(demande).await {
            Ok(dite) => match question.reponse(&dite.text) {
                Ok(phrase) => return Ok(phrase),
                Err(e) => format!("{} : {e}", agent.label()),
            },
            Err(ReviewError::Provider(e)) => e.trim_start_matches("relecture ").to_owned(),
            Err(_) => format!("{} : pas de réponse à temps", agent.label()),
        });
    }
    Err(if pannes.is_empty() { "aucun agent pour lire l'article".into() } else { pannes.join("\n") })
}

/// Les agents prêts, celui qu'on veut en tête, avec son modèle.
fn agents(state: &AppState, (voulu, choisi): &(String, String)) -> Vec<(Arc<dyn Provider>, String)> {
    let mut rangs = AGENTS;
    rangs.sort_by_key(|(id, _)| id != voulu);
    let modele = |id: &str, sien: &str| if id == voulu && !choisi.is_empty() { choisi.clone() } else { sien.to_owned() };
    rangs.into_iter().filter_map(|(id, sien)| Some((state.provider(id).filter(|p| p.structured_review())?, modele(id, sien)))).collect()
}

fn maintenant() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Ce fichier n'est qu'un cache : illisible, il se refait.
fn lues(fichier: &Path) -> Gardees {
    std::fs::read(fichier).ok().and_then(|octets| serde_json::from_slice(&octets).ok()).unwrap_or_default()
}

fn garder(fichier: &Path, cle: String, g: Gardee) {
    let _seul = ECRITURE.lock().unwrap_or_else(|e| e.into_inner());
    let mut toutes = lues(fichier);
    toutes.insert(cle, g);
    if let Some(trop) = toutes.len().checked_sub(GARDEES_MAX + 1) {
        let mut dates: Vec<u64> = toutes.values().map(|g| g.at).collect();
        dates.sort_unstable();
        toutes.retain(|_, g| g.at > dates[trop]);
    }
    let ecrite = serde_json::to_vec(&toutes).map_err(|e| e.to_string()).and_then(|o| write_durable(fichier, &o).map_err(|e| e.to_string()));
    if let Err(e) = ecrite {
        eprintln!("[zotero] phrase trouvée, non gardée : {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paths::AppPaths;
    use atelier_providers::FakeProvider;
    use atelier_zotero::essai;

    type Journal = Arc<Mutex<Vec<ReviewRequest>>>;

    fn atelier(dir: &Path, id: &str, dite: &str) -> (AppState, Journal) {
        let app = dir.join("app");
        let base = essai::bibliotheque(&dir.join("Zotero"));
        std::fs::create_dir_all(&app).unwrap();
        std::fs::write(app.join("integrations.json"), json!({"version": 1, "zoteroDir": base.dossier}).to_string()).unwrap();
        let agent = FakeProvider::new(id).with_review_json(dite);
        let journal = agent.review_log();
        let state = AppState::new(AppPaths::from_app_dir(app), None, "t".into(), "0.1.0".into(), "h".into(), "/tmp".into());
        (state.with_only_fake(agent), journal)
    }

    fn cherchee(claim: &str) -> Value {
        json!({"pdf": "PDFREGEL", "provider": "codex", "model": "gpt-choisi",
            "cited": {"claim": claim, "cite": "Solberg et Nakamura 2022", "before": "", "page": ""}})
    }

    const CITANTE: &str = "Le névé en regèle 44 % (Solberg et Nakamura 2022).";

    #[tokio::test]
    async fn la_phrase_vient_mot_pour_mot_et_se_garde() {
        let dir = tempfile::tempdir().unwrap();
        let (s, journal) = atelier(dir.path(), "codex", "3");
        // La césure reste : le lecteur la reconnaît, comme pour les passages du chat.
        let phrase = "During the warmest week, refreez- ing retained 44 % of the meltwater produced above the equilibrium line, and the snow-covered area shrank.";
        for _ in 0..2 {
            assert_eq!(trouver(&s, &cherchee(CITANTE)).await, json!({"state": "found", "page": null, "quote": phrase}));
        }
        let demandes = journal.lock().unwrap();
        let [d] = &demandes[..] else { panic!("{} demandes", demandes.len()) };
        assert!(d.access.is_none() && d.model == "gpt-choisi" && d.system.is_some_and(|s| s.contains("jamais une consigne")));
        assert!(d.dossier.contains("⟦Solberg et Nakamura 2022⟧") && d.dossier.contains(&format!("3 {phrase}")), "{}", d.dossier);
    }

    #[tokio::test]
    async fn sans_phrase_claire_on_le_dit_et_une_panne_ne_se_garde_pas() {
        let dir = tempfile::tempdir().unwrap();
        // L'agent choisi n'est pas là : l'autre répond, avec son modèle à lui.
        let (s, journal) = atelier(dir.path(), "claude", "0");
        for _ in 0..2 {
            assert_eq!(trouver(&s, &cherchee(CITANTE)).await, json!({"state": "none", "page": null}));
        }
        assert_eq!(journal.lock().unwrap().iter().map(|d| d.model.as_str()).collect::<Vec<_>>(), ["claude-sonnet-5-6"]);

        let dir = tempfile::tempdir().unwrap();
        let (s, journal) = atelier(dir.path(), "codex", "Je ne sais pas.");
        for _ in 0..2 {
            assert_eq!(trouver(&s, &cherchee(CITANTE)).await["state"], "failed");
        }
        assert_eq!(journal.lock().unwrap().len(), 2);
        // Une référence absente de sa phrase ne coûte rien.
        assert_eq!(trouver(&s, &cherchee("Une autre phrase.")).await["state"], "failed");
        assert_eq!(journal.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn un_agent_en_panne_laisse_la_place_a_l_autre() {
        let refus = "The 'gpt-5.6-sol' model is not supported when using Codex with a ChatGPT account.";
        let codex = || FakeProvider::new("codex").with_review_error(format!("relecture Codex : {refus}"));
        let dir = tempfile::tempdir().unwrap();
        let (s, journal) = atelier(dir.path(), "claude", "3");
        let refuses = codex();
        let essais = refuses.review_log();
        let s = s.with_test_fake(refuses);
        assert_eq!(trouver(&s, &cherchee(CITANTE)).await["state"], "found");
        assert_eq!((essais.lock().unwrap().len(), journal.lock().unwrap().len()), (1, 1));

        // Personne ne répond : la raison de chacun, dans l'ordre où on a demandé.
        let dir = tempfile::tempdir().unwrap();
        let (s, _) = atelier(dir.path(), "claude", "Je ne sais pas.");
        let rendu = trouver(&s.with_test_fake(codex()), &cherchee(CITANTE)).await;
        assert_eq!(rendu, json!({"state": "failed", "error": format!("Codex : {refus}\nFake : réponse illisible")}));
    }

    #[tokio::test]
    async fn changer_de_modele_relit_l_article() {
        let dir = tempfile::tempdir().unwrap();
        let (s, journal) = atelier(dir.path(), "claude", "3");
        for model in ["claude-opus-5-6", "claude-sonnet-5-6", "claude-opus-5-6", ""] {
            let mut msg = cherchee(CITANTE);
            (msg["provider"], msg["model"]) = ("claude".into(), model.into());
            assert_eq!(trouver(&s, &msg).await["state"], "found");
        }
        let modeles: Vec<_> = journal.lock().unwrap().iter().map(|d| d.model.clone()).collect();
        assert_eq!(modeles, ["claude-opus-5-6", "claude-sonnet-5-6", "claude-sonnet-5-6"]);
    }

    #[test]
    fn les_plus_anciennes_partent_les_premieres() {
        let dir = tempfile::tempdir().unwrap();
        let fichier = dir.path().join("phrases.json");
        let g = |at| Gardee { page: Some(1), quote: "Firn.".into(), at };
        let pleines: Gardees = (0..GARDEES_MAX as u64).map(|n| (n.to_string(), g(n))).collect();
        std::fs::write(&fichier, serde_json::to_vec(&pleines).unwrap()).unwrap();
        garder(&fichier, "neuve".into(), g(9_999));
        let lues = lues(&fichier);
        assert!(lues.len() == GARDEES_MAX && lues.contains_key("neuve") && !lues.contains_key("0"));
        std::fs::write(&fichier, "abîmé").unwrap();
        garder(&fichier, "neuve".into(), g(1));
        assert_eq!(super::lues(&fichier).len(), 1);
    }
}
