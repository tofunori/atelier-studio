import PDFKit
import XCTest
@testable import AtelierUI

/// Reading a document on the phone: its text, its changes, its two versions.
final class DocumentTests: XCTestCase {
    // MARK: Two versions

    func testTwoVersionsAreReunitedWithoutLosingAWord() {
        let both = SourceMerge.merge(base: "a\nb\nc\n", mine: "a\nB\nc\n", theirs: "a\nb\nC\n")
        XCTAssertEqual(both, .init(text: "a\nB\nC\n", mine: 1, theirs: 1, doubled: 0))
        // The same line, not the same words of it.
        XCTAssertEqual(SourceMerge.merge(base: "la pente est faible\n", mine: "la pente reste faible\n", theirs: "la pente est forte\n").text, "la pente reste forte\n")
        // The same words: both wordings stay, or the last one written here.
        let clash = SourceMerge.merge(base: "un\n", mine: "deux\n", theirs: "trois\n")
        XCTAssertEqual(clash.text, "deux\ntrois\n")
        XCTAssertEqual(clash.doubled, 1)
        XCTAssertEqual(SourceMerge.merge(base: "un\n", mine: "deux\n", theirs: "trois\n", keepsBoth: false).text, "deux\n")
        // Without a line break at the end.
        XCTAssertEqual(SourceMerge.merge(base: "a\nb", mine: "a\nb\nc", theirs: "z\nb").text, "z\nb\nc")
    }
    func testComparingTwoWordingsKeepsBothTexts() {
        let before = "la pente est faible", after = "la pente reste très faible"
        let runs = SourceMerge.compare(before, after)
        XCTAssertEqual(runs.filter { $0.kind != .added }.map(\.text).joined(), before)
        XCTAssertEqual(runs.filter { $0.kind != .removed }.map(\.text).joined(), after)
    }
    @MainActor func testKeepingAVersionLeavesTheOtherRecoverable() async throws {
        let model = WorkspaceModel()
        model.chat.isPreview = true
        let item = GalleryArtifact(name: "a.tex", data: Data("un\ndeux\n".utf8))
        try model.openArtifact(item, data: item.data!)
        model.source = "UN\ndeux\n"
        model.receiveDocumentVersion("un\nDEUX\n", for: item.id, expectedSource: "un\ndeux\n")
        let versions = try XCTUnwrap(model.twoVersions)
        XCTAssertEqual(versions.base, "un\ndeux\n"); XCTAssertEqual(versions.mine, "UN\ndeux\n"); XCTAssertEqual(versions.theirs, "un\nDEUX\n")
        await model.keepVersion(SourceMerge.merge(base: versions.base, mine: versions.mine, theirs: versions.theirs).text)
        XCTAssertEqual(model.source, "UN\nDEUX\n")
        XCTAssertNil(model.twoVersions)
        XCTAssertEqual(model.recoveredDrafts[item.id], "UN\ndeux\n")
    }

    // MARK: Reviewing a source

    @MainActor func testChangesThatWaitSurviveANewVersionOfTheMac() async throws {
        let model = WorkspaceModel()
        let first = "un\n\ndeux\n\ntrois\n", second = "UN\n\ndeux\n\ntrois\n", third = "UN\n\ndeux\n\nTROIS\n"
        let item = GalleryArtifact(name: "a.tex", data: Data(first.utf8))
        try model.openArtifact(item, data: item.data!)
        model.receiveDocumentVersion(second, for: item.id, expectedSource: first)
        await model.prepareDocumentReview()
        XCTAssertEqual(model.documentReview?.waitingChunks.count, 1)
        model.receiveDocumentVersion(third, for: item.id, expectedSource: second)
        await model.prepareDocumentReview()
        let waiting = try XCTUnwrap(model.documentReview?.waitingChunks)
        XCTAssertEqual(waiting.count, 2)
        for chunk in waiting {
            let text = model.source as NSString
            XCTAssertTrue(text.substring(from: chunk.start).hasPrefix(chunk.after))
        }
    }
    @MainActor func testPlacesAreToldByTheirLines() {
        let model = WorkspaceModel()
        model.source = "un\ndeux\ntrois\n"
        XCTAssertEqual(model.sourceLines(3, 7), "ligne 2")
        XCTAssertEqual(model.sourceLines(3, 8), "ligne 2")
        XCTAssertEqual(model.sourceLines(0, 13), "lignes 1 à 3")
    }

