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
  /** Document rendu par l'app elle-même (cahier Jupyter) : ni iframe ni
   * brouillon. Remet la saisie en cours au moteur, qui garde le reste. */
  flush?: () => Promise<boolean>;
}

/** `force-quit` : quitter alors que la sauvegarde de ces documents n'a pas pu
 * être confirmée. */
export type DiscardKind = "close" | "quit" | "force-quit";

export interface DiscardRequest {
  kind: DiscardKind;
  documents: UnsavedDocument[];
  /** L'éditeur est là pour enregistrer : le dialogue le propose d'abord. */
  onSave?: () => void;
}

const entries = new Map<string, UnsavedDocument>();
// Un éditeur peut déjà recevoir des frappes alors que son premier message
// « modifié » est encore en transit. Sa présence retient la fermeture native,
// sans pour autant le présenter comme un document modifié dans le dialogue.
const readyEditors = new Map<string, { frame: HTMLIFrameElement; doc: UnsavedDocument }>();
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
  // Un téléchargement peut finir pendant le dialogue d’un onglet. Ne pas
  // rendre le dialogue inerte ni passer outre la décision encore attendue.
  if (exiting || pendingRequest) return null;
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
    if (current && current.title === document.title && current.path === document.path
      && current.url === document.url && current.flush === document.flush) return;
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

export function nativeExitGuardCount(): number {
  return Math.max(exiting || readyEditors.size ? 1 : 0, entries.size);
}

/** Ref React stable. Un démontage ne garde ni la fenêtre ni une inscription
 * qui ferait interroger un autre document ayant repris le même onglet. */
export function trackDocumentFrame(frame: HTMLIFrameElement | null) {
  const tabId = frame?.dataset.atelierTab;
  if (!frame || !tabId) return;
  return () => {
    if (readyEditors.get(tabId)?.frame !== frame) return;
    readyEditors.delete(tabId);
    notify();
  };
}

export function editorIsReady(tabId: string, src: string): boolean {
  return readyEditors.get(tabId)?.doc.url === src;
}

export function markEditorReady(frame: HTMLIFrameElement, doc: UnsavedDocument): void {
  if (frame.dataset.atelierTab !== doc.tabId || !matchesEditor(doc, frame.src)) return;
  if (readyEditors.get(doc.tabId)?.frame === frame && editorIsReady(doc.tabId, frame.src)) return;
  readyEditors.set(doc.tabId, { frame, doc });
  notify();
}

/** Un load seul ne prouve rien (404, lecteur sans éditeur). Si l'annonce
 * initiale a précédé l'écoute de l'hôte, en demander une autre, sans écrire. */
export function queryEditor(frame: HTMLIFrameElement): void {
  const tabId = frame.dataset.atelierTab;
  if (!tabId) return;
  const previous = readyEditors.get(tabId);
  if (previous?.frame === frame) {
    if (previous.doc.url === frame.src) return;
    readyEditors.delete(tabId);
    notify();
  }
  const target = editorDraftTarget(frame.src);
  if (!target) return;
  try { frame.contentWindow?.postMessage({ type: "atelier-query-editor" }, target.origin); } catch { /* cadre démonté */ }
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
  readyEditors.clear();
  pendingRequest = null;
  listeners.clear();
  requestListeners.clear();
}

const EDITOR_PAGES = /^\/\.fig_thumbs\/(?:latex_studio|code_editor|md_studio|md_viewer|svg_viewer|docx_studio)\.html$/;

/** Serveur et chemin du brouillon de secours d'un onglet d'éditeur. */
export function editorDraftTarget(url: string): { origin: string; path: string } | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
      || !EDITOR_PAGES.test(parsed.pathname) || parsed.searchParams.get("mode") === "pdf") return null;
    const path = parsed.searchParams.get("path") ?? parsed.searchParams.get("file");   // l'éditeur SVG dit `file`
    return path ? { origin: parsed.origin, path } : null;
  } catch {
    return null;
  }
}

function matchesEditor(doc: UnsavedDocument, src: string): boolean {
  const expected = editorDraftTarget(doc.url);
  if (!expected || (doc.path && doc.path !== expected.path)) return false;
  if (src === doc.url) return true;
  const current = editorDraftTarget(src);
  return !!current && expected.origin === current.origin && expected.path === current.path
    && new URL(doc.url).pathname === new URL(src).pathname;
}

