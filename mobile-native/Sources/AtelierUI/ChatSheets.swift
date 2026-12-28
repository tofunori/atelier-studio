import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

// MARK: Settings of the chat

/// Model, effort and permissions, in one sheet.
struct ChatSettingsSheet: View {
    @Bindable var chat: RemoteChatModel
    var body: some View {
        SheetFrame("Réglages du chat") {
            VStack(alignment: .leading, spacing: 0) {
                if let provider = chat.provider {
                    let models = provider.models.isEmpty ? [provider.defaultModel] : provider.models
                    SectionTitle("Modèle")
                    ForEach(models, id: \.self) { model in
                        ChoiceRow(title: chat.name(of: model, by: provider), selected: model == chat.model) { chat.model = model }
                    }
                    if !models.contains(chat.model), !chat.model.isEmpty { ChoiceRow(title: chat.name(of: chat.model, by: provider), selected: true) {} }
                    EffortPicker(efforts: provider.efforts, effort: $chat.effort)
                } else {
                    EmptyNote(title: "Les modèles viennent du Mac", detail: "Ils paraîtront dès qu’il répondra.")
                }
                SectionTitle("Autorisations")
                ForEach(ChatPermissionMode.allCases) { mode in
                    if mode == .ask || mode == chat.permissionMode || chat.availablePermissionModes.contains(mode) {
                        ChoiceRow(title: mode.title, detail: mode.detail, selected: chat.effectivePermissionMode == mode) { chat.permissionMode = mode }
                    }
                }
                if let note { Text(note).font(.footnote).foregroundStyle(AtelierTheme.secondaryText).padding(.horizontal, AtelierTheme.margin).padding(.top, 10) }
            }
            .disabled(chat.sending)
        }
        .presentationDetents([.large])
        .accessibilityIdentifier("chat.settingsSheet")
    }
    private var note: String? {
        if let provider = chat.provider, chat.availablePermissionModes.isEmpty { return "\(provider.label) décide lui-même de ce qu’il demande." }
        if chat.running { return "Ces choix vaudront pour ton prochain message." }
        return nil
    }
}

/// A line one chooses: a check mark says which, nothing else changes.
struct ChoiceRow: View {
    let title: String
    var detail: String? = nil
    let selected: Bool
    let choose: () -> Void
    var body: some View {
        Button(action: choose) {
            ListRow(title: title, detail: detail) { EmptyView() } trailing: {
                Image(systemName: "checkmark").font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text).opacity(selected ? 1 : 0)
            }
        }
        .buttonStyle(.atelierRow).accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// From « Auto » to the most the model can do, by steps.
struct EffortPicker: View {
    let efforts: [String]
    @Binding var effort: String
    private var levels: [String] { [""] + efforts.filter { !$0.isEmpty && $0 != "auto" } }
    var body: some View {
        if levels.count > 1 {
            let index = levels.firstIndex(of: effort == "auto" ? "" : effort) ?? 0
            VStack(spacing: 0) {
                SectionTitle("Effort") { Text(ThinkingEffortLevel(effort).label).foregroundStyle(AtelierTheme.text) }
                rail(index).padding(.horizontal, AtelierTheme.margin).padding(.top, 2)
                HStack {
                    Text(ThinkingEffortLevel("").label); Spacer(); Text(ThinkingEffortLevel(levels.last ?? "").label)
                }
                .font(.footnote).foregroundStyle(AtelierTheme.secondaryText).padding(.horizontal, AtelierTheme.margin).accessibilityHidden(true)
            }
        }
    }
    private func rail(_ index: Int) -> some View {
        GeometryReader { geometry in
            let inset: CGFloat = 13, last = CGFloat(levels.count - 1)
            let travel = max(1, geometry.size.width - inset * 2), middle = geometry.size.height / 2
            let place: (Int) -> CGFloat = { inset + travel * CGFloat($0) / last }
            ZStack(alignment: .topLeading) {
                Capsule().fill(AtelierTheme.controlStrong).frame(width: travel, height: 4).position(x: geometry.size.width / 2, y: middle)
                Capsule().fill(AtelierTheme.text2).frame(width: max(4, place(index) - inset), height: 4)
                    .position(x: inset + (place(index) - inset) / 2, y: middle)
                ForEach(levels.indices, id: \.self) { step in
                    Circle().fill(AtelierTheme.tertiaryText).frame(width: 6, height: 6).position(x: place(step), y: middle).opacity(step == index ? 0 : 1)
                }
                Circle().fill(AtelierTheme.text2).frame(width: 26, height: 26)
                    .overlay { Circle().strokeBorder(AtelierTheme.background, lineWidth: 3) }
                    .shadow(color: AtelierTheme.shadow, radius: 4, y: 1).position(x: place(index), y: middle)
            }
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0).onChanged { gesture in
                let fraction = min(1, max(0, (gesture.location.x - inset) / travel))
                let step = Int((fraction * last).rounded())
                if levels[step] != levels[index] { effort = levels[step] }
            })
        }
        .frame(height: 44)
        .sensoryFeedback(.selection, trigger: effort) { _, _ in UserDefaults.standard.object(forKey: "atelier.haptics") as? Bool != false }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Effort de réflexion").accessibilityValue(ThinkingEffortLevel(effort).label)
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: effort = levels[min(levels.count - 1, index + 1)]
            case .decrement: effort = levels[max(0, index - 1)]
            @unknown default: break
            }
        }
    }
}

