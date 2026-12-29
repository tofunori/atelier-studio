import XCTest
@testable import AtelierUI

/// The library as it is kept in Zotero: its collections, what a list is
/// narrowed to, and what one marks or files from here.
final class LibraryTests: XCTestCase {
    private func article(_ key: String, in collections: [Int] = [], year: String = "2020", creators: String = "Roy", title: String? = nil, _ change: (inout LibraryArticle) -> Void = { _ in }) -> LibraryArticle {
        var made = LibraryArticle(key: key, title: title ?? key, creators: creators, year: year, publication: "Revue", hasPdf: true, pdfKey: nil, pdfFile: nil)
        made.collections = collections; made.library = 1
        change(&made)
        return made
    }
    private func collection(_ id: Int, _ name: String, in parent: Int? = nil, library: Int = 1, followed: Bool? = nil) -> LibraryCollection {
        LibraryCollection(id: id, name: name, parent: parent, key: "C\(id)", library: library, followed: followed)
    }
    private let roots = [LibraryRoot(id: 1, name: "Ma bibliothèque", group: false), LibraryRoot(id: 2, name: "Labo", group: true)]

    // MARK: The tree

    func testACollectionCountsWhatIsUnderItOnceEach() throws {
        let tree = LibraryTree(articles: [article("a", in: [1, 11]), article("b", in: [11]) { $0.read = true }, article("c", in: [12]), article("d")],
                               collections: [collection(12, "10. Fin", in: 1), collection(11, "2. Début", in: 1), collection(1, "Neige"), collection(3, "albédo")], libraries: roots)
        XCTAssertEqual(tree.collections.map(\.name), ["albédo", "Neige"])
        let snow = try XCTUnwrap(tree.folder(.collection(1)))
        XCTAssertEqual(snow.children.map(\.name), ["2. Début", "10. Fin"])
        XCTAssertEqual(snow.keys, ["a", "b", "c"]); XCTAssertEqual(snow.count, 3); XCTAssertEqual(snow.tally, "3")
        XCTAssertEqual(tree.parent(of: .collection(11))?.name, "Neige")
        XCTAssertEqual(tree.above(.collection(11)), [.collection(1)])
        XCTAssertNil(tree.folder(.collection(99)))
        XCTAssertEqual(LibraryTree.named(SearchModel.fold("DÉBUT").split(separator: " ").map(String.init), in: tree.collections).map(\.name), ["2. Début"])
    }
    func testAPlanSaysHowFarOneIsAndItsStepsToo() {
        let tree = LibraryTree(articles: [article("a", in: [41]) { $0.read = true }, article("b", in: [41]), article("c", in: [4])],
                               collections: [collection(4, "Plan", followed: true), collection(41, "Bases", in: 4)], libraries: roots)
        XCTAssertEqual(tree.folder(.collection(4))?.tally, "1 sur 3")
        XCTAssertEqual(tree.folder(.collection(41))?.tally, "1 sur 2")
    }
    func testAGroupKeepsItsCollectionsApart() {
        let shared = article("g", in: [5]) { $0.library = 2 }, mine = article("a", in: [1])
        let tree = LibraryTree(articles: [shared, mine], collections: [collection(1, "Neige"), collection(5, "Séminaire", library: 2)], libraries: roots)
        XCTAssertEqual(tree.collections.map(\.name), ["Neige"])
        XCTAssertEqual(tree.groups.map(\.name), ["Labo"])
        XCTAssertEqual(tree.folder(.group(2))?.count, 1)
        XCTAssertEqual(tree.folders(for: shared).map(\.name), ["Séminaire"])
        XCTAssertEqual(tree.folders(for: mine).map(\.name), ["Neige"])
    }
    func testADamagedLibraryStillShowsItsCollections() {
        // Each says the other holds it, and one names a parent that is gone.
        let tree = LibraryTree(articles: [article("a", in: [1])], collections: [collection(1, "A", in: 2), collection(2, "B", in: 1), collection(3, "C", in: 77)], libraries: [])
        XCTAssertEqual(Set([1, 2, 3].compactMap { tree.folder(.collection($0))?.name }), ["A", "B", "C"])
        XCTAssertEqual(tree.collections.count, 2)
    }

