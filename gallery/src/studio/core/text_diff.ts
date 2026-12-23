/** Écart entre deux textes, comme un lecteur le raconterait : quel paragraphe,
 * quelle phrase, quels mots. Pur : ni page, ni CodeMirror.
 *
 * Un document de thèse ne change qu'à quelques endroits à la fois : on rogne
 * ce qui est commun aux deux bouts et on met de côté les lignes intactes. Dans
 * ce qui reste, chaque paragraphe retrouve celui dont il vient (par ses mots,
 * pas par sa place), puis chaque phrase, et seules deux phrases qui se
 * ressemblent sont comparées mot à mot. Un texte entièrement réécrit reste
 * rapide : passé un budget, on montre un remplacement entier. */

/** `a[fromA, toA)` est devenu `b[fromB, toB)`. */
export interface TextChange { fromA: number; toA: number; fromB: number; toB: number }

/** Distance d'édition au-delà de laquelle on cesse de chercher l'écart minimal. */
const MAX_EDITS = 1200;
/** Glissement cherché pour un ajout ou un retrait pur, en mots. */
const MAX_SLIDE = 400;

const TOKEN = /\\(?:[A-Za-z@]+\*?|[^A-Za-z@\n])|[\p{L}\p{N}]+|\n|[^\S\n]+|[^]/gu;
const WORDS = /[\p{L}\p{N}]+/gu;

export function tokenize(text: string): string[] {
  return text.match(TOKEN) ?? [];
}

/** Lignes avec leur saut de ligne. */
export function splitLines(text: string): string[] {
  const out: string[] = [];
  for (let from = 0; from < text.length;) {
    const to = text.indexOf("\n", from) + 1 || text.length;
    out.push(text.slice(from, to));
    from = to;
  }
  return out;
}

export function countWords(text: string): number {
  return text.match(WORDS)?.length ?? 0;
}

/** Myers : écart minimal entre deux suites de numéros, ou `null` passé `limit`. */
function shortestEdit(a: Int32Array, b: Int32Array, limit: number): TextChange[] | null {
  const n = a.length, m = b.length, off = limit + 1;
  const reach = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= limit && found < 0; d++) {
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && reach[off + k - 1]! < reach[off + k + 1]!);
      let x = down ? reach[off + k + 1]! : reach[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      reach[off + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
    trace.push(reach.slice(off - d - 1, off + d + 2));
  }
  if (found < 0) return null;
  const changes: TextChange[] = [];
  let x = n, y = m;
  for (let d = found; d > 0; d--) {
    const previous = trace[d - 1]!, at = (k: number): number => previous[k + d]!;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const kBefore = down ? k + 1 : k - 1;
    const xBefore = at(kBefore), yBefore = xBefore - kBefore;
    // Après l'édition, la diagonale commune ; avant elle, l'édition elle-même.
    const step = down
      ? {fromA: xBefore, toA: xBefore, fromB: yBefore, toB: yBefore + 1}
      : {fromA: xBefore, toA: xBefore + 1, fromB: yBefore, toB: yBefore};
    const next = changes[changes.length - 1];
    if (next && next.fromA === step.toA && next.fromB === step.toB) {
      next.fromA = step.fromA; next.fromB = step.fromB;
    } else changes.push(step);
    x = xBefore; y = yBefore;
  }
  return changes.reverse();
}

/** Repères : numéros présents une seule fois des deux côtés, dans le même ordre. */
function anchors(a: Int32Array, b: Int32Array): Array<[number, number]> {
  const places = (list: Int32Array): Map<number, number> => {
    const seen = new Map<number, number>();
    list.forEach((id, index) => { seen.set(id, seen.has(id) ? -1 : index); });
    return seen;
  };
  const inA = places(a), inB = places(b);
  const pairs: Array<[number, number]> = [];
  for (const [id, x] of inA) {
    const y = inB.get(id);
    if (x >= 0 && y !== undefined && y >= 0) pairs.push([x, y]);
  }
  // Plus longue suite croissante (les paires sont déjà dans l'ordre de `a`).
  const tails: number[] = [], before = new Array<number>(pairs.length).fill(-1);
  pairs.forEach(([, y], index) => {
    let low = 0, high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[tails[middle]!]![1] < y) low = middle + 1; else high = middle;
    }
    if (low > 0) before[index] = tails[low - 1]!;
    tails[low] = index;
  });
  const chain: Array<[number, number]> = [];
  for (let index = tails.length ? tails[tails.length - 1]! : -1; index >= 0; index = before[index]!) chain.push(pairs[index]!);
  return chain.reverse();
}

