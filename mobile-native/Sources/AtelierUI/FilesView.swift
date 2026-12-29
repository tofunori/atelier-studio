import SwiftUI

/// The « Fichiers » tab: what one reads, the figures, then the folders.
struct FilesView: View {
    @Bindable var workspace: WorkspaceModel
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        let gallery = workspace.gallery, files = gallery.files
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ScreenTitle("Fichiers") {
                    Button { workspace.open(.search) } label: {
                        Image(systemName: "magnifyingglass").font(.system(size: 19)).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .foregroundStyle(AtelierTheme.text).accessibilityLabel("Chercher partout")
                }
                if gallery.namedProjects.count > 1 { ProjectChips(gallery: gallery) }
                if workspace.home.reach == .asleep { MacAsleepNotice(workspace: workspace) }
                else if let problem = gallery.error { NoticeLine(text: problem, action: ("Réessayer", { Task { await gallery.refresh() } })) }
                if files.all.isEmpty { nothing } else {
                    documents(files.documents)
                    figures(files.figures)
                    folders(files.folders)
                }
            }
            .padding(.bottom, 24)
        }
        .background(AtelierTheme.background)
        .refreshable { await gallery.refresh() }
        .task(id: gallery.selectedProject) { await load() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await load() } } }
    }
    private func load() async { if !workspace.chat.isPreview { await workspace.gallery.refresh() } }

    @ViewBuilder private var nothing: some View {
        if workspace.gallery.busy { WorkRing().frame(maxWidth: .infinity).padding(.top, 60) }
        else if workspace.home.reach != .asleep && workspace.gallery.error == nil {
            EmptyNote(title: "Aucun fichier dans ce projet") {
                Button("Importer un fichier") { workspace.importRequested = true }.buttonStyle(.atelierPrimary)
            }
            .padding(.top, 24)
        }
    }

    @ViewBuilder private func documents(_ items: [GalleryArtifact]) -> some View {
        if !items.isEmpty {
            let reviews = Dictionary(workspace.home.reviews.map { ($0.fileId, $0) }, uniquingKeysWith: { first, _ in first })
            // What waits to be read again comes first, whatever its date.
            let shown = (items.filter { reviews[$0.fileID ?? ""] != nil } + items.filter { reviews[$0.fileID ?? ""] == nil }).prefix(4)
            SectionTitle("Documents") {
                if items.count > shown.count { Button("Tout voir") { workspace.open(.documents) }.buttonStyle(.plain).frame(minHeight: 32).contentShape(Rectangle()) }
            }
            ForEach(shown) { FileRow(item: $0, workspace: workspace, review: reviews[$0.fileID ?? ""]) }
        }
    }
    @ViewBuilder private func figures(_ items: [GalleryArtifact]) -> some View {
        if !items.isEmpty {
            SectionTitle("Figures") { Button("Tout voir") { workspace.open(.figures(folder: nil)) }.buttonStyle(.plain).frame(minHeight: 32).contentShape(Rectangle()) }
            FigureGrid(items: Array(items.prefix(4)), workspace: workspace, dated: false)
        }
    }
    @ViewBuilder private func folders(_ names: [String]) -> some View {
        if !names.isEmpty {
            SectionTitle("Dossiers")
            ForEach(names, id: \.self) { name in FolderRow(name: name) { workspace.open(.folder(name)) } }
        }
    }
}

/// The project whose files are on show.
struct ProjectChips: View {
    @Bindable var gallery: GalleryModel
    var body: some View {
        ChipRow(items: gallery.namedProjects.map { (value: $0.id, title: $0.name) }, selection: $gallery.selectedProject).padding(.top, 2)
    }
}

