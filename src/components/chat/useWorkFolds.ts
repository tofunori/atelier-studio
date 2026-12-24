// Plis « A travaillé 2 min » : ceux qu'on a dépliés, et ceux qui attendent.
//
// À la fin d'un tour, son pli se ferme toujours (Thierry, 2026-09-10) : seule
// la réponse reste visible. Jamais sous les yeux, en revanche : si la personne
// a remonté le fil et que ce travail est à l'écran, il reste tel quel (`hold`)
// jusqu'à son retour à la fin du fil (`letGo`).
import { useCallback } from "react";
import { useThreadState } from "../../hooks/useThreadState";

const NONE: ReadonlySet<string> = new Set();

export function useWorkFolds(threadId: string | null) {
  const [open, setOpen] = useThreadState(threadId, NONE);
  const [held, setHeld] = useThreadState(threadId, NONE);
  const toggle = useCallback((key: string) => setOpen((keys) => {
    const next = new Set(keys);
    if (!next.delete(key)) next.add(key);
    return next;
  }), [setOpen]);
  const hold = useCallback((key: string) => setHeld((keys) => new Set(keys).add(key)), [setHeld]);
  const letGo = useCallback(() => setHeld((keys) => (keys.size ? NONE : keys)), [setHeld]);
  return { open, held, toggle, hold, letGo };
}
