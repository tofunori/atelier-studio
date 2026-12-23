//! Le cadenas et les accords d'un chat, contre un CLI d'essai qui juge et
//! demande comme le vrai (`tests/fixtures/fake_claude.py`).

use super::*;
use crate::claude::ClaudeProvider;
use crate::claude_permissions::interaction_spec;
use crate::traits::{Provider, SendResult};
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use tempfile::TempDir;

type Reponse = Pin<Box<dyn Future<Output = Option<Value>> + Send>>;

/// Ce qui se dit et se demande pendant une réponse, dans l'ordre.
type Recit = Arc<Mutex<Vec<Value>>>;

struct Chat {
    dossier: TempDir,
    provider: Arc<ClaudeProvider>,
    recit: Recit,
}

impl Chat {
    fn nouveau(variante: &str) -> Self {
        let dossier = tempfile::tempdir().unwrap();
        std::fs::create_dir(dossier.path().join("projet")).unwrap();
        std::fs::write(dossier.path().join("mode"), variante).unwrap();
        // Un lien, pas une copie : voir `FakeCodex`.
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake_claude.py");
        std::os::unix::fs::symlink(script, dossier.path().join("claude")).unwrap();
        let provider = ClaudeProvider::with_bin(dossier.path().join("claude")).with_idle(Duration::from_secs(30));
        Self { dossier, provider: Arc::new(provider), recit: Recit::default() }
    }

    fn projet(&self) -> PathBuf {
        self.dossier.path().join("projet").canonicalize().unwrap()
    }

    /// Un fichier du projet.
    fn dedans(&self, nom: &str) -> String {
        self.projet().join(nom).display().to_string()
    }

    /// Une réponse entière. `regle` prépare le message, `repond` répond aux
    /// cartes : le nom de l'outil, puis ce qu'il vise.
    async fn joue(
        &self,
        etapes: Value,
        regle: impl FnOnce(&mut SendRequest),
        repond: impl Fn(String, Arc<ClaudeProvider>) -> Reponse + Send + Sync + 'static,
    ) -> SendResult {
        let (dit, demande) = (Arc::clone(&self.recit), Arc::clone(&self.recit));
        let provider = Arc::clone(&self.provider);
        let mut req = SendRequest {
            thread_id: "chat".into(),
            prompt: etapes.to_string(),
            project_root: self.projet().display().to_string(),
            on_event: Arc::new(move |evenement| verrou(&dit).push(evenement)),
            on_interaction: Some(Arc::new(move |_, params| {
                let carte = interaction_spec(&params);
                let vise = carte["detail"].as_str().unwrap_or("plan").to_string();
                verrou(&demande).push(json!({"kind": "carte", "vise": vise, "carte": carte}));
                repond(vise, Arc::clone(&provider))
            })),
            ..Default::default()
        };
        regle(&mut req);
        tokio::time::timeout(Duration::from_secs(20), self.provider.send(req)).await.expect("la réponse se termine")
    }

    /// Ce que visaient les cartes montrées.
    fn cartes(&self) -> Vec<String> {
        self.du_genre("carte").iter().map(|carte| carte["vise"].as_str().unwrap().to_string()).collect()
    }

    fn modes(&self) -> Vec<String> {
        self.du_genre("permission_mode").iter().map(|ev| ev["mode"].as_str().unwrap().to_string()).collect()
    }

    fn du_genre(&self, kind: &str) -> Vec<Value> {
        verrou(&self.recit).iter().filter(|ev| ev["kind"] == kind).cloned().collect()
    }

    /// Ce que le CLI a reçu.
    fn recu(&self) -> Vec<Value> {
        let lignes = std::fs::read_to_string(self.dossier.path().join("requests")).unwrap_or_default();
        lignes.lines().map(|ligne| serde_json::from_str(ligne).unwrap()).collect()
    }

    /// Ce que le CLI a reçu en réponse à ses demandes.
    fn verdicts(&self) -> Vec<Value> {
        self.recu().iter().filter(|l| l["type"] == "control_response").map(|l| l["response"]["response"].clone()).collect()
    }
}

fn choix(option: &'static str) -> Reponse {
    Box::pin(async move { Some(json!({"optionId": option})) })
}

fn accords(regles: &[&str], dossiers: &[&str]) -> PermissionGrants {
    let liste = |de: &[&str]| de.iter().map(|s| s.to_string()).collect();
    PermissionGrants { rules: liste(regles), directories: liste(dossiers) }
}

