import SwiftUI
import CryptoKit

/// Writes or changes a note on a passage of a PDF.
struct PDFAnnotationEditor: View {
    let workspace: WorkspaceModel
    let passage: DocumentPassage
    var existing: PDFMark?
    var close: (() -> Void)? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var style: PDFMark.Style = .highlight
    @State private var ink: AnnotationInk = .initial
    @State private var note = ""
    @State private var failure: String?
    @State private var identity = UUID()
    @State private var documentKey = ""
    @State private var cacheKey = ""
    @State private var finished = false
    private var mark: PDFMark? { existing ?? passage.annotationID.flatMap { id in workspace.documentPDFMarks.first { $0.id == id } } }
    var body: some View {
        NotePanel(quote: passage.text, note: $note, ink: $ink, style: $style, failure: failure, id: "pdfNote",
                  remove: mark == nil ? nil : { remove() },
                  cite: cite, keep: { if save() { finish() } }, close: finish)
        .onAppear {
            documentKey = mark?.documentKey ?? workspace.pdfAnnotationKey
            if let mark { style = mark.style; note = mark.note; ink = mark.color } else { ink = .inHand }
            let anchor = passage.regions.map { "\($0.pageIndex):\($0.bounds)" }.joined(separator: "|")
            let key = documentKey + "|" + anchor + "|" + passage.text + "|" + (mark?.id.uuidString ?? "new")
            cacheKey = "atelier.pdfAnnotationDraft." + SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
            if let saved = UserDefaults.standard.dictionary(forKey: cacheKey),
               saved["original"] as? String == original,
               let text = saved["note"] as? String {
                note = text
                if let raw = saved["style"] as? String, let value = PDFMark.Style(rawValue: raw) { style = value }
                if let raw = saved["ink"] as? String, let value = AnnotationInk(stored: raw) { ink = value }
            }
        }
        .onChange(of: note) { _, _ in cacheDraft() }
        .onChange(of: style) { _, _ in cacheDraft() }
        .onChange(of: ink) { _, _ in cacheDraft() }
    }
    private var original: String { (mark?.note ?? "") + "|" + (mark?.style.rawValue ?? "highlight") + "|" + (mark?.color.rawValue ?? "sage") }
    private func cacheDraft() {
        guard !cacheKey.isEmpty, !finished else { return }
        UserDefaults.standard.set(["original": original, "note": note, "style": style.rawValue, "ink": ink.rawValue], forKey: cacheKey)
    }
    private func finish() {
        finished = true
        if !cacheKey.isEmpty { UserDefaults.standard.removeObject(forKey: cacheKey) }
        if let close { close() } else { dismiss() }
    }
    private func save() -> Bool {
        do {
            try workspace.savePDFMark(passage: passage, id: mark?.id ?? identity, style: style, note: note, expectedKey: documentKey, ink: ink)
            return true
        } catch { failure = error.localizedDescription; return false }
    }
    /// The passage goes to the chat, with what one just wrote about it.
    private func cite() {
        let words = note.trimmingCharacters(in: .whitespacesAndNewlines)
        if (mark != nil || !words.isEmpty) && !save() { return }
        finish(); workspace.citePDF(passage, note: words)
    }
    private func remove() {
        guard let mark else { return }
        do { try workspace.removePDFMark(mark); finish() } catch { failure = error.localizedDescription }
    }
}

extension WorkspaceModel {
    func citePDF(_ passage: DocumentPassage, note: String) {
        if !note.isEmpty { pendingDocumentPrompt = note }
        addDocumentPassageToChat(passage)
    }
    func showPDFPage(_ index: Int) { pdfPage = max(0, min(index, (pdfDocument?.pageCount ?? 1) - 1)); pdfNavigationRequest = UUID(); documentMode = .pdf }

