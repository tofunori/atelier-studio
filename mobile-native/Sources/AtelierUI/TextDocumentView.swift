import SwiftUI
import WebKit

/// What a text file is on a phone: a page to read before a source to write.
enum TextKind: Equatable {
    case latex, markdown, table, notebook, page, code
    init(_ name: String) {
        switch (name as NSString).pathExtension.lowercased() {
        case "tex": self = .latex
        case "md", "markdown": self = .markdown
        case "csv", "tsv": self = .table
        case "ipynb": self = .notebook
        case "html", "htm": self = .page
        default: self = .code
        }
    }
    var format: DocumentPage.Format {
        switch self { case .latex: .latex; case .markdown: .markdown; case .table: .table; case .notebook: .notebook; case .page, .code: .code }
    }
    /// A table or a notebook changes as a whole: no line of it is worth an answer.
    var reviews: Bool { self != .table && self != .notebook }
    /// What brings its drawn form back, for the kinds without a switch at the bottom.
    var drawn: String? { switch self { case .table: "Voir le tableau"; case .notebook: "Voir le cahier"; case .page: "Voir la page"; default: nil } }
    /// The signs a phone keyboard hides, above it.
    var signs: [(sign: String, closing: String)] {
        switch self {
        case .latex: [("\\", ""), ("{", "}"), ("$", "$"), ("_", ""), ("^", ""), ("&", "")]
        case .markdown: [("#", ""), ("*", "*"), ("`", "`"), ("[", "]"), ("- ", ""), ("$", "$")]
        case .table: [(",", ""), (";", ""), ("\"", "\"")]
        case .notebook: []
        case .page: [("<", ">"), ("/", ""), ("\"", "\""), ("=", ""), ("{", "}"), (";", "")]
        case .code: [("(", ")"), ("[", "]"), ("{", "}"), ("\"", "\""), ("=", ""), (":", ""), ("_", "")]
        }
    }
}

/// A web page of the project, as a browser shows it. It keeps nothing, and its
/// links open outside.
struct WebFilePage: UIViewRepresentable {
    let html: String
    let open: (URL) -> Void
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.allowsInlineMediaPlayback = true
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.open = open
        guard context.coordinator.shown != html else { return }
        context.coordinator.shown = html
        view.loadHTMLString(html, baseURL: nil)
    }
    @MainActor final class Coordinator: NSObject, WKNavigationDelegate {
        var open: (URL) -> Void = { _ in }
        var shown: String?
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url, action.targetFrame?.isMainFrame != false, url.scheme?.lowercased() != "about" else { return .allow }
            if action.navigationType == .linkActivated, ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") { open(url) }
            return .cancel
        }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { if let shown { webView.loadHTMLString(shown, baseURL: nil) } }
    }
}

/// LaTeX, Markdown, a table, a notebook, a web page, a script: read, written, reviewed.
struct TextDocumentView: View {
    @Bindable var workspace: WorkspaceModel
    @State private var page = DocumentPage()
    @State private var source = SourceController()
    @State private var rephraser = Rephraser()
    @State private var dock = DocumentDock.tools
    /// The changes that wait for an answer, and the one in hand.
    @State private var chunks: [DocumentPage.Chunk] = []
    @State private var change: String?
    @State private var panel: Panel?
    @State private var done: Done?
    @State private var saved: Date?
    /// « OK » was touched: what the Mac could not take is offered again.
    @State private var keeps = false
    @State private var bibliography: String?
    @State private var request = ""
    @State private var fresh = false
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL

    private enum Panel: Identifiable {
        case outline, changes, versions, notes, row(TableRow), picture(ShownPicture), article(LibraryArticle), cited([LibraryArticle])
        var id: String {
            switch self {
            case .outline: "plan"; case .changes: "modifications"; case .versions: "versions"; case .notes: "notes"
            case .row(let row): "rangée-\(row.number)"; case .picture(let shown): shown.id.uuidString
            case .article(let article): article.key; case .cited(let articles): articles.map(\.key).joined(separator: "+")
            }
        }
    }
    private struct Done: Equatable { var text: String; var before: String? = nil; var decision = false }
    /// All that decides what the page draws.
    private struct Drawn: Equatable {
        let source: String; let reads: Bool; let reviews: Bool; let review: DocumentReviewSession?
        let writing: Bool; let changed: Bool; let bibliography: String?
    }

    private var kind: TextKind { TextKind(workspace.sourceName) }
    private var item: GalleryArtifact? { workspace.viewedArtifact }
    private var reviewing: Bool { dock == .review }
    private var writing: Bool { workspace.editingSource }
    private var showsPDF: Bool { workspace.documentMode == .pdf && kind == .latex }
    /// A script is read as a page only while its changes are reviewed.
    private var reads: Bool { !showsPage && (workspace.documentMode == .reading || (reviewing && !showsPDF)) }
    /// A web page shows itself. Its changes are reviewed in its source.
    private var showsPage: Bool { kind == .page && workspace.documentMode == .reading && !reviewing }
    private var drawn: Drawn {
        Drawn(source: workspace.source, reads: reads, reviews: reviewing, review: workspace.documentReview,
              writing: writing, changed: workspace.remoteDocumentChanged, bibliography: bibliography)
    }
    private var reviewKey: [String] {
        let update = workspace.currentDocumentUpdate
        return [workspace.documentID.uuidString, update?.previous ?? "", update?.current ?? "", workspace.documentDirty ? "écrit" : ""]
    }

