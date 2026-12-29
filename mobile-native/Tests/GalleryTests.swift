import XCTest
import PDFKit
import UIKit
@testable import AtelierUI

/// Chaque révision a son propre contexte de dessin. Vérifier l'entrée avant
/// d'attribuer un échec de lecture à la libération du document précédent.
@MainActor private func readerFixture(pages: Int, file: StaticString = #filePath, line: UInt = #line) throws -> Data {
    let bytes = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 500, height: 700)).pdfData { context in
        for number in 1...pages {
            context.beginPage()
            ("Page \(number) sur \(pages)" as NSString).draw(at: CGPoint(x: 50, y: 80), withAttributes: [.font: UIFont.systemFont(ofSize: 16)])
        }
    }
    let pdf = try XCTUnwrap(PDFDocument(data: bytes), file: file, line: line)
    XCTAssertFalse(pdf.isLocked, file: file, line: line)
    XCTAssertEqual(pdf.pageCount, pages, file: file, line: line)
    return bytes
}

final class GalleryTests: XCTestCase {
    @MainActor func testFavoriteMutationSurvivesAnOlderRefreshResponse() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [AuditDelayedProtocol.self]
        let gallery = GalleryModel(address: URL(string: "https://favorites.test")!, token: "fixture", session: URLSession(configuration: config))
        gallery.projects = [.init(projectId: "p", name: "Project")]; gallery.selectedProject = "p"
        let item = GalleryArtifact(name: "model.py", fileID: "f", projectID: "p", favorite: false)
        gallery.remoteItems = [item]
        let refreshing = expectation(description: "refresh started")
        AuditDelayedProtocol.state.prepare(refreshing)
        let refresh = Task { await gallery.refresh() }
        await fulfillment(of: [refreshing], timeout: 5)
        let saving = expectation(description: "save started")
        AuditDelayedProtocol.state.expect(saving)
        let save = Task { try await gallery.setFavorite(item, on: true) }
        await fulfillment(of: [saving], timeout: 5)
        AuditDelayedProtocol.state.respond(1, body: #"{"favorite":true}"#)
        try await save.value
        AuditDelayedProtocol.state.respond(0, body: #"{"items":[{"fileId":"f","name":"model.py","size":8,"favorite":false}]}"#)
        await refresh.value
        XCTAssertEqual(gallery.remoteItems.first?.favorite, true)
        XCTAssertTrue(gallery.favoriteRequests.isEmpty)
    }
    func testFiltersAddUp() throws {
        let python = GalleryArtifact(name: "scripts/Model.PY", fileID: "a", projectID: "p", favorite: true, status: .candidate, folder: "scripts")
        XCTAssertEqual(python.format.name, "Python"); XCTAssertTrue(python.supported)
        let table = GalleryArtifact(name: "Model.csv", favorite: true)
        var filter = GalleryFilterState()
        XCTAssertEqual(filter.count, 0); XCTAssertTrue(filter.matches(python)); XCTAssertTrue(filter.matches(table))
        filter.toggle("py"); filter.favorites = true
        XCTAssertEqual(filter.count, 2)
        XCTAssertTrue(filter.matches(python)); XCTAssertFalse(filter.matches(table)); XCTAssertFalse(filter.matches(GalleryArtifact(name: "Model.py")))
        // Another format adds its files: it takes nothing away.
        filter.toggle("csv"); XCTAssertTrue(filter.matches(table)); XCTAssertTrue(filter.matches(python))
        filter.toggle(FileStatus.chosen); XCTAssertFalse(filter.matches(python))
        filter.toggle(FileStatus.candidate); XCTAssertTrue(filter.matches(python)); XCTAssertFalse(filter.matches(table), "A file without a status answers to none")
        filter.folder = "figures"; XCTAssertFalse(filter.matches(python))
        filter.clear(); XCTAssertEqual(filter, GalleryFilterState(folder: "figures"), "The folder stays")
        let legacy = try JSONDecoder().decode(GalleryArtifact.self, from: JSONEncoder().encode(GalleryArtifact(name: "old.py")))
        XCTAssertNil(legacy.favorite); XCTAssertNil(legacy.status)
    }
    func testArchivedCopiesStayHiddenUntilAsked() {
        let current = GalleryArtifact(name: "results_en.tex", fileID: "a", projectID: "p", folder: "manuscrit/journal", archive: false)
        let backup = GalleryArtifact(name: "results_en.tex", fileID: "b", projectID: "p", folder: "_archives/2026-10-19_chiffres_TS", archive: true)
        // A Mac older than the flag sends neither field: the file stays visible.
        let older = GalleryArtifact(name: "results_en.tex", fileID: "c", projectID: "p")
        var filter = GalleryFilterState()
        XCTAssertEqual([current, backup, older].filter(filter.matches).map(\.fileID), ["a", "c"])
        filter.archives = true
        XCTAssertEqual([current, backup, older].filter(filter.matches).map(\.fileID), ["a", "b", "c"])
        filter.folder = "manuscrit"
        XCTAssertEqual([current, backup, older].filter(filter.matches).map(\.fileID), ["a"])
    }
    func testAWholeFamilyIsChosenThenLeft() {
        var filter = GalleryFilterState(formats: ["png", "py"])
        filter.toggle(all: ["png", "svg"]); XCTAssertEqual(filter.formats, ["png", "svg", "py"])
        filter.toggle(all: ["png", "svg"]); XCTAssertEqual(filter.formats, ["py"])
    }
    func testFormatsAreThoseOfTheMac() {
        XCTAssertEqual(["jpeg", "JPG", "markdown", "htm", "mov", "xls"].map { FileFormat.of($0).id }, ["jpg", "jpg", "md", "html", "mp4", "xlsx"])
        XCTAssertEqual(FileFormat.of("docx").name, "Word")
        XCTAssertEqual(FileFormat.of("toml").name, "TOML"); XCTAssertEqual(FileFormat.of("toml").family, .data)
        XCTAssertEqual(FileFormat.of("").name, "Sans extension")
        XCTAssertTrue(GalleryArtifact(name: "carte.svg").isFigure); XCTAssertTrue(GalleryArtifact(name: "fig3.pdf").isFigure); XCTAssertFalse(GalleryArtifact(name: "manuscrit.pdf").isFigure)
        XCTAssertFalse(GalleryArtifact(name: "regions.xlsx").supported, "The system shows it")
    }
    func testAViewIsAppliedRecognizedAndKept() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "views-" + UUID().uuidString))
        var filter = GalleryFilterState(folder: "figures", archives: true)
        let figures = SavedView.common[0]
        filter.apply(figures)
        XCTAssertEqual(filter, GalleryFilterState(formats: ["png", "svg", "pdf"], folder: "figures"), "A view without a folder leaves one where one is")
        XCTAssertTrue(filter.shows(figures))
        filter.toggle("csv"); XCTAssertFalse(filter.shows(figures))
        let own = SavedView(id: "1", label: "Mes tableaux", formats: ["csv"], statuses: [.chosen], favorites: true, folder: "resultats", own: true)
        SavedView.keep([own], for: "p1", in: defaults)
        XCTAssertEqual(SavedView.kept(for: "p1", in: defaults), [own]); XCTAssertEqual(SavedView.kept(for: "p2", in: defaults), [])
        filter.apply(own); XCTAssertEqual(filter.folder, "resultats"); XCTAssertTrue(filter.shows(own))
        SavedView.keep([], for: "p1", in: defaults); XCTAssertEqual(SavedView.kept(for: "p1", in: defaults), [])
    }

    func testRemoteCacheEvictsLeastRecentlyUsedBytesAndRejectsOversizedEntry() {
        var cache = ArtifactDataCache(limit: 10)
        cache.insert(Data(repeating: 1, count: 4), for: "a")
        cache.insert(Data(repeating: 2, count: 4), for: "b")
        XCTAssertNotNil(cache.value(for: "a"))
        cache.insert(Data(repeating: 3, count: 4), for: "c")
        XCTAssertNil(cache.value(for: "b"))
        XCTAssertNotNil(cache.value(for: "a"))
        XCTAssertEqual(cache.byteCount, 8)
        cache.insert(Data(count: 11), for: "huge")
        XCTAssertNil(cache.value(for: "huge"))
        cache.insert(Data(count: 1), for: "a")
        XCTAssertEqual(cache.byteCount, 5)
        cache.remove("a"); XCTAssertEqual(cache.byteCount, 4)
    }

    @MainActor func testThumbnailDownsamplesLargeImageWithoutChangingSource() async throws {
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let image = UIGraphicsImageRenderer(size: CGSize(width: 3000, height: 1000), format: format).image { context in
            UIColor.blue.setFill(); context.fill(CGRect(x: 0, y: 0, width: 3000, height: 1000))
        }
        let data = try XCTUnwrap(image.pngData())
        let rendered = await ArtifactPreviewRenderer.shared.render(data, pdf: false)
        let thumbnail = try XCTUnwrap(rendered?.cgImage)
        XCTAssertEqual(thumbnail.width, 600)
        XCTAssertEqual(thumbnail.height, 200)
        XCTAssertEqual(UIImage(data: data)?.cgImage?.width, 3000)
        let invalid = await ArtifactPreviewRenderer.shared.render(Data("invalid".utf8), pdf: false)
        XCTAssertNil(invalid)
        let pdf = try XCTUnwrap(WorkspaceModel().pdfDocument?.dataRepresentation())
        let pdfPreview = await ArtifactPreviewRenderer.shared.render(pdf, pdf: true)
        XCTAssertNotNil(pdfPreview)
    }

    @MainActor func testGalleryFailureKeepsSameProjectAndClearsOtherProject() async {
        let gallery = auditGallery()
        gallery.projects = [.init(projectId: "p", name: "P"), .init(projectId: "q", name: "Q")]
        gallery.selectedProject = "p"
        gallery.remoteItems = [.init(name: "known.pdf", fileID: "f", projectID: "p")]
        await gallery.refresh()
        XCTAssertEqual(gallery.remoteItems.map(\.name), ["known.pdf"])
        XCTAssertNotNil(gallery.error)
        gallery.selectedProject = "q"
        await gallery.refresh()
        XCTAssertTrue(gallery.remoteItems.isEmpty)
        XCTAssertFalse(gallery.busy)
    }

    @MainActor func testLibraryKeepsItsArticlesWithoutTheMac() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        var article = LibraryArticle(key: "a", title: "Cached", creators: "Author", year: "2026", publication: "Journal", hasPdf: true, pdfKey: nil, pdfFile: nil)
        article.collections = [4]
        let other = LibraryArticle(key: "b", title: "Other", creators: "Author", year: "2025", publication: "Journal", hasPdf: false, pdfKey: nil, pdfFile: nil)
        try JSONEncoder().encode([article, other]).write(to: folder.appendingPathComponent("articles.json"))
        try JSONEncoder().encode([LibraryCollection(id: 4, name: "Neige", parent: nil)]).write(to: folder.appendingPathComponent("collections.json"))
        let library = LibraryModel(folder: folder)
        let gallery = auditGallery()
        await library.refresh(using: gallery)
        XCTAssertEqual(library.articles.map(\.key), ["a", "b"])
        XCTAssertEqual(library.tree.folder(.collection(4))?.keys, ["a"])
        XCTAssertNotNil(library.error)
    }

    @MainActor func testCancelledLibraryRefreshDoesNotShowConnectionError() async {
        let library = LibraryModel(folder: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        let gallery = auditGallery()
        let task = Task { await library.refresh(using: gallery) }
        task.cancel()
        await task.value
        XCTAssertNil(library.error)
        XCTAssertFalse(library.busy)
    }

    @MainActor private func auditGallery() -> GalleryModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AuditOfflineProtocol.self]
        return GalleryModel(address: URL(string: "https://audit.invalid")!, token: "test", session: URLSession(configuration: configuration))
    }

    @MainActor func testDelayedResponsesCannotReplaceNewerProjectsOrLibrary() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AuditDelayedProtocol.self]
        let gallery = GalleryModel(address: URL(string: "https://delayed.invalid")!, token: "test", session: URLSession(configuration: configuration))
        let firstStarted = XCTestExpectation(description: "first request")
        AuditDelayedProtocol.state.prepare(firstStarted)
        let first = Task { await gallery.refresh() }
        let firstWait = await XCTWaiter.fulfillment(of: [firstStarted], timeout: 2)
        XCTAssertEqual(firstWait, .completed)
        let secondStarted = XCTestExpectation(description: "second request")
        AuditDelayedProtocol.state.expect(secondStarted)
        let second = Task { try await gallery.loadProjects() }
        let secondWait = await XCTWaiter.fulfillment(of: [secondStarted], timeout: 2)
        XCTAssertEqual(secondWait, .completed)
        AuditDelayedProtocol.state.respond(1, body: #"{"projects":[{"projectId":"new","name":"New"}]}"#)
        try await second.value
        AuditDelayedProtocol.state.respond(0, body: #"{"projects":[{"projectId":"old","name":"Old"}]}"#)
        await first.value
        XCTAssertEqual(gallery.projects.map(\.id), ["new"])
        XCTAssertEqual(gallery.selectedProject, "new")
        XCTAssertNil(gallery.error)
        XCTAssertFalse(gallery.busy)

        let library = LibraryModel(folder: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        let thirdStarted = XCTestExpectation(description: "library request")
        AuditDelayedProtocol.state.expect(thirdStarted)
        let third = Task { await library.refresh(using: gallery) }
        let thirdWait = await XCTWaiter.fulfillment(of: [thirdStarted], timeout: 2)
        XCTAssertEqual(thirdWait, .completed)
        func payload(_ key: String) -> String { #"{"items":[{"key":""# + key + #"","title":"Old","creators":"A","year":"2026","publication":"J","hasPdf":true}],"collections":[]}"# }
        AuditDelayedProtocol.state.respond(2, body: payload("old"))
        await third.value
        XCTAssertEqual(library.articles.map(\.key), ["old"])
        // An older Atelier: nothing to mark or file with.
        XCTAssertFalse(library.keeps)
        XCTAssertNil(library.error)

        let fourthStarted = XCTestExpectation(description: "connection request")
        AuditDelayedProtocol.state.expect(fourthStarted)
        let fourth = Task { await library.refresh(using: gallery) }
        let fourthWait = await XCTWaiter.fulfillment(of: [fourthStarted], timeout: 2)
        XCTAssertEqual(fourthWait, .completed)
        gallery.connectionRevision = UUID()
        AuditDelayedProtocol.state.respond(3, body: payload("other"))
        await fourth.value
        XCTAssertEqual(library.articles.map(\.key), ["old"])
        XCTAssertNil(library.error)

        let fifthStarted = XCTestExpectation(description: "cancelled request")
        AuditDelayedProtocol.state.expect(fifthStarted)
        let fifth = Task { await library.refresh(using: gallery) }
        let fifthWait = await XCTWaiter.fulfillment(of: [fifthStarted], timeout: 2)
        XCTAssertEqual(fifthWait, .completed)
        fifth.cancel()
        await fifth.value
        XCTAssertEqual(library.articles.map(\.key), ["old"])
        XCTAssertNil(library.error)
        XCTAssertFalse(library.busy)
    }
    @MainActor func testSwitchingArtifactsPreservesEditedSourceAndChatDraft() throws {
        let model = WorkspaceModel()
        let first = GalleryArtifact(name: "a.tex", data: Data("original".utf8))
        let second = GalleryArtifact(name: "b.tex", data: Data("second".utf8))
        try model.openArtifact(first, data: first.data!)
        model.source = "edited"
        model.draft = "chat draft"
        try model.openArtifact(second, data: second.data!)
        try model.openArtifact(first, data: first.data!)
        XCTAssertEqual(model.source, "edited")
        XCTAssertEqual(model.documentID, first.id)
        XCTAssertEqual(model.draft, "chat draft")
    }
    @MainActor func testPDFAnnotationsSurviveGalleryNavigation() throws {
        let model = WorkspaceModel()
        let data = try XCTUnwrap(model.pdfDocument?.dataRepresentation())
        let pdf = GalleryArtifact(name: "article.pdf", data: data)
        try model.openArtifact(pdf, data: data)
        let document = try XCTUnwrap(model.pdfDocument)
        let page = try XCTUnwrap(document.page(at: 0))
        page.addAnnotation(PDFAnnotation(bounds: CGRect(x: 0, y: 0, width: 10, height: 10), forType: .highlight, withProperties: nil))
        let count = page.annotations.count
        try model.openArtifact(GalleryArtifact(name: "other.tex"), data: Data("other".utf8))
        try model.openArtifact(pdf, data: data)
        XCTAssertTrue(model.pdfDocument === document)
        XCTAssertEqual(model.pdfDocument?.page(at: 0)?.annotations.count, count)
    }
    @MainActor func testLocalChatMarksReappearOnceAfterPDFReleaseAndStayOffAnotherRevision() throws {
        let model = WorkspaceModel()
        model.pdfAnnotations = PDFAnnotations(directory: nil)
        let item = GalleryArtifact(name: "article.pdf")
        let data = try readerFixture(pages: 1)
        let note = "Vérifier les résultats"
        weak var previous: PDFDocument?
        try autoreleasepool {
            try model.openArtifact(item, data: data)
            let passage = DocumentPassage(documentID: item.id, fileName: item.name, location: "page 1", text: "texte",
                regions: [.init(pageIndex: 0, bounds: CGRect(x: 10, y: 30, width: 40, height: 12))])
            let draft = AnnotationDraft(passage: passage)
            draft.note = note
            XCTAssertTrue(model.sendAnnotation(draft))
            previous = model.pdfDocument
            try model.openArtifact(GalleryArtifact(name: "texte.tex"), data: Data("Texte".utf8))
        }
        XCTAssertNil(previous)
        try model.openArtifact(item, data: data)
        try model.openArtifact(item, data: data)
        let page = try XCTUnwrap(model.pdfDocument?.page(at: 0))
        XCTAssertEqual(page.annotations.filter { $0.contents == note }.count, 1)
        try model.openArtifact(item, data: readerFixture(pages: 2))
        XCTAssertEqual(model.pdfDocument?.pageCount, 2)
        let changed = try XCTUnwrap(model.pdfDocument?.page(at: 0))
        XCTAssertFalse(changed.annotations.contains { $0.contents == note })
    }
    @MainActor func testOpeningImageClearsPDFAndSelection() throws {
        let model = WorkspaceModel()
        let image = UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { ctx in
            UIColor.red.setFill(); ctx.fill(CGRect(x: 0, y: 0, width: 20, height: 20))
        }
        let data = try XCTUnwrap(image.pngData())
        try model.openArtifact(GalleryArtifact(name: "figure.png"), data: data)
        XCTAssertNotNil(model.image)
        XCTAssertNil(model.pdfDocument)
        XCTAssertNil(model.activePassage)
        XCTAssertEqual(model.currentName, "figure.png")
    }
    @MainActor func testInvalidPDFKeepsCurrentDocument() throws {
        let model = WorkspaceModel()
        let previous = model.pdfDocument
        XCTAssertThrowsError(try model.openArtifact(GalleryArtifact(name: "bad.pdf"), data: Data("bad".utf8)))
        XCTAssertTrue(model.pdfDocument === previous)
    }

    @MainActor func testRejectedImportsNeverAccumulateInGallery() throws {
        let model = WorkspaceModel()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).pdf")
        try Data("invalid".utf8).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let bytes = try readerFixture(pages: 2)
        try model.openArtifact(GalleryArtifact(name: "original.pdf"), data: bytes)
        let previous = model.pdfDocument, id = model.documentID
        let count = model.gallery.localItems.count
        for _ in 0..<10 { XCTAssertThrowsError(try model.importDocument(at: url)) }
        XCTAssertEqual(model.gallery.localItems.count, count)
        XCTAssertTrue(model.pdfDocument === previous)
        XCTAssertEqual(model.documentID, id)
        try bytes.write(to: url)
        try model.importDocument(at: url)
        XCTAssertEqual(model.gallery.localItems.count, count + 1)
        XCTAssertEqual(model.gallery.localItems.last?.id, model.documentID)
        XCTAssertEqual(model.pdfDocument?.pageCount, 2)
    }

    @MainActor func testGalleryOnlyAddsAttachmentsAcceptedByChat() throws {
        let model = WorkspaceModel()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).pdf")
        let bytes = try readerFixture(pages: 1)
        try bytes.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let id = model.documentID
        for _ in 0..<7 {
            model.importToChat = true
            try model.importDocument(at: url)
            XCTAssertFalse(model.importToChat)
        }
        XCTAssertEqual(model.chat.attachments.count, 6)
        XCTAssertEqual(model.gallery.localItems.map(\.id), model.chat.attachments.map(\.id))
        XCTAssertEqual(model.chat.attachments.first?.data, bytes)
        XCTAssertEqual(model.documentID, id)
    }

    @MainActor func testLargeLocalPDFKeepsPrivateBytesAndLeavesNoTemporaryFiles() throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try files.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? files.removeItem(at: root) }
        let url = root.appendingPathComponent("paper.PDF")
        let original = Data(repeating: 42, count: 2 * 1024 * 1024)
        try original.write(to: url)
        let first = try GalleryModel.importBytes(at: url, temporaryDirectory: root)
        // An unavailable temporary directory must leave the input untouched.
        let fallback = try GalleryModel.importBytes(at: url, temporaryDirectory: url)
        XCTAssertEqual(try files.contentsOfDirectory(atPath: root.path), ["paper.PDF"])
        let provider = try FileHandle(forWritingTo: url)
        try provider.write(contentsOf: Data(repeating: 7, count: original.count))
        try provider.close()
        try files.removeItem(at: url)
        XCTAssertEqual(first, original)
        XCTAssertEqual(fallback, original)
    }
}

