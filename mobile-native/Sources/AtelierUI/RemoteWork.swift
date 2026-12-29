import SwiftUI

struct RemoteFileChange: Identifiable, Codable, Sendable, Equatable {
    var id: String
    var path: String
    var before: String?
    var after: String?
    var unified: String?
    static func parse(_ event: [String: Any], eventID: String) -> [Self] {
        guard event["kind"] as? String == "edit" else { return [] }
        let snippets = event["snippets"] as? [String: [String: Any]] ?? [:]
        return (event["files"] as? [Any] ?? []).enumerated().compactMap { index, value in
            let object = value as? [String: Any] ?? [:]
            guard let path = value as? String ?? object["path"] as? String else { return nil }
            let snippet = snippets[path] ?? object
            return Self(id: "\(eventID):\(index)", path: path, before: snippet["oldText"] as? String,
                        after: snippet["newText"] as? String, unified: snippet["unified"] as? String)
        }
    }
}

struct PreparedChatMessage: Identifiable, Codable, Sendable {
    var id = UUID().uuidString
    var threadID: String
    var text: String
    var files: [GalleryArtifact]
    var model: String
    var effort: String
    var attempted = false
    /// Reading annotations quoted into this queued message. Optional keeps
    /// older persisted queues decodable without a migration.
    var annotationReferences: [AnnotationSendReference]? = nil
    // Persist the delivery intent so an uncertain steer never becomes a new turn.
    var attemptedMode: String? = nil
    var permissionModeAtTransmission: String? = nil
}

