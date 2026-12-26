import {createCodeSelectionActions} from "../features/code/selection_actions";
import {createCsvViewController, type CsvToolkit} from "../features/code";
import {
  addRecentStudioFile,
  attachEditorSelection,
  createDiskMerge,
  createDocumentDisk,
  createDocumentSession,
  createDraftKeeper,
  formatDraftTime,
  createEditorWrapController,
  createStudioDiffController,
  installChatAttach,
  createStudioFilePicker,
  installStudioCommands,
  keys,
  type StudioDiffController,
  type StudioDiffFactoryOptions,
  type JsDiffLike,
  type StudioDiffJournal,
  type StudioEditor,
  type StudioEditorFactory,
  watchDisk,
} from "../core";

export interface CodeSurfaceDependencies {
  editorFactory: StudioEditorFactory;
  diffFactory(options: StudioDiffFactoryOptions): StudioDiffJournal;
  csvToolkit: CsvToolkit;
  document?: Document;
  window?: Window;
}

export interface CodeSurface {
  getEditor(): StudioEditor | null;
  load(): Promise<unknown>;
  save(): Promise<boolean>;
  diff: StudioDiffController;
}

export function bootstrapCodeSurface(dependencies: CodeSurfaceDependencies): CodeSurface {
  const doc = dependencies.document || document;
  const win = dependencies.window || window;
  const path = new URLSearchParams(win.location.search).get("path");
  const filename = path?.split("/").pop() || "(no file)";
  const extension = path?.split(".").pop() || "";
  const isCsv = extension.toLowerCase() === "csv";
  const state = doc.getElementById("state") as HTMLElement;
  (doc.getElementById("fname") as HTMLElement).textContent = filename;
  doc.title = path ? filename : "Editor";
  let editor: StudioEditor | null = null;
  let session: ReturnType<typeof createDocumentSession> | null = null;
  let opened = false; // fichier lu, brouillon de secours remis
  // EDIT-20 : un seul langage d'état — gris pour la routine (point de 6 px
  // pour « Modifié », « Enregistré » qui s'efface), couleur d'erreur pour
  // les échecs, jamais de vert ni de jaune.
  const FAILURE = /échec|impossible|refusé|arrêtée|injoignable|indisponible|non enregistré|a échoué|conflit/i;
  let fadeTimer: number | null = null;
  const at = (): string => new Date().toLocaleTimeString("fr-CA", {hour: "2-digit", minute: "2-digit"});
  const setState = (kind: string, message: string, fade = false): void => {
    if (fadeTimer !== null) { win.clearTimeout(fadeTimer); fadeTimer = null; }
    state.className = kind === "saved" && FAILURE.test(message) ? "conflict" : kind;
    state.textContent = keys(message);
    state.title = state.textContent;
    if (fade) fadeTimer = win.setTimeout(() => { state.classList.add("fade"); fadeTimer = null; }, 1500);
  };
  const wrap = createEditorWrapController({
    getEditor: () => editor,
    select: doc.getElementById("wrapSel") as HTMLSelectElement,
    customInput: doc.getElementById("wrapCustom") as HTMLInputElement,
    document: doc,
    window: win,
    storage: win.localStorage,
  });
  // « selection visible to Claude » (l'en-tête le promet) doit valoir aussi en
  // mode tableau : sans ça, sélectionner des lignes du CSV ne renseigne plus
  // ~/.claude/fig-selection.json.
  const postSelectionInfo = (payload: Record<string, unknown>): void => {
    void win.fetch("/selinfo", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(payload),
    }).catch(() => undefined);
  };
  const csv = createCsvViewController({
    enabled: isCsv,
    getEditor: () => editor,
    wrap,
    toolkit: dependencies.csvToolkit,
    onSelection: (selection) => postSelectionInfo({
      lines: selection.lines,
      words: selection.words,
      text: selection.text,
      rel: path,
      name: filename,
      page: `L${selection.from.line + 1}-${selection.to.line + 1}`,
    }),
    onSelectionCleared: () => postSelectionInfo({lines: 0, words: 0}),
    document: doc,
    window: win,
    storage: win.localStorage,
  });
  const postToHost = (payload: Record<string, unknown>): void =>
    (win as Window & {__atelierPost?(p: Record<string, unknown>): void}).__atelierPost?.(payload);
  // Ce qui s'enregistre est toujours le document, même pendant que l'éditeur
  // en montre une vieille version.
  const documentText = (): string => diff.documentText() ?? "";
  // Brouillon de secours : le tampon modifié survit au démontage de l'iframe
  // et revient, modifié, à la réouverture (audit 2026-10-18, problème 1).
  const drafts = createDraftKeeper({
    path,
    getText: documentText,
    getBase: () => ({text: session?.state.baseline ?? null, mtime: session?.state.mtime ?? 0, revision: session?.state.revision}),
    onFailure: (message) => setState("conflict", message),
    isDirty: () => Boolean(session?.state.dirty),
    pendingWrite: () => session?.pendingWrite() ?? null,
    save: () => save(),
    postToHost,
    window: win,
  });
  const ensureSession = (): ReturnType<typeof createDocumentSession> => {
    if (session) return session;
    if (!path) throw new Error("No file path");
    session = createDocumentSession({
      ...createDocumentDisk(path, (input, init) => win.fetch(input, init)),
      getText: documentText,
      busy: () => diff.isBusy() || Boolean(editor?.isSelecting?.()),
      applyText: (text) => {
        if (editor) editor.setValue(text);
        else initializeEditor(text);
      },
      // Un tampon modifié n'est jamais remplacé : le changement disque s'y
      // fusionne, ou le conflit est signalé (audit 2026-10-18, problème 4 —
      // avant, « always » rechargeait toutes les 2 s par-dessus les retouches).
      externalReload: "when-clean",
      merge: createDiskMerge(() => (win as Window & {Diff?: JsDiffLike}).Diff, path),
      conflictPolicy: "merge",
      onDraftBaseChange: drafts.baseChanged,
      onDirtyChange: (dirty) => drafts.setDirty(dirty),
      onEvent: (event) => {
        if (event.kind === "loaded") {
          addRecentStudioFile(path, win.localStorage);
          wrap.refresh();
          csv.activate();
          setState("saved", "");
        } else if (event.kind === "saved") {
          // Des mots tapés pendant l'écriture restent à enregistrer.
          if (session!.state.dirty) setState("dirty", "Modifié");
          else setState("saved", `Enregistré à ${at()}`, true);
          if (event.previousText !== null && event.previousText !== event.snapshot.text) {
            diff.push(event.previousText, event.snapshot.text, {source: "user-save", status: "applied"});
          }
        } else if (event.kind === "external-reload") {
          setState("saved", `Version de l'agent rechargée à ${at()}`);
          if (event.previousText !== event.snapshot.text) {
            diff.push(event.previousText, event.snapshot.text, {source: "external-reload", status: "applied"});
          }
          csv.onDocumentChanged();
        } else if (event.kind === "external-merge") {
          setState("dirty", "Version de l'agent fusionnée avec tes retouches");
          if (event.previousText !== event.text) {
            diff.push(event.previousText, event.text, {source: "external-merge", status: "applied"});
          }
          csv.onDocumentChanged();
        } else if (event.kind === "conflict") {
          // La version de l'agent entre dans l'historique, le tampon reste.
          if (event.snapshot && event.previousText != null && event.previousText !== event.snapshot.text) {
            diff.push(event.previousText, event.snapshot.text, {source: "external-conflict", status: "applied"});
          }
          setState("conflict", event.message);
        } else if (event.kind === "error") {
          setState("conflict", event.message);
          // Le bandeau étroit tronque les consignes de récupération.
          if (!editor) {
            const notice = doc.createElement("p");
            notice.setAttribute("role", "alert");
            notice.textContent = event.message;
            doc.getElementById("ed")?.replaceChildren(notice);
          }
        }
      },
    });
    return session;
  };
  const initializeEditor = (text: string): StudioEditor => {
    if (editor) return editor;
    let resizeTimer: number | null = null;
    win.addEventListener("resize", () => {
      if (resizeTimer !== null) win.clearTimeout(resizeTimer);
      resizeTimer = win.setTimeout(() => editor?.refresh(), 120);
    });
    const parent = doc.getElementById("ed") as HTMLElement;
    parent.querySelector('[role="alert"]')?.remove();
    editor = dependencies.editorFactory.createEditor({
      parent,
      value: text,
      ext: extension,
      wrap: true,
      readOnly: false,
      defaultEngine: "cm6",
    });
    (win as Window & {cm?: StudioEditor}).cm = editor;
    editor.on("change", (...args: unknown[]) => {
      const change = args[1] as {origin?: string} | undefined;
      if (change?.origin !== "setValue") {
        ensureSession().markDirty();
        drafts.noteChange();
        setState("dirty", "Modifié");
      }
    });
    const selectionActions = createCodeSelectionActions(editor, path || "", doc, win);
    const selectionBridge = attachEditorSelection({
      onSelection: selectionActions.show,
      onEmpty: selectionActions.hide,
      editor,
      buildPayload: (selection) => ({
        lines: selection.lines,
        words: selection.words,
        text: selection.text,
        rel: path,
        name: filename,
        page: `L${selection.from.line + 1}-${selection.to.line + 1}`,
      }),
      hostWindow: win,
      fetchImpl: win.fetch.bind(win),
      liveContext: {path, kind: "code", postToHost},
    });
    (win as Window & {codeSelectionBridge?: unknown}).codeSelectionBridge = selectionBridge;
    return editor;
  };
  installChatAttach({
    button: doc.getElementById("chatAdd"),
    path,
    // L'éditeur de code n'a pas de dépendance postToHost : il parle à l'app par
    // le pont d'hôte installé au bootstrap, comme ses actions de sélection.
    postToHost,
    notify: (message, kind) => setState(kind === "error" ? "conflict" : "saved", message),
    window: win,
  });
  const diff = createStudioDiffController({
    factory: dependencies.diffFactory,
    getEditor: () => editor,
    getSaved: () => opened ? session?.state.baseline ?? null : null,
    isDirty: () => Boolean(session?.state.dirty),
    path,
    notify: (message) => setState("saved", message),
    restoreText: async (text) => {
      if (!path || !await ensureSession().replace(text)) return false;
      setState("saved", "version restaurée");
      return true;
    },
    document: doc,
    window: win,
  });
  (win as Window & {__dv?: StudioDiffController}).__dv = diff;
  const save = async (): Promise<boolean> => editor ? ensureSession().save() : false;
  installStudioCommands({
    getEditor: () => editor,
    document: doc,
    save,
    escape: () => {
      if (editor) editor.setCursor(editor.getCursor());
      win._clMark?.clear();
      win._clMark = null;
      void win.fetch("/selinfo", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({lines: 0, words: 0}),
      }).catch(() => undefined);
    },
  });
  createStudioFilePicker({
    currentPath: path,
    picker: doc.getElementById("picker") as HTMLElement,
    pathLabel: doc.getElementById("pickerPath") as HTMLElement,
    list: doc.getElementById("pickerList") as HTMLElement,
    openButton: doc.getElementById("openFile"),
    document: doc,
    window: win,
    storage: win.localStorage,
  });
  watchDisk(win, () => { if (editor) void ensureSession().pollOnce(); });
  const load = async (): Promise<unknown> => {
    if (!path) return null;
    const snapshot = await ensureSession().load();
    const restored = await drafts.restore((draft) => ensureSession().adoptDraft(draft));
    if (restored.outcome !== "none") {
      const when = formatDraftTime(restored.savedAt);
      const since = when ? ` du ${when}` : "";
      setState(restored.outcome === "conflict" ? "conflict" : "dirty", restored.outcome === "conflict"
        ? `brouillon non enregistré${since} restauré — le fichier a changé depuis au même endroit, ⌘S signalera le conflit`
        : `brouillon non enregistré${since} restauré — ⌘S pour l'enregistrer`);
      csv.onDocumentChanged();
    }
    opened = true;
    return snapshot;
  };
  void load().catch(() => undefined); // l'échec s'affiche par l'événement « error »
  return {getEditor: () => editor, load, save, diff};
}