struct FolderRow: View {
    let name: String
    let open: () -> Void
    var body: some View {
        Button(action: open) {
            ListRow(title: name) { FileIcon("folder") } trailing: { Image(systemName: "chevron.right").font(.footnote.weight(.medium)) }
        }
        .buttonStyle(.atelierRow)
    }
}
struct FileIcon: View {
    let symbol: String
    init(_ symbol: String) { self.symbol = symbol }
    var body: some View { Image(systemName: symbol).font(.system(size: 19)).foregroundStyle(AtelierTheme.text2).frame(width: 30).accessibilityHidden(true) }
}

/// A file in a list. A touch opens it, a long press says what else it can do.
struct FileRow: View {
    let item: GalleryArtifact
    let workspace: WorkspaceModel
    var review: DocumentReviewNotice? = nil
    /// The line under the name, when the folder says nothing new.
    var detail: String? = nil
    var body: some View {
        Button { Task { await workspace.openFile(item) } } label: {
            ListRow(title: item.name, detail: review?.words ?? detail) { FileIcon(item.symbol) } trailing: {
                if workspace.opening == item.id { WorkRing() }
                else if review != nil { SignalDot(kind: .waiting) }
                else if let date = item.modifiedAt { Text(AtelierText.moment(date)) }
            }
        }
        .buttonStyle(.atelierRow).disabled(!item.supported).opacity(item.supported ? 1 : 0.5)
        .accessibilityHint(item.supported ? "" : "Ce type de fichier ne s’ouvre pas sur l’\(AtelierText.device)")
        .contextMenu { FileActions(item: item, workspace: workspace) }
    }
}

/// What a long press on a file proposes, the same everywhere.
struct FileActions: View {
    let item: GalleryArtifact
    let workspace: WorkspaceModel
    var body: some View {
        Button("Joindre à un chat", systemImage: "plus.bubble") { workspace.offered = item }
        if item.fileID != nil {
            Button(item.favorite == true ? "Retirer des favoris" : "Garder en favori", systemImage: item.favorite == true ? "star.slash" : "star") {
                workspace.keepFavorite(item, on: item.favorite != true)
            }
        }
    }
}

extension WorkspaceModel {
    func keepFavorite(_ item: GalleryArtifact, on: Bool) {
        Task {
            do { try await gallery.setFavorite(item, on: on) }
            catch { home.failure = error.localizedDescription }
        }
    }
}

struct FigureGrid: View {
    let items: [GalleryArtifact]
    let workspace: WorkspaceModel
    /// With the hour of the version, in the gallery.
    var dated = true
    @Environment(\.dynamicTypeSize) private var type
    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: type.isAccessibilitySize ? 260 : 148), spacing: 12)], alignment: .leading, spacing: 14) {
            ForEach(items) { item in
                Button { Task { await workspace.openFile(item) } } label: {
                    FigureCell(item: item, gallery: workspace.gallery, detail: dated ? item.age() : item.versions.map { "Version \($0)" }, starred: dated && item.favorite == true)
                        .overlay { if workspace.opening == item.id { WorkRing().padding(12).background(AtelierTheme.card, in: Circle()) } }
                }
                .buttonStyle(.plain)
                .contextMenu { FileActions(item: item, workspace: workspace) }
            }
        }
        .padding(.horizontal, AtelierTheme.margin)
    }
}

/// The search field that floats at the bottom of a list, where the thumb is.
struct FindBar: View {
    let prompt: String
    @Binding var text: String
    var focus: FocusState<Bool>.Binding
    /// The new chat button beside it, when the screen offers one.
    var compose: (() -> Void)? = nil
    var body: some View {
        HStack(spacing: 10) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").font(.system(size: 16)).foregroundStyle(AtelierTheme.secondaryText)
                TextField(prompt, text: $text).focused(focus)
                    .autocorrectionDisabled().textInputAutocapitalization(.never).submitLabel(.search)
                if !text.isEmpty {
                    Button { text = "" } label: {
                        Image(systemName: "xmark").font(.system(size: 14, weight: .medium)).foregroundStyle(AtelierTheme.secondaryText).frame(width: 40, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityLabel("Effacer la recherche")
                }
            }
            .padding(.leading, 18).padding(.trailing, text.isEmpty ? 18 : 6).frame(height: 52)
            .contentShape(Capsule()).onTapGesture { focus.wrappedValue = true }
            .atelierGlass(in: Capsule())
            if let compose, !focus.wrappedValue { RoundGlassButton("Nouveau chat", symbol: "square.and.pencil", side: 52, action: compose) }
        }
        .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 6)
    }
}

