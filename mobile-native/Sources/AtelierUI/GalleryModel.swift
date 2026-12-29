import SwiftUI
import PDFKit
import Security
import ImageIO

struct FigureRegion: Codable, Sendable {
    let x: Double, y: Double, width: Double, height: Double
}

struct GalleryArtifact: Identifiable, Codable, Sendable {
    var id = UUID()
    let name: String
    var data: Data?
    var storedDataName: String?
    var fileID: String?
    var projectID: String?
    var size: Int = 0
    var annotationRegion: FigureRegion?
    var favorite: Bool? = nil
    var status: FileStatus? = nil
    /// The Mac's listing tag (size and modification time): changes with the file.
    var version: String? = nil
    /// Folder inside the project ("" at its root): tells apart files that share a name.
    var folder: String? = nil
    /// A backup copy (`_archives/…`, `menage_…`), hidden by default as on the Mac.
    var archive: Bool? = nil
    /// An article of the Zotero library: the Mac attaches its own copy of the PDF.
    var libraryKey: String? = nil
    var modifiedAt: Date? = nil
    /// How many versions the Mac keeps of a figure.
    var versions: Int? = nil
    var ext: String { (name as NSString).pathExtension.lowercased() }
    var isImage: Bool { ["png", "jpg", "jpeg", "heic", "webp", "gif", "tiff"].contains(ext) }
    var kind: String {
        if ext == "pdf" { return "PDF" }
        if isImage { return "Figures" }
        if ext == "py" { return "Python" }
        if ext == "tex" { return "LaTeX" }
        return "Texte"
    }
    /// Opens in a screen of the app. The others open as the system shows them.
    var supported: Bool { kind != "Texte" || ["docx", "txt", "md", "ipynb", "csv", "tsv", "json", "py", "r", "bib", "yaml", "yml", "toml", "swift", "js", "jsx", "ts", "tsx", "rs", "jl", "sh", "bash", "html", "htm", "css", "svg", "sty", "cls"].contains(ext) }
}

