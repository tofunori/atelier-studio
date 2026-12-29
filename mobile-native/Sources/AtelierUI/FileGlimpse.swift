import SwiftUI

/// What a file without a picture says at first sight: the lines or the cells
/// its card shows. The Mac reads the head of the file and gives only that.
struct FileGlimpse: Decodable, Equatable, Sendable {
    enum Kind: String, Decodable, Sendable { case code, note, paper, page, table }
    let kind: Kind
    var title: String? = nil
    var lines: [String] = []
    var rows: [[String]] = []
    /// A notebook that drew something: its picture goes under its code.
    var figure = false

    static let types: Set<String> = ["tex", "bib", "md", "markdown", "txt", "csv", "tsv", "json", "html", "css", "rs", "py", "r", "jl", "ts", "tsx", "js", "jsx",
                                     "toml", "yaml", "yml", "sh", "ipynb", "docx", "xlsx"]

    init(kind: Kind, title: String? = nil, lines: [String] = [], rows: [[String]] = [], figure: Bool = false) {
        self.kind = kind; self.title = title; self.lines = lines; self.rows = rows; self.figure = figure
    }
    private enum CodingKeys: String, CodingKey { case kind, title, lines, rows, figure }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        kind = try values.decode(Kind.self, forKey: .kind)
        title = try values.decodeIfPresent(String.self, forKey: .title)
        lines = try values.decodeIfPresent([String].self, forKey: .lines) ?? []
        rows = try values.decodeIfPresent([[String]].self, forKey: .rows) ?? []
        figure = try values.decodeIfPresent(Bool.self, forKey: .figure) ?? false
    }

    /// A file that is on this device, without the Mac.
    init?(local data: Data, ext: String) {
        guard let text = String(data: data.prefix(64 * 1024), encoding: .utf8) ?? String(data: data, encoding: .utf8), !text.contains("\0") else { return nil }
        func filled(_ text: String) -> [String] {
            text.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter { $0.contains { $0.isLetter || $0.isNumber } }
        }
        switch ext {
        // A Word document and a web page need the Mac to say what they hold.
        case "docx", "xlsx", "html": return nil
        case "md", "markdown", "txt":
            var lines = filled(text)
            var title: String?
            if lines.first?.hasPrefix("#") == true { title = lines.removeFirst().trimmingCharacters(in: CharacterSet(charactersIn: "# ")) }
            guard title != nil || !lines.isEmpty else { return nil }
            self.init(kind: .note, title: title, lines: lines.prefix(6).map(Self.plain))
        case "csv", "tsv":
            let lines = text.components(separatedBy: .newlines).filter { !$0.isEmpty }.prefix(8)
            guard let first = lines.first else { return nil }
            let mark: Character = ext == "tsv" || first.contains("\t") ? "\t" : first.contains(";") && !first.contains(",") ? ";" : ","
            self.init(kind: .table, rows: lines.map { line in
                line.split(separator: mark, omittingEmptySubsequences: false).prefix(4).map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "\" ")) }
            })
        case "ipynb":
            guard let cells = Self.cells(data) else { return nil }
            let code = cells.filter { $0["cell_type"] as? String == "code" }.map { Self.text($0["source"]) }.filter { !$0.isEmpty }
            guard !code.isEmpty else { return nil }
            self.init(kind: .code, lines: Self.head(code.joined(separator: "\n\n")), figure: Self.picture(ofNotebook: data) != nil)
        default:
            let body = ext == "tex" ? text.range(of: "\\begin{document}").map { String(text[$0.upperBound...]) } ?? text : text
            let lines = Self.head(body)
            guard !lines.isEmpty else { return nil }
            self.init(kind: .code, lines: lines)
        }
    }
    private static func head(_ text: String) -> [String] {
        text.components(separatedBy: "\n").drop { $0.trimmingCharacters(in: .whitespaces).isEmpty }.prefix(12)
            .map { String($0.replacingOccurrences(of: "\t", with: "    ").prefix(72)) }
    }
    private static func plain(_ line: String) -> String {
        var line = line
        for mark in ["- ", "* ", "+ "] where line.hasPrefix(mark) { line.removeFirst(2) }
        return line.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "`", with: "")
    }
    private static func text(_ value: Any?) -> String { (value as? [String])?.joined() ?? value as? String ?? "" }
    private static func cells(_ data: Data) -> [[String: Any]]? {
        ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["cells"] as? [[String: Any]]
    }
    /// The first picture a notebook drew.
    static func picture(ofNotebook data: Data) -> Data? {
        for cell in cells(data) ?? [] {
            for output in cell["outputs"] as? [[String: Any]] ?? [] {
                let drawn = text((output["data"] as? [String: Any])?["image/png"])
                if !drawn.isEmpty { return Data(base64Encoded: drawn, options: .ignoreUnknownCharacters) }
            }
        }
        return nil
    }
}

