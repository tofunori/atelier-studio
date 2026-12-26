import { t } from "./i18n";

// Documents ouverts dans un éditeur de l'atelier (LaTeX, Markdown, code, SVG) dont
// le tampon n'est pas enregistré. L'état « modifié » vit dans l'iframe de
// l'éditeur ; il est publié ici par postMessage (`atelier-dirty`) pour que
// l'app demande confirmation avant de fermer l'onglet ou de quitter (audit du
// 2026-10-18, problème 1). Store de module : il survit au démontage
// d'AtelierPane (vue chat seule, changement de projet) — l'onglet existe
// toujours et son brouillon de secours attend sur le serveur galerie.

export interface UnsavedDocument {
  tabId: string;
  title: string;
  /** Chemin publié par l'éditeur (paramètre `path` ou `file` de son URL). */
  path: string;
  /** URL de l'iframe : origine du serveur galerie qui garde le brouillon. */
  url: string;
}

export type DiscardKind = "close" | "quit";

export interface DiscardRequest {
  kind: DiscardKind;
  documents: UnsavedDocument[];
  /** L'éditeur est là pour enregistrer : le dialogue le propose d'abord. */
  onSave?: () => void;
}

const entries = new Map<string, UnsavedDocument>();
const listeners = new Set<() => void>();
let pendingRequest: (DiscardRequest & { resolve: (ok: boolean) => void }) | null = null;
const requestListeners = new Set<(request: DiscardRequest | null) => void>();

function notify() {
  for (const listener of [...listeners]) {
    try { listener(); } catch { /* un abonné ne casse pas les autres */ }
  }
}

// Quitter et redémarrer après une mise à jour doivent s'exclure. Retenir
// aussi la fermeture native pendant le dernier aller-retour, même si Word
// vient d'annoncer « propre » avant l'accusé de synchronisation.
let exiting = false;
export function documentExitInProgress(): boolean {
  return exiting;
}

export function beginDocumentExit(): (() => void) | null {
  if (exiting) return null;
  exiting = true;
  const body = document.body;
  const locked = !body.hasAttribute("inert");
  if (locked) body.setAttribute("inert", "");
  notify();
  return () => {
    if (locked) body.removeAttribute("inert");
    exiting = false;
    notify();
  };
}

export function setDocumentUnsaved(document: UnsavedDocument, unsaved: boolean): void {
  const current = entries.get(document.tabId);
  if (unsaved) {
    if (current && current.title === document.title && current.path === document.path && current.url === document.url) return;
    entries.set(document.tabId, document);
  } else {
    if (!current) return;
    entries.delete(document.tabId);
  }
  notify();
}

export function isDocumentUnsaved(tabId: string): boolean {
  return entries.has(tabId);
}

export function unsavedDocument(tabId: string): UnsavedDocument | null {
  return entries.get(tabId) ?? null;
}

export function unsavedDocuments(): UnsavedDocument[] {
  return [...entries.values()];
}

/** Oublie les documents dont l'onglet n'existe plus. */
export function pruneUnsavedDocuments(liveTabIds: ReadonlySet<string>): void {
  let changed = false;
  for (const tabId of [...entries.keys()]) {
    if (liveTabIds.has(tabId)) continue;
    entries.delete(tabId);
    changed = true;
  }
  if (changed) notify();
}

