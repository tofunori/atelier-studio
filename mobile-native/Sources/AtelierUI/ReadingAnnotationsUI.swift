import SwiftUI
import CryptoKit

extension WorkspaceModel {
    var readingNoteKey: String {
        if let file = viewedArtifact, let project = file.projectID, let id = file.fileID { return "remote:\(project):\(id)" }
        return "local:\(viewedArtifact?.id.uuidString ?? documentID.uuidString)"
    }
    var documentReadingNotes: [ReadingNote] { readingNotes.notes(for: readingNoteKey) }
    func readingDraft(for note: ReadingNote) -> AnnotationDraft {
        let draft = AnnotationDraft(passage: DocumentPassage(documentID: documentID, fileName: note.fileName,
            location: note.location, text: note.sourceText, sourceRange: note.sourceRange, selectedText: note.selectedText))
        draft.note = note.note; draft.readingNoteID = note.id; draft.readingNoteUpdatedAt = note.updatedAt
        draft.markingStyle = note.style; draft.ink = note.color
        return draft
    }
    func addDocumentPassageToChat(_ passage: DocumentPassage) {
        pendingDocumentPassage = passage
        surface = .chat
        if chat.selected == nil { chatPickerRequested = true }
        else { applyPendingDocumentChat() }
    }
    func addReadingNotesToChat() {
        queueReadingNotesToChat(documentReadingNotes)
    }
    func queueReadingNotesToChat(_ notes: [ReadingNote]) {
        let prompt = DocumentReadingNotes.groupedPrompt(notes: notes)
        guard !prompt.isEmpty else { return }
        pendingDocumentPrompt = prompt
        pendingAnnotationReferences = annotationReferences(for: notes.map(\.id))
        surface = .chat
        if chat.selected == nil { chatPickerRequested = true }
        else { applyPendingDocumentChat() }
    }
    func applyPendingDocumentChat() {
        guard chat.selected != nil else { return }
        var added = false
        if let passage = pendingDocumentPassage {
            let previousID = chat.quote?.id
            if let previousID { annotationReferencesByQuote.removeValue(forKey: previousID) }
            let quote = RemoteChatModel.Quote(text: passage.text, sourceRowID: "document:\(passage.documentID)", sourceLabel: passage.citation)
            chat.quote = quote
            pendingDocumentPassage = nil; added = true
        }
        if let prompt = pendingDocumentPrompt {
            let message: String
            if let parts = AnnotationMessageParts(prompt) {
                // Keep existing context when another annotation is added before sending.
                let previous = chat.quote
                let previousReferences = previous.flatMap { annotationReferencesByQuote[$0.id] } ?? []
                if let previousID = previous?.id { annotationReferencesByQuote.removeValue(forKey: previousID) }
                let passage = previous.map { $0.text + "\n\n---\n\n" } ?? ""
                let label = previous.map { ($0.sourceLabel ?? "Passage cité") + " · " } ?? ""
                let article = prompt.hasPrefix("Article Zotero : ") ? String(prompt.prefix { $0 != "\n" }) + "\n\n" : ""
                let quote = RemoteChatModel.Quote(text: passage + article + parts.passage, sourceRowID: "reading-notes",
                                                  sourceLabel: label + parts.citation)
                chat.quote = quote
                let references = previousReferences + pendingAnnotationReferences
                if !references.isEmpty { annotationReferencesByQuote[quote.id] = references }
                message = parts.note
            } else { message = prompt }
            if !message.isEmpty && !draft.hasSuffix(message) {
                draft += (draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "" : "\n\n") + message
            }
            chat.updateDraft(draft); pendingDocumentPrompt = nil; pendingAnnotationReferences.removeAll(); added = true
        }
        if added { focusChatRequest = UUID() }
    }
}

/// Writes or changes a note on a passage of a text document.
struct ReadingAnnotationEditor: View {
    let workspace: WorkspaceModel
    @Bindable var draft: AnnotationDraft
    let close: () -> Void
    @State private var failure: String?
    @State private var originalNote = ""
    @State private var cacheKey = ""
    @State private var finished = false
    private var quote: String {
        if let words = draft.passage.selectedText { return words }
        return draft.passage.fileName.hasSuffix(".tex") ? AnnotationExcerpt.prose(draft.passage.text) : draft.passage.text
    }

