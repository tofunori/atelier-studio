import assert from "node:assert/strict";
import test, {type TestContext} from "node:test";
import {fileURLToPath} from "node:url";
import {isDeepStrictEqual} from "node:util";
import vm from "node:vm";
import {build} from "esbuild";
import {JSDOM} from "jsdom";

const source = (await build({entryPoints: [fileURLToPath(new URL("../../src/studio/features/latex/annotations.ts", import.meta.url))],
  bundle: true, write: false, format: "iife", globalName: "Editor"})).outputFiles[0].text;
const tex = "tex-comments:paper.tex", pdf = "paper.pdf";
const from = {line: 0, ch: 0}, to = {line: 0, ch: 7};
const comment = (id: string) => ({id, from, to, kind: "comment", text: "Passage", comment: id});
const pdfComment = (note: string) => ({id: "p", page: 1, rects: [[0.1, 0.1, 0.3, 0.1]], kind: "comment", text: "Passage", note});
type PdfNote = ReturnType<typeof pdfComment> & {color?: string};
type PdfWrite = {rel: string; annots: PdfNote[]; known: string[]; expectedAnnotation: PdfNote};
const settled = () => new Promise<void>(resolve => setImmediate(resolve));

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return {promise, resolve};
}

function fixture(t: TestContext) {
  const dom = new JSDOM('<div id="pop"></div><div id="panel"></div><button id="notes"></button>',
    {runScripts: "outside-only", pretendToBeVisual: true, url: "http://localhost"});
  t.after(() => dom.window.close());
  const win = dom.window, doc = win.document;
  const lifetime = new win.AbortController();
  vm.runInContext(source, dom.getInternalVMContext());
  const timers = new Map<number, number>();
  let serial = 0;
  let poll: () => void;
  win.setInterval = (callback, delay) => {
    if (delay === 2500) poll = callback as () => void;
    timers.set(++serial, Number(delay));
    return serial;
  };
  win.clearInterval = id => { if (id !== undefined) timers.delete(id); };
  const stored: Record<string, unknown[]> = {[tex]: [], [pdf]: []};
  const reads: string[] = [];
  const pdfWrites: PdfNote[] = [], attempts: PdfWrite[] = [];
  const messages: unknown[] = [], errors: string[] = [];
  const state = {
    stamp: 0 as unknown, invalid: "" as "" | "503" | "malformed", failWrites: false,
    pause: null as null | ((rel: string) => Promise<void>),
    beforeWrite: null as null | (() => void), loseAck: false, invalidTexAck: false,
    lastPdfRead: undefined as AbortSignal | null | undefined, requests: 0,
  };
  win.fetch = async (input, options) => {
    state.requests++;
    const url = new URL(String(input), win.location.href), rel = url.searchParams.get("rel") || "";
    if (url.pathname === "/pdfannot-stamp") return Response.json({stamp: state.stamp});
    if (url.pathname !== "/pdfannot") return new Response(null, {status: 404});
    if (options?.method === "POST") {
      if (state.failWrites) return new Response(null, {status: 503});
      const body = JSON.parse(String(options.body));
      if (body.rel === tex && state.invalidTexAck) return Response.json({ok: false});
      if (body.rel === pdf) {
        attempts.push(body);
        state.beforeWrite?.();
        // Comme /pdfannot, accepter aussi la répétition d'une écriture
        // déjà appliquée dont l'accusé de réception a été perdu.
        const actual = stored[pdf][0];
        if (body.expectedAnnotation && !isDeepStrictEqual(actual, body.expectedAnnotation)
          && !isDeepStrictEqual(actual, body.annots[0])) return new Response(null, {status: 409});
        pdfWrites.push(...(body.annots || []));
        stored[pdf] = body.annots || [];
        if (state.loseAck) throw new TypeError("Réponse interrompue");
      }
      return Response.json({ok: true});
    }
    reads.push(rel);
    if (rel === pdf) state.lastPdfRead = options?.signal;
    const annots = structuredClone(stored[rel] || []);
    if (state.pause) await state.pause(rel);
    if (state.invalid === "503") return new Response(null, {status: 503});
    if (state.invalid === "malformed") return Response.json({annots: null});
    return Response.json({annots});
  };
  const editor = {
    getValue: () => "Passage courant", getRange: () => "Passage", on() {}, charCoords: () => ({left: 40, top: 80, bottom: 100}),
    markText: () => ({clear() {}, find: () => ({from, to})}), setBookmark: () => ({clear() {}, find: () => to}),
  };
  const pdfNotes = {pdfRel: async () => pdf, sourceLine: async () => 1, sourceView: async () => ({page: 1, y: 50})};
  const notes = win.Editor.createLatexAnnotationsController({
    path: "paper.tex", getEditor: () => editor, document: doc, window: win,
    postToHost: (message: unknown) => messages.push(message), onError: (message: string) => errors.push(message),
    popover: doc.getElementById("pop"), panel: doc.getElementById("panel"), button: doc.getElementById("notes"),
    pdfNotes, readSignal: lifetime.signal,
  });
  const start = async () => { notes.bind(); await notes.load(); await settled(); reads.length = 0; };
  const tick = async () => { poll(); await settled(); };
  const comments = () => Array.from(notes.annotations(), (entry: {comment: string}) => entry.comment).sort();
  const write = async (comment: string, action = ".note-keep") => {
    notes.focus(notes.annotations()[0].id);
    doc.querySelector("textarea")!.value = comment;
    doc.querySelector<HTMLButtonElement>(action)!.click();
    await settled();
  };
  return {notes, pdfNotes, stored, state, reads, start, tick, comments, write, doc, messages, errors, pdfWrites, attempts,
    timers, close: () => lifetime.abort()};
}

