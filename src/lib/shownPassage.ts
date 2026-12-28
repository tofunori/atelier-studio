// Le passage que montre le lecteur de la Bibliothèque : sa carte, dans le chat,
// dit qu'il est ouvert.
import { useSyncExternalStore } from "react";

type Place = { key: string; page?: number | null; quote?: string };

let shown: Place | null = null;
const listeners = new Set<() => void>();

export function setShownPassage(place: Place | null): void {
  if (place === shown) return;
  shown = place;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useIsShown(place: Place | null): boolean {
  return useSyncExternalStore(subscribe, () => !!place && !!shown
    && shown.key === place.key && (shown.page ?? null) === (place.page ?? null) && (shown.quote ?? "") === (place.quote ?? ""));
}
