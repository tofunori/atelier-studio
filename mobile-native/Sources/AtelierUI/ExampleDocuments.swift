import PDFKit
import UIKit

/// The documents of the example workspace. Every word, number and author in
/// them is made up.
extension ExampleWorkspace {
    /// What the search in the articles finds, without a Mac to ask.
    static var articleHits: SearchModel.Library? {
        decode(SearchModel.Library.self, [
            "text": [
                ["key": "ARTICLE1", "count": 14, "parts": [["Dust layers exposed late in the season lower the ", false], ["albedo", true], [" of bare ice", false]], "quote": "Dust layers exposed late in the season"],
                ["key": "ARTICLE3", "count": 6, "parts": [["The change in ", false], ["albedo", true], [" follows the deposition of the previous weeks", false]], "quote": "follows the deposition"]
            ], "textTotal": 2,
            "annotations": [["key": "ARTICLE1", "count": 1, "hits": [["parts": [["À comparer avec notre ", false], ["albédo", true], [" de juillet", false]], "page": 2, "color": "blue"]]]], "annotationsTotal": 1
        ])
    }

    static func fillLibrary(_ library: LibraryModel, now: Date) {
        func read(_ page: Int, _ pages: Int, _ days: Double) -> [String: Any] {
            ["page": page, "pages": pages, "when": now.timeIntervalSince1970 - days * 86_400]
        }
        library.articles = decode([LibraryArticle].self, [
            ["key": "ARTICLE1", "title": "Glacier albedo and wildfire smoke in western Canada", "creators": "Exemple, Solberg, Roy", "year": "2021", "publication": "Revue d’exemple", "hasPdf": true, "pdfKey": "PDF00001", "pdfFile": "albedo.pdf",
             "doi": "10.0000/exemple.2021.1", "collections": [12, 3, 41], "annots": 3, "at": read(2, 4, 0.2), "fav": true, "tags": ["albedo", "black carbon", "wildfire"],
             "abstract": "We follow the summer albedo of an invented set of glaciers over nine years. Dust and soot lower it most where bare ice is exposed early, and little where snow lasts."],
            ["key": "ARTICLE2", "title": "A daily snow cover product from MODIS", "creators": "Nakamura", "year": "2019", "publication": "Annales d’exemple", "hasPdf": true, "pdfKey": "PDF00002", "pdfFile": "modis.pdf",
             "collections": [21, 42], "annots": 2, "at": read(5, 12, 2), "tags": ["albedo", "MODIS"]],
            ["key": "ARTICLE3", "title": "Black carbon deposition on mountain snow", "creators": "Haddad, Roy", "year": "2023", "publication": "Revue d’exemple", "hasPdf": true, "pdfKey": "PDF00003", "pdfFile": "suie.pdf", "collections": [12, 41], "annots": 1, "fav": true, "tags": ["black carbon", "snow grain"]],
            ["key": "ARTICLE4", "title": "Grain growth and the reflectance of old snow", "creators": "Lindqvist, Moreau", "year": "2016", "publication": "Cahiers d’exemple", "hasPdf": true, "pdfKey": "PDF00004", "pdfFile": "grains.pdf", "collections": [2, 12, 41], "read": true, "tags": ["snow grain", "albedo"]],
            ["key": "ARTICLE5", "title": "Partial pooling for short climate series", "creators": "Okafor", "year": "2020", "publication": "Annales d’exemple", "hasPdf": false, "collections": [3, 42], "sought": true, "tags": ["Bayesian"]],
            ["key": "ARTICLE6", "title": "Seasonal runoff from small mountain basins", "creators": "Moreau, Haddad, Nakamura", "year": "2018", "publication": "Revue d’exemple", "hasPdf": true, "pdfKey": "PDF00006", "pdfFile": "debit.pdf", "collections": [22]]
        ] + moreArticles(read)) ?? []
        for (index, key) in library.articles.map(\.key).enumerated() {
            library.articles[index].library = key.hasPrefix("GROUP") ? 2 : 1
            library.articles[index].dateAdded = String(format: "2026-%02d-01 09:00:00", max(1, 12 - index))
        }
        library.libraries = [LibraryRoot(id: 1, name: "Ma bibliothèque", group: false), LibraryRoot(id: 2, name: "Laboratoire d’exemple", group: true)]
        library.collections = decode([LibraryCollection].self, [
            ["id": 1, "key": "COLL0001", "library": 1, "name": "Feux et suie"], ["id": 11, "key": "COLL0011", "library": 1, "parent": 1, "name": "Panaches et transport"],
            ["id": 12, "key": "COLL0012", "library": 1, "parent": 1, "name": "Poussière et carbone noir"], ["id": 2, "key": "COLL0002", "library": 1, "name": "Neige"],
            ["id": 21, "key": "COLL0021", "library": 1, "parent": 2, "name": "MODIS"], ["id": 22, "key": "COLL0022", "library": 1, "parent": 2, "name": "Mesures de terrain"],
            ["id": 3, "key": "COLL0003", "library": 1, "name": "Méthodes"], ["id": 4, "key": "COLL0004", "library": 1, "name": "Plan de lecture", "followed": true],
            ["id": 42, "key": "COLL0042", "library": 1, "parent": 4, "name": "2. Les méthodes"], ["id": 41, "key": "COLL0041", "library": 1, "parent": 4, "name": "1. Les bases"],
            ["id": 5, "key": "COLL0005", "library": 2, "name": "Séminaire d’hiver"]
        ]) ?? []
        library.marked = decode([MarkedArticle].self, [
            ["key": "ARTICLE1", "annotations": [
                ["id": "m1", "page": 1, "text": "Dust layers exposed late in the season lower the albedo of bare ice.", "color": "yellow"],
                ["id": "m2", "page": 2, "text": "The decline is strongest where snow leaves first.", "note": "À comparer avec notre albédo de juillet", "color": "blue"],
                ["id": "m3", "page": 3, "text": "Two summers carry most of the trend.", "color": "red"]]],
            ["key": "ARTICLE2", "annotations": [
                ["id": "m4", "page": 4, "text": "Clouds hide a third of the days in June.", "color": "yellow"],
                ["id": "m5", "page": 6, "text": "A composite over eight days is not a mean.", "note": "Le dire dans les méthodes", "color": "green"]]],
            ["key": "ARTICLE3", "annotations": [["id": "m6", "page": 2, "text": "Rain can wash the surface within a day.", "color": "yellow"]]]
        ]) ?? []
        library.markedTotal = 6
    }

