import Foundation

struct GalleryFilterState {
    /// How the figures are arranged.
    enum Order: String, CaseIterable {
        case folder, date, name
        var label: String { switch self { case .folder: "Par dossier"; case .date: "Par date"; case .name: "Par nom" } }
    }
    static let types = ["Tous", "LaTeX", "PDF", "Figures", "Texte", "Python"]
    var query = ""
    var type = "Tous"
    var favoritesOnly = false
    /// Only what changed in the last seven days.
    var recentOnly = false
    /// Backup copies stay out of the grid unless asked for, as in the Mac gallery.
    var showArchives = false
    var order = Order.folder
    func matches(_ item: GalleryArtifact) -> Bool {
        let kindMatches = type == "Tous" || item.kind == type || (type == "Figures" && item.isFigure)
        let recent = !recentOnly || item.modifiedAt.map { $0 > Date.now.addingTimeInterval(-7 * 86_400) } == true
        return (showArchives || item.archive != true) && (!favoritesOnly || item.favorite == true) && recent && kindMatches
            && (query.isEmpty || item.name.localizedStandardContains(query) || (item.folder ?? "").localizedStandardContains(query))
    }
}

extension GalleryArtifact {
    /// A picture, or a PDF whose name says it is one.
    var isFigure: Bool {
        if isImage { return true }
        guard ext == "pdf" else { return false }
        return (name as NSString).lastPathComponent
            .range(of: "^(fig(ure)?[._ -]?[0-9s]|figure[._ -])", options: [.regularExpression, .caseInsensitive]) != nil
    }
    /// Something to read, as opposed to a script or a setting.
    var isDocument: Bool { !isFigure && ["docx", "tex", "pdf", "md", "txt", "ipynb", "csv", "tsv"].contains(ext) }
    /// « Version 3, 10:42 »: what tells a figure apart from the one of yesterday.
    func age(now: Date = .now) -> String? {
        let moment = modifiedAt.map { AtelierText.moment($0, now: now) }
        guard let versions else { return moment }
        return ["Version \(versions)", moment].compactMap { $0 }.joined(separator: ", ")
    }
}

/// The files of a project, arranged once for the screens that show them.
struct ProjectFiles {
    struct Group: Identifiable { let folder: String; let items: [GalleryArtifact]; var id: String { folder } }
    let all: [GalleryArtifact]
    /// The latest first, without the backup copies.
    let figures: [GalleryArtifact]
    let documents: [GalleryArtifact]
    /// The folders at the root of the project.
    let folders: [String]

    init(_ items: [GalleryArtifact]) {
        all = items
        let current = items.filter { $0.archive != true }.sorted { ($0.modifiedAt ?? .distantPast) > ($1.modifiedAt ?? .distantPast) }
        figures = current.filter(\.isFigure)
        documents = current.filter(\.isDocument)
        folders = Self.children(of: "", in: current)
    }
    static func children(of folder: String, in items: [GalleryArtifact]) -> [String] {
        let start = folder.isEmpty ? "" : folder + "/"
        let names = items.compactMap { item -> String? in
            guard let path = item.folder, path.hasPrefix(start), path.count > start.count else { return nil }
            return path.dropFirst(start.count).split(separator: "/").first.map(String.init)
        }
        return Set(names).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }
    /// What a folder holds: the folders in it, then its own files.
    func content(of folder: String, archives: Bool = false) -> (folders: [String], files: [GalleryArtifact]) {
        let current = archives ? all : all.filter { $0.archive != true }
        return (Self.children(of: folder, in: current),
                current.filter { ($0.folder ?? "") == folder }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending })
    }
    /// Figures by folder, the folder touched last first.
    static func groups(_ figures: [GalleryArtifact]) -> [Group] {
        var order: [String] = [], items: [String: [GalleryArtifact]] = [:]
        for figure in figures {
            let folder = figure.folder ?? ""
            if items[folder] == nil { order.append(folder) }
            items[folder, default: []].append(figure)
        }
        return order.map { Group(folder: $0, items: items[$0] ?? []) }
    }
}
