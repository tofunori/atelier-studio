// Choisir dans la liste : une référence, une plage, plusieurs à la carte.
import type { ItemRow } from "./rows";

/** `cursor` : la rangée d'où part le clavier. `anchor` : le début d'une plage.
 *  `ids` : les références choisies, qui survivent à un tri ou à un filtre. */
export type Selection = { ids: ReadonlySet<number>; cursor: string | null; anchor: string | null };
export const NOTHING: Selection = { ids: new Set(), cursor: null, anchor: null };

export const only = (row: ItemRow): Selection => ({ ids: new Set([row.item.id]), cursor: row.key, anchor: row.key });

/** La rangée du curseur ; une référence partie de son groupe se retrouve dans un autre. */
export function cursorIndex(rows: readonly ItemRow[], { ids, cursor }: Selection): number {
  if (!cursor) return -1;
  const exact = rows.findIndex((row) => row.key === cursor);
  if (exact >= 0) return exact;
  const id = Number(cursor.slice(cursor.lastIndexOf("/") + 1));
  return ids.has(id) ? rows.findIndex((row) => row.item.id === id) : -1;
}

function range(rows: readonly ItemRow[], selection: Selection, to: ItemRow): Selection {
  const start = rows.findIndex((row) => row.key === (selection.anchor ?? selection.cursor));
  if (start < 0) return only(to);
  const end = rows.indexOf(to);
  const between = rows.slice(Math.min(start, end), Math.max(start, end) + 1);
  return { ids: new Set(between.map((row) => row.item.id)), cursor: to.key, anchor: rows[start].key };
}

export function click(rows: readonly ItemRow[], selection: Selection, row: ItemRow, how: "only" | "toggle" | "range"): Selection {
  if (how === "range") return range(rows, selection, row);
  if (how === "only") return only(row);
  const ids = new Set(selection.ids);
  if (!ids.delete(row.item.id)) ids.add(row.item.id);
  if (!ids.size) return NOTHING;
  const cursor = ids.has(row.item.id) ? row.key : rows.find(({ item }) => ids.has(item.id))?.key ?? null;
  return { ids, cursor, anchor: cursor };
}

export function move(rows: readonly ItemRow[], selection: Selection, delta: 1 | -1, extend: boolean): Selection {
  if (!rows.length) return selection;
  const at = cursorIndex(rows, selection);
  const next = at < 0 ? (delta > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + delta));
  return extend && at >= 0 ? range(rows, selection, rows[next]) : only(rows[next]);
}

export function selectAll(rows: readonly ItemRow[], selection: Selection): Selection {
  if (!rows.length) return selection;
  const cursor = rows[Math.max(0, cursorIndex(rows, selection))].key;
  return { ids: new Set(rows.map((row) => row.item.id)), cursor, anchor: cursor };
}

/** Un article trouvé deux fois ne s'allume qu'une fois : là où est le curseur. */
export function selectedRows(rows: readonly ItemRow[], selection: Selection): ReadonlySet<string> {
  if (!selection.ids.size) return new Set();
  const lit = new Map<number, string>();
  const cursor = rows[cursorIndex(rows, selection)];
  if (cursor && selection.ids.has(cursor.item.id)) lit.set(cursor.item.id, cursor.key);
  for (const { key, item } of rows) {
    if (lit.size === selection.ids.size) break;
    if (selection.ids.has(item.id) && !lit.has(item.id)) lit.set(item.id, key);
  }
  return new Set(lit.values());
}
