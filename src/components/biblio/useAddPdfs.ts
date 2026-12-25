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
    const onResult = (event: Event) => {
      const results: ZoteroAddResult[] = (event as CustomEvent).detail?.results ?? [];
      setAdding(false);
      setNote(summarizeZoteroAddResults(results));
      // Zotero met quelques secondes à reconnaître un article.
      if (results.some((result) => result.ok)) for (const ms of [2000, 8000]) timers.current.push(window.setTimeout(refreshLibrary, ms));
    };
    window.addEventListener("zotero-add-result", onResult);
    return () => {
      window.removeEventListener("zotero-add-result", onResult);
      timers.current.forEach(window.clearTimeout);
    };
  }, []);
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), 8000);
    return () => window.clearTimeout(timer);
  }, [note]);
  // La réponse vient par la connexion de la demande : coupée avant, rien ne dit
  // si Zotero a pris les PDF.
  useEffect(() => {
    if (!adding || !ws) return;
    const cut = () => { setAdding(false); setNote(strings().zoteroTimeout); };
    ws.addEventListener("close", cut);
    return () => ws.removeEventListener("close", cut);
  }, [adding, ws]);
  async function add() {
    const picked = await open({ multiple: true, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (!picked?.length || ws?.readyState !== WebSocket.OPEN) return;
    setAdding(true);
    setNote(null);
    ws.send(JSON.stringify({ type: "zoteroAddPdf", paths: picked }));
  }
  return { adding, note, add };
}
