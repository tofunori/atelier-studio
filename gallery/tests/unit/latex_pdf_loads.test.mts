import assert from "node:assert/strict";
import test from "node:test";
import {createPdfLoads} from "../../src/studio/features/latex/pdf_loads.ts";

type Doc = {name: string; destroy?(): void};
function task() {
  let resolve!: (pdf: Doc) => void, reject!: (error: Error) => void;
  const promise = new Promise<Doc>((yes, no) => {resolve = yes; reject = no;});
  let destroyed = 0;
  return {promise, resolve, reject, destroy() {destroyed++;}, destroyed: () => destroyed};
}

test("un nouveau téléchargement ne détruit ni le PDF affiché ni les notes en cours de lecture", async () => {
  const loads = createPdfLoads<Doc>();
  const current = task(), slow = task(), newer = task(), notes = task();
  let proxyDestroyed = 0;
  const shown = {name: "affiché", destroy() {proxyDestroyed++;}};
  current.resolve(shown);
  await loads.load("preview", current);
  const waiting = loads.load("preview", slow);
  const reading = loads.load("notes", notes);
  const next = loads.load("preview", newer);
  assert.equal(slow.destroyed(), 1);
  assert.equal(current.destroyed(), 0);
  assert.equal(notes.destroyed(), 0);
  slow.resolve({name: "retard"});
  await assert.rejects(waiting, /interrompu/);
  newer.reject(new Error("PDF incomplet"));
  await assert.rejects(next, /PDF incomplet/);
  assert.equal(newer.destroyed(), 1);
  assert.equal(current.destroyed(), 0);
  notes.resolve({name: "notes"});
  assert.equal((await reading).name, "notes");
  loads.retire(shown);
  assert.equal(current.destroyed(), 1);
  loads.close();
  loads.close();
  for (const t of [slow, newer, current, notes]) assert.equal(t.destroyed(), 1);
  assert.equal(proxyDestroyed, 0, "la tâche a priorité sur le proxy");
});

test("une fermeture pendant les deux chargements ne laisse pas de document tardif", async () => {
  const loads = createPdfLoads<Doc>();
  const preview = task(), notes = task();
  let legacy = 0;
  const reading = loads.load("notes", {promise: notes.promise});
  const main = loads.load("preview", preview);
  loads.close();
  assert.equal(preview.destroyed(), 1);
  preview.resolve({name: "périmé"});
  notes.resolve({name: "ancienne API", destroy() {legacy++;}});
  await assert.rejects(reading, /interrompu/);
  await assert.rejects(main, /interrompu/);
  assert.equal(legacy, 1);
  assert.equal(preview.destroyed(), 1);
});
