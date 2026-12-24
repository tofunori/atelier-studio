// La fin d'un tour, lue au même endroit par tous : le fil, le rail, l'accueil,
// les notifications, le retour en arrière. Un tour finit par `done` ou par
// `error`, et les deux portent les mêmes traces : fichiers, point de retour,
// usage (docs/AGENT_HARNESS_CONTRACT.md).
import { t } from "../i18n";
import type { AgentEvent } from "../ws";

export type TurnEnd = Extract<AgentEvent, { kind: "done" | "error" }>;

export function isTurnEnd(event: AgentEvent): event is TurnEnd {
  return event.kind === "done" || event.kind === "error";
}

const STOPPED_STATUS = /^(stopped|interrupted|cancell?ed|aborted)$/i;
/** Ce qu'un Stop laissait dans le journal avant que le serveur ne l'écrive
 * dans `stopped`. Le texte entier : « CLI muet depuis 10 min, tour
 * interrompu » est une panne, et doit se lire. */
const STOPPED_TEXT = /^(interrupted( by user)?|\[request interrupted by user.*\]|tour interrompu|annulation demandée.*)$/i;

/** L'arrêt a-t-il été demandé ? */
export function isStoppedTerminal(event: AgentEvent): boolean {
  if (!isTurnEnd(event)) return false;
  if (event.stopped != null) return event.stopped;
  if (event.kind === "error") return STOPPED_TEXT.test(event.message.trim());
  return STOPPED_STATUS.test(event.status ?? "") || (event.ok === false && STOPPED_TEXT.test((event.result ?? "").trim()));
}

/** Le tour s'est-il arrêté avant d'avoir fini, demandé ou non ? */
export function isUnfinished(event: TurnEnd): boolean {
  return event.kind === "error" || event.ok === false || isStoppedTerminal(event);
}

/** Coupée par l'arrêt d'Atelier. Sa fin a pu s'écrire des heures plus tard, au
 * démarrage suivant : son heure ne dit pas quand la réponse s'est arrêtée. */
export function isCutTerminal(event: AgentEvent): boolean {
  return event.kind === "error" && event.cause === "app_closed";
}

/** Pourquoi la réponse a échoué. `null` : elle a réussi, ou on l'a arrêtée. */
export function failureText(event: TurnEnd): string | null {
  if (isStoppedTerminal(event) || !isUnfinished(event)) return null;
  if (isCutTerminal(event)) return t("chat.turn-cut");
  return (event.kind === "error" ? event.message : event.result)?.trim() || t("chat.turn-failed");
}

/** Combien de temps la réponse a duré avant qu'on l'arrête : depuis la question,
 * pas depuis un message ajouté en cours de route. */
export function stoppedAfterMs(events: AgentEvent[], end: number): number | null {
  const stop = events[end];
  if (!stop || !isTurnEnd(stop) || !isStoppedTerminal(stop) || !stop.ts) return null;
  let asked: number | null = null;
  for (let i = end - 1; i >= 0 && !isTurnEnd(events[i]); i -= 1) {
    const event = events[i];
    if (event.kind === "user") asked = event.ts ?? asked;
  }
  return asked == null ? null : Math.max(0, stop.ts - asked);
}

/** L'échec vient-il d'un compte à reconnecter ? */
export function needsLogin(failure: string): boolean {
  return /\blog ?in\b|\blogged (in|out)\b|\bsign(ed)? in\b|\bauthenti(cat|fication)|\boauth\b|\bunauthori[sz]ed\b|\bcredentials?\b|\bapi key\b/i.test(failure);
}
