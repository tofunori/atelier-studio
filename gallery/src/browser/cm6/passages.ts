/** Une révision racontée comme un lecteur la verrait : un passage par paragraphe,
 * titre, point de liste ou figure. Un paragraphe déplacé est dit déplacé, un
 * paragraphe coupé en deux reste un seul passage. Chacun s'accepte ou se refuse
 * sans toucher aux autres. Pur : ni page, ni CodeMirror. */

import {
  bounds, commonLines, diffLines, diffLists, diffPhrase, likely, lineAfter, lineBefore, pairUp, splitLines, type TextChange,
} from "../../studio/core/text_diff.ts";
import {Source, fused, gather, ink, parted, readUnits, type Unit} from "./latex_units.ts";

export interface Span { from: number; to: number }

/** Une phrase changée (une ligne, dans une figure ou une équation). */
export interface Retouch extends TextChange {
  kind: "words" | "rewritten" | "added" | "removed";
  /** Les mots retirés et les mots écrits. */
  marks: readonly TextChange[];
}

/** Ancien texte à montrer au-dessus de la ligne qui commence en `at`. */
export interface Old {
  at: number;
  /** Des lignes de code gardent leur mise en page ; la prose se lit d'un trait. */
  code: boolean;
  pieces: readonly OldPiece[];
}
/** `skip` : des phrases intactes, passées sous silence. */
export interface OldPiece extends Span { kind: "same" | "gone" | "skip" }

/** Une place où l'ancien texte cède au nouveau. `lines` : des lignes dans une
 * équation ou une figure ; les autres places sont des paragraphes entiers.
 * `alone` : un ajout ou un retrait entre deux paragraphes qui se suivent dans
 * l'autre texte. */
export interface Part extends TextChange { kind: "lines" | "whole" | "alone" }

export interface Passage extends TextChange {
  kind: "changed" | "added" | "removed" | "moved" | "split" | "joined";
  /** Ce qui se décide ensemble : une place, ou deux pour un paragraphe déplacé. */
  parts: readonly Part[];
  retouches: readonly Retouch[];
  old: readonly Old[];
  /** Mots écrits et lignes touchées, dans le nouveau texte. */
  written: readonly Span[];
  lines: readonly Span[];
  /** D'où vient un passage déplacé : sa place d'avant, dans le nouveau texte. */
  origin: number | null;
  /** Combien de paragraphes il porte. */
  count: number;
}

/** Part de mots communs à partir de laquelle deux paragraphes, deux phrases, sont
 * les mêmes ; et deux paragraphes, dont l'un a changé de place. */
const SAME_UNIT = 0.3, SAME_SENTENCE = 0.4, SAME_ELSEWHERE = 0.7;
/** En dessous, un paragraphe ne se reconnaît pas ailleurs, ni une moitié de l'autre. */
const WORDS_TO_MOVE = 8, WORDS_TO_SPLIT = 5, SPLIT_SHARE = 0.6;
/** Au-delà, une phrase dont si peu de mots sont restés a été récrite. */
const REWRITTEN = 0.5, REWRITTEN_IN_PIECES = 0.65, MANY_PIECES = 4;
/** Une note ou une incise, même longue, ajoutée à une phrase restée la même (ou
 * retirée d'elle) ne la récrit pas. */
const UNTOUCHED = 0.9, FEW_PIECES = 2;
/** Lignes intactes qui séparent deux passages d'une même figure. */
const FAR_LINES = 8;
/** Deux changements plus éloignés que ça, en caractères, ne se relisent pas ensemble. */
const NEAR = 400;

const written = (text: string, from: number, to: number): boolean => from < to && /\S/.test(text.slice(from, to));
const shifted = <T extends TextChange>(change: T, byA: number, byB: number): T =>
  ({...change, fromA: change.fromA + byA, toA: change.toA + byA, fromB: change.fromB + byB, toB: change.toB + byB});

/** Un texte finit toujours par une ligne vide : son dernier paragraphe se
 * déplace ou se retire alors comme les autres. */
function closing(text: string): string {
  if (!text || /\n[^\S\n]*\n$/.test(text)) return "";
  return text.endsWith("\n") ? "\n" : "\n\n";
}

// ── Quel paragraphe est devenu lequel ─────────────────────────────────────────

/** Des morceaux face à face. `paired` : les uns viennent des autres. `loose` :
 * les uns sont partis, les autres sont neufs, ou venus d'ailleurs. `blank` : une
 * ligne vide, ajoutée ou retirée entre deux morceaux intacts. */
interface Face extends TextChange { kind: "paired" | "loose" | "blank"; was: readonly Unit[]; now: readonly Unit[] }

/** Étend un changement aux paragraphes, puis aux figures et aux équations, qu'il
 * entame. Autour de lui, entre `low` et `high`, les deux textes sont les mêmes. */
function widen(change: TextChange, a: Source, b: Source, low: number, high: number): TextChange {
  const {fromA, toA, fromB, toB} = change;
  const lines = (text: string, from: number, to: number): boolean =>
    written(text, from, Math.min(to, lineAfter(text, from))) && written(text, Math.max(from, lineBefore(text, to)), to) && !fused(text, from) && !fused(text, to);
  let up = 0, down = 0;
  // Une équation ou un point de liste glissé entre deux lignes, ou retiré, ne
  // touche pas à ce qui l'entoure.
  const alone = (fromA === toA && lines(b.text, fromB, toB)) || (fromB === toB && lines(a.text, fromA, toA));
  if (!alone) {
    const glued = (text: string, at: number): boolean => at > 0 && at < text.length && written(text, lineBefore(text, at), at) && written(text, at, lineAfter(text, at));
    if (glued(a.text, fromA) || glued(b.text, fromB)) up = paragraphAbove(a.text, fromA, low);
    if (glued(a.text, toA) || glued(b.text, toB)) down = paragraphBelow(a.text, toA, high);
  }
  // Une ligne vide d'un seul côté, juste sous un paragraphe : il se relit avec elle.
  const under = (text: string, at: number): boolean => at > 0 && at < text.length && written(text, lineBefore(text, at), at) && !written(text, at, lineAfter(text, at));
  if (!up && under(a.text, fromA) !== under(b.text, fromB)) up = paragraphAbove(a.text, fromA, low);
  for (let was = -1; was !== up + down;) {
    was = up + down;
    const top = Math.max(blockAbove(a, fromA - up), blockAbove(b, fromB - up));
    down = Math.min(high - toA, down + Math.max(blockBelow(a, toA + down), blockBelow(b, toB + down)));
    up = Math.min(fromA - low, up + top);
    if (top) up += paragraphAbove(a.text, fromA - up, low);
  }
  // Les lignes vides d'après vont avec le paragraphe.
  for (let next = toA + down; next < high && !written(a.text, next, lineAfter(a.text, next)); next = toA + down) down = Math.min(high, lineAfter(a.text, next)) - toA;
  return {fromA: fromA - up, toA: toA + down, fromB: fromB - up, toB: toB + down};
}

