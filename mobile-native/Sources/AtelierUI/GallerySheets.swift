import SwiftUI

/// Everything the gallery can be asked, on one sheet. Its foot says beforehand
/// how many files are left.
struct GalleryFilters: View {
    @Bindable var workspace: WorkspaceModel
    @State private var shelf = GalleryShelf()
    @State private var own: [SavedView] = []
    @State private var naming = false
    @State private var name = ""
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let files = workspace.gallery.files, filter = workspace.galleryFilter
        let content = shelf.content(of: files, filter: filter, order: .name)
        SheetFrame("Filtres") {
            VStack(alignment: .leading, spacing: 0) {
                CardGroup("Formats", rule: 56) {
                    ForEach(groups(content.formats)) { group in family(group.family, group.formats, filter) }
                }
                CardGroup("Montrer", rule: 56) {
                    favorites(files, filter)
                    if workspace.gallery.macViews != nil { statuses(files, filter) }
                    if files.archived > 0 { archives(files, filter) }
                }
                CardTitle("Vues enregistrées").padding(.horizontal, 12).padding(.top, 20).padding(.bottom, 4)
                WrapRow(spacing: 6, lineSpacing: 0) {
                    ForEach(views) { view in
                        viewChip(view, shown: filter.shows(view))
                    }
                    if filter.count > 0, !views.contains(where: filter.shows) {
                        Button { name = ""; naming = true } label: { Label("Garder ces filtres", systemImage: "plus").labelStyle(TightLabel()) }.buttonStyle(PillButtonStyle())
                    }
                }
                .padding(.horizontal, 16)
            }
            .padding(.bottom, 12)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            FilterFoot(count: content.count, unit: ("fichier", "fichiers"), filtered: filter.count > 0) { workspace.galleryFilter.clear() }
        }
        .presentationDetents([.large])
        .onAppear { own = SavedView.kept(for: project) }
        .alert("Garder ces filtres", isPresented: $naming) {
            TextField("Nom de la vue", text: $name)
            Button("Garder") { keep() }.disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
            Button("Annuler", role: .cancel) {}
        } message: { Text("La vue reste sur cet \(AtelierText.device), pour ce projet.") }
        .accessibilityIdentifier("gallery.filtersSheet")
    }
    private var project: String { workspace.gallery.selectedProject }

    // MARK: Formats

    private struct FamilyCount: Identifiable { let family: FileFormat.Family; let formats: [GalleryShelf.Count]; var id: String { family.rawValue } }
    private func groups(_ formats: [GalleryShelf.Count]) -> [FamilyCount] {
        FileFormat.Family.allCases.compactMap { family in
            let own = formats.filter { $0.format.family == family }
            return own.isEmpty ? nil : FamilyCount(family: family, formats: own)
        }
    }
    private func family(_ family: FileFormat.Family, _ formats: [GalleryShelf.Count], _ filter: GalleryFilterState) -> some View {
        let ids = formats.map(\.id), whole = filter.formats.isSuperset(of: ids)
        return VStack(alignment: .leading, spacing: 0) {
            Button { workspace.galleryFilter.toggle(all: ids) } label: {
                FilterLine(symbol: family.symbol, title: family.title, count: formats.reduce(0) { $0 + $1.count }, checked: whole)
            }
            .buttonStyle(.plain).accessibilityAddTraits(whole ? .isSelected : [])
            if formats.count > 1 {
                chips {
                    ForEach(formats) { entry in
                        FilterChip(title: entry.format.name, count: entry.count, selected: filter.formats.contains(entry.id), small: true) { workspace.galleryFilter.toggle(entry.id) }
                    }
                }
            }
        }
    }
    private func chips(@ViewBuilder _ content: () -> some View) -> some View {
        WrapRow(spacing: 2, lineSpacing: 0) { content() }.padding(.leading, 44).padding(.trailing, 10).padding(.bottom, 8)
    }

    // MARK: What to show

    private func favorites(_ files: ProjectFiles, _ filter: GalleryFilterState) -> some View {
        Toggle(isOn: $workspace.galleryFilter.favorites) { FilterLine(symbol: "star", title: "Favoris seulement", count: files.favorites, checked: nil) }
            .tint(AtelierTheme.tertiaryText).padding(.trailing, 14)
    }
    private func archives(_ files: ProjectFiles, _ filter: GalleryFilterState) -> some View {
        Toggle(isOn: $workspace.galleryFilter.archives) { FilterLine(symbol: "archivebox", title: "Copies archivées", count: files.archived, checked: nil) }
            .tint(AtelierTheme.tertiaryText).padding(.trailing, 14)
    }
    private func statuses(_ files: ProjectFiles, _ filter: GalleryFilterState) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            FilterLine(symbol: "smallcircle.filled.circle", title: "Statut", count: nil, checked: nil)
            chips {
                ForEach(FileStatus.allCases, id: \.self) { status in
                    FilterChip(title: status.title, count: files.statuses[status] ?? 0, selected: filter.statuses.contains(status), small: true) { workspace.galleryFilter.toggle(status) }
                }
            }
        }
    }

    // MARK: Saved views

    private var views: [SavedView] {
        // The Mac gives its own three under the same names.
        let mac = (workspace.gallery.macViews ?? []).filter { view in !SavedView.common.contains { $0.id == view.id || $0.label == view.label } }
        return SavedView.common + mac + own
    }
    @ViewBuilder private func viewChip(_ view: SavedView, shown: Bool) -> some View {
        let chip = Button(view.label) {
            if shown { workspace.galleryFilter.clear() } else { workspace.galleryFilter.apply(view) }
        }
        .buttonStyle(PillButtonStyle(strong: shown)).accessibilityAddTraits(shown ? .isSelected : [])
        if view.own {
            chip.contextMenu { Button("Oublier cette vue", systemImage: "trash", role: .destructive) { own.removeAll { $0.id == view.id }; SavedView.keep(own, for: project) } }
        } else { chip }
    }
    private func keep() {
        let filter = workspace.galleryFilter, label = name.trimmingCharacters(in: .whitespaces)
        guard !label.isEmpty else { return }
        own.removeAll { $0.label == label }
        own.append(SavedView(id: UUID().uuidString, label: label, formats: filter.formats, statuses: filter.statuses, favorites: filter.favorites, folder: filter.folder, own: true))
        SavedView.keep(own, for: project)
    }
}

