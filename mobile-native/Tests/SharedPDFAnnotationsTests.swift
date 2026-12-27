import XCTest
import PDFKit
import UIKit
@testable import AtelierUI

final class SharedPDFAnnotationsTests: XCTestCase {
    private let json = #"{"id":"mac-1","page":1,"rects":[[0.1,0.2,0.3,0.05]],"kind":"hl","color":"rgba(255,213,74,.40)","text":"passage","note":"note du Mac"}"#
    private func mark() throws -> SharedPDFMark { try JSONDecoder().decode(SharedPDFMark.self, from: Data(json.utf8)) }
    private func page() -> PDFPage {
        let image = UIGraphicsImageRenderer(size: CGSize(width: 400, height: 600)).image { context in
            UIColor.white.setFill(); context.fill(CGRect(x: 0, y: 0, width: 400, height: 600))
        }
        let page = PDFPage(image: image)!
        page.setBounds(CGRect(x: 0, y: 0, width: 500, height: 700), for: .mediaBox)
        page.setBounds(CGRect(x: 10, y: 20, width: 400, height: 600), for: .cropBox)
        return page
    }
    func testNormalizedRectanglesRespectCropOriginAndRotations() throws {
        let page = page()
        let expected = [CGRect(x: 50, y: 470, width: 120, height: 30),
                        CGRect(x: 90, y: 80, width: 20, height: 180),
                        CGRect(x: 250, y: 140, width: 120, height: 30),
                        CGRect(x: 310, y: 380, width: 20, height: 180)]
        for (index, rotation) in [0, 90, 180, 270].enumerated() {
            page.rotation = rotation
            let actual = try XCTUnwrap(SharedPDFMark.bounds([0.1, 0.2, 0.3, 0.05], on: page))
            XCTAssertEqual(actual.minX, expected[index].minX, accuracy: 0.001)
            XCTAssertEqual(actual.minY, expected[index].minY, accuracy: 0.001)
            XCTAssertEqual(actual.width, expected[index].width, accuracy: 0.001)
            XCTAssertEqual(actual.height, expected[index].height, accuracy: 0.001)
        }
        XCTAssertNil(SharedPDFMark.bounds([.nan, 0, 0.1, 0.1], on: page))
        XCTAssertNil(SharedPDFMark.bounds([0, 0, -1, 0.1], on: page))
    }
    @MainActor func testRemoteRefreshNeverReplacesLocalOrEmbeddedMarks() throws {
        let document = PDFDocument(); let page = page(); document.insert(page, at: 0)
        let embedded = PDFAnnotation(bounds: CGRect(x: 0, y: 0, width: 10, height: 10), forType: .text, withProperties: nil)
        page.addAnnotation(embedded)
        let local = PDFMark(id: UUID(), documentKey: "local", fileName: "p.pdf", text: "local", regions: [.init(page: 0, bounds: CGRect(x: 1, y: 1, width: 20, height: 10))], style: .underline, note: "iPhone", createdAt: Date())
        PDFAnnotations.apply([local], to: document)
        let originalCount = page.annotations.count
        SharedPDFAnnotations.apply([try mark()], to: document)
        SharedPDFAnnotations.apply([try mark()], to: document)
        XCTAssertEqual(page.annotations.count, originalCount + 1)
        XCTAssertEqual(page.annotations.last?.contents, "note du Mac")
        PDFAnnotations.apply([local], to: document)
        XCTAssertEqual(page.annotations.count, originalCount + 1)
        SharedPDFAnnotations.apply([], to: document)
        XCTAssertEqual(page.annotations.count, originalCount)
        XCTAssertTrue(page.annotations.contains(embedded))
    }
    @MainActor func testCacheSurvivesRestartAndSeparatesServerAttachmentAndPDF() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let key = SharedPDFAnnotations.key(server: "mac-a", attachment: "PDF00001", fingerprint: "v1")
        let store = SharedPDFAnnotations(directory: dir)
        try store.replace([try mark()], for: key)
        XCTAssertEqual(SharedPDFAnnotations(directory: dir).marks(for: key), [try mark()])
        XCTAssertTrue(store.marks(for: SharedPDFAnnotations.key(server: "mac-b", attachment: "PDF00001", fingerprint: "v1")).isEmpty)
        XCTAssertTrue(store.marks(for: SharedPDFAnnotations.key(server: "mac-a", attachment: "PDF00002", fingerprint: "v1")).isEmpty)
        XCTAssertTrue(store.marks(for: SharedPDFAnnotations.key(server: "mac-a", attachment: "PDF00001", fingerprint: "v2")).isEmpty)
        try store.replace([], for: key)
        XCTAssertTrue(SharedPDFAnnotations(directory: dir).marks(for: key).isEmpty)
    }
    @MainActor func testOfflineReaderKeepsOnlyItsActiveSnapshotAndReloadsAfterClose() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let reader = SharedPDFAnnotations(directory: dir)
        let writer = SharedPDFAnnotations(directory: dir)
        let first = SharedPDFAnnotations.key(server: "mac", attachment: "PDF00001", fingerprint: "v1")
        let second = SharedPDFAnnotations.key(server: "mac", attachment: "PDF00002", fingerprint: "v1")
        let original = try mark()
        try writer.replace([original], for: first)
        reader.prepareReader(for: first)
        try writer.replace([], for: first)
        XCTAssertEqual(reader.marks(for: first), [original])
        reader.prepareReader(for: second)
        XCTAssertTrue(reader.marks(for: first).isEmpty)
        try writer.replace([original], for: second)
        XCTAssertTrue(reader.marks(for: second).isEmpty)
        reader.releaseReaderCache()
        reader.prepareReader(for: second)
        XCTAssertEqual(reader.marks(for: second), [original])
    }

    @MainActor func testRotatedMarkupKeepsTextOrientation() throws {
        let document = PDFDocument(), page = page(); page.rotation = 90; document.insert(page, at: 0)
        let mark = try JSONDecoder().decode(SharedPDFMark.self, from: Data(json.replacingOccurrences(of: "\"hl\"", with: "\"ul\"").utf8))
        SharedPDFAnnotations.apply([mark], to: document)
        let annotation = try XCTUnwrap(page.annotations.first { $0.userName == "Atelier Mac mac-1" })
        let points = try XCTUnwrap(annotation.quadrilateralPoints?.map(\.cgPointValue))
        XCTAssertEqual(points.count, 4)
        XCTAssertEqual(points[0].x, points[1].x, accuracy: 0.001)
        XCTAssertGreaterThan(points[1].y, points[0].y)
        XCTAssertEqual(points[0].y, points[2].y, accuracy: 0.001)
        XCTAssertGreaterThan(points[2].x, points[0].x)
    }
    @MainActor func testOldRefreshCannotReplaceNewerSnapshotOrAnotherDocument() async throws {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [AuditDelayedProtocol.self]
        let workspace = WorkspaceModel()
        workspace.gallery = GalleryModel(address: URL(string: "https://mac.test")!, token: "fixture", session: URLSession(configuration: config))
        workspace.sharedPDFAnnotations = SharedPDFAnnotations(directory: nil)
        workspace.currentArticle = LibraryArticle(key: "ARTICLE1", title: "Paper", creators: "Author", year: "2020", publication: "", hasPdf: true, pdfKey: "PDF00001", pdfFile: "p.pdf")
        let first = expectation(description: "first refresh")
        AuditDelayedProtocol.state.prepare(first)
        let old = Task { await workspace.refreshSharedPDFAnnotations() }
        await fulfillment(of: [first], timeout: 5)
        let second = expectation(description: "second refresh")
        AuditDelayedProtocol.state.expect(second)
        let new = Task { await workspace.refreshSharedPDFAnnotations() }
        await fulfillment(of: [second], timeout: 5)
        AuditDelayedProtocol.state.respond(1, body: #"{"attachmentKey":"PDF00001","fileName":"p.pdf","annots":[]}"#)
        await new.value
        AuditDelayedProtocol.state.respond(0, body: "{\"attachmentKey\":\"PDF00001\",\"fileName\":\"p.pdf\",\"annots\":[\(json)]}")
        await old.value
        XCTAssertTrue(workspace.documentSharedPDFMarks.isEmpty)
        XCTAssertNil(workspace.sharedPDFAnnotationsError)

        let third = expectation(description: "third refresh")
        AuditDelayedProtocol.state.expect(third)
        let stale = Task { await workspace.refreshSharedPDFAnnotations() }
        await fulfillment(of: [third], timeout: 5)
        workspace.currentArticle = nil
        AuditDelayedProtocol.state.respond(2, body: "{\"attachmentKey\":\"PDF00001\",\"fileName\":\"p.pdf\",\"annots\":[\(json)]}")
        await stale.value
        XCTAssertTrue(workspace.documentSharedPDFMarks.isEmpty)
        XCTAssertFalse(workspace.pdfDocument?.page(at: 0)?.annotations.contains { $0.userName == "Atelier Mac mac-1" } == true)
    }

    @MainActor func testFetchAppliesMacMarksAndKeepsCacheOnFailure() async throws {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [SharedMarksProtocol.self]
        let workspace = WorkspaceModel()
        workspace.gallery = GalleryModel(address: URL(string: "https://mac.test")!, token: "fixture", session: URLSession(configuration: config))
        workspace.sharedPDFAnnotations = SharedPDFAnnotations(directory: nil)
        workspace.pdfAnnotations = PDFAnnotations(directory: nil)
        workspace.currentArticle = LibraryArticle(key: "ARTICLE1", title: "Paper", creators: "Author", year: "2020", publication: "", hasPdf: true, pdfKey: "PDF00001", pdfFile: "p.pdf")
        await workspace.refreshSharedPDFAnnotations()
        XCTAssertNil(workspace.sharedPDFAnnotationsError)
        XCTAssertEqual(workspace.documentSharedPDFMarks.count, 1)
        XCTAssertTrue(workspace.pdfDocument?.page(at: 0)?.annotations.contains { $0.userName == "Atelier Mac mac-1" } == true)
        // Same attachment identity, unavailable filename endpoint: cached marks must stay.
        workspace.currentArticle = LibraryArticle(key: "ARTICLE1", title: "Paper", creators: "Author", year: "2020", publication: "", hasPdf: true, pdfKey: "PDF00001", pdfFile: "offline.pdf")
        await workspace.refreshSharedPDFAnnotations()
        XCTAssertNotNil(workspace.sharedPDFAnnotationsError)
        XCTAssertEqual(workspace.documentSharedPDFMarks.count, 1)
    }

    func testMacFractionsInvertNormalizedRectanglesForAllRotations() throws {
        let page = page()
        for rotation in [0, 90, 180, 270] {
            page.rotation = rotation
            let bounds = try XCTUnwrap(SharedPDFMark.bounds([0.1, 0.2, 0.3, 0.05], on: page))
            let back = try XCTUnwrap(SharedPDFMark.fraction(bounds, on: page))
            for (value, expected) in zip(back, [0.1, 0.2, 0.3, 0.05]) { XCTAssertEqual(value, expected, accuracy: 0.0001) }
        }
        page.rotation = 0
        XCTAssertNil(SharedPDFMark.fraction(CGRect(x: 10, y: 20, width: 0, height: 5), on: page))
        XCTAssertNil(SharedPDFMark.fraction(CGRect(x: -500, y: 20, width: 100, height: 5), on: page))
    }
    @MainActor func testOnlyTheVersionSentIsConfirmedAndRemovalsSurviveRestart() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = PDFAnnotations(directory: folder)
        var mark = PDFMark(id: UUID(), documentKey: "local-pdf:v1", fileName: "p.pdf", text: "passage", regions: [.init(page: 0, bounds: CGRect(x: 20, y: 20, width: 40, height: 10))], style: .highlight, note: "", createdAt: Date())
        try store.save(mark)
        XCTAssertEqual(store.pendingForMac(documentKey: "local-pdf:v1").marks, [mark])
        let sent = mark
        mark.note = "modifiée pendant l’envoi"; try store.save(mark)
        try store.confirmSentToMac([sent], removals: [])
        XCTAssertEqual(store.pendingForMac(documentKey: "local-pdf:v1").marks, [mark])
        try store.confirmSentToMac([mark], removals: [])
        XCTAssertTrue(store.pendingForMac(documentKey: "local-pdf:v1").marks.isEmpty)
        XCTAssertEqual(PDFAnnotations(directory: folder).entries.first?.sentToMac, true)
        try store.remove(mark.id, tellMac: true)
        XCTAssertTrue(store.isLocal(mark.id))
        let restarted = PDFAnnotations(directory: folder)
        XCTAssertEqual(restarted.pendingForMac(documentKey: "local-pdf:v1").removals.map(\.id), [mark.id])
        try restarted.confirmSentToMac([], removals: [mark.id])
        XCTAssertFalse(PDFAnnotations(directory: folder).isLocal(mark.id))
    }
    @MainActor func testPendingMarksGoToTheMacAndTheirCopyIsNotShownTwice() async throws {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [PhoneMarksProtocol.self]
        let workspace = WorkspaceModel()
        workspace.gallery = GalleryModel(address: URL(string: "https://mac.test")!, token: "fixture", session: URLSession(configuration: config))
        workspace.sharedPDFAnnotations = SharedPDFAnnotations(directory: nil)
        workspace.pdfAnnotations = PDFAnnotations(directory: nil)
        workspace.currentArticle = LibraryArticle(key: "ARTICLE1", title: "Paper", creators: "Author", year: "2020", publication: "", hasPdf: true, pdfKey: "PDF00001", pdfFile: "p.pdf")
        let page = try XCTUnwrap(workspace.pdfDocument?.page(at: 0))
        let bounds = try XCTUnwrap(SharedPDFMark.bounds([0.1, 0.2, 0.3, 0.05], on: page))
        let mark = PDFMark(id: UUID(uuidString: "DCB00329-A75A-4D9B-BBB1-6B9A42F00A12")!, documentKey: workspace.pdfAnnotationKey, fileName: "p.pdf", text: "passage", regions: [.init(page: 0, bounds: bounds)], style: .underline, note: "à citer", createdAt: Date(), ink: .blue)
        try workspace.pdfAnnotations.save(mark)
        await workspace.sendPDFMarksToMac()
        let body = try XCTUnwrap(PhoneMarksProtocol.state.posted.first)
        let sent = try XCTUnwrap((body["marks"] as? [[String: Any]])?.first)
        XCTAssertEqual(sent["id"] as? String, mark.id.uuidString)
        let annot = try XCTUnwrap((sent["annots"] as? [[String: Any]])?.first)
        XCTAssertEqual(annot["page"] as? Int, 1)
        XCTAssertEqual(annot["kind"] as? String, "ul")
        XCTAssertEqual(annot["memo"] as? String, "à citer")
        XCTAssertEqual(annot["color"] as? String, "rgba(120,170,255,.40)")
        XCTAssertTrue(workspace.pdfAnnotations.pendingForMac(documentKey: workspace.pdfAnnotationKey).marks.isEmpty)
        XCTAssertNil(workspace.sharedPDFAnnotationsError)
        // The Mac now holds the iPhone copy and one mark of its own: only the latter is a Mac mark here.
        XCTAssertEqual(workspace.documentSharedPDFMarks.map(\.id), ["mac-1"])
        await workspace.sendPDFMarksToMac()
        XCTAssertEqual(PhoneMarksProtocol.state.posted.count, 1)
        try workspace.removePDFMark(mark)
        XCTAssertEqual(workspace.documentSharedPDFMarks.map(\.id), ["mac-1"])
    }
    @MainActor func testClosingBeforeTheLastAnnotationStartsSendingDoesNotLoseItOrReopenTheReader() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [SharedMarksProtocol.self]
        let workspace = WorkspaceModel()
        workspace.gallery = GalleryModel(address: URL(string: "https://mac.test")!, token: "fixture", session: URLSession(configuration: config))
        workspace.sharedPDFAnnotations = SharedPDFAnnotations(directory: nil)
        workspace.pdfAnnotations = PDFAnnotations(directory: nil)
        let bytes = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 400, height: 600)).pdfData { $0.beginPage() }
        try workspace.openArtifact(GalleryArtifact(name: "p.pdf"), data: bytes)
        workspace.documentOrigin = .articles
        workspace.currentArticle = LibraryArticle(key: "ARTICLE1", title: "Paper", creators: "Author", year: "2020", publication: "", hasPdf: true, pdfKey: "PDF00001", pdfFile: "p.pdf")
        let key = workspace.pdfAnnotationKey
        let mark = PDFMark(id: UUID(), documentKey: key, fileName: "p.pdf", text: "passage",
                           regions: [.init(page: 0, bounds: CGRect(x: 10, y: 30, width: 40, height: 12))],
                           style: .underline, note: "à citer", createdAt: Date(), ink: .blue)
        try workspace.pdfAnnotations.save(mark)
        workspace.returnToDocumentList()
        XCTAssertNil(workspace.pdfDocument)
        XCTAssertEqual(workspace.pdfAnnotations.pendingForMac(documentKey: key).marks.count, 1)
        await workspace.sendPDFMarksToMac()
        XCTAssertNil(workspace.sharedPDFAnnotationsError)
        XCTAssertTrue(workspace.pdfAnnotations.pendingForMac(documentKey: key).marks.isEmpty)
        XCTAssertNil(workspace.pdfDocument)
        XCTAssertEqual(workspace.surface, .articles)
    }

    @MainActor func testDeletionQueuedDuringSendIsConfirmedEvenAfterTheReaderCloses() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [AuditDelayedProtocol.self]
        let workspace = WorkspaceModel()
        workspace.gallery = GalleryModel(address: URL(string: "https://mac.test")!, token: "fixture", session: URLSession(configuration: config))
        workspace.sharedPDFAnnotations = SharedPDFAnnotations(directory: folder)
        workspace.pdfAnnotations = PDFAnnotations(directory: nil)
        let bytes = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 400, height: 600)).pdfData { $0.beginPage() }
        try workspace.openArtifact(GalleryArtifact(name: "p.pdf"), data: bytes)
        workspace.documentOrigin = .articles
        workspace.currentArticle = LibraryArticle(key: "ARTICLE1", title: "Paper", creators: "Author", year: "2020",
                                                  publication: "", hasPdf: true, pdfKey: "PDF00001", pdfFile: "p.pdf")
        let key = workspace.pdfAnnotationKey
        let cacheKey = try XCTUnwrap(workspace.sharedPDFAnnotationKey)
        let mark = PDFMark(id: UUID(), documentKey: key, fileName: "p.pdf", text: "passage",
                           regions: [.init(page: 0, bounds: CGRect(x: 10, y: 30, width: 40, height: 12))],
                           style: .underline, note: "à citer", createdAt: Date())
        let phone = json.replacingOccurrences(of: "mac-1", with: "iphone-\(mark.id.uuidString)-p1")
        try workspace.pdfAnnotations.save(mark)
        try workspace.sharedPDFAnnotations.replace([JSONDecoder().decode(SharedPDFMark.self, from: Data(phone.utf8))], for: cacheKey)
        let first = expectation(description: "POST of the mark")
        AuditDelayedProtocol.state.prepare(first)
        let sending = Task { await workspace.sendPDFMarksToMac() }
        await fulfillment(of: [first], timeout: 5)
        try workspace.pdfAnnotations.remove(mark.id, tellMac: true)
        await workspace.sendPDFMarksToMac()
        workspace.returnToDocumentList()
        XCTAssertNil(workspace.pdfDocument)
        let second = expectation(description: "POST of the deletion after close")
        AuditDelayedProtocol.state.expect(second)
        AuditDelayedProtocol.state.respond(0, body: "{\"attachmentKey\":\"PDF00001\",\"fileName\":\"p.pdf\",\"annots\":[\(phone)]}")
        await fulfillment(of: [second], timeout: 5)
        XCTAssertTrue(workspace.pdfAnnotations.isLocal(mark.id))
        AuditDelayedProtocol.state.respond(1, body: #"{"attachmentKey":"PDF00001","fileName":"p.pdf","annots":[]}"#)
        await sending.value
        XCTAssertFalse(workspace.pdfAnnotations.isLocal(mark.id))
        XCTAssertTrue(workspace.pdfAnnotations.pendingForMac(documentKey: key).removals.isEmpty)
        XCTAssertTrue(SharedPDFAnnotations(directory: folder).marks(for: cacheKey).isEmpty)
        XCTAssertNil(workspace.pdfDocument)
        workspace.switchWorkSurface(.articles)
        XCTAssertEqual(workspace.sharedPDFAnnotationKey, cacheKey)
        XCTAssertTrue(workspace.documentSharedPDFMarks.isEmpty)
    }

    @MainActor func testOlderReadCannotRollBackAConfirmedAnnotation() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [AuditDelayedProtocol.self]
        let workspace = WorkspaceModel()
        workspace.gallery = GalleryModel(address: URL(string: "https://mac.test")!, token: "fixture", session: URLSession(configuration: config))
        workspace.sharedPDFAnnotations = SharedPDFAnnotations(directory: nil)
        workspace.pdfAnnotations = PDFAnnotations(directory: nil)
        workspace.currentArticle = LibraryArticle(key: "ARTICLE1", title: "Paper", creators: "Author", year: "2020",
                                                  publication: "", hasPdf: true, pdfKey: "PDF00001", pdfFile: "p.pdf")
        let read = expectation(description: "GET before the edit")
        AuditDelayedProtocol.state.prepare(read)
        let refreshing = Task { await workspace.refreshSharedPDFAnnotations() }
        await fulfillment(of: [read], timeout: 5)
        let page = try XCTUnwrap(workspace.pdfDocument?.page(at: 0))
        let bounds = try XCTUnwrap(SharedPDFMark.bounds([0.1, 0.2, 0.3, 0.05], on: page))
        let mark = PDFMark(id: UUID(), documentKey: workspace.pdfAnnotationKey, fileName: "p.pdf", text: "passage",
                           regions: [.init(page: 0, bounds: bounds)], style: .underline, note: "à citer", createdAt: Date())
        try workspace.pdfAnnotations.save(mark)
        let saved = expectation(description: "POST before the old GET completes")
        AuditDelayedProtocol.state.expect(saved)
        let saving = Task { await workspace.sendPDFMarksToMac() }
        await fulfillment(of: [saved], timeout: 5)
        AuditDelayedProtocol.state.respond(1, body: "{\"attachmentKey\":\"PDF00001\",\"fileName\":\"p.pdf\",\"annots\":[\(json)]}")
        await saving.value
        AuditDelayedProtocol.state.respond(0, body: #"{"attachmentKey":"PDF00001","fileName":"p.pdf","annots":[]}"#)
        await refreshing.value
        XCTAssertEqual(workspace.documentSharedPDFMarks.map(\.id), ["mac-1"])
        XCTAssertTrue(page.annotations.contains { $0.userName == "Atelier Mac mac-1" })
    }

    @MainActor func testMacPersonalNoteIsShownAndCachesWithoutItStillDecode() throws {
        let personal = try JSONDecoder().decode(SharedPDFMark.self, from: Data(#"{"id":"mac-2","page":1,"rects":[[0.1,0.2,0.3,0.05]],"kind":"hl","text":"passage","note":"texte du chat","memo":"ma note"}"#.utf8))
        XCTAssertEqual(personal.memo, "ma note")
        XCTAssertEqual(personal.displayNote, "ma note")
        let chatOnly = try mark()
        XCTAssertEqual(chatOnly.memo, "")
        XCTAssertEqual(chatOnly.displayNote, "note du Mac")
        // A cache file written before the memo was decoded.
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try Data("[\(json)]".utf8).write(to: dir.appendingPathComponent("old.json"))
        XCTAssertEqual(SharedPDFAnnotations(directory: dir).marks(for: "old"), [chatOnly])
        // The memo survives the phone's own cache.
        try SharedPDFAnnotations(directory: dir).replace([personal], for: "new")
        XCTAssertEqual(SharedPDFAnnotations(directory: dir).marks(for: "new").first?.memo, "ma note")
        // PDFKit shows the personal note, else the chat text, else the passage.
        let document = PDFDocument(); document.insert(page(), at: 0)
        let bare = try JSONDecoder().decode(SharedPDFMark.self, from: Data(#"{"id":"mac-3","page":1,"rects":[[0.1,0.5,0.3,0.05]],"text":"seul passage"}"#.utf8))
        SharedPDFAnnotations.apply([personal, chatOnly, bare], to: document)
        let annotations = document.page(at: 0)?.annotations ?? []
        XCTAssertEqual(annotations.first { $0.userName == "Atelier Mac mac-2" }?.contents, "ma note")
        XCTAssertEqual(annotations.first { $0.userName == "Atelier Mac mac-1" }?.contents, "note du Mac")
        XCTAssertEqual(annotations.first { $0.userName == "Atelier Mac mac-3" }?.contents, "seul passage")
    }
    func testMacColourNamesAndMissingColourUseTheMacTints() throws {
        func components(_ color: String?) throws -> [CGFloat] {
            let colour = color.map { #","color":"\#($0)""# } ?? ""
            let mark = try JSONDecoder().decode(SharedPDFMark.self, from: Data(#"{"id":"c","page":1,"kind":"hl"\#(colour)}"#.utf8))
            var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
            XCTAssertTrue(mark.uiColor.getRed(&red, green: &green, blue: &blue, alpha: &alpha))
            return [red * 255, green * 255, blue * 255, alpha * 255]
        }
        let violet = try components("violet"), missing = try components(nil), rgba = try components("rgba(255,160,80,.40)")
        let expected: [CGFloat] = [185, 150, 255, 102, 255, 213, 74, 102, 255, 160, 80, 102]
        XCTAssertEqual(violet.count + missing.count + rgba.count, expected.count)
        for (actual, wanted) in zip(violet + missing + rgba, expected) { XCTAssertEqual(actual, wanted, accuracy: 0.5) }
    }
}

private final class PhoneMarksProtocol: URLProtocol, @unchecked Sendable {
    final class State: @unchecked Sendable {
        private let lock = NSLock()
        private var bodies: [[String: Any]] = []
        var posted: [[String: Any]] { lock.withLock { bodies } }
        func record(_ body: [String: Any]) { lock.withLock { bodies.append(body) } }
    }
    static let state = State()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        if request.httpMethod == "POST", let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var data = Data(); var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; data.append(buffer, count: count) }
            if let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { Self.state.record(body) }
        }
        let body = #"{"attachmentKey":"PDF00001","fileName":"p.pdf","annots":[{"id":"iphone-dcb00329-a75a-4d9b-bbb1-6b9a42f00a12-p1","page":1,"rects":[[0.1,0.2,0.3,0.05]],"kind":"ul","text":"passage","note":"","by":"iphone"},{"id":"mac-1","page":1,"rects":[[0.1,0.5,0.3,0.05]],"kind":"hl","text":"Mac","note":""}]}"#
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type":"application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8)); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class SharedMarksProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let online = request.url?.path == "/remote/v1/zotero/annotations/PDF00001" && request.url?.query == "file=p.pdf"
        let body = #"{"attachmentKey":"PDF00001","fileName":"p.pdf","annots":[{"id":"mac-1","page":1,"rects":[[0.1,0.2,0.3,0.05]],"kind":"ul","text":"passage","note":"Mac"}]}"#
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: online ? 200 : 503, httpVersion: nil, headerFields: ["Content-Type":"application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8)); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
