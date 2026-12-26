// La question dont on lit la réponse, rappelée en une ligne en haut du chat dès
// que sa bulle est sortie de la vue. Un clic y ramène.
import { useEffect, useRef, useState, type RefObject } from "react";
import { t } from "../../lib/i18n";
import { RowButton } from "../ui";
import type { TimelineVirtualItem } from "./ChatTimeline";
import { questionToRecall, recallPositions, type Question, type RecallHint } from "./recalledQuestion";
import "./QuestionRecall.css";

export default function QuestionRecall({ scrollerRef, rows, onJump }: {
  scrollerRef: RefObject<HTMLElement | null>;
  rows: TimelineVirtualItem[];
  onJump: (index: number) => void;
}) {
  const [question, setQuestion] = useState<Question | null>(null);
  // Le dernier texte reste pendant le fondu de sortie.
  const [shown, setShown] = useState<Question | null>(null);
  const onSize = useRef<(() => void) | null>(null);
  // Le volet peut se rétrécir sans changer scrollTop. Un seul observateur
  // par fil, y compris quand une réponse arrive par fragments.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const resize = new ResizeObserver(() => onSize.current?.());
    resize.observe(scroller);
    return () => resize.disconnect();
  }, [scrollerRef]);
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const places = recallPositions(rows);
    const hint: RecallHint = {};
    let frame = 0;
    const measure = () => {
      frame = 0;
      const found = questionToRecall(scroller, rows, places, hint);
      const same = (old: Question | null) => (old?.index === found?.index && old?.text === found?.text ? old : found);
      setQuestion(same);
      if (found) setShown(same);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    onSize.current = schedule;
    schedule();
    scroller.addEventListener("scroll", schedule, { passive: true });
    return () => {
      onSize.current = null;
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
