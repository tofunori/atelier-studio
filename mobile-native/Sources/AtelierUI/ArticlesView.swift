import SwiftUI

/// The « Bibliothèque » tab: the Zotero library of the Mac by the way it is
/// kept, its views, its collections and its groups.
struct ArticlesView: View {
    @Bindable var workspace: WorkspaceModel
    @State private var unfolded: Set<LibraryPlace> = []
    @State private var opened: LibraryArticle?
    @State private var creating = false
    @State private var wide = false
    @Environment(\.scenePhase) private var scenePhase

    private var library: LibraryModel { workspace.library }
    private var active: Bool { workspace.shows(.articles) && scenePhase == .active && !workspace.chat.isPreview }
    private var reading: String { "\(active)|\(workspace.gallery.connectionRevision)" }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ScreenTitle("Bibliothèque") {
                    Button { workspace.open(.articleSearch(.all)) } label: { Image(systemName: "magnifyingglass").modifier(HeadIcon()) }
                        .accessibilityLabel("Chercher un article")
                }
                LibraryNotice(workspace: workspace)
                if library.articles.isEmpty { nothing } else { places }
            }
            .padding(.bottom, 24)
        }
        .background(AtelierTheme.background)
        .refreshable { await load() }
        .task(id: reading) { if active { await load() } }
        .sheet(item: $opened) { ArticleSheet(workspace: workspace, article: $0) }
        .sheet(isPresented: $creating) { NewCollectionSheet(workspace: workspace) }
        .onGeometryChange(for: Bool.self) { $0.size.width > 640 } action: { wide = $0 }
        .onAppear { play(ExampleWorkspace.scene) }
    }
    private func load() async { if !workspace.chat.isPreview { await library.refresh(using: workspace.gallery) } }

    @ViewBuilder private var nothing: some View {
        if library.busy || library.opening { WorkRing().frame(maxWidth: .infinity).padding(.top, 60) }
        else if library.error == nil && workspace.home.reach != .asleep { EmptyNote(title: "Aucun article", detail: "Ta bibliothèque Zotero du Mac s’affiche ici.").padding(.top, 24) }
    }
    @ViewBuilder private var places: some View {
        let tree = library.tree, started = workspace.articlesInReading
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: wide ? 4 : 2), spacing: 10) {
            ForEach(LibraryPlace.views, id: \.self) { place in
                Button { workspace.open(.shelf(place)) } label: { PlaceTile(title: workspace.name(of: place), symbol: place.symbol, count: count(place, started: started.count)) }
                    .buttonStyle(CardPress())
            }
        }
        .padding(.horizontal, 12).padding(.top, 4)
        CardGroup(rule: 52, top: 10) {
            if let article = started.first { resume(article) }
            Button { workspace.open(.marks) } label: {
                CardRow(title: "Tous tes surlignés", symbol: "highlighter", value: LibraryTree.number(library.articles.reduce(0) { $0 + ($1.annots ?? 0) }), leads: true)
            }
            .buttonStyle(.plain)
        }
        if !tree.collections.isEmpty || library.keeps {
            HStack {
                CardTitle("Collections")
                if library.keeps {
                    Button { creating = true } label: { Image(systemName: "plus").font(.system(size: 17)).foregroundStyle(AtelierTheme.text2).frame(width: 44, height: 44).contentShape(Rectangle()) }
                        .buttonStyle(.plain).accessibilityLabel("Nouvelle collection").accessibilityIdentifier("library.newCollection")
                }
            }
            .frame(minHeight: 44).padding(.leading, 12).padding(.trailing, 10).padding(.top, 10)
            if !tree.collections.isEmpty { CardGroup(rule: 76, top: 0) { lines(tree.collections) } }
        }
        if !tree.groups.isEmpty { CardGroup("Groupes", rule: 76, top: 20) { lines(tree.groups) } }
    }
    private func lines(_ folders: [LibraryTree.Folder]) -> some View {
        CollectionLines(folders: folders, unfolded: $unfolded) { workspace.open(.shelf($0.place)) } end: { Text($0.tally) }
    }
    /// An older Atelier on the Mac says nothing of the stars.
    private func count(_ place: LibraryPlace, started: Int) -> Int? {
        switch place {
        case .all: library.articles.count
        case .reading: started
        case .annotated: library.articles.reduce(0) { $0 + (($1.annots ?? 0) > 0 ? 1 : 0) }
        default: library.keeps ? library.articles.reduce(0) { $0 + ($1.fav == true ? 1 : 0) } : nil
        }
    }
    /// The article one is in the middle of, a touch away.
    private func resume(_ article: LibraryArticle) -> some View {
        let place = workspace.place(in: article)
        let detail = [article.short, place?.words ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")
        return Button { Task { await workspace.openArticle(article) } } label: {
            CardRow(title: article.title, detail: detail, progress: place?.fraction ?? 0, leads: true)
        }
        .buttonStyle(.plain).accessibilityHint("Reprendre la lecture").accessibilityIdentifier("library.resume")
        .contextMenu { ArticleActions(workspace: workspace, article: article, details: { opened = article }) }
    }
    /// The state a capture shows, in the simulator.
    private func play(_ scene: String) {
        #if targetEnvironment(simulator)
        if scene == "articles" { unfolded = [.collection(1)] }
        #endif
    }
}

