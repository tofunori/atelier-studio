//! Revenir avant un message, le modifier, ou tirer une branche d'un chat : la
//! session de l'agent s'arrête au même endroit que la conversation. Quand il ne
//! sait pas le faire, elle est oubliée, et l'historique gardé repart en texte avec
//! le message suivant.

use super::threads::{checkpoint_event, checkpoint_scope, revert_needs_confirm, set_aside_if_confirmed};
use super::*;
use atelier_providers::{identity, Cut, Resume};
use atelier_store::{CutAt, HarnessJournal, Thread};
use std::collections::HashSet;
use std::time::{Duration, Instant};
use tokio::sync::OwnedMutexGuard;

const INTROUVABLE: &str = "Message introuvable : l'historique est conservé.";
/// Ce qu'on laisse à un agent pour s'arrêter avant de renoncer à revenir.
const ARRET: Duration = Duration::from_secs(30);

pub(super) async fn handle_revert(state: &AppState, msg: &Value) -> Vec<String> {
    let thread_id = msg["threadId"].as_str().unwrap_or("");
    let refus = |raison: &str| vec![err_thread(thread_id, raison)];
    let Some(thread) = fiche_de(state, thread_id).await else {
        return refus("Ce chat n'existe plus.");
    };
    let fichiers_seuls = msg["scope"] == "files";
    let vise = if fichiers_seuls { None } else { message_vise(state, thread_id, msg).await };
    // Un refus laisse le chat et les fichiers exactement comme ils sont : rien ne
    // s'arrête ni ne s'écrit avant de savoir où revenir.
    if !fichiers_seuls && vise.is_none() {
        return refus(INTROUVABLE);
    }
    let scope = if fichiers_seuls { "files" } else { "thread" };
    if let Some(reply) = revert_needs_confirm(state, msg, thread_id, &thread.project_root, scope).await {
        return reply;
    }
    let Some(vise) = vise else {
        if !msg["snapshotSha"].is_string() {
            return refus("checkpoint introuvable");
        }
        return match remettre_les_fichiers(state, msg, &thread).await {
            Ok(mis_de_cote) => vec![json_msg(json!({
                "type":"reverted", "threadId":thread_id, "scope":"files",
                "snapshotSha":msg["snapshotSha"], "setAsideTo":mis_de_cote,
            }))],
            Err(reply) => reply,
        };
    };
    let Some(_entree) = tenir_au_repos(state, thread_id).await else {
        let agent = crate::agent_mcp::provider_label(&thread.provider);
        return refus(&format!("{agent} ne s'est pas arrêté : l'historique est conservé."));
    };
    // La fin de la réponse a pu changer sa session.
    let Some(thread) = fiche_de(state, thread_id).await else {
        return refus("Ce chat n'existe plus.");
    };
    let (fil, ici) = (thread_id.to_string(), vise.clone());
    let Some((garde, retire)) = du_journal(state, move |journal| journal.split(&fil, CutAt::Before(&ici))).await else {
        return refus(INTROUVABLE);
    };
    let reprise = match session_arretee(state, &thread, &garde, &retire, false).await {
        Ok(reprise) => reprise,
        Err(raison) => return refus(&raison),
    };
    let mis_de_cote = match remettre_les_fichiers(state, msg, &thread).await {
        Ok(mis_de_cote) => mis_de_cote,
        Err(reply) => return reply,
    };
    let mut fiche = json!({"id": thread_id});
    noter_la_session(&mut fiche, &thread, &garde, reprise.as_ref());
    let avant = valeurs_d_avant(&thread, &fiche);
    if let Err(error) = state.threads().lock().await.upsert_durable(fiche, false) {
        return refus(&error.to_string());
    }
    let objectif_perdu = perd_son_objectif(&garde, &retire, reprise.as_ref());
    let fil = thread_id.to_string();
    let raccourci = du_journal(state, move |journal| {
        journal.truncate_from(&fil, &vise).then(|| {
            let deja_repondue = |carte: &Value| retire.iter().any(|event| event["requestId"] == carte["requestId"]);
            crate::send::finir_la_reponse_coupee(journal, &fil, deja_repondue);
        })
    })
    .await;
    if raccourci.is_none() {
        if let Err(error) = state.threads().lock().await.upsert_durable(avant, true) {
            tracing::warn!(thread_id, %error, "session du chat non rétablie");
        }
        return refus("L'historique n'a pas pu être raccourci, il reste comme avant.");
    }
    if objectif_perdu {
        crate::goals::retirer(state, thread_id).await;
    }
    historique_change(state, thread_id);
    let mut replies = vec![json_msg(json!({
        "type":"reverted", "threadId":thread_id, "scope":"thread", "setAsideTo":mis_de_cote,
    }))];
    replies.extend(broadcast_threads(state).await);
    replies
}

