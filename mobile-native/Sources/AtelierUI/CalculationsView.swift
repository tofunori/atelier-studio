import SwiftUI

/// What runs, what is over, and why something stopped.
struct CalculationsView: View {
    let workspace: WorkspaceModel
    @State private var host = "all"
    @Environment(\.scenePhase) private var scenePhase
    private var model: CalculationsModel { workspace.home.calculations }
    private var active: Bool { workspace.shows(.calculations) && scenePhase == .active && !workspace.chat.isPreview }

    /// The machines one can tell apart. With one, there is nothing to choose.
    private var hosts: [String] {
        let seen = Set((model.snapshot?.runs ?? []).map(\.host)).union((model.snapshot?.errors ?? []).map(\.host))
        return ["mac", "nas", "narval"].filter(seen.contains)
    }
    private var runs: [CalculationRun] { host == "all" || !hosts.contains(host) ? model.runs : model.runs.filter { $0.host == host } }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if hosts.count > 1 {
                    ChipRow(items: [(value: "all", title: "Tous")] + hosts.map { (value: $0, title: CalculationRun.location($0)) }, selection: $host)
                        .accessibilityElement(children: .contain).accessibilityLabel("Machine")
                }
                if workspace.macSleeps { MacAsleepNotice(workspace: workspace) }
                else if let error = model.error { NoticeLine(text: error, action: ("Réessayer", { Task { await model.refresh(using: workspace.gallery) } })) }
                ForEach(silent, id: \.host) { NoticeLine(text: $0.words) }
                list
                if let date = model.snapshot?.observedAt.date {
                    Text("Relevé à " + AtelierText.clock(date)).font(.footnote).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit()
                        .frame(maxWidth: .infinity).padding(.vertical, 20)
                } else if model.error == nil && !workspace.macSleeps {
                    WorkRing(side: 24).frame(maxWidth: .infinity).padding(.top, 80)
                }
            }
            .padding(.top, 4)
        }
        .background(AtelierTheme.background)
        .navigationTitle("Calculs").navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.refresh(using: workspace.gallery) }
        .task(id: active) { await model.follow(while: active, using: workspace.gallery) }
    }
    private var silent: [CalculationSnapshot.HostError] {
        (model.snapshot?.errors ?? []).filter { host == "all" || $0.host == host }
    }
    @ViewBuilder private var list: some View {
        let running = runs.filter(\.live), over = runs.filter { !$0.live }
        if model.snapshot != nil && runs.isEmpty {
            EmptyNote(title: "Aucun calcul", detail: "Ceux des sept derniers jours apparaissent ici.").padding(.top, 60)
        }
        if !running.isEmpty {
            if !over.isEmpty { SectionTitle("En cours") }
            ForEach(running) { row($0) }
        }
        if !over.isEmpty {
            if !running.isEmpty { SectionTitle("Terminés") }
            ForEach(over) { row($0) }
        }
    }
    private func row(_ run: CalculationRun) -> some View {
        Button { workspace.open(.calculation(run.id)) } label: { RunRow(run: run) }.buttonStyle(.atelierRow)
    }
}

private struct RunRow: View {
    let run: CalculationRun
    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            ListRow(title: run.title, excerpt: line(at: context.date)) {} trailing: {
                if run.live {
                    HStack(spacing: 7) {
                        if let percent = run.percent { Text(percent).accessibilityHidden(true) }
                        RunSignal(run: run)
                    }
                } else if let end = run.endedAt?.date ?? run.lastActivityAt?.date { Text(AtelierText.moment(end)) }
            }
        }
    }
    private func line(at now: Date) -> AttributedString {
        var line = AttributedString(run.line(now: now))
        if run.failed { line.foregroundColor = AtelierTheme.red }
        return line
    }
}

/// How far it is: a ring that fills, one that turns, or a clock.
struct RunSignal: View {
    let run: CalculationRun
    var body: some View {
        if run.state == "queued" { Image(systemName: "clock").font(.system(size: 17)).foregroundStyle(AtelierTheme.secondaryText).accessibilityLabel("Dans la file") }
        else if let fraction = run.progress?.fraction { ProgressRing(fraction: fraction) }
        else { WorkRing() }
    }
}

