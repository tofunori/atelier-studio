// Le volet du lecteur PDF : où il se met et comment la page lui fait place, ce
// que nomme son filtre, et les flèches dans ses listes. Étroit, il se pose
// par-dessus la page, qui garde sa taille et glisse ; large, il se range à côté.
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfPane = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfPaneApi);
function createAtelierPdfPaneApi(){
  /** Un intervalle de gauche à droite, en pixels du document. */
  type Span = {x0: number; x1: number};

  /** Dès cette largeur de fenêtre, le volet se range à côté de la page. */
  const DOCK = 900;
  const WIDTH = 320, LEAST = 288, MOST = 520;
  /** Entre la page et le volet rangé à côté. */
  const GAP = 6;
  const GLIDE_MS = 150;
  /** La marge où se posent les pastilles, au bord de chaque colonne. */
  const PIN_ROOM = 28, EDGE = 12;

  const widthOf = (asked: number) => asked > 0 ? Math.max(LEAST, Math.min(MOST, asked)) : WIDTH;

  /** Où mettre la gauche de la vue pour lire `passage` : sa colonne entière si
   *  elle tient, au milieu ; sinon le début de la colonne, ou du passage s'il
   *  tombe plus loin. Ce qui se voit déjà en entier ne bouge pas. */
  function aim(passage: Span, column: Span | null, view: {left: number; width: number}): number {
    const sees = (span: Span) => span.x0 >= view.left && span.x1 <= view.left + view.width;
    const whole = column && {x0: Math.min(column.x0, passage.x0), x1: Math.max(column.x1, passage.x1)};
    if (sees(whole || passage)) return view.left;
    if (whole && whole.x1 - whole.x0 <= view.width) return Math.round((whole.x0 + whole.x1 - view.width) / 2);
    const start = whole && passage.x1 <= whole.x0 + view.width - 2 * EDGE ? whole.x0 : passage.x0;
    return Math.round(start - EDGE);
  }

  /** La colonne et sa marge à pastilles : à gauche pour la première, à droite pour la seconde. */
  function withPins(column: Span, page: Span): Span {
    const left = (column.x0 + column.x1) / 2 <= (page.x0 + page.x1) / 2;
    return left ? {x0: Math.max(page.x0, column.x0 - PIN_ROOM), x1: column.x1} : {x0: column.x0, x1: Math.min(page.x1, column.x1 + PIN_ROOM)};
  }

  type Lines = readonly {x0: number; x1: number; y0: number; y1: number; turned?: boolean; column: Span}[];
  type Size = {width: number; height: number};
  /** La première colonne du texte, en parts de la page : un en-tête ou une légende n'en est pas une. */
  function firstColumn(lines: Lines, size: Size): Span | null {
    const weight = new Map<Span, number>();
    for (const line of lines) if (!line.turned) weight.set(line.column, (weight.get(line.column) || 0) + 1);
    const most = Math.max(...weight.values());
    const [first] = [...weight].filter(([, count]) => count > most / 3).map(([column]) => column).sort((one, other) => one.x0 - other.x0);
    return first ? {x0: first.x0 / size.width, x1: first.x1 / size.width} : null;
  }
  /** La colonne du texte où tombe `rect`, en parts de la page ; `null` sans texte. */
  function columnAt(lines: Lines, size: Size, rect: readonly number[]): Span | null {
    const x = (rect[0] + (rect[2] || 0) / 2) * size.width, y = (rect[1] + (rect[3] || 0) / 2) * size.height;
    let best: Span | null = null, least = Infinity;
    for (const line of lines) {
      if (line.turned) continue;
      const far = Math.max(0, line.x0 - x, x - line.x1) + Math.max(0, line.y0 - y, y - line.y1);
      if (far < least) { least = far; best = line.column; }
    }
    return best && {x0: best.x0 / size.width, x1: best.x1 / size.width};
  }

  type Frame = {
    /** Le volet est par-dessus la page. */
    over(): boolean;
    /** La largeur que le volet rangé à côté prend à la page. */
    taken(): number;
    /** La largeur de page qu'on voit. */
    view(): number;
    open(): void;
    close(): void;
    /** Fait glisser le document, en 150 ms. */
    glide(to: {left?: number; top?: number}): void;
  };
  /** Ce qu'Échap ferme avant le volet : une saisie, un menu, une fenêtre, la recherche. */
  const FIRST = ".pdf-menu,#annotPop,#selPill,#findBar,#codeMenu,#tgMenu,#refCard,.pc-list.spot";
  const occupied = (target: EventTarget | null) => target instanceof Element && target.matches("input,textarea,select,[contenteditable]")
    || [...document.querySelectorAll(FIRST)].some(one => one.getClientRects().length > 0);

  /** Le cadre : `pane`, et la page qu'il couvre ou qu'il pousse. Sa largeur se
   *  règle à la poignée et se retient sous `key`. */
  function createFrame(pane: HTMLElement, options: {key: string; scroller(): Element}): Frame {
    const body = document.body, root = document.documentElement;
    /** Où était la page avant que le volet la fasse glisser, et où il l'a mise. */
    let isOpen = false, home = 0, put = 0, turn = 0;
    const movedByHand = (left: number) => Math.abs(left - put) > 1;
    const wide = () => window.innerWidth >= DOCK;

    /** Le volet et la recherche commencent sous la barre, dont la hauteur dépend du mode. */
    const underBar = () => root.style.setProperty("--pane-top", (document.querySelector<HTMLElement>("header")?.offsetHeight || 0) + "px");
    function settle(){
      const width = pane.offsetWidth;
      body.classList.toggle("pane-on", isOpen);
      body.classList.toggle("pane-dock", isOpen && wide());
      body.classList.toggle("pane-over", isOpen && !wide());
      if (isOpen) body.classList.toggle("pane-room", !wide());
      if (width) root.style.setProperty("--pane-pad", (width + 16) + "px");
      underBar();
    }
    function glide(to: {left?: number; top?: number}, done?: () => void){
      const box = options.scroller(), mine = ++turn, from = {left: box.scrollLeft, top: box.scrollTop};
      const most = {left: box.scrollWidth - box.clientWidth, top: box.scrollHeight - box.clientHeight};
      const end = {
        left: to.left == null ? from.left : Math.max(0, Math.min(most.left, Math.round(to.left))),
        top: to.top == null ? from.top : Math.max(0, Math.min(most.top, Math.round(to.top))),
      };
      // Un autre passage peut être choisi en pleine glisse. Comparer à la
      // dernière position appliquée par le lecteur, jamais à la destination.
      if (movedByHand(from.left)) home = from.left;
      const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      // loin, on y est ; tout près, on voit le chemin
      if (to.top != null && (still || Math.abs(end.top - from.top) > window.innerHeight)) { from.top = end.top; box.scrollTop = end.top; }
      const vertical = from.top !== end.top;
      if (still || (from.left === end.left && !vertical)) {
        box.scrollLeft = end.left; put = box.scrollLeft; done?.(); return;
      }
      const began = performance.now();
      put = box.scrollLeft;
      let lastTop = box.scrollTop;
      const step = (now: number) => {
        if (mine !== turn) return;
        // La main garde la priorité sur le trajet en cours. Pendant un
        // retour horizontal, WebKit peut recaler la hauteur d'une page
        // encore en chargement. Laisser cette hauteur et finir le retour.
        if (movedByHand(box.scrollLeft) || (vertical && Math.abs(box.scrollTop - lastTop) > 1)) { done?.(); return; }
        const part = Math.min(1, Math.max(0, (now - began) / GLIDE_MS)), eased = 1 - (1 - part) ** 3;
        if (vertical) box.scrollTop = Math.round(from.top + (end.top - from.top) * eased);
        if (from.left !== end.left) box.scrollLeft = Math.round(from.left + (end.left - from.left) * eased);
        put = box.scrollLeft;
        lastTop = box.scrollTop;
        if (part < 1) requestAnimationFrame(step); else done?.();
      };
      requestAnimationFrame(step);
    }

    const kept = parseInt(localStorage.getItem(options.key) || "", 10);
    pane.style.width = widthOf(kept) + "px";
    underBar();   // la recherche s'ouvre aussi sans le volet
    window.addEventListener("resize", () => { if (isOpen) settle(); });
    pane.querySelector<HTMLElement>(".grip")?.addEventListener("mousedown", down => {
      down.preventDefault();
      body.classList.add("pane-resizing");
      const move = (event: MouseEvent) => { pane.style.width = widthOf(Math.max(1, window.innerWidth - event.clientX)) + "px"; settle(); };
      const up = () => {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        body.classList.remove("pane-resizing");
        try { localStorage.setItem(options.key, String(pane.offsetWidth)); } catch {}
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    });
    /** Le bouton de la barre et les vignettes suivent, d'où que vienne le geste. */
    const tell = () => document.dispatchEvent(new CustomEvent("pdf-pane", {detail: isOpen}));
    // un appui ferme une chose : on regarde ce qui est ouvert avant que personne n'y touche
    let taken = false;
    window.addEventListener("keydown", event => { if (event.key === "Escape") taken = occupied(event.target); }, true);
    window.addEventListener("keydown", event => {
      if (event.key !== "Escape" || taken || event.defaultPrevented || !isOpen || wide()) return;
      event.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur();   // le clavier revient à la page
      frame.close();
    });
    const frame: Frame = {
      over: () => isOpen && !wide(),
      glide(to){
        // Une annulation peut elle aussi viser un passage pendant le retour.
        if (!isOpen) body.classList.remove("pane-room");
        glide(to);
      },
      taken: () => isOpen && wide() ? pane.offsetWidth + GAP : 0,
      view: () => window.innerWidth - (isOpen ? pane.offsetWidth : 0),
      open(){
        if (!isOpen) {
          turn++;
          const left = options.scroller().scrollLeft;
          if (!body.classList.contains("pane-room") || movedByHand(left)) home = left;
          put = left;
        }
        isOpen = true; pane.style.display = "flex"; settle(); tell();
      },
      close(){
        const box = options.scroller(), covered = isOpen && !wide(), room = pane.offsetWidth;
        isOpen = false; pane.style.display = "none"; settle(); tell();
        // la page revient, puis sa marge s'en va : l'inverse la ferait sauter
        const empty = () => { if (!isOpen) body.classList.remove("pane-room"); };
        if (!covered) { turn++; empty(); return; }
        const least = Math.min(box.scrollLeft, box.scrollWidth - box.clientWidth - room);
        glide({left: movedByHand(box.scrollLeft) ? least : home}, empty);
      },
    };
    return frame;
  }

  return {aim, withPins, columnAt, firstColumn, createFrame, widthOf};
}
export type AtelierPdfPaneApi = ReturnType<typeof createAtelierPdfPaneApi>;
