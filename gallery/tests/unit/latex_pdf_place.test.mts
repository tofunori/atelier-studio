// Le volet du PDF compilé et la page qu'on y lisait : à l'ouverture, au retour
// de la Lecture, après une recompilation. PIEGES_CONNUS §34.
// pdf.js et SyncTeX sont imités ; les feuilles ont une vraie hauteur, l'une
// sous l'autre. Les mêmes gestes dans un vrai navigateur : e2e/latex_place.spec.ts.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {JSDOM} from "jsdom";

const compiled = await build({
  stdin: {contents: 'export * from "./pdf_sync"; export * from "./pdf_controls";', resolveDir: fileURLToPath(new URL("../../src/studio/features/latex", import.meta.url)), loader: "ts"},
  bundle: true, write: false, format: "iife", globalName: "Pdf", platform: "browser"});
const context: vm.Context = {console: {...console, warn() {}}};
vm.runInNewContext(compiled.outputFiles[0]!.text, context);

const PANE = 656, SCREEN = 800;
/** Le paragraphe du curseur, et sa rangée une fois imprimé. */
const TEXT = "La neige fraîche renvoie presque toute la lumière du soleil au printemps.";
const flush = async (): Promise<void> => { for (let turn = 0; turn < 60; turn += 1) await new Promise((next) => setImmediate(next)); };

interface Setup {
  /** Largeur du volet au départ ; 0 : il est fermé. */
  width?: number;
  /** Une barre de défilement de 6 px, là quand il y a des feuilles à défiler. */
  bar?: boolean;
  cursor?: number;
  /** La page du PDF où cette ligne du source est écrite. */
  pageOf?(line: number): number | Promise<number>;
  /** Le texte de ses pages, qui peut se faire attendre. */
  textOf?(page: number): Promise<{items: unknown[]}>;
}

