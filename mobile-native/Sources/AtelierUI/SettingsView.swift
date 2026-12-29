import SwiftUI
import UserNotifications
import Vision
import VisionKit

enum SettingsPage: Hashable, Identifiable {
    case main, mac, model, permissions, notifications, appearance, projects, pairing
    var id: Self { self }
}

/// Rows on a raised card, with thin rules between them.
struct CardGroup<Content: View>: View {
    var title: String? = nil
    var note: String? = nil
    /// Where the rules start: under the words of the rows.
    var rule: CGFloat = 14
    /// The room above, less where another heading comes first.
    var top: CGFloat = 16
    @ViewBuilder var content: Content
    init(_ title: String? = nil, note: String? = nil, rule: CGFloat = 14, top: CGFloat = 16, @ViewBuilder content: () -> Content) {
        self.title = title; self.note = note; self.rule = rule; self.top = top; self.content = content()
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let title { CardTitle(title) }
            VStack(spacing: 0) {
                Group(subviews: content) { rows in
                    ForEach(rows) { row in
                        if row.id != rows.first?.id { Rectangle().fill(AtelierTheme.separator).frame(height: 1).padding(.leading, rule) }
                        row
                    }
                }
            }
            .atelierRaised(cornerRadius: AtelierTheme.panelRadius, shadow: 8)
            if let note {
                Text(note).font(.footnote).foregroundStyle(AtelierTheme.secondaryText)
                    .padding(.horizontal, 14).padding(.top, 2)
            }
        }
        .padding(.horizontal, 12).padding(.top, top)
    }
}

/// The heading of a card, on the line of its words.
struct CardTitle: View {
    let title: String
    var value: String? = nil
    init(_ title: String, value: String? = nil) { self.title = title; self.value = value }
    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title).foregroundStyle(AtelierTheme.secondaryText).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            if let value { Text(value).foregroundStyle(AtelierTheme.text).accessibilityHidden(true) }
        }
        .font(.subheadline).padding(.horizontal, 14)
    }
}

/// One line of a card: what it is, its value, and where it leads.
struct CardRow: View {
    let title: String
    /// A second line, under the title.
    var detail: String? = nil
    var symbol: String? = nil
    /// How far one is, in place of the symbol.
    var progress: Double? = nil
    var value: String? = nil
    var leads = false
    var destructive = false
    var body: some View {
        HStack(spacing: 12) {
            if let progress { ProgressRing(fraction: progress).frame(width: 26) }
            else if let symbol { Image(systemName: symbol).font(.system(size: 18)).foregroundStyle(AtelierTheme.text2).frame(width: 26) }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).foregroundStyle(destructive ? AtelierTheme.red : AtelierTheme.text).lineLimit(detail == nil ? nil : 1)
                if let detail { Text(detail).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).lineLimit(1) }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 8)
            if let value { Text(value).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).lineLimit(1).monospacedDigit() }
            if leads { Image(systemName: "chevron.right").font(.footnote.weight(.medium)).foregroundStyle(AtelierTheme.tertiaryText) }
        }
        .padding(.horizontal, 14).padding(.vertical, detail == nil ? 0 : 9).frame(minHeight: 48)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// A switch on a card, neutral when it is on.
struct CardToggle: View {
    let title: String
    @Binding var isOn: Bool
    init(_ title: String, isOn: Binding<Bool>) { self.title = title; _isOn = isOn }
    var body: some View {
        Toggle(title, isOn: $isOn).tint(AtelierTheme.text2)
            .padding(.horizontal, 14).frame(minHeight: 48)
    }
}

struct SettingsPageView: View {
    @Bindable var workspace: WorkspaceModel
    let page: SettingsPage
    let open: (SettingsPage) -> Void
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                switch page {
                case .main: MainSettings(workspace: workspace, open: open)
                case .mac: MacSettings(workspace: workspace, open: open)
                case .model: StartModelSettings(workspace: workspace)
                case .permissions: PermissionSettings(chat: workspace.chat)
                case .notifications: NotificationSettings(gallery: workspace.gallery)
                case .appearance: AppearanceSettings()
                case .projects: ProjectSettings(workspace: workspace)
                case .pairing: PairingView(workspace: workspace)
                }
            }.padding(.bottom, 32)
        }
        .background(AtelierTheme.background)
        .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
    }
    private var title: String {
        switch page {
        case .main: "Réglages"; case .mac: "Ton Mac"; case .model: "Modèle de départ"; case .permissions: "Autorisations"
        case .notifications: "Notifications"; case .appearance: "Allure"; case .projects: "Projets affichés"; case .pairing: "Associer un Mac"
        }
    }
}

