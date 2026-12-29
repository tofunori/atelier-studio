import SwiftUI
import PDFKit

// The pages of a PDF, and the two gestures one has on them: a finger drawn
// along a line marks it while the highlighter is in hand, a touch opens a mark.

/// What the screen asks of the pages, and what the finger did there.
@MainActor @Observable
final class PDFControls {
    /// The highlighter stays in hand until one puts it away.
    var pen = false
    @ObservationIgnored var ink = AnnotationInk.initial
    /// Where one was before a link inside the document.
    private(set) var left: PDFDestination?
    @ObservationIgnored weak var view: PDFView?
    @ObservationIgnored var drew: (DocumentPassage) -> Void = { _ in }
    /// A mark was touched, by the name it has in the file.
    @ObservationIgnored var touched: (String) -> Void = { _ in }
    @ObservationIgnored var tapped: () -> Void = {}
    @ObservationIgnored fileprivate var found: [PDFSelection] = []

    func clear() { view?.clearSelection() }
    func leave(_ destination: PDFDestination?) { left = destination }
    func goBack() {
        guard let left else { return }
        arrive(at: left); self.left = nil
    }
    func go(to destination: PDFDestination) { leave(view?.currentDestination); arrive(at: destination) }
    private func arrive(at destination: PDFDestination) {
        view?.go(to: destination); (view as? PageRestoringPDFView)?.hold(destination)
    }
    private func letGo() { (view as? PageRestoringPDFView)?.letGo() }
    /// What one reads first on the screen: the top of the page, or the column one has zoomed on.
    var spot: PDFSpot? {
        guard let view, let document = view.document else { return nil }
        let corner = CGPoint(x: view.bounds.minX + 12, y: view.bounds.minY + view.safeAreaInsets.top + 12)
        guard let page = view.page(for: corner, nearest: true) else { return nil }
        let index = document.index(for: page)
        return index == NSNotFound ? nil : PDFSpot(page: index, point: view.convert(corner, to: page))
    }
    /// Every place of the words one looks for, the one in hand more visible.
    func show(_ matches: [PDFSelection], at index: Int?) {
        for (place, match) in matches.enumerated() { match.color = AnnotationInk.amber.uiColor.withAlphaComponent(place == index ? 0.75 : 0.3) }
        found = matches
        view?.highlightedSelections = matches.isEmpty ? nil : matches
        if let index, matches.indices.contains(index) { letGo(); view?.go(to: matches[index]) }
    }
}

/// A place in a PDF, the same for its pages and for its text.
struct PDFSpot: Equatable, Sendable {
    var page: Int
    /// In the space of the page. `nil`: its top.
    var point: CGPoint? = nil
    /// The name of the section one goes to.
    var words: String? = nil

    static let opensKey = "atelier.opensReading"
    /// Articles open on their text, unless one said otherwise.
    static var opensText: Bool { UserDefaults.standard.object(forKey: opensKey) as? Bool ?? true }
}

extension WorkspaceModel {
    /// Goes to a place, on the page or in the text, whichever one reads.
    func show(_ spot: PDFSpot) {
        var spot = spot
        spot.page = max(0, pdfDocument.map { min(spot.page, $0.pageCount - 1) } ?? spot.page)
        pdfSpot = spot; pdfPage = spot.page; pdfNavigationRequest = UUID()
        if documentMode != .reading { documentMode = .pdf }
    }
    func showPDFMark(_ mark: SharedPDFMark) {
        let page = pdfDocument?.page(at: mark.page - 1)
        let place = page.flatMap { page in mark.rects.first.flatMap { SharedPDFMark.bounds($0, on: page) } }
        show(PDFSpot(page: mark.page - 1, point: place.map { CGPoint(x: $0.midX, y: $0.midY) }))
    }
    /// Whether the PDF has words of its own. A scan and a chart stay a page.
    var pdfReadable: Bool {
        guard let document = pdfDocument else { return false }
        if let known = pdfWords, !pdfFingerprint.isEmpty, known.fingerprint == pdfFingerprint { return known.enough }
        var count = 0
        for index in 0..<min(3, document.pageCount) where count < 600 { count += document.page(at: index)?.numberOfCharacters ?? 0 }
        pdfWords = (pdfFingerprint, count >= 600)
        return count >= 600
    }
}

