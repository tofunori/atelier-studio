/** La révision sur les pages du PDF, reliée à celle de l'éditeur.
 *
 *  `page_marks.ts` dit ce qu'une page montre d'une révision ; ici, quand le lui
 *  demander, comment le dessiner et ce qu'un clic en fait. Une thèse a des centaines
 *  de passages : les pages se lisent une à la fois, celles qu'on voit d'abord, par
 *  petits bouts qui ne retiennent jamais l'écran. */
import type {ReviewedPassage, Revision, StudioEditor} from "../../core/editor_contract";
import {PageMarker, pageMarks, REACH, readPrintedPage, type PageMark, type PageMarksOptions, type PrintedPage} from "./page_marks";
import type {Box} from "./pdf_selection";
import type {LatexPdfSyncController, PaintedPage, PdfReader} from "./pdf_sync";

export interface PdfReviewOptions {
  /** Le volet du PDF. */
  right: HTMLElement;
  getEditor(): StudioEditor | null;
  sync: Pick<LatexPdfSyncController, "bring" | "reader" | "showMarker" | "whereIs">;
  isShown(): boolean;
  /** Ce PDF vient-il de ce bout de texte tel qu'il est à présent ? */
  upToDate(from: number, to: number): boolean;
  /** Montre ce passage dans l'éditeur. */
  open(rank: number): void;
  window?: Window;
}

export interface PdfReview {
  /** Une page vient de se peindre. Se termine quand ses marques sont posées. */
  paint(page: PaintedPage): Promise<void>;
  /** La révision ou son passage courant a changé, ou le volet reparaît. */
  refresh(): void;
  /** Oublie le PDF fermé, même si la révision du source reste ouverte. */
  release(): void;
  /** Vrai : ce point de la page est dans un passage, que l'éditeur montre. */
  clickAt(page: number, x: number, y: number): boolean;
  /** Amène le PDF à ce passage, s'il n'y est pas déjà. */
  show(rank: number): Promise<void>;
}

/** Une page peinte, et ce qu'on y a dessiné. */
interface Sheet {
  readonly painted: PaintedPage;
  shown: Revision | null;
  marks: readonly PageMark[];
  /** Ce que `layer` montre, tel qu'on l'a écrit. */
  drawn: string;
  layer: HTMLElement | null;
  finish(): void;
}

const NOTHING_DRAWN = "[]";

/** Temps de calcul d'affilée, et pause dans la frappe avant de relire les pages, en ms. */
const SLICE = 8, SETTLED = 250;
// Trois fenêtres de recherche complètes. Un saut SyncTeX peut examiner
// plusieurs pages lointaines sans que le volet peigne une seule feuille.
const MAX_PRINTED = 3 * (2 * REACH + 1);

const spread = (boxes: readonly Box[], x: number, y: number, around = 0): boolean => boxes.some(({left, top, right, bottom}) =>
  x >= left - around && x <= right + around && y >= top - around && y <= bottom + around);
/** De quoi attraper un filet de deux pixels à la souris. */
const grip = ({shape, x, top, bottom}: PageMark["rules"][number]): Box => shape === "line"
  ? {left: x - 6, right: x + 6, top, bottom} : {left: x - 4, right: x + 12, top: top - 5, bottom: bottom + 5};

