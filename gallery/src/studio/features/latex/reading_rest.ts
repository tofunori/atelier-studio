/** Le texte loin de l'écran attend son tour (mode Lecture).
 *
 *  Mettre en page une thèse entière figeait la fenêtre deux secondes dans
 *  WebKit, pour les deux écrans qu'on regarde. Un bloc endormi garde sa place
 *  par une hauteur écrite, connue ou estimée, et le navigateur ne fait rien de
 *  ce qu'il contient. L'écran et ses abords se réveillent tout de suite ; le
 *  reste suit par petites tranches, du plus proche au plus loin.
 *
 *  Rien ne bouge pendant ce temps : ce qu'un bloc a de plus ou de moins que sa
 *  hauteur écrite est repris par le bloc endormi le plus loin du même côté. */

export interface ReadingRestOptions {
  prose: HTMLElement;
  /** Le panneau où elle défile. */
  pane: HTMLElement;
  window: Window;
  /** Les blocs qui ont une place dans la page, dans l'ordre. */
  blocks(): readonly HTMLElement[];
  isReading(): boolean;
  /** Pas maintenant : du texte est en train d'être choisi. */
  busy(): boolean;
  /** Demande ce qu'il faut à un bloc avant son tour (l'image d'une figure).
   *  Faux tant qu'il ne l'a pas. */
  prepare(block: HTMLElement): boolean;
  /** Ce qu'on lit retrouve sa place, si un réveil l'a déplacé. */
  settle(): void;
  /** Le défilement a montré des blocs qui dormaient. */
  onShown(): void;
  /** Tous ceux qui pouvaient se réveiller le sont. */
  onDone(): void;
}

export interface ReadingRest {
  /** Tant que la page est vide : la forme d'une ligne, qu'on ne pourrait plus
   *  lire ensuite sans tout mettre en page. */
  look(): void;
  /** Des blocs neufs de ce source. Une poignée reste éveillée, un document
   *  entier s'endort. */
  arrive(fresh: readonly HTMLElement[], source: string): void;
  /** Ce bloc quitte la page, ou change de texte. */
  forget(block: HTMLElement): void;
  /** Avant ce qui remettrait toute la page en forme : seuls l'écran et ses
   *  abords restent éveillés. `ratio` : ce que devient la hauteur d'un bloc. */
  lieDown(ratio?: number): void;
  /** Avant de cacher la prose : ses hauteurs, pour la prochaine fois. */
  remember(): void;
  /** Avant de mesurer dans un bloc, ou d'y aller : lui et ses abords. */
  around(node: Element): void;
  /** L'écran et ses abords, après un défilement ou un changement de forme. */
  near(scrolled?: boolean): void;
  /** Le reste, tranche par tranche, quand ceci est prêt. */
  after(ready: Promise<unknown>): void;
  start(): void;
  /** Reste-t-il des blocs qui dorment ? */
  waiting(): boolean;
}

const RESTING = "tr-rest";
/** Les blocs qui ne dérangent pas leurs voisins (latex_studio.css). */
const KINDS = "p, ul, ol, figure";
/** En dessous, la page se met en forme d'un coup sans qu'on le sente. */
const FEW = 40;
/** Ce que vise une tranche, en millisecondes. */
const SLICE = 10;

/** Signes de source de chaque bloc, de sa ligne à celle du suivant. */
function signsOf(blocks: readonly HTMLElement[], source: string): ReadonlyMap<HTMLElement, number> {
  const starts = [0], signs = new Map<HTMLElement, number>();
  for (const line of source.split("\n")) starts.push(starts[starts.length - 1]! + line.length + 1);
  let next = starts.length;
  for (const block of [...blocks].reverse()) {
    const line = Number(block.dataset.line ?? block.querySelector<HTMLElement>("[data-line]")?.dataset.line);
    if (!(line > 0)) continue;
    const end = Math.min(next, Number(block.dataset.lineEnd ?? starts.length) + 1, starts.length);
    signs.set(block, Math.max(0, starts[end - 1]! - starts[line - 1]!));
    next = line;
  }
  return signs;
}

export const isResting = (node: Element): boolean => node.closest(`.${RESTING}`) !== null;
/** Le cadre d'un élément de la prose. Dans un bloc qui dort, celui du bloc :
 *  lui seul a une place. */
