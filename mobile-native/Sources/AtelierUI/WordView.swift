import SwiftUI

/// A Word document: read as running text, its changes reviewed one at a time,
/// its comments answered. The Mac writes each gesture in the file.
struct WordView: View {
    let workspace: WorkspaceModel
    @Bindable var word: WordModel
    @State private var page = DocumentPage()
    @State private var rephraser = Rephraser()
    @State private var dock = DocumentDock.tools
    @State private var change: String?
    /// The passage a remark is being written on.
    @State private var remarked: DocumentPage.Passage?
    @State private var remark = ""
    @State private var panel: Panel?
    @State private var done: String?
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL

    private enum Panel: Identifiable {
        case outline, changes, thread(Int), picture(ShownPicture)
        var id: String { switch self { case .outline: "plan"; case .changes: "modifications"; case .thread(let id): "fil-\(id)"; case .picture(let shown): shown.id.uuidString } }
    }
    private var edits: [WordEdit] { word.reading?.edits ?? [] }
    private var edit: WordEdit? { edits.first { $0.id == change } }
    private var reviewing: Bool { dock == .review }
    private var subtitle: String {
        if reviewing, let index = edits.firstIndex(where: { $0.id == change }) { return "Modification \(index + 1) sur \(edits.count)" }
        return page.here?.title ?? workspace.project(named: workspace.viewedArtifact?.projectID) ?? ""
    }

    var body: some View {
        stage
            .onAppear(perform: connect)
            .task { await word.prepare(); await workspace.refreshWord(); play(ExampleWorkspace.scene) }
            .onChange(of: workspace.surface) { _, surface in if surface == .document { refresh() } }
            .onChange(of: workspace.chat.completedResponse) { _, _ in refresh() }
            .onChange(of: scenePhase) { _, phase in if phase == .active { refresh() } else { workspace.scheduleDocumentResume() } }
            .onDisappear { workspace.scheduleDocumentResume() }
            .task(id: done) {
                guard done != nil else { return }
                do { try await Task.sleep(for: .seconds(4)) } catch { return }
                done = nil
            }
            .sheet(item: $panel) { panel in sheet(panel) }
    }
    private var stage: some View {
        DocumentStage(page: page) { bottom }
            .navigationTitle(word.name).navigationBarTitleDisplayMode(.inline).navigationSubtitle(subtitle)
            .navigationBarBackButtonHidden(reviewing)
            .toolbar { bar }
            .onChange(of: word.text, initial: true) { _, text in show(text) }
            .onChange(of: change) { _, id in if reviewing { page.review(true, change: id) } }
            .onChange(of: rephraser.text) { _, text in if let passage = rephraser.passage, let text { page.propose(text, for: passage) } }
    }

    // MARK: The bar

    @ToolbarContentBuilder private var bar: some ToolbarContent {
        if reviewing {
            ToolbarItem(placement: .topBarLeading) { Button("Revenir à la lecture", systemImage: "chevron.left") { read() } }
            ToolbarItem(placement: .topBarTrailing) { Button("Toutes les modifications", systemImage: "list.bullet") { panel = .changes } }
        }
        if !reviewing, let item = workspace.viewedArtifact {
            ToolbarItem(placement: .topBarTrailing) {
                DocumentMenu(workspace: workspace, item: item) {
                    if word.reading?.canUndo == true { Button("Annuler la dernière décision", systemImage: "arrow.uturn.backward") { undo() } }
                }
            }
        }
    }

    // MARK: The dock

