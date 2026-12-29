import CoreGraphics
import Foundation

/// What the letters of a page are set in, as the PDF itself says it. PDFKit answers with a font of the system
/// when the one of the article is not installed, as most are not: its weight and its slope are then lost.
struct PDFReadingFonts {
    struct Face: Equatable { var bold = false, slanted = false, mono = false }
    /// Letters written in one go, from the point where the first one stands.
    struct Run { let point: CGPoint; let size: CGFloat; let face: Face; let count: Int }
    let runs: [Run]
    /// The middle of each gap the pen leaves between two words, on the line they stand on.
    let gaps: [CGPoint]

    init(runs: [Run] = [], gaps: [CGPoint] = []) { self.runs = runs; self.gaps = gaps }
    init(page: CGPDFPage) {
        let hand = Hand()
        hand.read(CGPDFContentStreamCreateWithPage(page), depth: 0)
        runs = hand.runs; gaps = hand.gaps
    }

    /// Where the words of a line part, from its left. TeX writes no space, it moves the pen: on a tight line PDFKit then leaves some out.
    func gaps(in line: CGRect) -> [CGFloat] {
        gaps.filter { $0.y > line.minY - 1 && $0.y < line.midY + 1 && $0.x > line.minX && $0.x < line.maxX }.map(\.x).sorted()
    }

    /// The face and the size of most of the letters of a line. Nil when nothing is known to be written there, nor before on its row.
    func look(of line: CGRect) -> (face: Face, size: CGFloat)? {
        var total = 0, bold = 0, slanted = 0, mono = 0, sizes: [CGFloat: Int] = [:]
        for run in runs where run.point.y > line.minY - 1 && run.point.y < line.midY + 1 && run.point.x > line.minX - 3 && run.point.x < line.maxX + 1 {
            total += run.count
            if run.face.bold { bold += run.count }
            if run.face.slanted { slanted += run.count }
            if run.face.mono { mono += run.count }
            sizes[(run.size * 10).rounded() / 10, default: 0] += run.count
        }
        guard total > 0 else {
            // One stroke of the pen may write a whole row, that PDFKit then cuts where its words stand far apart.
            let before = runs.filter { $0.point.y > line.minY - 1 && $0.point.y < line.midY + 1 && $0.point.x <= line.minX }
            return before.max { $0.point.x < $1.point.x }.map { ($0.face, ($0.size * 10).rounded() / 10) }
        }
        guard let size = sizes.max(by: { $0.value < $1.value || ($0.value == $1.value && $0.key < $1.key) })?.key else { return nil }
        func most(_ count: Int) -> Bool { count * 4 >= total * 3 }
        return (Face(bold: most(bold), slanted: most(slanted), mono: most(mono)), size)
    }

