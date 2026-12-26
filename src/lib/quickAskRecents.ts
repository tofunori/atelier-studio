// Les vingt dernières questions rapides : la fenêtre repart à neuf à chaque
// ouverture, ce qu'elle a dit reste ici.
import type { QaMsg } from "./quickAskTurn";

export type QaRecent = { qaId: string; ts: number; msgs: QaMsg[]; partial?: boolean };
export type ArchiveResult = "ok" | "conflict" | "unavailable";

const KEY = "atelier-studio.qaRecents";
const KEPT = 20;

function valid(recent: unknown): recent is QaRecent {
  const value = recent as QaRecent | null;
  return typeof value?.qaId === "string" && Number.isFinite(value.ts) && Array.isArray(value.msgs) &&
    value.msgs.every((msg) => (msg?.role === "user" || msg?.role === "assistant") && typeof msg.text === "string");
}

export function loadRecents(): QaRecent[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter(valid) : [];
  } catch {
    return [];
  }
}

/** Garde une conversation qui a reçu une réponse, la plus récente en tête.
 *  La rouvrir sans la reprendre ne change ni sa date ni sa place. */
export function saveRecent(qaId: string, msgs: QaMsg[]): ArchiveResult {
  if (!msgs.some((msg) => msg.role === "assistant" && msg.text)) return "ok";
  try {
    // Une lecture tolérante suffit au menu. Pour écrire, ne jamais prendre
    // une erreur de lecture pour une liste vide et effacer les autres fils.
    const source = localStorage.getItem(KEY);
    const recents: unknown = JSON.parse(source ?? "[]");
    if (!Array.isArray(recents) || !recents.every(valid)) return "unavailable";
    const previous = recents.find((recent) => recent.qaId === qaId);
    const partial = msgs[msgs.length - 1]?.streaming === true;
    const saved = msgs.map(({ streaming, images: _images, ...msg }, i) => {
      // Seule la sélection est relue. Ne pas dupliquer tout le message
      // source dans le stockage partagé à chaque nouvelle citation.
      if (msg.context && msg.context.message != null && previous?.msgs[i]?.context?.message == null) {
        const { message: _source, ...context } = msg.context;
        msg.context = context;
      }
      return streaming ? { ...msg, stopped: true } : msg;
    });
    if (previous) {
      // Une autre fenêtre a pu terminer ce tour ou en ajouter d'autres.
      // Seule la dernière réponse encore en cours peut changer sur place.
      if (saved.length < previous.msgs.length) return "conflict";
      let changed = saved.length > previous.msgs.length;
      for (const [i, before] of previous.msgs.entries()) {
        const after = saved[i];
        if (JSON.stringify(before) === JSON.stringify(after)) continue;
        const completing = i === previous.msgs.length - 1 && previous.partial &&
          before.role === "assistant" && after.role === "assistant" &&
          (!partial || after.text.startsWith(before.text));
        if (!completing) return "conflict";
        changed = true;
      }
      if (!changed) return "ok";
    }
    const recent: QaRecent = { qaId, ts: Date.now(), msgs: saved, ...(partial && { partial }) };
    const others = recents.filter((other) => other.qaId !== qaId);
    const serialized = JSON.stringify([recent, ...others].slice(0, KEPT));
    if (localStorage.getItem(KEY) !== source) return "conflict";
    localStorage.setItem(KEY, serialized);
    return "ok";
  } catch {
    return "unavailable";
  }
}

export function recentTitle(recent: QaRecent): string {
  return recent.msgs.find((msg) => msg.role === "user")?.text.trim() ?? "";
}