test("LaTeX : à la fermeture, le studio arrête ses veilles et oublie même les repères arrivés en retard", async t => {
  const {notes, stored, state, start, tick, close, timers} = fixture(t);
  stored[pdf] = [pdfComment("PDF"), {...pdfComment(""), id: "marque", kind: "hl"}];
  await start();
  assert.equal(notes.layerNotes().length, 1);
  assert.equal(notes.pdfMarks().length, 1);
  assert.equal(Object.keys(notes.marks()).length, 1);
  assert.ok(timers.size >= 2);
  const gate = deferred();
  state.pause = async rel => { if (rel === pdf) await gate.promise; };
  const pending = notes.refreshPdfNotes(true);
  await settled();
  const before = state.requests;
  close();
  gate.resolve();
  await pending;
  await tick();
  await notes.refreshPdfNotes(true);
  assert.equal(timers.size, 0);
  assert.equal(state.lastPdfRead?.aborted, true);
  assert.equal(state.requests, before);
  assert.equal(notes.layerNotes().length, 0);
  assert.equal(notes.pdfMarks().length, 0);
  assert.equal(Object.keys(notes.marks()).length, 0);
});

test("LaTeX : fermer pendant la relecture nécessaire à une écriture n'annule pas la sauvegarde", async t => {
  const {notes, stored, state, start, close, pdfWrites, write} = fixture(t);
  stored[pdf] = [pdfComment("original")];
  await start();
  const gate = deferred();
  state.pause = async rel => { if (rel === pdf) await gate.promise; };
  await write("dernière saisie");
  assert.equal(pdfWrites.length, 0);
  close();
  assert.ok(!state.lastPdfRead?.aborted);
  gate.resolve();
  await settled();
  assert.equal(pdfWrites[0]?.note, "dernière saisie");
  assert.equal(notes.layerNotes().length, 0);
});

test("LaTeX : une réponse HTTP sans validation explicite ne transmet pas la note source au chat", async t => {
  const {stored, start, state, write, messages, doc} = fixture(t);
  stored[tex] = [comment("initial")];
  await start();
  state.invalidTexAck = true;
  await write("texte local", ".note-chat");
  assert.deepEqual(messages, []);
  assert.equal(doc.getElementById("pop")!.style.display, "block");
  assert.equal(doc.querySelector("textarea")!.value, "texte local");
  assert.match(doc.querySelector("[role=status]")!.textContent!, /impossible/i);
});

