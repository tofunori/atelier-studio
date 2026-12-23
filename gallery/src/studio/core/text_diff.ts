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
/** Lignes : au-delà de ces retouches, celles qui n'existent qu'une fois servent
 * d'abord de repères. L'écart minimal d'un manuscrit revu partout se cherchait
 * longtemps, pour rien. */
const LINE_EDITS = 200;
/** Glissement cherché pour un ajout ou un retrait pur, en mots. */
const MAX_SLIDE = 400;

const TOKEN = /\\(?:[A-Za-z@]+\*?|[^A-Za-z@\n])|[\p{L}\p{N}]+|\n|[^\S\n]+|[^]/gu;
const WORDS = /[\p{L}\p{N}]+/gu;
const BLANK = /^\s+$/;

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

/** Ce signe est-il un blanc, au sens de `\s` ? */
export function isBlank(code: number): boolean {
  if (code <= 32) return code === 32 || (code >= 9 && code <= 13);
  return code === 160 || (code >= 0x1680 && BLANK.test(String.fromCharCode(code)));
}

/** Nombre de signes identiques qui se suivent à partir de `a[i]` et de `b[j]`. */
export function commonRun(a: string, i: number, b: string, j: number): number {
  const most = Math.min(a.length - i, b.length - j);
  let run = 0;
  // Par tranches : comparer deux bouts entiers va bien plus vite que signe à signe.
  for (let size = 4096; size > 0;) {
    if (run + size <= most && a.slice(i + run, i + run + size) === b.slice(j + run, j + run + size)) run += size;
    else size >>= 1;
  }
  return run;
}

/** Nombre de signes identiques à la fin des deux textes, `most` au plus. */
function commonEnd(a: string, b: string, most: number): number {
  let run = 0;
  for (let size = 4096; size > 0;) {
    const toA = a.length - run, toB = b.length - run;
    if (run + size <= most && a.slice(toA - size, toA) === b.slice(toB - size, toB)) run += size;
    else size >>= 1;
  }
  return run;
}

/** Fin commune de `tail` signes, ramenée à des lignes entières. */
function wholeLines(a: string, b: string, tail: number): number {
  const opens = (text: string): boolean => text.length === tail || text[text.length - tail - 1] === "\n";
  if (opens(a) && opens(b)) return tail;
  const cut = tail ? a.indexOf("\n", a.length - tail) : -1;
  return cut < 0 ? 0 : a.length - cut - 1;
}

/** Ce que deux textes ont en commun au début et à la fin, en lignes entières.
 * `least` : le début dont on est sûr. Une ligne ajoutée à côté de sa pareille
 * peut être l'une ou l'autre ; plus haut que `least`, rien n'a bougé. */
