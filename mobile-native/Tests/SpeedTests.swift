import SwiftUI
import WebKit
import XCTest
@testable import AtelierUI

/// What was made faster must say and show the same thing as before.
@MainActor final class SpeedTests: XCTestCase {
    private func thread(_ id: String, updated: String? = nil, replied: Double? = nil) -> RemoteChatModel.Thread {
        var made = RemoteChatModel.Thread(id: id, title: id, provider: "codex", model: nil, projectId: nil, status: "idle")
        made.updatedAt = updated
        if let replied { made.attention = ChatAttention(repliedAt: replied) }
        return made
    }
    private func until(_ seconds: Double = 5, _ what: String = "", _ done: () -> Bool) async throws {
        let end = Date.now.addingTimeInterval(seconds)
        while !done() {
            guard Date.now < end else { XCTFail("attendu : " + what); return }
            try await Task.sleep(for: .milliseconds(20))
        }
    }
    private func scratch() -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { _ = try? FileManager.default.removeItem(at: folder) }
        return folder
    }

    // MARK: Dates and lists

    func testDatesReadDirectlyAreThoseOfFoundation() throws {
        let precise = ISO8601DateFormatter(), whole = ISO8601DateFormatter()
        precise.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        for text in ["2026-12-29T14:17:05.123Z", "2024-02-29T23:59:59.999Z", "2000-03-01T00:00:00.000Z", "1970-01-01T00:00:00.001Z", "2027-01-01T00:00:00.500Z"] {
            let read = try XCTUnwrap(MacDate.plain(text), text), expected = try XCTUnwrap(precise.date(from: text), text)
            XCTAssertEqual(read.timeIntervalSince1970, expected.timeIntervalSince1970, accuracy: 0.0005, text)
        }
        for text in ["2026-12-29T14:17:05Z", "2100-02-28T12:00:00Z", "1999-12-31T23:59:59Z"] {
            XCTAssertEqual(MacDate.plain(text), whole.date(from: text), text)
        }
        // Another form still goes through Foundation, and what is no date is none.
        XCTAssertNil(MacDate.plain("2026-12-29T14:17:05-05:00"))
        XCTAssertEqual(MacDate.parse("2026-12-29T14:17:05-05:00"), try? Date.ISO8601FormatStyle().parse("2026-12-29T14:17:05-05:00"))
        for text in ["", "hier", "2026-13-01T00:00:00Z", "2025-02-29T00:00:00Z", "2026-12-29T24:00:00Z", "2026-12-29T14:17:05.Z", "2026-12-29 14:17:05Z"] {
            XCTAssertNil(MacDate.plain(text), text)
        }
    }
    func testChatsKeepTheOrderOfTheirLastActivity() {
        let all = [thread("a", updated: "2026-12-29T10:00:00.000Z"), thread("b"), thread("c", updated: "2026-12-29T10:00:00.000Z"),
                   thread("d", updated: "2026-12-01T10:00:00.000Z", replied: 1_798_600_000_000), thread("e", updated: "2026-12-29T11:00:00.000Z")]
        let reference = all.sorted { ($0.lastActivity ?? .distantPast, $0.id) > ($1.lastActivity ?? .distantPast, $1.id) }
        XCTAssertEqual(all.newestFirst().map(\.id), reference.map(\.id))
        XCTAssertEqual(all.newestFirst().last?.id, "b")
    }
    func testBlankTextIsToldFromItsFirstLetter() {
        for text in ["", " ", "\n\t \u{00A0}\u{2003}", "a", " a", "\n\n.", "\u{200D}", "é"] {
            XCTAssertEqual(text.isBlank, text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.debugDescription)
        }
    }

    // MARK: An answer being written

    private func piece(_ text: String, _ kind: String = "delta", turn: String = "t") -> [String: Any] {
        ["kind": kind, "text": text, "meta": ["turnId": turn]]
    }
    func testWordsReceivedTogetherAreLaidDownTogether() async throws {
        let chat = RemoteChatModel()
        chat.receive(piece("La "))
        XCTAssertEqual(chat.rows.map(\.text), ["La "], "le premier mot se voit tout de suite")
        chat.receive(piece("pente ")); chat.receive(piece("baisse."))
        XCTAssertEqual(chat.rows.map(\.text), ["La "])
        try await until(2, "la suite arrive seule") { chat.rows.first?.text == "La pente baisse." }
        // The end of the answer never comes before its last words.
        chat.receive(piece(" Fin.")); chat.receive(["kind": "done", "meta": ["turnId": "t"]])
        XCTAssertEqual(chat.rows.map(\.text), ["La pente baisse. Fin."])
        XCTAssertFalse(chat.running); XCTAssertFalse(chat.rows.contains(where: \.isStreaming))
    }
    func testAnyStreamGivesTheSameRowsAsOnePieceAtATime() {
        var seed: UInt64 = 42
        func pick(_ count: Int) -> Int { seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407; return Int(seed >> 33) % count }
        for _ in 0..<60 {
            let gathered = RemoteChatModel(), direct = RemoteChatModel()
            for step in 0..<50 {
                let turn = "t\(pick(2))", event: [String: Any]
                switch pick(12) {
                case 0..<6: event = piece("mot\(step) ", turn: turn)
                case 6: event = piece("pensée\(step) ", "thinking_delta", turn: turn)
                case 7: event = piece(pick(3) == 0 ? "" : "tout\(step)", "stream_set", turn: turn)
                case 8: event = ["kind": "tool_update", "name": "Read", "status": "running", "text": "Lecture", "meta": ["turnId": turn, "itemId": "outil\(pick(3))"]]
                case 9: event = ["kind": "text", "text": "Réponse \(step)", "meta": ["turnId": turn, "eventId": "e\(step)"]]
                case 10: event = ["kind": "user", "text": "Question \(step)", "meta": ["turnId": turn, "eventId": "u\(step)"]]
                default: event = pick(4) == 0 ? ["kind": "done", "meta": ["turnId": turn]] : ["kind": "heartbeat"]
                }
                gathered.receive(event); direct.apply(event)
                if pick(7) == 0 { gathered.layDown() }
            }
            gathered.layDown()
            func said(_ chat: RemoteChatModel) -> [String] { chat.rows.map { "\($0.kind)|\($0.turn)|\($0.isStreaming)|\($0.toolStatus)|\($0.text)" } }
            XCTAssertEqual(said(gathered), said(direct))
            XCTAssertEqual(gathered.running, direct.running); XCTAssertEqual(gathered.runningTurns, direct.runningTurns)
        }
    }
    func testLeavingAChatKeepsTheWordsJustReceived() {
        let workspace = WorkspaceModel(), chat = workspace.chat, open = thread("ouvert")
        chat.select(open, workspace: workspace)
        for word in ["Un ", "deux ", "trois"] { chat.receive(piece(word)) }
        chat.showConversations(workspace: workspace)
        chat.select(thread("autre"), workspace: workspace)
        XCTAssertTrue(chat.rows.isEmpty, "rien ne passe d’un chat à l’autre")
        chat.select(open, workspace: workspace)
        XCTAssertEqual(chat.rows.map(\.text), ["Un deux trois"])
    }

    // MARK: Pages ready in advance

    private func pages(in view: UIView) -> [QuotingWebView] {
        ((view as? QuotingWebView).map { [$0] } ?? []) + view.subviews.flatMap { pages(in: $0) }
    }
    func testAPageReadyInAdvanceDrawsTheMessageItIsGiven() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let shared = MessagePages.shared
        shared.prepare(1)
        defer { shared.stop() }
        // The first page of the whole run also starts WebKit, which is slow on the simulator.
        try await until(90, "une page prête") { shared.waiting.first?.relay.ready == true }
        let ready = try XCTUnwrap(shared.waiting.first?.view)
        let host = UIHostingController(rootView: RichChatText(text: "Un **premier** point.\n\nUn deuxième.\n\nUn troisième.", onQuote: { _ in }).frame(width: 320))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host; window.isHidden = false
        defer { window.isHidden = true }
        try await until(10, "la page est reprise") { self.pages(in: host.view).contains { $0 === ready } }
        XCTAssertFalse(shared.waiting.contains { $0.view === ready }, "une page ne sert qu’un message")
        // Three paragraphs are taller than the line that holds their place.
        try await until(60, "le message est mesuré") { ready.bounds.height > 70 }
        let text = try await ready.evaluateJavaScript("document.getElementById('content').textContent") as? String
        XCTAssertEqual(text?.filter { !$0.isWhitespace }, "Unpremierpoint.Undeuxième.Untroisième.")
        try await until(30, "une autre page se prépare") { !shared.waiting.isEmpty }
    }
    func testNothingIsPreparedUnlessTheAppAsks() {
        let pages = MessagePages()
        XCTAssertEqual(pages.wanted, 0); XCTAssertTrue(pages.waiting.isEmpty)
        pages.prepare(2); pages.stop()
        XCTAssertEqual(pages.wanted, 0); XCTAssertTrue(pages.waiting.isEmpty)
    }

    /// A document opens while the pages of the chat get ready beside it, as when the app starts.
    func testADocumentOpensEachTimeBesideThePagesOfTheChat() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let text = String(decoding: ExampleWorkspace.word(now: .now), as: UTF8.self), shared = MessagePages.shared
        defer { shared.stop() }
        for round in 1...6 {
            shared.stop(); shared.prepare()
            let page = DocumentPage(), window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: DocumentStage(page: page) { EmptyView() })
            window.isHidden = false
            defer { window.isHidden = true }
            page.content = .init(document: UUID(), format: .word, text: text, name: "chapitre1.docx")
            // Only the first page of a simulator may be long: it starts WebKit.
            try await until(round == 1 ? 90 : 30, "le document \(round) s’ouvre") { page.shown }
            XCTAssertNil(page.failure)
            XCTAssertEqual(page.outline.last?.title, "Discussion")
            XCTAssertFalse(page.changes.isEmpty)
        }
    }

    // MARK: Heights and pictures

    func testAChatOpensAgainWithTheHeightsItHad() async throws {
        let heights = ChatHeights()
        heights.keep(Dictionary(uniqueKeysWithValues: (0..<12).map { ("m\($0)", CGFloat(300 + $0)) }), of: "chat", width: 390)
        XCTAssertTrue(heights.rows(of: "chat", width: 700).isEmpty, "une autre largeur, d’autres hauteurs")
        XCTAssertTrue(heights.rows(of: "autre", width: 390).isEmpty)
        let list = NativeChatList(items: (0..<12).map { ChatTimelineItem(rows: [.init(id: "m\($0)", kind: "text", text: "Message \($0)", turn: "t")]) },
                                  renderRevision: "1", threadID: "chat", followsTail: false, animateReturn: false, returnRequest: UUID(), bookmark: nil,
                                  row: { AnyView(Text($0.rows[0].text)) }, footer: AnyView(EmptyView()),
                                  onUserScroll: {}, onBottomChanged: { _ in }, onRest: { _, _, _, _, _ in }, heights: heights)
        let table = UITableView(frame: CGRect(x: 0, y: 0, width: 390, height: 600)), coordinator = NativeChatList.Coordinator(parent: list)
        coordinator.attach(table); coordinator.update(list)
        try await Task.sleep(for: .milliseconds(100))
        // One further down has not been drawn yet: its height is the one it had.
        XCTAssertEqual(coordinator.tableView(table, heightForRowAt: IndexPath(row: 11, section: 0)), 311)
        coordinator.keepHeights()
        XCTAssertEqual(heights.rows(of: "chat", width: 390)["m11"], 311)
        for index in 0..<6 { heights.keep(["x": 1], of: "suivant\(index)", width: 390) }
        XCTAssertTrue(heights.rows(of: "chat", width: 390).isEmpty, "seuls les derniers chats sont gardés")
    }
    func testAPictureIsKnownByItsContentAndNotByItsNameAlone() throws {
        let drawn = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 30)).image { $0.fill(CGRect(x: 0, y: 0, width: 40, height: 30)) }
        var file = GalleryArtifact(name: "carte.png", data: try XCTUnwrap(drawn.pngData()))
        let first = try XCTUnwrap(file.contentKey), pictures = DecodedPictures()
        pictures.keep(drawn, for: first)
        XCTAssertTrue(pictures.picture(first) === drawn)
        XCTAssertNil(pictures.picture(nil))
        file.data?.append(1)
        XCTAssertNotEqual(file.contentKey, first); XCTAssertNil(pictures.picture(file.contentKey))
        file.data = nil
        XCTAssertNil(file.contentKey)
    }

    // MARK: What the phone keeps

    func testAnAttachmentAlreadyNamedIsStillWrittenWhenItsFileIsGone() async throws {
        let folder = scratch(), store = ChatResumeStore(directory: folder)
        var file = GalleryArtifact(name: "photo.png", data: Data("neige".utf8))
        func blobs() throws -> [URL] { try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).filter { $0.pathExtension == "bin" } }
        try await store.save(ChatResumeSnapshot(selected: nil, pendingAttachments: [file]))
        let written = try blobs(), first = try XCTUnwrap(written.first)
        try FileManager.default.removeItem(at: first)
        try await store.save(ChatResumeSnapshot(selected: nil, pendingAttachments: [file]))
        XCTAssertEqual(try blobs().map(\.lastPathComponent), [first.lastPathComponent])
        // The same file, edited: another content, another name.
        file.data = Data("glace".utf8)
        try await store.save(ChatResumeSnapshot(selected: nil, pendingAttachments: [file]))
        XCTAssertNotEqual(try blobs().map(\.lastPathComponent), [first.lastPathComponent])
        let read = try await store.load()
        XCTAssertEqual(read?.pendingAttachments?.first?.data, Data("glace".utf8))
    }
    func testTheHomeListComesBackFromItsCopy() throws {
        let file = scratch().appendingPathComponent("home.json")
        let workspace = WorkspaceModel(); workspace.gallery = gateway()
        workspace.chat.threads = [thread("a", updated: "2026-12-29T10:00:00.000Z"), thread("b")]
        workspace.home.save(workspace, to: file)
        HomeModel.written()
        let next = WorkspaceModel(); next.gallery = gateway()
        next.home.restore(into: next, from: file)
        XCTAssertEqual(next.chat.threads.map(\.id), ["a", "b"])
    }
    func testTheLibraryReadBesideTheScreenNeverReplacesWhatCameAfter() async throws {
        let folder = scratch()
        func article(_ key: String) -> LibraryArticle {
            LibraryArticle(key: key, title: key, creators: "Roy", year: "2020", publication: "Revue", hasPdf: true, pdfKey: nil, pdfFile: nil)
        }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try JSONEncoder().encode([article("gardé")]).write(to: folder.appendingPathComponent("articles.json"))
        let library = LibraryModel(folder: folder, later: true)
        XCTAssertTrue(library.opening); XCTAssertTrue(library.articles.isEmpty)
        await library.opened()
        XCTAssertFalse(library.opening); XCTAssertEqual(library.articles.map(\.key), ["gardé"])
        let quick = LibraryModel(folder: folder, later: true)
        quick.articles = [article("reçu")]
        await quick.opened()
        XCTAssertEqual(quick.articles.map(\.key), ["reçu"])
        XCTAssertEqual(LibraryModel(folder: folder).articles.map(\.key), ["gardé"], "un dossier donné se lit tout de suite")
    }

    // MARK: The list of chats, asked of the Mac

    private func gateway() -> GalleryModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SpeedProtocol.self]
        return GalleryModel(address: URL(string: "https://speed.invalid")!, token: "test", session: URLSession(configuration: configuration))
    }
    private func list(_ ids: String...) -> String {
        #"{"threads":["# + ids.map { #"{"id":"\#($0)","title":"T","provider":"codex","status":"idle"}"# }.joined(separator: ",") + "]}"
    }
    func testTheListIsAskedOnceForEveryoneAndNotSentAgain() async throws {
        SpeedProtocol.state.reset([.init(body: list("a"), etag: "\"1\""), .init(status: 304, body: ""), .init(body: list("b"), etag: "\"2\"")])
        let chat = RemoteChatModel(), mac = gateway()
        let readers = (0..<3).map { _ in Task { try await chat.refreshThreads(using: mac) } }
        for reader in readers { try await reader.value }
        XCTAssertEqual(SpeedProtocol.state.asked, [nil], "trois demandes en même temps, une seule lecture")
        XCTAssertEqual(chat.threads.map(\.id), ["a"])
        try await chat.refreshThreads(using: mac)
        XCTAssertEqual(chat.threads.map(\.id), ["a"], "rien de neuf : la liste reste")
        try await chat.refreshThreads(using: mac)
        XCTAssertEqual(chat.threads.map(\.id), ["b"])
        XCTAssertEqual(SpeedProtocol.state.asked, [nil, "\"1\"", "\"1\""])
    }
    func testAnOlderMacIsAskedForTheWholeListEachTime() async throws {
        SpeedProtocol.state.reset([.init(body: list("a")), .init(body: list("a", "b"))])
        let chat = RemoteChatModel(), mac = gateway()
        try await chat.refreshThreads(using: mac); try await chat.refreshThreads(using: mac)
        XCTAssertEqual(chat.threads.map(\.id), ["a", "b"])
        XCTAssertEqual(SpeedProtocol.state.asked, [nil, nil])
    }
}

/// Answers the list of chats, and keeps the mark each request came with.
private final class SpeedProtocol: URLProtocol, @unchecked Sendable {
    struct Answer: Sendable { var status = 200; var body = "{}"; var etag: String? = nil }
    final class State: @unchecked Sendable {
        private let lock = NSLock()
        private var answers: [Answer] = []
        private var marks: [String?] = []
        func reset(_ answers: [Answer]) { lock.withLock { self.answers = answers; marks = [] } }
        func answer(_ mark: String?) -> Answer? {
            lock.withLock {
                marks.append(mark)
                return answers.isEmpty ? nil : answers.removeFirst()
            }
        }
        var asked: [String?] { lock.withLock { marks } }
    }
    static let state = State()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url, let answer = Self.state.answer(request.value(forHTTPHeaderField: "If-None-Match")) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL)); return
        }
        var headers = ["Content-Type": "application/json"]
        if let etag = answer.etag { headers["ETag"] = etag }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: answer.status, httpVersion: nil, headerFields: headers)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
