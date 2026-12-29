import SwiftUI
import PDFKit

struct DocumentPassage: Identifiable {
    struct Region { let pageIndex: Int; let bounds: CGRect }
    let id = UUID()
    let documentID: UUID
    let fileName: String
    let location: String
    let text: String
    var regions: [Region] = []
    var articleKey: String?
    var articleAttachmentKey: String?
    /// Existing local PDF mark identity, when this passage came from the
    /// annotation list. New selections intentionally leave it nil.
    var annotationID: UUID?
    var sourceRange: NSRange?
    var selectedText: String?

    var citation: String { "\(fileName) · \(location)" }
}

/// The exact persisted annotation version that was included in a chat send.
/// Keeping the timestamp with the id lets a later acknowledgement remove only
/// the annotation that was actually sent, while preserving edits made in the
/// meantime.
struct AnnotationSendReference: Codable, Equatable, Hashable, Sendable {
    let id: UUID
    let updatedAt: Date
}

@MainActor @Observable
final class AnnotationDraft: Identifiable {
    let id: UUID
    let passage: DocumentPassage
    var note = ""
    var readingNoteID: UUID?
    var readingNoteUpdatedAt: Date?
    var markingStyle: PDFMark.Style = .highlight
    var ink: AnnotationInk = .initial
    init(passage: DocumentPassage, id: UUID = UUID()) { self.passage = passage; self.id = id }
}

@MainActor @Observable
final class WorkspaceModel {
    enum Surface: Hashable { case home, chat, document, gallery, articles, calculations }
    enum DocumentMode: String, CaseIterable { case reading = "Lecture", source = "Source", pdf = "PDF" }
    struct Message: Identifiable {
        let id = UUID()
        let text: String
        let passage: DocumentPassage?
        let configuration: ChatConfiguration
    }
    struct DocumentUpdate: Equatable {
        let previous: String
        let current: String
        let applied: Bool
        let conflict: Bool
    }
    struct Annotation: Identifiable {
        let id = UUID()
        let passage: DocumentPassage
        let note: String
        let pdfFingerprint: String?

        @MainActor func apply(to document: PDFDocument) {
            for region in passage.regions {
                guard let page = document.page(at: region.pageIndex) else { continue }
                let highlight = PDFAnnotation(bounds: region.bounds, forType: .highlight, withProperties: nil)
                highlight.color = UIColor.systemYellow.withAlphaComponent(0.4)
                highlight.contents = note
                highlight.userName = "Atelier"
                page.addAnnotation(highlight)
            }
        }
    }

