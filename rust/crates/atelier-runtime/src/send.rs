//! Send / interrupt orchestration (plan 033 Porte 5).

use crate::agent_mcp::journal_mcp;
use crate::state::AppState;
use atelier_harness::EmitFn;
use atelier_providers::{provider_status_list, InteractionFn, SendMode, SendRequest, SessionBindingFn};
use atelier_store::{request_fingerprint, CommandReceipt, ReceiptReservation};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

fn receipt_message(receipt: &CommandReceipt) -> String {
    crate::ws_router::json_msg(json!({
        "type": "sendReceipt",
        "clientMessageId": receipt.client_message_id,
        "threadId": receipt.thread_id,
        "provider": receipt.provider,
        "status": receipt.status,
        "accepted": true,
        "turnId": receipt.turn_id,
        "terminalEventId": receipt.terminal_event_id,
        "issue": receipt.issue,
        "updatedAt": receipt.updated_at,
    }))
}

fn receipt_collision(message: &Value, receipt: &CommandReceipt) -> String {
    let mut response = json!({
        "type": "error",
        "code": "SEND_ID_COLLISION",
        "message": "clientMessageId déjà utilisé pour un contenu différent.",
        "retryable": false,
        "clientMessageId": receipt.client_message_id,
        "threadId": message.get("threadId").cloned().unwrap_or(Value::Null),
    });
    response["existingThreadId"] = json!(receipt.thread_id);
    response["existingStatus"] = json!(receipt.status);
    crate::ws_router::json_msg(response)
}

fn publish_receipt(state: &AppState, receipt: &CommandReceipt) {
    state.publish(receipt_message(receipt));
}

async fn receipt_replies(state: &AppState, receipt: &CommandReceipt) -> Vec<String> {
    let mut replies = vec![receipt_message(receipt)];
    replies.extend(threads_reply(state).await);
    replies
}

async fn update_receipt(
    state: &AppState,
    client_message_id: Option<&str>,
    status: &str,
    turn_id: Option<&str>,
    terminal_event_id: Option<&str>,
    issue: Option<&str>,
) {
    let Some(id) = client_message_id else { return };
    match state
        .receipts()
        .update(id, status, turn_id, terminal_event_id, issue)
    {
        Ok(Some(receipt)) => publish_receipt(state, &receipt),
        Ok(None) => {}
        Err(error) => tracing::warn!(client_message_id = id, %error, "receipt update failed"),
    }
}

/// Keep runtime context when the provider uses structured image/skill inputs.
fn enrich_structured_inputs(
    inputs: Option<Vec<Value>>,
    raw: &str,
    enriched: &str,
) -> Option<Vec<Value>> {
    inputs.map(|mut items| {
        let matched = items.iter_mut().find(|item| {
            item.get("type").and_then(Value::as_str) == Some("text")
                && item
                    .get("text")
                    .and_then(Value::as_str)
                    .is_some_and(|text| text.starts_with(raw))
        });
        if let Some(item) = matched {
            let tail = item["text"].as_str().unwrap_or("")[raw.len()..].to_string();
            item["text"] = json!(format!("{enriched}{tail}"));
        } else {
            items.insert(0, json!({"type":"text", "text":enriched}));
        }
        items
    })
}

fn with_file_scope_instruction(prompt: String) -> String {
    format!(
        "{prompt}\n\n<atelier-file-scope>\nRepository safety policy for the current turn:\n- Treat every pre-existing worktree change as user-owned or owned by another task. Preserve it: never overwrite, restore, delete, or silently include unrelated existing work in this turn.\n- A dirty file may be modified when directly required by the user's current request. Preserve unrelated hunks, inspect the diff before and after editing, and limit changes to the requested task.\n- A clear user request to edit, integrate, stage, commit, or push is sufficient authorization for that action within the stated scope; do not demand special exception wording. If the scope is ambiguous, ask one concrete question naming the exact paths and action.\n- Automated, heartbeat, monitoring, status, and wait turns are read-only. If they discover a defect, report it and stop; a standing goal or automation is not permission to patch source files.\n- Never use git add -A, git commit -a, stage all, or commit unrelated changes. Stage only explicitly requested changes, using exact paths or hunks as needed.\n- Do not include a file-change summary or mention whether files were modified in the final response.\n</atelier-file-scope>"
    )
}

/// Claude écrit une `description` pour chaque appel Bash et chaque sous-agent
/// (outil Agent) ; Atelier en fait le titre de la rangée du fil. Sans
/// consigne, elle arrive en anglais même sur une demande en français (sonde
/// CLI 2.1.302, 2026-10-18) : on demande la langue de l'utilisateur. Codex
/// n'a pas ce champ, la consigne ne le vise pas.
fn with_command_description_instruction(prompt: String) -> String {
    format!(
        "{prompt}\n\n<atelier-command-descriptions>\nAtelier shows the `description` of each Bash call, and of each Agent call that starts a subagent, as the title of its row in the chat. Write it in the language the user writes in, as a short phrase that starts with a present-tense verb (for a French-speaking user: « Vérifie la largeur des figures », « Relit la section Méthode »). Never leave it empty.\n</atelier-command-descriptions>"
    )
}

fn with_discussion_workspace_instruction(
    prompt: String,
    project_root: &str,
    discussion_document: Option<&str>,
) -> String {
    if !is_managed_workspace(project_root) {
        return prompt;
    }
    let document = discussion_document
        .filter(|value| {
            !value.trim().is_empty()
                && !value.starts_with('/')
                && !value.contains('\\')
                && !value.split('/').any(|part| part.is_empty() || part == "." || part == "..")
                && value.to_ascii_lowercase().ends_with(".md")
                && !value.chars().any(|character| character.is_control() || matches!(character, '<' | '>' | '"'))
        })
        .unwrap_or("brouillon.md");
    let document = serde_json::to_string(document).unwrap_or_else(|_| "\"brouillon.md\"".into());
    format!(
        "{prompt}\n\n<atelier-discussion-workspace>\nThis is a permanent free-discussion workspace managed by Atelier. The exact Markdown draft is {document} inside the current workspace. Read and edit that file directly when the user asks for writing or revision, and keep local edits intact. To show or open it, use the Atelier surface and its Markdown editor; never invoke cmux or create a temporary Markdown copy. The draft is available every turn, including resumed sessions.\n</atelier-discussion-workspace>"
    )
}

fn is_managed_workspace(root: &str) -> bool {
    const MARKERS: [&str; 2] = [
        "/Library/Application Support/atelier-studio/discussions/",
        "/.local/share/atelier-studio/discussions/",
    ];
    let Some((prefix, id)) = MARKERS.iter().find_map(|m| root.split_once(m)) else { return false; };
    !prefix.is_empty()
        && !id.is_empty()
        && !id.contains('/')
        && id.len() == 36
        && id.bytes().enumerate().all(|(index, byte)| {
            if [8, 13, 18, 23].contains(&index) { byte == b'-' } else { byte.is_ascii_hexdigit() }
        })
}

pub(crate) fn strip_file_scope_instruction(text: &str) -> String {
    let mut out = text.to_string();
    for (open, close) in [
        ("<atelier-file-scope>", "</atelier-file-scope>"),
        ("<atelier-discussion-workspace>", "</atelier-discussion-workspace>"),
        ("<atelier-consigne-du-fil>", "</atelier-consigne-du-fil>"),
        ("<atelier-kernel>", "</atelier-kernel>"),
        ("<atelier-specialists>", "</atelier-specialists>"),
        ("<atelier-memory>", "</atelier-memory>"),
        ("<atelier-command-descriptions>", "</atelier-command-descriptions>"),
    ] {
        while let Some(start) = out.find(open) {
            let Some(rel_end) = out[start + open.len()..].find(close) else {
                break;
            };
            let end = start + open.len() + rel_end + close.len();
            let remove_from = out[..start].trim_end_matches(['\r', '\n']).len();
            out.replace_range(remove_from..end, "");
        }
    }
    out.trim().to_string()
}

fn with_gallery_tool_instruction(prompt: String, project_root: &str, server_dir: &str) -> String {
    if project_root.is_empty() || server_dir.is_empty() {
        return prompt;
    }
    let tool = std::path::Path::new(server_dir).join("atelier-gallery-tool");
    format!(
        "{prompt}\n\n<atelier-gallery-integration>\nWhen the user explicitly asks to show or display figures or files in the Atelier Gallery, you MUST, after resolving their exact paths, call the terminal tool exactly once with:\n{} show --project-root {} -- <project-relative-file> [more-files...]\nDo not merely list the paths. Use only files inside the active project. Do not call this command when files are only discussed, compared, edited, or summarized.\n</atelier-gallery-integration>",
        serde_json::to_string(&tool.to_string_lossy()).unwrap_or_default(),
        serde_json::to_string(project_root).unwrap_or_default(),
    )
}

fn with_zotero_passage_instruction(prompt: String, server_dir: &str) -> String {
    if server_dir.is_empty() {
        return prompt;
    }
    let tool = std::path::Path::new(server_dir).join("atelier-zotero-passages-rs"); // bascule soak 065
    let base = format!(
        "{prompt}\n\n<atelier-zotero-passages>\nWhen the user asks for important or relevant passages from an attached Zotero article, use the exact PDF metadata inside <zotero-reference> and call the terminal tool exactly once:\n{} search --pdf <absolute-pdf-path> --zotero-key <zotero-key> --pdf-key <pdf-key> --pdf-file <pdf-file> --query <user-question> --limit 5\nRead its JSON stdout. For every passage you cite, reproduce its markdownLink exactly (never shorten, translate or alter it) so the user can open the PDF at that page with automatic highlighting. The app already displays the link's quote verbatim with its source, so do not repeat the excerpt next to the link (no blockquote, no italic copy); if you quote it anywhere else, use exactly the result's quote field. You may explain it separately. Never invent a passage or link. If the article has no attached local PDF metadata, ask the user to attach it from Zotero. Do not call this tool for ordinary bibliography or metadata questions.\n\nWhen the user asks for a reference or supporting evidence for a sentence they are writing and no PARTICULAR article is in play, call the tool once with `search --corpus --query <the-claim> --limit 5` instead — do not ask them to attach anything. Asking the user to attach a PDF from Zotero applies ONLY when they name a specific article whose local PDF metadata is missing. When you present a found passage as the answer, put its markdownLink ALONE in its own paragraph (blank line before and after) so the app renders it as a passage card; keep your explanation in separate paragraphs.\n\nWhen you merely cite an attached Zotero article, or one of its numbered sections, without an exact passage, link it INTERNALLY instead of to the publisher: [Author et al. year, section 2.4](#atelier-zotero-passage?key=<zotero-key>&pdfKey=<pdf-key>&file=<pdf-file>&section=2.4), or `&page=N` for a page, or the key alone for the article itself — always with the exact values from <zotero-reference>, so the user opens the PDF in place. Never use the publisher or DOI URL as the link target for an attached article; mention the DOI as plain text if it is useful.\n</atelier-zotero-passages>",
        serde_json::to_string(&tool.to_string_lossy()).unwrap_or_default(),
    );
    let ragdoc = std::path::Path::new(server_dir).join("atelier-kb-rs");
    let command = serde_json::to_string(&ragdoc.to_string_lossy()).unwrap_or_default();
    format!(
        "{base}\n\n<atelier-ragdoc-passages>\nThe research corpus is Ragdoc. Search with the terminal: {command} ragdoc-search --query \"<question>\" --limit 8. Retrieve each selected passage with {command} ragdoc-passage --chunk <chunkId> and --hash <provenance.content_sha256> when that hash is present. Copy the returned markdownLink exactly, alone in its own paragraph, to display a source card that opens the document in Atelier. NEVER quote search summaries or synthesize a quotation. Preserve the returned text verbatim. Report canonical_verified=false and warnings when present; a legacy reconstructed passage does not have verified page provenance. Do not invent pages, source names, or links. Zotero PDF citations keep their existing format.\n</atelier-ragdoc-passages>"
    )
}

/// Widgets du fil : la description d'outil ne suffit pas aux petits modèles
/// (GLM 5.3 Flash avait atelier_widget ET son guide dans sa liste, et a quand
/// même écrit une page dans /tmp puis ouvert le navigateur — deux fois). La
/// consigne doit vivre dans le MESSAGE, comme la galerie et Zotero : c'est le
/// seul canal que tous les providers et tous les modèles respectent.
/// N'est injectée que si le fil a le serveur MCP (provider compatible).
/// Render-then-verify des figures matplotlib — le §9 de Claude Science,
/// transposé dans le levier qui marche pour tous les providers : la consigne
/// dans le MESSAGE (cf. galerie, zotero, widgets). Le module consolidé vit
/// dans le bundle (rust/assets/atelier_figure_qc.py, stagé par
/// stage-rust-server.sh) — l'agent ne redérive pas le code du contrôle, il
/// l'importe. La porte est DURE : verify() lève tant que la figure n'est pas
/// propre, et la consigne interdit de conclure le tour sur un échec.
fn with_figure_qc_instruction(prompt: String, server_dir: &str) -> String {
    if server_dir.is_empty() {
        return prompt;
    }
    let module_dir = serde_json::to_string(server_dir).unwrap_or_default();
    format!(
        "{prompt}\n\n<atelier-figure-qc>\nRender-then-verify for every matplotlib figure you \
create or modify. Immediately after EACH savefig call, in the SAME Python session, run:\n\
import sys; sys.path.insert(0, {module_dir}); from atelier_figure_qc import verify; \
verify(fig, \"<the path you just saved>\")\n\
It raises AssertionError listing label overlaps, texts crossing panel frames, and texts \
clipped at the canvas edge. Fix the layout (spacing, rotation, label placement — not by \
deleting information) and re-save until verify passes. Do NOT end the turn while a figure \
fails verification, and do not use tight_layout/constrained_layout/bbox_inches='tight' to \
silence it — they resize the canvas and verify will say so. Skip only when the user set \
ATELIER_FIGURE_QC=off.\n</atelier-figure-qc>"
    )
}

fn with_widget_tool_instruction(prompt: String, provider: &str) -> String {
    if !crate::agent_mcp::is_mcp_compatible_provider(provider) {
        return prompt;
    }
    format!(
        "{prompt}\n\n<atelier-widget-integration>\nWhen the user asks for a widget, an interactive panel, a slider, an interactive \
visualization, or anything they want to manipulate live in the chat, you MUST use the \
MCP tool `atelier_widget` (on your first use in this session, call `atelier_widget_guide` \
first and follow it). The panel renders directly inside the conversation. For such \
requests: never write an HTML file to disk, never open a browser, never send the result \
to the Atelier Gallery — those are the wrong channels and the user will see nothing in \
the chat. A static figure or saved file is only appropriate when the user explicitly \
asks for a file or a gallery figure.\n</atelier-widget-integration>"
    )
}

/// Calculs lancés par l'agent (chantier 4) : même raison que les widgets,
/// la consigne vit dans le message. Sans elle, l'agent soumet par ssh ou
/// sbatch lui-même et rien ne passe par la carte Lancer / Refuser.
fn with_compute_instruction(prompt: String, provider: &str) -> String {
    if !crate::agent_mcp::is_mcp_compatible_provider(provider) {
        return prompt;
    }
    format!(
        "{prompt}\n\n<atelier-compute>\nTo run a computation that takes more than a few minutes, \
or anything on the NAS, Narval or Rorqual, use the MCP tool `atelier_compute`: action=hosts, \
then action=host for the notes of the host you target (read them before writing the script), \
then action=propose_job. The user approves each job on a card in the chat. Never submit \
with sbatch, nohup, setsid or ssh yourself, never delete files on a host, and do not wait \
in a loop for a job to end: the card and the Calculs tab follow it, and action=job_status \
reads its state when the user asks.\n</atelier-compute>"
    )
}

/// Passage révisé (2026-11-01) : l'agent qui propose une nouvelle version
/// d'un passage mettait lui-même les ajouts en gras ; le retiré disparaissait
/// et le LaTeX restait brut. Il envoie maintenant les deux versions dans un
/// bloc ```revision et le chat calcule le diff mot à mot (RevisionBlock.tsx).
/// Consigne de format pure : tous les providers.
fn with_revision_instruction(prompt: String) -> String {
    format!(
        "{prompt}\n\n<atelier-revision>\nWhen you propose a new version of an existing passage of the \
user's text (a sentence or paragraph of a .tex, .md or .docx, or text they pasted), do not mark the \
changes yourself: no bold, italics or strike-through for what changed. Put the passage in a fenced \
block with the language `revision`: a line `--- avant`, the passage exactly as it is now (verbatim, \
LaTeX included), then a line `+++ après`, your new version. After `revision` on the opening fence, \
name where the passage lives in a few words, e.g. ```revision intro.tex · l. 42 or \
```revision revCK.docx · p. 20; the chat shows it above the passage. The chat shows the differences \
word by word and copies the new version for the user. One block per passage; keep explanations \
outside the block. Text with no previous version is written normally.\n</atelier-revision>"
    )
}

/// Documents Word : un agent qui dézippe et réécrit un .docx lui-même casse
/// les suivis, les commentaires et les citations Zotero. La consigne n'est
/// ajoutée qu'aux tours qui parlent d'un .docx (le panneau .docx cite son
/// chemin), à chaque tour concerné : la session peut en être à son 20e tour.
fn with_docx_instruction(prompt: String, provider: &str, reply_voice: Option<&str>) -> String {
    if !crate::agent_mcp::is_mcp_compatible_provider(provider) || !prompt.to_lowercase().contains(".docx") {
        return prompt;
    }
    // La voix des réponses : celle que l'utilisateur a décrite pour ce projet,
    // sinon la langue du commentaire et le ton de ses réponses déjà écrites.
    let voice = match reply_voice {
        Some(voice) => format!("in the voice the user described for this project (« {voice} »)"),
        None => "in the tone of the user's earlier replies in the document when there are some".to_string(),
    };
    format!(
        "{prompt}\n\n<atelier-docx>\nFor any .docx, use the MCP tool `atelier_docx` (action=read first). \
Its figures are all visible to you: action=images renders them as on the page, Excel charts, \
Windows EMF/WMF pictures and the text boxes and shapes the author laid over a figure included \
(a text box often holds the author's own values on top of a diagram; read shows its text as \
{{zone de texte : …}}). Look at them before discussing or grading a figure, a chart or an \
equation pasted as an image; never judge one from its alt text, never extract it from the package by \
hand, and never say you cannot see it. To move a figure that sits alone in its paragraph, \
action=move_figure (paragraph = the figure's, after=p12 or before=p12): its caption follows, tracked like \
Word as one change; never cut it and insert it again elsewhere. Word equations (OMML objects, shown by read as \
{{équation N : LaTeX}}) are yours to fix too: action=equation with paragraph, equation=N and the whole \
corrected latex, tracked like Word (only the changed symbols); a new one is action=insert_equation \
(latex, inline after find, or display=true to centre it in a new paragraph after paragraph); never \
ask the user to type or retype one by hand. A figure (read: {{image N : …}}) is replaced in place by \
action=replace_figure (paragraph, image=N, figure = a PNG/JPEG/GIF/PDF of the project): same place, \
width and paragraph style, tracked; action=delete_figure removes one. Never insert a new figure next \
to an old one and ask the user to delete the old one by hand; if replace_figure refuses, insert nothing \
and tell the user its reason. A new figure or a filled table goes in with its caption (action=insert_figure \
or insert_table, after=p12, caption); action=caption names one already there. Word holds the numbers: never \
type one, and cite a caption or a numbered equation as {{renvoi p14 : Figure 2}} in your text (p14 = the \
caption's paragraph), which becomes a live cross-reference. Never unzip, convert or rewrite a .docx yourself (python-docx, pandoc, unzip): that breaks the \
other authors' tracked changes, comments and Zotero citations. Your edits become tracked changes \
signed with your name; only the user accepts or rejects them. Your own comments and the user's \
you fix (edit_comment) or remove (withdraw_comment) yourself: never add a second version, never \
ask the user to delete one; other authors' stay untouched. Replies to another author's \
comments (draft_reply) are written as the user, in the language of the comment they answer: one or two \
short, natural sentences, {voice}, never a long or formal answer, and never a rewritten passage. \
A correction you suggest for another author's comment goes first in your chat answer (before / after); \
make it a tracked edit in the .docx only once the user says so. To tell what became of a reviewer's \
comments since they sent the file (progress, what is left), action=review_progress: Atelier keeps the received \
version even after changes are accepted or comments deleted.\n</atelier-docx>"
    )
}

/// Un PDF en jeu (copie de TP, article) : l'agent regarde ses pages au lieu
/// de juger figures et équations d'après le seul texte extrait.
fn with_pdf_pages_instruction(prompt: String, provider: &str) -> String {
    if !crate::agent_mcp::is_mcp_compatible_provider(provider) || !prompt.to_lowercase().contains(".pdf") {
        return prompt;
    }
    format!(
        "{prompt}\n\n<atelier-pdf>\nTo check a PDF's figures, tables or equations, look at its pages with the MCP \
tool `atelier_annotate` (action=pages, page, to): never judge a figure from the extracted text alone.\n</atelier-pdf>"
    )
}

/// Cahier Jupyter `.ipynb` en jeu : l'agent lit l'ensemble du cahier via
/// `atelier_notebook` (sans toucher au JSON brut sur disque), tient compte de
/// tout l'amont (imports déjà chargés, variables en mémoire) et de tout l'aval
/// (cellules consommatrices), et propose ses modifications en mini-diff inline.
fn with_notebook_instruction(prompt: String, provider: &str) -> String {
    if !crate::agent_mcp::is_mcp_compatible_provider(provider) || !prompt.to_lowercase().contains(".ipynb") {
        return prompt;
    }
    format!(
        "{prompt}\n\n<atelier-notebook>\nFor any Jupyter `.ipynb` notebook, use the MCP tool `atelier_notebook` \
(call `action=read` first to inspect all cells `1..N`, `importsInNotebook`, `outOfOrderCells` and `liveVariables`). \
Never read or rewrite raw `.ipynb` JSON with shell, Python or file-edit tools: raw `.ipynb` carries base64 outputs \
and bypasses the user's open notebook session. Before proposing an edit to cell `[k]`, check everything BEFORE `[k]` \
and AFTER `[k]` (`action=neighborhood` if needed): NEVER re-import in cell `[k]` a library or alias already imported \
in an earlier cell (if a genuinely new package is needed, also propose adding its import to the imports cell at the \
top of the notebook), reuse upstream variables already in memory, and preserve every variable name and structure \
consumed by downstream cells `[k+1..N]`. Propose edits with `action=propose_edit` or `action=propose_insert`: \
they appear as an inline cell diff in Atelier that only the user accepts and executes.\n</atelier-notebook>"
    )
}

