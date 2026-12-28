import Foundation
import Observation

struct CalculationTimestamp: Decodable, Equatable {
    let date: Date?
    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if let text = try? value.decode(String.self) {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            date = formatter.date(from: text) ?? ISO8601DateFormatter().date(from: text)
        } else if let number = try? value.decode(Double.self), number.isFinite {
            date = Date(timeIntervalSince1970: number > 10_000_000_000 ? number / 1000 : number)
        } else { date = nil }
    }
}
struct CalculationRun: Decodable, Identifiable {
    struct Progress: Decodable {
        let current: Double
        let total: Double
        let unit: String
        var fraction: Double? {
            guard current.isFinite, total.isFinite, current >= 0, total > 0 else { return nil }
            return min(1, current / total)
        }
        /// « 1 204 sur 3 510 tuiles ».
        var counts: String {
            let style = FloatingPointFormatStyle<Double>(locale: AtelierText.locale).precision(.fractionLength(0...1))
            return current.formatted(style) + " sur " + total.formatted(style) + (unit.isEmpty ? "" : " " + unit)
        }
    }
    /// What stopped it, when the machine says so.
    enum Cause: String {
        case memory, time, cancelled, machine
        var title: String {
            switch self { case .memory: "Mémoire pleine"; case .time: "Temps écoulé"; case .cancelled: "Annulé"; case .machine: "Machine en panne" }
        }
    }
    struct Detail: Decodable { let cpus: Int? }
    let id: String
    let label: String
    let host: String
    let state: String
    let command: String?
    let workDir: String?
    let startedAt: CalculationTimestamp?
    let endedAt: CalculationTimestamp?
    let lastActivityAt: CalculationTimestamp?
    let progress: Progress?
    let logTail: [String]?
    let cause: String?
    let detail: Detail?

