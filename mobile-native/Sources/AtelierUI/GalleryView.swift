import SwiftUI

/// The « Galerie » tab: every file of a project as it looks, and its filters
/// always at hand.
struct GalleryView: View {
    @Bindable var workspace: WorkspaceModel
    @AppStorage("atelier.gallery.order") private var order = GalleryFilterState.Order.recent
    @AppStorage("atelier.gallery.look") private var look = GalleryFilterState.Look.grid
    @State private var shelf = GalleryShelf()
    @State private var panel: Panel?
    @State private var shared: SharedFile?
    @State private var position = ScrollPosition(edge: .top)
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private enum Panel: String, Identifiable { case filters, folders, projects; var id: Self { self } }

    var body: some View {
        shown
            .refreshable { await workspace.gallery.refresh() }
            .task(id: workspace.gallery.selectedProject) { await load() }
            .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await load() } } }
            .onChange(of: workspace.galleryFilter) { _, _ in position.scrollTo(edge: .top) }
            .onChange(of: order) { _, _ in position.scrollTo(edge: .top) }
            .sheet(item: $panel) { sheet($0) }
            .sheet(item: $shared) { ShareSheet(file: $0).presentationDetents([.medium, .large]) }
            .onAppear { play(ExampleWorkspace.scene) }
    }
    @ViewBuilder private func sheet(_ panel: Panel) -> some View {
        switch panel {
        case .filters: GalleryFilters(workspace: workspace)
        case .folders: GalleryFolders(workspace: workspace)
        case .projects: GalleryProjects(workspace: workspace)
        }
    }
    private var shown: some View {
        page
            .scrollPosition($position)
            .scrollEdgeEffectHidden(true, for: .top)
            .overlay(alignment: .top) {
                // The bar of the filters stops under the clock: nothing shows above it.
                Color.clear.frame(height: 0).background(AtelierTheme.background, ignoresSafeAreaEdges: .top)
            }
            .background(AtelierTheme.background)
            .animation(reduceMotion ? nil : .smooth(duration: 0.15), value: look)
    }
    private var page: some View {
        let files = workspace.gallery.files, filter = workspace.galleryFilter
        let content = shelf.content(of: files, filter: filter, order: order)
        let reviews = Dictionary(workspace.home.reviews.map { ($0.fileId, $0) }, uniquingKeysWith: { first, _ in first })
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                heading(filter)
                if workspace.home.reach == .asleep { MacAsleepNotice(workspace: workspace).padding(.bottom, 8) }
                else if let problem = workspace.gallery.error { NoticeLine(text: problem, action: ("Réessayer", { Task { await workspace.gallery.refresh() } })) }
                if files.all.isEmpty { nothing } else {
                    Section {
                        // While the others arrive, nobody can say that no file answers.
                        if content.count == 0 { if workspace.gallery.partial { nothing } else { noMatch(filter) } }
                        ForEach(content.sections) { section in
                            title(section, first: section.id == content.sections.first?.id)
                            if look == .grid { grid(section.items, reviews) } else { list(section.items, reviews) }
                        }
                    } header: { bar(content, filter) }
                }
            }
            .padding(.bottom, 24)
        }
    }
    private func load() async { if !workspace.chat.isPreview { await workspace.gallery.refresh(joining: true) } }

    // MARK: The head

    private func heading(_ filter: GalleryFilterState) -> some View {
        HStack(spacing: 0) {
            Button { panel = .projects } label: {
                HStack(spacing: 8) {
                    Text(workspace.galleryTitle).font(.title.weight(.semibold)).kerning(-0.5).foregroundStyle(AtelierTheme.text).lineLimit(1).minimumScaleFactor(0.7)
                    Image(systemName: "chevron.down").font(.system(size: 14, weight: .medium)).foregroundStyle(AtelierTheme.secondaryText)
                }
                .frame(minHeight: 60).contentShape(Rectangle())
            }
            .accessibilityLabel(workspace.galleryTitle).accessibilityHint("Changer de projet").accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("gallery.project")
            Spacer(minLength: 12)
            Button { workspace.open(.search) } label: { Image(systemName: "magnifyingglass").modifier(HeadIcon()) }
                .accessibilityLabel("Chercher un fichier")
            Button { panel = .filters } label: {
                Image(systemName: "slider.horizontal.3").modifier(HeadIcon())
                    .overlay(alignment: .topTrailing) { if filter.count > 0 { CountBadge(count: filter.count).padding(.top, 3).padding(.trailing, 1) } }
            }
            .accessibilityLabel("Tous les filtres").accessibilityValue(filter.count > 0 ? AtelierText.count(filter.count, "filtre", "filtres") : "")
            .accessibilityIdentifier("gallery.filters")
        }
        .buttonStyle(.plain)
        .padding(.leading, AtelierTheme.margin).padding(.trailing, 10)
    }

    /// The formats, then where one is and how the files are arranged.
    private func bar(_ content: GalleryShelf.Content, _ filter: GalleryFilterState) -> some View {
        VStack(spacing: 0) {
            ScrollView(.horizontal) {
                HStack(spacing: 2) {
                    if filter.count > 0 {
                        FilterChip(symbol: "xmark", label: "Effacer les filtres") { workspace.galleryFilter.clear() }
                    }
                    FilterChip(symbol: filter.favorites ? "star.fill" : "star", label: "Favoris seulement", selected: filter.favorites) { workspace.galleryFilter.favorites.toggle() }
                    // A count says how many there are: it waits for the last files.
                    ForEach(content.formats) { entry in
                        FilterChip(title: entry.format.name, count: workspace.gallery.partial ? nil : entry.count, selected: filter.formats.contains(entry.id)) { workspace.galleryFilter.toggle(entry.id) }
                    }
                }
                .padding(.horizontal, 14)
            }
            .scrollIndicators(.hidden)
            HStack(spacing: 0) {
                Button { panel = .folders } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "folder").font(.system(size: 15)).foregroundStyle(AtelierTheme.secondaryText)
                        Text(filter.folder.isEmpty ? "Tout le projet" : filter.folder).lineLimit(1).truncationMode(.head)
                        if workspace.gallery.partial { WorkRing(side: 12).accessibilityLabel("La suite arrive") }
                        else { Text(content.count.formatted(.number.locale(AtelierText.locale))).font(.footnote).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit() }
                    }
                    .padding(.horizontal, 8).frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityHint("Choisir un dossier").accessibilityIdentifier("gallery.folder")
                Spacer(minLength: 8)
                Menu {
                    Picker("Trier", selection: $order) { ForEach(GalleryFilterState.Order.allCases, id: \.self) { Text($0.label).tag($0) } }
                } label: {
                    HStack(spacing: 6) {
                        Text(order.label)
                        Image(systemName: "chevron.down").font(.system(size: 11, weight: .medium)).foregroundStyle(AtelierTheme.secondaryText)
                    }
                    .padding(.horizontal, 8).frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("Trier : \(order.label)")
                Button { look = look == .grid ? .list : .grid } label: {
                    Image(systemName: look == .grid ? "list.bullet" : "square.grid.2x2").font(.system(size: 16)).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(look == .grid ? "Voir en liste" : "Voir en grille")
            }
            .font(.subheadline).foregroundStyle(AtelierTheme.text2)
            .buttonStyle(.plain)
            .padding(.leading, 14).padding(.trailing, 10)
        }
        .background(AtelierTheme.background)
    }

    // MARK: The files

    @ViewBuilder private func title(_ section: GallerySection, first: Bool) -> some View {
        if section.title.isEmpty { Color.clear.frame(height: 6) }
        else { SectionTitle(section.title) { Text("\(section.items.count)") }.padding(.top, first ? -14 : 0) }
    }
    private func grid(_ items: [GalleryArtifact], _ reviews: [String: DocumentReviewNotice]) -> some View {
        FileGrid(items: items) { item in
            opens(item) { FileCard(item: item, gallery: workspace.gallery, review: reviews[item.fileID ?? ""], opening: workspace.opening == item.id) }.buttonStyle(FileCardStyle())
        }
    }
    private func list(_ items: [GalleryArtifact], _ reviews: [String: DocumentReviewNotice]) -> some View {
        ForEach(items) { item in
            opens(item) { FileRow(item: item, gallery: workspace.gallery, review: reviews[item.fileID ?? ""], opening: workspace.opening == item.id) }.buttonStyle(.atelierRow)
        }
    }
    private func opens(_ item: GalleryArtifact, @ViewBuilder label: () -> some View) -> some View {
        Button { Task { await workspace.openFile(item) } } label: { label() }
            .contextMenu {
                FileActions(item: item, workspace: workspace, places: true) { shared = $0 }
            } preview: { FileLook(item: item, gallery: workspace.gallery) }
    }

    // MARK: Nothing to show

    @ViewBuilder private var nothing: some View {
        if workspace.gallery.busy {
            VStack(spacing: 16) {
                WorkRing()
                if let delay = workspace.gallery.delay { Text(delay).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).multilineTextAlignment(.center) }
            }
            .frame(maxWidth: .infinity).padding(.top, 60).padding(.horizontal, 32)
        }
        else if workspace.home.reach != .asleep && workspace.gallery.error == nil {
            EmptyNote(title: "Aucun fichier dans ce projet") {
                Button("Importer un fichier") { workspace.importRequested = true }.buttonStyle(.atelierPrimary)
            }
            .padding(.top, 24)
        }
    }
    private func noMatch(_ filter: GalleryFilterState) -> some View {
        EmptyNote(title: "Aucun fichier", detail: filter.count > 0 ? "Aucun ne répond à ces filtres." : "Ce dossier est vide.") {
            Button(filter.count > 0 ? "Effacer les filtres" : "Voir tout le projet") {
                if filter.count > 0 { workspace.galleryFilter.clear() } else { workspace.galleryFilter.folder = "" }
            }
            .buttonStyle(.atelierPrimary)
        }
        .padding(.top, 24)
    }

    /// The state a capture shows, in the simulator.
    private func play(_ scene: String) {
        #if targetEnvironment(simulator)
        switch scene {
        case "files-filtered": workspace.galleryFilter.formats = ["png", "svg"]; order = .folder; look = .grid
        case "files-list": workspace.galleryFilter.formats = ["py", "csv", "ipynb", "tex"]; order = .recent; look = .list
        case "files-filters": workspace.galleryFilter.formats = ["png", "svg", "pdf"]; order = .recent; look = .grid; panel = .filters
        case "files-folders": workspace.galleryFilter.folder = "figures"; order = .recent; look = .grid; panel = .folders
        case "files-projects": order = .recent; look = .grid; panel = .projects
        case "files", "files-partial": order = .recent; look = .grid
        default: break
        }
        #endif
    }
}