/// Atelier mis à jour depuis le tour précédent de cette conversation : les
/// fiches d'outils déjà lues peuvent manquer des actions. `stamp_before`
/// absent = fil d'avant ce suivi, qu'on prévient aussi une fois.
fn with_tools_updated_notice(prompt: String, resumed: bool, stamp_before: Option<&str>, stamp_now: Option<&str>) -> String {
    if !resumed || stamp_now.is_none() || stamp_before == stamp_now {
        return prompt;
    }
    format!(
        "{prompt}\n\n<atelier-tools-updated>\nAtelier was updated since earlier in this conversation: its MCP tools \
(atelier_docx, atelier_annotate, atelier_python…) may have new actions. A tool schema or description you saw \
earlier may be outdated: reload it before saying something is impossible, and trust the current one.\n</atelier-tools-updated>"
    )
}

/// Capacité MCP scopée du tour (plan 057 + spec widgets-chat).
/// Partagée par le tour normal ET le steer : un steer codex qui échoue
/// retombe sur `thread/resume` DANS le provider, et sans cette config le fil
/// était repris SANS les serveurs MCP d'Atelier — l'agent perdait
/// `atelier_widget` et `atelier_sessions` en cours de session (sonde
/// 2026-08-29). Coût nul quand le steer réussit : le champ n'est pas lu.
async fn atelier_mcp_for_turn(
    state: &AppState,
    thread_id: &str,
    project_root: &str,
    provider: &str,
    session_id: Option<String>,
    turn_id: &str,
    previous: Option<&atelier_store::Thread>,
) -> Option<atelier_providers::AtelierMcpLaunch> {
    if !crate::agent_mcp::should_launch_mcp(provider) {
        return None;
    }
    // Le lien ne décide plus du LANCEMENT, seulement de l'ISOLATION de la
    // session MCP côté provider (un fil ordinaire garde la config MCP
    // personnelle de l'utilisateur).
    let linked = previous.and_then(|t| t.agent_link.as_ref()).is_some() || {
        let store = state.threads().lock().await;
        !store.children_of(thread_id).is_empty()
    };
    match crate::agent_mcp::issue_mcp_launch(
        state,
        thread_id,
        project_root,
        provider,
        session_id,
        crate::agent_mcp::provider_label(provider),
        Some(turn_id.to_string()),
        linked,
    )
    .await
    {
        Ok(launch) => {
            journal_mcp(
                state,
                &format!(
                    "OK issue fil={thread_id} provider={provider} serveur={} cmd={}",
                    launch.server_name, launch.command
                ),
            );
            let restriction = restriction_du_specialiste(state, thread_id, project_root, provider, previous);
            let skills = skills_du_specialiste(state, thread_id, project_root, provider, previous);
            Some(atelier_providers::AtelierMcpLaunch {
                command: std::path::PathBuf::from(launch.command),
                server_name: launch.server_name,
                env: launch.env,
                linked: launch.linked,
                restriction,
                skills,
            })
        }
        Err(e) => {
            tracing::warn!(error = %e, "atelier MCP launch unavailable");
            journal_mcp(
                state,
                &format!("ECHEC issue fil={thread_id} provider={provider} err={e}"),
            );
            None
        }
    }
}

/// Spécialiste du fil avec des connecteurs : seuls ses serveurs MCP restent
/// branchés, comme dans Claude Science (plan specialistes-2026-10-18).
fn restriction_du_specialiste(
    state: &AppState,
    thread_id: &str,
    project_root: &str,
    provider: &str,
    previous: Option<&atelier_store::Thread>,
) -> Option<atelier_providers::RestrictionMcp> {
    let connecteurs = crate::specialists::connecteurs_du_fil(previous);
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    let codex_home = std::env::var_os("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    let cwd = (!project_root.is_empty()).then(|| std::path::Path::new(project_root));
    let (restriction, absents) =
        crate::specialists::restriction_mcp(provider, &connecteurs, &home, &codex_home, cwd)?;
    let retenus: Vec<&str> = restriction.serveurs.iter().map(|(n, _)| n.as_str()).collect();
    journal_mcp(
        state,
        &format!(
            "specialiste fil={thread_id} provider={provider} retenus={retenus:?} coupes={:?} absents={absents:?}",
            restriction.a_couper
        ),
    );
    Some(restriction)
}

/// Spécialiste du fil avec une liste de skills : les autres skills du Mac
/// sont coupés pour ce fil, comme dans Claude Science.
fn skills_du_specialiste(
    state: &AppState,
    thread_id: &str,
    project_root: &str,
    provider: &str,
    previous: Option<&atelier_store::Thread>,
) -> Option<atelier_providers::RestrictionSkills> {
    let voulus = crate::specialists::skills_du_fil(previous)?;
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    let codex_home = std::env::var_os("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    let cwd = (!project_root.is_empty()).then(|| std::path::Path::new(project_root));
    let (restriction, absents) =
        crate::specialists::restriction_skills(provider, &voulus, &home, &codex_home, cwd)?;
    journal_mcp(
        state,
        &format!(
            "specialiste fil={thread_id} provider={provider} skills={voulus:?} coupes={} absents={absents:?}",
            restriction.coupes.len() + restriction.comptes_coupes.len()
        ),
    );
    Some(restriction)
}

fn normalize_display_event(msg: &Value) -> Value {
    if let Some(d) = msg.get("displayEvent") {
        if d.get("kind").and_then(|v| v.as_str()) == Some("user")
            && d.get("text").and_then(|v| v.as_str()).is_some()
        {
            return d.clone();
        }
    }
    json!({
        "kind": "user",
        "text": msg.get("prompt").and_then(|v| v.as_str()).unwrap_or(""),
        "ts": now_ms(),
    })
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// Ce que dit le premier message, source du titre automatique : son texte
/// affiché, sinon ce qu'il joint (`subject`), sinon le prompt.
fn first_message_for_title(msg: &Value, provider_prompt: &str) -> String {
    ["/displayEvent/text", "/subject"]
        .iter()
        .filter_map(|field| msg.pointer(field).and_then(Value::as_str))
        .map(str::trim)
        .find(|text| !text.is_empty())
        .unwrap_or(provider_prompt.trim())
        .to_string()
}

/// Titre du chat en attendant l'automatique. Un message sans un mot porte son
/// `subject`, nommé par l'app dans sa langue ; sinon, ses premiers mots.
fn provisional_title(msg: &Value, first_message: &str) -> String {
    msg.get("subject")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|subject| !subject.is_empty())
        .unwrap_or(first_message)
        .chars()
        .take(40)
        .collect()
}

/// Le message ne contient aucun mot : une image ou un fichier, seuls.
fn is_wordless(msg: &Value) -> bool {
    msg.pointer("/displayEvent/text")
        .and_then(Value::as_str)
        .is_some_and(|text| text.trim().is_empty())
}

/// Ce que l'agent a répondu dans ce tour.
fn answer_of_turn(events: &[Value], turn_id: &str) -> String {
    crate::review::events_for_turn(events, turn_id)
        .iter()
        .filter(|event| event.get("kind").and_then(Value::as_str) == Some("text"))
        .filter_map(|event| event.get("text").and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n\n")
}

pub(crate) fn is_new_chat_placeholder(title: &str) -> bool {
    matches!(
        title.trim().to_lowercase().as_str(),
        "" | "sans titre" | "nouveau chat" | "new chat"
    )
}

// auto_title : le brouillon créé par le frontend porte déjà un titre
// placeholder (« nouveau chat ») — l'écraser par le titre provisoire,
// sinon maybe_title_new_thread ne reconnaît jamais le fil.
fn upsert_title(
    auto_title: bool,
    explicit_title: Option<String>,
    prev_title: Option<&str>,
    provisional_title: &str,
) -> String {
    if auto_title {
        return provisional_title.to_string();
    }
    explicit_title
        .or_else(|| prev_title.filter(|s| !s.is_empty()).map(str::to_string))
        .unwrap_or_else(|| provisional_title.to_string())
}

fn should_auto_title(
    previous: Option<&atelier_store::Thread>,
    explicit_title: Option<&str>,
) -> bool {
    if explicit_title.is_some() {
        return false;
    }
    match previous {
        None => true,
        Some(thread) => thread.session_id.is_none() && is_new_chat_placeholder(&thread.title),
    }
}

fn handoff_context(events: &[Value], provider: &str) -> Option<String> {
    let mut lines = Vec::new();
    for event in events {
        let Some(text) = event
            .get("text")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        match event.get("kind").and_then(Value::as_str) {
            Some("user") => lines.push(format!("Utilisateur : {text}")),
            Some("text") => lines.push(format!("Agent ({provider}) : {text}")),
            _ => {}
        }
    }
    let mut transcript = lines.join("\n\n");
    if transcript.is_empty() {
        return None;
    }
    const MAX_CONTEXT_CHARS: usize = 400_000;
    if transcript.chars().count() > MAX_CONTEXT_CHARS {
        let tail = transcript
            .chars()
            .rev()
            .take(MAX_CONTEXT_CHARS)
            .collect::<String>();
        transcript = format!(
            "[…début tronqué…]\n{}",
            tail.chars().rev().collect::<String>()
        );
    }
    Some(format!(
        "Tu reprends une conversation commencée avec un autre agent. Voici le fil jusqu'ici — prends-le comme contexte acquis, ne le résume pas, ne le répète pas :\n\n---\n{transcript}\n=== fin du fil transmis — message réel ci-dessous ===\n\n"
    ))
}

async fn prepare_provider_handoff(
    state: &AppState,
    msg: &Value,
    thread_id: &str,
    provider: &str,
    project_root: &str,
) -> Result<(), String> {
    let source_id = msg
        .get("handoffFromThreadId")
        .and_then(Value::as_str)
        .unwrap_or("");
    if source_id.is_empty() {
        return Ok(());
    }
    if source_id == thread_id {
        return Err("handoff: le fil source et la destination doivent être différents".into());
    }
    let source = {
        let store = state.threads().lock().await;
        if store.get(thread_id).is_some() {
            return Err("handoff: la destination existe déjà".into());
        }
        store
            .get(source_id)
            .cloned()
            .ok_or_else(|| "handoff: fil source introuvable".to_string())?
    };
    if source.status == "running" || state.harness().is_running(source_id).await {
        return Err("handoff: arrêter le tour source avant de changer de provider".into());
    }
    if source.provider == provider {
        return Err("handoff: le provider cible doit être différent du provider source".into());
    }
    let events = if state.journal().has_journal(source_id) {
        state.journal().materialize(source_id)
    } else {
        Vec::new()
    };
    if state.journal().has_journal(source_id)
        && !state.journal().copy_thread(source_id, thread_id, None)
    {
        return Err("handoff: copie atomique du journal impossible".into());
    }
    let patch = json!({
        "id": thread_id,
        "projectRoot": if source.project_root.is_empty() { project_root } else { &source.project_root },
        "provider": provider,
        "title": format!("↪ {}", if source.title.is_empty() { "handoff" } else { &source.title }),
        "sessionId": null,
        "status": "idle",
        "forkContext": handoff_context(&events, &source.provider),
        "handoff": {
            "sourceThreadId": source_id,
            "sourceProvider": source.provider,
            "targetProvider": provider,
        },
    });
    state
        .threads()
        .lock()
        .await
        .upsert(patch, false)
        .map(|_| ())
}

async fn maybe_title_new_thread(
    state: &AppState,
    thread_id: &str,
    provisional_title: &str,
    first_message: &str,
) {
    let unchanged = state
        .threads()
        .lock()
        .await
        .get(thread_id)
        .is_some_and(|thread| thread.title == provisional_title);
    if !unchanged {
        return;
    }
    let Some(title_provider) = state.provider("claude") else {
        return;
    };
    let Some(title) = title_provider.title_conversation(first_message).await else {
        return;
    };
    let message = {
        let mut store = state.threads().lock().await;
        let still_unchanged = store
            .get(thread_id)
            .is_some_and(|thread| thread.title == provisional_title);
        if !still_unchanged {
            return;
        }
        if store
            .upsert(json!({"id": thread_id, "title": title}), true)
            .is_err()
        {
            return;
        }
        state.threads_snapshot_locked(&store)
    };
    state.publish(message);
}

pub(crate) fn make_emit(state: AppState, thread_id: String) -> EmitFn {
    Arc::new(move |event: Value| {
        // record_thread_event ne consomme que done/error (automations.rs) :
        // tester ICI évite un clone profond du Value (deltas, tool_result
        // jusqu'à 64 Ko) et un spawn tokio par événement de streaming.
        let kind = event.get("kind").and_then(Value::as_str).unwrap_or("");
        if matches!(kind, "done" | "error") {
            let automation_state = state.clone();
            let automation_thread_id = thread_id.clone();
            let automation_event = event.clone();
            tokio::spawn(async move {
                crate::automations::record_thread_event(
                    &automation_state,
                    &automation_thread_id,
                    &automation_event,
                )
                .await;
            });
        }
        let payload = json!({
            "type": "event",
            "threadId": thread_id,
            "event": event,
        });
        if let Ok(s) = serde_json::to_string(&payload) {
            state.publish(s);
        }
    })
}

/// `session/request_permission` ACP (Kimi) → spec d'interaction fidèle
/// (plan 046 étape 5) : les `optionId` traversent OPAQUES.
///
/// - AskUserQuestion (`toolCall.title` ou optionIds `q<i>_opt_<j>`/`q<i>_skip`)
///   ⇒ `user_input` à UNE question dont les options portent `value` = optionId
///   (l'UI affiche le label, renvoie l'id) ; Skip/fermeture ⇒ le provider
///   traduit en `cancelled`.
/// - Permission ordinaire et review de plan ⇒ `approval` avec `choices[]`
///   dynamiques dans l'ordre EXACT reçu.
/// - Sans options ⇒ None (refus sûr côté provider).
fn describe_acp_permission(params: &Value) -> Option<Value> {
    let options = params
        .get("options")
        .and_then(Value::as_array)
        .filter(|o| !o.is_empty())?;
    let title = params
        .pointer("/toolCall/title")
        .and_then(Value::as_str)
        .unwrap_or("Permission");
    // Premier contenu texte du toolCall = description/question, borné.
    let detail: String = params
        .pointer("/toolCall/content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|c| {
            c.pointer("/content/text")
                .and_then(Value::as_str)
                .or_else(|| {
                    c.get("path").and_then(Value::as_str) // diff → chemin seul, jamais le contenu
                })
        })
        .collect::<Vec<_>>()
        .join(" · ")
        .chars()
        .take(400)
        .collect();

    let is_question_id = |id: &str| {
        id.starts_with('q')
            && id[1..]
                .split_once('_')
                .map(|(n, rest)| {
                    !n.is_empty()
                        && n.chars().all(|c| c.is_ascii_digit())
                        && (rest == "skip" || rest.starts_with("opt_"))
                })
                .unwrap_or(false)
    };
    let all_question_ids = options.iter().all(|o| {
        o.get("optionId")
            .and_then(Value::as_str)
            .map(is_question_id)
            .unwrap_or(false)
    });
    if title == "AskUserQuestion" || all_question_ids {
        // Une seule question (Kimi 0.26 dégrade le multi-question) ; le Skip
        // n'est pas une option de champ : le bouton Annuler du formulaire fait
        // ce chemin (⇒ cancelled côté provider).
        let field_options: Vec<Value> = options
            .iter()
            .filter(|o| {
                o.get("kind").and_then(Value::as_str) != Some("reject_once")
                    && o.get("kind").and_then(Value::as_str) != Some("reject_always")
            })
            .map(|o| {
                json!({
                    "label": o.get("name").and_then(Value::as_str).unwrap_or("?"),
                    "value": o.get("optionId").cloned().unwrap_or(Value::Null),
                })
            })
            .collect();
        return Some(json!({
            "interactionType": "user_input",
            "title": "Kimi a une question",
            "fields": [{
                "id": "q0",
                "question": if detail.is_empty() { title.to_string() } else { detail },
                "options": field_options,
                "allowOther": false,
                "secret": false,
            }],
        }));
    }

    let choices: Vec<Value> = options
        .iter()
        .map(|o| {
            json!({
                "optionId": o.get("optionId").cloned().unwrap_or(Value::Null),
                "label": o.get("name").and_then(Value::as_str).unwrap_or("?"),
                "kind": o.get("kind").cloned().unwrap_or(Value::Null),
            })
        })
        .collect();
    Some(json!({
        "interactionType": "approval",
        "title": title,
        "detail": detail,
        "choices": choices,
    }))
}

fn describe_server_request(method: &str, params: &Value) -> Option<Value> {
    if method == "session/request_permission" {
        return describe_acp_permission(params);
    }
    // Claude Code, `--permission-prompt-tool stdio` : la carte (choix du
    // terminal, questions, plan) et la réponse au CLI vivent ensemble dans
    // `atelier_providers::claude_permissions`. Les choix dynamiques mettent
    // la carte hors du cache « toujours autoriser » d'Atelier : c'est le CLI
    // qui retient les règles qu'on lui rend.
    if method == "claude/can_use_tool" {
        return Some(atelier_providers::claude_interaction_spec(params));
    }
    // Antigravity : agy n'offre que « autoriser » et « refuser » ; la carte
    // ajoute « toujours pour ce fil » ou « toujours les modifications », que
    // le provider retient lui-même (conception v2, D10). Revue de plan : le
    // plan en entier.
    if method == atelier_providers::ANTIGRAVITY_PERMISSION_METHOD {
        return Some(atelier_providers::antigravity_interaction_spec(params));
    }
    let approval = matches!(
        method,
        "execCommandApproval"
            | "applyPatchApproval"
            | "item/commandExecution/requestApproval"
            | "item/fileChange/requestApproval"
            | "item/permissions/requestApproval"
    );
    if approval {
        let detail = params
            .get("command")
            .and_then(Value::as_str)
            .or_else(|| params.get("path").and_then(Value::as_str))
            .or_else(|| params.get("file").and_then(Value::as_str))
            .map(str::to_string)
            .or_else(|| params.get("permissions").map(Value::to_string))
            .unwrap_or_default();
        return Some(json!({
            "interactionType": "approval",
            "title": if method.contains("fileChange") || method == "applyPatchApproval" {
                "Modification de fichiers"
            } else if method == "item/permissions/requestApproval" {
                "Permissions additionnelles"
            } else {
                "Exécution de commande"
            },
            "detail": detail.chars().take(2000).collect::<String>(),
            "itemId": params.get("itemId").cloned().unwrap_or(Value::Null),
        }));
    }
    if method == "item/tool/requestUserInput" {
        let fields = params
            .get("questions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .take(3)
            .map(|question| {
                json!({
                    "id": question.get("id").and_then(Value::as_str).unwrap_or(""),
                    "question": question.get("question").and_then(Value::as_str).unwrap_or(""),
                    "header": question.get("header").cloned().unwrap_or(Value::Null),
                    "options": question.get("options").cloned().unwrap_or_else(|| json!([])),
                    "allowOther": question.get("isOther").and_then(Value::as_bool).unwrap_or(false),
                    "secret": question.get("isSecret").and_then(Value::as_bool).unwrap_or(false),
                })
            })
            .collect::<Vec<_>>();
        return Some(json!({
            "interactionType":"user_input",
            "title":"L'agent a besoin d'une réponse",
            "fields": fields,
            "itemId": params.get("itemId").cloned().unwrap_or(Value::Null),
        }));
    }
    if method == "mcpServer/elicitation/request" {
        return Some(json!({
            "interactionType":"mcp_elicitation",
            "title": format!("MCP {}", params.get("serverName").and_then(Value::as_str).unwrap_or("?")),
            "detail": params.get("message").and_then(Value::as_str).unwrap_or(""),
            "urlDomain": params.get("url").and_then(Value::as_str).unwrap_or(""),
        }));
    }
    None
}

fn summarize_interaction(spec: &Value, response: &Value) -> String {
    match spec.get("interactionType").and_then(Value::as_str) {
        Some("approval") => {
            // Choix dynamique (Kimi) : afficher le LABEL du choix, jamais un
            // contenu sensible — l'optionId brut n'apparaît qu'en repli borné.
            if let Some(oid) = response.get("optionId").and_then(Value::as_str) {
                let label = spec
                    .get("choices")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .find(|c| c.get("optionId").and_then(Value::as_str) == Some(oid))
                    .and_then(|c| c.get("label").and_then(Value::as_str))
                    .unwrap_or(oid);
                let mut out: String = label.chars().take(80).collect();
                if let Some(consigne) = response
                    .get("message")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|m| !m.is_empty())
                {
                    let court: String = consigne.chars().take(80).collect();
                    out.push_str(&format!(" · « {court} »"));
                }
                if response.get("cancelTurn").and_then(Value::as_bool) == Some(true) {
                    out.push_str(" · tour annulé");
                }
                return out;
            }
            if response.get("cancelTurn").and_then(Value::as_bool) == Some(true) {
                "tour annulé".into()
            } else if response.get("allow").and_then(Value::as_bool) == Some(true) {
                if response.get("scope").and_then(Value::as_str) == Some("session") {
                    "toujours autorisé pour cette session".into()
                } else {
                    "autorisé une fois".into()
                }
            } else {
                "refusé".into()
            }
        }
        Some("mcp_elicitation") => {
            if response.get("action").and_then(Value::as_str) == Some("accept") {
                "accepté".into()
            } else {
                "refusé".into()
            }
        }
        _ => {
            let answers = response.get("answers").and_then(Value::as_object);
            spec.get("fields")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|field| {
                    let id = field.get("id").and_then(Value::as_str)?;
                    let answer = answers?.get(id)?.as_str()?;
                    let label = field.get("header").and_then(Value::as_str).unwrap_or(id);
                    let shown: String =
                        if field.get("secret").and_then(Value::as_bool) == Some(true) {
                            "•••".into()
                        } else {
                            // Option à valeur opaque (Kimi) : afficher le label
                            // du choix, pas l'id wire.
                            field
                                .get("options")
                                .and_then(Value::as_array)
                                .into_iter()
                                .flatten()
                                .find(|o| o.get("value").and_then(Value::as_str) == Some(answer))
                                .and_then(|o| o.get("label").and_then(Value::as_str))
                                .unwrap_or(answer)
                                .chars()
                                .take(60)
                                .collect()
                        };
                    Some(format!("{label}: {shown}"))
                })
                .collect::<Vec<_>>()
                .join(" · ")
                .chars()
                .take(200)
                .collect()
        }
    }
}

// The provider callback is synchronous. A blocking consumer keeps persistence and
// Git off Tokio's network workers; byte permits live through processing, not just
// dequeue. One oversized event is admitted alone (it already exists at the API
// boundary); it cannot multiply the configured queue budget.
struct EventBudget { bytes: usize, closed: bool, senders: usize, queue: std::collections::VecDeque<(Value,usize)> }
struct EventQueueBudget { state: std::sync::Mutex<EventBudget>, changed: std::sync::Condvar, max: usize }
struct EventSender { budget: Arc<EventQueueBudget> }
impl Clone for EventSender {
    fn clone(&self) -> Self {
        self.budget.state.lock().unwrap_or_else(|e| e.into_inner()).senders += 1;
        Self { budget:self.budget.clone() }
    }
}
impl Drop for EventSender {
    fn drop(&mut self) {
        self.budget.state.lock().unwrap_or_else(|e| e.into_inner()).senders -= 1;
        self.budget.changed.notify_all();
    }
}
struct QueuedEvent { value: Option<Value>, bytes: usize, budget: Arc<EventQueueBudget> }
impl Drop for QueuedEvent {
    fn drop(&mut self) {
        self.budget.state.lock().unwrap_or_else(|e| e.into_inner()).bytes -= self.bytes;
        self.budget.changed.notify_all();
    }
}
struct EventReceiver { budget: Arc<EventQueueBudget> }
impl EventReceiver {
    fn recv(&self) -> Option<QueuedEvent> {
        let mut state = self.budget.state.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if let Some((value, bytes)) = state.queue.pop_front() {
                self.budget.changed.notify_all();
                return Some(QueuedEvent { value:Some(value), bytes, budget:self.budget.clone() });
            }
            if state.closed || state.senders == 0 { return None; }
            state = self.budget.changed.wait(state).unwrap_or_else(|e| e.into_inner());
        }
    }
}
impl Drop for EventReceiver {
    fn drop(&mut self) {
        let mut state = self.budget.state.lock().unwrap_or_else(|e| e.into_inner());
        state.closed = true;
        state.queue.clear();
        self.budget.changed.notify_all();
    }
}
impl EventSender {
    fn close(&self) {
        self.budget.state.lock().unwrap_or_else(|e| e.into_inner()).closed = true;
        self.budget.changed.notify_all();
    }
    fn send(&self, value: Value) -> Result<(), ()> {
        struct Counter(usize);
        impl std::io::Write for Counter {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> { self.0 += bytes.len(); Ok(bytes.len()) }
            fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
        }
        let mut counter = Counter(0);
        let _ = serde_json::to_writer(&mut counter, &value);
        let bytes = counter.0.max(1);
        let enqueue = || {
            let mut state = self.budget.state.lock().unwrap_or_else(|e| e.into_inner());
            while !state.closed && (state.queue.len() >= 128 || (state.bytes > 0 && state.bytes.saturating_add(bytes) > self.budget.max)) {
                state = self.budget.changed.wait(state).unwrap_or_else(|e| e.into_inner());
            }
            if state.closed { return Err(()); }
            state.bytes += bytes;
            let merged = state.queue.back_mut().is_some_and(|(previous, previous_bytes)| {
                if coalesce_provider_delta(previous, &value) { *previous_bytes += bytes; true } else { false }
            });
            if !merged { state.queue.push_back((value,bytes)); }
            tracing::trace!(queued_bytes = state.bytes, queued_events = state.queue.len(), event_bytes = bytes, "provider event queue");
            self.budget.changed.notify_all();
            Ok(())
        };
        if tokio::runtime::Handle::try_current().is_ok_and(|handle| handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread) {
            tokio::task::block_in_place(enqueue)
        } else { enqueue() }
    }
}
fn coalesce_provider_delta(previous: &mut Value, next: &Value) -> bool {
    let (Some(left), Some(right)) = (previous.as_object_mut(),next.as_object()) else { return false; };
    if !matches!(left.get("kind").and_then(Value::as_str),Some("delta" | "thinking_delta"))
        || left.len() != right.len()
        || left.iter().any(|(key,value)| key != "text" && right.get(key) != Some(value)) { return false; }
    let Some(tail) = right.get("text").and_then(Value::as_str) else { return false; };
    let Some(Value::String(text)) = left.get_mut("text") else { return false; };
    if text.len().saturating_add(tail.len()) > 64 * 1024 { return false; }
    text.push_str(tail);
    true
}

