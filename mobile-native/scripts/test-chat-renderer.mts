import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import assert from 'node:assert/strict';
const folder = new URL('../Sources/AtelierUI/Resources/ChatRenderer/', import.meta.url);
const html = await readFile(new URL('index.html',folder),'utf8');
const script = await readFile(new URL('chat-renderer.js',folder),'utf8');
const dom = new JSDOM(html, {runScripts:'outside-only'});
const events = [];
dom.window.webkit = {messageHandlers:{chat:{postMessage:(value)=>events.push(value)}}};
dom.window.requestAnimationFrame = (callback) => setTimeout(callback, 0);
dom.window.cancelAnimationFrame = (id) => clearTimeout(id);
dom.window.ResizeObserver = class {observe(..._args) {}};
dom.window.document.fonts = {ready:Promise.resolve()};
dom.window.eval(script);
const markdown = '# Résultat\n\nDu **gras** et un [lien](https://example.com).\n\n| Région | Valeur |\n|---|---|\n| A | 2 |\n\n```python\nx = 2\nprint("été")\n```\n\nInline \\(x^2\\).\n\n\\[\\alpha = \\frac{1}{2}\\]\n\n<script>window.compromised=true</script>\n\n[x](javascript:alert(1))';
dom.window.updateMessage(markdown);
await new Promise(resolve=>setTimeout(resolve,150));
const d = dom.window.document;
assert.equal(d.querySelector('h1').textContent,'Résultat');
assert.equal(d.querySelector('strong').textContent,'gras');
assert.equal(d.querySelectorAll('table').length,1);
assert.equal(d.querySelectorAll('.katex').length,2);
assert(d.querySelector('pre .hljs-number'));
assert.equal(dom.window.compromised,undefined);
assert(!d.querySelector('a[href^="javascript:"]'));
d.querySelector('.codebar button').click();
assert(events.some(event=>event.kind==='copy' && event.text.includes('print("été")')));
const range = d.createRange(); range.selectNodeContents(d.querySelector('strong'));
dom.window.getSelection().addRange(range); d.dispatchEvent(new dom.window.Event('selectionchange'));
assert(events.some(event=>event.kind==='selection' && event.text==='gras'));
dom.window.clearSelection();
const heading = d.querySelector('h1');
const firstParagraph = d.querySelector('p');
dom.window.updateMessage(markdown + '\n\nUn mot');
await new Promise(resolve=>setTimeout(resolve,100));
assert.equal(d.querySelector('h1'),heading);
assert.equal(d.querySelector('p'),firstParagraph);
dom.window.updateMessage(markdown + '\n\nUn mot de plus');
await new Promise(resolve=>setTimeout(resolve,100));
assert.equal(d.querySelector('p'),firstParagraph);

dom.window.updateMessage('```python\nprint("unfinished")');
await new Promise(resolve=>setTimeout(resolve,100));
assert(d.querySelector('pre code').textContent.includes('unfinished'));
console.log('Rich renderer: Markdown, math, tables, code, copy, unfinished stream and HTML safety passed.');
dom.window.CSS = {highlights: new Map()};
dom.window.Highlight = class {
  declare ranges: any[];
constructor(...ranges) {this.ranges = ranges;}};
dom.window.updateMessage('La neige et la neige.');
await new Promise(resolve=>setTimeout(resolve,100));
const repeated = d.querySelector('p').firstChild;
const second = d.createRange(); second.setStart(repeated,15); second.setEnd(repeated,20);
dom.window.getSelection().addRange(second); d.dispatchEvent(new dom.window.Event('selectionchange'));
const event = events.filter(event=>event.kind==='selection').at(-1);
assert.equal(event.text,'neige'); assert.equal(event.occurrence,1); assert.equal(event.occurrences,2);
dom.window.clearSelection();
dom.window.setReadingHighlights([{id:'second',text:'neige',occurrence:1,occurrences:2}]);
assert.equal(dom.window.CSS.highlights.get('atelier-notes').ranges[0].startOffset,15);
dom.window.updateMessage('La neige et la neige. Encore.');
await new Promise(resolve=>setTimeout(resolve,100));
assert.equal(dom.window.CSS.highlights.get('atelier-notes').ranges[0].toString(),'neige');
dom.window.setReadingHighlights([{id:'hidden-comment',text:'neige',occurrence:1,occurrences:3}]);
assert.equal(dom.window.CSS.highlights.get('atelier-notes').ranges.length,0);
console.log('Reading annotations: repeated occurrence and highlight after reconciliation passed.');
const beforeResume = events.filter(event=>event.kind==='rendered').length;
dom.window.resumeRendering();
assert.equal(events.filter(event=>event.kind==='rendered').length,beforeResume);
await new Promise(resolve=>setTimeout(resolve,30));
assert.equal(events.filter(event=>event.kind==='rendered').length,beforeResume+1);
console.log('Foreground repaint acknowledges after paint frames.');
dom.window.setReadingHighlights([{id:'blue-underline',text:'neige',occurrence:1,occurrences:2,style:'underline',ink:'blue'}]);
assert.equal(dom.window.CSS.highlights.get('atelier-notes').ranges.length,0);
assert.equal(dom.window.CSS.highlights.get('atelier-underline-blue').ranges[0].startOffset,15);
dom.window.setReadingHighlights([]);
assert.equal(dom.window.CSS.highlights.get('atelier-underline-blue').ranges.length,0);
// The Mac viewer's six colours each have their own highlight.
dom.window.setReadingHighlights([{id:'violet',text:'neige',occurrence:0,occurrences:2,ink:'violet'}]);
assert.equal(dom.window.CSS.highlights.get('atelier-highlight-violet').ranges[0].startOffset,3);
assert.equal(dom.window.CSS.highlights.get('atelier-notes').ranges.length,0);
for (const ink of ['amber','green','blue','red','orange','violet']) {
  assert(dom.window.CSS.highlights.has(`atelier-underline-${ink}`));
  assert(html.includes(`::highlight(atelier-underline-${ink})`));
  if (ink !== 'green') assert(html.includes(`::highlight(atelier-highlight-${ink})`));
}
console.log('Annotation palette: independent style/color and removed ranges passed.');
dom.window.close();

