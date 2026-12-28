import type {StudioEditor} from "../../core/editor_contract";
import {createPdfLoads, type PdfLoadingTask} from "./pdf_loads";
import {createPdfSelection} from "./pdf_selection";
import {linesOf, passageAt, placeInPages, placeInSource, type PageItem, type PagePlace, type PageText, type Passage, type SourcePlace} from "./sync_words";

interface SyncEditor extends StudioEditor {
  addLineClass(line: number, where: string, className: string): void;
  /** `line` null : partout où cette classe est posée. */
  removeLineClass(line: number | null, where: string, className: string): void;
}

interface PdfViewport {
  width: number;
  height: number;
  transform?: number[];
}

interface PdfPage {
  getTextContent?(): Promise<unknown>;
  getViewport(options: {scale: number}): PdfViewport;
  render(options: {canvasContext: CanvasRenderingContext2D; viewport: PdfViewport; intent: string}): {promise: Promise<unknown>; cancel?(): void};
  /** Les polices du document, au fur et à mesure que ses pages se peignent. */
  commonObjs?: {has(name: string): boolean; get(name: string): PdfFont | null};
}

/** Une police telle que pdf.js la garde : la largeur de chaque code, en millièmes
 *  de cadratin, et la lettre que ce code écrit. */
interface PdfFont {
  widths?: Record<number, number> | null;
  toUnicode?: {_map?: Record<number, string>} | null;
}

interface PdfDocument {
  numPages: number;
  destroy?(): Promise<void>;
  getPage(page: number): Promise<PdfPage>;
}

export interface PdfJs {
  /** pdf.js < 4 seulement — supprimé en 4.x au profit de la classe TextLayer. */
  renderTextLayer?(options: Record<string, unknown>): {promise: Promise<unknown>};
  /** pdf.js >= 4 : remplaçant de renderTextLayer(). */
  TextLayer?: new (options: Record<string, unknown>) => {render(): Promise<unknown>};
  getDocument(options: Record<string, unknown>): PdfLoadingTask<PdfDocument>;
}

/** Un PDF ouvert, pour qui a besoin de ses mots et de leur place. */
export interface PdfReader {
  readonly pages: number;
  /** null : pas de telle page, ou pas de texte. */
  read(page: number): Promise<PageText | null>;
  /** En cadratins ; connue une fois peinte une page qui se sert de cette police. */
  width(font: string, letter: string): number | undefined;
}

/** Une page qui vient de se peindre dans sa feuille ; ses mesures sont en points. */
export interface PaintedPage {
  readonly page: number;
  readonly width: number;
  readonly height: number;
  readonly element: HTMLElement;
  readonly reader: PdfReader;
}

export interface SyncChannel {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
}

/** Réponse de `/synctex`. */
interface SyncResponse {
  page?: number;
  y?: number;
  line?: number;
  /** Nom du fichier source tel qu'écrit dans le `.synctex.gz`. */
  input?: string;
  /** Fichier du projet à ouvrir dans l'éditeur, null hors projet. */
  source?: string | null;
  /** Faux quand le clic tombe dans un fichier inclus (`\input`, chapitre…). */
  sameFile?: boolean;
}

/** Ce qui passe d'un onglet à l'autre du même document. */
interface SyncMessage extends SyncResponse {
  t?: "compiled" | "view" | "jump" | "want-view";
  /** Le texte sous le pointeur, pour un clic dans un PDF ouvert à part. */
  passage?: Passage | null;
}

/** Fichiers que LaTeX écrit lui-même : rien à y corriger. */
const GENERATED = /\.(?:toc|lof|lot|loa|lol|bbl|aux|ind|gls|glo|acr|idx|out|nav|snm|bcf|thm)$/i;

export interface LatexPdfSyncOptions {
  path: string;
  isPdfMode: boolean;
  getPdfPath(): string | null;
  getPdfCandidates?(): readonly string[];
  selectPdf?(path: string): void;
  getZoom(): number;
  getEditor(): SyncEditor | null;
  right: HTMLElement;
  marker: HTMLElement;
  pdfjs: PdfJs;
  channel: SyncChannel | null;
  /** Les lectures de l'éditeur cessent à la fermeture définitive de la page. */
  signal?: AbortSignal;
  tokenQuery?: string;
  setState(kind: "hint" | "err", message: string): void;
  revealLine(editor: SyncEditor, line: number, ch: number): void;
  /** Ouvre un autre fichier du projet à une ligne : un clic dans le PDF peut
   *  tomber dans un `\input`, un chapitre, un fichier de figures LaTeX… */
  openFile?(path: string, line: number, ch: number): void;
  /** Le texte de ce fichier, pour y trouver d'avance le mot cliqué. */
  readFile?(path: string): Promise<string>;
  /** SyncTeX connaît les lignes du texte compilé : celle qu'y avait une ligne
   *  d'aujourd'hui, et l'inverse. */
  lines?: {then(line: number): number; now(line: number): number};
  /** Un autre PDF a pris la place de celui qu'on regardait. */
  onNewDocument?(): void;
  /** Une page vient de se peindre. Une feuille pas encore dans le volet attend un
   *  peu ce qu'on y ajoute : elle paraît alors d'un coup. */
  onPagePainted?(page: PaintedPage): Promise<void>;
  /** Le cadre de l'éditeur peut rester monté après la fermeture du PDF. */
  onPreviewReleased?(): void;
  /** Un clic en ce point de la page, en points ; vrai : il a déjà eu sa réponse. */
  onPageClick?(page: number, x: number, y: number): boolean;
  document?: Document;
  window?: Window;
  now?: () => number;
  wallNow?: () => number;
}

export interface LatexPdfSyncController {
  loadPdf(): Promise<void>;
  showMarker(page: number, y: number): boolean;
  /** Amène ces lignes de la page sous les yeux ; rien ne bouge si elles s'y trouvent. */
  bring(page: number, top: number, bottom: number): void;
  /** Où la dernière compilation a imprimé cette ligne, comptée de zéro. */
  whereIs(line: number): Promise<PagePlace | null>;
  /** Le PDF dont les pages sont dans le volet. */
  reader(): PdfReader | null;
  synctexView(silent?: boolean): Promise<void>;
  synctexEdit(page: number, x: number, y: number): Promise<void>;
  autoForwardSync(): void;
  /** Ligne en base 1, colonne en base 0. */
  jumpToLine(line: number, ch?: number): void;
  requestView(): void;
  noteEdit(): void;
  /** Le volet a changé de largeur ; `back` : il vient de reparaître. */
  handleResize(width: number, back?: boolean): void;
  hasDocument(): boolean;
  /** Taille d'une page en points (scale 1), même sans vue scindée affichée :
   *  les notes du PDF compilé se situent dans la source par SyncTeX. */
  pageSize(page: number): Promise<{width: number; height: number} | null>;
  /** Texte d'une page (items pdf.js), pour retrouver un passage du .tex. */
  pageText(page: number): Promise<PageItem[] | null>;
  /** Gabarit affiché d'une page (vue scindée), s'il existe. */
  pageElement(page: number): HTMLElement | null;
  /** Appelé après chaque mise en page (pages remplacées). */
  onLayout(listener: () => void): void;
}

/** Marge horizontale totale autour d'une page à l'ajustement « Largeur » :
 *  28 px de chaque côté, la page posée sur la table du volet. */
export const PDF_PAGE_GUTTER = 56;

/** Largeur des feuilles dans un volet de cette largeur. En pixels entiers,
 *  comme leur hauteur : sinon le navigateur étire d'une rangée la feuille qui
 *  tombe entre deux pixels, et tout son texte en sort flou. */
export const sheetWidth = (pane: number, zoom: number): number => Math.max(1, Math.round((pane - PDF_PAGE_GUTTER) * zoom));

