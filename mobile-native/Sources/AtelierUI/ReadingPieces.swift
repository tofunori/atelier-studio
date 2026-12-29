import SwiftUI
import Translation

// What one has in hand while one reads the text of an article: the words one
// chooses and their palette, the bars that step aside, a figure, a table, a
// note under its passage, and the panel that sets it all.

// MARK: The hand

@MainActor @Observable
final class ReadingHand {
    struct Choice: Equatable {
        let text: String
        /// Where the words are in the window.
        var box: CGRect
    }
    private(set) var choice: Choice?
    /// Whether words are chosen, without following them as they move.
    private(set) var holds = false
    /// The bars step aside while one reads on.
    private(set) var calm = false
    @ObservationIgnored private weak var view: UITextView?
    @ObservationIgnored private var use: ((@escaping (DocumentPassage) -> Void) -> Void)?
    @ObservationIgnored private var wait: Task<Void, Never>?
    @ObservationIgnored private var travelled: CGFloat = 0
    /// A finger moves the page, or has just let it go.
    @ObservationIgnored var moving = false
    /// A finger has moved the page since one asked for a place.
    @ObservationIgnored var touched = false

    /// The palette waits until the choice rests: it never follows a handle one still moves.
    func choose(_ view: UITextView, range: NSRange, text: String?, box: CGRect, use: @escaping (@escaping (DocumentPassage) -> Void) -> Void) {
        wait?.cancel(); wait = nil
        if choice != nil { choice = nil }
        guard range.length > 0, let text else {
            if self.view === view || self.view == nil { hold(false) }
            return
        }
        self.view = view; self.use = use
        hold(true); wake()
        wait = Task { [weak self, weak view] in
            do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
            guard let self, let view, view.selectedRange == range else { return }
            self.choice = Choice(text: text, box: Self.box(of: view) ?? box)
        }
    }
    static func box(of view: UITextView) -> CGRect? {
        guard let chosen = view.selectedTextRange else { return nil }
        let lines = view.selectionRects(for: chosen).map(\.rect).filter { $0.width > 0.5 && !$0.isInfinite }
        guard let first = lines.first else { return nil }
        return view.convert(lines.dropFirst().reduce(first) { $0.union($1) }, to: nil)
    }
    /// Does something with the words, then lets them go.
    func act(_ action: @escaping (DocumentPassage) -> Void) {
        let use = use
        clear()
        use?(action)
    }
    func clear() {
        wait?.cancel(); wait = nil
        if choice != nil { choice = nil }
        use = nil; hold(false)
        let view = view
        self.view = nil
        view?.selectedTextRange = nil; view?.resignFirstResponder()
    }
    private func hold(_ value: Bool) { if holds != value { holds = value } }

    /// The page as it moves: how far one is, and how much is left under the screen.
    struct Travel: Equatable { let offset: CGFloat; let left: CGFloat }
    func moved(from old: Travel, to new: Travel) {
        let by = new.offset - old.offset
        if choice != nil { choice?.box.origin.y -= by }
        guard moving, by != 0 else { return }
        travelled = (by > 0) == (travelled > 0) ? travelled + by : by
        if new.offset < 60 || new.left < 140 || travelled < -36 { wake() }
        else if travelled > 48, !holds, !calm { calm = true }
    }
    func wake() { travelled = 0; if calm { calm = false } }
    func stepAside() { travelled = 0; if !calm { calm = true } }

    #if targetEnvironment(simulator)
    /// Chooses words of the screen as a finger would, for the captures.
    static func choose(_ words: String) async {
        for _ in 0..<12 {
            if take(words) { return }
            try? await Task.sleep(for: .milliseconds(300))
        }
    }
    private static func take(_ words: String) -> Bool {
        var views: [UIView] = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        while let view = views.popLast() {
            if let text = view as? PDFReadingTextView, let whole = text.text, let found = whole.range(of: words) {
                text.becomeFirstResponder(); text.selectedRange = NSRange(found, in: whole)
                // The view says nothing of a choice made by the app itself.
                text.delegate?.textViewDidChangeSelection?(text)
                return true
            }
            views += view.subviews
        }
        return false
    }
    #endif
}