private final class AuditOfflineProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)) }
    override func stopLoading() {}
}

final class AuditDelayedProtocol: URLProtocol, @unchecked Sendable {
    final class State: @unchecked Sendable {
        private let lock = NSLock()
        private var requests: [AuditDelayedProtocol] = []
        private var started: XCTestExpectation?
        func prepare(_ expectation: XCTestExpectation) { lock.withLock { requests = []; started = expectation } }
        func expect(_ expectation: XCTestExpectation) { lock.withLock { started = expectation } }
        func register(_ request: AuditDelayedProtocol) {
            let signal = lock.withLock { requests.append(request); return started }
            signal?.fulfill()
        }
        func respond(_ index: Int, body: String) {
            let request = lock.withLock { requests.indices.contains(index) ? requests[index] : nil }
            request?.respond(Data(body.utf8))
        }
    }
    static let state = State()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { Self.state.register(self) }
    override func stopLoading() {}
    private func respond(_ data: Data) {
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
}

final class PDFReadingTests: XCTestCase {
    @MainActor func testFiftyPageChangesAndClosingOnlyUpdateTheReadingPosition() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let workspace = WorkspaceModel()
        workspace.documentResumeStore = DocumentResumeStore(directory: folder)
        let bytes = try readerFixture(pages: 2)
        let item = GalleryArtifact(name: "article.pdf", data: bytes)
        try workspace.openArtifact(item, data: bytes)
        await workspace.flushDocumentResume()
        let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        let payload = try XCTUnwrap(files.first { $0.pathExtension == "bin" })
        let stamp = Date(timeIntervalSince1970: 1_500_000_000)
        try FileManager.default.setAttributes([.modificationDate: stamp], ofItemAtPath: payload.path)
        for index in 0..<50 {
            workspace.pdfPage = index % 2
            workspace.readingOffsets[item.id] = Double(index)
            await workspace.flushDocumentResume()
        }
        workspace.documentMode = .reading
        workspace.switchWorkSurface(.gallery)
        await workspace.flushDocumentResume()
        XCTAssertNil(workspace.documentError)
        XCTAssertNil(workspace.pdfDocument)
        let header = try Data(contentsOf: folder.appendingPathComponent("document.json"))
        XCTAssertLessThan(header.count, 2048)
        let attributes = try FileManager.default.attributesOfItem(atPath: payload.path)
        XCTAssertEqual(attributes[.modificationDate] as? Date, stamp)
        XCTAssertEqual(try Data(contentsOf: payload), bytes)
        let copied = try await DocumentResumeStore(directory: folder).load()
        let restored = try XCTUnwrap(copied)
        XCTAssertEqual(restored.bytes, bytes)
        XCTAssertEqual(restored.artifact.data, bytes)
        XCTAssertEqual(restored.page, 1)
        XCTAssertEqual(restored.readingOffset, 49)
        XCTAssertEqual(restored.mode, WorkspaceModel.DocumentMode.reading.rawValue)
        XCTAssertFalse(restored.visible)
        workspace.switchWorkSurface(.document)
        await workspace.flushDocumentResume()
        let restarted = WorkspaceModel()
        restarted.documentResumeStore = DocumentResumeStore(directory: folder)
        let visible = await restarted.restoreDocument()
        XCTAssertTrue(visible)
        restarted.switchWorkSurface(.gallery)
        await restarted.flushDocumentResume()
        XCTAssertNil(restarted.documentError)
        let afterReopen = try FileManager.default.attributesOfItem(atPath: payload.path)
        XCTAssertEqual(afterReopen[.modificationDate] as? Date, stamp)
        let latest = try await DocumentResumeStore(directory: folder).load()
        XCTAssertEqual(latest?.page, 1)
        XCTAssertEqual(latest?.visible, false)
    }

