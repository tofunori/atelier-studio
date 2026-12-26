// Renvoi entre le .tex et son PDF (pdf_sync.ts) : le mot cliqué, dans le bon
// fichier, à sa ligne d'aujourd'hui ; un repère qui ne fait pas sauter la page.
// SyncTeX, l'éditeur et pdf.js sont imités ; le choix du mot a ses essais dans
// sync_words.test.mts.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {JSDOM} from "jsdom";

const compiled = await build({entryPoints: [fileURLToPath(new URL("../../src/studio/features/latex/pdf_sync.ts", import.meta.url))],
  bundle: true, write: false, format: "iife", globalName: "PdfSync", platform: "browser"});
const context: vm.Context = {console};
vm.runInNewContext(compiled.outputFiles[0]!.text, context);

type Query = {dir: "view" | "edit"; line?: number; page?: number};
type Answer = Record<string, unknown>;
type Message = Record<string, unknown> & {t: string};

const PAGE = {width: 600, height: 1000}, LEFT = 40, LETTER = 5;
const heightOf = (line: number): number => 60 + line * 20;
const flush = async (): Promise<void> => { for (let turn = 0; turn < 60; turn += 1) await new Promise((next) => setImmediate(next)); };

interface Setup {
  /** Le texte ouvert dans l'éditeur ; absent : la page n'est qu'un lecteur. */
  source?: string;
  cursor?: {line: number; ch: number};
  /** Les lignes imprimées, page par page. */
  printed: string[][];
  answer(query: Query): Answer | Promise<Answer>;
  /** Lecture du texte d'une page. */
  readPage?(page: number, items: unknown[]): Promise<unknown>;
  options?: Record<string, unknown>;
}

async function open(t: test.TestContext, setup: Setup) {
  const dom = new JSDOM('<div id="left"></div><div id="right"></div><div id="marker"></div>', {pretendToBeVisual: true}), win = dom.window;
  t.after(() => win.close());
  const right = win.document.getElementById("right")!, marker = win.document.getElementById("marker")!;
  Object.defineProperties(right, {clientWidth: {value: PAGE.width + 56}, clientHeight: {value: 800}});
  // JSDOM ne met rien en page : des feuilles de 1000 px, l'une sous l'autre.
  Object.defineProperties(win.HTMLElement.prototype, {
    offsetHeight: {configurable: true, get() { return this.classList.contains("pdfpage") ? PAGE.height : 0; }},
    offsetTop: {configurable: true, get() { return (Number(this.dataset.page || 1) - 1) * PAGE.height; }},
    scrollIntoView: {configurable: true, value() {}},
  });
  Object.assign(win.HTMLCanvasElement.prototype, {getContext: () => ({scale() {}})});
  win.setInterval = (() => 1) as unknown as typeof win.setInterval;
  const queries: Query[] = [], hints: string[] = [], opened: unknown[][] = [], posted: Message[] = [], marked: Array<number | null> = [];
  let place: {line: number; ch: number} | null = null;
  win.fetch = (async (url: string, request?: {body: string}) => {
    if (!url.startsWith("/synctex")) return {ok: true, json: async () => ({mtime: 1})};
    const query = JSON.parse(request!.body) as Query;
    queries.push(query);
    const answer = await setup.answer(query);
    return {ok: true, json: async () => answer};
  }) as unknown as typeof win.fetch;
  const lines = (setup.source ?? "").split("\n");
  const editor = setup.source === undefined ? null : {
    getWrapperElement: () => win.document.getElementById("left")!,
    getCursor: () => place ?? setup.cursor ?? {line: 0, ch: 0}, lineCount: () => lines.length, getLine: (line: number) => lines[line] ?? "",
    addLineClass: (line: number) => { marked.push(line); }, removeLineClass: (line: number | null) => { if (line === null) marked.length = 0; },
  };
  const itemsOf = (page: number): unknown[] => (setup.printed[page - 1] ?? []).map((str, line) => ({
    str, width: str.length * LETTER, height: 10, transform: [10, 0, 0, 10, LEFT, PAGE.height - heightOf(line)]}));
  const pdf = {numPages: setup.printed.length, getPage: async (page: number) => ({
    getViewport: ({scale}: {scale: number}) => ({width: PAGE.width * scale, height: PAGE.height * scale, transform: [scale, 0, 0, -scale, 0, PAGE.height * scale]}),
    getTextContent: () => setup.readPage?.(page, itemsOf(page)) ?? Promise.resolve({items: itemsOf(page)}),
    render: () => ({promise: Promise.resolve()}),
  })};
  const channel: {onmessage: ((event: {data: Message}) => void) | null; postMessage(message: Message): void} = {onmessage: null, postMessage: (message) => { posted.push(JSON.parse(JSON.stringify(message)) as Message); }};
  const sync = context.PdfSync.createLatexPdfSyncController({
    path: "main.tex", isPdfMode: false, getPdfPath: () => "main.pdf", getZoom: () => 1, getEditor: () => editor,
    right, marker, pdfjs: {getDocument: () => ({promise: Promise.resolve(pdf)})}, channel,
    setState: (_kind: string, message: string) => { hints.push(message); },
    revealLine: (_editor: unknown, line: number, ch: number) => { place = {line, ch}; sync.autoForwardSync(); },
    openFile: (...target: unknown[]) => { opened.push(target); },
    document: win.document, window: win, ...setup.options,
  });
  await sync.loadPdf();
  await flush();
  return {sync, right, marker, queries, hints, opened, posted, marked, channel,
    place: () => place,
    pressInSource() { editor!.getWrapperElement().dispatchEvent(new win.Event("pointerdown", {bubbles: true})); },
    /** Le curseur bouge dans le texte, comme sous un clic. */
    moveTo(line: number, ch: number) { place = {line, ch}; sync.autoForwardSync(); },
    /** Ce que lit l'auteur à droite du curseur. */
    atCursor: () => place && (lines[place.line] ?? "").slice(place.ch),
    markerAt: () => ({page: Number((marker.parentElement as HTMLElement | null)?.dataset.page), y: Number.parseFloat(marker.style.top) + 14}),
    async click(word: string, page = 1) {
      const line = setup.printed[page - 1]!.findIndex((text) => text.includes(word)), text = setup.printed[page - 1]![line]!;
      await sync.synctexEdit(page, LEFT + (text.indexOf(word) + word.length / 2) * LETTER, heightOf(line) - 3);
    },
  };
}