/** Un volet de 656 px, des feuilles de 600 × 1 000 points. */
async function open(t: test.TestContext, {width = PANE, bar = false, cursor = 0, pageOf = () => 0, textOf}: Setup = {}) {
  const dom = new JSDOM('<div id="left"></div><button id="togglePdf"></button><div id="right"></div><div id="marker"></div>', {pretendToBeVisual: true, url: "http://atelier.test/"});
  t.after(() => dom.window.close());
  const win = dom.window, doc = win.document, right = doc.getElementById("right")!;
  let shown = width, top = 0, line = cursor, mtime = 1, height = 1000, poll = (): void => {};
  const heightOf = (element: Element): number => Number.parseFloat((element as HTMLElement).style.height) || 0;
  const above = (element: Element): number => {
    let sum = 0;
    for (let other = element.previousElementSibling; other; other = other.previousElementSibling) if (other.classList.contains("pdfpage")) sum += heightOf(other) + 20;
    return sum;
  };
  Object.defineProperties(win.HTMLElement.prototype, {
    offsetHeight: {configurable: true, get(this: HTMLElement) { return heightOf(this); }},
    offsetTop: {configurable: true, get(this: HTMLElement) { return this.classList.contains("pdfpage") ? above(this) : 0; }},
    scrollHeight: {configurable: true, get(this: HTMLElement) { return [...this.querySelectorAll(".pdfpage")].reduce((sum, page) => sum + heightOf(page) + 20, 0); }},
    scrollIntoView: {configurable: true, value() {}},
  });
  /** Chaque place où le volet a montré des pages. */
  const seen: number[] = [];
  Object.defineProperties(right, {
    clientWidth: {get: () => shown && bar && (right.querySelector(".pdfpage") || right.classList.contains("pdf-paged")) ? shown - 6 : shown}, clientHeight: {get: () => shown ? SCREEN : 0},
    scrollTop: {get: () => top, set(value: number) { if (shown) { top = Math.max(0, value); if (right.querySelector(".pdfpage")) seen.push(top); } }},
  });
  Object.assign(win.HTMLCanvasElement.prototype, {getContext: () => ({scale() {}})});
  win.setInterval = ((callback: () => void) => { poll = callback; return 1; }) as unknown as typeof win.setInterval;
  let resized = (): void => {};
  Object.assign(win, {ResizeObserver: class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect() {} }});
  const asked: number[] = [], requested: string[] = [];
  win.fetch = (async (url: string, request?: {body: string}) => {
    if (!url.startsWith("/synctex")) return {ok: true, json: async () => ({mtime})};
    const query = JSON.parse(request!.body) as {line: number};
    asked.push(query.line - 1);
    const page = await pageOf(query.line - 1);
    return {ok: true, json: async () => page ? {page, y: 500} : {}};
  }) as unknown as typeof win.fetch;
  const pdf = () => { const tall = height; return {numPages: 40, getPage: async (page: number) => ({
    getViewport: ({scale}: {scale: number}) => ({width: 600 * scale, height: tall * scale}), render: () => ({promise: Promise.resolve()}),
    ...(textOf && {getTextContent: () => textOf(page)})})}; };
  const editor = {getCursor: () => ({line, ch: 0}), lineCount: () => 900, getLine: () => TEXT, refresh() {}};
  const sync = context.Pdf.createLatexPdfSyncController({
    path: "main.tex", isPdfMode: false, getPdfPath: () => "main.pdf", getZoom: () => 1, getEditor: () => editor,
    right, marker: doc.getElementById("marker"), pdfjs: {getDocument: ({url}: {url: string}) => { requested.push(url); return {promise: Promise.resolve(pdf())}; }},
    channel: null, setState() {}, revealLine() {}, document: doc, window: win});
  const waits: number[] = [], setTimeout_ = win.setTimeout.bind(win);
  win.setTimeout = ((run: () => void, delay?: number) => { waits.push(delay ?? 0); return setTimeout_(run, delay); }) as unknown as typeof win.setTimeout;
  const controls = context.Pdf.createLatexPdfControls({
    path: "main.tex", isPdfMode: false, getPdfPath: () => "main.pdf", getEditor: () => editor, postMessage() {},
    handleResize: (now: number, back: boolean) => sync.handleResize(now, back), document: doc, window: win,
    storage: {getItem: (key: string) => key === "texPdfVisible" && width ? "1" : null, setItem() {}}});
  t.after(() => controls.destroy());
  await sync.loadPdf();
  await flush();
  const settle = async (delay = 30): Promise<void> => { resized(); await new Promise((next) => setTimeout(next, delay)); await flush(); };
  await settle();
  return {sync, right, asked, requested, seen, waits, settle,
    top: () => top, scrollTo: (value: number) => { top = value; },
    page: () => Number([...right.querySelectorAll<HTMLElement>(".pdfpage")].find((page) => page.offsetTop + page.offsetHeight > top)?.dataset.page),
    widths: () => [...new Set([...right.querySelectorAll<HTMLElement>(".pdfpage")].map((page) => page.style.width))],
    /** Les feuilles à l'écran, et les images qu'on y a dessinées. */
    drawn: () => [...right.querySelectorAll("canvas")].map((canvas) => [canvas.parentElement!.style.width, canvas.parentElement!.style.height, canvas.width, canvas.height].join(" ")),
    moveTo: (to: number) => { line = to; sync.autoForwardSync(); },
    /** Fermé assez longtemps pour que la page réagisse à sa largeur nulle. */
    async close() { shown = 0; await settle(340); },
    async show(now = PANE) { shown = now; await settle(); },
    async read(on: boolean) { right.classList.toggle("reading", on); shown = on ? 1312 : PANE; await settle(); },
    /** Un nouveau PDF sur le disque, aux feuilles de cette hauteur. */
    async recompile(tall = height) { mtime += 1; height = tall; poll(); await flush(); },
  };
}

