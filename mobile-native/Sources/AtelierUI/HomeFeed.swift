import SwiftUI

/// What this phone knows about each chat: read until when, pinned, archived.
@MainActor @Observable final class ChatPreferences {
    struct Settings: Codable, Equatable {
        /// The first launch of the home screen: older answers are not « unread ».
        var since: Date
        var readAt: [String: Date] = [:]
        var pinned: Set<String> = []
        /// Hidden until something new happens in the chat.
        var archivedAt: [String: Date] = [:]
        /// The starred models, by assistant. Optional: older preferences have none.
        var favoriteModels: [String: Set<String>]?
    }
    var settings: Settings { didSet { if settings != oldValue { save() } } }
    @ObservationIgnored private let defaults: UserDefaults
    private static let key = "atelier.chats.v1"
    init(defaults: UserDefaults = .standard, now: Date = .now) {
        self.defaults = defaults
        settings = defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(Settings.self, from: $0) } ?? Settings(since: now)
        if defaults.data(forKey: Self.key) == nil { save() }
    }
    private func save() {
        if let data = try? JSONEncoder().encode(settings) { defaults.set(data, forKey: Self.key) }
    }
    func markRead(_ id: String, at date: Date = .now) {
        // Looking again at a chat already read must not rewrite the preferences.
        if let known = settings.readAt[id], known >= date { return }
        settings.readAt[id] = date
    }
    func markUnread(_ thread: RemoteChatModel.Thread) {
        settings.readAt[thread.conversationID] = (thread.repliedAt ?? .now).addingTimeInterval(-1)
    }
    func isUnread(_ thread: RemoteChatModel.Thread) -> Bool {
        guard let replied = thread.repliedAt else { return false }
        return replied > (settings.readAt[thread.conversationID] ?? settings.since)
    }
    func setPinned(_ id: String, _ on: Bool) { if on { settings.pinned.insert(id) } else { settings.pinned.remove(id) } }
    func archive(_ id: String, at date: Date = .now) { settings.archivedAt[id] = date; settings.pinned.remove(id) }
    func unarchive(_ id: String) { settings.archivedAt[id] = nil }
    func favoriteModels(of assistant: String) -> Set<String> { settings.favoriteModels?[assistant] ?? [] }
    func isFavorite(_ model: String, of assistant: String) -> Bool { favoriteModels(of: assistant).contains(RemoteChatModel.Provider.base(model)) }
    func setFavorite(_ model: String, of assistant: String, _ on: Bool) {
        var models = favoriteModels(of: assistant)
        if on { models.insert(RemoteChatModel.Provider.base(model)) } else { models.remove(RemoteChatModel.Provider.base(model)) }
        settings.favoriteModels = (settings.favoriteModels ?? [:]).merging([assistant: models]) { _, new in new }
    }
    func isArchived(_ thread: RemoteChatModel.Thread) -> Bool {
        guard let date = settings.archivedAt[thread.conversationID] else { return false }
        return (thread.lastActivity ?? .distantPast) <= date
    }
}

extension RemoteChatModel.Thread {
    var repliedAt: Date? { attention?.repliedAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var lastActivity: Date? {
        [repliedAt, SidebarProjectPreferences.date(updatedAt)].compactMap { $0 }.max()
    }
    var running: Bool { status == "running" }
}

/// A Word or LaTeX document an assistant changed and nobody has reviewed yet.
struct DocumentReviewNotice: Codable, Equatable, Identifiable, Sendable {
    let fileId: String
    let projectId: String?
    let name: String
    let count: Int
    let agent: String?
    let at: Double?
    var id: String { fileId }
    var words: String { AtelierText.count(count, "modification", "modifications") + " à relire" }
}

/// The home screen, computed from what the Mac says: what waits for an answer,
/// what is running, and the latest chats.
struct HomeFeed: Equatable {
    struct Waiting: Identifiable, Equatable {
        enum Kind: Equatable { case request(ChatRequest), paused, review(DocumentReviewNotice) }
        let kind: Kind
        let thread: RemoteChatModel.Thread?
        /// Seconds since 1970, for the order.
        let at: Double
        var asks: Bool { if case .request = kind { return true } else { return false } }
        var id: String {
            switch kind {
            case .request(let request): "request:" + request.requestId
            case .paused: "paused:" + (thread?.id ?? "")
            case .review(let review): "review:" + review.fileId
            }
        }
    }
    var waiting: [Waiting] = []
    var working: [RemoteChatModel.Thread] = []
    var recent: [RemoteChatModel.Thread] = []

