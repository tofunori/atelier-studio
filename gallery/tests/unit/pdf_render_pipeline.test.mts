import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// la page et ses feuilles
const html = ["pdf_viewer.html", "pdf_page.css", "pdf_pane.css", "pdf_marks.css"].map(name => fs.readFileSync(new URL("../../assets/" + name, import.meta.url), "utf8")).join("\n");

/** pdfRenderOrder est une fonction PURE : on l'extrait du source et on
 *  l'exécute telle quelle, sans DOM ni pdf.js. */
const orderSource = html.slice(
  html.indexOf("function pdfRenderOrder("),
  html.indexOf("/** Une peinture abandonnée"),
);
const pdfRenderOrder = vm.runInNewContext(orderSource + "\npdfRenderOrder;");

const arr = (x) => Array.from(x);
const pages = (count: number, height = 800) =>
  Array.from({length: count}, (_, i) => ({n: i + 1, top: i * height, height}));

// ---- contrat de rendu -----------------------------------------------------

test("les pages sont peintes en intent display, jamais en intent print", () => {
  assert.doesNotMatch(html, /intent:\s*["']print["']/);
  assert.match(html, /intent:\s*"display"/);
});

test("le canvas est plafonné à 2x quelle que soit la densité de l'écran", () => {
  assert.match(html, /const DPR = Math\.min\(2, window\.devicePixelRatio \|\| 1\)/);
  // plus aucun dimensionnement de canvas sur devicePixelRatio brut
  assert.doesNotMatch(html, /cv\.width = vp\.width \* devicePixelRatio/);
  assert.doesNotMatch(html, /ctx\.scale\(devicePixelRatio/);
  // … et sous 32 Mpx : à 400 %, une page ne prend pas un demi-gigaoctet
  assert.match(html, /const MAX_PIXELS = 2 \*\* 25;/);
  assert.match(html, /density = Math\.min\(DPR, Math\.sqrt\(MAX_PIXELS \/ \(w \* h\)\)\);\s*cv\.width = Math\.round\(w \* density\); cv\.height = Math\.round\(h \* density\);/);
  assert.match(html, /ctx\.scale\(density, density\)/);
});

test("une peinture en vol est annulée et son abandon n'est pas une erreur", () => {
  assert.match(html, /slot\.task = task;/);
  assert.match(html, /function cancelRender\(slot\s*\)\{[\s\S]*?slot\.task\.cancel\(\)/);
  assert.match(html, /RenderingCancelledException/);
  // sortie d'écran, geste plus récent et nouveau document annulent tous les trois
  assert.match(html, /if \(!slot\.want && \(wanted \|\| slot\.canvas \|\| slot\.task\)\) releasePaint\(slot\);/);
  assert.match(html, /function releasePaint\(slot\s*\)\{[^}]*cancelRender\(slot\);\s*pdfRenderScheduler\.cancel\(slot\);/);
  assert.match(html, /for \(const slot of _slots\) if \(slot\.canvas\) \{ pdfRenderScheduler\.cancel\(slot\s*\); cancelRender\(slot\s*\); \}/);
  assert.match(html, /for \(const old of _slots\) \{[^\n]*pdfRenderScheduler\.cancel\(old\); cancelRender\(old\);/);
  assert.match(html, /if \(slot\.task === task\) slot\.task = null;/);
});

test("deux pages en vol au plus", () => {
  assert.match(html, /const RENDER_CONCURRENCY = 2;/);
  // Concurrency, cancellation and observer bursts execute behaviorally in
  // pdf_runtime.test.mts; these assertions ensure both integrations use it.
  assert.match(html, /createScheduler\(RENDER_CONCURRENCY\)/);
  assert.match(html, /pdfRenderScheduler\.enqueue\(slot/);
  assert.match(html, /pdfRenderScheduler\.enqueue\(entry/);
});

test("le canvas précède le texte, conservé hors DOM dans le cache de document", () => {
  const paint = html.slice(html.indexOf("const paint = async function(slot"), html.indexOf("/** La page prête à l'échelle affichée"));
  assert.ok(paint.indexOf("page.render(") < paint.indexOf("cache.text("));
  assert.match(html, /createDocumentCache/);
  assert.match(html, /if \(tl && !selectionLayers\(\)\.includes\(tl\)\) for \(const over of \[tl, .*\]\) over\.remove\(\)/);
});

test("pdf-rendered sonne après les pages visibles ; l'anticipation vient avec, sans être attendue", () => {
  const tail = html.slice(html.indexOf("async function sharpen("), html.indexOf("let _arrived"));
  const order = ["await Promise.all(plan.visible.map(", "tend(plan)", '"pdf-rendered"'].map(step => tail.indexOf(step));
  assert.deepEqual(order, order.slice().sort((a, b) => a - b));
  assert.ok(order.every(at => at > 0));
  assert.doesNotMatch(tail, /await tend/);
});

test("un zoom ne vide jamais la colonne, le départ définitif détache les pages", () => {
  assert.doesNotMatch(html, /wrap\.innerHTML/);
  const load = html.slice(html.indexOf("async function renderAll("), html.indexOf("__reloadPdf = async"));
  const release = html.slice(html.indexOf('window.addEventListener("pagehide"', html.indexOf("__reloadPdf = async")), html.indexOf('window.addEventListener("keydown"', html.indexOf("__reloadPdf = async")));
  assert.equal(html.split("wrap.replaceChildren(").length, 3);
  assert.ok(load.includes("wrap.replaceChildren(..._slots.map(slot => slot.div))"));
  assert.match(release, /if \(event\.persisted\) return;[\s\S]*wrap\.replaceChildren\(\);/);
  assert.match(html, /if \(old && canvas\) old\.replaceWith\(canvas\)/);
});

test("le squelette pose toujours toutes les pages à leur taille finale, en pixels entiers", () => {
  // Une page entre deux pixels serait étirée d'une rangée : tout son texte en sort flou.
  assert.match(html, /function sizePage\(slot\s*\)\{ slot\.div\.style\.width = Math\.round\(slot\.w \* SCALE\) \+ "px"; slot\.div\.style\.height = Math\.round\(slot\.h \* SCALE\) \+ "px"; \}/);
  assert.match(html, /\.pg canvas\{display:block;width:100%;height:100%\}/);
  assert.match(html, /slot\.div\.dataset\.vscale = String\(scale\);/);   // synctex
  assert.match(html, /const TEXT_SCALE = 1\.5;/);
  assert.match(html, /transform:scale\(calc\(var\(--vscale,1\.5\) \/ 1\.5\)\)/);   // la même échelle des deux côtés
});

// ---- papier de la page ----------------------------------------------------

test("le papier ne touche que l'image de la page, jamais son texte ni ses marques", () => {
  // l'enfant direct : les images recopiées par-dessus gardent leurs couleurs
  assert.match(html, /body\[data-paper="dark"\] #pages \.pg>canvas\{filter:var\(--pg-dim\)\}/);
  assert.match(html, /body\[data-paper="cream"\] #pages \.pg>canvas\{mix-blend-mode:multiply\}/);
  assert.doesNotMatch(html, /data-paper="[a-z]+"\][^{]*\.textLayer/);
  // Sur le papier sombre, un voile en multiply disparaîtrait : il s'ajoute.
  assert.match(html, /body\[data-paper="dark"\] \.pg :is\(\.pdfhl,[^{]*\{[^}]*mix-blend-mode:screen\}/);
  assert.doesNotMatch(html, /body\[data-paper="dark"\] \.pg :is\(\.pdfhl,[^{]*\{[^}]*filter/);
  // Le voile des tampons suit --pin-bg, pas un blanc figé.
  assert.match(html, /\.pdfstamp-ink\{[^}]*background:color-mix\(in srgb,var\(--pin-bg\) 60%,transparent\)/);
});

/** La page, avec ce que le navigateur avait retenu d'une fois précédente. */
function paper(kept: Record<string, string>){
  const section = html.slice(html.indexOf("// ---- papier de la page"), html.indexOf("// ---- les menus de la barre"));
  const body = {dataset: {} as Record<string, string>};
  const heard: Record<string, (event: object) => void> = {};
  const page: Record<string, any> = {
    document: {body, dispatchEvent() {}}, window: {addEventListener: (name: string, fn: (event: object) => void) => { heard[name] = fn; }},
    CustomEvent: class {}, localStorage: {getItem: (key: string) => kept[key] ?? null, setItem: (key: string, value: string) => { kept[key] = value; }},
  };
  vm.runInNewContext(section, page);
  return {body, choose: page.setPaper as (paper: string) => void, kept, elsewhere: (key: string) => heard.storage({key})};
}
test("le papier choisi revient à l'ouverture suivante ; blanc sans choix", () => {
  const {body, choose, kept} = paper({});
  assert.equal(body.dataset.paper, "white");
  choose("dark");
  assert.equal(body.dataset.paper, "dark");
  assert.equal(paper(kept).body.dataset.paper, "dark");
  assert.equal(paper({pdfv_paper: "cream"}).body.dataset.paper, "cream");
});
test("le papier choisi dans un autre lecteur se voit aussitôt ici, et rien d'autre ne le change", () => {
  const {body, kept, elsewhere} = paper({});
  kept.pdfv_paper = "cream";
  elsewhere("pdfv_fit"); assert.equal(body.dataset.paper, "white");
  elsewhere("pdfv_paper"); assert.equal(body.dataset.paper, "cream");
});
test("l'ancien « Confort sombre » devient le papier sombre, et un choix fait depuis l'emporte", () => {
  assert.equal(paper({pdf_invert: "1"}).body.dataset.paper, "dark");
  assert.equal(paper({pdf_invert: "1", pdfv_paper: "white"}).body.dataset.paper, "white");
});

// ---- recherche ------------------------------------------------------------

test("la barre de recherche est présente, comptée en chiffres tabulaires et temporisée", () => {
  assert.match(html, /<div id="findBar">/);
  assert.match(html, /#findBar \.cnt\{[^}]*font-variant-numeric:tabular-nums/);
  assert.match(html, /key === "f" && !e\.shiftKey/);
  assert.match(html, /setTimeout\(search, 80\)/);
  assert.match(html, /if \(e\.key === "Escape"\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); close\(\); \}/);
});

// ---- ordonnancement (fonction pure) ---------------------------------------

test("les pages visibles passent d'abord, du centre de la fenêtre vers les bords", () => {
  // fenêtre 0..1600 sur des pages de 800 : pages 1 et 2 visibles, centre à 800
  const plan = pdfRenderOrder(pages(6), 0, 1600);
  assert.deepEqual(arr(plan.visible), [1, 2]);
  // scroll au milieu de la page 3 : elle passe avant ses voisines
  const mid = pdfRenderOrder(pages(6), 2000, 600);
  assert.equal(mid.visible[0], 3);
});

test("mesurer seulement les feuilles visibles conserve l'ordre des peintures et l'anticipation", () => {
  const all = pages(484);
  for (const y of [-10, 1, 799, 171009, 386200, 484 * 800 + 5]) {
    const visible = all.filter(p => p.top + p.height > y && p.top < y + 850);
    assert.deepEqual(pdfRenderOrder(visible, y, 850, all.length), pdfRenderOrder(all, y, 850));
  }
});

test("l'anticipation vaut une page au-dessus et deux en dessous, pas plus", () => {
  const plan = pdfRenderOrder(pages(10), 2400, 800);   // page 4 visible
  assert.deepEqual(arr(plan.visible), [4]);
  assert.deepEqual(arr(plan.lookahead).slice().sort((a:number, b:number) => a - b), [3, 5, 6]);
  assert.equal(plan.order.length, 4, "aucune page lointaine n'est pré-peinte");
});

test("l'anticipation ne déborde jamais du document", () => {
  const head = pdfRenderOrder(pages(3), 0, 800);
  assert.deepEqual(arr(head.visible), [1]);
  assert.deepEqual(arr(head.lookahead), [2, 3]);      // pas de page 0
  const tail = pdfRenderOrder(pages(3), 1600, 800);
  assert.deepEqual(arr(tail.visible), [3]);
  assert.deepEqual(arr(tail.lookahead), [2]);         // pas de page 4 ni 5
});

test("une mesure prise avant la mise en page retombe sur les deux premières pages", () => {
  const plan = pdfRenderOrder(pages(8), 99999, 800);
  assert.deepEqual(arr(plan.visible), [1, 2]);
  assert.deepEqual(arr(plan.lookahead), [3, 4]);
  assert.deepEqual(arr(pdfRenderOrder([], 0, 800).order), []);
});

test("un lecteur caché libère ses images après une minute et repeint au retour", () => {
  const source = html.slice(html.indexOf("let sleeping = false;"), html.indexOf("function setCanvas(slot"))
    + html.slice(html.indexOf("function releasePaint(slot"), html.indexOf("function dressFigures(slot"));
  const slot = { canvas: {}, want: true, page: {} };
  const images = new Set([slot.page]);
  const paintedBy = new WeakMap([[slot.page, {}]]);
  const document = { hidden: true, addEventListener() {} };
  let timer, paints = 0;
  const idle: boolean[] = [];
  const update = vm.runInNewContext(source + "\nreaderVisibility", {
    document, closed: false, _slots: [slot], _reserve: 0, paintedBy,
    window: { AtelierPdfRuntime: { releasePage(page) { assert.ok(images.delete(page)); } } },
    textCache: { setIdle(value: boolean) { idle.push(value); } },
    setTimeout(fn, delay) { assert.equal(delay, 60000); timer = fn; return 1; },
    clearTimeout(id) { if (id === 1) timer = undefined; },
    pdfRenderScheduler: { cancel() {} }, cancelRender() {},
    setCanvas(page, canvas) { page.canvas = canvas; },
    sharpen() { paints++; },
  });
  document.hidden = false;
  update();
  assert.equal(timer, undefined);
  assert.ok(slot.canvas);
  assert.equal(images.size, 1);
  document.hidden = true;
  update();
  timer();
  assert.deepEqual(idle, [true]);
  assert.equal(slot.canvas, null);
  assert.equal(images.size, 0);
  assert.equal(paintedBy.has(slot.page), false);
  assert.equal(slot.want, false);
  document.hidden = false;
  update();
  update();
  assert.equal(paints, 1);
  assert.deepEqual(idle, [true, false]);
});

test("le papier sombre abandonne l'analyse des figures sorties de la réserve", async () => {
  await import("../../assets/pdf_runtime.js");
  const runtime = globalThis.AtelierPdfRuntime;
  const scheduler = runtime.createScheduler(1);
  const source = html.slice(html.indexOf("function releasePaint(slot"), html.indexOf('document.addEventListener("pdf-paper", () => { for (const slot'));
  let reads = 0, analyses = 0, cleanups = 0;
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  const page = {
    getOperatorList() { reads++; return waiting; },
    cleanup() { cleanups++; return true; },
    getViewport() { return {}; },
  };
  const slot = {page, n: 1, canvas: {}, div: {querySelector: () => null}};
  const {dressFigures, releasePaint} = vm.runInNewContext(source + "\n({dressFigures, releasePaint})", {
    PAPER: "dark", closed: false, sleeping: false, _slots: [slot], pdfRenderScheduler: scheduler,
    paintedBy: new WeakMap(), figureBoxes: new WeakMap(), opsOf() {}, pdfjsLib: {OPS: {}},
    window: {AtelierPdfRuntime: runtime}, AtelierPdfFigures: {imageBoxes() { analyses++; return []; }},
    cancelRender() {}, setCanvas(row, canvas) { row.canvas = canvas; },
  });
  scheduler.pause(true);
  dressFigures(slot);
  releasePaint(slot);
  scheduler.pause(false);
  await scheduler.drain([page]);
  assert.equal(reads, 0, "une page déjà partie n'est pas décodée");
  slot.canvas = {};
  dressFigures(slot);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  releasePaint(slot);
  finish();
  await scheduler.drain([page]);
  assert.equal(analyses, 0, "le résultat tardif n'est pas analysé");
  assert.equal(cleanups, 2);
  slot.canvas = {};
  dressFigures(slot);
  await scheduler.drain([page]);
  assert.equal(analyses, 1, "le retour sur la page reste fonctionnel");
});
