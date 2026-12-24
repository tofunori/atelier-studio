// Messages partis dont le serveur n'a pas encore accusé réception (2026-12-22).
// Ils restent sur disque jusqu'à l'accusé : si le serveur meurt avant d'en lire
// un et que l'app se ferme, le message repart à la prochaine connexion au lieu
// de disparaître avec la fenêtre.
import { persistableAttachment, type QueuedTurn } from "./chatDraftStore";
import type { SendOptions } from "./ws";

export type OutgoingMessage = {
  threadId: string;
  /** Ce qui est parti, à l'octet près : un renvoi doit être le même message. */
  payload: SendOptions;
  /** Ce qui a été écrit, pour le rendre au champ s'il est refusé. */
  turn: QueuedTurn;
};
export type TrackedMessage = OutgoingMessage & { resends: number };

const STORAGE_KEY = "atelier-studio.outgoing-messages:v1";
export const MAX_RESENDS = 3;
const MAX_MESSAGES = 64;
const MAX_STORED_CHARS = 1_000_000;
/** Le serveur garde ses accusés 30 jours : au-delà, « inconnu » ne prouve plus
 *  que le message n'est jamais arrivé. Bien avant, il cesse de repartir seul. */
const MAX_AGE_MS = 7 * 24 * 3_600_000;

function validMessage(value: unknown): value is OutgoingMessage {
  if (!value || typeof value !== "object") return false;
  const { threadId, payload, turn } = value as Partial<OutgoingMessage>;
  return typeof threadId === "string" && Boolean(payload) && typeof payload === "object" &&
    payload!.threadId === threadId && typeof payload!.prompt === "string" &&
    Boolean(turn) && typeof turn === "object" && typeof turn!.id === "string" &&
    turn!.id === payload!.clientMessageId && typeof turn!.prompt === "string" && Array.isArray(turn!.attachments);
}

export function loadOutgoingMessages(
  now = Date.now(),
  storage: Pick<Storage, "getItem"> = localStorage,
): Map<string, TrackedMessage> {
  try {
    const parsed = JSON.parse(storage.getItem(STORAGE_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return new Map();
    return new Map(parsed.filter(validMessage).map((message) => [
      message.turn.id,
      { ...message, resends: now - (Number(message.turn.createdAt) || 0) > MAX_AGE_MS ? MAX_RESENDS : 0 },
    ]));
  } catch {
    return new Map();
  }
}

export function saveOutgoingMessages(
  messages: Map<string, TrackedMessage>,
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = localStorage,
): void {
  // Le plus ancien cède la place : au-delà, le serveur a répondu depuis longtemps.
  while (messages.size > MAX_MESSAGES) messages.delete(messages.keys().next().value!);
  try {
    if (!messages.size) {
      if (storage.getItem(STORAGE_KEY) != null) storage.removeItem(STORAGE_KEY);
      return;
    }
    const stored = JSON.stringify([...messages.values()].map(({ threadId, payload, turn }) => ({
      threadId, payload, turn: { ...turn, attachments: turn.attachments.map(persistableAttachment) },
    })));
    if (stored.length <= MAX_STORED_CHARS) storage.setItem(STORAGE_KEY, stored);
  } catch { /* quota ou webview restreinte : le suivi continue en mémoire */ }
}