/// A file as its card shows it: the picture, the page, the code or the table
/// itself. Drawn on a card 188 points wide, then to the size it is given.
struct FilePreview: View {
    let item: GalleryArtifact
    let gallery: GalleryModel
    /// How wide it will be, which says how fine a picture to ask for.
    var width: CGFloat = 190
    @State private var image: UIImage?
    @State private var glimpse: FileGlimpse?
    @State private var tried = false

    var body: some View {
        GeometryReader { space in
            drawn(space.size.width / 188, space.size)
                .frame(width: space.size.width, height: space.size.height, alignment: .topLeading)
                .clipped()
        }
        .accessibilityHidden(true)
        .task(id: "\(gallery.connectionRevision):\(item.id):\(item.version ?? "")") { await load() }
    }
    private func load() async {
        if item.format.id != "html", let known = await gallery.miniature(of: item, side: width) { image = known }
        if item.ext == "ipynb" || image == nil { glimpse = await gallery.glimpse(item) }
        // The Mac only pictures the web pages it already opened: their words come first.
        if item.format.id == "html", let known = await gallery.miniature(of: item, side: width) { image = known }
        if !Task.isCancelled { tried = true }
    }

    @ViewBuilder private func drawn(_ k: CGFloat, _ size: CGSize) -> some View {
        let image = self.image ?? gallery.knownMiniature(of: item, side: width)
        if item.ext == "ipynb", let glimpse, let image { notebook(glimpse, image, k, size) }
        else if let image { picture(image, size) }
        else if let glimpse {
            switch glimpse.kind {
            case .code: CodeCard(lines: glimpse.lines, name: item.ext == "ipynb" ? "cahier.py" : item.name, k: k).background(AtelierTheme.control)
            case .paper: paper(glimpse, k)
            case .note, .page: note(glimpse, k)
            case .table: table(glimpse.rows, k)
            }
        } else {
            ZStack {
                AtelierTheme.control
                if tried { Image(systemName: item.format.family == .videos ? "film" : item.symbol).font(.system(size: 26 * k)).foregroundStyle(AtelierTheme.secondaryText) }
            }
        }
    }
    /// A figure shows whole, a photograph fills, a page shows its top.
    @ViewBuilder private func picture(_ image: UIImage, _ size: CGSize) -> some View {
        let shape = image.size.width / max(1, image.size.height)
        if item.ext == "pdf" || item.format.id == "html" {
            Image(uiImage: image).resizable().scaledToFill().frame(width: size.width, height: size.height, alignment: .top).background(.white)
        } else if ["jpg", "heic", "webp"].contains(item.format.id) || (shape > 1.35 && shape < 1.65) {
            Image(uiImage: image).resizable().scaledToFill().frame(width: size.width, height: size.height).background(.white)
        } else {
            Image(uiImage: image).resizable().scaledToFit().frame(width: size.width, height: size.height).background(.white)
        }
    }
    private func paper(_ glimpse: FileGlimpse, _ k: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 4 * k) {
            if let title = glimpse.title { Text(title).font(.system(size: 10.5 * k, weight: .bold, design: .serif)).foregroundStyle(FilePaper.ink).lineLimit(3) }
            Text(glimpse.lines.joined(separator: "\n")).font(.system(size: 7.4 * k, design: .serif)).lineSpacing(2.2 * k).foregroundStyle(FilePaper.words)
        }
        .padding(.horizontal, 15 * k).padding(.vertical, 12 * k).modifier(FilePaper())
    }
    private func note(_ glimpse: FileGlimpse, _ k: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 6 * k) {
            if let title = glimpse.title { Text(title).font(.system(size: 11.5 * k, weight: .semibold)).foregroundStyle(FilePaper.ink).lineLimit(2) }
            ForEach(Array(glimpse.lines.enumerated()), id: \.offset) { Text($0.element).font(.system(size: 8.6 * k)).lineSpacing(1.6 * k).foregroundStyle(FilePaper.words).lineLimit(2) }
        }
        .padding(.horizontal, 16 * k).padding(.vertical, 14 * k).modifier(FilePaper())
    }
    private func table(_ rows: [[String]], _ k: CGFloat) -> some View {
        let columns = rows.map(\.count).max() ?? 1
        return VStack(spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { row in
                HStack(spacing: 6 * k) {
                    ForEach(0..<columns, id: \.self) { column in
                        Text(row.element.indices.contains(column) ? row.element[column] : "").lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .font(.system(size: 8.6 * k, weight: row.offset == 0 ? .medium : .regular)).monospacedDigit()
                .foregroundStyle(row.offset == 0 ? FilePaper.quiet : FilePaper.ink)
                .padding(.horizontal, 9 * k).frame(height: (row.offset == 0 ? 20 : 18.6) * k)
                .background(row.offset == 0 ? FilePaper.head : .clear)
                .overlay(alignment: .bottom) { if row.offset > 0 { FilePaper.line.frame(height: 0.5) } }
            }
        }
        .modifier(FilePaper())
    }
    private func notebook(_ glimpse: FileGlimpse, _ image: UIImage, _ k: CGFloat, _ size: CGSize) -> some View {
        VStack(spacing: 4 * k) {
            CodeCard(lines: Array(glimpse.lines.prefix(4)), name: "cahier.py", k: k, light: true, margin: 7)
                .frame(maxWidth: .infinity, alignment: .topLeading).frame(height: size.height * 0.42, alignment: .topLeading).clipped()
                .background(FilePaper.head, in: RoundedRectangle(cornerRadius: 4 * k)).clipShape(RoundedRectangle(cornerRadius: 4 * k))
            Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .padding(.horizontal, 9 * k).padding(.vertical, 8 * k).modifier(FilePaper())
    }
}

/// White paper, a little softer at night. What is on it stays ink.
private struct FilePaper: ViewModifier {
    @Environment(\.colorScheme) private var scheme
    static let ink = Color(white: 0.11), words = Color(white: 0.24), quiet = Color(red: 0.37, green: 0.37, blue: 0.35)
    static let head = Color(red: 0.918, green: 0.914, blue: 0.882), line = Color(red: 0.9, green: 0.89, blue: 0.85)
    func body(content: Content) -> some View {
        content.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(scheme == .dark ? Color(red: 0.957, green: 0.953, blue: 0.937) : .white)
    }
}

/// A few lines of code, never wrapped.
private struct CodeCard: View {
    let lines: [String]
    let name: String
    let k: CGFloat
    /// On paper, whatever the theme.
    var light = false
    var margin: CGFloat = 12
    var body: some View {
        Text(tinted).font(.system(size: 7.6 * k, design: .monospaced)).lineSpacing(3.2 * k)
            .foregroundStyle(AtelierTheme.text2)
            .fixedSize().padding(.horizontal, (margin + 1) * k).padding(.vertical, margin * k)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .environment(\.colorScheme, light ? .light : scheme)
    }
    @Environment(\.colorScheme) private var scheme
    /// The colours of the editor, in fewer tones: a card is not read word by word.
    private var tinted: AttributedString {
        let text = lines.joined(separator: "\n")
        var result = AttributedString(text)
        for (range, color) in SourceSyntax.colors(in: text, range: NSRange(location: 0, length: (text as NSString).length), name: name) {
            guard color != SourceSyntax.number, color != SourceSyntax.bracket, let place = Range(range, in: text),
                  let start = AttributedString.Index(place.lowerBound, within: result), let end = AttributedString.Index(place.upperBound, within: result) else { continue }
            result[start..<end].foregroundColor = color == SourceSyntax.string ? AtelierTheme.green : color == SourceSyntax.comment ? AtelierTheme.tertiaryText : AtelierTheme.blue
        }
        return result
    }
}
