import SwiftUI

/// The home screen: what waits for an answer, what is running, the latest chats.
struct HomeView: View {
    @Bindable var workspace: WorkspaceModel
    let showSettings: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var renaming: RemoteChatModel.Thread?
    @State private var newTitle = ""
    @State private var moving: RemoteChatModel.Thread?

    private var home: HomeModel { workspace.home }
    private var asleep: Bool { home.reach == .asleep || workspace.chat.connection == .associationRequired }

    var body: some View {
        let feed = workspace.feed(project: home.project, limit: home.showsAll ? .max : 12)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ScreenTitle("Accueil") {
                    Button(action: showSettings) {
                        Image(systemName: "switch.2").font(.system(size: 19)).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .foregroundStyle(AtelierTheme.text).accessibilityLabel("Réglages")
                }
                if workspace.paired {
                    if asleep { MacAsleepNotice(workspace: workspace) }
                    if asleep { waitingForMac } else { waiting(feed.waiting) }
                    if feed.waiting.isEmpty || asleep { resume(nothingWaits: !asleep) }
                    if !asleep { working(feed.working) }
                    recent(feed.recent)
                }
            }
            .padding(.bottom, 24)
            .animation(reduceMotion ? nil : .smooth(duration: 0.18), value: feed.waiting.map(\.id))
        }
        .background(AtelierTheme.background)
        .refreshable { await home.refresh(workspace, everything: true) }
        .alert("Renommer le chat", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { thread in
            TextField("Titre", text: $newTitle)
            Button("Annuler", role: .cancel) {}
            Button("Renommer") { workspace.rename(thread, to: newTitle) }
                .disabled(newTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .sheet(item: $moving) { thread in
            ProjectPicker(workspace: workspace, selection: thread.projectId ?? "") { workspace.move(thread, to: $0) }
        }
    }

    // MARK: À traiter

    @ViewBuilder private func waiting(_ items: [HomeFeed.Waiting]) -> some View {
        if !items.isEmpty {
            SectionTitle("À traiter") { Text("\(items.count)") }
            VStack(spacing: 0) {
                let opened = items.first(where: { $0.id == home.opened })?.id ?? items.first(where: \.asks)?.id
                ForEach(items) { item in
                    if item.id != items.first?.id {
                        Rectangle().fill(AtelierTheme.separator).frame(height: 1).padding(.leading, 55)
                    }
                    WaitingRow(item: item, expanded: item.id == opened, workspace: workspace) { home.opened = item.id }
                }
            }
            .padding(.vertical, 4)
            .background(AtelierTheme.card, in: RoundedRectangle(cornerRadius: AtelierTheme.panelRadius, style: .continuous))
            .shadow(color: AtelierTheme.shadow, radius: 10, y: 3)
            .padding(.horizontal, 8)
        }
    }

    // MARK: En cours

    @ViewBuilder private func working(_ threads: [RemoteChatModel.Thread]) -> some View {
        let runs = home.calculations.runs.filter { !$0.finished }
        let failed = home.calculations.runs.first { $0.state == "failed" && $0.endedRecently }
        if !threads.isEmpty || !runs.isEmpty || failed != nil {
            SectionTitle("En cours") { Button("Calculs") { workspace.open(.calculations) }.buttonStyle(.plain) }
            ForEach(threads) { thread in
                Button { workspace.openChat(thread) } label: {
                    ListRow(title: thread.title, detail: thread.attention?.step?.line ?? "Réfléchit") {
                        ProjectTile(letters: workspace.symbol(for: thread.projectId))
                    } trailing: { WorkRing() }
                }
                .buttonStyle(.atelierRow).contextMenu { chatMenu(thread) }
            }
            ForEach(runs.prefix(3)) { run in
                Button { workspace.open(.calculations) } label: {
                    ListRow(title: run.title, detail: run.homeLine()) {
                        ProjectTile(letters: run.project.flatMap { workspace.projectSymbols[$0] ?? ProjectSymbols.candidates($0).first })
                    } trailing: {
                        if let fraction = run.progress?.fraction { ProgressRing(fraction: fraction) } else { WorkRing() }
                    }
                }.buttonStyle(.atelierRow)
            }
            if let failed {
                Button { workspace.open(.calculations) } label: {
                    ListRow(title: failed.title, detail: "\(failed.location), arrêté") {
                        ProjectTile(letters: failed.project.flatMap { workspace.projectSymbols[$0] ?? ProjectSymbols.candidates($0).first })
                    } trailing: { SignalDot(kind: .failed) }
                }.buttonStyle(.atelierRow)
            }
        }
    }

    // MARK: Reprendre

    /// Nothing waits, or the Mac sleeps: the documents already on the phone.
    @ViewBuilder private func resume(nothingWaits: Bool) -> some View {
        if nothingWaits && home.reach == .live {
            VStack(alignment: .leading, spacing: 3) {
                Text("Rien ne t’attend").font(.title3.weight(.semibold)).foregroundStyle(AtelierTheme.text)
                if let last = workspace.chat.threads.compactMap(\.repliedAt).max() {
                    Text("Dernière réponse " + (Calendar.current.isDateInToday(last) ? "à " : "") + AtelierText.moment(last) + ".")
                        .font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
                }
            }
            .padding(.horizontal, AtelierTheme.margin).padding(.top, 20).padding(.bottom, 8)
        }
        let kept = workspace.keptDocuments
        if !kept.isEmpty {
            SectionTitle(nothingWaits ? "Reprendre" : "Gardés sur l’iPhone")
            ForEach(kept) { document in
                Button { workspace.reopen(document) } label: {
                    ListRow(title: document.title, detail: document.detail) {
                        Image(systemName: document.symbol).font(.system(size: 19)).foregroundStyle(AtelierTheme.text2).frame(width: 30)
                    } trailing: { EmptyView() }
                }.buttonStyle(.atelierRow)
            }
        }
    }
    @ViewBuilder private var waitingForMac: some View {
        let groups = Dictionary(grouping: workspace.chat.prepared, by: \.threadID)
        let threads = workspace.chat.threads.filter { groups[$0.id] != nil }
        if !threads.isEmpty {
            SectionTitle("En attente du Mac")
            ForEach(threads) { thread in
                Button { workspace.openChat(thread) } label: {
                    ListRow(title: thread.title, detail: AtelierText.count(groups[thread.id]?.count ?? 0, "message prêt à partir", "messages prêts à partir")) {
                        ProjectTile(letters: workspace.symbol(for: thread.projectId))
                    } trailing: { Image(systemName: "clock") }
                }.buttonStyle(.atelierRow)
            }
        }
    }

    // MARK: Chats récents

    @ViewBuilder private func recent(_ threads: [RemoteChatModel.Thread]) -> some View {
        SectionTitle("Chats récents") {
            if workspace.gallery.projects.count > 1 {
                Menu {
                    Picker("Projet", selection: $workspace.home.project) {
                        Text("Tous les projets").tag(String?.none)
                        ForEach(workspace.gallery.projects) { Text($0.name).tag(String?.some($0.id)) }
                        Text("Sans projet").tag(String?.some(""))
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(home.project.map { workspace.project(named: $0) ?? "Sans projet" } ?? "Tous les projets").lineLimit(1)
                        Image(systemName: "chevron.down").font(.caption2.weight(.semibold))
                    }
                }.buttonStyle(.plain)
            }
        }
        ForEach(threads) { thread in
            ChatListRow(thread: thread, workspace: workspace)
                .contextMenu { chatMenu(thread) }
        }
        if threads.isEmpty {
            Text(workspace.chat.threads.isEmpty && home.reach == .unknown ? "Lecture des chats…" : "Aucun chat ici.")
                .font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
                .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 12)
        } else if !home.showsAll && threads.count >= 12 {
            Button("Tous les chats") { home.showsAll = true }
                .font(.subheadline.weight(.medium)).foregroundStyle(AtelierTheme.text2).buttonStyle(.plain)
                .padding(.horizontal, AtelierTheme.margin).frame(minHeight: 48)
        }
    }
    @ViewBuilder private func chatMenu(_ thread: RemoteChatModel.Thread) -> some View {
        let id = thread.conversationID, preferences = workspace.chatPreferences
        let pinned = preferences.settings.pinned.contains(id), unread = preferences.isUnread(thread)
        Button(pinned ? "Désépingler" : "Épingler", systemImage: pinned ? "pin.slash" : "pin") { preferences.setPinned(id, !pinned) }
        Button("Renommer", systemImage: "pencil") { newTitle = thread.title; renaming = thread }
        Button(unread ? "Marquer comme lu" : "Marquer comme non lu", systemImage: unread ? "envelope.open" : "envelope.badge") {
            if unread { preferences.markRead(id) } else { preferences.markUnread(thread) }
        }
        Button("Changer de projet", systemImage: "folder") { moving = thread }
        Button("Archiver", systemImage: "archivebox") { preferences.archive(id) }
    }
}

/// The large title of a tab, and the one thing that goes with it.
struct ScreenTitle<Trailing: View>: View {
    let title: String
    @ViewBuilder var trailing: Trailing
    init(_ title: String, @ViewBuilder trailing: () -> Trailing) { self.title = title; self.trailing = trailing() }
    var body: some View {
        HStack(alignment: .center) {
            Text(title).font(.title.weight(.semibold)).kerning(-0.5).foregroundStyle(AtelierTheme.text)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 12)
            trailing.buttonStyle(.plain)
        }
        .padding(.leading, AtelierTheme.margin).padding(.trailing, 10).frame(minHeight: 60)
    }
}