export function isWordEditor(url: string): boolean {
  return !!editorDraftTarget(url) && new URL(url).pathname.endsWith("/.fig_thumbs/docx_studio.html");
}

/** Ce que `next` demande par `aim` ("" si rien), quand les deux URLs d'onglet
 * ne diffèrent que par là ; null si un rechargement est nécessaire. */
function aimedChange(previous: string, next: string, aim: string, ignored: ReadonlySet<string>): string | null {
  if (previous === next) return null;
  try {
    const a = new URL(previous);
    const b = new URL(next);
    if (a.origin !== b.origin || a.pathname !== b.pathname || a.hash !== b.hash) return null;
    const keys = new Set([...a.searchParams.keys(), ...b.searchParams.keys()]);
    for (const key of keys) {
      if (ignored.has(key)) continue;
      const left = a.searchParams.getAll(key);
      const right = b.searchParams.getAll(key);
      if (left.length !== right.length || left.some((value, index) => value !== right[index])) return null;
    }
    return b.searchParams.get(aim) ?? "";
  } catch {
    return null;
  }
}

const LINE = new Set(["line"]);

/** Deux URLs d'onglet qui ne diffèrent que par `line` désignent le même
 * document : recibler la ligne ne doit pas recharger l'iframe (le tampon non
 * enregistré serait jeté). Renvoie la ligne demandée par `next` ("" si
 * aucune), ou null si un rechargement est nécessaire. */
export function lineOnlyChange(previous: string, next: string): string | null {
  return aimedChange(previous, next, "line", LINE);
}

const ANNOT = new Set(["annot"]), ANNOT_AND_PAGE = new Set(["annot", "page"]);

/** De même pour un passage annoté d'un PDF déjà ouvert : le lecteur y va sans
 * se recharger. L'annotation a sa page : celle d'avant ne compte plus. */
export function annotOnlyChange(previous: string, next: string): string | null {
  return aimedChange(previous, next, "annot", /[?&]annot=/.test(next) ? ANNOT_AND_PAGE : ANNOT);
}

/** Source réellement chargée dans l'iframe d'un onglet de document, et
 * dernière URL demandée par l'app. Elles ne diffèrent que par la cible tant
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
  /** Annotation d'un PDF à montrer de même (`atelier-pdf-passage`). */
  showAnnot?: string;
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
  const annot = annotOnlyChange(previous.url, url);
  if (annot !== null && loaded) {
    return { source: { src: previous.src, url }, gotoLine: null, ...(annot ? { showAnnot: annot } : {}), reload: false };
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
  const doc = entries.get(frame.dataset?.atelierTab ?? "");
  if (!target || !editor || (doc && !matchesEditor(doc, src))) return Promise.resolve({ ok: false });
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
      finish({ ok: frame.src === src && data.ok === true && (data.path === undefined || data.path === editor.path), status: data.status });
    };
    const timer = win.setTimeout(() => finish({ ok: false }), timeoutMs);
    win.addEventListener("message", onMessage);
    try { target.postMessage({ type, requestId }, editor.origin); } catch { finish({ ok: false }); }
  });
}

/** Éditeur démonté (chat seul, autre projet) : son tampon est parti avec son
 * iframe, après une dernière écriture. Il ne reste à protéger que la copie du
 * serveur galerie : retenir la sortie quand elle y est ne sauverait rien. */
async function confirmOnServer(doc: UnsavedDocument, timeoutMs: number): Promise<FrameReply> {
  const target = editorDraftTarget(doc.url);
  if (!target) return { ok: false };
  const word = isWordEditor(doc.url);
  // `AbortSignal.timeout` manque au WebKit de macOS 12.
  const stop = new AbortController();
  const timer = window.setTimeout(() => stop.abort(), timeoutMs);
  try {
    const response = await fetch(target.origin + (word ? "/docx/flush" : `/draft?path=${encodeURIComponent(target.path)}`), {
      cache: "no-store",
      signal: stop.signal,
      ...(word && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: target.path }) }),
    });
    const body = await response.json();
    const kept = word ? body?.pending === 0 : typeof body?.draft?.text === "string";
    return { ok: response.ok && body?.ok === true && kept, status: response.status };
  } catch {
    return { ok: false };
  } finally {
    window.clearTimeout(timer);
  }
}

