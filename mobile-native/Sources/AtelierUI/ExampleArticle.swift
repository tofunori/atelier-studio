import UIKit
import PDFKit
import CoreText

/// Three pages of an invented article, set in two columns as a journal does it:
/// a paragraph goes on in the next column and on the next page, an equation
/// carries its number, a figure and a table stand in one column.
@MainActor
final class ExampleArticle {
    private enum Item {
        case section(String), text(String), rest(String), equation, figure(String), table(String)
    }
    private static let size = CGSize(width: 460, height: 594)
    private static let edge: CGFloat = 36, gutter: CGFloat = 16, head: CGFloat = 52, foot: CGFloat = 54
    private static let body: CGFloat = 9.4, leading: CGFloat = 11.6
    private static let column = (size.width - edge * 2 - gutter) / 2

    private static let items: [Item] = [
        .section("1  Introduction"),
        .text("Dust layers exposed late in the season lower the albedo of bare ice. The effect is small while snow covers the glacier and grows as soon as the ice is exposed. We ask how much of the change seen in an invented record follows the deposition of the previous weeks."),
        .text("Discharge peaked in the afternoon of the warmest days, two to three hours after the lowest albedo. This delay is short enough for daily data to keep the two signals together."),
        .text("Smoke reaches the glaciers of the region in most summers, but rarely for more than ten days in a row. The particles that settle on snow are buried by the next fall and come back to the surface when it melts. On ice they stay in small holes, where water gathers them, and the surface darkens from one week to the next."),
        .text("Earlier work described this process at a single station. A station says how the surface changes at one point, and nothing of the slope above it. Satellites see the whole glacier, with fewer days and coarser pixels. We bring both together here, for four stations and the pixels around them."),
        .text("The question matters because a dark surface melts faster under the same sky. Models that hold the albedo of ice constant miss this change, and they place it in the temperature instead. Our aim is to keep the two apart, and to say how far the record allows it."),
        .text("The article is set out as follows. Section 2 gives the data and the balance we use. Section 3 shows the change of the surface over the summer and what it means for melt. Section 4 returns to the limits of the record, and to the measurements that would remove them in the coming years."),
        .section("2  Data and methods"),
        .text("Nine summers are used. Each value is the mean of the clear days of July and August. The albedo of snow and that of ice are kept apart, because a mixture of both would follow the snow line and not the surface."),
        .text("We classify a pixel as bare ice when its near-infrared reflectance stays below 0.51 on three clear days. Pixels with a slope above 20 degrees were left out, because the correction for terrain grows uncertain there and shadows lower the retrieved values."),
        .text("The energy available for melt follows from the surface balance of each pixel:"),
        .equation,
        .rest("where α is the broadband albedo, S and L are the short-wave and long-wave fluxes, and H and E the turbulent fluxes. All of them are daily means in watts per square metre."),
        .text("The decline is strongest where snow leaves first. We therefore fit one slope for each region and let the regions share what they have in common. A region with few glaciers is drawn toward the mean, and its interval stays wide."),
        .text("Station records were screened by hand. We removed the days when the radiation shield was covered by rime, and those when the mast had tilted by more than five degrees. The gaps that remain are short and fall mostly in spring."),
        .text("Dust samples were filtered in the field and weighed after drying. Two blanks for each station bound the error of handling at 0.2 g per square metre, well below the difference between neighbouring stations."),
        .text("The ice mask was redrawn every three years to follow the retreat of the margins. Pixels that changed class between two masks were kept in the class of the earlier one."),
        .text("We smooth the daily series with a window of seven days before computing the day when the snow is gone, which removes most of the cloud that remains. The same window is used for the stations and for the satellite, so that both lose the same detail. Changing its length to five or to nine days moves that date by less than two days."),
        .section("3  Results"),
        .text("Two summers carry most of the trend. Without them the slope keeps its sign and loses a third of its size. Fig. 1 shows the albedo of both surfaces for the nine summers."),
        .text("Snow keeps an albedo close to 0.7 until the middle of June. Bare ice starts lower and goes on falling, by 0.13 in the darkest year. The lowest station loses its snow first, and it stays on ice for nearly eleven weeks."),
        .figure("Figure 1. Albedo of snow (top) and of ice (bottom) for the nine summers, invented data."),
        .text("Table 1 gives the summer means at the four stations. Melt rises steadily as the surface darkens, from 1.14 to 3.92 m of water equivalent. The dust measured at the end of August follows the same order."),
        .table("Table 1. Summer means at the four stations over the nine summers."),
        .text("We tested the balance with the turbulent fluxes set to zero. Melt then falls by 9 %, which shows how strongly the short-wave term dominates in these conditions."),
        .text("Refreezing retained about half of the water produced above the firn line. We therefore report runoff only for the pixels below it, where the surface is impermeable by early July."),
        .section("4  Discussion"),
        .text("The model does not separate the effect of deposition from that of temperature. Both are high in the same summers. We treat this as an uncertainty of the result and not as a correction."),
        .text("Rain can wash the surface within a day, and fresh snow hides it for a week. A record of the days after such events would help more than a longer series."),
        .text("The stations stand on the lower half of the glaciers. Nothing here says how the upper basins respond, and the few clear images of those slopes agree with a weaker change."),
        .text("A denser network would settle the question. Until then, the figures given here hold for the ablation zone and for the years of the record.")
    ]
    private static let cells = [["Site", "Elevation", "Albedo", "Dust", "Melt", "Snow-free"], ["", "m", "", "g", "m w.e.", "day"],
                                ["A", "412", "0.31", "4.8", "3.92", "158"], ["B", "655", "0.38", "3.1", "2.87", "171"],
                                ["C", "870", "0.44", "1.9", "2.05", "186"], ["D", "1120", "0.57", "0.6", "1.14", "209"]]

