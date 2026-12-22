import { getResolvedLanguage, t } from "../../lib/i18n";
import type { GitFile, GitGroup, LedgerEntry } from "./types";

export const GIT_GROUPS: GitGroup[] = ["staged", "changes", "untracked"];

export function fileGroups(file: GitFile): GitGroup[] {
  if (file.status === "?" || file.status === "!") return ["untracked"];
  const groups: GitGroup[] = [];
  if (file.status[0] && file.status[0] !== ".") groups.push("staged");
  if (file.status[1] && file.status[1] !== ".") groups.push("changes");
  return groups.length ? groups : ["changes"];
}

export function groupFiles(files: GitFile[]): Record<GitGroup, GitFile[]> {
  return {
    staged: files.filter((file) => fileGroups(file).includes("staged")),
    changes: files.filter((file) => fileGroups(file).includes("changes")),
    untracked: files.filter((file) => fileGroups(file).includes("untracked")),
  };
}

export function shortStatus(file: GitFile) {
  if (file.status === "?") return "U";
  if (file.status.includes("R")) return "R";
  if (file.status.includes("A")) return "A";
  if (file.status.includes("D")) return "D";
  if (file.status.includes("M")) return "M";
  return file.status.trim() || "?";
}

/** Nom et dossier d'un chemin. Un dossier non suivi arrive avec sa barre
 * finale (« figures/essais/ ») : elle reste au nom, qui sinon serait vide. */
export function splitPath(path: string): { name: string; folder: string } {
  const isFolder = path.endsWith("/");
  const clean = isFolder ? path.slice(0, -1) : path;
  const slash = clean.lastIndexOf("/");
  return {
    name: `${clean.slice(slash + 1)}${isFolder ? "/" : ""}`,
    folder: slash > 0 ? clean.slice(0, slash) : "",
  };
}

/** Une référence telle que Git l'écrit (« HEAD -> main », « tag: v1 »). */
export function commitRef(decoration: string): { name: string; current: boolean } {
  const head = decoration.startsWith("HEAD -> ");
  return {
    name: decoration.replace(/^(HEAD -> |tag: )/, ""),
    current: head || decoration === "HEAD",
  };
}

export function isLowSignalFile(path: string) {
  return /\.bak|~$|\.log$|\.aux$/.test(path);
}

function locale() {
  return getResolvedLanguage() === "en" ? "en-CA" : "fr-CA";
}

export function formatCost(cost?: number | null) {
  if (cost == null) return "—";
  return new Intl.NumberFormat(locale(), {
    style: "currency", currency: "USD", currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 2, maximumFractionDigits: cost < 0.01 ? 4 : 2,
  }).format(cost);
}

export function dayKey(ts: string) {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return t("git.date-unknown");
  const day = date.toLocaleDateString(locale(), { weekday: "long", month: "long", day: "numeric" });
  return day.charAt(0).toLocaleUpperCase(locale()) + day.slice(1);
}

export function timeKey(ts: string) {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "--:--";
  return date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
}

/** Date d'un commit dans la liste : l'heure aujourd'hui, le jour ensuite. */
export function commitDay(value: string, now = new Date()) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  if (date.toDateString() === now.toDateString()) return timeKey(value);
  return date.toLocaleDateString(locale(), {
    day: "numeric", month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" as const }),
  });
}

/** La même date en entier, pour le détail et l'infobulle. */
export function commitMoment(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(locale(), {
    day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

export function filterLedgerEntries(entries: LedgerEntry[], query: string) {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return entries;
  return entries.filter((entry) => [
    entry.promptExcerpt,
    entry.provider,
    entry.threadTitle,
    ...(entry.filesChanged ?? []),
    ...(entry.tools ?? []).map((tool) => tool.name),
  ].some((value) => String(value ?? "").toLowerCase().includes(normalized)));
}

export function groupLedgerEntries(entries: LedgerEntry[]) {
  const groups = new Map<string, LedgerEntry[]>();
  for (const entry of entries) {
    const key = dayKey(entry.ts);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups.entries()];
}

export function diffClass(line: string) {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+") && !line.startsWith("+++")) return "add";
  if (line.startsWith("-") && !line.startsWith("---")) return "del";
  return "";
}
