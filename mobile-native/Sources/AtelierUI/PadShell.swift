import SwiftUI

/// The iPad, as the window of the Mac: the column, the chat, and the work
/// beside it. Where the window is narrow, the column slides over the chat.
struct PadShell: View {
    @Bindable var workspace: WorkspaceModel
    var composing: FocusState<Bool>.Binding
    @AppStorage("atelier.column.folded") private var folded = false
    @AppStorage("atelier.chat.share") private var share = 0.5
    /// The share under the finger, kept once it lifts.
    @State private var dragged: Double?
    @State private var visited: Set<WorkspaceTab> = []
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        GeometryReader { space in
            if space.size.width < PadMeasures.smallest {
                PhoneShell(workspace: workspace, composing: composing).onAppear { workspace.leavePad() }
            } else if !workspace.paired {
                WelcomeView(workspace: workspace).onAppear { workspace.leavePad() }
            } else {
                window(PadMeasures(width: space.size.width, folded: folded, share: dragged ?? share))
                    .frame(width: space.size.width, height: space.size.height)
                    .onAppear { workspace.enterPad() }
            }
        }
        .background(AtelierTheme.background.ignoresSafeArea())
        .onDisappear { workspace.leavePad() }
    }

    private func window(_ measures: PadMeasures) -> some View {
        ZStack(alignment: .leading) {
            HStack(spacing: 0) {
                if measures.docks && !folded {
                    column.frame(width: PadMeasures.column).transition(.move(edge: .leading))
                }
                talk(docks: measures.docks).frame(width: measures.chat)
                divider(measures).zIndex(1)
                work
            }
            .accessibilityHidden(slides(measures))
            if slides(measures) {
                Color.black.opacity(0.28).ignoresSafeArea()
                    .onTapGesture { workspace.sidebarRequested = false }
                    .accessibilityLabel("Fermer la colonne").accessibilityAddTraits(.isButton)
                column.frame(width: PadMeasures.column + 28)
                    .shadow(color: AtelierTheme.shadow, radius: 24)
                    .transition(.move(edge: .leading))
            }
        }
        .coordinateSpace(.named("pad"))
        .animation(reduceMotion ? nil : .smooth(duration: 0.18), value: slides(measures))
        .animation(reduceMotion ? nil : .smooth(duration: 0.18), value: folded)
        .onChange(of: measures.docks) { _, docks in if docks { workspace.sidebarRequested = false } }
        .task(id: scenePhase) {
            // The column always shows what waits: it is read as long as the app is.
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await workspace.home.refresh(workspace)
                do { try await Task.sleep(for: .seconds(workspace.home.reach == .asleep ? 12 : 5)) } catch { return }
            }
        }
    }
    private func slides(_ measures: PadMeasures) -> Bool { !measures.docks && workspace.sidebarRequested }

    // MARK: The three parts

    private var column: some View { NavigationStack { WorkspaceSidebar(workspace: workspace) } }

    private func talk(docks: Bool) -> some View {
        NavigationStack {
            Group {
                if workspace.pad?.talk == .chat { NativeChatView(workspace: workspace, composing: composing) }
                else { HomeView(workspace: workspace).navigationTitle("À traiter").navigationBarTitleDisplayMode(.inline).toolbar(removing: .title) }
            }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Chats et projets", systemImage: "sidebar.left") {
                        if docks { folded.toggle() } else { workspace.sidebarRequested = true }
                    }
                    .keyboardShortcut("s", modifiers: [.command, .control])
                }
            }
        }
    }

    private var work: some View {
        VStack(spacing: 0) {
            // One open file says its name by itself.
            if workspace.openFiles.count > 1 { OpenFilesBar(workspace: workspace) }
            NavigationStack(path: routes) {
                ZStack {
                    ForEach([WorkspaceTab.files, .articles], id: \.self) { tab in
                        if visited.contains(tab) || workspace.pad?.work.tab == tab {
                            Group { if tab == .files { GalleryView(workspace: workspace) } else { ArticlesView(workspace: workspace) } }
                                .opacity(workspace.pad?.work.tab == tab ? 1 : 0)
                                .allowsHitTesting(workspace.pad?.work.tab == tab)
                                .accessibilityHidden(workspace.pad?.work.tab != tab)
                        }
                    }
                }
                .background(AtelierTheme.background)
                .toolbar(.hidden, for: .navigationBar)
                .navigationTitle(workspace.pad?.work.tab.title ?? "")
                .navigationDestination(for: WorkspaceRoute.self) { RouteScreen(workspace: workspace, route: $0, composing: composing) }
            }
        }
        .onChange(of: workspace.pad?.work.tab, initial: true) { _, tab in if let tab { visited.insert(tab) } }
    }
    private var routes: Binding<[WorkspaceRoute]> {
        Binding { workspace.pad?.work.routes ?? [] } set: { routes in
            guard let work = workspace.pad?.work, work.routes != routes else { return }
            workspace.path = WorkspacePath(tab: work.tab, routes: routes)
        }
    }

    // MARK: The line between the chat and the work

    private func divider(_ measures: PadMeasures) -> some View {
        Rectangle().fill(AtelierTheme.separator).frame(width: 1).ignoresSafeArea()
            .overlay {
                Capsule().fill(dragged == nil ? AtelierTheme.controlStrong : AtelierTheme.tertiaryText).frame(width: 4, height: 36)
                    .frame(width: 28, height: 88).contentShape(Rectangle())
                    .gesture(DragGesture(minimumDistance: 2, coordinateSpace: .named("pad"))
                        .onChanged { dragged = measures.share(at: $0.location.x) }
                        .onEnded { _ in if let dragged { share = dragged }; dragged = nil })
                    .onTapGesture(count: 2) { share = 0.5 }
                    .accessibilityElement().accessibilityLabel("Largeur du chat")
                    .accessibilityValue("\(Int((share * 100).rounded())) %")
                    .accessibilityAdjustableAction { direction in
                        let step = direction == .increment ? 0.05 : -0.05
                        share = min(max(share + step, 0.3), 0.7)
                    }
            }
    }
}

