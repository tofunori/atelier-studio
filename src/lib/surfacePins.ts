// Surfaces gardées en icônes à côté de la Galerie, dans la barre du haut
// (demande de Thierry, 2026-12-25). Les mêmes dans tous les projets, dans
// l'ordre où on les a épinglées. La barre, son menu ⌄ et le menu du clic droit
// lisent la même liste : hors de React, sans fil à tirer depuis App.
import { useSyncExternalStore } from "react";

const KEY = "atelier-studio.surface-pins:v1";
const NONE: readonly string[] = [];
let known: { raw: string | null; ids: readonly string[] } = { raw: null, ids: NONE };
const listeners = new Set<() => void>();

/** La même liste tant que rien n'a changé (instantané de useSyncExternalStore). */
function read(): readonly string[] {
  let raw: string | null;
  // stockage refusé : les épingles tiennent jusqu'à la fermeture d'Atelier
  try { raw = localStorage.getItem(KEY); } catch { return known.ids; }
  if (raw === known.raw) return known.ids;
  let ids = NONE;
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    if (Array.isArray(value)) ids = [...new Set(value.filter((id): id is string => typeof id === "string"))];
  } catch { /* illisible : aucune épingle */ }
  known = { raw, ids };
  return ids;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function toggleSurfacePin(id: string): void {
  const before = read();
  const ids = before.includes(id) ? before.filter((pin) => pin !== id) : [...before, id];
  const raw = JSON.stringify(ids);
  try {
    localStorage.setItem(KEY, raw);
    known = { raw, ids };
  } catch { known = { raw: known.raw, ids }; }
  for (const listener of listeners) listener();
}

export const useSurfacePins = () => useSyncExternalStore(subscribe, read, () => NONE);
