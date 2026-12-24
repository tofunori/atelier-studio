//! Revenir avant un message, le modifier, tirer une branche : l'agent ne doit plus
//! se souvenir de ce que le chat ne montre plus, et doit toujours savoir ce qu'il
//! montre encore.

use super::*;
use atelier_providers::Fork;
use atelier_store::CutAt;
use std::time::Instant;

/// Chaque message reçoit « réponse n », dans la session « s1 », ou « copie » quand
/// elle se copie d'abord.
pub(super) fn banc_bavard(agent: &str) -> (Banc, Recus) {
    banc_de(agent, |rang, req| Box::pin(async move { repond(&req, &[&format!("réponse {}", rang + 1)]) }))
}

fn repond(req: &SendRequest, phrases: &[&str]) -> SendResult {
    for phrase in phrases {
        (req.on_event)(json!({"kind":"text", "text":phrase}));
    }
    (req.on_event)(json!({"kind":"done", "ok":true, "result":""}));
    reussi(if req.fork.is_some() { "copie" } else { "s1" })
}

/// La session « s1 », arrêtée après `at`.
pub(super) fn jusqu_a(at: &str) -> Result<Option<Resume>, String> {
    let fork = Some(Fork { at: Some(at.into()), goal: false });
    Ok(Some(Resume { session_id: "s1".into(), fork, missing: vec![] }))
}

fn coupe(garde: &[&str], retire: &[&str], branche: bool) -> Coupe {
    let textes = |lignes: &[&str]| lignes.iter().map(|ligne| ligne.to_string()).collect();
    (textes(garde), textes(retire), branche)
}

pub(super) fn derniere(recus: &Recus) -> SendRequest {
    recus.lock().unwrap().last().cloned().unwrap()
}

pub(super) fn cle(fiche: &atelier_store::Thread, nom: &str) -> Value {
    fiche.extra.get(nom).cloned().unwrap_or_default()
}

/// `fil` relira son historique : quelqu'un le lui a dit.
fn relit(bus: &mut tokio::sync::broadcast::Receiver<String>, fil: &str) -> bool {
    std::iter::from_fn(|| bus.try_recv().ok())
        .map(|trame| serde_json::from_str::<Value>(&trame).unwrap())
        .any(|trame| trame == json!({"type":"historyChanged", "threadId":fil}))
}

impl Banc {
    /// Envoie ces messages l'un après l'autre, chacun une fois la réponse finie.
    /// Leur texte leur sert d'identité.
    pub(super) async fn dialogue(&self, messages: &[&str]) {
        for texte in messages {
            self.envoie(texte, texte).await;
            self.finie(texte).await;
        }
    }

    pub(super) async fn finie(&self, id: &str) {
        self.attends("la fin de la réponse", |b| b.recu(id) == "completed").await;
        self.au_repos().await;
    }

    /// L'événement d'un message ou d'une phrase, tel que l'app le connaît.
    fn event_id(&self, texte: &str) -> Value {
        let events = self.state.journal().materialize("fil");
        events.iter().rfind(|event| event["text"] == texte).unwrap()["meta"]["eventId"].clone()
    }

    pub(super) async fn revient_avant(&self, texte: &str) -> Value {
        let event_id = self.event_id(texte);
        self.revient(json!({"eventId":event_id, "text":texte})).await
    }

    async fn revient(&self, vise: Value) -> Value {
        let mut message = vise;
        message["type"] = json!("revert");
        message["scope"] = json!("thread");
        message["threadId"] = json!("fil");
        self.demande(message).await.remove(0)
    }

    async fn bifurque(&self, branche: &str, event_id: Value) -> Vec<Value> {
        let demande = json!({"type":"forkThread", "fromThreadId":"fil", "newThreadId":branche, "eventId":event_id});
        self.demande(demande).await
    }

    async fn fiche_de(&self, fil: &str) -> Option<atelier_store::Thread> {
        self.state.threads().lock().await.get(fil).cloned()
    }

    fn recit_de(&self, fil: &str) -> Vec<String> {
        lignes(&self.state.journal().materialize(fil))
    }