extension WorkspaceModel {
    /// The filters of the project on show. Each project keeps its own.
    var galleryFilter: GalleryFilterState {
        get { galleryFilters[gallery.selectedProject] ?? GalleryFilterState() }
        set { galleryFilters[gallery.selectedProject] = newValue }
    }
    var galleryTitle: String { place(gallery.selectedProject) ?? "Galerie" }
    /// A project by its name, or the folder of a chat by what the chat is about.
    func place(_ id: String) -> String? {
        if let name = project(named: id) { return name }
        guard gallery.workFolders.contains(where: { $0.id == id }) else { return nil }
        return chat.threads.first { $0.projectId == id }?.title ?? "Dossier de travail"
    }
}

/// An icon at the end of a large title.
struct HeadIcon: ViewModifier {
    func body(content: Content) -> some View {
        content.font(.system(size: 19)).foregroundStyle(AtelierTheme.text).frame(width: 44, height: 44).contentShape(Rectangle())
    }
}
/// How many filters are set, on the button that sets them.
struct CountBadge: View {
    let count: Int
    var body: some View {
        Text("\(count)").font(.system(size: 11, weight: .semibold)).monospacedDigit().foregroundStyle(AtelierTheme.background)
            .frame(minWidth: 17, minHeight: 17).background(AtelierTheme.text, in: Capsule()).accessibilityHidden(true)
    }
}

