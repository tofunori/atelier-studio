// États de la conversation affichée. Le Chat est UNE instance pour toutes les
// conversations : un `useState` ordinaire y suit la personne dans la suivante,
// où le message modifié, la note ou l'objectif s'appliqueraient au mauvais fil.
import { useCallback, useState, type Dispatch, type SetStateAction } from "react";

/** Chaque conversation garde le sien et le retrouve au retour. */
export function useThreadState<T>(threadId: string | null, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const scope = threadId ?? "";
  const [first] = useState(() => initial);
  const [kept, setKept] = useState<ReadonlyMap<string, T>>(() => new Map());
  const set = useCallback((next: SetStateAction<T>) => setKept((all) => {
    const before = all.has(scope) ? all.get(scope)! : first;
    const after = typeof next === "function" ? (next as (value: T) => T)(before) : next;
    return Object.is(before, after) ? all : new Map(all).set(scope, after);
  }), [scope, first]);
  return [kept.has(scope) ? kept.get(scope)! : first, set];
}

/** Pour ce qui est posé à un endroit de l'écran (barre de sélection, bulle de
 *  note) : se ferme quand on change de conversation, et ne revient pas. */
export function useThreadOverlay<T>(threadId: string | null): [T | null, (next: T | null) => void] {
  const [shown, setShown] = useState<{ threadId: string | null; value: T | null }>({ threadId, value: null });
  if (shown.threadId !== threadId) setShown({ threadId, value: null });
  const set = useCallback((next: T | null) => setShown((current) => (
    current.threadId === threadId ? { threadId, value: next } : current)), [threadId]);
  return [shown.threadId === threadId ? shown.value : null, set];
}