    @MainActor static func make(threads: [RemoteChatModel.Thread], conversations: [RemoteChatModel.Thread], reviews: [DocumentReviewNotice],
                                answered: Set<String>, preferences: ChatPreferences, project: String? = nil, hidden: Set<String> = [], folders: Set<String> = [], limit: Int = 12) -> HomeFeed {
        var feed = HomeFeed()
        /// A chat without a project works in a folder of its own.
        func place(_ thread: RemoteChatModel.Thread) -> String { thread.projectId.map { folders.contains($0) ? "" : $0 } ?? "" }
        feed.waiting = pending(threads: threads, reviews: reviews, answered: answered)
        let asking = Set(threads.filter { !($0.attention?.requests ?? []).allSatisfy { answered.contains($0.requestId) } }.map(\.conversationID))
        feed.working = conversations.filter { $0.running && !asking.contains($0.conversationID) && $0.parentId == nil }
        let busy = Set(feed.working.map(\.conversationID))
        let quiet = conversations.filter { thread in
            thread.parentId == nil && !busy.contains(thread.conversationID) && !preferences.isArchived(thread)
                && (project.map { $0 == place(thread) } ?? !hidden.contains(place(thread)))
        }
        let pinned = quiet.filter { preferences.settings.pinned.contains($0.conversationID) }
        let others = quiet.filter { !preferences.settings.pinned.contains($0.conversationID) }
        feed.recent = pinned.newestFirst() + others.newestFirst().prefix(max(0, limit - pinned.count))
        return feed
    }
    /// What waits for an answer, alone: the bar under the screens asks for
    /// nothing else, and need not sort every chat to know.
    static func pending(threads: [RemoteChatModel.Thread], reviews: [DocumentReviewNotice], answered: Set<String>) -> [Waiting] {
        var waiting: [Waiting] = []
        var requests: [String: Waiting] = [:]
        for thread in threads {
            for request in thread.attention?.requests ?? [] where !answered.contains(request.requestId) {
                // A specialist's request also shows in the chat that called it: keep that one.
                if requests[request.requestId]?.thread?.parentId == nil, requests[request.requestId] != nil { continue }
                requests[request.requestId] = Waiting(kind: .request(request), thread: thread, at: (request.at ?? 0) / 1000)
            }
            if thread.attention?.paused == true {
                waiting.append(Waiting(kind: .paused, thread: thread, at: thread.repliedAt?.timeIntervalSince1970 ?? 0))
            }
        }
        waiting += requests.values
        waiting += reviews.map { Waiting(kind: .review($0), thread: nil, at: ($0.at ?? 0) / 1000) }
        // An assistant stopped on a question comes first, then what can wait.
        waiting.sort { left, right in
            let ranks = (rank(left), rank(right))
            return ranks.0 == ranks.1 ? (left.at, left.id) < (right.at, right.id) : ranks.0 < ranks.1
        }
        return waiting
    }
    private static func rank(_ item: Waiting) -> Int {
        switch item.kind { case .request: 0; case .paused: 1; case .review: 2 }
    }
}

/// Reads what the home screen shows while it is visible, and keeps the last
/// copy so the app opens on something even when the Mac sleeps.
@MainActor @Observable final class HomeModel {
    enum Reach { case unknown, live, asleep }
    var reviews: [DocumentReviewNotice] = []
    var reach: Reach = .unknown
    /// The Mac does not answer because Tailscale is off on this device.
    var tailscaleOff = false
    /// The last time the Mac answered.
    var seenAt: Date?
    var calculations = CalculationsModel()
    /// Project shown in « Chats récents », `nil` for all of them.
    var project: String?
    /// The request open on the home screen; the first one when `nil`.
    var opened: String?
    var showsAll = false
    /// An answer the Mac refused, by request.
    var failures: [String: String] = [:]
    var answering: Set<String> = []
    /// Something asked from a list did not work: said once, in a window.
    var failure: String?
    @ObservationIgnored private var reviewsMissing: UUID?
    @ObservationIgnored private var lastReviews = Date.distantPast
    @ObservationIgnored private var lastRuns = Date.distantPast
    @ObservationIgnored private var lastCopy: Copy?

    struct Copy: Codable, Sendable {
        struct Project: Codable, Equatable, Sendable { let id: String; let name: String }
        var threads: [RemoteChatModel.Thread]
        var projects: [Project]
        var at: Date
        /// The assistants and their models, and when the Mac gave them.
        var assistants: RemoteChatModel.ProviderList?
        var assistantsAt: Date?
    }
    nonisolated static let file = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("home.json")

