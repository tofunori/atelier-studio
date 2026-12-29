import SwiftUI
import CryptoKit

struct LibraryArticle: Codable, Identifiable, Sendable, Equatable {
    let key: String
    let title: String
    let creators: String
    let year: String
    let publication: String
    let hasPdf: Bool
    let pdfKey: String?
    let pdfFile: String?
    var doi: String? = nil
    var abstract: String? = nil
    var collections: [Int]? = nil
    /// How many passages are marked in it, on the Mac, in Zotero or here.
    var annots: Int? = nil
    /// Where one left it, on the Mac or in Zotero.
    var at: Place? = nil
    var dateAdded: String? = nil
    var tags: [String]? = nil
    /// The library it is in: one's own, or that of a group.
    var library: Int? = nil
    /// The star and « lu » of Atelier.
    var fav: Bool? = nil
    var read: Bool? = nil
    /// Zotero looked for its PDF and did not find it.
    var sought: Bool? = nil
    /// The PDF Zotero knows of is not on the Mac: « stored » or « linked ».
    var missing: String? = nil
    var id: String { key }

    struct Place: Codable, Sendable, Equatable {
        /// From 1.
        let page: Int
        var pages: Int? = nil
        var when: Double? = nil
        /// « page 3 sur 6 »
        var words: String { "page \(page)" + (pages.map { " sur \($0)" } ?? "") }
        var ended: Bool { pages.map { page >= $0 } ?? false }
        /// From 0 to 1.
        var fraction: Double { pages.map { $0 > 0 ? Double(page) / Double($0) : 0 } ?? 0 }
    }

    // MARK: How one names it

    private var names: [String] { creators.components(separatedBy: ", ").filter { !$0.isEmpty } }
    /// « Solberg », « Solberg et Nakamura », « Solberg et al. »
    var authors: String {
        switch names.count {
        case 0: ""
        case 1: names[0]
        case 2: "\(names[0]) et \(names[1])"
        default: "\(names[0]) et al."
        }
    }
    /// « Solberg et al. 2022 »
    var short: String { [authors, year].filter { !$0.isEmpty }.joined(separator: " ") }
    /// « Solberg et al., Nature Geoscience »
    var byline: String { [authors, publication].filter { !$0.isEmpty }.joined(separator: ", ") }
    /// « (Solberg et al., 2022) »
    var citation: String { "(" + [authors.isEmpty ? title : authors, year].filter { !$0.isEmpty }.joined(separator: ", ") + ")" }
}

struct LibraryCollection: Codable, Identifiable, Sendable, Equatable {
    let id: Int
    let name: String
    let parent: Int?
    var key: String? = nil
    var library: Int? = nil
    var followed: Bool? = nil
}
/// One's own library, or that of a group.
struct LibraryRoot: Codable, Identifiable, Sendable, Equatable { let id: Int; let name: String; let group: Bool }

/// A passage marked in an article, wherever that was done.
struct LibraryMark: Codable, Identifiable, Sendable {
    let id: String
    /// From 1.
    let page: Int
    var text: String? = nil
    var note: String? = nil
    var color: String? = nil
    var ink: AnnotationInk { AnnotationInk(nearest: color) }
}
struct MarkedArticle: Codable, Identifiable, Sendable {
    let key: String
    let annotations: [LibraryMark]
    var id: String { key }
}

struct LibraryNote: Codable, Identifiable {
    let id: UUID
    let articleKey: String
    let citation: String
    let passage: String
    let text: String
    let date: Date
    var zoteroKey: String?
    var zoteroVersions: [String: Int]?
    var syncedText: String?
}

