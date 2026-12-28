import SwiftUI
import PDFKit

/// A PDF: its pages, or its text at the size one likes. The highlighter, the
/// notes and the search are the same over both.
struct PDFReaderView: View {
    @Bindable var workspace: WorkspaceModel
    @State private var controls = PDFControls()
    @State private var finder = PDFFinder()
    @State private var dock = Dock.tools
    /// The words one opened the PDF for.
    @State private var sought = ""
    @State private var panel: Panel?
    /// A mark made on the Mac, that one looks at here.
    @State private var seen: SharedPDFMark?
    /// The mark one has just made: a note is one touch away, and so is taking it back.
    @State private var made: PDFMark?
    @AppStorage(AnnotationInk.key) private var ink = AnnotationInk.initial
    @AppStorage("atelier.inkStyle") private var style = PDFMark.Style.highlight
    @AppStorage("atelier.paper") private var paper = ReadingPaper.auto
    @Environment(\.scenePhase) private var scenePhase

    private enum Dock: Equatable { case tools, ink, find, look }
    private enum Panel: Identifiable {
        case notes, outline, article(LibraryArticle)
        var id: String { switch self { case .notes: "notes"; case .outline: "plan"; case .article(let article): article.key } }
    }

    private var reads: Bool { workspace.documentMode == .reading }
    private var article: LibraryArticle? { workspace.currentArticle }
    private var title: String { article.map { $0.short.isEmpty ? $0.title : $0.short } ?? workspace.pdfName }
    private var subtitle: String { "Page \(workspace.pdfPage + 1) sur \(workspace.pdfDocument?.pageCount ?? 0)" }
    private var active: Bool { workspace.surface == .document && scenePhase == .active }
    private var sharing: String { "\(workspace.sharedPDFAnnotationKey ?? "")|\(active)|\(workspace.gallery.connectionRevision)" }

