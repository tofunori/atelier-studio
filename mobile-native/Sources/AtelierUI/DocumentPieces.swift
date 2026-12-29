import SwiftUI

// What every document has under the thumb: its tools, its outline, its search,
// the size of its text, and the panels that take the place of the tools.

/// A panel of the dock: glass, above the text it speaks of.
struct DockPanel<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 12) { content }
            .padding(.horizontal, 14).padding(.vertical, 16).frame(maxWidth: 560, alignment: .leading)
            .atelierGlass(in: RoundedRectangle(cornerRadius: 26, style: .continuous))
    }
}

/// One line that waits for a touch: « 4 modifications à relire ».
struct DockLine: View {
    let title: String
    var detail: String? = nil
    var action: String? = nil
    /// When the words themselves lead somewhere else than the button.
    var look: (() -> Void)? = nil
    let run: () -> Void
    var body: some View {
        Group {
            if let look, action != nil {
                HStack(spacing: 12) {
                    Button(action: look) { words.contentShape(Rectangle()) }
                    Button(action: run) { mark.contentShape(Rectangle()) }
                }
                .modifier(DockLineRoom(trailing: 8))
            } else {
                Button(action: run) {
                    HStack(spacing: 12) { words; mark }.modifier(DockLineRoom(trailing: action == nil ? 18 : 8)).contentShape(Rectangle())
                }
            }
        }
        .buttonStyle(.plain).frame(maxWidth: 560)
        .atelierGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    }
    private var words: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(title).foregroundStyle(AtelierTheme.text)
            if let detail { Text(detail).font(.footnote).foregroundStyle(AtelierTheme.secondaryText).lineLimit(2) }
        }
        .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
    }
    @ViewBuilder private var mark: some View {
        if let action {
            Text(action).font(.subheadline.weight(.medium)).foregroundStyle(AtelierTheme.text)
                .padding(.horizontal, 16).frame(minHeight: 36).background(AtelierTheme.controlStrong, in: Capsule())
        } else {
            Image(systemName: "chevron.right").font(.system(size: 14, weight: .medium)).foregroundStyle(AtelierTheme.secondaryText)
        }
    }
}
private struct DockLineRoom: ViewModifier {
    let trailing: CGFloat
    func body(content: Content) -> some View { content.padding(.leading, 18).padding(.trailing, trailing).padding(.vertical, 8).frame(minHeight: 50) }
}

/// A word from the app above the dock: the state of things, or what was just done.
struct DockNotice: View {
    var symbol: String? = nil
    let text: String
    var action: (title: String, run: () -> Void)? = nil
    var close: (() -> Void)? = nil
    var body: some View {
        HStack(spacing: 4) {
            if let symbol { Image(systemName: symbol).font(.system(size: 17)).foregroundStyle(AtelierTheme.secondaryText).frame(width: 20).padding(.trailing, 7) }
            Text(text).font(.subheadline).foregroundStyle(AtelierTheme.text).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 12)
            if let action {
                Button(action.title, action: action.run).font(.subheadline.weight(.medium)).foregroundStyle(AtelierTheme.text)
                    .buttonStyle(.plain).padding(.horizontal, 8).frame(minHeight: 44)
            }
            if let close { DockButton(label: "Fermer", symbol: "xmark", action: close) }
        }
        .padding(.leading, 18).padding(.trailing, close == nil ? 14 : 4).frame(maxWidth: 560)
        .atelierGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .accessibilityElement(children: .contain)
    }
}

/// A round button inside a panel or the tools.
struct DockButton: View {
    let label: String
    let symbol: String
    var count = 0
    var width: CGFloat? = 44
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 18)).foregroundStyle(AtelierTheme.text)
                .overlay(alignment: .topTrailing) {
                    if count > 0 {
                        Text("\(count)").font(.system(size: 11, weight: .medium)).monospacedDigit().foregroundStyle(AtelierTheme.text)
                            .padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18).background(AtelierTheme.controlStrong, in: Capsule())
                            .offset(x: 11, y: -9)
                    }
                }
                .frame(width: width).frame(maxWidth: width == nil ? .infinity : nil).frame(height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityLabel(label).accessibilityValue(count > 0 ? "\(count)" : "")
    }
}

