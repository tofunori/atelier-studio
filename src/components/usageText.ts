// Textes de la fenêtre du quota ; son titre, dit aussi par le rail et la
// colonne, reste dans i18n.ts.
import { french } from "../lib/frenchSpaces";
import { getResolvedLanguage } from "../lib/i18n";

const FR = french({
  hours: (n: number): string => `${n} h`,
  days: (n: number): string => `${n} j`,
  week: "Semaine",
  resetsAt: (moment: string): string => `Remis à zéro le ${moment}`,
  wasReset: "remis à zéro",
  updated: (ago: string): string => `mis à jour ${ago}`,
  today: "aujourd’hui",
  lastWeek: "7 derniers jours",
  tokens: (n: string): string => `${n} tokens`,
  turns: (n: number): string => (n < 2 ? `${n} tour` : `${n} tours`),
  models: "Modèles, aujourd’hui",
  output: "tokens écrits",
  silent: (names: string): string => `Quota non communiqué : ${names}`,
  empty: "Aucun quota pour l’instant. Il apparaît après un premier échange avec Claude, Codex ou Grok.",
});

const EN: typeof FR = {
  hours: (n) => `${n} h`,
  days: (n) => `${n} d`,
  week: "Week",
  resetsAt: (moment) => `Resets ${moment}`,
  wasReset: "reset",
  updated: (ago) => `updated ${ago}`,
  today: "today",
  lastWeek: "last 7 days",
  tokens: (n) => `${n} tokens`,
  turns: (n) => (n === 1 ? "1 turn" : `${n} turns`),
  models: "Models, today",
  output: "tokens written",
  silent: (names) => `Quota not reported: ${names}`,
  empty: "No quota yet. It shows up after a first exchange with Claude, Codex or Grok.",
};

export const usageText = () => (getResolvedLanguage() === "en" ? EN : FR);
