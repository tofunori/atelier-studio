import SwiftUI

/// What a message must know about the messages around it. The list works it out:
/// a row never reads the transcript, so writing an answer redraws only that answer.
struct ChatRowPlace: Equatable {
    /// The last text of its turn: the answer itself, not a remark on the way.
    var concludes = true
    /// The latest answer keeps its actions in sight.
    var latest = false
    var running = false
    /// What this answer changed on the Mac.
    var files: [ChangedFile] = []
}

/// A file an answer changed, with everything it changed in it.
struct ChangedFile: Identifiable, Equatable {
    let path: String
    var changes: [RemoteFileChange] = []
    var counts = ChatStep.Counts(added: 0, removed: 0)
    var id: String { path }
    var name: String { (path as NSString).lastPathComponent }

    static func make(_ rows: [RemoteChatModel.Row]) -> [ChangedFile] {
        var files: [ChangedFile] = []
        for step in ChatStep.make(rows.filter { ChatTimelineItem.activityKinds.contains($0.kind) }, running: false) where step.state != .failed {
            guard case .changes(let changes) = step.detail else { continue }
            for change in changes where !change.path.isEmpty {
                let path = AtelierText.homePaths(change.path), counts = DiffBlock.counts(change.lines)
                let index = files.firstIndex { $0.path == path } ?? files.endIndex
                if index == files.endIndex { files.append(ChangedFile(path: path)) }
                files[index].changes.append(change)
                files[index].counts.added += counts.added
                files[index].counts.removed += counts.removed
            }
        }
        return files
    }
}

struct ChatMessageRow: View {
    let row: RemoteChatModel.Row
    let workspace: WorkspaceModel
    var place = ChatRowPlace()
    var body: some View {
        switch row.kind {
        case "user": AskedMessage(row: row, workspace: workspace)
        case "error": FailedMessage(row: row, workspace: workspace, latest: place.latest)
        default: AnsweredMessage(row: row, workspace: workspace, place: place)
        }
    }
}

extension RemoteChatModel {
    private func pinName(_ row: Row) -> String { row.eventID ?? row.id }
    func isPinned(_ row: Row) -> Bool { pins[selected?.id ?? ""]?.contains(pinName(row)) == true }
    func togglePin(_ row: Row) {
        guard let id = selected?.id else { return }
        if isPinned(row) { pins[id]?.removeAll { $0 == pinName(row) } } else { pins[id, default: []].append(pinName(row)) }
        scheduleSave()
    }
}

private struct PinnedMark: View {
    var body: some View {
        Label("Épinglé", systemImage: "pin").font(.footnote).foregroundStyle(AtelierTheme.secondaryText)
    }
}

// MARK: Asked

/// The user's message: a bubble on the right. A long touch opens what can be done with it.
private struct AskedMessage: View {
    let row: RemoteChatModel.Row
    let workspace: WorkspaceModel
    @State private var editing: MessageEditDraft?
    @State private var selecting = false
    @State private var expanded = false
    @State private var passage: AskedText.Passage?
    var body: some View {
        let chat = workspace.chat
        let text = chat.editablePrompt(for: row), files = chat.files(for: row)
        VStack(alignment: .trailing, spacing: 8) {
            if let editing {
                InlineMessageEditor(draft: editing, workspace: workspace) { self.editing = nil }
                    .padding(14)
                    .background(AtelierTheme.control, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            } else {
                if !files.isEmpty { ChatHistoryFiles(items: files, workspace: workspace) }
                if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { bubble(text) }
                if chat.isPinned(row) { PinnedMark() }
                MessageVersionPicker(row: row, workspace: workspace)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, editing == nil ? 48 : 0)
        .sheet(isPresented: $selecting) { PassageSheet(text: text) { chat.quotePassage($0, from: row.id) } }
        .sheet(item: $passage) { shown in
            PassageSheet(title: "Passage cité", note: shown.source, text: shown.text) { chat.quotePassage($0, from: row.id) }
        }
    }
    private func bubble(_ text: String) -> some View {
        MessageBubble(asked: AskedText(text), expanded: $expanded) { passage = $0 }
            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 20, style: .continuous))
            .contextMenu { menu(text) }
            .accessibilityIdentifier("chat.asked")
    }
    @ViewBuilder private func menu(_ text: String) -> some View {
        let chat = workspace.chat
        if !row.id.hasPrefix("pending:") {
            Button("Modifier et renvoyer", systemImage: "pencil") { editing = chat.prepareRevision(row) }
                .disabled(chat.running || chat.sending)
            Button("Reprendre dans un nouveau chat", systemImage: "square.and.pencil") {
                workspace.startNewChat(text: text, files: chat.files(for: row))
            }
        }
        Button("Copier", systemImage: "doc.on.doc") { UIPasteboard.general.string = text }
        Button("Sélectionner un passage", systemImage: "text.cursor") { selecting = true }
        Button(chat.isPinned(row) ? "Désépingler" : "Épingler", systemImage: chat.isPinned(row) ? "pin.slash" : "pin") { chat.togglePin(row) }
    }
}