    var body: some View {
        NotePanel(quote: quote, note: $draft.note, ink: $draft.ink, style: $draft.markingStyle, failure: failure, id: "readingNote",
                  remove: draft.readingNoteID == nil ? nil : { remove() },
                  cite: cite, keep: { if save() != nil { finish() } }, close: finish)
        .task(id: draft.id) {
            originalNote = draft.note
            cacheKey = "atelier.annotationDraft." + workspace.readingNoteKey
                + "." + String(draft.passage.sourceRange?.location ?? 0)
                + "." + String(draft.passage.sourceRange?.length ?? 0)
                + "." + (draft.readingNoteID?.uuidString ?? "new")
                + "." + SHA256.hash(data: Data(draft.passage.text.utf8)).map { String(format: "%02x", $0) }.joined()
            if let saved = UserDefaults.standard.dictionary(forKey: cacheKey),
               saved["source"] as? String == draft.passage.text,
               saved["original"] as? String == originalNote,
               let note = saved["note"] as? String {
                draft.note = note
                if let raw = saved["style"] as? String, let value = PDFMark.Style(rawValue: raw) { draft.markingStyle = value }
                if let raw = saved["ink"] as? String, let value = AnnotationInk(stored: raw) { draft.ink = value }
            }
        }
        .onChange(of: draft.note) { _, _ in cacheDraft() }
        .onChange(of: draft.markingStyle) { _, _ in cacheDraft() }
        .onChange(of: draft.ink) { _, _ in cacheDraft() }
    }
    private func cacheDraft() {
        guard !cacheKey.isEmpty, !finished else { return }
        UserDefaults.standard.set(["source": draft.passage.text, "original": originalNote, "note": draft.note,
            "style": draft.markingStyle.rawValue, "ink": draft.ink.rawValue], forKey: cacheKey)
    }
    private func finish() {
        finished = true
        if !cacheKey.isEmpty { UserDefaults.standard.removeObject(forKey: cacheKey) }
        close()
    }
    private func save() -> ReadingNote? {
        guard workspace.documentID == draft.passage.documentID, let range = draft.passage.sourceRange else {
            failure = "Ce document a changé. Rouvre le passage pour l’annoter."; return nil
        }
        do {
            return try workspace.readingNotes.upsert(id: draft.readingNoteID, documentKey: workspace.readingNoteKey,
                fileName: draft.passage.fileName, location: draft.passage.location,
                selectedText: draft.passage.selectedText ?? draft.passage.text, sourceText: draft.passage.text,
                sourceRange: range, source: workspace.source, note: draft.note, style: draft.markingStyle, ink: draft.ink)
        } catch { failure = error.localizedDescription; return nil }
    }
    /// A passage quoted without a word about it needs no note.
    private func cite() {
        if draft.readingNoteID == nil, draft.note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let passage = draft.passage
            finish(); workspace.addDocumentPassageToChat(passage)
        } else if let note = save() { finish(); workspace.queueReadingNotesToChat([note]) }
    }
    private func remove() {
        guard let id = draft.readingNoteID else { return }
        do { try workspace.readingNotes.remove(id: id); finish() } catch { failure = error.localizedDescription }
    }
}

extension WorkspaceModel {
    /// The notes of a text document, in the order one reads them.
    func readingEntries(open: @escaping (ReadingNote) -> Void) -> [NoteEntry] {
        documentReadingNotes.map { note in
            let latex = note.fileName.hasSuffix(".tex") && note.selectedText == note.sourceText
            var entry = NoteEntry(id: note.id.uuidString, quote: latex ? AnnotationExcerpt.prose(note.selectedText) : note.selectedText, note: note.note, ink: note.color,
                                  place: note.resolvedRange(in: source) == nil ? "Passage changé depuis" : note.location,
                                  open: { open(note) })
            entry.edit = { self.annotationDraft = self.readingDraft(for: note) }
            entry.cite = { self.queueReadingNotesToChat([note]) }
            entry.remove = {
                try self.readingNotes.remove(id: note.id)
                return { try self.readingNotes.restore(note) }
            }
            return entry
        }
    }
}