/// A change under review: why it is there, then the answer, one at a time.
struct ReviewPanel<Why: View>: View {
    let several: Bool
    let busy: Bool
    let move: (Int) -> Void
    let discuss: () -> Void
    let decide: (Bool) -> Void
    @ViewBuilder let why: Why
    var body: some View {
        DockPanel {
            HStack(alignment: .top, spacing: 8) {
                why.frame(maxWidth: .infinity, alignment: .leading)
                if several {
                    HStack(spacing: 0) {
                        DockButton(label: "Modification précédente", symbol: "chevron.up", width: 40) { move(-1) }
                        DockButton(label: "Modification suivante", symbol: "chevron.down", width: 40) { move(1) }
                    }
                    .padding(.vertical, -8).padding(.trailing, -6)
                }
            }
            .padding(.leading, 6)
            HStack(spacing: 8) {
                DockButton(label: "Demander autre chose", symbol: "square.and.pencil", action: discuss)
                Button("Refuser") { decide(false) }.buttonStyle(.atelierSecondaryWide).accessibilityIdentifier("review.refuse")
                Button("Accepter") { decide(true) }.buttonStyle(.atelierPrimaryWide).accessibilityIdentifier("review.accept")
            }
            .disabled(busy)
        }
    }
}
/// Who made a change, or what it is, and a word about it.
struct ReviewWords: View {
    let title: String
    var detail: String? = nil
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.subheadline.weight(.medium)).foregroundStyle(AtelierTheme.text)
            if let detail { Text(detail).font(.subheadline).foregroundStyle(AtelierTheme.text2).lineLimit(4) }
        }
        .multilineTextAlignment(.leading).contentShape(Rectangle())
    }
}
/// All the changes of a document, and the two answers that settle them all.
struct ChangesSheet<Rows: View>: View {
    let empty: Bool
    let busy: Bool
    let undo: (() -> Void)?
    let decide: (Bool) -> Void
    @ViewBuilder let rows: Rows
    var body: some View {
        VStack(spacing: 0) {
            SheetBar("Modifications") {
                if let undo { RoundGlassButton("Annuler la dernière décision", symbol: "arrow.uturn.backward", action: undo).disabled(busy) }
            }
            if empty { EmptyNote(title: "Tout est relu").frame(maxHeight: .infinity) }
            else {
                ScrollView { rows.padding(.bottom, 12) }
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        HStack(spacing: 8) {
                            Button("Tout refuser") { decide(false) }.buttonStyle(.atelierSecondaryWide)
                            Button("Tout accepter") { decide(true) }.buttonStyle(.atelierPrimaryWide)
                        }
                        .disabled(busy).padding(.horizontal, 20).padding(.vertical, 12).background(AtelierTheme.background)
                    }
            }
        }
        .background(AtelierTheme.background)
        .presentationDetents([.fraction(0.75), .large]).presentationCornerRadius(36).presentationBackground(AtelierTheme.background)
    }
}

/// Which chat receives a request about a file, said before it leaves.
struct ChatDestination: View {
    let workspace: WorkspaceModel
    let item: GalleryArtifact?
    @Binding var fresh: Bool
    var body: some View {
        if let item, let thread = workspace.figureChat(for: item) {
            Menu {
                Picker("Envoyer", selection: $fresh) {
                    Text(thread.title).tag(false)
                    Text("Nouveau chat").tag(true)
                }
            } label: {
                HStack(spacing: 5) {
                    Text(fresh ? "Dans un nouveau chat" : "Dans « \(thread.title) »").lineLimit(1)
                    Image(systemName: "chevron.up.chevron.down").font(.system(size: 10, weight: .medium))
                }
                .font(.footnote).foregroundStyle(AtelierTheme.text2)
                .padding(.horizontal, 12).frame(minHeight: 32).atelierGlass(in: Capsule()).frame(minHeight: 40).contentShape(Rectangle())
            }
            .accessibilityHint("Change le chat qui reçoit la demande")
        }
    }
}

/// The tools of a document one reads.
struct DocumentTools<Extra: View>: View {
    let page: DocumentPage
    @Binding var dock: DocumentDock
    let outline: () -> Void
    @ViewBuilder let extra: Extra
    var body: some View {
        HStack(spacing: 0) {
            if page.outline.count > 1 { DockButton(label: "Plan", symbol: "list.bullet.indent", width: nil, action: outline) }
            DockButton(label: "Chercher", symbol: "magnifyingglass", width: nil) { dock = .find }
            DockButton(label: "Taille du texte", symbol: "textformat.size", width: nil) { dock = .look }
            extra
        }
        .padding(.horizontal, 6).frame(height: 52).frame(maxWidth: 480)
        .atelierGlass(in: Capsule())
    }
}

