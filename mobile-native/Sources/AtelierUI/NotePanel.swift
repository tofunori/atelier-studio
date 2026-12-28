import SwiftUI

// A note is written the same way everywhere: on a PDF, on a manuscript, on a
// notebook. Its passage above, its words, its colour, and one touch to keep it.

struct NotePanel: View {
    let quote: String
    @Binding var note: String
    @Binding var ink: AnnotationInk
    @Binding var style: PDFMark.Style
    var failure: String? = nil
    /// Prefix of the identifiers of the field and the buttons.
    var id = "note"
    /// A note that exists already can go away.
    var remove: (() -> Void)? = nil
    let cite: () -> Void
    let keep: () -> Void
    let close: () -> Void
    @State private var choosing = false
    @State private var dictating = false
    @FocusState private var writing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if dictating {
            DictationBox(voice: .shared) { words in
                dictating = false
                if let words, !words.isEmpty { note += (note.isEmpty || note.hasSuffix(" ") ? "" : " ") + words }
                writing = words != nil
            }
            .frame(maxWidth: 560)
        } else { written }
    }
    private var written: some View {
        DockPanel {
            HStack(alignment: .top, spacing: 4) {
                AnnotationExcerpt(text: quote, ink: ink)
                DockButton(label: "Fermer sans garder", symbol: "xmark", action: close).padding(.top, -12).padding(.trailing, -8)
                    .accessibilityIdentifier(id + ".close")
            }
            TextField("Ajouter une note", text: $note, axis: .vertical).lineLimit(1...6).focused($writing)
                .foregroundStyle(AtelierTheme.text).padding(.leading, 6).accessibilityIdentifier(id + ".text")
            if let failure { Text(failure).font(.footnote).foregroundStyle(AtelierTheme.red).padding(.leading, 6) }
            if choosing { choices }
            HStack(spacing: 0) {
                Button { withAnimation(reduceMotion ? nil : .smooth(duration: 0.15)) { choosing.toggle() } } label: {
                    Circle().fill(ink.color).frame(width: 22, height: 22).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityLabel("Couleur et style").accessibilityValue("\(ink.title), \(style.title.lowercased())")
                DockButton(label: "Dicter", symbol: "mic") { writing = false; dictating = true }
                if let remove { DockButton(label: "Supprimer la note", symbol: "trash", action: remove) }
                Spacer(minLength: 8)
                Button("Citer", action: cite).buttonStyle(.atelierSecondary).accessibilityLabel("Citer dans un chat").accessibilityIdentifier(id + ".cite")
                Button(action: keep) {
                    Image(systemName: "checkmark").font(.system(size: 17, weight: .medium)).foregroundStyle(AtelierTheme.text)
                        .frame(width: 40, height: 40).background(AtelierTheme.controlStrong, in: Circle()).frame(width: 48, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityLabel("Garder").accessibilityIdentifier(id + ".keep")
            }
            .padding(.horizontal, -4).padding(.bottom, -6)
        }
    }
    private var choices: some View {
        HStack(spacing: 0) {
            ForEach(AnnotationInk.allCases, id: \.self) { value in
                Button { ink = value } label: {
                    Circle().fill(value.color).frame(width: 22, height: 22)
                        .padding(4).background { if ink == value { Circle().fill(AtelierTheme.fill).padding(-3) } }
                        .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(value.title).accessibilityAddTraits(ink == value ? .isSelected : [])
            }
            Rectangle().fill(AtelierTheme.separator).frame(width: 1, height: 20).padding(.horizontal, 4)
            ForEach(PDFMark.Style.allCases, id: \.self) { value in
                Button { style = value } label: {
                    Image(systemName: value == .highlight ? "highlighter" : "underline").font(.system(size: 17)).foregroundStyle(AtelierTheme.text)
                        .frame(width: 34, height: 34).background { if style == value { Circle().fill(AtelierTheme.fill) } }
                        .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(value.title).accessibilityAddTraits(style == value ? .isSelected : [])
            }
        }
        .buttonStyle(.plain)
    }
}

/// The words a note stands on, with a stroke of its colour.
struct AnnotationExcerpt: View {
    let text: String
    let ink: AnnotationInk
    var lines: Int? = 2
    var body: some View {
        Text(text).font(.system(.subheadline, design: .serif)).foregroundStyle(AtelierTheme.text2)
            .lineLimit(lines).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 12)
            .overlay(alignment: .leading) { Capsule().fill(ink.color).frame(width: 3) }
    }
    /// A paragraph of LaTeX as one reads it, without its commands.
    static func prose(_ text: String) -> String {
        let prose = LatexReadingBlock.parse(text).map(\.display).joined(separator: " ")
            .replacingOccurrences(of: #"(?m)^#+\s*"#, with: "", options: .regularExpression)
        return (try? AttributedString(markdown: prose)).map { String($0.characters) } ?? text
    }
}

// MARK: The notes of a document

/// One line of the list, whatever holds the note.
struct NoteEntry: Identifiable {
    let id: String
    let quote: String
    let note: String
    let ink: AnnotationInk
    /// « p. 3 », « Méthodes ».
    let place: String
    /// Written on the Mac: it is changed there.
    var fromMac = false
    let open: () -> Void
    var edit: (() -> Void)? = nil
    var cite: (() -> Void)? = nil
    /// Takes the note away and gives back what puts it there again.
    var remove: (() throws -> (() throws -> Void))? = nil
    /// Writes it in Zotero, beside the article.
    var archive: (@MainActor () async throws -> Void)? = nil
}

/// A marked passage in a list: its colour at its left, what one wrote, its page.
struct MarkRow: View {
    let quote: String
    let note: String
    let ink: AnnotationInk
    let place: String
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if !quote.isEmpty { Text(quote).foregroundStyle(AtelierTheme.text).lineLimit(4) }
            if !note.isEmpty { Text(note).fontWeight(.medium).foregroundStyle(AtelierTheme.text) }
            Text(place).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
        }
        .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 14).padding(.vertical, 2)
        .overlay(alignment: .leading) { Capsule().fill(ink.color).frame(width: 3) }
        .contentShape(Rectangle())
    }
}

struct NotesSheet: View {
    let entries: [NoteEntry]
    var failure: String? = nil
    var retry: (() -> Void)? = nil
    let citeAll: () -> Void
    @State private var kind = Kind.all
    @State private var query = ""
    @State private var undo: (() throws -> Void)?
    @State private var problem: String?
    @State private var word: String?
    @Environment(\.dismiss) private var dismiss

    private enum Kind: Hashable { case all, written, mac }
    private var kinds: [(value: Kind, title: String)] {
        var kinds: [(value: Kind, title: String)] = [(.all, "Tout")]
        let written = entries.filter { !$0.note.isEmpty }.count, mac = entries.filter(\.fromMac).count
        if written > 0 && written < entries.count { kinds.append((.written, "Avec une note")) }
        if mac > 0 && mac < entries.count { kinds.append((.mac, "Du Mac")) }
        return kinds
    }
    private var shown: [NoteEntry] {
        let wanted = query.trimmingCharacters(in: .whitespaces)
        return entries.filter { entry in
            (kind == .all || (kind == .written ? !entry.note.isEmpty : entry.fromMac))
                && (wanted.isEmpty || "\(entry.quote) \(entry.note)".localizedStandardContains(wanted))
        }
    }
    var body: some View {
        VStack(spacing: 0) {
            SheetBar("Notes") {
                if !entries.isEmpty { RoundGlassButton("Tout citer dans un chat", symbol: "plus.bubble") { dismiss(); citeAll() }.accessibilityIdentifier("notes.citeAll") }
            }
            if entries.count > 8 { SheetSearchField(prompt: "Chercher dans les notes", text: $query).padding(.horizontal, AtelierTheme.margin).padding(.bottom, 8) }
            if kinds.count > 1 { ChipRow(items: kinds, selection: $kind) }
            if let failure { NoticeLine(text: failure, action: retry.map { ("Réessayer", $0) }) }
            if shown.isEmpty {
                EmptyNote(title: entries.isEmpty ? "Aucune note" : "Rien de tel", detail: entries.isEmpty ? "Choisis un passage, puis touche Annoter." : "Essaie un autre mot.") { EmptyView() }
                Spacer(minLength: 0)
            } else { list }
        }
        .background(AtelierTheme.background)
        .overlay(alignment: .bottom) {
            if let problem { DockNotice(text: problem) { self.problem = nil }.padding(12) }
            else if let word { DockNotice(text: word) { self.word = nil }.padding(12) }
            else if let undo {
                DockNotice(text: "Note supprimée", action: (title: "Annuler", run: {
                    do { try undo(); self.undo = nil } catch { problem = error.localizedDescription }
                })) { self.undo = nil }.padding(12)
            }
        }
        .presentationDetents([.medium, .large]).presentationCornerRadius(36).presentationBackground(AtelierTheme.background)
    }
    private var list: some View {
        List {
            ForEach(shown) { entry in
                Button { dismiss(); entry.open() } label: { row(entry) }
                    .buttonStyle(.plain)
                    .listRowInsets(EdgeInsets(top: 6, leading: AtelierTheme.margin, bottom: 6, trailing: AtelierTheme.margin))
                    .listRowSeparator(.hidden).listRowBackground(Color.clear)
                    .contextMenu { actions(entry) }
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        if entry.remove != nil { Button("Supprimer", systemImage: "trash", role: .destructive) { remove(entry) } }
                        if let cite = entry.cite { Button("Citer", systemImage: "plus.bubble") { dismiss(); cite() }.tint(AtelierTheme.controlStrong) }
                    }
            }
        }
        .listStyle(.plain).scrollContentBackground(.hidden)
    }
    private func row(_ entry: NoteEntry) -> some View {
        MarkRow(quote: entry.quote, note: entry.note, ink: entry.ink, place: entry.fromMac ? "\(entry.place), du Mac" : entry.place)
    }
    @ViewBuilder private func actions(_ entry: NoteEntry) -> some View {
        if let edit = entry.edit { Button("Modifier", systemImage: "pencil") { dismiss(); edit() } }
        if let cite = entry.cite { Button("Citer dans un chat", systemImage: "plus.bubble") { dismiss(); cite() } }
        if let archive = entry.archive { Button("Enregistrer dans Zotero", systemImage: "books.vertical") { keep(archive) } }
        if entry.remove != nil { Button("Supprimer", systemImage: "trash", role: .destructive) { remove(entry) } }
    }
    private func remove(_ entry: NoteEntry) {
        do { undo = try entry.remove?(); problem = nil; word = nil } catch { problem = error.localizedDescription }
    }
    private func keep(_ archive: @escaping @MainActor () async throws -> Void) {
        word = "Zotero peut demander ton accord sur le Mac."
        Task {
            do { try await archive(); word = "Enregistrée dans Zotero" }
            catch { word = nil; problem = error.localizedDescription }
        }
    }
}
