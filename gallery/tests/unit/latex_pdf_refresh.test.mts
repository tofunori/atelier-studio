import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';

// Compile the current controller in memory, without regenerating tracked bundles.
const compiled = await build({entryPoints: [fileURLToPath(new URL('../../src/studio/features/latex/pdf_sync.ts', import.meta.url))], bundle: true, write: false, format: 'iife', globalName: 'PdfSync', platform: 'browser'});
const context: import("node:vm").Context = {console: {warn(..._args) {}}};
vm.runInNewContext(compiled.outputFiles[0].text, context);
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
};
const flush = async () => {for (let i = 0; i < 30; i++) await Promise.resolve();};

function harness(t: test.TestContext, onPreviewReleased?: () => void) {
  const dom = new JSDOM('<div id="right"></div><div id="marker"></div>', {pretendToBeVisual: true});
  t.after(() => dom.window.close());
  const win = dom.window;
  const right = win.document.getElementById('right');
  Object.defineProperties(right, {clientWidth: {value: 656}, clientHeight: {value: 800}});
  // JSDOM has no layout engine: model the one-page viewport explicitly.
  Object.defineProperties(win.HTMLElement.prototype, {
    scrollHeight: {configurable: true, get() {return this.querySelector('.pdfpage') ? 1000 : 0;}},
    offsetHeight: {configurable: true, get() {return this.classList.contains('pdfpage') ? 1000 : 0;}},
    offsetTop: {configurable: true, get() {return 0;}},
  });
  win.HTMLCanvasElement.prototype.getContext = function () { return {canvas: this, scale(..._args) {}}; };
  let poll: () => void, mtime = 1, zoom = 1;
  win.setInterval = (callback) => {poll = callback; return 1;};
  win.fetch = async () => ({ok: true, json: async () => ({mtime})});
  const queue = [], requests = [], destroyed: number[] = [];
  const controller = context.PdfSync.createLatexPdfSyncController({
    path: 'main.tex', isPdfMode: false, getPdfPath: () => 'main.pdf', getZoom: () => zoom,
    getEditor: () => null, right, marker: win.document.getElementById('marker'),
    pdfjs: {getDocument(options) {requests.push(options.url); assert.ok(queue.length, 'unexpected PDF reload'); const id = requests.length; return {promise: queue.shift(), destroy() {destroyed.push(id);}};}},
    channel: null, setState(..._args) {}, revealLine(..._args) {}, document: win.document, window: win, onPreviewReleased,
  });
  function document({pageGate, renderGate}: Record<string, any> = {}) {
    const page = {getViewport: ({scale}) => ({width: 600 * scale, height: 1000 * scale}), render: () => ({promise: renderGate?.promise || Promise.resolve()})};
    return {numPages: 1, getPage: async () => {if (pageGate) await pageGate.promise; return page;}};
  }
  return {right, controller, requests, queue, document, win, destroyed, setZoom(value: number) {zoom = value;}, setMtime(value: number) {mtime = value;}, async poll() {poll(); await flush();}, async initial() {queue.push(Promise.resolve(document())); await controller.loadPdf(); assert.ok(right.querySelector('canvas')); return right.querySelector('.pdfpage');}};
}

function lightbox(h: ReturnType<typeof harness>) {
  const frame = h.win.document.createElement("iframe");
  Object.defineProperty(h.win, "frameElement", {value: frame, configurable: true});
  return (closed: boolean) => {
    frame.toggleAttribute("data-atelier-preview-closed", closed);
    h.win.document.dispatchEvent(new h.win.Event("visibilitychange"));
  };
}

