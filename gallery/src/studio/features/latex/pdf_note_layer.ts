/** Couche des annotations sur le PDF de la vue scindée (variante B,
 *  2026-11-09) : les notes posées sur le PDF compilé et celles du .tex,
 *  voile franc + trait de la couleur de la note, pastille numérotée dans la
 *  marge de la page. Les pages sont remplacées à chaque mise en page
 *  (pdf_sync.ts) : la couche se repose sur chaque nouveau gabarit. */
import {
  locateOnPage, noteColorName, pageTextItems, pinSide, spreadPins, textBounds,
  type StoredPdfAnnotation,
} from "../annotation_notes";
import type {LatexPdfLayerNote} from "./annotations";

type TextItems = Array<{str?: string; transform?: number[]; width?: number; height?: number}>;

export interface PdfNoteLayerOptions {
  right: HTMLElement;
  notes(): LatexPdfLayerNote[];
  marks(): StoredPdfAnnotation[];
  pageSize(page: number): Promise<{width: number; height: number} | null>;
  pageText(page: number): Promise<TextItems | null>;
  onPick(id: string): void;
  document?: Document;
  window?: Window;
}

export interface PdfNoteLayer {
  redraw(): void;
  /** Le volet peut garder ses gabarits et recevoir un autre document. */
  release(): void;
}

interface Citation {
  text: string;
  top?: number;
  /** undefined : à chercher. null : introuvable dans cette version du PDF. */
  rects?: number[][] | null;
}

interface PageIndex {
  citations: Map<string, Citation>;
  bounds?: {min: number; max: number};
}