/// One run: how far, what it says, and what to ask about it.
struct CalculationView: View {
    let workspace: WorkspaceModel
    let id: String
    @State private var log: CalculationLog?
    /// The last state seen: a run leaves the list seven days after its end.
    @State private var seen: CalculationRun?
    @State private var question = ""
    @State private var problem: String?
    @State private var copied = false
    @Environment(\.scenePhase) private var scenePhase
    private var model: CalculationsModel { workspace.home.calculations }
    private var run: CalculationRun? { model.runs.first { $0.id == id } ?? seen }
    private var active: Bool { workspace.shows(.calculations) && scenePhase == .active && !workspace.chat.isPreview }
    private var journal: [String] { CalculationLog.readable(log?.lines ?? run?.logTail ?? []) }

    var body: some View {
        Group {
            if let run { page(run) }
            else if model.snapshot == nil && model.error == nil { WorkRing(side: 24).frame(maxWidth: .infinity, maxHeight: .infinity) }
            else { EmptyNote(title: "Calcul introuvable", detail: "Il n’est plus dans la liste du Mac.").frame(maxHeight: .infinity) }
        }
        .background(AtelierTheme.background)
        .navigationTitle(run?.title ?? "Calcul").navigationBarTitleDisplayMode(.inline)
        .navigationSubtitle(run?.place ?? "")
        .toolbar { if let run { ToolbarItem(placement: .topBarTrailing) { actions(run) } } }
        .sensoryFeedback(.success, trigger: copied) { _, now in now }
        .onChange(of: model.snapshot?.observedAt, initial: true) { _, _ in if let found = model.runs.first(where: { $0.id == id }) { seen = found } }
        .task(id: active) { await model.follow(while: active, using: workspace.gallery) }
        .task(id: "\(active)-\(run?.state ?? "")") { await followJournal() }
    }
    private func page(_ run: CalculationRun) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                TimelineView(.periodic(from: .now, by: 15)) { context in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(run.headline).font(.largeTitle.weight(.semibold)).tracking(-0.6).monospacedDigit().foregroundStyle(AtelierTheme.text)
                        Text(run.subline(now: context.date)).foregroundStyle(AtelierTheme.secondaryText)
                    }
                    .accessibilityElement(children: .combine)
                }
                if let progress = run.progress, let fraction = progress.fraction, run.state != "completed" {
                    ProgressTrack(fraction: fraction, stopped: run.failed).padding(.top, 20)
                    Text(progress.counts).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit().padding(.top, 8)
                }
                if let problem, journal.isEmpty {
                    NoticeLine(text: problem).padding(.horizontal, -AtelierTheme.margin).padding(.top, 16)
                }
                if !journal.isEmpty {
                    Text("Journal").font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).padding(.top, 24).padding(.bottom, 8).accessibilityAddTraits(.isHeader)
                    JournalBlock(lines: journal)
                }
                facts(run)
            }
            .padding(.horizontal, AtelierTheme.margin).padding(.top, 12).padding(.bottom, 24)
            .frame(maxWidth: 720, alignment: .leading).frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await model.refresh(using: workspace.gallery); await readJournal() }
        .safeAreaInset(edge: .bottom, spacing: 0) { dock(run).atelierFoot() }
    }
    private func facts(_ run: CalculationRun) -> some View {
        VStack(spacing: 0) {
            if let start = run.startedAt?.date, run.state != "queued" { fact("Démarré", AtelierText.moment(start)) }
            if let end = run.endedAt?.date, !run.live { fact("Fini", AtelierText.moment(end)) }
            if let folder = run.workDir, !folder.isEmpty { fact("Dossier", AtelierText.homePaths(folder)) }
        }
        .padding(.top, 16)
    }
    private func fact(_ name: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 16) {
            Text(name).foregroundStyle(AtelierTheme.secondaryText)
            Text(value).foregroundStyle(AtelierTheme.text).monospacedDigit().lineLimit(2).truncationMode(.middle).multilineTextAlignment(.trailing)
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .font(.subheadline).frame(minHeight: 40).accessibilityElement(children: .combine)
    }
    private func actions(_ run: CalculationRun) -> some View {
        Menu("Autres actions", systemImage: "ellipsis") {
            if !journal.isEmpty { Button("Copier le journal", systemImage: "doc.on.doc") { copy(journal.joined(separator: "\n")) } }
            if let command = run.command, !command.isEmpty { Button("Copier la commande", systemImage: "terminal") { copy(command) } }
            if let folder = run.workDir, !folder.isEmpty { Button("Copier le dossier", systemImage: "folder") { copy(folder) } }
        }
    }
    private func copy(_ text: String) { UIPasteboard.general.string = text; copied = false; Task { copied = true } }

    // MARK: Asking

    private func dock(_ run: CalculationRun) -> some View {
        VStack(spacing: 8) {
            if let remedy = run.remedy, question.isEmpty {
                Button { ask(remedy + ".", about: run) } label: {
                    HStack(spacing: 12) {
                        Text(remedy).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "arrow.up").font(.system(size: 15, weight: .medium))
                    }
                    .font(.subheadline.weight(.medium)).foregroundStyle(AtelierTheme.text)
                    .padding(.horizontal, 18).padding(.vertical, 10).frame(maxWidth: 560, minHeight: 48).contentShape(Capsule())
                }
                .buttonStyle(.plain).atelierGlass(in: RoundedRectangle(cornerRadius: 24, style: .continuous), interactive: true)
                .accessibilityHint("Ouvre un nouveau chat avec cette demande")
            }
            DockWriter(prompt: run.failed ? "Demander autre chose" : "Poser une question sur ce calcul", text: $question, starts: false) { ask(question, about: run) }
        }
        .padding(.horizontal, 12).padding(.top, 8).padding(.bottom, 8)
    }
    private func ask(_ words: String, about run: CalculationRun) {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        question = ""
        workspace.startNewChat(text: run.request(words, journal: journal), files: [], project: workspace.projectID(of: run))
    }

    // MARK: The journal

    private func followJournal() async {
        guard active else { return }
        while !Task.isCancelled {
            await readJournal()
            guard run?.live == true else { return }
            do { try await Task.sleep(for: .seconds(run?.host == "mac" ? 15 : 60)) } catch { return }
        }
    }
    private func readJournal() async {
        guard !workspace.chat.isPreview else { return }
        do {
            let data = try await workspace.gallery.chatRequest(["compute", "log"], timeout: 95, query: [URLQueryItem(name: "runId", value: id)])
            let read = try JSONDecoder().decode(CalculationLog.self, from: data)
            guard !Task.isCancelled else { return }
            log = read; problem = nil
        } catch { if !Task.isCancelled { problem = "Le journal n’a pas pu être lu." } }
    }
}