/// One chat in a list: where it lives, its latest answer, and unread or when.
struct ChatListRow: View {
    let thread: RemoteChatModel.Thread
    let workspace: WorkspaceModel
    var body: some View {
        let unread = workspace.chatPreferences.isUnread(thread)
        let pinned = workspace.chatPreferences.settings.pinned.contains(thread.conversationID)
        Button { workspace.openChat(thread) } label: {
            ListRow(title: thread.title, detail: thread.attention?.failure ?? thread.attention?.excerpt, emphasized: unread) {
                ProjectTile(letters: workspace.symbol(for: thread.projectId))
            } trailing: {
                HStack(spacing: 8) {
                    if pinned { Image(systemName: "pin").font(.caption).foregroundStyle(AtelierTheme.tertiaryText).accessibilityLabel("Épinglé") }
                    if unread { SignalDot(kind: thread.attention?.failure == nil ? .unread : .failed) }
                    else if let date = thread.lastActivity { Text(AtelierText.moment(date)) }
                }
            }
        }
        .buttonStyle(.atelierRow)
        .accessibilityIdentifier("chat-" + thread.id)
    }
}

/// One line of « À traiter »; the open one can be answered in place.
private struct WaitingRow: View {
    let item: HomeFeed.Waiting
    let expanded: Bool
    let workspace: WorkspaceModel
    let open: () -> Void

