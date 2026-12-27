// La vue scindée de l'éditeur conserve les pages pendant la fermeture
// de la galerie. Les surlignages, eux, dépendent du PDF effectivement ouvert.
import assert from "node:assert/strict";
import test, {type TestContext} from "node:test";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {JSDOM} from "jsdom";
import type {LatexPdfLayerNote} from "../../src/studio/features/latex/annotations";
import type {StoredPdfAnnotation} from "../../src/studio/features/annotation_notes";

const compiled = await build({
  entryPoints: [fileURLToPath(new URL("../../src/studio/features/latex/pdf_note_layer.ts", import.meta.url))],
  bundle: true, write: false, format: "esm", platform: "browser",
});
const moduleUrl = `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0]!.text).toString("base64")}`;
const {createPdfNoteLayer} = await import(moduleUrl) as typeof import("../../src/studio/features/latex/pdf_note_layer");

const note = (id: string, page = 1): LatexPdfLayerNote =>
  ({id, page, title: "Note " + id, number: 1, agent: false, color: "blue", text: "Glacier"});
const pageText = (x: number) => [{str: "Glacier du Rhône", transform: [10, 0, 0, 10, x, 680], width: 200}];
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

function pane(t: TestContext, pages = 1) {
  const dom = new JSDOM('<div id="right"></div>');
  t.after(() => dom.window.close());
  const {document} = dom.window, right = document.querySelector<HTMLElement>("#right")!;
  right.innerHTML = Array.from({length: pages}, (_, i) => `<div class="pdfpage" data-page="${i + 1}"></div>`).join("");
  const queue = new Map<number, () => void>();
  let next = 0;
  const state = {
    notes: [note("source")], marks: [] as StoredPdfAnnotation[],
    lists: 0, highlights: 0, reads: 0, sizes: 0, picked: "", x: 60,
    read: null as null | (() => Promise<ReturnType<typeof pageText> | null>),
  };
  const layer = createPdfNoteLayer({
    right, document, window: {
      setTimeout(run: () => void) { queue.set(++next, run); return next; },
      clearTimeout(id: number) { queue.delete(id); },
    } as unknown as Window,
    notes() { state.lists++; return state.notes; },
    marks() { state.highlights++; return state.marks; },
    pageText: async () => { state.reads++; return state.read ? state.read() : pageText(state.x); },
    pageSize: async () => { state.sizes++; return {width: 600, height: 800}; },
    onPick(id) { state.picked = id; },
  });
  const frame = async () => {
    const work = [...queue.values()];
    queue.clear();
    work.forEach(run => run());
    await settle();
  };
  const paint = async () => {
    layer.redraw();
    await frame();
    await frame();
    assert.equal(queue.size, 0, "aucune boucle de dessin");
  };
  const left = () => right.querySelector<HTMLElement>(".atelier-note-veil")?.style.left;
  return {layer, frame, paint, right, state, left, queue};
}

test("PDF scindé : un seul tri par dessin, une seule lecture de la page pour toutes ses notes", async t => {
  const {layer, frame, right, state} = pane(t, 120);
  state.notes = Array.from({length: 24}, (_, i) => note(String(i), 87));
  state.marks.push({id: "simple", page: "4", rects: [[0.5, 0.5, 0.1, 0.1]]});
  layer.redraw();
  layer.redraw();
  await frame();
  assert.deepEqual([state.lists, state.highlights, state.reads, state.sizes], [1, 1, 1, 1]);
  await frame();
  assert.equal(right.querySelectorAll('.pdfpage[data-page="87"] button').length, 24);
  assert.equal(right.querySelectorAll('.pdfpage[data-page="4"] .atelier-note-veil').length, 1);
  right.querySelector<HTMLButtonElement>('[data-note="12"]')!.click();
  assert.equal(state.picked, "12");
});

test("PDF scindé : oublier les citations qui ont disparu et réutiliser seulement les passages actifs", async t => {
  const {state, paint, left} = pane(t);
  await paint();
  assert.equal(left(), "10%");
  const count = state.reads;
  await paint();
  assert.equal(state.reads, count);
  state.notes[0]!.text = "Rhône";
  await paint();
  assert.notEqual(left(), "10%");
  state.notes[0]!.text = "Glacier";
  await paint();
  assert.equal(state.reads, count + 2);
  state.notes = [];
  await paint();
  assert.equal(left(), undefined);
  state.x = 180;
  state.notes = [note("source")];
  await paint();
  assert.equal(left(), "30%");
});

test("PDF scindé : la fermeture et la recompilation invalident aussi les lectures tardives", async t => {
  const {state, layer, paint, frame, queue, right, left} = pane(t);
  let finish!: (items: ReturnType<typeof pageText>) => void;
  state.read = () => new Promise(resolve => { finish = resolve; });
  layer.redraw();
  await frame();
  layer.redraw();
  layer.release();
  assert.equal(queue.size, 0);
  state.read = null;
  state.x = 180;
  await paint();
  assert.equal(left(), "30%");
  finish(pageText(60));
  await settle();
  assert.equal(queue.size, 0);
  await paint();
  assert.equal(left(), "30%");
  layer.release();
  layer.release();
  assert.equal(right.querySelector(".atelier-note-layer"), null);
  assert.ok(right.querySelector(".pdfpage"), "la place de la page est conservée");
  state.x = 120;
  await paint();
  assert.equal(left(), "20%");
});

test("PDF scindé : une page indisponible attend le prochain dessin sans tourner à vide", async t => {
  const {state, paint, left} = pane(t);
  state.read = async () => null;
  await paint();
  assert.equal(left(), undefined);
  state.read = null;
  await paint();
  assert.equal(left(), "10%");
});

test("PDF scindé : limiter les lectures simultanées et abandonner les pages en attente à la fermeture", async t => {
  const {state, layer, frame, paint, queue, right} = pane(t, 120);
  state.notes = Array.from({length: 120}, (_, i) => note(String(i), i + 1));
  let finish!: () => void;
  const delayed = new Promise<void>(resolve => { finish = resolve; });
  state.read = async () => { await delayed; return pageText(60); };
  layer.redraw();
  await frame();
  const started = state.reads;
  assert.ok(started > 0 && started <= 4, `${started} pages en cours`);
  layer.release();
  finish();
  await settle();
  assert.equal(state.reads, started);
  assert.equal(queue.size, 0);
  state.read = null;
  await paint();
  assert.equal(state.reads, started + 120);
  assert.equal(right.querySelectorAll(".atelier-note-pin").length, 120);
});
