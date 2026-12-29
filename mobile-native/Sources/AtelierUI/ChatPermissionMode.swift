import SwiftUI

enum ChatPermissionMode: String, CaseIterable, Identifiable {
    case ask = "default"
    case edits = "acceptEdits"
    case full = "bypassPermissions"
    var id: String { rawValue }
    var title: String {
        switch self {
        case .ask: "Demander confirmation"
        case .edits: "Modifications autorisées"
        case .full: "Accès complet"
        }
    }
    var detail: String {
        switch self {
        case .ask: "Avant chaque commande et chaque fichier"
        case .edits: "Les fichiers du projet, pas les commandes"
        case .full: "Tout, sans demander"
        }
    }
    /// At the end of a settings row.
    var short: String {
        switch self {
        case .ask: "Demander"
        case .edits: "Fichiers seulement"
        case .full: "Accès complet"
        }
    }
}
