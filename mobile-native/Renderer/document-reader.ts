/** The page that shows a document on the phone: Word, LaTeX, Markdown, a
 * Jupyter notebook or a table, as running text at the reader's size.
 *
 * The app keeps the document; the page draws it, says what is on screen, what
 * is chosen and what is touched. Positions are those of the source text (or of
 * the current text of a Word paragraph), never of the page. */
import {apply, compare, suggest, type Edit} from './reader/changes.ts';
import {program} from './reader/code.ts';
import {bibliography, fragment, latex, notes, type Heading, type Host, type Page} from './reader/latex.ts';
import {markdown} from './reader/markdown.ts';
import {notebook} from './reader/notebook.ts';
import {chosen, copy, element, originOf, shown} from './reader/origin.ts';
import {table, type Grid} from './reader/table.ts';
import {word, type WordDocument} from './reader/word.ts';

interface Chunk {id: string; before: string; after: string; start: number}
interface Payload {format: 'word' | 'latex' | 'markdown' | 'notebook' | 'table' | 'code'; text: string; name?: string; language?: string; bibliography?: string; chunks?: Chunk[]; keep?: boolean}
interface Note {id: string; unit?: string; start: number; end: number; style?: string; ink?: string}
interface Look {size: number; font: 'serif' | 'system'; leading: number; top: number; bottom: number; contrast: boolean; reduced: boolean; paper: string}
interface Reader {
  show(payload: Payload): void; look(look: Partial<Look>): void; review(on: boolean, current?: string | null): void; find(text: string): number; step(by: number): void;
  go(id: string): void; scroll(y: number): void; picture(key: string, source: string | null): void; notes(notes: Note[]): void; propose(unit: string, start: number, end: number, text: string | null): void;
  mark(unit: string, start: number, end: number): void; comment(id: number | null): void; clear(): void;
}
declare global { interface Window {reader: Reader} }

const main = document.getElementById('page')!;
const send = (value: Record<string, unknown>) => (window.webkit?.messageHandlers as any)?.reader?.postMessage(value);
const calm = () => document.documentElement.dataset.reduced === 'true';
let page: Page | null = null, grid: Grid | null = null, format: Payload['format'] = 'code', serial = 0;

// Pictures come when they are about to be seen.
const wanted = new Map<string, HTMLElement>();
const near = new IntersectionObserver(entries => {
  for (const entry of entries) if (entry.isIntersecting) {
    const target = entry.target as HTMLElement; near.unobserve(target);
    send({kind: 'picture', key: target.dataset.key, path: target.dataset.path, paragraph: target.dataset.paragraph || null});
  }
}, {rootMargin: '900px 0px'});
function picture(target: HTMLElement, path: string, paragraph = '') {
  const key = `m${++serial}`; target.dataset.key = key; target.dataset.path = path; if (paragraph) target.dataset.paragraph = paragraph;
  if (/^data:image\/(png|jpeg|gif|webp);base64,/.test(path)) { place(target, path); return; }
  wanted.set(key, target); near.observe(target);
}
function place(target: HTMLElement, source: string) {
  const image = element('img'); image.alt = target.dataset.alt || ''; image.decoding = 'async'; image.src = source;
  const crop = target.dataset.crop?.split(',').map(Number);
  if (crop) {
    const [left, top, right, bottom] = crop, wide = 1 - left - right, high = 1 - top - bottom;
    Object.assign(image.style, {position: 'absolute', width: `${100 / wide}%`, height: `${100 / high}%`, maxWidth: 'none', left: `${-100 * left / wide}%`, top: `${-100 * top / high}%`});
    target.classList.add('cropped');
  }
  image.addEventListener('load', () => target.classList.add('ready')); image.addEventListener('error', () => missing(target));
  target.replaceChildren(image);
}
function missing(target: HTMLElement) { target.classList.add('missing'); target.replaceChildren(element('span', '', target.dataset.alt || (target.dataset.path || '').split('/').pop() || 'image')); }

let articles = new Map<string, {authors: string; year: string}>();
const host: Host = {picture: (target, path) => picture(target, path), article: key => articles.get(key)};