    /// What fills the collections, so that a list has something to sort.
    private static func moreArticles(_ read: (Int, Int, Double) -> [String: Any]) -> [[String: Any]] {
        func made(_ key: String, _ title: String, _ who: String, _ year: Int, _ journal: String, in collections: [Int], _ more: [String: Any] = [:]) -> [String: Any] {
            let base: [String: Any] = ["key": key, "title": title, "creators": who, "year": "\(year)", "publication": journal, "hasPdf": true, "collections": collections]
            return base.merging(more) { _, new in new }
        }
        return [
            made("ARTICLE7", "Airborne dust and the darkening of mountain ice", "Bélanger, Okafor, Tran", 2019, "Journal d’exemple", in: [12, 1], ["fav": true, "annots": 8, "at": read(9, 30, 4), "tags": ["dust", "albedo"]]),
            made("ARTICLE8", "A two-layer model of snow with dark particles", "Tran, Lindqvist, Roy", 2022, "Annales d’exemple", in: [12, 3], ["read": true, "annots": 3, "tags": ["black carbon", "snow grain"]]),
            made("ARTICLE9", "Neige, poussière et fonte : trois étés de mesures sur un glacier alpin", "Gagné, Moreau", 1978, "Cahiers d’exemple", in: [12, 22], ["hasPdf": false, "tags": ["dust", "mass balance"]]),
            made("ARTICLE10", "Impurities at the surface of a temperate glacier through one season", "Okafor, Bélanger", 2017, "Journal d’exemple", in: [12], ["annots": 1, "tags": ["dust"]]),
            made("ARTICLE11", "Smoke, soot and summer melt: a decade seen from space", "Roy, Tran, Gagné", 2024, "Revue d’exemple", in: [11, 21], ["fav": true, "read": true, "annots": 4, "tags": ["wildfire", "MODIS", "albedo"]]),
            made("ARTICLE12", "Transport of a large smoke plume over the ranges", "Nakamura, Haddad", 2020, "Annales d’exemple", in: [11], ["tags": ["wildfire"]]),
            made("GROUP001", "On the measurement of old snow", "Lindqvist", 2015, "Cahiers d’exemple", in: [5], ["tags": ["snow grain"]]),
            made("GROUP002", "Winter balance from repeated surveys", "Tran, Moreau", 2021, "Journal d’exemple", in: [5], ["tags": ["mass balance"]])
        ]
    }