    /// The notes of a PDF, in the order of its pages, those of the Mac among them.
    var pdfEntries: [NoteEntry] {
        let own: [(Int, NoteEntry)] = documentPDFMarks.map { ($0.page, entry(for: $0)) }
        let shared: [(Int, NoteEntry)] = documentSharedPDFMarks.map { ($0.page - 1, entry(for: $0)) }
        return (own + shared).enumerated().sorted { ($0.element.0, $0.offset) < ($1.element.0, $1.offset) }.map(\.element.1)
    }
    private func entry(for mark: PDFMark) -> NoteEntry {
        var entry = NoteEntry(id: mark.id.uuidString, quote: mark.text, note: mark.note, ink: mark.color, place: "p. \(mark.page + 1)",
                              open: { self.showPDFMark(mark) })
        entry.edit = { self.showPDFMark(mark); self.annotationDraft = AnnotationDraft(passage: self.passage(for: mark)) }
        entry.cite = { self.citePDF(self.passage(for: mark), note: mark.note) }
        entry.remove = {
            try self.removePDFMark(mark)
            return { try self.restorePDFMark(mark) }
        }
        if currentArticle != nil, !mark.note.isEmpty { entry.archive = { try await self.archive(mark) } }
        return entry
    }
    private func entry(for mark: SharedPDFMark) -> NoteEntry {
        var entry = NoteEntry(id: "mac-" + mark.id, quote: mark.text, note: mark.displayNote, ink: mark.ink, place: "p. \(mark.page)",
                              fromMac: true, open: { self.showPDFPage(mark.page - 1) })
        entry.cite = { self.citePDF(self.passage(for: mark), note: mark.displayNote) }
        return entry
    }
    /// A note of the iPhone, kept in Zotero beside the article.
    private func archive(_ mark: PDFMark) async throws {
        let draft = AnnotationDraft(passage: passage(for: mark), id: mark.id)
        draft.note = mark.note
        try await library.sync(draft, using: gallery)
    }
    /// A passage as it goes in a message: its words, what one wrote about it, its page.
    static func quoted(_ quote: String, note: String, place: String) -> String {
        [quote.isEmpty ? "" : "« \(quote) »", note, "(\(place))"].filter { !$0.isEmpty }.joined(separator: "\n")
    }
    /// Passages of an article that is not open.
    func citeMarks(_ marks: [LibraryMark], of article: LibraryArticle) {
        guard !marks.isEmpty else { return }
        let one = marks.count == 1 ? marks.first : nil
        if let note = one?.note, !note.isEmpty { pendingDocumentPrompt = note }
        let text = one.map { $0.text ?? $0.note ?? "" }
            ?? marks.map { Self.quoted($0.text ?? "", note: $0.note ?? "", place: "p. \($0.page)") }.joined(separator: "\n\n")
        addDocumentPassageToChat(DocumentPassage(documentID: LibraryModel.documentID(article.key), fileName: article.short.isEmpty ? article.title : article.short,
                                                 location: one.map { "page \($0.page)" } ?? AtelierText.count(marks.count, "surligné", "surlignés"), text: text,
                                                 articleKey: article.key, articleAttachmentKey: article.pdfKey))
    }
    /// All the notes of a PDF in one message.
    func citePDFNotes() {
        let entries = pdfEntries
        guard !entries.isEmpty else { return }
        let text = entries.map { Self.quoted($0.quote, note: $0.note, place: $0.place) }.joined(separator: "\n\n")
        addDocumentPassageToChat(DocumentPassage(documentID: documentID, fileName: currentName, location: AtelierText.count(entries.count, "note", "notes"),
                                                 text: text, articleKey: currentArticle?.key, articleAttachmentKey: currentArticle?.pdfKey))
    }
}

struct PDFAnnotationsList: View {
    let workspace: WorkspaceModel
    var body: some View {
        NotesSheet(entries: workspace.pdfEntries, failure: workspace.pdfAnnotations.loadError ?? workspace.sharedPDFAnnotationsError,
                   retry: workspace.pdfAnnotations.loadError == nil ? { Task { await workspace.refreshSharedPDFAnnotations() } } : nil,
                   citeAll: { workspace.citePDFNotes() })
    }
}