struct NativePDFView: UIViewRepresentable {
    let workspace: WorkspaceModel
    var controls: PDFControls? = nil
    /// The room the dock takes: the last lines slide above it.
    var bottom: CGFloat = 0
    var shadows = true

    func makeCoordinator() -> Coordinator { Coordinator(workspace: workspace, controls: controls) }

    func makeUIView(context: Context) -> PDFView {
        let view = PageRestoringPDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.backgroundColor = .clear
        view.pageBreakMargins = UIEdgeInsets(top: 6, left: 10, bottom: 6, right: 10)
        view.pageShadowsEnabled = shadows
        view.bottomRoom = bottom
        view.document = workspace.pdfDocument
        view.restorePageWhenReady(workspace.pdfPage, at: spot)
        view.accessibilityIdentifier = "pdfPages"
        controls?.view = view
        context.coordinator.observe(view)
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        let pages = view as? PageRestoringPDFView
        pages?.bottomRoom = bottom
        if view.pageShadowsEnabled != shadows { view.pageShadowsEnabled = shadows }
        if view.document !== workspace.pdfDocument {
            let targetPage = workspace.pdfPage
            view.document = workspace.pdfDocument
            pages?.restorePageWhenReady(targetPage)
        }
        if context.coordinator.navigationRequest != workspace.pdfNavigationRequest {
            context.coordinator.navigationRequest = workspace.pdfNavigationRequest
            pages?.restorePageWhenReady(workspace.pdfPage, at: spot)
        }
    }
    private var spot: CGPoint? { workspace.pdfSpot.flatMap { $0.page == workspace.pdfPage ? $0.point : nil } }

    static func dismantleUIView(_ view: PDFView, coordinator: Coordinator) {
        coordinator.stop()
        view.clearSelection()
        view.document = nil
    }

    @MainActor final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        let workspace: WorkspaceModel
        let controls: PDFControls?
        var navigationRequest: UUID
        private var observers: [NSObjectProtocol] = []
        private let stroke = UIPanGestureRecognizer()
        private let touch = UITapGestureRecognizer()
        private var start: PDFStroke.Place?
        private var drawn: PDFSelection?
        /// Where the page stood when the finger came down: a link moves it.
        private var before: PDFDestination?