/// A choice among several that add up. Chosen, it has a ground.
struct FilterChip: View {
    var title: String? = nil
    var symbol: String? = nil
    var count: Int? = nil
    var label: String? = nil
    var selected = false
    /// Inside a card, where the line is tighter.
    var small = false
    /// What it counts, one and several.
    var unit = ("fichier", "fichiers")
    let action: () -> Void
    private var spoken: String {
        let name = label ?? title ?? ""
        return count.map { name + ", " + AtelierText.count($0, unit.0, unit.1) } ?? name
    }
    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if let symbol { Image(systemName: symbol).font(.system(size: 15)) }
                if let title { Text(title).font(.subheadline.weight(selected ? .medium : .regular)) }
                if let count { Text(LibraryTree.number(count)).font(.footnote).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit() }
            }
            .foregroundStyle(selected ? AtelierTheme.text : AtelierTheme.text2)
            .fixedSize()
            .padding(.horizontal, title == nil ? 0 : 12)
            .frame(minWidth: title == nil ? 40 : nil, minHeight: 34)
            .background(selected ? AtelierTheme.controlStrong : .clear, in: Capsule())
            .frame(minHeight: small ? 40 : 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(spoken)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

// MARK: A file

/// Two cards side by side on a phone, more where there is room.
struct FileGrid<Card: View>: View {
    let items: [GalleryArtifact]
    @ViewBuilder let card: (GalleryArtifact) -> Card
    @Environment(\.dynamicTypeSize) private var type
    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: type.isAccessibilitySize ? 260 : 148), spacing: 12)], alignment: .leading, spacing: 18) {
            ForEach(items) { card($0) }
        }
        .padding(.horizontal, AtelierTheme.margin)
    }
}