    fn coupes(&self) -> Vec<Coupe> {
        self.fournisseur.coupes.lock().unwrap().clone()
    }
}

/// Le chat et la session s'arrêtent au même endroit : le message suivant continue
/// dans une copie, sans rien de ce qui est parti.
#[tokio::test]
async fn la_session_s_arrete_avec_le_chat() {
    let (banc, recus) = banc_bavard("claude");
    banc.dialogue(&["un", "deux"]).await;
    assert!(!cle(&banc.fiche().await, "blocksSeededFor").is_null());
    banc.fournisseur.s_arrete(|| jusqu_a("a1"));
    let mut bus = banc.state.subscribe_bus();
    let reponse = banc.revient_avant("deux").await;
    assert_eq!((&reponse["type"], &reponse["scope"]), (&json!("reverted"), &json!("thread")), "{reponse}");
    let premier = ["> un", "réponse 1", "[done]"];
    assert_eq!(banc.recit(), premier);
    assert_eq!(banc.coupes(), [coupe(&premier, &["> deux", "réponse 2", "[done]"], false)]);
    assert!(relit(&mut bus, "fil"));

    let fiche = banc.fiche().await;
    assert_eq!(fiche.session_id.as_deref(), Some("s1"), "la copie n'est pas encore faite");
    assert_eq!((cle(&fiche, "forkPending"), cle(&fiche, "forkAt")), (json!(true), json!("a1")));
    assert!(cle(&fiche, "blocksSeededFor").is_null(), "les instructions d'Atelier sont peut-être parties aussi");

    banc.dialogue(&["trois"]).await;
    let demande = derniere(&recus);
    assert_eq!(demande.session_id.as_deref(), Some("s1"));
    assert_eq!(demande.fork, Some(Fork { at: Some("a1".into()), goal: false }));
    assert!(demande.prompt.starts_with("trois"), "{}", demande.prompt);
    let fiche = banc.fiche().await;
    assert_eq!(fiche.session_id.as_deref(), Some("copie"));
    assert_eq!((cle(&fiche, "forkPending"), cle(&fiche, "forkAt")), (json!(false), Value::Null));
    assert_eq!(banc.recit(), ["> un", "réponse 1", "[done]", "> trois", "réponse 3", "[done]"]);
    banc.dialogue(&["quatre"]).await;
    assert_eq!(derniere(&recus).fork, None, "une seule copie");
}

/// Deux retours de suite : la copie du premier n'est pas faite, la session est
/// encore celle d'origine et ne se reprend pas telle quelle.
#[tokio::test]
async fn un_second_retour_repart_de_la_session_d_origine() {
    let (banc, recus) = banc_bavard("claude");
    banc.dialogue(&["un", "deux", "trois"]).await;
    for (texte, at) in [("trois", "a2"), ("deux", "a1")] {
        banc.fournisseur.s_arrete(move || jusqu_a(at));
        assert_eq!(banc.revient_avant(texte).await["type"], "reverted");
    }
    assert_eq!(banc.coupes().iter().map(|coupe| coupe.2).collect::<Vec<_>>(), [false, true]);
    banc.dialogue(&["quatre"]).await;
    assert_eq!(derniere(&recus).fork.unwrap().at.as_deref(), Some("a1"));
}

