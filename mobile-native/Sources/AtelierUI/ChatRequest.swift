import Foundation

/// Something an assistant asks: leave to run a command, a question with choices,
/// a form. The same value comes from the list of chats and from the open chat.
struct ChatRequest: Codable, Equatable, Sendable, Identifiable {
    struct Choice: Codable, Equatable, Sendable, Identifiable {
        var optionId = ""
        var label = ""
        var description: String?
        var kind: String?
        var cancelTurn: Bool?
        var id: String { optionId }
        var refuses: Bool { kind?.hasPrefix("reject") == true }
        var stops: Bool { cancelTurn == true || kind == "reject_always" }
        /// « Oui, et ne plus demander… » : the button already says yes.
        var words: String {
            guard label.hasPrefix("Oui, et ") else { return label.replacing("'", with: "’") }
            let rest = label.dropFirst(8)
            return (rest.prefix(1).uppercased() + rest.dropFirst()).replacing("'", with: "’")
        }
    }
    struct Option: Codable, Equatable, Sendable, Identifiable {
        var label = ""
        var description: String?
        var value: String?
        var id: String { answer }
        var answer: String { value ?? label }
        /// « (Recommended) » is said beside the option, not in its name.
        var recommended: Bool { label.range(of: Self.mark, options: .regularExpression) != nil }
        var words: String { label.replacingOccurrences(of: Self.mark, with: "", options: .regularExpression) }
        private static let mark = #"(?i)\s*\((recommended|recommandé|recommandée)\)\s*$"#
    }
    struct Field: Codable, Equatable, Sendable, Identifiable {
        var id = ""
        var question = ""
        var header: String?
        var options: [Option]?
        var allowOther: Bool?
        var multiSelect: Bool?
        var secret: Bool?
    }
    struct Preview: Codable, Equatable, Sendable, Identifiable {
        var path = ""
        var oldText = ""
        var newText = ""
        var id: String { path }
    }

    var requestId = ""
    var interactionType = "approval"
    var title = ""
    var detail: String?
    var reason: String?
    var markdown: String?
    var urlDomain: String?
    var choices: [Choice] = []
    var fields: [Field] = []
    var preview: [Preview] = []
    var feedback = false
    var subAgent = false
    /// A linked chat's request shown by its parent: the answer goes to that chat.
    var forThreadId: String?
    var forTitle: String?
    /// How it ended, once answered: `answered`, `declined`, `expired`.
    var state: String?
    var answerSummary: String?
    /// Milliseconds since 1970.
    var at: Double?

    var id: String { requestId }
    var isApproval: Bool { interactionType == "approval" }
    var isPlan: Bool { markdown?.isEmpty == false }

    private enum CodingKeys: String, CodingKey {
        case requestId, interactionType, title, detail, reason, markdown, urlDomain, choices, fields, preview
        case feedback, subAgent, forThreadId, forTitle, state, answerSummary, at
    }
}

extension ChatRequest {
    init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: CodingKeys.self)
        requestId = try box.decode(String.self, forKey: .requestId)
        interactionType = (try? box.decode(String.self, forKey: .interactionType)) ?? "approval"
        title = (try? box.decode(String.self, forKey: .title)) ?? ""
        detail = try? box.decode(String.self, forKey: .detail)
        reason = try? box.decode(String.self, forKey: .reason)
        markdown = try? box.decode(String.self, forKey: .markdown)
        urlDomain = try? box.decode(String.self, forKey: .urlDomain)
        choices = (try? box.decode([Choice].self, forKey: .choices)) ?? []
        fields = (try? box.decode([Field].self, forKey: .fields)) ?? []
        // One file, or several at once.
        preview = (try? box.decode([Preview].self, forKey: .preview))
            ?? (try? box.decode(Preview.self, forKey: .preview)).map { [$0] } ?? []
        feedback = (try? box.decode(Bool.self, forKey: .feedback)) ?? false
        subAgent = (try? box.decode(Bool.self, forKey: .subAgent)) ?? false
        forThreadId = try? box.decode(String.self, forKey: .forThreadId)
        forTitle = try? box.decode(String.self, forKey: .forTitle)
        state = try? box.decode(String.self, forKey: .state)
        answerSummary = try? box.decode(String.self, forKey: .answerSummary)
        at = try? box.decode(Double.self, forKey: .at)
    }
    /// The request carried by an `interaction` event of a chat's journal.
    init?(event: [String: Any]) {
        guard event["kind"] as? String == "interaction", event["requestId"] is String,
              JSONSerialization.isValidJSONObject(event),
              let data = try? JSONSerialization.data(withJSONObject: event),
              var request = try? JSONDecoder().decode(ChatRequest.self, from: data) else { return nil }
        let meta = event["meta"] as? [String: Any]
        request.at = request.at ?? event["ts"] as? Double ?? meta?["ts"] as? Double
        self = request
    }
    /// The Mac may repeat a request with its state and its answer only.
    func completing(_ earlier: ChatRequest?) -> ChatRequest {
        guard let earlier else { return self }
        var whole = self
        if whole.title.isEmpty { whole.title = earlier.title }
        whole.detail = detail ?? earlier.detail
        whole.reason = reason ?? earlier.reason
        whole.markdown = markdown ?? earlier.markdown
        whole.forThreadId = forThreadId ?? earlier.forThreadId
        whole.forTitle = forTitle ?? earlier.forTitle
        if choices.isEmpty { whole.choices = earlier.choices }
        if fields.isEmpty { whole.fields = earlier.fields }
        if preview.isEmpty { whole.preview = earlier.preview }
        return whole
    }
}

