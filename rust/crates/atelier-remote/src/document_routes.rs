//! Un document sur l'iPhone : faire récrire un passage choisi, et savoir où en
//! est la compilation d'un `.tex` (dernier PDF, faute qui la bloque).
use super::*;
use std::path::Path as FsPath;
use std::time::{Duration, UNIX_EPOCH};

/// Le moteur se donne 60 s ; on lui laisse le temps de répondre qu'il renonce.
const REPHRASE_WAIT: Duration = Duration::from_secs(70);
const MAX_PASSAGE: usize = 12_000;
const MAX_CONTEXT: usize = 3_000;
const MAX_ASK: usize = 1_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RephraseBody {
    #[serde(default)] name: String,
    text: String,
    #[serde(default)] before: String,
    #[serde(default)] after: String,
    #[serde(default)] ask: String,
    provider: String,
    #[serde(default)] model: String,
}

fn first(text: &str, count: usize) -> String { text.chars().take(count).collect() }
fn last(text: &str, count: usize) -> String {
    let skip = text.chars().count().saturating_sub(count);
    text.chars().skip(skip).collect()
}

/// Un agent entoure parfois sa réponse de guillemets ou d'un bloc de code, et
/// perd les espaces des deux bouts : le passage doit reprendre sa place exacte.
fn fitted(original: &str, answer: &str) -> String {
    let mut text = answer.trim();
    if text.starts_with("```") && text.ends_with("```") && text.len() > 6 && !original.contains("```") {
        text = text[3..text.len() - 3].split_once('\n').map_or("", |(_, body)| body).trim();
    }
    for (open, close) in [("<passage>", "</passage>"), ("« ", " »"), ("«\u{a0}", "\u{a0}»"), ("\"", "\""), ("“", "”")] {
        let quoted = original.trim().starts_with(open);
        if let Some(inner) = text.strip_prefix(open).and_then(|rest| rest.strip_suffix(close)).filter(|_| !quoted) { text = inner.trim(); }
    }
    let lead = &original[..original.len() - original.trim_start().len()];
    let trail = &original[original.trim_end().len()..];
    format!("{lead}{text}{trail}")
}

pub(super) async fn rephrase(State(state): State<GatewayState>, headers: HeaderMap, Json(body): Json<RephraseBody>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    let device = require_device(&state, &headers, Scope::ChatSend).await?;
    require_send_budget(&state, &device.device_id).await?;
    if body.text.trim().is_empty() { return Err(ApiError::bad_request("missing_text", "Choisis un passage")); }
    if body.text.chars().count() > MAX_PASSAGE { return Err(ApiError::bad_request("text_too_long", "Ce passage est trop long pour être reformulé d'un coup")); }
    if !matches!(body.provider.as_str(), "claude" | "codex") {
        return Err(ApiError::bad_request("rephrase_unavailable", "Seuls Claude et Codex peuvent reformuler un passage"));
    }
    let context = format!("{}[…]{}", last(&body.before, MAX_CONTEXT), first(&body.after, MAX_CONTEXT));
    let request_id = uuid::Uuid::new_v4().to_string();
    let unavailable = || ApiError::new(StatusCode::BAD_GATEWAY, "sidecar_unavailable", "Atelier n'est pas prêt sur le Mac");
    let mut socket = connect_upstream(&state).await.map_err(|_| unavailable())?;
    let request = json!({
        "type": "reformulerConsigne", "requestId": request_id, "provider": body.provider, "model": body.model,
        "nom": first(&body.name, 200), "description": context, "texte": body.text.trim(), "projectRoot": "",
        "rewrite": {"mode": "passage", "custom": first(&body.ask, MAX_ASK)},
    });
    for frame in [json!({"type": "clientHello", "clientInstanceId": format!("mobile-rephrase-{request_id}")}), request] {
        socket.send(Message::Text(frame.to_string().into())).await.map_err(|_| unavailable())?;
    }
    let answer = tokio::time::timeout(REPHRASE_WAIT, async {
        while let Some(Ok(frame)) = socket.next().await {
            let Message::Text(text) = frame else { continue };
            // Le flux des chats passe aussi par ici : ne lire que la réponse.
            if !text.contains("consigneReformulee") { continue; }
            let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
            if value["requestId"] == request_id.as_str() { return value["texte"].as_str().map(str::to_string); }
        }
        None
    }).await.ok().flatten();
    let _ = socket.close(None).await;
    match answer.map(|text| fitted(&body.text, &text)).filter(|text| !text.trim().is_empty()) {
        Some(text) => Ok(Json(json!({"text": text}))),
        None => Err(ApiError::new(StatusCode::BAD_GATEWAY, "rephrase_failed", "Aucune proposition reçue. Réessaie dans un moment.")),
    }
}

