// Le formulaire d'une automatisation : quoi, où, quand.
import { useState } from "react";
import {
  WEEK, keptRrule, rruleFromSchedule, scheduleFromRrule, scheduleReady,
  type Automation, type AutomationRun, type ScheduleDraft, type ScheduleMode,
} from "../../lib/automations";
import { clockText, dayText } from "../../lib/dateText";
import { t } from "../../lib/i18n";
import { providerName } from "../../lib/providerName";
import { answeringAgent, newChatAgents, type ProviderInfo } from "../../lib/providers";
import type { Thread } from "../../lib/ws";
import { RunMark, type RunTone } from "../compute/RunMark";
import { Select } from "../Select";
import { Input } from "../shadcn/input";
import { Textarea } from "../shadcn/textarea";
import { Button } from "../ui/Button";
import { DialogSurface } from "../ui/DialogSurface";
import { FormField, FormRow, FormRows } from "../ui/FormRow";
import { RowButton } from "../ui/RowButton";
import { SegmentedControl } from "../ui/SegmentedControl";
import { automationText, weekdayText } from "./automationText";

type Draft = Pick<Automation, "name" | "prompt" | "kind" | "targetThreadId" | "projectRoot" | "provider" | "model" | "effort">;

const MODES: Record<Automation["kind"], ScheduleMode[]> = {
  heartbeat: ["interval", "daily", "weekdays", "weekly", "custom"],
  cron: ["hourly", "daily", "weekdays", "weekly", "custom"],
};
const TIMED = new Set<ScheduleMode>(["daily", "weekdays", "weekly"]);
const TONE: Record<AutomationRun["status"], RunTone> = { IN_PROGRESS: "running", COMPLETED: "done", STOPPED: "stopped", FAILED: "failed" };
const SHOWN_RUNS = 5;

/** Les jours de la semaine, un bouton chacun ; il en reste toujours un d'allumé. */
function WeekDays({ days, onChange }: { days: string[]; onChange: (days: string[]) => void }) {
  return (
    <div className="automation-days" role="group" aria-label={automationText().days}>
      {WEEK.map((day) => {
        const on = days.includes(day);
        return (
          <RowButton
            key={day}
            className="automation-day"
            aria-pressed={on}
            aria-label={weekdayText(day, "long")}
            onClick={() => {
              if (!on) onChange([...days, day]);
              else if (days.length > 1) onChange(days.filter((other) => other !== day));
            }}
          >
            {weekdayText(day, "narrow")}
          </RowButton>
        );
      })}
    </div>
  );
}

function LatestRuns({ runs, threads, onOpen }: {
  runs: AutomationRun[];
  threads: Map<string, Thread>;
  onOpen: (thread: Thread) => void;
}) {
  const s = automationText();
  const word = { IN_PROGRESS: s.running, COMPLETED: s.done, STOPPED: s.stopped, FAILED: s.failed };
  return (
    <section className="automation-runs">
      <h3>{s.runs}</h3>
      {runs.slice(0, SHOWN_RUNS).map((run) => {
        const thread = threads.get(run.threadId);
        return (
          <RowButton key={run.id} className="automation-run" disabled={!thread} onClick={() => thread && onOpen(thread)}>
            <RunMark tone={TONE[run.status]} />
            <span className="automation-run-when">{dayText(run.createdAt)} · {clockText(run.createdAt)}</span>
            <span className="automation-run-state">{word[run.status]}</span>
            {run.error && <span className="automation-run-error">{run.error}</span>}
          </RowButton>
        );
      })}
    </section>
  );
}

