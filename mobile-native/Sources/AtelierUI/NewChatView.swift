import SwiftUI

/// A chat that does not exist yet: it is created with its first message.
struct NewChatDraft {
    var text = ""
    var files: [GalleryArtifact] = []
    /// `nil` until one is chosen: the chat then goes where the last one was.
    var project: String?
    var provider: String?
    var model: String?
    var effort = ""
    /// What the text asks about a figure, for the Mac to keep once it is sent.
    var remarks: FigureRemarks?
    var isEmpty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && files.isEmpty }
}

extension WorkspaceModel {
    /// Where the next chat goes and who answers it, with what has not been
    /// chosen filled from the last chat and from the settings.
    struct NewChatPlan {
        let project: String
        let provider: RemoteChatModel.Provider?
        let model: String
    }
    var newChatPlan: NewChatPlan {
        let defaults = UserDefaults.standard
        let start = defaults.string(forKey: StartModel.providerKey) ?? "", preferred = defaults.string(forKey: StartModel.modelKey) ?? ""
        let project = newChat.project ?? chat.creationProjectID
        let provider = StartModel.provider(in: chat.creationProviders, id: newChat.provider ?? start)
        let chosen = newChat.model ?? (provider?.id == start ? preferred : "")
        let model = provider?.models.contains(chosen) == true ? chosen : provider?.defaultModel ?? ""
        return NewChatPlan(project: gallery.projects.contains { $0.id == project } ? project : "", provider: provider, model: model)
    }
    /// Opens the sheet with a text already in it, over what was being written there.
    func startNewChat(text: String, files: [GalleryArtifact], project: String? = nil) {
        newChat.text = [text, newChat.text].filter { !$0.isEmpty }.joined(separator: "\n\n")
        for file in files where newChat.files.count < 6 && !newChat.files.contains(where: { $0.id == file.id }) { newChat.files.append(file) }
        newChat.project = project ?? chat.selected?.projectId ?? newChat.project
        newChatRequested = true
    }
    /// Creates the chat and shows it, its text in the composer until the Mac has it.
    func createNewChat() async throws -> String {
        let plan = newChatPlan
        guard let provider = plan.provider else { throw GalleryModel.GalleryError.message("Le Mac ne répond pas. Ton texte reste ici.") }
        let written = newChat
        rememberOpenDocument()
        chat.creationProjectID = plan.project
        try await chat.create(provider: provider, model: plan.model, workspace: self)
        draft = written.text; composerSelection = nil
        chat.attachments = Array((written.files + chat.attachments).prefix(6))
        if !plan.model.isEmpty { chat.model = plan.model }
        chat.effort = written.effort
        newChat = NewChatDraft()
        return written.text
    }
}

/// Writing first. Where the chat goes and who answers are already chosen,
/// and one touch away.
struct NewChatView: View {
    @Bindable var workspace: WorkspaceModel
    @State private var sheet: Panel?
    @State private var dictating = false
    @State private var creating = false
    @State private var problem: String?
    @FocusState private var writing: Bool
    @Environment(\.dismiss) private var dismiss
    private enum Panel: String, Identifiable { case attach, place; var id: String { rawValue } }

