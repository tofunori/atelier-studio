import { useCallback, useEffect, useRef, type RefObject } from "react";
import { isAgentTranscript, openAgentTranscript } from "../lib/agentHistory";
import type { ThreadEventStore } from "../lib/threadEventStore";
import type { HistoryCursor } from "./useRecoverableReads";
import { selectEvictableThreads } from "../lib/threadEviction";

interface Options {
  activeId: string | null;
  socketRef: RefObject<WebSocket | null>;
  workingSinceRef: RefObject<Record<string, number | null>>;
  eventStore: ThreadEventStore;
  activeIdRef: RefObject<string | null>;
  openedAgentRef: RefObject<{ threadId: string } | null>;
  streamCoalescer: { flush(id: string): void };
  evictedThreadsRef: RefObject<Set<string>>;
  historyCursorsRef: RefObject<Map<string, HistoryCursor>>;
  sweepAppSnapPreviewUrls(): void;
}

/** Un changement de fil et la minuterie partagent la même politique de rétention.
 * Les données du flux sont lues à la demande sans abonnement aux deltas. */
export function useThreadEviction({
    activeId, socketRef, workingSinceRef, eventStore, activeIdRef, openedAgentRef, streamCoalescer,
    evictedThreadsRef, historyCursorsRef, sweepAppSnapPreviewUrls,
}: Options) {
  const reading = useRef<string | null>(null);
  const mruThreadsRef = useRef<string[]>([]);
  const { ref: eventsRef, update: setEvents } = eventStore;
  const runThreadEviction = useCallback(() => {
    const running = new Set(
      Object.entries(workingSinceRef.current)
        .filter(([, since]) => since != null)
        .map(([id]) => id),
    );
    const agentThreads = new Set(Object.keys(eventsRef.current)
      .filter(id => isAgentTranscript(eventsRef.current[id])));
    const toEvict = selectEvictableThreads({
      agentThreads,
      readingAgentThreadId: reading.current,
      events: eventsRef.current,
      activeId: activeIdRef.current,
      mru: mruThreadsRef.current,
      running,
      openedAgentThreadId: openedAgentRef.current?.threadId ?? null,
    });
    if (!toEvict.length) return;
    // flush avant suppression : annule tout rAF de coalescing en attente pour
    // ces fils, sinon une frame déjà programmée pourrait repeupler
    // `events[id]` juste après sa suppression — les deltas déjà appliqués
    // sont ensuite supprimés avec le reste (pas "préservés").
    for (const id of toEvict) streamCoalescer.flush(id);
    // Seuls les fils ordinaires consomment ces marqueurs via getHistory.
    for (const id of toEvict) if (!agentThreads.has(id)) evictedThreadsRef.current.add(id);
    // Eviction drops the materialized history, so its cursor is no longer
    // usable: the next selection must request an authoritative snapshot.
    for (const id of toEvict) historyCursorsRef.current.delete(id);
    setEvents((prev) => {
      const next = { ...prev };
      for (const id of toEvict) delete next[id];
      return next;
    });
  }, [workingSinceRef, eventsRef, activeIdRef, openedAgentRef, streamCoalescer, evictedThreadsRef, historyCursorsRef, setEvents]);
  useEffect(() => {
    if (!activeId) return;
    const mru = mruThreadsRef.current;
    if (mru[0] !== activeId) {
      mruThreadsRef.current = [activeId, ...mru.filter((id) => id !== activeId)].slice(0, 3);
    }
    runThreadEviction();
  }, [activeId, runThreadEviction]);
  // Au repos, l'éviction ne tournait qu'au changement de fil actif : un fil
  // peuplé en arrière-plan par le WS (tour autonome, sous-agent, automation)
  // ne sortait jamais de `events` tant qu'on ne changeait pas de fil. Un
  // passage périodique libère aussi les blobs appsnap orphelins.
  useEffect(() => {
    const timer = window.setInterval(() => {
      runThreadEviction();
      sweepAppSnapPreviewUrls();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [runThreadEviction, sweepAppSnapPreviewUrls]);

  // Dans le chat, l'identifiant actif reste celui du parent. Garder le
  // transcript tant que le lecteur est monté, y compris derrière un volet.
  return useCallback((id: string) => {
    reading.current = id;
    const ws = socketRef.current;
    const parent = activeIdRef.current;
    if (ws && parent) openAgentTranscript(ws, parent, id, eventStore);
    return () => { if (reading.current === id) reading.current = null; };
  }, [socketRef, activeIdRef, eventStore]);
}