/// A file in the grid: what it looks like, its name, its kind and its hour.
struct FileCard: View {
    let item: GalleryArtifact
    let gallery: GalleryModel
    /// Its changes wait to be read again.
    var review: DocumentReviewNotice? = nil
    var opening = false
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            FilePreview(item: item, gallery: gallery).aspectRatio(3 / 2, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: AtelierTheme.cardRadius, style: .continuous))
                .shadow(color: AtelierTheme.shadow, radius: 5, y: 1)
                .overlay(alignment: .topTrailing) {
                    if item.favorite == true {
                        Image(systemName: "star.fill").font(.system(size: 11)).foregroundStyle(AtelierTheme.text)
                            .frame(width: 24, height: 24).background(AtelierTheme.card, in: Circle()).padding(7)
                    }
                }
                .overlay { if opening { WorkRing().padding(12).background(AtelierTheme.card, in: Circle()) } }
            VStack(alignment: .leading, spacing: 1) {
                Text((item.name as NSString).lastPathComponent).font(.subheadline).foregroundStyle(AtelierTheme.text).truncationMode(.middle)
                HStack(spacing: 6) {
                    if review != nil { SignalDot(kind: .waiting) }
                    Text(line).font(.footnote).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit()
                }
            }
            .lineLimit(1)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityAddTraits(.isButton)
    }
    private var line: String {
        if let review { return review.words }
        return item.modifiedAt.map { item.format.name + " · " + AtelierText.moment($0) } ?? item.format.name
    }
    private var spoken: String {
        var parts = [item.name, line]
        if item.favorite == true { parts.append("favori") }
        if let status = item.status { parts.append(status.title) }
        return parts.joined(separator: ", ")
    }
}
private struct FileCardStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.8 : 1).animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// The same file on one line, closer to the next.
struct FileRow: View {
    let item: GalleryArtifact
    let gallery: GalleryModel
    var review: DocumentReviewNotice? = nil
    var opening = false
    var body: some View {
        let folder = item.folder ?? ""
        ListRow(title: (item.name as NSString).lastPathComponent, detail: review?.words ?? (folder.isEmpty ? "Racine du projet" : folder)) {
            FilePreview(item: item, gallery: gallery, width: 60).frame(width: 60, height: 40)
                .clipShape(RoundedRectangle(cornerRadius: AtelierTheme.controlRadius, style: .continuous))
                .shadow(color: AtelierTheme.shadow, radius: 3, y: 1)
        } trailing: {
            HStack(spacing: 6) {
                if opening { WorkRing() }
                else {
                    if review != nil { SignalDot(kind: .waiting) }
                    if item.favorite == true { Image(systemName: "star.fill").font(.system(size: 11)).accessibilityLabel("Favori") }
                    if let date = item.modifiedAt { Text(AtelierText.moment(date)) }
                }
            }
        }
    }
}