    private var title: String {
        if case .review(let review) = item.kind { return review.name }
        return item.thread?.title ?? "Chat"
    }
    private var detail: String {
        switch item.kind {
        case .request(let request): request.summary
        case .paused: "Attend ta consigne"
        case .review(let review): review.words
        }
    }
    private var projectID: String? {
        if case .review(let review) = item.kind { return review.projectId }
        return item.thread?.projectId
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                switch item.kind {
                case .request: if expanded { showChat() } else { open() }
                case .paused: showChat()
                case .review(let review): workspace.openReview(review)
                }
            } label: {
                HStack(spacing: 13) {
                    ProjectTile(letters: workspace.symbol(for: projectID))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(title).font(.body.weight(expanded ? .medium : .regular)).foregroundStyle(AtelierTheme.text)
                        if !expanded { Text(detail).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText) }
                    }.lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                    SignalDot(kind: .waiting)
                }
                .padding(.horizontal, 12).padding(.vertical, 9).frame(minHeight: expanded ? 48 : 58)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(expanded ? "Ouvre le chat" : "")
            if expanded, case .request(let request) = item.kind, let thread = item.thread {
                RequestView(request: request, assistant: workspace.assistant(thread.provider),
                            busy: workspace.home.answering.contains(request.requestId),
                            failure: workspace.home.failures[request.requestId], compact: true) { response in
                    Task { await workspace.home.respond(request, in: thread, with: response, workspace: workspace) }
                }
                .padding(.leading, 55).padding(.trailing, 12).padding(.bottom, 12)
                .transition(.opacity)
            }
        }
    }
    private func showChat() { if let thread = item.thread { workspace.openChat(thread) } }
}