    var body: some View {
        live
            .sheet(item: $panel) { panel in sheet(panel) }
            .task(id: done) {
                guard done != nil else { return }
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
                done = nil
            }
    }
    /// What keeps the screen true to the Mac.
    private var live: some View {
        shown
            .onAppear(perform: connect)
            .task { await refresh(); await references(); play(ExampleWorkspace.scene) }
            .task(id: reviewKey) { if kind.reviews { await workspace.prepareDocumentReview() } }
            .onChange(of: workspace.surface) { _, surface in if surface == .document { Task { await refresh() } } }
            .onChange(of: workspace.chat.completedResponse) { _, _ in Task { await refresh() } }
            .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await refresh() } } else { workspace.scheduleDocumentResume() } }
            .onChange(of: workspace.source) { _, _ in workspace.scheduleDocumentResume() }
            .onChange(of: workspace.documentMode) { _, _ in workspace.scheduleDocumentResume() }
            .onDisappear { workspace.scheduleDocumentResume() }
    }
    private var shown: some View {
        stage
            .navigationTitle(workspace.sourceName).navigationBarTitleDisplayMode(.inline).navigationSubtitle(subtitle)
            .navigationBarBackButtonHidden(reviewing)
            .toolbar { bar }
            .onChange(of: drawn, initial: true) { _, _ in draw() }
            .onChange(of: workspace.documentReadingNotes, initial: true) { _, _ in mark() }
            .onChange(of: change) { _, id in if reviewing { page.review(true, change: id) } }
            .onChange(of: rephraser.text) { _, text in if let passage = rephraser.passage, let text { page.propose(text, for: passage) } }
    }
    @ViewBuilder private var stage: some View {
        if showsPDF { LatexPages(workspace: workspace) { bottom } }
        else if showsPage { WebFilePage(html: workspace.source) { openURL($0) }.ignoresSafeArea(edges: .bottom).safeAreaInset(edge: .bottom, spacing: 0) { bottom } }
        else if reads { DocumentStage(page: page) { bottom } }
        else {
            GeometryReader { room in
                SyntaxSourceEditor(workspace: workspace, controller: source, bottom: room.safeAreaInsets.bottom).ignoresSafeArea(edges: .bottom)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) { bottom.atelierFoot() }
            .background(AtelierTheme.background)
        }
    }

    // MARK: The bar

    private var subtitle: String {
        if reviewing, let index = chunks.firstIndex(where: { $0.id == change }) { return "Modification \(index + 1) sur \(chunks.count)" }
        if workspace.savingDocument { return "Enregistrement…" }
        if workspace.documentDirty { return "Modifié" }
        if showsPDF, let made = workspace.latex.made {
            return (workspace.latex.state?.problems.isEmpty == false ? "Dernier PDF réussi, " : "PDF de ") + AtelierText.moment(made)
        }
        if let saved { return "Enregistré à \(AtelierText.clock(saved))" }
        if reads {
            if kind == .table, let rows = page.rows { return [AtelierText.count(rows, "ligne", "lignes"), page.columns.map { AtelierText.count($0, "colonne", "colonnes") }].compactMap { $0 }.joined(separator: ", ") }
            if kind == .notebook, let cells = page.cells { return [AtelierText.count(cells, "cellule", "cellules"), item?.modifiedAt.map { AtelierText.moment($0) }].compactMap { $0 }.joined(separator: ", ") }
            if let here = page.here { return here.title }
        }
        return workspace.project(named: item?.projectID) ?? ""
    }
    @ToolbarContentBuilder private var bar: some ToolbarContent {
        if reviewing {
            ToolbarItem(placement: .topBarLeading) { Button("Finir la relecture", systemImage: "chevron.left") { read() } }
            ToolbarItem(placement: .topBarTrailing) { Button("Toutes les modifications", systemImage: "list.bullet") { panel = .changes } }
        }
        if writing && !reviewing {
            ToolbarItem(placement: .topBarTrailing) { Button("OK") { finish() }.accessibilityLabel("Terminer et enregistrer").accessibilityIdentifier("document.done") }
        }
        if !writing && !reviewing && workspace.documentDirty && workspace.twoVersions == nil {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Enregistrer", systemImage: "checkmark") { Task { await save() } }.disabled(workspace.savingDocument).accessibilityIdentifier("document.save")
            }
        }
        if !writing, !reviewing, let item {
            ToolbarItem(placement: .topBarTrailing) { DocumentMenu(workspace: workspace, item: item) { choices } }
        }
    }
    @ViewBuilder private var choices: some View {
        if reads, page.outline.count > 1 { Button("Plan", systemImage: "list.bullet.indent") { panel = .outline } }
        if !showsPDF && !showsPage && !(kind == .table && reads) { Button("Chercher", systemImage: "magnifyingglass") { if reads { dock = .find } else { source.find() } } }
        if reads { Button("Taille du texte", systemImage: "textformat.size") { dock = .look } }
        if !workspace.documentReadingNotes.isEmpty { Button("Notes", systemImage: "text.bubble") { panel = .notes } }
        if let drawn = kind.drawn {
            let shown = workspace.documentMode == .reading
            Button(shown ? "Voir le texte" : drawn, systemImage: shown ? "chevron.left.forwardslash.chevron.right" : "doc.plaintext") {
                source.end(); workspace.documentMode = shown ? .source : .reading
            }
        }
        if workspace.documentReview?.canUndo == true, workspace.canReviewDocument {
            Button("Annuler la dernière décision", systemImage: "arrow.uturn.backward") { undo() }
        }
        if item?.fileID != nil { Button("Recharger depuis le Mac", systemImage: "arrow.clockwise") { Task { await workspace.reloadDocument() } } }
        if workspace.recoveredDrafts[workspace.documentID].map({ $0 != workspace.source }) == true {
            Button("Récupérer mon brouillon", systemImage: "clock.arrow.circlepath") { workspace.recoverDocumentDraft() }
        }
    }

    // MARK: The dock

    private var bottom: some View {
        VStack(spacing: 8) {
            if let draft = workspace.annotationDraft {
                ReadingAnnotationEditor(workspace: workspace, draft: draft) { workspace.annotationDraft = nil; page.clear() }.id(draft.id)
            } else {
                if let problem = workspace.documentError { DockNotice(text: problem) { workspace.documentError = nil } }
                else if let done { DockNotice(text: done.text, action: undoing(done)) { self.done = nil } }
                panelInHand
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .frame(maxWidth: .infinity)
    }
    @ViewBuilder private var panelInHand: some View {
        switch dock {
        case .tools: tools
        case .find: PageFindBar(page: page) { dock = .tools }
        case .look: PaperPanel { dock = .tools }
        case .review: if let chunk = chunks.first(where: { $0.id == change }) { review(chunk) }
        case .rephrase: RephrasePanel(rephraser: rephraser, ask: { rephraser.ask($0, name: workspace.sourceName, workspace: workspace) }, accept: accept, refuse: read, busy: workspace.savingDocument)
        case .comment: EmptyView()
        }
    }
    @ViewBuilder private var tools: some View {
        if reads, page.left != nil { ReturnButton { page.goBack() } }
        if !writing { waiting }
        if writing { SignBar(signs: kind.signs, source: source) }
        else {
            switch kind {
            case .latex, .markdown: if modes.count > 1 { SegmentBar(items: modes, selection: mode, floats: true).padding(.horizontal, 28).frame(maxWidth: 480) }
            case .table: if reads { PageFindBar(page: page, prompt: "Chercher dans le tableau", close: nil) }
            case .notebook: if reads { ask }
            case .page, .code: EmptyView()
            }
        }
    }
    /// The one thing that waits, the most pressing first.
    @ViewBuilder private var waiting: some View {
        if workspace.twoVersions != nil {
            DockLine(title: "Deux versions de ce fichier", detail: "Il a changé ici et sur le Mac.") { panel = .versions }.accessibilityIdentifier("document.versions")
        } else if !chunks.isEmpty {
            DockLine(title: AtelierText.count(chunks.count, "modification à relire", "modifications à relire")) { start(nil) }.accessibilityIdentifier("document.review")
        } else if kind == .latex, let problem = workspace.latex.problem {
            DockLine(title: problem.title(in: item), detail: problem.hint ?? problem.text, action: "Corriger", look: { look(at: problem) }) { fix(problem) }
                .accessibilityIdentifier("document.problem")
        }
    }
    private var modes: [(value: WorkspaceModel.DocumentMode, title: String)] {
        var modes: [(value: WorkspaceModel.DocumentMode, title: String)] = [(.reading, "Lecture"), (.source, "Source")]
        if kind == .latex, workspace.latex.state?.pdf != nil || workspace.latex.pdf != nil { modes.append((.pdf, "PDF")) }
        return modes
    }
    private var mode: Binding<WorkspaceModel.DocumentMode> {
        Binding { workspace.documentMode } set: { source.end(); done = nil; workspace.documentMode = $0 }
    }
    private var ask: some View {
        VStack(spacing: 4) {
            if !request.isEmpty { ChatDestination(workspace: workspace, item: item, fresh: $fresh) }
            DockWriter(prompt: "Demander un changement", text: $request, label: workspace.macSleeps ? "Mettre en attente" : "Envoyer", starts: false) {
                guard let item else { return }
                let text = request.trimmingCharacters(in: .whitespacesAndNewlines)
                request = ""; workspace.ask(text, about: item, fresh: fresh)
            }
        }
    }
    private func review(_ chunk: DocumentPage.Chunk) -> some View {
        ReviewPanel(several: chunks.count > 1, busy: workspace.savingDocument, move: move, discuss: { discuss(chunk) }, decide: { decide(chunk, accept: $0) }) {
            ReviewWords(title: chunk.nature, detail: workspace.sourceLines(chunk.start, chunk.start + chunk.after.utf16.count))
        }
    }
    private func undoing(_ done: Done) -> (title: String, run: () -> Void)? {
        if let before = done.before { return (title: "Annuler", run: { self.done = nil; workspace.selection = nil; workspace.source = before; Task { await save() } }) }
        if done.decision, workspace.documentReview?.canUndo == true { return (title: "Annuler", run: { undo() }) }
        return nil
    }

    // MARK: The sheets

    @ViewBuilder private func sheet(_ panel: Panel) -> some View {
        switch panel {
        case .outline: OutlineSheet(headings: page.outline, here: page.here) { page.go(to: $0) }
        case .changes: SourceChangesSheet(workspace: workspace, chunks: chunks, undo: workspace.documentReview?.canUndo == true ? { undo() } : nil, decide: decideAll) { start($0) }
        case .versions: VersionsSheet(workspace: workspace)
        case .notes:
            NotesSheet(entries: workspace.readingEntries { note in edit(note) }, failure: nil, retry: nil, citeAll: { workspace.addReadingNotesToChat() })
        case .row(let row): TableRowSheet(row: row) { workspace.quoteDocument(.init(text: row.text), name: workspace.sourceName, under: "ligne \(row.number)") }
        case .picture(let shown): PictureSheet(name: shown.name, image: shown.image)
        case .article(let article): ArticleSheet(workspace: workspace, article: article)
        case .cited(let articles):
            SheetFrame("Articles cités") {
                ForEach(articles) { article in Button { self.panel = .article(article) } label: { ArticleRow(article: article) }.buttonStyle(.atelierRow) }
            }
            .presentationDetents([.medium, .large])
        }
    }

    // MARK: Reading

    private func connect() {
        page.menu = { passage in
            var choices: [DocumentPage.Choice] = []
            if passage.start != nil, passage.end != nil {
                if kind == .latex || kind == .markdown { choices.append(.init(title: "Reformuler", symbol: "pencil.and.scribble", run: rephrase)) }
                choices.append(.init(title: "Annoter", symbol: "highlighter", run: annotate))
            }
            choices.append(.init(title: "Citer", symbol: "text.quote") { workspace.quoteDocument($0, name: workspace.sourceName, under: page.here?.title) })
            return choices
        }
        page.on = { event in
            switch event {
            case .change(let id): start(id)
            case .note(let id): if let note = workspace.documentReadingNotes.first(where: { $0.id == id }) { edit(note) }
            case .row(let number, let names, let cells): panel = .row(TableRow(number: number, names: names, cells: cells))
            case .image(let path, _): Task { await enlarge(path) }
            case .link(let url): openURL(url)
            case .file(let path): if let file = workspace.neighbour(path, of: item) { Task { await workspace.openFile(file) } }
            case .cite(let keys): cited(keys)
            case .tap: if dock == .look { dock = .tools }
            default: break
            }
        }
        page.picture = { [item] path, _ in await workspace.pagePicture(path, of: item) }
        page.offset = workspace.readingOffsets[workspace.documentID] ?? 0
        page.moved = { [id = workspace.documentID] in workspace.readingOffsets[id] = $0 }
    }
    private func draw() {
        let next = kind.reviews && !writing && workspace.canReviewDocument ? workspace.documentReview?.waitingChunks ?? [] : []
        if next != chunks { chunks = next }
        // Another version came, or a change went: the one in hand may be gone.
        if reviewing, !next.contains(where: { $0.id == change }) { if let first = next.first { change = first.id } else { read() } }
        guard reads else { return }
        page.content = .init(document: workspace.documentID, format: kind.format, text: workspace.source, name: workspace.sourceName, bibliography: bibliography, chunks: next)
        mark()
        if dock == .rephrase, let passage = rephraser.passage, text(of: passage) != rephraser.original { read() }
    }
    private func mark() {
        guard reads else { return }
        let text = workspace.source
        page.marks = workspace.documentReadingNotes.compactMap { note in
            note.resolvedRange(in: text).map { .init(id: note.id, range: $0, style: note.style, ink: note.color) }
        }
    }
    /// Back to the plain page and its tools.
    private func read() {
        if let passage = rephraser.passage { page.propose(nil, for: passage) }
        rephraser.close(); page.clear(); page.review(false)
        dock = .tools; change = nil
    }
    private func text(of passage: DocumentPage.Passage) -> String? {
        guard let start = passage.start, let end = passage.end, start < end else { return nil }
        let whole = workspace.source as NSString
        return end <= whole.length ? whole.substring(with: NSRange(location: start, length: end - start)) : nil
    }
    private func annotate(_ passage: DocumentPage.Passage) {
        guard let words = text(of: passage), let start = passage.start, let end = passage.end else { return }
        page.hold(passage)
        workspace.annotationDraft = AnnotationDraft(passage: DocumentPassage(documentID: workspace.documentID, fileName: workspace.sourceName, location: workspace.sourceLines(start, end),
                                                                            text: words, sourceRange: NSRange(location: start, length: end - start), selectedText: passage.text))
    }
    private func edit(_ note: ReadingNote) { panel = nil; workspace.annotationDraft = workspace.readingDraft(for: note) }
    /// The articles behind a citation, as the library has them.
    private func cited(_ keys: [String]) {
        let articles = keys.compactMap { key in bibliography.flatMap { workspace.library.article(citedAs: key, in: $0) } }
        if articles.isEmpty { done = Done(text: keys.count > 1 ? "Ces articles ne sont pas dans ta bibliothèque." : "Cet article n’est pas dans ta bibliothèque.") }
        else { panel = articles.count == 1 ? .article(articles[0]) : .cited(articles) }
    }
    private func enlarge(_ path: String?) async {
        guard let path, let data = await workspace.pagePicture(path, of: item), let image = UIImage(data: data) else { return }
        panel = .picture(ShownPicture(name: (path as NSString).lastPathComponent, image: image))
    }

    // MARK: Another wording

    private func rephrase(_ passage: DocumentPage.Passage) {
        guard let words = text(of: passage), let start = passage.start, let end = passage.end else { return }
        let whole = workspace.source as NSString
        rephraser.begin(passage, original: words, before: whole.substring(to: start), after: whole.substring(from: end))
        page.hold(passage); done = nil; dock = .rephrase
    }
    private func accept(_ words: String) {
        guard let passage = rephraser.passage, let start = passage.start, let end = passage.end, text(of: passage) == rephraser.original else { read(); return }
        let before = workspace.source
        read()
        workspace.selection = nil
        workspace.source = (before as NSString).replacingCharacters(in: NSRange(location: start, length: end - start), with: words)
        Task { if await save() { AtelierTheme.confirmation(); done = Done(text: "Passage reformulé.", before: before) } }
    }

    // MARK: Writing

    private func finish() {
        source.end()
        if workspace.documentDirty { Task { if await save(), kind == .latex { await compiled() } } }
    }
    /// Writes on the Mac. When the file changed there too, both versions stay
    /// and one says what to do.
    @discardableResult
    private func save() async -> Bool {
        keeps = true
        await workspace.saveDocument()
        guard workspace.documentDirty else { keeps = false; saved = .now; return true }
        await workspace.refreshDocumentIfNeeded()
        if workspace.twoVersions != nil { workspace.documentError = nil; keeps = false; panel = .versions }
        return false
    }
    private func refresh() async {
        if keeps, workspace.documentDirty, !writing, !workspace.macSleeps, workspace.twoVersions == nil { await save(); return }
        await workspace.refreshDocumentIfNeeded()
        await compiled()
    }
    private func compiled() async {
        guard kind == .latex, let item else { return }
        await workspace.latex.refresh(item, using: workspace.gallery)
        // Nothing left to show: the Mac has no PDF of this file any more.
        if workspace.documentMode == .pdf, workspace.latex.document == item.id, workspace.latex.state != nil, workspace.latex.state?.pdf == nil { workspace.documentMode = .reading }
    }
    /// The entries behind the citations, from this file or from the one it belongs to.
    private func references() async {
        guard kind == .latex, let item else { return }
        var path = LatexModel.bibliography(in: workspace.source)
        if path == nil, let root = workspace.latex.state?.root, root.fileId != item.fileID,
           let file = workspace.gallery.remoteItems.first(where: { $0.fileID == root.fileId }), let data = try? await workspace.gallery.contents(file) {
            path = String(data: data, encoding: .utf8).flatMap(LatexModel.bibliography(in:))
        }
        guard let path, let file = workspace.neighbour(path, of: item), let data = try? await workspace.gallery.contents(file) else { return }
        bibliography = String(data: data, encoding: .utf8)
    }
    private func look(at problem: LatexModel.Problem) {
        guard problem.concerns(item) else {
            guard let file = problem.file.flatMap({ named in workspace.gallery.remoteItems.first { $0.fileID == named.fileId } }) else { return }
            Task { await workspace.openFile(file); workspace.documentMode = .source }
            return
        }
        workspace.documentMode = .source
        if let line = problem.line, let range = SourceSyntax.line(line, of: workspace.source) { source.go(to: range) }
    }
    private func fix(_ problem: LatexModel.Problem) {
        guard let item else { return }
        let place = [problem.file.map(\.path) ?? item.name, problem.line.map { "ligne \($0)" }].compactMap { $0 }.joined(separator: ", ")
        workspace.latex.dismissed = problem
        workspace.ask("La compilation s’arrête : \(place). \(problem.text)\nCorrige cette erreur sans changer le texte, puis recompile.", about: item)
    }

    // MARK: Reviewing

    private func start(_ id: String?) {
        guard let id = id ?? chunks.first?.id, chunks.contains(where: { $0.id == id }) else { return }
        source.end(); done = nil; panel = nil; change = id
        if workspace.documentMode == .pdf { workspace.documentMode = .reading }
        dock = .review
        page.review(true, change: id)
    }
    private func move(_ by: Int) {
        guard let index = chunks.firstIndex(where: { $0.id == change }) else { return }
        change = chunks[(index + by + chunks.count) % chunks.count].id
    }
    private func decide(_ chunk: DocumentPage.Chunk, accept: Bool) {
        let index = chunks.firstIndex(of: chunk) ?? 0
        Task {
            guard await workspace.decideDocumentReview(chunkID: Int(chunk.id), accept: accept) else { return }
            AtelierTheme.confirmation()
            let left = workspace.documentReview?.waitingChunks ?? []
            guard reviewing else { return }
            if left.isEmpty { read(); done = Done(text: "Tout est relu.", decision: true) }
            else { chunks = left; change = left[min(index, left.count - 1)].id; page.review(true, change: change) }
        }
    }
    private func decideAll(_ accept: Bool) { Task { if await workspace.decideDocumentReview(chunkID: nil, accept: accept) { AtelierTheme.confirmation() } } }
    private func undo() {
        Task {
            guard await workspace.undoDocumentReview() else { return }
            done = nil
        }
    }
    private func discuss(_ chunk: DocumentPage.Chunk) {
        let words = (chunk.after.isEmpty ? chunk.before : chunk.after).trimmingCharacters(in: .newlines)
        workspace.quoteDocument(.init(text: words), name: workspace.sourceName, under: workspace.sourceLines(chunk.start, chunk.start + chunk.after.utf16.count))
    }

    /// The state a capture shows, in the simulator.
    private func play(_ scene: String) {
        #if targetEnvironment(simulator)
        switch scene {
        case "tex-review", "code-review": Task { await workspace.prepareDocumentReview(); try? await Task.sleep(for: .milliseconds(300)); start(nil) }
        case "tex-write": workspace.documentMode = .source; source.write(after: "La figure")
        case "tex-versions": panel = .versions
        case "tex-look": dock = .look
        case "tex-find": dock = .find
        case "tex-notes": panel = .notes
        case "table-row": panel = .row(TableRow(number: 4, names: ["glacier", "région", "albédo", "pente", "aire"], cells: ["Dent creuse", "Côte", "0.48", "-0.0040", "14.5"]))
        case "tex-note": if let note = workspace.documentReadingNotes.first { edit(note) }
        default: break
        }
        #endif
    }
}

extension DocumentPage.Chunk {
    /// What a change does, in two words.
    var nature: String {
        let blank = CharacterSet.whitespacesAndNewlines
        if before.trimmingCharacters(in: blank).isEmpty { return "Passage ajouté" }
        return after.trimmingCharacters(in: blank).isEmpty ? "Passage retiré" : "Passage réécrit"
    }
}
extension DocumentReviewSession {
    /// The changes that wait, with their place in the text as it stands.
    var waitingChunks: [DocumentPage.Chunk] {
        var place = 0, result: [DocumentPage.Chunk] = []
        for segment in segments {
            guard let id = segment.chunkID else { place += segment.text.utf16.count; continue }
            let text = segment.decision == .rejected ? segment.before : segment.after
            if segment.decision == .pending { result.append(.init(id: "\(id)", before: segment.before, after: segment.after, start: place)) }
            place += text.utf16.count
        }
        return result
    }
}
extension WorkspaceModel {
    /// « lignes 12 à 14 », for a place counted in UTF-16 units.
    func sourceLines(_ start: Int, _ end: Int) -> String {
        let text = source as NSString
        guard start >= 0, start <= text.length else { return "" }
        func breaks(_ range: NSRange) -> Int { text.substring(with: range).count { $0.isNewline } }
        let first = breaks(NSRange(location: 0, length: start)) + 1
        // A passage that ends with its line break stays on that line.
        var stop = min(max(start, end), text.length)
        while stop > start, let sign = Unicode.Scalar(text.character(at: stop - 1)), CharacterSet.newlines.contains(sign) { stop -= 1 }
        let last = first + breaks(NSRange(location: start, length: stop - start))
        return first == last ? "ligne \(first)" : "lignes \(first) à \(last)"
    }
}
extension LatexModel {
    /// The file a LaTeX source takes its references from.
    static func bibliography(in source: String) -> String? {
        guard let match = source.firstMatch(of: /\\(?:addbibresource|bibliography)(?:\[[^\]]*\])?\{([^},]+)/) else { return nil }
        let name = match.output.1.trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty ? nil : name.lowercased().hasSuffix(".bib") ? name : name + ".bib"
    }
}

