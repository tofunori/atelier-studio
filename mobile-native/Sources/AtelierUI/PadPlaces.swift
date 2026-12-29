import SwiftUI

/// The two sides of the iPad. The phone shows one place at a time; here each
/// place moves its own side, and leaves the other where it was.
struct PadPlaces: Equatable {
    enum Talk { case home, chat }
    /// What waits for an answer, or the open chat.
    var talk = Talk.home
    /// The files, the articles, and what opens over them.
    var work = WorkspacePath(tab: .files, routes: [])

    /// Both sides at once, from the only place the phone had.
    init(_ path: WorkspacePath) {
        talk = path.routes.contains(.chat) ? .chat : .home
        work = side(of: path)
    }
    func following(_ path: WorkspacePath) -> PadPlaces {
        var next = self
        switch path.routes.last {
        case .chat: next.talk = .chat
        case .settings: break
        case nil where path.tab == .home: next.talk = .home
        default: next.work = side(of: path)
        }
        return next
    }
    private func side(of path: WorkspacePath) -> WorkspacePath {
        WorkspacePath(tab: path.tab == .home ? work.tab : path.tab, routes: path.routes.filter(\.works))
    }
}

/// How the width of the window is shared.
struct PadMeasures: Equatable {
    static let column: CGFloat = 292
    /// Under this width, two sides would both be too narrow to read.
    static let smallest: CGFloat = 700
    static let chatMinimum: CGFloat = 340, workMinimum: CGFloat = 360
    /// The column has a place of its own ; otherwise it slides over the chat.
    let docks: Bool
    let chat: CGFloat
    /// The share of the chat for a finger at this distance from the left edge.
    private let left: CGFloat, rest: CGFloat

    init(width: CGFloat, folded: Bool, share: Double) {
        docks = width >= 1080
        left = docks && !folded ? Self.column : 0
        rest = max(1, width - left)
        chat = max(min(rest * share, rest - Self.workMinimum), min(Self.chatMinimum, rest / 2)).rounded()
    }
    func share(at x: CGFloat) -> Double {
        let low = Self.chatMinimum / rest, high = 1 - Self.workMinimum / rest
        return low < high ? Double(min(max((x - left) / rest, low), high)) : 0.5
    }
}

/// A file one can come back to with a touch.
struct OpenFile: Identifiable {
    var item: GalleryArtifact
    var article: LibraryArticle?
    var id: UUID { item.id }
    var name: String { article.map { $0.short.isEmpty ? $0.title : $0.short } ?? item.name }
}

extension WorkspaceRoute {
    /// Goes beside the chat on the iPad.
    var works: Bool { switch self { case .chat, .settings: false; default: true } }
}

extension WorkspaceModel {
    /// Is this place on screen? On the iPad, two of them are.
    func shows(_ place: Surface) -> Bool {
        guard surface != place, let pad else { return surface == place }
        switch place {
        case .chat: return pad.talk == .chat
        case .home: return pad.talk == .home
        default: return pad.work.surface == place
        }
    }
    /// Where a place opens from: on the iPad, its own side.
    func place(for surface: Surface) -> WorkspacePath {
        guard let pad, surface != .chat, surface != .home else { return path }
        return pad.work
    }
    func enterPad() {
        guard pad == nil else { return }
        var sides = PadPlaces(path)
        // The window was narrow for a while: the chat beside the work comes back.
        if lastTalk == .chat, path != WorkspacePath(tab: .home, routes: []) { sides.talk = .chat }
        pad = sides
        if let item = viewedArtifact, shows(.document) {
            noteOpenFile(item)
            if let article = currentArticle { nameOpenFile(article) }
        }
    }
    /// One narrow window: the last place touched stays, and the open files wait.
    func leavePad() {
        if let pad { lastTalk = pad.talk }
        pad = nil; sidebarRequested = false
    }

    // MARK: Open files

    func noteOpenFile(_ item: GalleryArtifact) {
        guard pad != nil, !openFiles.contains(where: { $0.id == item.id }) else { return }
        openFiles.append(OpenFile(item: item))
        if openFiles.count > 8 { openFiles.removeFirst() }
    }
    /// The PDF that just opened is the one of this article.
    func nameOpenFile(_ article: LibraryArticle) {
        guard let index = openFiles.firstIndex(where: { $0.id == LibraryModel.documentID(article.key) }) else { return }
        openFiles[index].article = article
        // The library reads its PDF again: a tab must not keep megabytes alive.
        openFiles[index].item.data = nil
    }
    func showFile(_ file: OpenFile) {
        if documentID == file.id, shows(.document) { surface = .document }
        else if let origin = lastDocuments.first(where: { $0.value.artifact.id == file.id })?.key { reopen(origin) }
        else if let article = file.article { Task { await openArticle(article) } }
        else { Task { await openFile(file.item) } }
    }
    func closeFile(_ file: OpenFile) {
        guard let index = openFiles.firstIndex(where: { $0.id == file.id }) else { return }
        openFiles.remove(at: index)
        guard documentID == file.id, shows(.document) else { return }
        if openFiles.isEmpty { returnToDocumentList() } else { showFile(openFiles[min(index, openFiles.count - 1)]) }
    }

    // MARK: Chats in the column

    /// What a chat has to say, from the most pressing to nothing.
    enum ChatSignal: Int, Comparable {
        case quiet, unread, working, failed, waiting
        static func < (left: Self, right: Self) -> Bool { left.rawValue < right.rawValue }
    }
    func signal(of thread: RemoteChatModel.Thread, waiting: Set<String>) -> ChatSignal {
        if waiting.contains(thread.conversationID) { return .waiting }
        if thread.running { return .working }
        guard chatPreferences.isUnread(thread) else { return .quiet }
        return thread.attention?.failure == nil ? .unread : .failed
    }
}