/// The foot of a sheet of filters: it says beforehand how many are left.
struct FilterFoot: View {
    let count: Int
    let unit: (String, String)
    let filtered: Bool
    let clear: () -> Void
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        HStack(spacing: 10) {
            Button("Effacer", action: clear).buttonStyle(.atelierSecondary).disabled(!filtered)
            Button(count == 0 ? "Aucun \(unit.0)" : "Voir " + AtelierText.count(count, unit.0, unit.1)) { dismiss() }
                .buttonStyle(.atelierPrimaryWide).monospacedDigit().contentTransition(.numericText())
        }
        .padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 6)
        .background(AtelierTheme.background)
    }
}

/// One line of the filters: what it is, how many, and whether all of it is kept.
private struct FilterLine: View {
    let symbol: String
    let title: String
    let count: Int?
    let checked: Bool?
    var body: some View {
        HStack(spacing: 13) {
            Image(systemName: symbol).font(.system(size: 18)).foregroundStyle(AtelierTheme.text2).frame(width: 29)
            Text(title).foregroundStyle(AtelierTheme.text)
            Spacer(minLength: 8)
            if let count { Text("\(count)").font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit() }
            if let checked { Image(systemName: "checkmark").font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text).opacity(checked ? 1 : 0) }
        }
        .padding(.leading, 14).padding(.trailing, checked == nil ? 0 : 14).frame(minHeight: 48).contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}
private struct TightLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 6) { configuration.icon.font(.system(size: 13, weight: .medium)); configuration.title }
    }
}

/// Views one after the other, on as many lines as they need.
struct WrapRow: Layout {
    var spacing: CGFloat = 6
    var lineSpacing: CGFloat = 6
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let placed = place(subviews, in: proposal.width ?? .infinity)
        return CGSize(width: proposal.width ?? placed.width, height: placed.height)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, point) in zip(subviews, place(subviews, in: bounds.width).points) {
            view.place(at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y), proposal: .unspecified)
        }
    }
    private func place(_ subviews: Subviews, in width: CGFloat) -> (points: [CGPoint], width: CGFloat, height: CGFloat) {
        var points: [CGPoint] = [], x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width { x = 0; y += line + lineSpacing; line = 0 }
            points.append(CGPoint(x: x, y: y))
            x += size.width + spacing; line = max(line, size.height); widest = max(widest, x - spacing)
        }
        return (points, widest, y + line)
    }
}