/// The bubble alone, shared with the messages that still wait to leave.
struct MessageBubble: View {
    let asked: AskedText
    @Binding var expanded: Bool
    var showPassage: ((AskedText.Passage) -> Void)? = nil
    @AppStorage("atelier.textSize") private var textSize = "standard"
    @ScaledMetric(relativeTo: .body) private var fontSize: CGFloat = 17
    private static let folded = 14
    /// A round of notes shows its first ones, like a long text its first lines.
    private static let foldedPassages = 4
    private var long: Bool {
        asked.passages.count > Self.foldedPassages || Self.isLong(asked.words) || asked.passages.contains { Self.isLong($0.note) }
    }
    private static func isLong(_ text: String) -> Bool { text.count > 700 || text.count(where: { $0 == "\n" }) >= folded }
    private var shown: [AskedText.Passage] { expanded ? asked.passages : Array(asked.passages.prefix(Self.foldedPassages)) }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if asked.quoteFirst { passages }
            said(asked.words)
            if !asked.quoteFirst { passages }
            if long {
                Button(expanded ? "Replier" : "Afficher en entier") { expanded.toggle() }
                    .font(.footnote.weight(.medium)).foregroundStyle(AtelierTheme.secondaryText).frame(minHeight: 28)
            }
        }
        .foregroundStyle(AtelierTheme.text)
        .padding(.horizontal, 15).padding(.vertical, 10)
        .background(AtelierTheme.control, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
    @ViewBuilder private var passages: some View {
        if !asked.passages.isEmpty {
            VStack(alignment: .leading, spacing: 14) {
                ForEach(shown) { passage in
                    VStack(alignment: .leading, spacing: 6) {
                        AskedPassage(passage: passage, open: showPassage.map { show in { show(passage) } })
                        said(passage.note)
                    }
                }
            }
            .padding(.top, !asked.quoteFirst && !asked.words.isEmpty ? 4 : 0)
        }
    }
    @ViewBuilder private func said(_ text: String) -> some View {
        if !text.isEmpty {
            Text(text).font(.system(size: fontSize * AtelierTheme.textScale(textSize))).lineSpacing(2)
                .lineLimit(expanded ? nil : Self.folded)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

// MARK: Answered

private struct AnsweredMessage: View {
    let row: RemoteChatModel.Row
    let workspace: WorkspaceModel
    let place: ChatRowPlace
    @State private var revealed = false
    @State private var selecting = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The answer is over: what it changed and what can be done with it show.
    private var settled: Bool { place.concludes && !place.running && !row.isStreaming }
    var body: some View {
        let chat = workspace.chat
        VStack(alignment: .leading, spacing: 10) {
            if chat.isPinned(row) { PinnedMark() }
            RichChatText(text: row.text, quoteTitle: "Citer", onTap: settled && !place.latest ? { reveal() } : nil) { chat.quotePassage($0, from: row.id) }
                .opacity(place.concludes ? 1 : 0.82)
            if settled, !place.files.isEmpty { ChangedFilesView(files: place.files, workspace: workspace) }
            if settled, place.latest || revealed {
                MessageActions(row: row, workspace: workspace) { selecting = true }.transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sheet(isPresented: $selecting) { PassageSheet(text: row.text) { chat.quotePassage($0, from: row.id) } }
    }
    private func reveal() { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.15)) { revealed.toggle() } }
}

private struct MessageActions: View {
    let row: RemoteChatModel.Row
    let workspace: WorkspaceModel
    let select: () -> Void
    @State private var copied = false
    var body: some View {
        let chat = workspace.chat, voice = NativeVoice.shared
        let speaking = voice.speaking == row.id
        HStack(spacing: 0) {
            action(copied ? "Copié" : "Copier", copied ? "checkmark" : "doc.on.doc") { UIPasteboard.general.string = row.text; copied = true }
            action("Citer", "text.quote") { chat.quotePassage(row.text, from: row.id) }
            action(speaking ? "Arrêter la lecture" : "Lire à voix haute", speaking ? "stop.circle" : "speaker.wave.2") {
                if speaking { voice.stopSpeaking() } else { voice.speak(row.text, id: row.id) }
            }
            Menu {
                Button("Refaire la réponse", systemImage: "arrow.clockwise") { Task { await chat.retry(row, workspace: workspace) } }
                    .disabled(chat.running || chat.sending)
                Button("Sélectionner un passage", systemImage: "text.cursor", action: select)
                Button(chat.isPinned(row) ? "Désépingler" : "Épingler", systemImage: chat.isPinned(row) ? "pin.slash" : "pin") { chat.togglePin(row) }
                ShareLink(item: row.text) { Label("Partager", systemImage: "square.and.arrow.up") }
            } label: { icon("ellipsis") }
                .accessibilityLabel("Autres actions")
            Spacer(minLength: 8)
            if let time = row.endedAt ?? row.at {
                Text(Self.words(Date(timeIntervalSince1970: Double(time) / 1000)))
                    .font(.footnote).monospacedDigit().foregroundStyle(AtelierTheme.tertiaryText)
            }
        }
        .foregroundStyle(AtelierTheme.secondaryText)
        .padding(.leading, -12)
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(2)); copied = false
        }
    }
    private func action(_ label: String, _ symbol: String, run: @escaping () -> Void) -> some View {
        Button(action: run) { icon(symbol) }.buttonStyle(.plain).accessibilityLabel(label)
    }
    private func icon(_ symbol: String) -> some View {
        Image(systemName: symbol).font(.system(size: 16)).frame(width: 42, height: 44).contentShape(Rectangle())
    }
    /// « 8:12 » today, « lun. 8:12 » before.
    private static func words(_ date: Date) -> String {
        Calendar.current.isDateInToday(date) ? AtelierText.clock(date) : AtelierText.moment(date) + ", " + AtelierText.clock(date)
    }
}

private struct FailedMessage: View {
    let row: RemoteChatModel.Row
    let workspace: WorkspaceModel
    let latest: Bool
    var body: some View {
        let chat = workspace.chat
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 11) {
                Image(systemName: "exclamationmark.circle").foregroundStyle(AtelierTheme.red).frame(width: 17)
                Text(row.text).foregroundStyle(AtelierTheme.text2).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .font(.callout)
            if latest {
                Button("Réessayer") { Task { await chat.retry(row, workspace: workspace) } }
                    .buttonStyle(.atelierSecondary).disabled(chat.running || chat.sending)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: Changed files

/// « 2 fichiers modifiés », each one touch away from what changed in it.
struct ChangedFilesView: View {
    let files: [ChangedFile]
    let workspace: WorkspaceModel
    var limit = 4
    @State private var shown: ChangedFile?
    @State private var all = false
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if files.count > 1 {
                Text("\(files.count) fichiers modifiés").font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).padding(.bottom, 2)
            }
            ForEach(all ? files[...] : files.prefix(limit)) { file in
                Button { shown = file } label: { ChangedFileLine(file: file) }.buttonStyle(.plain)
                    .accessibilityHint("Affiche ce qui a changé")
            }
            if files.count > limit, !all {
                Button("Voir les \(files.count - limit) autres") { all = true }
                    .font(.callout).foregroundStyle(AtelierTheme.secondaryText).frame(minHeight: 44)
            }
        }
        .sheet(item: $shown) { ChangedFileSheet(file: $0, workspace: workspace) }
    }
}

struct ChangedFileLine: View {
    let file: ChangedFile
    var body: some View {
        HStack(spacing: 11) {
            Image(systemName: GalleryArtifact(name: file.name).symbol).font(.system(size: 15)).frame(width: 17).foregroundStyle(AtelierTheme.secondaryText)
            Text(file.name).foregroundStyle(AtelierTheme.text).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 8)
            CountsLabel(counts: file.counts).font(.subheadline)
        }
        .font(.callout).frame(minHeight: 44).contentShape(Rectangle())
    }
}

