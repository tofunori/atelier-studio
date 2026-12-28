import CryptoKit
import Foundation

struct DocumentResumeSnapshot: Codable, Sendable {
    var artifact: GalleryArtifact
    var bytes: Data
    var source: String?
    var originalSource: String?
    var page: Int
    var readingOffset: Double
    var mode: String
    var article: LibraryArticle?
    var visible: Bool
}

actor DocumentResumeStore {
    let directory: URL
    init(directory: URL) { self.directory = directory }
    // All scenes publish through the same actor. There is no suspension
    // point between writing a new file and committing its small description.
    private static let shared = DocumentResumeStore(directory: FileManager.default.urls(
        for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("DocumentResume"))
    static func live() -> DocumentResumeStore { shared }

    private var manifest: URL { directory.appendingPathComponent("document.json") }
    private let protection: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
    // Alternate two private files. A crash before publication leaves the
    // previous pair intact and at most one unused file. No path from JSON.
    private enum Slot: String, Codable {
        case a, b
        var other: Slot { self == .a ? .b : .a }
    }
    private func url(_ slot: Slot) -> URL { directory.appendingPathComponent("reader-\(slot.rawValue).bin") }
    private struct Payload: Codable {
        let slot: Slot
        let size: Int
        let digest: Data
    }
    private struct Reader: Codable {
        let payload: Payload
        let mirrorsBytes: Bool
        var position: DocumentResumeSnapshot
    }
    private struct Header: Decodable { let payload: Payload? }
    private struct CachedReader {
        let revision: UUID?
        let payload: Payload
        let modified: Date?
    }
    private var current: CachedReader?
    private var savedInline = false
    private var published: UInt64 = 0

    private func previousSlot() throws -> Slot? {
        if let current { return current.payload.slot }
        guard !savedInline, FileManager.default.fileExists(atPath: manifest.path) else { return nil }
        let data = try Data(contentsOf: manifest, options: .mappedIfSafe)
        do { return try JSONDecoder().decode(Header.self, from: data).payload?.slot }
        catch is DecodingError { return nil } // A broken header must not prevent a new save.
    }
    private func modification(of file: Payload) -> Date? {
        let info = try? url(file.slot).resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey])
        guard info?.isRegularFile == true, info?.fileSize == file.size else { return nil }
        return info?.contentModificationDate
    }
    private func confirmedModification(_ cached: CachedReader) -> Date? {
        guard let modified = modification(of: cached.payload) else { return nil }
        if modified == cached.modified { return modified }
        guard let bytes = try? Data(contentsOf: url(cached.payload.slot), options: .mappedIfSafe),
              Data(SHA256.hash(data: bytes)) == cached.payload.digest else { return nil }
        return modified
    }
    private func discard(_ slot: Slot) {
        let path = url(slot)
        guard (try? path.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return }
        try? FileManager.default.removeItem(at: path)
    }

    func save(_ snapshot: DocumentResumeSnapshot, revision: UUID = UUID(), sequence: UInt64? = nil) throws {
        try Task.checkCancellation()
        if let sequence, sequence <= published { return }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let item = snapshot.artifact
        guard snapshot.source == nil, item.ext == "pdf" || item.isImage,
              item.data == nil || item.data == snapshot.bytes else {
            // Sources may contain an unsaved draft and a distinct original.
            // Keep their self-contained, backwards-compatible representation.
            let encoded = try JSONEncoder().encode(snapshot)
            try Task.checkCancellation()
            try encoded.write(to: manifest, options: protection)
            if let sequence { published = sequence }
            current = nil
            if !savedInline { discard(.a); discard(.b) }
            savedInline = true
            return
        }
        var position = snapshot
        position.bytes = Data()
        position.artifact.data = nil
        // Page changes share a revision. Reopening the same book assigns a
        // new one, so compare its digest once before reusing the file.
        let sameRevision = current?.revision == revision && current?.payload.size == snapshot.bytes.count
        let digest = (sameRevision ? current?.payload.digest : nil) ?? Data(SHA256.hash(data: snapshot.bytes))
        let confirmed = current.flatMap { entry -> Date? in
            guard entry.payload.size == snapshot.bytes.count, entry.payload.digest == digest else { return nil }
            return confirmedModification(entry)
        }
        let reuse = confirmed != nil
        let slot = try previousSlot()
        let file = Payload(slot: (reuse ? slot : slot?.other) ?? .a, size: snapshot.bytes.count, digest: digest)
        let header = Reader(payload: file, mirrorsBytes: item.data != nil, position: position)
        let encoded = try JSONEncoder().encode(header)
        try Task.checkCancellation()
        if !reuse { try snapshot.bytes.write(to: url(file.slot), options: protection) }
        do { try encoded.write(to: manifest, options: protection) }
        catch {
            if !reuse { discard(file.slot) }
            throw error
        }
        if let sequence { published = sequence }
        current = CachedReader(revision: revision, payload: file, modified: confirmed ?? modification(of: file))
        savedInline = false
        if !reuse || !sameRevision { discard(file.slot.other) }
    }
    func load() throws -> DocumentResumeSnapshot? {
        guard FileManager.default.fileExists(atPath: manifest.path) else { return nil }
        let data = try Data(contentsOf: manifest, options: .mappedIfSafe)
        let decoder = JSONDecoder()
        guard var reader = try? decoder.decode(Reader.self, from: data) else {
            // Also accept PDFs and images saved by earlier versions.
            var legacy = try decoder.decode(DocumentResumeSnapshot.self, from: data)
            if legacy.artifact.data == legacy.bytes { legacy.artifact.data = legacy.bytes }
            current = nil
            return legacy
        }
        let bytes = try Data(contentsOf: url(reader.payload.slot), options: .mappedIfSafe)
        guard bytes.count == reader.payload.size,
              Data(SHA256.hash(data: bytes)) == reader.payload.digest else { throw CocoaError(.fileReadCorruptFile) }
        reader.position.bytes = bytes
        if reader.mirrorsBytes { reader.position.artifact.data = bytes }
        current = CachedReader(revision: nil, payload: reader.payload, modified: modification(of: reader.payload))
        savedInline = false
        return reader.position
    }
}