    // MARK: Opening

    @MainActor func testEachKindOfFileOpensTheWayOneReadsIt() throws {
        let model = WorkspaceModel()
        for (name, text) in [("a.md", "# Titre"), ("a.ipynb", "{\"cells\":[]}"), ("a.csv", "a,b\n1,2\n"), ("a.tex", "Texte")] {
            try model.openArtifact(GalleryArtifact(name: name), data: Data(text.utf8))
            XCTAssertEqual(model.documentMode, .reading, name)
            XCTAssertTrue(model.sourceAvailable, name)
        }
        try model.openArtifact(GalleryArtifact(name: "a.py"), data: Data("x = 1".utf8))
        XCTAssertEqual(model.documentMode, .source)
        let word = ExampleWorkspace.word(now: .now)
        try model.openArtifact(GalleryArtifact(name: "a.docx"), data: word)
        XCTAssertNotNil(model.word)
        XCTAssertFalse(model.sourceAvailable)
        // The file itself, not what the Mac tells of it.
        XCTAssertThrowsError(try model.openArtifact(GalleryArtifact(name: "b.docx"), data: Data([0x50, 0x4b, 0x03, 0x04])))
    }
    @MainActor func testAFileIsFoundFromTheOneThatNamesIt() {
        let model = WorkspaceModel()
        func file(_ name: String, _ folder: String) -> GalleryArtifact { GalleryArtifact(name: name, fileID: name, projectID: "p", folder: folder) }
        let article = file("article.tex", "manuscrit")
        model.gallery.remoteItems = [article, file("carte.png", "figures"), file("references.bib", "manuscrit")]
        XCTAssertEqual(model.neighbour("../figures/carte", of: article)?.name, "carte.png")
        XCTAssertEqual(model.neighbour("figures/carte.png", of: article)?.name, "carte.png")
        XCTAssertEqual(model.neighbour("references.bib", of: article)?.name, "references.bib")
        XCTAssertNil(model.neighbour("absent.png", of: article))
    }

    // MARK: Word

    func testAWordDocumentIsReadInTheOrderOfItsText() async throws {
        let reading = try WordReading(await ExampleWorkspace.word(now: .now))
        XCTAssertEqual(reading.edits.map(\.id), ["1", "3", "5", "6"])
        let first = try XCTUnwrap(reading.edits.first)
        XCTAssertEqual(first.section, "Résultats")
        XCTAssertEqual(first.author, "Claude")
        XCTAssertEqual(first.runs.first { $0.kind == .removed }?.text, "toutes les régions")
        XCTAssertEqual(first.runs.first { $0.kind == .added }?.text, "les trois régions")
        XCTAssertEqual(reading.remark(on: first)?.id, 1)
        XCTAssertEqual(reading.threads.map(\.id), [1, 3])
        XCTAssertEqual(reading.threads.first?.messages.map(\.author), ["Relecteur", "Toi"])
        XCTAssertEqual(reading.texts["p5"], "La pente reste négative dans les trois régions, avec ou sans l’été 2021.")
        XCTAssertTrue(reading.canUndo)
    }
    func testAReplyWhoseFirstCommentIsGoneIsStillRead() async throws {
        let whole = await ExampleWorkspace.word(now: .now)
        var file = try XCTUnwrap(JSONSerialization.jsonObject(with: whole) as? [String: Any])
        var comments = try XCTUnwrap(file["comments"] as? [[String: Any]])
        for index in comments.indices where comments[index]["parent"] is Int { comments[index]["parent"] = 99 }
        file["comments"] = comments
        let reading = try WordReading(JSONSerialization.data(withJSONObject: file))
        XCTAssertEqual(Set(reading.threads.map(\.id)), Set(comments.compactMap { $0["id"] as? Int }))
    }

    // MARK: LaTeX

