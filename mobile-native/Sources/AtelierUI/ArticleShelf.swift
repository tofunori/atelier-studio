import SwiftUI

/// The articles of one place of the library: a view, a collection or a group.
struct ArticleShelfView: View {
    @Bindable var workspace: WorkspaceModel
    let place: LibraryPlace
    @AppStorage("atelier.library.order") private var order = LibraryFilter.Order.added
    @AppStorage("atelier.library.reversed") private var reversed = false
    @State private var shelf = LibraryShelf()
    @State private var opened: LibraryArticle?
    @State private var filing: LibraryArticle?
    @State private var sorting = false

    private var library: LibraryModel { workspace.library }
    private var filter: LibraryFilter { library.filters[place] ?? LibraryFilter() }

    var body: some View {
        let tree = library.tree, folder = tree.folder(place)
        let content = shelf.content(of: place, held: workspace.articles(in: place), stamp: library.stamp, filter: filter, order: order, reversed: reversed)
        list(content, folder)
            .background(AtelierTheme.background)
            .safeAreaInset(edge: .bottom, spacing: 0) { FindBarButton(prompt: prompt) { workspace.open(.articleSearch(place)) } }
            .navigationTitle(workspace.name(of: place)).navigationBarTitleDisplayMode(.inline)
            .navigationSubtitle(tree.parent(of: place)?.name ?? counted(content.total))
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Trier et filtrer", systemImage: "arrow.up.arrow.down") { sorting = true }.accessibilityIdentifier("shelf.sort")
                }
            }
            .refreshable { if !workspace.chat.isPreview { await library.refresh(using: workspace.gallery) } }
            .sheet(isPresented: $sorting) { ShelfFilters(workspace: workspace, place: place, order: $order, reversed: $reversed) }
            .sheet(item: $opened) { ArticleSheet(workspace: workspace, article: $0) }
            .sheet(item: $filing) { FilingSheet(workspace: workspace, article: $0) }
            .onAppear { play(ExampleWorkspace.scene) }
    }
    private func counted(_ total: Int) -> String { LibraryTree.number(total) + (total < 2 ? " article" : " articles") }
    private var prompt: String {
        switch place {
        case .all: "Chercher un article"
        case .collection: "Chercher dans la collection"
        default: "Chercher dans \(workspace.name(of: place))"
        }
    }

    // MARK: The list

    private func list(_ content: LibraryShelf.Content, _ folder: LibraryTree.Folder?) -> some View {
        List {
            Group {
                if content.total > 0 || folder?.children.isEmpty == false { chips(content, folder) }
                if let folder, folder.planned { PlanLine(read: folder.read, count: folder.count) }
                if content.articles.isEmpty { nothing(content) }
                ForEach(content.articles) { row($0) }
            }
            .listRowInsets(EdgeInsets()).listRowSeparator(.hidden).listRowBackground(Color.clear)
        }
        .listStyle(.plain).scrollContentBackground(.hidden).environment(\.defaultMinListRowHeight, 1)
    }
    private func row(_ article: LibraryArticle) -> some View {
        Button { opened = article } label: {
            ArticleRow(article: article, end: place == .reading ? workspace.place(in: article)?.words : nil)
        }
        .buttonStyle(.atelierRow)
        .contextMenu { ArticleActions(workspace: workspace, article: article, file: { filing = article }) }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if library.keeps {
                Button(article.fav == true ? "Retirer" : "Favori", systemImage: article.fav == true ? "star.slash" : "star") { workspace.keep(article, favorite: article.fav != true) }
                    .tint(AtelierTheme.slidStrong)
                Button("Classer", systemImage: "folder") { filing = article }.tint(AtelierTheme.slid)
            }
        }
    }
    /// What is under this place, or the four choices one makes most. What is
    /// chosen stays in sight, wherever it was chosen.
    private func chips(_ content: LibraryShelf.Content, _ folder: LibraryTree.Folder?) -> some View {
        let children = folder?.children ?? []
        let kinds = LibraryFilter.Kind.allCases.filter { filter.kinds.contains($0) || (children.isEmpty && $0 != .sought) }
        return ScrollView(.horizontal) {
            HStack(spacing: 2) {
                if filter.count > 0 { FilterChip(symbol: "xmark", label: "Effacer les filtres") { library.filters[place] = nil } }
                ForEach(kinds) { kind in
                    FilterChip(title: kind.title, count: content.counts[kind] ?? 0, selected: filter.kinds.contains(kind), unit: ("article", "articles")) { library.filters[place, default: .init()].toggle(kind) }
                }
                ForEach(filter.tags.sorted(), id: \.self) { tag in
                    FilterChip(title: tag, selected: true) { library.filters[place, default: .init()].toggle(tag) }
                }
                ForEach(children) { child in
                    Button { workspace.open(.shelf(child.place)) } label: {
                        HStack(spacing: 7) {
                            Image(systemName: "folder").font(.system(size: 14)).foregroundStyle(AtelierTheme.secondaryText)
                            Text(child.name)
                            Text(LibraryTree.number(child.count)).font(.footnote).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit()
                        }
                    }
                    .buttonStyle(PillButtonStyle()).padding(.horizontal, 2)
                }
            }
            .padding(.horizontal, 12)
        }
        .scrollIndicators(.hidden).padding(.bottom, 4)
    }
    @ViewBuilder private func nothing(_ content: LibraryShelf.Content) -> some View {
        if content.total > 0 {
            EmptyNote(title: "Aucun article", detail: "Aucun ne répond à ces filtres.") {
                Button("Effacer les filtres") { library.filters[place] = nil }.buttonStyle(.atelierPrimary)
            }
        } else { EmptyNote(title: "Aucun article", detail: why) }
    }
    private var why: String {
        switch place {
        case .all: "Ta bibliothèque Zotero du Mac s’affiche ici."
        case .reading: "Ce que tu as ouvert depuis un mois, et pas fini, se retrouve ici."
        case .annotated: "Ce que tu surlignes, ici, sur le Mac ou dans Zotero, se retrouve ici."
        case .favorites: library.keeps ? "Glisse un article vers la gauche pour le garder en favori." : "Relance Atelier sur ton Mac pour voir tes favoris ici."
        case .collection, .group: library.tree.folder(place) == nil ? "Cette collection n’est plus dans Zotero." : "Cette collection est vide."
        }
    }
    /// The state a capture shows, in the simulator.
    private func play(_ scene: String) {
        #if targetEnvironment(simulator)
        switch scene {
        case "article": opened = library.article("ARTICLE1")
        case "articles-file": filing = library.article("ARTICLE1")
        case "articles-sort": library.filters[place] = LibraryFilter(kinds: [.unread], tags: ["black carbon"]); sorting = true
        default: break
        }
        #endif
    }
}