/// How much is done, in one line across the page.
private struct ProgressTrack: View {
    let fraction: Double
    let stopped: Bool
    var body: some View {
        GeometryReader { room in
            ZStack(alignment: .leading) {
                Capsule().fill(AtelierTheme.controlStrong)
                Capsule().fill(stopped ? AtelierTheme.red : AtelierTheme.text2).frame(width: max(4, room.size.width * fraction))
            }
        }
        .frame(height: 4).accessibilityHidden(true)
    }
}

/// The end of what a run writes; the rest on request.
private struct JournalBlock: View {
    let lines: [String]
    @State private var whole = false
    private let short = 8
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if lines.count > short {
                Button(whole ? "Replier" : "Afficher les \(lines.count) dernières lignes") { whole.toggle() }
                    .font(.footnote.weight(.medium)).foregroundStyle(AtelierTheme.secondaryText).buttonStyle(.plain).frame(minHeight: 32)
            }
            Text((whole ? lines : Array(lines.suffix(short))).joined(separator: "\n"))
                .font(.footnote.monospaced()).lineSpacing(5).foregroundStyle(AtelierTheme.text)
                .frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .background(AtelierTheme.control, in: RoundedRectangle(cornerRadius: AtelierTheme.cardRadius, style: .continuous))
    }
}

extension CalculationsModel {
    /// Reads again every minute while a screen shows it: a cluster is not to be hammered.
    func follow(while active: Bool, using gallery: GalleryModel) async {
        guard active else { return }
        while !Task.isCancelled {
            await refresh(using: gallery)
            do { try await Task.sleep(for: .seconds(60)) } catch { return }
        }
    }
}
extension WorkspaceModel {
    /// The project a run belongs to: the closest folder of its path that bears a project's name.
    func projectID(of run: CalculationRun) -> String? {
        for folder in (run.workDir ?? "").split(separator: "/").reversed() {
            if let project = gallery.projects.first(where: { $0.name.compare(folder, options: .caseInsensitive) == .orderedSame }) { return project.id }
        }
        return nil
    }
}
