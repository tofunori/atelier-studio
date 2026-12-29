import SwiftUI
import WebKit

/// A document drawn as running text by the page in `ChatRenderer/document.html`:
/// Word, LaTeX, Markdown, a notebook or a table. The app keeps the document;
/// the page says what is on screen, what is chosen and what is touched.
@MainActor @Observable
final class DocumentPage {
    enum Format: String { case word, latex, markdown, notebook, table, code }
    struct Chunk: Equatable { let id: String; let before: String; let after: String; let start: Int }
    struct Content: Equatable {
        var document: UUID
        var format: Format
        var text: String
        var name = ""
        var bibliography: String? = nil
        var chunks: [Chunk] = []
    }
    struct Heading: Identifiable, Hashable { let id: String; let title: String; let level: Int }
    /// What the finger chose. Positions count UTF-16 units in the source, or in
    /// the current text of a Word paragraph; `from` and `to` count characters
    /// there, as the Mac does.
    struct Passage: Equatable {
        var text: String
        var unit = ""
        var start: Int?
        var end: Int?
        var from: Int?
        var to: Int?
        /// The choice ran over several paragraphs: `text` is the first one's
        /// part, `whole` all of it.
        var several = false
        var whole: String?
        var cell: String?
    }
    struct Mark: Equatable { let id: UUID; let range: NSRange; let style: PDFMark.Style; let ink: AnnotationInk }
    struct Look: Equatable {
        var size: Double = 19
        var serif = true
        var bottom: Double = 0
        var contrast = false
        var reduced = false
        var paper = "auto"
    }
    struct Found: Equatable { var count: Int; var index: Int }
    enum Event {
        case change(String), comment(Int), note(UUID), link(URL), file(String)
        case row(Int, names: [String], cells: [String])
        case image(path: String?, paragraph: String?)
        case cite([String])
        case tap
    }

    // What the app shows.
    var content: Content? {
        didSet {
            guard content != oldValue else { return }
            // Another document starts without the review of the one before.
            if let oldValue, oldValue.document != content?.document { reviewing = (false, nil) }
            push()
        }
    }
    var look = Look() { didSet { if look != oldValue { push() } } }
    var marks: [Mark] = [] { didSet { if marks != oldValue { push() } } }

    // What the page says.
    private(set) var shown = false
    private(set) var outline: [Heading] = []
    /// The heading above the line one reads.
    private(set) var here: Heading?
    /// The changes in the order of the page.
    private(set) var changes: [String] = []
    private(set) var cells: Int?
    private(set) var rows: Int?
    private(set) var columns: Int?
    /// The rows a search keeps.
    private(set) var kept: Int?
    private(set) var found: Found?
    private(set) var passage: Passage?
    /// Where one was before following a link inside the document.
    private(set) var left: Double?
    private(set) var failure: String?

    @ObservationIgnored var on: (Event) -> Void = { _ in }
    /// The bytes of a picture the text names, or of one inside a Word document.
    @ObservationIgnored var picture: @MainActor (_ path: String, _ paragraph: String?) async -> Data? = { _, _ in nil }
    @ObservationIgnored var moved: (Double) -> Void = { _ in }
    /// Where the page is, and where to open a document one already read.
    @ObservationIgnored var offset: Double = 0
    /// What the menu over a passage offers.
    struct Choice { let title: String; let symbol: String; let run: (Passage) -> Void }
    @ObservationIgnored var menu: (Passage) -> [Choice] = { _ in [] }

    @ObservationIgnored private var ready = false
    @ObservationIgnored private var sent: (content: Content?, look: Look?, marks: [Mark]?) = (nil, nil, nil)
    @ObservationIgnored private var reviewing: (on: Bool, change: String?) = (false, nil)
    @ObservationIgnored private var bridge: Bridge?
    @ObservationIgnored private var made: ReaderWebView?

