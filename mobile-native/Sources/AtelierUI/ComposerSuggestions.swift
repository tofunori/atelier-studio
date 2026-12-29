import SwiftUI

struct ComposerTrigger: Equatable {
    enum Kind: String { case command, file }
    let kind: Kind
    let query: String
    let range: NSRange

    static func caretOffset(in text: String, index: String.Index) -> Int? {
        guard index == text.endIndex || text.indices.contains(index) else { return nil }
        return index.utf16Offset(in: text)
    }

    static func parse(_ text: String, caret: Int? = nil) -> Self? {
        let offset = caret ?? text.utf16.count
        guard offset >= 0, offset <= text.utf16.count,
              let cursor = Range(NSRange(location: offset, length: 0), in: text)?.lowerBound else { return nil }
        let prefix = text[..<cursor]
        let start = prefix.lastIndex(where: { $0.isWhitespace }).map { text.index(after: $0) } ?? text.startIndex
        guard start < cursor else { return nil }
        let token = text[start..<cursor]
        let kind: Kind
        if token.first == "/", text[..<start].allSatisfy(\.isWhitespace), !token.dropFirst().contains("/") { kind = .command }
        else if token.first == "@" { kind = .file }
        else { return nil }
        let end = text[cursor...].firstIndex(where: \.isWhitespace) ?? text.endIndex
        return Self(kind: kind, query: String(token.dropFirst()), range: NSRange(start..<end, in: text))
    }
    func replacing(in text: String, with value: String) -> (text: String, caret: Int)? {
        guard let range = Range(range, in: text) else { return nil }
        var result = text
        result.replaceSubrange(range, with: value)
        return (result, self.range.location + value.utf16.count)
    }
}

struct ComposerCommand: Decodable, Identifiable {
    let name: String
    let source: String
    var description: String? = nil
    var id: String { name }
    var subtitle: String {
        switch name {
        case "plan": "Proposer un plan avant d’agir"
        case "compact": "Résumer le début du chat"
        case "clear": "Repartir sur une page vide"
        default: description ?? (source == "project" ? "Commande du projet" : "Commande du Mac")
        }
    }
}