/// How far one is in a reading plan.
private struct PlanLine: View {
    let read: Int
    let count: Int
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("\(Text("\(read)").fontWeight(.medium).foregroundStyle(AtelierTheme.text)) \(read < 2 ? "lu" : "lus") sur \(count)")
                .font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit()
            Capsule().fill(AtelierTheme.controlStrong).frame(height: 5)
                .overlay(alignment: .leading) {
                    GeometryReader { room in Capsule().fill(AtelierTheme.text2).frame(width: count == 0 ? 0 : room.size.width * CGFloat(read) / CGFloat(count)) }
                }
                .accessibilityHidden(true)
        }
        .padding(.horizontal, AtelierTheme.margin).padding(.top, 6).padding(.bottom, 10)
    }
}

/// The search of a place, before one looks for anything.
struct FindBarButton: View {
    let prompt: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").font(.system(size: 16))
                Text(prompt).lineLimit(1)
                Spacer(minLength: 0)
            }
            .foregroundStyle(AtelierTheme.secondaryText).padding(.horizontal, 18).frame(height: 52).contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .atelierGlass(in: Capsule(), interactive: true)
        .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 6)
        .atelierFoot()
        .accessibilityIdentifier("shelf.search")
    }
}

// MARK: Sorting and filtering

/// The order of a list of articles, and what it is narrowed to.
struct ShelfFilters: View {
    @Bindable var workspace: WorkspaceModel
    let place: LibraryPlace
    @Binding var order: LibraryFilter.Order
    @Binding var reversed: Bool
    @State private var shelf = LibraryShelf()
    @State private var query = ""
    private static let few = 24
    private var library: LibraryModel { workspace.library }

