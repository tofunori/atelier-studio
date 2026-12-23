// Clic sur une notification du système : montrer ce dont elle parlait.
//
// notify.ts joint une cible à chaque envoi ; la coquille la garde telle quelle
// (src-tauri/src/notifications.rs) et, au clic, ramène Atelier devant puis émet
// `notification:click`. La cible se prend ensuite par commande, ce qui couvre
// aussi le clic qui a relancé Atelier, arrivé avant que l'interface écoute.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { reopenArticleImport } from "./articleImports";
import type { NotificationTarget } from "./notify";

/** Suit les clics jusqu'à l'appel de la fonction rendue. */
export function followNotificationClicks(openThread: (threadId: string) => void): () => void {
  let stopped = false;
  let stop = () => {};
  const warn = (error: unknown) => console.warn("[notifications] clic non suivi", error);

  const takeClick = async () => {
    const target = await invoke<NotificationTarget | null>("notification_take_click");
    if (!target || stopped) return;
    const id = target.slice(target.indexOf(":") + 1);
    if (target.startsWith("thread:")) openThread(id);
    else if (target.startsWith("article:")) reopenArticleImport(id);
  };
  const follow = async () => {
    if (!isTauri()) return;
    const unlisten = await listen("notification:click", () => { takeClick().catch(warn); });
    if (stopped) { unlisten(); return; }
    stop = unlisten;
    await takeClick();
  };
  follow().catch(warn);
  return () => { stopped = true; stop(); };
}
