// La sélection de la liste. Elle survit à la fermeture de la surface.
import { useMemo, useState } from "react";
import type { ItemRow } from "./rows";
import { NOTHING, only, selectedRows, type Selection } from "./selection";
import type { LibraryItem } from "./types";

let kept = NOTHING;

export function useSelection(rows: readonly ItemRow[], items: readonly LibraryItem[]) {
  const [selection, setSelection] = useState(kept);
  const lit = useMemo(() => selectedRows(rows, selection), [rows, selection]);
  const chosen = useMemo(() => lit.size ? rows.filter((row) => lit.has(row.key)) : [], [rows, lit]);
  // Celui de la fiche : elle reste ouverte sur lui quand la liste ne le montre plus.
  const current = useMemo(() => {
    if (!selection.cursor) return;
    const id = Number(selection.cursor.split("/").pop());
    return items.find((item) => item.id === id);
  }, [items, selection.cursor]);
  const change = (next: Selection) => {
    kept = next;
    setSelection(next);
  };
  return {
    selection, lit, chosen, current, change,
    /** L'article seul, là où la liste le montre d'abord. */
    choose: (item: LibraryItem) => change(only({ kind: "item", key: String(item.id), item })),
  };
}
