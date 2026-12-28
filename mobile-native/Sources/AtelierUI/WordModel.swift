import SwiftUI

/// A Word document the way the Mac tells it: its text, its tracked changes and
/// its comments. The file itself stays on the Mac.
struct WordFile: Decodable, Sendable {
    struct Piece: Decodable, Sendable {
        let text: String; let rev: String?; let change: Int?; let comments: [Int]?
        /// Struck out: absent from the text one reads.
        var gone: Bool { rev == "del" || rev == "moveFrom" }
    }
    struct Paragraph: Decodable, Sendable {
        let id: String; let heading: Int?; let deleted: Bool?; let segments: [Piece]
        var text: String { segments.filter { !$0.gone }.map(\.text).joined() }
    }
    struct Change: Decodable, Sendable {
        let id: Int; let kind: String; let author: String; let date: String?; let paragraph: String?; let text: String; let group: Int?; let agent: String?
    }
    struct Comment: Decodable, Sendable {
        let id: Int; let author: String; let date: String?; let text: String; let parent: Int?; let done: Bool; let paragraph: String?; let quote: String; let agent: String?
    }
    let revision: String
    /// The name that signs what is written from here.
    let me: String?
    let paragraphs: [Paragraph]
    let changes: [Change]
    let comments: [Comment]
    let canUndo: Bool

    /// Word writes the local hour and calls it « Z ».
    static func date(_ text: String?) -> Date? {
        let numbers = (text ?? "").split { !$0.isNumber }.compactMap { Int($0) }
        guard numbers.count >= 5 else { return nil }
        return Calendar(identifier: .gregorian).date(from: DateComponents(year: numbers[0], month: numbers[1], day: numbers[2], hour: numbers[3], minute: numbers[4]))
    }
}

/// What is decided in one touch: one or several tracked changes made together.
struct WordEdit: Identifiable, Equatable, Sendable {
    struct Run: Equatable, Sendable {
        enum Kind: Sendable { case same, removed, added }
        let kind: Kind
        var text: String
    }
    /// Its mark in the page.
    let id: String
    let change: Int
    let paragraph: String?
    /// The words around it, those it takes away and those it brings.
    let runs: [Run]
    /// What it is when no word shows it: « Mise en forme ».
    let nature: String?
    /// The heading it stands under.
    let section: String?
    let author: String
    let date: Date?
}

struct WordThread: Identifiable, Equatable, Sendable {
    struct Message: Identifiable, Equatable, Sendable { let id: Int; let author: String; let text: String; let date: Date? }
    let id: Int
    let quote: String
    let paragraph: String?
    let done: Bool
    let messages: [Message]
}

/// What the screens need of a document, read once, away from the main thread.
struct WordReading: Equatable, Sendable {
    let revision: String
    /// In the order of the text.
    let edits: [WordEdit]
    let threads: [WordThread]
    /// The current text of each paragraph, to tell an assistant what is around a passage.
    let texts: [String: String]
    let canUndo: Bool
    var open: [WordThread] { threads.filter { !$0.done } }
    /// The remark a change answers: the open one on the same paragraph.
    func remark(on edit: WordEdit) -> WordThread? { edit.paragraph.flatMap { place in open.first { $0.paragraph == place } } }

