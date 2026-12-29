import Foundation

struct ChatTimelineItem: Identifiable {
    var rows: [RemoteChatModel.Row]
    var activityID: String? = nil
    var awaitingActivity = false
    var id: String { activityID ?? rows[0].id }
    var isActivity: Bool { rows[0].generatedImageEventID == nil && Self.activityKinds.contains(rows[0].kind) }
    static let activityKinds: Set<String> = ["thinking", "tool", "tool_update", "edit", "interaction"]
    static func finalTextIDs(in rows: [RemoteChatModel.Row]) -> Set<String> {
        var result: Set<String> = []
        var lastByTurn: [String: String] = [:]
        for row in rows {
            if row.kind == "user" { result.formUnion(lastByTurn.values); lastByTurn = [:] }
            else if row.kind == "text" { lastByTurn[row.turn] = row.id }
        }
        result.formUnion(lastByTurn.values)
        return result
    }
    static func splitForScrolling(_ items: [Self]) -> (history: [Self], tail: [Self]) {
        // Keep the latest exchange materialized: a lazy offscreen tail can have
        // a valid estimated bottom while none of its content is actually drawn.
        let start = items.lastIndex(where: { $0.rows.first?.kind == "user" }) ?? max(0, items.count - 1)
        return (Array(items.prefix(start)), Array(items.dropFirst(start)))
    }
    /// Display-only waiting state shares the cell identity of the next activity group.
    static func displayItems(_ rows: [RemoteChatModel.Row], running: Bool) -> [Self] {
        var items = group(rows)
        var preceding = "start"
        var segment = 0
        for index in items.indices {
            if items[index].isActivity {
                items[index].activityID = "activity:" + preceding + ":\(segment)"
                segment += 1
            } else { preceding = items[index].id; segment = 0 }
        }
        if running && (items.isEmpty || (items.last?.isActivity == false && items.last?.rows.last?.isStreaming != true)) {
            let marker = RemoteChatModel.Row(id: "awaiting:" + preceding, kind: "thinking", text: "", turn: rows.last?.turn ?? "")
            items.append(Self(rows: [marker], activityID: "activity:" + preceding + ":0", awaitingActivity: true))
        }
        return items
    }
    static func group(_ rows: [RemoteChatModel.Row]) -> [Self] {
        var items: [Self] = []
        for row in rows {
            if row.kind == "text" && row.text.isBlank { continue }
            if ChatActivityPresentation(row: row, turnRunning: false).isEmptyThinkingMarker { continue }
            if row.generatedImageEventID == nil, activityKinds.contains(row.kind), let last = items.indices.last, items[last].isActivity, items[last].rows.last?.turn == row.turn {
                items[last].rows.append(row)
            } else { items.append(Self(rows: [row])) }
        }
        return items
    }
}

