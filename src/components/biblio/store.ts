// La bibliothèque Zotero, entière, en mémoire de module : elle survit à la
// fermeture de la surface, qui la remontre aussitôt et demande ensuite s'il y a
// du neuf. Rien ici ne vide une liste : une erreur se pose à côté.
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ArticleDetail, Found, Library, LibraryCollection, LibraryItem } from "./types";

export type LibraryState = {
  /** `null` tant qu'aucune liste n'est arrivée. */
  revision: string | null;
  items: readonly LibraryItem[];
  collections: readonly LibraryCollection[];
  libraries: readonly Library[];
  /** Le serveur n'a pas pu relire Zotero : voici sa dernière lecture. */
  stale: boolean;
  /** Code du serveur, « offline » ou « timeout ». */
  error: string | null;
};

type Reply = { requestId?: number; error?: string } & Record<string, any>;
/** Un geste montré avant d'être enregistré. `sent` : la dernière question posée
 *  quand le serveur a dit oui ; une liste demandée ensuite le contient. */
type Mark = { on: boolean; sent?: number };

const EMPTY: LibraryState = { revision: null, items: [], collections: [], libraries: [], stale: false, error: null };
const PATIENCE = 15_000;

let state = EMPTY;
let socket: WebSocket | null = null;
// La version serveur ne diffère de l'écran que pendant un geste optimiste.
// Conserver toutes les réponses brutes garderait aussi une seconde copie des
// articles inchangés, dont keepIdentity réutilise les objets précédents.
const originals = new Map<number, LibraryItem>();
const marks = { fav: new Map<string, Mark>(), read: new Map<string, Mark>() };
/** Par référence, les collections où l'on vient de la mettre, et celles d'où
 *  l'on vient de la retirer. */
const moves = new Map<number, Map<number, Mark>>();
/** Les collections qu'on vient de mettre à la corbeille de Zotero, ou d'en reprendre. */
const bin = new Map<number, Mark & { collection: LibraryCollection }>();
// Budget estimé en octets UTF-16 sérialisés, indépendant de la taille de la bibliothèque.
const MAX_DETAILS = 64;
const DETAIL_BUDGET = 8 * 1024 * 1024;
const details = new Map<number, { identity: string; bytes: number; revision: string | null; asked: Promise<ArticleDetail | null>; got?: ArticleDetail }>();
const identityOf = (item: LibraryItem) => JSON.stringify([item.library, item.key]);

function trimDetails() {
  let bytes = 0;
  for (const entry of details.values()) bytes += entry.bytes;
  for (const [id, entry] of details) {
    if (details.size <= MAX_DETAILS && bytes <= DETAIL_BUDGET) break;
    details.delete(id);
    bytes -= entry.bytes;
  }
}


const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
function set(change: Partial<LibraryState>) {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}

export const libraryState = () => state;
export const useLibrary = () => useSyncExternalStore(subscribe, libraryState);

/** Même contenu ? Un champ absent et un champ faux disent la même chose. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b || (!a && !b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  for (const key in left) if (!same(left[key], right[key])) return false;
  for (const key in right) if (right[key] && !(key in left)) return false;
  return true;
}

/** La liste neuve, où ce qui n'a pas changé garde son identité. */
export function keepIdentity<T extends { id: number }>(before: readonly T[], next: readonly T[]): readonly T[] {
  let known: Map<number, T> | undefined;
  let moved = before.length !== next.length;
  const kept = next.map((entry, index) => {
    let old: T | undefined = before[index];
    if (old?.id !== entry.id && before.length) {
      if (!known) {
        known = new Map();
        for (const value of before) known.set(value.id, value);
      }
      old = known.get(entry.id);
    }
    const result = old && same(old, entry) ? old : entry;
    if (result !== before[index]) moved = true;
    return result;
  });
  return moved ? kept : before;
}

// ---- les messages ----------------------------------------------------------
let sequence = 0;
let latest = 0;
let slow: number | undefined;
const waiting = new Map<number, (reply: Reply) => void>();

const online = () => socket?.readyState === WebSocket.OPEN;