        init(workspace: WorkspaceModel, controls: PDFControls? = nil) {
            self.workspace = workspace; self.controls = controls
            navigationRequest = workspace.pdfNavigationRequest
            super.init()
        }
        func observe(_ view: PDFView) {
            observers.append(NotificationCenter.default.addObserver(forName: .PDFViewPageChanged, object: view, queue: .main) { [weak self, weak view] _ in
                MainActor.assumeIsolated {
                    guard let self, let view, let document = view.document, document === self.workspace.pdfDocument,
                          let current = view.currentPage else { return }
                    let index = document.index(for: current)
                    // One moved on by hand: the place one had asked for is behind.
                    if index != NSNotFound, index != self.workspace.pdfPage { self.workspace.pdfPage = index; self.workspace.pdfSpot = nil }
                }
            })
            observers.append(NotificationCenter.default.addObserver(forName: .PDFViewSelectionChanged, object: view, queue: .main) { [weak self, weak view] _ in
                MainActor.assumeIsolated {
                    guard let self, let view, let document = view.document, document === self.workspace.pdfDocument else { return }
                    self.workspace.capturePDFSelection(view.currentSelection)
                }
            })
            stroke.addTarget(self, action: #selector(draw(_:))); stroke.maximumNumberOfTouches = 1; stroke.delegate = self
            touch.addTarget(self, action: #selector(tap(_:))); touch.cancelsTouchesInView = false; touch.delegate = self
            view.addGestureRecognizer(stroke); view.addGestureRecognizer(touch)
        }
        func stop() {
            for observer in observers { NotificationCenter.default.removeObserver(observer) }
            observers.removeAll()
        }

        // MARK: The highlighter

        private func place(_ point: CGPoint, in view: PDFView) -> PDFStroke.Place? {
            guard let page = view.page(for: point, nearest: true) else { return nil }
            return PDFStroke.Place(page: page, point: view.convert(point, to: page))
        }
        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard gesture === stroke else { return true }
            guard let controls, controls.pen, let view = stroke.view as? PDFView else { return false }
            // Down the page one reads; along a line one marks.
            let move = stroke.translation(in: view), at = stroke.location(in: view)
            guard abs(move.x) > abs(move.y) else { return false }
            guard let from = place(CGPoint(x: at.x - move.x, y: at.y - move.y), in: view), PDFStroke.word(at: from) != nil else { return false }
            start = from
            return true
        }
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            gesture === stroke && controls?.pen == true && other is UIPanGestureRecognizer
        }
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { gesture === touch }
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive finger: UITouch) -> Bool {
            if gesture === touch { before = (gesture.view as? PDFView)?.currentDestination }
            return true
        }
        @objc private func draw(_ gesture: UIPanGestureRecognizer) {
            guard let controls, let view = gesture.view as? PDFView, let document = view.document else { return }
            switch gesture.state {
            case .began, .changed:
                guard let start, let end = place(gesture.location(in: view), in: view) else { return }
                drawn = PDFStroke.selection(from: start, to: end, in: document)
                drawn?.color = controls.ink.uiColor.withAlphaComponent(0.45)
                view.highlightedSelections = controls.found + (drawn.map { [$0] } ?? [])
            default:
                view.highlightedSelections = controls.found.isEmpty ? nil : controls.found
                if gesture.state == .ended, let passage = workspace.passage(of: drawn) { controls.drew(passage) }
                start = nil; drawn = nil
            }
        }

        // MARK: A touch

        @objc private func tap(_ gesture: UITapGestureRecognizer) {
            guard let controls, let view = gesture.view as? PDFView else { return }
            // The touch that lets a selection go does nothing else.
            guard view.currentSelection == nil, workspace.pdfPassage == nil else { return }
            guard let at = place(gesture.location(in: view), in: view) else { controls.tapped(); return }
            let here = at.page.annotations.filter { $0.bounds.insetBy(dx: -3, dy: -3).contains(at.point) }
            if let mark = here.last(where: { $0.userName?.hasPrefix("Atelier ") == true })?.userName { controls.touched(mark); return }
            if here.contains(where: { $0.type == "Link" }) {
                if let place = here.lazy.compactMap({ $0.destination ?? ($0.action as? PDFActionGoTo)?.destination }).first {
                    controls.leave(before)
                    // The way back appears in the bar: the place one goes to stays under the eyes.
                    (view as? PageRestoringPDFView)?.hold(place)
                }
                return
            }
            controls.tapped()
        }
    }
}

/// What a finger covers when it goes along the text.
@MainActor
enum PDFStroke {
    struct Place { let page: PDFPage; let point: CGPoint }
    /// The word under a point, if there is one close to it.
    static func word(at place: Place) -> PDFSelection? {
        guard let word = place.page.selectionForWord(at: place.point), word.string?.isEmpty == false,
              word.bounds(for: place.page).insetBy(dx: -8, dy: -8).contains(place.point) else { return nil }
        return word
    }
    /// Whole words, and the line one began on as long as the finger stays near it.
    static func selection(from start: Place, to end: Place, in document: PDFDocument) -> PDFSelection? {
        var end = end
        let first = word(at: start)
        if let line = first?.bounds(for: start.page), end.page === start.page, abs(end.point.y - line.midY) < line.height * 0.95 {
            end = Place(page: end.page, point: CGPoint(x: end.point.x, y: line.midY))
        }
        let from = Place(page: start.page, point: first.map { CGPoint(x: start.point.x, y: $0.bounds(for: start.page).midY) } ?? start.point)
        guard let selection = document.selection(from: from.page, at: from.point, to: end.page, at: end.point) ?? first else { return nil }
        for word in [first, word(at: end)].compactMap({ $0 }) { selection.add(word) }
        return selection.string?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false ? selection : nil
    }
}

/// PDFKit can ignore go(to:) before it has a usable layout during a reader-mode transition.
/// It also moves the page under one's eyes when a bar grows over its foot: the place at the top is held until that is done.
class PageRestoringPDFView: PDFView {
    private var pendingPage: Int?
    private var pendingPoint: CGPoint?
    /// What stands at the top of the view, and until when it is held there. No point: the top of the page, with its margin.
    private struct Held { let page: PDFPage; let point: CGPoint?; let end: Date }
    private var held: Held?
    private var holding: Task<Void, Never>?
    private weak var watched: UIScrollView?
    private var pages: UIScrollView? { subviews.lazy.compactMap { $0 as? UIScrollView }.first }