    /// « ABCDEF+LMRoman12-Bold »: the name says more than the flags, which most of the tools leave empty.
    static func face(_ name: String, flags: Int = 0, weight: CGFloat = 0) -> Face {
        let name = name.split(separator: "+", maxSplits: 1).last.map(String.init) ?? name
        func has(_ pattern: String) -> Bool { name.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil }
        let bold = has(#"bold|black|heavy|demi|cm(?:ss)?bx|cmb\d|(?:ec|sf|t1)bx|medi(?!um)|[-.,_]b(?:d|i|it)?$"#)
        let slanted = has(#"ital|obli|slant|cmti|cmsl|(?:ec|sf)ti|[-.,_]b?it?$"#)
        let mono = has(#"mono(?!type)|courier|cm(?:sl)?tt|(?:ec|sf|tx)tt|typewriter|consolas|menlo|inconsolata"#)
        return Face(bold: bold || weight >= 600 || flags & (1 << 18) != 0, slanted: slanted || flags & (1 << 6) != 0, mono: mono || flags & 1 != 0)
    }

    /// Follows the pen over the page: the place, the font and the number of letters each time it writes.
    private final class Hand {
        private struct Font {
            var face = Face()
            /// Two bytes for each letter.
            var wide = false
            /// How far each letter moves the pen, in thousandths of its size. Nil when the PDF does not say.
            var widths: [Int: CGFloat]?
            var usual: CGFloat = 0
        }
        private struct State {
            var base = CGAffineTransform.identity
            var font = Font(), size: CGFloat = 0, leading: CGFloat = 0
            /// What is added after each letter and after each space, and how much the letters are stretched.
            var apart: CGFloat = 0, between: CGFloat = 0, stretch: CGFloat = 1
        }
        private enum Piece { case letters([UInt8]), back(CGFloat) }
        private(set) var runs: [Run] = []
        private(set) var gaps: [CGPoint] = []
        /// Where the last letter ends on the page, and its size.
        private var pen: (x: CGFloat, y: CGFloat, size: CGFloat)?
        private var state = State(), kept: [State] = []
        private var text = CGAffineTransform.identity, line = CGAffineTransform.identity
        private var fonts: [CGPDFDictionaryRef: Font] = [:]
        private var depth = 0

        func read(_ stream: CGPDFContentStreamRef, depth: Int) {
            defer { CGPDFContentStreamRelease(stream) }
            guard let table = CGPDFOperatorTableCreate() else { return }
            defer { CGPDFOperatorTableRelease(table) }
            Self.learn(table)
            let before = self.depth
            self.depth = depth
            let scanner = CGPDFScannerCreate(stream, table, Unmanaged.passUnretained(self).toOpaque())
            _ = CGPDFScannerScan(scanner)
            CGPDFScannerRelease(scanner)
            self.depth = before
        }

        private static func of(_ info: UnsafeMutableRawPointer?) -> Hand? { info.map { Unmanaged<Hand>.fromOpaque($0).takeUnretainedValue() } }
        private static func learn(_ table: CGPDFOperatorTableRef) {
            CGPDFOperatorTableSetCallback(table, "q") { _, info in Hand.of(info).map { $0.kept.append($0.state) } }
            CGPDFOperatorTableSetCallback(table, "Q") { _, info in Hand.of(info).map { hand in if let last = hand.kept.popLast() { hand.state = last } } }
            CGPDFOperatorTableSetCallback(table, "cm") { scanner, info in
                guard let hand = Hand.of(info), let move = Hand.matrix(scanner) else { return }
                hand.state.base = move.concatenating(hand.state.base)
            }
            CGPDFOperatorTableSetCallback(table, "BT") { _, info in Hand.of(info)?.place(.identity) }
            CGPDFOperatorTableSetCallback(table, "Tm") { scanner, info in
                if let matrix = Hand.matrix(scanner) { Hand.of(info)?.place(matrix) }
            }
            CGPDFOperatorTableSetCallback(table, "Td") { scanner, info in
                guard let step = Hand.numbers(2, scanner) else { return }
                Hand.of(info)?.step(step[0], step[1])
            }
            CGPDFOperatorTableSetCallback(table, "TD") { scanner, info in
                guard let hand = Hand.of(info), let step = Hand.numbers(2, scanner) else { return }
                hand.state.leading = -step[1]; hand.step(step[0], step[1])
            }
            CGPDFOperatorTableSetCallback(table, "TL") { scanner, info in
                if let leading = Hand.numbers(1, scanner) { Hand.of(info)?.state.leading = leading[0] }
            }
            CGPDFOperatorTableSetCallback(table, "T*") { _, info in Hand.of(info)?.next() }
            CGPDFOperatorTableSetCallback(table, "Tc") { scanner, info in
                if let value = Hand.numbers(1, scanner) { Hand.of(info)?.state.apart = value[0] }
            }
            CGPDFOperatorTableSetCallback(table, "Tw") { scanner, info in
                if let value = Hand.numbers(1, scanner) { Hand.of(info)?.state.between = value[0] }
            }
            CGPDFOperatorTableSetCallback(table, "Tz") { scanner, info in
                if let value = Hand.numbers(1, scanner) { Hand.of(info)?.state.stretch = value[0] / 100 }
            }
            CGPDFOperatorTableSetCallback(table, "Tf") { scanner, info in
                var size: CGPDFReal = 0, name: UnsafePointer<CChar>?
                guard CGPDFScannerPopNumber(scanner, &size), CGPDFScannerPopName(scanner, &name), let name else { return }
                Hand.of(info)?.take(name, size: size, from: CGPDFScannerGetContentStream(scanner))
            }
            CGPDFOperatorTableSetCallback(table, "Tj") { scanner, info in Hand.of(info)?.write([.letters(Hand.string(scanner))]) }
            CGPDFOperatorTableSetCallback(table, "'") { scanner, info in
                guard let hand = Hand.of(info) else { return }
                hand.next(); hand.write([.letters(Hand.string(scanner))])
            }
            CGPDFOperatorTableSetCallback(table, "\"") { scanner, info in
                guard let hand = Hand.of(info) else { return }
                let words = Hand.string(scanner)
                if let space = Hand.numbers(2, scanner) { hand.state.between = space[0]; hand.state.apart = space[1] }
                hand.next(); hand.write([.letters(words)])
            }
            CGPDFOperatorTableSetCallback(table, "TJ") { scanner, info in
                var array: CGPDFArrayRef?
                guard CGPDFScannerPopArray(scanner, &array), let array else { return }
                var pieces: [Piece] = []
                for index in 0..<CGPDFArrayGetCount(array) {
                    var letters: CGPDFStringRef?, back: CGPDFReal = 0
                    if CGPDFArrayGetString(array, index, &letters), let letters { pieces.append(.letters(Hand.bytes(letters))) }
                    else if CGPDFArrayGetNumber(array, index, &back) { pieces.append(.back(back)) }
                }
                Hand.of(info)?.write(pieces)
            }
            CGPDFOperatorTableSetCallback(table, "Do") { scanner, info in
                var name: UnsafePointer<CChar>?
                guard CGPDFScannerPopName(scanner, &name), let name else { return }
                Hand.of(info)?.draw(name, from: CGPDFScannerGetContentStream(scanner))
            }
        }
        private static func numbers(_ count: Int, _ scanner: CGPDFScannerRef) -> [CGFloat]? {
            var found: [CGFloat] = []
            for _ in 0..<count {
                var value: CGPDFReal = 0
                guard CGPDFScannerPopNumber(scanner, &value) else { return nil }
                found.append(value)
            }
            return found.reversed()
        }
        private static func matrix(_ scanner: CGPDFScannerRef) -> CGAffineTransform? {
            numbers(6, scanner).map { CGAffineTransform(a: $0[0], b: $0[1], c: $0[2], d: $0[3], tx: $0[4], ty: $0[5]) }
        }
        private static func string(_ scanner: CGPDFScannerRef) -> [UInt8] {
            var letters: CGPDFStringRef?
            return CGPDFScannerPopString(scanner, &letters) ? letters.map(bytes) ?? [] : []
        }
        private static func bytes(_ letters: CGPDFStringRef) -> [UInt8] {
            CGPDFStringGetBytePtr(letters).map { Array(UnsafeBufferPointer(start: $0, count: CGPDFStringGetLength(letters))) } ?? []
        }

        private func place(_ matrix: CGAffineTransform) { text = matrix; line = matrix }
        private func step(_ x: CGFloat, _ y: CGFloat) { line = CGAffineTransform(translationX: x, y: y).concatenating(line); text = line }
        private func next() { step(0, -state.leading) }
        private func here() -> (x: CGFloat, y: CGFloat, size: CGFloat) {
            let whole = text.concatenating(state.base)
            return (whole.tx, whole.ty, abs(state.size) * (whole.c * whole.c + whole.d * whole.d).squareRoot())
        }
        private func forward(_ step: CGFloat) { text = CGAffineTransform(translationX: step * state.stretch, y: 0).concatenating(text) }
        private func write(_ pieces: [Piece]) {
            guard runs.count < 60_000 else { return }
            var count = 0
            for piece in pieces { if case .letters(let bytes) = piece { count += bytes.count } }
            if count > 0 {
                let start = here()
                runs.append(Run(point: CGPoint(x: start.x, y: start.y), size: start.size, face: state.font.face, count: state.font.wide ? max(1, count / 2) : count))
            }
            // Without the widths of the letters, no one knows where the pen stands after them.
            guard let widths = state.font.widths else { if count > 0 { pen = nil }; return }
            for piece in pieces {
                switch piece {
                case .back(let step): forward(-step / 1000 * state.size)
                case .letters(let bytes):
                    let side = state.font.wide ? 2 : 1
                    for index in stride(from: 0, through: bytes.count - side, by: side) {
                        let code = side == 2 ? Int(bytes[index]) << 8 | Int(bytes[index + 1]) : Int(bytes[index]), blank = side == 1 && code == 32
                        if !blank { part(at: here()) }
                        forward((widths[code] ?? state.font.usual) / 1000 * state.size + state.apart + (blank ? state.between : 0))
                        if !blank { pen = here() }
                    }
                }
            }
        }
        /// A letter begins here: further from the last one than a sign of a formula is from the next, it opens a word.
        private func part(at start: (x: CGFloat, y: CGFloat, size: CGFloat)) {
            guard let pen else { return }
            let size = max(pen.size, start.size), gap = start.x - pen.x
            guard gap > size * 0.175, gap < size * 4, abs(start.y - pen.y) < size * 0.6 else { return }
            gaps.append(CGPoint(x: pen.x + gap / 2, y: pen.size < start.size ? start.y : pen.y))
        }
        private func take(_ name: UnsafePointer<CChar>, size: CGFloat, from stream: CGPDFContentStreamRef) {
            state.size = size; state.font = Font()
            var font: CGPDFDictionaryRef?
            guard let found = CGPDFContentStreamGetResource(stream, "Font", name), CGPDFObjectGetValue(found, .dictionary, &font), let font else { return }
            if let known = fonts[font] { state.font = known; return }
            var base: UnsafePointer<CChar>?, kind: UnsafePointer<CChar>?, children: CGPDFArrayRef?, own: CGPDFDictionaryRef? = font, told: CGPDFDictionaryRef?
            let type = CGPDFDictionaryGetName(font, "Subtype", &kind) ? kind.map { String(cString: $0) } ?? "" : "", wide = type == "Type0"
            if wide, CGPDFDictionaryGetArray(font, "DescendantFonts", &children), let children { _ = CGPDFArrayGetDictionary(children, 0, &own) }
            var flags: CGPDFInteger = 0, weight: CGPDFReal = 0
            if let own, CGPDFDictionaryGetDictionary(own, "FontDescriptor", &told), let told {
                _ = CGPDFDictionaryGetInteger(told, "Flags", &flags); _ = CGPDFDictionaryGetNumber(told, "FontWeight", &weight)
            }
            let named = CGPDFDictionaryGetName(font, "BaseFont", &base) ? base.map { String(cString: $0) } ?? "" : ""
            var known = Font(face: PDFReadingFonts.face(named, flags: Int(flags), weight: weight), wide: wide)
            if wide { if let own { Self.measureWide(own, of: font, into: &known) } } else if type != "Type3" { Self.measure(font, told: told, into: &known) }
            fonts[font] = known; state.font = known
        }
        private static func measure(_ font: CGPDFDictionaryRef, told: CGPDFDictionaryRef?, into known: inout Font) {
            var first: CGPDFInteger = 0, list: CGPDFArrayRef?, usual: CGPDFReal = 0
            guard CGPDFDictionaryGetInteger(font, "FirstChar", &first), CGPDFDictionaryGetArray(font, "Widths", &list), let list, 0..<256 ~= first else { return }
            var widths: [Int: CGFloat] = [:]
            for index in 0..<min(256, CGPDFArrayGetCount(list)) {
                var width: CGPDFReal = 0
                if CGPDFArrayGetNumber(list, index, &width) { widths[Int(first) + index] = width }
            }
            if let told { _ = CGPDFDictionaryGetNumber(told, "MissingWidth", &usual) }
            known.widths = widths; known.usual = usual
        }
        /// Only where the two bytes of a letter are its number in the font, as nearly all tools write them.
        private static func measureWide(_ own: CGPDFDictionaryRef, of font: CGPDFDictionaryRef, into known: inout Font) {
            var coding: UnsafePointer<CChar>?, usual: CGPDFReal = 1000, list: CGPDFArrayRef?
            guard CGPDFDictionaryGetName(font, "Encoding", &coding), let coding, String(cString: coding) == "Identity-H" else { return }
            if !CGPDFDictionaryGetNumber(own, "DW", &usual) { usual = 1000 }
            var widths: [Int: CGFloat] = [:], index = 0
            if CGPDFDictionaryGetArray(own, "W", &list), let list {
                let count = CGPDFArrayGetCount(list)
                while index + 1 < count {
                    var first: CGPDFReal = 0, last: CGPDFReal = 0, width: CGPDFReal = 0, each: CGPDFArrayRef?
                    guard CGPDFArrayGetNumber(list, index, &first), 0..<65_536 ~= first else { break }
                    if CGPDFArrayGetArray(list, index + 1, &each), let each {
                        for place in 0..<CGPDFArrayGetCount(each) {
                            if CGPDFArrayGetNumber(each, place, &width) { widths[Int(first) + place] = width }
                        }
                        index += 2
                    } else {
                        guard index + 2 < count, CGPDFArrayGetNumber(list, index + 1, &last), CGPDFArrayGetNumber(list, index + 2, &width), first..<65_536 ~= last else { break }
                        for code in Int(first)...Int(last) { widths[code] = width }
                        index += 3
                    }
                }
            }
            known.widths = widths; known.usual = usual
        }
        /// A page may be one drawing that holds all of its text.
        private func draw(_ name: UnsafePointer<CChar>, from stream: CGPDFContentStreamRef) {
            var form: CGPDFStreamRef?, kind: UnsafePointer<CChar>?, resources: CGPDFDictionaryRef?, matrix: CGPDFArrayRef?
            guard depth < 6, let found = CGPDFContentStreamGetResource(stream, "XObject", name), CGPDFObjectGetValue(found, .stream, &form), let form,
                  let told = CGPDFStreamGetDictionary(form), CGPDFDictionaryGetName(told, "Subtype", &kind), kind.map({ String(cString: $0) }) == "Form" else { return }
            let before = (state, kept, text, line)
            if CGPDFDictionaryGetArray(told, "Matrix", &matrix), let matrix, CGPDFArrayGetCount(matrix) == 6 {
                let values = (0..<6).map { index -> CGFloat in
                    var value: CGPDFReal = 0
                    return CGPDFArrayGetNumber(matrix, index, &value) ? value : 0
                }
                state.base = CGAffineTransform(a: values[0], b: values[1], c: values[2], d: values[3], tx: values[4], ty: values[5]).concatenating(state.base)
            }
            _ = CGPDFDictionaryGetDictionary(told, "Resources", &resources)
            read(CGPDFContentStreamCreateWithStream(form, resources ?? told, stream), depth: depth + 1)
            (state, kept, text, line) = before
        }
    }
}
