import Foundation
import PDFKit

// What each line of a page is, found once on the whole page: a title, a line of a
// paragraph, a reference, a note at its foot, a line of code.

extension PDFReadingExtractor {
    enum Role: Sendable {
        case text, heading, code
        /// A note at the foot of the page.
        case aside
        /// The first line of a reference, then the lines set in from it.
        case entry, hang
    }

    /// A page measured before it is read.
    struct Sheet {
        /// Its lines, each with its role.
        var lines: [Line]
        /// The height of a line of text, and the size of its letters: 0 when the PDF does not say it.
        let height: CGFloat
        let size: CGFloat
        /// From one line of a paragraph to the next.
        let step: CGFloat

        func smaller(_ line: Line) -> Bool { size > 0 && line.size > 0 && line.size < size * 0.93 }
        func larger(_ line: Line) -> Bool { size > 0 && line.size > size * 1.04 }
        /// Taller than the text. A font that PDFKit draws with other measures is not a larger one: the size of the letters decides.
        func tall(_ line: Line) -> Bool {
            if size > 0, line.size > 0 { return line.size > size * 1.1 && (line.core.height > height * 1.35 || line.size > size * 1.3) }
            return line.core.height > height * 1.35
        }
    }

    // MARK: Words

    /// The letters and the digits of a title, whatever its spaces, its ligatures and its dashes.
    static func key(_ text: String) -> String {
        String(PDFReadingSpacing.canonical(text).lowercased().unicodeScalars.filter(CharacterSet.alphanumerics.contains))
    }
    /// « 2.1. Prior distributions » without its number, which the plan of a PDF often leaves out.
    static func bare(_ title: String) -> String {
        key(title.replacingOccurrences(of: #"^\s*(?:\d{1,2}(?:\.\d+)*\.?|[A-Z](?:\.\d+)+\.?|[A-Z]\.|[IVX]+\.)\s+"#, with: "", options: .regularExpression))
    }
    static func numbered(_ text: String) -> Bool { text.range(of: #"^\d{1,2}(?:\.\d+)*\.?\s+\p{Lu}"#, options: .regularExpression) != nil }
    /// The whole line is the usual name of a section.
    static func usual(_ text: String) -> Bool {
        let names = #"Abstract|Summary|Introduction|Background|Methods?|Materials? and methods?|Data|Data and methods?|Results?|Results and discussion|Discussion|Conclusions?|References|Bibliography|Literature cited|Acknowledge?ments?|Appendix(?: [A-Z0-9])?|(?:Code and )?data availability(?: statement)?|Code availability|Author contributions?|Competing interests|Résumé|Méthodes?|Données et méthodes?|Résultats?|Conclusion|Remerciements|Références|Bibliographie"#
        return text.range(of: #"^(?:\d{1,2}\.?\s+)?(?:"# + names + #")\s*[:.]?$"#, options: [.regularExpression, .caseInsensitive]) != nil
    }
    private static func letters(_ text: String) -> Int { text.count(where: \.isLetter) }

    // MARK: Columns

    /// One range for a page set in one column, two for a page set in two: the long lines then keep to one side or the other.
    static func columns(_ lines: [Line], page: CGRect) -> [ClosedRange<CGFloat>] {
        let wordy = lines.indices.filter { !lines[$0].mono && words(lines[$0].text) >= 5 }
        let left = wordy.filter { lines[$0].bounds.maxX < page.midX + 8 }, right = wordy.filter { lines[$0].bounds.minX > page.midX - 8 }
        guard left.count >= 3, right.count >= 3, (left.count + right.count) * 10 >= wordy.count * 7 else { return [page.minX...page.maxX] }
        func range(_ side: [Int]) -> ClosedRange<CGFloat> {
            side.map { lines[$0].bounds.minX }.min()!...side.map { lines[$0].bounds.maxX }.max()!
        }
        return [range(left), range(right)]
    }

    // MARK: A page

    static func sheet(_ source: [Line], page: CGRect, firstPage: Bool = false, plan: Set<String> = []) -> Sheet {
        var lines = source
        for index in lines.indices { lines[index].role = .text; lines[index].named = false; lines[index].frame = lines[index].measured }
        let heights = lines.map(\.core.height).filter { $0 > 0 && $0.isFinite }.sorted()
        let height = heights.isEmpty ? 10 : heights[heights.count / 2]
        var counts: [CGFloat: Int] = [:]
        for line in lines where line.size > 0 && !line.mono { counts[(line.size * 10).rounded() / 10, default: 0] += line.text.count }
        let most = counts.max { $0.value < $1.value || ($0.value == $1.value && $0.key < $1.key) }?.key ?? 0
        // The columns from top to bottom, in the order one reads them.
        let ranges = columns(lines, page: page)
        let gutter = ranges.count > 1 ? (ranges[0].upperBound + ranges[1].lowerBound) / 2 : page.maxX
        var stacks = [[Int]](repeating: [], count: ranges.count)
        for index in lines.indices { stacks[ranges.count > 1 && lines[index].bounds.midX > gutter ? 1 : 0].append(index) }
        // Half a point apart, two pieces are on the same row.
        let rows = lines.map { ($0.core.minY * 2).rounded() }
        func before(_ one: Int, _ other: Int) -> Bool {
            if rows[one] != rows[other] { return rows[one] > rows[other] }
            return lines[one].bounds.minX == lines[other].bounds.minX ? one < other : lines[one].bounds.minX < lines[other].bounds.minX
        }
        stacks = stacks.map { $0.sorted(by: before) }
        var steps: [CGFloat] = []
        for stack in stacks {
            for (one, next) in zip(stack, stack.dropFirst()) {
                let step = lines[one].core.minY - lines[next].core.minY
                if step > height * 0.6, step < height * 2.5 { steps.append(step) }
            }
        }
        steps.sort()
        // A size that has nothing to do with the height of the letters is a PDF that scales them otherwise: it says nothing.
        let size = most > height * 0.5 && most < height * 1.6 ? most : 0
        var sheet = Sheet(lines: lines, height: height, size: size, step: steps.isEmpty ? height * 1.2 : steps[steps.count / 2])
        for stack in stacks {
            markCode(stack, in: &sheet)
            markAsides(stack, page: page, in: &sheet)
            markHeadings(stack, firstPage: firstPage, plan: plan, in: &sheet)
            markNumbers(stack, in: &sheet)
            markReferences(stack, in: &sheet)
        }
        return sheet
    }

    /// The row over a line, past the pieces of its own row.
    private static func over(_ place: Int, _ stack: [Int], _ sheet: Sheet) -> (index: Int, step: CGFloat)? {
        let foot = sheet.lines[stack[place]].core.minY
        for index in stack[..<place].reversed() {
            let step = sheet.lines[index].core.minY - foot
            if step > sheet.height * 0.5 { return (index, step) }
        }
        return nil
    }
    private static func under(_ place: Int, _ stack: [Int], _ sheet: Sheet) -> (index: Int, step: CGFloat)? {
        let foot = sheet.lines[stack[place]].core.minY
        for index in stack[(place + 1)...] {
            let step = foot - sheet.lines[index].core.minY
            if step > sheet.height * 0.5 { return (index, step) }
        }
        return nil
    }

    /// Lines set from end to end in the letters of a typewriter. An address that ends a paragraph belongs to it.
    private static func markCode(_ stack: [Int], in sheet: inout Sheet) {
        for place in stack.indices where sheet.lines[stack[place]].mono {
            if let above = over(place, stack, sheet), above.step < sheet.step * 1.25, sheet.lines[above.index].role == .text { continue }
            // Nor is the address at the end of a row of words.
            let box = sheet.lines[stack[place]].core
            if stack.contains(where: { !sheet.lines[$0].mono && letters(sheet.lines[$0].text) > 0 && beside(sheet.lines[$0].core, box) }) { continue }
            sheet.lines[stack[place]].role = .code
        }
    }

    /// Small lines under all the others, from the first one that opens with a mark.
    private static func markAsides(_ stack: [Int], page: CGRect, in sheet: inout Sheet) {
        var start = stack.count
        while start > 0, sheet.smaller(sheet.lines[stack[start - 1]]) || letters(sheet.lines[stack[start - 1]].text) == 0 { start -= 1 }
        guard start > 0, let first = (start..<stack.count).first(where: { marked(sheet.lines[stack[$0]].text) }) else { return }
        guard sheet.lines[stack[first]].core.maxY < page.minY + page.height * 0.35, let above = over(first, stack, sheet),
              !usual(sheet.lines[above.index].text) else { return }
        for index in stack[first...] { sheet.lines[index].role = .aside }
    }
    /// « 11Exceptions known to us… », « * Corresponding author ».
    static func marked(_ text: String) -> Bool {
        text.range(of: #"^\s*(?:\d{1,2}|[*∗†‡§¶])\s*\p{L}"#, options: .regularExpression) != nil
    }

    private static func markHeadings(_ stack: [Int], firstPage: Bool, plan: Set<String>, in sheet: inout Sheet) {
        // The titles the PDF itself lists are sure, on one line or on several.
        for place in stack.indices where !plan.isEmpty && sheet.lines[stack[place]].role == .text {
            var words = "", run: [Int] = []
            for index in stack[place...].prefix(3) {
                guard sheet.lines[index].role == .text else { break }
                words += (words.isEmpty ? "" : " ") + sheet.lines[index].text; run.append(index)
                guard words.count < 240 else { break }
                guard plan.contains(bare(words)) else { continue }
                for found in run { sheet.lines[found].role = .heading; sheet.lines[found].named = true }
                break
            }
        }
        let bold = boldHeadings(sheet.lines)
        for place in stack.indices {
            let index = stack[place], line = sheet.lines[index]
            guard line.role == .text, line.text.count < 180 else { continue }
            let above = over(place, stack, sheet), below = under(place, stack, sheet)
            // Inside a sentence, a line is never a title, whatever its letters.
            if let above, sheet.lines[above.index].role == .text, above.step < sheet.step * 1.25,
               line.text.first?.isLowercase == true, !endsSentence(sheet.lines[above.index].text) { continue }
            let count = letters(line.text)
            if sheet.tall(line) {
                // A large first letter opens a paragraph; a large number is the one of a section.
                if count >= 3 || (count == 0 && line.text.contains(where: \.isNumber)) { sheet.lines[index].role = .heading }
                continue
            }
            guard count >= 3, !line.mono else { continue }
            if bold.contains(index) {
                if !gapped(line) || numbered(line.text) { sheet.lines[index].role = .heading }
                continue
            }
            let apart = above.map { $0.step > sheet.step * 1.3 } ?? true, alone = apart && (below.map { $0.step > sheet.step * 1.1 } ?? true)
            guard apart, line.text.count < 100 else { continue }
            if usual(line.text) { sheet.lines[index].role = .heading; continue }
            guard alone, !endsSentence(line.text), !line.text.contains("=") else { continue }
            if numbered(line.text) {
                // « 1. The snow is measured » is an item of a list; « 2.1 Snow » is not.
                let deep = line.text.range(of: #"^\d{1,2}\.\d"#, options: .regularExpression) != nil
                if deep || line.slanted || sheet.larger(line) || line.text == line.text.uppercased() { sheet.lines[index].role = .heading }
            } else if line.slanted, !firstPage, line.text.count < 70, line.text.first?.isUppercase == true, plain(line.text) { sheet.lines[index].role = .heading }
        }
    }

    /// « 2.1 » set apart from « Data » is a part of the title.
    private static func markNumbers(_ stack: [Int], in sheet: inout Sheet) {
        for index in stack where sheet.lines[index].role == .text && letters(sheet.lines[index].text) == 0 && sheet.lines[index].text.first?.isNumber == true {
            let box = sheet.lines[index].core
            let titled = stack.contains { other in
                let there = sheet.lines[other]
                return other != index && there.role == .heading && beside(there.core, box) && there.core.minX > box.maxX && there.core.minX - box.maxX < sheet.height * 4
            }
            if titled { sheet.lines[index].role = .heading }
        }
    }

    /// Words alone, one of them long enough: the letters of an equation are set in italics too.
    private static func plain(_ text: String) -> Bool {
        text.range(of: #"^[\p{L}\d\s,:()'’–-]+$"#, options: .regularExpression) != nil && text.range(of: #"\p{L}{4}"#, options: .regularExpression) != nil
    }

    /// References: the first line of each stands at the edge, the next ones are set in. In a paragraph, it is the other way round.
    private static func markReferences(_ stack: [Int], in sheet: inout Sheet) {
        let titles = stack.indices.filter { sheet.lines[stack[$0]].role == .heading }
        let title = titles.last { references(sheet.lines[stack[$0]].text) }
        let first = title.map { $0 + 1 } ?? 0, end = title.flatMap { title in titles.first { $0 > title } } ?? stack.count
        guard first < end else { return }
        let list = stack[first..<end].filter { sheet.lines[$0].role == .text }
        guard list.count >= 2, let edge = list.map({ sheet.lines[$0].bounds.minX }).min() else { return }
        func inset(_ index: Int) -> CGFloat { sheet.lines[index].bounds.minX - edge }
        var starts: [CGFloat: Int] = [:]
        for index in list where inset(index) > sheet.height * 0.4 && inset(index) < sheet.height * 4 { starts[inset(index).rounded(), default: 0] += 1 }
        guard let depth = starts.max(by: { $0.value < $1.value || ($0.value == $1.value && $0.key > $1.key) })?.key else { return }
        // Each entry as one text: a reference has a year.
        var entries: [String] = [], cut = 0, closed = 0, odd = 0, open = false
        for index in list {
            let words = sheet.lines[index].text
            if inset(index) < 2.5 { entries.append(words); open = false }
            else if abs(inset(index) - depth) < 2.5, let last = entries.indices.last {
                if !open { cut += 1; if endsSentence(entries[last]) { closed += 1 } }
                entries[last] += " " + words; open = true
            } else { odd += 1 }
        }
        let dated = entries.count(where: { $0.range(of: #"\b(?:1[89]|20)\d{2}[a-z]?\b"#, options: .regularExpression) != nil })
        guard cut >= (title == nil ? 3 : 1), dated * 10 >= entries.count * 6, odd * 5 <= list.count,
              // A line set in after a sentence that ends opens a paragraph.
              closed * 2 <= cut else { return }
        for index in list { sheet.lines[index].role = inset(index) < 2.5 ? .entry : .hang }
        // A row whose words stand far apart comes in pieces, not always in their order.
        let ordered = list.map { sheet.lines[$0] }
        for (place, line) in zip(list.sorted(), ordered) { sheet.lines[place] = line }
    }
    private static func references(_ text: String) -> Bool {
        text.range(of: #"^(?:\d{1,2}\.?\s+)?(?:References|Bibliography|Literature cited|Références|Bibliographie)\b"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    // MARK: Code

    /// Lines of code as they are printed: each letter in its column, whatever the room PDFKit leaves between two words.
    static func printed(_ lines: [Line]) -> (text: String, anchors: [PDFReadingAnchor?]) {
        let widths = lines.flatMap { line in line.anchors.compactMap { $0?.bounds.width } }.filter { $0 > 1 && $0 < 40 }.sorted()
        let step = widths.isEmpty ? 0 : widths[widths.count / 2], left = lines.map(\.bounds.minX).min() ?? 0
        var units: [UInt16] = [], anchors: [PDFReadingAnchor?] = [], start = 0
        func space() { units.append(0x20); anchors.append(nil) }
        for (index, line) in lines.enumerated() {
            if index > 0 {
                if beside(lines[index - 1].core, line.core) { space() } else { units.append(0x0A); anchors.append(nil); start = units.count }
            }
            let codes = Array(line.text.utf16), placed = line.anchors.count == codes.count
            for (place, code) in codes.enumerated() {
                let anchor = placed ? line.anchors[place] : nil
                if code == 0x20 || code == 0xA0 { if units.count > start, units.last != 0x20 { space() }; continue }
                if let anchor, step > 0 {
                    let column = Int(((anchor.bounds.minX - left) / step).rounded())
                    // Only where a word begins: a letter never leaves its word.
                    if units.count == start || units.last == 0x20 { while units.count - start < min(column, 200) { space() } }
                }
                units.append(code); anchors.append(anchor)
            }
        }
        return (String(decoding: units, as: UTF16.self), anchors)
    }

    // MARK: The name of the article

    private static let journal = #"^(?:(?:the )?(?:journal|annals|proceedings|transactions|bulletin|cryosphere|nature|science|geophysical research|remote sensing of environment)\b.{0,40}|.{0,40}\b(?:journal|letters|reviews))$"#

    /// Among the large words of the first page, before its first section, one names the article: the one the PDF gives as its title, or the largest.
    /// The name of the journal over it and those of the authors under it are no sections.
    static func naming(_ blocks: [PDFReadingBlock], title: String?, height: CGFloat) -> [PDFReadingBlock] {
        let first = blocks.firstIndex { $0.heading && (numbered($0.text) || usual($0.text)) }
        let end = first ?? blocks.count
        let sizes = blocks.map { $0.heading ? $0.letter : 0 }
        let tall = (0..<end).filter { sizes[$0] > height * 1.35 }
        let told = title.map(key) ?? ""
        let named = told.count >= 8 ? tall.first { key(blocks[$0].text) == told } : nil
        // Without it, the largest words that are not those of a journal.
        let articles = tall.filter { !matches(blocks[$0].text, journal) }, pool = articles.isEmpty ? tall : articles
        let largest = pool.map { sizes[$0] }.max() ?? 0
        let longest = pool.filter { sizes[$0] > largest * 0.85 }.max { blocks[$0].text.count < blocks[$1].text.count }
        guard let chosen = named ?? longest else { return blocks }
        var result = blocks
        result[chosen].title = true
        for index in 0..<end where index != chosen && (index < chosen || first != nil) { result[index].heading = false }
        // What the journal prints over the title: its own name, the date, the address of the article.
        for index in 0..<chosen where result[index].visual == nil && result[index].text.count < 200 { result[index].aside = true }
        return result
    }
}

extension PDFReadingBlock {
    /// The height of most of its letters on the page.
    var letter: CGFloat {
        let heights = anchors.compactMap { $0?.bounds.height }.filter { $0 > 0 && $0.isFinite }.sorted()
        return heights.isEmpty ? 0 : heights[heights.count / 2]
    }
}
