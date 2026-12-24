import type { AgentEvent } from "./ws";
import { isTurnEnd } from "./chat/turnEnd";

const turnOf = (event: AgentEvent | undefined) =>
  event?.meta && "turnId" in event.meta ? event.meta.turnId : undefined;

/** Où ramener les fichiers quand on revient avant ce message : à l'état d'avant
 *  le tour qu'il a ouvert. Un message ajouté pendant une réponse n'a pas de
 *  point à lui, et celui du tour déferait aussi ce que le premier a demandé :
 *  sans `snapshotSha`, les fichiers restent comme ils sont. */
export function checkpointAfterUser(events: AgentEvent[], index: number): { turnId?: string; snapshotSha?: string } {
  const turnId = turnOf(events[index]);
  if (turnId) {
    let opening = index - 1;
    while (opening >= 0 && events[opening].kind !== "user") opening -= 1;
    if (opening >= 0 && turnOf(events[opening]) === turnId) return { turnId };
  }
  for (let after = index + 1; after < events.length; after += 1) {
    const event = events[after];
    if (isTurnEnd(event) && event.checkpoint && (!turnId || turnOf(event) === turnId)) {
      return { turnId, snapshotSha: event.checkpoint.snapshotSha };
    }
  }
  return { turnId };
}
