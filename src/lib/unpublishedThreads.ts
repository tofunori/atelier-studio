// Conversations créées pendant une coupure du serveur local (2026-12-22). Tant
// qu'il ne les connaît pas, elles ne vivent que dans la fenêtre : sans cette
// copie, fermer l'app avant le retour de la connexion perdait la conversation
// et laissait orphelin le message qui attendait dans « À suivre ».
import type { Thread } from "./ws";

const STORAGE_KEY = "atelier-studio.unpublished-threads:v1";

export function loadUnpublishedThreads(storage: Pick<Storage, "getItem"> = localStorage): Thread[] {
  try {
    const parsed = JSON.parse(storage.getItem(STORAGE_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is Thread =>
      Boolean(entry) && typeof entry === "object" &&
      typeof (entry as Thread).id === "string" && (entry as Thread).id.length > 0 &&
      typeof (entry as Thread).provider === "string" &&
      typeof (entry as Thread).projectRoot === "string")
      .map((entry) => ({ ...entry, title: String(entry.title ?? ""), sessionId: null, status: "idle" as const }));
  } catch {
    return [];
  }
}

export function saveUnpublishedThreads(
  threads: Thread[],
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = localStorage,
): void {
  try {
    if (!threads.length) {
      if (storage.getItem(STORAGE_KEY) != null) storage.removeItem(STORAGE_KEY);
      return;
    }
    storage.setItem(STORAGE_KEY, JSON.stringify(threads));
  } catch { /* quota ou webview restreinte : la conversation reste en mémoire */ }
}
