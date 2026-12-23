//! Droits d'un chat Claude, vus par la personne qui répond aux cartes et règle
//! le cadenas : un choix se fait une fois, tient, et se retire.

use super::*;
use crate::ws_router::route_ws;
use atelier_providers::PermissionGrants;

type Recus = Arc<std::sync::Mutex<Vec<SendRequest>>>;

/// Un chat Claude dont chaque réponse est jouée par `scenario`. Les requêtes
/// reçues par l'agent se relisent dans l'ordre.
fn banc_claude(scenario: impl Fn(usize, SendRequest) -> Tour + Send + Sync + 'static) -> (Banc, Recus) {
    let recus = Recus::default();
    let vus = recus.clone();
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |rang, req| {
        vus.lock().unwrap().push(req.clone());
        scenario(rang, req)
    }));
    (banc, recus)
}

impl Banc {
    async fn demande(&self, message: Value) -> Vec<Value> {
        let reponses = route_ws(&self.state, &message.to_string()).await;
        reponses.iter().map(|texte| serde_json::from_str(texte).unwrap()).collect()
    }

    async fn envoie_en(&self, mode: &str, texte: &str, id: &str) {
        let mut message = self.message(texte, id);
        message["permissionMode"] = json!(mode);
        handle_send(&self.state, &message).await;
    }

    async fn cadenas(&self, mode: &str) -> Vec<Value> {
        self.demande(json!({"type":"setPermissionMode", "threadId":"fil", "permissionMode":mode})).await
    }

    /// Cartes encore ouvertes, avec le fichier qu'elles demandent.
    fn ouvertes(&self) -> Vec<(String, String)> {
        self.evenements("interaction")
            .iter()
            .filter(|carte| carte["state"] == "pending")
            .map(|carte| (carte["requestId"].as_str().unwrap().into(), carte["detail"].as_str().unwrap_or("").into()))
            .collect()
    }

    async fn repond(&self, carte: &str, option: &str) {
        self.demande(json!({"type":"interactionResponse", "threadId":"fil", "requestId":carte,
            "response":{"optionId":option}})).await;
    }
}

fn regles(regles: &[&str]) -> PermissionGrants {
    PermissionGrants { rules: regles.iter().map(|regle| regle.to_string()).collect(), ..Default::default() }
}

fn finit(req: &SendRequest) -> SendResult {
    (req.on_event)(json!({"kind":"done", "ok":true, "result":""}));
    reussi("s1")
}

/// Un plan accepté en « Éditions auto », un « toujours » donné sur une carte :
/// le message suivant repart avec les deux, et rien n'en paraît dans le chat.
#[tokio::test]
async fn ce_que_la_reponse_change_vaut_pour_les_messages_suivants() {
    let (banc, recus) = banc_claude(|rang, req| {
        Box::pin(async move {
            if rang == 0 {
                (req.on_event)(json!({"kind":"permission_mode", "mode":"acceptEdits"}));
                for regle in ["Read(//notes/**)", "WebSearch", "Read(//notes/**)"] {
                    (req.on_event)(json!({"kind":"permission_grants", "rules":[regle], "directories":[]}));
                }
            }
            finit(&req)
        })
    });
    banc.envoie_en("plan", "prépare", "m1").await;
    banc.au_repos().await;
    let fiche = banc.fiche().await;
    assert_eq!(crate::thread_settings::permission_mode(&fiche), Some("acceptEdits"));
    assert!(fiche.extra["permissionModeAt"].is_i64());
    banc.envoie("continue", "m2").await;
    banc.au_repos().await;
    let suivant = recus.lock().unwrap()[1].clone();
    assert_eq!(suivant.permission_mode.as_deref(), Some("acceptEdits"));
    assert_eq!(suivant.permission_grants, regles(&["Read(//notes/**)", "WebSearch"]));
    assert_eq!(banc.recit(), ["> prépare", "[done]", "> continue", "[done]"]);
}

/// Le cadenas change pendant une réponse : elle suit, et le message qui
/// attendait son tour ne ramène pas l'ancien mode.
#[tokio::test]
async fn le_cadenas_vaut_pour_la_reponse_en_cours_et_le_message_en_attente() {
    let suite = Arc::new(Notify::new());
    let attend = suite.clone();
    let (banc, recus) = banc_claude(move |rang, req| {
        let attend = attend.clone();
        Box::pin(async move {
            if rang == 0 {
                attend.notified().await;
            }
            finit(&req)
        })
    });
    banc.envoie_en("default", "un", "m1").await;
    banc.envoie_en("default", "deux", "m2").await;
    let reponse = banc.cadenas("bypassPermissions").await;
    assert_eq!((&reponse[0]["type"], &reponse[0]["now"]), (&json!("permissionModeSet"), &json!(true)));
    assert_eq!(*banc.fournisseur.modes.lock().unwrap(), ["bypassPermissions"]);
    suite.notify_one();
    banc.attends("la seconde réponse", |b| b.evenements("done").len() == 2).await;
    banc.au_repos().await;
    let modes: Vec<_> = recus.lock().unwrap().iter().map(|req| req.permission_mode.clone().unwrap()).collect();
    assert_eq!(modes, ["default", "bypassPermissions"]);
    // Personne ne répond : rien à changer en route, le mode est déjà gardé.
    assert_eq!(banc.cadenas("auto").await[0]["now"], true);
    assert_eq!(banc.fournisseur.modes.lock().unwrap().len(), 1);
}

