import { useEffect, useMemo, useRef, useState } from "react";
import { requestAgentHistory } from "../lib/agentHistory";
import type { AgentEvent } from "../lib/ws";
import type { ThreadEventStore } from "../lib/threadEventStore";

const OPEN = 1;
const POLL_MS = 2_500;
const EMPTY_IDS: string[] = [];

type ParentAgentState = { status: string; ts: number | null };
const NO_AGENTS = { childIds: EMPTY_IDS, parentStates: new Map<string, ParentAgentState>() };

function isAgentActivity(event: AgentEvent): event is Extract<AgentEvent, { kind: "tool_update" }> & {
  agentActivity: NonNullable<Extract<AgentEvent, { kind: "tool_update" }>["agentActivity"]>;
} {
  return event.kind === "tool_update" && event.agentActivity != null;
}

// Un seul passage sur les événements du parent. Un fil sans sous-agent
// conserve les mêmes références même si de nouveaux messages arrivent.
function agentsInThread(events: AgentEvent[]) {
  let agents: Set<string> | undefined;
  let states: Map<string, ParentAgentState> | undefined;
  for (const event of events) {
    if (!isAgentActivity(event)) continue;
    agents ??= new Set();
    states ??= new Map();
    const activity = event.agentActivity;
    const ids = new Set([
      ...activity.receiverThreadIds,
      ...Object.keys(activity.agentsStates),
      ...(activity.agentThreadId ? [activity.agentThreadId] : []),
    ]);
    for (const id of ids) {
      if (!id) continue;
      agents.add(id);
      const state = activity.agentsStates[id];
      // A receiver id without a state is an observation boundary, not a new
      // working status. Only explicit states (or an explicit interruption)
      // may replace the latest known state.
      if (!state && activity.activityKind !== "interrupted") continue;
      const next = {
        status: state?.status ?? "interrupted",
        ts: event.ts ?? null,
      };
      const previous = states.get(id);
      if (previous && previous.ts != null
          && (next.ts == null || next.ts < previous.ts)) continue;
      states.set(id, next);
    }
  }
  return agents && states ? { childIds: [...agents], parentStates: states } : NO_AGENTS;
}

function isWorkingStatus(status: string | null | undefined): boolean {
  return /^(?:working|running|inprogress|started|pending|queued)$/iu.test(
    (status ?? "").replace(/[_-]/g, ""),
  );
}

function parentSettlesChild(status: string | null | undefined): boolean {
  return /^(?:completed?|done|finished|succeeded|success)$/iu.test(
    (status ?? "").replace(/[_-]/g, ""),
  );
}

function parentStopsChildSync(status: string | null | undefined): boolean {
  return /^(?:failed|errored?|error|interrupted|cancel+ed|shutdown|notfound)$/iu.test(
    (status ?? "").replace(/[_-]/g, ""),
  );
}

function latestLifecycle(events: AgentEvent[]): { kind: "started" | "terminal"; ts: number | null } | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    const ts = "ts" in event && typeof event.ts === "number" ? event.ts : null;
    if (event.kind === "started") return { kind: "started", ts };
    if (event.kind === "done" || event.kind === "error") return { kind: "terminal", ts };
  }
  return null;
}

function childNeedsPolling(
  events: AgentEvent[],
  parentState: ParentAgentState | undefined,
): boolean {
  const lifecycle = latestLifecycle(events);
  // A failed/interrupted parent is authoritative when the child did not emit
  // its own terminal record. A successful parent completion still receives one
  // final child snapshot, but it must not leave a timer running forever.
  if (parentStopsChildSync(parentState?.status)) return false;
  // A terminal parent observation gets one final history request (the request
  // effect below keys it by status+timestamp), then the interval stops. If
  // that final snapshot contains an explicit child start, the row can still
  // show it, but an absent/ancient transcript must not create an endless poll.
  if (parentSettlesChild(parentState?.status)) return false;
  if (!lifecycle) return Boolean(parentState && isWorkingStatus(parentState.status));
  if (lifecycle.kind === "started") return true;
  // A parent can emit a new working observation after a previous child turn
  // completed. The newer parent timestamp reopens synchronization for that
  // follow-up without treating the old terminal transcript as current.
  if (parentState && isWorkingStatus(parentState.status)
      && lifecycle.ts != null && parentState.ts != null && parentState.ts > lifecycle.ts) return true;
  return false;
}

function childIdsKey(ids: string[]): string {
  return ids.join("\u0000");
}

/**
 * Keeps child transcripts live for the parent activity group, including while
 * the Atelier detail tab is closed. The sidecar already owns the authoritative
 * history; this hook only requests snapshots and reads the shared store.
 */
