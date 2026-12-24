//! Les messages qui commencent par « / » (vérifié avec la CLI 1.19.6).
//!
//! OpenCode les prend tous pour des commandes : il lance celles qu'il connaît et
//! jette les autres sans un mot, « /Users/moi/figure.py que fait-il ? » compris.
//! Une commande part donc seule, avec ce qu'Atelier ajoute au message donné juste
//! avant ; tout autre texte part avec un mot devant.

use crate::acp_session::{command_name, not_a_command};
use crate::opencode_server::LocalServer;
use crate::traits::{SendRequest, SlashMessage};
use serde_json::{json, Value};

/// OpenCode la comprend, mais ne l'annonce pas.
const COMPACT: &str = "compact";

/// Les commandes d'un dossier, pour le menu « / ».
pub(crate) async fn list(server: &LocalServer, directory: &str) -> reqwest::Result<Vec<Value>> {
    let announced = server.commands(directory).await?;
    let announced = announced.into_iter().map(|command| json!({"name": command.name, "description": command.description}));
    Ok([json!({"name": COMPACT})].into_iter().chain(announced).collect())
}

/// Ce qui part à OpenCode pour ce message.
pub(crate) async fn text(server: Option<&LocalServer>, sid: &str, directory: &str, req: &SendRequest) -> String {
    if let (Some(server), Some(slash)) = (server, &req.slash) {
        match prepare_command(server, sid, directory, slash).await {
            Ok(true) => return slash.typed.clone(),
            Ok(false) => {}
            // Rien ne se perd : la commande part comme du texte, avec le reste.
            Err(error) => eprintln!("[opencode] commande envoyée comme un texte : {error}"),
        }
    }
    match command_name(&req.prompt) {
        Some(_) => not_a_command(&req.prompt),
        None => req.prompt.clone(),
    }
}

/// `true` : c'est une commande, et la session a déjà reçu ce qui l'accompagne.
async fn prepare_command(server: &LocalServer, sid: &str, directory: &str, slash: &SlashMessage) -> reqwest::Result<bool> {
    let name = command_name(&slash.typed).unwrap_or("");
    if name != COMPACT && !server.commands(directory).await?.iter().any(|command| command.name == name) {
        return Ok(false);
    }
    if !slash.added.trim().is_empty() {
        server.add(sid, directory, &slash.added).await?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::opencode_server::tests::Station;

    fn message(typed: &str, added: &str) -> SendRequest {
        let slash = SlashMessage { typed: typed.into(), added: added.into() };
        SendRequest { prompt: format!("{added}{typed}"), slash: Some(slash), ..Default::default() }
    }

    fn commands() -> Value {
        json!([
            {"name": "essai", "description": "Un essai", "source": "command", "template": "Fais ceci : $ARGUMENTS"},
            {"name": "neige", "source": "skill", "template": ""},
        ])
    }

    #[tokio::test]
    async fn une_commande_part_seule_apres_ce_qui_l_accompagne() {
        let (station, port) = Station::open().await;
        let server = LocalServer::at(&port).unwrap();
        let requests = tokio::spawn(async move {
            [station.answers(&commands()).await, station.answers(&json!({"info": {}, "parts": []})).await]
        });
        let req = message("/essai un   deux\ntrois", "<contexte>albédo</contexte>\n");
        assert_eq!(text(Some(&server), "ses_a", "/p/névé", &req).await, "/essai un   deux\ntrois");
        let [listed, added] = requests.await.unwrap();
        assert!(listed.starts_with("GET /command?directory=%2Fp%2Fn%C3%A9v%C3%A9 "), "{listed}");
        assert!(added.starts_with("POST /session/ses_a/message?directory=%2Fp%2Fn%C3%A9v%C3%A9 "), "{added}");
        let body: Value = serde_json::from_str(added.split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(body, json!({"noReply": true, "parts": [{"type": "text", "text": "<contexte>albédo</contexte>\n"}]}));
    }

    #[tokio::test]
    async fn une_commande_nue_ne_demande_rien_de_plus() {
        let (station, port) = Station::open().await;
        let server = LocalServer::at(&port).unwrap();
        // `compact` se comprend sans être annoncée : aucune question au serveur.
        assert_eq!(text(Some(&server), "ses_a", "/p", &message("/compact", "")).await, "/compact");
        let listed = tokio::spawn(async move { station.answers(&commands()).await });
        assert_eq!(text(Some(&server), "ses_a", "/p", &message(" /neige", " \n")).await, " /neige");
        listed.await.unwrap();
    }

    #[tokio::test]
    async fn un_texte_qui_n_est_pas_une_commande_n_est_jamais_jete() {
        for typed in ["/Users/moi/figure.py que fait ce fichier ?", "/ essai", "/essais", "//essai"] {
            let (station, port) = Station::open().await;
            let server = LocalServer::at(&port).unwrap();
            let listed = tokio::spawn(async move { station.answers(&commands()).await });
            let sent = text(Some(&server), "ses_a", "/p", &message(typed, "")).await;
            assert_eq!(sent, format!("User message:\n{typed}"));
            listed.await.unwrap();
        }
        // Précédé d'autre chose, il ne passe pour rien d'autre que lui-même.
        let (station, port) = Station::open().await;
        let server = LocalServer::at(&port).unwrap();
        let listed = tokio::spawn(async move { station.answers(&commands()).await });
        let sent = text(Some(&server), "ses_a", "/p", &message("/tmp/a.py ?", "<contexte/>\n")).await;
        assert_eq!(sent, "<contexte/>\n/tmp/a.py ?");
        listed.await.unwrap();
    }

    #[tokio::test]
    async fn une_question_rapide_ou_un_agent_qui_ecrit_un_chemin_sont_lus() {
        let bare = |prompt: &str| SendRequest { prompt: prompt.into(), ..Default::default() };
        assert_eq!(text(None, "ses_a", "/p", &bare("/tmp/a.py ?")).await, "User message:\n/tmp/a.py ?");
        assert_eq!(text(None, "ses_a", "/p", &bare("Bonjour /tmp")).await, "Bonjour /tmp");
    }

    /// Sans serveur local, ou s'il refuse le texte qui accompagne la commande,
    /// le message part entier.
    #[tokio::test]
    async fn un_serveur_muet_ne_perd_rien() {
        let whole = "<contexte/>\n/essai un";
        assert_eq!(text(None, "ses_a", "/p", &message("/essai un", "<contexte/>\n")).await, whole);
        let (station, port) = Station::open().await;
        let server = LocalServer::at(&port).unwrap();
        let requests = tokio::spawn(async move {
            station.answers(&commands()).await;
            station.refuses().await;
        });
        assert_eq!(text(Some(&server), "ses_a", "/p", &message("/essai un", "<contexte/>\n")).await, whole);
        requests.await.unwrap();
    }

    #[tokio::test]
    async fn le_menu_annonce_aussi_la_compaction() {
        let (station, port) = Station::open().await;
        let server = LocalServer::at(&port).unwrap();
        let listed = tokio::spawn(async move { station.answers(&commands()).await });
        let expected = json!([
            {"name": "compact"},
            {"name": "essai", "description": "Un essai"},
            {"name": "neige", "description": null},
        ]);
        assert_eq!(json!(list(&server, "/p").await.unwrap()), expected);
        listed.await.unwrap();
    }
}
