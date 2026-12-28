//! Réglages communs à la fenêtre principale et au connecteur Claude.
//! Le dossier reçu est `claude-connector`. Le statut peut montrer les
//! dossiers mémorisés même lorsque leur partage est suspendu.
use crate::durable;
use serde_json::{Map, Value};
use std::fs::OpenOptions;
use std::path::Path;

fn read(dir: &Path) -> Option<Map<String, Value>> {
    match std::fs::read(dir.join("config.json")) {
        Ok(raw) => serde_json::from_slice(&raw).ok(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(Map::new()),
        Err(_) => None,
    }
}

fn valid(config: &Map<String, Value>) -> bool {
    config.get("enabled").is_none_or(Value::is_boolean)
        && config.get("roots").is_none_or(|list| {
            list.as_array()
                .is_some_and(|items| items.iter().all(Value::is_string))
        })
}

/// Un réglage endommagé ne peut pas réactiver un accès révoqué.
/// Le repli sur un lien existant ne vaut que si la clé est absente.
pub fn enabled(dir: &Path) -> bool {
    let Some(config) = read(dir).filter(valid) else {
        return false;
    };
    config
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or_else(|| dir.join("state.json").is_file())
}

fn directories(mut config: Map<String, Value>) -> Vec<String> {
    let Some(Value::Array(list)) = config.remove("roots") else {
        return Vec::new();
    };
    list.into_iter()
        .filter_map(|v| match v {
            Value::String(path) => Some(path),
            _ => None,
        })
        .collect()
}

/// Pour l’affichage, conserver la liste y compris après désactivation.
pub fn roots_of(dir: &Path) -> Vec<String> {
    read(dir).map(directories).unwrap_or_default()
}

/// Pour une requête du connecteur, la désactivation prend effet dès le
/// renommage du fichier, sans dépendre de l'arrêt immédiat du processus.
/// Un connecteur lancé à la main peut ne pas avoir de clé `enabled`.
pub fn shared_roots(dir: &Path) -> Vec<String> {
    read(dir)
        .filter(valid)
        .filter(|m| m.get("enabled").and_then(Value::as_bool) != Some(false))
        .map(directories)
        .unwrap_or_default()
}

/// Réécrit `config.json` en gardant les clés inconnues (fichier en 600).
fn update_config<T>(
    dir: &Path,
    change: impl FnOnce(&mut Map<String, Value>) -> Result<T, String>,
) -> Result<T, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let path = dir.join("config.json");
    // Le verrou reste sur un fichier stable, même pendant le remplacement
    // de config.json. Lire les dossiers dans la même section que l'écriture.
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("config.lock"))
        .map_err(|e| e.to_string())?;
    lock.lock().map_err(|e| e.to_string())?;
    let mut value = durable::load_object(&path).map_err(|e| e.to_string())?;
    let result = change(&mut value)?;
    if !valid(&value) && value.get("enabled").and_then(Value::as_bool) != Some(false) {
        return Err("configuration du connecteur illisible".into());
    }
    let bytes = serde_json::to_vec_pretty(&value).map_err(|e| e.to_string())?;
    durable::write_private(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(result)
}

pub fn set_enabled(dir: &Path, on: bool) -> Result<(), String> {
    update_config(dir, |m| {
        m.insert("enabled".into(), Value::Bool(on));
        Ok(())
    })
}

