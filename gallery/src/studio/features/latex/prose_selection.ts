/** La sélection du texte lu (mode Lecture).
 *
 *  La prose n'est pas un champ : c'est le navigateur qui tient la sélection,
 *  d'un nœud de la page à un autre. Deux façons de la perdre, et les deux
 *  choisissaient d'un coup la moitié du chapitre :
 *  - la page se redessine dessous, parce que l'agent vient d'écrire ;
 *  - la souris passe sur ce qui n'est pas la prose (le plan au bord, une note en
 *    marge, la barre du haut). Pour le navigateur, ces éléments sont au début ou
 *    à la fin du document : il choisit tout jusque-là. */
import {keptRange, type TextRange} from "../../core/kept_range";
import {diffLines, diffTokens} from "../../core/text_diff";

export interface ProseSelectionOptions {
  /** Le texte lu, un enfant par bloc. */
  prose: HTMLElement;
  /** Le panneau où il défile. */
  pane: HTMLElement;
  window: Window;
  /** La prose est-elle à l'écran ? Le même panneau montre aussi le PDF. */
  isReading(): boolean;
  /** Le geste est fini : la sélection ne bougera plus. */
  onChosen(): void;
}

export interface ProseSelection {
  /** Du texte est en train d'être choisi, bouton enfoncé : ne rien redessiner. */
  choosing(): boolean;
  /** Redessiner la prose sans changer ce qui est choisi. Vrai si la sélection a
   *  dû être reposée, ou retirée faute de texte. */
  keep(blocks: () => readonly HTMLElement[], redraw: () => void): boolean;
}

/** Ce qui flotte sur la prose et a son propre texte. */
const NOTE = ".tex-sidenote";
const CONTROLS = "button, input, textarea, select, .tr-cut";
const BAR = ".doc-bar", RAIL = ".tr-marge";

export function createProseSelection({prose, pane, window: win, isReading, onChosen}: ProseSelectionOptions): ProseSelection {
  const doc = prose.ownerDocument;
  /** Le texte où le geste a commencé, et dont la sélection ne sort pas. */
  let field: HTMLElement | null = null;
  let mouse = {x: 0, y: 0};

  /** La sélection va jusqu'au texte affiché le plus proche de la souris, jamais
   *  au-delà. Le navigateur la fait suivre tant que la souris est sur le texte. */
  const settle = (): void => {
    const selection = win.getSelection();
    if (!field || !selection?.rangeCount || !field.contains(selection.anchorNode) || field.contains(selection.focusNode)) return;
    const spot = nearest(field, pane, mouse);
    if (spot && field.contains(spot.startContainer)) selection.extend(spot.startContainer, spot.startOffset);
  };
  // À chaque image : le défilement au bord du panneau étend aussi la sélection,
  // souris immobile.
  const follow = (): void => {
    if (!field) return;
    settle();
    win.requestAnimationFrame?.(follow);
  };
  const mark = (on: boolean): void => {
    doc.documentElement.classList.toggle("tex-choosing", on);
    if (field && field !== prose) field.classList.toggle("choosing", on);
  };
  const release = (): void => {
    if (!field) return;
    settle();
    mark(false);
    field = null;
    onChosen();
  };
  pane.addEventListener("pointerdown", (event) => {
    const target = event.target as Element;
    if (!isReading() || event.button !== 0 || target.closest(CONTROLS) || !(target === pane || prose.contains(target))) return;
    field = target.closest<HTMLElement>(NOTE) ?? prose;
    mouse = {x: event.clientX, y: event.clientY};
    mark(true);
    win.requestAnimationFrame?.(follow);
  });
  win.addEventListener("pointermove", (event) => {
    if (!field) return;
    mouse = {x: event.clientX, y: event.clientY};
    // Bouton relâché hors de la fenêtre.
    if (!event.buttons) release();
  });
  win.addEventListener("pointerup", release);
  win.addEventListener("pointercancel", release);
  // Un geste qui part de la barre ou du plan ne choisit rien : il prenait tout
  // depuis la première ligne. (`user-select: none` n'y suffit pas : WebKit part
  // alors du texte le plus proche.)
  doc.addEventListener("mousedown", (event) => {
    const target = event.target as Element;
    if (isReading() && (target.closest(RAIL) || (target.closest(BAR) && !target.closest(CONTROLS)))) event.preventDefault();
  });

  prose.addEventListener("copy", (event) => {
    const selection = win.getSelection(), text = selection?.rangeCount && !selection.isCollapsed ? copied(selection.getRangeAt(0)) : null;
    if (!text || !event.clipboardData) return;
    event.clipboardData.setData("text/plain", text.plain);
    event.clipboardData.setData("text/html", text.html);
    event.preventDefault();
  });

  const keep = (blocks: () => readonly HTMLElement[], redraw: () => void): boolean => {
    const selection = win.getSelection?.();
    const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
    if (!selection || !range || !prose.contains(range.commonAncestorContainer)) { redraw(); return false; }
    const {startContainer, startOffset, endContainer, endOffset} = range;
    const backwards = selection.anchorNode === endContainer && selection.anchorOffset === endOffset;
    const a = textOf(blocks()), chosen = {from: offsetOf(prose, startContainer, startOffset), to: offsetOf(prose, endContainer, endOffset)};
    redraw();
    const kept = followed(chosen, a, textOf(blocks()));
    const there = range.startContainer === startContainer && range.startOffset === startOffset
      && range.endContainer === endContainer && range.endOffset === endOffset;
    if (there && kept) return false;
    const next = kept && rangeOf(blocks(), kept);
    if (!next) selection.removeAllRanges();
    else if (backwards) selection.setBaseAndExtent(next.endContainer, next.endOffset, next.startContainer, next.startOffset);
    else selection.setBaseAndExtent(next.startContainer, next.startOffset, next.endContainer, next.endOffset);
    return true;
  };

  return {choosing: () => field !== null, keep};
}