// MARK: The palette

/// A passage is chosen: its colour, its note, or the chat.
struct PassagePalette: View {
    let mark: (AnnotationInk) -> Void
    let note: () -> Void
    let cite: () -> Void
    /// The words themselves, where the menu of the system does not come.
    var words: String? = nil
    var copied: () -> Void = {}
    @State private var translates = false
    private let inks: [AnnotationInk] = [.amber, .blue, .red, .green]
    var body: some View {
        HStack(spacing: 0) {
            ForEach(inks, id: \.self) { ink in
                Button { mark(ink) } label: { Circle().fill(ink.color).frame(width: 26, height: 26).frame(width: 44, height: 44).contentShape(Rectangle()) }
                    .accessibilityLabel("Surligner en \(ink.title.lowercased())")
            }
            Rectangle().fill(AtelierTheme.separator).frame(width: 1, height: 24).padding(.horizontal, 6)
            Button(action: note) { Text("Note").padding(.horizontal, 9).frame(height: 44).contentShape(Rectangle()) }.accessibilityIdentifier("annotateSelection")
            Button(action: cite) { Text("Citer").padding(.horizontal, 9).frame(height: 44).contentShape(Rectangle()) }.accessibilityLabel("Citer dans un chat")
            if let words { more(words) }
        }
        .buttonStyle(.plain).font(.callout).foregroundStyle(AtelierTheme.text).dynamicTypeSize(...DynamicTypeSize.xLarge)
        .padding(.horizontal, 8).frame(height: 52).atelierGlass(in: Capsule())
        .translationPresentation(isPresented: $translates, text: words ?? "")
    }
    private func more(_ words: String) -> some View {
        Menu {
            Button("Copier", systemImage: "doc.on.doc") { UIPasteboard.general.string = words; copied() }
            Button("Traduire", systemImage: "translate") { translates = true }
        } label: {
            Image(systemName: "ellipsis").font(.system(size: 17)).foregroundStyle(AtelierTheme.text)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Copier ou traduire")
    }
}

/// The palette beside the words: above them, or below when there is no room.
struct ReadingPalette: View {
    let hand: ReadingHand
    let mark: (DocumentPassage, AnnotationInk) -> Void
    let note: (DocumentPassage) -> Void
    let cite: (DocumentPassage) -> Void
    @State private var width: CGFloat = 340
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        GeometryReader { room in
            let frame = room.frame(in: .global)
            ZStack {
                if let choice = hand.choice {
                    let box = choice.box.offsetBy(dx: -frame.minX, dy: -frame.minY)
                    if box.maxY > 0, box.minY < room.size.height {
                        palette(choice.text).position(Self.place(box, width: width, in: room.size)).transition(.opacity)
                    }
                }
            }
            .frame(width: room.size.width, height: room.size.height)
            .animation(reduceMotion ? nil : .smooth(duration: 0.15), value: hand.choice == nil)
        }
    }
    private func palette(_ words: String) -> some View {
        PassagePalette(mark: { ink in hand.act { mark($0, ink) } }, note: { hand.act(note) }, cite: { hand.act(cite) },
                       words: words, copied: { hand.clear() })
            .fixedSize()
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .accessibilityIdentifier("reading.palette")
    }
    /// The middle of the palette. The handles of the selection stay free.
    static func place(_ box: CGRect, width: CGFloat, in room: CGSize) -> CGPoint {
        let half: CGFloat = 26, gap: CGFloat = 16
        let above = box.minY - gap - half, below = box.maxY + gap + half
        let lowest = max(half + 8, room.height - half - 8)
        let y = above >= half + 4 ? min(above, lowest) : min(below, lowest)
        let side = min(width / 2 + 8, room.width / 2)
        return CGPoint(x: max(side, min(box.midX, room.width - side)), y: y)
    }
}

// MARK: The panel

/// Size, letters, lines and paper, then what the text shows and when it opens.
struct ReadingPanel: View {
    let close: () -> Void
    @AppStorage("atelier.readingFont") private var font = "serif"
    @AppStorage("atelier.readingSpacing") private var spacing = 1
    @AppStorage("atelier.notesInText") private var notes = true
    @AppStorage(PDFSpot.opensKey) private var opens = true

