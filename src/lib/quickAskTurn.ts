// La conversation d'une question rapide, réduite des événements du serveur.
import { t } from "./i18n";
import type { QaContext } from "./quickAskContext";

export type QaMsg = {
  role: "user" | "assistant";
  text: string;
  streaming?: boolean;
  context?: QaContext;
  /** captures jointes, le temps de la fenêtre : trop lourdes à archiver */
  images?: string[];
  /** le tour a échoué : `text` dit pourquoi */
  error?: boolean;
  /** arrêté à la demande : rien n'a échoué */
  stopped?: boolean;
};

export type QaEvent =
  | { kind: "delta" | "stream_set" | "text"; text: string }
  | { kind: "error"; message: string }
  | { kind: "done"; ok?: boolean; result?: unknown; stopped?: boolean }
  | { kind: "other" };

/** Ce que la fenêtre repliée a à dire. */
export type QuickAskSign = "idle" | "busy" | "answered";

/** Les anciens récents marquaient l'erreur par un préfixe ⚠. */
export const isQaError = (msg: QaMsg) => msg.error === true || msg.text.startsWith("⚠");

export const qaErrorText = (msg: QaMsg) => msg.text.replace(/^⚠\s*/, "");

/** Message lisible d'un tour échoué : `result` porte souvent un JSON
 *  `{"error":{"message":…}}` (codex), sinon on montre le texte brut. */
export function qaFailureMessage(result: unknown): string {
  const raw = typeof result === "string" ? result.trim() : "";
  if (!raw) return t("qa.turn-failed");
  try {
    const message = JSON.parse(raw)?.error?.message;
    if (typeof message === "string" && message) return message;
  } catch { /* pas du JSON : texte brut */ }
  return raw;
}

export function applyQaEvent(msgs: QaMsg[], event: QaEvent): QaMsg[] {
  const list = [...msgs];
  const last = list[list.length - 1];
  const answer = (text: string, streaming: boolean) => {
    const next: QaMsg = streaming ? { role: "assistant", text, streaming } : { role: "assistant", text };
    if (last?.streaming) list[list.length - 1] = next;
    else list.push(next);
    return list;
  };
  const settle = () => {
    if (last?.streaming) list[list.length - 1] = { ...last, streaming: false };
  };

  switch (event.kind) {
    case "delta":
      return answer((last?.streaming ? last.text : "") + event.text, true);
    case "stream_set":
      return answer(event.text, true);
    case "text":
      return answer(event.text, false);
    case "error":
      settle();
      return [...list, { role: "assistant", text: event.message, error: true }];
    case "done": {
      settle();
      const kept = list[list.length - 1];
      if (event.stopped) {
        if (kept?.role === "assistant") list[list.length - 1] = { ...kept, stopped: true };
        else list.push({ role: "assistant", text: "", stopped: true });
      } else if (event.ok === false && !(kept && isQaError(kept))) {
        // Un tour qui échoue en amont (effort refusé, clé invalide…) n'émet
        // aucune erreur : seulement cette fin, le détail dans `result`.
        list.push({ role: "assistant", text: qaFailureMessage(event.result), error: true });
      }
      return list;
    }
    default:
      return msgs;
  }
}