@MainActor @Observable final class ComposerSuggestionsModel {
    var commands: [ComposerCommand] = []
    var files: [GalleryArtifact] = []
    var loading = false
    var error: String?
    private var context = ""
    private var requestID = UUID()
    static let localCommands: [ComposerCommand] = [
        .init(name: "model", source: "atelier", description: "Choisir le modèle"),
        .init(name: "permissions", source: "atelier", description: "Changer les autorisations")
    ]
    func load(kind: ComposerTrigger.Kind?, thread: RemoteChatModel.Thread?, project: String?, gallery: GalleryModel, preview: Bool) async {
        let key = "\(gallery.connectionRevision)-\(thread?.id ?? "")-\(project ?? "")-\(kind?.rawValue ?? "")"
        guard key != context else { return }
        context = key; requestID = UUID()
        let request = requestID
        commands = Self.localCommands; files = []; error = nil; loading = false
        guard let kind else { return }
        if preview {
            commands += [.init(name: "plan", source: "claude"), .init(name: "compact", source: "claude"), .init(name: "redaction-article", source: "user", description: "Écrire et relire un article")]
            files = gallery.remoteItems.isEmpty ? [GalleryArtifact(name: "manuscrit.tex", data: Data("Texte de démonstration".utf8))] : gallery.remoteItems
            return
        }
        guard gallery.hasAddress else { error = "Le Mac doit être associé pour proposer quelque chose."; return }
        if kind == .command && thread == nil { return }
        if kind == .file && (project == nil || project?.isEmpty == true) { error = "Ce chat n’a pas de projet."; return }
        loading = true
        defer { if requestID == request { loading = false } }
        do {
            if kind == .command, let thread {
                struct Catalog: Decodable { let commands: [ComposerCommand] }
                let data = try await gallery.chatRequest(["threads", thread.id, "commands"])
                let result = try JSONDecoder().decode(Catalog.self, from: data)
                guard !Task.isCancelled, requestID == request else { return }
                commands = result.commands
            } else if let project {
                let result = try await gallery.composerFiles(project: project)
                guard !Task.isCancelled, requestID == request else { return }
                files = result
            }
        } catch {
            guard !Task.isCancelled, requestID == request else { return }
            self.error = "Le Mac ne répond pas."
        }
    }
    func matchingCommands(_ query: String) -> [ComposerCommand] {
        commands.filter { query.isEmpty || $0.name.localizedStandardContains(query) }
            .sorted { ($0.name.lowercased().hasPrefix(query.lowercased()) ? 0 : 1, $0.name) < ($1.name.lowercased().hasPrefix(query.lowercased()) ? 0 : 1, $1.name) }
    }
    func matchingFiles(_ query: String) -> [GalleryArtifact] {
        files.filter { query.isEmpty || $0.name.localizedStandardContains(query) }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
}

/// What `/` and `@` propose, over the composer.
struct ComposerSuggestionsView: View {
    let model: ComposerSuggestionsModel
    let trigger: ComposerTrigger
    let gallery: GalleryModel
    var chooseCommand: (ComposerCommand) -> Void
    var chooseFile: (GalleryArtifact) -> Void
    /// Past this many, writing two more letters finds it faster than scrolling.
    private static let limit = 40
    var body: some View {
        let commands = trigger.kind == .command ? Array(model.matchingCommands(trigger.query).prefix(Self.limit)) : []
        let files = trigger.kind == .file ? Array(model.matchingFiles(trigger.query).prefix(Self.limit)) : []
        ScrollView {
            LazyVStack(spacing: 0) {
                ForEach(commands) { command in
                    Button { chooseCommand(command) } label: {
                        row(command.name, detail: command.subtitle, first: command.id == commands.first?.id) {
                            Image(systemName: command.symbol).font(.system(size: 17)).foregroundStyle(AtelierTheme.text2).frame(width: 24)
                        }
                    }.buttonStyle(.plain)
                }
                ForEach(files) { file in
                    Button { chooseFile(file) } label: {
                        row(file.stem, detail: file.caption, first: file.id == files.first?.id) { FileTile(item: file, gallery: gallery) }
                    }.buttonStyle(.plain)
                }
                if commands.isEmpty && files.isEmpty { note }
            }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: 250).fixedSize(horizontal: false, vertical: true)
        .padding(6)
        .atelierGlass(in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .accessibilityIdentifier("chat.suggestions")
    }
    @ViewBuilder private var note: some View {
        HStack(spacing: 12) {
            if model.loading { WorkRing() }
            Text(model.error ?? (model.loading ? "Je cherche sur le Mac" : trigger.kind == .command ? "Aucune commande de ce nom" : "Aucun fichier de ce nom"))
                .font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 12).frame(minHeight: 46)
    }
    private func row(_ title: String, detail: String, first: Bool, @ViewBuilder leading: () -> some View) -> some View {
        HStack(spacing: 12) {
            leading()
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.callout).foregroundStyle(AtelierTheme.text)
                Text(detail).font(.footnote).foregroundStyle(AtelierTheme.secondaryText)
            }
            .lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 12).padding(.vertical, 7).frame(minHeight: 46)
        // The first one is what the return key of a keyboard would take.
        .background(first ? AtelierTheme.fill : .clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

extension ComposerCommand {
    var symbol: String {
        switch name {
        case "plan": "list.bullet.clipboard"
        case "compact": "arrow.down.right.and.arrow.up.left"
        case "clear": "square.and.pencil"
        case "model": "sparkles"
        case "permissions": "checkmark.shield"
        default: "wand.and.stars"
        }
    }
}

extension GalleryArtifact {
    /// The name without its extension, for a list that says the kind below.
    var stem: String { (name as NSString).deletingPathExtension }
    /// « Figure, figures/2024 »
    var caption: String {
        let kind = isPicture ? "Figure" : ext == "pdf" ? "PDF" : ["tex", "docx", "md", "txt"].contains(ext) ? "Document" : ["csv", "tsv"].contains(ext) ? "Tableau" : ext == "ipynb" ? "Cahier" : "Code"
        return [kind, folder ?? ""].filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

/// A file in miniature: the figure or the page itself, else the icon of its kind.
struct FileTile: View {
    let item: GalleryArtifact
    let gallery: GalleryModel
    var width: CGFloat = 46
    var height: CGFloat = 31
    var corner: CGFloat = 6
    @State private var image: UIImage?
    var body: some View {
        ZStack {
            if let image = image ?? gallery.knownMiniature(of: item, side: max(width, height)) {
                Color.clear.overlay { Image(uiImage: image).resizable().scaledToFill() }
            } else {
                AtelierTheme.control
                Image(systemName: item.symbol).font(.system(size: min(width, height) * 0.5)).foregroundStyle(AtelierTheme.secondaryText)
            }
        }
        .frame(width: width, height: height)
        .clipShape(RoundedRectangle(cornerRadius: corner, style: .continuous))
        .accessibilityHidden(true)
        .task(id: "\(gallery.connectionRevision):\(item.id):\(item.version ?? "")") { image = await gallery.miniature(of: item, side: max(width, height)) }
    }
}

extension GalleryModel {
    /// A picture of a figure or of a PDF's first page, small. `nil` when there is none.
    func miniature(of item: GalleryArtifact, side: CGFloat) async -> UIImage? {
        guard item.isImage || Self.thumbnailTypes.contains(item.ext), item.libraryKey == nil else { return nil }
        if let known = knownMiniature(of: item, side: side) { return known }
        let pixels = Int(side * 3), key = miniatureKey(item, pixels: pixels)
        do {
            if let small = try await thumbnail(item) {
                let drawn = await ArtifactPreviewRenderer.shared.render(small, pdf: false, maxPixelSize: pixels)
                DecodedPictures.shared.keep(drawn, for: key)
                return drawn
            }
            if item.ext == "ipynb", let data = item.data, let drawn = FileGlimpse.picture(ofNotebook: data) {
                return await ArtifactPreviewRenderer.shared.render(drawn, pdf: false, maxPixelSize: pixels)
            }
            // The other kinds need the Mac to draw them.
            guard item.isImage || item.ext == "pdf" else { return nil }
            guard item.data != nil || item.size <= 5 * 1024 * 1024 else { return nil }
            return await ArtifactPreviewRenderer.shared.render(try await contents(item), pdf: item.ext == "pdf", maxPixelSize: pixels)
        } catch { return nil }
    }
    /// The same, when it was already drawn and the file has not changed since.
    func knownMiniature(of item: GalleryArtifact, side: CGFloat) -> UIImage? {
        DecodedPictures.shared.picture(miniatureKey(item, pixels: Int(side * 3)))
    }
    private func miniatureKey(_ item: GalleryArtifact, pixels: Int) -> String? {
        guard item.data == nil, let id = item.fileID, let version = item.version else { return nil }
        return "miniature:\(connectionRevision):\(item.projectID ?? ""):\(id):\(version):\(pixels)"
    }
}
