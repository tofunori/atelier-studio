//! La demande d'accord d'un outil MCP : ce qu'il va faire, dans les mêmes mots
//! chez tous les agents, et jusqu'où va un « toujours ».

use crate::tool_output::{bounded_input, shortened};
use atelier_protocol::outils_atelier::{portee, Portee, LIRE, SERVEUR, TOUJOURS_ICI};
use serde_json::{json, Value};

/// Texte montré sur une carte : du code se lit en entier avant de s'accorder.
pub(crate) const DETAIL_MAX: usize = 16 * 1024;
const REASON_MAX: usize = 300;
/// Portée d'un choix, dite de la même façon chez tous les agents.
pub(crate) const UNE_FOIS: &str = "Cette fois seulement";
pub(crate) const EDITIONS_AUTO: &str = "Le chat passe en « Éditions auto »";

/// Les choix qui permettent, dans l'ordre de la carte. Lire et afficher se
/// permet d'un clic pour tout le chat (choix du 2026-12-23) : ce « toujours »
/// passe devant, et son bouton le dit.
pub(crate) fn permettre(une_fois: Value, toujours: Option<Value>) -> Vec<Value> {
    let lire = toujours.as_ref().is_some_and(|choix| choix["grants"]["rules"] == json!([LIRE]));
    let mut choix = vec![une_fois];
    choix.extend(toujours);
    if lire {
        choix.reverse();
    }
    choix
}

/// L'appel d'un outil MCP, lu chez un agent.
pub(crate) struct Appel<'a> {
    serveur: &'a str,
    outil: &'a str,
    input: &'a Value,
}

impl<'a> Appel<'a> {
    pub fn new(serveur: &'a str, outil: &'a str, input: &'a Value) -> Self {
        Self { serveur, outil, input }
    }

    /// `mcp__<serveur>__<outil>`, chez Claude.
    pub fn de_claude(nom: &'a str, input: &'a Value) -> Option<Self> {
        let (serveur, outil) = nom.strip_prefix("mcp__")?.split_once("__")?;
        Some(Self::new(serveur, outil, input))
    }

    /// `mcp_<serveur>_<outil>`, chez Antigravity : seul le serveur d'Atelier
    /// s'y sépare à coup sûr de son outil.
    pub fn d_antigravity(nom: &'a str, input: &'a Value) -> Option<Self> {
        let nom = nom.strip_prefix("mcp_")?;
        let ici = nom.find("_atelier_").filter(|fin| nom[..*fin].replace('_', "-") == SERVEUR);
        Some(match ici {
            Some(fin) => Self::new(SERVEUR, &nom[fin + 1..], input),
            None => Self::new("", nom, input),
        })
    }

