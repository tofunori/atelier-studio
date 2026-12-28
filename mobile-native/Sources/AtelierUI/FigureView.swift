import SwiftUI
import Photos

/// A figure: look at it, point at what bothers, say it, and Claude redraws it.
struct FigureView: View {
    let workspace: WorkspaceModel
    @Bindable var figure: FigureModel
    let latest: UIImage
    @State private var older: (hash: String, image: UIImage)?
    @State private var closer = false
    @State private var dictating = false
    @State private var sheet: Panel?
    @FocusState private var writing: Bool
    @Environment(\.scenePhase) private var scenePhase
    private enum Panel: String, Identifiable { case actions, script; var id: String { rawValue } }

    init(workspace: WorkspaceModel, latest: UIImage) {
        self.workspace = workspace; self.latest = latest; _figure = Bindable(workspace.figure)
    }

    private var name: String { figure.item?.stem ?? workspace.imageName }
    private var picture: UIImage { figure.older.flatMap { $0.hash == older?.hash ? older?.image : nil } ?? latest }
    private var project: String { workspace.project(named: figure.item?.projectID) ?? "" }

    var body: some View {
        GeometryReader { room in
            FigureCanvas(image: picture, name: name, marks: figure.marks, active: figure.active, reserve: versions.isEmpty ? 0 : 56,
                         add: { figure.add($0); writing = true }, move: { figure.move($0, to: $1) },
                         select: { figure.active = $0; writing = $0 != nil }, zoomed: { closer = $0 })
                .overlay(alignment: .top) {
                    if !versions.isEmpty && figure.active == nil {
                        chips.offset(y: chipsTop(in: room.size)).opacity(closer ? 0 : 1).allowsHitTesting(!closer)
                    }
                }
                .overlay { if figure.older != nil && older?.hash != figure.older?.hash { WorkRing(side: 24) } }
        }
        .background(AtelierTheme.background)
        .safeAreaInset(edge: .bottom, spacing: 0) { dock }
        .navigationTitle(name).navigationBarTitleDisplayMode(.inline)
        .navigationSubtitle(figure.version(figure.shown).map { figure.active != nil || figure.older != nil ? "Version \($0.version)" : project } ?? project)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if figure.active != nil {
                    Button("Terminé", systemImage: "checkmark") { finish() }
                } else {
                    Button("Autres actions", systemImage: "ellipsis") { writing = false; sheet = .actions }
                }
            }
        }
        .task(id: figure.item?.id) { await figure.load(using: workspace.gallery); open(ExampleWorkspace.scene) }
        .task(id: figure.older?.hash) { await showOlder() }
        .onChange(of: workspace.chat.completedResponse) { _, _ in Task { await workspace.refreshFigure() } }
        .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await workspace.refreshFigure() } } }
        .sheet(item: $sheet) { panel in
            switch panel {
            case .actions: FigureActions(workspace: workspace, figure: figure, picture: figure.older.flatMap { figure.pictures[$0.hash] } ?? workspace.documentBytes) { sheet = .script }
            case .script: if let script = figure.script { ScriptSheet(workspace: workspace, script: script, project: figure.item?.projectID) }
            }
        }
    }
    private func finish() { writing = false; figure.finish() }
    private func open(_ scene: String) {
        #if targetEnvironment(simulator)
        if scene == "figure-actions" { sheet = .actions }
        #endif
    }
    private func showOlder() async {
        guard let version = figure.older else { older = nil; return }
        guard older?.hash != version.hash else { return }
        do {
            let data = try await figure.picture(version, using: workspace.gallery)
            guard let image = UIImage(data: data) else { throw WorkspaceModel.ImportError.unreadableImage }
            try Task.checkCancellation()
            older = (version.hash, image)
        } catch is CancellationError {}
        catch { figure.problem = error.localizedDescription; figure.shown = nil }
    }

    // MARK: Versions

    private var versions: [FigureModel.Version] { figure.versions.count > 1 ? figure.versions : [] }
    private func chipsTop(in room: CGSize) -> CGFloat {
        guard latest.size.width > 0, latest.size.height > 0 else { return 0 }
        let free = max(60, room.height - 56), scale = min(room.width / latest.size.width, free / latest.size.height)
        return (free + latest.size.height * scale) / 2 + 8
    }
    @ViewBuilder private var chips: some View {
        let selection = Binding(get: { figure.shown ?? figure.current ?? 0 }, set: { figure.shown = $0 == figure.current ? nil : $0 })
        let items = versions.map { (value: $0.version, title: "Version \($0.version)") }
        // Centred when they fit, else they slide.
        if items.count <= 3 { ChipRow(items: items, selection: selection).fixedSize(horizontal: true, vertical: false) }
        else { ChipRow(items: items, selection: selection) }
    }

    // MARK: What to change

    private var dock: some View {
        VStack(spacing: 8) {
            if let problem = figure.problem { NoticeLine(text: problem, action: ("Fermer", { figure.problem = nil })) }
            if figure.active == nil { ForEach(figure.marks.filter { !$0.said.isEmpty }) { remark($0) } }
            if figure.ready && !dictating { destination }
            if dictating {
                DictationBox(voice: .shared) { words in
                    dictating = false
                    if let words, !words.isEmpty { spoken.wrappedValue += (spoken.wrappedValue.isEmpty || spoken.wrappedValue.hasSuffix(" ") ? "" : " ") + words }
                    writing = words != nil
                }
            } else { box }
        }
        .padding(.horizontal, 12).padding(.top, 8).padding(.bottom, 8)
    }
    /// The words of the mark one is writing about, else of the whole figure.
    private var spoken: Binding<String> {
        guard let id = figure.active else { return $figure.text }
        return Binding(get: { figure.marks.first { $0.id == id }?.text ?? "" },
                       set: { text in if let index = figure.marks.firstIndex(where: { $0.id == id }) { figure.marks[index].text = text } })
    }
    private func remark(_ mark: FigureMark) -> some View {
        HStack(alignment: .top, spacing: 0) {
            Button { figure.active = mark.id; writing = true } label: {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text("\(mark.number)").font(.footnote.weight(.semibold)).monospacedDigit().foregroundStyle(.white)
                        .frame(width: 24, height: 24).background(Color(white: 0.08), in: Circle())
                    Text(mark.said).foregroundStyle(AtelierTheme.text).multilineTextAlignment(.leading).lineLimit(3).frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.vertical, 12).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel(mark.name + ", " + mark.said).accessibilityHint("Reprend cette phrase")
            Button { figure.remove(mark.id) } label: {
                Image(systemName: "xmark").font(.system(size: 14, weight: .medium)).foregroundStyle(AtelierTheme.text2).frame(width: 44, height: 48).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel("Retirer " + mark.name)
        }
        .padding(.leading, 14).padding(.trailing, 4)
        .atelierGlass(in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
    /// Where the sentence goes, said before it leaves.
    @ViewBuilder private var destination: some View {
        if let item = figure.item, let thread = workspace.figureChat(for: item) {
            Menu {
                Picker("Envoyer", selection: $figure.prefersNewChat) {
                    Text(thread.title).tag(false)
                    Text("Nouveau chat").tag(true)
                }
            } label: {
                HStack(spacing: 5) {
                    Text(figure.prefersNewChat ? "Dans un nouveau chat" : "Dans « \(thread.title) »").lineLimit(1)
                    Image(systemName: "chevron.up.chevron.down").font(.system(size: 10, weight: .medium))
                }
                .font(.footnote).foregroundStyle(AtelierTheme.text2)
                .padding(.horizontal, 12).frame(minHeight: 32).atelierGlass(in: Capsule()).frame(minHeight: 40).contentShape(Rectangle())
            }
            .accessibilityHint("Change le chat qui reçoit la demande")
        }
    }
    private var box: some View {
        let active = figure.marks.first { $0.id == figure.active }, open = writing || active != nil
        return VStack(alignment: .leading, spacing: 6) {
            if let active {
                HStack(spacing: 2) {
                    Text(active.name).font(.subheadline).foregroundStyle(AtelierTheme.text)
                    Button { figure.remove(active.id); writing = false } label: {
                        Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(AtelierTheme.text2).frame(width: 36, height: 36).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityLabel("Retirer " + active.name)
                }
                .padding(.leading, 12).background(AtelierTheme.fill, in: Capsule()).padding(.horizontal, 6)
            }
            HStack(spacing: 0) {
                if !open { zone }
                TextField("Dire quoi changer", text: spoken, axis: .vertical)
                    .lineLimit(open ? 1...6 : 1...1).focused($writing)
                    .padding(.horizontal, open ? 10 : 0).padding(.vertical, open ? 4 : 0).accessibilityIdentifier("figure.text")
                if !open { microphone; send }
            }
            if open { HStack(spacing: 0) { if active == nil { zone }; microphone; Spacer(); send } }
        }
        .padding(.horizontal, 6).padding(.top, open ? 12 : 4).padding(.bottom, open ? 5 : 4)
        .atelierGlass(in: RoundedRectangle(cornerRadius: 26, style: .continuous))
    }
    /// For who does not guess that a finger draws one.
    private var zone: some View {
        Button { figure.add(CGRect(x: 0.3, y: 0.3, width: 0.4, height: 0.4)); writing = true } label: { icon("rectangle.dashed", 19) }
            .buttonStyle(.plain).accessibilityLabel("Entourer une zone")
    }
    private var microphone: some View { Button { writing = false; dictating = true } label: { icon("mic", 18) }.buttonStyle(.plain).accessibilityLabel("Dicter") }
    private var send: some View {
        Button { writing = false; workspace.sendFigure() } label: {
            Image(systemName: "arrow.up").font(.system(size: 17, weight: .medium)).foregroundStyle(AtelierTheme.text)
                .frame(width: 40, height: 40).background(AtelierTheme.controlStrong, in: Circle())
                .frame(width: 46, height: 46).contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(!figure.ready).opacity(figure.ready ? 1 : 0.45)
        .accessibilityLabel(workspace.macSleeps ? "Mettre en attente" : "Envoyer").accessibilityIdentifier("figure.send")
    }
    private func icon(_ symbol: String, _ size: CGFloat) -> some View {
        Image(systemName: symbol).font(.system(size: size)).foregroundStyle(AtelierTheme.text).frame(width: 44, height: 44).contentShape(Rectangle())
    }
}

// MARK: Everything else

private struct FigureActions: View {
    let workspace: WorkspaceModel
    let figure: FigureModel
    let picture: Data?
    let script: () -> Void
    @State private var file: URL?
    @State private var saved = false
    @State private var problem: String?
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        let item = figure.item.map { item in workspace.gallery.remoteItems.first { $0.id == item.id } ?? item }
        SheetFrame(item?.stem ?? "Figure") {
            VStack(alignment: .leading, spacing: 0) {
                if let problem { NoticeLine(text: problem) }
                if figure.versions.count > 1 { row("Comparer deux versions", "arrow.left.and.right.square") { dismiss(); workspace.open(.compare) } }
                if let item { row("Joindre à un chat", "plus.bubble") { dismiss(); workspace.offered = figure.attachment ?? item } }
                if let name = figure.script?.name { row("Voir le script", "chevron.left.forwardslash.chevron.right", value: (name as NSString).lastPathComponent) { script() } }
                if let item, item.fileID != nil {
                    row(item.favorite == true ? "Retirer des favoris" : "Garder en favori", item.favorite == true ? "star.slash" : "star") { workspace.keepFavorite(item, on: item.favorite != true) }
                }
                if let file {
                    ShareLink(item: file) { CardRow(title: "Partager", symbol: "square.and.arrow.up").padding(.horizontal, 6) }.buttonStyle(.atelierRow)
                }
                if let picture {
                    row(saved ? "Enregistrée dans Photos" : "Enregistrer dans Photos", saved ? "checkmark" : "square.and.arrow.down") {
                        guard !saved else { return }
                        Task {
                            do { try await PhotoKeeper.save(picture); saved = true; AtelierTheme.confirmation() }
                            catch { problem = error.localizedDescription }
                        }
                    }
                }
            }
            .padding(.top, 6)
        }
        .presentationDetents([.medium, .large])
        .task { file = write(item) }
    }
    private func row(_ title: String, _ symbol: String, value: String? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) { CardRow(title: title, symbol: symbol, value: value).padding(.horizontal, 6) }.buttonStyle(.atelierRow)
    }
    /// The figure under its own name: what a share sheet sends.
    private func write(_ item: GalleryArtifact?) -> URL? {
        guard let item, let picture else { return nil }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("atelier-partage", isDirectory: true)
        let url = folder.appendingPathComponent(figure.attachment?.name ?? item.name)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try picture.write(to: url, options: .atomic)
            return url
        } catch { return nil }
    }
}

enum PhotoKeeper {
    /// Adds a picture to the photo library, with the permission to add only.
    nonisolated static func save(_ data: Data) async throws {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else {
            throw GalleryModel.GalleryError.message("Atelier n’a pas le droit d’ajouter à Photos. Ouvre Réglages, Apps, Atelier, Photos.")
        }
        try await PHPhotoLibrary.shared().performChanges {
            PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
        }
    }
}

/// The script that draws the figure, to read.
struct ScriptSheet: View {
    let workspace: WorkspaceModel
    let script: FigureModel.Script
    let project: String?
    @State private var source: String?
    @State private var problem: String?
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        let name = (script.name as NSString).lastPathComponent
        VStack(spacing: 0) {
            if let source { CodeReader(source: source, name: name) }
            else if let problem { NoticeLine(text: problem); Spacer() }
            else { WorkRing(side: 24).frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            SheetBar(name) {
                RoundGlassButton("Joindre à un chat", symbol: "plus.bubble") {
                    dismiss(); workspace.offered = file
                }
            }
        }
        .background(AtelierTheme.background)
        .presentationDetents([.large]).presentationCornerRadius(36)
        .task {
            do { source = String(decoding: try await workspace.gallery.contents(file), as: UTF8.self) }
            catch { problem = error.localizedDescription }
        }
    }
    private var file: GalleryArtifact {
        workspace.gallery.remoteItems.first { $0.fileID == script.fileId }
            ?? GalleryArtifact(id: workspace.gallery.identity(project: project ?? "", file: script.fileId), name: script.name, fileID: script.fileId, projectID: project)
    }
}

/// Source text with its colours, to read and copy.
struct CodeReader: UIViewRepresentable {
    let source: String
    let name: String
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false; view.backgroundColor = AtelierTheme.backgroundUIColor
        view.adjustsFontForContentSizeCategory = true
        view.textContainerInset = UIEdgeInsets(top: 8, left: 14, bottom: 24, right: 14)
        view.attributedText = SourceSyntax.attributed(source, name: name)
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) {}
}

