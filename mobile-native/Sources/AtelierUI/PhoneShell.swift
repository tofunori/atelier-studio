import SwiftUI

/// The iPhone: three places under a glass bar, and what opens over them.
struct PhoneShell: View {
    @Bindable var workspace: WorkspaceModel
    var composing: FocusState<Bool>.Binding
    @State private var visited: Set<WorkspaceTab> = [.home]

    var body: some View {
        if workspace.paired { stack } else { WelcomeView(workspace: workspace) }
    }
    private var stack: some View {
        NavigationStack(path: $workspace.path.routes) {
            places
                .toolbar(.hidden, for: .navigationBar)
                .navigationDestination(for: WorkspaceRoute.self) { RouteScreen(workspace: workspace, route: $0, composing: composing) }
        }
        .onChange(of: workspace.path.tab, initial: true) { _, tab in visited.insert(tab) }
    }

    /// The tabs stay mounted once seen: each keeps its place.
    private var places: some View {
        ZStack {
            ForEach(WorkspaceTab.allCases, id: \.self) { tab in
                if visited.contains(tab) || workspace.path.tab == tab {
                    place(tab)
                        .opacity(workspace.path.tab == tab ? 1 : 0)
                        .allowsHitTesting(workspace.path.tab == tab)
                        .accessibilityHidden(workspace.path.tab != tab)
                }
            }
        }
        .background(AtelierTheme.background)
        .safeAreaInset(edge: .bottom, spacing: 0) { bar }
        .navigationTitle(workspace.path.tab.title)
        .navigationBarTitleDisplayMode(.large)
    }
    @ViewBuilder private func place(_ tab: WorkspaceTab) -> some View {
        switch tab {
        case .home:
            HomeView(workspace: workspace)
                .task(id: workspace.path.routes.isEmpty && workspace.path.tab == .home) {
                    // Read while the screen shows, and only then.
                    while !Task.isCancelled && workspace.path.routes.isEmpty && workspace.path.tab == .home {
                        await workspace.home.refresh(workspace)
                        do { try await Task.sleep(for: .seconds(workspace.home.reach == .asleep ? 12 : 5)) } catch { return }
                    }
                }
        case .files: FilesView(workspace: workspace)
        case .articles: ArticlesView(workspace: workspace)
        }
    }

    private var bar: some View {
        GlassEffectContainer(spacing: 12) {
            HStack(spacing: 12) {
                HStack(spacing: 0) {
                    ForEach(WorkspaceTab.allCases, id: \.self) { tab in
                        let selected = workspace.path.tab == tab
                        Button { workspace.select(tab) } label: {
                            VStack(spacing: 3) {
                                Image(systemName: tab.symbol).font(.system(size: 19)).frame(height: 24)
                                Text(tab.title).font(.system(size: 11, weight: .medium))
                            }
                            .foregroundStyle(selected ? AtelierTheme.text : AtelierTheme.text2)
                            .frame(maxWidth: 86, minHeight: 54)
                            .background { if selected { Capsule().fill(AtelierTheme.fill) } }
                            .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .overlay(alignment: .topTrailing) {
                            if tab == .home, !selected, waiting > 0 { SignalDot(kind: .waiting).padding(.top, 9).padding(.trailing, 22) }
                        }
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityIdentifier("tab-" + tab.rawValue)
                    }
                }
                .padding(4)
                .atelierGlass(in: Capsule(), interactive: true)
                Spacer(minLength: 0)
                RoundGlassButton("Nouveau chat", symbol: "square.and.pencil", side: 62) { workspace.newChatRequested = true }
                    .accessibilityIdentifier("newChat")
            }
        }
        .padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 2)
    }
    private var waiting: Int { workspace.feed().waiting.count }
}

/// The app before it knows a Mac.
struct WelcomeView: View {
    let workspace: WorkspaceModel
    var body: some View {
        ScrollView {
            PairingView(workspace: workspace, welcomes: true).padding(.top, 60)
                .frame(maxWidth: 560).frame(maxWidth: .infinity)
        }
        .background(AtelierTheme.background)
    }
}

/// The screen of a route, over a tab of the iPhone or beside the chat of the iPad.
struct RouteScreen: View {
    let workspace: WorkspaceModel
    let route: WorkspaceRoute
    var composing: FocusState<Bool>.Binding
    var body: some View {
        switch route {
        case .chat: NativeChatView(workspace: workspace, composing: composing)
        case .document:
            DocumentScreen(workspace: workspace)
        case .compare: FigureCompareView(workspace: workspace, figure: workspace.figure)
        case .calculations:
            CalculationsView(workspace: workspace)
        case .calculation(let id): CalculationView(workspace: workspace, id: id)
        case .settings(let page): SettingsPageView(workspace: workspace, page: page) { workspace.open(.settings($0)) }
        case .figures(let folder): FigureGalleryView(workspace: workspace, folder: folder)
        case .documents: DocumentsView(workspace: workspace).navigationBarTitleDisplayMode(.inline)
        case .folder(let folder): FolderView(workspace: workspace, folder: folder).navigationBarTitleDisplayMode(.inline)
        case .search: SearchView(workspace: workspace)
        case .articles: ArticleSearchView(workspace: workspace)
        }
    }
}

/// What a file opens on: a figure, a Word document, a text and a PDF each have their page.
struct DocumentScreen: View {
    let workspace: WorkspaceModel
    var body: some View {
        if let image = workspace.image, workspace.showsFigure { FigureView(workspace: workspace, latest: image) }
        else if let word = workspace.word { WordView(workspace: workspace, word: word).id(workspace.documentID) }
        else if workspace.sourceAvailable { TextDocumentView(workspace: workspace).id(workspace.documentID) }
        else { PDFReaderView(workspace: workspace).id(workspace.documentID) }
    }
}
