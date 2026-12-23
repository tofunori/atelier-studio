// Une durée, écrite partout de la même façon et dans la langue de l'app :
// « 1,4 s » en français, “1.4 s” en anglais. Ce qui change d'un usage à
// l'autre, c'est la finesse, jamais l'orthographe.
import { formatDecimal } from "./formatNumber";
import { t } from "./i18n";

const MINUTE = 60_000;

/** Ce qui défile, à la seconde : « 44 s », « 3 min 47 s », « 1 h 5 min ». */
export function fmtClock(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  if (total < 60) return `${total} s`;
  const m = Math.floor(total / 60);
  if (m < 60) return total % 60 ? `${m} min ${total % 60} s` : `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 60)} h`;
}

/** Un appel d'outil, du ms à l'heure : « 320 ms », « 1,4 s », « 12 s ». La
 *  décimale ne vaut que sous dix secondes, là où elle change la lecture. */
export function fmtToolDur(ms: number): string {
  // Une heure de départ absente (0) donnait « 497943 h 22 min » (CHAT-29).
  if (ms > 24 * 60 * MINUTE) return "> 24 h";
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  return ms < 10_000 ? `${formatDecimal(ms / 1000, 0, 1)} s` : fmtClock(ms);
}

/** Une cellule de calcul, au centième : « < 0,01 s », « 0,84 s », « 12 s ». */
export function fmtRunDur(ms: number): string {
  if (ms >= 10_000) return fmtClock(ms);
  return `${ms < 10 ? "< " : ""}${formatDecimal(Math.max(ms, 10) / 1000, 2, 2)} s`;
}

/** Depuis quand, sans les secondes passé la minute : « 45 s », « 2 h 3 min ». */
export const fmtDuration = (ms: number): string => fmtClock(ms < MINUTE ? ms : ms - ms % MINUTE);

/** Un ordre de grandeur, d'une seule unité : « 12 s », « 4 min », « 3 h », « 2 j ». */
export function fmtSpan(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h` : t("time.short.d", { n: Math.round(h / 24) });
}