test("le PDF paraît d'emblée au passage du curseur, jamais à la page 1 d'abord", async (t) => {
  const h = await open(t, {cursor: 300, pageOf: () => 7});
  assert.equal(h.page(), 7);
  assert.deepEqual([...new Set(h.seen)], [6 * 1020 + 500 - SCREEN / 2], "une seule place montrée");
  assert.deepEqual(h.asked, [300], "une seule demande");
});

test("un passage introuvable, ou un serveur qui tarde, ne retient pas le PDF", {timeout: 10_000}, async (t) => {
  assert.equal((await open(t, {cursor: 300})).page(), 1);
  const slow = open(t, {cursor: 300, pageOf: () => new Promise<number>(() => {})});
  assert.equal((await slow).page(), 1);
});

test("le texte de la page tarde : le PDF paraît au paragraphe, puis rejoint le mot", {timeout: 10_000}, async (t) => {
  let read = (_text: {items: unknown[]}): void => {};
  const text = new Promise<{items: unknown[]}>((resolve) => { read = resolve; });
  const h = await open(t, {cursor: 300, pageOf: () => 7, textOf: (page) => page === 7 ? text : Promise.resolve({items: []})});
  const paragraph = 6 * 1020 + 500 - SCREEN / 2;
  assert.deepEqual([...new Set(h.seen)], [paragraph], "jamais la page 1");
  // Le mot est imprimé en bas de la page : hors de l'écran, on y va.
  read({items: [{str: TEXT, transform: [12, 0, 0, 12, 60, 40], width: 420, height: 12, hasEOL: true}]});
  await new Promise((resolve) => setTimeout(resolve, 60));
  await flush();
  assert.equal(h.page(), 7);
  assert.ok(h.top() > paragraph + 200, `le mot est à l'écran (${h.top()})`);
});

test("volet fermé puis rouvert : la page où on l'a laissé", async (t) => {
  const h = await open(t);
  h.scrollTo(8 * 1020 + 200);
  const previous = [...h.right.querySelectorAll("canvas")];
  assert.ok(previous.length && previous.every(c => c.width && c.height));
  await h.close();
  assert.deepEqual(h.widths(), ["600px"], "les pages d'un volet fermé ne s'étirent pas");
  assert.ok(previous.every(c => !c.width && !c.height && !c.isConnected));
  await h.show();
  assert.deepEqual([h.page(), h.top()], [9, 8 * 1020 + 200]);
  assert.ok(h.drawn().length > 0);
  assert.equal(h.requested.length, 1, "le PDF en mémoire suffit");
});

test("volet fermé, curseur ailleurs : il s'ouvre au nouveau passage, sans attendre", async (t) => {
  const h = await open(t, {cursor: 10, pageOf: (line) => line < 100 ? 2 : 30});
  assert.equal(h.page(), 2);
  await h.close();
  h.moveTo(400);
  await flush();
  assert.deepEqual(h.asked, [10], "rien à demander pour un PDF qu'on ne voit pas");
  h.waits.length = 0;
  await h.show();
  assert.equal(h.page(), 30);
  assert.ok(!h.waits.includes(300) && !h.waits.includes(350), "ni le délai d'une largeur qu'on tire, ni celui de la frappe");
});

test("la Lecture partage le volet : le PDF n'y touche pas, et retrouve sa page", async (t) => {
  let answer = (_page: number): void => {};
  const h = await open(t, {pageOf: (line) => line ? new Promise<number>((resolve) => { answer = resolve; }) : 0});
  h.scrollTo(8 * 1020 + 200);
  h.moveTo(400);
  await new Promise((resolve) => setTimeout(resolve, 380));
  await h.read(true);
  h.scrollTo(5000); // on lit la prose
  answer(30);
  await flush();
  await h.recompile();
  assert.equal(h.top(), 5000, "ni la réponse en retard, ni un nouveau PDF ne déplacent le texte lu");
  assert.deepEqual(h.widths(), ["600px"], "les pages ne prennent pas la largeur de la Lecture");
  h.scrollTo(8 * 1020 + 200); // reading.ts rend sa place au PDF
  await h.read(false);
  answer(30);
  await flush();
  assert.equal(h.page(), 30, "le PDF rejoint le passage demandé juste avant");
});