export function createPdfReview(options: PdfReviewOptions): PdfReview {
  const {right, sync} = options, win = options.window ?? window, doc = win.document;
  const sheets = new Set<Sheet>();
  let pages = new WeakMap<PdfReader, Map<number, PrintedPage>>();
  // Ce qu'on a lu d'une révision sert d'une page à l'autre ; un passage cherché seul
  // a son propre lecteur, pour ne pas effacer celui-là.
  let marker = new PageMarker(), single = new PageMarker();
  let last: Revision | null = null, timer: number | null = null, painting: symbol | null = null, isOpening = false, lastRequest = 0;

  const getReview = (): Revision | null => options.getEditor()?.getReview?.() ?? null;
  const isInPane = ({painted: {element}}: Sheet): boolean => right.contains(element);
  /** Distance d'une feuille à ce qu'on voit. Celles qui attendent d'entrer dans le
   *  volet d'abord : elles paraîtront avec leurs marques. */
  const distanceTo = (sheet: Sheet): number => {
    const {element: {offsetTop, offsetHeight}} = sheet.painted, {scrollTop, clientHeight} = right;
    return isInPane(sheet) ? Math.max(0, offsetTop - scrollTop - clientHeight, scrollTop - offsetTop - offsetHeight) : -1;
  };
  const nearestFirst = (some: Iterable<Sheet>): Sheet[] => [...some].map(sheet => ({sheet, away: distanceTo(sheet)}))
    .sort((a, b) => a.away - b.away || a.sheet.painted.page - b.sheet.painted.page).map(({sheet}) => sheet);

  // ── Lire ──────────────────────────────────────────────────────────────────────

  const pagesOf = (reader: PdfReader): Map<number, PrintedPage> => {
    let known = pages.get(reader);
    if (!known) pages.set(reader, known = new Map());
    return known;
  };
  /** Cette page et ses voisines : un paragraphe continue de l'une à l'autre. */
  const read = async (reader: PdfReader, page: number): Promise<Map<number, PrintedPage>> => {
    const known = pagesOf(reader), wanted = Array.from({length: 2 * REACH + 1}, (_, index) => page - REACH + index);
    // Une recherche en cours garde ses voisines, même si une autre fenêtre
    // de lecture chasse ces pages du cache pendant son calcul.
    const nearby = new Map<number, PrintedPage>();
    await Promise.all(wanted.map(async number => {
      if (number < 1 || number > reader.pages) return;
      let printed = known.get(number);
      if (!printed) {
        const text = await reader.read(number);
        // Le volet a pu être fermé et le même lecteur rouvert entre-temps.
        // Un résultat tardif ne doit plus parcourir ni indexer ces pages.
        if (!text || pages.get(reader) !== known) return;
        printed = known.get(number) ?? readPrintedPage(text, (font, letter) => reader.width(font, letter));
      }
      nearby.set(number, printed);
      known.delete(number);
      known.set(number, printed);
      if (known.size > MAX_PRINTED) known.delete(known.keys().next().value!);
    }));
    return nearby;
  };
  const question = (known: Map<number, PrintedPage>, number: number, revision: Revision): PageMarksOptions | null => {
    const page = known.get(number);
    return page ? {revision, page, near: distance => known.get(number + distance) ?? null, upToDate: options.upToDate} : null;
  };
  /** Ce que cette page montre ; null : la révision a changé entre-temps. */
  const find = async (sheet: Sheet, revision: Revision): Promise<readonly PageMark[] | null> => {
    const {page, reader} = sheet.painted, index = pages;
    const nearby = await read(reader, page);
    if (pages !== index || getReview() !== revision || !sheets.has(sheet)) return null;
    const asked = question(nearby, page, revision), steps = asked && marker.marks(asked);
    while (steps) {
      if (pages !== index || getReview() !== revision || !sheets.has(sheet)) return null;
      const until = win.performance.now() + SLICE;
      do {
        const {done, value} = steps.next();
        if (done) return value;
      } while (win.performance.now() < until);
      await new Promise(resolve => { win.setTimeout(resolve, 0); });
    }
    return [];
  };

  // ── Dessiner ──────────────────────────────────────────────────────────────────

  const showCurrent = (): void => {
    const current = String(options.getEditor()?.currentPassage?.() ?? -1);
    for (const {layer, shown} of sheets) {
      // Les rangs d'une révision qui a perdu un passage ne valent plus rien.
      if (layer && shown?.passages.length === last?.passages.length) for (const passage of layer.children) passage.classList.toggle("is-current", (passage as HTMLElement).dataset.passage === current);
    }
  };
  const clear = (sheet: Sheet): void => {
    sheet.layer?.remove();
    Object.assign(sheet, {layer: null, marks: [], drawn: NOTHING_DRAWN, shown: null});
    sheet.finish();
  };
  const fill = (sheet: Sheet, marks: readonly PageMark[]): void => {
    const {element, width, height} = sheet.painted, share = (part: number, whole: number): string => `${(part / whole * 100).toFixed(3)}%`;
    const piece = (name: string, {left, top, right: end, bottom}: Box): HTMLElement => {
      const mark = doc.createElement("i");
      mark.className = name;
      Object.assign(mark.style, {left: share(left, width), top: share(top, height)});
      if (end > left) mark.style.width = share(end - left, width);
      if (bottom > top) mark.style.height = share(bottom - top, height);
      return mark;
    };
    if (!marks.length) { sheet.layer?.remove(); sheet.layer = null; return; }
    const layer = sheet.layer ?? doc.createElement("div");
    layer.replaceChildren(...marks.map(({rank, words, rules}) => {
      const passage = doc.createElement("div");
      passage.dataset.passage = String(rank);
      passage.append(...words.map(box => piece("pdf-new-words", box)),
        ...rules.map(({tone, shape, x, top, bottom}) => piece(`pdf-${shape} is-${tone}`, {left: x, right: x, top, bottom})));
      return passage;
    }));
    if (sheet.layer) return;
    // Une feuille neuve entre dans le volet avec ses marques ; une page qu'on a déjà
    // sous les yeux les voit venir.
    layer.className = isInPane(sheet) ? "pdf-review is-coming" : "pdf-review";
    layer.setAttribute("aria-hidden", "true");
    element.append(sheet.layer = layer);
  };
  const draw = (sheet: Sheet, revision: Revision, marks: readonly PageMark[]): void => {
    const drawn = JSON.stringify(marks.map(({rank, words, rules}) => ({rank, words, rules})));
    // Une lettre tapée laisse presque toujours la page telle quelle.
    if (drawn !== sheet.drawn) fill(sheet, marks);
    Object.assign(sheet, {shown: revision, marks, drawn});
    showCurrent();
    sheet.finish();
  };

  /** Une page à la fois, tant qu'il en reste une qui ne montre pas cette révision ;
   *  pendant qu'on écrit, seulement celles qui attendent d'entrer dans le volet. */
  const run = async (): Promise<void> => {
    if (painting) return;
    // Une lecture de l'ancien PDF peut encore attendre son worker lors
    // de la réouverture. Elle ne doit ni bloquer ni arrêter la suivante.
    const job = painting = Symbol();
    try {
      while (painting === job && options.isShown()) {
        const revision = getReview(), sheet = revision && nearestFirst(sheets).find(one => one.shown !== revision && (timer === null || !isInPane(one)));
        if (!revision || !sheet) break;
        const marks = await find(sheet, revision).catch((error: unknown) => { console.warn("PDF review:", error); return []; });
        if (painting === job && marks && sheets.has(sheet)) draw(sheet, revision, marks);
      }
    } finally {
      if (painting === job) painting = null;
    }
  };
  const plan = (delay: number): void => {
    if (timer !== null) win.clearTimeout(timer);
    timer = win.setTimeout(() => { timer = null; void run(); }, delay);
  };
  const clearIndex = (): void => {
    if (timer !== null) win.clearTimeout(timer);
    timer = null;
    lastRequest++;
    painting = null;
    pages = new WeakMap();
    marker = new PageMarker();
    single = new PageMarker();
  };

  /** Une feuille sans son image, ou repeinte, n'est plus à l'écran : rien n'en est
   *  gardé, ni des pages lues pour elle. */
  const forget = (repainted?: HTMLElement): void => {
    for (const sheet of sheets) {
      const {element} = sheet.painted;
      if (element === repainted || !element.isConnected || !element.querySelector("canvas")) { sheets.delete(sheet); clear(sheet); }
    }
    for (const reader of new Set([...sheets].map(({painted}) => painted.reader))) {
      const kept = [...sheets].filter(({painted}) => painted.reader === reader).map(({painted}) => painted.page), known = pagesOf(reader);
      for (const number of known.keys()) if (!kept.some(page => Math.abs(page - number) <= REACH)) known.delete(number);
    }
  };

  // ── Aller d'un côté à l'autre ─────────────────────────────────────────────────

  const bring = (page: number, {words, rules}: PageMark): void => {
    const lines = [...words, ...rules];
    sync.bring(page, Math.min(...lines.map(({top}) => top)), Math.max(...lines.map(({bottom}) => bottom)));
  };
  /** Ce passage, sur cette page ; sans attendre que les autres y soient cherchés. */
  const markOn = async (reader: PdfReader, page: number, revision: Revision, passage: ReviewedPassage): Promise<PageMark | null> => {
    const index = pages;
    const nearby = await read(reader, page);
    if (pages !== index || getReview() !== revision) return null;
    const asked = question(nearby, page, {text: revision.text, base: revision.base, passages: [passage]});
    return asked && (pageMarks(asked, single)[0] ?? null);
  };

  return {
    paint(painted) {
      forget(painted.element);
      return new Promise(finish => {
        sheets.add({painted, shown: null, marks: [], drawn: NOTHING_DRAWN, layer: null, finish});
        if (getReview()) void run(); else finish();
      });
    },
    release() {
      // Même sans marque, la feuille garde un lecteur qui capture le
      // document pdf.js et ses pages. Le cadre peut survivre à Échap.
      clearIndex();
      for (const sheet of sheets) clear(sheet);
      sheets.clear();
      last = null;
    },
    refresh() {
      forget();
      const revision = getReview();
      if (!revision) {
        if (last) clearIndex();
        for (const sheet of sheets) clear(sheet);
      } else if ([...sheets].some(({shown}) => shown !== revision)) {
        // Une lettre tapée ne déplace pas les marques : on attend la fin du mot. Un
        // passage de plus ou de moins se voit tout de suite.
        plan(revision !== last && last?.passages.length === revision.passages.length ? SETTLED : 0);
      }
      last = revision;
      showCurrent();
    },
    clickAt(page, x, y) {
      const revision = getReview(), sheet = [...sheets].find(one => one.painted.page === page && isInPane(one));
      if (!revision || !sheet) return false;
      const asked = sheet.shown === revision ? null : question(pagesOf(sheet.painted.reader), page, revision), marks = asked ? pageMarks(asked, marker) : sheet.marks;
      const hit = marks.find(({words}) => spread(words, x, y, 1.5)) ?? marks.find(({rules}) => spread(rules.map(grip), x, y)) ?? marks.find(({area}) => spread(area, x, y, 1.5));
      if (!hit) return false;
      lastRequest += 1;
      isOpening = true;
      try { options.open(hit.rank); } finally { isOpening = false; }
      return true;
    },
    async show(rank) {
      const revision = getReview(), passage = revision?.passages[rank];
      // Un clic dans le PDF : on y est.
      if (!revision || !passage || isOpening || !options.isShown()) return;
      const request = ++lastRequest, isWanted = (): boolean => request === lastRequest && options.isShown() && getReview() === revision;
      for (const {painted: {page, reader}, shown, marks} of nearestFirst([...sheets].filter(isInPane))) {
        const mark = shown === revision ? marks.find(one => one.rank === rank) : await markOn(reader, page, revision, passage);
        if (!isWanted()) return;
        if (mark) { bring(page, mark); return; }
      }
      const first = passage.retouches[0]?.marks[0]?.fromB ?? passage.fromB, line = options.getEditor()?.posFromIndex(first).line ?? 0;
      const place = await sync.whereIs(line), reader = sync.reader();
      if (!place || !reader || !isWanted()) return;
      for (const page of [place.page, place.page + 1, place.page - 1]) {
        const mark = await markOn(reader, page, revision, passage);
        if (!isWanted()) return;
        if (mark) { bring(page, mark); return; }
      }
      sync.showMarker(place.page, place.y);
    },
  };
}