/// Un accord donné plus tôt dans le chat vaut dès le premier outil : le CLI le
/// reçoit avant le message.
#[tokio::test]
async fn un_accord_du_chat_vaut_des_le_premier_outil() {
    let chat = Chat::nouveau("normal");
    let etapes = json!([["Read", "/dehors/a"], ["Write", "/ailleurs/b"], ["Read", "/dehors/c"]]);
    let fin = chat
        .joue(etapes, |req| req.permission_grants = accords(&["Read(//dehors/**)"], &["/ailleurs"]), |_, _| choix("deny"))
        .await;
    assert!(fin.ok, "{:?}", fin.error);
    assert_eq!(chat.cartes(), Vec::<String>::new());
    assert_eq!(chat.recu()[0]["request"]["subtype"], "apply_flag_settings");
    assert_eq!(chat.recu()[1]["type"], "user");
}

/// Le CLI oublie une règle « de session » avec son processus, donc à la fin de
/// la réponse. Elle passe au chat, qui la garde.
#[tokio::test]
async fn un_toujours_de_session_passe_au_chat() {
    let chat = Chat::nouveau("normal");
    let dossier = "/dehors/Données (copie)";
    let etapes = json!([["Read", format!("{dossier}/a")], ["Read", format!("{dossier}/b")]]);
    chat.joue(etapes.clone(), |_| {}, |_, _| choix("allow_always")).await;
    assert_eq!(chat.cartes(), [format!("{dossier}/a")]);
    assert_eq!(chat.verdicts()[0].get("updatedPermissions"), None, "{:?}", chat.verdicts());
    let retenu = chat.du_genre("permission_grants");
    assert_eq!(retenu.len(), 1, "{retenu:?}");

    // Le message suivant, avec ce que le chat a retenu.
    let garde: PermissionGrants = serde_json::from_value(retenu[0].clone()).unwrap();
    chat.joue(etapes, move |req| req.permission_grants = garde, |_, _| choix("deny")).await;
    assert_eq!(chat.cartes().len(), 1, "plus rien à demander");
}

/// Une règle du projet reste au CLI, qui l'écrit dans ses réglages ; un ancien
/// CLI garde aussi ses règles de session.
#[tokio::test]
async fn les_autres_regles_restent_au_cli() {
    let chat = Chat::nouveau("normal");
    chat.joue(json!([["Bash", "npm test"], ["Bash", "npm test"]]), |_| {}, |_, _| choix("allow_always")).await;
    assert_eq!(chat.cartes(), ["npm test"]);
    assert_eq!(chat.verdicts()[0]["updatedPermissions"][0]["destination"], "localSettings");
    assert_eq!(chat.du_genre("permission_grants"), Vec::<Value>::new());

    let chat = Chat::nouveau("ancien");
    chat.joue(json!([["Read", "/dehors/a"], ["Read", "/dehors/b"]]), |_| {}, |_, _| choix("allow_always")).await;
    assert_eq!(chat.cartes(), ["/dehors/a"]);
    assert_eq!(chat.verdicts()[0]["updatedPermissions"][0]["type"], "addRules");
    assert_eq!(chat.du_genre("permission_grants")[0]["rules"], json!(["Read(//dehors/**)"]), "le chat le saura quand même");
}

/// Retiré pendant la réponse, un accord redemande aussitôt.
#[tokio::test]
async fn un_accord_retire_redemande_aussitot() {
    let chat = Chat::nouveau("normal");
    let etapes = json!([["Read", "/dehors/a"], ["Bash", "ls"], ["Read", "/dehors/b"]]);
    chat.joue(
        etapes,
        |req| req.permission_grants = accords(&["Read(//dehors/**)"], &[]),
        |vise, provider| {
            Box::pin(async move {
                if vise == "ls" {
                    assert!(provider.set_permission_grants("chat", &PermissionGrants::default()).await);
                }
                Some(json!({"optionId": "allow_once"}))
            })
        },
    )
    .await;
    assert_eq!(chat.cartes(), ["ls", "/dehors/b"]);
}