    var body: some View {
        live
            .sheet(item: $panel) { panel in sheet(panel) }
            .task(id: made?.id) {
                guard made != nil else { return }
                do { try await Task.sleep(for: .seconds(6)) } catch { return }
                made = nil
            }
    }
    /// What keeps the screen true to the Mac.
    private var live: some View {
        shown
            .onAppear(perform: connect)
            .task { await workspace.refreshDocumentIfNeeded(); play(ExampleWorkspace.scene) }
            .task(id: sharing) { if active { await workspace.refreshSharedPDFAnnotations() } }
            .onChange(of: workspace.chat.completedResponse) { _, _ in Task { await workspace.refreshDocumentIfNeeded() } }
            .onChange(of: active) { _, active in if active { Task { await workspace.refreshDocumentIfNeeded() } } else { workspace.scheduleDocumentResume() } }
            .onChange(of: workspace.pdfPage) { _, _ in workspace.scheduleDocumentResume() }
            .onChange(of: workspace.documentMode) { _, _ in made = nil; seen = nil; workspace.pdfPassage = nil; workspace.scheduleDocumentResume() }
            .onChange(of: ink, initial: true) { _, ink in controls.ink = ink }
            .onChange(of: workspace.pdfSought, initial: true) { _, words in
                guard let words, !words.isEmpty else { return }
                sought = words; dock = .find; workspace.pdfSought = nil
            }
            .onDisappear { workspace.scheduleDocumentResume() }
    }
    private var shown: some View {
        stage
            .safeAreaInset(edge: .bottom, spacing: 0) { bottom }
            .background(ground)
            .modifier(PaperScheme(paper: paper))
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline).navigationSubtitle(subtitle)
            .toolbar { bar }
    }
    private var ground: Color { reads || paper != .auto ? paper.background : AtelierTheme.sidebar }
    @ViewBuilder private var stage: some View {
        if let document = workspace.pdfDocument {
            if reads {
                PDFReadingView(workspace: workspace, model: workspace.pdfReading, matches: finder.matches, match: finder.current,
                               highlight: { mark($0, ink: ink) }, mac: { seen = $0 }, tapped: rest)
                    .id(ObjectIdentifier(document))
            } else {
                GeometryReader { room in
                    NativePDFView(workspace: workspace, controls: controls, bottom: room.safeAreaInsets.bottom, shadows: paper == .auto)
                        .modifier(PaperTint(paper: paper))
                        .ignoresSafeArea(edges: .bottom)
                }
            }
        }
    }

    // MARK: The bar

    @ToolbarContentBuilder private var bar: some ToolbarContent {
        if let article {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Fiche de l’article", systemImage: "info.circle") { panel = .article(article) }.accessibilityIdentifier("article.info")
            }
        }
        if article == nil, let item = workspace.viewedArtifact {
            ToolbarItem(placement: .topBarTrailing) {
                DocumentMenu(workspace: workspace, item: item) {
                    if !outline.isEmpty { Button("Plan", systemImage: "list.bullet.indent") { panel = .outline } }
                }
            }
        }
    }
    private var outline: [PDFHeading] { workspace.pdfDocument.map(PDFHeading.all(in:)) ?? [] }

    // MARK: The dock

    private var bottom: some View {
        VStack(spacing: 8) {
            if let draft = workspace.annotationDraft {
                PDFAnnotationEditor(workspace: workspace, passage: draft.passage) { workspace.annotationDraft = nil; controls.clear() }.id(draft.id)
            } else if let seen {
                MacMarkPanel(mark: seen, cite: { self.seen = nil; workspace.citePDF(workspace.passage(for: seen), note: seen.displayNote) }) { self.seen = nil }
            } else {
                if let problem = workspace.documentError { DockNotice(text: problem) { workspace.documentError = nil } }
                hand
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .frame(maxWidth: .infinity)
    }
    @ViewBuilder private var hand: some View {
        if !reads, let passage = workspace.pdfPassage {
            PassagePalette(mark: { mark(passage, ink: $0) }, note: { workspace.annotationDraft = AnnotationDraft(passage: passage) },
                           cite: { controls.clear(); workspace.citePDF(passage, note: "") })
        } else {
            switch dock {
            case .tools:
                if !reads, controls.left != nil { ReturnButton { controls.goBack() } }
                line
                tools
            case .ink: InkBar(ink: $ink, style: $style) { dock = .tools }
            case .find:
                DocumentFindBar(prompt: "Chercher dans le PDF", sought: sought, found: finder.found, find: find, step: { finder.step($0); showMatch() }) { sought = ""; dock = .tools }
            case .look:
                PaperPanel(sized: reads, close: rest) { SegmentBar(items: [(.pdf, "Page du PDF"), (.reading, "Texte")], selection: $workspace.documentMode) }
            }
        }
    }
    /// The note of the page one reads, or the one that could go with the mark just made.
    @ViewBuilder private var line: some View {
        if let made, workspace.documentPDFMarks.contains(where: { $0.id == made.id }) {
            NoteLine(ink: made.color, text: "Ajouter une note", faint: true, symbol: "arrow.uturn.backward", label: "Annuler le surlignage",
                     open: { edit(made) }) { undo(made) }
        } else if let first = noted.first {
            NoteLine(ink: first.ink, text: first.note, symbol: "pencil", label: "Modifier la note",
                     open: { if noted.count > 1 { panel = .notes } else { first.change() } }, act: first.change)
        }
    }
    private struct Noted { let ink: AnnotationInk; let note: String; let change: () -> Void }
    private var noted: [Noted] {
        let page = workspace.pdfPage
        return workspace.documentPDFMarks.filter { $0.page == page && !$0.note.isEmpty }.map { mark in Noted(ink: mark.color, note: mark.note) { edit(mark) } }
            + workspace.documentSharedPDFMarks.filter { $0.page == page + 1 && !$0.displayNote.isEmpty }.map { mark in Noted(ink: mark.ink, note: mark.displayNote) { seen = mark } }
    }
    private var tools: some View {
        HStack(spacing: 0) {
            if !reads {
                Button { controls.pen.toggle() } label: {
                    Image(systemName: "highlighter").font(.system(size: 18)).foregroundStyle(AtelierTheme.text)
                        .frame(width: 40, height: 40).background { if controls.pen { Circle().fill(AtelierTheme.fill) } }
                        .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityLabel("Surligneur").accessibilityAddTraits(controls.pen ? .isSelected : [])
                .accessibilityHint("Glisse un doigt le long d’une ligne pour la surligner").accessibilityIdentifier("pdf.pen")
                Button { dock = .ink } label: {
                    InkDot(ink: ink, style: style).frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityLabel("Couleur").accessibilityValue(ink.title)
            }
            DockButton(label: "Notes", symbol: "note.text", width: nil) { panel = .notes }.accessibilityIdentifier("pdfAnnotations")
            DockButton(label: "Chercher", symbol: "magnifyingglass", width: nil) { dock = .find }
            DockButton(label: "Page ou texte, taille et papier", symbol: "textformat.size", width: nil) { dock = .look }.accessibilityIdentifier("pdf.look")
            DockButton(label: "Joindre à un chat", symbol: "plus.bubble", width: nil) { workspace.offered = article?.attachment ?? workspace.viewedArtifact }
        }
        .padding(.horizontal, 6).frame(height: 52).frame(maxWidth: 480)
        .atelierGlass(in: Capsule())
    }

    // MARK: The sheets

    @ViewBuilder private func sheet(_ panel: Panel) -> some View {
        switch panel {
        case .notes: PDFAnnotationsList(workspace: workspace)
        case .outline: PDFOutlineSheet(headings: outline, page: workspace.pdfPage, go: go)
        case .article(let article):
            ArticleSheet(workspace: workspace, article: article, headings: outline, go: go) { self.panel = .notes }
        }
    }
    private func go(to heading: PDFHeading) {
        guard let destination = heading.destination else { return }
        if reads || controls.view == nil { workspace.showPDFPage(heading.page) } else { controls.go(to: destination) }
    }

    // MARK: Marking

    private func connect() {
        controls.drew = { passage in mark(passage, ink: ink, style: style) }
        controls.touched = open
        controls.tapped = rest
    }
    /// The panel in hand leaves when one goes back to the page.
    private func rest() { if dock == .look || dock == .ink { dock = .tools }; made = nil }
    private func mark(_ passage: DocumentPassage, ink: AnnotationInk, style: PDFMark.Style = .highlight) {
        let id = UUID()
        do {
            try workspace.savePDFMark(passage: passage, id: id, style: style, note: "", ink: ink)
            self.ink = ink; made = workspace.documentPDFMarks.first { $0.id == id }
            AtelierTheme.confirmation()
        } catch { workspace.documentError = error.localizedDescription }
        controls.clear()
    }
    private func undo(_ mark: PDFMark) {
        made = nil
        do { try workspace.removePDFMark(mark) } catch { workspace.documentError = error.localizedDescription }
    }
    private func edit(_ mark: PDFMark) { made = nil; workspace.annotationDraft = AnnotationDraft(passage: workspace.passage(for: mark)) }
    /// A mark says in its own name who made it.
    private func open(_ name: String) {
        if name.hasPrefix(PDFMark.sign), let mark = workspace.documentPDFMarks.first(where: { name == PDFMark.sign + $0.id.uuidString }) { edit(mark) }
        else if let mark = workspace.documentSharedPDFMarks.first(where: { name == SharedPDFMark.sign + $0.id }) { seen = mark }
    }

    // MARK: Searching

    private func find(_ words: String) { finder.find(words, in: workspace.pdfDocument, from: workspace.pdfPage) { showMatch() } }
    private func showMatch() { controls.show(finder.matches.map(\.selection), at: finder.matches.isEmpty ? nil : finder.index) }

    /// The scenes of the example, for the captures.
    private func play(_ scene: String?) {
        #if targetEnvironment(simulator)
        guard let scene, scene.hasPrefix("pdf") else { return }
        switch scene {
        case "pdf-pen": controls.pen = true
        case "pdf-ink": dock = .ink
        case "pdf-look": dock = .look
        case "pdf-text": workspace.documentMode = .reading; dock = .look
        case "pdf-find": dock = .find; find("albedo")
        case "pdf-notes": panel = .notes
        case "pdf-article": if let article { panel = .article(article) }
        case "pdf-note": if let mark = workspace.documentPDFMarks.first(where: { !$0.note.isEmpty }) { edit(mark) }
        case "pdf-select":
            Task {
                try? await Task.sleep(for: .milliseconds(900))
                guard let view = controls.view, let page = workspace.pdfDocument?.page(at: 0), let text = page.string else { return }
                view.currentSelection = page.selection(for: (text as NSString).range(of: "Discharge peaked in the afternoon"))
            }
        default: break
        }
        #endif
    }
}

// MARK: The paper

/// The same three papers as on the Mac. The night one keeps the colours of a mark.
private struct PaperTint: ViewModifier {
    let paper: ReadingPaper
    func body(content: Content) -> some View {
        content
            .colorMultiply(paper == .cream ? Color(red: 0xf7 / 255, green: 0xf1 / 255, blue: 0xe3 / 255) : .white)
            .modifier(Night(on: paper == .night))
    }
    private struct Night: ViewModifier {
        let on: Bool
        func body(content: Content) -> some View {
            if on { content.colorInvert().hueRotation(.degrees(180)).contrast(0.72) } else { content }
        }
    }
}

// MARK: The pieces of the dock

/// A passage is chosen: its colour, its note, or the chat.
private struct PassagePalette: View {
    let mark: (AnnotationInk) -> Void
    let note: () -> Void
    let cite: () -> Void
    private let inks: [AnnotationInk] = [.amber, .blue, .red, .green]
    var body: some View {
        HStack(spacing: 0) {
            ForEach(inks, id: \.self) { ink in
                Button { mark(ink) } label: { Circle().fill(ink.color).frame(width: 26, height: 26).frame(width: 44, height: 44).contentShape(Rectangle()) }
                    .accessibilityLabel("Surligner en \(ink.title.lowercased())")
            }
            Rectangle().fill(AtelierTheme.separator).frame(width: 1, height: 24).padding(.horizontal, 6)
            Button(action: note) { Text("Note").padding(.horizontal, 12).frame(height: 44).contentShape(Rectangle()) }.accessibilityIdentifier("annotateSelection")
            Button(action: cite) { Text("Citer").padding(.horizontal, 12).frame(height: 44).contentShape(Rectangle()) }.accessibilityLabel("Citer dans un chat")
        }
        .buttonStyle(.plain).font(.callout).foregroundStyle(AtelierTheme.text)
        .padding(.horizontal, 8).frame(height: 52).atelierGlass(in: Capsule())
    }
}
private struct InkDot: View {
    let ink: AnnotationInk
    let style: PDFMark.Style
    var body: some View {
        if style == .highlight { Circle().fill(ink.color).frame(width: 22, height: 22) }
        else { Image(systemName: "underline").font(.system(size: 18, weight: .medium)).foregroundStyle(ink.tint) }
    }
}
/// The colours of the highlighter, and the line under the words.
private struct InkBar: View {
    @Binding var ink: AnnotationInk
    @Binding var style: PDFMark.Style
    let close: () -> Void
    var body: some View {
        HStack(spacing: 0) {
            ForEach(AnnotationInk.allCases, id: \.self) { value in
                Button { ink = value; close() } label: {
                    Circle().fill(value.color).frame(width: 24, height: 24).padding(5)
                        .background { if value == ink { Circle().fill(AtelierTheme.fill) } }
                        .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(value.title).accessibilityAddTraits(value == ink ? .isSelected : [])
            }
            Rectangle().fill(AtelierTheme.separator).frame(width: 1, height: 24).padding(.horizontal, 6)
            Button { style = style == .underline ? .highlight : .underline } label: {
                Image(systemName: "underline").font(.system(size: 18)).foregroundStyle(AtelierTheme.text)
                    .frame(width: 36, height: 36).background { if style == .underline { Circle().fill(AtelierTheme.fill) } }
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Souligner").accessibilityAddTraits(style == .underline ? .isSelected : [])
        }
        .buttonStyle(.plain).padding(.horizontal, 6).frame(height: 52).frame(maxWidth: 480).atelierGlass(in: Capsule())
    }
}
/// A note, in one line of glass above the tools.
private struct NoteLine: View {
    let ink: AnnotationInk
    let text: String
    var faint = false
    let symbol: String
    let label: String
    let open: () -> Void
    let act: () -> Void
    var body: some View {
        HStack(spacing: 0) {
            Button(action: open) {
                HStack(spacing: 12) {
                    Circle().fill(ink.color).frame(width: 10, height: 10)
                    Text(text).font(.subheadline).foregroundStyle(faint ? AtelierTheme.secondaryText : AtelierTheme.text).lineLimit(2).multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.leading, 16).padding(.vertical, 10).frame(minHeight: 48).contentShape(Rectangle())
            }
            DockButton(label: label, symbol: symbol, action: act)
        }
        .buttonStyle(.plain).padding(.trailing, 4).frame(maxWidth: 480)
        .atelierGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    }
}
/// A mark of the Mac is changed on the Mac; here it is read and quoted.
private struct MacMarkPanel: View {
    let mark: SharedPDFMark
    let cite: () -> Void
    let close: () -> Void
    var body: some View {
        DockPanel {
            HStack(alignment: .top, spacing: 4) {
                if mark.text.isEmpty { Text(mark.displayNote).foregroundStyle(AtelierTheme.text).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 6) }
                else { AnnotationExcerpt(text: mark.text, ink: mark.ink, lines: 4) }
                DockButton(label: "Fermer", symbol: "xmark", action: close).padding(.top, -12).padding(.trailing, -8)
            }
            if !mark.text.isEmpty, !mark.displayNote.isEmpty {
                ScrollView { Text(mark.displayNote).foregroundStyle(AtelierTheme.text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
                    .frame(maxHeight: 180).fixedSize(horizontal: false, vertical: true).padding(.leading, 6)
            }
            HStack {
                Text("Du Mac, page \(mark.page)").font(.footnote).foregroundStyle(AtelierTheme.secondaryText).padding(.leading, 6)
                Spacer(minLength: 8)
                Button("Citer", action: cite).buttonStyle(.atelierSecondary).accessibilityLabel("Citer dans un chat")
            }
            .padding(.bottom, -4)
        }
    }
}

// MARK: The outline a PDF carries

struct PDFHeading: Identifiable {
    let id: Int
    let title: String
    let level: Int
    let page: Int
    let destination: PDFDestination?
    static func all(in document: PDFDocument) -> [PDFHeading] {
        var all: [PDFHeading] = []
        func visit(_ entry: PDFOutline, _ level: Int) {
            for place in 0..<entry.numberOfChildren {
                guard all.count < 400, let child = entry.child(at: place) else { continue }
                let destination = child.destination ?? (child.action as? PDFActionGoTo)?.destination
                let title = child.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if !title.isEmpty, let page = destination?.page { all.append(PDFHeading(id: all.count, title: title, level: level, page: document.index(for: page), destination: destination)) }
                if level < 3 { visit(child, level + 1) }
            }
        }
        if let root = document.outlineRoot { visit(root, 0) }
        return all
    }
}
struct PDFOutlineSheet: View {
    let headings: [PDFHeading]
    let page: Int
    let go: (PDFHeading) -> Void
    var body: some View {
        OutlineSheet(headings: headings.map { .init(id: "\($0.id)", title: $0.title, level: $0.level) },
                     here: headings.last { $0.page <= page }.map { .init(id: "\($0.id)", title: $0.title, level: $0.level) }) { chosen in
            if let heading = headings.first(where: { "\($0.id)" == chosen.id }) { go(heading) }
        }
    }
}
