interface ReadingNote {id: string; text: string; occurrence: number; occurrences: number; style?: string; ink?: string}
interface ReadingIndex {text: string; starts: [Text, number][]; ends: [Text, number][]}
declare global {
  interface Window {
    webkit?: {messageHandlers?: {chat?: {postMessage(value: unknown): void}}};
    updateMessage(text: string): void;
    setFontSize(size: number): void;
    clearSelection(): void;
    setReadingStyle(font: string, compact: boolean, contrast: boolean, reduced: boolean): void;
    setReadingHighlights(notes: ReadingNote[]): void;
    resumeRendering(): void;
  }
}
import { micromark } from 'micromark';
import { gfm, gfmHtml } from 'micromark-extension-gfm';
import { math, mathHtml } from 'micromark-extension-math';

import hljs from 'highlight.js/lib/common';
import latex from 'highlight.js/lib/languages/latex';
import swift from 'highlight.js/lib/languages/swift';
import r from 'highlight.js/lib/languages/r';
hljs.registerLanguage('latex', latex); hljs.registerLanguage('tex', latex); hljs.registerLanguage('swift', swift); hljs.registerLanguage('r', r);

function normalizeMath(text: string) {
  return text.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g).map(part => {
    if (part.startsWith('`') || part.startsWith('~~~')) return part;
    return part.replace(/\\\[([\s\S]*?)\\\]/g, (_, math) => '\n$$\n' + math + '\n$$\n').replace(/\\\(([\s\S]*?)\\\)/g, (_, math) => '$' + math + '$');
  }).join('');
}

const content = document.getElementById('content');
const send = value => window.webkit?.messageHandlers?.chat?.postMessage(value);
let latest = '', rendered = null;
function paint() {
  if (latest === rendered || !window.getSelection().isCollapsed) return;
  rendered = latest;
  const next = document.createElement('div');
  next.innerHTML = micromark(normalizeMath(latest), {
    extensions: [gfm(), math()],
    htmlExtensions: [gfmHtml(), mathHtml({throwOnError: false, trust: false})],
    allowDangerousHtml: false, allowDangerousProtocol: false,
  });
  for (const pre of next.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    const languageName = (code?.className || '').replace('language-', '');
    if (code && languageName && hljs.getLanguage(languageName)) { code.innerHTML = hljs.highlight(code.textContent, {language: languageName}).value; }
    const bar = document.createElement('div'); bar.className = 'codebar';
    const language = document.createElement('span');
    language.textContent = (code?.className || '').replace('language-', '') || 'Code';
    const copy = document.createElement('button'); copy.textContent = 'Copier';
    bar.append(language, copy); pre.prepend(bar);
  }
  for (const table of next.querySelectorAll('table')) {
    const wrapper = document.createElement('div'); wrapper.className = 'table-scroll';
    table.replaceWith(wrapper); wrapper.append(table);
  }
  reconcile(content, next);
  refreshReadingHighlights();
  reportHeight();
  acknowledgePaint();
}
// Keep existing paragraphs, code blocks and text nodes during a stream.
// Selection already pauses painting; reconciliation avoids remounting the
// unmodified prefix every 60 ms or on the final acknowledgement.
function reconcile(target, source) {
  const incoming = [...source.childNodes];
  for (let index = 0; index < incoming.length; index++) {
    const next = incoming[index], current = target.childNodes[index];
    if (!current) { target.append(next); continue; }
    if (current.nodeType !== next.nodeType || current.nodeName !== next.nodeName) { current.replaceWith(next); continue; }
    if (current.nodeType === Node.TEXT_NODE) {
      if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
    } else if (current.nodeType === Node.ELEMENT_NODE) {
      for (const attribute of [...current.attributes]) if (!next.hasAttribute(attribute.name)) current.removeAttribute(attribute.name);
      for (const attribute of [...next.attributes]) if (current.getAttribute(attribute.name) !== attribute.value) current.setAttribute(attribute.name, attribute.value);
      reconcile(current, next);
    }
  }
  while (target.childNodes.length > incoming.length) target.lastChild.remove();
}
content.addEventListener('click', event => {
  const button = (event.target as Element).closest('.codebar button');
  if (!button) return;
  send({kind:'copy', text:button.closest('pre')?.querySelector('code')?.textContent || ''});
  button.textContent = 'Copié';
  setTimeout(() => { if (button.isConnected) button.textContent = 'Copier'; }, 1500);
});
let scheduled = false;
window.updateMessage = text => {
  latest = text;
  if (!scheduled) { scheduled = true; setTimeout(() => { scheduled = false; paint(); }, 60); }
};
window.setFontSize = size => { document.documentElement.style.setProperty('--body-size', Math.max(12, Math.min(60, size)) + 'px'); reportHeight(); };
window.clearSelection = () => { window.getSelection().removeAllRanges(); paint(); };
document.addEventListener('selectionchange', () => {
  const text = window.getSelection().toString();
  const selection = window.getSelection();
  const detail: {kind: 'selection'; text: string; occurrence?: number; occurrences?: number} = {kind:'selection', text};
  if (text && selection.rangeCount) {
    const selected = selection.getRangeAt(0), index = readingIndex();
    const matches = readingMatches(index, text);
    const occurrence = matches.findIndex(match => {
      const probe = document.createRange();
      probe.setStart(...index.starts[match.start]); probe.setEnd(...index.ends[match.end - 1]);
      return probe.compareBoundaryPoints(Range.START_TO_START, selected) === 0 && probe.compareBoundaryPoints(Range.END_TO_END, selected) === 0;
    });
    if (occurrence >= 0) { detail.occurrence = occurrence; detail.occurrences = matches.length; }
  }
  send(detail);
  if (!text) paint();
});
function reportHeight() { send({kind:'height', height: Math.ceil(content.getBoundingClientRect().height)}); }
new ResizeObserver(reportHeight).observe(content);
document.fonts.ready.then(reportHeight);
send({kind:'ready'});

