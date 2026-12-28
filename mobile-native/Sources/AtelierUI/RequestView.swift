import SwiftUI

/// A request of an assistant and the answers to it. The home screen and the chat
/// show the same one.
struct RequestView: View {
    let request: ChatRequest
    let assistant: String
    var busy = false
    var failure: String? = nil
    /// In the chat, a plan is read in place; at home, the start is enough.
    var compact = false
    let respond: ([String: any Sendable]) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(request.sentence(by: assistant))
                .font(.callout).foregroundStyle(request.isApproval ? AtelierTheme.text : AtelierTheme.secondaryText)
                .accessibilityAddTraits(.isHeader)
            if let origin = request.forTitle, !origin.isEmpty {
                Text("Pour « \(origin) »").font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
            }
            if request.isApproval {
                ApprovalBody(request: request, compact: compact)
                ApprovalButtons(request: request, respond: respond)
            } else {
                QuestionForm(request: request, respond: respond)
            }
            if let failure {
                Text(failure).font(.footnote).foregroundStyle(AtelierTheme.red).fixedSize(horizontal: false, vertical: true)
            }
        }
        .disabled(busy).opacity(busy ? 0.6 : 1)
        .animation(.easeOut(duration: 0.15), value: busy)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("request-" + request.requestId)
    }
}

/// Why, and exactly what.
private struct ApprovalBody: View {
    let request: ChatRequest
    let compact: Bool
    var body: some View {
        if let reason = request.reason?.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty {
            Text(reason).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText).fixedSize(horizontal: false, vertical: true)
        }
        if let plan = request.markdown, !plan.isEmpty {
            ScrollView { PlainMarkdown(plan) }
                .frame(maxHeight: compact ? 190 : 320).fixedSize(horizontal: false, vertical: true)
                .scrollBounceBehavior(.basedOnSize)
        } else if !request.preview.isEmpty {
            ForEach(request.preview) { file in
                VStack(alignment: .leading, spacing: 6) {
                    Text(AtelierText.homePaths(file.path)).font(.footnote).foregroundStyle(AtelierTheme.secondaryText)
                        .lineLimit(1).truncationMode(.head)
                    DiffBlock(before: file.oldText, after: file.newText, limit: compact ? 8 : 14)
                }
            }
        } else if let block = request.block {
            CommandBlock(text: block, limit: compact ? 5 : 10)
        }
    }
}