function show(payload: Payload) {
  const anchor = payload.keep ? hold() : null;
  proposal = null; format = payload.format; wanted.clear(); near.disconnect(); grid = null; found = []; at = -1;
  document.documentElement.dataset.format = format;
  try {
    if (format === 'table') {
      grid = table(payload.text, rows => send({kind: 'rows', rows}));
      page = {root: grid.root, outline: []}; main.replaceChildren(grid.root);
      send({kind: 'shown', outline: [], rows: grid.rows, columns: grid.columns}); return;
    }
    if (payload.bibliography != null) articles = bibliography(payload.bibliography);
    if (format === 'word') page = word(JSON.parse(payload.text) as WordDocument, (target, paragraph, media) => picture(target, media, paragraph));
    else if (format === 'notebook') page = notebook(payload.text, host);
    else if (format === 'code') page = {root: program(payload.text, payload.language || '', payload.chunks), outline: []};
    else {
      page = format === 'latex' ? latex(payload.text, host) : markdown(payload.text, host);
      for (const chunk of payload.chunks || []) changed(page.root, chunk);
    }
  } catch (error) { send({kind: 'failure', reason: String(error)}); return; }
  main.replaceChildren(page.root);
  if (format !== 'code') for (const node of main.querySelectorAll<HTMLElement>('[data-change]')) node.closest('.doc > *')?.classList.add('changed');
  // New words right after the ones they replace: a hair apart.
  for (const node of main.querySelectorAll('ins')) if (node.previousSibling?.nodeName === 'DEL') node.classList.add('next');
  const going = performance.now() < arriving;
  review(reviewing, current); paint();
  if (going) approach(false); else if (anchor) anchor();
  const changes = [...new Set([...main.querySelectorAll<HTMLElement>('[data-change]')].map(node => node.dataset.change))];
  send({kind: 'shown', outline: page.outline, title: page.title || null, changes, cells: (page as any).cells ?? null, words: format === 'code' ? null : (main.textContent!.match(/[\p{L}\p{N}]+/gu) || []).length});
  report();
}

/** A change of the source, drawn in the text it makes. One that only touches
 * the commands is shown as source, so that nothing is accepted unseen. */
function changed(root: HTMLElement, chunk: Chunk) {
  const edits: Edit[] = compare(chunk.before, chunk.after).map(edit => ({...edit, start: edit.start + chunk.start, end: edit.end + chunk.start}));
  const unseen = apply(root, edits, chunk.id, text => format === 'latex' ? fragment(text, host) : document.createTextNode(text));
  if (!unseen.some(edit => edit.removed.trim() || chunk.after.slice(edit.start - chunk.start, edit.end - chunk.start).trim())) return;
  const box = element('pre', 'behind');
  if (chunk.before.trim()) { const old = element('del', '', chunk.before.replace(/\n$/, '')); old.dataset.change = chunk.id; box.append(old); }
  if (chunk.after.trim()) { if (box.childNodes.length) box.append('\n'); const next = element('ins', '', chunk.after.replace(/\n$/, '')); next.dataset.change = chunk.id; box.append(next); }
  let before: Node | null = null;
  for (const block of root.children) { const start = first(block); if (start != null && start >= chunk.start) { before = block; break; } }
  root.insertBefore(box, before);
}
function first(node: Node): number | null {
  const origin = originOf(node); if (origin) return origin.start;
  for (const child of node.childNodes) { const start = first(child); if (start != null) return start; }
  return null;
}

// --- Reviewing ---------------------------------------------------------------
let reviewing = false, current: string | null = null;
/** Until when the page is on its way to a change. Drawn again before that, it
 * goes straight there: holding the line it was passing would leave it halfway. */
let arriving = 0;
const marked = () => (current ? [...main.querySelectorAll<HTMLElement>(`[data-change="${CSS.escape(current)}"]`)] : []);
/** A paragraph of a text, or the very words in a file of code. */
const holding = (mark: HTMLElement) => (format === 'code' ? mark : mark.closest('.doc > *') || mark);
function approach(smooth = true) { const [first] = marked(); if (first) reveal(holding(first), .28, smooth); }
for (const kind of ['touchstart', 'wheel']) addEventListener(kind, () => { arriving = 0; }, {passive: true});
function review(on: boolean, id: string | null = null) {
  const moved = id !== current || on !== reviewing;
  reviewing = on; current = id;
  main.classList.toggle('review', on);
  for (const node of main.querySelectorAll('.cur')) node.classList.remove('cur');
  if (!on || !id) return;
  for (const mark of marked()) holding(mark).classList.add('cur');
  if (moved) { arriving = performance.now() + 1200; approach(); }
}

