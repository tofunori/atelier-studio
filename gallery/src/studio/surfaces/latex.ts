import {
  createCiteHere,
  createLatexAnnotationsController,
  createPdfNoteLayer,
  type PdfNoteLayer,
  createLatexBibCheckController,
  type LatexBibCheckController,
  createLatexCompileCoordinator,
  createCompileProgressUi,
  createLatexConsolePanel,
  createLatexOutlineController,
  createLatexPdfControls,
  createLatexPdfSyncController,
  createPdfReview,
  pdfOnScreen,
  type PdfReview,
  createLatexReadingController,
  loadReadingContext,
  createReadingContextReader,
  createReferencePreview,
  type ReadingContext,
  createLatexReadingMarge,
  createLatexSelectionPill,
  createManuscriptBar,
  type ManuscriptBarController,
  surroundingLines,
  type LatexPillSelection,
  createRewrapController,
  createStudioStatusBar,
  createLatexToolbarLayout,
  editorDiagnostics,
  issueSentence,
  isAutoCompileEnabled,
  isAutoRewrapEnabled,
  installLegacyLatexGhost,
  type KatexRenderer,
  type LatexAnnotationsController,
  type LatexCompileLog,
  type LatexCompileResponse,
  type CompileChipKind,
  type LatexOutlineController,
  type LatexPdfControls,
  type LatexPdfSyncController,
  type LatexReadingController,
  type LatexReadingMargeController,
  type LatexSelectionPillController,
  type PdfJs,
  type SelectionPillAdapter,
  type StudioStatusBarController,
} from "../features/latex";
import {
  createCsvViewController,
  type CsvSelection,
  type CsvToolkit,
  type CsvViewController,
} from "../features/code";
import type {HtmlSanitizer, MarkdownParser} from "../features/markdown";
import {createSelectionActions} from "../features/annotation_ui";
import {sameSourceFile} from "../features/annotation_notes";
import {
  addRecentStudioFile,
  attachEditorSelection,
  createDiskMerge,
  createDocumentDisk,
  createDocumentSession,
  createDraftKeeper,
  createEditorWrapController,
  formatDraftTime,
  createReviewList,
  createStudioDiffController,
  createStudioFilePicker,
  cursorLabel,
  installChatAttach,
  installStudioCommands,
  keys,
  liveContextComments,
  renderSaveState,
  revealLineRange,
  textWithoutAgent,
  type StudioDiffController,
  type StudioDiffFactoryOptions,
  type StudioDiffJournal,
  type StudioEditor,
  type StudioEditorFactory,
  type StudioLineFollower,
  type StudioPosition,
  watchDisk,
} from "../core";

interface LatexSurfaceEditor extends StudioEditor {
  Pass: unknown;
  addKeyMap(map: Record<string, () => unknown>): void;
  onInput(callback: () => void): void;
  addLineClass(line: number, where: string, className: string): void;
  /** `line` null : partout où cette classe est posée. */
  removeLineClass(line: number | null, where: string, className: string): void;
  charCoords(position: StudioPosition, mode: "window"): {left: number; top: number; bottom: number};
  somethingSelected(): boolean;
  getGutterElement(): HTMLElement;
  defaultCharWidth(): number;
  clearGutter(gutter: string): void;
}

interface TexRootResponse {
  root?: string;
  pdf?: string;
}

interface QuoteResponse {
  message?: string;
}

interface LatexSurfaceWindow extends Window {
  path?: string | null;
  cm?: LatexSurfaceEditor;
  CodeMirrorPass?: unknown;
  latexGhostController?: unknown;
  latexSelectionBridge?: ReturnType<typeof attachEditorSelection>;
  __rewrapAll?: () => number;
  /** jsdiff global (`/.fig_thumbs/diff.min.js`), déjà chargé par le template. */
  Diff?: {
    structuredPatch(oldName: string, newName: string, oldText: string, newText: string,
      oldHeader?: string, newHeader?: string, options?: {context?: number}): unknown;
    applyPatch(source: string, patch: unknown, options?: {fuzzFactor?: number}): string | false;
  };
  texcOpen?: (selection: Parameters<LatexAnnotationsController["open"]>[0]) => void;
  texcAnchorAll?: () => void;
  toggleTexcPanel?: (force?: boolean) => void;
  toggleOutline?: (force?: boolean) => void;
  loadPdf?: () => Promise<void>;
  showMarker?: (page: number, y: number) => boolean;
  synctexView?: (silent?: boolean) => Promise<void>;
  autoForwardSync?: () => void;
  jumpToLine?: (line: number) => void;
  synctexEdit?: (page: number, x: number, y: number) => Promise<void>;
  requestView?: () => void;
  compile?: () => Promise<void>;
  save?: () => Promise<boolean>;
  load?: () => Promise<unknown>;
  selPillShow?: (from: StudioPosition, to: StudioPosition, text: string) => void;
  selHide?: () => void;
  selCancel?: () => void;
  __dv?: StudioDiffController;
  texcAll?: unknown;
  texcMarks?: unknown;
}

export interface LatexSurfaceDependencies {
  editorFactory: StudioEditorFactory;
  diffFactory(options: StudioDiffFactoryOptions): StudioDiffJournal;
  csvToolkit: CsvToolkit;
  pdfjs: PdfJs & {GlobalWorkerOptions?: {workerSrc: string}};
  selectionPill: SelectionPillAdapter;
  parser: MarkdownParser;
  sanitizer: HtmlSanitizer;
  katex: KatexRenderer;
  postToHost(payload: Record<string, unknown>): void;
  document?: Document;
  window?: Window;
}

export interface LatexSurface {
  getEditor(): LatexSurfaceEditor | null;
  load(): Promise<unknown>;
  save(): Promise<boolean>;
  compile(): Promise<void>;
  diff: StudioDiffController;
}

/** Délai de la compilation automatique après un ⌘S (0,8 s) ; les écritures
 *  d'agent gardent 3 s (scheduleAutoCompile). */
const USER_SAVE_COMPILE_DELAY_MS = 800;

const MODE_BY_EXTENSION: Record<string, string | Record<string, unknown> | null> = {
  tex: "stex", py: "python", r: "r", md: "markdown", jl: "julia",
  sh: "shell", bash: "shell", zsh: "shell", json: {name: "javascript", json: true},
  js: "javascript", mjs: "javascript", cjs: "javascript",
  ts: {name: "javascript", typescript: true}, tsx: {name: "javascript", typescript: true},
  jsx: "javascript", csv: null, txt: null,
};

function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>]/g, (character) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;"})[character] || character);
}