// MARK: Folders

/// The folders of the project as a tree, each with the files it holds.
struct GalleryFolders: View {
    @Bindable var workspace: WorkspaceModel
    @State private var unfolded: Set<String> = []
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private struct Row: Identifiable { let folder: ProjectFiles.Folder; let level: Int; var id: String { folder.path } }

    var body: some View {
        let files = workspace.gallery.files, chosen = workspace.galleryFilter.folder
        SheetFrame("Dossiers", subtitle: workspace.galleryTitle) {
            VStack(spacing: 0) {
                CardGroup { line("Tout le projet", "square.grid.2x2", files.total, path: "", level: 0, opens: false, chosen: chosen) }
                if !files.folders.isEmpty {
                    CardGroup(rule: 76) {
                        ForEach(rows(files.folders, level: 0)) { row in
                            line(row.folder.name, "folder", row.folder.count, path: row.folder.path, level: row.level, opens: !row.folder.children.isEmpty, chosen: chosen)
                        }
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .onAppear {
            // The way to the chosen folder is open.
            var path = (chosen as NSString).deletingLastPathComponent
            while !path.isEmpty { unfolded.insert(path); path = (path as NSString).deletingLastPathComponent }
            if !chosen.isEmpty { unfolded.insert(chosen) }
        }
    }
    private func rows(_ folders: [ProjectFiles.Folder], level: Int) -> [Row] {
        folders.flatMap { folder in [Row(folder: folder, level: level)] + (unfolded.contains(folder.path) ? rows(folder.children, level: level + 1) : []) }
    }
    private func line(_ name: String, _ symbol: String, _ count: Int, path: String, level: Int, opens: Bool, chosen: String) -> some View {
        TreeLine(name: name, level: level, open: opens ? unfolded.contains(path) : nil, selected: path == chosen) {
            withAnimation(reduceMotion ? nil : .smooth(duration: 0.15)) { unfolded.formSymmetricDifference([path]) }
        } choose: { workspace.galleryFilter.folder = path; dismiss() } mark: {
            TreeSymbol(symbol)
        } end: {
            Text(LibraryTree.number(count))
            TreeCheck(shown: path == chosen)
        }
    }
}

/// A line of a tree: a chevron unfolds it, all the rest chooses it.
struct TreeLine<Mark: View, End: View>: View {
    let name: String
    var detail: String?
    var level = 0
    /// `nil`: nothing is under it.
    var open: Bool?
    var selected = false
    var unfold: () -> Void = {}
    let choose: () -> Void
    @ViewBuilder var mark: Mark
    @ViewBuilder var end: End
    var body: some View {
        HStack(spacing: 0) {
            Button(action: unfold) {
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .medium)).foregroundStyle(AtelierTheme.secondaryText)
                    .rotationEffect(.degrees(open == true ? 90 : 0)).frame(width: 32, height: 48).contentShape(Rectangle())
            }
            .opacity(open == nil ? 0 : 1).disabled(open == nil).accessibilityHidden(open == nil)
            .accessibilityLabel(open == true ? "Replier \(name)" : "Déplier \(name)")
            Button(action: choose) {
                HStack(spacing: 12) {
                    mark.frame(width: 26)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(name).foregroundStyle(AtelierTheme.text)
                        if let detail { Text(detail).font(.footnote).foregroundStyle(AtelierTheme.secondaryText) }
                    }
                    .lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 8)
                    end.font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit()
                }
                .frame(minHeight: 48).contentShape(Rectangle())
            }
            .accessibilityAddTraits(selected ? .isSelected : [])
        }
        .buttonStyle(.plain)
        .padding(.leading, 6 + CGFloat(min(level, 5)) * 26).padding(.trailing, 14)
    }
}
struct TreeSymbol: View {
    let name: String
    init(_ name: String) { self.name = name }
    var body: some View { Image(systemName: name).font(.system(size: 18)).foregroundStyle(AtelierTheme.text2).accessibilityHidden(true) }
}
/// The place of the check is kept, so that the counts stay in line.
struct TreeCheck: View {
    let shown: Bool
    var body: some View {
        Image(systemName: "checkmark").font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text).opacity(shown ? 1 : 0).accessibilityHidden(true)
    }
}