    // MARK: What a list shows

    func testChoicesAddUpAndOnlyOneIsAboutThePDF() {
        var filter = LibraryFilter()
        filter.toggle(LibraryFilter.Kind.unread); filter.toggle(LibraryFilter.Kind.pdf); filter.toggle(LibraryFilter.Kind.noPDF)
        XCTAssertEqual(filter.kinds, [.unread, .noPDF])
        filter.toggle("neige"); filter.toggle("suie"); XCTAssertEqual(filter.count, 4)
        filter.toggle("suie"); XCTAssertEqual(filter.tags, ["neige"])
        let without = LibraryArticle(key: "a", title: "a", creators: "", year: "", publication: "", hasPdf: false, pdfKey: nil, pdfFile: nil)
        XCTAssertFalse(filter.matches(without))
        var tagged = without; tagged.tags = ["glace", "neige"]
        XCTAssertTrue(filter.matches(tagged))
        tagged.read = true
        XCTAssertFalse(filter.matches(tagged))
    }
    @MainActor func testAListIsSortedAndSaysWhatItHolds() {
        let held = [article("a", year: "2001", creators: "Émond", title: "Zone") { $0.dateAdded = "2026-01-02"; $0.tags = ["neige"] },
                    article("b", year: "2020", creators: "", title: "Été") { $0.dateAdded = "2026-03-01"; $0.annots = 2; $0.tags = ["neige", "suie"] },
                    article("c", year: "2010", creators: "Fortin", title: "Albédo") { $0.dateAdded = "2026-02-01"; $0.read = true }]
        func keys(_ order: LibraryFilter.Order, _ reversed: Bool = false, _ filter: LibraryFilter = .init()) -> [String] {
            LibraryShelf.make(.all, held, filter, order, reversed).articles.map(\.key)
        }
        XCTAssertEqual(keys(.added), ["b", "c", "a"]); XCTAssertEqual(keys(.added, true), ["a", "c", "b"])
        XCTAssertEqual(keys(.year), ["b", "c", "a"])
        XCTAssertEqual(keys(.author), ["a", "c", "b"])
        XCTAssertEqual(keys(.title), ["c", "b", "a"])
        let unread = LibraryShelf.make(.all, held, LibraryFilter(kinds: [.unread], tags: ["glace"]), .added, false)
        XCTAssertTrue(unread.articles.isEmpty)
        // The counts are those of the place, so that a choice says what it would give.
        XCTAssertEqual(unread.total, 3); XCTAssertEqual(unread.counts[.unread], 2); XCTAssertEqual(unread.counts[.annotated], 1)
        XCTAssertEqual(unread.tags.map(\.name), ["glace"])
        XCTAssertEqual(LibraryShelf.make(.all, held, .init(), .added, false).tags.map(\.name), ["neige", "suie"])
        // What one is reading keeps the order one opened it.
        XCTAssertEqual(LibraryShelf.make(.reading, held, .init(), .added, false).articles.map(\.key), ["a", "b", "c"])
    }
    @MainActor func testEachPlaceHoldsItsArticles() {
        let workspace = WorkspaceModel()
        workspace.library = LibraryModel(folder: scratch(), defaults: defaults())
        workspace.library.articles = [article("a", in: [1]) { $0.fav = true }, article("b", in: [11]) { $0.annots = 1 }, article("c")]
        workspace.library.collections = [collection(1, "Neige"), collection(11, "MODIS", in: 1)]
        XCTAssertEqual(workspace.articles(in: .all).count, 3)
        XCTAssertEqual(workspace.articles(in: .favorites).map(\.key), ["a"])
        XCTAssertEqual(workspace.articles(in: .annotated).map(\.key), ["b"])
        XCTAssertEqual(workspace.articles(in: .collection(1)).map(\.key), ["a", "b"])
        XCTAssertTrue(workspace.articles(in: .collection(9)).isEmpty)
        XCTAssertEqual(workspace.name(of: .collection(11)), "MODIS")
        // The tree follows a change.
        workspace.library.articles[2].collections = [11]
        XCTAssertEqual(workspace.articles(in: .collection(1)).count, 3)
    }

