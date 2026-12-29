import SwiftUI

/// The model, the effort and the permissions, on one sheet that does not scroll.
struct ChatSettingsSheet: View {
    @Bindable var workspace: WorkspaceModel
    var body: some View {
        let chat = workspace.chat
        SheetFrame("Réglages du chat", subtitle: chat.selected.map { workspace.assistant($0.provider) }, fits: true) {
            VStack(alignment: .leading, spacing: 0) {
                MacListNotice(workspace: workspace)
                AssistantChoices(workspace: workspace, provider: chat.provider, model: chat.model, effort: chat.effectiveEffort, permission: chat.effectivePermissionMode) { model in
                    chat.model = chat.provider?.wire(model) ?? model
                } setEffort: { chat.effort = $0 } setPermission: { chat.choose($0) }
                if chat.running {
                    Text("Ces choix vaudront pour ton prochain message.").font(.footnote).foregroundStyle(AtelierTheme.secondaryText)
                        .padding(.horizontal, 26).padding(.top, 10)
                }
            }
            .disabled(chat.sending)
        }
        .readsAssistants(of: workspace)
        .accessibilityIdentifier("chat.settingsSheet")
    }
}

/// The same choices for a chat that does not exist yet, its assistant first.
struct NewChatSettings: View {
    @Bindable var workspace: WorkspaceModel
    @State private var before: (draft: NewChatDraft, permission: ChatPermissionMode)?
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        let plan = workspace.newChatPlan, chat = workspace.chat
        SheetFrame("Réglages du chat", close: undo, fits: true) {
            VStack(alignment: .leading, spacing: 0) {
                MacListNotice(workspace: workspace)
                if chat.creationProviders.count > 1 {
                    AssistantBar(providers: chat.creationProviders, chosen: plan.provider?.id) { provider in
                        workspace.newChat.provider = provider.id; workspace.newChat.model = nil
                    }
                    .padding(.top, 10)
                }
                AssistantChoices(workspace: workspace, provider: plan.provider, model: plan.model, effort: plan.effort, permission: plan.permission) { model in
                    workspace.newChat.provider = plan.provider?.id; workspace.newChat.model = model
                } setEffort: { workspace.newChat.effort = $0 } setPermission: { mode in
                    workspace.newChat.planning = mode == .plan
                    if mode != .plan { chat.permissionMode = mode }
                }
            }
        } trailing: {
            RoundGlassButton("Garder ces réglages", symbol: "checkmark") { dismiss() }
        }
        .onAppear { if before == nil { before = (workspace.newChat, chat.permissionMode) } }
        .readsAssistants(of: workspace)
        .accessibilityIdentifier("newChat.settings")
    }
    /// The cross gives up what was changed here; the text of the message stays.
    private func undo() {
        if let before {
            let written = workspace.newChat
            workspace.newChat = before.draft
            workspace.newChat.text = written.text; workspace.newChat.files = written.files
            workspace.chat.permissionMode = before.permission
        }
        dismiss()
    }
}

