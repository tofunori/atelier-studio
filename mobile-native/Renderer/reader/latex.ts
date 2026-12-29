import {formula} from './math.ts';
import {align, element, setOrigin, together} from './origin.ts';

export interface Heading {id: string; title: string; level: number}
export interface Page {root: HTMLElement; outline: Heading[]; title?: string}
export interface Host {
  /** Asks the app for a picture of the project; it lands in the element. */
  picture(target: HTMLElement, path: string): void;
  /** Authors and year of an article, by its key. */
  article?(key: string): {authors: string; year: string} | undefined;
}

type Mark = {number: string; kind: string; id: string};
interface Shared {
  host: Host; macros: Record<string, string>; words: Map<string, {body: string; count: number}>;
  marks: Map<string, Mark>; pending: {node: HTMLElement; keys: string[]; style: string}[];
  outline: Heading[]; notes: number; counts: Record<string, number>; section: number[]; chapters: boolean; appendix: boolean;
  serial: number; title: string; author: string; date: string; english: boolean; depth: number;
}

const MATH = new Set(['equation', 'align', 'gather', 'multline', 'eqnarray', 'displaymath', 'math', 'flalign', 'alignat', 'dmath']);
const FLOATS: Record<string, string> = {figure: 'figure', wrapfigure: 'figure', sidewaysfigure: 'figure', table: 'table', sidewaystable: 'table', wraptable: 'table'};
const GRIDS = new Set(['tabular', 'tabularx', 'longtable', 'tabulary', 'xltabular', 'tblr']);
const LISTS = new Set(['itemize', 'enumerate', 'description', 'compactitem', 'compactenum']);
const LITERAL = new Set(['verbatim', 'lstlisting', 'minted', 'Verbatim']);
const HEADINGS: Record<string, number> = {part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6};
const STYLES: Record<string, string> = {textbf: 'strong', emph: 'em', textit: 'em', textsl: 'em', texttt: 'code', textsuperscript: 'sup', textsubscript: 'sub', underline: 'u', uline: 'u', textsc: 'span.sc', enquote: 'q'};
const SWITCHES: Record<string, string> = {bf: 'strong', bfseries: 'strong', it: 'em', itshape: 'em', em: 'em', sl: 'em', tt: 'code', ttfamily: 'code', scshape: 'span.sc'};
const PLAIN = new Set(['textrm', 'textsf', 'textnormal', 'textup', 'textmd', 'mbox', 'hbox', 'makebox', 'text', 'protect', 'ensuremath', 'fbox', 'centerline', 'foreignlanguage', 'acknowledgments', 'keywords']);
/** Commands that lay out the page, with how many arguments they swallow. */
const LAYOUT: Record<string, number> = {
  vspace: 1, hspace: 1, setlength: 2, addtolength: 2, setcounter: 2, addtocounter: 2, pagestyle: 1, thispagestyle: 1, bibliographystyle: 1, bibliography: 1,
  addcontentsline: 3, newcommand: 2, renewcommand: 2, providecommand: 2, DeclareMathOperator: 2, hypersetup: 1, usepackage: 1, documentclass: 1, graphicspath: 1,
  title: 1, author: 1, date: 1, color: 1, definecolor: 3, captionsetup: 1, pagenumbering: 1, markboth: 2, markright: 1, includeonly: 1, nocite: 1, printbibliography: 0,
  renewenvironment: 3, newenvironment: 3, raisebox: 1, resizebox: 2, scalebox: 1, rowcolor: 1, cellcolor: 1, arraystretch: 0, linespread: 1, selectlanguage: 1, newtheorem: 2,
  cmidrule: 1, cline: 1, addlinespace: 0, index: 1, glsresetall: 0, sisetup: 1, input: 1, include: 1, subfile: 1, fontsize: 2, rule: 2, phantom: 1,
};
const SIGNS: Record<string, string> = {
  '%': '%', '&': '&', '_': '_', '#': '#', '$': '$', '{': '{', '}': '}', ',': '\u202f', ';': '\u2005', ':': '\u2005', ' ': ' ', '/': '', '-': '\u00ad', '@': '', '!': '',
  oe: 'œ', OE: 'Œ', ae: 'æ', AE: 'Æ', o: 'ø', O: 'Ø', aa: 'å', AA: 'Å', ss: 'ß', l: 'ł', L: 'Ł', i: 'ı', ldots: '…', dots: '…', textellipsis: '…', textendash: '–', textemdash: '—',
  textdegree: '°', degree: '°', textquoteright: '’', textquoteleft: '‘', textquotedblleft: '“', textquotedblright: '”', guillemotleft: '«', guillemotright: '»', og: '« ', fg: ' »',
  S: '§', P: '¶', copyright: '©', textregistered: '®', texttrademark: '™', pounds: '£', euro: '€', textmu: 'µ', textasciitilde: '~', textbackslash: '\\', textunderscore: '_', textbar: '|',
  textless: '<', textgreater: '>', quad: '\u2003', qquad: '\u2003\u2003', LaTeX: 'LaTeX', TeX: 'TeX', textpm: '±', texttimes: '×', slash: '/', nobreakspace: '\u00a0', thinspace: '\u202f', space: ' ', textperiodcentered: '·', textbullet: '•', no: 'nᵒ', ier: 'ᵉʳ', ieme: 'ᵉ', up: '',
};
const ACCENTS: Record<string, string> = {"'": '\u0301', '`': '\u0300', '^': '\u0302', '"': '\u0308', '~': '\u0303', '=': '\u0304', '.': '\u0307', c: '\u0327', v: '\u030c', u: '\u0306', H: '\u030b', k: '\u0328', r: '\u030a', d: '\u0323', b: '\u0331'};
const UNITS: Record<string, string> = {
  percent: '%', degree: '°', degreeCelsius: '°C', celsius: '°C', kelvin: 'K', metre: 'm', meter: 'm', kilometre: 'km', kilometer: 'km', gram: 'g', kilogram: 'kg', second: 's', hour: 'h', day: 'd', year: 'a', watt: 'W', joule: 'J', pascal: 'Pa', micro: 'µ', milli: 'm', kilo: 'k',
  mega: 'M', giga: 'G', centi: 'c', nano: 'n', hecto: 'h', square: '²', cubic: '³', squared: '²', cubed: '³', per: '/', litre: 'L', liter: 'L', tonne: 't', hectare: 'ha', mol: 'mol', mole: 'mol', hertz: 'Hz', newton: 'N', minute: 'min', arcminute: '′', arcsecond: '″', bar: 'bar', tothe: '^',
};