const PARAGRAPH = "La neige fraîche renvoie presque toute la lumière du soleil. Une fine couche de suie suffit "
  + "pourtant à l'assombrir, et la fonte commence alors plus tôt dans la saison.";
const PRINTED = ["La neige fraîche renvoie presque toute la lumière du soleil. Une fine",
  "couche de suie suffit pourtant à l’assombrir, et la fonte commence alors", "plus tôt dans la saison."];

test("la fermeture définitive interrompt les renvois et neutralise les messages déjà en file", async t => {
  const h = await open(t, {source: PARAGRAPH, printed: [PRINTED], answer: () => ({page: 1, y: 60})});
  const win = h.right.ownerDocument.defaultView!;
  const receive = h.channel.onmessage!;
  const sheet = h.right.querySelector<HTMLElement>(".pdfpage")!;
  win.dispatchEvent(new win.PageTransitionEvent("pagehide", {persisted: true}));
  win.dispatchEvent(new win.PageTransitionEvent("pageshow", {persisted: true}));
  assert.equal(sheet.isConnected, true);
  assert.ok(sheet.onclick);
  h.posted.length = 0;
  receive({data: {t: "want-view"}});
  await flush();
  assert.deepEqual(h.posted.map(m => m.t), ["view"]);

  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const requests: Array<{route: string; signal?: AbortSignal | null}> = [];
  win.fetch = async (input, init) => {
    requests.push({route: String(input).split("?")[0]!, signal: init?.signal});
    await gate;
    return {ok: true, json: async () => ({page: 1, y: 60, line: 1, mtime: 2})} as Response;
  };
  h.posted.length = 0;
  const pending = [h.sync.loadPdf(), h.sync.synctexView(), h.sync.whereIs(0)];
  assert.deepEqual(requests.map(r => r.route), ["/statfile", "/synctex", "/synctex"]);
  win.dispatchEvent(new win.PageTransitionEvent("pagehide"));
  release();
  const [, , location] = await Promise.all(pending);
  assert.ok(requests.every(r => r.signal?.aborted));
  assert.equal(location, null);
  assert.equal(h.channel.onmessage, null);
  assert.equal(sheet.isConnected, false);
  assert.equal(sheet.onclick, null);
  assert.equal(h.marker.closest(".pdfpage"), null);
  receive({data: {t: "want-view"}});
  receive({data: {t: "jump", line: 1}});
  await Promise.all([h.sync.synctexView(), h.sync.synctexView(true), h.sync.synctexEdit(1, 10, 10), h.sync.whereIs(0)]);
  assert.equal(requests.length, 3);
  assert.equal(h.place(), null);
  assert.deepEqual([h.posted, h.hints], [[], []]);
});

