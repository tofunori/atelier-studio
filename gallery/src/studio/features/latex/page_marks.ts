/** Les changements d'une révision, là où la page du PDF les imprime.
 *
 *  Des mots neufs sont teintés, avec un filet dans la marge ; un paragraphe ajouté
 *  ou déplacé n'a que son filet, comme dans l'éditeur ; un paragraphe retiré laisse
 *  un trait entre les deux lignes où il se lisait. Rien n'est supposé : un mot n'est
 *  marqué que si la page le montre. Un PDF d'avant la dernière compilation garde
 *  donc sa page nue là où le texte a changé depuis. Pur : ni page, ni éditeur. */
import {columnsOf, type Box, type Row} from "./pdf_selection";
import {flowPart, isAlone, letterFrom, pageLetters, printedOn, RECOGNISED, sourceFlows, withoutNotes, wordAround, type Flow, type Letters, type PageLetters, type Place, type Sought} from "./printed_letters";
import {placed, sizeOf, turned, type PageItem, type PageText} from "./sync_words";

interface Span {readonly from: number; readonly to: number}
interface TextChange {readonly fromA: number; readonly toA: number; readonly fromB: number; readonly toB: number}

/** Un passage de la revue : ce que la page doit en savoir (`cm6/passages.ts`). */
export interface ReviewedPassage extends TextChange {
  readonly kind: "changed" | "added" | "removed" | "moved" | "split" | "joined";
  readonly written: readonly Span[];
  readonly lines: readonly Span[];
  readonly retouches: ReadonlyArray<{readonly marks: readonly TextChange[]}>;
}

/** La révision qu'on relit. */
export interface Revision {
  readonly text: string;
  readonly base: string;
  readonly passages: readonly ReviewedPassage[];
}

export type Tone = "changed" | "removed" | "moved";
/** `line` : un filet le long de ces lignes ; `seam` : un trait entre deux lignes. */
export interface Rule {tone: Tone; shape: "line" | "seam"; x: number; top: number; bottom: number}
/** Ce qu'une page montre d'un passage, en points depuis son coin. `area` : les
 *  lignes d'un paragraphe entier, ajouté ou déplacé. */
export interface PageMark {rank: number; words: Box[]; rules: Rule[]; area: Box[]}

/** La largeur d'un caractère dans cette police, en cadratins, si elle est connue. */
export type Widths = (font: string, character: string) => number | undefined;

// ── La page ──────────────────────────────────────────────────────────────────

/** À défaut de la vraie : celle d'un romain ordinaire. */
const LETTERS: Record<string, number> = {
  a: .5, b: .556, c: .444, d: .556, e: .444, f: .306, g: .5, h: .556, i: .278, j: .306, k: .528, l: .278, m: .833, n: .556, o: .5, p: .556, q: .528, r: .392,
  s: .394, t: .389, u: .556, v: .528, w: .722, x: .528, y: .528, z: .444, ",": .278, ".": .278, ";": .278, ":": .278, "’": .278, "(": .389, ")": .389, "-": .333, "–": .5,
};
const usual = (character: string): number => LETTERS[character] ?? (/\p{Lu}/u.test(character) ? .72 : .5);

interface PagePiece {item: PageItem & {str: string; transform: number[]}; from: number; box: Box}

export interface PrintedPage {
  page: number;
  letters: PageLetters;
  text: string;
  /** Où est ce texte, ligne par ligne. */
  boxes(from: number, to: number): Box[];
  /** La ligne imprimée de ce caractère. */
  rowAt(place: number): PageRow | null;
  /** Les lignes de celle-ci à celle-là, si elles se suivent dans une colonne. */
  rowsBetween(first: PageRow, last: PageRow): readonly PageRow[] | null;
  /** Le bord droit de la colonne de cette ligne. */
  right(row: PageRow): number;
  /** Le texte s'arrête-t-il à cette ligne, ou presque : le bout de la colonne, une
   *  figure, les notes ? */
  stopsAt(row: PageRow, side: 1 | -1): boolean;
}

/** `edge` : le bord gauche de la colonne ; `clear` : la place libre à sa gauche ;
 *  `pitch` : d'une ligne à la suivante, dans cette colonne. */
interface PageRow extends Box {column: number; index: number; edge: number; clear: number; pitch: number}

/** Haut et bas d'une lettre autour de sa ligne de base, en cadratins. */
const ASCENT = .76, DESCENT = .22;

/** Les numéros de ligne d'un manuscrit : une colonne de nombres qui se suivent,
 *  dans une marge où presque rien d'autre ne s'imprime. */
function lineNumbers(page: PageText): Set<PageItem> {
  const spans = page.items.flatMap(item => {
    if (!item.str?.trim() || !item.transform) return [];
    const [left, y] = placed(page, item.transform);
    return [{item, left, right: left + (item.width || 0), y}];
  });
  const numbers = spans.filter(({item}) => /^\d{1,5}$/.test(item.str!.trim())), found = new Set<PageItem>();
  for (const side of ["right", "left"] as const) for (const {[side]: edge} of numbers) {
    const strip = numbers.filter(one => Math.abs(one[side] - edge) < 1 && !found.has(one.item)).sort((a, b) => a.y - b.y);
    if (strip.length < 5) continue;
    const values = strip.map(({item}) => Number(item.str)), left = Math.min(...strip.map(one => one.left)), right = Math.max(...strip.map(one => one.right));
    const others = spans.filter(one => one.left < right && one.right > left && !strip.includes(one)).length;
    if (others <= strip.length / 5 && values.every((value, index) => !index || value > values[index - 1]!)) for (const {item} of strip) found.add(item);
  }
  return found;
}