/// What the dock holds. One thing at a time.
enum DocumentDock: Equatable { case tools, find, look, review, rephrase, comment }

// MARK: Outline

struct OutlineSheet: View {
    let headings: [DocumentPage.Heading]
    let here: DocumentPage.Heading?
    let go: (DocumentPage.Heading) -> Void
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        let top = headings.map(\.level).min() ?? 1
        VStack(spacing: 0) {
            SheetBar("Plan") { EmptyView() }
            ScrollViewReader { reader in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(headings) { heading in
                            Button { dismiss(); go(heading) } label: {
                                Text(heading.title).fontWeight(heading.level == top ? .medium : .regular)
                                    .foregroundStyle(heading.level == top ? AtelierTheme.text : AtelierTheme.text2)
                                    .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(.leading, CGFloat(min(3, heading.level - top)) * 18).padding(.horizontal, 12).padding(.vertical, 10)
                                    .frame(minHeight: 44)
                                    .background(heading == here ? AtelierTheme.control : .clear, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).id(heading.id)
                            .accessibilityAddTraits(heading == here ? .isSelected : [])
                        }
                    }
                    .padding(.horizontal, 8).padding(.bottom, 24)
                }
                .onAppear { if let here { reader.scrollTo(here.id, anchor: .center) } }
            }
        }
        .background(AtelierTheme.background)
        .presentationDetents([.medium, .large]).presentationCornerRadius(36).presentationBackground(AtelierTheme.background)
    }
}

// MARK: Search in the page

struct PageFindBar: View {
    let page: DocumentPage
    var prompt = "Chercher dans le document"
    /// `nil` where the field is always there: it is emptied, never closed.
    var close: (() -> Void)?
    var body: some View {
        DocumentFindBar(prompt: prompt, found: page.found, find: { page.find($0) }, step: { page.step($0) }, close: close)
    }
}
struct DocumentFindBar: View {
    var prompt = "Chercher dans le document"
    /// Words that came with the document, looked for at once.
    var sought = ""
    let found: DocumentPage.Found?
    let find: (String) -> Void
    let step: (Int) -> Void
    var close: (() -> Void)?
    @State private var text = ""
    @FocusState private var writing: Bool
    var body: some View {
        HStack(spacing: 0) {
            TextField(prompt, text: $text).focused($writing)
                .autocorrectionDisabled().textInputAutocapitalization(.never).submitLabel(.search)
                .onSubmit { step(1); writing = true }
                .padding(.leading, 18).accessibilityIdentifier("document.find")
            if let found, !text.isEmpty {
                Text(found.count == 0 ? "Aucun" : "\(found.index) sur \(found.count)").font(.subheadline).monospacedDigit()
                    .foregroundStyle(AtelierTheme.secondaryText).padding(.horizontal, 8).fixedSize()
                if found.count > 1 {
                    DockButton(label: "Précédent", symbol: "chevron.up", width: 38) { step(-1) }
                    DockButton(label: "Suivant", symbol: "chevron.down", width: 38) { step(1) }
                }
            }
            if let close { DockButton(label: "Fermer la recherche", symbol: "xmark") { find(""); close() } }
            else if !text.isEmpty || writing { DockButton(label: "Vider la recherche", symbol: "xmark") { text = ""; writing = false } }
        }
        .padding(.trailing, 4).frame(height: 52).frame(maxWidth: 560)
        .atelierGlass(in: Capsule())
        .onAppear { if !sought.isEmpty { text = sought } else if close != nil { writing = true } }
        .task(id: text) {
            do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
            find(text)
        }
    }
}

// MARK: Size and paper