/** Ce qui part dans le presse-papiers quand une formule est choisie : elle, comme
 *  dans le .tex. KaTeX l'écrit deux fois dans la page, pour l'œil et pour la voix,
 *  et le navigateur copiait les deux ; ou rien, dans un bloc qui dort. */
function copied(range: Range): {plain: string; html: string} | null {
  const doc = range.startContainer.ownerDocument!, whole = range.cloneRange();
  const formulaAt = (node: Node): Element | null | undefined =>
    (node.nodeType === 1 ? node as Element : node.parentElement)?.closest(".katex-display, .katex");
  const first = formulaAt(whole.startContainer), last = formulaAt(whole.endContainer);
  if (first) whole.setStartBefore(first);
  if (last) whole.setEndAfter(last);
  const page = doc.createElement("div");
  page.append(whole.cloneContents());
  const formulas = [...page.querySelectorAll(".katex")];
  if (!formulas.length) return null;
  for (const formula of formulas) {
    const display = formula.closest(".katex-display"), tex = formula.querySelector("annotation")?.textContent ?? "";
    (display ?? formula).replaceWith(!display ? `$${tex}$` : /^\\begin\{(?:align|gather)\*/.test(tex) ? tex : `\\[${tex}\\]`);
  }
  page.querySelectorAll(".tex-ref").forEach((reference) => reference.replaceWith(...reference.childNodes));
  page.querySelectorAll("button, img, .tr-cut, .tr-cut-text").forEach((control) => control.remove());
  const read = (node: Node): string => {
    if (node.nodeType === 3) return (node.nodeValue ?? "").replace(/\s+/g, " ");
    const inside = [...node.childNodes].map(read).join("");
    if (node.nodeName === "BR") return "\n";
    if (node.nodeName === "LI") return `\n${inside}\n`;
    return /^(?:P|H\d|[UO]L|FIGURE|FIGCAPTION)$/.test(node.nodeName) ? `\n\n${inside}\n\n` : inside;
  };
  return {plain: read(page).replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim(), html: page.innerHTML};
}

/** Où ces signes de `a` se retrouvent dans `b` : au mot près là où est la
 *  sélection, au bloc près ailleurs. */
function followed(chosen: TextRange, a: string, b: string): TextRange | null {
  return keptRange(chosen, diffLines(a, b).flatMap((block) => {
    const {fromA, toA, fromB, toB} = block;
    if (toA <= chosen.from || fromA >= chosen.to) return [block];
    return diffTokens(a.slice(fromA, toA), b.slice(fromB, toB))
      .map((words) => ({fromA: fromA + words.fromA, toA: fromA + words.toA, fromB: fromB + words.fromB, toB: fromB + words.toB}));
  }));
}

/** Le texte des blocs, un par ligne. */
function textOf(blocks: readonly HTMLElement[]): string {
  return blocks.map((block) => block.textContent ?? "").join("\n");
}

/** Place d'un point de la page dans `textOf`. */
function offsetOf(prose: HTMLElement, node: Node, offset: number): number {
  const before = prose.ownerDocument.createRange();
  before.setStart(prose, 0);
  before.setEnd(node, offset);
  // Un saut de ligne par bloc déjà passé.
  let block: Node = node;
  while (block !== prose && block.parentNode !== prose) block = block.parentNode!;
  const passed = block === prose ? offset : Array.prototype.indexOf.call(prose.childNodes, block);
  return before.toString().length + passed;
}

/** La plage de la page qui couvre ces signes de `textOf`. */
export function rangeOf(blocks: readonly HTMLElement[], {from, to}: TextRange): Range | null {
  const doc = blocks[0]?.ownerDocument;
  if (!doc) return null;
  let range: Range | null = null, at = 0;
  for (const block of blocks) {
    const texts = doc.createTreeWalker(block, 4 /* NodeFilter.SHOW_TEXT */);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const end = at + (node.textContent ?? "").length;
      if (!range && from < end) {
        range = doc.createRange();
        range.setStart(node, Math.max(0, from - at));
      }
      if (range && to <= end) {
        range.setEnd(node, Math.max(0, to - at));
        return range;
      }
      at = end;
    }
    at += 1;
  }
  return null;
}

/** Le point de ce texte le plus proche de la souris, dans ce qui se voit. */
function nearest(field: HTMLElement, pane: HTMLElement, mouse: {x: number; y: number}): Range | null {
  const doc = field.ownerDocument, view = pane.getBoundingClientRect(), box = field.getBoundingClientRect();
  const {paddingLeft, paddingRight} = doc.defaultView!.getComputedStyle(field);
  const within = (at: number, least: number, most: number): number => Math.max(least, Math.min(most, at));
  return doc.caretRangeFromPoint?.(
    within(mouse.x, box.left + Number.parseFloat(paddingLeft) + 1, box.right - Number.parseFloat(paddingRight) - 1),
    within(mouse.y, Math.max(view.top, box.top) + 1, Math.min(view.bottom, box.bottom) - 1),
  ) ?? null;
}
