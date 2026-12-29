import SwiftUI
import PDFKit

@MainActor @Observable final class PDFReadingModel {
    /// Pages as read: a paragraph cut by a page break is whole on the page where it begins.
    private(set) var pages: [Int: PDFReadingPage] = [:]
    private(set) var errors: [Int: String] = [:]
    @ObservationIgnored private var extracted: [Int: PDFReadingPage] = [:]
    private var documentID: UUID?
    private var fingerprint: String?
    @ObservationIgnored private var extractor: PDFReadingExtractor?
    func content(_ page: Int, documentID: UUID, fingerprint: String? = nil) -> PDFReadingPage? { self.documentID == documentID && self.fingerprint == fingerprint ? pages[page] : nil }
    func failure(_ page: Int, documentID: UUID, fingerprint: String? = nil) -> String? { self.documentID == documentID && self.fingerprint == fingerprint ? errors[page] : nil }

    func load(page: Int, documentID: UUID, bytes: Data?, fingerprint: String? = nil) async {
        guard !Task.isCancelled else { return }
        if self.documentID != documentID || self.fingerprint != fingerprint {
            self.documentID = documentID; self.fingerprint = fingerprint; pages = [:]; errors = [:]; extracted = [:]
            extractor = bytes.map { PDFReadingExtractor(bytes: $0) }
        }
        guard extracted[page] == nil else { return }
        guard let extractor else { errors[page] = "Le texte de cette page est indisponible."; return }
        do {
            let result = try await extractor.page(page)
            guard !Task.isCancelled, self.documentID == documentID, self.fingerprint == fingerprint else { return }
            extracted[page] = result; errors[page] = nil
            for index in [page - 1, page, page + 1] { join(index) }
        } catch {
            guard !Task.isCancelled, !(error is CancellationError), self.documentID == documentID, self.fingerprint == fingerprint else { return }
            errors[page] = "Cette page ne peut pas être adaptée. Lis-la dans le PDF."
        }
    }

    private func join(_ index: Int) {
        guard let current = extracted[index] else { return }
        let page = PDFReadingPage.joining(previous: extracted[index - 1], current: current, next: extracted[index + 1])
            .joiningHyphenatedLines(isWord: PDFReadingDictionary.isWord)
        let blocks = pages[index]?.blocks
        // Rebuilding an unchanged page would redraw its text and lose the reader's selection.
        if blocks == nil || blocks!.map(\.text) != page.blocks.map(\.text) || pages[index]?.continued != page.continued { pages[index] = page }
    }

    // MARK: Places

    /// The rows of the text, one for each block: a page that has not come yet holds one row.
    func rows(pageCount: Int, documentID: UUID, fingerprint: String?) -> [Row] {
        guard self.documentID == documentID, self.fingerprint == fingerprint else {
            return (0..<pageCount).map { Row(id: Place(page: $0, block: 0), kind: .waiting, opens: true) }
        }
        var rows: [Row] = []
        for index in 0..<pageCount {
            let first = Place(page: index, block: 0)
            if let page = pages[index] {
                if page.blocks.isEmpty {
                    if !page.continued { rows.append(Row(id: first, kind: .picture, opens: true)) }
                } else {
                    for (order, block) in page.blocks.enumerated() {
                        rows.append(Row(id: Place(page: index, block: block.id), kind: .block(block), opens: order == 0 && !page.continued))
                    }
                }
            } else if let error = errors[index] { rows.append(Row(id: first, kind: .failed(error), opens: true)) }
            else { rows.append(Row(id: first, kind: .waiting, opens: true)) }
        }
        return rows
    }
    struct Place: Hashable, Sendable { let page: Int; let block: Int }
    struct Row: Identifiable {
        enum Kind { case block(PDFReadingBlock), picture, waiting, failed(String) }
        let id: Place
        let kind: Kind
        /// The page begins here: its number stands in the margin.
        let opens: Bool
    }

