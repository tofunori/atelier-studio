import Foundation

/// What the gallery of a project shows. The files that answer are those of one
/// of the formats, of one of the statuses, in the folder or below it.
struct GalleryFilterState: Equatable {
    enum Order: String, CaseIterable {
        case recent, name, folder
        var label: String { switch self { case .recent: "Récents"; case .name: "Nom"; case .folder: "Dossier" } }
    }
    enum Look: String { case grid, list }
    /// Identifiers of formats. Empty: all of them.
    var formats: Set<String> = []
    var statuses: Set<FileStatus> = []
    var favorites = false
    /// Path from the root of the project. Empty: the whole project.
    var folder = ""
    /// Backup copies stay out unless asked for, as in the Mac's gallery.
    var archives = false

    /// How many filters are set. The folder has its own line.
    var count: Int { formats.count + statuses.count + (favorites ? 1 : 0) + (archives ? 1 : 0) }

    func matches(_ item: GalleryArtifact) -> Bool {
        guard archives || item.archive != true, !favorites || item.favorite == true, holds(item) else { return false }
        guard statuses.isEmpty || item.status.map(statuses.contains) == true else { return false }
        return formats.isEmpty || formats.contains(item.format.id)
    }
    /// In the folder, or below it.
    func holds(_ item: GalleryArtifact) -> Bool {
        guard !folder.isEmpty else { return true }
        let place = item.folder ?? ""
        return place == folder || place.hasPrefix(folder + "/")
    }

    mutating func clear() { self = GalleryFilterState(folder: folder) }
    mutating func toggle(_ format: String) { formats.formSymmetricDifference([format]) }
    mutating func toggle(_ status: FileStatus) { statuses.formSymmetricDifference([status]) }
    /// A whole family at once: all of its formats, or none.
    mutating func toggle(all family: [String]) {
        if formats.isSuperset(of: family) { formats.subtract(family) } else { formats.formUnion(family) }
    }
    mutating func apply(_ view: SavedView) {
        formats = view.formats; statuses = view.statuses; favorites = view.favorites; archives = false
        if !view.folder.isEmpty { folder = view.folder }
    }
    func shows(_ view: SavedView) -> Bool {
        formats == view.formats && statuses == view.statuses && favorites == view.favorites && (view.folder.isEmpty || view.folder == folder)
    }
}

/// Filters under a name: those of the Mac, and those kept on this device.
struct SavedView: Codable, Identifiable, Equatable {
    let id: String
    let label: String
    var formats: Set<String> = []
    var statuses: Set<FileStatus> = []
    var favorites = false
    var folder = ""
    /// Kept here, and so forgotten here.
    var own = false

    static let common: [SavedView] = [
        .init(id: "figures", label: "Figures", formats: ["png", "svg", "pdf"]),
        .init(id: "sources", label: "Sources", formats: ["tex", "py", "ipynb", "jl"]),
        .init(id: "interactive", label: "Interactif", formats: ["html"])
    ]

    private static func key(_ project: String) -> String { "atelier.gallery.views." + project }
    static func kept(for project: String, in defaults: UserDefaults = .standard) -> [SavedView] {
        defaults.data(forKey: key(project)).flatMap { try? JSONDecoder().decode([SavedView].self, from: $0) } ?? []
    }
    static func keep(_ views: [SavedView], for project: String, in defaults: UserDefaults = .standard) {
        if views.isEmpty { defaults.removeObject(forKey: key(project)) }
        else if let data = try? JSONEncoder().encode(views) { defaults.set(data, forKey: key(project)) }
    }
}

/// The files of a project, arranged once for the screens that show them.
struct ProjectFiles {
    struct Folder: Identifiable, Equatable {
        let path: String
        /// Files in it and below it.
        let count: Int
        let children: [Folder]
        var id: String { path }
        var name: String { (path as NSString).lastPathComponent }
    }
    /// Changes with the files.
    let stamp = UUID()
    /// The latest first, backup copies included.
    let all: [GalleryArtifact]
    let archived: Int
    /// Without the backup copies.
    let total: Int
    let favorites: Int
    let statuses: [FileStatus: Int]
    /// The folders at the root, each with its own.
    let folders: [Folder]