// MARK: This chat

/// What has been asked and changed in the chat, and what governs it.
struct ThisChatSheet: View {
    let workspace: WorkspaceModel
    /// Closes the sheet and shows a question again.
    let jump: (String) -> Void
    @State private var shown: ChangedFile?
    @State private var settings = false
    @State private var renaming = false
    @State private var title = ""
    @State private var questions: [Question] = []
    @State private var files: [ChangedFile] = []
    @Environment(\.dismiss) private var dismiss
    struct Question: Identifiable { let id: String; let text: String; let date: Date?; let pinned: Bool }

    var body: some View {
        let chat = workspace.chat
        SheetFrame("Ce chat") {
            VStack(alignment: .leading, spacing: 0) {
                if !questions.isEmpty {
                    SectionTitle("Tes questions")
                    ForEach(questions) { question in
                        Button { dismiss(); jump(question.id) } label: {
                            ListRow(title: question.text) { EmptyView() } trailing: {
                                HStack(spacing: 8) {
                                    if question.pinned { Image(systemName: "pin").font(.footnote).accessibilityLabel("Épinglée") }
                                    if let date = question.date { Text(AtelierText.moment(date)) }
                                }
                            }
                        }.buttonStyle(.atelierRow).accessibilityHint("Montre la question dans le chat")
                    }
                }
                if !files.isEmpty {
                    SectionTitle("Fichiers modifiés") { if files.count > 1 { Text("\(files.count)") } }
                    ForEach(files) { file in
                        Button { shown = file } label: {
                            ListRow(title: file.name) { icon(GalleryArtifact(name: file.name).symbol) } trailing: { CountsLabel(counts: file.counts) }
                        }.buttonStyle(.atelierRow).accessibilityHint("Affiche ce qui a changé")
                    }
                }
                SectionTitle("Réglages")
                Button { settings = true } label: {
                    ListRow(title: chat.modelName) { icon("sparkles") } trailing: { Text(ThinkingEffortLevel(chat.effort).label) }
                }.buttonStyle(.atelierRow).accessibilityLabel("Modèle").accessibilityValue(chat.modelName + ", effort " + ThinkingEffortLevel(chat.effort).label)
                Button { settings = true } label: {
                    ListRow(title: "Autorisations") { icon("checkmark.shield") } trailing: { Text(chat.effectivePermissionMode.short) }
                }.buttonStyle(.atelierRow)
                Button { title = chat.title; renaming = true } label: {
                    ListRow(title: "Renommer") { icon("pencil") } trailing: { EmptyView() }
                }.buttonStyle(.atelierRow)
            }
        }
        .presentationDetents([.large])
        .accessibilityIdentifier("chat.panel")
        .sheet(item: $shown) { ChangedFileSheet(file: $0, workspace: workspace) }
        .sheet(isPresented: $settings) { ChatSettingsSheet(chat: chat) }
        .alert("Renommer le chat", isPresented: $renaming) {
            TextField("Titre", text: $title)
            Button("Annuler", role: .cancel) {}
            Button("Renommer") { if let thread = chat.selected { workspace.rename(thread, to: title) } }
                .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        // Once, and not at each word that is being written.
        .onAppear {
            questions = Self.questions(of: chat); files = ChangedFile.make(chat.rows)
        }
    }
    private func icon(_ symbol: String) -> some View {
        Image(systemName: symbol).font(.system(size: 17)).foregroundStyle(AtelierTheme.text2).frame(width: 26)
    }
    /// The latest question first: it is the one looked for most often.
    static func questions(of chat: RemoteChatModel) -> [Question] {
        chat.rows.filter { $0.kind == "user" }.reversed().map { row in
            let prompt = chat.editablePrompt(for: row)
            let words = (AnnotationMessageParts(prompt)?.note ?? prompt).split(whereSeparator: \.isWhitespace).joined(separator: " ")
            return Question(id: row.id, text: words.isEmpty ? chat.files(for: row).map(\.name).joined(separator: ", ") : words,
                            date: row.at.map { Date(timeIntervalSince1970: Double($0) / 1000) }, pinned: chat.isPinned(row))
        }
    }
}

// MARK: Attach

/// Everything a message can carry. The sheet closes when something is chosen.
struct AttachSheet: View {
    let workspace: WorkspaceModel
    /// How many more files the message takes.
    let room: Int
    let add: (GalleryArtifact) -> Void
    enum Place { case start, figures, files, articles }
    @State private var place: Place
    @State private var photos: [PhotosPickerItem] = []
    @State private var camera = false
    @State private var browsing = false
    @State private var importing = false
    @State private var problem: String?
    @State private var detent: PresentationDetent
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private static let low = PresentationDetent.height(470)

