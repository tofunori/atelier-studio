//! Droits d'un chat Claude, vus par la personne qui répond aux cartes et règle
//! le cadenas : un choix se fait une fois, tient, et se retire.

use super::*;
use crate::ws_router::route_ws;
use atelier_providers::PermissionGrants;

type Recus = Arc<std::sync::Mutex<Vec<SendRequest>>>;

/// Ce que l'agent a reçu, sans de quoi parler au chat : un essai qui le garde
/// ne retient pas la réponse ouverte.
fn sans_voix(req: &SendRequest) -> SendRequest {
    SendRequest { on_event: Arc::new(|_| {}), on_interaction: None, ..req.clone() }
}

/// Un chat Claude dont chaque réponse est jouée par `scenario`. Les requêtes
/// reçues par l'agent se relisent dans l'ordre.
fn banc_claude(scenario: impl Fn(usize, SendRequest) -> Tour + Send + Sync + 'static) -> (Banc, Recus) {
    let recus = Recus::default();
    let vus = recus.clone();
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |rang, req| {
        vus.lock().unwrap().push(sans_voix(&req));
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
        self.attends("la carte refermée", |b| b.ouvertes().iter().all(|(ouverte, _)| ouverte != carte)).await;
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
/// première répond aux autres. Une demande différente attend encore sa réponse,
/// comme celle dont l'accord ne se lit pas.
#[tokio::test]
async fn un_toujours_repond_aux_cartes_qui_demandent_la_meme_chose() {
    let choix = Arc::new(std::sync::Mutex::new(Vec::new()));
    let faits = choix.clone();
    let (banc, _) = banc_claude(move |_, req| {
        let faits = faits.clone();
        Box::pin(async move {
            let demande = |fichier: &str, dossier: &str, accord: &'static str| {
                let demander = req.on_interaction.clone().unwrap();
                let (faits, fichier, regle) = (faits.clone(), fichier.to_string(), format!("//{dossier}/**"));
                tokio::spawn(async move {
                    let reponse = demander("claude/can_use_tool".into(), json!({
                        "tool_name": "Read", "input": {"file_path": fichier},
                        "permission_suggestions": [{"type":accord, "behavior":"allow", "destination":"session",
                            "rules":[{"toolName":"Read", "ruleContent":regle}]}],
                    })).await;
                    faits.lock().unwrap().push((fichier, reponse.unwrap()["optionId"].clone()));
                })
            };
            let memes = ["/a/1", "/a/2", "/a/3"].map(|fichier| demande(fichier, "a", "addRules"));
            let autres = [demande("/b/1", "b", "addRules"), demande("/c/1", "c", "replaceRules")];
            for demande in memes.into_iter().chain(autres) {
                demande.await.unwrap();
            }
            finit(&req)
        })
    });
    banc.envoie("lis", "m1").await;
    banc.attends("les cinq cartes", |b| b.ouvertes().len() == 5).await;
    let cartes = banc.evenements("interaction");
    let pour_le_serveur = |carte: &Value| carte.to_string().contains("grants") || carte.get("freeIn").is_some();
    assert!(!cartes.iter().any(pour_le_serveur), "{cartes:?}");
    let premiere = banc.ouvertes().into_iter().find(|(_, fichier)| fichier == "/a/1").unwrap();
    banc.repond(&premiere.0, "allow_always").await;
    banc.attends("deux cartes", |b| b.ouvertes().len() == 2).await;
    let mut restes = banc.ouvertes();
    restes.sort_by(|a, b| a.1.cmp(&b.1));
    assert_eq!([&*restes[0].1, &*restes[1].1], ["/b/1", "/c/1"]);
    for (carte, _) in restes {
        banc.repond(&carte, "allow_once").await;
    }
    banc.au_repos().await;
    let mut faits = choix.lock().unwrap().clone();
    faits.sort_by(|a, b| a.0.cmp(&b.0));
    let options: Vec<_> = faits.iter().map(|(_, option)| option.as_str().unwrap()).collect();
    assert_eq!(options, ["allow_always", "allow_once", "allow_once", "allow_once", "allow_once"]);
}

type Verdicts = Arc<std::sync::Mutex<Vec<Value>>>;

/// Un chat dont chaque réponse demande ces accords l'un après l'autre. Rend
/// aussi ce que l'agent reçoit à chaque demande.
fn banc_qui_demande(agent: &'static str, demandes: Vec<(&'static str, Value)>) -> (Banc, Recus, Verdicts) {
    let (recus, verdicts) = (Recus::default(), Verdicts::default());
    let (vus, rendus) = (recus.clone(), verdicts.clone());
    let banc = Banc::nouveau(Scripte::nouveau(agent, move |_, req| {
        vus.lock().unwrap().push(sans_voix(&req));
        let (demandes, rendus) = (demandes.clone(), rendus.clone());
        Box::pin(async move {
            for (methode, demande) in demandes {
                let demander = req.on_interaction.clone().unwrap();
                let verdict = demander(methode.into(), demande).await.unwrap();
                rendus.lock().unwrap().push(verdict);
            }
            finit(&req)
        })
    }));
    (banc, recus, verdicts)
}