extension ChatRequest {
    /// The names the Mac gives its requests (claude_permissions.rs, codex_approvals.rs, outil_mcp.rs).
    private static let command = "Exécution de commande", files = "Modification de fichiers",
                       python = "Exécution de Python", atelier = "Outil d'Atelier",
                       packages = "Installation de paquets Python", removal = "Retrait de paquets Python"

    /// What the assistant wants, in a sentence: « Claude veut lancer une commande. »
    func sentence(by assistant: String) -> String {
        if !isApproval {
            let one = fields.count < 2
            return assistant + (interactionType == "user_input" ? (one ? " a une question." : " a des questions.") : " a besoin d’une réponse.")
        }
        if isPlan { return assistant + " a préparé un plan." }
        let wish: String? = switch title {
        case Self.command: "lancer une commande"
        case Self.files: preview.count > 1 ? "modifier \(preview.count) fichiers" : "modifier un fichier"
        case "Permissions additionnelles": "obtenir des autorisations de plus"
        case "Accès au réseau": "accéder au réseau"
        case "Saisie dans un terminal": "écrire dans un terminal"
        case Self.python: "exécuter du Python"
        case "Arrêt du calcul Python": "arrêter le calcul Python"
        case "Redémarrage de Python": "redémarrer Python"
        case Self.packages: "installer des paquets"
        case Self.removal: "retirer des paquets"
        case "Message à un autre chat": "écrire à un autre chat"
        case "Délégation à un spécialiste": "confier un travail à un spécialiste"
        case "Ouverture d'un chat": "ouvrir un chat"
        case "Modification d'un document Word": "modifier un document Word"
        case "Annotation d'un document": "annoter un document"
        case Self.atelier: "utiliser un outil d’Atelier"
        case "Outil MCP": "utiliser un outil"
        default: title.hasPrefix("Outil ") ? "utiliser \(title.dropFirst(6))" : nil
        }
        return wish.map { "\(assistant) veut \($0)." } ?? title
    }
    /// The same in a few words, where a request is only one line among others.
    var summary: String {
        if let question = fields.first?.question, !question.isEmpty { return question }
        if isPlan { return "Un plan à approuver" }
        let lines = AtelierText.homePaths(detail ?? "").trimmingCharacters(in: .whitespacesAndNewlines).components(separatedBy: "\n")
        let subject = title == Self.python ? (reason ?? "")
            : title == Self.atelier ? (lines[0].components(separatedBy: " · ").dropFirst().first ?? "")
            : [Self.files, Self.packages, Self.removal].contains(title) ? lines.joined(separator: ", ") : lines[0]
        return subject.isEmpty ? title : subject
    }
    /// The exact thing to allow, shown in full before answering.
    var block: String? {
        guard let detail = detail?.trimmingCharacters(in: .whitespacesAndNewlines), !detail.isEmpty else { return nil }
        return AtelierText.homePaths(detail)
    }

    // MARK: Answers