export function bootstrapLatexSurface(dependencies: LatexSurfaceDependencies): LatexSurface {
  const doc = dependencies.document || document;
  const win = (dependencies.window || window) as LatexSurfaceWindow;
  if (dependencies.pdfjs.GlobalWorkerOptions) {
    dependencies.pdfjs.GlobalWorkerOptions.workerSrc = "/.fig_thumbs/pdfjs/pdf.worker.min.mjs";
  }
  const parameters = new URLSearchParams(win.location.search);
  const path = parameters.get("path");
  win.path = path;
  const isPdfMode = parameters.get("mode") === "pdf";
  const extension = (path || "").split(".").pop()?.toLowerCase() || "";
  const isTex = extension === "tex";
  const isCsv = extension === "csv";
  const isBib = extension === "bib";
  const cmMode = MODE_BY_EXTENSION[extension] ?? null;
  const filename = path?.split("/").pop() || "(no file)";
  const channel = "BroadcastChannel" in win && path
    ? new BroadcastChannel(`latexstudio:${path}`)
    : null;
  // Seules les lectures de la page se terminent avec elle. Les sauvegardes,
  // le dernier brouillon et la compilation ont leur propre cycle de vie.
  const reads = new AbortController();
  const {signal} = reads;
  let pdfPath = path ? path.replace(/\.tex$/, ".pdf") : null;
  let pdfCandidates: string[] = [];
  let editor: LatexSurfaceEditor | null = null;
  let session: ReturnType<typeof createDocumentSession> | null = null;
  let opened = false; // fichier lu, brouillon de secours remis
  let pdfSync: LatexPdfSyncController | null = null;
  let pdfReview: PdfReview | null = null;
  let pdfControls: LatexPdfControls | null = null;
  let annotations: LatexAnnotationsController | null = null;
  let noteLayer: PdfNoteLayer | null = null;
  // Le PDF compilé n'est connu qu'après /texroot : les notes du PDF attendent.
  let resolvePdfKnown: () => void = () => {};
  const pdfKnown = new Promise<void>(resolve => { resolvePdfKnown = resolve; });
  let projectRoot: Promise<string | null> | null = null;
  let outline: LatexOutlineController | null = null;
  let bibCheck: LatexBibCheckController | null = null;
  let reader: LatexReadingController | null = null;
  let marge: LatexReadingMargeController | null = null;
  let pendingDiffMarks: Parameters<LatexReadingController["setDiffMarks"]> = [[], ""];
  let selectionPill: LatexSelectionPillController | null = null;
  let statusBar: StudioStatusBarController | null = null;
  let manuscriptBar: ManuscriptBarController | null = null;
  let lastCompile: LatexCompileLog | null = null;
  let stateTimer: number | null = null;
  const state = doc.getElementById("state") as HTMLElement;
  const dirtyDot = doc.getElementById("ddot") as HTMLElement;
  // Non enregistré : un point sur les vues, le mot dans la ligne d'état.
  const markDirty = (dirty: boolean): void => {
    dirtyDot.style.display = dirty ? "inline" : "none";
    renderSaveState(doc.getElementById("docSave"), dirty ? "dirty" : "saved");
  };
  // La barre du haut ne commente plus le travail. « compilé en 2 s », « saved »,
  // « loaded », « modified » sont des confirmations : la barre du bas porte
  // déjà l'état de compilation, et la pastille `#ddot` dit le non-sauvegardé.
  // Seul ce qui demande une réaction — erreur ou indice — s'affiche encore ici.
  const SPEAKS = new Set(["err", "hint"]);
  // Annonce qui doit rester lisible (brouillon restauré à l'ouverture) : les
  // confirmations muettes (« loaded », compilation…) ne l'effacent pas ; la
  // prochaine frappe, sauvegarde ou annonce, si.
  let stickyNotice = false;
  const setState = (kind: "hint" | "dirty" | "ok" | "err", message: string): void => {
    const speaks = SPEAKS.has(kind);
    if (!speaks && stickyNotice) return;
    stickyNotice = false;
    state.className = speaks ? kind : "";
    state.textContent = state.title = speaks ? keys(message) : "";
    if (stateTimer !== null) win.clearTimeout(stateTimer);
    // Un indice est passager ; une erreur reste jusqu'à ce qu'autre chose la
    // remplace.
    if (kind === "hint") stateTimer = win.setTimeout(() => {
      if (state.className === "hint") state.textContent = "";
    }, 4000);
  };
  const showStickyNotice = (kind: "hint" | "err", message: string): void => {
    setState(kind, message);
    if (stateTimer !== null) win.clearTimeout(stateTimer);
    stateTimer = null;
    stickyNotice = true;
  };
  (doc.getElementById("fname") as HTMLElement).textContent = filename;
  doc.title = isPdfMode ? `${filename} — PDF` : filename;

  const wrap = createEditorWrapController({
    getEditor: () => editor,
    storageKey: isTex ? "texVisualWrap" : "cmWrap",
    defaultValue: isTex ? "fluid" : "win",
    select: doc.getElementById("wrapSel") as HTMLSelectElement,
    document: doc,
    window: win,
    storage: win.localStorage,
  });
  const wrapValue = (): string => wrap.current();
  if (!isTex) {
    doc.querySelector('[data-wrap="fluid"]')?.remove();
    doc.querySelector('#wrapSel option[value="fluid"]')?.remove();
  }

  // Un CSV ouvert ici est une table de données avant d'être du texte : même
  // contrôleur que l'éditeur de code, branché sur `#split` (le wrap se pilote
  // depuis la barre d'état, pas depuis le `<select>` masqué de l'en-tête).
  const csv: CsvViewController = createCsvViewController({
    enabled: isCsv,
    getEditor: () => editor,
    toolkit: dependencies.csvToolkit,
    editorHost: doc.getElementById("split"),
    onModeChange: (mode) => {
      doc.body.classList.toggle("csvtable", mode === "table");
      if (mode === "source") selectionPill?.hide();
    },
    onSelection: (selection) => publishCsvSelection(selection),
    onSelectionCleared: () => {
      selectionPill?.hide();
      void postSelectionInfo({lines: 0, words: 0});
    },
    document: doc,
    window: win,
    storage: win.localStorage,
  });

  // « ma sélection » (~/.claude/fig-selection.json) passe par /selinfo : le
  // tableau doit l'alimenter comme le fait le pont d'édition, sinon
  // sélectionner des lignes ne dit plus rien à l'agent.
  const postSelectionInfo = (payload: Record<string, unknown>): Promise<unknown> =>
    win.fetch("/selinfo", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(payload),
    }).catch(() => undefined);

  const publishCsvSelection = (selection: CsvSelection): void => {
    void postSelectionInfo({
      lines: selection.lines,
      words: selection.words,
      text: selection.text,
      rel: path,
      name: filename,
      page: `L${selection.from.line + 1}-${selection.to.line + 1}`,
    });
    ensureSelectionPill().show(selection.from, selection.to, selection.text, selection.anchor);
  };

  const ownsSelection = (): boolean => Boolean(reader?.isReading()) || csv.mode() === "table";

  const ensureAnnotations = (): LatexAnnotationsController => {
    if (annotations) return annotations;
    annotations = createLatexAnnotationsController({
      path: path || "",
      readSignal: signal,
      getEditor: () => editor,
      popover: doc.getElementById("texcPop") as HTMLElement,
      panel: doc.getElementById("texcPanel") as HTMLElement,
      button: doc.getElementById("texcBtn") as HTMLElement,
      postToHost: dependencies.postToHost,
      onMutated: () => {
        reader?.refreshAnnotations();
        win.latexSelectionBridge?.liveContext?.schedule();
      },
      onError: (message) => showStickyNotice("err", message),
      revealSource: () => { if (reader?.isReading()) reader.setRead(false); },
      saveSource: async () => !ensureSession().state.dirty || save(),
      compile: async () => { await compile(); return Boolean(lastCompile?.ok); },
      // Notes posées sur le PDF compilé : même liste, mêmes numéros (variante B).
      pdfNotes: isTex ? {
        pdfRel: async () => {
          await pdfKnown;
          if (signal.aborted || !pdfPath) return null;
          projectRoot ??= win.fetch("/ping", {signal}).then(response => response.ok ? response.json() : null)
            .then((ping: {project?: string} | null) => typeof ping?.project === "string" ? ping.project.replace(/\/+$/, "") : null)
            .catch(() => null);
          const request = projectRoot;
          const root = await request;
          if (signal.aborted || !pdfPath) return null;
          if (!root) {
            // Une panne du serveur ne signifie pas que le PDF est hors
            // projet. Laisser la veille réessayer sans perdre les notes.
            if (projectRoot === request) projectRoot = null;
            return undefined;
          }
          return pdfPath.startsWith(`${root}/`) ? pdfPath.slice(root.length + 1) : null;
        },
        sourceLine: async (page, x, y) => {
          const size = await ensurePdfSync().pageSize(page);
          if (signal.aborted || !size || !pdfPath) return null;
          const response = await win.fetch("/synctex", {signal, method: "POST", headers: {"Content-Type": "application/json"},
            body: JSON.stringify({dir: "edit", tex: path, pdf: pdfPath, page, x: x * size.width, y: y * size.height})});
          const result = await response.json() as {line?: number; input?: string};
          if (signal.aborted || !result.line) return null;
          // un autre fichier du document (\input) : pas une ligne d'ici
          if (!sameSourceFile(result.input, path)) return null;
          return compiledLines ? compiledLines.now(result.line - 1) + 1 : result.line;
        },
        sourceView: async (line) => {
          if (signal.aborted || !pdfPath) return null;
          const response = await win.fetch("/synctex", {signal, method: "POST", headers: {"Content-Type": "application/json"},
            body: JSON.stringify({dir: "view", tex: path, pdf: pdfPath, line: compiledLines ? compiledLines.then(line - 1) + 1 : line})});
          const result = await response.json() as {page?: number; y?: number};
          return !signal.aborted && result.page ? {page: result.page, y: result.y || 0} : null;
        },
        ownsWholePdf: () => !readingRoot || readingRoot === path,
      } : undefined,
      onNotesChanged: () => {
        if (signal.aborted) return;
        // Les gabarits peuvent encore être là après la fermeture de la
        // galerie. Le nouveau PDF réinstallera sa couche via onLayout.
        const layer = ensureNoteLayer();
        if (pdfSync?.reader()) layer?.redraw();
      },
      document: doc,
      window: win,
    });
    return annotations;
  };
  // Couche des annotations sur le PDF de la vue scindée.
  const ensureNoteLayer = (): PdfNoteLayer | null => {
    if (noteLayer || !isTex || isPdfMode) return noteLayer;
    const sync = ensurePdfSync();
    noteLayer = createPdfNoteLayer({
      right: doc.getElementById("right") as HTMLElement,
      notes: () => annotations?.layerNotes() || [],
      marks: () => annotations?.pdfMarks() || [],
      pageSize: page => sync.pageSize(page),
      pageText: page => sync.pageText(page),
      onPick: id => ensureAnnotations().reveal(id),
      document: doc,
      window: win,
    });
    sync.onLayout(() => noteLayer?.redraw());
    return noteLayer;
  };
  const ensureOutline = (): LatexOutlineController => {
    if (outline) return outline;
    outline = createLatexOutlineController({
      getEditor: () => editor,
      element: doc.getElementById("outline") as HTMLElement,
      button: doc.getElementById("outlineBtn") as HTMLElement,
      document: doc,
      // Le plan doit naviguer dans la vue VISIBLE : en Lecture, l'éditeur est
      // masqué et y bouger le curseur ne montrait rien (vécu 2026-08-16).
      revealLine: (target, line) => {
        if (reader?.revealSourceLine(line)) return;
        revealLineRange(target, {fromLine: line, margin: 80, focus: true});
      },
    });
    return outline;
  };
  /** Ouvre un .bib à cette référence, dans un onglet de l'app. */
  const openBibliography = (target: string, where: {key?: string; line?: number}): void => {
    const query = `path=${encodeURIComponent(target)}${where.key ? `&bibkey=${encodeURIComponent(where.key)}` : ""}${where.line ? `&line=${where.line}` : ""}`;
    const url = `/.fig_thumbs/latex_studio.html?${query}`;
    if (win.self !== win.top) dependencies.postToHost({type: "atelier-open-tab", url, title: target.split("/").pop() || target});
    else win.open(url, "_blank");
  };
  // Références : la .bib vérifiée contre Crossref (Rust, /bibcheck/*). Une
  // correction ne touche le tampon qu'au clic, puis s'enregistre telle quelle
  // (sans le reformatage automatique, pensé pour la prose LaTeX).
  const ensureBibCheck = (): LatexBibCheckController => {
    if (bibCheck) return bibCheck;
    bibCheck = createLatexBibCheckController({
      path: path || "",
      isBib,
      getEditor: () => editor,
      panel: doc.getElementById("bibPanel") as HTMLElement,
      button: doc.getElementById("bibBtn"),
      menuItem: doc.getElementById("moreRefs"),
      revealLine: (line) => { if (editor) revealLineRange(editor, {fromLine: line, contextAfter: 8, margin: 80}); },
      save: () => ensureSession().save(),
      openFile: openBibliography,
      notify: (kind, message) => setState(kind, message),
      document: doc,
      window: win,
    });
    return bibCheck;
  };
  const ensurePdfControls = (): LatexPdfControls => {
    if (pdfControls) return pdfControls;
    pdfControls = createLatexPdfControls({
      onSelectSplit: () => reader?.setRead(false),
      path,
      isPdfMode,
      getPdfPath: () => pdfPath,
      getEditor: () => editor,
      reloadPdf: () => { void loadPdf(); },
      handleResize: (width, back) => { ensurePdfSync().handleResize(width, back); pdfReview?.refresh(); },
      onVisibilityChange: () => reader?.syncMode(),
      postMessage: dependencies.postToHost,
      document: doc,
      window: win,
      storage: win.localStorage,
    });
    return pdfControls;
  };
  // Le PDF et SyncTeX montrent le texte de la dernière compilation : ses lignes
  // sont suivies pendant qu'on continue d'écrire.
  let compiledLines: StudioLineFollower | null = null;
  // Le PDF qui va s'afficher est celui de notre compilation : ses lignes sont
  // déjà suivies. Un autre (l'agent a compilé au terminal) repart d'ici, sans
  // qu'on sache de quel texte il vient.
  let ownPdfComing = false, ownPdf = false;
  const followCompiled = (lines: StudioLineFollower | undefined): void => {
    compiledLines?.stop();
    compiledLines = lines ?? null;
  };
  // Les problèmes affichés sont ceux du texte que TeX a lu, même quand il a
  // échoué et que le PDF d'avant reste à l'écran.
  let issueLines: StudioLineFollower | null = null, linesRead: StudioLineFollower | null = null;
  const ensurePdfSync = (): LatexPdfSyncController => {
    if (pdfSync) return pdfSync;
    const right = doc.getElementById("right") as HTMLElement;
    const sync: LatexPdfSyncController = pdfSync = createLatexPdfSyncController({
      path: path || "",
      isPdfMode,
      getPdfPath: () => pdfPath,
      getZoom: () => ensurePdfControls().getZoom(),
      getPdfCandidates: () => pdfCandidates,
      selectPdf: (selected) => {
        pdfPath = selected;
        try {win.localStorage.setItem(`atelier.latex.pdf:${readingRoot || path}`, selected);} catch { /* private storage */ }
        void refreshReadingContext();
        void annotations?.refreshPdfNotes(true);
      },
      getEditor: () => editor,
      right,
      marker: doc.getElementById("marker") as HTMLElement,
      pdfjs: dependencies.pdfjs,
      channel,
      signal,
      tokenQuery: win.__tokq || "",
      setState,
      document: doc,
      window: win,
      revealLine: (target, line, ch) => revealLineRange(target, {fromLine: line, ch, margin: 120, focus: true}),
      openFile: (file, line, ch) => dependencies.postToHost({type: "atelier-open-file", path: file, line, ch}),
      readFile: (file) => readContextFile(file),
      lines: {then: (line) => compiledLines?.then(line) ?? line, now: (line) => compiledLines?.now(line) ?? line},
      onNewDocument: () => {
        noteLayer?.release();
        ownPdf = ownPdfComing;
        if (!ownPdf) followCompiled(editor?.followLines?.());
      },
      onPagePainted: (page) => review.paint(page),
      onPreviewReleased: () => {
        noteLayer?.release();
        pdfReview?.release();
      },
      onPageClick: (page, x, y) => review.clickAt(page, x, y),
    });
    const review: PdfReview = pdfReview = createPdfReview({
      right, sync, window: win,
      getEditor: () => signal.aborted ? null : editor,
      isShown: () => !signal.aborted && pdfOnScreen(right),
      upToDate: (from, to) => (ownPdf || ownPdfComing) && Boolean(compiledLines?.untouched(from, to)),
      open: (rank) => diff?.showPassage?.(rank),
    });
    return sync;
  };
  const loadPdf = (): Promise<void> => signal.aborted ? Promise.resolve() : ensurePdfSync().loadPdf();
  let readingContext: ReadingContext = {};
  let readingRoot: string | null = null;
  let readingContextGeneration = 0;
  const askFile = async (route: "code" | "statfile", file: string): Promise<Record<string, unknown> | null> => {
    if (signal.aborted) return null;
    // `AbortSignal.timeout` et `AbortSignal.any` manquent au WebKit de macOS 12.
    const stop = new AbortController(), abort = () => stop.abort();
    const timer = win.setTimeout(abort, 5000);
    signal.addEventListener("abort", abort);
    try {
      const response = await win.fetch(`/${route}?path=${encodeURIComponent(file)}`, {signal: stop.signal});
      const result = response.ok ? await response.json() : null;
      return stop.signal.aborted ? null : result;
    } finally {
      signal.removeEventListener("abort", abort);
      win.clearTimeout(timer);
    }
  };
  const readContextFile = createReadingContextReader(async (file) => {
    const reply = await askFile("code", file);
    if (!reply) throw new Error(`Lecture impossible : ${file}`);
    return String(reply.text || "");
  }, async file => {
    const stat = await askFile("statfile", file);
    return typeof stat?.mtime === "number" ? `${stat.mtime}:${stat.size ?? ""}` : null;
  });
  const refreshReadingContext = async (): Promise<void> => {
    if (signal.aborted || !readingRoot) return;
    const generation = ++readingContextGeneration;
    const context = await loadReadingContext(readingRoot, file => readContextFile(file).catch(() => ""), pdfPath?.replace(/\.pdf$/, ".aux"));
    if (signal.aborted || generation !== readingContextGeneration) return;
    readingContext = context;
    // `root` : l'éditeur visuel résout les \includegraphics depuis le dossier
    // du document racine, comme LaTeX.
    win.dispatchEvent(new CustomEvent("atelier-latex-context", {detail: {...readingContext, root: readingRoot}}));
    if (reader?.isReading()) reader.render();
  };
  /** Ce qu'on sait du document. Ses figures se résolvent comme \includegraphics :
   *  depuis le dossier de la racine compilée, puis celui du fichier ouvert. */
  const documentContext = (): ReadingContext => {
    const directory = (file: string | null | undefined): string | null => file && file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : null;
    return {...readingContext, imageBases: [...new Set([directory(readingRoot), directory(path), ...readingContext.imageFolders ?? []].filter((base): base is string => Boolean(base)))]};
  };
  const ensureReader = (): LatexReadingController | null => {
    if (!isTex) return null;
    if (reader) return reader;
    reader = createLatexReadingController({
      getContext: documentContext,
      openPdfAtLine: (line, destination) => {
        if (destination?.external) {
          setState("hint", `Ce renvoi appartient à ${destination.path.split("/").at(-1)} — ouvre son PDF pour le consulter.`);
          return;
        }
        const sync = ensurePdfSync();
        if (!destination || destination.path === path) {
          if (editor) revealLineRange(editor, {fromLine: line - 1, margin: 100, focus: false});
          void sync.loadPdf().then(() => sync.synctexView());
        } else {
          void sync.loadPdf().then(async () => {
            if (signal.aborted) return;
            const response = await win.fetch("/synctex", {signal, method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({dir:"view", tex:destination.path, pdf:pdfPath, line})});
            const result = await response.json();
            if (signal.aborted) return;
            if (result.page) sync.showMarker(result.page, result.y || 0);
            else setState("hint", "Renvoi non localisé dans le PDF — recompile le document.");
          }).catch(() => { if (!signal.aborted) setState("err", "Le renvoi PDF est indisponible."); });
        }
      },
      getEditor: () => editor,
      right: doc.getElementById("right") as HTMLElement,
      splitButton: doc.getElementById("togglePdf") as HTMLElement,
      popPdfButton: doc.getElementById("popPdf"),
      setPdfVisible: (visible) => ensurePdfControls().setVisible(visible),
      revealLine: (target, line) => revealLineRange(target, {fromLine: line, margin: 100, focus: true}),
      // Même pastille que dans l'éditeur : « Commenter » et l'envoi au chat
      // partent du passage lu, avec ses positions dans le source.
      onProseSelection: (selection) => ensureSelectionPill()
        .show(selection.from, selection.to, selection.text, selection.anchor),
      onProseSelectionCleared: () => ensureSelectionPill().hide(),
      hasProsePill: () => selectionPill?.isOpen() ?? false,
      getAnnotations: () => ensureAnnotations().annotations(),
      getDraft: () => ensureAnnotations().draft(),
      onAnnotationClick: (id, anchor) => ensureAnnotations().focus(id, anchor),
      // Édition d'un paragraphe depuis la Lecture : même chemin de sauvegarde
      // que ⌘S (rewrap auto compris), pour ne pas laisser un buffer dirty
      // invisible derrière une vue qui masque l'éditeur.
      onBlockEdited: () => { void save(); },
      // Le rail se repeint APRÈS le rendu : il lit les ancres `data-line` de
      // la prose fraîche pour situer ses encoches à l'écran.
      onRendered: () => ensureMarge()?.paint(),
      katex: dependencies.katex,
      document: doc,
      window: win,
      storage: win.localStorage,
    });
    // une comparaison déjà ouverte livre ses marques au lecteur qui naît
    reader.setDiffMarks(...pendingDiffMarks);
    return reader;
  };
  // Marge annotée de la Lecture : le rail vit dans #split, qui ne défile pas —
  // posé dans #right il partirait avec le texte.
  const ensureMarge = (): LatexReadingMargeController | null => {
    if (marge) return marge;
    const host = doc.getElementById("split");
    const scroller = doc.getElementById("right");
    const reading = doc.getElementById("texread");
    if (!host || !scroller || !reading) return null;
    marge = createLatexReadingMarge({
      path: path || "",
      host,
      scroller,
      reading,
      getEditor: () => editor,
      revealSourceLine: (line) => {
        if (reader?.revealSourceLine(line) || !editor) return;
        revealLineRange(editor, {fromLine: line, margin: 100, focus: true});
      },
      isReading: () => Boolean(reader?.isReading()),
      document: doc,
      window: win,
    });
    void marge.load();
    return marge;
  };
  const ensureSelectionPill = (): LatexSelectionPillController => {
    if (selectionPill) return selectionPill;
    selectionPill = createLatexSelectionPill({
      path: path || "",
      getEditor: () => editor,
      adapter: dependencies.selectionPill,
      openComment: (selection) => ensureAnnotations().open(selection),
      highlight: (selection, color) => ensureAnnotations().highlight(selection, color),
      postToHost: dependencies.postToHost,
      clearMarker: () => {
        win._clMark?.clear();
        win._clMark = null;
      },
      document: doc,
      window: win,
    });
    return selectionPill;
  };

  let diff!: StudioDiffController;
  const applyAgentRewrap = (): void => {
    if (!isAutoRewrapEnabled(win.localStorage) || typeof win.__rewrapAll !== "function") return;
    try {
      if (win.__rewrapAll()) {
        ensureSession().markClean();
        setState("ok", "rechargé + rewrap (baseline à jour)");
      }
    } catch { /* preserve the external disk version even if formatting fails */ }
  };
  // L'agent a écrit sur le disque pendant que le buffer est sale : rejouer
  // son delta (dernière version disque → nouvelle) sur le buffer.
  // Chevauchement : null, le buffer reste et la session signale le conflit.
  // Avant (2026-09-11) : « when-clean » attendait ⌘S/compilation, et la
  // sauvegarde rechargeait le disque en jetant les retouches (Thierry).
  const mergeDiskChange = createDiskMerge(() => win.Diff, path);
  // Ce qui s'enregistre et se compile est toujours le document, même pendant
  // que l'éditeur en montre une vieille version.
  const documentText = (): string => diff.documentText() ?? "";
  // Brouillon de secours : le tampon modifié survit au démontage de l'iframe
  // et revient, modifié, à la réouverture (audit 2026-10-18, problème 1).
  const drafts = createDraftKeeper({
    path,
    getText: documentText,
    getBase: () => ({text: session?.state.baseline ?? null, mtime: session?.state.mtime ?? 0, revision: session?.state.revision}),
    onFailure: (message) => setState("err", message),
    isDirty: () => Boolean(session?.state.dirty),
    pendingWrite: () => session?.pendingWrite() ?? null,
    save: () => save(),
    postToHost: dependencies.postToHost,
    window: win,
  });
  const ensureSession = (): ReturnType<typeof createDocumentSession> => {
    if (session) return session;
    if (!path) throw new Error("No file path");
    const disk = createDocumentDisk(path, (input, init) => {
      // Après une écriture sans accusé, la session vérifie le disque. Cette
      // relecture fait partie de la sauvegarde, même à la fermeture.
      if (init?.method === "POST" || session?.pendingWrite() || !init?.signal || typeof AbortSignal.any !== "function") return win.fetch(input, init);
      return win.fetch(input, {...init, signal: AbortSignal.any([init.signal, signal])});
    });
    session = createDocumentSession({
      ...disk,
      stat: async () => {
        const mtime = await disk.stat!();
        return signal.aborted ? null : mtime;
      },
      getText: documentText,
      busy: () => signal.aborted || diff.isBusy() || Boolean(editor?.isSelecting?.()),
      applyText: (text) => { if (editor) editor.setValue(text); else if (!signal.aborted) initializeEditor(text); },
      externalReload: "when-clean",
      merge: mergeDiskChange,
      // 409 au ⌘S : fusion puis nouvelle tentative ; chevauchement : le
      // tampon reste, jamais remplacé (audit 2026-10-18, problème 4).
      conflictPolicy: "merge",
      onDraftBaseChange: drafts.baseChanged,
      onDirtyChange: (dirty) => {
        markDirty(dirty);
        drafts.setDirty(dirty);
      },
      onEvent: (event) => {
        if (signal.aborted) return;
        if (event.kind === "loaded") {
          addRecentStudioFile(path, win.localStorage);
          csv.activate();
          if (event.snapshot.sizeWarning) showStickyNotice("err", event.snapshot.sizeWarning);
          else setState("ok", "loaded");
        } else if (event.kind === "saved") {
          stickyNotice = false;
          setState("ok", "saved");
          if (event.previousText !== null && event.previousText !== event.snapshot.text) {
            diff.push(event.previousText, event.snapshot.text, {source: "user-save", status: "applied"});
          }
          statusBar?.notifySaved();
          // ⌘S de l'utilisateur : une sauvegarde isolée, pas une rafale
          // d'agent — compiler presque tout de suite.
          if (!savingForCompile) scheduleAutoCompile(USER_SAVE_COMPILE_DELAY_MS);
        } else if (event.kind === "external-reload") {
          setState("ok", "version de l'agent rechargée");
          if (event.previousText !== event.snapshot.text) {
            diff.push(event.previousText, event.snapshot.text, {source: "external-reload", status: "applied"});
          }
          if (!diff.isShown()) applyAgentRewrap();
          csv.onDocumentChanged();
          scheduleAutoCompile();
        } else if (event.kind === "external-merge") {
          setState("hint", "version de l'agent fusionnée avec tes retouches");
          if (event.previousText !== event.text) {
            diff.push(event.previousText, event.text, {source: "external-merge", status: "applied"});
          }
          csv.onDocumentChanged();
          scheduleAutoCompile();
        } else if (event.kind === "conflict") {
          // La version de l'agent entre dans l'historique ; le tampon, lui,
          // ne bouge pas (docs/PIEGES_CONNUS.md §2).
          if (event.snapshot && event.previousText != null && event.previousText !== event.snapshot.text) {
            diff.push(event.previousText, event.snapshot.text, {source: "external-conflict", status: "applied"});
          }
          setState("err", event.message);
        } else if (event.kind === "error") setState("err", event.message);
      },
    });
    return session;
  };

  // Aller à une ligne : à l'ouverture (`?line=`) et quand l'app recible un
  // onglet déjà ouvert (`atelier-goto-line`) — sans recharger l'iframe, donc
  // sans jeter le tampon.
  let pendingGotoLine: string | null = null;
  const revealRequestedLines = (lineParameter: string | null): void => {
    // « 42 », « 42-45 », ou « 42:17 » : la ligne et la colonne d'un mot.
    const match = lineParameter ? /^(\d+)(?::(\d+))?(?:-(\d+))?$/.exec(lineParameter) : null;
    if (!match) return;
    const fromLine = Math.max(0, Number.parseInt(match[1] || "1", 10) - 1);
    const ch = Number.parseInt(match[2] || "0", 10);
    const toLine = match[3] ? Number.parseInt(match[3], 10) - 1 : fromLine;
    win.setTimeout(() => {
      if (!editor) return;
      if (reader?.isReading() && reader.revealSourceLine(fromLine)) return;
      revealLineRange(editor, {fromLine, ch, toLine, contextAfter: 3, margin: 120});
      for (let line = fromLine; line <= Math.min(toLine, editor.lineCount() - 1); line += 1) {
        editor.addLineClass(line, "background", "cm-line-flash");
      }
      // Partout : des lignes ajoutées entre-temps ont pu les faire descendre.
      win.setTimeout(() => editor?.removeLineClass(null, "background", "cm-line-flash"), 2600);
    }, 60);
  };
  const citeHere = createCiteHere({
    path: path || "",
    getEditor: () => editor,
    isReading: () => Boolean(reader?.isReading()),
    postToHost: dependencies.postToHost,
    window: win,
  });
  win.addEventListener("message", (event) => {
    if (event.source !== win.parent || win.parent === win) return;
    const data = event.data as {type?: string; line?: unknown} | null;
    if (data?.type !== "atelier-goto-line") return;
    const line = String(data.line ?? "");
    if (editor) revealRequestedLines(line);
    else pendingGotoLine = line;
  });

  const initializeEditor = (text: string): LatexSurfaceEditor => {
    if (editor) {
      editor.setValue(text);
      return editor;
    }
    let resizeTimer: number | null = null;
    win.addEventListener("resize", () => {
      if (resizeTimer !== null) win.clearTimeout(resizeTimer);
      resizeTimer = win.setTimeout(() => editor?.refresh(), 120);
    });
    editor = dependencies.editorFactory.createEditor({
      parent: doc.getElementById("left") as HTMLElement,
      value: text,
      ext: extension,
      wrap: win.localStorage.getItem("cmWrap") !== "off",
      readOnly: false,
      defaultEngine: "cm6",
      aiEnabled: () => win.localStorage.getItem("atelier.latex.cm6.ai") !== "0",
      onGhostState: (message) => setState("ok", String(message)),
      cm5Options: {
        mode: cmMode, theme: "material-darker", lineNumbers: true,
        lineWrapping: true, viewportMargin: 50, styleSelectedText: true,
        matchBrackets: true, autoCloseBrackets: true, foldGutter: true,
        gutters: ["CodeMirror-linenumbers", "CodeMirror-foldgutter"],
        highlightSelectionMatches: {annotateScrollbar: true, minChars: 3},
      },
    }) as LatexSurfaceEditor;
    win.cm = editor;
    if (isTex) citeHere.follow(editor);
    if (isTex) editor.setLinks?.(createReferencePreview({
      path: path || "",
      getEditor: () => editor,
      getContext: documentContext,
      refresh: refreshReadingContext,
      readFile: readContextFile,
      revealLines: (fromLine, toLine) => { if (editor) revealLineRange(editor, {fromLine, toLine, margin: 120, focus: true}); },
      openFile: (file, line) => dependencies.postToHost({type: "atelier-open-file", path: file, line}),
      openEntry: (file, key) => openBibliography(file, {key}),
      katex: dependencies.katex,
      document: doc,
      window: win,
    }));
    followCompiled(editor.followLines?.());
    editor.on("review", () => pdfReview?.refresh());
    if (win.__ENGINE === "cm6") win.CodeMirrorPass = editor.Pass;
    editor.on("cursorActivity", () => {
      const cursor = editor!.getCursor();
      const position = doc.getElementById("sbPos");
      if (position) position.textContent = `Ln ${cursor.line + 1}, Col ${cursor.ch + 1}`;
    });
    if (win.__ENGINE !== "cm6") {
      let activeLine: number | null = null;
      editor.on("cursorActivity", () => {
        const line = editor!.getCursor().line;
        if (line === activeLine) return;
        if (activeLine !== null) {
          editor!.removeLineClass(activeLine, "background", "cm-activeline");
          editor!.removeLineClass(activeLine, "gutter", "cm-activeline-gutter");
        }
        editor!.addLineClass(line, "background", "cm-activeline");
        editor!.addLineClass(line, "gutter", "cm-activeline-gutter");
        activeLine = line;
      });
    }
    editor.on("change", (...args: unknown[]) => {
      const change = args[1] as {origin?: string} | undefined;
      manuscriptBar?.noteChange();
      if (change?.origin !== "setValue") {
        ensureSession().markDirty();
        drafts.noteChange();
        ensurePdfSync().noteEdit();
        stickyNotice = false;
        setState("dirty", "modified");
      }
    });
    editor.on("cursorActivity", () => ensurePdfSync().autoForwardSync());
    if (!editor.hasNativeGhost) win.latexGhostController = installLegacyLatexGhost(editor);
    revealRequestedLines(pendingGotoLine ?? parameters.get("line"));
    pendingGotoLine = null;
    win.latexSelectionBridge = attachEditorSelection({
      editor,
      canPublish: () => !diff.isShown(),
      // En Lecture, la pastille appartient à la sélection de PROSE ; l'éditeur
      // est masqué et sa sélection vide ne veut rien dire. Sans cette garde,
      // le pont l'escamotait ~200 ms après son affichage (délai de publish).
      // En Lecture comme en mode tableau, la sélection appartient à la vue
      // affichée ; l'éditeur masqué et sa sélection vide n'ont pas voix au
      // chapitre — sans cette garde, la pastille s'escamotait ~200 ms après
      // son affichage (délai de publish).
      onSkipped: () => { if (!ownsSelection()) ensureSelectionPill().hide(); },
      onEmpty: () => { if (!ownsSelection()) ensureSelectionPill().hide(); },
      buildPayload: (selection) => ({
        lines: selection.lines,
        words: selection.words,
        text: selection.text,
        rel: path,
        name: filename,
        page: `L${selection.from.line + 1}-${selection.to.line + 1}`,
      }),
      onSelection: (selection) => ensureSelectionPill().show(selection.from, selection.to, selection.text),
      hostWindow: win,
      fetchImpl: win.fetch.bind(win),
      liveContext: {
        path,
        kind: isTex ? "tex" : "code",
        postToHost: dependencies.postToHost,
        // Liste déjà en mémoire (chargée par bind()) : aucune requête ici.
        comments: () => (annotations ? liveContextComments(annotations.annotations()) : null),
      },
    });
    wrap.refresh();
    statusBar?.applyVisualEditor();
    const rewrap = createRewrapController({
      editor,
      isTex,
      extension,
      getWrapValue: wrapValue,
      setState,
      document: doc,
      button: doc.getElementById("rewrapBtn"),
    });
    win.__rewrapAll = rewrap.all;
    ensureAnnotations().bind();
    ensureReader()?.bind();
    // Barre du bas : position, « à faire » et mots du manuscrit (.tex édité).
    if (isTex && !isPdfMode && path) {
      doc.getElementById("docFoot")?.remove();
      manuscriptBar = createManuscriptBar({
        path,
        host: doc.getElementById("left") as HTMLElement,
        getEditor: () => editor,
        revealLine: (target, line) => {
          if (reader?.revealSourceLine(line)) return;
          revealLineRange(target, {fromLine: line, margin: 80, focus: true});
        },
        openFile: (file, line) => dependencies.postToHost({type: "atelier-open-file", path: file, line}),
        postToHost: dependencies.postToHost,
        document: doc,
        window: win,
        fetchImpl: win.fetch.bind(win),
      });
      manuscriptBar.bind();
    } else if (!isTex && path) {
      // Code et tableaux : la même ligne d'état, sans le manuscrit.
      const where = doc.getElementById("docWhere");
      const showPosition = (): void => { if (where && editor) where.textContent = cursorLabel(editor.getCursor()); };
      editor?.on("cursorActivity", showPosition);
      showPosition();
      (doc.getElementById("docFoot") as HTMLElement | null)?.removeAttribute("hidden");
    }
    markDirty(false);
    const ResizeObserverConstructor = (win as Window & {ResizeObserver?: typeof ResizeObserver}).ResizeObserver;
    const left = doc.getElementById("left");
    if (ResizeObserverConstructor && left) {
      let frame = 0;
      const observer = new ResizeObserverConstructor(() => {
        if (!frame) frame = win.requestAnimationFrame(() => { frame = 0; editor?.refresh(); });
      });
      observer.observe(left);
    }
    return editor;
  };

  const showLoadError = (message: string): void => {
    (doc.getElementById("left") as HTMLElement).innerHTML = `<div style="padding:24px;color:var(--muted,#9aa3af);font:13px/1.6 -apple-system,sans-serif">Impossible de charger <b>${escapeHtml(path || "(aucun chemin)")}</b><br>${escapeHtml(message)}</div>`;
    setState("err", message);
  };
  const load = async (): Promise<unknown> => {
    let snapshot: unknown;
    try { snapshot = await ensureSession().load(); }
    catch (error) {
      if (!signal.aborted) showLoadError(error instanceof Error ? error.message : String(error));
      return null;
    }
    if (signal.aborted) return null;
    const restored = await drafts.restore((draft) => ensureSession().adoptDraft(draft));
    if (restored.outcome !== "none") {
      const when = formatDraftTime(restored.savedAt);
      const since = when ? ` du ${when}` : "";
      if (restored.outcome === "conflict") {
        showStickyNotice("err", `Brouillon non enregistré${since} restauré, mais le fichier a changé depuis au même endroit — ⌘S signalera le conflit.`);
      } else {
        showStickyNotice("hint", `Brouillon non enregistré${since} restauré${restored.outcome === "merged" ? " et fusionné avec la version du disque" : ""} — ⌘S pour l'enregistrer.`);
      }
      csv.onDocumentChanged();
    }
    opened = true;
    return snapshot;
  };
  const save = async (): Promise<boolean> => {
    if (isAutoRewrapEnabled(win.localStorage)) {
      try { win.__rewrapAll?.(); } catch { /* save the current buffer */ }
    }
    return ensureSession().save();
  };

  const consolePanel = createLatexConsolePanel(doc, win, () => { void compile(); }, ({line, from = 0, sameFile, source}) => {
    if (!line) return;
    if (sameFile) {
      if (!editor) return;
      if (reader?.isReading()) reader.setRead(false);
      const place = issueLines?.nowAt({line: line - 1, ch: from}) ?? {line: line - 1, ch: from};
      revealLineRange(editor, {fromLine: place.line, ch: place.ch, margin: 120, focus: true});
    } else if (source) {
      dependencies.postToHost({type: "atelier-open-file", path: source, line, ch: from});
    }
  });
  const compileChip = (kind: CompileChipKind, message: string): void => {
    consolePanel.state(kind, message);
    const chip = doc.getElementById("sbCompile") as HTMLElement;
    if (!chip) return;
    chip.style.display = "inline-flex";
    chip.className = kind;
    (doc.getElementById("sbCompileTxt") as HTMLElement).textContent = message;
  };
  const consoleToggle = (force?: boolean): void => { consolePanel.open(force); };
  const renderCompileLog = (log: LatexCompileLog): void => {
    lastCompile = log;
    issueLines?.stop();
    // Refusée avant de partir, elle parle du texte à l'écran.
    issueLines = linesRead ?? editor?.followLines?.() ?? null;
    linesRead = null;
    consolePanel.render(log);
    editor?.setDiagnostics?.(editorDiagnostics(log.issues, editor, issueLines));
  };
  const compileUi = isTex
    ? createCompileProgressUi({document: doc, window: win, right: doc.getElementById("right") as HTMLElement})
    : null;
  let savingForCompile = false;
  const compileCoordinator = createLatexCompileCoordinator({
    isTex,
    getText: documentText,
    isDirty: () => ensureSession().state.dirty,
    autoEnabled: () => isAutoCompileEnabled(win.localStorage),
    save: async () => {
      // La compilation manuelle enchaîne elle-même sur cette écriture.
      savingForCompile = true;
      try { return await save(); }
      finally { savingForCompile = false; }
    },
    requestCompile: async (force = false) => {
      const lines = editor?.followLines?.();
      linesRead = editor?.followLines?.() ?? null;
      let result: LatexCompileResponse | null = null;
      try {
        const response = await win.fetch("/compile", {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          body: JSON.stringify({path, force}),
        });
        return result = await response.json() as LatexCompileResponse;
      } finally {
        // Échec qui laisse le PDF d'avant : on regarde toujours son texte.
        if (!signal.aborted && result?.ok && !result.stale) followCompiled(lines);
        else lines?.stop();
      }
    },
    requestProgress: async () => {
      const response = await win.fetch(`/compile/progress?path=${encodeURIComponent(path || "")}`);
      return response.ok ? response.json() : null;
    },
    onProgress: (progress) => compileUi?.progress(progress),
    onStale: (response) => compileUi?.stale(response?.pdfMtime ?? null),
    revealIssue: (issue) => {
      if (!editor) return;
      revealLineRange(editor, {fromLine: issue.line - 1, margin: 120});
      editor.focus();
    },
    setState,
    setChip: compileChip,
    renderLog: renderCompileLog,
    onCompiled: (response) => {
      if (response.pdf) pdfPath = response.pdf;
      void refreshReadingContext();
      ownPdfComing = true;
      void loadPdf().finally(() => { ownPdfComing = false; });
      channel?.postMessage({t: "compiled"});
      void annotations?.refreshPdfNotes(true);
    },
  });
  const compile = (force = false): Promise<void> => {
    if (autoCompileTimer !== null) {win.clearTimeout(autoCompileTimer); autoCompileTimer = null;}
    return compileCoordinator.compile(false, force);
  };

  // Compilation automatique : débouncée (l'agent écrit par rafales : 3 s ;
  // après un ⌘S, USER_SAVE_COMPILE_DELAY_MS), une seule
  // à la fois, avec relance si un changement arrive pendant qu'elle tourne.
  // C'est elle qui garde synctex aligné sur le texte courant — sans elle,
  // chaque clic PDF↔source « tombe à côté » dès que l'agent a déplacé du texte.
  let autoCompileTimer: number | null = null;
  const scheduleAutoCompile = (delayMs = 3000): void => {
    if (signal.aborted || !isTex || !isAutoCompileEnabled(win.localStorage)) return;
    if (autoCompileTimer !== null) win.clearTimeout(autoCompileTimer);
    autoCompileTimer = win.setTimeout(() => {
      autoCompileTimer = null;
      // Le coordinateur revalide le réglage et le tampon au départ,
      // même si une autre compilation l’oblige à attendre.
      void compileCoordinator.compile(true);
    }, delayMs);
  };
  const stopWatching = watchDisk(win, () => { if (editor) void ensureSession().pollOnce(); });
  win.addEventListener("pagehide", (event) => {
    if (event.persisted || signal.aborted) return;
    reads.abort();
    stopWatching();
    channel?.close();
    pdfControls?.destroy();
    resolvePdfKnown();
    if (autoCompileTimer !== null) win.clearTimeout(autoCompileTimer);
    compileCoordinator.dispose();
    compiledLines?.stop();
    linesRead?.stop();
    issueLines?.stop();
  });

  const picker = createStudioFilePicker({
    currentPath: path,
    picker: doc.getElementById("picker") as HTMLElement,
    pathLabel: doc.getElementById("pickerPath") as HTMLElement,
    list: doc.getElementById("pickerList") as HTMLElement,
    openButton: doc.getElementById("openFile"),
    document: doc,
    window: win,
    storage: win.localStorage,
  });
  installChatAttach({
    button: doc.getElementById("chatAdd"),
    path,
    postToHost: dependencies.postToHost,
    notify: (message, kind) => setState(kind === "error" ? "err" : "hint", message),
    window: win,
  });
  diff = createStudioDiffController({
    individualReview: true,
    textWithoutAgent: (history) => textWithoutAgent({...history, code: !["tex", "ltx", "txt", "text"].includes(extension)}),
    reviewList: isTex ? createReviewList : undefined,
    factory: dependencies.diffFactory,
    getEditor: () => editor,
    getSaved: () => opened ? session?.state.baseline ?? null : null,
    isDirty: () => Boolean(session?.state.dirty),
    path,
    notify: (message) => {
      if (message.startsWith("Historique récupéré")) showStickyNotice("err", message);
      else if (!stickyNotice || !message.startsWith("version non enregistrée dans l'historique")) {
        setState(/non enregistr|indisponible|a changé|Sauvegarde tes/.test(message) ? "err" : "ok", message);
      }
    },
    // La vue Lecture masque l'éditeur : sans ce relais, une comparaison
    // ouverte depuis la Lecture ne montrait rien du tout. Et sans le TAMPON,
    // une comparaison ouverte AVANT le premier passage en Lecture publiait
    // vers un lecteur inexistant — puis plus jamais (vécu 2026-08-16).
    onMarks: (...marks) => { pendingDiffMarks = marks; reader?.setDiffMarks(...marks); },
    // ⌥↓/⌥↑ en Lecture : suivre le changement dans la PROSE (l'éditeur est
    // masqué, le faire défiler ne montrerait rien) + compteur en barre d'état.
    onNavigate: (line, index, total) => {
      if (!reader?.isReading()) return false;
      return reader.revealChange(line, index, total);
    },
    onShow: (rank) => { void pdfReview?.show(rank); },
    shownLines: () => reader?.shownLines() ?? null,
    restoreText: async (text) => {
      if (!path || !await ensureSession().replace(text)) return false;
      setState("ok", "version restaurée");
      // Le PDF montrait encore le passage refusé.
      scheduleAutoCompile();
      return true;
    },
    enableSelectionQuote: true,
    hideEmbeddedIdentity: true,
    // Même capsule qu'hors Diff : ajouter (citation avec contexte de diff),
    // annoter, Quick Ask — la sélection vient de l'éditeur, pas du DOM.
    buildQuotePill: (host, send) => {
      const current = (): LatexPillSelection | null => {
        if (!editor) return null;
        const from = editor.getCursor("from"), to = editor.getCursor("to");
        const text = editor.getSelection();
        if (!text.trim()) return null;
        return {text, page: `L${from.line + 1}-${to.line + 1}`, from: {...from}, to: {...to}};
      };
      createSelectionActions(host, {
        onAdd: send,
        onAnnotate: () => { const sel = current(); if (sel) ensureAnnotations().open(sel); host.style.display = "none"; },
        onAsk: dependencies.postToHost ? () => {
          const sel = current(); if (!sel) return;
          dependencies.postToHost?.({type: "atelier-quick-ask", text: sel.text,
            around: editor ? surroundingLines(editor, sel.from, sel.to) : undefined, path, page: sel.page});
          host.style.display = "none";
        } : undefined,
        onHighlight: (color) => {
          const sel = current(); if (!sel) return;
          // The diff pill is still backed by the same source editor and
          // annotation store as the regular LaTeX selection pill.
          ensureAnnotations().highlight(sel, color);
          host.style.display = "none";
        },
      });
    },
    postToHost: dependencies.postToHost,
    document: doc,
    window: win,
  });
  win.__dv = diff;
  Object.defineProperty(win, "texcAll", {
    configurable: true,
    get: () => ensureAnnotations().annotations(),
  });
  Object.defineProperty(win, "texcMarks", {
    configurable: true,
    get: () => ensureAnnotations().marks(),
  });

  ensureOutline();
  ensureReader();
  ensurePdfControls();
  const compileChipElement = doc.getElementById("sbCompile") as HTMLElement;
  const consoleChip = doc.getElementById("sbConsole") as HTMLElement;
  compileChipElement.onclick = () => consoleToggle();
  if (isTex && consoleChip) {
    consoleChip.style.display = "";
    consoleChip.onclick = () => consoleToggle();
  }
  (doc.getElementById("tlClose") as HTMLElement).onclick = () => (doc.getElementById("texlog") as HTMLElement).classList.remove("open");
  (doc.getElementById("tlChat") as HTMLElement).onclick = () => {
    if (!lastCompile) return;
    const selected = String(win.getSelection() || "").trim();
    let excerpt = selected;
    if (!excerpt) {
      excerpt = lastCompile.log.split("\n").slice(-120).join("\n");
      if (excerpt.length > 6000) excerpt = excerpt.slice(-6000);
    }
    // Le journal ne dit pas toujours l'erreur (« Nothing to do » quand rien n'a
    // changé depuis l'échec) ; la liste, si.
    const problems = lastCompile.issues.slice(0, 20).map((issue) => `- ${issueSentence(issue)}\n`);
    dependencies.postToHost({
      type: "atelier-add-to-chat",
      text: `Log de compilation LaTeX (${lastCompile.ok ? "réussie" : "ÉCHEC"}) — ${filename || "document.tex"} :\n${problems.join("")}\`\`\`\n${excerpt}\n\`\`\``,
    });
    const button = doc.getElementById("tlChat") as HTMLElement;
    const previous = button.innerHTML;
    button.title = "Ajouté au brouillon du chat";
    win.setTimeout(() => { button.innerHTML = previous; }, 1400);
  };
  state.style.cursor = "pointer";
  state.addEventListener("click", () => {
    if (lastCompile?.log) consoleToggle();
  });
  const buildButton = doc.getElementById("build") as HTMLElement;
  buildButton.title = "Compiler (⇧ clic : tout recompiler)";
  buildButton.onclick = event => { void compile(event.shiftKey); };
  (doc.getElementById("saveBtn") as HTMLElement).onclick = () => { void save(); };
  (doc.getElementById("reloadPdf") as HTMLElement).onclick = () => { void loadPdf(); };
  const help = doc.getElementById("helpPop") as HTMLElement;
  (doc.getElementById("helpBtn") as HTMLElement).onclick = (event) => {
    event.stopPropagation();
    help.style.display = help.style.display === "flex" ? "none" : "flex";
  };
  doc.addEventListener("click", () => { help.style.display = "none"; });

  installStudioCommands({
    getEditor: () => editor,
    document: doc,
    selectAll: true,
    escape: () => { if (editor) ensureSelectionPill().cancel(); },
    save,
    canSave: (target) => !target.getOption("readOnly"),
    compile: isTex ? compile : undefined,
    sync: () => ensurePdfSync().synctexView(),
  });
  statusBar = createStudioStatusBar({
    extension,
    wrapStorageKey: isTex ? "texVisualWrap" : "cmWrap",
    defaultWrapValue: isTex ? "fluid" : "win",
    mode: cmMode,
    path: path || "",
    getEditor: () => editor,
    applyWrap: (value) => wrap.apply(value),
    rewrapAll: () => win.__rewrapAll?.() || 0,
    autoCompile: () => scheduleAutoCompile(0),
    revealLine: (target, line) => revealLineRange(target, {fromLine: line, margin: 100, focus: true}),
    document: doc,
    window: win,
    storage: win.localStorage,
  });
  // Barre épurée et personnalisable (2026-11-08), la même pour tous les textes :
  // un .py ou un .csv n'en montre que ce qui le concerne.
  createLatexToolbarLayout({document: doc, window: win, storage: win.localStorage, kind: isTex ? "tex" : isBib ? "bib" : "code"});

  if (!isTex) configureNonTexCompatibility();
  if (path && isPdfMode) {
    doc.body.classList.add("pdfmode");
    setState("hint", "clic dans le PDF → ligne source dans l'éditeur");
  } else if (path) void load().then(() => {
    if (signal.aborted || (!isTex && !isBib)) return;
    const bibs = ensureBibCheck();
    void bibs.refreshAvailability();
    const key = parameters.get("bibkey");
    if (isBib && key) bibs.focusKey(key);
  });
  else {
    setState("ok", "choisis un fichier .tex");
    void picker.show("");
  }
  if (path) {
    void win.fetch(`/texroot?path=${encodeURIComponent(path)}`, {signal})
      .then((response) => response.json() as Promise<TexRootResponse>)
      .then(async (result) => {
        if (signal.aborted) return;
        if (result.pdf) pdfPath = result.pdf;
        readingRoot = result.root || path;
        if (pdfPath) {
          try {
            const exists = await win.fetch(`/statfile?path=${encodeURIComponent(pdfPath)}`, {signal});
            if (signal.aborted) return;
            if (!exists.ok) {
              const found = await win.fetch(`/findfile?name=${encodeURIComponent(pdfPath.split("/").at(-1)!)}`, {signal});
              const {hits} = await found.json();
              if (signal.aborted) return;
              if (Array.isArray(hits)) {
                pdfCandidates = hits.filter((hit): hit is string => typeof hit === "string" && hit.endsWith(".pdf"));
                let saved: string | null = null;
                try {saved = win.localStorage.getItem(`atelier.latex.pdf:${readingRoot}`);} catch { /* private storage */ }
                if (saved && pdfCandidates.includes(saved)) pdfPath = saved;
                else if (pdfCandidates.length === 1) pdfPath = pdfCandidates[0]!;
                else if (pdfCandidates.length > 1) pdfPath = null;
              }
            }
          } catch { /* the PDF pane owns the visible loading/error state */ }
        }
        if (signal.aborted) return;
        void refreshReadingContext();
        resolvePdfKnown();
        if (isTex) return loadPdf().then(() => { if (isPdfMode && !signal.aborted) ensurePdfSync().requestView(); });
        return undefined;
      })
      .catch(() => { resolvePdfKnown(); if (!signal.aborted && isTex) void loadPdf(); });
  }

  // Onglet PDF du même document : « Réviser avec l'agent » et notes posées
  // là-bas (le store suffit, ceci n'est qu'un raccourci).
  if (isTex && !isPdfMode && channel) channel.addEventListener("message", (event: MessageEvent) => {
    if (signal.aborted) return;
    const message = (event.data || {}) as {t?: string};
    if (message.t === "review") ensureAnnotations().startRound();
    else if (message.t === "notes") void annotations?.refreshPdfNotes();
  }, {signal});
  win.texcOpen = (selection) => ensureAnnotations().open(selection);
  win.texcAnchorAll = () => ensureAnnotations().anchorAll();
  win.toggleTexcPanel = (force) => ensureAnnotations().togglePanel(force);
  win.toggleOutline = (force) => ensureOutline().toggle(force);
  // Un lien vers le web s'ouvre dans le navigateur : dans l'app, la page est un
  // cadre, où « target=_blank » ne mène nulle part.
  if (win.self !== win.top) doc.addEventListener("click", (event) => {
    const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>('a[target="_blank"]');
    if (!link || event.defaultPrevented || !/^https?:$/.test(link.protocol) || link.origin === win.location.origin) return;
    event.preventDefault();
    dependencies.postToHost({type: "atelier-open-url", url: link.href});
  });
  win.loadPdf = loadPdf;
  win.showMarker = (page, y) => ensurePdfSync().showMarker(page, y);
  win.synctexView = (silent) => ensurePdfSync().synctexView(silent);
  win.autoForwardSync = () => ensurePdfSync().autoForwardSync();
  win.jumpToLine = (line) => ensurePdfSync().jumpToLine(line);
  win.synctexEdit = (page, x, y) => ensurePdfSync().synctexEdit(page, x, y);
  win.requestView = () => ensurePdfSync().requestView();
  win.compile = compile;
  win.save = save;
  win.load = load;
  win.selPillShow = (from, to, text) => ensureSelectionPill().show(from, to, text);
  win.selHide = () => ensureSelectionPill().hide();
  win.selCancel = () => ensureSelectionPill().cancel();

  return {getEditor: () => editor, load, save, compile, diff};

  function configureNonTexCompatibility(): void {
    ["build", "documentModes", "popPdf", "reloadPdf"].forEach((id) => {
      const element = doc.getElementById(id) as HTMLElement | null;
      if (element) element.style.display = "none";
    });
    const right = doc.getElementById("right") as HTMLElement;
    const left = doc.getElementById("left") as HTMLElement;
    if (extension !== "md") {
      right.style.display = "none";
      left.style.width = "100%";
      left.style.borderRight = "none";
      return;
    }
    right.insertAdjacentHTML("beforeend", '<div id="mdprev" style="max-width:820px;margin:0 auto;padding:28px 32px;font-family:var(--ui-font,-apple-system,sans-serif);font-size:15px;line-height:1.65;color:var(--txt,#d6dae0)"></div>');
    const preview = doc.getElementById("mdprev") as HTMLElement;
    const render = (): void => {
      try { preview.innerHTML = dependencies.sanitizer.sanitize(dependencies.parser.parse(editor?.getValue() || "")); }
      catch { /* keep the last valid preview */ }
    };
    const applyMode = (mode: string): void => {
      win.localStorage.setItem("mdViewMode", mode);
      if (mode === "edit") {
        right.style.display = "none"; left.style.display = "flex"; left.style.width = "100%"; left.style.borderRight = "none";
      } else if (mode === "preview") {
        right.style.display = "block"; left.style.display = "none";
      } else {
        right.style.display = "block"; left.style.display = "flex"; left.style.width = "50%"; left.style.borderRight = "1px solid var(--border)";
      }
      doc.querySelectorAll<HTMLElement>("#mdModeSeg button").forEach((button) => button.classList.toggle("mdon", button.dataset.m === mode));
      if (editor) win.setTimeout(() => editor?.refresh(), 60);
    };
    const wrapGroup = doc.getElementById("wrapSel")?.closest(".grp");
    if (wrapGroup) {
      wrapGroup.insertAdjacentHTML("afterend", '<span class="sep editonly"></span><span class="grp editonly" id="mdModeSeg"><button data-m="edit" title="Édition seule">Édition</button><button data-m="split" title="Éditeur + aperçu">Split</button><button data-m="preview" title="Aperçu seul">Aperçu</button></span>');
      doc.querySelectorAll<HTMLElement>("#mdModeSeg button").forEach((button) => {
        button.onclick = () => applyMode(button.dataset.m || "edit");
      });
    }
    const initializeMarkdown = (): void => {
      if (!editor) { win.setTimeout(initializeMarkdown, 100); return; }
      let timer: number | null = null;
      editor.on("change", () => {
        if (timer !== null) win.clearTimeout(timer);
        timer = win.setTimeout(render, 300);
      });
      render();
      applyMode(win.localStorage.getItem("mdViewMode") || "edit");
    };
    win.setTimeout(initializeMarkdown, 0);
    if (win.self === win.top) return;
    const button = doc.createElement("button");
    button.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true" style="vertical-align:-3px"><path d="M14 8c0 3-2.7 5.2-6 5.2-.8 0-1.6-.1-2.3-.4L2.5 14l1-2.6C2.6 10.5 2 9.3 2 8c0-3 2.7-5.2 6-5.2S14 5 14 8z"/></svg>&nbsp; Ajouter au chat';
    // EDIT-14 : capsule au système (surface élevée sans bordure, 12 px, en français).
    button.style.cssText = "position:fixed;z-index:300;display:none;height:32px;box-sizing:border-box;padding:0 12px;border:0;border-radius:999px;background:var(--surface-overlay,var(--card2,#2c313a));color:var(--text-primary,var(--txt,#dadee3));font:400 12px/32px var(--ui-font);white-space:nowrap;cursor:pointer;box-shadow:var(--elevation-overlay,var(--elev,0 4px 16px rgba(0,0,0,.25)))";
    doc.body.appendChild(button);
    let selectedText = "";
    button.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!selectedText || !path) return;
      const words = selectedText.split(/\s+/).filter(Boolean);
      const flatten = (value: string): string => value.replace(/[#*_`>\[\]()!-]/g, "").replace(/\s+/g, " ");
      const source = editor?.getValue() || "";
      const sourceFlat = flatten(source);
      const first = sourceFlat.indexOf(flatten(words.slice(0, 4).join(" ")));
      const last = sourceFlat.indexOf(flatten(words.slice(-4).join(" ")), Math.max(0, first));
      const lineOf = (index: number): number => {
        let seen = 0;
        let line = 1;
        for (const sourceLine of source.split("\n")) {
          seen += flatten(sourceLine).length + 1;
          if (seen > index) return line;
          line += 1;
        }
        return line;
      };
      const fromLine = first >= 0 ? lineOf(first) : 0;
      const toLine = last >= 0 ? lineOf(last) : fromLine;
      const page = fromLine ? `L${fromLine}${toLine > fromLine ? `-${toLine}` : ""}` : "";
      void win.fetch("/quote", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({rel: path, page, text: selectedText, comment: "", direct: true, embed: true}),
      }).then((response) => response.json() as Promise<QuoteResponse>)
        .then((result) => { if (result.message) dependencies.postToHost({type: "atelier-add-to-chat", text: result.message}); })
        .catch(() => undefined);
      button.style.display = "none";
      win.getSelection()?.removeAllRanges();
    });
    right.addEventListener("mouseup", () => win.setTimeout(() => {
      const selection = win.getSelection();
      const text = selection ? String(selection).trim() : "";
      if (!text || !selection?.rangeCount) {
        button.style.display = "none";
        selectedText = "";
        return;
      }
      selectedText = text;
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      button.style.left = `${Math.max(8, rect.left + rect.width / 2 - 55)}px`;
      button.style.top = `${Math.max(8, rect.top - 42)}px`;
      button.style.display = "block";
    }, 0));
  }
}