/// Ajoute ou retire un dossier ouvert à Claude. Un dossier ajouté doit
/// exister ; le chemin est gardé tel quel (absolu).
pub fn edit_roots(dir: &Path, path: &str, add: bool) -> Result<Vec<String>, String> {
    let path = path.trim().trim_end_matches('/').to_string();
    if add {
        let p = Path::new(&path);
        if !p.is_absolute() || !p.is_dir() {
            return Err(format!("{path} : dossier introuvable"));
        }
    }
    update_config(dir, |m| {
        let mut roots: Vec<String> = match m.remove("roots") {
            None => Vec::new(),
            Some(value) => serde_json::from_value(value)
                .map_err(|e| format!("liste des dossiers illisible : {e}"))?,
        };
        roots.retain(|r| r.trim_end_matches('/') != path);
        if add {
            roots.push(path);
        }
        m.insert("roots".into(), serde_json::json!(roots));
        Ok(roots)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_settings_it_starts_only_once_claude_was_linked() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!enabled(dir.path()));
        std::fs::write(dir.path().join("state.json"), "{}").unwrap();
        assert!(enabled(dir.path()));
        std::fs::write(dir.path().join("config.json"), r#"{"enabled": false}"#).unwrap();
        assert!(!enabled(dir.path()));
        std::fs::remove_file(dir.path().join("state.json")).unwrap();
        std::fs::write(
            dir.path().join("config.json"),
            r#"{"enabled": true, "roots": []}"#,
        )
        .unwrap();
        assert!(enabled(dir.path()));
    }

    #[test]
    fn une_configuration_partielle_et_un_temporaire_etranger_restent_intacts() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config.json");
        let temporary = dir.path().join("config.json.tmp");
        std::fs::write(&temporary, b"tiers").unwrap();
        std::fs::write(&config, br#"{"roots":["#).unwrap();
        std::fs::write(dir.path().join("state.json"), "{}").unwrap();
        assert!(!enabled(dir.path()));
        assert!(update_config(dir.path(), |_| Ok(())).is_err());
        assert_eq!(std::fs::read(&config).unwrap(), br#"{"roots":["#);
        let invalid = br#"{"roots":[true],"x":1}"#;
        std::fs::write(&config, invalid).unwrap();
        assert!(edit_roots(dir.path(), "/disparu", false).is_err());
        assert_eq!(std::fs::read(&config).unwrap(), invalid);
        std::fs::write(&config, b"{}").unwrap();
        update_config(dir.path(), |_| Ok(())).unwrap();
        assert_eq!(std::fs::read(&temporary).unwrap(), b"tiers");
    }

    #[test]
    fn les_ajouts_simultanes_conservent_tous_les_dossiers() {
        let dir = tempfile::tempdir().unwrap();
        let projets: Vec<_> = (0..8).map(|_| tempfile::tempdir().unwrap()).collect();
        let depart = std::sync::Barrier::new(projets.len());
        std::thread::scope(|threads| {
            for projet in &projets {
                threads.spawn(|| {
                    depart.wait();
                    edit_roots(dir.path(), &projet.path().display().to_string(), true).unwrap();
                });
            }
        });
        let roots = roots_of(dir.path());
        assert_eq!(roots.len(), projets.len());
        for projet in &projets {
            assert!(roots.contains(&projet.path().display().to_string()));
        }
    }

    #[test]
    fn folders_are_added_once_removed_and_other_settings_kept() {
        let dir = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let path = project.path().display().to_string();
        std::fs::write(
            dir.path().join("config.json"),
            r#"{"enabled": true, "x": 1}"#,
        )
        .unwrap();
        assert!(edit_roots(dir.path(), "/pas/la", true).is_err());
        assert!(edit_roots(dir.path(), "relatif", true).is_err());
        assert_eq!(
            edit_roots(dir.path(), &path, true).unwrap(),
            vec![path.clone()]
        );
        assert_eq!(
            edit_roots(dir.path(), &format!("{path}/"), true).unwrap(),
            vec![path.clone()]
        );
        let raw: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.path().join("config.json")).unwrap())
                .unwrap();
        assert_eq!(raw["x"], 1);
        assert_eq!(raw["enabled"], true);
        assert!(edit_roots(dir.path(), &path, false).unwrap().is_empty());
        // Un dossier disparu se retire quand même.
        std::fs::write(dir.path().join("config.json"), r#"{"roots": ["/disparu"]}"#).unwrap();
        assert!(
            edit_roots(dir.path(), "/disparu", false)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn un_reglage_invalide_ou_desactive_ne_partage_plus_rien() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config.json");
        std::fs::write(dir.path().join("state.json"), "{}").unwrap();
        for raw in [
            r#"[true]"#,
            r#"{"enabled":null,"roots":["/a"]}"#,
            r#"{"enabled":true,"roots":[1,"/a"]}"#,
            r#"{"roots":"/a"}"#,
        ] {
            std::fs::write(&config, raw).unwrap();
            assert!(!enabled(dir.path()), "{raw}");
            assert!(shared_roots(dir.path()).is_empty(), "{raw}");
        }
        std::fs::write(&config, r#"{"roots":["/a"]}"#).unwrap();
        assert_eq!(shared_roots(dir.path()), ["/a"]);
        set_enabled(dir.path(), false).unwrap();
        assert_eq!(roots_of(dir.path()), ["/a"]);
        assert!(!enabled(dir.path()));
        assert!(shared_roots(dir.path()).is_empty());
        set_enabled(dir.path(), true).unwrap();
        assert_eq!(shared_roots(dir.path()), ["/a"]);
    }

    #[test]
    fn un_ajout_ne_retire_pas_une_revocation_concurrente() {
        let dir = tempfile::tempdir().unwrap();
        let projet = tempfile::tempdir().unwrap();
        let path = projet.path().display().to_string();
        let config = dir.path().join("config.json");
        std::fs::write(&config, r#"{"enabled":true,"roots":["/retire"]}"#).unwrap();
        let depart = std::sync::Barrier::new(3);
        std::thread::scope(|threads| {
            threads.spawn(|| {
                depart.wait();
                edit_roots(dir.path(), &path, true).unwrap();
            });
            threads.spawn(|| {
                depart.wait();
                edit_roots(dir.path(), "/retire", false).unwrap();
            });
            threads.spawn(|| {
                depart.wait();
                set_enabled(dir.path(), false).unwrap();
            });
        });
        assert_eq!(roots_of(dir.path()), [path]);
        assert!(shared_roots(dir.path()).is_empty());
    }
}