    @MainActor func testReaderResumePublishesOnlyTheLatestPositionAndRepairsAnInterruptedSave() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let manager = FileManager.default
        defer { try? manager.removeItem(at: folder) }
        let store = DocumentResumeStore(directory: folder)
        let active = folder.appendingPathComponent("reader-a.bin")
        let spare = folder.appendingPathComponent("reader-b.bin")
        let manifest = folder.appendingPathComponent("document.json")
        let bytes = Data(repeating: 1, count: 4096)
        var snapshot = DocumentResumeSnapshot(artifact: GalleryArtifact(name: "image.png"), bytes: bytes,
            source: nil, originalSource: nil, page: 0, readingOffset: 10, mode: "image", article: nil, visible: false)
        try await store.save(snapshot, sequence: 2)
        snapshot.visible = true
        snapshot.bytes = Data(repeating: 2, count: bytes.count)
        try await store.save(snapshot, sequence: 1)
        // Simulate termination after writing B but before publishing its header.
        try snapshot.bytes.write(to: spare)
        let restarted = DocumentResumeStore(directory: folder)
        let intact = try await restarted.load()
        XCTAssertEqual(intact?.visible, false)
        XCTAssertEqual(intact?.bytes, bytes)
        snapshot.artifact = GalleryArtifact(name: "notes.tex")
        snapshot.source = "Texte non enregistré"
        snapshot.bytes = Data("Texte".utf8)
        try await restarted.save(snapshot)
        XCTAssertFalse(manager.fileExists(atPath: active.path))
        XCTAssertFalse(manager.fileExists(atPath: spare.path))