    /// The row of a place of the PDF: the section one names, the words that stand there, or what one reads next.
    func place(of spot: PDFSpot) -> Place {
        let page = pages[spot.page]
        if let words = spot.words, !PDFReadingExtractor.key(words).isEmpty {
            let titles = page?.blocks.filter(\.heading) ?? [], whole = PDFReadingExtractor.key(words), bare = PDFReadingExtractor.bare(words)
            // The plan of a PDF often leaves out the number of a section.
            if let named = titles.first(where: { PDFReadingExtractor.key($0.text).hasPrefix(whole) }) ?? titles.first(where: { PDFReadingExtractor.bare($0.text) == bare }) {
                return Place(page: spot.page, block: named.id)
            }
        }
        if let point = spot.point {
            // A paragraph begun on the page before is read there, whole.
            for index in [spot.page, spot.page - 1] {
                if let found = pages[index]?.blocks.first(where: { (index == spot.page || $0.visual == nil) && $0.holds(point, page: spot.page) }) { return Place(page: index, block: found.id) }
            }
            if let next = page?.block(at: point) { return Place(page: spot.page, block: next) }
            if let last = page?.blocks.last { return Place(page: spot.page, block: last.id) }
        }
        return Place(page: spot.page, block: page?.blocks.first?.id ?? 0)
    }
    /// The section one is in: the last one that opens before this place. None over the first.
    func section(at spot: PDFSpot, in headings: [PDFHeading]) -> PDFHeading? {
        let here = place(of: spot)
        return headings.last { heading in
            guard heading.page == here.page else { return heading.page < here.page }
            return place(of: heading.spot).block <= here.block
        }
    }
    /// Where a row stands in the PDF.
    func spot(of place: Place) -> PDFSpot {
        PDFSpot(page: place.page, point: pages[place.page]?.blocks.first { $0.id == place.block }?.start(on: place.page))
    }

    /// The sections the pages name themselves, for a PDF that carries no plan.
    func headings(in document: PDFDocument?) -> [PDFHeading] {
        var found: [PDFHeading] = []
        for index in pages.keys.sorted() {
            guard let sheet = document?.page(at: index) else { continue }
            for block in pages[index]?.blocks ?? [] where block.heading && !block.title && block.text.count < 140 && block.text.contains(where: \.isLetter) {
                let point = spot(of: Place(page: index, block: block.id)).point
                found.append(PDFHeading(id: found.count, title: block.text, level: Self.level(block.text), page: index,
                                        destination: point.map { PDFDestination(page: sheet, at: $0) }))
            }
        }
        return found
    }
    /// « 2.3 Equilibrium line » stands under « 2 Methods ».
    nonisolated static func level(_ title: String) -> Int {
        guard let number = title.range(of: #"^\d+(\.\d+)*"#, options: .regularExpression) else { return 0 }
        return title[number].filter { $0 == "." }.count
    }
}

struct PDFReadingView: View {
    let workspace: WorkspaceModel
    let model: PDFReadingModel
    let hand: ReadingHand
    /// The places of the words one looks for, and the one in hand.
    var matches: [PDFFinder.Match] = []
    var match: PDFFinder.Match? = nil
    var paper = ReadingPaper.auto
    let highlight: (DocumentPassage, AnnotationInk) -> Void
    let mac: (SharedPDFMark) -> Void
    let tapped: () -> Void
    @State private var position: PDFReadingModel.Place?
    @State private var aim = Aim(spot: PDFSpot(page: 0), request: nil)
    /// The place one asked for is on the screen: from here on, the screen says where one is.
    @State private var settled = false
    /// The bars at their largest: the text does not move when they leave.
    @State private var top: CGFloat = 0
    @State private var lost: Int?
    @State private var figure: Figure?
    @AppStorage("atelier.documentSize") private var size = 19.0
    @AppStorage("atelier.readingFont") private var readingFont = "serif"
    @AppStorage("atelier.readingSpacing") private var spacing = 1
    @AppStorage("atelier.notesInText") private var notesInText = true
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private struct Figure: Identifiable { let id = UUID(); let name: String; let image: UIImage; let page: Int }
    private struct Aim: Equatable { let id = UUID(); let spot: PDFSpot; let request: UUID? }
    private typealias Place = PDFReadingModel.Place
    private typealias Row = PDFReadingModel.Row