    private var bottom: some View {
        VStack(spacing: 8) {
            if let problem = word.problem { DockNotice(text: problem) { word.problem = nil } }
            else if let done { DockNotice(text: done, action: undoing) { self.done = nil } }
            switch dock {
            case .tools: tools
            case .find: PageFindBar(page: page) { dock = .tools }
            case .look: PaperPanel { dock = .tools }
            case .review: if let edit { review(edit) }
            case .rephrase:
                RephrasePanel(rephraser: rephraser, ask: ask, accept: accept, refuse: { read() }, busy: word.busy)
            case .comment:
                DockWriter(prompt: "Commenter ce passage", text: $remark, label: "Commenter", busy: word.busy) { comment() }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .frame(maxWidth: .infinity)
    }
    private var undoing: (title: String, run: () -> Void)? {
        guard word.reading?.canUndo == true else { return nil }
        return (title: "Annuler", run: { undo() })
    }
    @ViewBuilder private var tools: some View {
        if page.left != nil { ReturnButton { page.goBack() } }
        if !edits.isEmpty {
            DockLine(title: AtelierText.count(edits.count, "modification à relire", "modifications à relire")) { start(edits.first?.id) }
                .accessibilityIdentifier("word.review")
        }
        DocumentTools(page: page, dock: $dock, outline: { panel = .outline }) {
            if let threads = word.reading?.threads, !threads.isEmpty {
                DockButton(label: "Commentaires", symbol: "bubble", count: word.reading?.open.count ?? 0, width: nil) {
                    if let first = word.reading?.open.first ?? threads.first { show(thread: first.id) }
                }
            }
            if let item = workspace.viewedArtifact { DockButton(label: "Joindre à un chat", symbol: "plus.bubble", width: nil) { workspace.offered = item } }
        }
    }
    private func review(_ edit: WordEdit) -> some View {
        ReviewPanel(several: edits.count > 1, busy: word.busy, move: move, discuss: { discuss(edit) }, decide: { decide(edit, accept: $0) }) {
            if let thread = word.reading?.remark(on: edit), let first = thread.messages.first {
                Button { show(thread: thread.id) } label: { ReviewWords(title: "Commentaire de \(first.author)", detail: "« \(first.text) »") }.buttonStyle(.plain)
            } else {
                ReviewWords(title: [edit.author, edit.date.map { AtelierText.moment($0) }].compactMap { $0 }.joined(separator: ", "), detail: edit.nature)
            }
        }
    }

    // MARK: The sheets

    @ViewBuilder private func sheet(_ panel: Panel) -> some View {
        switch panel {
        case .outline: OutlineSheet(headings: page.outline, here: page.here) { page.go(to: $0) }
        case .changes: WordChangesSheet(workspace: workspace, word: word) { start($0) }
        case .thread(let id): WordThreadSheet(workspace: workspace, word: word, start: id, reveal: { page.reveal(comment: $0) }) { start($0) }
        case .picture(let shown): PictureSheet(name: shown.name, image: shown.image)
        }
    }

    // MARK: Gestures

    private func connect() {
        page.menu = { passage in
            let quote = DocumentPage.Choice(title: "Citer", symbol: "text.quote") { workspace.quoteDocument($0, name: word.name, under: page.here?.title) }
            guard passage.from != nil, !passage.unit.isEmpty else { return [quote] }
            return [
                .init(title: "Reformuler", symbol: "pencil.and.scribble") { passage in
                    let context = around(passage)
                    rephraser.begin(passage, original: passage.text, before: context.before, after: context.after)
                    page.hold(passage); dock = .rephrase
                },
                .init(title: "Commenter", symbol: "bubble") { passage in remarked = passage; remark = ""; page.hold(passage); dock = .comment },
                quote
            ]
        }
        page.on = { event in
            switch event {
            case .change(let id): start(id)
            case .comment(let id): show(thread: id)
            case .image(let path, let paragraph): Task { await enlarge(path, paragraph) }
            case .link(let url): openURL(url)
            case .tap: if dock == .look { dock = .tools }
            default: break
            }
        }
        page.picture = { path, paragraph in await media(path, paragraph) }
        page.offset = workspace.readingOffsets[workspace.documentID] ?? 0
        page.moved = { [id = workspace.documentID] in workspace.readingOffsets[id] = $0 }
    }
    private func show(_ text: String) {
        page.content = .init(document: workspace.documentID, format: .word, text: text, name: word.name)
        // The passage in hand counted its place in the text as it was.
        if dock == .rephrase || dock == .comment { read() }
    }
    /// Back to the plain page and its tools.
    private func read() {
        if let passage = rephraser.passage { page.propose(nil, for: passage) }
        rephraser.close(); remarked = nil
        page.clear(); page.review(false)
        dock = .tools; change = nil
    }
    private func start(_ id: String?) {
        guard let id = id ?? edits.first?.id, edits.contains(where: { $0.id == id }) else { return }
        done = nil; panel = nil; change = id; dock = .review
        page.review(true, change: id)
    }
    private func move(_ by: Int) {
        guard let index = edits.firstIndex(where: { $0.id == change }) else { return }
        change = edits[(index + by + edits.count) % edits.count].id
    }
    private func decide(_ edit: WordEdit, accept: Bool) {
        let before = edits
        Task {
            guard await workspace.editWord(["op": accept ? "accept" : "reject", "id": edit.change]), dock == .review else {
                if dock == .review, self.edit == nil { change = edits.first?.id; if change == nil { read() } }
                return
            }
            AtelierTheme.confirmation()
            if let next = word.next(after: edit.id, in: before) { change = next; page.review(true, change: next) }
            else { read(); done = "Tout est relu." }
        }
    }
    private func undo() {
        Task { if await workspace.undoWord() { done = nil; if reviewing, edit == nil { change = edits.first?.id } } }
    }
    private func discuss(_ edit: WordEdit) {
        let text = edit.runs.filter { $0.kind != .removed }.map(\.text).joined()
        workspace.quoteDocument(.init(text: text.isEmpty ? edit.nature ?? "" : text), name: word.name, under: edit.section)
    }
    private func around(_ passage: DocumentPage.Passage) -> (before: String, after: String) {
        guard let text = word.reading?.texts[passage.unit], let from = passage.from, let to = passage.to else { return ("", "") }
        // Word counts characters the way Unicode does, not the way Swift does.
        let signs = Array(text.unicodeScalars)
        guard from >= 0, to >= from, to <= signs.count else { return ("", "") }
        func words(_ part: ArraySlice<Unicode.Scalar>) -> String { var view = String.UnicodeScalarView(); view.append(contentsOf: part); return String(view) }
        return (words(signs[..<from]), words(signs[to...]))
    }
    private func ask(_ words: String) { rephraser.ask(words, name: word.name, workspace: workspace) }
    private func accept(_ text: String) {
        guard let passage = rephraser.passage, let from = passage.from, let to = passage.to else { return }
        Task {
            if await workspace.editWord(["op": "replace_range", "paragraph": passage.unit, "start": from, "end": to, "with": text]) { AtelierTheme.confirmation(); read() }
        }
    }
    private func comment() {
        guard let passage = remarked, let from = passage.from, let to = passage.to else { return }
        let text = remark.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            if await workspace.editWord(["op": "comment_range", "paragraph": passage.unit, "start": from, "end": to, "text": text]) { AtelierTheme.confirmation(); remark = ""; read() }
        }
    }
    private func show(thread id: Int) {
        guard let thread = word.reading?.threads.first(where: { $0.id == id || $0.messages.contains { $0.id == id } }) else { return }
        panel = .thread(thread.id)
    }
    private func refresh() { Task { await workspace.refreshWord() } }

    // MARK: Pictures

    private func media(_ path: String, _ paragraph: String?) async -> Data? {
        guard let id = word.fileID, let paragraph, workspace.gallery.hasAddress else { return nil }
        return try? await workspace.gallery.chatRequest(["word", id, "media"], timeout: 60, query: [URLQueryItem(name: "para", value: paragraph), URLQueryItem(name: "rel", value: path)])
    }
    private func enlarge(_ path: String?, _ paragraph: String?) async {
        guard let path, let data = await media(path, paragraph), let image = UIImage(data: data) else { return }
        panel = .picture(ShownPicture(name: word.name, image: image))
    }

    /// The state a capture shows, in the simulator.
    private func play(_ scene: String) {
        #if targetEnvironment(simulator)
        switch scene {
        case "word-review": start(edits.first?.id)
        case "word-changes": start(edits.first?.id); panel = .changes
        case "word-comment": if let first = word.reading?.open.first { show(thread: first.id) }
        case "word-outline": panel = .outline
        case "word-look": dock = .look
        case "word-rephrase":
            guard let paragraph = edits.last?.paragraph, let text = word.reading?.texts[paragraph] else { return }
            let passage = DocumentPage.Passage(text: text, unit: paragraph, start: 0, end: text.utf16.count, from: 0, to: text.unicodeScalars.count)
            rephraser.begin(passage, original: text, before: "", after: ""); dock = .rephrase
            Task { try? await Task.sleep(for: .milliseconds(900)); rephraser.propose("Le modèle ne sépare pas cet effet de celui de la température. Nous le traitons comme une incertitude.") }
        default: break
        }
        #endif
    }
}

/// After a link inside the document, the way back to the line one left.
struct ReturnButton: View {
    let back: () -> Void
    var body: some View {
        Button(action: back) {
            Label("Revenir au passage", systemImage: "arrow.uturn.backward").font(.subheadline).foregroundStyle(AtelierTheme.text)
                .padding(.horizontal, 16).frame(minHeight: 44).contentShape(Capsule())
        }
        .buttonStyle(.plain).atelierGlass(in: Capsule())
    }
}

// MARK: All the changes

struct WordChangesSheet: View {
    let workspace: WorkspaceModel
    @Bindable var word: WordModel
    let open: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        let edits = word.reading?.edits ?? []
        ChangesSheet(empty: edits.isEmpty, busy: word.busy, undo: word.reading?.canUndo == true ? { Task { await workspace.undoWord() } } : nil, decide: decide) {
            if let problem = word.problem { NoticeLine(text: problem) }
            LazyVStack(spacing: 0) {
                ForEach(edits) { edit in
                    Button { dismiss(); open(edit.id) } label: { ChangeRow(edit: edit) }.buttonStyle(.atelierRow)
                    if edit.id != edits.last?.id { Rectangle().fill(AtelierTheme.separator).frame(height: 1).padding(.horizontal, AtelierTheme.margin) }
                }
            }
        }
    }
    /// The sheet stays: « annuler » is one touch away.
    private func decide(_ accept: Bool) {
        Task { if await workspace.editWord(["op": accept ? "accept_all" : "reject_all"]) { AtelierTheme.confirmation() } }
    }
}