async function flushHosted(flush: () => Promise<boolean>, timeoutMs: number): Promise<FrameReply> {
  let timer = 0;
  const late = new Promise<boolean>((resolve) => { timer = window.setTimeout(() => resolve(false), timeoutMs); });
  try {
    return { ok: await Promise.race([flush(), late]) };
  } catch {
    return { ok: false };
  } finally {
    window.clearTimeout(timer);
  }
}

export interface UnconfirmedDocument {
  document: UnsavedDocument;
  message: string;
}

/** Premier motif de `unconfirmedDocuments`, ou null si tout est gardé. */
export async function flushUnsavedFrames(root?: ParentNode, timeoutMs?: number): Promise<string | null> {
  return (await unconfirmedDocuments(root, timeoutMs))[0]?.message ?? null;
}

/** Ne promettre la reprise que si chaque document modifié a confirmé son
 * brouillon : par son éditeur s'il est monté, par le serveur sinon. */
export async function unconfirmedDocuments(root: ParentNode = document, timeoutMs = 5_000): Promise<UnconfirmedDocument[]> {
  const frames = [...root.querySelectorAll<HTMLIFrameElement>("iframe.atelier[data-atelier-tab]")];
  const byTab = new Map(frames.map((frame) => [frame.dataset.atelierTab, frame]));
  // Le premier contrôle avant téléchargement ne dérange pas les éditeurs
  // propres. La barrière finale de sortie interroge aussi les éditeurs prêts.
  const ready = new Map(exiting ? readyEditors : undefined);
  const documents = new Map(entries);
  for (const [id, { doc }] of ready) if (!documents.has(id)) documents.set(id, doc);
  const targets = [...documents.values()].map((doc) => {
    const frame = byTab.get(doc.tabId);
    const registration = ready.get(doc.tabId);
    return { doc, frame, registration, wasDirty: entries.has(doc.tabId), detached: !frame && !registration,
      src: frame?.src, target: frame?.contentWindow, invalidated: false };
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
    const replies = await Promise.all(targets.map(({ frame, doc, registration, detached }): Promise<FrameReply> =>
      doc.flush ? flushHosted(doc.flush, timeoutMs) : detached ? confirmOnServer(doc, timeoutMs) : frame
      && matchesEditor(doc, frame.src) && (!registration || (registration.frame === frame && registration.doc.url === frame.src))
      ? requestFrame(frame, "atelier-flush-draft", "atelier-draft-flushed", timeoutMs)
      : Promise.resolve({ ok: false })));
    const remaining = new Set(unsavedDocuments());
    const failures: UnconfirmedDocument[] = [];
    for (const [index, item] of targets.entries()) {
      const reply = replies[index];
      const confirmed = reply?.ok && (item.detached || (!item.invalidated && item.frame
        && item.frame.src === item.src && item.target === item.frame.contentWindow
        && item.frame.dataset.atelierTab === item.doc.tabId
        && (!item.registration || readyEditors.get(item.doc.tabId) === item.registration)));
      // Word peut publier « propre » avant la réponse de /docx/flush.
      // Exiger les deux, même si l'entrée a déjà quitté la liste.
      // Démonté, il ne peut plus se dire propre : le serveur seul répond.
      if (isWordEditor(item.doc.url) && (!confirmed || (!item.detached && isDocumentUnsaved(item.doc.tabId)))) {
        remaining.delete(item.doc);
        failures.push({ document: item.doc, message: t("unsaved.save-failed", { name: item.doc.title }) });
        continue;
      }
      const stillDirty = item.wasDirty && remaining.delete(item.doc);
      if ((stillDirty || item.registration) && !confirmed) {
        failures.push({ document: item.doc, message: draftFailureMessage(item.doc.title, reply?.status) });
      }
    }
    const late = (doc: UnsavedDocument) => {
      if (!failures.some(({ document }) => document.tabId === doc.tabId)) {
        failures.push({ document: doc, message: draftFailureMessage(doc.title) });
      }
    };
    if (exiting) for (const [id, { doc }] of readyEditors) if (!ready.has(id)) late(doc);
    // Document apparu ou remplacé depuis l'envoi des demandes.
    remaining.forEach(late);
    return failures;
  } finally {
    window.removeEventListener("message", onMessage);
  }
}
