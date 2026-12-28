import SwiftUI

/// Where the message is written. At rest, one line of glass; it opens with the
/// keyboard, and stays open while something in it waits to be sent.
struct NativeComposerView: View {
    @Bindable var workspace: WorkspaceModel
    var composing: FocusState<Bool>.Binding
    @State private var sheet: Sheet?
    @State private var dictating = false
    @State private var readsQuote = false
    @State private var suggestions = ComposerSuggestionsModel()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private enum Sheet: String, Identifiable { case attach, settings; var id: String { rawValue } }

    private var trigger: ComposerTrigger? {
        guard composing.wrappedValue else { return nil }
        var caret: Int? = nil
        if let selection = workspace.composerSelection {
            guard case .selection(let range) = selection.indices, range.isEmpty else { return nil }
            // SwiftUI can publish the new selection before the new text.
            guard let offset = ComposerTrigger.caretOffset(in: workspace.draft, index: range.lowerBound) else { return nil }
            caret = offset
        }
        return ComposerTrigger.parse(workspace.draft, caret: caret)
    }
    private var project: String? { workspace.chat.selected?.projectId ?? (workspace.gallery.selectedProject.isEmpty ? nil : workspace.gallery.selectedProject) }
    private var suggestionKey: String { "\(workspace.gallery.connectionRevision)-\(workspace.chat.selected?.id ?? "")-\(project ?? "")-\(trigger?.kind.rawValue ?? "")" }
    private var hasDraft: Bool {
        !workspace.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !workspace.chat.attachments.isEmpty || workspace.chat.quote != nil
    }
    private var expanded: Bool { composing.wrappedValue || hasDraft }

