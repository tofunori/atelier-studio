//! Ce que le fournisseur reçoit vraiment : la demande de l'utilisateur, plus
//! ce que sa session ne sait pas encore (outils d'Atelier, sources, consigne,
//! souvenirs…). Isolé du départ du tour pour pouvoir être recomposé quand la
//! session d'origine a disparu et qu'il faut tout redonner à une neuve.

use super::*;
use atelier_providers::SlashMessage;
use std::collections::HashSet;

/// Message composé, et l'empreinte de ce qu'il sème. Les empreintes ne sont
/// gravées dans le fil qu'à la fin du tour : un tour coupé resèmera.
pub(super) struct PromptDuTour {
    pub texte: String,
    /// Le même, quand la personne a écrit une commande.
    pub slash: Option<SlashMessage>,
    pub consigne: Option<String>,
    pub kernel_announced: Option<Value>,
    pub kernel_user_cells: Option<u64>,
    pub prev_session: Option<String>,
    pub tools_stamp: Option<String>,
    pub specialists_hash: Option<String>,
    pub memoires_avant: HashSet<String>,
    pub memory_ids: Vec<String>,
    pub kb_hash: Option<String>,
    pub context_receipt: Value,
    pub remise: reprise::Remise,
}

pub(super) struct Demande<'a> {
    pub msg: &'a Value,
    pub thread_id: &'a str,
    /// Identité du message dans le chat.
    pub message_id: Option<&'a str>,
    /// Tour déjà inscrit au journal avec ce message (reprise en cours de tour).
    pub tour: Option<&'a str>,
    pub provider: &'a str,
    /// Demande après expansion de `/ref`, sans les instructions d'Atelier.
    pub prompt: &'a str,
    pub project_root: &'a str,
    pub folder_settings: &'a Value,
}

/// Contexte vivant : ce que l'utilisateur regarde en envoyant. Repart à
/// chaque tour (il change d'un message à l'autre) ; jamais pour un message
/// d'agent lié.
pub(super) fn contexte_vivant(msg: &Value) -> Option<&Value> {
    (msg.get("origin").and_then(Value::as_str) != Some("agent_link"))
        .then(|| msg.get("liveContext"))
        .flatten()
}

/// Un message qui commence par « / », séparé de ce qu'Atelier met autour : l'agent
/// ne reconnaît une commande que seule, et ses arguments s'arrêtent où la personne
/// s'est arrêtée. `debut` : où commence la demande dans le message composé.
fn commande(msg: &Value, prompt: &str, texte: &str, debut: usize) -> Option<SlashMessage> {
    let ecrit = texte_ecrit(msg, prompt);
    if msg["origin"] == "agent_link" || !ecrit.trim_start().starts_with('/') {
        return None;
    }
    let fin = debut + prompt.len();
    let (avant, apres) = (&texte[..fin - ecrit.len()], &texte[fin..]);
    Some(SlashMessage {
        typed: ecrit.trim().to_string(),
        added: format!("{avant}{apres}").trim().to_string(),
    })
}