// MARK: Two versions

/// Two versions in the same frame: the line slides from one to the other.
struct FigureCompareView: View {
    let workspace: WorkspaceModel
    let figure: FigureModel
    @State private var left: Int?
    @State private var right: Int?
    @State private var images: [String: UIImage] = [:]
    @State private var split = 0.5
    @State private var problem: String?

    var body: some View {
        let first = version(left ?? before), second = version(right ?? figure.current)
        VStack(spacing: 0) {
            Spacer(minLength: 0)
            stage(first, second)
            HStack {
                choice(first) { left = $0 }
                Spacer()
                choice(second) { right = $0 }
            }
            .padding(.horizontal, 12).padding(.top, 2)
            Spacer(minLength: 0)
        }
        .background(AtelierTheme.background)
        .safeAreaInset(edge: .bottom, spacing: 0) { if let first { panel(first, second) } }
        .navigationTitle("Comparer").navigationBarTitleDisplayMode(.inline)
        .navigationSubtitle(figure.item?.stem ?? "")
        .task(id: [first?.hash, second?.hash]) {
            for version in [second, first].compactMap({ $0 }) where images[version.hash] == nil { await load(version) }
        }
    }
    private func version(_ number: Int?) -> FigureModel.Version? { number.flatMap { wanted in figure.versions.first { $0.version == wanted } } }
    /// The one just before the file as it is, or the one that was on screen.
    private var before: Int? { figure.older?.version ?? figure.versions.first { $0.version != figure.current }?.version }

