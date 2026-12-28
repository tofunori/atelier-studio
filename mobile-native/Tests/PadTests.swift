import XCTest
@testable import AtelierUI

/// The iPad: two sides, and what each place moves.
final class PadTests: XCTestCase {
    @MainActor private func workspace() -> WorkspaceModel {
        let workspace = WorkspaceModel()
        workspace.path = WorkspacePath(tab: .home, routes: [])
        workspace.enterPad()
        return workspace
    }
    @MainActor private func text(_ name: String) -> GalleryArtifact { GalleryArtifact(name: name, data: Data(name.utf8)) }

    @MainActor func testAChatAndADocumentShowTogether() throws {
        let workspace = workspace()
        XCTAssertTrue(workspace.shows(.home)); XCTAssertTrue(workspace.shows(.gallery))
        let file = text("notes.md")
        try workspace.openArtifact(file, data: file.data!)
        XCTAssertTrue(workspace.shows(.home)); XCTAssertTrue(workspace.shows(.document)); XCTAssertFalse(workspace.shows(.gallery))
        workspace.surface = .chat
        XCTAssertEqual(workspace.surface, .chat)
        XCTAssertTrue(workspace.shows(.chat)); XCTAssertTrue(workspace.shows(.document)); XCTAssertFalse(workspace.shows(.home))
        workspace.select(.home)
        XCTAssertEqual(workspace.pad?.talk, .home)
        XCTAssertEqual(workspace.pad?.work.routes, [.document])
    }

    @MainActor func testThePhoneStillShowsOnePlaceAtATime() throws {
        let workspace = WorkspaceModel()
        let file = text("notes.md")
        try workspace.openArtifact(file, data: file.data!)
        workspace.surface = .chat
        XCTAssertFalse(workspace.shows(.document))
        XCTAssertTrue(workspace.openFiles.isEmpty)
        XCTAssertNil(workspace.pad)
    }

    @MainActor func testTheWorkKeepsItsWayBackWhileTheChatMoves() {
        let workspace = workspace()
        workspace.select(.files); workspace.open(.folder("figures"))
        workspace.surface = .chat
        workspace.open(.folder("figures/explorations"))
        XCTAssertEqual(workspace.pad?.work.routes, [.folder("figures"), .folder("figures/explorations")])
        XCTAssertEqual(workspace.pad?.talk, .chat)
        // The calculations open over the work, and never push the chat away.
        workspace.open(.calculations)
        XCTAssertTrue(workspace.shows(.calculations)); XCTAssertTrue(workspace.shows(.chat))
        workspace.select(.articles)
        XCTAssertEqual(workspace.pad?.work, WorkspacePath(tab: .articles, routes: []))
        XCTAssertEqual(workspace.pad?.talk, .chat)
    }

    @MainActor func testSettingsOpenInASheetAndMoveNothing() {
        let workspace = workspace()
        let before = workspace.pad
        workspace.open(.settings(.pairing))
        XCTAssertEqual(workspace.settingsRequested, .pairing)
        XCTAssertEqual(workspace.pad, before)
        workspace.leavePad(); workspace.settingsRequested = nil
        workspace.open(.settings(.main))
        XCTAssertNil(workspace.settingsRequested)
        XCTAssertEqual(workspace.path.routes, [.settings(.main)])
    }

    @MainActor func testComingFromTheNarrowWindowKeepsBothPlaces() {
        let sides = PadPlaces(WorkspacePath(tab: .articles, routes: [.document, .chat]))
        XCTAssertEqual(sides.talk, .chat)
        XCTAssertEqual(sides.work, WorkspacePath(tab: .articles, routes: [.document]))
        XCTAssertEqual(PadPlaces(WorkspacePath(tab: .home, routes: [])).work.tab, .files)
    }

    @MainActor func testTheChatIsStillBesideTheWorkOnceTheWindowIsWideAgain() {
        let workspace = workspace()
        workspace.surface = .chat; workspace.select(.articles)
        workspace.leavePad(); workspace.enterPad()
        XCTAssertEqual(workspace.pad?.talk, .chat); XCTAssertEqual(workspace.pad?.work.tab, .articles)
        // Back on the home screen of the narrow window, the home screen is what one sees.
        workspace.leavePad(); workspace.select(.home); workspace.enterPad()
        XCTAssertEqual(workspace.pad?.talk, .home)
    }

    @MainActor func testOpenFilesComeBackWithATouchAndClose() throws {
        let workspace = workspace()
        let first = text("un.md"), second = text("deux.md")
        try workspace.openArtifact(first, data: first.data!)
        workspace.source = "un, corrigé"
        try workspace.openArtifact(second, data: second.data!)
        try workspace.openArtifact(second, data: second.data!)
        XCTAssertEqual(workspace.openFiles.map(\.name), ["un.md", "deux.md"])
        // The list shows, then the same file again without reading the Mac.
        workspace.select(.files)
        XCTAssertFalse(workspace.shows(.document))
        workspace.showFile(workspace.openFiles[1])
        XCTAssertTrue(workspace.shows(.document)); XCTAssertEqual(workspace.source, "deux.md")
        // Closing a file one does not see changes nothing on screen.
        workspace.closeFile(workspace.openFiles[0])
        XCTAssertEqual(workspace.documentID, second.id); XCTAssertTrue(workspace.shows(.document))
        workspace.closeFile(workspace.openFiles[0])
        XCTAssertTrue(workspace.openFiles.isEmpty)
        XCTAssertTrue(workspace.shows(.gallery))
        XCTAssertEqual(workspace.savedDocuments[first.id]?.source, "un, corrigé")
    }

