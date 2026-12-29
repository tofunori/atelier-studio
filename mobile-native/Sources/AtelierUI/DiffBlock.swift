import SwiftUI

/// What changed in a file, whole lines at their real size: no box that scrolls
/// inside the page. A long change opens in full on demand.
struct DiffBlock: View {
    struct Line: Identifiable, Equatable {
        enum Kind { case same, added, removed, gap }
        let id: Int
        let text: String
        let kind: Kind
    }
    let lines: [Line]
    var limit = 24
    @State private var expanded = false

    init(lines: [Line], limit: Int = 24) { self.lines = lines; self.limit = limit }
    init(before: String, after: String, limit: Int = 24) {
        lines = Self.lines(before: before, after: after); self.limit = limit
    }
    init(unified: String, limit: Int = 24) { lines = Self.lines(unified: unified); self.limit = limit }

    nonisolated static func lines(before: String, after: String) -> [Line] {
        let hunks = DocumentChangeHunk.group(DocumentChangeLine.compare(previous: before, current: after), context: 2)
        var result: [Line] = []
        for hunk in hunks {
            if !result.isEmpty { result.append(Line(id: result.count, text: "", kind: .gap)) }
            for line in hunk.lines {
                result.append(Line(id: result.count, text: line.text, kind: line.kind == .added ? .added : line.kind == .removed ? .removed : .same))
            }
        }
        return result
    }
    nonisolated static func lines(unified: String) -> [Line] {
        var result: [Line] = []
        for raw in unified.components(separatedBy: "\n") {
            if raw.hasPrefix("+++") || raw.hasPrefix("---") || raw.hasPrefix("diff ") || raw.hasPrefix("index ") || raw.hasPrefix("\\") { continue }
            if raw.hasPrefix("@@") {
                if !result.isEmpty { result.append(Line(id: result.count, text: "", kind: .gap)) }
                continue
            }
            let kind: Line.Kind = raw.hasPrefix("+") ? .added : raw.hasPrefix("-") ? .removed : .same
            result.append(Line(id: result.count, text: kind == .same && !raw.hasPrefix(" ") ? raw : String(raw.dropFirst()), kind: kind))
        }
        while result.last?.text.isEmpty == true { result.removeLast() }
        return result
    }
    nonisolated static func counts(_ lines: [Line]) -> (added: Int, removed: Int) {
        (lines.count { $0.kind == .added }, lines.count { $0.kind == .removed })
    }

    var body: some View {
        let shown = expanded ? lines : Array(lines.prefix(limit))
        VStack(alignment: .leading, spacing: 0) {
            ForEach(shown) { line in
                if line.kind == .gap {
                    Rectangle().fill(AtelierTheme.separator).frame(height: 1).padding(.vertical, 6)
                } else {
                    Text(line.text.isEmpty ? " " : line.text)
                        .font(.footnote.monospaced())
                        .foregroundStyle(line.kind == .same ? AtelierTheme.secondaryText : AtelierTheme.text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 12).padding(.vertical, 1)
                        .background(line.kind == .added ? AtelierTheme.added : line.kind == .removed ? AtelierTheme.deleted : .clear)
                        .accessibilityLabel((line.kind == .added ? "Ajouté : " : line.kind == .removed ? "Retiré : " : "") + line.text)
                }
            }
            if lines.count > limit {
                Button(expanded ? "Replier" : "Afficher les \(lines.count) lignes") { expanded.toggle() }
                    .font(.footnote.weight(.medium)).foregroundStyle(AtelierTheme.secondaryText)
                    .buttonStyle(.plain).padding(.horizontal, 12).frame(minHeight: 40)
            }
        }
        .padding(.vertical, 8)
        .background(AtelierTheme.control.opacity(0.6))
        .clipShape(RoundedRectangle(cornerRadius: AtelierTheme.cardRadius, style: .continuous))
        .textSelection(.enabled)
    }
}

/// A few blocks of Markdown in the system font: a plan, a note. Not for
/// equations or tables, which the chat's own renderer draws.
struct PlainMarkdown: View {
    enum Block: Equatable {
        case heading(String), paragraph(String), item(String, mark: String, depth: Int), code(String)
    }
    let blocks: [Block]
    init(_ text: String) { blocks = Self.parse(text) }

    static func parse(_ text: String) -> [Block] {
        var blocks: [Block] = [], paragraph: [String] = [], code: [String]? = nil
        func close() {
            if !paragraph.isEmpty { blocks.append(.paragraph(paragraph.joined(separator: " "))); paragraph = [] }
        }
        for raw in text.components(separatedBy: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("```") {
                if let lines = code { blocks.append(.code(lines.joined(separator: "\n"))); code = nil } else { close(); code = [] }
                continue
            }
            if code != nil { code?.append(raw); continue }
            if line.isEmpty { close(); continue }
            if line.hasPrefix("#") {
                close(); blocks.append(.heading(line.drop { $0 == "#" }.trimmingCharacters(in: .whitespaces))); continue
            }
            let depth = min(3, raw.prefix { $0 == " " }.count / 2)
            if let bullet = ["- [ ] ", "- [x] ", "- ", "* ", "• "].first(where: line.hasPrefix) {
                close(); blocks.append(.item(String(line.dropFirst(bullet.count)), mark: "•", depth: depth)); continue
            }
            if let match = line.firstMatch(of: /^(\d{1,3})[.)]\s+/) {
                close(); blocks.append(.item(String(line[match.range.upperBound...]), mark: match.output.1 + ".", depth: depth)); continue
            }
            if case .item(let words, let mark, let level)? = blocks.last, paragraph.isEmpty, raw.hasPrefix("  ") {
                blocks[blocks.count - 1] = .item(words + " " + line, mark: mark, depth: level); continue
            }
            paragraph.append(line)
        }
        if let lines = code { blocks.append(.code(lines.joined(separator: "\n"))) }
        close()
        return blocks
    }
    /// The words alone, for a voice: neither marks nor code.
    static func spoken(_ text: String) -> String {
        parse(text).compactMap { block -> String? in
            switch block {
            case .heading(let words), .paragraph(let words): String(inline(words).characters)
            case .item(let words, _, _): String(inline(words).characters)
            case .code: nil
            }
        }.joined(separator: "\n")
    }
    static func inline(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
                switch block {
                case .heading(let text):
                    Text(Self.inline(text)).font(.body.weight(.semibold)).padding(.top, index == 0 ? 0 : 6)
                case .paragraph(let text): Text(Self.inline(text))
                case .item(let text, let mark, let depth):
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(mark).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit()
                        Text(Self.inline(text))
                    }.padding(.leading, CGFloat(depth) * 16)
                case .code(let text): CommandBlock(text: text)
                }
            }
        }
        .font(.callout).foregroundStyle(AtelierTheme.text)
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }
}
