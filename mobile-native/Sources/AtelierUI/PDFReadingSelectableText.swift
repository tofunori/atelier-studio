import SwiftUI
import UIKit

struct PDFReadingHighlight {
    let range: NSRange
    let color: UIColor
    let underline: Bool
    var strikethrough: Bool = false
    /// The mark a tap on this passage opens, nil when it cannot be opened from the reading view.
    var markID: String? = nil
    var hasNote: Bool = false
}

/// UIKit exposes the exact UTF-16 selection, including repeated text, without Markdown conversion.
struct PDFReadingSelectableText: UIViewRepresentable {
    let text: String
    let font: UIFont
    let highlights: [PDFReadingHighlight]
    var levels: [Int8] = []
    /// Where the paragraph moves on to the next PDF page, with the label shown in the margin.
    var pageBreaks: [(offset: Int, label: String)] = []
    var onHighlight: (NSRange) -> Void = { _ in }
    let onAnnotate: (NSRange) -> Void
    let onQuote: (NSRange) -> Void
    var onOpenMark: (String) -> Void = { _ in }
    var onFigure: (String) -> Void = { _ in }
    /// A touch on plain text, that nothing else takes.
    var onTap: () -> Void = {}
    /// The words one chooses, and where they are in the window. An empty range: none any more.
    /// With it the menu of the system stays away, and the palette of the reader takes its place.
    var onSelect: ((UITextView, NSRange, CGRect) -> Void)? = nil
    /// The room between two lines, in parts of the size of the text.
    var leading: CGFloat = PDFReadingSelectableText.leading
    var tone: UIColor = .label
    /// The first letters set stronger: « Figure 2. » at the head of its caption.
    var label = 0

    static let leading: CGFloat = 0.3
    static let figureScheme = "atelier-figure"

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> PDFReadingTextView {
        let view = PDFReadingTextView()
        view.isEditable = false; view.isSelectable = true; view.isScrollEnabled = false
        view.backgroundColor = .clear; view.textContainerInset = .zero; view.clipsToBounds = false
        view.textContainer.lineFragmentPadding = 0; view.delegate = context.coordinator
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
        tap.cancelsTouchesInView = false; tap.delegate = context.coordinator
        view.addGestureRecognizer(tap)
        return view
    }
    func updateUIView(_ view: PDFReadingTextView, context: Context) {
        context.coordinator.parent = self
        let content = Self.attributed(text, font: font, levels: levels, highlights: highlights, leading: leading, tone: tone, label: label)
        // The paper one reads on may be darker or lighter than the phone.
        let style: UIUserInterfaceStyle = context.environment.colorScheme == .dark ? .dark : .light
        if view.overrideUserInterfaceStyle != style { view.overrideUserInterfaceStyle = style }
        view.linkTextAttributes = [.foregroundColor: UIColor(AtelierTheme.blue)]
        if !content.isEqual(to: view.attributedText) {
            let selection = view.selectedRange
            context.coordinator.quiet = true
            view.attributedText = content
            if NSMaxRange(selection) <= content.length { view.selectedRange = selection }
            context.coordinator.quiet = false
        }
        // SwiftUI refreshes this view when the reading appearance changes.
        let opacity = context.environment.colorScheme == .dark ? 0.30 : 0.28
        view.update(marks: highlights.filter { !$0.underline && !$0.strikethrough }.map { ($0.range, $0.color.withAlphaComponent(opacity)) },
                    notes: highlights.filter(\.hasNote).map { (NSMaxRange($0.range), $0.color.withAlphaComponent(1)) },
                    pageBreaks: pageBreaks, font: font)
    }