/// The assistants side by side. The chosen one shows by its ground.
struct AssistantBar: View {
    let providers: [RemoteChatModel.Provider]
    let chosen: String?
    let choose: (RemoteChatModel.Provider) -> Void
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        HStack(spacing: 4) {
            ForEach(providers) { provider in
                let selected = provider.id == chosen
                Button { if !selected { choose(provider) } } label: {
                    VStack(spacing: 4) {
                        Image(systemName: provider.symbol).font(.system(size: 18, weight: .regular)).frame(height: 21)
                        Text(provider.shortLabel).font(.footnote.weight(selected ? .medium : .regular)).lineLimit(1).minimumScaleFactor(0.8)
                    }
                    .foregroundStyle(selected ? AtelierTheme.text : AtelierTheme.secondaryText)
                    .frame(maxWidth: .infinity, minHeight: 58)
                    .background {
                        if selected {
                            RoundedRectangle(cornerRadius: 16, style: .continuous).fill(scheme == .dark ? AtelierTheme.controlStrong : AtelierTheme.card)
                                .shadow(color: AtelierTheme.shadow, radius: 3, y: 1)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(4)
        .background(AtelierTheme.control, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .padding(.horizontal, 14)
    }
}

/// Three groups: which model, how much it thinks, what it may do alone.
struct AssistantChoices: View {
    let workspace: WorkspaceModel
    let provider: RemoteChatModel.Provider?
    let model: String
    let effort: String
    let permission: ChatPermissionMode
    let setModel: (String) -> Void
    let setEffort: (String) -> Void
    let setPermission: (ChatPermissionMode) -> Void
    @State private var everything = false

    var body: some View {
        if let provider {
            let choices = provider.choices, favorites = workspace.chatPreferences.favoriteModels(of: provider.id)
            let shown = provider.shortlist(favorites: favorites, chosen: current(provider))
            CardGroup("Modèle") {
                if choices.isEmpty { CheckRow(title: "Modèle du Mac", selected: true) }
                ForEach(shown, id: \.self) { id in
                    ModelRow(provider: provider, model: id, chosen: provider.isSame(id, current(provider)), preferences: workspace.chatPreferences) { setModel(id) }
                }
                if shown.count < choices.count {
                    Button { everything = true } label: { CardRow(title: "Tous les modèles", value: "\(choices.count)", leads: true) }.buttonStyle(.plain)
                }
            }
            .sheet(isPresented: $everything) {
                AllModelsSheet(provider: provider, chosen: current(provider), preferences: workspace.chatPreferences) { setModel($0) }
            }
            .task { if ExampleWorkspace.scene == "chat-models" { everything = true } }
            EffortGauge(levels: workspace.chat.efforts(of: provider, model: model), effort: effort, choose: setEffort)
            permissions(provider)
        } else if !workspace.chat.providersFailed {
            VStack(spacing: 12) {
                WorkRing()
                Text("Lecture des modèles de ton Mac").font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
            }
            .frame(maxWidth: .infinity).padding(.vertical, 56)
        }
    }
    private func current(_ provider: RemoteChatModel.Provider) -> String { model.isEmpty ? provider.defaultModel : model }

    @ViewBuilder private func permissions(_ provider: RemoteChatModel.Provider) -> some View {
        let modes = workspace.chat.permissionModes(of: provider)
        if modes.isEmpty {
            CardTitle("Autorisations").padding(.horizontal, 12).padding(.top, 16)
            Text("\(provider.shortLabel) décide lui-même de ce qu’il demande.").font(.subheadline).foregroundStyle(AtelierTheme.text2)
                .padding(.horizontal, 26).padding(.top, 8)
        } else {
            CardGroup("Autorisations", rule: 54) {
                ForEach(modes) { mode in
                    Button { setPermission(mode) } label: { PermissionRow(mode: mode, selected: mode == permission) }.buttonStyle(.plain)
                }
            }
        }
    }
}

struct PermissionRow: View {
    let mode: ChatPermissionMode
    let selected: Bool
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: mode.symbol).font(.system(size: 19)).foregroundStyle(AtelierTheme.text2).frame(width: 28)
            VStack(alignment: .leading, spacing: 1) {
                Text(mode.title).foregroundStyle(AtelierTheme.text)
                Text(mode.detail).font(.footnote).foregroundStyle(AtelierTheme.secondaryText).fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "checkmark").font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text).opacity(selected ? 1 : 0)
        }
        .padding(.horizontal, 14).padding(.vertical, 8).frame(minHeight: 57)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine).accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// A model, whether it is the one in use, and its star.
struct ModelRow: View {
    let provider: RemoteChatModel.Provider
    let model: String
    let chosen: Bool
    let preferences: ChatPreferences
    let choose: () -> Void
    var body: some View {
        let name = provider.name(of: model), favorite = preferences.isFavorite(model, of: provider.id)
        HStack(spacing: 0) {
            Button(action: choose) {
                HStack(spacing: 12) {
                    Text(name).foregroundStyle(AtelierTheme.text).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "checkmark").font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text).opacity(chosen ? 1 : 0)
                }
                .padding(.leading, 14).frame(minHeight: 48).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityAddTraits(chosen ? .isSelected : [])
            Button { preferences.setFavorite(model, of: provider.id, !favorite) } label: {
                Image(systemName: favorite ? "star.fill" : "star").font(.system(size: 17))
                    .foregroundStyle(favorite ? AtelierTheme.text2 : AtelierTheme.tertiaryText)
                    .frame(width: 50, height: 48).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel((favorite ? "Retirer des favoris : " : "Ajouter aux favoris : ") + name)
        }
    }
}

/// Every model of an assistant that has many, the favorites first.
struct AllModelsSheet: View {
    let provider: RemoteChatModel.Provider
    let chosen: String
    let preferences: ChatPreferences
    let choose: (String) -> Void
    @State private var query = ""
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let found = provider.choices.filter { words.isEmpty || provider.name(of: $0).localizedStandardContains(words) || $0.localizedStandardContains(words) }
        let favorites = found.filter { preferences.isFavorite($0, of: provider.id) }
        let others = found.filter { !preferences.isFavorite($0, of: provider.id) }
        SheetFrame("Tous les modèles", subtitle: provider.shortLabel) {
            VStack(alignment: .leading, spacing: 0) {
                if !favorites.isEmpty { CardGroup("Favoris") { rows(favorites) } }
                if !others.isEmpty { CardGroup(favorites.isEmpty ? nil : "Autres") { rows(others) } }
                if found.isEmpty { EmptyNote(title: "Aucun modèle de ce nom").padding(.top, 40) }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { GlassSearchField(prompt: "Chercher un modèle", text: $query) }
        .presentationDetents([.large])
        .accessibilityIdentifier("chat.allModels")
    }
    private func rows(_ models: [String]) -> some View {
        ForEach(models, id: \.self) { model in
            ModelRow(provider: provider, model: model, chosen: provider.isSame(model, chosen), preferences: preferences) { choose(model); dismiss() }
        }
    }
}

/// A search field that floats at the bottom of a sheet, near the thumb.
struct GlassSearchField: View {
    let prompt: String
    @Binding var text: String
    var body: some View {
        HStack(spacing: 9) {
            Image(systemName: "magnifyingglass").font(.system(size: 16)).foregroundStyle(AtelierTheme.secondaryText)
            TextField(prompt, text: $text).autocorrectionDisabled().textInputAutocapitalization(.never).submitLabel(.search)
            if !text.isEmpty {
                Button { text = "" } label: {
                    Image(systemName: "xmark").font(.system(size: 13, weight: .medium)).foregroundStyle(AtelierTheme.secondaryText).frame(width: 40, height: 48).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityLabel("Effacer la recherche")
            }
        }
        .padding(.leading, 18).padding(.trailing, text.isEmpty ? 18 : 6).frame(minHeight: 50)
        .atelierGlass(in: Capsule(), interactive: true)
        .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 8)
        .atelierFoot()
    }
}

/// « Auto », the steps of the model, and what lies beyond them.
struct EffortGauge: View {
    let levels: [String]
    let effort: String
    let choose: (String) -> Void
    private var steps: [String] { levels.filter { $0 != "none" && $0 != ThinkingEffortLevel.ultracode } }
    private var filled: Int { effort == ThinkingEffortLevel.ultracode ? steps.count : (steps.firstIndex(of: effort) ?? -1) + 1 }
    var body: some View {
        if !levels.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                CardTitle("Effort", value: ThinkingEffortLevel(effort).label)
                HStack(spacing: 6) {
                    pill("", symbol: nil)
                    if levels.contains("none") { pill("none", symbol: nil) }
                    // It ends under the word of its title, as a pill does.
                    if !steps.isEmpty { gauge.padding(.trailing, levels.contains(ThinkingEffortLevel.ultracode) ? 0 : 14) }
                    if levels.contains(ThinkingEffortLevel.ultracode) { pill(ThinkingEffortLevel.ultracode, symbol: "bolt") }
                }
            }
            .padding(.horizontal, 12).padding(.top, 16)
            .sensoryFeedback(.selection, trigger: effort) { _, _ in UserDefaults.standard.object(forKey: "atelier.haptics") as? Bool != false }
        }
    }
    private func pill(_ level: String, symbol: String?) -> some View {
        let selected = level == effort
        return Button { choose(level) } label: {
            HStack(spacing: 4) {
                if let symbol { Image(systemName: symbol).font(.system(size: 13)) }
                Text(ThinkingEffortLevel(level).label).font(.subheadline.weight(selected ? .medium : .regular)).lineLimit(1).fixedSize()
            }
            .foregroundStyle(selected ? AtelierTheme.text : AtelierTheme.secondaryText)
            .padding(.horizontal, 13).frame(minHeight: 36)
            .background(selected ? AtelierTheme.controlStrong : .clear, in: Capsule())
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
    }
    private var gauge: some View {
        let steps = steps, filled = filled
        return GeometryReader { geometry in
            HStack(spacing: 4) {
                ForEach(steps.indices, id: \.self) { index in
                    segment(first: index == 0, last: index == steps.count - 1).fill(index < filled ? AtelierTheme.text2 : AtelierTheme.controlStrong)
                        .frame(height: 24)
                }
            }
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0).onChanged { gesture in
                let place = Int(gesture.location.x / max(1, geometry.size.width) * CGFloat(steps.count))
                let level = steps[min(steps.count - 1, max(0, place))]
                if level != effort { choose(level) }
            })
        }
        .frame(height: 44)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Effort de réflexion").accessibilityValue(ThinkingEffortLevel(effort).label)
        .accessibilityAdjustableAction { direction in
            let index = filled - 1
            switch direction {
            case .increment: choose(steps[min(steps.count - 1, index + 1)])
            case .decrement: choose(index > 0 ? steps[index - 1] : "")
            @unknown default: break
            }
        }
    }
    private func segment(first: Bool, last: Bool) -> UnevenRoundedRectangle {
        UnevenRoundedRectangle(topLeadingRadius: first ? 12 : 5, bottomLeadingRadius: first ? 12 : 5,
                               bottomTrailingRadius: last ? 12 : 5, topTrailingRadius: last ? 12 : 5, style: .continuous)
    }
}

