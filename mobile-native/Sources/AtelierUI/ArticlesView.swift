import SwiftUI

/// The « Articles » tab: the Zotero library of the Mac, and every passage marked in it.
struct ArticlesView: View {
    @Bindable var workspace: WorkspaceModel
    @State private var noted = false
    @State private var opened: LibraryArticle?
    @State private var failure: String?
    @Environment(\.scenePhase) private var scenePhase

    private var library: LibraryModel { workspace.library }
    private var showing: LibraryModel.Shelf { library.shelf }
    private var active: Bool { workspace.shows(.articles) && scenePhase == .active && !workspace.chat.isPreview }
    private var reading: String { "\(active)|\(showing)|\(workspace.gallery.connectionRevision)" }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ScreenTitle("Bibliothèque") {
                    Button { workspace.open(.articles) } label: {
                        Image(systemName: "magnifyingglass").font(.system(size: 19)).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .foregroundStyle(AtelierTheme.text).accessibilityLabel("Chercher dans les articles")
                }
                SegmentBar(items: [(.library, "Bibliothèque"), (.marks, "Surlignés")], selection: $workspace.library.shelf)
                    .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 4)
                if workspace.home.reach == .asleep { MacAsleepNotice(workspace: workspace) }
                else if let problem = showing == .library ? library.error : failure {
                    NoticeLine(text: problem, action: ("Réessayer", { Task { await load() } }))
                }
                switch showing { case .library: shelf; case .marks: marks }
            }
            .padding(.bottom, 24)
        }
        .background(AtelierTheme.background)
        .refreshable { await load() }
        .task(id: reading) { if active { await load() } }
        .sheet(item: $opened) { ArticleSheet(workspace: workspace, article: $0) }
        .onAppear {
            #if targetEnvironment(simulator)
            if ExampleWorkspace.scene == "articles-marks" { library.shelf = .marks }
            if ExampleWorkspace.scene == "article" { opened = library.articles.first }
            #endif
        }
    }
    private func load() async {
        guard !workspace.chat.isPreview else { return }
        if showing == .library || library.articles.isEmpty { await library.refresh(using: workspace.gallery) }
        guard showing == .marks else { return }
        do { failure = nil; try await library.refreshMarks(using: workspace.gallery) }
        catch { if !Task.isCancelled, (error as? URLError)?.code != .cancelled { failure = error.localizedDescription } }
    }

    // MARK: The library

    @ViewBuilder private var shelf: some View {
        if library.articles.isEmpty {
            if library.busy { WorkRing().frame(maxWidth: .infinity).padding(.top, 60) }
            else if library.error == nil && workspace.home.reach != .asleep { EmptyNote(title: "Aucun article", detail: "Ta bibliothèque Zotero du Mac s’affiche ici.").padding(.top, 24) }
        } else {
            let started = workspace.articlesInReading
            if !started.isEmpty {
                SectionTitle("En lecture")
                ForEach(started, id: \.startedID) { article in
                    Button { Task { await workspace.openArticle(article) } } label: {
                        ArticleRow(article: article, end: workspace.place(in: article)?.words ?? article.year)
                    }
                    .buttonStyle(.atelierRow).contextMenu { ArticleActions(workspace: workspace, article: article) { opened = article } }
                }
            }
            let listed = library.listed
            SectionHeading(title: { collections }, trailing: { Text("\(listed.count)") })
            ForEach(listed) { article in
                Button { opened = article } label: { ArticleRow(article: article) }
                    .buttonStyle(.atelierRow).contextMenu { ArticleActions(workspace: workspace, article: article) }
            }
        }
    }
    /// The heading of the list says what it holds, and lets one narrow it.
    @ViewBuilder private var collections: some View {
        let known = Set(library.articles.flatMap { $0.collections ?? [] })
        let offered = library.collections.filter { known.contains($0.id) }
        let name = library.collections.first { $0.id == library.selectedCollection }?.name ?? "Tous les articles"
        if offered.isEmpty { Text(name) } else {
            Menu {
                Picker("Collection", selection: Bindable(library).selectedCollection) {
                    Text("Tous les articles").tag(0)
                    ForEach(offered) { Text($0.name).tag($0.id) }
                }
            } label: {
                HStack(spacing: 6) { Text(name).lineLimit(1); Image(systemName: "chevron.down").font(.caption2.weight(.medium)) }
                    .frame(minHeight: 32).contentShape(Rectangle())
            }
            .accessibilityLabel("Collection").accessibilityValue(name)
        }
    }

    // MARK: The marked passages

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

extension LibraryArticle {
    /// The same article is also in the whole list below: two rows of one lazy
    /// stack with the same name leave one of them blank.
    var startedID: String { "started:" + key }
}