export function subscribeUnsavedDocuments(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Demande confirmation (dialogue monté par UnsavedDocumentsGuard). Une
 * seconde demande pendant qu'une première est ouverte la remplace : la
 * première est refusée. « Enregistrer » (`onSave`) refuse aussi l'abandon :
 * la suite appartient à l'appelant. */
export function confirmDiscard(kind: DiscardKind, documents: UnsavedDocument[], onSave?: () => void): Promise<boolean> {
  // Word synchronise directement le document. Il ne propose pas d'abandon
  // de brouillon, mais participe à la validation obligatoire avant sortie.
  if (kind === "quit") documents = documents.filter((doc) => !isWordEditor(doc.url));
  if (!documents.length) return Promise.resolve(true);
  if (!requestListeners.size) return Promise.resolve(false); // aucun dialogue : ne jamais jeter en silence
  pendingRequest?.resolve(false);
  return new Promise<boolean>((resolve) => {
    const request = { kind, documents, onSave };
    pendingRequest = { ...request, resolve };
    for (const listener of [...requestListeners]) listener(request);
  });
}

export function answerDiscard(ok: boolean): void {
  const request = pendingRequest;
  pendingRequest = null;
  for (const listener of [...requestListeners]) listener(null);
  request?.resolve(ok);
}

export function subscribeDiscardRequests(listener: (request: DiscardRequest | null) => void): () => void {
  requestListeners.add(listener);
  if (pendingRequest) {
    const { kind, documents, onSave } = pendingRequest;
    listener({ kind, documents, onSave });
  }
  return () => { requestListeners.delete(listener); };
}

/** Pour les tests : remet le store à zéro. */
export function resetUnsavedDocumentsForTests(): void {
  entries.clear();
  pendingRequest = null;
  listeners.clear();
  requestListeners.clear();
}

const EDITOR_PAGES = /\/\.fig_thumbs\/(?:latex_studio|code_editor|md_studio|md_viewer|svg_viewer|docx_studio)\.html$/;

/** Serveur et chemin du brouillon de secours d'un onglet d'éditeur. */
export function editorDraftTarget(url: string): { origin: string; path: string } | null {
  try {
    const parsed = new URL(url);
    if (!EDITOR_PAGES.test(parsed.pathname)) return null;
    const path = parsed.searchParams.get("path") ?? parsed.searchParams.get("file");   // l'éditeur SVG dit `file`
    return path ? { origin: parsed.origin, path } : null;
  } catch {
    return null;
  }
}

export function isWordEditor(url: string): boolean {
  return !!editorDraftTarget(url) && new URL(url).pathname.endsWith("/.fig_thumbs/docx_studio.html");
}

const IGNORED_FOR_IDENTITY = new Set(["line"]);

/** Deux URLs d'onglet qui ne diffèrent que par `line` désignent le même
 * document : recibler la ligne ne doit pas recharger l'iframe (le tampon non
 * enregistré serait jeté). Renvoie la ligne demandée par `next` ("" si
 * aucune), ou null si un rechargement est nécessaire. */
export function lineOnlyChange(previous: string, next: string): string | null {
  if (previous === next) return null;
  try {
    const a = new URL(previous);
    const b = new URL(next);
    if (a.origin !== b.origin || a.pathname !== b.pathname || a.hash !== b.hash) return null;
    const keys = new Set([...a.searchParams.keys(), ...b.searchParams.keys()]);
    for (const key of keys) {
      if (IGNORED_FOR_IDENTITY.has(key)) continue;
      const left = a.searchParams.getAll(key);
      const right = b.searchParams.getAll(key);
      if (left.length !== right.length || left.some((value, index) => value !== right[index])) return null;
    }
    return b.searchParams.get("line") ?? "";
  } catch {
    return null;
  }
}

/** Source réellement chargée dans l'iframe d'un onglet de document, et
 * dernière URL demandée par l'app. Elles ne diffèrent que par `line` tant
 * qu'aucun rechargement n'a été nécessaire. `pendingSrc` : rechargement
 * retenu le temps que l'éditeur écrive son brouillon. */
export interface FrameSource {
  src: string;
  url: string;
  pendingSrc?: string;
}

export interface FrameSourceUpdate {
  source: FrameSource;
  /** Ligne à révéler par message (`atelier-goto-line`), sans rechargement. */
  gotoLine: string | null;
  /** L'iframe doit charger une nouvelle page. */
  reload: boolean;
}

/** Décide comment une nouvelle URL d'onglet atteint son iframe.
 * `loaded` : l'iframe a fini de charger (sinon un message serait perdu et il
 * n'y a encore aucun tampon à protéger : on recharge). */
export function reconcileFrameSource(previous: FrameSource | undefined, url: string, loaded = true): FrameSourceUpdate {
  if (!previous) return { source: { src: url, url }, gotoLine: null, reload: false };
  if (previous.pendingSrc !== undefined) {
    return { source: { src: previous.src, url, pendingSrc: url }, gotoLine: null, reload: false };
  }
  if (previous.url === url) return { source: previous, gotoLine: null, reload: false };
  const line = lineOnlyChange(previous.url, url);
  if (line !== null && loaded) {
    return { source: { src: previous.src, url }, gotoLine: line || null, reload: false };
  }
  return { source: { src: url, url }, gotoLine: null, reload: true };
}

export interface FrameReply {
  ok: boolean;
  status?: number;
}

export function draftFailureMessage(name: string, status?: number): string {
  return t(status === 413 ? "unsaved.draft-too-large" : "unsaved.draft-failed", { name });
}

/** L'accusé doit être explicite et répondre à cette demande. Une réponse
 * tardive de la même iframe ne valide jamais une tentative ultérieure. */
export function requestFrame(
  frame: HTMLIFrameElement,
  type: string,
  ackType: string,
  timeoutMs = 5_000,
  win: Window = window,
): Promise<FrameReply> {
  const target = frame.contentWindow;
  const src = frame.src;
  const editor = editorDraftTarget(src);
  if (!target || !editor) return Promise.resolve({ ok: false });
  const nonce = new URLSearchParams(new URL(src).hash.slice(1)).get("atelier_nonce");
  const requestId = crypto.randomUUID();
  return new Promise<FrameReply>((resolve) => {
    const finish = (reply: FrameReply) => {
      win.removeEventListener("message", onMessage);
      win.clearTimeout(timer);
      resolve(reply);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== target || event.origin !== editor.origin || frame.contentWindow !== target) return;
      const data = event.data;
      if (data?.type !== ackType || data.requestId !== requestId || (nonce && data.nonce !== nonce)) return;
      finish({ ok: frame.src === src && data.ok === true, status: data.status });
    };
    const timer = win.setTimeout(() => finish({ ok: false }), timeoutMs);
    win.addEventListener("message", onMessage);
    try { target.postMessage({ type, requestId }, editor.origin); } catch { finish({ ok: false }); }
  });
}

