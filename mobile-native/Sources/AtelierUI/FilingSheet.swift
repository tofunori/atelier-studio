import SwiftUI

/// The collections an article is in. A touch puts it in one, or takes it out;
/// Zotero follows on the Mac.
struct FilingSheet: View {
    let workspace: WorkspaceModel
    let article: LibraryArticle
    @State private var unfolded: Set<LibraryPlace> = []
    @State private var query = ""
    @State private var creating = false
    @State private var problem: String?
    @Environment(\.dismiss) private var dismiss
    private var library: LibraryModel { workspace.library }

    var body: some View {
        if creating { NewCollectionSheet(workspace: workspace, article: article, back: { creating = false }) } else { page }
    }
    private var page: some View {
        let current = library.article(article.key) ?? article, tree = library.tree
        let folders = tree.folders(for: current), inside = Set((current.collections ?? []).map(LibraryPlace.collection))
        let words = SearchModel.words(query)
        return SheetFrame("Classer", subtitle: article.short.isEmpty ? article.title : article.short) {
            VStack(alignment: .leading, spacing: 0) {
                if let problem { NoticeLine(text: problem) }
                if words.isEmpty {
                    recent(tree, folders, inside)
                    CardGroup("Collections", rule: 76) {
                        CollectionLines(folders: folders, unfolded: $unfolded, chosen: inside) { file(in: $0, inside) } end: { end($0, inside) }
                        TreeLine(name: "Nouvelle collection…", choose: { creating = true }) { TreeSymbol("folder.badge.plus") } end: { EmptyView() }
                            .accessibilityIdentifier("filing.new")
                    }
                } else { found(LibraryTree.named(words, in: folders), tree, inside) }
            }
        } trailing: {
            RoundGlassButton("Terminé", symbol: "checkmark") { dismiss() }.accessibilityIdentifier("filing.done")
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { GlassSearchField(prompt: "Chercher une collection", text: $query) }
        .presentationDetents([.large])
        .accessibilityIdentifier("filing.sheet")
        .onAppear {
            // The ways to where it is already are open.
            for place in inside { unfolded.formUnion(tree.above(place)) }
        }
    }
    @ViewBuilder private func recent(_ tree: LibraryTree, _ folders: [LibraryTree.Folder], _ inside: Set<LibraryPlace>) -> some View {
        let known = library.recent.compactMap { tree.folder(.collection($0)) }.filter { ($0.collection?.library ?? 0) == (folders.first?.collection?.library ?? 0) }
        if !known.isEmpty {
            CardTitle("Récentes").padding(.horizontal, 12).padding(.top, 8).padding(.bottom, 2)
            WrapRow(spacing: 2, lineSpacing: 0) {
                ForEach(known.prefix(5)) { folder in
                    FilterChip(title: folder.name, selected: inside.contains(folder.place)) { file(in: folder, inside) }
                }
            }
            .padding(.horizontal, 14)
        }
    }
    @ViewBuilder private func found(_ folders: [LibraryTree.Folder], _ tree: LibraryTree, _ inside: Set<LibraryPlace>) -> some View {
        if folders.isEmpty { EmptyNote(title: "Aucune collection à ce nom").padding(.top, 24) } else {
            CardGroup(rule: 76) {
                ForEach(folders) { folder in
                    TreeLine(name: folder.name, detail: tree.parent(of: folder.place)?.name, selected: inside.contains(folder.place), choose: { file(in: folder, inside) }) {
                        FolderMark(folder: folder)
                    } end: { end(folder, inside) }
                }
            }
        }
    }
    @ViewBuilder private func end(_ folder: LibraryTree.Folder, _ inside: Set<LibraryPlace>) -> some View {
        Text(folder.tally)
        TreeCheck(shown: inside.contains(folder.place))
    }
    private func file(in folder: LibraryTree.Folder, _ inside: Set<LibraryPlace>) {
        guard let collection = folder.collection else { return }
        problem = nil; AtelierTheme.confirmation()
        Task {
            do { try await library.file(article, in: collection, on: !inside.contains(folder.place), using: workspace.chat.isPreview ? nil : workspace.gallery) }
            catch { if (error as? URLError)?.code != .cancelled { problem = error.localizedDescription } }
        }
    }
}

/// A new collection: its name, the one that holds it, and the article it starts
/// with, since Zotero is only asked to file an article.
struct NewCollectionSheet: View {
    let workspace: WorkspaceModel
    /// Already known when one comes from an article.
    var article: LibraryArticle? = nil
    var back: (() -> Void)? = nil
    @State private var name = ""
    @State private var parent: LibraryPlace?
    @State private var first: LibraryArticle?
    @State private var unfolded: Set<LibraryPlace> = []
    @State private var picking = false
    @State private var query = ""
    @State private var busy = false
    @State private var problem: String?
    @FocusState private var naming: Bool
    @Environment(\.dismiss) private var dismiss
    private var library: LibraryModel { workspace.library }
    private var start: LibraryArticle? { article ?? first }
    private var title: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        if picking { picker } else { form }
    }
    private var form: some View {
        SheetFrame("Nouvelle collection", subtitle: article.map { $0.short.isEmpty ? $0.title : $0.short }, back: back) {
            VStack(alignment: .leading, spacing: 0) {
                if let problem { NoticeLine(text: problem) }
                CardGroup {
                    TextField("Nom", text: $name).focused($naming).submitLabel(.done).onSubmit { naming = false }
                        .padding(.horizontal, 14).frame(minHeight: 48).accessibilityIdentifier("collection.name")
                }
                if article == nil {
                    CardGroup(note: "Zotero crée une collection avec un premier article.", rule: 52) {
                        Button { picking = true } label: {
                            if let first { CardRow(title: first.title, detail: first.short, symbol: "doc.text", leads: true) }
                            else { CardRow(title: "Choisir un article", symbol: "doc.text", leads: true) }
                        }
                        .buttonStyle(.plain).accessibilityIdentifier("collection.article")
                    }
                }
                CardGroup("Dans", rule: 76) {
                    TreeLine(name: "Au premier niveau", selected: parent == nil, choose: { parent = nil }) { TreeSymbol("books.vertical") } end: { TreeCheck(shown: parent == nil) }
                    CollectionLines(folders: folders, unfolded: $unfolded, chosen: Set([parent].compactMap { $0 })) { parent = $0.place } end: { TreeCheck(shown: $0.place == parent) }
                }
            }
        } trailing: {
            if busy { WorkRing().frame(width: 44, height: 44) }
            else { RoundGlassButton("Créer", symbol: "checkmark", action: create).disabled(title.isEmpty || start == nil).accessibilityIdentifier("collection.create") }
        }
        .presentationDetents([.large])
        .onAppear { if name.isEmpty { naming = true } }
    }
    private var folders: [LibraryTree.Folder] { start.map { library.tree.folders(for: $0) } ?? library.tree.collections }
    private var picker: some View {
        SheetFrame("Premier article", back: { picking = false }) {
            LazyVStack(spacing: 0) {
                SheetSearchField(prompt: "Titre, auteur, année", text: $query)
                let groups = Set(library.libraries.filter(\.group).map(\.id))
                ForEach(library.articles.filter { !groups.contains($0.library ?? 0) && $0.matches(query) }.prefix(60)) { article in
                    Button { first = article; picking = false } label: { ArticleRow(article: article) }.buttonStyle(.atelierRow)
                }
            }
        } trailing: { EmptyView() }
        .presentationDetents([.large])
    }
    private func create() {
        guard let start, !title.isEmpty, !busy else { return }
        let holder = parent.flatMap { library.tree.folder($0)?.collection }
        busy = true; problem = nil; naming = false
        Task {
            defer { busy = false }
            do {
                try await library.create(title, in: holder, with: start, using: workspace.chat.isPreview ? nil : workspace.gallery)
                AtelierTheme.confirmation()
                if let back { back() } else { dismiss() }
            } catch { if (error as? URLError)?.code != .cancelled { problem = error.localizedDescription } }
        }
    }
}
