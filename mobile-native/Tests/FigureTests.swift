import XCTest
@testable import AtelierUI

final class FigureTests: XCTestCase {
    @MainActor private func figure(_ versions: Int = 3) throws -> FigureModel {
        let model = FigureModel()
        model.adopt(GalleryArtifact(name: "fig3_pentes.png", data: Data([1]), fileID: "f3", projectID: "p1"))
        let list = (1...versions).map { ["version": $0, "hash": "h\($0)", "created": Double($0) * 1000, "notes": [String]()] as [String: Any] }
        let data = try JSONSerialization.data(withJSONObject: ["versions": list, "current": versions, "script": NSNull()])
        model.apply(try JSONDecoder().decode(FigureModel.History.self, from: data))
        return model
    }

    @MainActor func testMarksAreNumberedAndASilentOneMovesInsteadOfPilingUp() throws {
        let model = try figure()
        model.add(CGRect(x: 0.1, y: 0.1, width: 0, height: 0))
        model.add(CGRect(x: 0.5, y: 0.5, width: 0.2, height: 0.1))
        XCTAssertEqual(model.marks.count, 1)
        XCTAssertEqual(model.marks[0].name, "Zone 1")
        model.marks[0].text = "Étiquette plus haut"
        model.add(CGRect(x: 0.2, y: 0.3, width: 0, height: 0))
        XCTAssertEqual(model.marks.map(\.name), ["Zone 1", "Point 2"])
        model.finish()
        XCTAssertEqual(model.marks.map(\.number), [1], "A point without a word does not stay")
    }

    @MainActor func testMessageSaysWhereAndFromWhichVersion() throws {
        let model = try figure()
        model.add(CGRect(x: 0.62, y: 0.4, width: 0.16, height: 0.15)); model.marks[0].text = "Étiquette plus haut"
        model.add(CGRect(x: 0.25, y: 0.5, width: 0, height: 0)); model.marks[1].text = "Vérifie ce point"
        XCTAssertEqual(model.message, """
        1. Étiquette plus haut (cadre x 62–78 %, y 40–55 %)
        2. Vérifie ce point (point x 25 %, y 50 %)

        Positions en % de la figure, depuis le coin en haut à gauche.
        """)
        model.clear(); model.shown = 2; model.text = " Repars de celle-ci "
        XCTAssertEqual(model.message, "Repars de celle-ci\n\nÀ partir de la version 2 de la figure.")
        model.shown = 3
        XCTAssertNil(model.older, "The current version is the file as it is")
        XCTAssertEqual(model.message, "Repars de celle-ci")
    }

    @MainActor func testAnOlderVersionGoesToTheChatUnderItsOwnName() throws {
        let model = try figure()
        XCTAssertEqual(model.attachment?.fileID, "f3")
        model.keep(Data([2, 2]), for: "h2"); model.shown = 2
        XCTAssertEqual(model.attachment?.name, "fig3_pentes-v2.png")
        XCTAssertEqual(model.attachment?.data, Data([2, 2]))
        XCTAssertNil(model.attachment?.fileID, "The Mac must not read the current file instead")
    }

    @MainActor func testRemarksAreKeptWithTheVersionOnScreen() throws {
        let model = try figure()
        model.add(CGRect(x: 0.1, y: 0.1, width: 0.2, height: 0.2))
        XCTAssertNil(model.remarks)
        model.marks[0].text = "Trop pâle"; model.shown = 1
        XCTAssertEqual(model.remarks?.hash, "h1")
        XCTAssertEqual(model.remarks?.marks.count, 1)
    }

    @MainActor func testAnotherFigureStartsBlankTheSameOneKeepsItsMarks() throws {
        let model = try figure(), item = try XCTUnwrap(model.item)
        model.add(CGRect(x: 0.1, y: 0.1, width: 0.2, height: 0.2)); model.marks[0].text = "Trop pâle"
        model.adopt(item)
        XCTAssertEqual(model.marks.count, 1)
        model.adopt(GalleryArtifact(name: "fig2.png", fileID: "f2"))
        XCTAssertTrue(model.marks.isEmpty); XCTAssertTrue(model.versions.isEmpty); XCTAssertNil(model.current)
    }