test("les lectures concurrentes partagent une extraction et seuls les textes récents restent", async (t) => {
  const calls = new Map<number, number>();
  const {sync} = await open(t, {
    printed: Array.from({length: 90}, (_, i) => ["Chapitre " + i]), answer: () => ({}),
    async readPage(page, items) {
      calls.set(page, (calls.get(page) ?? 0) + 1);
      if (page === 90 && calls.get(page) === 1) throw new Error("lecture interrompue");
      return {items};
    },
  });
  const results = await Promise.all(Array.from({length: 20}, () => sync.pageText(18)));
  assert.equal(calls.get(18), 1);
  assert.ok(results.every(items => items?.[0]?.str === "Chapitre 17"));
  for (let page = 19; page <= 70; page++) {
    await sync.pageText(page);
    await sync.pageText(19);
  }
  assert.equal(calls.get(19), 1, "le texte encore demandé reste en cache");
  assert.equal((await sync.pageText(18))[0].str, "Chapitre 17");
  assert.equal(calls.get(18), 2, "une ancienne page peut se relire");
  assert.equal(await sync.pageText(90), null);
  assert.equal((await sync.pageText(90))[0].str, "Chapitre 89");
  assert.equal(calls.get(90), 2);
});

test("la lecture de notes pour un autre PDF libère le document auxiliaire précédent", async (t) => {
  let path = "", destroyed = 0;
  const {sync} = await open(t, {printed: [], answer: () => ({}), options: {
    getPdfPath: () => path,
    pdfjs: {getDocument: () => ({promise: Promise.resolve({
      numPages: 1, destroy() { destroyed++; },
      getPage: async () => ({getTextContent: async () => ({items: [{str: path}]})}),
    })})},
  }});
  path = "premier.pdf";
  assert.equal((await sync.pageText(1))[0].str, path);
  assert.equal(destroyed, 0);
  path = "second.pdf";
  assert.equal((await sync.pageText(1))[0].str, path);
  assert.equal(destroyed, 1);
  await sync.pageText(1);
  assert.equal(destroyed, 1);
});

for (const mode of ["notes", "aperçu"]) test(`${mode} — une page livrée après fermeture ne relance ni extraction ni mesure`, async t => {
  let path = "", release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  const reads = new AbortController();
  const h = await open(t, {printed: [], answer: () => ({}), options: {
    signal: reads.signal,
    getPdfPath: () => path,
    pdfjs: {getDocument: () => ({promise: Promise.resolve({
      numPages: 1,
      async getPage() {
        calls.push("page");
        await pending;
        return {
          getTextContent() { calls.push("texte"); return {items: []}; },
          getViewport() { calls.push("taille"); return PAGE; },
        };
      },
    })})},
  }});
  path = "main.pdf";
  const task = mode === "notes" ? Promise.all([h.sync.pageText(1), h.sync.pageSize(1)]) : h.sync.loadPdf();
  await flush();
  reads.abort();
  release();
  assert.deepEqual(await task, mode === "notes" ? [null, null] : undefined);
  assert.deepEqual(calls, ["page"]);
});

test("clic dans le PDF : au mot, à sa ligne d'aujourd'hui", async (t) => {
  // Quarante lignes ajoutées en tête depuis la compilation : SyncTeX dit encore 3.
  const added = Array.from({length: 40}, (_, index) => `% note ${index}`);
  const h = await open(t, {source: [...added, "\\section{Neige}", "", PARAGRAPH].join("\n"), printed: [["1 Neige", "", ...PRINTED]],
    answer: () => ({line: 3, sameFile: true, source: "/projet/main.tex"}),
    options: {lines: {then: (line: number) => line - 40, now: (line: number) => line + 40}}});
  await h.click("assombrir");
  assert.match(h.atCursor()!, /^assombrir, et la fonte/);
  assert.deepEqual(h.place()!.line, 42);
  assert.deepEqual(h.marked, [42], "une seule ligne éclairée");
  await h.click("Neige");
  assert.equal(h.place()!.line, 40);
  assert.deepEqual(h.marked, [40]);
});