    init(resumeStore: ChatResumeStore? = nil) {
        chat.resumeStore = resumeStore
        if let data = Self.initialPDFData {
            pdfFingerprint = PDFAnnotations.fingerprint(data)
            if let document = pdfDocument { PDFAnnotations.apply(documentPDFMarks, to: document) }
        }
    }
    static let initialPDFData = Bundle.module.url(forResource: "notes", withExtension: "pdf").flatMap { try? Data(contentsOf: $0) }
    var documentResumeStore = DocumentResumeStore.live()
    @ObservationIgnored var documentSaveTask: Task<Void, Never>?
    // A file can change without changing its gallery ID, name or length.
    // Moving through the document never changes the identity of its bytes.
    @ObservationIgnored private(set) var documentBytesRevision = UUID()
    var documentBytes: Data? { didSet { documentBytesRevision = UUID() } }
    var readingOffsets: [UUID: Double] = [:]
    var sourceOffsets: [UUID: CGPoint] = [:]
    var chatPickerRequested = false
    /// A file that waits to know which chat it goes to.
    var offered: GalleryArtifact?
    var focusChatRequest = UUID()
    var importToChat = false
    var viewedArtifact: GalleryArtifact?
    func switchWorkSurface(_ target: Surface) {
        if target == .document || target == .articles {
            let origin: Surface = target == .document ? .gallery : .articles
            if viewedArtifact != nil && documentOrigin == origin && (sourceAvailable || pdfDocument != nil || image != nil || word != nil) {
                surface = .document
            } else if let bookmark = lastDocuments[origin] {
                do {
                    try openArtifact(bookmark.artifact, data: bookmark.data)
                    documentOrigin = origin
                    currentArticle = bookmark.article
                } catch { documentError = error.localizedDescription }
            } else if target == .articles { surface = .articles }
        } else { surface = target }
        sidebarRequested = false
    }
    var hasWorkingFile: Bool { (viewedArtifact != nil && documentOrigin == .gallery) || lastDocuments[.gallery] != nil }
    var selectedWorkSurface: Surface { surface == .document && documentOrigin == .articles ? .articles : surface }
    func attachToChat(_ item: GalleryArtifact) {
        chat.attach(item); surface = .chat
        if chat.selected == nil { chatPickerRequested = true }
    }
    var readingNotes = DocumentReadingNotes()
    var pdfAnnotations = PDFAnnotations()
    var sharedPDFAnnotations = SharedPDFAnnotations()
    var sharedPDFAnnotationsError: String?
    @ObservationIgnored var sharedPDFAnnotationsRequest = UUID()
    /// One send of iPhone marks at a time, so an older version never lands last on the Mac.
    @ObservationIgnored var sendingPDFMarks = false
    @ObservationIgnored var sendPDFMarksAgain = false
    var pdfFingerprint = ""
    var pdfNavigationRequest = UUID()
    /// Where one reads on the page, for the text to open there, and the page after the text.
    @ObservationIgnored var pdfSpot: PDFSpot?
    @ObservationIgnored var pdfWords: (fingerprint: String, enough: Bool)?
    /// Words to find in the PDF that opens.
    var pdfSought: String?
    var pendingDocumentPrompt: String?
    var pendingDocumentPassage: DocumentPassage?
    var library = LibraryModel()
    var currentArticle: LibraryArticle?
    var documentOrigin: Surface = .gallery
    var sidebarRequested = false
    /// The settings page asked for on the iPad, where it opens in a sheet.
    var settingsRequested: SettingsPage?
    var sidebarPreferences = SidebarProjectPreferences()
    var newChatRequested = false
    /// Kept when the sheet closes: a text is never lost to a wrong gesture.
    var newChat = NewChatDraft()
    var galleryFilters: [String: GalleryFilterState] = [:]
    var lastDocuments: [Surface: OpenDocumentBookmark] = [:]
    struct OpenDocumentBookmark {
        let artifact: GalleryArtifact
        let data: Data
        let article: LibraryArticle?
    }
    var activeSection: Surface { surface == .document ? documentOrigin : surface }
    func rememberOpenDocument() {
        guard shows(.document), let artifact = viewedArtifact, let data = documentBytes else { return }
        saveCurrentDocument()
        lastDocuments[documentOrigin] = OpenDocumentBookmark(artifact: artifact, data: data, article: currentArticle)
    }
    func navigate(to section: Surface) {
        sidebarRequested = false
        if surface == .document && documentOrigin == section {
            returnToDocumentList()
            return
        }
        rememberOpenDocument()
        if section != .chat, let bookmark = lastDocuments[section] {
            do {
                try openArtifact(bookmark.artifact, data: bookmark.data)
                documentOrigin = section; currentArticle = bookmark.article
            } catch { documentError = error.localizedDescription; surface = section }
        } else { surface = section }
        sidebarRequested = false
    }
    func returnToDocumentList() {
        surface = documentOrigin
    }
    var gallery = GalleryModel()
    var chat = RemoteChatModel()
    var image: UIImage?
    var imageName = ""
    /// The Word document on screen. The Mac writes in it, never the iPhone.
    var word: WordModel?
    var latex = LatexModel()
    var figure = FigureModel()
    var originalSources: [UUID: String] = [:]
    var comparisonSources: [UUID: String] = [:]
    var remoteDocumentChanged = false
    /// Incoming remote text retained when a local draft or active editor makes
    /// immediate replacement unsafe. The UI can show a diff and adopt it later.
    var pendingRemoteSources: [UUID: String] = [:]
    var documentUpdates: [UUID: DocumentUpdate] = [:]
    /// The active review and per-document snapshots. A snapshot is restored
    /// only when its previous/current pair still identifies the same remote
    /// version; a changed pair starts a fresh review.
    var documentReview: DocumentReviewSession?
    var documentReviewSessions: [UUID: DocumentReviewSession] = [:]
    var documentRefreshRequests: [UUID: UUID] = [:]
    var recoveredDrafts: [UUID: String] = [:]
    var documentError: String?
    var savingDocument = false
    var savedDocuments: [UUID: DocumentState] = [:]
    /// Keep reading positions and drafts. Decoded pages and images belong to
    /// the active reader and can be recreated from the incoming bytes.
    struct DocumentState {
        let source: String; let sourceName: String; let pdfName: String
        let sourceAvailable: Bool; let page: Int
        let mode: DocumentMode
        let pdfFingerprint: String
        // Reuse a still mounted PDFKit page and its transient markings,
        // without keeping the reader alive on behalf of the history.
        weak var reader: PDFDocument? = nil
        /// The place one had reached on that page.
        var spot: PDFSpot? = nil
    }
    func saveCurrentDocument() {
        guard sourceAvailable || !pdfFingerprint.isEmpty else { return }
        savedDocuments[documentID] = DocumentState(source: source, sourceName: sourceName, pdfName: pdfName,
            sourceAvailable: sourceAvailable, page: pdfPage, mode: documentMode, pdfFingerprint: pdfFingerprint,
            reader: pdfDocument, spot: pdfSpot?.page == pdfPage ? pdfSpot : nil)
    }
    func openArtifact(_ item: GalleryArtifact, data: Data) throws {
        if let documentReview { documentReviewSessions[documentID] = documentReview }
        rememberOpenDocument()
        saveCurrentDocument()
        // A bookmark can contain the last local draft while a newer Mac
        // version is waiting in memory. Keep that pending version through the
        // re-open instead of treating the stale bookmark bytes as a resolution.
        let retainedPendingRemote = pendingRemoteSources[item.id]
        let retainedUpdate = documentUpdates[item.id]
        let incomingFingerprint = item.ext == "pdf" ? PDFAnnotations.fingerprint(data) : ""
        let drawn = item.isImage || item.isDrawing(data)
        let incomingText = incomingFingerprint.isEmpty && !drawn ? String(data: data, encoding: .utf8) : nil
        var place: PDFSpot?
        if let saved = savedDocuments[item.id], saved.sourceAvailable,
           originalSources[item.id] != saved.source || originalSources[item.id] == incomingText {
            source = saved.source; sourceName = saved.sourceName; pdfName = saved.pdfName
            sourceAvailable = true; pdfDocument = nil; pdfPage = saved.page
            // The PDF of a LaTeX file is asked again from the Mac.
            documentMode = saved.mode == .pdf ? .reading : saved.mode
            image = nil; word = nil
        } else {
            try loadDocument(item, data: data, text: incomingText, fingerprint: incomingFingerprint)
            if let document = pdfDocument, let saved = savedDocuments[item.id], saved.pdfFingerprint == incomingFingerprint {
                pdfPage = max(0, min(saved.page, document.pageCount - 1))
                documentMode = saved.mode
                place = saved.spot?.page == pdfPage ? saved.spot : nil
            }
            if sourceAvailable, let previous = originalSources[item.id], previous != source {
                comparisonSources[item.id] = previous
                // What changed since one last read it can be reviewed, with what still waited.
                documentUpdates[item.id] = DocumentUpdate(previous: undecided(previous, in: item.id) ?? previous, current: source, applied: true, conflict: false)
            }
            if sourceAvailable { originalSources[item.id] = source }
        }
        pdfSpot = place
        currentArticle = nil; documentOrigin = .gallery; editingSource = false
        remoteDocumentChanged = sourceAvailable && incomingText != nil && originalSources[item.id] != incomingText
        if remoteDocumentChanged, let incomingText {
            pendingRemoteSources[item.id] = incomingText
            documentUpdates[item.id] = DocumentUpdate(
                previous: originalSources[item.id] ?? source,
                current: incomingText,
                applied: false,
                conflict: originalSources[item.id].map { $0 != source } == true
            )
        } else if let retainedPendingRemote, retainedUpdate?.conflict == true {
            pendingRemoteSources[item.id] = retainedPendingRemote
            remoteDocumentChanged = true
            documentUpdates[item.id] = retainedUpdate
        } else {
            pendingRemoteSources[item.id] = nil
        }
        if originalSources[item.id] == nil && sourceAvailable { originalSources[item.id] = source }
        viewedArtifact = item
        documentBytes = data
        pdfFingerprint = pdfDocument == nil ? "" : incomingFingerprint
        documentID = item.id
        if let review = documentReviewSessions[item.id],
           let update = documentUpdates[item.id], update.applied, !update.conflict,
           review.previous == update.previous, review.current == update.current,
           review.renderedSource == source {
            documentReview = review
        } else {
            documentReview = nil
            documentReviewSessions[item.id] = nil
        }
        if let document = pdfDocument { PDFAnnotations.apply(documentPDFMarks, to: document) }
        selection = nil; pdfPassage = nil; annotationDraft = nil
        if image != nil { figure.adopt(item) }
        noteOpenFile(item)
        surface = .document
    }

