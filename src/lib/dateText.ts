// Les dates et les heures dites dans la langue de l'app, de la même façon
// partout. La langue de l'app peut différer de celle du système : ne jamais
// laisser Intl choisir seul, « 22 déc. » sortait au milieu d'une page anglaise.
import { getResolvedLanguage, t } from "./i18n";

type At = Date | number | string;

/** La langue des formats Intl, avec les usages du Canada. */
export const dateLocale = () => (getResolvedLanguage() === "en" ? "en-CA" : "fr-CA");

/** « 14 h 05 ». */
export const clockText = (at: At) =>
  new Date(at).toLocaleTimeString(dateLocale(), { hour: "2-digit", minute: "2-digit" });

/** « 7 juil. » ; l'année s'ajoute quand ce n'est pas celle en cours. */
export function dayText(at: At, now: At = Date.now()): string {
  const day = new Date(at);
  return day.toLocaleDateString(dateLocale(), {
    day: "numeric", month: "short",
    ...(day.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}),
  });
}

/** « à l'instant », « il y a 5 min », « hier », « il y a 3 j », puis la date. */
export function agoText(at: At | undefined, now = Date.now()): string {
  const ts = at == null ? NaN : new Date(at).getTime();
  if (!Number.isFinite(ts)) return "";
  const minutes = Math.floor((now - ts) / 60_000);
  if (minutes < 1) return t("time.just-now");
  if (minutes < 60) return t("time.minutes-ago", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("time.hours-ago", { count: hours });
  const days = Math.floor(hours / 24);
  if (days === 1) return t("time.yesterday");
  return days < 7 ? t("time.days-ago", { count: days }) : dayText(ts, now);
}