export function readPrintedPage(page: PageText, widths: Widths = () => undefined): PrintedPage {
  const pieces: PagePiece[] = [], beside: PagePiece[] = [], numbers = lineNumbers(page);
  let text = "";
  for (const item of page.items) {
    if (!item.str) continue;
    if (numbers.has(item)) { beside.push({item: item as PagePiece["item"], from: -1, box: {left: 0, top: 0, right: 0, bottom: 0}}); continue; }
    if (item.str.trim() && item.transform) pieces.push({item: item as PagePiece["item"], from: text.length, box: {left: 0, top: 0, right: 0, bottom: 0}});
    text += `${item.str}\n`;
  }
  /** Où commence chaque caractère le long de sa ligne. Un texte justifié étire ses
   *  espaces, pas ses lettres : elles gardent leur largeur, le reste est partagé. */
  const known = new Map<PagePiece, Float64Array>();
  const steps = (piece: PagePiece): Float64Array => {
    let at = known.get(piece);
    if (at) return at;
    const {str, width = 0, fontName = ""} = piece.item, size = Math.hypot(piece.item.transform[0] || 0, piece.item.transform[1] || 0) || sizeOf(piece.item);
    const own = Array.from(str, character => /\s/.test(character) ? 0 : (widths(fontName, character) ?? usual(character)) * size);
    const spaces = Array.from(str).filter(character => /\s/.test(character)).length, sum = own.reduce((total, one) => total + one, 0);
    const space = spaces ? (width - sum) / spaces : 0, fits = spaces > 0 && space > .08 * size && space < 2 * size;
    const scale = fits || !sum ? 1 : width / (sum + spaces * .3 * size), blank = fits ? space : .3 * size * scale;
    at = new Float64Array(str.length + 1);
    let index = 0, reached = 0, rank = 0;
    for (const character of str) {
      for (let unit = 0; unit < character.length; unit += 1) at[index++] = reached;
      reached += /\s/.test(character) ? blank : own[rank]! * scale;
      rank += 1;
    }
    at[index] = reached;
    known.set(piece, at);
    return at;
  };
  const boxOf = (piece: PagePiece, from: number, to: number): Box => {
    const {transform} = piece.item, size = sizeOf(piece.item), [x, y] = placed(page, transform);
    const [alongX, alongY] = turned(page, transform[0] || 0, transform[1] || 0), length = Math.hypot(alongX, alongY) || 1;
    const [ux, uy] = [alongX / length, alongY / length];
    // En travers de la ligne, vers le bas de la page affichée.
    const corners = [from, to].flatMap(along => [-ASCENT, DESCENT].map(across => [x + ux * along - uy * across * size, y + uy * along + ux * across * size] as const));
    return {
      left: Math.min(...corners.map(([left]) => left)), right: Math.max(...corners.map(([left]) => left)),
      top: Math.min(...corners.map(([, top]) => top)), bottom: Math.max(...corners.map(([, top]) => top)),
    };
  };
  for (const piece of [...pieces, ...beside]) piece.box = boxOf(piece, 0, piece.item.width || 0);

  let rows: Array<PageRow | null> | null = null, columns: PageRow[][] = [];
  const readRows = (): Array<PageRow | null> => {
    if (rows) return rows;
    rows = pieces.map(() => null);
    const printed = [...pieces, ...beside];
    columns = columnsOf(pieces.map(({box}) => box)).map((column, index) => {
      const steps = column.slice(1).map((row, rank) => row.top - column[rank]!.top).sort((a, b) => a - b), pitch = steps[steps.length >> 1] ?? 0;
      return column.map((row, rank) => {
        const edge = edgeOf(column, rank), {left, top, right, bottom} = row;
        const known: PageRow = {left, top, right, bottom, column: index, index: rank, edge, clear: clearance(printed, row, edge), pitch};
        for (const piece of row.pieces) rows![piece] = known;
        return known;
      });
    });
    return rows;
  };
  const pieceAt = (place: number): number => {
    let low = 0, high = pieces.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pieces[middle]!.from <= place) low = middle + 1; else high = middle;
    }
    return low - 1;
  };
  return {
    page: page.page, text, letters: pageLetters(text),
    boxes(from, to) {
      const list: Box[] = [];
      let last: Row | PageRow | null = null;
      for (let index = Math.max(0, pieceAt(from)); index < pieces.length && pieces[index]!.from < to; index += 1) {
        const piece = pieces[index]!, {str} = piece.item, start = Math.max(0, from - piece.from), end = Math.min(str.length, to - piece.from);
        if (start >= end || !str.slice(start, end).trim()) continue;
        const at = steps(piece), box = boxOf(piece, at[start]!, at[end]!), row = readRows()[index]!, before = list[list.length - 1];
        // D'un seul trait sur une même ligne, indices et exposants compris.
        if (before && row === last) {
          const main = box.bottom - box.top > before.bottom - before.top ? box : before;
          list[list.length - 1] = {left: Math.min(before.left, box.left), right: Math.max(before.right, box.right), top: main.top, bottom: main.bottom};
        } else list.push(box);
        last = row;
      }
      return list;
    },
    rowAt(place) { return readRows()[pieceAt(place)] ?? null; },
    right({column}) { return Math.max(...columns[column]!.map(row => row.right)); },
    stopsAt({column, index}, side) {
      // Une dernière ligne peut n'avoir qu'une citation, une formule.
      for (let more = 0; more <= 2; more += 1) {
        const [above, below] = [columns[column]![index + (side > 0 ? more : -more - 1)], columns[column]![index + (side > 0 ? more + 1 : -more)]];
        if (!above || !below || below.top - above.top - above.pitch > APART || Math.abs(heightOf(above) - heightOf(below)) > .08 * heightOf(above)) return true;
      }
      return false;
    },
    rowsBetween(first, last) { return first.column === last.column && first.index <= last.index ? columns[first.column]!.slice(first.index, last.index + 1) : null; },
  };
}

const heightOf = ({top, bottom}: Box): number => bottom - top;
/** Le blanc qui sépare le texte d'une figure ou du pied, en points : plus qu'entre
 *  deux paragraphes. */
const APART = 14;
/** Ces deux lignes se suivent-elles sans blanc de plus que d'habitude ? */
const isNext = (row: PageRow, next: PageRow): boolean =>
  next.column === row.column && next.index === row.index + 1 && next.top - row.top < Math.max(1.3 * row.pitch, 1.8 * (row.bottom - row.top));

/** Le bord de la colonne, là où ses lignes commencent : un titre centré, une
 *  équation ou un alinéa ont le même que leurs voisines. */
function edgeOf(column: readonly Row[], rank: number): number {
  const around = column.slice(Math.max(0, rank - 12), rank + 13).map(({left}) => left).sort((a, b) => a - b);
  for (let index = 0; index + 2 < around.length; index += 1) if (around[index + 2]! - around[index]! < 1.5) return Math.min(around[index]!, column[rank]!.left);
  return Math.min(column[rank]!.from, column[rank]!.left);
}

/** Ce qui est imprimé à gauche de cette ligne : un numéro de ligne, l'autre colonne. */
function clearance(pieces: readonly PagePiece[], row: Row, edge: number): number {
  let clear = edge;
  for (const {box} of pieces) if (box.right <= edge + 1 && box.bottom > row.top && box.top < row.bottom) clear = Math.min(clear, edge - box.right);
  return Math.max(0, clear);
}

// ── Un passage sur la page ────────────────────────────────────────────────────

/** Lettres prises de chaque côté d'un passage pour le reconnaître. */
const AROUND = 120;
/** Jusqu'où chercher ces lettres dans la source, en caractères. */
const FAR = 6000;
/** Pages regardées de chaque côté pour trouver le reste d'un paragraphe. */
export const REACH = 4;
/** Sur une page, un ancien texte dont autant se lit encore n'est pas parti. */
const STILL_THERE = .5;
/** Lettres qu'une citation, un renvoi, une formule peut imprimer. */
const INSERTED = 160;
/** Lettres entre deux paragraphes qui se suivent : un numéro, un titre courant. */
const NEIGHBOUR = 60;

