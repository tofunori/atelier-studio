// La recherche des PDF qui manquent. Zotero la fait ; le serveur la suit, donc
// elle continue surface fermée, et sa liste finale reste jusqu'à ce qu'on
// l'écarte.
import { useSyncExternalStore } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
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
  found: ReadonlySet<number>;
  /** Zotero n'a rien trouvé. */
  missed: ReadonlySet<number>;
};

/** La même, telle que l'envoie le serveur. */
export type PdfSearchMessage = Pick<PdfSearch, "place" | "state" | "current"> & Record<"ids" | "found" | "missed", number[]>;

let search: PdfSearch | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function receivePdfSearch(message: PdfSearchMessage | null) {
  search = message && { ...message, ids: new Set(message.ids), found: new Set(message.found), missed: new Set(message.missed) };
  for (const listener of listeners) listener();
}
window.addEventListener("zotero-pdfs", (event) => receivePdfSearch((event as CustomEvent<PdfSearchMessage | null>).detail));

export const usePdfSearch = () => useSyncExternalStore(subscribe, () => search);

/** Lance la recherche. Rend le code de l'erreur ; « extension » : Zotero ne
 *  l'a pas encore. `setup` : montrer le fichier à y poser ; la recherche part
 *  dès qu'elle est là. */
export async function findPdfs(items: readonly LibraryItem[], place: Place, setup?: boolean): Promise<string | null> {
  const ids = items.filter((item) => !item.pdf).map(({ id }) => id);
  const { error, file } = await ask({ type: "zoteroPdfs", ids, place, setup });
  if (file) await revealItemInDir(file).catch(() => {});
  return error ?? null;
}
/** Redemande où l'on en est. */
export const recallPdfs = () => void ask({ type: "zoteroPdfs" });
/** Arrête la recherche, ou l'attente de l'extension. */
export const stopPdfs = () => void ask({ type: "zoteroPdfs", stop: true });
export const forgetPdfs = () => void ask({ type: "zoteroPdfs", forget: true });

/** Où en sont ces références. Un PDF ajouté à la main compte comme trouvé. */
export function tally({ ids, found, missed }: PdfSearch, items: readonly LibraryItem[]) {
  const count = { total: 0, found: 0, missed: 0 };
  for (const { id, pdf } of items) {
    if (!ids.has(id)) continue;
    count.total++;
    if (pdf || found.has(id)) count.found++;
    else if (missed.has(id)) count.missed++;
  }
  return { ...count, done: count.found + count.missed };
}

/** Une référence par ligne, avec son DOI, pour la coller ailleurs. */
export const asText = (items: readonly LibraryItem[]) => items.map(({ authors, year, title, doi }) => (
  [authors.length > 2 ? `${authors[0]} et al.` : authors.join(", "), year && `(${year})`, plainText(title), doiUrl(doi)].filter(Boolean).join(" ")
)).join("\n");