/// The Mac does not answer: what still works, and since when.
struct MacAsleepNotice: View {
    let workspace: WorkspaceModel
    var body: some View {
        let expired = workspace.chat.connection == .associationRequired
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: expired ? "link" : "moon.zzz").foregroundStyle(AtelierTheme.text2)
            VStack(alignment: .leading, spacing: 3) {
                Text(expired ? "Association à refaire" : "Ton Mac dort").font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text)
                Text(expired ? "Le Mac ne reconnaît plus cet iPhone. Tes brouillons et tes notes sont gardés." : news)
                    .font(.subheadline).foregroundStyle(AtelierTheme.text2).fixedSize(horizontal: false, vertical: true)
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(14)
        .background(AtelierTheme.control, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .padding(.horizontal, 12).padding(.top, 8)
        .accessibilityElement(children: .combine)
    }
    private var news: String {
        let rest = "Tu peux lire et annoter ; tes messages partiront à son réveil."
        guard let date = workspace.home.seenAt else { return rest }
        let today = Calendar.current.isDateInToday(date)
        return "Dernières nouvelles " + (today ? "à " : "") + AtelierText.moment(date) + ". " + rest
    }
}

/// Projects, with what is not in one.
struct ProjectPicker: View {
    let workspace: WorkspaceModel
    let selection: String
    let choose: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        SheetFrame("Projet") {
            VStack(spacing: 0) {
                ForEach(workspace.gallery.projects) { project in row(project.name, id: project.id, letters: workspace.projectSymbols[project.name]) }
                row("Sans projet", id: "", letters: nil)
            }
        }
        .presentationDetents([.medium, .large])
    }
    private func row(_ name: String, id: String, letters: String?) -> some View {
        Button { choose(id); dismiss() } label: {
            ListRow(title: name) { ProjectTile(letters: letters) } trailing: {
                if id == selection { Image(systemName: "checkmark").foregroundStyle(AtelierTheme.text) }
            }
        }
        .buttonStyle(.atelierRow).accessibilityAddTraits(id == selection ? .isSelected : [])
    }
}

/// The head of a sheet: a round close button and a centred title.
struct SheetBar<Trailing: View>: View {
    let title: String
    var back: (() -> Void)?
    @ViewBuilder var trailing: Trailing
    @Environment(\.dismiss) private var dismiss
    init(_ title: String, back: (() -> Void)? = nil, @ViewBuilder trailing: () -> Trailing) { self.title = title; self.back = back; self.trailing = trailing() }
    var body: some View {
        ZStack {
            Text(title).font(.body.weight(.semibold)).foregroundStyle(AtelierTheme.text).lineLimit(1).truncationMode(.middle)
                .padding(.horizontal, 58).accessibilityAddTraits(.isHeader)
            HStack {
                if let back { RoundGlassButton("Retour", symbol: "chevron.left", action: back) }
                else { RoundGlassButton("Fermer", symbol: "xmark") { dismiss() } }
                Spacer()
                trailing
            }
        }
        .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 8)
    }
}

/// Every sheet of the app: its head, and its content that slides under it.
struct SheetFrame<Content: View, Trailing: View>: View {
    let title: String
    /// A page inside the sheet goes back; the first one closes it.
    var back: (() -> Void)?
    @ViewBuilder var trailing: Trailing
    @ViewBuilder var content: Content
    init(_ title: String, back: (() -> Void)? = nil, @ViewBuilder content: () -> Content, @ViewBuilder trailing: () -> Trailing) {
        self.title = title; self.back = back; self.content = content(); self.trailing = trailing()
    }
    var body: some View {
        VStack(spacing: 0) {
            SheetBar(title, back: back) { trailing }
            ScrollView { content.frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, 24) }
                .scrollBounceBehavior(.basedOnSize)
        }
        .background(AtelierTheme.background)
        .presentationCornerRadius(36)
        .presentationBackground(AtelierTheme.background)
    }
}
extension SheetFrame where Trailing == EmptyView {
    init(_ title: String, @ViewBuilder content: () -> Content) { self.init(title, content: content) { EmptyView() } }
}
