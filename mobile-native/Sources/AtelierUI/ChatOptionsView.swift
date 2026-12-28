import SwiftUI

enum ChatPermissionMode: String, CaseIterable, Identifiable {
    case ask = "default"
    case edits = "acceptEdits"
    case full = "bypassPermissions"
    var id: String { rawValue }
    var title: String {
        switch self {
        case .ask: "Demander confirmation"
        case .edits: "Modifications autorisées"
        case .full: "Accès complet"
        }
    }
    var detail: String {
        switch self {
        case .ask: "Avant chaque commande et chaque fichier"
        case .edits: "Les fichiers du projet, pas les commandes"
        case .full: "Tout, sans demander"
        }
    }
    /// At the end of a settings row.
    var short: String {
        switch self {
        case .ask: "Demander"
        case .edits: "Fichiers seulement"
        case .full: "Accès complet"
        }
    }
}

struct ChatOptionsView: View {
    @Bindable var chat: RemoteChatModel
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text(chat.title).font(.subheadline).foregroundStyle(.secondary)
                }
                Section {
                    ForEach(ChatPermissionMode.allCases) { mode in
                        if mode == .ask || chat.availablePermissionModes.contains(mode) {
                            Button {
                                chat.permissionMode = mode
                            } label: {
                                HStack(alignment: .top, spacing: 12) {
                                    Image(systemName: chat.permissionMode == mode ? "largecircle.fill.circle" : "circle")
                                        .font(.body).padding(.top, 2).frame(width: 20)
                                    VStack(alignment: .leading, spacing: 7) {
                                        HStack(spacing: 8) {
                                            Text(mode.title).font(.subheadline.weight(.medium))
                                            if mode == .full { Text("Auto").font(.caption2).foregroundStyle(.secondary) }
                                        }
                                        Text(mode.detail).font(.footnote).foregroundStyle(.secondary)
                                    }.frame(maxWidth: .infinity, alignment: .leading)
                                }.padding(.vertical, 9).contentShape(Rectangle())
                            }.buttonStyle(.plain).disabled(chat.sending)
                                .accessibilityAddTraits(chat.permissionMode == mode ? .isSelected : [])
                        }
                    }
                } header: { Text("Autorisations") } footer: {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Réglage conservé pour tous les chats de cet iPhone, y compris les messages en attente.")
                        if chat.running { Text("Le travail déjà lancé conserve son mode. Une demande d’accord en cours reste à traiter.") }
                        if chat.provider == nil { Text("Connexion au Mac nécessaire pour connaître les modes disponibles.") }
                        else if chat.availablePermissionModes.isEmpty { Text("Cet assistant ne propose pas de mode d’autorisation réglable.") }
                        if !chat.availablePermissionModes.isEmpty && chat.permissionMode != .ask && !chat.availablePermissionModes.contains(chat.permissionMode) {
                            Text("Le mode conservé n’est plus disponible. Choisissez un autre mode avant d’envoyer.")
                        }
                    }
                }
            }
            .navigationTitle("Options du chat").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Terminé") { dismiss() } } }
        }
    }
}