// MARK: Figures

/// Every figure of the project, in the folders where they are on the Mac.
struct FigureGalleryView: View {
    let workspace: WorkspaceModel
    let folder: String?
    @FocusState private var searching: Bool
    private enum Show: Hashable { case all, favorites, recent }
    private var project: String { workspace.gallery.selectedProject }
    private var filter: GalleryFilterState { workspace.galleryFilters[project] ?? GalleryFilterState() }
    private func change(_ edit: (inout GalleryFilterState) -> Void) {
        var next = filter; edit(&next); workspace.galleryFilters[project] = next
    }
    private var show: Binding<Show> {
        Binding(get: { filter.favoritesOnly ? .favorites : filter.recentOnly ? .recent : .all },
                set: { value in change { $0.favoritesOnly = value == .favorites; $0.recentOnly = value == .recent } })
    }

    var body: some View {
        let filter = filter, files = workspace.gallery.files
        let source = filter.showArchives ? files.all.filter(\.isFigure) : files.figures
        let shown = source.filter { filter.matches($0) && (folder == nil || $0.folder == folder) }
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ChipRow(items: [(value: .all, title: "Toutes"), (value: .favorites, title: "Favoris"), (value: .recent, title: "Cette semaine")], selection: show)
                if shown.isEmpty { empty(filter) }
                else if filter.order == .folder {
                    let groups = ProjectFiles.groups(shown)
                    ForEach(groups) { group in
                        if groups.count > 1 {
                            SectionTitle(group.folder.isEmpty ? "À la racine" : group.folder) { Text("\(group.items.count)") }
                        } else { Color.clear.frame(height: 12) }
                        FigureGrid(items: group.items, workspace: workspace)
                    }
                } else {
                    FigureGrid(items: filter.order == .name ? shown.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending } : shown, workspace: workspace)
                        .padding(.top, 12)
                }
            }
            .padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.immediately)
        .background(AtelierTheme.background)
        .refreshable { await workspace.gallery.refresh() }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            FindBar(prompt: "Chercher une figure", text: Binding(get: { filter.query }, set: { text in change { $0.query = text } }), focus: $searching) {
                workspace.newChatRequested = true
            }
        }
        .navigationTitle(folder.map { ($0 as NSString).lastPathComponent } ?? "Figures")
        .navigationSubtitle(workspace.project(named: project) ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("Trier et importer", systemImage: "ellipsis") {
                    Picker("Trier", selection: Binding(get: { filter.order }, set: { value in change { $0.order = value } })) {
                        ForEach(GalleryFilterState.Order.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    Toggle("Copies archivées", isOn: Binding(get: { filter.showArchives }, set: { value in change { $0.showArchives = value } }))
                    Button("Importer un fichier", systemImage: "square.and.arrow.down") { workspace.importRequested = true }
                }
            }
        }
        .onDisappear { if workspace.surface != .document { change { $0.query = "" } } }
    }
    @ViewBuilder private func empty(_ filter: GalleryFilterState) -> some View {
        if workspace.gallery.busy && workspace.gallery.files.all.isEmpty { WorkRing().frame(maxWidth: .infinity).padding(.top, 60) }
        else if !filter.query.isEmpty { EmptyNote(title: "Aucune figure à ce nom").padding(.top, 24) }
        else if filter.favoritesOnly { EmptyNote(title: "Aucun favori", detail: "Un appui long sur une figure la garde ici.").padding(.top, 24) }
        else { EmptyNote(title: filter.recentOnly ? "Aucune figure cette semaine" : "Aucune figure dans ce projet").padding(.top, 24) }
    }
}

