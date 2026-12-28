import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { librarySocket, LIBRARIES, reference } from "../../test/library";
import { connectLibrary, createCollection, fileItem, findText, followCollection, keepIdentity, libraryState, loadArticle, loadedLibrary, markItems, refreshLibrary, resetLibrary, same, trashCollections } from "./store";

let server: ReturnType<typeof librarySocket>;
let leave: () => void;
beforeEach(() => {
  resetLibrary();
  server = librarySocket();
  leave = connectLibrary(server.ws);
});
afterEach(() => {
  leave();
  vi.useRealTimers();
});
const items = () => libraryState().items;

it("une erreur se pose à côté de la liste, sans la vider", () => {
  server.serve([reference(1)]);
  for (const error of ["zotero-illisible", "zotero-introuvable"]) {
    refreshLibrary();
    server.reply("zoteroLibrary", { error });
    expect([items().length, libraryState().error]).toEqual([1, error]);
  }
  refreshLibrary();
  server.reply("zoteroLibrary", { unchanged: true, revision: "r1" });
  expect(libraryState().error).toBeNull();
});

it("ignore une réponse périmée", () => {
  const first = server.last("zoteroLibrary");
  refreshLibrary();
  server.serve([reference(2)]);
  server.reply("zoteroLibrary", { revision: "vieille", items: [reference(1)] }, first);
  expect(items().map(({ id }) => id)).toEqual([2]);
});

it("dit ce qu'il connaît, et ne redemande pas la révision qu'il a", () => {
  server.serve([reference(1)], { revision: "r9" });
  const asked = () => server.all("zoteroLibrary").length;
  const before = asked();
  window.dispatchEvent(new CustomEvent("zotero-changed", { detail: { revision: "r9" } }));
  expect(asked()).toBe(before);
  window.dispatchEvent(new CustomEvent("zotero-changed", { detail: { revision: "r10" } }));
  expect(server.last("zoteroLibrary").known).toBe("r9");
});

it("une référence qui n'a pas changé garde son identité", () => {
  server.serve([reference(1), reference(2)]);
  const [one, two] = items();
  refreshLibrary();
  server.serve([reference(1), reference(2, { title: "Neuf" })]);
  expect(items()[0]).toBe(one);
  expect(items()[1]).not.toBe(two);
  expect(keepIdentity([one], [{ ...one }])).toEqual([one]);
  expect(same({ a: 1, fav: false }, { a: 1 })).toBe(true);
  expect(same({ a: [1] }, { a: [1, 2] })).toBe(false);
});

it("une étoile se voit tout de suite, et revient en arrière si le serveur refuse", async () => {
  server.serve([reference(1)]);
  const done = markItems(items(), "fav", true);
  expect(items()[0].fav).toBe(true);
  server.reply("zoteroMark", { error: "disque" });
  expect(await done).toBe(false);
  expect(items()[0].fav).toBeFalsy();
});

it("une liste partie avant l'étoile ne l'éteint pas ; la suivante fait foi", async () => {
  server.serve([reference(1)]);
  refreshLibrary();
  const early = server.last("zoteroLibrary");
  const done = markItems(items(), "read", true);
  server.reply("zoteroMark", { ok: true });
  expect(await done).toBe(true);
  server.reply("zoteroLibrary", { revision: "a", items: [reference(1)], libraries: LIBRARIES }, early);
  expect(items()[0].read).toBe(true);
  refreshLibrary();
  server.serve([reference(1)]);
  expect(items()[0].read).toBeFalsy();
});

it("un refus après révision restaure la dernière version serveur sans perdre l'autre geste", async () => {
  server.serve([reference(1), reference(2)]);
  const unchanged = items()[1];
  const fav = markItems([items()[0]], "fav", true);
  const star = server.last("zoteroMark");
  const read = markItems([items()[0]], "read", true);
  const reading = server.last("zoteroMark");
  refreshLibrary();
  server.serve([reference(2), reference(1, { title: "Révisé", read: true })]);
  expect(items()[0]).toBe(unchanged);
  server.reply("zoteroMark", { error: "disque" }, star);
  expect(await fav).toBe(false);
  expect(items()[1]).toMatchObject({ title: "Révisé", read: true });
  expect(items()[1].fav).toBeFalsy();
  server.reply("zoteroMark", { error: "disque" }, reading);
  expect(await read).toBe(false);
  expect(items()[1]).toEqual(reference(1, { title: "Révisé", read: true }));
});

it("réattribuer le même id à un autre article écarte la fiche précédente", async () => {
  server.serve([reference(1)], { revision: "same" });
  const initial = loadArticle(items()[0]);
  server.reply("zoteroArticle", { abstract: "A" });
  await initial;
  refreshLibrary();
  server.serve([reference(1, { key: "OTHER" })], { revision: "same" });
  const other = loadArticle(items()[0]);
  expect(server.last("zoteroArticle").key).toBe("OTHER");
  server.reply("zoteroArticle", { abstract: "B" });
  expect(await other).toMatchObject({ abstract: "B" });
});

