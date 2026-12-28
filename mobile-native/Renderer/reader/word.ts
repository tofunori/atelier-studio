import {formula} from './math.ts';
import {align, element, setOrigin} from './origin.ts';
import {notes, type Heading, type Page} from './latex.ts';

export interface Piece {
  text: string; kind?: string; label?: string; change?: number; rev?: 'ins' | 'del' | 'moveTo' | 'moveFrom';
  b?: boolean; i?: boolean; u?: boolean; strike?: boolean; sup?: boolean; sub?: boolean; highlight?: string; color?: string; comments?: number[];
  number?: number; cite?: string; link?: string; media?: string; width?: number; height?: number; alt?: string; crop?: [number, number, number, number]; chart?: boolean; latex?: string; display?: boolean; tag?: string;
}
export interface Paragraph {
  id: string; heading?: number; align?: string; cell?: [number, number, number]; label?: string; level?: number; legend?: boolean;
  markChange?: number; deleted?: boolean; toc?: boolean; segments: Piece[];
}
export interface WordDocument {
  revision: string; paragraphs: Paragraph[];
  tables: {caption?: string; rows: {header?: boolean; rev?: number; cells: {cols?: number; rows?: number}[]}[]}[];
  notes: {id: string | number; kind: string; number?: number; paragraphs: Paragraph[]}[];
  changes: {id: number; kind: string; group?: number; paragraph?: string; text: string}[];
  comments: {id: number; parent?: number; done: boolean}[];
}

const INKS: Record<string, string> = {yellow: '#f5cf52', green: '#8fce7a', cyan: '#7fd4e0', magenta: '#e79ad8', blue: '#8fb4ee', red: '#e9918a', darkYellow: '#c9a94a', lightGray: '#b9b7ae', darkGray: '#8d8b83'};
const gone = (piece: Piece) => piece.rev === 'del' || piece.rev === 'moveFrom';