/// Two buttons of equal width. The small arrow keeps the rarer answers.
private struct ApprovalButtons: View {
    let request: ChatRequest
    let respond: ([String: any Sendable]) -> Void
    @State private var instead = false
    @State private var message = ""
    @FocusState private var writing: Bool
    var body: some View {
        if instead, let refuse = request.refuse {
            VStack(spacing: 10) {
                TextField("Dire quoi faire à la place", text: $message, axis: .vertical)
                    .lineLimit(1...4).focused($writing)
                    .padding(.horizontal, 14).padding(.vertical, 11)
                    .background(AtelierTheme.control, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                HStack(spacing: 8) {
                    Button("Annuler") { instead = false }.buttonStyle(.atelierSecondaryWide)
                    Button("Refuser et envoyer") { respond(refuse.response(saying: message)) }.buttonStyle(.atelierPrimaryWide)
                        .disabled(message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }.onAppear { writing = true }
        } else {
            HStack(spacing: 8) {
                if let refuse = request.refuse {
                    Button(request.isPlan ? "Continuer à planifier" : "Refuser") { respond(refuse.response) }.buttonStyle(.atelierSecondaryWide)
                }
                if let accept = request.accept {
                    HStack(spacing: 0) {
                        Button { respond(accept.response) } label: {
                            Text(request.isPlan ? "Approuver" : "Autoriser").font(.callout.weight(.medium))
                                .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                        }.accessibilityIdentifier("request.allow")
                        if !request.others.isEmpty || request.refuse?.takesMessage == true {
                            Rectangle().fill(AtelierTheme.background.opacity(0.5)).frame(width: 1, height: 20)
                            Menu {
                                ForEach(request.others.filter { $0.kind != .stop && $0.kind != .refuse }) { other in
                                    Button { respond(other.response) } label: {
                                        Text(other.words)
                                        if let detail = other.detail { Text(detail) }
                                    }
                                }
                                if request.refuse?.takesMessage == true {
                                    Button("Dire quoi faire à la place…", systemImage: "text.bubble") { instead = true }
                                }
                                ForEach(request.others.filter { $0.kind == .stop || $0.kind == .refuse }) { other in
                                    Button(other.words, role: .destructive) { respond(other.response) }
                                }
                            } label: {
                                Image(systemName: "chevron.down").font(.footnote.weight(.semibold))
                                    .frame(width: 44, height: 44).contentShape(Rectangle())
                            }.accessibilityLabel("Autres réponses")
                        }
                    }
                    .buttonStyle(.plain).foregroundStyle(AtelierTheme.text)
                    .background(AtelierTheme.controlStrong, in: Capsule())
                }
            }
        }
    }
}

/// One question at a time, with its choices and room for another answer.
private struct QuestionForm: View {
    let request: ChatRequest
    let respond: ([String: any Sendable]) -> Void
    @State private var step = 0
    @State private var picked: [String: Set<String>] = [:]
    @State private var written: [String: String] = [:]
    @FocusState private var writing: Bool

    private var fields: [ChatRequest.Field] { request.fields }
    private var field: ChatRequest.Field? { fields.indices.contains(step) ? fields[step] : fields.first }
    private func values(_ field: ChatRequest.Field) -> [String] {
        let options = field.options ?? []
        let chosen = options.filter { picked[field.id]?.contains($0.answer) == true }.map(\.answer)
        return chosen + [written[field.id] ?? ""].filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }
    var body: some View {
        if let field {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    if fields.count > 1 {
                        Text("\(step + 1) sur \(fields.count)").font(.footnote).foregroundStyle(AtelierTheme.secondaryText).monospacedDigit()
                    }
                    Text(field.question).font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let options = field.options, !options.isEmpty {
                    VStack(spacing: 4) {
                        ForEach(options) { option in choice(option, in: field) }
                    }
                }
                if field.options?.isEmpty != false || field.allowOther == true { other(field) }
                HStack(spacing: 8) {
                    if step > 0 {
                        Button("Précédent") { writing = false; step -= 1 }.buttonStyle(.atelierSecondaryWide)
                    } else {
                        Button("Passer") { respond(request.skipped) }.buttonStyle(.atelierSecondaryWide)
                    }
                    if step + 1 < fields.count {
                        Button("Suivant") { writing = false; step += 1 }.buttonStyle(.atelierPrimaryWide).disabled(values(field).isEmpty)
                    } else {
                        Button("Répondre") {
                            respond(request.answered(Dictionary(fields.map { ($0.id, values($0)) }, uniquingKeysWith: { $1 })))
                        }.buttonStyle(.atelierPrimaryWide).disabled(fields.allSatisfy { values($0).isEmpty })
                    }
                }
            }
        } else {
            if let detail = request.block { Text(detail).font(.subheadline).foregroundStyle(AtelierTheme.text2) }
            HStack(spacing: 8) {
                Button("Refuser") { respond(request.skipped) }.buttonStyle(.atelierSecondaryWide)
                Button("Accepter") { respond(request.answered([:])) }.buttonStyle(.atelierPrimaryWide)
            }
        }
    }
    private func choice(_ option: ChatRequest.Option, in field: ChatRequest.Field) -> some View {
        let selected = picked[field.id]?.contains(option.answer) == true
        return Button {
            if field.multiSelect == true {
                if selected { picked[field.id]?.remove(option.answer) } else { picked[field.id, default: []].insert(option.answer) }
            } else {
                picked[field.id] = selected ? [] : [option.answer]
                written[field.id] = nil
            }
        } label: {
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(option.words).font(.body).foregroundStyle(AtelierTheme.text)
                        if option.recommended { Text("Recommandé").font(.footnote).foregroundStyle(AtelierTheme.secondaryText) }
                    }
                    if let detail = option.description, !detail.isEmpty {
                        Text(detail).font(.subheadline).foregroundStyle(AtelierTheme.secondaryText)
                    }
                }.multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                if selected { Image(systemName: "checkmark").font(.body.weight(.medium)).foregroundStyle(AtelierTheme.text) }
            }
            .padding(.horizontal, 12).padding(.vertical, 9).frame(minHeight: 44)
            .background(selected ? AtelierTheme.controlStrong : AtelierTheme.control.opacity(0.55), in: RoundedRectangle(cornerRadius: AtelierTheme.cardRadius, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
    @ViewBuilder private func other(_ field: ChatRequest.Field) -> some View {
        let text = Binding(get: { written[field.id] ?? "" }, set: { value in
            written[field.id] = value
            if !value.isEmpty && field.multiSelect != true { picked[field.id] = [] }
        })
        Group {
            if field.secret == true { SecureField("Réponse", text: text) }
            else { TextField(field.options?.isEmpty == false ? "Autre réponse" : "Réponse", text: text, axis: .vertical).lineLimit(1...5) }
        }
        .focused($writing)
        .font(.body)
        .padding(.horizontal, 12).padding(.vertical, 11)
        .background(AtelierTheme.control, in: RoundedRectangle(cornerRadius: AtelierTheme.cardRadius, style: .continuous))
    }
}
