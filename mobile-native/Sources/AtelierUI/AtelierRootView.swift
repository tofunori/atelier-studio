import QuickLook
import SwiftUI
import UniformTypeIdentifiers

public struct AtelierRootView: View {
    @State private var workspace: WorkspaceModel
    @State private var started = false
    @State private var importError: String?
    @State private var connecting = false
    /// A pairing link that would replace the saved Mac, awaiting confirmation.
    @State private var replacementPairing: String?
    /// A thread link received before the previous session was restored.
    @State private var pendingLink: AtelierLink?
    @AppStorage("atelier.appearance") private var appearance = "system"
    @AppStorage("atelier.contrast") private var contrast = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var sizeClass
    @FocusState private var composing: Bool

    public init() {
        let workspace = WorkspaceModel(resumeStore: ChatResumeStore.live())
        // The first frame is the home screen, never the chat of last week.
        workspace.path = WorkspacePath(tab: .home, routes: [])
        _workspace = State(initialValue: workspace)
    }

    public var body: some View {
        shell
        .tint(AtelierTheme.text)
        .contrast(contrast ? 1.18 : 1)
        .transaction { if reduceMotion { $0.animation = nil } }
        .preferredColorScheme(appearance == "dark" ? .dark : appearance == "light" ? .light : nil)
        .task { await start() }
        .task(id: started && workspace.paired) {
            if started && workspace.paired { MessagePages.shared.prepare() } else { MessagePages.shared.stop() }
        }
        .modifier(WorkspaceUpkeep(workspace: workspace))
        .onChange(of: scenePhase) { _, phase in phase == .active ? cameBack() : left() }
        .onOpenURL { url in
            // An unrecognised link keeps reporting why it cannot pair.
            guard let link = AtelierLink(url) else { Task { await connect(url.absoluteString) }; return }
            // Restoring the previous session selects its own thread: open the
            // linked one only after that, so the link wins.
            if case .thread = link, !started { pendingLink = link } else { handle(link) }
        }
        .alert("Remplacer l’association avec le Mac ?",
               isPresented: Binding(get: { replacementPairing != nil }, set: { if !$0 { replacementPairing = nil } }),
               presenting: replacementPairing) { link in
            Button("Remplacer", role: .destructive) {
                replacementPairing = nil
                Task { await connect(link) }
            }
            Button("Annuler", role: .cancel) { replacementPairing = nil }
        } message: { link in
            Text(AtelierLink.replacementMessage(link))
        }
        .alert("Impossible pour l’instant", isPresented: Binding(get: { problem != nil }, set: { if !$0 { importError = nil; workspace.home.failure = nil } })) {
            Button("OK") { importError = nil; workspace.home.failure = nil }
        } message: { Text(problem ?? "") }
        .fileImporter(isPresented: $workspace.importRequested, allowedContentTypes: [.pdf, .image, .plainText, UTType(filenameExtension: "tex") ?? .text]) { result in
            defer { workspace.importToChat = false }
            do { try workspace.importDocument(at: result.get()) } catch { importError = error.localizedDescription }
        }
        .sheet(isPresented: $workspace.newChatRequested) { NewChatView(workspace: workspace) }
        .sheet(isPresented: $workspace.chatPickerRequested) { ConversationPicker(workspace: workspace) }
        .sheet(item: $workspace.offered) { OfferedFileSheet(workspace: workspace, file: $0) }
        .quickLookPreview($workspace.glanced)
        .sheet(item: $workspace.settingsRequested) { SettingsSheet(workspace: workspace, page: $0) }
        .overlay {
            if connecting {
                HStack(spacing: 12) { WorkRing(); Text("Connexion au Mac…") }
                    .padding(.horizontal, 20).frame(height: 52).atelierGlass(in: Capsule())
            }
        }
    }
    private var problem: String? { importError ?? workspace.home.failure }

    @ViewBuilder private var shell: some View {
        if sizeClass == .regular {
            #if targetEnvironment(simulator)
            PadShell(workspace: workspace, composing: $composing).modifier(ExampleLandscape())
            #else
            PadShell(workspace: workspace, composing: $composing)
            #endif
        } else { PhoneShell(workspace: workspace, composing: $composing) }
    }

    // MARK: Opening, leaving, coming back

    private static let leftKey = "atelier.leftAt"
    /// Back within a quarter of an hour, the app returns to the same screen.
    private static let shortAbsence: TimeInterval = 15 * 60

