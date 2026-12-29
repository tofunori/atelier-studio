import {element, originOf, pieces, setOrigin} from './origin.ts';

export interface Edit {start: number; end: number; removed: string}

/** Words, spaces and signs; a formula or a command with its argument is one
 * word, so that a change never cuts an equation in half. */
export function words(text: string): string[] {
  return text.match(/\\begin\{(equation|align|gather|multline|figure|table|tabular)\*?\}[\s\S]*?\\end\{\1\*?\}|\$\$[\s\S]*?\$\$|\$[^$\n]*\$|\\[a-zA-Z@]+\*?(?:\[[^\]\n]*\])*\{[^{}\n]*\}|\\[a-zA-Z@]+|\n[ \t]*\n\s*|\s+|[\p{L}\p{N}\p{M}]+(?:[’'.,][\p{L}\p{N}]+)*|[\s\S]/gu) || [];
}

/** What turns `before` into `after`, word by word. Offsets are in `after`. */
export function compare(before: string, after: string): Edit[] {
  const a = words(before), b = words(after);
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
  type Step = {same: boolean; old: string[]; next: string[]};
  const steps: Step[] = [];
  const push = (same: boolean, old: string[], next: string[]) => {
    const last = steps[steps.length - 1];
    if (last && last.same === same) { last.old.push(...old); last.next.push(...next); }
    else steps.push({same, old: [...old], next: [...next]});
  };
  if (x.length * y.length > 4_000_000) push(false, x, y);
  else if (x.length || y.length) {
    const width = y.length + 1, best = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) {
      best[i * width + j] = x[i] === y[j] ? best[(i + 1) * width + j + 1] + 1 : Math.max(best[(i + 1) * width + j], best[i * width + j + 1]);
    }
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { push(true, [x[i++]], [y[j++]]); }
      else if (i < x.length && (j === y.length || best[(i + 1) * width + j] >= best[i * width + j + 1])) push(false, [x[i++]], []);
      else push(false, [], [y[j++]]);
    }
  }
  // A lone word kept between two rewritten ones reads worse than one change.
  for (let index = 1; index < steps.length - 1; index++) {
    const step = steps[index], text = step.next.join('');
    const count = step.next.filter(word => /[\p{L}\p{N}]/u.test(word)).length;
    if (!step.same || /\n\s*\n/.test(text) || count > 1) continue;
    const near = steps[index - 1], far = steps[index + 1];
    const rewritten = [...near.old, ...near.next, ...far.old, ...far.next].filter(word => /[\p{L}\p{N}]/u.test(word)).length;
    if (count === 1 && rewritten < 6) continue;
    near.old.push(...step.old, ...far.old); near.next.push(...step.next, ...far.next);
    steps.splice(index, 2); index--;
  }
  const edits: Edit[] = [];
  let at = b.slice(0, head).join('').length;
  for (const step of steps) {
    const length = step.next.join('').length;
    if (!step.same) edits.push(...within({start: at, end: at + length, removed: step.old.join('')}, step.next.join('')));
    at += length;
  }
  return edits;
}

const styled = /^(\\(?:emph|text(?:it|bf|sc|sl|rm|sf|normal)|underline|(?:sub)*section\*?|paragraph\*?|caption|title)\{)([^{}\n]*)\}$/;

/** Words changed inside the same emphasis or heading are changed by themselves. */
function within(edit: Edit, next: string): Edit[] {
  const old = edit.removed.match(styled), made = next.match(styled);
  if (!old || !made || old[1] !== made[1]) return [edit];
  const start = edit.start + made[1].length;
  return compare(old[2], made[2]).map(inner => ({...inner, start: start + inner.start, end: start + inner.end}));
}

/** Cuts the page so that characters start to end of the text are whole nodes,
 * and gives those nodes. An equation is never cut. */
function isolate(root: Node, start: number, end: number): Node[] {
  const found: Node[] = [];
  for (const node of pieces(root)) {
    const origin = originOf(node)!;
    if (origin.end <= start || origin.start >= end) continue;
    if (!origin.exact) { found.push(node); continue; }
    let text = node as Text, from = origin.start;
    if (start > from) { const rest = text.splitText(start - from); setOrigin(text, from, start, true); text = rest; from = start; }
    if (end < origin.end) { const rest = text.splitText(end - from); setOrigin(rest, end, origin.end, true); }
    found.push(setOrigin(text, from, Math.min(end, origin.end), true));
  }
  return found;
}
const blank = (node: Node) => node.nodeType === Node.TEXT_NODE && !/\S/.test((node as Text).data);

