// La recherche des PDF qui manquent. Zotero la fait ; le serveur la suit, donc
// elle continue surface fermée, et sa liste finale reste jusqu'à ce qu'on
// l'écarte.
import { useSyncExternalStore } from "react";
import { doiUrl } from "../../lib/liveContext";
import { plainText } from "./Inline";
import type { Place } from "./places";
import { ask } from "./store";
import type { LibraryItem } from "./types";

export type PdfSearch = {
  /** Les références cherchées, et le lieu d'où elles viennent. */
  ids: ReadonlySet<number>;
  place: Place;
  state: "running" | "done" | "stopped";
  /** Celle que Zotero cherche en ce moment. */
  current?: number;
  found: number;
  /** Sans extension : le geste se fait dans Zotero, Atelier compte ce qui arrive. */
  hand?: boolean;
  /** Zotero n'a rien trouvé. */
  missed: ReadonlySet<number>;
};

/** La même, telle que l'envoie le serveur. */
export type PdfSearchMessage = Omit<PdfSearch, "ids" | "missed"> & { ids: number[]; missed: number[] };

let search: PdfSearch | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function receivePdfSearch(message: PdfSearchMessage | null) {
  search = message && { ...message, ids: new Set(message.ids), missed: new Set(message.missed) };
  for (const listener of listeners) listener();
}
window.addEventListener("zotero-pdfs", (event) => receivePdfSearch((event as CustomEvent<PdfSearchMessage | null>).detail));

export const usePdfSearch = () => useSyncExternalStore(subscribe, () => search);

/** `setup` : montrer l'extension à installer, puis chercher dès qu'elle est là.
 *  `hand` : choisir les références dans Zotero, où l'on fait le geste. */
export type How = "setup" | "hand";

/** Lance la recherche. Rend le code de l'erreur ; « extension » : Zotero ne
 *  l'a pas encore. */
export async function findPdfs(items: readonly LibraryItem[], place: Place, how?: How): Promise<string | null> {
  const ids = items.filter((item) => !item.pdf).map(({ id }) => id);
  const reply = await ask({ type: "zoteroPdfs", ids, place, how });
  return reply.error ?? null;
}
export const stopPdfs = () => void ask({ type: "zoteroPdfs", stop: true });
export const forgetPdfs = () => void ask({ type: "zoteroPdfs", forget: true });

export const doneOf = ({ found, missed }: PdfSearch) => found + missed.size;

/** Une référence par ligne, avec son DOI, pour la coller ailleurs. */
export const asText = (items: readonly LibraryItem[]) => items.map(({ authors, year, title, doi }) => (
  [authors.length > 2 ? `${authors[0]} et al.` : authors.join(", "), year && `(${year})`, plainText(title), doiUrl(doi)].filter(Boolean).join(" ")
)).join("\n");