    fn arg(&self, cle: &str) -> &'a str {
        self.input[cle].as_str().unwrap_or_default().trim()
    }

    fn portee(&self) -> Portee {
        let ici = (self.serveur == SERVEUR).then(|| portee(self.outil, self.arg("action")));
        ici.flatten().unwrap_or(Portee::Agit)
    }

    /// L'outil, comme l'app le nomme : « ne plus demander pour … ».
    pub fn nom(&self) -> String {
        match self.outil {
            _ if self.serveur.is_empty() => self.outil.to_string(),
            _ if self.serveur != SERVEUR => format!("{}/{}", self.serveur, self.outil),
            "atelier_sessions" => "les chats liés".into(),
            "atelier_widget" | "atelier_widget_guide" => "les widgets".into(),
            "atelier_python" => "Python".into(),
            "atelier_compute" => "les calculs".into(),
            "atelier_docx" => "les documents Word".into(),
            "atelier_notebook" => "les cahiers Jupyter".into(),
            "atelier_revision" => "les révisions LaTeX".into(),
            "atelier_annotate" => "les annotations".into(),
            "atelier_library" => "la bibliothèque Zotero".into(),
            autre => autre.to_string(),
        }
    }

    /// La règle qui permet tout l'outil.
    pub fn regle(&self) -> String {
        format!("mcp__{}__{}", self.serveur, self.outil)
    }

    /// Modes du cadenas où l'agent n'aurait pas demandé.
    pub fn libre_en(&self) -> Vec<&'static str> {
        match self.portee() {
            Portee::Modifie => vec!["bypassPermissions", "acceptEdits"],
            _ => vec!["bypassPermissions"],
        }
    }

    /// Le « toujours » d'un outil d'Atelier qui lit ou qui retouche un document.
    /// `None` pour ce qui agit et pour les autres serveurs.
    pub fn toujours(&self) -> Option<Value> {
        match self.portee() {
            Portee::Lit => Some(toujours_ici(
                "Oui, et laisser les outils d'Atelier lire et afficher",
                "Dans ce chat : lire, afficher, te proposer, rendre compte au chat qui l'a lancé. Rien ne change dans tes fichiers",
                json!({"rules": [LIRE]}),
            )),
            Portee::Modifie => Some(toujours_ici(
                "Oui, et accepter toutes les modifications",
                EDITIONS_AUTO,
                json!({"mode": "acceptEdits"}),
            )),
            Portee::Agit => None,
        }
    }

    /// Le « toujours » de tout l'outil, pour un agent qui ne le retient pas.
    pub fn toujours_tout(&self) -> Value {
        toujours_ici(
            &format!("Oui, et ne plus demander pour {}", self.nom()),
            "Règle retenue dans ce chat",
            json!({"rules": [self.regle()]}),
        )
    }

    /// Écrit sur la carte ce que l'outil va faire.
    pub fn decrire(&self, carte: &mut Value) {
        let (titre, mut lignes, raison) = self.dire();
        lignes.retain(|ligne| !ligne.is_empty());
        if lignes.is_empty() {
            lignes = self.arguments();
        }
        carte["title"] = json!(titre);
        carte["detail"] = json!(shortened(&lignes.join("\n"), DETAIL_MAX));
        let deja = carte["reason"].as_str().unwrap_or_default();
        let raisons: Vec<&str> = [deja, raison].into_iter().filter(|raison| !raison.is_empty()).collect();
        if !raisons.is_empty() {
            carte["reason"] = json!(raisons.join(" · ").chars().take(REASON_MAX).collect::<String>());
        }
        if self.serveur == SERVEUR && (self.outil, self.arg("action")) == ("atelier_docx", "edit") {
            carte["preview"] = json!({"path": self.arg("path"), "oldText": self.arg("find"), "newText": self.arg("with")});
        }
    }

    /// Titre, détail ligne par ligne, raison.
    fn dire(&self) -> (String, Vec<String>, &'a str) {
        let action = self.arg("action");
        if self.serveur != SERVEUR {
            return (format!("Outil {}", self.nom()), self.arguments(), "");
        }
        if self.portee() == Portee::Lit {
            let nom = self.nom();
            let nom = nom.strip_prefix("les ").or(nom.strip_prefix("la ")).unwrap_or(&nom);
            let sujet = match self.outil {
                "atelier_library" => [nom, self.arg("article"), self.arg("query")],
                _ => [nom, self.arg("path"), ""],
            };
            let raison = match action {
                "report_to_parent" => "Rend compte au chat qui l'a lancé",
                "ask" | "draft_reply" => "Te propose, sans rien changer",
                _ if action.starts_with("propose") => "Te propose, sans rien changer",
                _ => "Lit ou affiche, sans rien changer",
            };
            let sujet = sujet.into_iter().filter(|mot| !mot.is_empty()).collect::<Vec<_>>().join(" · ");
            return ("Outil d'Atelier".into(), vec![majuscule(&sujet)], raison);
        }
        let texte = |cle: &str| self.arg(cle).to_string();
        let paquets = || self.input["packages"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_string);
        let (titre, lignes, raison) = match (self.outil, action) {
            ("atelier_python", "run") => ("Exécution de Python", vec![texte("code")], self.arg("purpose")),
            ("atelier_python", "interrupt") => ("Arrêt du calcul Python", vec![], ""),
            ("atelier_python", "restart") => {
                ("Redémarrage de Python", vec![texte("env")], "Les variables en mémoire sont perdues")
            }
            ("atelier_python", "add") => {
                let source = if self.input["pypi"] == true { "Depuis PyPI" } else { "Depuis conda-forge" };
                ("Installation de paquets Python", paquets().collect(), source)
            }
            ("atelier_python", "remove") => ("Retrait de paquets Python", paquets().collect(), ""),
            ("atelier_sessions", "send_message") => ("Message à un autre chat", vec![texte("text")], ""),
            ("atelier_sessions", "delegate") => {
                ("Délégation à un spécialiste", vec![texte("specialist"), texte("task")], "")
            }
            ("atelier_sessions", "start_thread") => ("Ouverture d'un chat", vec![texte("title"), texte("task")], ""),
            ("atelier_docx", _) => ("Modification d'un document Word", self.retouche(), ""),
            ("atelier_annotate", _) => ("Annotation d'un document", self.annotation(), ""),
            _ => return (format!("Outil {}", self.nom()), self.arguments(), ""),
        };
        (titre.into(), lignes, raison)
    }

    /// Le document Word, ce qui lui arrive, et où.
    fn retouche(&self) -> Vec<String> {
        let quoi = match self.arg("action") {
            "edit" => return vec![self.arg("path").into()],
            "equation" => "Équation modifiée",
            "insert_equation" => "Équation ajoutée",
            "insert_paragraph" => "Paragraphe ajouté",
            "join" => "Paragraphes réunis",
            "split" => "Paragraphe coupé",
            "comment" => "Commentaire ajouté",
            "edit_comment" => "Commentaire modifié",
            "withdraw_comment" => "Commentaire retiré",
            "reply" => "Réponse à un commentaire",
            "format" => "Mise en forme",
            "link" => "Lien",
            "insert_note" => "Note de bas de page ajoutée",
            "insert_figure" => "Figure ajoutée",
            "insert_table" => "Tableau ajouté",
            "caption" => match self.input["above"].as_bool() {
                Some(true) => "Légende au-dessus",
                Some(false) => "Légende au-dessous",
                None => "Légende",
            },
            "replace_figure" => "Figure remplacée",
            "delete_figure" => "Figure retirée",
            "move_figure" => "Figure déplacée",
            "insert_row" => "Ligne ajoutée au tableau",
            "delete_row" => "Ligne retirée du tableau",
            "delete_table" => "Tableau retiré",
            "cite" => "Citation",
            "bibliography" => "Bibliographie",
            autre => autre,
        };
        let ecrit = ["text", "latex", "url", "figure", "label"].iter().map(|cle| self.arg(cle)).find(|texte| !texte.is_empty());
        let ou = match (self.arg("find"), self.arg("paragraph"), self.arg("after")) {
            ("", "", "") => String::new(),
            ("", "", paragraphe) => format!("Après le paragraphe {paragraphe}"),
            ("", paragraphe, _) => format!("Paragraphe {paragraphe}"),
            (passage, ..) => format!("Passage : {passage}"),
        };
        let quoi = ecrit.map_or(quoi.to_string(), |ecrit| format!("{quoi} : {ecrit}"));
        let legende = Some(self.arg("caption")).filter(|texte| !texte.is_empty()).map(|texte| format!("Légende : {texte}"));
        let mut lignes = vec![self.arg("path").into(), quoi];
        lignes.extend(legende);
        lignes.extend(self.input["rows"].as_array().into_iter().flatten().map(rangee));
        lignes.push(ou);
        lignes
    }

    /// Le document annoté, et ce que chaque note y dit.
    fn annotation(&self) -> Vec<String> {
        let mut lignes = vec![self.arg("path").to_string()];
        let mut dire = |quoi: &str, texte: &Value| {
            if let Some(texte) = texte.as_str().filter(|texte| !texte.trim().is_empty()) {
                lignes.push(format!("{quoi} : {}", texte.trim()));
            }
        };
        match self.arg("action") {
            "note" => {
                let seule = std::slice::from_ref(self.input);
                for note in self.input["notes"].as_array().map_or(seule, Vec::as_slice) {
                    dire("Note", &note["comment"]);
                    dire("Passage", &note["quote"]);
                    dire("Réécriture", &note["text"]);
                }
            }
            "reply" => {
                dire("Réponse", &self.input["text"]);
                dire("Réécriture", &self.input["suggestion"]);
            }
            "assess" => {
                let avis = if self.input["settled"] == true { "Commentaire réglé" } else { "Commentaire encore ouvert" };
                dire(avis, &self.input["reason"]);
            }
            _ => lignes.push("Note retirée".into()),
        }
        lignes
    }

    /// Les arguments tels quels, un par ligne : rien ne s'accorde sans se lire.
    fn arguments(&self) -> Vec<String> {
        let input = bounded_input(self.input);
        let arguments = input.as_object().into_iter().flatten();
        arguments
            .filter(|(cle, _)| self.serveur != SERVEUR || *cle != "action")
            .map(|(cle, valeur)| match valeur.as_str() {
                Some(texte) => format!("{cle} : {texte}"),
                None => format!("{cle} : {valeur}"),
            })
            .collect()
    }
}

