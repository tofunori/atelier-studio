// Les lieux de la bibliothèque : quatre vues, mes collections, les groupes.
// Tout ce qui s'en déduit (arbre, comptes, avancement) se calcule une fois par
// révision.
import { byName } from "./filter";
import type { LibraryState } from "./store";
import type { LibraryCollection, LibraryItem } from "./types";

export const VIEWS = ["all", "reading", "annotated", "fav"] as const;
export type View = (typeof VIEWS)[number];
export type Place = View | `collection:${number}` | `library:${number}`;

/** Une collection, ou un groupe Zotero, avec ce qu'elle contient. */
export type Folder = {
  place: Place;
  name: string;
  collection?: LibraryCollection;
  parent?: Folder;
  children: Folder[];
  /** Ses articles et ceux de ses sous-collections. */
  ids: Set<number>;
  read: number;
  /** Sans PDF. */
  bare: number;
  /** Suivie comme plan de lecture, ou étape d'un plan. */
  plan: boolean;
};

export type Places = {
  views: Record<View, number>;
  /** Ce que chaque vue compte de références sans PDF. */
  bare: Record<View, number>;
  collections: Folder[];
  groups: Folder[];
  byPlace: Map<Place, Folder>;
};

const MONTH = 30 * 24 * 3600;

/** Ouvert depuis moins de 30 jours, pas fini, pas coché lu. */
export function isReading({ at, read }: LibraryItem, now = Date.now()): boolean {
  if (!at?.when || read || now / 1000 - at.when > MONTH) return false;
  return !at.pages || at.page < at.pages;
}

export function buildPlaces({ items, collections, libraries }: Pick<LibraryState, "items" | "collections" | "libraries">): Places {
  const byPlace = new Map<Place, Folder>();
  const add = (place: Place, name: string, collection?: LibraryCollection) => {
    const folder: Folder = { place, name, collection, children: [], ids: new Set(), read: 0, bare: 0, plan: collection?.followed === true };
    byPlace.set(place, folder);
    return folder;
  };
  const groups = libraries.filter(({ kind }) => kind === "group").map(({ id, name }) => add(`library:${id}`, name));
  for (const collection of collections) add(`collection:${collection.id}`, collection.name, collection);

  const roots: Folder[] = [];
  for (const { id, parent, library } of collections) {
    const folder = byPlace.get(`collection:${id}`)!;
    let mother = parent == null ? undefined : byPlace.get(`collection:${parent}`);
    // Une boucle de parents (base abîmée) se coupe à la première qui la ferme.
    for (let above = mother; above; above = above.parent) if (above === folder) mother = undefined;
    folder.parent = mother ?? byPlace.get(`library:${library}`);
    (folder.parent?.children ?? roots).push(folder);
  }

  const views: Places["views"] = { all: items.length, reading: 0, annotated: 0, fav: 0 };
  const bare: Places["bare"] = { all: 0, reading: 0, annotated: 0, fav: 0 };
  for (const item of items) {
    const seen: View[] = [];
    if (isReading(item)) seen.push("reading");
    if (item.annots) seen.push("annotated");
    if (item.fav) seen.push("fav");
    for (const view of seen) views[view]++;
    if (!item.pdf) for (const view of ["all", ...seen] as const) bare[view]++;
    const inside: Place[] = [`library:${item.library}`, ...(item.collections ?? []).map((id): Place => `collection:${id}`)];
    for (const place of inside) {
      for (let folder = byPlace.get(place); folder && !folder.ids.has(item.id); folder = folder.parent) {
        folder.ids.add(item.id);
        if (item.read) folder.read++;
        if (!item.pdf) folder.bare++;
      }
    }
  }
  const settle = (folders: Folder[], plan: boolean) => {
    folders.sort((a, b) => byName(a.name, b.name));
    for (const folder of folders) {
      folder.plan ||= plan;
      settle(folder.children, folder.plan);
    }
  };
  settle(roots, false);
  settle(groups, false);
  return { views, bare, collections: roots, groups, byPlace };
}

/** « Albédo et énergie », « Modèles d'albédo » : de la plus haute à celle-ci. */
export function pathOf(folder: Folder): Folder[] {
  const path = [folder];
  for (let above = folder.parent; above; above = above.parent) path.unshift(above);
  return path;
}

/** Elle, et toutes celles qu'elle contient. */
export const withChildren = (folder: Folder): Folder[] => [folder, ...folder.children.flatMap(withChildren)];

/** Les articles d'un lieu, dans l'ordre reçu ; ceux en lecture, du dernier ouvert au premier. */
export function itemsOf(places: Places, place: Place, items: readonly LibraryItem[]): readonly LibraryItem[] {
  if (place === "all") return items;
  if (place === "fav") return items.filter((item) => item.fav);
  if (place === "annotated") return items.filter((item) => item.annots);
  if (place === "reading") return items.filter((item) => isReading(item)).sort((a, b) => b.at!.when! - a.at!.when!);
  const ids = places.byPlace.get(place)?.ids;
  return ids ? items.filter((item) => ids.has(item.id)) : [];
}

/** Trois sous-collections numérotées au moins : sans doute un plan de lecture. */
export const looksLikePlan = ({ plan, collection, children }: Folder) =>
  !plan && !!collection && children.filter(({ name }) => /^\s*\d/.test(name)).length >= 3;
