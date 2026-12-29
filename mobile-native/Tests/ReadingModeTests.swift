import XCTest
import PDFKit
import SwiftUI
@testable import AtelierUI

/// The text of an article: what is kept of its page, where one is in it, and
/// what one holds while one reads.
final class ReadingModeTests: XCTestCase {
    typealias Line = PDFReadingExtractor.Line
    private let sheet = CGRect(x: 0, y: 0, width: 460, height: 594)

    // MARK: An article in two columns

    @MainActor private func read(_ data: Data) async throws -> PDFReadingModel {
        let model = PDFReadingModel(), count = try XCTUnwrap(PDFDocument(data: data)).pageCount
        for index in 0..<count { await model.load(page: index, documentID: id, bytes: data, fingerprint: "a") }
        return model
    }
    private let id = UUID()

    @MainActor func testAnArticleInTwoColumnsReadsAsOneText() async throws {
        let model = try await read(ExampleWorkspace.article())
        let pages = try (0..<3).map { try XCTUnwrap(model.content($0, documentID: id, fingerprint: "a")) }
        let blocks = pages.flatMap(\.blocks), texts = blocks.map(\.text)
        XCTAssertEqual(blocks.first?.text, "Glacier albedo and wildfire smoke in western Canada")
        XCTAssertEqual(blocks.first?.title, true)
        XCTAssertEqual(blocks.filter { $0.heading && !$0.title }.map { $0.text.split(separator: " ").joined(separator: " ") },
                       ["1 Introduction", "2 Data and methods", "3 Results", "4 Discussion"])
        // A paragraph goes on in the next column, and on the next page.
        XCTAssertTrue(texts.contains { $0.hasPrefix("The article is set out as follows.") && $0.hasSuffix("in the coming years.") }, texts.joined(separator: "\n"))
        let cut = try XCTUnwrap(blocks.first { $0.text.hasPrefix("The model does not separate") })
        XCTAssertTrue(cut.text.hasSuffix("not as a correction.")); XCTAssertEqual(cut.pages, [1, 2])
        // Neither the name of the article at the head of each page nor its number.
        XCTAssertFalse(texts.contains { $0.contains("Exemple et al.") || $0 == "2" })
    }
    @MainActor func testItsFigureItsTableAndItsEquationStayPictures() async throws {
        let model = try await read(ExampleWorkspace.article())
        let first = try XCTUnwrap(model.content(0, documentID: id, fingerprint: "a")).blocks
        let second = try XCTUnwrap(model.content(1, documentID: id, fingerprint: "a")).blocks
        let equation = try XCTUnwrap(first.firstIndex { $0.visual?.kind == .equation })
        XCTAssertEqual(first[equation].visual?.number, "(1)"); XCTAssertEqual(first[equation].visual?.inked, true)
        XCTAssertTrue(first[equation - 1].text.hasPrefix("The energy available for melt"), first[equation - 1].text)
        XCTAssertTrue(first[equation + 1].text.hasPrefix("where"), first[equation + 1].text)
        let figure = try XCTUnwrap(second.firstIndex { $0.visual?.kind == .figure }), table = try XCTUnwrap(second.firstIndex { $0.visual?.kind == .table })
        XCTAssertEqual(second[figure].visual?.figure, "1"); XCTAssertEqual(second[figure].visual?.inked, false)
        XCTAssertGreaterThan(second[figure].visual?.bounds.minX ?? 0, 222)
        XCTAssertEqual(second[figure + 1].label, "Figure 1.".count)
        XCTAssertEqual(second[table].visual?.figure, "t1"); XCTAssertEqual(second[table].visual?.inked, true)
        XCTAssertTrue(second[table + 1].text.hasPrefix("Table 1. Summer means")); XCTAssertEqual(second[table + 1].label, "Table 1.".count)
        XCTAssertFalse(second.contains { $0.text.contains("Elevation") || $0.text.contains("1120") })
        // No drawing is wider than its column.
        for block in first + second { if let size = block.visual?.size { XCTAssertLessThan(size.width, 200, block.visual?.label ?? "") } }
    }

    // MARK: Where one is