// MARK: Folders and documents

struct FolderView: View {
    let workspace: WorkspaceModel
    let folder: String
    var body: some View {
        let content = workspace.gallery.files.content(of: folder)
        let figures = content.files.filter(\.isFigure), others = content.files.filter { !$0.isFigure }
        let sections = [!content.folders.isEmpty, !figures.isEmpty, !others.isEmpty].filter { $0 }.count
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if !content.folders.isEmpty {
                    if sections > 1 { SectionTitle("Dossiers") }
                    ForEach(content.folders, id: \.self) { name in FolderRow(name: name) { workspace.open(.folder(folder + "/" + name)) } }
                }
                if !figures.isEmpty {
                    if sections > 1 { SectionTitle("Figures") { Text("\(figures.count)") } } else { Color.clear.frame(height: 12) }
                    FigureGrid(items: figures, workspace: workspace)
                }
                if !others.isEmpty {
                    if sections > 1 { SectionTitle("Fichiers") { Text("\(others.count)") } }
                    ForEach(others) { FileRow(item: $0, workspace: workspace) }
                }
                if sections == 0 { EmptyNote(title: "Ce dossier est vide").padding(.top, 24) }
            }
            .padding(.bottom, 24)
        }
        .background(AtelierTheme.background)
        .refreshable { await workspace.gallery.refresh() }
        .navigationTitle((folder as NSString).lastPathComponent)
        .navigationSubtitle(parent)
    }
    private var parent: String {
        let above = (folder as NSString).deletingLastPathComponent
        return above.isEmpty ? workspace.project(named: workspace.gallery.selectedProject) ?? "" : above
    }
}

/// Every document of the project, the latest first.
struct DocumentsView: View {
    let workspace: WorkspaceModel
    @State private var query = ""
    @State private var kind = Kind.all
    @FocusState private var searching: Bool
    enum Kind: String, CaseIterable {
        case all = "Tous", word = "Word", latex = "LaTeX", pdf = "PDF", tables = "Tableaux", notes = "Notes"
        func holds(_ item: GalleryArtifact) -> Bool {
            switch self {
            case .all: true
            case .word: item.ext == "docx"
            case .latex: item.ext == "tex"
            case .pdf: item.ext == "pdf"
            case .tables: ["csv", "tsv"].contains(item.ext)
            case .notes: ["md", "txt", "ipynb"].contains(item.ext)
            }
        }
    }
    var body: some View {
        let documents = workspace.gallery.files.documents
        let kinds = Kind.allCases.filter { kind in documents.contains(where: kind.holds) }
        let shown = documents.filter { item in
            kind.holds(item) && (query.isEmpty || item.name.localizedStandardContains(query) || (item.folder ?? "").localizedStandardContains(query))
        }
        let reviews = Dictionary(workspace.home.reviews.map { ($0.fileId, $0) }, uniquingKeysWith: { first, _ in first })
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if kinds.count > 2 { ChipRow(items: kinds.map { (value: $0, title: $0.rawValue) }, selection: $kind).padding(.bottom, 4) }
                ForEach(shown) { item in
                    FileRow(item: item, workspace: workspace, review: reviews[item.fileID ?? ""], detail: item.folder.flatMap { $0.isEmpty ? nil : $0 })
                }
                if shown.isEmpty { EmptyNote(title: query.isEmpty ? "Aucun document" : "Aucun document à ce nom").padding(.top, 24) }
            }
            .padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.immediately)
        .background(AtelierTheme.background)
        .refreshable { await workspace.gallery.refresh() }
        .safeAreaInset(edge: .bottom, spacing: 0) { FindBar(prompt: "Chercher un document", text: $query, focus: $searching) }
        .navigationTitle("Documents")
        .navigationSubtitle(workspace.project(named: workspace.gallery.selectedProject) ?? "")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Importer un fichier", systemImage: "square.and.arrow.down") { workspace.importRequested = true }
            }
        }
    }
}
