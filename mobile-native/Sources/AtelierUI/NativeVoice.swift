import SwiftUI
@preconcurrency import AVFoundation
@preconcurrency import Speech
import UserNotifications

@MainActor @Observable final class NativeVoice {
    static let shared = NativeVoice()
    private let speaker = AVSpeechSynthesizer()
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var generation = UUID()
    var starting = false
    var recording = false
    var transcript = ""
    var error: String?
    /// The last loudness heard, from 0 to 1, oldest first.
    private(set) var levels: [Float] = []
    private(set) var startedAt: Date?
    static let levelCount = 34
    /// The message being read aloud.
    private(set) var speaking: String?
    @ObservationIgnored private var utterance: ObjectIdentifier?
    @ObservationIgnored private let listener = SpeechListener()
    func speak(_ text: String, id: String = "") {
        speaker.delegate = listener
        speaker.stopSpeaking(at: .immediate)
        let spoken = AVSpeechUtterance(string: PlainMarkdown.spoken(text))
        spoken.voice = AVSpeechSynthesisVoice(language: "fr-CA")
        utterance = ObjectIdentifier(spoken); speaking = id
        speaker.speak(spoken)
    }
    func stopSpeaking() { speaking = nil; utterance = nil; speaker.stopSpeaking(at: .immediate) }
    /// The end of an earlier reading says nothing about the current one.
    fileprivate func finished(_ id: ObjectIdentifier) { if utterance == id { speaking = nil; utterance = nil } }
    func start() async {
        guard !recording, !starting else { return }
        starting = true
        let attempt = UUID(); generation = attempt
        defer { if generation == attempt { starting = false } }
        error = nil
        let authorized = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { @Sendable status in continuation.resume(returning: status == .authorized) }
        }
        guard generation == attempt, !Task.isCancelled else { return }
        let microphone = await AVAudioApplication.requestRecordPermission()
        guard generation == attempt, !Task.isCancelled else { return }
        guard authorized && microphone else { error = "Autorise le micro et la reconnaissance vocale dans les réglages de l’iPhone."; return }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "fr-CA")), recognizer.isAvailable else { error = "La dictée n’est pas disponible pour l’instant."; return }
        do {
            let audio = AVAudioSession.sharedInstance()
            try audio.setCategory(.record, mode: .measurement, options: .duckOthers)
            try audio.setActive(true, options: .notifyOthersOnDeactivation)
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.shouldReportPartialResults = true
            self.request = request
            transcript = ""; levels = []
            let input = engine.inputNode
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0), block: Self.listen(into: request))
            engine.prepare(); try engine.start(); recording = true; startedAt = .now
            task = recognizer.recognitionTask(with: request) { [weak self] result, error in
                let text = result?.bestTranscription.formattedString
                let finished = result?.isFinal == true || error != nil
                let message = error?.localizedDescription
                Task { @MainActor [weak self] in
                    guard let self, self.generation == attempt else { return }
                    if let text { self.transcript = text }
                    if finished { self.stop(); if let message, self.transcript.isEmpty { self.error = message } }
                }
            }
        } catch { stop(); self.error = error.localizedDescription }
    }
    /// Runs on the audio thread, never on the main actor.
    nonisolated private static func listen(into request: SFSpeechAudioBufferRecognitionRequest) -> AVAudioNodeTapBlock {
        { buffer, _ in
            request.append(buffer)
            let level = loudness(buffer)
            Task { @MainActor in shared.heard(level) }
        }
    }
    nonisolated private static func loudness(_ buffer: AVAudioPCMBuffer) -> Float {
        guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
        let count = Int(buffer.frameLength)
        let power = (0..<count).reduce(Float(0)) { $0 + samples[$1] * samples[$1] } / Float(count)
        // Speech sits between -50 and -10 dB.
        return max(0, min(1, (10 * log10(max(power, 1e-7)) + 50) / 40))
    }
    private func heard(_ level: Float) {
        guard recording else { return }
        levels = (levels + [level]).suffix(Self.levelCount)
    }
    func stop() {
        generation = UUID(); starting = false; startedAt = nil
        engine.stop()
        if request != nil { engine.inputNode.removeTap(onBus: 0) }
        request?.endAudio(); task?.cancel(); task = nil; request = nil; recording = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

private final class SpeechListener: NSObject, AVSpeechSynthesizerDelegate {
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { ended(utterance) }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { ended(utterance) }
    private func ended(_ utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor in NativeVoice.shared.finished(id) }
    }
}

@MainActor enum NativeNotifications {
    static func received(thread: String, title: String, approval: Bool = false) {
        guard UserDefaults.standard.bool(forKey: "atelier.notifications"), UIApplication.shared.applicationState != .active else { return }
        let content = UNMutableNotificationContent()
        content.title = approval ? "Votre accord est nécessaire" : "Le travail est terminé"
        content.body = UserDefaults.standard.bool(forKey: "atelier.notificationPreview") ? title
            : approval ? "Ouvrez Atelier pour répondre à la demande." : "Ouvrez Atelier pour consulter le résultat."
        content.userInfo = ["threadId":thread]
        Task { try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "atelier-\(thread)-\(approval)", content: content, trigger: nil)) }
    }
}

/// Alerts the Mac sends through ntfy while Atelier is closed
/// (`GET`/`POST /remote/v1/notify`). The Mac generates the topic on first enable.
struct RemoteNotifySettings: Decodable, Equatable, Sendable {
    var enabled = false
    var server = ""
    var topic: String?
    var subscribeUrl: String?
    var onlyWhenAway = true
    var preview = false
    enum CodingKeys: String, CodingKey { case enabled, server, topic, subscribeUrl, onlyWhenAway, preview }
    init() {}
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? false
        server = try c.decodeIfPresent(String.self, forKey: .server) ?? ""
        topic = try c.decodeIfPresent(String.self, forKey: .topic).flatMap { $0.isEmpty ? nil : $0 }
        subscribeUrl = try c.decodeIfPresent(String.self, forKey: .subscribeUrl).flatMap { $0.isEmpty ? nil : $0 }
        onlyWhenAway = try c.decodeIfPresent(Bool.self, forKey: .onlyWhenAway) ?? true
        preview = try c.decodeIfPresent(Bool.self, forKey: .preview) ?? false
    }
}

extension GalleryModel {
    func remoteNotifySettings() async throws -> RemoteNotifySettings {
        try JSONDecoder().decode(RemoteNotifySettings.self, from: await chatRequest(["notify"]))
    }
    /// Any subset of `enabled`, `onlyWhenAway`, `preview`; `test` sends a test alert.
    func updateRemoteNotify(_ changes: [String: Bool]) async throws -> RemoteNotifySettings {
        try JSONDecoder().decode(RemoteNotifySettings.self, from: await chatRequest(["notify"], body: changes))
    }
    /// A Mac without the route answers 404 (or 405, or its web page with 200).
    static func remoteNotifyMessage(_ error: Error) -> String {
        if case GalleryError.server(let status) = error, [404, 405].contains(status) { return remoteNotifyOutdated }
        if error is DecodingError { return remoteNotifyOutdated }
        // 429: the Mac allows six test alerts a minute.
        if case GalleryError.message(let text) = error, text == "trop de requêtes" { return "Trop de demandes d’affilée. Réessayez dans une minute." }
        return error.localizedDescription
    }
    static let remoteNotifyOutdated = "Mettez Atelier à jour sur le Mac pour recevoir ces alertes."
}