extension WorkspaceModel {
    // Capture order on the main actor. The storage actor may receive tasks
    // with different priorities out of order, including a delayed page save.
    private static var nextDocumentSave: UInt64 = 0
    func scheduleDocumentResume() {
        guard !chat.isPreview else { return }
        documentSaveTask?.cancel()
        documentSaveTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
            await self?.flushDocumentResume()
        }
    }
    func flushDocumentResume() async {
        guard let artifact = viewedArtifact, let documentBytes, !chat.isPreview else { return }
        let snapshot = DocumentResumeSnapshot(artifact: artifact, bytes: documentBytes,
            source: sourceAvailable ? source : nil, originalSource: originalSources[documentID], page: pdfPage,
            readingOffset: readingOffsets[documentID] ?? 0, mode: documentMode.rawValue,
            article: currentArticle, visible: surface == .document)
        Self.nextDocumentSave += 1
        let sequence = Self.nextDocumentSave
        do { try await documentResumeStore.save(snapshot, revision: documentBytesRevision, sequence: sequence) }
        catch is CancellationError { return }
        catch { documentError = "La reprise du document n’a pas pu être sauvegardée : " + error.localizedDescription }
    }
    func restoreDocument() async -> Bool {
        do {
            guard let snapshot = try await documentResumeStore.load() else { return false }
            // A closed PDF or image only needs a bookmark. Decode and check
            // the page range when the user actually returns to the document.
            let item = snapshot.artifact
            if !snapshot.visible, snapshot.source == nil, item.ext == "pdf" || item.isImage {
                let origin: Surface = snapshot.article == nil ? .gallery : .articles
                lastDocuments[origin] = OpenDocumentBookmark(artifact: item, data: snapshot.bytes, article: snapshot.article)
                if item.ext == "pdf" {
                    savedDocuments[item.id] = DocumentState(source: "", sourceName: "", pdfName: item.name,
                        sourceAvailable: false, page: snapshot.page,
                        mode: snapshot.mode == DocumentMode.reading.rawValue ? .reading : .pdf,
                        pdfFingerprint: PDFAnnotations.fingerprint(snapshot.bytes))
                    readingOffsets[item.id] = snapshot.readingOffset
                }
                if viewedArtifact == nil, surface != .document { pdfDocument = nil }
                return false
            }
            try openArtifact(snapshot.artifact, data: snapshot.bytes)
            if let source = snapshot.source { self.source = source }
            originalSources[documentID] = snapshot.originalSource
            pdfPage = max(0, min(snapshot.page, (pdfDocument?.pageCount ?? 1) - 1))
            readingOffsets[documentID] = snapshot.readingOffset
            // The PDF of a LaTeX file is asked again from the Mac.
            if let mode = DocumentMode(rawValue: snapshot.mode), mode != .pdf || pdfDocument != nil { documentMode = mode }
            currentArticle = snapshot.article; documentOrigin = snapshot.article == nil ? .gallery : .articles
            return snapshot.visible
        } catch { documentError = "Le dernier document n’a pas pu être restauré : " + error.localizedDescription; return false }
    }
}