/// L'agent refuse (sa session ne se lit pas) : le chat, sa fiche et les fichiers
/// restent exactement comme ils sont. Dès qu'il accepte, tout revient ensemble.
#[tokio::test]
async fn un_refus_de_l_agent_ne_change_rien() {
    let projet = tempfile::tempdir().unwrap();
    let note = projet.path().join("note.txt");
    std::process::Command::new("git").args(["init", "-q"]).current_dir(projet.path()).status().unwrap();
    std::fs::write(&note, "avant\n").unwrap();
    let ecrite = note.clone();
    let banc = Banc::nouveau(Scripte::nouveau("codex", move |_, req| {
        std::fs::write(&ecrite, "agent\n").unwrap();
        Box::pin(async move { repond(&req, &["fait"]) })
    }));
    let mut message = banc.message("écris la note", "m1");
    message["projectRoot"] = json!(projet.path());
    handle_send(&banc.state, &message).await;
    banc.finie("m1").await;

    let fin = banc.evenements("done").pop().unwrap();
    let vise = json!({"eventId":banc.event_id("écris la note"), "turnId":fin["meta"]["turnId"],
        "snapshotSha":fin["checkpoint"]["snapshotSha"]});
    let avant = (banc.state.journal().materialize("fil"), banc.fiche().await);
    banc.fournisseur.s_arrete(|| Err("Historique Codex indisponible".into()));
    let refus = banc.revient(vise.clone()).await;
    assert_eq!((&refus["type"], &refus["message"]), (&json!("error"), &json!("Historique Codex indisponible")));
    assert_eq!((banc.state.journal().materialize("fil"), banc.fiche().await), avant);
    assert_eq!(std::fs::read_to_string(&note).unwrap(), "agent\n");

    banc.fournisseur.s_arrete(|| Ok(None));
    assert_eq!(banc.revient(vise).await["type"], "reverted");
    assert_eq!(std::fs::read_to_string(&note).unwrap(), "avant\n");
    assert!(banc.recit().is_empty());
}

/// Un agent qui ne sait pas s'arrêter là ouvre une session neuve. Il y reçoit ce
/// que le chat garde, une fois, et rien de ce qu'il a perdu.
#[tokio::test]
async fn sans_point_de_reprise_l_historique_garde_repart_en_texte() {
    let (banc, recus) = banc_bavard("opencode");
    banc.dialogue(&["un", "deux"]).await;
    assert_eq!(banc.revient_avant("deux").await["type"], "reverted");
    assert_eq!(banc.session().await, None);
    banc.dialogue(&["trois"]).await;
    let demande = derniere(&recus);
    assert_eq!((demande.session_id, demande.fork), (None, None));
    assert!(demande.prompt.contains("---\nUtilisateur : un\n\nToi : réponse 1\n==="), "{}", demande.prompt);
    assert!(!demande.prompt.contains("deux") && !demande.prompt.contains("réponse 2"), "{}", demande.prompt);
    banc.dialogue(&["quatre"]).await;
    assert!(derniere(&recus).prompt.starts_with("quatre"));
}

/// Un message que l'historique n'a pas : rien ne s'arrête et rien ne s'efface, même
/// si un autre porte le même texte.
#[tokio::test]
async fn un_message_inconnu_n_arrete_ni_n_efface_rien() {
    let (banc, _) = banc_de("claude", |rang, req| {
        Box::pin(async move {
            if rang == 1 {
                jusqu_au_stop(&req).await;
                return rate("s1", "interrupted");
            }
            repond(&req, &["réponse"])
        })
    });
    banc.dialogue(&["un"]).await;
    banc.envoie("deux", "deux").await;
    banc.attends("le second tour", |b| b.fournisseur.appels() == 2).await;
    let avant = banc.recit();
    let refus = banc.revient(json!({"eventId":"jamais vu", "text":"un"})).await;
    assert_eq!(refus["message"], "Message introuvable : l'historique est conservé.", "{refus}");
    assert_eq!((banc.recit(), banc.fournisseur.interruptions.load(Ordering::SeqCst)), (avant, 0));
    assert!(banc.state.harness().is_running("fil").await);
    banc.arrete().await;
}

/// Une bulle que le serveur n'a pas encore confirmée se reconnaît à son texte : de
/// deux messages identiques, c'est le dernier qui part.
#[tokio::test]
async fn de_deux_messages_identiques_c_est_le_dernier_qui_part() {
    let (banc, _) = banc_bavard("claude");
    for id in ["m1", "m2"] {
        banc.envoie("encore", id).await;
        banc.finie(id).await;
    }
    assert_eq!(banc.revient(json!({"text":" encore "})).await["type"], "reverted");
    assert_eq!(banc.recit(), ["> encore", "réponse 1", "[done]"]);
}

