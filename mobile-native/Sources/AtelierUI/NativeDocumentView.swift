import SwiftUI
import PDFKit

struct NativeDocumentView: View {
    @Bindable var workspace: WorkspaceModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var showingDiff = false
    @State private var annotatingFigure = false
    @State private var showingReadingNotes = false
    @State private var pendingFigure: DocumentPassage?
    @State private var showingPDFAnnotations = false
    @State private var showingInlineReview = true
    @State private var selectedChange: Int?
    @State private var reviewNotice: String?
    @State private var reviewOffsets: [UUID: Double] = [:]

    private struct ReviewKey: Hashable {
        let id: UUID
        let previous: String
        let current: String
    }
    private var reviewKey: ReviewKey {
        let update = workspace.currentDocumentUpdate
        return ReviewKey(id: workspace.documentID,
                         previous: update?.previous ?? workspace.comparisonSources[workspace.documentID] ?? workspace.source,
                         current: update?.current ?? workspace.source)
    }
    private var inlineReviewVisible: Bool {
        showingInlineReview && workspace.canReviewDocument && !workspace.editingSource
            && workspace.documentMode != .pdf && workspace.documentReview != nil
    }
    private func decide(_ chunkID: Int?, accept: Bool) {
        let documentID = workspace.documentID
        Task {
            if await workspace.decideDocumentReview(chunkID: chunkID, accept: accept), workspace.documentID == documentID {
                reviewNotice = accept ? "Modification acceptée" : "Ancien passage rétabli"
            }
        }
    }
    private func undoReview() {
        let documentID = workspace.documentID
        Task {
            if await workspace.undoDocumentReview(), workspace.documentID == documentID { reviewNotice = nil }
        }
    }
    // Sortis de `.task` : Xcode 26.6 abandonnait la vérification de types de
    // l'expression écrite en ligne dans la chaîne de modificateurs.
    private var sharedAnnotationsActive: Bool {
        let onDocument: Bool = workspace.surface == WorkspaceModel.Surface.document
        let active: Bool = scenePhase == ScenePhase.active
        return onDocument && active
    }
    private var sharedAnnotationsTaskID: String {
        let key: String = workspace.sharedPDFAnnotationKey ?? ""
        return "\(workspace.documentID)|\(key)|\(sharedAnnotationsActive)|\(workspace.gallery.connectionRevision)"
    }
    private var viewingPDFMarks: Bool {
        workspace.pdfDocument != nil && (workspace.documentMode == .pdf || !workspace.sourceAvailable)
    }
    private var visibleAnnotationCount: Int {
        viewingPDFMarks ? workspace.documentPDFMarks.count + workspace.documentSharedPDFMarks.count : workspace.documentReadingNotes.count
    }
    private var annotationButton: some View {
        Button {
            if viewingPDFMarks { showingPDFAnnotations = true }
            else { showingReadingNotes.toggle() }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "text.bubble").font(.system(size: 15, weight: .regular))
                Text("\(visibleAnnotationCount)").font(.caption.monospacedDigit())
            }.frame(minWidth: 44, minHeight: 44)
        }.buttonStyle(.plain).foregroundStyle(.secondary)
            .accessibilityLabel("\(visibleAnnotationCount) annotation\(visibleAnnotationCount == 1 ? "" : "s"). Ouvrir les notes")
            .accessibilityIdentifier(viewingPDFMarks ? "pdfAnnotations" : "readingAnnotations")
            .popover(isPresented: $showingReadingNotes, arrowEdge: .top) {
                ReadingAnnotationsCard(workspace: workspace) { showingReadingNotes = false }
                    .frame(idealWidth: 340, maxWidth: 360)
                    .presentationCompactAdaptation(.popover)
            }
    }
    private var documentModes: some View {
        HStack(spacing: 8) {
            Picker("Vue du document", selection: $workspace.documentMode) {
                ForEach(workspace.availableDocumentModes, id: \.self) { mode in Text(mode.rawValue).tag(mode) }
            }.pickerStyle(.segmented)
            if visibleAnnotationCount > 0 { annotationButton }
            if workspace.currentDocumentUpdate?.conflict == true {
                Button { showingDiff = true } label: { Image(systemName: "exclamationmark.arrow.triangle.2.circlepath").frame(minWidth: 44, minHeight: 44) }
                    .foregroundStyle(.orange).accessibilityLabel("Comparer avec la version du Mac — brouillon conservé")
            } else if let review = workspace.documentReview {
                Button {
                    let wasEditing = workspace.editingSource
                    workspace.editingSource = false
                    if workspace.canReviewDocument {
                        if wasEditing { showingInlineReview = true } else { showingInlineReview.toggle() }
                        if workspace.documentMode == .pdf { workspace.documentMode = .source; showingInlineReview = true }
                    } else { workspace.editingSource = wasEditing; showingDiff = true }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: review.pendingChunks.isEmpty ? "checkmark" : "arrow.left.arrow.right")
                        if !review.pendingChunks.isEmpty { Text("\(review.pendingChunks.count)").monospacedDigit() }
                    }.font(.caption).frame(minWidth: 44, minHeight: 44)
                }.foregroundStyle(AtelierTheme.accent(named: "sage"))
                    .accessibilityLabel("\(review.pendingChunks.count) modifications. Afficher ou masquer le diff")
                    .accessibilityIdentifier("document.reviewToggle")
            }
        }.padding(.horizontal, 16).padding(.vertical, 4)
    }

    private var readingDraft: AnnotationDraft? {
        guard let draft = workspace.annotationDraft,
              draft.passage.sourceRange != nil, draft.passage.articleKey == nil else { return nil }
        return draft
    }
    private var pdfDraft: AnnotationDraft? {
        guard let draft = workspace.annotationDraft, !draft.passage.regions.isEmpty else { return nil }
        return draft
    }
    private var modalDraft: Binding<AnnotationDraft?> {
        Binding(get: { readingDraft == nil && pdfDraft == nil ? workspace.annotationDraft : nil },
                set: { if $0 != nil || (readingDraft == nil && pdfDraft == nil) { workspace.annotationDraft = $0 } })
    }

    var body: some View {
        VStack(spacing: 0) {
            if workspace.currentArticle != nil, let error = workspace.sharedPDFAnnotationsError {
                Text(error).font(.caption).foregroundStyle(.secondary).padding(8)
                    .accessibilityIdentifier("sharedPDFAnnotationsError")
            }
            if workspace.image == nil && !workspace.availableDocumentModes.isEmpty {
                documentModes
            }
            if let image = workspace.image {
                ZoomableArtifactImage(image: image)
            } else if inlineReviewVisible, let review = workspace.documentReview {
                InlineDocumentReviewView(review: review, sourceMode: workspace.documentMode == .source,
                                         sourceName: workspace.sourceName, documentID: workspace.documentID,
                                         selectedChange: $selectedChange,
                                         scrollOffset: Binding(get: {
                                             reviewOffsets[workspace.documentID] ?? workspace.readingOffsets[workspace.documentID] ?? 0
                                         }, set: { reviewOffsets[workspace.documentID] = $0 }),
                                         busy: workspace.savingDocument,
                                         decide: { decide($0, accept: $1) },
                                         onQuote: { text in
                                             workspace.addDocumentPassageToChat(DocumentPassage(documentID: workspace.documentID,
                                                 fileName: workspace.sourceName, location: "Passage du document", text: text))
                                         })
            } else if workspace.documentMode == .reading {
                if workspace.sourceAvailable {
                    LatexReadingView(workspace: workspace)
                }
                else if let document = workspace.pdfDocument {
                    PDFReadingView(workspace: workspace, model: workspace.pdfReading).id(ObjectIdentifier(document))
                }
            } else if workspace.documentMode == .source {
                SyntaxSourceEditor(workspace: workspace)
            } else if workspace.pdfDocument != nil {
                NativePDFView(workspace: workspace)
            }
        }
        .task(id: reviewKey) {
            await workspace.prepareDocumentReview()
        }
        .task(id: workspace.documentID) {
            await workspace.refreshDocumentIfNeeded()
            if workspace.chat.isPreview && ProcessInfo.processInfo.arguments.contains("--document-diff-fixture") { showingDiff = true }
        }
        .onChange(of: workspace.surface) { _, surface in
            if surface == .document { Task { await workspace.refreshDocumentIfNeeded() } }
        }
        .onChange(of: workspace.chat.completedResponse) { _, _ in Task { await workspace.refreshDocumentIfNeeded() } }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await workspace.refreshDocumentIfNeeded() } }
        }
        .sheet(isPresented: $showingDiff) {
            if let update = workspace.currentDocumentUpdate {
                DocumentChangesView(previous: update.applied ? update.previous : workspace.source,
                                    current: update.current, name: workspace.sourceName,
                                    explanation: update.applied ? "Version précédente → Version du Mac" : "Brouillon iPhone → Version du Mac",
                                    useMacVersion: update.applied ? nil : { _ = workspace.adoptIncomingDocument() })
            } else {
                DocumentChangesView(previous: workspace.comparisonSources[workspace.documentID] ?? workspace.originalSources[workspace.documentID] ?? workspace.source,
                                    current: workspace.source, name: workspace.sourceName)
            }
        }
        .onChange(of: workspace.source) { _, _ in workspace.scheduleDocumentResume() }
        .onChange(of: workspace.pdfPage) { _, _ in workspace.scheduleDocumentResume() }
        .onChange(of: workspace.documentMode) { _, _ in workspace.scheduleDocumentResume() }
        .onDisappear { workspace.scheduleDocumentResume() }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let draft = pdfDraft {
                PDFAnnotationEditor(workspace: workspace, passage: draft.passage, close: { workspace.annotationDraft = nil })
                    .id(draft.id).padding(.horizontal, 8).padding(.vertical, 6)
            } else if let draft = readingDraft {
                ReadingAnnotationEditor(workspace: workspace, draft: draft) {
                    workspace.annotationDraft = nil
                    showingReadingNotes = !workspace.documentReadingNotes.isEmpty
                }
                .id(draft.id).padding(.horizontal, 8).padding(.vertical, 6)
            } else if !inlineReviewVisible && (workspace.image != nil || workspace.activePassage != nil) {
                VStack(spacing: 6) {
                if workspace.image != nil {
                    Button("Annoter la figure", systemImage: "highlighter") { annotatingFigure = true }.frame(minHeight: 44)
                } else if let passage = workspace.activePassage {
                    HStack {
                        Text(passage.location).font(.caption).foregroundStyle(.secondary)
                        Spacer()
                        Button("Ajouter au chat") { workspace.addDocumentPassageToChat(passage) }.font(.caption)
                        Button { workspace.beginAnnotation() } label: {
                            Label("Annoter", systemImage: "highlighter")
                                .font(.subheadline.weight(.medium))
                                .padding(.horizontal, 14).frame(minHeight: 44)
                                .foregroundStyle(AtelierTheme.accent)
                                .background(AtelierTheme.accentSoft, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("annotateSelection")
                    }
                }
            }
            .frame(maxWidth: .infinity).padding(.horizontal, 16).padding(.vertical, 8).background(AtelierTheme.background)
            }
        }
        .onChange(of: workspace.documentID) { _, _ in
            showingReadingNotes = false; selectedChange = nil; reviewNotice = nil
            showingInlineReview = true
        }
        .onChange(of: visibleAnnotationCount) { _, count in
            if count == 0 { showingReadingNotes = false; showingPDFAnnotations = false }
        }
        .onChange(of: workspace.annotationDraft?.id) { _, id in
            if id != nil { showingReadingNotes = false }
        }
        .overlay(alignment: .bottom) {
            if let reviewNotice {
                HStack(spacing: 8) {
                    Text(reviewNotice).font(.caption)
                    Spacer(minLength: 0)
                    Button("Annuler") { undoReview() }.font(.caption).disabled(workspace.savingDocument)
                    Button { self.reviewNotice = nil } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }
                        .accessibilityLabel("Fermer l’avis")
                }.padding(.leading, 14).background(AtelierTheme.surface, in: RoundedRectangle(cornerRadius: 14))
                    .padding(12).accessibilityIdentifier("document.reviewUndo")
            }
        }
        .task(id: reviewNotice) {
            guard reviewNotice != nil else { return }
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            reviewNotice = nil
        }
        .alert("Document", isPresented: Binding(get: { workspace.documentError != nil }, set: { if !$0 { workspace.documentError = nil } })) { Button("OK") { workspace.documentError = nil } } message: { Text(workspace.documentError ?? "") }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if workspace.documentMode == .reading && !workspace.sourceAvailable && workspace.pdfDocument != nil {
                    PDFReadingSettings()
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                if workspace.sourceAvailable && workspace.documentMode == .source {
                    Button(workspace.editingSource ? "Terminer l’édition" : "Modifier", systemImage: workspace.editingSource ? "checkmark.circle" : "pencil") { workspace.editingSource.toggle() }
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                if workspace.documentDirty {
                    Button("Enregistrer", systemImage: "checkmark") { Task { await workspace.saveDocument() } }.disabled(workspace.savingDocument)
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                if let item = workspace.viewedArtifact {
                    Menu {
                        Button(workspace.documentOrigin == .articles ? "Bibliothèque Zotero" : "Galerie", systemImage: "chevron.left") { workspace.returnToDocumentList() }
                        if workspace.sourceAvailable {
                            if let review = workspace.documentReview {
                                Button(showingInlineReview ? "Masquer les différences" : "Afficher les différences", systemImage: "square.split.2x1") {
                                    showingInlineReview.toggle(); workspace.editingSource = false
                                }
                                Button("Tout accepter", systemImage: "checkmark") { decide(nil, accept: true) }
                                    .disabled(!workspace.canReviewDocument || review.pendingChunks.isEmpty || workspace.savingDocument)
                                Button("Tout rejeter", systemImage: "xmark") { decide(nil, accept: false) }
                                    .disabled(!workspace.canReviewDocument || review.pendingChunks.isEmpty || workspace.savingDocument)
                                Button("Annuler la dernière décision", systemImage: "arrow.uturn.backward") { undoReview() }
                                    .disabled(!workspace.canReviewDocument || !review.canUndo || workspace.savingDocument)
                            } else {
                                Button("Voir les modifications", systemImage: "square.split.2x1") { showingDiff = true }
                            }
                        }
                        Button("Joindre au chat", systemImage: "paperclip") { workspace.attachToChat(item) }
                        if workspace.sourceAvailable && item.fileID != nil {
                            Button("Recharger depuis le Mac", systemImage: "arrow.clockwise") { Task { await workspace.reloadDocument() } }
                            if workspace.recoveredDrafts[workspace.documentID] != nil {
                                Button("Récupérer mon brouillon", systemImage: "arrow.uturn.backward") { workspace.recoverDocumentDraft() }
                            }
                        }
                    } label: { Image(systemName: "ellipsis") }.accessibilityLabel("Actions du document")
                }
            }
        }
        .sheet(isPresented: $annotatingFigure, onDismiss: {
            if let passage = pendingFigure { workspace.annotationDraft = AnnotationDraft(passage: passage); pendingFigure = nil }
        }) { if let image = workspace.image { FigureAnnotationView(workspace: workspace, image: image) { pendingFigure = $0 } } }
        .sheet(item: modalDraft) { draft in
            if !draft.passage.regions.isEmpty {
                PDFAnnotationEditor(workspace: workspace, passage: draft.passage)
            } else {
                AnnotationSheet(workspace: workspace, draft: draft)
            }
        }
        .sheet(isPresented: $showingPDFAnnotations) { PDFAnnotationsList(workspace: workspace) }
        .task(id: sharedAnnotationsTaskID) {
            if sharedAnnotationsActive { await workspace.refreshSharedPDFAnnotations() }
        }
    }
}