struct PaperPanel<Top: View>: View {
    /// The page of a PDF keeps its own size.
    var sized = true
    let close: () -> Void
    @ViewBuilder let top: Top
    @AppStorage("atelier.documentSize") private var size = 19.0
    @AppStorage("atelier.paper") private var paper = ReadingPaper.auto
    private var alone: Bool { Top.self == EmptyView.self }
    private var done: some View { DockButton(label: "Fermer", symbol: "checkmark", action: close) }
    var body: some View {
        DockPanel {
            if !alone { HStack(spacing: 10) { top; done } }
            if sized {
                HStack(spacing: 14) {
                    Text("A").font(.system(size: 15, design: .serif)).foregroundStyle(AtelierTheme.text2)
                    Slider(value: $size, in: 15...29, step: 1).tint(AtelierTheme.text2).accessibilityLabel("Taille du texte")
                    Text("A").font(.system(size: 25, design: .serif)).foregroundStyle(AtelierTheme.text2)
                    if alone { done }
                }
            }
            HStack(spacing: 8) {
                ForEach(ReadingPaper.allCases, id: \.self) { value in
                    Button { paper = value } label: {
                        HStack(spacing: 8) {
                            swatch(value).frame(width: 20, height: 20).clipShape(Circle()).overlay { Circle().strokeBorder(AtelierTheme.separator) }
                            Text(value.title).font(.subheadline.weight(paper == value ? .medium : .regular)).foregroundStyle(AtelierTheme.text)
                        }
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(paper == value ? AtelierTheme.fill : .clear, in: Capsule()).contentShape(Capsule())
                    }
                    .buttonStyle(.plain).accessibilityAddTraits(paper == value ? .isSelected : [])
                }
            }
        }
    }
    @ViewBuilder private func swatch(_ value: ReadingPaper) -> some View {
        if value == .auto {
            HStack(spacing: 0) { Color(red: 0xfa / 255, green: 0xf9 / 255, blue: 0xf5 / 255); Color(red: 0x1a / 255, green: 0x1a / 255, blue: 0x19 / 255) }
        } else { value.background }
    }
}

extension PaperPanel where Top == EmptyView {
    init(close: @escaping () -> Void) { self.init(sized: true, close: close) { EmptyView() } }
}

// MARK: A few words to write

/// Writes a remark or an answer, by hand or aloud.
struct DockWriter: View {
    let prompt: String
    @Binding var text: String
    var label = "Envoyer"
    var busy = false
    /// On a sheet, the field has its own background instead of glass.
    var flat = false
    var starts = true
    let send: () -> Void
    @State private var dictating = false
    @FocusState private var writing: Bool
    private var ready: Bool { !busy && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    var body: some View {
        Group {
            if dictating {
                DictationBox(voice: .shared) { words in
                    dictating = false
                    if let words, !words.isEmpty { text += (text.isEmpty || text.hasSuffix(" ") ? "" : " ") + words }
                    writing = words != nil
                }
            } else {
                HStack(alignment: .bottom, spacing: 0) {
                    TextField(prompt, text: $text, axis: .vertical).lineLimit(1...6).focused($writing)
                        .padding(.leading, 12).padding(.vertical, 12)
                    DockButton(label: "Dicter", symbol: "mic") { writing = false; dictating = true }
                    if busy { WorkRing(side: 20).frame(width: 44, height: 44) }
                    else if ready {
                        Button(action: send) {
                            Image(systemName: "arrow.up").font(.system(size: 17, weight: .medium)).foregroundStyle(AtelierTheme.text)
                                .frame(width: 36, height: 36).background(AtelierTheme.controlStrong, in: Circle()).frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityLabel(label)
                    }
                }
                .padding(.horizontal, 6).padding(.vertical, 2)
                .modifier(WriterGround(flat: flat))
            }
        }
        .frame(maxWidth: 560)
        .onAppear { if starts { writing = true } }
    }
}
private struct WriterGround: ViewModifier {
    let flat: Bool
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)
        if flat { content.background(AtelierTheme.control, in: shape) } else { content.atelierGlass(in: shape) }
    }
}

// MARK: Another wording

/// Asks the Mac for another wording of a passage. Nothing is written before « Accepter ».
@MainActor @Observable
final class Rephraser {
    private(set) var passage: DocumentPage.Passage?
    /// The words that would go: those of the source, not those on screen.
    private(set) var original = ""
    private(set) var text: String?
    private(set) var busy = false
    var problem: String?
    @ObservationIgnored private var around = (before: "", after: "")
    @ObservationIgnored private var task: Task<Void, Never>?