export interface PageMarksOptions {
  revision: Revision;
  page: PrintedPage;
  /** La page à tant de pages de celle-ci ; null : il n'y en a pas, ou pas encore lue. */
  near(distance: number): PrintedPage | null;
  /** Ce PDF vient-il de ces lignes telles qu'elles sont à présent ? Sans le savoir,
   *  on compare la page à l'ancien texte ; une citation remplacée par une autre
   *  n'est alors pas teintée : rien ne dit laquelle des deux est imprimée. */
  upToDate(from: number, to: number): boolean;
}

/** Cherche une révision page après page. Une thèse a des centaines de passages : ce
 *  qui a été lu d'un passage ou d'une page sert tant que ni l'un ni l'autre ne
 *  change, et une lettre tapée n'en change qu'un. */
export class PageMarker {
  private text = "";
  private passages: readonly ReviewedPassage[] = [];
  private wanted: Array<Wanted[] | undefined> = [];
  private sources = new Map<string, Source>();
  private earlier = new Map<string, Source>();

  /** Ce que cette page montre de la révision. S'arrête après chaque passage, pour
   *  que l'écran ne l'attende pas. */
  *marks({revision, page, near, upToDate}: PageMarksOptions): Generator<undefined, PageMark[], undefined> {
    const {text, passages} = revision, marks: PageMark[] = [];
    for (const [rank, passage] of passages.entries()) {
      this.open(revision);
      const threads = threadsOf(this.wanted[rank] ??= this.around(passage), text, page, near);
      if (threads.length) {
        const mark = new Reader(revision, passage, threads, page, near, () => upToDate(passage.fromB, passage.toB)).read(rank);
        if (mark.words.length || mark.rules.length) marks.push(mark);
      }
      yield;
    }
    return marks;
  }

  private open({text, passages}: Revision): void {
    if (passages === this.passages && text === this.text) return;
    this.text = text;
    this.passages = passages;
    this.wanted = [];
    this.earlier = this.sources;
    this.sources = new Map();
  }

  /** Un bout de source, chaque place comptée depuis son début. */
  private read(text: string): Source {
    let source = this.sources.get(text) ?? this.earlier.get(text);
    if (!source) source = {flows: sourceFlows(text), sought: new Map()};
    this.sources.set(text, source);
    return source;
  }

  /** Les fils de la source autour de ce passage. Une figure ou un long tableau contre
   *  lui, et le texte qui l'entoure est à chercher plus loin. */
  private around({fromB, toB}: TextChange): Wanted[] {
    const {text} = this;
    for (let back = 4 * AROUND, ahead = back; ;) {
      const start = text.lastIndexOf("\n\n", Math.max(0, fromB - back)) + 1, next = text.indexOf("\n\n", Math.min(text.length, toB + ahead)), end = next < 0 ? text.length : next;
      const source = this.read(text.slice(start, end)), [body] = source.flows, from = fromB - start, to = toB - start;
      const lacksBefore = start > 0 && back < FAR && letterFrom(body!, from) < AROUND / 2;
      const lacksAfter = end < text.length && ahead < FAR && body!.codes.length - letterFrom(body!, to) < AROUND / 2;
      if (!lacksBefore && !lacksAfter) {
        const key = `${from}-${to}`, sought = source.sought.get(key) ?? soughtIn(source.flows, from, to);
        source.sought.set(key, sought);
        return sought.map(one => ({...one, start}));
      }
      if (lacksBefore) back *= 4;
      if (lacksAfter) ahead *= 4;
    }
  }
}

/** Ce que cette page montre de la révision. */
export function pageMarks(options: PageMarksOptions, marker = new PageMarker()): PageMark[] {
  const steps = marker.marks(options);
  for (;;) {
    const {done, value} = steps.next();
    if (done) return value;
  }
}

/** Un fil du passage à chercher ; `withNeighbours` : le même, quand il ne se
 *  reconnaît qu'à ses voisins ; `beside` : le texte où une figure a sa place. */
interface Threaded {readonly alone: Sought; readonly withNeighbours: Sought; readonly beside: Sought | null}
interface Source {readonly flows: readonly Flow[]; readonly sought: Map<string, Threaded[]>}
/** `start` : où commence, dans la source, le bout d'où vient ce fil. */
interface Wanted extends Threaded {readonly start: number}

function soughtIn(flows: readonly Flow[], fromB: number, toB: number): Threaded[] {
  const part = (whole: Flow): Sought => {
    const from = letterFrom(whole, fromB), to = letterFrom(whole, toB), low = Math.max(0, from - AROUND);
    return {flow: flowPart(whole, low, to + AROUND), own: [from - low, to - low]};
  };
  const parts = flows.map(part), isBare = ({own: [from, to]}: Sought): boolean => from === to;
  // Une légende, un tableau : le texte autour n'en imprime rien.
  const [body] = parts, isFloat = parts.some(one => one.flow.kind === "float" && !isBare(one));
  return parts.filter(one => !isBare(one) || !isFloat && one.flow.kind === "body")
    .map(alone => ({alone, withNeighbours: {...alone, withNeighbours: true}, beside: alone.flow.kind === "float" ? body! : null}));
}

/** Les fils d'un passage qui se lisent sur cette page, le texte d'abord. */
function threadsOf(wanted: readonly Wanted[], text: string, page: PrintedPage, near: PageMarksOptions["near"]): Thread[] {
  const threads: Thread[] = [];
  for (const {alone, withNeighbours, beside, start} of wanted) {
    const {flow, own} = alone;
    let on = find(alone, page, near);
    // Le même paragraphe s'écrit deux fois, ou presque : ses voisins disent lequel c'est.
    if (on && flow.kind === "body" && own[0] < own[1] && (!isHeld(on, own) || !isAlone(alone) && !isHalfThere(on, own))) on = isAlone(alone) ? find(withNeighbours, page, near) : null;
    if (!on) continue;
    // Une légende en rappelle une autre, et la liste des figures la redit : la sienne
    // est près de son texte, sinon la même mot pour mot, sous son nom.
    if (beside && (isBetterNearby(alone, page, near) || !isNearby(beside, page, near) && !(isVerbatim(on) && isNamed(on, page)))) continue;
    const places = flow.places.map(place => place + start);
    // Une note se lit au pied de la page où elle est appelée.
    if (flow.kind === "note" && !threads[0]?.isBeside(places[0]!)) continue;
    threads.push(new Thread({...flow, places}, own, on, page, text));
  }
  return threads;
}

