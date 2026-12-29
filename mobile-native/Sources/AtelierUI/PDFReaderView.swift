import SwiftUI
import PDFKit

/// A PDF: its pages, or its text at the size one likes. The highlighter, the
/// notes and the search are the same over both.
struct PDFReaderView: View {
    @Bindable var workspace: WorkspaceModel
    @State private var controls = PDFControls()
    @State private var finder = PDFFinder()
    /// The words one holds in the text, and the bars that step aside.
    @State private var hand = ReadingHand()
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
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.accessibilityVoiceOverEnabled) private var speaks
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private enum Dock: Equatable { case tools, ink, find, look }
    private enum Panel: Identifiable {
        case notes, outline, article(LibraryArticle)
        var id: String { switch self { case .notes: "notes"; case .outline: "plan"; case .article(let article): article.key } }
    }

    private var reads: Bool { workspace.documentMode == .reading }
    /// On a phone, nothing stays over the text while one reads on.
    private var calm: Bool {
        reads && hand.calm && !hand.holds && dock == .tools && !speaks && sizeClass == .compact
            && made == nil && seen == nil && workspace.annotationDraft == nil && workspace.documentError == nil
    }
    private var article: LibraryArticle? { workspace.currentArticle }
    private var title: String { article.map { $0.short.isEmpty ? $0.title : $0.short } ?? workspace.pdfName }
    private var subtitle: String { "Page \(workspace.pdfPage + 1) sur \(workspace.pdfDocument?.pageCount ?? 0)" }
    private var active: Bool { workspace.shows(.document) && scenePhase == .active }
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
            .onChange(of: workspace.documentMode) { _, _ in
                made = nil; seen = nil; workspace.pdfPassage = nil; hand.clear(); hand.wake()
                if dock != .find { dock = .tools }
                workspace.scheduleDocumentResume()
            }
            .onChange(of: ink, initial: true) { _, ink in controls.ink = ink }
            .onChange(of: workspace.pdfSought, initial: true) { _, words in
                guard let words, !words.isEmpty else { return }
                sought = words; dock = .find; workspace.pdfSought = nil
            }
            .onDisappear { workspace.scheduleDocumentResume() }
    }
    private var shown: some View {
        stage
            .safeAreaInset(edge: .bottom, spacing: 0) {
                bottom.atelierFoot(on: ground).opacity(calm ? 0 : 1).offset(y: calm ? 90 : 0).allowsHitTesting(!calm).accessibilityHidden(calm)
            }
            .background(ground)
            .modifier(PaperScheme(paper: paper))
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline).navigationSubtitle(subtitle)
            .toolbar { bar }
            .toolbarVisibility(calm ? .hidden : .visible, for: .navigationBar)
            .animation(reduceMotion ? nil : .smooth(duration: 0.2), value: calm)
    }
    private var ground: Color { reads || paper != .auto ? paper.background : AtelierTheme.sidebar }
    @ViewBuilder private var stage: some View {
        if let document = workspace.pdfDocument {
            if reads {
                PDFReadingView(workspace: workspace, model: workspace.pdfReading, hand: hand, matches: finder.matches, match: finder.current,
                               paper: paper, highlight: { mark($0, ink: $1) }, mac: { seen = $0 }, tapped: touched)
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
        ToolbarItemGroup(placement: .topBarTrailing) {
            // A chart or a scan has no text to set again: the page is all there is.
            if article != nil || workspace.pdfReadable {
                Button(action: turn) {
                    Image(systemName: "book").frame(width: 38, height: 36).background { if reads { Capsule().fill(AtelierTheme.fill) } }
                }
                .disabled(!workspace.pdfReadable)
                .accessibilityLabel("Mode lecture").accessibilityAddTraits(reads ? .isSelected : []).accessibilityIdentifier("pdf.reading")
            }
            if let article {
                Button("Fiche de l’article", systemImage: "info.circle") { panel = .article(article) }.accessibilityIdentifier("article.info")
            } else if let item = workspace.viewedArtifact {
                DocumentMenu(workspace: workspace, item: item) {
                    if !reads, !outline.isEmpty { Button("Plan", systemImage: "list.bullet.indent") { panel = .outline } }
                }
            }
        }
    }
    /// From the page to the text and back, at the line one reads.
    private func turn() {
        if reads { workspace.documentMode = .pdf; return }
        if let spot = controls.spot { workspace.pdfSpot = spot; workspace.pdfPage = spot.page }
        workspace.documentMode = .reading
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
                current
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .frame(maxWidth: .infinity)
    }
    /// What the finger needs now: the palette of a passage, a tool, or the tools.
    @ViewBuilder private var current: some View {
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
                if reads { ReadingPanel(close: rest) } else {
                    PaperPanel(sized: false, close: rest) {
                        Text("Papier").font(.body.weight(.semibold)).foregroundStyle(AtelierTheme.text).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 4)
                    }
                }
            }
        }
    }
    /// The note of the page one reads, or the one that could go with the mark just made.
    @ViewBuilder private var line: some View {
        if let made, workspace.documentPDFMarks.contains(where: { $0.id == made.id }) {
            NoteLine(ink: made.color, text: "Ajouter une note", faint: true, symbol: "arrow.uturn.backward", label: "Annuler le surlignage",
                     open: { edit(made) }) { undo(made) }
        } else if !reads, let first = noted.first {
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
            if reads {
                DockButton(label: "Plan", symbol: "list.bullet.indent", width: nil) { panel = .outline }.accessibilityIdentifier("pdf.outline")
            } else {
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
            DockButton(label: "Surlignés et notes", symbol: "note.text", width: nil) { panel = .notes }.accessibilityIdentifier("pdfAnnotations")
            DockButton(label: "Chercher", symbol: "magnifyingglass", width: nil) { dock = .find }
            DockButton(label: reads ? "Police, taille et papier" : "Papier", symbol: "textformat.size", width: nil) { dock = .look }.accessibilityIdentifier("pdf.look")
            DockButton(label: "Joindre à un chat", symbol: "plus.bubble", width: nil) { workspace.offered = article?.attachment ?? workspace.viewedArtifact }
        }
        .padding(.horizontal, 6).frame(height: 52).frame(maxWidth: 480)
        .atelierGlass(in: Capsule())
    }

    // MARK: The sheets

    @ViewBuilder private func sheet(_ panel: Panel) -> some View {
        switch panel {
        case .notes: PDFAnnotationsList(workspace: workspace)
        case .outline: PDFPlan(workspace: workspace, spot: reads ? workspace.pdfSpot : controls.spot, go: go)
        case .article(let article):
            ArticleSheet(workspace: workspace, article: article, headings: outline, go: go) { self.panel = .notes }
        }
    }
    private func go(to heading: PDFHeading) {
        guard let destination = heading.destination else { return }
        guard reads || controls.view == nil else { controls.go(to: destination); return }
        workspace.show(heading.spot)
    }

    // MARK: Marking

    private func connect() {
        controls.drew = { passage in mark(passage, ink: ink, style: style) }
        controls.touched = open
        controls.tapped = rest
    }
    /// The panel in hand leaves when one goes back to the page.
    private func rest() { if dock == .look || dock == .ink { dock = .tools }; made = nil }
    /// A touch on the text lets go of what one holds; with free hands, it calls the bars or sends them away.
    private func touched() {
        if hand.holds { hand.clear(); return }
        if dock != .tools || made != nil { rest(); return }
        if hand.calm { hand.wake() } else { hand.stepAside() }
    }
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
        paper = scene == "pdf-text-look" ? .cream : .auto
        if scene.hasPrefix("pdf-text") { return playText(scene) }
        switch scene {
        case "pdf-pen": controls.pen = true
        case "pdf-ink": dock = .ink
        case "pdf-look": dock = .look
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
    #if targetEnvironment(simulator)
    private func playText(_ scene: String) {
        workspace.documentMode = .reading
        let words = switch scene {
        case "pdf-text-figure": "Two summers carry most of the trend"
        case "pdf-text-table": "Table 1 gives the summer means"
        case "pdf-text-note", "pdf-text-look": "The energy available for melt"
        case "pdf-text-select": "Earlier work described this process"
        case "pdf-text-real-code": "head(kidney, n = 3)"
        case "pdf-text-real-note": "This class of priors"
        case "pdf-text-real-list": "Andersen EB (1977)"
        case "pdf-text-real-table": "lmer(angle"
        default: ""
        }
        if !words.isEmpty, let place = ExampleWorkspace.place(of: words, in: workspace) { workspace.show(place) }
        if scene == "pdf-text-plan" { panel = .outline }
        Task {
            // The text comes first: a panel opened while the page turns would close at once.
            try? await Task.sleep(for: .milliseconds(1200))
            if scene == "pdf-text-look" { dock = .look }
            if scene == "pdf-text-select" { await ReadingHand.choose("A station says how the surface changes at one point") }
        }
    }
    #endif
}

// MARK: The paper

/// The same three papers as on the Mac. The night one keeps the colours of a mark.
private struct PaperTint: ViewModifier {
    let paper: ReadingPaper
    @Environment(\.colorScheme) private var scheme
    private var light: Color {
        switch paper {
        case .cream: Color(red: 0xf7 / 255, green: 0xf1 / 255, blue: 0xe3 / 255)
        // White is too strong beside the dark bars.
        case .auto where scheme == .dark: Color(red: 0xef / 255, green: 0xed / 255, blue: 0xe6 / 255)
        case .auto, .night: .white
        }
    }
    func body(content: Content) -> some View {
        content
            .colorMultiply(light)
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
    /// A plan often says the page and no more: the name of the section finds the rest.
    var spot: PDFSpot {
        let far = kPDFDestinationUnspecifiedValue
        guard let point = destination?.point, point.y != far else { return PDFSpot(page: page, words: title) }
        return PDFSpot(page: page, point: CGPoint(x: point.x == far ? 0 : point.x, y: point.y), words: title)
    }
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
    /// The section one reads.
    let here: PDFHeading?
    let go: (PDFHeading) -> Void
    var body: some View {
        OutlineSheet(headings: headings.map { .init(id: "\($0.id)", title: $0.title, level: $0.level) },
                     here: here.map { .init(id: "\($0.id)", title: $0.title, level: $0.level) }) { chosen in
            if let heading = headings.first(where: { "\($0.id)" == chosen.id }) { go(heading) }
        }
    }
}

/// The plan of an article: the one its PDF carries, or the sections its pages name.
struct PDFPlan: View {
    let workspace: WorkspaceModel
    /// Where one is on the page.
    let spot: PDFSpot?
    let go: (PDFHeading) -> Void
    @State private var carried: [PDFHeading] = []
    @State private var read = false
    private var model: PDFReadingModel { workspace.pdfReading }
    var body: some View {
        let headings = carried.isEmpty ? model.headings(in: workspace.pdfDocument) : carried
        Group {
            if headings.isEmpty {
                VStack(spacing: 0) {
                    SheetBar("Plan") { EmptyView() }
                    if read { EmptyNote(title: "Aucune section trouvée").padding(.top, 24); Spacer(minLength: 0) } else { WorkRing(side: 22).frame(maxWidth: .infinity, maxHeight: .infinity) }
                }
                .background(AtelierTheme.background)
                .presentationDetents([.medium, .large]).presentationCornerRadius(36).presentationBackground(AtelierTheme.background)
            } else { PDFOutlineSheet(headings: headings, here: model.section(at: spot ?? PDFSpot(page: workspace.pdfPage), in: headings), go: go) }
        }
        .task {
            guard let document = workspace.pdfDocument else { return }
            carried = PDFHeading.all(in: document)
            // The text of the page says which of its sections one is in.
            for index in carried.isEmpty ? 0..<document.pageCount : workspace.pdfPage..<workspace.pdfPage + 1 {
                await model.load(page: index, documentID: workspace.documentID, bytes: workspace.documentBytes, fingerprint: workspace.pdfFingerprint)
                if Task.isCancelled { return }
            }
            read = true
        }
    }
}