/// What keeps the library from being up to date, if anything does.
private struct LibraryNotice: View {
    let workspace: WorkspaceModel
    var body: some View {
        if workspace.home.reach == .asleep { MacAsleepNotice(workspace: workspace).padding(.bottom, 8) }
        else if let problem = workspace.library.error {
            NoticeLine(text: problem, action: ("Réessayer", { Task { await workspace.library.refresh(using: workspace.gallery) } }))
        }
    }
}

/// One of the four views of the library, and how many it holds.
private struct PlaceTile: View {
    let title: String
    let symbol: String
    let count: Int?
    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .center) {
                Image(systemName: symbol).font(.system(size: 19)).foregroundStyle(AtelierTheme.text2).frame(height: 28)
                Spacer(minLength: 8)
                if let count { Text(LibraryTree.number(count)).font(.title2.weight(.semibold)).kerning(-0.4).monospacedDigit().foregroundStyle(AtelierTheme.text) }
            }
            Text(title).font(.callout).foregroundStyle(AtelierTheme.text2)
        }
        .lineLimit(1).padding(.horizontal, 15).padding(.vertical, 12)
        .atelierRaised(cornerRadius: AtelierTheme.panelRadius, shadow: 8)
        .contentShape(RoundedRectangle(cornerRadius: AtelierTheme.panelRadius, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}
struct CardPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.7 : 1).animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// Collections on a card, each under the one that holds it.
struct CollectionLines<End: View>: View {
    let folders: [LibraryTree.Folder]
    @Binding var unfolded: Set<LibraryPlace>
    var chosen: Set<LibraryPlace> = []
    let choose: (LibraryTree.Folder) -> Void
    @ViewBuilder let end: (LibraryTree.Folder) -> End
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private struct Row: Identifiable { let folder: LibraryTree.Folder; let level: Int; var id: LibraryPlace { folder.place } }

    var body: some View {
        ForEach(rows(folders, level: 0)) { row in
            let folder = row.folder
            TreeLine(name: folder.name, level: row.level, open: folder.children.isEmpty ? nil : unfolded.contains(folder.place), selected: chosen.contains(folder.place)) {
                withAnimation(reduceMotion ? nil : .smooth(duration: 0.15)) { unfolded.formSymmetricDifference([folder.place]) }
            } choose: { choose(folder) } mark: { FolderMark(folder: folder) } end: { end(folder) }
        }
    }
    private func rows(_ folders: [LibraryTree.Folder], level: Int) -> [Row] {
        folders.flatMap { folder in [Row(folder: folder, level: level)] + (unfolded.contains(folder.place) ? rows(folder.children, level: level + 1) : []) }
    }
}
/// A folder, or how far one is in a reading plan.
struct FolderMark: View {
    let folder: LibraryTree.Folder
    var body: some View {
        if folder.planned { ProgressRing(fraction: folder.count == 0 ? 0 : Double(folder.read) / Double(folder.count), side: 19) }
        else { TreeSymbol(folder.place.symbol) }
    }
}