/** La largeur de chaque lettre de cette police, en cadratins. */
function letterWidths(font: PdfFont | null): Map<string, number> {
  const letters = font?.toUnicode?._map ?? {}, widths = new Map<string, number>();
  for (const [code, width] of Object.entries(font?.widths ?? {})) {
    const letter = letters[Number(code)];
    if (letter && width && !widths.has(letter)) widths.set(letter, width / 1000);
  }
  return widths;
}

/** Voit-on le PDF ? Un volet fermé n'a pas de largeur, et la Lecture se sert du
 *  même volet : son défilement est alors celui du texte. */
export function pdfOnScreen(right: HTMLElement): boolean {
  return right.clientWidth > 0 && right.style.display !== "none" && !right.classList.contains("reading");
}

export function createLatexPdfSyncController(options: LatexPdfSyncOptions): LatexPdfSyncController {
  const doc = options.document || document;
  const win = options.window || window;
  const now = options.now || (() => win.performance ? win.performance.now() : Date.now());
  const wallNow = options.wallNow || Date.now;
  // Gabarits d'abord : un div dimensionné par page (viewport connu sans
  // rendu), le canvas n'existe que pour les pages proches du viewport et est
  // évincé au-delà de MAX_LIVE_PAGES — un article de 40 pages ne garde plus
  // des centaines de Mo de canvas résidents (audit perf 2026-08-28).
  const MAX_LIVE_PAGES = 6;
  // Une page très agrandie ou très longue peut dépasser à elle seule le
  // plafond d'un canvas WebKit. Seule la définition du bitmap est réduite.
  const MAX_PIXELS = 2 ** 24;
  const choosing = createPdfSelection({pane: options.right, window: win, shown: () => pdfOnScreen(options.right)});
  const status = doc.createElement("div");
  status.className = "pdf-load-status";
  status.setAttribute("role", "status");
  options.right.appendChild(status);
  const pdfVariants = doc.createElement("section"); pdfVariants.className = "pdf-variants"; pdfVariants.hidden = true;
  doc.getElementById("morePop")?.appendChild(pdfVariants);
  const showStatus = (message: string, retry = false): void => {
    status.replaceChildren(); status.hidden = !message;
    status.appendChild(doc.createTextNode(message));
    if (retry) {
      const button = doc.createElement("button"); button.textContent = "Réessayer";
      button.onclick = () => { void loadPdf(); }; status.appendChild(button);
    }
  };
  // Un lecteur autonome n'a pas le signal de l'éditeur. Certains hôtes de
  // test n'ont ni AbortController ni réseau : garder aussi le verrou local.
  const Abort = (win as Window & {AbortController?: typeof AbortController}).AbortController;
  const ownReads = !options.signal && Abort ? new Abort() : null;
  const signal = options.signal ?? ownReads?.signal;
  let closed = Boolean(signal?.aborted);
  // La galerie autonome garde l'éditeur et son texte après fermeture.
  // Lire aussi cet état au démarrage : l'éditeur peut charger après Échap.
  const galleryClosed = () => win.frameElement?.hasAttribute("data-atelier-preview-closed") === true;
  let reopenPreview = false;
  const loads = createPdfLoads<PdfDocument>();
  const openDocument = (use: "preview" | "notes", url: string) => loads.load(use, options.pdfjs.getDocument({
    url, standardFontDataUrl: "/.fig_thumbs/pdfjs/standard_fonts/",
    // JPEG2000 et les profils ICC se décodent en WebAssembly.
    wasmUrl: "/.fig_thumbs/pdfjs/wasm/", iccUrl: "/.fig_thumbs/pdfjs/iccs/",
    cMapUrl: "/.fig_thumbs/pdfjs/cmaps/", cMapPacked: true,
    // Largeur et lettres des codes de police pour repérer les mots.
    fontExtraProperties: true,
  }));
  let discardPreview: (() => void) | null = null;
  const draws = new Map<HTMLCanvasElement, {token: number; task: ReturnType<PdfPage["render"]>}>();
  const cancelDraws = (layout: number) => {
    for (const [canvas, {token, task}] of draws) {
      if (token !== layout) continue;
      draws.delete(canvas);
      try { task.cancel?.(); } catch { /* le rendu a pu se terminer entre-temps */ }
      canvas.width = canvas.height = 0;
    }
  };
  const releaseTextLayer = (layer: Element) => {
    const selection = win.getSelection?.();
    if (selection && !selection.isCollapsed) {
      for (let i = 0; i < selection.rangeCount; i++) {
        if (selection.getRangeAt(i).intersectsNode(layer)) return;
      }
    }
    layer.remove();
  };
  const releaseCanvases = (root: HTMLElement) => {
    for (const canvas of root.querySelectorAll<HTMLCanvasElement>(".pdfpage > canvas")) {
      canvas.width = canvas.height = 0;
      canvas.remove();
    }
  };
  let pdfDocument: PdfDocument | null = null;
  /** Celui dont les pages sont dans le volet. Un PDF arrivé pendant qu'on ne le
   *  voyait pas ne s'y met en page qu'au retour, à la place où l'on était. */
  let laidOut: PdfDocument | null = null;
  let pages: Array<HTMLElement | undefined> = [];
  let viewports: Array<{scale: number; height: number} | undefined> = [];
  let pageObserver: IntersectionObserver | null = null;
  let loadToken = 0;
  let loading = false;
  let watchedMtime: number | null = null;
  let watchedPath: string | null = null;
  let statInFlight = false;
  let resumeDimensions = (): void => {};
  /** Largeur où les feuilles du volet sont dessinées, et celle où l'on en
   *  prépare d'autres (0 : pas encore mesurée). */
  let drawnWidth = 0, nextWidth = 0;
  let activeLayoutToken = 0;
  const pageCache = new WeakMap<PdfDocument, Map<number, Promise<PdfPage>>>();
  // Six feuilles peintes, leur voisinage de révision et les allers-retours
  // récents. Le texte de chaque page contient aussi les matrices des glyphes.
  const MAX_TEXT_PAGES = 32;
  const textCache = new WeakMap<PdfDocument, Map<number, Promise<unknown>>>();
  const dimensions = new Map<number, PdfViewport>();
  const renders = new WeakMap<PdfDocument, Set<Promise<unknown>>>();
  const destroyDocument = (pdf: PdfDocument): void => {
    // A previous layout can still be finishing its canvas/text task when the
    // new preview swaps in. Release PDF.js only after those consumers drain.
    void Promise.allSettled([...(renders.get(pdf) || [])]).then(() => loads.retire(pdf));
  };
  /** Des feuilles dessinées à cette largeur vont à ce volet. Au pixel : celles
   *  qu'on se contente d'étirer restent floues. */
  const suits = (sheets: number, pane: number): boolean => Math.abs(sheetWidth(pane, options.getZoom()) - sheets) < .5;
  /** Les feuilles du volet sont bien celles de ce PDF, à cette largeur. */
  const fits = (pane: number): boolean => activeLayoutToken !== 0 && laidOut === pdfDocument && suits(drawnWidth, pane);
  // Le volet reste monté une fois refermé ou remplacé par la Lecture.
  // Garder ses gabarits pour retrouver exactement la page et le document
  // pour les notes. Les pixels seront redessinés à la réouverture.
  const suspendLayout = (releaseText = false): void => {
    choosing.cancel();
    cancelDraws(activeLayoutToken);
    activeLayoutToken = 0;
    pageObserver?.disconnect();
    pageObserver = null;
    resumeDimensions = () => {};
    releaseCanvases(options.right);
    if (releaseText) {
      // Chaque page peut porter des centaines de fragments et leurs
      // matrices. Le lecteur de notes sait les redemander au document.
      // Une sélection en attente de copie garde sa couche jusqu'au retour.
      if (pdfDocument) textCache.delete(pdfDocument);
      for (const layer of options.right.querySelectorAll(".pdfpage > .textLayer")) releaseTextLayer(layer);
    }
  };
  /** Le PDF dont on se sert désormais, qu'il soit déjà mis en page ou non. */
  const adopt = (next: PdfDocument, path: string, revision: number | null, sizes: ReadonlyMap<number, PdfViewport>): void => {
    const previous = pdfDocument;
    const changedWhileClosed = !previous && watchedPath != null && (watchedPath !== path || watchedMtime !== revision);
    pdfDocument = next;
    watchedPath = path;
    watchedMtime = revision;
    if (previous !== next) {
      dimensions.clear();
      for (const [number, size] of sizes) dimensions.set(number, size);
      if (previous) {
        if (laidOut === previous) laidOut = null;
        destroyDocument(previous);
      }
      if (previous || changedWhileClosed) {
        marked = null;
        options.onNewDocument?.();
      }
    }
    if (sideDocument) {
      const side = sideDocument;
      sideDocument = null;
      void side.document.then(pdf => { if (pdf !== next) destroyDocument(pdf); }).catch(() => undefined);
    }
  };
  const pageFor = (pdf: PdfDocument, number: number): Promise<PdfPage> => {
    let cache = pageCache.get(pdf);
    if (!cache) { cache = new Map(); pageCache.set(pdf, cache); }
    let page = cache.get(number);
    if (!page) {
      page = pdf.getPage(number).catch(error => { cache!.delete(number); throw error; });
      cache.set(number, page);
    }
    return page;
  };
  let lastEditAt = 0;
  let forwardTimer: number | null = null;
  let forwardPlace = "";
  let lastRequestView = 0;
  let markerTimer: number | null = null;
  let marked: PagePlace | null = null;
  /** Un passage demandé pendant qu'on ne voyait pas le PDF. */
  let awaited: PagePlace | null = null;
  /** Le PDF reparaît (ou paraît pour la première fois) : voir `rejoin`. */
  let returning = true;
  // Un clic dans le PDF et le curseur qui bouge se répondent : seule la
  // dernière demande compte, une réponse en retard ne déplace plus rien.
  let lastRequest = 0;
  // Le suivi du curseur part tout seul : il ne coupe pas un geste de l'auteur
  // en route. Un clic dans une page lourde restait sans effet.
  type StillCurrent = () => boolean;
  let underway: StillCurrent | null = null;
  const cancelNavigation = (): void => {
    lastRequest++;
    underway = null;
    if (forwardTimer !== null) win.clearTimeout(forwardTimer);
    forwardTimer = null;
    // Garder le dernier passage suivi. Cliquer sur Lecture, masquer le PDF
    // ou changer d’onglet ne déplace pas le curseur. Au retour, la page que
    // l’auteur a choisie doit rester à sa place. Seul un déplacement de la
    // source relance le suivi dans rejoin().
  };
  // Les flèches et les sélections peuvent déplacer le curseur sans modifier
  // le tampon. Vérifier aussi la source et le PDF après chaque attente.
  const navigation = (silent = false): StillCurrent => {
    const request = ++lastRequest;
    const editor = options.getEditor(), path = options.getPdfPath(), pdf = pdfDocument;
    const head = editor?.getCursor(), anchor = editor?.getCursor("anchor");
    const same = (a?: SourcePlace, b?: SourcePlace) => a?.line === b?.line && a?.ch === b?.ch;
    return () => {
      if (request !== lastRequest || pdf !== pdfDocument || path !== options.getPdfPath() || editor !== options.getEditor()) return false;
      // Le suivi automatique ne relance pas de requête à chaque lettre.
      if (silent && editor && head) return followed(head) === followed(editor.getCursor());
      return same(head, editor?.getCursor()) && same(anchor, editor?.getCursor("anchor"));
    };
  };
  const gesture = async (work: (current: StillCurrent) => Promise<void>): Promise<void> => {
    if (closed) return;
    const current = underway = navigation();
    try { await work(current); } finally { if (underway === current) underway = null; }
  };
  const layoutListeners: Array<() => void> = [];
  // Document ouvert à part quand la vue scindée n'a encore rien chargé : les
  // notes du PDF en ont besoin pour leur taille de page et leur texte.
  let sideDocument: {path: string; document: Promise<PdfDocument>} | null = null;
  const documentForNotes = (): Promise<PdfDocument> | null => {
    if (closed || galleryClosed()) return null;
    if (pdfDocument) return Promise.resolve(pdfDocument);
    const pdfPath = options.getPdfPath();
    if (!pdfPath) return null;
    if (sideDocument?.path !== pdfPath) {
      const previous = sideDocument;
      const opened = openDocument("notes", `/raw?path=${encodeURIComponent(pdfPath)}${options.tokenQuery || ""}`);
      opened.catch(() => { if (sideDocument?.document === opened) sideDocument = null; });
      sideDocument = {path: pdfPath, document: opened};
      if (previous) void previous.document.then(pdf => {
        if (pdf !== pdfDocument && previous.document !== opened) destroyDocument(pdf);
      }).catch(() => undefined);
    }
    return sideDocument.document;
  };

  const viewportOf = async (page: number): Promise<PdfViewport | null> => {
    const known = pdfDocument ? dimensions.get(page) : undefined;
    if (known) return known;
    const pdf = await documentForNotes();
    if (closed || !pdf || page < 1 || page > pdf.numPages) return null;
    const proxy = await pageFor(pdf, page);
    return closed ? null : proxy.getViewport({scale: 1});
  };
  /** Publier la promesse avant toute attente. La couche de sélection, les
   *  renvois et les notes peuvent demander la même page au même instant. */
  const textFor = (pdf: PdfDocument, page: number): Promise<unknown> => {
    let cache = textCache.get(pdf);
    if (!cache) { cache = new Map(); textCache.set(pdf, cache); }
    const hit = cache.get(page);
    if (hit) {
      cache.delete(page);
      cache.set(page, hit);
      return hit;
    }
    const pending = pageFor(pdf, page).then(proxy => closed ? undefined : proxy.getTextContent?.());
    cache.set(page, pending);
    if (cache.size > MAX_TEXT_PAGES) cache.delete(cache.keys().next().value!);
    void pending.catch(() => {
      // Une erreur tardive ne doit pas évincer l'essai suivant.
      if (cache.get(page) === pending) cache.delete(page);
    });
    return pending;
  };
  const itemsIn = async (pdf: PdfDocument, page: number): Promise<PageItem[] | null> => {
    if (closed || page < 1 || page > pdf.numPages) return null;
    const text = await textFor(pdf, page) as {items?: PageItem[]} | undefined;
    return !closed && Array.isArray(text?.items) ? text.items : null;
  };
  const itemsOf = async (page: number): Promise<PageItem[] | null> => {
    const pdf = await documentForNotes();
    return pdf && itemsIn(pdf, page);
  };
  const pageIn = async (pdf: PdfDocument, page: number): Promise<PageText | null> => {
    const items = await itemsIn(pdf, page);
    if (closed || !items) return null;
    const proxy = await pageFor(pdf, page);
    if (closed) return null;
    const viewport = proxy.getViewport({scale: 1});
    return {page, items, view: viewport.transform ?? [1, 0, 0, -1, 0, viewport.height]};
  };
  /** Le texte de cette page, ou de la plus proche que le document possède. */
  const readPage = async (wanted: number): Promise<PageText | null> => {
    const pdf = await documentForNotes();
    return pdf && pageIn(pdf, Math.max(1, Math.min(pdf.numPages, wanted)));
  };
  const readers = new WeakMap<PdfDocument, PdfReader & {fonts: PdfPage["commonObjs"]}>();
  const readerOf = (pdf: PdfDocument): PdfReader & {fonts: PdfPage["commonObjs"]} => {
    let reader = readers.get(pdf);
    if (!reader) {
      const widths = new Map<string, Map<string, number>>();
      reader = {
        pages: pdf.numPages, fonts: undefined, read: page => pageIn(pdf, page).catch(() => null),
        width(name, letter) {
          let known = widths.get(name);
          if (!known && this.fonts?.has(name)) widths.set(name, known = letterWidths(this.fonts.get(name)));
          return known?.get(letter);
        },
      };
      readers.set(pdf, reader);
    }
    return reader;
  };

  const jumpTo = (editor: SyncEditor, {line, ch}: SourcePlace): void => {
    options.revealLine(editor, line, ch);
    editor.removeLineClass(null, "background", "cm-syncline");
    editor.addLineClass(line, "background", "cm-syncline");
  };
  const jumpToLine = (line: number, ch = 0): void => {
    const editor = options.getEditor();
    if (editor) jumpTo(editor, {line: line - 1, ch});
  };
  // Un paragraphe peut tenir sur une seule ligne : le PDF y suit aussi.
  const followed = ({line, ch}: SourcePlace): string => `${line}:${Math.floor((ch || 0) / 40)}`;
  /** Le passage cliqué dans le PDF y est déjà sous les yeux : le suivi du
   *  curseur ne l'y ramène pas, la main peut continuer de le faire défiler. */
  const jumpFromPdf = (editor: SyncEditor, place: SourcePlace): void => {
    jumpTo(editor, place);
    forwardPlace = followed(editor.getCursor());
    if (forwardTimer !== null) win.clearTimeout(forwardTimer);
    forwardTimer = null;
  };

  /** La feuille de cette page et son échelle. « soon » : sa vraie taille n'est pas
   *  encore connue, `again` la redemande dès qu'elle l'est. */
  const sheetOf = (page: number, again: () => void): {element: HTMLElement; scale: number} | "soon" | null => {
    const element = pages[page];
    const viewport = viewports[page];
    if (!element || !viewport) return null;
    if (!pdfDocument || dimensions.has(page)) return {element, scale: viewport.scale};
    const targetDocument = pdfDocument, layout = activeLayoutToken;
    void pageFor(targetDocument, page).then(proxy => {
      if (layout !== activeLayoutToken || targetDocument !== pdfDocument) return;
      const base = proxy.getViewport({scale: 1}); dimensions.set(page, base);
      viewport.scale = drawnWidth / base.width;
      viewport.height = base.height;
      element.style.height = `${Math.round(base.height * viewport.scale)}px`;
      again();
    }).catch(error => console.warn("PDF page:", error));
    return "soon";
  };

  const bring = (page: number, top: number, bottom: number): void => {
    const {right} = options, sheet = pdfOnScreen(right) && sheetOf(page, () => bring(page, top, bottom));
    if (!sheet || sheet === "soon") return;
    const pane = right.clientHeight, from = sheet.element.offsetTop + top * sheet.scale, to = sheet.element.offsetTop + bottom * sheet.scale;
    const first = from - right.scrollTop, last = to - right.scrollTop, isTall = to - from > pane * .84;
    if (isTall ? first <= pane / 2 && last >= pane / 2 : first >= pane * .08 && last <= pane * .92) return;
    right.scrollTop = isTall ? from - pane * .08 : (from + to - pane) / 2;
  };

  /** `silent` : le PDF suit le curseur, personne ne l'a demandé. */
  const showMarker = (page: number, y0: number, silent = false): boolean => {
    if (!pdfOnScreen(options.right)) {
      // La réponse arrive après qu'on a fermé le volet ou ouvert la Lecture :
      // faire défiler déplacerait le texte qu'on y lit.
      if (silent) forwardPlace = ""; else awaited = {page, y: y0};
      return pdfDocument !== null;
    }
    const sheet = sheetOf(page, () => showMarker(page, y0, silent));
    if (!sheet) return false;
    if (sheet === "soon") return true;
    const {element, scale} = sheet, y = y0 * scale;
    const {right, marker} = options, place = element.offsetTop + y - right.scrollTop;
    const inSight = place >= right.clientHeight * .08 && place <= right.clientHeight * .92;
    // Le curseur avance dans la même ligne du PDF : le repère y est déjà passé.
    if (silent && inSight && marked?.page === page && Math.abs(marked.y - y0) < 4) return true;
    marked = {page, y: y0};
    element.appendChild(marker);
    marker.style.top = `${y - 14}px`;
    marker.style.display = "block";
    // Un passage qu'on a déjà sous les yeux ne bouge pas : le repère suffit.
    if (!inSight) {
      element.scrollIntoView({block: "nearest"});
      right.scrollTop = element.offsetTop + y - right.clientHeight / 2;
    }
    // Apparition puis extinction en fondu (classe .on, transition CSS) ; un
    // nouveau saut annule l'extinction programmée par le précédent.
    if (markerTimer !== null) win.clearTimeout(markerTimer);
    void marker.offsetWidth;
    marker.classList.add("on");
    markerTimer = win.setTimeout(() => {
      marker.classList.remove("on");
      markerTimer = win.setTimeout(() => { markerTimer = null; marker.style.display = "none"; }, 160);
    }, 2400);
    return true;
  };

  const ask = async (query: Record<string, unknown>): Promise<SyncResponse> => {
    if (closed) return {};
    const response = await win.fetch("/synctex", {
      method: "POST",
      signal,
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({...query, tex: options.path, pdf: options.getPdfPath()}),
    });
    const reply = await response.json() as SyncResponse;
    return closed ? {} : reply;
  };
  /** Ce résultat, ou rien s'il tarde : le renvoi n'attend pas une page lourde. */
  const soon = <T>(work: Promise<T>, wait = 600): Promise<T | null> => Promise.race([
    work.catch(() => null), new Promise<null>(resolve => { win.setTimeout(() => resolve(null), wait); }),
  ]);
  const NO_ANSWER = "SyncTeX : le serveur de l'app ne répond pas, réessaie";
  const NO_MATCH = "SyncTeX : pas de correspondance ici";

  /** Où cet endroit du source est écrit dans le PDF. SyncTeX donne le début du
   *  paragraphe ; le texte de la page, le mot. */
  const paragraphAt = async ({line}: SourcePlace): Promise<PagePlace | null> => {
    const found = await ask({dir: "view", line: (options.lines?.then(line) ?? line) + 1});
    return found.page ? {page: found.page, y: found.y || 0} : null;
  };
  const wordAt = (editor: SyncEditor, cursor: SourcePlace, start: PagePlace) => placeInPages(editor, cursor, start, readPage);

  const showCursor = async (current: StillCurrent, silent: boolean): Promise<void> => {
    const editor = options.getEditor();
    if (!editor) return;
    const hint = (message: string): void => { if (!silent) options.setState("hint", message); };
    const cursor = editor.getCursor();
    let place: PagePlace | null;
    try {
      place = await paragraphAt(cursor);
      if (!current()) return;
      if (place) place = await soon(wordAt(editor, cursor, place)) ?? place;
    } catch { if (current()) hint(NO_ANSWER); return; }
    if (!current()) return;
    if (!place) { hint(NO_MATCH); return; }
    options.channel?.postMessage({t: "view", ...place} satisfies SyncMessage);
    if (pdfDocument && !showMarker(place.page, place.y, silent) && !silent) {
      options.setState("err", "SyncTeX : cette page n'est pas encore affichée");
    }
  };
  const synctexView = async (silent = false): Promise<void> => {
    if (closed) return;
    if (!silent) await gesture((current) => showCursor(current, false));
    else if (!underway) await showCursor(navigation(true), true);
  };

  /** Mener au passage cliqué dans un PDF : au mot si le texte s'y retrouve,
   *  sinon à la ligne que donne SyncTeX. */
  const follow = async (found: SyncResponse, passage: Passage | null, current: StillCurrent): Promise<void> => {
    const editor = options.getEditor(), source = (found.source || "").trim();
    // Le clic peut tomber dans un fichier inclus (`\input`, chapitre) : la
    // ligne seule ne veut rien dire dans l'onglet courant. Le serveur dit si
    // la cible est le fichier déjà ouvert (`sameFile`) et, sinon, quel chemin
    // ouvrir (`source`, toujours un fichier du projet, ou null).
    if (found.line && found.sameFile === false && !GENERATED.test(source)) {
      if (!source || !options.openFile) {
        // Fichier hors projet (`.sty`, copie restée ailleurs) ou studio seul,
        // sans ouverture d'onglet : sa ligne ne veut rien dire dans le fichier
        // affiché, on ne saute pas au hasard.
        options.setState("hint", source
          ? "SyncTeX : ce passage vient d'un autre fichier"
          : "SyncTeX : ce passage vient d'un fichier hors du projet");
        return;
      }
      const text = passage && options.readFile ? await soon(options.readFile(source)) : null;
      if (!current()) return;
      const place = passage && text ? placeInSource(linesOf(text), passage, found.line - 1) : null;
      options.openFile(source, place ? place.line + 1 : found.line, place?.ch ?? 0);
      return;
    }
    if (found.line && found.sameFile !== false) {
      const line = options.lines?.now(found.line - 1) ?? found.line - 1;
      if (editor) jumpFromPdf(editor, passage && placeInSource(editor, passage, line) || {line, ch: 0});
      else options.channel?.postMessage({...found, t: "jump", passage} satisfies SyncMessage);
      return;
    }
    // Table des matières, titre courant, PDF sans SyncTeX : reste le texte.
    const place = editor && passage && placeInSource(editor, passage, null);
    if (place) jumpFromPdf(editor, place);
    else options.setState("hint", found.line ? "SyncTeX : ce passage est écrit par LaTeX, pas dans ton texte" : NO_MATCH);
  };

  const synctexEdit = (page: number, x: number, y: number): Promise<void> => gesture(async (current) => {
    let found: SyncResponse, text: PageText | null;
    try {
      [found, text] = await Promise.all([ask({dir: "edit", page, x, y}), soon(readPage(page))]);
    } catch { if (current()) options.setState("hint", NO_ANSWER); return; }
    if (current()) await follow(found, text && passageAt(text, x, y), current);
  });

  const loadPdf = (): Promise<void> => preparePdf(false);
  const preparePdf = async (restore: boolean): Promise<void> => {
    if (closed) return;
    if (galleryClosed()) { reopenPreview = true; return; }
    reopenPreview = false;
    const token = ++loadToken;
    discardPreview?.();
    loads.cancelPending("preview");
    loading = false;
    const pdfPath = options.getPdfPath();
    // Le repli ne concerne que le PDF qu'on vient de rouvrir. Aucun
    // téléchargement et aucune nouvelle tentative en cas d'échec du repli.
    const resuming = () => !activeLayoutToken && pages.length > 0 && watchedPath === pdfPath && pdfOnScreen(options.right);
    if (restore && (!pdfDocument || !resuming())) return;
    const candidates = options.getPdfCandidates?.() || [];
    pdfVariants.replaceChildren(); pdfVariants.hidden = candidates.length < 2;
    if (candidates.length > 1) {
      for (const path of candidates) {
        const item = doc.createElement("div"); item.dataset.act = "pdfvariant"; item.dataset.pdfPath = path;
        item.setAttribute("role", "menuitemradio"); item.setAttribute("aria-checked", String(path === pdfPath)); item.tabIndex = 0;
        const label = doc.createElement("span"); label.textContent = path; item.appendChild(label);
        // ✓ SVG à droite, comme dans tous les menus (EDIT-18).
        item.insertAdjacentHTML("beforeend", '<svg class="mck" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>');
        item.title = "Afficher ce PDF compilé";
        item.onclick = () => {options.selectPdf?.(path); void loadPdf();};
        item.onkeydown = event => {if (event.key === "Enter" || event.key === " ") {event.preventDefault(); item.click();}};
        pdfVariants.appendChild(item);
      }
    }
    if (!pdfPath && candidates.length) {
      showStatus("Plusieurs PDF compilés existent. Choisis celui à afficher.");
      const select = doc.createElement("select"); select.setAttribute("aria-label", "PDF compilé à afficher");
      const placeholder = doc.createElement("option"); placeholder.value = ""; placeholder.textContent = "Choisir un PDF…"; select.appendChild(placeholder);
      for (const path of candidates) { const option = doc.createElement("option"); option.value = path; option.textContent = path; select.appendChild(option); }
      select.value = pdfPath || "";
      select.onchange = () => {if (select.value) {options.selectPdf?.(select.value); void loadPdf();}};
      status.appendChild(select);
      return;
    }
    if (!pdfPath) { showStatus("Compile le document pour afficher son PDF."); return; }
    // A refresh must not insert a status block into the existing page flow.
    if (!pdfDocument) showStatus("Chargement du PDF…");
    loading = true;
    nextWidth = 0;
    let loaded: PdfDocument | null = null;
    let committed = false;
    let abandoned = false;
    let staging: HTMLElement | null = null;
    // Une préparation peut rester bloquée sur getPage ou render. Au
    // remplacement, libérer aussi son document et ses images hors écran,
    // sans toucher au document que l'on lit (partagé en cas de zoom).
    const discard = () => {
      if (abandoned || committed) return;
      abandoned = true;
      discardPreview = null;
      cancelDraws(token);
      if (staging) {
        releaseCanvases(staging);
        staging.remove();
      }
      if (loaded && loaded !== pdfDocument) loads.retire(loaded);
    };
    discardPreview = discard;
    try {
      // Capture the revision before fetching bytes. A later file change must
      // remain detectable; sampling after rendering could swallow that change.
      const stat = restore || typeof win.fetch !== "function" ? null : await win.fetch(`/statfile?path=${encodeURIComponent(pdfPath)}${options.tokenQuery || ""}`, {signal})
        .then(response => response.ok ? response.json() as Promise<{mtime?: number}> : null)
        .catch(() => null);
      if (token !== loadToken) return;
      // Si le serveur est momentanément indisponible au retour, la version
      // gardée en mémoire permet quand même de redessiner les pages.
      const resume = resuming();
      const revision = typeof stat?.mtime === "number" ? stat.mtime : resume ? watchedMtime : null;
      const reuse = pdfDocument !== null && watchedPath === pdfPath && (revision !== null || resume) && revision === watchedMtime;
      if (reuse && pdfOnScreen(options.right) && fits(options.right.clientWidth)) return;
      const nextDocument = reuse ? pdfDocument! : await openDocument("preview",
        `/raw?path=${encodeURIComponent(pdfPath)}${options.tokenQuery || ""}&revision=${revision ?? Date.now()}`);
      if (token !== loadToken) {
        if (nextDocument !== pdfDocument) loads.retire(nextDocument);
        return;
      }
      loaded = nextDocument;
      const keepForLater = (): void => {
        // Les pages d'avant restent, telles quelles : ce sont elles qui tiennent
        // la place. Celles qui manquent ne se peindront qu'avec le PDF neuf.
        suspendLayout(true);
        showStatus("");
        adopt(nextDocument, pdfPath, revision, new Map());
      };
      if (!pdfOnScreen(options.right)) { keepForLater(); return; }
      /** Le PDF paraît avant qu'on sache où est le mot du curseur. */
      let early = false;
      if (!pages.length) {
        // Première mise en page : le PDF paraît d'emblée au passage du curseur,
        // sans montrer la page 1 en attendant la réponse.
        if (!pdfDocument) adopt(nextDocument, pdfPath, revision, new Map());
        const editor = options.isPdfMode ? null : options.getEditor();
        if (editor && !awaited) {
          const cursor = editor.getCursor(), found: {start?: PagePlace | null; word?: PagePlace | null} = {};
          await soon((async () => {
            found.start = await paragraphAt(cursor);
            found.word = found.start && await wordAt(editor, cursor, found.start);
          })());
          if (token !== loadToken) return;
          awaited = found.word ?? found.start ?? null;
          early = !("word" in found);
          if (!early) forwardPlace = followed(cursor);
        }
      }
      const nextPages: Array<HTMLElement | undefined> = [];
      const nextViewports: Array<{scale: number; height: number} | undefined> = [];
      const liveCanvases = new Map<number, HTMLCanvasElement>();
      const pagesEnCours = new Set<number>();
      const pagesVisibles = new Set<number>();
      const current = (): boolean => !abandoned && (committed ? activeLayoutToken === token : token === loadToken);
      const nextDimensions = reuse ? dimensions : new Map<number, PdfViewport>();
      // La barre de défilement viendra avec les feuilles : sa place est prise
      // d'avance. WebKit ne la garde pas (`scrollbar-gutter` est sans effet sur
      // une barre qu'on dessine soi-même), et les feuilles, soudain trop larges
      // de 6 px, restaient étirées.
      options.right.classList.add("pdf-paged");
      const paneWidth = options.right.clientWidth;
      const width = nextWidth = sheetWidth(paneWidth, options.getZoom());
      // Off-screen layout uses the same page CSS and scroll-container margin
      // rules. It never changes the live pane's height or scroll position.
      staging = doc.createElement("div");
      staging.setAttribute("aria-hidden", "true");
      Object.assign(staging.style, {
        position: "fixed", left: "-100000px", top: "0", width: `${paneWidth}px`,
        height: `${options.right.clientHeight}px`, overflow: "auto", visibility: "hidden",
        pointerEvents: "none",
      });
      doc.body.appendChild(staging);

      const evictFarthest = (anchor: number): void => {
        let victim = -1;
        let distance = -1;
        for (const pageNumber of liveCanvases.keys()) {
          // jamais une page encore intersectante : le callback IO ne se
          // redéclenche pas tant qu'elle le reste, donc l'évincer la
          // laisserait blanche sans espoir de re-rendu (dépasser
          // MAX_LIVE_PAGES ici est acceptable, borné par la bande IO).
          if (pagesVisibles.has(pageNumber)) continue;
          const d = Math.abs(pageNumber - anchor);
          if (d > distance) { distance = d; victim = pageNumber; }
        }
        if (victim < 0) return;
        const victimCanvas = liveCanvases.get(victim);
        liveCanvases.delete(victim);
        // Retire le canvas et sa couche de texte (le gabarit garde sa taille) —
        // pas replaceChildren() : le marqueur synctex partagé peut être un autre
        // enfant du même gabarit et ne doit pas disparaître avec le canvas.
        // Sans ce retrait, chaque page visitée gardait des centaines de spans
        // et le DOM du volet grossissait au fil du défilement ; la couche se
        // recrée depuis textCache au retour de la page.
        if (victimCanvas) {
          victimCanvas.remove();
          victimCanvas.width = victimCanvas.height = 0;
        }
        const layer = nextPages[victim]?.querySelector(".textLayer");
        // Du texte y est choisi : sans la couche il ne se copierait plus, et la
        // page entière se retrouverait choisie à son retour.
        if (layer) releaseTextLayer(layer);
      };

      /** Donne à une feuille sa vraie taille, sans déplacer celle qu'on lit :
       *  les feuilles d'au-dessus n'avaient qu'une taille supposée. */
      const sizePage = (pageNumber: number, base: PdfViewport): void => {
        const element = nextPages[pageNumber]!, info = nextViewports[pageNumber]!, {right} = options;
        nextDimensions.set(pageNumber, base);
        if (committed) dimensions.set(pageNumber, base);
        info.scale = width / base.width;
        info.height = base.height;
        const height = `${Math.round(base.height * info.scale)}px`;
        if (element.style.height === height) return;
        const anchor = committed ? nextPages.find(el => el && el.offsetTop + el.offsetHeight > right.scrollTop) : undefined;
        const before = anchor?.offsetTop || 0;
        element.style.height = height;
        // N'écrire `scrollTop` que s'il change : le réécrire arrête un
        // défilement en cours.
        const moved = anchor && pdfOnScreen(right) ? anchor.offsetTop - before : 0;
        if (moved) right.scrollTop += moved;
      };
      const renderPageNow = async (pageNumber: number): Promise<void> => {
        if (!current() || liveCanvases.has(pageNumber) || pagesEnCours.has(pageNumber)) return;
        // Marqueur synchrone posé AVANT le premier await : liveCanvases.has()
        // seul ne protège rien tant que l'entrée n'existe pas encore (elle
        // n'est écrite qu'après le rendu) — deux appels concurrents pour la
        // même page passeraient tous les deux la garde du dessus.
        pagesEnCours.add(pageNumber);
        try {
          const element = nextPages[pageNumber];
          const info = nextViewports[pageNumber];
          if (!element || !info) return;
          const page = await pageFor(nextDocument, pageNumber);
          if (!current()) return;
          sizePage(pageNumber, page.getViewport({scale: 1}));
          const viewport = page.getViewport({scale: info.scale});
          const canvas = doc.createElement("canvas");
          // Plafonnée à 2 comme dans le lecteur PDF : au-delà, plus de pixels
          // à peindre pour rien de visible.
          const w = Math.max(1, Math.round(viewport.width)), h = Math.max(1, Math.round(viewport.height));
          const pixelRatio = Math.min(2, win.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / (w * h)));
          canvas.width = Math.max(1, Math.floor(w * pixelRatio));
          canvas.height = Math.max(1, Math.floor(h * pixelRatio));
          // Avant prepend(), le canevas en cours de dessin est hors du DOM.
          // Une compilation concurrente ou la fermeture peut le périmer ici.
          let painted = false;
          try {
            const context = canvas.getContext("2d");
            if (!context) throw new Error("PDF canvas context unavailable");
            context.scale(pixelRatio, pixelRatio);
            const task = page.render({canvasContext: context, viewport, intent: "print"});
            draws.set(canvas, {token, task});
            try { await task.promise; }
            catch (error) { if (!current()) return; throw error; }
            if (!current()) return;
            painted = true;
          } finally {
            draws.delete(canvas);
            if (!painted) canvas.width = canvas.height = 0;
          }
          // prepend, jamais replaceChildren : le gabarit peut déjà porter le
          // marqueur synctex partagé (options.marker) posé par showMarker()
          // avant que cette page n'ait fini de se rendre — ne pas l'effacer.
          element.prepend(canvas);
          liveCanvases.set(pageNumber, canvas);
          if (liveCanvases.size > MAX_LIVE_PAGES) evictFarthest(pageNumber);
          const TextLayerClass = options.pdfjs.TextLayer;
          if (!element.querySelector(".textLayer") && page.getTextContent
              && (TextLayerClass || options.pdfjs.renderTextLayer)) {
            const layer = doc.createElement("div"); layer.className = "textLayer";
            layer.style.setProperty("--scale-factor", String(info.scale));
            // pdf.js ≥ 4 dimensionne chaque span par --total-scale-factor ×
            // --font-height (règles .textLayer de latex_studio.css) ; sans lui
            // les spans restaient à 16 px et la sélection ne suivait pas le texte.
            layer.style.setProperty("--total-scale-factor", String(info.scale));
            element.appendChild(layer);
            try {
              const text = await textFor(nextDocument, pageNumber);
              if (!current()) return;
              // pdf.js >= 4 : renderTextLayer() a disparu, TextLayer le remplace.
              if (TextLayerClass) {
                await new TextLayerClass({textContentSource: text, container: layer, viewport}).render();
              } else {
                await options.pdfjs.renderTextLayer!({textContentSource: text, container: layer, viewport}).promise;
              }
            } catch { layer.remove(); /* a text extraction failure never discards the page image */ }
          }
          if (!options.onPagePainted || !current()) return;
          const {width: pageWidth, height} = page.getViewport({scale: 1}), reader = readerOf(nextDocument);
          reader.fonts ??= page.commonObjs;
          const added = options.onPagePainted({page: pageNumber, width: pageWidth, height, element, reader});
          if (!committed) await soon(added, 300);
        } finally {
          // Toujours libérer — y compris sur l'abandon `!current()` —
          // sinon une page reste marquée "en cours" à vie après un rechargement
          // et ne sera plus jamais reproposée par renderPage().
          pagesEnCours.delete(pageNumber);
        }
      };

      const queued = new Map<number, Promise<void>>();
      const queue: Array<{page: number; finish(): void; fail(error: unknown): void}> = [];
      let activeRenders = 0;
      const pump = (): void => {
        while (queue.length && activeRenders < 2) {
          const work = queue.shift()!;
          if (!current()) {queued.delete(work.page); work.finish(); continue;}
          activeRenders++;
          const task = renderPageNow(work.page);
          let documentTasks = renders.get(nextDocument);
          if (!documentTasks) {documentTasks = new Set(); renders.set(nextDocument, documentTasks);}
          documentTasks.add(task);
          void task.then(work.finish, work.fail).finally(() => {
            documentTasks!.delete(task); queued.delete(work.page); activeRenders--; pump();
          });
        }
      };
      const renderPage = (page: number): Promise<void> => {
        const existing = queued.get(page);
        if (existing) return existing;
        const pending = new Promise<void>((finish, fail) => queue.push({page, finish, fail}));
        queued.set(page, pending); pump(); return pending;
      };

      // Unpainted pages start with a size estimate. Decode the visible pages
      // before walking the remaining metadata: long PDFs no longer block first paint.
      const firstPage = nextDocument.numPages ? await pageFor(nextDocument, 1) : null;
      if (!current()) return;
      const defaultSize = firstPage?.getViewport({scale: 1}) || {width: 612, height: 792};
      if (firstPage) nextDimensions.set(1, defaultSize);
      for (let pageNumber = 1; pageNumber <= nextDocument.numPages; pageNumber += 1) {
        if (!current()) return;
        const base = nextDimensions.get(pageNumber) || (watchedPath === pdfPath ? dimensions.get(pageNumber) : null) || defaultSize;
        const scale = width / base.width;
        const element = doc.createElement("div");
        element.className = "pdfpage";
        element.dataset.page = String(pageNumber);
        element.style.width = `${width}px`;
        element.style.height = `${Math.round(base.height * scale)}px`;
        staging.appendChild(element);
        nextPages[pageNumber] = element;
        nextViewports[pageNumber] = {scale, height: base.height};
        // Coordonnées lues sur le gabarit (toujours présent), jamais sur le
        // canvas — la page peut ne pas encore être rendue au moment du clic.
        element.onclick = (event) => {
          if (choosing.dragged() || !win.getSelection()?.isCollapsed) return;
          const rect = element.getBoundingClientRect();
          const info = nextViewports[pageNumber];
          if (!info) return;
          const x = (event.clientX - rect.left) / info.scale, y = (event.clientY - rect.top) / info.scale;
          if (!options.onPageClick?.(pageNumber, x, y)) void synctexEdit(pageNumber, x, y);
        };
      }

      // Follow any scrolling that occurs while rendering, including near the
      // end of a document that has become shorter. No await between the final
      // viewport check and the swap.
      let scroll = 0;
      while (current()) {
        // Le volet s'est fermé, ou la Lecture s'est ouverte entre-temps.
        if (!pdfOnScreen(options.right)) { keepForLater(); return; }
        let targetScroll = options.right.scrollTop;
        const aim = pages.length ? null : awaited, aimed = aim && nextPages[aim.page];
        if (aimed) {
          targetScroll = Math.max(0, aimed.offsetTop + aim.y * nextViewports[aim.page]!.scale - options.right.clientHeight / 2);
        } else {
          // Par la page qu'on voit, et non par la hauteur défilée : quelques
          // pixels de différence par page font une page entière au bout de cent.
          const anchor = pages.find(element => element && element.offsetTop + element.offsetHeight > targetScroll);
          const replacement = anchor && nextPages[Number(anchor.dataset.page)];
          if (anchor && replacement && anchor.offsetHeight) {
            targetScroll = replacement.offsetTop + (targetScroll - anchor.offsetTop) / anchor.offsetHeight * replacement.offsetHeight;
          }
        }
        scroll = Math.min(targetScroll, Math.max(0, staging.scrollHeight - options.right.clientHeight));
        const bottom = scroll + options.right.clientHeight;
        const visible = nextPages.filter((element): element is HTMLElement => Boolean(element)
          && element!.offsetTop + element!.offsetHeight >= scroll
          && element!.offsetTop <= bottom);
        if (!visible.length && nextPages[1]) visible.push(nextPages[1]);
        pagesVisibles.clear();
        for (const element of visible) pagesVisibles.add(Number(element.dataset.page));
        const missing = visible.filter(element => !liveCanvases.has(Number(element.dataset.page)));
        if (!missing.length) break;
        await Promise.all(missing.map(element => renderPage(Number(element.dataset.page))));
      }
      if (!current()) return;
      suspendLayout();
      options.marker.style.display = "none";
      // Preserve the shared marker when its old page is removed.
      options.right.appendChild(options.marker);
      options.right.querySelectorAll<HTMLElement>(".pdfpage").forEach(element => element.remove());
      showStatus("");
      const fragment = doc.createDocumentFragment();
      for (const element of nextPages) if (element) fragment.appendChild(element);
      options.right.appendChild(fragment);
      pages = nextPages;
      viewports = nextViewports;
      laidOut = nextDocument;
      committed = true;
      discardPreview = null;
      staging.remove();
      activeLayoutToken = token;
      drawnWidth = width;
      options.right.scrollTop = scroll;
      adopt(nextDocument, pdfPath, revision, nextDimensions);
      for (const listener of layoutListeners) { try { listener(); } catch (error) { console.warn("PDF layout:", error); } }
      rejoin();
      if (early) autoForwardSync(0);

      // Fill in variable page sizes after the first useful paint, yielding to
      // input every two pages. Keep the reader's current page at the same offset.
      let dimensionsInFlight = false;
      const finishDimensions = async (): Promise<void> => {
        for (let number = 1; number <= nextDocument.numPages && current() && !doc.hidden && pdfOnScreen(options.right); number++) {
          if (nextDimensions.has(number)) continue;
          const page = await pageFor(nextDocument, number);
          if (!current() || !pdfOnScreen(options.right)) return;
          sizePage(number, page.getViewport({scale: 1}));
          if (number % 2 === 0) await new Promise<void>(resolve => win.setTimeout(resolve, 0));
        }
      };
      resumeDimensions = () => {
        if (dimensionsInFlight || !current() || doc.hidden || !pdfOnScreen(options.right)) return;
        dimensionsInFlight = true;
        void finishDimensions().catch(error => console.warn("PDF dimensions:", error)).finally(() => {dimensionsInFlight = false;});
      };
      resumeDimensions();

      const IObserver = (win as unknown as {IntersectionObserver?: typeof IntersectionObserver}).IntersectionObserver;
      if (typeof IObserver === "function") {
        const observer = new IObserver((entries) => {
          if (!current()) return;
          for (const entry of entries) {
            const pageNumber = Number((entry.target as HTMLElement).dataset.page);
            if (!pageNumber) continue;
            if (!entry.isIntersecting) { pagesVisibles.delete(pageNumber); continue; }
            pagesVisibles.add(pageNumber);
            void renderPage(pageNumber).catch(error => console.warn("renderPage:", error));
          }
        }, {root: options.right, rootMargin: "150% 0%"});
        pageObserver = observer;
        for (const element of nextPages) if (element) observer.observe(element);
      } else {
        for (let pageNumber = 1; pageNumber <= nextDocument.numPages; pageNumber += 1) {
          if (!current()) return;
          await renderPage(pageNumber);
        }
      }
    } catch (error) {
      if (token === loadToken) {
        console.warn("loadPdf:", error);
        if (pdfDocument && activeLayoutToken) {
          options.setState("err", "Actualisation du PDF impossible — la dernière version reste affichée.");
        } else if (!restore && pdfDocument && loaded !== pdfDocument && resuming() && options.getPdfPath() === pdfPath) {
          // Le volet fermé n'a plus de pixels. En cas de compilation
          // illisible, repeindre la version gardée pour les notes, au bon
          // endroit, sans avancer son mtime ni charger de nouveau worker.
          options.setState("err", "Actualisation du PDF impossible — retour à la version précédente.");
          await preparePdf(true);
        } else {
          showStatus("PDF indisponible. Compile le document, puis réessaie.", true);
        }
      }
    } finally {
      discard();
      if (token === loadToken) loading = false;
    }
  };

  const requestView = (): void => {
    if (!options.isPdfMode || !options.channel || !pdfDocument) return;
    const requestedAt = now();
    if (requestedAt - lastRequestView < 250) return;
    lastRequestView = requestedAt;
    options.channel.postMessage({t: "want-view"});
  };
  const autoForwardSync = (delay = 350): void => {
    // Une ancienne demande bloquée ne doit pas empêcher le suivi du nouveau
    // curseur, même si la réponse tarde plus longtemps que le délai du suivi.
    if (underway && !underway()) cancelNavigation();
    const editor = options.getEditor();
    if (!editor || options.isPdfMode || !pdfDocument || !pdfOnScreen(options.right)) return;
    const place = followed(editor.getCursor());
    if (place === forwardPlace || wallNow() - lastEditAt < 300) return;
    forwardPlace = place;
    if (forwardTimer !== null) win.clearTimeout(forwardTimer);
    forwardTimer = win.setTimeout(() => { void synctexView(true); }, delay);
  };
  /** Le PDF reparaît à la page où on l'a laissé. Si le curseur a bougé entre-
   *  temps, il le rejoint, comme s'il l'avait suivi tout du long. */
  const rejoin = (): void => {
    if (!returning || laidOut !== pdfDocument) return;
    returning = false;
    const target = awaited;
    awaited = null;
    if (target) showMarker(target.page, target.y); else autoForwardSync(0);
  };

  // Recompilation EXTERNE (agent au terminal) : le canal « compiled » ne sonne
  // que pour la compilation interne. Sans cette veille du mtime, le pane
  // affiche une image périmée pendant que synctex répond pour le PDF neuf sur
  // disque — les sauts tombent « à côté ».
  // Les harnais de test montent ce contrôleur avec un `window` minimal.
  const pollTimer = closed || typeof win.setInterval !== "function" ? null : win.setInterval(() => {
    const pdfPath = options.getPdfPath();
    if (!pdfPath || !pdfDocument || doc.hidden || loading || statInFlight) return;
    statInFlight = true;
    const polledToken = loadToken;
    void win.fetch(`/statfile?path=${encodeURIComponent(pdfPath)}${options.tokenQuery || ""}`, {signal})
      .then((response) => response.ok ? response.json() as Promise<{mtime?: number}> : null)
      .then((stat) => {
        if (typeof stat?.mtime !== "number" || loading || polledToken !== loadToken || pdfPath !== options.getPdfPath()) return;
        if (watchedPath === pdfPath && watchedMtime !== null && stat.mtime !== watchedMtime) {
          void loadPdf();
          return;
        }
        watchedPath = pdfPath;
        watchedMtime = stat.mtime;
      })
      .catch(() => undefined)
      .finally(() => { statInFlight = false; });
  }, 2500);

  // Le début du glissé précède la sélection du PDF. Une iframe masquée par
  // l'hôte peut perdre le focus sans visibilitychange. Ne pas exiger le focus
  // au départ : le clic lui-même peut activer le lecteur.
  doc.addEventListener("pointerdown", (event) => {
    // Le second clic sélectionne souvent un mot du même passage. Il ne
    // relancerait pas le minuteur du premier clic. Garder le suivi automatique
    // dans la source, où un changement de passage le remplace déjà.
    if (!underway && options.getEditor()?.getWrapperElement().contains(event.target as Node)) return;
    cancelNavigation();
  }, true);
  win.addEventListener("blur", cancelNavigation);
  const releasePreview = (): void => {
    loadToken++;
    discardPreview?.();
    loading = false;
    suspendLayout(true);
    if (markerTimer !== null) win.clearTimeout(markerTimer);
    markerTimer = null;
    options.marker.remove();
    // Les gabarits gardent la place, pas les fermetures du rendu précédent.
    for (const element of pages) if (element) element.onclick = null;
    loads.close();
    pdfDocument = laidOut = sideDocument = null;
    dimensions.clear();
    options.onPreviewReleased?.();
  };
  const close = (): void => {
    if (closed) return;
    closed = true;
    cancelNavigation();
    ownReads?.abort();
    if (options.channel) options.channel.onmessage = null;
    releasePreview();
    if (pollTimer !== null) win.clearInterval(pollTimer);
    for (const element of pages) element?.remove();
    pages = []; viewports = [];
    layoutListeners.length = 0;
  };
  options.signal?.addEventListener("abort", close, {once: true});
  win.addEventListener("pagehide", (event) => {
    if (event.persisted) cancelNavigation();
    else close();
  });
  doc.addEventListener("visibilitychange", () => {
    if (closed) return;
    if (galleryClosed()) {
      cancelNavigation();
      reopenPreview ||= loading || !!pdfDocument;
      releasePreview();
    } else if (doc.hidden) cancelNavigation();
    else if (reopenPreview) void loadPdf();
    else {resumeDimensions(); if (options.isPdfMode) requestView();}
  });
  win.addEventListener("message", (event) => {
    const message = event.data as {type?: string} | null;
    if (event.source !== win.parent) return;
    if (win.parent !== win && message?.type === "atelier-goto-line") cancelNavigation();
    if (message?.type !== "atelier-tab-activated" || !options.isPdfMode) return;
    requestView();
    // PIEGES_CONNUS.md §4 : un iframe display:none→block ne redéclenche NI
    // visibilitychange NI IntersectionObserver dans ce WebView — si loadPdf()
    // a tourné pendant que l'onglet PDF était masqué, les entrées de l'IO
    // peuvent être figées à "non visible" même une fois l'onglet affiché.
    // Ré-observer chaque gabarit force une intersection fraîche.
    if (pageObserver) {
      const observer = pageObserver;
      observer.disconnect();
      for (const element of pages) { if (element) observer.observe(element); }
    }
  });
  if (!closed && options.channel) options.channel.onmessage = (event: MessageEvent) => {
    if (closed) return;
    const message = (event.data || {}) as SyncMessage;
    if (options.isPdfMode) {
      if (message.t === "compiled") void loadPdf();
      else if (message.t === "view" && message.page) showMarker(message.page, message.y || 0);
    } else if (message.t === "jump") void gesture((current) => follow(message, message.passage ?? null, current));
    else if (message.t === "want-view") void synctexView();
  };

  return {
    loadPdf,
    showMarker,
    bring,
    whereIs: line => paragraphAt({line, ch: 0}).catch(() => null),
    reader: () => laidOut && readerOf(laidOut),
    synctexView,
    synctexEdit,
    autoForwardSync: () => autoForwardSync(),
    jumpToLine,
    requestView,
    noteEdit: () => {
      // Une réponse au clic sur le PDF ne doit pas déplacer le curseur
      // une fois la frappe reprise, ni ouvrir un autre chapitre.
      lastEditAt = wallNow();
      cancelNavigation();
    },
    handleResize: (width: number, back = false) => {
      if (closed || !pdfDocument) return;
      returning ||= back;
      if (!pdfOnScreen(options.right)) { suspendLayout(true); return; }
      if (fits(width)) { resumeDimensions(); rejoin(); }
      // Une mise en page est en route pour cette largeur, ou va la mesurer.
      else if (!loading || (nextWidth && !suits(nextWidth, width))) void loadPdf();
    },
    hasDocument: () => Boolean(pdfDocument),
    pageSize: async (page: number) => {
      const viewport = await viewportOf(page).catch(() => null);
      return viewport && {width: viewport.width, height: viewport.height};
    },
    pageText: (page: number) => itemsOf(page).catch(() => null),
    pageElement: (page: number) => pages[page] || null,
    onLayout: (listener: () => void) => { layoutListeners.push(listener); },
  };
}
