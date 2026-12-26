// Quelle question rappeler en haut du chat, d'après les rangées peintes.
import { sentMessage, sentMessageName } from "../../lib/sentMessage";
import type { TimelineVirtualItem } from "./ChatTimeline";

/** Ce qui reste du tour sous le haut de la vue : en dessous, la question
 * suivante arrive et le rappel ne sert plus. */
const LEFT_PX = 72;

export type Question = { index: number; text: string };

/** Indice valable pour une seule liste de rangées. Aucun nœud conservé après
 * son retrait par la liste virtuelle, même si la personne cesse de défiler. */
export type RecallHint = { current?: { id: string; key: string; opens: boolean; question: Question | null } };

/** La bulle elle-même, sans l'espace en dessous. */
function bubbleInBand(row: HTMLElement, box: DOMRect, top: number) {
  if (box.top >= top + LEFT_PX || box.bottom <= top) return false;
  return (row.querySelector(".user-wrap")?.getBoundingClientRect() ?? box).bottom >= top + 4;
}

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
  const positions = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) positions.set(rows[i].key, i);
  return positions;
}

/** La question à rappeler, d'après ce qui est peint. */
export function questionToRecall(
  scroller: HTMLElement,
  rows: TimelineVirtualItem[],
  places = recallPositions(rows),
  hint?: RecallHint,
): Question | null {
  if (scroller.scrollTop < 8) return null;
  const top = scroller.getBoundingClientRect().top;
  // Une réponse longue peut défiler pendant des centaines d'images. Si la
  // même rangée couvre encore toute la bande du rappel, aucune autre question
  // n'y est entrée. Vérifier la clé aussi, car la liste recycle ses éléments.
  if (hint?.current) {
    const { id, key, opens, question } = hint.current;
    const row = scroller.ownerDocument.getElementById(id);
    if (row?.dataset.rowKey === key && scroller.contains(row) && row.classList.contains("opens-turn") === opens) {
      const box = row.getBoundingClientRect();
      if (opens ? bubbleInBand(row, box, top) : box.top <= top && box.bottom >= top + LEFT_PX) return question;
    }
    hint.current = undefined;
  }
  let first: { at: number; row: HTMLElement; covers: boolean } | null = null;
  for (const el of scroller.querySelectorAll<HTMLElement>("[data-row-key]")) {
    const at = places.get(el.dataset.rowKey ?? "");
    if (at == null) continue;
    const opens = el.classList.contains("opens-turn");
    if (!opens && first && at >= first.at) continue;
    const box = el.getBoundingClientRect();
    if (box.bottom <= top) continue;
    if (opens) {
      if (box.top >= top + LEFT_PX) continue;
      if (bubbleInBand(el, box, top)) {
        if (hint && el.id) hint.current = { id: el.id, key: rows[at].key, opens, question: null };
        return null;
      }
    }
    if (!first || at < first.at) {
      first = { at, row: el, covers: !opens && box.top <= top && box.bottom >= top + LEFT_PX };
    }
  }
  if (!first) return null;
  const question = questionAt(rows, first.at);
  if (hint && first.covers && first.row.id) {
    hint.current = { id: first.row.id, key: rows[first.at].key, opens: false, question };
  }
  return question;
}