/// Un outil d'Atelier, tel que la CLI de Claude demande son accord.
fn chez_claude(outil: &str, input: Value) -> (&'static str, Value) {
    let nom = format!("mcp__atelier-sessions__{outil}");
    ("claude/can_use_tool", json!({"tool_name": nom, "input": input, "permission_suggestions": [
        {"type":"addRules", "behavior":"allow", "destination":"localSettings", "rules":[{"toolName":nom}]}]}))
}

/// Le même, tel que Codex le demande.
fn chez_codex(outil: &str, input: Value) -> (&'static str, Value) {
    ("mcpServer/elicitation/request", json!({"serverName": "atelier-sessions", "mode": "form", "_meta": {
        "codex_approval_kind": "mcp_tool_call", "tool_name": outil, "tool_params": input}}))
}

impl Banc {
    /// La seule carte ouverte, une fois là : son identifiant et son titre.
    async fn la_carte(&self) -> (String, String) {
        self.attends("une carte", |b| b.ouvertes().len() == 1).await;
        let (id, _) = self.ouvertes().remove(0);
        let carte = self.evenements("interaction").into_iter().find(|carte| carte["requestId"] == id.as_str()).unwrap();
        (id, carte["title"].as_str().unwrap().into())
    }

    /// Nombre de fois que la personne a eu à répondre depuis le début.
    fn cartes(&self) -> usize {
        let ids: std::collections::HashSet<_> =
            self.evenements("interaction").iter().map(|carte| carte["requestId"].to_string()).collect();
        ids.len()
    }

    async fn accords_gardes(&self) -> Value {
        self.fiche().await.extra.get("permissionGrants").cloned().unwrap_or_default()
    }
}

/// Un clic laisse les outils d'Atelier lire et afficher dans tout le chat, quel
/// que soit l'outil. Lancer du code demande toujours, et l'accord se retire.
#[tokio::test]
async fn un_clic_laisse_les_outils_d_atelier_lire_et_afficher() {
    let (banc, recus, verdicts) = banc_qui_demande("claude", vec![
        chez_claude("atelier_docx", json!({"action":"read", "path":"a.docx"})),
        chez_claude("atelier_widget", json!({"title":"Carte"})),
        chez_claude("atelier_sessions", json!({"action":"inspect"})),
        chez_claude("atelier_python", json!({"action":"run", "code":"1"})),
    ]);
    banc.envoie("un", "m1").await;
    let (lecture, titre) = banc.la_carte().await;
    assert_eq!(titre, "Outil d'Atelier");
    banc.repond(&lecture, "atelier_always").await;
    let (code, titre) = banc.la_carte().await;
    assert_eq!(titre, "Exécution de Python");
    banc.repond(&code, "allow_once").await;
    banc.au_repos().await;
    assert_eq!(banc.cartes(), 2);
    // L'agent ne voit que des « cette fois » : c'est le chat qui se souvient.
    assert_eq!(*verdicts.lock().unwrap(), vec![json!({"optionId":"allow_once"}); 4]);
    assert_eq!(banc.accords_gardes().await, json!({"atelier": {"rules":["Atelier(lire)"]}}));

    // Claude apprend les outils qui ne font que lire : son mode Auto ne les
    // contrôle plus un par un.
    banc.envoie("deux", "m2").await;
    let (code, _) = banc.la_carte().await;
    let connus = recus.lock().unwrap()[1].permission_grants.rules.clone();
    assert!(connus.contains(&"mcp__atelier-sessions__atelier_widget".to_string()), "{connus:?}");
    assert!(!connus.iter().any(|regle| regle.contains("docx") || regle.contains("python")), "{connus:?}");
    banc.demande(json!({"type":"forgetPermission", "threadId":"fil", "rule":"Atelier(lire)"})).await;
    assert_eq!(banc.fournisseur.accords.lock().unwrap().last(), Some(&regles(&[])));
    banc.repond(&code, "allow_once").await;
    banc.au_repos().await;

    banc.envoie("trois", "m3").await;
    assert_eq!(banc.la_carte().await.1, "Outil d'Atelier");
}

