// Signaux de la colonne calculés par le chunk de RailSignalsSource (hors de
// l'entrée) et lus par App : un petit store plutôt qu'un rappel vers le
// parent, pour qu'App ne se redessine que quand ce que montre la colonne change.
import type { AttentionMap, RailSignalSummary } from "./railSignals";

export type RailView = { signals: RailSignalSummary; attention: AttentionMap };

let current: RailView | null = null;
const listeners = new Set<() => void>();

export const railViewStore = {
  get: (): RailView | null => current,
  set(view: RailView) {
    current = view;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
