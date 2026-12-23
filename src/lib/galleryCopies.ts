// Images d'un chat déjà copiées dans son projet. L'aperçu, sa barre au survol
// et la visionneuse lisent la même mémoire : l'une l'enregistre, les autres le
// savent, et la même image n'est jamais copiée deux fois.
import { useSyncExternalStore } from "react";
import { figureCell, kernelCommand } from "./kernel";
import { saveLocalImageToGallery } from "./localImage";

const copies = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
const listeners = new Set<() => void>();
const keyOf = (threadId: string, path: string) => `${threadId}\n${path}`;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Chemin de la copie dans le projet, `null` tant qu'elle n'y est pas. */
export function useGalleryCopy(threadId: string, path: string): string | null {
  return useSyncExternalStore(subscribe, () => copies.get(keyOf(threadId, path)) ?? null);
}

/** Copie l'image dans le projet du chat (une seule fois) et rend son chemin.
 *  Une figure captée par le noyau garde sa recette : la copie entre dans les
 *  fichiers écrits de sa cellule. */
export function copyToGallery(threadId: string, path: string, cell?: number | null): Promise<string> {
  const key = keyOf(threadId, path);
  const known = copies.get(key);
  if (known) return Promise.resolve(known);
  const running = pending.get(key);
  if (running) return running;
  const copy = saveLocalImageToGallery(path, threadId).then((rel) => {
    copies.set(key, rel);
    for (const listener of listeners) listener();
    const id = cell ?? figureCell(path);
    if (id != null) void kernelCommand(threadId, "link", { cell: id, path: rel }).catch(() => {});
    return rel;
  }).finally(() => { pending.delete(key); });
  pending.set(key, copy);
  return copy;
}