/// On iPad the settings open in a sheet with their own way back.
struct SettingsSheet: View {
    let workspace: WorkspaceModel
    @State private var path: [SettingsPage]
    init(workspace: WorkspaceModel, page: SettingsPage) {
        self.workspace = workspace
        _path = State(initialValue: page == .main ? [] : [page])
    }
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack(path: $path) {
            SettingsPageView(workspace: workspace, page: .main) { path.append($0) }
                .navigationDestination(for: SettingsPage.self) { page in
                    SettingsPageView(workspace: workspace, page: page) { path.append($0) }
                }
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Fermer", systemImage: "xmark") { dismiss() } } }
        }
        .onChange(of: workspace.gallery.connectionRevision) { _, _ in dismiss() }
    }
}

private struct MainSettings: View {
    let workspace: WorkspaceModel
    let open: (SettingsPage) -> Void
    @AppStorage("atelier.appearance") private var appearance = "system"
    @AppStorage(StartModel.providerKey) private var startProvider = ""
    @AppStorage(StartModel.modelKey) private var startModel = ""
    var body: some View {
        let chat = workspace.chat
        CardGroup {
            row(.mac, workspace.gallery.macName, "laptopcomputer", workspace.gallery.hasAddress ? (workspace.home.reach == .asleep ? "Ne répond pas" : "Connecté") : "Aucun")
        }
        CardGroup("Chat") {
            row(.model, "Modèle de départ", "sparkles", StartModel.label(provider: startProvider, model: startModel, in: chat.providers))
            row(.permissions, "Autorisations", "checkmark.shield", chat.permissionMode.title)
        }
        CardGroup(AtelierText.device) {
            row(.notifications, "Notifications", "bell", nil)
            row(.appearance, "Allure", "circle.lefthalf.filled", appearance == "dark" ? "Sombre" : appearance == "light" ? "Clair" : "Automatique")
            row(.projects, "Projets affichés", "folder", projects)
        }
    }
    private var projects: String? {
        let all = workspace.gallery.namedProjects, hidden = workspace.sidebarPreferences.settings.hidden
        guard !all.isEmpty else { return nil }
        return "\(all.filter { !hidden.contains($0.id) }.count) sur \(all.count)"
    }
    private func row(_ page: SettingsPage, _ title: String, _ symbol: String, _ value: String?) -> some View {
        Button { open(page) } label: { CardRow(title: title, symbol: symbol, value: value, leads: true) }.buttonStyle(.plain)
    }
}

private struct MacSettings: View {
    @Bindable var workspace: WorkspaceModel
    let open: (SettingsPage) -> Void
    @State private var forgetting = false
    var body: some View {
        let gallery = workspace.gallery
        if gallery.hasAddress {
            CardGroup(note: "L’\(AtelierText.device) parle à ton Mac par ton réseau privé. Rien ne passe par un serveur d’Atelier.") {
                CardRow(title: "État", value: workspace.home.reach != .asleep ? "Connecté" : workspace.home.tailscaleOff ? "Tailscale déconnecté" : "Ne répond pas")
                if let seen = workspace.home.seenAt { CardRow(title: "Dernière nouvelle", value: AtelierText.moment(seen)) }
                if let host = gallery.macHost { CardRow(title: "Adresse", value: host) }
            }
        }
        CardGroup(note: gallery.hasAddress ? "Tes annotations faites ici restent dans l’\(AtelierText.device)." : nil) {
            Button { open(.pairing) } label: { CardRow(title: gallery.hasAddress ? "Associer un autre Mac" : "Associer un Mac", leads: true) }.buttonStyle(.plain)
            if gallery.hasAddress {
                Button { forgetting = true } label: { CardRow(title: "Oublier ce Mac", destructive: true) }.buttonStyle(.plain)
            }
        }
        .confirmationDialog("Oublier ce Mac ?", isPresented: $forgetting, titleVisibility: .visible) {
            Button("Oublier ce Mac", role: .destructive) { workspace.forgetMac() }
        } message: { Text("Il faudra un nouveau lien pour revenir. Tes annotations et tes brouillons restent dans l’\(AtelierText.device).") }
    }
}

/// The assistant and model a new chat starts with.
enum StartModel {
    static let providerKey = "atelier.start.provider", modelKey = "atelier.start.model"
    @MainActor static func provider(in providers: [RemoteChatModel.Provider], id: String) -> RemoteChatModel.Provider? {
        providers.first { $0.id == id } ?? providers.first { $0.id == "codex" } ?? providers.first
    }
    @MainActor static func label(provider id: String, model: String, in providers: [RemoteChatModel.Provider]) -> String? {
        guard let provider = provider(in: providers, id: id) else { return nil }
        let model = provider.id == id && provider.offers(model) ? model : provider.defaultModel
        return model.isEmpty ? provider.shortLabel : provider.name(of: model)
    }
}