/** Ce passage touche-t-il ici le texte qui le précède ou le suit dans la source ? */
function isHeld(on: Int32Array, own: Place): boolean {
  return own.some(edge => {
    let before = edge - 1, after = edge;
    while (before >= 0 && edge - before <= NEIGHBOUR && on[before]! < 0) before -= 1;
    while (after < on.length && after - edge < NEIGHBOUR && on[after]! < 0) after += 1;
    const gap = (on[after] ?? -1) - (on[before] ?? Infinity);
    return on[before]! >= 0 && gap > 0 && gap <= 2 * NEIGHBOUR;
  });
}

/** Une page voisine imprime-t-elle cette légende plus exactement que celle-ci ? */
function isBetterNearby(caption: Sought, page: PrintedPage, near: PageMarksOptions["near"]): boolean {
  const share = printedOn(caption, page.letters)?.share ?? 0;
  for (let distance = -REACH; distance <= REACH; distance += 1) {
    const other = distance ? near(distance) : null;
    if (other && (printedOn(caption, other.letters)?.share ?? 0) > share) return true;
  }
  return false;
}
const isHalfThere = (on: Int32Array, [from, to]: Place): boolean => on.subarray(from, to).filter(letter => letter >= 0).length >= (to - from) / 2;

/** Une figure flotte : d'habitude, pas plus loin que quelques pages après son texte. */
function isNearby(beside: Sought, page: PrintedPage, near: PageMarksOptions["near"]): boolean {
  for (let distance = 1; distance >= -REACH; distance -= 1) {
    const other = distance ? near(distance) : page;
    // Une fin de page peut n'en laisser que la moitié.
    if (other && (printedOn(beside, other.letters)?.share ?? 0) >= .4) return true;
  }
  return false;
}
/** « Figure 3.9 : » devant la légende. Une liste des figures n'a que le numéro. */
function isNamed(on: Int32Array, page: PrintedPage): boolean {
  return on.some((letter, index) => {
    if (letter <= 0 || letter === (on[index - 1] ?? -1) + 1) return false;
    const place = page.letters.places[letter]!, start = Math.max(0, place - 32), name = /(\p{L}{2,}\.?\s*)[\dA-Z][\d.A-Za-z-]*\s*[.:|–—]?\s*$/u.exec(page.text.slice(start, place));
    return name !== null && page.rowAt(start + name.index) === page.rowAt(start + name.index + name[1]!.length);
  });
}
/** Rien, sur la page, n'est écrit à la place d'une lettre manquante. */
function isVerbatim(on: Int32Array): boolean {
  let last = -1;
  return on.every((letter, index) => {
    if (letter < 0) return index > 0 && index < on.length - 1;
    const isSame = last < 0 || index - last === 1 || letter - on[last]! === 1;
    last = index;
    return isSame;
  });
}

function find(sought: Sought, page: PrintedPage, near: PageMarksOptions["near"]): Int32Array | null {
  const before: PageLetters[] = [], after: PageLetters[] = [], isBody = sought.flow.kind === "body";
  let best: Int32Array | null = null;
  for (let distance = 0; distance <= (isBody ? REACH : 0); distance += 1) {
    if (distance) {
      const earlier = near(-distance), later = near(distance);
      if (!earlier && !later) break;
      if (earlier) before.push(earlier.letters);
      if (later) after.push(later.letters);
    }
    const found = printedOn(sought, page.letters, before, after);
    if (!found) return null;
    const {letters, here, share, cuts: {first, last}} = found, rowOf = (letter: number): PageRow | null => letters[letter]! < 0 ? null : page.rowAt(page.letters.places[letters[letter]!]!);
    // Un paragraphe ne continue sur une autre page que si celle-ci n'a plus de place.
    const isCut = (letter: number | null, side: 1 | -1): boolean => { const row = letter === null ? null : rowOf(letter); return !row || page.stopsAt(row, side); };
    if ((isCut(first, -1) && isCut(last, 1) ? share : here) < RECOGNISED) continue;
    best = letters;
    // Une page voisine peut en montrer davantage, même quand celle-ci suffit.
    if (distance || share >= .95 || !isBody) break;
  }
  return best;
}

/** Un fil du passage, tel que la page le montre. */
class Thread {
  readonly flow: Flow;
  readonly own: Place;
  private readonly on: Int32Array;
  private readonly page: PrintedPage;
  private readonly text: string;

  constructor(flow: Flow, own: Place, on: Int32Array, page: PrintedPage, text: string) {
    this.flow = flow;
    this.own = own;
    this.on = on;
    this.page = page;
    this.text = text;
  }

  has(letter: number): boolean { return letter >= 0 && letter < this.on.length && this.on[letter]! >= 0; }
  /** La place de cette lettre dans le texte de la page. */
  private placeOf(letter: number): number { return this.page.letters.places[this.on[letter]!]!; }
  rowOf(letter: number): PageRow | null { return this.has(letter) ? this.page.rowAt(this.placeOf(letter)) : null; }
  /** Lettres imprimées entre celle-ci et la suivante ; −1 : elles ne se suivent pas. */
  gapAfter(letter: number): number {
    const gap = this.has(letter) && this.has(letter + 1) ? this.on[letter + 1]! - this.on[letter]! - 1 : -1;
    return gap < 0 ? -1 : gap;
  }
  /** Entre deux mots de cette note, de cette légende. */
  isInside({from, to}: Span): boolean { const next = letterFrom(this.flow, from), {places} = this.flow; return next > 0 && this.has(next - 1) && next < places.length && places[next]! >= to; }
  /** Rien n'est imprimé entre les deux lettres voisines de cette place. */
  touches(place: number): boolean { return this.gapAfter(letterFrom(this.flow, place) - 1) === 0; }
  isBeside(place: number): boolean { const next = letterFrom(this.flow, place); return this.has(next - 1) || this.has(next); }

