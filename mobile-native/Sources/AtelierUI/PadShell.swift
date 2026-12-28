import SwiftUI

/// The iPad: the chat on one side, the work on the other.
struct PadShell: View {
    @Bindable var workspace: WorkspaceModel
    var composing: FocusState<Bool>.Binding
    let showSettings: () -> Void
    @State private var visited: Set<WorkspaceModel.Surface> = []
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .leading) {
            HStack(spacing: 0) {
                NavigationStack {
                    NativeChatView(workspace: workspace, composing: composing)
                        .toolbar { ToolbarItem(placement: .topBarLeading) { sidebarButton } }
                }.frame(minWidth: 300, idealWidth: 360, maxWidth: 420)
                Divider()
                ZStack {
                    surface(.gallery, visible: [.gallery, .chat, .home].contains(workspace.surface)) {
                        NativeGalleryView(workspace: workspace).navigationTitle("Fichiers")
                    }
                    surface(.articles, visible: workspace.surface == .articles) { NativeLibraryView(workspace: workspace).navigationTitle("Articles") }
                    surface(.calculations, visible: workspace.surface == .calculations) { NativeCalculationsView(workspace: workspace).navigationTitle("Calculs") }
                    surface(.document, visible: workspace.surface == .document) {
                        NativeDocumentView(workspace: workspace).navigationTitle(workspace.currentName)
                    }
                }
                .safeAreaInset(edge: .bottom, spacing: 0) { switcher }
            }
            .allowsHitTesting(!workspace.sidebarRequested).accessibilityHidden(workspace.sidebarRequested)
            if workspace.sidebarRequested {
                Color.black.opacity(0.28).ignoresSafeArea()
                    .onTapGesture { workspace.sidebarRequested = false }.accessibilityHidden(true)
                WorkspaceSidebar(workspace: workspace, openSettings: showSettings)
                    .frame(width: 340).padding(.leading, 8).padding(.vertical, 4)
                    .transition(.move(edge: .leading))
            }
        }
        .background(AtelierTheme.background.ignoresSafeArea())
        .animation(reduceMotion ? nil : .smooth(duration: 0.18), value: workspace.sidebarRequested)
        .onChange(of: workspace.surface, initial: true) { _, surface in visited.insert(surface) }
    }
    @ViewBuilder private func surface<Content: View>(_ target: WorkspaceModel.Surface, visible: Bool, @ViewBuilder content: () -> Content) -> some View {
        if visible || visited.contains(target) {
            NavigationStack { content().navigationBarTitleDisplayMode(.inline) }
                .opacity(visible ? 1 : 0).allowsHitTesting(visible).accessibilityHidden(!visible)
        }
    }
    private var sidebarButton: some View {
        Button("Chats et projets", systemImage: "sidebar.left") { workspace.sidebarRequested = true }
            .keyboardShortcut("s", modifiers: [.command, .shift])
    }
    private var switcher: some View {
        HStack(spacing: 0) {
            button(.document, "Document", "doc.text").disabled(!workspace.hasWorkingFile)
            button(.gallery, "Fichiers", "folder"); button(.articles, "Articles", "books.vertical"); button(.calculations, "Calculs", "function")
        }
        .padding(4).atelierGlass(in: Capsule(), interactive: true).frame(maxWidth: 420).padding(.bottom, 4)
    }
    private func button(_ target: WorkspaceModel.Surface, _ title: String, _ symbol: String) -> some View {
        let selected = workspace.selectedWorkSurface == target
        return Button { workspace.switchWorkSurface(target) } label: {
            VStack(spacing: 3) { Image(systemName: symbol).font(.system(size: 18)); Text(title).font(.system(size: 11, weight: .medium)) }
                .foregroundStyle(selected ? AtelierTheme.text : AtelierTheme.text2)
                .frame(maxWidth: .infinity, minHeight: 50)
                .background { if selected { Capsule().fill(AtelierTheme.fill) } }.contentShape(Capsule())
        }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
    }
}