/// Un message écrit pendant une réponse, gardé par la fenêtre, puis un autre
/// mode choisi : il part avec ce choix.
#[tokio::test]
async fn un_message_garde_par_la_fenetre_suit_le_mode_choisi_depuis() {
    let (banc, recus) = banc_claude(|_, req| Box::pin(async move { finit(&req) }));
    banc.envoie_en("default", "un", "m1").await;
    banc.au_repos().await;
    let mut garde = banc.message("deux", "m2");
    garde["permissionMode"] = json!("default");
    garde["writtenAt"] = json!(crate::permissions::maintenant() - 1_000);
    banc.cadenas("bypassPermissions").await;
    handle_send(&banc.state, &garde).await;
    banc.au_repos().await;
    let modes: Vec<_> = recus.lock().unwrap().iter().map(|req| req.permission_mode.clone().unwrap()).collect();
    assert_eq!(modes, ["default", "bypassPermissions"]);
}

/// Un message d'un autre appareil part avec son propre mode : ce n'est pas un
/// choix fait pour cette fenêtre, dont le cadenas ne bouge pas.
#[tokio::test]
async fn un_message_avec_son_mode_ne_deplace_pas_le_cadenas_des_autres() {
    let (banc, _) = banc_claude(|_, req| Box::pin(async move { finit(&req) }));
    banc.envoie_en("acceptEdits", "un", "m1").await;
    banc.au_repos().await;
    banc.cadenas("auto").await;
    let choisi = banc.fiche().await.extra["permissionModeAt"].clone();
    banc.envoie_en("bypassPermissions", "deux", "m2").await;
    banc.au_repos().await;
    assert_eq!(banc.fiche().await.extra["permissionModeAt"], choisi);
}

#[tokio::test]
async fn un_mode_que_l_agent_n_a_pas_est_refuse_en_mots() {
    let (banc, _) = banc_claude(|_, req| Box::pin(async move { finit(&req) }));
    assert_eq!(banc.cadenas("auto").await[0]["message"], "Le mode n'a pas changé : ce chat n'existe plus.");
    banc.envoie_en("default", "un", "m1").await;
    banc.au_repos().await;
    let refus = banc.cadenas("n'importe quoi").await;
    assert_eq!((&refus[0]["type"], &refus[0]["message"]),
        (&json!("error"), &json!("Le mode n'a pas changé : cet agent ne le propose pas.")));
    assert_eq!(crate::thread_settings::permission_mode(&banc.fiche().await), Some("default"));
}

/// La carte d'un plan propose de reprendre le mode que montrait le cadenas.
#[tokio::test]
async fn un_plan_se_souvient_du_mode_d_avant() {
    let (banc, recus) = banc_claude(|_, req| Box::pin(async move { finit(&req) }));
    // Un chat qui commence par un plan.
    let mut premier = banc.message("un", "m1");
    premier["permissionMode"] = json!("plan");
    premier["permissionModeBeforePlan"] = json!("auto");
    handle_send(&banc.state, &premier).await;
    banc.au_repos().await;
    // Il en sort, puis y revient.
    banc.cadenas("acceptEdits").await;
    banc.envoie_en("acceptEdits", "deux", "m2").await;
    banc.au_repos().await;
    banc.cadenas("plan").await;
    banc.envoie_en("plan", "trois", "m3").await;
    banc.au_repos().await;
    let avant: Vec<_> = recus.lock().unwrap().iter().map(|req| req.mode_before_plan.clone()).collect();
    assert_eq!(avant, [Some("auto".to_string()), None, Some("acceptEdits".to_string())]);
}

#[tokio::test]
async fn un_accord_retire_ne_sert_plus() {
    let (banc, recus) = banc_claude(|_, req| {
        Box::pin(async move {
            (req.on_event)(json!({"kind":"permission_grants", "rules":["WebSearch", "Bash(ls *)"], "directories":["/notes"]}));
            finit(&req)
        })
    });
    banc.envoie("un", "m1").await;
    banc.au_repos().await;
    banc.demande(json!({"type":"forgetPermission", "threadId":"fil", "rule":"WebSearch"})).await;
    banc.demande(json!({"type":"forgetPermission", "threadId":"fil", "directory":"/notes"})).await;
    assert_eq!(banc.fournisseur.accords.lock().unwrap().last(), Some(&regles(&["Bash(ls *)"])));
    banc.envoie("deux", "m2").await;
    banc.au_repos().await;
    assert_eq!(recus.lock().unwrap()[1].permission_grants, regles(&["Bash(ls *)"]));
}

