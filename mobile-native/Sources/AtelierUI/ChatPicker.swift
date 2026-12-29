import SwiftUI

/// Which chat something goes to: a new one, or one of the last ones.
struct ChatChoice: View {
    let workspace: WorkspaceModel
    var title = "Choisir un chat"
    let startNew: @MainActor () async throws -> Void
    let choose: (RemoteChatModel.Thread) -> Void
    @State private var query = ""
    @State private var creating = false
    @State private var problem: String?
    private var shown: [RemoteChatModel.Thread] {
        workspace.chat.conversationThreads.filter { query.isEmpty || $0.title.localizedStandardContains(query) || (workspace.project(named: $0.projectId) ?? "").localizedStandardContains(query) }
    }
    var body: some View {
        let chat = workspace.chat, shown = shown
        SheetFrame(title) {
            LazyVStack(alignment: .leading, spacing: 0) {
                SheetSearchField(prompt: "Chercher un chat", text: $query)
                if let problem = problem ?? (shown.isEmpty ? chat.error : nil) { NoticeLine(text: problem) }
                if query.isEmpty {
                    Button(action: create) {
                        ListRow(title: "Nouveau chat") {
                            Image(systemName: "square.and.pencil").font(.system(size: 18)).foregroundStyle(AtelierTheme.text2).frame(width: 30, height: 30)
                        } trailing: { if creating { WorkRing() } }
                    }
                    .buttonStyle(.atelierRow).disabled(creating).accessibilityIdentifier("chatPicker.new")
                }
                ForEach(shown) { thread in
                    Button { choose(thread) } label: {
                        ListRow(title: thread.title, detail: workspace.project(named: thread.projectId) ?? workspace.assistant(thread.provider)) {
                            ProjectTile(letters: workspace.symbol(for: thread.projectId))
                        } trailing: { EmptyView() }
                    }
                    .buttonStyle(.atelierRow).disabled(creating)
                }
                if shown.isEmpty {
                    if chat.loading { WorkRing().frame(maxWidth: .infinity).padding(.top, 40) }
                    else if !query.isEmpty { EmptyNote(title: "Aucun chat de ce nom").padding(.top, 24) }
                }
            }
        }
        .presentationDetents([.large])
        .task { if !chat.isPreview { await chat.loadCatalog(using: workspace.gallery) } }
    }
    private func create() {
        creating = true; problem = nil
        Task {
            defer { creating = false }
            do { try await startNew() } catch { problem = error.localizedDescription }
        }
    }
}

/// Asks for the chat when none is open.
struct ConversationPicker: View {
    let workspace: WorkspaceModel
    var navigateToChat = true
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        ChatChoice(workspace: workspace) {
            guard let provider = workspace.newChatPlan.provider else { throw GalleryModel.GalleryError.message("Le Mac ne répond pas.") }
            try await workspace.chat.create(provider: provider, workspace: workspace, navigateToChat: navigateToChat)
            dismiss()
        } choose: { thread in
            workspace.chat.select(thread, workspace: workspace, navigateToChat: navigateToChat); dismiss()
        }
    }
}

/// A file on its way to a chat. Where it goes is always said, never guessed.
struct OfferedFileSheet: View {
    let workspace: WorkspaceModel
    let file: GalleryArtifact
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        ChatChoice(workspace: workspace, title: "Joindre à un chat") {
            dismiss()
            workspace.startNewChat(text: "", files: [file], project: file.projectID)
        } choose: { thread in
            dismiss()
            workspace.chat.select(thread, workspace: workspace); workspace.chat.attach(file)
            workspace.focusChatRequest = UUID()
        }
    }
}
