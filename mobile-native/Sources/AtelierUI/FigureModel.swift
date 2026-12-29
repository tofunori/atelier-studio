import SwiftUI

/// One remark on a figure: a point, or a zone when it has a size.
struct FigureMark: Identifiable, Equatable {
    var id = UUID()
    let number: Int
    /// Fractions of the figure, from its top left corner.
    var rect: CGRect
    var text = ""
    var isZone: Bool { rect.width > 0 && rect.height > 0 }
    var name: String { (isZone ? "Zone " : "Point ") + "\(number)" }
    var said: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    /// « cadre x 62–78 %, y 40–55 % », in the words the Mac uses with the agents.
    var place: String {
        func percent(_ value: CGFloat) -> Int { Int((value * 100).rounded()) }
        return isZone
            ? "cadre x \(percent(rect.minX))–\(percent(rect.maxX)) %, y \(percent(rect.minY))–\(percent(rect.maxY)) %"
            : "point x \(percent(rect.minX)) %, y \(percent(rect.minY)) %"
    }
    /// The zone between two touches, kept inside the figure. `nil` when it is too small to be one.
    static func zone(from start: CGPoint, to end: CGPoint, in size: CGSize) -> CGRect? {
        guard size.width > 0, size.height > 0 else { return nil }
        func unit(_ value: CGFloat, _ side: CGFloat) -> CGFloat { min(1, max(0, value / side)) }
        let x1 = unit(start.x, size.width), x2 = unit(end.x, size.width), y1 = unit(start.y, size.height), y2 = unit(end.y, size.height)
        guard abs(x2 - x1) > 0.01, abs(y2 - y1) > 0.01 else { return nil }
        return CGRect(x: min(x1, x2), y: min(y1, y2), width: abs(x2 - x1), height: abs(y2 - y1))
    }
}

/// What was asked on one version of a figure. The Mac keeps it with that version.
struct FigureRemarks {
    let fileID: String
    let hash: String
    let marks: [FigureMark]
}

/// The figure on screen: its versions, and what the person points at on it.
@MainActor @Observable final class FigureModel {
    struct Version: Decodable, Identifiable, Equatable {
        let version: Int
        let hash: String
        let created: Double
        let notes: [String]
        var id: Int { version }
        var date: Date { Date(timeIntervalSince1970: created / 1000) }
    }
    struct Script: Decodable, Equatable { let fileId: String; let name: String }
    struct History: Decodable { let versions: [Version]; let current: Int?; let script: Script? }

    private(set) var item: GalleryArtifact?
    /// The latest first.
    private(set) var versions: [Version] = []
    private(set) var current: Int?
    private(set) var script: Script?
    /// The version on screen. `nil`: the file as it is.
    var shown: Int?
    var marks: [FigureMark] = []
    /// The mark one is writing about.
    var active: UUID?
    var text = ""
    /// Send to a new chat even when one is open on this project.
    var prefersNewChat = false
    var problem: String?
    private(set) var restoring = false
    private(set) var pictures: [String: Data] = [:]
    @ObservationIgnored private var request = UUID()

    /// Another figure starts blank; the same one keeps its marks.
    func adopt(_ next: GalleryArtifact) {
        defer { item = next }
        guard item?.id != next.id else { return }
        request = UUID()
        versions = []; current = nil; script = nil; shown = nil; pictures = [:]; problem = nil; prefersNewChat = false
        clear()
    }
    func clear() { marks = []; active = nil; text = "" }
    func apply(_ history: History) {
        versions = history.versions.sorted { $0.version > $1.version }
        current = history.current; script = history.script
        if let shown, !versions.contains(where: { $0.version == shown }) { self.shown = nil }
    }
    func version(_ number: Int?) -> Version? { versions.first { $0.version == (number ?? current) } }
    /// An older version is on screen.
    var older: Version? { shown.flatMap { $0 == current ? nil : version($0) } }

    // MARK: The Mac

    func load(using gallery: GalleryModel) async {
        guard let item, let id = item.fileID, gallery.hasAddress else { return }
        let asked = UUID(); request = asked
        do {
            let history = try JSONDecoder().decode(History.self, from: await gallery.chatRequest(["figure", id]))
            guard request == asked else { return }
            apply(history)
        } catch {
            // A Mac without the history shows the figure alone.
        }
    }
    /// The bytes of a version, kept while the figure is open.
    func picture(_ version: Version, using gallery: GalleryModel) async throws -> Data {
        if let data = pictures[version.hash] { return data }
        guard let item, let id = item.fileID else { throw GalleryModel.GalleryError.missingFile }
        let data = try await gallery.chatRequest(["figure", id, "version", version.hash], timeout: 40)
        guard self.item?.id == item.id else { throw CancellationError() }
        if pictures.count >= 6, let oldest = pictures.keys.first { pictures[oldest] = nil }
        pictures[version.hash] = data
        return data
    }
    func keep(_ data: Data, for hash: String) { pictures[hash] = data }
    func restore(_ version: Version, using gallery: GalleryModel) async -> Bool {
        guard !restoring, let id = item?.fileID else { return false }
        restoring = true; problem = nil
        defer { restoring = false }
        do {
            let history = try JSONDecoder().decode(History.self, from: await gallery.chatRequest(["figure", id, "restore"], body: ["hash": version.hash]))
            shown = nil
            apply(history)
            return true
        } catch { problem = error.localizedDescription; return false }
    }