    // MARK: With the Mac

    @MainActor func testTheListIsNotSentAgainWhenNothingChanged() async throws {
        let folder = scratch(), gallery = gallery()
        LibraryProtocol.state.reset(["GET zotero": [.init(body: list("a", more: #","fav":true"#), etag: "\"1\""), .init(status: 304, body: ""), .init(body: list("b"), etag: "\"2\"")]])
        let library = LibraryModel(folder: folder, defaults: defaults())
        XCTAssertFalse(library.keeps)
        await library.refresh(using: gallery)
        XCTAssertNil(library.error); XCTAssertTrue(library.keeps)
        XCTAssertEqual(library.article("a")?.fav, true)
        // The app opened again knows which list it has.
        let again = LibraryModel(folder: folder, defaults: defaults())
        XCTAssertEqual(again.articles.map(\.key), ["a"]); XCTAssertTrue(again.keeps)
        await again.refresh(using: gallery)
        XCTAssertNil(again.error); XCTAssertEqual(again.articles.map(\.key), ["a"])
        await again.refresh(using: gallery)
        XCTAssertEqual(again.articles.map(\.key), ["b"])
        XCTAssertEqual(LibraryProtocol.state.asked.map(\.etag), [nil, "\"1\"", "\"1\""])
    }
    @MainActor func testAStarIsShownAtOnceAndTakenBackWhenTheMacRefuses() async throws {
        let library = LibraryModel(folder: scratch(), defaults: defaults()), gallery = gallery()
        library.articles = [article("a")]
        LibraryProtocol.state.reset(["POST zotero/mark/a": [.init(), .init(status: 500, body: #"{"error":"Impossible"}"#)]])
        try await library.mark(library.articles[0], favorite: true, using: gallery)
        XCTAssertEqual(library.article("a")?.fav, true)
        XCTAssertEqual(LibraryProtocol.state.asked.last?.body["fav"] as? Bool, true)
        XCTAssertNil(LibraryProtocol.state.asked.last?.body["read"])
        do { try await library.mark(library.articles[0], read: true, using: gallery); XCTFail("Le refus doit se dire") }
        catch { XCTAssertEqual(error.localizedDescription, "Impossible") }
        XCTAssertNil(library.article("a")?.read); XCTAssertEqual(library.article("a")?.fav, true)
    }
    @MainActor func testFilingFollowsZotero() async throws {
        let defaults = defaults(), library = LibraryModel(folder: scratch(), defaults: defaults), gallery = gallery()
        library.articles = [article("a", in: [1])]; library.collections = [collection(1, "Neige"), collection(2, "Suie")]
        LibraryProtocol.state.reset(["POST zotero/file": [.init(), .init(status: 409, body: #"{"error":"Ouvre Zotero sur ton Mac."}"#), .init(body: #"{"ok":true,"collection":{"id":30,"key":"NEW"}}"#)]])
        try await library.file(library.articles[0], in: library.collections[1], on: true, using: gallery)
        XCTAssertEqual(library.article("a")?.collections, [1, 2])
        let sent = try XCTUnwrap(LibraryProtocol.state.asked.last?.body)
        XCTAssertEqual(sent["item"] as? String, "a"); XCTAssertEqual(sent["collection"] as? String, "C2")
        XCTAssertEqual(sent["library"] as? Int, 1); XCTAssertEqual(sent["on"] as? Bool, true)
        XCTAssertEqual(library.recent, [2])
        do { try await library.file(library.articles[0], in: library.collections[0], on: false, using: gallery); XCTFail("Le refus doit se dire") }
        catch { XCTAssertEqual(error.localizedDescription, "Ouvre Zotero sur ton Mac.") }
        XCTAssertEqual(Set(library.article("a")?.collections ?? []), [1, 2])
        try await library.create("Feux", in: library.collections[1], with: library.articles[0], using: gallery)
        XCTAssertEqual(LibraryProtocol.state.asked.last?.body["create"] as? String, "Feux")
        XCTAssertEqual(LibraryProtocol.state.asked.last?.body["parent"] as? String, "C2")
        XCTAssertEqual(library.tree.parent(of: .collection(30))?.name, "Suie")
        XCTAssertEqual(library.tree.folder(.collection(30))?.keys, ["a"])
        XCTAssertEqual(library.recent, [30, 2])
        XCTAssertEqual(LibraryModel(folder: scratch(), defaults: defaults).recent, [30, 2])
    }
    /// Without a Mac, in the example, what one marks stays here.
    @MainActor func testTheExampleLibraryIsWhole() async throws {
        let library = LibraryModel(folder: scratch(), defaults: defaults())
        ExampleWorkspace.fillLibrary(library, now: .now)
        XCTAssertEqual(library.articles.count, 14)
        XCTAssertEqual(library.tree.collections.map(\.name), ["Feux et suie", "Méthodes", "Neige", "Plan de lecture"])
        XCTAssertEqual(library.tree.groups.map(\.count), [2])
        let known = Set(library.collections.map(\.id))
        XCTAssertTrue(library.articles.allSatisfy { known.isSuperset(of: $0.collections ?? []) })
        try await library.create("Essai", in: nil, with: library.articles[0], using: nil)
        XCTAssertEqual(library.tree.collections.first?.name, "Essai")
    }

    // MARK: Around

    private func scratch() -> URL { FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString) }
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "library-" + UUID().uuidString)! }
    @MainActor private func gallery() -> GalleryModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [LibraryProtocol.self]
        return GalleryModel(address: URL(string: "https://library.invalid")!, token: "test", session: URLSession(configuration: configuration))
    }
    private func list(_ key: String, more: String = "") -> String {
        #"{"items":[{"key":""# + key + #"","title":"T","creators":"A","year":"2026","publication":"J","hasPdf":true,"library":1"# + more
            + #"}],"collections":[],"libraries":[{"id":1,"name":"Ma bibliothèque","group":false}]}"#
    }
}

/// Answers each route with what a test gave it, in order, and keeps what was asked.
private final class LibraryProtocol: URLProtocol, @unchecked Sendable {
    struct Answer: Sendable { var status = 200; var body = "{}"; var etag: String? = nil }
    struct Asked { let route: String; let etag: String?; let body: [String: Any] }
    final class State: @unchecked Sendable {
        private let lock = NSLock()
        private var answers: [String: [Answer]] = [:]
        private var kept: [Asked] = []
        func reset(_ answers: [String: [Answer]]) { lock.withLock { self.answers = answers; kept = [] } }
        func answer(_ asked: Asked) -> Answer? {
            lock.withLock {
                kept.append(asked)
                guard let next = answers[asked.route]?.first else { return nil }
                answers[asked.route]?.removeFirst()
                return next
            }
        }
        var asked: [Asked] { lock.withLock { kept } }
    }
    static let state = State()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = (request.url?.path ?? "").replacingOccurrences(of: "/remote/v1/", with: "")
        let asked = Asked(route: "\(request.httpMethod ?? "GET") \(path)", etag: request.value(forHTTPHeaderField: "If-None-Match"), body: sent())
        guard let answer = Self.state.answer(asked) else { client?.urlProtocol(self, didFailWithError: URLError(.badURL)); return }
        var headers = ["Content-Type": "application/json"]
        if let etag = answer.etag { headers["ETag"] = etag }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: answer.status, httpVersion: nil, headerFields: headers)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
    /// URLSession hands the body over as a stream.
    private func sent() -> [String: Any] {
        guard let stream = request.httpBodyStream else { return [:] }
        stream.open(); defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 4096)
        while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data.append(buffer, count: count) }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }
}
