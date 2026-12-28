/** Choisir du texte sur la page du PDF, à côté de l'éditeur.
 *
 *  pdf.js pose un morceau de texte transparent sur chaque bout de ligne imprimé,
 *  et rien entre eux. Quand la souris passait sur un interligne, une marge ou le
 *  gris autour des feuilles, le navigateur prenait tout jusqu'au bout de la page.
 *  C'est donc la page qui dit quelle lettre est sous la souris : la plus proche,
 *  dans la colonne et la ligne où l'on est. La sélection reste celle du
 *  navigateur (copier, sa teinte), seuls ses deux bouts viennent d'ici. */

export interface Box {left: number; top: number; right: number; bottom: number}
export interface Point {x: number; y: number}

/** Une ligne imprimée : ses morceaux, par leur rang dans la page. `from` et
 *  `to` : où vont les lignes autour d'elle, qu'elle soit courte ou un titre. */
export interface Row extends Box {pieces: number[]; from: number; to: number}
/** Des lignes à la suite, de haut en bas. */
type Column = Row[];

const beyond = (at: number, low: number, high: number): number => at < low ? at - low : at > high ? at - high : 0;
const away = ({left, top, right, bottom}: Box, {x, y}: Point): number => Math.hypot(beyond(x, left, right), beyond(y, top, bottom));
const height = ({top, bottom}: Box): number => bottom - top;

/** La même ligne : l'un à côté de l'autre, un exposant compris. Une étiquette
 *  écrite de bas en haut n'est la ligne de personne. */
function sideBySide(a: Box, b: Box): boolean {
  const least = Math.min(height(a), height(b)), most = Math.max(height(a), height(b));
  return Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > least / 4 && most < least * 4;
}

/** Les morceaux en lignes et en colonnes, dans l'ordre de l'impression : TeX
 *  descend une colonne, puis remonte écrire la suivante. */
export function columnsOf(pieces: readonly Box[]): Column[] {
  const columns: Column[] = [];
  let column: Column = [], row: Row | null = null;
  pieces.forEach((piece, index) => {
    if (row && sideBySide(row, piece)) {
      row.left = Math.min(row.left, piece.left); row.right = Math.max(row.right, piece.right);
      row.top = Math.min(row.top, piece.top); row.bottom = Math.max(row.bottom, piece.bottom);
      row.pieces.push(index);
      return;
    }
    if (!row || piece.bottom < row.top - height(row)) columns.push(column = []);
    column.push(row = {...piece, pieces: [index], from: piece.left, to: piece.right});
  });
  for (const rows of columns) rows.forEach((one, index) => {
    const around = rows.slice(Math.max(0, index - 3), index + 4), middle = around.length >> 1;
    one.from = around.map(({left}) => left).sort((a, b) => a - b)[middle]!;
    one.to = around.map(({right}) => right).sort((a, b) => b - a)[middle]!;
  });
  return columns;
}

/** Le morceau de la page qui est sous ce point, ou le plus proche ; −1 s'il n'y
 *  en a pas. */
export function pieceFinder(pieces: readonly Box[]): (point: Point) => number {
  const columns = columnsOf(pieces);
  return (point) => {
    const under = pieces.findIndex((piece) => away(piece, point) === 0);
    if (under >= 0) return under;
    let found: Row | null = null, least = Infinity;
    for (const rows of columns) {
      // Dans une colonne, la hauteur seule désigne la ligne : au bout d'une ligne
      // courte, la voisine est plus près de la souris, et ce n'est pas elle.
      const near = rows.reduce((best, row) => {
        const nearer = Math.abs(beyond(point.y, row.top, row.bottom)) - Math.abs(beyond(point.y, best.top, best.bottom));
        return nearer < 0 || (nearer === 0 && away(row, point) < away(best, point)) ? row : best;
      });
      const distance = away({left: Math.min(near.from, near.left), right: Math.max(near.to, near.right), top: near.top, bottom: near.bottom}, point);
      if (distance < least) { least = distance; found = near; }
    }
    return found ? found.pieces.reduce((best, index) => away(pieces[index]!, point) < away(pieces[best]!, point) ? index : best) : -1;
  };
}