  /** Laquelle des deux versions de ces mots la page imprime-t-elle ? null : rien
   *  ne les distingue. */
  shows({from, to}: Span, old: Letters, wasSomething: boolean): "new" | "old" | null {
    const {flow, on, page: {letters}} = this, first = letterFrom(flow, from), end = letterFrom(flow, to);
    const low = this.has(first - 1) ? on[first - 1]! + 1 : -1, high = this.has(end) ? on[end]! : -1, now = flow.codes.subarray(first, end), was = old.codes;
    if (!now.length && !was.length) return wasSomething ? null : "new";
    let likeNew: number, likeOld: number;
    const longest = Math.max(now.length, was.length);
    if (low >= 0 && high >= low && high - low <= 2 * longest + INSERTED) {
      const here = letters.codes.subarray(low, high);
      likeNew = resemblance(now, here); likeOld = resemblance(was, here);
    } else if (low < 0 && high < 0) {
      // Rien autour d'eux, dans une note ou une légende : de la première lettre retrouvée à la dernière.
      let start = first, last = end - 1;
      while (start < end && !this.has(start)) start += 1;
      while (last > start && !this.has(last)) last -= 1;
      if (start === end) return "old";
      const here = letters.codes.subarray(on[start]!, on[last]! + 1);
      likeNew = resemblance(now, here); likeOld = resemblance(was, here);
    } else {
      // Coupés par une fin de page : ce qui touche la lettre voisine.
      const part = (words: Uint8Array): number => {
        const size = Math.min(words.length, COMPARED), all = low >= 0 ? words.subarray(0, size) : words.subarray(words.length - size);
        const here = low >= 0 ? letters.codes.subarray(low, low + size) : letters.codes.subarray(Math.max(0, high - size), high);
        return size ? commonLength(all, here) / size : 0;
      };
      likeNew = part(now); likeOld = part(was);
    }
    return Math.abs(likeNew - likeOld) < .02 ? null : likeNew > likeOld ? "new" : "old";
  }

  /** Ce mot continue-t-il d'une lettre à la suivante ? Une césure peut le couper au
   *  bout d'une colonne ou de la page. */
  private reaches(letter: number): boolean {
    if (!this.has(letter) || !this.has(letter - 1)) return true;
    return this.on[letter]! === this.on[letter - 1]! + 1 || this.isHyphenated(letter - 1);
  }
  private isHyphenated(letter: number): boolean { return /^[-‐]\s/.test(this.page.text.slice(this.placeOf(letter) + 1, this.placeOf(letter) + 3)); }
  /** La moitié manquante d'un mot coupé est-elle sur une autre page ? */
  private isElsewhere(letter: number, start: number, stop: number): boolean {
    let last = letter - 1, next = letter + 1;
    while (last >= start && !this.has(last)) last -= 1;
    while (next < stop && !this.has(next)) next += 1;
    if (last >= start) return next === stop && this.isHyphenated(last);
    if (next === stop) return false;
    const place = this.placeOf(next);
    return place === 0 || this.page.rowAt(place - 1) !== this.page.rowAt(place);
  }

  /** Où ces mots de la source sont imprimés : un mot entier, ou rien. */
  printed({from, to}: Span): Place[] {
    const {flow, on, page} = this, first = letterFrom(flow, from), end = letterFrom(flow, to), ranges: Array<[number, number]> = [];
    if (first === end) {
      const hole = this.hole(first, from, to);
      return hole ? [hole] : [];
    }
    const whole = new Uint8Array(end - first);
    for (let letter = first; letter < end;) {
      const [start, stop] = wordAround(flow, letter);
      let all = true;
      for (let one = start; one < stop; one += 1) if (!this.has(one) && !this.isElsewhere(one, start, stop) || one > start && !this.reaches(one)) all = false;
      if (all) for (let one = letter; one < Math.min(stop, end); one += 1) if (this.has(one)) whole[one - first] = 1;
      letter = Math.max(stop, letter + 1);
    }
    let last = -1;
    for (let letter = first; letter < end; letter += 1) {
      if (!whole[letter - first]) continue;
      const place = this.placeOf(letter), next = place + (page.text.codePointAt(place)! > 0xffff ? 2 : 1) + (this.isHyphenated(letter) ? 1 : 0), open = ranges[ranges.length - 1];
      const follows = last >= 0 && (on[letter] === on[last]! + 1 || last === letter - 1 && this.inserted(last));
      if (open && follows) open[1] = Math.max(open[1], next); else ranges.push([place, next]);
      last = letter;
    }
    this.close(ranges, whole[0] === 1, first, this.text.slice(from, Math.min(to, flow.places[first]!)), -1);
    this.close(ranges, whole[end - first - 1] === 1, end, this.text.slice(Math.max(from, flow.places[end - 1]! + 1), to), 1);
    return ranges;
  }

  /** Entre cette lettre et la suivante, la page ajoute-t-elle ce que la source y
   *  écrit sans lettres : un renvoi, un symbole ? Une figure ou le pied d'une
   *  colonne peuvent aussi tomber là. */
  private inserted(letter: number): boolean {
    const gap = this.gapAfter(letter), {places} = this.flow;
    return gap >= 0 && gap <= INSERTED && prints(this.text.slice(places[letter]! + 1, places[letter + 1]!)) && this.isTogether(letter, letter + 1);
  }
  private isTogether(before: number, after: number): boolean {
    const above = this.rowOf(before), below = this.rowOf(after), rows = above && below && this.page.rowsBetween(above, below);
    return Boolean(rows && rows.length <= 5);
  }

  /** Au bord de mots retrouvés, ce qui s'imprime sans lettres : la ponctuation
   *  collée à eux, puis une citation, un symbole. `letter` : la lettre d'après. */
  private close(ranges: Array<[number, number]>, joined: boolean, letter: number, rest: string, side: 1 | -1): void {
    const {page, flow: {places}} = this, range = side < 0 ? ranges[0] : ranges[ranges.length - 1];
    if (joined && range) {
      let left = side < 0 ? signs(rest).reverse() : signs(rest);
      while (left.length && page.text[side < 0 ? range[0] - 1 : range[1]] === left[0]) {
        range[side < 0 ? 0 : 1] += side;
        left = left.slice(1);
      }
      if (!left.length && !rest.includes("\\")) return;
    }
    const place = side < 0 ? places[letter]! - rest.length : places[letter - 1]! + 1, hole = this.hole(letter, place, place + rest.length);
    if (!hole) return;
    if (joined && range && side < 0 && !page.text.slice(hole[1], range[0]).trim()) range[0] = hole[0];
    else if (joined && range && side > 0 && !page.text.slice(range[1], hole[0]).trim()) range[1] = Math.max(range[1], hole[1]);
    else if (side < 0) ranges.unshift(hole); else ranges.push(hole);
  }

  /** Ce qu'impriment `from`–`to`, un bout de source sans lettres, juste avant la
   *  lettre `letter` : un signe, les auteurs d'une citation, un symbole. */
  private hole(letter: number, from: number, to: number): [number, number] | null {
    const {flow: {places}, page, text} = this, wanted = text.slice(from, to);
    if (from >= to || !prints(wanted)) return null;
    const rest = letter < places.length ? text.slice(to, places[letter]!) : text.slice(to, to + 40), room = this.room(letter, wanted + rest, signs(rest));
    if (!room) return null;
    let [start, end] = room;
    // Ce que la source imprime de part et d'autre, dans le même trou, n'en est pas.
    const lead = signs(letter > 0 ? text.slice(places[letter - 1]! + 1, from) : "");
    const take = (sign: string, side: 1 | -1): void => {
      const length = signAt(page.text.slice(start, end), sign, side);
      if (side > 0) start += length; else end -= length;
      while (start < end && /\s/.test(page.text[start]!)) start += 1;
      while (start < end && /\s/.test(page.text[end - 1]!)) end -= 1;
    };
    take("", 1);
    for (const sign of lead) take(sign, 1);
    for (const sign of signs(rest).reverse()) take(sign, -1);
    // Des signes tapés tels quels se reconnaissent un à un.
    if (!/\\[a-zA-Z@]/.test(wanted)) {
      const shown = page.text.slice(start, end), first = shown.indexOf(signs(wanted).join(""));
      return first < 0 ? null : [start + first, start + first + signs(wanted).length];
    }
    return start < end ? [start, end] : null;
  }

