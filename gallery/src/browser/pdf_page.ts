// Ce qu'une page imprimée porte et où : ses lignes, dans l'ordre où on les lit,
// la place d'un bout de texte, d'un rectangle ou d'une destination du PDF.
// Partagé par les liens, la recherche, les références et le plan.
(function(root, factory){
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfPage = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfPageApi);
function createAtelierPdfPageApi(root: typeof globalThis){
  type Matrix = number[];
  /** x, y, largeur, hauteur : parts de la page affichée, comme les annotations. */
  type Box = [number, number, number, number];
  type Item = {str: string; transform: Matrix; width: number; fontName: string};
  type Style = {fontFamily?: string; ascent?: number; descent?: number};
  type Printed = {n: number; items: Item[]; styles: Record<string, Style>;
    viewport: {transform: Matrix; width: number; height: number; viewBox: number[]}};
  /** Une ligne imprimée, en points de la page affichée. `from[i]` : le morceau
   *  et le caractère d'où vient la lettre `i` de `text`. */
  type Line = {page: number; text: string; from: {item: number; at: number}[]; x0: number; x1: number; y0: number; y1: number;
    base: number; size: number; font: string; turned: boolean; column: {x0: number; x1: number}};

  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const through = (m: Matrix, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  /** Le cadre qui tient ces points du PDF, une fois la page affichée. */
  function around(view: Printed["viewport"], points: number[][]){
    const shown = points.map(([x, y]) => through(view.transform, x, y));
    const xs = shown.map(([x]) => x), ys = shown.map(([, y]) => y);
    return {x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys)};
  }
  type Frame = ReturnType<typeof around>;
  const boxOf = (view: Printed["viewport"], f: Frame): Box => [f.x0 / view.width, f.y0 / view.height, (f.x1 - f.x0) / view.width, (f.y1 - f.y0) / view.height];
  /** Un rectangle du PDF ; `null` s'il est vide ou hors de la page rognée. */
  function rectBox(view: Printed["viewport"], rect: number[]): Box | null {
    const f = around(view, [[rect[0], rect[1]], [rect[2], rect[3]], [rect[0], rect[3]], [rect[2], rect[1]]]);
    const cut = {x0: Math.max(0, f.x0), y0: Math.max(0, f.y0), x1: Math.min(view.width, f.x1), y1: Math.min(view.height, f.y1)};
    return cut.x1 - cut.x0 > .5 && cut.y1 - cut.y0 > .5 ? boxOf(view, cut) : null;
  }

  /** Où mène une destination lue par pdf.js. Ce qu'elle ne dit pas (`x` nul,
   *  page entière) vaut le haut de la page, tournée et rognée comme on la voit. */
  function placeOf(view: Printed["viewport"], dest: any[]): {y: number; x: number | null} {
    const [x0, y0, x1, y1] = view.viewBox, kind = dest[1] && dest[1].name;
    const at = (index: number) => typeof dest[index] === "number" && Number.isFinite(dest[index]) ? dest[index] as number : null;
    let left: number | null = null, top: number | null = null, xs = [x0, x1], ys = [y0, y1];
    if (kind === "XYZ") { left = at(2); top = at(3); }
    else if (kind === "FitH" || kind === "FitBH") top = at(2);
    else if (kind === "FitV" || kind === "FitBV") left = at(2);
    else if (kind === "FitR" && [2, 3, 4, 5].every(index => at(index) !== null)) {
      xs = [dest[2], dest[4]]; ys = [dest[3], dest[5]];
      // un cadre aussi large que la page ne dit pas quelle colonne
      if (Math.abs(xs[1] - xs[0]) < (x1 - x0) * .9) left = Math.min(...xs);
    }
    if (kind === "XYZ" && left !== null) xs = [left];
    if ((kind === "FitV" || kind === "FitBV") && left !== null) xs = [left];
    if (top !== null) ys = [top];
    const f = around(view, xs.flatMap(x => ys.map(y => [x, y])));
    // sur une page tournée, c'est la hauteur du PDF qui donne la gauche affichée
    const turned = Math.abs(view.transform[1]) > Math.abs(view.transform[0]);
    const known = turned ? top !== null : left !== null;
    return {y: clamp(f.y0 / view.height), x: known ? clamp(f.x0 / view.width) : null};
  }

  // ---- un bout de texte --------------------------------------------------------
  let pen: CanvasRenderingContext2D | null | undefined;
  /** Part de la largeur du morceau avant la lettre `at`. pdf.js ne donne que la
   *  largeur du morceau entier : la police du PDF, chargée dès que la page est
   *  peinte, place les lettres ; le reste d'une ligne justifiée va aux blancs. */
  function share(item: Item, style: Style | undefined, at: number){
    if (at <= 0) return 0;
    if (at >= item.str.length) return 1;
    if (pen === undefined) pen = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    if (!pen) return at / item.str.length;
    pen.font = `100px "${item.fontName}", ${style?.fontFamily || "sans-serif"}`;
    const em = Math.hypot(item.transform[0], item.transform[1]), before = item.str.slice(0, at);
    const measure = (text: string) => pen!.measureText(text).width * em / 100, blanksIn = (text: string) => text.split(" ").length - 1;
    const whole = measure(item.str) || 1, blanks = blanksIn(item.str);
    const spare = blanks ? Math.max(-.1 * em, Math.min(.5 * em, (item.width - whole) / blanks)) : 0;
    return (measure(before) * (item.width - spare * blanks) / whole + spare * blanksIn(before)) / item.width;
  }
  /** La hauteur d'un morceau dans la page : sa ligne de base. */
  const baseOf = (view: Printed["viewport"], item: Item) => through(view.transform, item.transform[4], item.transform[5])[1] / view.height;
  /** Le cadre des lettres `from` à `to` d'un morceau, même couché. */
  function frameOf(printed: Printed, item: Item, from = 0, to = item.str.length): Frame {
    const [a, b, c, d, e, f] = item.transform, run = Math.hypot(a, b) || 1, size = Math.hypot(c, d) || 1;
    const style = printed.styles[item.fontName], up = root.AtelierPdfSelection.scaledFontAscent(style, size);
    const down = up - root.AtelierPdfSelection.scaledFontHeight(style, size);
    const at = (along: number, rise: number) => [e + a / run * along + c / size * rise, f + b / run * along + d / size * rise];
    const start = share(item, style, from) * item.width, end = share(item, style, to) * item.width;
    return around(printed.viewport, [at(start, down), at(end, down), at(start, up), at(end, up)]);
  }
  /** Les cadres d'un passage, un par ligne : du morceau `start`, lettre `from`,
   *  au morceau `end`, lettre `to` comprise jusqu'à sa fin. */
  function passageBoxes(printed: Printed, at: {start: number; from: number; end: number; to: number}): Box[] {
    const rects: Box[] = [];
    for (let index = at.start; index <= at.end; index++) {
      const item = printed.items[index];
      const box = item && boxOf(printed.viewport, frameOf(printed, item, index === at.start ? at.from : 0, index === at.end ? at.to : item.str.length));
      if (box && box[2] > 0) rects.push(box);
    }
    return rects.length < 2 ? rects : root.AtelierPdfSelection.mergeLineRects(rects, {aspect: printed.viewport.height / printed.viewport.width}) as Box[];
  }

  // ---- les lignes --------------------------------------------------------------
  const LABEL = /^[[(]?\d{1,3}[\].)]*$/;
  /** Les lignes de la page, dans l'ordre du fichier. */
  function fileLines(printed: Printed): Line[] {
    const lines: Line[] = [], ink = new Map<Line, Map<string, number>>();
    let line: Line | null = null;
    printed.items.forEach((item, index) => {
      if (!item.str.trim()) return;
      const frame = frameOf(printed, item), size = Math.hypot(item.transform[2], item.transform[3]);
      const [bx, base] = through(printed.viewport.transform, item.transform[4], item.transform[5]);
      const [ex, ey] = through(printed.viewport.transform, item.transform[4] + item.transform[0], item.transform[5] + item.transform[1]);
      const turned = Math.abs(ey - base) > Math.abs(ex - bx) * .1;
      const gap = line ? frame.x0 - line.x1 : 0, room = line && LABEL.test(line.text.trim()) ? 4 : 2;
      const same = line && !turned && !line.turned && gap > -.5 * line.size && gap < room * Math.max(size, line.size)
        && Math.abs(base - line.base) < (Math.abs(size - line.size) > .15 * line.size ? .6 : .3) * Math.max(size, line.size);
      if (!same) {
        line = {page: printed.n, text: "", from: [], ...frame, base, size, font: item.fontName, turned, column: {x0: frame.x0, x1: frame.x1}};
        lines.push(line); ink.set(line, new Map());
      } else {
        if (gap > .16 * size && !/\s$/.test(line!.text) && !/^\s/.test(item.str)) { line!.text += " "; line!.from.push({item: index, at: 0}); }
        // un exposant ne donne ni la ligne de base ni la taille
        if (size > line!.size) { line!.size = size; line!.base = base; }
        line!.x1 = Math.max(line!.x1, frame.x1); line!.y0 = Math.min(line!.y0, frame.y0); line!.y1 = Math.max(line!.y1, frame.y1);
      }
      for (let at = 0; at < item.str.length; at++) line!.from.push({item: index, at});
      line!.text += item.str;
      const fonts = ink.get(line!)!, key = item.fontName;
      fonts.set(key, (fonts.get(key) || 0) + item.str.trim().length);
    });
    for (const [one, fonts] of ink) one.font = [...fonts].sort((a, b) => b[1] - a[1])[0][0];
    return lines;
  }
  /** La gouttière : le milieu de la plus large bande que presque rien ne traverse. */
  function gutter(lines: Line[], from: number, to: number): number | null {
    // ni les bouts de ligne ni les mots d'une figure ne disent où sont les colonnes
    const text = lines.filter(line => line.x1 - line.x0 > (to - from) * .2), narrow = text.filter(line => line.x1 - line.x0 < (to - from) * .6);
    if (narrow.length < Math.max(8, text.length / 3)) return null;
    let best: {x: number; wide: number} | null = null, open: number | null = null;
    for (let x = from + (to - from) * .25; x <= to - (to - from) * .25 + 2; x += 2) {
      let cross = 0, left = 0, right = 0;
      for (const line of narrow) if (line.x1 <= x + 1) left++; else if (line.x0 >= x - 1) right++; else cross++;
      const clear = x <= to - (to - from) * .25 && cross <= narrow.length * .04 && Math.min(left, right) >= narrow.length * .15;
      if (clear) open ??= x;
      else if (open !== null) { if (!best || x - open > best.wide) best = {x: (open + x - 2) / 2, wide: x - open}; open = null; }
    }
    return best && best.x;
  }
  /** Colonne après colonne ; une ligne qui traverse la gouttière sépare ce qui
   *  est au-dessus de ce qui est au-dessous. */
  function inOrder(lines: Line[], from: number, to: number, depth = 0): Line[] {
    const x = depth < 2 ? gutter(lines, from, to) : null;
    const down = [...lines].sort((a, b) => Math.abs(a.base - b.base) > 2 ? a.base - b.base : a.x0 - b.x0);
    if (x === null) {
      const column = {x0: Math.min(...lines.map(line => line.x0)), x1: Math.max(...lines.map(line => line.x1))};
      for (const line of down) line.column = column;
      return down;
    }
    const out: Line[] = [];
    let left: Line[] = [], right: Line[] = [];
    const turn = () => {
      if (left.length) out.push(...inOrder(left, from, x, depth + 1));
      if (right.length) out.push(...inOrder(right, x, to, depth + 1));
      left = []; right = [];
    };
    for (const line of down) {
      if (line.x0 < x - 2 && line.x1 > x + 2) { turn(); out.push(line); }
      else if ((line.x0 + line.x1) / 2 < x) left.push(line);
      else right.push(line);
    }
    turn();
    return out;
  }
  /** Les lignes droites de la page, dans l'ordre de lecture. */
  function linesOf(printed: Printed): Line[] {
    const lines = fileLines(printed).filter(line => !line.turned);
    return lines.length ? inOrder(lines, 0, printed.viewport.width) : [];
  }
  /** Sans l'en-tête ni le pied : ce qui, tout en haut ou tout en bas, est
   *  séparé du texte par un blanc. */
  function bodyOf(printed: Printed, lines: Line[]): Line[] {
    const {height} = printed.viewport, out = new Set<Line>();
    const peel = (rows: Line[], edge: (line: Line) => boolean, gap: (line: Line, next: Line) => number) => {
      let last = -1;
      for (let i = 0; i + 1 < rows.length && edge(rows[i]); i++) if (gap(rows[i], rows[i + 1]) > .8 * rows[i].size) last = i;
      rows.slice(0, last + 1).forEach(line => out.add(line));
    };
    peel([...lines].sort((a, b) => a.y0 - b.y0), line => line.y1 < height * .08, (line, next) => next.y0 - line.y1);
    peel([...lines].sort((a, b) => b.y1 - a.y1), line => line.y0 > height * .92, (line, next) => line.y0 - next.y1);
    return lines.filter(line => !out.has(line));
  }
  /** Le bout d'une ligne, en cadres de la page. */
  function lineBoxes(printed: Printed, line: Line, from = 0, to = line.text.length): Box[] {
    const first = line.from[from], last = line.from[to - 1];
    return first && last ? passageBoxes(printed, {start: first.item, from: first.at, end: last.item, to: last.at + 1}) : [];
  }
  /** La ligne où l'on arrive : la première sous la destination, dans sa colonne. */
  function lineAt(printed: Printed, lines: Line[], place: {y: number; x?: number | null}): Line | null {
    const y = place.y * printed.viewport.height, x = typeof place.x === "number" ? place.x * printed.viewport.width : null;
    let best: Line | null = null, least = Infinity;
    for (const line of lines) {
      const away = Math.max(0, line.y0 - y);
      if (line.y1 < y + 1 || away > 3 * line.size) continue;
      // une destination peut tomber un peu à gauche de sa ligne : au bout d'une
      // colonne, elle vise plutôt la suivante ; jamais loin à sa droite
      const {width} = printed.viewport, {x0, x1} = line.column;
      const aside = x === null ? 0 : x > line.x1 ? Infinity : x > x1 - .15 * (x1 - x0) ? width * .19 : Math.max(0, line.x0 - x);
      if (aside > width * .2) continue;
      if (away + aside * .2 < least) { least = away + aside * .2; best = line; }
    }
    return best;
  }

  return {rectBox, placeOf, baseOf, passageBoxes, linesOf, bodyOf, lineBoxes, lineAt};
}
export type AtelierPdfPageApi = ReturnType<typeof createAtelierPdfPageApi>;
export type PdfPrinted = Parameters<AtelierPdfPageApi["linesOf"]>[0];
export type PdfLine = ReturnType<AtelierPdfPageApi["linesOf"]>[number];
export type PdfBox = ReturnType<AtelierPdfPageApi["lineBoxes"]>[number];