function paragraphAbove(text: string, from: number, low: number): number {
  let at = from;
  while (at > low && written(text, lineBefore(text, at), at)) at = lineBefore(text, at);
  return from - Math.max(at, low);
}
function paragraphBelow(text: string, from: number, high: number): number {
  let at = from;
  while (at < high && written(text, at, lineAfter(text, at))) at = lineAfter(text, at);
  return Math.min(at, high) - from;
}
/** Ce qu'il faut remonter, ou descendre, pour ne pas couper une figure. */
function blockAbove(source: Source, at: number): number {
  const block = source.blockAt(at);
  return block && block.from < at ? at - block.from : 0;
}
function blockBelow(source: Source, at: number): number {
  const block = source.blockAt(at);
  return block && block.from < at ? block.to - at : 0;
}

/** Les morceaux qui se font face entre deux textes, ou deux bouts de textes. */
function align(a: Source, b: Source, region: TextChange, changes: readonly TextChange[], next?: Face): Face[] {
  const wide: TextChange[] = [];
  changes.forEach((change, index) => {
    const next = widen(change, a, b, changes[index - 1]?.toA ?? region.fromA, changes[index + 1]?.fromA ?? region.toA), last = wide[wide.length - 1];
    // Des paragraphes qui se suivent se lisent ensemble : lequel est devenu
    // lequel, ce sont leurs mots qui le disent, pas leur rang.
    if (last && !written(a.text, last.toA, next.fromA)) { last.toA = next.toA; last.toB = next.toB; }
    else wide.push(next);
  });
  return wide.flatMap((change) => faceUnits(a, b, change, change.toA === region.toA && next?.kind === "loose"));
}

/** Le morceau qui commence en `at`. */
function unitAt(source: Source, at: number): Unit | undefined {
  const {text} = source, end = source.blockAt(at)?.to ?? at + paragraphBelow(text, at, text.length);
  return readUnits(source, at, end)[0];
}

/** Morceaux `[i, x)` d'avant devenus les morceaux `[j, y)` d'après. */
interface Link { i: number; x: number; j: number; y: number }
const turned = (links: readonly Link[]): Link[] => links.map(({i, x, j, y}) => ({i: j, x: y, j: i, y: x}));

/** `open` : juste après, des morceaux sont partis ou arrivés. */
function faceUnits(a: Source, b: Source, change: TextChange, open: boolean): Face[] {
  const U = readUnits(a, change.fromA, change.toA), V = readUnits(b, change.fromB, change.toB);
  // Des morceaux intacts aux deux bouts : inutile de les comparer.
  let head = 0, tail = 0;
  const least = Math.min(U.length, V.length);
  while (head < least && U[head]!.id === V[head]!.id) head++;
  while (tail < least - head && U[U.length - 1 - tail]!.id === V[V.length - 1 - tail]!.id) tail++;
  const end: Link = {i: U.length - tail, x: U.length - tail, j: V.length - tail, y: V.length - tail};
  const read = (source: Source, units: readonly Unit[], to: number): string[] => units.slice(head, to).map((unit) => {
    const raw = source.text.slice(unit.from, unit.end);
    return unit.literal ? raw : ink(raw);
  });
  const were = read(a, U, end.i), are = read(b, V, end.j);
  const pairs = pairUp(were, are, SAME_UNIT, (i, j) => U[head + i]!.code === V[head + j]!.code);
  let links: Link[] = pairs.map(([i, j]) => ({i, x: i + 1, j, y: j + 1}));
  halves(links, were, are, (j) => V[head + j]!.code);
  links = turned(links);
  halves(links, are, were, (i) => U[head + i]!.code);
  links = turned(links).map(({i, x, j, y}) => ({i: head + i, x: head + x, j: head + j, y: head + y}));
  links = enclose(links, b, V, head, end.j);
  links = turned(enclose(turned(links), a, U, head, end.i));

  const out: Face[] = [];
  const startA = (i: number): number => U[i]?.from ?? change.toA, startB = (j: number): number => V[j]?.from ?? change.toB;
  const face = ({i, x, j, y}: Link, kind: "paired" | "loose", was: readonly Unit[], now: readonly Unit[]): void => {
    const fromA = startA(i), fromB = startB(j);
    const from = (units: readonly Unit[], at: number): Unit[] => units.map((unit) => ({...unit, from: unit.from - at, end: unit.end - at, to: unit.to - at}));
    out.push({fromA, toA: startA(x), fromB, toB: startB(y), kind, was: from(was, fromA), now: from(now, fromB)});
  };
  /** La ligne vide entre deux morceaux qui se suivent dans les deux textes. */
  const blank = (i: number, j: number): void => {
    const above = U[i - 1], over = V[j - 1];
    if (!above || !over || (above.to > above.end) === (over.to > over.end)) return;
    const below = U[i] ?? unitAt(a, change.toA), under = V[j] ?? unitAt(b, change.toB);
    if ((below && parted(above, below)) || (under && parted(over, under))) out.push({fromA: above.end, toA: above.to, fromB: over.end, toB: over.to, kind: "blank", was: [], now: []});
  };
  const same = (count: number, i: number, j: number): Link[] => Array.from({length: count}, (_, k) => ({i: i + k, x: i + k + 1, j: j + k, y: j + k + 1}));
  const stop: Link = {i: U.length, x: U.length, j: V.length, y: V.length};
  /** Le passage du dessus porte-t-il déjà ses lignes vides ? */
  let covered = true;
  let i = 0, j = 0, gap = {i, j}, gone: Unit[] = [], come: Unit[] = [];
  for (const link of [...same(head, 0, 0), ...links, ...same(tail, end.i, end.j), stop]) {
    gone.push(...U.slice(i, link.i));
    come.push(...V.slice(j, link.j));
    const was = U.slice(link.i, link.x), now = V.slice(link.j, link.y);
    if ((was.length && now.length) || link === stop) {
      if (gone.length || come.length) face({i: gap.i, x: link.i, j: gap.j, y: link.j}, "loose", gone, come);
      else if (!covered && !(open && link === stop)) blank(link.i, link.j);
      if (was.length && (was.length > 1 || now.length > 1 || was[0]!.id !== now[0]!.id)) face(link, "paired", was, now);
      covered = ![...was, ...now].every((unit) => unit.code) && (was.length > 1 || now.length > 1 || was[0]?.ink !== now[0]?.ink);
      gap = {i: link.x, j: link.y}; gone = []; come = [];
    } else if (was.length) gone.push(gather(a.text, was));
    else come.push(gather(b.text, now));
    i = link.x; j = link.y;
  }
  return out;
}

