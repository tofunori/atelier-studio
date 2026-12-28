import SwiftUI
import CryptoKit

struct LibraryArticle: Codable, Identifiable, Sendable {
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
    var id: String { key }

    struct Place: Codable, Sendable, Equatable {
        /// From 1.
        let page: Int
        var pages: Int? = nil
        var when: Double? = nil
        /// « page 3 sur 6 »
        var words: String { "page \(page)" + (pages.map { " sur \($0)" } ?? "") }
        var ended: Bool { pages.map { page >= $0 } ?? false }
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

struct LibraryCollection: Codable, Identifiable { let id: Int; let name: String; let parent: Int? }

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
    /// The two lists of the « Articles » tab.
    enum Shelf: Hashable { case library, marks }
    var shelf = Shelf.library
    var articles: [LibraryArticle] = []
    var notes: [LibraryNote] = []
    var collections: [LibraryCollection] = []
    /// The collection the list is narrowed to, 0 for the whole library.
    var selectedCollection = 0
    /// Every marked passage, article by article, the last one touched first.
    var marked: [MarkedArticle] = []
    /// How many there are on the Mac: the phone is given the latest ones.
    var markedTotal = 0
    private var refreshID = UUID()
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
    init(folder: URL? = nil) {
        self.folder = folder ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?.appendingPathComponent("Library", isDirectory: true)
        if self.folder != nil {
            // Caches of what the Mac says of Zotero, rewritten on refresh.
            articles = kept([LibraryArticle].self, "articles.json") ?? []
            collections = kept([LibraryCollection].self, "collections.json") ?? []
            marked = kept([MarkedArticle].self, "marks.json") ?? []
            readNotes()
        }
    }
    private func kept<T: Decodable>(_ type: T.Type, _ name: String) -> T? {
        folder.flatMap { try? JSONDecoder().decode(type, from: Data(contentsOf: $0.appendingPathComponent(name))) }
    }
    /// The articles of the list, those of one collection when one is chosen.
    var listed: [LibraryArticle] {
        selectedCollection == 0 ? articles : articles.filter { $0.collections?.contains(selectedCollection) == true }
    }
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
        (article.collections ?? []).compactMap { id in collections.first { $0.id == id }?.name }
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
    func refresh(using gallery: GalleryModel) async {
        let id = UUID(); refreshID = id
        let revision = gallery.connectionRevision
        busy = true; error = nil
        defer { if refreshID == id { busy = false } }
        do {
            struct Payload: Decodable { let items: [LibraryArticle]; let collections: [LibraryCollection] }
            let fresh = try JSONDecoder().decode(Payload.self, from: await gallery.chatRequest(["zotero"], timeout: 30))
            guard refreshID == id, !Task.isCancelled, gallery.connectionRevision == revision else { return }
            articles = fresh.items; collections = fresh.collections
            if !collections.contains(where: { $0.id == selectedCollection }) { selectedCollection = 0 }
            try store(JSONEncoder().encode(fresh.items), name: "articles.json")
            try store(JSONEncoder().encode(fresh.collections), name: "collections.json")
        } catch {
            if refreshID == id, !Task.isCancelled, !(error is CancellationError), (error as? URLError)?.code != .cancelled,
               gallery.connectionRevision == revision { self.error = error.localizedDescription }
        }
    }
    /// The passages marked in all the articles. What is already here stays when the Mac does not answer.
    func refreshMarks(using gallery: GalleryModel) async throws {
        struct Payload: Decodable { let items: [MarkedArticle]; let total: Int }
        let revision = gallery.connectionRevision
        let fresh = try JSONDecoder().decode(Payload.self, from: await gallery.chatRequest(["zotero", "highlights"], timeout: 30))
        guard !Task.isCancelled, gallery.connectionRevision == revision else { return }
        marked = fresh.items; markedTotal = fresh.total
        try store(JSONEncoder().encode(fresh.items), name: "marks.json")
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
        try workspace.openArtifact(item, data: data)
        workspace.currentArticle = article
        workspace.documentOrigin = .articles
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
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try data.write(to: folder.appendingPathComponent(name), options: [.atomic, .completeFileProtectionUnlessOpen])
    }
}
