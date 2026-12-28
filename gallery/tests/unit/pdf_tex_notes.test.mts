import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {JSDOM} from "jsdom";

const html = readFileSync(new URL("../../assets/pdf_viewer.html", import.meta.url), "utf8");
const annotationUi = new vm.Script(readFileSync(new URL("../../assets/annotation_ui.bundle.js", import.meta.url), "utf8"));
const code = html.slice(html.indexOf("// ---- notes du studio LaTeX"), html.indexOf("// ---- PDF du projet : la relecture"));
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

/** Une note du source, un PDF de même nom recompilé et une réponse en retard. */
function reader(t: test.TestContext, initial: string | null = "initial") {
  const dom = new JSDOM("", {runScripts: "outside-only"});
  const win = dom.window;
  t.after(() => win.close());
  const lifetime = new win.AbortController(), channel = new win.EventTarget();
  let quote = initial, lookups = 0, placements = 0;
  let stamp: number | null = 0, reads = 0;
  let failure: "notes" | "format" | "incomplete" | "states" | undefined;
  let check: () => Promise<void>;
  let waiting: Promise<void> | undefined;
  let reading: Promise<void> | undefined;
  let released = 0;
  let release = () => {};
  const note = () => ({id: "n", text: quote, from: {line: 1, ch: 0}, to: {line: 1, ch: 4}});
  annotationUi.runInContext(dom.getInternalVMContext());
  Object.assign(win, {
    __passageParams: new URLSearchParams("tex=main.tex&texpdf=main.pdf"),
    readSignal: lifetime.signal,
    pdfLife: {channel: () => channel, json: (answer: Response) => answer.json(), watch(fn: typeof check, ms: number) { if (ms === 2500) check = fn; }},
    ANNOTS_LOADED: true, PDF_ANNOTS: [], annPane: {refresh() {}},
    AtelierAnnotationUI: {
      ...win.AtelierAnnotationUI,
      columnItemHtml() {}, noteColorName: () => "olive", compareNotes: () => 0,
      clearSourceIndex() { released++; },
      pageTextItems: () => [], locateOnPage() { placements++; return [[0, .5, .2, .1]]; },
    },
    __pdfTextSearch: {pageItems: async () => { await reading; return []; }, pageSize: () => ({width: 100, height: 200})},
    async fetch(path: string) {
      const answer = (body: unknown) => ({ok: true, json: () => body});
      const offline = {ok: false, status: 503};
      if (path.startsWith("/pdfannot-stamp?")) return stamp === null ? offline : answer({stamp});
      if (path.startsWith("/pdfannot?rel=tex-pdfnotes") && failure === "states") return offline;
      if (path === "/synctex") { lookups++; return answer({page: 2}); }
      if (path.startsWith("/pdfannot?rel=tex-comments")) {
        reads++;
        if (failure === "notes") return offline;
        if (failure === "format") return answer({annots: null});
        if (failure === "incomplete") return answer({annots: [note(), {id: "sans position"}]});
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
    reads: () => reads,
    async poll(version: number | null, text: string | null, error?: typeof failure) {
      stamp = version;
      quote = text;
      failure = error;
      await check();
      await tick();
    },
    get: () => ({title: win.__texNoteMarks(2)[0]?.title, count: win.__noteNumbers?.size ?? 0, lookups, placements}),
    async reload(text: string | null, compiled = false) {
      quote = text;
      channel.dispatchEvent(new win.MessageEvent("message", {data: {t: compiled ? "compiled" : "notes"}}));
      await tick();
    },
  };
}

test("la première note posée dans un autre onglet apparaît dès la reprise, sans relire un store inchangé", async t => {
  const pdf = reader(t, null);
  await tick();
  await pdf.poll(0, null);
  assert.equal(pdf.reads(), 1);
  await pdf.poll(1, "première note");
  assert.equal(pdf.get().title, "première note");
  await pdf.poll(1, "première note");
  assert.equal(pdf.reads(), 2);
  await pdf.poll(-1, null);
  await pdf.poll(1.5, null);
  await pdf.poll(null, null);
  assert.equal(pdf.get().title, "première note");
  await pdf.poll(0, null);
  assert.equal(pdf.get().count, 0);
  assert.equal(pdf.reads(), 3);
});

test("une erreur ou une réponse invalide conserve les notes et provoque une nouvelle lecture à date égale", async t => {
  const pdf = reader(t);
  await tick();
  await pdf.poll(1, "initial");
  await pdf.poll(2, "correction", "notes");
  assert.equal(pdf.get().title, "initial");
  await pdf.poll(2, "correction", "format");
  assert.equal(pdf.get().title, "initial");
  await pdf.poll(2, "correction", "incomplete");
  assert.equal(pdf.get().title, "initial");
  await pdf.poll(2, "correction");
  assert.equal(pdf.get().title, "correction");
  await pdf.poll(3, "correction", "states");
  const reads = pdf.reads();
  await pdf.poll(3, "correction");
  await pdf.poll(3, "correction");
  assert.equal(pdf.reads(), reads + 1);
});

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
