// « Ouvrir » et « Citer » de la fiche d'une référence, dans le lecteur PDF.
import type { AtelierZoteroItemMessage } from "../../../lib/ipc";
import { openZoteroPassage } from "../../chat/md";
import { showError } from "../../ui";
import { loadedLibrary } from "../store";
import { citeInChat } from "./chat";
import { citeInto, targets } from "./documents";
import { refOf } from "./gallery";
import { strings } from "./strings";

/** Citer va au document ouvert ; sans document, au chat. */
export async function answerReference({ action, ref }: AtelierZoteroItemMessage, galleryUrl: string, ws: WebSocket | null): Promise<void> {
  if (action === "open") {
    return openZoteroPassage({ kind: "zotero", key: ref.split("/").pop()!, pdfKey: "", pdfFile: "", page: null, quote: "", section: "" });
  }
  const [document] = targets(galleryUrl);
  if (document) return citeInto(document, [ref]);
  const item = (await loadedLibrary(ws)).items.find((candidate) => refOf(candidate) === ref);
  if (item) return citeInChat([item]);
  void showError(strings().missing);
}