@MainActor @Observable final class LibraryModel {
    var articles: [LibraryArticle] = [] { didSet { changed() } }
    var notes: [LibraryNote] = []
    var collections: [LibraryCollection] = [] { didSet { changed() } }
    var libraries: [LibraryRoot] = [] { didSet { changed() } }
    /// What each list is narrowed to, until the app closes.
    var filters: [LibraryPlace: LibraryFilter] = [:]
    /// The collections one filed in last, the latest first.
    private(set) var recent: [Int]
    /// The articles whose PDF Zotero is looking for.
    private(set) var seeking: Set<String> = []
    /// Every marked passage, article by article, the last one touched first.
    var marked: [MarkedArticle] = []
    /// How many there are on the Mac: the phone is given the latest ones.
    var markedTotal = 0
    private var refreshID = UUID()
    /// Changes sent to the Mac: a list read before one of them does not undo it.
    @ObservationIgnored private var writes = 0
    @ObservationIgnored private var arranged: LibraryTree?
    @ObservationIgnored private(set) var stamp = UUID()
    @ObservationIgnored private let defaults: UserDefaults
    var busy = false
    var error: String?
    /// notes.json present but unreadable: no note is written until it is
    /// readable again, so the next save cannot replace every earlier note
    /// with this one (same guard as PDFAnnotations and DocumentReadingNotes).
    private(set) var loadError: String?
    enum StoreError: LocalizedError {
        case unavailable
        var errorDescription: String? { "Les notes d’articles enregistrées sont illisibles. Leur fichier a été conservé." }
    }
    enum ReadError: LocalizedError {
        case noPDF
        var errorDescription: String? { "Cet article n’a pas de PDF dans Zotero." }
    }
    private let folder: URL?
    @ObservationIgnored private let keeper = LibraryKeeper()
    /// The lists kept on the phone are being read.
    private(set) var opening = false
    @ObservationIgnored private var reading: Task<Void, Never>?
    /// The app opens on its home screen: the lists are read beside it, unless
    /// `later` is false. A folder of one's own is read at once.
    init(folder: URL? = nil, defaults: UserDefaults = .standard, later: Bool? = nil) {
        self.defaults = defaults
        recent = defaults.array(forKey: Self.recentName) as? [Int] ?? []
        self.folder = folder ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?.appendingPathComponent("Library", isDirectory: true)
        guard let place = self.folder else { return }
        // Never later: a note written before they are read would replace them.
        readNotes()
        guard later ?? (folder == nil) else { show(Kept(in: place)); return }
        opening = true
        let before = stamp
        reading = Task { [weak self] in
            let kept = await Task.detached(priority: .userInitiated) { Kept(in: place) }.value
            guard let self else { return }
            // What was given meanwhile is newer than what was kept.
            if self.stamp == before { self.show(kept) }
            self.opening = false; self.reading = nil
        }
    }
    /// What the Mac said of Zotero last time, rewritten on refresh.
    private struct Kept: Sendable {
        let articles: [LibraryArticle], collections: [LibraryCollection], libraries: [LibraryRoot], marked: [MarkedArticle]
        init(in folder: URL) {
            func read<T: Decodable>(_ type: [T].Type, _ name: String) -> [T] {
                (try? JSONDecoder().decode(type, from: Data(contentsOf: folder.appendingPathComponent(name)))) ?? []
            }
            articles = read([LibraryArticle].self, "articles.json")
            collections = read([LibraryCollection].self, "collections.json")
            libraries = read([LibraryRoot].self, "libraries.json")
            marked = read([MarkedArticle].self, "marks.json")
        }
    }
    private func show(_ kept: Kept) {
        articles = kept.articles; collections = kept.collections; libraries = kept.libraries
        if marked.isEmpty { marked = kept.marked }
    }
    /// Once the lists kept on the phone are here.
    func opened() async { await reading?.value }
    private func changed() { arranged = nil; stamp = UUID() }
    /// The collections and the groups, as a tree.
    var tree: LibraryTree {
        // Read each time, so that a screen follows them.
        let articles = articles, collections = collections, libraries = libraries
        if let arranged { return arranged }
        let fresh = LibraryTree(articles: articles, collections: collections, libraries: libraries)
        arranged = fresh
        return fresh
    }
    /// The Mac keeps stars and what is read, and files in Zotero. An older Atelier does not.
    var keeps: Bool { !libraries.isEmpty }
    func article(_ key: String) -> LibraryArticle? { articles.first { $0.key == key } }
    /// The article that a key of a .bib file names: by its DOI, else by its title.
    func article(citedAs key: String, in bibliography: String) -> LibraryArticle? {
        let pattern = "@\\w+\\s*[{(]\\s*" + NSRegularExpression.escapedPattern(for: key) + "\\s*,"
        guard let start = bibliography.range(of: pattern, options: [.regularExpression, .caseInsensitive]) else { return nil }
        let rest = bibliography[start.upperBound...]
        let entry = String(rest[..<(rest.range(of: "\n\\s*@\\w+\\s*[{(]", options: .regularExpression)?.lowerBound ?? rest.endIndex)])
        if let doi = Self.field("doi", of: entry).map(Self.bare), !doi.isEmpty, let found = articles.first(where: { Self.bare($0.doi ?? "") == doi }) { return found }
        guard let title = Self.field("title", of: entry).map(Self.letters), !title.isEmpty else { return nil }
        return articles.first { Self.letters($0.title) == title }
    }
    /// The value of a field, whatever its braces: « title = {The {Arctic} snow} ».
    private static func field(_ name: String, of entry: String) -> String? {
        guard let head = entry.range(of: "(?<![A-Za-z])" + name + "\\s*=\\s*", options: [.regularExpression, .caseInsensitive]) else { return nil }
        let rest = entry[head.upperBound...]
        guard let opening = rest.first, opening == "{" || opening == "\"" else { return rest.prefix { $0 != "," && $0 != "\n" }.trimmingCharacters(in: .whitespaces) }
        var depth = 0, value = ""
        for letter in rest.dropFirst() {
            if depth == 0, letter == (opening == "{" ? "}" : "\"") { return value }
            if letter == "{" { depth += 1 } else if letter == "}" { depth -= 1 } else { value.append(letter) }
        }
        return nil
    }
    private static func bare(_ doi: String) -> String {
        doi.lowercased().replacingOccurrences(of: #"^\s*(https?://)?(dx\.)?(doi\.org/|doi:)?\s*"#, with: "", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    }
    /// A title as two files can write it: without accents, commands or punctuation.
    private static func letters(_ title: String) -> String {
        SearchModel.fold(title.replacingOccurrences(of: #"\\[A-Za-z]+\s*"#, with: "", options: .regularExpression)).filter { $0.isLetter || $0.isNumber }
    }
    func collections(of article: LibraryArticle) -> [String] {
        (article.collections ?? []).compactMap { tree.folder(.collection($0))?.name }.sorted { LibraryTree.order($0, $1) == .orderedAscending }
    }
    /// Reads notes.json: absent = no note; unreadable = loadError, file kept.
    private func readNotes() {
        guard let folder else { return }
        do {
            notes = try JSONDecoder().decode([LibraryNote].self, from: Data(contentsOf: folder.appendingPathComponent("notes.json")))
            loadError = nil
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            notes = []; loadError = nil
        } catch { loadError = error.localizedDescription }
    }
    /// An unreadable notes.json is read again before refusing a write: once it
    /// is repaired, saving works without relaunching the app.
    private func writableNotes() throws {
        if loadError != nil { readNotes() }
        guard loadError == nil else { throw StoreError.unavailable }
    }
    /// The mark of the list kept here. A change in what the app keeps of an article gives it another name.
    private static let etagName = "library-1.etag", recentName = "atelier.library.recent"
    func refresh(using gallery: GalleryModel) async {
        let id = UUID(); refreshID = id
        let revision = gallery.connectionRevision
        busy = true; error = nil
        defer { if refreshID == id { busy = false } }
        await opened()
        do {
            struct Payload: Decodable, Sendable { let items: [LibraryArticle]; let collections: [LibraryCollection]; let libraries: [LibraryRoot]? }
            while true {
                let before = writes
                let etag = articles.isEmpty ? nil : folder.flatMap { try? String(contentsOf: $0.appendingPathComponent(Self.etagName), encoding: .utf8) }
                let reply = try await gallery.conditionalRequest(["zotero"], etag: etag, timeout: 30)
                guard refreshID == id, !Task.isCancelled, gallery.connectionRevision == revision else { return }
                if reply.status == 304 { return }
                let fresh = try await Task.detached { try JSONDecoder().decode(Payload.self, from: reply.data) }.value
                guard refreshID == id, !Task.isCancelled, gallery.connectionRevision == revision else { return }
                // Something was marked or filed meanwhile: this list may not know it yet.
                guard before == writes else { continue }
                let roots = fresh.libraries ?? []
                if articles != fresh.items { articles = fresh.items }
                if collections != fresh.collections { collections = fresh.collections }
                if libraries != roots { libraries = roots }
                guard let folder else { throw CocoaError(.fileWriteUnknown) }
                try await keeper.keep(fresh.items, fresh.collections, roots, mark: reply.etag, named: Self.etagName, in: folder)
                return
            }
        } catch {
            if refreshID == id, !Task.isCancelled, !(error is CancellationError), (error as? URLError)?.code != .cancelled,
               gallery.connectionRevision == revision { self.error = error.localizedDescription }
        }
    }

    // MARK: What one changes from here

    private func edit(_ key: String, _ change: (inout LibraryArticle) -> Void) {
        guard let index = articles.firstIndex(where: { $0.key == key }) else { return }
        change(&articles[index])
    }
    /// Shown at once, sent to the Mac, and put back when it refuses. Without a
    /// gallery, only here: that is the example.
    private func send(_ path: [String], _ body: [String: Any], using gallery: GalleryModel?, show: () -> Void, undo: () -> Void) async throws {
        show()
        guard let gallery else { return }
        writes += 1
        defer { writes += 1 }
        do { _ = try await gallery.chatRequest(path, body: body, timeout: 30) } catch { undo(); throw error }
        // A list read meanwhile may have put back what was there before.
        show()
    }
    /// The star, or « lu ».
    func mark(_ article: LibraryArticle, favorite: Bool? = nil, read: Bool? = nil, using gallery: GalleryModel?) async throws {
        let before = self.article(article.key) ?? article
        var body: [String: Any] = [:]
        if let favorite { body["fav"] = favorite }
        if let read { body["read"] = read }
        try await send(["zotero", "mark", article.key], body, using: gallery) {
            edit(article.key) { if let favorite { $0.fav = favorite }; if let read { $0.read = read } }
        } undo: {
            edit(article.key) { if favorite != nil { $0.fav = before.fav }; if read != nil { $0.read = before.read } }
        }
    }
    /// Puts an article in a collection of Zotero, or takes it out. It can be in several.
    func file(_ article: LibraryArticle, in collection: LibraryCollection, on: Bool, using gallery: GalleryModel?) async throws {
        func put(_ on: Bool) {
            edit(article.key) { shown in
                let others = (shown.collections ?? []).filter { $0 != collection.id }
                shown.collections = on ? others + [collection.id] : others
            }
        }
        let body: [String: Any] = ["library": article.library ?? collection.library ?? 1, "item": article.key, "collection": collection.key ?? "", "on": on]
        try await send(["zotero", "file"], body, using: gallery) { put(on) } undo: { put(!on) }
        if on { remember(collection.id) }
    }
    /// A new collection, with the article it starts with.
    func create(_ name: String, in parent: LibraryCollection?, with article: LibraryArticle, using gallery: GalleryModel?) async throws {
        struct Made: Decodable { struct Collection: Decodable { let id: Int; let key: String }; let collection: Collection }
        let library = article.library ?? parent?.library ?? 1
        var made = Made.Collection(id: -(collections.count + 1), key: "")
        if let gallery {
            var body: [String: Any] = ["library": library, "item": article.key, "create": name]
            if let key = parent?.key { body["parent"] = key }
            writes += 1
            defer { writes += 1 }
            made = try JSONDecoder().decode(Made.self, from: await gallery.chatRequest(["zotero", "file"], body: body, timeout: 30)).collection
        }
        // Zotero gives back the one that already had this name there.
        if !collections.contains(where: { $0.id == made.id }) {
            collections.append(LibraryCollection(id: made.id, name: name, parent: parent?.id, key: made.key, library: library))
        }
        edit(article.key) { if $0.collections?.contains(made.id) != true { $0.collections = ($0.collections ?? []) + [made.id] } }
        remember(made.id)
    }
    private func remember(_ collection: Int) {
        recent = Array(([collection] + recent.filter { $0 != collection }).prefix(8))
        defaults.set(recent, forKey: Self.recentName)
    }
    /// Asks Zotero for the PDF of an article, then watches the library until it says how it went.
    func seek(_ article: LibraryArticle, using gallery: GalleryModel) async throws {
        guard seeking.insert(article.key).inserted else { return }
        defer { seeking.remove(article.key) }
        // « Cherché, pas trouvé » may still be that of the last time.
        var stale = self.article(article.key)?.sought == true
        _ = try await gallery.chatRequest(["zotero", "find", article.key], body: [:], timeout: 30)
        for (turn, wait) in [2, 3, 3, 4, 5, 5, 8, 10, 15, 20, 30].enumerated() {
            try await Task.sleep(for: .seconds(wait))
            await refresh(using: gallery)
            guard let now = self.article(article.key), !now.hasPdf else { return }
            if now.sought != true { stale = false } else if !stale || turn > 4 { return }
        }
    }

    /// The passages marked in all the articles. What is already here stays when the Mac does not answer.
    func refreshMarks(using gallery: GalleryModel) async throws {
        struct Payload: Decodable, Sendable { let items: [MarkedArticle]; let total: Int }
        let revision = gallery.connectionRevision
        await opened()
        let data = try await gallery.chatRequest(["zotero", "highlights"], timeout: 30)
        let fresh = try await Task.detached { try JSONDecoder().decode(Payload.self, from: data) }.value
        guard !Task.isCancelled, gallery.connectionRevision == revision else { return }
        marked = fresh.items; markedTotal = fresh.total
        guard let folder else { throw CocoaError(.fileWriteUnknown) }
        try await keeper.keep(fresh.items, in: folder)
    }
    /// Cached PDFs are trimmed, least recently opened first, from above the
    /// limit down to the target. Replaceable in tests.
    @ObservationIgnored var pdfCacheLimit = 500 * 1024 * 1024
    @ObservationIgnored var pdfCacheTarget = 400 * 1024 * 1024
    /// The same document each time, whatever the version of its PDF.
    static func documentID(_ key: String) -> UUID {
        let digest = Array(SHA256.hash(data: Data(key.utf8)))
        return UUID(uuid: (digest[0],digest[1],digest[2],digest[3],digest[4],digest[5],digest[6],digest[7],digest[8],digest[9],digest[10],digest[11],digest[12],digest[13],digest[14],digest[15]))
    }
    func open(_ article: LibraryArticle, workspace: WorkspaceModel) async throws {
        let data = try await pdf(article.key, using: workspace.gallery)
        let item = GalleryArtifact(id: Self.documentID(article.key), name: article.pdfFile ?? "\(article.title).pdf", data: data)
        let known = workspace.documentID == item.id || workspace.savedDocuments[item.id] != nil
        try workspace.openArtifact(item, data: data)
        workspace.currentArticle = article
        workspace.documentOrigin = .articles
        // An article one has already read stays as one left it.
        if !known, PDFSpot.opensText, workspace.pdfReadable { workspace.documentMode = .reading }
        workspace.nameOpenFile(article)
    }
    func sync(_ draft: AnnotationDraft, using gallery: GalleryModel) async throws {
        try save(draft)
        guard let key = draft.passage.articleKey else { return }
        struct Saved: Decodable { let key: String; let versions: [String: Int] }
        var payload: [String: Any] = ["id": draft.id.uuidString, "citation": draft.passage.citation, "passage": draft.passage.text, "note": draft.note]
        if let attachmentKey = draft.passage.articleAttachmentKey { payload["attachmentKey"] = attachmentKey }
        payload["regions"] = draft.passage.regions.map { ["pageIndex": $0.pageIndex, "rect": [$0.bounds.minX, $0.bounds.minY, $0.bounds.maxX, $0.bounds.maxY]] as [String: Any] }
        payload["expectedVersions"] = notes.first(where: { $0.id == draft.id })?.zoteroVersions ?? [:]
        let data = try await gallery.chatRequest(["zotero", "note", key], body: payload, timeout: 125)
        let result = try JSONDecoder().decode(Saved.self, from: data)
        if let index = notes.firstIndex(where: { $0.id == draft.id }) {
            notes[index].zoteroKey = result.key
            notes[index].zoteroVersions = result.versions
            notes[index].syncedText = draft.note
            guard loadError == nil else { throw StoreError.unavailable }
            try store(JSONEncoder().encode(notes), name: "notes.json")
        }
    }
    func save(_ draft: AnnotationDraft) throws {
        guard let key = draft.passage.articleKey else { return }
        try writableNotes()
        let previous = notes.first { $0.id == draft.id }
        var updated = notes.filter { $0.id != draft.id }
        updated.append(LibraryNote(id: draft.id, articleKey: key, citation: draft.passage.citation, passage: draft.passage.text, text: draft.note, date: Date(), zoteroKey: previous?.zoteroKey, zoteroVersions: previous?.zoteroVersions, syncedText: previous?.syncedText))
        try store(JSONEncoder().encode(updated), name: "notes.json")
        notes = updated
    }
    /// The article's PDF: the copy on this iPhone while the Mac confirms it is
    /// current (304) or cannot be reached, else a fresh download that replaces it.
    func pdf(_ key: String, using gallery: GalleryModel) async throws -> Data {
        let name = "\(key).pdf", etagName = "\(key).etag"
        // The cache is private and written by atomic replacement. Clean
        // pages of a mapped bookmark can be reclaimed under memory pressure.
        let cached = folder.flatMap { try? Data(contentsOf: $0.appendingPathComponent(name), options: .mappedIfSafe) }
        if let cached {
            guard gallery.connected else { touch(name); return cached }
            let etag = folder.flatMap { try? String(contentsOf: $0.appendingPathComponent(etagName), encoding: .utf8) }
            do {
                // Short: a slow or sleeping Mac must not delay reading a copy already here.
                let reply = try await gallery.conditionalRequest(["zotero", "pdf", key], etag: etag, timeout: 6)
                if reply.status == 304 || reply.data.isEmpty { touch(name); return cached }
                try storePDF(reply.data, etag: reply.etag, key: key)
                return reply.data
            } catch {
                if Task.isCancelled { throw error }
                touch(name); return cached
            }
        }
        let reply = try await gallery.conditionalRequest(["zotero", "pdf", key], etag: nil)
        guard reply.status != 304, !reply.data.isEmpty else { throw GalleryModel.GalleryError.missingFile }
        try storePDF(reply.data, etag: reply.etag, key: key)
        return reply.data
    }
    private func storePDF(_ data: Data, etag: String?, key: String) throws {
        try store(data, name: "\(key).pdf")
        if let folder {
            let etagURL = folder.appendingPathComponent("\(key).etag")
            if let etag, !etag.isEmpty { try? Data(etag.utf8).write(to: etagURL, options: .atomic) }
            else { try? FileManager.default.removeItem(at: etagURL) }
        }
        trimPDFCache(keeping: "\(key).pdf")
    }
    /// Marks a cached PDF as just opened: the quota removes the oldest opened first.
    private func touch(_ name: String) {
        guard let folder else { return }
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: folder.appendingPathComponent(name).path)
    }
    /// Only `*.pdf` (and their ETags) count and go; notes.json and articles.json stay.
    func trimPDFCache(keeping kept: String) {
        guard let folder, let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey]) else { return }
        var pdfs = files.filter { $0.pathExtension.lowercased() == "pdf" }.map { url -> (url: URL, size: Int, date: Date) in
            let values = try? url.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
            return (url, values?.fileSize ?? 0, values?.contentModificationDate ?? .distantPast)
        }
        var total = pdfs.reduce(0) { $0 + $1.size }
        guard total > pdfCacheLimit else { return }
        pdfs.sort { $0.date < $1.date }
        for entry in pdfs where entry.url.lastPathComponent != kept {
            guard total > pdfCacheTarget else { break }
            do { try FileManager.default.removeItem(at: entry.url) } catch { continue }
            try? FileManager.default.removeItem(at: entry.url.deletingPathExtension().appendingPathExtension("etag"))
            total -= entry.size
        }
    }
    private func store(_ data: Data, name: String) throws {
        guard let folder else { throw CocoaError(.fileWriteUnknown) }
        try LibraryKeeper.write(data, to: folder.appendingPathComponent(name))
    }
}

/// Writes what the Mac says of Zotero, one reply after the other, away from the
/// screen: thousands of articles take a moment to encode.
private actor LibraryKeeper {
    static func write(_ data: Data, to file: URL) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: file, options: [.atomic, .completeFileProtectionUnlessOpen])
    }
    func keep(_ articles: [LibraryArticle], _ collections: [LibraryCollection], _ libraries: [LibraryRoot], mark: String?, named name: String, in folder: URL) throws {
        // Without its mark the Mac sends the whole list again: it goes first, and comes back last.
        let kept = folder.appendingPathComponent(name)
        try? FileManager.default.removeItem(at: kept)
        try Self.write(JSONEncoder().encode(articles), to: folder.appendingPathComponent("articles.json"))
        try Self.write(JSONEncoder().encode(collections), to: folder.appendingPathComponent("collections.json"))
        try Self.write(JSONEncoder().encode(libraries), to: folder.appendingPathComponent("libraries.json"))
        if let mark, !mark.isEmpty { try Self.write(Data(mark.utf8), to: kept) }
    }
    func keep(_ marked: [MarkedArticle], in folder: URL) throws {
        try Self.write(JSONEncoder().encode(marked), to: folder.appendingPathComponent("marks.json"))
    }
}