/** Entre quelles lettres de ce morceau est la souris. Le texte peut être écrit
 *  de droite à gauche, ou tourné : on mesure dans le sens où il avance. */
export function letterAt(text: Text, {x, y}: Point): number {
  const {length} = text, range = text.ownerDocument.createRange();
  const until = (end: number): DOMRect => { range.setStart(text, 0); range.setEnd(text, end); return range.getBoundingClientRect(); };
  const whole = until(length), half = until(length >> 1);
  const across = whole.width - half.width >= whole.height - half.height;
  const [from, to, first, mouse] = across ? [whole.left, whole.right, half.left, x] : [whole.top, whole.bottom, half.top, y];
  const forward = length < 2 || Math.abs(first - from) < 1;
  const goal = forward ? mouse - from : to - mouse;
  const reached = (end: number): number => { const {width, height} = until(end); return across ? width : height; };
  let low = 0, high = length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (reached(middle) < goal) low = middle + 1; else high = middle;
  }
  if (low > 0 && goal - reached(low - 1) < reached(low) - goal) low -= 1;
  // Jamais au milieu d'un caractère codé sur deux places (𝛼).
  return /[\uDC00-\uDFFF]/.test(text.data.charAt(low)) ? low + 1 : low;
}

/** Une page affichée : ses morceaux de texte, et où ils sont depuis son coin. */
interface PageText {size: number; texts: Text[]; find(point: Point): number}

function readPage(layer: Element): PageText {
  const corner = layer.getBoundingClientRect(), texts: Text[] = [], boxes: Box[] = [];
  for (const span of layer.querySelectorAll("span")) {
    const text = span.firstChild, {left, top, right, bottom} = span.getBoundingClientRect();
    if (text?.nodeType !== 3 /* Node.TEXT_NODE */ || right <= left) continue;
    texts.push(text as Text);
    boxes.push({left: left - corner.left, top: top - corner.top, right: right - corner.left, bottom: bottom - corner.top});
  }
  return {size: layer.childElementCount, texts, find: pieceFinder(boxes)};
}

export interface PdfSelectionOptions {
  /** Le volet où défilent les feuilles. */
  pane: HTMLElement;
  window: Window;
  /** Les feuilles sont-elles à l'écran ? Le même volet montre aussi la Lecture. */
  shown(): boolean;
}

export interface PdfSelection {
  /** Le clic qui arrive finit un geste : il ne mène pas à la source. */
  dragged(): boolean;
  /** Délier les pages sans supprimer le texte que l'on peut encore copier. */
  cancel(): void;
}

/** En deçà, c'est un clic qui tremble (docs/PIEGES_CONNUS.md, § 18). */
const SLOP = 4;
/** Si près du bord du volet, ou au-delà, les feuilles défilent sous la souris. */
const EDGE = 8;
const LAYER = ".textLayer";