// --- A new wording, written in place -----------------------------------------
let proposal: {old: Element[]; made: Element[]} | null = null, source = '';
function propose(unit: string, start: number, end: number, text: string | null) {
  if (proposal) { proposal.made[0].before(...proposal.old); proposal.made.forEach(node => node.remove()); proposal = null; }
  mark('', 0, 0);
  if (text == null || !page) return;
  const root = holder(unit), before = unit ? plain(root).slice(start, end) : source.slice(start, end);
  const old = unit ? [root] : [...root.children].filter(block => shown(block, start, end).length);
  if (!old.length) return;
  const box = element('div'); box.append(...old.map(copy));
  suggest(box, start, before, text, 'proposal', value => format === 'latex' ? fragment(value, host) : document.createTextNode(value));
  const made = [...box.children]; for (const node of made) if (node.querySelector('ins,del')) node.classList.add('proposal');
  old[0].before(...made); old.forEach(node => node.remove());
  proposal = {old, made}; reveal(made[0], .24);
}

// --- Marks: notes, search, passage in hand ------------------------------------
const holder = (unit: string) => (unit ? main.querySelector<HTMLElement>(`[data-p="${CSS.escape(unit)}"]`) : page?.root) || page!.root;
let kept: Note[] = [], places: {id: string; range: Range}[] = [];
function paint() {
  places = [];
  if (!page || !window.Highlight) return;
  const groups = new Map<string, Range[]>();
  for (const note of kept) for (const range of shown(holder(note.unit || ''), note.start, note.end)) {
    places.push({id: note.id, range});
    const key = `note-${note.style || 'highlight'}-${note.ink || 'amber'}`; groups.set(key, [...(groups.get(key) || []), range]);
  }
  for (const key of [...CSS.highlights.keys()]) if (key.startsWith('note-') && !groups.has(key)) CSS.highlights.delete(key);
  for (const [key, ranges] of groups) CSS.highlights.set(key, new Highlight(...ranges));
}
function mark(unit: string, start: number, end: number) {
  if (!window.Highlight || !page) return;
  if (end <= start) CSS.highlights.delete('passage'); else CSS.highlights.set('passage', new Highlight(...shown(holder(unit), start, end)));
}
let found: Range[] = [], at = -1;
const fold = (text: string) => [...text].map(sign => { const bare = sign.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(); return bare.length === sign.length ? bare : sign.toLowerCase().length === sign.length ? sign.toLowerCase() : sign; }).join('');
function find(text: string): number {
  if (grid) return grid.filter(text);
  found = []; at = -1;
  const needle = fold(text.trim().replace(/\s+/g, ' '));
  if (needle && page) {
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT, {acceptNode: node => node.parentElement!.closest('.katex-mathml') || (!reviewing && node.parentElement!.closest('del,.gone')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT});
    let all = '', block: Element | null = null; const spots: [Text, number][] = [];
    for (let node; (node = walker.nextNode() as Text | null);) {
      const own = node.parentElement!.closest('p,h1,h2,h3,h4,h5,li,td,th,pre,figure');
      if (own !== block) { all += '\n'; spots.push([node, 0]); block = own; }
      const folded = fold(node.data);
      for (let i = 0; i < node.length; i++) { const space = /\s/.test(folded[i]); if (space && all.endsWith(' ')) continue; all += space ? ' ' : folded[i]; spots.push([node, i]); }
    }
    for (let from = all.indexOf(needle); from >= 0 && found.length < 2000; from = all.indexOf(needle, from + needle.length)) {
      const range = document.createRange(), last = spots[from + needle.length - 1]; range.setStart(...spots[from]); range.setEnd(last[0], last[1] + 1); found.push(range);
    }
  }
  if (window.Highlight) { CSS.highlights.set('found', new Highlight(...found)); CSS.highlights.delete('found-now'); }
  if (found.length) { const line = scrollY + top(); at = Math.max(0, found.findIndex(range => range.getBoundingClientRect().bottom + scrollY > line)); step(0); }
  else send({kind: 'found', count: 0, index: 0});
  return found.length;
}
function step(by: number) {
  if (!found.length) return;
  at = (at + by + found.length) % found.length;
  if (window.Highlight) CSS.highlights.set('found-now', new Highlight(found[at]));
  const box = found[at].getBoundingClientRect();
  if (box.top < top() + 40 || box.bottom > innerHeight - bottom() - 40) scrollTo({top: scrollY + box.top - innerHeight * .35, behavior: calm() ? 'auto' : 'smooth'});
  send({kind: 'found', count: found.length, index: at + 1});
}

