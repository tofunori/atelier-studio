import {highlighted} from './code.ts';
import {formula} from './math.ts';
import {align, element} from './origin.ts';
import type {Heading, Host, Page} from './latex.ts';
import {markdown} from './markdown.ts';

const joined = (value: unknown) => Array.isArray(value) ? value.join('') : typeof value === 'string' ? value : '';
const LINES = 30;

/** A Jupyter notebook: the text, then each cell with its result under it. */
export function notebook(source: string, host: Host): Page & {cells: number} {
  const book = JSON.parse(source), root = element('div', 'doc book'), outline: Heading[] = [];
  const language = book.metadata?.language_info?.name || book.metadata?.kernelspec?.language || 'python';
  let cells = 0;
  (book.cells || []).forEach((cell: any, index: number) => {
    const text = joined(cell.source);
    if (cell.cell_type === 'markdown') {
      const attachments = cell.attachments || {};
      const page = markdown(text, {...host, picture: (target, path) => {
        const kept = attachments[path.replace(/^attachment:/, '')]; const kind = kept && Object.keys(kept).find(key => /^image\/(png|jpeg|gif)$/.test(key));
        if (kind) target.append(picture(kind, joined(kept[kind]))); else host.picture(target, path);
      }}, `c${index}-`);
      outline.push(...page.outline); page.root.className = 'words'; page.root.dataset.cell = String(index); root.append(page.root); return;
    }
    if (cell.cell_type !== 'code' || (!text.trim() && !cell.outputs?.length)) { if (text.trim()) root.append(element('pre', '', text)); return; }
    cells++;
    const box = element('section', 'cell'); box.id = `c${index}`; box.dataset.cell = String(index);
    const input = element('div', 'in');
    input.append(element('i', '', cell.execution_count == null ? '' : String(cell.execution_count)), highlighted(text.replace(/\n$/, ''), language));
    if (text.trim()) box.append(input);
    for (const output of cell.outputs || []) { const shown = result(output); if (shown) box.append(shown); }
    root.append(box);
  });
  return {root, outline, cells, title: outline[0]?.title};
}

function picture(kind: string, data: string): HTMLElement {
  const holder = element('div', 'media ready'), image = element('img');
  image.src = `data:${kind};base64,${data.replace(/\s/g, '')}`; image.decoding = 'async'; holder.append(image);
  return holder;
}
function result(output: any): HTMLElement | null {
  if (output.output_type === 'error') return printed((output.traceback || [`${output.ename}: ${output.evalue}`]).join('\n'), 'failed');
  if (output.output_type === 'stream') return printed(joined(output.text), output.name === 'stderr' ? 'quiet' : '');
  const data = output.data || {};
  for (const kind of ['image/png', 'image/jpeg', 'image/gif']) if (data[kind]) return picture(kind, joined(data[kind]));
  if (data['image/svg+xml']) {
    const holder = element('div', 'media ready'), image = element('img');
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(joined(data['image/svg+xml'])); holder.append(image); return holder;
  }
  if (data['text/html']) { const table = grid(joined(data['text/html'])); if (table) return table; }
  if (data['text/latex']) {
    const made = formula(joined(data['text/latex']).trim().replace(/^\$+|\$+$/g, '').replace(/^\displaystyle/, ''), true);
    if (!made.classList.contains('raw')) return made;
  }
  if (data['text/markdown']) return printed(joined(data['text/markdown']), '');
  return data['text/plain'] ? printed(joined(data['text/plain']), '') : null;
}
function printed(text: string, className: string): HTMLElement | null {
  // Progress bars rewrite their line: only the last state was meant to stay.
  const clean = text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').split('\n').map(line => line.replace(/\r$/, '').split('\r').pop()!).join('\n').replace(/\s+$/, '');
  if (!clean) return null;
  const lines = clean.split('\n'), pre = element('pre', `out ${className}`.trim());
  if (lines.length <= LINES + 5) { pre.textContent = clean; return pre; }
  const failed = className === 'failed';
  pre.textContent = failed ? lines.slice(-LINES).join('\n') : lines.slice(0, LINES).join('\n');
  const holder = element('div'), more = element('button', 'more', `${lines.length - LINES} lignes de plus`);
  more.addEventListener('click', () => { pre.textContent = clean; more.remove(); });
  holder.append(...(failed ? [more, pre] : [pre, more])); return holder;
}
/** The table of a result, without anything else its page may carry. */
function grid(html: string): HTMLElement | null {
  const found = new DOMParser().parseFromString(html, 'text/html').querySelector('table');
  if (!found) return null;
  const holder = element('div', 'grid'), table = element('table'); holder.append(table);
  for (const line of [...found.rows].slice(0, 200)) {
    const row = element('tr');
    for (const cell of line.cells) {
      const made = element(cell.closest('thead') || cell.nodeName === 'TH' ? 'th' : 'td', '', cell.textContent!.trim());
      if (cell.colSpan > 1) made.colSpan = cell.colSpan; if (cell.rowSpan > 1) made.rowSpan = cell.rowSpan;
      row.append(made);
    }
    table.append(row);
  }
  align(table);
  return holder;
}