    /// Text with the reading font, its superscripts and subscripts, muted paragraph numbers, figure links,
    /// and the marks drawn as text attributes (underline, strikethrough). Highlights are drawn by the view.
    static func attributed(_ text: String, font: UIFont, levels: [Int8], highlights: [PDFReadingHighlight],
                           leading: CGFloat = leading, tone: UIColor = .label, label: Int = 0) -> NSAttributedString {
        let paragraph = NSMutableParagraphStyle(); paragraph.lineSpacing = font.pointSize * leading
        let content = NSMutableAttributedString(string: text, attributes: [.font: font, .foregroundColor: tone, .paragraphStyle: paragraph])
        if label > 0, label <= content.length {
            content.addAttributes([.font: UIFont.systemFont(ofSize: font.pointSize, weight: .medium), .foregroundColor: UIColor.label],
                                  range: NSRange(location: 0, length: label))
        }
        if levels.count == content.length {
            var index = 0
            while index < levels.count {
                let level = levels[index]
                var end = index + 1
                while end < levels.count && levels[end] == level { end += 1 }
                if level != 0 {
                    content.addAttributes([.font: font.withSize(font.pointSize * 0.7),
                                           .baselineOffset: level > 0 ? font.pointSize * 0.33 : -font.pointSize * 0.15],
                                          range: NSRange(location: index, length: end - index))
                }
                index = end
            }
        }
        let whole = NSRange(location: 0, length: content.length)
        if let number = try? NSRegularExpression(pattern: #"^\[\d{1,3}\]"#).firstMatch(in: text, range: whole) {
            content.addAttribute(.foregroundColor, value: UIColor.secondaryLabel, range: number.range)
        }
        for (pattern, sign) in [(#"\b(?:Figures?|Figs?\.)\s?(\d{1,2})[a-z]?\b"#, ""), (#"\b(?:Tables?|Tableaux?)\s([A-Z]?\d{1,2})\b"#, "t")] {
            guard let mentions = try? NSRegularExpression(pattern: pattern) else { continue }
            for match in mentions.matches(in: text, range: whole) where match.range.location >= label {
                let number = (text as NSString).substring(with: match.range(at: 1)).lowercased()
                if let url = URL(string: "\(figureScheme)://\(sign)\(number)") { content.addAttribute(.link, value: url, range: match.range) }
            }
        }
        for mark in highlights where mark.range.location >= 0 && NSMaxRange(mark.range) <= content.length {
            if mark.strikethrough {
                content.addAttributes([.strikethroughStyle: NSUnderlineStyle.single.rawValue, .strikethroughColor: mark.color], range: mark.range)
            } else if mark.underline {
                content.addAttributes([.underlineStyle: NSUnderlineStyle.single.rawValue, .underlineColor: mark.color], range: mark.range)
            }
        }
        return content
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: PDFReadingTextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0 else { return nil }
        return CGSize(width: width, height: ceil(uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height))
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
        var parent: PDFReadingSelectableText
        /// The text itself is changing: its selection says nothing.
        var quiet = false
        init(_ parent: PDFReadingSelectableText) { self.parent = parent }
        func textViewDidChangeSelection(_ textView: UITextView) {
            guard !quiet, let choose = parent.onSelect else { return }
            let range = textView.selectedRange
            guard range.length > 0, let chosen = textView.selectedTextRange else { choose(textView, NSRange(location: 0, length: 0), .zero); return }
            var box = CGRect.null
            for part in textView.selectionRects(for: chosen) where part.rect.width > 0.5 && !part.rect.isInfinite { box = box.union(part.rect) }
            choose(textView, range, box.isNull ? .zero : textView.convert(box, to: nil))
        }
        func textView(_ textView: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard SelectableChatText.passage(in: parent.text, range: range) != nil else { return UIMenu(children: suggestedActions) }
            if parent.onSelect != nil { return UIMenu(children: []) }
            // Capture the current value: a delayed menu action cannot annotate a newly displayed block.
            let current = parent
            func action(_ title: String, icon: String, callback: @escaping (NSRange) -> Void) -> UIAction {
                UIAction(title: title, image: UIImage(systemName: icon)) { [weak textView] _ in
                    textView?.selectedTextRange = nil; textView?.resignFirstResponder()
                    Task { @MainActor in await Task.yield(); callback(range) }
                }
            }
            return UIMenu(children: [action("Surligner", icon: "highlighter", callback: current.onHighlight),
                                    action("Note", icon: "note.text", callback: current.onAnnotate),
                                    action("Citer", icon: "text.quote", callback: current.onQuote)] + suggestedActions)
        }

        func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem, defaultAction: UIAction) -> UIAction? {
            guard case let .link(url) = textItem.content, url.scheme == PDFReadingSelectableText.figureScheme, let number = url.host() else {
                return defaultAction
            }
            let open = parent.onFigure
            return UIAction { _ in open(number) }
        }

        func textView(_ textView: UITextView, menuConfigurationFor textItem: UITextItem, defaultMenu: UIMenu) -> UITextItem.MenuConfiguration? {
            if case let .link(url) = textItem.content, url.scheme == PDFReadingSelectableText.figureScheme { return nil }
            return UITextItem.MenuConfiguration(menu: defaultMenu)
        }

        /// A tap on a marked passage opens its annotation, unless it lands on a figure link or ends a selection.
        @objc func tapped(_ gesture: UITapGestureRecognizer) {
            guard gesture.state == .ended, let view = gesture.view as? UITextView, view.selectedRange.length == 0,
                  let position = view.closestPosition(to: gesture.location(in: view)) else { return }
            let index = view.offset(from: view.beginningOfDocument, to: position)
            guard index >= 0, index < view.attributedText.length else { return }
            guard view.attributedText.attribute(.link, at: index, effectiveRange: nil) == nil else { return }
            if let id = parent.highlights.last(where: { $0.markID != nil && NSLocationInRange(index, $0.range) })?.markID { parent.onOpenMark(id) }
            else { parent.onTap() }
        }
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}

/// Draws highlights as a soft marker under the text (rounded, one stroke per line, no stripes between lines),
/// plus the margin signs: a note at the end of an annotated passage, the page where the paragraph continues.
final class PDFReadingTextView: UITextView {
    private var marks: [(range: NSRange, color: UIColor)] = []
    private var notes: [(offset: Int, color: UIColor)] = []
    private var pageBreaks: [(offset: Int, label: String)] = []
    private var letters = UIFont.systemFont(ofSize: 17)
    private var drawn: [CALayer] = []

