// La question dont on lit la réponse, rappelée en une ligne en haut du chat dès
// que sa bulle est sortie de la vue. Un clic y ramène.
import { useEffect, useState, type RefObject } from "react";
import { t } from "../../lib/i18n";
import { sentMessage, sentMessageName } from "../../lib/sentMessage";
import { RowButton } from "../ui";
import type { TimelineVirtualItem } from "./ChatTimeline";
import "./QuestionRecall.css";

/** Ce qui reste du tour sous le haut de la vue : en dessous, la question
 * suivante arrive et le rappel ne sert plus. */
const LEFT_PX = 72;

type Question = { index: number; text: string };

function questionAt(rows: TimelineVirtualItem[], at: number): Question | null {
  for (let i = at; i >= 0; i -= 1) {
    const row = rows[i];
    if (row.type !== "rendered" || row.item.type !== "event" || row.item.event.kind !== "user") continue;
    return { index: row.item.index, text: sentMessageName(sentMessage(row.item.event)) };
  }
  return null;
}

/** La question à rappeler, d'après ce qui est peint. */
export function questionToRecall(scroller: HTMLElement, rows: TimelineVirtualItem[]): Question | null {
  if (scroller.scrollTop < 8) return null;
  const top = scroller.getBoundingClientRect().top;
  const places = new Map(rows.map((row, i) => [row.key as string, i]));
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

export default function QuestionRecall({ scrollerRef, rows, onJump }: {
  scrollerRef: RefObject<HTMLElement | null>;
  rows: TimelineVirtualItem[];
  onJump: (index: number) => void;
}) {
  const [question, setQuestion] = useState<Question | null>(null);
  // Le dernier texte reste pendant le fondu de sortie.
  const [shown, setShown] = useState<Question | null>(null);
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const found = questionToRecall(scroller, rows);
      const same = (old: Question | null) => (old?.index === found?.index && old?.text === found?.text ? old : found);
      setQuestion(same);
      if (found) setShown(same);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    schedule();
    scroller.addEventListener("scroll", schedule, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", schedule);
      cancelAnimationFrame(frame);
    };
  }, [scrollerRef, rows]);
  if (!shown?.text) return null;
  return (
    <div className="question-recall" data-on={question ? "true" : undefined} aria-hidden={!question}>
      <RowButton className="question-recall-text" title={t("chat.question-recall")} tabIndex={question ? 0 : -1}
        onClick={() => question && onJump(question.index)}>
        {shown.text}
      </RowButton>
    </div>
  );
}
