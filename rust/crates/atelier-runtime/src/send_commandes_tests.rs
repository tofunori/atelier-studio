//! Un message qui commence par « / » : l'agent reconnaît une commande à ses mots
//! exacts, et seule. « /clear » vide sa mémoire sans rien enlever au chat.

use super::retour::{banc_bavard, cle, derniere, jusqu_a};
use super::*;

const NOTES: &str = "[Fichier joint : notes.md]\nalbédo\n\n";
const OCCUPE: &str = "Le contexte n'a pas été vidé : une réponse est en cours. Réessaie quand elle sera finie.";

impl Banc {
    /// `tape` : ce que la personne a écrit, quand le message porte plus que ça.
    async fn envoie_avec(&self, joint: &str, tape: &str, id: &str) {
        let mut message = self.message(&format!("{joint}{tape}"), id);
        message["typed"] = json!(tape);
        handle_send(&self.state, &message).await;
    }

    async fn vide(&self) -> Value {
        self.demande(json!({"type":"codexClear", "threadId":"fil"})).await.remove(0)
    }
}

/// La commande est à part, telle qu'elle a été tapée. Le message entier reste là pour
/// l'agent qui n'a pas de commandes.
#[tokio::test]
async fn une_commande_se_distingue_de_ce_qui_l_accompagne() {
    let (banc, recus) = banc_bavard("claude");
    banc.envoie_avec(NOTES, "/essai un   deux\ntrois", "m1").await;
    banc.finie("m1").await;
    let recu = derniere(&recus);
    let slash = recu.slash.expect("une commande");
    assert_eq!(slash.typed, "/essai un   deux\ntrois");
    assert!(slash.added.starts_with(NOTES), "{}", slash.added);
    assert!(slash.added.contains("<atelier-file-scope>") && !slash.added.contains("/essai"), "{}", slash.added);
    assert!(recu.prompt.starts_with(&format!("{NOTES}/essai un   deux\ntrois\n\n<atelier-file-scope>")), "{}", recu.prompt);
}

#[tokio::test]
async fn seul_un_message_qui_commence_par_une_barre_est_mis_a_part() {
    for (texte, tape, attendu) in [
        ("/compact", None, Some("/compact")),
        ("  /compact garde les chiffres ", None, Some("/compact garde les chiffres")),
        // L'agent dira s'il la connaît : un chemin est une commande qu'il n'a pas.
        ("/Users/moi/a.py que fait-il ?", None, Some("/Users/moi/a.py que fait-il ?")),
        ("compare /compact et /clear", None, None),
        ("bonjour", None, None),
        // Ce que l'app dit tapé n'est pas dans le message : il fait foi.
        ("bonjour", Some("/compact"), None),
        ("/compact", Some(""), Some("/compact")),
        // Tapé, « bonjour » ; c'est la pièce jointe qui commence par une barre.
        ("/Users/moi/a.py\n\nbonjour", Some("bonjour"), None),
    ] {
        let (banc, recus) = banc_bavard("opencode");
        let mut message = banc.message(texte, "m1");
        if let Some(tape) = tape {
            message["typed"] = json!(tape);
        }
        handle_send(&banc.state, &message).await;
        banc.finie("m1").await;
        assert_eq!(derniere(&recus).slash.map(|slash| slash.typed).as_deref(), attendu, "{texte:?}, {tape:?}");
    }
}

/// Un autre agent écrit ce qu'il veut, il ne donne pas de commandes.
#[tokio::test]
async fn le_message_d_un_agent_n_est_pas_une_commande() {
    let (banc, recus) = banc_bavard("claude");
    let lien = json!({"parentThreadId":"parent", "role":"reviewer", "createdAt":"2026-12-24T00:00:00Z", "autoDeliveryLimit":8});
    for fiche in [json!({"id":"parent", "provider":"codex"}), json!({"id":"fil", "provider":"claude", "agentLink":lien})] {
        banc.state.threads().lock().await.upsert(fiche, false).unwrap();
    }
    let mut message = banc.message("/compact", "m1");
    for (nom, valeur) in [("origin", "agent_link"), ("agentFromThreadId", "parent"), ("agentToThreadId", "fil")] {
        message[nom] = json!(valeur);
    }
    handle_send(&banc.state, &message).await;
    banc.attends("la réponse", |_| !recus.lock().unwrap().is_empty()).await;
    banc.au_repos().await;
    assert_eq!(derniere(&recus).slash, None);
}