    init(_ data: Data) throws { self.init(try JSONDecoder().decode(WordFile.self, from: data)) }
    init(_ file: WordFile) {
        revision = file.revision; canUndo = file.canUndo
        texts = Dictionary(file.paragraphs.map { ($0.id, $0.text) }, uniquingKeysWith: { first, _ in first })
        let me = file.me
        func name(_ author: String, _ agent: String?) -> String { agent ?? (author == me ? "Toi" : author) }

        let gesture = Dictionary(file.changes.map { ($0.id, $0.group ?? $0.id) }, uniquingKeysWith: { first, _ in first })
        let place = Dictionary(file.paragraphs.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { first, _ in first })
        var seen: [Int: (paragraph: Int, first: Int, last: Int)] = [:], quoted: [Int: Int] = [:], sections: [String?] = []
        var section: String?
        for (index, paragraph) in file.paragraphs.enumerated() {
            if paragraph.heading != nil, paragraph.deleted != true {
                let title = paragraph.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !title.isEmpty { section = title }
            }
            sections.append(section)
            for (at, piece) in paragraph.segments.enumerated() {
                for comment in piece.comments ?? [] where quoted[comment] == nil { quoted[comment] = index }
                guard piece.rev != nil, let change = piece.change else { continue }
                let id = gesture[change] ?? change
                if let known = seen[id] { if known.paragraph == index { seen[id]?.last = at } }
                else { seen[id] = (index, at, at) }
            }
        }

        var order: [Int] = [], first: [Int: WordFile.Change] = [:]
        for change in file.changes {
            let id = change.group ?? change.id
            if first[id] == nil { order.append(id); first[id] = change }
        }
        func rank(_ id: Int) -> (Int, Int) {
            if let spot = seen[id] { return (spot.paragraph, spot.first) }
            return (first[id]?.paragraph.flatMap { place[$0] } ?? .max, 0)
        }
        let ranked: [Int] = order.enumerated().map { (id: $0.element, rank: rank($0.element), index: $0.offset) }
            .sorted { ($0.rank.0, $0.rank.1, $0.index) < ($1.rank.0, $1.rank.1, $1.index) }.map(\.id)
        edits = ranked.compactMap { id -> WordEdit? in
            guard let change = first[id] else { return nil }
            let spot = seen[id], index = spot?.paragraph ?? change.paragraph.flatMap { place[$0] }
            let runs: [WordEdit.Run], nature: String?
            if let spot {
                runs = Self.excerpt(file.paragraphs[spot.paragraph].segments, spot.first...spot.last) { $0.change.map { gesture[$0] ?? $0 } == id }
                nature = change.kind.hasPrefix("move") ? "Déplacé" : nil
            } else {
                let words = index.map { file.paragraphs[$0].text } ?? change.text
                runs = words.isEmpty ? [] : [.init(kind: .same, text: Self.head(words, 90))]
                nature = Self.nature(change.kind)
            }
            return WordEdit(id: String(id), change: id, paragraph: index.map { file.paragraphs[$0].id }, runs: runs, nature: nature,
                            section: index.flatMap { sections[$0] }, author: name(change.author, change.agent), date: WordFile.date(change.date))
        }

        // A reply whose first comment is gone from the file stands on its own, as it does in the page.
        let known = Set(file.comments.map(\.id))
        let answers: [(Int, Int)] = file.comments.compactMap { comment in
            guard let parent = comment.parent, known.contains(parent) else { return nil }
            return (comment.id, parent)
        }
        let parents = Dictionary(answers, uniquingKeysWith: { first, _ in first })
        func root(_ id: Int) -> Int {
            var at = id
            for _ in 0..<file.comments.count { guard let up = parents[at] else { break }; at = up }
            return at
        }
        let talk = Dictionary(grouping: file.comments) { root($0.id) }
        threads = file.comments.enumerated().filter { parents[$0.element.id] == nil }
            .sorted { (quoted[$0.element.id] ?? .max, $0.offset) < (quoted[$1.element.id] ?? .max, $1.offset) }
            .map { _, comment in
                WordThread(id: comment.id, quote: comment.quote, paragraph: comment.paragraph, done: comment.done,
                           messages: (talk[comment.id] ?? []).map { .init(id: $0.id, author: name($0.author, $0.agent), text: $0.text, date: WordFile.date($0.date)) })
            }
    }

    private static func nature(_ kind: String) -> String {
        switch kind {
        case "format": "Mise en forme"
        case "paragraph-ins": "Nouveau paragraphe"
        case "paragraph-del": "Paragraphes réunis"
        case "row-ins": "Rangées ajoutées au tableau"
        case "row-del": "Rangées retirées du tableau"
        case "cell": "Cellule du tableau"
        default: "Autre changement"
        }
    }
    /// The change in its sentence: a few words before, all of it, a few after.
    static func excerpt(_ pieces: [WordFile.Piece], _ range: ClosedRange<Int>, mine: (WordFile.Piece) -> Bool) -> [WordEdit.Run] {
        var runs: [WordEdit.Run] = []
        func add(_ kind: WordEdit.Run.Kind, _ text: String) {
            guard !text.isEmpty else { return }
            if runs.last?.kind == kind { runs[runs.count - 1].text += text; return }
            // Two words that replace each other never touch.
            if let last = runs.last, last.kind != .same, kind != .same, last.text.last?.isWhitespace != true, text.first?.isWhitespace != true {
                runs.append(.init(kind: .same, text: " "))
            }
            runs.append(.init(kind: kind, text: text))
        }
        add(.same, tail(pieces[..<range.lowerBound].filter { !$0.gone }.map(\.text).joined(), 32))
        for piece in pieces[range] {
            if mine(piece), piece.rev != nil { add(piece.gone ? .removed : .added, piece.text) }
            else if !piece.gone { add(.same, piece.text) }
        }
        add(.same, head(pieces[(range.upperBound + 1)...].filter { !$0.gone }.map(\.text).joined(), 60))
        return runs
    }
    /// The start of a text, cut between two words.
    static func head(_ text: String, _ limit: Int) -> String {
        guard text.count > limit else { return text }
        let cut = text.prefix(limit)
        return String(cut.lastIndex(where: \.isWhitespace).map { cut[..<$0] } ?? cut) + "…"
    }
    static func tail(_ text: String, _ limit: Int) -> String {
        guard text.count > limit else { return text }
        let cut = text.suffix(limit)
        return "…" + String(cut.firstIndex(where: \.isWhitespace).map { cut[cut.index(after: $0)...] } ?? cut)
    }
}