// MARK: Projects

/// Which project the gallery shows. The folders of single chats stay apart,
/// under the name of their chat.
struct GalleryProjects: View {
    @Bindable var workspace: WorkspaceModel
    @State private var everything = false
    @Environment(\.dismiss) private var dismiss
    private static let few = 4

    var body: some View {
        let gallery = workspace.gallery, symbols = workspace.projectSymbols
        let threads = Dictionary(grouping: workspace.chat.threads.filter { $0.projectId != nil }) { $0.projectId ?? "" }
        // A folder whose chat is gone has nothing to say.
        let kept = gallery.workFolders.filter { threads[$0.id] != nil || $0.id == gallery.selectedProject }
        let folders = kept.sorted { first, second in latest(threads[first.id]) ?? .distantPast > latest(threads[second.id]) ?? .distantPast }
        SheetFrame("Projets") {
            VStack(alignment: .leading, spacing: 0) {
                CardGroup(rule: 57) {
                    ForEach(gallery.namedProjects) { project in
                        row(project.name, detail: when(project.id, threads[project.id]), id: project.id) { ProjectTile(letters: symbols[project.name]) }
                    }
                }
                if !folders.isEmpty {
                    CardGroup("Dossiers de travail", note: "Atelier en crée un pour chaque chat sans projet.", rule: 57) {
                        ForEach(everything ? folders : Array(folders.prefix(Self.few))) { folder in
                            row(threads[folder.id]?.first?.title ?? "Dossier de travail", detail: when(folder.id, threads[folder.id]), id: folder.id) { FolderTile() }
                        }
                        if folders.count > Self.few, !everything {
                            Button { everything = true } label: { CardRow(title: "Voir les \(folders.count)") }.buttonStyle(.plain)
                        }
                    }
                }
                CardGroup(rule: 57) {
                    Button { dismiss(); workspace.importRequested = true } label: { CardRow(title: "Importer un fichier de l’\(AtelierText.device)", symbol: "square.and.arrow.down") }.buttonStyle(.plain)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
    private func latest(_ threads: [RemoteChatModel.Thread]?) -> Date? { threads?.compactMap(\.lastActivity).max() }
    /// When something last moved there: a chat, or a file one has seen.
    private func when(_ id: String, _ threads: [RemoteChatModel.Thread]?) -> String? {
        [latest(threads), workspace.gallery.seen[id]?.latest].compactMap { $0 }.max().map { date in
            Calendar.current.isDateInToday(date) ? "Aujourd’hui" : AtelierText.moment(date).capitalizedFirst
        }
    }
    private func row(_ name: String, detail: String?, id: String, @ViewBuilder tile: () -> some View) -> some View {
        let chosen = id == workspace.gallery.selectedProject
        return Button { workspace.gallery.selectedProject = id; dismiss() } label: {
            HStack(spacing: 13) {
                tile()
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).foregroundStyle(AtelierTheme.text)
                    if let detail { Text(detail).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText) }
                }
                .lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                if let count = workspace.gallery.seen[id]?.count { Text("\(count)").font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit() }
                Image(systemName: "checkmark").font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text).opacity(chosen ? 1 : 0)
            }
            .padding(.horizontal, 14).padding(.vertical, 9).frame(minHeight: 56).contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain).accessibilityAddTraits(chosen ? .isSelected : [])
    }
}
/// The mark of a folder made for one chat.
private struct FolderTile: View {
    @ScaledMetric(relativeTo: .body) private var side: CGFloat = 30
    var body: some View {
        RoundedRectangle(cornerRadius: 8, style: .continuous).fill(AtelierTheme.control).frame(width: side, height: side)
            .overlay { Image(systemName: "folder").font(.system(size: side * 0.46)).foregroundStyle(AtelierTheme.text2) }.accessibilityHidden(true)
    }
}

extension String {
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}
