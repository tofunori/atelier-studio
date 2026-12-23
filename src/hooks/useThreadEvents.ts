import { createContext, useCallback, useContext, useRef, useSyncExternalStore } from "react";
import type { ThreadEventStore } from "../lib/threadEventStore";

/** La timeline lit l'instantané COMMITTED : un delta de streaming qui ne fait
 * que faire grandir la dernière bulle ne la re-rend pas (voir threadEventStore). */
export function useThreadEvents(store: ThreadEventStore, threadId: string | null) {
  const subscribe = useCallback((notify: () => void) => store.subscribe(threadId, notify), [store, threadId]);
  const snapshot = useCallback(() => store.getCommitted(threadId), [store, threadId]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
const noSubscription = () => () => {};
/** The home feed reads all conversations only while it is actually displayed. */
export function useHomeThreadEvents(store: ThreadEventStore, visible: boolean) {
  const snapshot = visible ? store.getCommittedSnapshot : store.getEmptySnapshot;
  return useSyncExternalStore(visible ? store.subscribeAll : noSubscription, snapshot, snapshot);
}

/** Store du fil affiché, posé par ThreadChat. Absent (tests, aperçus) : les
 * bulles vivantes retombent sur le texte de leur événement. */
export const ThreadEventStoreContext = createContext<ThreadEventStore | null>(null);

/** Texte courant d'une bulle vivante (streaming / pensée), abonné au canal
 * live du fil : c'est la SEULE chose qui se re-rend à chaque delta. `index`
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
): string {
  const store = useContext(ThreadEventStoreContext);
  const subscribe = useCallback(
    (notify: () => void) => (store ? store.subscribeLive(threadId, notify) : noSubscription()),
    [store, threadId],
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
