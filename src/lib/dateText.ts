// Les dates et les heures dites dans la langue de l'app, de la même façon
// partout. La langue de l'app peut différer de celle du système : ne jamais
// laisser Intl choisir seul, « 22 déc. » sortait au milieu d'une page anglaise.
import { getResolvedLanguage, t } from "./i18n";

type At = Date | number | string;

/** La langue des formats Intl, avec les usages du Canada. */
export const dateLocale = () => (getResolvedLanguage() === "en" ? "en-CA" : "fr-CA");

/** Réglages › Général › Format d'heure ; « system » suit l'usage de la langue. */
export type ClockFormat = "system" | "24h" | "12h";
let clockFormat: ClockFormat = "system";
export function setClockFormat(next: ClockFormat) {
  clockFormat = next;
}

/** L'heure dans un format Intl qui porte aussi une date. */
export function clockParts(format: ClockFormat = clockFormat): Intl.DateTimeFormatOptions {
  const half = format === "12h" || (format === "system" && getResolvedLanguage() === "en");
  return { hour: half ? "numeric" : "2-digit", minute: "2-digit", hourCycle: half ? "h12" : "h23" };
}

// Une liste écrit une heure par rangée, et construire un formateur coûte cher.
const clocks = new Map<string, Intl.DateTimeFormat>();

/** « 09 h 05 », « 9:05 a.m. » : la même heure écrite pareil dans toute l'app. */
export function clockText(at: At, format?: ClockFormat): string {
  const parts = clockParts(format);
  const key = `${dateLocale()} ${parts.hourCycle}`;
  let clock = clocks.get(key);
  if (!clock) clocks.set(key, clock = new Intl.DateTimeFormat(dateLocale(), parts));
  return clock.format(new Date(at));
}

/** « 22 décembre 2026 à 14 h 05 » : la date et l'heure en entier. */
export const momentText = (at: At) => new Date(at).toLocaleString(dateLocale(), {
  day: "numeric", month: "long", year: "numeric", ...clockParts(),
});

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

/** Au bout d'une rangée, en très court : « maint. », « 5 min », « 3 h », « 2 j »,
 *  « 3 sem. », « 4 mois ». L'espace y est fine et insécable. */
export function ageText(at: At | null | undefined, now = Date.now()): string {
  const ts = at == null ? NaN : new Date(at).getTime();
  if (!Number.isFinite(ts)) return "";
  const min = Math.floor((now - ts) / 60_000);
  if (min < 1) return t("time.short.now");
  if (min < 60) return t("time.short.min", { n: min });
  const h = Math.floor(min / 60);
  if (h < 24) return t("time.short.h", { n: h });
  const d = Math.floor(h / 24);
  if (d < 7) return t("time.short.d", { n: d });
  if (d < 30) return t("time.short.w", { n: Math.floor(d / 7) });
  return t("time.short.mo", { n: Math.floor(d / 30) });
}

/** « dans 12 min », « dans 3 h », « dans 2 j » ; jamais moins d'une minute. */
export function soonText(at: At, now = Date.now()): string {
  const minutes = Math.max(1, Math.ceil((new Date(at).getTime() - now) / 60_000));
  if (minutes < 60) return t("time.in-minutes", { count: minutes });
  const hours = Math.round(minutes / 60);
  return hours < 24 ? t("time.in-hours", { count: hours }) : t("time.in-days", { count: Math.round(hours / 24) });
}