    private var letters: CGFloat { size * scale }
    private var pageCount: Int { workspace.pdfDocument?.pageCount ?? 0 }

    var body: some View {
        GeometryReader { room in
            text(width: min(680, room.size.width - 48), top: max(top, room.safeAreaInsets.top))
                .overlay(alignment: .top) { edge(height: room.safeAreaInsets.top + 14).ignoresSafeArea(edges: .top) }
                .onChange(of: room.safeAreaInsets.top, initial: true) { _, inset in top = max(top, inset) }
                .onChange(of: room.size.width) { _, _ in top = room.safeAreaInsets.top }
        }
        .overlay { ReadingPalette(hand: hand, mark: highlight, note: note, cite: { workspace.citePDF($0, note: "") }) }
        .onChange(of: workspace.pdfNavigationRequest, initial: true) { _, request in aim = Aim(spot: asked, request: request) }
        .onChange(of: match.map { ObjectIdentifier($0.selection) }) { _, _ in if let match { aim = Aim(spot: spot(of: match), request: nil) } }
        .task(id: aim.id) { await settle(aim.spot) }
        .task(id: position?.page) { await prepare(around: position?.page) }
        .onChange(of: position) { _, place in follow(place) }
        .onDisappear { hand.clear() }
        .alert("Passage à choisir dans le PDF", isPresented: Binding(get: { lost != nil }, set: { if !$0 { lost = nil } })) {
            Button("Voir le PDF") {
                if let index = lost { workspace.showPDFPage(index) }
                lost = nil
            }
            Button("Annuler", role: .cancel) { lost = nil }
        } message: { Text("La place exacte de ces mots n’est pas sûre dans le texte. Rien n’a été annoté.") }
        .sheet(item: $figure) { figure in closer(figure) }
    }