/// Un message qui a attendu la fin d'une réponse s'est inscrit deux fois. Revenir
/// avant lui l'enlève des deux endroits, quel que soit celui que l'app connaît.
#[tokio::test]
async fn un_message_qui_a_attendu_s_en_va_entierement() {
    for inscription in [0, 1] {
        let fin = Arc::new(Notify::new());
        let porte = fin.clone();
        let (banc, _) = banc_de("claude", move |rang, req| {
            let porte = porte.clone();
            Box::pin(async move {
                if rang == 0 {
                    porte.notified().await;
                }
                repond(&req, &[&format!("réponse {}", rang + 1)])
            })
        });
        banc.envoie("un", "un").await;
        banc.envoie("deux", "deux").await;
        fin.notify_one();
        banc.finie("deux").await;
        let dernier = banc.evenements("done").pop().unwrap()["meta"]["eventId"].clone();
        let (tous, _) = banc.state.journal().split("fil", CutAt::After(dernier.as_str().unwrap())).unwrap();
        let places: Vec<_> = tous.iter().filter(|event| event["text"] == "deux").collect();
        assert_eq!(places.len(), 2);
        let vise = json!({"eventId":places[inscription]["meta"]["eventId"]});
        assert_eq!(banc.revient(vise).await["type"], "reverted");
        assert_eq!(banc.recit(), ["> un", "réponse 1", "[done]"]);
        assert_eq!(banc.coupes()[0].0, banc.recit(), "l'agent garde la même chose");
    }
}

/// Revenir pendant une réponse l'arrête d'abord, avec le message qui l'attendait.
/// Rien de ce qui finissait encore ne revient.
#[tokio::test]
async fn revenir_pendant_une_reponse_l_arrete_d_abord() {
    let (banc, recus) = banc_de("claude", |rang, req| {
        Box::pin(async move {
            if rang == 1 {
                (req.on_event)(json!({"kind":"text", "text":"début"}));
                jusqu_au_stop(&req).await;
                (req.on_event)(json!({"kind":"error", "message":"interrupted"}));
                return rate("s1", "interrupted");
            }
            repond(&req, &["réponse"])
        })
    });
    banc.dialogue(&["un"]).await;
    banc.envoie("deux", "deux").await;
    banc.attends("le début de la réponse", |b| b.recit().contains(&"début".to_string())).await;
    banc.envoie("trois", "trois").await;
    banc.fournisseur.s_arrete(|| jusqu_a("a1"));
    let depart = Instant::now();
    assert_eq!(banc.revient_avant("deux").await["type"], "reverted");
    assert!(depart.elapsed() < Duration::from_secs(5), "le message en attente a retenu le chat");
    let premier = ["> un", "réponse", "[done]"];
    assert_eq!(banc.recit(), premier);
    banc.attends("les deux envois annulés", |b| ["deux", "trois"].iter().all(|id| b.recu(id) == "cancelled")).await;
    banc.au_repos().await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(banc.recit(), premier);
    banc.dialogue(&["quatre"]).await;
    assert!(derniere(&recus).prompt.starts_with("quatre"), "{}", derniere(&recus).prompt);
}

/// Un message qui allait partir demande l'entrée du chat pendant que le retour la
/// tient : il se retire, au lieu de le bloquer.
#[tokio::test]
async fn un_message_qui_allait_partir_ne_retient_pas_le_retour() {
    let fin = Arc::new(Notify::new());
    let porte = fin.clone();
    let (banc, _) = banc_de("claude", move |rang, req| {
        let porte = porte.clone();
        Box::pin(async move {
            if rang == 1 {
                porte.notified().await;
            }
            repond(&req, &["réponse"])
        })
    });
    banc.dialogue(&["un"]).await;
    banc.envoie("deux", "deux").await;
    banc.attends("la réponse", |b| b.fournisseur.appels() == 2).await;
    banc.envoie("trois", "trois").await;
    banc.fournisseur.s_arrete(|| jusqu_a("a1"));
    let entree = banc.state.harness().entrer("fil").await;
    let retour = banc.revient_avant("deux");
    let suite = async {
        // Le retour se met dans la file, puis « trois » derrière lui.
        tokio::time::sleep(Duration::from_millis(150)).await;
        fin.notify_one();
        tokio::time::sleep(Duration::from_millis(400)).await;
        drop(entree);
    };
    let ensemble = async { tokio::join!(retour, suite).0 };
    let reponse = tokio::time::timeout(Duration::from_secs(8), ensemble).await.expect("le retour est bloqué");
    assert_eq!(reponse["type"], "reverted", "{reponse}");
    assert_eq!(banc.recit(), ["> un", "réponse", "[done]"]);
    banc.attends("l'envoi annulé", |b| b.recu("trois") == "cancelled").await;
}

