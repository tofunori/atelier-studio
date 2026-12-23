export type AutomationRun = {
  id: string;
  status: "IN_PROGRESS" | "COMPLETED" | "FAILED" | "STOPPED";
  threadId: string;
  createdAt: number;
  completedAt?: number | null;
  error?: string | null;
};

export type Automation = {
  id: string;
  name: string;
  prompt: string;
  status: "ACTIVE" | "PAUSED";
  kind: "heartbeat" | "cron";
  rrule: string;
  targetThreadId?: string | null;
  projectRoot: string;
  provider: string;
  model?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
  nextRunAt?: number | null;
  lastRunAt?: number | null;
  lastError?: string | null;
  runs: AutomationRun[];
  createdAt: number;
  updatedAt: number;
};

export type ScheduleMode = "interval" | "hourly" | "daily" | "weekdays" | "weekly" | "custom";
export type ScheduleDraft = {
  mode: ScheduleMode;
  intervalMinutes: number;
  /** « 09:00 » */
  time: string;
  /** jours d'une règle hebdomadaire, dans l'ordre de la semaine */
  days: string[];
  customRrule: string;
};

export const WEEK = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const WORK_WEEK = WEEK.slice(0, 5).join();
const DEFAULT: Omit<ScheduleDraft, "mode" | "customRrule"> = { intervalMinutes: 30, time: "09:00", days: ["MO"] };

const inOrder = (days: string[]) => WEEK.filter((day) => days.includes(day));
const bare = (rrule: string) => rrule.trim().replace(/^RRULE:/i, "");

/** Ce que le serveur fait d'une règle (automations.rs, next_run_at) : tant de
 *  minutes entre deux passages, ou une heure et des jours. `null` pour tout le
 *  reste, que le formulaire ne sait pas dire sans en perdre une partie. */
type Rhythm = { minutes: number } | { time: string; days: string[] };

function rhythm(rrule: string): Rhythm | null {
  const value: Record<string, string> = {};
  for (const part of bare(rrule).toUpperCase().split(";")) {
    const [key, text] = part.split("=").map((side) => side.trim());
    if (!text || !["FREQ", "INTERVAL", "BYDAY", "BYHOUR", "BYMINUTE"].includes(key)) return null;
    value[key] = text;
  }
  const number = (key: string, fallback: number) => (value[key] === undefined ? fallback : Number(value[key]));
  const every = number("INTERVAL", 1);
  const minute = number("BYMINUTE", 0);
  if (![every, minute, number("BYHOUR", 9)].every(Number.isInteger)) return null;
  if (value.FREQ === "MINUTELY") return value.BYDAY || value.BYHOUR || value.BYMINUTE ? null : { minutes: every };
  if (value.FREQ === "HOURLY") return value.BYDAY || value.BYHOUR || minute || every * 60 > 999 ? null : { minutes: every * 60 };
  const days = value.BYDAY ? inOrder(value.BYDAY.split(",")) : value.FREQ === "DAILY" ? WEEK : [];
  if (every !== 1 || !days.length || !["DAILY", "WEEKLY"].includes(value.FREQ)) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return { time: `${pad(number("BYHOUR", 9))}:${pad(minute)}`, days };
}

export function scheduleFromRrule(rrule: string, kind: Automation["kind"]): ScheduleDraft {
  const base = { ...DEFAULT, customRrule: bare(rrule) };
  const read = rhythm(rrule);
  if (!read) return { ...base, mode: "custom" };
  if ("minutes" in read) {
    return { ...base, mode: kind === "cron" && read.minutes === 60 ? "hourly" : "interval", intervalMinutes: read.minutes };
  }
  const days = read.days.join();
  if (days === WEEK.join()) return { ...base, mode: "daily", time: read.time };
  if (days === WORK_WEEK) return { ...base, mode: "weekdays", time: read.time };
  return { ...base, mode: "weekly", time: read.time, days: read.days };
}

export function rruleFromSchedule(schedule: ScheduleDraft): string {
  const [hour, minute] = schedule.time.split(":").map(Number);
  const at = `BYHOUR=${hour};BYMINUTE=${minute}`;
  switch (schedule.mode) {
    case "interval": return `FREQ=MINUTELY;INTERVAL=${schedule.intervalMinutes}`;
    case "hourly": return "FREQ=HOURLY;INTERVAL=1;BYMINUTE=0";
    case "daily": return `FREQ=DAILY;${at}`;
    case "weekdays": return `FREQ=DAILY;BYDAY=${WORK_WEEK};${at}`;
    case "weekly": return `FREQ=WEEKLY;BYDAY=${inOrder(schedule.days).join()};${at}`;
    case "custom": return bare(schedule.customRrule);
  }
}

/** La règle à enregistrer : l'ancienne telle qu'écrite quand elle dit la même
 *  chose, pour que le prochain passage ne soit pas recalculé. */
export function keptRrule(previous: string | undefined, schedule: ScheduleDraft): string {
  const next = rruleFromSchedule(schedule);
  const same = previous !== undefined && JSON.stringify(rhythm(previous) ?? bare(previous)) === JSON.stringify(rhythm(next) ?? next);
  return same ? previous : next;
}

/** Le formulaire dit-il une règle que le serveur acceptera ? */
export function scheduleReady({ mode, intervalMinutes, time, days, customRrule }: ScheduleDraft): boolean {
  if (mode === "interval") return Number.isInteger(intervalMinutes) && intervalMinutes >= 1 && intervalMinutes <= 999;
  if (mode === "hourly") return true;
  if (mode === "custom") return /(^|;)FREQ=[A-Z]/i.test(bare(customRrule));
  return /^\d\d:\d\d$/.test(time) && (mode !== "weekly" || days.length > 0);
}