    var body: some View {
        let filter = library.filters[place] ?? LibraryFilter()
        let content = shelf.content(of: place, held: workspace.articles(in: place), stamp: library.stamp, filter: filter, order: .added, reversed: false)
        SheetFrame("Trier et filtrer") {
            VStack(alignment: .leading, spacing: 0) {
                heading("Trier par").padding(.top, 8)
                SegmentBar(items: LibraryFilter.Order.allCases.map { (value: $0, title: name($0)) }, selection: chosen, symbol: reversed ? "arrow.up" : "arrow.down", again: { reversed.toggle() })
                    .padding(.horizontal, 16)
                heading("Montrer").padding(.top, 22)
                WrapRow(spacing: 2, lineSpacing: 0) {
                    ForEach(LibraryFilter.Kind.allCases) { kind in
                        FilterChip(title: kind.title, count: content.counts[kind] ?? 0, selected: filter.kinds.contains(kind), unit: ("article", "articles")) { library.filters[place, default: .init()].toggle(kind) }
                    }
                }
                .padding(.horizontal, 14)
                if !content.tags.isEmpty { tags(content.tags, filter) }
            }
            .padding(.bottom, 12)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            FilterFoot(count: content.articles.count, unit: ("article", "articles"), filtered: filter.count > 0) { library.filters[place] = nil }
        }
        .presentationDetents([.fraction(0.7), .large])
        .accessibilityIdentifier("shelf.filters")
    }
    /// A new order starts from its natural side.
    private var chosen: Binding<LibraryFilter.Order> { Binding { order } set: { order = $0; reversed = false } }
    private func name(_ order: LibraryFilter.Order) -> String {
        switch order {
        case .added: place == .reading ? "Ouvert" : "Ajout"
        case .year: "Année"
        case .author: "Auteur"
        case .title: "Titre"
        }
    }
    private func heading(_ title: String) -> some View { CardTitle(title).padding(.horizontal, 12).padding(.bottom, 8) }
    @ViewBuilder private func tags(_ all: [(name: String, count: Int)], _ filter: LibraryFilter) -> some View {
        let words = SearchModel.words(query)
        let found = words.isEmpty ? all : all.filter { SearchModel.names($0.name, hold: words) }
        // A library has hundreds of them: the most used, and those one looks for.
        let shown = found.enumerated().filter { $0.offset < Self.few || filter.tags.contains($0.element.name) }.map { $0.element.name }
        let counts = Dictionary(all.map { ($0.name, $0.count) }, uniquingKeysWith: { first, _ in first })
        heading("Étiquettes").padding(.top, 22)
        if all.count > Self.few { SheetSearchField(prompt: "Chercher une étiquette", text: $query).padding(.top, -8) }
        if shown.isEmpty { Text("Aucune étiquette à ce nom").font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).padding(.horizontal, 26).frame(minHeight: 44) }
        WrapRow(spacing: 2, lineSpacing: 0) {
            ForEach(shown, id: \.self) { tag in
                FilterChip(title: tag, count: counts[tag] ?? 0, selected: filter.tags.contains(tag), unit: ("article", "articles")) { library.filters[place, default: .init()].toggle(tag) }
            }
        }
        .padding(.horizontal, 14)
    }
}