export function ask(message: Record<string, unknown>, patience = PATIENCE): Promise<Reply> {
  return new Promise((resolve) => {
    if (!online()) return resolve({ error: "offline" });
    const requestId = ++sequence;
    const done = (reply: Reply) => {
      window.clearTimeout(timer);
      waiting.delete(requestId);
      resolve(reply);
    };
    const timer = window.setTimeout(() => done({ error: "timeout" }), patience);
    waiting.set(requestId, done);
    socket!.send(JSON.stringify({ ...message, requestId }));
  });
}

/** Redemande la liste ; `known` évite de la renvoyer si rien n'a changé. */
export function refreshLibrary() {
  window.clearTimeout(slow);
  if (!online()) return set({ error: "offline" });
  latest = ++sequence;
  socket!.send(JSON.stringify({ type: "zoteroLibrary", requestId: latest, known: state.revision ?? undefined }));
  slow = window.setTimeout(() => set({ error: "timeout" }), PATIENCE);
}

function receiveLibrary(reply: Reply) {
  if (reply.requestId !== latest) return;
  window.clearTimeout(slow);
  if (reply.unchanged) return set({ error: state.stale ? state.error : null });
  if (reply.error && !reply.stale) return set({ error: reply.error });
  // Une vieille lecture de Zotero ne sait rien d'un classement tout neuf.
  for (const kind of [marks.fav, marks.read, ...(reply.stale ? [] : [bin, ...moves.values()])] as Map<unknown, Mark>[]) {
    for (const [key, mark] of kind) if (mark.sent != null && latest > mark.sent) kind.delete(key);
  }
  for (const [id, moved] of moves) if (!moved.size) moves.delete(id);
  const items: LibraryItem[] = reply.items ?? [];
  originals.clear();
  if (details.size) {
    const expired = new Set(details.keys());
    for (const item of items) {
      if (expired.has(item.id) && identityOf(item) === details.get(item.id)?.identity) expired.delete(item.id);
      if (!expired.size) break;
    }
    for (const id of expired) details.delete(id);
  }
  set({
    revision: reply.revision,
    items: keepIdentity(state.items, marks.fav.size || marks.read.size || moves.size ? items.map(withMarks) : items),
    collections: keepIdentity(state.collections, withoutTrashed(reply.collections ?? [])),
    libraries: keepIdentity(state.libraries, reply.libraries ?? []),
    stale: reply.stale === true,
    error: reply.error ?? null,
  });
}

function onReply(event: Event) {
  const reply = (event as CustomEvent<Reply>).detail;
  if (reply.type === "zoteroLibrary") receiveLibrary(reply);
  else waiting.get(reply.requestId!)?.(reply);
}
window.addEventListener("zotero-reply", onReply);

// Surface et citation ponctuelle peuvent se chevaucher. Un seul jeu
// d'écouteurs suit leur connexion, jusqu'au départ du dernier utilisateur.
const connections = new Set<{ ws: WebSocket | null }>();
function onChanged(event: Event) {
  const revision = (event as CustomEvent<{ revision?: string } | null>).detail?.revision;
  if (!revision || revision !== state.revision) refreshLibrary();
}
function onClose() {
  window.clearTimeout(slow);
  for (const done of [...waiting.values()]) done({ error: "offline" });
  set({ error: "offline" });
}
function bindSocket(next: WebSocket | null) {
  if (next === socket) return;
  socket?.removeEventListener("open", refreshLibrary);
  socket?.removeEventListener("close", onClose);
  socket = next;
  socket?.addEventListener("open", refreshLibrary);
  socket?.addEventListener("close", onClose);
}

export function connectLibrary(ws: WebSocket | null): () => void {
  const connection = { ws };
  if (!connections.size) window.addEventListener("zotero-changed", onChanged);
  connections.add(connection);
  bindSocket(ws);
  refreshLibrary();
  return () => {
    if (!connections.delete(connection)) return;
    const previous = [...connections].pop();
    if (!previous) {
      window.clearTimeout(slow);
      window.removeEventListener("zotero-changed", onChanged);
      bindSocket(null);
    } else if (previous.ws !== socket) {
      bindSocket(previous.ws);
      refreshLibrary();
    }
  };
}

/** La bibliothèque relue une fois, que sa surface soit ouverte ou non. */
export async function loadedLibrary(ws: WebSocket | null): Promise<LibraryState> {
  const answered = new Promise<void>((resolve) => {
    const stop = subscribe(() => { stop(); resolve(); });
  });
  const leave = connectLibrary(ws);
  await answered;
  leave();
  return state;
}

