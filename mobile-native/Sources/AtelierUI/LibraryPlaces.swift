import Foundation

/// Where one looks at articles: a view of the whole library, a collection, or a group.
enum LibraryPlace: Hashable {
    case all, reading, annotated, favorites
    case collection(Int), group(Int)

    /// The four views of the library, as on the Mac.
    static let views: [LibraryPlace] = [.all, .reading, .annotated, .favorites]
    var symbol: String {
        switch self {
        case .all: "books.vertical"
        case .reading: "book"
        case .annotated: "highlighter"
        case .favorites: "star"
        case .collection: "folder"
        case .group: "person.2"
        }
    }
}

/// The collections as a tree. Each one counts its articles and those of its
/// subcollections, once each.
struct LibraryTree {
    struct Folder: Identifiable {
        let place: LibraryPlace
        let name: String
        var collection: LibraryCollection?
        /// Followed as a reading plan, or a step of one.
        var planned = false
        var children: [Folder] = []
        /// Its articles and those of its subcollections.
        var keys: Set<String> = []
        var read = 0
        var id: LibraryPlace { place }
        var count: Int { keys.count }
        /// « 214 », or how far one is in a plan: « 12 sur 40 ».
        var tally: String { planned ? "\(read) sur \(count)" : LibraryTree.number(count) }
    }
    private(set) var collections: [Folder] = []
    private(set) var groups: [Folder] = []
    private var index: [LibraryPlace: Folder] = [:]
    private var parents: [LibraryPlace: LibraryPlace] = [:]

    init() {}
    init(articles: [LibraryArticle], collections all: [LibraryCollection], libraries: [LibraryRoot]) {
        let known = Set(all.map(\.id))
        // A collection that would hold itself, in a damaged library, stays at the top.
        var above: [Int: Int] = [:]
        for collection in all {
            guard let parent = collection.parent, known.contains(parent) else { continue }
            var step: Int? = parent, loops = false
            while let here = step { if here == collection.id { loops = true; break }; step = above[here] }
            if !loops { above[collection.id] = parent }
        }
        var below: [Int: [LibraryCollection]] = [:]
        for collection in all { if let parent = above[collection.id] { below[parent, default: []].append(collection) } }
        var filed: [Int: Set<String>] = [:]
        for article in articles { for id in article.collections ?? [] { filed[id, default: []].insert(article.key) } }
        let read = Set(articles.filter { $0.read == true }.map(\.key))

        func grow(_ collection: LibraryCollection, planned: Bool) -> Folder {
            var folder = Folder(place: .collection(collection.id), name: collection.name, collection: collection, planned: planned || collection.followed == true)
            folder.children = Self.sorted((below[collection.id] ?? []).map { grow($0, planned: folder.planned) })
            folder.keys = folder.children.reduce(into: filed[collection.id] ?? []) { $0.formUnion($1.keys) }
            folder.read = folder.keys.intersection(read).count
            return folder
        }
        let shared = Set(libraries.filter(\.group).map(\.id))
        let tops = all.filter { above[$0.id] == nil }
        collections = Self.sorted(tops.filter { !shared.contains($0.library ?? 0) }.map { grow($0, planned: false) })
        groups = Self.sorted(libraries.filter(\.group).map { root in
            var group = Folder(place: .group(root.id), name: root.name)
            group.children = Self.sorted(tops.filter { $0.library == root.id }.map { grow($0, planned: false) })
            group.keys = Set(articles.filter { $0.library == root.id }.map(\.key)).union(group.children.reduce(into: Set<String>()) { $0.formUnion($1.keys) })
            group.read = group.keys.intersection(read).count
            return group
        })
        for folder in collections + groups { note(folder, in: nil) }
    }
    private mutating func note(_ folder: Folder, in parent: LibraryPlace?) {
        index[folder.place] = folder
        if let parent { parents[folder.place] = parent }
        for child in folder.children { note(child, in: folder.place) }
    }

    func folder(_ place: LibraryPlace) -> Folder? { index[place] }
    func parent(of place: LibraryPlace) -> Folder? { parents[place].flatMap { index[$0] } }
    /// What holds it, from the nearest to the top.
    func above(_ place: LibraryPlace) -> [LibraryPlace] {
        var way: [LibraryPlace] = [], here = place
        while let parent = parents[here] { way.append(parent); here = parent }
        return way
    }
    /// Where an article can be filed: the collections of its own library.
    func folders(for article: LibraryArticle) -> [Folder] {
        groups.first { $0.place == .group(article.library ?? 0) }?.children ?? collections
    }
    /// Those whose name holds the words, wherever they are, with where they are.
    static func named(_ words: [String], in folders: [Folder]) -> [Folder] {
        folders.flatMap { folder in (SearchModel.fold(folder.name).holds(words) ? [folder] : []) + named(words, in: folder.children) }
    }

    private static func sorted(_ folders: [Folder]) -> [Folder] { folders.sorted { order($0.name, $1.name) == .orderedAscending } }
    /// The natural order of names: « 2 » before « 10 », « É » with « E ».
    static func order(_ left: String, _ right: String) -> ComparisonResult {
        left.compare(right, options: [.numeric, .caseInsensitive, .diacriticInsensitive], locale: AtelierText.locale)
    }
    static func number(_ count: Int) -> String { count.formatted(.number.locale(AtelierText.locale)) }
}
private extension String {
    func holds(_ words: [String]) -> Bool { words.allSatisfy { contains($0) } }
}

