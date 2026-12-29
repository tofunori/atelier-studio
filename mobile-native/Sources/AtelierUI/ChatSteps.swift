import SwiftUI

/// One thing the assistant did, in a line: « Lu fig3.py », « python fig3.py ».
/// What it changed or printed opens under it, at its real size.
struct ChatStep: Identifiable, Equatable {
    enum State { case running, done, failed, stopped }
    struct Counts: Equatable { var added: Int; var removed: Int }
    enum Detail: Equatable {
        case none
        case thought(String)
        case changes([RemoteFileChange])
        case output(command: String?, text: String)
    }
    let id: String
    var kind: ToolWords.Kind
    var symbol: String
    var title: String
    var note: String? = nil
    var counts: Counts? = nil
    var state = State.done
    var detail = Detail.none
    /// The file a step is about, to join a tool and what it changed.
    var subject = ""
    var startedAt: Date? = nil
    var opens: Bool { detail != .none }

    init(row: RemoteChatModel.Row, turnRunning: Bool) {
        let presentation = ChatActivityPresentation(row: row, turnRunning: turnRunning)
        id = row.id; kind = .other; symbol = "wrench.and.screwdriver"; title = ""
        state = presentation.failed ? .failed : presentation.inProgress ? .running : presentation.interrupted ? .stopped : .done
        startedAt = row.at.map { Date(timeIntervalSince1970: Double($0) / 1000) }
        switch row.kind {
        case "interaction": answer(row)
        case "thinking": thought(row.text)
        case "edit": edited(row)
        default: tool(row)
        }
        if note == nil, state == .failed { note = "échec" }
        if note == nil, state == .stopped { note = "arrêté" }
        if note == nil, state != .running, let seconds = Self.seconds(row), seconds >= 1 { note = AtelierText.duration(seconds) }
    }
    /// The assistant is at work and has not said on what.
    static func waiting(since: Date?, after id: String) -> ChatStep {
        var step = ChatStep(row: .init(id: "waiting:" + id, kind: "thinking", text: "", turn: ""), turnRunning: true)
        step.state = .running; step.startedAt = since
        return step
    }

