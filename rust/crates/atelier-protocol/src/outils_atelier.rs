//! Les outils qu'Atelier offre aux agents, et ce que fait chacune de leurs
//! actions. La carte d'accord y prend ses mots, et l'accord « lire et
//! afficher » ce qu'il couvre.

/// Nom de leur serveur MCP, chez tous les agents.
pub const SERVEUR: &str = "atelier-sessions";

/// L'accord qui couvre, dans un chat, tout ce qui [`Portee::Lit`].
pub const LIRE: &str = "Atelier(lire)";
/// Réponse « toujours » d'une carte que le serveur garde et applique lui-même.
/// Aucun agent ne la reçoit.
pub const TOUJOURS_ICI: &str = "atelier_always";

/// Ce qu'une action peut changer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Portee {
    /// Lit, affiche, propose ou rend compte : aucun fichier ne change, aucun
    /// code ne tourne.
    Lit,
    /// Retouche un document, ou pose des annotations.
    Modifie,
    /// Lance du code, installe, écrit à un autre chat ou en ouvre un.
    Agit,
}

/// Outils dont toutes les actions lisent.
pub const LECTEURS: [&str; 6] = [
    "atelier_widget",
    "atelier_widget_guide",
    "atelier_compute",
    "atelier_notebook",
    "atelier_revision",
    "atelier_library",
];

/// Portée d'une action, `None` si elle n'est pas d'ici : elle se demande alors
/// comme ce qui agit.
pub fn portee(outil: &str, action: &str) -> Option<Portee> {
    use Portee::*;
    Some(match (outil, action) {
        ("atelier_widget" | "atelier_widget_guide", _) => Lit,
        (
            "atelier_sessions",
            "help" | "current" | "list" | "inspect" | "read_context" | "wait" | "specialists" | "memories"
            | "propose_specialist" | "propose_memory" | "report_to_parent",
        ) => Lit,
        ("atelier_sessions", "send_message" | "delegate" | "start_thread") => Agit,
        ("atelier_python", "wait" | "variables" | "envs" | "status" | "packages") => Lit,
        ("atelier_python", "run" | "interrupt" | "restart" | "add" | "remove") => Agit,
        // Un calcul proposé attend le clic « Lancer » de la personne.
        ("atelier_compute", "hosts" | "host" | "propose_job" | "job_status") => Lit,
        ("atelier_docx", "read" | "images" | "review_progress" | "cite_search" | "draft_reply" | "checked") => Lit,
        (
            "atelier_docx",
            "edit" | "equation" | "insert_equation" | "insert_paragraph" | "join" | "split" | "comment"
            | "edit_comment" | "withdraw_comment" | "reply" | "format" | "link" | "insert_note" | "insert_figure"
            | "insert_table" | "caption" | "replace_figure" | "delete_figure" | "move_figure" | "insert_row"
            | "delete_row" | "delete_table" | "cite" | "bibliography",
        ) => Modifie,
        (
            "atelier_notebook",
            "read" | "neighborhood" | "propose_edit" | "propose_insert" | "withdraw_proposal" | "kernels",
        ) => Lit,
        ("atelier_revision", "propose" | "ask") => Lit,
        ("atelier_annotate", "list" | "pages") => Lit,
        ("atelier_annotate", "note" | "reply" | "assess" | "remove") => Modifie,
        ("atelier_library", "search" | "passages" | "read" | "annotations") => Lit,
        _ => return None,
    })
}