    init(workspace: WorkspaceModel, room: Int, place: Place = .start, add: @escaping (GalleryArtifact) -> Void) {
        self.workspace = workspace; self.room = room; self.add = add
        _place = State(initialValue: place); _detent = State(initialValue: place == .start ? Self.low : .large)
    }
    private var title: String {
        switch place { case .start: "Joindre"; case .figures: "Figure"; case .files: "Fichier"; case .articles: "Article" }
    }
    var body: some View {
        SheetFrame(title, back: place == .start ? nil : { go(.start) }) {
            VStack(alignment: .leading, spacing: 0) {
                if let problem { NoticeLine(text: problem) }
                switch place {
                case .start: start
                case .figures: ProjectFilePicker(workspace: workspace, figures: true, choose: take)
                case .files: ProjectFilePicker(workspace: workspace, figures: false, choose: take)
                case .articles: ArticlePicker(workspace: workspace, choose: take)
                }
            }
        } trailing: {
            if importing { WorkRing().frame(width: 44, height: 44) }
            else if place == .start && !photos.isEmpty { Button("Ajouter", action: importPhotos).buttonStyle(.atelierPrimary) }
        }
        .presentationDetents([Self.low, .large], selection: $detent)
        .fullScreenCover(isPresented: $camera) { CameraView { image in camera = false; if let image { keep(photo: image) } }.ignoresSafeArea() }
        .fileImporter(isPresented: $browsing, allowedContentTypes: [.pdf, .image, .plainText, .commaSeparatedText, .json, .sourceCode, UTType(filenameExtension: "tex") ?? .text, UTType(filenameExtension: "docx") ?? .data],
                      allowsMultipleSelection: room > 1) { result in
            do { try keep(files: result.get()) } catch { problem = error.localizedDescription }
        }
        .accessibilityIdentifier("chat.attachSheet")
    }
    private func go(_ target: Place) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { place = target }
        problem = nil; detent = target == .start ? Self.low : .large
    }

