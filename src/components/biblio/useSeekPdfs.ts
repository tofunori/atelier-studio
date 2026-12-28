// Lancer la recherche des PDF depuis la surface : demander, dire ce qui
// l'empêche, faire poser l'extension la première fois, montrer la liste.
import { useEffect, useState } from "react";
import { showError } from "../ui/toast";
import { strings } from "./biblioModel";
import { findPdfs, recallPdfs, stopPdfs, usePdfSearch } from "./pdfSearch";
import { itemsOf, type Folder, type Place } from "./places";
import type { LibraryState } from "./store";
import type { LibraryItem } from "./types";
import type { BiblioView } from "./useView";

/** Ce qu'on cherchera une fois l'extension posée. `waiting` : on la guette. */
type Setup = { items: readonly LibraryItem[]; place: Place; waiting?: boolean };

/** `onStart` : la recherche des références de ce lieu est partie. */
export function useSeekPdfs(ws: WebSocket | null, library: LibraryState, view: BiblioView, onStart: (place: Place) => void) {
  const offline = library.error === "offline";
  const seeking = usePdfSearch()?.state === "running";
  const [setup, setSetup] = useState<Setup | null>(null);
  useEffect(() => { if (!offline) recallPdfs(); }, [ws, offline]);

  async function seek(items: readonly LibraryItem[], place: Place = view.place, installing = false) {
    const error = await findPdfs(items, place, installing);
    if (error === "extension") return setSetup({ items, place });
    if (error) return showError(error === "zotero-off" ? strings().openZotero : strings().findFailed);
    if (installing) setSetup({ items, place, waiting: true });
    else onStart(place);
  }
  // L'extension est là, et la recherche partie d'elle-même. Elle peut partir
  // avant la réponse à « Montrer le fichier » : on lit l'état, on ne guette pas.
  useEffect(() => {
    if (!setup?.waiting || !seeking) return;
    setSetup(null);
    onStart(setup.place);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- une seule fois, quand elle part
  }, [setup, seeking]);

  /** Absents quand une recherche court déjà. */
  const gestures = seeking ? {} : {
    seek: (items: readonly LibraryItem[]) => void seek(items),
    seekIn: ({ place }: Folder) => void seek(itemsOf(view.places, place, library.items), place),
  };
  return {
    ...gestures,
    setup: setup && {
      why: strings().setupWhy(setup.items.filter((one) => !one.pdf).length),
      waiting: !!setup.waiting,
      onShow: () => void seek(setup.items, setup.place, true),
      onClose() {
        if (setup.waiting) stopPdfs();
        setSetup(null);
      },
    },
  };
}