fn toujours_ici(libelle: &str, description: &str, accords: Value) -> Value {
    json!({
        "optionId": TOUJOURS_ICI, "label": libelle, "description": description, "kind": "allow_always",
        "grants": accords,
    })
}

/// Une rangée de tableau, ses cellules à la suite.
fn rangee(cellules: &Value) -> String {
    let dit = |cellule: &Value| cellule.as_str().map_or_else(|| cellule.to_string(), str::to_string);
    cellules.as_array().into_iter().flatten().map(dit).collect::<Vec<_>>().join(" | ")
}

fn majuscule(texte: &str) -> String {
    let mut lettres = texte.chars();
    lettres.next().map(|premiere| premiere.to_uppercase().chain(lettres).collect()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn carte(nom: &str, input: Value) -> Value {
        let mut carte = json!({});
        Appel::de_claude(nom, &input).unwrap().decrire(&mut carte);
        carte
    }

    fn atelier(outil: &str, input: Value) -> Value {
        carte(&format!("mcp__atelier-sessions__{outil}"), input)
    }

    #[test]
    fn du_code_python_se_lit_en_entier_avec_son_but() {
        let code = "import xarray as xr\nds = xr.open_dataset('a.nc')\nds.mean()";
        let carte = atelier("atelier_python", json!({"action": "run", "code": code, "purpose": "Moyenne de l'albédo"}));
        assert_eq!(carte, json!({"title": "Exécution de Python", "detail": code, "reason": "Moyenne de l'albédo"}));

        let long = format!("x = 1\n{}", "é".repeat(DETAIL_MAX));
        let detail = atelier("atelier_python", json!({"action": "run", "code": long}))["detail"].as_str().unwrap().to_string();
        assert!(detail.starts_with("x = 1\né") && detail.ends_with(" caractères de plus"), "la coupe se dit");
    }

    #[test]
    fn chaque_action_dit_ce_qu_elle_va_faire() {
        let dit = |outil: &str, input: Value| {
            let carte = atelier(outil, input);
            let texte = |cle: &str| carte[cle].as_str().unwrap_or_default().to_string();
            [texte("title"), texte("detail"), texte("reason")]
        };
        assert_eq!(
            dit("atelier_python", json!({"action": "add", "packages": ["xarray", "numpy>=2.1"], "pypi": true})),
            ["Installation de paquets Python", "xarray\nnumpy>=2.1", "Depuis PyPI"]
        );
        assert_eq!(
            dit("atelier_python", json!({"action": "restart"})),
            ["Redémarrage de Python", "", "Les variables en mémoire sont perdues"]
        );
        assert_eq!(
            dit("atelier_sessions", json!({"action": "send_message", "targetThreadId": "t", "text": "C'est prêt."})),
            ["Message à un autre chat", "C'est prêt.", ""]
        );
        assert_eq!(
            dit("atelier_sessions", json!({"action": "delegate", "specialist": "Relecteur", "task": "Relis la section 2"})),
            ["Délégation à un spécialiste", "Relecteur\nRelis la section 2", ""]
        );
        assert_eq!(
            dit("atelier_docx", json!({"action": "comment", "path": "a.docx", "find": "albédo", "text": "Quelle bande ?"})),
            ["Modification d'un document Word", "a.docx\nCommentaire ajouté : Quelle bande ?\nPassage : albédo", ""]
        );
        assert_eq!(
            dit("atelier_docx", json!({"action": "delete_row", "path": "a.docx", "paragraph": "p12"})),
            ["Modification d'un document Word", "a.docx\nLigne retirée du tableau\nParagraphe p12", ""]
        );
        assert_eq!(
            dit("atelier_docx", json!({"action": "caption", "path": "a.docx", "paragraph": "p4", "text": "Albédo de juin"})),
            ["Modification d'un document Word", "a.docx\nLégende : Albédo de juin\nParagraphe p4", ""]
        );
        assert_eq!(
            dit("atelier_docx", json!({"action": "caption", "path": "a.docx", "paragraph": "p5", "label": "Carte", "above": true})),
            ["Modification d'un document Word", "a.docx\nLégende au-dessus : Carte\nParagraphe p5", ""]
        );
        assert_eq!(
            dit("atelier_docx", json!({
                "action": "insert_table", "path": "a.docx", "after": "p2", "caption": "Aires en 2014",
                "rows": [["Glacier", "Aire (km²)"], ["Peyto", 11.8]],
            })),
            ["Modification d'un document Word",
             "a.docx\nTableau ajouté\nLégende : Aires en 2014\nGlacier | Aire (km²)\nPeyto | 11.8\nAprès le paragraphe p2", ""]
        );
        assert_eq!(
            dit("atelier_annotate", json!({"action": "note", "path": "a.tex", "notes": [
                {"quote": "un", "comment": "À préciser"}, {"quote": "deux", "comment": "Trop long", "text": "2"},
            ]})),
            ["Annotation d'un document",
             "a.tex\nNote : À préciser\nPassage : un\nNote : Trop long\nPassage : deux\nRéécriture : 2", ""]
        );
        assert_eq!(
            dit("atelier_library", json!({"action": "passages", "article": "Solberg 2022", "query": "refreezing"})),
            ["Outil d'Atelier", "Bibliothèque Zotero · Solberg 2022 · refreezing", "Lit ou affiche, sans rien changer"]
        );
        assert_eq!(
            dit("atelier_docx", json!({"action": "read", "path": "TP2/a.docx"})),
            ["Outil d'Atelier", "Documents Word · TP2/a.docx", "Lit ou affiche, sans rien changer"]
        );
        assert_eq!(
            dit("atelier_sessions", json!({"action": "report_to_parent", "text": "Fini."})),
            ["Outil d'Atelier", "Chats liés", "Rend compte au chat qui l'a lancé"]
        );
        // Une action d'une version plus récente se montre telle quelle.
        assert_eq!(
            dit("atelier_python", json!({"action": "effacer", "cell": 3})),
            ["Outil Python", "cell : 3", ""]
        );
    }

    #[test]
    fn une_retouche_montre_l_avant_et_l_apres() {
        let carte = atelier("atelier_docx", json!({"action": "edit", "path": "a.docx", "find": "un", "with": "deux"}));
        assert_eq!(carte["detail"], "a.docx");
        assert_eq!(carte["preview"], json!({"path": "a.docx", "oldText": "un", "newText": "deux"}));
    }

    #[test]
    fn l_outil_d_un_autre_serveur_montre_ses_arguments() {
        let carte = carte("mcp__github__create_issue", json!({"title": "Bogue", "labels": ["a", "b"], "action": "x"}));
        assert_eq!(carte["title"], "Outil github/create_issue");
        assert_eq!(carte["detail"], "action : x\nlabels : [\"a\",\"b\"]\ntitle : Bogue");
        assert!(Appel::de_claude("mcp__github__create_issue", &json!({"action": "read"})).unwrap().toujours().is_none());
        assert!(Appel::de_claude("Bash", &json!({})).is_none());
    }

    #[test]
    fn un_toujours_ne_couvre_que_ce_qui_lit_ou_retouche() {
        let accords = |outil: &str, action: &str| {
            let input = json!({"action": action});
            Appel::new(SERVEUR, outil, &input).toujours().map(|choix| choix["grants"].clone())
        };
        assert_eq!(accords("atelier_docx", "read"), Some(json!({"rules": [LIRE]})));
        assert_eq!(accords("atelier_docx", "edit"), Some(json!({"mode": "acceptEdits"})));
        assert_eq!(accords("atelier_python", "run"), None);
        assert_eq!(accords("atelier_docx", "inconnue"), None);
    }

    #[test]
    fn antigravity_colle_le_serveur_et_l_outil() {
        let lu = |nom: &str| {
            let input = json!({});
            let appel = Appel::d_antigravity(nom, &input).unwrap();
            (appel.serveur.to_string(), appel.outil.to_string())
        };
        for nom in ["mcp_atelier-sessions_atelier_docx", "mcp_atelier_sessions_atelier_docx"] {
            assert_eq!(lu(nom), (SERVEUR.to_string(), "atelier_docx".to_string()), "{nom}");
        }
        assert_eq!(lu("mcp_atelier-sessions_atelier_sessions").1, "atelier_sessions");
        assert_eq!(lu("mcp_github_create_issue"), (String::new(), "github_create_issue".to_string()));
        assert!(Appel::d_antigravity("run_command", &json!({})).is_none());
    }
}