    init(_ items: [GalleryArtifact]) {
        all = items.sorted { ($0.modifiedAt ?? .distantPast) > ($1.modifiedAt ?? .distantPast) }
        var archived = 0, favorites = 0, statuses: [FileStatus: Int] = [:], places: [String: Int] = [:]
        for item in items {
            if item.archive == true { archived += 1; continue }
            if item.favorite == true { favorites += 1 }
            if let status = item.status { statuses[status, default: 0] += 1 }
            places[item.folder ?? "", default: 0] += 1
        }
        self.archived = archived; self.favorites = favorites; self.statuses = statuses
        total = items.count - archived
        folders = Self.tree(places)
    }
    private static func tree(_ places: [String: Int]) -> [Folder] {
        var counts: [String: Int] = [:], children: [String: Set<String>] = [:]
        for (place, count) in places where !place.isEmpty {
            var path = "", parent = ""
            for part in place.split(separator: "/") {
                path = path.isEmpty ? String(part) : path + "/" + part
                counts[path, default: 0] += count
                children[parent, default: []].insert(path)
                parent = path
            }
        }
        func below(_ parent: String) -> [Folder] {
            (children[parent] ?? []).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
                .map { Folder(path: $0, count: counts[$0] ?? 0, children: below($0)) }
        }
        return below("")
    }
}

/// Files under one heading: a time, or a folder.
struct GallerySection: Identifiable {
    let title: String
    let items: [GalleryArtifact]
    var id: String { title }

    static func arrange(_ items: [GalleryArtifact], by order: GalleryFilterState.Order, now: Date = .now, calendar: Calendar = .current) -> [GallerySection] {
        guard !items.isEmpty else { return [] }
        if order == .name {
            return [GallerySection(title: "", items: items.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending })]
        }
        var titles: [String] = [], groups: [String: [GalleryArtifact]] = [:]
        for item in items {
            let title = order == .folder ? place(item) : time(item.modifiedAt, now: now, calendar: calendar)
            if groups[title] == nil { titles.append(title) }
            groups[title, default: []].append(item)
        }
        return titles.map { GallerySection(title: $0, items: groups[$0] ?? []) }
    }
    private static func place(_ item: GalleryArtifact) -> String {
        guard let folder = item.folder, !folder.isEmpty else { return "Racine du projet" }
        return folder
    }
    /// « Aujourd’hui », « Cette semaine », « Plus tôt en décembre », « Novembre », « Mai 2025 ».
    static func time(_ date: Date?, now: Date, calendar: Calendar) -> String {
        guard let date else { return "Sans date" }
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0
        if days <= 0 { return "Aujourd’hui" }
        if days < 7 { return "Cette semaine" }
        let style = Date.FormatStyle(locale: AtelierText.locale, calendar: calendar, timeZone: calendar.timeZone)
        let month = date.formatted(style.month(.wide))
        let name = month.capitalizedFirst
        let then = calendar.dateComponents([.year, .month], from: date), today = calendar.dateComponents([.year, .month], from: now)
        guard then.year == today.year else { return "\(name) \(then.year ?? 0)" }
        return then.month == today.month ? "Plus tôt en \(month)" : name
    }
}

/// What the gallery shows, worked out once for each change of the files or of
/// the filters: a project can hold thousands of files.
@MainActor final class GalleryShelf {
    struct Count: Identifiable { let format: FileFormat; let count: Int; var id: String { format.id } }
    struct Content {
        var sections: [GallerySection] = []
        var count = 0
        /// The formats of the folder, whatever the other filters.
        var formats: [Count] = []
    }
    private struct Key: Equatable {
        let files: UUID; let filter: GalleryFilterState; let order: GalleryFilterState.Order; let day: Date
    }
    private var key: Key?
    private var content = Content()

    func content(of files: ProjectFiles, filter: GalleryFilterState, order: GalleryFilterState.Order, now: Date = .now) -> Content {
        let key = Key(files: files.stamp, filter: filter, order: order, day: Calendar.current.startOfDay(for: now))
        if key != self.key { self.key = key; content = Self.make(files, filter: filter, order: order, now: now) }
        return content
    }
    static func make(_ files: ProjectFiles, filter: GalleryFilterState, order: GalleryFilterState.Order, now: Date = .now) -> Content {
        let shown = files.all.filter(filter.matches)
        var counts: [FileFormat: Int] = [:]
        for item in files.all where (filter.archives || item.archive != true) && filter.holds(item) { counts[item.format, default: 0] += 1 }
        // A format one chose stays in sight, even where the folder has none.
        for id in filter.formats where !counts.keys.contains(where: { $0.id == id }) { counts[.of(id)] = 0 }
        let formats = counts.map { Count(format: $0.key, count: $0.value) }.sorted {
            if $0.format.rank != $1.format.rank { return $0.format.rank < $1.format.rank }
            return $0.count == $1.count ? $0.id < $1.id : $0.count > $1.count
        }
        return Content(sections: GallerySection.arrange(shown, by: order, now: now), count: shown.count, formats: formats)
    }
}
