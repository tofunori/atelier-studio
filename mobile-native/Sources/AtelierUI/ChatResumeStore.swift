import Foundation
import CryptoKit

struct SendAttempt: Codable, Sendable { var requestID: String; var fingerprint: String }

struct ChatSettings: Codable, Sendable {
    var model: String
    var effort: String
    var permissionMode: String? = nil
}
struct ChatBookmark: Codable, Sendable {
    var rowID: String?
    var followsTail = true
    var offsetY: Double?
    var contentHeight: Double?
    var rowOffsetY: Double? = nil
}
/// One conversation only; preserve its event ledger together with rows so replay stays idempotent.
struct ChatTranscriptSnapshot: Codable, Sendable {
    var threadID: String
    var rows: [RemoteChatModel.Row]
    var seen: Set<String>
    var liveRows: [String: String]
    var completedTurns: Set<String>
    var failedTurns: Set<String>
    var activeTurns: Set<String>
    var interactionStates: [String: String]
    var running: Bool
    var historyCursor: ChatHistoryCursor? = nil
    var snapshotOnly: Bool? = nil
}

struct ChatResumeSnapshot: Codable, Sendable {
    var version = 1
    var selected: RemoteChatModel.Thread?
    var pendingAttachments: [GalleryArtifact]?
    var drafts: [String: String] = [:]
    var quotes: [String: RemoteChatModel.Quote] = [:]
    var attachments: [String: [GalleryArtifact]] = [:]
    var settings: [String: ChatSettings] = [:]
    var bookmarks: [String: ChatBookmark] = [:]
    var galleryProjectID = ""
    var historyFiles: [String: [String: [GalleryArtifact]]] = [:]
    var prepared: [PreparedChatMessage]?
    var pins: [String: [String]]?
    var sendAttempts: [String: SendAttempt]?
    var pausedQueues: [String]?
    var globalPermissionMode: String? = nil
    /// The chats in « Mode plan ».
    var planning: [String]? = nil
    /// Highest journal sequence applied per thread: a resumed phone asks the
    /// gateway only for what it is missing instead of re-downloading everything.
    var lastSequences: [String: Int]? = nil
    var transcript: ChatTranscriptSnapshot? = nil
}