    private func text(width: CGFloat, top: CGFloat) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(model.rows(pageCount: pageCount, documentID: workspace.documentID, fingerprint: workspace.pdfFingerprint)) { row in
                    // Each row is as wide as the screen: brought back to one when a panel opens, the page would else slide by its margin.
                    line(row, width: width).frame(width: max(0, width)).frame(maxWidth: .infinity)
                }
            }
            .scrollTargetLayout()
            .padding(.bottom, 32)
        }
        .scrollPosition(id: $position, anchor: .top)
        .contentMargins(.top, top + 8, for: .scrollContent)
        .scrollEdgeEffectHidden(true, for: .all)
        .onScrollGeometryChange(for: ReadingHand.Travel.self) { page in
            ReadingHand.Travel(offset: page.contentOffset.y + page.contentInsets.top, left: page.contentSize.height - page.visibleRect.maxY)
        } action: { old, new in hand.moved(from: old, to: new) }
        .onScrollPhaseChange { _, phase in
            hand.moving = phase == .interacting || phase == .decelerating
            if phase == .interacting { hand.touched = true }
        }
        .onTapGesture(perform: tapped)
        .ignoresSafeArea(edges: .top)
        .accessibilityIdentifier("pdfReadingView")
    }
    /// The words fade before they reach the bar.
    private func edge(height: CGFloat) -> some View {
        LinearGradient(stops: [.init(color: paper.background, location: 0), .init(color: paper.background, location: 0.8), .init(color: paper.background.opacity(0), location: 1)],
                       startPoint: .top, endPoint: .bottom)
            .frame(height: height).allowsHitTesting(false).accessibilityHidden(true)
    }

    // MARK: Where one is

    private var asked: PDFSpot {
        if let spot = workspace.pdfSpot, spot.page == workspace.pdfPage { return spot }
        return PDFSpot(page: workspace.pdfPage)
    }
    private func spot(of match: PDFFinder.Match) -> PDFSpot {
        guard let sheet = workspace.pdfDocument?.page(at: match.page) else { return PDFSpot(page: match.page) }
        let box = match.selection.selectionsByLine().first?.bounds(for: sheet) ?? match.selection.bounds(for: sheet)
        return PDFSpot(page: match.page, point: CGPoint(x: box.minX + min(4, box.width / 2), y: box.midY))
    }
    /// The page one asks for and its neighbours come first: a paragraph cut by a page is then whole.
    private func settle(_ spot: PDFSpot) async {
        settled = false; hand.touched = false
        if model.content(spot.page, documentID: workspace.documentID, fingerprint: workspace.pdfFingerprint) == nil { position = Place(page: spot.page, block: 0) }
        var held: Place?
        for index in [spot.page, spot.page - 1, spot.page + 1] {
            await load(index)
            if Task.isCancelled { return }
            // One reads already: the page is no longer ours to move.
            if hand.touched { settled = true; return follow(position) }
            let place = model.place(of: spot)
            // One sees the place as soon as its page is there. The page before may then take its paragraph back.
            guard place != held || index > spot.page else { continue }
            // Asked again for the row it already holds, the list would not move.
            if position == place { position = nil; await Task.yield() }
            position = place; held = place
        }
        try? await Task.sleep(for: .milliseconds(120))
        guard !Task.isCancelled else { return }
        settled = true
    }
    /// The next pages, then those above, so that nothing arrives under the eyes.
    private func prepare(around page: Int?) async {
        guard let page else { return }
        for index in [page, page + 1, page - 1, page + 2, page - 2, page + 3] {
            if Task.isCancelled { return }
            await load(index)
        }
    }
    private func load(_ index: Int) async {
        guard index >= 0, index < pageCount else { return }
        await model.load(page: index, documentID: workspace.documentID, bytes: workspace.documentBytes, fingerprint: workspace.pdfFingerprint)
    }
    private func follow(_ place: Place?) {
        guard settled, let place, workspace.documentMode == .reading, workspace.shows(.document) else { return }
        workspace.pdfSpot = model.spot(of: place)
        if workspace.pdfPage != place.page { workspace.pdfPage = place.page }
    }

    // MARK: A row

    private func line(_ row: Row, width: CGFloat) -> some View {
        content(row, width: width)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .topTrailing) {
                if row.opens, row.id.page > 0 {
                    Text(verbatim: "\(row.id.page + 1)").font(.system(size: 11, weight: .medium)).monospacedDigit().foregroundStyle(AtelierTheme.secondaryText)
                        .fixedSize().frame(width: 22, alignment: .trailing).offset(x: 19, y: 4).accessibilityLabel("Page \(row.id.page + 1)")
                }
            }
    }
    @ViewBuilder private func content(_ row: Row, width: CGFloat) -> some View {
        switch row.kind {
        case .block(let block):
            Group {
                if let visual = block.visual { picture(visual, row: row.id, width: width) } else { words(block, row: row.id, width: width) }
            }
            // What slides goes to the edge of the screen, where the number of the page stands: it begins under it.
            .padding(.top, row.opens && row.id.page > 0 && slides(block, width: width) ? 22 : 0)
        case .picture:
            VStack(alignment: .leading, spacing: 4) {
                Text("Cette page est une image. Son texte se lit dans le PDF.").foregroundStyle(AtelierTheme.secondaryText)
                Button("Voir la page") { workspace.showPDFPage(row.id.page) }.buttonStyle(.atelierSecondary)
            }
            .padding(.vertical, 24)
        case .failed(let error):
            NoticeLine(text: error, action: ("Réessayer", { Task { await load(row.id.page) } })).padding(.vertical, 24)
        case .waiting:
            WorkRing(side: 22).frame(maxWidth: .infinity, minHeight: 420).accessibilityLabel("Le texte arrive")
        }
    }

    private func words(_ block: PDFReadingBlock, row: Place, width: CGFloat) -> some View {
        let small = block.label > 0 || block.aside
        let notes = notes(under: block, page: row.page)
        return VStack(alignment: .leading, spacing: 4) {
            let text = PDFReadingSelectableText(text: block.text, font: block.code ? code(block, width: width) : font(for: block), highlights: highlights(in: block), levels: block.levels,
                pageBreaks: block.pageBreaks.map { (offset: $0.offset, label: "\($0.page + 1)") },
                onAnnotate: { _ in }, onQuote: { _ in },
                onOpenMark: open, onFigure: showFigure, onTap: tapped,
                onSelect: { view, range, box in choose(view, range: range, box: box, block: block, page: row.page) },
                leading: small || block.code ? 0.2 : block.heading ? 0.12 : ReadingPanel.leading(spacing),
                tone: UIColor(small ? AtelierTheme.secondaryText : AtelierTheme.text), label: block.label)
            Group {
                // A program keeps its lines and its columns: a long one slides aside.
                if slides(block, width: width) { ReadingSlide { text.frame(width: span(of: block, width: width)) } } else { text }
            }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(block.heading ? .isHeader : [])
                .accessibilityIdentifier("pdfReadingText.\(row.page).\(row.block)")
            ForEach(notes) { note in NoteUnder(ink: note.ink, text: note.text) { open(note.id) } }
        }
        .padding(.top, block.title ? (row.block == 0 ? 4 : letters * 0.7) : block.heading ? letters * 0.5 : 0)
        .padding(.bottom, after(block, notes: !notes.isEmpty))
    }
    /// The letters of a program: a little smaller where that shows its lines whole, never so small that one squints.
    static func program(_ text: String, letters: CGFloat, width: CGFloat) -> (font: UIFont, span: CGFloat) {
        let longest = text.split(separator: "\n").map(\.utf16.count).max() ?? 0, usual = max(12, letters * 0.7), least = max(11, letters * 0.58)
        func span(_ side: CGFloat) -> CGFloat {
            ceil(CGFloat(longest) * ("0" as NSString).size(withAttributes: [.font: UIFont.monospacedSystemFont(ofSize: side, weight: .regular)]).width) + 4
        }
        var side = usual
        if span(usual) > width, span(least) <= width {
            side = least
            while side + 0.25 < usual, span(side + 0.25) <= width { side += 0.25 }
        }
        return (.monospacedSystemFont(ofSize: side, weight: .regular), span(side))
    }
    private func code(_ block: PDFReadingBlock, width: CGFloat) -> UIFont { Self.program(block.text, letters: letters, width: width).font }
    private func span(of code: PDFReadingBlock, width: CGFloat) -> CGFloat { Self.program(code.text, letters: letters, width: width).span }
    /// Wider than the column, even so.
    private func slides(_ block: PDFReadingBlock, width: CGFloat) -> Bool {
        if let visual = block.visual { return visual.kind == .table && ReadingPicture.slides(visual, letters: letters, width: width) }
        return block.code && span(of: block, width: width) > width
    }
    private func after(_ block: PDFReadingBlock, notes: Bool) -> CGFloat {
        if block.title { return letters * 0.7 }
        if block.heading { return letters * 0.5 }
        if block.aside, !notes { return letters * 0.5 }
        if block.label > 0 { return letters * 1.4 }
        return notes ? letters * 0.5 : letters * 0.85
    }
    @ViewBuilder private func picture(_ visual: PDFReadingVisual, row: Place, width: CGFloat) -> some View {
        if let image = ReadingPictures.picture(visual, key: "\(workspace.documentID):\(workspace.pdfFingerprint):\(row.page).\(row.block)") {
            VStack(alignment: .leading, spacing: 4) {
                ReadingPicture(visual: visual, image: image, letters: letters, width: width) { show(visual, image: image, page: row.page) }
                    .accessibilityIdentifier("pdfReadingVisual.\(row.page).\(row.block)")
                ForEach(notes(on: visual, page: row.page)) { note in NoteUnder(ink: note.ink, text: note.text) { open(note.id) } }
            }
            .padding(.top, 4).padding(.bottom, visual.kind == .equation ? letters * 0.75 : letters * 0.6)
        }
    }

    private func font(for block: PDFReadingBlock) -> UIFont {
        // The words of a figure and the notes of a page are those of the app; the article keeps its own letters.
        if block.label > 0 || block.aside { return .systemFont(ofSize: max(13, letters * 0.763), weight: .regular) }
        let side = letters * (block.title ? 1.35 : block.heading ? 1.1 : 1)
        let base = UIFont.systemFont(ofSize: side, weight: block.heading ? .semibold : .regular)
        return readingFont == "system" ? base : UIFont(descriptor: base.fontDescriptor.withDesign(.serif) ?? base.fontDescriptor, size: side)
    }

    // MARK: The words one chooses

    private func choose(_ view: UITextView, range: NSRange, box: CGRect, block: PDFReadingBlock, page: Int) {
        let documentID = workspace.documentID, fingerprint = workspace.pdfFingerprint
        hand.choose(view, range: range, text: SelectableChatText.passage(in: block.text, range: range), box: box) { act in
            use(range, block: block, page: page, documentID: documentID, fingerprint: fingerprint, then: act)
        }
    }
    private func note(_ passage: DocumentPassage) { workspace.annotationDraft = AnnotationDraft(passage: passage) }

    /// The chosen words, with their place in the PDF; none is guessed.
    private func use(_ range: NSRange, block: PDFReadingBlock, page: Int, documentID: UUID, fingerprint: String?, then act: (DocumentPassage) -> Void) {
        guard workspace.documentID == documentID, workspace.pdfFingerprint == fingerprint else { return }
        guard let regions = block.pageRegions(for: range),
              let text = SelectableChatText.passage(in: block.text, range: range) else { lost = page; return }
        let first = regions.first?.page ?? page
        act(DocumentPassage(documentID: documentID, fileName: workspace.pdfName, location: "page \(first + 1)", text: text,
            regions: regions.map { .init(pageIndex: $0.page, bounds: $0.bounds) },
            articleKey: workspace.currentArticle?.key, articleAttachmentKey: workspace.currentArticle?.pdfKey))
    }

    /// Marks of every page the block covers, a paragraph continued on the next page included.
    private func highlights(in block: PDFReadingBlock) -> [PDFReadingHighlight] {
        var result: [PDFReadingHighlight] = []
        for index in block.pages {
            for mark in workspace.documentPDFMarks {
                let regions = mark.regions.filter { $0.page == index }.map(\.bounds)
                guard !regions.isEmpty else { continue }
                result += block.ranges(inside: regions, page: index).map {
                    PDFReadingHighlight(range: $0, color: mark.color.uiColor, underline: mark.style == .underline,
                                        markID: mark.id.uuidString, hasNote: !mark.note.isEmpty)
                }
            }
            guard let page = workspace.pdfDocument?.page(at: index) else { continue }
            for mark in workspace.documentSharedPDFMarks where mark.page == index + 1 && ["hl", "ul", "st", "comment"].contains(mark.kind) {
                let regions = mark.rects.compactMap { SharedPDFMark.bounds($0, on: page) }
                result += block.ranges(inside: regions, page: index).map {
                    PDFReadingHighlight(range: $0, color: mark.uiColor, underline: mark.kind == "ul" || mark.kind == "comment",
                                        strikethrough: mark.kind == "st", markID: "mac:" + mark.id, hasNote: !mark.displayNote.isEmpty)
                }
            }
            for found in matches where found.page == index {
                let regions = found.selection.selectionsByLine().map { $0.bounds(for: page) }
                let color = found.selection === match?.selection ? AnnotationInk.orange.uiColor : AnnotationInk.amber.uiColor
                result += block.ranges(inside: regions, page: index).map { PDFReadingHighlight(range: $0, color: color, underline: false) }
            }
        }
        // The note is written under the passage, or its sign stands in the margin.
        if notesInText { for index in result.indices { result[index].hasNote = false } }
        // A note sign once, at the end of the passage, even when the mark spans several pieces.
        var noted = Set<String>()
        for index in result.indices.reversed() where result[index].hasNote {
            if !noted.insert(result[index].markID ?? "").inserted { result[index].hasNote = false }
        }
        return result
    }

    private struct Note: Identifiable { let id: String; let ink: AnnotationInk; let text: String }
    /// The notes whose passage ends in this block, one time each.
    private func notes(under block: PDFReadingBlock, page: Int) -> [Note] {
        guard notesInText else { return [] }
        let pages = block.pages
        return notes { index, box in pages.contains(index) && !block.ranges(inside: [box], page: index).isEmpty }
    }
    private func notes(on visual: PDFReadingVisual, page: Int) -> [Note] {
        guard notesInText else { return [] }
        return notes { index, box in index == page && visual.bounds.contains(CGPoint(x: box.midX, y: box.midY)) }
    }
    private func notes(where ends: (Int, CGRect) -> Bool) -> [Note] {
        var found: [Note] = []
        for mark in workspace.documentPDFMarks where !mark.note.isEmpty {
            if let last = mark.regions.last, ends(last.page, last.bounds) { found.append(Note(id: mark.id.uuidString, ink: mark.color, text: mark.note)) }
        }
        for mark in workspace.documentSharedPDFMarks where !mark.displayNote.isEmpty {
            guard let sheet = workspace.pdfDocument?.page(at: mark.page - 1), let last = mark.rects.last.flatMap({ SharedPDFMark.bounds($0, on: sheet) }) else { continue }
            if ends(mark.page - 1, last) { found.append(Note(id: "mac:" + mark.id, ink: mark.ink, text: mark.displayNote)) }
        }
        return found
    }

    private func open(_ id: String) {
        if id.hasPrefix("mac:") {
            if let mark = workspace.documentSharedPDFMarks.first(where: { "mac:" + $0.id == id }) { mac(mark) }
        } else if let mark = workspace.documentPDFMarks.first(where: { $0.id.uuidString == id }) {
            workspace.annotationDraft = AnnotationDraft(passage: workspace.passage(for: mark))
        }
    }

    // MARK: Figures

    private func show(_ visual: PDFReadingVisual, image: UIImage, page: Int) {
        let name = switch visual.kind {
        case .figure: visual.figure.map { "Figure \($0)" } ?? "Figure"
        case .table: visual.figure.map { "Tableau \($0.dropFirst().uppercased())" } ?? "Tableau"
        case .equation: visual.number.map { "Équation \($0)" } ?? "Équation"
        case .page: "Page \(page + 1)"
        }
        figure = Figure(name: name, image: visual.inked ? ReadingPictures.onWhite(image) : image, page: page)
    }
    private func closer(_ figure: Figure) -> some View {
        FigureCanvas(image: figure.image, name: figure.name)
            .safeAreaInset(edge: .top, spacing: 0) {
                SheetBar(figure.name) {
                    RoundGlassButton("Voir dans le PDF", symbol: "doc.text") { self.figure = nil; workspace.showPDFPage(figure.page) }
                }
            }
            .background(AtelierTheme.background)
            .presentationDetents([.medium, .large]).presentationCornerRadius(36)
    }

    /// The caption of a figure, « 9 », or of a table, « t2 », at the start of a line of the PDF.
    nonisolated static func caption(of number: String) -> NSRegularExpression? {
        let table = number.hasPrefix("t"), digits = NSRegularExpression.escapedPattern(for: table ? String(number.dropFirst()) : number)
        return try? NSRegularExpression(pattern: #"(?mi)^\s*(?:"# + (table ? "Table|Tableau|Tab\\." : "Figure|Fig\\.") + #")\s*"# + digits + #"\s*(?:[.:|]|$)"#)
    }
    /// A mention such as « Figure 9a » opens that figure, found by its caption anywhere in the article.
    private func showFigure(_ number: String) {
        guard let document = workspace.pdfDocument, let caption = Self.caption(of: number) else { return }
        let index = (0..<document.pageCount).first { index in
            guard let text = document.page(at: index)?.string else { return false }
            return caption.firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length)) != nil
        }
        guard let index else { return }
        Task {
            await load(index)
            let page = model.content(index, documentID: workspace.documentID, fingerprint: workspace.pdfFingerprint)
            if let block = page?.blocks.first(where: { $0.visual?.figure == number }), let visual = block.visual, let image = UIImage(data: visual.image) {
                show(visual, image: image, page: index)
            } else { workspace.show(PDFSpot(page: index)) }
        }
    }
}