/// Un message ajouté pendant une réponse en fait partie : revenir avant lui garde le
/// début de la réponse, qui finit là.
#[tokio::test]
async fn revenir_avant_un_message_ajoute_garde_le_debut_de_la_reponse() {
    let pris = Arc::new(Notify::new());
    let prise = pris.clone();
    let banc = Banc::nouveau(Scripte::qui_prend(
        "claude",
        move |_, _| {
            prise.notify_one();
            SteerOutcome::Taken
        },
        move |_, req| {
            let pris = pris.clone();
            Box::pin(async move {
                (req.on_event)(json!({"kind":"text", "text":"début"}));
                pris.notified().await;
                repond(&req, &["suite"])
            })
        },
    ));
    banc.envoie("un", "un").await;
    banc.attends("le début", |b| b.recit().contains(&"début".to_string())).await;
    banc.envoie("deux", "deux").await;
    banc.finie("un").await;
    banc.attends("le message ajouté", |b| b.recu("deux") == "completed").await;
    banc.fournisseur.s_arrete(|| jusqu_a("a1"));
    assert_eq!(banc.revient_avant("deux").await["type"], "reverted");
    assert_eq!(banc.recit(), ["> un", "début", "[done]"]);
    let events = banc.state.journal().materialize("fil");
    let [.., debut, fin] = &events[..] else { panic!("{events:?}") };
    assert_eq!((&fin["meta"]["turnId"], &fin["meta"]["ts"]), (&debut["meta"]["turnId"], &debut["meta"]["ts"]));
    assert_eq!(banc.coupes()[0].0, ["> un", "début"], "la session s'arrête au début de la réponse");
}

/// Une réponse coupée avant que l'agent lise son message : ce message repart avec le
/// suivant, et ce qu'Atelier disait avec lui aussi.
#[tokio::test]
async fn un_message_jamais_lu_repart_avec_ce_qu_il_apportait() {
    let (banc, recus) = banc_de("claude", |rang, req| {
        Box::pin(async move {
            if rang == 0 {
                (req.on_event)(json!({"kind":"error", "message":"réseau coupé", "session":{"unread":["un"]}}));
                return rate("s1", "réseau coupé");
            }
            repond(&req, &["réponse"])
        })
    });
    banc.envoie("un", "un").await;
    banc.attends("l'échec", |b| b.recu("un") == "failed").await;
    banc.au_repos().await;
    let fiche = banc.fiche().await;
    assert_eq!((cle(&fiche, "messagesNonLus"), cle(&fiche, "blocksSeededFor")), (json!(["un"]), Value::Null));
    banc.dialogue(&["deux", "trois"]).await;
    let prompts: Vec<String> = recus.lock().unwrap().iter().map(|req| req.prompt.clone()).collect();
    let apporte = prompts[0].strip_prefix("un").unwrap();
    assert!(!apporte.is_empty() && prompts[1].ends_with(&format!("deux{apporte}")), "{}", prompts[1]);
    assert!(prompts[1].contains("---\nUtilisateur : un\n==="), "{}", prompts[1]);
    assert!(prompts[2].starts_with("trois") && !prompts[2].contains(apporte), "{}", prompts[2]);
    assert!(cle(&banc.fiche().await, "messagesNonLus").is_null());
}

