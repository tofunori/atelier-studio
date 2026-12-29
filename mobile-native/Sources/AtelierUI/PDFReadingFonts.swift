import CoreGraphics
import Foundation

/// What the letters of a page are set in, as the PDF itself says it. PDFKit answers with a font of the system
/// when the one of the article is not installed, as most are not: its weight and its slope are then lost.
struct PDFReadingFonts {
    struct Face: Equatable { var bold = false, slanted = false, mono = false }
    /// Letters written in one go, from the point where the first one stands.
    struct Run { let point: CGPoint; let size: CGFloat; let face: Face; let count: Int }
    let runs: [Run]

    init(runs: [Run] = []) { self.runs = runs }
    init(page: CGPDFPage) {
        let hand = Hand()
        hand.read(CGPDFContentStreamCreateWithPage(page), depth: 0)
        runs = hand.runs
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
        private struct State { var base = CGAffineTransform.identity; var size: CGFloat = 0; var leading: CGFloat = 0; var face = Face(); var wide = false }
        private(set) var runs: [Run] = []
        private var state = State(), kept: [State] = []
        private var text = CGAffineTransform.identity, line = CGAffineTransform.identity
        private var faces: [CGPDFDictionaryRef: (face: Face, wide: Bool)] = [:]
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
            CGPDFOperatorTableSetCallback(table, "Tf") { scanner, info in
                var size: CGPDFReal = 0, name: UnsafePointer<CChar>?
                guard CGPDFScannerPopNumber(scanner, &size), CGPDFScannerPopName(scanner, &name), let name else { return }
                Hand.of(info)?.take(name, size: size, from: CGPDFScannerGetContentStream(scanner))
            }
            CGPDFOperatorTableSetCallback(table, "Tj") { scanner, info in Hand.of(info)?.write(Hand.string(scanner)) }
            CGPDFOperatorTableSetCallback(table, "'") { scanner, info in
                guard let hand = Hand.of(info) else { return }
                hand.next(); hand.write(Hand.string(scanner))
            }
            CGPDFOperatorTableSetCallback(table, "\"") { scanner, info in
                guard let hand = Hand.of(info) else { return }
                hand.next(); hand.write(Hand.string(scanner))
            }
            CGPDFOperatorTableSetCallback(table, "TJ") { scanner, info in
                var pieces: CGPDFArrayRef?
                guard CGPDFScannerPopArray(scanner, &pieces), let pieces else { return }
                var count = 0
                for index in 0..<CGPDFArrayGetCount(pieces) {
                    var piece: CGPDFStringRef?
                    if CGPDFArrayGetString(pieces, index, &piece), let piece { count += CGPDFStringGetLength(piece) }
                }
                Hand.of(info)?.write(count)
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
        private static func string(_ scanner: CGPDFScannerRef) -> Int {
            var piece: CGPDFStringRef?
            guard CGPDFScannerPopString(scanner, &piece), let piece else { return 0 }
            return CGPDFStringGetLength(piece)
        }

        private func place(_ matrix: CGAffineTransform) { text = matrix; line = matrix }
        private func step(_ x: CGFloat, _ y: CGFloat) { line = CGAffineTransform(translationX: x, y: y).concatenating(line); text = line }
        private func next() { step(0, -state.leading) }
        private func write(_ count: Int) {
            guard count > 0, runs.count < 60_000 else { return }
            let whole = text.concatenating(state.base)
            let size = abs(state.size) * (whole.c * whole.c + whole.d * whole.d).squareRoot()
            runs.append(Run(point: CGPoint(x: whole.tx, y: whole.ty), size: size, face: state.face, count: state.wide ? max(1, count / 2) : count))
        }
        private func take(_ name: UnsafePointer<CChar>, size: CGFloat, from stream: CGPDFContentStreamRef) {
            state.size = size; state.face = Face(); state.wide = false
            var font: CGPDFDictionaryRef?
            guard let found = CGPDFContentStreamGetResource(stream, "Font", name), CGPDFObjectGetValue(found, .dictionary, &font), let font else { return }
            if let known = faces[font] { state.face = known.face; state.wide = known.wide; return }
            var base: UnsafePointer<CChar>?, kind: UnsafePointer<CChar>?, children: CGPDFArrayRef?, own: CGPDFDictionaryRef? = font, told: CGPDFDictionaryRef?
            let wide = CGPDFDictionaryGetName(font, "Subtype", &kind) && kind.map { String(cString: $0) } == "Type0"
            if wide, CGPDFDictionaryGetArray(font, "DescendantFonts", &children), let children { _ = CGPDFArrayGetDictionary(children, 0, &own) }
            var flags: CGPDFInteger = 0, weight: CGPDFReal = 0
            if let own, CGPDFDictionaryGetDictionary(own, "FontDescriptor", &told), let told {
                _ = CGPDFDictionaryGetInteger(told, "Flags", &flags); _ = CGPDFDictionaryGetNumber(told, "FontWeight", &weight)
            }
            let named = CGPDFDictionaryGetName(font, "BaseFont", &base) ? base.map { String(cString: $0) } ?? "" : ""
            let face = PDFReadingFonts.face(named, flags: Int(flags), weight: weight)
            faces[font] = (face, wide); state.face = face; state.wide = wide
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
