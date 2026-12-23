// Mots des signaux du rail : seule partie de lib/railSignals que l'entrée
// charge (budget JS plein) ; le calcul vit dans le chunk de RailSignalsSource.
import { t } from "./i18n";

export type RailSignal = "wait" | "fail" | "run" | "unread";

/** Le mot d'un signal, dans la langue de l'app au moment de l'afficher. */
export function signalLabel(signal: RailSignal): string {
  return t(`signal.${signal}`);
}
