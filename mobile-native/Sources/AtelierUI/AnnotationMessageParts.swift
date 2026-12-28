import SwiftUI

/// Both annotation notes and composer quotes retain their complete text in
/// history. Parse their envelopes only for presentation, never for transport.
struct AnnotationMessageParts: Equatable {
    let citation: String
    let passage: String
    let note: String

    init?(_ text: String, attachmentNames: [String] = []) {
        let readingIntroduction = "Voici mes remarques de lecture. Propose des révisions en tenant compte de chaque remarque."
        if text.hasPrefix(readingIntroduction + "\n\n") {
            let body = String(text.dropFirst(readingIntroduction.count + 2))
            // Locate headings without splitting the payload: excerpts and notes may contain Markdown rules.
            guard let headings = try? NSRegularExpression(pattern: #"(?m)^([^\n]+ — [^\n]+)\nCitation :\n"#) else { return nil }
            let matches = headings.matches(in: body, range: NSRange(body.startIndex..., in: body))
            guard matches.first?.range.location == 0,
                  body.contains("\n\nSource exacte :\n"), body.contains("\n\nRemarque :\n") else { return nil }
            let labels = matches.map { (body as NSString).substring(with: $0.range(at: 1)) }
            citation = labels.count == 1 ? labels[0] : "\(labels.count) annotations · " + labels[0]
            passage = body
            note = readingIntroduction
            return
        }
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var index = 0
        var annotationNoteEnvelope = false
        if lines.first?.hasPrefix("Article Zotero : ") == true { index += 1 }
        guard index < lines.count else { return nil }
        if lines[index].hasPrefix("Document : ") {
            citation = String(lines[index].dropFirst("Document : ".count))
            guard !citation.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
            index += 1
            while index < lines.count && lines[index].isEmpty { annotationNoteEnvelope = true; index += 1 }
            guard index < lines.count, lines[index] == "Passage cité :" else { return nil }
        } else if index == 0 && lines[index] == "Passage cité de la conversation :" {
            citation = "Passage de la conversation"
        } else { return nil }
        index += 1
        var quoted: [String] = []
        while index < lines.count {
            let line = lines[index]
            if line.hasPrefix("> ") { quoted.append(String(line.dropFirst(2))) }
            else if line == ">" { quoted.append("") }
            else { break }
            index += 1
        }
        guard !quoted.isEmpty, index == lines.count || lines[index].isEmpty else { return nil }
        passage = quoted.joined(separator: "\n")
        // Consume the envelope separator, keeping the user's paragraphs intact.
        if index < lines.count { index += 1 }
        if annotationNoteEnvelope && index < lines.count && lines[index] == "Ma note :" { index += 1 }
        var message = lines[index...].joined(separator: "\n")
        if !attachmentNames.isEmpty {
            let footer = "\n\nPièces jointes : " + attachmentNames.map { URL(fileURLWithPath: $0).lastPathComponent }.joined(separator: ", ")
            if message.hasSuffix(footer) { message.removeLast(footer.count) }
        }
        note = message
    }
}