export const boxOf = (node: Element): DOMRect => (node.closest(`.${RESTING}`) ?? node).getBoundingClientRect();

export function createReadingRest({prose, pane, window: win, blocks, isReading, busy, prepare, settle, onShown, onDone}: ReadingRestOptions): ReadingRest {
  const able = typeof win.requestAnimationFrame === "function"
    && !!(win as Window & {CSS?: {supports?(name: string, value: string): boolean}}).CSS?.supports?.("content-visibility", "auto");
  /** Les blocs endormis et la hauteur qu'on leur a écrite. */
  const resting = new Map<HTMLElement, number>();
  /** La dernière hauteur vraie de chaque bloc. */
  const known = new WeakMap<HTMLElement, number>();
  /** Premier et dernier bloc de l'écran et de ses abords. */
  let zone: {first: HTMLElement; last: HTMLElement} | null = null;
  let row = {width: 540, height: 26, size: 15};
  let frame = 0, count = 8, calm = 0, ready = true, shown = false;
  /** Où nos propres réveils ont laissé le défilement. */
  let left = -1;

  const write = (block: HTMLElement, height: number): number => {
    // Au 64e de pixel, l'unité des deux moteurs : un écart se reprend sans reste.
    const exact = Math.max(1, Math.round(height * 64) / 64);
    resting.set(block, exact);
    block.style.height = `${exact}px`;
    return exact;
  };
  const down = (block: HTMLElement, height: number): void => {
    if (!block.matches(KINDS) || block.classList.contains("editing") || !block.firstChild) return;
    block.classList.add(RESTING);
    write(block, height);
  };
  const forget = (block: HTMLElement): void => {
    if (!resting.delete(block)) return;
    block.classList.remove(RESTING);
    block.style.height = "";
  };
  /** Le rail et les essais lisent cette marque. */
  const flag = (): void => { prose.toggleAttribute("data-resting", resting.size > 0); };

  /** L'écart d'un réveil, repris du plus loin (`from`) vers ce qu'on lit. Rend
   *  ce que personne n'a pu reprendre. */
  const absorb = (gap: number, from: number, to: number): number => {
    const list = blocks(), step = from < to ? 1 : -1;
    for (let rank = from; gap && rank !== to; rank += step) {
      const height = resting.get(list[rank]!);
      if (height !== undefined) gap -= height - write(list[rank]!, height - gap);
    }
    return gap;
  };
  /** Réveille ces blocs. Le haut du bloc `pivot` ne bouge pas. */
  const wake = (ranks: readonly number[], pivot: number): void => {
    const list = blocks(), woken = ranks.map((rank) => list[rank]!);
    // L'écart se mesure sur la page, pas bloc par bloc : une figure sans image
    // change aussi de marges.
    const sides = (): [number, number] => {
      const {top} = list[pivot]!.getBoundingClientRect(), page = prose.getBoundingClientRect();
      return [top - page.top, page.bottom - top];
    };
    const [aboveWas, belowWas] = sides();
    for (const block of woken) { forget(block); prepare(block); }
    const [above, below] = sides();
    for (const block of woken) known.set(block, block.getBoundingClientRect().height);
    absorb(below - belowWas, list.length - 1, pivot);
    const over = absorb(above - aboveWas, 0, pivot), far = over > 0 && list.slice(0, pivot).find((block) => resting.has(block));
    // La réserve du haut est épuisée : elle se refait d'un nombre entier de
    // pixels, que WebKit sait défiler sans faire trembler le texte.
    if (far) write(far, resting.get(far)! + Math.ceil(over / 2000) * 2000 - over);
    flag();
    settle();
    left = pane.scrollTop;
  };

  /** Rang du premier bloc qui finit sous cette hauteur, à défaut le dernier. */
  const rankAt = (y: number): number => {
    const list = blocks();
    let low = 0, high = list.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (list[middle]!.getBoundingClientRect().bottom > y) high = middle; else low = middle + 1;
    }
    return low;
  };
  const middle = (): number => rankAt(pane.getBoundingClientRect().top + pane.clientHeight / 2);
  /** Réveille tout ce qui touche cette partie de la page. Des blocs plus courts
   *  que prévu en font entrer d'autres : on regarde encore. */
  const open = (part: () => {pivot: number; top: number; bottom: number}): boolean => {
    const list = blocks();
    for (let woken = false; ; woken = true) {
      if (!able || !list.length || !pane.clientHeight) return woken;
      const {pivot, top, bottom} = part(), ranks: number[] = [];
      let first = pivot, last = pivot;
      while (first > 0 && list[first - 1]!.getBoundingClientRect().bottom > top) first -= 1;
      while (last < list.length - 1 && list[last + 1]!.getBoundingClientRect().top < bottom) last += 1;
      zone = {first: list[first]!, last: list[last]!};
      for (let rank = first; rank <= last; rank += 1) if (resting.has(list[rank]!)) ranks.push(rank);
      if (!ranks.length) return woken;
      wake(ranks, pivot);
    }
  };
  const near = (): boolean => open(() => {
    const {top} = pane.getBoundingClientRect(), half = pane.clientHeight / 2;
    return {pivot: middle(), top: top - half, bottom: top + 3 * half};
  });

  const start = (): void => { if (!frame && (resting.size || shown)) frame = win.requestAnimationFrame(step); };
  const step = (): void => {
    frame = 0;
    if (!isReading()) return;
    const now = win.performance.now();
    if (!ready || now < calm || busy() || !pane.clientHeight) { start(); return; }
    near();
    const list = blocks(), pivot = middle(), ranks: number[] = [];
    for (let far = 1; ranks.length < count && (far <= pivot || pivot + far < list.length); far += 1) {
      for (const rank of [pivot + far, pivot - far]) {
        const block = list[rank];
        if (block && resting.has(block) && prepare(block)) ranks.push(rank);
      }
    }
    if (ranks.length) wake(ranks, pivot);
    count = Math.max(4, Math.min(60, Math.round(count * SLICE / Math.max(1, win.performance.now() - now))));
    // Il peut rester des figures qui attendent leur image : elle relancera.
    const more = ranks.length > 0 && resting.size > 0;
    if (!more) onDone(); else if (shown) onShown();
    shown = false;
    if (more) start();
  };
  pane.addEventListener("scroll", () => {
    if (pane.scrollTop !== left) calm = Math.max(calm, win.performance.now() + 150);
  }, {passive: true});

  return {
    look() {
      if (!able) return;
      const style = win.getComputedStyle(prose), size = Number.parseFloat(style.fontSize) || 15;
      const width = prose.clientWidth - 2 * (Number.parseFloat(style.paddingLeft) || 0);
      if (width > 0) row = {width, size, height: Number.parseFloat(style.lineHeight) || size * 1.72};
    },
    arrive(fresh, source) {
      const signs = able && fresh.length >= FEW ? signsOf(blocks(), source) : null;
      if (signs) for (const block of fresh) {
        const rows = Math.max(1, Math.ceil((signs.get(block) ?? 0) * 0.45 * row.size / row.width)) * row.height;
        down(block, known.get(block) ?? (block.matches("figure") ? 60 + (block.matches(".has-image") ? row.width * 0.6 : rows) : rows));
      }
      for (const block of fresh) if (!resting.has(block)) prepare(block);
      flag();
    },
    forget,
    lieDown(ratio = 1) {
      const list = blocks();
      if (!able || list.length < FEW) return;
      const first = zone ? list.indexOf(zone.first) : -1, last = zone ? list.indexOf(zone.last) : -1;
      if (zone && (first < 0 || last < 0)) return;
      for (const [rank, block] of list.entries()) {
        const height = known.get(block);
        if (height !== undefined && !resting.has(block) && (rank < first || rank > last || !zone)) down(block, height * ratio);
      }
      flag();
      calm = Math.max(calm, win.performance.now() + 200);
      start();
    },
    remember() {
      if (able) for (const block of blocks()) if (!resting.has(block)) known.set(block, block.getBoundingClientRect().height);
      zone = null;
    },
    around(node) {
      const list = blocks(), pivot = list.findIndex((block) => block.contains(node));
      if (pivot < 0 || !resting.size) return;
      open(() => {
        const {top, bottom} = list[pivot]!.getBoundingClientRect(), {clientHeight} = pane;
        return {pivot, top: top - clientHeight, bottom: bottom + clientHeight};
      });
    },
    near(scrolled = false) {
      if (!near()) return;
      shown ||= scrolled;
      start();
    },
    after(promise) {
      ready = false;
      void promise.then(() => { ready = true; start(); });
    },
    start,
    waiting: () => resting.size > 0,
  };
}
