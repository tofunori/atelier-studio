import XCTest
@testable import AtelierUI

/// The assistants of the Mac: their list, their models, and what a message asks.
@MainActor final class AssistantTests: XCTestCase {
    private static let list = #"""
    {"providers":[
      {"id":"claude","label":"Claude Code","models":["claude-fable-5-2","claude-opus-5-6","claude-haiku-4-5-20251001"],"defaultModel":"claude-opus-5-6[1m]",
       "efforts":["max","low","ultracode","high"],"ok":true,"modelLabels":{},"modelReasoning":{},
       "capabilities":{"permissionModes":["default","acceptEdits","plan","bypassPermissions","auto"],"steering":true}},
      {"id":"codex","label":"Codex","models":["gpt-5.6-sol","gpt-5.5"],"defaultModel":"gpt-5.6-sol","efforts":["low","high"],"ok":true,
       "modelReasoning":{"gpt-5.5":{"supported_efforts":["none","low"]}},"capabilities":{"permissionModes":["default","acceptEdits","plan","bypassPermissions"]}},
      {"label":"Sans identifiant"},
      {"id":"opencode","label":"OpenCode","models":["a/un","b/deux","c/trois","d/quatre","e/cinq","f/six"],"defaultModel":"a/un","efforts":[],"ok":true,"capabilities":{"permissionModes":[]}}
    ],"accepts":{"permissionModes":["default","acceptEdits","plan","bypassPermissions","auto"],"efforts":["none","low","high","max","ultracode"]}}
    """#
    private func providers() throws -> RemoteChatModel.ProviderList {
        try JSONDecoder().decode(RemoteChatModel.ProviderList.self, from: Data(Self.list.utf8))
    }
    private func chat(_ provider: String, _ id: String = "t") throws -> RemoteChatModel {
        let chat = RemoteChatModel()
        chat.restore(try providers(), at: nil)
        chat.selected = .init(id: id, title: "T", provider: provider, model: nil, projectId: nil, status: "idle")
        return chat
    }
    private func gateway(_ host: String) -> GalleryModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AssistantProtocol.self]
        return GalleryModel(address: URL(string: "https://\(host).invalid")!, token: "test", session: URLSession(configuration: configuration))
    }

    // MARK: The list

    func testOneUnreadableAssistantDoesNotHideTheOthers() throws {
        let list = try providers()
        XCTAssertEqual(list.providers.map(\.id), ["claude", "codex", "opencode"])
        XCTAssertEqual(list.accepts?.permissionModes.count, 5)
        let kept = try JSONDecoder().decode(RemoteChatModel.ProviderList.self, from: JSONEncoder().encode(list))
        XCTAssertEqual(kept, list)
        // A Mac from before the change says nothing of what it accepts.
        let older = try JSONDecoder().decode(RemoteChatModel.ProviderList.self, from: Data(#"{"providers":[]}"#.utf8))
        XCTAssertNil(older.accepts)
    }
    func testTheListIsAskedAgainAfterAFailureAndKeptWhenTheMacIsSilent() async throws {
        let host = "assistants-" + UUID().uuidString.lowercased(), gateway = gateway(host), chat = RemoteChatModel()
        chat.selected = .init(id: "t", title: "T", provider: "claude", model: nil, projectId: nil, status: "idle")
        AssistantProtocol.state.answer(host, "providers", status: 503, "{}")
        do { try await chat.refreshProviders(using: gateway); XCTFail("the Mac did not answer") } catch {}
        XCTAssertTrue(chat.providersFailed)
        XCTAssertTrue(chat.providers.isEmpty)
        // It wakes up: the same question now gets its answer, and the open chat its model.
        AssistantProtocol.state.answer(host, "providers", Self.list)
        try await chat.refreshProviders(using: gateway, olderThan: 60)
        XCTAssertFalse(chat.providersFailed)
        XCTAssertEqual(chat.providers.count, 3)
        XCTAssertEqual(chat.model, "claude-opus-5-6[1m]")
        // A recent list is not asked for again; a silent Mac does not erase it.
        AssistantProtocol.state.answer(host, "providers", status: 503, "{}")
        try await chat.refreshProviders(using: gateway, olderThan: 60)
        XCTAssertFalse(chat.providersFailed)
        do { try await chat.refreshProviders(using: gateway); XCTFail("the Mac did not answer") } catch {}
        XCTAssertTrue(chat.providersFailed)
        XCTAssertEqual(chat.providers.count, 3)
        chat.forgetProviders()
        XCTAssertTrue(chat.providers.isEmpty)
        XCTAssertNil(chat.accepts)
    }
    func testAMessageWaitsForTheListAndSaysWhatItAsks() async throws {
        let host = "message-" + UUID().uuidString.lowercased(), gateway = gateway(host), chat = RemoteChatModel()
        AssistantProtocol.state.answer(host, "providers", Self.list)
        AssistantProtocol.state.answer(host, "send", #"{"proxied":true}"#)
        chat.permissionMode = .edits; chat.effort = "ultracode"
        chat.selected = .init(id: "t", title: "T", provider: "claude", model: nil, projectId: nil, status: "idle")
        chat.choose(.plan)
        let sent = await chat.send("Bonjour", using: gateway)
        XCTAssertTrue(sent)
        let body = try XCTUnwrap(AssistantProtocol.state.body(host, "send"))
        XCTAssertEqual(body["permissionMode"] as? String, "plan")
        XCTAssertEqual(body["permissionModeBeforePlan"] as? String, "acceptEdits")
        XCTAssertEqual(body["effort"] as? String, "ultracode")
        XCTAssertEqual(body["model"] as? String, "claude-opus-5-6[1m]")
    }

    // MARK: Models

    func testModelsHaveTheNamesOfTheMac() throws {
        let list = try providers().providers
        XCTAssertEqual(list[0].models.map { list[0].name(of: $0) }, ["Fable 5.2", "Opus 5.6", "Haiku 4.5"])
        XCTAssertEqual(list[0].name(of: "claude-opus-5-6[1m]"), "Opus 5.6")
        XCTAssertEqual(list[0].shortLabel, "Claude")
        XCTAssertEqual(list[1].models.map { list[1].name(of: $0) }, ["GPT-5.6 Sol", "GPT-5.5"])
        XCTAssertEqual(ModelName.make("opencode-go/kimi-k3", by: "opencode"), "Kimi K3 · Go")
        XCTAssertEqual(ModelName.make("openrouter/cohere/north-mini-code:free", by: "opencode"), "North Mini Code, gratuit")
        XCTAssertEqual(ModelName.make("opencode-go/minimax-m3", by: "opencode"), "MiniMax M3")
        XCTAssertEqual(ModelName.make("inconnu", by: "antigravity"), "inconnu")
    }
    func testClaudeAlwaysAsksForTheLongWindowAndTheOthersNever() throws {
        let list = try providers().providers
        XCTAssertEqual(list[0].wire("claude-fable-5-2"), "claude-fable-5-2[1m]")
        XCTAssertEqual(list[0].wire("claude-fable-5-2[1m]"), "claude-fable-5-2[1m]")
        XCTAssertEqual(list[1].wire("gpt-5.5"), "gpt-5.5")
        XCTAssertTrue(list[0].offers("claude-opus-5-6[1m]"))
        XCTAssertFalse(list[0].offers("gpt-5.5"))
        XCTAssertFalse(list[0].offers(""))
    }
    func testAShortListKeepsTheFavoritesAndTheChosenModel() throws {
        let open = try XCTUnwrap(providers().providers.last)
        XCTAssertEqual(open.shortlist(favorites: [], chosen: "a/un"), ["a/un", "b/deux", "c/trois", "d/quatre"])
        XCTAssertEqual(open.shortlist(favorites: ["e/cinq"], chosen: "a/un"), ["e/cinq", "a/un", "b/deux", "c/trois"])
        XCTAssertEqual(open.shortlist(favorites: ["e/cinq"], chosen: "f/six"), ["e/cinq", "a/un", "b/deux", "f/six"])
        let claude = try providers().providers[0]
        XCTAssertEqual(claude.shortlist(favorites: ["claude-opus-5-6"], chosen: "claude-opus-5-6[1m]"), claude.models, "three models all show, in the order of the Mac")
    }
    func testFavoriteModelsAreKeptAndOldPreferencesStillOpen() throws {
        let name = "assistant-tests-" + UUID().uuidString, defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let preferences = ChatPreferences(defaults: defaults)
        preferences.setFavorite("claude-opus-5-6[1m]", of: "claude", true)
        XCTAssertTrue(ChatPreferences(defaults: defaults).isFavorite("claude-opus-5-6", of: "claude"))
        XCTAssertFalse(preferences.isFavorite("claude-opus-5-6", of: "codex"))
        preferences.setFavorite("claude-opus-5-6", of: "claude", false)
        XCTAssertFalse(ChatPreferences(defaults: defaults).isFavorite("claude-opus-5-6", of: "claude"))
        let old = try JSONEncoder().encode(ChatPreferences.Settings(since: .now))
        var fields = try XCTUnwrap(JSONSerialization.jsonObject(with: old) as? [String: Any])
        fields["favoriteModels"] = nil
        XCTAssertNil(try JSONDecoder().decode(ChatPreferences.Settings.self, from: JSONSerialization.data(withJSONObject: fields)).favoriteModels)
    }

    // MARK: Effort

    func testEffortsGoFromTheLeastToTheMostAndFollowTheModel() throws {
        let chat = try chat("claude")
        XCTAssertEqual(chat.efforts(of: chat.provider, model: ""), ["low", "high", "max", "ultracode"])
        chat.effort = "ultracode"
        XCTAssertEqual(chat.effectiveEffort, "ultracode")
        // This Mac does not know it yet: it is not offered, nor sent.
        chat.accepts = nil
        XCTAssertEqual(chat.efforts(of: chat.provider, model: ""), ["low", "high", "max"])
        XCTAssertEqual(chat.effectiveEffort, "")
        let codex = try self.chat("codex")
        codex.effort = "high"
        XCTAssertEqual(codex.effectiveEffort, "high")
        codex.model = "gpt-5.5"
        XCTAssertEqual(codex.efforts(of: codex.provider, model: codex.model), ["none", "low"])
        XCTAssertEqual(codex.effectiveEffort, "")
    }

    // MARK: Permissions

    func testAnAssistantNeverGetsMorePermissionThanChosen() throws {
        let chat = try chat("claude")
        XCTAssertEqual(chat.availablePermissionModes, [.auto, .full, .edits, .ask, .plan])
        chat.choose(.auto)
        XCTAssertEqual(chat.effectivePermissionMode, .auto)
        chat.selected?.provider = "codex"
        XCTAssertEqual(chat.effectivePermissionMode, .edits, "Codex has no Auto: the closest one that allows less")
        chat.selected?.provider = "opencode"
        XCTAssertEqual(chat.effectivePermissionMode, .ask)
        XCTAssertEqual(chat.permissionMode, .auto, "the choice of the phone stays")
        chat.selected?.provider = "claude"; chat.accepts = nil
        XCTAssertEqual(chat.availablePermissionModes, [.full, .edits, .ask])
        XCTAssertEqual(chat.effectivePermissionMode, .edits)
        XCTAssertEqual(ChatPermissionMode.full.closest(in: [.plan]), .ask)
    }
    func testAPlanBelongsToOneChatAndEndsWhenItIsAccepted() throws {
        let chat = try chat("claude", "un")
        chat.permissionMode = .full
        chat.choose(.plan)
        XCTAssertEqual(chat.effectivePermissionMode, .plan)
        XCTAssertEqual(chat.settledPermissionMode, .full)
        chat.selected?.provider = "opencode"
        XCTAssertEqual(chat.effectivePermissionMode, .ask, "an assistant without plans does not plan")
        chat.selected = .init(id: "deux", title: "T", provider: "claude", model: nil, projectId: nil, status: "idle")
        XCTAssertEqual(chat.effectivePermissionMode, .full)
        chat.selected = .init(id: "un", title: "T", provider: "claude", model: nil, projectId: nil, status: "idle")
        chat.choose(.edits)
        XCTAssertEqual(chat.effectivePermissionMode, .edits)
        XCTAssertTrue(chat.planning.isEmpty)
        let request = try XCTUnwrap(ChatRequest(event: ["kind": "interaction", "requestId": "r", "interactionType": "approval", "title": "Plan", "markdown": "1. Lire", "choices": [["optionId": "oui", "label": "Oui", "kind": "allow_once"], ["optionId": "non", "label": "Non", "kind": "reject_once"]]]))
        XCTAssertTrue(request.isPlan)
        XCTAssertTrue(request.approves(["optionId": "oui"]))
        XCTAssertFalse(request.approves(["optionId": "non"]))
        XCTAssertTrue(request.approves(["allow": true]))
        XCTAssertFalse(request.approves(["cancelled": true]))
    }

    // MARK: A new chat, and folders without a name

    func testANewChatOnlyStartsWithWhatItsAssistantOffers() throws {
        let workspace = WorkspaceModel()
        workspace.chat.restore(try providers(), at: nil)
        workspace.chat.permissionMode = .auto
        workspace.newChat.provider = "claude"; workspace.newChat.model = "claude-fable-5-2"; workspace.newChat.effort = "max"; workspace.newChat.planning = true
        XCTAssertEqual(workspace.newChatPlan.model, "claude-fable-5-2[1m]")
        XCTAssertEqual(workspace.newChatPlan.effort, "max")
        XCTAssertEqual(workspace.newChatPlan.permission, .plan)
        workspace.newChat.provider = "codex"
        XCTAssertEqual(workspace.newChatPlan.model, "gpt-5.6-sol")
        XCTAssertEqual(workspace.newChatPlan.effort, "")
        workspace.newChat.planning = false
        XCTAssertEqual(workspace.newChatPlan.permission, .edits)
    }
    func testTheFolderOfASingleChatIsNotAProject() throws {
        let folder = GalleryModel.Project(projectId: "f", name: "4e8a2a53-9a5c-4c39-8f1b-0c6a2b9f1d11"), project = GalleryModel.Project(projectId: "p", name: "Chapitre1")
        XCTAssertTrue(folder.isWorkFolder)
        XCTAssertFalse(project.isWorkFolder)
        let threads = [RemoteChatModel.Thread(id: "a", title: "Seul", provider: "claude", model: nil, projectId: "f", status: "idle"),
                       RemoteChatModel.Thread(id: "b", title: "Du projet", provider: "claude", model: nil, projectId: "p", status: "idle")]
        let groups = ConversationProjectGroup.groups(threads: threads, projects: [folder, project], query: "")
        XCTAssertEqual(groups.map(\.id), ["p", ""])
        let feed = HomeFeed.make(threads: threads, conversations: threads, reviews: [], answered: [], preferences: ChatPreferences(defaults: try XCTUnwrap(UserDefaults(suiteName: "folder-tests"))), project: "", folders: ["f"])
        XCTAssertEqual(feed.recent.map(\.id), ["a"])
        let workspace = WorkspaceModel()
        workspace.gallery.projects = [folder, project]
        XCTAssertNil(workspace.project(named: "f"))
        XCTAssertEqual(workspace.gallery.namedProjects.map(\.id), ["p"])
    }
    func testAnHourIsWrittenAsInASentence() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Toronto"))
        let now = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 28, hour: 22)))
        let evening = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 28, hour: 21, minute: 4)))
        XCTAssertEqual(AtelierText.at(evening, now: now, calendar: calendar), "à 21\u{a0}h\u{a0}04")
        XCTAssertEqual(AtelierText.at(evening.addingTimeInterval(-86_400), now: now, calendar: calendar), "hier à 21\u{a0}h\u{a0}04")
    }
}

/// Answers by host and by route, and keeps what was sent.
private final class AssistantProtocol: URLProtocol, @unchecked Sendable {
    final class State: @unchecked Sendable {
        private let lock = NSLock()
        private var answers: [String: (Int, String)] = [:]
        private var bodies: [String: Data] = [:]
        func answer(_ host: String, _ route: String, status: Int = 200, _ body: String) { lock.withLock { answers[host + route] = (status, body) } }
        func read(_ key: String, _ body: Data?) -> (Int, String) {
            lock.withLock {
                if let body { bodies[key] = body }
                return answers[key] ?? (404, "{}")
            }
        }
        func body(_ host: String, _ route: String) -> [String: Any]? {
            lock.withLock { bodies[host + route] }.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        }
    }
    static let state = State()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url, let host = url.host?.split(separator: ".").first.map(String.init) else { return }
        let (status, text) = Self.state.read(host + url.lastPathComponent, Self.sent(request))
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(text.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
    private static func sent(_ request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open(); defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 4096)
        while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data.append(contentsOf: buffer[0..<count]) }
        return data
    }
}
