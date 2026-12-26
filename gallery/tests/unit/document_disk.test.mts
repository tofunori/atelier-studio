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

test("la lecture avertit des limites en octets de la galerie, sans bloquer l’ouverture", async () => {
  const text = "é".repeat(500);
  const warning = async (limits: Record<string, number>) => {
    const {disk} = open(async () => ({body: {text, mtime: 1, revision: "a", ...limits}}));
    const read = await disk.read();
    assert.equal(read.text, text);
    return read.sizeWarning;
  };
  assert.equal(await warning({}), undefined);
  assert.equal(await warning({maxHistoryBytes: 1000, maxDraftBytes: 2000, maxSaveBytes: 1200}), undefined);
  assert.match((await warning({maxHistoryBytes: 999}))!, /historique/);
  assert.match((await warning({maxDraftBytes: 1999}))!, /brouillon/);
  // Le texte tient, le corps JSON complet dépasse la limite.
  assert.match((await warning({maxSaveBytes: 1010}))!, /enregistré ici/);
  assert.match((await warning({maxHistoryBytes: 400, maxDraftBytes: 500, maxSaveBytes: 450}))!, /enregistré ici.*historique/);
});

test("422 non UTF-8 propose une copie sans deviner l'encodage ni réessayer d'écrire", async () => {
  const asked: string[] = [];
  const {disk} = open(async url => {
    asked.push(url);
    return {status: 422, body: {error: "Texte non UTF-8. Convertissez une copie avant de le modifier."}};
  });
  await assert.rejects(disk.read(), /non UTF-8.*original reste intact.*Duplique.*copie en UTF-8/);
  assert.equal(asked.length, 1);
  const error = (await disk.write("texte", 1)).error!;
  assert.match(error, /non UTF-8.*retouches restent.*Duplique.*copie en UTF-8/);
  assert.equal(asked.length, 2);
  const other = open(async () => ({status: 422, body: {error: "Requête incorrecte"}}));
  await assert.rejects(other.disk.read(), /Requête incorrecte/);
});