/** Écart entre deux suites de numéros. */
function diffIds(a: Int32Array, b: Int32Array): TextChange[] {
  let start = 0;
  const shortest = Math.min(a.length, b.length);
  while (start < shortest && a[start] === b[start]) start++;
  let end = 0;
  while (end < shortest - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const toA = a.length - end, toB = b.length - end;
  if (start === toA && start === toB) return [];
  if (start === toA || start === toB) return [{fromA: start, toA, fromB: start, toB}];
  const innerA = a.subarray(start, toA), innerB = b.subarray(start, toB);
  const shift = (list: TextChange[], byA: number, byB: number): TextChange[] => list.map((c) =>
    ({fromA: c.fromA + byA, toA: c.toA + byA, fromB: c.fromB + byB, toB: c.toB + byB}));
  const exact = shortestEdit(innerA, innerB, Math.min(MAX_EDITS, innerA.length + innerB.length));
  if (exact) return shift(exact, start, start);
  const fixed = anchors(innerA, innerB);
  if (!fixed.length) return [{fromA: start, toA, fromB: start, toB}];
  const out: TextChange[] = [];
  let x = 0, y = 0;
  for (const [nextA, nextB] of [...fixed, [innerA.length, innerB.length] as [number, number]]) {
    if (nextA > x || nextB > y) {
      out.push(...shift(diffIds(innerA.subarray(x, nextA), innerB.subarray(y, nextB)), start + x, start + y));
    }
    x = nextA + 1; y = nextB + 1;
  }
  return out;
}

function diffLists(a: readonly string[], b: readonly string[]): TextChange[] {
  const ids = new Map<string, number>();
  const encode = (list: readonly string[]): Int32Array => {
    const out = new Int32Array(list.length);
    list.forEach((item, index) => {
      let id = ids.get(item);
      if (id === undefined) { id = ids.size; ids.set(item, id); }
      out[index] = id;
    });
    return out;
  };
  return diffIds(encode(a), encode(b));
}

function offsets(list: readonly string[], from = 0): number[] {
  const out = [from];
  for (const item of list) out.push(out[out.length - 1]! + item.length);
  return out;
}

function toOffsets(changes: readonly TextChange[], a: readonly number[], b: readonly number[]): TextChange[] {
  return changes.map((c) => ({fromA: a[c.fromA]!, toA: a[c.toA]!, fromB: b[c.fromB]!, toB: b[c.toB]!}));
}

/** Écart par lignes entières, en positions de caractères. */
export function diffLines(a: string, b: string): TextChange[] {
  if (a === b) return [];
  // Rogner d'abord les deux bouts communs, au saut de ligne près : un document
  // de 900 Ko dont une phrase change ne découpe que cette phrase.
  const shortest = Math.min(a.length, b.length);
  let start = 0;
  while (start < shortest && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  if (start) start = a.lastIndexOf("\n", start - 1) + 1;
  let end = 0;
  while (end < shortest - start && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)) end++;
  if (end) {
    const cut = a.indexOf("\n", a.length - end);
    end = cut < 0 ? 0 : a.length - cut - 1;
  }
  const linesA = splitLines(a.slice(start, a.length - end)), linesB = splitLines(b.slice(start, b.length - end));
  const changes = diffLists(linesA, linesB);
  settle(changes, linesA, linesB, (lines, at) => (at === 0 || !lines[at - 1]!.trim() ? 1 : 0));
  return toOffsets(changes, offsets(linesA, start), offsets(linesB, start));
}

const SENTENCE_END = /^[.!?…]$/;
const BLANK = /^\s+$/;

/** Une bonne place pour couper : début de paragraphe, de ligne, de phrase, de mot. */
function cutQuality(tokens: readonly string[], at: number): number {
  const before = tokens[at - 1], earlier = tokens[at - 2];
  if (before === undefined) return 5;
  if (before === "\n") return earlier === undefined || earlier === "\n" ? 5 : 4;
  if (SENTENCE_END.test(before)) return 2;
  if (BLANK.test(before)) return earlier !== undefined && SENTENCE_END.test(earlier) ? 3 : 1;
  return 0;
}

type Quality = (tokens: readonly string[], at: number) => number;

function slide(tokens: readonly string[], from: number, to: number, low: number, high: number, quality: Quality): number {
  let best = 0, reached = quality(tokens, from);
  for (let k = 1; k <= MAX_SLIDE && from - k >= low && tokens[from - k] === tokens[to - k]; k++) {
    const q = quality(tokens, from - k);
    if (q > reached) { reached = q; best = -k; }
  }
  for (let k = 1; k <= MAX_SLIDE && to + k <= high && tokens[from + k - 1] === tokens[to + k - 1]; k++) {
    const q = quality(tokens, from + k);
    if (q > reached) { reached = q; best = k; }
  }
  return best;
}

/** Un ajout ou un retrait pur peut glisser le long du texte qu'il répète :
 * « Le glacier fond. Le glacier avance. » On le pose où il commence une phrase. */
function settle(changes: TextChange[], a: readonly string[], b: readonly string[], quality: Quality): void {
  changes.forEach((change, index) => {
    const pureInsert = change.fromA === change.toA;
    if (pureInsert === (change.fromB === change.toB)) return;
    const previous = changes[index - 1], next = changes[index + 1];
    const by = pureInsert
      ? slide(b, change.fromB, change.toB, previous ? previous.toB : 0, next ? next.fromB : b.length, quality)
      : slide(a, change.fromA, change.toA, previous ? previous.toA : 0, next ? next.fromA : a.length, quality);
    change.fromA += by; change.toA += by; change.fromB += by; change.toB += by;
  });
}

/** Écart mot à mot de deux blocs. Des mots communs isolés entre deux passages
 * réécrits (« le », une virgule) ne les séparent pas. */
function diffBlock(a: string, b: string): TextChange[] {
  const ta = tokenize(a), tb = tokenize(b);
  const raw = diffLists(ta, tb);
  const words = (list: readonly string[], from: number, to: number): number => {
    let n = 0;
    for (let k = from; k < to; k++) if (countWords(list[k]!)) n++;
    return n;
  };
  const size = (c: TextChange): number => Math.max(words(ta, c.fromA, c.toA), words(tb, c.fromB, c.toB));
  const merged: TextChange[] = [];
  for (const change of raw) {
    const last = merged[merged.length - 1];
    if (last) {
      const common = words(ta, last.toA, change.fromA);
      const small = Math.min(size(last), size(change));
      const touching = common === 0 && ta.slice(last.toA, change.fromA).join("").length <= 2 && !ta.slice(last.toA, change.fromA).includes("\n");
      if ((touching && small > 0) || (common > 0 && common * 3 <= small)) {
        last.toA = change.toA; last.toB = change.toB;
        continue;
      }
    }
    merged.push({...change});
  }
  settle(merged, ta, tb, cutQuality);
  return toOffsets(merged, offsets(ta), offsets(tb));
}

const SENTENCE_BREAK = /[.!?…]["'”’»)\]}]*\s+|\n[^\S\n]*\n\s*|\n(?=[^\S\n]*[\\%])/g;
/** « et al. », « Fig. » : ce point-là ne finit pas la phrase. */
const ABBREVIATION = /\b(?:al|cf|ca|vs|Fig|Figs|Eq|Eqs|Sect|Tab|No|Dr|e\.g|i\.e)$/;
const PARAGRAPH_BREAK = /\n[^\S\n]*\n\s*/g;

function bounds(text: string, breaks: RegExp): number[] {
  const out = [0];
  for (const match of text.matchAll(breaks)) {
    const at = match.index + match[0].length;
    if (at <= out[out.length - 1]! || at >= text.length) continue;
    if (match[0][0] === "." && !match[0].includes("\n\n") && ABBREVIATION.test(text.slice(Math.max(0, match.index - 8), match.index))) continue;
    out.push(at);
  }
  out.push(text.length);
  return out;
}

let recent: Array<{text: string; at: number[]}> = [];
/** Débuts de phrase dans du LaTeX, 0 et la fin du texte compris. Qui suit une
 * histoire relit le même texte plusieurs fois : les derniers sont gardés. */
export function sentenceBounds(text: string): readonly number[] {
  const known = recent.find((entry) => entry.text === text);
  if (known) return known.at;
  const at = bounds(text, SENTENCE_BREAK);
  recent = [{text, at}, ...recent.slice(0, 2)];
  return at;
}

/** Au-delà, on ne cherche plus d'où vient chaque morceau. */
const MAX_PAIRS = 20_000;
/** Part de mots communs à partir de laquelle deux morceaux sont le même. */
const SAME_PARAGRAPH = 0.3, SAME_SENTENCE = 0.4;

/** Mots que deux phrases ont en commun, dans le même ordre. */
function sharedWords(a: readonly string[], b: readonly string[]): number {
  let above = new Uint16Array(b.length + 1), row = new Uint16Array(b.length + 1);
  for (const word of a) {
    for (let j = 1; j <= b.length; j++) row[j] = word === b[j - 1] ? above[j - 1]! + 1 : Math.max(above[j]!, row[j - 1]!);
    [above, row] = [row, above];
  }
  return above[b.length]!;
}

/** Paires de morceaux qui se correspondent, dans l'ordre : celles qui gardent
 * ensemble le plus de mots. */
function pairUp(a: readonly string[], b: readonly string[], threshold: number): Array<[number, number]> {
  const listsA = a.map((text) => text.match(WORDS) ?? []), listsB = b.map((text) => text.match(WORDS) ?? []);
  const bag = (words: readonly string[]): Map<string, number> => {
    const out = new Map<string, number>();
    for (const word of words) out.set(word, (out.get(word) ?? 0) + 1);
    return out;
  };
  const bagsA = listsA.map(bag), bagsB = listsB.map(bag);
  const common = (i: number, j: number): number => {
    const total = listsA[i]!.length + listsB[j]!.length;
    if (a[i] === b[j]) return Math.max(1, total / 2) + 0.5;
    let shared = 0;
    for (const [word, count] of bagsA[i]!) shared += Math.min(count, bagsB[j]!.get(word) ?? 0);
    // Les mots passe-partout (« the », « of ») se retrouvent partout : entre
    // deux phrases, ils ne comptent que s'ils viennent dans le même ordre.
    if (shared && total <= 160 && 2 * shared >= threshold * total) shared = sharedWords(listsA[i]!, listsB[j]!);
    return shared && 2 * shared >= threshold * total ? shared : 0;
  };
  const width = b.length + 1;
  const best = new Float64Array((a.length + 1) * width), kept = new Float64Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const here = i * width + j, value = common(i, j);
      const paired = value ? value + best[here + width + 1]! : 0;
      const skipped = Math.max(best[here + width]!, best[here + 1]!);
      best[here] = Math.max(paired, skipped);
      kept[here] = value && paired >= skipped ? 1 : 0;
    }
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    const here = i * width + j;
    if (kept[here]) { pairs.push([i, j]); i++; j++; }
    else if (best[here + width]! >= best[here + 1]!) i++;
    else j++;
  }
  return pairs;
}