    private func start() async {
        guard !started else { return }
        let arguments = ProcessInfo.processInfo.arguments
        let example = arguments.contains("--chat-render-fixture") || arguments.contains("--example")
        if !example {
            // The list one opens on comes first: the last chat and the last
            // document take longer to read, and nothing shows them yet.
            workspace.home.restore(into: workspace)
            await workspace.chat.restore(workspace: workspace)
            let left = UserDefaults.standard.double(forKey: Self.leftKey)
            let brief = Date.now.timeIntervalSince1970 - left < Self.shortAbsence
            let place = UserDefaults.standard.string(forKey: "atelier.lastPlace")
            let reading = await workspace.restoreDocument()
            if !(brief && reading) { workspace.path = WorkspacePath(tab: .home, routes: []) }
            if brief && place == "chat" && workspace.chat.selected != nil { workspace.surface = .chat }
        }
        started = true
        if let link = pendingLink { pendingLink = nil; handle(link) }
        #if targetEnvironment(simulator)
        if let index = arguments.firstIndex(of: "--pair-link"), arguments.indices.contains(index + 1) {
            await connect(arguments[index + 1])
        }
        #endif
        if example { ChatPreviewFixture.install(in: workspace) }
    }
    private func left() {
        if started {
            UserDefaults.standard.set(Date.now.timeIntervalSince1970, forKey: Self.leftKey)
            UserDefaults.standard.set(workspace.shows(.chat) ? "chat" : workspace.surface == .document ? "document" : "home", forKey: "atelier.lastPlace")
        }
        workspace.chat.sceneDidLeaveActive()
        Task { await workspace.chat.flushResume(); await workspace.flushDocumentResume() }
    }
    private func cameBack() {
        workspace.chat.sceneDidBecomeActive()
        Task { await workspace.home.refresh(workspace, everything: true) }
    }

    private func connect(_ link: String) async {
        connecting = true
        defer { connecting = false }
        do { try await workspace.pair(link) } catch { importError = error.localizedDescription }
    }
    private func handle(_ link: AtelierLink) {
        switch link {
        case .pair(let value):
            // A first pairing needs no confirmation; replacing a saved Mac does.
            if workspace.gallery.hasAddress || workspace.gallery.connected { replacementPairing = value }
            else { Task { await connect(value) } }
        case .thread(let id):
            Task { await workspace.openThread(id: id) }
        }
    }
}

/// What goes on whichever screen shows: the open chat stays connected, waiting
/// messages leave when an answer ends, and drafts are kept.
private struct WorkspaceUpkeep: ViewModifier {
    let workspace: WorkspaceModel
    func body(content: Content) -> some View {
        let chat = workspace.chat
        content
            .task(id: "\(chat.selected?.id ?? ""):\(chat.reconnectGeneration)") { await chat.observe(using: workspace.gallery) }
            .task(id: workspace.gallery.connectionRevision) {
                if chat.providers.isEmpty { await chat.loadCatalog(using: workspace.gallery) }
            }
            .onChange(of: chat.completedResponse) { _, _ in
                workspace.markChatRead()
                if chat.connection == .live && chat.error == nil {
                    Task { await chat.deliverPrepared(using: workspace.gallery, automatic: true, workspace: workspace) }
                }
            }
            // Back on the line: what waited for the Mac leaves on its own.
            .onChange(of: chat.connection) { _, connection in
                guard connection == .live, !chat.isPreview else { return }
                workspace.home.reach = .live; workspace.home.seenAt = .now
                Task {
                    // The transcript says first whether an answer is still running.
                    do { try await Task.sleep(for: .seconds(1)) } catch { return }
                    if chat.connection == .live && !chat.running { await chat.deliverPrepared(using: workspace.gallery, automatic: true, workspace: workspace) }
                }
            }
            .task(id: chat.connection == .reconnecting) {
                // A tunnel that wakes up takes a few seconds; past that, the Mac sleeps.
                guard chat.connection == .reconnecting, !chat.isPreview else { return }
                do { try await Task.sleep(for: .seconds(8)) } catch { return }
                await workspace.home.refresh(workspace)
            }
            .onChange(of: workspace.surface) { _, _ in workspace.scheduleDocumentResume(); workspace.markChatRead() }
            .onChange(of: workspace.gallery.selectedProject) { _, project in chat.galleryProjectID = project; chat.scheduleSave() }
            .onChange(of: chat.selected?.id) { _, _ in workspace.composerSelection = nil }
    }
}

#Preview("Atelier") { AtelierRootView() }
