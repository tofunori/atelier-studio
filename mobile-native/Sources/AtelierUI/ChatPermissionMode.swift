import SwiftUI

/// What an assistant may do without asking, in the words and the order of the Mac.
enum ChatPermissionMode: String, CaseIterable, Identifiable {
    case auto
    case full = "bypassPermissions"
    case edits = "acceptEdits"
    case ask = "default"
    case plan
    var id: String { rawValue }
    var title: String {
        switch self {
        case .auto: "Auto"
        case .full: "Accès complet"
        case .edits: "Éditions auto"
        case .ask: "Demander"
        case .plan: "Mode plan"
        }
    }
    var detail: String {
        switch self {
        case .auto: "Agit seul, un contrôle arrête le risqué"
        case .full: "Modifie et lance des commandes librement"
        case .edits: "Modifie, demande avant une commande"
        case .ask: "Demande avant chaque changement"
        case .plan: "Lit et planifie, ne change rien"
        }
    }
    var symbol: String {
        switch self {
        case .auto: "checkmark.shield"
        case .full: "lock.open"
        case .edits: "pencil"
        case .ask: "questionmark.circle"
        case .plan: "doc.text"
        }
    }
    /// A plan belongs to one chat; the others are the choice of the phone.
    static let lasting = allCases.filter { $0 != .plan }

    /// The closest mode an assistant offers, never one that allows more.
    func closest(in offered: [ChatPermissionMode]) -> ChatPermissionMode {
        if offered.contains(self) { return self }
        let less: [ChatPermissionMode] = switch self {
        case .full: [.auto, .edits, .ask]
        case .auto: [.edits, .ask]
        case .edits, .ask, .plan: [.ask]
        }
        return less.first { offered.contains($0) } ?? .ask
    }
}