pub(super) async fn handle_fork_thread(state: &AppState, msg: &Value) -> Vec<String> {
    let (Some(from), Some(new_id)) = (texte_de(msg, "fromThreadId"), texte_de(msg, "newThreadId")) else {
        return vec![err("fork: fromThreadId et newThreadId requis")];
    };
    let Some(src) = fiche_de(state, &from).await else {
        return vec![err("Ce chat n'existe plus : la branche n'a pas été créée.")];
    };
    // La même demande, repartie après une coupure : la branche existe déjà.
    let deja = fiche_de(state, &new_id).await.and_then(|branche| branche.extra.get("fork").cloned());
    if deja.is_some_and(|fork| fork["parentThreadId"] == from) {
        return broadcast_threads(state).await;
    }
    // La bifurcation est une donnée du fil, pas un caractère dans son nom :
    // préfixer le titre l'accumulait à chaque fork de fork (« ⑂ ⑂ ⑂ … ») et
    // rognait la largeur utile de la barre latérale. La branche reprend donc
    // le titre de la source tel quel, et porte sa profondeur dans `fork`.
    let profondeur = src.extra.get("fork").and_then(|fork| fork["depth"].as_u64()).unwrap_or(0) + 1;
    let mut fiche = json!({
        "id": new_id,
        "projectRoot": src.project_root,
        "provider": src.provider,
        "title": if src.title.is_empty() { "fork" } else { src.title.as_str() },
        "fork": {"parentThreadId": from, "depth": profondeur, "forkedAt": iso_now()},
        "status": "idle",
    });
    crate::thread_settings::transmettre(&src, &mut fiche);
    let copiee = state.journal().has_journal(&from);
    let (garde, retire) = if copiee {
        let (source, branche, voulu) = (from.clone(), new_id.clone(), texte_de(msg, "eventId"));
        let copie = du_journal(state, move |journal| {
            let (jusque, garde, retire) = jusqu_ou(journal, &source, voulu.as_deref())?;
            journal.copy_thread(&source, &branche, Some(&jusque)).then(|| {
                // Personne n'attend dans la branche une réponse demandée à la source.
                crate::send::finir_la_reponse_coupee(journal, &branche, |_| true);
                (garde, retire)
            })
        });
        let Some(moities) = copie.await else {
            return vec![err("La branche n'a pas été créée : l'historique jusqu'à ce message n'a pas pu être copié.")];
        };
        moities
    } else {
        Default::default()
    };
    // Une session reprise d'ailleurs : seul l'écran en connaît l'histoire.
    let montre = msg["contextEvents"].as_array().filter(|_| !copiee);
    if let Some(texte) = montre.and_then(|dits| crate::send::historique_en_texte(dits, None, None)) {
        fiche["forkContext"] = json!(texte);
    } else {
        let reprise = session_arretee(state, &src, &garde, &retire, true).await.unwrap_or_else(|raison| {
            tracing::info!(provider = %src.provider, raison, "la branche reprend l'historique en texte");
            None
        });
        noter_la_session(&mut fiche, &src, &garde, reprise.as_ref());
    }
    if let Err(error) = state.threads().lock().await.upsert(fiche, false) {
        if copiee {
            state.journal().delete_thread(&new_id);
        }
        return vec![err(error)];
    }
    // L'objectif reste au chat d'origine : la branche ne le poursuit pas à sa place.
    if src.provider == "codex" && !crate::goals::dernier(state, &new_id).await.is_null() {
        crate::goals::retirer(state, &new_id).await;
    }
    historique_change(state, &new_id);
    broadcast_threads(state).await
}

fn texte_de(msg: &Value, cle: &str) -> Option<String> {
    msg[cle].as_str().filter(|texte| !texte.is_empty()).map(str::to_string)
}

fn event_id(event: &Value) -> Option<&str> {
    event.pointer("/meta/eventId").and_then(Value::as_str)
}

async fn fiche_de(state: &AppState, thread_id: &str) -> Option<Thread> {
    state.threads().lock().await.get(thread_id).cloned()
}

