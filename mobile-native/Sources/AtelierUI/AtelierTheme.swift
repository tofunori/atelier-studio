import SwiftUI

/// The colours and shapes of the app, shared by SwiftUI, UIKit and the embedded
/// readers. They are the ones of the Mac's « Claude Code » theme.
enum AtelierTheme {
    private static func uiTone(_ light: UInt32, _ dark: UInt32) -> UIColor {
        UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: 1)
        }
    }
    private static func tone(_ light: UInt32, _ dark: UInt32) -> Color { Color(uiColor: uiTone(light, dark)) }

    /// Reading surface: home, chat, documents.
    static let background = tone(0xfaf9f5, 0x1a1a19)
    /// The reading surface for UIKit views laid over the chat (WebKit covers).
    static let backgroundUIColor = uiTone(0xfaf9f5, 0x1a1a19)
    /// Recessed surface: the iPad column, code, logs, the PDF pasteboard.
    static let sidebar = tone(0xeeece5, 0x121211)
    static let recessedUIColor = uiTone(0xeeece5, 0x121211)
    /// Raised content: what waits for an answer, previews.
    static let card = tone(0xffffff, 0x252523)
    static let surface = card
    /// Controls, fields, chips, the user's message.
    static let control = tone(0xeceae1, 0x2d2d2b)
    /// The stronger control: the answer that goes forward, the send button.
    static let controlStrong = tone(0xdfdcd1, 0x3c3c39)
    static let separator = tone(0xe6e3d9, 0x2b2b29)

    static let text = tone(0x141413, 0xf0efec)
    static let text2 = tone(0x3d3d3a, 0xc9c8bf)
    static let secondaryText = tone(0x64635e, 0x9d9b94)
    static let tertiaryText = tone(0x7b7971, 0x8a8880)

    /// Copper: work in progress, and nothing else.
    static let accent = tone(0xc6613f, 0xd97757)
    /// Unread.
    static let blue = tone(0x2f6fd6, 0x7aa6e7)
    /// Waits for an answer.
    static let amber = tone(0xb57400, 0xefb444)
    static let green = tone(0x3f7a2c, 0x98c379)
    static let red = tone(0xb3403a, 0xe58a83)
    static let added = tone(0xdfeed6, 0x2c3a26)
    static let deleted = tone(0xf6dfdb, 0x44292a)
    /// A highlighted passage.
    static let mark = tone(0xfbe7a3, 0x5d4e1c)

    /// Behind the white signs of a row one slides.
    static let slid = tone(0x7a7870, 0x57564f)
    static let slidStrong = tone(0x57554e, 0x403f3a)

    /// Soft shadow under raised content: depth without a border.
    static let shadow = Color(uiColor: UIColor { traits in
        UIColor(white: 0, alpha: traits.userInterfaceStyle == .dark ? 0.4 : 0.07)
    })
    /// What is open or chosen, on glass and in a list: its ground says it, never a colour.
    static let fill = Color.primary.opacity(0.09)

    /// The serif of a document's own text. The interface never uses it.
    static func serif(_ style: Font.TextStyle, weight: Font.Weight = .regular) -> Font {
        .system(style, design: .serif, weight: weight)
    }
    static let controlRadius: CGFloat = 6
    static let cardRadius: CGFloat = 10
    /// The card of what waits on the home screen, and floating panels.
    static let panelRadius: CGFloat = 20
    /// Horizontal margin of every list.
    static let margin: CGFloat = 20

    @MainActor static func confirmation(_ key: String = "sendHaptic") {
        guard UserDefaults.standard.object(forKey: "atelier.haptics") as? Bool != false else { return }
        UIImpactFeedbackGenerator(style: .soft).impactOccurred()
    }
    static func textScale(_ value: String) -> CGFloat { value == "large" ? 1.15 : value == "small" ? 0.9 : 1 }
}

extension View {
    /// Liquid Glass for what floats over content: toolbar buttons, tabs, composer.
    func atelierGlass<S: Shape>(in shape: S, interactive: Bool = false) -> some View {
        glassEffect(interactive ? .regular.interactive() : .regular, in: shape)
    }
    /// A raised card: its colour and a soft shadow, no border.
    func atelierRaised(cornerRadius: CGFloat = AtelierTheme.cardRadius, shadow: CGFloat = 10) -> some View {
        // The card casts the shadow, never what stands on it.
        background {
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous).fill(AtelierTheme.card)
                .shadow(color: AtelierTheme.shadow, radius: shadow, y: shadow * 0.3)
        }
    }
    /// The heading of a list section.
    func atelierSectionHeading() -> some View {
        font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).textCase(nil)
    }
}

/// A capsule button. `strong` is the answer that goes forward; the other one is
/// quieter. Neither is ever white, ink or copper.
struct AtelierButtonStyle: ButtonStyle {
    var strong = false
    /// Stretches to share a row equally with its neighbour.
    var fills = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.callout.weight(.medium))
            .lineLimit(1).minimumScaleFactor(0.85)
            .foregroundStyle(AtelierTheme.text)
            .padding(.horizontal, 16)
            .frame(maxWidth: fills ? .infinity : nil, minHeight: 44)
            .background(strong ? AtelierTheme.controlStrong : AtelierTheme.control, in: Capsule())
            .contentShape(Capsule())
            .opacity(enabled ? (configuration.isPressed ? 0.7 : 1) : 0.45)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

extension ButtonStyle where Self == AtelierButtonStyle {
    static var atelierPrimary: AtelierButtonStyle { AtelierButtonStyle(strong: true) }
    static var atelierSecondary: AtelierButtonStyle { AtelierButtonStyle() }
    static var atelierPrimaryWide: AtelierButtonStyle { AtelierButtonStyle(strong: true, fills: true) }
    static var atelierSecondaryWide: AtelierButtonStyle { AtelierButtonStyle(fills: true) }
}

/// A row of a list: the whole row answers the touch, its background says it.
struct AtelierRowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .contentShape(Rectangle())
            .background(configuration.isPressed ? AtelierTheme.control : .clear)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
extension ButtonStyle where Self == AtelierRowButtonStyle {
    static var atelierRow: AtelierRowButtonStyle { AtelierRowButtonStyle() }
}