test("LaTeX : la ronde demandée du PDF attend le chargement de la dernière compilation", async t => {
  const {stored, start, state, notes, messages, doc} = fixture(t);
  const first = deferred(), latest = deferred();
  const storage = doc.defaultView!.localStorage;
  const key = "atelier.texReview:paper.tex";
  storage.setItem(key, String(Date.now()));
  stored[pdf] = [pdfComment("ancienne version")];
  state.pause = async rel => { if (rel === pdf) await first.promise; };
  await start();
  stored[pdf] = [pdfComment("version courante")];
  state.pause = async rel => { if (rel === pdf) await latest.promise; };
  const refresh = notes.refreshPdfNotes(true);
  await settled();
  first.resolve();
  await settled();
  assert.equal(messages.length, 0);
  assert.ok(storage.getItem(key));
  latest.resolve();
  await refresh;
  await settled();
  assert.equal(messages.length, 1);
  assert.equal(storage.getItem(key), null);
  assert.match(JSON.stringify(messages), /version courante/);
  await notes.refreshPdfNotes(true);
  assert.equal(messages.length, 1);
});

test("LaTeX : la première écriture après un store vide arrive côté source et PDF", async t => {
  const {stored, state, reads, start, tick, comments, notes} = fixture(t);
  await start();
  stored[tex] = [comment("source")];
  stored[pdf] = [pdfComment("pdf")];
  state.stamp = 1;
  await tick();
  assert.deepEqual(comments(), ["pdf", "source"]);
  assert.equal(notes.layerNotes().length, 2, "la couche PDF situe aussi la nouvelle note source");
  await tick();
  assert.deepEqual(reads.sort(), [pdf, tex]);
});

test("LaTeX : une panne à l'ouverture se répare au contrôle suivant sans intervention", async t => {
  const {stored, state, start, tick, comments} = fixture(t);
  stored[tex] = [comment("source")];
  stored[pdf] = [pdfComment("pdf")];
  state.stamp = 1;
  state.invalid = "503";
  await start();
  assert.deepEqual(comments(), []);
  state.invalid = "";
  await tick();
  assert.deepEqual(comments(), ["pdf", "source"]);
});

for (const invalid of ["503", "malformed"] as const) {
  const problem = invalid === "503" ? "erreur 503" : "réponse sans liste";
  test(`LaTeX : une ${problem} garde les notes et se retente au même stamp`, async t => {
    const {stored, state, start, tick, comments} = fixture(t);
    stored[tex] = [comment("ici")];
    stored[pdf] = [pdfComment("ancien")];
    state.stamp = 1;
    await start();
    stored[tex].push(comment("ailleurs"));
    stored[pdf] = [pdfComment("récent")];
    state.stamp = 2;
    state.invalid = invalid;
    await tick();
    assert.deepEqual(comments(), ["ancien", "ici"]);
    state.invalid = "";
    await tick();
    assert.deepEqual(comments(), ["ailleurs", "ici", "récent"]);
  });
}

test("LaTeX : le stamp invalide ne vaut pas le zéro d'un store supprimé", async t => {
  const {stored, state, reads, start, tick, comments} = fixture(t);
  stored[pdf] = [pdfComment("ancien")];
  state.stamp = 1;
  await start();
  stored[pdf] = [];
  state.stamp = null;
  await tick();
  assert.deepEqual(reads, []);
  assert.deepEqual(comments(), ["ancien"]);
  state.stamp = 0;
  await tick();
  assert.deepEqual(comments(), []);
});

test("LaTeX : une note de l'agent retirée du store puis rétablie redevient visible", async t => {
  const {stored, state, start, tick, comments} = fixture(t);
  const agent = {...comment("agent"), by: "agent"};
  stored[tex] = [agent];
  state.stamp = 1;
  await start();
  stored[tex] = [];
  state.stamp = 0;
  await tick();
  assert.deepEqual(comments(), []);
  stored[tex] = [agent];
  state.stamp = 1;
  await tick();
  assert.deepEqual(comments(), ["agent"]);
});