// MARK: The marked passages

/// Every passage marked in the articles, on the Mac, in Zotero or here.
struct LibraryMarksView: View {
    let workspace: WorkspaceModel
    @State private var noted = false
    @State private var failure: String?
    @Environment(\.scenePhase) private var scenePhase
    private var library: LibraryModel { workspace.library }
    private var active: Bool { scenePhase == .active && !workspace.chat.isPreview }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if workspace.home.reach == .asleep { MacAsleepNotice(workspace: workspace) }
                else if let failure { NoticeLine(text: failure, action: ("Réessayer", { Task { await load() } })) }
                marks
            }
            .padding(.bottom, 24)
        }
        .background(AtelierTheme.background)
        .navigationTitle("Surlignés").navigationBarTitleDisplayMode(.inline)
        .navigationSubtitle(library.markedTotal > 0 ? AtelierText.count(library.markedTotal, "passage", "passages") : "")
        .refreshable { await load() }
        .task(id: "\(active)|\(workspace.gallery.connectionRevision)") { if active { await load() } }
    }
    private func load() async {
        guard !workspace.chat.isPreview else { return }
        do { failure = nil; try await library.refreshMarks(using: workspace.gallery) }
        catch { if !Task.isCancelled, (error as? URLError)?.code != .cancelled { failure = error.localizedDescription } }
    }

    @ViewBuilder private var marks: some View {
        let groups = library.marked.compactMap { group -> (article: LibraryArticle, marks: [LibraryMark])? in
            guard let article = library.article(group.key) else { return nil }
            let shown = noted ? group.annotations.filter { $0.note?.isEmpty == false } : group.annotations
            return shown.isEmpty ? nil : (article, shown)
        }
        if library.marked.isEmpty {
            if failure == nil && workspace.home.reach != .asleep {
                EmptyNote(title: "Rien de surligné", detail: "Ce que tu marques dans un article, ici, sur le Mac ou dans Zotero, se retrouve ici.").padding(.top, 24)
            }
        } else {
            ChipRow(items: [(false, "Tout"), (true, "Avec une note")], selection: $noted).padding(.top, 6)
            if groups.isEmpty { EmptyNote(title: "Aucune note").padding(.top, 24) }
            ForEach(groups, id: \.article.key) { group in
                SectionHeading(title: { Text(group.article.title).lineLimit(1) }, trailing: {
                    Button { workspace.citeMarks(group.marks, of: group.article) } label: {
                        Image(systemName: "plus.bubble").font(.system(size: 17)).foregroundStyle(AtelierTheme.text2).frame(width: 44, height: 32).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).padding(.trailing, -10).accessibilityLabel("Tout citer dans un chat")
                })
                ForEach(group.marks) { mark in ArticleMarkRow(workspace: workspace, article: group.article, mark: mark) }
            }
            let kept = library.marked.reduce(0) { $0 + $1.annotations.count }
            if library.markedTotal > kept {
                Text("Les \(kept) plus récents sur \(library.markedTotal). Les autres sont dans leur article.")
                    .font(.footnote).foregroundStyle(AtelierTheme.secondaryText).padding(.horizontal, AtelierTheme.margin).padding(.top, 20)
            }
        }
    }
}