  /** À cet endroit, la page n'imprime-t-elle que les signes de ce bout de source ? */
  holds(place: number, source: string): boolean {
    const room = this.room(letterFrom(this.flow, place), source, []);
    let shown = room ? this.page.text.slice(...room).trim() : "";
    for (const sign of signs(source)) {
      const length = signAt(shown, sign, 1);
      if (!length) return false;
      shown = shown.slice(length).trim();
    }
    return room !== null && !shown;
  }

  /** Le bout de page où chercher ce que la source écrit juste avant cette lettre.
   *  `closing` : les signes qui le suivent. */
  private room(letter: number, source: string, closing: readonly string[]): [number, number] | null {
    const {page} = this, before = letter - 1, gap = this.gapAfter(before);
    if (gap >= 0 && gap <= INSERTED && this.isTogether(before, letter)) {
      const start = this.placeOf(before) + 1;
      let end = this.placeOf(letter);
      // Le numéro d'un titre, d'une équation, la puce d'une liste ne sont pas du texte.
      if (/\n[^\S\n]*\n|\\(?:item|end|begin)\b/.test(source)) {
        const row = this.rowOf(letter);
        if (row !== this.rowOf(before)) while (end > start && page.rowAt(end - 1) === row) end -= 1;
        end = Math.min(end, this.endFrom(before, closing));
        end = start + page.text.slice(start, end).replace(/\s*\([\dA-Z][\d.a-z]*\)\s*$/, "").length;
      }
      return [start, end];
    }
    // Une fin de page ou de colonne les sépare : le reste de la ligne.
    if (this.has(before)) return [this.placeOf(before) + 1, this.endFrom(before, closing)];
    if (!this.has(letter)) return null;
    let start = this.placeOf(letter);
    const row = this.rowOf(letter);
    while (start > 0 && page.rowAt(start - 1) === row) start -= 1;
    return [start, this.placeOf(letter)];
  }

  /** Où finit ce qui suit cette lettre, au bout d'un paragraphe : au signe qui le
   *  ferme, sinon au bout de la ligne ; jamais dans ce qui vient dessous. */
  private endFrom(letter: number, closing: readonly string[]): number {
    const {page: {text}} = this, start = this.placeOf(letter) + 1;
    let row = this.rowOf(letter), end = start, open = 0;
    for (let lines = 0; end < text.length && lines < 3; end += 1) {
      const next = this.page.rowAt(end);
      if (next !== row) {
        if (!next || !row || !isNext(row, next) || !open && !closing.length) break;
        row = next; lines += 1;
      }
      const character = text[end]!;
      if (character === "(" || character === "[") open += 1;
      else if (character === ")" || character === "]") open -= 1;
      else if (open <= 0 && character === closing[0] && /\s/.test(text[end + 1] ?? " ")) return end + 1;
    }
    return end;
  }

  /** Des signes tapés tels quels se lisent-ils ici, à cette place ? */
  spells({from, to}: Span): boolean {
    const source = this.text.slice(from, to), hole = this.hole(letterFrom(this.flow, from), from, to);
    if (!hole || source.includes("\\")) return false;
    const shown = this.page.text.slice(...hole);
    return !/[\p{L}\p{N}]/u.test(shown) && signs(source).every(sign => shown.includes(sign));
  }

  /** Les lignes du passage lui-même, d'un trait dans chaque colonne. */
  blocks(): PageRow[][] {
    const {own: [from, to], page} = this, blocks: PageRow[][] = [];
    let last: PageRow | null = null;
    for (let letter = from; letter < to; letter += 1) {
      const row = this.rowOf(letter);
      if (!row || row === last) continue;
      const through = last && page.rowsBetween(last, row);
      // Une équation, une ligne sans lettres sont à lui ; une figure entre deux lignes, non.
      if (through && through.length <= 5) blocks[blocks.length - 1]!.push(...through.slice(1)); else blocks.push([row]);
      last = row;
    }
    return blocks;
  }
}

class Reader {
  private readonly revision: Revision;
  private readonly passage: ReviewedPassage;
  private readonly threads: readonly Thread[];
  private readonly page: PrintedPage;
  private readonly near: PageMarksOptions["near"];
  private readonly isCurrent: () => boolean;
  private known: boolean | null = null;

  constructor(revision: Revision, passage: ReviewedPassage, threads: readonly Thread[], page: PrintedPage, near: PageMarksOptions["near"], isCurrent: () => boolean) {
    this.revision = revision;
    this.passage = passage;
    this.threads = threads;
    this.page = page;
    this.near = near;
    this.isCurrent = isCurrent;
  }

  private get current(): boolean { return this.known ??= this.isCurrent(); }

  read(rank: number): PageMark {
    const {passage, threads} = this, {kind} = passage, words: Box[] = [], rows = new Map<PageRow, Tone>(), rules: Rule[] = [], area: Box[] = [];
    if (kind === "moved" && !this.inPlace()) return {rank, words, rules, area};
    if (kind === "removed") {
      const seam = this.isGone() ? this.seam(passage.fromB) : null;
      return {rank, words, rules: seam ? [seam] : [], area};
    }
    const marks = passage.retouches.flatMap(retouch => retouch.marks), whole = kind === "added" || kind === "moved" && !passage.written.length;
    for (const mark of whole ? [] : marks) {
      if (mark.fromB === mark.toB) continue;
      // Une ligne d'équation ou de tableau récrite d'un bout à l'autre n'a que son filet.
      const tinted = passage.written.some(({from, to}) => from < mark.toB && to > mark.fromB);
      for (const range of this.printed(mark)) {
        if (tinted) words.push(...this.page.boxes(...range));
        for (const row of this.rowsOf(range)) rows.set(row, "changed");
      }
    }
    if (kind === "added" || kind === "moved") {
      for (const thread of threads) for (const block of thread.blocks()) {
        area.push(...block);
        rules.push(ruleBeside(kind === "added" ? "changed" : "moved", block));
      }
      return {rank, words, rules, area};
    }
    for (const mark of marks) {
      const row = mark.fromB < mark.toB ? null : this.goneFrom(mark);
      if (row && !rows.has(row)) rows.set(row, "removed");
    }
    if (kind === "split") {
      const seam = this.cut();
      if (seam) rules.push(seam);
    } else if (kind === "joined") for (const row of this.join()) if (!rows.has(row)) rows.set(row, "moved");
    for (const block of together(rows)) rules.push(ruleBeside(block.tone, block.rows));
    return {rank, words, rules, area};
  }