/// What a list of articles is narrowed to. Every choice adds up; of those about
/// the PDF, one at a time.
struct LibraryFilter: Equatable {
    enum Kind: String, CaseIterable, Identifiable {
        case unread, annotated, pdf, noPDF, sought
        var id: Self { self }
        var title: String {
            switch self {
            case .unread: "Non lus"
            case .annotated: "Annotés"
            case .pdf: "Avec PDF"
            case .noPDF: "Sans PDF"
            case .sought: "PDF cherché, pas trouvé"
            }
        }
        var aboutPDF: Bool { self == .pdf || self == .noPDF || self == .sought }
        func keeps(_ article: LibraryArticle) -> Bool {
            switch self {
            case .unread: article.read != true
            case .annotated: (article.annots ?? 0) > 0
            case .pdf: article.hasPdf
            case .noPDF: !article.hasPdf
            case .sought: !article.hasPdf && article.sought == true
            }
        }
    }
    enum Order: String, CaseIterable { case added, year, author, title }

    var kinds: Set<Kind> = []
    var tags: Set<String> = []
    var count: Int { kinds.count + tags.count }

    mutating func toggle(_ kind: Kind) {
        if kinds.remove(kind) != nil { return }
        if kind.aboutPDF { kinds = kinds.filter { !$0.aboutPDF } }
        kinds.insert(kind)
    }
    mutating func toggle(_ tag: String) { tags.formSymmetricDifference([tag]) }
    func matches(_ article: LibraryArticle) -> Bool {
        kinds.allSatisfy { $0.keeps(article) } && (tags.isEmpty || tags.isSubset(of: article.tags ?? []))
    }
}
extension LibraryFilter.Order {
    /// Newest first for a date, from A for a name.
    func arrange(_ articles: [LibraryArticle], reversed: Bool) -> [LibraryArticle] {
        func newest(_ left: LibraryArticle, _ right: LibraryArticle) -> Bool { (left.dateAdded ?? "", left.key) > (right.dateAdded ?? "", right.key) }
        let sorted = switch self {
        // Without a date, the order of the Mac says as much.
        case .added: articles.contains { $0.dateAdded != nil } ? articles.sorted(by: newest) : articles
        case .year: articles.sorted { left, right in
            let years = (Int(left.year) ?? 0, Int(right.year) ?? 0)
            return years.0 == years.1 ? newest(left, right) : years.0 > years.1
        }
        case .author: articles.sorted { left, right in
            // Without an author, at the end.
            if left.creators.isEmpty != right.creators.isEmpty { return right.creators.isEmpty }
            let names = LibraryTree.order(left.creators, right.creators)
            return names == .orderedSame ? newest(left, right) : names == .orderedAscending
        }
        case .title: articles.sorted { LibraryTree.order($0.title, $1.title) == .orderedAscending }
        }
        return reversed ? sorted.reversed() : sorted
    }
}

/// The articles of a place, read again only when something about them changed.
@MainActor final class LibraryShelf {
    struct Content {
        var articles: [LibraryArticle] = []
        /// How many the place holds, whatever the filters.
        var total = 0
        var counts: [LibraryFilter.Kind: Int] = [:]
        /// The tags of what is shown, the most used first.
        var tags: [(name: String, count: Int)] = []
    }
    private struct Key: Equatable {
        let library: UUID; let place: LibraryPlace; let filter: LibraryFilter; let order: LibraryFilter.Order; let reversed: Bool; let held: [String]
    }
    private var key: Key?
    private var content = Content()

    /// `held`: the articles of the place, in the order the place gives them.
    func content(of place: LibraryPlace, held: [LibraryArticle], stamp: UUID, filter: LibraryFilter, order: LibraryFilter.Order, reversed: Bool) -> Content {
        let key = Key(library: stamp, place: place, filter: filter, order: order, reversed: reversed, held: place == .reading ? held.map(\.key) : [])
        if key != self.key { self.key = key; content = Self.make(place, held, filter, order, reversed) }
        return content
    }
    static func make(_ place: LibraryPlace, _ held: [LibraryArticle], _ filter: LibraryFilter, _ order: LibraryFilter.Order, _ reversed: Bool) -> Content {
        let shown = held.filter(filter.matches)
        var tags: [String: Int] = [:]
        for article in shown { for tag in Set(article.tags ?? []) { tags[tag, default: 0] += 1 } }
        // A tag one chose stays in sight, even where nothing is left.
        for tag in filter.tags where tags[tag] == nil { tags[tag] = 0 }
        var counts: [LibraryFilter.Kind: Int] = [:]
        for kind in LibraryFilter.Kind.allCases { counts[kind] = held.filter(kind.keeps).count }
        // What one is reading comes in the order one opened it.
        var kept = shown
        if place != .reading || order != .added { kept = order.arrange(shown, reversed: reversed) } else if reversed { kept.reverse() }
        let known: [(name: String, count: Int)] = tags.map { (name: $0.key, count: $0.value) }
        let sorted = known.sorted { left, right in
            if left.count != right.count { return left.count > right.count }
            return LibraryTree.order(left.name, right.name) == .orderedAscending
        }
        return Content(articles: kept, total: held.count, counts: counts, tags: sorted)
    }
}