/// Un travail sur les fichiers de l'historique, hors du fil réseau.
async fn du_journal<T: Send + 'static>(
    state: &AppState,
    travail: impl FnOnce(&HarnessJournal) -> Option<T> + Send + 'static,
) -> Option<T> {
    let journal = state.journal().clone();
    crate::ws_dispatch::blocking(move || travail(&journal)).await.ok().flatten()
}

/// Qui montre ce chat relit son historique : le sien n'est plus le bon.
fn historique_change(state: &AppState, thread_id: &str) {
    state.publish(json_msg(json!({"type":"historyChanged", "threadId":thread_id})));
}

/// L'événement du message où revenir, à sa dernière place : un message qui a
/// attendu son tour s'est inscrit plusieurs fois. Une bulle que le serveur n'a pas
/// encore confirmée se reconnaît à son texte.
async fn message_vise(state: &AppState, thread_id: &str, msg: &Value) -> Option<String> {
    let (fil, voulu, texte) = (thread_id.to_string(), texte_de(msg, "eventId"), msg["text"].clone());
    du_journal(state, move |journal| {
        let events = journal.materialize(&fil);
        let mut messages = events.iter().rev().filter(|event| event["kind"] == "user");
        let vise = match voulu.as_deref() {
            Some(voulu) => {
                let (garde, retire) = journal.split(&fil, CutAt::Before(voulu))?;
                let message = identity(garde.iter().chain(&retire).find(|event| event_id(event) == Some(voulu))?)?;
                messages.find(|event| identity(event).as_deref() == Some(&message))?
            }
            None => messages.find(|event| event["text"].as_str().map(str::trim) == texte.as_str().map(str::trim))?,
        };
        event_id(vise).map(str::to_string)
    })
    .await
}

/// Où la branche s'arrête, et ce qu'elle garde ou laisse : à l'événement choisi, ou
/// à la fin de sa réponse quand plus rien ne s'y dit après lui.
fn jusqu_ou(journal: &HarnessJournal, fil: &str, voulu: Option<&str>) -> Option<(String, Vec<Value>, Vec<Value>)> {
    let couper = |id: &str| journal.split(fil, CutAt::After(id)).map(|(garde, retire)| (id.to_string(), garde, retire));
    let Some(voulu) = voulu else {
        let events = journal.materialize(fil);
        let dernier = events.iter().max_by_key(|event| event.pointer("/meta/sequence").and_then(Value::as_u64))?;
        return couper(event_id(dernier)?);
    };
    let choisi = couper(voulu)?;
    let tour = choisi.1.iter().find(|event| event_id(event) == Some(voulu))?["meta"]["turnId"].clone();
    let fin = choisi.2.iter().find(|event| crate::send::fin::est_une_fin(event) && event["meta"]["turnId"] == tour);
    let Some(entier) = fin.and_then(event_id).and_then(couper) else { return Some(choisi) };
    let parle = |event: &Value| matches!(event["kind"].as_str(), Some("user" | "text" | "proposed_plan" | "agent_message"));
    let suite = entier.1.iter().skip_while(|event| event_id(event) != Some(voulu)).skip(1);
    Some(if suite.into_iter().any(parle) { choisi } else { entier })
}