/// The words a change takes away and those it brings, in their sentence.
struct ChangeRow: View {
    let edit: WordEdit
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            if !edit.runs.isEmpty { Text(Self.words(edit.runs)).font(AtelierTheme.serif(.body)).lineSpacing(3).lineLimit(6) }
            Text([edit.nature, edit.section, edit.author].compactMap { $0 }.joined(separator: " · ")).font(.footnote).foregroundStyle(AtelierTheme.secondaryText).lineLimit(1)
        }
        .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 13).contentShape(Rectangle())
        .accessibilityElement(children: .ignore).accessibilityLabel(Self.spoken(edit))
    }
    static func words(_ runs: [WordEdit.Run]) -> AttributedString {
        runs.reduce(into: AttributedString()) { all, run in
            var part = AttributedString(run.text)
            switch run.kind {
            case .same: part.foregroundColor = AtelierTheme.text
            case .added: part.foregroundColor = AtelierTheme.text; part.backgroundColor = AtelierTheme.added
            case .removed: part.foregroundColor = AtelierTheme.secondaryText; part.backgroundColor = AtelierTheme.deleted
                part[AttributeScopes.SwiftUIAttributes.StrikethroughStyleAttribute.self] = .single
            }
            all += part
        }
    }
    static func spoken(_ edit: WordEdit) -> String {
        let removed = edit.runs.filter { $0.kind == .removed }.map(\.text).joined(separator: " "), added = edit.runs.filter { $0.kind == .added }.map(\.text).joined(separator: " ")
        return [edit.nature, removed.isEmpty ? nil : "Retiré : \(removed)", added.isEmpty ? nil : "Ajouté : \(added)", edit.section].compactMap { $0 }.joined(separator: ". ")
    }
}