test("LaTeX : une relecture explicite du PDF prime sur un contrôle périodique retardé", async t => {
  const {stored, state, start, tick, comments, notes} = fixture(t);
  state.stamp = 1;
  await start();
  stored[pdf] = [pdfComment("dépassé")];
  state.stamp = 2;
  const gate = deferred();
  state.pause = async rel => { if (rel === pdf) await gate.promise; };
  await tick();
  state.pause = null;
  stored[pdf] = [pdfComment("récent")];
  state.stamp = 3;
  const fresh = notes.refreshPdfNotes(true);
  await settled();
  gate.resolve();
  await fresh;
  await settled();
  assert.deepEqual(comments(), ["récent"]);
});

test("LaTeX : un contrôle PDF lent ne bloque ni ne multiplie les relectures de la source", async t => {
  const {stored, state, reads, start, tick, comments} = fixture(t);
  await start();
  const gate = deferred();
  state.pause = async rel => { if (rel === pdf) await gate.promise; };
  state.stamp = 1;
  stored[pdf] = [pdfComment("pdf")];
  stored[tex] = [comment("source")];
  await tick();
  await tick();
  assert.deepEqual(reads.sort(), [pdf, tex]);
  assert.deepEqual(comments(), ["source"]);
  gate.resolve();
  await settled();
  assert.deepEqual(comments(), ["pdf", "source"]);
});

test("LaTeX : une réponse SyncTeX retardée ne remplace pas la page d'une nouvelle compilation", async t => {
  const {stored, start, pdfNotes, notes} = fixture(t);
  stored[tex] = [comment("source")];
  const gate = deferred<{page: number; y: number}>();
  pdfNotes.sourceView = () => gate.promise;
  await start();
  pdfNotes.sourceView = async () => ({page: 2, y: 50});
  const fresh = notes.refreshPdfNotes(true);
  await settled();
  gate.resolve({page: 1, y: 50});
  await fresh;
  await settled();
  assert.equal(notes.layerNotes()[0].page, 2);
});

test("LaTeX : la dernière couche lisible reste en place si la relecture après compilation échoue", async t => {
  const {stored, state, start, tick, pdfNotes, notes} = fixture(t);
  stored[tex] = [comment("source")];
  state.stamp = 1;
  await start();
  pdfNotes.sourceView = async () => { throw new Error("hors connexion"); };
  state.invalid = "503";
  await notes.refreshPdfNotes(true);
  assert.equal(notes.layerNotes()[0]?.page, 1);
  state.invalid = "";
  pdfNotes.sourceView = async () => ({page: 2, y: 50});
  await tick();
  assert.equal(notes.layerNotes()[0]?.page, 2);
});

test("LaTeX : une écriture locale invalide la relecture de la source en cours, reprise au même stamp", async t => {
  const {stored, state, start, tick, notes, comments} = fixture(t);
  state.stamp = 1;
  stored[tex] = [comment("ici")];
  await start();
  const gate = deferred();
  state.pause = async rel => { if (rel === tex) await gate.promise; };
  state.stamp = 2;
  stored[tex].push(comment("dépassé"));
  await tick();
  state.failWrites = true;
  notes.setColor("ici", "red");
  await settled();
  state.pause = null;
  stored[tex] = [comment("ici"), comment("récent")];
  gate.resolve();
  await settled();
  assert.deepEqual(comments(), ["ici"]);
  await tick();
  assert.deepEqual(comments(), ["ici", "récent"]);
  assert.equal(notes.annotations().find(a => a.id === "ici").color, "red");
});

test("LaTeX : une modification locale non enregistrée survit à la réponse PDF tardive et aux suivantes", async t => {
  const {stored, state, start, tick, notes} = fixture(t);
  state.stamp = 1;
  stored[pdf] = [pdfComment("pdf")];
  await start();
  const gate = deferred();
  state.pause = async rel => { if (rel === pdf) await gate.promise; };
  state.stamp = 2;
  await tick();
  state.failWrites = true;
  notes.setColor(notes.annotations()[0].id, "red");
  await settled();
  state.pause = null;
  gate.resolve();
  await settled();
  assert.equal(notes.annotations()[0].color, "red");
  state.stamp = 3;
  stored[pdf] = [pdfComment("texte distant")];
  await tick();
  assert.equal(notes.annotations()[0].color, "red");
  assert.equal(notes.annotations()[0].comment, "texte distant");
});

