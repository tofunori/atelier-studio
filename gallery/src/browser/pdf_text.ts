// Le texte d'une page de PDF tel qu'on le lit : lignes, colonnes, paragraphes,
// mots, et ce qui joint deux morceaux. Géométrie pure, sans DOM ni pdf.js
// (essayé par pdf_text.test.mts) ; l'unité est celle des boîtes reçues.
(function(root, factory){
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierPdfText = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createAtelierPdfTextApi);
/** `y` : la ligne où il est écrit (sa base) ; rien pour un texte tourné. */
export type PdfPiece = {text: string; l: number; t: number; r: number; b: number; size: number; y?: number};
type Box = {l: number; r: number; t: number; b: number};
type Line = {pieces: PdfPiece[]; core: PdfPiece; l: number; r: number; edge: -1 | 0 | 1};
/** Une page lue : `pieces` dans l'ordre de lecture, et, pour chaque morceau, ce
 *  qui le joint au précédent, son paragraphe, sa ligne, et s'il est en tête ou
 *  en pied. `cells` partage la page : une colonne, ou ce qui la traverse. */
export type PdfPageText = {pieces: PdfPiece[]; order: number[]; joins: string[]; para: number[]; line: number[]; edge: number[]; cells: Box[];
  lines: {from: number; to: number; l: number; r: number; t: number; b: number; edge: number; cell: number}[]};
export type PdfPoint = {index: number; offset: number};
function createAtelierPdfTextApi(){
  /** Trait d'union refermé en fin de ligne : il disparaît du texte joint. */
  const CLOSED = "\u00ad";
  const middle = (box: {t: number; b: number}) => (box.t + box.b) / 2;
  const median = (values: number[]) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)] || 0;
  const quantile = (values: number[], q: number) => values.slice().sort((a, b) => a - b)[Math.round((values.length - 1) * q)] || 0;

  /** Rangées de la page entière. Un exposant ou un indice rejoint la ligne qu'il
   *  touche : on compare au morceau le plus long, pas à la boîte grossie. */
  function rowsOf(pieces: PdfPiece[]){
    const rows: {core: PdfPiece; pieces: PdfPiece[]}[] = [];
    for (const piece of pieces.slice().sort((a, b) => a.t - b.t)) {
      let best = null, most = 0.5;
      for (const row of rows.slice(-8)) {
        const shared = Math.min(row.core.b, piece.b) - Math.max(row.core.t, piece.t);
        const ratio = shared / Math.min(row.core.b - row.core.t, piece.b - piece.t);
        if (ratio >= most) { most = ratio; best = row; }
      }
      if (!best) { rows.push({core: piece, pieces: [piece]}); continue; }
      best.pieces.push(piece);
      if (piece.text.length > best.core.text.length) best.core = piece;
    }
    for (const row of rows) row.pieces.sort((a, b) => a.l - b.l);
    return rows;
  }
  const lineOf = (pieces: PdfPiece[]): Line => ({pieces, edge: 0, l: pieces[0].l, r: Math.max(...pieces.map(p => p.r)),
    core: pieces.reduce((a, b) => b.text.length > a.text.length ? b : a)});
  /** Coupe une rangée là où le blanc est plus large qu'une espace : une gouttière, ou deux cases d'un tableau. */
  function runsOf(row: {pieces: PdfPiece[]}, em: number){
    const runs: PdfPiece[][] = [];
    let reach = -Infinity;
    for (const piece of row.pieces) {
      if (piece.l - reach >= 0.9 * em) runs.push([piece]); else runs.at(-1).push(piece);
      reach = Math.max(reach, piece.r);
    }
    return runs.map(lineOf);
  }
  /** La gouttière d'une région : la verticale que rien ne traverse sur la plus
   *  grande part de texte. Des deux côtés il faut quatre lignes et de la largeur,
   *  et d'un côté au moins des phrases : les colonnes d'un tableau n'en sont pas. */
  function gutterOf(runs: Line[], box: Box, em: number){
    const width = box.r - box.l, sorted = runs.slice().sort((a, b) => middle(a.core) - middle(b.core));
    let best: {score: number; x: number; to: number; top: number; bottom: number} | null = null;
    for (let x = box.l + 0.2 * width; x <= box.l + 0.8 * width; x += 0.4 * em) {
      const fresh = () => [0, 1].map(() => ({lines: 0, prose: 0, chars: 0, l: Infinity, r: -Infinity}));
      let sides = fresh(), top = box.t;
      for (const run of [...sorted, null]) {
        if (run && (run.r <= x || run.l >= x)) {
          const side = sides[run.l >= x ? 1 : 0], chars = run.pieces.reduce((n, p) => n + p.text.length, 0);
          side.lines++; side.chars += chars; if (chars >= 25) side.prose++;
          side.l = Math.min(side.l, run.l); side.r = Math.max(side.r, run.r);
          continue;
        }
        const score = Math.min(sides[0].chars, sides[1].chars);
        if (sides.every(side => side.lines >= 4 && side.r - side.l > 0.15 * width) && sides.some(side => side.prose > 2) && score >= (best?.score || 1)) {
          if (best?.score === score && best.top === top) best.to = x;
          else if (score > (best?.score || 0)) best = {score, x, to: x, top, bottom: run ? run.core.t - 0.2 * em : box.b};
        }
        sides = fresh(); top = run ? run.core.b + 0.1 * em : top;
      }
    }
    return best && {x: (best.x + best.to) / 2, top: best.top, bottom: best.bottom};
  }
  /** Range une région comme on la lit : ce qui est au-dessus de la gouttière, la
   *  colonne de gauche, celle de droite, puis ce qui est dessous ; et ainsi de suite. */
  function cellsOf(pieces: PdfPiece[], box: Box, em: number): (Box & {lines: Line[]})[] {
    if (!pieces.length) return [];
    const rows = rowsOf(pieces), cut = gutterOf(rows.flatMap(row => runsOf(row, em)), box, em);
    if (!cut) return [{...box, lines: rows.map(row => lineOf(row.pieces)).sort((a, b) => middle(a.core) - middle(b.core))}];
    const {x, top, bottom} = cut, parts: PdfPiece[][] = [[], [], [], []];
    for (const piece of pieces) parts[middle(piece) <= top ? 0 : middle(piece) >= bottom ? 3 : piece.l + piece.r < 2 * x ? 1 : 2].push(piece);
    const boxes = [{b: top}, {t: top, b: bottom, r: x}, {t: top, b: bottom, l: x}, {t: bottom}];
    return parts.flatMap((part, i) => cellsOf(part, {...box, ...boxes[i]}, em));
  }
  /** En-tête et pied courants : trois lignes au plus, au bord, séparées du corps par un blanc. */
  function markEdges(lines: Line[], height: number, em: number){
    for (const end of [-1, 1] as const) {
      const sorted = lines.slice().sort((a, b) => end * (b.core.b - a.core.b));
      let taken = 0;
      while (taken < sorted.length) {
        const {core} = sorted[taken], next = sorted[taken + 1];
        if (end > 0 ? core.t < height * 0.9 : core.b > height * 0.1) { taken = 0; break; }
        taken++;
        if (!next) { taken = 0; break; }
        if ((end > 0 ? core.t - next.core.b : next.core.t - core.b) > 0.8 * em) break;
      }
      // la même hauteur dans l'autre colonne n'est pas une ligne de plus
      const heights = new Set(sorted.slice(0, taken).map(line => Math.round(middle(line.core) / em)));
      if (heights.size <= 3) for (const line of sorted.slice(0, taken)) line.edge = end;
    }
  }
  const lineText = (line: Line) => line.pieces.map(p => p.text).join("").trim();
  /** Ce qui sépare deux lignes d'une même phrase : rien, une espace, ou un trait d'union à refermer. */
  function closing(before: string, after: string, compounds: Set<string>){
    const cut = /([\p{L}\p{M}]+)[-\u2010\u00ad]\s*$/u.exec(before), rest = /^\s*(\p{Ll}[\p{L}\p{M}]*)/u.exec(after);
    if (!cut || !rest) return " ";
    return compounds.has((cut[1] + "-" + rest[1]).toLowerCase()) ? "" : CLOSED;
  }
  /** D'une colonne ou d'une page à la suivante : la phrase continue, ou un nouveau paragraphe. */
  function seam(before: string, after: string, compounds: Set<string> = new Set()){
    return /[\p{L}\p{N},;(\u2013\u2014-]\s*$/u.test(before) && /^\s*[\p{Ll}(]/u.test(after) ? closing(before, after, compounds) : "\n";
  }
  /** Les lignes d'une même colonne d'affilée : où commence chaque paragraphe. */
  function splitParagraphs(group: Line[]){
    const left = quantile(group.map(line => line.l), 0.1), right = quantile(group.map(line => line.r), 0.9);
    const steps = group.slice(1).map((line, i) => middle(line.core) - middle(group[i].core)), step = median(steps);
    const pushed = (line: Line) => line.l - left > 0.8 * line.core.size;
    const hanging = group.filter(pushed).length > group.length / 2;   // bibliographie : c'est la première ligne qui sort
    return group.map((line, i) => {
      if (!i) return true;
      const before = group[i - 1], size = line.core.size;
      if (Math.abs(before.core.size - size) > 0.12 * size || steps[i - 1] > 1.5 * step) return true;
      if (hanging ? !pushed(line) : pushed(line) && !pushed(before)) return true;
      return right - before.r > 2.5 * size && /[.!?:]\W{0,2}$/.test(lineText(before));
    });
  }
  function readPage(given: PdfPiece[], width: number, height: number): PdfPageText {
    const pieces = given.filter(piece => piece.text.trim()), em = median(pieces.map(p => p.size)) || 1;
    const all = rowsOf(pieces).map(row => lineOf(row.pieces));
    markEdges(all, height, em);
    const edge = (at: number) => all.filter(line => line.edge === at).sort((a, b) => middle(a.core) - middle(b.core));
    const page = {l: 0, r: width, t: 0, b: height};
    const groups = [{...page, lines: edge(-1)}, ...cellsOf(edge(0).flatMap(line => line.pieces), page, em), {...page, lines: edge(1)}].filter(group => group.lines.length);
    const compounds = new Set((pieces.map(p => p.text).join(" ").match(/[\p{L}\p{M}]+-\p{Ll}[\p{L}\p{M}]*/gu) || []).map(word => word.toLowerCase()));

    const out: PdfPageText = {pieces: [], order: [], joins: [], para: [], line: [], edge: [], cells: [], lines: []};
    const rank = new Map(given.map((piece, i) => [piece, i]));
    let para = -1, before: Line | null = null;
    for (const {lines, l, r, t, b} of groups) {
      const breaks = splitParagraphs(lines);
      lines.forEach((line, i) => {
        let join = "";
        if (before) join = i ? (breaks[i] ? "\n" : closing(lineText(before), lineText(line), compounds))
          : before.edge === line.edge && Math.abs(before.core.size - line.core.size) < 0.12 * line.core.size ? seam(lineText(before), lineText(line), compounds) : "\n";
        if (!before || join === "\n") para++;
        const from = out.pieces.length;
        line.pieces.forEach((piece, k) => {
          const prev = line.pieces[k - 1];
          out.joins.push(!prev ? join : piece.l - prev.r > 0.12 * em && !/\s$/.test(prev.text) && !/^\s/.test(piece.text) ? " " : "");
          out.pieces.push(piece); out.order.push(rank.get(piece)); out.para.push(para); out.line.push(out.lines.length); out.edge.push(line.edge);
        });
        out.lines.push({from, to: out.pieces.length - 1, l: line.l, r: line.r, t: line.core.t, b: line.core.b, edge: line.edge, cell: out.cells.length});
        before = line;
      });
      out.cells.push(lines[0].edge ? {l: 0, r: 0, t: 0, b: 0} : {l, r, t, b});
    }
    return out;
  }

  /** Le morceau le plus proche d'un point, dans la colonne où il tombe : la ligne
   *  d'abord, puis la place dans la ligne. `body` ignore l'en-tête et le pied. */
  function hit(page: PdfPageText, x: number, y: number, body = false){
    const off = (low: number, high: number, at: number) => at < low ? low - at : at > high ? at - high : 0;
    const cell = page.cells.findIndex(({l, r, t, b}) => x >= l && x < r && y >= t && y < b);
    let best = null, near = Infinity, beside = Infinity;
    for (const line of page.lines) {
      if (line.edge ? body : cell >= 0 && line.cell !== cell) continue;
      const away = off(line.t, line.b, y), dx = off(line.l, line.r, x);
      if (away < near || (away === near && dx < beside)) { best = line; near = away; beside = dx; }
    }
    if (!best) return null;
    let index = best.from, close = Infinity;
    for (let i = best.from; i <= best.to; i++) {
      const {l, r, t, b} = page.pieces[i], d = off(l, r, x) + off(t, b, y) / 100;   // un exposant au-dessus d'un mot
      if (d < close) { close = d; index = i; }
    }
    return {index, away: near, beside};
  }

  const WORD = /[\p{L}\p{N}\p{M}_'\u2019]/u;
  type Text = {texts: string[]; joins: string[]; para: number[]};
  /** Du point au mot, ou au paragraphe, qui le contient. Un mot coupé en fin de
   *  ligne, ou en deux morceaux collés, est un seul mot. */
  function spread({texts, joins, para}: Text, at: PdfPoint, unit: "char" | "word" | "para"): [PdfPoint, PdfPoint] {
    if (unit === "char") return [at, at];
    if (unit === "para") {
      let from = at.index, to = at.index;
      while (from > 0 && para[from - 1] === para[at.index]) from--;
      while (to < para.length - 1 && para[to + 1] === para[at.index]) to++;
      return [{index: from, offset: 0}, {index: to, offset: texts[to].length}];
    }
    const glued = (index: number) => index > 0 && index < texts.length && (joins[index] === "" || joins[index] === CLOSED);
    const word = (index: number, offset: number) => {
      const text = texts[index], c = text[offset];
      if (c === undefined) return false;
      if (WORD.test(c)) return true;
      if (/[.,]/.test(c)) return /\d/.test(text[offset - 1] || "") && /\d/.test(text[offset + 1] || "");
      return /[-\u2010\u00ad]/.test(c) && joins[index + 1] === CLOSED && !text.slice(offset + 1).trim();
    };
    let {index, offset} = at;
    if (!word(index, offset) && offset > 0 && word(index, offset - 1)) offset--;
    if (!word(index, offset)) return [{index, offset}, {index, offset: Math.min(texts[index].length, offset + 1)}];
    const from = {index, offset}, to = {index, offset: offset + 1};
    for (;;) {
      if (from.offset > 0) { if (!word(from.index, from.offset - 1)) break; from.offset--; }
      else if (glued(from.index) && word(from.index - 1, texts[from.index - 1].length - 1)) { from.index--; from.offset = texts[from.index].length; }
      else break;
    }
    for (;;) {
      if (to.offset < texts[to.index].length) { if (!word(to.index, to.offset)) break; to.offset++; }
      else if (glued(to.index + 1) && word(to.index + 1, 0)) { to.index++; to.offset = 0; }
      else break;
    }
    return [from, to];
  }
  const before = (a: PdfPoint, b: PdfPoint) => a.index - b.index || a.offset - b.offset;
  /** D'où l'on est parti à où l'on est : le mot (ou le paragraphe) de départ reste toujours pris en entier. */
  function reach(from: [PdfPoint, PdfPoint], to: [PdfPoint, PdfPoint]){
    return before(to[0], from[0]) < 0 ? {anchor: from[1], focus: to[0]} : {anchor: from[0], focus: before(to[1], from[1]) < 0 ? from[1] : to[1]};
  }
  /** Le texte choisi, lignes recousues : une espace où il en faut une, un saut entre paragraphes. */
  function joinText(segments: {index: number; text: string}[], joins: string[]){
    let out = "";
    segments.forEach(({index, text}, i) => {
      const join = i ? joins[index] ?? " " : "";
      out = join === CLOSED ? out.replace(/[-\u2010\u00ad]\s*$/, "") + text : out + join + text;
    });
    return out.replace(/\u00ad/g, "").replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").trim();
  }
  return {readPage, hit, spread, reach, seam, joinText};
}
export type AtelierPdfTextApi = ReturnType<typeof createAtelierPdfTextApi>;