/// Le chat au repos, et son entrée tenue : rien ne s'y ouvre avant la fin du geste.
/// `None` quand son agent ne rend pas la main.
async fn tenir_au_repos(state: &AppState, thread_id: &str) -> Option<OwnedMutexGuard<()>> {
    let limite = Instant::now() + ARRET;
    loop {
        let entree = state.harness().entrer(thread_id).await;
        if !occupe(state, thread_id).await {
            return Some(entree);
        }
        // Un message qui attend passe par cette entrée pour se retirer.
        drop(entree);
        crate::send::arreter(state, thread_id, None).await;
        while occupe(state, thread_id).await {
            if Instant::now() >= limite {
                return None;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }
}

/// Une réponse court, ou sa fin s'écrit encore, ou des messages attendent.
async fn occupe(state: &AppState, thread_id: &str) -> bool {
    state.harness().is_running(thread_id).await || state.harness().occupe(thread_id).await
}

/// Où la session du chat s'arrête avec lui ; `None` quand il faut l'oublier.
async fn session_arretee(
    state: &AppState,
    thread: &Thread,
    garde: &[Value],
    retire: &[Value],
    branche: bool,
) -> Result<Option<Resume>, String> {
    let session = thread.session_id.as_deref().filter(|session| !session.is_empty());
    let Some((session, provider)) = session.zip(state.provider(&thread.provider)) else {
        return Ok(None);
    };
    // Tant que sa copie n'est pas faite, la session de ce chat est celle d'un autre.
    let branch = branche || crate::copie::en_attente(thread).is_some();
    provider.session_until(session, &Cut { kept: garde, removed: retire, branch }).await
}

/// Dans la fiche : la session qui continue ce qui est gardé, ou aucune. Ce
/// qu'Atelier avait dit à l'agent lui sera redit, le retour a pu l'emporter.
fn noter_la_session(fiche: &mut Value, thread: &Thread, garde: &[Value], reprise: Option<&Resume>) {
    fiche["sessionId"] = json!(reprise.map(|reprise| &reprise.session_id));
    fiche["forkContext"] = Value::Null;
    crate::copie::noter(fiche, reprise.and_then(|reprise| reprise.fork.as_ref()));
    crate::send::redire_les_semis(fiche);
    match reprise {
        Some(reprise) => {
            let messages: HashSet<String> = garde.iter().filter_map(identity).collect();
            crate::send::noter_ce_qui_manque(fiche, thread, |id| messages.contains(id), &reprise.missing);
        }
        // Tout repartira en texte, le rôle d'un chat délégué aussi.
        None => {
            crate::send::noter_ce_qui_manque(fiche, thread, |_| false, &[]);
            fiche["agentContextSeededAt"] = Value::Null;
        }
    }
    if thread.provider == "claude" {
        fiche["consigneClaude"] = json!(reprise.map(|reprise| json!({
            "session": reprise.session_id,
            "texte": consigne_connue(garde, &reprise.missing),
        })));
    }
}

/// La consigne que l'agent suivait à cet endroit : la dernière qui lui soit arrivée
/// avec un message.
fn consigne_connue(garde: &[Value], jamais_lus: &[String]) -> Value {
    garde
        .iter()
        .rev()
        .filter(|event| event["context"]["version"] == 1 && event["context"]["consigneDeferred"] != true)
        .find(|event| identity(event).is_none_or(|id| !jamais_lus.contains(&id)))
        .map_or(Value::Null, |event| event["context"]["consigne"].clone())
}

/// Ce que la fiche portait à la place de `fiche`, pour y revenir.
fn valeurs_d_avant(thread: &Thread, fiche: &Value) -> Value {
    let avant = serde_json::to_value(thread).unwrap_or_default();
    let cles = fiche.as_object().into_iter().flatten().map(|(cle, _)| cle);
    cles.map(|cle| (cle.clone(), avant[cle].clone())).collect()
}

/// L'objectif que le chat montre encore n'est plus celui de la session : elle est
/// oubliée, ou il a changé dans ce qui s'en va.
fn perd_son_objectif(garde: &[Value], retire: &[Value], reprise: Option<&Resume>) -> bool {
    let dernier = |events: &[Value]| events.iter().rev().find(|event| event["kind"] == "goal").map(|event| event["goal"]["objective"].clone());
    let Some(montre) = dernier(garde).filter(|objectif| !objectif.is_null()) else { return false };
    reprise.is_none() || dernier(retire).is_some_and(|depuis| depuis != montre)
}

/// Remet les fichiers du tour visé comme ils étaient avant lui, et rend le dossier
/// où ceux d'aujourd'hui sont mis de côté. Sans tour visé, rien ne bouge.
async fn remettre_les_fichiers(state: &AppState, msg: &Value, thread: &Thread) -> Result<Option<String>, Vec<String>> {
    let Some(sha) = msg["snapshotSha"].as_str().map(str::to_string) else { return Ok(None) };
    let refus = |raison: String| vec![err_thread(&thread.id, raison)];
    let mis_de_cote = set_aside_if_confirmed(state, msg, &thread.id, &thread.project_root).await?;
    let events = state.journal().materialize(&thread.id);
    let checkpoint = checkpoint_event(&events, &sha, msg["turnId"].as_str())
        .filter(|_| !thread.project_root.is_empty())
        .ok_or_else(|| refus("checkpoint introuvable".into()))?;
    // Seulement les fichiers du tour : ceux que d'autres chats ont créés
    // ailleurs restent où ils sont.
    let (root, fichiers) = (thread.project_root.clone(), checkpoint_scope(&checkpoint));
    crate::ws_dispatch::blocking(move || git_restore(&root, &sha, fichiers.as_deref()))
        .await
        .map_err(|error| refus(error.to_string()))?
        .map_err(|error| refus(error.to_string()))?;
    state.publish(json_msg(json!({"type":"gitChanged", "threadId":thread.id, "projectRoot":thread.project_root})));
    Ok(mis_de_cote)
}