test("clic dans le PDF : un chapitre s'ouvre au mot cliqué", async (t) => {
  const chapter = ["\\chapter{Neige}", "", PARAGRAPH].join("\n"), source = "/projet/chapitres/neige.tex";
  const h = await open(t, {source: "\\include{chapitres/neige}", printed: [PRINTED], answer: () => ({line: 3, sameFile: false, source}),
    options: {readFile: async (file: string) => { assert.equal(file, source); return chapter; }}});
  await h.click("fonte");
  assert.deepEqual(h.opened, [[source, 3, PARAGRAPH.indexOf("fonte")]]);
  assert.equal(h.place(), null, "l'onglet courant ne bouge pas");
});

test("clic dans le PDF : un chapitre illisible s'ouvre quand même, à sa ligne", async (t) => {
  const source = "/projet/chapitres/neige.tex";
  const h = await open(t, {source: "", printed: [PRINTED], answer: () => ({line: 3, sameFile: false, source}),
    options: {readFile: async () => { throw new Error("disque lent"); }}});
  await h.click("fonte");
  assert.deepEqual(h.opened, [[source, 3, 0]]);
});

test("clic dans la table des matières : le titre dans le texte, jamais le fichier de LaTeX", async (t) => {
  const source = ["\\tableofcontents", "\\section{Fonte de la neige au printemps}", PARAGRAPH].join("\n");
  const h = await open(t, {source, printed: [["Table des matières", "1 Fonte de la neige au printemps . . . . 4"]],
    answer: () => ({line: 7, sameFile: false, source: "/projet/main.toc"})});
  await h.click("printemps");
  assert.deepEqual(h.opened, []);
  assert.equal(h.place()?.line, 1);
  // Un titre d'un autre chapitre : on le dit, sans ouvrir ni sauter au hasard.
  const other = await open(t, {source: PARAGRAPH, printed: [["Table des matières", "2 Bilan radiatif des glaciers de montagne . . . . 9"]],
    answer: () => ({line: 7, sameFile: false, source: "/projet/main.toc"})});
  await other.click("radiatif");
  assert.deepEqual([other.opened, other.place()], [[], null]);
  assert.match(other.hints.at(-1)!, /écrit par LaTeX/);
});

test("clic dans le PDF : seule la dernière demande compte", async (t) => {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let asked = 0;
  const h = await open(t, {source: PARAGRAPH, printed: [PRINTED], answer: async () => {
    if ((asked += 1) === 1) await gate;
    return {line: 1, sameFile: true, source: "/projet/main.tex"};
  }});
  const late = h.click("neige");
  await h.click("suie");
  assert.match(h.atCursor()!, /^suie suffit/);
  release();
  await late;
  assert.match(h.atCursor()!, /^suie suffit/, "une réponse en retard ne déplace plus rien");
});