    private func stage(_ first: FigureModel.Version?, _ second: FigureModel.Version?) -> some View {
        let one = first.flatMap { images[$0.hash] }, two = second.flatMap { images[$0.hash] }
        let shape = (two ?? one ?? workspace.image)?.size ?? CGSize(width: 3, height: 2)
        return GeometryReader { room in
            let x = room.size.width * split
            ZStack(alignment: .topLeading) {
                AtelierTheme.control
                if let two { Image(uiImage: two).resizable().scaledToFit().frame(width: room.size.width, height: room.size.height) }
                if let one {
                    Image(uiImage: one).resizable().scaledToFit().frame(width: room.size.width, height: room.size.height)
                        .background(.white)
                        .mask(alignment: .leading) { Rectangle().frame(width: x) }
                }
                if one == nil || two == nil { WorkRing(side: 24).frame(maxWidth: .infinity, maxHeight: .infinity) }
                Rectangle().fill(Color(white: 0.08)).frame(width: 2).offset(x: x - 1)
                    .overlay(alignment: .leading) {
                        Image(systemName: "chevron.left.chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(.white)
                            .frame(width: 36, height: 36).background(Color(white: 0.08), in: Circle())
                            .overlay { Circle().stroke(.white, lineWidth: 2) }
                            .offset(x: x - 18)
                    }
            }
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0).onChanged { split = min(1, max(0, $0.location.x / max(1, room.size.width))) })
        }
        .aspectRatio(shape.width / max(1, shape.height), contentMode: .fit)
        .clipped()
        .accessibilityElement()
        .accessibilityLabel("Version \(first?.version ?? 0) à gauche, version \(second?.version ?? 0) à droite")
        .accessibilityValue("\(Int(split * 100)) %")
        .accessibilityAdjustableAction { split = min(1, max(0, split + ($0 == .increment ? 0.1 : -0.1))) }
    }
    private func choice(_ version: FigureModel.Version?, _ choose: @escaping (Int) -> Void) -> some View {
        Menu {
            Picker("Version", selection: Binding(get: { version?.version ?? 0 }, set: choose)) {
                ForEach(figure.versions) { Text("Version \($0.version), \(AtelierText.moment($0.date))").tag($0.version) }
            }
        } label: {
            Text(version.map { "Version \($0.version)" } ?? "").font(.subheadline).foregroundStyle(AtelierTheme.text2)
                .padding(.horizontal, 8).frame(minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityHint("Choisit une autre version")
    }
    private func panel(_ first: FigureModel.Version, _ second: FigureModel.Version?) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if let problem = problem ?? figure.problem { Text(problem).font(.subheadline).foregroundStyle(AtelierTheme.red) }
            VStack(alignment: .leading, spacing: 4) {
                if first.notes.isEmpty {
                    Text("Version \(first.version), \(AtelierText.moment(first.date))").foregroundStyle(AtelierTheme.text)
                } else {
                    Text("Ce qui a été demandé sur la version \(first.version)").font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text)
                    Text(first.notes.joined(separator: "\n")).font(.subheadline).foregroundStyle(AtelierTheme.text2).lineLimit(5)
                }
            }
            if first.hash != figure.version(nil)?.hash {
                Button("Revenir à la version \(first.version)") { back(to: first) }.buttonStyle(.atelierPrimaryWide).disabled(figure.restoring)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(16)
        .atelierGlass(in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .padding(.horizontal, 12).padding(.bottom, 8)
    }
    private func load(_ version: FigureModel.Version) async {
        do {
            let data: Data
            if version.version == figure.current, let bytes = workspace.documentBytes { data = bytes } else { data = try await figure.picture(version, using: workspace.gallery) }
            images[version.hash] = UIImage(data: data)
        } catch is CancellationError {}
        catch { problem = error.localizedDescription }
    }
    private func back(to version: FigureModel.Version) {
        Task {
            guard await figure.restore(version, using: workspace.gallery) else { return }
            await workspace.refreshFigure(force: true)
            AtelierTheme.confirmation()
            workspace.open(.document)
        }
    }
}