// MARK: The pages LaTeX made

private struct LatexPages<Dock: View>: View {
    let workspace: WorkspaceModel
    @ViewBuilder let dock: Dock
    private var latex: LatexModel { workspace.latex }
    var body: some View {
        GeometryReader { room in
            Group {
                if latex.pdf != nil {
                    LatexPDFView(latex: latex, bottom: room.safeAreaInsets.bottom) { text, page in
                        workspace.addDocumentPassageToChat(DocumentPassage(documentID: workspace.documentID, fileName: latex.state?.pdf?.name ?? workspace.sourceName, location: "page \(page)", text: text, selectedText: text))
                    }
                    .ignoresSafeArea(edges: .bottom)
                } else if let failure = latex.failure {
                    EmptyNote(title: failure) { Button("Réessayer") { load() }.buttonStyle(.atelierSecondary) }.frame(maxWidth: .infinity, maxHeight: .infinity)
                } else { WorkRing(side: 24).frame(maxWidth: .infinity, maxHeight: .infinity) }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { dock.atelierFoot(on: AtelierTheme.sidebar) }
        .background(Color(uiColor: AtelierTheme.recessedUIColor).ignoresSafeArea())
        .task(id: latex.state?.pdf) { await latex.load(project: workspace.viewedArtifact?.projectID, using: workspace.gallery) }
    }
    private func load() { Task { await latex.load(project: workspace.viewedArtifact?.projectID, using: workspace.gallery) } }
}

// MARK: Above the keyboard

/// The signs a language needs and a phone keyboard hides.
struct SignBar: View {
    let signs: [(sign: String, closing: String)]
    let source: SourceController
    var body: some View {
        HStack(spacing: 0) {
            ForEach(signs, id: \.sign) { pair in
                Button { source.insert(pair.sign, pair.closing) } label: {
                    Text(verbatim: pair.sign == pair.closing || pair.closing.isEmpty ? pair.sign.trimmingCharacters(in: .whitespaces) : pair.sign + " " + pair.closing)
                        .font(.system(size: 17, design: .monospaced)).foregroundStyle(AtelierTheme.text).lineLimit(1).fixedSize()
                        .frame(minWidth: 38, maxWidth: .infinity, minHeight: 48).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            Rectangle().fill(AtelierTheme.separator).frame(width: 1, height: 22).padding(.horizontal, 4)
            DockButton(label: "Annuler", symbol: "arrow.uturn.backward", width: 40) { source.undo() }.disabled(!source.canUndo).opacity(source.canUndo ? 1 : 0.4)
            DockButton(label: "Rétablir", symbol: "arrow.uturn.forward", width: 40) { source.redo() }.disabled(!source.canRedo).opacity(source.canRedo ? 1 : 0.4)
        }
        .padding(.horizontal, 8).frame(height: 48).frame(maxWidth: 560)
        .atelierGlass(in: Capsule())
    }
}

// MARK: All the changes

struct SourceChangesSheet: View {
    let workspace: WorkspaceModel
    let chunks: [DocumentPage.Chunk]
    let undo: (() -> Void)?
    let decide: (Bool) -> Void
    let open: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        ChangesSheet(empty: chunks.isEmpty, busy: workspace.savingDocument, undo: undo, decide: decide) {
            if let problem = workspace.documentError { NoticeLine(text: problem) }
            LazyVStack(spacing: 0) {
                ForEach(chunks, id: \.id) { chunk in
                    Button { dismiss(); open(chunk.id) } label: { row(chunk) }.buttonStyle(.atelierRow)
                    if chunk.id != chunks.last?.id { Rectangle().fill(AtelierTheme.separator).frame(height: 1).padding(.horizontal, AtelierTheme.margin) }
                }
            }
        }
    }
    private func row(_ chunk: DocumentPage.Chunk) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(ChangeRow.words(SourceMerge.compare(chunk.before, chunk.after))).font(.subheadline).lineSpacing(3).lineLimit(6)
            Text(chunk.nature + " · " + workspace.sourceLines(chunk.start, chunk.start + chunk.after.utf16.count)).font(.footnote).monospacedDigit().foregroundStyle(AtelierTheme.secondaryText)
        }
        .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 13).contentShape(Rectangle())
    }
}

