import { invoke } from "@tauri-apps/api/core";
import type { AtelierInboundMessage } from "./ipc";

/** Le panneau Word parle-t-il, le clavier chez lui ? Aucune autre page ne se
 *  fait remettre le presse-papiers ni n'écrit dans le dictionnaire. */
function hasKeys(source: MessageEventSource | null): boolean {
  const at = document.activeElement;
  return at instanceof HTMLIFrameElement && at.contentWindow === source
    && /\/\.fig_thumbs\/docx_studio\.html\?/.test(at.src);
}

/** Ce qu'une page ne peut pas faire et que le menu du panneau Word demande au
 *  système : coller, corriger un mot, l'ajouter au dictionnaire. */
export function answerWord(e: MessageEvent<AtelierInboundMessage>, failed: (error: unknown) => void): void {
  const data = e.data;
  if (data.type === "atelier-paste" && hasKeys(e.source)) void invoke("clipboard_paste").catch(failed);
  if (data.type === "atelier-spelling") {
    const from = e.source as Window;
    const done = (found: unknown) => from.postMessage({ type: "atelier-spelling-done", id: data.id, found }, e.origin);
    // Sans réponse du système, le menu s'ouvre sans correction.
    void invoke("spelling_check", { text: data.text, start: data.start, end: data.end }).then(done, () => done(null));
  }
  if (data.type === "atelier-spelling-learn" && hasKeys(e.source)) void invoke("spelling_learn", { word: data.word }).catch(failed);
}
