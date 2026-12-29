import SwiftUI

/// The mark of a project: two letters, or a bubble for a chat without a project.
struct ProjectTile: View {
    let letters: String?
    @ScaledMetric(relativeTo: .body) private var side: CGFloat = 30
    var body: some View {
        RoundedRectangle(cornerRadius: 8, style: .continuous)
            .fill(AtelierTheme.control)
            .frame(width: side, height: side)
            .overlay {
                if let letters { Text(letters).font(.system(size: side * 0.42, weight: .semibold)) }
                else { Image(systemName: "bubble").font(.system(size: side * 0.46, weight: .regular)) }
            }
            .foregroundStyle(AtelierTheme.text2)
            .accessibilityHidden(true)
    }
}

/// What a chat has to say in a list: waits for an answer, unread, or nothing.
struct SignalDot: View {
    enum Kind { case waiting, unread, failed }
    let kind: Kind
    @ScaledMetric(relativeTo: .body) private var side: CGFloat = 9
    var body: some View {
        Circle().fill(kind == .waiting ? AtelierTheme.amber : kind == .unread ? AtelierTheme.blue : AtelierTheme.red)
            .frame(width: side, height: side)
            .accessibilityLabel(kind == .waiting ? "Attend une réponse" : kind == .unread ? "Non lu" : "Échec")
    }
}

/// Work in progress: a copper arc that turns, still when motion is reduced.
struct WorkRing: View {
    var side: CGFloat = 18
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: reduceMotion)) { context in
            let turn = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.1) / 1.1
            ZStack {
                Circle().stroke(AtelierTheme.controlStrong, lineWidth: 2)
                Circle().trim(from: 0, to: 0.28)
                    .stroke(AtelierTheme.accent, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                    .rotationEffect(.degrees(reduceMotion ? -90 : turn * 360 - 90))
            }
        }
        .frame(width: side, height: side)
        .accessibilityLabel("En cours")
    }
}

/// How far a computation is.
struct ProgressRing: View {
    let fraction: Double
    var side: CGFloat = 20
    var body: some View {
        ZStack {
            Circle().stroke(AtelierTheme.controlStrong, lineWidth: 2.5)
            // Nothing done yet draws nothing: a dot would say that it has begun.
            if fraction > 0 {
                Circle().trim(from: 0, to: max(0.02, min(1, fraction)))
                    .stroke(AtelierTheme.text2, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
        }
        .frame(width: side, height: side)
        .accessibilityLabel("\(Int((fraction * 100).rounded())) %")
    }
}

extension View {
    /// What floats at the foot of a page: the words fade into the page before they reach it, and nothing passes behind.
    func atelierFoot(on ground: Color = AtelierTheme.background) -> some View {
        background {
            VStack(spacing: 0) {
                LinearGradient(stops: [.init(color: ground.opacity(0), location: 0), .init(color: ground.opacity(0.94), location: 0.7), .init(color: ground, location: 1)],
                               startPoint: .top, endPoint: .bottom).frame(height: 56)
                ground
            }
            .padding(.top, -20).ignoresSafeArea(edges: .bottom).allowsHitTesting(false).accessibilityHidden(true)
        }
    }
}

/// The heading of a list section, with what belongs on its right.
struct SectionTitle<Trailing: View>: View {
    let title: String
    @ViewBuilder var trailing: Trailing
    init(_ title: String, @ViewBuilder trailing: () -> Trailing) { self.title = title; self.trailing = trailing() }
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(title).foregroundStyle(AtelierTheme.secondaryText)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            trailing.foregroundStyle(AtelierTheme.secondaryText).monospacedDigit()
        }
        .font(.subheadline)
        .padding(.horizontal, AtelierTheme.margin).padding(.top, 20).padding(.bottom, 6)
    }
}
extension SectionTitle where Trailing == EmptyView {
    init(_ title: String) { self.init(title) { EmptyView() } }
}

