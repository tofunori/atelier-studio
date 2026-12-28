import SwiftUI

/// A message as its bubble says it: the words that were typed, and the passages
/// they are about, each with its own note. The text that travels never changes:
/// `composed` puts new words back exactly where the old ones were.
///
/// The Mac writes a passage after the words, on lines of its own:
/// `path (place) : « passage »`, then `Commentaire : note`. The reference is
/// `src/lib/annotationCards.ts`; what one reads, the other must read.
struct AskedText: Equatable {
    struct Passage: Equatable, Identifiable {
        let id: Int
        /// Where it comes from, in full: « revCK.docx · ¶ 12 ».
        let source: String
        /// The same, without the document when the passage above already names it.
        let label: String
        let text: String
        var note = ""
    }
    var words: String
    var passages: [Passage] = []
    /// A quote taken on the phone reads before the question; notes read after the words.
    var quoteFirst = false
    /// What stays untouched around the words that can be changed.
    private(set) var editable: String
    private var before = ""
    private var after = ""

    init(_ text: String) {
        words = text; editable = text
        if let parts = AnnotationMessageParts(text) { read(parts, in: text) } else { readNotes(in: text) }
    }

    /// In a line: the words, or else the first note, or else where the passage comes from.
    var line: String {
        let said: [String] = [words] + passages.map(\.note) + passages.map(\.source)
        return said.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty } ?? ""
    }

    /// The whole message with other words, its passages in place.
    func composed(_ words: String) -> String {
        let text = before + words + after
        return before.isEmpty && words.isEmpty ? text.trimmingCharacters(in: .newlines) : text
    }

    // MARK: Reading

    private mutating func read(_ parts: AnnotationMessageParts, in text: String) {
        words = parts.note; quoteFirst = true
        passages = [Passage(id: 0, source: parts.citation, label: parts.citation, text: parts.passage)]
        let plain = text.replacingOccurrences(of: "\r\n", with: "\n")
        editable = parts.note
        if plain.hasSuffix(parts.note) {
            before = String(plain.dropLast(parts.note.count))
        } else if plain.hasPrefix(parts.note) {
            after = String(plain.dropFirst(parts.note.count))
        } else { editable = text }
    }

    /// All or nothing: one passage that cannot be read leaves the message as it was written.
    private mutating func readNotes(in text: String) {
        guard text.contains(" : « "), text.contains(Self.noteMark) else { return }
        let place = #"(?:p\.)?L\d+(?:[-–]\d+)?|p\.\s*\d+|[a-z]*p\d+(?:-[a-z]*p\d+)?"#
        // A code file always says its lines, and a notebook its cell: without them it is only a sentence.
        let path = #"[^\n]+\.(?:tex|pdf|md|markdown|docx|ipynb(?= (?:Out)?\[)|[a-z0-9]{1,8}(?= \((?:p\.)?L\d))"#
        let person = #"(?<how>bulle de|brouillon de réponse à) (?<who>[^)\n]+)"#
        let pattern = ["^(?<path>", path, ")", #"(?<cell> (?:Out)?\[[^\]\n]*\])?"#,
                       #"(?: \((?:(?<place>"#, place, ")(?:, )?)?(?:", person, #")?\))? : « "#].joined()
        guard let header = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive, .anchorsMatchLines]) else { return }
        let whole = text as NSString
        func group(_ name: String, _ match: NSTextCheckingResult) -> String {
            let range = match.range(withName: name)
            return range.location == NSNotFound ? "" : whole.substring(with: range)
        }
        let matches = header.matches(in: text, range: NSRange(location: 0, length: whole.length)).filter {
            group("cell", $0).isEmpty || group("path", $0).lowercased().hasSuffix(".ipynb")
        }
        guard let first = matches.first else { return }
        var found: [Passage] = [], document = ""
        for (index, match) in matches.enumerated() {
            let start = match.range.location + match.range.length
            let end = index + 1 < matches.count ? matches[index + 1].range.location : whole.length
            let body = whole.substring(with: NSRange(location: start, length: end - start)).components(separatedBy: Self.noteMark)
            guard body.count == 2 else { return }
            let file = group("path", match), name = (file as NSString).lastPathComponent + group("cell", match)
            var details = [Self.place(group("place", match))]
            if file.lowercased().hasSuffix(".docx"), !group("who", match).isEmpty {
                let reply = group("how", match).lowercased().hasPrefix("brouillon")
                details.append((reply ? "réponse à " : "commentaire de ") + group("who", match))
            }
            details.removeAll(where: \.isEmpty)
            let same = file + group("cell", match) == document && !details.isEmpty
            let note = body[1].trimmingCharacters(in: .whitespacesAndNewlines)
            found.append(Passage(id: index, source: ([name] + details).joined(separator: " · "),
                                 label: (same ? details : [name] + details).joined(separator: " · "),
                                 text: body[0].trimmingCharacters(in: .whitespacesAndNewlines), note: note == "(voir passage)" ? "" : note))
            document = file + group("cell", match)
        }
        passages = found
        words = whole.substring(to: first.range.location)
        while words.last?.isWhitespace == true { words.removeLast() }
        settleEditable(in: text)
    }

    /// What « Modifier » opens: the words, or the only note when nothing else was typed.
    private mutating func settleEditable(in text: String) {
        if !words.isEmpty {
            editable = words; after = String(text.dropFirst(words.count))
        } else if passages.count == 1, !passages[0].note.isEmpty, let note = text.range(of: passages[0].note, options: [.backwards, .literal]) {
            editable = passages[0].note
            before = String(text[..<note.lowerBound]); after = String(text[note.upperBound...])
        } else {
            editable = ""; after = "\n\n" + text
        }
    }

    private static let noteMark = " »\nCommentaire : "

    /// `p12-p14` is « ¶ 12–14 », `p.4` is « p. 4 », `L12-14` is « L12–14 ».
    private static func place(_ raw: String) -> String {
        if raw.range(of: #"^[a-z]*p\d"#, options: .regularExpression) != nil {
            return "¶ " + raw.split(whereSeparator: { !$0.isASCII || !$0.isNumber }).joined(separator: "–")
        }
        return raw.replacingOccurrences(of: #"^p\.L"#, with: "L", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"^p\.\s*"#, with: "p. ", options: .regularExpression)
            .replacingOccurrences(of: #"(\d)-(\d)"#, with: "$1–$2", options: .regularExpression)
    }
}

/// The passages of a message whose words are being changed: a reminder, not a list to work in.
struct KeptPassages: View {
    let passages: [AskedText.Passage]
    var body: some View {
        ForEach(passages.prefix(3)) { AskedPassage(passage: $0) }
        if passages.count > 3 {
            Text(passages.count == 4 ? "et un autre passage" : "et \(passages.count - 3) autres passages")
                .font(.footnote).foregroundStyle(AtelierTheme.secondaryText)
        }
    }
}

/// A passage inside a message: where it comes from, its first lines, and a touch for the rest.
struct AskedPassage: View {
    let passage: AskedText.Passage
    var open: (() -> Void)? = nil
    var body: some View {
        if let open, !passage.text.isEmpty {
            Button(action: open) { words }.buttonStyle(.plain).accessibilityHint("Affiche le passage en entier")
        } else { words }
    }
    private var words: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(passage.label).lineLimit(1).truncationMode(.middle).foregroundStyle(AtelierTheme.secondaryText)
            if !passage.text.isEmpty { Text(passage.text).lineLimit(2).foregroundStyle(AtelierTheme.text2) }
        }
        .font(.footnote).multilineTextAlignment(.leading)
        .padding(.leading, 10)
        .overlay(alignment: .leading) { Capsule().fill(AtelierTheme.controlStrong).frame(width: 3) }
        .contentShape(Rectangle())
    }
}