/// L'iPhone n'a qu'un « Autoriser », sans portée écrite. Sur la carte d'une
/// lecture, dont le premier choix vaut pour tout le chat, il ne vaut qu'une fois.
#[tokio::test]
async fn un_accord_sans_portee_ne_vaut_qu_une_fois() {
    let lis = |chez: fn(&str, Value) -> (&'static str, Value)| {
        ["a.docx", "b.docx"].map(|path| chez("atelier_docx", json!({"action":"read", "path":path}))).to_vec()
    };
    for (agent, demandes) in [("claude", lis(chez_claude)), ("codex", lis(chez_codex))] {
        let (banc, _, verdicts) = banc_qui_demande(agent, demandes);
        banc.envoie("lis", "m1").await;
        for rang in 1..=2 {
            let (carte, _) = banc.la_carte().await;
            assert_eq!(banc.cartes(), rang, "{agent}");
            let montree = banc.evenements("interaction").into_iter().find(|vue| vue["requestId"] == carte.as_str()).unwrap();
            assert_eq!(montree["choices"][0]["optionId"], "atelier_always", "{agent}");
            banc.demande(json!({"type":"interactionResponse", "threadId":"fil", "requestId":carte,
                "response":{"allow":true, "scope":"once"}})).await;
            banc.attends("la carte refermée", |b| b.ouvertes().iter().all(|(ouverte, _)| *ouverte != carte)).await;
        }
        banc.au_repos().await;
        assert_eq!(*verdicts.lock().unwrap(), vec![json!({"allow":true, "scope":"once"}); 2], "{agent}");
        assert_eq!(banc.accords_gardes().await, Value::Null, "{agent}");
    }
}

/// Accepter les modifications depuis la carte d'un document Word passe le chat
/// en « Éditions auto » : les retouches suivantes n'attendent plus.
#[tokio::test]
async fn accepter_les_retouches_passe_le_chat_en_editions_auto() {
    let (banc, _, verdicts) = banc_qui_demande("claude", vec![
        chez_claude("atelier_docx", json!({"action":"edit", "path":"a.docx", "find":"un", "with":"deux"})),
        chez_claude("atelier_annotate", json!({"action":"note", "path":"a.tex", "comment":"À revoir"})),
        chez_claude("atelier_python", json!({"action":"add", "packages":["xarray"]})),
    ]);
    banc.envoie_en("default", "corrige", "m1").await;
    let (retouche, titre) = banc.la_carte().await;
    assert_eq!(titre, "Modification d'un document Word");
    banc.repond(&retouche, "atelier_always").await;
    assert_eq!(crate::thread_settings::permission_mode(&banc.fiche().await), Some("acceptEdits"));
    assert_eq!(*banc.fournisseur.modes.lock().unwrap(), ["acceptEdits"]);
    let (paquet, titre) = banc.la_carte().await;
    assert_eq!(titre, "Installation de paquets Python");
    banc.repond(&paquet, "deny").await;
    banc.au_repos().await;
    let rendus: Vec<_> = verdicts.lock().unwrap().iter().map(|verdict| verdict["optionId"].clone()).collect();
    assert_eq!(rendus, ["allow_once", "allow_once", "deny"]);
    assert_eq!(banc.accords_gardes().await, Value::Null);
}