/// A list row: what it is, one line about it, and what it says at its end.
struct ListRow<Leading: View, Trailing: View>: View {
    let title: String
    var detail: String? = nil
    /// A line cut out of a text, the word one looked for marked in it.
    var excerpt: AttributedString? = nil
    var emphasized = false
    @ViewBuilder var leading: Leading
    @ViewBuilder var trailing: Trailing
    var body: some View {
        HStack(spacing: 13) {
            leading
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.body.weight(emphasized ? .medium : .regular)).foregroundStyle(AtelierTheme.text)
                if let excerpt, !excerpt.characters.isEmpty {
                    Text(excerpt).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
                } else if let detail, !detail.isEmpty {
                    Text(detail).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
                }
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            trailing.font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit()
        }
        .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 9)
        .frame(minHeight: detail == nil && excerpt == nil ? 48 : 58)
        .accessibilityElement(children: .combine)
    }
}

/// A command, a list of files or a passage, as the assistant wants to send it.
struct CommandBlock: View {
    let text: String
    var limit = 6
    @State private var expanded = false
    private var lines: Int { text.reduce(1) { $1 == "\n" ? $0 + 1 : $0 } }
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(text).font(.footnote.monospaced()).foregroundStyle(AtelierTheme.text)
                .lineLimit(expanded ? nil : limit)
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
            if lines > limit || text.count > limit * 44 {
                Button(expanded ? "Replier" : "Afficher en entier") { expanded.toggle() }
                    .font(.footnote.weight(.medium)).foregroundStyle(AtelierTheme.secondaryText)
                    .frame(minHeight: 32)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(AtelierTheme.control, in: RoundedRectangle(cornerRadius: AtelierTheme.cardRadius, style: .continuous))
    }
}

/// Chips in a row: one choice among a few. The chosen one shows by its background.
struct ChipRow<Value: Hashable>: View {
    let items: [(value: Value, title: String)]
    @Binding var selection: Value
    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 4) {
                ForEach(items, id: \.value) { item in
                    let selected = item.value == selection
                    Button { selection = item.value } label: {
                        Text(item.title)
                            .font(.subheadline.weight(selected ? .medium : .regular))
                            .foregroundStyle(selected ? AtelierTheme.text : AtelierTheme.secondaryText)
                            .padding(.horizontal, 14).frame(minHeight: 36)
                            .background(selected ? AtelierTheme.control : .clear, in: Capsule())
                            .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            .padding(.horizontal, AtelierTheme.margin - 4)
        }
        .scrollIndicators(.hidden)
    }
}

/// Two or three views of the same thing.
struct SegmentBar<Value: Hashable>: View {
    let items: [(value: Value, title: String)]
    @Binding var selection: Value
    /// Laid over a document instead of a page of the app.
    var floats = false
    /// Beside the chosen one: what touching it again changes.
    var symbol: String?
    var again: (() -> Void)?
    /// What stands for the words, that stay the name of the button.
    var glyph: ((Value) -> AnyView)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme
    @Namespace private var thumb
    private var chosen: Color { floats ? AtelierTheme.fill : scheme == .dark ? AtelierTheme.controlStrong : AtelierTheme.card }
    var body: some View {
        bar.modifier(SegmentGround(floats: floats)).animation(reduceMotion ? nil : .smooth(duration: 0.15), value: selection)
    }
    private var bar: some View {
        HStack(spacing: 0) {
            ForEach(items, id: \.value) { item in
                let selected = item.value == selection
                Button { if selected, let again { again() } else { selection = item.value } } label: {
                    HStack(spacing: 4) {
                        if let glyph { glyph(item.value) } else { Text(item.title) }
                        if selected, let symbol { Image(systemName: symbol).font(.system(size: 11, weight: .medium)) }
                    }
                        .font(.subheadline.weight(selected ? .medium : .regular)).lineLimit(1)
                        .foregroundStyle(selected ? AtelierTheme.text : AtelierTheme.secondaryText)
                        .frame(maxWidth: .infinity, minHeight: floats ? 44 : 32)
                        .background { if selected { Capsule().fill(chosen).matchedGeometryEffect(id: "thumb", in: thumb) } }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain).accessibilityLabel(item.title)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(floats ? 3 : 2)
    }
}
private struct SegmentGround: ViewModifier {
    let floats: Bool
    func body(content: Content) -> some View {
        if floats { content.atelierGlass(in: Capsule()) } else { content.background(AtelierTheme.control, in: Capsule()) }
    }
}

/// A round glass button: back, panel, new chat.
struct RoundGlassButton: View {
    let label: String
    let symbol: String
    var side: CGFloat = 44
    let action: () -> Void
    init(_ label: String, symbol: String, side: CGFloat = 44, action: @escaping () -> Void) {
        self.label = label; self.symbol = symbol; self.side = side; self.action = action
    }
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: side * 0.38, weight: .regular))
                .foregroundStyle(AtelierTheme.text)
                .frame(width: side, height: side)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .atelierGlass(in: Circle(), interactive: true)
        .accessibilityLabel(label)
    }
}