    @MainActor func testAPlaceOfTheTextIsFoundAgainFromThePage() async throws {
        let model = try await read(ExampleWorkspace.article())
        let rows = model.rows(pageCount: 3, documentID: id, fingerprint: "a")
        XCTAssertGreaterThan(rows.count, 30)
        XCTAssertEqual(Set(rows.map(\.id)).count, rows.count)
        for row in rows { XCTAssertEqual(model.place(of: model.spot(of: row.id)), row.id, "\(row.id)") }
        XCTAssertEqual(rows.filter(\.opens).map(\.id.page), [0, 1])
        // The section one asks for by its name, as the plan of the PDF writes it.
        let results = model.place(of: PDFSpot(page: 1, words: "3. Results"))
        let page = try XCTUnwrap(model.content(1, documentID: id, fingerprint: "a"))
        XCTAssertEqual(page.blocks.first { $0.id == results.block }?.heading, true)
        // The end of a paragraph begun on the page before is read where it begins.
        let cut = try XCTUnwrap(page.blocks.last)
        let end = try XCTUnwrap(cut.anchors.compactMap { $0 }.last { $0.page == 2 })
        XCTAssertEqual(model.place(of: PDFSpot(page: 2, point: CGPoint(x: end.bounds.midX, y: end.bounds.midY))), .init(page: 1, block: cut.id))
        // The top corner of a page is its first words.
        XCTAssertEqual(model.place(of: PDFSpot(page: 1, point: CGPoint(x: 12, y: 580))), .init(page: 1, block: page.blocks[0].id))
        // Nothing read yet: one waits at the top of the page.
        XCTAssertEqual(PDFReadingModel().place(of: PDFSpot(page: 4, point: .zero)), .init(page: 4, block: 0))
        XCTAssertEqual(model.rows(pageCount: 2, documentID: UUID(), fingerprint: "a").map(\.id), [.init(page: 0, block: 0), .init(page: 1, block: 0)])
    }
    @MainActor func testTheSectionsMakeAPlanWhenThePDFHasNone() async throws {
        let data = ExampleWorkspace.article(), model = try await read(data)
        let document = try XCTUnwrap(PDFDocument(data: data))
        let found = model.headings(in: document)
        XCTAssertEqual(found.map(\.page), [0, 0, 1, 1])
        XCTAssertEqual(found.map(\.level), [0, 0, 0, 0])
        XCTAssertEqual(PDFReadingModel.level("2.3 Equilibrium line"), 1); XCTAssertEqual(PDFReadingModel.level("Conclusions"), 0)
        let told = PDFHeading.all(in: document)
        for (one, other) in zip(found, told) { XCTAssertEqual(one.destination?.point.y ?? 0, other.destination?.point.y ?? 99, accuracy: 16, one.title) }
    }
    func testAMentionFindsItsCaption() throws {
        func finds(_ number: String, _ text: String) throws -> Bool {
            let caption = try XCTUnwrap(PDFReadingView.caption(of: number))
            return caption.firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length)) != nil
        }
        XCTAssertTrue(try finds("2", "the ice.\nFigure 2. Albedo of snow")); XCTAssertTrue(try finds("2", "Fig. 2 | Albedo"))
        XCTAssertTrue(try finds("t2", "Table 2\nSummer means")); XCTAssertTrue(try finds("t2", "Tableau 2. Moyennes"))
        XCTAssertFalse(try finds("2", "Figure 2 shows the albedo")); XCTAssertFalse(try finds("2", "Figure 12. Albedo")); XCTAssertFalse(try finds("2", "Table 2. Means"))
    }

    /// A mark covers the letters of each of its lines, from the first word to the last.
    @MainActor func testAMarkCoversTheLettersOfItsLines() throws {
        let font = UIFont.systemFont(ofSize: 19), text = "Dust layers exposed late in the season lower the albedo of bare ice. The effect is small while snow covers the glacier and grows as soon as the ice is exposed."
        let view = PDFReadingTextView()
        view.isEditable = false; view.isScrollEnabled = false; view.textContainerInset = .zero; view.textContainer.lineFragmentPadding = 0
        view.attributedText = PDFReadingSelectableText.attributed(text, font: font, levels: [], highlights: [])
        view.update(marks: [], notes: [], pageBreaks: [], font: font)
        view.frame = CGRect(x: 0, y: 0, width: 340, height: 400); view.layoutIfNeeded()
        let lines = view.lines
        XCTAssertGreaterThan(lines.count, 3)
        XCTAssertEqual(lines.map(\.range.length).reduce(0, +), (text as NSString).length)
        // The same step from line to line, and boxes no taller than the letters.
        let pitch = font.lineHeight + font.pointSize * PDFReadingSelectableText.leading
        for (one, next) in zip(lines, lines.dropFirst()) { XCTAssertEqual(next.box.minY - one.box.minY, pitch, accuracy: 1.5) }
        XCTAssertEqual(lines[0].box.minY, 0, accuracy: 1.5)
        let passage = (text as NSString).range(of: "exposed late in the season lower the albedo of bare ice.")
        let boxes = view.boxes(of: passage, in: lines)
        XCTAssertEqual(boxes.count, lines.filter { NSIntersectionRange($0.range, passage).length > 0 }.count)
        for (order, box) in boxes.enumerated() {
            let range = NSIntersectionRange(lines[order].range, passage)
            let words = (text as NSString).substring(with: range).trimmingCharacters(in: .whitespaces) as NSString
            XCTAssertEqual(box.width, words.size(withAttributes: [.font: font]).width, accuracy: 4, words as String)
            XCTAssertEqual(box.height, font.lineHeight, accuracy: 0.5)
        }
        XCTAssertTrue(view.boxes(of: NSRange(location: 900, length: 4), in: lines).isEmpty)
    }

    // MARK: The parts of a page

    /// Words at their places on a line: a gap between two of them is a gap on the page.
    private func line(_ parts: [(text: String, x: Double)], y: Double, index: Int, step: Double = 4.4, height: Double = 10, size: Double = 9.4, spaced: Bool = false) -> Line {
        var text = "", anchors: [PDFReadingAnchor?] = [], box = CGRect.null
        for part in parts {
            if !text.isEmpty {
                // PDFKit gives some of its spaces a box, as wide as the gap they stand for.
                let end = Double(box.maxX), gap = CGRect(x: end, y: y, width: part.x - end, height: height)
                let space = PDFReadingAnchor(offset: index * 200 + anchors.count, bounds: gap, line: index, page: 0)
                text += " "; anchors.append(spaced ? space : nil)
            }
            for (place, _) in part.text.utf16.enumerated() {
                let bounds = CGRect(x: part.x + Double(place) * step, y: y, width: step, height: height)
                anchors.append(PDFReadingAnchor(offset: index * 200 + anchors.count, bounds: bounds, line: index, page: 0)); box = box.union(bounds)
            }
            text += part.text
        }
        return Line(text: text, bounds: box, anchors: anchors, size: size)
    }
    private func prose(x: Double, from top: Double, count: Int, index: Int, step: Double = 4) -> [Line] {
        (0..<count).map { line([("the albedo of the ice falls as dust layers show", x)], y: top - Double($0) * 11.6, index: index + $0, step: step) }
    }
    func testAFigureKeepsToItsColumnWhenTheOtherOneSpeaks() throws {
        let left = prose(x: 36, from: 530, count: 30, index: 0), right = prose(x: 238, from: 300, count: 12, index: 40)
        let caption = line([("Figure 3. Albedo of snow for the summers", 238)], y: 330, index: 30, step: 3.6, height: 8)
        let found = try XCTUnwrap(PDFReadingExtractor.visualRegions(left + [caption] + right, pageBounds: sheet).first)
        XCTAssertEqual(found.kind, .figure); XCTAssertEqual(found.figure, "3")
        XCTAssertGreaterThan(found.bounds.minX, 222); XCTAssertGreaterThan(found.bounds.minY, 338)
        // Nothing beside it: the figure takes the width of the page.
        let low = prose(x: 36, from: 300, count: 12, index: 0)
        let wide = try XCTUnwrap(PDFReadingExtractor.visualRegions(low + [caption] + right, pageBounds: sheet).first)
        XCTAssertEqual(wide.bounds.minX, 0)
    }
    func testATableStandsUnderItsCaptionOrOverIt() throws {
        func rows(from top: Double, index: Int, spaced: Bool = false) -> [Line] {
            (0..<4).map { line([("A\($0)", 36), ("412", 120), ("0.31", 180)], y: top - Double($0) * 11.6, index: index + $0, spaced: spaced) }
        }
        let caption = line([("Table 2. Summer means of the stations", 36)], y: 400, index: 0)
        let under = try XCTUnwrap(PDFReadingExtractor.visualRegions([caption] + rows(from: 384, index: 1) + prose(x: 36, from: 320, count: 5, index: 9, step: 5.6), pageBounds: sheet).first)
        XCTAssertEqual(under.kind, .table); XCTAssertEqual(under.figure, "t2"); XCTAssertTrue(under.below)
        XCTAssertLessThan(under.bounds.maxY, 401); XCTAssertGreaterThan(under.bounds.minY, 329)
        let over = try XCTUnwrap(PDFReadingExtractor.visualRegions(rows(from: 450, index: 1) + [caption] + prose(x: 36, from: 370, count: 5, index: 9, step: 5.6), pageBounds: sheet).first)
        XCTAssertFalse(over.below); XCTAssertGreaterThan(over.bounds.minY, 409)
        // The head of a table right under a paragraph is not the end of it.
        let head = line([("Site", 36), ("Elevation", 60), ("Albedo", 105), ("Dust", 138), ("Melt", 160), ("Snow-free", 182)], y: 462, index: 20, step: 4, height: 9, size: 8)
        for spaced in [false, true] {
            let told = prose(x: 36, from: 520, count: 5, index: 30, step: 5.6) + [head] + rows(from: 450, index: 1, spaced: spaced) + [caption]
            let whole = try XCTUnwrap(PDFReadingExtractor.visualRegions(told, pageBounds: sheet).first, "\(spaced)")
            XCTAssertGreaterThanOrEqual(whole.bounds.maxY, 471); XCTAssertLessThan(whole.bounds.maxY, 474)
        }
        // A caption with a paragraph under it holds no table.
        XCTAssertTrue(PDFReadingExtractor.visualRegions([caption] + prose(x: 36, from: 384, count: 6, index: 1, step: 5.6), pageBounds: sheet).isEmpty)
    }
    func testTheNumberOfAnEquationIsWrittenBesideIt() throws {
        let around = prose(x: 36, from: 500, count: 4, index: 0, step: 5.6) + prose(x: 36, from: 400, count: 4, index: 10, step: 5.6)
        let one = line([("Q = m c T", 60), ("(4)", 210)], y: 432, index: 5)
        let same = try XCTUnwrap(PDFReadingExtractor.visualRegions(around + [one], pageBounds: sheet).first)
        XCTAssertEqual(same.number, "(4)"); XCTAssertEqual(same.taken, [8]); XCTAssertLessThan(same.bounds.maxX, 200)
        let apart = [line([("Q = m c T", 60)], y: 432, index: 5), line([("(4)", 210)], y: 432, index: 6)]
        let other = try XCTUnwrap(PDFReadingExtractor.visualRegions(around + apart, pageBounds: sheet).first)
        XCTAssertEqual(other.number, "(4)"); XCTAssertEqual(other.taken, [9]); XCTAssertLessThan(other.bounds.maxX, 200)
        let close = [line([("Q = m c T", 60)], y: 432, index: 5), line([("(4)", 108)], y: 432, index: 6)]
        let third = try XCTUnwrap(PDFReadingExtractor.visualRegions(around + close, pageBounds: sheet).first)
        XCTAssertEqual(third.number, "(4)"); XCTAssertEqual(third.taken, [9]); XCTAssertLessThan(third.bounds.maxX, 108)
        // « f(2) » is a part of the equation.
        let call = line([("Q = m c f(2)", 60)], y: 432, index: 5)
        XCTAssertNil(try XCTUnwrap(PDFReadingExtractor.visualRegions(around + [call], pageBounds: sheet).first).number)
    }
    func testAParagraphCutByAFigureIsReadWhole() {
        func text(_ words: String) -> PDFReadingBlock { PDFReadingBlock(id: 0, text: words, heading: false) }
        var caption = text("Figure 1. Albedo."); caption.label = 9
        let figure = PDFReadingBlock(id: 0, text: "", heading: false, visual: PDFReadingVisual(bounds: .zero, image: Data(), label: "Figure"))
        let whole = PDFReadingPage.gathering([text("The albedo of the"), figure, caption, text("ice falls."), text("Then it rises.")])
        XCTAssertEqual(whole.map(\.text), ["The albedo of the ice falls.", "", "Figure 1. Albedo.", "Then it rises."])
        let closed = [text("The albedo falls."), figure, caption, text("then it rises.")]
        XCTAssertEqual(PDFReadingPage.gathering(closed).count, 4)
    }

    // MARK: What one holds

    @MainActor func testThePaletteStaysClearOfTheWordsAndOnTheScreen() {
        let room = CGSize(width: 390, height: 760)
        let middle = ReadingPalette.place(CGRect(x: 100, y: 300, width: 120, height: 40), width: 340, in: room)
        XCTAssertEqual(middle.y, 258); XCTAssertEqual(middle.x, 178)
        // Under the words when there is no room over them, and never off the screen.
        XCTAssertEqual(ReadingPalette.place(CGRect(x: 100, y: 20, width: 120, height: 40), width: 340, in: room).y, 102)
        XCTAssertEqual(ReadingPalette.place(CGRect(x: 0, y: -40, width: 390, height: 900), width: 340, in: room).y, 726)
        XCTAssertEqual(ReadingPalette.place(CGRect(x: 380, y: 300, width: 10, height: 20), width: 340, in: room).x, 212)
    }
    @MainActor func testTheBarsStepAsideWhileOneReadsOnAndComeBack() {
        let hand = ReadingHand()
        func move(_ from: CGFloat, _ to: CGFloat, left: CGFloat = 4000) { hand.moved(from: .init(offset: from, left: left), to: .init(offset: to, left: left)) }
        move(100, 400); XCTAssertFalse(hand.calm) // The page moved by itself.
        hand.moving = true
        move(100, 130); XCTAssertFalse(hand.calm)
        move(130, 170); XCTAssertTrue(hand.calm)
        move(170, 150); XCTAssertTrue(hand.calm)
        move(150, 120); XCTAssertFalse(hand.calm)
        move(120, 200); XCTAssertTrue(hand.calm)
        move(200, 230, left: 90); XCTAssertFalse(hand.calm) // The end of the text.
        hand.stepAside(); XCTAssertTrue(hand.calm); hand.wake(); XCTAssertFalse(hand.calm)
    }
    @MainActor func testChosenWordsWaitForTheHandAndAreLetGoOnceUsed() async throws {
        let hand = ReadingHand(), view = UITextView()
        view.text = "Snow albedo falls"; view.selectedRange = NSRange(location: 5, length: 6)
        let passage = DocumentPassage(documentID: UUID(), fileName: "a.pdf", location: "page 1", text: "albedo")
        hand.choose(view, range: view.selectedRange, text: "albedo", box: CGRect(x: 0, y: 0, width: 10, height: 10)) { act in act(passage) }
        XCTAssertTrue(hand.holds); XCTAssertNil(hand.choice)
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(hand.choice?.text, "albedo")
        var used: [String] = []
        hand.act { used.append($0.text) }
        XCTAssertEqual(used, ["albedo"]); XCTAssertFalse(hand.holds); XCTAssertNil(hand.choice); XCTAssertEqual(view.selectedRange.length, 0)
        hand.act { used.append($0.text) }
        XCTAssertEqual(used, ["albedo"])
    }
    @MainActor func testThePaletteReplacesTheMenuOfTheSystem() throws {
        var chosen: [NSRange] = []
        let reading = PDFReadingSelectableText(text: "Snow albedo", font: .systemFont(ofSize: 18), highlights: [], onAnnotate: { _ in }, onQuote: { _ in },
                                               onSelect: { _, range, _ in chosen.append(range) })
        let coordinator = reading.makeCoordinator(), view = UITextView()
        view.text = "Snow albedo"; view.selectedRange = NSRange(location: 5, length: 6)
        let menu = try XCTUnwrap(coordinator.textView(view, editMenuForTextIn: view.selectedRange, suggestedActions: [UIAction(title: "Copier") { _ in }]))
        XCTAssertTrue(menu.children.isEmpty)
        coordinator.textViewDidChangeSelection(view)
        coordinator.quiet = true; coordinator.textViewDidChangeSelection(view); coordinator.quiet = false
        view.selectedRange = NSRange(location: 0, length: 0); coordinator.textViewDidChangeSelection(view)
        XCTAssertEqual(chosen, [NSRange(location: 5, length: 6), NSRange(location: 0, length: 0)])
    }
    @MainActor func testACaptionStartsStrongerAndATableCanBeOpened() {
        let text = "Figure 2. Means of Table 1"
        let content = PDFReadingSelectableText.attributed(text, font: .systemFont(ofSize: 14), levels: [], highlights: [], tone: .gray, label: 9)
        XCTAssertEqual(content.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? UIColor, .label)
        XCTAssertEqual(content.attribute(.foregroundColor, at: 12, effectiveRange: nil) as? UIColor, .gray)
        XCTAssertNil(content.attribute(.link, at: 0, effectiveRange: nil))
        XCTAssertEqual((content.attribute(.link, at: 20, effectiveRange: nil) as? URL)?.absoluteString, "atelier-figure://t1")
    }

    // MARK: How an article opens

    @MainActor func testAnArticleOpensOnItsTextUnlessOneSaysOtherwise() async throws {
        let kept = UserDefaults.standard.object(forKey: PDFSpot.opensKey)
        defer { UserDefaults.standard.set(kept, forKey: PDFSpot.opensKey) }
        UserDefaults.standard.removeObject(forKey: PDFSpot.opensKey)
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let scan = UIGraphicsPDFRenderer(bounds: sheet).pdfData { $0.beginPage(); $0.cgContext.fill(CGRect(x: 40, y: 40, width: 200, height: 90)) }
        try ExampleWorkspace.article().write(to: folder.appendingPathComponent("TEXT.pdf"))
        try ExampleWorkspace.article().write(to: folder.appendingPathComponent("OTHER.pdf"))
        try scan.write(to: folder.appendingPathComponent("SCAN.pdf"))
        let workspace = WorkspaceModel()
        workspace.pdfAnnotations = PDFAnnotations(directory: nil)
        let library = LibraryModel(folder: folder)
        workspace.library = library
        func article(_ key: String) -> LibraryArticle { LibraryArticle(key: key, title: key, creators: "", year: "", publication: "", hasPdf: true, pdfKey: nil, pdfFile: nil) }
        try await library.open(article("TEXT"), workspace: workspace)
        XCTAssertEqual(workspace.documentMode, .reading)
        // One turned to the page: it stays so when the article comes back.
        workspace.documentMode = .pdf
        try await library.open(article("SCAN"), workspace: workspace)
        XCTAssertEqual(workspace.documentMode, .pdf); XCTAssertFalse(workspace.pdfReadable)
        try await library.open(article("TEXT"), workspace: workspace)
        XCTAssertEqual(workspace.documentMode, .pdf); XCTAssertTrue(workspace.pdfReadable)
        UserDefaults.standard.set(false, forKey: PDFSpot.opensKey)
        try await library.open(article("OTHER"), workspace: workspace)
        XCTAssertEqual(workspace.documentMode, .pdf)
        // A place is shown in the text when one reads the text, on the page otherwise.
        workspace.show(PDFSpot(page: 9)); XCTAssertEqual(workspace.pdfPage, 2); XCTAssertEqual(workspace.documentMode, .pdf)
        workspace.documentMode = .reading
        workspace.show(PDFSpot(page: 1)); XCTAssertEqual(workspace.pdfSpot?.page, 1); XCTAssertEqual(workspace.documentMode, .reading)
        workspace.showPDFPage(0); XCTAssertEqual(workspace.pdfPage, 0); XCTAssertEqual(workspace.documentMode, .pdf)
    }
}
