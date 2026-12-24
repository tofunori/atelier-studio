//! Un message ajouté pendant une réponse, et ce qu'il devient si elle échoue ou si
//! un Stop la coupe.

use super::*;
use crate::claude_droits::verrou;
use crate::faux_claude::{choix, message, Chat};
use crate::traits::{Provider, SteerOutcome, SteerRequest};
use std::sync::{Arc, Mutex};

/// Chaque texte dit où en est la session, et quels messages elle contient : de
/// quoi la reprendre à cet endroit.
#[tokio::test]
async fn chaque_texte_dit_ou_en_est_la_session() {
    let chat = Chat::nouveau("normal");
    let etapes = json!([["dit", "Un"], ["attend", "ajout"], ["Read", chat.dedans("a")], ["dit", "Deux"]]);
    let (fin, _) = tokio::join!(chat.joue(etapes, |_| {}, |_, _| choix("deny")), chat.ajoute(json!([]), "ajout"));
    assert!(fin.ok, "{:?}", fin.error);
    let marques: Vec<Value> = chat.du_genre("text").iter().map(|texte| texte["session"].clone()).collect();
    assert_eq!(marques, [json!({"at": "ligne-1", "read": ["m1"]}), json!({"at": "ligne-4", "read": ["m1", "m2"]})]);
    assert_eq!(chat.fin()["session"], json!({"at": "ligne-4", "read": ["m1", "m2"], "unread": []}));
}

/// La réponse échoue, et le CLI répond quand même au message qui attendait : la
/// raison se dit, puis le même tour continue sous les yeux de la personne.
#[tokio::test]
async fn un_echec_laisse_la_place_au_message_qui_attendait() {
    let chat = Chat::nouveau("normal");
    let etapes = json!([["attend", "ajout"], ["echec", "400 refus"]]);
    let (fin, _) = tokio::join!(chat.joue(etapes, |_| {}, |_, _| choix("deny")), chat.ajoute(json!([["dit", "Kiwi"]]), "ajout"));
    assert!(fin.ok, "{:?}", fin.error);
    let avis: Vec<Value> = chat.du_genre("tool").iter().filter(|ev| ev["name"] == "__notice").map(|ev| ev["detail"].clone()).collect();
    assert_eq!(avis, ["La réponse a échoué : API Error: 400 refus"]);
    assert_eq!(chat.du_genre("text").last().unwrap()["text"], "Kiwi");
    assert_eq!(chat.fin()["session"]["unread"], json!([]));

    // Sans message qui attend, elle échoue tout simplement.
    let chat = Chat::nouveau("normal");
    let fin = chat.joue(json!([["echec", "400 refus"]]), |_| {}, |_, _| choix("deny")).await;
    assert_eq!(fin.error.as_deref(), Some("API Error: 400 refus"));
    assert_eq!(chat.fin()["session"]["unread"], json!([]), "le modèle a refusé, mais la session a le message");
}

/// Après un Stop, le CLI répondrait encore au message qui attend, sans que rien
/// le montre. Il lui est retiré, et la fin dit qu'il reste à donner.
#[tokio::test]
async fn un_stop_retire_au_cli_le_message_qui_attendait() {
    // Un CLI trop ancien ne sait pas le rendre : il est arrêté avant d'y répondre.
    for variante in ["normal", "ancien"] {
        let chat = Chat::nouveau(variante);
        let apres = Arc::new(Mutex::new(None));
        let note = Arc::clone(&apres);
        let debut = std::time::Instant::now();
        let fin = chat
            .joue(json!([["Bash", "calcul"]]), |_| {}, move |_, provider| {
                let note = Arc::clone(&note);
                Box::pin(async move {
                    let ajout = SteerRequest { message_id: "m2".into(), ..message(json!([["dit", "En cachette"]])) };
                    assert_eq!(provider.steer(&ajout).await, SteerOutcome::Taken);
                    tokio::spawn(async move {
                        assert!(provider.interrupt("chat").await);
                        *verrou(&note) = Some(provider.steer(&message(json!([]))).await);
                    });
                    std::future::pending().await
                })
            })
            .await;
        assert_eq!(fin.error.as_deref(), Some("interrupted"), "{variante}");
        assert!(debut.elapsed() < std::time::Duration::from_secs(2), "{variante} : l'arrêt n'attend personne");
        assert_eq!(chat.fin()["session"]["unread"], json!(["m2"]), "{variante}");
        assert_eq!(chat.du_genre("text"), Vec::<Value>::new());
        if variante == "normal" {
            assert_eq!(chat.pris().len(), 1, "{:?}", chat.pris());
        }
        assert_eq!(*verrou(&apres), Some(SteerOutcome::NoTurn), "un message d'après le Stop ouvre la réponse suivante");
    }
}