/// La réponse s'affiche finie avant que l'agent ait rendu la main, et le message
/// suivant part aussitôt : il emporte déjà ce qu'elle n'a pas lu.
#[tokio::test]
async fn un_message_manque_repart_meme_avant_la_cloture() {
    let (pris, sortie) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let (prise, porte) = (pris.clone(), sortie.clone());
    let prompts: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
    let trace = prompts.clone();
    let banc = Banc::nouveau(Scripte::qui_prend(
        "claude",
        move |_, _| {
            prise.notify_one();
            SteerOutcome::Taken
        },
        move |rang, req| {
            trace.lock().unwrap().push(req.prompt.clone());
            let (pris, porte) = (pris.clone(), porte.clone());
            Box::pin(async move {
                if rang == 0 {
                    let lier = req.on_session_opened.clone().unwrap();
                    lier("s1".into()).await.unwrap();
                    pris.notified().await;
                    (req.on_event)(json!({"kind":"done", "ok":true, "session":{"unread":["deux"]}}));
                    porte.notified().await;
                    return reussi("s1");
                }
                repond(&req, &["réponse"])
            })
        },
    ));
    banc.envoie("un", "un").await;
    banc.envoie("deux", "deux").await;
    banc.attends("la fin affichée", |b| b.evenements("done").len() == 1).await;
    banc.envoie("trois", "trois").await;
    banc.attends("la réponse suivante", |b| b.recu("trois") == "completed").await;
    sortie.notify_one();
    banc.finie("un").await;
    let prompt = prompts.lock().unwrap()[1].clone();
    assert!(prompt.contains("---\nUtilisateur : deux\n==="), "{prompt}");
    assert!(cle(&banc.fiche().await, "messagesNonLus").is_null(), "la fin tardive ne le remet pas");
}

/// La consigne du chat a changé entre les deux messages. L'agent, revenu avant le
/// second, suit encore l'ancienne : la nouvelle lui est redite, une fois.
#[tokio::test]
async fn la_consigne_changee_depuis_est_redite() {
    let (banc, recus) = banc_bavard("claude");
    let consigne = |texte: &str| json!({"id":"fil", "provider":"claude", "consigne":{"id":"c", "texte":texte}});
    let regle = |fiche: Value| async { banc.state.threads().lock().await.upsert(fiche, false).unwrap() };
    regle(consigne("Réponds en une phrase.")).await;
    banc.dialogue(&["un"]).await;
    regle(consigne("Réponds en détail.")).await;
    banc.dialogue(&["deux"]).await;
    assert!(derniere(&recus).prompt.contains("Réponds en détail."));
    banc.fournisseur.s_arrete(|| jusqu_a("a1"));
    assert_eq!(banc.revient_avant("deux").await["type"], "reverted");
    let connue = json!({"session":"s1", "texte":"Réponds en une phrase."});
    assert_eq!(cle(&banc.fiche().await, "consigneClaude"), connue);
    banc.dialogue(&["trois"]).await;
    assert!(derniere(&recus).prompt.contains("Réponds en détail."), "{}", derniere(&recus).prompt);
    banc.dialogue(&["quatre"]).await;
    assert!(!derniere(&recus).prompt.contains("Réponds en détail."));
}