actor ChatResumeStore {
    let directory: URL
    /// The attachments of the last save and the names of their contents: a
    /// draft saved at each pause must not read every one of them again.
    private var named: [String: (bytes: Data, name: String)] = [:]
    init(directory: URL) { self.directory = directory }
    static func live() -> ChatResumeStore {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return ChatResumeStore(directory: base.appendingPathComponent("ChatResume", isDirectory: true))
    }
    private static func isAttachmentName(_ name: String) -> Bool {
        name.utf8.count == 68 && name.hasSuffix(".bin") &&
            name.utf8.prefix(64).allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
    private static func isRegularFile(_ file: URL) throws -> Bool {
        let values = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        return values.isRegularFile == true && values.isSymbolicLink != true
    }
    /// The same buffer, most of the time: nothing to compare then.
    private static func same(_ one: Data, _ other: Data) -> Bool {
        guard one.count == other.count else { return false }
        let shared = one.withUnsafeBytes { left in other.withUnsafeBytes { right in left.baseAddress == right.baseAddress } }
        return shared || one == other
    }
    func load() throws -> ChatResumeSnapshot? {
        let file = directory.appendingPathComponent("session.json")
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        var snapshot = try JSONDecoder().decode(ChatResumeSnapshot.self, from: Data(contentsOf: file))
        guard snapshot.version == 1 else { throw CocoaError(.fileReadUnknown) }
        // One copy-on-write buffer per private blob, shared even across threads
        // and the retry queue. The store itself retains no bytes after load.
        var buffers: [String: Data] = [:]
        func restore(_ items: [GalleryArtifact]) throws -> [GalleryArtifact] {
            try items.map { item in
                guard let name = item.storedDataName else { return item }
                var copy = item
                if let shared = buffers[name] {
                    copy.data = shared
                } else {
                    guard Self.isAttachmentName(name) else { throw CocoaError(.fileReadInvalidFileName) }
                    let url = directory.appendingPathComponent(name)
                    guard try Self.isRegularFile(url) else { throw CocoaError(.fileReadInvalidFileName) }
                    // These files are immutable. Saving a new version writes a
                    // different name, then unlinks the old one after commit.
                    let bytes = try Data(contentsOf: url, options: .mappedIfSafe)
                    buffers[name] = bytes
                    copy.data = bytes
                }
                return copy
            }
        }
        snapshot.pendingAttachments = try restore(snapshot.pendingAttachments ?? [])
        for key in snapshot.attachments.keys { snapshot.attachments[key] = try restore(snapshot.attachments[key] ?? []) }
        for thread in snapshot.historyFiles.keys {
            for message in snapshot.historyFiles[thread]?.keys.map({$0}) ?? [] {
                let items = snapshot.historyFiles[thread]?[message] ?? []
                snapshot.historyFiles[thread]?[message] = try restore(items)
            }
        }
        for index in snapshot.prepared?.indices ?? 0..<0 {
            let files = snapshot.prepared?[index].files ?? []
            snapshot.prepared?[index].files = try restore(files)
        }
        return snapshot
    }
    func save(_ source: ChatResumeSnapshot) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: directory, withIntermediateDirectories: true,
                               attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var snapshot = source
        var retained: Set<String> = []
        // An attachment can be in several drafts or sent messages. Reuse a
        // digest only for identical bytes, never on the file ID alone.
        var archived: [String: (bytes: Data, name: String)] = [:]
        let before = named
        func archive(_ items: [GalleryArtifact]) throws -> [GalleryArtifact] {
            try items.map { item in
                var copy = item
                if let data = item.data {
                    let key = item.storedDataName ?? item.id.uuidString
                    if let previous = archived[key], previous.bytes == data {
                        copy.storedDataName = previous.name
                    } else {
                        let name = before[key].flatMap { Self.same($0.bytes, data) ? $0.name : nil }
                            ?? SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() + ".bin"
                        let file = directory.appendingPathComponent(name)
                        if fm.fileExists(atPath: file.path) {
                            guard try Self.isRegularFile(file) else { throw CocoaError(.fileReadInvalidFileName) }
                        } else {
                            try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                        }
                        archived[key] = (data, name)
                        copy.storedDataName = name
                    }
                    copy.data = nil
                }
                if let name = copy.storedDataName {
                    guard Self.isAttachmentName(name) else { throw CocoaError(.fileReadInvalidFileName) }
                    retained.insert(name)
                }
                return copy
            }
        }
        snapshot.pendingAttachments = try archive(snapshot.pendingAttachments ?? [])
        for key in snapshot.attachments.keys { snapshot.attachments[key] = try archive(snapshot.attachments[key] ?? []) }
        for thread in snapshot.historyFiles.keys {
            for message in snapshot.historyFiles[thread]?.keys.map({$0}) ?? [] {
                let items = snapshot.historyFiles[thread]?[message] ?? []
                snapshot.historyFiles[thread]?[message] = try archive(items)
            }
        }
        for index in snapshot.prepared?.indices ?? 0..<0 {
            let files = snapshot.prepared?[index].files ?? []
            snapshot.prepared?[index].files = try archive(files)
        }
        // Only those still in use are kept in memory, where the chat already holds them.
        named = archived
        try JSONEncoder().encode(snapshot).write(to: directory.appendingPathComponent("session.json"), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        // Only unreferenced files owned by this store are removed after the atomic save.
        for file in try fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) {
            let name = file.lastPathComponent
            guard Self.isAttachmentName(name), !retained.contains(name),
                  (try? Self.isRegularFile(file)) == true else { continue }
            try? fm.removeItem(at: file)
        }
    }
}