    private mutating func thought(_ text: String) {
        kind = .think; symbol = "sparkle"; title = "Réflexion"
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !words.isEmpty { detail = .thought(words) }
    }
    private mutating func answer(_ row: RemoteChatModel.Row) {
        kind = .message
        let about = row.request?.summary ?? row.text
        let reply = (row.request?.answerSummary ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let refused = reply.lowercased().hasPrefix("refus")
        if row.request?.isApproval ?? row.approval {
            symbol = refused ? "xmark" : "checkmark"
            title = (row.request?.state == "expired" ? "Resté sans réponse : " : refused ? "Refusé : " : "Autorisé : ") + about
        } else {
            symbol = "text.bubble"
            title = reply.isEmpty ? about : about + " " + reply
        }
        if row.request?.state == "expired" { state = .stopped; note = "" }
        if let block = row.request?.block { detail = .output(command: nil, text: block) }
    }
    private mutating func edited(_ row: RemoteChatModel.Row) {
        kind = .edit; symbol = "pencil"
        let names = row.changes.map { ($0.path as NSString).lastPathComponent }
        subject = names.first ?? ""
        title = names.count > 1 ? "Modifié \(names.count) fichiers" : names.first.map { "Modifié " + $0 } ?? "Modification"
        take(row.changes)
    }
    /// What changed, and by how much.
    mutating func take(_ changes: [RemoteFileChange]) {
        let known = changes.filter { $0.before != nil || $0.after != nil || $0.unified != nil }
        guard !known.isEmpty else { return }
        detail = .changes(known)
        let total = known.reduce(into: Counts(added: 0, removed: 0)) { sum, change in
            let counts = DiffBlock.counts(change.lines)
            sum.added += counts.added; sum.removed += counts.removed
        }
        counts = total.added + total.removed > 0 ? total : nil
    }
    private mutating func tool(_ row: RemoteChatModel.Row) {
        let fields = row.toolFields ?? [:]
        let said = row.text == row.toolName || ["tool", "tool_update", "edit"].contains(row.text) ? nil : row.text
        switch row.toolName {
        case "__steered": symbol = "arrow.turn.up.right"; title = "Consigne ajoutée"; kind = .message; return
        case "__session-restored": symbol = "arrow.counterclockwise"; title = "Chat repris avec son historique"; return
        case "__session-cleared": symbol = "square.and.pencil"; title = "Reparti sur une page vide"; return
        case "__compacted": symbol = "arrow.down.right.and.arrow.up.left"; title = "Début du chat résumé"; return
        case "__notice": symbol = "info.circle"; title = fields["detail"] ?? said ?? "Avis"; return
        case "__waiting": symbol = "clock"; kind = .wait; title = fields["detail"] ?? "Attente"; return
        case "__thinking", "__thinking-step":
            kind = .think; symbol = "sparkle"; title = Self.plain(fields["detail"] ?? said ?? "Réflexion"); return
        default: break
        }
        let words = ToolWords(name: row.toolName.isEmpty ? row.text : row.toolName, title: said, detail: fields["detail"],
                              input: fields["input"] ?? fields["arguments"] ?? fields["command"].map { Self.command($0) })
        kind = words.kind; symbol = words.symbol; subject = words.subject
        title = state == .running ? words.present : words.past
        let output = [fields["output"], fields["result"]].compactMap { $0 }.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        if let change = Self.change(in: fields["input"] ?? fields["arguments"], id: row.id) { take([change]) }
        else {
            let command = [.command, .python].contains(words.kind) && words.words != nil && !words.subject.isEmpty ? words.subject : nil
            // A file that was read is one touch away; its text says nothing here.
            if state == .failed || ![.read, .image].contains(words.kind), !output.isEmpty || command != nil {
                detail = .output(command: command, text: AtelierText.homePaths(Self.withoutColours(output)))
            }
        }
        if state == .failed, output.isEmpty, let said { detail = .output(command: nil, text: said) }
    }

    // MARK: The list

    /// The steps of one group, a tool joined to the change it made.
    static func make(_ rows: [RemoteChatModel.Row], running: Bool) -> [ChatStep] {
        var steps: [ChatStep] = []
        for row in rows where row.kind != "interaction" || row.resolved {
            let step = ChatStep(row: row, turnRunning: running)
            if row.kind == "edit", row.changes.count == 1,
               let index = steps.suffix(6).indices.last(where: { [.edit, .write].contains(steps[$0].kind) && steps[$0].subject == step.subject }) {
                if case .changes = steps[index].detail { continue }
                steps[index].take(row.changes); continue
            }
            // A thought that only announces the next one is not a step.
            if step.kind == .think, step.detail == .none, step.title == "Réflexion", step.state != .running { continue }
            steps.append(step)
        }
        return steps
    }
    /// « Lu 4 fichiers, modifié 2, lancé 3 commandes ».
    static func summary(_ steps: [ChatStep]) -> String {
        func count(_ kinds: [ToolWords.Kind]) -> Int { steps.count { kinds.contains($0.kind) } }
        let read = count([.read]), edited = count([.edit, .write]), ran = count([.command, .python]), searched = count([.search, .web])
        var parts: [String] = []
        if read > 0 { parts.append("lu " + AtelierText.count(read, "fichier", "fichiers")) }
        if edited > 0 { parts.append("modifié " + (read > 0 ? "\(edited)" : AtelierText.count(edited, "fichier", "fichiers"))) }
        if ran > 0 { parts.append("lancé " + AtelierText.count(ran, "commande", "commandes")) }
        if searched > 0, parts.count < 3 { parts.append("cherché \(searched) fois") }
        let text = parts.prefix(3).joined(separator: ", ")
        return text.isEmpty ? AtelierText.count(steps.count, "étape", "étapes") : text.prefix(1).uppercased() + text.dropFirst()
    }

    private static func seconds(_ row: RemoteChatModel.Row) -> TimeInterval? {
        if let text = row.toolFields?["durationMs"], let value = Double(text) { return value / 1000 }
        guard let start = row.at, let end = row.endedAt, end > start else { return nil }
        return Double(end - start) / 1000
    }
    private static func command(_ text: String) -> String {
        (try? JSONSerialization.data(withJSONObject: ["command": text])).map { String(decoding: $0, as: UTF8.self) } ?? text
    }
    /// The change an editing tool asked for, when its input says it.
    private static func change(in input: String?, id: String) -> RemoteFileChange? {
        guard let data = input?.data(using: .utf8), let fields = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        let path = fields["file_path"] as? String ?? fields["path"] as? String ?? fields["filePath"] as? String ?? ""
        if let after = fields["new_string"] as? String ?? fields["newString"] as? String {
            return RemoteFileChange(id: id, path: path, before: fields["old_string"] as? String ?? fields["oldString"] as? String ?? "", after: after)
        }
        if let edits = fields["edits"] as? [[String: Any]], !edits.isEmpty {
            func whole(_ key: String) -> String { edits.compactMap { $0[key] as? String }.joined(separator: "\n") }
            return RemoteFileChange(id: id, path: path, before: whole("old_string"), after: whole("new_string"))
        }
        return nil
    }
    private static func withoutColours(_ text: String) -> String {
        text.replacingOccurrences(of: "\u{1B}\\[[0-9;?]*[A-Za-z]", with: "", options: .regularExpression)
    }
    private static func plain(_ text: String) -> String {
        text.replacingOccurrences(of: "**", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

extension RemoteFileChange {
    var name: String { (path as NSString).lastPathComponent }
    var lines: [DiffBlock.Line] {
        if let unified, !unified.isEmpty { return DiffBlock.lines(unified: unified) }
        return DiffBlock.lines(before: before ?? "", after: after ?? "")
    }
}

/// What the assistant did between two paragraphs. A long list folds once done;
/// while it runs, only its end shows.
struct ChatStepsView: View {
    let rows: [RemoteChatModel.Row]
    let active: Bool
    let workspace: WorkspaceModel
    let id: String
    var onInspect: () -> Void = {}
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private static let foldsAfter = 6, shownWhileRunning = 4

    private var key: String { "\(workspace.chat.selected?.id ?? ""):\(id)" }
    private func isOpen(_ name: String) -> Bool { workspace.chat.activityDisclosure[name] ?? false }
    private func toggle(_ name: String) {
        onInspect()
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { workspace.chat.activityDisclosure[name] = !isOpen(name) }
    }
    private var steps: [ChatStep] {
        var steps = ChatStep.make(rows, running: active)
        let asks = rows.contains { $0.kind == "interaction" && !$0.resolved }
        if active, !asks, steps.last?.state != .running {
            let since = rows.last.flatMap { $0.endedAt ?? $0.at }.map { Date(timeIntervalSince1970: Double($0) / 1000) }
            steps.append(.waiting(since: since, after: id))
        }
        return steps
    }
    var body: some View {
        let steps = steps
        let folds = active ? steps.count > Self.shownWhileRunning + 1 : steps.count > Self.foldsAfter
        let hidden = !folds || isOpen(key) ? 0 : active ? steps.count - Self.shownWhileRunning : steps.count
        VStack(alignment: .leading, spacing: 0) {
            if folds {
                Button { toggle(key) } label: {
                    line(symbol: isOpen(key) ? "chevron.down" : "chevron.right",
                         title: active ? AtelierText.count(steps.count - Self.shownWhileRunning, "étape avant", "étapes avant") : ChatStep.summary(steps),
                         note: active ? nil : failures(steps), first: true, colour: AtelierTheme.secondaryText)
                }
                .buttonStyle(.plain).accessibilityValue(isOpen(key) ? "Déplié" : "Replié")
                .accessibilityIdentifier("chat.steps.fold")
            }
            ForEach(Array(steps.enumerated()).dropFirst(hidden), id: \.element.id) { index, step in
                row(step, first: index == 0 && !folds)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }
    private func failures(_ steps: [ChatStep]) -> String? {
        let count = steps.count { $0.state == .failed }
        return count > 0 ? AtelierText.count(count, "échec", "échecs") : nil
    }
    @ViewBuilder private func row(_ step: ChatStep, first: Bool) -> some View {
        let name = key + ":" + step.id
        VStack(alignment: .leading, spacing: 0) {
            if step.state == .running {
                running(step, first: first)
            } else if step.opens {
                Button { toggle(name) } label: { done(step, first: first, open: isOpen(name)) }
                    .buttonStyle(.plain).accessibilityValue(isOpen(name) ? "Déplié" : "Replié")
                if isOpen(name) { StepDetail(step: step, workspace: workspace).padding(.leading, 28).padding(.top, 2).padding(.bottom, 8).transition(.opacity) }
            } else {
                done(step, first: first, open: false)
            }
        }
    }
    private func done(_ step: ChatStep, first: Bool, open: Bool) -> some View {
        line(symbol: step.state == .failed ? "exclamationmark.circle" : step.symbol, title: step.title, note: step.note, counts: step.counts,
             first: first, colour: step.state == .failed ? AtelierTheme.red : open ? AtelierTheme.text2 : AtelierTheme.secondaryText)
    }
    private func line(symbol: String, title: String, note: String?, counts: ChatStep.Counts? = nil, first: Bool, colour: Color) -> some View {
        HStack(spacing: 11) {
            Image(systemName: symbol).font(.system(size: 14)).frame(width: 17)
                .overlay(alignment: .top) { if !first { StepLink() } }
            Text(title).lineLimit(1).truncationMode(.tail)
            if let counts { CountsLabel(counts: counts) }
            if let note, !note.isEmpty {
                Text(note).foregroundStyle(colour == AtelierTheme.red ? colour : AtelierTheme.tertiaryText).monospacedDigit().lineLimit(1).fixedSize()
            }
        }
        .font(.subheadline).foregroundStyle(colour)
        .frame(maxWidth: .infinity, minHeight: 34, alignment: .leading).contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
    private func running(_ step: ChatStep, first: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 11) {
                WorkRing(side: 17).overlay(alignment: .top) { if !first { StepLink() } }
                Text(step.title).lineLimit(1)
                if let start = step.startedAt { ElapsedLabel(since: start) }
            }
            .font(.subheadline).foregroundStyle(AtelierTheme.text2).frame(minHeight: 34)
            if case .thought(let text) = step.detail { ThoughtTail(text: text).padding(.leading, 28) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("chat.steps.running")
    }
}

/// The thin line that joins a step to the one above.
private struct StepLink: View {
    var body: some View { Rectangle().fill(AtelierTheme.controlStrong).frame(width: 1, height: 10).offset(y: -13).accessibilityHidden(true) }
}

struct CountsLabel: View {
    let counts: ChatStep.Counts
    var body: some View {
        HStack(spacing: 5) {
            if counts.added > 0 { Text("+\(counts.added)").foregroundStyle(AtelierTheme.green) }
            if counts.removed > 0 { Text("−\(counts.removed)").foregroundStyle(AtelierTheme.red) }
        }
        .monospacedDigit().lineLimit(1).fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(counts.added) ajoutées, \(counts.removed) retirées")
    }
}

/// Seconds that pass, from one second on.
struct ElapsedLabel: View {
    let since: Date
    var body: some View {
        TimelineView(.periodic(from: since, by: 1)) { context in
            let seconds = context.date.timeIntervalSince(since)
            Text(seconds >= 1 ? AtelierText.duration(seconds) : "").monospacedDigit().foregroundStyle(AtelierTheme.tertiaryText)
        }
    }
}

/// The last three lines of a thought being written.
private struct ThoughtTail: View {
    let text: String
    @ScaledMetric(relativeTo: .subheadline) private var height: CGFloat = 62
    var body: some View {
        Text(PlainMarkdown.inline(String(text.suffix(420)).replacingOccurrences(of: "\n\n", with: "\n")))
            .font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .frame(height: height, alignment: .bottom).clipped()
            .mask(LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: UnitPoint(x: 0.5, y: 0.6)))
            .accessibilityHidden(true)
    }
}

private struct StepDetail: View {
    let step: ChatStep
    let workspace: WorkspaceModel
    var body: some View {
        switch step.detail {
        case .none: EmptyView()
        case .thought(let text):
            PlainMarkdown(text).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
        case .changes(let changes):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(changes) { change in
                    if changes.count > 1 { Text(change.name).font(.footnote).foregroundStyle(AtelierTheme.secondaryText) }
                    DiffBlock(lines: change.lines)
                }
            }
        case .output(let command, let text):
            VStack(alignment: .leading, spacing: 6) {
                if let command { CommandBlock(text: command, limit: 8) }
                if !text.isEmpty { CommandBlock(text: text, limit: 14) }
            }
        }
    }
}