    @MainActor func testSendingGoesToTheChatOfTheSameProjectElseToANewOne() throws {
        let workspace = WorkspaceModel()
        workspace.chat.isPreview = true
        let item = GalleryArtifact(name: "fig3.png", data: Data([1]), fileID: "f3", projectID: "p1")
        let own = RemoteChatModel.Thread(id: "a", title: "A", provider: "claude", model: nil, projectId: "p1", status: "running")
        let other = RemoteChatModel.Thread(id: "b", title: "B", provider: "claude", model: nil, projectId: "p2", status: "idle")
        workspace.chat.threads = [own, other]
        workspace.figure.adopt(item)
        workspace.chat.select(other, workspace: workspace)
        XCTAssertNil(workspace.figureChat(for: item))
        workspace.figure.text = "Refais-la en gris"
        workspace.sendFigure()
        XCTAssertTrue(workspace.newChatRequested)
        XCTAssertEqual(workspace.newChat.text, "Refais-la en gris")
        XCTAssertEqual(workspace.newChat.files.map(\.name), ["fig3.png"])
        XCTAssertEqual(workspace.newChat.project, "p1")
        XCTAssertFalse(workspace.figure.ready, "What was sent leaves the figure")
        workspace.chat.select(own, workspace: workspace)
        XCTAssertEqual(workspace.figureChat(for: item)?.id, "a")
    }
}

final class FilesTests: XCTestCase {
    private func file(_ name: String, _ folder: String = "", age: Double = 0, archive: Bool? = nil) -> GalleryArtifact {
        GalleryArtifact(name: name, folder: folder, archive: archive, modifiedAt: Date(timeIntervalSince1970: 1_000_000 - age))
    }

