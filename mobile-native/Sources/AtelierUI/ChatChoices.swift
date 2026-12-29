import Foundation

/// The model, the effort and the permissions of a chat: what is chosen, and
/// what the assistant of that chat makes of it.
extension RemoteChatModel {
    private var accepted: ProviderList.Accepts { accepts ?? .older }

    // MARK: Permissions

    func permissionModes(of provider: Provider?) -> [ChatPermissionMode] {
        let offered = provider?.capabilities?.permissionModes ?? []
        return ChatPermissionMode.allCases.filter { mode in
            offered.contains(mode.rawValue) && accepted.permissionModes.contains(mode.rawValue)
        }
    }
    var availablePermissionModes: [ChatPermissionMode] { permissionModes(of: provider) }
    /// The choice of the phone, as an assistant can follow it. An assistant
    /// that settles it alone is never told more, and the choice stays.
    func settledPermissionMode(for provider: Provider?) -> ChatPermissionMode {
        guard let provider else { return permissionMode }
        let offered = permissionModes(of: provider)
        return offered.isEmpty ? .ask : permissionMode.closest(in: offered)
    }
    var settledPermissionMode: ChatPermissionMode { settledPermissionMode(for: provider) }
    /// What the next message of this chat asks for.
    var effectivePermissionMode: ChatPermissionMode {
        if let selected, planning.contains(selected.conversationID), provider == nil || availablePermissionModes.contains(.plan) { return .plan }
        return settledPermissionMode
    }
    func choose(_ mode: ChatPermissionMode) {
        guard let chat = selected?.conversationID else { return }
        if mode == .plan { planning.insert(chat) } else { leavePlan(chat); permissionMode = mode }
    }
    func leavePlan(_ chat: String) {
        if planning.contains(chat) { planning.remove(chat) }
    }
    var missingModeMessage: String {
        provider == nil ? "Ton Mac n’a pas dit ce que cet assistant accepte. Réessaie dans un instant."
            : "Ce mode d’autorisation n’est pas proposé par cet assistant. Choisis-en un autre dans les réglages du chat."
    }

    // MARK: Model and effort

    func name(of model: String, by provider: Provider?) -> String {
        if let provider { return provider.name(of: model) }
        return model.isEmpty ? "Modèle du Mac" : ModelName.make(model, by: selected?.provider ?? "")
    }
    var modelName: String { name(of: model, by: provider) }
    func efforts(of provider: Provider?, model: String) -> [String] {
        provider.map { $0.levels(for: model.isEmpty ? $0.defaultModel : model, accepted: accepted.efforts) } ?? []
    }
    /// The effort chosen, or none when this model does not have it.
    var effectiveEffort: String {
        provider == nil || efforts(of: provider, model: model).contains(effort) ? effort : ""
    }
}

extension ChatRequest {
    /// Whether an answer lets the assistant go on.
    func approves(_ response: [String: any Sendable]) -> Bool {
        if let option = response["optionId"] as? String { return choices.first { $0.optionId == option }.map { !$0.refuses } ?? false }
        return response["allow"] as? Bool == true
    }
}
