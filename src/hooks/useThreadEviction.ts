import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { ThreadEventStore } from "../lib/threadEventStore";
import type { HistoryCursor } from "./useRecoverableReads";
import { selectEvictableThreads } from "../lib/threadEviction";

interface Options {
  activeId: string | null;
  workingSinceRef: RefObject<Record<string, number | null>>;
  eventStore: ThreadEventStore;
  activeIdRef: RefObject<string | null>;
  openedAgentRef: RefObject<{ threadId: string } | null>;
  streamCoalescer: { flush(id: string): void };
  evictedThreadsRef: RefObject<Set<string>>;
  historyCursorsRef: RefObject<Map<string, HistoryCursor>>;
  agentHistoryFps: RefObject<Map<string, string>>;
  sweepAppSnapPreviewUrls(): void;
}

/** Un changement de fil et la minuterie partagent la même politique de rétention.
 * Les données du flux sont lues à la demande sans abonnement aux deltas. */
export function useThreadEviction({
    activeId, workingSinceRef, eventStore, activeIdRef, openedAgentRef, streamCoalescer,
    evictedThreadsRef, historyCursorsRef, agentHistoryFps, sweepAppSnapPreviewUrls,
}: Options) {
  const mruThreadsRef = useRef<string[]>([]);
  const { ref: eventsRef, update: setEvents } = eventStore;
  const runThreadEviction = useCallback(() => {
    const running = new Set(
      Object.entries(workingSinceRef.current)
        .filter(([, since]) => since != null)
        .map(([id]) => id),
    );
    const toEvict = selectEvictableThreads({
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
    for (const id of toEvict) evictedThreadsRef.current.add(id);
    // Eviction drops the materialized history, so its cursor is no longer
    // usable: the next selection must request an authoritative snapshot.
    for (const id of toEvict) historyCursorsRef.current.delete(id);
    // l'empreinte agentHistory doit suivre l'éviction : sans ça un fil
    // d'agent évincé serait vu « inchangé » et ne se repeuplerait jamais
    for (const id of toEvict) agentHistoryFps.current.delete(id);
    setEvents((prev) => {
      const next = { ...prev };
      for (const id of toEvict) delete next[id];
      return next;
    });
  }, [workingSinceRef, eventsRef, activeIdRef, openedAgentRef, streamCoalescer, evictedThreadsRef, historyCursorsRef, agentHistoryFps, setEvents]);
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
}