private struct StartModelSettings: View {
    let workspace: WorkspaceModel
    @AppStorage(StartModel.providerKey) private var startProvider = ""
    @AppStorage(StartModel.modelKey) private var startModel = ""
    private var chat: RemoteChatModel { workspace.chat }
    var body: some View {
        MacListNotice(workspace: workspace)
        let current = StartModel.provider(in: chat.creationProviders, id: startProvider)
        ForEach(chat.creationProviders) { provider in
            let start = startProvider == provider.id && provider.offers(startModel) ? startModel : provider.defaultModel
            CardGroup(provider.shortLabel) {
                if provider.choices.isEmpty { choice("Modèle du Mac", provider, "", selected: current?.id == provider.id) }
                ForEach(provider.choices, id: \.self) { model in
                    choice(provider.name(of: model), provider, model, selected: current?.id == provider.id && provider.isSame(model, start))
                }
            }
        }
        if chat.creationProviders.isEmpty { EmptyNote(title: "Les modèles viennent du Mac", detail: "Ils paraîtront dès qu’il répondra.").padding(.top, 60) }
        Color.clear.frame(height: 0).task { try? await chat.refreshProviders(using: workspace.gallery, olderThan: 60) }
    }
    private func choice(_ name: String, _ provider: RemoteChatModel.Provider, _ model: String, selected: Bool) -> some View {
        Button { startProvider = provider.id; startModel = model } label: { CheckRow(title: name, selected: selected) }.buttonStyle(.plain)
    }
}

struct CheckRow: View {
    let title: String
    var detail: String? = nil
    let selected: Bool
    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).foregroundStyle(AtelierTheme.text)
                if let detail { Text(detail).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).fixedSize(horizontal: false, vertical: true) }
            }.frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "checkmark").font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text).opacity(selected ? 1 : 0)
        }
        .padding(.horizontal, 14).padding(.vertical, 11).frame(minHeight: 48)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine).accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct PermissionSettings: View {
    @Bindable var chat: RemoteChatModel
    var body: some View {
        CardGroup(note: "Ce choix vaut pour tous les chats de cet \(AtelierText.device). Le Mode plan se choisit dans un chat. Un assistant sans mode Auto prend Éditions auto.", rule: 54) {
            ForEach(ChatPermissionMode.lasting) { mode in
                Button { chat.permissionMode = mode } label: { PermissionRow(mode: mode, selected: chat.permissionMode == mode) }
                    .buttonStyle(.plain)
            }
        }
    }
}

private struct ProjectSettings: View {
    let workspace: WorkspaceModel
    var body: some View {
        let preferences = workspace.sidebarPreferences
        CardGroup(note: "Un projet retiré garde ses chats et ses fichiers. La recherche les trouve toujours.") {
            ForEach(workspace.gallery.namedProjects) { project in
                CardToggle(project.name, isOn: Binding(get: { !preferences.settings.hidden.contains(project.id) }, set: { preferences.setHidden(project.id, !$0) }))
            }
        }
    }
}