        try Data("{".utf8).write(to: manifest)
        let repairing = DocumentResumeStore(directory: folder)
        do {
            _ = try await repairing.load()
            XCTFail("The damaged manifest must be reported")
        } catch is DecodingError {}
        try await repairing.save(snapshot)
        let draft = try await repairing.load()
        XCTAssertEqual(draft?.source, snapshot.source)
        try Data("{".utf8).write(to: manifest)
        snapshot.artifact = GalleryArtifact(name: "article.pdf")
        snapshot.source = nil
        snapshot.bytes = bytes
        try await DocumentResumeStore(directory: folder).save(snapshot)
        let recovered = try await DocumentResumeStore(directory: folder).load()
        XCTAssertEqual(recovered?.bytes, bytes)
    }

    @MainActor func testReaderResumeSurvivesFailedPublicationAndRejectsDamagedBytes() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = DocumentResumeStore(directory: folder)
        let first = Data(repeating: 42, count: 65536)
        let next = Data(repeating: 43, count: first.count)
        var snapshot = DocumentResumeSnapshot(artifact: GalleryArtifact(name: "article.pdf"), bytes: first,
            source: nil, originalSource: nil, page: 1, readingOffset: 40, mode: "pdf", article: nil, visible: false)
        try await store.save(snapshot)
        let other = folder.appendingPathComponent("other.bin")
        try first.write(to: other)
        snapshot.bytes = next
        snapshot.readingOffset = .nan
        do {
            try await store.save(snapshot)
            XCTFail("A non-finite offset cannot be saved")
        } catch is EncodingError {}
        let intact = try await DocumentResumeStore(directory: folder).load()
        XCTAssertEqual(intact?.bytes, first)
        XCTAssertEqual(intact?.readingOffset, 40)
        snapshot.readingOffset = 80
        let manifest = folder.appendingPathComponent("document.json")
        let backup = folder.appendingPathComponent("saved.json")
        let occupied = folder.appendingPathComponent("reader-b.bin")
        // Fail publication after writing B. Cleanup must touch neither A
        // nor any unrelated contents at the manifest location.
        try FileManager.default.moveItem(at: manifest, to: backup)
        try FileManager.default.createDirectory(at: manifest, withIntermediateDirectories: false)
        try first.write(to: manifest.appendingPathComponent("unrelated"))
        do {
            try await store.save(snapshot)
            XCTFail("Writing a header over a directory must fail")
        } catch is CocoaError {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: occupied.path))
        XCTAssertEqual(try Data(contentsOf: manifest.appendingPathComponent("unrelated")), first)
        try FileManager.default.removeItem(at: manifest)
        try FileManager.default.moveItem(at: backup, to: manifest)
        let afterHeaderFailure = try await DocumentResumeStore(directory: folder).load()
        XCTAssertEqual(afterHeaderFailure?.bytes, first)
        // The second payload cannot be written. A failed replacement must
        // leave the first pair readable, even for a brand new store.
        try FileManager.default.createDirectory(at: occupied, withIntermediateDirectories: false)
        try first.write(to: occupied.appendingPathComponent("unrelated"))
        do {
            try await DocumentResumeStore(directory: folder).save(snapshot)
            XCTFail("Writing a PDF over a directory must fail")
        } catch is CocoaError {}
        let afterFailure = try await DocumentResumeStore(directory: folder).load()
        XCTAssertEqual(afterFailure?.bytes, first)
        XCTAssertEqual(afterFailure?.readingOffset, 40)
        XCTAssertEqual(try Data(contentsOf: occupied.appendingPathComponent("unrelated")), first)
        try FileManager.default.removeItem(at: occupied)
        try await store.save(snapshot)
        let changed = try await DocumentResumeStore(directory: folder).load()
        XCTAssertEqual(changed?.artifact.id, snapshot.artifact.id)
        XCTAssertNil(changed?.artifact.data)
        XCTAssertEqual(changed?.bytes, next)
        let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        let readers = files.filter { $0.lastPathComponent.hasPrefix("reader-") }
        XCTAssertEqual(readers.count, 1)
        let payload = try XCTUnwrap(readers.first)
        for damaged in [first, Data(next.prefix(11)), nil] as [Data?] {
            if let damaged { try damaged.write(to: payload, options: .atomic) }
            else { try FileManager.default.removeItem(at: payload) }
            do {
                _ = try await DocumentResumeStore(directory: folder).load()
                XCTFail("Missing, truncated or substituted content must not be silently restored")
            } catch is CocoaError {}
        }
        try await store.save(snapshot)
        snapshot.artifact = GalleryArtifact(name: "notes.tex")
        snapshot.bytes = Data("Original".utf8)
        snapshot.source = "Brouillon"
        snapshot.originalSource = "Original"
        try await store.save(snapshot)
        let source = try await DocumentResumeStore(directory: folder).load()
        XCTAssertEqual(source?.source, "Brouillon")
        XCTAssertEqual(source?.originalSource, "Original")
        XCTAssertEqual(try Data(contentsOf: other), first)
        XCTAssertFalse(FileManager.default.fileExists(atPath: payload.path))
    }

    @MainActor func testEarlierInlinePDFCanResumeAndMigrateWithoutLosingTheAttachment() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let data = try readerFixture(pages: 2)
        let item = GalleryArtifact(name: "v1.pdf", data: data)
        let old = DocumentResumeSnapshot(artifact: item, bytes: data, source: nil, originalSource: nil,
            page: 1, readingOffset: 13, mode: "pdf", article: nil, visible: false)
        try JSONEncoder().encode(old).write(to: folder.appendingPathComponent("document.json"))
        let workspace = WorkspaceModel()
        workspace.documentResumeStore = DocumentResumeStore(directory: folder)
        let visible = await workspace.restoreDocument()
        XCTAssertFalse(visible)
        XCTAssertNil(workspace.pdfDocument)
        workspace.switchWorkSurface(.document)
        XCTAssertEqual(workspace.pdfPage, 1)
        XCTAssertEqual(workspace.pdfDocument?.pageCount, 2)
        await workspace.flushDocumentResume()
        let migrated = try await DocumentResumeStore(directory: folder).load()
        XCTAssertEqual(migrated?.artifact.data, data)
        XCTAssertEqual(migrated?.bytes, data)
        XCTAssertEqual(migrated?.visible, true)
    }

    @MainActor func testReflowCacheFollowsTheReaderRatherThanTheNavigationStack() async throws {
        let workspace = WorkspaceModel()
        let item = GalleryArtifact(name: "lecture.pdf")
        let bytes = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 400, height: 600)).pdfData {
            $0.beginPage()
            ("Lecture de la première page" as NSString).draw(at: CGPoint(x: 12, y: 50), withAttributes: nil)
            $0.beginPage()
        }
        try workspace.openArtifact(item, data: bytes)
        workspace.documentMode = .reading
        workspace.pdfPage = 1
        weak var first: PDFReadingModel? = workspace.pdfReading
        await workspace.pdfReading.load(page: 0, documentID: item.id, bytes: bytes, fingerprint: workspace.pdfFingerprint)
        XCTAssertNotNil(workspace.pdfReading.pages[0])
        workspace.switchWorkSurface(.chat)
        workspace.switchWorkSurface(.document)
        XCTAssertTrue(workspace.pdfReading === first)
        workspace.returnToDocumentList()
        XCTAssertNil(first)
        XCTAssertTrue(workspace.pdfReading.pages.isEmpty)
        workspace.switchWorkSurface(.document)
        XCTAssertEqual(workspace.pdfPage, 1)
        XCTAssertEqual(workspace.documentMode, .reading)
        XCTAssertTrue(workspace.pdfReading.pages.isEmpty)
        await workspace.pdfReading.load(page: 1, documentID: item.id, bytes: bytes, fingerprint: workspace.pdfFingerprint)
        XCTAssertNotNil(workspace.pdfReading.pages[1])
        let view = PDFView(frame: .zero)
        let coordinator = NativePDFView.Coordinator(workspace: workspace)
        view.document = workspace.pdfDocument
        coordinator.observe(view)
        NativePDFView.dismantleUIView(view, coordinator: coordinator)
        XCTAssertNil(view.document)
        XCTAssertNotNil(workspace.pdfDocument)
    }

    @MainActor func testHiddenResumeDefersDecodingUntilTheBookmarkIsOpened() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = DocumentResumeStore(directory: folder)
        let bytes = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 400, height: 600)).pdfData {
            $0.beginPage(); $0.beginPage()
        }
        let file = GalleryArtifact(name: "a.pdf")
        let article = LibraryArticle(key: "ARTICLE1", title: "A", creators: "", year: "", publication: "",
                                     hasPdf: true, pdfKey: "PDF00001", pdfFile: "a.pdf")
        var snapshot = DocumentResumeSnapshot(artifact: file, bytes: bytes, source: nil, originalSource: nil,
            page: 99, readingOffset: 22, mode: WorkspaceModel.DocumentMode.reading.rawValue, article: article, visible: false)
        try await store.save(snapshot)
        let workspace = WorkspaceModel()
        workspace.documentResumeStore = store
        let visible = await workspace.restoreDocument()
        XCTAssertFalse(visible)
        XCTAssertNil(workspace.pdfDocument)
        XCTAssertNil(workspace.viewedArtifact)
        workspace.switchWorkSurface(.articles)
        XCTAssertEqual(workspace.documentID, file.id)
        XCTAssertEqual(workspace.currentArticle?.key, "ARTICLE1")
        XCTAssertEqual(workspace.pdfDocument?.pageCount, 2)
        XCTAssertEqual(workspace.pdfPage, 1)
        XCTAssertEqual(workspace.readingOffsets[file.id], 22)
        XCTAssertEqual(workspace.documentMode, .reading)

        snapshot.visible = true
        try await store.save(snapshot)
        let active = WorkspaceModel()
        active.documentResumeStore = store
        let reopened = await active.restoreDocument()
        XCTAssertTrue(reopened)
        XCTAssertEqual(active.pdfDocument?.pageCount, 2)
        XCTAssertEqual(active.pdfPage, 1)

        snapshot.visible = false
        snapshot.article = nil
        snapshot.artifact = GalleryArtifact(name: "figure.png")
        snapshot.bytes = try XCTUnwrap(UIGraphicsImageRenderer(size: CGSize(width: 20, height: 10)).image {
            $0.fill(CGRect(x: 0, y: 0, width: 20, height: 10))
        }.pngData())
        try await store.save(snapshot)
        let gallery = WorkspaceModel()
        gallery.documentResumeStore = store
        let resumed = await gallery.restoreDocument()
        XCTAssertFalse(resumed)
        XCTAssertNil(gallery.image)
        gallery.switchWorkSurface(.document)
        XCTAssertNotNil(gallery.image)
    }

    @MainActor func testListReleasesThePDFAndRestoresOnlyTheSameVersion() throws {
        let workspace = WorkspaceModel()
        workspace.pdfAnnotations = PDFAnnotations(directory: nil)
        let file = GalleryArtifact(name: "article.pdf", fileID: "a", projectID: "glaciers")
        let bytes = try readerFixture(pages: 3)
        weak var closed: PDFDocument?
        try autoreleasepool {
            try workspace.openArtifact(file, data: bytes)
            workspace.documentOrigin = .articles
            workspace.pdfPage = 2
            workspace.documentMode = .reading
            closed = workspace.pdfDocument
            XCTAssertNotNil(closed)
            workspace.switchWorkSurface(.chat)
            workspace.switchWorkSurface(.articles)
            XCTAssertTrue(workspace.pdfDocument === closed)
            workspace.returnToDocumentList()
            XCTAssertEqual(workspace.surface, .articles)
            XCTAssertNil(workspace.pdfDocument)
        }
        XCTAssertNil(closed)
        workspace.switchWorkSurface(.articles)
        XCTAssertEqual(workspace.documentID, file.id)
        XCTAssertEqual(workspace.documentOrigin, .articles)
        XCTAssertEqual(workspace.pdfDocument?.pageCount, 3)
        XCTAssertEqual(workspace.pdfPage, 2)
        XCTAssertEqual(workspace.documentMode, .reading)
        let changed = try readerFixture(pages: 1)
        try workspace.openArtifact(file, data: changed)
        XCTAssertEqual(workspace.pdfDocument?.pageCount, 1)
        XCTAssertEqual(workspace.pdfPage, 0)
        XCTAssertEqual(workspace.documentMode, .pdf)
    }

    @MainActor func testGalleryShortcutReleasesTheReaderEvenWhenReturningFromChat() throws {
        let workspace = WorkspaceModel()
        let item = GalleryArtifact(name: "article.pdf")
        let bytes = try readerFixture(pages: 2)
        for viaChat in [false, true] {
            weak var document: PDFDocument?
            weak var reading: PDFReadingModel?
            try autoreleasepool {
                try workspace.openArtifact(item, data: bytes)
                workspace.pdfPage = 1
                workspace.documentMode = .reading
                document = workspace.pdfDocument
                reading = workspace.pdfReading
                XCTAssertNotNil(document)
                if viaChat {
                    workspace.switchWorkSurface(.chat)
                    XCTAssertTrue(workspace.pdfDocument === document)
                }
                workspace.switchWorkSurface(.gallery)
                XCTAssertEqual(workspace.surface, .gallery)
                XCTAssertNil(workspace.pdfDocument)
            }
            XCTAssertNil(document)
            XCTAssertNil(reading)
            workspace.switchWorkSurface(.document)
            XCTAssertEqual(workspace.documentID, item.id)
            XCTAssertEqual(workspace.pdfDocument?.pageCount, 2)
            XCTAssertEqual(workspace.pdfPage, 1)
            XCTAssertEqual(workspace.documentMode, .reading)
        }
    }

    @MainActor func testDocumentHistoryRetainsNeitherPDFKitPagesNorDecodedFigures() throws {
        let workspace = WorkspaceModel()
        workspace.pdfAnnotations = PDFAnnotations(directory: nil)
        let bytes = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 500, height: 700)).pdfData {
            $0.beginPage(); $0.beginPage()
        }
        let figure = GalleryArtifact(name: "photo.png")
        let png = try XCTUnwrap(UIGraphicsImageRenderer(size: CGSize(width: 20, height: 10)).image {
            $0.fill(CGRect(x: 0, y: 0, width: 20, height: 10))
        }.pngData())
        let article = GalleryArtifact(name: "archive.pdf")
        weak var previous: PDFDocument?
        weak var image: UIImage?
        try autoreleasepool {
            try workspace.openArtifact(article, data: bytes)
            workspace.pdfPage = 1
            previous = workspace.pdfDocument
            XCTAssertNotNil(previous)
            try workspace.openArtifact(figure, data: png)
            image = workspace.image
            XCTAssertNotNil(image)
            workspace.navigate(to: .gallery)
        }
        XCTAssertNil(previous)
        XCTAssertNil(image)
        workspace.navigate(to: .gallery)
        XCTAssertNotNil(workspace.image)
        XCTAssertEqual(workspace.imageName, figure.name)
        try workspace.openArtifact(article, data: bytes)
        XCTAssertNil(workspace.image)
        XCTAssertEqual(workspace.pdfDocument?.pageCount, 2)
        XCTAssertEqual(workspace.pdfPage, 1)
    }

    @MainActor func testUniqueTopTextStaysInBodyAndRepeatedHeaderRemainsAvailable() async throws {
        let bytes = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 500, height: 700)).pdfData { context in
            for index in 0..<3 {
                context.beginPage()
                (index == 0 ? "Unique chapter title" : "Journal 2026" as NSString).draw(at: CGPoint(x: 40, y: 20), withAttributes: [.font: UIFont.systemFont(ofSize: 16)])
                ("Body text" as NSString).draw(at: CGPoint(x: 40, y: 100), withAttributes: [.font: UIFont.systemFont(ofSize: 16)])
            }
        }
        let reader = PDFReadingExtractor(bytes: bytes)
        let first = try await reader.page(0), second = try await reader.page(1)
        XCTAssertTrue(first.blocks.contains { $0.text.contains("Unique chapter title") })
        XCTAssertTrue(second.blocks.contains { $0.text.contains("Body text") })
        XCTAssertTrue(second.margins.contains { $0.text.contains("Journal 2026") })
    }

    @MainActor func testPDFRestoresRequestedPageAfterLayoutBecomesAvailable() throws {
        let bytes = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 500, height: 700)).pdfData { context in
            context.beginPage(); context.beginPage(); context.beginPage()
        }
        let document = try XCTUnwrap(PDFDocument(data: bytes))
        let view = PageRestoringPDFView(frame: .zero)
        view.autoScales = true; view.displayMode = .singlePageContinuous
        view.document = document; view.restorePageWhenReady(1)
        view.frame = CGRect(x: 0, y: 0, width: 390, height: 650)
        view.layoutIfNeeded()
        XCTAssertEqual(document.index(for: try XCTUnwrap(view.currentPage)), 1)
    }
    /// A bar that grows over the foot of the page leaves alone the line one reads.
    @MainActor func testPDFKeepsItsPlaceWhenTheBarsGrow() async throws {
        let bytes = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 500, height: 700)).pdfData { context in
            context.beginPage(); context.beginPage(); context.beginPage()
        }
        let document = try XCTUnwrap(PDFDocument(data: bytes)), page = try XCTUnwrap(document.page(at: 1))
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene); window.isHidden = false
        defer { window.isHidden = true }
        // As in the app, the pages begin under the bar of the screen.
        let view = PageRestoringPDFView(frame: CGRect(x: 0, y: 120, width: 390, height: 600))
        view.autoScales = true; view.displayMode = .singlePageContinuous; view.pageBreakMargins = UIEdgeInsets(top: 6, left: 10, bottom: 6, right: 10)
        view.document = document; view.bottomRoom = 60; view.restorePageWhenReady(1)
        window.addSubview(view); window.layoutIfNeeded()
        func head() -> CGFloat { view.convert(page.bounds(for: .cropBox), from: page).minY - view.safeAreaInsets.top }
        try await Task.sleep(for: .milliseconds(120))
        XCTAssertEqual(head(), 6 * view.scaleFactor, accuracy: 1.5)
        for room in [110.0, 170, 90] {
            view.bottomRoom = room; window.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(120))
            XCTAssertEqual(head(), 6 * view.scaleFactor, accuracy: 1.5, "\(room)")
        }
        // In the middle of a page too, once nothing holds it any more.
        view.letGo()
        view.go(to: PDFDestination(page: page, at: CGPoint(x: 0, y: 420)))
        let middle = head()
        view.bottomRoom = 240; window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(700))
        XCTAssertEqual(head(), middle, accuracy: 1.5)
    }

    @MainActor func testSpacingRasterScalesPDFContentToFullImage() throws {
        let bytes = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 500, height: 700)).pdfData { context in
            context.beginPage()
            UIColor.black.setFill(); context.cgContext.fill(CGRect(x: 100, y: 100, width: 100, height: 100))
        }
        let document = try XCTUnwrap(PDFDocument(data: bytes))
        let page = try XCTUnwrap(document.page(at: 0))
        let image = try XCTUnwrap(PDFReadingExtractor.rasterForSpacing(of: page))
        XCTAssertGreaterThan(image.width, 1000)
        let data = try XCTUnwrap(image.dataProvider?.data)
        let pixels = try XCTUnwrap(CFDataGetBytePtr(data))
        var dark = 0, count = 0
        for y in stride(from: 0, to: image.height, by: 8) {
            for x in stride(from: 0, to: image.width, by: 8) {
                let offset = y * image.bytesPerRow + x * 4
                if pixels[offset] < 50 && pixels[offset + 1] < 50 && pixels[offset + 2] < 50 { dark += 1 }
                count += 1
            }
        }
        XCTAssertEqual(Double(dark) / Double(count), 10_000.0 / 350_000.0, accuracy: 0.002)
    }

    func testSpacingRecoveryKeepsEveryOriginalNonWhitespaceCharacter() {
        XCTAssertEqual(PDFReadingSpacing.repair("Glaciermassloss", recognized: "Glacier mass loss"), "Glacier mass loss")
        XCTAssertEqual(PDFReadingSpacing.repair("temperature‐indexmelt", recognized: "temperature-index melt"), "temperature‐index melt")
        XCTAssertEqual(PDFReadingSpacing.repair("Laﬁgure2", recognized: "La figure 2"), "La ﬁgure 2")
        // A recognition mistake must not change a scientific value, exponent, letter or punctuation.
        for (source, recognized) in [("0.24myr−1", "0.25 m yr-1"), ("α=0.42", "a = 0.42"), ("m−2", "m2")] {
            XCTAssertEqual(PDFReadingSpacing.repair(source, recognized: recognized), source)
        }
    }

    func testParagraphGroupingPreservesColumnsAndSourceCharacters() {
        let lines = [PDFReadingExtractor.Line(text: "Left first", bounds: CGRect(x: 10, y: 700, width: 200, height: 10)),
                     .init(text: "left continuation", bounds: CGRect(x: 10, y: 687, width: 200, height: 10)),
                     .init(text: "Right first", bounds: CGRect(x: 310, y: 700, width: 200, height: 10)),
                     .init(text: "right continuation", bounds: CGRect(x: 310, y: 687, width: 200, height: 10))]
        let blocks = PDFReadingExtractor.blocks(lines, pageBounds: CGRect(x: 0, y: 0, width: 600, height: 800), firstPage: false)
        XCTAssertEqual(blocks.map(\.text), ["Left first left continuation", "Right first right continuation"])
    }

    @MainActor func testPDFReadingModesNameAndPageSurviveNavigation() throws {
        let workspace = WorkspaceModel()
        let bytes = try XCTUnwrap(workspace.pdfDocument?.dataRepresentation())
        let artifact = GalleryArtifact(name: "paper.pdf", data: bytes)
        try workspace.openArtifact(artifact, data: bytes)
        XCTAssertEqual(workspace.availableDocumentModes, [.pdf, .reading])
        workspace.documentMode = .reading
        XCTAssertEqual(workspace.currentName, "paper.pdf")
        try workspace.openArtifact(GalleryArtifact(name: "source.tex"), data: Data("Text".utf8))
        XCTAssertEqual(workspace.availableDocumentModes, [.reading, .source])
        try workspace.openArtifact(artifact, data: bytes)
        XCTAssertEqual(workspace.documentMode, .reading)
        XCTAssertEqual(workspace.currentName, "paper.pdf")
    }

    @MainActor func testExtractionPreservesTextAndCancelledDocumentCannotClearCurrentPages() async throws {
        let bytes = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 500, height: 700)).pdfData { context in
            context.beginPage()
            ("Glacier albedo is 0.42.\nSecond paragraph." as NSString).draw(at: CGPoint(x: 40, y: 40), withAttributes: [.font: UIFont.systemFont(ofSize: 16)])
            context.beginPage() // An image-only or empty page must offer the original, not invented text.
        }
        let model = PDFReadingModel(), id = UUID()
        await model.load(page: 0, documentID: id, bytes: bytes)
        let page = try XCTUnwrap(model.content(0, documentID: id))
        XCTAssertTrue(page.blocks.map(\.text).joined(separator: " ").contains("Glacier albedo is 0.42."))
        let cancelled = Task { await model.load(page: 0, documentID: UUID(), bytes: bytes) }
        cancelled.cancel(); await cancelled.value
        XCTAssertNotNil(model.content(0, documentID: id))
        await model.load(page: 1, documentID: id, bytes: bytes)
        XCTAssertTrue(try XCTUnwrap(model.content(1, documentID: id)).blocks.isEmpty)
        let other = UUID()
        await model.load(page: 0, documentID: other, bytes: Data("bad".utf8))
        XCTAssertNil(model.content(0, documentID: id))
        XCTAssertNotNil(model.failure(0, documentID: other))
    }
}

