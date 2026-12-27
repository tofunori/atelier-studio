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
    var id: String { key }
}

struct LibraryCollection: Codable, Identifiable { let id: Int; let name: String; let parent: Int? }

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
    var articles: [LibraryArticle] = []
    var notes: [LibraryNote] = []
    var collections: [LibraryCollection] = []
    var selectedCollection = 0
    private var refreshID = UUID()
    private var displayedCollection = 0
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
    private let folder: URL?
    init(folder: URL? = nil) {
        self.folder = folder ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?.appendingPathComponent("Library", isDirectory: true)
        if let folder = self.folder {
            // articles.json is a cache of the Mac's Zotero list, rewritten on refresh.
            articles = (try? JSONDecoder().decode([LibraryArticle].self, from: Data(contentsOf: folder.appendingPathComponent("articles.json")))) ?? []
            readNotes()
        }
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
        let collection = selectedCollection
        let revision = gallery.connectionRevision
        if collection != displayedCollection {
            displayedCollection = collection
            articles = []
            if collection == 0, let folder { articles = (try? JSONDecoder().decode([LibraryArticle].self, from: Data(contentsOf: folder.appendingPathComponent("articles.json")))) ?? [] }
        }
        busy = true; error = nil
        defer { if refreshID == id { busy = false } }
        do {
            struct Payload: Decodable { let items: [LibraryArticle]; let collections: [LibraryCollection] }
            let data = try await gallery.chatRequest(["zotero"], query: collection == 0 ? [] : [URLQueryItem(name: "collectionId", value: String(collection))])
            let fresh = try JSONDecoder().decode(Payload.self, from: data)
            guard refreshID == id, !Task.isCancelled, selectedCollection == collection, gallery.connectionRevision == revision else { return }
            if collection == 0 { try store(JSONEncoder().encode(fresh.items), name: "articles.json") }
            articles = fresh.items; collections = fresh.collections
        } catch {
            if refreshID == id, !Task.isCancelled, !(error is CancellationError), (error as? URLError)?.code != .cancelled,
               selectedCollection == collection, gallery.connectionRevision == revision { self.error = error.localizedDescription }
        }
    }
    /// Cached PDFs are trimmed, least recently opened first, from above the
    /// limit down to the target. Replaceable in tests.
    @ObservationIgnored var pdfCacheLimit = 500 * 1024 * 1024
    @ObservationIgnored var pdfCacheTarget = 400 * 1024 * 1024
    func open(_ article: LibraryArticle, workspace: WorkspaceModel) async throws {
        let data = try await pdf(article.key, using: workspace.gallery)
        let digest = Array(SHA256.hash(data: Data(article.key.utf8)))
        let id = UUID(uuid: (digest[0],digest[1],digest[2],digest[3],digest[4],digest[5],digest[6],digest[7],digest[8],digest[9],digest[10],digest[11],digest[12],digest[13],digest[14],digest[15]))
        let item = GalleryArtifact(id: id, name: article.pdfFile ?? "\(article.title).pdf", data: data)
        try workspace.openArtifact(item, data: data)
        workspace.currentArticle = article
        workspace.documentOrigin = .articles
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

struct NativeLibraryView: View {
    let workspace: WorkspaceModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var query = ""
    @State private var opening: String?
    @State private var selected: LibraryArticle?
    private var collectionName: String {
        workspace.library.collections.first { $0.id == workspace.library.selectedCollection }?.name ?? "Toute la bibliothèque"
    }
    private var refreshKey: String { "\(workspace.surface == .articles && scenePhase == .active)-\(workspace.library.selectedCollection)-\(workspace.gallery.connectionRevision)" }
    var body: some View {
        @Bindable var library = workspace.library
        List {
            if library.busy { ProgressView("Chargement de Zotero…") }
            if let error = library.error { Text(error).font(.footnote).foregroundStyle(.secondary) }
            if query.isEmpty, let bookmark = workspace.lastDocuments[.articles], let article = bookmark.article {
                Section {
                    Button { workspace.switchWorkSurface(.articles) } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Reprendre la lecture").font(.caption).foregroundStyle(AtelierTheme.secondaryText)
                            Text(article.title).font(AtelierTheme.serif(.title3, weight: .medium)).foregroundStyle(.primary).lineLimit(2)
                                .multilineTextAlignment(.leading)
                            Text("\(article.creators) · \(article.year)").font(.caption).foregroundStyle(AtelierTheme.secondaryText).lineLimit(1)
                        }
                        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
                        .atelierRaised()
                    }
                    .buttonStyle(.plain)
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                    .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 12, trailing: 16))
                }
            }
            Section {
                ForEach(library.articles.filter { query.isEmpty || "\($0.title) \($0.creators) \($0.year)".localizedStandardContains(query) }) { article in
                    Button { selected = article } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(article.title).font(AtelierTheme.serif(.body, weight: .medium)).foregroundStyle(.primary).lineLimit(2)
                                .multilineTextAlignment(.leading)
                            Text(([article.creators, article.year, article.publication].filter { !$0.isEmpty }).joined(separator: " · "))
                                .font(.caption.monospacedDigit()).foregroundStyle(AtelierTheme.secondaryText).lineLimit(1)
                        }.padding(.vertical, 4)
                    }
                    .listRowBackground(AtelierTheme.background)
                    .listRowSeparatorTint(AtelierTheme.separator)
                }
            } header: {
                if !library.articles.isEmpty { Text(query.isEmpty ? "Bibliothèque" : "Résultats").atelierSectionHeading() }
            }
            if library.articles.isEmpty && !library.busy {
                ContentUnavailableView("Vos articles", systemImage: "books.vertical", description: Text("Connectez le Mac pour charger votre bibliothèque Zotero. Les PDF ouverts restent disponibles sur cet appareil."))
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(AtelierTheme.background)
        .navigationSubtitle(collectionName + (library.articles.isEmpty ? "" : " · \(library.articles.count)"))
        .toolbarTitleMenu {
            Picker("Collection", selection: $library.selectedCollection) {
                Text("Toute la bibliothèque").tag(0)
                ForEach(library.collections) { Text($0.name).tag($0.id) }
            }
        }
        .searchable(text: $query, prompt: "Titre, auteur, année")
        .refreshable { await library.refresh(using: workspace.gallery) }
        .task(id: refreshKey) {
            guard workspace.surface == .articles, scenePhase == .active else { return }
            await library.refresh(using: workspace.gallery)
        }
        .sheet(item: $selected) { article in
            NavigationStack {
                List {
                    Section {
                        Text(article.title).font(AtelierTheme.serif(.title2, weight: .semibold))
                        Text("\(article.creators) · \(article.year)").foregroundStyle(.secondary)
                        Text(article.publication).font(.subheadline)
                        Button("Lire le PDF", systemImage: "doc.richtext") {
                            opening = article.id
                            Task {
                                defer { opening = nil }
                                do { try await library.open(article, workspace: workspace); selected = nil }
                                catch { library.error = error.localizedDescription }
                            }
                        }.disabled(!article.hasPdf || opening != nil)
                        if opening != nil { ProgressView() }
                        if let error = library.error { Text(error).font(.footnote).foregroundStyle(.red) }
                    }
                    Section("Notes conservées dans Atelier") {
                        if library.loadError != nil { Text(LibraryModel.StoreError.unavailable.localizedDescription).font(.footnote).foregroundStyle(.red) }
                        ForEach(library.notes.filter { $0.articleKey == article.key }) { note in
                            VStack(alignment: .leading, spacing: 8) {
                                Text(note.citation).font(.caption).foregroundStyle(.secondary)
                                Text(note.passage).font(.subheadline).lineLimit(4)
                                Text(note.text)
                                Text(note.zoteroKey != nil && note.syncedText == note.text ? "Enregistrée dans Zotero" : "Conservée dans Atelier").font(.caption).foregroundStyle(.secondary)
                                Button("Préparer dans le chat", systemImage: "bubble") {
                                    workspace.draft = "Article Zotero : \(article.title) [\(article.key)]\n\(note.citation)\n\n> \(note.passage)\n\n\(note.text)"
                                    workspace.surface = .chat; selected = nil
                                }
                            }
                        }
                        Text("Les notes sont conservées sur cet appareil. L’enregistrement dans Zotero est confirmé séparément.").font(.caption).foregroundStyle(.secondary)
                    }
                }.navigationTitle("Article").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Fermer") { selected = nil } } }
            }
        }
    }
}
