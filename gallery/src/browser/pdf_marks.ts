// La place des marques sur la page : un trait suit la ligne de texte, pas la
// boîte du mot. Le voile couvre la ligne, le trait passe sous les jambages, et
// deux lignes serrées ne se chevauchent pas. Géométrie pure (essayée par
// pdf_marks.test.mts) ; seules `page` et `lay` touchent aux éléments.
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfMarks = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfMarksApi);
function createAtelierPdfMarksApi(){
  type Piece = {text: string; l: number; r: number; t: number; b: number; size: number; y?: number};
  type Text = {pieces: Piece[]; lines: {from: number; to: number}[]};
  /** Une ligne de texte, en parts de la page (`size` et les hauteurs : parts de sa hauteur).
   *  `floor` : le bas du trait de la ligne du dessus, sans son épaisseur. */
  type Row = {l: number; r: number; t: number; b: number; base: number; size: number; floor: number};
  /** La page telle qu'elle est affichée : ses pixels, et combien d'écran par pixel. */
  type Page = {width: number; height: number; ratio: number; rows: Row[]};
  type Box = {left: number; top: number; width: number; height: number; line: number};
  /** En corps de la ligne : haut du voile, dessous des jambages, milieu des minuscules. */
  const UP = 0.88, DOWN = 0.22, MIDDLE = 0.26, PIN = 0.28;
  const STROKE = 1.5;

  /** Les lignes d'une page lue par `pdf_text.ts`. Une ligne d'exposants ou
   *  d'indices n'en est pas une : ses marques vont à la ligne qu'elle touche. */
  function rowsOf(text: Text, width: number, height: number): Row[] {
    const rows: Row[] = [];
    // un grand blanc : deux cases d'un tableau, ou une marge et le texte, pas forcément à la même hauteur
    const runs = text.lines.flatMap(({from, to}) => {
      const out: Piece[][] = [];
      let reach = -Infinity;
      for (const piece of text.pieces.slice(from, to + 1)) {
        if (piece.l - reach > piece.size) out.push([piece]); else out.at(-1).push(piece);
        reach = Math.max(reach, piece.r);
      }
      return out;
    });
    for (const pieces of runs) {
      const size = Math.max(...pieces.map(p => p.size)), l = pieces[0].l, r = Math.max(...pieces.map(p => p.r));
      // le corps de la ligne : le plus long de ses morceaux de pleine taille
      const core = pieces.filter(p => p.size > 0.85 * size || p.text.length > 12).reduce((a, b) => b.text.length > a.text.length ? b : a);
      if (!Number.isFinite(core.y)) continue;   // texte tourné : la boîte du mot fait foi
      rows.push({l: l / width, r: r / width, t: core.t / height, b: core.b / height, base: core.y / height, size: core.size / height, floor: -1});
    }
    const across = (a: Row, b: Row, slack = 0) => a.l < b.r + slack && b.l < a.r + slack;
    const real: Row[] = [];
    for (const row of rows) {
      const big = rows.find(big => big.size * 0.85 > row.size && across(row, big, big.size)
        && Math.min(row.b, big.b) - Math.max(row.t, big.t) > 0.25 * (row.b - row.t));
      if (big) { big.l = Math.min(big.l, row.l); big.r = Math.max(big.r, row.r); } else real.push(row);
    }
    for (const row of real) for (const over of real)
      if (across(row, over) && over.base < row.base - 0.3 * row.size) row.floor = Math.max(row.floor, over.base + DOWN * over.size);
    return real;
  }
  /** La ligne d'un rectangle enregistré ; aucune pour un scan, un texte tourné ou un cadre sur plusieurs lignes. */
  function rowOf([x, y, w, h]: readonly number[], rows: Row[]): Row | null {
    let best = null, most = 0.35;
    for (const row of rows) {
      if (x >= row.r || x + w <= row.l) continue;
      const shared = (Math.min(row.b, y + h) - Math.max(row.t, y)) / Math.min(row.b - row.t, h);
      if (shared > most) { most = shared; best = row; }
    }
    return best && h < 1.9 * (best.b - best.t) ? best : null;
  }
  /** Les boîtes à dessiner, en parts de la page mais posées sur les pixels de
   *  l'écran : une par ligne et par passage d'un trait. `line` : la hauteur du
   *  barré dans la boîte. */
  function place(rects: readonly (readonly number[])[], {width, height, ratio, rows}: Page): Box[] {
    const snap = (value: number) => Math.round(value * ratio) / ratio;
    const boxes: {row: Row | null; l: number; r: number; t: number; b: number}[] = [];
    for (const rect of rects) {
      const row = rowOf(rect, rows), l = rect[0] * width, r = l + rect[2] * width;
      const same = row && boxes.find(box => box.row === row && l <= box.r + 1.2 * row.size * height && r >= box.l - 1.2 * row.size * height);
      if (same) { same.l = Math.min(same.l, l); same.r = Math.max(same.r, r); continue; }
      if (!row) { boxes.push({row, l, r, t: rect[1] * height, b: (rect[1] + rect[3]) * height}); continue; }
      const base = row.base * height, size = row.size * height, floor = row.floor < 0 ? -Infinity : row.floor * height + STROKE + 1 / ratio;
      boxes.push({row, l, r, t: Math.min(base - 0.5 * size, Math.max(base - UP * size, floor)), b: base + DOWN * size});
    }
    return boxes.map(({row, l, r, t, b}) => {
      const top = snap(t), bottom = Math.max(snap(b), top + 1), left = snap(l - 1), right = snap(r + 1);
      const line = row ? snap((row.base - MIDDLE * row.size) * height - STROKE / 2) : snap(t + 0.56 * (b - t));
      return {left: left / width, top: top / height, width: (right - left) / width, height: (bottom - top) / height, line: (line - top) / (bottom - top)};
    });
  }
  /** Hauteur du centre d'une pastille : le milieu des lettres de la première ligne, en pixels. */
  function pinTop(rect: readonly number[], {height, rows}: Page){
    const row = rowOf(rect, rows);
    return (row ? row.base - PIN * row.size : (rect[1] || 0) + (rect[3] || 0) / 2) * height;
  }

  const ROWS = new WeakMap<object, Row[]>(), DRAWN = new WeakMap<Element, number>();
  /** Mesure la page une fois, avant d'y dessiner. */
  function page(div: HTMLElement): Page {
    const width = div.clientWidth || div.getBoundingClientRect().width || 1000, height = div.clientHeight || div.getBoundingClientRect().height || 1000;
    const layer = div.querySelector<HTMLElement & {_text?: Text}>(".textLayer"), text = layer?._text;
    if (text && !ROWS.has(text)) ROWS.set(text, rowsOf(text, parseFloat(layer.style.width), parseFloat(layer.style.height)));
    DRAWN.set(div, height);
    return {width, height, ratio: globalThis.devicePixelRatio || 1, rows: text ? ROWS.get(text) : []};
  }
  /** Dessinée à une autre taille : ses marques ne tombent plus sur les pixels. */
  const stale = (div: HTMLElement) => DRAWN.has(div) && DRAWN.get(div) !== div.clientHeight;
  function lay(el: HTMLElement, box: Box){
    el.style.left = box.left * 100 + "%"; el.style.top = box.top * 100 + "%";
    el.style.width = box.width * 100 + "%"; el.style.height = box.height * 100 + "%";
    if (el.dataset.k === "st") el.style.setProperty("--line", box.line * 100 + "%");
  }
  /** Un surligneur de Zotero n'a qu'une couleur : son voile, et la même plus foncée pour l'encre. */
  function inks(color: string){
    const rgb = (color.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);
    return {veil: rgb.join(","), ink: rgb.map(value => Math.round(value * 0.8)).join(",")};
  }

  let active: string | null = null;
  const isActive = (id: unknown) => active !== null && String(id) === active;
  /** La marque dont la fiche est ouverte se voit un peu plus ; rien ne se déplace. */
  if (typeof document !== "undefined") document.addEventListener("pdf-annot-active", event => {
    active = (event as CustomEvent<string | null>).detail;
    for (const el of document.querySelectorAll<HTMLElement>(".pg [data-aid], #reading [data-annot]"))
      el.classList.toggle("is-active", isActive(el.dataset.aid ?? el.dataset.annot));
  });
  return {rowsOf, place, pinTop, page, stale, lay, inks, isActive};
}
export type AtelierPdfMarksApi = ReturnType<typeof createAtelierPdfMarksApi>;