test("LaTeX : un 503 à la relecture avant écriture n'envoie rien au chat et garde le brouillon", async t => {
  const {stored, state, start, write, tick, doc, messages, notes, pdfWrites} = fixture(t);
  stored[pdf] = [pdfComment("ancien")];
  await start();
  state.invalid = "503";
  await write("texte local", ".note-chat");
  assert.deepEqual(messages, []);
  assert.deepEqual(pdfWrites, []);
  assert.equal(doc.getElementById("pop")!.style.display, "block");
  assert.equal(doc.querySelector("textarea")!.value, "texte local");
  assert.match(doc.querySelector("[role=status]")!.textContent!, /impossible/i);
  state.invalid = "";
  state.stamp = 1;
  stored[pdf] = [{...pdfComment("ancien"), color: "blue"}];
  await tick();
  assert.equal(notes.annotations()[0].comment, "texte local");
  assert.equal(notes.annotations()[0].color, "blue");
  doc.querySelector<HTMLButtonElement>(".note-keep")!.click();
  await settled();
  assert.deepEqual(pdfWrites, [{...pdfComment("texte local"), color: "blue"}]);
  assert.equal(doc.getElementById("pop")!.style.display, "none");
});

test("LaTeX : recolorer une note n'écrase pas un texte modifié ailleurs depuis la lecture", async t => {
  const {notes, stored, start, pdfWrites} = fixture(t);
  stored[pdf] = [pdfComment("ancien")];
  await start();
  stored[pdf] = [pdfComment("modifié ailleurs")];
  notes.setColor(notes.annotations()[0].id, "red");
  await settled();
  assert.deepEqual(pdfWrites, [{...pdfComment("modifié ailleurs"), color: "rgba(255,140,160,.40)"}]);
});

test("LaTeX : modifier un commentaire conserve la couleur distante, même avant le prochain contrôle", async t => {
  const {stored, start, write, pdfWrites} = fixture(t);
  stored[pdf] = [pdfComment("ancien")];
  await start();
  stored[pdf] = [{...pdfComment("ancien"), color: "green"}];
  await write("texte local");
  assert.deepEqual(pdfWrites, [{...pdfComment("texte local"), color: "green"}]);
});

test("LaTeX : deux commentaires concurrents restent distincts, y compris après le contrôle périodique", async t => {
  const {stored, start, write, pdfWrites, notes, state, doc, tick} = fixture(t);
  stored[pdf] = [pdfComment("ancien")];
  await start();
  stored[pdf] = [pdfComment("ailleurs")];
  await write("ici");
  assert.deepEqual(pdfWrites, []);
  assert.equal(doc.querySelector("textarea")!.value, "ici");
  assert.match(doc.querySelector("[role=status]")!.textContent!, /ailleurs/);
  state.stamp = 1;
  await tick();
  assert.equal(notes.annotations()[0].comment, "ici");
  doc.querySelector<HTMLButtonElement>(".note-keep")!.click();
  await settled();
  assert.deepEqual(pdfWrites, []);
  assert.deepEqual(stored[pdf], [pdfComment("ailleurs")]);
});

test("LaTeX : une couleur concurrente est signalée et la teinte du PDF n'est pas écrasée", async t => {
  const {stored, start, state, notes, tick, errors, pdfWrites} = fixture(t);
  stored[pdf] = [pdfComment("ancien")];
  await start();
  stored[pdf] = [{...pdfComment("ailleurs"), color: "green"}];
  notes.setColor(notes.annotations()[0].id, "red");
  await settled();
  assert.match(errors.at(-1)!, /ailleurs/);
  state.stamp = 1;
  await tick();
  assert.deepEqual(pdfWrites, []);
  assert.equal(notes.annotations()[0].color, "red");
  assert.equal(notes.annotations()[0].comment, "ailleurs");
  assert.deepEqual(stored[pdf], [{...pdfComment("ailleurs"), color: "green"}]);
});