    /// What the Mac expects for one answer.
    struct Answer: Identifiable {
        enum Kind { case allowOnce, allowAlways, refuse, stop }
        let id: String
        let kind: Kind
        let words: String
        var detail: String?
        let response: [String: any Sendable]
        /// A refusal can carry what to do instead.
        var takesMessage = false
        func response(saying message: String?) -> [String: any Sendable] {
            guard takesMessage, let message = message?.trimmingCharacters(in: .whitespacesAndNewlines), !message.isEmpty else { return response }
            return response.merging(["message": message]) { _, new in new }
        }
    }
    /// The answers to an approval: those the assistant proposes, else the four every assistant knows.
    var answers: [Answer] {
        guard isApproval else { return [] }
        guard !choices.isEmpty else {
            return [
                Answer(id: "once", kind: .allowOnce, words: "Autoriser cette fois", response: ["allow": true, "scope": "once"]),
                Answer(id: "session", kind: .allowAlways, words: "Autoriser dans ce chat", response: ["allow": true, "scope": "session"]),
                Answer(id: "refuse", kind: .refuse, words: "Refuser", response: ["allow": false, "scope": "once"]),
                Answer(id: "stop", kind: .stop, words: "Refuser et arrêter", response: ["allow": false, "scope": "once", "cancelTurn": true])
            ]
        }
        return choices.enumerated().map { index, choice in
            var response: [String: any Sendable] = ["optionId": choice.optionId]
            if choice.cancelTurn == true { response["cancelTurn"] = true }
            let kind: Answer.Kind = choice.refuses ? (choice.stops ? .stop : .refuse)
                : choice.kind == "allow_once" || (choice.kind == nil && index == 0) ? .allowOnce : .allowAlways
            return Answer(id: choice.optionId, kind: kind, words: choice.words, detail: choice.description,
                          response: response, takesMessage: feedback && choice.refuses)
        }
    }
    /// The two answers that have a button of their own.
    var accept: Answer? { answers.first { $0.kind == .allowOnce } ?? answers.first { $0.kind == .allowAlways } }
    var refuse: Answer? { answers.first { $0.kind == .refuse } ?? answers.first { $0.kind == .stop } }
    /// The others, behind the small arrow: « dans ce chat » first.
    var others: [Answer] {
        let taken = [accept?.id, refuse?.id]
        return answers.filter { !taken.contains($0.id) }.sorted { rank($0) < rank($1) }
    }
    private func rank(_ answer: Answer) -> Int { answer.kind == .allowAlways ? 0 : answer.kind == .allowOnce ? 1 : 2 }

    /// The answer to a question: one text per field; several choices are joined as the assistant expects.
    func answered(_ values: [String: [String]]) -> [String: any Sendable] {
        let answers = values.compactMapValues { list -> String? in
            let kept = list.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            return kept.isEmpty ? nil : kept.joined(separator: ", ")
        }
        if interactionType == "mcp_elicitation" {
            return fields.isEmpty ? ["action": "accept"] : ["action": "accept", "content": answers]
        }
        return ["answers": answers]
    }
    /// Leaves the question unanswered; the assistant goes on.
    var skipped: [String: any Sendable] {
        interactionType == "mcp_elicitation" ? ["action": "decline"] : ["answers": [String: String]()]
    }
    /// One line kept in the chat once it is over.
    var outcome: (allowed: Bool, words: String) {
        if state == "expired" { return (false, "Expiré sans réponse") }
        if !isApproval { return state == "declined" ? (false, "Question passée") : (true, "Répondu") }
        let summary = answerSummary ?? ""
        let picked = choices.filter { summary.hasPrefix(String($0.label.prefix(80))) }.max { $0.label.count < $1.label.count }
        let allowed = state == "answered" && (picked.map { !$0.refuses }
            ?? (summary.range(of: #"^(autoris|toujours|oui|allow)"#, options: [.regularExpression, .caseInsensitive]) != nil))
        let subject = title == Self.command ? "Commande" : title == Self.files ? "Modification" : isPlan ? "Plan" : "Demande"
        let ending = isPlan ? (allowed ? " approuvé" : " refusé") : (allowed ? " autorisée" : " refusée")
        return (allowed, subject + ending)
    }
}

/// What the Mac says of a chat without opening it.
struct ChatAttention: Codable, Equatable, Sendable {
    struct Step: Codable, Equatable, Sendable {
        var name: String?
        var title: String?
        var detail: String?
        var at: Double?
    }
    var requests: [ChatRequest] = []
    /// A specialist called from this chat waits for its next instruction.
    var paused = false
    var failure: String?
    var repliedAt: Double?
    var excerpt: String?
    var step: Step?
    var since: Double?

    private enum CodingKeys: String, CodingKey { case requests, paused, failure, repliedAt, excerpt, step, since }
    init(requests: [ChatRequest] = [], paused: Bool = false, failure: String? = nil, repliedAt: Double? = nil,
         excerpt: String? = nil, step: Step? = nil, since: Double? = nil) {
        self.requests = requests; self.paused = paused; self.failure = failure; self.repliedAt = repliedAt
        self.excerpt = excerpt; self.step = step; self.since = since
    }
    init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: CodingKeys.self)
        requests = (try? box.decode([ChatRequest].self, forKey: .requests)) ?? []
        paused = (try? box.decode(Bool.self, forKey: .paused)) ?? false
        failure = try? box.decode(String.self, forKey: .failure)
        repliedAt = try? box.decode(Double.self, forKey: .repliedAt)
        excerpt = try? box.decode(String.self, forKey: .excerpt)
        step = try? box.decode(Step.self, forKey: .step)
        since = try? box.decode(Double.self, forKey: .since)
    }
}
