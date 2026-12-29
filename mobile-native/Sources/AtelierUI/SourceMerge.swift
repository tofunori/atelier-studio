import Foundation

/// Puts together what was written here and what changed on the Mac, from the
/// version both came from. Nothing of either is ever dropped: where both
/// rewrote the same words, the two wordings stay, one after the other.
enum SourceMerge {
    struct Result: Equatable, Sendable {
        var text: String
        /// Passages that came from each side.
        var mine: Int
        var theirs: Int
        /// Passages where both wordings were kept.
        var doubled: Int
    }

    /// `keepsBoth: false` gives the last word to `mine` where the two meet.
    static func merge(base: String, mine: String, theirs: String, keepsBoth: Bool = true) -> Result {
        if mine == theirs { return Result(text: mine, mine: 0, theirs: 0, doubled: 0) }
        let whole = pieces(lines(base), lines(mine), lines(theirs))
        var result = Result(text: "", mine: 0, theirs: 0, doubled: 0)
        for piece in whole {
            switch piece {
            case .same(let words): result.text += words.joined()
            case .mine(let words): result.text += words.joined(); result.mine += 1
            case .theirs(let words): result.text += words.joined(); result.theirs += 1
            case .both(let old, let here, let there):
                result.mine += 1; result.theirs += 1
                if here == there { result.text += here.joined(); continue }
                // The same line, but often not the same words of it.
                let inside = pieces(words(old.joined()), words(here.joined()), words(there.joined()))
                if inside.contains(where: { if case .both(_, let a, let b) = $0 { a != b } else { false } }) {
                    let first = here.joined(), second = there.joined()
                    guard keepsBoth else { result.text += first; continue }
                    result.text += first + (first.isEmpty || second.isEmpty || first.hasSuffix("\n") ? "" : "\n") + second
                    // An empty side was a deletion: the other wording is what remains.
                    if !first.isEmpty && !second.isEmpty { result.doubled += 1 }
                } else {
                    for part in inside {
                        switch part { case .same(let words), .mine(let words), .theirs(let words), .both(_, let words, _): result.text += words.joined() }
                    }
                }
            }
        }
        return result
    }

    /// The words one wording loses and those it gains.
    static func compare(_ before: String, _ after: String) -> [WordEdit.Run] {
        let old = words(before), new = words(after), kept = matches(old, new)
        var runs: [WordEdit.Run] = [], j = 0
        func add(_ kind: WordEdit.Run.Kind, _ text: String) {
            if let last = runs.last, last.kind == kind { runs[runs.count - 1].text += text } else { runs.append(.init(kind: kind, text: text)) }
        }
        for i in old.indices {
            guard let next = kept[i] else { add(.removed, old[i]); continue }
            while j < next { add(.added, new[j]); j += 1 }
            add(.same, new[j]); j += 1
        }
        while j < new.count { add(.added, new[j]); j += 1 }
        return runs
    }

    private enum Piece { case same([String]), mine([String]), theirs([String]), both([String], [String], [String]) }

    /// Classic three-way: what neither touched holds the text together.
    private static func pieces(_ base: [String], _ mine: [String], _ theirs: [String]) -> [Piece] {
        let here = matches(base, mine), there = matches(base, theirs)
        var result: [Piece] = [], i = 0, a = 0, b = 0
        func close(_ base: ArraySlice<String>, _ mine: ArraySlice<String>, _ theirs: ArraySlice<String>) {
            let old = Array(base), left = Array(mine), right = Array(theirs)
            if old.isEmpty && left.isEmpty && right.isEmpty { return }
            if left == old { if right != old { result.append(.theirs(right)) } else { result.append(.same(old)) } }
            else if right == old { result.append(.mine(left)) }
            else { result.append(.both(old, left, right)) }
        }
        while true {
            // The next line both still have.
            var next = i
            while next < base.count, here[next] == nil || there[next] == nil { next += 1 }
            guard next < base.count, let x = here[next], let y = there[next] else {
                close(base[i...], mine[a...], theirs[b...]); return result
            }
            close(base[i..<next], mine[a..<x], theirs[b..<y])
            var run: [String] = []
            i = next; a = x; b = y
            while i < base.count, here[i] == a, there[i] == b { run.append(base[i]); i += 1; a += 1; b += 1 }
            result.append(.same(run))
        }
    }
    /// Where each element of `old` is found again in `new`.
    private static func matches(_ old: [String], _ new: [String]) -> [Int?] {
        var removed = Set<Int>(), added = Set<Int>()
        for change in new.difference(from: old) {
            switch change { case .remove(let offset, _, _): removed.insert(offset); case .insert(let offset, _, _): added.insert(offset) }
        }
        var result = [Int?](repeating: nil, count: old.count), j = 0
        for i in old.indices where !removed.contains(i) {
            while added.contains(j) { j += 1 }
            result[i] = j; j += 1
        }
        return result
    }
    /// Lines with their own ending: nothing is lost when they are joined again.
    static func lines(_ text: String) -> [String] {
        var result: [String] = [], start = text.startIndex
        while start < text.endIndex {
            let end = text[start...].firstIndex(where: \.isNewline).map { text.index(after: $0) } ?? text.endIndex
            result.append(String(text[start..<end])); start = end
        }
        return result
    }
    static func words(_ text: String) -> [String] {
        var result: [String] = [], current = "", spaces = false
        for character in text {
            let space = character.isWhitespace
            if !current.isEmpty, space != spaces { result.append(current); current = "" }
            current.append(character); spaces = space
        }
        if !current.isEmpty { result.append(current) }
        return result
    }
}

extension WorkspaceModel {
    /// The three texts of a file that changed on both sides.
    var twoVersions: (base: String, mine: String, theirs: String)? {
        guard sourceAvailable, currentDocumentUpdate?.conflict == true, let theirs = pendingRemoteSources[documentID] else { return nil }
        return (originalSources[documentID] ?? source, source, theirs)
    }
    /// Settles the two versions with `text` and writes it on the Mac. What was
    /// written here stays recoverable.
    func keepVersion(_ text: String) async {
        guard let versions = twoVersions else { return }
        let id = documentID
        recoveredDrafts[id] = versions.mine
        comparisonSources[id] = versions.mine
        // The Mac's version is what this one replaces, and what it is checked against.
        originalSources[id] = versions.theirs
        pendingRemoteSources[id] = nil; documentUpdates[id] = nil
        documentReview = nil; documentReviewSessions[id] = nil
        remoteDocumentChanged = false
        selection = nil; source = text
        updateDocumentBytes(Data(text.utf8))
        saveCurrentDocument(); scheduleDocumentResume()
        if documentDirty { await saveDocument() }
    }
}
