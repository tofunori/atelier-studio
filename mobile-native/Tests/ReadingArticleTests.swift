import XCTest
import PDFKit
import UIKit
@testable import AtelierUI

/// Real articles: their fonts are not installed, their pages have two sides, their titles are not all large,
/// and there are notes, references and code between the paragraphs.
final class ReadingArticleTests: XCTestCase {
    typealias Reader = PDFReadingExtractor
    typealias Line = PDFReadingExtractor.Line
    private let sheet = CGRect(x: 0, y: 0, width: 595, height: 842)

    /// A line of 11 points, the size of the text of these pages.
    private func line(_ text: String, x: Double = 85, y: Double, width: Double? = nil, size: Double = 11, index: Int = 0) -> Line {
        let count = text.utf16.count, step = (width ?? Double(count) * size * 0.46) / Double(count)
        let anchors: [PDFReadingAnchor?] = (0..<count).map { place in
            PDFReadingAnchor(offset: index * 200 + place, bounds: CGRect(x: x + Double(place) * step, y: y, width: step, height: size), line: index, page: 0)
        }
        return Line(text: text, bounds: CGRect(x: x, y: y, width: Double(count) * step, height: size), anchors: anchors, size: size)
    }
    private func prose(from top: Double, count: Int, index: Int) -> [Line] {
        (0..<count).map { line("the albedo of the glacier falls as layers of dust show at its surface, and", y: top - Double($0) * 13.5, width: 425, index: index + $0) }
    }
    private func blocks(_ lines: [Line], plan: Set<String> = [], firstPage: Bool = false) -> [PDFReadingBlock] {
        let known = Reader.sheet(lines, page: sheet, firstPage: firstPage, plan: plan)
        return Reader.blocks(known.lines, pageBounds: sheet, firstPage: firstPage, sheet: known)
    }

    // MARK: Marks

    func testAWordCutAtTheEndOfALineKeepsItsPage() throws {
        let text = "the rain sha- dow falls", join = 13
        let anchors: [PDFReadingAnchor?] = text.utf16.indices.enumerated().map { place, _ in
            place == join ? nil : PDFReadingAnchor(offset: place, bounds: CGRect(x: 60 + Double(place) * 5, y: place < join ? 120 : 106, width: 5, height: 9), line: place < join ? 0 : 1, page: 6)
        }
        let block = PDFReadingBlock(id: 0, text: text, heading: false, anchors: anchors, joins: [join]).joiningHyphenatedLines { $0 == "shadow" }
        XCTAssertEqual(block.text, "the rain shadow falls")
        let regions = try XCTUnwrap(block.pageRegions(for: (block.text as NSString).range(of: "rain shadow falls")))
        XCTAssertEqual(regions.map(\.page), [6, 6])
    }

    func testAnAddressCutAtTheEndOfALineIsOneWord() {
        func joined(_ first: String, _ second: String) -> PDFReadingBlock {
            let text = first + " " + second, join = first.utf16.count
            let anchors: [PDFReadingAnchor?] = (0..<text.utf16.count).map { place in
                place == join ? nil : PDFReadingAnchor(offset: place, bounds: CGRect(x: 60 + Double(place) * 5, y: place < join ? 120 : 106, width: 5, height: 9), line: place < join ? 0 : 1, page: 3)
            }
            return PDFReadingBlock(id: 0, text: text, heading: false, anchors: anchors, joins: [join]).joiningHyphenatedLines { _ in false }
        }
        for (first, second) in [("Letters, 4. doi:10.0000/", "01621459.2000.10473916."), ("URL http://exemple-neige.", "example.org/."), ("URL https://example.org/", "package=nlme."), ("doi: 10.0000/1467-", "9868.00353.")] {
            let block = joined(first, second)
            XCTAssertEqual(block.text, first + second); XCTAssertEqual(block.anchors.count, block.text.utf16.count)
            XCTAssertEqual(block.pageRegions(for: NSRange(location: 0, length: block.text.utf16.count))?.map(\.page), [3, 3])
        }
        for (first, second) in [("See https://example.org/", "for the data."), ("From http://example.org.", "2017 was warm."), ("From http://example.org/a.", "The snow fell."), ("the and/", "or of 2017"), ("Letters, 4. doi:10.0000/neige.", "https://example.org/a.")] {
            XCTAssertEqual(joined(first, second).text, first + " " + second)
        }
        // The space may stand in the middle of a line.
        let block = joined("Exemple R (2006). “The", "Ice.” doi:10.0000/j. neige.2009.04.008.")
        XCTAssertEqual(block.text, "Exemple R (2006). “The Ice.” doi:10.0000/j.neige.2009.04.008.")
        XCTAssertEqual(block.anchors.count, block.text.utf16.count)
        XCTAssertNotNil(block.pageRegions(for: (block.text as NSString).range(of: "“The Ice.” doi:10.0000/j.neige")))
    }