    // MARK: Opening one

    /// Whether the scene was one of a document.
    static func showDocument(_ scene: String, in workspace: WorkspaceModel) -> Bool {
        workspace.readingNotes = DocumentReadingNotes(directory: nil)
        workspace.pdfAnnotations = PDFAnnotations(directory: nil)
        let family = scene.split(separator: "-").first.map(String.init) ?? scene
        switch family {
        case "word": open("chapitre1.docx", in: workspace)
        case "tex": openLatex(scene, in: workspace)
        case "table": open("pentes.csv", in: workspace)
        case "notebook": open("ecart_2018.ipynb", in: workspace)
        case "markdown": open("notes.md", in: workspace)
        case "code":
            open("trace_albedo.py", in: workspace)
            workspace.receiveDocumentVersion(workspace.source.replacingOccurrences(of: "tendance = ajuste(serie)", with: "serie = serie[~serie.annee.isin(args.sans)]\ntendance = ajuste(serie)"), for: workspace.documentID, expectedSource: workspace.source)
        case "pdf": openArticle(scene, in: workspace)
        default: return false
        }
        return true
    }
    private static func open(_ name: String, in workspace: WorkspaceModel) {
        guard let item = workspace.gallery.remoteItems.first(where: { $0.name == name }), let data = item.data else { return assertionFailure("Pas d’exemple : \(name)") }
        workspace.select(.files)
        do { try workspace.openArtifact(item, data: data) } catch { assertionFailure("Exemple illisible : \(error)") }
    }

    // MARK: LaTeX

    private static func openLatex(_ scene: String, in workspace: WorkspaceModel) {
        open("article.tex", in: workspace)
        let id = workspace.documentID, before = workspace.source
        let after = before
            .replacingOccurrences(of: "Il est important de noter que l’année 2018 constitue une exception.", with: "L’année 2018 fait exception.")
            .replacingOccurrences(of: "dans toutes les régions", with: "dans les trois régions")
            .replacingOccurrences(of: "\n\\section{Discussion}", with: "\nSans l’été 2021, la pente faiblit sans s’annuler.\n\n\\section{Discussion}")
        switch scene {
        case "tex-review": workspace.receiveDocumentVersion(after, for: id, expectedSource: before)
        case "tex-versions":
            workspace.source = before.replacingOccurrences(of: "dans toutes les régions", with: "partout")
            workspace.receiveDocumentVersion(after, for: id, expectedSource: before)
        case "tex-pdf", "tex-fault":
            let faults: [[String: Any]] = [["text": "La commande \\cite n’existe pas.", "hint": "Il manque peut-être le module biblatex.", "line": 9, "word": "\\cite",
                                            "file": ["fileId": "f-article.tex", "name": "article.tex", "path": "manuscrit/article.tex"]]]
            guard let state = decode(LatexModel.State.self, [
                "root": ["fileId": "f-article.tex", "name": "article.tex", "path": "manuscrit/article.tex"],
                "pdf": ["fileId": "f-article.pdf", "name": "article.pdf", "path": "manuscrit/article.pdf", "modifiedAt": Date.now.timeIntervalSince1970 - 540],
                "compiledAt": Date.now.timeIntervalSince1970 - 540,
                "problems": scene == "tex-pdf" ? [[String: Any]]() : faults
            ]) else { return }
            workspace.latex.apply(state, for: id)
            workspace.latex.show(PDFDocument(data: article()), made: state.pdf)
            if scene == "tex-pdf" { workspace.documentMode = .pdf }
        case "tex-notes", "tex-note":
            let notes: [(String, String, AnnotationInk)] = [("L’effet du dépôt n’est pas séparé de celui de la température.", "Répondre à ce point dès l’introduction.", .amber), ("fait exception", "", .blue), ("la neige tardive de juin", "Trouver une source pour cette date.", .green)]
            for (words, note, ink) in notes {
                let range = (before as NSString).range(of: words)
                guard range.location != NSNotFound else { continue }
                _ = try? workspace.readingNotes.upsert(documentKey: workspace.readingNoteKey, fileName: "article.tex", location: workspace.sourceLines(range.location, NSMaxRange(range)),
                                                       selectedText: words, sourceText: words, sourceRange: range, source: before, note: note, ink: ink)
            }
        default: break
        }
    }
    static let latex = #"""
    \documentclass[11pt]{article}
    \usepackage{amsmath,graphicx}
    \addbibresource{references.bib}
    \title{Albédo et fumée des feux : un exemple}
    \author{Auteur Exemple}
    \begin{document}
    \maketitle
    \section{Introduction}\label{sec:intro}
    L’albédo d’un glacier règle l’énergie qu’il absorbe en été. La suie des feux l’assombrit quand elle se dépose sur \emph{la glace nue}~\cite{exemple2021}.

