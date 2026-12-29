import SwiftUI

struct LatexReadingBlock: Identifiable {
    let id: Int
    let source: String
    let display: String
    let firstLine: Int
    let lastLine: Int

    func selectedSource(_ selected: String, occurrence: Int? = nil, occurrences: Int? = nil, anchor: NSRange? = nil) -> (text: String, firstLine: Int, lastLine: Int, range: NSRange, occurrence: Int, occurrences: Int)? {
        let raw = source as NSString
        let units = Array(source.utf16)
        var excluded = Set<Int>()
        for pattern in [#"\\(?:label)\{[^{}]*\}"#, #"\\[a-zA-Z@]+\*?"#] {
            guard let regex = try? NSRegularExpression(pattern: pattern) else { continue }
            for match in regex.matches(in: source, range: NSRange(location: 0, length: raw.length)) {
                excluded.formUnion(match.range.location..<NSMaxRange(match.range))
            }
        }
        var visible: [UInt16] = [], offsets: [Int] = []
        for (index, unit) in units.enumerated() {
            if excluded.contains(index) || [123,125,91,93,36].contains(Int(unit)) { continue }
            let whitespace = [9,10,13,32,126].contains(Int(unit))
            if whitespace && visible.last == 32 { continue }
            visible.append(whitespace ? 32 : unit); offsets.append(index)
        }
        let normalized = String(decoding: visible, as: UTF16.self) as NSString
        let needle = selected.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
            .replacingOccurrences(of: "[", with: "").replacingOccurrences(of: "]", with: "")
        guard !needle.isEmpty else { return nil }
        var matches: [NSRange] = [], cursor = 0
        while cursor < normalized.length {
            let found = normalized.range(of: needle, range: NSRange(location: cursor, length: normalized.length - cursor))
            if found.location == NSNotFound { break }
            matches.append(found); cursor = NSMaxRange(found)
        }
        let index: Int
        if let anchor {
            guard let found = matches.firstIndex(where: { offsets[$0.location] == anchor.location }) else { return nil }
            index = found
        } else if let occurrence, let occurrences {
            guard occurrences == matches.count, matches.indices.contains(occurrence) else { return nil }
            index = occurrence
        } else {
            guard matches.count == 1 else { return nil }; index = 0
        }
        let found = matches[index]
        guard NSMaxRange(found) <= offsets.count else { return nil }
        let start = offsets[found.location]
        var end = offsets[NSMaxRange(found) - 1] + 1
        var span = raw.substring(with: NSRange(location: start, length: end-start))
        var balance = span.filter { $0 == "{" }.count - span.filter { $0 == "}" }.count
        while balance > 0 && end < units.count && units[end] == 125 { end += 1; balance -= 1 }
        guard balance == 0 else { return nil }
        span = raw.substring(with: NSRange(location: start, length: end-start))
        var depth = 0
        for character in span {
            if character == "{" { depth += 1 }
            if character == "}" { depth -= 1 }
            if depth < 0 { return nil }
        }
        let first = firstLine + raw.substring(to: start).filter { $0.isNewline }.count
        return (span, first, first + span.dropLast().filter { $0.isNewline }.count, NSRange(location: start, length: end-start), index, matches.count)
    }

    static func parse(_ source: String) -> [Self] {
        var result: [Self] = []
        var lines: [String] = []
        var start = 1
        var inDocument = !source.contains("\\begin{document}")
        func flush(_ end: Int) {
            guard !lines.isEmpty else { return }
            let raw = lines.joined(separator: "\n")
            var prose = raw
            for (pattern, replacement) in [
                (#"(?m)^\s*%[^\n]*"#, ""),
                (#"\\(?:sub)*section\*?\{([^{}]*)\}"#, "## $1"),
                (#"\\(?:textbf|mathbf)\{([^{}]*)\}"#, "**$1**"),
                (#"\\(?:emph|textit)\{([^{}]*)\}"#, "*$1*"),
                (#"\\(?:label)\{[^{}]*\}"#, ""),
                (#"\\(?:cite\w*|ref|eqref)\{([^{}]*)\}"#, "[$1]"),
                (#"\\(?:begin|end)\{(?:itemize|enumerate)\}"#, ""),
                (#"\\item\s*"#, "\n- "),
                (#"\\%"#, "%"), (#"\\&"#, "&"), (#"~"#, " ")
            ] {
                prose = prose.replacingOccurrences(of: pattern, with: replacement, options: .regularExpression)
            }
            if !prose.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                result.append(Self(id: start, source: raw, display: prose, firstLine: start, lastLine: end))
            }
            lines = []
        }
        for (index, line) in source.components(separatedBy: "\n").enumerated() {
            if line.contains("\\begin{document}") { inDocument = true; continue }
            if line.contains("\\end{document}") { flush(index); break }
            guard inDocument else { continue }
            if line.trimmingCharacters(in: .whitespaces).isEmpty { flush(index); continue }
            if lines.isEmpty { start = index + 1 }
            lines.append(line)
        }
        flush(source.components(separatedBy: "\n").count)
        return result
    }
}