    func testWordsThePenSetApartAreNotStuck() {
        let stuck = line("Ordered ResponseCategories by R(2006)", y: 700, index: 0)
        func gap(before index: Int) -> CGFloat { stuck.anchors[index]!.bounds.minX + 0.4 }
        // One of the gaps is where PDFKit put a space.
        let read = Reader.parted(stuck, at: [gap(before: 8), gap(before: 16), gap(before: 31)])
        XCTAssertEqual(read.text, "Ordered Response Categories by R (2006)")
        XCTAssertEqual(read.anchors.count, read.text.utf16.count); XCTAssertNil(read.anchors[16]); XCTAssertEqual(read.anchors[17]?.offset, stuck.anchors[16]?.offset)
        XCTAssertEqual(Reader.parted(stuck, at: []).text, stuck.text)
        // The letters of a title set apart are one word.
        let title = line("ABSTRACT", y: 700, index: 0)
        XCTAssertEqual(Reader.parted(title, at: (1..<8).map { title.anchors[$0]!.bounds.minX }).text, "ABSTRACT")
    }

    func testLettersSetAsOneSignAreLetters() {
        var source = line("an eﬃcient ﬁre", y: 400)
        source.levels = Array(repeating: 0, count: 3) + [1] + Array(repeating: 0, count: source.text.utf16.count - 4)
        let read = Reader.spelled(source)
        XCTAssertEqual(read.text, "an efficient fire")
        XCTAssertEqual(read.anchors.count, read.text.utf16.count); XCTAssertEqual(read.levels.count, read.text.utf16.count)
        // The three letters share the box of the sign, and the next one has its own.
        XCTAssertEqual(read.anchors[4]?.bounds, source.anchors[4]?.bounds); XCTAssertEqual(read.anchors[6]?.bounds, source.anchors[4]?.bounds)
        XCTAssertEqual(read.anchors[7]?.bounds, source.anchors[5]?.bounds)
        XCTAssertEqual(read.levels[3], 1)
    }

