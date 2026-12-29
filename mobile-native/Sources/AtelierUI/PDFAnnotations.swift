import SwiftUI
import PDFKit
import CryptoKit

struct PDFMark: Codable, Identifiable, Equatable {
    enum Style: String, Codable, CaseIterable {
        case highlight, underline
        var title: String { self == .highlight ? "Surligner" : "Souligner" }
    }
    struct Region: Codable, Equatable {
        let page: Int
        let bounds: CGRect
    }
    let id: UUID
    let documentKey: String
    let fileName: String
    let text: String
    let regions: [Region]
    var style: Style
    var note: String
    let createdAt: Date
    var ink: AnnotationInk? = nil
    /// The Mac confirmed this version (`pdf_annots.json`); nil = still to send.
    var sentToMac: Bool? = nil
    var color: AnnotationInk { ink ?? .legacy }
    var page: Int { regions.first?.page ?? 0 }
    /// What its drawing is signed with, inside the document.
    static let sign = "Atelier PDFMark "

    /// Until the build of December 29, a word cut at the end of a line left a piece of the mark on the first page.
    /// A passage never goes back: that piece belongs beside the one before it, where its box is right.
    /// The Mac has the wrong one too: the mark is sent again.
    var repaired: PDFMark {
        var pieces: [Region] = [], moved = false
        for (index, region) in regions.enumerated() {
            // A mark that opens on the first page and goes on past the second one was made on the page that follows.
            let next = regions.dropFirst(index + 1).first { $0.page > 1 }?.page
            guard region.page == 0, let page = pieces.last?.page ?? next, page > 0 else { pieces.append(region); continue }
            moved = true
            if let last = pieces.last, last.page == page, abs(last.bounds.midY - region.bounds.midY) < min(last.bounds.height, region.bounds.height) * 0.5 {
                pieces[pieces.count - 1] = Region(page: page, bounds: last.bounds.union(region.bounds))
            } else { pieces.append(Region(page: page, bounds: region.bounds)) }
        }
        guard moved else { return self }
        return PDFMark(id: id, documentKey: documentKey, fileName: fileName, text: text, regions: pieces, style: style, note: note, createdAt: createdAt, ink: ink)
    }
}