type Compare = (a: string, b: string) => TextChange[];

/** Morceau par morceau : ceux qui se correspondent sont comparés de plus près,
 * les autres sont ajoutés, retirés ou remplacés en entier. Autant de morceaux
 * sans pareil d'un côté que de l'autre : ils ont été récrits sur place
 * (`inPlace`), chacun remplace celui de même rang. */
function diffPieces(a: string, b: string, breaks: RegExp, threshold: number, closer: Compare, inPlace?: Compare): TextChange[] {
  const whole = [{fromA: 0, toA: a.length, fromB: 0, toB: b.length}];
  if (!a || !b) return a || b ? whole : [];
  const atA = bounds(a, breaks), atB = bounds(b, breaks);
  const cut = (text: string, at: readonly number[]): string[] => at.slice(1).map((to, index) => text.slice(at[index]!, to));
  const partsA = cut(a, atA), partsB = cut(b, atB);
  if (partsA.length * partsB.length > MAX_PAIRS) return diffBlock(a, b);
  const out: TextChange[] = [];
  const add = (list: readonly TextChange[], byA: number, byB: number): void => {
    for (const c of list) out.push({fromA: c.fromA + byA, toA: c.toA + byA, fromB: c.fromB + byB, toB: c.toB + byB});
  };
  let i = 0, j = 0;
  for (const [x, y] of [...pairUp(partsA, partsB, threshold), [partsA.length, partsB.length] as [number, number]]) {
    if (inPlace && x - i === y - j) for (; i < x; i++, j++) add(inPlace(partsA[i]!, partsB[j]!), atA[i]!, atB[j]!);
    else if (x > i || y > j) out.push({fromA: atA[i]!, toA: atA[x]!, fromB: atB[j]!, toB: atB[y]!});
    if (x < partsA.length && partsA[x] !== partsB[y]) add(closer(partsA[x]!, partsB[y]!), atA[x]!, atB[y]!);
    i = x + 1; j = y + 1;
  }
  return out;
}

