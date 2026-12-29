import SwiftUI
import UIKit

/// Lightweight lexical colouring shared by the script reader and the source.
@MainActor enum SourceSyntax {
    struct Rule { let pattern: String; let color: UIColor }
    private static func tone(_ light: UInt32, _ dark: UInt32) -> UIColor {
        UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: 1)
        }
    }
    /// The same colours as the code of a chat.
    static let text = UIColor(AtelierTheme.text)
    static let command = tone(0x286ca6, 0x8bbceb)
    static let keyword = tone(0x9b3ab9, 0xdb8bf4)
    static let string = tone(0x267d45, 0x90d9a1)
    static let number = tone(0xa15b00, 0xefbc7d)
    static let comment = UIColor(AtelierTheme.tertiaryText)
    static let bracket = UIColor(AtelierTheme.secondaryText)

    static func rules(for name: String) -> [Rule] {
        let ext = (name as NSString).pathExtension.lowercased()
        if ["tex", "bib", "sty", "cls"].contains(ext) {
            return [
                Rule(pattern: #"\\(?:[a-zA-Z@]+|.)"#, color: command),
                Rule(pattern: #"%[^\n]*"#, color: comment),
                Rule(pattern: #"\$[^$\n]*\$"#, color: keyword),
                Rule(pattern: #"[{}\[\]]"#, color: bracket)
            ]
        }
        let hashComments = ["py", "r", "jl", "sh", "bash", "yaml", "yml", "toml"].contains(ext)
        let comments = hashComments ? #"#[^\n]*"# : #"//[^\n]*|/\*[\s\S]*?\*/"#
        let keywords: String
        switch ext {
        case "py": keywords = "False|None|True|and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield|match|case"
        case "r": keywords = "function|if|else|for|while|repeat|in|next|break|TRUE|FALSE|NULL|NA|NaN|Inf"
        case "jl": keywords = "function|end|if|else|elseif|for|while|return|using|import|export|module|struct|mutable|const|let|begin|do|in|true|false|nothing|try|catch|macro"
        case "sh", "bash": keywords = "if|then|else|elif|fi|for|while|do|done|case|esac|in|function|return|export|local|set|cd|echo|exit|source"
        case "swift": keywords = "import|struct|class|enum|func|let|var|if|else|guard|return|switch|case|async|await|throw|throws|try|public|private|true|false|nil"
        case "js", "jsx", "ts", "tsx", "rs": keywords = "import|export|from|const|let|var|function|class|interface|type|if|else|for|while|return|async|await|try|catch|throw|new|true|false|null|undefined|fn|pub|impl|use|match|mut|self"
        case "json", "yaml", "yml": keywords = "true|false|null"
        default: keywords = ""
        }
        guard !["txt", "md", "markdown", "csv", "tsv"].contains(ext) else {
            return ["md", "markdown"].contains(ext) ? [Rule(pattern: #"(?m)^#{1,6}\s[^\n]*|`[^`\n]+`"#, color: command)] : []
        }
        var rules = [
            Rule(pattern: comments, color: comment),
            Rule(pattern: #"\"\"\"[\s\S]*?\"\"\"|'''[\s\S]*?'''|\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'"#, color: string)
        ]
        if !keywords.isEmpty { rules.append(Rule(pattern: "\\b(?:\(keywords))\\b", color: keyword)) }
        rules.append(Rule(pattern: #"\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b"#, color: number))
        return rules
    }
    /// Nothing of the language runs over the end of a line: a line can be coloured alone.
    /// The place of a line, counted from 1.
    static func line(_ number: Int, of text: String) -> NSRange? {
        let whole = text as NSString
        var start = 0
        for _ in 1..<max(1, number) {
            let next = NSMaxRange(whole.lineRange(for: NSRange(location: start, length: 0)))
            guard next > start, next < whole.length else { return nil }
            start = next
        }
        return NSRange(location: start, length: 0)
    }
    static func byLine(_ name: String) -> Bool {
        ["tex", "bib", "sty", "cls", "md", "markdown", "txt", "csv", "tsv", "yaml", "yml", "toml"].contains((name as NSString).pathExtension.lowercased())
    }
    static func font(_ size: CGFloat = 15) -> UIFont {
        UIFontMetrics(forTextStyle: .body).scaledFont(for: UIFont.monospacedSystemFont(ofSize: size, weight: .regular))
    }
    static func plain(_ size: CGFloat = 15) -> [NSAttributedString.Key: Any] {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byWordWrapping
        paragraph.lineSpacing = 3
        return [.paragraphStyle: paragraph, .font: font(size), .foregroundColor: text]
    }
    static func attributed(_ text: String, name: String, size: CGFloat = 15) -> NSAttributedString {
        let result = NSMutableAttributedString(string: text, attributes: plain(size))
        // Bound lexical work for large source files; the rest stays editable plain text.
        let prefix = String(text.prefix(200_000))
        for (range, color) in colors(in: text, range: NSRange(prefix.startIndex..<prefix.endIndex, in: prefix), name: name) {
            result.addAttribute(.foregroundColor, value: color, range: range)
        }
        return result
    }
    private static var patterns: [String: (regex: NSRegularExpression, rules: [Rule])] = [:]
    static func colors(in text: String, range: NSRange, name: String) -> [(NSRange, UIColor)] {
        let key = (name as NSString).pathExtension.lowercased()
        if patterns[key] == nil {
            let rules = rules(for: name)
            let pattern = rules.enumerated().map { "(?<t\($0.offset)>\($0.element.pattern))" }.joined(separator: "|")
            guard !rules.isEmpty, let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
            patterns[key] = (regex, rules)
        }
        guard let known = patterns[key] else { return [] }
        var result: [(NSRange, UIColor)] = []
        known.regex.enumerateMatches(in: text, range: range) { match, _, _ in
            guard let match else { return }
            for (index, rule) in known.rules.enumerated() where match.range(withName: "t\(index)").location != NSNotFound {
                result.append((match.range, rule.color)); break
            }
        }
        return result
    }
}

/// What the bar over the keyboard does to the text one writes.
@MainActor @Observable
final class SourceController {
    @ObservationIgnored fileprivate weak var view: UITextView? { didSet { if let asked, view != nil { go(to: asked) } } }
    private(set) var canUndo = false
    private(set) var canRedo = false
    @ObservationIgnored private var asked: NSRange?

    /// A sign, or a pair that takes the chosen words inside it.
    func insert(_ sign: String, _ closing: String = "") {
        guard let view else { return }
        guard !closing.isEmpty else { view.insertText(sign); return }
        let range = view.selectedRange, inside = (view.text as NSString).substring(with: range) as NSString
        view.insertText(sign + (inside as String) + closing)
        view.selectedRange = NSRange(location: range.location + (sign as NSString).length, length: inside.length)
    }
    func undo() { view?.undoManager?.undo(); refresh() }
    func redo() { view?.undoManager?.redo(); refresh() }
    func refresh() {
        let undo = view?.undoManager?.canUndo == true, redo = view?.undoManager?.canRedo == true
        if canUndo != undo { canUndo = undo }
        if canRedo != redo { canRedo = redo }
    }
    func end() { view?.resignFirstResponder() }
    /// The cursor after some words, the keyboard up: what a capture shows.
    func write(after words: String) {
        Task {
            for _ in 0..<20 where view?.window == nil { try? await Task.sleep(for: .milliseconds(100)) }
            guard let view else { return }
            view.becomeFirstResponder()
            let place = (view.text as NSString).range(of: words)
            guard place.location != NSNotFound else { return }
            view.selectedRange = NSRange(location: NSMaxRange(place), length: 0)
            view.scrollRangeToVisible(view.selectedRange)
        }
    }
    func find() { view?.findInteraction?.presentFindNavigator(showingReplace: false) }
    /// Shows a line in the middle of the screen, even before the text is there.
    func go(to range: NSRange) {
        guard let view = view as? PositionRestoringSourceView else { asked = range; return }
        asked = nil
        view.restoreOffset = nil; view.marked = range.location; view.revealRange = range
        view.setNeedsLayout()
    }
}

struct SyntaxSourceEditor: UIViewRepresentable {
    let workspace: WorkspaceModel
    var controller: SourceController? = nil
    /// The room the dock or the keyboard takes at the bottom.
    var bottom: CGFloat = 0
    func makeCoordinator() -> Coordinator { Coordinator(workspace: workspace, controller: controller) }
    func makeUIView(context: Context) -> PositionRestoringSourceView {
        let view = PositionRestoringSourceView()
        view.delegate = context.coordinator
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = AtelierTheme.backgroundUIColor
        view.tintColor = UIColor(AtelierTheme.text2)
        view.autocorrectionType = .no; view.autocapitalizationType = .none
        view.smartQuotesType = .no; view.smartDashesType = .no; view.smartInsertDeleteType = .no
        view.isFindInteractionEnabled = true
        view.contentInsetAdjustmentBehavior = .never
        view.textContainerInset = UIEdgeInsets(top: 12, left: PositionRestoringSourceView.margin, bottom: 24, right: 12)
        view.textContainer.widthTracksTextView = true
        view.textContainer.lineBreakMode = .byWordWrapping
        view.alwaysBounceVertical = true
        view.showsHorizontalScrollIndicator = false
        view.keyboardDismissMode = .interactive
        view.accessibilityIdentifier = "latexSource"
        room(view)
        context.coordinator.update(view)
        controller?.view = view
        return view
    }
    func updateUIView(_ view: PositionRestoringSourceView, context: Context) {
        room(view)
        context.coordinator.update(view)
    }
    private func room(_ view: UITextView) {
        guard view.contentInset.bottom != bottom else { return }
        view.contentInset.bottom = bottom; view.verticalScrollIndicatorInsets.bottom = bottom
        // The keyboard has just come up over the line one touched.
        if view.isFirstResponder { view.scrollRangeToVisible(view.selectedRange) }
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        let workspace: WorkspaceModel
        let controller: SourceController?
        var documentID: UUID?
        var applying = false
        private var shownNotes: [ReadingNote] = []
        /// The words that have just been written, coloured without going over the rest.
        private var written: NSRange?
        init(workspace: WorkspaceModel, controller: SourceController? = nil) { self.workspace = workspace; self.controller = controller }
        func update(_ view: UITextView) {
            let notes = workspace.documentReadingNotes
            guard documentID != workspace.documentID || view.text != workspace.source || shownNotes != notes else { return }
            shownNotes = notes
            let changedDocument = documentID != workspace.documentID
            applying = true
            let source = view as? PositionRestoringSourceView, old = view.selectedRange, offset = source?.restoreOffset ?? view.contentOffset
            let styled = NSMutableAttributedString(attributedString: SourceSyntax.attributed(workspace.source, name: workspace.sourceName))
            for note in notes {
                guard let range = note.resolvedRange(in: workspace.source) else { continue }
                let ink = note.color.uiColor
                if note.style == .underline { styled.addAttributes([.underlineStyle: NSUnderlineStyle.thick.rawValue, .underlineColor: ink], range: range) }
                else { styled.addAttribute(.backgroundColor, value: ink.withAlphaComponent(0.3), range: range) }
            }
            view.attributedText = styled
            view.typingAttributes = SourceSyntax.plain()
            documentID = workspace.documentID
            source?.textChanged()
            if let selection = workspace.selection, case .selection(let range) = selection.indices {
                view.selectedRange = NSRange(range, in: workspace.source)
            } else if changedDocument { view.selectedRange = NSRange(location: 0, length: 0) }
            else if NSMaxRange(old) <= view.text.utf16.count { view.selectedRange = old }
            source?.restoreOffset = changedDocument ? workspace.sourceOffsets[workspace.documentID] ?? .zero : offset
            view.setNeedsLayout()
            applying = false
            controller?.refresh()
        }
        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard !applying, let documentID, documentID == workspace.documentID,
                  workspace.shows(.document), workspace.documentMode == .source,
                  (scrollView as? PositionRestoringSourceView)?.restoreOffset == nil else { return }
            workspace.sourceOffsets[documentID] = scrollView.contentOffset
        }
        func textView(_ view: UITextView, editMenuForTextIn range: NSRange, suggestedActions: [UIMenuElement]) -> UIMenu? {
            guard let selected = Range(range, in: workspace.source), range.length > 0 else { return UIMenu(children: suggestedActions) }
            let quote = UIAction(title: "Citer", image: UIImage(systemName: "text.quote")) { [weak self, weak view] _ in
                guard let self else { return }
                self.workspace.selection = TextSelection(range: selected)
                guard let passage = self.workspace.activePassage else { return }
                view?.resignFirstResponder()
                Task { @MainActor in
                    await Task.yield()
                    self.workspace.addDocumentPassageToChat(passage)
                }
            }
            let note = UIAction(title: "Annoter", image: UIImage(systemName: "highlighter")) { [weak self, weak view] _ in
                guard let self else { return }
                self.workspace.selection = TextSelection(range: selected)
                self.workspace.beginAnnotation()
                view?.resignFirstResponder()
            }
            return UIMenu(children: [quote, note] + suggestedActions)
        }
        func textViewDidBeginEditing(_ view: UITextView) {
            (view as? PositionRestoringSourceView)?.marked = nil
            if !workspace.editingSource { workspace.editingSource = true }
            controller?.refresh()
        }
        func textViewDidEndEditing(_ view: UITextView) {
            if workspace.editingSource { workspace.editingSource = false }
            view.setNeedsLayout()
        }
        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            written = NSRange(location: range.location, length: (text as NSString).length)
            return true
        }
        func textViewDidChange(_ view: UITextView) {
            guard !applying else { return }
            workspace.source = view.text
            (view as? PositionRestoringSourceView)?.textChanged()
            guard view.markedTextRange == nil else { return }
            colour(view, around: written); written = nil
            controller?.refresh()
            textViewDidChangeSelection(view)
        }
        private func colour(_ view: UITextView, around part: NSRange?) {
            applying = true
            defer { applying = false }
            let text = view.text ?? "", whole = NSRange(location: 0, length: (text as NSString).length)
            let near = part.flatMap { NSMaxRange($0) <= whole.length && SourceSyntax.byLine(workspace.sourceName) ? (text as NSString).lineRange(for: $0) : nil } ?? whole
            let selected = view.selectedRange, plain = SourceSyntax.plain()
            view.textStorage.beginEditing()
            view.textStorage.addAttributes(plain, range: near)
            for (range, color) in SourceSyntax.colors(in: text, range: near, name: workspace.sourceName) {
                view.textStorage.addAttribute(.foregroundColor, value: color, range: range)
            }
            view.textStorage.endEditing()
            view.selectedRange = selected
            view.typingAttributes = plain
        }
        func textViewDidChangeSelection(_ view: UITextView) {
            guard !applying else { return }
            if view.isFirstResponder { view.setNeedsLayout() }
            guard view.selectedRange.length > 0,
                  let range = Range(view.selectedRange, in: workspace.source) else {
                if workspace.selection != nil { workspace.selection = nil }
                return
            }
            workspace.selection = TextSelection(range: range)
        }
    }
}

/// The text of a source, with the number of its lines in the margin.
final class PositionRestoringSourceView: UITextView {
    static let margin: CGFloat = 42
    var restoreOffset: CGPoint?
    var revealRange: NSRange?
    /// A line to look at while one does not write.
    var marked: Int? { didSet { if marked != oldValue { setNeedsLayout() } } }
    private(set) var starts = [0]
    private var gutter: SourceGutter?

    func textChanged() {
        var starts = [0], index = 0
        for unit in (text ?? "").utf16 { index += 1; if unit == 10 { starts.append(index) } }
        self.starts = starts
        setNeedsLayout()
    }
    /// The line, from 0, that holds a character.
    func line(at character: Int) -> Int {
        var low = 0, high = starts.count
        while high - low > 1 { let middle = (low + high) / 2; if starts[middle] <= character { low = middle } else { high = middle } }
        return low
    }
    var current: Int? { isFirstResponder ? line(at: selectedRange.location) : marked.map { line(at: $0) } }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.height > 0 else { return }
        if let target = restoreOffset {
            layoutManager.ensureLayout(for: textContainer)
            let measuredHeight = sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude)).height
            let contentHeight = max(contentSize.height, measuredHeight)
            setContentOffset(CGPoint(x: 0, y: min(max(0, target.y), max(0, contentHeight - bounds.height + adjustedContentInset.bottom))), animated: false)
            restoreOffset = nil
        }
        if let range = revealRange, NSMaxRange(range) <= text.utf16.count {
            revealRange = nil
            layoutManager.ensureLayout(for: textContainer)
            let glyphs = layoutManager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            let line = layoutManager.boundingRect(forGlyphRange: glyphs, in: textContainer).offsetBy(dx: 0, dy: textContainerInset.top)
            let room = bounds.height - adjustedContentInset.bottom
            let lowest = max(0, max(contentSize.height, layoutManager.usedRect(for: textContainer).height + textContainerInset.top + textContainerInset.bottom) - room)
            setContentOffset(CGPoint(x: 0, y: min(max(0, line.midY - room * 0.4), lowest)), animated: false)
        }
        drawMargin()
    }
    private func drawMargin() {
        let strip = gutter ?? {
            let made = SourceGutter(); made.isUserInteractionEnabled = false; made.isOpaque = false; made.contentMode = .redraw
            insertSubview(made, at: 0); self.gutter = made
            return made
        }()
        strip.frame = CGRect(x: 0, y: contentOffset.y, width: bounds.width, height: bounds.height)
        strip.setNeedsDisplay()
    }
}

private final class SourceGutter: UIView {
    override func draw(_ rect: CGRect) {
        guard let view = superview as? PositionRestoringSourceView else { return }
        let manager = view.layoutManager, top = view.textContainerInset.top - frame.minY, length = manager.numberOfGlyphs
        let visible = manager.glyphRange(forBoundingRect: CGRect(x: 0, y: -top, width: view.textContainer.size.width, height: bounds.height), in: view.textContainer)
        let characters = manager.characterRange(forGlyphRange: visible, actualGlyphRange: nil)
        let font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .monospacedDigitSystemFont(ofSize: 11, weight: .regular), maximumPointSize: 14)
        let current = view.current, body = SourceSyntax.font()
        var line = view.line(at: characters.location)
        while line < view.starts.count, view.starts[line] <= NSMaxRange(characters) {
            let glyph = manager.glyphIndexForCharacter(at: view.starts[line])
            let place = glyph < length ? manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil) : manager.extraLineFragmentRect
            guard place.height > 0 else { line += 1; continue }
            if line == current {
                let next = line + 1 < view.starts.count ? manager.glyphIndexForCharacter(at: view.starts[line + 1]) : length
                let end = glyph < next ? manager.lineFragmentRect(forGlyphAt: next - 1, effectiveRange: nil).maxY : place.maxY
                UIColor(AtelierTheme.control).setFill()
                UIBezierPath(rect: CGRect(x: 0, y: place.minY + top - 1, width: bounds.width, height: end - place.minY)).fill()
            }
            let number = NSAttributedString(string: "\(line + 1)", attributes: [.font: font, .foregroundColor: UIColor(line == current ? AtelierTheme.text2 : AtelierTheme.tertiaryText)])
            let size = number.size()
            number.draw(at: CGPoint(x: PositionRestoringSourceView.margin - 6 - size.width, y: place.minY + top + body.ascender - font.ascender))
            line += 1
        }
    }
}