@MainActor @Observable final class PDFAnnotations {
    private(set) var entries: [PDFMark] = []
    private(set) var loadError: String?
    private(set) var revision = 0
    /// Marks removed here whose copy on the Mac must be removed too.
    struct MacRemoval: Codable, Equatable { let id: UUID; let documentKey: String }
    private(set) var macRemovals: [MacRemoval] = []
    private let directory: URL?
    private struct Archive: Codable { var version = 1; let marks: [PDFMark]; var macRemovals: [MacRemoval]? = nil }
    static var defaultDirectory: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PDFAnnotations", isDirectory: true)
    }
    enum StoreError: LocalizedError {
        case unavailable, invalidSelection
        var errorDescription: String? {
            switch self {
            case .unavailable: "Les annotations enregistrées sont illisibles. Leur fichier a été conservé."
            case .invalidSelection: "Choisis un passage dans le PDF avant de l’annoter."
            }
        }
    }
    init(directory: URL? = PDFAnnotations.defaultDirectory) {
        self.directory = directory
        guard let directory else { return }
        do {
            let archive = try JSONDecoder().decode(Archive.self, from: Data(contentsOf: directory.appendingPathComponent("annotations.json")))
            guard archive.version == 1, Set(archive.marks.map(\.id)).count == archive.marks.count else { throw StoreError.unavailable }
            entries = archive.marks.map(\.repaired); macRemovals = archive.macRemovals ?? []
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {} catch { loadError = error.localizedDescription }
    }
    func marks(for key: String) -> [PDFMark] {
        entries.filter { $0.documentKey == key }.sorted { $0.page == $1.page ? $0.createdAt < $1.createdAt : $0.page < $1.page }
    }
    func holds(_ id: UUID) -> Bool { entries.contains { $0.id == id } }
    func save(_ mark: PDFMark) throws {
        guard !mark.documentKey.isEmpty, !mark.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !mark.regions.isEmpty, mark.regions.allSatisfy({ $0.page >= 0 && $0.bounds.minX.isFinite && $0.bounds.minY.isFinite && $0.bounds.width.isFinite && $0.bounds.height.isFinite && $0.bounds.width > 0 && $0.bounds.height > 0 }) else { throw StoreError.invalidSelection }
        var next = entries.filter { $0.id != mark.id }; next.append(mark)
        try persist(next)
    }
    func remove(_ id: UUID, tellMac: Bool = false) throws {
        let removed = tellMac ? entries.filter { $0.id == id }.map { MacRemoval(id: $0.id, documentKey: $0.documentKey) } : []
        try persist(entries.filter { $0.id != id }, removals: macRemovals + removed)
    }
    /// Puts back a mark just removed, as something the Mac still has to learn.
    func restore(_ mark: PDFMark) throws {
        var mark = mark; mark.sentToMac = nil
        try persist(entries.filter { $0.id != mark.id } + [mark], removals: macRemovals.filter { $0.id != mark.id })
    }
    /// What the Mac has not confirmed yet for this document.
    func pendingForMac(documentKey: String) -> (marks: [PDFMark], removals: [MacRemoval]) {
        (marks(for: documentKey).filter { $0.sentToMac != true }, macRemovals.filter { $0.documentKey == documentKey })
    }
    /// A mark edited while it was being sent stays pending: only the exact version sent is confirmed.
    func confirmSentToMac(_ sent: [PDFMark], removals: [UUID]) throws {
        let next = entries.map { entry in
            guard entry.sentToMac != true, sent.contains(entry) else { return entry }
            var confirmed = entry; confirmed.sentToMac = true; return confirmed
        }
        let remaining = macRemovals.filter { !removals.contains($0.id) }
        guard next != entries || remaining != macRemovals else { return }
        try persist(next, removals: remaining)
    }
    /// Removed here, or still here: its copy on the Mac is not a Mac mark.
    func isLocal(_ id: UUID) -> Bool { entries.contains { $0.id == id } || macRemovals.contains { $0.id == id } }
    private func persist(_ next: [PDFMark], removals: [MacRemoval]? = nil) throws {
        guard loadError == nil else { throw StoreError.unavailable }
        let removals = removals ?? macRemovals
        if let directory {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try JSONEncoder().encode(Archive(marks: next, macRemovals: removals.isEmpty ? nil : removals)).write(to: directory.appendingPathComponent("annotations.json"), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
        entries = next; macRemovals = removals; revision += 1
    }
    static func fingerprint(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

    /// Only our own overlay annotations are replaced; original PDF annotations remain intact.
    static func apply(_ marks: [PDFMark], to document: PDFDocument) {
        for index in 0..<document.pageCount {
            guard let page = document.page(at: index) else { continue }
            for annotation in page.annotations where annotation.userName?.hasPrefix(PDFMark.sign) == true { page.removeAnnotation(annotation) }
        }
        for mark in marks {
            for region in mark.regions {
                guard let page = document.page(at: region.page) else { continue }
                let annotation = PDFAnnotation(bounds: region.bounds, forType: mark.style == .highlight ? .highlight : .underline, withProperties: nil)
                annotation.color = mark.color.uiColor.withAlphaComponent(mark.style == .highlight ? 0.25 : 0.8)
                annotation.contents = mark.note
                annotation.userName = PDFMark.sign + mark.id.uuidString
                page.addAnnotation(annotation)
            }
        }
    }
}

extension WorkspaceModel {
    var pdfAnnotationKey: String {
        if let file = viewedArtifact, let project = file.projectID, let id = file.fileID {
            return "remote:\(project):\(id):pdf:\(pdfFingerprint)"
        }
        // Reimporting the same local PDF must recover its marks despite a new artifact UUID.
        return "local-pdf:\(pdfFingerprint)"
    }
    var documentPDFMarks: [PDFMark] { pdfAnnotations.marks(for: pdfAnnotationKey) }
    func savePDFMark(passage: DocumentPassage, id: UUID = UUID(), style: PDFMark.Style, note: String, expectedKey: String? = nil, ink: AnnotationInk = .initial) throws {
        guard passage.documentID == documentID, !pdfFingerprint.isEmpty, let document = pdfDocument,
              expectedKey == nil || expectedKey == pdfAnnotationKey,
              passage.regions.allSatisfy({ $0.pageIndex < document.pageCount }) else { throw PDFAnnotations.StoreError.invalidSelection }
        let previous = documentPDFMarks.first { $0.id == id }
        try pdfAnnotations.save(PDFMark(id: id, documentKey: pdfAnnotationKey, fileName: passage.fileName,
            text: passage.text, regions: passage.regions.map { .init(page: $0.pageIndex, bounds: $0.bounds) },
            style: style, note: note.trimmingCharacters(in: .whitespacesAndNewlines), createdAt: previous?.createdAt ?? Date(), ink: ink))
        PDFAnnotations.apply(documentPDFMarks, to: document)
        Task { await sendPDFMarksToMac() }
    }
    /// Removes an iPhone mark here and, for a Zotero article, on the Mac too.
    func removePDFMark(_ mark: PDFMark) throws {
        try pdfAnnotations.remove(mark.id, tellMac: currentArticle != nil)
        if let document = pdfDocument { PDFAnnotations.apply(documentPDFMarks, to: document) }
        Task { await sendPDFMarksToMac() }
    }
    func restorePDFMark(_ mark: PDFMark) throws {
        try pdfAnnotations.restore(mark)
        if let document = pdfDocument { PDFAnnotations.apply(documentPDFMarks, to: document) }
        Task { await sendPDFMarksToMac() }
    }
    func passage(for mark: SharedPDFMark) -> DocumentPassage {
        DocumentPassage(documentID: documentID, fileName: pdfName, location: "page \(mark.page)", text: mark.text.isEmpty ? mark.displayNote : mark.text,
                        articleKey: currentArticle?.key, articleAttachmentKey: currentArticle?.pdfKey)
    }
    func passage(for mark: PDFMark) -> DocumentPassage {
        DocumentPassage(documentID: documentID, fileName: mark.fileName, location: "page \(mark.page + 1)", text: mark.text,
            regions: mark.regions.map { .init(pageIndex: $0.page, bounds: $0.bounds) }, articleKey: currentArticle?.key, articleAttachmentKey: currentArticle?.pdfKey,
            annotationID: mark.id)
    }
    func showPDFMark(_ mark: PDFMark) { show(PDFSpot(page: mark.page, point: mark.regions.first.map { CGPoint(x: $0.bounds.midX, y: $0.bounds.midY) })) }
}
