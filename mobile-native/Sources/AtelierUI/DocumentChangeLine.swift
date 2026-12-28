import SwiftUI

struct DocumentChangeLine: Identifiable, Sendable {
    enum Kind: Sendable { case unchanged, added, removed }
    let id: Int
    let text: String
    let kind: Kind
    var oldLine: Int? = nil
    var newLine: Int? = nil

    static func compare(previous: String, current: String) -> [Self] {
        let old = previous.components(separatedBy: "\n")
        let new = current.components(separatedBy: "\n")
        guard previous != current else { return [] }
        // Bound diff work for very large sources; still expose both complete versions.
        guard old.count + new.count < 8000 else {
            return [.init(id: 0, text: previous, kind: .removed), .init(id: 1, text: current, kind: .added)]
        }
        let changes = new.difference(from: old)
        var removals = Set<Int>(), additions = Set<Int>()
        for change in changes {
            switch change {
            case .remove(let offset, _, _): removals.insert(offset)
            case .insert(let offset, _, _): additions.insert(offset)
            }
        }
        var result: [Self] = [], i = 0, j = 0
        func append(_ text: String, _ kind: Kind) {
            result.append(.init(id: result.count, text: text, kind: kind,
                                oldLine: kind == .added ? nil : i + 1,
                                newLine: kind == .removed ? nil : j + 1))
        }
        while i < old.count || j < new.count {
            if i < old.count && removals.contains(i) { append(old[i], .removed); i += 1 }
            else if j < new.count && additions.contains(j) { append(new[j], .added); j += 1 }
            else if j < new.count { append(new[j], .unchanged); i += 1; j += 1 }
            else { break }
        }
        return result
    }
}

struct DocumentChangeHunk: Identifiable, Sendable {
    let id: Int
    let lines: [DocumentChangeLine]
    let currentLine: Int

    static func group(_ lines: [DocumentChangeLine], context: Int = 2) -> [Self] {
        var windows: [Range<Int>] = []
        for index in lines.indices where lines[index].kind != .unchanged {
            let window = max(0, index - context)..<min(lines.count, index + context + 1)
            if let last = windows.last, last.upperBound >= window.lowerBound {
                windows[windows.count - 1] = last.lowerBound..<window.upperBound
            } else { windows.append(window) }
        }
        return windows.enumerated().map { offset, window in
            let slice = Array(lines[window])
            let changed = slice.first { $0.kind != .unchanged }
            let anchor = slice.first { $0.kind == .added }?.newLine
                ?? changed.flatMap { change in lines.dropFirst(change.id).first { $0.newLine != nil }?.newLine }
                ?? lines.last { $0.newLine != nil }?.newLine ?? 1
            return Self(id: offset, lines: slice, currentLine: anchor)
        }
    }
    var addedCount: Int { lines.filter { $0.kind == .added }.count }
    var removedCount: Int { lines.filter { $0.kind == .removed }.count }
}