/** Without the spaces at both ends: a mark starts and stops at a word. */
function trimmed(nodes: Node[]): Node[] {
  const kept = [...nodes];
  while (kept.length && blank(kept[0])) kept.shift();
  while (kept.length && blank(kept[kept.length - 1])) kept.pop();
  if (!kept.length) return kept;
  const cut = (node: Node, at: number): Node => {
    const origin = originOf(node)!, rest = (node as Text).splitText(at);
    setOrigin(node, origin.start, origin.start + at, true);
    return setOrigin(rest, origin.start + at, origin.end, true);
  };
  const head = kept[0], lead = head.nodeType === Node.TEXT_NODE ? (head as Text).data.search(/\S/) : 0;
  if (lead > 0) kept[0] = cut(head, lead);
  const tail = kept[kept.length - 1], end = tail.nodeType === Node.TEXT_NODE ? (tail as Text).data.trimEnd().length : 0;
  if (end > 0 && end < (tail as Text).length) cut(tail, end);
  return kept;
}

/** Puts nodes in `ins` or `del`, one mark for neighbours. */
function wrap(nodes: Node[], name: 'ins' | 'del', id: string): HTMLElement | null {
  let last: HTMLElement | null = null;
  for (const node of nodes) {
    if (last && last === node.previousSibling) { last.append(node); continue; }
    const made = element(name); made.dataset.change = id;
    node.parentNode!.insertBefore(made, node); made.append(node); last = made;
  }
  return last;
}
function added(name: 'ins' | 'del', id: string, content: Node): HTMLElement | null {
  const made = element(name); made.dataset.change = id; made.append(content);
  return made.textContent!.trim() || made.querySelector('.media') ? made : null;
}

/** Shows edits on a rendered text: what was added gets a background, what was
 * removed comes back in place, struck. Returns the edits that show nowhere.
 * In `code`, every space counts and there are no paragraphs. */
export function apply(root: HTMLElement, edits: Edit[], id: string, render: (text: string) => Node, code = false): Edit[] {
  const unseen: Edit[] = [];
  for (const edit of edits) {
    const nodes = edit.end > edit.start ? isolate(root, edit.start, edit.end) : [];
    const spot = nodes[0] || locate(root, edit.start);
    // Nothing was added, or only a space: what was removed says it all.
    let seen = !!wrap(code ? [...nodes] : trimmed(nodes), 'ins', id) || !/\S/.test(edit.removed) || nodes.every(blank) && (nodes.length > 0 || edit.end === edit.start);
    if (edit.removed.trim()) {
      const parts = edit.removed.split(/\n\s*\n/).filter(part => part.trim());
      const whole = !code && (parts.length > 1 || (edit.start === edit.end && /\n\s*$/.test(edit.removed)));
      let place: Node | null = spot;
      if (whole) while (place && place.parentNode !== root) place = place.parentNode;
      else if (place?.parentNode?.nodeName === 'INS') place = place.parentNode;
      for (const part of whole ? parts : [edit.removed]) {
        // A sign inside an equation has nothing to show by itself.
        const old = added('del', id, render(code ? part : part.trimEnd())); if (!old) { seen = false; continue; }
        if (!whole && place) {
          place.parentNode!.insertBefore(old, place);
          if (!code && /\s$/.test(part) && place.nodeName !== 'INS') place.parentNode!.insertBefore(element('span', 'mark', ' '), place);
          continue;
        }
        if (code) { root.append(old); continue; }
        const line = element('p', 'gone'); line.append(old); root.insertBefore(line, place);
      }
    }
    if (!seen || (edit.end > edit.start && !nodes.length)) unseen.push(edit);
  }
  return unseen;
}

/** Shows what a passage could become: the page still holds `before`, which
 * starts at `start`; the new words come after the ones they replace. */
export function suggest(root: HTMLElement, start: number, before: string, after: string, id: string, render: (text: string) => Node) {
  // Seen from the new words, what is removed is what the passage has today.
  let shift = 0;
  for (const edit of compare(before, after)) {
    const from = start + edit.start + shift, to = from + edit.removed.length;
    shift += edit.removed.length - (edit.end - edit.start);
    const last = wrap(trimmed(isolate(root, from, to)), 'del', id);
    const made = added('ins', id, render(after.slice(edit.start, edit.end))); if (!made) continue;
    if (last) last.after(made);
    else { const spot = locate(root, to); if (spot) spot.parentNode!.insertBefore(made, spot); else (root.lastElementChild || root).append(made); }
  }
}

/** The node that shows position `at`, cut there when it falls inside a word. */
function locate(root: Node, at: number): Node | null {
  for (const node of pieces(root)) {
    const origin = originOf(node)!;
    if (origin.start >= at) return node;
    if (origin.end > at && origin.exact) {
      const rest = (node as Text).splitText(at - origin.start);
      setOrigin(node, origin.start, at, true);
      return setOrigin(rest, at, origin.end, true);
    }
    if (origin.end === at) {
      const stop = document.createTextNode('');
      node.parentNode!.insertBefore(stop, node.nextSibling);
      return stop;
    }
  }
  return null;
}