  /** Ce changement et ceux qui le touchent, d'un seul tenant : une phrase retirée
   *  puis presque récrite à sa place se lit encore si l'on ne regarde que l'ajout. */
  private whole(mark: TextChange): TextChange {
    const {revision: {base, text}, passage} = this, marks = passage.retouches.flatMap(retouch => retouch.marks);
    const touches = (before: TextChange, after: TextChange): boolean =>
      before.toA <= after.fromA && before.toB <= after.fromB && !base.slice(before.toA, after.fromA).trim() && !text.slice(before.toB, after.fromB).trim();
    let first = marks.indexOf(mark), last = first;
    while (first > 0 && touches(marks[first - 1]!, marks[first]!)) first -= 1;
    while (last + 1 < marks.length && touches(marks[last]!, marks[last + 1]!)) last += 1;
    return {fromA: marks[first]!.fromA, toA: marks[last]!.toA, fromB: marks[first]!.fromB, toB: marks[last]!.toB};
  }

  /** Où la page imprime ces mots neufs, si c'est bien leur nouvelle version. */
  private printed(mark: TextChange): Place[] {
    const {revision: {base, text}, threads} = this, span = calling(text, mark.fromB, mark.toB), {fromA, toA, fromB, toB} = this.whole(mark);
    let old: Flow[] | null = null, now: Flow[] | null = null, notes = 0;
    return threads.flatMap(thread => {
      const {kind} = thread.flow;
      const isBare = letterFrom(thread.flow, span.from) === letterFrom(thread.flow, span.to);
      if (kind !== "body" && isBare && !thread.isInside(span)) return [];
      if (!this.current) {
        old ??= sourceFlows(base, fromA, toA); now ??= sourceFlows(text, fromB, toB);
        // Une note neuve n'avait pas de lettres ; un mot changé dans une note, si.
        const isWhole = kind !== "body" && now.some(flow => flow.kind === kind), was = (isWhole ? old.filter(flow => flow.kind === kind)[notes++] : old[0]) ?? NOTHING;
        const {from, to} = calling(base, fromA, toA), shown = thread.shows({from: fromB, to: toB}, was, prints(base.slice(from, to)));
        if (shown === "old" || !shown && !thread.spells(span)) return [];
        if (isBare && !was.codes.length && thread.holds(span.from, signsAround(base, fromA, toA))) return [];
      }
      return thread.printed(span);
    });
  }

  /** Un paragraphe déplacé se lit déjà à sa nouvelle place, contre ses voisins. */
  private inPlace(): boolean {
    const [body] = this.threads, [from, to] = body?.own ?? [0, 0];
    return this.current || [from - 1, to - 1].some(letter => { const gap = body?.gapAfter(letter) ?? -1; return gap >= 0 && gap < NEIGHBOUR; });
  }

  private rowsOf([from, to]: Place): PageRow[] {
    const {page} = this, rows: PageRow[] = [];
    for (let place = from; place < to; place += 1) {
      if (/\s/.test(page.text[place]!)) continue;
      const row = page.rowAt(place);
      if (row && rows[rows.length - 1] !== row) rows.push(row);
    }
    return rows;
  }

  /** La ligne d'où des mots sont partis, si leurs voisins se touchent à présent. */
  private goneFrom({fromA, toA, fromB}: TextChange): PageRow | null {
    const {revision: {base, text}, threads} = this;
    for (const thread of threads) {
      const next = letterFrom(thread.flow, fromB);
      if (thread.gapAfter(next - 1) !== 0) continue;
      // Un signe retiré ne laisse pas de lettres : ses voisins se touchaient déjà.
      if (!this.current && !sourceFlows(base, fromA, toA).some(({codes}) => codes.length) && !thread.holds(fromB, signsAround(text, fromB, fromB))) return null;
      return thread.rowOf(next);
    }
    return null;
  }

  /** Un paragraphe retiré n'est-il plus sur la page ? */
  private isGone(): boolean {
    if (this.current) return true;
    const {passage: {fromA, toA, fromB}, revision: {base}, page, near, threads: [body]} = this;
    const gone = sourceFlows(base, fromA, toA).filter(({codes}) => codes.length);
    // Il commençait peut-être la page d'après ; une figure s'imprime plus loin encore.
    const isPrinted = (flow: Flow): boolean => (flow.kind === "body" ? [0, 1] : [0, 1, -1, 2, -2, 3, 4]).some(distance => {
      const other = distance ? near(distance) : page;
      return other !== null && stillPrinted(flow, other);
    });
    return gone.length > 0 && body !== undefined && gone.every(flow => flow.codes.length < ENOUGH_TO_TELL ? flow.kind === "body" && body.touches(fromB) : !isPrinted(flow));
  }

  /** Un trait entre les deux lignes que cet endroit du texte sépare. */
  private seam(place: number, tone: Tone = "removed"): Rule | null {
    const {threads: [body]} = this;
    if (body?.flow.kind !== "body") return null;
    const next = letterFrom(body.flow, place), above = body.rowOf(next - 1), below = body.rowOf(next);
    // En haut de page, la ligne d'avant porte déjà la marque sur l'autre page.
    if (!above) return null;
    if (above === below) return ruleBeside(tone, [above]);
    const facing = below && below.column === above.column && below.top >= above.top ? below : null;
    const y = facing ? (above.bottom + facing.top) / 2 : above.bottom + 2;
    return {tone, shape: "seam", x: margin(above), top: y, bottom: y};
  }

  /** Là où un paragraphe est maintenant coupé en deux. */
  private cut(): Rule | null {
    const {passage: {fromB, toB}, revision: {text}, threads: [body]} = this, place = fromB + (BLANK.exec(text.slice(fromB, toB))?.index ?? 0);
    const next = body ? letterFrom(body.flow, place) : 0, above = body?.rowOf(next - 1), below = body?.rowOf(next);
    if (!above || !below || above === below) return null;
    // Deux lignes d'un même paragraphe, tant qu'il n'est pas coupé.
    const ends = !isNext(above, below) || above.right < this.page.right(above) - 2 * (above.bottom - above.top) || below.left > below.edge + 2;
    return this.current || ends ? this.seam(place, "moved") : null;
  }

