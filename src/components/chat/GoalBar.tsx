// Thread-level goal: compact controls stay attached to the prompt;
// the complete objective remains available without truncation in the disclosure.
import { useEffect, useRef, useState } from "react";
import { fmtClock } from "../../lib/duration";
import { formatNumber } from "../../lib/formatNumber";
import { t } from "../../lib/i18n";
import type { AgentEvent } from "../../lib/ws";
import { Button, RowButton } from "../ui";
import { useChatClockVisible } from "./useStreamVisibility";

import { ChevronDownIcon, PauseIcon, PencilIcon, PlayIcon, SquareIcon, TargetIcon } from "lucide-react";
export type GoalInfo = NonNullable<Extract<AgentEvent, { kind: "goal" }>["goal"]>;

export const GoalGlyph = ({ size = 16 }: { size?: number }) => (
  <TargetIcon size={size} />
);

const Pencil = () => <PencilIcon size={14} />;

export function GoalBar({ goal, working, open, onOpen, onGoal, onStop }: {
  goal: GoalInfo;
  /** Une réponse est en cours. Sans elle, un objectif actif attend. */
  working: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
  /** `false` : rien n'est parti. */
  onGoal: (action: "set" | "clear", objective?: string, status?: "active" | "paused") => boolean | void;
  onStop: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState(goal.objective);
  const [elapsed, setElapsed] = useState(goal.timeUsedSeconds || 0);
  const editButton = useRef<HTMLButtonElement>(null);
  const state = goal.status === "active" && !working ? "awaiting" : goal.status;
  const active = state === "active";
  const showClock = useChatClockVisible(active);
  const resumable = state === "awaiting" || state === "paused" || state === "blocked" || state === "usageLimited";
  const statusLabel = t(`goal.status.${state === "blocked" ? "awaiting" : state}`);
  useEffect(() => { if (!editing) setEditText(goal.objective); }, [goal.objective, editing]);
  const clock = useRef({ key: goal.createdAt ?? goal.objective, base: goal.timeUsedSeconds || 0, at: performance.now(), running: active });
  useEffect(() => {
    const key = goal.createdAt ?? goal.objective;
    const previous = clock.current;
    const projected = previous.base + (previous.running ? (performance.now() - previous.at) / 1000 : 0);
    const base = Math.max(0, goal.timeUsedSeconds || 0, previous.key === key ? projected : 0);
    const started = performance.now();
    clock.current = { key, base, at: started, running: active };
    setElapsed(base);
    // Le travail continue à couvert. La projection ci-dessus le comptabilise
    // au retour ou lors d'une pause native, sans redessiner chaque seconde.
    if (!showClock) return;
    const id = window.setInterval(() => setElapsed(base + (performance.now() - started) / 1000), 1000);
    return () => window.clearInterval(id);
  }, [goal.createdAt, goal.objective, goal.timeUsedSeconds, active, showClock]);
  const toggle = () => { onOpen(!open); setEditing(false); };
  const finishEdit = () => { setEditing(false); editButton.current?.focus(); };
  const save = () => {
    const value = editText.trim();
    if (!value) return;
    if (value !== goal.objective && onGoal("set", value, goal.status === "paused" ? "paused" : "active") === false) return;
    finishEdit();
  };
  return (
    <div className={`goal-bar ${state}${open ? " open" : ""}`}>
      <div className="goal-head">
        <span className="goal-bar-glyph" title={statusLabel}><GoalGlyph /></span>
        <RowButton className="goal-bar-summary" title={t("goal.expand")} aria-label={`${t("goal.expand")} · ${statusLabel}`} aria-expanded={open} onClick={toggle}>
          <span className="goal-bar-obj" title={goal.objective}>{goal.objective}</span>
        </RowButton>
        <span className="goal-bar-time" title={t("goal.time")} aria-label={`${t("goal.time")} · ${fmtClock(elapsed * 1000)}`}>{fmtClock(elapsed * 1000)}</span>
        <span className="goal-bar-actions">
          {(active || resumable) && <RowButton className="goal-bar-control" title={resumable ? t("goal.resume") : t("goal.pause")} aria-label={resumable ? t("goal.resume") : t("goal.pause")}
            onClick={() => onGoal("set", goal.objective, resumable ? "active" : "paused")}>
            {resumable ? <PlayIcon size={14} /> : <PauseIcon size={14} />}
          </RowButton>}
          <RowButton ref={editButton} className="goal-bar-control" title={t("goal.edit")} aria-label={t("goal.edit")} onClick={() => { onOpen(true); setEditing(true); }}><Pencil /></RowButton>
          <RowButton className="goal-bar-control goal-bar-stop" title={t("goal.stop")} aria-label={t("goal.stop")} onClick={() => { if (onGoal("clear") !== false) onStop(); }}>
            <SquareIcon size={14} />
          </RowButton>
          <RowButton className="goal-bar-control" title={open ? t("action.close") : t("goal.details")} aria-label={t("goal.details")} aria-expanded={open} onClick={toggle}>
            <ChevronDownIcon size={12} className="goal-bar-chev" />
          </RowButton>
        </span>
      </div>
      {open && <div className="goal-bar-details">
        {editing ? <div className="goal-bar-edit">
          <textarea autoFocus aria-label={t("goal.edit")} value={editText} rows={4} onChange={e => setEditText(e.target.value)} onKeyDown={e => {
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finishEdit(); }
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); }
          }} />
          <div className="goal-bar-detail-actions">
            <Button variant="ghost" size="sm" onClick={finishEdit}>{t("action.cancel")}</Button>
            <Button variant="primary" size="sm" disabled={!editText.trim()} onClick={save}>{t("goal.update")}</Button>
          </div>
        </div> : <p className="goal-bar-objective">{goal.objective}</p>}
        <div className="goal-bar-meta">
          <span>{statusLabel}</span>
          {(goal.tokensUsed > 0 || goal.tokenBudget != null) && <span>{t("goal.tokens", { n: `${formatNumber(goal.tokensUsed || 0)}${goal.tokenBudget != null ? ` / ${formatNumber(goal.tokenBudget)}` : ""}` })}</span>}
        </div>
      </div>}
    </div>
  );
}