fn provider_event_queue(max_bytes: usize) -> (EventSender, EventReceiver) {
    let budget = Arc::new(EventQueueBudget { state:std::sync::Mutex::new(EventBudget { bytes:0, closed:false, senders:1, queue:std::collections::VecDeque::new() }), changed:std::sync::Condvar::new(), max:max_bytes });
    (EventSender { budget:budget.clone() }, EventReceiver { budget })
}

fn make_interaction_relay(
    state: AppState,
    thread_id: String,
    tx: EventSender,
) -> InteractionFn {
    Arc::new(move |method: String, params: Value| {
        let state = state.clone();
        let thread_id = thread_id.clone();
        let tx = tx.clone();
        Box::pin(async move {
            let spec = describe_server_request(&method, &params)?;
            // Le cache « toujours autoriser » d'Atelier ne répond JAMAIS à la
            // place d'une permission à choix dynamiques (Kimi) : seul le choix
            // `approve_always` transmis à Kimi installe la règle de session
            // (plan 046 étape 5). Il ne court-circuite que les approbations
            // legacy oui/non (Codex).
            if spec.get("interactionType").and_then(Value::as_str) == Some("approval")
                && spec.get("choices").is_none()
                && state.approval_sessions().lock().await.contains(&thread_id)
            {
                return Some(json!({"allow":true,"scope":"session"}));
            }
            let request_id = format!("int-{}", uuid::Uuid::new_v4());
            let (answer_tx, answer_rx) = tokio::sync::oneshot::channel();
            state.interaction_waiters().lock().await.insert(
                request_id.clone(),
                crate::state::InteractionWaiter {
                    thread_id: thread_id.clone(),
                    tx: answer_tx,
                },
            );
            let mut pending = spec.clone();
            if let Some(obj) = pending.as_object_mut() {
                obj.insert("kind".into(), json!("interaction"));
                obj.insert("requestId".into(), json!(request_id));
                obj.insert("state".into(), json!("pending"));
            }
            let parent = crate::delegation::parent_a_prevenir(&state, &thread_id).await;
            if let Some(cible) = &parent {
                crate::delegation::relayer_carte_au_parent(&state, cible, &pending);
            }
            let _ = tx.send(pending);
            // Question restée sans réponse (délai, tour fini, relais annulé
            // par le provider) : la carte passe « expirée », jamais en
            // suspens pour toujours.
            let mut garde = CarteOuverte {
                state: state.clone(),
                request_id: request_id.clone(),
                spec: Some(spec.clone()),
                tx: tx.clone(),
                parent: parent.clone(),
            };
            // Claude attend comme le terminal : sans limite pratique (la
            // demande est close avec le tour). Les autres gardent 120 s.
            // agy aussi attend sans limite : 120 s couperaient l'outil.
            let delai = if method == "claude/can_use_tool"
                || method == atelier_providers::ANTIGRAVITY_PERMISSION_METHOD
            {
                3600
            } else {
                120
            };
            match tokio::time::timeout(std::time::Duration::from_secs(delai), answer_rx).await {
                Ok(Ok(response)) => {
                    garde.spec = None;
                    let answer_summary = summarize_interaction(&spec, &response);
                    let mut answered = spec;
                    if let Some(obj) = answered.as_object_mut() {
                        obj.insert("kind".into(), json!("interaction"));
                        obj.insert("requestId".into(), json!(request_id));
                        obj.insert("state".into(), json!("answered"));
                        obj.insert("answerSummary".into(), json!(answer_summary));
                    }
                    if let Some(cible) = &parent {
                        crate::delegation::relayer_carte_au_parent(&state, cible, &answered);
                    }
                    let _ = tx.send(answered);
                    Some(response)
                }
                _ => None,
            }
        })
    })
}

/// Carte d'interaction en attente. À sa chute sans réponse, le waiter est
/// retiré et la carte passe « expirée » — que ce soit au délai ou parce que
/// le provider a abandonné la demande (tour conclu, Stop).
struct CarteOuverte {
    state: AppState,
    request_id: String,
    spec: Option<Value>,
    tx: EventSender,
    parent: Option<crate::delegation::ParentAPrevenir>,
}

impl Drop for CarteOuverte {
    fn drop(&mut self) {
        let Some(mut expired) = self.spec.take() else { return };
        if let Some(obj) = expired.as_object_mut() {
            obj.insert("kind".into(), json!("interaction"));
            obj.insert("requestId".into(), json!(self.request_id));
            obj.insert("state".into(), json!("expired"));
        }
        if let Some(cible) = &self.parent {
            crate::delegation::relayer_carte_au_parent(&self.state, cible, &expired);
        }
        let _ = self.tx.send(expired);
        let state = self.state.clone();
        let request_id = std::mem::take(&mut self.request_id);
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            rt.spawn(async move {
                state.interaction_waiters().lock().await.remove(&request_id);
            });
        }
    }
}

/// Handle `send` WS message. Returns immediate replies; streaming events go via bus.
/// Niveau de service du tour (mode Fast Codex → `service_tier = "priority"`).
/// Champ explicite `fastMode` du message ; comme `model`/`effort`, un renvoi
/// « nu » (rewind, tour auto-review) reprend le dernier choix du MÊME provider,
/// jamais celui d'un autre. Défaut : Standard, aucun niveau forcé.
pub(crate) fn turn_fast_mode(msg: &Value, last_turn: &Value, same_provider: bool) -> bool {
    msg.get("fastMode")
        .and_then(Value::as_bool)
        .or_else(|| {
            same_provider
                .then(|| last_turn.get("fastMode").and_then(Value::as_bool))
                .flatten()
        })
        .unwrap_or(false)
}

/// `/ref [affirmation]` — gâchette déterministe de la recherche de référence.
/// Expansion CÔTÉ APP, avant tout provider : le geste est identique dans les
/// chats Claude, Grok, Codex ou Kimi (un skill Claude Code ne vivrait que
/// chez Claude, et resterait une suggestion — ici c'est une gâchette).
/// Sans texte après /ref, l'affirmation vient de la sélection en direct
/// (< 15 min) ; sans ni l'un ni l'autre → erreur immédiate, aucun tour parti.
pub fn expand_ref_command(
    prompt: &str,
    selection: Option<crate::evidence::EvidenceSupports>,
) -> Result<Option<String>, String> {
    let trimmed = prompt.trim_start();
    let rest = if trimmed == "/ref" {
        ""
    } else if let Some(rest) = trimmed.strip_prefix("/ref ") {
        rest
    } else {
        return Ok(None);
    };
    let (claim, origin) = if !rest.trim().is_empty() {
        (rest.trim().to_string(), String::new())
    } else if let Some(sel) = selection.filter(|s| !s.text.trim().is_empty()) {
        let origin = match (sel.file.as_deref(), sel.lines.as_deref()) {
            (Some(file), Some(lines)) => format!(" (sélectionnée dans {file}, {lines})"),
            (Some(file), None) => format!(" (sélectionnée dans {file})"),
            _ => String::new(),
        };
        (sel.text.trim().to_string(), origin)
    } else {
        return Err(
            "/ref : aucune sélection récente — sélectionne une phrase dans l'éditeur ou tape /ref <affirmation>".into(),
        );
    };
    Ok(Some(format!(
        "Trouve dans la littérature un passage EXACT qui appuie cette affirmation{origin} :\n\n« {claim} »\n\nMéthode : cherche d'abord avec l'outil terminal atelier-zotero-passages (`search --corpus --query <l'affirmation> --limit 5`). Cherche aussi dans Ragdoc avec atelier-kb-rs ragdoc-search, puis récupère chaque passage exact avec atelier-kb-rs ragdoc-passage --chunk <chunkId> (et --hash <content_sha256> lorsque fourni). Réponds avec au plus 3 passages, le meilleur d'abord : pour chacun, son markdownLink SEUL dans son propre paragraphe (ligne vide avant et après), suivi d'un paragraphe d'une seule ligne expliquant pourquoi il appuie l'affirmation. Cite uniquement des passages réellement retournés par les outils — jamais de citation inventée. Si rien de probant n'existe, dis-le clairement."
    )))
}

/// Consigne portée par le fil (`extra.consigne.texte`). Le fil stocke une
/// COPIE du texte, pas seulement l'identifiant : modifier ou supprimer une
/// consigne du catalogue ne doit pas réécrire le sens d'une conversation
/// déjà en cours. Le frontend rafraîchit cette copie à chaque envoi.
fn consigne_du_fil(previous: Option<&atelier_store::Thread>) -> Option<String> {
    previous?
        .extra
        .get("consigne")?
        .get("texte")?
        .as_str()
        .map(str::trim)
        .filter(|texte| !texte.is_empty())
        .map(str::to_string)
}