fn seconds(path: &FsPath) -> Option<f64> {
    let changed = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(changed.duration_since(UNIX_EPOCH).ok()?.as_secs_f64())
}

/// Texte et code alternent dans une explication : le code garde ses accents
/// graves, que l'app met en chasse fixe.
fn sentence(words: &[String]) -> String {
    words.iter().enumerate().map(|(index, word)| if index % 2 == 0 { word.clone() } else { format!("`{word}`") }).collect()
}

struct Compile { root: String, pdf: Option<(String, f64)>, compiled: Option<f64>, problems: Vec<(Option<String>, Value)> }

/// Ce que la dernière compilation du Mac a laissé à côté du document.
fn compile_state(project: &FsPath, relative: &str) -> ApiResult<Compile> {
    use atelier_tex::{fault, log};
    let path = crate::path_policy::resolve_under_root(project, relative)?;
    let base = std::fs::canonicalize(project).map_err(|_| ApiError::not_found("projet introuvable"))?;
    let inside = |path: &FsPath| std::fs::canonicalize(path).ok()
        .and_then(|real| real.strip_prefix(&base).ok().map(|rest| rest.to_string_lossy().into_owned()));
    let main = atelier_core::find_tex_root(&path);
    let (main, root) = match inside(&main) { Some(root) => (main, root), None => (path, relative.to_string()) };
    let pdf_path = main.with_extension("pdf");
    let pdf = inside(&pdf_path).and_then(|name| seconds(&pdf_path).map(|time| (name, time)));
    let transcript = main.with_extension("log");
    let compiled = seconds(&transcript);
    let mut problems = Vec::new();
    if compiled.is_some() {
        let folder = main.parent().unwrap_or(FsPath::new("."));
        let explained = fault::explain(&main, log::read_compile(&main, "", true, false));
        for one in explained.into_iter().filter(|one| one.issue.severity == log::Severity::Error).take(5) {
            let place = one.fault.as_ref().and_then(|fault| fault.place.clone());
            let file = place.as_ref().map(|place| place.file.clone()).or(one.issue.file.clone());
            let text = one.fault.as_ref().map(|fault| sentence(&fault.text)).filter(|text| !text.is_empty()).unwrap_or(one.issue.message);
            problems.push((file.and_then(|file| inside(&folder.join(file))), json!({
                "text": text, "hint": one.fault.map(|fault| sentence(&fault.hint)).filter(|hint| !hint.is_empty()),
                "line": place.as_ref().map(|place| place.line).or(one.issue.line), "word": place.map(|place| place.word),
            })));
        }
    }
    Ok(Compile { root, pdf, compiled, problems })
}

pub(super) async fn latex(State(state): State<GatewayState>, headers: HeaderMap, Path(file_id): Path<String>) -> ApiResult<Json<Value>> {
    guard_headers(&state, &headers).await?;
    require_device(&state, &headers, Scope::FilesRead).await?;
    let (project, relative) = state.inner.lock().await.projects.file_identity(&file_id)?;
    if !relative.to_ascii_lowercase().ends_with(".tex") { return Err(ApiError::bad_request("not_latex", "Ce fichier n'est pas un document LaTeX")); }
    let permit = state.file_calls.clone().try_acquire_owned().map_err(|_| ApiError::rate_limited())?;
    let base = project.root.clone();
    let found = tokio::task::spawn_blocking(move || { let _permit = permit; compile_state(&base, &relative) }).await
        .map_err(|_| ApiError::bad_request("latex_interrupted", "Lecture de la compilation interrompue"))??;
    let mut inner = state.inner.lock().await;
    let mut named = |relative: &str| -> ApiResult<Value> {
        Ok(json!({"fileId": inner.projects.register_file(&project.project_id, relative)?, "name": relative.rsplit('/').next(), "path": relative}))
    };
    let root = named(&found.root)?;
    let pdf = match &found.pdf { Some((name, time)) => { let mut pdf = named(name)?; pdf["modifiedAt"] = json!(time); pdf } None => Value::Null };
    let mut problems = Vec::new();
    for (file, mut problem) in found.problems {
        problem["file"] = match file { Some(file) => named(&file)?, None => Value::Null };
        problems.push(problem);
    }
    Ok(Json(json!({"root": root, "pdf": pdf, "compiledAt": found.compiled, "problems": problems})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_takes_the_exact_place_of_the_passage() {
        assert_eq!(fitted(" la glace nue ", "« la glace exposée »"), " la glace exposée ");
        assert_eq!(fitted("Un mot.", "```latex\nUn \\emph{autre} mot.\n```"), "Un \\emph{autre} mot.");
        assert_eq!(fitted("« déjà cité »", "« encore cité »"), "« encore cité »");
        assert_eq!(fitted("a", "<passage>\nb\n</passage>"), "b");
        assert_eq!((last("été", 2).as_str(), first("été", 2).as_str()), ("té", "ét"));
    }
}