/** Reads LaTeX for the eye: headings, paragraphs, figures, tables, equations,
 * references. What only lays out the printed page is left to the PDF. */
export function latex(source: string, host: Host): Page {
  const opening = source.indexOf('\\begin{document}');
  const closing = source.indexOf('\\end{document}', Math.max(0, opening));
  const head = opening < 0 ? '' : source.slice(0, opening);
  const shared: Shared = {
    host, macros: {}, words: new Map(), marks: new Map(), pending: [], outline: [], notes: 0, counts: {}, section: [], chapters: /\\chapter\b/.test(source), appendix: false,
    serial: 0, title: '', author: '', date: '', english: !/\bfrench\b|\bfrancais\b/i.test(head) && !/[éèàçù]/.test(source.slice(Math.max(0, opening)).slice(0, 6000)), depth: 0,
  };
  definitions(head, shared);
  const root = element('div', 'doc');
  const reader = new Reader(source, shared);
  const start = opening < 0 ? 0 : opening + 16;
  reader.walk(start, closing < 0 ? source.length : closing, new Sink(root, true));
  settle(shared);
  for (const paragraph of root.querySelectorAll('p')) if (!paragraph.textContent!.trim() && !paragraph.querySelector('.katex,img,.media')) paragraph.remove();
  return {root, outline: shared.outline, title: shared.title};
}

/** A few words removed from the text, shown where they were. */
export function fragment(text: string, host: Host): Node {
  const holder = element('span');
  const shared: Shared = {host, macros: {}, words: new Map(), marks: new Map(), pending: [], outline: [], notes: 0, counts: {}, section: [], chapters: false, appendix: false, serial: 0, title: '', author: '', date: '', english: false, depth: 1};
  new Reader(text, shared, null).walk(0, text.length, new Sink(holder, false));
  settle(shared);
  const found = document.createDocumentFragment();
  found.append(...holder.childNodes);
  return found;
}

function definitions(head: string, shared: Shared) {
  const reader = new Reader(head, shared);
  const pattern = /\\(newcommand|renewcommand|providecommand|DeclareMathOperator|def|title|author|date)\*?/g;
  for (let match; (match = pattern.exec(head));) {
    const lineStart = head.lastIndexOf('\n', match.index) + 1;
    if (/(^|[^\\])%/.test(head.slice(lineStart, match.index))) continue;
    let at = pattern.lastIndex;
    if (['title', 'author', 'date'].includes(match[1])) {
      at = reader.options(at);
      const body = reader.group(at);
      if (body) (shared as any)[match[1]] = head.slice(body.start, body.end);
      continue;
    }
    const name = /^\s*\{?\s*\\([a-zA-Z@]+)\s*\}?/.exec(head.slice(at));
    if (!name) continue;
    at += name[0].length;
    const count = /^\s*\[(\d)\](?:\s*\[[^\]]*\])?/.exec(head.slice(at));
    if (count) at += count[0].length;
    const body = reader.group(at);
    if (!body) continue;
    const text = head.slice(body.start, body.end);
    shared.macros['\\' + name[1]] = match[1] === 'DeclareMathOperator' ? `\\operatorname{${text}}` : text;
    if (match[1] !== 'DeclareMathOperator') shared.words.set(name[1], {body: text, count: count ? Number(count[1]) : 0});
  }
}

function settle(shared: Shared) {
  for (const {node, keys, style} of shared.pending) {
    const found = keys.map(key => shared.marks.get(key));
    if (style === 'cite') continue;
    node.textContent = keys.map((key, index) => {
      const mark = found[index];
      if (!mark) return '?';
      if (style === 'eq') return `(${mark.number})`;
      return style === 'named' ? `${kindName(mark.kind, shared.english)} ${mark.number}` : mark.number;
    }).join(', ');
    if (found[0]) (node as HTMLAnchorElement).dataset.go = found[0]!.id;
  }
}
const kindName = (kind: string, english: boolean) => (english
  ? {figure: 'figure', table: 'table', equation: 'equation', section: 'section'} as Record<string, string>
  : {figure: 'figure', table: 'tableau', equation: 'équation', section: 'section'} as Record<string, string>)[kind] || '';

/** Where rendered nodes go: a page that opens paragraphs by itself, or a line. */
class Sink {
  open: HTMLElement | null = null;
  target: Mark | null = null;
  constructor(readonly holder: HTMLElement, readonly blocks: boolean) {}
  line(): HTMLElement {
    if (!this.blocks) return this.holder;
    if (!this.open) { this.open = element('p'); this.holder.append(this.open); }
    return this.open;
  }
  pause() { this.open = null; }
  block(node: HTMLElement) {
    if (this.blocks) { this.pause(); this.holder.append(node); } else this.holder.append(node);
  }
  get empty() { return this.blocks ? !this.open || !this.open.textContent!.trim() : !this.holder.textContent!.trim(); }
}