test("recompilé pendant qu'il est fermé : une mise en page au retour, à la même page", async (t) => {
  const h = await open(t);
  h.scrollTo(8 * 1020 + 200);
  await h.close();
  const old = h.right.querySelector(".pdfpage");
  await h.recompile();
  await h.recompile();
  assert.equal(h.requested.length, 3);
  assert.equal(h.right.querySelector(".pdfpage"), old, "les pages d'avant tiennent la place");
  await h.show();
  assert.notEqual(h.right.querySelector(".pdfpage"), old);
  assert.equal(h.requested.length, 3, "déjà chargé");
  assert.deepEqual([h.page(), h.top()], [9, 8 * 1020 + 200]);
});

test("des feuilles d'une autre hauteur : on reste à la même page", async (t) => {
  const h = await open(t);
  h.scrollTo(30 * 1020 + 250);
  await h.recompile(960);
  assert.equal(h.page(), 31);
  assert.equal(h.top(), 30 * 980 + 240);
});

test("une feuille est dessinée à sa taille exacte, en pixels entiers : jamais étirée", async (t) => {
  // La barre arrive avec les feuilles : elles sont faites pour la place qui reste.
  const h = await open(t, {width: 739, bar: true});
  const sharp = (width: number) => {
    const height = Math.round(1000 * width / 600), drawn = h.drawn();
    assert.ok(drawn.length > 0);
    assert.deepEqual([...new Set(drawn)], [`${width}px ${height}px ${width} ${height}`]);
  };
  sharp(739 - 6 - 56);
  assert.ok(!h.right.classList.contains("pdf-stretching"));
  // Un seul pixel de plus, et on redessine : avant, jusqu'à huit restaient étirés.
  await h.show(740);
  await h.settle(340);
  sharp(740 - 6 - 56);
  assert.equal(h.requested.length, 1, "le même PDF, relu une seule fois");
});

test("amener un passage du PDF : au milieu du volet, et rien ne bouge s'il s'y lit déjà", async (t) => {
  const h = await open(t), page = 8 * 1020;
  h.sync.bring(9, 480, 520);
  assert.equal(h.top(), page + 500 - SCREEN / 2);
  h.scrollTo(page + 400);
  h.sync.bring(9, 480, 520);
  assert.equal(h.top(), page + 400);
  // Sa première ligne est sortie par le haut.
  h.scrollTo(page + 490);
  h.sync.bring(9, 480, 520);
  assert.equal(h.top(), page + 500 - SCREEN / 2);
  // Plus haut que l'écran : depuis sa première ligne, puis on le lit sans qu'il y revienne.
  h.scrollTo(0);
  h.sync.bring(9, 100, 900);
  assert.equal(h.top(), page + 100 - .08 * SCREEN);
  h.scrollTo(page + 300);
  h.sync.bring(9, 100, 900);
  assert.equal(h.top(), page + 300);
  // Volet fermé : rien à montrer, et il rouvre où on l'a laissé.
  await h.close();
  h.sync.bring(2, 480, 520);
  await h.show();
  assert.equal(h.page(), 9);
});

test("le bitmap d'une page géante reste borné sans changer la taille du gabarit", async (t) => {
  const h = await open(t, {width: 6056});
  const canvas = h.right.querySelector("canvas")!;
  assert.deepEqual(h.widths(), ["6000px"]);
  assert.equal(canvas.parentElement?.style.height, "10000px");
  assert.ok(canvas.width * canvas.height <= 2 ** 24 && canvas.width > 3000);
});
