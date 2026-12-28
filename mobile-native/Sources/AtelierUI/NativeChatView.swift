import SwiftUI

/// A chat: the messages, and what floats over their end.
struct NativeChatView: View {
    @Bindable var workspace: WorkspaceModel
    var composing: FocusState<Bool>.Binding
    @AppStorage("atelier.follow") private var followPreference = true
    @State private var followsResponse = true
    @State private var nearBottom = true
    @State private var returnRequest = UUID()
    @State private var jump: ChatJump?
    @State private var dockHeight: CGFloat = 80
    @State private var reading = ReadingPlace()
    @State private var showsPanel = false
    @State private var editing: PreparedChatMessage?
    @State private var pause: (threadID: String, wasPaused: Bool)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let chat = workspace.chat
        Group {
            if chat.selected == nil {
                EmptyNote(title: "Aucun chat ouvert", detail: "Choisis-en un dans la liste, ou commence.") {
                    Button("Nouveau chat") { workspace.newChatRequested = true }.buttonStyle(.atelierPrimary)
                }
                .frame(maxHeight: .infinity)
            } else {
                ZStack(alignment: .bottom) { messages; floor }
            }
        }
        .background(AtelierTheme.background)
        .navigationTitle(chat.title).navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let thread = chat.selected {
                ToolbarItem(placement: .principal) { ChatHeading(title: thread.title, place: place(of: thread), reading: reading, chat: chat) }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Ce chat", systemImage: "sidebar.right") { showsPanel = true }.accessibilityIdentifier("chat.panel")
                }
            }
        }
        .onChange(of: workspace.focusChatRequest) { _, _ in showsPanel = false; composing.wrappedValue = true }
        .onAppear { chat.reconcilePreparedAcknowledgements(workspace: workspace) }
        #if targetEnvironment(simulator)
        .task { if ExampleWorkspace.scene == "chat-panel" { showsPanel = true } }
        #endif
        .onChange(of: chat.rows.last { $0.kind == "user" }?.id) { _, _ in chat.reconcilePreparedAcknowledgements(workspace: workspace) }
        .sheet(isPresented: $showsPanel) {
            ThisChatSheet(workspace: workspace) { id in followsResponse = false; jump = ChatJump(rowID: id) }
        }
        .sheet(isPresented: $workspace.chatPickerRequested) { ConversationPicker(workspace: workspace) }
        .sheet(item: $editing, onDismiss: endEditing) { QueuedMessageEditor(workspace: workspace, item: $0) }
    }
    private func place(of thread: RemoteChatModel.Thread) -> String {
        workspace.project(named: thread.projectId) ?? workspace.assistant(thread.provider)
    }

    // MARK: Messages

    private var messages: some View {
        let chat = workspace.chat
        let concluding = ChatTimelineItem.finalTextIDs(in: chat.rows)
        let latest = chat.rows.last { ["text", "error"].contains($0.kind) }?.id
        let items = ChatTimelineItem.displayItems(chat.rows, running: chat.running)
        let states = items.map { chat.isTurnRunning($0.rows[0].turn) ? "1" : "0" }
        let revision = [concluding.sorted().joined(separator: ":"), latest ?? "", states.joined()].joined(separator: "|")
        return NativeChatList(items: items, renderRevision: revision, threadID: chat.selected?.id ?? "",
                              followsTail: followsResponse && followPreference, animateReturn: !reduceMotion, returnRequest: returnRequest,
                              bookmark: chat.selected.flatMap { chat.bookmarks[$0.id] },
                              row: { AnyView(row($0, concluding: concluding, latest: latest)) },
                              footer: AnyView(footer),
                              onUserScroll: { followsResponse = false },
                              onBottomChanged: { nearBottom = $0 },
                              onRest: { id, offset, height, rowOffset, bottom in
                                  if bottom { followsResponse = true }
                                  chat.rememberPosition(rowID: id, followsTail: followsResponse, offsetY: offset, contentHeight: height, rowOffsetY: rowOffset)
                              },
                              onTopRow: { id in reading.moved(to: id, in: chat.rows) },
                              jump: jump, bottomInset: dockHeight)
            .ignoresSafeArea(.container, edges: .bottom)
            .overlay(alignment: .top) { Fade(edge: .top).frame(height: 18) }
            .onChange(of: chat.selected?.id, initial: true) { _, _ in
                followsResponse = chat.selected.flatMap { chat.bookmarks[$0.id]?.followsTail } ?? true
                reading.question = nil; jump = nil
            }
            .onChange(of: chat.sending) { _, sending in if sending { returnToBottom() } }
            .onChange(of: chat.quote?.id) { _, quote in if quote != nil { composing.wrappedValue = true } }
    }
    @ViewBuilder private func row(_ item: ChatTimelineItem, concluding: Set<String>, latest: String?) -> some View {
        let chat = workspace.chat
        if let row = item.rows.first {
            let running = chat.isTurnRunning(row.turn)
            if let image = row.generatedImageEventID, let thread = chat.selected {
                ChatGeneratedImage(threadID: thread.id, eventID: image, gateway: workspace.gallery, hasProject: !(thread.projectId ?? "").isEmpty).id(item.id)
            } else if item.isActivity {
                ChatStepsView(rows: item.awaitingActivity ? [] : item.rows, active: item.awaitingActivity || running, workspace: workspace, id: item.id) {
                    followsResponse = false
                }.id(item.id)
            } else {
                let concludes = concluding.contains(row.id)
                ChatMessageRow(row: row, workspace: workspace,
                               place: ChatRowPlace(concludes: concludes || row.kind != "text", latest: row.id == latest, running: running,
                                                   files: concludes && !running ? ChangedFile.make(chat.rows.filter { $0.turn == row.turn }) : [])).id(item.id)
            }
        }
    }
    private var footer: some View {
        VStack(spacing: 0) {
            if !workspace.chat.running { WaitingBubbles(workspace: workspace, edit: edit) }
        }
    }

    // MARK: What floats

    private var floor: some View {
        VStack(spacing: 10) {
            if !nearBottom {
                RoundGlassButton("Revenir au bas de la réponse", symbol: "arrow.down", side: 40, action: returnToBottom)
                    .accessibilityIdentifier("chat.returnToBottom").transition(.opacity)
            }
            ChatDock(workspace: workspace, composing: composing, edit: edit)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { dockHeight = $0 }
                .background { Fade(edge: .bottom).padding(.top, -20).ignoresSafeArea(.container, edges: .bottom) }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.15), value: nearBottom)
    }
    private func returnToBottom() {
        followsResponse = true; returnRequest = UUID()
        workspace.chat.rememberPosition(rowID: nil, followsTail: true)
    }

    // MARK: Waiting messages

    private func edit(_ item: PreparedChatMessage) {
        guard let wasPaused = workspace.chat.beginPreparedEditing(item.id) else { return }
        pause = (item.threadID, wasPaused); editing = item
    }
    private func endEditing() {
        guard let held = pause else { return }
        pause = nil
        workspace.chat.endPreparedEditing(threadID: held.threadID, wasPaused: held.wasPaused)
        if workspace.chat.connection == .live {
            Task { await workspace.chat.deliverPrepared(using: workspace.gallery, automatic: true, workspace: workspace) }
        }
    }
}