    func update(marks: [(NSRange, UIColor)], notes: [(Int, UIColor)], pageBreaks: [(offset: Int, label: String)], font: UIFont) {
        self.marks = marks.map { (range: $0.0, color: $0.1) }; self.notes = notes.map { (offset: $0.0, color: $0.1) }
        self.pageBreaks = pageBreaks; letters = font
        setNeedsLayout()
    }

    /// A line as it is set: its letters, and where they stand without the room left between two lines.
    struct Line { let range: NSRange; let box: CGRect }
    var lines: [Line] {
        guard let manager = textLayoutManager, let content = manager.textContentManager else { return [] }
        let start = manager.documentRange.location, inset = textContainerInset, letters = letters
        var lines: [Line] = []
        manager.enumerateTextLayoutFragments(from: start, options: [.ensuresLayout]) { fragment in
            let origin = fragment.layoutFragmentFrame.origin
            let first = content.offset(from: start, to: fragment.rangeInElement.location)
            for line in fragment.textLineFragments {
                let bounds = line.typographicBounds, base = origin.y + bounds.minY + line.glyphOrigin.y
                lines.append(Line(range: NSRange(location: first + line.characterRange.location, length: line.characterRange.length),
                                  box: CGRect(x: inset.left + origin.x + bounds.minX, y: inset.top + base - letters.ascender, width: bounds.width, height: letters.lineHeight)))
            }
            return true
        }
        return lines
    }
    private func caret(at offset: Int) -> CGFloat? {
        guard let position = position(from: beginningOfDocument, offset: offset) else { return nil }
        let caret = caretRect(for: position)
        return caret.isNull || caret.isInfinite ? nil : caret.midX
    }
    /// One box for each line of a passage, from its first letter to its last: the blank that ends a line is not marked.
    func boxes(of range: NSRange, in lines: [Line]) -> [CGRect] {
        let text = attributedText.string as NSString
        guard range.location >= 0, NSMaxRange(range) <= text.length else { return [] }
        return lines.compactMap { line -> CGRect? in
            let part = NSIntersectionRange(line.range, range)
            guard part.length > 0 else { return nil }
            var end = NSMaxRange(part)
            while end > part.location, let sign = Unicode.Scalar(text.character(at: end - 1)), CharacterSet.whitespacesAndNewlines.contains(sign) { end -= 1 }
            guard end > part.location else { return nil }
            // The place after a word cut by the line belongs to the next line.
            guard let to = end == NSMaxRange(line.range) ? line.box.maxX : caret(at: end) else { return nil }
            let from = part.location == line.range.location ? line.box.minX : caret(at: part.location) ?? line.box.minX
            guard to - from > 0.5 else { return nil }
            return CGRect(x: from, y: line.box.minY, width: to - from, height: line.box.height)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        drawn.forEach { $0.removeFromSuperlayer() }; drawn = []
        guard !marks.isEmpty || !notes.isEmpty || !pageBreaks.isEmpty else { return }
        let lines = self.lines
        // The line of an offset: a mark that ends a line stays on that line.
        func line(at offset: Int) -> CGRect? { (lines.last { $0.range.location <= max(0, offset) } ?? lines.first)?.box }
        for mark in marks {
            let path = UIBezierPath()
            for box in boxes(of: mark.range, in: lines) {
                path.append(UIBezierPath(roundedRect: box.insetBy(dx: -1.5, dy: -1), cornerRadius: 4))
            }
            let layer = CAShapeLayer()
            layer.path = path.cgPath; layer.fillColor = mark.color.resolvedColor(with: traitCollection).cgColor
            self.layer.insertSublayer(layer, at: 0); drawn.append(layer)
        }
        let gutter = bounds.maxX + 4
        for note in notes {
            guard let caret = line(at: note.offset - 1), let symbol = UIImage(systemName: "text.bubble")?
                .applyingSymbolConfiguration(.init(pointSize: 11, weight: .regular)) else { continue }
            let size = CGSize(width: 14, height: 14)
            let color = note.color.resolvedColor(with: traitCollection)
            let image = UIGraphicsImageRenderer(size: size).image { _ in
                let scale = min(size.width / max(1, symbol.size.width), size.height / max(1, symbol.size.height))
                let fitted = CGSize(width: symbol.size.width * scale, height: symbol.size.height * scale)
                symbol.withTintColor(color, renderingMode: .alwaysOriginal)
                    .draw(in: CGRect(x: (size.width - fitted.width) / 2, y: (size.height - fitted.height) / 2, width: fitted.width, height: fitted.height))
            }
            let layer = CALayer()
            layer.frame = CGRect(x: gutter, y: caret.midY - size.height / 2, width: size.width, height: size.height)
            layer.contents = image.cgImage; layer.contentsGravity = .resizeAspect; layer.contentsScale = image.scale
            self.layer.addSublayer(layer); drawn.append(layer)
        }
        for item in pageBreaks {
            guard let caret = line(at: item.offset) else { continue }
            let text = CATextLayer()
            text.string = NSAttributedString(string: item.label, attributes: [
                .font: UIFont.systemFont(ofSize: 10, weight: .medium),
                .foregroundColor: UIColor.secondaryLabel.resolvedColor(with: traitCollection)])
            text.contentsScale = traitCollection.displayScale
            let size = CGSize(width: 30, height: 12)
            text.bounds = CGRect(origin: .zero, size: size); text.alignmentMode = .center
            text.position = CGPoint(x: gutter + 5, y: caret.midY)
            text.transform = CATransform3DMakeRotation(-.pi / 2, 0, 0, 1)
            self.layer.addSublayer(text); drawn.append(text)
        }
    }

    /// Margin signs sit outside the text; touches there still reach the reading list.
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { bounds.contains(point) }
}
