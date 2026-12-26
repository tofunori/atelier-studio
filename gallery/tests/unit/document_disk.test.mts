// Le fichier d'un éditeur par le serveur de la galerie (2026-12-23) : une
// demande sans réponse finit toujours par le dire, sans rien perdre.
import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";
import type {createDocumentDisk} from "../../src/studio/core/document_disk.ts";

const bundle = await readFile(new URL("../../assets/studio_core.bundle.js", import.meta.url), "utf8");

/** Un serveur joué par `answer`, une horloge que l'essai fait avancer. */
function open(answer: (url: string, init: RequestInit) => Promise<{status?: number; body: unknown}>) {
  const timers = new Map<number, {run: () => void; ms: number}>();
  let last = 0;
  const context = vm.createContext({
    console, TextEncoder, AbortController,
    setTimeout: (run: () => void, ms: number) => { timers.set(++last, {run, ms}); return last; },
    clearTimeout: (id: number) => { timers.delete(id); },
  });
  vm.runInContext(bundle, context);
  const create = context.AtelierStudioCore.createDocumentDisk as typeof createDocumentDisk;
  const disk = create("/thèse/ch 1.tex", async (url, init) => {
    const {status = 200, body} = await answer(url, init!);
    return {status, json: async () => body} as Response;
  });
  return {disk, timers, expire: () => { for (const [id, {run}] of [...timers]) { timers.delete(id); run(); } }};
}
/** Une demande qui ne revient que si on l'abandonne. */
const silent = (_url: string, init: RequestInit) => new Promise<never>((_, reject) => {
  init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
});

test("lire, sonder et écrire portent le chemin du document", async () => {
  const asked: string[] = [];
  const {disk, timers} = open(async (url, init) => {
    asked.push(url);
    return {body: init.method === "POST" ? {mtime: 3, reçu: init.body} : {text: "a\n", mtime: 2}};
  });
  assert.deepEqual({...await disk.read()}, {text: "a\n", mtime: 2});
  assert.equal(await disk.stat!(), 2);
  const saved = await disk.write("b\n", 2) as {mtime: number; reçu: string};
  assert.equal(saved.mtime, 3);
  assert.deepEqual(JSON.parse(saved.reçu), {path: "/thèse/ch 1.tex", text: "b\n", mtime: 2});
  const path = encodeURIComponent("/thèse/ch 1.tex");
  assert.deepEqual(asked, [`/code?path=${path}`, `/statfile?path=${path}`, "/codesave"]);
  assert.equal(timers.size, 0, "aucune minuterie ne reste");
});

test("le refus du serveur arrive tel quel", async () => {
  const {disk} = open(async (url) => ({status: 409, body: url === "/codesave" ? {error: "conflit", mtime: 9} : {error: "fichier introuvable"}}));
  await assert.rejects(disk.read(), /fichier introuvable/);
  assert.equal(await disk.stat!(), null);
  assert.deepEqual({...await disk.write("b", 1)}, {error: "conflit", mtime: 9});
});

test("un serveur muet : la demande est abandonnée et le dit", async () => {
  const {disk, expire, timers} = open(silent);
  for (const [ask, message, seconds] of [
    [() => disk.read(), /ne répond pas/, 30],
    [() => disk.write("b", 1), /Ton texte reste ici/, 60],
    [() => disk.stat!(), /aborted/, 10],
  ] as const) {
    const waiting = assert.rejects(ask() as Promise<unknown>, message);
    assert.deepEqual([...timers.values()].map(({ms}) => ms), [seconds * 1000]);
    expire();
    await waiting;
  }
});

test("la révision accompagne la date, de la lecture à la sauvegarde", async () => {
  const {disk} = open(async (url, init) => {
    if (url !== "/codesave") return {body: {text: "a", mtime: 7, revision: "r1"}};
    assert.deepEqual(JSON.parse(String(init.body)), {path: "/thèse/ch 1.tex", text: "b", mtime: 7, revision: "r1"});
    return {body: {ok: true, mtime: 7, revision: "r2"}};
  });
  const first = await disk.read();
  assert.equal(first.revision, "r1");
  assert.equal((await disk.write("b", first.mtime, first.revision)).revision, "r2");
});

test("les erreurs de taille et d'encodage restent explicites", async () => {
  const {disk} = open(async (url) => url === "/codesave"
    ? {status: 413, body: "too large"} : {status: 422, body: {error: "Texte non UTF-8"}});
  await assert.rejects(disk.read(), /UTF-8/);
  assert.match((await disk.write("b", 7)).error!, /413/);
});
