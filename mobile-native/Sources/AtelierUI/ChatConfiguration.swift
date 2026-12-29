import SwiftUI

struct ChatConfiguration {
    enum Thinking: String, CaseIterable, Identifiable {
        case automatic = "Auto", low = "Faible", medium = "Moyen", high = "Élevé"
        var id: String { rawValue }
    }
    enum Tool: String, CaseIterable, Identifiable {
        case web = "Recherche web", analysis = "Analyse de données"
        var id: String { rawValue }
        var icon: String { self == .web ? "globe" : "chart.xyaxis.line" }
        var shortName: String { self == .web ? "Web" : "Analyse" }
    }
    struct Model: Identifiable {
        let id: String
        let name: String
        let provider: String
    }
    // Preview fixtures from mobile/src/chat/providerCatalog.ts, not live availability.
    static let models = [
        Model(id: "gpt-5.5", name: "GPT-5.5", provider: "Codex"),
        Model(id: "gpt-5.6-sol", name: "GPT-5.6 Sol", provider: "Codex"),
        Model(id: "claude-opus-5", name: "Opus 5", provider: "Claude"),
        Model(id: "claude-fable-5-1", name: "Fable 5.1", provider: "Claude")
    ]
    var modelID = "gpt-5.5"
    var thinking: Thinking = .automatic
    var tools: Set<Tool> = []
    var modelName: String { Self.models.first { $0.id == modelID }?.name ?? modelID }
    var summary: String {
        ([modelName, "Réflexion : \(thinking.rawValue)"] + Tool.allCases.filter { tools.contains($0) }.map(\.shortName)).joined(separator: " · ")
    }
}