    /// Room under the last page, for what floats over the pages.
    var bottomRoom: CGFloat = 0 {
        didSet {
            guard bottomRoom != oldValue else { return }
            if let held, held.end > Date.now { keep(held.page, at: held.point, for: 0.6) }
            else if pendingPage == nil, let top { keep(top.page, at: top.point, for: 0.6) }
            setNeedsLayout()
        }
    }
    func restorePageWhenReady(_ index: Int, at point: CGPoint? = nil) { letGo(); pendingPage = index; pendingPoint = point; setNeedsLayout() }
    /// One goes somewhere else, or moves the page with a finger.
    @objc func letGo() { held = nil; holding?.cancel(); holding = nil }
    /// One goes to a place of the document: it stays there while the bars change.
    func hold(_ destination: PDFDestination) {
        guard let page = destination.page else { return letGo() }
        let height = destination.point.y
        keep(page, at: height == kPDFDestinationUnspecifiedValue ? nil : CGPoint(x: page.bounds(for: displayBox).minX, y: height), for: 0.8)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if let pages {
            if bottomRoom > 0, pages.contentInset.bottom < bottomRoom {
                pages.contentInset.bottom = bottomRoom
                pages.verticalScrollIndicatorInsets.bottom = bottomRoom
            }
            if watched !== pages {
                watched = pages
                pages.panGestureRecognizer.addTarget(self, action: #selector(letGo)); pages.pinchGestureRecognizer?.addTarget(self, action: #selector(letGo))
            }
        }
        settle()
        guard bounds.width > 0, bounds.height > 0, let index = pendingPage, let target = document?.page(at: index) else { return }
        let point = pendingPoint, whole = target.bounds(for: displayBox)
        pendingPage = nil; pendingPoint = nil
        go(to: target)
        // A line above the place, so its words do not touch the bar; the first words of a page come with its margin.
        var place = point.map { CGPoint(x: whole.minX, y: $0.y + 22) }
        if let above = place, above.y > whole.maxY - 72 { place = nil }
        if let place { go(to: PDFDestination(page: target, at: place)) }
        keep(target, at: place, for: 1)
    }

    /// The place at the top of the view.
    private var top: (page: PDFPage, point: CGPoint)? {
        let corner = CGPoint(x: bounds.midX, y: bounds.minY + safeAreaInsets.top)
        guard bounds.height > 0, let page = self.page(for: corner, nearest: true) else { return nil }
        return (page, convert(corner, to: page))
    }
    private func keep(_ page: PDFPage, at point: CGPoint?, for time: TimeInterval) {
        held = Held(page: page, point: point, end: Date.now + time)
        holding?.cancel()
        // The bars take their size in several steps, some of them after this one.
        holding = Task { [weak self] in
            for pause in [16, 60, 160, 300, 460] {
                do { try await Task.sleep(for: .milliseconds(pause)) } catch { return }
                self?.settle()
            }
        }
    }
    /// Brings back what is held, when something else has moved it.
    private func settle() {
        guard let held, let pages, bounds.height > 0 else { return }
        guard held.end > Date.now, held.page.document === document, !pages.isTracking, !pages.isDecelerating else { letGo(); return }
        let head = held.point.map { convert($0, from: held.page).y }
            ?? convert(held.page.bounds(for: displayBox), from: held.page).minY - pageBreakMargins.top * scaleFactor
        let place = head - bounds.minY - safeAreaInsets.top
        let least = -pages.adjustedContentInset.top
        let most = max(least, pages.contentSize.height + pages.adjustedContentInset.bottom - pages.bounds.height)
        let offset = min(most, max(least, pages.contentOffset.y + place))
        if abs(offset - pages.contentOffset.y) > 0.5 { pages.contentOffset.y = offset }
    }
}

// MARK: Search

/// Looks for words in the whole document, page after page, without holding the screen.
@MainActor @Observable
final class PDFFinder {
    struct Match { let page: Int; let selection: PDFSelection }
    private(set) var matches: [Match] = []
    private(set) var index = 0
    private(set) var searched = false
    @ObservationIgnored private var task: Task<Void, Never>?

