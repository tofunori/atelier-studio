import { createContext, useCallback, useContext, useMemo, useRef, useSyncExternalStore } from "react";
import type { ThreadEventStore } from "../lib/threadEventStore";
import type { AgentEvent } from "../lib/ws";

/** La timeline lit l'instantané COMMITTED : un delta de streaming qui ne fait
 * que faire grandir la dernière bulle ne la re-rend pas (voir threadEventStore). */
export function useThreadEvents(store: ThreadEventStore, threadId: string | null) {
  const subscribe = useCallback((notify: () => void) => store.subscribe(threadId, notify), [store, threadId]);
  const snapshot = useCallback(() => store.getCommitted(threadId), [store, threadId]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
const noSubscription = () => () => {};
const EMPTY_TRANSCRIPT: AgentEvent[] = [];

/** Le panneau d'un sous-agent lit aussi les corrections du dernier texte,
 * à taille de liste constante. Seul le lecteur ouvert suit ces révisions.
 * Le parent reste abonné aux changements de structure de ses enfants. */
export function useAgentTranscript(
  store: ThreadEventStore | null, threadId: string | null, visible: boolean, fallback = EMPTY_TRANSCRIPT,
) {
  const subscribe = useCallback((notify: () => void) =>
    store && visible ? store.subscribeLive(threadId, notify) : noSubscription(),
  [store, threadId, visible]);
  const snapshot = useCallback(() => store?.getThread(threadId) ?? fallback, [store, threadId, fallback]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** The home feed reads all conversations only while it is actually displayed. */
export function useHomeThreadEvents(store: ThreadEventStore, visible: boolean) {
  const snapshot = visible ? store.getCommittedSnapshot : store.getEmptySnapshot;
  return useSyncExternalStore(visible ? store.subscribeAll : noSubscription, snapshot, snapshot);
}

/** Store du fil affiché, posé par ThreadChat. Absent (tests, aperçus) : les
 * bulles vivantes retombent sur le texte de leur événement. */
export const ThreadEventStoreContext = createContext<ThreadEventStore | null>(null);

/** La frappe et la ligne de statut ont leur propre cadence de publication.
 * Leur donner accès aux arrivées sans abonner le rendu au texte brut. */
export type LiveAnswer = {
  read: () => string;
  subscribe: (notify: (text: string) => void) => () => void;
};

export type LivePosition = { index: number; event: AgentEvent };

export function useLiveAnswer(threadId: string | null, fallback: string, position?: LivePosition): LiveAnswer | null {
  const store = useContext(ThreadEventStoreContext);
  const index = position?.index, event = position?.event;
  return useMemo<LiveAnswer | null>(() => {
    if (!store || threadId == null) return null;
    const current = () => {
      // Entre la notification du store et le rendu suivant, une autre
      // réponse peut déjà avoir pris cette place. L'événement de la
      // liste publiée reste le même pendant les simples ajouts de texte.
      if (index != null && store.getCommitted(threadId)[index] !== event) return null;
      return store.liveText(threadId, "streaming", index);
    };
    // Au remplacement par le texte final, la dernière notification arrive
    // avant le démontage. Ne jamais revenir au premier fragment du fil.
    let last = current() ?? fallback;
    return {
      read: () => current() ?? last,
      subscribe(notify) {
        let seen = last;
        const changed = () => {
          const text = current();
          if (text == null || text === seen) return;
          seen = text;
          last = text;
          notify(text);
        };
        const stop = store.subscribeLive(threadId, changed);
        changed();
        return stop;
      },
    };
  }, [store, threadId, fallback, index, event]);
}

/** Texte courant d'une bulle vivante (streaming / pensée), abonné au canal
 * live du fil : chaque nouvelle valeur provoque un rendu. `index`
 * désigne la bulle quand le fil peut en porter plusieurs. Sans store, sans fil
 * ou sans cette bulle : `fallback`.
 *
 * `fallback` vient de la liste affichée, qui ne bouge pas pendant l'écriture :
 * c'est le texte du premier delta. Quand le texte définitif remplace la bulle,
 * elle se rend une dernière fois avant de partir ; elle garde alors le dernier
 * texte reçu. En retombant sur `fallback`, elle rendait sa frappe au premier
 * mot, et la réponse entière se retapait (mesuré au banc, 2026-12-23). */
export function useLiveTailText(
  threadId: string | null,
  kind: "streaming" | "thinking_live",
  fallback: string,
  index?: number,
  suspended = false,
): string {
  const store = useContext(ThreadEventStoreContext);
  const subscribe = useCallback(
    (notify: () => void) => (store && !suspended ? store.subscribeLive(threadId, notify) : noSubscription()),
    [store, threadId, suspended],
  );
  // dernier texte vivant reçu, et ce que la liste affichait à ce moment-là
  const last = useRef<{ threadId: string | null; fallback: string; text: string } | null>(null);
  const snapshot = useCallback(() => {
    const live = store?.liveText(threadId, kind, index) ?? null;
    if (live != null) {
      last.current = { threadId, fallback, text: live };
      return live;
    }
    const kept = last.current;
    return kept && kept.threadId === threadId && kept.fallback === fallback ? kept.text : fallback;
  }, [store, threadId, kind, fallback, index]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** États où le tour attend sans rien nommer : la note de l'agent en dit plus.
 * Un outil qui tourne, une question posée ou un tour fini gardent leur phrase. */
const WAITING_KINDS = new Set(["thinking", "processing", "writing"]);

/** Ce que dit la ligne vivante d'un tour : la note de l'agent s'il en a donné
 * une (« nouvel essai 2/10 dans 5 s »), sinon le libellé de l'état. Sans fil
 * (sous-agent, question rapide), le libellé seul. */
export function useLiveLabel(threadId: string | null | undefined, label: string, kind: string): string {
  const store = useContext(ThreadEventStoreContext);
  const id = threadId && WAITING_KINDS.has(kind) ? threadId : null;
  const subscribe = useCallback(
    (notify: () => void) => (store ? store.subscribeLive(id, notify) : noSubscription()),
    [store, id],
  );
  const snapshot = useCallback(() => store?.note(id) ?? null, [store, id]);
  return useSyncExternalStore(subscribe, snapshot, snapshot) ?? label;
}