// MARK: Two versions

/// The file changed on both sides. Whatever one chooses, the other stays recoverable.
struct VersionsSheet: View {
    let workspace: WorkspaceModel
    private enum Choice: Hashable { case both, mine, theirs }
    @State private var choice = Choice.both
    @State private var merged: SourceMerge.Result?
    @State private var comparing = false
    @State private var busy = false
    @State private var versions: (base: String, mine: String, theirs: String)?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 0) {
            SheetBar(comparing ? "Comparer" : "Deux versions", back: comparing ? { comparing = false } : nil) { EmptyView() }
            ScrollView { if comparing { comparison } else { choices } }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            HStack(spacing: 8) {
                if !comparing { Button("Comparer") { comparing = true }.buttonStyle(.atelierSecondaryWide) }
                Button(action: keep) { if busy { WorkRing(side: 20) } else { Text(choice == .both ? "Réunir" : "Garder") } }
                    .buttonStyle(.atelierPrimaryWide).disabled(busy || merged == nil).accessibilityIdentifier("versions.keep")
            }
            .padding(.horizontal, 20).padding(.vertical, 12).background(AtelierTheme.background)
        }
        .background(AtelierTheme.background)
        .presentationDetents(comparing ? [.large] : [.medium, .large]).presentationCornerRadius(36).presentationBackground(AtelierTheme.background)
        .task {
            guard let found = workspace.twoVersions else { dismiss(); return }
            versions = found
            merged = await Task.detached(priority: .userInitiated) { SourceMerge.merge(base: found.base, mine: found.mine, theirs: found.theirs) }.value
        }
    }
    private var choices: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Ce fichier a changé sur le Mac pendant que tu écrivais ici. Les deux versions sont gardées.")
                .foregroundStyle(AtelierTheme.text2).padding(.horizontal, 14).padding(.bottom, 12)
            row(.both, "Réunir les deux", merged.map(Self.summary))
            row(.mine, "Garder celle de l’\(AtelierText.device)", nil)
            row(.theirs, "Garder celle du Mac", "La tienne reste récupérable.")
        }
        .padding(.horizontal, AtelierTheme.margin - 14).padding(.top, 4)
    }
    private func row(_ value: Choice, _ title: String, _ detail: String?) -> some View {
        Button { choice = value } label: { CheckRow(title: title, detail: detail, selected: choice == value) }.buttonStyle(.plain)
    }
    static func summary(_ merged: SourceMerge.Result) -> String {
        AtelierText.count(merged.mine, "passage", "passages") + " d’ici, \(merged.theirs) du Mac."
            + (merged.doubled == 0 ? "" : " " + AtelierText.count(merged.doubled, "passage a", "passages ont") + " deux formulations : les deux restent dans le texte.")
    }
    /// What the choice changes in the version of the Mac.
    @ViewBuilder private var comparison: some View {
        if let versions, let merged {
            VStack(alignment: .leading, spacing: 12) {
                Text(choice == .theirs ? "Ce qui partirait de ta version." : "Ce qui changerait dans la version du Mac.").font(.subheadline).foregroundStyle(AtelierTheme.text2)
                DiffBlock(before: choice == .theirs ? versions.mine : versions.theirs, after: choice == .both ? merged.text : choice == .mine ? versions.mine : versions.theirs, limit: 200)
            }
            .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 8)
        }
    }
    private func keep() {
        guard let merged, let versions else { return }
        busy = true
        Task {
            switch choice {
            case .both: await workspace.keepVersion(merged.text)
            case .mine: await workspace.keepVersion(versions.mine)
            case .theirs: _ = workspace.adoptIncomingDocument()
            }
            busy = false; AtelierTheme.confirmation(); dismiss()
        }
    }
}

