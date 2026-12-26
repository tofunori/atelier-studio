// Quelle question rappeler en haut du chat, d'après les rangées peintes.
import { sentMessage, sentMessageName } from "../../lib/sentMessage";
import type { TimelineVirtualItem } from "./ChatTimeline";

/** Ce qui reste du tour sous le haut de la vue : en dessous, la question
 * suivante arrive et le rappel ne sert plus. */
const LEFT_PX = 72;

export type Question = { index: number; text: string };

function questionAt(rows: TimelineVirtualItem[], at: number): Question | null {
  for (let i = at; i >= 0; i -= 1) {
    const row = rows[i];
    if (row.type !== "rendered" || row.item.type !== "event" || row.item.event.kind !== "user") continue;
    return { index: row.item.index, text: sentMessageName(sentMessage(row.item.event)) };
  }
  return null;
}

/** L'ordre ne change pas pendant le défilement, même dans un long fil. */
export function recallPositions(rows: TimelineVirtualItem[]): ReadonlyMap<string, number> {
  return new Map(rows.map((row, i) => [row.key, i]));
}

/** La question à rappeler, d'après ce qui est peint. */
export function questionToRecall(
  scroller: HTMLElement,
  rows: TimelineVirtualItem[],
  places = recallPositions(rows),
): Question | null {
  if (scroller.scrollTop < 8) return null;
  const top = scroller.getBoundingClientRect().top;
  let first: { at: number; bottom: number } | null = null;
  let next = Infinity;
  for (const el of scroller.querySelectorAll<HTMLElement>("[data-row-key]")) {
    const at = places.get(el.dataset.rowKey ?? "");
    if (at == null) continue;
    const box = el.getBoundingClientRect();
    if (el.classList.contains("opens-turn")) {
      // La bulle elle-même : l'air de la rangée ne compte pas.
      const bubble = el.querySelector(".user-wrap")?.getBoundingClientRect() ?? box;
      if (bubble.bottom >= top + 4) { next = Math.min(next, box.top); continue; }
    }
    if (box.bottom > top && (!first || at < first.at)) first = { at, bottom: box.bottom };
  }
  if (!first || next < top + LEFT_PX) return null;
  return questionAt(rows, first.at);
}