    var found: DocumentPage.Found? { searched ? .init(count: matches.count, index: matches.isEmpty ? 0 : index + 1) : nil }
    var current: Match? { matches.indices.contains(index) ? matches[index] : nil }

    /// The first place from the page one reads, then the rest of the document.
    func find(_ words: String, in document: PDFDocument?, from page: Int, shown: @escaping () -> Void) {
        task?.cancel()
        guard let document, let pattern = Self.pattern(words), let expression = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive) else {
            matches = []; index = 0; searched = false; shown(); return
        }
        task = Task {
            var all: [Match] = []
            for place in 0..<document.pageCount {
                if Task.isCancelled { return }
                if let sheet = document.page(at: place), let text = sheet.string {
                    for result in expression.matches(in: text, range: NSRange(location: 0, length: (text as NSString).length)) {
                        if let selection = sheet.selection(for: result.range) { all.append(Match(page: place, selection: selection)) }
                    }
                }
                if place % 4 == 3 { try? await Task.sleep(for: .milliseconds(1)) }
            }
            guard !Task.isCancelled else { return }
            matches = all; index = all.firstIndex { $0.page >= page } ?? 0; searched = true
            shown()
        }
    }
    func step(_ by: Int) {
        guard !matches.isEmpty else { return }
        index = (index + by + matches.count) % matches.count
    }
    /// The words as a page writes them: cut by a line, with or without accents, two or three letters set as one sign.
    /// A page set tight may also stick them: « class ofpriors » is found, the « in form » of « information » is not.
    static func pattern(_ words: String) -> String? {
        let accents: [Character: String] = ["a": "aàâäáãå", "c": "cç", "e": "eéèêë", "i": "iîïíì", "n": "nñ", "o": "oôöóòõ", "u": "uùûüú", "y": "yÿý"]
        let cut = "(?:-\\s*\\n\\s*)?"
        let parts = words.split(whereSeparator: \.isWhitespace).map { word -> String in
            let typed = Array(word.lowercased())
            let letters = typed.map { letter -> String in
                let plain = String(letter).folding(options: .diacriticInsensitive, locale: nil)
                if let first = plain.first, plain.count == 1, let family = accents[first] { return "[\(family)]\\p{M}*" }
                return letter == "’" || letter == "'" ? "['’]" : NSRegularExpression.escapedPattern(for: String(letter))
            }
            var pieces: [String] = [], place = 0
            while place < typed.count {
                let known = signs(String(typed[place...].prefix(3)), last: place + 3 >= typed.count, cut: cut)
                let next = place + max(1, known.length), apart = letters[place..<next].joined(separator: cut)
                pieces.append(known.signs.isEmpty ? apart : "(?:" + (known.signs + [apart]).joined(separator: "|") + ")")
                place = next
            }
            return pieces.joined(separator: cut)
        }
        guard parts.count > 1 else { return parts.first }
        let apart = parts.joined(separator: "\\s+"), stuck = parts.joined(separator: "\\s*")
        // Three words in a row are no chance: a whole line may be stuck, down to the number of its note.
        if parts.count > 2, words.filter(\.isLetter).count >= 10 { return stuck }
        return "(?:" + apart + "|(?<![\\p{L}\\p{N}])" + stuck + "(?![\\p{L}\\p{N}]))"
    }
    /// « coeﬃcient », « ﬁre »: the signs a page may set for the first of these letters, and how many letters they stand for.
    /// At the end of what is typed, a sign that goes on past it counts too.
    private static func signs(_ next: String, last: Bool, cut: String) -> (length: Int, signs: [String]) {
        if next == "ffi" { return (3, ["\u{FB03}", "\u{FB00}" + cut + "i", "f" + cut + "\u{FB01}"]) }
        if next == "ffl" { return (3, ["\u{FB04}", "\u{FB00}" + cut + "l", "f" + cut + "\u{FB02}"]) }
        if next.hasPrefix("ff") { return (2, last && next.count == 2 ? ["[\u{FB00}\u{FB03}\u{FB04}]"] : ["\u{FB00}"]) }
        if next.hasPrefix("fi") { return (2, ["\u{FB01}"]) }
        if next.hasPrefix("fl") { return (2, ["\u{FB02}"]) }
        if next == "f", last { return (1, ["[\u{FB00}-\u{FB04}]"]) }
        return (1, [])
    }
}
