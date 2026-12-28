// Titre d'un chat dans la colonne et dans ses menus.
import { t } from "../../lib/i18n";
import type { Thread } from "../../lib/ws";

// Les fils forkés avant le marqueur de branche portent « ⑂ » (parfois répété)
// dans leur titre. On le retire à l'affichage ; rien n'est réécrit sur disque.
const FORK_TITLE_PREFIX = /^(?:\u2442\s*)+/;

export function rawThreadTitle(thread: Thread): string {
  const raw = (thread as { title?: unknown }).title;
  const clean = typeof raw === "string" ? raw.replace(FORK_TITLE_PREFIX, "").trim() : "";
  return clean || t("tabs.untitled");
}

/** Un titre qui commence par un chemin absolu se lit par son nom de fichier. */
export function threadTitle(thread: Thread): string {
  const title = rawThreadTitle(thread);
  const path = /^(\/[\w~. -]+(?:\/[\w~. -]+)+)([\s\S]*)$/.exec(title);
  if (!path) return title;
  const base = path[1].split("/").filter(Boolean).pop() ?? path[1];
  const rest = path[2].trim();
  return rest ? `${base} · ${rest.slice(0, 40)}` : base;
}