window.addEventListener('error', () => send({kind:'failure'}));

window.setReadingStyle = (font, compact, contrast, reduced) => {
  content.style.fontFamily = font === 'serif' ? 'Georgia, ui-serif, serif' : '-apple-system, BlinkMacSystemFont, sans-serif';
  content.style.lineHeight = compact ? '1.45' : '1.65';
  content.style.color = contrast ? 'CanvasText' : '';
  document.documentElement.dataset.reducedMotion = reduced ? 'true' : 'false';
  reportHeight();
};

// UTF-16 offsets match Foundation NSRange and DOM Range offsets.
function readingIndex(): ReadingIndex {
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  let node: Text, text = ''; const starts: [Text, number][] = [], ends: [Text, number][] = [];
  while ((node = walker.nextNode() as Text)) {
    for (let offset = 0; offset < node.length; offset++) {
      const unit = node.data[offset], whitespace = /\s/.test(unit);
      if (whitespace && text.endsWith(' ')) { ends[ends.length - 1] = [node, offset + 1]; continue; }
      text += whitespace ? ' ' : unit; starts.push([node, offset]); ends.push([node, offset + 1]);
    }
  }
  return {text, starts, ends};
}
function readingMatches(index, value) {
  const needle = value.replace(/\s+/g, ' ').trim(), matches = [];
  if (!needle) return matches;
  for (let from = 0; from < index.text.length;) {
    const start = index.text.indexOf(needle, from);
    if (start < 0) break;
    matches.push({start, end: start + needle.length}); from = start + needle.length;
  }
  return matches;
}
let readingNotes: ReadingNote[] = [], readingRanges: {id: string; range: Range; style: string; ink: string}[] = [];
function refreshReadingHighlights() {
  readingRanges = [];
  const index = readingIndex();
  for (const note of readingNotes) {
    const matches = readingMatches(index, note.text);
    if (matches.length !== note.occurrences) continue;
    const match = matches[note.occurrence];
    if (!match) continue;
    const range = document.createRange();
    range.setStart(...index.starts[match.start]); range.setEnd(...index.ends[match.end - 1]);
    readingRanges.push({id: note.id, range, style: note.style || "highlight", ink: note.ink || "green"});
  }
  if (window.CSS?.highlights && window.Highlight) {
    // The Mac viewer's six colours (AnnotationInk); a note without colour keeps the legacy green highlight.
    for (const style of ['highlight', 'underline']) for (const ink of ['amber', 'green', 'blue', 'red', 'orange', 'violet']) {
      const key = style === 'highlight' && ink === 'green' ? 'atelier-notes' : `atelier-${style}-${ink}`;
      CSS.highlights.set(key, new Highlight(...readingRanges.filter(item => item.style === style && item.ink === ink).map(item => item.range)));
    }
  }
}
window.setReadingHighlights = notes => { readingNotes = notes; refreshReadingHighlights(); };
content.addEventListener('click', event => {
  if (!window.getSelection().isCollapsed || (event.target as Element).closest('a,button')) return;
  for (const {id, range} of readingRanges) {
    if ([...range.getClientRects()].some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom)) {
      send({kind: 'annotation', id}); return;
    }
  }
  // A touch on plain text: the chat shows what can be done with the message.
  if (!(event.target as Element).closest('.table-scroll')) send({kind: 'tap'});
});

// Acknowledge a foreground repaint only after WebKit has had two paint frames.
let renderedFrame;
function acknowledgePaint() {
  cancelAnimationFrame(renderedFrame);
  renderedFrame = requestAnimationFrame(() => {
    renderedFrame = requestAnimationFrame(() => { reportHeight(); send({kind:'rendered'}); });
  });
}
window.resumeRendering = () => { paint(); acknowledgePaint(); };