export function useSubagentEvents({
  store,
  ws,
  parentThreadId,
  parentEvents,
  parentWorkingSince,
  paneHidden = false,
}: {
  store: ThreadEventStore;
  ws: WebSocket | null;
  parentThreadId: string | null;
  parentEvents: AgentEvent[];
  paneHidden?: boolean;
  /** Tour parent en cours (App.workingSince) ; null = parent au repos. Le
   * transcript ne suffit pas : `started` n'y est pas conservé, et un `done`
   * d'enfant manqué laisse son dernier état observé à « running » pour
   * toujours — sans cette garde, le timer de 2,5 s survivait au tour. */
  parentWorkingSince: number | null;
}): ReadonlyMap<string, AgentEvent[]> {
  const { childIds, parentStates } = useMemo(() => agentsInThread(parentEvents), [parentEvents]);
  const idsKey = childIdsKey(childIds);
  const [revision, setRevision] = useState(0);
  const requested = useRef(new Map<string, string>());
  const requestScope = useRef<{
    ws: WebSocket | null; parentThreadId: string | null; readyState: number;
    parentActive: boolean; paneHidden: boolean;
  } | null>(null);
  const readyState = ws?.readyState ?? 0;

  // Subscribe only to the child threads represented by the current parent
  // transcript. A panel being hidden must not disable these subscriptions.
  useEffect(() => {
    const unsubs = childIds.map((id) => store.subscribe(id, () => setRevision((value) => value + 1)));
    return () => unsubs.forEach((unsubscribe) => unsubscribe());
  }, [store, idsKey]);

  const eventsByThreadId = useMemo(() => {
    const next = new Map<string, AgentEvent[]>();
    for (const id of childIds) next.set(id, store.getThread(id));
    return next;
  }, [store, idsKey, revision]);

  const liveIds = useMemo(
    () => childIds.filter((id) => childNeedsPolling(eventsByThreadId.get(id) ?? [], parentStates.get(id))),
    [childIds, eventsByThreadId, parentStates],
  );
  // Only a running parent turn keeps a timer alive; the same rule gates the
  // detail panel (ThreadAgent). A parent at rest never polls, whatever the
  // children's last observed states.
  const parentActive = parentWorkingSince != null;
  const activeIds = parentActive ? liveIds : EMPTY_IDS;
  const activeIdsKey = childIdsKey(activeIds);

  useEffect(() => {
    const previous = requestScope.current;
    const same = previous && previous.ws === ws && previous.parentThreadId === parentThreadId
      && previous.readyState === readyState;
    requestScope.current = { ws, parentThreadId, readyState, parentActive, paneHidden };
    if (!same) requested.current.clear();
    if (!childIds.length) {
      requested.current.clear();
      return;
    }
    if (!parentThreadId || !ws || readyState !== OPEN) return;
    // Une transition, une fin et une réouverture dans le même rendu ne
    // justifient qu'une demande par enfant. Ne jamais reporter le « done »
    // du fil qu'on vient de quitter sur celui qu'on vient d'ouvrir.
    const ended = same && previous.parentActive && !parentActive;
    const resumed = same && previous.paneHidden && !paneHidden && parentActive && !document.hidden;
    const live = ended || resumed ? new Set(liveIds) : null;
    const entries = requested.current;
    // Les mises à jour d'un enfant ne changent normalement aucun identifiant.
    // Reconstruire l'ensemble seulement si un agent a disparu du parent.
    for (const id of childIds) {
      const state = parentStates.get(id);
      const key = state ? `${state.status}:${state.ts ?? ""}` : "no-state";
      if (entries.get(id) !== key || (ended && live?.has(id))) {
        requestAgentHistory(ws, parentThreadId, id);
        entries.set(id, key);
      } else if (resumed && live?.has(id)) {
        requestAgentHistory(ws, parentThreadId, id, store);
      }
    }
    if (entries.size > childIds.length) {
      const kept = new Set(childIds);
      for (const id of entries.keys()) if (!kept.has(id)) entries.delete(id);
    }
  }, [ws, store, parentThreadId, readyState, childIds, parentStates, parentActive, liveIds, paneHidden]);

  // Un volet de détail fermé laisse le groupe du parent visible. Seul le
  // masquage du chat entier permet d'endormir sa lecture périodique.
  useEffect(() => {
    if (paneHidden || !parentThreadId || !ws || readyState !== OPEN || !activeIds.length) return;
    return pollAgentHistory(() => {
      for (const id of activeIds) requestAgentHistory(ws, parentThreadId, id, store);
    });
  }, [ws, store, parentThreadId, readyState, activeIdsKey, paneHidden]);

  return eventsByThreadId;
}

/** Suspendre la minuterie elle-même. Les transitions de statut et la
 * lecture finale restent indépendantes de la visibilité de la fenêtre. */
export function pollAgentHistory(request: () => void) {
  let catchUp = false;
  let timer: number | undefined;
  const update = () => {
    if (document.hidden) {
      window.clearInterval(timer);
      timer = undefined;
      catchUp = true;
    } else if (timer === undefined) {
      if (catchUp) request();
      timer = window.setInterval(request, POLL_MS);
    }
  };
  document.addEventListener("visibilitychange", update);
  update();
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", update);
  };
}

export const subagentHistoryInternals = {
  childIdsFromEvents: (events: AgentEvent[]) => agentsInThread(events).childIds,
  childNeedsPolling,
  latestLifecycle,
  parentStatesFromEvents: (events: AgentEvent[]) => agentsInThread(events).parentStates,
};