@MainActor @Observable final class GalleryModel {
    /// The gateway emits an idle frame every 15 seconds. A 22-second request
    /// timeout therefore detects a suspended stream while tolerating normal jitter.
    static let chatStreamIdleTimeout: TimeInterval = 22
    struct Project: Decodable, Identifiable {
        let projectId: String; let name: String
        var id: String { projectId }
        /// The folder Atelier makes for a chat without a project. Its name is
        /// an identifier: nothing to show, and no project to choose.
        var isWorkFolder: Bool { UUID(uuidString: name) != nil }
    }
    private struct Projects: Decodable { let projects: [Project] }
    /// A file as the Mac lists it.
    struct Listed: Decodable {
        let fileId: String; let name: String; let size: Int; let favorite: Bool?; let status: String?
        let etag: String?; let modifiedAt: Double?
        let folder: String?; let archive: Bool?
        let figureVersion: Int?
        var version: String? { etag ?? modifiedAt.map { String(format: "%.0f", $0) } }
    }
    private struct Index: Decodable {
        let items: [Listed]
        let nextOffset: Int?
        let snapshot: String?
        /// Absent from a Mac that knows neither the statuses nor the views.
        let views: [View]?
        struct View: Decodable {
            let id: String; let label: String; let extensions: [String]
            let favorites: Bool; let status: String; let folder: String
            var saved: SavedView {
                SavedView(id: id, label: label, formats: Set(extensions.map { FileFormat.of($0).id }),
                          statuses: Set([FileStatus(rawValue: status)].compactMap { $0 }), favorites: favorites, folder: folder)
            }
        }
    }
    private struct Pair: Decodable { let token: String }
    var localItems: [GalleryArtifact] = [] { didSet { files = ProjectFiles(localItems + remoteItems) } }
    var remoteItems: [GalleryArtifact] = [] { didSet { files = ProjectFiles(localItems + remoteItems) } }
    /// How many files the projects one looked at hold, and when the last one changed.
    private(set) var seen: [String: (count: Int, latest: Date?)] = [:]
    /// The same files, arranged as the gallery shows them.
    private(set) var files = ProjectFiles([])
    /// The views saved in the Mac's gallery. `nil`: this Mac says nothing of them, nor of the statuses.
    private(set) var macViews: [SavedView]?
    var projects: [Project] = []
    /// Those one opened in Atelier, as opposed to the folders of single chats.
    var namedProjects: [Project] { projects.filter { !$0.isWorkFolder } }
    var workFolders: [Project] { projects.filter(\.isWorkFolder) }
    var selectedProject = ""
    var connected = false
    var connectionRevision = UUID()
    var busy = false
    private var refreshID = UUID()
    private var markRevision = 0
    /// What was marked here, until a listing older than the mark can no longer undo it.
    private var favoriteUpdates: [String: (revision: Int, on: Bool)] = [:]
    private var statusUpdates: [String: (revision: Int, status: FileStatus?)] = [:]
    @ObservationIgnored private var projectsRequestID = UUID()
    var error: String?
    var hasAddress: Bool { baseURL != nil }
    /// The paired Mac, shown at the foot of the conversation menu.
    var macHost: String? { baseURL?.host }
    /// Its first name, as a person says it: « MacBook-Pro ».
    var macName: String { macHost?.split(separator: ".").first.map { $0.allSatisfy { $0.isNumber } ? "Mac" : String($0) } ?? "Mac" }
    var annotationServerID: String? { baseURL?.absoluteString }
    private var baseURL: URL?
    private var token = ""
    private var identities: [String: UUID] = [:]
    @ObservationIgnored private var cache = ArtifactDataCache()
    /// Routes the Mac turned out to lack, with the connection on which it was seen.
    @ObservationIgnored private var missingRoutes: [String: UUID] = [:]
    /// Previews the Mac declined, by cache key, with the time a retry is allowed.
    @ObservationIgnored private var refusals: [String: Date] = [:]
    /// First lines already read, by cache key.
    @ObservationIgnored private var glimpses: [String: FileGlimpse] = [:]
    private let session: URLSession

    init(address: URL, token: String, session: URLSession) {
        self.baseURL = address; self.token = token; self.session = session; connected = true
    }

