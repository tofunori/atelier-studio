import {sha256} from "./sha256";

/** Textes d'un journal de versions, par empreinte. D'un enregistrement à
 * l'autre un document ne change qu'à quelques endroits : on ne garde que cela,
 * et un texte entier ne se reconstruit que lorsqu'on le lit. Un journal de
 * plusieurs milliers de pas s'ouvre donc sans en écrire un seul. */

/** `[empreinte, [morceaux communs au début, à la fin, place, nombre, place…]]` :
 * un texte dit par rapport à celui de la ligne d'avant. */
export type TextRow = readonly [string, readonly number[]];

/** Un texte sur 64 garde sa liste de morceaux : lire un vieux texte ne relit
 * jamais tout le journal. */
const STRIDE = 64;
/** Textes entiers gardés sous la main. */
const RECENT = 6;
/** Retouches empilées avant de regarder un texte entier. */
const MAX_DEPTH = 32;

/** Textes reçus du serveur, en morceaux partagés (`versions_journal.rs`). */
export class TextShelf {
  private readonly chunks: readonly string[];
  private readonly rows: readonly TextRow[];
  private readonly rank = new Map<string, number>();
  private readonly lists = new Map<number, Uint32Array>();

  constructor(chunks: readonly string[], rows: readonly TextRow[]) {
    this.chunks = chunks;
    this.rows = rows;
    rows.forEach(([hash], at) => this.rank.set(hash, at));
  }

  has(hash: string): boolean {
    return this.rank.has(hash);
  }

  hashes(): Iterable<string> {
    return this.rank.keys();
  }

  text(hash: string): string {
    return this.join(this.list(this.rank.get(hash)!));
  }

  /** Morceaux qui séparent deux textes. */
  gap(from: string, to: string): [string, string] {
    const a = this.list(this.rank.get(from)!), b = this.list(this.rank.get(to)!);
    const most = Math.min(a.length, b.length);
    let head = 0, tail = 0;
    while (head < most && a[head] === b[head]) head++;
    while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    return [this.join(a.subarray(head, a.length - tail)), this.join(b.subarray(head, b.length - tail))];
  }

  private join(list: Uint32Array): string {
    let out = "";
    for (const at of list) out += this.chunks[at];
    return out;
  }

  /** Numéros des morceaux du texte de la ligne `at`. */
  private list(at: number): Uint32Array {
    let row = at;
    while (row >= 0 && !this.lists.has(row)) row--;
    let list = this.lists.get(row) ?? new Uint32Array(0);
    while (row < at) {
      list = follow(list, this.rows[++row]![1]);
      if (row % STRIDE === 0) this.lists.set(row, list);
    }
    if (this.lists.size > this.rows.length / STRIDE + STRIDE) {
      for (const key of this.lists.keys()) if (key % STRIDE) this.lists.delete(key);
    }
    this.lists.set(at, list);
    return list;
  }
}

function follow(before: Uint32Array, row: readonly number[]): Uint32Array {
  const head = row[0]!, tail = row[1]!;
  let size = head + tail;
  for (let i = 3; i < row.length; i += 2) size += row[i]!;
  const out = new Uint32Array(size);
  out.set(before.subarray(0, head));
  let at = head;
  for (let i = 2; i < row.length; i += 2) {
    for (let k = 0; k < row[i + 1]!; k++) out[at++] = row[i]! + k;
  }
  out.set(before.subarray(before.length - tail), at);
  return out;
}

/** `text` = le début et la fin de `before`, `middle` entre les deux. */
export interface Splice {head: number; tail: number; middle: string}

export function spliceOf(before: string, text: string): Splice {
  const most = Math.min(before.length, text.length);
  let head = 0, tail = 0;
  while (head < most && before.charCodeAt(head) === text.charCodeAt(head)) head++;
  while (tail < most - head && before.charCodeAt(before.length - 1 - tail) === text.charCodeAt(text.length - 1 - tail)) tail++;
  return {head, tail, middle: text.slice(head, text.length - tail)};
}

export function applySplice(before: string, {head, tail, middle}: Splice): string {
  return before.slice(0, head) + middle + before.slice(before.length - tail);
}

/** Copie d'un extrait : sans elle, trois mots retiendraient en mémoire tout le
 * document dont ils viennent. */
export function detachExcerpt(text: string): string {
  return (" " + text).slice(1);
}

interface Retouch extends Splice {of: string; depth: number}

export class JournalTexts {
  private shelf = new TextShelf([], []);
  /** Textes nés ici, que le serveur n'a pas forcément. */
  private readonly own = new Map<string, string | Retouch>();
  /** Derniers textes entiers, du plus ancien au plus récent. */
  private readonly recent = new Map<string, string>();
  private latest = "";

  has(hash: string): boolean {
    return this.own.has(hash) || this.shelf.has(hash);
  }

  get(hash: string): string {
    const near = this.recent.get(hash);
    if (near !== undefined) return near;
    const own = this.own.get(hash);
    if (own === undefined && !this.shelf.has(hash)) throw new Error(`texte absent du journal : ${hash}`);
    const text = own === undefined ? this.shelf.text(hash)
      : typeof own === "string" ? own : applySplice(this.get(own.of), own);
    this.keepNear(hash, text);
    return text;
  }

  /** Empreinte de `text`, qui entre au journal s'il n'y est pas. */
  put(text: string): string {
    const hash = this.name(text);
    if (!this.has(hash)) this.own.set(hash, this.retouch(text) ?? text);
    this.keepNear(hash, text);
    this.latest = hash;
    return hash;
  }

  /** Ce qui sépare deux textes : tout ce qui les distingue est dedans, en
   * lignes entières, sans les lire en entier quand le serveur les a coupés. */
  gap(from: string, to: string): [string, string] {
    if (!this.own.has(from) && !this.own.has(to)) return this.shelf.gap(from, to);
    const a = this.get(from), b = this.get(to);
    const {head, tail} = spliceOf(a, b);
    const start = head ? a.lastIndexOf("\n", head - 1) + 1 : 0;
    const end = tail ? a.indexOf("\n", a.length - tail) : -1;
    const rest = end < 0 ? 0 : a.length - end - 1;
    return [a.slice(start, a.length - rest), b.slice(start, b.length - rest)];
  }

  /** Les textes du serveur remplacent les précédents. Parmi les nôtres ne
   * restent que ceux de `keep`, même s'il ne les a plus. */
  replace(shelf: TextShelf, keep: ReadonlySet<string>): void {
    for (const hash of keep) {
      const own = this.own.get(hash);
      if (shelf.has(hash) || typeof own === "string") continue;
      if (own === undefined || !shelf.has(own.of)) this.own.set(hash, this.get(hash));
    }
    for (const hash of this.own.keys()) if (shelf.has(hash) || !keep.has(hash)) this.own.delete(hash);
    this.shelf = shelf;
  }

  private name(text: string): string {
    for (const [hash, near] of this.recent) if (near === text) return hash;
    return sha256(text);
  }

  private retouch(text: string): Retouch | null {
    const of = this.latest;
    if (!of || !this.has(of)) return null;
    const base = this.own.get(of);
    const depth = typeof base === "object" ? base.depth + 1 : 1;
    if (depth > MAX_DEPTH) return null;
    const splice = spliceOf(this.get(of), text);
    if (splice.middle.length * 2 > text.length) return null;
    return {...splice, middle: detachExcerpt(splice.middle), of, depth};
  }

  private keepNear(hash: string, text: string): void {
    this.recent.delete(hash);
    this.recent.set(hash, text);
    if (this.recent.size > RECENT) this.recent.delete(this.recent.keys().next().value!);
  }
}
