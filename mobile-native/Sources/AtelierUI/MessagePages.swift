import UIKit
import WebKit

@MainActor protocol MessagePageReader: AnyObject {
    func pageSaid(_ message: WKScriptMessage)
}

/// A web page that can draw a message, and what it says until someone reads it.
@MainActor struct MessagePage {
    /// WebKit keeps the relay alive, and the relay keeps nothing: whoever shows
    /// the page can leave at any time.
    @MainActor final class Relay: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        private(set) var ready = false
        private(set) var lost = false
        weak var reader: (any MessagePageReader)?
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.frameInfo.isMainFrame, (message.body as? [String: Any])?["kind"] as? String == "ready" { ready = true }
            reader?.pageSaid(message)
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { lost = true }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { lost = true }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { lost = true }
    }
    let view: QuotingWebView
    let relay: Relay
    /// Loaded in advance, out of the screen.
    var prepared = false

    static func load(width: CGFloat) -> MessagePage {
        let relay = Relay(), configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = RichWebSession.dataStore
        configuration.userContentController.add(relay, name: "chat")
        let view = QuotingWebView(frame: CGRect(x: 0, y: 0, width: width, height: 28), configuration: configuration)
        view.isOpaque = false; view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear; view.scrollView.isScrollEnabled = false
        view.navigationDelegate = relay
        if let folder = Bundle.module.url(forResource: "ChatRenderer", withExtension: nil) {
            view.loadFileURL(folder.appendingPathComponent("index.html"), allowingReadAccessTo: folder)
        }
        return MessagePage(view: view, relay: relay)
    }
}

/// A few pages loaded in advance: loading one takes longer than drawing a
/// message in it, and used to be paid by each message that came on screen.
/// They are made while nothing moves, and given back when memory runs short.
@MainActor final class MessagePages: NSObject {
    static let shared = MessagePages()
    /// The width of the last message shown: the next one is measured right at once.
    var width: CGFloat = 350
    private(set) var waiting: [MessagePage] = []
    /// None until the app asks: a view shown alone loads its own page.
    private(set) var wanted = 0
    private var filling: Task<Void, Never>?

    func prepare(_ count: Int = 3) {
        if wanted == 0 {
            let center = NotificationCenter.default
            center.addObserver(self, selector: #selector(giveBack), name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
            center.addObserver(self, selector: #selector(giveBack), name: UIApplication.didEnterBackgroundNotification, object: nil)
            center.addObserver(self, selector: #selector(comeBack), name: UIApplication.didBecomeActiveNotification, object: nil)
        }
        wanted = count
        fill(after: .milliseconds(300))
    }
    func stop() {
        wanted = 0
        NotificationCenter.default.removeObserver(self)
        giveBack()
    }
    /// A page to draw in: one that waits, else a new one.
    func take() -> MessagePage {
        defer { if wanted > 0 { fill(after: .seconds(1)) } }
        waiting.removeAll { $0.relay.lost }
        // The first one asked for is the most likely to be ready.
        guard !waiting.isEmpty else { return .load(width: 0) }
        var page = waiting.removeFirst()
        page.prepared = true
        return page
    }
    private func fill(after rest: Duration) {
        filling?.cancel()
        filling = Task { [weak self] in
            do {
                try await Task.sleep(for: rest)
                while let self, self.waiting.count < self.wanted {
                    guard UIApplication.shared.applicationState != .background else { return }
                    self.waiting.append(.load(width: self.width))
                    try await Task.sleep(for: .milliseconds(150))
                }
            } catch {}
        }
    }
    @objc private func giveBack() { filling?.cancel(); filling = nil; waiting = [] }
    @objc private func comeBack() { if wanted > 0 { fill(after: .seconds(1)) } }
}
