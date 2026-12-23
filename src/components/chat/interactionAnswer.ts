import type { InteractionResponse } from "../../lib/ws";
import type { InteractionEvent } from "./HarnessInteraction";

/** Réponse envoyée à App (WS `interactionResponse`). Carte recopiée d'un fil
 *  lié (spécialiste délégué) : la réponse part au nom de ce fil, seul
 *  détenteur de la demande côté serveur. `false` : pas de connexion, rien
 *  n'est parti et la carte doit rester ouverte. */
export function sendInteractionAnswer(e: InteractionEvent, threadId: string | null, response: InteractionResponse): boolean {
  const detail: { threadId: string | null; requestId: string; response: InteractionResponse; accepted?: boolean } =
    { threadId: e.forThreadId ?? threadId, requestId: e.requestId, response };
  window.dispatchEvent(new CustomEvent("interaction-answer", { detail }));
  return detail.accepted !== false;
}