// --- Where the reader is -------------------------------------------------------
const measure = (name: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
const top = () => measure('--top'), bottom = () => measure('--bottom');
function reveal(node: Element, part = .2, smooth = true) { scrollTo({top: Math.max(0, scrollY + node.getBoundingClientRect().top - Math.max(top() + 12, innerHeight * part)), behavior: calm() || !smooth ? 'auto' : 'smooth'}); }
function go(id: string) { const node = document.getElementById(id); if (node) scrollTo({top: Math.max(0, scrollY + node.getBoundingClientRect().top - top() - 8), behavior: 'auto'}); report(); }
/** Keeps the line that is being read still while the page is drawn again. */
function hold(): (() => void) | null {
  if (!page) return null;
  const y = scrollY; let index = 0, offset = 0, id = '';
  for (const block of page.root.children) { const box = block.getBoundingClientRect(); if (box.bottom > top()) { offset = box.top; id = block.id; break; } index++; }
  return () => { const block = (id && document.getElementById(id)) || page!.root.children[index]; scrollTo(0, block ? scrollY + block.getBoundingClientRect().top - offset : y); };
}
let told = '', timer = 0;
function report() {
  if (!page || grid) return;
  const line = top() + 24; let here: Heading | null = null;
  for (const heading of page.outline) { const node = document.getElementById(heading.id); if (!node) continue; if (node.getBoundingClientRect().top > line) break; here = heading; }
  const height = document.documentElement.scrollHeight - innerHeight, part = height > 0 ? Math.min(1, Math.max(0, scrollY / height)) : 1;
  const next = `${here?.id}:${Math.round(scrollY)}`; if (next === told) return; told = next;
  send({kind: 'place', id: here?.id ?? null, title: here?.title ?? null, y: scrollY, part});
}
addEventListener('scroll', () => { if (!timer) timer = window.setTimeout(() => { timer = 0; report(); }, 120); }, {passive: true});

// --- What is chosen, what is touched --------------------------------------------
document.addEventListener('selectionchange', () => {
  const selection = getSelection()!, text = selection.toString();
  if (!text.trim() || !selection.rangeCount || !page || grid) { send({kind: 'selection', text: ''}); return; }
  const range = selection.getRangeAt(0);
  if (format !== 'word') {
    const spot = format === 'notebook' ? null : chosen(page.root, range), cell = (range.startContainer.parentElement?.closest('[data-cell]') as HTMLElement | null)?.dataset.cell;
    send({kind: 'selection', text, unit: '', start: spot?.start ?? null, end: spot?.end ?? null, cell: cell ?? null, several: false}); return;
  }
  const units = [...main.querySelectorAll<HTMLElement>('[data-p]')].filter(node => range.intersectsNode(node)).map(node => ({unit: node.dataset.p!, spot: chosen(node, range)})).filter(item => item.spot);
  const one = units[0]; if (!one) { send({kind: 'selection', text}); return; }
  // Word counts characters; the page counts UTF-16 units.
  const whole = plain(holder(one.unit)), count = (to: number) => [...whole.slice(0, to)].length;
  send({kind: 'selection', text: units.length > 1 ? whole.slice(one.spot!.start, one.spot!.end) : text, whole: text, unit: one.unit, start: one.spot!.start, end: one.spot!.end, from: count(one.spot!.start), to: count(one.spot!.end), several: units.length > 1});
});
/** The current text of a Word paragraph, as its positions count it. */
function plain(root: HTMLElement): string {
  let text = '';
  (function visit(node: Node) {
    if (node instanceof HTMLElement && (node.nodeName === 'DEL' || node.classList.contains('number') || node.classList.contains('mark'))) return;
    const origin = originOf(node);
    if (origin) { text = text.padEnd(origin.start, '\ufffc') + (origin.exact ? (node as Text).data : '\ufffc'.repeat(origin.end - origin.start)); return; }
    for (const child of node.childNodes) visit(child);
  })(root);
  return text;
}
main.addEventListener('click', event => {
  if (!getSelection()!.isCollapsed) return;
  const target = event.target as HTMLElement;
  const call = target.closest<HTMLElement>('sup.note');
  if (call) {
    const block = call.closest('p,li,td,th,h1,h2,h3,h4,h5,figure')!, open = block.nextElementSibling;
    const own = open?.classList.contains('footnote') && (open as HTMLElement).dataset.of === call.textContent;
    main.querySelectorAll('.footnote').forEach(node => node.remove()); if (own) return;
    const content = notes.get(call); if (!content) return;
    const aside = element('aside', 'footnote'); aside.dataset.of = call.textContent!; aside.append(element('sup', '', call.textContent!), ' ', content.cloneNode(true)); block.after(aside); return;
  }
  const link = target.closest<HTMLAnchorElement>('a');
  if (link) {
    event.preventDefault();
    if (link.dataset.go) { send({kind: 'jump', y: scrollY}); go(link.dataset.go); }
    else if (link.dataset.cite) send({kind: 'cite', keys: link.dataset.cite});
    else if (/^(https?|mailto):/i.test(link.getAttribute('href') || '')) send({kind: 'link', url: link.href});
    else if (link.getAttribute('href') && !link.getAttribute('href')!.startsWith('#')) send({kind: 'file', path: link.getAttribute('href')});
    return;
  }
  const file = target.closest<HTMLElement>('[data-file]'); if (file) { send({kind: 'file', path: file.dataset.file}); return; }
  if (target.closest('button,summary')) return;
  if (reviewing) { const change = target.closest<HTMLElement>('[data-change]'); if (change) { send({kind: 'change', id: change.dataset.change}); return; } }
  const comment = target.closest<HTMLElement>('[data-comment]'); if (comment) { send({kind: 'comment', id: Number(comment.dataset.comment!.split(' ')[0])}); return; }
  for (const {id, range} of places) for (const box of range.getClientRects()) if (event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom) { send({kind: 'note', id}); return; }
  const image = target.closest<HTMLElement>('.media.ready'); if (image) { send({kind: 'image', path: image.dataset.path || null, paragraph: image.dataset.paragraph || null}); return; }
  if (grid) { const row = target.closest<HTMLElement>('tr[data-row]'); if (row) send({kind: 'row', number: Number(row.dataset.row) + 1, names: grid.head, cells: grid.row(Number(row.dataset.row))}); return; }
  send({kind: 'tap'});
});

window.reader = {
  show(payload) { source = payload.text; show(payload); },
  look(look) {
    const style = document.documentElement.style;
    if (look.size) style.setProperty('--size', `${look.size}px`);
    if (look.leading) style.setProperty('--leading', String(look.leading));
    if (look.top != null) style.setProperty('--top', `${look.top}px`);
    if (look.bottom != null) style.setProperty('--bottom', `${look.bottom}px`);
    if (look.font) document.documentElement.dataset.font = look.font;
    if (look.paper) document.documentElement.dataset.paper = look.paper;
    if (look.contrast != null) document.documentElement.dataset.contrast = String(look.contrast);
    if (look.reduced != null) document.documentElement.dataset.reduced = String(look.reduced);
    report();
  },
  review, find, step, go, propose, mark,
  scroll: y => { scrollTo(0, y); report(); },
  picture(key, source) { const target = wanted.get(key); if (!target) return; wanted.delete(key); if (source) place(target, source); else missing(target); },
  notes(next) { kept = next; paint(); },
  comment(id) {
    for (const node of main.querySelectorAll('.cm.open')) node.classList.remove('open');
    if (id == null) return;
    const spots = [...main.querySelectorAll<HTMLElement>('[data-comment]')].filter(node => node.dataset.comment!.split(' ').includes(String(id)));
    for (const node of spots) node.classList.add('open'); if (spots[0]) reveal(spots[0], .16);
  },
  clear() { getSelection()!.removeAllRanges(); mark('', 0, 0); },
};
addEventListener('error', event => send({kind: 'failure', reason: event.message}));
send({kind: 'ready'});
