// Papier sombre : un filtre tourne l'image de la page ; les photos et les cartes
// gardent leurs vraies couleurs. Leurs boîtes se lisent dans la liste
// d'opérations qui a peint la page, et leur image se recopie du canvas intact.
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfFigures = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfFiguresApi);
function createAtelierPdfFiguresApi(){
  type Matrix = readonly number[];
  /** Gauche, haut, droite, bas. */
  type Edges = [number, number, number, number];
  type Ops = {readonly fnArray: ArrayLike<number>; readonly argsArray: ArrayLike<any>};
  type View = {width: number; height: number; transform: Matrix};
  /** Plus petit d'un côté, en points : un sigle, une formule en image. De l'encre. */
  const SMALL = 24;
  /** Une image qui tient plus que cela de la page est la page : un article numérisé. */
  const PAPER = .75;
  const NONE: Edges = [-Infinity, -Infinity, Infinity, Infinity];

  const times = (a: Matrix, b: Matrix) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  function within([x0, y0, x1, y1]: ArrayLike<number> & Iterable<number>, m: Matrix): Edges {
    const xs = [x0, x1].flatMap(x => [y0, y1].map(y => m[0] * x + m[2] * y + m[4])), ys = [x0, x1].flatMap(x => [y0, y1].map(y => m[1] * x + m[3] * y + m[5]));
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  const meet = (a: Edges, b: Edges): Edges => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  const join = (a: Edges, b: Edges): Edges => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  const area = (box: Edges) => Math.max(0, box[2] - box[0]) * Math.max(0, box[3] - box[1]);

  /** Où chaque image se voit, en points de la page affichée. */
  function painted({fnArray, argsArray}: Ops, OPS: Record<string, number>, view: View): Edges[] {
    const base = view.transform, found: Edges[] = [], stack: [Matrix, Edges, boolean][] = [];
    let at = base, clip: Edges = [0, 0, view.width, view.height], mask = false, clipping = false;
    const push = () => stack.push([at, clip, mask]), pop = () => { if (stack.length) [at, clip, mask] = stack.pop()!; };
    const see = (matrix: Matrix) => { const box = meet(within([0, 0, 1, 1], matrix), clip); if (!mask && box[2] > box[0] && box[3] > box[1]) found.push(box); };
    for (let i = 0; i < fnArray.length; i++) {
      const args = argsArray[i];
      switch (fnArray[i]) {
        case OPS.save: push(); break;
        case OPS.restore: case OPS.paintFormXObjectEnd: case OPS.endGroup: case OPS.endAnnotation: pop(); break;
        case OPS.transform: at = times(at, args); break;
        case OPS.paintFormXObjectBegin:
          push();
          if (args?.[0]) at = times(at, args[0]);
          if (args?.[1]) clip = meet(clip, within(args[1], at));
          break;
        case OPS.beginGroup: push(); mask ||= !!args?.[0]?.smask; break;   // un masque n'est pas une image
        case OPS.beginAnnotation: push(); at = base; for (const matrix of [args[2], args[3]]) if (matrix) at = times(at, matrix); break;
        case OPS.clip: case OPS.eoClip: clipping = true; break;
        case OPS.constructPath: if (clipping && args?.[2]) clip = meet(clip, within(args[2], at)); clipping = false; break;
        case OPS.paintImageXObject: case OPS.paintInlineImageXObject: see(at); break;
        case OPS.paintInlineImageXObjectGroup: for (const one of args[1]) see(times(at, one.transform)); break;
        case OPS.paintImageXObjectRepeat: for (let k = 0; k < args[3].length; k += 2) see(times(at, [args[1], 0, 0, args[2], args[3][k], args[3][k + 1]])); break;
      }
    }
    return found;
  }
  /** Les boîtes à laisser intactes, en parts de la page : `[x, y, largeur, hauteur]`. */
  function imageBoxes(ops: Ops, OPS: Record<string, number>, view: View): Edges[] {
    const boxes: Edges[] = [];
    for (let box of painted(ops, OPS, view)) {
      // Une image vient souvent en bandes : celles qui se touchent n'en font qu'une,
      // sauf si leur union prenait du texte avec elle.
      for (let k = boxes.length - 1; k >= 0; k--) {
        const other = boxes[k], near = box[0] <= other[2] + 1 && other[0] <= box[2] + 1 && box[1] <= other[3] + 1 && other[1] <= box[3] + 1, all = join(box, other);
        if (near && area(all) <= 1.1 * (area(box) + area(other))) { box = all; boxes.splice(k, 1); k = boxes.length; }
      }
      boxes.push(box);
    }
    if (boxes.some(box => area(box) > PAPER * view.width * view.height)) return [];
    const big = boxes.filter(box => box[2] - box[0] >= SMALL && box[3] - box[1] >= SMALL);
    // L'échelle de couleurs d'une carte est étroite, mais elle se lit avec elle.
    const beside = (strip: Edges, box: Edges) => [0, 1].some(k => strip[k + 2] - strip[k] >= SMALL && strip[k] >= box[k] - 2 && strip[k + 2] <= box[k + 2] + 2
      && Math.max(strip[1 - k] - box[3 - k], box[1 - k] - strip[3 - k]) <= SMALL);
    return boxes.filter(box => big.includes(box) || big.some(one => beside(box, one)))
      .map(([x0, y0, x1, y1]) => [x0 / view.width, y0 / view.height, (x1 - x0) / view.width, (y1 - y0) / view.height]);
  }

  /** La liste d'opérations qui peint cette page ; la redemander la ferait relire au worker. */
  function opsOf(page: any): Ops & {lastChunk?: boolean} | undefined {
    return [...(page._intentStates?.values() || [])].map(state => state.operatorList).find(Boolean);
  }
  /** La part d'une découpe (en parts de page) que des images couvrent. */
  function share(boxes: readonly Edges[], [x0, y0, x1, y1]: Edges){
    return boxes.reduce((sum, [x, y, w, h]) => sum + area(meet([x, y, x + w, y + h], [x0, y0, x1, y1])), 0) / area([x0, y0, x1, y1]);
  }
  /** Une copie de chaque boîte, posée sur elle point pour point ; un point de moins au bord, où la page s'y mêle. */
  function layer(page: HTMLCanvasElement, boxes: readonly Edges[]): HTMLElement {
    const over = document.createElement("div");
    over.className = "pdf-figures"; over.setAttribute("aria-hidden", "true");
    for (const [x, y, w, h] of boxes) {
      const left = Math.floor(x * page.width) + 1, top = Math.floor(y * page.height) + 1;
      const copy = document.createElement("canvas");
      copy.width = Math.max(1, Math.ceil((x + w) * page.width) - 1 - left); copy.height = Math.max(1, Math.ceil((y + h) * page.height) - 1 - top);
      copy.getContext("2d")!.drawImage(page, -left, -top);
      Object.assign(copy.style, {left: 100 * left / page.width + "%", top: 100 * top / page.height + "%", width: 100 * copy.width / page.width + "%", height: 100 * copy.height / page.height + "%"});
      over.append(copy);
    }
    return over;
  }
  /** WebKit ne rend la mémoire d'un canvas qu'à zéro. */
  function drop(over: HTMLElement){
    for (const copy of over.querySelectorAll("canvas")) copy.width = copy.height = 0;
    over.remove();
  }
  return {imageBoxes, opsOf, share, layer, drop};
}
export type AtelierPdfFiguresApi = ReturnType<typeof createAtelierPdfFiguresApi>;