function commonLines(a: string, b: string): {start: number; end: number; least: number} {
  const run = commonRun(a, 0, b, 0), start = run && a.lastIndexOf("\n", run - 1) + 1;
  const shorter = Math.min(a.length, b.length), tail = commonEnd(a, b, shorter);
  return {start, end: wholeLines(a, b, Math.min(tail, shorter - start)), least: Math.min(start, shorter - wholeLines(a, b, tail))};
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

/** Écart entre deux suites de numéros. Minimal jusqu'à `patience` retouches ;
 * au-delà, d'un repère à l'autre. */
function diffIds(a: Int32Array, b: Int32Array, patience: number): TextChange[] {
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
  const shortestWithin = (limit: number): TextChange[] | null => shortestEdit(innerA, innerB, Math.min(limit, innerA.length + innerB.length));
  const exact = shortestWithin(patience);
  if (exact) return shift(exact, start, start);
  const fixed = anchors(innerA, innerB);
  if (!fixed.length) {
    const last = patience < MAX_EDITS ? shortestWithin(MAX_EDITS) : null;
    return last ? shift(last, start, start) : [{fromA: start, toA, fromB: start, toB}];
  }
  const out: TextChange[] = [];
  let x = 0, y = 0;
  for (const [nextA, nextB] of [...fixed, [innerA.length, innerB.length] as [number, number]]) {
    if (nextA > x || nextB > y) {
      out.push(...shift(diffIds(innerA.subarray(x, nextA), innerB.subarray(y, nextB), patience), start + x, start + y));
    }
    x = nextA + 1; y = nextB + 1;
  }
  return out;
}

/** Écart entre deux suites de mots, en rangs. */
export function diffLists(a: readonly string[], b: readonly string[], patience = MAX_EDITS): TextChange[] {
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
  return diffIds(encode(a), encode(b), patience);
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
  return toParagraphs(alignLines(a, b), a, b);
}

function alignLines(a: string, b: string): TextChange[] {
  if (a === b) return [];
  // Rogner d'abord les deux bouts communs, au saut de ligne près : un document
  // de 900 Ko dont une phrase change ne découpe que cette phrase.
  const {start, end} = commonLines(a, b);
  const linesA = splitLines(a.slice(start, a.length - end)), linesB = splitLines(b.slice(start, b.length - end));
  return toOffsets(diffLists(linesA, linesB, LINE_EDITS), offsets(linesA, start), offsets(linesB, start));
}

/** Début de la ligne qui finit en `at`, fin de celle qui y commence. */
const lineBefore = (text: string, at: number): number => (at < 2 ? 0 : text.lastIndexOf("\n", at - 2) + 1);
const lineAfter = (text: string, at: number): number => text.indexOf("\n", at) + 1 || text.length;

/** Des lignes ajoutées, ou retirées, glissent le long de celles qu'elles
 * répètent : on les fait commencer avec un paragraphe. Se juge dans les textes
 * entiers : dans la seule partie comparée, un paragraphe emportait la ligne vide
 * d'après lui, mais celle d'avant quand rien d'autre ne changeait plus loin. */
export function toParagraphs(changes: readonly TextChange[], a: string, b: string): TextChange[] {
  const whole = changes.reduce<TextChange[]>(append, []);
  whole.forEach((change, index) => { toParagraph(change, a, b, whole[index - 1], whole[index + 1]); });
  return whole.reduce<TextChange[]>(append, []);
}

/** Ajoute un changement à la liste ; s'il touche le dernier, ils n'en font qu'un. */
function append(changes: TextChange[], change: TextChange): TextChange[] {
  const last = changes[changes.length - 1];
  if (last && last.toA === change.fromA && last.toB === change.fromB) changes[changes.length - 1] = {...last, toA: change.toA, toB: change.toB};
  else changes.push(change);
  return changes;
}

function toParagraph(change: TextChange, a: string, b: string, previous?: TextChange, next?: TextChange): void {
  const added = change.fromA === change.toA;
  if (added === (change.fromB === change.toB)) return;
  const text = added ? b : a, from = added ? change.fromB : change.fromA, to = added ? change.toB : change.toA;
  const starts = (at: number): boolean => at === 0 || text[at - 1] === "\n";
  const begins = (at: number): boolean => at === 0 || !text.slice(lineBefore(text, at), at).trim();
  // Des mots ajoutés dans une ligne ne glissent pas d'une ligne à l'autre.
  if (!starts(from) || !(starts(to) || to === text.length)) return;
  const low = !previous ? 0 : added ? previous.toB : previous.toA, high = !next ? text.length : added ? next.fromB : next.fromA;
  let by = 0;
  if (!begins(from)) {
    for (let k = 0, x = from, y = to; k < MAX_SLIDE && x > low; k++) {
      const upX = lineBefore(text, x), upY = lineBefore(text, y);
      if (text.slice(upX, x) !== text.slice(upY, y)) break;
      x = upX; y = upY;
      if (begins(x)) { by = x - from; break; }
    }
    for (let k = 0, x = from, y = to; !by && k < MAX_SLIDE && y < high; k++) {
      const downX = lineAfter(text, x), downY = lineAfter(text, y);
      if (text.slice(x, downX) !== text.slice(y, downY)) break;
      x = downX; y = downY;
      if (begins(x)) by = x - from;
    }
  }
  // Entre deux lignes vides, la première reste devant : le paragraphe ajouté
  // commence à sa première ligne écrite.
  while (to + by < high && text[from + by] === "\n" && text[to + by] === "\n") by++;
  change.fromA += by; change.toA += by; change.fromB += by; change.toB += by;
}

/** Un écart par lignes, et les deux textes qu'il sépare. */
export interface LineDiff { a: string; b: string; changes: readonly TextChange[] }

/** `diffLines`, repris d'un écart voisin : l'un des deux textes, ou les deux,
 * viennent de changer à un endroit (un passage accepté ou refusé). Seul cet
 * endroit est relu, et les autres passages restent tels qu'ils étaient. */
export function followLines(known: LineDiff, a: string, b: string): LineDiff {
  const keptA = known.a === a ? null : commonLines(known.a, a), keptB = known.b === b ? null : commonLines(known.b, b);
  if (!keptA && !keptB) return known;
  // Une retouche qui touche un passage peut le défaire : il se relit avec elle.
  const before = (c: TextChange): boolean => (!keptA || c.toA < keptA.least) && (!keptB || c.toB < keptB.least);
  const after = (c: TextChange): boolean => (!keptA || c.fromA > known.a.length - keptA.end) && (!keptB || c.fromB > known.b.length - keptB.end);
  const all = known.changes;
  let head = 0, tail = all.length;
  while (head < all.length && before(all[head]!)) head++;
  while (tail > head && after(all[tail - 1]!)) tail--;
  const byA = a.length - known.a.length, byB = b.length - known.b.length;
  const moved = (c: TextChange, moveA: number, moveB: number): TextChange =>
    ({fromA: c.fromA + moveA, toA: c.toA + moveA, fromB: c.fromB + moveB, toB: c.toB + moveB});
  const touch = (left?: TextChange, right?: TextChange): boolean => !!left && !!right && left.toA === right.fromA && left.toB === right.fromB;
  for (;;) {
    const last = all[head - 1], next = all[tail] && moved(all[tail]!, byA, byB);
    const fromA = last ? last.toA : 0, fromB = last ? last.toB : 0;
    const fresh = alignLines(a.slice(fromA, next?.fromA), b.slice(fromB, next?.fromB)).map((c) => moved(c, fromA, fromB));
    fresh.forEach((change, index) => { toParagraph(change, a, b, fresh[index - 1] ?? last, fresh[index + 1] ?? next); });
    // Un passage neuf qui en touche un autre peut le défaire (un paragraphe
    // rendu à côté de son retrait) : ils se relisent ensemble.
    if (touch(last, fresh[0])) { head--; continue; }
    if (touch(fresh[fresh.length - 1], next)) { tail++; continue; }
    return {a, b, changes: [...fresh, ...all.slice(tail).map((c) => moved(c, byA, byB))].reduce(append, all.slice(0, head))};
  }
}

const SENTENCE_END = /^[.!?…]$/;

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

/** Écart mot à mot, sans rien regrouper ni déplacer : chaque mot commun garde
 * sa place, même seul entre deux passages réécrits. */
export function diffTokens(a: string, b: string): TextChange[] {
  const ta = tokenize(a), tb = tokenize(b);
  return toOffsets(diffLists(ta, tb), offsets(ta), offsets(tb));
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

/** Fin de phrase, ligne vide, ligne qui commence par une commande ou un
 * commentaire, ou ligne faite d'une seule commande (`\centering`) : la phrase
 * écrite dessous n'est pas la sienne. Le retrait d'une ligne reste avec elle. */
const SENTENCE_BREAK = /[.!?…]["'”’»)\]}]*(?:(?:[^\S\n]*\n)+|[^\S\n]+)|\n(?:[^\S\n]*\n)+|\n(?=[^\S\n]*[\\%])|^[^\S\n]*\\[a-zA-Z@]+\*?(?:\[[^\]\n]*\]|\{[^{}\n]*\})*(?:[^\S\n]*\n)+/gm;
/** « et al. », « Fig. » : ce point-là ne finit pas la phrase. */
const ABBREVIATION = /\b(?:al|cf|ca|vs|Fig|Figs|Eq|Eqs|Sect|Tab|No|Dr|e\.g|i\.e)$/;
const PARAGRAPH_BREAK = /\n(?:[^\S\n]*\n)+/g;

/** Débuts des morceaux, 0 et la fin du texte compris. `known` : un texte voisin
 * déjà découpé, dont le début et la fin se reprennent tels quels. */
function bounds(text: string, breaks: RegExp, known?: {text: string; at: readonly number[]}): number[] {
  let out = [0], tail = Infinity, rank = 0;
  const by = known ? text.length - known.text.length : 0;
  if (known) {
    const {start, end} = commonLines(known.text, text);
    while (rank < known.at.length && known.at[rank]! < start) rank++;
    out = known.at.slice(0, Math.max(1, rank));
    // Un point se lit avec les signes qui le précèdent (« et al. »).
    tail = text.length - end + 8;
  }
  const next = new RegExp(breaks);
  next.lastIndex = out[out.length - 1]!;
  for (let match = next.exec(text); match; match = next.exec(text)) {
    const at = match.index + match[0].length;
    if (at >= text.length) break;
    if (at <= out[out.length - 1]!) continue;
    if (match[0][0] === "." && !match[0].includes("\n\n") && ABBREVIATION.test(text.slice(Math.max(0, match.index - 8), match.index))) continue;
    out.push(at);
    if (at < tail) continue;
    while (rank < known!.at.length && known!.at[rank]! + by < at) rank++;
    if (known!.at[rank]! + by === at) return out.concat(known!.at.slice(rank + 1).map((place) => place + by));
  }
  out.push(text.length);
  return out;
}

let recent: Array<{text: string; at: number[]}> = [];
/** Débuts de phrase dans du LaTeX, 0 et la fin du texte compris. Qui suit une
 * histoire relit le même texte plusieurs fois, ou presque le même : les derniers
 * sont gardés. */
export function sentenceBounds(text: string): readonly number[] {
  const known = recent.find((entry) => entry.text === text);
  if (known) return known.at;
  const at = bounds(text, SENTENCE_BREAK, recent[0]);
  recent = [{text, at}, ...recent.slice(0, 2)];
  return at;
}

/** Débuts de paragraphe, 0 et la fin du texte compris. */
export function paragraphBounds(text: string): readonly number[] {
  return bounds(text, PARAGRAPH_BREAK);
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

type Compare = (a: string, b: string) => readonly TextChange[];

/** Deux morceaux face à face. `closer` : l'un vient de l'autre, reste à dire ce
 * qui y a changé ; sinon il est ajouté, retiré ou remplacé en entier. */
interface Facing extends TextChange { closer: boolean }

/** Met chaque morceau changé en face de celui dont il vient. Autant de morceaux
 * sans pareil d'un côté que de l'autre : ils ont été récrits sur place
 * (`inPlace`), chacun fait face à celui de même rang. `null` : trop de morceaux. */
function faceToFace(a: string, b: string, breaks: RegExp, threshold: number, inPlace: boolean): Facing[] | null {
  if (!a || !b) return a || b ? [{fromA: 0, toA: a.length, fromB: 0, toB: b.length, closer: false}] : [];
  const atA = bounds(a, breaks), atB = bounds(b, breaks);
  const cut = (text: string, at: readonly number[]): string[] => at.slice(1).map((to, index) => text.slice(at[index]!, to));
  const partsA = cut(a, atA), partsB = cut(b, atB);
  if (partsA.length * partsB.length > MAX_PAIRS) return null;
  const out: Facing[] = [];
  const face = (i: number, x: number, j: number, y: number, closer: boolean): void => {
    out.push({fromA: atA[i]!, toA: atA[x]!, fromB: atB[j]!, toB: atB[y]!, closer});
  };
  let i = 0, j = 0;
  for (const [x, y] of [...pairUp(partsA, partsB, threshold), [partsA.length, partsB.length] as [number, number]]) {
    if (inPlace && x - i === y - j) for (; i < x; i++, j++) face(i, i + 1, j, j + 1, true);
    else if (x > i || y > j) face(i, x, j, y, false);
    if (x < partsA.length && partsA[x] !== partsB[y]) face(x, x + 1, y, y + 1, true);
    i = x + 1; j = y + 1;
  }
  return out;
}

/** Compare de plus près, un à un, les morceaux qui se font face. */
export function compareFacing(facing: readonly Facing[], a: string, b: string, closer: Compare): TextChange[] {
  return facing.flatMap(({closer: again, ...whole}) => {
    const {fromA, toA, fromB, toB} = whole;
    return again ? closer(a.slice(fromA, toA), b.slice(fromB, toB)).map((c) =>
      ({fromA: fromA + c.fromA, toA: fromA + c.toA, fromB: fromB + c.fromB, toB: fromB + c.toB})) : [whole];
  });
}

const diffSentences: Compare = (a, b) => {
  const facing = faceToFace(a, b, SENTENCE_BREAK, SAME_SENTENCE, false);
  return facing ? compareFacing(facing, a, b, diffBlock) : diffBlock(a, b);
};
const diffParagraphs: Compare = (a, b) => {
  const facing = facingParagraphs(a, b);
  return facing ? compareFacing(facing, a, b, diffSentences) : diffBlock(a, b);
};

/** Les paragraphes changés, chacun en face de celui dont il vient ; `null` s'il
 * y en a trop pour chercher. */
export function facingParagraphs(a: string, b: string): Facing[] | null {
  return faceToFace(a, b, PARAGRAPH_BREAK, SAME_PARAGRAPH, true);
}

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
export function diffBlocks(a: string, b: string, lines: readonly TextChange[] = diffLines(a, b)): TextChange[] {
  return joined(lines, a);
}

function joined(changes: readonly TextChange[], a: string): TextChange[] {
  const out: TextChange[] = [];
  for (const change of changes) {
    const last = out[out.length - 1];
    if (last && (change.fromA <= last.toA || !a.slice(last.toA, change.fromA).trim())) { last.toA = change.toA; last.toB = change.toB; }
    else out.push({...change});
  }
  return out;
}

/** Les mêmes passages, étendus aux paragraphes qu'ils entament. Deux figures
 * ont des lignes en commun (`\centering`) qui ne disent pas laquelle est
 * devenue l'autre : c'est tout le paragraphe qui le dit. */
export function changedParagraphs(lines: readonly TextChange[], a: string, b: string): TextChange[] {
  const written = (text: string, from: number, to: number): boolean => from < to && !!text.slice(from, to).trim();
  return joined(lines.map((change, index) => {
    const {fromA, toA, fromB, toB} = change;
    const low = lines[index - 1]?.toA ?? 0, high = lines[index + 1]?.fromA ?? a.length;
    let start = fromA, end = toA;
    // Une ligne vide au bord du changement ferme déjà le paragraphe.
    if (written(a, fromA, Math.min(toA, lineAfter(a, fromA))) || written(b, fromB, Math.min(toB, lineAfter(b, fromB))))
      while (start > low && written(a, lineBefore(a, start), start)) start = lineBefore(a, start);
    if (written(a, Math.max(fromA, lineBefore(a, toA)), toA) || written(b, Math.max(fromB, lineBefore(b, toB)), toB))
      while (end < high && written(a, end, lineAfter(a, end))) end = lineAfter(a, end);
    return {fromA: start, toA: end, fromB: fromB - (fromA - start), toB: toB + end - toA};
  }), a);
}

/** Écart mot à mot de deux textes. */
export function diffWords(a: string, b: string): TextChange[] {
  return changedParagraphs(diffLines(a, b), a, b).flatMap((block) => {
    const before = a.slice(block.fromA, block.toA), after = b.slice(block.fromB, block.toB);
    return trim(diffParagraphs(before, after), before, after).map((c) => ({
      fromA: block.fromA + c.fromA, toA: block.fromA + c.toA, fromB: block.fromB + c.fromB, toB: block.fromB + c.toB,
    }));
  });
}