test("la fermeture avertit la révision même si le cadre et les gabarits restent en place", async t => {
  const releases: number[] = [];
  const h = harness(t, () => releases.push(h.right.querySelectorAll('canvas').length)), cover = lightbox(h);
  const first = await h.initial();
  h.win.document.dispatchEvent(new h.win.Event("visibilitychange"));
  assert.deepEqual(releases, []);
  cover(true);
  assert.ok(first.isConnected);
  assert.deepEqual(releases, [0]);
  h.queue.push(Promise.resolve(h.document()));
  cover(false);
  await flush();
  assert.ok(h.right.querySelector("canvas"));
  h.win.dispatchEvent(new h.win.Event("pagehide"));
  assert.deepEqual(releases, [0, 0]);
});

test("fermer la galerie pendant une recompilation libère les deux tâches et reprend sur la nouvelle version", async t => {
  const h = harness(t), cover = lightbox(h);
  const page = await h.initial();
  h.right.scrollTop = 120;
  const late = deferred();
  h.queue.push(late.promise);
  h.setMtime(2);
  const pending = h.controller.loadPdf();
  await flush();
  assert.equal(h.requests.length, 2);
  cover(true);
  assert.equal(h.controller.hasDocument(), false);
  assert.deepEqual(h.destroyed, [1, 2]);
  assert.equal(page.onclick, null);
  assert.equal(h.right.querySelector('canvas'), null);
  assert.equal(await h.controller.pageSize(1), null);
  h.setMtime(3);
  await h.controller.loadPdf();
  await h.poll();
  assert.equal(h.requests.length, 2);
  h.queue.push(Promise.resolve(h.document()));
  cover(false);
  await flush();
  assert.equal(h.requests.length, 3);
  assert.match(h.requests[2], /revision=3$/);
  const resumed = h.right.querySelector('canvas');
  assert.ok(resumed);
  assert.equal(h.right.scrollTop, 120);
  late.resolve(h.document());
  await pending;
  assert.equal(h.right.querySelector('canvas'), resumed);
  h.win.dispatchEvent(new h.win.Event('pagehide'));
  assert.deepEqual(h.destroyed, [1, 2, 3]);
});

test("une galerie refermée avant la première compilation ne lance aucun worker avant la réouverture", async t => {
  const h = harness(t), cover = lightbox(h);
  cover(true);
  await h.controller.loadPdf();
  await h.controller.loadPdf();
  assert.equal(h.requests.length, 0);
  h.queue.push(Promise.resolve(h.document()));
  cover(false);
  await flush();
  assert.ok(h.right.querySelector("canvas"));
  assert.equal(h.requests.length, 1);
  cover(true);
  h.win.dispatchEvent(new h.win.Event('pagehide'));
  cover(false);
  await flush();
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.destroyed, [1]);
});

test('refresh retains the old page through download, page decoding and rendering, then swaps', async t => {
  const h = harness(t), old = await h.initial();
  h.right.scrollTop = 120;
  const download = deferred(), pageGate = deferred(), renderGate = deferred();
  h.queue.push(download.promise);
  h.setMtime(2);
  const loading = h.controller.loadPdf();
  await flush();
  assert.equal(h.right.querySelector('.pdfpage'), old);
  const status = h.right.querySelector('.pdf-load-status');
  assert.ok(status.hidden || status.style.position === 'absolute', 'refresh status must not shift existing pages');
  download.resolve(h.document({pageGate, renderGate})); await flush();
  assert.equal(h.right.querySelector('.pdfpage'), old);
  pageGate.resolve(); await flush();
  assert.equal(h.right.querySelector('.pdfpage'), old);
  assert.ok(old.querySelector('canvas'));
  renderGate.resolve(); await loading;
  assert.notEqual(h.right.querySelector('.pdfpage'), old);
  assert.ok(h.right.querySelector('.pdfpage canvas'));
  assert.equal(old.isConnected, false);
  assert.equal(h.right.scrollTop, 120);
});