    var body: some View {
        let chat = workspace.chat
        VStack(spacing: 8) {
            if let trigger, !dictating {
                ComposerSuggestionsView(model: suggestions, trigger: trigger, gallery: workspace.gallery,
                                        chooseCommand: { insert("/" + $0.name + " ", at: trigger) },
                                        chooseFile: { choose($0, at: trigger) })
            }
            if dictating {
                DictationBox(voice: .shared) { words in
                    dictating = false
                    if let words, !words.isEmpty { workspace.draft += (workspace.draft.isEmpty || workspace.draft.hasSuffix(" ") ? "" : " ") + words }
                    if words != nil { composing.wrappedValue = true }
                }
            } else { box }
        }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .attach: AttachSheet(workspace: workspace, room: 6 - chat.attachments.count) { item in keep(item) }
            case .settings: ChatSettingsSheet(chat: chat)
            }
        }
        .sheet(isPresented: $readsQuote) {
            if let quote = chat.quote { PassageSheet(title: "Passage cité", note: quote.sourceLabel, text: quote.text) { chat.quotePassage($0, from: quote.sourceRowID) } }
        }
        #if targetEnvironment(simulator)
        .task {
            switch ExampleWorkspace.scene {
            case "chat-attach": sheet = .attach
            case "chat-settings": sheet = .settings
            case "chat-dictation": dictating = true
            default: break
            }
        }
        #endif
        .task(id: suggestionKey) {
            await suggestions.load(kind: trigger?.kind, thread: chat.selected, project: project, gallery: workspace.gallery, preview: chat.isPreview)
        }
    }

    // MARK: The box

    private var box: some View {
        let chat = workspace.chat, open = expanded
        return VStack(alignment: .leading, spacing: 4) {
            if !chat.attachments.isEmpty { ChatAttachmentBar(workspace: workspace).padding(.horizontal, 6) }
            if let quote = chat.quote { quoted(quote).padding(.horizontal, 6).padding(.bottom, 4) }
            HStack(spacing: 0) {
                if !open { plus }
                TextField(chat.running ? "Ajouter une consigne" : "Écrire un message", text: $workspace.draft, selection: $workspace.composerSelection, axis: .vertical)
                    .lineLimit(open ? 1...8 : 1...1).focused(composing)
                    .padding(.horizontal, open ? 10 : 0).padding(.vertical, open ? 4 : 0)
                    .accessibilityIdentifier("chatDraft")
                if !open {
                    microphone
                    if chat.running { action }
                }
            }
            if open {
                HStack(spacing: 0) {
                    plus
                    model
                    Spacer(minLength: 4)
                    microphone
                    action
                }
            }
        }
        .padding(.horizontal, 6).padding(.top, open ? 12 : 4).padding(.bottom, open ? 5 : 4)
        .atelierGlass(in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
    }
    private func quoted(_ quote: RemoteChatModel.Quote) -> some View {
        HStack(alignment: .top, spacing: 0) {
            Button { readsQuote = true } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(quote.sourceLabel ?? "Passage cité").font(.footnote).foregroundStyle(AtelierTheme.secondaryText).lineLimit(1).truncationMode(.middle)
                    Text(quote.text).font(.subheadline).foregroundStyle(AtelierTheme.text).lineLimit(2).multilineTextAlignment(.leading)
                }
                .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityHint("Affiche le passage en entier")
            Button {
                workspace.clearAnnotationReferences(for: quote.id); workspace.chat.quote = nil
            } label: {
                Image(systemName: "xmark").font(.system(size: 13, weight: .medium)).foregroundStyle(AtelierTheme.secondaryText)
                    .frame(width: 40, height: 40).contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(workspace.chat.sending).accessibilityLabel("Retirer le passage cité")
        }
        .padding(.leading, 12).padding(.vertical, 8)
        .background(AtelierTheme.control, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
    private var plus: some View {
        Button { sheet = .attach } label: { icon("plus", size: 19) }
            .buttonStyle(.plain).disabled(workspace.chat.sending)
            .accessibilityLabel("Joindre").accessibilityIdentifier("chat.attachMenu")
    }
    private var microphone: some View {
        Button { composing.wrappedValue = false; dictating = true } label: { icon("mic", size: 18) }
            .buttonStyle(.plain).disabled(workspace.chat.sending).accessibilityLabel("Dicter")
    }
    private func icon(_ symbol: String, size: CGFloat) -> some View {
        Image(systemName: symbol).font(.system(size: size)).foregroundStyle(AtelierTheme.text).frame(width: 44, height: 44).contentShape(Rectangle())
    }
    private var model: some View {
        let chat = workspace.chat
        return Button { sheet = .settings } label: { ModelChip(name: chat.modelName, effort: chat.effort) }
            .buttonStyle(.plain).disabled(chat.sending)
            .accessibilityLabel("Réglages du chat").accessibilityValue(chat.modelName + ", effort " + ThinkingEffortLevel(chat.effort).label)
            .accessibilityIdentifier("chat.settings")
    }
    /// Send, or stop when there is nothing to send.
    private var action: some View {
        let chat = workspace.chat, stops = chat.running && !hasDraft
        return Button { stops ? stop() : submit() } label: {
            ZStack {
                Circle().fill(AtelierTheme.controlStrong).frame(width: 40, height: 40)
                if chat.sending { WorkRing() }
                else { Image(systemName: stops ? "stop.fill" : "arrow.up").font(.system(size: stops ? 14 : 17, weight: .medium)).foregroundStyle(AtelierTheme.text) }
            }
            .frame(width: 46, height: 46).contentShape(Rectangle())
        }
        .buttonStyle(.plain).keyboardShortcut(.return, modifiers: .command)
        .disabled(chat.sending || (!chat.running && !hasDraft)).opacity(hasDraft || chat.running ? 1 : 0.45)
        .accessibilityLabel(stops ? "Arrêter la réponse" : chat.running || workspace.macSleeps ? "Mettre en attente" : "Envoyer")
        .accessibilityIdentifier("chat.send")
    }

    // MARK: Gestures

    private func stop() { Task { await workspace.chat.stop(using: workspace.gallery) } }
    private func submit() {
        let chat = workspace.chat
        if tookCommand() { return }
        if chat.running || workspace.macSleeps {
            chat.enqueue(workspace: workspace); composing.wrappedValue = false
            return
        }
        let prompt = workspace.draft, thread = chat.selected?.id
        let references = workspace.annotationReferencesForCurrentChatSend()
        Task {
            let accepted = await chat.send(prompt, using: workspace.gallery, includingAttachments: true)
            if accepted { workspace.consumeAnnotationReferences(references) }
            if accepted, chat.selected?.id == thread, workspace.draft == prompt {
                workspace.draft = ""; composing.wrappedValue = false
            }
        }
    }
    /// The two commands that are settings of the phone.
    private func tookCommand() -> Bool {
        let parts = workspace.draft.trimmingCharacters(in: .whitespacesAndNewlines).split(maxSplits: 1, whereSeparator: \.isWhitespace)
        guard let command = parts.first?.lowercased(), ["/model", "/permissions"].contains(command) else { return false }
        workspace.draft = parts.count > 1 ? String(parts[1]) : ""; workspace.composerSelection = nil
        sheet = .settings
        return true
    }
    private func keep(_ item: GalleryArtifact) {
        workspace.chat.attach(item)
        composing.wrappedValue = true
    }
    private func choose(_ file: GalleryArtifact, at trigger: ComposerTrigger) {
        let chat = workspace.chat
        let present = chat.attachments.contains { $0.fileID == file.fileID && $0.projectID == file.projectID && file.fileID != nil }
        guard present || chat.attachments.count < 6 else { chat.error = "Six pièces jointes au plus."; return }
        if !present { chat.attach(file) }
        insert("@" + file.name + " ", at: trigger)
    }
    private func insert(_ value: String, at trigger: ComposerTrigger) {
        guard let result = trigger.replacing(in: workspace.draft, with: value) else { return }
        workspace.draft = result.text
        if let range = Range(NSRange(location: result.caret, length: 0), in: result.text) { workspace.composerSelection = TextSelection(insertionPoint: range.lowerBound) }
        composing.wrappedValue = true
    }
}

extension RemoteChatModel {
    func name(of model: String, by provider: Provider?) -> String {
        provider?.modelLabels?[model] ?? (model.isEmpty ? "Modèle du Mac" : model)
    }
    var modelName: String { name(of: model, by: provider) }
}

/// « Opus 5.6 Élevé »
struct ModelChip: View {
    let name: String
    let effort: String
    var body: some View {
        HStack(spacing: 6) {
            Text(name).foregroundStyle(AtelierTheme.text)
            if !effort.isEmpty, effort != "auto" { Text(ThinkingEffortLevel(effort).label).foregroundStyle(AtelierTheme.secondaryText) }
        }
        .font(.subheadline).lineLimit(1)
        .padding(.horizontal, 13).frame(minHeight: 34)
        .background(AtelierTheme.fill, in: Capsule())
        .frame(minHeight: 44).contentShape(Rectangle())
    }
}

// MARK: Dictation

/// Speaking in place of writing: the words appear as they are heard.
struct DictationBox: View {
    let voice: NativeVoice
    /// The words to keep, or `nil` when they are thrown away.
    let done: (String?) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Group {
                if let error = voice.error { Text(error).foregroundStyle(AtelierTheme.text2) }
                else if voice.transcript.isEmpty { Text("Je t’écoute").foregroundStyle(AtelierTheme.secondaryText) }
                else { heard }
            }
            .font(.system(.body)).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12)
            HStack(spacing: 8) {
                button("xmark", "Abandonner la dictée") { voice.stop(); done(nil) }
                wave.frame(maxWidth: .infinity)
                if let start = voice.startedAt {
                    TimelineView(.periodic(from: start, by: 1)) { context in
                        Text(Self.clock(context.date.timeIntervalSince(start))).font(.footnote).monospacedDigit().foregroundStyle(AtelierTheme.secondaryText)
                    }
                }
                button("checkmark", "Garder le texte") { let words = voice.transcript; voice.stop(); done(words) }
            }
        }
        .padding(.horizontal, 6).padding(.top, 16).padding(.bottom, 6)
        .atelierGlass(in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .task { await voice.start() }
        .onDisappear { voice.stop() }
        .accessibilityIdentifier("chat.dictation")
    }
    /// The last words can still change.
    private var heard: some View {
        let words = voice.transcript.split(separator: " ")
        let sure = words.dropLast(2).joined(separator: " "), open = words.suffix(2).joined(separator: " ")
        return Text("\(Text(sure + (sure.isEmpty ? "" : " ")).foregroundStyle(AtelierTheme.text))\(Text(open).foregroundStyle(AtelierTheme.secondaryText))")
    }
    private var wave: some View {
        let empty = Array(repeating: Float(0), count: max(0, NativeVoice.levelCount - voice.levels.count))
        return HStack(spacing: 3) {
            ForEach(Array((empty + voice.levels).enumerated()), id: \.offset) { _, level in
                Capsule().fill(AtelierTheme.text2).frame(maxWidth: 3).frame(height: 3 + CGFloat(level) * 23)
            }
        }
        .frame(height: 28).animation(reduceMotion ? nil : .linear(duration: 0.08), value: voice.levels)
        .accessibilityHidden(true)
    }
    private func button(_ symbol: String, _ label: String, run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Image(systemName: symbol).font(.system(size: 16, weight: .medium)).foregroundStyle(AtelierTheme.text)
                .frame(width: 40, height: 40).background(AtelierTheme.controlStrong, in: Circle())
                .frame(width: 46, height: 46).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityLabel(label)
    }
    static func clock(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds))
        return "\(total / 60):" + String(format: "%02d", total % 60)
    }
}
