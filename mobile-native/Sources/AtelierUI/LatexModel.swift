import SwiftUI
import PDFKit

/// What the Mac's last compilation left of a LaTeX file: its PDF, and what
/// blocks the next one.
@MainActor @Observable
final class LatexModel {
    struct File: Decodable, Equatable { let fileId: String; let name: String; let path: String }
    struct Made: Decodable, Equatable { let fileId: String; let name: String; let path: String; let modifiedAt: Double }
    struct Problem: Decodable, Equatable {
        let text: String
        let hint: String?
        let line: Int?
        let word: String?
        let file: File?
    }
    struct State: Decodable, Equatable { let root: File; let pdf: Made?; let compiledAt: Double?; let problems: [Problem] }

    private(set) var document: UUID?
    private(set) var state: State?
    private(set) var pdf: PDFDocument?
    var failure: String?
    var page = 0
    /// A problem set aside does not come back until the next compilation.
    var dismissed: Problem?
    @ObservationIgnored private var shown: Made?
    @ObservationIgnored private var request = UUID()

    var made: Date? { state?.pdf.map { Date(timeIntervalSince1970: $0.modifiedAt) } }
    var problem: Problem? { state?.problems.first.flatMap { $0 == dismissed ? nil : $0 } }

    /// Asks again what the Mac last made. A Mac that sleeps changes nothing on screen.
    func refresh(_ item: GalleryArtifact, using gallery: GalleryModel) async {
        if document != item.id { clear(); document = item.id }
        guard item.fileID != nil, gallery.hasAddress else { return }
        let request = UUID(); self.request = request
        do {
            let id = try await gallery.attachmentID(item)
            let answer = try JSONDecoder().decode(State.self, from: await gallery.chatRequest(["latex", id]))
            guard self.request == request, !Task.isCancelled else { return }
            apply(answer, for: item.id)
        } catch {}
    }
    func apply(_ answer: State, for id: UUID) {
        if document != id { clear(); document = id }
        if state != answer { state = answer }
    }
    /// The bytes of the PDF, read once per compilation.
    func load(project: String?, using gallery: GalleryModel) async {
        guard let made = state?.pdf, made != shown || pdf == nil else { return }
        failure = nil
        let item = GalleryArtifact(id: gallery.identity(project: project ?? "", file: made.fileId), name: made.name, fileID: made.fileId, projectID: project, version: String(made.modifiedAt))
        do {
            let data = try await gallery.contents(item)
            guard state?.pdf == made, !Task.isCancelled else { return }
            show(PDFDocument(data: data), made: made)
        } catch is CancellationError {}
        catch { if !Task.isCancelled { failure = error.localizedDescription } }
    }
    func show(_ document: PDFDocument?, made: Made?) {
        guard let document, !document.isLocked, document.pageCount > 0 else { failure = "Ce PDF est vide ou illisible."; return }
        pdf = document; shown = made ?? state?.pdf
        page = min(page, document.pageCount - 1)
    }
    private func clear() { state = nil; pdf = nil; shown = nil; failure = nil; page = 0; dismissed = nil; request = UUID() }
}

extension LatexModel.Problem {
    /// « La ligne 221 bloque la compilation. », with the chapter when it is another file.
    func title(in item: GalleryArtifact?) -> String {
        let own = file == nil || file?.path == [item?.folder ?? "", item?.name ?? ""].filter { !$0.isEmpty }.joined(separator: "/")
        guard let line else { return own ? "La compilation est bloquée." : "\(file?.name ?? "Un autre fichier") bloque la compilation." }
        return own ? "La ligne \(line) bloque la compilation." : "\(file?.name ?? "") bloque la compilation, ligne \(line)."
    }
    func concerns(_ item: GalleryArtifact?) -> Bool {
        guard let item else { return false }
        return file == nil || file?.path == [item.folder ?? "", item.name].filter { !$0.isEmpty }.joined(separator: "/")
    }
}

/// The pages of the last good PDF. A chosen passage can be quoted.
struct LatexPDFView: UIViewRepresentable {
    let latex: LatexModel
    /// The room the dock takes: the last lines slide above it.
    var bottom: CGFloat = 0
    let quote: (String, Int) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(latex: latex) }
    func makeUIView(context: Context) -> QuotingPDFView {
        let view = QuotingPDFView()
        view.autoScales = true; view.displayMode = .singlePageContinuous; view.displayDirection = .vertical
        view.backgroundColor = AtelierTheme.recessedUIColor
        view.quote = quote; view.bottomRoom = bottom
        view.document = latex.pdf
        view.restorePageWhenReady(latex.page)
        context.coordinator.observe(view)
        return view
    }
    func updateUIView(_ view: QuotingPDFView, context: Context) {
        view.quote = quote; view.bottomRoom = bottom
        guard view.document !== latex.pdf else { return }
        let page = latex.page
        view.document = latex.pdf
        view.restorePageWhenReady(page)
    }
    static func dismantleUIView(_ view: QuotingPDFView, coordinator: Coordinator) { coordinator.stop(); view.document = nil }

    @MainActor final class Coordinator {
        let latex: LatexModel
        private var observer: NSObjectProtocol?
        init(latex: LatexModel) { self.latex = latex }
        func observe(_ view: PDFView) {
            observer = NotificationCenter.default.addObserver(forName: .PDFViewPageChanged, object: view, queue: .main) { [weak self, weak view] _ in
                MainActor.assumeIsolated {
                    guard let self, let view, let document = view.document, document === self.latex.pdf, let current = view.currentPage else { return }
                    let index = document.index(for: current)
                    if index != NSNotFound { self.latex.page = index }
                }
            }
        }
        func stop() { if let observer { NotificationCenter.default.removeObserver(observer) }; observer = nil }
    }
}

final class QuotingPDFView: PageRestoringPDFView {
    var quote: ((String, Int) -> Void)?
    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard quote != nil, let text = currentSelection?.string, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        let action = UIAction(title: "Citer", image: UIImage(systemName: "text.quote")) { [weak self] _ in
            guard let self, let selection = self.currentSelection, let text = selection.string else { return }
            let page = selection.pages.first.flatMap { self.document?.index(for: $0) } ?? 0
            self.clearSelection()
            self.quote?(text, page + 1)
        }
        builder.insertChild(UIMenu(title: "", options: .displayInline, children: [action]), atStartOfMenu: .root)
    }
}
