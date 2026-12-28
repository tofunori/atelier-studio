// Classer un article : les rangées du menu, avec ou sans recherche, et les
// dernières collections choisies.
import { byName, foldText } from "./filter";
import type { Folder, Place } from "./places";

const RECENT_KEY = "atelier-studio.biblio.filed";
const RECENTS = 8;

export type FilingRow = {
  key: string;
  folder: Folder;
  depth: number;
  /** Hors de l'arbre : la collection qui la contient. */
  where?: string;
  /** Hors de l'arbre, donc sans chevron. */
  flat?: boolean;
};

export const whereOf = ({ parent }: Folder) => parent?.name;

/** Les collections, dépliées ou non, dans l'ordre de la colonne. */
export function treeRows(folders: readonly Folder[], open: ReadonlySet<string>, depth = 0): FilingRow[] {
  return folders.flatMap((folder) => [
    { key: folder.place, folder, depth },
    ...(open.has(folder.place) ? treeRows(folder.children, open, depth + 1) : []),
  ]);
}

const all = (folders: readonly Folder[]): Folder[] => folders.flatMap((folder) => [folder, ...all(folder.children)]);

/** Celles dont le nom commence par ce qu'on écrit d'abord, puis les autres. */
export function searchRows(folders: readonly Folder[], search: string): FilingRow[] {
  const wanted = foldText(search.trim());
  const rank = ({ name }: Folder) => (foldText(name).startsWith(wanted) ? 0 : 1);
  return all(folders)
    .filter(({ name }) => foldText(name).includes(wanted))
    .sort((a, b) => rank(a) - rank(b) || byName(a.name, b.name))
    .map((folder) => ({ key: folder.place, folder, depth: 0, flat: true, where: whereOf(folder) }));
}

export function recentPlaces(): Place[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(kept) ? kept : [];
  } catch {
    return [];
  }
}

export function rememberPlace(place: Place) {
  localStorage.setItem(RECENT_KEY, JSON.stringify([place, ...recentPlaces().filter((one) => one !== place)].slice(0, RECENTS)));
}