    @MainActor func testAPieceOfAMarkLeftOnTheFirstPageGoesBackToItsPassage() throws {
        func region(_ page: Int, _ x: Double, _ y: Double, _ width: Double) -> PDFMark.Region { .init(page: page, bounds: CGRect(x: x, y: y, width: width, height: 9)) }
        func mark(_ regions: [PDFMark.Region]) -> PDFMark {
            PDFMark(id: UUID(), documentKey: "k", fileName: "a.pdf", text: "rain shadow", regions: regions, style: .highlight, note: "Relire", createdAt: Date(timeIntervalSince1970: 40), ink: .blue, sentToMac: true)
        }
        let place = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: place) }
        let wrong = mark([region(6, 60, 120, 60), region(0, 120, 120, 10), region(6, 60, 106, 40)])
        let first = mark([region(0, 120, 120, 10), region(6, 60, 106, 40)])
        // A passage of the first page, and one that goes on to the second.
        let right = mark([region(0, 60, 120, 60), region(0, 60, 106, 60), region(1, 60, 700, 40)])
        let store = PDFAnnotations(directory: place)
        for one in [wrong, first, right] { try store.save(one) }
        let again = PDFAnnotations(directory: place)
        let repaired = try XCTUnwrap(again.entries.first { $0.id == wrong.id })
        XCTAssertEqual(repaired.regions, [region(6, 60, 120, 70), region(6, 60, 106, 40)])
        XCTAssertEqual(repaired.note, "Relire"); XCTAssertEqual(repaired.ink, .blue); XCTAssertEqual(repaired.createdAt, wrong.createdAt)
        XCTAssertEqual(again.entries.first { $0.id == first.id }?.regions.map(\.page), [6, 6])
        XCTAssertEqual(again.entries.first { $0.id == right.id }, right)
        // The Mac has the wrong ones: they are sent again.
        XCTAssertEqual(Set(again.pendingForMac(documentKey: "k").marks.map(\.id)), [wrong.id, first.id])
    }

    // MARK: Fonts

    func testTheNameOfAFontSaysItsFace() {
        typealias Face = PDFReadingFonts.Face
        for name in ["ABCDEF+LMRoman12-Bold", "CMBX12", "SFBX1095", "XYZABC+AdvOT1ef757c0.B", "NimbusRomNo9L-Medi", "Helvetica-Bold", "MyriadPro-Semibold"] {
            XCTAssertEqual(PDFReadingFonts.face(name), Face(bold: true), name)
        }
        for name in ["LMRoman10-Italic", "CMTI10", "TimesNewRomanPS-ItalicMT", "Helvetica-Oblique"] { XCTAssertEqual(PDFReadingFonts.face(name), Face(slanted: true), name) }
        for name in ["LMMono10-Regular", "CMTT10", "Courier", "Inconsolata-Regular"] { XCTAssertEqual(PDFReadingFonts.face(name), Face(mono: true), name) }
        for name in ["LMRoman10-Regular", "CMR10", "Times-Roman", "MonotypeCorsiva", "HelveticaNeue-Medium", "NimbusRomNo9L-Regu"] { XCTAssertEqual(PDFReadingFonts.face(name), Face(), name) }
    }

    @MainActor func testTheFontsOfAPageAreReadFromThePDF() throws {
        let data = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 500, height: 700)).pdfData { context in
            context.beginPage()
            for (place, name) in ["Helvetica-Bold", "CourierNewPSMT", "TimesNewRomanPS-ItalicMT", "TimesNewRomanPSMT"].enumerated() {
                ("Snow albedo changes with dust" as NSString).draw(at: CGPoint(x: 40, y: 60 + place * 40), withAttributes: [.font: UIFont(name: name, size: 14)!])
            }
        }
        let page = try XCTUnwrap(PDFDocument(data: data)?.page(at: 0)), fonts = PDFReadingFonts(page: try XCTUnwrap(page.pageRef))
        let lines = try XCTUnwrap(page.selection(for: page.bounds(for: .cropBox))).selectionsByLine().map { $0.bounds(for: page) }.sorted { $0.midY > $1.midY }
        XCTAssertEqual(lines.count, 4)
        let looks = try lines.map { try XCTUnwrap(fonts.look(of: $0)) }
        XCTAssertEqual(looks.map(\.face), [.init(bold: true), .init(mono: true), .init(slanted: true), .init()])
        for look in looks { XCTAssertEqual(look.size, 14, accuracy: 0.2) }
        XCTAssertNil(fonts.look(of: CGRect(x: 40, y: 100, width: 200, height: 12)))
    }

    // MARK: The page

    @MainActor func testTheHeadOfEachSideOfTheArticleIsLeftOut() async throws {
        let data = UIGraphicsPDFRenderer(bounds: sheet).pdfData { context in
            for page in 0..<5 {
                context.beginPage()
                func write(_ text: String, _ x: Double, _ y: Double) { (text as NSString).draw(at: CGPoint(x: x, y: y), withAttributes: [.font: UIFont(name: "TimesNewRomanPSMT", size: 11)!]) }
                // The number on the outer side, the authors on the left pages, the journal on the right ones.
                if page > 0, page % 2 == 1 { write("\(page + 1)", 85, 74); write("Exemple and Modèle: Smoke over the ice", 200, 74) }
                if page > 0, page % 2 == 0 { write("Journal of Imaginary Glaciology", 85, 74); write("\(page + 1)", 480, 74) }
                for row in 0..<12 { write("Page \(page + 1) says in its line \(row + 1) that the albedo of the ice falls with dust.", 85, 110 + Double(row) * 14) }
            }
        }
        let reader = PDFReadingExtractor(bytes: data)
        for index in 1..<5 {
            let page = try await reader.page(index), text = page.blocks.map(\.text).joined(separator: "\n")
            XCTAssertFalse(text.contains("Journal of") || text.contains("Exemple and"), text)
            XCTAssertTrue(text.hasPrefix("Page \(index + 1) says in its line 1 "), text)
            XCTAssertTrue(page.margins.contains { $0.text.contains(index % 2 == 1 ? "Exemple and" : "Journal of") })
        }
    }

    func testTheTitlesOfAnArticleAndNothingElse() {
        var bold = line("4.8. Modeling ordinal data", y: 640, size: 12, index: 5); bold.bold = true
        var slanted = line("Prior distributions on the effects", y: 520, index: 14); slanted.slanted = true
        var formula = line("E(yi) ∼ Normal", y: 420, index: 20); formula.slanted = true
        let lines = prose(from: 740, count: 5, index: 0) + [bold] + prose(from: 610, count: 5, index: 6) + [slanted] + prose(from: 495, count: 4, index: 15)
        let found = blocks(lines)
        XCTAssertEqual(found.filter(\.heading).map(\.text), ["4.8. Modeling ordinal data", "Prior distributions on the effects"])
        XCTAssertEqual(found.count, 5)
        XCTAssertFalse(blocks(prose(from: 740, count: 4, index: 0) + [formula] + prose(from: 390, count: 4, index: 30)).contains(where: \.heading))
        // One letter of another font makes a line of the text taller: it stays in its paragraph.
        var taller = prose(from: 740, count: 6, index: 0)
        let odd = taller[2]
        taller[2] = Line(text: odd.text, bounds: odd.bounds.insetBy(dx: 0, dy: -4), anchors: odd.anchors, size: 11)
        XCTAssertEqual(blocks(taller).map(\.heading), [false])
    }

    func testParagraphsSetALittleApart() {
        func paragraph(_ top: Double, _ index: Int, _ pace: Double = 13.5) -> [Line] {
            (0..<4).map { line($0 == 3 ? "and the melt rises." : "the albedo of the glacier falls as layers of dust show at its surface and", y: top - Double($0) * pace, width: $0 == 3 ? 120 : 425, index: index + $0) }
        }
        XCTAssertEqual(blocks(paragraph(740, 0) + paragraph(740 - 3 * 13.5 - 17.6, 10)).count, 2)
        // A summary with more room between its lines is still one paragraph.
        XCTAssertEqual(blocks(paragraph(740, 0, 17) + paragraph(640, 10) + paragraph(570, 20) + paragraph(500, 30)).count, 4)
    }

    func testThePlanOfThePDFNamesItsSections() {
        // In the size and the weight of the text, over two lines, with a number that the plan leaves out.
        let lines = prose(from: 740, count: 4, index: 0) + [line("5. A comparison of the packages that", y: 660, index: 5), line("read the albedo of the ice", y: 646.5, index: 6)]
            + prose(from: 620, count: 4, index: 7)
        XCTAssertTrue(blocks(lines).filter(\.heading).isEmpty)
        let named = blocks(lines, plan: [Reader.bare("A comparison of the packages that read the albedo of the ice")])
        XCTAssertEqual(named.map(\.heading), [false, true, false])
        XCTAssertEqual(named[1].text, "5. A comparison of the packages that read the albedo of the ice")
        for title in ["4.8. Modeling ordinal data", "4.8 Modeling ordinal data", "Modeling ordinal data", "A.2 Modeling  ordinal data", "IV. Modeling ordinal data"] {
            XCTAssertEqual(Reader.bare(title), "modelingordinaldata", title)
        }
        XCTAssertEqual(Reader.bare("A model of the ice"), "amodeloftheice")
    }

    func testOneOfTheLargeWordsOfTheFirstPageNamesTheArticle() {
        func large(_ text: String, _ y: Double, _ size: Double, _ index: Int) -> Line {
            let width = Double(text.utf16.count) * size * 0.46
            return line(text, x: 297.5 - width / 2, y: y, width: width, size: size, index: index)
        }
        var author = large("Paul Exemple", 650, 12, 3); author.bold = true
        var summary = large("Abstract", 600, 11, 4); summary.bold = true
        let lines = [large("Journal of Imaginary Software", 760, 28, 0), large("smoke: A Package for the Albedo of Glaciers", 710, 17, 1), large("and of the Snow", 689, 17, 2), author, summary]
            + prose(from: 575, count: 8, index: 5)
        let known = Reader.sheet(lines, page: sheet, firstPage: true)
        let read = Reader.blocks(known.lines, pageBounds: sheet, firstPage: true, sheet: known)
        for title in ["smoke: A Package for the Albedo of Glaciers and of the Snow", nil] {
            let named = Reader.naming(read, title: title, height: known.height)
            XCTAssertEqual(named.filter(\.title).map(\.text), ["smoke: A Package for the Albedo of Glaciers and of the Snow"])
            XCTAssertEqual(named.filter(\.heading).map(\.text), ["smoke: A Package for the Albedo of Glaciers and of the Snow", "Abstract"])
            // What the journal prints over the title is set small; the authors are not.
            XCTAssertEqual(named.filter(\.aside).map(\.text), ["Journal of Imaginary Software"])
        }
    }

    func testSmallWordsThatOpenALineAreNoIndex() {
        func levels(_ text: String, _ levels: [Int8]) -> [Int8] { var made = line(text, y: 700, index: 0); made.levels = levels; return Reader.rooted(made).levels }
        // The mark of a journal beside its name, larger.
        XCTAssertEqual(levels("JSS Ice", [-1, -1, -1, 0, 0, 0, 0]), [])
        XCTAssertEqual(levels("ab x2", [1, 1, 0, 0, 1]), [0, 0, 0, 0, 1])
        // The number of a note, the one of an index inside the line.
        XCTAssertEqual(levels("6This", [1, 0, 0, 0, 0]), [1, 0, 0, 0, 0])
        XCTAssertEqual(levels("CO2", [0, 0, -1]), [0, 0, -1])
    }

    /// A program shows its lines whole where slightly smaller letters are enough; a longer one keeps letters one can read, and slides.
    @MainActor func testTheLettersOfAProgramFollowItsLongestLine() {
        let short = PDFReadingView.program("R> fit", letters: 19, width: 345), usual = short.font.pointSize
        XCTAssertEqual(usual, 13.3, accuracy: 0.01); XCTAssertLessThan(short.span, 345)
        let long = PDFReadingView.program("R> fit\n" + String(repeating: "x", count: 46), letters: 19, width: 345)
        XCTAssertLessThan(long.font.pointSize, usual); XCTAssertGreaterThanOrEqual(long.font.pointSize, 11); XCTAssertLessThanOrEqual(long.span, 345)
        let wide = PDFReadingView.program(String(repeating: "x", count: 90), letters: 19, width: 345)
        XCTAssertEqual(wide.font.pointSize, usual, accuracy: 0.01); XCTAssertGreaterThan(wide.span, 345)
    }

    func testANoteAtTheFootOfThePageStandsApart() {
        let notes = [line("11The mask is redrawn every three years, and the pixels that", y: 118, size: 9, index: 20), line("changed are left out.", y: 107, size: 9, index: 21),
                     line("12Dust counts too.", y: 96, size: 9, index: 22)]
        let found = blocks(prose(from: 300, count: 8, index: 0) + notes)
        XCTAssertEqual(found.map(\.aside), [false, true, true])
        XCTAssertEqual(found[1].text, "11The mask is redrawn every three years, and the pixels that changed are left out.")
        // The sentence cut by the page goes on past the notes.
        let page = PDFReadingPage(index: 0, blocks: found, margins: [])
        let next = PDFReadingPage(index: 1, blocks: [PDFReadingBlock(id: 0, text: "the melt rises.", heading: false), PDFReadingBlock(id: 1, text: "Then it stops.", heading: false)], margins: [])
        let joined = PDFReadingPage.joining(previous: nil, current: page, next: next)
        XCTAssertTrue(joined.blocks[0].text.hasSuffix("at its surface, and the melt rises."), joined.blocks[0].text)
        XCTAssertEqual(joined.blocks.count, 3)
    }

    func testEachReferenceIsReadByItself() {
        var title = line("References", y: 760, size: 14, index: 0); title.bold = true
        let entries = [("Exemple P (2015). “The Smoke over the Ice.” Journal of Imaginary Glaciology,", "12(3), 45–67. doi:10.0000/exemple. URL https://example.org/a-long-address."),
                       ("Modèle A, Exemple P (2016). Albedo: A Handbook of the Snow. Imaginary Press, New", "York."),
                       ("Neige B (2017). “Dust and the Melt.” Imaginary Letters, 4, 1–9. doi:10.0000/neige", "Two."),
                       ("Suie C (2018). “Black Carbon in the Firn of a Range That Nobody Has Visited Since”, Notes", "of the Imaginary Society, 7, 11–19.")]
        var lines = [title], y = 735.0
        for (place, entry) in entries.enumerated() {
            lines.append(line(entry.0, x: 85, y: y, width: 420, index: 1 + place * 2)); lines.append(line(entry.1, x: 96, y: y - 13.5, width: 200, index: 2 + place * 2)); y -= 27
        }
        let found = blocks(lines)
        XCTAssertEqual(found.map(\.heading), [true, false, false, false, false])
        XCTAssertEqual(found.dropFirst().map { String($0.text.prefix(7)) }, ["Exemple", "Modèle ", "Neige B", "Suie C "])
        // A page that goes on with them has no title, and may open in the middle of one.
        let on = blocks(Array(lines.dropFirst(2)))
        XCTAssertEqual(on.count, 4); XCTAssertFalse(on.contains(where: \.heading))
        // Paragraphs that open with an indent are not references.
        let story = (0..<4).flatMap { place in [line("The summer of 2015 was the warmest of them all over the ice of the", x: 96, y: 740 - Double(place) * 27, width: 414), line("range, with smoke from the fires.", y: 726.5 - Double(place) * 27, width: 200)] }
        XCTAssertEqual(blocks(story).count, 4)
    }

    func testCodeKeepsItsLines() {
        func code(_ text: String, x: Double = 85, y: Double, index: Int) -> Line { var made = line(text, x: x, y: y, index: index); made.mono = true; return made }
        let program = [code("R> fit <- brm(albedo ~ dust + (1 | glacier),", y: 660, index: 5), code("+ data = ice, family = Beta())", y: 646.5, index: 6)]
        let lines = prose(from: 740, count: 4, index: 0) + program + prose(from: 610, count: 4, index: 8)
        let found = blocks(lines)
        XCTAssertEqual(found.map(\.code), [false, true, false])
        XCTAssertEqual(found[1].text, "R> fit <- brm(albedo ~ dust + (1 | glacier),\n+ data = ice, family = Beta())")
        XCTAssertEqual(found[1].anchors.count, found[1].text.utf16.count)
        XCTAssertFalse(found[1].flows)
        // The columns of what a program prints, in one piece or in several.
        func cell(_ text: String, _ column: Int, y: Double, index: Int) -> Line { code(text, x: 85 + Double(column) * 5.06, y: y, index: index) }
        let table = blocks([cell("glacier", 2, y: 700, index: 0), cell("dust", 12, y: 700, index: 1), cell("1", 0, y: 686.5, index: 2), cell("Peyto", 4, y: 686.5, index: 3), cell("0.31", 12, y: 686.5, index: 4)])
        XCTAssertEqual(table.map(\.text), ["  glacier   dust\n1   Peyto   0.31"])
        // « data = ice » is no equation; « y ∼ N » set apart is one.
        XCTAssertTrue(Reader.visualRegions(Reader.sheet(lines, page: sheet).lines, pageBounds: sheet).isEmpty)
        let formula = prose(from: 740, count: 4, index: 0) + [line("yi ∼ D(f(ηi), θ)", x: 250, y: 670, index: 5)] + prose(from: 640, count: 4, index: 8)
        XCTAssertEqual(Reader.visualRegions(Reader.sheet(formula, page: sheet).lines, pageBounds: sheet).map(\.kind), [.equation])
    }

    // MARK: Two articles as they were published

    @MainActor private func article(_ name: String) async throws -> (document: PDFDocument, model: PDFReadingModel, pages: [PDFReadingPage]) {
        let data = try Data(contentsOf: try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: "pdf")))
        let document = try XCTUnwrap(PDFDocument(data: data)), model = PDFReadingModel(), id = UUID()
        for page in 0..<document.pageCount { await model.load(page: page, documentID: id, bytes: data, fingerprint: "a") }
        return (document, model, try (0..<document.pageCount).map { try XCTUnwrap(model.content($0, documentID: id, fingerprint: "a")) })
    }

    @MainActor func testAnArticleOfTwentyEightPagesIsReadAsItsAuthorWroteIt() async throws {
        let (document, model, pages) = try await article("brms-2017")
        let blocks = pages.flatMap(\.blocks), texts = blocks.map(\.text).joined(separator: "\n")
        XCTAssertEqual(blocks.filter(\.title).map(\.text), ["brms: An R Package for Bayesian Multilevel Models Using Stan"])
        // Over it, the name of the journal, its date and its address: small, and on the line of its letters.
        let over = pages[0].blocks.prefix { !$0.title }
        XCTAssertFalse(over.isEmpty); XCTAssertTrue(over.allSatisfy { $0.aside && $0.levels.isEmpty }, over.map { "\($0.aside) \($0.levels) \($0.text)" }.joined(separator: "\n"))
        // Its sections are those of the plan it carries, in the same order and on the same pages.
        let plan = PDFHeading.all(in: document), read = model.headings(in: document)
        XCTAssertGreaterThan(plan.count, 15)
        let names = Set(plan.map { Reader.bare($0.title) })
        XCTAssertEqual(read.filter { names.contains(Reader.bare($0.title)) }.map { "\($0.page + 1) \(Reader.bare($0.title))" }, plan.map { "\($0.page + 1) \(Reader.bare($0.title))" })
        XCTAssertLessThan(read.count, plan.count + 14, read.map(\.title).joined(separator: "\n"))
        // Neither the head of its pages nor a mark that lands elsewhere.
        XCTAssertFalse(blocks.contains { !$0.title && $0.text.range(of: #"^\d*\s*(?:Journal of Statistical Software|brms: Bayesian Multilevel Models Using Stan in R)\s*\d*$"#, options: .regularExpression) != nil }, texts)
        for page in pages { for block in page.blocks { for place in block.pages { XCTAssertTrue(place == page.index || place == page.index + 1, "page \(page.index + 1) \(place + 1) \(block.text.prefix(60))") } } }
        XCTAssertTrue(blocks.contains { $0.code && $0.text.hasPrefix("R> ") })
        XCTAssertTrue(blocks.contains(where: \.aside))
        // What a program prints keeps its columns.
        let printed = try XCTUnwrap(pages[6].blocks.first { $0.code && $0.text.contains("censored") }).text.components(separatedBy: "\n")
        XCTAssertEqual(printed.count, 4, printed.joined(separator: "\n"))
        XCTAssertEqual(printed.map { ($0 as NSString).substring(from: ($0 as NSString).length - 7).trimmingCharacters(in: .whitespaces) }, ["disease", "other", "GN", "other"])
        XCTAssertEqual(Set(printed.map(\.count)).count, 1, printed.joined(separator: "\n"))
        // Its paragraphs, set a little further down one from the other, stay apart.
        XCTAssertTrue(blocks.contains { $0.text.hasPrefix("Similar to software packages like WinBUGS") })
        // A table whose cells are code is whole, and a reference in pieces is in order.
        let table = try XCTUnwrap(pages[21].blocks.first { $0.visual?.kind == .table }?.visual)
        XCTAssertGreaterThan(table.bounds.maxY, 722); XCTAssertLessThan(table.bounds.maxY, 750)
        XCTAssertTrue(texts.contains("Plummer M (2013). JAGS: Just Another Gibs Sampler. URL http://mcmc-jags.sourceforge.net/."))
        XCTAssertTrue(texts.contains("doi:10.1016/j.jmva.2009.04.008.")); XCTAssertTrue(texts.contains("Natarajan R (2006)."))
        // The words of its tightest lines, that PDFKit sticks.
        for words in ["Ordered Response Categories", "This class of priors is often referred to as hierarchical shrinkage family", "Plummer M (2008). “Penalized Loss Functions for Bayesian Model Comparison.”",
                      "The purpose of the present article is to provide a general overview", "in the same way as for other population-", "The covariance matrices"] { XCTAssertTrue(texts.contains(words), words) }
        // The plan knows which section one reads, from the first line to the last.
        XCTAssertNil(model.section(at: PDFSpot(page: 0), in: plan))
        for heading in plan { XCTAssertEqual(model.section(at: heading.spot, in: plan)?.title, heading.title) }
        // The letters set as one sign are letters: a word cut in the middle of them is whole again.
        XCTAssertNil(texts.rangeOfCharacter(from: CharacterSet(charactersIn: "\u{FB00}"..."\u{FB06}")))
        XCTAssertTrue(texts.contains("efficiency increases"))
        XCTAssertGreaterThan(blocks.count(where: { $0.visual?.kind == .figure }), 3)
    }

    @MainActor func testAnArticleInTwoColumnsWithoutAPlanNamesItsSections() async throws {
        let (document, model, pages) = try await article("twocol")
        XCTAssertTrue(PDFHeading.all(in: document).isEmpty)
        let read = model.headings(in: document).map(\.title)
        XCTAssertEqual(read.map(Reader.bare), ["introduction", "methods", "data"], read.joined(separator: "\n"))
        let headings = model.headings(in: document)
        for heading in headings { XCTAssertEqual(model.section(at: heading.spot, in: headings)?.title, heading.title) }
        // A row whose words stand far apart does not cut the paragraph it opens.
        let cut = pages.flatMap(\.blocks).filter { $0.text.hasPrefix("Quisque ullamcorper placerat ipsum. Cras nibh.") }
        XCTAssertEqual(cut.count, 2)
        XCTAssertTrue(cut.allSatisfy { $0.text.contains("Cras nibh. Morbi vel justo") }, cut.map(\.text).joined(separator: "\n"))
    }
}
