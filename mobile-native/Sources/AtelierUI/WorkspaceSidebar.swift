import SwiftUI

struct ConversationProjectGroup: Identifiable {
    let id: String
    let name: String
    let threads: [RemoteChatModel.Thread]

    static let unavailableID = "__unavailable_projects__"
    @MainActor static func groups(threads: [RemoteChatModel.Thread], projects: [GalleryModel.Project], query: String) -> [Self] {
        // A chat without a project works in a folder of its own: it stays a free chat.
        let folders = Set(projects.filter(\.isWorkFolder).map(\.id)), projects = projects.filter { !$0.isWorkFolder }
        let names = Dictionary(projects.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
        let grouped = Dictionary(grouping: threads) { thread in
            guard let id = thread.projectId, !id.isEmpty, !folders.contains(id) else { return "" }
            return names[id] == nil ? unavailableID : id
        }
        var result = grouped.compactMap { id, threads -> Self? in
            let name = id.isEmpty ? "Discussions libres" : id == unavailableID ? "Anciens projets" : names[id] ?? ""
            let matches = threads.filter { query.isEmpty || name.localizedStandardContains(query) || $0.title.localizedStandardContains(query) }
                .sorted { ($0.lastActivity ?? .distantPast, $0.id) > ($1.lastActivity ?? .distantPast, $1.id) }
            return matches.isEmpty ? nil : Self(id: id, name: name, threads: matches)
        }
        if query.isEmpty {
            for project in projects where grouped[project.id] == nil {
                result.append(Self(id: project.id, name: project.name, threads: []))
            }
        }
        return result.sorted { $0.id.isEmpty ? false : $1.id.isEmpty ? true : $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
}

/// The column of the iPad, as on the Mac: what waits, the places, then the
/// projects and their chats. Only the ground says what is open.
struct WorkspaceSidebar: View {
    let workspace: WorkspaceModel
    /// The projects whose older chats are shown too.
    @State private var whole: Set<String> = []
    @State private var renaming: RemoteChatModel.Thread?
    @State private var moving: RemoteChatModel.Thread?

    private var preferences: SidebarProjectPreferences { workspace.sidebarPreferences }
    private var groups: [ConversationProjectGroup] {
        let threads = workspace.chat.conversationThreads.filter { $0.parentId == nil && !workspace.chatPreferences.isArchived($0) }
        return ConversationProjectGroup.groups(threads: threads, projects: workspace.gallery.projects, query: "")
    }
    private func unfolded(among groups: [ConversationProjectGroup]) -> Set<String> {
        preferences.settings.unfolded ?? Set([workspace.chat.selected?.projectId ?? groups.first?.id].compactMap { $0 })
    }

    var body: some View {
        let waiting = workspace.feed().waiting
        let asking = Set(waiting.compactMap { $0.thread?.conversationID })
        let all = groups, shown = preferences.visible(all)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 2) {
                places(waiting: waiting.count)
                if !shown.isEmpty {
                    SectionTitle("Projets")
                        .padding(.horizontal, -8)
                    ForEach(shown) { section($0, asking: asking, unfolded: unfolded(among: shown)) }
                    reach(of: all, shown: shown.count)
                }
            }
            .padding(.horizontal, 8).padding(.bottom, 24)
        }
        .background(AtelierTheme.sidebar.ignoresSafeArea())
        .navigationTitle("Atelier").toolbarTitleDisplayMode(.inlineLarge)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Réglages", systemImage: "switch.2") { leave { workspace.open(.settings(.main)) } }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button("Nouveau chat", systemImage: "square.and.pencil") { leave { workspace.newChatRequested = true } }
                    .keyboardShortcut("n", modifiers: .command)
            }
        }
        .modifier(ChatChanges(workspace: workspace, renaming: $renaming, moving: $moving))
        .onChange(of: workspace.chat.selected?.conversationID) { _, _ in
            guard let project = workspace.chat.selected.map({ $0.projectId ?? "" }), var open = preferences.settings.unfolded,
                  open.insert(project).inserted else { return }
            preferences.settings.unfolded = open
        }
    }
    /// The column steps aside once a place is chosen, where it covers the chat.
    private func leave(_ action: () -> Void) { action(); workspace.sidebarRequested = false }

    // MARK: Places

    @ViewBuilder private func places(waiting: Int) -> some View {
        let running = workspace.home.calculations.runs.filter(\.live).count
        place("À traiter", "tray", count: waiting, selected: workspace.pad?.talk == .home) { workspace.select(.home) }
        place("Galerie", "square.grid.2x2") { workspace.select(.files) }
        place("Bibliothèque", "books.vertical") { workspace.library.shelf = .library; workspace.select(.articles) }
        place("Surlignés", "highlighter") { workspace.library.shelf = .marks; workspace.select(.articles) }
        place("Calculs", "gauge.with.needle", count: running) { workspace.open(.calculations) }
    }
    private func place(_ title: String, _ symbol: String, count: Int = 0, selected: Bool = false, action: @escaping () -> Void) -> some View {
        Button { leave(action) } label: {
            HStack(spacing: 12) {
                Image(systemName: symbol).font(.system(size: 18)).foregroundStyle(AtelierTheme.text2).frame(width: 28)
                Text(title).foregroundStyle(AtelierTheme.text)
                Spacer(minLength: 8)
                if count > 0 { Text("\(count)").font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit() }
            }
            .modifier(ColumnRow(selected: selected))
        }
        .buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
    }

    // MARK: Projects

    private func section(_ group: ConversationProjectGroup, asking: Set<String>, unfolded: Set<String>) -> some View {
        let open = unfolded.contains(group.id)
        let threads = whole.contains(group.id) ? group.threads : Array(group.threads.prefix(6))
        let loudest = group.threads.map { workspace.signal(of: $0, waiting: asking) }.max() ?? .quiet
        return Group {
            Button {
                var next = unfolded
                if open { next.remove(group.id) } else { next.insert(group.id); preferences.markOpened(group.id) }
                preferences.settings.unfolded = next
            } label: {
                HStack(spacing: 12) {
                    ProjectTile(letters: workspace.symbol(for: group.id)).frame(width: 28)
                    Text(group.name).foregroundStyle(AtelierTheme.text).lineLimit(1)
                    Spacer(minLength: 8)
                    // Folded, a project speaks for its chats.
                    if !open { ChatSignalMark(signal: loudest) }
                }
                .modifier(ColumnRow(selected: false))
            }
            .buttonStyle(.plain).accessibilityValue(open ? "Déplié" : "Replié")
            .contextMenu { if !group.id.isEmpty { projectMenu(group) } }
            if open {
                ForEach(threads) { chat($0, signal: workspace.signal(of: $0, waiting: asking)) }
                if group.threads.isEmpty { quiet("Aucun chat") }
                if group.threads.count > threads.count {
                    Button { whole.insert(group.id) } label: { quiet("Voir les \(group.threads.count) chats") }.buttonStyle(.plain)
                }
            }
        }
    }
    private func quiet(_ text: String) -> some View {
        Text(text).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).padding(.leading, 40).modifier(ColumnRow(selected: false))
    }
    @ViewBuilder private func projectMenu(_ group: ConversationProjectGroup) -> some View {
        let pinned = preferences.settings.pinned.contains(group.id)
        Button("Nouveau chat ici", systemImage: "square.and.pencil") { leave { workspace.startNewChat(text: "", files: [], project: group.id) } }
        Button("Voir ses fichiers", systemImage: "folder") { leave { workspace.gallery.selectedProject = group.id; workspace.select(.files) } }
        Button(pinned ? "Désépingler" : "Épingler", systemImage: pinned ? "pin.slash" : "pin") { preferences.setPinned(group.id, !pinned) }
        Button("Retirer de la liste", systemImage: "eye.slash") { preferences.setHidden(group.id, true) }
    }
    /// Older projects, one touch away.
    @ViewBuilder private func reach(of groups: [ConversationProjectGroup], shown: Int) -> some View {
        let reachable = groups.filter { $0.id != ConversationProjectGroup.unavailableID && !preferences.settings.hidden.contains($0.id) }.count
        if !preferences.settings.recentOnly || reachable > shown {
            Button { preferences.settings.recentOnly.toggle() } label: { quiet(preferences.settings.recentOnly ? "Tous les projets" : "Projets récents seulement") }
                .buttonStyle(.plain)
        }
    }

    // MARK: Chats

    private func chat(_ thread: RemoteChatModel.Thread, signal: WorkspaceModel.ChatSignal) -> some View {
        let selected = workspace.pad?.talk == .chat && workspace.chat.selected?.conversationID == thread.conversationID
        return Button { leave { workspace.openChat(thread) } } label: {
            HStack(spacing: 8) {
                Text(thread.title).foregroundStyle(AtelierTheme.text).lineLimit(1)
                Spacer(minLength: 4)
                if signal == .quiet {
                    if let date = thread.lastActivity { Text(AtelierText.moment(date)).font(.footnote).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit() }
                } else { ChatSignalMark(signal: signal) }
            }
            .padding(.leading, 40).modifier(ColumnRow(selected: selected))
        }
        .buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
        .contextMenu { ChatActions(workspace: workspace, thread: thread, renaming: $renaming, moving: $moving) }
    }
}