    /// The tab and what is open over it. `surface` follows it, and the reverse:
    /// models say « show the chat », the phone says « went back ».
    var path = WorkspacePath(tab: .home, routes: [.chat]) {
        didSet {
            guard path != oldValue else { return }
            if let pad { self.pad = pad.following(path) }
            guard path.surface != surface else { return }
            leavingScreen = oldValue.routes.last == .document
            defer { leavingScreen = false }
            surface = path.surface
        }
    }
    /// What the iPad shows side by side, `nil` where one screen shows at a time.
    var pad: PadPlaces?
    /// What stood beside the work when the iPad last had two sides.
    @ObservationIgnored var lastTalk = PadPlaces.Talk.home
    /// The files open beside the chat of the iPad, in the order they came.
    var openFiles: [OpenFile] = []
    /// The document still slides away: its pages go once the list has settled.
    @ObservationIgnored private var leavingScreen = false
    var home = HomeModel()
    /// The file being read from the Mac before it opens.
    var opening: UUID?
    /// A copy the system shows, of a kind the app has no screen for.
    var glanced: URL?
    var chatPreferences = ChatPreferences()

    var surface: Surface = .chat {
        willSet { if surface == .document && newValue != .document { rememberOpenDocument() } }
        didSet {
            if path.surface != surface { path = place(for: surface).showing(surface) }
            // The sidebar and file picker can return straight to the grid
            // without calling returnToDocumentList. Keep a quick trip to
            // chat warm and discard decoded pages only with a valid bookmark.
            releaseClosedDocument(afterTransition: leavingScreen)
        }
    }
    private func releaseClosedDocument(afterTransition: Bool) {
        guard surface == documentOrigin && !sourceAvailable && lastDocuments[surface]?.artifact.id == documentID else { return }
        if afterTransition {
            Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(500))
                self?.releaseClosedDocument(afterTransition: false)
            }
        } else {
            pdfDocument = nil
            image = nil
        }
    }
    var editingSource = false
    var documentMode: DocumentMode = .pdf
    var draft = "" { didSet { chat.updateDraft(draft) } }
    var composerSelection: TextSelection?
    var configuration = ChatConfiguration()
    var importRequested = false
    var messages: [Message] = []
    var annotations: [Annotation] = []
    /// Reading-note versions attached to the current quote. The mapping is
    /// intentionally keyed by quote id because a chat draft can outlive the
    /// document view that created it.
    var annotationReferencesByQuote: [UUID: [AnnotationSendReference]] = [:]
    var pendingAnnotationReferences: [AnnotationSendReference] = []
    var annotationDraft: AnnotationDraft?
    var pdfPage = 0
    var source = WorkspaceModel.initialSource
    var sourceName = "notes.tex"
    var pdfName = "notes.pdf"
    var sourceAvailable = true
    var documentID = UUID()
    var selection: TextSelection?
    var pdfPassage: DocumentPassage?
    var feedback = ""
    // The reflow extractor keeps a second PDFKit document and the pages
    // already read. Give it the same lifetime as this reader, even when
    // the navigation stack stays mounted behind the list or chat.
    private(set) var pdfReading = PDFReadingModel()
    var pdfDocument = WorkspaceModel.initialPDFData.flatMap(PDFDocument.init(data:)) {
        didSet {
            if pdfDocument !== oldValue {
                pdfReading = PDFReadingModel()
                sharedPDFAnnotations.releaseReaderCache()
            }
        }
    }

    var currentDocumentUpdate: DocumentUpdate? { documentUpdates[documentID] }

    /// Whether the current source can safely participate in the per-change
    /// review. A pending remote conflict or a local edit closes the review
    /// controls until the user resolves that state explicitly.
    var canReviewDocument: Bool {
        guard sourceAvailable, !documentDirty, !remoteDocumentChanged,
              !editingSource,
              let update = currentDocumentUpdate, update.applied, !update.conflict,
              let review = documentReview,
              review.previous == update.previous, review.current == update.current,
              source == review.renderedSource else { return false }
        return review.hasChanges
    }

    /// Build/reconcile the current document's review session. Work is detached
    /// because a large source can contain thousands of line tokens; all state
    /// installation remains guarded on the main actor after the task returns.
    func prepareDocumentReview() async {
        guard sourceAvailable, let update = currentDocumentUpdate,
              update.applied, !update.conflict,
              !documentDirty, !remoteDocumentChanged else {
            return
        }
        let id = documentID
        let previous = update.previous
        let current = update.current
        let expectedSource = source
        let existing = documentReview
        if let existing {
            guard existing.previous == previous, existing.current == current,
                  existing.renderedSource == expectedSource else {
                documentReview = nil
                documentReviewSessions[id] = nil
                return
            }
        } else {
            guard expectedSource == current else { return }
        }
        let session = await Task.detached(priority: .userInitiated) {
            DocumentReviewSession(previous: previous, current: current, preserving: existing)
        }.value
        guard !Task.isCancelled, documentID == id,
              !savingDocument,
              documentReview == existing,
              let latest = currentDocumentUpdate,
              latest.previous == previous, latest.current == current,
              latest.applied, !latest.conflict,
              !documentDirty, !remoteDocumentChanged,
              source == expectedSource else { return }
        guard session.hasChanges else {
            documentReview = nil
            documentReviewSessions[id] = nil
            return
        }
        documentReview = session
        documentReviewSessions[id] = session
    }

    /// `text` without the changes that still wait for a decision, if some do.
    private func undecided(_ text: String, in id: UUID) -> String? {
        if let review = documentID == id ? documentReview : documentReviewSessions[id] { return review.leaving(text) }
        guard let update = documentUpdates[id], update.applied, !update.conflict, update.current == text, update.previous != text else { return nil }
        return update.previous
    }

    /// Accept or reject one chunk (or every pending chunk when `chunkID` is
    /// nil). The CAS write is performed before either the source or decision is
    /// changed, so a failed gateway request leaves the review retryable.
    @discardableResult
    func decideDocumentReview(chunkID: Int?, accept: Bool) async -> Bool {
        guard canReviewDocument, let artifact = viewedArtifact,
              let review = documentReview, !savingDocument else { return false }
        let id = documentID
        let sessionID = review.id
        let expectedSource = source
        let next = review.applying(accept ? .accepted : .rejected, to: chunkID)
        guard next != review else { return true }
        let candidate = next.renderedSource
        savingDocument = true
        documentError = nil
        defer { savingDocument = false }
        do {
            try await persistDocumentReview(artifact: artifact, expected: expectedSource, content: candidate)
        } catch {
            if documentID == id { documentError = error.localizedDescription }
            return false
        }
        return commitDocumentReview(id: id, sessionID: sessionID, review: review,
                                    expected: expectedSource, candidate: candidate, next: next)
    }

    /// Restore the decision snapshot before the most recent acknowledged
    /// action, again guarded by the same CAS expected source.
    @discardableResult
    func undoDocumentReview() async -> Bool {
        guard canReviewDocument, let artifact = viewedArtifact,
              let review = documentReview, let next = review.undoing(), !savingDocument else { return false }
        let id = documentID
        let sessionID = review.id
        let expectedSource = source
        let candidate = next.renderedSource
        savingDocument = true
        documentError = nil
        defer { savingDocument = false }
        do {
            try await persistDocumentReview(artifact: artifact, expected: expectedSource, content: candidate)
        } catch {
            if documentID == id { documentError = error.localizedDescription }
            return false
        }
        return commitDocumentReview(id: id, sessionID: sessionID, review: review,
                                    expected: expectedSource, candidate: candidate, next: next)
    }

    /// Install an acknowledged result only for the document/version that
    /// initiated the request. If the user switched files while the request was
    /// in flight, update that file's saved bookmark instead of mutating the
    /// newly visible document.
    private func commitDocumentReview(id: UUID, sessionID: UUID, review: DocumentReviewSession,
                                      expected: String, candidate: String,
                                      next: DocumentReviewSession) -> Bool {
        let data = Data(candidate.utf8)
        if documentID == id {
            guard let currentReview = documentReview, currentReview.id == sessionID,
                  currentReview == review,
                  let update = currentDocumentUpdate,
                  update.applied, !update.conflict,
                  update.previous == review.previous, update.current == review.current,
                  source == expected, !documentDirty, !remoteDocumentChanged else { return false }
            selection = nil
            pdfPassage = nil
            source = candidate
            originalSources[id] = candidate
            updateDocumentBytes(data)
            documentReview = next
            documentReviewSessions[id] = next
            saveCurrentDocument()
            scheduleDocumentResume()
            return true
        }

        guard let saved = savedDocuments[id], saved.source == expected,
              let update = documentUpdates[id], update.applied, !update.conflict,
              let stored = documentReviewSessions[id], stored.id == sessionID,
              stored.renderedSource == expected else { return false }
        originalSources[id] = candidate
        documentReviewSessions[id] = next
        savedDocuments[id] = DocumentState(source: candidate, sourceName: saved.sourceName,
            pdfName: saved.pdfName, sourceAvailable: saved.sourceAvailable,
            page: saved.page, mode: saved.mode, pdfFingerprint: saved.pdfFingerprint)
        for (section, bookmark) in lastDocuments where bookmark.artifact.id == id {
            lastDocuments[section] = OpenDocumentBookmark(artifact: bookmark.artifact, data: data, article: bookmark.article)
        }
        return true
    }

    private func persistDocumentReview(artifact: GalleryArtifact, expected: String, content: String) async throws {
        if let fileID = artifact.fileID {
            // The document route checks `original` against the latest bytes on
            // the Mac. Even an accept/no-op therefore validates the CAS and
            // cannot silently approve a stale remote version.
            let resolvedID = try await gallery.attachmentID(artifact)
            _ = try await gallery.chatRequest(["document", resolvedID],
                                               body: ["original": expected, "content": content])
            gallery.invalidate(artifact)
            _ = fileID // Keep the branch explicit for diagnostics/readability.
        } else if let index = gallery.localItems.firstIndex(where: { $0.id == artifact.id }) {
            let existing = gallery.localItems[index].data.flatMap { String(data: $0, encoding: .utf8) }
            guard existing == expected else {
                throw GalleryModel.GalleryError.message("Ce fichier a changé. Recharge-le avant de reprendre cette modification.")
            }
            gallery.localItems[index].data = Data(content.utf8)
        } else {
            throw GalleryModel.GalleryError.missingFile
        }
    }

    var currentName: String { word?.name ?? (image != nil ? imageName : (sourceAvailable && (documentMode != .pdf || pdfDocument == nil) ? sourceName : pdfName)) }
    var availableDocumentModes: [DocumentMode] {
        if image != nil || word != nil { return [] }
        if sourceAvailable { return DocumentMode.allCases.filter { $0 != .pdf || pdfDocument != nil } }
        return pdfDocument == nil ? [] : [.pdf, .reading]
    }
    var activePassage: DocumentPassage? {
        if image != nil || word != nil { return nil }
        if documentMode == .pdf { return pdfPassage }
        guard sourceAvailable, let selection else { return nil }
        guard case .selection(let range) = selection.indices else { return nil }
        let text = String(source[range])
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        let firstLine = source[..<range.lowerBound].filter { $0.isNewline }.count + 1
        let lastLine = firstLine + text.dropLast().filter { $0.isNewline }.count
        let location = firstLine == lastLine ? "ligne \(firstLine)" : "lignes \(firstLine)–\(lastLine)"
        return DocumentPassage(documentID: documentID, fileName: sourceName, location: location, text: text, sourceRange: NSRange(range, in: source), selectedText: text)
    }

    func updateDocumentBytes(_ data: Data) {
        documentBytes = data
        for (section, bookmark) in lastDocuments where bookmark.artifact.id == documentID {
            lastDocuments[section] = OpenDocumentBookmark(artifact: bookmark.artifact, data: data, article: bookmark.article)
        }
    }

    /// Adopt server changes only if the local draft is still the one we fetched for.
    func receiveDocumentVersion(_ text: String, for id: UUID, expectedSource: String) {
        guard documentID == id else { return }
        guard text != originalSources[id] else {
            pendingRemoteSources[id] = nil
            remoteDocumentChanged = false
            if documentUpdates[id]?.applied != true { documentUpdates[id] = nil }
            return
        }
        let localMatchesRequest = source == expectedSource
        if !localMatchesRequest || documentDirty {
            documentReview = nil
            documentReviewSessions[id] = nil
            pendingRemoteSources[id] = text
            remoteDocumentChanged = true
            documentUpdates[id] = DocumentUpdate(
                previous: expectedSource,
                current: text,
                applied: false,
                conflict: true
            )
            return
        }
        // Changes that still wait for a decision wait on in the new version.
        let previous = undecided(source, in: id) ?? expectedSource
        comparisonSources[id] = source
        selection = nil; source = text; originalSources[id] = text
        updateDocumentBytes(Data(text.utf8))
        documentReview = nil
        documentReviewSessions[id] = nil
        pendingRemoteSources[id] = nil
        remoteDocumentChanged = false
        documentUpdates[id] = DocumentUpdate(previous: previous, current: text, applied: true, conflict: false)
        saveCurrentDocument(); scheduleDocumentResume()
    }

    /// Apply a retained remote version without another network request. A local
    /// draft is saved in `recoveredDrafts` before replacement so the user can
    /// restore it after inspecting the diff.
    @discardableResult
    func adoptIncomingDocument() -> Bool {
        guard sourceAvailable, let incoming = pendingRemoteSources[documentID] else { return false }
        let id = documentID
        if incoming == source {
            pendingRemoteSources[id] = nil
            remoteDocumentChanged = false
            let previous = originalSources[id] ?? incoming
            originalSources[id] = incoming
            documentUpdates[id] = DocumentUpdate(previous: previous, current: incoming, applied: true, conflict: false)
            documentReview = nil
            documentReviewSessions[id] = nil
            saveCurrentDocument(); scheduleDocumentResume()
            return true
        }
        recoveredDrafts[id] = source
        let previous = source
        comparisonSources[id] = previous
        selection = nil
        source = incoming
        originalSources[id] = incoming
        updateDocumentBytes(Data(incoming.utf8))
        documentReview = nil
        documentReviewSessions[id] = nil
        pendingRemoteSources[id] = nil
        remoteDocumentChanged = false
        documentUpdates[id] = DocumentUpdate(previous: previous, current: incoming, applied: true, conflict: false)
        saveCurrentDocument(); scheduleDocumentResume()
        feedback = "Version du Mac appliquée. Ton brouillon reste récupérable."
        return true
    }
    func refreshDocumentIfNeeded() async {
        guard sourceAvailable, let artifact = viewedArtifact, artifact.fileID != nil,
              !savingDocument, !chat.isPreview else { return }
        let id = documentID, previous = source
        let request = UUID()
        documentRefreshRequests[id] = request
        defer { if documentRefreshRequests[id] == request { documentRefreshRequests[id] = nil } }
        do {
            gallery.invalidate(artifact)
            let data = try await gallery.contents(artifact)
            guard !Task.isCancelled, documentRefreshRequests[id] == request,
                  let text = String(data: data, encoding: .utf8) else { return }
            receiveDocumentVersion(text, for: id, expectedSource: previous)
        } catch {
            // A Mac that sleeps leaves the last version read; its screen says so elsewhere.
            if !Task.isCancelled && documentID == id && documentRefreshRequests[id] == request && !(error is URLError) && !macSleeps {
                documentError = "Ce fichier n’a pas pu être relu sur le Mac. " + error.localizedDescription
            }
        }
    }

    func reloadDocument() async {
        guard let artifact = viewedArtifact, artifact.fileID != nil, !savingDocument else { return }
        let id = documentID
        recoveredDrafts[id] = source
        savingDocument = true; documentError = nil
        defer { savingDocument = false }
        do {
            gallery.invalidate(artifact)
            let data = try await gallery.contents(artifact)
            guard documentID == id, let text = String(data: data, encoding: .utf8) else { return }
            let previous = source
            comparisonSources[id] = previous
            selection = nil; source = text; originalSources[id] = text
            updateDocumentBytes(data); documentReview = nil; documentReviewSessions[id] = nil
            pendingRemoteSources[id] = nil; remoteDocumentChanged = false
            documentUpdates[id] = DocumentUpdate(previous: previous, current: text, applied: true, conflict: false)
            saveCurrentDocument(); scheduleDocumentResume()
            feedback = "Version du Mac rechargée. Ton ancien brouillon reste récupérable."
        } catch { documentError = error.localizedDescription }
    }
    func recoverDocumentDraft() {
        guard let text = recoveredDrafts[documentID] else { return }
        selection = nil; source = text
    }

    var documentDirty: Bool { sourceAvailable && originalSources[documentID].map { $0 != source } == true }
    func saveDocument() async {
        guard let artifact = viewedArtifact, let original = originalSources[documentID], !savingDocument else { return }
        let id = documentID, content = source
        let waiting = undecided(original, in: id)
        savingDocument = true; documentError = nil
        defer { savingDocument = false }
        do {
            if artifact.fileID != nil {
                let fileID = try await gallery.attachmentID(artifact)
                _ = try await gallery.chatRequest(["document", fileID], body: ["original": original, "content": content])
                gallery.invalidate(artifact)
            } else if let index = gallery.localItems.firstIndex(where: { $0.id == artifact.id }) {
                gallery.localItems[index].data = Data(content.utf8)
                if documentID == id { viewedArtifact = gallery.localItems[index] }
            }
            originalSources[id] = content
            if let waiting {
                // What was written here is no change to review; the others still are.
                let previous = await Task.detached(priority: .userInitiated) { SourceMerge.merge(base: original, mine: content, theirs: waiting, keepsBoth: false).text }.value
                documentReviewSessions[id] = nil
                documentUpdates[id] = DocumentUpdate(previous: previous, current: content, applied: true, conflict: false)
                if documentID == id { documentReview = nil }
            }
            if documentID == id {
                updateDocumentBytes(Data(content.utf8)); saveCurrentDocument(); scheduleDocumentResume()
                feedback = artifact.fileID == nil ? "Copie locale enregistrée" : "Enregistré sur le Mac"
            }
        } catch { documentError = error.localizedDescription }
    }

    func capturePDFSelection(_ selected: PDFSelection?) { pdfPassage = passage(of: selected) }

    /// The words of a selection in the open PDF, and where they stand.
    func passage(of selected: PDFSelection?) -> DocumentPassage? {
        guard let document = pdfDocument, let selected,
              let text = selected.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        let indexes = selected.pages.map { document.index(for: $0) }.filter { $0 != NSNotFound }.sorted()
        guard let first = indexes.first, let last = indexes.last else { return nil }
        let location = first == last ? "page \(first + 1)" : "pages \(first + 1)–\(last + 1)"
        var regions: [DocumentPassage.Region] = []
        for line in selected.selectionsByLine() {
            for page in line.pages {
                let index = document.index(for: page)
                let bounds = line.bounds(for: page)
                if index != NSNotFound, !bounds.isEmpty, !bounds.isInfinite, !bounds.isNull {
                    regions.append(.init(pageIndex: index, bounds: bounds))
                }
            }
        }
        return DocumentPassage(documentID: documentID, fileName: pdfName, location: location, text: text, regions: regions, articleKey: currentArticle?.key, articleAttachmentKey: currentArticle?.pdfKey)
    }

    func beginAnnotation() {
        guard let passage = activePassage else { return }
        annotationDraft = AnnotationDraft(passage: passage)
    }

    func annotationReferences(for ids: [UUID]) -> [AnnotationSendReference] {
        ids.compactMap { id in
            readingNotes.note(id: id).map { AnnotationSendReference(id: id, updatedAt: $0.updatedAt) }
        }
    }

    func annotationReferencesForCurrentChatSend() -> [AnnotationSendReference] {
        guard let quoteID = chat.quote?.id else { return [] }
        return annotationReferencesByQuote[quoteID] ?? []
    }

    func clearAnnotationReferences(for quoteID: UUID?) {
        if let quoteID { annotationReferencesByQuote.removeValue(forKey: quoteID) }
        pendingAnnotationReferences.removeAll()
    }

    /// Remove only the persisted annotation versions that were actually
    /// acknowledged by the gateway. If a note was edited after it was quoted,
    /// `removeIfUnchanged` leaves the newer version in place.
    func consumeAnnotationReferences(_ references: [AnnotationSendReference]) {
        guard !references.isEmpty else { return }
        for reference in references {
            do { _ = try readingNotes.removeIfUnchanged(id: reference.id, updatedAt: reference.updatedAt) }
            catch { documentError = error.localizedDescription }
        }
        let sentReferences = Set(references)
        annotationReferencesByQuote = annotationReferencesByQuote.mapValues { refs in
            // A newer edit of the same note may already be queued in another
            // quote. Remove only the exact id+timestamp version acknowledged
            // by this send.
            refs.filter { !sentReferences.contains($0) }
        }.filter { !$0.value.isEmpty }
    }

    /// Called by the annotation composer only after `chat.send` returned a
    /// positive gateway acknowledgement. It removes the local reading mark and
    /// any PDF overlay belonging to that draft; a failed send never calls it.
    func consumeAnnotationAfterSuccessfulSend(_ draft: AnnotationDraft) {
        if let noteID = draft.readingNoteID {
            if let updatedAt = draft.readingNoteUpdatedAt {
                consumeAnnotationReferences([AnnotationSendReference(id: noteID, updatedAt: updatedAt)])
            }
        } else if let markID = draft.passage.annotationID, let mark = documentPDFMarks.first(where: { $0.id == markID }) {
            do { try removePDFMark(mark) } catch { documentError = error.localizedDescription }
        }
        if annotationDraft?.id == draft.id { annotationDraft = nil }
        selection = nil; pdfPassage = nil
    }

    @discardableResult func sendAnnotation(_ draft: AnnotationDraft) -> Bool {
        let note = draft.note.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !note.isEmpty else { return false }
        let current = draft.passage.documentID == documentID
        let annotation = Annotation(passage: draft.passage, note: note, pdfFingerprint: current ? pdfFingerprint : nil)
        annotations.append(annotation)
        if current, let document = pdfDocument { annotation.apply(to: document) }
        messages.append(Message(text: note, passage: draft.passage, configuration: configuration))
        surface = .chat
        feedback = "Annotation ajoutée au chat local. Aucun agent appelé."
        return true
    }

    func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        messages.append(Message(text: text, passage: nil, configuration: configuration))
        draft = ""
        feedback = "Message local. Aucun agent n’a été appelé."
    }

    func importDocument(at url: URL) throws {
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        let data = try GalleryModel.importBytes(at: url)
        let item = GalleryArtifact(name: url.lastPathComponent, data: data)
        if importToChat {
            importToChat = false
            attachToChat(item)
            guard chat.attachments.contains(where: { $0.id == item.id }) else { return }
        } else {
            try openArtifact(item, data: data)
        }
        // Only a successful import belongs to the session. In particular,
        // retrying a locked or damaged PDF must not retain another copy.
        gallery.localItems.append(item)
    }

    private func loadDocument(_ item: GalleryArtifact, data: Data, text: String?, fingerprint: String) throws {
        if item.ext == "pdf" {
            let active = documentID == item.id && pdfFingerprint == fingerprint ? pdfDocument : nil
            let saved = savedDocuments[item.id]
            let live = active ?? (saved?.pdfFingerprint == fingerprint ? saved?.reader : nil)
            guard let document = live ?? PDFDocument(data: data), !document.isLocked, document.pageCount > 0 else {
                throw ImportError.unreadablePDF
            }
            if live == nil {
                for annotation in annotations where annotation.passage.documentID == item.id && annotation.pdfFingerprint == fingerprint {
                    annotation.apply(to: document)
                }
            }
            pdfDocument = document
            pdfName = item.name
            sourceAvailable = false
            source = ""
            documentMode = .pdf
        } else if item.isImage || item.isDrawing(data) {
            guard let decoded = UIImage(data: data) else { throw ImportError.unreadableImage }
            image = decoded; imageName = item.name; pdfDocument = nil; sourceAvailable = false; source = ""
        } else if item.ext == "docx" {
            // What the Mac tells of the file, not the file.
            guard let text, text.first == "{" else { throw ImportError.wordFromElsewhere }
            word = WordModel(item, data: data, text: text)
            pdfDocument = nil; sourceAvailable = false; source = ""; documentMode = .reading
        } else {
            guard let text else { throw ImportError.unreadableText }
            source = text
            sourceName = item.name
            sourceAvailable = true
            pdfDocument = nil
            documentMode = Self.readable.contains(item.ext) ? .reading : .source
        }
        if !(item.isImage || item.isDrawing(data)) { image = nil }
        if item.ext != "docx" { word = nil }
        pdfPage = 0
    }

    /// Files read as a page before one looks at their source.
    static let readable: Set<String> = ["tex", "md", "markdown", "csv", "tsv", "ipynb", "html", "htm"]

    enum ImportError: LocalizedError {
        case unreadablePDF, unreadableText, unreadableImage, wordFromElsewhere
        var errorDescription: String? {
            switch self {
            case .wordFromElsewhere: "Un document Word s’ouvre depuis le Mac. Ajoute-le à un projet, il apparaîtra dans la galerie."
            case .unreadableImage: "Cette image est illisible."
            case .unreadablePDF: "Ce PDF est vide, verrouillé ou illisible."
            case .unreadableText: "Ce fichier texte doit être encodé en UTF-8."
            }
        }
    }

    static let initialSource = #"""
    \documentclass{article}
    \title{Notes de travail}
    \begin{document}
    \maketitle

    \section{Une question, un document}
    Un espace de travail rassemble une conversation,
    un document et les observations qui les accompagnent.
    Passer de l'un à l'autre ne devrait pas interrompre
    le fil de la réflexion.

    \section{Relecture}
    Cette page sert à essayer la navigation.
    Sélectionne un passage pour le joindre au chat.
    Aucun résultat scientifique n'est présenté ici.

    \end{document}
    """#
}
