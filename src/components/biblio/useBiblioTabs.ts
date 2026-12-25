// Les articles ouverts, chacun dans son onglet. Chercher ou filtrer la liste
// n'en ferme aucun.
import { useReducer } from "react";
import type { LibraryItem, PassageTarget } from "./types";

/** `item` : la référence telle qu'à l'ouverture. `target` : où aller dans son PDF. */
export type BiblioTab = { key: string; item: LibraryItem; target: PassageTarget | null };

/** `active` nul : la liste. */
type BiblioTabsState = { tabs: readonly BiblioTab[]; active: string | null };

export type BiblioTabsAction =
  | { type: "open"; item: LibraryItem; target?: PassageTarget | null }
  | { type: "activate"; key: string | null }
  | { type: "close"; key: string };

export const NO_TABS: BiblioTabsState = { tabs: [], active: null };

/** Un groupe peut porter la même clé que ma bibliothèque : l'onglet suit l'identifiant. */
const tabKey = (item: LibraryItem) => String(item.id);

export function reduceTabs(state: BiblioTabsState, action: BiblioTabsAction): BiblioTabsState {
  const { tabs, active } = state;
  if (action.type === "open") {
    const { item } = action;
    const key = tabKey(item);
    const before = tabs.find((tab) => tab.key === key);
    // Rouvrir sans passage laisse le lecteur là où il est.
    const wanted = action.target === undefined ? before?.target ?? null : action.target;
    const tab = { key, item, target: wanted && { ...wanted, key: item.key } };
    return { tabs: before ? tabs.map((one) => (one === before ? tab : one)) : [...tabs, tab], active: key };
  }
  const { key } = action;
  if (action.type === "activate") {
    return key === active || (key && !tabs.some((tab) => tab.key === key)) ? state : { tabs, active: key };
  }
  const index = tabs.findIndex((tab) => tab.key === key);
  if (index < 0) return state;
  const left = tabs.filter((tab) => tab.key !== key);
  // Le voisin de droite prend la suite, sinon celui de gauche, sinon la liste.
  return { tabs: left, active: active === key ? (left[index] ?? left[index - 1])?.key ?? null : active };
}

export const useBiblioTabs = () => useReducer(reduceTabs, NO_TABS);