    /// The room between two lines, in parts of the size of the letters.
    static let leadings: [CGFloat] = [0.22, 0.38, 0.56]
    static func leading(_ spacing: Int) -> CGFloat { leadings[max(0, min(leadings.count - 1, spacing))] }

    var body: some View {
        DockPanel {
            HStack {
                Text("Lecture").font(.body.weight(.semibold)).foregroundStyle(AtelierTheme.text).padding(.leading, 4).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                DockButton(label: "Fermer", symbol: "checkmark", action: close)
            }
            .padding(.vertical, -8)
            TextSizeSlider()
            HStack(spacing: 10) { letters; lines }
            PaperChoice()
            VStack(spacing: 0) {
                line
                CardToggle("Notes dans le texte", isOn: $notes)
                line
                CardToggle("Ouvrir les articles ainsi", isOn: $opens)
            }
            .padding(.horizontal, -14).padding(.bottom, -12)
        }
    }
    private var line: some View { Rectangle().fill(AtelierTheme.separator).frame(height: 0.5) }
    private var letters: some View {
        SegmentBar(items: [("serif", "Sérif"), ("system", "Sans")], selection: $font,
                   glyph: { value in AnyView(Text(value == "serif" ? "Sérif" : "Sans").fontDesign(value == "serif" ? .serif : .default)) })
    }
    private var lines: some View {
        SegmentBar(items: [(0, "Interligne serré"), (1, "Interligne normal"), (2, "Interligne aéré")], selection: $spacing,
                   glyph: { value in AnyView(LinesGlyph(gap: [2.5, 4.5, 6.5][max(0, min(2, value))])) })
    }
}
/// Three lines, closer or further apart.
private struct LinesGlyph: View {
    let gap: CGFloat
    var body: some View {
        VStack(spacing: gap) { ForEach(0..<3, id: \.self) { _ in Capsule().frame(width: 15, height: 1.5) } }.frame(height: 20)
    }
}

// MARK: What stands in the text

/// A note right under its passage: a touch opens it.
struct NoteUnder: View {
    let ink: AnnotationInk
    let text: String
    let open: () -> Void
    @ScaledMetric(relativeTo: .subheadline) private var side: CGFloat = 15
    var body: some View {
        Button(action: open) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Circle().fill(ink.color).frame(width: 9, height: 9).alignmentGuide(.firstTextBaseline) { $0[.bottom] + 1 }
                Text(verbatim: text).font(.system(size: side)).lineSpacing(3).foregroundStyle(AtelierTheme.text2)
                    .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.leading, 2).padding(.vertical, 8).frame(minHeight: 36).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityLabel("Note : \(text)").accessibilityHint("Ouvre la note")
    }
}

/// The pictures of a text, decoded once.
@MainActor
enum ReadingPictures {
    private static let kept: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 40
        return cache
    }()
    static func picture(_ visual: PDFReadingVisual, key: String) -> UIImage? {
        if let image = kept.object(forKey: key as NSString) { return image }
        guard let image = UIImage(data: visual.image) else { return nil }
        kept.setObject(image, forKey: key as NSString)
        return image
    }
    /// To look at it closer: black on white, as in the PDF.
    static func onWhite(_ image: UIImage) -> UIImage {
        let format = UIGraphicsImageRendererFormat(); format.scale = image.scale; format.opaque = true
        let edge = image.size.width * 0.04
        let size = CGSize(width: image.size.width + edge * 2, height: image.size.height + edge * 2)
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor.white.setFill(); context.fill(CGRect(origin: .zero, size: size))
            image.draw(at: CGPoint(x: edge, y: edge))
        }
    }
}

