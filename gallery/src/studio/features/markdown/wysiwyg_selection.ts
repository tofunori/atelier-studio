import {createNoteEditor, createSelectionActions} from "../annotation_ui";
import {requestChatAttachment} from "../../core/chat_attach";

type MarkdownMark = {
  id: string;
  text: string;
  page: string;
  comment: string;
  kind: "comment" | "hl";
  color: string;
  occurrence?: number;
};

type SelectionSnapshot = {
  text: string;
  page: string;
  range: Range;
  rect: DOMRect;
  occurrence: number;
};

export interface MarkdownWysiwygSelectionOptions {
  path: string;
  getMarkdown(): string;
  document?: Document;
  window?: Window;
  postToHost?(payload: Record<string, unknown>): void;
}

export interface MarkdownWysiwygSelectionController {
  refresh(): void;
  destroy(): void;
}

const MARK_COLORS: Record<string, string> = {
  amber: "rgba(255,213,74,.40)",
  green: "rgba(120,220,140,.40)",
  blue: "rgba(120,170,255,.40)",
  red: "rgba(255,140,160,.40)",
};

export function markdownSelectionPage(source: string, selection: string, occurrence = 0): string {
  const compact = (value: string): string => value
    .replace(/[#*_`>\[\]()!-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const selected = compact(selection);
  if (!selected) return "";
  const lines = source.split("\n").map(compact);
  const flattened = lines.join(" ");
  const nthIndex = (needle: string): number => {
    let found = -1, from = 0;
    for (let match = 0; match <= occurrence; match += 1) {
      found = flattened.indexOf(needle, from);
      if (found < 0) return -1;
      from = found + Math.max(1, needle.length);
    }
    return found;
  };
  let index = nthIndex(selected);
  let matchedLength = selected.length;
  if (index < 0) {
    const firstWords = selected.split(" ").slice(0, 6).join(" ");
    index = nthIndex(firstWords);
    matchedLength = firstWords.length;
  }
  if (index < 0) return "";
  const lineAt = (position: number): number => {
    let offset = 0;
    for (let line = 0; line < lines.length; line += 1) {
      const end = offset + (lines[line]?.length || 0);
      if (position <= end) return line + 1;
      offset = end + 1;
    }
    return lines.length;
  };
  const from = lineAt(index);
  const to = lineAt(index + Math.max(0, matchedLength - 1));
  return `L${from}${to > from ? `-${to}` : ""}`;
}

function findRenderedRange(root: HTMLElement, text: string, occurrence: number, doc: Document): Range | null {
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let full = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node as Text);
    full += node.textContent || "";
  }
  let index = -1;
  for (let match = 0, from = 0; match <= occurrence; match += 1) {
    index = full.indexOf(text, from);
    if (index < 0) break;
    from = index + Math.max(1, text.length);
  }
  if (index < 0) return null;
  let startNode: Text | null = null, endNode: Text | null = null;
  let startOffset = 0, endOffset = 0, offset = 0;
  for (const node of nodes) {
    const length = node.data.length;
    if (!startNode && index <= offset + length) {
      startNode = node;
      startOffset = Math.max(0, index - offset);
    }
    if (index + text.length <= offset + length) {
      endNode = node;
      endOffset = Math.max(0, index + text.length - offset);
      break;
    }
    offset += length;
  }
  if (!startNode || !endNode) return null;
  const range = doc.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

export function createMarkdownWysiwygSelection(
  options: MarkdownWysiwygSelectionOptions,
): MarkdownWysiwygSelectionController {
  const doc = options.document || document;
  const win = options.window || window;
  const post = options.postToHost || ((payload) => win.__atelierPost?.(payload));
  const relation = `md-comments:${options.path}`;
  const actions = doc.createElement("div");
  actions.className = "markdown-selection-actions";
  actions.style.display = "none";
  const note = doc.createElement("div");
  note.className = "markdown-annotation-editor";
  note.style.display = "none";
  doc.body.append(actions, note);
  let selected: SelectionSnapshot | null = null;
  let destroyed = false;
  let quotePending = false;
  const quoteDeliveries = new WeakMap<SelectionSnapshot, {requestId: string; message?: string}>();
  type NoteDraft = {snapshot: SelectionSnapshot; mark?: MarkdownMark; saved: boolean;
    requestId?: string; pending: boolean};
  let noteDraft: NoteDraft | null = null;
  let marks: MarkdownMark[] = [];
  let refreshTimer: number | null = null;
  let captureTimer: number | null = null;
  let localMutation = 0;
  let loaded: Promise<boolean>;
  let saveQueue: Promise<boolean> = Promise.resolve(true);
  let mutationQueue: Promise<void> = Promise.resolve();

  const root = (selectedNode?: Node | null): HTMLElement | null => {
    const candidates = [
      doc.querySelector<HTMLElement>(".toastui-editor-ww-container .ProseMirror"),
      doc.querySelector<HTMLElement>(".toastui-editor-ww-container .toastui-editor-contents"),
      doc.querySelector<HTMLElement>(".toastui-editor-md-preview .toastui-editor-contents"),
    ].filter((candidate): candidate is HTMLElement => !!candidate);
    return (selectedNode ? candidates.find((candidate) => candidate.contains(selectedNode)) : null) ||
      candidates[0] || null;
  };
  const hide = (): void => { actions.style.display = "none"; };
  const sameRange = (left: Range, right: Range): boolean =>
    left.startContainer === right.startContainer && left.startOffset === right.startOffset &&
    left.endContainer === right.endContainer && left.endOffset === right.endOffset;
  const clearSelection = (snapshot?: SelectionSnapshot): void => {
    if (destroyed || (snapshot && selected !== snapshot)) return;
    // A new DOM selection can precede its debounced capture event.
    const current = win.getSelection();
    if (snapshot && current?.rangeCount && current.toString().trim() &&
      !sameRange(snapshot.range, current.getRangeAt(0))) return;
    hide();
    selected = null;
    current?.removeAllRanges();
  };
  const setQuoteBusy = (busy: boolean): void => {
    quotePending = busy;
    actions.setAttribute("aria-busy", String(busy));
    actions.querySelectorAll("button").forEach(button => { button.disabled = busy; });
  };
  const deliver = (requestId: string, payload: Record<string, unknown>): Promise<void> =>
    requestChatAttachment({window: win, requestId, payload, postToHost: (message) => {
      if (destroyed) throw new Error("Éditeur fermé");
      post(message);
    }});
  const place = (element: HTMLElement, rect: DOMRect): void => {
    element.style.display = element === note ? "block" : "flex";
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    element.style.left = `${Math.max(8, Math.min(win.innerWidth - width - 8, rect.left + rect.width / 2 - width / 2))}px`;
    const below = rect.bottom + 8, fits = below + height < win.innerHeight - 8;
    element.style.top = `${fits ? below : Math.max(8, rect.top - height - 8)}px`;
    element.dataset.side = fits ? "bottom" : "top";
  };
  /** Le passage reste allumé pendant qu'on écrit sa note : la sélection du
   *  navigateur s'éteint dès que le champ prend le clavier. */
  const paintDraft = (): void => {
    const registry = ((win as Window & {CSS?: typeof CSS & {highlights?: Map<string, unknown>}}).CSS)?.highlights;
    const HighlightClass = (win as Window & {Highlight?: new (...ranges: Range[]) => unknown}).Highlight;
    if (!registry || !HighlightClass) return;
    if (noteDraft) registry.set("markdown-note", new HighlightClass(noteDraft.snapshot.range));
    else registry.delete("markdown-note");
  };
  const closeNote = (): void => {
    note.style.display = "none";
    noteDraft = null;
    paintDraft();
  };
  const save = async (): Promise<boolean> => {
    if (!(await ensureLoaded())) return false;
    const body = JSON.stringify({rel: relation, annots: marks});
    const persist = async (): Promise<boolean> => {
      try {
        const response = await win.fetch("/pdfannot", {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          body,
        });
        const result = await response.json();
        return response.ok && !result.error;
      } catch { return false; }
    };
    saveQueue = saveQueue.then(persist, persist);
    return saveQueue;
  };
  const paint = (): void => {
    paintDraft();
    const highlightRegistry = ((win as Window & {CSS?: typeof CSS & {highlights?: Map<string, unknown>}}).CSS)?.highlights;
    const HighlightClass = (win as Window & {Highlight?: new (...ranges: Range[]) => unknown}).Highlight;
    const rendered = root();
    if (!highlightRegistry || !HighlightClass || !rendered) return;
    Object.keys(MARK_COLORS).forEach((color) => highlightRegistry.delete(`markdown-${color}`));
    for (const color of Object.keys(MARK_COLORS)) {
      const ranges = marks.filter((mark) => mark.color === color)
        .map((mark) => findRenderedRange(rendered, mark.text, mark.occurrence || 0, doc))
        .filter((range): range is Range => !!range);
      if (ranges.length) highlightRegistry.set(`markdown-${color}`, new HighlightClass(...ranges));
    }
  };
  const addMark = async (mark: MarkdownMark): Promise<boolean> => {
    let saved = false;
    mutationQueue = mutationQueue.then(async () => {
      if (!(await ensureLoaded())) return;
      localMutation += 1;
      const previous = marks.find(candidate => candidate.id === mark.id);
      marks = marks.filter(candidate => candidate.id !== mark.id);
      marks.push(mark);
      paint();
      saved = await save();
      if (!saved) {
        marks = marks.filter((candidate) => candidate.id !== mark.id);
        if (previous) marks.push(previous);
        paint();
      }
    });
    await mutationQueue;
    return saved;
  };
  const sendQuote = async (): Promise<void> => {
    const snapshot = selected;
    if (!snapshot || quotePending || destroyed) return;
    const delivery = quoteDeliveries.get(snapshot) || {requestId: win.crypto.randomUUID()};
    quoteDeliveries.set(snapshot, delivery);
    setQuoteBusy(true);
    status.textContent = "Ajout en cours…";
    try {
      if (!delivery.message) {
        const response = await win.fetch("/quote", {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          body: JSON.stringify({rel: options.path, page: snapshot.page, text: snapshot.text,
            comment: "", direct: true, embed: true}),
        });
        const result = await response.json();
        if (!response.ok || result?.error || !result?.message) throw new Error("Ajout impossible. Réessaie.");
        delivery.message = result.message;
      }
      await deliver(delivery.requestId, {type: "atelier-add-to-chat", text: delivery.message});
      clearSelection(snapshot);
    } catch (error) {
      if (!destroyed && selected === snapshot) {
        status.textContent = error instanceof Error ? error.message : "Ajout impossible. Réessaie.";
      }
    } finally {
      if (!destroyed) setQuoteBusy(false);
    }
  };
  const openNote = (draft: NoteDraft, value: string): void => {
    hide();
    noteDraft = draft;
    noteUI.busy(false);
    note.setAttribute("aria-busy", "false");
    noteUI.load(value, draft.saved);
    paintDraft();
    place(note, draft.snapshot.rect);
    noteUI.focus();
  };
  /** Un envoi ou une suppression qui échoue garde la boîte ouverte, et la
   *  rouvre si elle a été quittée entre-temps : rien d'écrit ne se perd. */
  const noteFailed = (draft: NoteDraft, value: string, error: unknown, fallback: string): void => {
    if (destroyed) return;
    if (!noteDraft) openNote(draft, value);
    if (noteDraft === draft) {
      noteUI.setKept(true); // la corbeille permet d'en sortir
      noteUI.status.textContent = error instanceof Error ? error.message : fallback;
    }
  };
  // Échap ou un clic à côté : ce qui est écrit est gardé, une note vide s'en va.
  const leaveNote = (): void => {
    if (!noteDraft) return;
    if (!noteDraft.pending && noteUI.input.value.trim()) void submitNote(noteUI.input.value, false);
    else closeNote();
  };
  const noteUI = createNoteEditor(note, {
    onKeep: (value) => { if (value.trim() || noteDraft?.mark) void submitNote(value, false); else leaveNote(); },
    onChat: (value) => { void submitNote(value, true); },
    onDelete: () => { void deleteNote(); },
    onDismiss: leaveNote,
  });
  const deleteNote = async (): Promise<void> => {
    const draft = noteDraft;
    if (!draft || draft.pending || destroyed) return;
    draft.pending = true;
    noteUI.busy(true);
    note.setAttribute("aria-busy", "true");
    noteUI.status.textContent = "";
    try {
      if (draft.mark) {
        let saved = false;
        mutationQueue = mutationQueue.then(async () => {
          const mark = marks.find(candidate => candidate.id === draft.mark!.id);
          if (!mark) { saved = true; return; }
          localMutation += 1;
          marks = marks.filter(candidate => candidate.id !== mark.id);
          paint();
          saved = await save();
          if (!saved) { marks.push(mark); paint(); }
        });
        await mutationQueue;
        if (!saved) throw new Error("Suppression non enregistrée. Réessaie.");
      }
      if (!destroyed && noteDraft === draft) {
        closeNote();
        clearSelection(draft.snapshot);
        if (win.getSelection()?.rangeCount) capture();
      }
    } catch (error) {
      noteFailed(draft, draft.mark?.comment || "", error, "Suppression impossible.");
    } finally {
      draft.pending = false;
      if (!destroyed && (!noteDraft || noteDraft === draft)) {
        noteUI.busy(false);
        note.setAttribute("aria-busy", "false");
      }
    }
  };
  /** `chat` : la note gardée va aussi dans la boîte du chat, sans partir. */
  const submitNote = async (value: string, chat: boolean): Promise<void> => {
    const draft = noteDraft;
    if (!draft || draft.pending || destroyed) return;
    const snapshot = draft.snapshot;
    const comment = value.trim();
    if (!draft.mark || draft.mark.comment !== comment) {
      draft.mark = {id: draft.mark?.id || win.crypto.randomUUID(), text: snapshot.text, page: snapshot.page,
        comment, kind: "comment", color: "amber", occurrence: snapshot.occurrence};
      draft.saved = false;
      draft.requestId = undefined;
    }
    draft.requestId ||= win.crypto.randomUUID();
    draft.pending = true;
    noteUI.busy(true);
    note.setAttribute("aria-busy", "true");
    noteUI.status.textContent = "";
    const mark = draft.mark;
    try {
      if (!draft.saved) draft.saved = await addMark(mark);
      if (!draft.saved) throw new Error("Enregistrement impossible.");
      if (chat) await deliver(draft.requestId, {type: "atelier-add-to-chat",
        text: `${options.path}${snapshot.page ? ` (${snapshot.page})` : ""} : « ${snapshot.text} »\nCommentaire : ${mark.comment || "(voir passage)"}`,
        pdfAnnotation: {rel: relation, id: mark.id}});
      if (!destroyed && noteDraft === draft) {
        closeNote();
        clearSelection(snapshot);
        // capture() is suspended while the note is open. A newer DOM selection
        // kept by clearSelection must regain its actions after the ACK.
        if (win.getSelection()?.rangeCount) capture();
      }
    } catch (error) {
      noteFailed(draft, comment, error, "Ajout impossible. Réessaie.");
    } finally {
      draft.pending = false;
      if (!destroyed && (!noteDraft || noteDraft === draft)) {
        noteUI.busy(false);
        note.setAttribute("aria-busy", "false");
      }
    }
  };
  createSelectionActions(actions, {
    onAdd: () => { void sendQuote(); },
    onAnnotate: () => {
      if (selected) openNote({snapshot: selected, saved: false, pending: false}, "");
    },
    onAsk: () => {
      if (!selected) return;
      post({type: "atelier-quick-ask", text: selected.text, path: options.path, page: selected.page});
      clearSelection();
    },
    onHighlight: (color) => {
      if (!selected) return;
      const snapshot = selected;
      void addMark({id: crypto.randomUUID(), text: snapshot.text, page: snapshot.page,
        comment: "", kind: "hl", color, occurrence: snapshot.occurrence}).then((saved) => {
          if (saved) clearSelection(snapshot);
          else if (!destroyed && selected === snapshot) status.textContent = "Surlignage non enregistré. Réessaie.";
        });
    },
    highlightColor: "amber",
  });
  const status = doc.createElement("span");
  status.className = "markdown-selection-status";
  status.setAttribute("role", "status");
  actions.append(status);
  const capture = (): void => {
    if (note.style.display !== "none") return;
    const selection = win.getSelection();
    const rendered = root(selection?.anchorNode);
    if (!selection?.rangeCount || !rendered || !selection.anchorNode || !rendered.contains(selection.anchorNode)) {
      hide();
      selected = null;
      return;
    }
    const text = selection.toString().trim();
    if (!text) { hide(); selected = null; return; }
    const range = selection.getRangeAt(0).cloneRange();
    const renderedPrefix = doc.createRange();
    renderedPrefix.selectNodeContents(rendered);
    renderedPrefix.setEnd(range.startContainer, range.startOffset);
    const prefix = renderedPrefix.toString();
    let occurrence = 0, match = prefix.indexOf(text);
    while (match >= 0) { occurrence += 1; match = prefix.indexOf(text, match + Math.max(1, text.length)); }
    if (!selected || selected.text !== text || !sameRange(selected.range, range)) {
      selected = {text, page: markdownSelectionPage(options.getMarkdown(), text, occurrence), range,
        rect: range.getBoundingClientRect(), occurrence};
      status.textContent = "";
    }
    place(actions, selected.rect);
  };
  const scheduleCapture = (event: Event): void => {
    const target = event.target as Node | null;
    if (target && (actions.contains(target) || note.contains(target))) return;
    // ToastUI/ProseMirror peut produire une longue rafale de selectionchange
    // pendant et juste après une sélection à la souris. Ces événements ne
    // doivent pas repousser indéfiniment capture(), ni remplacer le mouseup
    // final qui contient la sélection stable.
    if (event.type === "selectionchange" && captureTimer !== null) return;
    if (captureTimer !== null) win.clearTimeout(captureTimer);
    captureTimer = win.setTimeout(() => {
      captureTimer = null;
      capture();
    }, event.type === "selectionchange" ? 30 : 0);
  };
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") { hide(); leaveNote(); }
  };
  const onPointerDown = (event: Event): void => {
    if (!note.contains(event.target as Node | null)) leaveNote();
  };
  /** Un clic sur une note gardée la rouvre, pour la relire, la changer ou la
   *  supprimer. */
  const onClick = (event: Event): void => {
    const selection = win.getSelection();
    const rendered = root(event.target as Node | null);
    if (noteDraft || !selection?.isCollapsed || !selection.anchorNode || !rendered?.contains(event.target as Node | null)) return;
    for (const mark of marks) {
      if (mark.kind !== "comment") continue;
      const range = findRenderedRange(rendered, mark.text, mark.occurrence || 0, doc);
      if (!range?.isPointInRange(selection.anchorNode, selection.anchorOffset)) continue;
      openNote({snapshot: {text: mark.text, page: mark.page, range, rect: range.getBoundingClientRect(),
        occurrence: mark.occurrence || 0}, mark, saved: true, pending: false}, mark.comment);
      return;
    }
  };
  doc.addEventListener("mouseup", scheduleCapture, true);
  doc.addEventListener("keyup", scheduleCapture, true);
  doc.addEventListener("selectionchange", scheduleCapture);
  doc.addEventListener("keydown", onKeydown);
  doc.addEventListener("mousedown", onPointerDown, true);
  doc.addEventListener("click", onClick);
  const hydrate = (): Promise<boolean> => win.fetch(`/pdfannot?rel=${encodeURIComponent(relation)}`)
    .then((response) => {
      if (!response.ok) throw new Error("annotation load failed");
      return response.json();
    }).then((payload) => {
      if (localMutation === 0) marks = Array.isArray(payload.annots) ? payload.annots : [];
      paint();
      return true;
    }).catch(() => false);
  const ensureLoaded = async (): Promise<boolean> => {
    if (await loaded) return true;
    loaded = hydrate();
    return loaded;
  };
  loaded = hydrate();
  const consumed = (event: MessageEvent): void => {
    const data = event.data;
    const nonce = (win as Window & {__atelierNonce?: string}).__atelierNonce;
    if (event.source !== win.parent || data?.type !== "atelier-pdf-annotation-consumed" ||
      data.rel !== relation || data.nonce !== nonce) return;
    mutationQueue = mutationQueue.then(async () => {
      if (!(await ensureLoaded())) return;
      const removed = marks.find((mark) => mark.id === data.id);
      if (!removed) return;
      localMutation += 1;
      marks = marks.filter((mark) => mark.id !== data.id);
      paint();
      // Le chat a déjà consommé cette annotation. Même si la persistance
      // échoue, ne pas la remettre en mémoire : une sauvegarde suivante la
      // réintroduirait alors dans le fichier d'annotations.
      await save();
    });
  };
  win.addEventListener("message", consumed);
  return {
    refresh() {
      if (refreshTimer !== null) win.clearTimeout(refreshTimer);
      refreshTimer = win.setTimeout(paint, 200);
    },
    destroy() {
      destroyed = true;
      if (captureTimer !== null) win.clearTimeout(captureTimer);
      if (refreshTimer !== null) win.clearTimeout(refreshTimer);
      doc.removeEventListener("mouseup", scheduleCapture, true);
      doc.removeEventListener("keyup", scheduleCapture, true);
      doc.removeEventListener("selectionchange", scheduleCapture);
      doc.removeEventListener("keydown", onKeydown);
      doc.removeEventListener("mousedown", onPointerDown, true);
      doc.removeEventListener("click", onClick);
      win.removeEventListener("message", consumed);
      actions.remove(); note.remove();
    },
  };
}
