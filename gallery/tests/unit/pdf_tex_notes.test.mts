import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {JSDOM} from "jsdom";

const html = readFileSync(new URL("../../assets/pdf_viewer.html", import.meta.url), "utf8");
const code = html.slice(html.indexOf("// ---- notes du studio LaTeX"), html.indexOf("// ---- copies corrigées"));
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

/** Une note du source, un PDF de même nom recompilé et une réponse en retard. */
function reader(t: test.TestContext) {
  const dom = new JSDOM("", {runScripts: "outside-only"});
  const win = dom.window;
  t.after(() => win.close());
  const lifetime = new win.AbortController(), channel = new win.EventTarget();
  let quote: string | null = "initial", lookups = 0, placements = 0;
  let waiting: Promise<void> | undefined;
  let reading: Promise<void> | undefined;
  let released = 0;
  let release = () => {};
  const note = () => ({id: "n", text: quote, from: {line: 1, ch: 0}, to: {line: 1, ch: 4}});
  Object.assign(win, {
    __passageParams: new URLSearchParams("tex=main.tex&texpdf=main.pdf"),
    readSignal: lifetime.signal,
    pdfLife: {channel: () => channel, watch() {}},
    ANNOTS_LOADED: true, PDF_ANNOTS: [], annPane: {refresh() {}},
    AtelierAnnotationUI: {
      columnItemHtml() {}, noteColorName: () => "olive", compareNotes: () => 0,
      clearSourceIndex() { released++; },
      pageTextItems: () => [], locateOnPage() { placements++; return [[0, .5, .2, .1]]; },
    },
    __pdfTextSearch: {pageItems: async () => { await reading; return []; }, pageSize: () => ({width: 100, height: 200})},
    async fetch(path: string) {
      const answer = (body: unknown) => ({ok: true, json: () => body});
      if (path === "/synctex") { lookups++; return answer({page: 2}); }
      if (path.startsWith("/pdfannot?rel=tex-comments")) {
        const result = note();
        const gate = waiting;
        waiting = undefined;
        await gate;
        return answer({annots: result.text === null ? [] : [result]});
      }
      return answer({annots: [], text: "Texte du document."});
    },
  });
  vm.runInContext(code, dom.getInternalVMContext());
  return {
    wait() { waiting = new Promise<void>(resolve => { release = resolve; }); },
    waitForPage() { reading = new Promise<void>(resolve => { release = resolve; }); },
    release: () => release(),
    close: () => lifetime.abort(),
    releases: () => released,
    get: () => ({title: win.__texNoteMarks(2)[0]?.title, count: win.__noteNumbers?.size ?? 0, lookups, placements}),
    async reload(text: string | null, compiled = false) {
      quote = text;
      channel.dispatchEvent(new win.MessageEvent("message", {data: {t: compiled ? "compiled" : "notes"}}));
      await tick();
    },
  };
}

test("l’onglet PDF garde les coordonnées des notes actives et oublie les extraits remplacés", async t => {
  const pdf = reader(t);
  await tick();
  assert.deepEqual(pdf.get(), {title: "initial", count: 1, lookups: 1, placements: 1});
  await pdf.reload("initial");
  assert.equal(pdf.get().placements, 1);
  for (let i = 0; i < 100; i++) await pdf.reload("correction " + i);
  await pdf.reload("initial");
  assert.deepEqual(pdf.get(), {title: "initial", count: 1, lookups: 1, placements: 102});
  await pdf.reload("initial", true);
  assert.deepEqual(pdf.get(), {title: "initial", count: 1, lookups: 2, placements: 103});
  await pdf.reload(null);
  assert.deepEqual(pdf.get(), {title: undefined, count: 0, lookups: 2, placements: 103});
  await pdf.reload("initial");
  assert.deepEqual(pdf.get(), {title: "initial", count: 1, lookups: 3, placements: 104});
  assert.equal(pdf.releases(), 0);
  pdf.close();
  assert.equal(pdf.releases(), 1);
  assert.equal(pdf.get().count, 0);
  assert.equal(pdf.get().title, undefined);
});

test("une lecture des notes qui arrive en retard ne remplace ni la version récente ni l’onglet fermé", async t => {
  const pdf = reader(t);
  await tick();
  pdf.wait();
  await pdf.reload("lente");
  await pdf.reload("récente");
  pdf.release();
  await tick();
  assert.equal(pdf.get().title, "récente");
  pdf.wait();
  await pdf.reload("tardive");
  pdf.close();
  pdf.release();
  await tick();
  assert.deepEqual(pdf.get(), {title: undefined, count: 0, lookups: 1, placements: 2});
});

test("un texte de page retardé ne relance pas de calcul après recompilation ou fermeture", async t => {
  const pdf = reader(t);
  await tick();
  pdf.waitForPage();
  await pdf.reload("ancien PDF");
  await pdf.reload("nouveau PDF", true);
  pdf.release();
  await tick();
  assert.deepEqual(pdf.get(), {title: "nouveau PDF", count: 1, lookups: 2, placements: 2});
  pdf.waitForPage();
  await pdf.reload("inutile");
  pdf.close();
  pdf.release();
  await tick();
  assert.deepEqual(pdf.get(), {title: undefined, count: 0, lookups: 2, placements: 2});
});