    init(restoreCredentials: Bool = true) {
        session = URLSession(configuration: .ephemeral)
        guard restoreCredentials else { return }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "atelier.gateway", kSecReturnData as String: true]
        var result: CFTypeRef?
        if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
           let data = result as? Data,
           let saved = try? JSONDecoder().decode(Credentials.self, from: data) {
            baseURL = saved.address; token = saved.token; connected = true
        }
    }
    private struct Credentials: Codable { let address: URL; let token: String }
    func connect(link: String) async throws {
        guard let parts = URLComponents(string: link.trimmingCharacters(in: .whitespacesAndNewlines)),
              parts.scheme == "atelier-native", parts.host == "pair",
              let address = parts.queryItems?.first(where: { $0.name == "address" })?.value,
              let code = parts.queryItems?.first(where: { $0.name == "code" })?.value else {
            throw GalleryError.invalidAddress
        }
        try await connect(address: address, code: code)
    }
    private func saveCredentials(address: URL, token: String) throws {
        let data = try JSONEncoder().encode(Credentials(address: address, token: token))
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "atelier.gateway"]
        let attributes: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = query; item.merge(attributes) { _, new in new }
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw GalleryError.keychain }
        } else if status != errSecSuccess { throw GalleryError.keychain }
    }

    /// Forgets the paired Mac. Annotations and drafts stay on the phone.
    func forget() {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "atelier.gateway"]
        SecItemDelete(query as CFDictionary)
        baseURL = nil; token = ""; connected = false; error = nil
        connectionRevision = UUID()
        remoteItems = []; cache = ArtifactDataCache(); identities = [:]; projects = []; selectedProject = ""
        favoriteUpdates = [:]; statusUpdates = [:]; refusals = [:]; glimpses = [:]; macViews = nil; seen = [:]
    }
    /// The same file keeps the same identity, whichever list names it.
    func identity(project: String, file: String) -> UUID {
        let key = project + ":" + file
        let id = identities[key] ?? UUID()
        identities[key] = id
        return id
    }

    func connect(address: String, code: String) async throws {
        guard let url = URL(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              ["http", "https"].contains(url.scheme), url.host != nil,
              url.user == nil, url.password == nil else { throw GalleryError.invalidAddress }
        var request = URLRequest(url: url.appendingPathComponent("remote/v1/pair"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["code": code.trimmingCharacters(in: .whitespacesAndNewlines), "deviceName": "Atelier SwiftUI", "protocolVersion": 1])
        let data = try await response(request)
        let paired = try JSONDecoder().decode(Pair.self, from: data)
        try saveCredentials(address: url, token: paired.token)
        baseURL = url; token = paired.token; connected = true
        connectionRevision = UUID()
        remoteItems = []; cache = ArtifactDataCache(); identities = [:]; projects = []; selectedProject = ""
        favoriteUpdates = [:]; statusUpdates = [:]; refusals = [:]; glimpses = [:]; macViews = nil; seen = [:]
        do { try await loadProjects() }
        catch {
            // Pairing and credential rotation already succeeded. Keep that usable
            // connection and let the normal catalog refresh recover independently.
            self.error = "Mac associé. Les projets seront chargés dès que la connexion sera disponible."
        }
    }
    func loadProjects() async throws {
        let id = UUID(); projectsRequestID = id
        let data = try await get("remote/v1/projects")
        try Task.checkCancellation()
        guard projectsRequestID == id else { throw CancellationError() }
        projects = try JSONDecoder().decode(Projects.self, from: data).projects
        if !projects.contains(where: { $0.id == selectedProject }) { selectedProject = (namedProjects.first ?? projects.first)?.id ?? "" }
    }
    func refresh() async {
        guard connected else { remoteItems = []; return }
        let requestID = UUID(); refreshID = requestID
        busy = true; error = nil
        defer { if refreshID == requestID { busy = false } }
        if projects.isEmpty {
            do { try await loadProjects() }
            catch {
                if refreshID == requestID && !Task.isCancelled && !(error is CancellationError) && (error as? URLError)?.code != .cancelled { self.error = error.localizedDescription }
                return
            }
        }
        guard refreshID == requestID, !Task.isCancelled else { return }
        guard !selectedProject.isEmpty else { remoteItems = []; return }
        let project = selectedProject
        let startingRevision = markRevision
        if remoteItems.contains(where: { $0.projectID != project }) { remoteItems.removeAll { $0.projectID != project }; macViews = nil }
        do {
            let (items, views) = try await galleryListing(project)
            try Task.checkCancellation()
            guard selectedProject == project, refreshID == requestID else { return }
            macViews = views
            let current = items.filter { $0.archive != true }
            seen[project] = (current.count, current.compactMap(\.modifiedAt).max().map(Date.init(timeIntervalSince1970:)))
            remoteItems = items.map {
                var item = artifact($0, project: project)
                let key = project + ":" + $0.fileId
                if let update = favoriteUpdates[key], update.revision > startingRevision { item.favorite = update.on }
                if let update = statusUpdates[key], update.revision > startingRevision { item.status = update.status }
                return item
            }
        } catch is CancellationError {} catch {
            if refreshID == requestID && !Task.isCancelled && (error as? URLError)?.code != .cancelled { self.error = error.localizedDescription }
        }
    }
    func artifact(_ item: Listed, project: String) -> GalleryArtifact {
        GalleryArtifact(id: identity(project: project, file: item.fileId), name: item.name, fileID: item.fileId, projectID: project, size: item.size,
                        favorite: item.favorite, status: item.status.flatMap(FileStatus.init(rawValue:)), version: item.version, folder: item.folder, archive: item.archive,
                        modifiedAt: item.modifiedAt.map(Date.init(timeIntervalSince1970:)), versions: item.figureVersion)
    }
    private(set) var favoriteRequests: Set<String> = []
    func setFavorite(_ item: GalleryArtifact, on: Bool) async throws {
        guard let id = item.fileID, !favoriteRequests.contains(id) else { return }
        favoriteRequests.insert(id)
        defer { favoriteRequests.remove(id) }
        struct Result: Decodable { let favorite: Bool }
        let data = try await chatRequest(["file", id, "favorite"], body: ["on": on])
        let result = try JSONDecoder().decode(Result.self, from: data)
        markRevision += 1
        favoriteUpdates[(item.projectID ?? "") + ":" + id] = (markRevision, result.favorite)
        if let index = place(of: item) { remoteItems[index].favorite = result.favorite }
    }
    /// The gallery shows the status at once, and the former one again when the Mac declines it.
    func setStatus(_ item: GalleryArtifact, to status: FileStatus?) async throws {
        guard let id = item.fileID, let index = place(of: item), remoteItems[index].status != status else { return }
        let key = (item.projectID ?? "") + ":" + id, former = remoteItems[index].status
        markRevision += 1
        let revision = markRevision
        statusUpdates[key] = (revision, status)
        remoteItems[index].status = status
        do { _ = try await chatRequest(["file", id, "status"], body: ["status": status?.rawValue ?? NSNull()]) }
        catch {
            // A later choice stands.
            if statusUpdates[key]?.revision == revision {
                statusUpdates[key] = nil
                if let index = place(of: item) { remoteItems[index].status = former }
            }
            throw error
        }
        markRevision += 1
        if statusUpdates[key]?.revision == revision { statusUpdates[key] = (markRevision, status) }
    }
    /// What a Mac would have said, for the screens shown without one.
    func pretend(views: [SavedView], seen: [String: (count: Int, latest: Date?)]) { macViews = views; self.seen = seen }
    private func place(of item: GalleryArtifact) -> Int? {
        remoteItems.firstIndex { $0.fileID == item.fileID && $0.projectID == item.projectID }
    }
    /// A local import must remain readable after the file provider revokes
    /// access or changes its file. Keep large PDFs on private, file-backed
    /// pages the OS can reclaim while the gallery is still open.
    static func importBytes(at url: URL, temporaryDirectory: URL = FileManager.default.temporaryDirectory) throws -> Data {
        let files = FileManager.default
        guard url.isFileURL, url.pathExtension.lowercased() == "pdf",
              let source = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
              source.isRegularFile == true, source.isSymbolicLink != true, (source.fileSize ?? 0) >= 1_048_576
        else { return try Data(contentsOf: url) }

        let folder = temporaryDirectory.appendingPathComponent("atelier-pdf-\(UUID().uuidString)", isDirectory: true)
        let copy = folder.appendingPathComponent("import.pdf")
        do {
            try files.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [
                .posixPermissions: 0o700, .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication
            ])
            // Removing the name leaves the mapping valid until the last
            // document, gallery item or attachment releases its Data.
            defer { try? files.removeItem(at: folder) }
            try files.copyItem(at: url, to: copy)
            let local = try copy.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            if local.isRegularFile == true, local.isSymbolicLink != true {
                try files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                                        ofItemAtPath: copy.path)
                return try Data(contentsOf: copy, options: .mappedIfSafe)
            }
        } catch {
            // A full temporary volume must not prevent an ordinary import.
        }
        return try Data(contentsOf: url)
    }

    func contents(_ item: GalleryArtifact) async throws -> Data {
        if let data = item.data { return data }
        if let key = item.libraryKey {
            if let data = cache.value(for: "zotero:" + key) { return data }
            let data = try await conditionalRequest(["zotero", "pdf", key], etag: nil).data
            cache.insert(data, for: "zotero:" + key)
            return data
        }
        guard let id = item.fileID else { throw GalleryError.missingFile }
        let key = cacheKey(item, id: id)
        if let data = cache.value(for: key) { return data }
        guard item.size <= 50 * 1024 * 1024 else { throw GalleryError.tooLarge }
        let data = try await remoteContents(item)
        try Task.checkCancellation()
        cache.insert(data, for: key)
        return data
    }
    /// File types the Mac renders into a thumbnail (`GET /remote/v1/thumb`):
    /// pictures, figures, first pages, the figure of a notebook, and the web
    /// pages its own gallery already photographed.
    static let thumbnailTypes: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "pdf", "svg", "ipynb", "html"]
    /// A small PNG (at most 480 px) the Mac renders, so the grid needs neither
    /// the whole file nor the 5 MB preview limit. `nil`: the Mac offers none
    /// for this file (another type, a file imported on the iPhone, a Mac
    /// without the route), so the caller previews the file itself. A thrown
    /// error: the Mac declined it.
    func thumbnail(_ item: GalleryArtifact) async throws -> Data? {
        guard item.data == nil, let id = item.fileID, Self.thumbnailTypes.contains(item.ext) else { return nil }
        let key = previewKey("thumb", item, id: id)
        if let data = cache.value(for: key) { return data }
        guard let data = try await preview("thumb", item, id: id, key: key, holds: Self.isSmallPicture) else { return nil }
        cache.insert(data, for: key)
        return data
    }
    /// The first lines or the first cells of a file. `nil`: nothing to show of it.
    func glimpse(_ item: GalleryArtifact) async -> FileGlimpse? {
        guard FileGlimpse.types.contains(item.ext) else { return nil }
        guard let id = item.fileID else { return item.data.flatMap { FileGlimpse(local: $0, ext: item.ext) } }
        let key = previewKey("glimpse", item, id: id)
        if let known = glimpses[key] { return known }
        let found: FileGlimpse?
        if let data = item.data { found = FileGlimpse(local: data, ext: item.ext) }
        else {
            let data = try? await preview("glimpse", item, id: id, key: key) { (try? JSONDecoder().decode(FileGlimpse.self, from: $0)) != nil }
            found = data.flatMap { try? JSONDecoder().decode(FileGlimpse.self, from: $0) }
        }
        if glimpses.count >= 800 { glimpses.removeAll() }
        glimpses[key] = found
        return found
    }
    func keep(_ glimpse: FileGlimpse, for item: GalleryArtifact) {
        if let id = item.fileID { glimpses[previewKey("glimpse", item, id: id)] = glimpse }
    }
    /// A figure drawn large by the Mac. `nil`: this Mac only gives its source.
    func drawing(_ item: GalleryArtifact) async throws -> Data? {
        guard item.ext == "svg", item.data == nil, let id = item.fileID else { return nil }
        let key = previewKey("picture", item, id: id)
        if let data = cache.value(for: key) { return data }
        guard let data = try? await preview("picture", item, id: id, key: key, holds: Self.isPicture) else {
            try Task.checkCancellation()
            return nil
        }
        cache.insert(data, for: key)
        return data
    }
    private static func isPicture(_ data: Data) -> Bool {
        CGImageSourceCreateWithData(data as CFData, nil).map { CGImageSourceGetCount($0) > 0 } == true
    }
    private static func isSmallPicture(_ data: Data) -> Bool { data.count <= 4 * 1024 * 1024 && isPicture(data) }
    private func previewKey(_ route: String, _ item: GalleryArtifact, id: String) -> String {
        route + ":" + cacheKey(item, id: id) + ":" + (item.version ?? "")
    }
    /// What `route` says of a file. `nil` on a Mac older than the route.
    private func preview(_ route: String, _ item: GalleryArtifact, id: String, key: String, holds: (Data) -> Bool) async throws -> Data? {
        let revision = connectionRevision
        guard missingRoutes[route] != revision else { return nil }
        if let retry = refusals[key], retry > Date() { throw GalleryError.missingFile }
        guard let baseURL else { throw GalleryError.invalidAddress }
        var url = baseURL.appendingPathComponent("remote/v1").appendingPathComponent(route).appendingPathComponent(id)
        // The Mac ignores `v`: a changed file simply gets a new cache entry.
        if let version = item.version, !version.isEmpty { url.append(queryItems: [URLQueryItem(name: "v", value: version)]) }
        var request = URLRequest(url: url)
        request.setValue(token, forHTTPHeaderField: "x-atelier-device-token")
        // Every status comes back here, so a refusal is remembered, not retried.
        let (data, http) = try await exchange(request, accepting: Set(300..<600))
        let status = http.statusCode
        if status == 401 { throw GalleryError.server(401) }
        let explained = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any]) != nil
        if (status == 404 || status == 405) && !explained {
            // No JSON error: this Mac predates the route. Ask again after re-pairing.
            missingRoutes[route] = revision
            return nil
        }
        guard (200..<300).contains(status) else {
            // 404 unavailable or 400 too large hold for this version of the
            // file; 503 (the Mac is busy) and 429 may be asked again later.
            refusals[key] = [429, 503].contains(status) ? Date().addingTimeInterval(60) : Date.distantFuture
            throw GalleryError.server(status)
        }
        guard holds(data) else {
            // An older Mac may answer an unknown path with its web page.
            missingRoutes[route] = revision
            return nil
        }
        return data
    }
    func composerFiles(project: String) async throws -> [GalleryArtifact] {
        try await galleryItems(project).map { artifact($0, project: project) }
    }
    private func galleryItems(_ project: String, finding fileID: String? = nil) async throws -> [Listed] {
        try await galleryListing(project, finding: fileID).items
    }
    private func galleryListing(_ project: String, finding fileID: String? = nil) async throws -> (items: [Listed], views: [SavedView]?) {
        var items: [Listed] = []
        var offset = 0
        var snapshot: String?
        var seen: Set<String> = []
        while true {
            try Task.checkCancellation()
            let data = try await get("remote/v1/gallery", identifier: project, offset: offset, snapshot: snapshot)
            let page = try JSONDecoder().decode(Index.self, from: data)
            snapshot = page.snapshot
            items.append(contentsOf: page.items.filter { seen.insert($0.fileId).inserted })
            if let fileID, items.contains(where: { $0.fileId == fileID }) { return (items, nil) }
            guard let next = page.nextOffset else { return (items, page.views?.map(\.saved)) }
            guard next > offset else { throw GalleryError.message("La liste des fichiers s’est arrêtée en route. Réessaie.") }
            offset = next
        }
    }
    private func remoteContents(_ item: GalleryArtifact, range: String? = nil) async throws -> Data {
        guard let id = item.fileID else { throw GalleryError.missingFile }
        do { return try await get("remote/v1/file", identifier: id, range: range) }
        catch GalleryError.message(let message) where message == "fichier inconnu" {
            let restored = try await attachmentID(item)
            return try await get("remote/v1/file", identifier: restored, range: range)
        }
    }
    private func get(_ path: String, identifier: String? = nil, range: String? = nil, offset: Int? = nil, snapshot: String? = nil) async throws -> Data {
        guard let baseURL else { throw GalleryError.invalidAddress }
        var url = baseURL.appendingPathComponent(path)
        if let identifier { url.appendPathComponent(identifier) }
        if let offset { url.append(queryItems: [URLQueryItem(name: "offset", value: String(offset))]) }
        if let snapshot { url.append(queryItems: [URLQueryItem(name: "snapshot", value: snapshot)]) }
        var request = URLRequest(url: url)
        request.setValue(token, forHTTPHeaderField: "x-atelier-device-token")
        if let range { request.setValue(range, forHTTPHeaderField: "Range") }
        return try await response(request)
    }
    func attachmentID(_ item: GalleryArtifact) async throws -> String {
        if let key = item.libraryKey {
            struct Attached: Decodable { let fileId: String }
            return try JSONDecoder().decode(Attached.self, from: await chatRequest(["zotero", "attach", key], body: [:])).fileId
        }
        if let id = item.fileID {
            // One byte proves the gateway still knows this reference: no listing.
            do {
                _ = try await get("remote/v1/file", identifier: id, range: "bytes=0-0")
                return id
            } catch GalleryError.server(let status) where status != 404 {
                throw GalleryError.server(status)
            } catch is GalleryError {
                // "fichier inconnu" (or a bare 404) after a gateway restart, or a
                // refused range on an empty file: the re-index below decides.
            }
            // A gateway restart clears its in-memory file registry. Re-index the
            // original project before sending the stable opaque reference.
            let candidates: [String]
            if let project = item.projectID { candidates = [project] }
            else {
                let data = try await get("remote/v1/projects")
                candidates = try JSONDecoder().decode(Projects.self, from: data).projects.map(\.id)
            }
            for project in candidates {
                let items = try await galleryItems(project, finding: id)
                if items.contains(where: { $0.fileId == id }) { return id }
            }
            throw GalleryError.message("Ce fichier n’est plus disponible sur le Mac. Retrouve-le dans la galerie ; ton message est gardé.")
        }
        guard let baseURL, var data = item.data else { throw GalleryError.attachmentTooLarge }
        var name = item.name
        if ["heic", "heif", "tif", "tiff"].contains(item.ext) {
            let converted = try PhotoImport.artifact(data: data)
            data = converted.data!
            name = (item.name as NSString).deletingPathExtension + ".jpg"
        }
        guard data.count <= 8 * 1024 * 1024 else { throw GalleryError.attachmentTooLarge }
        var request = URLRequest(url: baseURL.appendingPathComponent("remote/v1/attachments").appendingPathComponent(name))
        request.httpMethod = "POST"; request.httpBody = data
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.setValue(token, forHTTPHeaderField: "x-atelier-device-token")
        struct Uploaded: Decodable { let fileId: String }
        return try JSONDecoder().decode(Uploaded.self, from: await response(request)).fileId
    }
    private func cacheKey(_ item: GalleryArtifact, id: String) -> String {
        "\(connectionRevision):\(item.projectID ?? ""):\(id)"
    }
    func invalidate(_ item: GalleryArtifact) {
        guard let id = item.fileID else { return }
        cache.remove(cacheKey(item, id: id)); cache.remove(previewKey("picture", item, id: id))
    }
    func chatRequest(_ components: [String], body: [String: Any]? = nil, timeout: TimeInterval = 20, query: [URLQueryItem] = [], method: String = "POST") async throws -> Data {
        guard let baseURL else { throw GalleryError.invalidAddress }
        var url = baseURL.appendingPathComponent("remote/v1")
        for component in components { url.appendPathComponent(component) }
        if !query.isEmpty { url.append(queryItems: query) }
        var request = URLRequest(url: url)
        request.setValue(token, forHTTPHeaderField: "x-atelier-device-token")
        if let body {
            request.httpMethod = method
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return try await response(request, timeout: timeout)
    }
    func saveGeneratedChatImage(threadID: String, eventID: String) async throws {
        struct SavedImage: Decodable { let relativePath: String }
        let revision = connectionRevision
        let data = try await chatRequest(["threads", threadID, "images", eventID, "gallery"], body: [:])
        _ = try JSONDecoder().decode(SavedImage.self, from: data)
        if revision == connectionRevision { await refresh() }
    }
    func generatedChatImage(threadID: String, eventID: String) async throws -> Data {
        let key = "generated:\(connectionRevision):\(threadID):\(eventID)"
        if let data = cache.value(for: key) { return data }
        let data = try await chatRequest(["threads", threadID, "images", eventID])
        guard data.count <= 20 * 1024 * 1024 else {
            throw GalleryError.message("Cette image est trop volumineuse pour l’aperçu mobile.")
        }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0 else {
            throw GalleryError.message("Le Mac n’a pas renvoyé une image valide. Vérifie qu’Atelier est à jour sur le Mac, puis réessaie.")
        }
        cache.insert(data, for: key)
        return data
    }
    func chatStream(_ thread: String) async throws -> URLSession.AsyncBytes {
        guard let baseURL else { throw GalleryError.invalidAddress }
        let url = baseURL.appendingPathComponent("remote/v1/threads").appendingPathComponent(thread).appendingPathComponent("live")
        var request = URLRequest(url: url); request.timeoutInterval = Self.chatStreamIdleTimeout
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        request.setValue(token, forHTTPHeaderField: "x-atelier-device-token")
        let (bytes, response) = try await session.bytes(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw GalleryError.server((response as? HTTPURLResponse)?.statusCode ?? 0) }
        return bytes
    }
    /// A GET revalidated with `If-None-Match`: 304 is a success whose body is
    /// empty, so the caller keeps its copy. Other statuses fail as usual.
    func conditionalRequest(_ components: [String], etag: String?, timeout: TimeInterval = 20) async throws -> (status: Int, data: Data, etag: String?) {
        guard let baseURL else { throw GalleryError.invalidAddress }
        var url = baseURL.appendingPathComponent("remote/v1")
        for component in components { url.appendPathComponent(component) }
        var request = URLRequest(url: url)
        // URLSession must hand the 304 back instead of answering from its own cache.
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(token, forHTTPHeaderField: "x-atelier-device-token")
        if let etag, !etag.isEmpty { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        let (data, http) = try await exchange(request, timeout: timeout, accepting: [304])
        return (http.statusCode, data, http.value(forHTTPHeaderField: "ETag"))
    }
    private func response(_ request: URLRequest, timeout: TimeInterval = 20) async throws -> Data {
        try await exchange(request, timeout: timeout).data
    }
    private func exchange(_ request: URLRequest, timeout: TimeInterval = 20, accepting accepted: Set<Int> = []) async throws -> (data: Data, http: HTTPURLResponse) {
        let revision = connectionRevision
        var request = request; request.timeoutInterval = timeout
        let result: (Data, URLResponse)
        do { result = try await session.data(for: request) }
        catch {
            guard revision == connectionRevision else { throw CancellationError() }
            throw error
        }
        let (data, response) = result
        try Task.checkCancellation()
        guard revision == connectionRevision else { throw CancellationError() }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) || accepted.contains(http.statusCode) else {
            if (response as? HTTPURLResponse)?.statusCode == 401 { throw GalleryError.server(401) }
            if let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let message = body["error"] as? String {
                throw GalleryError.message(message)
            }
            throw GalleryError.server((response as? HTTPURLResponse)?.statusCode ?? 0)
        }
        return (data, http)
    }
    enum GalleryError: LocalizedError {
        case invalidAddress, missingFile, tooLarge, attachmentTooLarge, keychain, server(Int), message(String)
        var errorDescription: String? {
            switch self {
            case .message(let text): text
            case .attachmentTooLarge: "Les fichiers importés sont limités à 8 Mo par pièce jointe."
            case .keychain: "Impossible d’enregistrer la connexion dans le trousseau iOS."
            case .invalidAddress: "Écris l’adresse HTTP ou HTTPS de la passerelle Atelier."
            case .missingFile: "Fichier indisponible."
            case .tooLarge: "Ce fichier dépasse la limite de 50 Mo de cet aperçu."
            case .server(let status): "La passerelle a répondu \(status). Vérifie la connexion et le code d’association."
            }
        }
    }
}