/// Passer en « Accès complet » pendant qu'une carte attend y répond. Une carte
/// que ce mode n'aurait pas évitée attend toujours sa réponse.
#[tokio::test]
async fn le_cadenas_repond_aux_cartes_qu_il_aurait_evitees() {
    let (banc, _) = banc_claude(|_, req| {
        Box::pin(async move {
            let demande = |commande: &str, raison: &str| {
                let demander = req.on_interaction.clone().unwrap();
                tokio::spawn(demander("claude/can_use_tool".into(), json!({"tool_name": "Bash",
                    "input": {"command": commande}, "decision_reason_type": raison})))
            };
            for demande in [demande("python3 a.py", "other"), demande("git push", "rule")] {
                assert_eq!(demande.await.unwrap().unwrap()["optionId"], "allow_once");
            }
            finit(&req)
        })
    });
    banc.envoie_en("default", "lance", "m1").await;
    banc.attends("les deux cartes", |b| b.ouvertes().len() == 2).await;
    banc.cadenas("acceptEdits").await;
    assert_eq!(banc.ouvertes().len(), 2);
    banc.cadenas("bypassPermissions").await;
    banc.attends("une seule carte", |b| b.ouvertes().len() == 1).await;
    let (reste, commande) = banc.ouvertes().remove(0);
    assert_eq!(commande, "git push");
    banc.repond(&reste, "allow_once").await;
    banc.au_repos().await;
}

/// Codex ne propose pas de choix à lui : sa carte reste sans choix, et son
/// « toujours » répond seul à la demande suivante.
#[tokio::test]
async fn une_demande_sans_choix_garde_son_toujours() {
    let banc = Banc::nouveau(Scripte::nouveau("codex", |_, req| {
        Box::pin(async move {
            for commande in ["touch a", "touch b"] {
                let demander = req.on_interaction.clone().unwrap();
                let reponse = demander("item/commandExecution/requestApproval".into(),
                    json!({"itemId":commande, "command":commande})).await.unwrap();
                assert_eq!(reponse["allow"], true);
            }
            finit(&req)
        })
    }));
    banc.envoie("range", "m1").await;
    banc.attends("la carte", |b| b.ouvertes().len() == 1).await;
    let carte = banc.evenements("interaction").remove(0);
    assert!(carte.get("choices").is_none(), "{carte}");
    banc.demande(json!({"type":"interactionResponse", "threadId":"fil", "requestId":carte["requestId"],
        "response":{"allow":true, "scope":"session"}})).await;
    banc.au_repos().await;
    let cartes: Vec<_> = banc.evenements("interaction").iter().map(|c| c["requestId"].clone()).collect();
    assert!(cartes.iter().all(|id| *id == carte["requestId"]), "{cartes:?}");
}

/// Trois lectures demandées ensemble dans un même dossier : « toujours » sur la
/// première répond aux autres. Une demande différente attend encore sa réponse.
#[tokio::test]
async fn un_toujours_repond_aux_cartes_qui_demandent_la_meme_chose() {
    let choix = Arc::new(std::sync::Mutex::new(Vec::new()));
    let faits = choix.clone();
    let (banc, _) = banc_claude(move |_, req| {
        let faits = faits.clone();
        Box::pin(async move {
            let demande = |fichier: &str, dossier: &str| {
                let demander = req.on_interaction.clone().unwrap();
                let (faits, fichier, regle) = (faits.clone(), fichier.to_string(), format!("//{dossier}/**"));
                tokio::spawn(async move {
                    let reponse = demander("claude/can_use_tool".into(), json!({
                        "tool_name": "Read", "input": {"file_path": fichier},
                        "permission_suggestions": [{"type":"addRules", "behavior":"allow", "destination":"session",
                            "rules":[{"toolName":"Read", "ruleContent":regle}]}],
                    })).await;
                    faits.lock().unwrap().push((fichier, reponse.unwrap()["optionId"].clone()));
                })
            };
            let demandes = [demande("/a/1", "a"), demande("/a/2", "a"), demande("/a/3", "a"), demande("/b/1", "b")];
            for demande in demandes {
                demande.await.unwrap();
            }
            finit(&req)
        })
    });
    banc.envoie("lis", "m1").await;
    banc.attends("les quatre cartes", |b| b.ouvertes().len() == 4).await;
    let cartes = banc.evenements("interaction");
    let pour_le_serveur = |carte: &Value| carte.to_string().contains("grants") || carte.get("freeIn").is_some();
    assert!(!cartes.iter().any(pour_le_serveur), "{cartes:?}");
    let premiere = banc.ouvertes().into_iter().find(|(_, fichier)| fichier == "/a/1").unwrap();
    banc.repond(&premiere.0, "allow_always").await;
    banc.attends("une seule carte", |b| b.ouvertes().len() == 1).await;
    let (reste, fichier) = banc.ouvertes().remove(0);
    assert_eq!(fichier, "/b/1");
    banc.repond(&reste, "allow_once").await;
    banc.au_repos().await;
    let mut faits = choix.lock().unwrap().clone();
    faits.sort_by(|a, b| a.0.cmp(&b.0));
    let options: Vec<_> = faits.iter().map(|(_, option)| option.as_str().unwrap()).collect();
    assert_eq!(options, ["allow_always", "allow_once", "allow_once", "allow_once"]);
}