/// Nothing to show, in two lines at most, and the one thing to do about it.
struct EmptyNote<Actions: View>: View {
    let title: String
    var detail: String? = nil
    @ViewBuilder var actions: Actions
    var body: some View {
        VStack(spacing: 6) {
            Text(title).font(.title3.weight(.medium)).foregroundStyle(AtelierTheme.text)
            if let detail {
                Text(detail).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
            }
            actions.padding(.top, 12)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: 320)
        .padding(24)
        .frame(maxWidth: .infinity)
    }
}
extension EmptyNote where Actions == EmptyView {
    init(title: String, detail: String? = nil) { self.init(title: title, detail: detail) { EmptyView() } }
}

/// What went wrong, where it went wrong.
struct NoticeLine: View {
    let text: String
    var action: (title: String, run: () -> Void)? = nil
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: "exclamationmark.circle").foregroundStyle(AtelierTheme.red)
            Text(text).foregroundStyle(AtelierTheme.text2).frame(maxWidth: .infinity, alignment: .leading)
            if let action {
                Button(action.title, action: action.run).fontWeight(.medium).foregroundStyle(AtelierTheme.text)
            }
        }
        .font(.subheadline)
        .padding(.horizontal, AtelierTheme.margin).padding(.vertical, 10)
    }
}

/// Hours, dates and sizes the way the app writes them, in French.
enum AtelierText {
    static let locale = Locale(identifier: "fr_CA")
    /// What the person holds: « iPhone » or « iPad ».
    @MainActor static var device: String { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone" }
    /// « 8 h 12 » today, « hier », « lun. » this week, « 12 nov. » before.
    static func moment(_ date: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        if calendar.isDate(date, inSameDayAs: now) { return clock(date, calendar: calendar) }
        let start = calendar.startOfDay(for: now)
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: start).day ?? 0
        if days == 1 { return "hier" }
        var style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        if days > 1 && days < 7 { style = style.weekday(.abbreviated) }
        else if calendar.component(.year, from: date) == calendar.component(.year, from: now) { style = style.day().month(.abbreviated) }
        else { style = style.day().month(.abbreviated).year() }
        return date.formatted(style)
    }
    /// « 8 h 07 », never cut at the end of a line.
    static func clock(_ date: Date, calendar: Calendar = .current) -> String {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return "\(parts.hour ?? 0)\u{a0}h\u{a0}" + String(format: "%02d", parts.minute ?? 0)
    }
    /// In a sentence: « à 21 h 24 », « hier à 21 h 24 », « le 12 déc. à 21 h 24 ».
    static func at(_ date: Date, now: Date = .now, calendar: Calendar = .current) -> String {
        let hour = "à " + clock(date, calendar: calendar)
        if calendar.isDate(date, inSameDayAs: now) { return hour }
        let day = moment(date, now: now, calendar: calendar)
        return (day == "hier" || day.hasSuffix(".") && day.count <= 4 ? day : "le " + day) + " " + hour
    }
    /// « 5 s », « 2 min », « 1 h 05 ».
    static func duration(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds.rounded()))
        if total < 60 { return "\(total) s" }
        if total < 3600 { return "\(total / 60) min" + (total < 600 && total % 60 > 0 ? " \(total % 60) s" : "") }
        let minutes = (total % 3600) / 60
        return "\(total / 3600) h" + (minutes > 0 ? String(format: " %02d", minutes) : "")
    }
    static func count(_ value: Int, _ one: String, _ many: String) -> String { "\(value) \(value < 2 ? one : many)" }
    /// The Mac's home folder never helps on a phone: `/Users/nom/x` reads `~/x`.
    static func homePaths(_ text: String) -> String {
        text.replacing(/(^|[^\w.~\/\-])\/(?:Users|home)\/[^\/\s'"]+/) { String($0.output.1) + "~" }
    }
}