    static func data(figure: Data?) -> Data {
        let article = ExampleArticle(figure: figure.flatMap(UIImage.init(data:)))
        let drawn = UIGraphicsPDFRenderer(bounds: CGRect(origin: .zero, size: size)).pdfData { article.draw(in: $0) }
        guard let document = PDFDocument(data: drawn) else { return drawn }
        let root = PDFOutline()
        for (index, section) in article.sections.enumerated() {
            guard let sheet = document.page(at: section.page) else { continue }
            let entry = PDFOutline()
            entry.label = section.name.replacingOccurrences(of: "  ", with: ". ")
            entry.destination = PDFDestination(page: sheet, at: CGPoint(x: section.at.x, y: size.height - section.at.y))
            root.insertChild(entry, at: index)
        }
        document.outlineRoot = root
        // iOS 27 writes no outline for pages it only read. One page put in and
        // taken out again makes it write it (developer.apple.com/forums/thread/844399).
        if let spare = PDFDocument(data: drawn)?.page(at: 0) {
            document.insert(spare, at: document.pageCount)
            document.removePage(at: document.pageCount - 1)
        }
        return document.dataRepresentation() ?? drawn
    }

    private let picture: UIImage?
    private var sections: [(name: String, page: Int, at: CGPoint)] = []
    private var page = -1, side = 0
    /// Where one writes next, and where the columns of the page begin.
    private var top: CGFloat = 0, start: CGFloat = 0
    private init(figure: UIImage?) { picture = figure }

    private var left: CGFloat { Self.edge + CGFloat(side) * (Self.column + Self.gutter) }
    private static func face(_ points: CGFloat, _ name: String = "TimesNewRomanPSMT") -> UIFont { UIFont(name: name, size: points) ?? .systemFont(ofSize: points) }
    private static let bold = "TimesNewRomanPS-BoldMT", italic = "TimesNewRomanPS-ItalicMT"

