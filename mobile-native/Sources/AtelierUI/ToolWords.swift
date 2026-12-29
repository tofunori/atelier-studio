import Foundation

/// How a tool call reads: an icon, what it does now (« Lit fig3.py ») and what
/// it did (« Lu fig3.py »). Assistants name their tools differently; a person
/// only sees the gesture.
struct ToolWords: Equatable {
    enum Kind: Equatable { case read, search, web, edit, write, command, python, think, agent, image, list, wait, message, other }
    var kind: Kind
    /// A file name, a command, a query. Empty when the gesture says it all.
    var subject: String
    /// The assistant's own words for this step, when it gave some.
    var words: String?

    init(name: String, title: String? = nil, detail: String? = nil, input: String? = nil) {
        let short = name.lowercased().components(separatedBy: "__").last ?? name.lowercased()
        let fields = Self.object(input) ?? Self.object(detail) ?? [:]
        func field(_ keys: String...) -> String? {
            for key in keys { if let value = fields[key] as? String, !value.isEmpty { return value } }
            return nil
        }
        let command = field("command", "cmd", "script") ?? (fields["command"] as? [String])?.last
        let path = field("file_path", "path", "notebook_path", "filePath", "file", "AbsolutePath", "TargetFile")
        let query = field("query", "pattern", "q", "regex", "search_query", "url")
        let plain = Self.object(detail) == nil ? detail?.trimmingCharacters(in: .whitespacesAndNewlines) : nil
        kind = Self.kind(short, whole: name.lowercased(), hasCommand: command != nil)
        words = [title, kind == .command ? nil : field("description")].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty && $0.lowercased() != name.lowercased() && $0.lowercased() != short }
        switch kind {
        case .command, .python: subject = Self.line(command ?? field("code") ?? plain ?? "")
        case .read, .edit, .write, .image: subject = Self.file(path ?? plain ?? "")
        case .search, .web: subject = Self.line(query ?? plain ?? "")
        case .list: subject = ""
        case .think, .wait: subject = ""
        case .agent, .message: subject = Self.line(field("description", "title", "name") ?? plain ?? "")
        case .other: subject = Self.line(plain ?? query ?? path.map(Self.file) ?? "")
        }
        if kind == .other, words == nil { words = Self.readable(short) }
    }

    var symbol: String {
        switch kind {
        case .read: "doc.text"; case .search: "magnifyingglass"; case .web: "globe"
        case .edit, .write: "pencil"; case .command, .python: "terminal"; case .think: "sparkle"
        case .agent: "person.2"; case .image: "photo"; case .list: "checklist"; case .wait: "clock"
        case .message: "bubble.left"; case .other: "wrench.and.screwdriver"
        }
    }
    /// While it runs, on the home screen: « Lit fig3.py ».
    var present: String {
        if let words { return words }
        return phrase(["Lit", "Cherche", "Cherche sur le web", "Modifie", "Écrit", "Lance", "Calcule", "Réfléchit", "Confie un travail", "Prépare une image", "Met sa liste à jour", "Attend", "Écrit à un autre chat"])
    }
    /// Once done, in the chat: « Lu fig3.py ». A command reads as itself.
    var past: String {
        if let words, kind != .read && kind != .edit && kind != .write { return words }
        if kind == .command, !subject.isEmpty { return subject }
        return phrase(["Lu", "Cherché", "Cherché sur le web", "Modifié", "Écrit", "Commande", "Calcul en Python", "Réflexion", "Travail confié", "Image", "Liste mise à jour", "Attente", "Message à un autre chat"])
    }
    private func phrase(_ verbs: [String]) -> String {
        let verb: String = switch kind {
        case .read: verbs[0]; case .search: verbs[1]; case .web: verbs[2]; case .edit: verbs[3]; case .write: verbs[4]
        case .command: verbs[5]; case .python: verbs[6]; case .think: verbs[7]; case .agent: verbs[8]; case .image: verbs[9]
        case .list: verbs[10]; case .wait: verbs[11]; case .message: verbs[12]; case .other: words ?? "Outil"
        }
        if subject.isEmpty { return verb }
        switch kind {
        case .search, .web: return "\(verb) « \(subject) »"
        case .agent, .message, .other, .python: return "\(verb) : \(subject)"
        default: return "\(verb) \(subject)"
        }
    }

    private static func kind(_ name: String, whole: String, hasCommand: Bool) -> Kind {
        func has(_ parts: String...) -> Bool { parts.contains { name.contains($0) } }
        if has("think") || whole.hasPrefix("__thinking") { return .think }
        if has("todo", "update_plan") { return .list }
        if has("web", "fetch", "scrape", "browse", "url") { return .web }
        if has("grep", "glob", "search", "find", "recherche") || name == "ls" || name == "list" { return .search }
        if has("python", "notebook_run", "run_cell") { return .python }
        if has("bash", "shell", "exec", "command", "terminal") { return .command }
        if has("image", "screenshot", "figure") { return .image }
        if has("edit", "patch", "replace", "modify", "docx") { return .edit }
        if has("write", "create_file", "new_file") { return .write }
        if has("read", "view", "open_file", "lecture", "cat") && !has("thread", "message") { return .read }
        if has("agent", "delegate", "task", "spawn", "specialist") { return .agent }
        if has("message", "send_to") { return .message }
        if has("wait", "sleep") { return .wait }
        return hasCommand ? .command : .other
    }
    private static func object(_ text: String?) -> [String: Any]? {
        guard let text, text.first == "{", let data = text.data(using: .utf8) else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }
    private static func line(_ text: String) -> String {
        let lines = AtelierText.homePaths(text).split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
        let first = lines.first { !$0.isEmpty && !$0.hasPrefix("#") } ?? lines.first ?? ""
        return first.count > 200 ? String(first.prefix(200)) + "…" : first
    }
    /// `~/Projets/fig3.py:12-40` reads « fig3.py ».
    private static func file(_ text: String) -> String {
        if let header = text.components(separatedBy: "\n").first(where: { $0.hasPrefix("*** ") && $0.contains(" File: ") }) {
            return file(header.components(separatedBy: " File: ").last ?? "")
        }
        let first = line(text)
        guard first.contains("/") else { return first }
        let last = first.components(separatedBy: "/").last { !$0.isEmpty } ?? first
        return last.replacingOccurrences(of: #":\d+(-\d+)?$"#, with: "", options: .regularExpression)
    }
    private static func readable(_ name: String) -> String {
        let words = name.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ").trimmingCharacters(in: .whitespaces)
        return words.isEmpty ? "Outil" : words.prefix(1).uppercased() + words.dropFirst()
    }
}