struct NativePDFView: UIViewRepresentable {
    let workspace: WorkspaceModel

    func makeCoordinator() -> Coordinator { Coordinator(workspace: workspace) }

    func makeUIView(context: Context) -> PDFView {
        let view = PageRestoringPDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displayDirection = .vertical
        view.backgroundColor = AtelierTheme.recessedUIColor
        view.document = workspace.pdfDocument
        view.restorePageWhenReady(workspace.pdfPage)
        context.coordinator.observe(view)
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {
        if view.document !== workspace.pdfDocument {
            let targetPage = workspace.pdfPage
            view.document = workspace.pdfDocument
            (view as? PageRestoringPDFView)?.restorePageWhenReady(targetPage)
        }
        if context.coordinator.navigationRequest != workspace.pdfNavigationRequest {
            context.coordinator.navigationRequest = workspace.pdfNavigationRequest
            (view as? PageRestoringPDFView)?.restorePageWhenReady(workspace.pdfPage)
        }
    }

    static func dismantleUIView(_ view: PDFView, coordinator: Coordinator) {
        coordinator.stop()
        view.clearSelection()
        view.document = nil
    }

    @MainActor final class Coordinator {
        let workspace: WorkspaceModel
        var navigationRequest: UUID
        private var observers: [NSObjectProtocol] = []
        init(workspace: WorkspaceModel) { self.workspace = workspace; navigationRequest = workspace.pdfNavigationRequest }
        func observe(_ view: PDFView) {
            observers.append(NotificationCenter.default.addObserver(forName: .PDFViewPageChanged, object: view, queue: .main) { [weak self, weak view] _ in
                MainActor.assumeIsolated {
                    guard let self, let view, let document = view.document, document === self.workspace.pdfDocument,
                          let current = view.currentPage else { return }
                    let index = document.index(for: current)
                    if index != NSNotFound { self.workspace.pdfPage = index }
                }
            })
            observers.append(NotificationCenter.default.addObserver(forName: .PDFViewSelectionChanged, object: view, queue: .main) { [weak self, weak view] _ in
                MainActor.assumeIsolated {
                    guard let self, let view, let document = view.document, document === self.workspace.pdfDocument else { return }
                    self.workspace.capturePDFSelection(view.currentSelection)
                }
            })
        }
        func stop() {
            for observer in observers { NotificationCenter.default.removeObserver(observer) }
            observers.removeAll()
        }
    }
}

/// PDFKit can ignore go(to:) before it has a usable layout during a reader-mode transition.
final class PageRestoringPDFView: PDFView {
    private var pendingPage: Int?
    func restorePageWhenReady(_ index: Int) { pendingPage = index; setNeedsLayout() }
    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.height > 0, let index = pendingPage, let target = document?.page(at: index) else { return }
        pendingPage = nil
        go(to: target)
    }
}

struct ZoomableArtifactImage: UIViewRepresentable {
    let image: UIImage
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeUIView(context: Context) -> UIScrollView {
        let scroll = UIScrollView()
        scroll.minimumZoomScale = 1; scroll.maximumZoomScale = 6
        scroll.delegate = context.coordinator
        let view = context.coordinator.imageView
        view.contentMode = .scaleAspectFit
        scroll.addSubview(view)
        return scroll
    }
    func updateUIView(_ scroll: UIScrollView, context: Context) {
        let view = context.coordinator.imageView
        if view.image !== image { scroll.zoomScale = 1; view.image = image }
        view.frame = scroll.bounds
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    }
    final class Coordinator: NSObject, UIScrollViewDelegate {
        let imageView = UIImageView()
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }
    }
}