    private func draw(in context: UIGraphicsPDFRendererContext) {
        turn(context)
        for line in Self.lines("Glacier albedo and wildfire smoke in western Canada", Self.face(17, Self.bold), width: Self.size.width - Self.edge * 2) {
            put(line, at: CGPoint(x: Self.edge, y: top + 14), context); top += 20
        }
        write("A. Exemple, B. Solberg and C. Roy", Self.face(9.6), at: CGPoint(x: Self.edge, y: top + 13), context); top += 26
        let abstract = "Abstract. We follow the summer albedo of an invented set of glaciers over nine years. Dust and soot lower it most where bare ice is exposed early, and little where snow lasts. The energy that this darkening adds explains a third of the melt at the lowest stations."
        for line in Self.lines(abstract, Self.face(9, Self.italic), width: Self.size.width - Self.edge * 2) {
            put(line, at: CGPoint(x: Self.edge, y: top + 8), context); top += 11.4
        }
        top += 16; start = top
        for item in Self.items { set(item, context) }
    }
    private func turn(_ context: UIGraphicsPDFRendererContext) {
        context.beginPage()
        page += 1; side = 0; top = Self.head; start = top
        if page > 0 { write("Exemple et al.: Glacier albedo and wildfire smoke", Self.face(8, Self.italic), at: CGPoint(x: Self.edge, y: 30), context) }
        write("\(page + 1)", Self.face(8), at: CGPoint(x: Self.size.width / 2 - 2, y: Self.size.height - 15), context)
    }
    /// The next column, or the next page, when what comes does not fit.
    private func need(_ height: CGFloat, _ context: UIGraphicsPDFRendererContext) {
        guard top + height > Self.size.height - Self.foot else { return }
        if side == 0 { side = 1; top = start } else { turn(context) }
    }
    private func set(_ item: Item, _ context: UIGraphicsPDFRendererContext) {
        switch item {
        case .section(let name):
            need(40, context)
            if top > start { top += 6 }
            sections.append((name, page, CGPoint(x: left, y: top - 2)))
            write(name, Self.face(11, Self.bold), at: CGPoint(x: left, y: top + 10), context); top += 19
        case .text(let words): paragraph(words, indent: 10, context)
        case .rest(let words): paragraph(words, indent: 0, context)
        case .equation: equation(context)
        case .figure(let words):
            let height = Self.column * 2 / 3, caption = Self.lines(words, Self.face(8), width: Self.column)
            need(height + CGFloat(caption.count) * 9.8 + 22, context); top += 6
            picture?.draw(in: CGRect(x: left, y: top, width: Self.column, height: height)); top += height + 4
            tell(caption, context)
        case .table(let words):
            let caption = Self.lines(words, Self.face(8), width: Self.column)
            need(80 + CGFloat(caption.count) * 9.8 + 22, context); top += 6
            table(context)
            tell(caption, context)
        }
    }
    private func paragraph(_ words: String, indent: CGFloat, _ context: UIGraphicsPDFRendererContext) {
        let lines = Self.lines(words, Self.face(Self.body), width: Self.column, indent: indent)
        for (index, line) in lines.enumerated() {
            need(Self.leading, context)
            let inset = index == 0 ? indent : 0
            // The last line keeps its own width.
            let set = index == lines.count - 1 ? line : CTLineCreateJustifiedLine(line, 1, Double(Self.column - inset)) ?? line
            put(set, at: CGPoint(x: left + inset, y: top + 9), context); top += Self.leading
        }
    }
    private func tell(_ caption: [CTLine], _ context: UIGraphicsPDFRendererContext) {
        for line in caption { put(line, at: CGPoint(x: left, y: top + 8), context); top += 9.8 }
        top += 10
    }
    private func equation(_ context: UIGraphicsPDFRendererContext) {
        need(34, context); top += 6
        var x = left + 10
        // Upright signs, slanted letters, and what hangs under them.
        let parts: [(String, String, CGFloat)] = [("Q", Self.italic, 0), ("M", Self.italic, 3), (" = (1 − ", "TimesNewRomanPSMT", 0), ("α", Self.italic, 0), (") ", "TimesNewRomanPSMT", 0),
            ("S", Self.italic, 0), ("in", Self.italic, 3), (" + ", "TimesNewRomanPSMT", 0), ("L", Self.italic, 0), ("in", Self.italic, 3), (" − ", "TimesNewRomanPSMT", 0),
            ("L", Self.italic, 0), ("out", Self.italic, 3), (" + ", "TimesNewRomanPSMT", 0), ("H", Self.italic, 0), (" + ", "TimesNewRomanPSMT", 0), ("E", Self.italic, 0)]
        for (words, name, drop) in parts {
            let line = CTLineCreateWithAttributedString(NSAttributedString(string: words, attributes: [.font: Self.face(drop > 0 ? 6.6 : 10, name)]))
            put(line, at: CGPoint(x: x, y: top + 12 + drop), context)
            x += CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
        }
        write("(1)", Self.face(Self.body), at: CGPoint(x: left + Self.column - 12, y: top + 12), context); top += 26
    }
    private func table(_ context: UIGraphicsPDFRendererContext) {
        let ends: [CGFloat] = [0, 56, 88, 115, 144, Self.column]
        func rule() { context.cgContext.setLineWidth(0.6); context.cgContext.strokeLineSegments(between: [CGPoint(x: left, y: top), CGPoint(x: left + Self.column, y: top)]) }
        context.cgContext.setStrokeColor(UIColor.black.cgColor)
        rule()
        for (row, words) in Self.cells.enumerated() {
            for (place, cell) in words.enumerated() where !cell.isEmpty {
                let line = CTLineCreateWithAttributedString(NSAttributedString(string: cell, attributes: [.font: Self.face(8, row == 0 ? Self.bold : "TimesNewRomanPSMT")]))
                let width = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
                put(line, at: CGPoint(x: place == 0 ? left : left + ends[place] - width, y: top + 9), context)
            }
            top += 11.5
            if row == 1 { top += 3; rule(); top += 1 }
        }
        top += 3; rule(); top += 6
    }

    private static func lines(_ words: String, _ font: UIFont, width: CGFloat, indent: CGFloat = 0) -> [CTLine] {
        let setter = CTTypesetterCreateWithAttributedString(NSAttributedString(string: words, attributes: [.font: font]))
        var lines: [CTLine] = [], at = 0
        let length = (words as NSString).length
        while at < length {
            let count = CTTypesetterSuggestLineBreak(setter, at, Double(width - (at == 0 ? indent : 0)))
            guard count > 0 else { break }
            // The space that ends a line is not part of its width.
            let space = (words as NSString).character(at: at + count - 1) == 0x20 && at + count < length ? 1 : 0
            lines.append(CTTypesetterCreateLine(setter, CFRange(location: at, length: count - space)))
            at += count
        }
        return lines
    }
    private func write(_ words: String, _ font: UIFont, at point: CGPoint, _ context: UIGraphicsPDFRendererContext) {
        put(CTLineCreateWithAttributedString(NSAttributedString(string: words, attributes: [.font: font])), at: point, context)
    }
    private func put(_ line: CTLine, at point: CGPoint, _ context: UIGraphicsPDFRendererContext) {
        let canvas = context.cgContext
        canvas.setFillColor(UIColor.black.cgColor)
        canvas.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        canvas.textPosition = point
        CTLineDraw(line, canvas)
    }
}