    var body: some View {
        let plan = workspace.newChatPlan
        SheetFrame("Nouveau chat") {
            VStack(alignment: .leading, spacing: 16) {
                TextField("Que veux-tu demander ?", text: $workspace.newChat.text, axis: .vertical)
                    .font(.title3).lineLimit(3...).focused($writing).disabled(creating)
                    .padding(.horizontal, AtelierTheme.margin).accessibilityIdentifier("newChat.text")
                if !workspace.newChat.files.isEmpty {
                    AttachmentStrip(files: workspace.newChat.files, gallery: workspace.gallery) { item in
                        workspace.newChat.files.removeAll { $0.id == item.id }
                    }
                    .contentMargins(.horizontal, AtelierTheme.margin, for: .scrollContent)
                }
            }
            .padding(.top, 10)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { dock(plan) }
        .presentationDetents([.large]).interactiveDismissDisabled(creating)
        .sheet(item: $sheet, onDismiss: { writing = true }) { panel in
            switch panel {
            case .attach: AttachSheet(workspace: workspace, room: 6 - workspace.newChat.files.count) { workspace.newChat.files.append($0) }
            case .place: NewChatPlace(workspace: workspace)
            }
        }
        .task {
            writing = !workspace.chat.isPreview
            #if targetEnvironment(simulator)
            if ExampleWorkspace.scene == "new-chat-place" { sheet = .place }
            #endif
            if !workspace.chat.isPreview { await workspace.chat.loadCatalog(using: workspace.gallery) }
        }
        .accessibilityIdentifier("newChat")
    }

    private func dock(_ plan: WorkspaceModel.NewChatPlan) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let problem { NoticeLine(text: problem) }
            if dictating {
                DictationBox(voice: .shared) { words in
                    dictating = false
                    if let words, !words.isEmpty { workspace.newChat.text += (workspace.newChat.isEmpty || workspace.newChat.text.hasSuffix(" ") ? "" : " ") + words }
                    writing = true
                }
                .padding(.horizontal, 12)
            } else {
                HStack(spacing: 8) {
                    chip(workspace.project(named: plan.project) ?? "Sans projet", "folder")
                    chip(plan.provider.map { workspace.chat.name(of: plan.model, by: $0) } ?? "Modèle du Mac", "sparkles")
                }
                .padding(.horizontal, 16)
                bar
            }
        }
        .padding(.top, 8).padding(.bottom, 8)
        .background(AtelierTheme.background)
    }
    private func chip(_ title: String, _ symbol: String) -> some View {
        Button { sheet = .place } label: {
            HStack(spacing: 7) {
                Image(systemName: symbol).font(.system(size: 14)).foregroundStyle(AtelierTheme.text2)
                Text(title).font(.subheadline).foregroundStyle(AtelierTheme.text).lineLimit(1)
            }
            .padding(.horizontal, 14).frame(minHeight: 36).background(AtelierTheme.control, in: Capsule())
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(creating).accessibilityHint("Change le projet ou l’assistant")
    }
    private var bar: some View {
        let full = workspace.newChat.files.count >= 6, ready = !workspace.newChat.isEmpty && !creating
        return HStack(spacing: 0) {
            Button { sheet = .attach } label: { icon("plus", 19) }.buttonStyle(.plain).disabled(full || creating).opacity(full ? 0.45 : 1).accessibilityLabel("Joindre")
            Spacer()
            Button { writing = false; dictating = true } label: { icon("mic", 18) }.buttonStyle(.plain).disabled(creating).accessibilityLabel("Dicter")
            Button(action: send) {
                ZStack {
                    Circle().fill(AtelierTheme.controlStrong).frame(width: 40, height: 40)
                    if creating { WorkRing() } else { Image(systemName: "arrow.up").font(.system(size: 17, weight: .medium)).foregroundStyle(AtelierTheme.text) }
                }
                .frame(width: 46, height: 46).contentShape(Rectangle())
            }
            .buttonStyle(.plain).keyboardShortcut(.return, modifiers: .command).disabled(!ready).opacity(ready || creating ? 1 : 0.45)
            .accessibilityLabel("Envoyer").accessibilityIdentifier("newChat.send")
        }
        .padding(.horizontal, 6).frame(height: 54)
        .atelierGlass(in: Capsule())
        .padding(.horizontal, 12)
    }
    private func icon(_ symbol: String, _ size: CGFloat) -> some View {
        Image(systemName: symbol).font(.system(size: size)).foregroundStyle(AtelierTheme.text).frame(width: 44, height: 44).contentShape(Rectangle())
    }
    private func send() {
        guard !workspace.chat.isPreview else { return }
        creating = true; problem = nil
        Task {
            defer { creating = false }
            do {
                let remarks = workspace.newChat.remarks
                let text = try await workspace.createNewChat()
                dismiss()
                Task { await workspace.keepOnMac(remarks) }
                let chat = workspace.chat, thread = chat.selected?.id
                // From here on the chat holds the message: a failure shows there, text included.
                if await chat.send(text, using: workspace.gallery, includingAttachments: true), chat.selected?.id == thread, workspace.draft == text { workspace.draft = "" }
            } catch { problem = error.localizedDescription; writing = true }
        }
    }
}

/// The project, the assistant and its model, on one page.
struct NewChatPlace: View {
    @Bindable var workspace: WorkspaceModel
    var body: some View {
        let plan = workspace.newChatPlan, chat = workspace.chat
        SheetFrame("Où et avec qui") {
            VStack(alignment: .leading, spacing: 0) {
                SectionTitle("Projet")
                ForEach(workspace.gallery.projects) { project in place(project.name, id: project.id, letters: workspace.projectSymbols[project.name], chosen: plan.project) }
                place("Sans projet", id: "", letters: nil, chosen: plan.project)
                if chat.creationProviders.isEmpty {
                    EmptyNote(title: "Les assistants viennent du Mac", detail: "Ils paraîtront dès qu’il répondra.")
                } else {
                    SectionTitle("Assistant")
                    ForEach(chat.creationProviders) { provider in
                        ChoiceRow(title: provider.label, selected: provider.id == plan.provider?.id) {
                            guard provider.id != plan.provider?.id else { return }
                            workspace.newChat.provider = provider.id; workspace.newChat.model = provider.defaultModel; workspace.newChat.effort = ""
                        }
                    }
                }
                if let provider = plan.provider {
                    if provider.models.count > 1 {
                        SectionTitle("Modèle")
                        ForEach(provider.models, id: \.self) { model in
                            ChoiceRow(title: chat.name(of: model, by: provider), selected: model == plan.model) { workspace.newChat.provider = provider.id; workspace.newChat.model = model }
                        }
                    }
                    EffortPicker(efforts: provider.efforts, effort: $workspace.newChat.effort)
                }
            }
        }
        .presentationDetents([.large])
    }
    private func place(_ name: String, id: String, letters: String?, chosen: String) -> some View {
        Button { workspace.newChat.project = id } label: {
            ListRow(title: name) { ProjectTile(letters: letters) } trailing: {
                Image(systemName: "checkmark").font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text).opacity(id == chosen ? 1 : 0)
            }
        }
        .buttonStyle(.atelierRow).accessibilityAddTraits(id == chosen ? .isSelected : [])
    }
}
