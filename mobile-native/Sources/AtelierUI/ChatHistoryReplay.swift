import Foundation

/// The gateway establishes the generation. Advance only on a durable live
/// event with an identity that the gateway can verify after disconnection.
struct ChatHistoryCursor: Codable, Sendable, Equatable {
    let epoch: String
    let sequence: Int
    let eventID: String

    init?(_ raw: [String: Any]?) {
        guard let epoch = raw?["epoch"] as? String, !epoch.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let sequence = raw?["sequence"] as? Int, sequence > 0, sequence <= 9_007_199_254_740_991,
              let eventID = raw?["eventId"] as? String, !eventID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        self.epoch = epoch
        self.sequence = sequence
        self.eventID = eventID
    }

    func advanced(by meta: [String: Any]) -> Self {
        guard meta["durable"] as? Bool == true,
              let next = meta["sequence"] as? Int, next > sequence,
              let id = meta["eventId"] as? String else { return self }
        return Self(["epoch": epoch, "sequence": next, "eventId": id]) ?? self
    }

    var query: [URLQueryItem] {
        [URLQueryItem(name: "afterSequence", value: String(sequence)),
         URLQueryItem(name: "epoch", value: epoch),
         URLQueryItem(name: "eventId", value: eventID)]
    }
}

/// JSONSerialization returns immutable Foundation containers by default. The
/// decoded envelope is transferred once and only read on the main actor.
struct ChatHistoryEnvelope: @unchecked Sendable {
    let threadID: String?
    let events: [[String: Any]]
    /// A delta the gateway cannot serve completely has to be replaced by a snapshot.
    let complete: Bool
    let snapshotRequired: Bool
    let cursor: ChatHistoryCursor?
    // Explicit null is a native transcript. Missing is a legacy gateway.
    let snapshotOnly: Bool
    static func decode(_ data: Data) async throws -> Self {
        try await Task.detached(priority: .userInitiated) {
            guard let body = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let events = body["events"] as? [[String: Any]] else { throw CocoaError(.fileReadCorruptFile) }
            let cursor = ChatHistoryCursor(body["historyCursor"] as? [String: Any])
            return Self(threadID: body["threadId"] as? String, events: events,
                        complete: body["complete"] as? Bool ?? true,
                        snapshotRequired: body["snapshotRequired"] as? Bool ?? false,
                        cursor: cursor,
                        snapshotOnly: body["historyCursor"] != nil && cursor == nil)
        }.value
    }
}

/// Ephemeral index for a synchronous replay batch. Nothing is retained across
/// a suspension or a conversation switch. Removals rebuild shifted indices.
struct ChatReplayIndex {
    private(set) var count = 0
    var ids: [String: Int] = [:]
    var turns: [String: [Int]] = [:]
    var interactions: [Int] = []
    init(_ rows: [RemoteChatModel.Row]) { synchronize(rows) }
    mutating func synchronize(_ rows: [RemoteChatModel.Row]) {
        if rows.count < count { count = 0; ids.removeAll(keepingCapacity: true); turns.removeAll(keepingCapacity: true); interactions.removeAll(keepingCapacity: true) }
        for index in count..<rows.count {
            ids[rows[index].id] = index
            turns[rows[index].turn, default: []].append(index)
            if rows[index].kind == "interaction" { interactions.append(index) }
        }
        count = rows.count
    }
}