// MARK: A row of a table

struct TableRow: Equatable {
    let number: Int
    let names: [String]
    let cells: [String]
    var text: String {
        cells.enumerated().map { index, cell in names.indices.contains(index) && !names[index].isEmpty ? "\(names[index]) : \(cell)" : cell }.joined(separator: "\n")
    }
}
/// A row a phone cannot show at once, one column under the other.
struct TableRowSheet: View {
    let row: TableRow
    let quote: () -> Void
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        VStack(spacing: 0) {
            SheetBar(row.cells.first.flatMap { $0.isEmpty ? nil : $0 } ?? "Ligne \(row.number)") {
                RoundGlassButton("Citer cette ligne", symbol: "text.quote") { dismiss(); quote() }
            }
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(Array(row.cells.enumerated()), id: \.offset) { index, cell in
                        HStack(alignment: .firstTextBaseline, spacing: 16) {
                            Text(row.names.indices.contains(index) ? row.names[index] : "").foregroundStyle(AtelierTheme.secondaryText)
                            Spacer(minLength: 0)
                            Text(cell.isEmpty ? "vide" : cell).monospacedDigit().foregroundStyle(cell.isEmpty ? AtelierTheme.tertiaryText : AtelierTheme.text)
                                .multilineTextAlignment(.trailing).textSelection(.enabled)
                        }
                        .padding(.vertical, 12).frame(minHeight: 48)
                        if index < row.cells.count - 1 { Rectangle().fill(AtelierTheme.separator).frame(height: 1) }
                    }
                }
                .padding(.horizontal, AtelierTheme.margin).padding(.bottom, 24)
            }
        }
        .background(AtelierTheme.background)
        .presentationDetents([.medium, .large]).presentationCornerRadius(36).presentationBackground(AtelierTheme.background)
    }
}