/// One line of the column; its ground alone says it is open.
private struct ColumnRow: ViewModifier {
    let selected: Bool
    func body(content: Content) -> some View {
        content
            .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background { if selected { RoundedRectangle(cornerRadius: 12, style: .continuous).fill(AtelierTheme.fill) } }
            .contentShape(Rectangle())
            .contentShape(.hoverEffect, RoundedRectangle(cornerRadius: 12, style: .continuous)).hoverEffect(.highlight)
    }
}

/// The dot or the ring of a chat, nothing when it is quiet.
struct ChatSignalMark: View {
    let signal: WorkspaceModel.ChatSignal
    var body: some View {
        switch signal {
        case .waiting: SignalDot(kind: .waiting)
        case .working: WorkRing(side: 15).accessibilityLabel("En cours")
        case .unread: SignalDot(kind: .unread)
        case .failed: SignalDot(kind: .failed)
        case .quiet: EmptyView()
        }
    }
}

/// What a long press on a chat offers, wherever the chat is listed.
struct ChatActions: View {
    let workspace: WorkspaceModel
    let thread: RemoteChatModel.Thread
    @Binding var renaming: RemoteChatModel.Thread?
    @Binding var moving: RemoteChatModel.Thread?
    var body: some View {
        let id = thread.conversationID, preferences = workspace.chatPreferences
        let pinned = preferences.settings.pinned.contains(id), unread = preferences.isUnread(thread)
        Button(pinned ? "Désépingler" : "Épingler", systemImage: pinned ? "pin.slash" : "pin") { preferences.setPinned(id, !pinned) }
        Button("Renommer", systemImage: "pencil") { renaming = thread }
        Button(unread ? "Marquer comme lu" : "Marquer comme non lu", systemImage: unread ? "envelope.open" : "envelope.badge") {
            if unread { preferences.markRead(id) } else { preferences.markUnread(thread) }
        }
        Button("Changer de projet", systemImage: "folder") { moving = thread }
        Button("Archiver", systemImage: "archivebox") { preferences.archive(id) }
    }
}

/// A new name or another project for a chat of the list.
struct ChatChanges: ViewModifier {
    let workspace: WorkspaceModel
    @Binding var renaming: RemoteChatModel.Thread?
    @Binding var moving: RemoteChatModel.Thread?
    @State private var title = ""
    func body(content: Content) -> some View {
        content
            .onChange(of: renaming?.id) { _, _ in title = renaming?.title ?? "" }
            .alert("Renommer le chat", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { thread in
                TextField("Titre", text: $title)
                Button("Annuler", role: .cancel) {}
                Button("Renommer") { workspace.rename(thread, to: title) }
                    .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .sheet(item: $moving) { thread in
                ProjectPicker(workspace: workspace, selection: thread.projectId ?? "") { workspace.move(thread, to: $0) }
            }
    }
}