    private var start: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                if UIImagePickerController.isSourceTypeAvailable(.camera) || workspace.chat.isPreview {
                    Button { if UIImagePickerController.isSourceTypeAvailable(.camera) { camera = true } } label: {
                        VStack(spacing: 4) { Image(systemName: "camera").font(.system(size: 21)); Text("Photo").font(.footnote) }
                            .foregroundStyle(AtelierTheme.text).frame(width: 84, height: 84)
                            .background(AtelierTheme.control, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .buttonStyle(.plain).accessibilityLabel("Prendre une photo")
                }
                // The system shows the photos itself: the app reads none that is not chosen.
                PhotosPicker(selection: $photos, maxSelectionCount: max(1, room), selectionBehavior: .continuous, matching: .images) { EmptyView() }
                    .photosPickerStyle(.compact).photosPickerAccessoryVisibility(.hidden)
                    .photosPickerDisabledCapabilities([.search, .collectionNavigation, .stagingArea, .selectionActions])
                    .frame(height: 84).clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .padding(.leading, AtelierTheme.margin).padding(.top, 4).padding(.bottom, 12)
            line("Figure du projet", "photo") { go(.figures) }
            line("Fichier du projet", "doc.text") { go(.files) }
            line("Article", "books.vertical") { go(.articles) }
            line("Fichier de l’iPhone", "folder") { browsing = true }
        }
        .disabled(importing)
    }
    private func line(_ title: String, _ symbol: String, run: @escaping () -> Void) -> some View {
        Button(action: run) {
            ListRow(title: title) { Image(systemName: symbol).font(.system(size: 18)).foregroundStyle(AtelierTheme.text2).frame(width: 28) } trailing: { EmptyView() }
        }.buttonStyle(.atelierRow)
    }

    // MARK: What comes in

    private func take(_ item: GalleryArtifact) { add(item); dismiss() }
    private func keep(photo image: UIImage) {
        do {
            guard let data = image.jpegData(compressionQuality: 0.95) else { throw CocoaError(.fileReadCorruptFile) }
            keep(local: try PhotoImport.artifact(data: data)); dismiss()
        } catch { problem = "Cette photo ne se lit pas." }
    }
    private func keep(files urls: [URL]) throws {
        for url in urls.prefix(max(1, room)) {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let data = try GalleryModel.importBytes(at: url)
            keep(local: GalleryArtifact(name: url.lastPathComponent, data: data, size: data.count))
        }
        dismiss()
    }
    /// Kept in the gallery too, as everything that comes from the phone.
    private func keep(local item: GalleryArtifact) { workspace.gallery.localItems.append(item); add(item) }
    private func importPhotos() {
        importing = true; problem = nil
        Task {
            defer { importing = false }
            for photo in photos {
                do {
                    guard let data = try await photo.loadTransferable(type: Data.self) else { throw CocoaError(.fileReadCorruptFile) }
                    keep(local: try PhotoImport.artifact(data: data))
                } catch { problem = "Une photo n’a pas pu être lue."; photos = []; return }
            }
            dismiss()
        }
    }
}

private struct CameraView: UIViewControllerRepresentable {
    let done: (UIImage?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(done: done) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let controller = UIImagePickerController()
        controller.sourceType = .camera; controller.delegate = context.coordinator
        return controller
    }
    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
    @MainActor final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (UIImage?) -> Void
        init(done: @escaping (UIImage?) -> Void) { self.done = done }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) { done(info[.originalImage] as? UIImage) }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}

