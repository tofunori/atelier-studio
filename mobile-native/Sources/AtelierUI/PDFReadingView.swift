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
}

struct PDFReadingView: View {
    let workspace: WorkspaceModel
    let model: PDFReadingModel
    /// The places of the words one looks for, and the one in hand.
    var matches: [PDFFinder.Match] = []
    var match: PDFFinder.Match? = nil
    let highlight: (DocumentPassage) -> Void
    let mac: (SharedPDFMark) -> Void
    let tapped: () -> Void
    @State private var position: Int?
    @State private var restored = false
    @State private var lost: Int?
    @State private var figure: Figure?
    @AppStorage("atelier.documentSize") private var size = 19.0
    @AppStorage("atelier.readingFont") private var readingFont = "serif"
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    private struct Figure: Identifiable { let id = UUID(); let name: String; let image: UIImage; let page: Int }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                ForEach(0..<(workspace.pdfDocument?.pageCount ?? 0), id: \.self) { index in
                    page(index).id(index)
                }
            }.scrollTargetLayout().padding(.horizontal, 24).padding(.vertical, 16)
        }
        .scrollPosition(id: $position, anchor: .top)
        .onAppear { if !restored { restored = true; position = workspace.pdfPage } }
        .onChange(of: position) { _, page in
            if let page, workspace.documentMode == .reading, workspace.surface == .document { workspace.pdfPage = page }
        }
        .onChange(of: workspace.documentID) { _, _ in position = workspace.pdfPage }
        .onChange(of: match?.page) { _, page in if let page { position = page } }
        .onTapGesture(perform: tapped)
        .accessibilityIdentifier("pdfReadingView")
        .alert("Passage à choisir dans le PDF", isPresented: Binding(get: { lost != nil }, set: { if !$0 { lost = nil } })) {
            Button("Voir le PDF") {
                if let index = lost { workspace.showPDFPage(index) }
                lost = nil
            }
            Button("Annuler", role: .cancel) { lost = nil }
        } message: { Text("La place exacte de ces mots n’est pas sûre dans le texte. Rien n’a été annoté.") }
        .sheet(item: $figure) { figure in
            FigureCanvas(image: figure.image, name: figure.name)
                .safeAreaInset(edge: .top, spacing: 0) {
                    SheetBar(figure.name) {
                        RoundGlassButton("Voir dans le PDF", symbol: "doc.text") { self.figure = nil; workspace.showPDFPage(figure.page) }
                    }
                }
                .background(AtelierTheme.background)
                .presentationDetents([.medium, .large]).presentationCornerRadius(36)
        }
    }

    private func page(_ index: Int) -> some View {
        let documentID = workspace.documentID
        let fingerprint = workspace.pdfFingerprint
        let bytes = workspace.documentBytes
        let content = model.content(index, documentID: documentID, fingerprint: fingerprint)
        return VStack(alignment: .leading, spacing: 14) {
            if let page = content {
                if page.blocks.isEmpty && !page.continued {
                    Text("Cette page est une image : son texte ne se lit que dans le PDF.").foregroundStyle(AtelierTheme.secondaryText)
                } else {
                    ForEach(page.blocks) { block in
                        if let visual = block.visual, let image = UIImage(data: visual.image) {
                            Button { figure = Figure(name: visual.figure.map { "Figure \($0)" } ?? "Dans le PDF", image: image, page: index) } label: {
                                Image(uiImage: image).resizable().scaledToFit().contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).accessibilityLabel(visual.label).accessibilityIdentifier("pdfReadingVisual.\(index).\(block.id)")
                        } else {
                            PDFReadingSelectableText(text: block.text, font: font(for: block),
                                highlights: highlights(in: block), levels: block.levels,
                                pageBreaks: block.pageBreaks.map { (offset: $0.offset, label: "p. \($0.page + 1)") },
                                onHighlight: { use($0, block: block, page: index, documentID: documentID, fingerprint: fingerprint, then: highlight) },
                                onAnnotate: { use($0, block: block, page: index, documentID: documentID, fingerprint: fingerprint) { workspace.annotationDraft = AnnotationDraft(passage: $0) } },
                                onQuote: { use($0, block: block, page: index, documentID: documentID, fingerprint: fingerprint) { workspace.citePDF($0, note: "") } },
                                onOpenMark: open, onFigure: showFigure, onTap: tapped)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .accessibilityIdentifier("pdfReadingText.\(index).\(block.id)")
                        }
                    }
                }
                if !page.margins.isEmpty {
                    DisclosureGroup("En-tête et pied de page") {
                        ForEach(page.margins) { block in Text(verbatim: block.text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
                    }.font(.footnote).foregroundStyle(AtelierTheme.secondaryText).tint(AtelierTheme.secondaryText)
                }
            } else if let error = model.failure(index, documentID: documentID, fingerprint: fingerprint) {
                NoticeLine(text: error, action: ("Réessayer", { Task { await model.load(page: index, documentID: documentID, bytes: bytes, fingerprint: fingerprint) } }))
            } else {
                WorkRing(side: 22).frame(maxWidth: .infinity, minHeight: 320).accessibilityLabel("Le texte arrive")
            }
        }
        // The page number sits in the margin; a page whose first paragraph began earlier shows it inside that paragraph.
        .overlay(alignment: .topTrailing) {
            if content?.continued != true {
                Text("p. \(index + 1)").font(.system(size: 10, weight: .medium)).monospacedDigit().foregroundStyle(AtelierTheme.secondaryText)
                    .fixedSize().rotationEffect(.degrees(-90)).frame(width: 12, height: 30).offset(x: 18, y: 2)
                    .accessibilityLabel("Page \(index + 1)")
            }
        }
        .task(id: "\(documentID):\(fingerprint):\(index)") {
            await model.load(page: index, documentID: documentID, bytes: bytes, fingerprint: fingerprint)
        }
    }

    private func font(for block: PDFReadingBlock) -> UIFont {
        let side = size * scale * (block.heading ? 1.12 : 1)
        let base = UIFont.systemFont(ofSize: side, weight: block.heading ? .semibold : .regular)
        return readingFont == "system" ? base : UIFont(descriptor: base.fontDescriptor.withDesign(.serif) ?? base.fontDescriptor, size: side)
    }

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
        // A note sign once, at the end of the passage, even when the mark spans several pieces.
        var noted = Set<String>()
        for index in result.indices.reversed() where result[index].hasNote {
            if !noted.insert(result[index].markID ?? "").inserted { result[index].hasNote = false }
        }
        return result
    }

    private func open(_ id: String) {
        if id.hasPrefix("mac:") {
            if let mark = workspace.documentSharedPDFMarks.first(where: { "mac:" + $0.id == id }) { mac(mark) }
        } else if let mark = workspace.documentPDFMarks.first(where: { $0.id.uuidString == id }) {
            workspace.annotationDraft = AnnotationDraft(passage: workspace.passage(for: mark))
        }
    }

    /// A mention such as « Figure 9a » opens that figure, found by its caption anywhere in the article.
    private func showFigure(_ number: String) {
        guard let document = workspace.pdfDocument else { return }
        let caption = try? NSRegularExpression(pattern: #"(?m)^\s*(?:Figure|Fig\.)\s*"# + NSRegularExpression.escapedPattern(for: number) + #"\s*[.:]"#)
        guard let index = (0..<document.pageCount).first(where: { index in
            guard let text = document.page(at: index)?.string else { return false }
            return caption?.firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length)) != nil
        }) else { return }
        let documentID = workspace.documentID, fingerprint = workspace.pdfFingerprint, bytes = workspace.documentBytes
        Task {
            await model.load(page: index, documentID: documentID, bytes: bytes, fingerprint: fingerprint)
            if let visual = model.content(index, documentID: documentID, fingerprint: fingerprint)?.blocks.compactMap(\.visual).first(where: { $0.figure == number }),
               let image = UIImage(data: visual.image) {
                figure = Figure(name: "Figure \(number)", image: image, page: index)
            } else { position = index }
        }
    }
}
