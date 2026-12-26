// Ce que la liste montre, rangée par rangée : des articles, coupés par des
// dates, par les étapes d'un plan ou par ce que la recherche a trouvé.
import { dateLocale } from "../../lib/dateText";
import { strings } from "./biblioModel";
import { byName } from "./filter";
import type { Folder } from "./places";
import type { Found, Hit, LibraryItem } from "./types";

export type ItemRow = {
  kind: "item";
  key: string;
  item: LibraryItem;
  /** Le premier non lu de la première étape non finie. */
  next?: boolean;
  hits?: readonly Hit[];
};
export type Row =
  | ItemRow
  | { kind: "heading"; key: string; label: string; count?: number; note?: string }
  | { kind: "step"; key: string; label: string; note: string }
  | { kind: "more"; key: string }
  | { kind: "elsewhere"; key: string; count: number };

const row = (item: LibraryItem, prefix = ""): ItemRow => ({ kind: "item", key: `${prefix}${item.id}`, item });

// ---- par date d'ajout ----------------------------------------------------------
/** Zotero écrit « 2026-12-20 14:03:00 », en temps universel. */
const addedAt = (added: string) => new Date(added.length > 10 ? `${added.replace(" ", "T").replace(/Z$/, "")}Z` : `${added}T12:00:00`);

/** Nomme le groupe d'une date : cette semaine, ce mois-ci, un mois, une année. */
export function dayNamer(now = new Date()): (added: string) => string {
  const s = strings();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const month = new Intl.DateTimeFormat(dateLocale(), { month: "long", year: "numeric" });
  const names = new Map<number, string>();
  return (added) => {
    const date = addedAt(added);
    if (Number.isNaN(date.getTime())) return s.undated;
    if (date >= monday) return s.thisWeek;
    if (date.getFullYear() !== now.getFullYear()) return String(date.getFullYear());
    if (date.getMonth() === now.getMonth()) return s.thisMonth;
    let name = names.get(date.getMonth());
    if (!name) {
      name = month.format(date);
      names.set(date.getMonth(), name = name[0].toUpperCase() + name.slice(1));
    }
    return name;
  };
}

/** `dated` : la liste suit la date d'ajout. Un groupe seul n'a pas de titre. */
export function plainRows(items: readonly LibraryItem[], dated: boolean, now?: Date): Row[] {
  if (!dated) return items.map((item) => row(item));
  const nameOf = dayNamer(now);
  const rows: Row[] = [];
  let last = "";
  let groups = 0;
  for (const item of items) {
    const label = nameOf(item.added);
    if (label !== last) {
      rows.push({ kind: "heading", key: `day:${label}`, label });
      last = label;
      groups++;
    }
    rows.push(row(item));
  }
  return groups > 1 ? rows : rows.slice(1);
}

// ---- par étape -------------------------------------------------------------------
/** Le plan entier dit où en est chaque étape ; les filtres n'ôtent que des rangées. */
export function planRows(plan: Folder, items: readonly LibraryItem[], keep: (item: LibraryItem) => boolean): Row[] {
  const s = strings();
  const steps = [...plan.children].sort((a, b) => byName(a.name, b.name)).map(({ place, name, ids, read }) => ({
    place: place as string, name, read, items: items.filter((item) => ids.has(item.id)),
  }));
  const placed = new Set(steps.flatMap((step) => step.items));
  const loose = items.filter((item) => !placed.has(item));
  if (loose.length) steps.push({ place: "loose", name: s.noStep, read: loose.filter((item) => item.read).length, items: loose });

  const current = steps.find((step) => step.read < step.items.length);
  const next = current?.items.find((item) => !item.read);
  return steps.flatMap((step): Row[] => {
    const shown = step.items.filter(keep);
    if (!shown.length) return [];
    return [
      { kind: "step", key: step.place, label: step.name, note: s.readOf(step.read, step.items.length) },
      ...shown.map((item): Row => ({ ...row(item, `${step.place}/`), next: step === current && item === next })),
    ];
  });
}

// ---- par recherche ----------------------------------------------------------------
/** Extraits d'annotations montrés par article, et articles montrés d'abord. */
const HITS = 3;
export const EXCERPTS = 50;

type SearchResult = { rows: Row[]; count: number };

/** Le serveur rend au plus 500 extraits par groupe. Aucun index de la
 * bibliothèque entière à chaque frappe, surtout avant la première réponse. */
export function searchIndex(items: readonly LibraryItem[], found: Found | null): ReadonlyMap<number, LibraryItem> {
  const scope = new Map<number, LibraryItem>();
  if (!found || (!found.text.length && !found.annotations.length)) return scope;
  const needed = new Set<number>();
  for (const hit of found.annotations) needed.add(hit.id);
  for (const hit of found.text) needed.add(hit.id);
  for (const item of items) {
    if (needed.has(item.id)) scope.set(item.id, item);
    if (scope.size === needed.size) break;
  }
  return scope;
}

/** `references` : trouvées en mémoire. `scope` : les articles où l'on cherche. */
export function searchRows(
  references: readonly LibraryItem[],
  found: Found | null,
  scope: ReadonlyMap<number, LibraryItem>,
  whole: boolean,
  showAll: boolean,
): SearchResult {
  const s = strings();
  const rows: Row[] = [];
  const annotations = found?.annotations.filter(({ id }) => scope.has(id)) ?? [];
  const text = found?.text.filter(({ id }) => scope.has(id)) ?? [];
  // Au-delà de ce que le serveur rend, seul son total dit vrai.
  const annotated = whole && found ? Math.max(found.annotationsTotal, annotations.length) : annotations.length;
  const texts = whole && found ? Math.max(found.textTotal, text.length) : text.length;
  if (references.length) {
    rows.push({ kind: "heading", key: "references", label: s.references, count: references.length });
    // La bibliothèque, contrairement aux extraits, peut dépasser la limite
    // d'arguments d'un appel JavaScript dès la première lettre.
    for (const item of references) rows.push(row(item));
  }
  if (annotations.length) {
    rows.push(
      { kind: "heading", key: "annotations", label: s.myAnnotations, count: annotated },
      ...annotations.map(({ id, hits }): Row => ({ ...row(scope.get(id)!, "annotation/"), hits: hits.slice(0, HITS) })),
    );
  }
  if (text.length) {
    const { done, total } = found!.index;
    rows.push(
      { kind: "heading", key: "text", label: s.inText, count: texts, note: done < total ? s.indexed(done, total) : undefined },
      ...(showAll ? text : text.slice(0, EXCERPTS)).map((hit): Row => ({ ...row(scope.get(hit.id)!, "text/"), hits: [hit] })),
    );
    if (!showAll && text.length > EXCERPTS) rows.push({ kind: "more", key: "more" });
  }
  return { rows, count: references.length + annotated + texts };
}