const WORDS = /[\p{L}\p{N}]+/gu;
const wordsOf = (text: string): readonly string[] => text.match(WORDS) ?? [];

/** Un paragraphe coupé en deux : la moitié restée sans pareille rejoint l'autre,
 * avec l'équation glissée entre elles. */
function halves(links: readonly Link[], were: readonly string[], are: readonly string[], code: (j: number) => boolean): void {
  links.forEach((link, rank) => {
    const low = links[rank - 1]?.y ?? 0, high = links[rank + 1]?.j ?? are.length;
    if ((low === link.j && high === link.y) || link.x - link.i > 1 || code(link.j)) return;
    const words = wordsOf(were[link.i]!), lost = diffLists(words, wordsOf(are[link.j]!)).flatMap((c) => words.slice(c.fromA, c.toA));
    if (lost.length < WORDS_TO_SPLIT) return;
    const other = (j: number): boolean => {
      const half = code(j) ? [] : wordsOf(are[j]!);
      return half.length >= WORDS_TO_SPLIT && half.length - diffLists(lost, half).reduce((sum, c) => sum + c.toB - c.fromB, 0) >= SPLIT_SHARE * half.length;
    };
    for (let j = high - 1; j >= link.y; j--) if (other(j)) link.y = j + 1;
    for (let j = low; j < link.j; j++) if (other(j)) link.j = j;
  });
}

/** Une liste ajoutée en entier se décide en entier : sans elle, ses points ne
 * veulent plus rien dire. */
function enclose(links: Link[], source: Source, units: readonly Unit[], low: number, high: number): Link[] {
  const {frames} = source;
  let out = links;
  for (let j = low; j < high; j++) {
    const unit = units[j]!, paired = (rank: number): boolean => out.some((link) => link.j <= rank && rank < link.y);
    if (unit.kind !== "begin" || paired(j)) continue;
    let first = 0, last = frames.length;
    while (first < last) {
      const middle = (first + last) >> 1;
      if (frames[middle]!.from < unit.from) first = middle + 1; else last = middle;
    }
    const frame = frames[first];
    if (!frame || frame.from >= unit.end) continue;
    let k = j + 1;
    while (k < high && units[k]!.to < frame.to) k++;
    if (k >= high || units[k]!.kind !== "end" || paired(k)) continue;
    const inside = out.filter((link) => link.j > j && link.y <= k), before = out.filter((link) => link.y <= j), after = out.filter((link) => link.j > k);
    const start = inside[0]?.i ?? before[before.length - 1]?.x ?? low;
    out = [...before, {i: start, x: inside[inside.length - 1]?.x ?? start, j, y: k + 1}, ...after];
    j = k;
  }
  return out;
}

/** Deux textes, et ce qui s'y fait face. */
interface Known { a: Source; b: Source; faces: readonly Face[] }

/** Entre ces deux changements, trop peu de texte pour être sûr du leur : un
 * `\vfill` ou un `\item` se répète, et le même revient un peu plus loin. */
function close(left: TextChange, right: TextChange, text: string): boolean {
  return right.fromB - left.toB < NEAR && size(text.slice(left.toB, right.fromB)) < WORDS_TO_MOVE;
}

/** Reprend une lecture voisine : on vient d'écrire ou de décider à un endroit.
 * Seul cet endroit est relu ; les autres passages restent tels qu'ils étaient. */
function follow(known: Known | null, textA: string, textB: string): Known {
  const a = known?.a.text === textA ? known.a : new Source(textA, known?.a), b = known?.b.text === textB ? known.b : new Source(textB, known?.b);
  if (known && a === known.a && b === known.b) return known;
  if (textA === textB) return {a, b, faces: []};
  const all = known?.faces ?? [];
  const keptA = !known || a === known.a ? null : commonLines(known.a.text, textA), keptB = !known || b === known.b ? null : commonLines(known.b.text, textB);
  const before = (face: Face): boolean => (!keptA || face.toA < keptA.least) && (!keptB || face.toB < keptB.least);
  const after = (face: Face): boolean => (!keptA || face.fromA > known!.a.text.length - keptA.end) && (!keptB || face.fromB > known!.b.text.length - keptB.end);
  const byA = known ? textA.length - known.a.text.length : 0, byB = known ? textB.length - known.b.text.length : 0;
  let head = 0, tail = all.length;
  while (head < all.length && before(all[head]!)) head++;
  while (tail > head && after(all[tail - 1]!)) tail--;
  for (let step = 1; ;) {
    const last = all[head - 1], next = all[tail] && shifted(all[tail]!, byA, byB);
    const region: TextChange = {fromA: last?.toA ?? 0, toA: next?.fromA ?? textA.length, fromB: last?.toB ?? 0, toB: next?.fromB ?? textB.length};
    const lines = diffLines(textA.slice(region.fromA, region.toA), textB.slice(region.fromB, region.toB)).map((change) => shifted(change, region.fromA, region.fromB));
    const fresh = align(a, b, region, lines, next), first = fresh[0], end = fresh[fresh.length - 1];
    // Un paragraphe neuf à côté d'un autre changement en est peut-être la moitié,
    // ou la nouvelle version : ils se relisent ensemble.
    if (last && first?.kind === "loose" && close(last, first, textB)) { head = Math.max(0, head - step); step *= 2; continue; }
    if (next && end?.kind === "loose" && close(end, next, textB)) { tail = Math.min(all.length, tail + step); step *= 2; continue; }
    return {a, b, faces: [...all.slice(0, head), ...fresh, ...all.slice(tail).map((face) => shifted(face, byA, byB))]};
  }
}