const diffSentences: Compare = (a, b) => diffPieces(a, b, SENTENCE_BREAK, SAME_SENTENCE, diffBlock);
const diffParagraphs: Compare = (a, b) => diffPieces(a, b, PARAGRAPH_BREAK, SAME_PARAGRAPH, diffSentences, diffSentences);

const blank = (ch: string | undefined): boolean => ch !== undefined && !ch.trim();

/** Rogne les blancs communs aux deux bouts de chaque changement. Un simple
 * blanc rejoint le changement qu'il touche ; deux phrases voisines, une ajoutée
 * et une retouchée, restent deux changements. */
function trim(changes: readonly TextChange[], a: string, b: string): TextChange[] {
  const shave = (c: TextChange): TextChange => {
    while (c.toA > c.fromA && c.toB > c.fromB && a[c.toA - 1] === b[c.toB - 1] && blank(a[c.toA - 1])) { c.toA--; c.toB--; }
    while (c.toA > c.fromA && c.toB > c.fromB && a[c.fromA] === b[c.fromB] && blank(a[c.fromA])) { c.fromA++; c.fromB++; }
    return c;
  };
  const space = (c: TextChange): boolean => !a.slice(c.fromA, c.toA).trim() && !b.slice(c.fromB, c.toB).trim();
  const out: TextChange[] = [];
  for (const change of changes) {
    const c = shave({...change}), last = out[out.length - 1];
    if (last && last.toA === c.fromA && last.toB === c.fromB && (space(last) || space(c))) { last.toA = c.toA; last.toB = c.toB; shave(last); }
    else out.push(c);
  }
  return out.filter((c) => c.toA > c.fromA || c.toB > c.fromB);
}

/** Passages changés, en lignes entières. Des lignes vides restées en place
 * entre deux d'entre eux ne disent pas quel paragraphe est devenu lequel : ils
 * n'en font qu'un. */
export function diffBlocks(a: string, b: string): TextChange[] {
  const blocks: TextChange[] = [];
  for (const block of diffLines(a, b)) {
    const last = blocks[blocks.length - 1];
    if (last && !a.slice(last.toA, block.fromA).trim()) { last.toA = block.toA; last.toB = block.toB; }
    else blocks.push({...block});
  }
  return blocks;
}

/** Écart mot à mot de deux textes. */
export function diffWords(a: string, b: string): TextChange[] {
  return diffBlocks(a, b).flatMap((block) => {
    const before = a.slice(block.fromA, block.toA), after = b.slice(block.fromB, block.toB);
    return trim(diffParagraphs(before, after), before, after).map((c) => ({
      fromA: block.fromA + c.fromA, toA: block.fromA + c.toA, fromB: block.fromB + c.fromB, toB: block.fromB + c.toB,
    }));
  });
}