    \section{Méthodes}\label{sec:methodes}
    L’anomalie d’albédo de la région $r$ et de l’année $t$ suit une loi normale :
    \begin{equation}\label{eq:modele}
      \alpha_{rt} \sim \mathcal{N}(\mu_r + \beta_r D_{rt}, \sigma)
    \end{equation}
    où $D$ est le dépôt de juin à août. L’équation~\eqref{eq:modele} rapproche les régions peu observées de la moyenne.

    \section{Résultats}
    La pente reste négative dans toutes les régions, avec ou sans 2021. La figure~\ref{fig:pentes} donne les pentes par région.

    \begin{figure}
      \includegraphics[width=\linewidth]{../figures/fig3_pentes.png}
      \caption{Pente de l’albédo par région, données d’exemple.}\label{fig:pentes}
    \end{figure}

    Il est important de noter que l’année 2018 constitue une exception. L’écart y reste faible malgré un dépôt élevé, car la neige tardive de juin a recouvert les surfaces déjà assombries. Cette année fait exception dans nos trois régions.

    \section{Discussion}
    L’effet du dépôt n’est pas séparé de celui de la température. Nous le traitons comme une incertitude du modèle.
    \end{document}

    """#
    static let bibliography = """
    @article{exemple2021,
      title = {Glacier albedo and wildfire smoke in western {Canada}},
      author = {Exemple, A. and Solberg, B. and Roy, C.},
      year = {2021}, journal = {Revue d’exemple}, doi = {10.0000/exemple.2021.1}
    }

    """

    // MARK: Tables, notebooks, notes and scripts

    static let markdown = """
    # Plan de la semaine

    Ce qui reste avant de rendre le chapitre.

    - [x] Refaire la figure des pentes
    - [ ] Relire les méthodes
    - [ ] Écrire à la bibliothèque

    ## Questions

    > La pente tient-elle sans 2021 ?

    Oui : elle passe de **−0,0036** à **−0,0031** par an.

    | Région | Pente | Glaciers |
    | --- | ---: | ---: |
    | Rocheuses | −0,0035 | 187 |
    | Côte | −0,0026 | 214 |

    """
    static let script = """
    import argparse

    import pandas as pd

    ap = argparse.ArgumentParser()
    ap.add_argument("--sortie", default="fig3_pentes.png")
    ap.add_argument("--sans", type=int, nargs="*", default=[])
    args = ap.parse_args()

    # Une ligne par région et par année.
    serie = pd.read_csv("resultats/pentes.csv")
    tendance = ajuste(serie)
    trace(tendance, args.sortie)