    func testTheFoldersAreATreeThatCountsWhatIsBelow() {
        let files = ProjectFiles([
            file("trace.py", "figures", age: 1), file("fig1.png", "figures", age: 30), file("figure_2.pdf", "figures/essais", age: 5), file("lisezmoi.md"),
            file("a.png", "fig/x/y", age: 2), file("vieux.tex", "_archives", archive: true)
        ])
        XCTAssertEqual(files.total, 5); XCTAssertEqual(files.archived, 1)
        XCTAssertEqual(files.folders.map(\.path), ["fig", "figures"], "Two folders that share a start are not mixed, and copies have none")
        XCTAssertEqual(files.folders[1].count, 3); XCTAssertEqual(files.folders[1].children.map(\.name), ["essais"])
        XCTAssertEqual(files.folders[0].children.first?.children.first, ProjectFiles.Folder(path: "fig/x/y", count: 1, children: []))
    }
    @MainActor func testTheShelfCountsTheFormatsOfTheFolder() {
        let files = ProjectFiles([file("a.png", "figures", age: 3), file("b.png", "figures", age: 1), file("c.svg", "figures/essais", age: 2), file("d.csv", "resultats"), file("e.zzz", "figures")])
        var filter = GalleryFilterState(formats: ["png"], folder: "figures")
        var content = GalleryShelf.make(files, filter: filter, order: .name)
        XCTAssertEqual(content.count, 2)
        XCTAssertEqual(content.formats.map { "\($0.id) \($0.count)" }, ["png 2", "svg 1", "zzz 1"], "The other formats stay on offer")
        XCTAssertEqual(content.sections.flatMap(\.items).map(\.name), ["a.png", "b.png"])
        filter.formats = ["csv"]
        content = GalleryShelf.make(files, filter: filter, order: .recent)
        XCTAssertEqual(content.count, 0); XCTAssertTrue(content.sections.isEmpty)
        XCTAssertTrue(content.formats.contains { $0.id == "csv" && $0.count == 0 }, "What one chose can be taken back")
    }
    func testFilesAreUnderTheirTime() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Toronto"))
        func day(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 12) -> Date { calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour)) ?? .distantPast }
        let now = day(2026, 12, 29, 9)
        func title(_ date: Date?) -> String { GallerySection.time(date, now: now, calendar: calendar) }
        XCTAssertEqual(title(day(2026, 12, 29, 0)), "Aujourd’hui"); XCTAssertEqual(title(day(2026, 12, 28, 23)), "Cette semaine")
        XCTAssertEqual(title(day(2026, 12, 22)), "Plus tôt en décembre"); XCTAssertEqual(title(day(2026, 11, 30)), "Novembre")
        XCTAssertEqual(title(day(2025, 12, 29)), "Décembre 2025"); XCTAssertEqual(title(nil), "Sans date")
        let items = [day(2026, 12, 29, 8), day(2026, 12, 27), day(2026, 12, 26)].enumerated().map { GalleryArtifact(name: "\($0.offset).png", modifiedAt: $0.element) }
        XCTAssertEqual(GallerySection.arrange(items, by: .recent, now: now, calendar: calendar).map { $0.items.count }, [1, 2])
    }
    func testFilesAreUnderTheFolderTouchedLast() {
        let files = ProjectFiles([file("a.png", "un", age: 9), file("b.png", "deux", age: 1), file("c.png", "un", age: 20), file("d.png", age: 30)])
        let sections = GallerySection.arrange(files.all, by: .folder)
        XCTAssertEqual(sections.map(\.title), ["deux", "un", "Racine du projet"])
        XCTAssertEqual(sections[1].items.map(\.name), ["a.png", "c.png"])
    }
    func testAFileOnTheDeviceSaysItsFirstWords() throws {
        func glimpse(_ text: String, _ ext: String) -> FileGlimpse? { FileGlimpse(local: Data(text.utf8), ext: ext) }
        XCTAssertEqual(glimpse("# Notes\n\n- **Un** point\n", "md"), FileGlimpse(kind: .note, title: "Notes", lines: ["Un point"]))
        XCTAssertEqual(glimpse("région;albédo\nCôte;0,48\n", "csv"), FileGlimpse(kind: .table, rows: [["région", "albédo"], ["Côte", "0,48"]]))
        XCTAssertEqual(glimpse("\\documentclass{article}\n\\begin{document}\n\nLa neige.\n", "tex")?.lines.first, "La neige.")
        XCTAssertEqual(glimpse("\nimport os\n", "py")?.lines.first, "import os")
        XCTAssertNil(glimpse("<html></html>", "html"), "A web page needs the Mac")
        XCTAssertNil(glimpse("a\0b", "txt"))
    }

    @MainActor func testSearchReadsAnExcerptOfTheMac() throws {
        let parts = try JSONDecoder().decode([FoundPart].self, from: Data(#"[["la ",false],["pente",true],["\ntient",false]]"#.utf8))
        XCTAssertEqual(parts, [FoundPart("la "), FoundPart("pente", found: true), FoundPart("\ntient")])
        XCTAssertEqual(String(FoundPart.excerpt(parts).characters), "la pente tient")
    }
    @MainActor func testSearchHoldsEveryWordWhateverTheAccents() {
        let words = SearchModel.words("  ALBEDO  été ")
        XCTAssertEqual(words, ["albedo", "ete"])
        XCTAssertTrue(SearchModel.names("L’albédo de l’Été 2021", hold: words))
        XCTAssertFalse(SearchModel.names("L’albédo de 2021", hold: words))
        XCTAssertFalse(SearchModel.names("tout", hold: []))
    }
    @MainActor func testSearchFindsNamesBeforeTheMacAnswers() {
        let workspace = WorkspaceModel(), model = SearchModel()
        workspace.gallery.remoteItems = [file("pentes.csv"), file("vieilles_pentes.csv", archive: true), file("carte.png")]
        XCTAssertEqual(model.files(["pentes"], in: workspace).map(\.item.name), ["pentes.csv"])
    }
}