extension WorkspaceModel {
    /// Where one is in an article: here, or on the Mac when it was never opened here.
    func place(in article: LibraryArticle) -> LibraryArticle.Place? {
        let id = LibraryModel.documentID(article.key)
        if documentID == id, let pdfDocument { return .init(page: pdfPage + 1, pages: pdfDocument.pageCount) }
        if let saved = savedDocuments[id], let reader = saved.reader { return .init(page: saved.page + 1, pages: reader.pageCount) }
        return article.at
    }
    /// The three one is in the middle of: the one open here, then the latest of the Mac.
    var articlesInReading: [LibraryArticle] {
        let recent = Date.now.timeIntervalSince1970 - 60 * 86_400
        let elsewhere = library.articles.filter { ($0.at?.when ?? 0) > recent && $0.hasPdf }.sorted { ($0.at?.when ?? 0) > ($1.at?.when ?? 0) }
        let here = lastDocuments[.articles]?.article.map { library.article($0.key) ?? $0 }
        var seen = Set<String>()
        return Array(([here].compactMap { $0 } + elsewhere).filter { seen.insert($0.key).inserted && place(in: $0)?.ended != true }.prefix(3))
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
    var details: (() -> Void)?
    var body: some View {
        if article.hasPdf {
            Button("Lire", systemImage: "book") { Task { await workspace.openArticle(article) } }
            Button("Joindre à un chat", systemImage: "plus.bubble") { workspace.offered = article.attachment }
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
    let article: LibraryArticle
    var headings: [PDFHeading] = []
    var go: (PDFHeading) -> Void = { _ in }
    /// The notes of the PDF one reads; elsewhere the sheet shows what the Mac knows of them.
    var notes: (() -> Void)?
    @State private var page = Page.main
    @State private var opening = false
    @State private var copied = false
    @State private var problem: String?
    @Environment(\.dismiss) private var dismiss
    private enum Page { case main, marks, outline }

    private var library: LibraryModel { workspace.library }
    private var isOpen: Bool { workspace.shows(.document) && workspace.currentArticle?.key == article.key }
    private var marks: [LibraryMark] { library.marked.first { $0.key == article.key }?.annotations ?? [] }
    /// Notes the former app kept beside the article, whose passage is nowhere else.
    private var kept: [LibraryNote] {
        let known = Set(marks.compactMap { SharedPDFMark.phoneMark(in: $0.id) })
        return library.notes.filter { $0.articleKey == article.key && !known.contains($0.id) && !workspace.pdfAnnotations.holds($0.id) }
    }
    private var count: Int { (isOpen ? workspace.pdfEntries.count : max(article.annots ?? 0, marks.count)) + kept.count }

    var body: some View {
        SheetFrame(page == .main ? "Fiche" : page == .marks ? "Surlignés et notes" : "Plan", back: page == .main ? nil : { page = .main }) {
            switch page {
            case .main: main
            case .marks: passages
            case .outline: outline
            }
        } trailing: {
            if page == .marks, !marks.isEmpty { RoundGlassButton("Tout citer dans un chat", symbol: "plus.bubble") { dismiss(); workspace.citeMarks(marks, of: article) } }
        }
        .presentationDetents([.large])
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
            if article.hasPdf {
                HStack(spacing: 8) {
                    if !isOpen {
                        Button(action: read) { if opening { WorkRing() } else { Text("Lire") } }.buttonStyle(.atelierPrimaryWide).disabled(opening)
                            .accessibilityLabel("Lire").accessibilityIdentifier("article.read")
                    }
                    Button("Joindre à un chat") { dismiss(); workspace.offered = article.attachment }.buttonStyle(.atelierSecondaryWide)
                }
                .padding(.horizontal, AtelierTheme.margin).padding(.top, 16).padding(.bottom, 8)
            } else {
                Text("Zotero n’a pas le PDF de cet article.").font(.subheadline).foregroundStyle(AtelierTheme.text2)
                    .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 12)
            }
            if let problem { NoticeLine(text: problem) }
            if count > 0 {
                Button { if let notes, kept.isEmpty { notes() } else { page = .marks } } label: { line("Surlignés et notes", "highlighter", "\(count)") }.buttonStyle(.atelierRow)
            }
            if !headings.isEmpty { Button { page = .outline } label: { line("Plan", "list.bullet.indent", "") }.buttonStyle(.atelierRow) }
            let shelves = library.collections(of: article)
            if !shelves.isEmpty { line(shelves.count == 1 ? "Collection" : "Collections", "folder", shelves.joined(separator: ", ")) }
            Button(action: copy) { line("Copier la citation", copied ? "checkmark" : "quote.opening", copied ? "Copiée" : article.citation) }
                .buttonStyle(.atelierRow).accessibilityIdentifier("article.cite")
            if let abstract = article.abstract?.trimmingCharacters(in: .whitespacesAndNewlines), !abstract.isEmpty {
                SectionTitle("Résumé")
                Text(abstract).foregroundStyle(AtelierTheme.text2).lineSpacing(3).textSelection(.enabled).padding(.horizontal, AtelierTheme.margin)
            }
        }
    }
    private func line(_ title: String, _ symbol: String, _ value: String) -> some View {
        ListRow(title: title) { FileIcon(symbol) } trailing: { Text(value).lineLimit(1) }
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
        .navigationTitle("Articles").navigationBarTitleDisplayMode(.inline)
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
        let named = model.named(words, in: library), passages = model.passages(in: library), notes = model.notes(in: library)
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
            heading("Dans le texte", total: max(model.found?.textTotal ?? 0, passages.count), shown: passages.count)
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