// ---- favori, lu, plan suivi : l'écran d'abord --------------------------------
function withMarks(item: LibraryItem): LibraryItem {
  const fav = marks.fav.get(item.key);
  const read = marks.read.get(item.key);
  const moved = moves.get(item.id);
  const original = originals.get(item.id) ?? item;
  if (!fav && !read && !moved) {
    originals.delete(item.id);
    return original;
  }
  originals.set(item.id, original);
  const shown = { ...original, fav: fav ? fav.on : original.fav, read: read ? read.on : original.read };
  if (moved) {
    const added = [...moved].flatMap(([id, { on }]) => (on ? [id] : []));
    shown.collections = [...(original.collections ?? []).filter((id) => !moved.has(id)), ...added];
  }
  return shown;
}

function redraw(keys: ReadonlySet<string>) {
  set({ items: state.items.map((item) => (keys.has(item.key) ? withMarks(item) : item)) });
}

/** `false` si le serveur a refusé : l'écran est revenu comme avant. */
export async function markItems(items: readonly LibraryItem[], kind: "fav" | "read", on: boolean): Promise<boolean> {
  const keys = new Set(items.map((item) => item.key));
  const mark: Mark = { on };
  for (const key of keys) marks[kind].set(key, mark);
  redraw(keys);
  const reply = await ask({ type: "zoteroMark", keys: [...keys], [kind]: on });
  if (reply.ok) {
    mark.sent = sequence;
    return true;
  }
  // Un geste plus récent sur la même référence a remplacé celui-ci.
  for (const key of keys) if (marks[kind].get(key) === mark) marks[kind].delete(key);
  redraw(keys);
  return false;
}

export async function followCollection(collection: LibraryCollection, on: boolean): Promise<boolean> {
  const show = (followed: boolean) => set({
    collections: state.collections.map((entry) => (entry.id === collection.id ? { ...entry, followed } : entry)),
  });
  show(on);
  const reply = await ask({ type: "zoteroFollow", collection: `${collection.library}/${collection.key}`, on });
  if (!reply.ok) show(!on);
  return reply.ok === true;
}

// ---- classer dans une collection de Zotero -----------------------------------
/** La collection où l'article est rangé, ou d'où il est retiré. Refusé, `error`
 *  dit pourquoi, et l'écran est revenu comme avant. */
export type Filed = { collection?: number; error?: string };

function move(item: LibraryItem, collection: number, mark: Mark | undefined) {
  const moved = moves.get(item.id) ?? new Map<number, Mark>();
  if (mark) moved.set(collection, mark);
  else moved.delete(collection);
  if (moved.size) moves.set(item.id, moved);
  else moves.delete(item.id);
  redraw(new Set([item.key]));
}

export async function fileItem(item: LibraryItem, { id, key }: LibraryCollection, on: boolean): Promise<Filed> {
  const mark: Mark = { on };
  const before = moves.get(item.id)?.get(id);
  move(item, id, mark);
  const { ok, error } = await ask({ type: "zoteroFile", library: item.library, item: item.key, collection: key, on });
  if (ok) {
    mark.sent = sequence;
    return { collection: id };
  }
  // Un geste plus récent a remplacé celui-ci ; un geste d'avant, accepté, tient toujours.
  if (moves.get(item.id)?.get(id) === mark) move(item, id, before?.sent == null ? undefined : before);
  return { error: error ?? "failed" };
}

/** Une collection neuve, avec cet article dedans ; sans `parent`, au premier niveau. */
export async function createCollection(item: LibraryItem, name: string, parent?: LibraryCollection): Promise<Filed> {
  const { library } = item;
  const { ok, error, collection } = await ask({ type: "zoteroFile", library, item: item.key, create: name, ...(parent && { parent: parent.key }) });
  if (!ok) return { error: error ?? "failed" };
  const { id, key } = collection as Pick<LibraryCollection, "id" | "key">;
  if (!state.collections.some((one) => one.id === id)) set({ collections: [...state.collections, { id, key, name, library, parent: parent?.id }] });
  move(item, id, { on: true, sent: sequence });
  return { collection: id };
}