extension WorkspaceModel {
    /// Where one is in an article: here, or on the Mac when it was never opened here.
    func place(in article: LibraryArticle) -> LibraryArticle.Place? {
        let id = LibraryModel.documentID(article.key)
        if documentID == id, let pdfDocument { return .init(page: pdfPage + 1, pages: pdfDocument.pageCount) }
        if let saved = savedDocuments[id], let reader = saved.reader { return .init(page: saved.page + 1, pages: reader.pageCount) }
        return article.at
    }
    /// What one is in the middle of: the one open here, then those of the Mac,
    /// the last one opened first. After a month, or once read, it is no more.
    var articlesInReading: [LibraryArticle] {
        let recent = Date.now.timeIntervalSince1970 - 30 * 86_400
        let elsewhere = library.articles.filter { ($0.at?.when ?? 0) > recent && $0.hasPdf }.sorted { ($0.at?.when ?? 0) > ($1.at?.when ?? 0) }
        let here = lastDocuments[.articles]?.article.map { library.article($0.key) ?? $0 }
        var seen = Set<String>()
        return ([here].compactMap { $0 } + elsewhere).filter { seen.insert($0.key).inserted && $0.read != true && place(in: $0)?.ended != true }
    }
    /// The articles of a place, in the order the library gives them.
    func articles(in place: LibraryPlace) -> [LibraryArticle] {
        switch place {
        case .all: return library.articles
        case .reading: return articlesInReading
        case .annotated: return library.articles.filter { ($0.annots ?? 0) > 0 }
        case .favorites: return library.articles.filter { $0.fav == true }
        case .collection, .group:
            guard let folder = library.tree.folder(place) else { return [] }
            return library.articles.filter { folder.keys.contains($0.key) }
        }
    }
    func name(of place: LibraryPlace) -> String {
        switch place {
        case .all: "Tous"
        case .reading: "En lecture"
        case .annotated: "Annotés"
        case .favorites: "Favoris"
        case .collection, .group: library.tree.folder(place)?.name ?? "Collection"
        }
    }
    /// The star, or « lu » : shown at once, and put back when the Mac refuses.
    func keep(_ article: LibraryArticle, favorite: Bool? = nil, read: Bool? = nil) {
        AtelierTheme.confirmation()
        Task {
            do { try await library.mark(article, favorite: favorite, read: read, using: chat.isPreview ? nil : gallery) }
            catch { if (error as? URLError)?.code != .cancelled { home.failure = error.localizedDescription } }
        }
    }
}

/// A section heading whose title can be touched.
struct SectionHeading<Title: View, Trailing: View>: View {
    @ViewBuilder var title: Title
    @ViewBuilder var trailing: Trailing
    var body: some View {
        HStack(spacing: 12) {
            title.accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            trailing.monospacedDigit()
        }
        .font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
        .padding(.horizontal, AtelierTheme.margin).padding(.top, 14).frame(minHeight: 46)
    }
}

/// What a long press on an article proposes, the same everywhere.
struct ArticleActions: View {
    let workspace: WorkspaceModel
    let article: LibraryArticle
    var file: (() -> Void)? = nil
    var details: (() -> Void)? = nil
    var body: some View {
        if article.hasPdf {
            Button("Lire", systemImage: "book") { Task { await workspace.openArticle(article) } }
            Button("Joindre à un chat", systemImage: "plus.bubble") { workspace.offered = article.attachment }
        }
        if workspace.library.keeps {
            Section {
                Button(article.fav == true ? "Retirer des favoris" : "Garder en favori", systemImage: article.fav == true ? "star.slash" : "star") { workspace.keep(article, favorite: article.fav != true) }
                if let file { Button("Classer", systemImage: "folder", action: file) }
                Button(article.read == true ? "Marquer comme non lu" : "Marquer comme lu", systemImage: article.read == true ? "circle" : "checkmark.circle") { workspace.keep(article, read: article.read != true) }
            }
        }
        if let details { Button("Fiche de l’article", systemImage: "info.circle", action: details) }
        Button("Copier la citation", systemImage: "quote.opening") { UIPasteboard.general.string = article.citation }
    }
}

/// One marked passage: a touch shows it on its page.
struct ArticleMarkRow: View {
    let workspace: WorkspaceModel
    let article: LibraryArticle
    let mark: LibraryMark
    /// Leaves the sheet the row is in.
    var leave: () -> Void = {}
    var body: some View {
        Button { leave(); Task { await workspace.openArticle(article, page: mark.page) } } label: {
            MarkRow(quote: mark.text ?? "", note: mark.note ?? "", ink: mark.ink, place: "p. \(mark.page)")
                .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 8)
        }
        .buttonStyle(.atelierRow)
        .contextMenu { Button("Citer dans un chat", systemImage: "plus.bubble") { leave(); workspace.citeMarks([mark], of: article) } }
    }
}