for (const failure of ['download', 'render']) test(`failed ${failure} keeps the last readable PDF`, async t => {
  const h = harness(t), old = await h.initial();
  const gate = deferred();
  h.queue.push(failure === 'download' ? gate.promise : Promise.resolve(h.document({renderGate: gate})));
  h.setMtime(2);
  const loading = h.controller.loadPdf(); await flush();
  gate.reject(new Error('deliberate failure')); await loading;
  assert.equal(h.right.querySelector('.pdfpage'), old);
  assert.ok(old.querySelector('canvas'));
  assert.equal(h.controller.hasDocument(), true);
});

test('mtime watcher does not reload a revision already refreshed after compilation', async t => {
  const h = harness(t); await h.initial(); await h.poll();
  h.setMtime(2); h.queue.push(Promise.resolve(h.document()));
  await h.controller.loadPdf(); await h.poll();
  assert.equal(h.requests.length, 2);
  h.setMtime(3); h.queue.push(Promise.resolve(h.document()));
  await h.poll();
  assert.equal(h.requests.length, 3, 'an external change must still reload');
});

test('an older delayed refresh cannot replace a newer completed revision', async t => {
  const h = harness(t); await h.initial();
  const gate = deferred(); h.queue.push(Promise.resolve(h.document({renderGate: gate})));
  h.setMtime(2);
  const older = h.controller.loadPdf(); await flush();
  h.setMtime(3); h.queue.push(Promise.resolve(h.document())); await h.controller.loadPdf();
  const newest = h.right.querySelector('.pdfpage');
  gate.resolve(); await older;
  assert.equal(h.right.querySelector('.pdfpage'), newest);
  assert.equal(h.right.querySelectorAll('.pdfpage').length, 1);
});

test('a revision written during rendering remains detectable by the watcher', async t => {
  const h = harness(t); await h.initial();
  h.setMtime(2);
  const gate = deferred(); h.queue.push(Promise.resolve(h.document({renderGate: gate})));
  h.setMtime(2);
  const loading = h.controller.loadPdf(); await flush();
  h.setMtime(3);
  gate.resolve(); await loading;
  h.queue.push(Promise.resolve(h.document())); await h.poll();
  assert.equal(h.requests.length, 3);
});

test('scrolling while the replacement renders is preserved at the swap', async t => {
  const h = harness(t); await h.initial(); h.right.scrollTop = 20;
  const gate = deferred(); h.queue.push(Promise.resolve(h.document({renderGate: gate})));
  h.setMtime(2);
  const loading = h.controller.loadPdf(); await flush();
  h.right.scrollTop = 160;
  gate.resolve(); await loading;
  assert.equal(h.right.scrollTop, 160);
});


test('unchanged revision reuses PDF.js, page proxies and text when zooming', async t => {
  const h = harness(t);
  let pages = 0, texts = 0, paints = 0;
  const pdf = {numPages: 1, getPage: async () => {
    pages++;
    return {getViewport: ({scale}) => ({width: 600 * scale, height: 1000 * scale}),
      getTextContent: async () => {texts++; return {};},
      render: () => {paints++; return {promise: Promise.resolve()};}};
  }};
  h.queue.push(Promise.resolve(pdf)); await h.controller.loadPdf();
  const old = h.right.querySelector('.pdfpage');
  await h.controller.loadPdf();
  assert.equal(h.right.querySelector('.pdfpage'), old);
  h.setZoom(1.2); await h.controller.loadPdf();
  assert.equal(h.requests.length, 1);
  assert.equal(pages, 1);
  assert.equal(paints, 2);
  assert.equal(h.right.querySelector('.pdfpage').style.width, '720px');
});

test('first useful paint precedes decoding the whole document', async t => {
  const h = harness(t);
  const decoded = [], firstPaint = [];
  // All JSDOM boxes intersect; use a tall first page and a zero-height viewport
  // to model a single visible page without asking every page to paint.
  h.queue.push(Promise.resolve({numPages: 100, getPage: async (number) => {
    decoded.push(number);
    return {getViewport: ({scale}) => ({width: 600 * scale, height: 1000 * scale}),
      render: () => {firstPaint.push(decoded.length); return {promise: Promise.resolve()};}};
  }}));
  await h.controller.loadPdf();
  assert.ok(firstPaint[0] < 5, `first canvas waited for ${firstPaint[0]} page decodes`);
});