private struct AppearanceSettings: View {
    @AppStorage("atelier.appearance") private var appearance = "system"
    @AppStorage("atelier.textSize") private var textSize = "standard"
    @AppStorage("atelier.contrast") private var contrast = false
    @AppStorage("atelier.haptics") private var haptics = true
    private static let sizes = ["small", "standard", "large"]
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            theme("system", "Automatique"); theme("light", "Clair"); theme("dark", "Sombre")
        }.padding(.horizontal, 16).padding(.top, 16)
        VStack(alignment: .leading, spacing: 10) {
            Text("Taille du texte").font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
            HStack(spacing: 14) {
                Text("A").font(.footnote)
                Slider(value: Binding(get: { Double(Self.sizes.firstIndex(of: textSize) ?? 1) }, set: { textSize = Self.sizes[max(0, min(2, Int($0.rounded())))] }), in: 0...2, step: 1)
                    .tint(AtelierTheme.text2).accessibilityLabel("Taille du texte")
                    .accessibilityValue(textSize == "small" ? "Petite" : textSize == "large" ? "Grande" : "Normale")
                Text("A").font(.title2)
            }.foregroundStyle(AtelierTheme.text2)
            Text("La pente reste négative dans les trois régions, avec ou sans 2021.")
                .font(.system(size: 17 * AtelierTheme.textScale(textSize))).foregroundStyle(AtelierTheme.text)
        }.padding(.horizontal, 26).padding(.top, 24)
        CardGroup {
            CardToggle("Contraste renforcé", isOn: $contrast)
            CardToggle("Retours tactiles", isOn: $haptics)
        }
    }
    private func theme(_ value: String, _ title: String) -> some View {
        let selected = appearance == value
        return Button { appearance = value } label: {
            VStack(spacing: 8) {
                ThemeThumb(kind: value).frame(height: 104)
                    .overlay { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(selected ? AtelierTheme.text2 : AtelierTheme.separator, lineWidth: selected ? 2 : 1) }
                Text(title).font(.footnote.weight(selected ? .semibold : .regular)).foregroundStyle(selected ? AtelierTheme.text : AtelierTheme.secondaryText)
            }.frame(maxWidth: .infinity)
        }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// A chat in miniature, in the colours it would have.
private struct ThemeThumb: View {
    let kind: String
    var body: some View {
        ZStack {
            if kind != "dark" { page.environment(\.colorScheme, .light) }
            if kind == "dark" { page.environment(\.colorScheme, .dark) }
            if kind == "system" { page.environment(\.colorScheme, .dark).mask { Slant() } }
        }.clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
    private var page: some View {
        VStack(alignment: .leading, spacing: 8) {
            RoundedRectangle(cornerRadius: 6).fill(AtelierTheme.controlStrong).frame(width: 46, height: 16).frame(maxWidth: .infinity, alignment: .trailing)
            Capsule().fill(AtelierTheme.control).frame(height: 6)
            Capsule().fill(AtelierTheme.control).frame(width: 40, height: 6)
        }.padding(12).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom).background(AtelierTheme.background)
    }
    private struct Slant: Shape {
        func path(in rect: CGRect) -> Path {
            Path { path in
                path.move(to: CGPoint(x: rect.width * 0.62, y: 0)); path.addLine(to: CGPoint(x: rect.width, y: 0))
                path.addLine(to: CGPoint(x: rect.width, y: rect.height)); path.addLine(to: CGPoint(x: rect.width * 0.38, y: rect.height)); path.closeSubpath()
            }
        }
    }
}

private struct NotificationSettings: View {
    let gallery: GalleryModel
    @AppStorage("atelier.notifications") private var enabled = false
    @AppStorage("atelier.notificationPreview") private var preview = false
    @State private var remote: RemoteNotifySettings?
    @State private var busy = false
    @State private var error: String?
    @State private var notice: String?
    @Environment(\.openURL) private var openURL
    var body: some View {
        CardGroup("Quand l’app est ouverte") {
            CardToggle("M’avertir d’une réponse ou d’une demande", isOn: Binding(get: { enabled }, set: { ask($0) }))
            if enabled { CardToggle("Montrer le titre du chat", isOn: $preview) }
        }
        CardGroup("Quand l’app est fermée", note: "Passe par l’app gratuite ntfy. Toucher une alerte rouvre le bon chat.") {
            if let remote {
                CardToggle("Alertes par ntfy", isOn: binding("enabled", remote.enabled)).disabled(busy)
                if remote.enabled {
                    CardToggle("Seulement loin du Mac", isOn: binding("onlyWhenAway", remote.onlyWhenAway)).disabled(busy)
                    CardToggle("Montrer le titre du chat", isOn: binding("preview", remote.preview)).disabled(busy)
                }
                if let link = remote.subscribeUrl, let url = URL(string: link) {
                    Button { openURL(url) } label: { CardRow(title: "S’abonner dans ntfy", leads: true) }.buttonStyle(.plain)
                    Button { UIPasteboard.general.string = link; notice = "Lien copié." } label: { CardRow(title: "Copier le lien d’abonnement") }.buttonStyle(.plain)
                }
                Button { Task { await update(["test": true], revertingTo: remote, notice: "Alerte d’essai envoyée. Elle arrive dans ntfy dans quelques secondes.") } } label: { CardRow(title: "Envoyer une alerte d’essai") }
                    .buttonStyle(.plain).disabled(busy)
            } else if gallery.connected {
                Button { Task { await load() } } label: { CardRow(title: busy ? "Lecture des réglages du Mac…" : "Réessayer") }.buttonStyle(.plain).disabled(busy)
            } else { CardRow(title: "Associe d’abord un Mac") }
        }
        if let error { NoticeLine(text: error) }
        if let notice { Text(notice).font(.footnote).foregroundStyle(AtelierTheme.secondaryText).padding(.horizontal, 26).padding(.top, 10) }
        Color.clear.frame(height: 0).task { await load() }
    }
    private func ask(_ on: Bool) {
        guard on else { enabled = false; return }
        Task {
            do {
                enabled = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
                if !enabled { error = "Les notifications d’Atelier sont coupées dans les Réglages de l’\(AtelierText.device)." }
            } catch { self.error = error.localizedDescription }
        }
    }
    /// Shows the change at once; the Mac's answer, or the previous state on failure, follows.
    private func binding(_ key: String, _ value: Bool) -> Binding<Bool> {
        Binding(get: { value }, set: { on in
            let previous = remote
            switch key {
            case "enabled": remote?.enabled = on
            case "onlyWhenAway": remote?.onlyWhenAway = on
            default: remote?.preview = on
            }
            Task { await update([key: on], revertingTo: previous) }
        })
    }
    private func load() async {
        guard gallery.connected, !busy else { return }
        busy = true; error = nil
        defer { busy = false }
        do { remote = try await gallery.remoteNotifySettings() }
        catch { if !Task.isCancelled { self.error = GalleryModel.remoteNotifyMessage(error) } }
    }
    private func update(_ changes: [String: Bool], revertingTo previous: RemoteNotifySettings?, notice: String? = nil) async {
        busy = true; error = nil; self.notice = nil
        defer { busy = false }
        do { remote = try await gallery.updateRemoteNotify(changes); self.notice = notice }
        catch { remote = previous; self.error = GalleryModel.remoteNotifyMessage(error) }
    }
}

/// First opening, or another Mac: aim at the code the Mac shows, or paste its link.
struct PairingView: View {
    let workspace: WorkspaceModel
    var welcomes = false
    @State private var scans = false
    @State private var error: String?
    @State private var busy = false
    var body: some View {
        VStack(spacing: 12) {
            if welcomes {
                Text("Associe ton Mac").font(.title.weight(.semibold)).kerning(-0.5).foregroundStyle(AtelierTheme.text)
            }
            Text("Sur le Mac, dans les réglages d’Atelier : Général, Avancé, Appareils distants, puis Ajouter. " + (CodeScanner.available ? "Vise le code, ou colle le lien." : "Copie le lien, puis colle-le ici."))
                .foregroundStyle(AtelierTheme.text2).multilineTextAlignment(.center).frame(maxWidth: 320)
            if CodeScanner.available {
                Group {
                    if scans { CodeScanner { link in scans = false; connect(link) } }
                    else {
                        Button { scans = true } label: {
                            VStack(spacing: 10) {
                                Image(systemName: "qrcode.viewfinder").font(.system(size: 44, weight: .light))
                                Text("Viser le code").font(.callout.weight(.medium))
                            }.frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(Rectangle())
                        }.buttonStyle(.plain).foregroundStyle(AtelierTheme.text)
                    }
                }
                .frame(width: 240, height: 240)
                .background(AtelierTheme.control)
                .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                .padding(.vertical, 16)
            }
            if let error { NoticeLine(text: error) }
            PasteButton(payloadType: String.self) { values in
                if let link = values.first { Task { @MainActor in connect(link) } }
            }
            .buttonBorderShape(.capsule).tint(AtelierTheme.controlStrong).disabled(busy)
            if busy { WorkRing().padding(.top, 8) }
        }
        .padding(.horizontal, 24).padding(.top, 32).frame(maxWidth: .infinity)
    }
    private func connect(_ link: String) {
        guard let url = URL(string: link.trimmingCharacters(in: .whitespacesAndNewlines)), case .pair(let value) = AtelierLink(url) else {
            error = "Ce n’est pas un lien d’association d’Atelier. Il commence par atelier-native."
            return
        }
        error = nil; busy = true
        Task {
            defer { busy = false }
            do { try await workspace.pair(value) } catch { self.error = error.localizedDescription }
        }
    }
}

/// The camera, looking for one code.
struct CodeScanner: UIViewControllerRepresentable {
    let found: (String) -> Void
    @MainActor static var available: Bool { DataScannerViewController.isSupported }
    func makeCoordinator() -> Coordinator { Coordinator(found: found) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced, isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }
    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        context.coordinator.found = found
        if !scanner.isScanning { try? scanner.startScanning() }
    }
    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) { scanner.stopScanning() }
    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var found: (String) -> Void
        private var done = false
        init(found: @escaping (String) -> Void) { self.found = found }
        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in addedItems where !done {
                guard case .barcode(let code) = item, let text = code.payloadStringValue, text.hasPrefix("atelier-native") else { continue }
                done = true; found(text)
            }
        }
    }
}