    // MARK: Marks

    func add(_ rect: CGRect) {
        // A mark without a word moves instead of piling up.
        if let index = marks.firstIndex(where: { $0.id == active }), marks[index].said.isEmpty { marks[index].rect = rect; return }
        dropSilent()
        let mark = FigureMark(number: (marks.map(\.number).max() ?? 0) + 1, rect: rect)
        marks.append(mark); active = mark.id
    }
    func move(_ id: UUID, to rect: CGRect) {
        if let index = marks.firstIndex(where: { $0.id == id }) { marks[index].rect = rect }
    }
    func remove(_ id: UUID) {
        marks.removeAll { $0.id == id }
        if active == id { active = nil }
    }
    /// Leaves the mark one was writing about. Without a word it only stays
    /// if the general sentence can speak for it.
    func finish() { active = nil; if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { dropSilent() } }
    private func dropSilent() { marks.removeAll { $0.said.isEmpty && $0.id != active } }

    // MARK: What is sent

    var ready: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || marks.contains { !$0.said.isEmpty } }
    /// Readable by the person as much as by the assistant.
    var message: String {
        let general = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let kept = general.isEmpty ? marks.filter { !$0.said.isEmpty } : marks
        var parts: [String] = []
        if !general.isEmpty { parts.append(general) }
        if !kept.isEmpty { parts.append(kept.map { "\($0.number). " + ($0.said.isEmpty ? $0.place : "\($0.said) (\($0.place))") }.joined(separator: "\n")) }
        var frame: [String] = []
        if let older { frame.append("À partir de la version \(older.version) de la figure.") }
        if !kept.isEmpty { frame.append("Positions en % de la figure, depuis le coin en haut à gauche.") }
        if !frame.isEmpty { parts.append(frame.joined(separator: " ")) }
        return parts.joined(separator: "\n\n")
    }
    /// The figure as it goes to the chat: the file, or the older version one looks at.
    var attachment: GalleryArtifact? {
        guard var file = item else { return nil }
        if let older, let data = pictures[older.hash] {
            file = GalleryArtifact(name: "\(file.stem)-v\(older.version).\(file.ext)", data: data, projectID: file.projectID, size: data.count)
        }
        if marks.count == 1, let mark = marks.first, mark.isZone {
            file.annotationRegion = FigureRegion(x: mark.rect.minX, y: mark.rect.minY, width: mark.rect.width, height: mark.rect.height)
        }
        return file
    }
    var remarks: FigureRemarks? {
        guard let id = item?.fileID, let version = version(shown) else { return nil }
        let kept = marks.filter { !$0.said.isEmpty }
        return kept.isEmpty ? nil : FigureRemarks(fileID: id, hash: version.hash, marks: kept)
    }
}

extension WorkspaceModel {
    /// A figure is on the document screen.
    var showsFigure: Bool { image != nil && viewedArtifact != nil }

    /// The open chat when it is about the same project, else a new one.
    func figureChat(for item: GalleryArtifact) -> RemoteChatModel.Thread? {
        guard let thread = chat.selected, let project = item.projectID, thread.projectId == project else { return nil }
        return chat.threads.first { $0.id == thread.id } ?? thread
    }
    /// Sends what was pointed at, or keeps it ready until the Mac can take it.
    func sendFigure() {
        guard figure.ready, let item = figure.item, let file = figure.attachment else { return }
        let text = figure.message, remarks = figure.remarks
        if !figure.prefersNewChat, let thread = figureChat(for: item) {
            chat.enqueue(text: text, files: [file])
            figure.clear()
            openChat(thread)
            Task {
                await keepOnMac(remarks)
                if !macSleeps { await chat.deliverPrepared(using: gallery, automatic: true, workspace: self) }
            }
        } else {
            startNewChat(text: text, files: [file], project: item.projectID)
            newChat.remarks = remarks
            figure.clear()
        }
    }
    /// The Mac shows these remarks on that version, in its own viewer too.
    func keepOnMac(_ remarks: FigureRemarks?) async {
        guard let remarks, !chat.isPreview else { return }
        let notes: [[String: Any]] = remarks.marks.map {
            ["text": $0.said, "x": Double($0.rect.minX), "y": Double($0.rect.minY), "w": Double($0.rect.width), "h": Double($0.rect.height)]
        }
        _ = try? await gallery.chatRequest(["figure", remarks.fileID, "notes"], body: ["hash": remarks.hash, "notes": notes])
    }
    /// Shows the figure again once an answer has redrawn it.
    func refreshFigure(force: Bool = false) async {
        guard showsFigure, let item = viewedArtifact, item.fileID != nil, !chat.isPreview else { return }
        let before = figure.version(nil)?.hash
        await figure.load(using: gallery)
        guard viewedArtifact?.id == item.id, force || (before != nil && figure.version(nil)?.hash != before) else { return }
        gallery.invalidate(item)
        do {
            let drawn = try await gallery.drawing(item)
            let data = if let drawn { drawn } else { try await gallery.contents(item) }
            guard viewedArtifact?.id == item.id, let picture = UIImage(data: data) else { return }
            image = picture; documentBytes = data
        } catch { figure.problem = error.localizedDescription }
        if gallery.selectedProject == item.projectID { await gallery.refresh() }
    }
}
