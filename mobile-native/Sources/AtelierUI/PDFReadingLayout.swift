import Foundation
import PDFKit
import ImageIO
import UniformTypeIdentifiers

// Where the figures, the tables and the equations of a page are. They are shown
// as the PDF draws them; the rest of the page is text.

extension PDFReadingExtractor {
    struct VisualRegion {
        let bounds: CGRect
        let label: String
        var figure: String? = nil
        var kind = PDFReadingVisual.Kind.figure
        /// The size of its words, in points of the page.
        var type: CGFloat = 10
        /// The number of an equation, set apart at the end of its line.
        var number: String? = nil
        /// The line of the equation itself, among those of the page.
        var line: Int? = nil
        /// The lines it stands for although they lie outside of it.
        var taken: Set<Int> = []
        /// The first line of its caption, and whether it stands under it.
        var caption: Int? = nil
        var below = false
    }

    static func canReplaceLine(_ bounds: CGRect, withImage imageBounds: CGRect) -> Bool {
        imageBounds.contains(bounds)
    }

    static let figureCaption = #"^(?:Figure|Fig\.)\s*(\d+)\s*[.:|]"#
    static let tableCaption = #"^(?:Table|Tableau)\s*([A-Z]?\d+)\s*(?:[.:|]|$)"#
    private static let section = #"^(?:\d{1,2}(?:\.\d+)*\.?\s+\p{Lu}|(?:Abstract|Introduction|Methods?|Results|Discussion|Conclusions?|References|Acknowledg\w+|Résumé|Méthodes?|Résultats)\b)"#

    static func matches(_ text: String, _ pattern: String) -> Bool {
        text.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
    }
    /// Words made of letters, two at least: the marks of an axis are not words.
    static func words(_ text: String) -> Int {
        text.split { !($0.isLetter || $0 == "-" || $0 == "'" || $0 == "’") }.count(where: { $0.count > 1 })
    }

    /// What the lines of a page are, before one looks for its figures.
    struct Ground {
        let page: CGRect
        /// The height of a line of text.
        let height: CGFloat
        /// One range for a page set in one column, two for a page set in two.
        let columns: [ClosedRange<CGFloat>]
        /// The lines of the paragraphs.
        let prose: Set<Int>
        /// The lines of the captions, from the first line of each.
        let captions: [Int: [Int]]
        /// Where a figure or a table stops: a paragraph, a caption, the name of a section.
        let walls: Set<Int>
        /// The foot of the running head: nothing over it belongs to the page.
        let roof: CGFloat

        func column(of box: CGRect) -> Int? {
            columns.count < 2 ? nil : columns.firstIndex { box.minX > $0.lowerBound - 6 && box.maxX < $0.upperBound + 6 }
        }
    }

    static func ground(_ lines: [Line], page: CGRect, roof: CGFloat? = nil) -> Ground {
        let heights = lines.map(\.bounds.height).filter { $0 > 0 && $0.isFinite }.sorted()
        let height = heights.isEmpty ? 10 : heights[heights.count / 2]
        let columns = Self.columns(lines, page: page)
        // Lines of code are read as they are printed: they are no paragraph, and may be the cells of a table.
        let wordy = lines.indices.filter { !lines[$0].mono && lines[$0].role != .code && words(lines[$0].text) >= 5 }
        let measure = columns.map { $0.upperBound - $0.lowerBound }.min()! * (columns.count > 1 ? 1 : 0.7)
        // Two lines of one paragraph are set in the same size: the head of a table right under it is not.
        func under(_ upper: Int, _ lower: Int) -> Bool {
            let above = lines[upper].bounds, below = lines[lower].bounds
            if lines[upper].size > 0, lines[lower].size > 0 {
                if abs(lines[upper].size - lines[lower].size) > 0.6 { return false }
            } else if abs(above.height - below.height) > max(above.height, below.height) * 0.1 { return false }
            let gap = above.minY - below.maxY
            return gap < height * 0.9 && gap > -height * 0.6 && above.midY > below.midY && min(above.maxX, below.maxX) - max(above.minX, below.minX) > 0
        }
        let wide = wordy.filter { lines[$0].bounds.width > measure * 0.6 }
        var prose = Set(wide.filter { one in
            (lines[one].text.count > 55 && words(lines[one].text) > 7) || wide.contains { $0 != one && (under($0, one) || under(one, $0)) }
        })
        // The last line of a paragraph is short: it begins where the others do.
        for (index, line) in lines.enumerated() where !prose.contains(index) && line.text.contains(where: \.isLetter) {
            if prose.contains(where: { under($0, index) && abs(lines[$0].bounds.minX - line.bounds.minX) < 3 }) { prose.insert(index) }
        }
        var captions: [Int: [Int]] = [:], walls = prose
        for (index, line) in lines.enumerated() {
            if matches(line.text, figureCaption) || matches(line.text, tableCaption) {
                let side = columns.first { $0.contains(line.bounds.midX) && line.bounds.maxX < $0.upperBound + 6 }
                let found = caption(from: index, in: lines, height: height, limit: side?.upperBound ?? page.maxX)
                captions[index] = found; walls.formUnion(found)
            } else if line.named || (line.text.count < 120 && matches(line.text, section) && (line.role == .heading || line.bold || line.core.height > height * 1.2)) { walls.insert(index) }
        }
        return Ground(page: page, height: height, columns: columns, prose: prose, captions: captions, walls: walls, roof: min(page.maxY, roof ?? page.maxY))
    }

