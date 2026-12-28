import Foundation

/// Links the app answers: `atelier-native://pair?address=…&code=…` copied from
/// the Mac, and `atelier-native://thread/{threadId}` opened by a notification
/// (the ntfy app) to return to one conversation.
enum AtelierLink: Equatable {
    case pair(String)
    case thread(String)
    init?(_ url: URL) {
        guard url.scheme?.lowercased() == "atelier-native" else { return nil }
        switch url.host?.lowercased() {
        case "pair": self = .pair(url.absoluteString)
        case "thread":
            // The Mac percent-encodes the id as a single path segment, `/` included
            // (`%2F`), so it is decoded from the raw path rather than split.
            let segment = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath
                .trimmingCharacters(in: CharacterSet(charactersIn: "/")) ?? ""
            guard let id = segment.removingPercentEncoding, !id.isEmpty else { return nil }
            self = .thread(id)
        default: return nil
        }
    }
    /// The Mac a pairing link points to, shown before replacing a saved pairing.
    static func pairingHost(_ link: String) -> String? {
        guard let address = URLComponents(string: link)?.queryItems?.first(where: { $0.name == "address" })?.value,
              let host = URL(string: address.trimmingCharacters(in: .whitespacesAndNewlines))?.host, !host.isEmpty else { return nil }
        return host
    }
    static func replacementMessage(_ link: String) -> String {
        guard let host = pairingHost(link) else { return "Ce lien remplace l’association actuelle avec le Mac." }
        return "Ce lien associe cet appareil à « \(host) ». L’association actuelle sera remplacée."
    }
}

extension WorkspaceModel {
    /// Shows the chat named by a link when this iPhone knows it (after loading
    /// the list if needed), else the home screen.
    func openThread(id: String) async {
        sidebarRequested = false
        if !chat.threads.contains(where: { $0.id == id }) {
            // A catalog refresh already under way (the app is launching) is
            // awaited rather than skipped by `loadCatalog`'s own guard.
            var waited = 0
            while chat.loading && waited < 100 {
                do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
                waited += 1
            }
            if !chat.threads.contains(where: { $0.id == id }) {
                await chat.loadCatalog(using: gallery, refreshProviders: false)
            }
        }
        if let thread = chat.threads.first(where: { $0.id == id }) {
            chat.select(thread, workspace: self)
        } else {
            surface = .home
        }
    }
}
