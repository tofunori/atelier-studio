import {element} from './origin.ts';

const ROW = 46, SPARE = 24;
export interface Grid {root: HTMLElement; head: string[]; rows: number; columns: number; filter(text: string): number; row(index: number): string[]}

export function cells(text: string): string[][] {
  const first = text.slice(0, text.indexOf('\n') < 0 ? undefined : text.indexOf('\n'));
  const mark = [',', ';', '\t', '|'].map(sign => ({sign, count: first.split(sign).length})).sort((a, b) => b.count - a.count)[0].sign;
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; continue; }
    if (c === '"' && !cell) quoted = true;
    else if (c === mark) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); if (row.length > 1 || row[0]) rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  row.push(cell); if (row.length > 1 || row[0]) rows.push(row);
  return rows;
}

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const measure = (text: string) => { const value = Number(text.trim().replace(/−/, '-').replace(/^(-?\d+),(\d+)$/, '$1.$2')); return text.trim() && Number.isFinite(value) ? value : null; };

/** A table of any length: only the rows on screen exist. The header and the
 * first column stay; a touch on a header sorts, then sorts back. */
export function table(text: string, tell: (rows: number) => void): Grid {
  const [head = [], ...body] = cells(text);
  const columns = Math.max(head.length, ...body.slice(0, 50).map(row => row.length));
  const numeric = Array.from({length: columns}, (_, column) => { const some = body.slice(0, 200).map(row => row[column] ?? '').filter(value => value.trim()); return some.length > 0 && some.every(value => measure(value) != null || /^(nan|na|null|inf|-)$/i.test(value.trim())); });
  const widths = Array.from({length: columns}, (_, column) => {
    // The name of a column leaves room for the arrow of a sort.
    let most = Math.max(3, (head[column] || '').length * .88 + 2); for (const row of body) most = Math.max(most, (row[column] || '').length);
    return Math.round(Math.min(30, most) * 9.2) + (column ? 34 : 38);
  });
  const root = element('div', 'sheet'), sheet = element('table'), top = element('thead'), rows = element('tbody'), group = element('colgroup');
  for (const width of widths) { const column = element('col'); column.style.width = `${width}px`; group.append(column); }
  sheet.style.width = `${widths.reduce((sum, width) => sum + width, 0)}px`;
  sheet.append(group, top, rows); root.append(sheet);
  let shown = body.map((_, index) => index), kept = shown, sorted = -1, down = false, from = -1, to = -1;
  const line = element('tr');
  for (let column = 0; column < columns; column++) {
    const cell = element('th', numeric[column] && column ? 'num' : ''), button = element('button', '', head[column] || ''); cell.append(button); line.append(cell);
    button.addEventListener('click', () => {
      if (sorted === column && down) { sorted = -1; down = false; } else if (sorted === column) down = true; else { sorted = column; down = false; }
      [...line.cells].forEach((other, index) => { other.dataset.sort = index === sorted ? (down ? 'down' : 'up') : ''; });
      order(); paint(true);
    });
  }
  top.append(line);
  function order() {
    if (sorted < 0) { shown = kept; return; }
    const key = body.map(row => numeric[sorted] ? measure(row[sorted] ?? '') : fold(row[sorted] ?? ''));
    shown = [...kept].sort((a, b) => {
      const x = key[a], y = key[b];
      if (x == null || y == null) return x == null && y == null ? a - b : x == null ? 1 : -1;
      return (x < y ? -1 : x > y ? 1 : 0) * (down ? -1 : 1) || a - b;
    });
  }
  function paint(force = false) {
    const first = Math.max(0, Math.floor(root.scrollTop / ROW) - SPARE), last = Math.min(shown.length, first + Math.ceil((root.clientHeight || 900) / ROW) + 2 * SPARE);
    if (!force && first >= from && last <= to && !(first === 0 && from > 0)) return;
    from = Math.max(0, first - SPARE); to = Math.min(shown.length, last + SPARE);
    const made = document.createDocumentFragment(), space = (count: number) => { if (!count) return; const gap = element('tr', 'gap'); const cell = element('td'); cell.colSpan = columns; cell.style.height = `${count * ROW}px`; gap.append(cell); made.append(gap); };
    space(from);
    for (let index = from; index < to; index++) {
      const row = element('tr'); row.dataset.row = String(shown[index]);
      for (let column = 0; column < columns; column++) row.append(element('td', numeric[column] && column ? 'num' : '', body[shown[index]][column] ?? ''));
      made.append(row);
    }
    space(shown.length - to);
    rows.replaceChildren(made);
  }
  let waiting = 0;
  root.addEventListener('scroll', () => { if (!waiting) waiting = requestAnimationFrame(() => { waiting = 0; paint(); }); }, {passive: true});
  new ResizeObserver(() => paint()).observe(root);
  paint(true);
  return {
    root, head: Array.from({length: columns}, (_, column) => head[column] || ''), rows: body.length, columns,
    filter(value) {
      const needle = fold(value.trim()); kept = needle ? body.map((_, index) => index).filter(index => body[index].some(cell => fold(cell).includes(needle))) : body.map((_, index) => index);
      order(); root.scrollTop = 0; paint(true); tell(kept.length); return kept.length;
    },
    row: index => body[index] || [],
  };
}