    @MainActor func testAnArticleIsNamedByItsAuthorsAndKeepsNoBytes() throws {
        let workspace = workspace()
        let article = LibraryArticle(key: "ARTICLE1", title: "Dust on ice", creators: "Roy", year: "2024", publication: "", hasPdf: true, pdfKey: "PDF00001", pdfFile: "roy.pdf")
        let item = GalleryArtifact(id: LibraryModel.documentID(article.key), name: "roy.pdf", data: WorkspaceModel.initialPDFData)
        try workspace.openArtifact(item, data: XCTUnwrap(item.data))
        workspace.nameOpenFile(article)
        XCTAssertEqual(workspace.openFiles.first?.article?.key, "ARTICLE1")
        XCTAssertNotEqual(workspace.openFiles.first?.name, "roy.pdf")
        XCTAssertNil(workspace.openFiles.first?.item.data)
    }

    func testTheWindowIsSharedWithoutCrushingASide() {
        let lying = PadMeasures(width: 1376, folded: false, share: 0.5)
        XCTAssertTrue(lying.docks); XCTAssertEqual(lying.chat, 542)
        XCTAssertEqual(PadMeasures(width: 1376, folded: true, share: 0.5).chat, 688)
        let upright = PadMeasures(width: 834, folded: false, share: 0.5)
        XCTAssertFalse(upright.docks); XCTAssertEqual(upright.chat, 417)
        for share in [0, 0.2, 0.5, 0.9, 1] {
            for width: CGFloat in [744, 834, 1080, 1376] {
                let measures = PadMeasures(width: width, folded: false, share: share)
                let left = measures.docks ? PadMeasures.column : 0
                XCTAssertGreaterThanOrEqual(measures.chat, 339, "\(width) \(share)")
                XCTAssertGreaterThanOrEqual(width - left - measures.chat, 359, "\(width) \(share)")
            }
        }
        XCTAssertEqual(lying.share(at: 292 + 542), 0.5, accuracy: 0.001)
        XCTAssertEqual(lying.share(at: 0), 340 / 1084, accuracy: 0.001)
    }

    /// App Store Connect refuses a build without them.
    func testTheAppCarriesWhatAppleAsksFor() throws {
        XCTAssertNotNil(Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
        let plist = try XCTUnwrap(NSDictionary(contentsOf: Bundle.main.bundleURL.appendingPathComponent("Info.plist")))
        let turns = try XCTUnwrap(plist["UISupportedInterfaceOrientations~ipad"] as? [String])
        XCTAssertEqual(turns.count, 4)
        for key in ["CFBundleShortVersionString", "CFBundleVersion"] {
            let number = try XCTUnwrap(plist[key] as? String, key)
            XCTAssertNotNil(number.range(of: #"^[0-9]+(\.[0-9]+){0,2}$"#, options: .regularExpression), "\(key) : \(number)")
        }
    }

    @MainActor func testAFoldedProjectSaysTheMostPressing() {
        let workspace = workspace()
        workspace.chatPreferences = ChatPreferences(defaults: UserDefaults(suiteName: "atelier-pad-test-" + UUID().uuidString)!, now: Date(timeIntervalSince1970: 1_000))
        func thread(_ id: String, _ status: String = "idle", replied: Double? = nil) -> RemoteChatModel.Thread {
            var body: [String: Any] = ["id": id, "title": id, "provider": "claude", "status": status]
            if let replied { body["attention"] = ["requests": [[String: Any]](), "repliedAt": replied * 1000] as [String: Any] }
            return try! JSONDecoder().decode(RemoteChatModel.Thread.self, from: JSONSerialization.data(withJSONObject: body))
        }
        let quiet = thread("a", replied: 500), unread = thread("b", replied: 2_000), running = thread("c", "running")
        XCTAssertEqual(workspace.signal(of: quiet, waiting: []), .quiet)
        XCTAssertEqual(workspace.signal(of: unread, waiting: []), .unread)
        XCTAssertEqual(workspace.signal(of: running, waiting: []), .working)
        XCTAssertEqual(workspace.signal(of: running, waiting: ["c"]), .waiting)
        XCTAssertEqual([quiet, unread, running].map { workspace.signal(of: $0, waiting: []) }.max(), .working)
    }

    @MainActor func testTheColumnRemembersWhatIsUnfolded() throws {
        let suite = "atelier-pad-column-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        // Preferences written before the column: they still read.
        defaults.set(Data(#"{"pinned":["p1"],"hidden":[],"recentOnly":true,"sortByName":false,"showUnassigned":true,"showUnavailable":false,"opened":{}}"#.utf8), forKey: "atelier.sidebar.projects.v1")
        let preferences = SidebarProjectPreferences(defaults: defaults)
        XCTAssertEqual(preferences.settings.pinned, ["p1"])
        XCTAssertNil(preferences.settings.unfolded)
        preferences.settings.unfolded = ["p1", ""]
        XCTAssertEqual(SidebarProjectPreferences(defaults: defaults).settings.unfolded, ["p1", ""])
    }
}