/// The Word document on screen. Every gesture is written by the Mac, which
/// answers with the document as it became.
@MainActor @Observable
final class WordModel {
    let fileID: String?
    let name: String
    private(set) var data: Data
    /// What the page draws.
    private(set) var text: String
    private(set) var reading: WordReading?
    private(set) var busy = false
    var problem: String?
    init(_ item: GalleryArtifact, data: Data, text: String) {
        fileID = item.fileID; name = item.name; self.data = data; self.text = text
    }
    /// The changes and the comments, once.
    func prepare() async {
        guard reading == nil else { return }
        let bytes = data
        do { reading = try await Task.detached(priority: .userInitiated) { try WordReading(bytes) }.value }
        catch { problem = "Les modifications de ce document n’ont pas pu être lues." }
    }
    private func adopt(_ next: Data) async throws {
        guard next != data || reading == nil else { return }
        let read = try await Task.detached(priority: .userInitiated) { (try WordReading(next), String(decoding: next, as: UTF8.self)) }.value
        data = next; reading = read.0; text = read.1
    }
    /// The Mac may have written in it since.
    func refresh(using gallery: GalleryModel) async {
        guard let fileID, !busy, gallery.hasAddress, let next = try? await gallery.chatRequest(["word", fileID], timeout: 60), !busy else { return }
        try? await adopt(next)
    }
    @discardableResult
    func send(_ body: [String: Any], to path: [String] = [], using gallery: GalleryModel) async -> Bool {
        guard let fileID, let reading, !busy else { return false }
        busy = true; problem = nil
        var body = body; body["revision"] = reading.revision
        do {
            try await adopt(try await gallery.chatRequest(["word", fileID] + path, body: body, timeout: 60))
            busy = false
            return true
        } catch {
            busy = false
            problem = error.localizedDescription
            // The file may have moved under the gesture: show what it is now.
            await refresh(using: gallery)
            return false
        }
    }
    /// The change to show after one is decided: the one that took its place.
    func next(after id: String?, in before: [WordEdit]) -> String? {
        let edits = reading?.edits ?? []
        guard !edits.isEmpty else { return nil }
        let index = before.firstIndex { $0.id == id } ?? 0
        return edits[min(index, edits.count - 1)].id
    }
}

extension WorkspaceModel {
    /// Sends a gesture and keeps the answer for when the Mac sleeps.
    @discardableResult
    func editWord(_ op: [String: Any]) async -> Bool { await keepWord(word) { await $0.send(["op": op], using: self.gallery) } }
    @discardableResult
    func undoWord() async -> Bool { await keepWord(word) { await $0.send([:], to: ["undo"], using: self.gallery) } }
    func refreshWord() async {
        guard !chat.isPreview else { return }
        _ = await keepWord(word) { await $0.refresh(using: self.gallery); return true }
    }
    private func keepWord(_ word: WordModel?, _ change: @MainActor (WordModel) async -> Bool) async -> Bool {
        guard let word else { return false }
        let before = word.data, done = await change(word)
        guard self.word === word, word.data != before else { return done }
        updateDocumentBytes(word.data); scheduleDocumentResume()
        // The home screen counts the same changes.
        if let id = word.fileID, let left = word.reading?.edits.count, let index = home.reviews.firstIndex(where: { $0.fileId == id }), left == 0 { home.reviews.remove(at: index) }
        return done
    }
}