export function createPdfNoteLayer(options: PdfNoteLayerOptions): PdfNoteLayer {
  const doc = options.document || document;
  const win = options.window || window;
  const pages = new Map<number, PageIndex>();
  const waiting = new Set<number>();
  const reading = new Set<PageIndex>();
  let timer: number | null = null;

  // Ne pas envoyer un manuscrit entier à PDF.js pendant que ses premières
  // pages s'affichent. La file ne contient que des numéros de page.
  function pump(): void {
    for (const page of waiting) {
      if (reading.size >= 4) break;
      waiting.delete(page);
      const index = pages.get(page);
      if (!index || reading.has(index)) continue;
      reading.add(index);
      void locate(page, index);
    }
  }

  // Une seule lecture pour les marges et toutes les citations d'une page.
  // Une recompilation peut remplacer cette page pendant la lecture.
  const locate = async (page: number, index: PageIndex): Promise<void> => {
    try {
      const [items, size] = await Promise.all([options.pageText(page), options.pageSize(page)]);
      if (pages.get(page) !== index || !items || !size) return;
      const text = pageTextItems(items, size.height);
      if (!index.bounds) {
        const spans = text.filter(item => item.str.trim().length > 2).map(item => ({left: item.x, right: item.x + item.width}));
        index.bounds = textBounds(spans, size.width);
      }
      for (const citation of index.citations.values()) {
        if (citation.rects === undefined) citation.rects = locateOnPage(text, citation.text, citation.top ?? null, size);
      }
      schedule();
    } catch (error) {
      if (pages.get(page) === index) console.warn("PDF annotations:", error);
    } finally {
      if (reading.delete(index)) pump();
    }
  };

  const indexPage = (page: number, notes: LatexPdfLayerNote[]): PageIndex => {
    const index: PageIndex = pages.get(page) ?? {citations: new Map()};
    const current = new Map<string, Citation>();
    let missing = !index.bounds;
    for (const {id, text, top, rects} of notes) {
      if (rects?.length || !text) continue;
      const previous = index.citations.get(id);
      const citation: Citation = previous?.text === text && previous.top === top ? previous : {text, top};
      if (citation.rects === undefined) missing = true;
      current.set(id, citation);
    }
    index.citations = current;
    pages.set(page, index);
    if (missing && !reading.has(index)) waiting.add(page);
    return index;
  };

  const veil = (rect: number[], color: string, kind: string): HTMLElement => {
    const element = doc.createElement("div");
    element.className = `atelier-note-veil note-c-${color}${kind === "ul" ? " is-under" : kind === "st" ? " is-strike" : ""}`;
    element.style.left = `${(rect[0] || 0) * 100}%`;
    element.style.top = `${(rect[1] || 0) * 100}%`;
    element.style.width = `${(rect[2] || 0) * 100}%`;
    element.style.height = `${(rect[3] || 0) * 100}%`;
    return element;
  };

  const drawPage = (element: HTMLElement, page: number, height: number, notes: LatexPdfLayerNote[], marks: StoredPdfAnnotation[]): void => {
    const index = notes.length ? indexPage(page, notes) : null;
    const layer = doc.createElement("div");
    layer.className = "atelier-note-layer";
    for (const mark of marks) for (const rect of mark.rects || []) layer.appendChild(veil(rect, noteColorName(mark.color), mark.kind || "hl"));
    const pins: Array<{note: LatexPdfLayerNote; side: "left" | "right"; top: number}> = [];
    for (const note of notes) {
      const rects = note.rects?.length ? note.rects : index?.citations.get(note.id)?.rects;
      if (!rects?.length) continue;
      for (const rect of rects) layer.appendChild(veil(rect, note.color, "hl"));
      const first = rects[0]!;
      pins.push({note, side: pinSide(first), top: ((first[1] || 0) + (first[3] || 0) / 2) * height});
    }
    const edge = index?.bounds ?? {min: 0.12, max: 0.88};
    for (const side of ["left", "right"] as const) {
      const group = pins.filter(pin => pin.side === side).sort((a, b) => a.top - b.top);
      const tops = spreadPins(group.map(pin => pin.top), height);
      group.forEach((pin, index) => {
        const button = doc.createElement("button");
        button.type = "button";
        button.className = `atelier-note-pin note-c-${pin.note.color}${pin.note.agent ? " is-agent" : ""}`;
        button.dataset.note = pin.note.id;
        button.textContent = String(pin.note.number);
        button.title = pin.note.title;
        button.setAttribute("aria-label", `Annotation ${pin.note.number}${pin.note.title ? ` : ${pin.note.title}` : ""}`);
        // centre de la pastille à 18 px du bord du texte, dans la marge
        // (jamais hors de la feuille : marges étroites, page réduite)
        button.style.left = side === "left" ? `max(12px, calc(${edge.min * 100}% - 18px))` : `min(calc(100% - 12px), calc(${edge.max * 100}% + 18px))`;
        button.style.top = `${tops[index]}px`;
        button.addEventListener("click", pick);
        layer.appendChild(button);
      });
    }
    element.appendChild(layer);
  };

  const pick = (event: MouseEvent): void => {
    event.stopPropagation();
    const id = (event.currentTarget as HTMLElement).dataset.note;
    if (id) options.onPick(id);
  };
  const clearLayers = (): void => {
    options.right.querySelectorAll(".pdfpage > .atelier-note-layer").forEach(element => element.remove());
  };
  const redraw = (): void => {
    timer = null;
    // Un seul tri pour le document. Lire les hauteurs avant d'écrire dans
    // le DOM évite de forcer une mise en page par feuille annotée.
    const byPage = new Map<number, {notes: LatexPdfLayerNote[]; marks: StoredPdfAnnotation[]}>();
    const group = (page: number) => {
      let items = byPage.get(page);
      if (!items) { items = {notes: [], marks: []}; byPage.set(page, items); }
      return items;
    };
    for (const note of options.notes()) if (note.page) group(note.page).notes.push(note);
    for (const mark of options.marks()) if (mark.page) group(Number(mark.page)).marks.push(mark);
    const visible = new Set<number>();
    const draw: Array<() => void> = [];
    if (byPage.size) for (const element of options.right.querySelectorAll<HTMLElement>(".pdfpage")) {
      const page = Number(element.dataset.page), items = byPage.get(page);
      if (!items) continue;
      if (items.notes.length) visible.add(page);
      const height = element.clientHeight || parseFloat(element.style.height) || 1000;
      draw.push(() => drawPage(element, page, height, items.notes, items.marks));
    }
    waiting.clear();
    for (const [page, index] of pages) if (!visible.has(page)) {
      index.citations.clear();
      pages.delete(page);
    }
    clearLayers();
    for (const paint of draw) paint();
    pump();
  };
  function schedule(): void {
    if (timer !== null) return;
    timer = win.setTimeout(redraw, 40);
  }
  // Le contrôleur PDF signale chaque mise en page via onLayout.
  const release = (): void => {
    if (timer !== null) win.clearTimeout(timer);
    timer = null;
    waiting.clear();
    reading.clear();
    for (const index of pages.values()) index.citations.clear();
    pages.clear();
    clearLayers();
  };
  return {redraw: schedule, release};
}