test("LaTeX : un conflit entre le GET et le POST conserve le brouillon et la correction distante", async t => {
  const {stored, state, start, write, attempts, doc, messages} = fixture(t);
  const known = {...pdfComment("ancien"), extension: {custom: 42}};
  stored[pdf] = [known];
  await start();
  state.beforeWrite = () => { stored[pdf] = [pdfComment("arrivée avant le POST")]; };
  await write("ici", ".note-chat");
  assert.deepEqual(attempts, [{rel: pdf, annots: [{...known, note: "ici"}], known: ["p"], expectedAnnotation: known}]);
  assert.deepEqual(stored[pdf], [pdfComment("arrivée avant le POST")]);
  assert.deepEqual(messages, []);
  assert.match(doc.querySelector("[role=status]")!.textContent!, /ailleurs/);
  assert.equal(doc.querySelector("textarea")!.value, "ici");
});

test("LaTeX : une suppression en conflit ne cible jamais la nouvelle version après relecture", async t => {
  const {stored, state, start, notes, tick, attempts, errors, comments} = fixture(t);
  const known = {...pdfComment("ancien"), extension: ["brut"]};
  const remove = {rel: pdf, annots: [], known: ["p"], expectedAnnotation: known};
  stored[pdf] = [known];
  await start();
  state.beforeWrite = () => { stored[pdf] = [pdfComment("corrigé ailleurs")]; };
  notes.drop(notes.annotations()[0].id);
  await settled();
  assert.deepEqual(attempts, [remove]);
  assert.match(errors.at(-1)!, /ailleurs/);
  state.beforeWrite = null;
  state.stamp = 1;
  await tick();
  assert.deepEqual(comments(), []);
  notes.highlight({from, to, text: "Passage"}, "green");
  await settled();
  assert.deepEqual(attempts, [remove, remove]);
  assert.deepEqual(stored[pdf], [pdfComment("corrigé ailleurs")]);
});

test("LaTeX : la perte de l'accusé de suppression ne fait ni oublier ni répéter indéfiniment le retrait", async t => {
  const {stored, state, start, notes, attempts, tick} = fixture(t);
  const known = pdfComment("ancien");
  const remove = {rel: pdf, annots: [], known: ["p"], expectedAnnotation: known};
  stored[pdf] = [known];
  await start();
  state.loseAck = true;
  notes.drop(notes.annotations()[0].id);
  await settled();
  assert.deepEqual(stored[pdf], []);
  state.loseAck = false;
  state.stamp = 1;
  await tick();
  notes.highlight({from, to, text: "Passage"}, "green");
  await settled();
  notes.highlight({from, to, text: "Passage"}, "blue");
  await settled();
  assert.deepEqual(attempts, [remove, remove]);
  assert.deepEqual(stored[pdf], []);
});

test("LaTeX : réessayer depuis la fiche de suppression ne peut pas effacer une version corrigée ailleurs", async t => {
  const {stored, state, start, notes, tick, attempts, doc} = fixture(t);
  const known = pdfComment("original");
  stored[pdf] = [known];
  await start();
  notes.focus(notes.annotations()[0].id);
  stored[pdf] = [pdfComment("corrigé ailleurs")];
  const remove = doc.querySelector<HTMLButtonElement>(".delete-note")!;
  remove.click();
  await settled();
  assert.match(doc.querySelector("[role=status]")!.textContent!, /ailleurs/);
  state.stamp = 1;
  await tick();
  remove.click();
  await settled();
  assert.deepEqual(attempts.map(request => request.expectedAnnotation), [known, known]);
  assert.deepEqual(stored[pdf], [pdfComment("corrigé ailleurs")]);
});

test("LaTeX : une modification déjà appliquée peut être confirmée après perte de l'accusé", async t => {
  const {stored, state, start, write, doc, attempts, messages} = fixture(t);
  stored[pdf] = [pdfComment("original")];
  await start();
  state.loseAck = true;
  await write("ici", ".note-chat");
  assert.deepEqual(messages, []);
  assert.deepEqual(stored[pdf], [pdfComment("ici")]);
  state.loseAck = false;
  doc.querySelector<HTMLButtonElement>(".note-chat")!.click();
  await settled();
  assert.equal(messages.length, 1);
  assert.deepEqual(attempts.map(request => request.expectedAnnotation), [pdfComment("original"), pdfComment("ici")]);
  assert.deepEqual(stored[pdf], [pdfComment("ici")]);
});
