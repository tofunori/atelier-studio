import type { AgentEvent, Thread } from "./ws";

export type ForkThreadPayload = {
  type: "forkThread";
  /** Le même que `newThreadId` : une réponse d'erreur nomme ainsi sa branche. */
  requestId: string;
  newThreadId: string;
  fromThreadId: string;
  eventId?: string;
  contextEvents: Array<{ kind: "user" | "text"; text: string }>;
};

/** Ce que la fenêtre sait déjà d'une branche que le serveur va créer : son
 *  agent, son titre et les réglages qu'il lui transmettra. Jamais ce que la
 *  source est pour un autre chat (lien, délégation, rapport rendu). */
export function branchOf(source: Thread, id: string): Thread {
  const now = new Date().toISOString();
  const {
    projectRoot, provider, title, consigne, kbSourceIds, kbFullContent, kernelEnabled, kernelEnv,
    permissionGrants, lastTurn, permissionModeAt,
  } = source;
  return {
    id, projectRoot, provider, title, consigne, kbSourceIds, kbFullContent, kernelEnabled, kernelEnv,
    permissionGrants, lastTurn, permissionModeAt,
    sessionId: null,
    status: "idle",
    updatedAt: now,
    fork: { parentThreadId: source.id, depth: (source.fork?.depth ?? 0) + 1, forkedAt: now },
  };
}

/** Construit une bifurcation sans dépendre de l'agent : le serveur copie le
 * journal jusqu'au point choisi, puis fait partir l'agent du même endroit. */
export function buildForkThreadPayload(
  fromThreadId: string,
  newThreadId: string,
  index: number,
  events: AgentEvent[],
): { forkEvents: AgentEvent[]; payload: ForkThreadPayload } {
  const forkEvents = events.slice(0, index + 1);
  const point = forkEvents[index];
  const eventId = point?.meta && "eventId" in point.meta ? point.meta.eventId : undefined;
  return {
    forkEvents,
    payload: {
      type: "forkThread",
      requestId: newThreadId,
      newThreadId,
      fromThreadId,
      ...(eventId ? { eventId } : {}),
      contextEvents: forkEvents.flatMap((event) =>
        event.kind === "user" || event.kind === "text"
          ? [{ kind: event.kind, text: event.text }]
          : [],
      ),
    },
  };
}