/// What is wider than the column: it slides from one edge of the screen to the other, and fades on the side where it goes on.
struct ReadingSlide<Content: View>: View {
    @ViewBuilder let content: Content
    @State private var rest = Rest(before: false, after: true)
    private struct Rest: Equatable { var before: Bool; var after: Bool }
    /// The margin of the text on each side.
    private let margin: CGFloat = 24

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) { content.padding(.horizontal, margin) }
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .onScrollGeometryChange(for: Rest.self) { page in
                Rest(before: page.visibleRect.minX > margin, after: page.contentSize.width - page.visibleRect.maxX > margin)
            } action: { _, new in rest = new }
            .mask {
                HStack(spacing: 0) {
                    side(rest.before, from: .leading, to: .trailing)
                    Rectangle()
                    side(rest.after, from: .trailing, to: .leading)
                }
            }
            .animation(.easeOut(duration: 0.15), value: rest)
            .padding(.horizontal, -margin)
    }
    private func side(_ goesOn: Bool, from: UnitPoint, to: UnitPoint) -> some View {
        LinearGradient(colors: [.black.opacity(goesOn ? 0 : 1), .black], startPoint: from, endPoint: to).frame(width: margin * 2)
    }
}

/// A figure, a table or an equation of the PDF, at the measure of the text around it.
struct ReadingPicture: View {
    let visual: PDFReadingVisual
    let image: UIImage
    /// The size of the letters of the text.
    let letters: CGFloat
    /// The width of the column.
    let width: CGFloat
    let open: () -> Void
    @Environment(\.colorScheme) private var scheme

    /// How large it would be with its own letters at a part of those of the text.
    static func size(_ visual: PDFReadingVisual, letters: CGFloat) -> CGSize {
        let scale = letters / max(4, visual.type)
        return CGSize(width: visual.size.width * scale, height: visual.size.height * scale)
    }

    var body: some View {
        switch visual.kind {
        case .equation: equation
        case .table: table
        case .figure, .page: figure
        }
    }
    private func touch(_ content: some View) -> some View {
        Button(action: open) { content.contentShape(Rectangle()) }
            .buttonStyle(.plain).accessibilityLabel(visual.label).accessibilityHint("Montre de plus près")
    }
    @ViewBuilder private var drawn: some View {
        if visual.inked { Image(uiImage: image).resizable().renderingMode(.template).interpolation(.high).foregroundStyle(AtelierTheme.text) }
        else { Image(uiImage: image).resizable().interpolation(.high) }
    }
    /// The white of a figure is a little less bright at night.
    private var ground: Color { scheme == .dark ? Color(white: 0.93) : .white }
    private var figure: some View {
        // A small drawing is not blown up to the whole width.
        let most = min(width, max(160, visual.size.width * 2.2))
        return touch(
            drawn.scaledToFit().padding(12).frame(maxWidth: most).background(.white)
                .colorMultiply(ground)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .shadow(color: .black.opacity(scheme == .dark ? 0 : 0.07), radius: 3, y: 1)
                .frame(maxWidth: .infinity)
        )
    }
    private var equation: some View {
        let room = visual.number == nil ? width : width - 40
        let natural = Self.size(visual, letters: letters)
        let fitted = min(natural.width, room)
        return HStack(spacing: 0) {
            touch(drawn.scaledToFit().frame(width: fitted).padding(.vertical, 4)).frame(maxWidth: .infinity)
            if let number = visual.number {
                Text(verbatim: number).font(.system(size: letters * 0.8, design: .serif)).foregroundStyle(AtelierTheme.secondaryText)
                    .fixedSize().frame(minWidth: 40, alignment: .trailing)
            }
        }
    }
    /// A table wider than the column slides, and keeps letters one can read.
    static func slides(_ visual: PDFReadingVisual, letters: CGFloat, width: CGFloat) -> Bool { size(visual, letters: letters * 0.82).width > width * 1.15 }
    @ViewBuilder private var table: some View {
        let natural = Self.size(visual, letters: letters * 0.82)
        if Self.slides(visual, letters: letters, width: width) {
            ReadingSlide { touch(sheet(natural.width)) }
        } else {
            touch(sheet(min(natural.width, width))).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
    @ViewBuilder private func sheet(_ side: CGFloat) -> some View {
        if visual.inked { drawn.scaledToFit().frame(width: side) }
        else {
            drawn.scaledToFit().padding(10).frame(width: side).background(.white).colorMultiply(ground)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }
}