/// The open files, side by side. Long press to close one.
private struct OpenFilesBar: View {
    let workspace: WorkspaceModel
    var body: some View {
        let shown = workspace.shows(.document) ? workspace.documentID : nil
        ScrollViewReader { reader in
            ScrollView(.horizontal) {
                HStack(spacing: 4) {
                    ForEach(workspace.openFiles) { file in tab(file, selected: file.id == shown).id(file.id) }
                    Button { workspace.select(.files) } label: {
                        Image(systemName: "plus").font(.system(size: 16)).foregroundStyle(AtelierTheme.text2).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityLabel("Ouvrir un autre fichier")
                }
                .padding(.horizontal, 12)
            }
            .scrollIndicators(.hidden)
            .onChange(of: shown) { _, id in if let id { withAnimation { reader.scrollTo(id) } } }
        }
        .frame(height: 48).background(AtelierTheme.background)
    }
    private func tab(_ file: OpenFile, selected: Bool) -> some View {
        Button { workspace.showFile(file) } label: {
            HStack(spacing: 8) {
                if workspace.opening == file.id { WorkRing(side: 15) }
                else { Image(systemName: file.article == nil ? file.item.symbol : "books.vertical").font(.system(size: 15)).foregroundStyle(AtelierTheme.text2) }
                Text(file.name).lineLimit(1).truncationMode(.middle).frame(maxWidth: 190)
            }
            .font(.subheadline.weight(selected ? .medium : .regular))
            .foregroundStyle(selected ? AtelierTheme.text : AtelierTheme.text2)
            .padding(.horizontal, 14).frame(height: 36)
            .background { if selected { Capsule().fill(AtelierTheme.fill) } }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
        .contextMenu {
            Button("Fermer", systemImage: "xmark") { workspace.closeFile(file) }
            Button("Fermer les autres", systemImage: "xmark.square") {
                for other in workspace.openFiles where other.id != file.id { workspace.closeFile(other) }
            }
        }
        .accessibilityAction(named: "Fermer") { workspace.closeFile(file) }
    }
}
