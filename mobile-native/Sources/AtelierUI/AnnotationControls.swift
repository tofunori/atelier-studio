import SwiftUI

/// The Mac viewer's six marking colours (`HL_COLORS` in pdf_viewer.html), in
/// its order and with its labels. Raw values are the Mac's colour names
/// (`normalizeHighlightColor`). Archives and drafts written with the former
/// palette (sage, sand, blue) still decode.
enum AnnotationInk: String, Codable, CaseIterable {
    case amber, green, blue, red, orange, violet
    /// New marks start with the Mac viewer's first colour.
    static var initial: AnnotationInk { .amber }
    /// The colour one used last, for the next mark.
    static let key = "atelier.ink"
    static var inHand: AnnotationInk { UserDefaults.standard.string(forKey: key).flatMap(AnnotationInk.init(stored:)) ?? .initial }
    /// Marks saved before colours existed were drawn in sage, now green.
    static var legacy: AnnotationInk { .green }
    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        // An unknown name must not make a whole annotation archive unreadable.
        self = AnnotationInk(stored: raw) ?? .legacy
    }
    /// Current raw values plus the names of the former three-colour palette.
    init?(stored raw: String) {
        switch raw {
        case "sage": self = .green
        case "sand": self = .amber
        default:
            guard let ink = AnnotationInk(rawValue: raw) else { return nil }
            self = ink
        }
    }
    /// The nearest of the six to a colour of the Mac or of Zotero:
    /// « amber », « rgba(255,213,74,.40) », « #ffd400 ». No colour is the first one.
    init(nearest color: String?) {
        let color = color?.trimmingCharacters(in: .whitespaces).lowercased() ?? ""
        if let ink = AnnotationInk(stored: color) { self = ink; return }
        var parts: [Double] = []
        if color.hasPrefix("#"), color.count == 7, let value = Int(color.dropFirst(), radix: 16) {
            parts = [value >> 16, (value >> 8) & 255, value & 255].map(Double.init)
        } else if color.hasPrefix("rgb") {
            parts = color.split(whereSeparator: { !($0.isNumber || $0 == ".") }).compactMap { Double($0) }
        }
        guard parts.count >= 3 else { self = .initial; return }
        func distance(_ ink: AnnotationInk) -> Double {
            let value = ink.rgb
            return pow(parts[0] - Double(value.red), 2) + pow(parts[1] - Double(value.green), 2) + pow(parts[2] - Double(value.blue), 2)
        }
        self = Self.allCases.min { distance($0) < distance($1) } ?? .initial
    }
    var title: String {
        switch self {
        case .amber: "Jaune"
        case .green: "Vert"
        case .blue: "Bleu"
        case .red: "Rose"
        case .orange: "Orange"
        case .violet: "Violet"
        }
    }
    /// Same RGB as the Mac; each surface applies its own alpha for highlight or underline.
    var rgb: (red: Int, green: Int, blue: Int) {
        switch self {
        case .amber: (red: 255, green: 213, blue: 74)
        case .green: (red: 120, green: 220, blue: 140)
        case .blue: (red: 120, green: 170, blue: 255)
        case .red: (red: 255, green: 140, blue: 160)
        case .orange: (red: 255, green: 160, blue: 80)
        case .violet: (red: 185, green: 150, blue: 255)
        }
    }
    var uiColor: UIColor {
        let value = rgb
        return UIColor(red: CGFloat(value.red) / 255, green: CGFloat(value.green) / 255, blue: CGFloat(value.blue) / 255, alpha: 1)
    }
    var color: Color { Color(uiColor: uiColor) }
    /// Same hue, darkened in light mode so glyphs and thin rules stay legible
    /// on a light surface; the full tint in dark mode.
    var tint: Color {
        let value = rgb
        return Color(uiColor: UIColor { traits in
            let scale: CGFloat = traits.userInterfaceStyle == .dark ? 1 : 0.62
            return UIColor(red: CGFloat(value.red) / 255 * scale, green: CGFloat(value.green) / 255 * scale,
                           blue: CGFloat(value.blue) / 255 * scale, alpha: 1)
        })
    }
}