extension ChatAttention.Step {
    /// One line under a chat that runs.
    var line: String { ToolWords(name: name ?? "", title: title, detail: detail).present }
}

/// Two letters for each project, as on the Mac: « Chapitre-1 » gives « Ch ».
/// Two projects never share them while their names allow it.
enum ProjectSymbols {
    static func make(_ names: [String]) -> [String: String] {
        var symbols: [String: String] = [:], taken: Set<String> = []
        for name in Set(names).sorted() {
            let options = candidates(name)
            let symbol = options.first { !taken.contains($0) } ?? options[0]
            symbols[name] = symbol; taken.insert(symbol)
        }
        return symbols
    }
    static func candidates(_ name: String) -> [String] {
        let characters = name.filter { $0.isLetter || $0.isNumber }
        guard let first = characters.first else { return ["?"] }
        guard characters.count > 1 else { return [first.uppercased()] }
        let all = Array(characters)
        // « 2026 »: the end tells one year from the next, not the beginning.
        if all.allSatisfy(\.isNumber) { return zip(all, all.dropFirst()).map { String([$0, $1]) }.reversed() }
        func pair(_ second: Character) -> String { first.uppercased() + second.lowercased() }
        let words = name.split { !$0.isLetter && !$0.isNumber }
        return [pair(all[1])] + words.dropFirst().compactMap(\.first).map(pair) + [pair(all[all.count - 1])] + all.dropFirst().map(pair)
    }
}