/// `en_cours` : un tour tourne déjà, le message va l'infléchir (steer).
pub(super) async fn composer(
    state: &AppState,
    demande: &Demande<'_>,
    previous: Option<&atelier_store::Thread>,
    en_cours: bool,
) -> PromptDuTour {
    let Demande {
        msg,
        thread_id,
        message_id,
        tour,
        provider,
        prompt,
        project_root,
        folder_settings,
    } = *demande;
    let transmis = previous
        .and_then(|thread| thread.extra.get("forkContext"))
        .and_then(Value::as_str)
        .filter(|context| !context.is_empty())
        .map(str::to_string);
    let sans_session =
        previous.is_some_and(|thread| thread.session_id.as_deref().is_none_or(str::is_empty));
    // Un tour en cours a déjà reçu tout ce contexte. Le message qui part ne se
    // précède pas lui-même.
    let mut remise = reprise::Remise::default();
    if !en_cours {
        remise.messages = reprise::non_lus(previous);
        remise.messages.retain(|id| Some(id.as_str()) != message_id);
        remise.contexte = transmis.is_some();
    }
    let contexte = if en_cours {
        String::new()
    } else if transmis.is_none() && sans_session {
        reprise::historique(state, thread_id, tour, message_id).await.unwrap_or_default()
    } else {
        let manques = reprise::manques(state, thread_id, &remise.messages).await;
        [transmis, manques].into_iter().flatten().collect()
    };
    remise.messages.extend(message_id.map(str::to_string));
    let provider_prompt = format!("{contexte}{prompt}");
    let provider_prompt = format!(
        "{}{}",
        provider_prompt,
        crate::project_folders::context(project_root, folder_settings)
    );
    let provider_prompt = with_file_scope_instruction(provider_prompt);
    let provider_prompt = if provider == "claude" {
        with_command_description_instruction(provider_prompt)
    } else {
        provider_prompt
    };
    // Consigne changée d'un fil Claude : le prompt système de la session est
    // figé, elle part donc aussi dans le message. Pas pendant un tour : un
    // steer ne la porte pas (reçu `consigneDeferred`).
    let consigne_courante = consigne_du_fil(previous);
    let provider_prompt = match (provider == "claude" && !en_cours)
        .then(|| consigne_a_annoncer(previous, consigne_courante.as_deref()))
        .flatten()
    {
        Some(bloc) => format!("{provider_prompt}{bloc}"),
        None => provider_prompt,
    };
    // Noyau Python persistant (chantier 5) : allumé ou coupé en cours de
    // session, l'agent l'apprend dans le message, une fois par changement.
    let kernel_announced = (!en_cours)
        .then(|| crate::kernel::announcement(previous, provider))
        .flatten();
    let provider_prompt = match &kernel_announced {
        Some((bloc, _)) => format!("{provider_prompt}{bloc}"),
        None => provider_prompt,
    };
    let kernel_announced = kernel_announced.map(|(_, on)| on);
    // Cellules modifiées et relancées à la main depuis le panneau : l'agent
    // les apprend au tour suivant, une fois chacune.
    let kernel_user_cells = (!en_cours)
        .then(|| crate::kernel::user_cells_block(state, thread_id, previous, provider))
        .flatten();
    let provider_prompt = match &kernel_user_cells {
        Some((bloc, _)) => format!("{provider_prompt}{bloc}"),
        None => provider_prompt,
    };
    let kernel_user_cells = kernel_user_cells.map(|(_, last)| last);
    let discussion_document = msg
        .get("discussionDocument")
        .and_then(Value::as_str)
        .or_else(|| {
            previous.and_then(|thread| {
                thread
                    .extra
                    .get("discussionDocument")
                    .and_then(Value::as_str)
            })
        });
    let provider_prompt =
        with_discussion_workspace_instruction(provider_prompt, project_root, discussion_document);
    // Cadence d'injection (2026-07-19) : ces blocs étaient REcollés à chaque
    // message alors que l'historique natif du provider les conserve tous — une
    // conversation Kimi à 7 sources a dépassé les 2 Mo de la limite API. Les
    // instructions statiques (galerie, zotero) ne partent qu'au PREMIER tour de
    // la session provider ; le bloc KB repart seulement si son hash change.
    // blocksSeededFor suit la session réellement utilisée : une session neuve
    // (repli provider) re-sème tout au tour suivant.
    let prev_session = previous
        .and_then(|t| t.session_id.clone())
        .filter(|s| !s.is_empty());
    let seeded = prev_session.is_some()
        && previous
            .and_then(|t| t.extra.get("blocksSeededFor"))
            .and_then(Value::as_str)
            == prev_session.as_deref();
    let provider_prompt = if seeded {
        provider_prompt
    } else {
        let p = with_gallery_tool_instruction(provider_prompt, project_root, state.server_dir());
        let p = with_zotero_passage_instruction(p, state.server_dir(), provider);
        let p = with_figure_qc_instruction(p, state.server_dir());
        let p = with_widget_tool_instruction(p, provider);
        let p = with_revision_instruction(p);
        with_compute_instruction(p, provider)
    };
    let reply_voice =
        atelier_docx::marks::preferred_reply_voice(std::path::Path::new(project_root));
    let provider_prompt = with_docx_instruction(provider_prompt, provider, reply_voice.as_deref());
    let provider_prompt = with_pdf_pages_instruction(provider_prompt, provider);
    let provider_prompt = with_notebook_instruction(provider_prompt, provider);
    let turn_tools_stamp = crate::agent_mcp::should_launch_mcp(provider)
        .then(|| crate::agent_mcp::tools_stamp(state.server_dir()))
        .flatten();
    let provider_prompt = with_tools_updated_notice(
        provider_prompt,
        prev_session.is_some(),
        previous
            .and_then(|t| t.extra.get("mcpToolsStamp"))
            .and_then(Value::as_str),
        turn_tools_stamp.as_deref(),
    );
    // Spécialistes (plan specialistes-2026-10-18) : l'agent doit savoir ce
    // que l'utilisateur appelle « spécialiste » et lesquels existent. Même
    // cadence que le bloc KB : premier tour de la session, puis seulement
    // quand la liste change (fiche ajoutée, renommée, masquée).
    let bloc_specialistes = crate::specialists::bloc_contexte(
        folder_settings,
        provider,
        previous.map_or(true, |t| t.agent_link.is_none()),
    );
    let turn_specialists_hash = bloc_specialistes
        .as_deref()
        .map(crate::specialists::empreinte_bloc);
    let provider_prompt = match bloc_specialistes {
        Some(bloc)
            if !seeded
                || previous
                    .and_then(|t| t.extra.get("specialistesHash"))
                    .and_then(Value::as_str)
                    != turn_specialists_hash.as_deref() =>
        {
            format!("{provider_prompt}{bloc}")
        }
        _ => provider_prompt,
    };
    // Mémoire de projet (chantier 3c) : les souvenirs du projet qui partagent
    // les mots rares de la demande, jamais deux fois dans la même session.
    let memoires_avant = if seeded {
        crate::memory::deja_donnes(previous)
    } else {
        std::collections::HashSet::new()
    };
    let (provider_prompt, turn_memory_ids) = match crate::memory::bloc_du_tour(
        state,
        folder_settings,
        project_root,
        prompt,
        &memoires_avant,
        provider,
    )
    .await
    {
        Some((bloc, ids)) => (format!("{provider_prompt}{bloc}"), ids),
        None => (provider_prompt, Vec::new()),
    };
    // Bloc base de connaissances (plan 049 T4) : sources attachées au thread —
    // ne bloque jamais un envoi (dégrade en prompt inchangé / fiches).
    let pre_kb = provider_prompt.clone();
    let prepared_kb = crate::kb_block::prepare_knowledge(
        state.app_dir(),
        state.server_dir(),
        previous.map(|thread| &thread.extra),
    );
    let kb_enriched = format!("{provider_prompt}{}", prepared_kb.block);
    let mut turn_kb_hash: Option<String> = None;
    let provider_prompt = if kb_enriched.len() > pre_kb.len() {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        kb_enriched[pre_kb.len()..].hash(&mut hasher);
        let hash = format!("{:016x}", hasher.finish());
        let prev_hash = previous
            .and_then(|t| t.extra.get("kbBlockHash"))
            .and_then(Value::as_str);
        let inject = !seeded || prev_hash != Some(hash.as_str());
        turn_kb_hash = Some(hash);
        if inject {
            kb_enriched
        } else {
            pre_kb.clone()
        }
    } else {
        kb_enriched
    };
    let kb_injected = provider_prompt.len() > pre_kb.len();
    let consigne_deferred = provider == "claude"
        && msg.get("mode").and_then(Value::as_str) != Some("queue")
        && en_cours;
    let context_receipt = json!({
        "version":1,
        "provider":provider,
        "consigne":if matches!(provider, "codex" | "claude") && !consigne_deferred { consigne_courante.clone() } else { None },
        "consigneDeferred":consigne_deferred,
        "sources":prepared_kb.sources,
        "delivery":if prepared_kb.block.is_empty() { "none" } else if kb_injected { "this_turn" } else { "session" },
        "knowledgeText":if kb_injected { prepared_kb.block.trim_start() } else { "" },
    });

    // Plan 057: first-turn envelope for linked child (not shown in user bubble).
    let needs_agent_seed = previous.and_then(|t| t.agent_link.as_ref()).is_some()
        && previous
            .and_then(|t| t.extra.get("agentContextSeededAt"))
            .is_none_or(Value::is_null);
    remise.role = needs_agent_seed;
    let role = if needs_agent_seed {
        crate::agent_mcp::maybe_child_envelope(state, thread_id).await.unwrap_or_default()
    } else {
        String::new()
    };
    let provider_prompt = format!("{role}{provider_prompt}");

    let live_context = contexte_vivant(msg);
    let provider_prompt = match crate::live_context::block(live_context, project_root) {
        Some(bloc) => format!("{provider_prompt}{bloc}"),
        None => provider_prompt,
    };

    PromptDuTour {
        slash: commande(msg, prompt, &provider_prompt, role.len() + contexte.len()),
        texte: provider_prompt,
        consigne: consigne_courante,
        kernel_announced,
        kernel_user_cells,
        prev_session,
        tools_stamp: turn_tools_stamp,
        specialists_hash: turn_specialists_hash,
        memoires_avant,
        memory_ids: turn_memory_ids,
        kb_hash: turn_kb_hash,
        context_receipt,
        remise,
    }
}
