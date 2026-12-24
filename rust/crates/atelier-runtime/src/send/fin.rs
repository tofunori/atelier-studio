//! La fin d'un tour, dite de la même façon quel que soit l'agent.
//!
//! Un Stop arrive en erreur chez Claude, en `done` raté chez Codex, en `done`
//! réussi au statut `cancelled` chez un agent ACP. Lue au texte, une panne dont
//! la phrase contient « interrompu » passait pour un arrêt demandé, et l'échec
//! porté par un `done` ne montrait jamais sa raison. Le fil n'en connaît que
//! trois : réussie (`done`), arrêtée à la demande (`stopped:true`), en échec
//! (`error`, sa raison, `stopped:false`).

use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Fin {
    Reussie,
    Arretee,
    Echouee,
}

pub(crate) fn est_une_fin(event: &Value) -> bool {
    event["kind"] == "done" || event["kind"] == "error"
}

/// Lit la fin annoncée par l'agent et l'écrit comme le fil la garde. `None` :
/// l'événement n'en est pas une. `demande` : un Stop a été donné.
pub(crate) fn lire(mut event: Value, demande: bool) -> (Value, Option<Fin>) {
    if !est_une_fin(&event) {
        return (event, None);
    }
    let bonne = event["kind"] == "done" && event["ok"] != false && event["status"] != "cancelled";
    if bonne {
        return (event, Some(Fin::Reussie));
    }
    event["stopped"] = json!(demande);
    if demande {
        if event["kind"] == "done" {
            event["ok"] = json!(false);
        }
        return (event, Some(Fin::Arretee));
    }
    let dit = event.get("message").or_else(|| event.get("result")).and_then(Value::as_str);
    event["message"] = json!(raison(&atelier_providers::plain(dit.unwrap_or_default())));
    event["kind"] = json!("error");
    if let Some(champs) = event.as_object_mut() {
        for du_done in ["ok", "result", "status"] {
            champs.remove(du_done);
        }
    }
    (event, Some(Fin::Echouee))
}

/// Les mots d'un agent qui ne disent rien deviennent une phrase.
fn raison(dit: &str) -> &str {
    match dit.trim() {
        "" | "failed" | "échec" => {
            "L'agent s'est arrêté sur une erreur, sans dire laquelle. Envoie un message pour reprendre."
        }
        "interrupted" | "tour interrompu" => {
            "L'agent s'est arrêté de lui-même avant la fin de sa réponse. Envoie un message pour reprendre."
        }
        "budget_limited" => "Codex s'est arrêté : le budget de jetons de l'objectif est épuisé.",
        clair => clair,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Le même Stop, tel que chaque famille d'agents l'annonce.
    #[test]
    fn un_stop_demande_se_lit_pareil_chez_tous_les_agents() {
        for annonce in [
            json!({"kind":"error", "message":"interrupted"}),
            json!({"kind":"done", "ok":false, "result":"tour interrompu"}),
            json!({"kind":"done", "ok":false, "result":"début de réponse", "usage":{"output":3}}),
            json!({"kind":"done", "ok":true, "status":"cancelled", "result":""}),
        ] {
            let (event, fin) = lire(annonce.clone(), true);
            assert_eq!(fin, Some(Fin::Arretee), "{annonce}");
            assert_eq!(event["stopped"], true, "{annonce}");
            assert_ne!(event["ok"], true, "{annonce}");
        }
    }

    /// Une panne qui parle d'interruption : personne ne l'a demandée.
    #[test]
    fn une_panne_n_est_pas_un_arret_et_dit_toujours_sa_raison() {
        let coupee = "Connexion interrompue par le serveur";
        let (event, fin) = lire(json!({"kind":"error", "message":coupee}), false);
        assert_eq!((fin, &event["stopped"]), (Some(Fin::Echouee), &json!(false)));
        assert_eq!(event["message"], coupee);

        let quota = json!({"kind":"done", "ok":false, "result":"Limite d'usage atteinte", "usage":{"output":3}});
        let (event, fin) = lire(quota, false);
        assert_eq!(fin, Some(Fin::Echouee));
        assert_eq!(event, json!({
            "kind":"error", "message":"Limite d'usage atteinte", "stopped":false, "usage":{"output":3},
        }));

        for sans_raison in [
            json!({"kind":"error", "message":"interrupted"}),
            json!({"kind":"error", "message":"failed"}),
            json!({"kind":"done", "ok":false, "result":""}),
            json!({"kind":"done", "ok":true, "status":"cancelled", "result":""}),
        ] {
            let (event, fin) = lire(sans_raison.clone(), false);
            assert_eq!(fin, Some(Fin::Echouee), "{sans_raison}");
            assert!(event["message"].as_str().unwrap().starts_with("L'agent s'est arrêté"), "{event}");
        }

        // Codex recopie la réponse du service telle quelle
        let brut = r#"{"detail":"The 'gpt-9' model is not supported."}"#;
        let (event, _) = lire(json!({"kind":"done", "ok":false, "result":brut}), false);
        assert_eq!(event["message"], "The 'gpt-9' model is not supported.");
    }

    /// Stop au moment où la réponse finit : elle est complète, elle le reste.
    #[test]
    fn une_reponse_terminee_reste_une_reussite() {
        let (event, fin) = lire(json!({"kind":"done", "ok":true, "result":"voilà"}), true);
        assert_eq!(fin, Some(Fin::Reussie));
        assert_eq!(event, json!({"kind":"done", "ok":true, "result":"voilà"}));
        assert_eq!(lire(json!({"kind":"text", "text":"interrupted"}), true).1, None);
    }
}
