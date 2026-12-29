import SwiftUI

/// The three places of the app. Everything else opens over one of them.
enum WorkspaceTab: String, CaseIterable, Hashable, Codable {
    case home, files, articles
    var title: String { switch self { case .home: "Accueil"; case .files: "Galerie"; case .articles: "Bibliothèque" } }
    var symbol: String { switch self { case .home: "tray"; case .files: "square.grid.2x2"; case .articles: "books.vertical" } }
}

/// What opens over a tab. A route names a screen, its content lives in the workspace.
enum WorkspaceRoute: Hashable {
    case chat, document, calculations
    case calculation(String)
    /// Two versions of the figure on show.
    case compare
    case search
    /// The articles of a view, of a collection or of a group.
    case shelf(LibraryPlace)
    /// Every passage marked in them.
    case marks
    /// Titles, texts and notes of the library, or of one of its places.
    case articleSearch(LibraryPlace)
    case settings(SettingsPage)

    /// Screens that belong to a list and stay under a document opened from it.
    var browses: Bool {
        switch self { case .search, .shelf, .marks, .articleSearch: true; default: false }
    }
}

/// One rule for every « open this » of the app: a screen already open is
/// returned to, never stacked twice.
struct WorkspacePath: Equatable {
    var tab: WorkspaceTab
    var routes: [WorkspaceRoute]

    func opening(_ route: WorkspaceRoute) -> WorkspacePath {
        var next = self
        if let index = routes.firstIndex(of: route) { next.routes = Array(routes[...index]) }
        else { next.routes.append(route) }
        return next
    }
    func showing(_ surface: WorkspaceModel.Surface) -> WorkspacePath {
        switch surface {
        case .chat: opening(.chat)
        case .document: opening(.document)
        case .calculations: opening(.calculations)
        case .home: WorkspacePath(tab: .home, routes: [])
        case .gallery: list(.files)
        case .articles: list(.articles)
        }
    }
    /// Back to a list, at the search where the document was opened.
    private func list(_ target: WorkspaceTab) -> WorkspacePath {
        WorkspacePath(tab: target, routes: tab == target ? Array(routes.prefix { $0.browses }) : [])
    }
    /// The surface the person looks at.
    var surface: WorkspaceModel.Surface {
        switch routes.last {
        case .chat: .chat
        case .document, .compare: .document
        case .calculations, .calculation: .calculations
        case .shelf, .marks, .articleSearch: .articles
        case .search, .settings, nil:
            switch tab { case .home: .home; case .files: .gallery; case .articles: .articles }
        }
    }
}

extension WorkspaceModel {
    /// Tabs keep their place; touching the current one returns to its start.
    func select(_ target: WorkspaceTab) {
        path = WorkspacePath(tab: target, routes: [])
    }
    func open(_ route: WorkspaceRoute) {
        guard let pad else { path = path.opening(route); return }
        if case .settings(let page) = route { settingsRequested = page }
        else { path = (route.works ? pad.work : path).opening(route) }
    }

    func project(named id: String?) -> String? {
        guard let id, !id.isEmpty else { return nil }
        return gallery.namedProjects.first { $0.id == id }?.name
    }
    /// The two letters of a chat's project, `nil` without one.
    func symbol(for id: String?) -> String? {
        project(named: id).flatMap { projectSymbols[$0] }
    }
    var projectSymbols: [String: String] { ProjectSymbols.make(gallery.namedProjects.map(\.name)) }
    /// How the assistant of a chat is called: « Claude ».
    func assistant(_ provider: String) -> String {
        chat.providers.first { $0.id == provider }?.shortLabel
            ?? ["codex": "Codex", "opencode": "OpenCode", "antigravity": "Antigravity"][provider] ?? provider.capitalized
    }
    /// The answer on screen is read.
    func markChatRead() {
        guard shows(.chat), let selected = chat.selected else { return }
        let thread = chat.threads.first { $0.id == selected.id } ?? selected
        chatPreferences.markRead(thread.conversationID, at: max(.now, thread.repliedAt ?? .distantPast))
    }
    func openChat(_ thread: RemoteChatModel.Thread) {
        rememberOpenDocument()
        let current = chat.conversationThreads.first { $0.conversationID == thread.conversationID } ?? thread
        chat.select(current, workspace: self)
        markChatRead()
    }
    func feed(project: String? = nil, limit: Int = 12) -> HomeFeed {
        HomeFeed.make(threads: chat.threads, conversations: chat.conversationThreads, reviews: home.reviews,
                      answered: chat.answeredRequests, preferences: chatPreferences, project: project,
                      hidden: sidebarPreferences.settings.hidden, folders: Set(gallery.workFolders.map(\.id)), limit: limit)
    }
    /// What waits for an answer, wherever one is in the app.
    var waiting: [HomeFeed.Waiting] { HomeFeed.pending(threads: chat.threads, reviews: home.reviews, answered: chat.answeredRequests) }

    /// A Mac is known, or the app shows its own example.
    var paired: Bool { gallery.hasAddress || chat.isPreview }

    // MARK: The Mac

    func pair(_ link: String) async throws {
        try await gallery.connect(link: link)
        home.connected()
        chat.reconnect()
        path = WorkspacePath(tab: .home, routes: [])
        await chat.loadCatalog(using: gallery)
        await home.refresh(self, everything: true)
    }
    func forgetMac() {
        gallery.forget()
        chat.showConversations(workspace: self)
        chat.threads = []; chat.forgetProviders(); openFiles = []
        home.connected()
        home.seenAt = nil
        HomeModel.discardCopy()
        path = WorkspacePath(tab: .home, routes: [])
    }