/** Ce que l'écran montre d'une corbeille que Zotero n'a pas encore redite. */
function withoutTrashed(collections: readonly LibraryCollection[]): readonly LibraryCollection[] {
  if (!bin.size) return collections;
  const kept = collections.filter(({ id }) => !bin.has(id));
  return [...kept, ...[...bin.values()].flatMap(({ on, collection }) => (on ? [] : [collection]))];
}

/** Une collection à la corbeille de Zotero, avec celles qu'elle contient. Leurs
 *  articles restent dans la bibliothèque. `restore` reprend celles que Zotero y
 *  a mises, et pas celles qui y étaient déjà. */
export async function trashCollections(collections: readonly LibraryCollection[]): Promise<Filed & { restore?: () => Promise<Filed> }> {
  const { error, keys } = await moveToBin(collections, true, { trash: collections[0].key });
  return error ? { error } : { restore: () => moveToBin(collections, false, { restore: keys }) };
}

async function moveToBin(collections: readonly LibraryCollection[], on: boolean, order: { trash: string } | { restore?: string[] }): Promise<Filed & { keys?: string[] }> {
  const thrown = collections.map((collection) => ({ on, sent: undefined as number | undefined, collection }));
  for (const mark of thrown) bin.set(mark.collection.id, mark);
  set({ collections: withoutTrashed(state.collections) });
  const { ok, error, keys } = await ask({ type: "zoteroFile", library: collections[0].library, ...order });
  if (ok) {
    for (const mark of thrown) mark.sent = sequence;
    return { keys };
  }
  // L'écran revient comme avant, sauf ce qu'un geste plus récent a changé.
  const back = thrown.filter((mark) => bin.get(mark.collection.id) === mark);
  for (const mark of back) mark.on = !on;
  set({ collections: withoutTrashed(state.collections) });
  for (const { collection } of back) bin.delete(collection.id);
  return { error: error ?? "failed" };
}

// ---- une fiche, une recherche ------------------------------------------------
/** Résumé, annotations, notes, fichiers… `null` si le serveur ne les a pas. */
export function loadArticle(item: LibraryItem): Promise<ArticleDetail | null> {
  const identity = identityOf(item);
  const cached = details.get(item.id);
  const known = cached?.identity === identity ? cached : undefined;
  details.delete(item.id);
  if (known?.revision === state.revision) {
    details.set(item.id, known);
    return known.asked;
  }
  const entry = { identity, bytes: known?.bytes ?? 0, revision: state.revision, got: known?.got } as NonNullable<typeof known>;
  entry.asked = ask({ type: "zoteroArticle", key: item.key, library: item.library }).then((reply) => {
    if (reply.error) {
      if (details.get(item.id) === entry) details.delete(item.id);
      return null;
    }
    entry.got = reply as unknown as ArticleDetail;
    if (details.get(item.id) === entry) {
      entry.bytes = JSON.stringify(reply).length * 2;
      if (entry.bytes > DETAIL_BUDGET) details.delete(item.id);
      else trimDetails();
    }
    return entry.got;
  });
  details.set(item.id, entry);
  trimDetails();
  return entry.asked;
}

/** La fiche, relue à chaque révision ; la dernière connue reste en attendant.
 *  `undefined` : elle arrive. `null` : le serveur ne l'a pas. */
export function useArticle(item: LibraryItem, revision: string | null): ArticleDetail | null | undefined {
  const identity = identityOf(item);
  const [loaded, setLoaded] = useState<{ identity: string; detail: ArticleDetail | null } | null>(null);
  useEffect(() => {
    let current = true;
    void loadArticle(item).then((detail) => {
      if (current) setLoaded((before) => (detail || before?.identity !== identity ? { identity, detail } : before));
    });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- une étoile ne relit pas la fiche
  }, [item.id, identity, revision]);
  const cached = details.get(item.id);
  return loaded?.identity === identity ? loaded.detail : cached?.identity === identity ? cached.got : undefined;
}

export async function findText(q: string, limit: number): Promise<Found | null> {
  const reply = await ask({ type: "zoteroFind", q, limit });
  return reply.error ? null : (reply as unknown as Found);
}

/** Pour les essais : le module repart comme au lancement de l'app. */
export function resetLibrary() {
  state = EMPTY;
  connections.clear();
  bindSocket(null);
  window.clearTimeout(slow);
  window.removeEventListener("zotero-changed", onChanged);
  originals.clear();
  for (const map of [marks.fav, marks.read, moves, bin, details, waiting]) map.clear();
}