    var view: ReaderWebView {
        if let made { return made }
        let bridge = Bridge(page: self), configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = RichWebSession.dataStore
        configuration.userContentController.add(bridge, name: "reader")
        let view = ReaderWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false; view.backgroundColor = .clear; view.scrollView.backgroundColor = .clear
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.keyboardDismissMode = .interactive
        view.accessibilityIdentifier = "document.page"
        view.navigationDelegate = bridge
        view.page = self
        self.bridge = bridge; made = view
        load(view)
        return view
    }
    private func load(_ view: WKWebView) {
        guard let folder = Bundle.module.url(forResource: "ChatRenderer", withExtension: nil) else { failure = "La page de lecture manque à l’app."; return }
        view.loadFileURL(folder.appendingPathComponent("document.html"), allowingReadAccessTo: folder)
    }

    // MARK: To the page

    private func run(_ script: String, _ arguments: [String: Any] = [:]) {
        guard ready, let made else { return }
        made.callAsyncJavaScript(script, arguments: arguments, in: nil, in: .page, completionHandler: nil)
    }
    private func push() {
        guard ready else { return }
        if sent.look != look {
            sent.look = look
            run("window.reader.look(look)", ["look": ["size": look.size, "font": look.serif ? "serif" : "system", "leading": 1.58, "top": 0, "bottom": look.bottom,
                                                       "contrast": look.contrast, "reduced": look.reduced, "paper": look.paper] as [String: Any]])
        }
        if sent.content != content, let content {
            // The same document read again keeps the line one is on.
            let keep = sent.content?.document == content.document
            if !keep { shown = false; found = nil; passage = nil; here = nil; left = nil }
            sent.content = content; failure = nil
            var payload: [String: Any] = ["format": content.format.rawValue, "text": content.text, "name": content.name, "keep": keep, "language": (content.name as NSString).pathExtension.lowercased(),
                                          "chunks": content.chunks.map { ["id": $0.id, "before": $0.before, "after": $0.after, "start": $0.start] as [String: Any] }]
            if let bibliography = content.bibliography { payload["bibliography"] = bibliography }
            run("window.reader.show(payload)", ["payload": payload])
        }
        if sent.marks != marks {
            sent.marks = marks
            run("window.reader.notes(notes)", ["notes": marks.map {
                ["id": $0.id.uuidString, "start": $0.range.location, "end": NSMaxRange($0.range), "style": $0.style == .underline ? "underline" : "highlight", "ink": $0.ink.rawValue] as [String: Any]
            }])
        }
    }
    func review(_ on: Bool, change: String? = nil) {
        guard reviewing.on != on || reviewing.change != change else { return }
        reviewing = (on, change)
        run("window.reader.review(on, change)", ["on": on, "change": change as Any? ?? NSNull()])
    }
    func find(_ text: String) {
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { found = nil }
        run("window.reader.find(text)", ["text": text])
    }
    func step(_ by: Int) { run("window.reader.step(by)", ["by": by]) }
    func go(to heading: Heading) { here = heading; left = nil; run("window.reader.go(id)", ["id": heading.id]) }
    func goBack() {
        guard let left else { return }
        self.left = nil
        run("window.reader.scroll(y)", ["y": left])
    }
    /// Writes a new wording in place, the old one struck. `nil` takes it away.
    func propose(_ text: String?, for passage: Passage) {
        guard let start = passage.start, let end = passage.end else { return }
        run("window.reader.propose(unit, start, end, text)", ["unit": passage.unit, "start": start, "end": end, "text": text as Any? ?? NSNull()])
    }
    /// Keeps a passage in sight once the system has let go of the choice.
    func hold(_ passage: Passage) {
        guard let start = passage.start, let end = passage.end else { return }
        run("window.reader.clear(); window.reader.mark(unit, start, end)", ["unit": passage.unit, "start": start, "end": end])
    }
    func reveal(comment: Int?) { run("window.reader.comment(id)", ["id": comment as Any? ?? NSNull()]) }
    func clear() { passage = nil; run("window.reader.clear()") }

    // MARK: From the page

