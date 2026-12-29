import SwiftUI

/// A piece of an excerpt, and whether it is the word one looks for.
struct FoundPart: Decodable, Equatable {
    let text: String
    let found: Bool
    init(from decoder: Decoder) throws {
        var values = try decoder.unkeyedContainer()
        text = try values.decode(String.self); found = try values.decode(Bool.self)
    }
    init(_ text: String, found: Bool = false) { self.text = text; self.found = found }
    /// The passage as one reads it, the word in bold.
    static func sentence(_ parts: [FoundPart]) -> AttributedString {
        parts.reduce(into: AttributedString()) { line, part in
            var piece = AttributedString(part.text.replacingOccurrences(of: "\n", with: " "))
            if part.found { piece.font = Font.body.weight(.semibold) }
            line.append(piece)
        }
    }
    /// The excerpt on one line, the word a little darker.
    static func excerpt(_ parts: [FoundPart]) -> AttributedString {
        parts.reduce(into: AttributedString()) { line, part in
            var piece = AttributedString(part.text.replacingOccurrences(of: "\n", with: " "))
            if part.found { piece.foregroundColor = AtelierTheme.text; piece.font = Font.subheadline.weight(.medium) }
            line.append(piece)
        }
    }
}

/// Looks everywhere at once. Names come from the phone while one types, texts
/// from the Mac a moment later.
@MainActor @Observable final class SearchModel {
    struct ChatHit: Decodable { let id: String; let parts: [FoundPart] }
    struct FileHit: Decodable {
        let file: GalleryModel.Listed
        let projectId: String
        let parts: [FoundPart]?
        private enum Keys: String, CodingKey { case projectId, parts }
        init(from decoder: Decoder) throws {
            file = try GalleryModel.Listed(from: decoder)
            let values = try decoder.container(keyedBy: Keys.self)
            projectId = try values.decode(String.self, forKey: .projectId)
            parts = try values.decodeIfPresent([FoundPart].self, forKey: .parts)
        }
    }
    struct Reply: Decodable { let chats: [ChatHit]; let chatsTotal: Int; let files: [FileHit]; let filesTotal: Int; let partial: Bool }
    struct Library: Decodable {
        struct Passage: Decodable {
            let key: String; let count: Int; let parts: [FoundPart]?
            /// The words of the text around the first result, for the reader to find them.
            let quote: String?
        }
        struct Highlights: Decodable {
            struct Hit: Decodable { let parts: [FoundPart]?; let page: Int?; let color: String? }
            let key: String; let count: Int; let hits: [Hit]
        }
        let text: [Passage]; let textTotal: Int
        let annotations: [Highlights]; let annotationsTotal: Int
    }
    struct Chat: Identifiable { let thread: RemoteChatModel.Thread; let parts: [FoundPart]; var id: String { thread.conversationID } }
    struct File: Identifiable { let item: GalleryArtifact; let parts: [FoundPart]; var id: UUID { item.id } }
    struct Article: Identifiable { let article: LibraryArticle; let parts: [FoundPart]; var id: String { article.key } }

    private(set) var reply: Reply?
    private(set) var library: Library?
    private(set) var busy = false
    private(set) var problem: String?
    private(set) var recents = UserDefaults.standard.stringArray(forKey: SearchModel.recentsKey) ?? []
    private static let recentsKey = "atelier.recentSearches"