/// The field at the top of a list to choose from.
struct SheetSearchField: View {
    let prompt: String
    @Binding var text: String
    var body: some View {
        HStack(spacing: 9) {
            Image(systemName: "magnifyingglass").font(.system(size: 16)).foregroundStyle(AtelierTheme.secondaryText)
            TextField(prompt, text: $text).autocorrectionDisabled().textInputAutocapitalization(.never).submitLabel(.search)
            if !text.isEmpty {
                Button { text = "" } label: { Image(systemName: "xmark").font(.system(size: 13, weight: .medium)).foregroundStyle(AtelierTheme.secondaryText).frame(width: 32, height: 44).contentShape(Rectangle()) }
                    .buttonStyle(.plain).accessibilityLabel("Effacer la recherche")
            }
        }
        .padding(.leading, 14).padding(.trailing, text.isEmpty ? 14 : 4).frame(minHeight: 44)
        .background(AtelierTheme.control, in: Capsule())
        .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 8)
    }
}

/// The figures or the files of a project, to choose one.
struct ProjectFilePicker: View {
    let workspace: WorkspaceModel
    let figures: Bool
    let choose: (GalleryArtifact) -> Void
    @State private var project = ""
    @State private var query = ""
    @State private var items: [GalleryArtifact] = []
    @State private var loading = true
    @State private var problem: String?
    private var shown: [GalleryArtifact] {
        items.filter { $0.isImage == figures && $0.archive != true && (query.isEmpty || $0.name.localizedStandardContains(query) || ($0.folder ?? "").localizedStandardContains(query)) }
    }
    var body: some View {
        let gallery = workspace.gallery, shown = shown
        VStack(alignment: .leading, spacing: 0) {
            SheetSearchField(prompt: figures ? "Chercher une figure" : "Chercher un fichier", text: $query)
            if gallery.projects.count > 1 { ChipRow(items: gallery.projects.map { (value: $0.id, title: $0.name) }, selection: $project).padding(.bottom, 6) }
            if let problem { NoticeLine(text: problem) }
            else if loading { WorkRing().frame(maxWidth: .infinity).padding(.top, 40) }
            else if shown.isEmpty { EmptyNote(title: query.isEmpty ? (figures ? "Aucune figure dans ce projet" : "Aucun fichier dans ce projet") : "Rien de ce nom").padding(.top, 24) }
            else if figures { grid(shown) }
            else { list(shown) }
        }
        .onAppear {
            guard project.isEmpty else { return }
            let own = workspace.chat.selected?.projectId ?? ""
            project = gallery.projects.contains { $0.id == own } ? own : gallery.selectedProject
        }
        .task(id: project) { await load() }
    }
    private func grid(_ shown: [GalleryArtifact]) -> some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12), count: 2), spacing: 14) {
            ForEach(shown) { item in
                Button { choose(item) } label: { FigureCell(item: item, gallery: workspace.gallery) }.buttonStyle(.plain)
            }
        }
        .padding(.horizontal, AtelierTheme.margin).padding(.top, 6)
    }
    private func list(_ shown: [GalleryArtifact]) -> some View {
        LazyVStack(spacing: 0) {
            ForEach(shown) { item in
                Button { choose(item) } label: {
                    ListRow(title: item.name, detail: item.folder) { FileTile(item: item, gallery: workspace.gallery, width: 34, height: 40) } trailing: { EmptyView() }
                }.buttonStyle(.atelierRow)
            }
        }
    }
    private func load() async {
        guard !project.isEmpty else { loading = false; return }
        problem = nil
        let gallery = workspace.gallery
        let known = gallery.remoteItems.filter { $0.projectID == project }
        if !known.isEmpty { items = known; loading = false } else { items = []; loading = true }
        guard !workspace.chat.isPreview else { loading = false; return }
        do {
            let fresh = try await gallery.composerFiles(project: project)
            guard !Task.isCancelled else { return }
            items = fresh
        } catch { if !Task.isCancelled && items.isEmpty { problem = error.localizedDescription } }
        loading = false
    }
}