/// La session a disparu : la commande repart, avec l'historique à côté d'elle et
/// jamais dans ses arguments.
#[tokio::test]
async fn une_commande_survit_a_une_session_perdue() {
    let (banc, recus) = banc_de("claude", |rang, req| {
        Box::pin(async move {
            if rang == 1 {
                return SendResult::session_gone("s1");
            }
            (req.on_event)(json!({"kind":"done", "ok":true, "result":""}));
            reussi("s1")
        })
    });
    banc.dialogue(&["bonjour", "/essai un"]).await;
    let recus = recus.lock().unwrap().clone();
    let commandes: Vec<_> = recus.iter().map(|recu| recu.slash.clone()).collect();
    assert_eq!(commandes.len(), 3, "{commandes:?}");
    assert_eq!(commandes[0], None);
    for (rang, historique) in [(1, false), (2, true)] {
        let slash = commandes[rang].as_ref().unwrap();
        assert_eq!(slash.typed, "/essai un");
        assert_eq!(slash.added.contains("Utilisateur : bonjour"), historique, "{}", slash.added);
    }
}

/// Tapée pendant une réponse, une commande en reste une.
#[tokio::test]
async fn une_commande_ajoutee_en_cours_de_reponse_en_reste_une() {
    let prises = Arc::new(std::sync::Mutex::new(Vec::new()));
    let fin = Arc::new(Notify::new());
    let (vues, porte) = (prises.clone(), fin.clone());
    let banc = Banc::nouveau(Scripte::qui_prend(
        "claude",
        move |_, message| {
            vues.lock().unwrap().push(message.slash.clone());
            SteerOutcome::Taken
        },
        move |_, _| {
            let porte = porte.clone();
            Box::pin(async move {
                porte.notified().await;
                reussi("s1")
            })
        },
    ));
    banc.envoie("bonjour", "m1").await;
    banc.envoie_avec(NOTES, "/essai un", "m2").await;
    banc.attends("la prise", |_| !prises.lock().unwrap().is_empty()).await;
    fin.notify_one();
    banc.finie("m2").await;
    let prise = prises.lock().unwrap()[0].clone().expect("une commande");
    assert_eq!(prise.typed, "/essai un");
    assert!(prise.added.starts_with(NOTES), "{}", prise.added);
}

/// « /ref » cherche la phrase tapée ; ce qui est joint reste devant.
#[tokio::test]
async fn ref_marche_aussi_avec_une_piece_jointe() {
    let (banc, recus) = banc_bavard("codex");
    banc.envoie_avec(NOTES, "/ref la glace fond", "m1").await;
    banc.finie("m1").await;
    let recu = derniere(&recus);
    assert!(recu.prompt.starts_with(&format!("{NOTES}Trouve dans la littérature un passage EXACT")), "{}", recu.prompt);
    assert!(recu.prompt.contains("« la glace fond »"));
    assert_eq!(recu.slash, None);
}

/// Le chat montre toujours tout. L'agent repart de rien, avec ses instructions, et
/// la marque se voit tout de suite, sans relire l'historique.
#[tokio::test]
async fn vider_le_contexte_ouvre_une_session_neuve() {
    for agent in ["claude", "codex", "opencode", "antigravity"] {
        let (banc, recus) = banc_bavard(agent);
        banc.dialogue(&["un", "deux"]).await;
        assert!(!derniere(&recus).prompt.contains("<atelier-revision>"), "la session les a déjà");
        let mut bus = banc.state.subscribe_bus();
        assert_eq!(banc.vide().await["type"], "threads", "{agent}");
        let dit = std::iter::from_fn(|| bus.try_recv().ok())
            .map(|trame| serde_json::from_str::<Value>(&trame).unwrap())
            .find(|trame| trame["event"]["name"] == "__session-cleared")
            .expect("rien ne se voit");
        assert_eq!((&dit["threadId"], &dit["event"]["meta"]["provider"]), (&json!("fil"), &json!(agent)));
        assert_eq!(
            banc.recit(),
            ["> un", "réponse 1", "[done]", "> deux", "réponse 2", "[done]", "__session-cleared"]
        );
        assert_eq!(banc.session().await, None);

        banc.dialogue(&["trois"]).await;
        let recu = derniere(&recus);
        assert_eq!(recu.session_id, None);
        assert!(recu.prompt.starts_with("trois"), "{agent} : {}", recu.prompt);
        assert!(!recu.prompt.contains("réponse 1") && recu.prompt.contains("<atelier-revision>"), "{agent}");
    }
}

#[tokio::test]
async fn un_chat_sans_un_message_n_a_rien_a_vider() {
    let (banc, _) = banc_bavard("claude");
    banc.state.threads().lock().await.upsert(json!({"id":"fil", "provider":"claude"}), false).unwrap();
    assert_eq!(banc.vide().await["type"], "threads");
    assert!(banc.recit().is_empty());
}

/// La fin d'une réponse inscrirait la session qu'on vient d'oublier : le refus se dit,
/// et rien n'a changé.
#[tokio::test]
async fn vider_le_contexte_attend_la_fin_de_la_reponse() {
    let fin = Arc::new(Notify::new());
    let porte = fin.clone();
    let banc = Banc::nouveau(Scripte::nouveau("claude", move |_, _| {
        let porte = porte.clone();
        Box::pin(async move {
            porte.notified().await;
            reussi("s1")
        })
    }));
    assert_eq!(banc.vide().await["message"], "Le contexte n'a pas été vidé : ce chat n'existe plus.");
    banc.envoie("bonjour", "m1").await;
    banc.attends("le tour", |b| b.fournisseur.appels() == 1).await;
    let refus = banc.vide().await;
    assert_eq!((&refus["type"], &refus["threadId"], &refus["message"]), (&json!("error"), &json!("fil"), &json!(OCCUPE)));
    fin.notify_one();
    banc.finie("m1").await;
    assert_eq!(banc.session().await.as_deref(), Some("s1"));
    assert_eq!(banc.recit(), ["> bonjour", "[done]"]);
}