    @MainActor func testACompilationProblemIsNamedWhereItStands() throws {
        let article = GalleryArtifact(name: "article.tex", fileID: "a", projectID: "p", folder: "manuscrit")
        func problem(_ json: String) throws -> LatexModel.Problem { try JSONDecoder().decode(LatexModel.Problem.self, from: Data(json.utf8)) }
        let own = try problem(#"{"text":"!","line":221,"file":{"fileId":"a","name":"article.tex","path":"manuscrit/article.tex"}}"#)
        XCTAssertEqual(own.title(in: article), "La ligne 221 bloque la compilation.")
        XCTAssertTrue(own.concerns(article))
        let other = try problem(#"{"text":"!","line":4,"file":{"fileId":"b","name":"methodes.tex","path":"manuscrit/chapitres/methodes.tex"}}"#)
        XCTAssertEqual(other.title(in: article), "methodes.tex bloque la compilation, ligne 4.")
        XCTAssertFalse(other.concerns(article))
        XCTAssertEqual(try problem(#"{"text":"!"}"#).title(in: article), "La compilation est bloquée.")
    }
    @MainActor func testTheBibliographyOfASourceIsFound() {
        XCTAssertEqual(LatexModel.bibliography(in: #"\addbibresource[location=local]{refs/these.bib}"#), "refs/these.bib")
        XCTAssertEqual(LatexModel.bibliography(in: #"\bibliography{these,autres}"#), "these.bib")
        XCTAssertNil(LatexModel.bibliography(in: "Rien"))
    }

    // MARK: PDF

    @MainActor func testAPdfIsSearchedThroughItsLineBreaksAndAccents() async throws {
        let document = try XCTUnwrap(PDFDocument(data: ExampleWorkspace.article()))
        let finder = PDFFinder()
        let shown = expectation(description: "found")
        finder.find("ÀLBEDO of bare ice", in: document, from: 0) { shown.fulfill() }
        await fulfillment(of: [shown], timeout: 5)
        XCTAssertEqual(finder.matches.first?.page, 0)
        XCTAssertEqual(finder.found?.index, 1)
        let accented = "la région de l’albédo"
        let pattern = try XCTUnwrap(PDFFinder.pattern("region de l'albedo"))
        XCTAssertNotNil(accented.range(of: pattern, options: [.regularExpression, .caseInsensitive]))
        XCTAssertNotNil("les gla-\nciers".range(of: try XCTUnwrap(PDFFinder.pattern("glaciers")), options: [.regularExpression, .caseInsensitive]))
        XCTAssertNil(PDFFinder.pattern("   "))
        // A page set tight may stick two words; what one types is not looked for inside another word.
        func holds(_ page: String, _ typed: String) throws -> Bool { page.range(of: try XCTUnwrap(PDFFinder.pattern(typed)), options: [.regularExpression, .caseInsensitive]) != nil }
        XCTAssertTrue(try holds("This class ofpriors is", "class of priors")); XCTAssertTrue(try holds("the class of priors", "ass of pri"))
        XCTAssertFalse(try holds("some information", "in form"))
        XCTAssertTrue(try holds("6Thisclassofpriorsisoftenreferredtoas", "This class of priors"))
        // Two or three letters set as one sign, whole or cut by the line.
        func finds(_ typed: String, _ page: String) throws -> Bool {
            page.range(of: try XCTUnwrap(PDFFinder.pattern(typed)), options: [.regularExpression, .caseInsensitive]) != nil
        }
        for (typed, page) in [("coefficient", "the coeﬃcient of"), ("coefficient", "the coef-\nﬁcient of"), ("coefficient", "the coefficient of"), ("wildfire", "a wildﬁre near"), ("wildfire", "a wild-\nfire near"),
                              ("effect", "an eﬀect on"), ("effect", "an ef-\nfect on"), ("snowflake", "a snowﬂake"), ("coeff", "the coeﬃcient"), ("coef", "the coeﬃcient"), ("eff", "effet"), ("off", "oﬀ")] {
            XCTAssertTrue(try finds(typed, page), typed + " / " + page)
        }
        XCTAssertFalse(try finds("fire", "ﬂy")); XCTAssertFalse(try finds("effect", "affect"))
    }
    @MainActor func testThePlanOfAPdfNamesItsPages() throws {
        let headings = PDFHeading.all(in: try XCTUnwrap(PDFDocument(data: ExampleWorkspace.article())))
        XCTAssertEqual(headings.map(\.title), ["1. Introduction", "2. Data and methods", "3. Results", "4. Discussion"])
        XCTAssertEqual(headings.map(\.page), [0, 0, 1, 1])
    }
    @MainActor func testAFingerAlongALineMarksWholeWords() throws {
        let document = try XCTUnwrap(PDFDocument(data: ExampleWorkspace.article())), page = try XCTUnwrap(document.page(at: 0))
        let text = try XCTUnwrap(page.string) as NSString
        let first = try XCTUnwrap(page.selection(for: text.range(of: "Discharge"))).bounds(for: page)
        let last = try XCTUnwrap(page.selection(for: text.range(of: "afternoon"))).bounds(for: page)
        // From the middle of a word to the middle of another, the finger a little lower at the end.
        let chosen = PDFStroke.selection(from: .init(page: page, point: CGPoint(x: first.midX, y: first.midY)),
                                         to: .init(page: page, point: CGPoint(x: last.midX, y: last.midY - last.height * 0.6)), in: document)
        XCTAssertEqual(chosen?.string?.trimmingCharacters(in: .whitespacesAndNewlines), "Discharge peaked in the afternoon")
        XCTAssertNil(PDFStroke.word(at: .init(page: page, point: CGPoint(x: 5, y: 5))))
    }
    func testTheInksOfTheMacAndOfZoteroHaveTheirNeighbourHere() {
        XCTAssertEqual(AnnotationInk(nearest: "blue"), .blue)
        XCTAssertEqual(AnnotationInk(nearest: "#ffd400"), .amber)
        XCTAssertEqual(AnnotationInk(nearest: "#2ea8e5"), .blue)
        XCTAssertEqual(AnnotationInk(nearest: "#5fb236"), .green)
        XCTAssertEqual(AnnotationInk(nearest: nil), .initial)
    }
    @MainActor func testARemovedMarkComesBackAndIsToldAgain() throws {
        let store = PDFAnnotations(directory: nil)
        let mark = PDFMark(id: UUID(), documentKey: "k", fileName: "a.pdf", text: "neige", regions: [.init(page: 0, bounds: CGRect(x: 1, y: 1, width: 9, height: 9))], style: .highlight, note: "", createdAt: Date(), ink: .blue)
        try store.save(mark)
        try store.confirmSentToMac([mark], removals: [])
        try store.remove(mark.id, tellMac: true)
        XCTAssertFalse(store.holds(mark.id))
        XCTAssertEqual(store.pendingForMac(documentKey: "k").removals.count, 1)
        try store.restore(mark)
        XCTAssertTrue(store.holds(mark.id))
        XCTAssertTrue(store.pendingForMac(documentKey: "k").removals.isEmpty)
        XCTAssertEqual(store.pendingForMac(documentKey: "k").marks.count, 1)
    }

    // MARK: Articles

    private func article(_ key: String, _ title: String = "T", creators: String = "Solberg", doi: String? = nil, at: LibraryArticle.Place? = nil) -> LibraryArticle {
        var made = LibraryArticle(key: key, title: title, creators: creators, year: "2022", publication: "Revue", hasPdf: true, pdfKey: nil, pdfFile: nil)
        made.doi = doi; made.at = at
        return made
    }
    func testAnArticleIsNamedTheWayOneCitesIt() throws {
        XCTAssertEqual(article("a").short, "Solberg 2022")
        XCTAssertEqual(article("a", creators: "Solberg, Roy").citation, "(Solberg et Roy, 2022)")
        XCTAssertEqual(article("a", creators: "Solberg, Roy, Exemple").byline, "Solberg et al., Revue")
        XCTAssertEqual(article("a", "Sans auteur", creators: "").citation, "(Sans auteur, 2022)")
        let told = try JSONDecoder().decode(LibraryArticle.self, from: Data(#"{"key":"a","title":"T","creators":"S","year":"2022","publication":"R","hasPdf":true,"collections":[3],"annots":2,"at":{"page":3,"pages":6,"when":1800000000}}"#.utf8))
        XCTAssertEqual(told.at?.words, "page 3 sur 6")
        XCTAssertEqual(told.at?.ended, false)
        XCTAssertEqual(told.collections, [3])
    }
    @MainActor func testACitationOfASourceFindsItsArticle() {
        let library = LibraryModel(folder: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        library.articles = [article("a", "The Arctic snow: a review"), article("b", "Other", doi: "https://doi.org/10.1000/ABC")]
        let bibliography = """
        @article{solberg2022,
          title = {The {Arctic} Snow: A Review},
          year = {2022}
        }
        @article{roy2023, booktitle = "x", title = "Different", doi = {10.1000/abc} }
        @book{absent, title = {Nowhere}}
        """
        XCTAssertEqual(library.article(citedAs: "solberg2022", in: bibliography)?.key, "a")
        XCTAssertEqual(library.article(citedAs: "roy2023", in: bibliography)?.key, "b")
        XCTAssertNil(library.article(citedAs: "absent", in: bibliography))
        XCTAssertNil(library.article(citedAs: "solberg", in: bibliography))
    }
    @MainActor func testArticlesInReadingAreTheLastOnesLeftBeforeTheirEnd() {
        let model = WorkspaceModel()
        let now = Date.now.timeIntervalSince1970
        model.library.articles = [article("old", at: .init(page: 2, pages: 9, when: now - 90 * 86_400)), article("done", at: .init(page: 9, pages: 9, when: now)),
                                  article("last", at: .init(page: 3, pages: 9, when: now - 60)), article("before", at: .init(page: 3, pages: 9, when: now - 3600)), article("never")]
        XCTAssertEqual(model.articlesInReading.map(\.key), ["last", "before"])
    }
    @MainActor func testWhatTheSearchFindsIsTiedToItsArticles() throws {
        let library = LibraryModel(folder: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        ExampleWorkspace.fillLibrary(library, now: .now)
        let search = ArticleSearch()
        search.show(try XCTUnwrap(ExampleWorkspace.articleHits))
        XCTAssertEqual(search.passages(in: library).map(\.article.key), ["ARTICLE1", "ARTICLE3"])
        XCTAssertEqual(search.notes(in: library).map(\.page), [2])
        XCTAssertEqual(search.notes(in: library).first?.ink, .blue)
        XCTAssertEqual(search.named(SearchModel.words("solberg 2021"), in: library).map(\.key), ["ARTICLE1"])
        library.articles = []
        XCTAssertTrue(search.passages(in: library).isEmpty)
    }

    // MARK: Examples

    /// Every scene the CI photographs opens what it names.
    @MainActor func testExampleDocumentsOpen() async throws {
        for (scene, name) in [("word", "chapitre1.docx"), ("tex-review", "article.tex"), ("tex-versions", "article.tex"), ("tex-pdf", "article.tex"), ("table", "pentes.csv"), ("notebook", "ecart_2018.ipynb"), ("markdown", "notes.md"), ("code-review", "trace_albedo.py"), ("pdf-notes", "albedo.pdf")] {
            let model = WorkspaceModel()
            ExampleWorkspace.fill(model, now: .now)
            XCTAssertTrue(ExampleWorkspace.showDocument(scene, in: model), scene)
            XCTAssertEqual(model.viewedArtifact?.name, name, scene)
            XCTAssertEqual(model.surface, .document, scene)
            switch scene {
            case "tex-review": await model.prepareDocumentReview(); XCTAssertEqual(model.documentReview?.waitingChunks.count, 3)
            case "tex-versions": XCTAssertNotNil(model.twoVersions)
            case "tex-pdf": XCTAssertNotNil(model.latex.pdf); XCTAssertEqual(model.documentMode, .pdf)
            case "code-review": await model.prepareDocumentReview(); XCTAssertEqual(model.documentReview?.waitingChunks.count, 1)
            case "pdf-notes": XCTAssertEqual(model.documentPDFMarks.count, 3)
            default: break
            }
        }
    }
}
