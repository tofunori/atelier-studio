// Ajouter des PDF à Zotero : les choisir, les envoyer, dire ce qu'il en est.
import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { strings } from "./biblioModel";
import { refreshLibrary } from "./store";
import type { ZoteroAddResult } from "./types";

export function summarizeZoteroAddResults(results: readonly ZoteroAddResult[]): string | null {
  const s = strings();
  const count = (error: string) => results.filter((result) => result.error === error).length;
  const ok = results.filter((result) => result.ok).length;
  const duplicate = results.find((result) => result.error === "duplicate");
  const duplicates = count("duplicate");
  const failed = results.length - ok - duplicates - count("zotero-off") - count("zotero-timeout");
  return [
    ok > 0 && s.added(ok),
    duplicate && (duplicates === 1 ? s.duplicate((duplicate.match ?? duplicate.name).slice(0, 60)) : s.duplicates(duplicates)),
    count("zotero-off") > 0 && s.zoteroOff,
    count("zotero-timeout") > 0 && s.zoteroTimeout,
    failed > 0 && s.addFailed(failed),
  ].filter(Boolean).join(" · ") || null;
}

export function useAddPdfs(ws: WebSocket | null) {
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const timers = useRef<number[]>([]);
  useEffect(() => {
    const later = (ms: number, run: () => void) => timers.current.push(window.setTimeout(run, ms));
    const onResult = (event: Event) => {
      const results: ZoteroAddResult[] = (event as CustomEvent).detail?.results ?? [];
      setAdding(false);
      setNote(summarizeZoteroAddResults(results));
      later(8000, () => setNote(null));
      // Zotero met quelques secondes à reconnaître un article.
      if (results.some((result) => result.ok)) for (const ms of [2000, 8000]) later(ms, refreshLibrary);
    };
    window.addEventListener("zotero-add-result", onResult);
    return () => {
      window.removeEventListener("zotero-add-result", onResult);
      timers.current.forEach(window.clearTimeout);
    };
  }, []);
  async function add() {
    const picked = await open({ multiple: true, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (!picked?.length || ws?.readyState !== WebSocket.OPEN) return;
    setAdding(true);
    setNote(null);
    ws.send(JSON.stringify({ type: "zoteroAddPdf", paths: picked }));
  }
  return { adding, note, add };
}
