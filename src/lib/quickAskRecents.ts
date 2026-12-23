// Les vingt dernières questions rapides : la fenêtre repart à neuf à chaque
// ouverture, ce qu'elle a dit reste ici.
import type { QaMsg } from "./quickAskTurn";

export type QaRecent = { qaId: string; ts: number; msgs: QaMsg[] };

const KEY = "atelier-studio.qaRecents";
const KEPT = 20;

export function loadRecents(): QaRecent[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((recent) => Array.isArray(recent?.msgs)) : [];
  } catch {
    return [];
  }
}

/** Garde une conversation qui a reçu une réponse, la plus récente en tête.
 *  La rouvrir sans la reprendre ne change ni sa date ni sa place. */
export function saveRecent(qaId: string, msgs: QaMsg[]) {
  if (!msgs.some((msg) => msg.role === "assistant" && msg.text)) return;
  const recents = loadRecents();
  if (recents.find((recent) => recent.qaId === qaId)?.msgs.length === msgs.length) return;
  const recent: QaRecent = {
    qaId,
    ts: Date.now(),
    // une réponse coupée par la fermeture n'arrivera plus
    msgs: msgs.map(({ streaming, images: _images, ...msg }) => (streaming ? { ...msg, stopped: true } : msg)),
  };
  const others = recents.filter((other) => other.qaId !== qaId);
  localStorage.setItem(KEY, JSON.stringify([recent, ...others].slice(0, KEPT)));
}

export function recentTitle(recent: QaRecent): string {
  return recent.msgs.find((msg) => msg.role === "user")?.text.trim() ?? "";
}
