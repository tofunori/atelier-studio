// Textes des automatisations, et leur fréquence dite en quelques mots.
import { WEEK, scheduleFromRrule, type Automation, type ScheduleMode } from "../../lib/automations";
import { clockText, dateLocale, soonText } from "../../lib/dateText";
import { french } from "../../lib/frenchSpaces";
import { getResolvedLanguage } from "../../lib/i18n";

const FR = french({
  count: (n: number) => (n > 1 ? `${n} automatisations` : "1 automatisation"),
  create: "Nouvelle automatisation",
  edit: "Modifier l’automatisation",
  empty: "Aucune automatisation",
  emptyText: "À heure fixe, Atelier revient dans un chat épinglé ou en ouvre un nouveau.",
  returnsTo: (chat: string) => `Revient dans « ${chat} »`,
  opensIn: (project: string) => `Ouvre un nouveau chat dans ${project}`,
  name: "Nom",
  prompt: "Consigne",
  promptHint: "Ce que l’agent doit lire, et ce qu’il doit te répondre",
  where: "Où",
  existingChat: "Chat existant",
  newChat: "Nouveau chat",
  chat: "Chat",
  chooseChat: "Choisir un chat épinglé",
  pinFirst: "Épingle d’abord un chat : c’est là qu’Atelier reviendra.",
  taken: "A déjà une automatisation",
  project: "Projet",
  agent: "Agent",
  frequency: "Fréquence",
  modes: {
    interval: "Toutes les…",
    hourly: "Chaque heure",
    daily: "Chaque jour",
    weekdays: "Jours ouvrables",
    weekly: "Chaque semaine",
    custom: "Personnalisée",
  } satisfies Record<ScheduleMode, string>,
  everyMinutes: (n: number) => `Toutes les ${n} min`,
  everyHours: (n: number) => `Toutes les ${n} h`,
  everyDay: (day: string) => `Chaque ${day}`,
  minutes: "min",
  time: "Heure",
  days: "Jours",
  rule: "Règle (RRULE)",
  readOnly: "À l’heure dite, l’agent lit et répond. Il ne modifie aucun fichier.",
  pausedText: "En pause : elle ne se lancera pas tant que tu ne la reprends pas.",
  runs: "Dernières exécutions",
  running: "En cours",
  done: "Terminée",
  stopped: "Arrêtée",
  failed: "Échec",
  paused: "En pause",
  started: "Automatisation lancée",
  runNow: "Lancer maintenant",
  pause: "Mettre en pause",
  resume: "Reprendre",
  openChat: "Ouvrir le chat",
  createAction: "Créer",
  deleteTitle: (name: string) => `Supprimer « ${name} » ?`,
  deleteText: "Elle ne se lancera plus. Les chats déjà ouverts restent.",
});

const EN: typeof FR = {
  count: (n) => (n > 1 ? `${n} scheduled tasks` : "1 scheduled task"),
  create: "New scheduled task",
  edit: "Edit scheduled task",
  empty: "No scheduled tasks",
  emptyText: "On a schedule, Atelier comes back to a pinned chat or opens a new one.",
  returnsTo: (chat) => `Comes back to “${chat}”`,
  opensIn: (project) => `Opens a new chat in ${project}`,
  name: "Name",
  prompt: "Prompt",
  promptHint: "What the agent should read, and what it should tell you",
  where: "Where",
  existingChat: "Existing chat",
  newChat: "New chat",
  chat: "Chat",
  chooseChat: "Choose a pinned chat",
  pinFirst: "Pin a chat first: that is where Atelier will come back.",
  taken: "Already has a scheduled task",
  project: "Project",
  agent: "Agent",
  frequency: "Frequency",
  modes: {
    interval: "Every…",
    hourly: "Every hour",
    daily: "Every day",
    weekdays: "Weekdays",
    weekly: "Every week",
    custom: "Custom",
  },
  everyMinutes: (n) => `Every ${n} min`,
  everyHours: (n) => `Every ${n} h`,
  everyDay: (day) => `Every ${day}`,
  minutes: "min",
  time: "Time",
  days: "Days",
  rule: "Rule (RRULE)",
  readOnly: "On schedule, the agent reads and replies. It never changes a file.",
  pausedText: "Paused: it will not run until you resume it.",
  runs: "Latest runs",
  running: "Running",
  done: "Done",
  stopped: "Stopped",
  failed: "Failed",
  paused: "Paused",
  started: "Scheduled task started",
  runNow: "Run now",
  pause: "Pause",
  resume: "Resume",
  openChat: "Open chat",
  createAction: "Create",
  deleteTitle: (name) => `Delete “${name}”?`,
  deleteText: "It will not run again. Chats already open stay.",
};

export const automationText = () => (getResolvedLanguage() === "fr" ? FR : EN);

/** « lundi », « lun. » ou « L », dans la langue de l'app. */
export const weekdayText = (day: string, weekday: "long" | "short" | "narrow") =>
  // le 1er janvier 2024 était un lundi
  new Date(2024, 0, 1 + WEEK.indexOf(day)).toLocaleDateString(dateLocale(), { weekday });

/** La fréquence, puis l'heure ; sans heure fixe, le temps qu'il reste. */
export function rhythmText(automation: Automation): string[] {
  const s = automationText();
  const { mode, intervalMinutes: minutes, time, days } = scheduleFromRrule(automation.rrule, automation.kind);
  if (mode === "daily" || mode === "weekdays" || mode === "weekly") {
    const [hour, minute] = time.split(":").map(Number);
    const at = clockText(new Date(2024, 0, 1, hour, minute));
    if (mode !== "weekly") return [s.modes[mode], at];
    return [days.length === 1 ? s.everyDay(weekdayText(days[0], "long")) : days.map((day) => weekdayText(day, "short")).join(" "), at];
  }
  const every = mode === "custom" ? s.modes.custom
    : mode === "hourly" || minutes === 60 ? s.modes.hourly
      : minutes % 60 ? s.everyMinutes(minutes) : s.everyHours(minutes / 60);
  return automation.status === "ACTIVE" && automation.nextRunAt ? [every, soonText(automation.nextRunAt)] : [every];
}
