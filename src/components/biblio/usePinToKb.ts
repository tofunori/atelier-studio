// Ajouter le PDF d'une référence à la base de connaissances. `origin` garde la
// clé de la référence, que les liens de citation emploient.
import { useCallback, useEffect, useRef } from "react";
import { showError, showSuccess } from "../ui/toast";
import { strings } from "./biblioModel";
import { plainText } from "./Inline";
import type { LibraryItem } from "./types";

export function usePinToKb(ws: WebSocket | null) {
  const waiting = useRef(false);
  useEffect(() => {
    const onAdded = (event: Event) => {
      const answer = (event as CustomEvent<{ ok?: boolean } | undefined>).detail;
      if (!answer || !waiting.current) return;
      waiting.current = false;
      void (answer.ok ? showSuccess(strings().pinned) : showError(strings().pinFailed));
    };
    window.addEventListener("kb-source-added", onAdded);
    return () => window.removeEventListener("kb-source-added", onAdded);
  }, []);
  return useCallback(({ key, title, pdf }: LibraryItem) => {
    if (!pdf || ws?.readyState !== WebSocket.OPEN) return;
    waiting.current = true;
    const origin = `zotero://${pdf.key}/${encodeURIComponent(pdf.file)}#${key}`;
    ws.send(JSON.stringify({ type: "kbAdd", kind: "zotero", origin, title: plainText(title) }));
  }, [ws]);
}