// Un clic dans le PDF peut tomber dans un fichier inclus (\input, chapitre) :
// la ligne seule ne veut rien dire dans l'onglet courant, il faut ouvrir CE
// fichier. Le serveur répond `sameFile` et `source` ; le contrôleur doit
// ouvrir au lieu de sauter, et ne rien rouvrir quand c'est déjà le bon fichier.
test('un clic dans un fichier inclus ouvre ce fichier, pas l’onglet courant', async () => {
  const dom = new JSDOM('<div id="right"></div><div id="marker"></div>', {pretendToBeVisual: true});
  const win = dom.window;
  const right = win.document.getElementById('right');
  const opened: Array<[string, number]> = [];
  const hints: string[] = [];
  let answer: Record<string, unknown> = {};
  (win as unknown as {fetch: unknown}).fetch = async () => ({ok: true, json: async () => answer});
  const controller = context.PdfSync.createLatexPdfSyncController({
    path: 'main.tex', isPdfMode: false, getPdfPath: () => 'main.pdf', getZoom: () => 1,
    getEditor: () => null, right, marker: win.document.getElementById('marker'),
    pdfjs: {getDocument: () => ({promise: new Promise(() => {})})},
    channel: null, setState: (_key, value) => { hints.push(String(value)); }, revealLine() {},
    document: win.document, window: win,
    openFile: (path, line) => { opened.push([path, line]); },
  });

  answer = {line: 11, input: '/compil/./chapitres/methode.tex', source: '/projet/chapitres/methode.tex', sameFile: false};
  await controller.synctexEdit(1, 5, 5);
  assert.deepEqual(opened, [['/projet/chapitres/methode.tex', 11]]);

  answer = {line: 10, input: '/compil/./main.tex', source: '/projet/main.tex', sameFile: true};
  await controller.synctexEdit(1, 200, 5);
  assert.equal(opened.length, 1, 'le fichier déjà ouvert ne se rouvre pas');

  // Passage d'un fichier hors du projet (`.sty`, copie ailleurs) : rien à
  // ouvrir, un message, et surtout pas le brut `input` de la compilation.
  answer = {line: 42, input: '/usr/share/texmf/tex/latex/base/article.cls', source: null, sameFile: false};
  await controller.synctexEdit(1, 5, 300);
  assert.equal(opened.length, 1, 'aucun fichier hors projet ne s’ouvre');
  assert.match(hints.at(-1) || '', /hors du projet/);

  dom.window.close();
});

test("une compilation de plus annule un dessin bloqué hors du volet, même si le téléchargement suivant échoue", async t => {
  const h = harness(t);
  const old = await h.initial();
  h.setMtime(2);
  const late = deferred(), start = deferred(), canvases: HTMLCanvasElement[] = [];
  let cancelled = 0;
  h.queue.push(Promise.resolve({numPages: 1, getPage: async () => ({
    getViewport: () => ({width: 600, height: 1000}),
    render: ({canvasContext}) => {
      canvases.push(canvasContext.canvas);
      start.resolve();
      return {promise: late.promise, cancel() {cancelled++;}};
    },
  })}));
  const pending = h.controller.loadPdf();
  await start.promise;
  assert.equal(canvases.length, 1);
  assert.ok(canvases[0].width > 0 && !canvases[0].isConnected);
  const next = deferred();
  h.queue.push(next.promise);
  h.setMtime(3);
  const failed = h.controller.loadPdf();
  assert.equal(cancelled, 1);
  assert.deepEqual(h.destroyed, [2]);
  assert.equal(canvases[0].width * canvases[0].height, 0);
  await flush();
  next.reject(new Error("PDF indisponible"));
  await failed;
  late.resolve();
  await pending;
  assert.deepEqual(h.destroyed, [2, 3]);
  assert.equal(h.right.querySelector(".pdfpage"), old);
  assert.ok(old.querySelector("canvas").width > 0);
});