/// The Mac is silent: what one sees dates from earlier, and can still be chosen.
struct MacListNotice: View {
    let workspace: WorkspaceModel
    @State private var busy = false
    var body: some View {
        let chat = workspace.chat
        if chat.providersFailed || workspace.macSleeps {
            HStack(spacing: 11) {
                Image(systemName: "icloud.slash").font(.system(size: 17)).foregroundStyle(AtelierTheme.secondaryText)
                Text(words).font(.subheadline).foregroundStyle(AtelierTheme.text2)
                    .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                Button { retry() } label: { if busy { WorkRing() } else { Text("Réessayer") } }
                    .buttonStyle(PillButtonStyle(strong: true)).disabled(busy)
            }
            .padding(.leading, 14).padding(.trailing, 8).padding(.vertical, 6)
            .background(AtelierTheme.control, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .padding(.horizontal, 12).padding(.top, 6)
            .accessibilityElement(children: .contain).accessibilityIdentifier("chat.macSilent")
        }
    }
    private var words: String {
        guard !workspace.chat.providers.isEmpty else { return "Ton Mac ne répond pas. Ses modèles paraîtront dès qu’il répondra." }
        guard let date = workspace.chat.providersAt else { return "Ton Mac ne répond pas. Voici sa dernière liste." }
        return "Ton Mac ne répond pas. Voici sa dernière liste, reçue \(AtelierText.at(date))."
    }
    private func retry() {
        guard !workspace.chat.isPreview else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await workspace.chat.refreshProviders(using: workspace.gallery)
                await workspace.home.refresh(workspace)
            } catch {}
        }
    }
}

private extension View {
    /// The list of the Mac, read again when it dates from more than a minute.
    func readsAssistants(of workspace: WorkspaceModel) -> some View {
        task { try? await workspace.chat.refreshProviders(using: workspace.gallery, olderThan: 60) }
    }
}