/// Le cadenas agit sur la réponse en cours, et le chat apprend le mode que le
/// CLI a pris : celui d'une carte compte autant.
#[tokio::test]
async fn le_cadenas_agit_pendant_la_reponse() {
    let chat = Chat::nouveau("normal");
    let etapes = json!([["Write", chat.dedans("a")], ["Write", chat.dedans("b")], ["Bash", "ls"], ["Write", chat.dedans("c")]]);
    chat.joue(
        etapes,
        |req| req.permission_mode = Some("default".into()),
        |vise, provider| {
            Box::pin(async move {
                if vise == "ls" {
                    assert!(provider.set_permission_mode("chat", "default").await);
                    return Some(json!({"optionId": "allow_once"}));
                }
                Some(json!({"optionId": "allow_always"}))
            })
        },
    )
    .await;
    assert_eq!(chat.cartes(), [chat.dedans("a"), "ls".into(), chat.dedans("c")]);
    assert_eq!(chat.modes(), ["acceptEdits", "default", "acceptEdits"]);
    assert!(!chat.provider.set_permission_mode("chat", "auto").await, "la réponse est finie : au prochain message");
}

/// Un processus lancé sans l'accès complet refuse d'y passer : ses outils sont
/// alors permis un à un, ceux d'un connecteur aussi, et ne le sont plus quand
/// on en sort. Un fichier de réglages demande toujours.
#[tokio::test]
async fn l_acces_complet_se_donne_et_se_retire_en_route() {
    let chat = Chat::nouveau("normal");
    let reglages = chat.dedans(".claude/settings.json");
    let etapes = json!([["Bash", "un"], ["Bash", "deux"], ["mcp__mon_serveur__outil", "x"], ["Write", "/dehors/a"], ["Write", reglages], ["Bash", "trois"]]);
    chat.joue(etapes, |_| {}, |vise, provider| {
        Box::pin(async move {
            let mode = match vise.as_str() {
                "un" => Some("bypassPermissions"),
                "trois" => None,
                _ => Some("default"),
            };
            if let Some(mode) = mode {
                assert!(provider.set_permission_mode("chat", mode).await, "{mode}");
            }
            Some(json!({"optionId": "allow_once"}))
        })
    })
    .await;
    assert_eq!(chat.cartes(), ["un".into(), reglages, "trois".into()]);
    assert_eq!(chat.modes(), ["bypassPermissions", "default"]);
    let demandes = chat.recu();
    assert!(!demandes.iter().any(|d| d["request"]["mode"] == "bypassPermissions"), "le CLI le refuserait : {demandes:?}");
}

/// Sans mode Auto, le CLI passe sans un mot au mode qui demande tout. Le chat le
/// dit, et prend le mode le plus proche.
#[tokio::test]
async fn un_modele_sans_mode_auto_le_dit() {
    // Choisi avant le message, puis au cadenas pendant la réponse.
    for (mode, en_route) in [("auto", false), ("default", true)] {
        let chat = Chat::nouveau("sans-auto");
        let etapes = json!([["Bash", "un"], ["Write", chat.dedans("a")]]);
        chat.joue(etapes, |req| req.permission_mode = Some(mode.into()), move |_, provider| {
            Box::pin(async move {
                if en_route {
                    assert!(provider.set_permission_mode("chat", "auto").await);
                }
                // Le changement part d'une tâche à part : il est fait quand le
                // cadenas l'a dit.
                assert!(provider.set_permission_mode("chat", "acceptEdits").await);
                Some(json!({"optionId": "allow_once"}))
            })
        })
        .await;
        let avis = chat.du_genre("tool").into_iter().filter(|ev| ev["name"] == "__notice").count();
        assert_eq!((avis, chat.modes(), chat.cartes()), (1, vec!["acceptEdits".to_string()], vec!["un".to_string()]), "{mode}");
    }
}

/// « Passer en mode Auto », choisi sur une carte : la suite ne demande plus. Un
/// modèle qui ne l'a pas garde son mode, le dit, et ne le propose plus.
#[tokio::test]
async fn une_carte_peut_passer_le_chat_en_mode_auto() {
    for (variante, mode, cartes, modes, avis) in [
        ("normal", "acceptEdits", vec!["un"], vec!["auto"], 0),
        ("sans-auto", "default", vec!["un", "deux"], vec![], 1),
    ] {
        let chat = Chat::nouveau(variante);
        let etapes = json!([["Bash", "un"], ["Bash", "deux"]]);
        let fin = chat.joue(etapes, |req| req.permission_mode = Some(mode.into()), |vise, _| {
            choix(if vise == "un" { "mode_auto" } else { "allow_once" })
        })
        .await;
        assert!(fin.ok, "{:?}", fin.error);
        assert_eq!((chat.cartes(), chat.modes()), (cartes.iter().map(|c| c.to_string()).collect(), modes.iter().map(|m| m.to_string()).collect()));
        assert_eq!(chat.du_genre("tool").iter().filter(|ev| ev["name"] == "__notice").count(), avis, "{variante}");
        assert!(chat.verdicts().iter().all(|verdict| verdict["behavior"] == "allow" && verdict.get("updatedPermissions").is_none()));
        let offerts: Vec<bool> =
            chat.du_genre("carte").iter().map(|carte| carte["carte"]["choices"].to_string().contains("mode_auto")).collect();
        assert_eq!(offerts, [true, false][..offerts.len()], "{variante}");
    }
}