    func begin(_ passage: DocumentPage.Passage, original: String, before: String, after: String) {
        close()
        self.passage = passage; self.original = original; around = (before, after)
    }
    func ask(_ words: String = "", name: String, workspace: WorkspaceModel) {
        guard passage != nil else { return }
        task?.cancel(); busy = true; problem = nil
        task = Task {
            defer { if !Task.isCancelled { busy = false } }
            let plan = await workspace.rephrasePlan()
            struct Answer: Decodable { let text: String }
            do {
                let data = try await workspace.gallery.chatRequest(["rephrase"], body: [
                    "name": name, "text": original, "before": String(around.before.suffix(1_500)), "after": String(around.after.prefix(1_500)),
                    "ask": words, "provider": plan.provider, "model": plan.model], timeout: 80)
                let answer = try JSONDecoder().decode(Answer.self, from: data).text
                guard !Task.isCancelled else { return }
                text = answer
            } catch is CancellationError {}
            catch { if !Task.isCancelled { problem = error.localizedDescription } }
        }
    }
    func propose(_ text: String) { self.text = text; busy = false }
    func close() { task?.cancel(); task = nil; passage = nil; text = nil; original = ""; busy = false; problem = nil }
}

extension WorkspaceModel {
    /// Only Claude and Codex answer outside a chat.
    func rephrasePlan() async -> (provider: String, model: String) {
        if chat.creationProviders.isEmpty { await chat.loadCatalog(using: gallery) }
        let start = UserDefaults.standard.string(forKey: StartModel.providerKey) ?? "", preferred = UserDefaults.standard.string(forKey: StartModel.modelKey) ?? ""
        let able = chat.creationProviders.filter { ["claude", "codex"].contains($0.id) }
        guard let provider = able.first(where: { $0.id == start }) ?? able.first else { return ("claude", "") }
        return (provider.id, provider.id == start && provider.models.contains(preferred) ? preferred : provider.defaultModel)
    }
}

struct RephrasePanel: View {
    @Bindable var rephraser: Rephraser
    let ask: (String) -> Void
    let accept: (String) -> Void
    let refuse: () -> Void
    var busy = false
    @State private var own = false
    @State private var words = ""
    private let wishes = [("Plus court", "Dis la même chose en moins de mots."), ("Plus clair", "Rends la phrase plus claire et plus directe."), ("Moins affirmatif", "Nuance l’affirmation : moins catégorique, sans changer le fond.")]
    var body: some View {
        if own {
            DockWriter(prompt: "Dis comment le reformuler", text: $words) { ask(words); own = false; words = "" }
        } else {
            DockPanel {
                if let problem = rephraser.problem {
                    Text(problem).font(.subheadline).foregroundStyle(AtelierTheme.text2)
                } else if rephraser.busy {
                    HStack(spacing: 10) { WorkRing(); Text(rephraser.text == nil ? "Une autre formulation arrive" : "Une autre encore").font(.subheadline).foregroundStyle(AtelierTheme.text2) }
                }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { chips }
                    VStack(alignment: .leading, spacing: 8) { chips }
                }
                HStack(spacing: 8) {
                    DockButton(label: "Demander autre chose", symbol: "square.and.pencil") { own = true }
                    Button("Refuser", action: refuse).buttonStyle(.atelierSecondaryWide)
                    Button("Accepter") { if let text = rephraser.text { accept(text) } }.buttonStyle(.atelierPrimaryWide).disabled(rephraser.text == nil || rephraser.busy || busy)
                }
            }
        }
    }
    private var chips: some View {
        ForEach(wishes, id: \.0) { title, words in
            Button { ask(words) } label: {
                Text(title).font(.subheadline).foregroundStyle(AtelierTheme.text).lineLimit(1)
                    .padding(.horizontal, 13).frame(minHeight: 36).background(AtelierTheme.control, in: Capsule()).frame(minHeight: 40).contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(rephraser.busy)
        }
    }
}

// MARK: Leaving with it