/// Une branche tirée de la dernière phrase d'une réponse en garde la fin ; tirée
/// d'une phrase du milieu, elle s'arrête là. Le chat d'origine ne change pas.
#[tokio::test]
async fn une_branche_s_arrete_ou_on_l_a_tiree() {
    let (banc, recus) = banc_de("claude", |rang, req| {
        let n = rang + 1;
        Box::pin(async move { repond(&req, &[&format!("je regarde {n}"), &format!("voilà {n}")]) })
    });
    banc.dialogue(&["un", "deux"]).await;
    banc.fournisseur.s_arrete(|| jusqu_a("a1"));
    let avant = (banc.state.journal().materialize("fil"), banc.fiche().await);
    let second = ["> deux", "je regarde 2", "voilà 2", "[done]"];
    let milieu = [&["voilà 1", "[done]"][..], &second].concat();
    let cas = [
        ("voilà 1", coupe(&["> un", "je regarde 1", "voilà 1", "[done]"], &second, true), vec!["> un", "je regarde 1", "voilà 1", "[done]"]),
        ("je regarde 1", coupe(&["> un", "je regarde 1"], &milieu, true), vec!["> un", "je regarde 1", "[done]"]),
    ];
    let mut bus = banc.state.subscribe_bus();
    for (rang, (phrase, coupee, montre)) in cas.into_iter().enumerate() {
        let branche = format!("branche {rang}");
        assert_eq!(banc.bifurque(&branche, banc.event_id(phrase)).await[0]["type"], "threads");
        assert_eq!(banc.coupes()[rang], coupee);
        assert_eq!(banc.recit_de(&branche), montre);
        assert!(relit(&mut bus, &branche));
        let fiche = banc.fiche_de(&branche).await.unwrap();
        assert_eq!((fiche.session_id.as_deref(), cle(&fiche, "forkAt")), (Some("s1"), json!("a1")));
    }
    let mut suite = banc.message("suite", "suite");
    suite["threadId"] = json!("branche 1");
    handle_send(&banc.state, &suite).await;
    banc.attends("la réponse de la branche", |b| b.recu("suite") == "completed").await;
    let demande = derniere(&recus);
    assert_eq!((demande.session_id.as_deref(), demande.fork.is_some()), (Some("s1"), true));
    assert!(demande.prompt.starts_with("suite"), "{}", demande.prompt);
    banc.attends("la copie", |b| b.recit_de("branche 1").len() == 7).await;
    assert_eq!((banc.state.journal().materialize("fil"), banc.fiche().await), avant);
}

/// Sans phrase choisie, la branche prend tout. Une phrase inconnue ou un autre chat
/// déjà là : rien ne se crée, et rien ne s'écrase.
#[tokio::test]
async fn une_branche_impossible_ne_laisse_rien_derriere_elle() {
    let (banc, _) = banc_bavard("claude");
    banc.dialogue(&["un", "deux"]).await;
    assert_eq!(banc.bifurque("entière", Value::Null).await[0]["type"], "threads");
    assert_eq!(banc.recit_de("entière"), banc.recit());

    let refus = banc.bifurque("perdue", json!("jamais vue")).await;
    assert!(refus[0]["message"].as_str().unwrap().starts_with("La branche n'a pas été créée : "), "{refus:?}");
    assert!(banc.fiche_de("perdue").await.is_none() && !banc.state.journal().has_journal("perdue"));

    let avant = (banc.recit(), banc.fiche().await);
    let refus = banc.bifurque("fil", banc.event_id("un")).await;
    assert_eq!(refus[0]["type"], "error", "{refus:?}");
    assert_eq!((banc.recit(), banc.fiche().await), avant);
}

/// La connexion est tombée avant la réponse et l'app redemande la même branche :
/// elle existe, et ce qui s'y est dit depuis reste.
#[tokio::test]
async fn la_meme_branche_demandee_deux_fois_ne_se_refait_pas() {
    let (banc, _) = banc_bavard("claude");
    banc.dialogue(&["un", "deux"]).await;
    let ici = banc.event_id("réponse 1");
    banc.bifurque("branche", ici.clone()).await;
    let mut suite = banc.message("suite", "suite");
    suite["threadId"] = json!("branche");
    handle_send(&banc.state, &suite).await;
    banc.attends("la réponse de la branche", |b| b.recu("suite") == "completed").await;
    let avant = (banc.recit_de("branche"), banc.fiche_de("branche").await);

    assert_eq!(banc.bifurque("branche", ici).await[0]["type"], "threads");
    assert_eq!((banc.recit_de("branche"), banc.fiche_de("branche").await), avant);
}

