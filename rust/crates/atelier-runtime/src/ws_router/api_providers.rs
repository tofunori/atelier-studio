//! Fournisseurs d'API du routeur WebSocket : modèles disponibles et
//! registre des fournisseurs (lister, sauver, supprimer). Extrait de `ws_router.rs`.

use super::*;

/// Adresse d'un fournisseur, sans barre finale.
fn base_url(provider: &Value) -> &str {
    provider
        .get("baseURL")
        .or_else(|| provider.get("baseUrl"))
        .or_else(|| provider.get("base_url"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .trim_end_matches('/')
}

/// Clé portée par une entrée : la sienne, ou celle de sa variable
/// d'environnement.
fn entry_api_key(provider: &Value) -> Option<String> {
    let text = |key: &str| {
        provider
            .get(key)
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
    };
    text("apiKey")
        .map(str::to_string)
        .or_else(|| std::env::var(text("apiKeyEnv")?).ok().filter(|key| !key.is_empty()))
}

/// Clé déjà enregistrée pour ce fournisseur : l'interface sait seulement
/// qu'elle existe. Elle ne part que vers l'adresse avec laquelle elle a été
/// enregistrée.
fn stored_api_key(app_dir: &std::path::Path, provider: &Value) -> Option<String> {
    let id = provider.get("id").and_then(Value::as_str)?;
    atelier_providers::load_api_provider_list(app_dir)
        .ok()?
        .iter()
        .find(|saved| saved.get("id").and_then(Value::as_str) == Some(id))
        .filter(|saved| base_url(saved) == base_url(provider))
        .and_then(entry_api_key)
}

/// Détection sans résultat. `reason` choisit la phrase de l'interface ;
/// `error` en garde le détail.
fn no_models(reason: &str, error: impl std::fmt::Display) -> Vec<String> {
    vec![json_msg(json!({
        "type": "apiModels",
        "models": null,
        "reason": reason,
        "error": error.to_string(),
    }))]
}

pub(super) async fn handle_list_api_models(state: &AppState, msg: &Value) -> Vec<String> {
    let provider = msg.get("provider").cloned().unwrap_or(json!({}));
    let base = base_url(&provider);
    if base.is_empty() {
        return no_models("not-found", "baseURL requise");
    }
    let api_key = entry_api_key(&provider).or_else(|| stored_api_key(state.app_dir(), &provider));
    if api_key.is_none() && atelier_providers::needs_api_key(base) {
        return no_models("no-key", "clé API requise pour lister les modèles");
    }
    let anthropic = provider.get("protocol").and_then(|v| v.as_str()) == Some("anthropic");
    let url = if anthropic {
        format!("{base}/v1/models")
    } else if base.ends_with("/v1") {
        format!("{base}/models")
    } else {
        format!("{base}/v1/models")
    };
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
    {
        Ok(c) => c,
        Err(e) => return no_models("unreachable", e),
    };
    let mut req = client.get(&url);
    if anthropic {
        req = req.header("anthropic-version", "2023-06-01");
    }
    if let Some(key) = &api_key {
        req = if anthropic { req.header("x-api-key", key) } else { req.bearer_auth(key) };
    }
    match req.send().await {
        Ok(res) if res.status().is_success() => {
            let json: Value = res.json().await.unwrap_or(json!({}));
            let list = json
                .get("data")
                .or_else(|| json.get("models"))
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let mut models: Vec<Value> = list
                .into_iter()
                .filter_map(|m| {
                    let id = m
                        .get("id")
                        .or_else(|| m.get("name"))
                        .and_then(|v| v.as_str())?
                        .to_string();
                    if id.is_empty() {
                        return None;
                    }
                    Some(json!({
                        "id": id,
                        "label": m.get("display_name").or_else(|| m.get("name")).or_else(|| m.get("id")).cloned().unwrap_or(json!(id)),
                        "reasoning": m.get("reasoning"),
                    }))
                })
                .collect();
            models.sort_by(|a, b| {
                a.get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .cmp(b.get("id").and_then(|v| v.as_str()).unwrap_or(""))
            });
            vec![json_msg(json!({"type":"apiModels","models": models}))]
        }
        Ok(res) => no_models(
            match res.status().as_u16() {
                401 | 403 => "bad-key",
                404 => "not-found",
                _ => "refused",
            },
            format!("HTTP {}", res.status()),
        ),
        Err(e) => no_models("unreachable", e),
    }
}

/// Public list: strip raw apiKey for UI (keep apiKeyEnv + presence flag).
pub(super) fn list_api_providers_public(app_dir: &std::path::Path) -> Vec<Value> {
    let path = app_dir.join("api_providers.json");
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let list = if let Some(arr) = val.as_array() {
        arr.clone()
    } else {
        val.get("providers")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()
    };
    list.into_iter()
        // `api_providers.json` contient aussi des credentials spécialisés
        // (ex. byteplus-images) qui ne sont pas des providers de chat. Le
        // frontend Providers attend un endpoint + au moins un modèle : ne
        // jamais lui exposer ces entrées auxiliaires.
        .filter(|p| {
            !base_url(p).is_empty()
                && atelier_providers::provider_models(p)
                    .iter()
                    .any(|model| atelier_providers::model_id(model).is_some())
        })
        .map(|mut p| {
            let has_key = entry_api_key(&p).is_some();
            let key_missing = !has_key && atelier_providers::needs_api_key(base_url(&p));
            let mut model_ids = Vec::new();
            let mut model_reasoning = serde_json::Map::new();
            for model in atelier_providers::provider_models(&p) {
                let Some(id) = atelier_providers::model_id(&model) else {
                    continue;
                };
                if let Some(reasoning) = model.get("reasoning") {
                    model_reasoning.insert(id.to_string(), reasoning.clone());
                }
                model_ids.push(id.to_string());
            }
            if let Some(obj) = p.as_object_mut() {
                obj.remove("apiKey");
                obj.remove("modelMetadata");
                // Nom partagé avec le contrat des réglages.
                obj.insert("keySet".into(), json!(has_key));
                obj.insert("keyMissing".into(), json!(key_missing));
                obj.insert("models".into(), json!(model_ids));
                obj.insert("modelReasoning".into(), Value::Object(model_reasoning));
            }
            p
        })
        .collect()
}

/// Id d'un nouveau fournisseur, tiré de son nom (« Mon modèle » :
/// `mon-modele`), suivi de 2, 3… s'il est pris par une entrée du fichier ou
/// réservé à un agent livré avec Atelier.
fn new_provider_id(label: &str, list: &[Value]) -> Option<String> {
    let base = Some(atelier_kb::store::collection_slug(label)).filter(|slug| !slug.is_empty())?;
    let taken = |id: &str| {
        atelier_providers::is_builtin_id(id)
            || list.iter().any(|saved| saved.get("id").and_then(Value::as_str) == Some(id))
    };
    std::iter::once(base.clone())
        .chain((2..).map(|n| format!("{base}-{n}")))
        .find(|id| !taken(id))
}

/// Enregistre un fournisseur et rend son id : celui reçu (une correction), ou
/// un id tiré de son nom quand il n'en a pas (un nouveau).
pub(super) fn save_api_provider(app_dir: &std::path::Path, provider: Value) -> Result<String, String> {
    let mut list = atelier_providers::load_api_provider_list(app_dir)
        .map_err(|e| format!("Fournisseurs API illisibles, rien n'est écrit : {e}"))?;
    let text = |key: &str| provider.get(key).and_then(Value::as_str).unwrap_or("").trim();
    let id = match text("id") {
        "" => new_provider_id(text("label"), &list).ok_or_else(|| "nom requis".to_string())?,
        id => id.to_string(),
    };
    let mut fields = provider.as_object().cloned().unwrap_or_default();
    fields.insert("id".into(), json!(id));
    // Le fichier ne garde qu'une forme : les modèles en liste, chacun avec ce
    // que la détection en a appris.
    let models = atelier_providers::provider_models(&provider);
    fields.remove("modelMetadata");
    if !models.is_empty() {
        fields.insert("models".into(), json!(models));
    }
    // Le formulaire ne renvoie jamais la clé : vide, celle du fichier reste.
    if fields.get("apiKey").and_then(Value::as_str).unwrap_or("").is_empty() {
        fields.remove("apiKey");
    }
    match list
        .iter_mut()
        .find(|saved| saved.get("id").and_then(Value::as_str) == Some(id.as_str()))
        .and_then(Value::as_object_mut)
    {
        // Ce que le formulaire ne montre pas (variable d'environnement de la
        // clé, modèle par défaut) est gardé.
        Some(saved) => {
            for alias in ["baseUrl", "base_url"] {
                if fields.contains_key("baseURL") {
                    saved.remove(alias);
                }
            }
            saved.extend(fields);
            let known = |default: &Value| {
                models
                    .iter()
                    .any(|model| atelier_providers::model_id(model) == default.as_str())
            };
            if saved.get("defaultModel").is_some_and(|default| !models.is_empty() && !known(default)) {
                saved.remove("defaultModel");
            }
        }
        None => list.push(Value::Object(fields)),
    }
    atelier_providers::write_api_configs(app_dir, &list)?;
    Ok(id)
}

pub(super) fn delete_api_provider(app_dir: &std::path::Path, id: &str) -> Result<(), String> {
    if id.is_empty() {
        return Err("id requis".into());
    }
    let mut list = atelier_providers::load_api_provider_list(app_dir)
        .map_err(|e| format!("Fournisseurs API illisibles, rien n'est écrit : {e}"))?;
    list.retain(|p| p.get("id").and_then(|v| v.as_str()) != Some(id));
    atelier_providers::write_api_configs(app_dir, &list)
}

/// Après une écriture : le registre vivant suit, puis l'interface reçoit la
/// liste et l'état des fournisseurs.
pub(super) async fn api_providers_changed(state: &AppState, id: &str) -> Vec<String> {
    state.reload_api_provider(id);
    let list = list_api_providers_public(state.app_dir());
    let mut out = vec![json_msg(json!({"type":"apiProviders","providers": list}))];
    out.extend(crate::send::handle_provider_status(state).await);
    out
}
