import SwiftUI

/// Messages written while the assistant works, or while the Mac sleeps. They
/// stay on the phone until they can leave.
extension RemoteChatModel {
    /// Without the one being sent, already shown as a message.
    var waitingMessages: [PreparedChatMessage] {
        let shown = Set(rows.lazy.filter { $0.id.hasPrefix("pending:") }.map { String($0.id.dropFirst(8)) })
        return preparedForThread.filter { !shown.contains($0.id) }
    }
}

extension PreparedChatMessage {
    /// What it says, in a line.
    var line: String {
        let words = AskedText(text).line
        return words.isEmpty ? files.map(\.name).joined(separator: ", ") : words
    }
}

/// While the assistant answers: one pill per message, over the composer.
struct WaitingPills: View {
    let workspace: WorkspaceModel
    let edit: (PreparedChatMessage) -> Void
    var body: some View {
        let chat = workspace.chat
        ForEach(chat.waitingMessages) { item in
            HStack(spacing: 4) {
                Button { edit(item) } label: {
                    Text(item.line).font(.subheadline).foregroundStyle(AtelierTheme.text).lineLimit(1)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(item.attempted).accessibilityHint("Modifie le message en attente")
                if item.attempted {
                    Button("Vérifier") { Task { await chat.steerPrepared(item.id, using: workspace.gallery, workspace: workspace) } }
                        .buttonStyle(PillButtonStyle()).disabled(chat.sending || item.attemptedMode != "steer")
                        .accessibilityHint("Demande au Mac s’il a reçu le message")
                } else {
                    if chat.supportsSteering {
                        Button("Maintenant") { Task { await chat.steerPrepared(item.id, using: workspace.gallery, workspace: workspace) } }
                            .buttonStyle(PillButtonStyle()).disabled(chat.sending)
                            .accessibilityHint("Donne la consigne sans attendre la fin de la réponse")
                    }
                    Button { chat.removePrepared(item.id) } label: {
                        Image(systemName: "xmark").font(.system(size: 13, weight: .medium)).foregroundStyle(AtelierTheme.secondaryText)
                            .frame(width: 40, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).disabled(chat.sending).accessibilityLabel("Retirer le message en attente")
                }
            }
            .padding(.leading, 16).padding(.trailing, 4)
            .atelierGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .accessibilityIdentifier("queuedMessage-\(item.id)")
        }
    }
}

/// Nothing is being answered: what waits reads as the end of the chat.
struct WaitingBubbles: View {
    let workspace: WorkspaceModel
    let edit: (PreparedChatMessage) -> Void
    var body: some View {
        let chat = workspace.chat, items = chat.waitingMessages
        VStack(alignment: .trailing, spacing: 14) {
            ForEach(items) { item in
                WaitingBubble(item: item, first: item.id == items.first?.id, workspace: workspace, edit: edit)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

private struct WaitingBubble: View {
    let item: PreparedChatMessage
    let first: Bool
    let workspace: WorkspaceModel
    let edit: (PreparedChatMessage) -> Void
    @State private var expanded = false
    private var reachable: Bool { workspace.chat.connection == .live }
    var body: some View {
        let chat = workspace.chat
        VStack(alignment: .trailing, spacing: 6) {
            if !item.files.isEmpty { ChatHistoryFiles(items: item.files, workspace: workspace) }
            if !item.text.isEmpty {
                MessageBubble(asked: AskedText(item.text), expanded: $expanded)
                    .opacity(0.72)
                    .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .contextMenu {
                        Button("Modifier", systemImage: "pencil") { edit(item) }.disabled(item.attempted || chat.sending)
                        Button("Retirer", systemImage: "trash", role: .destructive) { chat.removePrepared(item.id) }.disabled(item.attempted || chat.sending)
                    }
            }
            HStack(spacing: 10) {
                Text(item.attempted ? "Pas sûr que le Mac l’ait reçu" : "En attente").font(.footnote).foregroundStyle(AtelierTheme.secondaryText)
                if first, reachable {
                    Button(item.attempted ? "Vérifier" : "Envoyer") { Task { await chat.deliverPrepared(using: workspace.gallery, workspace: workspace) } }
                        .buttonStyle(PillButtonStyle()).disabled(chat.sending)
                }
            }
        }
        .padding(.leading, 48)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("queuedMessage-\(item.id)")
    }
}

/// The small button inside a pill or beside a status.
struct PillButtonStyle: ButtonStyle {
    /// On a ground that already has the colour of a control.
    var strong = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.subheadline.weight(.medium)).foregroundStyle(AtelierTheme.text)
            .padding(.horizontal, 13).frame(minHeight: 34)
            .background(strong ? AtelierTheme.controlStrong : AtelierTheme.control, in: Capsule())
            .frame(minHeight: 44).contentShape(Rectangle())
            .opacity(enabled ? (configuration.isPressed ? 0.7 : 1) : 0.45)
    }
}

struct QueuedMessageEditor: View {
    let workspace: WorkspaceModel
    let item: PreparedChatMessage
    private let asked: AskedText
    @State private var text: String
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss
    init(workspace: WorkspaceModel, item: PreparedChatMessage) {
        self.workspace = workspace; self.item = item; asked = AskedText(item.text)
        _text = State(initialValue: asked.editable)
    }
    var body: some View {
        SheetFrame("Message en attente") {
            VStack(alignment: .leading, spacing: 12) {
                KeptPassages(passages: asked.passages)
                TextField("Message", text: $text, axis: .vertical).lineLimit(4...16).focused($focused)
                    .accessibilityLabel("Message en attente")
                if !item.files.isEmpty {
                    Label(item.files.map(\.name).joined(separator: ", "), systemImage: "paperclip")
                        .font(.footnote).foregroundStyle(AtelierTheme.secondaryText).lineLimit(2)
                }
            }
            .padding(.horizontal, AtelierTheme.margin).padding(.top, 6)
        } trailing: {
            Button("Garder") { if workspace.chat.updatePrepared(item.id, text: asked.composed(text)) { dismiss() } }
                .buttonStyle(.atelierPrimary)
                .disabled(workspace.chat.sending || (text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && item.files.isEmpty && asked.passages.isEmpty))
        }
        .presentationDetents([.medium, .large])
        .task { focused = true }
    }
}