final class PDFAnnotationsTests: XCTestCase {
    @MainActor func testBundledPDFCanBeAnnotatedBeforeOpeningAnotherFile() throws {
        let workspace = WorkspaceModel(); workspace.pdfAnnotations = PDFAnnotations(directory: nil)
        XCTAssertFalse(workspace.pdfFingerprint.isEmpty)
        let passage = DocumentPassage(documentID: workspace.documentID, fileName: workspace.pdfName, location: "page 1", text: "Passage", regions: [.init(pageIndex: 0, bounds: CGRect(x: 20, y: 20, width: 40, height: 10))])
        try workspace.savePDFMark(passage: passage, style: .underline, note: "")
        XCTAssertEqual(workspace.documentPDFMarks.count, 1)
        XCTAssertThrowsError(try workspace.savePDFMark(passage: passage, style: .highlight, note: "", expectedKey: "previous-version"))
    }
    @MainActor func testLocalReimportRecoversMarksAfterOpeningAnotherDocumentAndRestarting() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let first = WorkspaceModel(); first.pdfAnnotations = PDFAnnotations(directory: folder)
        let bytes = try XCTUnwrap(first.pdfDocument?.dataRepresentation())
        try first.openArtifact(GalleryArtifact(name: "article.pdf", data: bytes), data: bytes)
        let passage = DocumentPassage(documentID: first.documentID, fileName: "article.pdf", location: "page 1", text: "Passage", regions: [.init(pageIndex: 0, bounds: CGRect(x: 20, y: 20, width: 40, height: 10))])
        try first.savePDFMark(passage: passage, style: .highlight, note: "Retrouver")
        let other = Data("Autre document".utf8)
        try first.openArtifact(GalleryArtifact(name: "other.txt", data: other), data: other)
        let restarted = WorkspaceModel(); restarted.pdfAnnotations = PDFAnnotations(directory: folder)
        try restarted.openArtifact(GalleryArtifact(name: "renamed.pdf", data: bytes), data: bytes)
        XCTAssertEqual(restarted.documentPDFMarks.count, 1)
        XCTAssertEqual(restarted.documentPDFMarks.first?.note, "Retrouver")
        XCTAssertEqual(restarted.pdfDocument?.page(at: 0)?.annotations.filter { $0.userName?.hasPrefix("Atelier PDFMark ") == true }.count, 1)
    }
    @MainActor func testMarksPersistWithoutCommentAndDeleteDurably() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = PDFAnnotations(directory: folder)
        var mark = fixtureMark()
        try store.save(mark)
        XCTAssertEqual(PDFAnnotations(directory: folder).marks(for: mark.documentKey), [mark])
        mark.note = "Commentaire"; mark.style = .highlight
        try store.save(mark)
        let restored = PDFAnnotations(directory: folder)
        XCTAssertEqual(restored.entries.count, 1)
        XCTAssertEqual(restored.entries.first?.note, "Commentaire")
        try restored.remove(mark.id)
        XCTAssertTrue(PDFAnnotations(directory: folder).entries.isEmpty)
    }
    @MainActor func testUnreadableArchiveIsNotOverwrittenAndFailedSaveDoesNotPublish() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let path = folder.appendingPathComponent("annotations.json")
        let bytes = Data("broken archive".utf8); try bytes.write(to: path)
        let store = PDFAnnotations(directory: folder)
        XCTAssertNotNil(store.loadError)
        XCTAssertThrowsError(try store.save(fixtureMark()))
        XCTAssertEqual(try Data(contentsOf: path), bytes)
        XCTAssertTrue(store.entries.isEmpty)
    }
    @MainActor func testOverlayReapplicationPreservesOriginalMarksAndDoesNotDuplicate() throws {
        let document = try XCTUnwrap(WorkspaceModel().pdfDocument)
        let page = try XCTUnwrap(document.page(at: 0))
        let original = PDFAnnotation(bounds: CGRect(x: 10, y: 10, width: 30, height: 10), forType: .highlight, withProperties: nil)
        original.userName = "Original"; page.addAnnotation(original)
        let mark = fixtureMark()
        PDFAnnotations.apply([mark], to: document)
        PDFAnnotations.apply([mark], to: document)
        XCTAssertEqual(page.annotations.filter { $0.userName?.hasPrefix("Atelier PDFMark ") == true }.count, 1)
        XCTAssertTrue(page.annotations.contains { $0 === original })
        XCTAssertEqual(page.annotations.first { $0.userName?.hasPrefix("Atelier PDFMark ") == true }?.type, "Underline")
        PDFAnnotations.apply([], to: document)
        XCTAssertTrue(page.annotations.contains { $0 === original })
        XCTAssertFalse(page.annotations.contains { $0.userName?.hasPrefix("Atelier PDFMark ") == true })
    }
    @MainActor func testProjectAndPDFVersionIdentityAndReopeningRestoresMarks() throws {
        let workspace = WorkspaceModel(); workspace.pdfAnnotations = PDFAnnotations(directory: nil)
        let data = try XCTUnwrap(workspace.pdfDocument?.dataRepresentation())
        let a = GalleryArtifact(name: "article.pdf", fileID: "f", projectID: "a")
        let b = GalleryArtifact(name: "article.pdf", fileID: "f", projectID: "b")
        try workspace.openArtifact(a, data: data)
        let key = workspace.pdfAnnotationKey
        let passage = DocumentPassage(documentID: workspace.documentID, fileName: a.name, location: "page 1", text: "passage", regions: [.init(pageIndex: 0, bounds: CGRect(x: 20, y: 20, width: 40, height: 10))])
        try workspace.savePDFMark(passage: passage, style: .underline, note: "")
        try workspace.openArtifact(b, data: data)
        XCTAssertNotEqual(workspace.pdfAnnotationKey, key)
        XCTAssertTrue(workspace.documentPDFMarks.isEmpty)
        try workspace.openArtifact(a, data: data)
        XCTAssertEqual(workspace.documentPDFMarks.count, 1)
        XCTAssertEqual(workspace.pdfDocument?.page(at: 0)?.annotations.filter { $0.userName?.hasPrefix("Atelier PDFMark ") == true }.count, 1)
        let replacement = PDFDocument(); replacement.insert(PDFPage(image: UIImage(systemName: "star")!)!, at: 0)
        let changed = try XCTUnwrap(replacement.dataRepresentation())
        try workspace.openArtifact(a, data: changed)
        XCTAssertNotEqual(workspace.pdfAnnotationKey, key)
        XCTAssertTrue(workspace.documentPDFMarks.isEmpty)
        XCTAssertEqual(workspace.pdfDocument?.pageCount, 1)
        XCTAssertEqual(workspace.pdfAnnotations.marks(for: key).count, 1)
        XCTAssertThrowsError(try workspace.savePDFMark(passage: DocumentPassage(documentID: UUID(), fileName: "wrong", location: "page 1", text: "text", regions: passage.regions), style: .highlight, note: ""))
    }
    @MainActor func testNavigationFromListRequestsTheMarkedPageEvenWithinPDFMode() throws {
        let workspace = WorkspaceModel()
        workspace.documentMode = .pdf
        let previous = workspace.pdfNavigationRequest
        var mark = fixtureMark()
        mark.note = "Repère"
        workspace.showPDFMark(mark)
        XCTAssertEqual(workspace.pdfPage, mark.page)
        XCTAssertNotEqual(workspace.pdfNavigationRequest, previous)
        XCTAssertEqual(workspace.documentMode, .pdf)
    }
    private func fixtureMark() -> PDFMark {
        PDFMark(id: UUID(), documentKey: "project:file:version", fileName: "article.pdf", text: "Passage",
                regions: [.init(page: 0, bounds: CGRect(x: 20, y: 20, width: 40, height: 10))], style: .underline, note: "", createdAt: Date())
    }
}

