// Un article demandé d'ailleurs : une citation du chat, la palette. Il peut
// l'être avant que la surface existe, ou avant que la liste arrive.
import { useEffect, useRef, useState } from "react";
import { clearPendingPassageOpen, consumePendingPassageOpen } from "../../lib/pendingPassageOpen";
import { showError } from "../ui/toast";
import { strings } from "./biblioModel";
import type { LibraryState } from "./store";
import type { LibraryItem, PassageTarget } from "./types";

/** Un article ajouté à l'instant manque à la liste qu'on a déjà : le temps
 *  que la suivante arrive. */
const PATIENCE = 3000;

/** Par la clé de son PDF, puis par la sienne : ma bibliothèque avant les groupes. */
export function findTarget({ items, libraries }: Pick<LibraryState, "items" | "libraries">, { key, pdfKey }: PassageTarget): LibraryItem | undefined {
  const mine = libraries.find(({ kind }) => kind === "user")?.id;
  return items.find(({ pdf }) => pdf && (pdf.key === pdfKey || pdf.key === key))
    ?? items.find((item) => item.key === key && item.library === mine)
    ?? items.find((item) => item.key === key);
}

const usable = (target: unknown): target is PassageTarget => typeof (target as PassageTarget | null)?.key === "string";

export function usePassages(library: LibraryState, onFound: (item: LibraryItem, target?: PassageTarget) => void) {
  const [wanted, setWanted] = useState<{ target: PassageTarget; passage: boolean } | null>(null);
  const found = useRef(onFound);
  useEffect(() => { found.current = onFound; });

  useEffect(() => {
    const pending = consumePendingPassageOpen();
    if (pending?.kind === "zotero" && usable(pending.detail)) setWanted({ target: pending.detail, passage: true });
    const onSelect = (event: Event) => {
      const target = (event as CustomEvent).detail;
      if (usable(target)) setWanted({ target: { key: target.key }, passage: false });
    };
    const onPassage = (event: Event) => {
      // Reçu ici : il ne se rejouera pas à la prochaine ouverture.
      clearPendingPassageOpen();
      const target = (event as CustomEvent).detail;
      if (usable(target)) setWanted({ target: { ...target }, passage: true });
    };
    window.addEventListener("biblio-select", onSelect);
    window.addEventListener("chat-open-zotero-passage", onPassage);
    return () => {
      window.removeEventListener("biblio-select", onSelect);
      window.removeEventListener("chat-open-zotero-passage", onPassage);
    };
  }, []);

  useEffect(() => {
    if (!wanted || library.revision === null) return;
    const item = findTarget(library, wanted.target);
    if (item) {
      setWanted(null);
      return found.current(item, wanted.passage ? wanted.target : undefined);
    }
    const timer = window.setTimeout(() => {
      setWanted(null);
      void showError(strings().notFound);
    }, PATIENCE);
    return () => window.clearTimeout(timer);
  }, [wanted, library]);
}