export function AutomationDialog(p: {
  /** absente : on en crée une */
  automation?: Automation;
  automations: Automation[];
  threads: Thread[];
  favorites: string[];
  projects: string[];
  projectName: (root: string) => string;
  providers: ProviderInfo[];
  defaultProvider: string;
  preferredThreadId: string | null;
  preferredProjectRoot: string | null;
  saving: boolean;
  onSave: (automation: Partial<Automation>) => void;
  onClose: () => void;
  onOpenThread: (thread: Thread) => void;
}) {
  const s = automationText();
  const { automation } = p;
  const threads = new Map(p.threads.map((thread) => [thread.id, thread]));
  // Un chat ne porte qu'une automatisation active : les autres restent dans la
  // liste, éteints, avec la raison.
  const taken = new Set(p.automations
    .filter((other) => other.id !== automation?.id && other.kind === "heartbeat" && other.status === "ACTIVE")
    .map((other) => other.targetThreadId));
  const pinned = p.favorites.flatMap((id) => threads.get(id) ?? []);
  const agents = newChatAgents(p.providers).filter((agent) => agent.ok);

  const [draft, setDraft] = useState<Draft>(() => {
    if (automation) {
      const { name, prompt, kind, targetThreadId, projectRoot, model, effort } = automation;
      const provider = answeringAgent(p.providers, automation.provider, p.defaultProvider);
      return {
        name, prompt, kind, targetThreadId, projectRoot, provider,
        // le modèle enregistré appartient à l'agent qui a quitté Atelier
        ...(provider === automation.provider ? { model, effort } : { model: null, effort: null }),
      };
    }
    const free = pinned.filter((thread) => !taken.has(thread.id));
    const chat = free.find((thread) => thread.id === p.preferredThreadId) ?? free[0];
    return {
      name: "", prompt: "", model: null, effort: null,
      kind: chat ? "heartbeat" : "cron",
      targetThreadId: chat?.id ?? null,
      projectRoot: p.preferredProjectRoot ?? p.projects[0] ?? "",
      provider: (agents.find((agent) => agent.id === p.defaultProvider) ?? agents[0])?.id ?? p.defaultProvider,
    };
  });
  const [schedule, setSchedule] = useState<ScheduleDraft>(() =>
    scheduleFromRrule(automation?.rrule ?? "FREQ=DAILY", automation?.kind ?? "cron"));
  const edit = (patch: Partial<Draft>) => setDraft((now) => ({ ...now, ...patch }));
  const plan = (patch: Partial<ScheduleDraft>) => setSchedule((now) => ({ ...now, ...patch }));

  const heartbeat = draft.kind === "heartbeat";
  const target = draft.targetThreadId ? threads.get(draft.targetThreadId) : undefined;
  const chats = target && !pinned.includes(target) ? [target, ...pinned] : pinned;
  const agentChoices = agents.some((agent) => agent.id === draft.provider)
    ? agents : [{ id: draft.provider, label: p.providers.find((info) => info.id === draft.provider)?.label ?? providerName(draft.provider) }, ...agents];
  const roots = !draft.projectRoot || p.projects.includes(draft.projectRoot) ? p.projects : [draft.projectRoot, ...p.projects];
  const modes = MODES[draft.kind].includes(schedule.mode) ? MODES[draft.kind] : [schedule.mode, ...MODES[draft.kind]];
  const ready = Boolean(draft.name.trim() && draft.prompt.trim() && (!heartbeat || target)) && scheduleReady(schedule);

  function changeKind(kind: Automation["kind"]) {
    if (kind === draft.kind) return;
    edit({ kind });
    // la même fréquence, dite avec les mots de l'autre liste
    if (schedule.mode === "interval" || schedule.mode === "hourly") setSchedule(scheduleFromRrule(rruleFromSchedule(schedule), kind));
  }

  function save() {
    if (!ready || p.saving) return;
    p.onSave({
      ...(automation ? { id: automation.id } : { status: "ACTIVE" }),
      ...draft,
      name: draft.name.trim(),
      targetThreadId: heartbeat ? draft.targetThreadId : null,
      rrule: keptRrule(automation?.rrule, schedule),
    });
  }

  return (
    <DialogSurface
      open
      onOpenChange={(open) => { if (!open) p.onClose(); }}
      title={automation ? s.edit : s.create}
      description={automation?.status === "PAUSED" ? s.pausedText : undefined}
      className="automation-window"
      onSubmit={save}
      footerStart={automation && heartbeat && target
        ? <Button variant="ghost" onClick={() => p.onOpenThread(target)}>{s.openChat}</Button>
        : undefined}
      footer={(
        <>
          <Button variant="ghost" onClick={p.onClose}>{t("action.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready} loading={p.saving}>
            {automation ? t("action.save") : s.createAction}
          </Button>
        </>
      )}
    >
      <FormField label={s.name} htmlFor="automation-name">
        <Input id="automation-name" autoFocus={!automation} value={draft.name} onChange={(event) => edit({ name: event.target.value })} />
      </FormField>
      <FormField label={s.prompt} htmlFor="automation-prompt">
        <Textarea id="automation-prompt" rows={4} placeholder={s.promptHint} value={draft.prompt}
          onChange={(event) => edit({ prompt: event.target.value })} />
      </FormField>
      <FormRows>
        <FormRow label={s.where}>
          <SegmentedControl
            label={s.where}
            value={draft.kind}
            onChange={(kind) => changeKind(kind as Automation["kind"])}
            options={[{ value: "heartbeat", label: s.existingChat }, { value: "cron", label: s.newChat }]}
          />
        </FormRow>
        {heartbeat ? (
          <FormRow label={s.chat} hint={chats.length ? undefined : s.pinFirst}>
            {chats.length > 0 && (
              <Select
                ariaLabel={s.chat}
                placeholder={s.chooseChat}
                value={target ? target.id : ""}
                onChange={(id) => edit({ targetThreadId: id })}
                options={chats.map((thread) => ({
                  value: thread.id,
                  label: thread.title || t("tabs.untitled"),
                  disabled: taken.has(thread.id),
                  description: taken.has(thread.id) ? s.taken : undefined,
                }))}
              />
            )}
          </FormRow>
        ) : (
          <>
            <FormRow label={s.project}>
              <Select ariaLabel={s.project} value={draft.projectRoot} onChange={(projectRoot) => edit({ projectRoot })}
                options={roots.map((root) => ({ value: root, label: p.projectName(root) }))} />
            </FormRow>
            <FormRow label={s.agent}>
              {/* le modèle choisi avant appartient à l'agent d'avant */}
              <Select ariaLabel={s.agent} value={draft.provider} onChange={(provider) => edit({ provider, model: null, effort: null })}
                options={agentChoices.map((agent) => ({ value: agent.id, label: agent.label }))} />
            </FormRow>
          </>
        )}
        <FormRow label={s.frequency}>
          <Select
            ariaLabel={s.frequency}
            value={schedule.mode}
            // une règle personnalisée part de celle que le formulaire disait
            onChange={(mode) => plan({ mode: mode as ScheduleMode, ...(mode === "custom" ? { customRrule: rruleFromSchedule(schedule) } : {}) })}
            options={modes.map((mode) => ({ value: mode, label: s.modes[mode] }))}
          />
          {schedule.mode === "interval" && (
            <>
              <Input type="number" min={1} max={999} aria-label={`${s.frequency} (${s.minutes})`}
                value={Number.isNaN(schedule.intervalMinutes) ? "" : schedule.intervalMinutes}
                onChange={(event) => plan({ intervalMinutes: event.target.valueAsNumber })} />
              <span>{s.minutes}</span>
            </>
          )}
          {TIMED.has(schedule.mode) && (
            <Input type="time" aria-label={s.time} value={schedule.time} onChange={(event) => plan({ time: event.target.value })} />
          )}
        </FormRow>
        {schedule.mode === "weekly" && (
          <FormRow label={s.days}><WeekDays days={schedule.days} onChange={(days) => plan({ days })} /></FormRow>
        )}
        {schedule.mode === "custom" && (
          <FormRow label={s.rule} htmlFor="automation-rule">
            <Input id="automation-rule" className="automation-rule" spellCheck={false} value={schedule.customRrule}
              onChange={(event) => plan({ customRrule: event.target.value })} />
          </FormRow>
        )}
      </FormRows>
      <p className="automation-note">{s.readOnly}</p>
      {automation && automation.runs.length > 0 && (
        <LatestRuns runs={automation.runs} threads={threads} onOpen={p.onOpenThread} />
      )}
    </DialogSurface>
  );
}