/// L'agent ne peut pas copier sa session : la branche se crée quand même, avec
/// l'historique en texte.
#[tokio::test]
async fn une_branche_que_l_agent_refuse_garde_l_historique() {
    let (banc, recus) = banc_bavard("codex");
    banc.dialogue(&["un", "deux"]).await;
    banc.fournisseur.s_arrete(|| Err("Historique Codex indisponible".into()));
    assert_eq!(banc.bifurque("branche", banc.event_id("réponse 1")).await[0]["type"], "threads");
    assert_eq!(banc.fiche_de("branche").await.unwrap().session_id, None);
    let mut suite = banc.message("suite", "suite");
    suite["threadId"] = json!("branche");
    handle_send(&banc.state, &suite).await;
    banc.attends("la réponse de la branche", |b| b.recu("suite") == "completed").await;
    let prompt = derniere(&recus).prompt;
    assert!(prompt.contains("---\nUtilisateur : un\n\nToi : réponse 1\n===") && !prompt.contains("deux"), "{prompt}");
}

/// L'objectif suit le chat : gardé avec la session s'il n'a pas changé depuis,
/// retiré sinon. Une branche ne poursuit pas celui de l'original.
#[tokio::test]
async fn l_objectif_suit_le_chat() {
    let objectif = |nom: &str| json!({"kind":"goal", "cleared":false, "goal":{"objective":nom, "status":"active"}});
    for (depuis, session, reste) in [
        (None, true, true),
        (Some("finir"), true, true),
        (Some("autre"), true, false),
        (None, false, false),
    ] {
        let (banc, recus) = banc_bavard("codex");
        banc.dialogue(&["un"]).await;
        crate::goals::emit(&banc.state, "fil", objectif("finir")).await;
        banc.dialogue(&["deux"]).await;
        if let Some(nom) = depuis {
            crate::goals::emit(&banc.state, "fil", objectif(nom)).await;
        }
        banc.fournisseur.s_arrete(move || if session { jusqu_a("t1") } else { Ok(None) });
        banc.bifurque("branche", banc.event_id("réponse 1")).await;
        assert!(crate::goals::dernier(&banc.state, "branche").await.is_null());
        assert_eq!(banc.revient_avant("deux").await["type"], "reverted");
        let montre = crate::goals::dernier(&banc.state, "fil").await["objective"].clone();
        assert_eq!(montre, if reste { json!("finir") } else { Value::Null }, "{depuis:?}, session gardée : {session}");
        banc.dialogue(&["trois"]).await;
        assert_eq!(derniere(&recus).fork.map(|fork| fork.goal), session.then_some(reste));
    }
}

/// Un objectif ou une compaction demandés avant que la copie soit faite ne touchent
/// jamais la session d'origine : la copie se fait d'abord.
#[tokio::test]
async fn une_commande_ne_touche_pas_la_session_d_origine() {
    for (geste, commande) in [("goalGet", None), ("goalClear", None), ("goalSet", Some("goalSet")), ("codexCompact", Some("compact"))] {
        let (banc, _) = banc_bavard("codex");
        banc.dialogue(&["un", "deux"]).await;
        banc.fournisseur.s_arrete(|| jusqu_a("t1"));
        assert_eq!(banc.revient_avant("deux").await["type"], "reverted");
        banc.fournisseur.obeit(|nom| Ok(if nom == "fork" { json!({"sessionId":"copie"}) } else { Value::Null }));
        let reponse = banc.demande(json!({"type":geste, "threadId":"fil", "objective":"finir"})).await;
        assert!(reponse.is_empty(), "{geste} : {reponse:?}");
        let commandes = banc.fournisseur.commandes.lock().unwrap().clone();
        let faites: Vec<_> = commandes.iter().map(|(nom, params)| (nom.as_str(), params["sessionId"].as_str().unwrap())).collect();
        let fiche = banc.fiche().await;
        let Some(commande) = commande else {
            assert!(faites.is_empty(), "{geste} : {faites:?}");
            assert_eq!(cle(&fiche, "forkPending"), true);
            continue;
        };
        assert_eq!(faites, [("fork", "s1"), (commande, "copie")]);
        assert_eq!(commandes[0].1["at"], "t1");
        assert_eq!((fiche.session_id.as_deref(), cle(&fiche, "forkPending")), (Some("copie"), json!(false)));
    }
}