// A long answer that grows: every step looks like the same message painted at
// once, and a word costs one block, not the whole answer.
const pages: any[] = [];
function openPage() {
  const page: any = new JSDOM(html, {runScripts:'outside-only'}).window;
  const later: (() => void)[] = [];
  page.webkit = {messageHandlers:{chat:{postMessage() {}}}};
  page.requestAnimationFrame = () => 0; page.cancelAnimationFrame = () => {};
  page.ResizeObserver = class {observe(..._args) {}};
  page.document.fonts = {ready:Promise.resolve()};
  // The stream is painted at once here; what waits for the text to rest is run by hand.
  page.setTimeout = (run, delay) => { if (delay <= 60) run(); else later.push(run); return later.length; };
  page.clearTimeout = () => { later.length = 0; };
  page.eval(script); pages.push(page);
  return {page, text: () => page.document.getElementById('content').innerHTML.trimEnd(), rest: () => { for (const run of later.splice(0)) run(); }};
}
const answer = [
  '# Bilan', 'La **pente** baisse avec `x` et \\(a_1\\).', '- un\n- deux\n\n  suite de deux\n\n- trois', 'Retour à la marge.',
  '1. Fais :\n   ```bash\n   echo a\n\n   echo b\n   ```\n2. Puis', '```python\nx = 1\n\ny = 2\n```', '\\[\nx^2\n\n+ 1\n\\]',
  '| A | B |\n|---|---|\n| 1 | 2 |', '> cité\n\n> autre', '    code indenté\n\n    suite', '~~~\n```\n~~~', '---', 'Titre\n===', 'Fin.',
].join('\n\n');
const growing = openPage();
for (let end = 1; end <= answer.length; end += 7) {
  const once = openPage();
  growing.page.updateMessage(answer.slice(0, end)); once.page.updateMessage(answer.slice(0, end));
  assert.equal(growing.text(), once.text(), `après ${end} caractères`);
}
// What is defined further down changes what is above it.
for (const late of ['Voir [le site][a].\n\nPuis.\n\n[a]: https://example.com', 'Un fait[^1].\n\nPuis.\n\n[^1]: Sa source.', '<!--\n\ncaché\n\n-->\n\nVisible.']) {
  const slow = openPage(), once = openPage();
  for (let end = 1; end < late.length; end += 5) slow.page.updateMessage(late.slice(0, end));
  slow.page.updateMessage(late); once.page.updateMessage(late);
  assert.equal(slow.text(), once.text());
}
const long = openPage(), body = Array.from({length: 200}, (_, index) => `Paragraphe **${index}** avec \\(a_{${index}}\\).\n\n`).join('');
long.page.updateMessage(body); long.page.updateMessage(body + 'Un');
const setter = Object.getOwnPropertyDescriptor(long.page.Element.prototype, 'innerHTML')!;
let written = 0;
Object.defineProperty(long.page.Element.prototype, 'innerHTML', {...setter, set(value) { written += value.length; setter.set!.call(this, value); }});
const early = long.page.document.querySelector('p');
long.page.updateMessage(body + 'Un mot');
assert(written < 200, `un mot récrit ${written} caractères`);
assert.equal(long.page.document.querySelector('p'), early);
assert(long.text().endsWith('<p>Un mot</p>'));
// Once the text rests, it is painted whole one last time, and nothing moves.
const before = long.text(); written = 0; long.rest();
assert(written > body.length); assert.equal(long.text(), before);
written = 0; long.page.updateMessage(body + 'Un mot de plus');
assert(written < 200, 'le texte au repos garde ses blocs');
for (const page of pages) page.close();
console.log('Growing answer: same as painted at once, one block per word.');