export function createPdfSelection({pane, window: win, shown}: PdfSelectionOptions): PdfSelection {
  const doc = pane.ownerDocument;
  type End = {text: Node; at: number};
  /** Bouton enfoncé : d'où l'on est parti, s'il y a du texte. */
  let gesture: {start: End | null; from: Point; top: number; left: number} | null = null;
  let mouse: Point = {x: 0, y: 0};
  let dragged = false;
  // Rien ne bouge dans une feuille le temps d'un geste.
  const pages = new Map<Element, PageText>();
  let frame: number | null = null;
  const cancel = (): void => {
    gesture = null;
    pages.clear();
    if (frame !== null) win.cancelAnimationFrame(frame);
    frame = null;
    // « dragged » reste vrai jusqu'au prochain appui pour le clic qui suit.
  };

  const endAt = ({x, y}: Point): End | null => {
    const view = pane.getBoundingClientRect();
    const point = {x, y: Math.max(view.top + 1, Math.min(view.bottom - 1, y))};
    const layers = [...pane.querySelectorAll(LAYER)].map((layer) => {
      const {left, top, bottom} = layer.getBoundingClientRect();
      return {layer, left, top, distance: Math.abs(beyond(point.y, top, bottom))};
    }).sort((a, b) => a.distance - b.distance);
    for (const {layer, left, top} of layers) {
      let page = pages.get(layer);
      if (page?.size !== layer.childElementCount) pages.set(layer, page = readPage(layer));
      const text = page.texts[page.find({x: point.x - left, y: point.y - top})];
      if (text) return {text, at: letterAt(text, point)};
    }
    return null;
  };
  /** D'où part la sélection posée sur les feuilles. */
  const chosenFrom = (selection: Selection | null): End | null => {
    const text = selection?.anchorNode;
    return text?.parentElement?.closest(LAYER) && pane.contains(text) ? {text, at: selection!.anchorOffset} : null;
  };
  const extend = (): void => {
    const start = gesture?.start, selection = win.getSelection();
    if (!start || !selection) return;
    // La feuille vient d'être remplacée : son texte n'est plus là.
    if (!start.text.isConnected) { cancel(); return; }
    const end = endAt(mouse);
    if (end && (selection.focusNode !== end.text || selection.focusOffset !== end.at || selection.anchorNode !== start.text)) {
      selection.setBaseAndExtent(start.text, start.at, end.text, end.at);
    }
  };
  /** La sélection suit une feuille qui défile, même à la molette. Au bord
   *  elle entraîne le défilement, et s'arrête dès que rien ne bouge. */
  const schedule = (): void => {
    if (gesture && dragged && frame === null) frame = win.requestAnimationFrame(follow);
  };
  const follow = (): void => {
    frame = null;
    if (!gesture || !dragged) return;
    const {left, top, right, bottom} = pane.getBoundingClientRect();
    const pull = (at: number, low: number, high: number): number => {
      const over = beyond(at, low + EDGE, high - EDGE);
      return over && Math.sign(over) * (3 + Math.min(40, Math.abs(over) / 4));
    };
    const across = pull(mouse.x, left, right), down = pull(mouse.y, top, bottom);
    if (across) pane.scrollLeft += across;
    if (down) pane.scrollTop += down;
    if (gesture.top !== pane.scrollTop || gesture.left !== pane.scrollLeft) {
      gesture.top = pane.scrollTop;
      gesture.left = pane.scrollLeft;
      extend();
      if (across || down) schedule();
    }
  };

  pane.addEventListener("mousedown", (event) => {
    dragged = false;
    cancel();
    const target = event.target as Element, page = target.closest(".pdfpage"), box = pane.getBoundingClientRect();
    // Ctrl et un clic, sur le Mac, c'est le menu : il parle du texte choisi.
    if (event.button !== 0 || event.ctrlKey || !shown() || target.closest("button")) return;
    // Le gris autour des feuilles compte : un geste parti de là ne choisit rien.
    if (!page && (target !== pane || event.clientX >= box.left + pane.clientWidth || event.clientY >= box.top + pane.clientHeight)) return;
    // Le geste est à nous, tout entier : un navigateur qui a commencé une
    // sélection la prolonge à chaque mouvement, quoi qu'on en dise ensuite. Le
    // clavier vient donc ici de notre main : resté dans le chat ou dans le
    // source, il y copierait autre chose.
    event.preventDefault();
    win.focus();
    (doc.activeElement as HTMLElement | null)?.blur();
    mouse = {x: event.clientX, y: event.clientY};
    const selection = win.getSelection();
    // Majuscule enfoncée : jusqu'ici, depuis le même bout.
    const again = event.shiftKey ? chosenFrom(selection) : null;
    if (!again) selection?.removeAllRanges();
    gesture = {start: again ?? (page && endAt(mouse)), from: mouse, top: pane.scrollTop, left: pane.scrollLeft};
    if (again) { dragged = true; extend(); schedule(); }
  });
  win.addEventListener("mousemove", (event) => {
    if (!gesture) return;
    // Bouton relâché hors de la fenêtre.
    if (!(event.buttons & 1)) { cancel(); return; }
    mouse = {x: event.clientX, y: event.clientY};
    dragged ||= Math.max(Math.abs(mouse.x - gesture.from.x), Math.abs(mouse.y - gesture.from.y)) >= SLOP;
    if (dragged) { extend(); schedule(); }
  });
  pane.addEventListener("scroll", schedule, {passive: true});
  win.addEventListener("mouseup", cancel);
  win.addEventListener("blur", cancel);
  win.addEventListener("pagehide", cancel);

  return {dragged: () => dragged, cancel};
}
