import Foundation

/// The kind of a file, as the gallery names it. The identifiers are those of
/// the Mac's gallery: a view saved there shows the same files here.
struct FileFormat: Hashable, Identifiable, Sendable {
    enum Family: String, CaseIterable, Sendable {
        case images, documents, data, code, videos
        var title: String {
            switch self { case .images: "Images"; case .documents: "Documents"; case .data: "Données"; case .code: "Code"; case .videos: "Vidéos" }
        }
        var symbol: String {
            switch self {
            case .images: "photo"; case .documents: "doc.text"; case .data: "tablecells"
            case .code: "chevron.left.forwardslash.chevron.right"; case .videos: "film"
            }
        }
    }
    let id: String
    let name: String
    let family: Family

    /// In the order one looks for them.
    static let known: [FileFormat] = [
        .init(id: "png", name: "PNG", family: .images), .init(id: "svg", name: "SVG", family: .images),
        .init(id: "pdf", name: "PDF", family: .documents), .init(id: "docx", name: "Word", family: .documents), .init(id: "tex", name: "LaTeX", family: .documents),
        .init(id: "py", name: "Python", family: .code), .init(id: "ipynb", name: "Jupyter", family: .code),
        .init(id: "csv", name: "CSV", family: .data), .init(id: "html", name: "HTML", family: .documents), .init(id: "md", name: "Markdown", family: .documents),
        .init(id: "jpg", name: "JPG", family: .images), .init(id: "xlsx", name: "Excel", family: .data),
        .init(id: "jl", name: "Julia", family: .code), .init(id: "sh", name: "Shell", family: .code), .init(id: "mp4", name: "Vidéo", family: .videos),
        .init(id: "r", name: "R", family: .code), .init(id: "txt", name: "Texte", family: .documents)
    ]
    private static let table = Dictionary(uniqueKeysWithValues: known.map { ($0.id, $0) })
    private static let ranks = Dictionary(uniqueKeysWithValues: known.enumerated().map { ($0.element.id, $0.offset) })
    /// Two endings of one format.
    private static let same = ["jpeg": "jpg", "markdown": "md", "htm": "html", "xls": "xlsx", "m4v": "mp4", "mov": "mp4", "webm": "mp4", "bash": "sh"]

    static func of(_ ext: String) -> FileFormat {
        let ext = ext.lowercased(), id = same[ext] ?? ext
        if let known = table[id] { return known }
        let family: Family = switch id {
        case "heic", "heif", "webp", "gif", "tif", "tiff": .images
        case "tsv", "json", "yaml", "yml", "toml": .data
        case "bib", "rtf", "": .documents
        default: .code
        }
        return FileFormat(id: id, name: id.isEmpty ? "Sans extension" : id.uppercased(), family: family)
    }
    /// The formats one knows first, the others after them.
    var rank: Int { Self.ranks[id] ?? Self.known.count }
}

/// What one thinks of a figure, kept with the files on the Mac.
enum FileStatus: String, Codable, CaseIterable, Sendable {
    case draft, candidate, chosen = "final", rejected
    var title: String {
        switch self { case .draft: "Brouillon"; case .candidate: "Candidat"; case .chosen: "Final"; case .rejected: "Rejeté" }
    }
}

extension GalleryArtifact {
    var format: FileFormat { .of(ext) }
    /// Shown as a picture: a photograph, or a figure the Mac draws.
    var isPicture: Bool { isImage || ext == "svg" }
    /// These bytes are the picture the Mac makes of a drawing, not its source.
    func isDrawing(_ data: Data) -> Bool { ext == "svg" && data.starts(with: [0x89, 0x50, 0x4E, 0x47]) }
    /// A picture, or a PDF whose name says it is one.
    var isFigure: Bool {
        if isPicture { return true }
        guard ext == "pdf" else { return false }
        return (name as NSString).lastPathComponent
            .range(of: "^(fig(ure)?[._ -]?[0-9s]|figure[._ -])", options: [.regularExpression, .caseInsensitive]) != nil
    }
}