// MARK: The sheet of an article

struct ArticleSheet: View {
    let workspace: WorkspaceModel
    /// As it was when the sheet opened: `current` follows it.
    let article: LibraryArticle
    var headings: [PDFHeading] = []
    var go: (PDFHeading) -> Void = { _ in }
    /// The notes of the PDF one reads; elsewhere the sheet shows what the Mac knows of them.
    var notes: (() -> Void)?
    @State private var page = Page.main
    @State private var opening = false
    @State private var filing = false
    @State private var copied = false
    @State private var problem: String?
    @Environment(\.dismiss) private var dismiss
    private enum Page { case main, marks, outline }

    private var library: LibraryModel { workspace.library }
    private var current: LibraryArticle { library.article(article.key) ?? article }
    private var isOpen: Bool { workspace.shows(.document) && workspace.currentArticle?.key == article.key }
    private var marks: [LibraryMark] { library.marked.first { $0.key == article.key }?.annotations ?? [] }
    /// Notes the former app kept beside the article, whose passage is nowhere else.
    private var kept: [LibraryNote] {
        let known = Set(marks.compactMap { SharedPDFMark.phoneMark(in: $0.id) })
        return library.notes.filter { $0.articleKey == article.key && !known.contains($0.id) && !workspace.pdfAnnotations.holds($0.id) }
    }
    private var count: Int { (isOpen ? workspace.pdfEntries.count : max(current.annots ?? 0, marks.count)) + kept.count }