    // MARK: Chats

    func rename(_ thread: RemoteChatModel.Thread, to title: String) {
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, title != thread.title else { return }
        update(thread, ["title": title]) { $0.title = title }
    }
    func move(_ thread: RemoteChatModel.Thread, to project: String) {
        guard project != thread.projectId ?? "" else { return }
        update(thread, ["projectId": project]) { $0.projectId = project.isEmpty ? nil : project }
    }
    /// Shown at once, and put back when the Mac refuses.
    private func update(_ thread: RemoteChatModel.Thread, _ body: [String: String], change: (inout RemoteChatModel.Thread) -> Void) {
        let previous = chat.threads.first { $0.id == thread.id } ?? thread
        var next = previous
        change(&next)
        chat.replace(next)
        guard !chat.isPreview else { return }
        Task {
            do { _ = try await gallery.chatRequest(["threads", thread.id], body: body, method: "PATCH") }
            catch {
                chat.replace(previous)
                home.failure = error.localizedDescription
            }
        }
    }

    // MARK: Documents

    /// A document whose bytes are on the phone: it opens without the Mac.
    struct KeptDocument: Identifiable {
        let id: UUID
        let title: String
        let detail: String
        let symbol: String
        let origin: Surface
    }
    var keptDocuments: [KeptDocument] {
        [Surface.gallery, .articles].compactMap { origin in
            guard let bookmark = lastDocuments[origin] else { return nil }
            let item = bookmark.artifact
            let page = savedDocuments[item.id].flatMap { $0.pdfFingerprint.isEmpty ? nil : "Page \($0.page + 1)" }
            let author = bookmark.article.map { [$0.creators, $0.year].filter { !$0.isEmpty }.joined(separator: ", ") }
            let detail = [author ?? project(named: item.projectID), page].compactMap { $0 }.joined(separator: " · ")
            return KeptDocument(id: item.id, title: bookmark.article?.title ?? item.name, detail: detail, symbol: item.symbol, origin: origin)
        }
    }
    func reopen(_ origin: Surface) {
        guard let bookmark = lastDocuments[origin] else { return }
        do {
            try openArtifact(bookmark.artifact, data: bookmark.data)
            documentOrigin = origin; currentArticle = bookmark.article
            if let article = bookmark.article { nameOpenFile(article) }
        } catch { home.failure = error.localizedDescription }
    }
    /// Opens a document with changes to review, wherever its project is.
    func openReview(_ review: DocumentReviewNotice) {
        let item = gallery.remoteItems.first { $0.fileID == review.fileId }
            ?? GalleryArtifact(id: gallery.identity(project: review.projectId ?? "", file: review.fileId), name: review.name, fileID: review.fileId, projectID: review.projectId)
        Task { await openFile(item) }
    }
    /// Opens the PDF of an article: where one left it, at a page, or on the words one looks for.
    func read(_ article: LibraryArticle, page: Int? = nil, finding words: String? = nil) async throws {
        guard article.hasPdf else { throw LibraryModel.ReadError.noPDF }
        let known = savedDocuments[LibraryModel.documentID(article.key)] != nil
        try await library.open(article, workspace: self)
        pdfSought = words
        if let page { show(PDFSpot(page: page - 1)) }
        // Read further on the Mac, and never here.
        else if !known, let place = article.at { show(PDFSpot(page: place.page - 1)) }
    }
    func openArticle(_ article: LibraryArticle, page: Int? = nil, finding words: String? = nil) async {
        do { try await read(article, page: page, finding: words) }
        catch is CancellationError {}
        catch { if (error as? URLError)?.code != .cancelled { home.failure = error.localizedDescription } }
    }
    /// What a screen needs of a file: its bytes, or what the Mac reads in a Word.
    private func reading(_ item: GalleryArtifact) async throws -> Data {
        // A drawing opens as the picture the Mac makes of it.
        if item.ext == "svg", let drawn = try await gallery.drawing(item) { return drawn }
        guard item.ext == "docx", item.data == nil else { return try await gallery.contents(item) }
        return try await gallery.chatRequest(["word", try await gallery.attachmentID(item)], timeout: 60)
    }
    /// Reads a file of the Mac and shows it. One at a time: the last one asked wins.
    func openFile(_ item: GalleryArtifact) async {
        opening = item.id
        defer { if opening == item.id { opening = nil } }
        do {
            // A sheet, a film: the system knows how to show them.
            guard item.supported else {
                let copy = try await sharedCopy(of: item)
                if opening == item.id { glanced = copy.url }
                return
            }
            let data = try await reading(item)
            guard opening == item.id else { return }
            try openArtifact(item, data: data)
        } catch is CancellationError {}
        catch {
            guard opening == item.id, (error as? URLError)?.code != .cancelled else { return }
            home.failure = error.localizedDescription
        }
    }
}

extension GalleryArtifact {
    /// The icon of a file in a list, thin and without colour.
    var symbol: String {
        if isPicture { return "photo" }
        return switch ext {
        case "pdf": "doc.richtext"
        case "docx": "doc.text"
        case "tex", "bib", "sty", "cls": "function"
        case "csv", "tsv", "xlsx", "xls": "tablecells"
        case "mp4", "mov", "m4v": "film"
        case "html", "htm": "globe"
        case "ipynb": "book.closed"
        case "py", "r", "jl", "sh", "js", "ts", "rs", "swift", "json", "yaml", "yml", "toml": "chevron.left.forwardslash.chevron.right"
        default: "doc"
        }
    }
}