    static func words(_ query: String) -> [String] {
        fold(query).split(whereSeparator: \.isWhitespace).map(String.init)
    }
    nonisolated static func fold(_ text: String) -> String { text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil) }
    static func names(_ text: String, hold words: [String]) -> Bool {
        let text = fold(text)
        return !words.isEmpty && words.allSatisfy { text.contains($0) }
    }

    func search(_ query: String, workspace: WorkspaceModel) async {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        reply = nil; library = nil; problem = nil
        guard query.count >= 2, workspace.gallery.hasAddress, !workspace.chat.isPreview else { busy = false; return }
        busy = true
        do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
        let gallery = workspace.gallery, asked = [URLQueryItem(name: "q", value: String(query.prefix(200)))]
        async let texts = gallery.chatRequest(["search"], query: asked)
        async let articles = gallery.chatRequest(["zotero", "search"], query: asked)
        do { let data = try await texts; try Task.checkCancellation(); reply = try JSONDecoder().decode(Reply.self, from: data) }
        catch { if !Task.isCancelled { problem = error.localizedDescription } }
        // Without Zotero on the Mac, titles are still found on the phone.
        if let data = try? await articles, !Task.isCancelled { library = try? JSONDecoder().decode(Library.self, from: data) }
        if !Task.isCancelled { busy = false }
    }

    // MARK: What is found

    func chats(_ words: [String], in workspace: WorkspaceModel) -> [Chat] {
        var parts: [String: [FoundPart]] = [:], order: [String] = []
        for hit in reply?.chats ?? [] {
            guard let thread = workspace.chat.threads.first(where: { $0.id == hit.id }), parts[thread.conversationID] == nil else { continue }
            parts[thread.conversationID] = hit.parts; order.append(thread.conversationID)
        }
        let all = workspace.chat.conversationThreads
        let named = all.filter { Self.names($0.title, hold: words) }
        let known = Set(named.map(\.conversationID))
        let said = order.filter { !known.contains($0) }.compactMap { id in all.first { $0.conversationID == id } }
        return (named + said).map { thread in
            Chat(thread: thread, parts: parts[thread.conversationID] ?? thread.attention?.excerpt.map { [FoundPart($0)] } ?? [])
        }
    }
    func files(_ words: [String], in workspace: WorkspaceModel) -> [File] {
        guard let reply else {
            return workspace.gallery.files.all.filter { $0.archive != true && Self.names($0.name, hold: words) }.map { File(item: $0, parts: []) }
        }
        return reply.files.map { File(item: workspace.gallery.artifact($0.file, project: $0.projectId), parts: $0.parts ?? []) }
    }
    func articles(_ words: [String], in workspace: WorkspaceModel) -> [Article] {
        let all = workspace.library.articles
        var parts: [String: [FoundPart]] = [:], order: [String] = []
        for hit in library?.annotations ?? [] where parts[hit.key] == nil { parts[hit.key] = hit.hits.first?.parts ?? []; order.append(hit.key) }
        for hit in library?.text ?? [] where parts[hit.key] == nil { parts[hit.key] = hit.parts ?? []; order.append(hit.key) }
        let named = all.filter { Self.names([$0.title, $0.creators, $0.year, $0.publication].joined(separator: " "), hold: words) }
        let known = Set(named.map(\.key))
        let said = order.filter { !known.contains($0) }.compactMap { key in all.first { $0.key == key } }
        return (named + said).map { Article(article: $0, parts: parts[$0.key] ?? []) }
    }

    // MARK: Recent searches

    func remember(_ query: String) {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard query.count >= 2 else { return }
        recents = Array(([query] + recents.filter { Self.fold($0) != Self.fold(query) }).prefix(6))
        UserDefaults.standard.set(recents, forKey: Self.recentsKey)
    }
    func forget() { recents = []; UserDefaults.standard.removeObject(forKey: Self.recentsKey) }
}

struct SearchView: View {
    let workspace: WorkspaceModel
    @State private var model = SearchModel()
    @State private var query = ""
    @State private var whole: Set<String> = []
    @FocusState private var searching: Bool
    private static let few = 4