final class MacServicesTests: XCTestCase {
    @MainActor private func makeGallery(_ protocolClass: AnyClass, host: String) -> GalleryModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [protocolClass]
        return GalleryModel(address: URL(string: "https://\(host)")!, token: "test", session: URLSession(configuration: configuration))
    }

    @MainActor func testZoteroPDFRevalidatesItsCopyWithTheETag() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let gallery = makeGallery(ZoteroPDFProtocol.self, host: "zotero.test")
        let library = LibraryModel(folder: folder)
        let pdfFile = folder.appendingPathComponent("KEY1.pdf"), etagFile = folder.appendingPathComponent("KEY1.etag")
        // No copy: a plain download, its ETag kept beside it.
        ZoteroPDFProtocol.state.reset(.fresh(Data("v1".utf8), "\"e1\""))
        let downloaded = try await library.pdf("KEY1", using: gallery)
        XCTAssertEqual(downloaded, Data("v1".utf8))
        XCTAssertEqual(try String(contentsOf: etagFile, encoding: .utf8), "\"e1\"")
        XCTAssertEqual(ZoteroPDFProtocol.state.conditions, [nil])
        // Unchanged on the Mac: 304, the copy is read.
        ZoteroPDFProtocol.state.reset(.notModified)
        let unchanged = try await library.pdf("KEY1", using: gallery)
        XCTAssertEqual(unchanged, Data("v1".utf8))
        XCTAssertEqual(ZoteroPDFProtocol.state.conditions, ["\"e1\""])
        XCTAssertEqual(ZoteroPDFProtocol.state.timeouts.last ?? 0, 6, accuracy: 0.001)
        // Changed on the Mac: the new version replaces the copy and its ETag.
        ZoteroPDFProtocol.state.reset(.fresh(Data("v2".utf8), "\"e2\""))
        let updated = try await library.pdf("KEY1", using: gallery)
        XCTAssertEqual(updated, Data("v2".utf8))
        XCTAssertEqual(try Data(contentsOf: pdfFile), Data("v2".utf8))
        XCTAssertEqual(try String(contentsOf: etagFile, encoding: .utf8), "\"e2\"")
        // Unreachable or refusing Mac: the copy.
        ZoteroPDFProtocol.state.reset(.offline)
        let offline = try await library.pdf("KEY1", using: gallery)
        XCTAssertEqual(offline, Data("v2".utf8))
        ZoteroPDFProtocol.state.reset(.status(401))
        let expired = try await library.pdf("KEY1", using: gallery)
        XCTAssertEqual(expired, Data("v2".utf8))
        // Not paired: no request at all.
        ZoteroPDFProtocol.state.reset(.offline)
        let unpaired = try await library.pdf("KEY1", using: GalleryModel(restoreCredentials: false))
        XCTAssertEqual(unpaired, Data("v2".utf8))
        XCTAssertTrue(ZoteroPDFProtocol.state.conditions.isEmpty)
        // Without a copy, a failure is reported.
        do { _ = try await library.pdf("KEY2", using: gallery); XCTFail("No copy to fall back on") } catch {}
    }

    @MainActor func testTheMacSaysItsViewsItsStatusesAndTheFirstWordsOfAFile() async throws {
        let gallery = makeGallery(RoutesProtocol.self, host: "routes.test"), routes = RoutesProtocol.state
        gallery.connected = true; gallery.projects = [.init(projectId: "p", name: "P")]; gallery.selectedProject = "p"
        routes.reset([
            "/remote/v1/gallery/p": (200, #"{"items":[{"fileId":"f1","name":"a.png","size":3,"modifiedAt":1727000000,"status":"candidate"},{"fileId":"f2","name":"b.tex","size":4,"modifiedAt":1727000100}],"views":[{"id":"final","label":"Pour l’article","extensions":["png"],"favorites":false,"status":"final","folder":"figures"}]}"#),
            "/remote/v1/file/f1/status": (200, #"{"status":"final"}"#),
            "/remote/v1/glimpse/f2": (200, #"{"kind":"code","lines":["La neige."]}"#)
        ])
        await gallery.refresh()
        XCTAssertNil(gallery.error)
        XCTAssertEqual(gallery.remoteItems.first?.status, .candidate)
        XCTAssertEqual(gallery.macViews, [SavedView(id: "final", label: "Pour l’article", formats: ["png"], statuses: [.chosen], folder: "figures")])
        XCTAssertEqual(gallery.seen["p"]?.count, 2); XCTAssertEqual(gallery.seen["p"]?.latest, Date(timeIntervalSince1970: 1_727_000_100))
        let figure = try XCTUnwrap(gallery.remoteItems.first), text = try XCTUnwrap(gallery.remoteItems.last)
        try await gallery.setStatus(figure, to: .chosen)
        XCTAssertEqual(gallery.remoteItems.first?.status, .chosen)
        // The first words are asked for once.
        for _ in 0..<2 {
            let glimpse = await gallery.glimpse(text)
            XCTAssertEqual(glimpse, FileGlimpse(kind: .code, lines: ["La neige."]))
        }
        XCTAssertEqual(routes.count("/remote/v1/glimpse/f2"), 1)
    }
    @MainActor func testARefusedStatusGoesBackAndAnOlderMacHasNone() async throws {
        let gallery = makeGallery(RoutesProtocol.self, host: "older.test"), routes = RoutesProtocol.state
        gallery.connected = true; gallery.projects = [.init(projectId: "p", name: "P")]; gallery.selectedProject = "p"
        routes.reset(["/remote/v1/gallery/p": (200, #"{"items":[{"fileId":"f1","name":"a.svg","size":3},{"fileId":"f2","name":"b.tex","size":4}]}"#)])
        await gallery.refresh()
        XCTAssertNil(gallery.macViews, "Neither statuses nor views to offer")
        let drawing = try XCTUnwrap(gallery.remoteItems.first), text = try XCTUnwrap(gallery.remoteItems.last)
        do { try await gallery.setStatus(drawing, to: .rejected); XCTFail("No route") } catch {}
        XCTAssertNil(gallery.remoteItems.first?.status)
        for _ in 0..<2 {
            let glimpse = await gallery.glimpse(text), picture = try await gallery.drawing(drawing)
            XCTAssertNil(glimpse); XCTAssertNil(picture)
        }
        // A Mac without the routes is asked once.
        XCTAssertEqual(routes.count("/remote/v1/glimpse/f2"), 1); XCTAssertEqual(routes.count("/remote/v1/picture/f1"), 1)
    }

    // MARK: A long project, a busy Mac

    @MainActor private func longGallery(_ host: String) -> GalleryModel {
        let gallery = makeGallery(ListingProtocol.self, host: host)
        gallery.projects = [.init(projectId: "p", name: "P"), .init(projectId: "q", name: "Q")]; gallery.selectedProject = "p"
        gallery.pauses = [.milliseconds(1), .milliseconds(1)]
        return gallery
    }
    @MainActor func testALongProjectShowsItsFirstFilesBeforeTheOthers() async throws {
        let gallery = longGallery("long.test"), mac = ListingProtocol.state
        mac.reset(files: 6_200, holding: 2)
        let refresh = Task { await gallery.refresh() }
        try await until { gallery.partial }
        XCTAssertEqual(gallery.remoteItems.count, 500); XCTAssertTrue(gallery.busy)
        mac.release()
        await refresh.value
        XCTAssertNil(gallery.error); XCTAssertFalse(gallery.partial); XCTAssertFalse(gallery.busy)
        XCTAssertEqual(gallery.remoteItems.count, 6_200); XCTAssertEqual(gallery.seen["p"]?.count, 6_200)
        // Three requests, where an app that asked by five hundreds made thirteen.
        XCTAssertEqual(mac.queries.map { $0["limit"] }, [nil, "5000", "5000"])
        XCTAssertEqual(mac.queries.map { $0["offset"] }, ["0", "500", "5500"])
    }
    /// « trop de requêtes » is no answer to show: the app waits, then asks again.
    @MainActor func testABusyMacIsAskedAgainWithoutAnError() async throws {
        let gallery = longGallery("busy.test"), mac = ListingProtocol.state
        mac.reset(files: 700, refusals: [429, 503])
        await gallery.refresh()
        XCTAssertNil(gallery.error); XCTAssertNil(gallery.delay)
        XCTAssertEqual(gallery.remoteItems.count, 700)
        // Refused for good: what is shown stays, and the message says what to do.
        mac.reset(files: 700, refusals: [429, 429, 429])
        await gallery.refresh()
        XCTAssertEqual(gallery.error, "Ton Mac a trop de demandes en ce moment. Réessaie dans une minute.")
        XCTAssertEqual(gallery.remoteItems.count, 700); XCTAssertFalse(gallery.busy)
        // The Mac still reads the project: its own words, while the app waits.
        gallery.selectedProject = "q"; gallery.pauses = [.seconds(30)]
        mac.reset(files: 3, refusals: [503])
        let refresh = Task { await gallery.refresh() }
        try await until { gallery.delay != nil }
        XCTAssertEqual(gallery.delay, "Atelier lit encore ce projet."); XCTAssertTrue(gallery.busy)
        refresh.cancel()
        await refresh.value
        XCTAssertNil(gallery.error); XCTAssertNil(gallery.delay); XCTAssertFalse(gallery.busy)
    }
    @MainActor func testAnUnchangedProjectIsNotReadAgain() async throws {
        let gallery = longGallery("same.test"), mac = ListingProtocol.state
        mac.reset(files: 1_200)
        // Two screens ask at once: one reading.
        async let first: Void = gallery.refresh(joining: true)
        async let second: Void = gallery.refresh(joining: true)
        _ = await (first, second)
        XCTAssertEqual(mac.queries.count, 2)
        await gallery.refresh()
        XCTAssertEqual(mac.queries.count, 3); XCTAssertEqual(mac.tags, [nil, nil, "\"tag\""])
        let files = try await gallery.composerFiles(project: "p")
        XCTAssertEqual(files.count, 1_200); XCTAssertEqual(mac.queries.count, 4)
        XCTAssertEqual(gallery.remoteItems.count, 1_200)
        // Something moved here, or another project: the whole list again.
        gallery.remoteItems.removeLast()
        await gallery.refresh()
        XCTAssertEqual(gallery.remoteItems.count, 1_200)
        gallery.selectedProject = "q"
        await gallery.refresh()
        XCTAssertEqual(mac.tags.suffix(4), [nil, nil, nil, nil])
    }
    @MainActor private func until(_ condition: () -> Bool) async throws {
        for _ in 0..<500 where !condition() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(condition())
    }

    @MainActor func testPDFQuotaRemovesLeastRecentlyOpenedCopiesButNeverTheOpenedOne() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let library = LibraryModel(folder: folder)
        library.pdfCacheLimit = 350; library.pdfCacheTarget = 250
        let now = Date()
        for (index, key) in ["A", "B", "C", "D"].enumerated() {
            let url = folder.appendingPathComponent(key + ".pdf")
            try Data(count: 100).write(to: url)
            try Data(key.utf8).write(to: folder.appendingPathComponent(key + ".etag"))
            try FileManager.default.setAttributes([.modificationDate: now.addingTimeInterval(Double(index - 10) * 3600)], ofItemAtPath: url.path)
        }
        try Data(count: 1000).write(to: folder.appendingPathComponent("notes.json"))
        try Data(count: 1000).write(to: folder.appendingPathComponent("articles.json"))
        // A is the oldest but was just opened; B and C go, oldest first, down to the target.
        library.trimPDFCache(keeping: "A.pdf")
        let left = Set(try FileManager.default.contentsOfDirectory(atPath: folder.path))
        XCTAssertEqual(left, ["A.pdf", "A.etag", "D.pdf", "D.etag", "notes.json", "articles.json"])
        library.trimPDFCache(keeping: "D.pdf")
        XCTAssertEqual(Set(try FileManager.default.contentsOfDirectory(atPath: folder.path)), left)
        // Reading a copy marks it as recently opened.
        let reopened = try await library.pdf("A", using: GalleryModel(restoreCredentials: false))
        XCTAssertEqual(reopened.count, 100)
        let attributes = try FileManager.default.attributesOfItem(atPath: folder.appendingPathComponent("A.pdf").path)
        let date = try XCTUnwrap(attributes[.modificationDate] as? Date)
        XCTAssertGreaterThan(date, now.addingTimeInterval(-60))
    }

    @MainActor func testMacThumbnailIsCachedApartFromTheFileAndSkippedOnAnOlderMac() async throws {
        let png = try XCTUnwrap(UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8)).image { context in
            UIColor.gray.setFill(); context.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
        }.pngData())
        ThumbnailProtocol.state.reset(png: png, mac: .current)
        let gallery = makeGallery(ThumbnailProtocol.self, host: "thumbs.test")
        let large = GalleryArtifact(name: "carte.png", fileID: "f_big", projectID: "p", size: 40 * 1024 * 1024, version: "2800000-1727000000")
        let first = try await gallery.thumbnail(large)
        let again = try await gallery.thumbnail(large)
        XCTAssertEqual(first, png)
        XCTAssertEqual(again, png)
        XCTAssertEqual(ThumbnailProtocol.state.count("/remote/v1/thumb/f_big"), 1)
        XCTAssertEqual(ThumbnailProtocol.state.queries, ["v=2800000-1727000000"])
        // Changed on the Mac: a new listing tag asks again.
        var changed = large; changed.version = "2800010-1727000500"
        _ = try await gallery.thumbnail(changed)
        XCTAssertEqual(ThumbnailProtocol.state.count("/remote/v1/thumb/f_big"), 2)
        XCTAssertEqual(ThumbnailProtocol.state.queries.last, "v=2800010-1727000500")
        // Opening the document still reads the file itself.
        let full = try await gallery.contents(large)
        XCTAssertEqual(full, Data("full file".utf8))
        // Declined for one file (JSON 404): not asked again, the others still are.
        let empty = GalleryArtifact(name: "vide.pdf", fileID: "f_none", projectID: "p")
        for _ in 0..<2 {
            do { _ = try await gallery.thumbnail(empty); XCTFail("No thumbnail") } catch {}
        }
        XCTAssertEqual(ThumbnailProtocol.state.count("/remote/v1/thumb/f_none"), 1)
        let other = try await gallery.thumbnail(GalleryArtifact(name: "autre.jpg", fileID: "f_other", projectID: "p"))
        XCTAssertEqual(other, png)
        // A busy Mac (503) is not asked again right away either.
        let busy = GalleryArtifact(name: "lourd.pdf", fileID: "f_busy", projectID: "p")
        for _ in 0..<2 {
            do { _ = try await gallery.thumbnail(busy); XCTFail("Busy") } catch {}
        }
        XCTAssertEqual(ThumbnailProtocol.state.count("/remote/v1/thumb/f_busy"), 1)
        // Types the Mac does not render, and files imported on the iPhone, stay local.
        let heic = try await gallery.thumbnail(GalleryArtifact(name: "photo.heic", fileID: "f_heic", projectID: "p"))
        XCTAssertNil(heic)
        let notes = try await gallery.thumbnail(GalleryArtifact(name: "notes.tex", fileID: "f_tex", projectID: "p"))
        XCTAssertNil(notes)
        let local = try await gallery.thumbnail(GalleryArtifact(name: "local.png", data: png))
        XCTAssertNil(local)
        XCTAssertEqual(ThumbnailProtocol.state.count("/remote/v1/thumb/f_heic") + ThumbnailProtocol.state.count("/remote/v1/thumb/f_tex"), 0)
        // A Mac without the route (bare 404, or its web page) is asked once per connection.
        for mac in [ThumbnailProtocol.Mac.bare404, .webPage] {
            ThumbnailProtocol.state.reset(png: png, mac: mac)
            let older = makeGallery(ThumbnailProtocol.self, host: "older.test")
            let a = try await older.thumbnail(GalleryArtifact(name: "a.png", fileID: "f_a", projectID: "p"))
            let b = try await older.thumbnail(GalleryArtifact(name: "b.pdf", fileID: "f_b", projectID: "p"))
            XCTAssertNil(a)
            XCTAssertNil(b)
            XCTAssertEqual(ThumbnailProtocol.state.count("/remote/v1/thumb/f_a"), 1)
            XCTAssertEqual(ThumbnailProtocol.state.count("/remote/v1/thumb/f_b"), 0)
        }
    }

    @MainActor func testGalleryListingCarriesTheFileVersion() async throws {
        ThumbnailProtocol.state.reset(png: Data(), mac: .current)
        let gallery = makeGallery(ThumbnailProtocol.self, host: "listing.test")
        let files = try await gallery.composerFiles(project: "p")
        // The Mac's tag, else its modification time, else none.
        XCTAssertEqual(files.map(\.version), ["3-1727000000", "1727000100", nil])
        // The folder and the archive flag, absent from an older Mac's listing.
        XCTAssertEqual(files.map(\.folder), ["_archives/old", nil, nil])
        XCTAssertEqual(files.map(\.archive), [true, nil, nil])
        // Artifacts saved before the field existed still decode.
        let saved = try JSONDecoder().decode(GalleryArtifact.self, from: Data(#"{"id":"7C1E7D0A-51D0-4C22-9A43-3E1B1F4B6F10","name":"a.png","size":3}"#.utf8))
        XCTAssertNil(saved.version)
    }

    @MainActor func testRemoteNotifySettingsAreReadAndChangesPosted() async throws {
        NotifyProtocol.state.reset(.current)
        let gallery = makeGallery(NotifyProtocol.self, host: "notify.test")
        let initial = try await gallery.remoteNotifySettings()
        XCTAssertFalse(initial.enabled)
        XCTAssertNil(initial.topic)
        XCTAssertNil(initial.subscribeUrl)
        XCTAssertEqual(initial.server, "https://ntfy.sh")
        // A test alert works while alerts are off; the Mac then has a topic.
        let tested = try await gallery.updateRemoteNotify(["test": true])
        XCTAssertFalse(tested.enabled)
        XCTAssertEqual(tested.subscribeUrl, "https://ntfy.sh/atelier-7f3a")
        XCTAssertEqual(NotifyProtocol.state.posted.last?["test"] as? Bool, true)
        let enabled = try await gallery.updateRemoteNotify(["enabled": true])
        XCTAssertTrue(enabled.enabled)
        XCTAssertEqual(enabled.topic, "atelier-7f3a")
        XCTAssertEqual(NotifyProtocol.state.posted.last?["enabled"] as? Bool, true)
        XCTAssertEqual(NotifyProtocol.state.posted.count, 2)
        let reread = try await gallery.remoteNotifySettings()
        XCTAssertEqual(reread, enabled)
        // Six test alerts a minute: the seventh is explained, not a bare status.
        for _ in 0..<5 { _ = try await gallery.updateRemoteNotify(["test": true]) }
        do { _ = try await gallery.updateRemoteNotify(["test": true]); XCTFail("Rate limited") }
        catch { XCTAssertTrue(GalleryModel.remoteNotifyMessage(error).contains("Réessaie dans une minute")) }
    }

    @MainActor func testOlderMacIsAskedToUpdateAtelier() async {
        for mode in [NotifyProtocol.Mode.missing, .webPage] {
            NotifyProtocol.state.reset(mode)
            let gallery = makeGallery(NotifyProtocol.self, host: "old-notify.test")
            do { _ = try await gallery.remoteNotifySettings(); XCTFail("Old Mac") }
            catch { XCTAssertEqual(GalleryModel.remoteNotifyMessage(error), GalleryModel.remoteNotifyOutdated) }
            do { _ = try await gallery.updateRemoteNotify(["enabled": true]); XCTFail("Old Mac") }
            catch { XCTAssertEqual(GalleryModel.remoteNotifyMessage(error), GalleryModel.remoteNotifyOutdated) }
        }
    }
}

private func stubReply(_ protocolInstance: URLProtocol, status: Int, body: Data, headers: [String: String]? = nil) {
    protocolInstance.client?.urlProtocol(protocolInstance, didReceive: HTTPURLResponse(url: protocolInstance.request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!, cacheStoragePolicy: .notAllowed)
    protocolInstance.client?.urlProtocol(protocolInstance, didLoad: body)
    protocolInstance.client?.urlProtocolDidFinishLoading(protocolInstance)
}

private final class ZoteroPDFProtocol: URLProtocol, @unchecked Sendable {
    enum Mode { case fresh(Data, String), notModified, offline, status(Int) }
    final class State: @unchecked Sendable {
        private let lock = NSLock()
        private var mode = Mode.offline
        private var ifNoneMatch: [String?] = []
        private var intervals: [TimeInterval] = []
        func reset(_ mode: Mode) { lock.withLock { self.mode = mode; ifNoneMatch = []; intervals = [] } }
        func record(_ request: URLRequest) -> Mode {
            lock.withLock {
                ifNoneMatch.append(request.value(forHTTPHeaderField: "If-None-Match"))
                intervals.append(request.timeoutInterval)
                return mode
            }
        }
        var conditions: [String?] { lock.withLock { ifNoneMatch } }
        var timeouts: [TimeInterval] { lock.withLock { intervals } }
    }
    static let state = State()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard request.url?.path.hasPrefix("/remote/v1/zotero/pdf/") == true else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL)); return
        }
        switch Self.state.record(request) {
        case .fresh(let data, let etag): stubReply(self, status: 200, body: data, headers: ["ETag": etag, "Content-Type": "application/pdf"])
        case .notModified: stubReply(self, status: 304, body: Data(), headers: ["ETag": request.value(forHTTPHeaderField: "If-None-Match") ?? ""])
        case .offline: client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
        case .status(let status): stubReply(self, status: status, body: Data(#"{"error":"refusé"}"#.utf8))
        }
    }
    override func stopLoading() {}
}

private final class ThumbnailProtocol: URLProtocol, @unchecked Sendable {
    /// `current` has the route; an older Mac answers a bare 404 or its web page.
    enum Mac { case current, bare404, webPage }
    final class State: @unchecked Sendable {
        private let lock = NSLock()
        private var image = Data()
        private var mac = Mac.current
        private var paths: [String] = []
        private var thumbQueries: [String] = []
        func reset(png: Data, mac: Mac) { lock.withLock { image = png; self.mac = mac; paths = []; thumbQueries = [] } }
        func record(_ url: URL?) -> (png: Data, mac: Mac) {
            lock.withLock {
                let path = url?.path ?? ""
                paths.append(path)
                if path.hasPrefix("/remote/v1/thumb/") { thumbQueries.append(url?.query ?? "") }
                return (image, mac)
            }
        }
        func count(_ path: String) -> Int { lock.withLock { paths.filter { $0 == path }.count } }
        var queries: [String] { lock.withLock { thumbQueries } }
    }
    static let state = State()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url?.path ?? ""
        let current = Self.state.record(request.url)
        if path.hasPrefix("/remote/v1/thumb/") {
            switch current.mac {
            case .bare404: stubReply(self, status: 404, body: Data())
            case .webPage: stubReply(self, status: 200, body: Data("<!doctype html><title>Atelier</title>".utf8), headers: ["Content-Type": "text/html"])
            case .current:
                if path.hasSuffix("/f_none") {
                    stubReply(self, status: 404, body: Data(#"{"error":"Aperçu indisponible","code":"thumbnail_unavailable"}"#.utf8))
                } else if path.hasSuffix("/f_busy") {
                    stubReply(self, status: 503, body: Data(#"{"error":"Aperçus en cours de préparation, réessayez","code":"thumbnail_busy"}"#.utf8))
                } else {
                    stubReply(self, status: 200, body: current.png, headers: ["Content-Type": "image/png", "ETag": "W/\"t480-1\""])
                }
            }
        } else if path == "/remote/v1/gallery/p" {
            let listing = #"{"items":[{"fileId":"f_1","name":"a.png","size":3,"ext":"png","kind":"figure","modifiedAt":1727000000,"etag":"3-1727000000","folder":"_archives/old","archive":true},{"fileId":"f_2","name":"b.png","size":4,"modifiedAt":1727000100},{"fileId":"f_3","name":"c.png","size":5,"modifiedAt":null}]}"#
            stubReply(self, status: 200, body: Data(listing.utf8), headers: ["Content-Type": "application/json"])
        } else if path.hasPrefix("/remote/v1/file/") {
            stubReply(self, status: 200, body: Data("full file".utf8))
        } else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
        }
    }
    override func stopLoading() {}
}

/// Answers the routes it was given, and a bare 404 to the others.
private final class RoutesProtocol: URLProtocol, @unchecked Sendable {
    final class State: @unchecked Sendable {
        private let lock = NSLock()
        private var routes: [String: (status: Int, body: String)] = [:]
        private var paths: [String] = []
        func reset(_ routes: [String: (Int, String)]) { lock.withLock { self.routes = routes.mapValues { (status: $0.0, body: $0.1) }; paths = [] } }
        func answer(_ path: String) -> (status: Int, body: String) { lock.withLock { paths.append(path); return routes[path] ?? (status: 404, body: "") } }
        func count(_ path: String) -> Int { lock.withLock { paths.filter { $0 == path }.count } }
    }
    static let state = State()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let answer = Self.state.answer(request.url?.path ?? "")
        stubReply(self, status: answer.status, body: Data(answer.body.utf8), headers: ["Content-Type": "application/json"])
    }
    override func stopLoading() {}
}

/// A Mac with a project of so many files, that gives them page after page.
private final class ListingProtocol: URLProtocol, @unchecked Sendable {
    final class State: @unchecked Sendable {
        private let lock = NSLock()
        private var files = 0, refusals: [Int] = [], held: Int?, waiting: [() -> Void] = []
        private var asked: [(query: [String: String], tag: String?)] = []
        /// `holding`: this request, counted from one, is answered after `release`.
        func reset(files: Int, refusals: [Int] = [], holding held: Int? = nil) {
            lock.withLock { self.files = files; self.refusals = refusals; self.held = held; waiting = []; asked = [] }
        }
        var queries: [[String: String]] { lock.withLock { asked.map(\.query) } }
        var tags: [String?] { lock.withLock { asked.map(\.tag) } }
        func release() {
            let ready = lock.withLock { () -> [() -> Void] in held = nil; defer { waiting = [] }; return waiting }
            ready.forEach { $0() }
        }
        func answer(_ request: URLRequest, reply: @escaping (Int, String) -> Void) {
            let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let query = Dictionary(items.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { first, _ in first })
            let tag = request.value(forHTTPHeaderField: "If-None-Match")
            let now = lock.withLock { () -> (() -> Void)? in
                asked.append((query, tag))
                let send: () -> Void
                if !refusals.isEmpty {
                    let status = refusals.removeFirst()
                    send = { reply(status, status == 503 ? #"{"error":"Atelier lit encore ce projet."}"# : #"{"error":"trop de requêtes"}"#) }
                } else if tag == "\"tag\"" { send = { reply(304, "") } }
                else {
                    let start = Int(query["offset"] ?? "") ?? 0, end = min(files, start + (Int(query["limit"] ?? "") ?? 500))
                    let page = (start..<end).map { #"{"fileId":"f\#($0)","name":"\#($0).png","size":3}"# }.joined(separator: ",")
                    let next = end < files ? #","nextOffset":\#(end)"# : ""
                    send = { reply(200, #"{"items":[\#(page)],"snapshot":"s"\#(next)}"#) }
                }
                if asked.count == held { waiting.append(send); return nil }
                return send
            }
            now?()
        }
    }
    static let state = State()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.state.answer(request) { status, body in
            stubReply(self, status: status, body: Data(body.utf8), headers: ["Content-Type": "application/json", "ETag": "\"tag\""])
        }
    }
    override func stopLoading() {}
}

private final class NotifyProtocol: URLProtocol, @unchecked Sendable {
    enum Mode { case current, missing, webPage }
    /// The Mac's settings as far as the stub keeps them.
    struct Settings { var enabled = false; var topic = false }
    final class State: @unchecked Sendable {
        private let lock = NSLock()
        private var mode = Mode.current
        private var bodies: [[String: Any]] = []
        private var settings = Settings()
        private var tests = 0
        func reset(_ mode: Mode) { lock.withLock { self.mode = mode; bodies = []; settings = Settings(); tests = 0 } }
        var current: Mode { lock.withLock { mode } }
        var saved: Settings { lock.withLock { settings } }
        /// Applies a POST as the Mac does; nil once six test alerts were sent.
        func apply(_ body: [String: Any]) -> Settings? {
            lock.withLock { () -> Settings? in
                bodies.append(body)
                let test = body["test"] as? Bool == true
                if test {
                    tests += 1
                    if tests > 6 { return nil }
                }
                if let on = body["enabled"] as? Bool { settings.enabled = on }
                // A topic appears on first enable or first test alert.
                if settings.enabled || test { settings.topic = true }
                return settings
            }
        }
        var posted: [[String: Any]] { lock.withLock { bodies } }
    }
    static let state = State()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard request.url?.path == "/remote/v1/notify" else { client?.urlProtocol(self, didFailWithError: URLError(.badURL)); return }
        let posting = request.httpMethod == "POST"
        switch Self.state.current {
        case .missing: stubReply(self, status: posting ? 405 : 404, body: Data())
        case .webPage: stubReply(self, status: posting ? 405 : 200, body: Data("<!doctype html><title>Atelier</title>".utf8), headers: ["Content-Type": "text/html"])
        case .current:
            var settings = Self.state.saved
            if posting, let stream = request.httpBodyStream {
                stream.open(); defer { stream.close() }
                var data = Data(); var buffer = [UInt8](repeating: 0, count: 4096)
                while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; data.append(buffer, count: count) }
                let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
                guard let applied = Self.state.apply(body) else {
                    stubReply(self, status: 429, body: Data(#"{"error":"trop de requêtes","code":"rate_limited"}"#.utf8), headers: ["Content-Type": "application/json"])
                    return
                }
                settings = applied
            }
            let topic = settings.topic ? #""atelier-7f3a""# : "null"
            let link = settings.topic ? #""https://ntfy.sh/atelier-7f3a""# : "null"
            let reply = #"{"enabled":\#(settings.enabled),"server":"https://ntfy.sh","topic":\#(topic),"subscribeUrl":\#(link),"onlyWhenAway":true,"preview":false}"#
            stubReply(self, status: 200, body: Data(reply.utf8), headers: ["Content-Type": "application/json"])
        }
    }
    override func stopLoading() {}
}
