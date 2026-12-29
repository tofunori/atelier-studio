import Foundation

/// The assistants of the Mac, their models, and what a message may ask of them.
extension RemoteChatModel {
    struct Provider: Codable, Identifiable, Equatable, Sendable {
        struct Capabilities: Codable, Equatable, Sendable { var permissionModes: [String]?; var steering: Bool? = nil }
        /// What one model can do, when it differs from the others of its assistant.
        struct Reasoning: Codable, Equatable, Sendable {
            var efforts: [String]
            private enum CodingKeys: String, CodingKey { case efforts = "supported_efforts" }
        }
        let id: String; let label: String; let models: [String]; let defaultModel: String
        let efforts: [String]; let ok: Bool; let modelLabels: [String: String]?
        var capabilities: Capabilities? = nil
        var modelReasoning: [String: Reasoning]? = nil
        private enum CodingKeys: String, CodingKey {
            case id, label, models, defaultModel, efforts, ok, modelLabels, capabilities, modelReasoning
        }
    }

    /// The whole list, as the Mac gives it and as the phone keeps it.
    struct ProviderList: Codable, Equatable, Sendable {
        /// What the gateway lets through. An older Mac does not say it, and
        /// refuses what came after it.
        struct Accepts: Codable, Equatable, Sendable {
            var permissionModes: [String]
            var efforts: [String]
            static let older = Accepts(permissionModes: ["default", "acceptEdits", "bypassPermissions"],
                                       efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"])
        }
        var providers: [Provider]
        var accepts: Accepts? = nil
        private enum CodingKeys: String, CodingKey { case providers, accepts }
    }
}

/// A value of a list that is skipped, and not the whole list, when it cannot be read.
struct Lenient<Value: Decodable>: Decodable {
    let value: Value?
    init(from decoder: Decoder) throws { value = try? Value(from: decoder) }
}

extension RemoteChatModel.ProviderList {
    init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: CodingKeys.self)
        providers = try box.decode([Lenient<RemoteChatModel.Provider>].self, forKey: .providers).compactMap(\.value)
        accepts = try? box.decode(Accepts.self, forKey: .accepts)
    }
}

extension RemoteChatModel.Provider.Reasoning {
    init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: CodingKeys.self)
        efforts = (try? box.decode([String].self, forKey: .efforts)) ?? []
    }
}

extension RemoteChatModel.Provider {
    init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: CodingKeys.self)
        id = try box.decode(String.self, forKey: .id)
        label = (try? box.decode(String.self, forKey: .label)) ?? id
        models = (try? box.decode([String].self, forKey: .models)) ?? []
        defaultModel = (try? box.decode(String.self, forKey: .defaultModel)) ?? ""
        efforts = (try? box.decode([String].self, forKey: .efforts)) ?? []
        ok = (try? box.decode(Bool.self, forKey: .ok)) ?? false
        modelLabels = try? box.decode([String: String].self, forKey: .modelLabels)
        capabilities = try? box.decode(Capabilities.self, forKey: .capabilities)
        modelReasoning = try? box.decode([String: Reasoning].self, forKey: .modelReasoning)
    }

    /// The assistant's name as a person says it: « Claude », and not « Claude Code ».
    var shortLabel: String { id == "claude" ? "Claude" : label }
    var symbol: String {
        switch id {
        case "claude": "asterisk"
        case "codex": "hexagon"
        case "opencode": "curlybraces.square"
        case "antigravity": "atom"
        default: "sparkles"
        }
    }

    // MARK: Models

    /// Claude's long window is a suffix of the model's name, never another model.
    private static let longWindow = "[1m]"
    static func base(_ model: String) -> String {
        model.hasSuffix(longWindow) ? String(model.dropLast(longWindow.count)) : model
    }
    /// The models one can choose: the Mac's list, or its default when it gives none.
    var choices: [String] { models.isEmpty ? (defaultModel.isEmpty ? [] : [defaultModel]) : models }
    func isSame(_ left: String, _ right: String) -> Bool { Self.base(left) == Self.base(right) }
    func offers(_ model: String) -> Bool { !model.isEmpty && choices.contains { isSame($0, model) } }
    /// What the Mac expects for a chosen model: with Claude, always the long
    /// window, as in Atelier on the Mac.
    func wire(_ model: String) -> String {
        id == "claude" && model.hasPrefix("claude-") ? Self.base(model) + Self.longWindow : model
    }
    func name(of model: String) -> String {
        if model.isEmpty { return defaultModel.isEmpty ? "Modèle du Mac" : name(of: defaultModel) }
        return modelLabels?[model] ?? modelLabels?[Self.base(model)] ?? ModelName.make(model, by: id)
    }
    /// The few models shown first: the favorites, then the others in the Mac's
    /// order. The chosen one is always among them.
    func shortlist(favorites: Set<String>, chosen: String, limit: Int = 4) -> [String] {
        let all = choices
        guard all.count > limit + 1 else { return all }
        let loved = all.filter { favorites.contains(Self.base($0)) }
        var kept = Set((loved + all.filter { !favorites.contains(Self.base($0)) }).prefix(max(limit, 1)))
        if let current = all.first(where: { isSame($0, chosen) }), !kept.contains(current) {
            // It takes the last place, and the order of the list stays the same.
            if let last = all.last(where: { kept.contains($0) && !favorites.contains(Self.base($0)) }) ?? all.last(where: { kept.contains($0) }) { kept.remove(last) }
            kept.insert(current)
        }
        return loved.filter { kept.contains($0) } + all.filter { kept.contains($0) && !loved.contains($0) }
    }

    // MARK: Effort

    /// What a model can be asked, from the least to the most, among what the Mac lets through.
    func levels(for model: String, accepted: [String]) -> [String] {
        let own = modelReasoning?[model]?.efforts ?? modelReasoning?[Self.base(model)]?.efforts ?? []
        return ThinkingEffortLevel.sorted((own.isEmpty ? efforts : own).filter { accepted.contains($0) })
    }
}

