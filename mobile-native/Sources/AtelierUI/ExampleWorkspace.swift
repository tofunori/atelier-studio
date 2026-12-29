import SwiftUI
import UIKit

/// A whole workspace without a Mac, for the simulator: the screens CI
/// photographs, and a place to look at a change. `--example home` and so on.
@MainActor enum ExampleWorkspace {
    /// The scene on show, for the sheets that open from a private state.
    private(set) static var scene = ""
    static func install(in workspace: WorkspaceModel, arguments: [String] = ProcessInfo.processInfo.arguments) {
        #if targetEnvironment(simulator)
        guard let index = arguments.firstIndex(of: "--example") else { return }
        let scene = arguments.indices.contains(index + 1) ? arguments[index + 1] : "home"
        Self.scene = scene
        fill(workspace, now: .now)
        show(scene, in: workspace)
        #endif
    }

    static func fill(_ workspace: WorkspaceModel, now: Date) {
        workspace.chat.isPreview = true
        workspace.chatPreferences = ChatPreferences(defaults: UserDefaults(suiteName: "atelier.example") ?? .standard, now: now.addingTimeInterval(-86_400 * 3))
        workspace.chatPreferences.settings = .init(since: now.addingTimeInterval(-3600 * 5))
        workspace.gallery.projects = [("p1", "Chapitre1"), ("p2", "GEO1063"), ("p3", "Demo-Neige")].map { .init(projectId: $0.0, name: $0.1) }
        workspace.gallery.selectedProject = "p1"
        workspace.gallery.connected = true
        workspace.home.reach = .live; workspace.home.seenAt = now
        workspace.chat.connection = .live
        let ms = now.timeIntervalSince1970 * 1000
        func minutes(_ value: Double) -> Double { ms - value * 60_000 }
        workspace.chat.threads = decode([RemoteChatModel.Thread].self, [
            ["id": "t1", "title": "Pente sans 2021", "provider": "claude", "model": "claude-opus-5-6", "projectId": "p1", "status": "running",
             "attention": ["requests": [["requestId": "r1", "interactionType": "approval", "title": "Exécution de commande", "detail": "python trace_albedo.py --sans 2021", "at": minutes(1)]],
                           "excerpt": "Je lance le calcul sans 2021.", "since": minutes(3)]],
            ["id": "t2", "title": "Correction du TP 2", "provider": "claude", "projectId": "p2", "status": "running",
             "attention": ["requests": [["requestId": "r2", "interactionType": "user_input", "title": "Question", "at": minutes(6),
                                         "fields": [["id": "q1", "question": "Combien de points pour la carte sans légende ?", "options": [["label": "Un point"], ["label": "Deux points (recommandé)"], ["label": "Aucun"]], "allowOther": true]]]]]],
            ["id": "t3", "title": "Tuiles MODIS de 2016 à 2024", "provider": "codex", "projectId": "p1", "status": "running",
             "attention": ["requests": [], "step": ["name": "Bash", "title": "Lit les tuiles de 2016 à 2024"], "since": minutes(4)]],
            ["id": "t4", "title": "Légende de la figure 3", "provider": "claude", "projectId": "p1", "status": "idle",
             "attention": ["requests": [], "excerpt": "La légende tient maintenant en deux lignes, sous l’axe.", "repliedAt": minutes(22)]],
            ["id": "t5", "title": "Résumé pour le congrès", "provider": "claude", "projectId": "p3", "status": "idle",
             "attention": ["requests": [], "excerpt": "Voici une version de 250 mots, sans sigle.", "repliedAt": minutes(140)]],
            ["id": "t6", "title": "Idées de titre", "provider": "claude", "status": "idle",
             "attention": ["requests": [], "excerpt": "Trois pistes, de la plus sobre à la plus directe.", "repliedAt": minutes(60 * 26)]],
            ["id": "t7", "title": "Barème du TP 1", "provider": "claude", "projectId": "p2", "status": "idle",
             "attention": ["requests": [], "excerpt": "Le barème est sur 20, avec un point par erreur d’unité.", "repliedAt": minutes(60 * 75)]]
        ]) ?? []
        workspace.chatPreferences.markRead("t5", at: now)
        workspace.chat.providers = decode([RemoteChatModel.Provider].self, [
            // As the gateway gives them: no names, only identifiers.
            ["id": "claude", "label": "Claude Code", "models": ["claude-fable-5-2", "claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"], "defaultModel": "claude-opus-5-6[1m]",
             "efforts": ["low", "medium", "high", "xhigh", "max", "ultracode"], "ok": true, "modelLabels": [String: String](),
             "capabilities": ["permissionModes": ["default", "acceptEdits", "plan", "bypassPermissions", "auto"], "steering": true]],
            ["id": "codex", "label": "Codex", "models": ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5"], "defaultModel": "gpt-5.6-sol",
             "efforts": ["low", "medium", "high", "xhigh", "max"], "ok": true, "capabilities": ["permissionModes": ["default", "acceptEdits", "plan", "bypassPermissions"], "steering": true]],
            ["id": "opencode", "label": "OpenCode", "models": ["opencode-go/kimi-k3", "kimi-for-coding/k3", "opencode-go/kimi-k2.7-code", "opencode-go/glm-5.2", "opencode-go/minimax-m3", "openrouter/qwen/qwen3-coder", "openrouter/tencent/hy3:free", "openrouter/cohere/north-mini-code:free"],
             "defaultModel": "opencode-go/kimi-k3", "efforts": ["minimal", "low", "medium", "high", "max"], "ok": true],
            ["id": "antigravity", "label": "Antigravity", "models": [String](), "defaultModel": "", "efforts": [String](), "ok": true, "capabilities": ["permissionModes": ["default", "acceptEdits", "plan", "bypassPermissions"]]]
        ]) ?? []
        workspace.chat.accepts = .init(permissionModes: ["default", "acceptEdits", "plan", "bypassPermissions", "auto"], efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "ultracode"])
        workspace.chat.providersAt = now
        workspace.chatPreferences.settings.favoriteModels = ["claude": ["claude-fable-5-2", "claude-opus-5-6"], "opencode": ["opencode-go/kimi-k3", "opencode-go/glm-5.2"]]
        fillLibrary(workspace.library, now: now)
        workspace.home.reviews = [DocumentReviewNotice(fileId: "f-chapitre1.docx", projectId: "p1", name: "chapitre1.docx", count: 4, agent: "Claude", at: minutes(9))]
        workspace.home.calculations.snapshot = decode(CalculationSnapshot.self, [
            "observedAt": now.timeIntervalSince1970, "errors": [[String: Any]](),
            "runs": [
                run("c1", "Modèle hiérarchique, 11 régions", "narval", "running", from: 2520, now: now, ["progress": ["current": 2800, "total": 4000, "unit": "tirages"], "detail": ["cpus": 16],
                    "logTail": [said(2520, "tâche démarrée, 16 cœurs", now), said(1500, "chaînes 1 et 2 terminées", now), said(180, "tirage 2800 sur 4000, 0 divergence", now)]]),
                run("c2", "Tuiles MODIS de 2024", "nas", "running", from: 5200, now: now, ["progress": ["current": 1204, "total": 3510, "unit": "tuiles"]]),
                run("c3", "Validation croisée", "narval", "queued", from: 60, now: now, ["detail": ["cpus": 32]]),
                run("c4", "Masque de nuages, août", "narval", "failed", from: 8520, to: 1800, now: now, ["cause": "memory", "progress": ["current": 212, "total": 517, "unit": "tuiles"], "detail": ["cpus": 8],
                    "command": "python masque.py --mois 2024-08", "logTail": [said(2040, "tuile h10v03, 212 sur 517", now), said(1860, "mémoire 31,8 Go sur 32", now), said(1800, "slurmstepd: error: Detected 1 oom_kill event", now)]]),
                run("c5", "Moyennes par région", "mac", "completed", from: 90_360, to: 90_000, now: now),
                run("c6", "Correction topographique", "narval", "completed", from: 104_800, to: 97_000, now: now, ["detail": ["cpus": 4]])
            ]
        ])
        workspace.gallery.remoteItems = files(now: now)
        fillGallery(workspace.gallery, now: now)
    }
    /// What only a Mac can say of its files.
    private static func fillGallery(_ gallery: GalleryModel, now: Date) {
        gallery.pretend(views: [], seen: [
            "p1": (count: gallery.files.total, latest: now.addingTimeInterval(-540)),
            "p2": (count: 38, latest: now.addingTimeInterval(-3600 * 75)), "p3": (count: 12, latest: now.addingTimeInterval(-86_400 * 9))
        ])
        func say(_ name: String, _ glimpse: FileGlimpse) {
            if let item = gallery.remoteItems.first(where: { $0.name == name }) { gallery.keep(glimpse, for: item) }
        }
        say("chapitre1.docx", FileGlimpse(kind: .paper, title: "Albédo estival des glaciers de l’Ouest canadien", lines: [
            "L’albédo de surface règle la part du rayonnement solaire que la glace absorbe, et donc la fonte de l’été.",
            "Nous suivons ici 11 régions, de 2016 à 2024, à partir des images quotidiennes de MODIS.",
            "La pente médiane est de −0,0036 par an, et elle reste négative sans l’été 2021."
        ]))
        say("carte_interactive.html", FileGlimpse(kind: .page, title: "Carte interactive", lines: ["Albédo moyen de juillet, par glacier", "Choisis une région pour voir sa série."]))
        say("regions.xlsx", FileGlimpse(kind: .table, rows: [["région", "glaciers", "aire", "albédo"], ["Rocheuses", "1 204", "1 351", "0,46"], ["Côte", "3 871", "9 820", "0,51"], ["Yukon", "2 310", "10 214", "0,55"], ["Selkirk", "802", "612", "0,47"]]))
    }
    /// A line of a log, with the hour it was written, so many seconds ago.
    private static func said(_ ago: Double, _ text: String, _ now: Date) -> String {
        let time = Calendar.current.dateComponents([.hour, .minute], from: now.addingTimeInterval(-ago))
        return String(format: "%02d:%02d ", time.hour ?? 0, time.minute ?? 0) + text
    }
    private static func run(_ id: String, _ label: String, _ host: String, _ state: String, from start: Double, to end: Double? = nil, now: Date, _ more: [String: Any] = [:]) -> [String: Any] {
        let clock = now.timeIntervalSince1970
        var run: [String: Any] = ["id": id, "label": label, "host": host, "state": state, "workDir": "/home/t/Chapitre1", "startedAt": clock - start]
        if let end { run["endedAt"] = clock - end }
        return run.merging(more) { _, new in new }
    }
    static func decode<T: Decodable>(_ type: T.Type, _ value: Any) -> T? {
        guard let data = try? JSONSerialization.data(withJSONObject: value) else { return nil }
        do { return try JSONDecoder().decode(type, from: data) } catch { assertionFailure("Exemple illisible : \(error)"); return nil }
    }

    private static func show(_ scene: String, in workspace: WorkspaceModel) {
        switch scene {
        case "home": workspace.path = WorkspacePath(tab: .home, routes: [])
        case "home-quiet":
            workspace.home.reviews = []
            for index in workspace.chat.threads.indices { workspace.chat.threads[index].attention?.requests = [] }
            workspace.chat.threads.removeAll { ["t1", "t2"].contains($0.id) }
            workspace.path = WorkspacePath(tab: .home, routes: [])
        case "home-asleep":
            workspace.home.reach = .asleep
            workspace.home.seenAt = Calendar.current.date(byAdding: .minute, value: -43, to: .now)
            workspace.path = WorkspacePath(tab: .home, routes: [])
        case "home-tailscale":
            workspace.home.reach = .asleep; workspace.home.tailscaleOff = true
            workspace.path = WorkspacePath(tab: .home, routes: [])
        case "files", "files-filtered", "files-list", "files-filters", "files-folders": workspace.select(.files)
        case "files-partial": workspace.gallery.pretend(reading: nil); workspace.select(.files)
        case "files-waiting": workspace.gallery.pretend(reading: GalleryModel.busyMac); workspace.select(.files)
        case "files-projects":
            // The folders Atelier makes for chats without a project.
            for (index, id) in ["t6", "t5"].enumerated() {
                let folder = "w\(index)"
                workspace.gallery.projects.append(.init(projectId: folder, name: UUID().uuidString))
                if let place = workspace.chat.threads.firstIndex(where: { $0.id == id }) { workspace.chat.threads[place].projectId = folder }
            }
            workspace.select(.files)
        case "web-page":
            workspace.select(.files)
            if let item = workspace.gallery.remoteItems.first(where: { $0.ext == "html" }), let data = item.data { try? workspace.openArtifact(item, data: data) }
        case "search": workspace.select(.files); workspace.open(.search)
        case "attach-to-chat":
            workspace.select(.files); workspace.offered = workspace.gallery.remoteItems.first { $0.isFigure }
        case "figure", "figure-zone", "figure-remarks", "figure-actions", "compare": openFigure(scene, in: workspace)
        case "articles": workspace.select(.articles)
        case "articles-marks": workspace.select(.articles); workspace.open(.marks)
        case "articles-collection", "article", "articles-file": workspace.select(.articles); workspace.open(.shelf(.collection(12)))
        case "articles-plan": workspace.select(.articles); workspace.open(.shelf(.collection(4)))
        case "articles-favorites": workspace.select(.articles); workspace.open(.shelf(.favorites))
        case "articles-sort": workspace.select(.articles); workspace.open(.shelf(.all))
        case "articles-search": workspace.select(.articles); workspace.open(.articleSearch(.all))
        case "calculations": workspace.open(.calculations)
        case "calculation": workspace.open(.calculations); workspace.open(.calculation("c1"))
        case "calculation-stopped": workspace.open(.calculations); workspace.open(.calculation("c4"))
        case "settings": workspace.open(.settings(.main))
        case "appearance": workspace.open(.settings(.appearance))
        case "new-chat", "new-chat-place", "new-chat-settings":
            workspace.newChat = NewChatDraft(text: "Refais la carte de la figure 1, mais seulement avec les glaciers de plus de cinq kilomètres carrés.", files: Array(workspace.gallery.remoteItems.filter(\.isImage).prefix(1)), project: "p1", provider: scene == "new-chat-settings" ? "codex" : "claude", effort: scene == "new-chat-settings" ? "xhigh" : "high")
            workspace.path = WorkspacePath(tab: .home, routes: []); workspace.newChatRequested = true
        case _ where scene.hasPrefix("chat"): openChat(scene, in: workspace)
        case _ where scene.hasPrefix("pad"): fillPad(scene, in: workspace)
        default: _ = showDocument(scene, in: workspace)
        }
    }

    /// Both sides of the iPad.
    private static func fillPad(_ scene: String, in workspace: WorkspaceModel) {
        workspace.enterPad()
        guard scene != "pad-home" else { workspace.select(.files); return workspace.select(.home) }
        openChat(["pad", "pad-portrait"].contains(scene) ? "chat-request" : "chat", in: workspace)
        switch scene {
        case "pad-articles": workspace.select(.articles)
        case "pad-calculation": workspace.open(.calculations); workspace.open(.calculation("c1"))
        case "pad-article": Self.scene = "pdf"; _ = showDocument("pdf", in: workspace)
        case "pad-column": openFigure("figure", in: workspace); workspace.sidebarRequested = true
        default:
            openFigure("figure", in: workspace)
            Self.scene = "word-review"; _ = showDocument("word-review", in: workspace)
        }
    }
    /// A simulator driven by a script stays upright: the page lies down instead.
    static let liesDown: Bool = {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "--example"), arguments.indices.contains(index + 1) else { return false }
        return arguments[index + 1].hasPrefix("pad") && !["pad-portrait", "pad-column"].contains(arguments[index + 1])
    }()

    private static func openChat(_ scene: String, in workspace: WorkspaceModel) {
        guard let thread = workspace.chat.threads.first(where: { $0.id == "t1" }) else { return }
        workspace.chat.select(thread, workspace: workspace)
        workspace.chat.connection = .live; workspace.chat.live = true
        workspace.chat.effort = "high"; workspace.chat.permissionMode = .edits
        let running = ["chat-request", "chat-running"].contains(scene), start = Int(Date.now.timeIntervalSince1970 * 1000) - 180_000
        var events: [[String: Any]] = []
        var sequence = 0
        func add(_ kind: String, _ turn: String, _ fields: [String: Any] = [:]) {
            sequence += 1
            var event = fields
            event["kind"] = kind
            event["meta"] = ["eventId": "e\(sequence)", "turnId": turn, "threadId": "t1", "sequence": sequence, "itemId": fields["id"] ?? "i\(sequence)", "messageId": "m\(sequence)", "ts": start + sequence * 9_000]
            events.append(event)
        }
        guard scene != "chat-notes" else {
            let word = "/Users/t/Chapitre1/Chapitre1_v7.docx"
            add("user", "u1", ["text": "Revois ces passages.\n\n\(word) (p12) : « La neige fraîche réfléchit la plus grande part du rayonnement solaire, et cette part diminue quand ses grains grossissent. »\nCommentaire : Ajoute une référence.\n\n\(word) (p14-p15, bulle de Marie) : « 0,0021 par été »\nCommentaire : Par été ou par an ?\n\nanalyses/albedo.ipynb [5] (L2-3) : « pente = modele.params[\"annee\"]\nprint(pente) »\nCommentaire : (voir passage)"])
            add("text", "u1", ["text": "C’est fait. La référence est au paragraphe 12, et la pente est maintenant donnée **par an** au paragraphe 14, comme la calcule le cahier."])
            add("done", "u1")
            workspace.chat.applyHistoryBatch(events[...])
            return workspace.surface = .chat
        }
        add("user", "u1", ["text": "La pente tient-elle si on retire l’été 2021 ?"])
        add("started", "u1")
        add("thinking", "u1", ["text": "Il faut d’abord voir comment trace_albedo.py choisit les années, puis ajouter une option qui en retire une sans toucher aux données."])
        add("tool", "u1", ["id": "a1", "name": "Read", "status": "completed", "detail": "/Users/t/Chapitre1/figures/trace_albedo.py", "durationMs": 300])
        add("edit", "u1", ["id": "a2", "name": "Edit", "status": "completed", "files": [["path": "/Users/t/Chapitre1/figures/trace_albedo.py", "before": "ap.add_argument(\"--sortie\")\nargs = ap.parse_args()\n", "after": "ap.add_argument(\"--sortie\")\nap.add_argument(\"--sans\", type=int, nargs=\"*\", default=[])\nargs = ap.parse_args()\n"]]])
        if running {
            if scene == "chat-request" {
                add("interaction", "u1", ["requestId": "r1", "interactionType": "approval", "title": "Exécution de commande", "detail": "python trace_albedo.py --sans 2021", "state": "pending"])
            } else {
                workspace.home.reviews = []
                add("tool", "u1", ["id": "a3", "name": "Bash", "status": "in_progress", "command": "python trace_albedo.py --sans 2021"])
            }
        } else {
            add("tool", "u1", ["id": "a3", "name": "Bash", "status": "completed", "command": "python trace_albedo.py --sans 2021", "output": "pente = -0.0031 par an [-0.0048, -0.0014]", "durationMs": 18_000])
            add("text", "u1", ["text": "Oui. Sans 2021, la pente passe de **−0,0036** à **−0,0031** par an, et son intervalle reste sous zéro.\n\n| Région | Avec 2021 | Sans 2021 |\n| --- | --- | --- |\n| Rocheuses | −0,0041 | −0,0035 |\n| Côte | −0,0029 | −0,0026 |\n\nL’été 2021 accentue la pente, il ne la crée pas."])
            add("done", "u1")
        }
        workspace.chat.applyHistoryBatch(events[...])
        switch scene {
        case "chat-writing":
            workspace.draft = "Refais la figure avec cette pente et mets l’étiquette 2018 au-dessus"
            workspace.chat.attachments = Array(workspace.gallery.remoteItems.filter { $0.isImage || $0.ext == "csv" }.prefix(2))
            workspace.chat.quotePassage("L’été 2021 accentue la pente, il ne la crée pas.", from: "e8")
        case "chat-settings-old":
            workspace.home.reach = .asleep
            workspace.chat.providersAt = Calendar.current.date(bySettingHour: 21, minute: 24, second: 0, of: .now)
        case "chat-models":
            workspace.chat.threads[0].provider = "opencode"; workspace.chat.selected?.provider = "opencode"
            workspace.chat.model = "opencode-go/kimi-k3"
        case "chat-asleep":
            workspace.home.reach = .asleep; workspace.chat.connection = .reconnecting; workspace.chat.live = false
            workspace.draft = "Refais la figure avec l’intervalle à 95 %."
            workspace.chat.enqueue(workspace: workspace)
        case "chat-running":
            workspace.draft = "Garde les mêmes couleurs que la figure 2."
            workspace.chat.enqueue(workspace: workspace)
        default: break
        }
        workspace.surface = .chat
    }

    // MARK: A figure

    private static func openFigure(_ scene: String, in workspace: WorkspaceModel) {
        guard let item = workspace.gallery.remoteItems.first(where: { $0.name == "fig3_pentes.png" }), let data = item.data else { return }
        let ms = Date.now.timeIntervalSince1970 * 1000
        workspace.select(.files)
        do { try workspace.openArtifact(item, data: data) } catch { assertionFailure("Figure illisible : \(error)"); return }
        guard let history = decode(FigureModel.History.self, [
            "versions": [
                ["version": 3, "hash": "h3", "created": ms - 22 * 60_000, "notes": [String]()],
                ["version": 2, "hash": "h2", "created": ms - 26 * 3_600_000, "notes": ["Mets l’étiquette 2018 au-dessus de la courbe.", "Même échelle que la figure 2."]],
                ["version": 1, "hash": "h1", "created": ms - 75 * 3_600_000, "notes": ["Ajoute la Côte."]]
            ],
            "current": 3, "script": ["fileId": "f-trace_albedo.py", "name": "figures/trace_albedo.py"]
        ]) else { return }
        let figure = workspace.figure
        figure.apply(history)
        if let old = Self.figure(seed: 5) { figure.keep(old, for: "h2") }
        if let first = Self.figure(seed: 6) { figure.keep(first, for: "h1") }
        switch scene {
        case "figure-zone", "figure-remarks":
            figure.add(CGRect(x: 0.6, y: 0.42, width: 0.24, height: 0.2))
            figure.marks[0].text = "Mets l’étiquette 2018 au-dessus de la courbe"
            guard scene == "figure-remarks" else { return }
            figure.add(CGRect(x: 0.16, y: 0.34, width: 0, height: 0))
            figure.marks[1].text = "Ce point sort de l’intervalle : vérifie-le"
            figure.finish()
        case "compare": workspace.open(.compare)
        default: break
        }
    }

    // MARK: Files

    private static func files(now: Date) -> [GalleryArtifact] {
        func file(_ name: String, folder: String, data: Data? = nil, favorite: Bool = false, hours: Double, versions: Int? = nil, status: FileStatus? = nil, archive: Bool = false) -> GalleryArtifact {
            GalleryArtifact(name: name, data: data, fileID: "f-" + name, projectID: "p1", size: data?.count ?? 40_000, favorite: favorite, status: status, version: "3", folder: folder, archive: archive,
                            modifiedAt: now.addingTimeInterval(-hours * 3600), versions: versions)
        }
        return [
            file("chapitre1.docx", folder: "manuscrit", data: word(now: now), hours: 0.15),
            file("article.tex", folder: "manuscrit", data: Data(latex.utf8), hours: 3),
            file("references.bib", folder: "manuscrit", data: Data(bibliography.utf8), hours: 120),
            file("notes.md", folder: "manuscrit", data: Data(markdown.utf8), hours: 30),
            file("notes.pdf", folder: "manuscrit", data: WorkspaceModel.initialPDFData, hours: 27),
            file("pentes.csv", folder: "resultats", data: Data(table.utf8), hours: 5),
            file("ecart_2018.ipynb", folder: "resultats", data: notebook(picture: figure(seed: 7)), hours: 28),
            file("fig3_pentes.png", folder: "figures", data: figure(seed: 3), favorite: true, hours: 0.4, versions: 3, status: .chosen),
            file("fig2_carte.png", folder: "figures", data: figure(seed: 2), hours: 26, versions: 2, status: .candidate),
            file("fig1_series.png", folder: "figures", data: figure(seed: 1), hours: 75, versions: 1),
            file("essai_sans2021.png", folder: "figures/explorations", data: figure(seed: 4), hours: 2, versions: 1, status: .draft),
            file("trace_albedo.py", folder: "figures", data: Data(script.utf8), hours: 0.5),
            // The bytes are those of the picture the Mac makes of a drawing.
            file("fig4_regions.svg", folder: "figures", data: figure(seed: 8), favorite: true, hours: 1.2, versions: 2),
            file("carte_interactive.html", folder: "resultats", data: Data(webPage.utf8), hours: 50),
            file("regions.xlsx", folder: "resultats", hours: 24 * 19),
            file("modele.jl", folder: "scripts", data: Data("using CSV, DataFrames, Turing\n\n# Une pente par région, partagée entre glaciers.\n@model function pentes(y, x, r)\n    σ ~ truncated(Normal(0, 0.1); lower=0)\n    β ~ filldist(Normal(0, 0.01), 11)\nend\n".utf8), hours: 24 * 34),
            file("fig3_pentes_v1.png", folder: "_archives/2026-10", data: figure(seed: 9), hours: 24 * 60, archive: true)
        ]
    }
    private static let webPage = """
    <!doctype html><html lang="fr"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Carte interactive</title>
    <style>body{font:17px -apple-system;margin:24px;color:#222;background:#fff}svg{width:100%}button{font:inherit;padding:10px 16px;border:0;border-radius:18px;background:#e9e7e2}</style>
    <h1>Carte interactive</h1><p>Albédo moyen de juillet, par glacier.</p>
    <svg viewBox="0 0 300 200"><rect width="300" height="200" rx="10" fill="#eef1f4"/><g id="g"></g></svg><p><button id="b">Changer de région</button></p>
    <script>let k=1;const draw=()=>{g.innerHTML='';for(let i=0;i<40;i++){const x=20+(i*37*k)%260,y=20+(i*53*k)%160;g.innerHTML+=`<circle cx="${x}" cy="${y}" r="${3+i%6}" fill="hsl(${205+i%20} 45% ${40+i%35}%)"/>`}};draw();b.onclick=()=>{k++;draw()}</script></html>
    """
    /// A plain chart, drawn here so that no real figure ships with the app.
    static func figure(seed: Int) -> Data? {
        let size = CGSize(width: 900, height: 600)
        return UIGraphicsImageRenderer(size: size).image { context in
            UIColor.white.setFill(); context.fill(CGRect(origin: .zero, size: size))
            UIColor(white: 0.25, alpha: 1).setStroke()
            let axes = UIBezierPath(); axes.lineWidth = 3
            axes.move(to: CGPoint(x: 90, y: 50)); axes.addLine(to: CGPoint(x: 90, y: 520)); axes.addLine(to: CGPoint(x: 850, y: 520)); axes.stroke()
            for (line, color) in [UIColor(red: 0.16, green: 0.38, blue: 0.62, alpha: 1), UIColor(red: 0.78, green: 0.38, blue: 0.25, alpha: 1)].enumerated() {
                color.setStroke()
                let path = UIBezierPath(); path.lineWidth = 6; path.lineJoinStyle = .round
                for step in 0..<9 {
                    let x = 110 + Double(step) * 88
                    let y = 170 + Double(line) * 130 + Double(step) * 14 + sin(Double(step * (seed + line + 1))) * 34
                    if step == 0 { path.move(to: CGPoint(x: x, y: y)) } else { path.addLine(to: CGPoint(x: x, y: y)) }
                }
                path.stroke()
            }
        }.pngData()
    }
}

#if targetEnvironment(simulator)
/// The iPad on its side, for the photographs of CI.
struct ExampleLandscape: ViewModifier {
    func body(content: Content) -> some View {
        if ExampleWorkspace.liesDown {
            GeometryReader { space in
                content.frame(width: space.size.height, height: space.size.width)
                    .rotationEffect(.degrees(90))
                    .frame(width: space.size.width, height: space.size.height)
            }
            .ignoresSafeArea()
            // It stays upright too, over the page that lies down.
            .statusBarHidden()
        } else { content }
    }
}
#endif