    var body: some View {
        SheetFrame(page == .main ? "Fiche" : page == .marks ? "Surlignés et notes" : "Plan", back: page == .main ? nil : { page = .main }) {
            switch page {
            case .main: main
            case .marks: passages
            case .outline: outline
            }
        } trailing: {
            if page == .main, library.keeps {
                RoundGlassButton(current.fav == true ? "Retirer des favoris" : "Garder en favori", symbol: current.fav == true ? "star.fill" : "star") { change(favorite: current.fav != true) }
                    .accessibilityIdentifier("article.favorite")
            }
            if page == .marks, !marks.isEmpty { RoundGlassButton("Tout citer dans un chat", symbol: "plus.bubble") { dismiss(); workspace.citeMarks(marks, of: article) } }
        }
        .presentationDetents([.large])
        .sheet(isPresented: $filing) { FilingSheet(workspace: workspace, article: article) }
        .accessibilityIdentifier("article.sheet")
    }
    private var main: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                Text(article.title).font(.title3.weight(.semibold)).foregroundStyle(AtelierTheme.text).textSelection(.enabled)
                Text([article.creators, [article.publication, article.year].filter { !$0.isEmpty }.joined(separator: ", ")].filter { !$0.isEmpty }.joined(separator: "\n"))
                    .font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
            }
            .padding(.horizontal, AtelierTheme.margin).padding(.top, 4)
            Group { if current.hasPdf { reading } else { missing } }.padding(.horizontal, AtelierTheme.margin).padding(.top, 16)
            if let problem { NoticeLine(text: problem) }
            CardGroup(rule: 52) { lines }
            if let abstract = article.abstract?.trimmingCharacters(in: .whitespacesAndNewlines), !abstract.isEmpty {
                SectionTitle("Résumé")
                Text(abstract).foregroundStyle(AtelierTheme.text2).lineSpacing(3).textSelection(.enabled).padding(.horizontal, AtelierTheme.margin)
            }
        }
    }
    private var reading: some View {
        HStack(spacing: 8) {
            if !isOpen {
                let started = workspace.place(in: current).flatMap { $0.page > 1 && !$0.ended ? $0.page : nil }
                let words = started.map { "Reprendre, page \($0)" } ?? "Lire"
                Button(action: read) { if opening { WorkRing() } else { Text(words) } }.buttonStyle(.atelierPrimaryWide).disabled(opening)
                    .accessibilityLabel(words).accessibilityIdentifier("article.read")
            }
            Button("Joindre à un chat") { dismiss(); workspace.offered = article.attachment }.buttonStyle(.atelierSecondaryWide)
        }
    }
    /// Without its PDF: why, and what Zotero can do about it.
    private var missing: some View {
        let seeking = library.seeking.contains(article.key)
        let why = seeking ? "Zotero cherche. Tu peux fermer cette fiche."
            : current.missing != nil ? "Zotero connaît ce PDF, mais le fichier n’est pas sur ton Mac."
            : current.sought == true ? "Zotero a cherché ce PDF sans le trouver." : "Zotero n’a pas le PDF de cet article."
        return VStack(alignment: .leading, spacing: 12) {
            Text(why).font(.subheadline).foregroundStyle(AtelierTheme.text2)
            if library.keeps {
                Button(action: seek) { if seeking { WorkRing() } else { Text(current.sought == true ? "Chercher encore" : "Chercher le PDF") } }
                    .buttonStyle(.atelierPrimaryWide).disabled(seeking).accessibilityLabel("Chercher le PDF").accessibilityIdentifier("article.seek")
            }
        }
    }
    @ViewBuilder private var lines: some View {
        let shelves = library.collections(of: current).joined(separator: ", ")
        if library.keeps {
            Button { filing = true } label: { CardRow(title: "Collections", detail: shelves.isEmpty ? "Aucune" : shelves, symbol: "folder", leads: true) }
                .buttonStyle(.plain).accessibilityIdentifier("article.file")
        } else if !shelves.isEmpty { CardRow(title: "Collections", detail: shelves, symbol: "folder") }
        if count > 0 {
            Button { if let notes, kept.isEmpty { notes() } else { page = .marks } } label: { CardRow(title: "Surlignés et notes", symbol: "highlighter", value: "\(count)", leads: true) }.buttonStyle(.plain)
        }
        if !headings.isEmpty { Button { page = .outline } label: { CardRow(title: "Plan", symbol: "list.bullet.indent", leads: true) }.buttonStyle(.plain) }
        if library.keeps {
            Button { change(read: current.read != true) } label: {
                CardRow(title: current.read == true ? "Marquer comme non lu" : "Marquer comme lu", symbol: current.read == true ? "checkmark.circle.fill" : "checkmark.circle")
            }
            .buttonStyle(.plain).accessibilityIdentifier("article.readMark")
        }
        Button(action: copy) { CardRow(title: copied ? "Citation copiée" : "Copier la citation", symbol: copied ? "checkmark" : "quote.opening") }
            .buttonStyle(.plain).accessibilityIdentifier("article.cite")
    }
    private var passages: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(marks) { ArticleMarkRow(workspace: workspace, article: article, mark: $0) { dismiss() } }
            if marks.isEmpty && kept.isEmpty { WorkRing().frame(maxWidth: .infinity).padding(.top, 40) }
            if !kept.isEmpty {
                if !marks.isEmpty { SectionTitle("Gardées sur l’\(AtelierText.device)") }
                ForEach(kept) { note in
                    MarkRow(quote: note.passage, note: note.text, ink: .initial, place: note.citation)
                        .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 8)
                }
            }
            if library.loadError != nil { NoticeLine(text: LibraryModel.StoreError.unavailable.localizedDescription) }
        }
        .task {
            guard marks.isEmpty, !workspace.chat.isPreview else { return }
            do { try await library.refreshMarks(using: workspace.gallery) } catch { problem = error.localizedDescription }
            if marks.isEmpty && kept.isEmpty { problem = problem ?? "Le Mac ne montre pas les surlignés de cet article."; page = .main }
        }
    }
    private var outline: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(headings) { heading in
                Button { dismiss(); go(heading) } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(heading.title).foregroundStyle(heading.level == 0 ? AtelierTheme.text : AtelierTheme.text2).lineLimit(2)
                            .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                        Text("\(heading.page + 1)").font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit()
                    }
                    .padding(.leading, AtelierTheme.margin + CGFloat(heading.level) * 16).padding(.trailing, AtelierTheme.margin).padding(.vertical, 10).frame(minHeight: 44)
                }
                .buttonStyle(.atelierRow)
            }
        }
    }
    private func read() {
        opening = true; problem = nil
        Task {
            defer { opening = false }
            do { try await workspace.read(article); dismiss() }
            catch { if (error as? URLError)?.code != .cancelled { problem = error.localizedDescription } }
        }
    }
    private func change(favorite: Bool? = nil, read: Bool? = nil) {
        problem = nil; AtelierTheme.confirmation()
        attempt { try await library.mark(current, favorite: favorite, read: read, using: workspace.chat.isPreview ? nil : workspace.gallery) }
    }
    private func seek() {
        problem = nil
        attempt { if !workspace.chat.isPreview { try await library.seek(current, using: workspace.gallery) } }
    }
    private func attempt(_ work: @escaping @MainActor () async throws -> Void) {
        Task { do { try await work() } catch { if !(error is CancellationError), (error as? URLError)?.code != .cancelled { problem = error.localizedDescription } } }
    }
    private func copy() {
        UIPasteboard.general.string = article.citation
        copied = true; AtelierTheme.confirmation()
        Task { try? await Task.sleep(for: .seconds(2)); copied = false }
    }
}