test("un mouvement dans le texte pendant la lecture d'un chapitre empêche son ouverture", async (t) => {
  let begin!: () => void, release!: () => void;
  const reading = new Promise<void>((resolve) => { begin = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  const h = await open(t, {source: "Chapitre", printed: [PRINTED],
    answer: () => ({line: 1, source: "/projet/neige.tex", sameFile: false}),
    options: {readFile: async () => { begin(); await held; return PARAGRAPH; }}});
  const late = h.click("suie");
  await reading;
  h.moveTo(0, 3);
  release();
  await late;
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.place(), {line: 0, ch: 3});
});

test("changer de PDF pendant un renvoi invalide le clic sur l'ancienne version", async (t) => {
  let path = "main.pdf";
  const h = await open(t, {source: PARAGRAPH, printed: [PRINTED], answer: () => ({line: 1, sameFile: true}),
    options: {getPdfPath: () => path}});
  const late = h.click("suie");
  path = "autre.pdf";
  await late;
  assert.equal(h.place(), null);
});

test("une demande explicite vers le PDF ne pose pas le repère d'un curseur déjà déplacé", async (t) => {
  const h = await open(t, {source: PARAGRAPH, printed: [PRINTED], answer: () => ({page: 1, y: 60})});
  h.posted.length = 0;
  const late = h.sync.synctexView();
  h.moveTo(0, 10);
  await late;
  assert.deepEqual(h.posted, []);
});

test("revenir au PDF après un clic garde la page lue si le curseur est resté au même endroit", async (t) => {
  const h = await open(t, {source: PARAGRAPH, printed: [PRINTED, ["Une autre page"]], answer: () => ({page: 1, y: 60})});
  const win = h.right.ownerDocument.defaultView!;
  h.queries.length = 0;
  h.right.scrollTop = PAGE.height;
  h.right.dispatchEvent(new win.Event("pointerdown", {bubbles: true}));
  win.dispatchEvent(new win.Event("blur"));
  h.sync.handleResize(h.right.clientWidth, true);
  // Laisser passer le setTimeout(…, 0) du suivi après redimensionnement.
  await new Promise<void>((done) => win.setTimeout(done, 0));
  assert.deepEqual(h.queries, []);
  assert.equal(h.right.scrollTop, PAGE.height);
});

test("un appui dans la source annule un renvoi explicite avant même le déplacement du curseur", async (t) => {
  const h = await open(t, {source: PARAGRAPH, printed: [PRINTED], answer: () => ({line: 1, sameFile: true})});
  const late = h.click("suie");
  h.pressInSource();
  await late;
  assert.equal(h.place(), null);
});

test("un petit mouvement conserve le suivi automatique du même passage", async (t) => {
  const h = await open(t, {source: PARAGRAPH, printed: [PRINTED], answer: () => ({page: 1, y: 60})});
  h.posted.length = 0;
  const late = h.sync.synctexView(true);
  h.pressInSource();
  h.moveTo(0, 4);
  await late;
  assert.deepEqual(h.posted.map(({t}) => t), ["view"]);
});

test("clic dans le PDF : serveur muet, un message et rien d'autre", async (t) => {
  const h = await open(t, {source: PARAGRAPH, printed: [PRINTED], answer: async () => { throw new Error("arrêté"); }});
  await h.click("neige");
  assert.equal(h.place(), null);
  assert.match(h.hints.at(-1)!, /ne répond pas/);
  await h.sync.synctexView();
  assert.equal(h.hints.length, 2);
  await h.sync.synctexView(true);
  assert.equal(h.hints.length, 2, "le suivi du curseur ne dérange personne");
});

test("clic dans un PDF ouvert à part : l'éditeur va au mot, ou ouvre le chapitre", async (t) => {
  const passage = {text: PRINTED.join("\n"), at: PRINTED.join("\n").indexOf("couche")}, source = "/projet/chapitres/neige.tex";
  const h = await open(t, {source: PARAGRAPH, printed: [PRINTED], answer: () => ({}),
    options: {readFile: async () => ["\\chapter{Neige}", PARAGRAPH].join("\n")}});
  h.channel.onmessage!({data: {t: "jump", line: 1, sameFile: true, source: "/projet/main.tex", passage}});
  await flush();
  assert.match(h.atCursor()!, /^couche de suie/);
  h.channel.onmessage!({data: {t: "jump", line: 2, sameFile: false, source, passage}});
  await flush();
  assert.deepEqual(h.opened, [[source, 2, PARAGRAPH.indexOf("couche")]]);
  // Et le lecteur sans éditeur transmet le mot, pas seulement la ligne.
  const reader = await open(t, {printed: [PRINTED], answer: () => ({line: 1, sameFile: true, source: "/projet/main.tex"})});
  await reader.click("couche");
  const sent = reader.posted.at(-1) as Message & {line: number; passage: {text: string; at: number}};
  assert.deepEqual([sent.t, sent.line], ["jump", 1]);
  const {text, at} = sent.passage;
  assert.equal(/\S*$/.exec(text.slice(0, at))![0] + /^\S*/.exec(text.slice(at))![0], "couche");
});

test("du curseur au PDF : la ligne du mot, demandée dans le texte compilé", async (t) => {
  const source = ["% une ligne de plus", PARAGRAPH].join("\n");
  const h = await open(t, {source, cursor: {line: 1, ch: PARAGRAPH.indexOf("saison")}, printed: [["Avant-propos"], PRINTED],
    answer: () => ({page: 2, y: heightOf(0)}), options: {lines: {then: (line: number) => line - 1, now: (line: number) => line + 1}}});
  await h.sync.synctexView();
  assert.equal(h.queries[0]!.line, 1, "la ligne qu'elle avait à la compilation");
  assert.deepEqual(h.markerAt(), {page: 2, y: heightOf(2)});
  assert.deepEqual(h.posted, [{t: "view", page: 2, y: heightOf(2)}], "le PDF ouvert à part reçoit le même endroit");
  assert.equal(h.right.scrollTop, 1000 + heightOf(2) - 400, "la page est centrée sur le repère");
});

test("du curseur au PDF : un passage déjà sous les yeux ne bouge pas", async (t) => {
  let y = heightOf(6);
  const h = await open(t, {source: "Rien de commun.", printed: [Array.from({length: 40}, (_, line) => `Ligne imprimée ${line}`)], answer: () => ({page: 1, y})});
  h.right.scrollTop = 30;
  await h.sync.synctexView(true);
  assert.deepEqual([h.right.scrollTop, h.markerAt().y], [30, heightOf(6)]);
  // Le curseur avance dans la même ligne : pas de nouvel éclair.
  h.marker.classList.remove("on");
  await h.sync.synctexView(true);
  assert.equal(h.marker.classList.contains("on"), false);
  await h.sync.synctexView();
  assert.equal(h.marker.classList.contains("on"), true, "demandé exprès : le repère se montre");
  y = heightOf(44);
  await h.sync.synctexView(true);
  assert.equal(h.right.scrollTop, heightOf(44) - 400);
});

test("une page de PDF lente ne retient aucun renvoi", {timeout: 10_000}, async (t) => {
  const h = await open(t, {source: ["Un.", "", PARAGRAPH].join("\n"), cursor: {line: 2, ch: 90}, printed: [PRINTED],
    answer: ({dir}) => dir === "view" ? {page: 1, y: heightOf(0)} : {line: 3, sameFile: true, source: "/projet/main.tex"},
    readPage: () => new Promise(() => {})});
  await h.click("suie");
  assert.deepEqual(h.place(), {line: 2, ch: 0}, "à défaut du mot, sa ligne");
  await h.sync.synctexView();
  assert.deepEqual(h.markerAt(), {page: 1, y: heightOf(0)});
});

test("un clic dans le PDF n'est pas perdu quand le PDF, au même moment, suit le curseur", async (t) => {
  const h = await open(t, {source: ["Un.", "", PARAGRAPH].join("\n"), printed: [PRINTED], answer: async ({dir}) => {
    if (dir === "view") return {page: 1, y: heightOf(0)};
    await new Promise((resolve) => setTimeout(resolve, 500)); // la première lecture du SyncTeX d'une thèse
    return {line: 3, sameFile: true, source: "/projet/main.tex"};
  }});
  h.moveTo(2, 2); // le PDF le suit 350 ms plus tard, pendant que le clic cherche
  await h.click("suie");
  assert.match(h.atCursor()!, /^suie suffit/);
});

test("le PDF suit le curseur, mais pas celui qu'un clic dans le PDF vient de poser", async (t) => {
  const h = await open(t, {source: ["Un.", "", PARAGRAPH].join("\n"), printed: [PRINTED, ["Autre page"]],
    answer: ({dir}) => dir === "view" ? {page: 1, y: heightOf(0)} : {line: 3, sameFile: true, source: "/projet/main.tex"}});
  const asked = (): number => h.queries.filter(({dir}) => dir === "view").length;
  h.queries.length = 0; // le PDF a paru au passage du curseur
  await h.click("suie");
  h.right.scrollTop = 1200; // la main continue de lire plus loin
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.deepEqual([asked(), h.right.scrollTop], [0, 1200]);
  h.moveTo(2, 2);
  await new Promise((resolve) => setTimeout(resolve, 450));
  await flush();
  assert.equal(asked(), 1);
  assert.equal(h.markerAt().page, 1);
});