/// The question whose answer is under the eyes, once its bubble has left the screen.
@MainActor @Observable final class ReadingPlace {
    var question: String?
    func moved(to id: String?, in rows: [RemoteChatModel.Row]) {
        let next = Self.question(above: id, in: rows)
        if question != next { question = next }
    }
    static func question(above id: String?, in rows: [RemoteChatModel.Row]) -> String? {
        guard let id else { return nil }
        // A group of steps is named after the message before it.
        let anchor = id.hasPrefix("activity:") ? id.split(separator: ":", omittingEmptySubsequences: false).dropFirst().dropLast().joined(separator: ":") : id
        guard let index = rows.firstIndex(where: { $0.id == anchor }) else { return nil }
        if anchor == id && rows[index].kind == "user" { return nil }
        guard let asked = rows[...index].last(where: { $0.kind == "user" }) else { return nil }
        let words = (AnnotationMessageParts(asked.text)?.note ?? asked.text).trimmingCharacters(in: .whitespacesAndNewlines)
        return words.isEmpty ? nil : words.components(separatedBy: "\n")[0]
    }
}

private struct ChatHeading: View {
    let title: String
    let place: String
    let reading: ReadingPlace
    let chat: RemoteChatModel
    private var line: String {
        chat.connection == .reconnecting && chat.showsConnectionStatus ? "Reconnexion au Mac…" : reading.question ?? place
    }
    var body: some View {
        VStack(spacing: 1) {
            Text(title).font(.callout.weight(.semibold)).foregroundStyle(AtelierTheme.text)
            Text(line).font(.caption).foregroundStyle(AtelierTheme.secondaryText)
        }
        .lineLimit(1).truncationMode(.tail)
        .frame(maxWidth: 230)
        .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
    }
}

/// Text never runs into what floats over it.
private struct Fade: View {
    let edge: VerticalEdge
    private var stops: [Gradient.Stop] {
        func stop(_ opacity: Double, _ location: CGFloat) -> Gradient.Stop { Gradient.Stop(color: AtelierTheme.background.opacity(opacity), location: location) }
        return edge == .top ? [stop(1, 0), stop(0, 1)] : [stop(0, 0), stop(0.94, 0.45), stop(1, 1)]
    }
    var body: some View {
        LinearGradient(stops: stops, startPoint: .top, endPoint: .bottom)
            .allowsHitTesting(false).accessibilityHidden(true)
    }
}