    var title: String { label.isEmpty ? "Calcul sans titre" : label }
    var location: String { Self.location(host) }
    static func location(_ host: String) -> String { ["mac": "Mac", "nas": "NAS", "narval": "Narval"][host] ?? host }
    /// Running or waiting for its turn. A run nobody sees any more is not.
    var live: Bool { state == "running" || state == "queued" }
    var failed: Bool { state == "failed" }
    fileprivate var rank: Int { state == "running" ? 0 : live ? 1 : 2 }
    var stopped: Cause? { cause.flatMap { Cause(rawValue: $0) } }
    var percent: String? { progress?.fraction.map { "\(Int(($0 * 100).rounded(.down))) %" } }
    /// The last folder of where it runs: the project, more often than not.
    var project: String? {
        guard let workDir, !workDir.isEmpty, workDir != "/" else { return nil }
        return URL(fileURLWithPath: workDir).lastPathComponent
    }
    /// How long it ran, once it is over.
    var lasted: TimeInterval? {
        guard !live, let start = startedAt?.date, let end = endedAt?.date, end > start else { return nil }
        return end.timeIntervalSince(start)
    }
}
extension CalculationRun {
    /// Time left, once enough of the work is done to tell.
    func remaining(now: Date = .now) -> TimeInterval? {
        guard state == "running", let fraction = progress?.fraction, fraction > 0.02, fraction < 1, let start = startedAt?.date else { return nil }
        let spent = now.timeIntervalSince(start)
        guard spent > 5 else { return nil }
        return spent * (1 - fraction) / fraction
    }
    /// The same, without seconds beyond ten minutes.
    func left(now: Date = .now) -> String? {
        remaining(now: now).map { AtelierText.duration($0 < 600 ? max(5, $0) : ($0 / 60).rounded() * 60) }
    }
    private func since(_ now: Date) -> String? {
        startedAt?.date.map { "depuis " + AtelierText.duration(max(0, now.timeIntervalSince($0))) }
    }
    /// One line on the home screen: « Narval, reste 18 min ».
    func homeLine(now: Date = .now) -> String {
        if state == "queued" { return location + ", dans la file" }
        if let left = left(now: now) { return location + ", reste " + left }
        if let progress, progress.fraction != nil { return location + ", " + progress.counts }
        return location + (since(now).map { ", " + $0 } ?? "")
    }
    /// One line in the list, whatever became of it.
    func line(now: Date = .now) -> String {
        if live { return homeLine(now: now) }
        if failed {
            let stop = percent.map { "Arrêté à " + $0 } ?? "Arrêté"
            return stop + (stopped.map { ", " + $0.title.lowercased() } ?? "")
        }
        if state == "completed" { return location + (lasted.map { ", " + AtelierText.duration($0) } ?? "") }
        return location + ", sans nouvelles"
    }
    /// The large words at the top of its page, and the line under them.
    var headline: String {
        switch state {
        case "running": percent ?? "En cours"
        case "queued": "Dans la file"
        case "completed": "Terminé"
        case "failed": stopped?.title ?? "Arrêté"
        default: "Sans nouvelles"
        }
    }
    func subline(now: Date = .now) -> String {
        let ran = lasted.map(AtelierText.duration)
        switch state {
        case "running":
            if let left = left(now: now) { return "Reste environ " + left }
            return since(now).map { $0.prefix(1).uppercased() + $0.dropFirst() } ?? "Sur " + location
        case "queued": return "En attente d’une machine libre"
        case "completed": return ran.map { "En " + $0 } ?? "Sur " + location
        case "failed":
            guard let percent else { return ran.map { "Après " + $0 } ?? "Sur " + location }
            return "Arrêté à " + percent + (ran.map { ", après " + $0 } ?? "")
        default: return "Le Mac ne voit plus ce calcul."
        }
    }
    /// Where it runs, and on how much: « Narval, 16 cœurs ».
    var place: String {
        guard let cpus = detail?.cpus, cpus > 0 else { return location }
        return location + ", " + AtelierText.count(cpus, "cœur", "cœurs")
    }
    /// What one would ask first about a run that stopped.
    var remedy: String? {
        guard failed else { return nil }
        switch stopped {
        case .memory: return "Reprendre où il s’est arrêté, avec plus de mémoire"
        case .time: return "Reprendre où il s’est arrêté, avec plus de temps"
        case .cancelled, .machine: return "Reprendre où il s’est arrêté"
        case nil: return "Trouver pourquoi et corriger"
        }
    }
    /// A question about it, with what the assistant needs to find it.
    func request(_ words: String, journal: [String]) -> String {
        var facts = ["Calcul « \(title) », \(place), identifiant \(id)."]
        if let workDir, !workDir.isEmpty { facts.append("Dossier : " + workDir) }
        if let command, !command.isEmpty { facts.append("Commande : " + command) }
        if failed { facts.append(subline() + (stopped.map { ", " + $0.title.lowercased() } ?? "") + ".") }
        let end = journal.suffix(8)
        if !end.isEmpty { facts.append("Fin du journal :\n```\n" + end.joined(separator: "\n") + "\n```") }
        return words + "\n\n" + facts.joined(separator: "\n")
    }
    var endedRecently: Bool {
        guard let ended = endedAt?.date ?? lastActivityAt?.date else { return false }
        return Date.now.timeIntervalSince(ended) < 12 * 3600
    }
}
struct CalculationSnapshot: Decodable {
    struct HostError: Decodable {
        let host: String
        let code: String
        let message: String
        var words: String {
            let name = CalculationRun.location(host)
            switch code {
            case "auth": return name + " demande de t’identifier de nouveau depuis le Mac."
            case "not_configured": return name + " n’est pas réglé sur le Mac."
            default: return name + " ne répond pas."
            }
        }
    }
    let observedAt: CalculationTimestamp
    let runs: [CalculationRun]
    let errors: [HostError]
}
struct CalculationLog: Decodable {
    let lines: [String]
    let truncated: Bool
    /// The lines as a terminal would leave them: a progress bar that rewrites
    /// itself keeps its last state, and colours go.
    static func readable(_ lines: [String]) -> [String] {
        lines.map { line in
            let shown = line.split(separator: "\r").last.map(String.init) ?? ""
            let plain = shown.replacing(/\u{1B}\[[0-9;?]*[A-Za-z]/, with: "")
            return String(plain.reversed().drop { $0.isWhitespace }.reversed())
        }
        .reduce(into: [String]()) { kept, line in if !line.isEmpty || kept.last?.isEmpty == false { kept.append(line) } }
    }
}

@MainActor @Observable final class CalculationsModel {
    var snapshot: CalculationSnapshot?
    var loading = false
    var error: String?
    private var requestID: UUID?
    private var connectionRevision: UUID?
    private var filter: String?
    var runs: [CalculationRun] {
        (snapshot?.runs ?? []).sorted {
            if $0.rank != $1.rank { return $0.rank < $1.rank }
            let left = $0.lastActivityAt?.date ?? $0.startedAt?.date ?? .distantPast
            let right = $1.lastActivityAt?.date ?? $1.startedAt?.date ?? .distantPast
            return left == right ? $0.id < $1.id : left > right
        }
    }
    func refresh(using gallery: GalleryModel, host: String = "all") async {
        if connectionRevision != gallery.connectionRevision || filter != host {
            connectionRevision = gallery.connectionRevision; filter = host
            snapshot = nil; error = nil; requestID = nil; loading = false
        }
        guard !loading else { return }
        guard gallery.hasAddress else { return }
        let id = UUID(); requestID = id; loading = true
        defer { if requestID == id { loading = false; requestID = nil } }
        do {
            let data = try await gallery.chatRequest(["compute"], timeout: 95, query: [URLQueryItem(name: "host", value: host)])
            let result = try JSONDecoder().decode(CalculationSnapshot.self, from: data)
            guard !Task.isCancelled, requestID == id, connectionRevision == gallery.connectionRevision else { return }
            snapshot = result; error = nil
        } catch {
            guard !Task.isCancelled, requestID == id else { return }
            self.error = error.localizedDescription
        }
    }
}