/// Codex poursuit seul un objectif : il s'en va avec le contexte. Celui d'une session
/// pas encore copiée est à un autre chat, il y reste.
#[tokio::test]
async fn l_objectif_s_en_va_avec_le_contexte() {
    let objectif = json!({"kind":"goal", "cleared":false, "goal":{"objective":"finir", "status":"active"}});
    for (copie_en_attente, avec_objectif) in [(false, true), (true, true), (false, false)] {
        let (banc, _) = banc_bavard("codex");
        banc.dialogue(&["un"]).await;
        if avec_objectif {
            crate::goals::emit(&banc.state, "fil", objectif.clone()).await;
        }
        banc.dialogue(&["deux"]).await;
        if copie_en_attente {
            banc.fournisseur.s_arrete(|| jusqu_a("t1"));
            assert_eq!(banc.revient_avant("deux").await["type"], "reverted");
        }
        banc.fournisseur.obeit(|_| Ok(Value::Null));
        assert_eq!(banc.vide().await["type"], "threads");
        let commandes = banc.fournisseur.commandes.lock().unwrap().clone();
        let faites: Vec<_> = commandes.iter().map(|(nom, params)| (nom.as_str(), params["sessionId"].as_str())).collect();
        let attendues = if avec_objectif && !copie_en_attente { vec![("goalClear", Some("s1"))] } else { vec![] };
        assert_eq!(faites, attendues, "copie en attente : {copie_en_attente}, objectif : {avec_objectif}");
        assert!(crate::goals::dernier(&banc.state, "fil").await.is_null());
        assert_eq!(banc.evenements("goal").len(), usize::from(avec_objectif), "rien à retirer, rien à dire");
        assert_eq!(cle(&banc.fiche().await, "forkPending"), false);
    }
}

/// Résumé ou vidé par l'agent lui-même, son contexte n'a peut-être plus les
/// instructions d'Atelier. Codex dit sa compaction au début, puis à la fin.
#[tokio::test]
async fn un_contexte_refait_par_l_agent_recoit_de_nouveau_les_instructions() {
    for (evenement, refait) in [
        (json!({"kind":"tool", "name":"__compacted"}), true),
        (json!({"kind":"tool_update", "id":"c", "name":"__compacted", "status":"completed"}), true),
        (json!({"kind":"tool_update", "id":"c", "name":"__compacted", "status":"inProgress"}), false),
        (json!({"kind":"tool", "name":"__session-cleared"}), true),
        (json!({"kind":"tool", "name":"__notice", "detail":"rien"}), false),
    ] {
        let dit = evenement.clone();
        let (banc, recus) = banc_de("codex", move |rang, req| {
            let dit = dit.clone();
            Box::pin(async move {
                if rang == 1 {
                    (req.on_event)(dit);
                }
                (req.on_event)(json!({"kind":"done", "ok":true, "result":""}));
                reussi("s1")
            })
        });
        banc.dialogue(&["un", "deux", "trois"]).await;
        assert_eq!(derniere(&recus).prompt.contains("<atelier-revision>"), refait, "{evenement}");
    }
}

/// Le menu « / » : celles d'Atelier et des dossiers d'abord, puis celles de l'agent,
/// qu'on ne met en route que si la personne regarde. Une commande du même nom chez
/// Atelier ne cache pas la sienne.
#[tokio::test]
async fn le_menu_montre_les_commandes_de_l_agent_du_chat() {
    let (banc, _) = banc_bavard("opencode");
    for (demande, attendues) in [
        (json!({"provider":"opencode"}), json!([])),
        (json!({"provider":"opencode", "startAgent":true}), json!([
            {"name":"compact", "source":"opencode"},
            {"name":"essai", "source":"opencode", "description":"Un essai"},
        ])),
        (json!({"startAgent":true}), json!([])),
    ] {
        let mut message = demande.clone();
        message["type"] = json!("listCommands");
        message["requestId"] = json!("r1");
        let reponse = banc.demande(message).await.remove(0);
        assert_eq!((&reponse["requestId"], &reponse["provider"]), (&json!("r1"), &demande["provider"]));
        let commandes = reponse["commands"].as_array().unwrap();
        assert!(commandes.contains(&json!({"name":"compact", "source":"builtin"})), "{reponse}");
        let siennes: Vec<_> = commandes.iter().filter(|commande| commande["source"] == "opencode").cloned().collect();
        assert_eq!(json!(siennes), attendues, "{demande}");
    }
}