    /// A caption goes on below its first line, from the same edge and in the same size, until a gap or a row of cells.
    private static func caption(from first: Int, in lines: [Line], height: CGFloat, limit: CGFloat) -> [Int] {
        let start = lines[first]
        var found = [first], last = start.bounds
        for index in lines.indices.dropFirst(first + 1) {
            let line = lines[index], box = line.bounds, gap = last.minY - box.maxY
            guard gap < height * 0.8, gap > -height * 0.6, box.midY < last.midY, abs(box.minX - start.bounds.minX) < height else { break }
            if start.size > 0, line.size > 0, abs(start.size - line.size) > 0.6 { break }
            let mate = lines.indices.contains { other in
                let there = lines[other].bounds
                return other != index && beside(there, box) && there.minX > box.maxX && there.midX < limit
            }
            if mate || gapped(line) { break }
            found.append(index); last = box
        }
        return found
    }
    static func beside(_ one: CGRect, _ other: CGRect) -> Bool { abs(one.midY - other.midY) < min(one.height, other.height) * 0.5 }
    /// A line whose words stand far apart is a row of a table. PDFKit may give the space between two cells a box as wide as the gap: only what is printed counts.
    static func gapped(_ line: Line) -> Bool {
        let units = Array(line.text.utf16), placed = line.anchors.count == units.count
        let boxes: [CGRect] = line.anchors.indices.compactMap { index in
            if placed, units[index] == 0x20 || units[index] == 0xA0 { return nil }
            return line.anchors[index]?.bounds
        }
        return zip(boxes, boxes.dropFirst()).contains { $1.minX - $0.maxX > max(8, line.bounds.height * 1.3) }
    }

    /// How wide a figure may be. It keeps to the column of its caption when the other column has something to say
    /// beside it; otherwise the whole band is taken, and the white around the drawing goes later.
    private static func span(_ caption: CGRect, from bottom: CGFloat, to top: CGFloat, lines: [Line], ground: Ground) -> ClosedRange<CGFloat> {
        let page = ground.page.minX...ground.page.maxX
        guard let own = ground.column(of: caption) else { return page }
        let other = ground.columns[1 - own]
        let busy = ground.walls.contains { index in
            let box = lines[index].bounds
            return box.midX > other.lowerBound && box.midX < other.upperBound && box.midY > bottom && box.midY < top
        }
        guard busy else { return page }
        let gutter = (ground.columns[0].upperBound + ground.columns[1].lowerBound) / 2
        return own == 0 ? page.lowerBound...gutter : gutter...page.upperBound
    }

    /// Conservative layout preservation: no numeric token or equation is deleted.
    /// Captions stay selectable; labels enclosed by a figure become part of its image.
    static func visualRegions(_ lines: [Line], pageBounds: CGRect, roof: CGFloat? = nil) -> [VisualRegion] {
        let ground = Self.ground(lines, page: pageBounds, roof: roof)
        var regions: [VisualRegion] = []
        for (index, caption) in ground.captions.sorted(by: { $0.key < $1.key }) {
            let table = matches(lines[index].text, tableCaption)
            guard let region = table ? tableRegion(index, caption: caption, lines: lines, ground: ground)
                                     : figureRegion(index, caption: caption, lines: lines, ground: ground),
                  !regions.contains(where: { $0.bounds.insetBy(dx: 2, dy: 2).intersects(region.bounds) }) else { continue }
            regions.append(region)
        }
        for index in lines.indices {
            guard let region = equationRegion(index, lines: lines, ground: ground, taken: regions) else { continue }
            regions.append(region)
        }
        return regions
    }