struct ChatActivityPresentation {
    let row: RemoteChatModel.Row
    let turnRunning: Bool
    static func current(in rows: [RemoteChatModel.Row], active: Bool) -> RemoteChatModel.Row? {
        // The provider sends completed summary headings alongside the growing thought.
        // Prefer that newest heading while its body is still streaming.
        if let last = rows.last, last.toolName == "__thinking-step", !last.detail.isEmpty { return last }
        return rows.last(where: { Self(row: $0, turnRunning: active).inProgress }) ?? rows.last
    }
    var failed: Bool { ["failed", "error"].contains(row.toolStatus.lowercased()) }
    var completed: Bool { ["completed", "success", "succeeded"].contains(row.toolStatus.lowercased()) }
    var interrupted: Bool { ["cancelled", "canceled", "interrupted"].contains(row.toolStatus.lowercased()) }
    var isEmptyThinkingMarker: Bool {
        let named = row.toolName == "__thinking" || row.toolName == "__thinking-step"
        guard named || row.kind == "thinking", row.changes.isEmpty, row.detail.isBlank else { return false }
        return row.text.isBlank || (named && row.text == row.toolName)
    }
    var hasDetails: Bool { !row.detail.isEmpty || !row.text.isEmpty || !row.changes.isEmpty }
    var inProgress: Bool { turnRunning && (row.isStreaming || ["inprogress", "in_progress", "running", "pending"].contains(row.toolStatus.lowercased())) }
    var category: (title: String, symbol: String) {
        if row.toolName == "__steered" || row.text == "__steered" { return ("Réorienté", "arrow.turn.up.right") }
        if row.toolName == "__session-restored" { return ("Chat repris", "arrow.counterclockwise") }
        if row.kind == "interaction" { return (row.resolved ? "Confirmation traitée" : "Ton accord est demandé", "hand.raised") }
        if row.kind == "thinking" || row.toolName.hasPrefix("__thinking") { return ("Réflexion", "sparkle") }
        let name = (row.toolName.isEmpty ? row.text : row.toolName).lowercased()
        if name.contains("search") || name.contains("recherche") { return ("Recherche", "magnifyingglass") }
        if name.contains("read") || name.contains("lecture") || name.contains("open") || name.contains("scrape") { return ("Lecture", "doc.text") }
        if row.kind == "edit" || name.contains("edit") || name.contains("patch") || name.contains("write") { return ("Modification", "pencil.line") }
        if name.contains("exec") || name.contains("bash") || name.contains("shell") || name.contains("command") { return ("Commande", "terminal") }
        if name.contains("image") { return ("Image", "photo") }
        if name.contains("wait") || name.contains("sleep") { return ("Attente", "clock") }
        return ("Outil", "wrench.and.screwdriver")
    }
    var state: String {
        if row.kind == "interaction" { return row.resolved ? "Traitée" : "À confirmer" }
        if failed { return "Échec" }
        if completed { return "Terminé" }
        if inProgress { return "En cours" }
        if interrupted { return "Interrompu" }
        return turnRunning ? "Étape reçue" : "Activité terminée"
    }
    var summary: String {
        if row.toolName == "__steered" || row.text == "__steered" { return "Réorienté" }
        if row.toolName == "__session-restored" { return "Chat repris avec son historique" }
        if row.kind == "thinking" { return row.text }
        if let path = row.changes.first?.path { return "Modification de " + path + (row.changes.count > 1 ? " (+\(row.changes.count - 1))" : "") }
        let fields = row.toolFields ?? [:]
        for key in ["command", "input", "arguments"] {
            guard let raw = fields[key] else { continue }
            if let data = raw.data(using: .utf8), let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                for parameter in ["command", "cmd", "file_path", "path", "query", "q", "url", "description"] {
                    if let value = object[parameter] as? String, !value.isEmpty { return action(value) }
                }
            } else if !raw.isEmpty { return action(raw) }
        }
        if let detail = fields["detail"], !detail.isEmpty { return action(detail) }
        if !row.text.isEmpty && row.text != row.toolName && !["tool", "tool_update", "edit"].contains(row.text) { return row.text }
        if !row.detail.isEmpty { return action(row.detail) }
        return category.title == "Outil" && !row.toolName.isEmpty ? row.toolName : category.title
    }
    private func action(_ value: String) -> String {
        if category.title == "Modification", let file = value.components(separatedBy: "\n").first(where: {
            $0.hasPrefix("*** Update File: ") || $0.hasPrefix("*** Add File: ") || $0.hasPrefix("*** Delete File: ")
        }), let separator = file.range(of: ": ") { return "Modification de " + file[separator.upperBound...] }
        let first = value.split(separator: "\n", omittingEmptySubsequences: true).first.map(String.init) ?? value
        switch category.title {
        case "Lecture": return "Lecture de " + first
        case "Recherche": return "Recherche · " + first
        case "Modification": return "Modification · " + first
        default: return first
        }
    }
}

extension String {
    /// Nothing but spaces and line feeds. Stops at the first letter: a long
    /// message is not read to its end each time the chat is laid out.
    var isBlank: Bool { unicodeScalars.allSatisfy { CharacterSet.whitespacesAndNewlines.contains($0) } }
}