    fileprivate func receive(_ body: [String: Any]) {
        switch body["kind"] as? String {
        case "ready":
            ready = true; sent = (nil, nil, nil)
            push()
        case "shown":
            outline = (body["outline"] as? [[String: Any]] ?? []).compactMap { item in
                guard let id = item["id"] as? String, let title = item["title"] as? String else { return nil }
                return Heading(id: id, title: title, level: item["level"] as? Int ?? 1)
            }
            changes = (body["changes"] as? [Any] ?? []).map { "\($0)" }
            cells = body["cells"] as? Int; rows = body["rows"] as? Int; columns = body["columns"] as? Int; kept = nil
            if !shown {
                if offset > 0 { run("window.reader.scroll(y)", ["y": offset]) }
                shown = true
            }
            let state = reviewing
            if state.on { reviewing = (false, nil); review(true, change: state.change) }
        case "place":
            let id = body["id"] as? String
            let next = id.flatMap { id in outline.first { $0.id == id } }
            if next != here { here = next }
            if shown, let y = body["y"] as? Double { offset = y; moved(y) }
        case "selection":
            let text = body["text"] as? String ?? ""
            let next = text.isEmpty ? nil : Passage(text: text, unit: body["unit"] as? String ?? "", start: body["start"] as? Int, end: body["end"] as? Int,
                                                    from: body["from"] as? Int, to: body["to"] as? Int, several: body["several"] as? Bool ?? false,
                                                    whole: body["whole"] as? String, cell: body["cell"] as? String)
            if next != passage { passage = next }
        case "picture":
            guard let key = body["key"] as? String, let path = body["path"] as? String else { return }
            let paragraph = body["paragraph"] as? String, document = content?.document
            Task {
                let data = await picture(path, paragraph)
                let source = await Task.detached(priority: .userInitiated) { data.flatMap(ReaderPicture.source) }.value
                guard content?.document == document else { return }
                run("window.reader.picture(key, source)", ["key": key, "source": source as Any? ?? NSNull()])
            }
        case "found": found = Found(count: body["count"] as? Int ?? 0, index: body["index"] as? Int ?? 0)
        case "rows": kept = body["rows"] as? Int
        case "row": if let cells = body["cells"] as? [String] { on(.row(body["number"] as? Int ?? 1, names: body["names"] as? [String] ?? [], cells: cells)) }
        case "change": if let id = body["id"] { on(.change("\(id)")) }
        case "comment": if let id = body["id"] as? Int { on(.comment(id)) }
        case "note": if let id = (body["id"] as? String).flatMap(UUID.init(uuidString:)) { on(.note(id)) }
        case "image": on(.image(path: body["path"] as? String, paragraph: body["paragraph"] as? String))
        case "link": if let url = (body["url"] as? String).flatMap(URL.init(string:)) { on(.link(url)) }
        case "file": if let path = body["path"] as? String { on(.file(path)) }
        case "cite": if let keys = body["keys"] as? String { on(.cite(keys.split { $0 == "," || $0 == " " }.map(String.init))) }
        case "jump": left = body["y"] as? Double
        case "tap": on(.tap)
        case "failure": failure = "Ce document n’a pas pu être mis en page."
        default: break
        }
    }
    /// The system may take the page's memory back: it is drawn again as it was.
    fileprivate func restart(_ view: WKWebView) { ready = false; shown = false; load(view) }

    private final class Bridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        weak var page: DocumentPage?
        init(page: DocumentPage) { self.page = page }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any] else { return }
            page?.receive(body)
        }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { page?.restart(webView) }
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            action.request.url?.isFileURL == true && action.navigationType != .linkActivated ? .allow : .cancel
        }
    }
}

