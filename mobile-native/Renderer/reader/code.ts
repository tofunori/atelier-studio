import hljs from 'highlight.js/lib/common';
import latexGrammar from 'highlight.js/lib/languages/latex';
import {apply, compare, type Edit} from './changes.ts';
import {element, setOrigin} from './origin.ts';
hljs.registerLanguage('latex', latexGrammar);

const NAMES: Record<string, string> = {tex: 'latex', py: 'python', sh: 'bash', yml: 'yaml', ipython3: 'python', js: 'javascript', ts: 'typescript', md: 'markdown', jl: 'julia'};
export function highlighted(text: string, language: string): HTMLElement {
  const pre = element('pre'), code = element('code'), name = NAMES[language] || language;
  if (name && hljs.getLanguage(name) && text.length < 200_000) code.innerHTML = hljs.highlight(text, {language: name}).value;
  else code.textContent = text;
  pre.append(code);
  return pre;
}

/** What turns `before` into `after` in a program: words in a line that stays
 * one line, whole lines otherwise. A line whose only change is its indent, which
 * can change the program, shows before and after. */
function rewritten(before: string, after: string): Edit[] {
  const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) || [], a = lines(before), b = lines(after);
  let start = 0;
  while (a.length && b.length && a[0] === b[0]) { start += b.shift()!.length; a.shift(); }
  while (a.length && b.length && a[a.length - 1] === b[b.length - 1]) { a.pop(); b.pop(); }
  const old = a.join(''), next = b.join('');
  if (a.length === 1 && b.length === 1) {
    const edits = compare(old, next);
    if (edits.every(edit => edit.removed.trim() || next.slice(edit.start, edit.end).trim())) return edits.map(edit => ({...edit, start: edit.start + start, end: edit.end + start}));
  }
  return old || next ? [{start, end: start + next.length, removed: old}] : [];
}

/** A file of code: each character knows its place in the text, and what
 * changed is drawn in its lines. */
export function program(text: string, language: string, chunks: {id: string; before: string; after: string; start: number}[] = []): HTMLElement {
  const root = highlighted(text, language), code = root.firstElementChild as HTMLElement;
  if (code.textContent !== text) code.textContent = text;
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  for (let node, at = 0; (node = walker.nextNode() as Text | null); at += node.length) setOrigin(node, at, at + node.length, true);
  for (const {id, before, after, start} of chunks) {
    const edits = rewritten(before, after);
    apply(code, edits.map(edit => ({...edit, start: edit.start + start, end: edit.end + start})), id, value => document.createTextNode(value), true);
  }
  root.className = 'doc source';
  return root;
}