// MARK: Searching the library

/// Titles come from the phone while one types; texts and notes from the Mac a moment later.
@MainActor @Observable final class ArticleSearch {
    struct Passage: Identifiable { let article: LibraryArticle; let parts: [FoundPart]; let count: Int; let quote: String; var id: String { "text:" + article.key } }
    struct Note: Identifiable { let id: String; let article: LibraryArticle; let parts: [FoundPart]; let page: Int; let ink: AnnotationInk }
    private(set) var found: SearchModel.Library?
    private(set) var busy = false
    private(set) var problem: String?

    func search(_ query: String, workspace: WorkspaceModel) async {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        found = nil; problem = nil
        guard query.count >= 2, workspace.gallery.hasAddress, !workspace.chat.isPreview else { busy = false; return }
        busy = true
        do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
        do {
            let data = try await workspace.gallery.chatRequest(["zotero", "search"], timeout: 30, query: [URLQueryItem(name: "q", value: String(query.prefix(200)))])
            try Task.checkCancellation()
            found = try JSONDecoder().decode(SearchModel.Library.self, from: data)
        } catch { if !Task.isCancelled { problem = error.localizedDescription } }
        if !Task.isCancelled { busy = false }
    }
    func named(_ words: [String], in library: LibraryModel) -> [LibraryArticle] {
        library.articles.filter { SearchModel.names([$0.title, $0.creators, $0.year, $0.publication].joined(separator: " "), hold: words) }
    }
    func passages(in library: LibraryModel) -> [Passage] {
        (found?.text ?? []).compactMap { hit in
            library.article(hit.key).map { Passage(article: $0, parts: hit.parts ?? [], count: hit.count, quote: hit.quote ?? "") }
        }
    }
    func notes(in library: LibraryModel) -> [Note] {
        (found?.annotations ?? []).flatMap { hit -> [Note] in
            guard let article = library.article(hit.key) else { return [] }
            return hit.hits.enumerated().map { place, touch in
                Note(id: "\(hit.key)-\(place)", article: article, parts: touch.parts ?? [], page: touch.page ?? 1, ink: AnnotationInk(nearest: touch.color))
            }
        }
    }
    #if targetEnvironment(simulator)
    func show(_ example: SearchModel.Library?) { found = example }
    #endif
}

struct ArticleSearchView: View {
    let workspace: WorkspaceModel
    /// Where one looks: only the articles of this place are found.
    var place = LibraryPlace.all
    @State private var model = ArticleSearch()
    @State private var query = ""
    @State private var whole: Set<String> = []
    @State private var opened: LibraryArticle?
    @FocusState private var searching: Bool
    private static let few = 5

