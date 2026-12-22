// Les temps d'un calcul, dits de la même façon par Calculs et par la vue Slurm.
import { t } from "../../lib/i18n";

/** Horodatage du contrat (ISO ou epoch s/ms) → ms, ou null. */
export function toMs(value: string | number | null | undefined): number | null {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? (value < 1e12 ? value * 1_000 : value) : null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatDuration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1_000));
  if (seconds < 60) return t("calculs.duration-seconds", { count: seconds });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("calculs.duration-minutes", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 48) return t("calculs.duration-hours", { count: hours });
  return t("calculs.duration-days", { count: Math.round(hours / 24) });
}

export function formatTimestamp(value: string | number | null | undefined) {
  const ms = toMs(value);
  if (ms == null) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms));
}