class Reader {
  /** `origin`: null for words that are no longer in the text, or the place of
   * the macro they come from; undefined when `source` is the text itself. */
  constructor(readonly source: string, readonly shared: Shared, readonly origin?: {start: number; end: number} | null) {}

  private place<T extends Node>(node: T, start: number, end: number, exact = false): T {
    if (this.origin === undefined) setOrigin(node, start, end, exact);
    else if (this.origin) setOrigin(node, this.origin.start, this.origin.end);
    return node;
  }
  private text(sink: Sink, start: number, end: number) {
    if (end <= start) return;
    const value = this.source.slice(start, end);
    if (sink.empty && !value.trim()) return;
    sink.line().append(this.place(document.createTextNode(together(value)), start, end, true));
  }
  private sign(sink: Sink, value: string, start: number, end: number) {
    if (value) sink.line().append(this.place(document.createTextNode(value), start, end));
  }

  /** The braces that open at `at`, after spaces. */
  group(at: number): {start: number; end: number; next: number} | null {
    const s = this.source;
    while (/\s/.test(s[at] || '') && !/^\s*\n\s*\n/.test(s.slice(at, at + 40))) at++;
    if (s[at] !== '{') return null;
    for (let i = at + 1, depth = 1; i < s.length; i++) {
      if (s[i] === '\\') { i++; continue; }
      if (s[i] === '%') { while (i < s.length && s[i] !== '\n') i++; continue; }
      if (s[i] === '{') depth++;
      else if (s[i] === '}' && --depth === 0) return {start: at + 1, end: i, next: i + 1};
    }
    return null;
  }
  options(at: number): number {
    for (;;) {
      const match = /^\s*\[/.exec(this.source.slice(at, at + 20));
      if (!match) return at;
      let depth = 0, i = at + match[0].length - 1;
      for (; i < this.source.length; i++) {
        if (this.source[i] === '\\') { i++; continue; }
        if (this.source[i] === '[' || this.source[i] === '{') depth++;
        if (this.source[i] === ']' || this.source[i] === '}') { if (--depth === 0) break; }
      }
      at = i + 1;
    }
  }
  private closing(name: string, from: number, limit: number): {start: number; next: number} {
    const pattern = new RegExp(`\\\\(begin|end)\\{${name.replace(/\*/g, '\\*')}\\}`, 'g');
    pattern.lastIndex = from;
    for (let match, depth = 1; (match = pattern.exec(this.source)) && match.index < limit;) {
      depth += match[1] === 'begin' ? 1 : -1;
      if (!depth) return {start: match.index, next: pattern.lastIndex};
    }
    return {start: limit, next: limit};
  }

  walk(i: number, end: number, sink: Sink) {
    const s = this.source;
    let from = i;
    const flush = (to: number) => { this.text(sink, from, to); };
    while (i < end) {
      const c = s[i];
      if (c === '\n') {
        const gap = /^\n[ \t]*\n\s*/.exec(s.slice(i, i + 400));
        if (gap) {
          flush(i); i = Math.min(end, i + gap[0].length); from = i;
          if (sink.blocks) sink.pause(); else sink.line().append(' ');
          continue;
        }
        i++; continue;
      }
      if (c === '%') {
        flush(i);
        const stop = s.indexOf('\n', i);
        i = stop < 0 || stop > end ? end : stop + 1;
        while (i < end && (s[i] === ' ' || s[i] === '\t')) i++;
        from = i; continue;
      }
      if (c === '$') { flush(i); i = this.dollars(i, end, sink); from = i; continue; }
      if (c === '~') { flush(i); this.sign(sink, '\u00a0', i, i + 1); from = ++i; continue; }
      if (c === '-' && s[i + 1] === '-') {
        flush(i); const long = s[i + 2] === '-';
        this.sign(sink, long ? '—' : '–', i, i + (long ? 3 : 2)); i += long ? 3 : 2; from = i; continue;
      }
      if ((c === '`' && s[i + 1] === '`') || (c === "'" && s[i + 1] === "'")) { flush(i); this.sign(sink, c === '`' ? '“' : '”', i, i + 2); i += 2; from = i; continue; }
      if (c === '`' || c === "'") { flush(i); this.sign(sink, c === '`' ? '‘' : '’', i, i + 1); from = ++i; continue; }
      if ((c === '<' && s[i + 1] === '<') || (c === '>' && s[i + 1] === '>')) {
        flush(i); i += 2;
        if (c === '<') { while (s[i] === ' ' || s[i] === '~') i++; this.sign(sink, '«\u00a0', i - 2, i); } else this.sign(sink, '\u00a0»', i - 2, i);
        from = i; continue;
      }
      if (c === '{') {
        flush(i);
        const body = this.group(i);
        if (!body || body.end > end) { from = ++i; continue; }
        this.styled(body.start, body.end, sink); i = body.next; from = i; continue;
      }
      if (c === '}') { flush(i); from = ++i; continue; }
      if (c === '\\') { flush(i); i = this.command(i, end, sink); from = i; continue; }
      i++;
    }
    flush(end);
  }

  /** A group may start with a switch such as \bf: it holds until the end. */
  private styled(start: number, end: number, sink: Sink) {
    const match = /^\s*\\([a-zA-Z]+)\s*/.exec(this.source.slice(start, end));
    const style = match && SWITCHES[match[1]];
    if (!style) { this.walk(start, end, sink); return; }
    const holder = this.wrap(style);
    sink.line().append(holder);
    this.walk(start + match![0].length, end, new Sink(holder, false));
  }
  private wrap(style: string): HTMLElement {
    const [name, className] = style.split('.');
    return element(name as 'span', className || '');
  }

  private dollars(at: number, end: number, sink: Sink): number {
    const s = this.source, double = s[at + 1] === '$', mark = double ? '$$' : '$';
    let i = at + mark.length;
    for (; i < end; i++) {
      if (s[i] === '\\') { i++; continue; }
      if (s.startsWith(mark, i)) break;
    }
    if (i >= end) { this.text(sink, at, end); return end; }
    this.formula(s.slice(at + mark.length, i), at, i + mark.length, double, sink);
    return i + mark.length;
  }
  private formula(body: string, start: number, end: number, display: boolean, sink: Sink): HTMLElement {
    body = body.replace(/(^|[^\\])%[^\n]*\n?/g, '$1').replace(/\\label\{[^{}]*\}/g, '');
    const node = this.place(formula(body, display, this.shared.macros), start, end);
    if (display) sink.block(node); else sink.line().append(node);
    return node;
  }

  private command(at: number, end: number, sink: Sink): number {
    const s = this.source;
    const name = /^\\([a-zA-Z@]+)\*?/.exec(s.slice(at, at + 60));
    if (!name) {
      const sign = s[at + 1] || '';
      if (sign === '(' || sign === '[') {
        const close = s.indexOf(sign === '(' ? '\\)' : '\\]', at + 2);
        if (close < 0 || close >= end) return at + 2;
        this.formula(s.slice(at + 2, close), at, close + 2, sign === '[', sink);
        return close + 2;
      }
      if (sign === '\\') {
        const next = this.options(at + 2);
        if (!sink.empty) sink.line().append(this.place(element('br'), at, next));
        return next;
      }
      if (ACCENTS[sign]) return this.accent(sign, at, at + 2, sink);
      this.sign(sink, SIGNS[sign] ?? sign, at, at + 2);
      return at + 2;
    }
    const word = name[1], star = name[0].endsWith('*');
    let next = at + name[0].length;
    if (word === 'begin') return this.environment(at, next, end, sink);
    if (word === 'end') return this.group(next)?.next ?? next;
    if (word in HEADINGS) return this.heading(word, star, at, next, sink);
    if (word === 'item') { sink.pause(); return next; }
    if (word === 'par') { sink.pause(); return next; }
    if (word === 'appendix') { this.shared.appendix = true; this.shared.section = []; return next; }
    if (word === 'maketitle') { this.front(sink); return next; }
    if (word === 'title' || word === 'author' || word === 'date') {
      const body = this.group(this.options(next));
      if (body) { (this.shared as any)[word] = s.slice(body.start, body.end); return body.next; }
      return next;
    }
    if (word === 'verb') {
      const mark = s[next], stop = s.indexOf(mark, next + 1);
      if (stop < 0) return next;
      const code = element('code'); code.append(this.place(document.createTextNode(s.slice(next + 1, stop)), next + 1, stop, true));
      sink.line().append(code); return stop + 1;
    }
    if (word === 'label') {
      const body = this.group(next);
      if (body && sink.target) this.shared.marks.set(s.slice(body.start, body.end), sink.target);
      return body?.next ?? next;
    }
    if (/^(ref|eqref|autoref|cref|Cref|pageref|vref|nameref|labelcref)$/.test(word)) {
      const body = this.group(next);
      if (!body) return next;
      const link = element('a', 'rf');
      this.shared.pending.push({node: link, keys: s.slice(body.start, body.end).split(',').map(key => key.trim()), style: word === 'eqref' ? 'eq' : /^(autoref|cref|Cref|vref)$/.test(word) ? 'named' : 'number'});
      sink.line().append(this.place(link, at, body.next));
      return body.next;
    }
    if (/^([Cc]ite\w*|[a-z]*cite[a-z]*)$/.test(word) && word !== 'nocite') return this.citation(word, at, next, sink);
    if (word === 'footnote' || word === 'footnotetext' || word === 'thanks') {
      const body = this.group(this.options(next));
      if (!body) return next;
      const call = element('sup', 'note', String(++this.shared.notes)), content = element('span');
      new Reader(s, this.shared, this.origin).walk(body.start, body.end, new Sink(content, false));
      call.dataset.note = String(this.shared.notes);
      notes.set(call, content);
      sink.line().append(this.place(call, at, body.next));
      return body.next;
    }
    if (word === 'includegraphics') {
      const opening = this.options(next), body = this.group(opening);
      if (!body) return next;
      const holder = element('div', 'media');
      this.shared.host.picture(holder, s.slice(body.start, body.end).trim());
      sink.block(this.place(holder, at, body.next));
      return body.next;
    }
    if (word === 'input' || word === 'include' || word === 'subfile') {
      const body = this.group(next);
      if (!body) return next;
      const path = s.slice(body.start, body.end).trim();
      const link = element('button', 'file'); link.dataset.file = /\.\w+$/.test(path) ? path : `${path}.tex`;
      link.textContent = path.split('/').pop()!.replace(/\.tex$/, '');
      sink.block(link); return body.next;
    }
    if (word === 'href' || word === 'url' || word === 'nolinkurl') {
      const target = this.group(next); if (!target) return next;
      const shown = word === 'href' ? this.group(target.next) : target;
      const link = element('a'); link.href = s.slice(target.start, target.end).replace(/\\([%#&_])/g, '$1');
      if (shown && word === 'href') this.walk(shown.start, shown.end, new Sink(link, false));
      else link.append(this.place(document.createTextNode(s.slice(target.start, target.end)), target.start, target.end, true));
      sink.line().append(link); return (shown || target).next;
    }
    if (/^(SI|qty|num|si|unit|SIrange|qtyrange|numrange|ang)$/.test(word)) return this.quantity(word, at, this.options(next), sink);
    if (word === 'added' || word === 'deleted' || word === 'replaced') {
      let body = this.group(this.options(next)); if (!body) return next;
      const holder = element(word === 'deleted' ? 'del' : 'ins', 'theirs');
      this.walk(body.start, body.end, new Sink(holder, false)); sink.line().append(holder);
      if (word === 'replaced') { const old = this.group(body.next); if (old) { const gone = element('del', 'theirs'); this.walk(old.start, old.end, new Sink(gone, false)); sink.line().insertBefore(gone, holder); body = old; } }
      return body.next;
    }
    if (word === 'todo') { const body = this.group(this.options(next)); return body?.next ?? next; }
    if (word === 'textcolor' || word === 'colorbox') {
      const color = this.group(this.options(next)), body = color && this.group(color.next);
      if (!body) return next;
      this.walk(body.start, body.end, sink); return body.next;
    }
    if (STYLES[word]) {
      const body = this.group(next); if (!body) return next;
      const holder = this.wrap(STYLES[word]); sink.line().append(holder);
      this.walk(body.start, body.end, new Sink(holder, false)); return body.next;
    }
    if (word === 'multicolumn' || word === 'multirow') {
      let argument = this.group(next); argument = argument && this.group(this.options(argument.next)); argument = argument && this.group(this.options(argument.next));
      if (!argument) return next;
      this.walk(argument.start, argument.end, sink); return argument.next;
    }
    if (word === 'caption' || word === 'captionof' || word === 'subcaption') {
      let body = this.group(this.options(next)); if (body && word === 'captionof') body = this.group(this.options(body.next));
      if (!body) return next;
      const line = element('p', 'legend');
      if (sink.target && word === 'caption') { const label = element('b', '', `${capital(kindName(sink.target.kind, this.shared.english))} ${sink.target.number}. `); line.append(label); }
      this.walk(body.start, body.end, new Sink(line, false)); sink.block(line); return body.next;
    }
    if (word.length === 1 && ACCENTS[word] && /^\s*[{a-zA-Z\\]/.test(s.slice(next, next + 4)) && !SIGNS[word]) return this.accent(word, at, next, sink);
    const own = this.shared.words.get(word);
    if (own && this.shared.depth < 6) return this.expand(own, at, next, sink);
    if (word in SIGNS) {
      this.sign(sink, SIGNS[word], at, next);
      const empty = /^\{\}/.exec(s.slice(next, next + 2));
      if (empty) return next + 2;
      while (s[next] === ' ') next++;
      return next;
    }
    if (word in LAYOUT) {
      for (let count = LAYOUT[word]; count > 0; count--) {
        next = this.options(next);
        const body = this.group(next);
        if (body) next = body.next; else { const bare = /^\s*\\[a-zA-Z@]+/.exec(s.slice(next, next + 60)); if (bare) next += bare[0].length; }
      }
      return this.options(next);
    }
    if (word in SWITCHES || word === 'gls' || word === 'acrshort' || PLAIN.has(word)) {
      if (word in SWITCHES) { while (s[next] === ' ') next++; return next; }
      let body = this.group(this.options(next)); if (body && word === 'foreignlanguage') body = this.group(body.next) || body;
      if (!body) return next;
      this.walk(body.start, body.end, sink); return body.next;
    }
    // Unknown: its last argument is most often what it shows.
    const opening = this.options(next); let body = this.group(opening);
    if (!body || s[opening] !== '{') { while (s[next] === ' ') next++; return next; }
    this.walk(body.start, body.end, sink);
    return body.next;
  }

  private expand(own: {body: string; count: number}, at: number, next: number, sink: Sink): number {
    let text = own.body;
    const given: string[] = [];
    for (let index = 0; index < own.count; index++) {
      const body = this.group(next); if (!body) break;
      given.push(this.source.slice(body.start, body.end)); next = body.next;
    }
    text = text.replace(/#(\d)/g, (_, index) => given[Number(index) - 1] ?? '');
    if (/^\{\}/.test(this.source.slice(next, next + 2))) next += 2;
    this.shared.depth++;
    new Reader(text, this.shared, this.origin === undefined ? {start: at, end: next} : this.origin).walk(0, text.length, new Sink(sink.line(), false));
    this.shared.depth--;
    return next;
  }
  private accent(sign: string, at: number, next: number, sink: Sink): number {
    const s = this.source, match = /^\s*(?:\{\s*(\\?[a-zA-Z])\s*\}|(\\?[a-zA-Z]))/.exec(s.slice(next, next + 12));
    if (!match) { if (sign === '~' || sign === '^') this.sign(sink, sign, at, next); return next; }
    const letter = (match[1] || match[2]).replace('\\', '');
    this.sign(sink, (letter + ACCENTS[sign]).normalize('NFC'), at, next + match[0].length);
    return next + match[0].length;
  }
  private quantity(word: string, at: number, next: number, sink: Sink): number {
    const unit = (text: string) => {
      const parts = text.replace(/\\([a-zA-Z]+)/g, (_, name) => ' ' + (UNITS[name] ?? name) + ' ').replace(/[{}~.]/g, ' ').trim().split(/\s+/);
      let shown = '', prefix = '';
      for (const part of parts) {
        if (/^[µmkMGcnh]$/.test(part) && part !== 'm' && part !== 'h') { prefix = part; continue; }
        if (part === '/') { shown += '/'; continue; }
        if (/^[²³]$/.test(part)) { shown += part; continue; }
        shown += (shown && !shown.endsWith('/') ? ' ' : '') + prefix + part; prefix = '';
      }
      return shown.replace(/\^(-?\d)/g, (_, digits) => [...digits].map(digit => '⁻⁰¹²³⁴⁵⁶⁷⁸⁹'['-0123456789'.indexOf(digit)]).join('')).replace(/ °(?!C)/g, '°');
    };
    const number = (text: string) => text.trim().replace(/^-/, '−').replace(/\s*\+-\s*|\\pm/g, ' ± ').replace(/e(-?\d+)/i, (_, power) => ' × 10' + [...power].map((digit: string) => '⁻⁰¹²³⁴⁵⁶⁷⁸⁹'['-0123456789'.indexOf(digit)]).join('')).replace(/\\,|~/g, '\u202f');
    const first = this.group(next); if (!first) return next;
    const values = [first];
    for (let more = word === 'SI' || word === 'qty' ? 1 : /range/.test(word) ? (word === 'numrange' ? 1 : 2) : 0; more > 0; more--) {
      const body = this.group(this.options(values[values.length - 1].next)); if (body) values.push(body);
    }
    const raw = values.map(value => this.source.slice(value.start, value.end));
    const joint = (value: string) => (/^[°′″]$/.test(value) ? '' : '\u202f') + value;
    const shown = word === 'num' ? number(raw[0]) : word === 'ang' ? number(raw[0].split(';')[0]) + '°' : word === 'si' || word === 'unit' ? unit(raw[0])
      : word === 'numrange' ? `${number(raw[0])} – ${number(raw[1] || '')}` : /range/.test(word) ? `${number(raw[0])} – ${number(raw[1] || '')}${joint(unit(raw[2] || ''))}` : `${number(raw[0])}${joint(unit(raw[1] || ''))}`;
    const last = values[values.length - 1].next;
    this.sign(sink, shown, at, last);
    return last;
  }

  private citation(word: string, at: number, next: number, sink: Sink): number {
    const s = this.source, notesFound: string[] = [];
    for (let match; (match = /^\s*\[([^\]]*)\]/.exec(s.slice(next, next + 300)));) { notesFound.push(match[1]); next += match[0].length; }
    const body = this.group(next); if (!body) return next;
    const keys = s.slice(body.start, body.end).split(',').map(key => key.trim()).filter(Boolean);
    const inside = !/^(citet|textcite|Citet|citeauthor|citeyear|Textcite|cite[A-Z])/.test(word);
    const shown = keys.map(key => {
      const known = this.shared.host.article?.(key) || guess(key);
      if (!known) return key;
      if (word.startsWith('citeauthor')) return known.authors;
      if (word.startsWith('citeyear')) return known.year;
      return inside ? `${known.authors}, ${known.year}` : `${known.authors} (${known.year})`;
    }).join(inside ? '; ' : ', ');
    const plain = (text: string) => text.replace(/~/g, ' ').replace(/\\[a-zA-Z]+\s?|[{}$]/g, '');
    const before = notesFound.length > 1 && notesFound[0] ? plain(notesFound[0]) + ' ' : '', after = notesFound.length ? plain(notesFound[notesFound.length - 1]) : '';
    const link = element('a', 'rf cite', inside && !/^cite(alp|alt)/.test(word) ? `(${before}${shown}${after ? ', ' + after : ''})` : `${shown}${after ? ', ' + after : ''}`);
    link.dataset.cite = keys.join(',');
    sink.line().append(this.place(link, at, body.next));
    return body.next;
  }

  private count(kind: string): string {
    const counts = this.shared.counts;
    counts[kind] = (counts[kind] || 0) + 1;
    return this.shared.chapters && this.shared.section[0] ? `${this.part(0)}.${counts[kind]}` : String(counts[kind]);
  }
  private part(index: number): string {
    const value = this.shared.section[index] || 0;
    return index === 0 && this.shared.appendix ? String.fromCharCode(64 + value) : String(value);
  }
  private heading(word: string, star: boolean, at: number, next: number, sink: Sink): number {
    const body = this.group(this.options(next)); if (!body) return next;
    const level = HEADINGS[word], shared = this.shared;
    const node = element((level >= 5 ? 'h5' : `h${Math.max(2, level + (shared.chapters ? 1 : 0))}`) as 'h2');
    const id = `h${++shared.serial}`; node.id = id;
    let number = '';
    if (!star && level >= 1 && level <= 4) {
      const index = level - (shared.chapters ? 1 : 2);
      if (index >= 0) {
        shared.section = shared.section.slice(0, index + 1); while (shared.section.length <= index) shared.section.push(0);
        shared.section[index]++;
        if (index === 0 && shared.chapters) shared.counts = {};
        number = shared.section.map((_, position) => this.part(position)).join('.');
        if (number) node.append(element('span', 'number', number + ' '));
      }
    }
    this.walk(body.start, body.end, new Sink(node, false));
    sink.block(node);
    sink.target = {number: number || node.textContent!, kind: 'section', id};
    if (level < 5) shared.outline.push({id, title: node.textContent!.replace(/\s+/g, ' ').trim(), level: Math.max(1, level - (shared.chapters ? 0 : 1))});
    return body.next;
  }
  private front(sink: Sink) {
    const {title, author, date} = this.shared;
    if (title) { const node = element('h1'); new Reader(title, this.shared, null).walk(0, title.length, new Sink(node, false)); sink.block(node); this.shared.title = node.textContent!.trim(); }
    if (author) { const node = element('p', 'by'); const text = author.replace(/\s*\\and\b\s*/g, ', ').replace(/\\(thanks|inst|affil\w*)(\[[^\]]*\])?\{[^{}]*\}/g, ''); new Reader(text, this.shared, null).walk(0, text.length, new Sink(node, false)); sink.block(node); }
    if (date && !/^\s*\\today/.test(date)) { const node = element('p', 'by'); new Reader(date, this.shared, null).walk(0, date.length, new Sink(node, false)); sink.block(node); }
    sink.pause();
  }

  private environment(at: number, next: number, end: number, sink: Sink): number {
    const s = this.source, named = this.group(next);
    if (!named) return next;
    const name = s.slice(named.start, named.end), plain = name.replace(/\*$/, '');
    const close = this.closing(name, named.next, end), begin = named.next;
    if (MATH.has(plain)) return this.equation(plain, name.endsWith('*'), at, begin, close, sink);
    if (plain === 'comment' || plain === 'filecontents') return close.next;
    if (LITERAL.has(plain)) {
      const opening = /^(\[[^\]]*\]|\{[^{}]*\})*[ \t]*\n?/.exec(s.slice(begin, close.start))![0].length;
      const pre = element('pre'); pre.append(this.place(document.createTextNode(s.slice(begin + opening, close.start)), begin + opening, close.start, true));
      sink.block(pre); return close.next;
    }
    if (plain === 'tikzpicture' || plain === 'pgfpicture') { sink.block(this.place(element('p', 'absent', this.shared.english ? 'Drawing, visible in the PDF' : 'Dessin, visible dans le PDF'), at, close.next)); return close.next; }
    if (FLOATS[plain]) {
      const kind = FLOATS[plain], node = element('figure'), inner = new Sink(node, true);
      const id = `f${++this.shared.serial}`; node.id = id;
      const body = s.slice(begin, close.start);
      inner.target = {number: /\\caption\b(?!\*)/.test(body) ? this.count(kind) : '', kind, id};
      let from = this.options(begin);
      if (/^wrap/.test(plain)) for (let count = 2; count > 0; count--) { from = this.options(this.group(from)?.next ?? from); }
      this.walk(from, close.start, inner);
      sink.block(node); return close.next;
    }
    if (GRIDS.has(plain)) {
      let from = this.options(begin);
      for (let count = /^(tabularx|tabulary|xltabular)$/.test(plain) || name === 'tabular*' ? 2 : 1; count > 0; count--) from = this.options(this.group(from)?.next ?? from);
      sink.block(this.grid(from, close.start)); return close.next;
    }
    if (LISTS.has(plain)) { sink.block(this.list(plain, this.options(begin), close.start)); return close.next; }
    if (plain === 'thebibliography') { return close.next; }
    if (plain === 'abstract' || plain === 'quote' || plain === 'quotation') {
      const node = element(plain === 'abstract' ? 'section' : 'blockquote', plain === 'abstract' ? 'abstract' : '');
      this.walk(begin, close.start, new Sink(node, true)); sink.block(node); return close.next;
    }
    if (/^(theorem|lemma|definition|proposition|corollary|remark|proof|example)$/.test(plain)) {
      const node = element('section', 'aside'); node.append(element('b', '', capital(plain)));
      this.walk(this.options(begin), close.start, new Sink(node, true)); sink.block(node); return close.next;
    }
    if (/^(minipage|subfigure|multicols|adjustbox|adjustwidth|spacing|subtable|otherlanguage|landscape|center|flushleft|flushright|threeparttable|tablenotes)$/.test(plain)) {
      let from = this.options(begin);
      while (!/^(center|flushleft|flushright|landscape|threeparttable|tablenotes)$/.test(plain) && this.source[from] === '{') { const body = this.group(from); if (!body) break; from = this.options(body.next); }
      sink.pause(); this.walk(from, close.start, sink); sink.pause(); return close.next;
    }
    sink.pause(); this.walk(this.options(begin), close.start, sink); sink.pause();
    return close.next;
  }

  private equation(plain: string, star: boolean, at: number, begin: number, close: {start: number; next: number}, sink: Sink): number {
    const body = this.source.slice(begin, close.start), id = `e${++this.shared.serial}`;
    const mark = (text: string) => {
      const number = this.count('equation');
      for (const match of text.matchAll(/\\label\{([^{}]*)\}/g)) this.shared.marks.set(match[1], {number, kind: 'equation', id});
      return number;
    };
    let shown: string;
    if (plain === 'math') { this.formula(body, at, close.next, false, sink); return close.next; }
    if (plain === 'displaymath' || star) shown = ['align', 'gather', 'multline', 'eqnarray', 'flalign', 'alignat'].includes(plain) ? this.rows(plain, body, null) : body;
    else if (plain === 'equation' || plain === 'dmath') shown = `${body.trim()}\\tag{${mark(body)}}`;
    else if (plain === 'multline') shown = `\\begin{gathered}${body}\\end{gathered}\\tag{${mark(body)}}`;
    else shown = this.rows(plain, body, mark);
    const node = this.formula(shown, at, close.next, true, sink);
    node.id = id;
    return close.next;
  }
  private rows(plain: string, body: string, mark: ((text: string) => string) | null): string {
    const rows: string[] = []; let depth = 0, from = 0;
    if (plain === 'alignat') body = body.replace(/^\s*\{[^{}]*\}/, '');
    for (let i = 0; i < body.length; i++) {
      if (body[i] === '\\') {
        if (/^\\begin\b/.test(body.slice(i, i + 7))) depth++;
        else if (/^\\end\b/.test(body.slice(i, i + 5))) depth--;
        else if (body[i + 1] === '\\' && !depth) { rows.push(body.slice(from, i)); from = i + 2; }
        i++; continue;
      }
      if (body[i] === '{') depth++; else if (body[i] === '}') depth--;
    }
    rows.push(body.slice(from));
    const kept = rows.filter((row, index) => row.trim() || index < rows.length - 1).map(row => {
      const silent = !mark || /\\(nonumber|notag)\b/.test(row);
      const text = row.replace(/\\(nonumber|notag)\b/g, '');
      return silent ? text : `${text}\\tag{${mark!(row)}}`;
    });
    const name = plain === 'gather' || plain === 'multline' ? 'gather*' : 'align*';
    if (plain === 'eqnarray') return `\\begin{align*}${kept.join('\\\\').replace(/&([^&]*)&/g, '&$1')}\\end{align*}`;
    return `\\begin{${name}}${kept.join('\\\\')}\\end{${name}}`;
  }

  private list(plain: string, begin: number, end: number): HTMLElement {
    const node = element(/enum/.test(plain) ? 'ol' : plain === 'description' ? 'ul' : 'ul', plain === 'description' ? 'terms' : '');
    const cuts: number[] = [], s = this.source;
    for (let i = begin, depth = 0; i < end; i++) {
      if (s[i] === '%') { while (i < end && s[i] !== '\n') i++; continue; }
      if (s[i] !== '\\') continue;
      if (s.startsWith('\\begin{', i)) depth++;
      else if (s.startsWith('\\end{', i)) depth--;
      else if (!depth && /^\\item\b/.test(s.slice(i, i + 6))) cuts.push(i);
      i++;
    }
    cuts.forEach((cut, index) => {
      const item = element('li'); let from = cut + 5;
      const named = /^\s*\[/.exec(s.slice(from, from + 10));
      if (named) { const after = this.options(from), term = element('b'); this.walk(from + named[0].length, after - 1, new Sink(term, false)); item.append(term, ' '); from = after; }
      while (/\s/.test(s[from] || '')) from++;
      const inner = new Sink(item, true); this.walk(from, cuts[index + 1] ?? end, inner);
      node.append(item);
    });
    return node;
  }

  private grid(begin: number, end: number): HTMLElement {
    const s = this.source, table = element('table'), holder = element('div', 'grid');
    holder.append(table);
    let row: [number, number][] = [], from = begin, depth = 0, heads = 0;
    const rows: [number, number][][] = [];
    const cut = (to: number, next: number) => { row.push([from, to]); from = next; };
    const finish = () => { if (row.some(([a, b]) => s.slice(a, b).replace(/\\(hline|toprule|midrule|bottomrule|endhead|endfirsthead|endfoot|endlastfoot|cmidrule(\([^)]*\))?\{[^}]*\})/g, '').trim())) rows.push(row); row = []; };
    for (let i = begin; i < end; i++) {
      const c = s[i];
      if (c === '%') { const stop = s.indexOf('\n', i); i = stop < 0 ? end : stop; continue; }
      if (c === '\\') {
        if (s.startsWith('\\begin{', i)) depth++;
        else if (s.startsWith('\\end{', i)) depth--;
        else if (s[i + 1] === '\\' && !depth) { const next = this.options(i + 2); cut(i, next); finish(); i = next - 1; continue; }
        else if (!depth && !heads && rows.length && /^\\(midrule|endhead|endfirsthead)\b/.test(s.slice(i, i + 14))) heads = rows.length;
        i++; continue;
      }
      if (c === '{') depth++; else if (c === '}') depth--;
      if (c === '&' && !depth) cut(i, i + 1);
    }
    cut(end, end); finish();
    if (!heads && rows.length > 1) heads = 1;
    rows.forEach((cells, index) => {
      const line = element('tr');
      for (const [a, b] of cells) {
        const cell = element(index < heads ? 'th' : 'td');
        const wide = /^\s*(?:\\\w+\s*)*\\multicolumn\s*\{(\d+)\}/.exec(s.slice(a, b)); if (wide) cell.colSpan = Number(wide[1]);
        this.walk(a, b, new Sink(cell, false));
        line.append(cell);
      }
      table.append(line);
    });
    align(table);
    return holder;
  }
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** solberg2022 is Solberg, 2022, when the bibliography is not at hand. */
function guess(key: string): {authors: string; year: string} | undefined {
  const match = /^([A-Za-zÀ-ÿ-]{3,}?)(?:_?et_?al|EtAl)?[_:.-]?((?:19|20)\d\d)/.exec(key.split(':').pop()!);
  return match ? {authors: capital(match[1].replace(/[_-]$/, '')), year: match[2]} : undefined;
}
/** The words behind each note call. */
export const notes = new WeakMap<Element, Node>();

/** Authors and years of a .bib file. */
export function bibliography(text: string): Map<string, {authors: string; year: string}> {
  const found = new Map<string, {authors: string; year: string}>();
  for (const entry of text.split(/\n\s*@/)) {
    const key = /^@?\w+\s*\{\s*([^,\s]+)\s*,/.exec(entry); if (!key) continue;
    const field = (name: string) => {
      const start = new RegExp(`[,\\n]\\s*${name}\\s*=\\s*`, 'i').exec(entry); if (!start) return '';
      const rest = entry.slice(start.index + start[0].length), open = rest[0];
      if (open !== '{' && open !== '"') return /^[^,}\n]*/.exec(rest)![0].trim();
      let depth = 0; for (let i = 0; i < rest.length; i++) { if (rest[i] === '{') depth++; else if (rest[i] === '}') { if (--depth === 0 && open === '{') return rest.slice(1, i); } else if (rest[i] === '"' && open === '"' && i && !depth) return rest.slice(1, i); }
      return '';
    };
    const clean = (value: string) => value.replace(/\\["'`^~=.cvuHkr]\s*\{?\\?([a-zA-Z])\}?/g, (whole, letter) => (letter + (ACCENTS[whole[1]] || '')).normalize('NFC')).replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
    const authors = clean(field('author') || field('editor')).split(/\s+and\s+/i).filter(Boolean).map(name => name.includes(',') ? name.split(',')[0].trim() : name.split(' ').pop()!);
    const year = (/\d{4}/.exec(field('year') || field('date')) || [''])[0];
    if (!authors.length || !year) continue;
    found.set(key[1], {authors: authors.length === 1 ? authors[0] : authors.length === 2 ? `${authors[0]} et ${authors[1]}` : `${authors[0]} et al.`, year});
  }
  return found;
}
