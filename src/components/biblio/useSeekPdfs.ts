// Lancer la recherche des PDF depuis la surface : demander, dire ce qui
// l'empêche, faire poser l'extension la première fois, montrer la liste.
import { useEffect, useState } from "react";
import { showError } from "../ui/toast";
import { strings } from "./biblioModel";
import { findPdfs, recallPdfs, stopPdfs, usePdfSearch } from "./pdfSearch";
import type { Place } from "./places";
import type { LibraryItem } from "./types";

/** Ce qu'on cherchera une fois l'extension posée. `waiting` : on la guette. */
type Setup = { items: readonly LibraryItem[]; place: Place; waiting?: boolean };

/** `onStart` : la recherche des références de ce lieu est partie. */
export function useSeekPdfs(ws: WebSocket | null, offline: boolean, onStart: (place: Place) => void) {
  const seeking = usePdfSearch()?.state === "running";
  const [setup, setSetup] = useState<Setup | null>(null);
  useEffect(() => { if (!offline) recallPdfs(); }, [ws, offline]);

  async function seek(items: readonly LibraryItem[], place: Place, installing = false) {
    const error = await findPdfs(items, place, installing);
    if (error === "extension") return setSetup({ items, place });
    if (error) return showError(error === "zotero-off" ? strings().openZotero : strings().findFailed);
    if (installing) setSetup({ items, place, waiting: true });
    else onStart(place);
  }
  // L'extension vient d'arriver : la recherche est partie d'elle-même.
  useEffect(() => {
    if (!setup?.waiting || !seeking) return;
    setSetup(null);
    onStart(setup.place);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- une seule fois, quand elle part
  }, [setup, seeking]);

  return {
    /** Absent : une recherche court déjà. */
    seek: seeking ? undefined : seek,
    setup: setup && {
      count: setup.items.filter((one) => !one.pdf).length,
      waiting: !!setup.waiting,
      onShow: () => void seek(setup.items, setup.place, true),
      onClose() {
        if (setup.waiting) stopPdfs();
        setSetup(null);
      },
    },
  };
}