/// Un plan accepté peut reprendre le mode d'avant : la carte le propose en
/// premier, qu'on ait envoyé le message en Plan ou que l'agent y soit entré.
#[tokio::test]
async fn un_plan_accepte_reprend_le_mode_d_avant() {
    for (mode, avant, option, modes) in [
        ("plan", Some("bypassPermissions"), "plan_full", vec!["bypassPermissions"]),
        ("plan", Some("auto"), "plan_auto_mode", vec!["auto"]),
        ("bypassPermissions", None, "plan_full", vec!["plan", "bypassPermissions"]),
    ] {
        let chat = Chat::nouveau("normal");
        let mut etapes = vec![json!(["ExitPlanMode", "# Plan"]), json!(["Bash", "ls"])];
        if mode != "plan" {
            etapes.insert(0, json!(["EnterPlanMode", ""]));
        }
        chat.joue(
            json!(etapes),
            |req| {
                req.permission_mode = Some(mode.into());
                req.mode_before_plan = avant.map(Into::into);
            },
            move |_, _| choix(option),
        )
        .await;
        let cartes = chat.du_genre("carte");
        assert_eq!(cartes.len(), 1, "seul le plan demande : {cartes:?}");
        assert_eq!(cartes[0]["carte"]["choices"][0]["optionId"], option);
        assert_eq!(chat.modes(), modes, "{mode} {avant:?}");
    }
    // Rien à reprendre : les choix habituels, et le mode Auto si le CLI l'offre.
    for (variante, options) in [
        ("normal", vec!["plan_auto", "plan_auto_mode", "plan_manual", "plan_keep"]),
        ("sans-auto", vec!["plan_auto", "plan_manual", "plan_keep"]),
    ] {
        let chat = Chat::nouveau(variante);
        // Un accès complet que la carte n'a pas proposé ne s'obtient pas.
        let refuse = Arc::new(Mutex::new(false));
        chat.joue(json!([["ExitPlanMode", "# Plan"], ["ExitPlanMode", "# Plan"]]), |req| req.permission_mode = Some("plan".into()), move |_, _| {
            choix(if std::mem::replace(&mut *verrou(&refuse), true) { "plan_manual" } else { "plan_full" })
        })
        .await;
        let cartes = chat.du_genre("carte");
        let montrees: Vec<&str> =
            cartes[0]["carte"]["choices"].as_array().unwrap().iter().map(|c| c["optionId"].as_str().unwrap()).collect();
        assert_eq!((montrees, cartes.len()), (options, 2));
        assert_eq!(chat.modes(), ["default"]);
    }
}

/// Stop pendant une demande : le CLI n'attend plus la réponse, la carte se
/// ferme avec elle.
#[tokio::test]
async fn une_demande_abandonnee_par_le_cli_ferme_sa_carte() {
    struct Ferme(Arc<Mutex<usize>>);
    impl Drop for Ferme {
        fn drop(&mut self) {
            *verrou(&self.0) += 1;
        }
    }
    let chat = Chat::nouveau("normal");
    let fermees = Arc::new(Mutex::new(0));
    let compte = Arc::clone(&fermees);
    let ouvertes = Arc::new(Mutex::new(0));
    let fin = chat.joue(json!([[["Read", "/dehors/a"], ["Read", "/dehors/b"]]]), |_| {}, move |_, provider| {
        let (carte, ouvertes) = (Ferme(Arc::clone(&compte)), Arc::clone(&ouvertes));
        Box::pin(async move {
            let _carte = carte;
            let derniere = {
                let mut ouvertes = verrou(&ouvertes);
                *ouvertes += 1;
                *ouvertes == 2
            };
            if derniere {
                tokio::spawn(async move { provider.interrupt("chat").await });
            }
            std::future::pending().await
        })
    })
    .await;
    assert!(!fin.ok);
    assert_eq!(*verrou(&fermees), 2);
    assert_eq!(chat.verdicts(), Vec::<Value>::new(), "rien n'est répondu à sa place");
}