    private static func number(_ text: String, _ pattern: String) -> String? {
        guard let match = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive)
            .firstMatch(in: text, range: NSRange(location: 0, length: (text as NSString).length)), match.numberOfRanges > 1 else { return nil }
        return (text as NSString).substring(with: match.range(at: 1))
    }
    private static func wordSize(_ lines: [Line]) -> CGFloat {
        let sizes = lines.map { $0.size > 0 ? $0.size : $0.bounds.height / 1.15 }.filter { $0 > 3 }.sorted()
        return sizes.isEmpty ? 10 : sizes[sizes.count / 2]
    }

    /// A figure stands over its caption, up to the paragraph or the caption before it.
    private static func figureRegion(_ index: Int, caption: [Int], lines: [Line], ground: Ground) -> VisualRegion? {
        let page = ground.page, line = lines[index], block = caption.map { lines[$0].bounds }.reduce(CGRect.null) { $0.union($1) }
        let bottom = line.bounds.maxY + 3
        func ceiling(_ across: ClosedRange<CGFloat>) -> CGFloat {
            let above = lines.indices.filter { lines[$0].bounds.minY > line.bounds.maxY + 2 && across.contains(lines[$0].bounds.midX) }
            let highest = (above.map { lines[$0].bounds.maxY }.max() ?? 0) + 6
            return above.filter(ground.walls.contains).map { lines[$0].bounds.minY - 4 }.min()
                ?? min(ground.roof, max(highest, page.maxY - page.height * 0.085))
        }
        // The band is first measured in the caption's own column: a figure of that column stops at its text.
        let own = ground.column(of: block).map { ground.columns[$0] } ?? page.minX...page.maxX
        let across = span(block, from: bottom, to: ceiling(own), lines: lines, ground: ground)
        let top = ceiling(across)
        guard top - bottom > 45 else { return nil }
        let bounds = CGRect(x: across.lowerBound, y: bottom, width: across.upperBound - across.lowerBound, height: top - bottom)
        let name = number(line.text, figureCaption)
        return VisualRegion(bounds: bounds, label: name.map { "Figure \($0) · originale" } ?? "Figure · originale", figure: name,
                            type: wordSize(lines.filter { bounds.contains($0.bounds) }), caption: index)
    }

    /// A table stands under its caption, or over it: rows of cells, down to the next paragraph.
    private static func tableRegion(_ index: Int, caption: [Int], lines: [Line], ground: Ground) -> VisualRegion? {
        let block = caption.map { lines[$0].bounds }.reduce(CGRect.null) { $0.union($1) }
        let page = ground.page.minX...ground.page.maxX
        let own = ground.column(of: block).map { ground.columns[$0] } ?? page
        for down in [true, false] {
            // A wide table may have its caption in one column, and rows that cross the page.
            guard let first = cells(from: block, down: down, across: own, lines: lines, ground: ground)
                    ?? cells(from: block, down: down, across: page, lines: lines, ground: ground) else { continue }
            let extent = first.map { lines[$0].bounds }.reduce(CGRect.null) { $0.union($1) }
            let across = span(block, from: extent.minY, to: extent.maxY, lines: lines, ground: ground)
            let found = cells(from: block, down: down, across: across, lines: lines, ground: ground) ?? first
            let box = found.map { lines[$0].bounds }.reduce(CGRect.null) { $0.union($1) }
            // The rules of a table lie a little outside of its words, and never as far as the next line of text.
            let near = ground.walls.map { lines[$0].bounds }.filter { across.contains($0.midX) }
            let floor = max(box.minY - 7, (near.filter { $0.midY < box.minY }.map(\.maxY).max() ?? -.infinity) + 1)
            let roof = min(box.maxY + 7, (near.filter { $0.midY > box.maxY }.map(\.minY).min() ?? .infinity) - 1)
            let bounds = CGRect(x: across.lowerBound, y: min(floor, box.minY), width: across.upperBound - across.lowerBound,
                                height: max(roof, box.maxY) - min(floor, box.minY))
            let name = number(lines[index].text, tableCaption)
            return VisualRegion(bounds: bounds, label: name.map { "Tableau \($0) · original" } ?? "Tableau · original",
                                figure: name.map { "t" + $0.lowercased() }, kind: .table, type: wordSize(found.map { lines[$0] }), caption: index, below: down)
        }
        return nil
    }
    /// The lines of a table from its caption on, if they stand in rows.
    private static func cells(from caption: CGRect, down: Bool, across: ClosedRange<CGFloat>, lines: [Line], ground: Ground) -> [Int]? {
        let ahead = lines.indices.filter { index in
            let box = lines[index].bounds
            return across.contains(box.midX) && (down ? box.midY < caption.minY : box.midY > caption.maxY)
        }.sorted { down ? lines[$0].bounds.midY > lines[$1].bounds.midY : lines[$0].bounds.midY < lines[$1].bounds.midY }
        var found: [Int] = [], edge = down ? caption.minY : caption.maxY
        for index in ahead {
            let box = lines[index].bounds
            // The cells of one row may differ by a point or two: a row is never cut by the gap test.
            let gap = down ? edge - box.maxY : box.minY - edge
            guard gap < ground.height * 2.4 else { break }
            if ground.walls.contains(index), !gapped(lines[index]) { break }
            found.append(index); edge = down ? min(edge, box.minY) : max(edge, box.maxY)
        }
        // Two rows at least, each of several cells.
        var rows: [CGFloat] = []
        for index in found {
            let box = lines[index].bounds
            guard gapped(lines[index]) || found.contains(where: { $0 != index && beside(lines[$0].bounds, box) }) else { continue }
            if !rows.contains(where: { abs($0 - box.midY) < box.height * 0.6 }) { rows.append(box.midY) }
        }
        return rows.count >= 2 ? found : nil
    }

    private static func equationRegion(_ index: Int, lines: [Line], ground: Ground, taken: [VisualRegion]) -> VisualRegion? {
        let line = lines[index]
        // « y ~ N(0, 1) » in the letters of a program is a line of code; with the sign of mathematics, set in from the edge, it is an equation.
        let edge = (ground.columns.first { $0.contains(line.bounds.midX) } ?? ground.columns[0]).lowerBound
        let inward = line.bounds.minX > max(edge, ground.prose.map { lines[$0].bounds.minX }.min() ?? edge) + ground.height
        guard !line.mono, line.role != .code, matches(line.text, #"[=∫∑√≤≥≈∂]"#) || (inward && matches(line.text, #"[∼∝≡∈→⇒]"#)), line.text.count < 100,
              line.text.split(whereSeparator: \.isWhitespace).filter({ $0.count > 3 }).count < 3,
              // The short last line of a paragraph, « with p = 0.05. », is not an equation.
              !ground.prose.contains(index), !ground.captions.values.contains(where: { $0.contains(index) }),
              !taken.contains(where: { $0.bounds.intersects(line.bounds) }) else { return nil }
        // Its number may be the end of the same line: it is written again beside the picture.
        let own = ending(line)
        var core = line.bounds
        if let own { core.size.width = own.edge - core.minX }
        // Or it stands alone further on, in the same column.
        let column = ground.columns.first { $0.contains(line.bounds.midX) } ?? ground.columns[0]
        let apart = own != nil ? nil : lines.indices.first { other in
            let there = lines[other].bounds
            return other != index && matches(lines[other].text, #"^\(\s*[A-Z]?\d+[a-z]?\s*\)$"#) && there.minX > core.maxX
                && there.midX <= column.upperBound + 6 && abs(there.midY - core.midY) < max(there.height, core.height)
        }
        // Include nearby superscripts, subscripts and fractions, but not adjacent prose.
        let band = core.insetBy(dx: -12, dy: -max(8, line.bounds.height))
        let near = lines.indices.filter { other in
            let text = lines[other].text
            return other != index && other != apart && lines[other].bounds.intersects(band) && text.count < 80 && !ground.walls.contains(other)
                && words(text) < 3 && !text.hasSuffix(":")
        }
        let box = near.reduce(core) { $0.union(lines[$1].bounds) }
        var bounds = box.insetBy(dx: -6, dy: -5).intersection(ground.page)
        // The picture stops before the number.
        if let start = own?.start ?? apart.map({ lines[$0].bounds.minX }), start - 1 > box.maxX { bounds.size.width = min(bounds.width, start - 1 - bounds.minX) }
        guard !taken.contains(where: { $0.bounds.intersects(bounds) }) else { return nil }
        var region = VisualRegion(bounds: bounds, label: "Équation · originale", kind: .equation, type: wordSize([line]), line: index)
        if let own { region.number = own.text; region.taken = [index] }
        else if let apart { region.number = lines[apart].text; region.taken = [apart] }
        return region
    }

    /// « (3) » at the end of an equation, set apart from it, where the equation itself ends and where the number begins.
    private static func ending(_ line: Line) -> (text: String, edge: CGFloat, start: CGFloat)? {
        guard let range = line.text.range(of: #"\(\s*[A-Z]?\d+[a-z]?\s*\)\s*$"#, options: .regularExpression) else { return nil }
        let units = Array(line.text.utf16), at = line.text.utf16.distance(from: line.text.startIndex, to: range.lowerBound)
        guard line.anchors.count == units.count, let start = line.anchors[at]?.bounds,
              let last = (0..<at).last(where: { units[$0] != 0x20 && units[$0] != 0xA0 && line.anchors[$0] != nil }),
              let end = line.anchors[last]?.bounds.maxX, start.minX - end > max(6, line.bounds.height * 0.6) else { return nil }
        return (line.text[range].trimmingCharacters(in: .whitespaces), end, start.minX)
    }

    func visualBlocks(_ sheet: Sheet, page: PDFPage, roof: CGFloat?, firstPage: Bool) throws -> [PDFReadingBlock] {
        let lines = sheet.lines
        let bounds = page.bounds(for: .cropBox)
        // Rotated pages need a different reading-order analysis. Keep the source intact.
        if page.rotation % 360 != 0, let picture = Self.picture(page, region: bounds, kind: .page) {
            return [PDFReadingBlock(id: 0, text: "", heading: false,
                visual: PDFReadingVisual(bounds: bounds, image: picture.data, label: "Page tournée · originale", kind: .page, size: picture.size))]
        }
        let candidates = Self.visualRegions(lines, pageBounds: bounds, roof: roof)
        var visuals: [(index: Int, region: VisualRegion, visual: PDFReadingVisual)] = []
        for region in candidates {
            try Task.checkCancellation()
            guard let picture = Self.picture(page, region: region.bounds, kind: region.kind) else { continue }
            let index = region.caption ?? region.line ?? lines.firstIndex { region.bounds.contains(CGPoint(x: $0.bounds.midX, y: $0.bounds.midY)) }
                ?? lines.firstIndex { $0.bounds.maxY < region.bounds.minY } ?? lines.count
            let visual = PDFReadingVisual(bounds: region.bounds, image: picture.data, label: region.label, figure: region.figure, kind: region.kind,
                                          size: picture.size, type: region.type, inked: picture.inked, number: region.number)
            visuals.append((index, region, visual))
        }
        let taken = visuals.reduce(into: Set<Int>()) { $0.formUnion($1.region.taken) }
        let captions = Self.ground(lines, page: bounds).captions.filter { entry in visuals.contains { $0.region.caption == entry.key } }
        let told = Set(captions.values.joined())
        var result: [PDFReadingBlock] = [], pending: [Line] = []
        func flush() {
            result += Self.blocks(pending, pageBounds: bounds, firstPage: firstPage, sheet: sheet)
            pending = []
        }
        for index in 0...lines.count {
            func show(below: Bool) {
                for item in visuals where item.index == index && item.region.below == below {
                    flush()
                    result.append(PDFReadingBlock(id: 0, text: "", heading: false, visual: item.visual))
                }
            }
            show(below: false)
            guard index < lines.count else { continue }
            if let caption = captions[index] {
                flush()
                if let block = Self.caption(caption.map { lines[$0] }, pageBounds: bounds, sheet: sheet) { result.append(block) }
            }
            show(below: true)
            if told.contains(index) || taken.contains(index) { continue }
            let line = lines[index]
            if !visuals.contains(where: { Self.canReplaceLine(line.bounds, withImage: $0.visual.bounds) }) {
                pending.append(line)
            }
        }
        flush()
        return PDFReadingPage.gathering(result).enumerated().map { index, block in
            var block = block; block.id = index
            return block
        }
    }

    /// The lines of a caption make one block, whatever the size they are set in.
    private static func caption(_ lines: [Line], pageBounds: CGRect, sheet: Sheet) -> PDFReadingBlock? {
        let plain = lines.map { line in var line = line; line.role = .text; return line }
        var parts = blocks(plain, pageBounds: pageBounds, firstPage: false, sheet: sheet)
        guard !parts.isEmpty else { return nil }
        var whole = parts.removeFirst()
        for part in parts { whole = whole.appending(part) }
        whole.heading = false
        let text = whole.text as NSString
        for pattern in [figureCaption, tableCaption] {
            let range = text.range(of: pattern, options: [.regularExpression, .caseInsensitive])
            if range.location == 0 { whole.label = range.length }
        }
        // « Table 1 » alone on its line, then the title of the table.
        if whole.label == 0 { whole.label = text.range(of: #"^\S+\s*[A-Z]?\d+"#, options: .regularExpression).length }
        return whole
    }
}

// MARK: The picture of a part of the page

extension PDFReadingExtractor {
    struct Picture {
        let data: Data
        /// Its size on the page, without the white around it.
        let size: CGSize
        /// Black on nothing, to take the colours of the paper one reads on.
        let inked: Bool
    }

    static func picture(_ page: PDFPage, region: CGRect, kind: PDFReadingVisual.Kind) -> Picture? {
        guard let reference = page.pageRef, !region.isEmpty, !region.isInfinite, !region.isNull else { return nil }
        let turned = page.rotation % 180 != 0
        let size = turned ? CGSize(width: region.height, height: region.width) : region.size
        guard size.width > 0, size.height > 0 else { return nil }
        // Sharp on the screen of the phone, where a column of the PDF takes twice its room.
        let scale = min(kind == .page ? 2.5 : 5, (kind == .table ? 2600 : 1900) / max(size.width, size.height))
        let width = max(1, Int(size.width * scale)), height = max(1, Int(size.height * scale))
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        if page.rotation % 360 != 0 {
            context.concatenate(reference.getDrawingTransform(.cropBox, rect: CGRect(x: 0, y: 0, width: width, height: height), rotate: 0, preserveAspectRatio: true))
        } else {
            context.scaleBy(x: CGFloat(width) / region.width, y: CGFloat(height) / region.height)
            context.translateBy(x: -region.minX, y: -region.minY)
        }
        context.drawPDFPage(reference)
        guard kind != .page, let bytes = context.data?.assumingMemoryBound(to: UInt8.self) else {
            return context.makeImage().flatMap(encoded).map { Picture(data: $0, size: size, inked: false) }
        }
        // The bytes belong to the drawing: it stays until the picture is made.
        return withExtendedLifetime(context) { () -> Picture? in
            let ink = Ink(bytes, width: width, height: height)
            guard let box = ink.box(margin: Int(4 * scale), width: width, height: height) else { return nil }
            let inked = kind == .equation || (kind == .table && !ink.colored)
            let image = inked ? stencil(bytes, width: width, height: height) : context.makeImage()
            guard let data = image?.cropping(to: box).flatMap(encoded) else { return nil }
            return Picture(data: data, size: CGSize(width: box.width / scale, height: box.height / scale), inked: inked)
        }
    }
    /// The darkness of each point becomes how much of it is there.
    private static func stencil(_ bytes: UnsafeMutablePointer<UInt8>, width: Int, height: Int) -> CGImage? {
        for pixel in 0..<(width * height) {
            let at = pixel * 4
            let light = (Int(bytes[at]) * 54 + Int(bytes[at + 1]) * 183 + Int(bytes[at + 2]) * 19) >> 8
            bytes[at] = 0; bytes[at + 1] = 0; bytes[at + 2] = 0; bytes[at + 3] = UInt8(clamping: 255 - light)
        }
        return CGContext(data: bytes, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                         space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.makeImage()
    }

    /// What is drawn on a white picture: where, and whether it has colours.
    private struct Ink {
        var left = Int.max, right = -1, top = Int.max, bottom = -1
        var colored = false
        init(_ bytes: UnsafeMutablePointer<UInt8>, width: Int, height: Int) {
            var drawn = 0, tinted = 0
            for row in 0..<height {
                var at = row * width * 4
                for column in 0..<width {
                    let red = Int(bytes[at]), green = Int(bytes[at + 1]), blue = Int(bytes[at + 2])
                    at += 4
                    let low = min(red, green, blue)
                    guard low < 244 else { continue }
                    drawn += 1
                    if max(red, green, blue) - low > 36 { tinted += 1 }
                    if column < left { left = column }
                    if column > right { right = column }
                    if row < top { top = row }
                    bottom = row
                }
            }
            colored = drawn > 0 && tinted * 50 > drawn
        }
        func box(margin: Int, width: Int, height: Int) -> CGRect? {
            guard right >= left, bottom >= top else { return nil }
            let x = max(0, left - margin), y = max(0, top - margin)
            return CGRect(x: x, y: y, width: min(width, right + margin + 1) - x, height: min(height, bottom + margin + 1) - y)
        }
    }

    private static func encoded(_ image: CGImage) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return data as Data
    }
}