/// How a model is called, from the name its assistant gives it. The same words
/// as `modelDisplayLabel` on the Mac (src/lib/modelCatalog.ts).
enum ModelName {
    private static let known = [
        "kimi-code/k3": "K3", "kimi-code/kimi-for-coding": "K2.7 Coding", "kimi-code/kimi-for-coding-highspeed": "K2.7 Coding Highspeed",
        // Two services give the same model: only their name tells them apart.
        "kimi-for-coding/k3": "Kimi K3 · For Coding", "opencode-go/kimi-k3": "Kimi K3 · Go"
    ]
    private static let words = ["deepseek": "DeepSeek", "glm": "GLM", "gpt": "GPT", "minimax": "MiniMax", "mimo": "MiMo"]

    static func make(_ model: String, by provider: String) -> String {
        let model = RemoteChatModel.Provider.base(model)
        if let name = known[model] { return name }
        if provider == "claude" || model.hasPrefix("claude-"), let name = claude(model) { return name }
        if model.hasPrefix("gpt-") { return gpt(model) }
        guard model.contains("/") else { return model }
        return routed(model)
    }
    /// « claude-haiku-4-5-20251001 » : Haiku 4.5
    private static func claude(_ model: String) -> String? {
        guard let parts = model.wholeMatch(of: /claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?/)?.output else { return nil }
        let family = parts.1.capitalized, major = String(parts.2), minor = parts.3.map { "." + String($0) } ?? ""
        return family + " " + major + minor
    }
    /// « gpt-5.6-sol » : GPT-5.6 Sol
    private static func gpt(_ model: String) -> String {
        let parts = model.split(separator: "-").map(String.init)
        guard parts.count > 1 else { return model.uppercased() }
        return (["GPT-" + parts[1]] + parts.dropFirst(2).map(capitalized)).joined(separator: " ")
    }
    /// « openrouter/cohere/north-mini-code:free » : North Mini Code, gratuit
    private static func routed(_ model: String) -> String {
        var leaf = model.split(separator: "/").last.map(String.init) ?? model
        let free = leaf.lowercased().hasSuffix(":free") || leaf.lowercased().hasSuffix("-free")
        if free { leaf = String(leaf.dropLast(5)) }
        let name = leaf.split(separator: "-").map { word -> String in
            let word = String(word), lower = word.lowercased()
            if let exact = words[lower] { return exact }
            if lower.wholeMatch(of: /(?:m|k|hy)\d.*/) != nil { return word.uppercased() }
            if lower.hasPrefix("qwen"), lower.count > 4 { return "Qwen " + word.dropFirst(4) }
            return capitalized(word)
        }.joined(separator: " ")
        return name.isEmpty ? model : name + (free ? ", gratuit" : "")
    }
    private static func capitalized(_ word: String) -> String { word.prefix(1).uppercased() + word.dropFirst() }
}