/// A figure in a grid: the picture, its name, and which version it is.
struct FigureCell: View {
    let item: GalleryArtifact
    let gallery: GalleryModel
    var detail: String? = nil
    var starred = false
    @State private var image: UIImage?
    @State private var tried = false
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Color.clear.aspectRatio(3 / 2, contentMode: .fit)
                .overlay {
                    if let image { Image(uiImage: image).resizable().scaledToFill() }
                    else {
                        AtelierTheme.control
                        if tried { Image(systemName: item.symbol).font(.system(size: 22)).foregroundStyle(AtelierTheme.secondaryText) }
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: AtelierTheme.cardRadius, style: .continuous))
                .shadow(color: AtelierTheme.shadow, radius: 5, y: 1)
                .overlay(alignment: .topTrailing) {
                    if starred {
                        Image(systemName: "star.fill").font(.system(size: 11)).foregroundStyle(AtelierTheme.text)
                            .frame(width: 24, height: 24).background(AtelierTheme.card, in: Circle()).padding(6)
                    }
                }
            VStack(alignment: .leading, spacing: 1) {
                Text(detail == nil ? item.name : item.stem).font(.subheadline).foregroundStyle(detail == nil ? AtelierTheme.text2 : AtelierTheme.text)
                if let detail { Text(detail).font(.footnote).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit() }
            }
            .lineLimit(1).truncationMode(.middle)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([item.name, detail, starred ? "favori" : nil].compactMap { $0 }.joined(separator: ", ")).accessibilityAddTraits(.isButton)
        .task(id: "\(gallery.connectionRevision):\(item.id):\(item.version ?? "")") {
            image = await gallery.miniature(of: item, side: 190); tried = true
        }
    }
}

/// An article of the library: the Mac attaches its own PDF, whatever its size.
struct ArticlePicker: View {
    let workspace: WorkspaceModel
    let choose: (GalleryArtifact) -> Void
    @State private var query = ""
    var body: some View {
        let library = workspace.library
        let shown = library.articles.filter { $0.hasPdf && (query.isEmpty || $0.matches(query)) }
        VStack(alignment: .leading, spacing: 0) {
            SheetSearchField(prompt: "Titre, auteur, année", text: $query)
            if library.articles.isEmpty && library.busy { WorkRing().frame(maxWidth: .infinity).padding(.top, 40) }
            else if shown.isEmpty { EmptyNote(title: query.isEmpty ? "Aucun article avec un PDF" : "Rien à ce nom", detail: library.error).padding(.top, 24) }
            LazyVStack(spacing: 0) {
                ForEach(shown) { article in
                    Button { choose(article.attachment) } label: {
                        ListRow(title: article.title, detail: article.signature) { EmptyView() } trailing: { EmptyView() }
                    }.buttonStyle(.atelierRow)
                }
            }
        }
        .task { if library.articles.isEmpty && !workspace.chat.isPreview { await library.refresh(using: workspace.gallery) } }
    }
}

extension LibraryArticle {
    /// « Williamson, Menounos, 2021 »
    var signature: String { [creators, year].filter { !$0.isEmpty }.joined(separator: ", ") }
    func matches(_ query: String) -> Bool {
        let text = "\(title) \(creators) \(year) \(publication)"
        return query.split(whereSeparator: \.isWhitespace).allSatisfy { text.localizedStandardContains($0) }
    }
    var attachment: GalleryArtifact {
        GalleryArtifact(name: pdfFile ?? title + ".pdf", libraryKey: key)
    }
}

/// An article in a list: its title on two lines, who wrote it, when.
struct ArticleRow: View {
    let article: LibraryArticle
    var excerpt: AttributedString? = nil
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(article.title).foregroundStyle(AtelierTheme.text).lineLimit(2)
                Text([article.creators, article.publication].filter { !$0.isEmpty }.joined(separator: ", ")).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).lineLimit(1)
                if let excerpt { Text(excerpt).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).lineLimit(2) }
            }
            .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
            Text(article.year).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit()
        }
        .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }
}