    var body: some View {
        let words = SearchModel.words(query)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if words.isEmpty { recents } else { results(words) }
            }
            .padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.immediately)
        .background(AtelierTheme.background)
        .safeAreaInset(edge: .bottom, spacing: 0) { FindBar(prompt: "Chats, fichiers, articles", text: $query, focus: $searching) }
        .navigationTitle("Chercher").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { if model.busy { WorkRing().padding(.horizontal, 6) } } }
        .task(id: query) { whole = []; await model.search(query, workspace: workspace) }
        .task {
            if workspace.library.articles.isEmpty, !workspace.chat.isPreview { await workspace.library.refresh(using: workspace.gallery) }
        }
        .onAppear {
            #if targetEnvironment(simulator)
            if ExampleWorkspace.scene == "search" { query = "pente"; return }
            #endif
            if query.isEmpty { searching = true }
        }
    }

    @ViewBuilder private var recents: some View {
        if !model.recents.isEmpty {
            SectionTitle("Recherches récentes") { Button("Effacer") { model.forget() }.buttonStyle(.plain).frame(minHeight: 32).contentShape(Rectangle()) }
            ForEach(model.recents, id: \.self) { recent in
                Button { query = recent } label: { ListRow(title: recent) { FileIcon("clock") } trailing: { EmptyView() } }.buttonStyle(.atelierRow)
            }
        }
    }
    @ViewBuilder private func results(_ words: [String]) -> some View {
        let chats = model.chats(words, in: workspace), files = model.files(words, in: workspace), articles = model.articles(words, in: workspace)
        if let problem = model.problem, workspace.home.reach != .asleep { NoticeLine(text: problem) }
        if workspace.home.reach == .asleep { NoticeLine(text: "Ton Mac ne répond pas : la recherche s’arrête aux titres gardés ici.") }
        if !chats.isEmpty {
            section("Chats", max(chats.count, model.reply?.chatsTotal ?? 0), shown: chats.count)
            ForEach(cut(chats, "Chats")) { hit in
                Button { model.remember(query); workspace.openChat(hit.thread) } label: {
                    ListRow(title: hit.thread.title, excerpt: FoundPart.excerpt(hit.parts)) { ProjectTile(letters: workspace.symbol(for: hit.thread.projectId)) } trailing: { EmptyView() }
                }
                .buttonStyle(.atelierRow)
            }
        }
        if !files.isEmpty {
            section("Fichiers", max(files.count, model.reply?.filesTotal ?? 0), shown: files.count)
            ForEach(cut(files, "Fichiers")) { hit in
                Button { model.remember(query); Task { await workspace.openFile(hit.item) } } label: {
                    ListRow(title: hit.item.name, detail: hit.parts.isEmpty ? caption(hit.item) : nil, excerpt: hit.parts.isEmpty ? nil : FoundPart.excerpt(hit.parts)) { FileIcon(hit.item.symbol) } trailing: {
                        if workspace.opening == hit.item.id { WorkRing() }
                    }
                }
                .buttonStyle(.atelierRow).disabled(!hit.item.supported).opacity(hit.item.supported ? 1 : 0.5)
            }
        }
        if !articles.isEmpty {
            section("Articles", articles.count, shown: articles.count)
            ForEach(cut(articles, "Articles")) { hit in
                Button { model.remember(query); Task { await workspace.openArticle(hit.article) } } label: {
                    ArticleRow(article: hit.article, excerpt: hit.parts.isEmpty ? nil : FoundPart.excerpt(hit.parts))
                }
                .buttonStyle(.atelierRow)
            }
        }
        if chats.isEmpty && files.isEmpty && articles.isEmpty && !model.busy { EmptyNote(title: "Rien à ce mot").padding(.top, 24) }
    }
    private func caption(_ item: GalleryArtifact) -> String {
        let place = item.projectID == workspace.gallery.selectedProject ? nil : workspace.project(named: item.projectID)
        let kind = item.isFigure ? ["Figure", item.versions.map { "version \($0)" }].compactMap { $0 }.joined(separator: ", ") : item.caption
        return [kind, place].compactMap { $0 }.joined(separator: " · ")
    }
    private func section(_ title: String, _ total: Int, shown: Int) -> some View {
        SectionTitle(title) {
            if shown > Self.few && !whole.contains(title) {
                Button("Voir les \(min(shown, total))") { whole.insert(title) }.buttonStyle(.plain).frame(minHeight: 32).contentShape(Rectangle())
            } else { Text("\(total)") }
        }
    }
    private func cut<T>(_ items: [T], _ title: String) -> [T] { whole.contains(title) ? items : Array(items.prefix(Self.few)) }
}
