// Mots et rang des signaux de la colonne : seule partie de lib/railSignals que
// l'entrée charge (budget JS plein) ; le calcul vit dans le chunk de
// RailSignalsSource.
import { t } from "./i18n";

export type RailSignal = "wait" | "fail" | "run" | "unread";

/** Le mot d'un signal, dans la langue de l'app au moment de l'afficher. */
export function signalLabel(signal: RailSignal): string {
  return t(`signal.${signal}`);
}

/** Priorité quand un signe résume plusieurs chats : ce qui t'attend d'abord. */
const RANK: Record<RailSignal, number> = { wait: 4, fail: 3, run: 2, unread: 1 };

export function strongest(signals: Iterable<RailSignal | null | undefined>): RailSignal | null {
  let best: RailSignal | null = null;
  for (const signal of signals) if (signal && (!best || RANK[signal] > RANK[best])) best = signal;
  return best;
}