/// The file closer, above what a long press proposes.
private struct FileLook: View {
    let item: GalleryArtifact
    let gallery: GalleryModel
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            FilePreview(item: item, gallery: gallery, width: 340).frame(width: 340, height: 227)
            VStack(alignment: .leading, spacing: 2) {
                Text((item.name as NSString).lastPathComponent).font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text).truncationMode(.middle)
                Text(line).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit()
            }
            .lineLimit(1).padding(.horizontal, 16).padding(.vertical, 11)
        }
        .frame(width: 340).background(AtelierTheme.card)
    }
    private var line: String {
        var parts: [String] = []
        if let folder = item.folder, !folder.isEmpty { parts.append(folder) }
        if let date = item.modifiedAt { parts.append(AtelierText.moment(date)) }
        if let versions = item.versions, versions > 1 { parts.append("\(versions) versions") }
        return parts.joined(separator: ", ")
    }
}

struct FileIcon: View {
    let symbol: String
    init(_ symbol: String) { self.symbol = symbol }
    var body: some View { Image(systemName: symbol).font(.system(size: 19)).foregroundStyle(AtelierTheme.text2).frame(width: 30).accessibilityHidden(true) }
}

/// What a file can do without being opened, the same everywhere.
struct FileActions: View {
    let item: GalleryArtifact
    let workspace: WorkspaceModel
    /// In the gallery: its folder and its versions, which an open file already shows.
    var places = false
    var share: ((SharedFile) -> Void)? = nil
    var body: some View {
        if item.fileID != nil {
            Button(item.favorite == true ? "Retirer des favoris" : "Garder en favori", systemImage: item.favorite == true ? "star.slash" : "star") {
                workspace.keepFavorite(item, on: item.favorite != true)
            }
        }
        Button("Joindre à un chat", systemImage: "plus.bubble") { workspace.offered = item }
        if item.fileID != nil, workspace.gallery.macViews != nil {
            Picker(selection: Binding(get: { item.status }, set: { workspace.mark(item, as: $0) })) {
                Text("Aucun").tag(FileStatus?.none)
                ForEach(FileStatus.allCases, id: \.self) { Text($0.title).tag(FileStatus?.some($0)) }
            } label: { Label(item.status.map { "Statut : \($0.title)" } ?? "Statut", systemImage: "smallcircle.filled.circle") }
            .pickerStyle(.menu)
        }
        if places {
            if (item.versions ?? 1) > 1 {
                Button("Comparer deux versions", systemImage: "arrow.left.and.right.square") { Task { await workspace.compareVersions(item) } }
            }
            if let folder = item.folder, !folder.isEmpty {
                Button("Voir dans son dossier", systemImage: "folder") { workspace.galleryFilter = GalleryFilterState(folder: folder) }
            }
        }
        if let share {
            Button("Partager", systemImage: "square.and.arrow.up") {
                Task { do { share(try await workspace.sharedCopy(of: item)) } catch { workspace.home.failure = error.localizedDescription } }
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
    func mark(_ item: GalleryArtifact, as status: FileStatus?) {
        Task {
            do { try await gallery.setStatus(item, to: status) }
            catch { home.failure = error.localizedDescription }
        }
    }
    func compareVersions(_ item: GalleryArtifact) async {
        await openFile(item)
        guard shows(.document), viewedArtifact?.id == item.id, showsFigure else { return }
        await figure.load(using: gallery)
        if figure.item?.id == item.id, figure.versions.count > 1 { open(.compare) }
    }
    /// A copy under its own name, for another app.
    func sharedCopy(of item: GalleryArtifact) async throws -> SharedFile {
        let data = try await gallery.contents(item)
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("atelier-partage", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent((item.name as NSString).lastPathComponent)
        try data.write(to: url, options: .atomic)
        return SharedFile(url: url)
    }
}

/// The search field that floats at the bottom of a list, where the thumb is.
struct FindBar: View {
    let prompt: String
    @Binding var text: String
    var focus: FocusState<Bool>.Binding
    var body: some View {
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
        .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 6)
        .atelierFoot()
    }
}