    var body: some View {
        let words = SearchModel.words(query)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) { if !words.isEmpty { results(words) } }.padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.immediately)
        .background(AtelierTheme.background)
        .safeAreaInset(edge: .bottom, spacing: 0) { FindBar(prompt: "Titre, auteur ou phrase", text: $query, focus: $searching) }
        .navigationTitle(place == .all ? "Bibliothèque" : workspace.name(of: place)).navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .topBarTrailing) { if model.busy { WorkRing().padding(.horizontal, 6) } } }
        .task(id: query) { whole = []; await model.search(query, workspace: workspace); example() }
        .sheet(item: $opened) { ArticleSheet(workspace: workspace, article: $0) }
        .onAppear {
            #if targetEnvironment(simulator)
            if ExampleWorkspace.scene == "articles-search" { query = "albedo"; return }
            #endif
            if query.isEmpty { searching = true }
        }
    }
    @ViewBuilder private func results(_ words: [String]) -> some View {
        let library = workspace.library
        let held = place == .all ? nil : Set(workspace.articles(in: place).map(\.key))
        let named = model.named(words, in: library).filter { held?.contains($0.key) ?? true }
        let passages = model.passages(in: library).filter { held?.contains($0.article.key) ?? true }
        let notes = model.notes(in: library).filter { held?.contains($0.article.key) ?? true }
        if workspace.home.reach == .asleep { NoticeLine(text: "Ton Mac ne répond pas : la recherche s’arrête aux titres et aux auteurs.") }
        else if let problem = model.problem { NoticeLine(text: problem) }
        if !named.isEmpty {
            heading("Titres et auteurs", total: named.count, shown: named.count)
            ForEach(cut(named, "Titres et auteurs")) { article in
                Button { opened = article } label: { ArticleRow(article: article) }
                    .buttonStyle(.atelierRow).contextMenu { ArticleActions(workspace: workspace, article: article) }
            }
        }
        if !passages.isEmpty {
            heading("Dans le texte", total: held == nil ? max(model.found?.textTotal ?? 0, passages.count) : passages.count, shown: passages.count)
            ForEach(cut(passages, "Dans le texte")) { hit in
                // One word is looked for as it is; several, where the Mac found them together.
                Button { Task { await workspace.openArticle(hit.article, finding: words.count == 1 || hit.quote.isEmpty ? query : hit.quote) } } label: {
                    found(hit.parts, "\(caption(hit.article)), \(hit.count) fois")
                }
                .buttonStyle(.atelierRow)
            }
        }
        if !notes.isEmpty {
            heading("Dans tes notes", total: notes.count, shown: notes.count)
            ForEach(cut(notes, "Dans tes notes")) { note in
                Button { Task { await workspace.openArticle(note.article, page: note.page) } } label: {
                    found(note.parts, "\(caption(note.article)), p. \(note.page)", ink: note.ink)
                }
                .buttonStyle(.atelierRow)
            }
        }
        if named.isEmpty && passages.isEmpty && notes.isEmpty && !model.busy { EmptyNote(title: "Rien à ce mot").padding(.top, 24) }
    }
    private func caption(_ article: LibraryArticle) -> String { article.short.isEmpty ? article.title : article.short }
    private func found(_ parts: [FoundPart], _ caption: String, ink: AnnotationInk? = nil) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(FoundPart.sentence(parts)).foregroundStyle(AtelierTheme.text).lineLimit(3)
            Text(caption).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit().lineLimit(1)
        }
        .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, ink == nil ? 0 : 14)
        .overlay(alignment: .leading) { if let ink { Capsule().fill(ink.color).frame(width: 3) } }
        .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 9)
        .accessibilityElement(children: .combine)
    }
    private func heading(_ title: String, total: Int, shown: Int) -> some View {
        SectionTitle(title) {
            if shown > Self.few && !whole.contains(title) {
                Button("Voir les \(shown)") { whole.insert(title) }.buttonStyle(.plain).frame(minHeight: 32).contentShape(Rectangle())
            } else { Text("\(total)") }
        }
    }
    private func cut<T>(_ items: [T], _ title: String) -> [T] { whole.contains(title) ? items : Array(items.prefix(Self.few)) }
    private func example() {
        #if targetEnvironment(simulator)
        if ExampleWorkspace.scene == "articles-search" { model.show(ExampleWorkspace.articleHits) }
        #endif
    }
}
