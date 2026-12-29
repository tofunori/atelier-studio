import XCTest
@testable import AtelierUI

@MainActor final class HomeTests: XCTestCase {
    private func preferences() -> ChatPreferences {
        let name = "home-tests-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: name)!
        addTeardownBlock { defaults.removePersistentDomain(forName: name) }
        return ChatPreferences(defaults: defaults, now: Date(timeIntervalSince1970: 1_000))
    }
    private func threads(_ json: String) throws -> [RemoteChatModel.Thread] {
        try JSONDecoder().decode([RemoteChatModel.Thread].self, from: Data(json.utf8))
    }
    private func request(_ event: [String: Any]) throws -> ChatRequest { try XCTUnwrap(ChatRequest(event: event.merging(["kind": "interaction"]) { $1 })) }

    // MARK: What waits, what runs, what is recent

    func testFeedPutsQuestionsBeforeReviewsAndKeepsRunningChatsOutOfRecents() throws {
        let all = try threads(#"""
        [{"id":"a","title":"Demande","provider":"claude","projectId":"p","status":"running","attention":{"requests":[{"requestId":"r","interactionType":"approval","title":"Exécution de commande","at":5000}]}},
         {"id":"b","title":"Travaille","provider":"codex","projectId":"p","status":"running"},
         {"id":"c","title":"Ancien","provider":"claude","projectId":"q","status":"idle","attention":{"requests":[],"repliedAt":2000000}},
         {"id":"d","title":"Récent","provider":"claude","status":"idle","attention":{"requests":[],"repliedAt":3000000}},
         {"id":"e","title":"Spécialiste","provider":"claude","status":"idle","parentId":"c"}]
        """#)
        let review = DocumentReviewNotice(fileId: "f", projectId: "p", name: "chapitre1.docx", count: 4, agent: nil, at: 1)
        let kept = preferences()
        let feed = HomeFeed.make(threads: all, conversations: all, reviews: [review], answered: [], preferences: kept)
        XCTAssertEqual(feed.waiting.map(\.id), ["request:r", "review:f"])
        XCTAssertEqual(feed.working.map(\.id), ["b"])
        XCTAssertEqual(feed.recent.map(\.id), ["d", "c", "a"])
        XCTAssertEqual(review.words, "4 modifications à relire")
        // Answered here: the request leaves at once, the chat runs again.
        let answered = HomeFeed.make(threads: all, conversations: all, reviews: [], answered: ["r"], preferences: kept)
        XCTAssertTrue(answered.waiting.isEmpty)
        XCTAssertEqual(answered.working.map(\.id), ["a", "b"])
        // One project, then a hidden one.
        XCTAssertEqual(HomeFeed.make(threads: all, conversations: all, reviews: [], answered: ["r"], preferences: kept, project: "q").recent.map(\.id), ["c"])
        XCTAssertEqual(HomeFeed.make(threads: all, conversations: all, reviews: [], answered: ["r"], preferences: kept, hidden: ["q"]).recent.map(\.id), ["d"])
    }
    func testUnreadPinnedAndArchivedChats() throws {
        let chat = try XCTUnwrap(threads(#"[{"id":"a","title":"A","provider":"claude","status":"idle","attention":{"requests":[],"repliedAt":2000000}}]"#).first)
        let kept = preferences()
        XCTAssertTrue(kept.isUnread(chat))
        kept.markRead("a", at: Date(timeIntervalSince1970: 2_000))
        XCTAssertFalse(kept.isUnread(chat))
        kept.markUnread(chat)
        XCTAssertTrue(kept.isUnread(chat))
        kept.setPinned("a", true)
        kept.archive("a", at: Date(timeIntervalSince1970: 2_000))
        XCTAssertTrue(kept.isArchived(chat)); XCTAssertTrue(kept.settings.pinned.isEmpty)
        // A new answer brings it back.
        let later = try XCTUnwrap(threads(#"[{"id":"a","title":"A","provider":"claude","status":"idle","attention":{"requests":[],"repliedAt":2100000}}]"#).first)
        XCTAssertFalse(kept.isArchived(later))
    }

    // MARK: Requests

    func testApprovalOffersOnceSessionAndRefusal() throws {
        let asked = try request(["requestId": "r", "interactionType": "approval", "title": "Exécution de commande", "detail": "ls"])
        XCTAssertEqual(asked.accept?.response["allow"] as? Bool, true)
        XCTAssertEqual(asked.accept?.response["scope"] as? String, "once")
        XCTAssertEqual(asked.refuse?.response["allow"] as? Bool, false)
        XCTAssertEqual(asked.block, "ls")
        XCTAssertTrue(asked.sentence(by: "Claude").contains("commande"))
    }
    func testDynamicChoicesAnswerWithTheirIdentifier() throws {
        let asked = try request(["requestId": "r", "interactionType": "approval", "title": "Plan", "choices": [
            ["optionId": "yes", "label": "Autoriser", "kind": "allow_once"], ["optionId": "no", "label": "Refuser", "kind": "reject_once"]
        ]])
        XCTAssertEqual(asked.accept?.response["optionId"] as? String, "yes")
        XCTAssertEqual(asked.refuse?.response["optionId"] as? String, "no")
    }
    func testQuestionFieldsAndMCPAnswers() throws {
        let asked = try request(["requestId": "r", "interactionType": "user_input", "title": "Question",
                                 "fields": [["id": "q", "question": "Combien ?", "options": [["label": "Un (recommandé)"], ["label": "Deux", "value": "2"]]]]])
        let option = try XCTUnwrap(asked.fields.first?.options)
        XCTAssertTrue(option[0].recommended); XCTAssertEqual(option[0].words, "Un"); XCTAssertEqual(option[1].answer, "2")
        XCTAssertEqual((asked.answered(["q": ["2"]])["answers"] as? [String: String])?["q"], "2")
        let tool = try request(["requestId": "m", "interactionType": "mcp_elicitation", "title": "Accord"])
        let reply = tool.answered([:])
        XCTAssertEqual(reply["action"] as? String, "accept"); XCTAssertNil(reply["content"])
    }

    // MARK: Where the app is

    func testAScreenAlreadyOpenIsReturnedToNeverStackedTwice() {
        var path = WorkspacePath(tab: .home, routes: []).opening(.chat).opening(.document).opening(.chat)
        XCTAssertEqual(path.routes, [.chat])
        path = WorkspacePath(tab: .files, routes: [.folder("figures"), .document]).showing(.gallery)
        XCTAssertEqual(path, WorkspacePath(tab: .files, routes: [.folder("figures")]))
        XCTAssertEqual(path.surface, .gallery)
        XCTAssertEqual(path.showing(.home), WorkspacePath(tab: .home, routes: []))
    }
    func testSurfaceAndPathStayTogether() {
        let workspace = WorkspaceModel()
        workspace.path = WorkspacePath(tab: .home, routes: [])
        XCTAssertEqual(workspace.surface, .home)
        workspace.surface = .calculations
        XCTAssertEqual(workspace.path.routes, [.calculations])
        workspace.path.routes = []
        XCTAssertEqual(workspace.surface, .home)
        workspace.select(.articles)
        XCTAssertEqual(workspace.surface, .articles)
    }
    func testRunningChatStaysOpenableAfterRename() throws {
        let workspace = WorkspaceModel()
        workspace.chat.isPreview = true
        workspace.chat.threads = try threads(#"[{"id":"a","title":"Avant","provider":"claude","status":"idle"}]"#)
        workspace.rename(workspace.chat.threads[0], to: "  Après ")
        XCTAssertEqual(workspace.chat.threads[0].title, "Après")
        workspace.move(workspace.chat.threads[0], to: "p")
        XCTAssertEqual(workspace.chat.threads[0].projectId, "p")
        workspace.rename(workspace.chat.threads[0], to: "   ")
        XCTAssertEqual(workspace.chat.threads[0].title, "Après")
    }

    // MARK: Words

    func testToolsReadAsGestures() {
        XCTAssertEqual(ToolWords(name: "Read", detail: "/Users/t/Chapitre1/fig3.py").present, "Lit fig3.py")
        XCTAssertEqual(ToolWords(name: "Read", input: #"{"file_path":"/Users/t/a/article.tex"}"#).past, "Lu article.tex")
        XCTAssertEqual(ToolWords(name: "Grep", input: #"{"pattern":"albedo"}"#).past, "Cherché « albedo »")
        XCTAssertEqual(ToolWords(name: "Bash", input: #"{"command":"python a.py --sans 2021"}"#).past, "python a.py --sans 2021")
        XCTAssertEqual(ToolWords(name: "Bash", title: "Trace la figure").present, "Trace la figure")
        XCTAssertEqual(ToolWords(name: "mcp__atelier__open_file", input: #"{"path":"x/b.pdf"}"#).kind, .read)
        XCTAssertEqual(ToolWords(name: "apply_patch", detail: "*** Begin Patch\n*** Update File: src/a.rs\n").past, "Modifié a.rs")
        XCTAssertEqual(ToolWords(name: "quelque_chose").present, "Quelque chose")
    }
    func testProjectsKeepDistinctLetters() {
        XCTAssertEqual(ProjectSymbols.make(["Chapitre1", "GEO1063"]), ["Chapitre1": "Ch", "GEO1063": "Ge"])
        let twins = ProjectSymbols.make(["Chapitre1", "Chapitre2", "Chimie"])
        XCTAssertEqual(Set(twins.values).count, 3)
        XCTAssertEqual(ProjectSymbols.make(["2026", "2025"]), ["2025": "25", "2026": "26"])
    }
    func testHoursAndDurationsReadTheSameEverywhere() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Toronto"))
        let now = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 28, hour: 9, minute: 5)))
        func moment(_ days: Int, _ hour: Int = 8) throws -> String {
            let date = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 28 - days, hour: hour, minute: 7)))
            return AtelierText.moment(date, now: now, calendar: calendar)
        }
        XCTAssertEqual(try moment(0), "8:07"); XCTAssertEqual(try moment(1), "hier")
        XCTAssertTrue(try moment(20).hasPrefix("8"))
        XCTAssertEqual(AtelierText.duration(7), "7 s"); XCTAssertEqual(AtelierText.duration(125), "2 min 5 s")
        XCTAssertEqual(AtelierText.duration(1080), "18 min"); XCTAssertEqual(AtelierText.duration(3900), "1 h 05")
        XCTAssertEqual(AtelierText.homePaths("cat /Users/nom/x.py"), "cat ~/x.py")
    }
    func testTimeLeftComesFromTheWorkDone() throws {
        let run = try JSONDecoder().decode(CalculationRun.self, from: Data(#"{"id":"c","label":"Modèle","host":"narval","state":"running","startedAt":1000,"progress":{"current":3,"total":4,"unit":"chaînes"}}"#.utf8))
        XCTAssertEqual(try XCTUnwrap(run.remaining(now: Date(timeIntervalSince1970: 4_240))), 1_080, accuracy: 0.5)
        XCTAssertEqual(run.homeLine(now: Date(timeIntervalSince1970: 4_240)), "Narval, reste 18 min")
        XCTAssertNil(run.remaining(now: Date(timeIntervalSince1970: 1_002)))
    }
    /// An iPhone signed out of Tailscale said « Ton Mac dort » in front of an awake Mac.
    func testTailscaleOffIsToldApartFromAMacThatDoesNotAnswer() {
        func at(_ name: String, _ a: UInt32, _ b: UInt32) -> Tailnet.Interface { .init(name: name, address: a << 24 | b << 16 | 5) }
        let wifi = at("en0", 192, 168), tunnel = at("utun4", 100, 72), carrier = at("pdp_ip0", 100, 80), otherTunnel = at("utun2", 10, 8)
        let mac = "mac.exemple.ts.net"
        XCTAssertTrue(Tailnet.isOff(for: mac, interfaces: [wifi, carrier, otherTunnel]))
        XCTAssertFalse(Tailnet.isOff(for: mac, interfaces: [wifi, tunnel]))
        XCTAssertTrue(Tailnet.isOff(for: "100.72.0.5", interfaces: [wifi]))
        XCTAssertFalse(Tailnet.isOff(for: "192.168.0.5", interfaces: [wifi]), "Un Mac joint sans Tailscale")
        XCTAssertFalse(Tailnet.isOff(for: "100.128.0.5", interfaces: [wifi]), "Hors de la plage de Tailscale")
        XCTAssertFalse(Tailnet.isOff(for: nil, interfaces: [wifi]))
        XCTAssertFalse(Tailnet.isOff(for: mac, interfaces: nil), "Dans le doute, l’app n’accuse pas Tailscale")
        XCTAssertTrue(Tailnet.interfaces()?.contains { $0.address == 127 << 24 | 1 } == true)
    }
    func testDiffShowsWhatChangedAndItsCounts() {
        let lines = DiffBlock.lines(before: "a\nb\nc\n", after: "a\nB\nc\nd\n")
        let counts = DiffBlock.counts(lines)
        XCTAssertEqual(counts.added, 2); XCTAssertEqual(counts.removed, 1)
    }
}
