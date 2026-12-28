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
    func speak(_ text: String) {
        speaker.stopSpeaking(at: .immediate)
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: "fr-CA")
        speaker.speak(utterance)
    }
    func stopSpeaking() { speaker.stopSpeaking(at: .immediate) }
    func start() async {
        guard !recording, !starting else { return }
        starting = true
        let attempt = UUID(); generation = attempt
        defer { if generation == attempt { starting = false } }
        error = nil
        let authorized = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { status in continuation.resume(returning: status == .authorized) }
        }
        guard generation == attempt, !Task.isCancelled else { return }
        let microphone = await AVAudioApplication.requestRecordPermission()
        guard generation == attempt, !Task.isCancelled else { return }
        guard authorized && microphone else { error = "Autorisez le microphone et la reconnaissance vocale dans les réglages iOS."; return }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "fr-CA")), recognizer.isAvailable else { error = "La dictée est momentanément indisponible."; return }
        do {
            let audio = AVAudioSession.sharedInstance()
            try audio.setCategory(.record, mode: .measurement, options: .duckOthers)
            try audio.setActive(true, options: .notifyOthersOnDeactivation)
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.shouldReportPartialResults = true
            self.request = request
            transcript = ""
            let input = engine.inputNode
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { buffer, _ in request.append(buffer) }
            engine.prepare(); try engine.start(); recording = true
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
    func stop() {
        generation = UUID(); starting = false
        engine.stop()
        if request != nil { engine.inputNode.removeTap(onBus: 0) }
        request?.endAudio(); task?.cancel(); task = nil; request = nil; recording = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

struct NativeDictationSheet: View {
    let workspace: WorkspaceModel
    @State private var voice = NativeVoice.shared
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                TextEditor(text: $voice.transcript).accessibilityLabel("Transcription à relire")
                if let error = voice.error { Text(error).font(.footnote).foregroundStyle(.secondary) }
                Button(voice.recording ? "Arrêter la dictée" : "Démarrer la dictée", systemImage: voice.recording ? "stop.circle" : "mic.circle") {
                    if voice.recording { voice.stop() } else { Task { await voice.start() } }
                }.buttonStyle(.bordered).controlSize(.large).disabled(voice.starting)
                Text("Relisez le texte avant de l’ajouter à votre message.").font(.footnote).foregroundStyle(.secondary)
            }.padding().navigationTitle("Dicter").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Annuler") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) { Button("Ajouter") {
                        let text = voice.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
                        workspace.draft += (workspace.draft.isEmpty ? "" : "\n") + text; dismiss()
                    }.disabled(voice.transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || voice.recording) }
                }
                .onDisappear { voice.stop() }
        }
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