/// A file under its own name, for a share sheet.
struct SharedFile: Identifiable { let url: URL; var id: URL { url } }
struct ShareSheet: UIViewControllerRepresentable {
    let file: SharedFile
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: [file.url], applicationActivities: nil) }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// The « … » of a document: what its screen does not already offer.
struct DocumentMenu<Extra: View>: View {
    let workspace: WorkspaceModel
    let item: GalleryArtifact
    @ViewBuilder let extra: Extra
    @State private var shared: SharedFile?
    var body: some View {
        let current = workspace.gallery.remoteItems.first { $0.id == item.id } ?? item
        Menu {
            extra
            Section {
                FileActions(item: current, workspace: workspace)
                Button("Partager", systemImage: "square.and.arrow.up") { Task { await share(current) } }
            }
        } label: { Image(systemName: "ellipsis") }
            .accessibilityLabel("Autres actions").accessibilityIdentifier("document.actions")
            .sheet(item: $shared) { ShareSheet(file: $0).presentationDetents([.medium, .large]) }
    }
    private func share(_ item: GalleryArtifact) async {
        do {
            let data = try await workspace.gallery.contents(item)
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("atelier-partage", isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let url = folder.appendingPathComponent(item.name)
            try data.write(to: url, options: .atomic)
            shared = SharedFile(url: url)
        } catch { workspace.documentError = error.localizedDescription }
    }
}

/// A picture of a document, closer.
struct PictureSheet: View {
    let name: String
    let image: UIImage
    var body: some View {
        FigureCanvas(image: image, name: name)
            .safeAreaInset(edge: .top, spacing: 0) { SheetBar(name) { EmptyView() } }
            .background(AtelierTheme.background)
            .presentationDetents([.large]).presentationCornerRadius(36)
    }
}
struct ShownPicture: Identifiable { let id = UUID(); let name: String; let image: UIImage }

extension WorkspaceModel {
    /// Asks something about a file, in the open chat of its project or a new one.
    func ask(_ text: String, about item: GalleryArtifact, fresh: Bool = false) {
        guard !fresh, let thread = figureChat(for: item) else { startNewChat(text: text, files: [item], project: item.projectID); return }
        chat.enqueue(text: text, files: [item])
        openChat(thread)
        Task { if !macSleeps { await chat.deliverPrepared(using: gallery, automatic: true, workspace: self) } }
    }
    /// Quotes a passage in the chat, where one writes what to do with it.
    func quoteDocument(_ passage: DocumentPage.Passage, name: String, under heading: String?) {
        let text = passage.whole ?? passage.text
        addDocumentPassageToChat(DocumentPassage(documentID: documentID, fileName: name, location: heading ?? "Passage du document", text: text, selectedText: text))
    }
    /// The file of the project a document names: « figures/fig3.pdf », from its own folder.
    func neighbour(_ path: String, of item: GalleryArtifact?) -> GalleryArtifact? {
        guard let item, let project = item.projectID else { return nil }
        let wanted = path.removingPercentEncoding ?? path
        let own = (item.folder ?? "").split(separator: "/").map(String.init)
        func resolve(from start: [String]) -> String {
            var parts = start
            for part in wanted.split(separator: "/") { if part == ".." { _ = parts.popLast() } else if part != "." { parts.append(String(part)) } }
            return parts.joined(separator: "/")
        }
        let places = [resolve(from: own), resolve(from: [])]
        // LaTeX names a figure without its extension.
        let endings = (wanted as NSString).pathExtension.isEmpty ? [".pdf", ".png", ".jpg", ".jpeg"] : [""]
        let files = gallery.remoteItems.filter { $0.projectID == project }
        for place in places { for ending in endings {
            if let file = files.first(where: { ([$0.folder ?? "", $0.name].filter { !$0.isEmpty }.joined(separator: "/")).caseInsensitiveCompare(place + ending) == .orderedSame }) { return file }
        } }
        // Named from a folder LaTeX searches by itself: one file of that name, not several.
        let name = (wanted as NSString).lastPathComponent, same = files.filter { file in endings.contains { file.name.caseInsensitiveCompare(name + $0) == .orderedSame } }
        return same.count == 1 ? same[0] : nil
    }
    /// A picture for the page: as it is, or the first page of a PDF.
    func pagePicture(_ path: String, of item: GalleryArtifact?) async -> Data? {
        guard let file = neighbour(path, of: item), let data = try? await gallery.contents(file) else { return nil }
        guard file.ext == "pdf" else { return data }
        return (try? await ArtifactPreviewRenderer.shared.render(data, pdf: true, maxPixelSize: 1_400))?.pngData()
    }
}