    """
    static let table: String = {
        let names = ["Aigle", "Boréal", "Castor", "Dent creuse", "Épinette", "Faucon", "Grand Nord", "Harfang", "Isard", "Jonc", "Kayak", "Lynx", "Mélèze", "Nival", "Orignal", "Perdrix"]
        let rows = names.enumerated().map { place, name -> String in
            let step = Double(place), region = place % 3 == 0 ? "Côte" : "Rocheuses"
            let albedo: Double = 0.38 + 0.02 * (step * 1.7).truncatingRemainder(dividingBy: 7)
            let slope: Double = -0.0012 - 0.0004 * (step * 2.3).truncatingRemainder(dividingBy: 8)
            let area: Double = 2.4 + 3.1 * (step * 1.3).truncatingRemainder(dividingBy: 9)
            return "\(name),\(region)," + String(format: "%.2f,%.4f,%.1f", albedo, slope, area)
        }
        return (["glacier,région,albédo,pente,aire"] + rows).joined(separator: "\n") + "\n"
    }()
    static func notebook(picture: Data?) -> Data {
        let cells: [[String: Any]] = [
            ["cell_type": "markdown", "metadata": [String: Any](), "source": "## L’écart de 2018\n\nOn retire la tendance, puis on trace l’écart de chaque année, $\\Delta\\alpha$."],
            ["cell_type": "code", "metadata": [String: Any](), "execution_count": 12, "source": "ecart = serie - tendance(serie)\necart.plot()  # par année",
             "outputs": [["output_type": "display_data", "metadata": [String: Any](), "data": ["image/png": picture?.base64EncodedString() ?? ""]]]],
            ["cell_type": "code", "metadata": [String: Any](), "execution_count": 13, "source": "ecart.loc[2018]",
             "outputs": [["output_type": "execute_result", "metadata": [String: Any](), "execution_count": 13, "data": ["text/plain": "-0.052"]]]],
            ["cell_type": "markdown", "metadata": [String: Any](), "source": "L’écart de 2018 est le plus faible de la série."]
        ]
        return (try? JSONSerialization.data(withJSONObject: ["nbformat": 4, "nbformat_minor": 5, "metadata": ["language_info": ["name": "python"]], "cells": cells])) ?? Data()
    }

    // MARK: Word

    /// What the Mac would tell of a Word document under revision.
    static func word(now: Date) -> Data {
        let clock = DateFormatter()
        clock.locale = Locale(identifier: "en_US_POSIX"); clock.dateFormat = "yyyy-MM-dd'T'HH:mm:ss'Z'"
        func ago(_ hours: Double) -> String { clock.string(from: now.addingTimeInterval(-hours * 3600)) }
        func paragraph(_ id: String, _ segments: [[String: Any]], _ more: [String: Any] = [:]) -> [String: Any] {
            more.merging(["id": id, "segments": segments]) { first, _ in first }
        }
        func cell(_ row: Int, _ column: Int, _ text: String) -> [String: Any] {
            paragraph("c\(row)\(column)", [["text": text]], ["cell": [0, row, column]])
        }
        let paragraphs: [[String: Any]] = [
            paragraph("p1", [["text": "Albédo et fumée des feux"]], ["heading": 0]),
            paragraph("p2", [["text": "Introduction"]], ["heading": 1]),
            paragraph("p3", [["text": "L’albédo d’un glacier règle l’énergie qu’il absorbe en été. La suie des feux l’assombrit quand elle se dépose sur "], ["text": "la glace nue", "i": true], ["text": "."]]),
            paragraph("p4", [["text": "Résultats"]], ["heading": 1]),
            paragraph("p5", [["text": "La pente reste négative dans "], ["text": "toutes les régions", "rev": "del", "change": 1], ["text": "les trois régions", "rev": "ins", "change": 2, "comments": [1]], ["text": ", avec ou sans l’été 2021."]]),
            cell(0, 0, "Région"), cell(0, 1, "Pente"), cell(0, 2, "Glaciers"),
            cell(1, 0, "Rocheuses"), cell(1, 1, "−0,0035"), cell(1, 2, "187"),
            cell(2, 0, "Côte"), cell(2, 1, "−0,0026"), cell(2, 2, "214"),
            paragraph("p6", [["text": "Il est important de noter que l’année 2018 constitue une exception.", "rev": "del", "change": 3], ["text": "L’année 2018 fait exception.", "rev": "ins", "change": 4], ["text": " L’écart y reste faible malgré "], ["text": "un dépôt élevé", "comments": [3]], ["text": ", car la neige tardive de juin a recouvert les surfaces déjà assombries."]]),
            paragraph("p7", [["text": "Discussion"]], ["heading": 1]),
            paragraph("p8", [["text": "Le dépôt n’explique qu’une partie du recul. "], ["text": "Les étés chauds comptent aussi, et les deux arrivent souvent ensemble.", "rev": "ins", "change": 5]]),
            paragraph("p9", [["text": "Cette relation ne permet "], ["text": "absolument ", "rev": "del", "change": 6], ["text": "pas de séparer cet effet de celui de la température. Nous le traitons donc comme une incertitude du modèle."]])
        ]
        let row = ["cells": [[String: Any](), [String: Any](), [String: Any]()]] as [String: Any]
        func change(_ id: Int, _ kind: String, _ place: String, _ text: String, group: Int? = nil, hours: Double) -> [String: Any] {
            var made: [String: Any] = ["id": id, "kind": kind, "author": "Auteur Exemple", "agent": "Claude", "date": ago(hours), "paragraph": place, "text": text]
            if let group { made["group"] = group }
            return made
        }
        let head = row.merging(["header": true]) { first, _ in first }
        let changes: [[String: Any]] = [
            change(1, "del", "p5", "toutes les régions", group: 1, hours: 0.2), change(2, "ins", "p5", "les trois régions", group: 1, hours: 0.2),
            change(3, "del", "p6", "Il est important de noter que l’année 2018 constitue une exception.", group: 3, hours: 0.2), change(4, "ins", "p6", "L’année 2018 fait exception.", group: 3, hours: 0.2),
            change(5, "ins", "p8", "Les étés chauds comptent aussi, et les deux arrivent souvent ensemble.", hours: 0.15), change(6, "del", "p9", "absolument ", hours: 0.15)
        ]
        let comments: [[String: Any]] = [
            ["id": 1, "author": "Relecteur", "date": ago(27), "text": "Lesquelles ? Nomme-les à la première mention.", "done": false, "paragraph": "p5", "quote": "les trois régions"],
            ["id": 2, "author": "Auteur Exemple", "date": ago(3), "text": "D’accord, je les nomme dans l’introduction.", "parent": 1, "done": false, "paragraph": "p5", "quote": "les trois régions"],
            ["id": 3, "author": "Relecteur", "date": ago(26), "text": "Donne le chiffre ici.", "done": false, "paragraph": "p6", "quote": "un dépôt élevé"]
        ]
        let document: [String: Any] = [
            "revision": "r1", "me": "Auteur Exemple", "canUndo": true, "paragraphs": paragraphs,
            "tables": [["rows": [head, row, row]]], "notes": [[String: Any]](), "changes": changes, "comments": comments
        ]
        return (try? JSONSerialization.data(withJSONObject: document)) ?? Data()
    }

    // MARK: An article

    private static func openArticle(_ scene: String, in workspace: WorkspaceModel) {
        guard let article = workspace.library.articles.first else { return }
        let data = Self.article()
        workspace.select(.articles)
        do { try workspace.openArtifact(GalleryArtifact(id: LibraryModel.documentID(article.key), name: "albedo.pdf", data: data), data: data) }
        catch { return assertionFailure("Article illisible : \(error)") }
        workspace.currentArticle = article; workspace.documentOrigin = .articles
        mark("Dust layers exposed late in the season lower the albedo of bare ice.", ink: .amber, in: workspace)
        mark("The decline is strongest where snow leaves first.", ink: .blue, note: "À comparer avec notre albédo de juillet", in: workspace)
        mark("Two summers carry most of the trend.", ink: .red, note: "Même constat que nous", in: workspace)
        workspace.pdfPassage = nil
    }
    private static func mark(_ words: String, ink: AnnotationInk, note: String = "", in workspace: WorkspaceModel) {
        guard let document = workspace.pdfDocument, let pattern = PDFFinder.pattern(words) else { return }
        for index in 0..<document.pageCount {
            guard let page = document.page(at: index), let text = page.string,
                  let found = text.range(of: pattern, options: [.regularExpression, .caseInsensitive]),
                  let passage = workspace.passage(of: page.selection(for: NSRange(found, in: text))) else { continue }
            try? workspace.savePDFMark(passage: passage, style: .highlight, note: note, ink: ink)
            return
        }
    }
    /// Four pages of an invented article, with a figure and an outline.
    static func article() -> Data {
        let size = CGSize(width: 420, height: 595)
        func face(_ points: CGFloat, _ traits: UIFontDescriptor.SymbolicTraits = []) -> UIFont {
            let plain = UIFont(name: "TimesNewRomanPSMT", size: points) ?? .systemFont(ofSize: points)
            return plain.fontDescriptor.withSymbolicTraits(traits).map { UIFont(descriptor: $0, size: points) } ?? plain
        }
        let pages: [(heading: String, paragraphs: [String])] = [
            ("1  Introduction", ["Dust layers exposed late in the season lower the albedo of bare ice. The effect is small while snow covers the glacier and grows as soon as the ice is exposed. We ask how much of the change seen in an invented record follows the deposition of the previous weeks.",
                                 "Discharge peaked in the afternoon of the warmest days, two to three hours after the lowest albedo. This delay is short enough for daily data to keep the two signals together."]),
            ("2  Data and methods", ["Nine summers are used. Each value is the mean of the clear days of July and August. The albedo of snow and that of ice are kept apart, because a mixture of both would follow the snow line and not the surface.",
                                     "The decline is strongest where snow leaves first. We therefore fit one slope for each region and let the regions share what they have in common. A region with few glaciers is drawn toward the mean, and its interval stays wide."]),
            ("3  Results", ["Two summers carry most of the trend. Without them the slope keeps its sign and loses a third of its size. The figure shows the albedo of both surfaces for the nine summers."]),
            ("4  Discussion", ["The model does not separate the effect of deposition from that of temperature. Both are high in the same summers. We treat this as an uncertainty of the result and not as a correction.",
                               "Rain can wash the surface within a day, and fresh snow hides it for a week. A record of the days after such events would help more than a longer series."])
        ]
        let drawn = UIGraphicsPDFRenderer(bounds: CGRect(origin: .zero, size: size)).pdfData { context in
            for (index, page) in pages.enumerated() {
                context.beginPage()
                var top: CGFloat = 44
                func write(_ text: String, _ font: UIFont, gap: CGFloat, color: UIColor = .black) {
                    let style = NSMutableParagraphStyle(); style.lineSpacing = 2.5
                    let line = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color, .paragraphStyle: style])
                    let height = ceil(line.boundingRect(with: CGSize(width: size.width - 88, height: 500), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil).height)
                    line.draw(with: CGRect(x: 44, y: top, width: size.width - 88, height: height + 2), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
                    top += height + gap
                }
                if index == 0 {
                    write("Glacier albedo and wildfire smoke in western Canada", face(17, .traitBold), gap: 10)
                    write("A. Exemple, B. Solberg and C. Roy", face(10.5), gap: 18)
                    write("Abstract. We follow the summer albedo of an invented set of glaciers over nine years. Dust and soot lower it most where bare ice is exposed early, and little where snow lasts.", face(10, .traitItalic), gap: 18)
                }
                write(page.heading, face(12.5, .traitBold), gap: 7)
                for paragraph in page.paragraphs { write(paragraph, face(11), gap: 9) }
                if index == 2, let chart = figure(seed: 3).flatMap(UIImage.init(data:)) {
                    chart.draw(in: CGRect(x: 44, y: top + 6, width: 332, height: 221)); top += 238
                    write("Figure 1. Albedo of snow (top) and of ice (bottom), invented data.", face(9.5), gap: 9)
                }
                let number = NSAttributedString(string: "\(index + 1)", attributes: [.font: face(9.5), .foregroundColor: UIColor.darkGray])
                number.draw(at: CGPoint(x: size.width / 2 - 2, y: size.height - 34))
            }
        }
        guard let document = PDFDocument(data: drawn) else { return drawn }
        let root = PDFOutline()
        for (index, page) in pages.enumerated() {
            guard let sheet = document.page(at: index) else { continue }
            let entry = PDFOutline()
            entry.label = page.heading.replacingOccurrences(of: "  ", with: ". ")
            entry.destination = PDFDestination(page: sheet, at: CGPoint(x: 0, y: size.height))
            root.insertChild(entry, at: index)
        }
        document.outlineRoot = root
        return document.dataRepresentation() ?? drawn
    }
}
