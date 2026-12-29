// Ce que le lecteur PDF demande d'un article Zotero : « Ouvrir » et « Citer »
// d'une référence, « Montrer dans Zotero » de celui qu'on lit. Un Word ouvre
// aussi le sien, à la phrase qu'il cite.
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AtelierZoteroItemMessage } from "../../../lib/ipc";
import { openZoteroPassage } from "../../chat/md";
import { showError } from "../../ui";
import { loadedLibrary } from "../store";
import { findTarget } from "../usePassages";
import { zoteroLink } from "../viewer";
import { citeInChat } from "./chat";
import { citeInto, targets } from "./documents";
import { refOf } from "./gallery";
import { strings } from "./strings";

/** Citer va au document ouvert ; sans document, au chat. */
export async function answerReference({ action, ref, annot, cited }: AtelierZoteroItemMessage, galleryUrl: string, ws: WebSocket | null): Promise<void> {
  if (action === "open") {
    // un passage annoté ne sait que la clé de son PDF
    const key = (annot && findTarget(await loadedLibrary(ws), { key: ref })?.key) || ref.split("/").pop()!;
    return openZoteroPassage({ kind: "zotero", key, pdfKey: "", pdfFile: "", page: null, quote: "", section: "", ...(annot && { annot }), ...(cited && { cited }) });
  }
  if (action === "reveal") {
    const { items, libraries } = await loadedLibrary(ws);
    const open = items.find((candidate) => candidate.pdf?.key === ref);
    return open ? openUrl(zoteroLink(open, libraries)).catch(() => {}) : void showError(strings().missing);
  }
  const [document] = targets(galleryUrl);
  if (document) return citeInto(document, [ref]);
  const item = (await loadedLibrary(ws)).items.find((candidate) => refOf(candidate) === ref);
  if (item) return citeInChat([item]);
  void showError(strings().missing);
}