  /** La ligne, ou les deux, où deux paragraphes n'en font plus qu'un. */
  private join(): PageRow[] {
    const {passage: {fromA, toA, fromB, retouches}, revision: {base}, threads: [body]} = this, blank = BLANK.exec(base.slice(fromA, toA));
    if (!body) return [];
    // Les mêmes lettres depuis le dernier mot changé avant la couture.
    const place = fromA + (blank?.index ?? 0), last = retouches.flatMap(({marks}) => marks).filter(mark => mark.toA <= place).pop() ?? {toA: fromA, toB: fromB};
    const next = letterFrom(body.flow, last.toB) + (sourceFlows(base, last.toA, place)[0]?.codes.length ?? 0), above = body.rowOf(next - 1), below = body.rowOf(next);
    return !above || !below ? [] : above === below ? [above] : this.current ? [above, below] : [];
  }
}

/** Entre deux paragraphes : une ligne vide. */
const BLANK = /\n[^\S\n]*\n\s*(?=\S)/;
/** Moins de lettres que ça ne disent pas de quelle légende il s'agit. */
const ENOUGH_TO_TELL = 8;

/** Ce que ce texte écrit sans lettres autour de ces mots, entre les deux lettres voisines. */
function signsAround(text: string, from: number, to: number): string {
  const [flow] = sourceFlows(text, Math.max(0, from - INSERTED), Math.min(text.length, to + INSERTED));
  const before = flow ? letterFrom(flow, from) - 1 : -1, after = flow ? letterFrom(flow, to) : 0;
  return text.slice(before < 0 ? from : flow!.places[before]! + 1, !flow || after >= flow.places.length ? to : flow.places[after]!);
}

const NOTHING: Letters = {codes: new Uint8Array(0), places: new Uint32Array(0)};

/** Lettres comparées, au plus : de quoi reconnaître une phrase. */
const COMPARED = 400;
/** Longueur de la plus longue suite commune. */
function commonLength(a: Uint8Array, b: Uint8Array): number {
  let row = new Uint16Array(b.length + 1), above = new Uint16Array(b.length + 1);
  for (let x = 1; x <= a.length; x += 1) {
    [row, above] = [above, row];
    for (let y = 1; y <= b.length; y += 1) row[y] = a[x - 1] === b[y - 1] ? above[y - 1]! + 1 : Math.max(above[y]!, row[y - 1]!);
  }
  return row[b.length]!;
}
/** De 0 à 1 : ces mots sont-ils ceux qu'on lit ici ? */
function resemblance(words: Uint8Array, here: Uint8Array): number {
  const [a, b] = [words.subarray(0, COMPARED), here.subarray(0, COMPARED)];
  return a.length + b.length ? 2 * commonLength(a, b) / (a.length + b.length) : 1;
}

/** L'appel d'une note, parmi les signes d'un texte. */
const CALL = "\u0001";
/** Les signes qu'un bout de source imprime tels quels, sous leur forme imprimée. */
const PRINTED_AS: Record<string, string> = {"---": "—", "--": "–", "``": "“", "''": "”", "`": "‘", "'": "’"};
/** Longueur de ce signe au début du texte, ou à sa fin ; 0 s'il n'y est pas. */
function signAt(shown: string, sign: string, side: 1 | -1): number {
  if (sign === CALL) return (side > 0 ? /^(?:\d+|[*∗†‡§¶]+)/ : /(?:\d+|[*∗†‡§¶]+)$/).exec(shown)?.[0].length ?? 0;
  return (side > 0 ? shown.startsWith(sign) : shown.endsWith(sign)) ? sign.length : 0;
}
const signs = (source: string): string[] => withoutNotes(source, CALL).replace(/\\([%&$#_{}])|%[^\n]*|\\[a-zA-Z@]+\*?|[\s{}$~&^_\\]/g, (_, kept?: string) => kept ?? "")
  .replace(/---?|``|''|[`']/g, sign => PRINTED_AS[sign] ?? sign).split("").filter(sign => !/[\p{L}\p{N}]/u.test(sign));
/** Ce bout de source sans lettres imprime-t-il quelque chose ? */
const prints = (source: string): boolean => /\\[a-zA-Z@]+/.test(source.replace(MUTE, "")) || signs(source).length > 0;
const MUTE = /%[^\n]*|\\(?:label|index|includegraphics|includepdf|[vh]space\*?|input|include)(?:\[[^\]]*\])?\{[^{}]*\}|\\(?:begin|end|quad|qquad|par|noindent|centering|(?:foot|script|normal)size|small|large|(?:bf|it|sc|tt|rm|sf)(?:series|shape|family)|[vh]fill|(?:new|clear|cleardouble)page)\b/g;

/** La commande entière d'une clé retouchée : c'est `\citep{…}` qui s'imprime, pas
 *  le nom qu'on y a changé. */
function calling(text: string, from: number, to: number): Span {
  const at = text.lastIndexOf("\\", from), end = text.indexOf("}", to);
  const inside = at >= 0 && end >= 0 && /^\\[a-zA-Z@]*(?:cite[a-zA-Z@]*|ref)\*?(?:\[[^\]]*\])*\{[^{}]*$/i.test(text.slice(at, from)) && !/[{}\n]/.test(text.slice(from, end));
  return inside ? {from: at, to: end + 1} : {from, to};
}

/** Un ancien texte se lit-il encore sur cette page ? */
function stillPrinted(gone: Flow, page: PrintedPage): boolean {
  const found = printedOn({flow: gone, own: [0, gone.codes.length]}, page.letters);
  return found !== null && found.share >= STILL_THERE;
}

/** Des lignes voisines de même ton, d'un seul filet. */
function together(rows: ReadonlyMap<PageRow, Tone>): Array<{tone: Tone; rows: PageRow[]}> {
  const blocks: Array<{tone: Tone; rows: PageRow[]}> = [];
  for (const [row, tone] of [...rows].sort(([a], [b]) => a.column - b.column || a.index - b.index)) {
    const block = blocks[blocks.length - 1], last = block?.rows[block.rows.length - 1];
    if (block && last && block.tone === tone && isNext(last, row)) block.rows.push(row);
    else blocks.push({tone, rows: [row]});
  }
  return blocks;
}

/** Distance du filet au texte, en points ; moins quand un numéro de ligne ou
 *  l'autre colonne sont plus près. */
const MARGIN = 10;
const margin = ({edge, clear}: PageRow): number => edge - Math.min(MARGIN, clear / 2);
const ruleBeside = (tone: Tone, rows: readonly PageRow[]): Rule => ({
  tone, shape: "line", x: Math.min(...rows.map(margin)), top: Math.min(...rows.map(({top}) => top)), bottom: Math.max(...rows.map(({bottom}) => bottom)),
});