// MARK: A comment and its answers

struct WordThreadSheet: View {
    let workspace: WorkspaceModel
    @Bindable var word: WordModel
    let reveal: (Int?) -> Void
    let open: (String) -> Void
    @State private var id: Int
    @State private var answer = ""
    @Environment(\.dismiss) private var dismiss
    init(workspace: WorkspaceModel, word: WordModel, start: Int, reveal: @escaping (Int?) -> Void, open: @escaping (String) -> Void) {
        self.workspace = workspace; _word = Bindable(word); _id = State(initialValue: start); self.reveal = reveal; self.open = open
    }
    /// One goes through the open ones; a settled one is read alone.
    private var threads: [WordThread] {
        let all = word.reading?.threads ?? []
        return all.first { $0.id == id }?.done == true ? all.filter { $0.id == id } : all.filter { !$0.done }
    }
    private var thread: WordThread? { threads.first { $0.id == id } }
    private var title: String {
        guard let index = threads.firstIndex(where: { $0.id == id }), thread?.done == false else { return "Commentaire réglé" }
        return threads.count > 1 ? "Commentaire \(index + 1) sur \(threads.count)" : "Commentaire"
    }
    var body: some View {
        VStack(spacing: 0) {
            SheetBar(title) {
                if let thread {
                    RoundGlassButton(thread.done ? "Rouvrir ce commentaire" : "Marquer comme réglé", symbol: thread.done ? "arrow.uturn.backward" : "checkmark") { settle(thread) }
                        .disabled(word.busy)
                }
            }
            if let thread { talk(thread) } else { Spacer() }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            DockWriter(prompt: "Répondre", text: $answer, label: "Répondre", busy: word.busy, flat: true, starts: false) { reply() }
                .padding(.horizontal, 12).padding(.vertical, 10).background(AtelierTheme.background)
        }
        .background(AtelierTheme.background)
        .presentationDetents([.fraction(0.62), .large]).presentationCornerRadius(36).presentationBackground(AtelierTheme.background)
        .onChange(of: id, initial: true) { _, id in reveal(id) }
        .onDisappear { reveal(nil) }
    }
    private func talk(_ thread: WordThread) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let problem = word.problem { NoticeLine(text: problem).padding(.horizontal, -AtelierTheme.margin) }
                HStack(alignment: .top, spacing: 8) {
                    if !thread.quote.isEmpty {
                        Text(thread.quote).font(AtelierTheme.serif(.body)).foregroundStyle(AtelierTheme.text2).lineLimit(4)
                            .padding(.leading, 12).overlay(alignment: .leading) { Rectangle().fill(AtelierTheme.amber).frame(width: 2) }
                            .padding(.vertical, 8)
                    }
                    Spacer(minLength: 0)
                    if threads.count > 1 {
                        DockButton(label: "Commentaire précédent", symbol: "chevron.up", width: 40) { move(-1) }
                        DockButton(label: "Commentaire suivant", symbol: "chevron.down", width: 40) { move(1) }
                    }
                }
                ForEach(thread.messages) { message in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(message.author).fontWeight(.medium).foregroundStyle(AtelierTheme.text)
                            Spacer(minLength: 8)
                            if let date = message.date { Text(AtelierText.moment(date)).font(.footnote).monospacedDigit().foregroundStyle(AtelierTheme.secondaryText) }
                        }
                        Text(message.text).foregroundStyle(AtelierTheme.text2).textSelection(.enabled)
                    }
                    .accessibilityElement(children: .combine)
                }
                if let edit = word.reading?.edits.first(where: { $0.paragraph != nil && $0.paragraph == thread.paragraph }) {
                    Button("Voir la modification") { dismiss(); open(edit.id) }.buttonStyle(.plain).foregroundStyle(AtelierTheme.blue).frame(minHeight: 44)
                }
            }
            .padding(.horizontal, AtelierTheme.margin).padding(.top, 4).padding(.bottom, 16)
        }
    }
    private func move(_ by: Int) {
        guard let index = threads.firstIndex(where: { $0.id == id }) else { return }
        id = threads[(index + by + threads.count) % threads.count].id
    }
    private func settle(_ thread: WordThread) {
        let open = threads, index = open.firstIndex { $0.id == thread.id } ?? 0
        Task {
            guard await workspace.editWord(["op": "resolve", "id": thread.id, "done": !thread.done]) else { return }
            AtelierTheme.confirmation()
            guard !thread.done else { return }
            // The next one takes its place.
            let left = word.reading?.open ?? []
            if left.isEmpty { dismiss() } else { id = left[min(index, left.count - 1)].id }
        }
    }
    private func reply() {
        let text = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        Task { if await workspace.editWord(["op": "reply", "parent": id, "text": text]) { AtelierTheme.confirmation(); answer = "" } }
    }
}
