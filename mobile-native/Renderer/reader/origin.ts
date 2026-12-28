/** Where a rendered node comes from in the text it shows.
 *
 * `exact`: character k of the node is character start + k of the text. An
 * equation or a figure is not exact: it is chosen whole or not at all.
 * Offsets are UTF-16 units, as in Foundation's NSRange. */
export interface Origin {start: number; end: number; exact: boolean}

const origins = new WeakMap<Node, Origin>();
export const originOf = (node: Node) => origins.get(node);
export function setOrigin<T extends Node>(node: T, start: number, end: number, exact = false): T {
  origins.set(node, {start, end, exact});
  return node;
}

export function element<K extends keyof HTMLElementTagNameMap>(name: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const made = document.createElement(name);
  if (className) made.className = className;
  if (text) made.textContent = text;
  return made;
}

/** French keeps a sign with the word before it: a line never starts with one.
 * One character stands for one, so that positions still count the same. */
export const together = (text: string) => text.replace(/ (?=[:;?!»%])/g, '\u00a0').replace(/« /g, '«\u00a0');

/** A deep copy that still knows where each of its nodes comes from. */
export function copy<T extends Node>(node: T): T {
  const made = node.cloneNode(true) as T;
  const from = document.createTreeWalker(node), to = document.createTreeWalker(made);
  for (let a: Node | null = node, b: Node | null = made; a && b; a = from.nextNode(), b = to.nextNode()) {
    const origin = origins.get(a);
    if (origin) origins.set(b, origin);
  }
  return made;
}

/** Text nodes and whole objects of `root` that come from the text, in order. */
export function pieces(root: Node): Node[] {
  const found: Node[] = [];
  const visit = (node: Node) => {
    const origin = origins.get(node);
    if (origin) { found.push(node); if (node.nodeType !== Node.TEXT_NODE) return; }
    for (const child of node.childNodes) visit(child);
  };
  visit(root);
  return found;
}

/** What a selection covers, in the text that `root` shows. */
export function chosen(root: Node, range: Range): {start: number; end: number} | null {
  let start = Infinity, end = -1;
  for (const node of pieces(root)) {
    if (!range.intersectsNode(node)) continue;
    const origin = origins.get(node)!;
    let from = origin.start, to = origin.end;
    if (origin.exact) {
      if (node === range.startContainer) from = origin.start + range.startOffset;
      if (node === range.endContainer) to = origin.start + range.endOffset;
    }
    if (to <= from) continue;
    start = Math.min(start, from); end = Math.max(end, to);
  }
  return end < 0 ? null : {start, end};
}

/** The ranges of the page that show characters start to end of the text. */
export function shown(root: Node, start: number, end: number): Range[] {
  const found: Range[] = [];
  for (const node of pieces(root)) {
    const origin = origins.get(node)!;
    if (origin.end <= start || origin.start >= end) continue;
    const range = document.createRange();
    if (origin.exact) {
      range.setStart(node, Math.max(0, start - origin.start));
      range.setEnd(node, Math.min((node as Text).length, end - origin.start));
    } else range.selectNode(node);
    found.push(range);
  }
  return found;
}

/** Figures line up on the right, and so does the name of their column. */
export function align(table: HTMLTableElement) {
  const rows = [...table.rows], body = rows.filter(row => [...row.cells].some(cell => cell.nodeName === 'TD'));
  const columns = Math.max(0, ...rows.map(row => row.cells.length));
  for (let column = 0; column < columns; column++) {
    const cells = body.map(row => row.cells[column]).filter(cell => cell?.nodeName === 'TD' && cell.textContent!.trim());
    if (!cells.length || !cells.every(cell => /^[\s−–+<>≤≥~±-]*\d[\d\s.,%°×e±()−–-]*$/i.test(cell.querySelector('.katex') ? cell.textContent!.replace(/[{}\\]/g, '') : cell.textContent!))) continue;
    for (const row of rows) if (row.cells[column] && row.cells[column].colSpan === 1) row.cells[column].classList.add('num');
  }
}