/// Accepter les modifications ferait sortir un chat de son plan, ou d'« Auto » :
/// sa carte ne le propose pas.
#[tokio::test]
async fn un_plan_ne_se_quitte_pas_depuis_la_carte_d_un_outil() {
    for (mode, propose) in [("default", true), ("plan", false), ("auto", false)] {
        let retouche = chez_claude("atelier_docx", json!({"action":"comment", "path":"a.docx", "text":"?"}));
        let lecture = chez_claude("atelier_docx", json!({"action":"read", "path":"a.docx"}));
        let (banc, ..) = banc_qui_demande("claude", vec![retouche, lecture]);
        banc.envoie_en(mode, "relis", "m1").await;
        let (id, _) = banc.la_carte().await;
        let toujours = |carte: &Value| carte["choices"].to_string().contains("atelier_always");
        assert_eq!(toujours(&banc.evenements("interaction")[0]), propose, "{mode}");
        banc.repond(&id, "allow_once").await;
        let lecture = banc.la_carte().await.0;
        let cartes = banc.evenements("interaction");
        assert!(toujours(cartes.iter().find(|carte| carte["requestId"] == lecture.as_str()).unwrap()), "{mode}");
    }
}

/// Une règle « demander » de la personne ou un crochet l'emporte sur l'accord
/// donné au chat, et « Accès complet » n'y change rien.
#[tokio::test]
async fn une_regle_demander_l_emporte_sur_l_accord_du_chat() {
    let lecture = || chez_claude("atelier_docx", json!({"action":"read", "path":"a.docx"}));
    let bloquee = |raison: &str| {
        let (methode, mut demande) = lecture();
        demande["decision_reason_type"] = json!(raison);
        (methode, demande)
    };
    let (banc, ..) = banc_qui_demande("claude", vec![lecture(), bloquee("rule"), lecture(), bloquee("hook")]);
    banc.envoie_en("default", "lis", "m1").await;
    let premiere = banc.la_carte().await.0;
    banc.repond(&premiere, "atelier_always").await;
    for _ in ["rule", "hook"] {
        let carte = banc.la_carte().await.0;
        banc.cadenas("bypassPermissions").await;
        assert_eq!(banc.ouvertes().len(), 1);
        banc.repond(&carte, "allow_once").await;
    }
    banc.au_repos().await;
    assert_eq!(banc.cartes(), 3);
}

/// Codex ne retient rien qui puisse se retirer : le chat garde « ne plus
/// demander pour Python », qui vaut pour toutes les actions de l'outil.
#[tokio::test]
async fn codex_ne_demande_plus_pour_un_outil_permis_en_entier() {
    let (banc, _, verdicts) = banc_qui_demande("codex", vec![
        chez_codex("atelier_python", json!({"action":"run", "code":"1"})),
        chez_codex("atelier_python", json!({"action":"wait", "handle":"h"})),
        chez_codex("atelier_python", json!({"action":"run", "code":"2"})),
        chez_codex("atelier_sessions", json!({"action":"delegate", "task":"Relis"})),
    ]);
    banc.envoie("calcule", "m1").await;
    let (python, _) = banc.la_carte().await;
    banc.repond(&python, "atelier_always").await;
    let (delegation, titre) = banc.la_carte().await;
    assert_eq!(titre, "Délégation à un spécialiste");
    banc.repond(&delegation, "deny").await;
    banc.au_repos().await;
    assert_eq!(banc.cartes(), 2);
    assert_eq!(verdicts.lock().unwrap()[..3], vec![json!({"optionId":"allow_once"}); 3]);
    let gardes = json!({"codex": {"rules":["mcp__atelier-sessions__atelier_python"]}});
    assert_eq!(banc.accords_gardes().await, gardes);
}

/// Une carte de Codex sans choix se règle au cadenas comme les autres.
#[tokio::test]
async fn l_acces_complet_repond_aux_cartes_de_codex() {
    let commande = ("item/commandExecution/requestApproval", json!({"itemId":"c", "command":"touch a"}));
    let outil = chez_codex("atelier_python", json!({"action":"run", "code":"1"}));
    let (banc, _, verdicts) = banc_qui_demande("codex", vec![commande, outil]);
    banc.envoie_en("default", "range", "m1").await;
    for _ in 0..2 {
        banc.la_carte().await;
        banc.cadenas("acceptEdits").await;
        assert_eq!(banc.ouvertes().len(), 1);
        banc.cadenas("bypassPermissions").await;
        banc.attends("plus de carte", |b| b.ouvertes().is_empty() || b.cartes() == 2).await;
    }
    banc.au_repos().await;
    assert_eq!(*verdicts.lock().unwrap(), [json!({"allow":true, "scope":"once"}), json!({"optionId":"allow_once"})]);
}