/** Ne promettre la reprise que si chaque document modifié a confirmé son
 * brouillon. Un éditeur démonté ne peut pas confirmer son dernier tampon. */
export async function flushUnsavedFrames(root: ParentNode = document, timeoutMs = 5_000): Promise<string | null> {
  const frames = [...root.querySelectorAll<HTMLIFrameElement>("iframe.atelier[data-atelier-tab]")];
  const byTab = new Map(frames.map((frame) => [frame.dataset.atelierTab, frame]));
  const targets = unsavedDocuments().map((doc) => {
    const frame = byTab.get(doc.tabId);
    return { doc, frame, src: frame?.src, target: frame?.contentWindow, invalidated: false };
  });
  // Un onglet déjà modifié ne republie pas « dirty » à chaque frappe. Si le
  // tampon change après son accusé pendant qu'un autre éditeur répond, celui-ci
  // ne suffit plus à autoriser la fermeture de tous les onglets.
  const onMessage = (event: MessageEvent) => {
    if (event.data?.type !== "atelier-draft-invalidated") return;
    const item = targets.find(({ target }) => target && target === event.source);
    if (!item?.src || editorDraftTarget(item.src)?.origin !== event.origin) return;
    const nonce = new URLSearchParams(new URL(item.src).hash.slice(1)).get("atelier_nonce");
    if (nonce && event.data.nonce !== nonce) return;
    item.invalidated = true;
  };
  window.addEventListener("message", onMessage);
  try {
    const replies = await Promise.all(targets.map(({ frame }): Promise<FrameReply> => frame
      ? requestFrame(frame, "atelier-flush-draft", "atelier-draft-flushed", timeoutMs)
      : Promise.resolve({ ok: false })));
    const remaining = new Set(unsavedDocuments());
    for (const [index, item] of targets.entries()) {
      const reply = replies[index];
      const confirmed = reply?.ok && !item.invalidated && item.frame
        && item.frame.src === item.src && item.target === item.frame.contentWindow;
      // Word peut publier « propre » avant la réponse de /docx/flush.
      // Exiger les deux, même si l'entrée a déjà quitté la liste.
      if (isWordEditor(item.doc.url) && (!confirmed || isDocumentUnsaved(item.doc.tabId))) {
        return t("unsaved.save-failed", { name: item.doc.title });
      }
      if (remaining.delete(item.doc) && !confirmed) return draftFailureMessage(item.doc.title, reply?.status);
    }
    // Document apparu ou remplacé depuis l'envoi des demandes.
    const [late] = remaining;
    return late ? draftFailureMessage(late.title) : null;
  } finally {
    window.removeEventListener("message", onMessage);
  }
}
