import { useState } from "react";
import type { RowDrag } from "./ThreadRow";

/** Glisser une rangée sur une autre de la même liste : `onDrop(prise, visée)`. */
export function useRowDrag(onDrop: (from: string, to: string) => void): (id: string) => RowDrag {
  const [from, setFrom] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const end = () => { setFrom(null); setOver(null); };
  return (id) => ({
    over: over === id && from !== id,
    onDragStart: (event) => {
      setFrom(id);
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", id);
    },
    onDragOver: (event) => {
      if (!from || from === id) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setOver(id);
    },
    onDragLeave: () => setOver((current) => (current === id ? null : current)),
    onDrop: (event) => {
      event.preventDefault();
      if (from && from !== id) onDrop(from, id);
      end();
    },
    onDragEnd: end,
  });
}