/// The menu over a chosen passage starts with what Atelier does with it.
final class ReaderWebView: WKWebView {
    weak var page: DocumentPage?
    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard let page, let passage = page.passage else { return }
        let actions = page.menu(passage).map { item in
            UIAction(title: item.title, image: UIImage(systemName: item.symbol)) { _ in item.run(page.passage ?? passage) }
        }
        guard !actions.isEmpty else { return }
        // WebKit does not guarantee a standardEdit submenu. The root always exists.
        builder.insertChild(UIMenu(title: "", options: .displayInline, children: actions), atStartOfMenu: .root)
    }
}

/// The page reads data URLs only: nothing it shows comes from the network.
enum ReaderPicture {
    nonisolated static func source(_ data: Data) -> String? {
        if let type = type(of: data) { return "data:image/\(type);base64," + data.base64EncodedString() }
        guard let made = UIImage(data: data)?.pngData() else { return nil }
        return "data:image/png;base64," + made.base64EncodedString()
    }
    nonisolated static func type(of data: Data) -> String? {
        let head = [UInt8](data.prefix(12))
        if head.starts(with: [0x89, 0x50, 0x4e, 0x47]) { return "png" }
        if head.starts(with: [0xff, 0xd8, 0xff]) { return "jpeg" }
        if head.starts(with: Array("GIF8".utf8)) { return "gif" }
        if head.count == 12, head.starts(with: Array("RIFF".utf8)), Array(head[8...]) == Array("WEBP".utf8) { return "webp" }
        return nil
    }
}

private struct DocumentPageView: UIViewRepresentable {
    let page: DocumentPage
    func makeUIView(context: Context) -> ReaderWebView { page.view }
    func updateUIView(_ view: ReaderWebView, context: Context) {}
}

/// The page, its dock under the thumb, and the reader's size and paper.
struct DocumentStage<Dock: View>: View {
    let page: DocumentPage
    @ViewBuilder let dock: Dock
    @AppStorage("atelier.documentSize") private var size = 19.0
    @AppStorage("atelier.paper") private var paper = ReadingPaper.auto
    @AppStorage("atelier.readingFont") private var font = "serif"
    @AppStorage("atelier.contrast") private var contrast = false
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var look: [AnyHashable] { [size, paper, font, contrast, scale, reduceMotion] }
    var body: some View {
        GeometryReader { room in
            DocumentPageView(page: page).ignoresSafeArea(edges: .bottom)
                .overlay {
                    if let failure = page.failure { EmptyNote(title: failure) }
                    else if !page.shown { WorkRing(side: 24) }
                }
                .onChange(of: room.safeAreaInsets.bottom, initial: true) { _, bottom in page.look.bottom = bottom }
        }
        // The text leaves under the title without a line.
        .overlay(alignment: .top) {
            LinearGradient(colors: [paper.background, paper.background.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 14).allowsHitTesting(false)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { dock.atelierFoot(on: paper.background) }
        .background(paper.background)
        .modifier(PaperScheme(paper: paper))
        .onChange(of: look, initial: true) {
            page.look.size = size * scale; page.look.paper = paper.rawValue; page.look.serif = font != "system"
            page.look.contrast = contrast; page.look.reduced = reduceMotion
        }
    }
}

/// The paper one reads on, whatever the hour.
enum ReadingPaper: String, CaseIterable {
    case auto, cream, night
    var title: String { switch self { case .auto: "Auto"; case .cream: "Crème"; case .night: "Nuit" } }
    var background: Color {
        switch self {
        case .auto: AtelierTheme.background
        case .cream: Color(red: 0xf6 / 255, green: 0xef / 255, blue: 0xdf / 255)
        case .night: Color(red: 0x0f / 255, green: 0x0f / 255, blue: 0x0e / 255)
        }
    }
    var scheme: ColorScheme? { switch self { case .auto: nil; case .cream: .light; case .night: .dark } }
}
/// The bars and the dock follow the paper.
struct PaperScheme: ViewModifier {
    let paper: ReadingPaper
    @Environment(\.colorScheme) private var system
    func body(content: Content) -> some View {
        content.environment(\.colorScheme, paper.scheme ?? system).toolbarColorScheme(paper.scheme, for: .navigationBar)
    }
}