extension RemoteChatModel {
    var preparedForThread: [PreparedChatMessage] { prepared.filter { $0.threadID == selected?.id } }
    func enqueue(workspace: WorkspaceModel) {
        guard let selected, !sending else { return }
        let text = Self.promptWithQuote(workspace.draft, quote: quote)
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty else { return }
        let references = workspace.annotationReferencesForCurrentChatSend()
        let quoteID = quote?.id
        prepared.append(PreparedChatMessage(threadID: selected.id, text: text, files: attachments, model: model, effort: effort,
                                             annotationReferences: references.isEmpty ? nil : references))
        workspace.draft = ""; attachments = []; quote = nil; scheduleSave(); AtelierTheme.confirmation()
        workspace.clearAnnotationReferences(for: quoteID)
    }
    /// A message written elsewhere than in the composer, for the chat on show.
    func enqueue(text: String, files: [GalleryArtifact]) {
        guard let selected, !text.isEmpty || !files.isEmpty else { return }
        prepared.append(PreparedChatMessage(threadID: selected.id, text: text, files: files, model: model, effort: effort))
        scheduleSave(); AtelierTheme.confirmation()
    }
    func movePrepared(_ id: String, up: Bool) {
        let ids = prepared.indices.filter { prepared[$0].threadID == selected?.id }
        guard let position = ids.firstIndex(where: { prepared[$0].id == id }) else { return }
        let next = position + (up ? -1 : 1)
        guard ids.indices.contains(next), !sending else { return }
        prepared.swapAt(ids[position], ids[next]); scheduleSave()
    }
    var supportsSteering: Bool { provider?.capabilities?.steering == true }
    func permissionForPrepared(_ item: PreparedChatMessage) -> ChatPermissionMode {
        item.permissionModeAtTransmission.flatMap(ChatPermissionMode.init(rawValue:)) ?? effectivePermissionMode
    }
    func markPreparedTransmitting(_ id: String, mode: String, permission: ChatPermissionMode? = nil) {
        guard let index = prepared.firstIndex(where: { $0.id == id }) else { return }
        prepared[index].attempted = true; prepared[index].attemptedMode = mode
        if prepared[index].permissionModeAtTransmission == nil, let permission {
            prepared[index].permissionModeAtTransmission = permission.rawValue
        }
        scheduleSave()
    }
    /// Pause synchronously before presenting the editor, including its animation.
    func beginPreparedEditing(_ id: String) -> Bool? {
        guard !sending, let item = preparedForThread.first(where: { $0.id == id }), !item.attempted else { return nil }
        let wasPaused = pausedQueues.contains(item.threadID)
        pausedQueues.insert(item.threadID); scheduleSave()
        return wasPaused
    }
    func endPreparedEditing(threadID: String, wasPaused: Bool) {
        if !wasPaused && error == nil { pausedQueues.remove(threadID) }
        scheduleSave()
    }
    func updatePrepared(_ id: String, text: String) -> Bool {
        guard !sending, let index = prepared.firstIndex(where: { $0.id == id && $0.threadID == selected?.id }),
              !prepared[index].attempted,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !prepared[index].files.isEmpty else { return false }
        prepared[index].text = text; scheduleSave(); return true
    }
    func removePrepared(_ id: String) {
        guard !sending else { return }
        prepared.removeAll { $0.id == id && $0.threadID == selected?.id && !$0.attempted }; scheduleSave()
    }
    func preparedWasAcknowledged(_ item: PreparedChatMessage) -> Bool {
        selected?.id == item.threadID && rows.contains { $0.kind == "user" && $0.messageID == item.id && !$0.id.hasPrefix("pending:") }
    }
    func reconcilePreparedAcknowledgements(workspace: WorkspaceModel? = nil) {
        let acknowledgedItems = prepared.filter { preparedWasAcknowledged($0) }
        let acknowledged = Set(acknowledgedItems.map(\.id))
        guard !acknowledged.isEmpty else { return }
        for item in acknowledgedItems { workspace?.consumeAnnotationReferences(item.annotationReferences ?? []) }
        prepared.removeAll { acknowledged.contains($0.id) }; scheduleSave()
    }
    func steerPrepared(_ id: String, using gateway: GalleryModel, workspace: WorkspaceModel? = nil) async {
        guard !sending, let item = preparedForThread.first(where: { $0.id == id }) else { return }
        if preparedWasAcknowledged(item) {
            reconcilePreparedAcknowledgements(workspace: workspace); return
        }
        guard supportsSteering else { error = "Cet assistant ne permet pas d’intervenir pendant sa réponse. Le message reste en attente."; return }
        guard (!item.attempted || item.attemptedMode == "steer"), running || item.attemptedMode == "steer" else { return }
        let accepted = await intervene(item.text, using: gateway, requestID: item.id, files: item.files, retry: item.attemptedMode == "steer") {
            self.markPreparedTransmitting(item.id, mode: "steer")
        }
        if accepted || preparedWasAcknowledged(item) {
            workspace?.consumeAnnotationReferences(item.annotationReferences ?? [])
            prepared.removeAll { $0.id == id }; scheduleSave()
        }
    }
    func deliverPrepared(using gateway: GalleryModel, automatic: Bool = false, workspace: WorkspaceModel? = nil) async {
        reconcilePreparedAcknowledgements(workspace: workspace)
        guard !running, !sending, let item = preparedForThread.first, item.attemptedMode != "steer",
              (!automatic || (!item.attempted && !pausedQueues.contains(item.threadID))) else { return }
        if !automatic { pausedQueues.remove(item.threadID); scheduleSave() }
        let oldModel = model, oldEffort = effort
        model = item.model; effort = item.effort
        // A second try keeps the permission of the first one.
        let settled = item.permissionModeAtTransmission.flatMap(ChatPermissionMode.init(rawValue:))
        let accepted = await send(item.text, using: gateway, explicitFiles: item.files, requestID: item.id, permissionOverride: settled) {
            self.markPreparedTransmitting(item.id, mode: "send", permission: self.permissionForPrepared(item))
        }
        if selected?.id == item.threadID { model = oldModel; effort = oldEffort }
        if accepted || preparedWasAcknowledged(item) {
            workspace?.consumeAnnotationReferences(item.annotationReferences ?? [])
            prepared.removeAll { $0.id == item.id }; scheduleSave()
        }
    }
    func intervene(_ text: String, using gateway: GalleryModel, requestID: String, files: [GalleryArtifact] = [], retry: Bool = false, onWillTransmit: (() -> Void)? = nil) async -> Bool {
        guard !isPreview, (running || retry), !sending, let thread = selected,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty else { return false }
        guard supportsSteering else { error = "Cet assistant ne permet pas d’intervenir pendant sa réponse. Ajoute le message à la suite."; return false }
        sending = true; error = nil; defer { sending = false }
        do {
            let fileIDs = try await prepareTransmission(files, using: gateway, thread: thread.id, request: requestID)
            onWillTransmit?()
            let data = try await gateway.chatRequest(["send"], body: ["threadId":thread.id,"prompt":text,
                "clientRequestId":requestID,"clientMessageId":requestID,"mode":"steer", "fileIds":fileIDs])
            let result = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            guard result?["proxied"] as? Bool == true else { throw ChatError.notSent }
            AtelierTheme.confirmation(); return true
        } catch { self.error = error.localizedDescription; return false }
    }
}