it("suivre un plan revient en arrière aussi", async () => {
  const plan = { id: 5, key: "PLAN", name: "Plan", library: 1 };
  server.serve([], { collections: [plan] });
  const done = followCollection(plan, true);
  expect(server.last("zoteroFollow")).toMatchObject({ collection: "1/PLAN", on: true });
  expect(libraryState().collections[0].followed).toBe(true);
  server.reply("zoteroFollow", { error: "non" });
  expect(await done).toBe(false);
  expect(libraryState().collections[0].followed).toBe(false);
});

const FIRN = { id: 7, key: "COLFIRN1", name: "Névés", library: 1 };
const filed = () => items()[0].collections ?? [];

it("classer se voit tout de suite, et tient jusqu'à ce que Zotero soit relu", async () => {
  server.serve([reference(1, { collections: [3] })], { collections: [FIRN] });
  refreshLibrary();
  const early = server.last("zoteroLibrary");
  const done = fileItem(items()[0], FIRN, true);
  expect(filed()).toEqual([3, 7]);
  expect(server.last("zoteroFile")).toMatchObject({ library: 1, item: "KEY1", collection: "COLFIRN1", on: true });
  server.reply("zoteroFile", { ok: true, collection: { id: 7, key: "COLFIRN1" } });
  expect(await done).toEqual({ collection: 7 });
  // Une liste partie avant, puis une vieille lecture : elles n'en savent rien.
  server.reply("zoteroLibrary", { revision: "a", items: [reference(1, { collections: [3] })] }, early);
  expect(filed()).toEqual([3, 7]);
  refreshLibrary();
  server.serve([reference(1, { collections: [3] })], { stale: true, error: "zotero-occupe" });
  expect(filed()).toEqual([3, 7]);
  refreshLibrary();
  server.serve([reference(1, { collections: [7] })]);
  expect(filed()).toEqual([7]);
});

it("refusé, l'article revient où il était, même après un geste accepté", async () => {
  server.serve([reference(1)], { collections: [FIRN] });
  const refused = fileItem(items()[0], FIRN, true);
  server.reply("zoteroFile", { ok: false, error: "zotero-off" });
  expect(await refused).toEqual({ error: "zotero-off" });
  expect(filed()).toEqual([]);

  const added = fileItem(items()[0], FIRN, true);
  server.reply("zoteroFile", { ok: true });
  await added;
  const removed = fileItem(items()[0], FIRN, false);
  expect(filed()).toEqual([]);
  server.reply("zoteroFile", { ok: false, error: "failed" });
  await removed;
  expect(filed()).toEqual([7]);
});

it("une étoile posée pendant qu'on classe ne défait rien", async () => {
  server.serve([reference(1)], { collections: [FIRN] });
  const filing = fileItem(items()[0], FIRN, true);
  const star = markItems(items(), "fav", true);
  expect(items()[0]).toMatchObject({ fav: true, collections: [7] });
  server.reply("zoteroMark", { error: "disque" });
  server.reply("zoteroFile", { ok: true });
  await Promise.all([star, filing]);
  expect(items()[0].fav).toBeFalsy();
  expect(filed()).toEqual([7]);
});

it("une collection créée est là avant que la liste revienne", async () => {
  server.serve([reference(1)]);
  const done = createCollection(items()[0], "Albédo");
  expect(server.last("zoteroFile")).toMatchObject({ library: 1, item: "KEY1", create: "Albédo" });
  server.reply("zoteroFile", { ok: true, collection: { id: 12, key: "ALBEDO01" } });
  expect(await done).toEqual({ collection: 12 });
  expect(libraryState().collections).toEqual([{ id: 12, key: "ALBEDO01", name: "Albédo", library: 1 }]);
  expect(filed()).toEqual([12]);

  const inside = createCollection(items()[0], "Fonte", libraryState().collections[0]);
  expect(server.last("zoteroFile")).toMatchObject({ create: "Fonte", parent: "ALBEDO01" });
  server.reply("zoteroFile", { ok: true, collection: { id: 13, key: "FONTE001" } });
  await inside;
  expect(libraryState().collections[1]).toEqual({ id: 13, key: "FONTE001", name: "Fonte", library: 1, parent: 12 });
});

it("une collection jetée disparaît tout de suite, et revient avec ce que Zotero y a mis", async () => {
  const [bilan, fonte, autre] = [{ ...FIRN, id: 5, key: "BILAN001" }, { ...FIRN, id: 6, key: "FONTE001", parent: 5 }, FIRN];
  const all = { collections: [bilan, fonte, autre] };
  const ids = () => libraryState().collections.map(({ id }) => id).sort();
  server.serve([reference(1)], all);
  const thrown = trashCollections([bilan, fonte]);
  expect(ids()).toEqual([7]);
  expect(server.last("zoteroFile")).toMatchObject({ library: 1, trash: "BILAN001" });
  // Une liste lue avant que Zotero l'ait écrit ne la fait pas réapparaître.
  refreshLibrary();
  server.serve([reference(1)], all);
  expect(ids()).toEqual([7]);
  server.reply("zoteroFile", { ok: true, keys: ["BILAN001", "FONTE001", "INCONNU1"] });
  const { restore } = await thrown;
  refreshLibrary();
  server.serve([reference(1)], { collections: [autre] });

  const back = restore!();
  expect(ids()).toEqual([5, 6, 7]);
  expect(server.last("zoteroFile")).toMatchObject({ library: 1, restore: ["BILAN001", "FONTE001", "INCONNU1"] });
  server.reply("zoteroFile", { ok: false, error: "zotero-off" });
  expect((await back).error).toBe("zotero-off");
  expect(ids()).toEqual([7]);
});