export function word(source: WordDocument, picture: (target: HTMLElement, paragraph: string, media: string) => void): Page {
  const root = element('div', 'doc'), outline: Heading[] = [];
  const gesture = new Map(source.changes.map(change => [change.id, String(change.group ?? change.id)]));
  const kinds = new Map(source.changes.map(change => [change.id, change.kind]));
  const parents = new Map(source.comments.map(comment => [comment.id, comment.parent]));
  const thread = (id: number) => {
    let at = id;
    // No thread is longer than the list: a file whose comments answer each other must not hang the page.
    for (let step = 0, up = parents.get(at); up != null && parents.has(up) && step < parents.size; step++, up = parents.get(at)) at = up;
    return at;
  };
  const settled = new Set(source.comments.filter(comment => comment.done).map(comment => comment.id));
  const closed = new Set(source.comments.map(comment => comment.id).filter(id => settled.has(thread(id))));
  const calls = new Map(source.notes.filter(note => note.number != null).map(note => [`${note.kind}:${note.number}`, note]));
  const grids = new Map<number, HTMLTableCellElement[][]>();
  let index: HTMLElement | null = null;

  for (const paragraph of source.paragraphs) {
    const made = line(paragraph);
    if (paragraph.toc) {
      if (!made) continue;
      if (!index) { index = element('details', 'toc'); index.append(element('summary', '', 'Table des matières')); root.append(index); }
      index.append(made); continue;
    }
    if (paragraph.cell) {
      const cell = place(paragraph.cell);
      if (cell && made) cell.append(made); else if (made) root.append(made);
      continue;
    }
    if (!made) continue;
    root.append(made);
    if (paragraph.heading != null && !paragraph.deleted) {
      const title = [...made.querySelectorAll('.number')].map(node => node.textContent).join('') + paragraph.segments.filter(piece => !gone(piece)).map(piece => piece.text).join('');
      if (title.trim()) outline.push({id: paragraph.id, title: title.replace(/\s+/g, ' ').trim(), level: Math.max(1, paragraph.heading)});
    }
  }

  for (const holder of root.querySelectorAll<HTMLTableElement>('.grid > table')) align(holder);

  function place([table, row, column]: [number, number, number]): HTMLElement | null {
    let cells = grids.get(table);
    if (!cells) {
      const holder = element('div', 'grid'), sheet = element('table'); holder.append(sheet); root.append(holder);
      cells = (source.tables[table]?.rows || []).map((line, index) => {
        const made = element('tr');
        if (line.rev != null) { made.className = /del/.test(kinds.get(line.rev) || '') ? 'gone' : 'come'; made.dataset.change = gesture.get(line.rev); }
        const found = line.cells.map(cell => {
          const spot = element(line.header || (index === 0 && !source.tables[table].rows.some(other => other.header)) ? 'th' : 'td');
          if (cell.cols && cell.cols > 1) spot.colSpan = cell.cols; if (cell.rows && cell.rows > 1) spot.rowSpan = cell.rows;
          if (cell.rows !== 0) made.append(spot);
          return spot;
        });
        sheet.append(made); return found;
      });
      grids.set(table, cells);
    }
    return cells[row]?.[column] || null;
  }

  function line(paragraph: Paragraph): HTMLElement | null {
    const live = paragraph.segments.some(piece => piece.text.trim() || piece.media || piece.latex);
    if (!live) return null;
    const level = paragraph.heading;
    const made = element((level == null ? 'p' : level === 0 ? 'h1' : `h${Math.min(5, level + 1)}`) as 'p');
    made.id = paragraph.id; made.dataset.p = paragraph.id;
    if (paragraph.legend) made.classList.add('legend');
    if (paragraph.deleted) made.classList.add('gone');
    if (paragraph.align === 'center' && level == null && !paragraph.legend) made.classList.add('middle');
    if (paragraph.label) {
      if (level == null) { made.classList.add('item'); made.style.setProperty('--level', String(paragraph.level || 0)); }
      made.append(element('span', 'number', paragraph.label + (level == null ? '' : ' ')));
    }
    let at = 0, holder: HTMLElement | null = null;
    for (const piece of paragraph.segments) {
      const start = at; if (!gone(piece)) at += piece.text.length;
      const node = show(piece, paragraph.id);
      if (!gone(piece)) for (const target of [node.object || node.text].filter(Boolean)) setOrigin(target!, start, at, !node.object);
      const change = piece.rev && piece.change != null ? gesture.get(piece.change) ?? String(piece.change) : null;
      if (change == null) { holder = null; made.append(node.shell); continue; }
      const name = gone(piece) ? 'DEL' : 'INS';
      if (!holder || holder.nodeName !== name || holder.dataset.change !== change) { holder = element(name === 'DEL' ? 'del' : 'ins'); holder.dataset.change = change; made.append(holder); }
      holder.append(node.shell);
    }
    if (paragraph.markChange != null) {
      const removed = /del/.test(kinds.get(paragraph.markChange) || ''), mark = element(removed ? 'del' : 'ins', 'mark', '¶');
      mark.dataset.change = gesture.get(paragraph.markChange) ?? String(paragraph.markChange); made.append(mark);
    }
    return made;
  }

  function show(piece: Piece, paragraph: string): {shell: HTMLElement | Text; text?: Text; object?: HTMLElement} {
    if (piece.media) {
      const holder = element('span', 'media'); if (piece.width && piece.height) { holder.style.aspectRatio = `${piece.width} / ${piece.height}`; holder.style.maxWidth = `${Math.max(120, piece.width)}px`; }
      if (piece.alt) holder.dataset.alt = piece.alt;
      if (piece.crop) holder.dataset.crop = piece.crop.join(',');
      picture(holder, paragraph, piece.media); return {shell: holder, object: holder};
    }
    if (piece.latex) {
      const made = formula(piece.latex + (piece.display && piece.tag ? `\tag{${piece.tag.replace(/[()]/g, '')}}` : ''), !!piece.display, {}, 'span');
      if (made.classList.contains('raw')) made.textContent = piece.text;
      return {shell: made, object: made};
    }
    if (piece.number != null) {
      const call = element('sup', 'note', String(piece.number));
      const note = [...calls.values()].find(note => note.number === piece.number && (!piece.label || piece.label.toLowerCase().includes(note.kind.slice(0, 3).toLowerCase()))) || [...calls.values()].find(note => note.number === piece.number);
      if (note) { const body = element('span'); body.textContent = note.paragraphs.map(line => line.segments.filter(part => !gone(part)).map(part => part.text).join('')).join('\n').trim(); notes.set(call, body); }
      return {shell: call, object: call};
    }
    if (piece.kind === 'break') { const made = element('br'); return {shell: made, object: made}; }
    if (piece.kind === 'object' && !piece.text.replace(/[\ufffc\ufffd]/g, '').trim()) { const made = element('span', 'absent', piece.label || 'objet'); return {shell: made, object: made}; }
    const text = document.createTextNode(piece.kind === 'tab' ? '\t' : piece.text);
    let shell: HTMLElement | Text = text;
    const wrap = (made: HTMLElement) => { made.append(shell); shell = made; };
    if (piece.kind === 'tab') wrap(element('span', 'tab'));
    if (piece.b) wrap(element('strong')); else if (piece.b === false) wrap(element('span', 'light'));
    if (piece.i) wrap(element('em')); else if (piece.i === false) wrap(element('span', 'upright'));
    if (piece.u) wrap(element('u')); if (piece.strike) wrap(element('s')); if (piece.sup) wrap(element('sup')); if (piece.sub) wrap(element('sub'));
    if (piece.cite) wrap(element('span', 'rf'));
    if (piece.link) { const link = element('a'); if (piece.link.startsWith('#')) link.className = 'rf'; else link.href = piece.link; wrap(link); }
    if (piece.color && piece.color !== 'auto' && vivid(piece.color)) { const made = element('span', 'ink'); made.style.setProperty('--own', `#${piece.color}`); wrap(made); }
    if (piece.highlight && INKS[piece.highlight]) { const made = element('span', 'pen'); made.style.setProperty('--own', INKS[piece.highlight]); wrap(made); }
    const open = (piece.comments || []).filter(id => !closed.has(id)).map(thread);
    if (open.length) { const made = element('span', 'cm'); made.dataset.comment = [...new Set(open)].join(' '); wrap(made); }
    return {shell, text};
  }
  return {root, outline, title: outline[0]?.title};
}

/** Black, grey and white are the theme's; red ink means something. */
function vivid(color: string): boolean {
  const [r, g, b] = [0, 2, 4].map(at => parseInt(color.slice(at, at + 2), 16));
  return Math.max(r, g, b) - Math.min(r, g, b) > 60;
}