    /// Another Mac, or none: nothing read before holds.
    func connected() {
        reviews = []; reach = .unknown; tailscaleOff = false; calculations = CalculationsModel()
        project = nil; opened = nil; failures = [:]
        lastReviews = .distantPast; lastRuns = .distantPast
        lastCopy = nil
    }
    /// One copy after the other, away from the screen.
    private nonisolated static let writing = DispatchQueue(label: "atelier.home.copy", qos: .utility)
    nonisolated static func discardCopy() { writing.async { try? FileManager.default.removeItem(at: file) } }
    private nonisolated static func write(_ copy: Copy, to file: URL) {
        writing.async {
            guard let data = try? JSONEncoder().encode(copy) else { return }
            try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }
    /// Returns once every copy asked for is on disk.
    nonisolated static func written() { writing.sync {} }
    /// What was on screen last time, without what only a live Mac can answer.
    func restore(into workspace: WorkspaceModel, from file: URL = HomeModel.file) {
        guard workspace.chat.threads.isEmpty, workspace.gallery.connected,
              let data = try? Data(contentsOf: file), let copy = try? JSONDecoder().decode(Copy.self, from: data) else { return }
        workspace.chat.threads = copy.threads
        if workspace.gallery.projects.isEmpty { workspace.gallery.projects = copy.projects.map { .init(projectId: $0.id, name: $0.name) } }
        if let assistants = copy.assistants { workspace.chat.restore(assistants, at: copy.assistantsAt) }
        seenAt = copy.at
    }
    func save(_ workspace: WorkspaceModel, to file: URL = HomeModel.file) {
        var threads = workspace.chat.threads
        for index in threads.indices {
            threads[index].attention?.requests = []
            threads[index].attention?.step = nil
        }
        let projects = workspace.gallery.projects.map { Copy.Project(id: $0.id, name: $0.name) }
        let chat = workspace.chat, assistants = RemoteChatModel.ProviderList(providers: chat.providers, accepts: chat.accepts)
        let copy = Copy(threads: threads, projects: projects, at: seenAt ?? .now,
                        assistants: chat.providers.isEmpty ? nil : assistants, assistantsAt: chat.providersAt)
        // The step of a running chat changes every few seconds, and is not kept.
        if let last = lastCopy, copy.at.timeIntervalSince(last.at) < 60, last.threads == copy.threads,
           last.projects == copy.projects, last.assistantsAt == copy.assistantsAt { return }
        lastCopy = copy
        Self.write(copy, to: file)
    }

    /// One reading. Chats every time, documents and computations less often.
    func refresh(_ workspace: WorkspaceModel, now: Date = .now, everything: Bool = false) async {
        guard workspace.gallery.connected, !workspace.chat.isPreview else { return }
        do {
            let before = workspace.chat.threads
            try await workspace.chat.refreshThreads(using: workspace.gallery)
            if workspace.gallery.projects.isEmpty || everything { try await workspace.gallery.loadProjects() }
            reach = .live; tailscaleOff = false; seenAt = now
            if workspace.chat.threads != before { save(workspace) }
            // Asked again each time it is missing: a phone that woke before the
            // Mac used to stay without any model until the app was closed.
            Task { await refreshAssistants(workspace, now: now) }
        } catch is CancellationError { return }
        catch {
            guard !Task.isCancelled, (error as? URLError)?.code != .cancelled else { return }
            if case GalleryModel.GalleryError.server(401) = error { workspace.chat.connection = .associationRequired }
            tailscaleOff = Tailnet.isOff(for: workspace.gallery.macHost)
            reach = .asleep
            return
        }
        if everything || now.timeIntervalSince(lastReviews) > 20 { lastReviews = now; await refreshReviews(workspace.gallery) }
        if everything || now.timeIntervalSince(lastRuns) > 60 {
            lastRuns = now
            // The clusters answer slowly, and are asked no more than once a
            // minute: the list of chats never waits for them.
            Task { await calculations.refresh(using: workspace.gallery) }
        }
    }
    private func refreshAssistants(_ workspace: WorkspaceModel, now: Date) async {
        let chat = workspace.chat, before = chat.providersAt
        try? await chat.refreshProviders(using: workspace.gallery, olderThan: 600, now: now)
        if chat.providersAt != before { save(workspace) }
    }
    private func refreshReviews(_ gallery: GalleryModel) async {
        guard reviewsMissing != gallery.connectionRevision else { return }
        struct Reply: Decodable { let reviews: [DocumentReviewNotice] }
        do {
            let reply = try JSONDecoder().decode(Reply.self, from: await gallery.chatRequest(["reviews"]))
            if reviews != reply.reviews { reviews = reply.reviews }
        } catch GalleryModel.GalleryError.server(404) { reviewsMissing = gallery.connectionRevision }
        catch {}
    }
    /// Answers a request from the home screen; the chat stays closed.
    func respond(_ request: ChatRequest, in thread: RemoteChatModel.Thread, with response: [String: any Sendable], workspace: WorkspaceModel) async {
        guard answering.insert(request.requestId).inserted else { return }
        failures[request.requestId] = nil
        defer { answering.remove(request.requestId) }
        do {
            try await workspace.chat.respond(to: request.requestId, in: request.forThreadId ?? thread.id, with: response, using: workspace.gallery)
            if opened == "request:" + request.requestId { opened = nil }
            // The plan is accepted: the chat goes back to work with its usual permissions.
            if request.isPlan, request.approves(response) { workspace.chat.leavePlan(thread.conversationID) }
        } catch is CancellationError {}
        catch { failures[request.requestId] = error.localizedDescription }
    }
}