test("pagehide garde le cache de navigation mais libère les deux versions à la fermeture", async t => {
  const h = harness(t);
  const first = await h.initial();
  const canvas = first.querySelector("canvas");
  const late = deferred();
  h.setMtime(2);
  h.queue.push(late.promise);
  const pending = h.controller.loadPdf();
  await flush();
  h.win.dispatchEvent(new h.win.PageTransitionEvent("pagehide", {persisted: true}));
  assert.ok(canvas.width > 0);
  assert.equal(h.destroyed.length, 0);
  h.win.dispatchEvent(new h.win.PageTransitionEvent("pagehide"));
  assert.equal(canvas.width * canvas.height, 0);
  assert.deepEqual([...h.destroyed].sort(), [1, 2]);
  late.resolve(h.document());
  await pending;
  await h.controller.loadPdf();
  assert.equal(h.requests.length, 2);
  assert.equal(h.destroyed.length, 2);
  assert.equal(h.controller.hasDocument(), false);
  assert.equal(h.right.querySelector("canvas"), null);
});

for (const stage of ["download", "render"]) test(`réouverture après échec de ${stage} : redessiner la dernière version sans la retélécharger`, async t => {
  const h = harness(t);
  const first = await h.initial();
  const canvas = first.querySelector("canvas");
  h.right.scrollTop = 120;
  h.right.style.display = "none";
  h.controller.handleResize(0);
  assert.equal(canvas.width * canvas.height, 0);
  assert.equal(h.right.querySelector("canvas"), null);

  h.right.style.display = "";
  h.setMtime(2);
  const fail = deferred();
  h.queue.push(stage === "download" ? fail.promise : Promise.resolve(h.document({renderGate: fail})));
  const reopening = h.controller.loadPdf();
  await flush();
  fail.reject(new Error("nouvelle compilation illisible"));
  await reopening;
  assert.deepEqual(h.destroyed, [2], "seul le nouveau document a été libéré");
  assert.equal(h.requests.length, 2);
  assert.ok(h.right.querySelector(".pdfpage canvas")?.width > 0);
  assert.equal(h.right.scrollTop, 120);

  // Le repli ne doit pas valider le mtime du PDF cassé.
  h.queue.push(Promise.resolve(h.document()));
  await h.controller.loadPdf();
  assert.equal(h.requests.length, 3);
  assert.deepEqual(h.destroyed, [2, 1]);
});

test("la suspension retire le texte des pages sauf une sélection à copier, sans toucher aux notes", async t => {
  const h = harness(t);
  const first = await h.initial();
  const doc = h.win.document;
  const chosen = doc.createElement("div");
  chosen.className = "textLayer";
  chosen.textContent = "passage choisi";
  const other = chosen.cloneNode(true);
  const note = doc.createElement("aside");
  const drawing = note.appendChild(doc.createElement("canvas"));
  first.append(chosen, other, note);
  const range = doc.createRange();
  range.selectNodeContents(chosen);
  const selection = h.win.getSelection()!;
  selection.addRange(range);
  h.right.classList.add("reading");
  h.controller.handleResize(656);
  assert.equal(selection.toString(), "passage choisi");
  assert.ok(chosen.isConnected);
  assert.ok(!other.isConnected);
  assert.ok(drawing.isConnected && drawing.width > 0);
  assert.equal(first.querySelector(":scope > canvas"), null);
  h.right.classList.remove("reading");
  await h.controller.loadPdf();
  assert.ok(h.right.querySelector(".pdfpage > canvas")?.width > 0);
  assert.equal(h.requests.length, 1);
});