/// Over the end of the chat: what the assistant asks, what waits, what went
/// wrong, and the composer.
private struct ChatDock: View {
    let workspace: WorkspaceModel
    var composing: FocusState<Bool>.Binding
    let edit: (PreparedChatMessage) -> Void
    var body: some View {
        let chat = workspace.chat, asked = chat.pendingRequests.first
        VStack(spacing: 8) {
            if let error = chat.error {
                DockNotice(symbol: "exclamationmark.circle", text: error) { chat.error = nil }
            }
            if workspace.macSleeps {
                DockNotice(symbol: "icloud.slash", text: chat.waitingMessages.isEmpty ? "Le Mac est en veille. Tu peux écrire : ton message partira à son réveil." : "Le Mac est en veille. Ton message partira à son réveil.")
            } else if chat.connection == .associationRequired {
                DockNotice(symbol: "link", text: "Le Mac ne reconnaît plus cet iPhone.", action: ("Associer", { workspace.open(.settings(.pairing)) }))
            }
            if let asked, let thread = chat.selected {
                RequestView(request: asked, assistant: workspace.assistant(thread.provider),
                            busy: workspace.home.answering.contains(asked.requestId), failure: workspace.home.failures[asked.requestId]) { response in
                    Task { await workspace.home.respond(asked, in: thread, with: response, workspace: workspace) }
                }
                .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 16)
                .background(AtelierTheme.card, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                .shadow(color: AtelierTheme.shadow, radius: 14, y: 4)
                .id(asked.requestId)
            }
            if chat.running { WaitingPills(workspace: workspace, edit: edit) }
            // A question takes the place of the composer: the answer is written in it.
            if asked?.isApproval != false { NativeComposerView(workspace: workspace, composing: composing) }
        }
        .padding(.horizontal, 12).padding(.top, 10).padding(.bottom, 6)
        .frame(maxWidth: 760).frame(maxWidth: .infinity)
    }
}

/// One line of glass about the state of things.
struct DockNotice: View {
    let symbol: String
    let text: String
    var action: (title: String, run: () -> Void)? = nil
    var close: (() -> Void)? = nil
    init(symbol: String, text: String, action: (title: String, run: () -> Void)? = nil, close: (() -> Void)? = nil) {
        self.symbol = symbol; self.text = text; self.action = action; self.close = close
    }
    var body: some View {
        HStack(alignment: .center, spacing: 11) {
            Image(systemName: symbol).font(.system(size: 17)).foregroundStyle(AtelierTheme.secondaryText).frame(width: 20)
            Text(text).font(.callout).foregroundStyle(AtelierTheme.text).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let action { Button(action.title, action: action.run).buttonStyle(PillButtonStyle()) }
            if let close {
                Button(action: close) {
                    Image(systemName: "xmark").font(.system(size: 13, weight: .medium)).foregroundStyle(AtelierTheme.secondaryText)
                        .frame(width: 36, height: 36).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityLabel("Fermer l’avis")
            }
        }
        .padding(.leading, 16).padding(.trailing, close == nil ? 16 : 6).padding(.vertical, action == nil && close == nil ? 12 : 6)
        .atelierGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .accessibilityElement(children: .contain)
    }
}

extension WorkspaceModel {
    /// The Mac does not answer: what is written waits here.
    var macSleeps: Bool { home.reach == .asleep && (chat.isPreview || chat.connection != .live) }
}

struct ConversationPicker: View {
    @Bindable var workspace: WorkspaceModel
    var embedded = false
    var navigateToChat = true
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var searching = false
    @State private var creating = false
    @State private var error: String?
    var body: some View {
        Group {
            if embedded { content } else { NavigationStack { content } }
        }
    }
    private var content: some View {
        let chat = workspace.chat
        return List {
                if creating || chat.loading { ProgressView() }
                if let error = error ?? chat.error { Text(error).foregroundStyle(.red) }
                ForEach(chat.conversationThreads.filter { query.isEmpty || $0.title.localizedStandardContains(query) }) { thread in
                    Button {
                        chat.select(thread, workspace: workspace, navigateToChat: navigateToChat); if !embedded { dismiss() }
                    } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(thread.title).foregroundStyle(.primary)
                            Text([thread.provider, thread.model ?? ""].filter { !$0.isEmpty }.joined(separator: " · "))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }.disabled(creating)
                }
            }
            .navigationTitle("Chats").navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, isPresented: $searching, prompt: "Rechercher un chat")
            .refreshable { await chat.loadCatalog(using: workspace.gallery) }
            .task { await chat.loadCatalog(using: workspace.gallery) }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { Button("Rechercher", systemImage: "magnifyingglass") { searching = true }.keyboardShortcut("f", modifiers: .command) }
                if !embedded { ToolbarItem(placement: .cancellationAction) { Button("Fermer") { dismiss() } } }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu("Nouveau chat", systemImage: "plus") {
                        ForEach(chat.creationProviders) { provider in
                            Button(provider.label) {
                                creating = true
                                Task {
                                    defer { creating = false }
                                    do { try await chat.create(provider: provider, workspace: workspace, navigateToChat: navigateToChat); if !embedded { dismiss() } }
                                    catch { self.error = error.localizedDescription }
                                }
                            }
                        }
                    }.disabled(creating || chat.creationProviders.isEmpty)
                }
            }
    }
}