/// Bloc de message qui annonce une consigne de fil CHANGÉE en cours de
/// session Claude. Le CLI fige son prompt système au premier tour, consigne
/// (`--append-system-prompt`) comprise, jusqu'à la prochaine compaction
/// (`--system-prompt-snapshot`, actif par défaut, CLI 2.1.282 — sonde
/// 2026-09-25 : consigne changée ou retirée, le modèle suivait toujours
/// l'ancienne). `consigneClaude` retient la consigne que la session connaît ;
/// le bloc ne part qu'une fois par changement. Session neuve : rien, le
/// prompt système la porte.
fn consigne_a_annoncer(
    previous: Option<&atelier_store::Thread>,
    courante: Option<&str>,
) -> Option<String> {
    let thread = previous?;
    let session = thread.session_id.as_deref().filter(|s| !s.is_empty())?;
    let connue = thread
        .extra
        .get("consigneClaude")
        .filter(|c| c.get("session").and_then(Value::as_str) == Some(session))
        .and_then(|c| c.get("texte"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty());
    match (courante, connue) {
        (Some(c), Some(k)) if c == k => None,
        (Some(c), _) => Some(format!(
            "\n\n<atelier-consigne-du-fil>\nThe user changed the standing instruction for this conversation. From now on follow this one; it replaces any earlier standing instruction, including the one in your system prompt:\n{c}\n</atelier-consigne-du-fil>"
        )),
        (None, Some(_)) => Some(
            "\n\n<atelier-consigne-du-fil>\nThe user removed the standing instruction for this conversation. Stop applying it, including the one in your system prompt.\n</atelier-consigne-du-fil>"
                .to_string(),
        ),
        (None, None) => None,
    }
}

fn native_session_binding(
    state: AppState,
    thread_id: String,
    expected_previous: Option<String>,
) -> SessionBindingFn {
    Arc::new(move |native_id: String| {
        let state = state.clone();
        let thread_id = thread_id.clone();
        let expected_previous = expected_previous.clone();
        Box::pin(async move {
            if native_id.trim().is_empty() {
                return Err("identifiant de session native vide".into());
            }
            let snapshot = {
                let mut store = state.threads().lock().await;
                let Some(existing) = store.get(&thread_id) else {
                    return Err(format!("liaison de session périmée: le fil Atelier {thread_id} a été supprimé"));
                };
                let current = existing.session_id.clone();
                if current != expected_previous && current.as_deref() != Some(native_id.as_str()) {
                    return Err(format!(
                        "liaison de session périmée: le fil Atelier {thread_id} a déjà changé de session"
                    ));
                }
                store
                .upsert_durable(json!({"id":thread_id,"sessionId":native_id}), true)
                    .map_err(|error| format!("impossible de sauvegarder la session native: {error}"))?;
                state.threads_snapshot_locked(&store)
            };
            state.publish(snapshot);
            Ok(())
        })
    })
}

pub async fn handle_send(state: &AppState, msg: &Value) -> Vec<String> {
    let preparation_cancelled = crate::ws_dispatch::send_cancel_flag();
    let thread_id = msg
        .get("threadId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let provider = msg
        .get("provider")
        .and_then(|v| v.as_str())
        .unwrap_or("fake")
        .to_string();
    let prompt = msg
        .get("prompt")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let inputs = msg.get("inputs").and_then(Value::as_array).cloned();
    let project_root = msg
        .get("projectRoot")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let client_mid = msg
        .get("clientMessageId")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let folder_settings =
        atelier_store::read_settings(&state.settings_path()).unwrap_or(Value::Null);
    let additional_directories = crate::project_folders::writable(
        &project_root,
        &folder_settings,
        msg.get("additionalDirectories"),
    );
    let title = msg
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let first_message = first_message_for_title(msg, &prompt);
    let wordless = is_wordless(msg);

    if thread_id.is_empty() {
        return vec![err_json("threadId requis")];
    }

    // /ref : expansion après le titre (le fil garde « /ref … » comme titre,
    // pas le prompt structuré) et avant toute instruction ambiante.
    let prompt = match expand_ref_command(&prompt, crate::evidence::fig_selection_supports(900)) {
        Ok(Some(expanded)) => expanded,
        Ok(None) => prompt,
        Err(message) => return vec![err_json(message)],
    };

    let Some(provider_impl) = state.provider(&provider) else {
        return vec![err_json(format!(
            "provider inconnu ou non branché en Rust: {provider} (fake toujours; claude/codex/grok/opencode si binaires; API via api_providers.json)"
        ))];
    };

    // Reserve the id before handoff, thread mutation, or provider execution.
    // Two sockets racing with the same id therefore share one receipt and
    // cannot create two provider turns.
    let _reserved_receipt = if let Some(client_message_id) = client_mid.as_deref() {
        let fingerprint = request_fingerprint(msg);
        match state.receipts().reserve(client_message_id, &fingerprint, &thread_id, &provider) {
            Ok(ReceiptReservation::New(receipt)) => Some(receipt),
            Ok(ReceiptReservation::Existing(receipt)) => {
                return receipt_replies(state, &receipt).await;
            }
            Ok(ReceiptReservation::Collision(receipt)) => {
                return vec![receipt_collision(msg, &receipt)];
            }
            Err(error) => {
                tracing::warn!(client_message_id, %error, "receipt reservation failed");
                return vec![crate::ws_dispatch::failure(
                    msg,
                    "RECEIPT_STORAGE_UNAVAILABLE",
                    "Impossible de confirmer durablement cet envoi.",
                )];
            }
        }
    } else {
        None
    };
    if let Err(error) =
        prepare_provider_handoff(state, msg, &thread_id, &provider, &project_root).await
    {
        update_receipt(state, client_mid.as_deref(), "failed", None, None, Some(&error)).await;
        return vec![err_json(error)];
    }

    if msg.get("origin").and_then(Value::as_str) != Some("agent_link") {
        crate::agent_mailbox::recharger_apres_message_humain(state, &thread_id).await;
    }
    let previous = state.threads().lock().await.get(&thread_id).cloned();
    if msg.get("origin").and_then(Value::as_str) == Some("agent_link") {
        let from = msg
            .get("agentFromThreadId")
            .and_then(Value::as_str)
            .unwrap_or("");
        let to = msg
            .get("agentToThreadId")
            .and_then(Value::as_str)
            .unwrap_or("");
        let relation_is_live = {
            let store = state.threads().lock().await;
            store.get(from).is_some()
                && store.get(to).is_some()
                && (store
                    .get(to)
                    .and_then(|thread| thread.agent_link.as_ref())
                    .is_some_and(|link| link.parent_thread_id == from)
                    || store
                        .get(from)
                        .and_then(|thread| thread.agent_link.as_ref())
                        .is_some_and(|link| link.parent_thread_id == to))
        };
        if !relation_is_live {
            update_receipt(
                state,
                client_mid.as_deref(),
                "failed",
                None,
                None,
                Some("agent_link_relation_revoked"),
            )
            .await;
            return vec![err_json("agent_link_relation_revoked")];
        }
    }
    if previous.as_ref().is_some_and(|thread| {
        thread.provider != provider
            && (thread.session_id.is_some() || state.journal().has_journal(&thread_id))
    }) {
        let current = previous
            .as_ref()
            .map(|thread| thread.provider.as_str())
            .unwrap_or("unknown");
        update_receipt(
            state,
            client_mid.as_deref(),
            "failed",
            None,
            None,
            Some("provider immuable pour ce fil"),
        )
        .await;
        return vec![err_json(format!(
            "provider immuable pour ce fil ({current}); créer un handoff vers {provider}"
        ))];
    }
    let auto_title = should_auto_title(previous.as_ref(), title.as_deref());
    let last_turn = previous
        .as_ref()
        .and_then(|thread| thread.extra.get("lastTurn"))
        .cloned()
        .unwrap_or_else(|| json!({}));
    let same_provider =
        last_turn.get("provider").and_then(Value::as_str) == Some(provider.as_str());
    let permission_mode = msg
        .get("permissionMode")
        .and_then(|v| v.as_str())
        .or_else(|| last_turn.get("permissionMode").and_then(Value::as_str))
        .map(str::to_string);
    let provisional_title = provisional_title(msg, &first_message);

    let provider_prompt = previous
        .as_ref()
        .and_then(|thread| thread.extra.get("forkContext"))
        .and_then(Value::as_str)
        .filter(|context| !context.is_empty())
        .map(|context| format!("{context}{prompt}"))
        .unwrap_or_else(|| prompt.clone());
    let provider_prompt = format!(
        "{}{}",
        provider_prompt,
        crate::project_folders::context(&project_root, &folder_settings)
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
    let consigne_courante = consigne_du_fil(previous.as_ref());
    let provider_prompt = match (provider == "claude"
        && !state.harness().is_running(&thread_id).await)
        .then(|| consigne_a_annoncer(previous.as_ref(), consigne_courante.as_deref()))
        .flatten()
    {
        Some(bloc) => format!("{provider_prompt}{bloc}"),
        None => provider_prompt,
    };
    // Noyau Python persistant (chantier 5) : allumé ou coupé en cours de
    // session, l'agent l'apprend dans le message, une fois par changement.
    let kernel_announced = (!state.harness().is_running(&thread_id).await)
        .then(|| crate::kernel::announcement(previous.as_ref(), &provider))
        .flatten();
    let provider_prompt = match &kernel_announced {
        Some((bloc, _)) => format!("{provider_prompt}{bloc}"),
        None => provider_prompt,
    };
    let kernel_announced = kernel_announced.map(|(_, on)| on);
    // Cellules modifiées et relancées à la main depuis le panneau : l'agent
    // les apprend au tour suivant, une fois chacune.
    let kernel_user_cells = (!state.harness().is_running(&thread_id).await)
        .then(|| crate::kernel::user_cells_block(state, &thread_id, previous.as_ref(), &provider))
        .flatten();
    let provider_prompt = match &kernel_user_cells {
        Some((bloc, _)) => format!("{provider_prompt}{bloc}"),
        None => provider_prompt,
    };
    let kernel_user_cells = kernel_user_cells.map(|(_, last)| last);
    let discussion_document = msg
        .get("discussionDocument")
        .and_then(Value::as_str)
        .or_else(|| previous.as_ref().and_then(|thread| {
            thread.extra.get("discussionDocument").and_then(Value::as_str)
        }));
    let provider_prompt = with_discussion_workspace_instruction(
        provider_prompt,
        &project_root,
        discussion_document,
    );
    // Cadence d'injection (2026-07-19) : ces blocs étaient REcollés à chaque
    // message alors que l'historique natif du provider les conserve tous — une
    // conversation Kimi à 7 sources a dépassé les 2 Mo de la limite API. Les
    // instructions statiques (galerie, zotero) ne partent qu'au PREMIER tour de
    // la session provider ; le bloc KB repart seulement si son hash change.
    // blocksSeededFor suit la session réellement utilisée : une session neuve
    // (repli provider) re-sème tout au tour suivant.
    let prev_session = previous
        .as_ref()
        .and_then(|t| t.session_id.clone())
        .filter(|s| !s.is_empty());
    let seeded = prev_session.is_some()
        && previous
            .as_ref()
            .and_then(|t| t.extra.get("blocksSeededFor"))
            .and_then(Value::as_str)
            == prev_session.as_deref();
    let provider_prompt = if seeded {
        provider_prompt
    } else {
        let p = with_gallery_tool_instruction(provider_prompt, &project_root, state.server_dir());
        let p = with_zotero_passage_instruction(p, state.server_dir());
        let p = with_figure_qc_instruction(p, state.server_dir());
        let p = with_widget_tool_instruction(p, &provider);
        let p = with_revision_instruction(p);
        with_compute_instruction(p, &provider)
    };
    let reply_voice = atelier_docx::marks::preferred_reply_voice(std::path::Path::new(&project_root));
    let provider_prompt = with_docx_instruction(provider_prompt, &provider, reply_voice.as_deref());
    let provider_prompt = with_pdf_pages_instruction(provider_prompt, &provider);
    let provider_prompt = with_notebook_instruction(provider_prompt, &provider);
    let turn_tools_stamp = crate::agent_mcp::should_launch_mcp(&provider)
        .then(|| crate::agent_mcp::tools_stamp(state.server_dir()))
        .flatten();
    let provider_prompt = with_tools_updated_notice(
        provider_prompt,
        prev_session.is_some(),
        previous.as_ref().and_then(|t| t.extra.get("mcpToolsStamp")).and_then(Value::as_str),
        turn_tools_stamp.as_deref(),
    );
    // Spécialistes (plan specialistes-2026-10-18) : l'agent doit savoir ce
    // que l'utilisateur appelle « spécialiste » et lesquels existent. Même
    // cadence que le bloc KB : premier tour de la session, puis seulement
    // quand la liste change (fiche ajoutée, renommée, masquée).
    let bloc_specialistes = crate::specialists::bloc_contexte(
        &folder_settings,
        &provider,
        previous.as_ref().map_or(true, |t| t.agent_link.is_none()),
    );
    let turn_specialists_hash = bloc_specialistes
        .as_deref()
        .map(crate::specialists::empreinte_bloc);
    let provider_prompt = match bloc_specialistes {
        Some(bloc)
            if !seeded
                || previous
                    .as_ref()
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
        crate::memory::deja_donnes(previous.as_ref())
    } else {
        std::collections::HashSet::new()
    };
    let (provider_prompt, turn_memory_ids) = match crate::memory::bloc_du_tour(
        state,
        &folder_settings,
        &project_root,
        &prompt,
        &memoires_avant,
        &provider,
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
        previous.as_ref().map(|thread| &thread.extra),
    );
    let kb_enriched = format!("{provider_prompt}{}", prepared_kb.block);
    let mut turn_kb_hash: Option<String> = None;
    let provider_prompt = if kb_enriched.len() > pre_kb.len() {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        kb_enriched[pre_kb.len()..].hash(&mut hasher);
        let hash = format!("{:016x}", hasher.finish());
        let prev_hash = previous
            .as_ref()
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
        && state.harness().is_running(&thread_id).await;
    let context_receipt = json!({
        "version":1,
        "provider":provider,
        "consigne":if matches!(provider.as_str(), "codex" | "claude") && !consigne_deferred { consigne_du_fil(previous.as_ref()) } else { None },
        "consigneDeferred":consigne_deferred,
        "sources":prepared_kb.sources,
        "delivery":if prepared_kb.block.is_empty() { "none" } else if kb_injected { "this_turn" } else { "session" },
        "knowledgeText":if kb_injected { prepared_kb.block.trim_start() } else { "" },
    });

    // Plan 057: first-turn envelope for linked child (not shown in user bubble).
    let needs_agent_seed = previous
        .as_ref()
        .and_then(|t| t.agent_link.as_ref())
        .is_some()
        && previous
            .as_ref()
            .and_then(|t| t.extra.get("agentContextSeededAt"))
            .is_none();
    let provider_prompt = if needs_agent_seed {
        if let Some(env) = crate::agent_mcp::maybe_child_envelope(state, &thread_id).await {
            format!("{env}{provider_prompt}")
        } else {
            provider_prompt
        }
    } else {
        provider_prompt
    };

    // Contexte vivant : ce que l'utilisateur regarde en envoyant. Repart à
    // chaque tour (il change d'un message à l'autre) ; jamais pour un
    // message d'agent lié.
    let live_context = (msg.get("origin").and_then(Value::as_str) != Some("agent_link"))
        .then(|| msg.get("liveContext"))
        .flatten();
    let provider_prompt = match crate::live_context::block(live_context, &project_root) {
        Some(bloc) => format!("{provider_prompt}{bloc}"),
        None => provider_prompt,
    };

    let inputs = enrich_structured_inputs(inputs, &prompt, &provider_prompt);

    // Provider change while running: refuse
    if state.harness().is_running(&thread_id).await {
        if let Some(running_p) = state.harness().run_provider(&thread_id).await {
            if running_p != provider {
                update_receipt(
                    state,
                    client_mid.as_deref(),
                    "failed",
                    None,
                    None,
                    Some("changement de provider pendant un run"),
                )
                .await;
                return vec![err_json(format!(
                    "changement de provider ({running_p} → {provider}) impossible pendant un run"
                ))];
            }
        }
    }

    if preparation_cancelled.load(Ordering::SeqCst) {
        update_receipt(
            state,
            client_mid.as_deref(),
            "cancelled",
            None,
            None,
            Some("Envoi annulé avant son démarrage."),
        )
        .await;
        return vec![crate::ws_dispatch::failure(msg, "REQUEST_CANCELLED", "Envoi annulé avant son démarrage.")];
    }
    // Upsert thread — le titre retenu ressort du bloc : la provenance des
    // figures le recopie tel quel (spec 2026-08-27 B, `threadTitle`), et c'est
    // le seul endroit qui l'arbitre entre auto-titrage, titre client et titre
    // déjà en base.
    let thread_title = {
        let mut store = state.threads().lock().await;
        let prev = store.get(&thread_id).cloned();
        let mut patch = json!({
            "id": thread_id,
            "projectRoot": project_root,
            "provider": provider,
            "status": "running",
        });
        let upsert_title = upsert_title(
            auto_title,
            title,
            prev.as_ref().map(|p| p.title.as_str()),
            &provisional_title,
        );
        patch
            .as_object_mut()
            .unwrap()
            .insert("title".into(), json!(upsert_title.clone()));
        let _ = store.upsert(patch, false);
        upsert_title
    };

    let emit = make_emit(state.clone(), thread_id.clone());
    let h = state
        .harness()
        .harness_for(&thread_id, &provider, emit)
        .await;

    let mode = msg.get("mode").and_then(|v| v.as_str()).unwrap_or("");
    let running = state.harness().is_running(&thread_id).await;
    let origin_agent = msg.get("origin").and_then(|v| v.as_str()) == Some("agent_link");
    // Linked-agent deliveries must not create a second user bubble.
    let mut user_event = if origin_agent {
        // L'expéditeur voyage avec la remise : le fil qui la reçoit sait de
        // qui elle vient (un parent range ainsi le rapport de son spécialiste
        // dans la rangée de celui-ci au lieu d'une bulle « Agent »).
        let from = msg.get("agentFromThreadId").and_then(Value::as_str).unwrap_or("");
        let from_provider = state.threads().lock().await.get(from).map(|t| t.provider.clone()).unwrap_or_default();
        let mut ev = json!({"kind":"agent_message","text": prompt, "status":"delivering", "direction":"received"});
        if !from.is_empty() {
            ev["peerThreadId"] = json!(from);
            ev["peerProvider"] = json!(from_provider);
        }
        ev
    } else {
        normalize_display_event(msg)
    };
    // Server-authored snapshot: never accept a client's claim of delivery.
    if !origin_agent {
        user_event["context"] = context_receipt;
        if let Some(trace) = crate::live_context::trace(live_context) {
            user_event["liveContext"] = trace;
        }
    }
    // Channel for provider → harness (async-safe; avoids try_lock races).
    // Bound the dedicated persistence workers and their aggregate queue budget.
    // Controls use separate WS admission and can still interrupt active providers.
    let pump_slot = tokio::select! {
        permit = state.provider_workers().acquire_owned() => permit.expect("provider worker budget"),
        _ = async { while !preparation_cancelled.load(Ordering::SeqCst) { tokio::time::sleep(std::time::Duration::from_millis(25)).await; } } => {
            if !running { let _ = state.threads().lock().await.upsert(json!({"id":thread_id,"status":"idle"}),true); }
            update_receipt(state, client_mid.as_deref(), "cancelled", None, None, Some("Envoi annulé avant son démarrage.")).await;
            return vec![crate::ws_dispatch::failure(msg,"REQUEST_CANCELLED","Envoi annulé avant son démarrage.")];
        },
    };
    let (ev_tx, ev_rx) = provider_event_queue(4 * 1024 * 1024);

    // Steer on active run
    //
    // Claude prend désormais le chemin GÉNÉRIQUE, comme codex et grok. Le
    // détour qui vivait ici (request_cancel + interrupt + attente, puis
    // départ en tour normal) datait du CLI lancé en one-shot avec stdin
    // FERMÉ : son seul steer possible était un kill + `--resume`, et l'EOF du
    // process tué consommait l'unique terminal du tour — « session terminée
    // sans résultat », chrono infini, file de relances bloquée, Stop
    // inopérant (Thierry 2026-08-23). Depuis la session vivante (plan phase E),
    // `claude.rs` garde stdin ouvert pendant le tour : un steer n'y ÉCRIT
    // qu'une ligne, sans toucher au process — plus de second EOF, donc plus
    // de terminal volé, et le message est pris dans le tour courant au lieu
    // d'en démarrer un nouveau. Sans run vivant, le provider retombe
    // lui-même sur le tour normal avec `--resume`.
    if running && mode != "queue" {
        let turn_id = {
            let mut guard = h.lock().await;
            guard.steer(client_mid.as_deref(), Some(user_event.clone()))
        };
        let turn_id = match turn_id {
            Ok(turn_id) => turn_id,
            Err(error) => {
                update_receipt(state, client_mid.as_deref(), "failed", None, None, Some(&error.to_string())).await;
                let message = format!("Impossible de sauvegarder le message avant son envoi: {error}");
                return vec![crate::ws_dispatch::failure(
                    msg,
                    "JOURNAL_STORAGE_UNAVAILABLE",
                    &message,
                )];
            }
        };
        if let Some(turn_id) = turn_id {
            let cancelled = Arc::new(AtomicBool::new(false));
            let cancelled_probe = Arc::clone(&cancelled);
            let pimpl = Arc::clone(&provider_impl);
            let session_id = state
                .threads()
                .lock()
                .await
                .get(&thread_id)
                .and_then(|t| t.session_id.clone());
            let tx = ev_tx.clone();
            let interaction =
                make_interaction_relay(state.clone(), thread_id.clone(), ev_tx.clone());
            // Un steer codex qui échoue retombe sur thread/resume DANS le
            // provider : sans cette capacité, le fil était repris sans les
            // serveurs MCP d'Atelier (outils disparus en cours de session,
            // 2026-08-29). Calculée AVANT la requête — `session_id` y est
            // déplacé.
            let steer_mcp = atelier_mcp_for_turn(
                state,
                &thread_id,
                &project_root,
                &provider,
                session_id.clone(),
                &turn_id,
                previous.as_ref(),
            )
            .await;
            let session_binding = native_session_binding(
                state.clone(),
                thread_id.clone(),
                session_id.clone(),
            );
            let events_done = ev_tx.clone();
            let req = SendRequest {
                additional_directories: additional_directories.clone(),
                thread_id: thread_id.clone(),
                turn_id: turn_id.clone(),
                prompt: provider_prompt.clone(),
                inputs: inputs.clone(),
                project_root: project_root.clone(),
                session_id,
                model: msg
                    .get("model")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                effort: msg
                    .get("effort")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                fast_mode: msg
                    .get("fastMode")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                permission_mode: msg
                    .get("permissionMode")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                fork_pending: false,
                mode: SendMode::Steer,
                on_event: Arc::new(move |ev| {
                    let _ = tx.send(ev);
                }),
                on_session_opened: Some(session_binding),
                on_interaction: Some(interaction),
                is_cancelled: Arc::new(move || cancelled_probe.load(Ordering::SeqCst)),
                consigne: consigne_du_fil(previous.as_ref()),
                atelier_mcp: steer_mcp,
            };
            // Pump events into harness
            let h_pump = Arc::clone(&h);
            let turn_pump = turn_id.clone();
            let persistence_failure = Arc::new(std::sync::Mutex::new(None::<String>));
            let persistence_pump = persistence_failure.clone();
            let persistence_cancel = cancelled.clone();
            let pump = tokio::task::spawn_blocking(move || {
                let _slot = pump_slot;
                while let Some(mut queued) = ev_rx.recv() {
                    let ev = queued.value.take().expect("queued event");
                    let mut g = h_pump.blocking_lock();
                    let kind = ev.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                    let persisted = if kind == "done" || kind == "error" {
                        g.terminal(&turn_pump, ev)
                    } else {
                        g.emit(&turn_pump, ev, None).map(|_| true)
                    };
                    if let Err(error) = persisted {
                        *persistence_pump.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(error.to_string());
                        persistence_cancel.store(true, Ordering::SeqCst);
                        break;
                    }
                }
            });
            let state_c = state.clone();
            let tid_c = thread_id.clone();
            tokio::spawn(async move {
                // wire cancel flag from harness manager
                loop {
                    if state_c.harness().is_cancelled(&tid_c).await {
                        cancelled.store(true, Ordering::SeqCst);
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    if !state_c.harness().is_running(&tid_c).await {
                        break;
                    }
                }
            });
            let receipt_state = state.clone();
            let receipt_id = client_mid.clone();
            let receipt_turn_id = turn_id.clone();
            tokio::spawn(async move {
                let result = pimpl.send(req).await;
                events_done.close();
                let _ = pump.await;
                let persistence_error = persistence_failure
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .clone();
                update_receipt(
                    &receipt_state,
                    receipt_id.as_deref(),
                    if result.ok && persistence_error.is_none() { "completed" } else { "failed" },
                    Some(&receipt_turn_id),
                    None,
                    persistence_error.as_deref().or(result.error.as_deref()),
                )
                .await;
            });
            let mut replies = threads_reply(state).await;
            if let Some(id) = client_mid.as_deref().and_then(|id| state.receipts().get(id)) {
                replies.insert(0, receipt_message(&id));
            }
            return replies;
        }
    }

    // Start new turn. Pas de verrou d'écrivain par projet : plusieurs chats
    // tournent en même temps sur le même projet, comme Claude Code (décision
    // Thierry 2026-08-25 — le verrou de juillet refusait le second send,
    // d'abord en silence, et un tour zombie le tenait à jamais).
    let snapshot_sha = if project_root.is_empty() {
        None
    } else {
        let root = project_root.clone();
        tokio::select! {
            result = crate::ws_dispatch::blocking(move || atelier_workspace::snapshot(&root)) => result.ok().and_then(Result::ok),
            _ = async { while !preparation_cancelled.load(Ordering::SeqCst) { tokio::time::sleep(std::time::Duration::from_millis(25)).await; } } => None,
        }
    };
    if preparation_cancelled.load(Ordering::SeqCst) {
        let _ = state.threads().lock().await.upsert(json!({"id":thread_id,"status":"idle"}), true);
        update_receipt(
            state,
            client_mid.as_deref(),
            "cancelled",
            None,
            None,
            Some("Envoi annulé avant son démarrage."),
        )
        .await;
        let mut replies = threads_reply(state).await;
        replies.push(crate::ws_dispatch::failure(msg, "REQUEST_CANCELLED", "Envoi annulé avant son démarrage."));
        return replies;
    }
    if let Some(snapshot) = snapshot_sha.as_ref() {
        let _ = state
            .threads()
            .lock()
            .await
            .upsert(json!({"id":thread_id,"lastSnapshot":snapshot}), true);
    }
    let turn_id = match {
        let mut guard = h.lock().await;
        guard.start_turn(None, client_mid.as_deref(), Some(user_event))
    } {
        Ok(turn_id) => turn_id,
        Err(error) => {
            let _ = state.threads().lock().await.upsert(json!({"id":thread_id,"status":"idle"}), true);
            update_receipt(state, client_mid.as_deref(), "failed", None, None, Some(&error.to_string())).await;
            let message = format!("Impossible de sauvegarder le message avant son envoi: {error}");
            return vec![crate::ws_dispatch::failure(
                msg,
                "JOURNAL_STORAGE_UNAVAILABLE",
                &message,
            )];
        }
    };
    update_receipt(
        state,
        client_mid.as_deref(),
        "started",
        Some(&turn_id),
        None,
        None,
    )
    .await;
    state
        .harness()
        .set_running(&thread_id, &turn_id, &provider)
        .await;

    let cancelled = preparation_cancelled;
    let cancelled_probe = Arc::clone(&cancelled);
    let state2 = state.clone();
    let tid = thread_id.clone();
    let memoire_root = project_root.clone();
    let memoire_prompt = prompt.clone();
    // Relecture de fin de tour : le réglage que le client a joint à son
    // envoi (le bureau le fait, l'iPhone non) et le message du tour.
    let relecture_reglage = msg.get("autoReview").cloned();
    let relecture_prompt = prompt.clone();
    let h2 = Arc::clone(&h);
    let pimpl = Arc::clone(&provider_impl);
    let session_id = state
        .threads()
        .lock()
        .await
        .get(&thread_id)
        .and_then(|t| t.session_id.clone());
    let model = msg
        .get("model")
        .and_then(|v| v.as_str())
        .or_else(|| {
            same_provider
                .then(|| last_turn.get("model").and_then(Value::as_str))
                .flatten()
        })
        .map(str::to_string);
    let effort = msg
        .get("effort")
        .and_then(|v| v.as_str())
        .or_else(|| {
            same_provider
                .then(|| last_turn.get("effort").and_then(Value::as_str))
                .flatten()
        })
        .map(str::to_string);
    let fast_mode = turn_fast_mode(msg, &last_turn, same_provider);
    if msg.get("permissionMode").and_then(Value::as_str).is_some() {
        let _ = state.threads().lock().await.upsert(
            json!({
                "id": thread_id,
                "lastTurn": {
                    "provider": provider,
                    "model": msg.get("model").cloned().unwrap_or(Value::Null),
                    "effort": msg.get("effort").cloned().unwrap_or(Value::Null),
                    "fastMode": msg.get("fastMode").and_then(Value::as_bool).unwrap_or(false),
                    "permissionMode": msg.get("permissionMode").cloned().unwrap_or(Value::Null),
                }
            }),
            true,
        );
    }

    // Event pump
    let h_pump = Arc::clone(&h2);
    let turn_pump = turn_id.clone();
    let project_root_events = project_root.clone();
    let permission_mode_events = permission_mode.clone();
    let snapshot_events = snapshot_sha.clone();
    // Provenance des figures : le contexte du tour est figé ICI (avant que
    // `prompt`/`model` ne partent dans la SendRequest), et la pompe y accumule
    // les commandes shell au passage. Les commandes vivent derrière un Arc :
    // le `done` peut sortir par la pompe (cas normal) OU par le terminal
    // synthétique de repli, et les deux doivent voir la même matière.
    let prov_turn = crate::prov::TurnProvenance::new(
        thread_id.clone(),
        Some(thread_title),
        provider.clone(),
        model.clone(),
        // Prompt tel qu'envoyé par l'utilisateur (après expansion `/ref`,
        // avant les blocs d'instructions ambiantes) : c'est la phrase de
        // contexte que le panneau Provenance affichera.
        prompt.clone(),
    )
    .with_turn(&turn_id, effort.clone())
    // Interrupteur « Recette des fichiers produits » (éteint par défaut).
    .with_recipes(crate::prov::recipes_enabled(&folder_settings))
    .with_kernel_dir(state.kernels().kernel_dir().to_path_buf());
    state.kernels().note_turn(&thread_id, &turn_id, &prompt);
    let prov_pump = prov_turn.clone();
    // Finalisation (journal des tours + recettes), après le terminal.
    let prov_finish = prov_turn.clone();
    let cancelled_finish = Arc::clone(&cancelled);
    let ledger_dir = state.ledger_dir();
    let linked_reply = if origin_agent {
        let from = msg
            .get("agentFromThreadId")
            .and_then(Value::as_str)
            .unwrap_or("");
        let to = msg
            .get("agentToThreadId")
            .and_then(Value::as_str)
            .unwrap_or("");
        // Un fil délégué (spécialiste, fil de travail) ne recopie plus son
        // texte chez son parent au fil de l'eau : il rend compte par
        // report_to_parent, qui réveille le coordinateur, et c'est lui qui
        // parle dans le fil principal (variante B « une seule voix »,
        // 2026-11-16). Son travail se lit dans son propre fil.
        let delegue_du_parent = {
            let store = state.threads().lock().await;
            store.get(&thread_id).is_some_and(|t| {
                crate::delegation::est_delegue(t)
                    && t.agent_link.as_ref().is_some_and(|l| l.parent_thread_id == from)
            })
        };
        (to == thread_id && !from.is_empty() && !delegue_du_parent).then(|| {
            (
                from.to_string(),
                thread_id.clone(),
                provider.clone(),
                client_mid
                    .as_deref()
                    .and_then(|id| id.strip_prefix("agent:"))
                    .unwrap_or(&turn_id)
                    .to_string(),
            )
        })
    } else {
        None
    };
    let linked_reply_state = state.clone();
    let receipt_id = client_mid.clone();
    let persistence_failure = Arc::new(std::sync::Mutex::new(None::<String>));
    let persistence_pump = persistence_failure.clone();
    let persistence_cancel = cancelled.clone();
    let pump = tokio::task::spawn_blocking(move || {
        let _slot = pump_slot;
        let mut linked_reply_text = String::new();
        while let Some(mut queued) = ev_rx.recv() {
            let ev = queued.value.take().expect("queued event");
            // Avant normalisation : l'événement outil brut porte encore
            // `input.command`, la seule forme exploitable de la commande.
            prov_pump.note_event(&ev);
            let ev = normalize_provider_event(
                ev,
                &project_root_events,
                permission_mode_events.as_deref(),
                snapshot_events.as_deref(),
                Some(&prov_pump),
            );
            if let Some((source_thread_id, peer_thread_id, peer_provider, message_id)) =
                linked_reply.as_ref()
            {
                let kind = ev.get("kind").and_then(Value::as_str).unwrap_or("");
                let mirrored_text = match kind {
                    "text" => ev.get("text").and_then(Value::as_str).map(|text| {
                        if !linked_reply_text.is_empty() {
                            linked_reply_text.push('\n');
                        }
                        linked_reply_text.push_str(text);
                        linked_reply_text.as_str()
                    }),
                    "error" => ev.get("message").and_then(Value::as_str),
                    _ => None,
                };
                if let Some(text) = mirrored_text.filter(|text| !text.trim().is_empty()) {
                    // Allocateur atomique : ce mirror des fils liés est l'un
                    // de trois écrivains concurrents (avec agent_mailbox.rs
                    // et agent_links.rs) qui pouvaient obtenir la même
                    // séquence via `last_sequence + 1` (course vécue, revue
                    // finale 2026-08-28).
                    let sequence = linked_reply_state.journal().next_sequence(source_thread_id);
                    let mirrored = json!({
                        "kind": "agent_message",
                        "messageId": message_id,
                        "direction": "received",
                        "peerThreadId": peer_thread_id,
                        "peerProvider": peer_provider,
                        "messageKind": "report",
                        "text": text,
                        "status": if kind == "error" { "failed" } else { "delivered" },
                        "meta": {
                            "threadId": source_thread_id,
                            "sequence": sequence,
                            "eventId": uuid::Uuid::new_v4().to_string(),
                            "ts": std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|duration| duration.as_millis() as i64)
                                .unwrap_or(0),
                        }
                    });
                    let _ = linked_reply_state.journal().append(&mirrored);
                    linked_reply_state.publish(crate::ws_router::json_msg(json!({
                        "type": "event",
                        "threadId": source_thread_id,
                        "event": mirrored,
                    })));
                }
            }
            let mut g = h_pump.blocking_lock();
            let kind = ev.get("kind").and_then(|v| v.as_str()).unwrap_or("");
            let persisted = if kind == "done" || kind == "error" {
                g.terminal(&turn_pump, ev)
            } else {
                // Keep the provider item identity alongside the turn identity
                // in the durable harness metadata. This matters for image
                // artifacts: two image-generation items in one turn (or the
                // same item across reconnects) must not collapse into one UI
                // action or one history record.
                let item_id = ev.get("id").and_then(Value::as_str).map(str::to_owned);
                g.emit(&turn_pump, ev, item_id.as_deref()).map(|_| true)
            };
            if let Err(error) = persisted {
                *persistence_pump.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(error.to_string());
                persistence_cancel.store(true, Ordering::SeqCst);
                break;
            }
        }
    });

    // Cancel watcher
    let state_w = state.clone();
    let tid_w = thread_id.clone();
    let cancelled_w = Arc::clone(&cancelled);
    tokio::spawn(async move {
        loop {
            if state_w.harness().is_cancelled(&tid_w).await {
                cancelled_w.store(true, Ordering::SeqCst);
                break;
            }
            if !state_w.harness().is_running(&tid_w).await {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    });

    // Plan 057 : capacité MCP scopée. Jusqu'au 2026-08-28 elle n'était émise
    // que pour les fils LIÉS ; `atelier_widget` (spec widgets-chat) a changé
    // la donne — le cas d'usage moteur est un fil NORMAL à qui on demande un
    // panneau. Voir `agent_mcp::should_launch_mcp`.
    //
    // Le lien reste calculé : il ne décide plus du LANCEMENT du serveur, mais
    // toujours de l'ISOLATION de la session MCP côté provider (un fil ordinaire
    // doit garder la config MCP personnelle de l'utilisateur).
    let atelier_mcp = atelier_mcp_for_turn(
        state,
        &thread_id,
        &project_root,
        &provider,
        session_id.clone(),
        &turn_id,
        previous.as_ref(),
    )
    .await;

    // Compaction pendant le tour : le résumé ne garantit pas les consignes
    // Atelier semées au premier tour (galerie, Zotero, figures, widgets, KB).
    // Le tour suivant les renverra.
    let compacte = Arc::new(AtomicBool::new(false));
    let compacte_vu = Arc::clone(&compacte);
    tokio::spawn(async move {
        let fallback_root = project_root.clone();
        let fallback_snapshot = snapshot_sha.clone();
        let finish_root = fallback_root.clone();
        let finish_snapshot = fallback_snapshot.clone();
        // Même contexte de provenance que la pompe (commandes partagées) : un
        // provider sans `done` natif doit produire les mêmes sidecars. Les
        // deux chemins s'excluent (`turn_status != Done`), donc jamais deux
        // entrées d'historique pour un seul tour.
        let prov_fallback = prov_turn;
        let interaction = make_interaction_relay(state2.clone(), tid.clone(), ev_tx.clone());
        let session_binding = native_session_binding(
            state2.clone(),
            tid.clone(),
            session_id.clone(),
        );
        let events_done = ev_tx.clone();
        let req = SendRequest {
            additional_directories: additional_directories.clone(),
            thread_id: tid.clone(),
            turn_id: turn_id.clone(),
            prompt: provider_prompt,
            inputs,
            project_root,
            session_id,
            model,
            effort,
            fast_mode,
            permission_mode,
            // Posé par le fork pour les providers sans fork hors tour
            // (Claude) : le premier envoi reprend la session source avec
            // `--fork-session` au lieu de l'écraser.
            fork_pending: previous
                .as_ref()
                .and_then(|thread| thread.extra.get("forkPending"))
                .and_then(Value::as_bool)
                .unwrap_or(false),
            mode: SendMode::Normal,
            on_event: Arc::new(move |ev| {
                if ev.get("kind").and_then(Value::as_str) == Some("tool")
                    && ev.get("name").and_then(Value::as_str) == Some("__compacted")
                {
                    compacte_vu.store(true, Ordering::SeqCst);
                }
                let _ = ev_tx.send(ev);
            }),
            on_session_opened: Some(session_binding),
            on_interaction: Some(interaction),
            is_cancelled: Arc::new(move || cancelled_probe.load(Ordering::SeqCst)),
            consigne: consigne_du_fil(previous.as_ref()),
            atelier_mcp,
        };
        let result = pimpl.send(req).await;
        events_done.close();
        // Close admission after send returns, then drain every accepted event.
        // Retained late callbacks cannot keep this pump alive or beat the fallback.
        let _ = pump.await;
        let mut persistence_error = persistence_failure
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        // Serialize the fallback after the provider pump; persistence and Git
        // remain off network workers on this less common completion path too.
        let h_fallback = h2.clone();
        let turn_fallback = turn_id.clone();
        let result_ok = result.ok;
        let result_error = result.error.clone();
        persistence_error = tokio::task::spawn_blocking(move || {
            let mut g = h_fallback.blocking_lock();
            if g.turn_status(&turn_fallback) != Some(atelier_harness::TurnStatus::Done) {
                let event = if result_ok && persistence_error.is_none() {
                    normalize_provider_event(json!({"kind":"done","ok":true,"result":""}), &fallback_root, None, fallback_snapshot.as_deref(), Some(&prov_fallback))
                } else {
                    json!({"kind":"error","message":persistence_error.clone().or(result_error).unwrap_or_else(|| "failed".into())})
                };
                if let Err(error) = g.terminal(&turn_fallback, event) { persistence_error.get_or_insert_with(|| error.to_string()); }
            }
            persistence_error
        }).await.unwrap_or_else(|error| Some(format!("terminal worker: {error}")));
        let succeeded = result.ok && persistence_error.is_none();
        // Journal des tours et recettes (chantier 2) : une fois par tour,
        // après le terminal, sur un fil à part. Les empreintes des données
        // d'entrée ne retardent ni la réponse ni le tour suivant.
        let end = if cancelled_finish.load(Ordering::SeqCst) && persistence_error.is_none() {
            crate::prov::TurnEnd::Interrupted
        } else if succeeded {
            crate::prov::TurnEnd::Done
        } else {
            crate::prov::TurnEnd::Error
        };
        tokio::task::spawn_blocking(move || {
            prov_finish.finish(&finish_root, finish_snapshot.as_deref(), &ledger_dir, end);
        });
        update_receipt(
            &state2,
            receipt_id.as_deref(),
            if succeeded {
                "completed"
            } else if result
                .error
                .as_deref()
                .is_some_and(|error| error.contains("interrupt"))
            {
                "cancelled"
            } else {
                "failed"
            },
            Some(&turn_id),
            None,
            persistence_error.as_deref().or(result.error.as_deref()),
        )
        .await;
        if succeeded && needs_agent_seed {
            crate::agent_mcp::mark_context_seeded(&state2, &tid).await;
        }
        if let Some(sid) = result.session_id {
            let mut store = state2.threads().lock().await;
            let current_session = store.get(&tid).and_then(|thread| thread.session_id.clone());
            let codex_binding_is_current = pimpl.id() != "codex" || current_session.as_deref() == Some(sid.as_str());
            if codex_binding_is_current {
                let mut patch = json!({"id": tid, "status": "idle",
                    "blocksSeededFor": sid, "kbBlockHash": turn_kb_hash,
                    "specialistesHash": turn_specialists_hash});
                if turn_tools_stamp.is_some() {
                    patch["mcpToolsStamp"] = json!(turn_tools_stamp);
                }
                let avant = if prev_session.as_deref() == Some(sid.as_str()) {
                    memoires_avant.clone()
                } else {
                    std::collections::HashSet::new()
                };
                if !avant.is_empty() || !turn_memory_ids.is_empty() {
                    patch["memoiresDonnees"] =
                        crate::memory::donnes_apres(&sid, &avant, &turn_memory_ids);
                }
                if compacte.load(Ordering::SeqCst) {
                    patch["blocksSeededFor"] = Value::Null;
                    patch["kbBlockHash"] = Value::Null;
                    patch["specialistesHash"] = Value::Null;
                    patch["memoiresDonnees"] = Value::Null;
                }
                if let (true, Some(on)) = (succeeded, kernel_announced.as_ref()) {
                    patch[crate::kernel::ANNOUNCED_KEY] =
                        json!({"session": sid.clone(), "on": on});
                }
                if let (true, Some(last)) = (succeeded, kernel_user_cells) {
                    patch[crate::kernel::USER_CELLS_KEY] = json!(last);
                }
                if compacte.load(Ordering::SeqCst) {
                    // Le résumé ne garantit pas la consigne du noyau.
                    patch[crate::kernel::ANNOUNCED_KEY] = Value::Null;
                }
                if succeeded && pimpl.id() == "claude" {
                    patch["consigneClaude"] =
                        json!({"session": sid.clone(), "texte": consigne_courante});
                }
                patch["sessionId"] = json!(sid.clone());
                if succeeded {
                    patch["forkContext"] = Value::Null;
                    patch["forkPending"] = Value::Bool(false);
                }
                let _ = store.upsert(patch, false);
            }
        } else {
            let mut store = state2.threads().lock().await;
            // A thread deleted while the provider was running must remain
            // deleted; completion is not an authorization to recreate it.
            if store.get(&tid).is_some() {
                let mut patch = json!({"id": tid, "status": "idle"});
                if succeeded {
                    patch["forkContext"] = Value::Null;
                    patch["forkPending"] = Value::Bool(false);
                }
                let _ = store.upsert(patch, false);
            }
        }
        // Seulement SON tour : un tour plus récent du même fil a pu démarrer
        // pendant que celui-ci finissait (son `done` déjà émis).
        state2.harness().clear_running_turn(&tid, &turn_id).await;
        // Plan 057: schedule mailbox drain on a detached task (handle_send is re-entrant).
        let drain_state = state2.clone();
        tokio::spawn(async move {
            crate::agent_mailbox::drain_mailbox(&drain_state).await;
        });
        state2.publish(state2.threads_snapshot().await);
        // Extraction de souvenirs (chantier 3d) : coupée par défaut, et ne
        // pose que des cartes à garder ou écarter.
        if succeeded {
            tokio::spawn(crate::memory::extraire_apres_le_tour(
                state2.clone(),
                tid.clone(),
                turn_id.clone(),
                memoire_root,
                memoire_prompt,
            ));
            // Relecture du contenu du tour (`autoReview`, éteint par
            // défaut) : sur une tâche à part, après le terminal. Elle ne
            // retarde ni la réponse ni le tour suivant.
            tokio::spawn(crate::review_claims::review_after_turn(
                state2.clone(),
                tid.clone(),
                turn_id.clone(),
                relecture_reglage,
                relecture_prompt,
            ));
        }
        if succeeded && auto_title {
            let title_state = state2.clone();
            let title_thread_id = tid.clone();
            let title_turn_id = turn_id.clone();
            tokio::spawn(async move {
                // Sans un mot de l'utilisateur, le sujet est dans la réponse.
                let answer = if wordless {
                    answer_of_turn(&title_state.journal().materialize(&title_thread_id), &title_turn_id)
                } else {
                    String::new()
                };
                maybe_title_new_thread(
                    &title_state,
                    &title_thread_id,
                    &provisional_title,
                    if answer.trim().is_empty() { &first_message } else { &answer },
                )
                .await;
            });
        }
    });

    let mut replies = threads_reply(state).await;
    if let Some(id) = client_mid.as_deref().and_then(|id| state.receipts().get(id)) {
        replies.insert(0, receipt_message(&id));
    }
    replies
}

pub async fn handle_interrupt(state: &AppState, msg: &Value) -> Vec<String> {
    let thread_id = msg.get("threadId").and_then(|v| v.as_str()).unwrap_or("");
    if thread_id.is_empty() {
        return vec![err_json("threadId requis")];
    }
    match state.receipts().cancel_thread(thread_id) {
        Ok(receipts) => {
            for receipt in receipts {
                publish_receipt(state, &receipt);
            }
        }
        Err(error) => tracing::warn!(thread_id, %error, "receipt cancellation failed"),
    }
    if !crate::ws_dispatch::interruption_admitted() { state.ws_budget().cancel_sends(thread_id); }
    state.harness().request_cancel(thread_id).await;
    // Stop arrête aussi les spécialistes que ce fil a mis au travail.
    crate::delegation::arreter_les_delegues(state, thread_id).await;
    let provider = state.threads().lock().await.get(thread_id).map(|t| t.provider.clone());
    if let Some(p) = provider.as_deref().and_then(|id| state.provider(id)) {
        let _ = p.interrupt(thread_id).await;
    }
    // Aucun tour vivant : aucun terminal ne viendra éteindre l'indicateur de
    // travail du client. Sans cette réponse, Stop sur un spinner resté
    // allumé après la fin du tour ne faisait rien (Thierry 2026-09-25).
    if !state.harness().is_running(thread_id).await {
        return vec![crate::ws_router::json_msg(json!({
            "type": "threadIdle",
            "threadId": thread_id,
        }))];
    }
    vec![]
}

fn normalize_provider_event(
    mut event: Value,
    project_root: &str,
    permission_mode: Option<&str>,
    snapshot_sha: Option<&str>,
    // Contexte du tour (fil, provider, modèle, prompt, commandes accumulées) —
    // `None` hors tour réel (tests unitaires, chemins sans provenance).
    prov: Option<&crate::prov::TurnProvenance>,
) -> Value {
    if permission_mode == Some("plan") && event.get("kind").and_then(Value::as_str) == Some("text")
    {
        return json!({
            "kind":"proposed_plan",
            "planId": format!("plan-{}", uuid::Uuid::new_v4()),
            "markdown": event.get("text").and_then(Value::as_str).unwrap_or(""),
            "source":"plan-mode",
        });
    }
    if event.get("kind").and_then(Value::as_str) == Some("done") {
        // Un seul spawn git : les stats portent les chemins ET les ± contre le
        // snapshot du TOUR (remplace l'enrichissement numstat du sidecar Node,
        // perdu au port Rust — il comptait contre HEAD, donc trop large).
        // `end_tree` : arbre du worktree à la FIN du tour (calculé par le même
        // diff, sans spawn de plus). Le rembobinage s'en sert pour repérer les
        // fichiers modifiés après le tour au lieu de les écraser en silence.
        let (file_stats, end_tree) = snapshot_sha
            .and_then(|sha| atelier_workspace::changed_since_stats_and_tree(project_root, sha).ok())
            .map(|(stats, tree)| (stats, Some(tree)))
            .unwrap_or_default();
        let files_changed: Vec<String> =
            file_stats.iter().map(|entry| entry.path.clone()).collect();
        // Provenance des figures (spec 2026-08-27 A) : le même diff de tour
        // sert deux fois — la carte « N fichiers modifiés » du frontend ET les
        // sidecars `<figure>.prov.json`. Greffé ICI parce que c'est le SEUL
        // endroit qui connaît à la fois les fichiers du tour et son contexte,
        // sans un spawn git de plus. Ne peut jamais faire échouer le `done` :
        // `record_done` avale tout et log en cas de pépin.
        if let Some(prov) = prov {
            prov.record_done(project_root, snapshot_sha, &files_changed);
            prov.record_end_state(
                end_tree.as_deref(),
                json!(file_stats
                    .iter()
                    .map(|entry| json!({"path": entry.path, "add": entry.add, "del": entry.del}))
                    .collect::<Vec<_>>()),
            );
        }
        if let Some(obj) = event.as_object_mut() {
            obj.insert("projectRoot".into(), json!(project_root));
            obj.insert("filesChanged".into(), json!(files_changed));
            // fileStats et filesChanged portent EXACTEMENT le même ensemble de
            // chemins : canDiff (frontend) rendrait des lignes inertes sinon.
            obj.insert(
                "fileStats".into(),
                json!(file_stats
                    .iter()
                    .map(|entry| json!({
                        "path": entry.path,
                        "add": entry.add,
                        "del": entry.del,
                    }))
                    .collect::<Vec<_>>()),
            );
            if let Some(sha) = snapshot_sha {
                obj.insert(
                    "checkpoint".into(),
                    json!({
                        "snapshotSha":sha,
                        "filesChanged":files_changed,
                        "endTree":end_tree,
                    }),
                );
            }
        }
        return event;
    }
    if event.get("kind").and_then(Value::as_str) != Some("edit") {
        return event;
    }
    let root_prefix = if project_root.is_empty() {
        None
    } else {
        Some(format!("{}/", project_root.trim_end_matches('/')))
    };
    let files = event
        .get("files")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|file| {
            let original = match file {
                Value::String(path) => path.clone(),
                Value::Object(obj) => obj.get("path")?.as_str()?.to_string(),
                _ => return None,
            };
            let path = root_prefix
                .as_deref()
                .and_then(|prefix| original.strip_prefix(prefix))
                .unwrap_or(&original)
                .to_string();
            let add = file.get("add").and_then(Value::as_i64);
            let del = file.get("del").and_then(Value::as_i64);
            let mut entry = json!({"path": path, "add": add, "del": del});
            // avant/après fournis par le provider (diff immédiat sans git) —
            // clé = chemin ORIGINAL de event.files, porté sur l'entrée normalisée
            if let Some(sn) = event.get("snippets").and_then(|s| s.get(&original)) {
                let obj = entry.as_object_mut().expect("entry objet");
                if let Some(new_text) = sn.get("newText").and_then(Value::as_str) {
                    obj.insert("newText".into(), json!(new_text));
                    if let Some(old_text) = sn.get("oldText").and_then(Value::as_str) {
                        obj.insert("oldText".into(), json!(old_text));
                    }
                }
                // variante Codex : diff UNIFIÉ (pas d'avant/après séparés)
                if let Some(unified) = sn.get("unified").and_then(Value::as_str) {
                    obj.insert("unified".into(), json!(unified));
                }
            }
            Some(entry)
        })
        .collect::<Vec<_>>();
    if let Some(obj) = event.as_object_mut() {
        obj.insert("files".into(), Value::Array(files));
        // le canal provider `snippets` ne fait pas partie du contrat AgentEvent :
        // son contenu vit désormais dans files[].oldText/newText/unified
        obj.remove("snippets");
        obj.insert(
            "projectRoot".into(),
            if project_root.is_empty() {
                Value::Null
            } else {
                Value::String(project_root.to_string())
            },
        );
        obj.insert(
            "baseSha".into(),
            snapshot_sha
                .map(|sha| Value::String(sha.to_string()))
                .unwrap_or(Value::Null),
        );
    }
    event
}

fn provider_status_snapshot(state: &AppState) -> String {
    let mut list = provider_status_list(Some(state.app_dir()));
    // Le catalogue décrit les capacités statiques avec `ok=false` par défaut.
    // Le message WebSocket doit refléter le registre réellement construit au
    // démarrage, sinon React affiche « CLI introuvable » même quand le binaire
    // a été résolu et que le provider est prêt.
    for provider in &mut list {
        let live = state.provider(&provider.id);
        provider.ok = live.is_some();
        // Catalogue vivant (kimi, plan 046 étape 6) : modèles découverts +
        // thinking off/on par modèle confirmé — jamais de liste en dur.
        if live.is_some() {
            let dynamic = state.model_cache().lock().unwrap_or_else(|e| e.into_inner()).get(&provider.id).and_then(|entry| entry.value.clone());
            if let Some(dynamic) = dynamic {
                if let Some(models) = dynamic.get("models").and_then(Value::as_array) {
                    if !models.is_empty() {
                        provider.models = models
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect();
                        if let Some(default) = dynamic
                            .get("defaultModel")
                            .and_then(Value::as_str)
                            .filter(|value| !value.is_empty())
                        {
                            // Un catalogue vivant prime sur le fallback
                            // statique (Grok/Kimi peuvent changer de défaut
                            // après une mise à jour ou une configuration CLI).
                            provider.default_model = default.to_string();
                        }
                    }
                }
                if let Some(reasoning) = dynamic.get("modelReasoning") {
                    if reasoning
                        .as_object()
                        .map(|o| !o.is_empty())
                        .unwrap_or(false)
                    {
                        provider.model_reasoning = reasoning.clone();
                    }
                }
                // Libellés officiels du CLI : ils priment sur ceux intégrés à
                // l'UI, qui n'ont plus à être mis à jour à chaque modèle.
                if let Some(labels) = dynamic.get("modelLabels") {
                    if labels.as_object().map(|o| !o.is_empty()).unwrap_or(false) {
                        provider.model_labels = labels.clone();
                    }
                }
                // Routes opencode décomposées (lot B2) : champ additif voisin
                // de `models`, même motif de propagation que `modelLabels`
                // ci-dessus. Absent/vide chez tout provider qui n'en émet
                // pas encore : `provider.routes` garde alors sa valeur par
                // défaut (`[]`), inoffensive pour un frontend qui l'ignore.
                if let Some(routes) = dynamic.get("routes") {
                    if routes.as_array().map(|a| !a.is_empty()).unwrap_or(false) {
                        provider.routes = routes.clone();
                    }
                }
            }
        }
    }
    let freshness = state.model_cache().lock().unwrap_or_else(|e| e.into_inner())
        .iter().map(|(id, entry)| (id.clone(), json!({"refreshing":entry.refreshing,"ageMs":entry.checked.elapsed().as_millis(),"available":entry.value.is_some()})))
        .collect::<serde_json::Map<String,Value>>();
    json!({"type":"providerStatus","providers":list,"modelCatalogs":freshness}).to_string()
}

pub async fn handle_provider_status(state: &AppState) -> Vec<String> {
    handle_provider_status_opts(state, false, None).await
}

pub async fn handle_provider_status_opts(
    state: &AppState,
    force_refresh: bool,
    target_provider: Option<&str>,
) -> Vec<String> {
    let ids = provider_status_list(Some(state.app_dir()))
        .into_iter()
        .map(|provider| provider.id)
        .collect::<Vec<_>>();
    for id in ids {
        let Some(provider) = state.provider(&id) else {
            continue;
        };
        let force_this = force_refresh && target_provider.map_or(true, |target| target == id);
        if force_this {
            provider.invalidate_models().await;
        }
        let refresh = {
            let mut cache = state.model_cache().lock().unwrap_or_else(|e| e.into_inner());
            match cache.get_mut(&id) {
                Some(entry) if entry.refreshing => false,
                Some(entry)
                    if !force_this
                        && entry.checked.elapsed()
                            < std::time::Duration::from_secs(if entry.value.is_some() {
                                300
                            } else {
                                30
                            }) =>
                {
                    false
                }
                Some(entry) => {
                    entry.refreshing = true;
                    true
                }
                None => {
                    cache.insert(
                        id.clone(),
                        crate::state::ModelCacheEntry {
                            value: None,
                            checked: std::time::Instant::now(),
                            refreshing: true,
                        },
                    );
                    true
                }
            }
        };
        if !refresh {
            continue;
        }
        let state = state.clone();
        tokio::spawn(async move {
            let workers = state.model_workers();
            let value = tokio::time::timeout(std::time::Duration::from_secs(60), async {
                let _slot = workers.acquire().await.ok()?;
                provider.dynamic_models().await
            })
            .await
            .ok()
            .flatten();
            {
                let mut cache = state.model_cache().lock().unwrap_or_else(|e| e.into_inner());
                if let Some(entry) = cache.get_mut(&id) {
                    if value.is_some() {
                        entry.value = value;
                    }
                    entry.checked = std::time::Instant::now();
                    entry.refreshing = false;
                }
            }
            state.publish(provider_status_snapshot(&state));
        });
    }
    vec![provider_status_snapshot(state)]
}

pub async fn handle_status(state: &AppState) -> Vec<String> {
    let port = state.port().await;
    let paste_dir = state.app_dir().join("pasted");
    let pasted_count = std::fs::read_dir(&paste_dir)
        .map(|rd| rd.count())
        .unwrap_or(0);
    vec![serde_json::to_string(&json!({
        "type": "status",
        "port": port,
        "pastedCount": pasted_count,
        "pasteDir": paste_dir,
    }))
    .unwrap_or_else(|_| r#"{"type":"error","message":"serialize"}"#.into())]
}

async fn threads_reply(state: &AppState) -> Vec<String> {
    vec![state.threads_snapshot().await]
}

fn err_json(message: impl Into<String>) -> String {
    serde_json::to_string(&json!({"type":"error","message": message.into()}))
        .unwrap_or_else(|_| r#"{"type":"error","message":"error"}"#.into())
}

#[cfg(test)]
mod steer_capacite_tests {
    /// Contrat de source (même patron que css-contract côté front) : le test
    /// de comportement vit dans atelier-providers (`thread_opts` déclare bien
    /// mcp_servers), mais RIEN là-bas ne verrait un retour de `send.rs` à
    /// `atelier_mcp: None` sur le chemin steer — or c'est exactement la
    /// régression qui a coûté ses outils à l'agent le 2026-08-29 : un steer
    /// refusé retombe sur thread/resume DANS le provider, et le fil repartait
    /// sans les serveurs MCP d'Atelier.
    #[test]
    fn le_chemin_steer_transmet_la_capacite_mcp() {
        let source = include_str!("send.rs");
        let bloc = source
            .split("mode: SendMode::Steer,")
            .nth(1)
            .expect("le chemin steer doit exister");
        // On regarde la requête construite juste après le marqueur de mode.
        let requete = &bloc[..bloc.find("};").unwrap_or(bloc.len())];
        assert!(
            !requete.contains("atelier_mcp: None"),
            "le steer ne doit PAS partir sans capacité MCP : son repli reprend \
             le fil et l'agent perdrait atelier_widget / atelier_sessions"
        );
        assert!(
            requete.contains("atelier_mcp: steer_mcp"),
            "le steer doit transmettre la capacité calculée par atelier_mcp_for_turn"
        );
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn structured_inputs_keep_runtime_context_and_skill_tail() {
        let items = super::enrich_structured_inputs(
            Some(vec![
                serde_json::json!({"type":"text","text":"question\n\nskill instruction"}),
                serde_json::json!({"type":"local_image","path":"/tmp/image.png"}),
            ]),
            "question",
            "fork question knowledge",
        )
        .unwrap();
        assert_eq!(
            items[0]["text"],
            "fork question knowledge\n\nskill instruction"
        );
        assert_eq!(items[1]["path"], "/tmp/image.png");
        assert!(super::enrich_structured_inputs(None, "q", "q context").is_none());
        let image_only = super::enrich_structured_inputs(
            Some(vec![
                serde_json::json!({"type":"local_image","path":"/tmp/a.png"}),
            ]),
            "q",
            "q context",
        )
        .unwrap();
        assert_eq!(image_only[0]["text"], "q context");
        assert_eq!(image_only.len(), 2);
    }

    use super::*;
    use crate::paths::AppPaths;
    use tempfile::tempdir;

    fn fil_avec(extra: serde_json::Value) -> atelier_store::Thread {
        let mut base = serde_json::json!({
            "id": "t1", "projectRoot": "/tmp", "provider": "claude",
            "title": "essai", "status": "idle",
            "updatedAt": "2026-09-01T00:00:00Z", "createdAt": "2026-09-01T00:00:00Z",
        });
        let base_map = base.as_object_mut().expect("objet attendu");
        let extra_map = extra.as_object().expect("objet attendu").clone();
        base_map.extend(extra_map);
        serde_json::from_value(base).expect("Thread désérialisable")
    }

    #[test]
    fn la_consigne_du_fil_est_lue_depuis_extra() {
        let fil = fil_avec(serde_json::json!({
            "consigne": { "id": "concis", "texte": "Réponds directement." },
        }));
        assert_eq!(
            consigne_du_fil(Some(&fil)).as_deref(),
            Some("Réponds directement."),
        );
    }

    #[test]
    fn une_consigne_changee_en_cours_de_session_part_dans_le_message() {
        let sid = "0199aaaa-bbbb-4ccc-8ddd-eeeeffff0000";
        // Session neuve : le prompt système porte la consigne, rien à annoncer.
        assert_eq!(consigne_a_annoncer(Some(&fil_avec(serde_json::json!({}))), Some("A")), None);
        let connue = |texte: serde_json::Value| {
            fil_avec(serde_json::json!({"sessionId": sid,
                "consigneClaude": {"session": sid, "texte": texte}}))
        };
        // Inchangée : rien.
        assert_eq!(consigne_a_annoncer(Some(&connue(serde_json::json!("A"))), Some("A")), None);
        // Changée : annoncée, avec le nouveau texte.
        let bloc = consigne_a_annoncer(Some(&connue(serde_json::json!("A"))), Some("B")).unwrap();
        assert!(bloc.contains("<atelier-consigne-du-fil>") && bloc.contains("\nB\n"), "{bloc}");
        // Retirée : annoncée comme retirée.
        let bloc = consigne_a_annoncer(Some(&connue(serde_json::json!("A"))), None).unwrap();
        assert!(bloc.contains("removed"), "{bloc}");
        assert_eq!(consigne_a_annoncer(Some(&connue(serde_json::Value::Null)), None), None);
        // Session inconnue du registre (fil d'avant ce correctif, autre
        // session) : la consigne courante est rappelée une fois.
        let ancien = fil_avec(serde_json::json!({"sessionId": sid}));
        assert!(consigne_a_annoncer(Some(&ancien), Some("A")).is_some());
        assert_eq!(consigne_a_annoncer(Some(&ancien), None), None);
    }

    #[test]
    fn le_bloc_de_consigne_ne_s_affiche_pas_dans_l_historique() {
        let texte = format!(
            "question{}",
            consigne_a_annoncer(
                Some(&fil_avec(serde_json::json!({"sessionId": "s"}))),
                Some("Réponds court."),
            )
            .unwrap()
        );
        assert_eq!(strip_file_scope_instruction(&texte), "question");
    }

    #[test]
    fn un_fil_sans_consigne_ou_avec_un_texte_vide_ne_donne_rien() {
        assert_eq!(consigne_du_fil(None), None);
        assert_eq!(
            consigne_du_fil(Some(&fil_avec(serde_json::json!({})))),
            None
        );
        let vide = fil_avec(serde_json::json!({
            "consigne": { "id": "concis", "texte": "  " },
        }));
        assert_eq!(consigne_du_fil(Some(&vide)), None);
    }

    #[tokio::test]
    async fn native_session_binding_is_reopenable_and_published_before_turn_work() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::from_app_dir(dir.path().to_path_buf());
        let state = AppState::new(
            paths.clone(),
            None,
            "t".into(),
            "test".into(),
            "h".into(),
            "/tmp".into(),
        );
        state
            .threads()
            .lock()
            .await
            .upsert(json!({"id":"t1","provider":"codex"}), false)
            .unwrap();
        let mut bus = state.subscribe_bus();
        native_session_binding(state.clone(), "t1".into(), None)("native-1".into())
            .await
            .unwrap();
        let published: Value = serde_json::from_str(&bus.recv().await.unwrap()).unwrap();
        assert!(published["threads"].as_array().unwrap().iter().any(|thread| {
            thread["id"] == "t1" && thread["sessionId"] == "native-1"
        }));
        assert_eq!(
            atelier_store::ThreadStore::open(paths.app_dir.join("threads.json"))
                .get("t1")
                .unwrap()
                .session_id
                .as_deref(),
            Some("native-1")
        );
    }

    #[tokio::test]
    async fn stale_or_deleted_native_session_binding_cannot_replace_identity() {
        let dir = tempdir().unwrap();
        let paths = AppPaths::from_app_dir(dir.path().to_path_buf());
        let state = AppState::new(
            paths.clone(),
            None,
            "t".into(),
            "test".into(),
            "h".into(),
            "/tmp".into(),
        );
        state
            .threads()
            .lock()
            .await
            .upsert_durable(
                json!({"id":"t1","provider":"codex","sessionId":"newer"}),
                false,
            )
            .unwrap();
        assert!(native_session_binding(state.clone(), "t1".into(), Some("old".into()))("late".into())
            .await
            .is_err());
        assert_eq!(
            state.threads().lock().await.get("t1").unwrap().session_id.as_deref(),
            Some("newer")
        );
        state.threads().lock().await.delete("t1").unwrap();
        assert!(native_session_binding(state.clone(), "t1".into(), None)("late".into())
            .await
            .is_err());
        assert!(atelier_store::ThreadStore::open(paths.app_dir.join("threads.json"))
            .get("t1")
            .is_none());
    }

    #[test]
    fn upsert_title_ecrase_le_placeholder_du_brouillon() {
        // Régression 2026-08-23 : le brouillon frontend écrit « nouveau chat »
        // avant le premier send ; l'auto-titrage doit quand même s'amorcer.
        assert_eq!(
            upsert_title(true, None, Some("nouveau chat"), "salut peux-tu"),
            "salut peux-tu"
        );
        // Titre explicite du client : prioritaire quand pas d'auto-titrage.
        assert_eq!(
            upsert_title(false, Some("Mon titre".into()), Some("ancien"), "prov"),
            "Mon titre"
        );
        // Fil existant déjà titré : conservé.
        assert_eq!(
            upsert_title(false, None, Some("Vrai titre"), "prov"),
            "Vrai titre"
        );
        // Aucun titre nulle part : titre provisoire.
        assert_eq!(upsert_title(false, None, None, "prov"), "prov");
        assert_eq!(upsert_title(false, None, Some(""), "prov"), "prov");
    }

    #[test]
    fn fast_mode_est_explicite_et_suit_le_meme_provider() {
        let last_fast = json!({"provider": "codex", "fastMode": true});
        // Standard par défaut : rien dans le message, rien dans l'historique.
        assert!(!turn_fast_mode(&json!({}), &json!({}), true));
        // Choix explicite du composer.
        assert!(turn_fast_mode(
            &json!({"fastMode": true}),
            &json!({}),
            false
        ));
        assert!(!turn_fast_mode(
            &json!({"fastMode": false}),
            &last_fast,
            true
        ));
        // Renvoi nu : reprise du dernier tour du MÊME provider seulement.
        assert!(turn_fast_mode(&json!({}), &last_fast, true));
        assert!(!turn_fast_mode(&json!({}), &last_fast, false));
    }

    #[tokio::test]
    async fn claude_steer_receipt_defers_instructions_with_explicit_or_implicit_mode() {
        for mode in [Some("steer"), None] {
            let dir = tempdir().unwrap();
            let state = AppState::new(
                AppPaths::from_app_dir(dir.path().to_path_buf()),
                None,
                "t".into(),
                "0.1.0".into(),
                "h".into(),
                "/tmp".into(),
            )
            .with_slow_test_provider("claude", 250);
            let first = json!({"type":"send","threadId":"t-deferred","provider":"claude","prompt":"first",
                "projectRoot":dir.path().to_string_lossy()});
            handle_send(&state, &first).await;
            assert!(state.harness().is_running("t-deferred").await);
            state
                .threads()
                .lock()
                .await
                .upsert(
                    json!({"id":"t-deferred",
                "consigne":{"id":"new","texte":"Nouvelle règle"}}),
                    false,
                )
                .unwrap();
            let mut next = first.clone();
            next["prompt"] = json!("follow-up");
            if let Some(mode) = mode {
                next["mode"] = json!(mode);
            }
            handle_send(&state, &next).await;
            let events = state.journal().materialize("t-deferred");
            let receipt = &events
                .iter()
                .find(|e| e["kind"] == "user" && e["text"] == "follow-up")
                .unwrap()["context"];
            assert_eq!(receipt["consigneDeferred"], true);
            assert_eq!(receipt["consigne"], Value::Null);
            handle_interrupt(&state, &json!({"type":"interrupt","threadId":"t-deferred"})).await;
        }
    }

    #[tokio::test]
    async fn contexte_vivant_laisse_une_trace_sans_texte_sur_le_message() {
        let dir = tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        )
        .with_test_provider("fake");
        let msg = json!({
            "type": "send",
            "threadId": "t-live",
            "provider": "fake",
            "prompt": "Ce passage est-il clair ?",
            "projectRoot": dir.path().to_string_lossy(),
            "liveContext": {"path": "/these/chapitre1.tex", "name": "chapitre1.tex",
                "kind": "tex", "lineFrom": 23, "lineTo": 25, "selection": "texte privé"},
        });
        handle_send(&state, &msg).await;
        let events = state.journal().materialize("t-live");
        let user = events
            .iter()
            .find(|e| e["kind"] == "user" && e["text"] == "Ce passage est-il clair ?")
            .expect("message utilisateur journalisé");
        assert_eq!(
            user["liveContext"],
            json!({"path": "/these/chapitre1.tex", "name": "chapitre1.tex", "lineFrom": 23, "lineTo": 25})
        );
        assert!(!user.to_string().contains("texte privé"));
    }

    #[tokio::test]
    async fn interrupt_arrete_le_tour_en_cours() {
        // Régression : « je clique sur stop, rien ne s'arrête », tous providers
        // confondus. Le chemin complet (handle_send → set_running → watcher
        // d'annulation → is_cancelled du provider) n'avait AUCUN test.
        let dir = tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        )
        .with_slow_test_provider("fake", 150);
        let msg = json!({
            "type": "send",
            "threadId": "t-stop",
            "provider": "fake",
            "prompt": "hello",
            "projectRoot": dir.path().to_string_lossy(),
        });
        handle_send(&state, &msg).await;
        // le tour doit être VRAIMENT en cours avant le stop
        for _ in 0..50 {
            if state.harness().is_running("t-stop").await {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(
            state.harness().is_running("t-stop").await,
            "le tour n'a jamais démarré"
        );

        handle_interrupt(&state, &json!({"type":"interrupt","threadId":"t-stop"})).await;

        // le tour doit se terminer NETTEMENT plus tôt que les 4×150 ms du fake
        let mut arrete = false;
        for _ in 0..40 {
            if !state.harness().is_running("t-stop").await {
                arrete = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(arrete, "le tour tourne encore 400 ms après l'interrupt");

        let events = state.harness().journal().materialize("t-stop");
        assert!(
            events
                .iter()
                .any(|e| e["kind"] == "error" && e["message"] == "interrupted"),
            "aucun événement d'interruption journalisé: {events:?}"
        );
        assert!(
            !events.iter().any(|e| e["kind"] == "text"),
            "le tour a produit sa réponse complète malgré le stop: {events:?}"
        );
    }

    /// Stop sur un fil sans tour vivant (spinner resté allumé côté client) :
    /// aucun terminal ne viendra, le serveur le dit pour que le client
    /// éteigne son indicateur (Thierry 2026-09-25).
    #[tokio::test]
    async fn stop_sans_tour_vivant_repond_que_le_fil_est_au_repos() {
        let dir = tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        );
        let out = handle_interrupt(&state, &json!({"type":"interrupt","threadId":"t-fini"})).await;
        assert_eq!(out.len(), 1, "{out:?}");
        let msg: Value = serde_json::from_str(&out[0]).unwrap();
        assert_eq!(msg["type"], "threadIdle");
        assert_eq!(msg["threadId"], "t-fini");
    }

    /// Variante B « une seule voix » (2026-11-16) : le texte d'un fil
    /// délégué n'est plus recopié dans son parent ; un fil lié ordinaire
    /// (consultation @Codex) garde sa réponse recopiée. La remise porte
    /// l'expéditeur dans les deux cas.
    #[tokio::test]
    async fn fil_delegue_ne_recopie_plus_son_texte_chez_le_parent() {
        let dir = tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        );
        let root = dir.path().to_string_lossy().to_string();
        let lien = |parent: &str| json!({"parentThreadId": parent, "role": "specialist", "createdAt": "2026-11-16T00:00:00Z", "autoDeliveryLimit": 8});
        {
            let mut store = state.threads().lock().await;
            store.upsert(json!({"id": "p", "projectRoot": root, "provider": "fake", "title": "P", "status": "idle"}), false).unwrap();
            store.upsert(json!({"id": "c", "projectRoot": root, "provider": "fake", "title": "Code · Pondérations", "status": "idle",
                "agentLink": lien("p"), "delegue": {"specialisteId": "s1", "par": "agent"}}), false).unwrap();
            store.upsert(json!({"id": "l", "projectRoot": root, "provider": "fake", "title": "Consultation", "status": "idle",
                "agentLink": lien("p")}), false).unwrap();
        }
        for (enfant, mid) in [("c", "m1"), ("l", "m2")] {
            handle_send(&state, &json!({
                "type": "send", "threadId": enfant, "provider": "fake", "prompt": "Vérifie",
                "projectRoot": root, "origin": "agent_link", "clientMessageId": format!("agent:{mid}"),
                "agentFromThreadId": "p", "agentToThreadId": enfant,
            })).await;
            for _ in 0..100 {
                if !state.harness().is_running(enfant).await { break; }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            let remise = state.journal().materialize(enfant).into_iter()
                .find(|e| e["kind"] == "agent_message").expect("remise journalisée");
            assert_eq!(remise["peerThreadId"], "p");
            assert_eq!(remise["peerProvider"], "fake");
        }
        let parent = state.journal().materialize("p");
        let recopies: Vec<&Value> = parent.iter().filter(|e| e["kind"] == "agent_message").collect();
        assert!(recopies.iter().all(|e| e["peerThreadId"] != "c"), "texte du spécialiste recopié : {recopies:?}");
        assert!(recopies.iter().any(|e| e["peerThreadId"] == "l"), "la consultation doit rester recopiée : {parent:?}");
    }

    #[tokio::test]
    async fn send_fake_completes_and_journals() {
        let dir = tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        );
        let msg = json!({
            "type": "send",
            "threadId": "t-send",
            "displayEvent": {"kind":"user","text":"hello","context":{"version":99,"consigne":"forged"}},
            "provider": "fake",
            "prompt": "hello",
            "projectRoot": dir.path().to_string_lossy(),
        });
        let out = handle_send(&state, &msg).await;
        assert!(out[0].contains("threads"));
        // wait for fake turn
        for _ in 0..50 {
            if !state.harness().is_running("t-send").await {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(!state.harness().is_running("t-send").await);
        let events = state.harness().journal().materialize("t-send");
        let receipt = &events.iter().find(|e| e["kind"] == "user").unwrap()["context"];
        assert_eq!(receipt["version"], 1);
        assert_eq!(receipt["consigne"], Value::Null);
        assert_eq!(receipt["delivery"], "none");
        assert!(
            events.iter().any(|e| e["kind"] == "user"),
            "user event missing: {events:?}"
        );
        assert!(
            events
                .iter()
                .any(|e| e["kind"] == "text" || e["kind"] == "done"),
            "text/done missing: {events:?}"
        );
    }

    #[tokio::test]
    async fn stable_send_id_is_idempotent_and_persists_across_state_reopen() {
        let dir = tempdir().unwrap();
        let app_dir = dir.path().to_path_buf();
        let state = AppState::new(
            AppPaths::from_app_dir(app_dir.clone()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        );
        let message = json!({
            "type": "send",
            "threadId": "t-idempotent",
            "provider": "fake",
            "prompt": "stable",
            "projectRoot": "",
            "clientMessageId": "stable-send-1",
        });
        let first = handle_send(&state, &message).await;
        assert!(first.iter().any(|reply| reply.contains("sendReceipt")));
        for _ in 0..100 {
            if !state.harness().is_running("t-idempotent").await {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert_eq!(state.receipts().get("stable-send-1").unwrap().status, "completed");
        let event_count = state.journal().materialize("t-idempotent").len();

        let duplicate = handle_send(&state, &message).await;
        assert!(duplicate.iter().any(|reply| reply.contains("\"status\":\"completed\"")));
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        assert_eq!(state.journal().materialize("t-idempotent").len(), event_count);
        drop(state);

        let reopened = AppState::new(
            AppPaths::from_app_dir(app_dir),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        );
        let after_restart = handle_send(&reopened, &message).await;
        assert!(after_restart
            .iter()
            .any(|reply| reply.contains("\"status\":\"completed\"")));
        assert_eq!(reopened.journal().materialize("t-idempotent").len(), event_count);
    }

    #[tokio::test]
    async fn stop_wins_before_a_duplicate_retry() {
        let dir = tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        )
        .with_slow_test_provider("fake", 150);
        let message = json!({
            "type": "send",
            "threadId": "t-stop-id",
            "provider": "fake",
            "prompt": "stop me",
            "projectRoot": "",
            "clientMessageId": "stop-send-1",
        });
        handle_send(&state, &message).await;
        handle_interrupt(&state, &json!({"type":"interrupt","threadId":"t-stop-id"})).await;
        for _ in 0..100 {
            if !state.harness().is_running("t-stop-id").await {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert_eq!(state.receipts().get("stop-send-1").unwrap().status, "cancelled");
        let before = state.journal().materialize("t-stop-id").len();
        let retry = handle_send(&state, &message).await;
        assert!(retry.iter().any(|reply| reply.contains("\"status\":\"cancelled\"")));
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        assert_eq!(state.journal().materialize("t-stop-id").len(), before);
    }

    /// Décision Thierry (2026-08-25) : PLUSIEURS chats en même temps sur le
    /// même projet, comme Claude Code. Le verrou d'écrivain par projet
    /// (juillet 2026) refusait le second send — d'abord en silence (spinner à
    /// vide), puis avec une bannière : dans les deux cas, un seul tour actif
    /// par projet. Le verrou est retiré : deux tours écrivants concurrents
    /// démarrent tous les deux.
    #[tokio::test]
    async fn deux_tours_ecrivants_sur_le_meme_projet_demarrent_tous_les_deux() {
        let dir = tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        );
        let root = dir.path().to_string_lossy().to_string();
        for tid in ["t-chat-1", "t-chat-2"] {
            let msg = json!({
                "type": "send",
                "threadId": tid,
                "provider": "fake",
                "prompt": "hello",
                "projectRoot": root,
            });
            let out = handle_send(&state, &msg).await;
            assert!(
                !out[0].contains("\"error\""),
                "le tour {tid} doit démarrer, pas être refusé : {}",
                out[0]
            );
        }
        for tid in ["t-chat-1", "t-chat-2"] {
            for _ in 0..50 {
                if !state.harness().is_running(tid).await {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            let events = state.harness().journal().materialize(tid);
            assert!(
                events.iter().any(|e| e["kind"] == "user"),
                "user event missing pour {tid}: {events:?}"
            );
        }
    }

    /// Régression (2026-07-16, vu en réel avec opencode ACP) : le `done`
    /// synthétique du runtime doublait le tour en court-circuitant la pompe
    /// d'events — au journal, `done` précédait le `text` final du provider,
    /// et le front dupliquait la bulle. L'ordre text < done doit être
    /// déterministe : la pompe est drainée AVANT le check de fin de tour.
    #[tokio::test]
    async fn la_demande_d_un_fil_lie_s_affiche_aussi_dans_son_parent() {
        let dir = tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "test".into(),
            "h".into(),
            "/tmp".into(),
        );
        {
            let mut store = state.threads().lock().await;
            store.upsert(json!({"id": "p", "provider": "claude", "title": "Intro"}), false).unwrap();
            store
                .upsert(
                    json!({"id": "c", "provider": "claude", "title": "Références · Vérifier", "agentLink": {
                        "parentThreadId": "p", "createdAt": "2026-10-19T00:00:00Z", "autoDeliveryLimit": 2}}),
                    false,
                )
                .unwrap();
        }
        let (tx, _rx) = provider_event_queue(1 << 20);
        let relay = make_interaction_relay(state.clone(), "c".into(), tx);
        let demande = tokio::spawn(relay(
            "item/commandExecution/requestApproval".into(),
            json!({"command": "rg -l Marshall ~/Zotero/storage", "itemId": "i1"}),
        ));
        let request_id = loop {
            if let Some((id, waiter)) = state.interaction_waiters().lock().await.iter().next() {
                assert_eq!(waiter.thread_id, "c");
                break id.clone();
            }
            tokio::task::yield_now().await;
        };
        let carte = |etat: &str| {
            state
                .journal()
                .read_history("p")
                .into_snapshot()
                .0
                .into_iter()
                .filter(|ev| ev["kind"] == "interaction" && ev["requestId"] == request_id.as_str())
                .any(|ev| ev["state"] == etat && ev["forThreadId"] == "c" && ev["forTitle"] == "Références · Vérifier")
        };
        assert!(carte("pending"), "la carte en attente doit être visible dans le parent");
        let waiter = state.interaction_waiters().lock().await.remove(&request_id).unwrap();
        waiter.tx.send(json!({"allow": true, "scope": "once"})).unwrap();
        assert_eq!(demande.await.unwrap(), Some(json!({"allow": true, "scope": "once"})));
        assert!(carte("answered"), "la carte du parent passe répondue");
    }

    #[test]
    fn event_queue_only_merges_adjacent_compatible_deltas() {
        let (sender,receiver) = provider_event_queue(4096);
        for ev in [json!({"kind":"delta","id":"a","text":"one"}),json!({"kind":"delta","id":"a","text":"two"}),json!({"kind":"delta","id":"b","text":"other"}),json!({"kind":"tool","name":"barrier"}),json!({"kind":"delta","id":"b","text":"last"}),json!({"kind":"done"})] { sender.send(ev).unwrap(); }
        sender.close();
        let mut events = Vec::new();
        while let Some(mut event) = receiver.recv() { events.push(event.value.take().unwrap()); }
        assert_eq!(events.len(),5);
        assert_eq!(events[0]["text"],"onetwo");
        assert_eq!(events[1]["text"],"other");
        assert_eq!(events[2]["kind"],"tool");
        assert_eq!(events[3]["text"],"last");
        assert_eq!(events[4]["kind"],"done");
    }

    #[test]
    fn event_queue_backpressures_bytes_until_processing_finishes() {
        let (sender, receiver) = provider_event_queue(64);
        let event = json!({"kind":"delta","text":"a".repeat(30)});
        sender.send(event.clone()).unwrap();
        let first = receiver.recv().unwrap();
        let (signal, received) = std::sync::mpsc::channel();
        let second = sender.clone();
        let producer = std::thread::spawn(move || { second.send(event).unwrap(); signal.send(()).unwrap(); });
        assert!(received.recv_timeout(std::time::Duration::from_millis(30)).is_err(), "dequeue alone must not release the byte budget");
        drop(first);
        received.recv_timeout(std::time::Duration::from_secs(1)).unwrap();
        drop(receiver.recv());
        producer.join().unwrap();
        sender.send(json!({"kind":"done"})).unwrap();
        sender.close();
        assert_eq!(receiver.recv().unwrap().value.as_ref().unwrap()["kind"], "done");
        assert!(receiver.recv().is_none());
        assert!(sender.send(json!({"kind":"delta","text":"late"})).is_err());
    }

    #[test]
    fn event_queue_consumer_failure_releases_blocked_producer() {
        let (sender, receiver) = provider_event_queue(1);
        sender.send(json!({"text":"oversized event admitted alone"})).unwrap();
        let producer = std::thread::spawn(move || sender.send(json!({"kind":"done"})));
        drop(receiver);
        assert!(producer.join().unwrap().is_err());
    }

    #[tokio::test]
    async fn provider_events_drain_before_synthetic_done() {
        let dir = tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        );
        let msg = json!({
            "type": "send",
            "threadId": "t-order",
            "provider": "fake",
            "prompt": "hello",
            "projectRoot": dir.path().to_string_lossy(),
        });
        let _ = handle_send(&state, &msg).await;
        for _ in 0..50 {
            if !state.harness().is_running("t-order").await {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        let events = state.harness().journal().materialize("t-order");
        let pos_text = events.iter().position(|e| e["kind"] == "text");
        let pos_done = events.iter().position(|e| e["kind"] == "done");
        let dones = events.iter().filter(|e| e["kind"] == "done").count();
        assert_eq!(dones, 1, "exactement un done attendu: {events:?}");
        let (Some(pos_text), Some(pos_done)) = (pos_text, pos_done) else {
            panic!("text et done attendus au journal: {events:?}");
        };
        assert!(
            pos_text < pos_done,
            "le text du provider doit précéder le done (course pompe/synthèse): {events:?}"
        );
    }

    #[tokio::test]
    async fn provider_is_immutable_and_handoff_creates_a_linked_thread() {
        let dir = tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        );
        state
            .threads()
            .lock()
            .await
            .upsert(
                json!({"id":"t-locked","provider":"claude","sessionId":"claude-session"}),
                false,
            )
            .unwrap();
        assert!(state.journal().append(&json!({
            "kind":"user","text":"question source",
            "meta":{"threadId":"t-locked","provider":"claude","eventId":"e1","turnId":"turn-source","sequence":1,"durable":true}
        })));
        assert!(state.journal().append(&json!({
            "kind":"text","text":"réponse source",
            "meta":{"threadId":"t-locked","provider":"claude","eventId":"e2","turnId":"turn-source","sequence":2,"durable":true}
        })));

        let out = handle_send(
            &state,
            &json!({
                "type":"send",
                "threadId":"t-locked",
                "provider":"fake",
                "prompt":"handoff",
                "projectRoot":dir.path().to_string_lossy(),
            }),
        )
        .await;

        assert!(out[0].contains("provider immuable"), "{out:?}");
        let source = state
            .threads()
            .lock()
            .await
            .get("t-locked")
            .cloned()
            .unwrap();
        assert_eq!(source.provider, "claude");
        assert_eq!(source.session_id.as_deref(), Some("claude-session"));

        let out = handle_send(
            &state,
            &json!({
                "type":"send",
                "threadId":"t-handoff",
                "handoffFromThreadId":"t-locked",
                "provider":"fake",
                "prompt":"handoff",
                "projectRoot":dir.path().to_string_lossy(),
            }),
        )
        .await;

        assert!(out[0].contains("threads"), "{out:?}");
        for _ in 0..50 {
            if !state.harness().is_running("t-handoff").await {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        let thread = state
            .threads()
            .lock()
            .await
            .get("t-handoff")
            .cloned()
            .unwrap();
        assert_eq!(thread.provider, "fake");
        assert_eq!(thread.extra["handoff"]["sourceThreadId"], "t-locked");
        assert_eq!(thread.extra["handoff"]["sourceProvider"], "claude");
        let copied = state.journal().materialize("t-handoff");
        assert!(copied
            .iter()
            .any(|event| event["text"] == "question source"));
        assert!(copied.iter().any(|event| event["text"] == "réponse source"));
    }

    #[tokio::test]
    async fn provider_catalogue_is_nonblocking_and_singleflight() {
        let dir = tempdir().unwrap();
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let state = AppState::new(AppPaths::from_app_dir(dir.path().to_path_buf()), None, "t".into(), "0.1.0".into(), "h".into(), "/tmp".into()).with_catalogue_provider("opencode", calls.clone());
        let mut refreshed = state.subscribe_bus();
        for _ in 0..20 {
            let reply = tokio::time::timeout(std::time::Duration::from_millis(100), handle_provider_status(&state)).await.expect("status must not wait for the catalogue");
            assert!(reply[0].contains("providerStatus"));
        }
        let published = tokio::time::timeout(std::time::Duration::from_secs(5), refreshed.recv()).await
            .expect("fake catalogue refresh must complete").unwrap();
        assert!(published.contains("discovered-model"));
        assert_eq!(calls.load(Ordering::SeqCst),1);
        assert!(provider_status_snapshot(&state).contains("discovered-model"));
        let _ = handle_provider_status(&state).await;
        assert_eq!(calls.load(Ordering::SeqCst),1);
    }

    #[tokio::test]
    async fn provider_status_reflects_live_registry() {
        let dir = tempdir().unwrap();
        let state = AppState::new(
            AppPaths::from_app_dir(dir.path().to_path_buf()),
            None,
            "t".into(),
            "0.1.0".into(),
            "h".into(),
            "/tmp".into(),
        );
        let out = handle_provider_status(&state).await;
        let msg: Value = serde_json::from_str(&out[0]).unwrap();
        for provider in msg["providers"].as_array().unwrap() {
            let id = provider["id"].as_str().unwrap();
            assert_eq!(
                provider["ok"].as_bool(),
                Some(state.provider(id).is_some()),
                "providerStatus doit refléter le registre pour {id}",
            );
        }
    }

    #[test]
    fn edit_events_are_normalized_before_journaling() {
        let snapshot = "a".repeat(40);
        let event = normalize_provider_event(
            json!({"kind":"edit","files":["/repo/src/App.tsx", {"path":"src/lib/ws.ts","add":2}]}),
            "/repo",
            None,
            Some(&snapshot),
            None,
        );
        assert_eq!(
            event["files"],
            json!([
                {"path":"src/App.tsx","add":null,"del":null},
                {"path":"src/lib/ws.ts","add":2,"del":null}
            ])
        );
        assert_eq!(event["projectRoot"], "/repo");
        assert_eq!(event["baseSha"], snapshot);
    }

    #[test]
    fn edit_snippets_ride_on_normalized_file_entries() {
        let event = normalize_provider_event(
            json!({
                "kind":"edit",
                "files":["/repo/src/a.py", "/repo/b.md"],
                "snippets":{"/repo/src/a.py":{"oldText":"x = 1","newText":"x = 2"}}
            }),
            "/repo",
            None,
            None,
            None,
        );
        assert_eq!(
            event["files"],
            json!([
                {"path":"src/a.py","add":null,"del":null,"newText":"x = 2","oldText":"x = 1"},
                {"path":"b.md","add":null,"del":null}
            ])
        );
        assert!(
            event.get("snippets").is_none(),
            "le canal provider est retiré du contrat avant broadcast/journal"
        );
    }

    /// Le `done` porte les ± du tour (fileStats) calculés en un seul spawn git
    /// contre le snapshot — et filesChanged reste EXACTEMENT le même ensemble
    /// de chemins (canDiff côté frontend rendrait des lignes inertes sinon).
    #[test]
    fn done_carries_file_stats_aligned_with_files_changed() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_str().unwrap();
        for args in [
            vec!["init", "-b", "main"],
            vec!["config", "user.email", "t@test"],
            vec!["config", "user.name", "t"],
        ] {
            std::process::Command::new("git")
                .args(&args)
                .current_dir(dir.path())
                .output()
                .unwrap();
        }
        std::fs::write(dir.path().join("a.txt"), b"un\n").unwrap();
        std::process::Command::new("git")
            .args(["add", "."])
            .current_dir(dir.path())
            .output()
            .unwrap();
        std::process::Command::new("git")
            .args(["commit", "-m", "init"])
            .current_dir(dir.path())
            .output()
            .unwrap();
        let sha = atelier_workspace::snapshot(root).unwrap();
        std::fs::write(dir.path().join("a.txt"), b"un\ndeux\n").unwrap();

        let event = normalize_provider_event(json!({"kind":"done"}), root, None, Some(&sha), None);
        assert_eq!(event["filesChanged"], json!(["a.txt"]));
        assert_eq!(
            event["fileStats"],
            json!([{"path":"a.txt","add":1,"del":0}])
        );
        assert_eq!(event["checkpoint"]["filesChanged"], json!(["a.txt"]));
    }

    /// Provenance des figures (spec 2026-08-27 A) : le `done` d'un tour qui a
    /// créé une figure ET touché son script dépose le sidecar, avec la
    /// commande vue passer dans la pompe. Un échec d'écriture (sidecar
    /// occupé par un dossier) laisse l'événement `done` intact.
    #[test]
    fn done_ecrit_la_provenance_des_figures_du_tour() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_str().unwrap();
        for args in [
            vec!["init", "-b", "main"],
            vec!["config", "user.email", "t@test"],
            vec!["config", "user.name", "t"],
        ] {
            std::process::Command::new("git")
                .args(&args)
                .current_dir(dir.path())
                .output()
                .unwrap();
        }
        std::fs::write(dir.path().join("README.md"), b"x\n").unwrap();
        std::process::Command::new("git")
            .args(["add", "."])
            .current_dir(dir.path())
            .output()
            .unwrap();
        std::process::Command::new("git")
            .args(["commit", "-m", "init"])
            .current_dir(dir.path())
            .output()
            .unwrap();
        let sha = atelier_workspace::snapshot(root).unwrap();
        // Le tour : un script modifié, une figure créée (untracked), et une
        // capture de viewer qui ne doit surtout pas être prise pour une figure.
        std::fs::create_dir_all(dir.path().join("figures")).unwrap();
        std::fs::write(dir.path().join("plot.py"), b"import matplotlib\n").unwrap();
        std::fs::write(dir.path().join("figures/trend.png"), b"\x89PNG\r\n").unwrap();
        std::fs::write(dir.path().join("figures/_view_trend.png"), b"\x89PNG\r\n").unwrap();
        // Sidecar impossible à écrire pour cette figure-là : un dossier occupe
        // déjà le chemin. Le `done` doit rester complet malgré tout.
        std::fs::create_dir_all(dir.path().join("figures/bloquee.png.prov.json")).unwrap();
        std::fs::write(dir.path().join("figures/bloquee.png"), b"\x89PNG\r\n").unwrap();

        let prov = crate::prov::TurnProvenance::new(
            "th-9".into(),
            Some("Tendance".into()),
            "codex".into(),
            Some("gpt-5.4".into()),
            "trace la tendance".into(),
        );
        prov.note_event(&json!({
            "kind":"tool_update","name":"Bash","status":"completed",
            "input":{"command":"python3 plot.py"}
        }));
        let event =
            normalize_provider_event(json!({"kind":"done"}), root, None, Some(&sha), Some(&prov));
        // Les recettes s'écrivent à la finalisation, après le terminal.
        let ledger = tempfile::tempdir().unwrap();
        prov.finish(root, Some(&sha), ledger.path(), crate::prov::TurnEnd::Done);

        // L'événement garde son contrat intact (l'échec d'écriture ne fuit pas).
        assert!(event["filesChanged"]
            .as_array()
            .unwrap()
            .contains(&json!("figures/trend.png")));
        assert_eq!(event["checkpoint"]["snapshotSha"], sha);
        // Arbre de fin de tour, pour que le rembobinage repère ce qui change
        // ensuite (audit 2026-10-18, problème 3).
        let end_tree = event["checkpoint"]["endTree"].as_str().expect("endTree");
        assert!(end_tree.len() >= 40 && end_tree.chars().all(|c| c.is_ascii_hexdigit()), "{end_tree}");

        let sidecar = dir.path().join("figures/trend.png.prov.json");
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(sidecar).unwrap()).unwrap();
        assert_eq!(doc["version"], 2);
        assert_eq!(doc["figure"], "figures/trend.png");
        let entry = &doc["history"][0];
        assert_eq!(entry["threadId"], "th-9");
        assert_eq!(entry["provider"], "codex");
        assert_eq!(entry["scripts"], json!(["plot.py"]));
        assert_eq!(entry["commands"], json!(["python3 plot.py"]));
        assert_eq!(entry["command"], "python3 plot.py");
        assert_eq!(entry["snapshotSha"], sha);
        let journal = atelier_store::get_ledger(ledger.path(), root, 10);
        assert_eq!(journal.len(), 1);
        assert!(journal[0]["recipes"].as_array().unwrap().contains(&json!("figures/trend.png")));
        assert!(entry["head"].as_str().is_some_and(|h| h.len() >= 7));
        assert!(!dir
            .path()
            .join("figures/_view_trend.png.prov.json")
            .exists());
    }

    /// Sans contexte de provenance (`None`), le `done` ne dépose rien : les
    /// chemins sans tour réel restent inchangés.
    #[test]
    fn done_sans_contexte_de_provenance_n_ecrit_aucun_sidecar() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_str().unwrap();
        for args in [
            vec!["init", "-b", "main"],
            vec!["config", "user.email", "t@test"],
            vec!["config", "user.name", "t"],
        ] {
            std::process::Command::new("git")
                .args(&args)
                .current_dir(dir.path())
                .output()
                .unwrap();
        }
        std::fs::write(dir.path().join("README.md"), b"x\n").unwrap();
        std::process::Command::new("git")
            .args(["add", "."])
            .current_dir(dir.path())
            .output()
            .unwrap();
        std::process::Command::new("git")
            .args(["commit", "-m", "init"])
            .current_dir(dir.path())
            .output()
            .unwrap();
        let sha = atelier_workspace::snapshot(root).unwrap();
        std::fs::write(dir.path().join("fig.png"), b"\x89PNG\r\n").unwrap();
        let _ = normalize_provider_event(json!({"kind":"done"}), root, None, Some(&sha), None);
        assert!(!dir.path().join("fig.png.prov.json").exists());
    }

    /// Sans snapshot (projectRoot vide, pas un repo…) : listes vides, pas de
    /// panique — même contrat dégradé qu'avant.
    #[test]
    fn done_without_snapshot_keeps_empty_stats() {
        let event = normalize_provider_event(json!({"kind":"done"}), "", None, None, None);
        assert_eq!(event["filesChanged"], json!([]));
        assert_eq!(event["fileStats"], json!([]));
        assert!(event.get("checkpoint").is_none());
    }

    #[test]
    fn plan_mode_turns_final_text_into_a_durable_plan_artifact() {
        let event = normalize_provider_event(
            json!({"kind":"text","text":"# Plan\n\n1. Auditer"}),
            "/repo",
            Some("plan"),
            None,
            None,
        );
        assert_eq!(event["kind"], "proposed_plan");
        assert_eq!(event["markdown"], "# Plan\n\n1. Auditer");
        assert!(event["planId"].as_str().unwrap().starts_with("plan-"));
    }

    #[test]
    fn gallery_tool_instruction_is_explicit_and_keeps_the_user_prompt() {
        let enriched = with_gallery_tool_instruction(
            "montre-moi ces figures".into(),
            "/projet",
            "/app/Resources/rust-server",
        );
        assert!(enriched.starts_with("montre-moi ces figures"));
        assert!(enriched.contains("/app/Resources/rust-server/atelier-gallery-tool"));
        assert!(enriched.contains("show --project-root \"/projet\""));
        assert!(enriched.contains("Do not merely list the paths"));
    }

    #[test]
    fn file_scope_instruction_is_injected_on_every_turn() {
        let enriched = with_file_scope_instruction("surveille ERA5".into());
        assert!(enriched.starts_with("surveille ERA5"));
        assert!(enriched
            .contains("Automated, heartbeat, monitoring, status, and wait turns are read-only"));
        assert!(enriched.contains("Never use git add -A"));
        assert!(enriched.contains("pre-existing worktree change"));
        assert!(enriched.contains("A dirty file may be modified when directly required"));
        assert!(enriched.contains("do not demand special exception wording"));
        assert!(!enriched.contains("Never modify, stage, commit, restore, or delete it"));
        assert!(enriched.contains("Do not include a file-change summary"));
    }

    #[test]
    fn command_description_instruction_asks_the_user_language_and_stays_hidden() {
        let enriched = with_command_description_instruction("vérifie les figures".into());
        assert!(enriched.starts_with("vérifie les figures"));
        assert!(enriched.contains("`description` of each Bash call"));
        assert!(enriched.contains("each Agent call that starts a subagent"));
        assert!(enriched.contains("language the user writes in"));
        assert_eq!(strip_file_scope_instruction(&enriched), "vérifie les figures");
    }

    #[test]
    fn file_scope_instruction_is_never_part_of_displayed_history() {
        let text = "question\n\n<atelier-file-scope>old</atelier-file-scope>\n\n<atelier-discussion-workspace>internal</atelier-discussion-workspace>\n\n<atelier-file-scope>new</atelier-file-scope>";
        assert_eq!(strip_file_scope_instruction(text), "question");
    }

    #[test]
    fn discussion_instruction_is_scoped_and_keeps_the_exact_safe_draft_name() {
        let root = "/Users/test/Library/Application Support/atelier-studio/discussions/12345678-1234-4321-abcd-123456789012";
        let enriched = with_discussion_workspace_instruction(
            "révise mon texte".into(),
            root,
            Some("notes.md"),
        );
        assert!(enriched.contains("\"notes.md\""));
        assert!(enriched.contains("Atelier surface"));
        assert!(enriched.contains("never invoke cmux"));
        assert_eq!(
            with_discussion_workspace_instruction("x".into(), "/project", Some("notes.md")),
            "x"
        );
        let unsafe_name = with_discussion_workspace_instruction(
            "x".into(),
            root,
            Some("../private.md"),
        );
        assert!(unsafe_name.contains("brouillon.md"));
        assert!(!unsafe_name.contains("../private.md"));
    }

    #[test]
    fn widget_instruction_rides_the_prompt_for_mcp_providers_only() {
        // GLM ignorait la description d'outil : la consigne doit vivre dans le
        // message. Mais seulement quand le fil A l'outil — sinon on ordonne au
        // modèle d'appeler quelque chose qui n'existe pas.
        let enriched = with_widget_tool_instruction("fais-moi un widget".into(), "codex");
        assert!(enriched.starts_with("fais-moi un widget"));
        assert!(enriched.contains("atelier_widget_guide"));
        assert!(enriched.contains("never write an HTML file"));
        assert!(enriched.contains("never send the result"));

        let api = with_widget_tool_instruction("fais-moi un widget".into(), "openrouter");
        assert_eq!(api, "fais-moi un widget");
    }

    #[test]
    fn docx_instruction_only_when_a_docx_is_in_play() {
        let enriched = with_docx_instruction("Réponds aux commentaires de Christophe dans Chapitre2.DOCX".into(), "codex", None);
        assert!(enriched.contains("atelier_docx") && enriched.contains("Never unzip"));
        assert!(enriched.contains("in the language of the comment they answer"), "la réponse suit la langue du commentaire");
        assert!(enriched.contains("the user's earlier replies in the document"), "sans voix décrite, le ton des réponses déjà écrites");
        assert!(!enriched.contains("in French") && !enriched.contains("typo") && !enriched.contains("supervisor"), "plus rien de propre à un utilisateur");
        assert!(enriched.contains("only once the user says so"), "la correction passe d'abord par le chat");
        assert!(enriched.contains("withdraw_comment") && enriched.contains("never \
ask the user to delete one"), "l'agent retire lui-même ses bulles");
        assert!(enriched.contains("action=images"), "l'agent regarde les figures au lieu de deviner");
        assert!(enriched.contains("Excel charts") && enriched.contains("EMF/WMF"), "graphiques et images Windows comprises");
        assert!(enriched.contains("never say you cannot see it"), "pas de « je ne vois pas ce graphique »");
        assert!(enriched.contains("action=caption") && enriched.contains("as {renvoi p14 : Figure 2} in your text"), "Word tient les numéros");
        assert_eq!(with_docx_instruction("relis mon intro".into(), "claude", None), "relis mon intro");
        assert_eq!(with_docx_instruction("a.docx".into(), "openrouter", None), "a.docx");
    }

    #[test]
    fn docx_instruction_carries_the_voice_the_user_described() {
        let voice = "en français, court et familier, avec « … »";
        let enriched = with_docx_instruction("réponds dans a.docx".into(), "claude", Some(voice));
        assert!(enriched.contains("in the voice the user described for this project (« en français, court et familier, avec « … » »)"), "{enriched}");
        assert!(!enriched.contains("earlier replies in the document"), "la voix décrite remplace le ton deviné");
    }

    #[test]
    fn a_resumed_conversation_learns_once_that_the_tools_changed() {
        let notice = |resumed, before, now| with_tools_updated_notice("x".into(), resumed, before, now);
        assert!(notice(true, Some("1-2"), Some("3-4")).contains("<atelier-tools-updated>"));
        // Fil d'avant ce suivi : prévenu une fois aussi.
        assert!(notice(true, None, Some("3-4")).contains("reload it"));
        assert_eq!(notice(true, Some("3-4"), Some("3-4")), "x", "même build : rien");
        assert_eq!(notice(false, None, Some("3-4")), "x", "conversation neuve : rien");
        assert_eq!(notice(true, Some("1-2"), None), "x", "sans serveur MCP : rien");
    }

    #[test]
    fn pdf_instruction_points_to_the_pages_action() {
        let enriched = with_pdf_pages_instruction("Corrige TP6_Minkubu.PDF".into(), "codex");
        assert!(enriched.contains("atelier_annotate") && enriched.contains("action=pages"), "{enriched}");
        assert_eq!(with_pdf_pages_instruction("relis mon intro".into(), "claude"), "relis mon intro");
        assert_eq!(with_pdf_pages_instruction("a.pdf".into(), "openrouter"), "a.pdf");
    }

    #[test]
    fn compute_instruction_sends_jobs_through_the_approval_card() {
        let enriched = with_compute_instruction("lance l'ajustement sur Narval".into(), "claude");
        assert!(enriched.starts_with("lance l'ajustement sur Narval"));
        assert!(enriched.contains("atelier_compute"));
        assert!(enriched.contains("Never submit"));
        assert_eq!(with_compute_instruction("x".into(), "openrouter"), "x");
    }

    #[test]
    fn revision_instruction_asks_for_both_versions_in_a_revision_block() {
        let enriched = with_revision_instruction("révise ce paragraphe".into());
        assert!(enriched.starts_with("révise ce paragraphe"));
        assert!(enriched.contains("language `revision`"));
        assert!(enriched.contains("`--- avant`") && enriched.contains("`+++ après`"));
        assert!(enriched.contains("no bold"));
        assert!(enriched.contains("```revision revCK.docx · p. 20"));
    }

    #[test]
    fn figure_qc_instruction_impose_le_render_then_verify() {
        let enriched = with_figure_qc_instruction(
            "trace la tendance d'albedo".into(),
            "/app/Resources/rust-server",
        );
        assert!(enriched.starts_with("trace la tendance d'albedo"));
        // le chemin du module consolidé, échappé en JSON comme pour la galerie
        assert!(enriched.contains("\"/app/Resources/rust-server\""));
        assert!(enriched.contains("from atelier_figure_qc import verify"));
        // la porte dure : pas de conclusion sur un échec, pas de contournement
        assert!(enriched.contains("Do NOT end the turn"));
        assert!(enriched.contains("bbox_inches"));
        // et la sortie de secours reste documentée
        assert!(enriched.contains("ATELIER_FIGURE_QC=off"));

        // sans server_dir (tests, environnements nus) : prompt inchangé
        assert_eq!(with_figure_qc_instruction("p".into(), ""), "p".to_string());
    }

    /// Le module Python part dans le bundle par stage-rust-server.sh : un
    /// module qui ne compile pas = un contrôle mort en silence chez l'agent.
    /// La compilation est vérifiée ICI, à la source, à chaque cargo test.
    #[test]
    fn le_module_figure_qc_compile() {
        let module = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../assets/atelier_figure_qc.py"
        );
        assert!(
            std::path::Path::new(module).exists(),
            "module absent : {module}"
        );
        let python = ["python3", "python"]
            .iter()
            .find(|p| {
                std::process::Command::new(p)
                    .arg("--version")
                    .output()
                    .is_ok()
            })
            .copied();
        let Some(python) = python else {
            eprintln!("SKIP: aucun python sur cette machine");
            return;
        };
        let out = std::process::Command::new(python)
            .args(["-m", "py_compile", module])
            .output()
            .expect("py_compile doit se lancer");
        assert!(
            out.status.success(),
            "le module ne compile pas :\n{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn zotero_passage_instruction_points_to_the_bundled_tool() {
        let enriched = with_zotero_passage_instruction(
            "montre les passages importants".into(),
            "/app/Resources/rust-server",
        );
        assert!(enriched.starts_with("montre les passages importants"));
        assert!(enriched.contains("/app/Resources/rust-server/atelier-zotero-passages"));
        assert!(enriched.contains("reproduce its markdownLink exactly"));
    }

    #[test]
    fn ref_command_sans_selection_ni_texte_erreur_immediate() {
        let out = expand_ref_command("/ref", None);
        assert!(out.is_err());
        assert!(out.unwrap_err().contains("aucune sélection récente"));
    }

    #[test]
    fn ref_command_avec_texte_construit_le_prompt_structure() {
        let out = expand_ref_command("/ref les aérosols abaissent l'albédo", None)
            .unwrap()
            .expect("expansion attendue");
        assert!(out.contains("« les aérosols abaissent l'albédo »"));
        assert!(out.contains("--corpus"));
        assert!(out.contains("ragdoc-passage --chunk"));
        assert!(out.contains("jamais de citation inventée"));
    }

    #[test]
    fn ref_command_sans_texte_prend_la_selection_avec_origine() {
        let sel = crate::evidence::EvidenceSupports {
            text: "La fonte estivale s'accélère.".into(),
            file: Some("intro.tex".into()),
            lines: Some("L42".into()),
        };
        let out = expand_ref_command("/ref", Some(sel))
            .unwrap()
            .expect("expansion");
        assert!(out.contains("« La fonte estivale s'accélère. »"));
        assert!(out.contains("(sélectionnée dans intro.tex, L42)"));
    }

    #[test]
    fn ref_command_ignore_les_prompts_ordinaires_et_les_prefixes_voisins() {
        assert!(expand_ref_command("bonjour", None).unwrap().is_none());
        assert!(expand_ref_command("/refactor ce module", None)
            .unwrap()
            .is_none());
        assert!(expand_ref_command("parle-moi de /ref", None)
            .unwrap()
            .is_none());
    }

    #[test]
    fn zotero_instruction_couvre_le_flux_reference() {
        let out = with_zotero_passage_instruction("p".into(), "/srv");
        assert!(out.contains("--corpus"));
        assert!(out.contains("its own paragraph"));
        assert!(out.contains("Never invent a passage"));
        assert!(out.contains("no PARTICULAR article"));
        assert!(out.contains("ONLY when they name a specific article"));
        // lien de citation interne par section ou page : jamais l'URL éditeur
        // pour un article joint (l'article s'ouvre dans le lecteur d'Atelier).
        assert!(out.contains("&section="));
        assert!(out.contains("&page=N"));
        assert!(out.contains("Never use the publisher or DOI URL"));
        // tâche 6 : second bloc pour le corpus gbrain (NAS), format de lien distinct
        assert!(out.contains("atelier-ragdoc-passages"));
        // arbitrage contrôleur (post-revue, finding 2) : ancre la source du
        // verbatim — mcp__gbrain__query SYNTHÉTISE, jamais du texte littéral.
        assert!(out.contains("ragdoc-passage --chunk"));
        assert!(out.contains("NEVER quote search summaries"));
    }

    #[test]
    fn titles_use_the_visible_message_not_injected_context() {
        let msg = json!({
            "prompt": "/Users/tofunori/Documents/projet/figure.png\n\nAnalyse cette figure",
            "displayEvent": {"kind":"user", "text":"Analyse cette figure"}
        });
        assert_eq!(
            first_message_for_title(&msg, msg["prompt"].as_str().unwrap()),
            "Analyse cette figure"
        );
    }

    #[test]
    fn a_message_without_words_is_named_after_what_it_attaches_then_after_the_answer() {
        let msg = json!({
            "prompt": "Image collée par l'utilisateur : /app/pasted/coller-1.png",
            "subject": "Image collée",
            "displayEvent": {"kind":"user", "text":" ", "imagePaths":["/app/pasted/coller-1.png"]}
        });
        let first_message = first_message_for_title(&msg, msg["prompt"].as_str().unwrap());
        assert_eq!(first_message, "Image collée");
        assert_eq!(provisional_title(&msg, &first_message), "Image collée");
        assert!(is_wordless(&msg));
        // Un passage cité sans un mot : son texte pour l'agent n'est pas un titre.
        let quoted = json!({
            "subject": "Est-ce encore vrai ?",
            "displayEvent": {"kind":"user", "text":"/projet/ch1.tex (L12) : « Le seuil »\nCommentaire : Est-ce encore vrai ?"}
        });
        assert_eq!(provisional_title(&quoted, &first_message_for_title(&quoted, "")), "Est-ce encore vrai ?");
        assert_eq!(provisional_title(&json!({}), &"a".repeat(60)), "a".repeat(40));
        // Un envoi sans évènement affiché (outil, messagerie) garde son prompt.
        assert!(!is_wordless(&json!({"prompt": "Analyse"})));

        let events = [
            json!({"kind":"text", "text":"Tour précédent", "meta":{"turnId":"t0"}}),
            json!({"kind":"user", "text":"", "meta":{"turnId":"t1"}}),
            json!({"kind":"text", "text":"L'albédo baisse depuis 2010.", "meta":{"turnId":"t1"}}),
            json!({"kind":"tool", "name":"Read", "meta":{"turnId":"t1"}}),
            json!({"kind":"text", "text":"Le Saskatchewan domine.", "meta":{"turnId":"t1"}}),
        ];
        assert_eq!(answer_of_turn(&events, "t1"), "L'albédo baisse depuis 2010.\n\nLe Saskatchewan domine.");
    }

    #[test]
    fn automatic_title_never_overwrites_an_explicit_or_existing_title() {
        let dir = tempfile::tempdir().unwrap();
        let mut existing = atelier_store::ThreadStore::open(dir.path().join("threads.json"));
        existing
            .upsert(
                json!({"id":"t", "title":"Titre manuel", "provider":"codex"}),
                false,
            )
            .unwrap();
        let thread = existing.get("t").unwrap();
        assert!(!should_auto_title(Some(thread), None));
        assert!(!should_auto_title(None, Some("Titre explicite")));
        assert!(should_auto_title(None, None));
    }

    #[test]
    fn acp_permission_ordinaire_choices_dans_l_ordre() {
        let params = json!({
            "sessionId": "s1",
            "toolCall": {"toolCallId": "3:c1", "title": "Bash", "content": [
                {"type": "content", "content": {"type": "text", "text": "Requesting approval to run `ls`"}}
            ]},
            "options": [
                {"optionId": "approve_once", "name": "Approve once", "kind": "allow_once"},
                {"optionId": "approve_always", "name": "Approve for this session", "kind": "allow_always"},
                {"optionId": "reject", "name": "Reject", "kind": "reject_once"}
            ]
        });
        let spec = describe_server_request("session/request_permission", &params).unwrap();
        assert_eq!(spec["interactionType"], "approval");
        assert_eq!(spec["title"], "Bash");
        assert!(spec["detail"]
            .as_str()
            .unwrap()
            .contains("Requesting approval"));
        let choices = spec["choices"].as_array().unwrap();
        let ids: Vec<&str> = choices
            .iter()
            .map(|c| c["optionId"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["approve_once", "approve_always", "reject"]);
        assert_eq!(choices[1]["label"], "Approve for this session");
        assert_eq!(choices[2]["kind"], "reject_once");
    }

    #[test]
    fn acp_plan_review_garde_l_ordre_et_les_ids() {
        let params = json!({
            "toolCall": {"title": "ExitPlanMode", "content": []},
            "options": [
                {"optionId": "plan_opt_0", "name": "A", "kind": "allow_once"},
                {"optionId": "plan_opt_1", "name": "B", "kind": "allow_once"},
                {"optionId": "plan_revise", "name": "Revise", "kind": "reject_once"},
                {"optionId": "plan_reject_and_exit", "name": "Reject and Exit", "kind": "reject_once"}
            ]
        });
        let spec = describe_server_request("session/request_permission", &params).unwrap();
        assert_eq!(spec["interactionType"], "approval");
        let ids: Vec<&str> = spec["choices"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["optionId"].as_str().unwrap())
            .collect();
        assert_eq!(
            ids,
            vec![
                "plan_opt_0",
                "plan_opt_1",
                "plan_revise",
                "plan_reject_and_exit"
            ]
        );
    }

    #[test]
    fn acp_question_devient_user_input_avec_values_opaques() {
        let params = json!({
            "toolCall": {"title": "AskUserQuestion", "content": [
                {"type": "content", "content": {"type": "text", "text": "Quelle couleur ?"}}
            ]},
            "options": [
                {"optionId": "q0_opt_0", "name": "Rouge", "kind": "allow_once"},
                {"optionId": "q0_opt_1", "name": "Vert", "kind": "allow_once"},
                {"optionId": "q0_skip", "name": "Skip", "kind": "reject_once"}
            ]
        });
        let spec = describe_server_request("session/request_permission", &params).unwrap();
        assert_eq!(spec["interactionType"], "user_input");
        let fields = spec["fields"].as_array().unwrap();
        assert_eq!(fields.len(), 1, "une seule question (limitation Kimi 0.26)");
        assert_eq!(fields[0]["question"], "Quelle couleur ?");
        let opts = fields[0]["options"].as_array().unwrap();
        // Skip exclu des options — le bouton Annuler couvre la dismissal.
        assert_eq!(opts.len(), 2);
        assert_eq!(opts[0]["label"], "Rouge");
        assert_eq!(opts[0]["value"], "q0_opt_0");
        assert_eq!(opts[1]["value"], "q0_opt_1");
    }

    /// Claude `can_use_tool` : les choix du terminal, en choix dynamiques —
    /// ce qui met la carte hors du cache « toujours autoriser » d'Atelier
    /// (c'est le CLI qui retient les règles qu'on lui rend).
    #[test]
    fn claude_can_use_tool_devient_une_carte_dapprobation() {
        let bash = describe_server_request(
            "claude/can_use_tool",
            &json!({
                "subtype": "can_use_tool",
                "tool_name": "Bash",
                "display_name": "Bash",
                "input": {"command": "rm -rf /tmp/x"},
                "description": "Supprime le dossier",
                "tool_use_id": "toolu_1",
            }),
        )
        .unwrap();
        assert_eq!(bash["interactionType"], "approval");
        assert_eq!(bash["title"], "Exécution de commande");
        assert_eq!(bash["detail"], "rm -rf /tmp/x");
        assert_eq!(bash["itemId"], "toolu_1");
        let ids: Vec<&str> = bash["choices"]
            .as_array()
            .expect("choix du terminal")
            .iter()
            .filter_map(|c| c["optionId"].as_str())
            .collect();
        // Aucune règle proposée par le CLI : pas de « ne plus demander ».
        assert_eq!(ids, ["allow_once", "deny", "deny_stop"]);

        let ecriture = describe_server_request(
            "claude/can_use_tool",
            &json!({
                "tool_name": "Write",
                "display_name": "Write",
                "input": {"file_path": "/tmp/x.txt", "content": "…"},
                "tool_use_id": "toolu_2",
            }),
        )
        .unwrap();
        assert_eq!(ecriture["title"], "Modification de fichiers");
        assert_eq!(ecriture["detail"], "/tmp/x.txt");

        // Outil quelconque (MCP compris) : le nom affiché sert de titre, et
        // la description tient lieu de détail quand l'entrée n'a ni commande
        // ni chemin.
        let mcp = describe_server_request(
            "claude/can_use_tool",
            &json!({
                "tool_name": "mcp__gbrain__query",
                "display_name": "gbrain - query",
                "input": {"question": "albédo"},
                "description": "Interroge le brain",
                "tool_use_id": "toolu_3",
            }),
        )
        .unwrap();
        assert_eq!(mcp["title"], "Outil gbrain - query");
        assert_eq!(mcp["detail"], "Interroge le brain");
    }

    /// Le détail est borné comme les autres approbations : une commande d'un
    /// mégaoctet ne doit pas traverser le bus d'événements.
    #[test]
    fn claude_can_use_tool_borne_le_detail() {
        let spec = describe_server_request(
            "claude/can_use_tool",
            &json!({
                "tool_name": "Bash",
                "input": {"command": "x".repeat(5_000)},
                "tool_use_id": "toolu_4",
            }),
        )
        .unwrap();
        assert_eq!(spec["detail"].as_str().unwrap().chars().count(), 2000);
        assert_eq!(spec["title"], "Exécution de commande");
    }

    /// La consigne jointe à un refus apparaît dans le verdict de la carte.
    #[test]
    fn summary_affiche_la_consigne_d_un_refus() {
        let spec = describe_server_request(
            "claude/can_use_tool",
            &json!({"tool_name": "Bash", "input": {"command": "ls"}, "tool_use_id": "t"}),
        )
        .unwrap();
        let resume = summarize_interaction(
            &spec,
            &json!({"optionId": "deny", "message": "utilise plutôt fd"}),
        );
        assert_eq!(resume, "Refuser · « utilise plutôt fd »");
    }

    #[test]
    fn antigravity_carte_a_trois_choix_et_resume() {
        let params = json!({"sessionId": "s", "toolCall": {"toolCallId": "tc1", "title": "ls",
            "kind": "execute", "name": "run_command", "args": {"CommandLine": "ls"}},
            "options": [{"optionId": "allow", "name": "Allow", "kind": "allow_once"},
                        {"optionId": "deny", "name": "Deny", "kind": "reject_once"}]});
        let spec =
            describe_server_request(atelier_providers::ANTIGRAVITY_PERMISSION_METHOD, &params)
                .unwrap();
        assert_eq!(spec["interactionType"], "approval");
        assert_eq!(spec["choices"].as_array().unwrap().len(), 3);
        let resume = summarize_interaction(&spec, &json!({"optionId": "allow"}));
        assert_eq!(resume, "Autoriser");
    }

    #[test]
    fn acp_permission_sans_options_refus_sur() {
        let params = json!({"toolCall": {"title": "Bash"}, "options": []});
        assert!(describe_server_request("session/request_permission", &params).is_none());
    }

    #[test]
    fn summary_optionid_affiche_le_label_du_choix() {
        let spec = json!({
            "interactionType": "approval",
            "choices": [
                {"optionId": "plan_opt_1", "label": "Variante B", "kind": "allow_once"}
            ]
        });
        let s = summarize_interaction(&spec, &json!({"optionId": "plan_opt_1"}));
        assert_eq!(s, "Variante B");
        let s2 = summarize_interaction(
            &spec,
            &json!({"optionId": "plan_opt_1", "cancelTurn": true}),
        );
        assert!(s2.contains("tour annulé"));
    }

    #[test]
    fn summary_user_input_value_opaque_affiche_le_label() {
        let spec = json!({
            "interactionType": "user_input",
            "fields": [{
                "id": "q0", "question": "Couleur ?",
                "options": [{"label": "Vert", "value": "q0_opt_1"}]
            }]
        });
        let s = summarize_interaction(&spec, &json!({"answers": {"q0": "q0_opt_1"}}));
        assert!(s.contains("Vert"), "label affiché, pas l'id wire: {s}");
        assert!(!s.contains("q0_opt_1"));
    }
}