it("Zotero refuse de jeter une collection : elle est encore là", async () => {
  server.serve([reference(1)], { collections: [FIRN] });
  const thrown = trashCollections([FIRN]);
  expect(libraryState().collections).toEqual([]);
  server.reply("zoteroFile", { ok: false, error: "read-only" });
  expect(await thrown).toEqual({ error: "read-only" });
  expect(libraryState().collections).toEqual([FIRN]);
});

it("une fiche se lit une fois par révision, et se relit après un échec", async () => {
  server.serve([reference(1)]);
  const first = loadArticle(items()[0]);
  expect(loadArticle(items()[0])).toBe(first);
  server.reply("zoteroArticle", { error: "introuvable" });
  expect(await first).toBeNull();
  void loadArticle(items()[0]);
  expect(server.all("zoteroArticle")).toHaveLength(2);
});

it("hors connexion et sans réponse, il le dit au lieu d'attendre", async () => {
  vi.useFakeTimers();
  refreshLibrary();
  vi.advanceTimersByTime(15_000);
  expect(libraryState().error).toBe("timeout");
  const search = findText("glace", 10);
  server.ws.dispatchEvent(new Event("close"));
  expect(await search).toBeNull();
  expect(libraryState().error).toBe("offline");
});

it("la surface et une citation partagent les écouteurs jusqu'au dernier départ", async () => {
  server.serve([reference(1)]);
  const alias = connectLibrary(server.ws);
  const calls = () => server.all("zoteroLibrary").length;
  const before = calls();
  const changed = () => window.dispatchEvent(new CustomEvent("zotero-changed"));
  changed();
  expect(calls()).toBe(before + 1);
  leave();
  leave(); // nettoyage répété
  changed();
  expect(calls()).toBe(before + 2);
  server.serve([reference(2)]);
  alias();
  changed();
  server.ws.dispatchEvent(new Event("open"));
  server.ws.dispatchEvent(new Event("close"));
  expect(calls()).toBe(before + 2);
  expect(libraryState().error).toBeNull();
  expect(await findText("glace", 1)).toBeNull();
  expect(server.all("zoteroFind")).toHaveLength(0);
});

it("le départ d'une connexion temporaire rend la main à la surface", () => {
  server.serve([reference(1)]);
  const temp = librarySocket();
  const quit = connectLibrary(temp.ws);
  server.ws.dispatchEvent(new Event("close"));
  expect(libraryState().error).toBeNull();
  quit();
  expect(server.all("zoteroLibrary")).toHaveLength(2);
  temp.ws.dispatchEvent(new Event("close"));
  expect(libraryState().error).toBeNull();
  server.ws.dispatchEvent(new Event("close"));
  expect(libraryState().error).toBe("offline");
});

it("sans sa surface, elle se relit une fois et ne reste pas branchée", async () => {
  server.serve([reference(1)], { revision: "r1" });
  leave();
  const read = loadedLibrary(server.ws);
  expect(server.last("zoteroLibrary").known).toBe("r1");
  server.serve([reference(1), reference(2)], { revision: "r2" });
  expect((await read).items).toHaveLength(2);
  const asked = server.all("zoteroLibrary").length;
  window.dispatchEvent(new CustomEvent("zotero-changed", { detail: { revision: "r3" } }));
  expect(server.all("zoteroLibrary")).toHaveLength(asked);
  Object.assign(server.ws, { readyState: WebSocket.CLOSED });
  expect((await loadedLibrary(server.ws)).error).toBe("offline");
});

it("évince la fiche la moins récemment consultée après 64 articles", async () => {
  const read = async (id: number) => {
    const request = loadArticle(reference(id));
    server.reply("zoteroArticle", { title: String(id) });
    await request;
  };
  for (let i = 1; i <= 64; i++) await read(i);
  await loadArticle(reference(1));
  await read(65);
  await loadArticle(reference(1));
  expect(server.all("zoteroArticle")).toHaveLength(65);
  await read(2);
  expect(server.all("zoteroArticle")).toHaveLength(66);
});

it("sert une fiche hors budget sans la retenir", async () => {
  const item = reference(1);
  const first = loadArticle(item);
  server.reply("zoteroArticle", { title: "a".repeat(4 * 1024 * 1024) });
  expect(await first).toBeTruthy();
  expect(loadArticle(item)).not.toBe(first);
  server.reply("zoteroArticle", { error: "absent" });
});