// ── Ce qui a changé dans un paragraphe ────────────────────────────────────────

/** Un passage lu de près, positions comptées depuis le début de ses morceaux. */
interface Detail extends TextChange {
  inside: boolean;
  retouches: readonly Retouch[];
  old: readonly Old[];
  written: readonly Span[];
  lines: readonly Span[];
}

/** Fin de phrase ; un point suivi d'une minuscule n'en est pas une. Un
 * environnement, un point de liste et une ligne de commentaire en ouvrent une. */
const SENTENCE = /[.!?…]["'”’»)\]}]*\s+(?![\s\p{Ll}])|\n(?=[^\S\n]*(?:%|\\(?:begin|end|item)(?![A-Za-z@])|\\\[))|^[^\S\n]*%[^\n]*\n|\n(?:[^\S\n]*\n)+/gmu;

/** Combien de phrases une retouche porte. */
export const sentencesIn = (text: string): number => Math.max(1, bounds(text.trim(), SENTENCE).length - 1);

const size = (text: string): number => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
const sum = (marks: readonly TextChange[], of: (mark: TextChange) => number): number => marks.reduce((total, mark) => total + of(mark), 0);

/** Un ajout ou un retrait, sans les blancs qui le bordent. */
function bare(text: string, from: number, to: number): Span {
  const cut = text.slice(from, to), start = cut.search(/\S/);
  return start < 0 ? {from, to: from} : {from: from + start, to: from + cut.trimEnd().length};
}
function whole(kind: Retouch["kind"], change: TextChange, was: string, is: string): Retouch {
  const gone = bare(was, change.fromA, change.toA), come = bare(is, change.fromB, change.toB);
  return {...change, kind, marks: [{fromA: gone.from, toA: gone.to, fromB: come.from, toB: come.to}]};
}
const kindOf = ({fromA, toA, fromB, toB}: TextChange): Retouch["kind"] => (fromA === toA ? "added" : fromB === toB ? "removed" : "rewritten");

const keptIn = (marks: readonly TextChange[], was: string): number => size(was) - sum(marks, (mark) => size(was.slice(mark.fromA, mark.toA)));
/** La même phrase, à une note ou une incise près. */
const isIntact = (marks: readonly TextChange[], was: string, is: string): boolean =>
  marks.length <= FEW_PIECES && keptIn(marks, was) >= UNTOUCHED * Math.min(size(was), size(is));
/** Trop peu de mots sont restés pour les montrer un à un. */
function rewritten(marks: readonly TextChange[], was: string, is: string): boolean {
  const most = Math.max(size(was), size(is)), kept = keptIn(marks, was);
  if (!most || isIntact(marks, was, is)) return false;
  return kept < REWRITTEN * most || (marks.length >= MANY_PIECES && kept < REWRITTEN_IN_PIECES * most);
}

function readProse(was: string, is: string): Detail {
  const atA = bounds(was, SENTENCE), atB = bounds(is, SENTENCE);
  const cut = (text: string, at: readonly number[]): string[] => at.slice(1).map((to, index) => text.slice(at[index]!, to));
  const partsA = cut(was, atA), partsB = cut(is, atB), inkA = partsA.map(ink), inkB = partsB.map(ink);
  const retouches: Retouch[] = [];
  /** Deux phrases mot à mot, sauf si `unlike` dit qu'elles n'ont plus assez en commun. */
  const compare = (here: TextChange, unlike: (marks: readonly TextChange[], gone: string, come: string) => boolean): Retouch => {
    const a = was.slice(here.fromA, here.toA), b = is.slice(here.fromB, here.toB);
    const marks = diffPhrase(a, b).map((mark) => {
      const gone = bare(a, mark.fromA, mark.toA), come = bare(b, mark.fromB, mark.toB);
      return {fromA: gone.from, toA: gone.to, fromB: come.from, toB: come.to};
    }).filter((mark) => mark.toA > mark.fromA || mark.toB > mark.fromB);
    return unlike(marks, a, b) ? whole("rewritten", here, was, is) : {...here, kind: "words", marks: marks.map((mark) => shifted(mark, here.fromA, here.fromB))};
  };
  let i = 0, j = 0;
  for (const [x, y] of [...pairUp(inkA, inkB, SAME_SENTENCE), [partsA.length, partsB.length] as const]) {
    const between: TextChange = {fromA: atA[i]!, toA: atA[x]!, fromB: atB[j]!, toB: atB[y]!};
    const goes = written(was, between.fromA, between.toA), comes = written(is, between.fromB, between.toB);
    if (goes && comes) retouches.push(compare(between, (...sides) => !isIntact(...sides)));
    else if (goes || comes) retouches.push(whole(kindOf(between), between, was, is));
    if (x < partsA.length && inkA[x] !== inkB[y]) retouches.push(compare({fromA: atA[x]!, toA: atA[x + 1]!, fromB: atB[y]!, toB: atB[y + 1]!}, rewritten));
    i = x + 1; j = y + 1;
  }
  const spans = retouches.flatMap((retouch) => retouch.marks).filter((mark) => mark.toB > mark.fromB).map((mark) => ({from: mark.fromB, to: mark.toB}));
  const every = bare(is, 0, is.length);
  return {
    fromA: 0, toA: was.length, fromB: 0, toB: is.length, inside: false, retouches, old: oldProse(was, retouches),
    // Un paragraphe neuf d'un bout à l'autre : son filet le dit, sans le teinter.
    written: spans.length === 1 && spans[0]!.from === every.from && spans[0]!.to === every.to ? [] : spans,
    lines: [every],
  };
}

/** L'ancien texte : seulement les phrases qui ont perdu des mots. */
function oldProse(was: string, retouches: readonly Retouch[]): Old[] {
  const pieces: OldPiece[] = [];
  const skip = (from: number, to: number): void => { if (written(was, from, to)) pieces.push({from, to, kind: "skip"}); };
  let at = 0;
  for (const {fromA, toA, marks} of retouches) {
    const gone = marks.filter((mark) => mark.toA > mark.fromA);
    if (!gone.length) continue;
    skip(at, fromA);
    let from = fromA;
    for (const mark of gone) {
      if (mark.fromA > from) pieces.push({from, to: mark.fromA, kind: "same"});
      pieces.push({from: mark.fromA, to: mark.toA, kind: "gone"});
      from = mark.toA;
    }
    if (toA > from) pieces.push({from, to: toA, kind: "same"});
    at = toA;
  }
  if (!pieces.length) return [];
  skip(at, was.length);
  const all = pieces.every((piece) => piece.kind === "gone" || !written(was, piece.from, piece.to));
  return [{at: 0, code: false, pieces: all ? [{from: 0, to: was.trimEnd().length, kind: "same"}] : pieces}];
}

/** Une figure, une équation, des réglages : ligne à ligne. Deux retouches
 * éloignées dans un long tableau se décident séparément. */
function readCode(was: string, is: string, literal: boolean): Detail[] {
  const linesA = splitLines(was), linesB = splitLines(is), read = (line: string): string => (literal ? line : ink(line));
  const starts = (lines: readonly string[]): number[] => lines.reduce<number[]>((at, line) => (at.push(at[at.length - 1]! + line.length), at), [0]);
  const atA = starts(linesA), atB = starts(linesB);
  const changes = diffLists(linesA.map(read), linesB.map(read)).filter((c) => linesA.slice(c.fromA, c.toA).some(read) || linesB.slice(c.fromB, c.toB).some(read));
  // `table` devenu `table*` change en haut et en bas : d'un seul tenant.
  const edge = (c: TextChange): boolean => /\\(?:begin|end)\s*\{/.test(linesA.slice(c.fromA, c.toA).join("") + linesB.slice(c.fromB, c.toB).join(""));
  const opens = changes.findIndex(edge), closes = changes.length - 1 - [...changes].reverse().findIndex(edge);
  const groups: TextChange[][] = [];
  changes.forEach((change, index) => {
    const group = groups[groups.length - 1];
    if (group && ((index > opens && index <= closes && opens >= 0) || change.fromB - group[group.length - 1]!.toB < FAR_LINES)) group.push(change);
    else groups.push([change]);
  });
  return groups.map((group) => {
    const retouches: Retouch[] = [], old: Old[] = [], spans: Span[] = [], lines: Span[] = [];
    for (const change of group) {
      const here: TextChange = {fromA: atA[change.fromA]!, toA: atA[change.toA]!, fromB: atB[change.fromB]!, toB: atB[change.toB]!};
      const gone = was.slice(here.fromA, here.toA), come = is.slice(here.fromB, here.toB);
      const marks = gone && come ? diffPhrase(gone, come).filter((mark) => written(gone, mark.fromA, mark.toA) || written(come, mark.fromB, mark.toB)) : [];
      const words = marks.length > 0 && !rewritten(marks, gone, come);
      retouches.push(words ? {...here, kind: "words", marks: marks.map((mark) => shifted(mark, here.fromA, here.fromB))} : whole(kindOf(here), here, was, is));
      if (words) spans.push(...marks.filter((mark) => mark.toB > mark.fromB).map((mark) => ({from: here.fromB + mark.fromB, to: here.fromB + mark.toB})));
      if (written(gone, 0, gone.length)) {
        const pieces: OldPiece[] = [];
        let from = here.fromA;
        for (const mark of words ? marks : []) {
          if (mark.toA === mark.fromA) continue;
          if (here.fromA + mark.fromA > from) pieces.push({from, to: here.fromA + mark.fromA, kind: "same"});
          pieces.push({from: here.fromA + mark.fromA, to: from = here.fromA + mark.toA, kind: "gone"});
        }
        if (from < here.toA) pieces.push({from, to: here.toA, kind: "same"});
        old.push({at: here.fromB, code: true, pieces});
      }
      if (come) lines.push(bare(is, here.fromB, here.toB));
    }
    const first = group[0]!, last = group[group.length - 1]!;
    return {fromA: atA[first.fromA]!, toA: atA[last.toA]!, fromB: atB[first.fromB]!, toB: atB[last.toB]!, inside: true, retouches, old, written: spans, lines};
  });
}

// ── Les passages d'une révision ───────────────────────────────────────────────

/** Un paragraphe sans pareil, et la place qu'il aurait dans l'autre texte. */
interface Loose { unit: Unit; from: number; to: number; place: number; face: Face }
interface Move { gone: Loose[]; come: Loose[] }

const family = (unit: Unit): string => (unit.kind === "title" ? "title" : unit.code ? "code" : "prose");
const isEdge = (unit: Unit): boolean => unit.kind === "begin" || unit.kind === "end";
const canMove = ({unit}: Loose): boolean => unit.words >= WORDS_TO_MOVE && unit.kind !== "lines" && !isEdge(unit);
const textOf = (text: string, {unit, from}: Loose): string => text.slice(from, from + unit.end - unit.from);

/** Les paragraphes retrouvés ailleurs, tels quels ou retouchés. Ceux qui sont
 * partis ensemble dans le même ordre ne font qu'un déplacement. */
function findMoves(gone: readonly Loose[], come: readonly Loose[], a: string, b: string): Move[] {
  const mates = new Map<Loose, Loose>(), taken = new Set<Loose>();
  const couple = (left: Loose, right: Loose): void => { mates.set(right, left); taken.add(left); };
  const waiting = new Map<string, Loose[]>();
  for (const loose of gone) if (canMove(loose)) waiting.set(loose.unit.ink, [...(waiting.get(loose.unit.ink) ?? []), loose]);
  for (const loose of come) {
    const mate = waiting.get(loose.unit.ink)?.shift();
    if (mate) couple(mate, loose);
  }
  const left = gone.filter((loose) => canMove(loose) && !taken.has(loose)), right = come.filter((loose) => canMove(loose) && !mates.has(loose));
  if (left.length && right.length) {
    const bag = (text: string, loose: Loose): Map<string, number> => {
      const out = new Map<string, number>();
      for (const word of wordsOf(textOf(text, loose))) out.set(word, (out.get(word) ?? 0) + 1);
      return out;
    };
    const bagsA = left.map((loose) => bag(a, loose)), bagsB = right.map((loose) => bag(b, loose));
    const close = likely(bagsA, bagsB).flatMap((candidates, i) => candidates.map((j) => {
      let shared = 0;
      for (const [word, count] of bagsA[i]!) shared += Math.min(count, bagsB[j]!.get(word) ?? 0);
      return {i, j, share: left[i]!.unit.code === right[j]!.unit.code ? 2 * shared / (left[i]!.unit.words + right[j]!.unit.words) : 0};
    })).filter(({share}) => share >= SAME_ELSEWHERE).sort((x, y) => y.share - x.share);
    for (const {i, j} of close) if (!taken.has(left[i]!) && !mates.has(right[j]!)) couple(left[i]!, right[j]!);
  }
  if (!mates.size) return [];
  // Le titre d'une section déplacée part avec elle.
  const at = (list: readonly Loose[], from: Loose, by: number): Loose | undefined => {
    const next = list[list.indexOf(from) + by];
    return next?.face === from.face ? next : undefined;
  };
  for (const [first, mate] of [...mates]) {
    for (const by of [-1, 1]) {
      for (let x = at(come, first, by), y = at(gone, mate, by); x && y && !mates.has(x) && !taken.has(y) && x.unit.ink === y.unit.ink; x = at(come, x, by), y = at(gone, y, by)) couple(y, x);
    }
  }
  const out: Move[] = [];
  for (const loose of come) {
    const mate = mates.get(loose), last = out[out.length - 1];
    if (!mate) continue;
    const before = last?.come[last.come.length - 1], origin = last?.gone[last.gone.length - 1];
    const together = before && origin && at(come, before, 1) === loose && at(gone, origin, 1) === mate;
    if (together) { last!.come.push(loose); last!.gone.push(mate); } else out.push({gone: [mate], come: [loose]});
  }
  return out;
}

/** Ce qu'on a déjà lu : la frappe ne relit que le paragraphe où l'on écrit. */
class Memory {
  #details = new Map<string, readonly Detail[]>();
  #used = new Map<string, readonly Detail[]>();

  read(was: readonly Unit[], now: readonly Unit[], a: string, b: string): readonly Detail[] {
    // Les mêmes paragraphes avec d'autres lignes vides entre eux : d'autres places.
    const name = (units: readonly Unit[]): string => units.map(({id, from}) => `${id}@${from - units[0]!.from}`).join();
    const key = `${name(was)}|${name(now)}`;
    let known = this.#used.get(key) ?? this.#details.get(key);
    if (!known) {
      const units = [...was, ...now];
      if (units.every((unit) => unit.code)) known = readCode(a, b, units.some((unit) => unit.literal));
      else { const prose = readProse(a, b); known = prose.retouches.length || units.length > 2 ? [prose] : []; }
    }
    this.#used.set(key, known);
    return known;
  }
  /** Oublie ce que la dernière lecture n'a pas repris. */
  settle(): void { this.#details = this.#used; this.#used = new Map(); }
}

function tell({a: {text: a, frames: framesA}, b: {text: b, frames: framesB}, faces}: Known, memory: Memory): Passage[] {
  const out: Passage[] = [], gone: Loose[] = [], come: Loose[] = [];
  /** Lignes `\begin` et `\end` ajoutées, retirées ou changées, chacune seule. */
  const edges: Array<{passage: Passage; from: number; to: number; side: "a" | "b"}> = [];
  const add = (passage: Passage, was?: Unit, now?: Unit): void => {
    out.push(passage);
    if (!isEdge((was ?? now)!) || !isEdge((now ?? was)!)) return;
    edges.push(now ? {passage, from: passage.fromB, to: passage.toB, side: "b"} : {passage, from: passage.fromA, to: passage.toA, side: "a"});
  };
  const facing = (was: readonly Unit[], now: readonly Unit[], fromA: number, fromB: number): void => {
    const prose = [...was, ...now].every((unit) => unit.kind === "text" || unit.kind === "item");
    const startA = fromA + was[0]!.from, startB = fromB + now[0]!.from, endA = fromA + was[was.length - 1]!.end, endB = fromB + now[now.length - 1]!.end;
    for (const detail of memory.read(was, now, a.slice(startA, endA), b.slice(startB, endB))) {
      const here = place(detail, startA, startB);
      const kind = !prose || was.length === now.length ? "changed" : was.length === 1 ? "split" : now.length === 1 ? "joined" : "changed";
      const range: TextChange = detail.inside ? here : {...here, toA: fromA + was[was.length - 1]!.to, toB: fromB + now[now.length - 1]!.to};
      add({...here, ...range, kind, parts: [{fromA: range.fromA, toA: range.toA, fromB: range.fromB, toB: range.toB, kind: detail.inside ? "lines" : "whole"}], origin: null, count: 1}, was[0], now[0]);
    }
  };
  const loose = (units: readonly Unit[], face: Face, from: number): Loose[] =>
    units.map((unit) => ({unit, from: from + unit.from, to: from + unit.to, place: 0, face}));
  const gaps = faces.filter((face) => face.kind === "loose").map((face) => ({face, was: loose(face.was, face, face.fromA), now: loose(face.now, face, face.fromB)}));
  for (const gap of gaps) { gone.push(...gap.was); come.push(...gap.now); }
  const moves = findMoves(gone, come, a, b), away = new Set(moves.flatMap((move) => [...move.gone, ...move.come]));

  for (const face of faces) {
    if (face.kind === "paired") facing(face.was, face.now, face.fromA, face.fromB);
    else if (face.kind === "blank") out.push(parting(face));
  }
  for (const {face, was, now} of gaps) {
    // Un paragraphe parti et un neuf à la même place : il a été récrit.
    const links: Array<readonly [number, number]> = [];
    let i = 0, j = 0;
    was.forEach((one, x) => {
      const y = away.has(one) ? -1 : now.findIndex((other, k) => k >= j && !away.has(other) && family(one.unit) === family(other.unit));
      if (y >= 0) { links.push([x, y]); j = y + 1; }
    });
    j = 0;
    for (const [x, y] of [...links, [was.length, now.length] as const]) {
      const placeB = now[j]?.from ?? face.toB, placeA = was[x]?.from ?? face.toA;
      for (; i < x; i++) { was[i]!.place = placeB; if (!away.has(was[i]!)) add(removed(was[i]!), was[i]!.unit); }
      for (; j < y; j++) { now[j]!.place = placeA; if (!away.has(now[j]!)) add(added(now[j]!), undefined, now[j]!.unit); }
      if (x < was.length && was[x]!.unit.code) add(replaced(was[x]!, now[y]!), was[x]!.unit, now[y]!.unit);
      else if (x < was.length) facing([was[x]!.unit], [now[y]!.unit], face.fromA, face.fromB);
      i = x + 1; j = y + 1;
    }
  }
  for (const move of moves) out.push(moved(move, memory, a, b));
  return tie(out, edges, framesA, framesB).sort((x, y) => x.fromB - y.fromB || x.fromA - y.fromA);
}

function place(detail: Detail, byA: number, byB: number): Omit<Passage, "kind" | "parts" | "origin" | "count"> {
  const spans = (list: readonly Span[], by: number): Span[] => list.map(({from, to}) => ({from: from + by, to: to + by}));
  const {fromA, toA, fromB, toB} = shifted(detail, byA, byB);
  return {
    fromA, toA, fromB, toB, written: spans(detail.written, byB), lines: spans(detail.lines, byB),
    retouches: detail.retouches.map((retouch) => ({...shifted(retouch, byA, byB), marks: retouch.marks.map((mark) => shifted(mark, byA, byB))})),
    old: detail.old.map((old) => ({at: old.at + byB, code: old.code, pieces: old.pieces.map((piece) => ({...piece, from: piece.from + byA, to: piece.to + byA}))})),
  };
}

/** Ces paragraphes sont-ils tout ce qui est parti, ou arrivé, à cet endroit ? */
const partKind = ({face}: Loose, count: number): Part["kind"] => (face.was.length + face.now.length === count ? "alone" : "whole");

/** Une ligne vide coupe un paragraphe, ou deux paragraphes n'en font plus qu'un. */
function parting({fromA, toA, fromB, toB}: Face): Passage {
  const change: TextChange = {fromA, toA, fromB, toB};
  return {...change, kind: toA > fromA ? "joined" : "split", parts: [{...change, kind: "lines"}], retouches: [], old: [], written: [], lines: [], origin: null, count: 1};
}
function removed(loose: Loose): Passage {
  const {unit, from, to, place: at} = loose;
  const end = from + unit.end - unit.from, change: TextChange = {fromA: from, toA: to, fromB: at, toB: at};
  return {
    ...change, kind: "removed", parts: [{...change, kind: partKind(loose, 1)}], written: [], lines: [], origin: null, count: 1,
    retouches: [{...change, kind: "removed", marks: [{...change, toA: end}]}],
    old: [{at, code: unit.code || unit.kind === "group", pieces: [{from, to: end, kind: "same"}]}],
  };
}
function added(loose: Loose): Passage {
  const {unit, from, to, place: at} = loose;
  const end = from + unit.end - unit.from, change: TextChange = {fromA: at, toA: at, fromB: from, toB: to};
  return {
    ...change, kind: "added", parts: [{...change, kind: partKind(loose, 1)}], written: [], lines: [{from, to: end}], old: [], origin: null, count: 1,
    retouches: [{...change, kind: "added", marks: [{...change, toB: end}]}],
  };
}
/** Une figure ou une équation mise à la place d'une autre. */
function replaced(was: Loose, now: Loose): Passage {
  const gone = removed(was), come = added(now), change: TextChange = {fromA: gone.fromA, toA: gone.toA, fromB: come.fromB, toB: come.toB};
  const mark = {...gone.retouches[0]!.marks[0]!, fromB: come.lines[0]!.from, toB: come.lines[0]!.to};
  return {...come, ...change, kind: "changed", parts: [{...change, kind: "whole"}], retouches: [{...change, kind: "rewritten", marks: [mark]}], old: gone.old.map((old) => ({...old, at: change.fromB}))};
}
function moved({gone, come}: Move, memory: Memory, a: string, b: string): Passage {
  const leaves: TextChange = {fromA: gone[0]!.from, toA: gone[gone.length - 1]!.to, fromB: gone[0]!.place, toB: gone[0]!.place};
  const comes: TextChange = {fromA: come[0]!.place, toA: come[0]!.place, fromB: come[0]!.from, toB: come[come.length - 1]!.to};
  const details = come.flatMap((one, k) => {
    const other = gone[k]!;
    return memory.read([other.unit], [one.unit], textOf(a, other), textOf(b, one)).map((detail) => place(detail, other.from, one.from));
  });
  return {
    fromA: leaves.fromA, toA: leaves.toA, fromB: comes.fromB, toB: comes.toB, kind: "moved", origin: leaves.fromB, count: come.length,
    parts: [{...leaves, kind: partKind(gone[0]!, gone.length)}, {...comes, kind: partKind(come[0]!, come.length)}],
    retouches: details.flatMap((detail) => detail.retouches), old: details.flatMap((detail) => detail.old), written: details.flatMap((detail) => detail.written),
    lines: come.map(({unit, from}) => ({from, to: from + unit.end - unit.from})),
  };
}

/** `\begin` et `\end` d'un même environnement se décident ensemble. */
function tie(passages: Passage[], edges: ReadonlyArray<{passage: Passage; from: number; to: number; side: "a" | "b"}>, framesA: Source["frames"], framesB: Source["frames"]): Passage[] {
  if (edges.length < 2) return passages;
  const drop = new Set<Passage>(), swap = new Map<Passage, Passage>();
  for (const frame of new Set(edges.flatMap(({from, to, side}) => (side === "a" ? framesA : framesB).filter((one) => one.from >= from && one.from < to)))) {
    const side = framesB.includes(frame) ? "b" : "a";
    const opens = edges.find((one) => one.side === side && frame.from >= one.from && frame.from < one.to), closes = edges.find((one) => one.side === side && frame.to > one.from && frame.to <= one.to);
    if (!opens || !closes || opens === closes) continue;
    const first = opens.passage, last = closes.passage;
    drop.add(last);
    swap.set(first, {
      ...first, kind: first.kind === last.kind ? first.kind : "changed", parts: [...first.parts, ...last.parts], retouches: [...first.retouches, ...last.retouches],
      old: [...first.old, ...last.old], written: [...first.written, ...last.written], lines: [...first.lines, ...last.lines],
    });
  }
  return passages.filter((passage) => !drop.has(passage)).map((passage) => swap.get(passage) ?? passage);
}

/** Les passages qui séparent deux textes. Se souvient de sa dernière lecture. */
export class Passages {
  #known: Known | null = null;
  #memory = new Memory();
  #last: {a: string; b: string; list: readonly Passage[]} | null = null;

  /** Ce sont les deux textes de sa dernière lecture. */
  knows(a: string, b: string): boolean {
    return this.#last?.a === a && this.#last.b === b;
  }

  between(a: string, b: string): readonly Passage[] {
    if (this.knows(a, b)) return this.#last!.list;
    this.#known = follow(this.#known, a + closing(a), b + closing(b));
    const list = tell(this.#known, this.#memory).map((passage) => within(passage, a.length, b.length));
    this.#memory.settle();
    this.#last = {a, b, list};
    return list;
  }

  /** Les passages une fois l'un d'eux tranché : il doit en rester `left`. S'il en
   * reste plus, la lecture suivie de proche en proche s'est égarée (deux fois le
   * même paragraphe, une ligne neuve contre une figure refaite) : on relit tout,
   * sinon le même passage reviendrait à chaque décision. */
  decided(a: string, b: string, left: number): readonly Passage[] {
    const list = this.between(a, b);
    if (list.length <= left) return list;
    this.#known = null; this.#last = null;
    return this.between(a, b);
  }
}

/** Ramène un passage dans les textes tels qu'ils sont, sans la ligne vide que
 * leur fin n'a pas. */
function within(passage: Passage, endA: number, endB: number): Passage {
  if (passage.parts.every((part) => part.toA <= endA && part.toB <= endB)) return passage;
  const clip = <T extends TextChange>(change: T): T =>
    ({...change, fromA: Math.min(change.fromA, endA), toA: Math.min(change.toA, endA), fromB: Math.min(change.fromB, endB), toB: Math.min(change.toB, endB)});
  const spans = <T extends Span>(list: readonly T[], end: number): T[] =>
    list.map((span) => ({...span, from: Math.min(span.from, end), to: Math.min(span.to, end)})).filter(({from, to}) => from < to);
  return {
    ...clip(passage), parts: passage.parts.map(clip), origin: passage.origin === null ? null : Math.min(passage.origin, endB),
    written: spans(passage.written, endB), lines: spans(passage.lines, endB),
    old: passage.old.map((old) => ({...old, at: Math.min(old.at, endB), pieces: spans(old.pieces, endA)})),
    retouches: passage.retouches.map((retouch) => ({...clip(retouch), marks: retouch.marks.map(clip)})),
  };
}

/** La dernière ligne écrite avant `at` finit en `top`, la première après commence
 * en `bottom` : entre les deux, des lignes vides. */
function around(text: string, at: number): {top: number; bottom: number} {
  let top = at, bottom = at;
  while (top > 0 && !written(text, lineBefore(text, top), top)) top = lineBefore(text, top);
  while (bottom < text.length && !written(text, bottom, lineAfter(text, bottom))) bottom = lineAfter(text, bottom);
  return {top, bottom};
}

/** Les deux lignes écrites de part et d'autre d'une couture. */
const beside = (text: string, {top, bottom}: {top: number; bottom: number}): string =>
  text.slice(lineBefore(text, top), top) + text.slice(bottom, lineAfter(text, bottom));

/** Réunit deux bouts de texte sans coller deux paragraphes. `there` : la place
 * de cette couture dans l'autre texte. Si les mêmes lignes s'y suivent, ou les
 * mêmes paragraphes (`copy`), ses lignes vides reviennent telles quelles.
 * `apart` : il y en avait une ici. */
function seam(above: string, below: string, other: string, there: number | null, copy: boolean, apart = false): string {
  if (!above || !below) return above + below;
  const text = `${above}${above.endsWith("\n") ? "" : "\n"}${below}`, here = around(text, text.length - below.length), {top, bottom} = here;
  if (!top || bottom === text.length) return text;
  let needed = apart || fused(text, top);
  if (there !== null) {
    const was = around(other, there), edge = !was.top || was.bottom === other.length;
    if (!edge && (copy || beside(text, here) === beside(other, was))) return text.slice(0, top) + other.slice(was.top, was.bottom) + text.slice(bottom);
    needed ||= edge || was.bottom > was.top;
  }
  return bottom > top || !needed ? text : `${text.slice(0, top)}\n${text.slice(top)}`;
}

/** Un morceau de l'autre texte, `[start, end)`, mis à la place de `[from, to)`. */
interface Cut { from: number; to: number; start: number; end: number; first: Part["kind"]; last: Part["kind"] }

/** Deux passages qui se touchent dans les deux textes se posent d'un bloc : entre
 * eux, l'autre texte est déjà comme il faut. */
function together(cuts: readonly Cut[]): Cut[] {
  const out: Cut[] = [];
  for (const cut of cuts) {
    const above = out[out.length - 1];
    if (above && above.to === cut.from && above.end === cut.start) out[out.length - 1] = {...above, to: cut.to, end: cut.end, last: cut.last};
    else out.push(cut);
  }
  return out;
}

/** Le texte une fois la décision prise. Accepté (`keep`), le nouveau texte entre
 * dans l'ancien ; refusé, l'ancien revient dans le nouveau. */
export function compose(parts: readonly Part[], keep: boolean, a: string, b: string): string {
  const [into, other] = keep ? [a, b] : [b, a];
  const cuts = together(parts.map(({fromA, toA, fromB, toB, kind}) => (keep
    ? {from: fromA, to: toA, start: fromB, end: toB, first: kind, last: kind} : {from: fromB, to: toB, start: fromA, end: toA, first: kind, last: kind}))
    .sort((x, y) => x.from - y.from || x.to - y.to || x.start - y.start));
  return cuts.reduce((text, {from, to, start, end, first, last}, index) => {
    const piece = other.slice(start, end), rest = into.slice(to, cuts[index + 1]?.from), alone = first === "alone";
    if (first === "lines" && last === "lines") return text + piece + rest;
    if (piece) {
      // Un paragraphe resté à sa place garde ce qui le précède.
      const above = first === "lines" ? text + piece : seam(text, piece, other, from === to ? start : null, alone);
      return last === "lines" ? above + rest : seam(above, rest, other, end, false);
    }
    // La fin du document redevient celle de l'autre texte.
    if (to === into.length) return text.trimEnd() && text.trimEnd() + /\s*$/.exec(other)![0];
    return seam(text, rest, other, start, alone && last === "alone", around(into, from).top < from || around(into, to).top < to);
  }, into.slice(0, cuts[0]?.from));
}

/** Les places qu'un passage touche dans les deux textes. */
export const rangesOf = ({parts}: Passage): TextChange[] => parts.map(({fromA, toA, fromB, toB}) => ({fromA, toA, fromB, toB}));