struct ChangedFileSheet: View {
    let file: ChangedFile
    let workspace: WorkspaceModel
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        SheetFrame(file.name) {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    Text((file.path as NSString).deletingLastPathComponent).lineLimit(1).truncationMode(.head)
                    Spacer(minLength: 8)
                    CountsLabel(counts: file.counts)
                }
                .font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
                ForEach(file.changes) { DiffBlock(lines: $0.lines, limit: 60) }
                if let item = workspace.file(at: file.path) {
                    Button("Ouvrir le fichier") { dismiss(); Task { await workspace.openFile(item) } }.buttonStyle(.atelierSecondaryWide)
                }
            }
            .padding(.horizontal, AtelierTheme.margin).padding(.top, 6)
        }
        .presentationDetents([.medium, .large])
    }
}

extension WorkspaceModel {
    /// The project file behind a path of the Mac, when the list of files knows it.
    func file(at path: String) -> GalleryArtifact? {
        let name = (path as NSString).lastPathComponent
        let same = gallery.remoteItems.filter { $0.name == name }
        return same.first { !($0.folder ?? "").isEmpty && path.hasSuffix("/" + ($0.folder ?? "") + "/" + name) } ?? (same.count == 1 ? same[0] : nil)
    }
}

// MARK: Passages

/// A text to select from. What is chosen is quoted in the next message.
struct PassageSheet: View {
    var title = "Sélectionner un passage"
    var note: String? = nil
    let text: String
    let quote: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        SheetFrame(title) {
            VStack(alignment: .leading, spacing: 14) {
                if let note { Text(note).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText) }
                SelectableChatText(text: text, quoteTitle: "Citer") { quote($0); dismiss() }
            }
            .padding(.horizontal, AtelierTheme.margin).padding(.top, 6)
        } trailing: {
            RoundGlassButton("Copier", symbol: "doc.on.doc") { UIPasteboard.general.string = text }
        }
        .presentationDetents([.medium, .large])
    }
}
