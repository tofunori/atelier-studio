// Annotations posées dans chaque conversation, gardées dans localStorage.
// Hors de React et rangées par fil : le Chat sert toutes les conversations, et
// une copie locale mélangeait les listes de deux fils au passage de l'un à
// l'autre (celle du second était écrasée par celle du premier).
import { migrateMarks, type Mark } from "./annotations";

const PREFIX = "atelier-studio.marks.";
const NONE: Mark[] = [];
const known = new Map<string, { raw: string | null; marks: Mark[] }>();
const listeners = new Set<() => void>();

function stored(threadId: string): string | null {
  try { return localStorage.getItem(PREFIX + threadId); } catch { return null; }
}

/** La même liste tant que rien n'a changé (instantané de useSyncExternalStore). */
export function threadMarks(threadId: string | null): Mark[] {
  if (!threadId) return NONE;
  const raw = stored(threadId);
  const seen = known.get(threadId);
  if (seen && seen.raw === raw) return seen.marks;
  let marks = NONE;
  try { marks = migrateMarks(JSON.parse(raw ?? "[]")); } catch { /* illisible : aucune annotation */ }
  known.set(threadId, { raw, marks });
  return marks;
}

/** Part toujours de la liste du moment : un éditeur ouvert depuis longtemps ne
 *  ramène pas une annotation partie entre-temps. */
export function changeThreadMarks(threadId: string | null, change: (marks: Mark[]) => Mark[]): void {
  if (!threadId) return;
  const before = threadMarks(threadId);
  const marks = change(before);
  if (marks === before) return;
  try {
    localStorage.setItem(PREFIX + threadId, JSON.stringify(marks));
  } catch { /* stockage plein : gardée jusqu'à la fermeture d'Atelier */ }
  known.set(threadId, { raw: stored(threadId), marks });
  for (const listener of listeners) listener();
}

export function subscribeThreadMarks(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
